import { describe, expect, it } from 'vitest';
import type { ItemReadModel } from '../src/index.js';
import { catchDomainError, makeService, submitForReview } from './helpers.js';

function setup() {
  const svc = makeService();
  const version = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name: 'v0.5', type: 'version' },
  });
  const versionId = version.find((event) => event.type === 'version.created')?.nodeId;
  if (!versionId) throw new Error('创建版本失败');

  const sysA = svc.dispatch({
    type: 'create_node',
    parentId: versionId,
    input: { name: '战斗系统', type: 'system' },
  });
  const sysB = svc.dispatch({
    type: 'create_node',
    parentId: versionId,
    input: { name: '养成系统', type: 'system' },
  });
  const systemA = sysA.find((event) => event.type === 'system.created')?.nodeId;
  const systemB = sysB.find((event) => event.type === 'system.created')?.nodeId;
  if (!systemA || !systemB) throw new Error('创建系统失败');
  return { svc, versionId, systemA, systemB };
}

describe('系统之间的平级关系', () => {
  it('新增、读取与删除系统关系，不影响进度与父子结构', () => {
    const { svc, systemA, systemB } = setup();
    const before = svc.state.items[systemA];
    expect(before).toBeUndefined(); // 系统不在 items 集合里

    const events = svc.dispatch({
      type: 'link_system_relation',
      fromSystemId: systemA,
      toSystemId: systemB,
      kind: 'depends_on',
      note: '养成依赖战斗结算',
    });
    expect(events[0]?.type).toBe('system.relation_added');
    expect(svc.systemRelations()).toHaveLength(1);
    expect(svc.readModel().systems.find((s) => s.id === systemA)?.relations).toEqual(
      svc.systemRelations(),
    );
    expect(svc.readModel().systems.find((s) => s.id === systemB)?.relations).toHaveLength(1);

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'link_system_relation',
          fromSystemId: systemA,
          toSystemId: systemB,
          kind: 'depends_on',
        }),
      ).code,
    ).toBe('DUPLICATE');

    svc.dispatch({
      type: 'unlink_system_relation',
      fromSystemId: systemA,
      toSystemId: systemB,
      kind: 'depends_on',
    });
    expect(svc.systemRelations()).toHaveLength(0);
  });

  it('系统关系拒绝自关联与非系统实体', () => {
    const { svc, systemA, versionId } = setup();
    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'link_system_relation',
          fromSystemId: systemA,
          toSystemId: systemA,
          kind: 'related',
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'link_system_relation',
          fromSystemId: systemA,
          toSystemId: versionId,
          kind: 'related',
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });
});

describe('事项 ↔ 系统 多对多归属', () => {
  it('建事项时可一并关联多个系统，读模型带 systemIds', () => {
    const { svc, versionId, systemA, systemB } = setup();
    const events = svc.dispatch({
      type: 'create_node',
      parentId: versionId,
      input: { name: '创建订单', systemIds: [systemA, systemB] },
    });
    const itemId = events.find((event) => event.type === 'item.created')?.nodeId;
    expect(itemId).toBeTruthy();
    expect(events.filter((event) => event.type === 'item.system_linked')).toHaveLength(2);
    expect(svc.state.systemLinks).toEqual([
      { itemId, systemId: systemA },
      { itemId, systemId: systemB },
    ]);

    const flat: Array<ItemReadModel> = [];
    const walk = (node: ItemReadModel) => {
      flat.push(node);
      node.children.forEach(walk);
    };
    walk(svc.itemTree());
    expect(flat.find((node) => node.id === itemId)?.systemIds).toEqual([systemA, systemB]);
  });

  it('link/unlink 生成事件，重复关联直接拒绝', () => {
    const { svc, versionId, systemA } = setup();
    const created = svc.dispatch({
      type: 'create_node',
      parentId: versionId,
      input: { name: '创建订单' },
    });
    const itemId = created.find((event) => event.type === 'item.created')?.nodeId;
    if (!itemId) throw new Error('创建事项失败');

    expect(svc.dispatch({ type: 'link_system', nodeId: itemId, systemId: systemA })[0]?.type).toBe(
      'item.system_linked',
    );
    expect(catchDomainError(() => svc.dispatch({ type: 'link_system', nodeId: itemId, systemId: systemA })).code).toBe(
      'DUPLICATE',
    );
    expect(svc.dispatch({ type: 'unlink_system', nodeId: itemId, systemId: systemA })[0]?.type).toBe(
      'item.system_unlinked',
    );
    expect(svc.state.systemLinks).toEqual([]);
  });

  it('系统进度按关联事项算；版本只算事项，系统不参与，避免双算', () => {
    const { svc, versionId, systemA } = setup();
    const item = svc.dispatch({
      type: 'create_node',
      parentId: versionId,
      input: { name: '创建订单', systemIds: [systemA] },
    });
    const itemId = item.find((event) => event.type === 'item.created')?.nodeId;
    if (!itemId) throw new Error('创建事项失败');
    svc.dispatch({ type: 'set_progress', nodeId: itemId, value: 1 });

    expect(svc.progress(systemA).value).toBeCloseTo(1);
    expect(svc.progress(versionId).value).toBeCloseTo(1);
    expect(svc.progress(versionId).value).toBeCloseTo(1);
  });

  it('系统不是可执行工作项，也不能作为父节点', () => {
    const { svc, versionId, systemA } = setup();
    expect(svc.isReady(systemA)).toBe(false);
    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'create_node',
          parentId: systemA,
          input: { name: '错误挂到系统下的事项' },
        }),
      ).code,
    ).toBe('INVARIANT_VIOLATION');
    expect(svc.state.versions[versionId]?.deletedAt).toBeNull();
  });

  it('仍在系统归属中的节点不能删除，避免悬空引用', () => {
    const { svc, versionId, systemA } = setup();
    const created = svc.dispatch({
      type: 'create_node',
      parentId: versionId,
      input: { name: '创建订单', systemIds: [systemA], status: 'draft' },
    });
    const itemId = created.find((event) => event.type === 'item.created')?.nodeId;
    if (!itemId) throw new Error('创建事项失败');
    expect(catchDomainError(() => svc.dispatch({ type: 'delete_node', nodeId: itemId })).code).toBe(
      'INVARIANT_VIOLATION',
    );
  });

  it('系统验收按关联事项，关联事项全完成才通过', () => {
    const { svc, versionId, systemA } = setup();
    const created = svc.dispatch({
      type: 'create_node',
      parentId: versionId,
      input: { name: '创建订单', systemIds: [systemA] },
    });
    const itemId = created.find((event) => event.type === 'item.created')?.nodeId;
    if (!itemId) throw new Error('创建事项失败');
    expect(svc.acceptanceOf(systemA).accepted).toBe(false);

    submitForReview(svc, itemId);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.acceptanceOf(systemA).accepted).toBe(true);
  });
});
