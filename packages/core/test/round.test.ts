import { describe, expect, it } from 'vitest';
import {
  ROUND_FACT_EVENT_TYPES,
  ROUND_SCHEMA_VERSION,
  buildRound,
  openRoundOf,
  projectRounds,
  type DomainEvent,
  type DomainEventType,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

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
});
