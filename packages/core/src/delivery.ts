import type {
  ActorType,
  DeliveryDecision,
  DomainEvent,
  ProjectState,
} from './types.js';

/**
 * 交付裁决协议：人明确说「交付 / 暂缓」，事实只追加到事件流。
 *
 * 本模块不依赖 mission / plan，避免 commands → mission → plan → commands 的运行时循环；
 * 审查快照由命令层用 delivery/v1 投影算好后传入，这里只负责协议、解析与只读投影。
 */

/** delivery.recorded 事件类型；与 DomainEventType 保持一致。 */
export const DELIVERY_DECISION_EVENT_TYPE = 'delivery.recorded' as const;

/** 裁决原因长度上限；命令层与 schema 校验共用同一口径。 */
export const DELIVERY_REASON_MAX_LENGTH = 2000;

/** 一条交付裁决事实：事件 payload + 事件元信息；旧事件缺失字段为 null。 */
export interface DeliveryDecisionRecord {
  deliveryId: string | null;
  versionId: string | null;
  decision: DeliveryDecision | null;
  reason: string | null;
  reviewedRevision: number | null;
  blocking: number | null;
  warning: number | null;
  /** 旧事件缺失或格式非法为 null；空数组表示当时没有条目。 */
  findingKeys: string[] | null;
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

/** 记录裁决时的 delivery/v1 快照。 */
export interface DeliveryDecisionSnapshot {
  blocking: number;
  warning: number;
  findingKeys: string[];
}

/** 生成快照所需的审查事实；结构兼容 DeliveryReview，避免反向依赖。 */
export interface DeliveryReviewFacts {
  counts: { blocking: number; warning: number };
  blocking: readonly { code: string; entityId: string }[];
  warning: readonly { code: string; entityId: string }[];
}

/** 条目键：code 与实体 id 一起定位一条发现。 */
export function deliveryFindingKey(entry: { code: string; entityId: string }): string {
  return `${entry.code}:${entry.entityId}`;
}

/**
 * 把 delivery/v1 审查压成裁决快照。
 *
 * findingKeys 固定 blocking 在前、warning 在后，
 * 因此前 `blocking` 个键就是当时的 blocking 键（审查据此判断「记录了哪些 blocking 键」）。
 */
export function deliveryDecisionSnapshot(review: DeliveryReviewFacts): DeliveryDecisionSnapshot {
  return {
    blocking: review.counts.blocking,
    warning: review.counts.warning,
    findingKeys: [...review.blocking, ...review.warning].map(deliveryFindingKey),
  };
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function integerOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function decisionOf(value: unknown): DeliveryDecision | null {
  return value === 'ship' || value === 'hold' ? value : null;
}

function keysOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/** 解析单条 delivery.recorded 事件；不是该类型返回 null。 */
export function deliveryDecisionOfEvent(event: DomainEvent): DeliveryDecisionRecord | null {
  if (event.type !== DELIVERY_DECISION_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  return {
    deliveryId: textOf(payload['deliveryId']),
    versionId: textOf(payload['versionId']),
    decision: decisionOf(payload['decision']),
    reason: textOf(payload['reason']),
    reviewedRevision: integerOf(payload['reviewedRevision']),
    blocking: integerOf(payload['blocking']),
    warning: integerOf(payload['warning']),
    findingKeys: keysOf(payload['findingKeys']),
    projectId: event.projectId,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/**
 * 全部交付裁决投影：按 revision 倒序，最新裁决在前。
 * 同一 revision 保持事件流倒序，排序稳定且不依赖 locale。
 */
export function projectDeliveryDecisions(state: ProjectState): DeliveryDecisionRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const records: Array<{ record: DeliveryDecisionRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = deliveryDecisionOfEvent(event);
    if (record !== null) records.push({ record, index });
  });
  records.sort(
    (a, b) => b.record.projectRevision - a.record.projectRevision || b.index - a.index,
  );
  return records.map((entry) => entry.record);
}

/** 指定版本的最新裁决；没有记录返回 null。 */
export function latestDeliveryDecision(
  state: ProjectState,
  versionId: string,
): DeliveryDecisionRecord | null {
  return (
    projectDeliveryDecisions(state).find((record) => record.versionId === versionId) ?? null
  );
}
