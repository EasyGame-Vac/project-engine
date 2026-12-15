/**
 * 假设审查：把显式结论里的假设整理成可审查的只读视图（assumption/v1）。
 *
 * 不新增存储、不修改任何实体：
 * - 假设条目仍来自 conclusion.recorded（kind=assumption），不复制文本；
 * - assumption.reviewed 只追加审查事实，同一假设只取最新审查作为状态；
 * - 排序固定，同一 revision 连续输出一致。
 */
import type {
  ActorType,
  ConclusionScope,
  DomainEvent,
  ProjectState,
} from './types.js';

/** 假设协议版本；字段一旦发布就向后兼容，只能新增。 */
export const ASSUMPTION_SCHEMA_VERSION = 'assumption/v1' as const;

/** assumption.reviewed 事件类型；与 DomainEventType 保持一致。 */
export const ASSUMPTION_EVENT_TYPE = 'assumption.reviewed' as const;

/** 审查原因长度上限；命令层与 schema 校验共用同一口径。 */
export const ASSUMPTION_REASON_MAX_LENGTH = 2000;

/** 可选证据地址长度上限；与其它证据 uri 的最大长度一致。 */
export const ASSUMPTION_EVIDENCE_MAX_LENGTH = 1000;

/** 审查结论：确认 / 推翻。 */
export type AssumptionReviewStatus = 'confirmed' | 'refuted';

/** 假设当前状态：尚未审查 / 已确认 / 已推翻。 */
export type AssumptionStatus = 'open' | AssumptionReviewStatus;

/** 合法审查结论；顺序即界面展示顺序。 */
export const ASSUMPTION_REVIEW_STATUSES: readonly AssumptionReviewStatus[] = [
  'confirmed',
  'refuted',
];

/** 一条审查事实：事件 payload + 事件元信息。 */
export interface AssumptionReview {
  status: AssumptionReviewStatus;
  /** 审查原因；旧事件缺失时为 null。 */
  reason: string | null;
  /** 证据地址；未提供或旧事件缺失时为 null。 */
  evidence: string | null;
  /** 记录时被审查的 revision；旧事件缺失时为 null。 */
  reviewedRevision: number | null;
  eventId: string;
  projectRevision: number;
  reviewedAt: string;
  actorId: string;
  actorType: ActorType;
}

/**
 * 一条假设：来源是 conclusion.recorded，最新审查决定当前状态。
 * 不进入事实表，也不参与任何门禁。
 */
export interface AssumptionEntry {
  /** 假设结论 id（conclusion.recorded 的 conclusionId）。 */
  conclusionId: string;
  text: string;
  /** 作用范围；旧事件缺失时为 null，不猜测。 */
  scope: ConclusionScope | null;
  scopeId: string | null;
  /** 最新审查的状态；没有审查时为 open。 */
  status: AssumptionStatus;
  /** 最新审查；没有审查时为 null。 */
  latestReview: AssumptionReview | null;
  /** 全部审查历史，按 revision / 事件顺序（旧 → 新）。 */
  reviews: AssumptionReview[];
  /** 最新审查的原因；无审查时为 null。 */
  reason: string | null;
  /** 最新审查的证据；无审查或未提供时为 null。 */
  evidence: string | null;
  /** 最新审查记录时的 revision；无审查时为 null。 */
  reviewedRevision: number | null;
  /** 记录假设时给出的原因；旧事件缺失时为 null。 */
  recordedReason: string | null;
  recordedRevision: number;
  recordedAt: string;
  eventId: string;
  /** 假设结论是否已被 conclusion.retracted 撤回。 */
  retracted: boolean;
  retractedReason: string | null;
}

const CONCLUSION_SCOPES: readonly ConclusionScope[] = [
  'project',
  'version',
  'goal',
  'item',
  'system',
];

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function scopeOf(value: unknown): ConclusionScope | null {
  return CONCLUSION_SCOPES.includes(value as ConclusionScope)
    ? (value as ConclusionScope)
    : null;
}

function reviewStatusOf(value: unknown): AssumptionReviewStatus | null {
  return ASSUMPTION_REVIEW_STATUSES.includes(value as AssumptionReviewStatus)
    ? (value as AssumptionReviewStatus)
    : null;
}

/** revision 必须是非负安全整数；缺失或非法时为 null，不猜测。 */
function revisionOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

interface IndexedReview {
  review: AssumptionReview;
  index: number;
}

/**
 * 解析单条 assumption.reviewed 事件；不是该类型或关键字段非法时返回 null。
 * 坏 payload 只被跳过，绝不让投影抛错。
 */
export function assumptionReviewOfEvent(event: DomainEvent): AssumptionReview | null {
  if (event.type !== ASSUMPTION_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const status = reviewStatusOf(payload['status']);
  if (status === null) return null;
  return {
    status,
    reason: textOf(payload['reason']),
    evidence: textOf(payload['evidence']),
    reviewedRevision: revisionOf(payload['reviewedRevision']),
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    reviewedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/** 最近一次活动 revision：有审查取最新审查，否则取记录时的 revision。 */
function latestRevisionOf(entry: AssumptionEntry): number {
  return entry.latestReview?.projectRevision ?? entry.recordedRevision;
}

/** 固定排序：最近活动在前，同一 revision 按 conclusionId；不使用 locale。 */
function compareAssumptions(left: AssumptionEntry, right: AssumptionEntry): number {
  const byRevision = latestRevisionOf(right) - latestRevisionOf(left);
  if (byRevision !== 0) return byRevision;
  if (left.conclusionId < right.conclusionId) return -1;
  if (left.conclusionId > right.conclusionId) return 1;
  return 0;
}

/**
 * 假设投影。
 *
 * 纯函数、只读：
 * - 假设只来自本项目事件流里的 conclusion.recorded（kind=assumption），同一 id 只认第一次；
 * - conclusion.retracted 只标记撤回，不删除条目；
 * - assumption.reviewed 按 revision / 事件顺序归档，最新一条决定 status；
 * - 缺失 / 非法 payload 一律跳过，不伪造默认值，也不抛错。
 */
export function projectAssumptions(state: ProjectState): AssumptionEntry[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const entries = new Map<string, AssumptionEntry>();
  const reviews = new Map<string, IndexedReview[]>();

  // 第一遍：假设条目本身。
  for (const event of events) {
    if (event.projectId !== state.project.id) continue;
    if (event.type !== 'conclusion.recorded') continue;
    const payload = event.payload ?? {};
    if (payload['kind'] !== 'assumption') continue;
    const conclusionId = textOf(payload['conclusionId']);
    if (conclusionId === null || conclusionId.length === 0) continue;
    if (entries.has(conclusionId)) continue;
    entries.set(conclusionId, {
      conclusionId,
      text: textOf(payload['text']) ?? '',
      scope: scopeOf(payload['scope']),
      scopeId: textOf(payload['scopeId']),
      status: 'open',
      latestReview: null,
      reviews: [],
      reason: null,
      evidence: null,
      reviewedRevision: null,
      recordedReason: textOf(payload['reason']),
      recordedRevision: event.projectRevision,
      recordedAt: event.occurredAt,
      eventId: event.eventId,
      retracted: false,
      retractedReason: null,
    });
  }

  // 第二遍：撤回单独处理，事件顺序不影响最终标记。
  for (const event of events) {
    if (event.projectId !== state.project.id) continue;
    if (event.type !== 'conclusion.retracted') continue;
    const payload = event.payload ?? {};
    const conclusionId = textOf(payload['conclusionId']);
    if (conclusionId === null) continue;
    const entry = entries.get(conclusionId);
    if (entry === undefined) continue;
    entry.retracted = true;
    entry.retractedReason = textOf(payload['reason']);
  }

  // 第三遍：审查事实，只保留属于假设的条目。
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const payload = event.payload ?? {};
    const conclusionId = textOf(payload['conclusionId']);
    if (conclusionId === null || !entries.has(conclusionId)) return;
    const review = assumptionReviewOfEvent(event);
    if (review === null) return;
    const list = reviews.get(conclusionId) ?? [];
    list.push({ review, index });
    reviews.set(conclusionId, list);
  });

  for (const entry of entries.values()) {
    const list = (reviews.get(entry.conclusionId) ?? []).sort(
      (left, right) =>
        left.review.projectRevision - right.review.projectRevision || left.index - right.index,
    );
    entry.reviews = list.map((item) => item.review);
    const latest = entry.reviews.at(-1) ?? null;
    entry.latestReview = latest;
    entry.status = latest?.status ?? 'open';
    entry.reason = latest?.reason ?? null;
    entry.evidence = latest?.evidence ?? null;
    entry.reviewedRevision = latest?.reviewedRevision ?? null;
  }

  return [...entries.values()].sort(compareAssumptions);
}
