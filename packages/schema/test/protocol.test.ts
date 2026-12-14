import { describe, expect, it } from 'vitest';
import { DomainError, ProjectCalculator, type ProjectExport } from '@project-engine/core';
import { parseProjectExport, toProjectState } from '../src/index.js';
import { createProtocolFixture } from './fixtures.js';

function catchError(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error('期望抛出 DomainError，但没有抛');
}

function cloneExport(exported: ProjectExport): ProjectExport {
  return JSON.parse(JSON.stringify(exported)) as ProjectExport;
}

function findLeafId(exported: ProjectExport, name: string): string {
  const node = exported.items.find((n) => n.name === name);
  if (!node) throw new Error(`找不到节点：${name}`);
  return node.id;
}

describe('事件流', () => {
  it('每次命令只递增一次修订号，事件追加在末尾', () => {
    const svc = createProtocolFixture();
    const before = svc.state;
    const eventCount = before.events.length;
    const revision = before.project.revision;

    const leaf = findLeafId(svc.export('2026-11-24T12:00:00.000Z'), '后续事项');
    const emitted = svc.dispatch({
      type: 'set_progress',
      nodeId: leaf,
      value: 0.9,
      reason: '联调完成',
    });

    expect(svc.revision).toBe(revision + 1);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.projectRevision).toBe(revision + 1);
    expect(svc.state.events).toHaveLength(eventCount + 1);
    // 旧快照不被修改
    expect(before.project.revision).toBe(revision);
    expect(before.events).toHaveLength(eventCount);
  });

  it('事件记录操作者、原因与项目修订号', () => {
    const svc = createProtocolFixture();
    svc.withActor({ id: 'agent-planner', type: 'agent' });
    const exportBefore = svc.export('2026-11-24T12:00:00.000Z');
    const leaf = findLeafId(exportBefore, '前置事项');

    svc.dispatch({
      type: 'set_progress',
      nodeId: leaf,
      value: 0.7,
      reason: '接口完成 70%',
    });

    const event = svc.state.events.at(-1)!;
    expect(event.actorId).toBe('agent-planner');
    expect(event.actorType).toBe('agent');
    expect(event.reason).toBe('接口完成 70%');
    expect(event.type).toBe('item.progress_changed');
    expect(event.payload).toMatchObject({ to: 0.7 });
  });
});

describe('导出 / 导入协议', () => {
  it('导出内容通过校验后可以重建同样的进度', () => {
    const svc = createProtocolFixture();
    const exported = svc.export('2026-11-24T12:00:00.000Z');

    expect(exported.schemaVersion).toBe('project-engine/v2');
    expect(exported.derived.summary).toBeDefined();

    const parsed = parseProjectExport(exported);
    const state = toProjectState(parsed);
    const calculator = new ProjectCalculator(state);

    expect(calculator.progress(exported.items[0]!.id)).toBeDefined();
    expect(state.versions[state.project.rootId]?.name).toBe('协议夹具');
    expect(state.dependencies).toHaveLength(exported.dependencies.length);
  });

  it('派生结果不写回事实：导出节点里没有 progress 字段', () => {
    const svc = createProtocolFixture();
    const exported = svc.export('2026-11-24T12:00:00.000Z');
    const node = exported.items[0]!;
    expect('progress' in node).toBe(false);
    expect('accepted' in node).toBe(false);
  });

  it('拒绝未知协议版本', () => {
    const exported = cloneExport(createProtocolFixture().export('2026-11-24T12:00:00.000Z'));
    (exported as { schemaVersion: string }).schemaVersion = 'project-engine/v0';
    const error = catchError(() => toProjectState(exported));
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(JSON.stringify(error.details)).toContain('schemaVersion');
  });

  it('拒绝悬空依赖引用', () => {
    const exported = cloneExport(createProtocolFixture().export('2026-11-24T12:00:00.000Z'));
    exported.dependencies.push({ prerequisiteId: 'node-999', dependentId: exported.project.rootId });
    const error = catchError(() => toProjectState(exported));
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('拒绝无效的父容器引用', () => {
    const exported = cloneExport(createProtocolFixture().export('2026-11-24T12:00:00.000Z'));
    exported.itemParents.push({ itemId: exported.items[0]!.id, parentId: 'missing-container' });
    const error = catchError(() => toProjectState(exported));
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('拒绝父子成环的数据', () => {
    const exported = cloneExport(createProtocolFixture().export('2026-11-24T12:00:00.000Z'));
    const first = exported.items[0]!;
    const second = exported.items[1]!;
    if (!second) throw new Error('需要至少两个事项');
    exported.itemParents = [
      { itemId: first.id, parentId: second.id },
      { itemId: second.id, parentId: first.id },
    ];
    const error = catchError(() => toProjectState(exported));
    expect(['CYCLE_DETECTED', 'INVALID_ARGUMENT']).toContain(error.code);
  });
});
