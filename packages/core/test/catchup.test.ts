import { describe, expect, it } from 'vitest';
import {
  CATCHUP_CODES,
  CATCHUP_EVENT_IDS_LIMIT,
  CATCHUP_NARRATIVE_SCHEMA_VERSION,
  CATCHUP_NEXT_PRIORITY,
  CATCHUP_SCHEMA_VERSION,
  CATCHUP_SECTIONS,
  CATCHUP_SECTION_TITLE,
  ProjectService,
  buildCatchup,
  createSequentialIds,
  createSteppingClock,
  projectFindings,
  renderCatchupMarkdown,
  validateCatchupNarrative,
  type BuildCatchupOptions,
  type Catchup,
  type CatchupEntry,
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

/** 每次用不同的合法 commit，避免同一事项重复改动被拒绝。 */
function recordCommit(svc: Service, itemId: string, index: number) {
  return svc.dispatch({
    type: 'record_change',
    itemId,
    commit: index.toString(16).padStart(40, '0'),
    summary: `改动 ${index}`,
    files: [{ path: 'src/a.ts' }],
  });
}

function addVersionInReview(svc: Service, name: string): string {
  const id = addNode(svc, svc.state.project.rootId, name, { type: 'version' });
  svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: `${name} 的交付` } });
  const status = svc.state.versions[id]!.status;
  if (status === 'draft' || status === 'not_started') {
    svc.dispatch({ type: 'change_status', nodeId: id, to: 'in_progress' });
  }
  if (svc.state.versions[id]!.status !== 'review') {
    svc.dispatch({ type: 'change_status', nodeId: id, to: 'review' });
  }
  return id;
}

function addGoal(svc: Service, versionId: string, name: string): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
    itemIds: [],
  })[0]!.nodeId!;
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

  it('分节固定顺序追加 acceptance、risk、agent、delivery、promise，且 today 缺省取项目更新时间的日期', () => {
    const svc = makeService();
    const result = catchup(svc.state);
    expect(Object.keys(result.sections)).toEqual(CATCHUP_SECTIONS);
    expect(CATCHUP_SECTIONS).toEqual([
      'work',
      'judgment',
      'acceptance',
      'risk',
      'agent',
      'delivery',
      'promise',
    ]);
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

  it('agent 分节按 actorId + action 聚合：计数保留、eventIds 超上限显式截断、不评价好坏', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const since = svc.state.project.revision;
    for (let index = 0; index < CATCHUP_EVENT_IDS_LIMIT + 1; index += 1) {
      recordCommit(svc, item, index);
    }

    const result = catchup(svc.state, { sinceRevision: since });
    const entries = result.sections.agent.entries.filter(
      (entry) => entry.code === 'change_recorded',
    );
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.entityId).toBe('tester');
    expect(entry.entityName).toBeNull();
    expect(entry.eventIds).toHaveLength(CATCHUP_EVENT_IDS_LIMIT);
    expect(entry.message).toContain(`× ${CATCHUP_EVENT_IDS_LIMIT + 1}`);
    expect(entry.message).toContain('eventIds 已截断');
    expect(entry.firstRevision).toBeLessThan(entry.lastRevision);
    // 只有事实与计数，没有「做得好 / 不好」的评价。
    expect(entry.message).not.toMatch(/好|差|失败|成功/);
  });

  it('agent 分节同一 actor 的不同 action 分开归组，未知 actor 显式显示 id', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    svc.dispatch({ type: 'claim_work', nodeId: item, reason: '开始' });
    svc.dispatch({ type: 'release_work', nodeId: item, reason: '暂停' });

    const entries = catchup(svc.state).sections.agent.entries;
    expect(entries.find((entry) => entry.code === 'work_claimed')?.entityId).toBe('tester');
    expect(entries.find((entry) => entry.code === 'lease_released')?.entityId).toBe(
      'tester',
    );
  });

  it('delivery：ship / hold 照实记录；没有 ship 时只报 ship_missing，不混成 stale', () => {
    const svc = makeService();
    const version = addVersionInReview(svc, 'V1');
    const since = svc.state.project.revision;
    svc.dispatch({
      type: 'record_completion_policy',
      versionId: version,
      requirements: ['require_check'],
      reason: '约束',
    });

    const missing = catchup(svc.state, { sinceRevision: since }).sections.delivery.entries;
    expect(missing.map((entry) => entry.code)).toContain('ship_missing');
    expect(missing.map((entry) => entry.code)).not.toContain('ship_stale');
    expect(missing.find((entry) => entry.code === 'ship_missing')!.severity).toBe(
      'blocking',
    );

    const shipEvents = svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '可交付',
    });
    const ship = catchup(svc.state, { sinceRevision: since }).sections.delivery.entries.find(
      (entry) => entry.code === 'ship_recorded',
    );
    expect(ship?.entityId).toBe(version);
    expect(ship?.eventIds).toEqual([shipEvents[0]!.eventId]);

    const holdEvents = svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'hold',
      reason: '暂缓',
    });
    const afterHold = catchup(svc.state, { sinceRevision: since }).sections.delivery.entries;
    expect(afterHold.find((entry) => entry.code === 'hold_recorded')?.eventIds).toEqual([
      holdEvents[0]!.eventId,
    ]);
  });

  it('delivery：ship 之后窗口内版本级 revision 超过 reviewedRevision 才报 ship_stale', () => {
    const svc = makeService();
    const version = addVersionInReview(svc, 'V1');
    const shipEvents = svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '可交付',
    });
    const shipEvent = shipEvents.find((event) => event.type === 'delivery.recorded')!;
    const reviewedRevision = shipEvent.payload['reviewedRevision'] as number;
    const since = svc.state.project.revision;

    expect(
      catchup(svc.state, { sinceRevision: since }).sections.delivery.entries.some(
        (entry) => entry.code === 'ship_stale',
      ),
    ).toBe(false);

    const policyEvents = svc.dispatch({
      type: 'record_completion_policy',
      versionId: version,
      requirements: ['require_check'],
      reason: '新约束',
    });
    const result = catchup(svc.state, { sinceRevision: since });
    const stale = result.sections.delivery.entries.find(
      (entry) => entry.code === 'ship_stale',
    )!;
    expect(stale).toBeDefined();
    expect(stale.lastRevision).toBe(policyEvents[0]!.projectRevision);
    expect(stale.lastRevision).toBeGreaterThan(reviewedRevision);
    expect(
      result.sections.delivery.entries.some((entry) => entry.code === 'ship_recorded'),
    ).toBe(false);
  });

  it('promise：对账、范围决定与两类策略分别成条', () => {
    const svc = makeService();
    const version = addVersionInReview(svc, 'V1');
    const goal = addGoal(svc, version, '目标');
    const since = svc.state.project.revision;

    svc.dispatch({
      type: 'record_alignment',
      versionId: version,
      promise: svc.state.versions[version]!.description,
      clauses: [{ key: 'clause-1', text: '第一子句', goalIds: [goal] }],
      supportGoals: [],
      reason: '记录对账',
    });
    svc.dispatch({
      type: 'record_scope_change',
      versionId: version,
      targetKind: 'clause',
      targetId: 'clause-1',
      targetSnapshot: '第一子句',
      resolution: 'keep',
      reason: '保留',
    });
    svc.dispatch({
      type: 'record_completion_policy',
      versionId: version,
      requirements: ['require_check'],
      reason: '完成策略',
    });
    svc.dispatch({
      type: 'record_delegation_policy',
      grants: ['delegate_capture'],
      maxCommands: 1,
      maxApprovals: 1,
      reason: '授权',
    });

    const promise = catchup(svc.state, { sinceRevision: since }).sections.promise.entries;
    const codes = promise.map((entry) => entry.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'alignment_recorded',
        'scope_changed',
        'completion_policy_recorded',
        'delegation_policy_recorded',
      ]),
    );
    expect(promise.find((entry) => entry.code === 'alignment_recorded')?.entityId).toBe(
      version,
    );
    expect(promise.find((entry) => entry.code === 'scope_changed')?.message).toContain(
      'keep',
    );
    expect(
      promise.find((entry) => entry.code === 'delegation_policy_recorded')?.entityId,
    ).toBe(svc.state.project.id);
    for (const entry of promise) {
      expect(entry.nextStep.trim().length).toBeGreaterThan(0);
    }
  });

  it('next 固定优先级表锁定 severity → 分节 → code，且 command / todo 恰好一个、不含不可逆命令', () => {
    expect(CATCHUP_NEXT_PRIORITY.length).toBeGreaterThan(0);
    const severityRank = ['blocking', 'warning', 'info'];
    for (let index = 1; index < CATCHUP_NEXT_PRIORITY.length; index += 1) {
      const previous = CATCHUP_NEXT_PRIORITY[index - 1]!;
      const current = CATCHUP_NEXT_PRIORITY[index]!;
      expect(severityRank.indexOf(previous.severity)).toBeLessThanOrEqual(
        severityRank.indexOf(current.severity),
      );
      if (previous.severity === current.severity) {
        expect(CATCHUP_SECTIONS.indexOf(previous.section)).toBeLessThanOrEqual(
          CATCHUP_SECTIONS.indexOf(current.section),
        );
      }
      if (previous.severity === current.severity && previous.section === current.section) {
        expect(CATCHUP_CODES[previous.section].indexOf(previous.code)).toBeLessThanOrEqual(
          CATCHUP_CODES[current.section].indexOf(current.code),
        );
      }
    }

    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    toReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });
    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '返工' });
    recordChange(svc, item);

    const result = catchup(svc.state);
    expect(result.next.length).toBeGreaterThan(0);
    expect(result.next.length).toBeLessThanOrEqual(3);
    const rankOf = (entry: CatchupEntry): number =>
      CATCHUP_NEXT_PRIORITY.findIndex(
        (priority) => priority.section === entry.section && priority.code === entry.code,
      );
    for (let index = 1; index < result.next.length; index += 1) {
      const previous = result.next[index - 1]!;
      const current = result.next[index]!;
      expect(rankOf(previous)).toBeLessThanOrEqual(rankOf(current));
      if (rankOf(previous) === rankOf(current)) {
        expect(previous.lastRevision).toBeGreaterThanOrEqual(current.lastRevision);
      }
    }
    for (const entry of result.next) {
      expect(entry.command === null || entry.todo === null).toBe(true);
      expect(entry.command !== null || entry.todo !== null).toBe(true);
      expect(entry.nextStep).not.toMatch(/rdhub (complete|cancel|delete|reopen)\b/);
      if (entry.command !== null) {
        expect(entry.command.startsWith('rdhub ')).toBe(true);
        expect(entry.command).not.toMatch(/[<\[\]|]|\.\.\./);
      }
    }
  });

  it('Demo：Agent 提案 → 人批准 → 应用 → ship；策略再写入后同时显示 Agent 活动、ship 与 ship_stale', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '实现登录', {
      status: 'in_progress',
    });
    const version = addVersionInReview(svc, 'V1');

    const agent = new ProjectService(svc.state, {
      context: {
        ids: createSequentialIds(9000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'agent-1', type: 'agent' },
      },
    });
    agent.dispatch({
      type: 'record_proposal',
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: agent.state.project.revision,
      reason: '暂停事项',
      commands: [{ type: 'change_status', nodeId: item, to: 'paused' }],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 1, removed: 0 },
    });

    const human = new ProjectService(agent.state, {
      context: {
        ids: createSequentialIds(9500),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'human-1', type: 'user' },
      },
    });
    human.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal-1',
      decision: 'approve',
    });

    const apply = new ProjectService(human.state, {
      context: {
        ids: createSequentialIds(9600),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'human-1', type: 'user' },
        plan: { id: 'plan-1', reason: '暂停事项' },
      },
    });
    apply.dispatch({ type: 'change_status', nodeId: item, to: 'paused' });
    apply.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '可交付',
    });
    const policyEvents = apply.dispatch({
      type: 'record_completion_policy',
      versionId: version,
      requirements: ['require_check'],
      reason: '新约束',
    });

    const result = catchup(apply.state, { sinceRevision: 0 });
    const agentCodes = result.sections.agent.entries.map((entry) => entry.code);
    expect(agentCodes).toContain('plan_proposed');
    expect(agentCodes).toContain('plan_approved');
    expect(agentCodes).not.toContain('verification_recorded');

    const deliveryCodes = result.sections.delivery.entries.map((entry) => entry.code);
    expect(deliveryCodes).toContain('ship_recorded');
    expect(deliveryCodes).toContain('ship_stale');
    const stale = result.sections.delivery.entries.find(
      (entry) => entry.code === 'ship_stale',
    )!;
    expect(stale.lastRevision).toBe(policyEvents[0]!.projectRevision);

    expect(result.sections.promise.entries.map((entry) => entry.code)).toContain(
      'completion_policy_recorded',
    );
  });
});

/** 取 Markdown 中某个 `## ` 标题到下一个 `## ` 之间的内容。 */
function markdownSection(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + heading.length);
  const end = rest.indexOf('\n## ');
  return end === -1 ? rest : rest.slice(0, end);
}

describe('人读简报 catchup brief', () => {
  it('空节写「无」而不是省略；窗口、未归类、截断说明、next、可引用事实固定出现', () => {
    const svc = makeService();
    const revision = svc.state.project.revision;
    const packet = catchup(svc.state, { sinceRevision: revision });
    const markdown = renderCatchupMarkdown(packet);

    expect(markdown).toContain(`# 增量简报 ${CATCHUP_SCHEMA_VERSION}`);
    expect(markdown).toContain(`(${revision}, ${revision}]`);
    expect(markdown).toContain('叙事不是简报内容');

    for (const section of CATCHUP_SECTIONS) {
      const block = markdownSection(
        markdown,
        `## ${CATCHUP_SECTION_TITLE[section]}（${section}）`,
      );
      expect(block).toContain('- 无');
    }

    expect(markdownSection(markdown, '## 未归类')).toContain('- 类型：无');
    expect(markdownSection(markdown, '## 截断说明')).toContain('- 无截断');
    expect(markdownSection(markdown, '## 下一步')).toContain('- 无');
    expect(markdown).toContain('## 可引用事实（0 个）');
  });

  it('Markdown 与 JSON 来自同一个包：条目、截断、next 与可引用 id 一致，且逐字节稳定', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '登录', { status: 'in_progress' });
    toReview(svc, item);
    const completed = svc.dispatch({ type: 'complete_node', nodeId: item });
    const completedEvent = completed.find((event) => event.type === 'item.completed')!;
    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '返工' });

    const options = { sinceRevision: 0, generatedAt: FIXED_START, limit: 1 };
    const packet = buildCatchup(svc.state, options);
    const markdown = renderCatchupMarkdown(packet);

    // 同一 packet 与同一 revision 重新构建都逐字节稳定。
    expect(renderCatchupMarkdown(packet)).toBe(markdown);
    expect(renderCatchupMarkdown(buildCatchup(svc.state, options))).toBe(markdown);
    expect(JSON.stringify(buildCatchup(svc.state, options))).toBe(JSON.stringify(packet));

    const work = packet.sections.work.entries[0]!;
    expect(work.code).toBe('item_completed');
    expect(markdown).toContain(work.message);
    expect(markdown).toContain(`entry:${work.id}`);
    expect(markdown).toContain(`event:${completedEvent.eventId}`);
    expect(markdown).toContain('· 已截断');
    expect(markdown).toContain('已截断 1/');
    expect(markdown).toContain(`## 下一步（前 ${packet.next.length} 条）`);
    for (const entry of packet.next) {
      expect(markdown).toContain(entry.command ?? entry.todo ?? entry.nextStep);
    }
    expect(markdown).toContain(
      `## 可引用事实（${markdown.match(/^- `(?:entry|event):/gm)!.length} 个）`,
    );
  });
});

describe('叙事合同 catchup-narrative/v1', () => {
  /** 建一个有完成事实的包，返回包与第一条 work 条目。 */
  function narrativeFixture(): { svc: Service; packet: Catchup; entry: CatchupEntry } {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '登录', { status: 'in_progress' });
    toReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });
    const packet = catchup(svc.state);
    const entry = packet.sections.work.entries.find((candidate) => candidate.code === 'item_completed')!;
    return { svc, packet, entry };
  }

  it('合法 claim 通过：cites 只接受包内 entry / event id，且不写库、不改 revision、不并入包', () => {
    const { svc, packet, entry } = narrativeFixture();
    const narrative = {
      schemaVersion: CATCHUP_NARRATIVE_SCHEMA_VERSION,
      sinceRevision: packet.window.sinceRevision,
      claims: [
        {
          text: '事项已完成',
          cites: [`entry:${entry.id}`, `event:${entry.eventIds[0]}`],
        },
      ],
    };
    const packetBefore = JSON.stringify(packet);
    const revisionBefore = svc.state.project.revision;

    const result = validateCatchupNarrative(packet, narrative);
    expect(result.accepted).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.rejectedCites).toEqual([]);
    expect(result.claims).toEqual(narrative.claims);

    expect(svc.state.project.revision).toBe(revisionBefore);
    expect(JSON.stringify(packet)).toBe(packetBefore);
    expect(Object.keys(packet)).not.toContain('narrative');
    expect(JSON.stringify(packet)).not.toContain('事项已完成');
  });

  it('未知 cite、重复 cite、空 claim、空 cites 全部拒绝并逐条列出', () => {
    const { packet, entry } = narrativeFixture();
    const base = {
      schemaVersion: CATCHUP_NARRATIVE_SCHEMA_VERSION,
      sinceRevision: packet.window.sinceRevision,
    };

    const unknown = validateCatchupNarrative(packet, {
      ...base,
      claims: [{ text: '编的故事', cites: ['event:no-such-event'] }],
    });
    expect(unknown.accepted).toBe(false);
    expect(unknown.claims).toEqual([]);
    expect(unknown.rejectedCites).toEqual(['event:no-such-event']);
    expect(unknown.warnings.some((warning) => warning.includes('未知引用'))).toBe(true);

    const duplicate = validateCatchupNarrative(packet, {
      ...base,
      claims: [{ text: '重复引用', cites: [`entry:${entry.id}`, `entry:${entry.id}`] }],
    });
    expect(duplicate.accepted).toBe(false);
    expect(duplicate.rejectedCites).toEqual([`entry:${entry.id}`]);
    expect(duplicate.warnings.some((warning) => warning.includes('重复引用'))).toBe(true);

    const emptyText = validateCatchupNarrative(packet, {
      ...base,
      claims: [{ text: '   ', cites: [`entry:${entry.id}`] }],
    });
    expect(emptyText.accepted).toBe(false);
    expect(emptyText.warnings.some((warning) => warning.includes('.text 不能为空'))).toBe(true);

    const emptyCites = validateCatchupNarrative(packet, {
      ...base,
      claims: [{ text: '没有引用', cites: [] }],
    });
    expect(emptyCites.accepted).toBe(false);
    expect(emptyCites.warnings.some((warning) => warning.includes('.cites 至少一条'))).toBe(
      true,
    );

    // 一条坏引用整份拒绝：好的 claim 也不返回。
    const mixed = validateCatchupNarrative(packet, {
      ...base,
      claims: [
        { text: '真实事实', cites: [`entry:${entry.id}`] },
        { text: '虚构事实', cites: ['event:no-such-event'] },
      ],
    });
    expect(mixed.accepted).toBe(false);
    expect(mixed.claims).toEqual([]);
    expect(mixed.rejectedCites).toEqual(['event:no-such-event']);
  });

  it('schemaVersion、sinceRevision 必须与简报一致；非对象输入显式拒绝', () => {
    const { packet, entry } = narrativeFixture();
    const claim = { text: '事项已完成', cites: [`entry:${entry.id}`] };

    const wrongVersion = validateCatchupNarrative(packet, {
      schemaVersion: 'catchup-narrative/v0',
      sinceRevision: packet.window.sinceRevision,
      claims: [claim],
    });
    expect(wrongVersion.accepted).toBe(false);
    expect(wrongVersion.warnings[0]).toContain('schemaVersion');

    const wrongSince = validateCatchupNarrative(packet, {
      schemaVersion: CATCHUP_NARRATIVE_SCHEMA_VERSION,
      sinceRevision: packet.window.sinceRevision + 1,
      claims: [claim],
    });
    expect(wrongSince.accepted).toBe(false);
    expect(wrongSince.warnings[0]).toContain('sinceRevision');

    for (const value of [null, 'narrative', [], 42]) {
      const result = validateCatchupNarrative(packet, value);
      expect(result.accepted).toBe(false);
      expect(result.claims).toEqual([]);
      expect(result.warnings.length).toBeGreaterThan(0);
    }
  });

  it('Demo：brief 可直接贴进对话；引用不存在事件的 claim 被拒绝，改正后通过', () => {
    const { packet, entry } = narrativeFixture();
    const markdown = renderCatchupMarkdown(packet);
    expect(markdown).toContain('## 可引用事实');
    expect(markdown).toContain(`entry:${entry.id}`);

    const base = {
      schemaVersion: CATCHUP_NARRATIVE_SCHEMA_VERSION,
      sinceRevision: packet.window.sinceRevision,
    };
    const bad = validateCatchupNarrative(packet, {
      ...base,
      claims: [{ text: '事项在一件不存在的事件里完成', cites: ['event:missing'] }],
    });
    expect(bad.accepted).toBe(false);
    expect(bad.rejectedCites).toEqual(['event:missing']);

    const fixed = validateCatchupNarrative(packet, {
      ...base,
      claims: [
        { text: '事项已完成', cites: [`entry:${entry.id}`, `event:${entry.eventIds[0]}`] },
      ],
    });
    expect(fixed.accepted).toBe(true);
  });
});
