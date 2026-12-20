import { describe, expect, it } from 'vitest';
import {
  OUTCOME_BOUNDARY_STATEMENT,
  OUTCOME_LEDGER_SCHEMA_VERSION,
  OUTCOME_REPEAT_THRESHOLD,
  OUTCOME_SOURCES,
  OUTCOME_STATUSES,
  PLAN_OUTCOME_SCHEMA_VERSION,
  buildOutcomeLedger,
  buildPlanOutcome,
  buildRecordProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  execute,
  findProposal,
  projectFindings,
  simulatePlan,
  type Command,
  type PlanOutcome,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-21T00:00:00.000Z';

let batchSeq = 0;

/** 每批命令使用独立的 id 空间与继续向前的时钟，避免与既有事件冲突 / 时间倒流。 */
function contextAfter(state: ProjectState, plan?: { id: string; reason: string }) {
  batchSeq += 1;
  const last = state.events.at(-1)?.occurredAt;
  const start =
    last === undefined ? FIXED_START : new Date(Date.parse(last) + 60_000).toISOString();
  return createSystemContext({
    ids: createSequentialIds(batchSeq * 10_000),
    clock: createSteppingClock(start),
    actor: plan === undefined ? { id: 'tester', type: 'user' } : { id: 'plan-apply', type: 'agent' },
    ...(plan === undefined ? {} : { plan }),
  });
}

function run(state: ProjectState, command: Command): ProjectState {
  return execute(state, command, contextAfter(state)).state;
}

function applyPlan(
  state: ProjectState,
  commands: readonly Command[],
  plan: { id: string; reason: string },
): ProjectState {
  const simulation = simulatePlan(state, commands, contextAfter(state, plan));
  if (!simulation.ok) {
    const failure = simulation.failure!;
    throw new Error(
      `应用失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`,
    );
  }
  return simulation.state;
}

let proposalSeq = 0;

interface Proposed {
  state: ProjectState;
  proposalId: string;
  planId: string;
}

interface ProposeOptions {
  proposalId?: string;
  planId?: string;
  reason?: string;
  /** 跳过预演，直接写 record_proposal；用于构造重名 planId 等异常事实。 */
  raw?: boolean;
}

function propose(
  state: ProjectState,
  commands: Command[],
  options: ProposeOptions = {},
): Proposed {
  proposalSeq += 1;
  const proposalId = options.proposalId ?? `proposal-${proposalSeq}`;
  const planId = options.planId ?? `plan-${proposalSeq}`;
  const reason = options.reason ?? '验证提案回执';

  if (options.raw === true) {
    const next = run(state, {
      type: 'record_proposal',
      proposalId,
      planId,
      baselineRevision: state.project.revision,
      reason,
      commands,
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 0, removed: 0 },
    });
    return { state: next, proposalId, planId };
  }

  const built = buildRecordProposalCommand(
    state,
    { proposalId, planId, reason, commands, expectedRevision: state.project.revision },
    contextAfter(state),
  );
  if (!built.ok) {
    throw new Error(`提案预演失败：${built.findings.map((finding) => finding.message).join('；')}`);
  }
  return { state: run(state, built.command), proposalId, planId };
}

function approve(state: ProjectState, proposalId: string): ProjectState {
  return run(state, { type: 'resolve_proposal', proposalId, decision: 'approve' });
}

function reject(state: ProjectState, proposalId: string, reason: string): ProjectState {
  return run(state, { type: 'resolve_proposal', proposalId, decision: 'reject', reason });
}

function applyProposal(state: ProjectState, proposalId: string): ProjectState {
  const proposal = findProposal(state, proposalId);
  return applyPlan(state, proposal.commands, {
    id: proposal.planId,
    reason: proposal.reason,
  });
}

interface Fixture {
  state: ProjectState;
  versionId: string;
  goalId: string;
  itemId: string;
  criterionId: string;
  findingId: string;
  inquiryId: string;
  riskId: string;
}

/** 一次性准备七类来源都能引用的事实；不包含任何提案。 */
function setup(): Fixture {
  const svc = makeService('回执项目');
  const versionId = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
  svc.dispatch({ type: 'update_node', nodeId: versionId, patch: { goal: '交付一句话' } });
  const goalId = svc.dispatch({
    type: 'create_goal',
    name: '目标 A',
    content: '目标内容',
    scope: 'version',
    versionId,
  })[0]!.nodeId!;
  const itemId = addNode(svc, versionId, '事项 A', { status: 'in_progress' });
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '测试通过', required: true });
  const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
  svc.dispatch({
    type: 'record_review',
    itemId,
    verdict: 'reject',
    reason: '验收不通过',
    findings: [{ criterionId, status: 'fail', kind: 'evidence', note: '缺少报告' }],
  });
  const findingId = projectFindings(svc.state)[0]!.findingId;
  const inquiryId = String(
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'project',
      question: '要不要做？',
      options: [{ label: '做' }, { label: '不做' }],
      blocking: false,
    })[0]!.payload['inquiryId'],
  );
  const riskId = addNode(svc, svc.rootId, '供应链风险', {
    type: 'risk',
    metadata: { severity: 'high' },
  });
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses: [
      { key: 'c1', text: '子句一', goalIds: [goalId] },
      { key: 'c2', text: '子句二', goalIds: [] },
    ],
    supportGoals: [],
    reason: '初始对账',
  });
  svc.dispatch({
    type: 'record_experience',
    versionId,
    scenarioKey: 'login',
    title: '登录',
    expectation: '能登录',
    description: '登录成功',
    outcome: 'pass',
    reason: '手工走了一遍',
  });
  svc.dispatch({
    type: 'record_check',
    nodeId: itemId,
    criterionId,
    command: 'pnpm test',
    exitCode: 0,
  });
  return {
    state: svc.state,
    versionId,
    goalId,
    itemId,
    criterionId,
    findingId,
    inquiryId,
    riskId,
  };
}

/** 七类可复核命令各一条；顺序即 target 输出顺序。 */
function reviewableCommands(fixture: Fixture): Command[] {
  return [
    {
      type: 'resolve_finding',
      findingId: fixture.findingId,
      resolution: 'fixed',
      reason: '已补充报告',
    },
    { type: 'answer_inquiry', inquiryId: fixture.inquiryId, optionIndex: 0, reason: '选做' },
    {
      type: 'record_alignment',
      versionId: fixture.versionId,
      promise: '交付一句话',
      clauses: [
        { key: 'c1', text: '子句一', goalIds: [fixture.goalId] },
        { key: 'c2', text: '子句二', goalIds: [] },
      ],
      supportGoals: [],
      reason: '重新对账',
    },
    {
      type: 'record_scope_change',
      versionId: fixture.versionId,
      targetKind: 'clause',
      targetId: 'c1',
      targetSnapshot: '子句一',
      resolution: 'keep',
      reason: '保持范围',
    },
    {
      type: 'record_experience',
      versionId: fixture.versionId,
      scenarioKey: 'login',
      title: '登录',
      expectation: '能登录',
      description: '再次登录',
      outcome: 'pass',
      reason: '再走一遍',
    },
    {
      type: 'record_risk_disposition',
      riskId: fixture.riskId,
      decision: 'mitigate',
      reason: '锁定备选供应商',
      reviewAt: '2026-12-20',
    },
    {
      type: 'record_check',
      nodeId: fixture.itemId,
      criterionId: fixture.criterionId,
      command: 'pnpm test',
      exitCode: 0,
    },
  ];
}

function targetOf(outcome: PlanOutcome, ref: string) {
  const target = outcome.targets.find((entry) => entry.ref === ref);
  if (target === undefined) throw new Error(`没有 target：${ref}`);
  return target;
}

describe('plan-outcome/v1', () => {
  it('协议常量固定：七类来源、三种状态与边界声明', () => {
    expect(PLAN_OUTCOME_SCHEMA_VERSION).toBe('plan-outcome/v1');
    expect(OUTCOME_SOURCES).toEqual([
      'finding',
      'inquiry',
      'alignment',
      'scope',
      'experience',
      'risk',
      'check',
    ]);
    expect(OUTCOME_STATUSES).toEqual(['closed', 'open', 'unknown']);
    expect(OUTCOME_BOUNDARY_STATEMENT).toContain('不证明根因消除');
    expect(OUTCOME_BOUNDARY_STATEMENT).toContain('不重新判定审查、验收或交付');
    expect(OUTCOME_BOUNDARY_STATEMENT).toContain('不推荐完成、取消或删除');
  });

  it('提案不存在 / 重名 / 空引用：固定错误码，不静默选一个', () => {
    const svc = makeService();
    expect(
      catchDomainError(() => buildPlanOutcome(svc.state, 'missing', { generatedAt: GENERATED_AT }))
        .code,
    ).toBe('NODE_NOT_FOUND');
    expect(
      catchDomainError(() => buildPlanOutcome(svc.state, '   ', { generatedAt: GENERATED_AT })).code,
    ).toBe('INVALID_ARGUMENT');

    const command: Command = { type: 'change_status', nodeId: 'nope', to: 'in_progress' };
    const first = propose(svc.state, [command], {
      raw: true,
      proposalId: 'proposal-a',
      planId: 'shared-plan',
    });
    const second = propose(first.state, [command], {
      raw: true,
      proposalId: 'proposal-b',
      planId: 'shared-plan',
    });
    const error = catchDomainError(() =>
      buildPlanOutcome(second.state, 'shared-plan', { generatedAt: GENERATED_AT }),
    );
    expect(error.code).toBe('DUPLICATE');
    expect(error.details['candidates']).toEqual(['proposal-b', 'proposal-a']);
  });

  it('注入参数 Fail Fast：generatedAt 必填，today 必须是真实日期', () => {
    const svc = makeService();
    expect(
      catchDomainError(() => buildPlanOutcome(svc.state, 'x', { generatedAt: '' })).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        buildPlanOutcome(svc.state, 'x', { generatedAt: GENERATED_AT, today: '2026-02-30' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('未应用提案显式 not_applied：proposed / approved / rejected 都不伪造回执', () => {
    const fixture = setup();
    const proposed = propose(fixture.state, [
      {
        type: 'resolve_finding',
        findingId: fixture.findingId,
        resolution: 'fixed',
        reason: '修好了',
      },
    ]);

    const proposedOutcome = buildPlanOutcome(proposed.state, proposed.proposalId, {
      generatedAt: GENERATED_AT,
    });
    expect(proposedOutcome.state).toBe('not_applied');
    expect(proposedOutcome.proposal.status).toBe('proposed');
    expect(proposedOutcome.targets).toEqual([]);
    expect(proposedOutcome.notAppliedReason).toContain('proposed');
    expect(proposedOutcome.counts).toEqual({
      targets: 0,
      closed: 0,
      open: 0,
      unknown: 0,
      unobservableCommands: 0,
    });

    const approvedState = approve(proposed.state, proposed.proposalId);
    const approvedOutcome = buildPlanOutcome(approvedState, proposed.proposalId, {
      generatedAt: GENERATED_AT,
    });
    expect(approvedOutcome.state).toBe('not_applied');
    expect(approvedOutcome.proposal.status).toBe('approved');
    expect(approvedOutcome.notAppliedReason).toContain('approved');

    const second = propose(approvedState, [
      {
        type: 'resolve_finding',
        findingId: fixture.findingId,
        resolution: 'fixed',
        reason: '修好了',
      },
    ]);
    const rejectedState = reject(second.state, second.proposalId, '不需要');
    const rejectedOutcome = buildPlanOutcome(rejectedState, second.proposalId, {
      generatedAt: GENERATED_AT,
    });
    expect(rejectedOutcome.state).toBe('not_applied');
    expect(rejectedOutcome.proposal.status).toBe('rejected');
    expect(rejectedOutcome.notAppliedReason).toContain('rejected');
    expect(rejectedOutcome.boundary).toBe(OUTCOME_BOUNDARY_STATEMENT);
  });

  it('七类来源：每个可复核命令给出稳定 ref、来源与当前状态', () => {
    const fixture = setup();
    const commands = reviewableCommands(fixture);
    const proposed = propose(fixture.state, commands);
    const state = applyProposal(approve(proposed.state, proposed.proposalId), proposed.proposalId);

    const outcome = buildPlanOutcome(state, proposed.proposalId, { generatedAt: GENERATED_AT });
    expect(outcome.state).toBe('applied');
    expect(outcome.proposal.appliedRevision).not.toBeNull();
    expect(outcome.targets.map((target) => [target.ref, target.source])).toEqual([
      [`finding:${fixture.findingId}`, 'finding'],
      [`inquiry:${fixture.inquiryId}`, 'inquiry'],
      [`alignment:${fixture.versionId}`, 'alignment'],
      [`scope:${fixture.versionId}:clause:c1`, 'scope'],
      [`experience:${fixture.versionId}:login`, 'experience'],
      [`risk:${fixture.riskId}`, 'risk'],
      [`check:${fixture.itemId}:${fixture.criterionId}`, 'check'],
    ]);

    expect(targetOf(outcome, `finding:${fixture.findingId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
    expect(targetOf(outcome, `inquiry:${fixture.inquiryId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
    expect(targetOf(outcome, `alignment:${fixture.versionId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
    expect(targetOf(outcome, `scope:${fixture.versionId}:clause:c1`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
    expect(targetOf(outcome, `experience:${fixture.versionId}:login`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
    // 处置 ≠ 关闭：风险仍开放，closedBy 必须是 null。
    expect(targetOf(outcome, `risk:${fixture.riskId}`)).toMatchObject({
      status: 'open',
      closedBy: null,
    });
    expect(targetOf(outcome, `check:${fixture.itemId}:${fixture.criterionId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
    expect(outcome.counts).toEqual({
      targets: 7,
      closed: 6,
      open: 1,
      unknown: 0,
      unobservableCommands: 0,
    });
    expect(outcome.today).toBe('2026-12-21');
  });

  it('后续事实覆盖：closedBy=later；对账与检查回到 open', () => {
    const fixture = setup();
    const proposed = propose(fixture.state, reviewableCommands(fixture));
    let state = applyProposal(approve(proposed.state, proposed.proposalId), proposed.proposalId);
    const outcomeAt = (current: ProjectState): PlanOutcome =>
      buildPlanOutcome(current, proposed.proposalId, { generatedAt: GENERATED_AT });

    // 版本交付变化 → 对账过期（open），不再归因。
    state = run(state, {
      type: 'update_node',
      nodeId: fixture.versionId,
      patch: { goal: '交付改了' },
    });
    expect(targetOf(outcomeAt(state), `alignment:${fixture.versionId}`)).toMatchObject({
      status: 'open',
      closedBy: null,
    });

    // 重新对账（非本提案）→ 对账 current 但归因 later；子句文本变化 → 范围决定失效（open）。
    state = run(state, {
      type: 'record_alignment',
      versionId: fixture.versionId,
      promise: '交付改了',
      clauses: [
        { key: 'c1', text: '子句一改', goalIds: [fixture.goalId] },
        { key: 'c2', text: '子句二', goalIds: [] },
      ],
      supportGoals: [],
      reason: '更新对账',
    });
    const afterRealign = outcomeAt(state);
    expect(targetOf(afterRealign, `alignment:${fixture.versionId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'later',
    });
    expect(targetOf(afterRealign, `scope:${fixture.versionId}:clause:c1`)).toMatchObject({
      status: 'open',
      closedBy: null,
    });

    // 条件描述变化 → 旧检查过期（open）。
    state = run(state, {
      type: 'update_criterion',
      nodeId: fixture.itemId,
      criterionId: fixture.criterionId,
      description: '测试通过（新）',
    });
    expect(
      targetOf(outcomeAt(state), `check:${fixture.itemId}:${fixture.criterionId}`),
    ).toMatchObject({ status: 'open', closedBy: null });

    // 新的通过检查（非本提案）→ closed/later。
    state = run(state, {
      type: 'record_check',
      nodeId: fixture.itemId,
      criterionId: fixture.criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    expect(
      targetOf(outcomeAt(state), `check:${fixture.itemId}:${fixture.criterionId}`),
    ).toMatchObject({ status: 'closed', closedBy: 'later' });

    // 同一条发现的后续处置 → closed/later。
    state = run(state, {
      type: 'resolve_finding',
      findingId: fixture.findingId,
      resolution: 'accepted',
      reason: '后续接受',
    });
    expect(targetOf(outcomeAt(state), `finding:${fixture.findingId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'later',
    });

    // 体验最新观察为 fail → open。
    state = run(state, {
      type: 'record_experience',
      versionId: fixture.versionId,
      scenarioKey: 'login',
      title: '登录',
      expectation: '能登录',
      description: '登录失败',
      outcome: 'fail',
      reason: '复现失败',
    });
    expect(targetOf(outcomeAt(state), `experience:${fixture.versionId}:login`)).toMatchObject({
      status: 'open',
      closedBy: null,
    });

    // 体验结论 unknown → unknown，不按通过。
    state = run(state, {
      type: 'record_experience',
      versionId: fixture.versionId,
      scenarioKey: 'login',
      title: '登录',
      expectation: '能登录',
      description: '无法判定',
      outcome: 'unknown',
      reason: '环境不稳定',
    });
    expect(targetOf(outcomeAt(state), `experience:${fixture.versionId}:login`)).toMatchObject({
      status: 'unknown',
      closedBy: null,
    });

    // 风险被取消（非本提案）→ closed/later。
    state = run(state, { type: 'cancel_node', nodeId: fixture.riskId, reason: '风险已解除' });
    expect(targetOf(outcomeAt(state), `risk:${fixture.riskId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'later',
    });

    // 问询仍由本提案回答。
    expect(targetOf(outcomeAt(state), `inquiry:${fixture.inquiryId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
  });

  it('实体已删除为 unknown，不按通过', () => {
    const svc = makeService('删除项目');
    const itemId = addNode(svc, svc.rootId, '待删事项');
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '检查项', required: true });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    const riskId = addNode(svc, svc.rootId, '待删风险', { type: 'risk' });

    const proposed = propose(svc.state, [
      { type: 'record_risk_disposition', riskId, decision: 'watch', reason: '先观察' },
      { type: 'record_check', nodeId: itemId, criterionId, command: 'true', exitCode: 0 },
    ]);
    let state = applyProposal(approve(proposed.state, proposed.proposalId), proposed.proposalId);
    state = run(state, { type: 'delete_node', nodeId: riskId, reason: '清理' });
    state = run(state, { type: 'delete_node', nodeId: itemId, reason: '清理' });

    const outcome = buildPlanOutcome(state, proposed.proposalId, { generatedAt: GENERATED_AT });
    expect(targetOf(outcome, `risk:${riskId}`)).toMatchObject({
      status: 'unknown',
      closedBy: null,
    });
    expect(targetOf(outcome, `check:${itemId}:${criterionId}`)).toMatchObject({
      status: 'unknown',
      closedBy: null,
    });
    expect(outcome.counts).toMatchObject({ closed: 0, open: 0, unknown: 2 });
  });

  it('不可复核命令只计数，绝不当作通过', () => {
    const fixture = setup();
    const proposed = propose(fixture.state, [
      { type: 'change_status', nodeId: fixture.itemId, to: 'review' },
      {
        type: 'resolve_finding',
        findingId: fixture.findingId,
        resolution: 'fixed',
        reason: '修好了',
      },
    ]);
    const state = applyProposal(approve(proposed.state, proposed.proposalId), proposed.proposalId);
    const outcome = buildPlanOutcome(state, proposed.proposalId, { generatedAt: GENERATED_AT });

    expect(outcome.targets).toHaveLength(1);
    expect(outcome.unobservableCommands).toBe(1);
    expect(outcome.counts).toMatchObject({ targets: 1, closed: 1, unobservableCommands: 1 });
  });

  it('Demo：resolve_finding + record_alignment + record_check 应用后，对账因版本改动回到 open', () => {
    const fixture = setup();
    const proposed = propose(fixture.state, [
      {
        type: 'resolve_finding',
        findingId: fixture.findingId,
        resolution: 'fixed',
        reason: '已补充报告',
      },
      {
        type: 'record_alignment',
        versionId: fixture.versionId,
        promise: '交付一句话',
        clauses: [
          { key: 'c1', text: '子句一', goalIds: [fixture.goalId] },
          { key: 'c2', text: '子句二', goalIds: [] },
        ],
        supportGoals: [],
        reason: '重新对账',
      },
      {
        type: 'record_check',
        nodeId: fixture.itemId,
        criterionId: fixture.criterionId,
        command: 'pnpm test',
        exitCode: 0,
      },
    ]);
    let state = applyProposal(approve(proposed.state, proposed.proposalId), proposed.proposalId);
    state = run(state, {
      type: 'update_node',
      nodeId: fixture.versionId,
      patch: { goal: '交付改了' },
    });

    const outcome = buildPlanOutcome(state, proposed.proposalId, { generatedAt: GENERATED_AT });
    expect(targetOf(outcome, `finding:${fixture.findingId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
    expect(targetOf(outcome, `alignment:${fixture.versionId}`)).toMatchObject({
      status: 'open',
      closedBy: null,
    });
    expect(targetOf(outcome, `check:${fixture.itemId}:${fixture.criterionId}`)).toMatchObject({
      status: 'closed',
      closedBy: 'plan',
    });
    expect(outcome.counts).toEqual({
      targets: 3,
      closed: 2,
      open: 1,
      unknown: 0,
      unobservableCommands: 0,
    });
    expect(outcome.boundary).toBe(OUTCOME_BOUNDARY_STATEMENT);
  });

  it('只读且稳定：同一 revision 连续输出完全一致，不写 state、不产生事件', () => {
    const fixture = setup();
    const proposed = propose(fixture.state, reviewableCommands(fixture));
    const state = applyProposal(approve(proposed.state, proposed.proposalId), proposed.proposalId);
    const revision = state.project.revision;
    const eventCount = state.events.length;
    const snapshot = JSON.parse(JSON.stringify(state)) as ProjectState;

    const first = buildPlanOutcome(state, proposed.proposalId, {
      generatedAt: GENERATED_AT,
      today: '2026-12-21',
    });
    const second = buildPlanOutcome(state, proposed.proposalId, {
      generatedAt: GENERATED_AT,
      today: '2026-12-21',
    });

    expect(second).toEqual(first);
    expect(state.project.revision).toBe(revision);
    expect(state.events).toHaveLength(eventCount);
    expect(state).toEqual(snapshot);
  });
});

describe('outcome-ledger/v1', () => {
  interface Applied {
    state: ProjectState;
    proposalId: string;
    planId: string;
  }

  function applyNewProposal(state: ProjectState, commands: Command[]): Applied {
    const proposed = propose(state, commands);
    const approved = approve(proposed.state, proposed.proposalId);
    return {
      state: applyProposal(approved, proposed.proposalId),
      proposalId: proposed.proposalId,
      planId: proposed.planId,
    };
  }

  function ledger(state: ProjectState, version: string, options: Record<string, unknown> = {}) {
    return buildOutcomeLedger(state, version, { generatedAt: GENERATED_AT, ...options });
  }

  it('Demo：同一检查被两份提案处理后再过期 → 2 次尝试、连续 2 次未关闭、repeated', () => {
    const fixture = setup();
    const command: Command = {
      type: 'record_check',
      nodeId: fixture.itemId,
      criterionId: fixture.criterionId,
      command: 'pnpm test',
      exitCode: 0,
    };
    const ref = `check:${fixture.itemId}:${fixture.criterionId}`;

    const first = applyNewProposal(fixture.state, [command]);
    const second = applyNewProposal(first.state, [command]);
    // 第二次检查之后条件又变化：检查过期，回到 open。
    let state = run(second.state, {
      type: 'update_criterion',
      nodeId: fixture.itemId,
      criterionId: fixture.criterionId,
      description: '测试通过（新）',
    });

    const before = JSON.stringify(state);
    const revision = state.project.revision;
    const result = ledger(state, fixture.versionId);
    expect(result).toEqual(ledger(state, fixture.versionId));

    expect(result.schemaVersion).toBe(OUTCOME_LEDGER_SCHEMA_VERSION);
    expect(result.versionId).toBe(fixture.versionId);
    expect(result.versionName).toBe('V1.0');
    expect(result.ref).toBeNull();
    expect(result.total).toBe(1);
    expect(result.truncated).toBe(false);
    const entry = result.entries.find((candidate) => candidate.ref === ref)!;
    expect(entry).toMatchObject({
      source: 'check',
      attemptCount: 2,
      consecutiveOpen: 2,
      lastStatus: 'open',
      lastClosedBy: null,
      lastPlanId: second.planId,
      repeated: true,
    });
    expect(entry.consecutiveOpen).toBeGreaterThanOrEqual(OUTCOME_REPEAT_THRESHOLD);
    expect(result.counts).toEqual({
      refs: 1,
      attempts: 2,
      repeated: 1,
      closed: 0,
      open: 1,
      unknown: 0,
    });

    // 只读：不改 state、不产生事件、不改 revision。
    expect(JSON.stringify(state)).toBe(before);
    expect(state.project.revision).toBe(revision);
  });

  it('遇到 closed 归零；未应用 / 已驳回提案不产生 attempt', () => {
    const fixture = setup();
    const command: Command = {
      type: 'record_check',
      nodeId: fixture.itemId,
      criterionId: fixture.criterionId,
      command: 'pnpm test',
      exitCode: 0,
    };
    const ref = `check:${fixture.itemId}:${fixture.criterionId}`;
    const first = applyNewProposal(fixture.state, [command]);
    const second = applyNewProposal(first.state, [command]);

    // 未应用的提案和已驳回的提案都不能算尝试。
    const pending = propose(second.state, [command]);
    const rejectedProposal = propose(pending.state, [command]);
    const state = reject(rejectedProposal.state, rejectedProposal.proposalId, '不需要');
    const result = ledger(state, fixture.versionId);
    const entry = result.entries.find((candidate) => candidate.ref === ref)!;

    expect(entry.attemptCount).toBe(2);
    expect(entry.consecutiveOpen).toBe(0);
    expect(entry.lastStatus).toBe('closed');
    expect(entry.lastClosedBy).toBe('plan');
    expect(entry.lastPlanId).toBe(second.planId);
    expect(entry.repeated).toBe(false);
    expect(result.counts).toMatchObject({ refs: 1, attempts: 2, repeated: 0, closed: 1 });
  });

  it('unknown 不是通过：实体删除后仍算未关闭，状态明确为 unknown', () => {
    const svc = makeService('未知台账');
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '临时事项');
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '检查项', required: true });
    const criterion = svc.state.items[item]!.criteria[0]!.id;
    const command: Command = {
      type: 'record_check',
      nodeId: item,
      criterionId: criterion,
      command: 'pnpm test',
      exitCode: 0,
    };
    const ref = `check:${item}:${criterion}`;
    const first = applyNewProposal(svc.state, [command]);
    const second = applyNewProposal(first.state, [command]);
    const state = run(second.state, {
      type: 'delete_node',
      nodeId: item,
      reason: '清理',
    });

    const entry = ledger(state, version).entries.find((candidate) => candidate.ref === ref)!;
    expect(entry).toMatchObject({
      attemptCount: 2,
      consecutiveOpen: 2,
      lastStatus: 'unknown',
      lastClosedBy: null,
      repeated: true,
    });
  });

  it('固定排序与显式截断：repeated → 连续次数 → 最近 revision；counts 保留全量', () => {
    const fixture = setup();
    let state = run(fixture.state, {
      type: 'add_criterion',
      nodeId: fixture.itemId,
      description: '第二个条件',
      required: true,
    });
    const criteria = state.items[fixture.itemId]!.criteria;
    const criterionA = fixture.criterionId;
    const criterionB = criteria[criteria.length - 1]!.id;
    const refA = `check:${fixture.itemId}:${criterionA}`;
    const refB = `check:${fixture.itemId}:${criterionB}`;
    const check = (criterionId: string): Command => ({
      type: 'record_check',
      nodeId: fixture.itemId,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });

    state = applyNewProposal(state, [check(criterionA)]).state;
    state = applyNewProposal(state, [check(criterionA)]).state;
    // B 的尝试更晚，但只有一次：repeated 的 A 仍排在前面。
    state = applyNewProposal(state, [check(criterionB)]).state;
    state = run(state, {
      type: 'update_criterion',
      nodeId: fixture.itemId,
      criterionId: criterionA,
      description: '条件 A 变化',
    });
    state = run(state, {
      type: 'update_criterion',
      nodeId: fixture.itemId,
      criterionId: criterionB,
      description: '条件 B 变化',
    });

    const full = ledger(state, fixture.versionId);
    expect(full.entries.map((entry) => entry.ref)).toEqual([refA, refB]);
    expect(full.entries.map((entry) => entry.consecutiveOpen)).toEqual([2, 1]);
    expect(full.counts).toEqual({
      refs: 2,
      attempts: 3,
      repeated: 1,
      closed: 0,
      open: 2,
      unknown: 0,
    });

    const limited = ledger(state, fixture.versionId, { limit: 1 });
    expect(limited.entries.map((entry) => entry.ref)).toEqual([refA]);
    expect(limited.total).toBe(2);
    expect(limited.truncated).toBe(true);
    expect(limited.limit).toBe(1);
    expect(limited.counts).toEqual(full.counts);

    const filtered = ledger(state, fixture.versionId, { ref: refB });
    expect(filtered.entries.map((entry) => entry.ref)).toEqual([refB]);
    expect(filtered.total).toBe(1);
    expect(filtered.counts).toMatchObject({ refs: 1, attempts: 1, repeated: 0 });

    const missing = ledger(state, fixture.versionId, { ref: 'check:missing:missing' });
    expect(missing.entries).toEqual([]);
    expect(missing.total).toBe(0);
    expect(missing.counts.refs).toBe(0);
  });

  it('版本范围：只聚合该版本下的 target；版本解析与 brief 同口径', () => {
    const svc = makeService('台账版本范围');
    const v1 = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const v2 = addNode(svc, svc.rootId, 'V2', { type: 'version' });
    const item1 = addNode(svc, v1, '事项一', { status: 'in_progress' });
    const item2 = addNode(svc, v2, '事项二', { status: 'in_progress' });
    svc.dispatch({ type: 'add_criterion', nodeId: item1, description: '条件一', required: true });
    svc.dispatch({ type: 'add_criterion', nodeId: item2, description: '条件二', required: true });
    const criterion1 = svc.state.items[item1]!.criteria[0]!.id;
    const criterion2 = svc.state.items[item2]!.criteria[0]!.id;

    let state = applyNewProposal(svc.state, [
      { type: 'record_check', nodeId: item1, criterionId: criterion1, command: 'true', exitCode: 0 },
    ]).state;
    state = applyNewProposal(state, [
      { type: 'record_check', nodeId: item2, criterionId: criterion2, command: 'true', exitCode: 0 },
    ]).state;

    const first = ledger(state, v1);
    expect(first.entries.map((entry) => entry.ref)).toEqual([`check:${item1}:${criterion1}`]);
    expect(first.counts.attempts).toBe(1);
    const second = ledger(state, 'V2');
    expect(second.entries.map((entry) => entry.ref)).toEqual([`check:${item2}:${criterion2}`]);
    expect(second.counts.attempts).toBe(1);

    expect(
      catchDomainError(() => ledger(state, '不存在的版本')).code,
    ).toBe('NODE_NOT_FOUND');
    expect(
      catchDomainError(() => ledger(state, '   ')).code,
    ).toBe('NODE_NOT_FOUND');
  });
});
