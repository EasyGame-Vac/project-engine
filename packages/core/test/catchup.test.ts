import { describe, expect, it } from 'vitest';
import {
  CATCHUP_SCHEMA_VERSION,
  ProjectService,
  buildCatchup,
  createSequentialIds,
  createSteppingClock,
  projectFindings,
  type BuildCatchupOptions,
  type Catchup,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

type Service = ReturnType<typeof makeService>;

function catchup(state: ProjectState, options: Partial<BuildCatchupOptions> = {}): Catchup {
  return buildCatchup(state, { sinceRevision: 0, ...options });
}

function addVersion(svc: Service, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

/** 把一个无子事项推进到 review，便于完成 / 审查。 */
function toReview(svc: Service, itemId: string): void {
  const item = svc.state.items[itemId]!;
  if (item.status === 'draft' || item.status === 'not_started') {
    svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'in_progress' });
  }
  svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'review' });
}

function addCriterion(svc: Service, itemId: string, description: string): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required: true });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

function satisfyCriterion(svc: Service, itemId: string, criterionId: string): void {
  svc.dispatch({
    type: 'submit_evidence',
    nodeId: itemId,
    uri: 'file:///proof',
    criterionIds: [criterionId],
  });
  svc.dispatch({ type: 'set_criterion_status', nodeId: itemId, criterionId, status: 'met' });
}

function checkResult(svc: Service, itemId: string, criterionId: string, exitCode: number) {
  return svc.dispatch({
    type: 'record_check',
    nodeId: itemId,
    criterionId,
    command: 'pnpm test',
    exitCode,
  });
}

function recordChange(svc: Service, itemId: string) {
  return svc.dispatch({
    type: 'record_change',
    itemId,
    commit: 'a'.repeat(40),
    summary: '一次改动',
    files: [{ path: 'src/a.ts' }],
  });
}

function disposeRisk(svc: Service, riskId: string, reviewAt?: string) {
  return svc.dispatch({
    type: 'record_risk_disposition',
    riskId,
    decision: 'mitigate',
    reason: '准备降级方案',
    ...(reviewAt === undefined ? {} : { reviewAt }),
  });
}

describe('增量包 catchup/v1', () => {
  it('空窗口显式：eventCount 0、各节 entries 空、next 空，不伪造「一切正常」', () => {
    const svc = makeService();
    const revision = svc.state.project.revision;
    const result = catchup(svc.state, { sinceRevision: revision });

    expect(result.schemaVersion).toBe(CATCHUP_SCHEMA_VERSION);
    expect(result.generatedAt).toBe(svc.state.project.updatedAt);
    expect(result.revision).toBe(revision);
    expect(result.window).toEqual({
      sinceRevision: revision,
      currentRevision: revision,
      eventCount: 0,
    });
    expect(result.sections.work.entries).toEqual([]);
    expect(result.sections.judgment.entries).toEqual([]);
    expect(result.next).toEqual([]);
    expect(result.unknown).toEqual({ unclassifiedEvents: 0, unclassifiedTypes: [] });
  });

  it('同一 revision、同一 sinceRevision 输出完全稳定（generatedAt 由调用方注入）', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.8 });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.2 });

    const options = { sinceRevision: 0, generatedAt: FIXED_START };
    const first = buildCatchup(svc.state, options);
    const second = buildCatchup(svc.state, options);
    expect(second).toEqual(first);
    expect(first.generatedAt).toBe(FIXED_START);
  });

  it('sinceRevision 必须是 0..currentRevision 的整数，越界与 brief --since 同口径', () => {
    const svc = makeService();
    const revision = svc.state.project.revision;
    for (const bad of [-1, revision + 1, 1.5, Number.NaN]) {
      const error = catchDomainError(() =>
        buildCatchup(svc.state, { sinceRevision: bad }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.message).toBe(
        `sinceRevision 必须是 0~${revision} 之间的整数：${bad}`,
      );
    }
  });

  it('完成与重开分别保留：重开为 warning 并带 nextStep；重复完成按合并键保留首末 revision', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '登录', { status: 'in_progress' });

    toReview(svc, item);
    const completed = svc.dispatch({ type: 'complete_node', nodeId: item });
    const firstComplete = completed.find((event) => event.type === 'item.completed')!;
    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '返工' });
    toReview(svc, item);
    const completedAgain = svc.dispatch({ type: 'complete_node', nodeId: item });
    const secondComplete = completedAgain.find((event) => event.type === 'item.completed')!;

    const result = catchup(svc.state);
    const work = result.sections.work.entries;
    const done = work.filter((entry) => entry.code === 'item_completed');
    const reopened = work.filter((entry) => entry.code === 'item_reopened');

    expect(done).toHaveLength(1);
    expect(reopened).toHaveLength(1);
    expect(done[0]!.entityId).toBe(item);
    expect(done[0]!.eventIds).toHaveLength(2);
    expect(done[0]!.firstRevision).toBe(firstComplete.projectRevision);
    expect(done[0]!.lastRevision).toBe(secondComplete.projectRevision);
    expect(done[0]!.firstRevision).toBeLessThan(done[0]!.lastRevision);
    expect(reopened[0]!.entityId).toBe(item);
    expect(reopened[0]!.severity).toBe('warning');
    expect(reopened[0]!.nextStep.trim().length).toBeGreaterThan(0);
  });

  it('进度回退单独成条：to < from 为 warning，其余进度变化留给 unknown', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const since = svc.state.project.revision;
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.2 });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.8 });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.3 });

    const result = catchup(svc.state, { sinceRevision: since });
    const regressed = result.sections.work.entries.filter(
      (entry) => entry.code === 'progress_regressed',
    );
    expect(regressed).toHaveLength(1);
    expect(regressed[0]!.severity).toBe('warning');
    expect(regressed[0]!.message).toContain('0.8 → 0.3');
    expect(regressed[0]!.eventIds).toHaveLength(1);
    // 0.2 → 0.8 不是回退：不猜测语义，只计入 unknown。
    expect(result.unknown.unclassifiedTypes).toContain('item.progress_changed');
    expect(result.unknown.unclassifiedEvents).toBe(2);
  });

  it('提案状态复用既有投影：pending → approved → rejected / applied 都由事件事实决定', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'record_proposal',
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: svc.state.project.revision,
      reason: '暂停事项',
      commands: [{ type: 'change_status', nodeId: item, to: 'paused' }],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 1, removed: 0 },
    });

    const pending = catchup(svc.state).sections.judgment.entries.find(
      (entry) => entry.code === 'proposal_pending',
    );
    expect(pending?.entityId).toBe('proposal-1');

    svc.dispatch({ type: 'resolve_proposal', proposalId: 'proposal-1', decision: 'approve' });
    const approved = catchup(svc.state).sections.judgment.entries.find(
      (entry) => entry.code === 'proposal_approved',
    );
    expect(approved?.entityId).toBe('proposal-1');
    expect(approved?.nextStep).toContain('rdhub plan apply proposal-1');

    // 模拟 plan apply：同一 planId 的命令事件即应用事实。
    const applied = new ProjectService(svc.state, {
      context: {
        ids: createSequentialIds(9000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'plan-apply', type: 'agent' },
        plan: { id: 'plan-1', reason: '暂停事项' },
      },
    });
    applied.dispatch({ type: 'change_status', nodeId: item, to: 'paused' });
    const appliedEntry = catchup(applied.state).sections.judgment.entries.find(
      (entry) => entry.code === 'proposal_applied',
    );
    expect(appliedEntry?.entityId).toBe('proposal-1');
    expect(appliedEntry?.lastRevision).toBe(applied.state.project.revision);

    const rejectedSvc = makeService();
    rejectedSvc.dispatch({
      type: 'record_proposal',
      proposalId: 'proposal-2',
      planId: 'plan-2',
      baselineRevision: rejectedSvc.state.project.revision,
      reason: '重新规划',
      commands: [{ type: 'set_project_direction', expectation: '方向' }],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 1, updated: 0, removed: 0 },
    });
    rejectedSvc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal-2',
      decision: 'reject',
      reason: '不采纳',
    });
    const rejected = catchup(rejectedSvc.state).sections.judgment.entries.find(
      (entry) => entry.code === 'proposal_rejected',
    );
    expect(rejected?.entityId).toBe('proposal-2');
    expect(rejected?.severity).toBe('warning');
  });

  it('问询、审查与发现：打开 / 回答、驳回 / 通过、处置都进入判断分节', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '通过', required: true });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    toReview(svc, item);

    const inquiryEvents = svc.dispatch({
      type: 'record_inquiry',
      question: '是否继续？',
      scope: 'item',
      scopeId: item,
      options: [{ label: '继续' }],
      blocking: true,
    });
    const inquiryId = inquiryEvents.find((event) => event.type === 'inquiry.recorded')!
      .payload['inquiryId'] as string;
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId,
      optionIndex: 0,
      reason: '确认继续',
    });

    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '证据不足',
      findings: [{ criterionId, status: 'fail', note: '没有测试报告' }],
    });
    const findingId = projectFindings(svc.state)[0]!.findingId;
    svc.dispatch({
      type: 'resolve_finding',
      findingId,
      resolution: 'fixed',
      reason: '已补测试',
    });

    const judgment = catchup(svc.state).sections.judgment.entries;
    expect(judgment.find((entry) => entry.code === 'inquiry_opened')?.entityId).toBe(inquiryId);
    expect(judgment.find((entry) => entry.code === 'inquiry_answered')?.entityId).toBe(
      inquiryId,
    );
    expect(judgment.find((entry) => entry.code === 'review_rejected')?.entityId).toBe(item);
    expect(judgment.find((entry) => entry.code === 'finding_resolved')?.entityId).toBe(
      findingId,
    );

    const approveSvc = makeService();
    const approveItem = addNode(approveSvc, approveSvc.state.project.rootId, '事项', {
      status: 'in_progress',
    });
    toReview(approveSvc, approveItem);
    approveSvc.dispatch({
      type: 'record_review',
      itemId: approveItem,
      verdict: 'approve',
      reason: '满足',
    });
    expect(
      catchup(approveSvc.state).sections.judgment.entries.find(
        (entry) => entry.code === 'review_approved',
      )?.entityId,
    ).toBe(approveItem);
  });

  it('未归类事件只计数并列出类型，固定字典序，不推断语义', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const since = svc.state.project.revision;
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'paused' });
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'in_progress' });

    const result = catchup(svc.state, { sinceRevision: since });
    expect(result.window.eventCount).toBe(2);
    expect(result.unknown.unclassifiedEvents).toBe(2);
    expect(result.unknown.unclassifiedTypes).toEqual(['item.status_changed']);
    expect(result.sections.work.entries).toEqual([]);
    expect(result.sections.judgment.entries).toEqual([]);
  });

  it('版本过滤只保留该版本范围与项目级条目；limit 按节截断并保留 total', () => {
    const svc = makeService();
    const versionA = addVersion(svc, 'V-A');
    const versionB = addVersion(svc, 'V-B');
    const itemA = addNode(svc, versionA, 'A 事项', { status: 'in_progress' });
    const itemB = addNode(svc, versionB, 'B 事项', { status: 'in_progress' });
    for (const item of [itemA, itemB]) {
      toReview(svc, item);
      svc.dispatch({ type: 'complete_node', nodeId: item });
    }

    const all = catchup(svc.state);
    expect(
      all.sections.work.entries.filter((entry) => entry.code === 'item_completed'),
    ).toHaveLength(2);

    const filtered = catchup(svc.state, { versionId: 'V-A' });
    expect(filtered.versionId).toBe(versionA);
    const completed = filtered.sections.work.entries.filter(
      (entry) => entry.code === 'item_completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]!.entityId).toBe(itemA);

    const limited = catchup(svc.state, { limit: 1 });
    expect(limited.sections.work.entries).toHaveLength(1);
    expect(limited.sections.work.total).toBeGreaterThan(1);
    expect(limited.sections.work.truncated).toBe(true);
  });

  it('next 按 severity → 分节 → code → lastRevision 倒序取前 3，每条带关闭提示', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    toReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });
    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '返工' });

    const result = catchup(svc.state);
    expect(result.next.length).toBeGreaterThan(0);
    expect(result.next.length).toBeLessThanOrEqual(3);
    expect(result.next[0]!.severity).toBe('warning');
    for (const entry of result.next) {
      expect(entry.nextStep.trim().length).toBeGreaterThan(0);
    }
  });

  it('分节固定顺序追加 acceptance、risk，且 today 缺省取项目更新时间的日期', () => {
    const svc = makeService();
    const result = catchup(svc.state);
    expect(Object.keys(result.sections)).toEqual(['work', 'judgment', 'acceptance', 'risk']);
    expect(result.today).toBe(svc.state.project.updatedAt.slice(0, 10));
    expect(catchup(svc.state, { today: '2030-01-02' }).today).toBe('2030-01-02');

    const error = catchDomainError(() => catchup(svc.state, { today: '2030-02-30' }));
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('criterion_reset 只认 from=met→非 met 或 resetStatus=true，不把状态未变的更新算重置', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item, '测试通过');
    satisfyCriterion(svc, item, criterionId);
    const since = svc.state.project.revision;

    // 只改 required：描述与状态都没变，resetStatus=false，不是重置。
    const requiredOnly = svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId,
      required: false,
    });
    const unmet = svc.dispatch({
      type: 'set_criterion_status',
      nodeId: item,
      criterionId,
      status: 'unmet',
    });
    // 改描述：resetStatus=true，即使没有 from / to 也是重置。
    const retext = svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId,
      description: '新口径',
    });

    const result = catchup(svc.state, { sinceRevision: since });
    const resets = result.sections.acceptance.entries.filter(
      (entry) => entry.code === 'criterion_reset',
    );
    expect(resets).toHaveLength(1);
    expect(resets[0]!.eventIds).toEqual([unmet[0]!.eventId, retext[0]!.eventId]);
    expect(resets[0]!.eventIds).not.toContain(requiredOnly[0]!.eventId);
    expect(resets[0]!.severity).toBe('warning');
    expect(resets[0]!.nextStep.trim().length).toBeGreaterThan(0);
    // 无法证明是重置的更新只保留未归类计数。
    expect(result.unknown.unclassifiedEvents).toBe(1);
  });

  it('check_failed / check_regressed 只在同一事项、同一条件内成立', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const a = addCriterion(svc, item, '条件 A');
    const b = addCriterion(svc, item, '条件 B');
    const other = addNode(svc, svc.state.project.rootId, '另一事项', { status: 'in_progress' });
    const c = addCriterion(svc, other, '条件 C');
    const since = svc.state.project.revision;

    checkResult(svc, item, a, 0);
    const failB = checkResult(svc, item, b, 1);
    // 跨条件：A 通过、B 失败，不构成回归。
    let result = catchup(svc.state, { sinceRevision: since });
    expect(
      result.sections.acceptance.entries.some((entry) => entry.code === 'check_regressed'),
    ).toBe(false);

    const failA = checkResult(svc, item, a, 1);
    // 跨事项：另一事项只有失败，没有通过，不构成回归。
    const failC = checkResult(svc, other, c, 1);

    result = catchup(svc.state, { sinceRevision: since });
    const regressions = result.sections.acceptance.entries.filter(
      (entry) => entry.code === 'check_regressed',
    );
    expect(regressions).toHaveLength(1);
    expect(regressions[0]!.entityId).toBe(item);
    expect(regressions[0]!.eventIds).toEqual([failA[0]!.eventId]);
    expect(regressions[0]!.eventIds).not.toContain(failB[0]!.eventId);
    expect(regressions[0]!.eventIds).not.toContain(failC[0]!.eventId);

    const failed = result.sections.acceptance.entries.filter(
      (entry) => entry.code === 'check_failed',
    );
    expect(failed.find((entry) => entry.entityId === item)!.eventIds).toEqual([
      failB[0]!.eventId,
      failA[0]!.eventId,
    ]);
  });

  it('check_stale_after_change 只报窗口内明确先后，并只针对该条件最新检查', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item, '测试通过');
    satisfyCriterion(svc, item, criterionId);
    const since = svc.state.project.revision;

    const firstCheck = checkResult(svc, item, criterionId, 0);
    recordChange(svc, item);
    // 改动后重跑：最新检查晚于改动，不算过期。
    const secondCheck = checkResult(svc, item, criterionId, 0);
    let result = catchup(svc.state, { sinceRevision: since });
    expect(
      result.sections.acceptance.entries.some(
        (entry) => entry.code === 'check_stale_after_change',
      ),
    ).toBe(false);

    // 完成再重开：最新检查早于重开，标过期。
    toReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });
    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '返工' });
    result = catchup(svc.state, { sinceRevision: since });
    const stale = result.sections.acceptance.entries.find(
      (entry) => entry.code === 'check_stale_after_change',
    );
    expect(stale).toBeDefined();
    expect(stale!.eventIds).toEqual([secondCheck[0]!.eventId]);
    expect(stale!.eventIds).not.toContain(firstCheck[0]!.eventId);
    expect(stale!.nextStep.trim().length).toBeGreaterThan(0);

    // 重开后再次检查：最新检查晚于重开，过期消失。
    checkResult(svc, item, criterionId, 0);
    result = catchup(svc.state, { sinceRevision: since });
    expect(
      result.sections.acceptance.entries.some(
        (entry) => entry.code === 'check_stale_after_change',
      ),
    ).toBe(false);
  });

  it('evidence_submitted 进入验收分节并带关闭提示', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item, '测试通过');
    const since = svc.state.project.revision;
    const events = svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'file:///proof',
      criterionIds: [criterionId],
    });

    const entry = catchup(svc.state, { sinceRevision: since }).sections.acceptance.entries.find(
      (candidate) => candidate.code === 'evidence_submitted',
    )!;
    expect(entry.entityId).toBe(item);
    expect(entry.eventIds).toEqual([events[0]!.eventId]);
    expect(entry.message).toContain('file:///proof');
    expect(entry.severity).toBe('info');
    expect(entry.nextStep.trim().length).toBeGreaterThan(0);
  });

  it('risk 分节：opened / disposed / overdue / closed 来自明确事实，无复核点不伪造过期', () => {
    const svc = makeService();
    const since = svc.state.project.revision;
    const risk = addNode(svc, svc.state.project.rootId, '依赖风险', {
      type: 'risk',
      status: 'in_progress',
    });
    const task = addNode(svc, svc.state.project.rootId, '普通事项', { status: 'in_progress' });
    const noReview = addNode(svc, svc.state.project.rootId, '无复核点风险', {
      type: 'risk',
      status: 'in_progress',
    });
    const disposition = disposeRisk(svc, risk, '2026-11-01');
    disposeRisk(svc, noReview);

    const result = catchup(svc.state, { sinceRevision: since, today: '2026-11-24' });
    const entries = result.sections.risk.entries;
    const opened = entries.filter((entry) => entry.code === 'risk_opened');
    expect(opened.map((entry) => entry.entityId).sort()).toEqual([risk, noReview].sort());
    expect(opened.some((entry) => entry.entityId === task)).toBe(false);

    const disposed = entries.find(
      (entry) => entry.code === 'risk_disposed' && entry.entityId === risk,
    )!;
    expect(disposed.eventIds).toEqual([disposition[0]!.eventId]);
    expect(disposed.severity).toBe('info');

    const overdue = entries.filter((entry) => entry.code === 'risk_review_overdue');
    expect(overdue).toHaveLength(1);
    expect(overdue[0]!.entityId).toBe(risk);
    expect(overdue[0]!.eventIds).toEqual([disposition[0]!.eventId]);
    expect(overdue[0]!.nextStep.trim().length).toBeGreaterThan(0);

    // 更新为未来复核点后不再过期；关闭风险留下 risk_closed。
    disposeRisk(svc, risk, '2026-12-31');
    submitForReview(svc, risk);
    svc.dispatch({ type: 'complete_node', nodeId: risk, reason: '影响已接受' });
    const after = catchup(svc.state, { sinceRevision: since, today: '2026-11-24' });
    expect(
      after.sections.risk.entries.some(
        (entry) => entry.code === 'risk_review_overdue' && entry.entityId === risk,
      ),
    ).toBe(false);
    expect(
      after.sections.risk.entries.find((entry) => entry.code === 'risk_closed')?.entityId,
    ).toBe(risk);
  });

  it('风险实体已删除时保持未知，不猜 risk_opened', () => {
    const svc = makeService();
    const since = svc.state.project.revision;
    const risk = addNode(svc, svc.state.project.rootId, '将被删除的风险', { type: 'risk' });
    svc.dispatch({ type: 'delete_node', nodeId: risk });

    const result = catchup(svc.state, { sinceRevision: since });
    expect(result.sections.risk.entries).toEqual([]);
    expect(result.unknown.unclassifiedEvents).toBeGreaterThan(0);
  });

  it('版本过滤：acceptance / risk 条目按事项所属版本归属，窗口与未归类统计保持全量', () => {
    const svc = makeService();
    const versionA = addVersion(svc, 'V-A');
    const versionB = addVersion(svc, 'V-B');
    const since = svc.state.project.revision;

    const itemA = addNode(svc, versionA, 'A 事项', { status: 'in_progress' });
    const itemB = addNode(svc, versionB, 'B 事项', { status: 'in_progress' });
    const criterionA = addCriterion(svc, itemA, 'A 条件');
    const criterionB = addCriterion(svc, itemB, 'B 条件');
    checkResult(svc, itemA, criterionA, 1);
    checkResult(svc, itemB, criterionB, 1);

    const riskA = addNode(svc, versionA, 'A 风险', { type: 'risk', status: 'in_progress' });
    const riskB = addNode(svc, versionB, 'B 风险', { type: 'risk', status: 'in_progress' });
    disposeRisk(svc, riskA, '2026-11-01');
    disposeRisk(svc, riskB, '2026-11-01');

    const all = catchup(svc.state, { sinceRevision: since, today: '2026-11-24' });
    const filtered = catchup(svc.state, {
      sinceRevision: since,
      today: '2026-11-24',
      versionId: 'V-A',
    });
    expect(filtered.versionId).toBe(versionA);
    expect(filtered.window).toEqual(all.window);
    expect(filtered.unknown).toEqual(all.unknown);

    const acceptanceEntities = filtered.sections.acceptance.entries.map(
      (entry) => entry.entityId,
    );
    expect(acceptanceEntities).toContain(itemA);
    expect(acceptanceEntities).not.toContain(itemB);
    const riskEntities = filtered.sections.risk.entries.map((entry) => entry.entityId);
    expect(riskEntities).toContain(riskA);
    expect(riskEntities).not.toContain(riskB);
  });

  it('Demo：条件重置、检查回归、风险复核过期同时出现，JSON 两次输出一致', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '登录', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item, '测试通过');
    satisfyCriterion(svc, item, criterionId);
    const since = svc.state.project.revision;

    svc.dispatch({ type: 'set_criterion_status', nodeId: item, criterionId, status: 'unmet' });
    checkResult(svc, item, criterionId, 0);
    checkResult(svc, item, criterionId, 1);
    const risk = addNode(svc, svc.state.project.rootId, '依赖风险', {
      type: 'risk',
      status: 'in_progress',
    });
    disposeRisk(svc, risk, '2026-01-01');

    const options = { sinceRevision: since, today: '2026-06-01', generatedAt: FIXED_START };
    const first = buildCatchup(svc.state, options);
    const second = buildCatchup(svc.state, options);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));

    const codes = [
      ...first.sections.acceptance.entries,
      ...first.sections.risk.entries,
    ].map((entry) => entry.code);
    expect(codes).toContain('criterion_reset');
    expect(codes).toContain('check_regressed');
    expect(codes).toContain('risk_review_overdue');
  });
});
