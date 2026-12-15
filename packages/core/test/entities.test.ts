import { describe, expect, it } from 'vitest';
import { childItemIds } from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService } from './helpers.js';
import type { ProjectService } from '../src/index.js';

function addSystem(svc: ProjectService, name = '战斗系统'): string {
  return addNode(svc, svc.rootId, name, { type: 'system' });
}

function addVersion(svc: ProjectService, name = 'V1.0'): string {
  return addNode(svc, svc.rootId, name, { type: 'version' });
}

describe('change_goal 跨实体一致', () => {
  it('事项修改 goal 字段', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '任务', { goal: '旧目标' });

    svc.dispatch({ type: 'change_goal', nodeId: item, goal: ' 新目标 ', reason: '调整方向' });

    expect(svc.state.items[item]!.goal).toBe('新目标');
    const event = svc.state.events.at(-1);
    expect(event?.type).toBe('goal.changed');
    expect(event?.payload).toMatchObject({ kind: 'item', from: '旧目标', to: '新目标' });
    expect(event?.reason).toBe('调整方向');
  });

  it('系统修改 description，不再误走事项写入', () => {
    const svc = makeService();
    const system = addSystem(svc);

    svc.dispatch({ type: 'change_goal', nodeId: system, goal: '承载实时战斗' });

    expect(svc.state.systems[system]!.description).toBe('承载实时战斗');
    expect((svc.state.systems[system] as unknown as Record<string, unknown>).goal).toBeUndefined();
    expect(svc.state.events.at(-1)?.payload).toMatchObject({ kind: 'system', to: '承载实时战斗' });
  });

  it('版本修改 description，不再误走事项写入', () => {
    const svc = makeService();
    const version = addVersion(svc);

    svc.dispatch({ type: 'change_goal', nodeId: version, goal: '可玩的联机版本' });

    expect(svc.state.versions[version]!.description).toBe('可玩的联机版本');
    expect((svc.state.versions[version] as unknown as Record<string, unknown>).goal).toBeUndefined();
    expect(svc.state.events.at(-1)?.payload).toMatchObject({ kind: 'version', to: '可玩的联机版本' });
  });

  it('目标为空对所有实体都 Fail Fast', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '任务');
    const system = addSystem(svc);
    const version = addVersion(svc);

    for (const nodeId of [item, system, version]) {
      expect(
        catchDomainError(() => svc.dispatch({ type: 'change_goal', nodeId, goal: '   ' })).code,
      ).toBe('INVALID_ARGUMENT');
    }
  });
});

describe('reopen_node 跨实体一致', () => {
  it('事项重新打开累加返工次数', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '任务');
    completeLeaf(svc, item);

    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '回归缺陷' });

    const reopened = svc.state.items[item]!;
    expect(reopened.status).toBe('in_progress');
    expect(reopened.completedAt).toBeNull();
    expect(reopened.reopenedCount).toBe(1);
    expect(svc.state.events.at(-1)?.type).toBe('item.reopened');
  });

  it('系统重新打开不写事项专属字段', () => {
    const svc = makeService();
    const system = addSystem(svc);
    svc.dispatch({ type: 'change_status', nodeId: system, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId: system });

    svc.dispatch({ type: 'reopen_node', nodeId: system, reason: '补充验收' });

    const reopened = svc.state.systems[system]!;
    expect(reopened.status).toBe('in_progress');
    expect(reopened.completedAt).toBeNull();
    expect((reopened as unknown as Record<string, unknown>).reopenedCount).toBeUndefined();
    expect(svc.state.events.at(-1)?.type).toBe('system.reopened');
  });

  it('版本重新打开不写事项专属字段', () => {
    const svc = makeService();
    const version = addVersion(svc);
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '验收通过',
    });
    svc.dispatch({ type: 'complete_node', nodeId: version });

    svc.dispatch({ type: 'reopen_node', nodeId: version, reason: '范围回滚' });

    const reopened = svc.state.versions[version]!;
    expect(reopened.status).toBe('in_progress');
    expect(reopened.completedAt).toBeNull();
    expect((reopened as unknown as Record<string, unknown>).reopenedCount).toBeUndefined();
    expect(svc.state.events.at(-1)?.type).toBe('version.reopened');
  });
});

describe('cancel_node 跨实体级联', () => {
  it('取消事项级联所有后代', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父');
    const child = addNode(svc, parent, '子');

    svc.dispatch({ type: 'cancel_node', nodeId: parent, reason: '方向调整' });

    expect(svc.state.items[parent]!.status).toBe('cancelled');
    expect(svc.state.items[child]!.status).toBe('cancelled');
    expect(
      svc.state.events
        .filter((event) => (event.type as string) === 'item.cancelled')
        .map((event) => event.nodeId),
    ).toEqual([parent, child]);
  });

  it('取消版本级联其下事项，并逐节点产生事件', () => {
    const svc = makeService();
    const version = addVersion(svc);
    const item = addNode(svc, version, '版本内任务');
    const child = addNode(svc, item, '任务子项');

    svc.dispatch({ type: 'cancel_node', nodeId: version, reason: '版本下线' });

    expect(svc.state.versions[version]!.status).toBe('cancelled');
    expect(svc.state.items[item]!.status).toBe('cancelled');
    expect(svc.state.items[child]!.status).toBe('cancelled');

    const cancelled = svc.state.events.filter((event) =>
      ['version.cancelled', 'item.cancelled'].includes(event.type as string),
    );
    expect(cancelled.map((event) => event.nodeId)).toEqual([version, item, child]);
    expect(cancelled[0]!.payload).toMatchObject({ cascadeRoot: version, cascaded: false });
    expect(cancelled[1]!.payload).toMatchObject({ cascadeRoot: version, cascaded: true });
    expect(cancelled[2]!.payload).toMatchObject({ cascadeRoot: version, cascaded: true });
  });

  it('取消系统不级联与其关联的事项', () => {
    const svc = makeService();
    const system = addSystem(svc);
    const item = addNode(svc, svc.rootId, '系统关联任务', { systemIds: [system] });

    svc.dispatch({ type: 'cancel_node', nodeId: system, reason: '系统废弃' });

    expect(svc.state.systems[system]!.status).toBe('cancelled');
    expect(svc.state.items[item]!.status).not.toBe('cancelled');
    expect(
      svc.state.events.filter((event) => (event.type as string) === 'system.cancelled'),
    ).toHaveLength(1);
  });
});

describe('delete_node 跨实体一致', () => {
  it('未开展的事项可以删除', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '误建事项');

    svc.dispatch({ type: 'delete_node', nodeId: item, reason: '重复创建' });

    expect(svc.state.items[item]!.deletedAt).not.toBeNull();
    expect(childItemIds(svc.state, svc.rootId)).not.toContain(item);
  });

  it('仍有子事项的事项拒绝删除', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父');
    addNode(svc, parent, '子');

    expect(catchDomainError(() => svc.dispatch({ type: 'delete_node', nodeId: parent })).code).toBe(
      'INVARIANT_VIOLATION',
    );
  });

  it('空版本可以删除', () => {
    const svc = makeService();
    const version = addVersion(svc);

    svc.dispatch({ type: 'delete_node', nodeId: version, reason: '版本取消' });

    expect(svc.state.versions[version]!.deletedAt).not.toBeNull();
  });

  it('仍有子事项的版本拒绝删除，不留下悬空 item_parents', () => {
    const svc = makeService();
    const version = addVersion(svc);
    const item = addNode(svc, version, '版本内任务');

    const error = catchDomainError(() => svc.dispatch({ type: 'delete_node', nodeId: version }));

    expect(error.code).toBe('INVARIANT_VIOLATION');
    expect(svc.state.versions[version]!.deletedAt).toBeNull();
    expect(svc.state.items[item]!.deletedAt).toBeNull();
    expect(svc.state.itemParents).toContainEqual({ itemId: item, parentId: version });
  });

  it('未开展的系统和版本可以删除，并产生对应事件', () => {
    const svc = makeService();
    const system = addSystem(svc);
    const version = addVersion(svc);

    svc.dispatch({ type: 'delete_node', nodeId: system });
    svc.dispatch({ type: 'delete_node', nodeId: version });

    expect(svc.state.systems[system]!.deletedAt).not.toBeNull();
    expect(svc.state.versions[version]!.deletedAt).not.toBeNull();
    expect(svc.state.events.map((event) => event.type)).toEqual(
      expect.arrayContaining(['system.deleted', 'version.deleted']),
    );
  });
});
