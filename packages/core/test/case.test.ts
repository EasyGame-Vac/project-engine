import { describe, expect, it } from 'vitest';
import {
  CASE_AGENDA_ENTRY_LIMIT,
  CASE_CHECK_LIMIT,
  CASE_COMMAND_LIMIT,
  CASE_NARRATIVE_CLAIM_LIMIT,
  CASE_NARRATIVE_CITE_MAX,
  CASE_NARRATIVE_IRREVERSIBLE_WARNING,
  CASE_NARRATIVE_NOTICE,
  CASE_NARRATIVE_SCHEMA_VERSION,
  CASE_NARRATIVE_TEXT_LIMIT,
  CASE_SCHEMA_VERSION,
  FINDING_RESOLUTIONS,
  assertCaseActionInput,
  buildCase,
  buildCaseForProposal,
  buildCaseNarrative,
  caseActionPlan,
  caseFactIds,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  draftWorkVerdictPlan,
  execute,
  nextCase,
  parseCaseNarrative,
  parseCaseNarrativeText,
  type Case,
  type Command,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Service = ReturnType<typeof makeService>;

/** 记录一条提案；check 摘要始终与 findings 一致。基线默认取记录前的当前 revision。 */
function recordProposal(
  svc: Service,
  overrides: Partial<Record<string, unknown>> = {},
): string {
  const proposalId = (overrides['proposalId'] as string | undefined) ?? 'proposal-1';
  const findings = (overrides['findings'] as
    | Array<{
        code: string;
        severity: 'blocking' | 'warning';
        message: string;
        commandIndex?: number | null;
        entityId?: string | null;
      }>
    | undefined) ?? [];
  const check =
    (overrides['check'] as Record<string, unknown> | undefined) ??
    {
      blocking: findings.filter((finding) => finding.severity === 'blocking').length,
      warning: findings.filter((finding) => finding.severity === 'warning').length,
      findings: findings.map((finding) => ({
        commandIndex: null,
        entityId: null,
        ...finding,
      })),
    };
  const { findings: _findings, check: _check, ...rest } = overrides;
  svc.dispatch({
    type: 'record_proposal',
    proposalId,
    planId: `plan-${proposalId}`,
    baselineRevision: svc.state.project.revision,
    reason: '推进事项',
    intent: '补充意图',
    commands: [{ type: 'set_project_direction', expectation: '方向' }],
    diff: { added: 1, updated: 0, removed: 0 },
    ...rest,
    check,
  } as unknown as Parameters<Service['dispatch']>[0]);
  return proposalId;
}

function caseFor(state: ProjectState, ref: string): Case {
  return buildCaseForProposal(state, ref, { generatedAt: GENERATED_AT });
}

function next(state: ProjectState, version?: string): Case {
  return nextCase(state, {
    generatedAt: GENERATED_AT,
    ...(version === undefined ? {} : { version }),
  });
}

function anyCase(state: ProjectState, ref: string): Case {
  return buildCase(state, ref, { generatedAt: GENERATED_AT });
}

function recordInquiry(
  svc: Service,
  overrides: Partial<Extract<Command, { type: 'record_inquiry' }>> = {},
): string {
  const event = svc.dispatch({
    type: 'record_inquiry',
    scope: 'project',
    question: '要不要做？',
    options: [{ label: '做' }, { label: '不做' }],
    blocking: false,
    ...overrides,
  })[0]!;
  return String(event.payload['inquiryId']);
}

function recordFinding(svc: Service): { itemId: string; findingId: string } {
  const itemId = addNode(svc, svc.state.project.rootId, '待审查事项', {
    status: 'in_progress',
  });
  svc.dispatch({
    type: 'add_criterion',
    nodeId: itemId,
    description: '测试通过',
    required: true,
  });
  const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
  const review = svc.dispatch({
    type: 'record_review',
    itemId,
    verdict: 'reject',
    reason: '验收不通过',
    findings: [
      { criterionId, status: 'fail', kind: 'evidence', note: '缺少报告' },
    ],
  })[0]!;
  return { itemId, findingId: `${String(review.payload['reviewId'])}:${criterionId}` };
}

function recordDecision(svc: Service): { decisionId: string; itemId: string } {
  const itemId = addNode(svc, svc.state.project.rootId, '决定事项');
  const event = svc.dispatch({
    type: 'record_decision',
    decisionId: 'decision-case',
    title: '选择推进方式',
    reason: '需要裁决',
    options: [
      {
        key: 'safe',
        label: '安全推进',
        commands: [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
      },
      {
        key: 'risky',
        label: '直接完成',
        commands: [{ type: 'complete_node', nodeId: itemId }],
      },
    ],
    recommendation: 'safe',
  })[0]!;
  return { decisionId: String(event.payload['decisionId']), itemId };
}

/** 造出同一个事项上的三类回合事实：无最终裁决、回流待处理、未确认 blocking 偏差。 */
function roundCaseState(svc: Service): {
  itemId: string;
  state: ProjectState;
  workPlanId: string;
} {
  const itemId = addNode(svc, svc.state.project.rootId, '回合事项', {
    status: 'in_progress',
  });
  svc.dispatch({
    type: 'add_criterion',
    nodeId: itemId,
    description: '可选条件',
    required: false,
  });
  const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
  svc.dispatch({
    type: 'record_work_contract',
    itemId,
    criteriaIds: [criterionId],
    intent: '完成这一回合',
    stopConditions: ['验收通过'],
    reason: '测试契约',
  });
  svc.dispatch({ type: 'open_round', itemId, intent: '推进这一轮', reason: '开始' });

  const revision = svc.state.project.revision;
  const workPlanId = `work:${itemId}:${revision}`;
  const result = execute(
    svc.state,
    {
      type: 'add_progress_record',
      nodeId: itemId,
      kind: 'implementation',
      content: '推进一条',
    },
    createSystemContext({
      ids: createSequentialIds(),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'tester', type: 'user' },
      plan: { id: workPlanId, reason: null },
    }),
  );
  return { itemId, state: result.state, workPlanId };
}

describe('判断案件 case/v1', () => {
  it('空队列显式 empty：输出「没有待判断事实」，不伪造案件', () => {
    const svc = makeService();
    const result = next(svc.state);

    expect(result.schemaVersion).toBe(CASE_SCHEMA_VERSION);
    expect(result.status).toBe('empty');
    expect(result.note).toBe('没有待判断事实');
    expect(result.proposal).toBeNull();
    expect(result.agenda).toBeNull();
    expect(result.target).toBeNull();
    expect(result.options).toEqual([]);
    expect(result.unknowns).toEqual([]);
    expect(result.recommendation).toBeNull();
    expect(result.queueTotal).toBe(0);
    expect(result.revision).toBe(svc.state.project.revision);
  });

  it('待批提案：事实、按序命令、检查、diff、判断台、固定选项与保守建议齐全', () => {
    const svc = makeService();
    const baseline = svc.state.project.revision;
    const proposalId = recordProposal(svc, {
      proposalId: 'proposal-full',
      findings: [
        {
          code: 'plan_warning',
          severity: 'warning',
          message: '命令有提醒',
          commandIndex: 0,
          entityId: 'item-1',
        },
      ],
      diff: { added: 2, updated: 1, removed: 0 },
    });

    const result = caseFor(svc.state, proposalId);
    expect(result.status).toBe('ready');
    expect(result.target).toEqual({ kind: 'proposal', id: proposalId });

    const proposal = result.proposal!;
    expect(proposal.factId).toBe(`proposal:${proposalId}`);
    expect(proposal.reason).toBe('推进事项');
    expect(proposal.intent).toBe('补充意图');
    expect(proposal.status).toBe('proposed');
    expect(proposal.baselineRevision).toBe(baseline);
    expect(proposal.proposedRevision).toBe(baseline + 1);
    expect(proposal.currentRevision).toBe(baseline + 1);
    expect(proposal.expired).toBe(false);
    expect(proposal.approvedNotApplied).toBe(false);
    expect(proposal.revisions.map((fact) => fact.factId)).toEqual([
      `revision:baseline:${baseline}`,
      `revision:proposed:${baseline + 1}`,
      `revision:current:${baseline + 1}`,
    ]);
    expect(proposal.commands.map((command) => command.factId)).toEqual([
      'command:0:set_project_direction',
    ]);
    expect(proposal.commands[0]?.irreversible).toBe(false);
    expect(proposal.checks).toMatchObject({ blocking: 0, warning: 1, total: 1, kept: 1 });
    expect(proposal.checks.findings[0]).toMatchObject({
      factId: 'check:plan_warning',
      code: 'plan_warning',
      commandIndex: 0,
      entityId: 'item-1',
    });
    expect(proposal.diff.facts.map((fact) => fact.factId)).toEqual([
      'diff:added:2',
      'diff:updated:1',
      'diff:removed:0',
    ]);

    expect(result.agenda).not.toBeNull();
    expect(result.agenda!.factId).toBe(`agenda:proposal:${proposalId}`);
    expect(result.agenda!.severity).toBe('warning');
    expect(result.agenda!.entries.map((entry) => entry.factId)).toEqual([
      `inbox:${proposalId}`,
    ]);

    expect(result.options.map((option) => option.label)).toEqual(['批准', '驳回', '暂不处理']);
    expect(result.options[0]).toMatchObject({
      key: 'approve',
      command: `rdhub plan approve ${proposalId}`,
      irreversible: false,
    });
    expect(result.options[1]?.command).toBe(
      `rdhub plan reject ${proposalId} --reason <原因>`,
    );
    expect(result.options[2]).toMatchObject({ key: 'hold', command: null });
    expect(result.options[2]?.consequence).toContain('不写入任何事件');

    expect(result.recommendation).toMatchObject({
      option: 'approve',
      command: `rdhub plan approve ${proposalId}`,
    });
    expect(result.recommendation!.factIds).toContain(`proposal:${proposalId}`);
    expect(result.recommendation!.factIds).toContain(`agenda:proposal:${proposalId}`);

    expect(result.limits).toEqual({
      commands: CASE_COMMAND_LIMIT,
      checks: CASE_CHECK_LIMIT,
      agendaEntries: CASE_AGENDA_ENTRY_LIMIT,
    });
  });

  it('基线过期：明确标记、判断台 blocking、批准说明会被拒绝，且不推荐批准', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-stale' });
    svc.dispatch({ type: 'set_project_direction', expectation: '新方向' });

    const result = caseFor(svc.state, proposalId);
    expect(result.proposal!.expired).toBe(true);
    expect(result.proposal!.currentRevision).toBe(svc.state.project.revision);
    expect(result.agenda!.severity).toBe('blocking');
    expect(result.options[0]?.consequence).toContain('VERSION_CONFLICT');
    expect(result.unknowns.map((unknown) => unknown.code)).toContain('baseline_stale');
    expect(result.recommendation).toMatchObject({ option: 'hold', command: null });
    expect(result.recommendation!.factIds).toEqual(
      expect.arrayContaining([
        'proposal:proposal-stale',
        `revision:current:${svc.state.project.revision}`,
      ]),
    );
  });

  it('含不可逆命令：逐条标记，批准选项标记不可逆，永不进入建议', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const proposalId = recordProposal(svc, {
      proposalId: 'proposal-irreversible',
      commands: [
        { type: 'change_status', nodeId: item, to: 'review' },
        { type: 'complete_node', nodeId: item },
      ],
    });

    const result = caseFor(svc.state, proposalId);
    expect(result.proposal!.commands.map((command) => command.irreversible)).toEqual([
      false,
      true,
    ]);
    expect(result.proposal!.commands[1]?.factId).toBe(`command:1:complete_node`);
    expect(result.options[0]?.irreversible).toBe(true);
    expect(result.unknowns.map((unknown) => unknown.code)).toContain(
      'irreversible_commands',
    );
    expect(result.recommendation).toMatchObject({ option: 'hold', command: null });
    expect(result.recommendation!.option).not.toBe('approve');
    expect(result.recommendation!.command).toBeNull();
    expect(result.recommendation!.factIds).toContain('command:1:complete_node');
  });

  it('已批准未应用：明确状态、离开判断台、批准命令不可用，建议暂不处理', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-approved' });
    svc.dispatch({ type: 'resolve_proposal', proposalId, decision: 'approve' });

    const result = caseFor(svc.state, proposalId);
    expect(result.proposal!.status).toBe('approved');
    expect(result.proposal!.approvedNotApplied).toBe(true);
    expect(result.agenda).toBeNull();
    expect(result.unknowns.map((unknown) => unknown.code)).toEqual(
      expect.arrayContaining(['not_in_agenda', 'approved_not_applied']),
    );
    expect(result.options[0]?.consequence).toContain('已批准未应用');
    expect(result.options[0]?.consequence).toContain(`rdhub plan apply ${proposalId}`);
    expect(result.options.map((option) => option.key)).toEqual([
      'approve',
      'reject',
      'apply',
      'hold',
    ]);
    expect(result.recommendation).toMatchObject({
      option: 'apply',
      command: `rdhub case apply ${proposalId} --option apply`,
    });
  });

  it('同一 revision 输出稳定；只读：不改 state、不写事件、不增 revision', () => {
    const svc = makeService();
    recordProposal(svc, { proposalId: 'proposal-stable' });
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const first = next(svc.state);
    const second = next(svc.state);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
  });

  it('下一条：待批提案取第一条；批准后自动显示下一条', () => {
    const svc = makeService();
    recordProposal(svc, { proposalId: 'proposal-1' });
    expect(next(svc.state).target).toEqual({ kind: 'proposal', id: 'proposal-1' });

    svc.dispatch({ type: 'resolve_proposal', proposalId: 'proposal-1', decision: 'approve' });
    recordProposal(svc, { proposalId: 'proposal-2' });
    expect(next(svc.state).target).toEqual({ kind: 'proposal', id: 'proposal-2' });
  });

  it('目标不存在：保留 NODE_NOT_FOUND；目标不唯一：保留 DUPLICATE', () => {
    const svc = makeService();
    const missing = catchDomainError(() => caseFor(svc.state, 'missing'));
    expect(missing.code).toBe('NODE_NOT_FOUND');

    recordProposal(svc, { proposalId: 'proposal-a', planId: 'shared-plan' });
    recordProposal(svc, { proposalId: 'proposal-b', planId: 'shared-plan' });
    const ambiguous = catchDomainError(() => caseFor(svc.state, 'shared-plan'));
    expect(ambiguous.code).toBe('DUPLICATE');
    expect((ambiguous.details['candidates'] as string[]).slice().sort()).toEqual([
      'proposal-a',
      'proposal-b',
    ]);
  });

  it('通用入口：目标不存在 NODE_NOT_FOUND；类型不支持固定 INVALID_ARGUMENT，不静默降级', () => {
    const svc = makeService();
    expect(catchDomainError(() => anyCase(svc.state, 'missing')).code).toBe('NODE_NOT_FOUND');
    expect(catchDomainError(() => anyCase(svc.state, '  ')).code).toBe('INVALID_ARGUMENT');

    const item = addNode(svc, svc.state.project.rootId, '普通事项');
    const unsupported = catchDomainError(() => anyCase(svc.state, item));
    expect(unsupported.code).toBe('INVALID_ARGUMENT');
    expect(unsupported.message).toContain('不支持的目标类型：item');
    expect(unsupported.message).toContain('proposal / inquiry / finding / decision / round');
    expect(unsupported.details).toMatchObject({ kind: 'item', id: item });
  });

  it('问询：blocking 只是注意力；唯一推荐选项才给建议，且不自动回答', () => {
    const svc = makeService();
    const inquiryId = recordInquiry(svc, {
      question: '要不要做？',
      options: [{ label: '做', tradeoff: '成本高' }, { label: '不做' }],
      recommendationIndex: 0,
      blocking: true,
    });

    const result = anyCase(svc.state, inquiryId);
    expect(result.target).toEqual({ kind: 'inquiry', id: inquiryId });
    expect(result.proposal).toBeNull();
    expect(result.inquiry).toMatchObject({
      factId: `inquiry:${inquiryId}`,
      inquiryId,
      status: 'open',
      blocking: true,
      question: '要不要做？',
      recommendationIndex: 0,
      answer: null,
    });
    expect(result.inquiry!.options.map((option) => option.factId)).toEqual([
      'inquiry-option:0',
      'inquiry-option:1',
    ]);
    expect(result.inquiry!.options[0]).toMatchObject({ recommended: true, tradeoff: '成本高' });

    expect(result.options.map((option) => option.key)).toEqual([
      'answer:0',
      'answer:1',
      'answer-text',
      'open',
      'hold',
    ]);
    expect(result.options[0]).toMatchObject({
      command: `rdhub inquiry answer ${inquiryId} --option 0 --reason <原因>`,
      irreversible: false,
    });
    expect(result.options[0]!.consequence).toContain('blocking 只是注意力');
    expect(result.options[0]!.consequence).toContain('不改变验收');

    expect(result.recommendation).toMatchObject({
      option: 'answer:0',
      command: `rdhub inquiry answer ${inquiryId} --option 0 --reason <原因>`,
    });
    expect(result.recommendation!.reason).toContain('不自动回答');
    expect(result.recommendation!.factIds).toEqual([
      `inquiry:${inquiryId}`,
      'inquiry-option:0',
    ]);
    expect(result.unknowns.map((unknown) => unknown.code)).toContain('blocking_attention');

    // 案件只读：建议不会自己回答。
    expect(result.inquiry!.status).toBe('open');
    expect(result.inquiry!.answer).toBeNull();
  });

  it('问询：没有推荐下标时不给建议；已回答后不再给回答选项', () => {
    const svc = makeService();
    const openId = recordInquiry(svc, { question: '没有建议', options: [{ label: 'A' }] });
    const openCase = anyCase(svc.state, openId);
    expect(openCase.recommendation).toBeNull();

    const answeredId = recordInquiry(svc, {
      question: '会回答',
      options: [{ label: 'A' }],
      recommendationIndex: 0,
    });
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: answeredId,
      optionIndex: 0,
      reason: '选 A',
    });
    const answered = anyCase(svc.state, answeredId);
    expect(answered.inquiry!.status).toBe('answered');
    expect(answered.inquiry!.answer).toMatchObject({ optionIndex: 0, optionLabel: 'A' });
    expect(answered.recommendation).toBeNull();
    expect(answered.options.map((option) => option.key)).toEqual(['open', 'hold']);
    expect(answered.unknowns.map((unknown) => unknown.code)).toContain('already_answered');
  });

  it('发现：四种处置结论都是选项；处置不等于事项完成', () => {
    const svc = makeService();
    const { findingId, itemId } = recordFinding(svc);

    const before = JSON.stringify(svc.state);
    const result = anyCase(svc.state, findingId);
    expect(JSON.stringify(svc.state)).toBe(before);

    expect(result.target).toEqual({ kind: 'finding', id: findingId });
    expect(result.finding).toMatchObject({
      factId: `finding:${findingId}`,
      findingId,
      itemId,
      status: 'open',
      completesItem: false,
    });
    expect(result.options.map((option) => option.key)).toEqual([
      'resolve:fixed',
      'resolve:accepted',
      'resolve:deferred',
      'resolve:invalid',
      'open',
      'hold',
    ]);
    for (const option of result.options.slice(0, 4)) {
      expect(option.command).toContain(`rdhub finding resolve ${findingId}`);
      expect(option.irreversible).toBe(false);
      expect(option.consequence).toContain('不等于事项完成');
    }
    expect(result.options[2]!.command).toContain('--review-at <YYYY-MM-DD>');
    expect(result.recommendation).toMatchObject({ option: 'open' });
    expect(result.recommendation!.reason).toContain('不等于事项完成');
  });

  it('决定：裁决标为人专属；含不可逆命令的选项只给转提案提示', () => {
    const svc = makeService();
    const { decisionId } = recordDecision(svc);

    const result = anyCase(svc.state, decisionId);
    expect(result.target).toEqual({ kind: 'decision', id: decisionId });
    expect(result.decision).toMatchObject({
      factId: `decision:${decisionId}`,
      decisionId,
      status: 'open',
      recommendation: 'safe',
    });
    expect(result.decision!.options.map((option) => option.factId)).toEqual([
      'decision-option:safe',
      'decision-option:risky',
    ]);

    const safe = result.options.find((option) => option.key === 'decide:safe')!;
    const risky = result.options.find((option) => option.key === 'decide:risky')!;
    expect(safe).toMatchObject({
      command: `rdhub decide resolve ${decisionId} --option safe --reason <原因>`,
      humanOnly: true,
      irreversible: false,
    });
    expect(risky).toMatchObject({ command: null, humanOnly: true, irreversible: true });
    expect(risky.consequence).toContain('转提案');
    expect(risky.consequence).toContain('rdhub decide propose --from <文件>');
    expect(risky.consequence).not.toContain('rdhub decide resolve');

    expect(result.recommendation).toMatchObject({ option: 'decide:safe' });
    expect(result.recommendation!.option).not.toBe('decide:risky');
    expect(result.unknowns.map((unknown) => unknown.code)).toContain('irreversible_option');
  });

  it('回合：无最终裁决、回流待处理、未确认 blocking 偏差各自成事实；建议不 accept', () => {
    const svc = makeService();
    const { itemId, state, workPlanId } = roundCaseState(svc);

    const result = anyCase(state, `round:${itemId}`);
    expect(result.target).toEqual({ kind: 'round', id: itemId });
    expect(result.round).toMatchObject({
      factId: `round:${itemId}`,
      itemId,
      verdict: 'continue',
      noFinalVerdict: true,
    });
    expect(result.round!.openRound).not.toBeNull();
    expect(result.round!.pendingHandoffs).toContain(`handoff:${itemId}:${workPlanId.split(':').at(-1)}`);
    expect(result.round!.blockingUnacknowledged).toBeGreaterThan(0);

    const kinds = result.round!.judgments.map((judgment) => judgment.kind);
    expect(kinds).toContain('no_final_verdict');
    expect(kinds).toContain('handoff_pending');
    expect(kinds).toContain('blocking_deviation');
    expect(
      result.round!.judgments
        .filter((judgment) => judgment.kind === 'blocking_deviation')
        .every((judgment) => judgment.acknowledged === false),
    ).toBe(true);

    expect(result.options.map((option) => option.key)).toEqual([
      'round-close',
      'work:accept',
      'work:rework',
      'work:redirect',
      'open',
      'hold',
    ]);
    expect(result.options.find((option) => option.key === 'work:accept')).toMatchObject({
      irreversible: true,
      humanOnly: true,
    });
    expect(result.recommendation).toMatchObject({ option: 'open', command: `rdhub work ${result.round!.itemName}` });
    expect(result.recommendation!.option).not.toBe('work:accept');
    expect(result.recommendation!.reason).toContain('不自动 accept');
  });

  it('下一条：没有提案时按议程顺序取问询 / 决定，不退回提案切片', () => {
    const inquirySvc = makeService();
    const inquiryId = recordInquiry(inquirySvc, { question: '只有一个问询' });
    expect(next(inquirySvc.state).target).toEqual({ kind: 'inquiry', id: inquiryId });

    const decisionSvc = makeService();
    const { decisionId } = recordDecision(decisionSvc);
    expect(next(decisionSvc.state).target).toEqual({ kind: 'decision', id: decisionId });
  });
});

describe('风险与交付案件', () => {
  function addVersion(svc: Service, name = 'V0.1'): string {
    return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
  }

  it('风险：过期处置成案；处置只写 record_risk_disposition，不关闭风险', () => {
    const svc = makeService();
    const version = addVersion(svc);
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'watch',
      reason: '稍后复核',
      reviewAt: '2026-11-15',
    });

    const before = svc.state.items[risk]!;
    const judgement = next(svc.state);
    expect(judgement.target).toEqual({ kind: 'risk', id: risk });
    expect(judgement.proposal).toBeNull();
    expect(judgement.risk).toMatchObject({
      factId: `risk:${risk}`,
      riskId: risk,
      severity: 'high',
      open: true,
      dispositionStatus: 'expired',
      dispositionTotal: 1,
      closesRisk: false,
      offersCompletion: false,
    });
    expect(judgement.risk!.disposition).toMatchObject({
      decision: 'watch',
      reviewAt: '2026-11-15',
      status: 'expired',
    });
    // 严重度与过期升级都来自既有 inbox 投影，案件不重算。
    expect(judgement.agenda!.severity).toBe('blocking');
    expect(judgement.options.map((option) => option.key)).toEqual([
      'dispose:accept',
      'dispose:mitigate',
      'dispose:watch',
      'open',
    ]);
    for (const option of judgement.options.slice(0, 3)) {
      expect(option.consequence).toContain('处置 ≠ 关闭');
      expect(option.consequence).toContain('不提供完成 / 取消');
    }
    expect(judgement.options.some((option) => option.key === 'hold')).toBe(false);
    expect(judgement.recommendation).toMatchObject({ option: 'open' });

    const plan = caseActionPlan(svc.state, judgement, 'dispose:mitigate', {
      reason: '加监控',
      reviewAt: '2026-12-31',
    });
    expect(plan.commands).toEqual([
      {
        type: 'record_risk_disposition',
        riskId: risk,
        decision: 'mitigate',
        reason: '加监控',
        reviewAt: '2026-12-31',
      },
    ]);
    expect(
      plan.commands.some(
        (command) => command.type === 'complete_node' || command.type === 'cancel_node',
      ),
    ).toBe(false);
    expect(plan.requiresConfirmation).toBe(false);

    svc.dispatch(plan.commands[0]!);
    const after = svc.state.items[risk]!;
    expect(after.status).toBe(before.status);
    expect(after.criteria).toEqual(before.criteria);
    expect(after.metadata).toEqual(before.metadata);

    const refreshed = anyCase(svc.state, risk);
    expect(refreshed.risk!.dispositionStatus).toBe('current');
    expect(refreshed.risk!.disposition!.decision).toBe('mitigate');
    expect(refreshed.risk!.open).toBe(true);
    expect(anyCase(svc.state, `risk:${risk}`).target).toEqual({ kind: 'risk', id: risk });
  });

  it('交付：review 版本带 delivery 条目才成案；裁决只写 record_delivery，不完成版本', () => {
    const svc = makeService();
    const version = addVersion(svc);
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });

    const judgement = next(svc.state);
    expect(judgement.target).toEqual({ kind: 'delivery', id: version });
    expect(judgement.delivery).toMatchObject({
      factId: `delivery:${version}`,
      versionId: version,
      versionStatus: 'review',
      shipState: 'missing',
      shipCurrent: false,
      completesVersion: false,
    });
    expect(judgement.delivery!.entries.length).toBeGreaterThan(0);
    expect(judgement.options.map((option) => option.key)).toEqual([
      'delivery:ship',
      'delivery:hold',
      'open',
    ]);
    const verdicts = judgement.options.filter((option) =>
      option.key.startsWith('delivery:'),
    );
    expect(verdicts.every((option) => option.humanOnly)).toBe(true);
    expect(verdicts.filter((option) => option.irreversible).map((option) => option.key)).toEqual([
      'delivery:ship',
    ]);
    expect(judgement.recommendation).toMatchObject({ option: 'open' });
    expect(judgement.recommendation!.option).not.toBe('delivery:ship');
    expect(judgement.recommendation!.option).not.toBe('delivery:hold');

    const plan = caseActionPlan(svc.state, judgement, 'delivery:ship', {
      reason: '确认交付',
    });
    expect(plan).toMatchObject({
      optionKey: 'delivery:ship',
      mode: 'command',
      requiresConfirmation: true,
    });
    expect(plan.commands).toEqual([
      { type: 'record_delivery', versionId: version, decision: 'ship', reason: '确认交付' },
    ]);
    expect(
      catchDomainError(() => caseActionPlan(svc.state, judgement, 'delivery:ship')).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        caseActionPlan(svc.state, judgement, 'delivery:hold', {
          reason: '暂缓',
          reviewAt: '2026-12-31',
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    svc.dispatch(plan.commands[0]!);
    // 裁决只追加 delivery.recorded：版本仍是 review，等待原门禁。
    expect(svc.state.versions[version]!.status).toBe('review');
    const explicit = anyCase(svc.state, `delivery:${version}`);
    expect(explicit.delivery!.shipState).toBe('current');
    expect(explicit.delivery!.shipCurrent).toBe(true);
  });

  it('版本 bundle 没有 delivery 条目：不成交付案件，未知目标显式 empty', () => {
    const svc = makeService();
    const version = addVersion(svc);
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '同意交付',
    });

    const result = next(svc.state);
    expect(result.status).toBe('empty');
    expect(result.target).toBeNull();
    expect(result.note).toContain('delivery');

    // 显式目标仍可读：只展示现状，不伪造案件目标。
    const explicit = anyCase(svc.state, `delivery:${version}`);
    expect(explicit.target).toEqual({ kind: 'delivery', id: version });
    expect(explicit.delivery!.shipState).toBe('current');
  });
});

describe('案件叙事 case-narrative/v1', () => {
  it('合法叙事：claim 按序保留、每条带已命中引用，推荐既有可逆选项', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-narrative' });
    const result = caseFor(svc.state, proposalId);

    const factIds = caseFactIds(result);
    expect(factIds).toContain(`proposal:${proposalId}`);
    expect(factIds).toContain('command:0:set_project_direction');
    expect(new Set(factIds).size).toBe(factIds.length);

    const before = JSON.stringify(result);
    const report = buildCaseNarrative(result, {
      schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
      claims: [
        {
          text: '为什么选这个：提案未过期',
          cites: [`proposal:${proposalId}`, `revision:current:${result.revision}`],
        },
        { text: '最强反方：命令只有一条', cites: ['command:0:set_project_direction'] },
      ],
      recommendedOptionKey: 'reject',
      unknowns: ['缺少执行后的回滚证据'],
    });

    expect(report.schemaVersion).toBe(CASE_NARRATIVE_SCHEMA_VERSION);
    expect(report.notice).toBe(CASE_NARRATIVE_NOTICE);
    expect(report.claims.map((claim) => [claim.index, claim.text])).toEqual([
      [0, '为什么选这个：提案未过期'],
      [1, '最强反方：命令只有一条'],
    ]);
    expect(report.claims[0]!.cites).toEqual([
      `proposal:${proposalId}`,
      `revision:current:${result.revision}`,
    ]);
    expect(report.claims[1]!.cites).toEqual(['command:0:set_project_direction']);
    expect(report.recommendedOptionKey).toBe('reject');
    expect(report.warning).toBeNull();
    expect(report.unknowns).toEqual(['缺少执行后的回滚证据']);

    // 只读：不改变案件、选项或建议。
    expect(JSON.stringify(result)).toBe(before);
    expect(result.recommendation!.option).toBe('approve');
  });

  it('未知引用：逐条收集、整份拒绝并指出位置', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-cite' });
    const result = caseFor(svc.state, proposalId);

    const error = catchDomainError(() =>
      buildCaseNarrative(result, {
        schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
        claims: [
          { text: '第一条', cites: [`proposal:${proposalId}`, 'command:9:missing'] },
          { text: '第二条', cites: ['agenda:nope'] },
        ],
      }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.details['reason']).toBe('unknown_cite');
    expect(error.details['path']).toBe('$.claims[0].cites[1]');
    expect(error.details['rejected']).toEqual([
      { path: '$.claims[0].cites[1]', cite: 'command:9:missing' },
      { path: '$.claims[1].cites[0]', cite: 'agenda:nope' },
    ]);
    expect(error.message).toContain('$.claims[0].cites[1]');
  });

  it('跨案件引用：别的案件的事实 id 也按未知引用拒绝', () => {
    const svc = makeService();
    const first = recordProposal(svc, { proposalId: 'proposal-first' });
    const second = recordProposal(svc, { proposalId: 'proposal-second' });
    const firstCase = caseFor(svc.state, first);

    const error = catchDomainError(() =>
      buildCaseNarrative(firstCase, {
        schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
        claims: [{ text: '借用另一案件', cites: [`proposal:${second}`] }],
      }),
    );
    expect(error.details['reason']).toBe('unknown_cite');
    expect(error.details['rejected']).toEqual([
      { path: '$.claims[0].cites[0]', cite: `proposal:${second}` },
    ]);
  });

  it('坏 JSON / 空引用 / 超长 / 未知字段：固定原因码并指出位置', () => {
    const badJson = catchDomainError(() => parseCaseNarrativeText('{"claims":'));
    expect(badJson.code).toBe('INVALID_ARGUMENT');
    expect(badJson.details['reason']).toBe('bad_json');
    expect(badJson.details['path']).toBe('$');
    expect(typeof badJson.details['position']).toBe('number');
    expect(badJson.details['position']).toBe('{"claims":'.length);
    expect(badJson.details['line']).toBe(1);
    expect(badJson.details['column']).toBe('{"claims":'.length + 1);

    const base = { schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION };
    const emptyCite = catchDomainError(() =>
      parseCaseNarrative({ ...base, claims: [{ text: 'x', cites: [''] }] }),
    );
    expect(emptyCite.details).toMatchObject({
      reason: 'empty_cite',
      path: '$.claims[0].cites[0]',
    });

    const noCites = catchDomainError(() =>
      parseCaseNarrative({ ...base, claims: [{ text: 'x', cites: [] }] }),
    );
    expect(noCites.details).toMatchObject({
      reason: 'empty_cite',
      path: '$.claims[0].cites',
    });

    const tooManyCites = catchDomainError(() =>
      parseCaseNarrative({
        ...base,
        claims: [
          {
            text: 'x',
            cites: Array.from({ length: CASE_NARRATIVE_CITE_MAX + 1 }, (_, index) => `f${index}`),
          },
        ],
      }),
    );
    expect(tooManyCites.details).toMatchObject({
      reason: 'too_long',
      path: '$.claims[0].cites',
    });

    const longText = catchDomainError(() =>
      parseCaseNarrative({
        ...base,
        claims: [{ text: 'x'.repeat(CASE_NARRATIVE_TEXT_LIMIT + 1), cites: ['f'] }],
      }),
    );
    expect(longText.details).toMatchObject({ reason: 'too_long', path: '$.claims[0].text' });

    const tooManyClaims = catchDomainError(() =>
      parseCaseNarrative({
        ...base,
        claims: Array.from({ length: CASE_NARRATIVE_CLAIM_LIMIT + 1 }, () => ({
          text: 'x',
          cites: ['f'],
        })),
      }),
    );
    expect(tooManyClaims.details).toMatchObject({ reason: 'too_long', path: '$.claims' });

    const unknownField = catchDomainError(() =>
      parseCaseNarrative({
        ...base,
        claims: [{ text: 'x', cites: ['f'] }],
        verdict: 'approve',
      }),
    );
    expect(unknownField.details).toMatchObject({
      reason: 'invalid_shape',
      path: '$.verdict',
    });

    const wrongVersion = catchDomainError(() =>
      parseCaseNarrative({
        schemaVersion: 'case-narrative/v2',
        claims: [{ text: 'x', cites: ['f'] }],
      }),
    );
    expect(wrongVersion.details).toMatchObject({
      reason: 'invalid_shape',
      path: '$.schemaVersion',
    });
  });

  it('未知推荐选项：固定原因码并指出位置，不新增选项', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-option' });
    const result = caseFor(svc.state, proposalId);
    const optionsBefore = JSON.stringify(result.options);

    const error = catchDomainError(() =>
      buildCaseNarrative(result, {
        schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
        claims: [{ text: '论证', cites: [`proposal:${proposalId}`] }],
        recommendedOptionKey: 'invented-option',
      }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.details).toMatchObject({
      reason: 'unknown_option',
      path: '$.recommendedOptionKey',
      optionKey: 'invented-option',
    });
    expect(JSON.stringify(result.options)).toBe(optionsBefore);
  });

  it('不可逆选项：不采纳叙事推荐，保留核心建议并给固定 warning', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const proposalId = recordProposal(svc, {
      proposalId: 'proposal-irreversible-narrative',
      commands: [{ type: 'complete_node', nodeId: item }],
    });
    const result = caseFor(svc.state, proposalId);
    expect(result.recommendation!.option).toBe('hold');
    expect(result.options.find((option) => option.key === 'approve')!.irreversible).toBe(true);

    const report = buildCaseNarrative(result, {
      schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
      claims: [{ text: '快速完成', cites: ['command:0:complete_node'] }],
      recommendedOptionKey: 'approve',
    });
    expect(report.recommendedOptionKey).toBeNull();
    expect(report.warning).toEqual({
      code: 'irreversible_recommendation',
      message: CASE_NARRATIVE_IRREVERSIBLE_WARNING,
      optionKey: 'approve',
      optionLabel: '批准',
      coreRecommendation: 'hold',
    });
    // 核心建议不被叙事改变。
    expect(result.recommendation!.option).toBe('hold');
  });
});

describe('案件动作 case apply', () => {
  /** 用 plan 元信息真正执行提案命令：应用事实由既有 plan 投影计算。 */
  function applyProposalCommands(state: ProjectState, proposalId: string): ProjectState {
    return execute(
      state,
      { type: 'set_project_direction', expectation: '方向' },
      createSystemContext({
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
        plan: { id: `plan-${proposalId}`, reason: '推进事项' },
      }),
    ).state;
  }

  it('apply 只在已批准未应用时出现；未批准 / 已应用都没有', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-apply' });

    const proposed = caseFor(svc.state, proposalId);
    expect(proposed.options.map((option) => option.key)).not.toContain('apply');

    svc.dispatch({ type: 'resolve_proposal', proposalId, decision: 'approve' });
    const approved = caseFor(svc.state, proposalId);
    const apply = approved.options.find((option) => option.key === 'apply')!;
    expect(apply).toMatchObject({
      key: 'apply',
      command: `rdhub case apply ${proposalId} --option apply`,
      irreversible: false,
      humanOnly: false,
    });
    expect(approved.recommendation).toMatchObject({
      option: 'apply',
      command: `rdhub case apply ${proposalId} --option apply`,
    });

    const appliedState = applyProposalCommands(svc.state, proposalId);
    const applied = caseFor(appliedState, proposalId);
    expect(applied.proposal!.status).toBe('applied');
    expect(applied.options.map((option) => option.key)).not.toContain('apply');
  });

  it('含不可逆命令的已批准提案：apply 标记不可逆且永不推荐', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const proposalId = recordProposal(svc, {
      proposalId: 'proposal-apply-irreversible',
      commands: [{ type: 'complete_node', nodeId: item }],
    });
    svc.dispatch({ type: 'resolve_proposal', proposalId, decision: 'approve' });

    const result = caseFor(svc.state, proposalId);
    expect(result.options.find((option) => option.key === 'apply')).toMatchObject({
      irreversible: true,
    });
    expect(result.recommendation).toMatchObject({ option: 'hold', command: null });
    expect(result.recommendation!.option).not.toBe('apply');
  });

  it('approve / reject 只构造 resolve_proposal，规则来自既有裁决', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-action' });
    const judgement = caseFor(svc.state, proposalId);
    const before = JSON.stringify(svc.state);

    expect(caseActionPlan(svc.state, judgement, 'approve')).toEqual({
      optionKey: 'approve',
      mode: 'command',
      commands: [{ type: 'resolve_proposal', proposalId, decision: 'approve' }],
      planId: null,
      reason: null,
      requiresConfirmation: false,
    });
    expect(caseActionPlan(svc.state, judgement, 'reject', { reason: ' 不行 ' })).toEqual({
      optionKey: 'reject',
      mode: 'command',
      commands: [
        { type: 'resolve_proposal', proposalId, decision: 'reject', reason: '不行' },
      ],
      planId: null,
      reason: null,
      requiresConfirmation: false,
    });
    expect(catchDomainError(() => caseActionPlan(svc.state, judgement, 'reject')).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('apply 返回提案命令与 plan 元信息；未批准 / 已应用保持 plan 的错误码', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-plan' });
    const proposedCase = caseFor(svc.state, proposalId);
    expect(catchDomainError(() => caseActionPlan(svc.state, proposedCase, 'apply')).code).toBe(
      'INVALID_TRANSITION',
    );

    svc.dispatch({ type: 'resolve_proposal', proposalId, decision: 'approve' });
    const approvedCase = caseFor(svc.state, proposalId);
    expect(caseActionPlan(svc.state, approvedCase, 'apply')).toEqual({
      optionKey: 'apply',
      mode: 'apply',
      commands: [{ type: 'set_project_direction', expectation: '方向' }],
      planId: `plan-${proposalId}`,
      reason: '推进事项',
      requiresConfirmation: false,
    });

    const appliedState = applyProposalCommands(svc.state, proposalId);
    expect(catchDomainError(() => caseActionPlan(appliedState, approvedCase, 'apply')).code).toBe(
      'DUPLICATE',
    );
  });

  it('基线过期：approve 保持 plan approve 的 VERSION_CONFLICT', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-stale-action' });
    svc.dispatch({ type: 'set_project_direction', expectation: '新方向' });
    const judgement = caseFor(svc.state, proposalId);

    expect(judgement.proposal!.expired).toBe(true);
    expect(catchDomainError(() => caseActionPlan(svc.state, judgement, 'approve')).code).toBe(
      'VERSION_CONFLICT',
    );
  });

  it('assertCaseActionInput：只接受提案的 approve / reject / apply，原因有长度上限', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-input' });
    const judgement = caseFor(svc.state, proposalId);

    const empty = {
      answerText: null,
      reviewAt: null,
      roundSummary: null,
      workGoal: null,
    };
    expect(assertCaseActionInput(judgement, 'approve')).toEqual({
      optionKey: 'approve',
      reason: null,
      ...empty,
    });
    expect(assertCaseActionInput(judgement, 'apply', { reason: '  ' })).toEqual({
      optionKey: 'apply',
      reason: null,
      ...empty,
    });
    expect(catchDomainError(() => assertCaseActionInput(judgement, 'hold')).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() =>
        assertCaseActionInput(judgement, 'approve', { reason: 'x'.repeat(501) }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    const inquiryId = recordInquiry(svc);
    const inquiryCase = anyCase(svc.state, inquiryId);
    expect(catchDomainError(() => assertCaseActionInput(inquiryCase, 'approve')).code).toBe(
      'INVALID_ARGUMENT',
    );
  });
});

describe('案件动作：五类案件共享一条执行路径', () => {
  /** 不可逆选项永不进入 recommendation：有建议时必须命中一个可逆选项。 */
  function expectSafeRecommendation(judgement: Case): void {
    if (judgement.recommendation === null) return;
    const option = judgement.options.find(
      (entry) => entry.key === judgement.recommendation!.option,
    );
    expect(option).toBeDefined();
    expect(option!.irreversible).toBe(false);
  }

  it('问询：每个选项逐条构造 answer_inquiry，原因与正文由 core 断言', () => {
    const svc = makeService();
    const inquiryId = recordInquiry(svc, { recommendationIndex: 0 });
    const judgement = anyCase(svc.state, inquiryId);

    expect(caseActionPlan(svc.state, judgement, 'answer:0', { reason: ' 先做 ' })).toEqual({
      optionKey: 'answer:0',
      mode: 'command',
      commands: [
        { type: 'answer_inquiry', inquiryId, optionIndex: 0, reason: '先做' },
      ],
      planId: null,
      reason: null,
      requiresConfirmation: false,
    });
    expect(caseActionPlan(svc.state, judgement, 'answer:1', { reason: '不做' }).commands).toEqual([
      { type: 'answer_inquiry', inquiryId, optionIndex: 1, reason: '不做' },
    ]);
    expect(
      caseActionPlan(svc.state, judgement, 'answer-text', {
        reason: '补充',
        answerText: ' 自由文本 ',
      }).commands,
    ).toEqual([
      { type: 'answer_inquiry', inquiryId, text: '自由文本', reason: '补充' },
    ]);

    expect(catchDomainError(() => caseActionPlan(svc.state, judgement, 'answer:0')).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() =>
        caseActionPlan(svc.state, judgement, 'answer-text', { reason: '补充' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expectSafeRecommendation(judgement);
  });

  it('发现：四种处置逐条构造 resolve_finding，复核日期只给 deferred', () => {
    const svc = makeService();
    const { findingId } = recordFinding(svc);
    const judgement = anyCase(svc.state, findingId);

    for (const resolution of FINDING_RESOLUTIONS) {
      const reviewAt = resolution === 'deferred' ? '2026-12-31' : null;
      expect(
        caseActionPlan(svc.state, judgement, `resolve:${resolution}`, {
          reason: ' 已处理 ',
          reviewAt,
        }).commands,
      ).toEqual([
        {
          type: 'resolve_finding',
          findingId,
          resolution,
          reason: '已处理',
          ...(reviewAt === null ? {} : { reviewAt }),
        },
      ]);
    }
    expect(
      catchDomainError(() =>
        caseActionPlan(svc.state, judgement, 'resolve:fixed', {
          reason: '原因',
          reviewAt: '2026-12-31',
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        caseActionPlan(svc.state, judgement, 'resolve:deferred', {
          reason: '原因',
          reviewAt: '2026-02-30',
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() => caseActionPlan(svc.state, judgement, 'resolve:fixed', {})).code,
    ).toBe('INVALID_ARGUMENT');
    expectSafeRecommendation(judgement);
  });

  it('决定：裁决命令 + 选项命令，人专属显式确认，不可逆选项只能转提案', () => {
    const svc = makeService();
    const { decisionId, itemId } = recordDecision(svc);
    const judgement = anyCase(svc.state, decisionId);

    expect(caseActionPlan(svc.state, judgement, 'decide:safe', { reason: ' 采用 ' })).toEqual({
      optionKey: 'decide:safe',
      mode: 'command',
      commands: [
        { type: 'resolve_decision', decisionId, optionKey: 'safe', reason: '采用' },
        { type: 'change_status', nodeId: itemId, to: 'in_progress' },
      ],
      planId: null,
      reason: null,
      requiresConfirmation: true,
    });
    expect(
      catchDomainError(() =>
        caseActionPlan(svc.state, judgement, 'decide:risky', { reason: '直接完成' }),
      ).code,
    ).toBe('APPROVAL_REQUIRED');
    expect(
      catchDomainError(() => caseActionPlan(svc.state, judgement, 'decide:safe')).code,
    ).toBe('INVALID_ARGUMENT');
    expectSafeRecommendation(judgement);
  });

  it('回合：关闭回合与三种最终裁决复用既有命令层', () => {
    const svc = makeService();
    const { itemId, state } = roundCaseState(svc);
    const judgement = anyCase(state, itemId);

    expect(
      caseActionPlan(state, judgement, 'round-close', {
        reason: ' 收口 ',
        roundSummary: ' 这一轮完成 ',
      }),
    ).toEqual({
      optionKey: 'round-close',
      mode: 'command',
      commands: [
        { type: 'close_round', itemId, summary: '这一轮完成', reason: '收口' },
      ],
      planId: null,
      reason: null,
      requiresConfirmation: false,
    });

    for (const verdict of ['rework', 'redirect'] as const) {
      const plan = caseActionPlan(state, judgement, `work:${verdict}`, {
        reason: ' 裁决原因 ',
        workGoal: ' 新目标 ',
      });
      expect(plan.commands).toEqual(
        draftWorkVerdictPlan(state, itemId, {
          verdict,
          reason: '裁决原因',
          ...(verdict === 'redirect' ? { goal: '新目标' } : {}),
        }),
      );
      expect(plan.requiresConfirmation).toBe(true);
    }
    expect(
      catchDomainError(() =>
        caseActionPlan(state, judgement, 'work:accept', { reason: '受理' }),
      ).code,
    ).toBe('WORK_CONTRACT_DEVIATION');
    expect(
      catchDomainError(() =>
        caseActionPlan(state, judgement, 'work:redirect', { reason: '改向' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expectSafeRecommendation(judgement);
  });

  it('五类案件：不可逆选项永不进入 recommendation', () => {
    const svc = makeService();

    const proposalId = recordProposal(svc, { proposalId: 'proposal-safe-rec' });
    expectSafeRecommendation(anyCase(svc.state, proposalId));

    const inquiryId = recordInquiry(svc, { recommendationIndex: 0 });
    expectSafeRecommendation(anyCase(svc.state, inquiryId));

    const { findingId } = recordFinding(svc);
    expectSafeRecommendation(anyCase(svc.state, findingId));

    const { decisionId } = recordDecision(svc);
    expectSafeRecommendation(anyCase(svc.state, decisionId));

    const round = roundCaseState(svc);
    expectSafeRecommendation(anyCase(round.state, round.itemId));
  });
});
