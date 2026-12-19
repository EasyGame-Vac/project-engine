import { describe, expect, it } from 'vitest';
import {
  ProjectCalculator,
  VERIFICATION_ATTEMPT_MAX_LENGTH,
  VERIFICATION_HISTORY_LIMIT,
  VERIFICATION_METHODS,
  VERIFICATION_OUTCOMES,
  VERIFICATION_REASON_MAX_LENGTH,
  VERIFICATION_SCHEMA_VERSION,
  buildVerification,
  verificationClaimBaseline,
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
