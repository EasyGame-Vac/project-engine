import { describe, expect, it } from 'vitest';
import {
  CHALLENGE_ATTEMPT_MAX_LENGTH,
  CHALLENGE_REASON_MAX_LENGTH,
  CHALLENGE_SCHEMA_VERSION,
  ProjectCalculator,
  buildChallenge,
  type Command,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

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
