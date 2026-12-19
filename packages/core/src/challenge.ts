/**
 * 反证记录协议 challenge/v1：把「对一条验收条件的反证尝试」变成可写、可读的事实。
 *
 * 原则：
 * - 挑战只来自 challenge.recorded 事件；挑战 id 即事件 id，不建实体表；
 * - 记录挑战只追加事件，不改事项状态、验收条件、证据或进度；
 * - method / outcome 是固定枚举；attempt 必填并进入投影；
 * - 按验收条件给出覆盖状态、计数与固定排序；unknown 不算通过；
 * - 本轮不把任何挑战当门禁，后续只对 refuted 追责；
 * - 坏 payload 跳过，不伪造默认值。
 */
import { DomainError } from './errors.js';
import type { ActorType, DomainEvent, ProjectState } from './types.js';

/** 反证投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const CHALLENGE_SCHEMA_VERSION = 'challenge/v1' as const;

/** challenge.recorded 事件类型；与 DomainEventType 保持一致。 */
export const CHALLENGE_RECORDED_EVENT_TYPE = 'challenge.recorded' as const;

/** 合法的反证方法；顺序即界面展示顺序。 */
export const CHALLENGE_METHODS = [
  'counterexample',
  'test',
  'inspection',
  'question',
] as const;

export type ChallengeMethod = (typeof CHALLENGE_METHODS)[number];

/** 合法的反证结论；顺序即界面展示顺序。unknown 不算通过。 */
export const CHALLENGE_OUTCOMES = ['refuted', 'survived', 'unknown'] as const;

export type ChallengeOutcome = (typeof CHALLENGE_OUTCOMES)[number];

/** 尝试描述去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const CHALLENGE_ATTEMPT_MAX_LENGTH = 2000;

/** 记录原因去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const CHALLENGE_REASON_MAX_LENGTH = 2000;

/** 单次挑战最多引用的证据数；命令层与 schema 校验共用同一口径。 */
export const CHALLENGE_EVIDENCE_LIMIT = 20;

/** method 是否是枚举值；用于命令层与投影统一收口。 */
export function isChallengeMethod(value: unknown): value is ChallengeMethod {
  return (
    typeof value === 'string' && (CHALLENGE_METHODS as readonly string[]).includes(value)
  );
}

/** outcome 是否是枚举值；用于命令层与投影统一收口。 */
export function isChallengeOutcome(value: unknown): value is ChallengeOutcome {
  return (
    typeof value === 'string' && (CHALLENGE_OUTCOMES as readonly string[]).includes(value)
  );
}

/** 一条反证尝试事实：事件 payload + 事件元信息。 */
export interface ChallengeRecord {
  /** 挑战 id 即事件 id，不建实体表。 */
  challengeId: string;
  itemId: string;
  criterionId: string;
  method: ChallengeMethod;
  outcome: ChallengeOutcome;
  attempt: string;
  reason: string;
  evidenceIds: string[];
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

/** 按固定 outcome 的计数。 */
export interface ChallengeOutcomeCounts {
  refuted: number;
  survived: number;
  unknown: number;
}

/** 验收条件的覆盖状态：未挑战 / 最新一次挑战结论。 */
export type ChallengeCriterionStatus = 'unrecorded' | ChallengeOutcome;

/** 一条验收条件的覆盖状态、最新结论与全部历史。 */
export interface ChallengeCriterionCoverage {
  criterionId: string;
  /** 当前条件描述；条件已不存在时为 null。 */
  description: string | null;
  /** 当前是否必需；条件已不存在时为 null。 */
  required: boolean | null;
  /** 最新一次挑战的 outcome；没有挑战为 unrecorded，unknown 不算通过。 */
  status: ChallengeCriterionStatus;
  latest: ChallengeRecord | null;
  /** 全部历史，旧 → 新（revision / 事件顺序）。 */
  history: ChallengeRecord[];
  /** 该条件全部尝试按 outcome 计数，保留历史不回退。 */
  counts: ChallengeOutcomeCounts;
}

/** 反证投影的全局计数。 */
export interface ChallengeCounts {
  /** 全部挑战尝试数。 */
  total: number;
  /** 全部尝试按 outcome 计数。 */
  refuted: number;
  survived: number;
  unknown: number;
  /** 全部尝试按 method 计数。 */
  byMethod: Record<ChallengeMethod, number>;
  /** 当前事项的验收条件数。 */
  criteria: number;
  /** 还没有任何挑战记录的条件数。 */
  unrecorded: number;
}

/** challenge/v1 固定输出。 */
export interface ChallengeProjection {
  schemaVersion: typeof CHALLENGE_SCHEMA_VERSION;
  projectId: string;
  itemId: string;
  revision: number;
  /** 全部挑战事实，旧 → 新（revision / 事件顺序）。 */
  entries: ChallengeRecord[];
  /** 按事项当前条件顺序；历史条件已不存在时追加在末尾并按 id 排序。 */
  criteria: ChallengeCriterionCoverage[];
  counts: ChallengeCounts;
}

function nonEmptyText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length === 0 ? null : text;
}

function evidenceIdsOf(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const raw of value) {
    const id = nonEmptyText(raw);
    if (id === null) return null;
    result.push(id);
  }
  return result;
}

/**
 * 解析单条 challenge.recorded；不是该类型或关键字段损坏时返回 null（整条跳过）。
 * challengeId 直接取事件 id，不读取或回填额外 id 字段。
 */
export function challengeRecordOfEvent(event: DomainEvent): ChallengeRecord | null {
  if (event === null || typeof event !== 'object') return null;
  if (event.type !== CHALLENGE_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const itemId = nonEmptyText(payload['itemId']);
  const criterionId = nonEmptyText(payload['criterionId']);
  const method = payload['method'];
  const outcome = payload['outcome'];
  const attempt = nonEmptyText(payload['attempt']);
  const reason = nonEmptyText(payload['reason']);
  const evidenceIds = evidenceIdsOf(payload['evidenceIds']);
  if (
    itemId === null ||
    criterionId === null ||
    !isChallengeMethod(method) ||
    !isChallengeOutcome(outcome) ||
    attempt === null ||
    reason === null ||
    evidenceIds === null
  ) {
    return null;
  }
  return {
    challengeId: typeof event.eventId === 'string' ? event.eventId : '',
    itemId,
    criterionId,
    method,
    outcome,
    attempt,
    reason,
    evidenceIds,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function emptyOutcomeCounts(): ChallengeOutcomeCounts {
  return { refuted: 0, survived: 0, unknown: 0 };
}

function historyCounts(history: readonly ChallengeRecord[]): ChallengeOutcomeCounts {
  const counts = emptyOutcomeCounts();
  for (const record of history) counts[record.outcome] += 1;
  return counts;
}

function coverageOf(
  criterionId: string,
  description: string | null,
  required: boolean | null,
  history: readonly ChallengeRecord[],
): ChallengeCriterionCoverage {
  const latest = history.at(-1) ?? null;
  return {
    criterionId,
    description,
    required,
    status: latest?.outcome ?? 'unrecorded',
    latest,
    history: [...history],
    counts: historyCounts(history),
  };
}

/**
 * 构建 challenge/v1 投影。
 *
 * 纯函数、只读：
 * - 只读本项目事件流与事项当前状态，不修改 state、不产生事件、不改 revision；
 * - 条件按事项当前顺序输出，保证同一 revision 输出稳定；
 * - 最新一次挑战决定条件覆盖状态，全部历史保留并按 outcome 计数；
 * - unknown 只显示为 unknown，绝不折算为通过；
 * - 坏 payload 跳过；事项不存在或已删除直接抛 DomainError。
 */
export function buildChallenge(state: ProjectState, itemId: string): ChallengeProjection {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }

  const events = Array.isArray(state.events) ? state.events : [];
  const indexed: Array<{ record: ChallengeRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event === null || typeof event !== 'object') return;
    if (event.projectId !== state.project.id) return;
    const record = challengeRecordOfEvent(event);
    if (record === null || record.itemId !== item.id) return;
    indexed.push({ record, index });
  });
  indexed.sort(
    (left, right) =>
      left.record.projectRevision - right.record.projectRevision || left.index - right.index,
  );
  const entries = indexed.map((entry) => entry.record);
  const histories = new Map<string, ChallengeRecord[]>();
  for (const record of entries) {
    const list = histories.get(record.criterionId) ?? [];
    list.push(record);
    histories.set(record.criterionId, list);
  }

  const criteria: ChallengeCriterionCoverage[] = [];
  const seenCriteria = new Set<string>();
  for (const criterion of item.criteria) {
    seenCriteria.add(criterion.id);
    criteria.push(
      coverageOf(
        criterion.id,
        criterion.description,
        criterion.required,
        histories.get(criterion.id) ?? [],
      ),
    );
  }
  const orphanIds = [...histories.keys()].filter((id) => !seenCriteria.has(id)).sort(compareText);
  for (const criterionId of orphanIds) {
    criteria.push(coverageOf(criterionId, null, null, histories.get(criterionId) ?? []));
  }

  const totals = emptyOutcomeCounts();
  const byMethod: Record<ChallengeMethod, number> = {
    counterexample: 0,
    test: 0,
    inspection: 0,
    question: 0,
  };
  for (const record of entries) {
    totals[record.outcome] += 1;
    byMethod[record.method] += 1;
  }

  return {
    schemaVersion: CHALLENGE_SCHEMA_VERSION,
    projectId: state.project.id,
    itemId: item.id,
    revision: state.project.revision,
    entries,
    criteria,
    counts: {
      total: entries.length,
      refuted: totals.refuted,
      survived: totals.survived,
      unknown: totals.unknown,
      byMethod,
      criteria: criteria.length,
      unrecorded: criteria.filter((entry) => entry.status === 'unrecorded').length,
    },
  };
}
