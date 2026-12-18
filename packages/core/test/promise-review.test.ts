import { describe, expect, it } from 'vitest';
import {
  PROMISE_DRAFT_SCHEMA_VERSION,
  PROMISE_REVIEW_HINT_CODES,
  PROMISE_REVIEW_SCHEMA_VERSION,
  ProjectService,
  assertPromiseDraftReferences,
  buildPromiseProposalCommand,
  buildPromiseReview,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parsePromiseDraft,
  promiseDraftCommands,
  type BriefVersionQa,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

/** 确定性命令上下文：同一输入重复构建得到同一提案。 */
function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'promise-propose', type: 'agent' },
  });
}

interface RichVersion {
  svc: ProjectService;
  versionId: string;
  itemId: string;
  mappedGoalId: string;
  unmappedGoalId: string;
  noItemGoalId: string;
  memoryId: string;
  inquiryId: string;
  answeredInquiryId: string;
  versionQa: BriefVersionQa[];
}

function addVersion(svc: ProjectService, name: string, delivery: string): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
  svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  return id;
}

function addGoal(
  svc: ProjectService,
  versionId: string,
  name: string,
  itemIds: string[] = [],
): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
    itemIds,
  })[0]!.nodeId!;
}

function conclusionIdOf(events: ReturnType<ProjectService['dispatch']>): string {
  const event = events.find((entry) => entry.type === 'conclusion.recorded');
  const id = event?.payload['conclusionId'];
  if (typeof id !== 'string') throw new Error('缺少 conclusion.recorded 事件');
  return id;
}

function inquiryIdOf(events: ReturnType<ProjectService['dispatch']>): string {
  const event = events.find((entry) => entry.type === 'inquiry.recorded');
  const id = event?.payload['inquiryId'];
  if (typeof id !== 'string') throw new Error('缺少 inquiry.recorded 事件');
  return id;
}

/** 带承诺、预期修订、目标 / 事项、对账子句、范围决定、Q&A、记忆、问询、假设与发现的版本。 */
function richVersion(): RichVersion {
  const svc = makeService('承诺答辩项目');
  const versionId = addVersion(svc, 'V1.0', '交付承诺答辩闭环');

  svc.dispatch({
    type: 'set_version_expectation',
    versionId,
    expectation: '第一版预期',
  });
  svc.dispatch({
    type: 'set_version_expectation',
    versionId,
    expectation: '先让承诺可被回答问题',
    reason: '补充答辩边界',
  });

  const itemId = addNode(svc, versionId, '起草问题', { status: 'in_progress' });
  const mappedGoalId = addGoal(svc, versionId, '承载第一子句', [itemId]);
  const unmappedGoalId = addGoal(svc, versionId, '漂移目标');
  const noItemGoalId = addGoal(svc, versionId, '无事项目标');

  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses: [
      { key: 'clause-1', text: '第一子句可验证', goalIds: [mappedGoalId] },
      { key: 'clause-2', text: '第二子句暂无目标', goalIds: [] },
    ],
    supportGoals: [],
    reason: '记录承诺映射',
  });
  svc.dispatch({
    type: 'record_scope_change',
    versionId,
    targetKind: 'clause',
    targetId: 'clause-2',
    targetSnapshot: '第二子句暂无目标',
    resolution: 'keep',
    reason: '本轮暂不覆盖',
  });

  const memoryId = conclusionIdOf(
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: '答辩只产出问题',
      scope: 'version',
      scopeId: versionId,
    }),
  );
  svc.dispatch({
    type: 'record_conclusion',
    kind: 'assumption',
    text: '用户会逐条回答',
    scope: 'project',
  });
  svc.dispatch({
    type: 'record_conclusion',
    kind: 'note',
    text: '项目级有效记忆',
    scope: 'project',
  });

  const inquiryId = inquiryIdOf(
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: versionId,
      question: '交付边界是否包括回滚？',
      options: [{ label: '包括' }, { label: '不包括' }],
      blocking: true,
    }),
  );
  const answeredInquiryId = inquiryIdOf(
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'project',
      question: '已回答的问题',
      options: [{ label: '是' }],
      blocking: false,
    }),
  );
  svc.dispatch({
    type: 'answer_inquiry',
    inquiryId: answeredInquiryId,
    optionIndex: 0,
    reason: '已确定',
  });

  const versionQa: BriefVersionQa[] = [
    {
      id: 'qa-confirmed',
      versionId,
      question: '已确认问题',
      answer: '已确认答案',
      relatedRef: mappedGoalId,
      confirmed: true,
      sortOrder: 2,
    },
    {
      id: 'qa-unconfirmed',
      versionId,
      question: '讨论中的问题',
      answer: '待定',
      confirmed: false,
      sortOrder: 1,
    },
    {
      id: 'qa-other-version',
      versionId: 'version_other',
      question: '别的版本',
      answer: '不应出现',
      confirmed: true,
      sortOrder: 0,
    },
  ];

  return {
    svc,
    versionId,
    itemId,
    mappedGoalId,
    unmappedGoalId,
    noItemGoalId,
    memoryId,
    inquiryId,
    answeredInquiryId,
    versionQa,
  };
}

function validDraft(versionId: string, issues: unknown[] = [validIssue()]) {
  return {
    schemaVersion: PROMISE_DRAFT_SCHEMA_VERSION,
    versionId,
    reason: '从反面复核版本承诺',
    intent: '把承诺疑问落成可回答的问题',
    issues,
  };
}

function validIssue(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'promise',
    claim: '承诺里的「闭环」可能指两种范围',
    question: '这一版的闭环是否包含所有问询回答？',
    options: [
      { label: '包含', tradeoff: '范围更大' },
      { label: '不包含', tradeoff: '范围更小' },
    ],
    recommendationIndex: 1,
    blocking: true,
    note: '需要人回答',
    ...overrides,
  };
}

function applyProposal(service: ProjectService, proposalId: string): ProjectService {
  const record = service.state.events
    .filter((event) => event.type === 'plan.proposed')
    .map((event) => event.payload as Record<string, unknown>)
    .find((payload) => payload['proposalId'] === proposalId);
  if (record === undefined) throw new Error(`提案不存在：${proposalId}`);
  const commands = record['commands'] as Command[];
  const applied = new ProjectService(service.state, {
    context: {
      ids: createSequentialIds(5000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'plan-apply', type: 'agent' },
      plan: { id: String(record['planId']), reason: String(record['reason']) },
    },
  });
  for (const command of commands) applied.dispatch(command);
  return applied;
}

describe('承诺答辩上下文 promise-review/v1', () => {
  it('组合既有投影：字段齐全、同一 revision 输出确定且不产生事件', () => {
    const rich = richVersion();
    const { svc, versionId, versionQa } = rich;
    const before = JSON.stringify(svc.state);
    const options = { generatedAt: svc.state.project.updatedAt, versionQa };
    const first = buildPromiseReview(svc.state, versionId, options);
    const second = buildPromiseReview(svc.state, 'V1.0', options);

    expect(second).toEqual(first);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(first.schemaVersion).toBe(PROMISE_REVIEW_SCHEMA_VERSION);
    expect(first.projectId).toBe(svc.state.project.id);
    expect(first.revision).toBe(svc.state.project.revision);
    expect(first.versionId).toBe(versionId);

    expect(first.version.id).toBe(versionId);
    expect(first.version.name).toBe('V1.0');
    expect(first.version.delivery).toBe('交付承诺答辩闭环');
    expect(first.version.status).toBe('stale');
    expect(first.version.staleReasons).toEqual(['goal_added']);
    expect(first.version.promise).toBe('交付承诺答辩闭环');
    expect(first.version.expectation).toBe('先让承诺可被回答问题');
    expect(first.version.expectationRevisions.map((entry) => entry.text)).toEqual(['第一版预期']);
    expect(first.version.commitment?.current).toBe('先让承诺可被回答问题');
    expect(first.version.clauses.map((clause) => clause.key)).toEqual(['clause-1', 'clause-2']);
    expect(first.version.decisions).toHaveLength(1);
    expect(first.version.decisions[0]).toMatchObject({
      targetKind: 'clause',
      targetId: 'clause-2',
      resolution: 'keep',
      valid: true,
    });
    expect(first.version.invalidDecisions).toEqual([]);
    expect(first.clauses).toEqual(first.version.clauses);
    expect(first.decisions).toEqual(first.version.decisions);

    expect(first.goals.map((goal) => goal.id)).toEqual([
      rich.mappedGoalId,
      rich.unmappedGoalId,
      rich.noItemGoalId,
    ]);
    expect(first.goals.find((goal) => goal.id === rich.mappedGoalId)).toMatchObject({
      mapped: true,
      explained: true,
      kind: 'implementation',
    });
    expect(first.goals.find((goal) => goal.id === rich.mappedGoalId)?.content).toBe(
      '承载第一子句 的内容',
    );
    expect(first.goals.find((goal) => goal.id === rich.unmappedGoalId)).toMatchObject({
      mapped: false,
      explained: false,
    });

    expect(first.items.map((item) => item.id)).toEqual([rich.itemId]);
    expect(first.items[0]).toMatchObject({
      name: '起草问题',
      type: 'task',
      status: 'in_progress',
      active: true,
    });

    expect(first.confirmedQa.map((entry) => entry.id)).toEqual(['qa-confirmed']);
    expect(first.unconfirmedQa.map((entry) => entry.id)).toEqual(['qa-unconfirmed']);
    expect(first.memory.entries.map((entry) => entry.id)).toContain(rich.memoryId);
    expect(first.memory.entries.some((entry) => entry.text === '项目级有效记忆')).toBe(true);
    expect(first.memory.total).toBe(first.memory.entries.length);
    expect(first.memory.truncated).toBe(false);

    expect(first.inquiries.entries.map((entry) => entry.id)).toEqual([rich.inquiryId]);
    expect(first.inquiries.total).toBe(1);
    expect(first.inquiries.truncated).toBe(false);

    expect(first.findings.length).toBeGreaterThan(0);
    expect(first.hints.length).toBeGreaterThan(0);
    expect(first.hints.every((hint) => hint.heuristic === true)).toBe(true);
    expect(first.hints.every((hint) => hint.closeHint.length > 0)).toBe(true);

    expect(first.draft.schemaVersion).toBe(PROMISE_DRAFT_SCHEMA_VERSION);
    expect(first.boundary.readOnly).toBe(true);
    expect(first.boundary.writes).toEqual([]);
    expect(first.boundary.statement).toContain('问题是输入，不是结论');
  });

  it('hints 按固定 code 顺序输出，覆盖发现与开放假设', () => {
    const rich = richVersion();
    const review = buildPromiseReview(rich.svc.state, rich.versionId, {
      generatedAt: rich.svc.state.project.updatedAt,
      versionQa: rich.versionQa,
    });
    const codes = review.hints.map((hint) => hint.code);
    expect(codes).toContain('alignment_stale');
    expect(codes).toContain('clause_unserved');
    expect(codes).toContain('goal_unmapped');
    expect(codes).toContain('goal_without_verifiable_item');
    expect(codes).toContain('qa_unconfirmed');
    expect(codes).toContain('open_assumption');
    const order = new Map(
      PROMISE_REVIEW_HINT_CODES.map((code, index) => [code as string, index] as const),
    );
    const sorted = [...codes].sort((left, right) => order.get(left)! - order.get(right)!);
    expect(codes).toEqual(sorted);
    const open = review.hints.find((hint) => hint.code === 'open_assumption')!;
    expect(open.severity).toBe('info');
    expect(open.message).toContain('用户会逐条回答');
  });

  it('hints 固定 code 顺序并覆盖全部 9 个 code，每条 heuristic: true 且带 closeHint', () => {
    expect([...PROMISE_REVIEW_HINT_CODES]).toEqual([
      'expectation_missing',
      'expectation_stale',
      'alignment_missing',
      'alignment_stale',
      'clause_unserved',
      'goal_unmapped',
      'goal_without_verifiable_item',
      'qa_unconfirmed',
      'open_assumption',
    ]);
    const rich = richVersion();
    const review = buildPromiseReview(rich.svc.state, rich.versionId, {
      generatedAt: rich.svc.state.project.updatedAt,
      versionQa: rich.versionQa,
    });
    for (const hint of review.hints) {
      expect(hint.heuristic).toBe(true);
      expect(hint.closeHint.length).toBeGreaterThan(0);
    }

    const noExpectationSvc = makeService('无预期项目');
    const noExpectation = addVersion(noExpectationSvc, 'V0.2', '尚未定义预期的交付');
    const missing = buildPromiseReview(noExpectationSvc.state, noExpectation, {
      generatedAt: noExpectationSvc.state.project.updatedAt,
    });
    expect(missing.hints.map((hint) => hint.code)).toContain('expectation_missing');
    expect(missing.hints.every((hint) => hint.heuristic === true)).toBe(true);
    expect(missing.hints.every((hint) => hint.closeHint.length > 0)).toBe(true);
  });

  it('无对账版本：显式空态，不伪造承诺', () => {
    const svc = makeService('空版本项目');
    const versionId = addVersion(svc, 'V0.1', '尚未对账');
    const review = buildPromiseReview(svc.state, versionId, {
      generatedAt: svc.state.project.updatedAt,
    });
    expect(review.version.status).toBe('missing');
    expect(review.version.promise).toBeNull();
    expect(review.version.expectation).toBeNull();
    expect(review.version.expectationRevisions).toEqual([]);
    expect(review.version.clauses).toEqual([]);
    expect(review.version.decisions).toEqual([]);
    expect(review.version.latest).toBeNull();
    expect(review.confirmedQa).toEqual([]);
    expect(review.unconfirmedQa).toEqual([]);
    expect(review.hints.map((hint) => hint.code)).toContain('expectation_missing');
  });

  it('limit 截断 Q&A / 记忆 / 问询并标记 truncated；非法 limit 显式失败', () => {
    const rich = richVersion();
    const review = buildPromiseReview(rich.svc.state, rich.versionId, {
      generatedAt: rich.svc.state.project.updatedAt,
      versionQa: rich.versionQa,
      limit: 1,
    });
    expect(review.confirmedQa).toHaveLength(1);
    expect(review.unconfirmedQa).toHaveLength(1);
    expect(review.memory.entries).toHaveLength(1);
    expect(review.memory.truncated).toBe(review.memory.total > 1);
    expect(review.inquiries.entries).toHaveLength(1);

    const error = catchDomainError(() =>
      buildPromiseReview(rich.svc.state, rich.versionId, {
        generatedAt: rich.svc.state.project.updatedAt,
        limit: 0,
      }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('版本不存在显式失败', () => {
    const svc = makeService();
    const error = catchDomainError(() =>
      buildPromiseReview(svc.state, '不存在', { generatedAt: svc.state.project.updatedAt }),
    );
    expect(error.code).toBe('NODE_NOT_FOUND');
  });
});

describe('承诺草案 promise-draft/v1', () => {
  it('解析合法草案：去空白并按 issues 顺序映射为 record_inquiry', () => {
    const draft = parsePromiseDraft({
      ...validDraft('  version_1  ', [
        {
          ...validIssue(),
          kind: 'clause',
          clauseKey: ' clause-1 ',
          claim: '  声明  ',
          question: '  问题？  ',
          options: [{ label: '  选项 A  ', tradeoff: '  取舍  ' }, { label: '选项 B' }],
          note: '  备注  ',
        },
        {
          kind: 'other',
          claim: '第二条',
          question: '第二个问题？',
          options: [{ label: '只有一个' }],
        },
      ]),
      proposalId: ' proposal:1 ',
      planId: ' plan:1 ',
      baselineRevision: 3,
    });
    expect(draft.versionId).toBe('version_1');
    expect(draft.proposalId).toBe('proposal:1');
    expect(draft.planId).toBe('plan:1');
    expect(draft.baselineRevision).toBe(3);
    expect(draft.issues[0]).toMatchObject({
      kind: 'clause',
      clauseKey: 'clause-1',
      claim: '声明',
      question: '问题？',
      options: [{ label: '选项 A', tradeoff: '取舍' }, { label: '选项 B' }],
      note: '备注',
    });

    const commands = promiseDraftCommands('version_1', draft);
    expect(commands).toEqual([
      {
        type: 'record_inquiry',
        scope: 'version',
        scopeId: 'version_1',
        question: '问题？',
        options: [
          { label: '选项 A', tradeoff: '取舍' },
          { label: '选项 B' },
        ],
        recommendationIndex: 1,
        blocking: true,
      },
      {
        type: 'record_inquiry',
        scope: 'version',
        scopeId: 'version_1',
        question: '第二个问题？',
        options: [{ label: '只有一个' }],
        blocking: false,
      },
    ]);
  });

  it('未知字段 / 空 issues / 超上限 / 非法 kind / 空文本都是稳定结构错误', () => {
    const parse = (overrides: Record<string, unknown>) =>
      catchDomainError(() => parsePromiseDraft({ ...validDraft('version_1'), ...overrides }));

    expect(parse({ extra: 1 }).message).toContain('未知字段');
    expect(parse({ schemaVersion: 'promise-draft/v2' }).code).toBe('INVALID_ARGUMENT');
    expect(parse({ issues: [] }).message).toContain('不能为空');
    expect(parse({ issues: Array.from({ length: 50 }, () => validIssue()) }).message).toContain(
      '不能超过',
    );
    expect(
      parse({ issues: [validIssue({ extra: 1 })] }).message,
    ).toContain('未知字段');
    expect(parse({ issues: [validIssue({ kind: 'unknown' })] }).message).toContain('kind 非法');
    expect(parse({ issues: [validIssue({ claim: '   ' })] }).message).toContain('不能为空');
    expect(parse({ issues: [validIssue({ question: 'x'.repeat(2001) })] }).message).toContain(
      '不能超过',
    );
    expect(parse({ issues: [validIssue({ options: [] })] }).message).toContain('1–5');
    expect(
      parse({
        issues: [
          validIssue({ options: Array.from({ length: 6 }, (_, i) => ({ label: `o${i}` })) }),
        ],
      }).message,
    ).toContain('1–5');
    expect(
      parse({
        issues: [validIssue({ options: [{ label: '重复' }, { label: ' 重复 ' }] })],
      }).code,
    ).toBe('DUPLICATE');
    expect(parse({ issues: [validIssue({ recommendationIndex: 2 })] }).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(parse({ issues: [validIssue({ blocking: 'yes' })] }).code).toBe('INVALID_ARGUMENT');
    expect(parse({ baselineRevision: -1 }).code).toBe('INVALID_ARGUMENT');
    expect(parse({ reason: 'x'.repeat(2001) }).message).toContain('不能超过');
  });

  it('重复 (kind, 引用) 稳定拒绝；不同 kind 引用同一对象允许', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ kind: 'clause', clauseKey: 'clause-1' }, 'clauseKey'],
      [{ kind: 'goal', goalId: 'goal-1' }, 'goalId'],
      [{ kind: 'qa', qaId: 'qa-1' }, 'qaId'],
      [{ kind: 'memory', memoryId: 'memory-1' }, 'memoryId'],
      [{ kind: 'inquiry', inquiryId: 'inquiry-1' }, 'inquiryId'],
    ];
    for (const [overrides, field] of cases) {
      const error = catchDomainError(() =>
        parsePromiseDraft({
          ...validDraft('version_1', [validIssue(overrides), validIssue(overrides)]),
        }),
      );
      expect(error.code).toBe('DUPLICATE');
      expect(error.details['field']).toBe(field);
      expect(error.details['id']).toBeDefined();
      expect(error.details['issueIndex']).toBe(1);
      expect(error.details['firstIndex']).toBe(0);
    }

    const differentKinds = parsePromiseDraft({
      ...validDraft('version_1', [
        validIssue({ kind: 'clause', clauseKey: 'shared-1' }),
        validIssue({ kind: 'goal', clauseKey: 'shared-1' }),
        validIssue({ kind: 'clause', clauseKey: 'clause-2' }),
      ]),
    });
    expect(differentKinds.issues).toHaveLength(3);
  });

  it('blocking issue 最多 5 条：恰好 5 条允许，第 6 条稳定拒绝；非 blocking 不受此限', () => {
    const five = parsePromiseDraft({
      ...validDraft(
        'version_1',
        Array.from({ length: 5 }, () => validIssue({ blocking: true })),
      ),
    });
    expect(five.issues).toHaveLength(5);

    const error = catchDomainError(() =>
      parsePromiseDraft({
        ...validDraft(
          'version_1',
          Array.from({ length: 6 }, () => validIssue({ blocking: true })),
        ),
      }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.details['field']).toBe('issues');
    expect(error.details['blocking']).toBe(6);
    expect(error.details['limit']).toBe(5);

    const nonBlocking = parsePromiseDraft({
      ...validDraft(
        'version_1',
        Array.from({ length: 10 }, () => validIssue({ blocking: false })),
      ),
    });
    expect(nonBlocking.issues).toHaveLength(10);
  });

  it('引用校验：版本、子句、目标、Q&A、记忆、问询存在且未回答', () => {
    const rich = richVersion();
    const baseIssue = validIssue({
      kind: 'clause',
      clauseKey: 'clause-1',
      goalId: rich.mappedGoalId,
      qaId: 'qa-confirmed',
      memoryId: rich.memoryId,
      inquiryId: rich.inquiryId,
    });

    expect(() =>
      assertPromiseDraftReferences(
        rich.svc.state,
        parsePromiseDraft({ ...validDraft(rich.versionId, [baseIssue]) }),
        { versionQa: rich.versionQa },
      ),
    ).not.toThrow();

    const expectMissing = (overrides: Record<string, unknown>, field: string) => {
      const draft = parsePromiseDraft({
        ...validDraft(rich.versionId, [validIssue(overrides)]),
      });
      const error = catchDomainError(() =>
        assertPromiseDraftReferences(rich.svc.state, draft, { versionQa: rich.versionQa }),
      );
      expect(error.code).toBe('NODE_NOT_FOUND');
      expect(error.details[field]).toBeDefined();
    };
    expectMissing({ kind: 'clause', clauseKey: 'clause_missing' }, 'clauseKey');
    expectMissing({ kind: 'goal', goalId: 'goal_missing' }, 'goalId');
    expectMissing({ kind: 'qa', qaId: 'qa_missing' }, 'qaId');
    expectMissing({ kind: 'qa', qaId: 'qa-other-version' }, 'qaId');
    expectMissing({ kind: 'memory', memoryId: 'memory_missing' }, 'memoryId');
    expectMissing({ kind: 'inquiry', inquiryId: 'inquiry_missing' }, 'inquiryId');

    // 归属校验：别的版本的目标不能引用。
    const otherVersion = addVersion(rich.svc, 'V9.9', '其它版本交付');
    const otherGoalId = addGoal(rich.svc, otherVersion, '其它版本目标');
    expectMissing({ kind: 'goal', goalId: otherGoalId }, 'goalId');

    const answeredDraft = parsePromiseDraft({
      ...validDraft(rich.versionId, [validIssue({ kind: 'inquiry', inquiryId: rich.answeredInquiryId })]),
    });
    const answered = catchDomainError(() =>
      assertPromiseDraftReferences(rich.svc.state, answeredDraft, {
        versionQa: rich.versionQa,
      }),
    );
    expect(answered.code).toBe('INVALID_ARGUMENT');

    // 未注入 versionQa 时跳过 qaId 存在性校验。
    const unknownQa = parsePromiseDraft({
      ...validDraft(rich.versionId, [validIssue({ kind: 'qa', qaId: 'qa_unchecked' })]),
    });
    expect(() => assertPromiseDraftReferences(rich.svc.state, unknownQa)).not.toThrow();

    const missingVersion = parsePromiseDraft({
      ...validDraft('missing_version', [validIssue()]),
    });
    expect(
      catchDomainError(() => assertPromiseDraftReferences(rich.svc.state, missingVersion)).code,
    ).toBe('NODE_NOT_FOUND');
  });
});

describe('承诺提案 promise propose', () => {
  it('合法草案只落一条 record_proposal；批准前版本 / 目标 / 事项 / 问询零变化', () => {
    const rich = richVersion();
    const { svc, versionId } = rich;
    const before = JSON.stringify(svc.state);
    const versionsBefore = JSON.stringify(svc.state.versions);
    const goalsBefore = JSON.stringify(svc.state.goals);
    const itemsBefore = JSON.stringify(svc.state.items);
    const eventsBefore = svc.state.events.length;
    const draft = validDraft(versionId, [
      validIssue({
        kind: 'clause',
        clauseKey: 'clause-1',
        goalId: rich.mappedGoalId,
      }),
      validIssue({
        kind: 'memory',
        memoryId: rich.memoryId,
        claim: '记忆可能过期',
        question: '这条记忆还成立吗？',
        options: [{ label: '成立' }, { label: '不成立' }],
        recommendationIndex: 0,
        blocking: false,
      }),
    ]);
    const built = buildPromiseProposalCommand(
      svc.state,
      { draft, proposalId: 'proposal:caller', versionQa: rich.versionQa },
      context(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案可记录');

    expect(built.command.type).toBe('record_proposal');
    expect(built.command.proposalId).toBe('proposal:caller');
    expect(built.command.planId).toBe('proposal:caller');
    expect(built.issueCount).toBe(2);
    expect(built.versionId).toBe(versionId);
    expect(built.commands).toHaveLength(2);
    expect(built.command.commands).toEqual(built.commands);
    expect(built.command.reason).toContain('clause');
    expect(built.command.reason).toContain('memory');
    expect(built.command.reason).toContain(draft.reason);
    expect(built.command.reason.length).toBeLessThanOrEqual(500);
    for (const command of built.commands) {
      expect(command).toMatchObject({
        type: 'record_inquiry',
        scope: 'version',
        scopeId: versionId,
      });
      if (command.type !== 'record_inquiry') throw new Error('应为 record_inquiry');
      expect(typeof command.blocking).toBe('boolean');
    }
    expect(built.commands[0]).toMatchObject({ blocking: true, recommendationIndex: 1 });
    expect(built.commands[1]).toMatchObject({ blocking: false, recommendationIndex: 0 });

    // 构建是纯函数：不改 state。
    expect(JSON.stringify(svc.state)).toBe(before);

    const proposed = svc.dispatch(built.command);
    expect(proposed.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.state.events.length).toBe(eventsBefore + 1);

    // 批准前：版本 / 目标 / 事项 / 问询不变。
    expect(JSON.stringify(svc.state.versions)).toBe(versionsBefore);
    expect(JSON.stringify(svc.state.goals)).toBe(goalsBefore);
    expect(JSON.stringify(svc.state.items)).toBe(itemsBefore);
    const inquiriesBefore = svc.state.events.filter((event) => event.type === 'inquiry.recorded').length;
    const approve = svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:caller',
      decision: 'approve',
    });
    expect(approve.map((event) => event.type)).toEqual(['plan.approved']);
    expect(svc.state.events.filter((event) => event.type === 'inquiry.recorded').length).toBe(
      inquiriesBefore,
    );
  });

  it('plan approve + plan apply 后追加 N 条 inquiry.recorded，可按版本读回', () => {
    const rich = richVersion();
    const issues = [
      validIssue({ kind: 'promise' }),
      validIssue({
        kind: 'goal',
        goalId: rich.mappedGoalId,
        claim: '目标可能不服务承诺',
        question: '这个目标还服务承诺吗？',
        options: [{ label: '服务' }, { label: '不服务' }],
      }),
      validIssue({
        kind: 'clause',
        clauseKey: 'clause-1',
        claim: '子句可能没有可验证目标',
        question: '子句由谁承载？',
        options: [{ label: '已有目标' }, { label: '需要补目标' }],
      }),
    ];
    const built = buildPromiseProposalCommand(
      rich.svc.state,
      { draft: validDraft(rich.versionId, issues), proposalId: 'proposal:apply' },
      context(),
    );
    if (!built.ok) throw new Error('期望提案可记录');
    rich.svc.dispatch(built.command);
    rich.svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:apply',
      decision: 'approve',
    });
    const before = rich.svc.state.events.length;
    const applied = applyProposal(rich.svc, 'proposal:apply');
    const added = applied.state.events.slice(before);
    expect(added.map((event) => event.type)).toEqual([
      'inquiry.recorded',
      'inquiry.recorded',
      'inquiry.recorded',
    ]);

    const review = buildPromiseReview(applied.state, rich.versionId, {
      generatedAt: applied.state.project.updatedAt,
      versionQa: rich.versionQa,
    });
    const questions = review.inquiries.entries.map((entry) => entry.question);
    expect(questions).toContain('这一版的闭环是否包含所有问询回答？');
    expect(questions).toContain('这个目标还服务承诺吗？');
    expect(questions).toContain('子句由谁承载？');
    expect(
      review.inquiries.entries.filter((entry) => entry.scopeId === rich.versionId),
    ).toHaveLength(1 + 3);
  });

  it('提案 reason 带上全部 issue kind，超过 500 字稳定拒绝', () => {
    const rich = richVersion();
    const longReason = '原'.repeat(480);
    const error = catchDomainError(() =>
      buildPromiseProposalCommand(
        rich.svc.state,
        {
          draft: {
            ...validDraft(rich.versionId, [
              validIssue({ kind: 'expectation' }),
              validIssue({ kind: 'clause', clauseKey: 'clause-1' }),
            ]),
            reason: longReason,
          },
          proposalId: 'proposal:long',
        },
        context(),
      ),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.details['field']).toBe('reason');
    expect(error.details['limit']).toBe(500);
  });

  it('baselineRevision 过期返回 VERSION_CONFLICT 且不构造提案', () => {
    const rich = richVersion();
    const eventsBefore = rich.svc.state.events.length;
    const staleRevision = rich.svc.state.project.revision - 1;
    const error = catchDomainError(() =>
      buildPromiseProposalCommand(
        rich.svc.state,
        {
          draft: { ...validDraft(rich.versionId), baselineRevision: staleRevision },
          proposalId: 'proposal:stale',
        },
        context(),
      ),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details['baselineRevision']).toBe(staleRevision);
    expect(error.details['currentRevision']).toBe(rich.svc.state.project.revision);
    expect(rich.svc.state.events.length).toBe(eventsBefore);
  });

  it('草案 proposalId 优先于调用方 id；两者都没有时拒绝', () => {
    const rich = richVersion();
    const built = buildPromiseProposalCommand(
      rich.svc.state,
      {
        draft: { ...validDraft(rich.versionId), proposalId: 'proposal:from-draft' },
        proposalId: 'proposal:from-caller',
      },
      context(),
    );
    expect(built.proposalId).toBe('proposal:from-draft');

    const error = catchDomainError(() =>
      buildPromiseProposalCommand(
        rich.svc.state,
        { draft: validDraft(rich.versionId) },
        context(),
      ),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('缺少提案 id');
  });
});
