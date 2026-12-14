import { describe, expect, it } from 'vitest';
import { topologicalOrder } from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService } from './helpers.js';
import { createSampleProject } from './fixtures.js';

function idByName(svc: ReturnType<typeof makeService>, name: string): string {
  const node = Object.values(svc.state.items).find((n) => n.name === name);
  if (!node) throw new Error(`找不到节点：${name}`);
  return node.id;
}

describe('依赖图校验', () => {
  it('不允许自依赖与重复依赖', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');

    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'add_dependency', prerequisiteId: a, dependentId: a }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    svc.dispatch({ type: 'add_dependency', prerequisiteId: a, dependentId: b });
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'add_dependency', prerequisiteId: a, dependentId: b }),
      ).code,
    ).toBe('DUPLICATE');
  });

  it('拒绝依赖环路', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');
    const c = addNode(svc, svc.rootId, 'C');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: a, dependentId: b });
    svc.dispatch({ type: 'add_dependency', prerequisiteId: b, dependentId: c });

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'add_dependency', prerequisiteId: c, dependentId: a }),
    );
    expect(error.code).toBe('CYCLE_DETECTED');
    expect(Array.isArray(error.details['cycle'])).toBe(true);
  });

  it('拒绝「父等子、子等父」的结构死锁', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父目标');
    const child = addNode(svc, parent, '子目标');

    // 父节点是子节点的前置：子要等父完成，但父完成又要求子完成。
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'add_dependency', prerequisiteId: parent, dependentId: child }),
    );
    expect(error.code).toBe('DEADLOCK_DETECTED');
  });

  it('移动节点后重新校验结构死锁', () => {
    const svc = makeService();
    const outer = addNode(svc, svc.rootId, '外层');
    const target = addNode(svc, svc.rootId, '将成为父节点');
    // target 是 outer 的前置：outer 要等 target 完成；
    // 再把 outer 移到 target 之下，target 完成又要求 outer 完成 → 死锁。
    svc.dispatch({ type: 'add_dependency', prerequisiteId: target, dependentId: outer });

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'move_node', nodeId: outer, newParentId: target }),
    );
    expect(error.code).toBe('DEADLOCK_DETECTED');
  });

  it('拓扑序在前置之后排列', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: a, dependentId: b });
    const order = topologicalOrder(svc.state);
    expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));
  });
});

describe('阻塞与可执行', () => {
  it('前置未完成时节点被阻塞，并给出根因', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');
    const c = addNode(svc, svc.rootId, 'C');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: a, dependentId: b });
    svc.dispatch({ type: 'add_dependency', prerequisiteId: b, dependentId: c });

    const reasons = svc.blockedReasons(c);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]?.prerequisiteId).toBe(b);
    expect(reasons[0]?.rootCauseId).toBe(a);
    expect(svc.isReady(c)).toBe(false);
  });

  it('前置完成后自动解除阻塞，不需要手工改状态', () => {
    const svc = makeService();
    const prerequisite = addNode(svc, svc.rootId, '前置');
    const dependent = addNode(svc, svc.rootId, '后续');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: dependent });

    expect(svc.isReady(dependent)).toBe(false);
    completeLeaf(svc, prerequisite);
    expect(svc.isReady(dependent)).toBe(true);
    expect(svc.blockedReasons(dependent)).toEqual([]);
  });

  it('前置被取消时下游仍然阻塞，并标记原因', () => {
    const svc = makeService();
    const prerequisite = addNode(svc, svc.rootId, '前置');
    const dependent = addNode(svc, svc.rootId, '后续');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: dependent });
    svc.dispatch({ type: 'cancel_node', nodeId: prerequisite, reason: '方案废弃' });

    const reasons = svc.blockedReasons(dependent);
    expect(reasons[0]?.type).toBe('prerequisite_cancelled');
  });

  it('终态与草稿节点不算可执行', () => {
    const svc = makeService();
    const draft = addNode(svc, svc.rootId, '草稿', { status: 'draft' });
    const done = addNode(svc, svc.rootId, '完成');
    completeLeaf(svc, done);
    expect(svc.isReady(draft)).toBe(false);
    expect(svc.isReady(done)).toBe(false);
  });

  it('容器节点不算可执行工作项，只有叶子才算', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父目标');
    const leaf = addNode(svc, parent, '子任务');
    expect(svc.isReady(parent)).toBe(false);
    expect(svc.isReady(leaf)).toBe(true);
    expect(svc.summary().readyIds).toEqual([leaf]);
  });

  it('演示项目里 AI 能力集成被后端开发阻塞', () => {
    const svc = createSampleProject();
    const ai = idByName(svc, 'AI 能力集成');
    const backend = idByName(svc, '后端开发');
    const reasons = svc.blockedReasons(ai);
    expect(reasons.map((r) => r.prerequisiteId)).toEqual([backend]);
    expect(svc.isReady(ai)).toBe(false);

    const summary = svc.summary();
    expect(summary.blockedIds).toContain(ai);
    expect(summary.readyIds).not.toContain(ai);
  });
});
