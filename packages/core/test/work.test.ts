import { describe, expect, it } from 'vitest';
import {
  DomainError,
  WORK_ENTRY_LIMIT,
  WORK_OPEN_INQUIRY_LIMIT,
  WORK_RECONCILE_SCHEMA_VERSION,
  WORK_SCHEMA_VERSION,
  WORK_VERDICT_ORDER,
  buildWorkEpisode,
  buildWorkThread,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  draftMissionHandoff,
  draftWorkVerdictPlan,
  latestReviewFor,
  missionHandoffPlanId,
  projectChecks,
  projectFindings,
  reviewExpiredBy,
  simulatePlan,
  summarizeWorkThread,
  type Command,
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

type InquiryCommand = Extract<Command, { type: 'record_inquiry' }>;

/** 记录一条问询并返回稳定 id（来自 inquiry.recorded 事件）。 */
function askInquiry(
  svc: ReturnType<typeof makeService>,
  input: Omit<InquiryCommand, 'type'>,
): string {
  const events = svc.dispatch({ type: 'record_inquiry', ...input });
  const recorded = events.find((event) => event.type === 'inquiry.recorded');
  if (recorded === undefined) throw new Error('问询未记录');
  return recorded.payload['inquiryId'] as string;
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

  it('回合窗口内的改动事实：起始 revision 不计入，最新在前并限量；不产生事件', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '改动事项', { status: 'in_progress' });
    const before = svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '回合前改动',
      files: [{ path: 'before.ts', additions: 1, deletions: 1 }],
    });
    expect(before).toHaveLength(1);
    // 起点 revision 本身就是「回合前」事件的 revision：窗口不含起点。
    const roundRevision = svc.state.project.revision;
    expect(before[0]!.projectRevision).toBe(roundRevision);

    const applied = simulatePlan(
      svc.state,
      [
        {
          type: 'record_change',
          itemId: item,
          commit: 'b'.repeat(40),
          summary: '回合内一',
          files: [{ path: 'b.ts', additions: 2, deletions: 1 }],
        },
        {
          type: 'record_change',
          itemId: item,
          commit: 'c'.repeat(40),
          summary: '回合内二',
          files: [{ path: 'c.ts' }],
        },
      ],
      planContext(svc.state, `work:${item}:${roundRevision}`),
    );
    expect(applied.ok).toBe(true);
    const eventsBefore = applied.state.events.length;

    const result = episode(applied.state, item, { sinceRevision: roundRevision });
    expect(result.changeFacts.map((change) => change.summary)).toEqual([
      '回合内二',
      '回合内一',
    ]);
    expect(result.changeCount).toBe(2);
    expect(result.changeFacts.some((change) => change.summary === '回合前改动')).toBe(false);

    // 无 --since：窗口起点退回最近一个工作回合的 revision，口径相同。
    expect(episode(applied.state, item).changeFacts).toEqual(result.changeFacts);

    // 限量只截断列表，changeCount 仍是截断前的总数。
    const limited = episode(applied.state, item, { sinceRevision: roundRevision, limit: 1 });
    expect(limited.changeFacts.map((change) => change.summary)).toEqual(['回合内二']);
    expect(limited.changeCount).toBe(2);

    // 窗口内没有改动时是空数组，不是 null。
    const empty = episode(applied.state, item, {
      sinceRevision: applied.state.project.revision,
    });
    expect(empty.changeFacts).toEqual([]);
    expect(empty.changeCount).toBe(0);
    expect(empty.changeFacts).not.toBeNull();

    // 排序稳定、只读：连续两次完全一致，事件数不变。
    expect(episode(applied.state, item, { sinceRevision: roundRevision })).toEqual(result);
    expect(applied.state.events.length).toBe(eventsBefore);
  });

  it('无 --since：changes 为 null、plans 为空，契约本身不受影响', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');

    const result = episode(svc.state, item);
    expect(result.changes).toBeNull();
    expect(result.plans).toEqual([]);
    expect(result.contract.changes).toBeUndefined();
    expect(result.contract.target.id).toBe(item);
    expect(result.thread).toEqual({
      previousRound: null,
      pendingHandoffs: [],
      pending: { count: 0, ids: [] },
    });
  });

  it('线程摘要随 work 返回：无 --since 也带上一回合，且与 thread 同口径', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '摘要事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    const roundRevision = svc.state.project.revision;
    const applied = simulatePlan(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '推进' }],
      planContext(svc.state, `work:${item}:${roundRevision}`),
    );
    expect(applied.ok).toBe(true);

    // 不带 --since：上一回合仍然来自全部回合历史，而不是区间。
    const result = episode(applied.state, item);
    const full = buildWorkThread(applied.state, item, { generatedAt: GENERATED_AT });
    expect(result.changes).toBeNull();
    expect(result.thread).toEqual(summarizeWorkThread(full));
    expect(result.thread.previousRound).toMatchObject({
      revision: roundRevision,
      workPlanId: `work:${item}:${roundRevision}`,
      handoffPlanId: `handoff:${item}:${roundRevision}`,
      verdict: 'continue',
      handoff: 'pending',
    });
    expect(result.thread.pendingHandoffs).toEqual([`handoff:${item}:${roundRevision}`]);
    expect(result.thread.pending.count).toBe(full.pending.length);
    expect(result.thread.pending.ids).toEqual(full.pending.map((entry) => entry.id));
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

  it('重开后旧证据 stale，重新提交后恢复；readyToComplete 与 acceptance 各自独立', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '重开审查', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必须有证据',
      required: true,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://old.txt',
      criterionIds: [criterionId],
    });
    submitForReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });
    svc.dispatch({ type: 'reopen_node', nodeId: item });
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'review' });

    const eventsBefore = svc.state.events.length;
    const reopened = episode(svc.state, item);
    expect(svc.state.events.length).toBe(eventsBefore);

    expect(reopened.outcome.status).toBe('review');
    // 验收事实仍通过：条件是 met，旧证据也还挂在条件上。
    expect(reopened.outcome.acceptance.accepted).toBe(true);
    expect(reopened.outcome.review.stale).toEqual([criterionId]);
    expect(reopened.outcome.review.readyToComplete).toBe(false);
    expect(reopened.outcome.review.blockingReasons.join('\n')).toContain('证据已过期');

    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://new.txt',
      criterionIds: [criterionId],
    });
    const refreshed = episode(svc.state, item);
    expect(refreshed.outcome.review.stale).toEqual([]);
    expect(refreshed.outcome.review.readyToComplete).toBe(true);
    expect(refreshed.outcome.review.blockingReasons).toEqual([]);
  });

  it('无 reopen / 条件重置事件时不把历史证据判 stale；条件重置后才 stale', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '历史证据', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '条件一',
      required: true,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://history.txt',
      criterionIds: [criterionId],
    });
    submitForReview(svc, item);

    const before = episode(svc.state, item);
    expect(before.outcome.review.stale).toEqual([]);
    expect(before.outcome.review.readyToComplete).toBe(true);

    // 改描述会重置条件状态，旧证据从这一刻起过期。
    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId,
      description: '条件一（口径变化）',
    });
    const reset = episode(svc.state, item);
    expect(reset.outcome.review.stale).toEqual([criterionId]);
    expect(reset.outcome.review.readyToComplete).toBe(false);
    expect(reset.outcome.acceptance.accepted).toBe(false);
  });

  it('检查失败纳入验收审查：readyToComplete=false，accept 拒绝并列出阻断原因', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '检查失败', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '测试必须通过',
      required: true,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://check.txt',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });
    submitForReview(svc, item);

    const result = episode(svc.state, item);
    const review = result.outcome.review;
    // 结论与 T1 投影完全一致，work 不重新判定。
    expect(review.checks).toEqual(projectChecks(svc.state, item));
    expect(review.checkFailed).toEqual([criterionId]);
    expect(review.checkStale).toEqual([]);
    expect(review.readyToComplete).toBe(false);
    expect(review.blockingReasons.join('\n')).toContain('检查未通过');
    expect(
      result.openQuestions
        .filter((entry) => entry.source === 'check')
        .map((entry) => entry.id),
    ).toEqual([criterionId]);

    const rejected = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '想接受' }),
    );
    expect(rejected.code).toBe('ACCEPTANCE_NOT_MET');
    expect(rejected.details['blockingReasons']).toEqual(review.blockingReasons);

    // 重跑通过后恢复。
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    const passed = episode(svc.state, item);
    expect(passed.outcome.review.checks).toEqual(projectChecks(svc.state, item));
    expect(passed.outcome.review.checkFailed).toEqual([]);
    expect(passed.outcome.review.readyToComplete).toBe(true);
    expect(passed.openQuestions.filter((entry) => entry.source === 'check')).toEqual([]);
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '检查通过' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: '检查通过' }]);
  });

  it('检查过期（条件重置）同样阻断 accept：只复用 projectChecks 的 stale 结论', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '检查过期', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '测试通过',
      required: true,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://a.txt',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    expect(episode(svc.state, item).outcome.review.checkStale).toEqual([]);

    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId,
      description: '新口径',
    });
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://b.txt',
      criterionIds: [criterionId],
    });
    submitForReview(svc, item);

    const result = episode(svc.state, item);
    expect(result.outcome.review.checks).toEqual(projectChecks(svc.state, item));
    expect(result.outcome.review.checkStale).toEqual([criterionId]);
    expect(result.outcome.review.readyToComplete).toBe(false);
    expect(result.outcome.review.blockingReasons.join('\n')).toContain('检查已过期');
    const rejected = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '接受' }),
    );
    expect(rejected.code).toBe('ACCEPTANCE_NOT_MET');
    expect(rejected.message).toContain('检查已过期');
  });

  it('没有检查时验收审查保持原样：checks 全为 none，不新增阻断或待决问题', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '无检查', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '条件',
      required: true,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://ok.txt',
      criterionIds: [criterionId],
    });
    submitForReview(svc, item);

    const result = episode(svc.state, item);
    expect(result.outcome.review.checks).toEqual(projectChecks(svc.state, item));
    expect(result.outcome.review.checks.map((check) => check.outcome)).toEqual(['none']);
    expect(result.outcome.review.checkFailed).toEqual([]);
    expect(result.outcome.review.checkStale).toEqual([]);
    expect(result.outcome.review.readyToComplete).toBe(true);
    expect(result.outcome.review.blockingReasons).toEqual([]);
    expect(result.openQuestions.filter((entry) => entry.source === 'check')).toEqual([]);
  });

  it('无条件 / 可选条件：不误报缺证据，也不阻塞可完成', () => {
    const svc = makeService();

    const noCriteria = addNode(svc, svc.rootId, '无验收条件');
    submitForReview(svc, noCriteria);
    const empty = episode(svc.state, noCriteria);
    expect(empty.outcome.review.criteria).toEqual([]);
    expect(empty.outcome.review.stale).toEqual([]);
    expect(empty.outcome.review.missingEvidence).toEqual([]);
    expect(empty.outcome.review.readyToComplete).toBe(true);

    const optional = addNode(svc, svc.rootId, '可选条件');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: optional,
      description: '可选条件',
      required: false,
    });
    submitForReview(svc, optional);
    const withOptional = episode(svc.state, optional);
    expect(withOptional.outcome.review.criteria).toHaveLength(1);
    expect(withOptional.outcome.review.criteria[0]!.required).toBe(false);
    expect(withOptional.outcome.review.missingEvidence).toEqual([]);
    expect(withOptional.outcome.review.readyToComplete).toBe(true);
  });

  it('裁决 accept：readyToComplete 时生成 complete_node；不满足时拒绝并列出阻断原因', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '可接受');
    submitForReview(svc, item);

    const commands = draftWorkVerdictPlan(svc.state, item, {
      verdict: 'accept',
      reason: '验收通过',
    });
    expect(commands).toEqual([{ type: 'complete_node', nodeId: item, reason: '验收通过' }]);
    const applied = simulatePlan(svc.state, commands, planContext(svc.state, 'W-accept'));
    expect(applied.ok).toBe(true);
    expect(applied.state.items[item]!.status).toBe('completed');

    const noReason = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '  ' }),
    );
    expect(noReason.code).toBe('INVALID_ARGUMENT');

    const blocked = addNode(svc, svc.rootId, '验收未过');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: blocked,
      description: '必须补证据',
      required: true,
    });
    submitForReview(svc, blocked);
    const rejected = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, blocked, { verdict: 'accept', reason: '想直接完成' }),
    );
    expect(rejected).toBeInstanceOf(DomainError);
    expect(rejected.code).toBe('ACCEPTANCE_NOT_MET');
    expect(rejected.message).toContain('必须补证据');
    expect(rejected.details['blockingReasons'] as string[]).not.toHaveLength(0);
  });

  it('裁决 accept 的最小审查门禁：当前 reject 阻断；过期 / approve / 无审查不阻断', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '审查门禁');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '可选条件',
      required: false,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    submitForReview(svc, item);

    // 无审查：不阻断。
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '无审查' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: '无审查' }]);

    // 当前有效的 reject：在生成任何命令前失败，带审查 id、原因、失败条件与下一步。
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '证据不足',
      findings: [{ criterionId, status: 'fail', note: '缺少证明' }],
    });
    const review = latestReviewFor(svc.state, item)!;
    const before = svc.state.project.revision;
    const blocked = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '想直接接受' }),
    );
    expect(blocked).toBeInstanceOf(DomainError);
    expect(blocked.code).toBe('REVIEW_REJECTED');
    expect(blocked.details['reviewId']).toBe(review.reviewId);
    expect(blocked.details['reason']).toBe('证据不足');
    expect(blocked.details['failedCriteria']).toEqual([
      { criterionId, description: '可选条件', status: 'fail', note: '缺少证明' },
    ]);
    expect(blocked.message).toContain('证据不足');
    expect(blocked.message).toContain('可选条件');
    expect(blocked.message).toContain('重审');
    expect(blocked.message).toContain('改判');
    // 失败发生在写入之前：状态与 revision 不变。
    expect(svc.state.project.revision).toBe(before);
    expect(svc.state.items[item]!.status).toBe('review');

    // rework / redirect 不受该门禁影响。
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'rework', reason: '按驳回返工' }).map(
        (command) => command.type,
      ),
    ).toEqual(['change_status', 'add_progress_record']);
    expect(
      draftWorkVerdictPlan(svc.state, item, {
        verdict: 'redirect',
        reason: '换个方向',
        goal: '新方向',
      }).map((command) => command.type),
    ).toEqual(['change_goal', 'add_progress_record']);

    // 审查后契约变更 → 过期 reject 不阻断。
    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId,
      description: '新口径',
    });
    expect(reviewExpiredBy(svc.state, item, review)).not.toBeNull();
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '过期后接受' }).map(
        (command) => command.type,
      ),
    ).toEqual(['complete_node']);

    // approve 不绕过原有验收门禁。
    const gated = addNode(svc, svc.rootId, '验收门禁');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: gated,
      description: '必须补证据',
      required: true,
    });
    submitForReview(svc, gated);
    svc.dispatch({
      type: 'record_review',
      itemId: gated,
      verdict: 'approve',
      reason: '审查通过但验收未过',
    });
    const acceptance = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, gated, { verdict: 'accept', reason: '想直接完成' }),
    );
    expect(acceptance.code).toBe('ACCEPTANCE_NOT_MET');
    expect(acceptance.message).toContain('必须补证据');
  });

  it('审查提醒：自审与审查后改动只提示，不阻止 accept', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '提醒事项');
    submitForReview(svc, item);

    // 没有审查：没有提醒。
    expect(episode(svc.state, item).verdict.reviewWarnings).toEqual([]);

    // 同一操作者审查 → self_review。
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '自审通过',
    });
    expect(episode(svc.state, item).verdict.reviewWarnings.map((warning) => warning.code)).toEqual([
      'self_review',
    ]);

    // 审查后又有改动 → 追加 change_after_review，顺序固定。
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '审查后改动',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 1 }],
    });
    const warned = episode(svc.state, item);
    expect(warned.verdict.id).toBe('accept');
    expect(warned.verdict.reviewWarnings.map((warning) => warning.code)).toEqual([
      'self_review',
      'change_after_review',
    ]);

    // 提醒不是门禁：accept 仍然生成 complete_node。
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '提醒不阻止接受' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: '提醒不阻止接受' }]);

    // 另一个操作者在改动之后审查：独立且审查后无改动，提醒清空。
    svc.withActor({ id: 'reviewer', type: 'user' });
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '独立审查',
    });
    expect(episode(svc.state, item).verdict.reviewWarnings).toEqual([]);
  });

  it('未处置发现提醒：列出 fail / blocked / concern 数量与 id，追加在固定顺序末尾', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '发现提醒事项');
    for (const description of ['失败条件', '无法判断条件', '保留条件']) {
      svc.dispatch({
        type: 'add_criterion',
        nodeId: item,
        description,
        required: false,
      });
    }
    const criteria = svc.state.items[item]!.criteria.map((criterion) => criterion.id);
    submitForReview(svc, item);

    // 裁决由状态与验收决定，与未处置发现无关。
    const before = episode(svc.state, item);
    expect(before.verdict.id).toBe('accept');
    expect(before.verdict.reviewWarnings).toEqual([]);

    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '发现问题',
      findings: [
        { criterionId: criteria[0]!, status: 'fail', note: '没有测试报告' },
        { criterionId: criteria[1]!, status: 'blocked', note: '无法复现' },
      ],
    });
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '保留意见',
      findings: [{ criterionId: criteria[2]!, status: 'concern', note: '先上线' }],
    });

    const findings = projectFindings(svc.state).filter((finding) => finding.itemId === item);
    expect(findings).toHaveLength(3);
    const ids = findings.map((finding) => finding.findingId);

    const warned = episode(svc.state, item);
    expect(warned.verdict.id).toBe('accept');
    expect(warned.verdict.reviewWarnings.map((warning) => warning.code)).toEqual([
      'self_review',
      'open_finding',
    ]);
    const warning = warned.verdict.reviewWarnings.find(
      (entry) => entry.code === 'open_finding',
    );
    expect(warning?.message).toContain('fail 1');
    expect(warning?.message).toContain('blocked 1');
    expect(warning?.message).toContain('concern 1');
    for (const id of ids) expect(warning?.message).toContain(id);
    expect(warning?.reviewId).toBe(findings[0]?.reviewId ?? findings[0]?.reviewEventId);

    // 提醒不是门禁：accept 仍然生成 complete_node。
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '提醒不阻止接受' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: '提醒不阻止接受' }]);

    // 全部处置后提醒立即消失，裁决不变。
    for (const id of ids) {
      svc.dispatch({
        type: 'resolve_finding',
        findingId: id,
        resolution: 'accepted',
        reason: '已处置',
      });
    }
    const cleared = episode(svc.state, item);
    expect(cleared.verdict.id).toBe('accept');
    expect(cleared.verdict.reviewWarnings.some((entry) => entry.code === 'open_finding')).toBe(
      false,
    );
  });

  it('openInquiries：只列该事项 / 所属版本 / 项目范围的 open blocking 问询，最多 5 条；不改变裁决也不阻止 accept', () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V0.1', { type: 'version' });
    const item = addNode(svc, version, '问询事项');
    const other = addNode(svc, version, '其它事项');
    const otherVersion = addNode(svc, svc.rootId, 'V0.2', { type: 'version' });
    submitForReview(svc, item);

    const before = episode(svc.state, item);
    expect(before.verdict.id).toBe('accept');

    const itemInquiry = askInquiry(svc, {
      scope: 'item',
      scopeId: item,
      question: '事项问题',
      options: [{ label: 'A' }, { label: 'B', tradeoff: '稳' }],
      recommendationIndex: 1,
      blocking: true,
    });
    const versionInquiry = askInquiry(svc, {
      scope: 'version',
      scopeId: version,
      question: '版本问题',
      options: [{ label: 'V' }],
      blocking: true,
    });
    const projectInquiry = askInquiry(svc, {
      scope: 'project',
      question: '项目问题',
      options: [{ label: 'P' }],
      blocking: true,
    });
    // 非 blocking、其它事项、其它版本都不进入该事项的问询列表。
    askInquiry(svc, {
      scope: 'item',
      scopeId: item,
      question: '非阻断问题',
      options: [{ label: 'N' }],
      blocking: false,
    });
    askInquiry(svc, {
      scope: 'item',
      scopeId: other,
      question: '其它事项问题',
      options: [{ label: 'O' }],
      blocking: true,
    });
    askInquiry(svc, {
      scope: 'version',
      scopeId: otherVersion,
      question: '其它版本问题',
      options: [{ label: 'X' }],
      blocking: true,
    });

    const result = episode(svc.state, item);
    expect(result.openInquiries.map((entry) => entry.inquiryId).sort()).toEqual(
      [itemInquiry, versionInquiry, projectInquiry].sort(),
    );
    expect(result.openInquiries.find((entry) => entry.inquiryId === itemInquiry)).toEqual({
      inquiryId: itemInquiry,
      question: '事项问题',
      options: [
        { label: 'A', tradeoff: null },
        { label: 'B', tradeoff: '稳' },
      ],
      recommendationIndex: 1,
      scope: 'item',
      askedRevision: expect.any(Number),
    });

    // 问询只作提醒：裁决 id 与审查提醒不变，accept 仍生成 complete_node。
    expect(result.verdict.id).toBe(before.verdict.id);
    expect(result.verdict.reviewWarnings).toEqual(before.verdict.reviewWarnings);
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '问询不阻止接受' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: '问询不阻止接受' }]);

    // 超过上限只保留固定数量的条目。
    for (let index = 0; index < 5; index += 1) {
      askInquiry(svc, {
        scope: 'project',
        question: `项目问题 ${index}`,
        options: [{ label: `P${index}` }],
        blocking: true,
      });
    }
    expect(WORK_OPEN_INQUIRY_LIMIT).toBe(5);
    expect(episode(svc.state, item).openInquiries).toHaveLength(WORK_OPEN_INQUIRY_LIMIT);

    // 回答后立即消失。
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: itemInquiry,
      optionIndex: 1,
      reason: '已决定',
    });
    expect(
      episode(svc.state, item).openInquiries.some((entry) => entry.inquiryId === itemInquiry),
    ).toBe(false);
  });

  it('裁决 rework：review 退回进行中，completed 先重开，各写一条推进记录', () => {
    const svc = makeService();
    const review = addNode(svc, svc.rootId, '待返工');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: review,
      description: '未满足',
      required: true,
    });
    submitForReview(svc, review);

    const fromReview = draftWorkVerdictPlan(svc.state, review, {
      verdict: 'rework',
      reason: '证据不足',
    });
    expect(fromReview.map((command) => command.type)).toEqual([
      'change_status',
      'add_progress_record',
    ]);
    expect(fromReview[0]).toMatchObject({
      type: 'change_status',
      nodeId: review,
      to: 'in_progress',
    });
    const appliedReview = simulatePlan(svc.state, fromReview, planContext(svc.state, 'W-rework-1'));
    expect(appliedReview.ok).toBe(true);
    expect(appliedReview.state.items[review]!.status).toBe('in_progress');
    const reviewRecord = appliedReview.state.progressRecords.at(-1)!;
    expect(reviewRecord.content).toBe('证据不足');
    expect(reviewRecord.decisions).toContain('验收审查');

    const completed = addNode(svc, svc.rootId, '已完成返工');
    submitForReview(svc, completed);
    svc.dispatch({ type: 'complete_node', nodeId: completed });

    const fromCompleted = draftWorkVerdictPlan(svc.state, completed, {
      verdict: 'rework',
      reason: '验收发现遗漏',
    });
    expect(fromCompleted.map((command) => command.type)).toEqual([
      'reopen_node',
      'add_progress_record',
    ]);
    const appliedCompleted = simulatePlan(
      svc.state,
      fromCompleted,
      planContext(svc.state, 'W-rework-2'),
    );
    expect(appliedCompleted.ok).toBe(true);
    expect(appliedCompleted.state.items[completed]!.status).toBe('in_progress');
    expect(appliedCompleted.state.items[completed]!.reopenedCount).toBe(1);
    expect(appliedCompleted.state.progressRecords.at(-1)!.content).toBe('验收发现遗漏');
  });

  it('裁决 redirect：缺新目标拒绝；生成 change_goal + 推进记录并留下目标变更事件', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '要改向', { goal: '旧目标' });

    const missing = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'redirect', reason: '方向调整' }),
    );
    expect(missing.code).toBe('INVALID_ARGUMENT');
    expect(missing.message).toContain('新目标');

    const commands = draftWorkVerdictPlan(svc.state, item, {
      verdict: 'redirect',
      reason: '方向调整',
      goal: '新目标',
    });
    expect(commands.map((command) => command.type)).toEqual([
      'change_goal',
      'add_progress_record',
    ]);
    const applied = simulatePlan(svc.state, commands, planContext(svc.state, 'W-redirect'));
    expect(applied.ok).toBe(true);
    expect(applied.state.items[item]!.goal).toBe('新目标');
    expect(applied.state.events.some((event) => event.type === 'goal.changed')).toBe(true);
    expect(applied.state.progressRecords.at(-1)!.decisions).toContain('新目标');
  });
});

describe('回合回流 draftMissionHandoff', () => {
  const irreversible = new Set(['complete_node', 'cancel_node', 'delete_node']);

  function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
    return addNode(svc, svc.rootId, name, { type: 'version' });
  }

  it('accept：目标事项全部终态时建议完成目标；planId 与 work 变更集独立', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项');
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    const goalId = Object.values(svc.state.goals)[0]!.id;
    submitForReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });

    const handoff = draftMissionHandoff(svc.state, item, {
      verdict: 'accept',
      reason: '验收通过',
    });
    expect(handoff.planId).toBe(missionHandoffPlanId(item, svc.state.project.revision));
    expect(handoff.planId).not.toBe(`work:${item}:${svc.state.project.revision}`);
    expect(handoff.revision).toBe(svc.state.project.revision);
    expect(handoff.applied).toBe(false);
    expect(handoff.commands).toEqual([
      {
        type: 'update_goal',
        goalId,
        patch: { status: 'completed' },
        reason: '回合受理，目标事项已全部终态：验收通过',
      },
    ]);
    expect(handoff.commands.every((command) => !irreversible.has(command.type))).toBe(true);
  });

  it('rework：返工原因补成验收条件，有阻断原因时登记风险；全部可预演', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '待返工', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });

    const handoff = draftMissionHandoff(svc.state, item, {
      verdict: 'rework',
      reason: '证据不足',
    });
    expect(handoff.commands.map((command) => command.type)).toEqual([
      'add_criterion',
      'create_node',
    ]);
    expect(handoff.commands[0]).toMatchObject({
      type: 'add_criterion',
      nodeId: item,
      description: '返工补充：证据不足',
      required: true,
    });
    expect(handoff.commands.every((command) => !irreversible.has(command.type))).toBe(true);

    const applied = simulatePlan(
      svc.state,
      handoff.commands,
      planContext(svc.state, handoff.planId),
    );
    expect(applied.ok).toBe(true);
    expect(applied.state.items[item]!.criteria.some((criterion) => criterion.description === '返工补充：证据不足')).toBe(true);
  });

  it('redirect：未落地时建议改目标、对齐挂载目标并登记方向风险', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '要改向', { goal: '旧目标' });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '旧方向',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });

    const missing = catchDomainError(() =>
      draftMissionHandoff(svc.state, item, { verdict: 'redirect', reason: '方向调整' }),
    );
    expect(missing.code).toBe('INVALID_ARGUMENT');

    const handoff = draftMissionHandoff(svc.state, item, {
      verdict: 'redirect',
      reason: '方向调整',
      goal: '新目标',
    });
    expect(handoff.commands.map((command) => command.type)).toEqual([
      'change_goal',
      'update_goal',
      'create_node',
    ]);
    expect(handoff.commands.every((command) => !irreversible.has(command.type))).toBe(true);

    const applied = simulatePlan(
      svc.state,
      handoff.commands,
      planContext(svc.state, handoff.planId),
    );
    expect(applied.ok).toBe(true);
    expect(applied.state.items[item]!.goal).toBe('新目标');
  });

  it('无建议时返回空命令，而不是编造一条', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '独立事项');
    const handoff = draftMissionHandoff(svc.state, item, {
      verdict: 'accept',
      reason: '验收通过',
    });
    expect(handoff.commands).toEqual([]);
    expect(JSON.stringify(handoff.commands)).toBe('[]');
  });

  it('同一 handoff planId 重复应用在预演阶段即被拒绝', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项');
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    submitForReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });

    const handoff = draftMissionHandoff(svc.state, item, {
      verdict: 'accept',
      reason: '验收通过',
    });
    const first = simulatePlan(
      svc.state,
      handoff.commands,
      planContext(svc.state, handoff.planId),
    );
    expect(first.ok).toBe(true);

    const duplicate = catchDomainError(() =>
      simulatePlan(first.state, handoff.commands, planContext(first.state, handoff.planId)),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.details['planId']).toBe(handoff.planId);
  });
});

describe('回合对账 reconcile/v1 与 accept 门禁', () => {
  function addOptionalCriterion(svc: ReturnType<typeof makeService>, item: string, text = '可选条件'): string {
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: text, required: false });
    return svc.state.items[item]!.criteria.at(-1)!.id;
  }

  function recordContract(
    svc: ReturnType<typeof makeService>,
    item: string,
    criterionId: string,
  ): void {
    svc.dispatch({
      type: 'record_work_contract',
      itemId: item,
      criteriaIds: [criterionId],
      intent: '完成这一回合',
      stopConditions: ['验收通过'],
      reason: '测试契约',
    });
  }

  it('无契约：只有 contract_missing(info)，accept 维持原行为', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '无契约事项');
    submitForReview(svc, item);

    const before = JSON.stringify(svc.state);
    const result = episode(svc.state, item);
    expect(result.reconcile.schemaVersion).toBe(WORK_RECONCILE_SCHEMA_VERSION);
    expect(result.reconcile.contractStatus).toBe('none');
    expect(result.reconcile.deviations.map((entry) => [entry.code, entry.severity])).toEqual([
      ['contract_missing', 'info'],
    ]);
    expect(result.reconcile.deviations[0]!.entityId).toBe(item);
    expect(result.reconcile.deviations[0]!.closeHint).toContain('work contract');
    expect(result.reconcile.ready).toBe(true);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '无契约照常接受' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: '无契约照常接受' }]);
  });

  it('条件未满足：accept 被拒为 WORK_CONTRACT_DEVIATION，补齐事实后偏差消失并通过；rework / redirect 不受影响', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '契约事项');
    const criterionId = addOptionalCriterion(svc, item);
    recordContract(svc, item, criterionId);
    submitForReview(svc, item);

    // 验收只看必要件，所以本事项 acceptance 已通过，但契约条件仍未满足。
    expect(episode(svc.state, item).contract.acceptance.accepted).toBe(true);
    const result = episode(svc.state, item);
    expect(result.reconcile.ready).toBe(false);
    expect(result.reconcile.deviations.map((entry) => entry.code)).toEqual([
      'criterion_unmet',
      'no_evidence',
    ]);
    expect(result.reconcile.deviations.every((entry) => entry.severity === 'blocking')).toBe(true);
    expect(result.reconcile.deviations.every((entry) => entry.entityId === criterionId)).toBe(true);
    for (const deviation of result.reconcile.deviations) {
      expect(deviation.message.length).toBeGreaterThan(0);
      expect(deviation.closeHint).toContain('evidence');
    }

    const rejected = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '想接受' }),
    );
    expect(rejected.code).toBe('WORK_CONTRACT_DEVIATION');
    expect(rejected.details['codes']).toEqual(['criterion_unmet', 'no_evidence']);
    expect(rejected.details['deviations']).toEqual(result.reconcile.deviations);
    for (const deviation of result.reconcile.deviations) {
      expect(rejected.message).toContain(deviation.code);
      expect(rejected.message).toContain(deviation.entityId);
      expect(rejected.message).toContain('rdhub work');
    }

    // rework / redirect 不受契约偏差门禁影响。
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'rework', reason: '先返工' }).map(
        (command) => command.type,
      ),
    ).toEqual(['change_status', 'add_progress_record']);
    expect(
      draftWorkVerdictPlan(svc.state, item, {
        verdict: 'redirect',
        reason: '先改向',
        goal: '新目标',
      }).map((command) => command.type),
    ).toEqual(['change_goal', 'add_progress_record']);

    // 补齐事实（补证据即满足条件）后偏差消失，accept 通过。
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://fixed.txt',
      criterionIds: [criterionId],
    });
    const fixed = episode(svc.state, item);
    expect(fixed.reconcile.deviations).toEqual([]);
    expect(fixed.reconcile.counts).toEqual({ blocking: 0, warning: 0, info: 0, total: 0 });
    expect(fixed.reconcile.ready).toBe(true);
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '补齐事实后接受' }),
    ).toEqual([
      { type: 'complete_node', nodeId: item, reason: '补齐事实后接受' },
    ]);
  });

  it('条件已满足但无证据：no_evidence 阻断并给出补证据关闭提示', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '满足但无证据');
    const criterionId = addOptionalCriterion(svc, item);
    recordContract(svc, item, criterionId);
    submitForReview(svc, item);

    const base = svc.state.items[item]!;
    const state: ProjectState = {
      ...svc.state,
      items: {
        ...svc.state.items,
        [item]: {
          ...base,
          evidence: [],
          criteria: base.criteria.map((criterion) => ({
            ...criterion,
            status: 'met' as const,
            evidenceIds: [],
          })),
        },
      },
    };
    const result = episode(state, item);
    expect(result.reconcile.deviations.map((entry) => entry.code)).toEqual(['no_evidence']);
    expect(result.reconcile.deviations[0]).toMatchObject({
      severity: 'blocking',
      entityId: criterionId,
    });
    expect(result.reconcile.deviations[0]!.closeHint).toContain('补证据');
    const rejected = catchDomainError(() =>
      draftWorkVerdictPlan(state, item, { verdict: 'accept', reason: '想接受' }),
    );
    expect(rejected.code).toBe('WORK_CONTRACT_DEVIATION');
    expect(rejected.details['codes']).toEqual(['no_evidence']);
  });

  it('检查失败与检查过期：blocking，重跑通过后偏差消失', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '检查对账');
    const criterionId = addOptionalCriterion(svc, item, '检查条件');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://check.txt',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });
    recordContract(svc, item, criterionId);
    submitForReview(svc, item);

    const failed = episode(svc.state, item);
    expect(failed.reconcile.deviations.map((entry) => entry.code)).toEqual(['check_failed']);
    expect(failed.reconcile.deviations[0]!.entityId).toBe(criterionId);
    expect(failed.reconcile.deviations[0]!.closeHint).toContain('重跑检查');
    expect(failed.reconcile.deviations[0]!.closeHint).toContain('rdhub check');
    const rejected = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '检查失败想接受' }),
    );
    expect(rejected.code).toBe('WORK_CONTRACT_DEVIATION');
    expect(rejected.details['codes']).toEqual(['check_failed']);

    // 重跑通过后失败偏差消失。
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    expect(episode(svc.state, item).reconcile.deviations).toEqual([]);

    // 条件口径变化让旧检查过期；补新证据保持条件满足，但检查仍 stale。
    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId,
      description: '检查条件（新口径）',
    });
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://check-new.txt',
      criterionIds: [criterionId],
    });
    const stale = episode(svc.state, item);
    expect(stale.reconcile.deviations.map((entry) => entry.code)).toEqual(['check_stale']);
    expect(stale.reconcile.deviations[0]!.closeHint).toContain('重跑检查');
    const staleRejected = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '检查过期想接受' }),
    );
    expect(staleRejected.code).toBe('WORK_CONTRACT_DEVIATION');
    expect(staleRejected.details['codes']).toEqual(['check_stale']);

    // 重跑通过后 stale 消失，accept 通过。
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    expect(episode(svc.state, item).reconcile.deviations).toEqual([]);
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '重跑通过后接受' }),
    ).toEqual([
      { type: 'complete_node', nodeId: item, reason: '重跑通过后接受' },
    ]);
  });

  it('warning 只展示不阻断：改动、未处置发现、未回答问询；同一 revision 输出稳定', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '警告事项');
    const criterionId = addOptionalCriterion(svc, item, '警告条件');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://warn.txt',
      criterionIds: [criterionId],
    });
    recordContract(svc, item, criterionId);
    submitForReview(svc, item);

    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '契约后改动',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 1 }],
    });
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '保留意见',
      findings: [{ criterionId, status: 'concern', note: '上线后再观察' }],
    });
    const inquiryId = askInquiry(svc, {
      scope: 'item',
      scopeId: item,
      question: '是否继续',
      options: [{ label: '是' }],
      blocking: true,
    });

    const before = JSON.stringify(svc.state);
    const result = episode(svc.state, item);
    const again = episode(svc.state, item);
    expect(JSON.stringify(result)).toBe(JSON.stringify(again));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(result.reconcile.deviations.map((entry) => entry.code)).toEqual([
      'change_after_contract',
      'open_finding',
      'unanswered_inquiry',
    ]);
    expect(
      result.reconcile.deviations.map((entry) => [entry.severity, entry.entityId]),
    ).toEqual([
      ['warning', expect.any(String)],
      ['warning', expect.any(String)],
      ['warning', inquiryId],
    ]);
    expect(result.reconcile.deviations[0]!.closeHint).toContain('work ack');
    expect(result.reconcile.deviations[1]!.closeHint).toContain('处置发现');
    expect(result.reconcile.deviations[2]!.closeHint).toContain('回答问询');
    expect(result.reconcile.counts).toEqual({ blocking: 0, warning: 3, info: 0, total: 3 });
    expect(result.reconcile.ready).toBe(true);
    // warning 不阻断 accept。
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: 'warning 不阻断' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: 'warning 不阻断' }]);
  });

  it('demo：可选条件未满足先拒绝 accept，ack 全部 blocking 后通过；work 仍展示已确认理由；同一 revision 输出稳定', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '契约事项');
    const criterionId = addOptionalCriterion(svc, item, '可选条件');
    recordContract(svc, item, criterionId);
    submitForReview(svc, item);

    // acceptance 已通过，但契约里的一条可选条件未满足。
    const before = episode(svc.state, item);
    expect(before.contract.acceptance.accepted).toBe(true);
    expect(before.reconcile.ready).toBe(false);
    expect(before.reconcile.deviations.map((entry) => entry.code)).toEqual([
      'criterion_unmet',
      'no_evidence',
    ]);
    const rejected = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '想直接接受' }),
    );
    expect(rejected.code).toBe('WORK_CONTRACT_DEVIATION');

    const beforeItem = JSON.stringify(svc.state.items[item]);
    const beforeStatus = svc.state.items[item]!.status;
    const beforeRevision = svc.revision;
    const acks = before.reconcile.deviations.map((deviation, index) => {
      const events = svc.dispatch({
        type: 'acknowledge_work_deviation',
        itemId: item,
        code: deviation.code,
        entityId: deviation.entityId,
        reason: `人工确认偏差 ${index + 1}`,
      });
      expect(events).toHaveLength(1);
      expect(events[0]!.type).toBe('work.deviation_acknowledged');
      expect(events[0]!.projectRevision).toBe(beforeRevision + index + 1);
      return events[0]!;
    });

    // ack 只追加事件：事项状态、验收条件、证据、进度与依赖都不变。
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);
    expect(svc.state.items[item]!.status).toBe(beforeStatus);

    const acknowledged = episode(svc.state, item);
    expect(acknowledged.reconcile.ready).toBe(true);
    // counts 仍按 severity 统计；确认不降低严重度。
    expect(acknowledged.reconcile.counts).toEqual({
      blocking: 2,
      warning: 0,
      info: 0,
      total: 2,
    });
    expect(acknowledged.reconcile.deviations).toHaveLength(2);
    for (const [index, deviation] of acknowledged.reconcile.deviations.entries()) {
      const ackEvent = acks[index]!;
      expect(deviation).toMatchObject({
        severity: 'blocking',
        acknowledged: true,
        ackReason: `人工确认偏差 ${index + 1}`,
        ackActorId: 'tester',
        ackEventId: ackEvent.eventId,
        ackRevision: beforeRevision + index + 1,
        ackRecordedAt: ackEvent.occurredAt,
      });
      expect(deviation.ackRecordedAt).not.toBeNull();
      expect(deviation.ackActorId).not.toBeNull();
      // work 输出不隐藏已确认偏差：理由、时间与操作者都仍在投影里。
      expect(deviation.ackReason).toBe(`人工确认偏差 ${index + 1}`);
    }

    // 同一 revision 输出稳定、读投影不修改状态。
    const stateBefore = JSON.stringify(svc.state);
    const first = episode(svc.state, item);
    const second = episode(svc.state, item);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(stateBefore);

    // 全部 blocking 已确认：继续走原有验收门禁并通过 accept。
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '确认偏差后接受' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: '确认偏差后接受' }]);

    // rework / redirect 不受 ack 影响，仍按原规则生成命令。
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'rework', reason: '仍可返工' }).map(
        (command) => command.type,
      ),
    ).toEqual(['change_status', 'add_progress_record']);
    expect(
      draftWorkVerdictPlan(svc.state, item, {
        verdict: 'redirect',
        reason: '仍可改向',
        goal: '新目标',
      }).map((command) => command.type),
    ).toEqual(['change_goal', 'add_progress_record']);

    // 未确认的 blocking 偏差仍拒绝 accept。
    const third = addNode(svc, svc.rootId, '仍有未确认偏差');
    const thirdCriterion = addOptionalCriterion(svc, third, '可选条件');
    recordContract(svc, third, thirdCriterion);
    submitForReview(svc, third);
    const stillBlocked = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, third, { verdict: 'accept', reason: '还有未确认偏差' }),
    );
    expect(stillBlocked.code).toBe('WORK_CONTRACT_DEVIATION');
  });

  it('warning ack：只记录确认、不改变严重度，且 warning 始终不阻断 accept', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '警告事项');
    const criterionId = addOptionalCriterion(svc, item, '警告条件');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://warn.txt',
      criterionIds: [criterionId],
    });
    recordContract(svc, item, criterionId);
    submitForReview(svc, item);
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'b'.repeat(40),
      summary: '契约后改动',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
    });

    const before = episode(svc.state, item);
    expect(before.reconcile.deviations.map((entry) => entry.code)).toEqual([
      'change_after_contract',
    ]);
    const deviation = before.reconcile.deviations[0]!;
    expect(deviation.severity).toBe('warning');
    expect(deviation.acknowledged).toBe(false);
    expect(before.reconcile.ready).toBe(true);
    expect(
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: 'warning 不阻断' }),
    ).toEqual([{ type: 'complete_node', nodeId: item, reason: 'warning 不阻断' }]);

    const beforeItem = JSON.stringify(svc.state.items[item]);
    const events = svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'change_after_contract',
      entityId: deviation.entityId,
      reason: '改动已人工复核',
    });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);

    const after = episode(svc.state, item);
    expect(after.reconcile.counts).toEqual({ blocking: 0, warning: 1, info: 0, total: 1 });
    expect(after.reconcile.deviations[0]).toMatchObject({
      code: 'change_after_contract',
      severity: 'warning',
      acknowledged: true,
      ackReason: '改动已人工复核',
      ackActorId: 'tester',
    });
    expect(after.reconcile.deviations[0]!.ackRecordedAt).toBe(events[0]!.occurredAt);
    expect(after.reconcile.ready).toBe(true);
    expect(
      draftWorkVerdictPlan(svc.state, item, {
        verdict: 'accept',
        reason: '确认 warning 后仍不阻断',
      }),
    ).toEqual([
      { type: 'complete_node', nodeId: item, reason: '确认 warning 后仍不阻断' },
    ]);
  });

  it('直接 complete_node 与批量预演同样被未确认 blocking 偏差阻断；ack 后放行', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '命令层门禁事项');
    const criterionId = addOptionalCriterion(svc, item, '可选条件');
    recordContract(svc, item, criterionId);
    submitForReview(svc, item);

    const reconcile = episode(svc.state, item).reconcile;
    const workError = catchDomainError(() =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '想直接接受' }),
    );
    expect(workError.code).toBe('WORK_CONTRACT_DEVIATION');
    expect(workError.details['codes']).toEqual(['criterion_unmet', 'no_evidence']);
    expect(workError.details['deviations']).toEqual(reconcile.deviations);
    expect(workError.details['contractId']).toBe(reconcile.contractId);

    const before = JSON.stringify(svc.state);
    const direct = catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: item }));
    expect(direct.code).toBe('WORK_CONTRACT_DEVIATION');
    expect(direct.details['codes']).toEqual(workError.details['codes']);
    expect(direct.details['deviations']).toEqual(workError.details['deviations']);
    expect(direct.details['contractId']).toBe(workError.details['contractId']);
    expect(JSON.stringify(svc.state)).toBe(before);

    // 提案批量预演同样在 complete_node 这一步失败，不能借预演绕过。
    const simulated = simulatePlan(
      svc.state,
      [{ type: 'complete_node', nodeId: item }],
      planContext(svc.state, 'P-complete-gate'),
    );
    expect(simulated.ok).toBe(false);
    expect(simulated.failure?.code).toBe('WORK_CONTRACT_DEVIATION');
    expect(simulated.failure?.details['codes']).toEqual(workError.details['codes']);
    expect(simulated.failure?.details['deviations']).toEqual(workError.details['deviations']);
    expect(simulated.failure?.details['contractId']).toBe(workError.details['contractId']);
    expect(JSON.stringify(svc.state)).toBe(before);

    // 全部 blocking 偏差确认后，直接命令继续走原验收门禁并通过。
    for (const deviation of reconcile.deviations) {
      svc.dispatch({
        type: 'acknowledge_work_deviation',
        itemId: item,
        code: deviation.code,
        entityId: deviation.entityId,
        reason: `确认偏差 ${deviation.code}`,
      });
    }
    const events = svc.dispatch({ type: 'complete_node', nodeId: item });
    expect(events.map((event) => event.type)).toEqual(['item.completed']);
    expect(svc.state.items[item]!.status).toBe('completed');
  });

  it('无契约时直接 complete_node 行为不变；系统与版本的完成不受影响', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '无契约事项');
    submitForReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });
    expect(svc.state.items[item]!.status).toBe('completed');

    const system = addNode(svc, svc.rootId, '系统', { type: 'system' });
    svc.dispatch({ type: 'change_status', nodeId: system, to: 'in_progress' });
    svc.dispatch({ type: 'change_status', nodeId: system, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId: system });
    expect(svc.state.systems[system]!.status).toBe('completed');

    const version = addNode(svc, svc.rootId, '版本', { type: 'version' });
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'in_progress' });
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '验收通过后交付',
    });
    svc.dispatch({ type: 'complete_node', nodeId: version });
    expect(svc.state.versions[version]!.status).toBe('completed');
  });
});
