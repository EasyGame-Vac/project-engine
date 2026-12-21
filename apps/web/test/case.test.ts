import { describe, expect, it } from 'vitest';
import {
  DomainError,
  ProjectService,
  caseActionPlan,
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
  caseOptionCommand,
  caseOptionDryRun,
  caseOptionError,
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
