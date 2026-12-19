/**
 * 验证记录协议 verification/v1：把「完成主张」与「对它的尝试」放在同一张台账上。
 *
 * 原则：
 * - 验证只来自 verification.recorded 事件；验证 id 即事件 id，不建实体表；
 * - 每次尝试都绑定记录时的「主张基线」（最新证据 / 检查 / 改动 / 审查）与独立性快照；
 * - 记录验证只追加事件，不改事项状态、验收条件、证据或进度；
 * - method / outcome 与 challenge 同口径；unknown 不算通过；
 * - 投影按条件给出基线、历次尝试、状态、固定 hint、计数与截断；
 * - 全部 hint 都是启发式，不新增门禁，本轮不消费、不阻断。
 */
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
