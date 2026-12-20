/**
 * 回合协议 round/v1：显式工作会话的身份、边界与生命周期。
 *
 * 原则：
 * - 回合只来自 round.opened / round.closed 事件，不建实体表；
 * - 一轮由 roundId 配对：open 建立窗口，close 固定窗口，不重开；
 * - 同一事项同时最多一个开放回合（命令层拒绝重复 open）；
 * - 窗口内只统计固定事实事件（ROUND_FACT_EVENT_TYPES），按固定顺序输出，零也保留；
 * - 只读投影：不改事项状态、验收条件、证据或进度；
 * - 坏 payload 跳过，不伪造默认值；事件序列自相矛盾时 Fail Fast。
 *
 * 与 thread/v1 的边界：thread 的回合是从工作事件派生的审计轨迹；
 * 这里是显式声明的工作会话。两者不合并、不互相替代。
 */
import { DomainError } from './errors.js';
import type {
  DomainEvent,
  ProjectState,
  RoundClosedPayload,
  RoundOpenedPayload,
} from './types.js';

/** 回合投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const ROUND_SCHEMA_VERSION = 'round/v1' as const;

/** round.opened 事件类型；与 DomainEventType 保持一致。 */
export const ROUND_OPENED_EVENT_TYPE = 'round.opened' as const;

/** round.closed 事件类型；与 DomainEventType 保持一致。 */
export const ROUND_CLOSED_EVENT_TYPE = 'round.closed' as const;

/** 意图去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const ROUND_INTENT_MAX_LENGTH = 2000;

/** 开启 / 关闭原因去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const ROUND_REASON_MAX_LENGTH = 2000;

/** 收尾摘要去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const ROUND_SUMMARY_MAX_LENGTH = 2000;

/**
 * 窗口内计数的固定事实事件；一旦发布只能追加。
 *
 * 只统计 nodeId 指向该事项的事件，避免跨事项串账。
 * 不在这个列表里的事件不计数，也不影响窗口边界。
 */
export const ROUND_FACT_EVENT_TYPES = [
  'progress_record.added',
  'evidence.submitted',
  'criterion.checked',
  'challenge.recorded',
  'verification.recorded',
  'review.recorded',
] as const;

export type RoundFactEventType = (typeof ROUND_FACT_EVENT_TYPES)[number];

/** 一条固定事实的计数；零也保留，保证输出形状稳定。 */
export interface RoundFactCount {
  type: RoundFactEventType;
  count: number;
}

/**
 * 回合窗口：按事件顺序左开右闭 (open 之后, close 之前]；
 * 开放回合的终点是当前事件流末尾，会随新事件增长。
 */
export interface RoundWindow {
  /** 开启事件所在 revision。 */
  fromRevision: number;
  /** 关闭事件所在 revision；开放回合为当前项目 revision。 */
  toRevision: number;
  /** 窗口是否已随 close 固定。 */
  closed: boolean;
  facts: RoundFactCount[];
  total: number;
}

/** 关闭事实：摘要与原因一旦写入就不再变化。 */
export interface RoundCloseRecord {
  summary: string;
  reason: string;
  closedEventId: string;
  closedRevision: number;
  closedAt: string;
}

/** 一轮的可读投影：开启事实 + 可选的关闭事实 + 窗口计数。 */
export interface RoundRecord {
  roundId: string;
  itemId: string;
  intent: string;
  reason: string;
  openedEventId: string;
  openedRevision: number;
  openedAt: string;
  close: RoundCloseRecord | null;
  window: RoundWindow;
}

/** 单个事项的回合投影：当前开放回合、最近关闭回合与关闭总数。 */
export interface RoundProjection {
  schemaVersion: 'round/v1';
  itemId: string;
  itemName: string;
  revision: number;
  open: RoundRecord | null;
  latestClosed: RoundRecord | null;
  closedCount: number;
}

interface MutableRound {
  roundId: string;
  itemId: string;
  intent: string;
  reason: string;
  openedEventId: string;
  openedRevision: number;
  openedAt: string;
  openedIndex: number;
  closedIndex: number | null;
  close: RoundCloseRecord | null;
}

function nonEmpty(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length === 0 ? null : text;
}

function parseOpened(event: DomainEvent): RoundOpenedPayload | null {
  const payload = event.payload ?? {};
  const roundId = nonEmpty(payload['roundId']);
  const itemId = nonEmpty(payload['itemId']);
  const intent = nonEmpty(payload['intent']);
  const reason = nonEmpty(payload['reason']);
  if (roundId === null || itemId === null || intent === null || reason === null) return null;
  return { roundId, itemId, intent, reason };
}

function parseClosed(event: DomainEvent): RoundClosedPayload | null {
  const payload = event.payload ?? {};
  const roundId = nonEmpty(payload['roundId']);
  const itemId = nonEmpty(payload['itemId']);
  const summary = nonEmpty(payload['summary']);
  const reason = nonEmpty(payload['reason']);
  if (roundId === null || itemId === null || summary === null || reason === null) return null;
  return { roundId, itemId, summary, reason };
}

/** 窗口内固定事实计数：按事件顺序切窗口，输出恒为固定顺序且包含零。 */
function countFacts(
  events: readonly DomainEvent[],
  itemId: string,
  fromIndex: number,
  toIndex: number,
): { facts: RoundFactCount[]; total: number } {
  const counts = new Map<RoundFactEventType, number>(
    ROUND_FACT_EVENT_TYPES.map((type) => [type, 0]),
  );
  for (let index = fromIndex + 1; index < toIndex; index += 1) {
    const event = events[index]!;
    if (event.nodeId !== itemId) continue;
    if (!(ROUND_FACT_EVENT_TYPES as readonly string[]).includes(event.type)) continue;
    const type = event.type as RoundFactEventType;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const facts = ROUND_FACT_EVENT_TYPES.map((type) => ({ type, count: counts.get(type) ?? 0 }));
  return { facts, total: facts.reduce((sum, fact) => sum + fact.count, 0) };
}

function toRecord(
  state: ProjectState,
  round: MutableRound,
  events: readonly DomainEvent[],
): RoundRecord {
  const toIndex = round.closedIndex ?? events.length;
  const toRevision = round.close?.closedRevision ?? state.project.revision;
  const counted = countFacts(events, round.itemId, round.openedIndex, toIndex);
  return {
    roundId: round.roundId,
    itemId: round.itemId,
    intent: round.intent,
    reason: round.reason,
    openedEventId: round.openedEventId,
    openedRevision: round.openedRevision,
    openedAt: round.openedAt,
    close: round.close,
    window: {
      fromRevision: round.openedRevision,
      toRevision,
      closed: round.close !== null,
      facts: counted.facts,
      total: counted.total,
    },
  };
}

/**
 * 按事件顺序投影一个事项的全部回合。
 *
 * - 无法解析的 payload 跳过，不伪造默认值；
 * - 同一 roundId 重复打开 / 重复关闭、关闭不存在的回合、同一事项多个开放回合
 *   都是自相矛盾的事件流，直接抛 INVARIANT_VIOLATION（命令层本应阻止）。
 */
export function projectRounds(state: ProjectState, itemId: string): RoundRecord[] {
  const events = state.events;
  const byId = new Map<string, MutableRound>();
  const order: MutableRound[] = [];

  events.forEach((event, index) => {
    if (event.type === ROUND_OPENED_EVENT_TYPE) {
      const payload = parseOpened(event);
      if (payload === null || payload.itemId !== itemId) return;
      if (byId.has(payload.roundId)) {
        throw new DomainError('INVARIANT_VIOLATION', `回合重复打开：${payload.roundId}`, {
          itemId,
          roundId: payload.roundId,
          eventId: event.eventId,
        });
      }
      const round: MutableRound = {
        roundId: payload.roundId,
        itemId: payload.itemId,
        intent: payload.intent,
        reason: payload.reason,
        openedEventId: event.eventId,
        openedRevision: event.projectRevision,
        openedAt: event.occurredAt,
        openedIndex: index,
        closedIndex: null,
        close: null,
      };
      byId.set(round.roundId, round);
      order.push(round);
      return;
    }
    if (event.type === ROUND_CLOSED_EVENT_TYPE) {
      const payload = parseClosed(event);
      if (payload === null || payload.itemId !== itemId) return;
      const round = byId.get(payload.roundId);
      if (round === undefined) {
        throw new DomainError('INVARIANT_VIOLATION', `回合关闭缺少对应的打开事件：${payload.roundId}`, {
          itemId,
          roundId: payload.roundId,
          eventId: event.eventId,
        });
      }
      if (round.close !== null) {
        throw new DomainError('INVARIANT_VIOLATION', `回合重复关闭：${payload.roundId}`, {
          itemId,
          roundId: payload.roundId,
          eventId: event.eventId,
        });
      }
      round.closedIndex = index;
      round.close = {
        summary: payload.summary,
        reason: payload.reason,
        closedEventId: event.eventId,
        closedRevision: event.projectRevision,
        closedAt: event.occurredAt,
      };
    }
  });

  const stillOpen = order.filter((round) => round.close === null);
  if (stillOpen.length > 1) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `同一事项存在多个开放回合：${stillOpen.map((round) => round.roundId).join(' / ')}`,
      { itemId, roundIds: stillOpen.map((round) => round.roundId) },
    );
  }

  return order.map((round) => toRecord(state, round, events));
}

/** 当前开放回合；没有时为 null。事件流矛盾时与 projectRounds 一样 Fail Fast。 */
export function openRoundOf(state: ProjectState, itemId: string): RoundRecord | null {
  return projectRounds(state, itemId).find((round) => round.close === null) ?? null;
}

/** 单个事项的回合投影；事项不存在或已删除时抛 NODE_NOT_FOUND。 */
export function buildRound(state: ProjectState, itemId: string): RoundProjection {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }
  const rounds = projectRounds(state, itemId);
  const closed = rounds.filter((round) => round.close !== null);
  return {
    schemaVersion: ROUND_SCHEMA_VERSION,
    itemId,
    itemName: item.name,
    revision: state.project.revision,
    open: rounds.find((round) => round.close === null) ?? null,
    latestClosed: closed.at(-1) ?? null,
    closedCount: closed.length,
  };
}
