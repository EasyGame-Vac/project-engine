import { describe, expect, it } from 'vitest';
import {
  PROPOSAL_COMMAND_LIMIT,
  ProjectCalculator,
  ProjectService,
  VERIFICATION_ATTEMPT_MAX_LENGTH,
  VERIFICATION_CONTEXT_SCHEMA_VERSION,
  VERIFICATION_DRAFT_INTENT_LIMIT,
  VERIFICATION_DRAFT_OPERATION_LIMIT,
  VERIFICATION_DRAFT_SCHEMA_VERSION,
  VERIFICATION_EVIDENCE_LIMIT,
  VERIFICATION_HISTORY_LIMIT,
  VERIFICATION_METHODS,
  VERIFICATION_OUTCOMES,
  VERIFICATION_REASON_MAX_LENGTH,
  VERIFICATION_SCHEMA_VERSION,
  assertVerificationDraft,
  buildRecordProposalCommand,
  buildVerification,
  buildVerificationContext,
  buildVerificationDraft,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseVerificationDraft,
  projectProposals,
  simulatePlan,
  verificationClaimBaseline,
  verificationDraftCommands,
  verificationRecordOfEvent,
  type Command,
  type DomainEvent,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

function addCriterion(
  svc: ReturnType<typeof makeService>,
  itemId: string,
  description: string,
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required });
  return svc.state.items[itemId]!.criteria.at(-1)!.id;
}

function addEvidence(
  svc: ReturnType<typeof makeService>,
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

describe('record_verification 与 verification/v1', () => {
  it('写入 / 读回：主张基线、自证与独立、未覆盖条件、unknown 不算通过', () => {
    const svc = makeService('验证项目');
    const itemId = addNode(svc, svc.state.project.rootId, '登录事项');
    const criterionA = addCriterion(svc, itemId, '登录失败有错误提示');
    const criterionB = addCriterion(svc, itemId, '登录成功跳转首页');
    const criterionC = addCriterion(svc, itemId, '登录审计留痕');
    submitForReview(svc, itemId);

    const evidenceEvent = svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'artifact://login-report',
      criterionIds: [criterionA],
    })[0]!;
    const evidenceId = evidenceEvent.payload['evidenceId'] as string;
    const claimRevision = evidenceEvent.projectRevision;
    const itemVersion = svc.state.items[itemId]!.version;

    const events = svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId: criterionA,
      method: 'test',
      outcome: 'survived',
      attempt: '  回归通过  ',
      reason: '  证据支持  ',
      evidenceIds: [evidenceId],
    });
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.type).toBe('verification.recorded');
    expect(event.nodeId).toBe(itemId);
    expect(event.reason).toBe('证据支持');
    expect(event.payload).toMatchObject({
      itemId,
      criterionId: criterionA,
      method: 'test',
      outcome: 'survived',
      attempt: '回归通过',
      reason: '证据支持',
      evidenceIds: [evidenceId],
      claimRevision,
      itemVersion,
      basisEventId: evidenceEvent.eventId,
      basisActorId: 'tester',
      independence: 'self',
    });
    expect(verificationRecordOfEvent(event)).toMatchObject({
      verificationId: event.eventId,
      criterionId: criterionA,
      claimRevision,
      independence: 'self',
    });

    let projection = buildVerification(svc.state, itemId);
    expect(projection.schemaVersion).toBe(VERIFICATION_SCHEMA_VERSION);
    expect(projection.itemId).toBe(itemId);
    expect(projection.revision).toBe(svc.revision);
    expect(projection.itemStatus).toBe('review');
    expect(projection.criteria.map((entry) => entry.criterionId)).toEqual([
      criterionA,
      criterionB,
      criterionC,
    ]);
    const ledgerA = projection.criteria[0]!;
    expect(ledgerA).toMatchObject({
      criterionId: criterionA,
      description: '登录失败有错误提示',
      required: true,
      status: 'self_survived',
      hints: ['self_attempt'],
      counts: { refuted: 0, survived: 1, unknown: 0 },
      refutedUnresolved: false,
      heuristic: true,
    });
    expect(ledgerA.baseline.revision).toBe(claimRevision);
    expect(ledgerA.baseline.evidence?.eventId).toBe(evidenceEvent.eventId);
    expect(ledgerA.latest).toMatchObject({
      actorId: 'tester',
      method: 'test',
      outcome: 'survived',
      basisRevision: claimRevision,
      independence: 'self',
      stale: false,
    });

    // B 由另一个 actor 记录 survived：独立性来自最近完成性事件（tester 的证据）→ independent。
    svc.withActor({ id: 'agent', type: 'agent' });
    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId: criterionB,
      method: 'inspection',
      outcome: 'survived',
      attempt: '代理检查跳转代码',
      reason: '独立复核',
    });
    // C 记录 unknown：明确不算通过。
    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId: criterionC,
      method: 'question',
      outcome: 'unknown',
      attempt: '证据不足，无法判断',
      reason: '结论未知',
    });

    projection = buildVerification(svc.state, itemId);
    expect(projection.criteria[1]).toMatchObject({
      criterionId: criterionB,
      status: 'independently_survived',
      hints: [],
      counts: { refuted: 0, survived: 1, unknown: 0 },
    });
    expect(projection.criteria[1]!.latest).toMatchObject({
      actorId: 'agent',
      independence: 'independent',
      stale: false,
    });
    expect(projection.criteria[2]).toMatchObject({
      criterionId: criterionC,
      status: 'unknown_outcome',
      hints: ['unknown_outcome'],
      counts: { refuted: 0, survived: 0, unknown: 1 },
    });
    expect(projection.criteria[2]!.status).not.toBe('independently_survived');
    expect(projection.counts).toMatchObject({
      total: 3,
      refuted: 0,
      survived: 2,
      unknown: 1,
      byMethod: { counterexample: 0, test: 1, inspection: 1, question: 1 },
      criteria: 3,
      unattempted: 0,
      selfSurvived: 1,
      independentlySurvived: 1,
      survivedUnknownActor: 0,
      refutedUnresolved: 0,
      stale: 0,
      truncated: 0,
    });
    expect(projection.unresolved).toEqual([]);
    expect(VERIFICATION_METHODS).toEqual(['counterexample', 'test', 'inspection', 'question']);
    expect(VERIFICATION_OUTCOMES).toEqual(['refuted', 'survived', 'unknown']);
  });

  it('主张基线取最新证据 / 检查 / 改动 / 审查；尝试早于最新主张即 stale', () => {
    const svc = makeService('基线项目');
    const itemId = addNode(svc, svc.state.project.rootId, '基线事项');
    const criterionId = addCriterion(svc, itemId, '基线条件');
    submitForReview(svc, itemId);

    const evidence = svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'artifact://baseline',
      criterionIds: [criterionId],
    })[0]!;
    const check = svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    })[0]!;
    const change = svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'a'.repeat(40),
      summary: '实现基线',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
    })[0]!;
    const review = svc.dispatch({
      type: 'record_review',
      itemId,
      verdict: 'approve',
      reason: '基线审查',
    })[0]!;

    const baseline = verificationClaimBaseline(svc.state, itemId, criterionId);
    expect(baseline.evidence?.eventId).toBe(evidence.eventId);
    expect(baseline.check?.eventId).toBe(check.eventId);
    expect(baseline.change?.eventId).toBe(change.eventId);
    expect(baseline.review?.eventId).toBe(review.eventId);
    expect(baseline.revision).toBe(review.projectRevision);
    expect(baseline.eventId).toBe(review.eventId);

    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId,
      method: 'test',
      outcome: 'survived',
      attempt: '基线时尝试',
      reason: '基线时结论',
    });
    let ledger = buildVerification(svc.state, itemId).criteria[0]!;
    expect(ledger.latest).toMatchObject({
      basisRevision: review.projectRevision,
      stale: false,
    });

    // 新证据晚于尝试：尝试绑定的是旧主张，标 stale。
    const laterEvidence = svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'artifact://later',
      criterionIds: [criterionId],
    })[0]!;
    ledger = buildVerification(svc.state, itemId).criteria[0]!;
    expect(ledger.baseline.revision).toBe(laterEvidence.projectRevision);
    expect(ledger.latest).toMatchObject({
      basisRevision: review.projectRevision,
      stale: true,
    });
    expect(ledger.hints).toContain('stale_attempt');
    expect(ledger.status).toBe('self_survived');

    // 重新记录即重新绑定当前基线。
    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId,
      method: 'test',
      outcome: 'survived',
      attempt: '新基线上再尝试',
      reason: '重新绑定',
    });
    ledger = buildVerification(svc.state, itemId).criteria[0]!;
    expect(ledger.latest).toMatchObject({
      basisRevision: laterEvidence.projectRevision,
      stale: false,
    });
  });

  it('refuted 未解决单列：unknown 不清除，survived 才解决', () => {
    const svc = makeService('反证台账项目');
    const itemId = addNode(svc, svc.state.project.rootId, '台账事项');
    const criterionId = addCriterion(svc, itemId, '台账条件');
    submitForReview(svc, itemId);

    const refuted = svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId,
      method: 'counterexample',
      outcome: 'refuted',
      attempt: '复现反例',
      reason: '条件不成立',
    })[0]!;
    let projection = buildVerification(svc.state, itemId);
    expect(projection.criteria[0]).toMatchObject({
      status: 'refuted',
      refutedUnresolved: true,
      hints: ['refuted_outcome', 'refuted_unresolved'],
    });
    expect(projection.unresolved).toEqual([
      {
        criterionId,
        verificationId: refuted.eventId,
        projectRevision: refuted.projectRevision,
        recordedAt: refuted.occurredAt,
        attempt: '复现反例',
      },
    ]);

    // unknown 不改变未解决状态。
    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId,
      method: 'question',
      outcome: 'unknown',
      attempt: '补充信息仍不足',
      reason: '未知',
    });
    projection = buildVerification(svc.state, itemId);
    expect(projection.criteria[0]).toMatchObject({
      status: 'unknown_outcome',
      refutedUnresolved: true,
      hints: ['unknown_outcome', 'refuted_unresolved'],
    });
    expect(projection.unresolved).toHaveLength(1);

    // survived 才清除未解决。
    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId,
      method: 'test',
      outcome: 'survived',
      attempt: '补跑回归',
      reason: '反例已修复',
    });
    projection = buildVerification(svc.state, itemId);
    expect(projection.criteria[0]).toMatchObject({
      status: 'self_survived',
      refutedUnresolved: false,
      counts: { refuted: 1, survived: 1, unknown: 1 },
    });
    expect(projection.unresolved).toEqual([]);
    expect(projection.counts.refutedUnresolved).toBe(0);
  });

  it('命令校验：非 review / 未知条件 / 重复证据 / 超长文本 / 非法枚举都 Fail Fast', () => {
    const svc = makeService('校验项目');
    const itemId = addNode(svc, svc.state.project.rootId, '校验事项');
    const criterionId = addCriterion(svc, itemId, '校验条件');
    const base: Command = {
      type: 'record_verification',
      itemId,
      criterionId,
      method: 'test',
      outcome: 'survived',
      attempt: '尝试',
      reason: '原因',
    };

    const notReview = catchDomainError(() => svc.dispatch(base));
    expect(notReview.code).toBe('INVALID_ARGUMENT');
    expect(notReview.message).toContain('review');
    expect(svc.state.events.some((event) => event.type === 'verification.recorded')).toBe(false);

    submitForReview(svc, itemId);
    const evidenceId = addEvidence(svc, itemId, criterionId);
    const otherId = addNode(svc, svc.state.project.rootId, '其它事项');
    const otherCriterion = addCriterion(svc, otherId, '其它条件');
    const foreignEvidence = addEvidence(svc, otherId, otherCriterion);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const cases: Array<{ command: unknown; code: string; message: string }> = [
      {
        command: { ...base, criterionId: 'criterion_missing' },
        code: 'NODE_NOT_FOUND',
        message: '验收条件',
      },
      { command: { ...base, method: 'vote' }, code: 'INVALID_ARGUMENT', message: 'method' },
      { command: { ...base, outcome: 'passed' }, code: 'INVALID_ARGUMENT', message: 'outcome' },
      { command: { ...base, attempt: '   ' }, code: 'INVALID_ARGUMENT', message: 'attempt' },
      {
        command: { ...base, attempt: 'x'.repeat(VERIFICATION_ATTEMPT_MAX_LENGTH + 1) },
        code: 'INVALID_ARGUMENT',
        message: 'attempt',
      },
      { command: { ...base, reason: '   ' }, code: 'INVALID_ARGUMENT', message: 'reason' },
      {
        command: { ...base, reason: 'x'.repeat(VERIFICATION_REASON_MAX_LENGTH + 1) },
        code: 'INVALID_ARGUMENT',
        message: 'reason',
      },
      {
        command: { ...base, evidenceIds: [evidenceId, ` ${evidenceId} `] },
        code: 'DUPLICATE',
        message: '重复',
      },
      {
        command: { ...base, evidenceIds: [foreignEvidence] },
        code: 'NODE_NOT_FOUND',
        message: '证据不属于该事项',
      },
      {
        command: { ...base, evidenceIds: ['   '] },
        code: 'INVALID_ARGUMENT',
        message: '空 id',
      },
      {
        command: {
          ...base,
          evidenceIds: Array.from({ length: 21 }, (_, index) => `evidence_${index}`),
        },
        code: 'INVALID_ARGUMENT',
        message: '20',
      },
    ];
    for (const testCase of cases) {
      const error = catchDomainError(() => svc.dispatch(testCase.command as Command));
      expect(error.code).toBe(testCase.code);
      expect(error.message).toContain(testCase.message);
    }

    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(svc.state.events.some((event) => event.type === 'verification.recorded')).toBe(false);

    // 已删除事项同样拒绝。
    const deletable = addNode(svc, svc.state.project.rootId, '可删除事项');
    const deletableCriterion = addCriterion(svc, deletable, '可删除条件');
    svc.dispatch({ type: 'delete_node', nodeId: deletable, reason: '删除重来' });
    const deletedRevision = svc.revision;
    const deleted = catchDomainError(() =>
      svc.dispatch({ ...base, itemId: deletable, criterionId: deletableCriterion }),
    );
    expect(deleted.code).toBe('NODE_NOT_FOUND');
    expect(svc.revision).toBe(deletedRevision);
  });

  it('只追加事件：事项状态、验收条件、证据与进度都不变', () => {
    const svc = makeService('不变项目');
    const itemId = addNode(svc, svc.state.project.rootId, '不变事项');
    const criterionA = addCriterion(svc, itemId, '条件一');
    const criterionB = addCriterion(svc, itemId, '条件二');
    const evidenceId = addEvidence(svc, itemId, criterionA, 'artifact://unchanged');
    svc.dispatch({ type: 'set_progress', nodeId: itemId, value: 0.4, reason: '已有进度' });
    submitForReview(svc, itemId);

    const beforeItem = JSON.parse(JSON.stringify(svc.state.items[itemId]!)) as unknown;
    const beforeProgress = new ProjectCalculator(svc.state).progress(itemId);
    const beforeAcceptance = new ProjectCalculator(svc.state).acceptance(itemId);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const events = svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId: criterionB,
      method: 'inspection',
      outcome: 'refuted',
      attempt: '检查实现，缺少校验分支',
      reason: '记录验证',
      evidenceIds: [evidenceId],
    });
    expect(events.map((event) => event.type)).toEqual(['verification.recorded']);
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events.length).toBe(eventCount + 1);

    const afterItem = svc.state.items[itemId]!;
    expect(afterItem).toEqual(beforeItem);
    expect(afterItem.status).toBe('review');
    expect(afterItem.criteria).toEqual((beforeItem as typeof afterItem).criteria);
    expect(afterItem.evidence).toEqual((beforeItem as typeof afterItem).evidence);
    expect(afterItem.measuredProgress).toBe((beforeItem as typeof afterItem).measuredProgress);
    expect(new ProjectCalculator(svc.state).progress(itemId)).toEqual(beforeProgress);
    expect(new ProjectCalculator(svc.state).acceptance(itemId)).toEqual(beforeAcceptance);
  });

  it('读投影不写 state：同一 revision 连续调用输出一致', () => {
    const svc = makeService('只读项目');
    const itemId = addNode(svc, svc.state.project.rootId, '只读事项');
    const criterionId = addCriterion(svc, itemId, '只读条件');
    submitForReview(svc, itemId);
    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId,
      method: 'test',
      outcome: 'survived',
      attempt: '只读尝试',
      reason: '只读原因',
    });

    const before = JSON.parse(JSON.stringify(svc.state)) as typeof svc.state;
    const first = buildVerification(svc.state, itemId);
    const second = buildVerification(svc.state, itemId);
    expect(first).toEqual(second);
    expect(svc.state).toEqual(before);
    expect(svc.revision).toBe(before.project.revision);

    expect(catchDomainError(() => buildVerification(svc.state, 'item_missing')).code).toBe(
      'NODE_NOT_FOUND',
    );
    const deletable = addNode(svc, svc.state.project.rootId, '可删除事项');
    svc.dispatch({ type: 'delete_node', nodeId: deletable, reason: '删除重来' });
    expect(catchDomainError(() => buildVerification(svc.state, deletable)).code).toBe(
      'NODE_NOT_FOUND',
    );
  });

  it('计数与截断：只保留最近 N 次尝试，计数覆盖全部历史', () => {
    const svc = makeService('截断项目');
    const itemId = addNode(svc, svc.state.project.rootId, '截断事项');
    const criterionId = addCriterion(svc, itemId, '截断条件');
    submitForReview(svc, itemId);

    const total = VERIFICATION_HISTORY_LIMIT + 2;
    for (let index = 0; index < total; index += 1) {
      svc.dispatch({
        type: 'record_verification',
        itemId,
        criterionId,
        method: 'test',
        outcome: 'survived',
        attempt: `尝试 ${index}`,
        reason: `原因 ${index}`,
      });
    }

    const projection = buildVerification(svc.state, itemId);
    const ledger = projection.criteria[0]!;
    expect(ledger.truncation).toEqual({
      total,
      kept: VERIFICATION_HISTORY_LIMIT,
      limit: VERIFICATION_HISTORY_LIMIT,
      truncated: true,
    });
    expect(ledger.attempts).toHaveLength(VERIFICATION_HISTORY_LIMIT);
    expect(ledger.attempts[0]!.attempt).toBe(`尝试 ${total - VERIFICATION_HISTORY_LIMIT}`);
    expect(ledger.attempts.at(-1)!.attempt).toBe(`尝试 ${total - 1}`);
    expect(ledger.counts.survived).toBe(total);
    expect(projection.counts.total).toBe(total);
    expect(projection.counts.truncated).toBe(1);
    expect(projection.truncated).toBe(true);
  });

  it('旧 / 坏 payload 容错：坏记录跳过，缺失快照读回 null / unknown', () => {
    const svc = makeService('容错项目');
    const itemId = addNode(svc, svc.state.project.rootId, '容错事项');
    const criterionId = addCriterion(svc, itemId, '容错条件');
    const base = svc.state.events[0]!;
    const legacy: DomainEvent = {
      ...base,
      eventId: 'event-legacy-verification',
      nodeId: itemId,
      type: 'verification.recorded',
      projectRevision: svc.revision + 1,
      payload: {
        itemId,
        criterionId,
        method: 'test',
        outcome: 'survived',
        attempt: '旧尝试',
        reason: '旧原因',
      },
    };
    const broken: DomainEvent = {
      ...legacy,
      eventId: 'event-broken-verification',
      projectRevision: svc.revision + 2,
      payload: { itemId, criterionId, method: 'vote', outcome: 'survived' },
    };
    const state = {
      ...svc.state,
      project: { ...svc.state.project, revision: svc.revision + 2 },
      events: [...svc.state.events, legacy, broken],
    };

    const projection = buildVerification(state, itemId);
    expect(projection.counts.total).toBe(1);
    expect(projection.criteria[0]!.attempts).toHaveLength(1);
    expect(projection.criteria[0]!.attempts[0]).toMatchObject({
      verificationId: legacy.eventId,
      basisRevision: null,
      independence: 'unknown',
      basisEventId: null,
      basisActorId: null,
      itemVersion: null,
      stale: false,
    });
    expect(verificationRecordOfEvent(broken)).toBeNull();
    expect(
      verificationRecordOfEvent({ ...legacy, type: 'review.recorded' }),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// verification-context/v1 与 verification-draft/v1
// ---------------------------------------------------------------------------

const CONTEXT_GENERATED_AT = '2026-12-01T00:00:00.000Z';

function verificationSystemContext() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'verify-propose', type: 'agent' },
  });
}

function draftOf(
  item: string,
  operations: unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: VERIFICATION_DRAFT_SCHEMA_VERSION,
    item,
    reason: '补充验证',
    operations,
    ...overrides,
  };
}

function operationOf(
  criterionId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: 'record_verification',
    criterionId,
    method: 'test',
    outcome: 'survived',
    attempt: '回归通过',
    reason: '证据支持',
    ...overrides,
  };
}

/** 与 CLI verify propose 同序：解析 → 引用 / 基线校验 → 逐条预演。 */
function previewVerificationDraft(
  svc: ReturnType<typeof makeService>,
  draft: unknown,
) {
  const parsed = parseVerificationDraft(draft);
  const itemId = assertVerificationDraft(svc.state, parsed);
  const commands = verificationDraftCommands(itemId, parsed);
  const simulations = commands.map((command) =>
    simulatePlan(svc.state, [command], verificationSystemContext()),
  );
  return { parsed, itemId, commands, simulations };
}

/** 与 CLI verify propose 同序，并在预演全部通过后构造唯一的 record_proposal。 */
function buildVerificationProposal(
  svc: ReturnType<typeof makeService>,
  draft: unknown,
  proposalId = 'proposal:verify-demo',
) {
  const preview = previewVerificationDraft(svc, draft);
  for (const simulation of preview.simulations) {
    if (!simulation.ok) throw new Error(simulation.failure!.message);
  }
  const built = buildRecordProposalCommand(
    svc.state,
    {
      proposalId,
      reason: preview.parsed.reason,
      ...(preview.parsed.intent === undefined ? {} : { intent: preview.parsed.intent }),
      commands: preview.commands,
      expectedRevision: preview.parsed.baseRevision ?? svc.revision,
    },
    verificationSystemContext(),
  );
  if (!built.ok) {
    throw new Error(`blocking：${built.findings.map((finding) => finding.code).join('、')}`);
  }
  return { ...preview, built };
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

describe('verification-context/v1 与 verification-draft/v1', () => {
  it('上下文：按 id / 唯一名称解析，给出主张基线、条件尝试、事实 ref、上限与草案合同', () => {
    const svc = makeService('验证上下文项目');
    const itemId = addNode(svc, svc.state.project.rootId, '登录事项');
    const criterionA = addCriterion(svc, itemId, '登录失败有错误提示');
    const criterionB = addCriterion(svc, itemId, '登录成功跳转首页');
    const evidenceId = addEvidence(svc, itemId, criterionA, 'artifact://login-report');
    submitForReview(svc, itemId);
    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId: criterionA,
      method: 'test',
      outcome: 'survived',
      attempt: '回归通过',
      reason: '证据支持',
      evidenceIds: [evidenceId],
    });
    // 验证之后的改动：尝试绑定的是旧主张，应标陈旧。
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'a'.repeat(40),
      summary: '验证后改动',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
    });

    const context = buildVerificationContext(svc.state, itemId, {
      generatedAt: CONTEXT_GENERATED_AT,
    });
    expect(context).toMatchObject({
      schemaVersion: VERIFICATION_CONTEXT_SCHEMA_VERSION,
      generatedAt: CONTEXT_GENERATED_AT,
      projectId: svc.state.project.id,
      revision: svc.revision,
      item: {
        id: itemId,
        name: '登录事项',
        type: 'task',
        status: 'review',
        version: svc.state.items[itemId]!.version,
      },
    });
    expect(context.criteria.map((entry) => entry.criterionId)).toEqual([
      criterionA,
      criterionB,
    ]);
    expect(context.criteria[0]).toMatchObject({
      criterionId: criterionA,
      description: '登录失败有错误提示',
      status: 'self_survived',
      counts: { refuted: 0, survived: 1, unknown: 0 },
      hints: ['self_attempt', 'stale_attempt'],
      heuristic: true,
    });
    expect(context.criteria[0]!.attempts).toHaveLength(1);
    expect(context.criteria[0]!.latest?.stale).toBe(true);
    expect(context.criteria[1]).toMatchObject({
      criterionId: criterionB,
      status: 'unattempted',
      latest: null,
      hints: ['no_attempt'],
    });
    expect(context.baseline.claimRevision).toBe(svc.revision);
    expect(context.baseline.claims.map((claim) => claim.kind)).toEqual(
      expect.arrayContaining(['evidence', 'change']),
    );
    expect(context.facts).toEqual([
      expect.objectContaining({
        ref: evidenceId,
        kind: 'evidence',
        criterionIds: [criterionA],
        uri: 'artifact://login-report',
      }),
    ]);
    expect(context.limits).toMatchObject({
      recent: 10,
      history: VERIFICATION_HISTORY_LIMIT,
      operations: VERIFICATION_DRAFT_OPERATION_LIMIT,
      evidence: VERIFICATION_EVIDENCE_LIMIT,
    });
    expect(context.draftContract).toMatchObject({
      schemaVersion: VERIFICATION_DRAFT_SCHEMA_VERSION,
      operations: ['record_verification'],
      limits: {
        operations: VERIFICATION_DRAFT_OPERATION_LIMIT,
        evidence: VERIFICATION_EVIDENCE_LIMIT,
      },
    });
    expect(context.draftContract.approve).toContain('plan approve');
    expect(context.draftContract.apply).toContain('plan apply');
    expect(context.boundary).toMatchObject({ readOnly: true, writes: [] });
    expect(context.hints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ criterionId: criterionA, code: 'stale_attempt' }),
        expect.objectContaining({ criterionId: criterionB, code: 'no_attempt' }),
      ]),
    );

    // 唯一名称解析出同一事项；相同 revision / generatedAt 输出完全一致。
    expect(
      buildVerificationContext(svc.state, '登录事项', { generatedAt: CONTEXT_GENERATED_AT }),
    ).toEqual(context);

    // limit 只保留最近 N 条尝试，并进入截断元信息。
    const limited = buildVerificationContext(svc.state, itemId, {
      generatedAt: CONTEXT_GENERATED_AT,
      limit: 1,
    });
    expect(limited.criteria[0]!.attempts).toHaveLength(1);
    expect(limited.truncation.recent).toEqual({
      total: 1,
      kept: 1,
      limit: 1,
      truncated: false,
    });

    // 错误 Fail Fast：非法 limit、未知事项、重名。
    expect(
      catchDomainError(() =>
        buildVerificationContext(svc.state, itemId, {
          generatedAt: CONTEXT_GENERATED_AT,
          limit: 0,
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        buildVerificationContext(svc.state, '不存在', { generatedAt: CONTEXT_GENERATED_AT }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
    addNode(svc, svc.state.project.rootId, '登录事项');
    expect(
      catchDomainError(() =>
        buildVerificationContext(svc.state, '登录事项', { generatedAt: CONTEXT_GENERATED_AT }),
      ).code,
    ).toBe('DUPLICATE');
  });

  it('草案结构校验：未知字段、操作上限、枚举、长度、证据与 baseRevision 都 Fail Fast', () => {
    // 草案上限与 record_proposal 的提案命令上限保持一致。
    expect(VERIFICATION_DRAFT_OPERATION_LIMIT).toBe(PROPOSAL_COMMAND_LIMIT);
    const svc = makeService('验证草案项目');
    const itemId = addNode(svc, svc.state.project.rootId, '草案事项');
    const criterionId = addCriterion(svc, itemId, '草案条件');

    const valid = parseVerificationDraft(draftOf(itemId, [operationOf(criterionId)]));
    expect(valid).toMatchObject({
      schemaVersion: VERIFICATION_DRAFT_SCHEMA_VERSION,
      item: itemId,
      reason: '补充验证',
      operations: [{ type: 'record_verification', criterionId }],
    });
    expect(valid.intent).toBeUndefined();
    expect(valid.baseRevision).toBeUndefined();

    const cases: Array<{ label: string; draft: unknown; code: string; message: string }> = [
      { label: '不是对象', draft: null, code: 'INVALID_ARGUMENT', message: '草案' },
      {
        label: '协议版本',
        draft: draftOf(itemId, [operationOf(criterionId)], {
          schemaVersion: 'verification-draft/v2',
        }),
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
          Array.from({ length: VERIFICATION_DRAFT_OPERATION_LIMIT + 1 }, () =>
            operationOf(criterionId),
          ),
        ),
        code: 'INVALID_ARGUMENT',
        message: 'operations',
      },
      {
        label: '操作类型',
        draft: draftOf(itemId, [operationOf(criterionId, { type: 'record_challenge' })]),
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
          operationOf(criterionId, { attempt: 'x'.repeat(VERIFICATION_ATTEMPT_MAX_LENGTH + 1) }),
        ]),
        code: 'INVALID_ARGUMENT',
        message: 'attempt',
      },
      {
        label: '超长 reason',
        draft: draftOf(itemId, [
          operationOf(criterionId, { reason: 'x'.repeat(VERIFICATION_REASON_MAX_LENGTH + 1) }),
        ]),
        code: 'INVALID_ARGUMENT',
        message: 'reason',
      },
      {
        label: '证据上限',
        draft: draftOf(itemId, [
          operationOf(criterionId, {
            evidenceIds: Array.from(
              { length: VERIFICATION_EVIDENCE_LIMIT + 1 },
              (_, index) => `e${index}`,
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
        draft: draftOf(itemId, [operationOf(criterionId)], { baseRevision: -1 }),
        code: 'INVALID_ARGUMENT',
        message: 'baseRevision',
      },
      {
        label: '基线非整数',
        draft: draftOf(itemId, [operationOf(criterionId)], { baseRevision: 1.5 }),
        code: 'INVALID_ARGUMENT',
        message: 'baseRevision',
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
          intent: 'x'.repeat(VERIFICATION_DRAFT_INTENT_LIMIT + 1),
        }),
        code: 'INVALID_ARGUMENT',
        message: 'intent',
      },
    ];
    for (const testCase of cases) {
      const error = catchDomainError(() => parseVerificationDraft(testCase.draft));
      expect(error.code, testCase.label).toBe(testCase.code);
      expect(error.message, testCase.label).toContain(testCase.message);
    }
  });

  it('草案引用与基线：条件 / 证据必须属于事项，同一条件最多一条，baseRevision 必须等于当前 revision', () => {
    const svc = makeService('验证引用项目');
    const itemId = addNode(svc, svc.state.project.rootId, '本事项');
    const otherId = addNode(svc, svc.state.project.rootId, '外事项');
    const criterionId = addCriterion(svc, itemId, '本事项条件');
    const foreignCriterion = addCriterion(svc, otherId, '外事项条件');
    const foreignEvidence = addEvidence(svc, otherId, foreignCriterion);

    expect(
      assertVerificationDraft(
        svc.state,
        parseVerificationDraft(
          draftOf(itemId, [operationOf(criterionId)], { baseRevision: svc.revision }),
        ),
      ),
    ).toBe(itemId);

    const stale = catchDomainError(() =>
      assertVerificationDraft(
        svc.state,
        parseVerificationDraft(
          draftOf(itemId, [operationOf(criterionId)], { baseRevision: svc.revision - 1 }),
        ),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.message).toContain('baseRevision');

    const badCriterion = catchDomainError(() =>
      assertVerificationDraft(
        svc.state,
        parseVerificationDraft(draftOf(itemId, [operationOf(foreignCriterion)])),
      ),
    );
    expect(badCriterion.code).toBe('NODE_NOT_FOUND');
    expect(badCriterion.message).toContain('验收条件');

    const badEvidence = catchDomainError(() =>
      assertVerificationDraft(
        svc.state,
        parseVerificationDraft(
          draftOf(itemId, [operationOf(criterionId, { evidenceIds: [foreignEvidence] })]),
        ),
      ),
    );
    expect(badEvidence.code).toBe('NODE_NOT_FOUND');
    expect(badEvidence.message).toContain('证据');

    const duplicate = catchDomainError(() =>
      assertVerificationDraft(
        svc.state,
        parseVerificationDraft(
          draftOf(itemId, [operationOf(criterionId), operationOf(criterionId)]),
        ),
      ),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.message).toContain('最多一条');
  });

  it('verify draft 骨架能通过 verify propose --dry-run（空骨架除外），dry-run 不落库', () => {
    const svc = makeService('草案导出项目');
    const itemId = addNode(svc, svc.state.project.rootId, '导出事项');
    const criterionA = addCriterion(svc, itemId, '条件 A');
    const criterionB = addCriterion(svc, itemId, '条件 B');
    submitForReview(svc, itemId);

    const context = buildVerificationContext(svc.state, itemId, {
      generatedAt: CONTEXT_GENERATED_AT,
    });
    const draft = buildVerificationDraft(context);
    expect(draft).toMatchObject({
      schemaVersion: VERIFICATION_DRAFT_SCHEMA_VERSION,
      item: itemId,
      baseRevision: svc.revision,
    });
    expect(draft.operations.map((operation) => operation.criterionId)).toEqual([
      criterionA,
      criterionB,
    ]);
    expect(draft.operations.every((operation) => operation.outcome === 'unknown')).toBe(true);

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const { built } = buildVerificationProposal(svc, draft);
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands.map((command) => command.type)).toEqual([
      'record_verification',
      'record_verification',
    ]);
    // dry-run：只构造提案，不落库。
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(projectProposals(svc.state)).toEqual([]);

    // 空骨架：没有条件时 operations 为空，propose 解析直接拒绝。
    const emptyItem = addNode(svc, svc.state.project.rootId, '无条件事项');
    const emptyDraft = buildVerificationDraft(
      buildVerificationContext(svc.state, emptyItem, { generatedAt: CONTEXT_GENERATED_AT }),
    );
    expect(emptyDraft.operations).toEqual([]);
    expect(catchDomainError(() => parseVerificationDraft(emptyDraft)).code).toBe(
      'INVALID_ARGUMENT',
    );
  });

  it('propose 成功只追加 plan.proposed；批准并应用后才追加 verification.recorded', () => {
    const svc = makeService('提案应用项目');
    const itemId = addNode(svc, svc.state.project.rootId, '提案事项');
    const criterionA = addCriterion(svc, itemId, '条件 A');
    const criterionB = addCriterion(svc, itemId, '条件 B');
    const evidenceId = addEvidence(svc, itemId, criterionA);
    submitForReview(svc, itemId);

    const revision = svc.revision;
    const { built } = buildVerificationProposal(
      svc,
      draftOf(
        itemId,
        [
          operationOf(criterionA, { evidenceIds: [evidenceId] }),
          operationOf(criterionB, {
            outcome: 'refuted',
            attempt: '复现失败',
            reason: '条件不成立',
          }),
        ],
        { baseRevision: svc.revision },
      ),
      'proposal:verification-demo',
    );
    expect(svc.revision).toBe(revision);

    // propose：只写一条 plan.proposed，不执行草案命令。
    svc.dispatch(built.command);
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
    expect(svc.state.events.filter((event) => event.type === 'verification.recorded')).toHaveLength(
      0,
    );
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:verification-demo', status: 'proposed' },
    ]);

    // 批准不等于应用。
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:verification-demo',
      decision: 'approve',
    });
    expect(projectProposals(svc.state)[0]).toMatchObject({ status: 'approved' });
    expect(svc.state.events.filter((event) => event.type === 'verification.recorded')).toHaveLength(
      0,
    );

    // 应用后才追加 2 条 verification.recorded，并反映到 verification/v1。
    const applied = applyProposal(svc, 'proposal:verification-demo');
    expect(
      applied.state.events.filter((event) => event.type === 'verification.recorded'),
    ).toHaveLength(2);
    const projection = buildVerification(applied.state, itemId);
    expect(projection.criteria.map((entry) => entry.status)).toEqual([
      'independently_survived',
      'refuted',
    ]);
  });

  it('预演失败：非 review 与未知证据；失败路径不产生 verification.recorded', () => {
    const svc = makeService('预演失败项目');
    const itemId = addNode(svc, svc.state.project.rootId, '失败事项');
    const criterionId = addCriterion(svc, itemId, '失败条件');

    // 非 review：结构与引用通过，命令层预演失败。
    const preview = previewVerificationDraft(svc, draftOf(itemId, [operationOf(criterionId)]));
    expect(preview.simulations).toHaveLength(1);
    expect(preview.simulations[0]!.ok).toBe(false);
    expect(preview.simulations[0]!.failure!.code).toBe('INVALID_ARGUMENT');
    expect(preview.simulations[0]!.failure!.message).toContain('review');

    submitForReview(svc, itemId);
    const otherId = addNode(svc, svc.state.project.rootId, '外事项');
    const foreignCriterion = addCriterion(svc, otherId, '外条件');
    const foreignEvidence = addEvidence(svc, otherId, foreignCriterion);

    const badEvidence = catchDomainError(() =>
      assertVerificationDraft(
        svc.state,
        parseVerificationDraft(
          draftOf(itemId, [operationOf(criterionId, { evidenceIds: [foreignEvidence] })]),
        ),
      ),
    );
    expect(badEvidence.code).toBe('NODE_NOT_FOUND');

    const stale = catchDomainError(() =>
      assertVerificationDraft(
        svc.state,
        parseVerificationDraft(
          draftOf(itemId, [operationOf(criterionId)], { baseRevision: svc.revision - 1 }),
        ),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');

    expect(svc.state.events.filter((event) => event.type === 'verification.recorded')).toHaveLength(
      0,
    );
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('应用整批原子：任一条失败不落任何 verification.recorded', () => {
    const svc = makeService('原子项目');
    const itemId = addNode(svc, svc.state.project.rootId, '原子事项');
    const criterionA = addCriterion(svc, itemId, '条件 A');
    const criterionB = addCriterion(svc, itemId, '条件 B');
    submitForReview(svc, itemId);

    const { built } = buildVerificationProposal(
      svc,
      draftOf(itemId, [operationOf(criterionA), operationOf(criterionB)]),
      'proposal:atomic',
    );
    svc.dispatch(built.command);
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:atomic',
      decision: 'approve',
    });

    const record = svc.state.events
      .filter((event) => event.type === 'plan.proposed')
      .map((event) => event.payload as Record<string, unknown>)
      .find((payload) => payload['proposalId'] === 'proposal:atomic')!;
    // 模拟应用时第 2 条引用失效：第 1 条在预演中成功，但整批不得持久化。
    const commands = (record['commands'] as Command[]).map((command, index) =>
      index === 1 ? { ...command, evidenceIds: ['evidence_missing'] } : command,
    );
    const revision = svc.revision;
    const simulation = simulatePlan(
      svc.state,
      commands,
      createSystemContext({
        ids: createSequentialIds(7000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'plan-apply', type: 'agent' },
        plan: { id: 'proposal:atomic', reason: '原子应用' },
      }),
    );
    expect(simulation.ok).toBe(false);
    expect(simulation.failure!.index).toBe(1);
    expect(simulation.steps).toHaveLength(1);
    // 失败的中间状态不得持久化：原 state 没有 verification.recorded，revision 不变。
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.filter((event) => event.type === 'verification.recorded')).toHaveLength(
      0,
    );

    // 原提案仍然有效：整批成功时两条都落库。
    const applied = applyProposal(svc, 'proposal:atomic');
    expect(
      applied.state.events.filter((event) => event.type === 'verification.recorded'),
    ).toHaveLength(2);
  });
});
