import { describe, expect, it } from 'vitest';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

describe('风险视图', () => {
  it('风险复用事项实体，RiskView 只投影经过校验的 metadata', () => {
    const svc = makeService();
    const affected = addNode(svc, svc.rootId, '受影响任务');
    const risk = addNode(svc, svc.rootId, '第三方依赖不可用', {
      type: 'risk',
      goal: '依赖服务宕机时交付延期',
      owner: 'alice',
      metadata: {
        severity: 'high',
        mitigation: '准备降级方案',
        relatedItemIds: [affected, 'item_missing', 42, affected],
      },
    });
    svc.dispatch({
      type: 'create_goal',
      name: '风险跟踪',
      content: '跟踪并关闭该风险',
      scope: 'version',
      versionId: svc.rootId,
      itemIds: [risk],
    });
    const goalId = Object.keys(svc.state.goals)[0]!;

    const view = svc.calculator().risks().find((entry) => entry.id === risk)!;
    expect(view.name).toBe('第三方依赖不可用');
    expect(view.goal).toBe('依赖服务宕机时交付延期');
    expect(view.owner).toBe('alice');
    expect(view.parentId).toBe(svc.rootId);
    expect(view.severity).toBe('high');
    expect(view.mitigation).toBe('准备降级方案');
    expect(view.relatedItemIds).toEqual([affected]);
    expect(view.relatedGoalIds).toEqual([goalId]);
    expect(view.evidenceCount).toBe(0);
    expect(view.open).toBe(true);
    // 不存在的关联与非法类型被显式忽略；重复条目只去重，不算非法。
    expect(view.ignoredMetadataKeys).toEqual(['relatedItemIds[1]', 'relatedItemIds[2]']);
  });

  it('非法 severity / mitigation / relatedItemIds 被显式忽略，不猜测语义', () => {
    const svc = makeService();
    const risk = addNode(svc, svc.rootId, '元数据非法', {
      type: 'risk',
      metadata: { severity: 'urgent', mitigation: '   ', relatedItemIds: 'not-an-array' },
    });

    const view = svc.calculator().risks().find((entry) => entry.id === risk)!;
    expect(view.severity).toBeNull();
    expect(view.mitigation).toBeNull();
    expect(view.relatedItemIds).toEqual([]);
    expect(view.ignoredMetadataKeys).toEqual(
      expect.arrayContaining(['severity', 'mitigation', 'relatedItemIds']),
    );
  });
});

describe('风险不参与交付进度', () => {
  it('不进入事项容器、版本与系统的加权聚合', () => {
    const svc = makeService();
    const task = addNode(svc, svc.rootId, '交付任务');
    svc.dispatch({ type: 'set_progress', nodeId: task, value: 1 });
    const risk = addNode(svc, svc.rootId, '交付风险', {
      type: 'risk',
      weight: 9,
      measuredProgress: 0,
    });

    expect(svc.progress(svc.rootId).value).toBe(1);

    const systemId = addNode(svc, svc.rootId, '系统', { type: 'system' });
    svc.dispatch({ type: 'link_system', nodeId: task, systemId });
    svc.dispatch({ type: 'link_system', nodeId: risk, systemId });
    expect(svc.progress(systemId).value).toBe(1);

    const parent = addNode(svc, svc.rootId, '父任务');
    const child = addNode(svc, parent, '子任务');
    svc.dispatch({ type: 'set_progress', nodeId: child, value: 1 });
    addNode(svc, parent, '子风险', { type: 'risk', weight: 5 });
    expect(svc.progress(parent).value).toBe(1);
  });

  it('只有风险时进度为未知，而不是 0 或 100%', () => {
    const svc = makeService();
    addNode(svc, svc.rootId, '唯一风险', { type: 'risk' });

    const result = svc.progress(svc.rootId);
    expect(result.value).toBeNull();
    expect(result.unknownChildren).toEqual([]);
  });
});

describe('下一步判断与风险关闭', () => {
  it('openRiskIds 汇总开放风险，关闭 / 取消 / 删除后移出', () => {
    const svc = makeService();
    const open = addNode(svc, svc.rootId, '开放风险', { type: 'risk' });
    const closed = addNode(svc, svc.rootId, '已关闭风险', { type: 'risk' });
    const cancelled = addNode(svc, svc.rootId, '已取消风险', { type: 'risk' });
    const deleted = addNode(svc, svc.rootId, '已删除风险', { type: 'risk' });

    submitForReview(svc, closed);
    svc.dispatch({ type: 'complete_node', nodeId: closed, reason: '已有结论：影响可接受' });
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再适用' });
    svc.dispatch({ type: 'delete_node', nodeId: deleted });

    expect(svc.summary().openRiskIds).toEqual([open]);
    const views = new Map(svc.calculator().risks().map((risk) => [risk.id, risk]));
    expect(views.has(deleted)).toBe(false);
    expect(views.get(closed)!.open).toBe(false);
    expect(views.get(cancelled)!.open).toBe(false);
  });

  it('关闭风险必须给出证据或明确结论，不能静默通过', () => {
    const svc = makeService();
    const risk = addNode(svc, svc.rootId, '待关闭风险', { type: 'risk' });
    submitForReview(svc, risk);

    const blank = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: risk, reason: '   ' }),
    );
    expect(blank.code).toBe('INVARIANT_VIOLATION');
    expect(svc.state.items[risk]!.status).toBe('review');

    svc.dispatch({ type: 'complete_node', nodeId: risk, reason: '评估后接受：影响可控' });
    expect(svc.state.items[risk]!.status).toBe('completed');
  });

  it('提交证据后可以不写结论直接关闭风险', () => {
    const svc = makeService();
    const risk = addNode(svc, svc.rootId, '有证据的风险', { type: 'risk' });
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: risk,
      uri: 'docs/risk-review.md',
      description: '风险评审记录',
    });
    submitForReview(svc, risk);

    svc.dispatch({ type: 'complete_node', nodeId: risk });
    expect(svc.state.items[risk]!.status).toBe('completed');
    expect(svc.state.items[risk]!.evidence).toHaveLength(1);
  });
});
