import { describe, expect, it } from 'vitest';
import {
  CHALLENGE_ATTEMPT_MAX_LENGTH,
  CHALLENGE_CONTEXT_SCHEMA_VERSION,
  CHALLENGE_DRAFT_INTENT_LIMIT,
  CHALLENGE_DRAFT_OPERATION_LIMIT,
  CHALLENGE_DRAFT_SCHEMA_VERSION,
  CHALLENGE_EVIDENCE_LIMIT,
  CHALLENGE_REASON_MAX_LENGTH,
  CHALLENGE_SCHEMA_VERSION,
  PROPOSAL_COMMAND_LIMIT,
  ProjectCalculator,
  ProjectService,
  assertChallengeDraftReferences,
  buildChallenge,
  buildChallengeContext,
  buildChallengeProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseChallengeDraft,
  projectProposals,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function systemContext() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'challenge-propose', type: 'agent' },
  });
}

/** 取出提案内嵌命令并按 plan 上下文应用，模拟人 plan approve + plan apply。 */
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

function draftOf(
  item: string,
  operations: unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: CHALLENGE_DRAFT_SCHEMA_VERSION,
    item,
    reason: '补充反证',
    operations,
    ...overrides,
  };
}

function operationOf(
  criterionId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: 'record_challenge',
    criterionId,
    method: 'counterexample',
    outcome: 'refuted',
    attempt: '复现失败路径',
    reason: '存在反例',
    ...overrides,
  };
}

function addCriterion(
  svc: ProjectService,
  itemId: string,
  description: string,
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria.at(-1)!.id;
}

function addEvidence(
  svc: ProjectService,
  itemId: string,
  criterionId: string,
  uri = 'artifact://evidence',
): string {
  const events = svc.dispatch({
    type: 'submit_evidence',
    nodeId: itemId,
    uri,
    criterionIds: [criterionId],
  });
  return events[0]!.payload['evidenceId'] as string;
}

describe('record_challenge 与 challenge/v1', () => {
  it('写入 / 读回：覆盖状态、最新结论、历史计数与固定排序', () => {
    const svc = makeService('反证项目');
    const itemId = addNode(svc, svc.state.project.rootId, '登录事项');
    const criterionA = addCriterion(svc, itemId, '登录失败有错误提示');
    const criterionB = addCriterion(svc, itemId, '登录成功跳转首页');
    const evidenceId = addEvidence(svc, itemId, criterionA, 'artifact://login-report');

    const events = svc.dispatch({
      type: 'record_challenge',
      itemId,
      criterionId: criterionA,
      method: 'counterexample',
      outcome: 'refuted',
      attempt: '  输入错误密码，页面无任何提示  ',
      reason: '  复现反例  ',
      evidenceIds: [evidenceId],
    });
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.type).toBe('challenge.recorded');
    expect(event.nodeId).toBe(itemId);
    expect(event.reason).toBe('复现反例');
    expect(event.payload).toEqual({
      itemId,
      criterionId: criterionA,
      method: 'counterexample',
      outcome: 'refuted',
      attempt: '输入错误密码，页面无任何提示',
      reason: '复现反例',
      evidenceIds: [evidenceId],
    });

    let projection = buildChallenge(svc.state, itemId);
    expect(projection.schemaVersion).toBe(CHALLENGE_SCHEMA_VERSION);
    expect(projection.itemId).toBe(itemId);
    expect(projection.revision).toBe(svc.revision);
    expect(projection.entries).toHaveLength(1);
    expect(projection.entries[0]).toMatchObject({
      challengeId: event.eventId,
      criterionId: criterionA,
      method: 'counterexample',
      outcome: 'refuted',
      attempt: '输入错误密码，页面无任何提示',
      reason: '复现反例',
      evidenceIds: [evidenceId],
    });
    expect(projection.criteria.map((entry) => entry.criterionId)).toEqual([
      criterionA,
      criterionB,
    ]);
    expect(projection.criteria[0]).toMatchObject({
      criterionId: criterionA,
      description: '登录失败有错误提示',
      status: 'refuted',
      counts: { refuted: 1, survived: 0, unknown: 0 },
    });
    expect(projection.criteria[0]!.latest?.challengeId).toBe(event.eventId);
    expect(projection.criteria[1]).toMatchObject({
      criterionId: criterionB,
      status: 'unrecorded',
      latest: null,
      counts: { refuted: 0, survived: 0, unknown: 0 },
    });
    expect(projection.counts).toEqual({
      total: 1,
      refuted: 1,
      survived: 0,
      unknown: 0,
      byMethod: { counterexample: 1, test: 0, inspection: 0, question: 0 },
      criteria: 2,
      unrecorded: 1,
    });

    // 同一条件再记录 survived：最新结论变为 survived，历史计数保留。
    svc.dispatch({
      type: 'record_challenge',
      itemId,
      criterionId: criterionA,
      method: 'test',
      outcome: 'survived',
      attempt: '补跑回归用例，本次未复现反例',
      reason: '回归结果与上次不同',
    });
    // 另一条条件记录 unknown：显示 unknown，不能当成通过。
    svc.dispatch({
      type: 'record_challenge',
      itemId,
      criterionId: criterionB,
      method: 'inspection',
      outcome: 'unknown',
      attempt: '只读了接口代码，未验证跳转',
      reason: '证据不足，结论未知',
    });

    projection = buildChallenge(svc.state, itemId);
    expect(projection.entries.map((entry) => entry.outcome)).toEqual([
      'refuted',
      'survived',
      'unknown',
    ]);
    expect(projection.criteria[0]).toMatchObject({
      criterionId: criterionA,
      status: 'survived',
      counts: { refuted: 1, survived: 1, unknown: 0 },
    });
    expect(projection.criteria[0]!.latest?.outcome).toBe('survived');
    expect(projection.criteria[0]!.history.map((entry) => entry.outcome)).toEqual([
      'refuted',
      'survived',
    ]);
    expect(projection.criteria[1]).toMatchObject({
      criterionId: criterionB,
      status: 'unknown',
      counts: { refuted: 0, survived: 0, unknown: 1 },
    });
    expect(projection.criteria[1]!.status).toBe('unknown');
    expect(projection.counts).toEqual({
      total: 3,
      refuted: 1,
      survived: 1,
      unknown: 1,
      byMethod: { counterexample: 1, test: 1, inspection: 1, question: 0 },
      criteria: 2,
      unrecorded: 0,
    });
  });

  it('条件不属于该事项时被拒，且不落事件、不推进 revision', () => {
    const svc = makeService('反证项目');
    const itemId = addNode(svc, svc.state.project.rootId, '事项甲');
    const otherId = addNode(svc, svc.state.project.rootId, '事项乙');
    const own = addCriterion(svc, itemId, '事项甲条件');
    const foreign = addCriterion(svc, otherId, '事项乙条件');
    expect(own).not.toBe(foreign);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    for (const criterionId of ['criterion_missing', foreign]) {
      const error = catchDomainError(() =>
        svc.dispatch({
          type: 'record_challenge',
          itemId,
          criterionId,
          method: 'test',
          outcome: 'refuted',
          attempt: '尝试复现',
          reason: '条件归属校验',
        }),
      );
      expect(error.code).toBe('NODE_NOT_FOUND');
      expect(error.message).toContain('验收条件');
    }

    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('非法枚举、空或超长 attempt / reason 被拒', () => {
    const svc = makeService('反证项目');
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId, '条件');
    const base: Command = {
      type: 'record_challenge',
      itemId,
      criterionId,
      method: 'test',
      outcome: 'survived',
      attempt: '尝试',
      reason: '原因',
    };
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const cases: Array<{ command: unknown; message: string }> = [
      { command: { ...base, method: 'vote' }, message: 'method' },
      { command: { ...base, outcome: 'passed' }, message: 'outcome' },
      { command: { ...base, outcome: 'met' }, message: 'outcome' },
      { command: { ...base, attempt: '   ' }, message: 'attempt' },
      {
        command: { ...base, attempt: 'x'.repeat(CHALLENGE_ATTEMPT_MAX_LENGTH + 1) },
        message: 'attempt',
      },
      { command: { ...base, reason: '   ' }, message: 'reason' },
      {
        command: { ...base, reason: 'x'.repeat(CHALLENGE_REASON_MAX_LENGTH + 1) },
        message: 'reason',
      },
    ];
    for (const testCase of cases) {
      const error = catchDomainError(() => svc.dispatch(testCase.command as Command));
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.message).toContain(testCase.message);
    }

    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('悬空或属于其它事项的证据被拒，且不会记录事件', () => {
    const svc = makeService('反证项目');
    const itemId = addNode(svc, svc.state.project.rootId, '事项甲');
    const otherId = addNode(svc, svc.state.project.rootId, '事项乙');
    const criterionId = addCriterion(svc, itemId, '事项甲条件');
    const otherCriterion = addCriterion(svc, otherId, '事项乙条件');
    const foreignEvidence = addEvidence(svc, otherId, otherCriterion);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    for (const evidenceId of ['evidence_missing', foreignEvidence]) {
      const error = catchDomainError(() =>
        svc.dispatch({
          type: 'record_challenge',
          itemId,
          criterionId,
          method: 'test',
          outcome: 'refuted',
          attempt: '尝试',
          reason: '证据校验',
          evidenceIds: [evidenceId],
        }),
      );
      expect(error.code).toBe('NODE_NOT_FOUND');
      expect(error.message).toContain('证据不属于该事项');
    }

    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(svc.state.events.some((event) => event.type === 'challenge.recorded')).toBe(false);
  });

  it('事项不存在或已删除时被拒', () => {
    const svc = makeService('反证项目');
    const itemId = addNode(svc, svc.state.project.rootId, '待删除事项');
    const criterionId = addCriterion(svc, itemId, '条件');

    const missing = catchDomainError(() =>
      svc.dispatch({
        type: 'record_challenge',
        itemId: 'item_missing',
        criterionId,
        method: 'question',
        outcome: 'unknown',
        attempt: '尝试',
        reason: '事项不存在',
      }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    svc.dispatch({ type: 'delete_node', nodeId: itemId, reason: '删除重来' });
    const revision = svc.revision;
    const deleted = catchDomainError(() =>
      svc.dispatch({
        type: 'record_challenge',
        itemId,
        criterionId,
        method: 'question',
        outcome: 'unknown',
        attempt: '尝试',
        reason: '已删除',
      }),
    );
    expect(deleted.code).toBe('NODE_NOT_FOUND');
    expect(svc.revision).toBe(revision);
  });

  it('只追加事件：事项状态、验收条件、证据与进度都不变', () => {
    const svc = makeService('反证项目');
    const itemId = addNode(svc, svc.state.project.rootId, '不变事项');
    const criterionA = addCriterion(svc, itemId, '条件一');
    const criterionB = addCriterion(svc, itemId, '条件二');
    const evidenceId = addEvidence(svc, itemId, criterionA, 'artifact://unchanged');
    svc.dispatch({ type: 'set_progress', nodeId: itemId, value: 0.4, reason: '已有进度' });
    svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'in_progress' });

    const beforeItem = JSON.parse(JSON.stringify(svc.state.items[itemId]!)) as unknown;
    const beforeProgress = new ProjectCalculator(svc.state).progress(itemId);
    const beforeAcceptance = new ProjectCalculator(svc.state).acceptance(itemId);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const events = svc.dispatch({
      type: 'record_challenge',
      itemId,
      criterionId: criterionB,
      method: 'inspection',
      outcome: 'refuted',
      attempt: '检查实现，缺少校验分支',
      reason: '记录反证',
      evidenceIds: [evidenceId],
    });
    expect(events.map((event) => event.type)).toEqual(['challenge.recorded']);
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events.length).toBe(eventCount + 1);

    const afterItem = svc.state.items[itemId]!;
    expect(afterItem).toEqual(beforeItem);
    expect(afterItem.status).toBe('in_progress');
    expect(afterItem.criteria).toEqual((beforeItem as typeof afterItem).criteria);
    expect(afterItem.evidence).toEqual((beforeItem as typeof afterItem).evidence);
    expect(afterItem.measuredProgress).toBe((beforeItem as typeof afterItem).measuredProgress);
    expect(new ProjectCalculator(svc.state).progress(itemId)).toEqual(beforeProgress);
    expect(new ProjectCalculator(svc.state).acceptance(itemId)).toEqual(beforeAcceptance);
  });
});

describe('challenge-context/v1 与 challenge-draft/v1', () => {
  it('上下文：按 id / 唯一名称解析，给出条件覆盖、最近挑战、固定 hints 与草案合同', () => {
    const svc = makeService('上下文项目');
    const itemId = addNode(svc, svc.state.project.rootId, '登录事项');
    const criterionA = addCriterion(svc, itemId, '登录失败有错误提示');
    const criterionB = addCriterion(svc, itemId, '登录成功跳转首页');
    const evidenceId = addEvidence(svc, itemId, criterionA, 'artifact://login-report');
    const events = svc.dispatch({
      type: 'record_challenge',
      itemId,
      criterionId: criterionA,
      method: 'counterexample',
      outcome: 'refuted',
      attempt: '错误密码无提示',
      reason: '复现反例',
      evidenceIds: [evidenceId],
    });
    const challengeId = events[0]!.eventId;
    // 挑战之后的改动：条件 A 的结论视为陈旧。
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'a'.repeat(40),
      summary: '挑战后改动',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
    });

    const context = buildChallengeContext(svc.state, itemId, { generatedAt: GENERATED_AT });
    expect(context).toMatchObject({
      schemaVersion: CHALLENGE_CONTEXT_SCHEMA_VERSION,
      generatedAt: GENERATED_AT,
      projectId: svc.state.project.id,
      revision: svc.revision,
      item: { id: itemId, name: '登录事项', type: 'task', status: 'not_started' },
    });
    expect(context.criteria.map((entry) => entry.criterionId)).toEqual([criterionA, criterionB]);
    expect(context.criteria[0]).toMatchObject({
      criterionId: criterionA,
      description: '登录失败有错误提示',
      status: 'refuted',
      counts: { refuted: 1, survived: 0, unknown: 0 },
      hints: ['challenge_refuted', 'challenge_stale'],
      heuristic: true,
    });
    expect(context.criteria[0]!.latest?.challengeId).toBe(challengeId);
    expect(context.criteria[1]).toMatchObject({
      criterionId: criterionB,
      status: 'unrecorded',
      latest: null,
      hints: ['no_challenge'],
    });
    expect(context.hints).toEqual([
      {
        criterionId: criterionA,
        code: 'challenge_refuted',
        heuristic: true,
        message: expect.any(String),
      },
      {
        criterionId: criterionA,
        code: 'challenge_stale',
        heuristic: true,
        message: expect.any(String),
      },
      {
        criterionId: criterionB,
        code: 'no_challenge',
        heuristic: true,
        message: expect.any(String),
      },
    ]);
    expect(context.recent.map((entry) => entry.challengeId)).toEqual([challengeId]);
    expect(context.draft).toMatchObject({
      schemaVersion: CHALLENGE_DRAFT_SCHEMA_VERSION,
      operations: ['record_challenge'],
      limits: {
        operations: CHALLENGE_DRAFT_OPERATION_LIMIT,
        evidence: CHALLENGE_EVIDENCE_LIMIT,
      },
    });
    expect(context.draft.approve).toContain('plan approve');
    expect(context.draft.apply).toContain('plan apply');
    expect(context.boundary).toMatchObject({ readOnly: true, writes: [] });

    // 唯一名称解析出同一事项；相同 revision / generatedAt 输出完全一致。
    expect(buildChallengeContext(svc.state, '登录事项', { generatedAt: GENERATED_AT })).toEqual(
      context,
    );

    // recent 只取最新 N 条，最新在前。
    svc.dispatch({
      type: 'record_challenge',
      itemId,
      criterionId: criterionB,
      method: 'test',
      outcome: 'survived',
      attempt: '回归通过',
      reason: '未复现反例',
    });
    const limited = buildChallengeContext(svc.state, itemId, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    expect(limited.recent).toHaveLength(1);
    expect(limited.recent[0]!.criterionId).toBe(criterionB);
    expect(limited.criteria[1]!.hints).toEqual([]);

    // 错误 Fail Fast：非法 limit、未知事项、重名、已删除。
    expect(
      catchDomainError(() =>
        buildChallengeContext(svc.state, itemId, { generatedAt: GENERATED_AT, limit: 0 }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        buildChallengeContext(svc.state, '不存在', { generatedAt: GENERATED_AT }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
    addNode(svc, svc.state.project.rootId, '登录事项');
    expect(
      catchDomainError(() =>
        buildChallengeContext(svc.state, '登录事项', { generatedAt: GENERATED_AT }),
      ).code,
    ).toBe('DUPLICATE');
    const deletable = addNode(svc, svc.state.project.rootId, '可删除事项');
    svc.dispatch({ type: 'delete_node', nodeId: deletable, reason: '删除重来' });
    expect(
      catchDomainError(() =>
        buildChallengeContext(svc.state, deletable, { generatedAt: GENERATED_AT }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
  });

  it('草案结构校验：未知字段、操作上限、枚举、长度与证据都 Fail Fast', () => {
    // 草案上限与 record_proposal 的提案命令上限保持一致。
    expect(CHALLENGE_DRAFT_OPERATION_LIMIT).toBe(PROPOSAL_COMMAND_LIMIT);
    const svc = makeService('草案项目');
    const itemId = addNode(svc, svc.state.project.rootId, '草案事项');
    const criterionId = addCriterion(svc, itemId, '草案条件');

    const valid = parseChallengeDraft(draftOf(itemId, [operationOf(criterionId)]));
    expect(valid).toMatchObject({
      schemaVersion: CHALLENGE_DRAFT_SCHEMA_VERSION,
      item: itemId,
      reason: '补充反证',
      operations: [{ type: 'record_challenge', criterionId }],
    });
    expect(valid.intent).toBeUndefined();
    expect(valid.proposalId).toBeUndefined();

    const cases: Array<{ label: string; draft: unknown; code: string; message: string }> = [
      { label: '不是对象', draft: null, code: 'INVALID_ARGUMENT', message: '草案' },
      {
        label: '协议版本',
        draft: draftOf(itemId, [operationOf(criterionId)], { schemaVersion: 'challenge-draft/v2' }),
        code: 'INVALID_ARGUMENT',
        message: 'schemaVersion',
      },
      {
        label: '未知字段',
        draft: draftOf(itemId, [operationOf(criterionId)], { surprise: true }),
        code: 'INVALID_ARGUMENT',
        message: '未知字段',
      },
      {
        label: '空事项',
        draft: draftOf('   ', [operationOf(criterionId)]),
        code: 'INVALID_ARGUMENT',
        message: 'item',
      },
      {
        label: '空操作',
        draft: draftOf(itemId, []),
        code: 'INVALID_ARGUMENT',
        message: 'operations',
      },
      {
        label: '超过操作上限',
        draft: draftOf(
          itemId,
          Array.from({ length: CHALLENGE_DRAFT_OPERATION_LIMIT + 1 }, () =>
            operationOf(criterionId),
          ),
        ),
        code: 'INVALID_ARGUMENT',
        message: 'operations',
      },
      {
        label: '操作类型',
        draft: draftOf(itemId, [operationOf(criterionId, { type: 'record_review' })]),
        code: 'INVALID_ARGUMENT',
        message: 'type',
      },
      {
        label: '方法枚举',
        draft: draftOf(itemId, [operationOf(criterionId, { method: 'vote' })]),
        code: 'INVALID_ARGUMENT',
        message: 'method',
      },
      {
        label: '结论枚举',
        draft: draftOf(itemId, [operationOf(criterionId, { outcome: 'passed' })]),
        code: 'INVALID_ARGUMENT',
        message: 'outcome',
      },
      {
        label: '空 attempt',
        draft: draftOf(itemId, [operationOf(criterionId, { attempt: '   ' })]),
        code: 'INVALID_ARGUMENT',
        message: 'attempt',
      },
      {
        label: '超长 attempt',
        draft: draftOf(itemId, [
          operationOf(criterionId, { attempt: 'x'.repeat(CHALLENGE_ATTEMPT_MAX_LENGTH + 1) }),
        ]),
        code: 'INVALID_ARGUMENT',
        message: 'attempt',
      },
      {
        label: '超长 reason',
        draft: draftOf(itemId, [
          operationOf(criterionId, { reason: 'x'.repeat(CHALLENGE_REASON_MAX_LENGTH + 1) }),
        ]),
        code: 'INVALID_ARGUMENT',
        message: 'reason',
      },
      {
        label: '证据上限',
        draft: draftOf(itemId, [
          operationOf(criterionId, {
            evidenceIds: Array.from({ length: CHALLENGE_EVIDENCE_LIMIT + 1 }, (_, index) =>
              `e${index}`,
            ),
          }),
        ]),
        code: 'INVALID_ARGUMENT',
        message: 'evidenceIds',
      },
      {
        label: '证据重复',
        draft: draftOf(itemId, [operationOf(criterionId, { evidenceIds: ['e1', 'e1'] })]),
        code: 'DUPLICATE',
        message: 'evidenceIds',
      },
      {
        label: '证据类型',
        draft: draftOf(itemId, [operationOf(criterionId, { evidenceIds: [1] })]),
        code: 'INVALID_ARGUMENT',
        message: 'evidenceIds',
      },
      {
        label: '基线为负',
        draft: draftOf(itemId, [operationOf(criterionId)], { baselineRevision: -1 }),
        code: 'INVALID_ARGUMENT',
        message: 'baselineRevision',
      },
      {
        label: '基线非整数',
        draft: draftOf(itemId, [operationOf(criterionId)], { baselineRevision: 1.5 }),
        code: 'INVALID_ARGUMENT',
        message: 'baselineRevision',
      },
      {
        label: '空提案 id',
        draft: draftOf(itemId, [operationOf(criterionId)], { proposalId: '   ' }),
        code: 'INVALID_ARGUMENT',
        message: 'proposalId',
      },
      {
        label: '超长 intent',
        draft: draftOf(itemId, [operationOf(criterionId)], {
          intent: 'x'.repeat(CHALLENGE_DRAFT_INTENT_LIMIT + 1),
        }),
        code: 'INVALID_ARGUMENT',
        message: 'intent',
      },
    ];
    for (const testCase of cases) {
      const error = catchDomainError(() => parseChallengeDraft(testCase.draft));
      expect(error.code, testCase.label).toBe(testCase.code);
      expect(error.message, testCase.label).toContain(testCase.message);
    }
  });

  it('草案引用：条件与证据都必须属于目标事项', () => {
    const svc = makeService('引用项目');
    const itemId = addNode(svc, svc.state.project.rootId, '本事项');
    const otherId = addNode(svc, svc.state.project.rootId, '外事项');
    const criterionId = addCriterion(svc, itemId, '本事项条件');
    const foreignCriterion = addCriterion(svc, otherId, '外事项条件');
    const foreignEvidence = addEvidence(svc, otherId, foreignCriterion);

    expect(() =>
      assertChallengeDraftReferences(
        svc.state,
        itemId,
        parseChallengeDraft(draftOf(itemId, [operationOf(criterionId)])),
      ),
    ).not.toThrow();

    const badCriterion = catchDomainError(() =>
      assertChallengeDraftReferences(
        svc.state,
        itemId,
        parseChallengeDraft(draftOf(itemId, [operationOf(foreignCriterion)])),
      ),
    );
    expect(badCriterion.code).toBe('NODE_NOT_FOUND');
    expect(badCriterion.message).toContain('验收条件');

    const badEvidence = catchDomainError(() =>
      assertChallengeDraftReferences(
        svc.state,
        itemId,
        parseChallengeDraft(
          draftOf(itemId, [operationOf(criterionId, { evidenceIds: [foreignEvidence] })]),
        ),
      ),
    );
    expect(badEvidence.code).toBe('NODE_NOT_FOUND');
    expect(badEvidence.message).toContain('证据');
  });

  it('基线过期 → VERSION_CONFLICT；草案 id 覆盖调用方 id，默认基线取当前 revision', () => {
    const svc = makeService('提案项目');
    const itemId = addNode(svc, svc.state.project.rootId, '提案事项');
    const criterionId = addCriterion(svc, itemId, '提案条件');

    const stale = catchDomainError(() =>
      buildChallengeProposalCommand(
        svc.state,
        {
          draft: draftOf(itemId, [operationOf(criterionId)], {
            baselineRevision: svc.revision - 1,
          }),
          proposalId: 'proposal:x',
        },
        systemContext(),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');

    const built = buildChallengeProposalCommand(
      svc.state,
      {
        draft: draftOf(itemId, [operationOf(criterionId)], {
          proposalId: 'proposal:from-draft',
          planId: 'plan:from-draft',
          intent: '把反证变成提案',
        }),
        proposalId: 'proposal:ignored',
      },
      systemContext(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案可落库');
    expect(built.proposalId).toBe('proposal:from-draft');
    expect(built.planId).toBe('plan:from-draft');
    expect(built.baselineRevision).toBe(svc.revision);
    expect(built.command).toMatchObject({
      type: 'record_proposal',
      proposalId: 'proposal:from-draft',
      planId: 'plan:from-draft',
      baselineRevision: svc.revision,
      intent: '把反证变成提案',
    });
  });

  it('Demo：2 条挑战成案 → 提案可见 → 批准并应用后才追加 2 条 challenge.recorded', () => {
    const svc = makeService('Demo 项目');
    const itemId = addNode(svc, svc.state.project.rootId, 'Demo 事项');
    const criterionA = addCriterion(svc, itemId, '条件 A');
    const criterionB = addCriterion(svc, itemId, '条件 B');
    const baseline = svc.revision;

    const built = buildChallengeProposalCommand(
      svc.state,
      {
        draft: draftOf(
          itemId,
          [
            operationOf(criterionA, { attempt: '反例 A', reason: 'A 不成立' }),
            operationOf(criterionB, {
              method: 'test',
              outcome: 'survived',
              attempt: '回归 B',
              reason: 'B 通过',
            }),
          ],
          { baselineRevision: baseline },
        ),
        proposalId: 'proposal:challenge-demo',
      },
      systemContext(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望草案可落库');
    expect(built.commands.map((command) => command.type)).toEqual([
      'record_challenge',
      'record_challenge',
    ]);
    expect(built.command.commands).toHaveLength(2);
    // 反证只追加事件，不改事项字段：派生 diff 为空。
    expect(built.diff).toMatchObject({ added: 0, updated: 0, removed: 0 });
    expect(projectProposals(svc.state)).toEqual([]);

    // 成案：只写一条 record_proposal，内嵌 2 条 record_challenge，尚未执行。
    svc.dispatch(built.command);
    const proposals = projectProposals(svc.state);
    expect(proposals).toMatchObject([
      {
        proposalId: 'proposal:challenge-demo',
        planId: 'proposal:challenge-demo',
        status: 'proposed',
      },
    ]);
    expect(proposals[0]!.commands.map((command) => command.type)).toEqual([
      'record_challenge',
      'record_challenge',
    ]);
    expect(svc.state.events.filter((event) => event.type === 'challenge.recorded')).toHaveLength(0);

    // 批准不等于应用。
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:challenge-demo',
      decision: 'approve',
    });
    expect(projectProposals(svc.state)[0]).toMatchObject({ status: 'approved' });
    expect(svc.state.events.filter((event) => event.type === 'challenge.recorded')).toHaveLength(0);

    // 应用后才追加 2 条 challenge.recorded，并反映到 challenge/v1。
    const applied = applyProposal(svc, 'proposal:challenge-demo');
    expect(
      applied.state.events.filter((event) => event.type === 'challenge.recorded'),
    ).toHaveLength(2);
    expect(buildChallenge(applied.state, itemId).criteria.map((entry) => entry.status)).toEqual([
      'refuted',
      'survived',
    ]);
  });
});
