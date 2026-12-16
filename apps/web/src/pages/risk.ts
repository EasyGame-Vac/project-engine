import {
  RISK_DISPOSITION_DECISIONS,
  RISK_DISPOSITION_LABELS,
  RISK_REASON_MAX_LENGTH,
  isRiskReviewDate,
  riskDispositionStatus,
  type Command,
  type RiskDispositionDecision,
  type RiskDispositionRecord,
  type RiskDispositionStatus,
} from '@project-engine/core';

/**
 * 风险处置面板的纯函数：
 *
 * 只做标签、表单校验、过期文案与历史排序，不重新判定处置状态，也不写项目 state。
 * 状态完全来自 core 的 riskDispositionStatus；校验只提前给出可读错误，最终仍由命令层把关。
 */

/** 决策中文标签；与 core 的 risk/v1 投影、CLI 共用同一词表。 */
export const RISK_DECISION_LABEL: Record<RiskDispositionDecision, string> = RISK_DISPOSITION_LABELS;

/** 决策标签；旧事件缺失 decision 时显式「未知决策」，不猜一个默认值。 */
export function riskDecisionLabel(decision: RiskDispositionDecision | null): string {
  return decision === null ? '未知决策' : RISK_DECISION_LABEL[decision];
}

/** 处置相对复核点的状态标签：未处置 / 当前 / 已过期。 */
export const RISK_DISPOSITION_STATUS_LABEL: Record<RiskDispositionStatus, string> = {
  none: '未处置',
  current: '当前',
  expired: '已过期',
};

export function riskDispositionStatusLabel(status: RiskDispositionStatus): string {
  return RISK_DISPOSITION_STATUS_LABEL[status];
}

/**
 * 复核点的展示文案：
 * 没有处置 → 未处置；未设复核点 → 不过期；早于 today → 显式「已过期」。
 */
export function riskDispositionExpiryText(
  record: RiskDispositionRecord | null,
  today: string,
): string {
  if (record === null || record.decision === null) return '未处置';
  if (record.reviewAt === null) return '未设复核点';
  return riskDispositionStatus(record, today) === 'expired'
    ? `复核 ${record.reviewAt}（已过期）`
    : `复核 ${record.reviewAt}`;
}

/** 风险处置表单；字段与 record_risk_disposition 命令同口径。 */
export interface RiskDispositionForm {
  decision: RiskDispositionDecision;
  reason: string;
  /** 可选复核点 YYYY-MM-DD；空串表示未设置。 */
  reviewAt: string;
}

/**
 * 表单校验：与命令层同口径地提前报错。
 *
 * - 原因去空白后必须是 1–2000 字；
 * - 复核点可留空，否则必须是 YYYY-MM-DD 的真实日历日期（拒绝 2026-02-30）。
 */
export function riskDispositionFormError(form: RiskDispositionForm): string | null {
  if (!RISK_DISPOSITION_DECISIONS.includes(form.decision)) {
    return `INVALID_ARGUMENT：处置 decision 非法：${String(form.decision)}（可选 accept / mitigate / watch）`;
  }
  const reason = form.reason.trim();
  if (reason.length === 0) {
    return `INVALID_ARGUMENT：处置原因必填（去空白后 1–${RISK_REASON_MAX_LENGTH} 字）`;
  }
  if (reason.length > RISK_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：处置原因不能超过 ${RISK_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }
  const reviewAt = form.reviewAt.trim();
  if (reviewAt.length > 0 && !isRiskReviewDate(reviewAt)) {
    return `INVALID_ARGUMENT：复核日期必须是 YYYY-MM-DD 的真实日期：${reviewAt}`;
  }
  return null;
}

/**
 * 只生成命令；合法性由表单校验与服务端共同把关，页面不改 state。
 * 原因去空白；复核点留空时不传 reviewAt，与 core 的「未设置」一致。
 */
export function riskDisposeCommand(riskId: string, form: RiskDispositionForm): Command {
  const reviewAt = form.reviewAt.trim();
  return {
    type: 'record_risk_disposition',
    riskId,
    decision: form.decision,
    reason: form.reason.trim(),
    ...(reviewAt.length === 0 ? {} : { reviewAt }),
  };
}

export interface RiskHistoryEntryView {
  record: RiskDispositionRecord;
  decisionLabel: string;
  reason: string;
  reviewAt: string | null;
  expiryText: string;
  status: RiskDispositionStatus;
  statusLabel: string;
  /** 是否是处置历史里的最新一条（排序后的第一条）。 */
  latest: boolean;
}

export interface RiskHistoryView {
  /** 没有任何处置：页面显式空态，不渲染伪造结论。 */
  empty: boolean;
  total: number;
  entries: RiskHistoryEntryView[];
}

/**
 * 历史排序：revision 倒序；同一 revision 保持输入顺序。
 *
 * 输入应是 core 的 projectRiskDispositions 投影：它已在同一 revision 内按事件流倒序。
 * 这里用稳定排序，因此与 CLI 对同一份投影的顺序完全一致，不靠 eventId 或 locale 猜顺序。
 */
export function sortRiskHistory(
  records: readonly RiskDispositionRecord[],
): RiskDispositionRecord[] {
  return [...records].sort((a, b) => b.projectRevision - a.projectRevision);
}

/**
 * 处置历史视图。
 *
 * 排序后第一条标为 latest；每条的状态只由 core 的 riskDispositionStatus 决定。
 * 没有记录时 empty=true、entries 为空数组，绝不伪造一条「接受 / 缓解 / 观察」。
 */
export function riskHistoryView(
  records: readonly RiskDispositionRecord[],
  today: string,
): RiskHistoryView {
  const sorted = sortRiskHistory(records);
  return {
    empty: sorted.length === 0,
    total: sorted.length,
    entries: sorted.map((record, index) => {
      const status = riskDispositionStatus(record, today);
      return {
        record,
        decisionLabel: riskDecisionLabel(record.decision),
        reason: record.reason ?? '（未记录原因）',
        reviewAt: record.reviewAt,
        expiryText: riskDispositionExpiryText(record, today),
        status,
        statusLabel: riskDispositionStatusLabel(status),
        latest: index === 0,
      };
    }),
  };
}
