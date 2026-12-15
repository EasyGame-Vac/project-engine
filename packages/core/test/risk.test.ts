import { describe, expect, it } from 'vitest';
import {
  ProjectCalculator,
  RISK_SCHEMA_VERSION,
  latestRiskDisposition,
  projectRiskDispositions,
  riskDispositionStatus,
  type DomainEvent,
  type ProjectState,
} from '../src/index.js';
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

const TODAY = '2026-12-15';

function addRisk(
  svc: ReturnType<typeof makeService>,
  name = '开放风险',
  metadata: Record<string, unknown> = { severity: 'high' },
): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'risk', metadata });
}

function revisionOf(svc: ReturnType<typeof makeService>): number {
  return svc.state.project.revision;
}

function eventCountOf(svc: ReturnType<typeof makeService>): number {
  return svc.state.events.length;
}

describe('风险处置 risk/v1', () => {
  it('写入一条处置事件：revision 恰好 +1，投影可见，风险实体不被修改', () => {
    const svc = makeService();
    const risk = addRisk(svc, '供应链风险');
    const before = svc.state.items[risk]!;
    const revisionBefore = revisionOf(svc);
    const eventsBefore = eventCountOf(svc);

    const events = svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'mitigate',
      reason: '  提前锁定备选供应商  ',
      reviewAt: '2026-12-20',
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('risk.disposition_recorded');
    expect(revisionOf(svc)).toBe(revisionBefore + 1);
    expect(eventCountOf(svc)).toBe(eventsBefore + 1);
    expect(svc.state.items[risk]).toEqual(before);

    const records = projectRiskDispositions(svc.state);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      riskId: risk,
      decision: 'mitigate',
      reason: '提前锁定备选供应商',
      reviewAt: '2026-12-20',
      projectRevision: revisionBefore + 1,
    });
    expect(records[0]!.dispositionId).toMatch(/^riskdisposition/);
    expect(records[0]!.eventId).toBe(events[0]!.eventId);
    expect(RISK_SCHEMA_VERSION).toBe('risk/v1');

    // 处置 ≠ 关闭：风险仍在开放风险里。
    const view = new ProjectCalculator(svc.state).risks().find((entry) => entry.id === risk);
    expect(view?.open).toBe(true);
    expect(view?.status).toBe(before.status);
  });

  it('非风险 / 不存在 / 已取消 / 已删除的风险都 fail fast，且不增 revision', () => {
    const svc = makeService();
    const task = addNode(svc, svc.state.project.rootId, '普通事项');
    const cancelled = addRisk(svc, '已取消风险');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再关注' });
    const deleted = addRisk(svc, '已删除风险');
    svc.dispatch({ type: 'delete_node', nodeId: deleted, reason: '误建' });

    const revisionBefore = revisionOf(svc);
    const eventsBefore = eventCountOf(svc);
    const cases: Array<{ riskId: string; code: string }> = [
      { riskId: task, code: 'INVALID_ARGUMENT' },
      { riskId: 'missing-risk', code: 'NODE_NOT_FOUND' },
      { riskId: cancelled, code: 'INVALID_ARGUMENT' },
      { riskId: deleted, code: 'NODE_NOT_FOUND' },
    ];
    for (const entry of cases) {
      const error = catchDomainError(() =>
        svc.dispatch({
          type: 'record_risk_disposition',
          riskId: entry.riskId,
          decision: 'accept',
          reason: '记录处置',
        }),
      );
      expect(error.code).toBe(entry.code);
      expect(revisionOf(svc)).toBe(revisionBefore);
      expect(eventCountOf(svc)).toBe(eventsBefore);
    }
  });

  it('非法 decision / 空原因 / 超长原因 / 非法日期都拒绝，且不增 revision', () => {
    const svc = makeService();
    const risk = addRisk(svc);
    const revisionBefore = revisionOf(svc);
    const eventsBefore = eventCountOf(svc);

    const invalid: Array<() => unknown> = [
      () =>
        svc.dispatch({
          type: 'record_risk_disposition',
          riskId: risk,
          decision: 'close' as never,
          reason: '误把处置当关闭',
        }),
      () =>
        svc.dispatch({
          type: 'record_risk_disposition',
          riskId: risk,
          decision: 'watch',
          reason: '   ',
        }),
      () =>
        svc.dispatch({
          type: 'record_risk_disposition',
          riskId: risk,
          decision: 'watch',
          reason: 'x'.repeat(2001),
        }),
      () =>
        svc.dispatch({
          type: 'record_risk_disposition',
          riskId: risk,
          decision: 'watch',
          reason: '复核点非法',
          reviewAt: '2026-02-30',
        }),
      () =>
        svc.dispatch({
          type: 'record_risk_disposition',
          riskId: risk,
          decision: 'watch',
          reason: '复核点格式非法',
          reviewAt: '2026-2-1',
        }),
    ];

    for (const run of invalid) {
      const error = catchDomainError(run);
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(revisionOf(svc)).toBe(revisionBefore);
      expect(eventCountOf(svc)).toBe(eventsBefore);
    }
    expect(projectRiskDispositions(svc.state)).toEqual([]);
  });

  it('同一风险连续两次处置：投影按 revision 倒序，最新一条在前，历史不丢', () => {
    const svc = makeService();
    const risk = addRisk(svc, '连续处置风险');

    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'watch',
      reason: '先观察',
    });
    const firstRevision = svc.state.project.revision;
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'accept',
      reason: '确认接受',
    });
    const secondRevision = svc.state.project.revision;
    expect(secondRevision).toBe(firstRevision + 1);

    const records = projectRiskDispositions(svc.state);
    expect(records.map((record) => record.decision)).toEqual(['accept', 'watch']);
    expect(records.map((record) => record.projectRevision)).toEqual([
      secondRevision,
      firstRevision,
    ]);
    expect(latestRiskDisposition(svc.state, risk)?.decision).toBe('accept');
    expect(latestRiskDisposition(svc.state, 'other-risk')).toBeNull();
  });

  it('过期口径由调用方注入 today：未设复核点不过期，复核点早于今天才过期', () => {
    const svc = makeService();
    const risk = addRisk(svc);
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'mitigate',
      reason: '带复核点',
      reviewAt: '2026-12-20',
    });
    const withReview = latestRiskDisposition(svc.state, risk);
    expect(withReview).not.toBeNull();
    expect(riskDispositionStatus(null, TODAY)).toBe('none');
    expect(riskDispositionStatus(withReview, '2026-12-20')).toBe('current');
    expect(riskDispositionStatus(withReview, '2026-12-21')).toBe('expired');

    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'watch',
      reason: '不设复核点',
    });
    const noReview = latestRiskDisposition(svc.state, risk);
    expect(noReview?.reviewAt).toBeNull();
    expect(riskDispositionStatus(noReview, '2099-01-01')).toBe('current');
  });

  it('旧事件缺字段兼容：不崩溃，缺失字段为 null，状态为未处置', () => {
    const svc = makeService();
    const risk = addRisk(svc);
    const legacy: DomainEvent = {
      eventId: 'event-legacy',
      projectId: svc.state.project.id,
      nodeId: risk,
      actorId: 'legacy-actor',
      actorType: 'user',
      type: 'risk.disposition_recorded',
      projectRevision: svc.state.project.revision + 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      payload: {},
      correlationId: null,
      reason: null,
    };
    const state: ProjectState = {
      ...svc.state,
      events: [...svc.state.events, legacy],
    };

    const records = projectRiskDispositions(state);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      dispositionId: null,
      riskId: null,
      decision: null,
      reason: null,
      reviewAt: null,
      eventId: 'event-legacy',
      actorId: 'legacy-actor',
      projectRevision: svc.state.project.revision + 1,
    });
    expect(riskDispositionStatus(records[0]!, TODAY)).toBe('none');
    expect(latestRiskDisposition(state, risk)).toBeNull();
  });
});
