import { describe, expect, it } from 'vitest';
import {
  DomainError,
  ProjectService,
  caseActionPlan,
  caseFactIds,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  execute,
  type CaseOptionKey,
  type Command,
} from '@project-engine/core';
import {
  EMPTY_CASE_SESSION_INPUT,
  buildCaseSession,
  caseEmptyText,
  caseApplyRequest,
  caseErrorText,
  caseNarrativeView,
  caseOptionCommand,
  caseOptionDryRun,
  caseOptionError,
  caseOptionNeedsConfirmation,
  caseOptionReasonRequired,
  caseOptionRequirementText,
  caseOptionWrites,
  type CaseSessionInput,
} from '../src/pages/CaseSession';

const FIXED_START = '2026-12-01T00:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: '测试项目', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function addNode(
  svc: ProjectService,
  parentId: string,
  name: string,
): string {
  const events = svc.dispatch({
    type: 'create_node',
    parentId,
    input: { name },
  });
  const id = events.find((event) => event.nodeId !== null)?.nodeId;
  if (id === undefined || id === null) throw new Error('期望实体创建事件');
  return id;
}

/** 记录一条提案；check 摘要与 findings 保持一致。 */
function recordProposal(
  svc: ProjectService,
  overrides: Record<string, unknown> = {},
): string {
  const proposalId = (overrides['proposalId'] as string | undefined) ?? 'proposal-1';
  const { proposalId: _proposalId, ...rest } = overrides;
  svc.dispatch({
    type: 'record_proposal',
    proposalId,
    planId: `plan-${proposalId}`,
    baselineRevision: svc.state.project.revision,
    reason: '推进事项',
    intent: '补充意图',
    commands: [{ type: 'set_project_direction', expectation: '方向' }],
    diff: { added: 1, updated: 0, removed: 0 },
    check: { blocking: 0, warning: 0, findings: [] },
    ...rest,
  } as unknown as Parameters<ProjectService['dispatch']>[0]);
  return proposalId;
}

function recordInquiry(
  svc: ProjectService,
  overrides: Partial<Extract<Command, { type: 'record_inquiry' }>> = {},
): string {
  const event = svc.dispatch({
    type: 'record_inquiry',
    scope: 'project',
    question: '要不要做？',
    options: [{ label: '做' }, { label: '不做' }],
    blocking: false,
    ...overrides,
  })[0];
  if (event === undefined) throw new Error('期望 inquiry.recorded 事件');
  return String(event.payload['inquiryId']);
}

function recordFinding(svc: ProjectService): string {
  const itemId = addNode(svc, svc.rootId, '待审查事项');
  svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'in_progress' });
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
    findings: [{ criterionId, status: 'fail', kind: 'evidence', note: '缺少报告' }],
  })[0]!;
  return `${String(review.payload['reviewId'])}:${criterionId}`;
}

function recordDecision(svc: ProjectService): string {
  const itemId = addNode(svc, svc.rootId, '决定事项');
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
  return String(event.payload['decisionId']);
}

function openRoundItem(svc: ProjectService): string {
  const itemId = addNode(svc, svc.rootId, '回合事项');
  svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'in_progress' });
  svc.dispatch({ type: 'open_round', itemId, intent: '推进这一轮', reason: '开始' });
  return itemId;
}

function addVersion(svc: ProjectService, name: string): string {
  const events = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name, type: 'version' },
  });
  const id = events.find((event) => event.nodeId !== null)?.nodeId;
  if (id === undefined || id === null) throw new Error('期望版本创建事件');
  return id;
}

function addRisk(svc: ProjectService, versionId: string, name: string): string {
  const events = svc.dispatch({
    type: 'create_node',
    parentId: versionId,
    input: { name, type: 'risk', metadata: { severity: 'high' } },
  });
  const id = events.find((event) => event.nodeId !== null)?.nodeId;
  if (id === undefined || id === null) throw new Error('期望风险创建事件');
  return id;
}

/** 每个写选项一份合法输入：reviewAt 只给 deferred，其余选项留空。 */
function inputForOption(key: CaseOptionKey): CaseSessionInput {
  return {
    ...EMPTY_CASE_SESSION_INPUT,
    reason: '原因',
    answerText: '自由回答',
    reviewAt: key === 'resolve:deferred' ? '2026-12-31' : '',
    roundSummary: '回合摘要',
    workGoal: '新目标',
  };
}

/** 命令或错误文案：两边必须完全一致，错误也不能被页面吞掉。 */
function captureCommands(fn: () => Command[]): Command[] | string {
  try {
    return fn();
  } catch (caught) {
    if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
    return caught instanceof Error ? caught.message : String(caught);
  }
}

describe('判断会话：同源案件', () => {
  it('nextCase 与 buildCase 同源：页面只转发 core 案件', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc);

    const next = buildCaseSession(svc.state);
    const built = buildCaseSession(svc.state, proposalId);

    expect(next.target).toEqual({ kind: 'proposal', id: proposalId });
    expect(built.target).toEqual(next.target);
    // 选项、推荐与严重度都来自 core，页面不重算。
    expect(built.options).toEqual(next.options);
    expect(built.recommendation).toEqual(next.recommendation);
    expect(built.agenda?.severity).toBe(next.agenda?.severity);
  });

  it('空队列显式空态：没有选项，不伪造命令', () => {
    const svc = makeService();

    const judgement = buildCaseSession(svc.state);

    expect(judgement.status).toBe('empty');
    expect(judgement.target).toBeNull();
    expect(judgement.options).toEqual([]);
    expect(judgement.recommendation).toBeNull();
    expect(caseEmptyText(judgement)).toBe('没有待判断事实');
  });
});

describe('判断会话：理由校验', () => {
  it('需要理由的选项在没有理由时禁用并说明；批准理由可选', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc);
    const judgement = buildCaseSession(svc.state, proposalId);
    const approve = judgement.options.find((option) => option.key === 'approve')!;
    const reject = judgement.options.find((option) => option.key === 'reject')!;
    const hold = judgement.options.find((option) => option.key === 'hold')!;

    expect(caseOptionWrites(approve)).toBe(true);
    expect(caseOptionWrites(hold)).toBe(false);
    expect(caseOptionReasonRequired(approve)).toBe(false);
    expect(caseOptionReasonRequired(reject)).toBe(true);
    expect(caseOptionRequirementText(reject, EMPTY_CASE_SESSION_INPUT)).toBe('需要理由');
    expect(
      caseOptionError(svc.state, judgement, reject, EMPTY_CASE_SESSION_INPUT),
    ).toContain('INVALID_ARGUMENT');
    expect(
      caseOptionError(svc.state, judgement, reject, {
        ...EMPTY_CASE_SESSION_INPUT,
        reason: '提案方向不对',
      }),
    ).toBeNull();
  });

  it('问询回答理由必填；自由回答还需要正文', () => {
    const svc = makeService();
    const inquiryId = recordInquiry(svc);
    const judgement = buildCaseSession(svc.state, inquiryId);
    const answer = judgement.options.find((option) => option.key === 'answer:0')!;
    const free = judgement.options.find((option) => option.key === 'answer-text')!;

    expect(caseOptionReasonRequired(answer)).toBe(true);
    expect(caseOptionRequirementText(answer, EMPTY_CASE_SESSION_INPUT)).toBe('需要理由');
    expect(caseOptionRequirementText(free, EMPTY_CASE_SESSION_INPUT)).toBe(
      '需要理由、回答正文',
    );
    expect(
      caseOptionError(svc.state, judgement, answer, {
        ...EMPTY_CASE_SESSION_INPUT,
        reason: '先做',
      }),
    ).toBeNull();
    expect(
      caseOptionError(svc.state, judgement, free, {
        ...EMPTY_CASE_SESSION_INPUT,
        reason: '补充回答',
      }),
    ).toBe('INVALID_ARGUMENT：选项与正文至少提供一个');
    expect(
      caseOptionError(svc.state, judgement, free, {
        ...EMPTY_CASE_SESSION_INPUT,
        reason: '补充回答',
        answerText: '自由文本',
      }),
    ).toBeNull();
  });
});

describe('判断会话：命令映射', () => {
  it('提案选项只构造 resolve_proposal：批准理由可选，驳回理由必填', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc);
    const judgement = buildCaseSession(svc.state, proposalId);
    const approve = judgement.options.find((option) => option.key === 'approve')!;
    const reject = judgement.options.find((option) => option.key === 'reject')!;

    expect(
      caseOptionCommand(svc.state, judgement, approve, {
        ...EMPTY_CASE_SESSION_INPUT,
        reason: '  ',
      }),
    ).toEqual([{ type: 'resolve_proposal', proposalId, decision: 'approve' }]);
    expect(
      caseOptionCommand(svc.state, judgement, reject, {
        ...EMPTY_CASE_SESSION_INPUT,
        reason: ' 不行 ',
      }),
    ).toEqual([
      { type: 'resolve_proposal', proposalId, decision: 'reject', reason: '不行' },
    ]);
  });

  it('问询选项只构造 answer_inquiry，不写本地状态', () => {
    const svc = makeService();
    const inquiryId = recordInquiry(svc);
    const judgement = buildCaseSession(svc.state, inquiryId);
    const answer = judgement.options.find((option) => option.key === 'answer:0')!;
    const free = judgement.options.find((option) => option.key === 'answer-text')!;
    const before = svc.state;

    expect(
      caseOptionCommand(svc.state, judgement, answer, {
        ...EMPTY_CASE_SESSION_INPUT,
        reason: '先做',
      }),
    ).toEqual([{ type: 'answer_inquiry', inquiryId, optionIndex: 0, reason: '先做' }]);
    expect(
      caseOptionCommand(svc.state, judgement, free, {
        ...EMPTY_CASE_SESSION_INPUT,
        reason: '补充',
        answerText: ' 自由文本 ',
      }),
    ).toEqual([
      { type: 'answer_inquiry', inquiryId, text: '自由文本', reason: '补充' },
    ]);
    expect(svc.state).toBe(before);
  });

  it('不可逆批准先展示 dry-run 摘要：不自动应用', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '事项');
    const proposalId = recordProposal(svc, {
      commands: [
        { type: 'change_status', nodeId: itemId, to: 'review' },
        { type: 'complete_node', nodeId: itemId },
      ],
    });
    const judgement = buildCaseSession(svc.state, proposalId);
    const approve = judgement.options.find((option) => option.key === 'approve')!;

    expect(approve.irreversible).toBe(true);
    const summary = caseOptionDryRun(judgement, approve, [
      { type: 'resolve_proposal', proposalId, decision: 'approve' },
    ]);
    expect(summary.commands.join('\n')).toContain('complete_node');
    expect(summary.commands.join('\n')).toContain('不可逆');
    expect(summary.note).toContain('不会应用');
    expect(summary.note).toContain(proposalId);
  });
});

describe('判断会话：应用选项', () => {
  it('已批准未应用：apply 走与 plan apply 同形的批量请求', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc);
    svc.dispatch({ type: 'resolve_proposal', proposalId, decision: 'approve' });
    const judgement = buildCaseSession(svc.state, proposalId);
    const apply = judgement.options.find((option) => option.key === 'apply')!;

    expect(apply).toBeDefined();
    expect(caseOptionReasonRequired(apply)).toBe(false);
    // 应用永远先展示 dry-run 摘要，不与确认合成一步。
    expect(caseOptionNeedsConfirmation(apply)).toBe(true);
    expect(caseOptionCommand(svc.state, judgement, apply, EMPTY_CASE_SESSION_INPUT)).toEqual([
      { type: 'set_project_direction', expectation: '方向' },
    ]);
    expect(caseApplyRequest(svc.state, judgement, EMPTY_CASE_SESSION_INPUT)).toEqual({
      commands: [{ type: 'set_project_direction', expectation: '方向' }],
      expectedRevision: svc.state.project.revision,
      planId: `plan-${proposalId}`,
      reason: '推进事项',
    });
  });

  it('未批准：没有 apply 选项；直接请求保持 plan apply 的错误码', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc);
    const judgement = buildCaseSession(svc.state, proposalId);

    expect(judgement.options.map((option) => option.key)).not.toContain('apply');
    try {
      caseApplyRequest(svc.state, judgement, EMPTY_CASE_SESSION_INPUT);
      throw new Error('期望 DomainError，但没有抛');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('INVALID_TRANSITION');
    }
  });
});

describe('判断会话：错误展示', () => {
  it('失败保留固定 code 与已执行步数，不前进', () => {
    const error = Object.assign(new DomainError('VERSION_CONFLICT', '基线已过期'), {
      applied: 1,
    });

    expect(caseErrorText(error)).toBe('VERSION_CONFLICT：基线已过期（已执行 1 步）');
  });
});

describe('判断会话：五类案件共享 core 映射', () => {
  it('每个写选项的命令与 core caseActionPlan 完全一致：Web 不再拥有映射逻辑', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc);
    const inquiryId = recordInquiry(svc);
    const findingId = recordFinding(svc);
    const decisionId = recordDecision(svc);
    const roundItemId = openRoundItem(svc);

    const compare = (service: ProjectService, refs: readonly string[]) => {
      for (const ref of refs) {
        const judgement = buildCaseSession(service.state, ref);
        for (const option of judgement.options.filter(caseOptionWrites)) {
          const input = inputForOption(option.key);
          const web = captureCommands(() =>
            caseOptionCommand(service.state, judgement, option, input),
          );
          const core = captureCommands(
            () =>
              caseActionPlan(service.state, judgement, option.key, {
                reason: input.reason,
                answerText: input.answerText,
                reviewAt: input.reviewAt,
                roundSummary: input.roundSummary,
                workGoal: input.workGoal,
              }).commands,
          );
          expect(web, `${judgement.target?.kind ?? 'empty'}:${option.key}`).toEqual(core);
        }
      }
    };

    compare(svc, [proposalId, inquiryId, findingId, decisionId, roundItemId]);

    // 已批准后多出 apply 选项：同一入口仍与 core 一致。
    const approvalSvc = makeService();
    const approvedProposalId = recordProposal(approvalSvc);
    approvalSvc.dispatch({
      type: 'resolve_proposal',
      proposalId: approvedProposalId,
      decision: 'approve',
    });
    compare(approvalSvc, [approvedProposalId]);
  });

  it('Demo：同一问询案件在 Web 与 CLI 各回答一次，事件载荷一致', () => {
    const svc = makeService();
    const inquiryId = recordInquiry(svc);
    const judgement = buildCaseSession(svc.state, inquiryId);
    const option = judgement.options.find((entry) => entry.key === 'answer:0')!;
    const input = { ...EMPTY_CASE_SESSION_INPUT, reason: '先做' };

    const webCommands = caseOptionCommand(svc.state, judgement, option, input);
    const cliCommands = caseActionPlan(svc.state, judgement, 'answer:0', {
      reason: input.reason,
    }).commands;
    expect(webCommands).toEqual(cliCommands);

    const context = () =>
      createSystemContext({
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      });
    const web = execute(svc.state, webCommands[0]!, context());
    const cli = execute(svc.state, cliCommands[0]!, context());
    expect(web.events.map((event) => ({ type: event.type, payload: event.payload }))).toEqual(
      cli.events.map((event) => ({ type: event.type, payload: event.payload })),
    );
    expect(web.events[0]!.type).toBe('inquiry.answered');
  });
});

describe('判断会话：风险与交付', () => {
  it('风险：处置选项与 CLI 同命令；理由与复核日期由 core 校验', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const riskId = addRisk(svc, version, '高风险');
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId,
      decision: 'watch',
      reason: '稍后复核',
      reviewAt: '2026-11-15',
    });

    const judgement = buildCaseSession(svc.state, riskId);
    expect(judgement.target).toEqual({ kind: 'risk', id: riskId });
    expect(judgement.options.map((option) => option.key)).toEqual([
      'dispose:accept',
      'dispose:mitigate',
      'dispose:watch',
      'open',
    ]);

    const mitigate = judgement.options.find((option) => option.key === 'dispose:mitigate')!;
    const input = {
      ...EMPTY_CASE_SESSION_INPUT,
      reason: '加监控',
      reviewAt: '2026-12-31',
    };
    expect(caseOptionCommand(svc.state, judgement, mitigate, input)).toEqual(
      caseActionPlan(svc.state, judgement, 'dispose:mitigate', input).commands,
    );
    expect(caseOptionCommand(svc.state, judgement, mitigate, input)).toEqual([
      {
        type: 'record_risk_disposition',
        riskId,
        decision: 'mitigate',
        reason: '加监控',
        reviewAt: '2026-12-31',
      },
    ]);
    expect(
      caseOptionError(svc.state, judgement, mitigate, { ...input, reason: '' }),
    ).toContain('INVALID_ARGUMENT');
    expect(
      caseOptionError(svc.state, judgement, mitigate, { ...input, reviewAt: '2026-13-40' }),
    ).toContain('INVALID_ARGUMENT');
    // 风险处置既不是不可逆也不是人专属：不需要额外的确认页。
    expect(caseOptionNeedsConfirmation(mitigate)).toBe(false);
  });

  it('交付：ship / hold 都是人专属，必须先看后果摘要；命令与 CLI 一致', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });

    const judgement = buildCaseSession(svc.state, `delivery:${version}`);
    expect(judgement.target).toEqual({ kind: 'delivery', id: version });
    const ship = judgement.options.find((option) => option.key === 'delivery:ship')!;
    const hold = judgement.options.find((option) => option.key === 'delivery:hold')!;
    expect(ship).toMatchObject({ irreversible: true, humanOnly: true });
    expect(hold).toMatchObject({ humanOnly: true });
    expect(caseOptionNeedsConfirmation(ship)).toBe(true);
    expect(caseOptionNeedsConfirmation(hold)).toBe(true);

    const input = { ...EMPTY_CASE_SESSION_INPUT, reason: '暂缓交付' };
    expect(caseOptionCommand(svc.state, judgement, hold, input)).toEqual(
      caseActionPlan(svc.state, judgement, 'delivery:hold', { reason: input.reason })
        .commands,
    );
    expect(caseOptionCommand(svc.state, judgement, hold, input)).toEqual([
      { type: 'record_delivery', versionId: version, decision: 'hold', reason: '暂缓交付' },
    ]);
    expect(
      caseOptionError(svc.state, judgement, hold, EMPTY_CASE_SESSION_INPUT),
    ).toContain('INVALID_ARGUMENT');
    expect(
      caseOptionError(svc.state, judgement, hold, { ...input, reviewAt: '2026-12-31' }),
    ).toContain('不支持复核点');
  });
});

describe('判断会话：案件论证只留在浏览器', () => {
  it('合法叙事：展示 claims、已命中引用与叙事未知，不改变案件', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc);
    const judgement = buildCaseSession(svc.state, proposalId);
    const text = JSON.stringify({
      schemaVersion: 'case-narrative/v1',
      claims: [
        {
          text: '为什么选这个：提案未过期',
          cites: [`proposal:${proposalId}`, `revision:current:${judgement.revision}`],
        },
        { text: '最强反方：只有一条命令', cites: ['command:0:set_project_direction'] },
      ],
      recommendedOptionKey: 'reject',
      unknowns: ['缺少执行后的回滚证据'],
    });
    const before = JSON.stringify(judgement);

    expect(caseNarrativeView(judgement, '   ')).toEqual({ kind: 'empty' });
    const view = caseNarrativeView(judgement, text);
    expect(view.kind).toBe('ready');
    if (view.kind !== 'ready') throw new Error('期望叙事通过校验');
    expect(view.report.notice).toBe('论证是材料，不是裁决');
    expect(view.report.claims.map((claim) => claim.cites)).toEqual([
      [`proposal:${proposalId}`, `revision:current:${judgement.revision}`],
      ['command:0:set_project_direction'],
    ]);
    expect(view.report.recommendedOptionKey).toBe('reject');
    expect(view.report.warning).toBeNull();
    expect(view.report.unknowns).toEqual(['缺少执行后的回滚证据']);

    // 只读：不修改案件、选项或建议，也不写任何事件。
    expect(JSON.stringify(judgement)).toBe(before);
    expect(svc.state.project.revision).toBe(judgement.revision);
  });

  it('未知引用：整份拒绝并逐条列出 rejected cites 与位置', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc);
    const judgement = buildCaseSession(svc.state, proposalId);
    const text = JSON.stringify({
      schemaVersion: 'case-narrative/v1',
      claims: [
        { text: '第一条', cites: [`proposal:${proposalId}`, 'command:9:missing'] },
        { text: '第二条', cites: ['agenda:nope'] },
      ],
    });

    const view = caseNarrativeView(judgement, text);
    expect(view).toMatchObject({
      kind: 'error',
      code: 'INVALID_ARGUMENT',
      reason: 'unknown_cite',
      path: '$.claims[0].cites[1]',
    });
    if (view.kind !== 'error') throw new Error('期望叙事被拒绝');
    expect(view.rejected).toEqual([
      { path: '$.claims[0].cites[1]', cite: 'command:9:missing' },
      { path: '$.claims[1].cites[0]', cite: 'agenda:nope' },
    ]);
  });

  it('不可逆推荐：不采纳叙事推荐，展示 warning 与核心建议', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    const judgement = buildCaseSession(svc.state, `delivery:${version}`);
    const text = JSON.stringify({
      schemaVersion: 'case-narrative/v1',
      claims: [{ text: '直接放行', cites: [`delivery:${version}`] }],
      recommendedOptionKey: 'delivery:ship',
    });

    const view = caseNarrativeView(judgement, text);
    expect(view.kind).toBe('ready');
    if (view.kind !== 'ready') throw new Error('期望叙事通过校验');
    expect(view.report.recommendedOptionKey).toBeNull();
    expect(view.report.warning).toMatchObject({
      code: 'irreversible_recommendation',
      optionKey: 'delivery:ship',
      coreRecommendation: 'open',
    });
  });

  it('坏 JSON：返回固定原因码，不把异常抛给页面', () => {
    const svc = makeService();
    const judgement = buildCaseSession(svc.state);

    const view = caseNarrativeView(judgement, '{"claims":');
    expect(view).toMatchObject({ kind: 'error', reason: 'bad_json', path: '$', rejected: [] });
  });
});

describe('判断会话：交付 Demo', () => {
  it('打开交付案件 → 粘贴论证通过引用校验 → hold 填理由 → 切到下一条', () => {
    const svc = makeService();
    const first = addVersion(svc, 'V0.1');
    const second = addVersion(svc, 'V0.2');
    for (const version of [first, second]) {
      svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    }

    // 显式打开第二个交付案件（判断会话的 pinned target）。
    const judgement = buildCaseSession(svc.state, `delivery:${second}`);
    expect(judgement.target).toEqual({ kind: 'delivery', id: second });

    // 粘贴论证：引用本案事实 id 时通过校验。
    const text = JSON.stringify({
      schemaVersion: 'case-narrative/v1',
      claims: [{ text: '交付门禁未满足', cites: [`delivery:${second}`] }],
      unknowns: ['缺少 ship 证据'],
    });
    expect(caseNarrativeView(judgement, text).kind).toBe('ready');
    expect(caseFactIds(judgement)).toContain(`delivery:${second}`);

    // 选择 hold 并填理由：先确认，再提交 core 生成的命令。
    const hold = judgement.options.find((option) => option.key === 'delivery:hold')!;
    const input = { ...EMPTY_CASE_SESSION_INPUT, reason: '暂缓交付' };
    expect(caseOptionNeedsConfirmation(hold)).toBe(true);
    const commands = caseOptionCommand(svc.state, judgement, hold, input);
    expect(commands).toEqual([
      { type: 'record_delivery', versionId: second, decision: 'hold', reason: '暂缓交付' },
    ]);
    for (const command of commands) svc.dispatch(command);

    // 成功后页面清空 pin：下一条是队列里的第一个交付案件。
    const next = buildCaseSession(svc.state);
    expect(next.target).toEqual({ kind: 'delivery', id: first });
  });
});
