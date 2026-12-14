import { describe, expect, it } from 'vitest';
import {
  DomainError,
  WORK_ENTRY_LIMIT,
  WORK_SCHEMA_VERSION,
  WORK_VERDICT_ORDER,
  buildWorkEpisode,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  simulatePlan,
  type ProjectState,
  type WorkEpisode,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function episode(
  state: ProjectState,
  target: string,
  options: { sinceRevision?: number; limit?: number } = {},
): WorkEpisode {
  return buildWorkEpisode(state, target, {
    generatedAt: GENERATED_AT,
    ...(options.sinceRevision === undefined ? {} : { sinceRevision: options.sinceRevision }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
}

/** 变更集时钟严格晚于已有事件，避免跨上下文时钟回拨干扰区间过滤。 */
function planContext(state: ProjectState, planId: string, idStart = 1000) {
  const last = state.events.reduce<string | null>(
    (acc, event) => (acc === null || event.occurredAt > acc ? event.occurredAt : acc),
    null,
  );
  const start = last === null ? FIXED_START : new Date(Date.parse(last) + 60_000).toISOString();
  return createSystemContext({
    ids: createSequentialIds(idStart),
    clock: createSteppingClock(start),
    actor: { id: 'agent', type: 'agent' },
    plan: { id: planId, reason: '测试变更集' },
  });
}

describe('工作回合 work/v1', () => {
  it('按 id / 唯一名称解析事项；不存在与重名 fail fast，版本目标明确拒绝', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '唯一事项');
    expect(episode(svc.state, item).target.id).toBe(item);
    expect(episode(svc.state, '唯一事项').target.id).toBe(item);

    const missing = catchDomainError(() => episode(svc.state, '不存在的事项'));
    expect(missing).toBeInstanceOf(DomainError);
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addNode(svc, svc.rootId, '重名事项');
    const second = addNode(svc, svc.rootId, '重名事项');
    const duplicate = catchDomainError(() => episode(svc.state, '重名事项'));
    expect(duplicate.code).toBe('DUPLICATE');
    const candidates = duplicate.details['candidates'] as Array<{ id: string; name: string }>;
    expect(candidates.map((candidate) => candidate.id)).toContain(second);
    expect(candidates).toHaveLength(2);
    expect(episode(svc.state, second).target.name).toBe('重名事项');

    const version = addNode(svc, svc.rootId, '版本目标', { type: 'version' });
    const byVersionId = catchDomainError(() => episode(svc.state, version));
    expect(byVersionId.code).toBe('INVALID_ARGUMENT');
    expect(byVersionId.message).toContain('暂只支持事项');
    const byVersionName = catchDomainError(() => episode(svc.state, '版本目标'));
    expect(byVersionName.code).toBe('INVALID_ARGUMENT');
    expect(byVersionName.message).toContain('暂只支持事项');
  });

  it('--since 区间过滤：只保留区间起始时刻之后的推进记录与证据，并限量', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://old.txt',
      description: '旧证据',
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '旧记录',
    });
    const since = svc.state.project.revision;

    const applied = simulatePlan(
      svc.state,
      [
        { type: 'submit_evidence', nodeId: item, uri: 'repo://new.txt', description: '新证据' },
        {
          type: 'add_progress_record',
          nodeId: item,
          kind: 'implementation',
          content: '新记录',
        },
      ],
      planContext(svc.state, 'P1'),
    );
    expect(applied.ok).toBe(true);

    const scoped = episode(applied.state, item, { sinceRevision: since });
    expect(scoped.evidence.map((entry) => entry.uri)).toEqual(['repo://new.txt']);
    expect(scoped.records.map((entry) => entry.content)).toEqual(['新记录']);

    // 无 --since：没有区间起点，等价于全部历史，仍按最近条目排序。
    const all = episode(applied.state, item);
    expect(all.evidence.map((entry) => entry.uri).sort()).toEqual([
      'repo://new.txt',
      'repo://old.txt',
    ]);
    expect(all.records.map((entry) => entry.content)).toEqual(['新记录', '旧记录']);

    const limited = episode(applied.state, item, { sinceRevision: since, limit: 1 });
    expect(limited.evidence).toHaveLength(1);
    expect(limited.records).toHaveLength(1);
    expect(WORK_ENTRY_LIMIT).toBeGreaterThanOrEqual(1);

    const invalid = catchDomainError(() =>
      episode(applied.state, item, { sinceRevision: since, limit: 0 }),
    );
    expect(invalid.code).toBe('INVALID_ARGUMENT');
  });

  it('--since 按 planId 聚合：plans 与 changes 直接来自契约，不重写规则', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const since = svc.state.project.revision;

    const applied = simulatePlan(
      svc.state,
      [
        { type: 'change_status', nodeId: item, to: 'in_progress' },
        { type: 'set_progress', nodeId: item, value: 0.5 },
      ],
      planContext(svc.state, 'P1'),
    );
    expect(applied.ok).toBe(true);

    const result = episode(applied.state, item, { sinceRevision: since });
    expect(result.changes).not.toBeNull();
    expect(result.changes).toEqual(result.contract.changes);
    expect(result.plans).toEqual(result.changes?.plans);
    expect(result.plans.map((plan) => plan.planId)).toEqual(['P1']);
    expect(result.plans[0]).toMatchObject({
      planId: 'P1',
      reason: '测试变更集',
      events: 2,
      startRevision: since + 1,
      endRevision: since + 2,
    });
  });

  it('无 --since：changes 为 null、plans 为空，契约本身不受影响', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');

    const result = episode(svc.state, item);
    expect(result.changes).toBeNull();
    expect(result.plans).toEqual([]);
    expect(result.contract.changes).toBeUndefined();
    expect(result.contract.target.id).toBe(item);
  });

  it('同一 revision 输出完全一致，只读且不产生事件', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '稳定事项', {
      status: 'in_progress',
      measuredProgress: 0.4,
    });
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;

    const first = episode(svc.state, item);
    const second = episode(svc.state, item);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(first.schemaVersion).toBe(WORK_SCHEMA_VERSION);
    expect(first.generatedAt).toBe(GENERATED_AT);
    expect(first.revision).toBe(svc.state.project.revision);
  });

  it('裁决按固定规则顺序：redirect → rework → accept → continue', () => {
    expect(WORK_VERDICT_ORDER).toEqual(['redirect', 'rework', 'accept', 'continue']);
    const svc = makeService();

    // continue：进行中即使验收默认为通过，也不提前 accept（accept 只属于验收 / 完成阶段）。
    const inProgress = addNode(svc, svc.rootId, '进行中', { status: 'in_progress' });
    expect(episode(svc.state, inProgress).verdict.id).toBe('continue');

    // rework：验收阶段但必要验收条件未满足。
    const review = addNode(svc, svc.rootId, '待验收', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: review,
      description: '必须有证据',
      required: true,
    });
    svc.dispatch({ type: 'change_status', nodeId: review, to: 'review' });
    expect(episode(svc.state, review).verdict.id).toBe('rework');

    // accept：补齐证据后验收通过。
    const criterionId = svc.state.items[review]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: review,
      uri: 'repo://review.txt',
      criterionIds: [criterionId],
    });
    expect(episode(svc.state, review).verdict.id).toBe('accept');

    // redirect 优先于 rework：已取消且必要条件未满足。
    const cancelled = addNode(svc, svc.rootId, '已取消', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: cancelled,
      description: '未满足',
      required: true,
    });
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再需要' });
    expect(episode(svc.state, cancelled).verdict.id).toBe('redirect');

    // accept：已完成且验收通过。
    const completed = addNode(svc, svc.rootId, '已完成', { status: 'in_progress' });
    submitForReview(svc, completed);
    svc.dispatch({ type: 'complete_node', nodeId: completed });
    expect(episode(svc.state, completed).verdict.id).toBe('accept');
  });

  it('未知进度保持 null，不按 0 兜底', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '未知进度');

    const result = episode(svc.state, item);
    expect(result.outcome.progress).toBeNull();
    expect(result.outcome.progress).not.toBe(0);
  });

  it('待决问题只来自 blocking 缺口与未满足的必要验收条件', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '可选条件',
      required: false,
    });

    const result = episode(svc.state, item);
    const gapQuestions = result.openQuestions.filter((entry) => entry.source === 'gap');
    expect(gapQuestions.map((entry) => entry.id)).toContain('missing_goal');
    expect(gapQuestions.map((entry) => entry.id)).not.toContain('unknown_progress');
    for (const entry of gapQuestions) {
      const gap = result.contract.gaps.find((candidate) => candidate.code === entry.id);
      expect(gap?.severity).toBe('blocking');
    }

    const criteria = result.contract.criteria;
    expect(result.openQuestions.filter((entry) => entry.source === 'criterion').map((entry) => entry.id)).toEqual([
      criteria[0]!.id,
    ]);
    expect(criteria[1]!.required).toBe(false);
  });
});
