import { buildCompletionPolicy } from './completion-policy.js';
import { DomainError } from './errors.js';
import type {
  ActorType,
  CompletionRequirementCode,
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

/** 当前 ship 裁决的四种状态：未裁决 / 被 hold / ship 已过期 / 当前有效。 */
export type DeliveryShipState = 'missing' | 'hold' | 'stale' | 'current';

export interface DeliveryShipStatus {
  state: DeliveryShipState;
  latest: DeliveryDecisionRecord | null;
  /**
   * 版本完成策略现状：只读展示，不参与 ship / hold 判定。
   *
   * 策略未满足不是 hold：ship 状态保持原样，hold 也不会因为策略补齐而自动解除。
   */
  policy: DeliveryPolicyStatus;
}

/** 版本完成策略的紧凑现状：完整评估见 completion-policy/v1。 */
export interface DeliveryPolicyStatus {
  empty: boolean;
  satisfied: boolean;
  sourceEventId: string | null;
  reason: string | null;
  requirements: Array<{
    code: CompletionRequirementCode;
    satisfied: boolean;
    /** 未满足条数（含投影展示上限之外省略的条数）。 */
    unmet: number;
  }>;
  unmetTotal: number;
}

/**
 * 版本策略现状：直接复用 completion-policy/v1，不在这里重判要求。
 *
 * 只读：不写事件、不改版本字段，也不改变 ship / hold 状态。
 */
export function deliveryPolicyStatus(
  state: ProjectState,
  versionId: string,
): DeliveryPolicyStatus {
  const projection = buildCompletionPolicy(state, versionId);
  return {
    empty: projection.empty,
    satisfied: projection.satisfied,
    sourceEventId: projection.source?.eventId ?? null,
    reason: projection.source?.reason ?? null,
    requirements: projection.requirements.map((entry) => ({
      code: entry.code,
      satisfied: entry.satisfied,
      unmet: entry.unmet.length + entry.omitted,
    })),
    unmetTotal: projection.unmetTotal,
  };
}

/**
 * 当前 ship 裁决口径：命令层与判断台投影共用同一判断。
 *
 * 只有「最新裁决为 ship，且该事件就是当前 revision」才算有效：
 * 裁决之后任何写入都会推进 revision，让旧裁决过期，必须重新裁决。
 *
 * policy 只是附带的只读现状：未满足不会把 ship 改成 hold，也不会解除 hold。
 */
export function deliveryShipStatus(
  state: ProjectState,
  versionId: string,
): DeliveryShipStatus {
  const latest = latestDeliveryDecision(state, versionId);
  const policy = deliveryPolicyStatus(state, versionId);
  if (latest === null || latest.decision === null) {
    return { state: 'missing', latest, policy };
  }
  if (latest.decision === 'hold') {
    return { state: 'hold', latest, policy };
  }
  if (latest.projectRevision === state.project.revision && latest.reviewedRevision !== null) {
    return { state: 'current', latest, policy };
  }
  return { state: 'stale', latest, policy };
}

/**
 * 版本完成门禁：要求最新交付裁决是 ship 且针对当前 revision。
 *
 * - 未裁决 / 被 hold：APPROVAL_REQUIRED（需要人的交付决定）；
 * - ship 已过期：INVARIANT_VIOLATION（裁决不再对应当前状态）。
 *
 * 错误信息给出确切的下一条命令；hold 只要求重新裁决，不强迫 ship。
 */
export function assertDeliveryShipCurrent(
  state: ProjectState,
  versionId: string,
): DeliveryDecisionRecord {
  const version = state.versions[versionId];
  if (version === undefined || version.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${versionId}`, { versionId });
  }
  const { state: shipState, latest } = deliveryShipStatus(state, versionId);
  const command = `rdhub delivery record ${version.name} ship --reason <原因>`;
  if (shipState === 'current' && latest !== null) {
    return latest;
  }
  if (shipState === 'hold') {
    const reason = latest?.reason === null || latest?.reason === undefined ? '' : `：${latest.reason}`;
    throw new DomainError(
      'APPROVAL_REQUIRED',
      `版本「${version.name}」交付被 hold 暂缓${reason}；确认交付请重新裁决：${command}`,
      { versionId, decision: 'hold', eventId: latest?.eventId ?? null },
    );
  }
  if (shipState === 'stale') {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `版本「${version.name}」的交付 ship 裁决已过期（记录于 revision ${
        latest?.projectRevision ?? '未知'
      }，当前 ${state.project.revision}）；请针对当前状态重新裁决：${command}`,
      {
        versionId,
        recordedRevision: latest?.projectRevision ?? null,
        currentRevision: state.project.revision,
      },
    );
  }
  throw new DomainError(
    'APPROVAL_REQUIRED',
    `版本「${version.name}」尚未记录交付裁决；完成前必须针对当前状态记录 ship：${command}`,
    { versionId, decision: null, eventId: latest?.eventId ?? null },
  );
}
