import type {
  DomainEvent,
  ProjectState,
  RiskDispositionDecision,
  RiskDispositionRecord,
} from './types.js';

/**
 * 风险处置协议：把「接受 / 缓解 / 观察」记录成可审计的事实。
 *
 * 本模块只做解析与只读投影，不修改风险事项本身：
 * 处置 ≠ 关闭，风险仍由 complete_node / cancel_node 结束。
 */

/** 风险处置投影的协议版本。 */
export const RISK_SCHEMA_VERSION = 'risk/v1' as const;

/** risk.disposition_recorded 事件类型；与 DomainEventType 保持一致。 */
export const RISK_DISPOSITION_EVENT_TYPE = 'risk.disposition_recorded' as const;

/** 合法的处置决策；命令层与界面共用同一枚举。 */
export const RISK_DISPOSITION_DECISIONS: readonly RiskDispositionDecision[] = [
  'accept',
  'mitigate',
  'watch',
];

/** 处置原因长度上限；命令层与 schema 校验共用同一口径。 */
export const RISK_REASON_MAX_LENGTH = 2000;

/** 处置相对复核点的状态：未处置 / 当前有效 / 已过期。 */
export type RiskDispositionStatus = 'none' | 'current' | 'expired';

/** YYYY-MM-DD 且必须是真实日历日期（拒绝 2026-02-30）。 */
export function isRiskReviewDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function decisionOf(value: unknown): RiskDispositionDecision | null {
  return value === 'accept' || value === 'mitigate' || value === 'watch' ? value : null;
}

/** 解析单条 risk.disposition_recorded 事件；不是该类型返回 null。 */
export function riskDispositionOfEvent(event: DomainEvent): RiskDispositionRecord | null {
  if (event.type !== RISK_DISPOSITION_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  return {
    dispositionId: textOf(payload['dispositionId']),
    riskId: textOf(payload['riskId']),
    decision: decisionOf(payload['decision']),
    reason: textOf(payload['reason']),
    reviewAt: textOf(payload['reviewAt']),
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/**
 * 全部风险处置投影：按 revision 倒序，最新的在前。
 * 同一 revision 保持事件流倒序，排序稳定且不依赖 locale。
 */
export function projectRiskDispositions(state: ProjectState): RiskDispositionRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const records: Array<{ record: RiskDispositionRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = riskDispositionOfEvent(event);
    if (record !== null) records.push({ record, index });
  });
  records.sort(
    (a, b) => b.record.projectRevision - a.record.projectRevision || b.index - a.index,
  );
  return records.map((entry) => entry.record);
}

/** 指定风险的最新处置；没有记录或旧事件缺少 riskId 时不匹配，返回 null。 */
export function latestRiskDisposition(
  state: ProjectState,
  riskId: string,
): RiskDispositionRecord | null {
  return projectRiskDispositions(state).find((record) => record.riskId === riskId) ?? null;
}

/**
 * 处置相对复核点的状态；today 由调用方注入（YYYY-MM-DD），便于测试与重放。
 *
 * - 没有处置（或旧事件没有 decision）：none；
 * - 未设复核点：current（没有到期日）；
 * - reviewAt 早于 today：expired；否则 current。
 */
export function riskDispositionStatus(
  record: RiskDispositionRecord | null,
  today: string,
): RiskDispositionStatus {
  if (record === null || record.decision === null) return 'none';
  const reviewAt = record.reviewAt;
  if (reviewAt === null || !isRiskReviewDate(reviewAt) || !isRiskReviewDate(today)) {
    return 'current';
  }
  return reviewAt < today ? 'expired' : 'current';
}
