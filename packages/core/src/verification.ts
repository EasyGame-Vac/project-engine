/**
 * 验证记录协议 verification/v1：把「完成主张」与「对它的尝试」放在同一张台账上。
 *
 * 原则：
 * - 验证只来自 verification.recorded 事件；验证 id 即事件 id，不建实体表；
 * - 每次尝试都绑定记录时的「主张基线」（最新证据 / 检查 / 改动 / 审查）与独立性快照；
 * - 记录验证只追加事件，不改事项状态、验收条件、证据或进度；
 * - method / outcome 与 challenge 同口径；unknown 不算通过；
 * - 投影按条件给出基线、历次尝试、状态、固定 hint、计数与截断；
 * - 全部 hint 都是启发式；验证投影本身不做门禁，未解决的反驳由 reconcile/v1
 *   作为 blocking 偏差消费，交付审查只做 warning 提醒，人可以 ack 留下接受理由。
 */
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { REVIEW_COMPLETENESS_EVENT_TYPES, type ReviewIndependence } from './review.js';
import type {
  ActorType,
  DomainEvent,
  DomainEventType,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
} from './types.js';

/** 验证台账的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const VERIFICATION_SCHEMA_VERSION = 'verification/v1' as const;

/** verification.recorded 事件类型；与 DomainEventType 保持一致。 */
export const VERIFICATION_RECORDED_EVENT_TYPE = 'verification.recorded' as const;

/** 合法的验证方法；与 challenge 同口径，顺序即界面展示顺序。 */
export const VERIFICATION_METHODS = [
  'counterexample',
  'test',
  'inspection',
  'question',
] as const;

export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];

/** 合法的验证结论；与 challenge 同口径，unknown 不算通过。 */
export const VERIFICATION_OUTCOMES = ['refuted', 'survived', 'unknown'] as const;

export type VerificationOutcome = (typeof VERIFICATION_OUTCOMES)[number];

/** 尝试描述去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const VERIFICATION_ATTEMPT_MAX_LENGTH = 2000;

/** 记录原因去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const VERIFICATION_REASON_MAX_LENGTH = 2000;

/** 单次验证最多引用的证据数；命令层与 schema 校验共用同一口径。 */
export const VERIFICATION_EVIDENCE_LIMIT = 20;

/** 每个条件在投影里保留的最近尝试数；更早的历史只进入计数。 */
export const VERIFICATION_HISTORY_LIMIT = 20;

/** method 是否是枚举值；用于命令层与投影统一收口。 */
export function isVerificationMethod(value: unknown): value is VerificationMethod {
  return (
    typeof value === 'string' && (VERIFICATION_METHODS as readonly string[]).includes(value)
  );
}

/** outcome 是否是枚举值；用于命令层与投影统一收口。 */
export function isVerificationOutcome(value: unknown): value is VerificationOutcome {
  return (
    typeof value === 'string' && (VERIFICATION_OUTCOMES as readonly string[]).includes(value)
  );
}

// ---------------------------------------------------------------------------
// 主张基线：最新证据 / 检查 / 改动 / 审查
// ---------------------------------------------------------------------------

/** 主张基线的四类来源；顺序即来源契约顺序。 */
export const VERIFICATION_CLAIM_KINDS = ['evidence', 'check', 'change', 'review'] as const;

export type VerificationClaimKind = (typeof VERIFICATION_CLAIM_KINDS)[number];

/** 每类来源对应的事件类型；只读这些事件，不读验证本身。 */
export const VERIFICATION_CLAIM_EVENT_TYPES: Record<VerificationClaimKind, DomainEventType> = {
  evidence: 'evidence.submitted',
  check: 'criterion.checked',
  change: 'change.recorded',
  review: 'review.recorded',
};

/** 一条主张基线事件：来源、事件 id、revision、actor 与时间。 */
export interface VerificationClaimEvent {
  kind: VerificationClaimKind;
  eventId: string;
  revision: number;
  actorId: string;
  occurredAt: string;
}

/**
 * 一条验收条件当前的主张基线。
 *
 * evidence / check 按条件归属；change / review 是事项级事实，对该事项所有条件相同。
 * 没有任何主张事件时 revision / eventId 为 null，不伪造基线。
 */
export interface VerificationClaimBaseline {
  evidence: VerificationClaimEvent | null;
  check: VerificationClaimEvent | null;
  change: VerificationClaimEvent | null;
  review: VerificationClaimEvent | null;
  /** 四类来源中最新事件的 revision；没有主张事件时为 null。 */
  revision: number | null;
  /** 四类来源中最新事件的 id；没有主张事件时为 null。 */
  eventId: string | null;
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') {
    const text = value.trim();
    return text.length === 0 ? null : text;
  }
  return null;
}

function integerOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** 独立性：只认已知值；缺失 / 非法（含旧事件）一律 unknown，不猜。 */
function independenceOf(value: unknown): ReviewIndependence {
  return value === 'self' || value === 'independent' ? value : 'unknown';
}

function claimKindOf(event: DomainEvent): VerificationClaimKind | null {
  switch (event.type) {
    case 'evidence.submitted':
      return 'evidence';
    case 'criterion.checked':
      return 'check';
    case 'change.recorded':
      return 'change';
    case 'review.recorded':
      return 'review';
    default:
      return null;
  }
}

/** 证据事件关联的条件 id：兼容 criteriaSatisfied / criterionIds 与当前证据表。 */
function evidenceCriteriaOf(event: DomainEvent, item: ItemRecord): string[] {
  const payload = event.payload ?? {};
  const ids = new Set<string>();
  for (const key of ['criteriaSatisfied', 'criterionIds']) {
    const value = payload[key];
    if (!Array.isArray(value)) continue;
    for (const raw of value) {
      const id = textOf(raw);
      if (id !== null) ids.add(id);
    }
  }
  const evidenceId = textOf(payload['evidenceId']);
  if (evidenceId !== null) {
    const evidence = item.evidence.find((entry) => entry.id === evidenceId);
    for (const id of evidence?.criterionIds ?? []) ids.add(id);
  }
  return [...ids];
}

function claimEventOf(
  state: ProjectState,
  item: ItemRecord,
  criterionId: string,
): VerificationClaimBaseline {
  const latest: Partial<
    Record<VerificationClaimKind, { event: DomainEvent; index: number }>
  > = {};
  const events = Array.isArray(state.events) ? state.events : [];
  events.forEach((event, index) => {
    if (event === null || typeof event !== 'object') return;
    if (event.projectId !== state.project.id) return;
    if (event.nodeId !== item.id) return;
    const kind = claimKindOf(event);
    if (kind === null) return;
    if (kind === 'evidence' && !evidenceCriteriaOf(event, item).includes(criterionId)) return;
    if (kind === 'check' && textOf(event.payload?.['criterionId']) !== criterionId) return;
    const current = latest[kind];
    if (
      current === undefined ||
      event.projectRevision > current.event.projectRevision ||
      (event.projectRevision === current.event.projectRevision && index > current.index)
    ) {
      latest[kind] = { event, index };
    }
  });

  const claim = (kind: VerificationClaimKind): VerificationClaimEvent | null => {
    const entry = latest[kind];
    if (entry === undefined) return null;
    return {
      kind,
      eventId: entry.event.eventId,
      revision: entry.event.projectRevision,
      actorId: entry.event.actorId,
      occurredAt: entry.event.occurredAt,
    };
  };
  const evidence = claim('evidence');
  const check = claim('check');
  const change = claim('change');
  const review = claim('review');
  let revision: number | null = null;
  let eventId: string | null = null;
  for (const entry of [evidence, check, change, review]) {
    if (entry === null) continue;
    if (revision === null || entry.revision > revision) {
      revision = entry.revision;
      eventId = entry.eventId;
    }
  }
  return { evidence, check, change, review, revision, eventId };
}

/**
 * 一条验收条件当前的主张基线；事项不存在 / 已删除直接抛 DomainError。
 *
 * 纯函数、只读：不修改 state、不产生事件。
 */
export function verificationClaimBaseline(
  state: ProjectState,
  itemId: string,
  criterionId: string,
): VerificationClaimBaseline {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }
  return claimEventOf(state, item, criterionId);
}

/** 一条验收条件当前主张基线的 revision；没有主张事件时为 null。 */
export function verificationClaimRevision(
  state: ProjectState,
  itemId: string,
  criterionId: string,
): number | null {
  return verificationClaimBaseline(state, itemId, criterionId).revision;
}

// ---------------------------------------------------------------------------
// 独立性：复用 review.ts 的完成性事件口径，不修改 review.ts
// ---------------------------------------------------------------------------

/** 独立性的派生结果：快照进验证事件，也可从事件流重算。 */
export interface VerificationIndependenceBasis {
  independence: ReviewIndependence;
  basisEventId: string | null;
  basisActorId: string | null;
}

/**
 * 由事件流计算验证独立性：与该事项此前最近一条完成性事件的 actor 比较。
 *
 * 完成性事件口径直接复用 REVIEW_COMPLETENESS_EVENT_TYPES；
 * 纯函数、只读：按 projectRevision（再按 eventId）取最新，不依赖事件数组顺序；
 * 没有完成性事件，或任一 actor 为空时无法判断，返回 unknown，不猜测。
 */
export function verificationIndependenceFor(
  state: ProjectState,
  itemId: string,
  verifierId: string,
): VerificationIndependenceBasis {
  let latest: DomainEvent | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (event.nodeId !== itemId) continue;
    if (!REVIEW_COMPLETENESS_EVENT_TYPES.includes(event.type)) continue;
    if (
      latest === null ||
      event.projectRevision > latest.projectRevision ||
      (event.projectRevision === latest.projectRevision && event.eventId > latest.eventId)
    ) {
      latest = event;
    }
  }
  if (latest === null) {
    return { independence: 'unknown', basisEventId: null, basisActorId: null };
  }
  const basisActor = latest.actorId.trim();
  const verifier = verifierId.trim();
  return {
    independence:
      basisActor.length === 0 || verifier.length === 0
        ? 'unknown'
        : basisActor === verifier
          ? 'self'
          : 'independent',
    basisEventId: latest.eventId,
    basisActorId: basisActor.length === 0 ? null : latest.actorId,
  };
}

// ---------------------------------------------------------------------------
// verification.recorded：事件 payload 与投影
// ---------------------------------------------------------------------------

/** 一条验证尝试事实：事件 payload + 事件元信息。 */
export interface VerificationRecord {
  /** 验证 id 即事件 id，不建实体表。 */
  verificationId: string;
  itemId: string;
  criterionId: string;
  method: VerificationMethod;
  outcome: VerificationOutcome;
  attempt: string;
  reason: string;
  evidenceIds: string[];
  /** 记录时的主张基线 revision；没有主张事件时为 null。 */
  claimRevision: number | null;
  /** 记录时的事项 version；旧事件缺失时为 null。 */
  itemVersion: number | null;
  /** 独立性比较所依据的完成性事件；没有可比较事件时为 null。 */
  basisEventId: string | null;
  /** 该完成性事件的操作者；没有可比较事件时为 null。 */
  basisActorId: string | null;
  /** 独立性快照；旧事件或无法判断时为 unknown。 */
  independence: ReviewIndependence;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

function evidenceIdsOf(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const raw of value) {
    const id = textOf(raw);
    if (id === null) return null;
    result.push(id);
  }
  return result;
}

/**
 * 解析单条 verification.recorded；不是该类型或关键字段损坏时返回 null（整条跳过）。
 *
 * 验证内容字段严格解析；基线 / 独立性快照缺失或非法时读回 null / unknown，
 * 兼容旧事件，绝不伪造默认值。verificationId 直接取事件 id。
 */
export function verificationRecordOfEvent(event: DomainEvent): VerificationRecord | null {
  if (event === null || typeof event !== 'object') return null;
  if (event.type !== VERIFICATION_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const itemId = textOf(payload['itemId']);
  const criterionId = textOf(payload['criterionId']);
  const method = payload['method'];
  const outcome = payload['outcome'];
  const attempt = textOf(payload['attempt']);
  const reason = textOf(payload['reason']);
  const evidenceIds = evidenceIdsOf(payload['evidenceIds']);
  if (
    itemId === null ||
    criterionId === null ||
    !isVerificationMethod(method) ||
    !isVerificationOutcome(outcome) ||
    attempt === null ||
    reason === null ||
    evidenceIds === null
  ) {
    return null;
  }
  return {
    verificationId: typeof event.eventId === 'string' ? event.eventId : '',
    itemId,
    criterionId,
    method,
    outcome,
    attempt,
    reason,
    evidenceIds,
    claimRevision: integerOf(payload['claimRevision']),
    itemVersion: integerOf(payload['itemVersion']),
    basisEventId: textOf(payload['basisEventId']),
    basisActorId: textOf(payload['basisActorId']),
    independence: independenceOf(payload['independence']),
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/** 投影里的一次尝试：在事实之上补陈旧判定。 */
export interface VerificationAttempt {
  verificationId: string;
  eventId: string;
  criterionId: string;
  actorId: string;
  actorType: ActorType;
  method: VerificationMethod;
  outcome: VerificationOutcome;
  attempt: string;
  reason: string;
  evidenceIds: string[];
  /** 记录时绑定的事件主张基线 revision；旧事件缺失时为 null。 */
  basisRevision: number | null;
  /** 独立性快照；旧事件或无法判断时为 unknown。 */
  independence: ReviewIndependence;
  basisEventId: string | null;
  basisActorId: string | null;
  /** 记录时的事项 version；旧事件缺失时为 null。 */
  itemVersion: number | null;
  projectRevision: number;
  recordedAt: string;
  /** 该尝试绑定之后又出现更新的主张事件（或无法证明绑定的是当前基线）。 */
  stale: boolean;
}

/**
 * 一条主张的验证状态：只看最新一次尝试的结论与独立性。
 *
 * - unattempted：还没有任何尝试；
 * - self_survived：最新尝试 survived，且操作者与最近完成性事件相同；
 * - independently_survived：最新尝试 survived，且操作者不同；
 * - survived_unknown_actor：最新尝试 survived，但无法比较操作者；
 * - refuted：最新尝试 refuted；
 * - unknown_outcome：最新尝试 unknown（未知不算通过）。
 *
 * stale 不改变状态，单独标在尝试与 hint 上：状态回答「最近一次尝试得出什么」，
 * hint 回答「它是否仍绑定当前主张」。
 */
export type VerificationStatus =
  | 'unattempted'
  | 'self_survived'
  | 'independently_survived'
  | 'survived_unknown_actor'
  | 'refuted'
  | 'unknown_outcome';

/** 按固定 outcome 的计数。 */
export interface VerificationOutcomeCounts {
  refuted: number;
  survived: number;
  unknown: number;
}

/**
 * 验证提示码的固定顺序；输出始终按此排序。
 *
 * - no_attempt：该条件还没有任何验证尝试；
 * - refuted_outcome：最新一次尝试结论为 refuted；
 * - unknown_outcome：最新一次尝试结论为 unknown（未知不算通过）；
 * - self_attempt：最新 survived 由同一操作者自证；
 * - unknown_actor：最新 survived 无法判断操作者独立性；
 * - stale_attempt：最新尝试早于当前主张基线；
 * - refuted_unresolved：最近一次 survived 之后仍有未解决的 refuted。
 *
 * 提示是启发式的，不是审查结论，也不进入任何门禁。
 */
export const VERIFICATION_HINT_CODES = [
  'no_attempt',
  'refuted_outcome',
  'unknown_outcome',
  'self_attempt',
  'unknown_actor',
  'stale_attempt',
  'refuted_unresolved',
] as const;

export type VerificationHintCode = (typeof VERIFICATION_HINT_CODES)[number];

/** 截断元信息：完整数、保留数、上限与是否截断。 */
export interface VerificationTruncation {
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

/** 一条验收条件的验证台账。 */
export interface VerificationCriterionLedger {
  criterionId: string;
  /** 当前条件描述；条件已不存在时为 null。 */
  description: string | null;
  /** 当前是否必需；条件已不存在时为 null。 */
  required: boolean | null;
  /** 当前主张基线：最新证据 / 检查 / 改动 / 审查。 */
  baseline: VerificationClaimBaseline;
  status: VerificationStatus;
  latest: VerificationAttempt | null;
  /** 最近 VERIFICATION_HISTORY_LIMIT 次尝试，旧 → 新；更早的只进入计数。 */
  attempts: VerificationAttempt[];
  truncation: VerificationTruncation;
  /** 该条件全部尝试按 outcome 计数，保留历史不回退。 */
  counts: VerificationOutcomeCounts;
  /** 最近一次 survived 之后仍有 refuted。 */
  refutedUnresolved: boolean;
  /** 固定顺序的提示码；没有尝试时只有 no_attempt。 */
  hints: VerificationHintCode[];
  /** 恒为 true：启发式提示，不是审查结论。 */
  heuristic: true;
}

/** 未解决的反证，在台账里单列。 */
export interface VerificationUnresolvedRefutation {
  criterionId: string;
  verificationId: string;
  projectRevision: number;
  recordedAt: string;
  attempt: string;
}

/** 验证台账的全局计数。 */
export interface VerificationCounts {
  /** 全部验证尝试数。 */
  total: number;
  /** 全部尝试按 outcome 计数。 */
  refuted: number;
  survived: number;
  unknown: number;
  /** 全部尝试按 method 计数。 */
  byMethod: Record<VerificationMethod, number>;
  /** 当前事项的验收条件数。 */
  criteria: number;
  /** 还没有任何尝试的条件数。 */
  unattempted: number;
  /** 条件状态计数。 */
  selfSurvived: number;
  independentlySurvived: number;
  survivedUnknownActor: number;
  refutedUnresolved: number;
  /** 最新尝试已陈旧的条件数。 */
  stale: number;
  /** 历史被截断的条件数。 */
  truncated: number;
}

/** verification/v1 固定输出。 */
export interface VerificationProjection {
  schemaVersion: typeof VERIFICATION_SCHEMA_VERSION;
  projectId: string;
  itemId: string;
  itemStatus: LifecycleStatus;
  itemVersion: number;
  revision: number;
  /** 按事项当前条件顺序；历史条件已不存在时追加在末尾并按 id 排序。 */
  criteria: VerificationCriterionLedger[];
  counts: VerificationCounts;
  /** 未解决的反证，按条件顺序单列。 */
  unresolved: VerificationUnresolvedRefutation[];
  /** 是否有任何条件的历史被截断。 */
  truncated: boolean;
  /** 恒为 true：全部 hint 都是启发式。 */
  heuristic: true;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function emptyOutcomeCounts(): VerificationOutcomeCounts {
  return { refuted: 0, survived: 0, unknown: 0 };
}

function historyCounts(history: readonly VerificationRecord[]): VerificationOutcomeCounts {
  const counts = emptyOutcomeCounts();
  for (const record of history) counts[record.outcome] += 1;
  return counts;
}

function statusOf(latest: VerificationRecord | null): VerificationStatus {
  if (latest === null) return 'unattempted';
  if (latest.outcome === 'refuted') return 'refuted';
  if (latest.outcome === 'unknown') return 'unknown_outcome';
  if (latest.independence === 'self') return 'self_survived';
  if (latest.independence === 'independent') return 'independently_survived';
  return 'survived_unknown_actor';
}

/**
 * 未解决的反证：按历史顺序扫描，refuted 置为未解决，survived 清除，unknown 不改变。
 * 「refuted → unknown」仍未解决，「refuted → survived」才算解决。
 */
function unresolvedRefutationOf(
  history: readonly VerificationRecord[],
): VerificationRecord | null {
  let unresolved: VerificationRecord | null = null;
  for (const record of history) {
    if (record.outcome === 'refuted') unresolved = record;
    else if (record.outcome === 'survived') unresolved = null;
  }
  return unresolved;
}

function hintsOf(
  status: VerificationStatus,
  latest: VerificationAttempt | null,
  refutedUnresolved: boolean,
): VerificationHintCode[] {
  const hints: VerificationHintCode[] = [];
  if (latest === null) hints.push('no_attempt');
  if (status === 'refuted') hints.push('refuted_outcome');
  if (status === 'unknown_outcome') hints.push('unknown_outcome');
  if (status === 'self_survived') hints.push('self_attempt');
  if (status === 'survived_unknown_actor') hints.push('unknown_actor');
  if (latest?.stale === true) hints.push('stale_attempt');
  if (refutedUnresolved) hints.push('refuted_unresolved');
  hints.sort(
    (left, right) =>
      VERIFICATION_HINT_CODES.indexOf(left) - VERIFICATION_HINT_CODES.indexOf(right),
  );
  return hints;
}

function truncationOf(total: number, kept: number, limit: number): VerificationTruncation {
  return { total, kept, limit, truncated: kept < total };
}

function attemptOf(record: VerificationRecord, claimRevision: number | null): VerificationAttempt {
  return {
    verificationId: record.verificationId,
    eventId: record.eventId,
    criterionId: record.criterionId,
    actorId: record.actorId,
    actorType: record.actorType,
    method: record.method,
    outcome: record.outcome,
    attempt: record.attempt,
    reason: record.reason,
    evidenceIds: [...record.evidenceIds],
    basisRevision: record.claimRevision,
    independence: record.independence,
    basisEventId: record.basisEventId,
    basisActorId: record.basisActorId,
    itemVersion: record.itemVersion,
    projectRevision: record.projectRevision,
    recordedAt: record.recordedAt,
    stale:
      claimRevision !== null &&
      (record.claimRevision === null || record.claimRevision < claimRevision),
  };
}

/**
 * 构建 verification/v1 投影。
 *
 * 纯函数、只读：
 * - 只读本项目事件流与事项当前状态，不修改 state、不产生事件、不改 revision；
 * - 条件按事项当前顺序输出，同一 revision 输出稳定；
 * - 每个条件都把尝试绑定到当前主张基线：尝试早于基线即 stale；
 * - unknown 只显示为 unknown，绝不折算为通过；
 * - 坏 payload 跳过；事项不存在或已删除直接抛 DomainError。
 */
export function buildVerification(state: ProjectState, itemId: string): VerificationProjection {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }

  const events = Array.isArray(state.events) ? state.events : [];
  const indexed: Array<{ record: VerificationRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event === null || typeof event !== 'object') return;
    if (event.projectId !== state.project.id) return;
    const record = verificationRecordOfEvent(event);
    if (record === null || record.itemId !== item.id) return;
    indexed.push({ record, index });
  });
  indexed.sort(
    (left, right) =>
      left.record.projectRevision - right.record.projectRevision || left.index - right.index,
  );
  const entries = indexed.map((entry) => entry.record);

  const histories = new Map<string, VerificationRecord[]>();
  for (const record of entries) {
    const list = histories.get(record.criterionId) ?? [];
    list.push(record);
    histories.set(record.criterionId, list);
  }

  const targets: Array<{ criterionId: string; description: string | null; required: boolean | null }> =
    item.criteria.map((criterion) => ({
      criterionId: criterion.id,
      description: criterion.description,
      required: criterion.required,
    }));
  const seenCriteria = new Set(targets.map((target) => target.criterionId));
  const orphanIds = [...histories.keys()].filter((id) => !seenCriteria.has(id)).sort(compareText);
  for (const criterionId of orphanIds) {
    targets.push({ criterionId, description: null, required: null });
  }

  const criteria: VerificationCriterionLedger[] = [];
  const unresolved: VerificationUnresolvedRefutation[] = [];
  for (const target of targets) {
    const history = histories.get(target.criterionId) ?? [];
    const baseline = claimEventOf(state, item, target.criterionId);
    const attempts = history.map((record) => attemptOf(record, baseline.revision));
    const latest = attempts.at(-1) ?? null;
    const status = statusOf(history.at(-1) ?? null);
    const refuted = unresolvedRefutationOf(history);
    const kept = attempts.slice(Math.max(0, attempts.length - VERIFICATION_HISTORY_LIMIT));
    if (refuted !== null) {
      unresolved.push({
        criterionId: target.criterionId,
        verificationId: refuted.verificationId,
        projectRevision: refuted.projectRevision,
        recordedAt: refuted.recordedAt,
        attempt: refuted.attempt,
      });
    }
    criteria.push({
      criterionId: target.criterionId,
      description: target.description,
      required: target.required,
      baseline,
      status,
      latest,
      attempts: kept,
      truncation: truncationOf(attempts.length, kept.length, VERIFICATION_HISTORY_LIMIT),
      counts: historyCounts(history),
      refutedUnresolved: refuted !== null,
      hints: hintsOf(status, latest, refuted !== null),
      heuristic: true,
    });
  }

  const totals = emptyOutcomeCounts();
  const byMethod: Record<VerificationMethod, number> = {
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
    schemaVersion: VERIFICATION_SCHEMA_VERSION,
    projectId: state.project.id,
    itemId: item.id,
    itemStatus: item.status,
    itemVersion: item.version,
    revision: state.project.revision,
    criteria,
    counts: {
      total: entries.length,
      refuted: totals.refuted,
      survived: totals.survived,
      unknown: totals.unknown,
      byMethod,
      criteria: criteria.length,
      unattempted: criteria.filter((entry) => entry.status === 'unattempted').length,
      selfSurvived: criteria.filter((entry) => entry.status === 'self_survived').length,
      independentlySurvived: criteria.filter(
        (entry) => entry.status === 'independently_survived',
      ).length,
      survivedUnknownActor: criteria.filter(
        (entry) => entry.status === 'survived_unknown_actor',
      ).length,
      refutedUnresolved: criteria.filter((entry) => entry.refutedUnresolved).length,
      stale: criteria.filter((entry) => entry.latest?.stale === true).length,
      truncated: criteria.filter((entry) => entry.truncation.truncated).length,
    },
    unresolved,
    truncated: criteria.some((entry) => entry.truncation.truncated),
    heuristic: true,
  };
}

/**
 * 该条件是否存在未解决的反证：最近一次 survived 之后仍有 refuted。
 *
 * 口径与 challenge 一致：按全量历史顺序扫描，refuted 置为未解决，survived 清除，
 * unknown 不改变状态。因此「refuted → unknown」仍未解决，「refuted → survived」才算解决；
 * 最新尝试为 refuted 时必然未解决。直接读投影的 unresolved 列表（由全量历史派生），
 * 不受 attempts 截断影响。
 */
export function verificationRefutedUnresolved(
  projection: VerificationProjection,
  criterionId: string,
): boolean {
  return projection.unresolved.some((entry) => entry.criterionId === criterionId);
}

/**
 * 一条验收条件的验证摘要：对账 / 交付复用同一口径，不复制投影规则。
 *
 * selfOnly 只看最新尝试是否为同一操作者自证（status=self_survived）；
 * stale 只看最新尝试是否早于当前主张基线；两者都只是提醒，不是审查结论。
 */
export interface VerificationCriterionSummary {
  criterionId: string;
  status: VerificationStatus;
  latest: VerificationAttempt | null;
  counts: VerificationOutcomeCounts;
  /** 最近一次 survived 之后仍有 refuted。 */
  refutedUnresolved: boolean;
  /** 最新尝试 survived 且由同一操作者自证。 */
  selfOnly: boolean;
  /** 最新尝试早于当前主张基线。 */
  stale: boolean;
  hints: VerificationHintCode[];
  heuristic: true;
}

/** 按条件 id 取验证摘要；条件不在投影里时返回未尝试的空摘要，不伪造历史。 */
export function verificationSummaryFor(
  projection: VerificationProjection,
  criterionId: string,
): VerificationCriterionSummary {
  const ledger = projection.criteria.find((entry) => entry.criterionId === criterionId);
  if (ledger === undefined) {
    return {
      criterionId,
      status: 'unattempted',
      latest: null,
      counts: emptyOutcomeCounts(),
      refutedUnresolved: false,
      selfOnly: false,
      stale: false,
      hints: ['no_attempt'],
      heuristic: true,
    };
  }
  return {
    criterionId,
    status: ledger.status,
    latest: ledger.latest,
    counts: { ...ledger.counts },
    refutedUnresolved: verificationRefutedUnresolved(projection, criterionId),
    selfOnly: ledger.status === 'self_survived',
    stale: ledger.latest?.stale === true,
    hints: [...ledger.hints],
    heuristic: true,
  };
}

// ---------------------------------------------------------------------------
// verification-context/v1：Agent 只读上下文
// ---------------------------------------------------------------------------

/** 验证上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const VERIFICATION_CONTEXT_SCHEMA_VERSION = 'verification-context/v1' as const;

/** 验证草案协议版本。 */
export const VERIFICATION_DRAFT_SCHEMA_VERSION = 'verification-draft/v1' as const;

/**
 * 一份草案最多多少条操作：与 record_proposal 的提案命令上限
 *（PROPOSAL_COMMAND_LIMIT = 49）一致；verification.test.ts 断言两者相等。
 *
 * 这里不 import proposal.ts：commands.ts 依赖 verification.ts，而 proposal.ts
 * 经 plan.ts 依赖 commands.ts，运行期 import 会形成求值环。
 */
export const VERIFICATION_DRAFT_OPERATION_LIMIT = 49;

/** 上下文默认返回的最近尝试条数。 */
export const VERIFICATION_CONTEXT_RECENT_LIMIT = 10;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const VERIFICATION_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const VERIFICATION_DRAFT_INTENT_LIMIT = 2000;

/** 一条扁平提示：条件、固定 code 与启发式说明。 */
export interface VerificationContextHint {
  criterionId: string;
  code: VerificationHintCode;
  heuristic: true;
  message: string;
}

/** 可引用事实：草案 evidenceIds 只能引用这里列出的 ref。 */
export interface VerificationContextFact {
  /** 可引用 id（当前即证据 id）。 */
  ref: string;
  kind: 'evidence';
  criterionIds: string[];
  uri: string;
  /** 提交该证据的事件 revision；无法确定时为 null。 */
  revision: number | null;
}

/** 主张基线分节：当前 revision 与各条件的主张事件。 */
export interface VerificationContextBaseline {
  /** 当前项目 revision；草案 baseRevision 必须等于它。 */
  revision: number;
  /** 当前事项 version。 */
  itemVersion: number;
  /** 全部条件里最新的主张事件 revision；没有主张事件时为 null。 */
  claimRevision: number | null;
  /** 最新主张事件 id；没有时为 null。 */
  claimEventId: string | null;
  /** 每个条件非空的主张事件，按条件顺序与来源契约顺序。 */
  claims: Array<{ criterionId: string } & VerificationClaimEvent>;
}

/** 上下文里的一个条件：基线、状态、已有尝试、截断与 hints。 */
export interface VerificationContextCriterion {
  criterionId: string;
  description: string | null;
  required: boolean | null;
  baseline: VerificationClaimBaseline;
  status: VerificationStatus;
  latest: VerificationAttempt | null;
  /** 最近尝试，旧 → 新；受上下文 limit 限制，更早的只进入计数。 */
  attempts: VerificationAttempt[];
  truncation: VerificationTruncation;
  counts: VerificationOutcomeCounts;
  hints: VerificationHintCode[];
  heuristic: true;
}

/** 线上限：与命令层、草案校验共用同一口径。 */
export interface VerificationContextLimits {
  recent: number;
  history: number;
  attempt: number;
  reason: number;
  evidence: number;
  operations: number;
  proposalReason: number;
  intent: number;
}

/** 截断元信息：最近尝试与条件历史。 */
export interface VerificationContextTruncation {
  recent: VerificationTruncation;
  /** 历史被截断的条件数。 */
  criteria: number;
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface VerificationDraftContract {
  schemaVersion: typeof VERIFICATION_DRAFT_SCHEMA_VERSION;
  operations: readonly ['record_verification'];
  limits: {
    operations: number;
    attempt: number;
    reason: number;
    evidence: number;
    proposalReason: number;
    intent: number;
  };
  item: string;
  operation: string;
  baseRevision: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 边界声明：上下文只读，草案只做结构与引用校验。 */
export interface VerificationContextBoundary {
  readOnly: true;
  /** 上下文本身不写任何东西。 */
  writes: readonly [];
  clock: string;
  facts: string;
  hints: string;
  draft: string;
  apply: string;
}

/** verification-context/v1 固定输出。 */
export interface VerificationContext {
  schemaVersion: typeof VERIFICATION_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  item: {
    id: string;
    name: string;
    type: string;
    status: LifecycleStatus;
    version: number;
  };
  baseline: VerificationContextBaseline;
  /** 按事项当前条件顺序：基线、状态、已有尝试、计数与固定提示。 */
  criteria: VerificationContextCriterion[];
  /** 最近尝试，最新在前；只用于阅读，不参与判定。 */
  recent: VerificationAttempt[];
  /** 可引用事实 ref；草案只能引用这里的证据。 */
  facts: VerificationContextFact[];
  limits: VerificationContextLimits;
  truncation: VerificationContextTruncation;
  /** 扁平提示，按条件顺序与固定 code 顺序。 */
  hints: VerificationContextHint[];
  draftContract: VerificationDraftContract;
  boundary: VerificationContextBoundary;
}

export interface BuildVerificationContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 每个条件保留的最近尝试条数；必须是正整数。 */
  limit?: number;
}

const VERIFICATION_HINT_MESSAGES: Record<VerificationHintCode, string> = {
  no_attempt: '该验收条件还没有任何验证尝试',
  refuted_outcome: '最新一次验证为 refuted：条件可能不成立',
  unknown_outcome: '最新一次验证为 unknown：未知不算通过',
  self_attempt: '最新 survived 由同一操作者自证：独立性不足',
  unknown_actor: '最新 survived 无法判断操作者独立性',
  stale_attempt: '最新尝试早于当前主张基线：结论可能已过期',
  refuted_unresolved: '最近一次 survived 之后仍有未解决的反证',
};

function verificationDraftContractOf(): VerificationDraftContract {
  return {
    schemaVersion: VERIFICATION_DRAFT_SCHEMA_VERSION,
    operations: ['record_verification'],
    limits: {
      operations: VERIFICATION_DRAFT_OPERATION_LIMIT,
      attempt: VERIFICATION_ATTEMPT_MAX_LENGTH,
      reason: VERIFICATION_REASON_MAX_LENGTH,
      evidence: VERIFICATION_EVIDENCE_LIMIT,
      proposalReason: VERIFICATION_PROPOSAL_REASON_LIMIT,
      intent: VERIFICATION_DRAFT_INTENT_LIMIT,
    },
    item: 'item：事项 id 或唯一名称；所有操作都作用在该事项的验收条件上。',
    operation:
      'record_verification：criterionId / method / outcome / attempt / reason 必填，evidenceIds 可选（最多 20 条且必须属于该事项）；同一条件最多一条操作。',
    baseRevision:
      'baseRevision：必须等于 verify context 输出的 revision；过期草案会被 VERSION_CONFLICT 拒绝。',
    check: 'rdhub verify propose --from <文件> --dry-run：解析草案、校验引用并逐条预演；不落库。',
    propose:
      'rdhub verify propose --from <文件>：只记录一条 record_proposal（plan.proposed），内嵌 record_verification；不批准、不应用。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply:
      'rdhub plan apply <提案 id>：整批原子应用草案命令，之后才追加 verification.recorded。',
    readBack: 'rdhub verify <事项>：应用后读回主张基线、尝试与状态。',
  };
}

function verificationContextBoundaryOf(): VerificationContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '条件、主张基线与尝试来自 verification/v1；可引用事实 ref 来自事项当前证据，全部列出、不截断。',
    hints:
      '提示来自 verification/v1 的固定 code，只标注 heuristic: true；不是审查结论、不进入门禁。',
    draft:
      '草案只校验结构、事项 / 条件归属、证据引用与 baseRevision；领域语义由命令层 execute / simulatePlan 校验。',
    apply:
      'verify propose 只写提案；批准与应用是独立步骤，应用前不追加任何 verification.recorded。',
  };
}

/** 按事项 id 或唯一名称解析；不存在 / 已删除 / 重名都 Fail Fast。 */
export function resolveVerificationItem(state: ProjectState, ref: string): ItemRecord {
  const target = ref.trim();
  const byId = state.items[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${target}`, {
      target,
      deleted: true,
    });
  }

  const matches = Object.values(state.items)
    .filter((item) => item.deletedAt === null && item.name === target)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个事项叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((item) => ({ id: item.id, name: item.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `事项不存在：${target}`, { target });
}

/** 一条证据最近一次被提交的 revision；没有可识别事件时为 null。 */
function evidenceRevisionOf(
  state: ProjectState,
  itemId: string,
  evidenceId: string,
): number | null {
  let latest: number | null = null;
  for (const event of Array.isArray(state.events) ? state.events : []) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    if (event.type !== 'evidence.submitted') continue;
    if (event.nodeId !== null && event.nodeId !== itemId) continue;
    if (textOf(event.payload?.['evidenceId']) !== evidenceId) continue;
    if (latest === null || event.projectRevision > latest) latest = event.projectRevision;
  }
  return latest;
}

/** 事项当前可引用的事实 ref：全部证据，不截断。 */
export function verificationContextFacts(
  state: ProjectState,
  item: ItemRecord,
): VerificationContextFact[] {
  return item.evidence.map((evidence) => ({
    ref: evidence.id,
    kind: 'evidence' as const,
    criterionIds: [...evidence.criterionIds],
    uri: evidence.uri,
    revision: evidenceRevisionOf(state, item.id, evidence.id),
  }));
}

/**
 * 构建 verification-context/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致。
 * 条件解析失败由 buildVerification 直接抛 DomainError，不猜目标。
 */
export function buildVerificationContext(
  state: ProjectState,
  target: string,
  options: BuildVerificationContextOptions,
): VerificationContext {
  if (
    options.limit !== undefined &&
    (typeof options.limit !== 'number' ||
      !Number.isInteger(options.limit) ||
      options.limit < 1)
  ) {
    throw new DomainError('INVALID_ARGUMENT', 'limit 必须是正整数', {
      limit: options.limit,
    });
  }
  const item = resolveVerificationItem(state, target);
  const projection = buildVerification(state, item.id);
  const limit = options.limit ?? VERIFICATION_CONTEXT_RECENT_LIMIT;

  const claims: Array<{ criterionId: string } & VerificationClaimEvent> = [];
  for (const criterion of projection.criteria) {
    for (const kind of VERIFICATION_CLAIM_KINDS) {
      const claim = criterion.baseline[kind];
      if (claim !== null) claims.push({ criterionId: criterion.criterionId, ...claim });
    }
  }
  let claimRevision: number | null = null;
  let claimEventId: string | null = null;
  for (const claim of claims) {
    if (claimRevision === null || claim.revision > claimRevision) {
      claimRevision = claim.revision;
      claimEventId = claim.eventId;
    }
  }

  const criteria: VerificationContextCriterion[] = projection.criteria.map((entry) => {
    const kept = entry.attempts.slice(Math.max(0, entry.attempts.length - limit));
    return {
      criterionId: entry.criterionId,
      description: entry.description,
      required: entry.required,
      baseline: entry.baseline,
      status: entry.status,
      latest: entry.latest,
      attempts: kept,
      truncation: truncationOf(entry.truncation.total, kept.length, limit),
      counts: entry.counts,
      hints: entry.hints,
      heuristic: true,
    };
  });

  // 每个条件在投影里保留最近 VERIFICATION_HISTORY_LIMIT 条，最新的 limit 条
  //（limit 默认 10，不超过历史上限）一定在其中，因此全量计数仍取投影总数。
  const recent = projection.criteria
    .flatMap((entry) => entry.attempts)
    .sort(
      (left, right) =>
        right.projectRevision - left.projectRevision ||
        (left.eventId < right.eventId ? 1 : left.eventId > right.eventId ? -1 : 0),
    )
    .slice(0, limit);

  const hints: VerificationContextHint[] = [];
  for (const criterion of criteria) {
    for (const code of criterion.hints) {
      hints.push({
        criterionId: criterion.criterionId,
        code,
        heuristic: true,
        message: VERIFICATION_HINT_MESSAGES[code],
      });
    }
  }

  return {
    schemaVersion: VERIFICATION_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    item: {
      id: item.id,
      name: item.name,
      type: item.type,
      status: item.status,
      version: item.version,
    },
    baseline: {
      revision: state.project.revision,
      itemVersion: item.version,
      claimRevision,
      claimEventId,
      claims,
    },
    criteria,
    recent,
    facts: verificationContextFacts(state, item),
    limits: {
      recent: limit,
      history: VERIFICATION_HISTORY_LIMIT,
      attempt: VERIFICATION_ATTEMPT_MAX_LENGTH,
      reason: VERIFICATION_REASON_MAX_LENGTH,
      evidence: VERIFICATION_EVIDENCE_LIMIT,
      operations: VERIFICATION_DRAFT_OPERATION_LIMIT,
      proposalReason: VERIFICATION_PROPOSAL_REASON_LIMIT,
      intent: VERIFICATION_DRAFT_INTENT_LIMIT,
    },
    truncation: {
      recent: truncationOf(projection.counts.total, recent.length, limit),
      criteria: projection.counts.truncated,
    },
    hints,
    draftContract: verificationDraftContractOf(),
    boundary: verificationContextBoundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// verification-draft/v1：结构校验 + 引用校验 + 命令映射
// ---------------------------------------------------------------------------

export interface VerificationDraftOperation {
  type: 'record_verification';
  criterionId: string;
  method: VerificationMethod;
  outcome: VerificationOutcome;
  attempt: string;
  reason: string;
  evidenceIds?: string[];
}

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface VerificationDraft {
  schemaVersion: typeof VERIFICATION_DRAFT_SCHEMA_VERSION;
  item: string;
  reason: string;
  intent?: string;
  baseRevision?: number;
  proposalId?: string;
  planId?: string;
  operations: VerificationDraftOperation[];
}

const VERIFICATION_DRAFT_FIELDS = [
  'schemaVersion',
  'item',
  'reason',
  'intent',
  'baseRevision',
  'proposalId',
  'planId',
  'operations',
] as const;

const VERIFICATION_OPERATION_FIELDS = [
  'type',
  'criterionId',
  'method',
  'outcome',
  'attempt',
  'reason',
  'evidenceIds',
] as const;

function verificationInvalid(
  message: string,
  details: Record<string, unknown> = {},
): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function verificationDraftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw verificationInvalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertVerificationDraftFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw verificationInvalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function requiredVerificationText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw verificationInvalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw verificationInvalid(`${field} 不能为空`, { field });
  }
  if (limit !== undefined && text.length > limit) {
    throw verificationInvalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

function optionalVerificationText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredVerificationText(record, key, field, limit);
}

function optionalVerificationRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baseRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw verificationInvalid('baseRevision 必须是非负整数', {
      field: 'baseRevision',
      value,
    });
  }
  return value;
}

function verificationEvidenceIds(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw verificationInvalid(`${field} 必须是数组`, { field });
  }
  if (value.length > VERIFICATION_EVIDENCE_LIMIT) {
    throw verificationInvalid(`${field} 不能超过 ${VERIFICATION_EVIDENCE_LIMIT} 项：${value.length}`, {
      field,
      count: value.length,
      limit: VERIFICATION_EVIDENCE_LIMIT,
    });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      throw verificationInvalid(`${field} 只能包含字符串`, { field });
    }
    const id = raw.trim();
    if (id.length === 0) {
      throw verificationInvalid(`${field} 不能包含空 id`, { field });
    }
    if (seen.has(id)) {
      throw new DomainError('DUPLICATE', `${field} 重复引用：${id}`, { field, id });
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function parseVerificationOperation(
  value: unknown,
  index: number,
): VerificationDraftOperation {
  const field = `operations[${index}]`;
  const record = verificationDraftRecord(value, field);
  const type = record['type'];
  if (type !== 'record_verification') {
    throw verificationInvalid(
      `${field}.type 非法：${String(type)}（只支持 record_verification）`,
      { field, type },
    );
  }
  assertVerificationDraftFields(record, VERIFICATION_OPERATION_FIELDS, field);

  const criterionId = requiredVerificationText(record, 'criterionId', `${field}.criterionId`);
  const method = record['method'];
  if (!isVerificationMethod(method)) {
    throw verificationInvalid(
      `${field}.method 非法：${String(method)}（可选 ${VERIFICATION_METHODS.join(' / ')}）`,
      { field, method },
    );
  }
  const outcome = record['outcome'];
  if (!isVerificationOutcome(outcome)) {
    throw verificationInvalid(
      `${field}.outcome 非法：${String(outcome)}（可选 ${VERIFICATION_OUTCOMES.join(' / ')}）`,
      { field, outcome },
    );
  }
  const attempt = requiredVerificationText(
    record,
    'attempt',
    `${field}.attempt`,
    VERIFICATION_ATTEMPT_MAX_LENGTH,
  );
  const reason = requiredVerificationText(
    record,
    'reason',
    `${field}.reason`,
    VERIFICATION_REASON_MAX_LENGTH,
  );
  const evidenceIds = verificationEvidenceIds(record['evidenceIds'], `${field}.evidenceIds`);

  return {
    type,
    criterionId,
    method,
    outcome,
    attempt,
    reason,
    ...(evidenceIds === undefined ? {} : { evidenceIds }),
  };
}

/**
 * 解析 verification-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限校验；事项、条件、证据归属与 baseRevision
 * 需要 state，见 assertVerificationDraft；其余领域语义交给命令层。
 */
export function parseVerificationDraft(value: unknown): VerificationDraft {
  const record = verificationDraftRecord(value, '草案');
  assertVerificationDraftFields(record, VERIFICATION_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== VERIFICATION_DRAFT_SCHEMA_VERSION) {
    throw verificationInvalid(
      `schemaVersion 必须是 ${VERIFICATION_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const item = requiredVerificationText(record, 'item', 'item');
  const reason = requiredVerificationText(
    record,
    'reason',
    'reason',
    VERIFICATION_PROPOSAL_REASON_LIMIT,
  );
  const intent = optionalVerificationText(
    record,
    'intent',
    'intent',
    VERIFICATION_DRAFT_INTENT_LIMIT,
  );
  const baseRevision = optionalVerificationRevision(record);
  const proposalId = optionalVerificationText(record, 'proposalId', 'proposalId');
  const planId = optionalVerificationText(record, 'planId', 'planId');

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw verificationInvalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw verificationInvalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > VERIFICATION_DRAFT_OPERATION_LIMIT) {
    throw verificationInvalid(
      `operations 不能超过 ${VERIFICATION_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      {
        field: 'operations',
        count: rawOperations.length,
        limit: VERIFICATION_DRAFT_OPERATION_LIMIT,
      },
    );
  }

  return {
    schemaVersion: VERIFICATION_DRAFT_SCHEMA_VERSION,
    item,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(baseRevision === undefined ? {} : { baseRevision }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    operations: rawOperations.map(parseVerificationOperation),
  };
}

/**
 * 校验草案的 baseRevision、条件与证据引用，并保证同一条件最多一条操作。
 *
 * 只检查引用与基线，不判断事项状态或尝试内容；不修改 state。
 * 返回解析出的事项 id，供命令映射使用。
 */
export function assertVerificationDraft(
  state: ProjectState,
  draft: VerificationDraft,
): string {
  const item = resolveVerificationItem(state, draft.item);
  if (draft.baseRevision !== undefined && draft.baseRevision !== state.project.revision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `草案 baseRevision ${draft.baseRevision} 已过期：当前 revision ${state.project.revision}，请重新运行 rdhub verify context`,
      {
        baseRevision: draft.baseRevision,
        currentRevision: state.project.revision,
        itemId: item.id,
      },
    );
  }

  const criterionIds = new Set(item.criteria.map((criterion) => criterion.id));
  const facts = new Set(verificationContextFacts(state, item).map((fact) => fact.ref));
  const seenCriteria = new Set<string>();
  draft.operations.forEach((operation, index) => {
    if (seenCriteria.has(operation.criterionId)) {
      throw new DomainError(
        'DUPLICATE',
        `同一验收条件最多一条操作：${operation.criterionId}`,
        { itemId: item.id, criterionId: operation.criterionId, operationIndex: index },
      );
    }
    seenCriteria.add(operation.criterionId);
    if (!criterionIds.has(operation.criterionId)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `验收条件不属于该事项：${operation.criterionId}（事项 ${item.id}）`,
        { itemId: item.id, criterionId: operation.criterionId, operationIndex: index },
      );
    }
    for (const evidenceId of operation.evidenceIds ?? []) {
      if (!facts.has(evidenceId)) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `证据不在上下文中：${evidenceId}（事项 ${item.id}）`,
          { itemId: item.id, evidenceId, operationIndex: index },
        );
      }
    }
  });
  return item.id;
}

/** 草案 → 命令；只做字段搬运，不执行命令，也不检查归属。 */
export function verificationDraftCommands(
  itemId: string,
  draft: VerificationDraft,
): Command[] {
  return draft.operations.map((operation) => ({
    type: 'record_verification',
    itemId,
    criterionId: operation.criterionId,
    method: operation.method,
    outcome: operation.outcome,
    attempt: operation.attempt,
    reason: operation.reason,
    ...(operation.evidenceIds === undefined ? {} : { evidenceIds: operation.evidenceIds }),
  }));
}

/**
 * 把上下文导出成可填写的草案骨架：每个条件一条操作，默认 outcome=unknown
 *（未知不算通过），并带上当前 revision 作为 baseRevision。
 *
 * 骨架只做占位，不替 Agent 判断结论；空事项得到空 operations，需先补条件。
 */
export function buildVerificationDraft(context: VerificationContext): VerificationDraft {
  // 只导出事项当前仍存在的条件；历史孤儿条件（required 为 null）不能写验证。
  const current = context.criteria.filter((criterion) => criterion.required !== null);
  return {
    schemaVersion: VERIFICATION_DRAFT_SCHEMA_VERSION,
    item: context.item.id,
    reason: '待填写：为什么提交这些验证尝试',
    baseRevision: context.revision,
    operations: current.map((criterion) => ({
      type: 'record_verification',
      criterionId: criterion.criterionId,
      method: criterion.latest?.method ?? 'test',
      outcome: 'unknown',
      attempt: `待填写：对条件 ${criterion.criterionId} 的尝试`,
      reason: '待填写：结论依据（unknown 表示尚未判断）',
    })),
  };
}
