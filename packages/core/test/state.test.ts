import { describe, expect, it } from 'vitest';
import { addNode, catchDomainError, completeLeaf, makeService, submitForReview } from './helpers.js';

describe('生命周期状态机', () => {
  it('活跃状态之间可自由切换：状态是事实，不是流程闸门', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    svc.dispatch({ type: 'change_status', nodeId: node, to: 'review' });
    expect(svc.state.items[node]!.status).toBe('review');
    // completed / cancelled 仍不能通过 change_status 进入
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'change_status', nodeId: node, to: 'completed' }),
      ).code,
    ).toBe('INVALID_TRANSITION');
  });

  it('不允许通过 update_node 绕过状态机', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'update_node',
        nodeId: node,
        patch: { status: 'completed' } as never,
      }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('不允许通过 change_status 直接标记完成', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    submitForReview(svc, node);
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'change_status', nodeId: node, to: 'completed' }),
    );
    expect(error.code).toBe('INVALID_TRANSITION');
  });

  it('只有 review 状态可以完成，且完成时间被记录', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    svc.dispatch({ type: 'change_status', nodeId: node, to: 'in_progress' });
    expect(
      catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: node })).code,
    ).toBe('INVALID_TRANSITION');

    submitForReview(svc, node);
    svc.dispatch({ type: 'complete_node', nodeId: node });
    expect(svc.state.items[node]!.status).toBe('completed');
    expect(svc.state.items[node]!.completedAt).not.toBeNull();
  });

  it('暂停与恢复可用，阻塞不是状态', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    svc.dispatch({ type: 'change_status', nodeId: node, to: 'in_progress' });
    svc.dispatch({ type: 'change_status', nodeId: node, to: 'paused' });
    expect(svc.state.items[node]!.status).toBe('paused');
    svc.dispatch({ type: 'change_status', nodeId: node, to: 'in_progress' });
    expect(svc.state.items[node]!.status).toBe('in_progress');
  });

  it('重新打开会累加返工次数并记录原因', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    completeLeaf(svc, node);

    svc.dispatch({ type: 'reopen_node', nodeId: node, reason: '回归发现缺陷' });

    const reopened = svc.state.items[node]!;
    expect(reopened.status).toBe('in_progress');
    expect(reopened.reopenedCount).toBe(1);
    expect(reopened.completedAt).toBeNull();
    const event = svc.state.events.at(-1);
    expect(event?.type).toBe('item.reopened');
    expect(event?.reason).toBe('回归发现缺陷');
  });

  it('只有已完成节点可以重新打开', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    expect(catchDomainError(() => svc.dispatch({ type: 'reopen_node', nodeId: node })).code).toBe(
      'INVALID_TRANSITION',
    );
  });

  it('取消必须给出原因，并级联到后代', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父');
    const child = addNode(svc, parent, '子');

    expect(
      catchDomainError(() => svc.dispatch({ type: 'cancel_node', nodeId: parent, reason: '  ' })).code,
    ).toBe('INVALID_ARGUMENT');

    svc.dispatch({ type: 'cancel_node', nodeId: parent, reason: '方向调整' });

    expect(svc.state.items[parent]!.status).toBe('cancelled');
    expect(svc.state.items[child]!.status).toBe('cancelled');
    const cancelledEvents = svc.state.events.filter((e) => e.type === 'item.cancelled');
    expect(cancelledEvents.map((e) => e.nodeId)).toEqual([parent, child]);
  });
});

describe('验收与完成', () => {
  it('必要验收条件未满足时拒绝完成，并给出缺口', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务', {
      criteria: [{ description: '集成测试通过', required: true }],
    });
    submitForReview(svc, node);

    const error = catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: node }));
    expect(error.code).toBe('ACCEPTANCE_NOT_MET');
    expect(String(error.message)).toContain('集成测试通过');
  });

  it('没有证据不能把验收条件标记为满足', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务', {
      criteria: [{ description: '通过评审', required: true }],
    });
    const criterionId = svc.state.items[node]!.criteria[0]!.id;

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'set_criterion_status', nodeId: node, criterionId, status: 'met' }),
    );
    expect(error.code).toBe('INVARIANT_VIOLATION');
  });

  it('提交证据后对应验收条件变为 met，完成请求通过', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务', {
      criteria: [{ description: '集成测试通过', required: true }],
    });
    const criterionId = svc.state.items[node]!.criteria[0]!.id;
    submitForReview(svc, node);

    svc.dispatch({
      type: 'submit_evidence',
      nodeId: node,
      uri: 'https://ci.example.com/build/42',
      criterionIds: [criterionId],
    });

    expect(svc.state.items[node]!.criteria[0]!.status).toBe('met');
    expect(svc.acceptanceOf(node).accepted).toBe(true);
    svc.dispatch({ type: 'complete_node', nodeId: node });
    expect(svc.state.items[node]!.status).toBe('completed');
  });

  it('可选验收条件不阻塞完成', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务', {
      criteria: [
        { description: '必须项', required: true },
        { description: '锦上添花', required: false },
      ],
    });
    const [required] = svc.state.items[node]!.criteria;
    submitForReview(svc, node);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: node,
      uri: 'docs/check.md',
      criterionIds: [required!.id],
    });
    svc.dispatch({ type: 'complete_node', nodeId: node });
    expect(svc.state.items[node]!.status).toBe('completed');
  });

  it('100% 工作量不能替代子目标完成：父节点仍等子节点验收', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父目标');
    const child = addNode(svc, parent, '子目标');
    svc.dispatch({ type: 'set_progress', nodeId: child, value: 1 });
    submitForReview(svc, parent);

    const before = catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: parent }));
    expect(before.code).toBe('ACCEPTANCE_NOT_MET');
    expect(String(before.message)).toContain('必要子目标未完成');

    submitForReview(svc, child);
    svc.dispatch({ type: 'complete_node', nodeId: child });
    svc.dispatch({ type: 'complete_node', nodeId: parent });

    expect(svc.state.items[parent]!.status).toBe('completed');
  });

  it('取消的子目标不再阻塞父节点验收', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父目标');
    const keep = addNode(svc, parent, '保留');
    const drop = addNode(svc, parent, '砍掉');
    completeLeaf(svc, keep);
    svc.dispatch({ type: 'cancel_node', nodeId: drop, reason: '范围缩减' });
    submitForReview(svc, parent);

    svc.dispatch({ type: 'complete_node', nodeId: parent });
    expect(svc.state.items[parent]!.status).toBe('completed');
  });

  it('版本必须等直接归属事项完成才能完成', () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const item = addNode(svc, version, '版本任务');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });

    const before = catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: version }));
    expect(before.code).toBe('ACCEPTANCE_NOT_MET');
    expect(String(before.message)).toContain('必要子目标未完成');

    completeLeaf(svc, item);
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '验收通过',
    });
    svc.dispatch({ type: 'complete_node', nodeId: version });
    expect(svc.state.versions[version]!.status).toBe('completed');
  });

  it('全部完成的版本可以通过验收', () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const first = addNode(svc, version, '任务一');
    const second = addNode(svc, version, '任务二');
    completeLeaf(svc, first);
    completeLeaf(svc, second);
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '验收通过',
    });

    svc.dispatch({ type: 'complete_node', nodeId: version });
    expect(svc.state.versions[version]!.status).toBe('completed');
  });

  it('已取消事项不再阻塞版本验收', () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const keep = addNode(svc, version, '保留');
    const drop = addNode(svc, version, '砍掉');
    completeLeaf(svc, keep);
    svc.dispatch({ type: 'cancel_node', nodeId: drop, reason: '范围缩减' });
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '验收通过',
    });

    svc.dispatch({ type: 'complete_node', nodeId: version });
    expect(svc.state.versions[version]!.status).toBe('completed');
  });
});
