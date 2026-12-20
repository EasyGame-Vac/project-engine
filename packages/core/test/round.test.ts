import { describe, expect, it } from 'vitest';
import {
  ROUND_FACT_EVENT_TYPES,
  ROUND_SCHEMA_VERSION,
  ROUND_SECTION_LIMIT,
  ROUND_START_SCHEMA_VERSION,
  PROPOSAL_COMMAND_LIMIT,
  buildRound,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  findProposal,
  openRoundOf,
  projectRounds,
  roundCloseProposalCommand,
  roundFinishProposalCommand,
  roundStart,
  simulatePlan,
  type DomainEvent,
  type DomainEventType,
  type ProjectState,
} from '../src/index.js';
import {
  FIXED_START,
  addNode,
  catchDomainError,
  createdId,
  makeService,
} from './helpers.js';

function open(
  svc: ReturnType<typeof makeService>,
  itemId: string,
  intent = '完成这一轮的工作',
  reason = '开始一轮',
) {
  return svc.dispatch({ type: 'open_round', itemId, intent, reason });
}

function close(
  svc: ReturnType<typeof makeService>,
  itemId: string,
  summary = '这一轮完成了工作',
  reason = '收工',
) {
  return svc.dispatch({ type: 'close_round', itemId, summary, reason });
}

function record(svc: ReturnType<typeof makeService>, itemId: string, content = '推进一条') {
  return svc.dispatch({
    type: 'add_progress_record',
    nodeId: itemId,
    kind: 'implementation',
    content,
  });
}

/** 构造一条合成事件，用于坏 payload / 坏事件流；不写回服务。 */
function eventOf(
  type: DomainEventType,
  payload: Record<string, unknown>,
  overrides: Partial<DomainEvent> = {},
): DomainEvent {
  return {
    eventId: `event-${type}-${Math.random().toString(36).slice(2, 8)}`,
    projectId: 'project-synthetic',
    nodeId: null,
    actorId: 'tester',
    actorType: 'user',
    type,
    projectRevision: 1,
    occurredAt: FIXED_START,
    payload,
    correlationId: null,
    reason: null,
    ...overrides,
  };
}

function withEvents(state: ProjectState, events: DomainEvent[]): ProjectState {
  return { ...state, events: [...state.events, ...events] };
}

describe('open_round / close_round 与 round/v1', () => {
  it('open 只追加 round.opened，不改事项状态 / 条件 / 证据 / 进度', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.state.project.rootId, '登录事项');
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '能登录', required: true });
    const before = JSON.stringify(svc.state.items[itemId]);
    const eventsBefore = svc.state.events.length;

    const events = open(svc, itemId, '  排查登录失败  ', '  用户反馈  ');

    expect(svc.state.events).toHaveLength(eventsBefore + 1);
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('round.opened');
    expect(events[0]!.nodeId).toBe(itemId);
    expect(events[0]!.payload['itemId']).toBe(itemId);
    expect(events[0]!.payload['intent']).toBe('排查登录失败');
    expect(events[0]!.payload['reason']).toBe('用户反馈');
    expect(typeof events[0]!.payload['roundId']).toBe('string');
    expect((events[0]!.payload['roundId'] as string).length).toBeGreaterThan(0);
    // 事项字段（含状态、条件、证据、进度）完全不变。
    expect(JSON.stringify(svc.state.items[itemId])).toBe(before);

    const round = openRoundOf(svc.state, itemId);
    expect(round).not.toBeNull();
    expect(round!.roundId).toBe(events[0]!.payload['roundId']);
    expect(round!.close).toBeNull();
    expect(round!.window.closed).toBe(false);
  });

  it('同一事项已有开放回合时重复 open 被明确拒绝，状态不变', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const first = open(svc, itemId);
    const roundId = first[0]!.payload['roundId'];
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const error = catchDomainError(() => open(svc, itemId, '再来一轮'));

    expect(error.code).toBe('DUPLICATE');
    expect(error.message).toContain(String(roundId));
    expect(svc.state.events).toHaveLength(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);

    // 另一个事项不受影响，可以独立开启。
    const otherId = addNode(svc, svc.state.project.rootId, '另一事项');
    expect(() => open(svc, otherId)).not.toThrow();
    expect(openRoundOf(svc.state, otherId)).not.toBeNull();
  });

  it('close 只追加 round.closed；没有开放回合或重复 close 被拒绝', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.state.project.rootId, '事项');

    const noOpen = catchDomainError(() => close(svc, itemId));
    expect(noOpen.code).toBe('INVALID_TRANSITION');

    const opened = open(svc, itemId);
    const roundId = opened[0]!.payload['roundId'];
    const before = JSON.stringify(svc.state.items[itemId]);
    const eventsBefore = svc.state.events.length;

    const events = close(svc, itemId, '  修好了  ', '  已验证  ');

    expect(svc.state.events).toHaveLength(eventsBefore + 1);
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('round.closed');
    expect(events[0]!.nodeId).toBe(itemId);
    expect(events[0]!.payload['roundId']).toBe(roundId);
    expect(events[0]!.payload['itemId']).toBe(itemId);
    expect(events[0]!.payload['summary']).toBe('修好了');
    expect(events[0]!.payload['reason']).toBe('已验证');
    expect(JSON.stringify(svc.state.items[itemId])).toBe(before);

    const again = catchDomainError(() => close(svc, itemId));
    expect(again.code).toBe('INVALID_TRANSITION');
    expect(openRoundOf(svc.state, itemId)).toBeNull();
  });

  it('Demo：open → 推进记录 → show 计数变化 → close → show 最近关闭摘要', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.state.project.rootId, '演示事项');

    open(svc, itemId, '演示一轮', '演示需要');
    const opened = buildRound(svc.state, itemId);
    expect(opened.schemaVersion).toBe(ROUND_SCHEMA_VERSION);
    expect(opened.open).not.toBeNull();
    expect(opened.latestClosed).toBeNull();
    expect(opened.closedCount).toBe(0);
    expect(opened.open!.window.total).toBe(0);

    record(svc, itemId, '第一条推进');
    const afterRecord = buildRound(svc.state, itemId);
    expect(afterRecord.open!.window.total).toBe(1);
    expect(
      afterRecord.open!.window.facts.find((fact) => fact.type === 'progress_record.added')!
        .count,
    ).toBe(1);

    close(svc, itemId, '演示收尾摘要', '演示结束');
    const afterClose = buildRound(svc.state, itemId);
    expect(afterClose.open).toBeNull();
    expect(afterClose.closedCount).toBe(1);
    expect(afterClose.latestClosed).not.toBeNull();
    expect(afterClose.latestClosed!.close!.summary).toBe('演示收尾摘要');
    expect(afterClose.latestClosed!.window.closed).toBe(true);
    expect(afterClose.latestClosed!.window.total).toBe(1);

    // 关闭后的新事实不回流进已关闭窗口。
    record(svc, itemId, '关闭后的推进');
    const afterMore = buildRound(svc.state, itemId);
    expect(afterMore.latestClosed!.window.total).toBe(1);

    // 再开一轮：新窗口从零开始，最近关闭仍是上一轮。
    open(svc, itemId, '第二轮', '继续');
    const second = buildRound(svc.state, itemId);
    expect(second.open!.window.total).toBe(0);
    expect(second.latestClosed!.close!.summary).toBe('演示收尾摘要');
    close(svc, itemId, '第二轮摘要', '结束');
    const final = buildRound(svc.state, itemId);
    expect(final.closedCount).toBe(2);
    expect(final.latestClosed!.close!.summary).toBe('第二轮摘要');
  });

  it('固定事实按固定顺序输出，只统计窗口内且属于该事项的事件', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const otherId = addNode(svc, svc.state.project.rootId, '别的事项');

    // 窗口之前的事实不计入。
    record(svc, itemId, '窗口前');

    open(svc, itemId);
    record(svc, itemId, '窗口内推进');
    record(svc, otherId, '别的事项的推进');
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '条件', required: true });
    const criterionId = svc.state.items[itemId]!.criteria.at(-1)!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'artifact://evidence',
      criterionIds: [criterionId],
    });

    const projection = buildRound(svc.state, itemId);
    const facts = projection.open!.window.facts;
    expect(facts.map((fact) => fact.type)).toEqual([...ROUND_FACT_EVENT_TYPES]);
    expect(facts.find((fact) => fact.type === 'progress_record.added')!.count).toBe(1);
    expect(facts.find((fact) => fact.type === 'evidence.submitted')!.count).toBe(1);
    expect(facts.find((fact) => fact.type === 'challenge.recorded')!.count).toBe(0);
    expect(projection.open!.window.total).toBe(2);
  });

  it('坏 payload 跳过；矛盾事件流 Fail Fast', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.state.project.rootId, '事项');

    // 缺 intent 的 open：跳过，不伪造默认值。
    const badPayload = withEvents(svc.state, [
      eventOf('round.opened', { roundId: 'round-x', itemId }, { nodeId: itemId }),
    ]);
    expect(projectRounds(badPayload, itemId)).toEqual([]);

    // close 指向不存在的回合。
    const orphanClose = withEvents(svc.state, [
      eventOf(
        'round.closed',
        { roundId: 'round-x', itemId, summary: '摘要', reason: '原因' },
        { nodeId: itemId },
      ),
    ]);
    expect(catchDomainError(() => projectRounds(orphanClose, itemId)).code).toBe(
      'INVARIANT_VIOLATION',
    );

    // 同一事项两个开放回合。
    const doubleOpen = withEvents(svc.state, [
      eventOf(
        'round.opened',
        { roundId: 'round-a', itemId, intent: '一', reason: '开' },
        { nodeId: itemId, projectRevision: 10 },
      ),
      eventOf(
        'round.opened',
        { roundId: 'round-b', itemId, intent: '二', reason: '开' },
        { nodeId: itemId, projectRevision: 11 },
      ),
    ]);
    const error = catchDomainError(() => projectRounds(doubleOpen, itemId));
    expect(error.code).toBe('INVARIANT_VIOLATION');
    expect(error.details['roundIds']).toEqual(['round-a', 'round-b']);
  });

  it('buildRound 对不存在的事项抛 NODE_NOT_FOUND', () => {
    const svc = makeService('回合项目');
    expect(catchDomainError(() => buildRound(svc.state, 'item-missing')).code).toBe(
      'NODE_NOT_FOUND',
    );
  });

  it('组合租约 / 契约 / 作业单 / 收尾上下文：有事实时逐节带出，且只读', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.rootId, '登录事项', {
      criteria: [{ description: '能登录' }],
    });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;

    open(svc, itemId, '排查登录', '开始');
    const claimed = svc
      .dispatch({ type: 'claim_work', nodeId: itemId, session: '会话-1', reason: '开始工作' })
      .find((event) => event.type === 'work.claimed')!;
    const expiresAt = claimed.payload['expiresAt'] as string;
    svc.dispatch({
      type: 'record_work_contract',
      itemId,
      criteriaIds: [criterionId],
      intent: '把登录修好',
      stopConditions: ['验收通过'],
      reason: '记录契约',
    });

    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;
    const projection = buildRound(svc.state, itemId, { now: FIXED_START });

    // 只读：不写库、不产生事件、不改 revision。
    expect(projection.revision).toBe(revision);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(projection.open).not.toBeNull();
    expect(projection.limit).toBe(ROUND_SECTION_LIMIT);

    // 租约：持有人、会话、过期时间。
    expect(projection.leases.active).not.toBeNull();
    expect(projection.leases.active!.actorId).toBe('tester');
    expect(projection.leases.active!.session).toBe('会话-1');
    expect(projection.leases.active!.expiresAt).toBe(expiresAt);
    expect(projection.leases.counts.active).toBe(1);

    // 契约：意图与 blocking 偏差。
    expect(projection.contract.status).toBe('open');
    expect(projection.contract.intent).toBe('把登录修好');
    expect(projection.contract.contractId).not.toBeNull();
    expect(projection.contract.stopConditions).toEqual(['验收通过']);
    expect(
      projection.contract.blocking.entries.some(
        (deviation) => deviation.code === 'criterion_unmet',
      ),
    ).toBe(true);
    expect(projection.contract.ready).toBe(false);

    // 作业单摘要与未决问题。
    expect(projection.assignment.criteria).toBe(1);
    expect(projection.assignment.openQuestions.total).toBeGreaterThan(0);
    expect(projection.assignment.openQuestions.entries.length).toBeLessThanOrEqual(
      projection.limit,
    );

    // 收尾上下文：每节不超过预算。
    expect(projection.capture.hints.entries.length).toBeLessThanOrEqual(projection.limit);
    expect(projection.capture.inquiries.entries.length).toBeLessThanOrEqual(projection.limit);

    // 有 round/v1 回合时不回填旧线程回合。
    expect(projection.legacy.backfilled).toBe(false);
  });

  it('没有租约 / 契约时显式给 null 与 none，不伪造', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.rootId, '空事项');

    const projection = buildRound(svc.state, itemId, { now: FIXED_START });

    expect(projection.leases.entries).toEqual([]);
    expect(projection.leases.active).toBeNull();
    expect(projection.leases.counts.total).toBe(0);
    expect(projection.leases.truncated).toBe(false);

    expect(projection.contract.status).toBe('none');
    expect(projection.contract.contractId).toBeNull();
    expect(projection.contract.intent).toBeNull();
    expect(projection.contract.stopConditions).toEqual([]);
    expect(projection.contract.assumptions).toEqual([]);
    expect(projection.contract.blocking.entries).toEqual([]);
  });

  it('旧项目回填：没有 round/v1 回合时用 thread/v1 历史回合，按 limit 截断', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.rootId, '旧事项');
    const projectId = svc.state.project.id;
    const withLegacy = withEvents(svc.state, [
      eventOf(
        'item.status_changed',
        { plan: { id: `work:${itemId}:3` }, to: 'in_progress' },
        { nodeId: itemId, projectId, projectRevision: 3 },
      ),
      eventOf(
        'progress_record.added',
        { plan: { id: `work:${itemId}:5` } },
        { nodeId: itemId, projectId, projectRevision: 5 },
      ),
    ]);

    const projection = buildRound(withLegacy, itemId, { now: FIXED_START, limit: 1 });
    expect(projection.legacy.backfilled).toBe(true);
    expect(projection.legacy.rounds.total).toBe(2);
    expect(projection.legacy.rounds.entries).toHaveLength(1);
    expect(projection.legacy.rounds.truncated).toBe(true);
    // thread/v1 固定 revision 倒序：较新的回合在前。
    expect(projection.legacy.rounds.entries[0]!.revision).toBe(5);

    // 一旦有 round/v1 回合，就不再回填。
    open(svc, itemId);
    const afterOpen = buildRound(svc.state, itemId, { now: FIXED_START });
    expect(afterOpen.legacy.backfilled).toBe(false);
    expect(afterOpen.legacy.rounds.entries).toEqual([]);
  });

  it('buildRound 校验 limit：非正整数抛 INVALID_ARGUMENT', () => {
    const svc = makeService('回合项目');
    const itemId = addNode(svc, svc.rootId, '事项');
    expect(catchDomainError(() => buildRound(svc.state, itemId, { limit: 0 })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(catchDomainError(() => buildRound(svc.state, itemId, { limit: 1.5 })).code).toBe(
      'INVALID_ARGUMENT',
    );
  });
});

describe('roundCloseProposalCommand：只成案，不批准、不应用', () => {
  function makeRoundProject() {
    const svc = makeService('回合提案项目');
    const itemId = addNode(svc, svc.rootId, '登录事项');
    const opened = svc.dispatch({
      type: 'open_round',
      itemId,
      intent: '修复登录',
      reason: '开始一轮',
    });
    const roundId = opened[0]!.payload['roundId'] as string;
    return { svc, itemId, roundId };
  }

  it('构造一条 record_proposal（内嵌一条 close_round），默认 id 由开放回合派生且不改 state', () => {
    const { svc, itemId, roundId } = makeRoundProject();
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const built = roundCloseProposalCommand(svc.state, {
      item: itemId,
      summary: '  登录已修复  ',
      reason: '  已验证  ',
    });

    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望成案');
    expect(built.proposalId).toBe(`proposal:round:${roundId}`);
    expect(built.planId).toBe(built.proposalId);
    expect(built.roundId).toBe(roundId);
    expect(built.itemId).toBe(itemId);
    expect(built.baselineRevision).toBe(revision);
    expect(built.closeCommand).toEqual({
      type: 'close_round',
      itemId,
      summary: '登录已修复',
      reason: '已验证',
    });
    expect(built.command).toMatchObject({
      type: 'record_proposal',
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: revision,
      reason: '已验证',
    });
    expect(built.command.commands).toEqual([built.closeCommand]);
    expect(built.commands).toEqual([built.closeCommand]);

    // 纯函数：不写事件、不改 revision。
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('事项支持唯一名称，显式 proposalId / planId / intent / expectedRevision 生效', () => {
    const { svc, itemId, roundId } = makeRoundProject();
    const revision = svc.revision;

    const built = roundCloseProposalCommand(svc.state, {
      item: '登录事项',
      summary: '收口',
      reason: '完成',
      proposalId: 'proposal:explicit',
      planId: 'plan:explicit',
      intent: '把收口结论交给人',
      expectedRevision: revision,
    });

    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望成案');
    expect(built.itemId).toBe(itemId);
    expect(built.roundId).toBe(roundId);
    expect(built.proposalId).toBe('proposal:explicit');
    expect(built.planId).toBe('plan:explicit');
    expect(built.command.intent).toBe('把收口结论交给人');
  });

  it('没有开放回合时与 close_round 命令层同口径拒绝（INVALID_TRANSITION）', () => {
    const svc = makeService('回合提案项目');
    const itemId = addNode(svc, svc.rootId, '空事项');
    const error = catchDomainError(() =>
      roundCloseProposalCommand(svc.state, { item: itemId, summary: '收口', reason: '完成' }),
    );
    expect(error.code).toBe('INVALID_TRANSITION');
  });

  it('基线过期抛 VERSION_CONFLICT；事项不存在 / 重名 Fail Fast', () => {
    const { svc, itemId } = makeRoundProject();
    const stale = catchDomainError(() =>
      roundCloseProposalCommand(svc.state, {
        item: itemId,
        summary: '收口',
        reason: '完成',
        expectedRevision: svc.revision - 1,
      }),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');

    const missing = catchDomainError(() =>
      roundCloseProposalCommand(svc.state, {
        item: '不存在的事项',
        summary: '收口',
        reason: '完成',
      }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addNode(svc, svc.rootId, '重名事项');
    addNode(svc, svc.rootId, '重名事项');
    const duplicate = catchDomainError(() =>
      roundCloseProposalCommand(svc.state, {
        item: '重名事项',
        summary: '收口',
        reason: '完成',
      }),
    );
    expect(duplicate.code).toBe('DUPLICATE');
  });

  it('记录提案不产生 round.closed；批准并应用内嵌命令后才出现', () => {
    const { svc, itemId } = makeRoundProject();
    const built = roundCloseProposalCommand(svc.state, {
      item: itemId,
      summary: '收口摘要',
      reason: '收口原因',
      proposalId: 'proposal:round:apply',
    });
    if (!built.ok) throw new Error('期望成案');

    svc.dispatch(built.command);
    expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
    expect(openRoundOf(svc.state, itemId)).not.toBeNull();

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: built.proposalId,
      decision: 'approve',
      reason: '同意收口',
    });
    expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);

    const proposal = findProposal(svc.state, built.proposalId);
    expect(proposal.status).toBe('approved');
    const applied = simulatePlan(
      svc.state,
      proposal.commands,
      createSystemContext({
        ids: createSequentialIds(1000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
        plan: { id: proposal.planId, reason: proposal.reason },
      }),
    );
    expect(applied.ok).toBe(true);
    const closed = applied.state.events.filter((event) => event.type === 'round.closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]!.payload['roundId']).toBe(built.roundId);
    expect(closed[0]!.payload['summary']).toBe('收口摘要');
    expect(openRoundOf(applied.state, itemId)).toBeNull();
  });
});

describe('roundFinishProposalCommand：提交与收口一条原子提案', () => {
  function makeFinishProject() {
    const svc = makeService('回合收口项目');
    const itemId = addNode(svc, svc.rootId, '登录事项', {
      criteria: [{ description: '能登录' }],
    });
    const opened = svc.dispatch({
      type: 'open_round',
      itemId,
      intent: '修复登录',
      reason: '开始一轮',
    });
    const roundId = opened[0]!.payload['roundId'] as string;
    return { svc, itemId, roundId };
  }

  function finishSubmission(overrides: Record<string, unknown> = {}) {
    return {
      schemaVersion: 'submission/v1',
      reason: '提交结果',
      operations: [
        { type: 'add_progress_record', kind: 'implementation', content: '修复登录' },
      ],
      ...overrides,
    };
  }

  it('构造一条 record_proposal：提交命令按顺序 + 末尾 close_round，且不改 state', () => {
    const { svc, itemId, roundId } = makeFinishProject();
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const built = roundFinishProposalCommand(svc.state, {
      item: itemId,
      submission: finishSubmission({
        proposalId: 'proposal:finish',
        planId: 'plan:finish',
        intent: '把一轮的提交与收口一起交给人',
      }),
      summary: '  登录已修复  ',
      reason: '  已验证  ',
    });

    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望成案');
    expect(built.proposalId).toBe('proposal:finish');
    expect(built.planId).toBe('plan:finish');
    expect(built.roundId).toBe(roundId);
    expect(built.itemId).toBe(itemId);
    expect(built.baselineRevision).toBe(revision);
    expect(built.commands.map((command) => command.type)).toEqual([
      'add_progress_record',
      'close_round',
    ]);
    expect(built.commands.at(-1)).toEqual({
      type: 'close_round',
      itemId,
      summary: '登录已修复',
      reason: '已验证',
    });
    expect(built.closeCommand).toEqual(built.commands.at(-1));
    expect(built.command).toMatchObject({
      type: 'record_proposal',
      proposalId: 'proposal:finish',
      planId: 'plan:finish',
      baselineRevision: revision,
      // 提案 reason 始终是 submission.reason；--reason 只影响 close_round。
      reason: '提交结果',
      intent: '把一轮的提交与收口一起交给人',
    });
    expect(built.command.commands).toEqual(built.commands);

    // 纯函数：不写事件、不改 revision。
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('默认 id 由开放回合派生，关闭原因缺省复用 submission.reason', () => {
    const { svc, itemId, roundId } = makeFinishProject();
    const built = roundFinishProposalCommand(svc.state, {
      item: '登录事项',
      submission: finishSubmission(),
      summary: '收口摘要',
    });
    if (!built.ok) throw new Error('期望成案');
    expect(built.proposalId).toBe(`proposal:round-finish:${roundId}`);
    expect(built.planId).toBe(built.proposalId);
    expect(built.closeCommand.reason).toBe('提交结果');
  });

  it('没有开放回合时拒绝（INVALID_TRANSITION）', () => {
    const svc = makeService('回合收口项目');
    const itemId = addNode(svc, svc.rootId, '空事项');
    const error = catchDomainError(() =>
      roundFinishProposalCommand(svc.state, {
        item: itemId,
        submission: finishSubmission(),
        summary: '收口',
      }),
    );
    expect(error.code).toBe('INVALID_TRANSITION');
  });

  it('baseRevision 过期抛 VERSION_CONFLICT；槽位重复抛 DUPLICATE', () => {
    const { svc, itemId } = makeFinishProject();
    const stale = catchDomainError(() =>
      roundFinishProposalCommand(svc.state, {
        item: itemId,
        submission: finishSubmission({ baseRevision: svc.revision - 1 }),
        summary: '收口',
      }),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.details['code']).toBe('baseline_stale');

    const duplicate = catchDomainError(() =>
      roundFinishProposalCommand(svc.state, {
        item: itemId,
        submission: finishSubmission({
          operations: [
            { type: 'set_progress', value: 0.2 },
            { type: 'set_progress', value: 0.5 },
          ],
        }),
        summary: '收口',
      }),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.details['slot']).toBe('progress');
  });

  it('条件 / 证据不属于该事项时落库前拒绝（NODE_NOT_FOUND）', () => {
    const { svc, itemId } = makeFinishProject();
    const error = catchDomainError(() =>
      roundFinishProposalCommand(svc.state, {
        item: itemId,
        submission: finishSubmission({
          operations: [
            {
              type: 'record_check',
              criterionId: 'criterion-missing',
              command: 'pnpm test',
              exitCode: 0,
            },
          ],
        }),
        summary: '收口',
      }),
    );
    expect(error.code).toBe('NODE_NOT_FOUND');
    expect(error.details['criterionId']).toBe('criterion-missing');
  });

  it('命令总数不超过 PROPOSAL_COMMAND_LIMIT：48 条提交 + close 成案，49 条拒绝', () => {
    const { svc, itemId } = makeFinishProject();
    const operations = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        type: 'add_progress_record',
        kind: 'implementation',
        content: `第 ${index + 1} 条`,
      }));

    const full = roundFinishProposalCommand(svc.state, {
      item: itemId,
      submission: finishSubmission({ operations: operations(PROPOSAL_COMMAND_LIMIT - 1) }),
      summary: '收口',
    });
    if (!full.ok) throw new Error('期望成案');
    expect(full.commands).toHaveLength(PROPOSAL_COMMAND_LIMIT);

    const tooMany = catchDomainError(() =>
      roundFinishProposalCommand(svc.state, {
        item: itemId,
        submission: finishSubmission({ operations: operations(PROPOSAL_COMMAND_LIMIT) }),
        summary: '收口',
      }),
    );
    expect(tooMany.code).toBe('INVALID_ARGUMENT');
    expect(tooMany.details['limit']).toBe(PROPOSAL_COMMAND_LIMIT);
  });

  it('记录提案不产生提交事实或 round.closed；批准并应用后两者同时出现', () => {
    const { svc, itemId } = makeFinishProject();
    const built = roundFinishProposalCommand(svc.state, {
      item: itemId,
      submission: finishSubmission(),
      summary: '收口摘要',
      reason: '收口原因',
      proposalId: 'proposal:round-finish:apply',
    });
    if (!built.ok) throw new Error('期望成案');

    svc.dispatch(built.command);
    expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
    expect(
      svc.state.events.filter((event) => event.type === 'progress_record.added'),
    ).toHaveLength(0);
    expect(openRoundOf(svc.state, itemId)).not.toBeNull();

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: built.proposalId,
      decision: 'approve',
      reason: '同意收口',
    });
    expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);

    const proposal = findProposal(svc.state, built.proposalId);
    expect(proposal.status).toBe('approved');
    const applied = simulatePlan(
      svc.state,
      proposal.commands,
      createSystemContext({
        ids: createSequentialIds(1000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
        plan: { id: proposal.planId, reason: proposal.reason },
      }),
    );
    expect(applied.ok).toBe(true);
    const events = applied.state.events;
    const submitted = events.findIndex((event) => event.type === 'progress_record.added');
    const closed = events.findIndex((event) => event.type === 'round.closed');
    expect(submitted).toBeGreaterThan(-1);
    expect(closed).toBeGreaterThan(submitted);
    expect(events[closed]!.payload['roundId']).toBe(built.roundId);
    expect(events[closed]!.payload['summary']).toBe('收口摘要');
    expect(openRoundOf(applied.state, itemId)).toBeNull();
  });
});

describe('roundStart：回合开局薄切片', () => {
  it('无开放回合：给出 open_round；落库后输出回合 id、契约、裁决、阻断、提交操作与下一步，且事项不变', () => {
    const svc = makeService('开局项目');
    const itemId = addNode(svc, svc.rootId, '登录事项', {
      criteria: [{ description: '能登录' }],
    });
    const before = JSON.stringify(svc.state.items[itemId]);
    const eventsBefore = svc.state.events.length;

    const pending = roundStart(svc.state, {
      item: itemId,
      intent: '  排查登录  ',
      reason: '  用户反馈  ',
      now: FIXED_START,
    });
    expect(pending.schemaVersion).toBe(ROUND_START_SCHEMA_VERSION);
    expect(pending.alreadyOpen).toBe(false);
    expect(pending.roundId).toBeNull();
    expect(pending.intentMismatch).toBe(false);
    expect(pending.command).toEqual({
      type: 'open_round',
      itemId,
      intent: '排查登录',
      reason: '用户反馈',
    });
    // 不带契约参数：与 T1 完全一致，只有 open_round。
    expect(pending.contractCommand).toBeNull();
    expect(pending.commands).toEqual([pending.command]);
    expect(pending.next[0]).toContain('rdhub round start');
    // 纯函数：不写事件、不改事项。
    expect(svc.state.events).toHaveLength(eventsBefore);
    expect(JSON.stringify(svc.state.items[itemId])).toBe(before);

    const events = svc.dispatch(pending.command!);
    expect(events.filter((event) => event.type === 'round.opened')).toHaveLength(1);
    expect(svc.state.events).toHaveLength(eventsBefore + 1);

    const started = roundStart(svc.state, {
      item: '登录事项',
      intent: '排查登录',
      reason: '用户反馈',
      now: FIXED_START,
    });
    expect(started.alreadyOpen).toBe(true);
    expect(started.command).toBeNull();
    expect(started.contractCommand).toBeNull();
    expect(started.commands).toEqual([]);
    expect(started.intentMismatch).toBe(false);
    expect(started.roundId).toBe(events[0]!.payload['roundId']);
    expect(started.contractStatus).toBe('none');
    expect(['accept', 'rework', 'continue', 'redirect']).toContain(started.verdict);
    expect(started.blockingReasons.entries.length).toBeLessThanOrEqual(started.limit);
    expect(typeof started.submissionOperations).toBe('number');
    expect(started.next).toEqual([
      `rdhub work assign ${itemId}`,
      `rdhub round close ${itemId} --summary <文本> --reason <原因>`,
    ]);
    // 开轮不改变事项状态 / 条件 / 证据 / 进度。
    expect(JSON.stringify(svc.state.items[itemId])).toBe(before);
  });

  it('已有开放回合：不写事件，直接返回同一个包；意图不同只提示，不拒绝、不覆盖', () => {
    const svc = makeService('开局项目');
    const itemId = addNode(svc, svc.rootId, '事项');
    const opened = svc.dispatch({
      type: 'open_round',
      itemId,
      intent: '原意图',
      reason: '原原因',
    });
    const roundId = opened[0]!.payload['roundId'];
    const eventsBefore = svc.state.events.length;

    const same = roundStart(svc.state, { item: itemId, intent: '原意图', now: FIXED_START });
    const different = roundStart(svc.state, {
      item: itemId,
      intent: '新意图',
      now: FIXED_START,
    });

    expect(same.command).toBeNull();
    expect(same.intentMismatch).toBe(false);
    expect(different.command).toBeNull();
    expect(different.intentMismatch).toBe(true);
    expect(different.alreadyOpen).toBe(true);
    expect(different.roundId).toBe(roundId);
    // 不写事件，也不覆盖原意图。
    expect(svc.state.events).toHaveLength(eventsBefore);
    expect(openRoundOf(svc.state, itemId)!.intent).toBe('原意图');
  });

  it('无开放回合且缺 intent / reason：明确报错，不生成命令', () => {
    const svc = makeService('开局项目');
    const itemId = addNode(svc, svc.rootId, '事项');

    expect(catchDomainError(() => roundStart(svc.state, { item: itemId })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() =>
        roundStart(svc.state, { item: itemId, intent: '   ', reason: '原因' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        roundStart(svc.state, { item: itemId, intent: '意图', reason: '   ' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(svc.state.events.filter((event) => event.type === 'round.opened')).toHaveLength(0);
  });

  it('非事项 / 不存在 / 已删除事项 Fail Fast', () => {
    const svc = makeService('开局项目');
    const itemId = addNode(svc, svc.rootId, '将删除');
    svc.dispatch({ type: 'delete_node', nodeId: itemId });
    const systemId = createdId(
      svc.dispatch({
        type: 'create_node',
        parentId: svc.rootId,
        input: { name: '一个系统', type: 'system' },
      }),
    );

    for (const ref of ['item-missing', systemId]) {
      expect(
        catchDomainError(() => roundStart(svc.state, { item: ref, intent: '意图', reason: '原因' }))
          .code,
      ).toBe('NODE_NOT_FOUND');
    }
    const deleted = catchDomainError(() =>
      roundStart(svc.state, { item: itemId, intent: '意图', reason: '原因' }),
    );
    expect(deleted.code).toBe('NODE_NOT_FOUND');
    expect(deleted.details['deleted']).toBe(true);
  });

  it('带契约：open_round + record_work_contract 同批；落库后契约分节显示新 contractId，且不改事项', () => {
    const svc = makeService('开局项目');
    const itemId = addNode(svc, svc.rootId, '登录事项', {
      criteria: [{ description: '能登录' }, { description: '能退出' }],
    });
    const criteria = svc.state.items[itemId]!.criteria;
    const before = JSON.stringify(svc.state.items[itemId]);
    const eventsBefore = svc.state.events.length;

    const pending = roundStart(svc.state, {
      item: itemId,
      intent: '  排查登录  ',
      reason: '  用户反馈  ',
      criteriaIds: [criteria[0]!.id, criteria[1]!.id],
      stopConditions: ['验收通过', '需要人决策'],
      assumptions: ['没有并发改动'],
      now: FIXED_START,
    });

    expect(pending.commands).toHaveLength(2);
    expect(pending.commands[0]).toEqual(pending.command);
    expect(pending.command).toEqual({
      type: 'open_round',
      itemId,
      intent: '排查登录',
      reason: '用户反馈',
    });
    expect(pending.contractCommand).toEqual({
      type: 'record_work_contract',
      itemId,
      criteriaIds: [criteria[0]!.id, criteria[1]!.id],
      intent: '排查登录',
      stopConditions: ['验收通过', '需要人决策'],
      assumptions: ['没有并发改动'],
      reason: '用户反馈',
    });
    expect(pending.commands[1]).toEqual(pending.contractCommand);
    // 纯函数：不写事件、不改事项。
    expect(svc.state.events).toHaveLength(eventsBefore);
    expect(JSON.stringify(svc.state.items[itemId])).toBe(before);

    // 与 API 批量端点同一语义：整体预演，全部成功才得到最终状态。
    const applied = simulatePlan(
      svc.state,
      pending.commands,
      createSystemContext({
        ids: createSequentialIds(2000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      }),
    );
    expect(applied.ok).toBe(true);
    const opened = applied.state.events.filter((event) => event.type === 'round.opened');
    const contract = applied.state.events.filter(
      (event) => event.type === 'work.contract_recorded',
    );
    expect(opened).toHaveLength(1);
    expect(contract).toHaveLength(1);
    const contractId = contract[0]!.payload['contractId'];

    // round show 的契约分节读同一条事项级最新契约。
    const shown = buildRound(applied.state, itemId, { now: FIXED_START });
    expect(shown.open).not.toBeNull();
    expect(shown.contract.status).toBe('open');
    expect(shown.contract.contractId).toBe(contractId);
    expect(shown.contract.intent).toBe('排查登录');
    expect(shown.contract.stopConditions).toEqual(['验收通过', '需要人决策']);
    expect(shown.contract.assumptions).toEqual(['没有并发改动']);
    // 只写回合与契约事件：不写验收条件、不改状态 / 进度。
    expect(JSON.stringify(applied.state.items[itemId])).toBe(before);
  });

  it('契约是事项级最新事实：回合关闭后契约分节仍显示，且不是回合专属账本', () => {
    const svc = makeService('开局项目');
    const itemId = addNode(svc, svc.rootId, '登录事项', {
      criteria: [{ description: '能登录' }],
    });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    const pending = roundStart(svc.state, {
      item: itemId,
      intent: '排查登录',
      reason: '用户反馈',
      criteriaIds: [criterionId],
      stopConditions: ['验收通过'],
      now: FIXED_START,
    });
    for (const command of pending.commands) svc.dispatch(command);
    const contractId = buildRound(svc.state, itemId).contract.contractId;
    expect(contractId).not.toBeNull();

    svc.dispatch({
      type: 'close_round',
      itemId,
      summary: '本轮结束',
      reason: '收工',
    });
    const afterClose = buildRound(svc.state, itemId, { now: FIXED_START });
    expect(afterClose.open).toBeNull();
    // 契约没有 roundId，也不随回合关闭消失：它是最新事实，不是回合账本。
    expect(afterClose.contract.contractId).toBe(contractId);
    expect(afterClose.contract.status).toBe('open');
  });

  it('带契约时空参数 / 重复参数 / 不属于该事项的条件全部明确拒绝，且不生成命令', () => {
    const svc = makeService('开局项目');
    const itemId = addNode(svc, svc.rootId, '登录事项', {
      criteria: [{ description: '能登录' }],
    });
    const otherId = addNode(svc, svc.rootId, '别的项目', {
      criteria: [{ description: '别的条件' }],
    });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    const foreignCriterionId = svc.state.items[otherId]!.criteria[0]!.id;
    const base = { item: itemId, intent: '意图', reason: '原因', now: FIXED_START };
    const eventsBefore = svc.state.events.length;

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ criteriaIds: [] }, 'INVALID_ARGUMENT'],
      [{ criteriaIds: ['  '] }, 'INVALID_ARGUMENT'],
      [{ criteriaIds: [criterionId, criterionId] }, 'DUPLICATE'],
      [{ criteriaIds: [foreignCriterionId] }, 'NODE_NOT_FOUND'],
      [{ criteriaIds: [criterionId], stopConditions: [] }, 'INVALID_ARGUMENT'],
      [{ criteriaIds: [criterionId], stopConditions: ['  '] }, 'INVALID_ARGUMENT'],
      [{ criteriaIds: [criterionId], stopConditions: ['验收通过', '验收通过'] }, 'DUPLICATE'],
      [{ criteriaIds: [criterionId], stopConditions: ['验收通过'], assumptions: [''] }, 'INVALID_ARGUMENT'],
      [{ criteriaIds: [criterionId], stopConditions: ['验收通过'], assumptions: ['假设', '假设'] }, 'DUPLICATE'],
    ];
    for (const [extra, code] of cases) {
      expect(catchDomainError(() => roundStart(svc.state, { ...base, ...extra })).code).toBe(code);
    }
    expect(svc.state.events).toHaveLength(eventsBefore);
  });

  it('已有开放回合时再带契约参数：明确拒绝（契约不是回合专属，改用 work contract）', () => {
    const svc = makeService('开局项目');
    const itemId = addNode(svc, svc.rootId, '登录事项', {
      criteria: [{ description: '能登录' }],
    });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    open(svc, itemId, '原意图', '原原因');
    const eventsBefore = svc.state.events.length;

    const rejected = catchDomainError(() =>
      roundStart(svc.state, {
        item: itemId,
        intent: '原意图',
        reason: '原原因',
        criteriaIds: [criterionId],
        stopConditions: ['验收通过'],
        now: FIXED_START,
      }),
    );
    expect(rejected.code).toBe('INVALID_TRANSITION');
    expect(rejected.message).toContain('事项级');
    expect(svc.state.events).toHaveLength(eventsBefore);
  });
});
