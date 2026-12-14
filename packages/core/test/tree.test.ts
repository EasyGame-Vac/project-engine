import { describe, expect, it } from 'vitest';
import { childItemIds } from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

describe('树结构与约束', () => {
  it('根节点不能被移动、取消或删除', () => {
    const svc = makeService();
    const root = svc.rootId;
    const other = addNode(svc, root, '子节点');

    expect(catchDomainError(() => svc.dispatch({ type: 'move_node', nodeId: root, newParentId: other })).code).toBe(
      'ROOT_CONSTRAINT',
    );
    expect(catchDomainError(() => svc.dispatch({ type: 'cancel_node', nodeId: root, reason: 'x' })).code).toBe(
      'ROOT_CONSTRAINT',
    );
    expect(catchDomainError(() => svc.dispatch({ type: 'delete_node', nodeId: root })).code).toBe(
      'ROOT_CONSTRAINT',
    );
  });

  it('不能把节点移动到自己的后代之下', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父');
    const child = addNode(svc, parent, '子');
    const grandchild = addNode(svc, child, '孙');

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'move_node', nodeId: parent, newParentId: grandchild }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('移动节点后父节点关系与子节点顺序正确', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');
    const moved = addNode(svc, a, '要移动的');

    svc.dispatch({ type: 'move_node', nodeId: moved, newParentId: b });

    expect(childItemIds(svc.state, a)).toEqual([]);
    expect(childItemIds(svc.state, b)).toEqual([moved]);
  });

  it('不能删除仍有子节点的节点', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父');
    addNode(svc, parent, '子');
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'delete_node', nodeId: parent }),
    );
    expect(error.code).toBe('INVARIANT_VIOLATION');
  });

  it('已开展的工作不允许删除，只能取消', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '进行中的任务');
    svc.dispatch({ type: 'change_status', nodeId: node, to: 'in_progress' });
    const error = catchDomainError(() => svc.dispatch({ type: 'delete_node', nodeId: node }));
    expect(error.code).toBe('INVARIANT_VIOLATION');
  });

  it('仍被依赖引用的节点不能删除，避免悬空引用', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: a, dependentId: b });
    const error = catchDomainError(() => svc.dispatch({ type: 'delete_node', nodeId: a }));
    expect(error.code).toBe('INVARIANT_VIOLATION');
    expect(JSON.stringify(error.details['dependencies'])).toContain(a);
  });

  it('未开展的节点可以软删除，并从父节点聚合中消失', () => {
    const svc = makeService();
    const keep = addNode(svc, svc.rootId, '保留');
    const drop = addNode(svc, svc.rootId, '误建');
    svc.dispatch({ type: 'set_progress', nodeId: keep, value: 1 });
    svc.dispatch({ type: 'set_progress', nodeId: drop, value: 0 });

    svc.dispatch({ type: 'delete_node', nodeId: drop, reason: '重复创建' });

    expect(svc.state.items[drop]!.deletedAt).not.toBeNull();
    expect(childItemIds(svc.state, svc.rootId)).toEqual([keep]);
    expect(svc.progress(svc.rootId).value).toBe(1);
  });

  it('第一个子节点出现时，父节点从人工进度切换为加权聚合', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '原叶节点');
    svc.dispatch({ type: 'set_progress', nodeId: node, value: 0.7 });

    addNode(svc, node, '新子节点');

    expect(svc.state.items[node]!.measuredProgress).toBeNull();
    expect(svc.state.items[node]!.evaluation.type).toBe('weighted');
  });

  it('同名节点允许存在，ID 才是身份', () => {
    const svc = makeService();
    const first = addNode(svc, svc.rootId, '同名');
    const second = addNode(svc, svc.rootId, '同名');
    expect(first).not.toBe(second);
    expect(childItemIds(svc.state, svc.rootId)).toHaveLength(2);
  });
});
