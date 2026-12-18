import {
  DomainError,
  buildRiskReview,
  type ProjectState,
  type RiskDispositionStatus,
  type RiskReview,
  type RiskReviewSignalCode,
  type RiskReviewSignalSeverity,
} from '@project-engine/core';

/**
 * 版本页「未决复查」的纯函数：
 *
 * - readRiskReviewContext：读取 risk-review/v1，失败时给出可读错误而不是抛进渲染；
 * - riskReviewSummaryLines / riskReviewTruncationLines：摘要与显式截断文案；
 * - RISK_REVIEW_SIGNAL_LABEL / riskSignalTone：固定信号码的标签与色调；
 * - riskReviewErrorView：DomainError 与普通错误的统一映射。
 *
 * 这里只读，不生成命令，也不修改 state；写入仍走 CLI 的 risk propose。
 */

/** 固定信号码的中文标签；未知码显式保留原始 code。 */
export const RISK_REVIEW_SIGNAL_LABEL: Record<RiskReviewSignalCode, string> = {
  risk_disposition_missing: '缺少处置',
  risk_disposition_expired: '处置已过期',
  risk_mitigation_unverified: '缓解未核实',
  risk_check_failed: '检查失败',
  risk_open_finding: '未决发现',
  risk_related_item_completed: '关联事项已完成',
  risk_no_related_items: '无关联事项',
  assumption_untested: '假设未审查',
  assumption_refuted_still_active: '推翻的假设仍有效',
};

/** 信号码标签；新 code 未加标签时返回 code 本身，不猜语义。 */
export function riskSignalLabel(code: RiskReviewSignalCode | string): string {
  return RISK_REVIEW_SIGNAL_LABEL[code as RiskReviewSignalCode] ?? code;
}

/** 严重度 → 现有 Tag 色调；unknown 计数用 neutral，不伪装成 info。 */
export function riskSignalTone(
  severity: RiskReviewSignalSeverity | 'unknown',
): 'danger' | 'warn' | 'accent' | 'neutral' {
  if (severity === 'attention') return 'warn';
  if (severity === 'info') return 'accent';
  return 'neutral';
}

/** 处置状态标签；none 显式「未处置」。 */
export const RISK_DISPOSITION_STATUS_LABEL: Record<RiskDispositionStatus, string> = {
  none: '未处置',
  current: '当前',
  expired: '已过期',
};

export function riskDispositionStatusLabel(status: RiskDispositionStatus): string {
  return RISK_DISPOSITION_STATUS_LABEL[status];
}

/** 计数：unknown 显式可见，绝不渲染成 0。 */
export function riskCountText(value: number | 'unknown'): string {
  return value === 'unknown' ? 'unknown' : String(value);
}

export interface RiskReviewContextView {
  ready: boolean;
  review: RiskReview | null;
  error: string | null;
  /** 风险与假设都为空：页面显式空态。 */
  empty: boolean;
  summaryLines: string[];
  truncationLines: string[];
}

export interface ReadRiskReviewOptions {
  generatedAt: string;
  version?: string;
  today?: string;
  limit?: number;
}

/** 错误映射：DomainError 保留 code，普通错误退回 message。 */
export function riskReviewErrorView(error: unknown): string {
  if (error instanceof DomainError) return `${error.code}：${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 摘要：一行一个事实；unknown 计数显式出现。 */
export function riskReviewSummaryLines(review: RiskReview): string[] {
  const risks = review.counts.risks;
  const dispositions = review.counts.dispositions;
  const memory = review.counts.assumptions.memory;
  const requirement = review.counts.assumptions.requirement;
  const lines = [
    `风险 ${risks.total}（开放 ${risks.open} / 关闭 ${risks.closed}）· 严重度未知 ${risks.severity.unknown}`,
    `处置 当前 ${dispositions.current} / 过期 ${dispositions.expired} / 未处置 ${dispositions.none}`,
    `假设 memory ${memory.total}（待审查 ${memory.open} / 推翻 ${memory.refuted} / 撤回 ${memory.retracted}）· 论证 ${requirement.total}（有效 ${requirement.active}）`,
  ];
  const attention = review.counts.signals
    .filter((entry) => entry.severity === 'attention' && entry.count > 0)
    .map((entry) => `${riskSignalLabel(entry.code)} ${entry.count}`);
  lines.push(attention.length === 0 ? '注意信号：无' : `注意信号：${attention.join(' · ')}`);
  return lines;
}

/** 截断：只有真的截断时才提示，并给出 kept/total。 */
export function riskReviewTruncationLines(review: RiskReview): string[] {
  const lines: string[] = [];
  const risks = review.truncation.risks;
  const assumptions = review.truncation.assumptions;
  if (risks.truncated) lines.push(`风险已截断：显示 ${risks.kept}/${risks.total}（上限 ${risks.limit}）`);
  if (assumptions.truncated) lines.push(`假设已截断：显示 ${assumptions.kept}/${assumptions.total}（上限 ${assumptions.limit}）`);
  return lines;
}

/**
 * 读取风险复核：成功返回投影与摘要，失败返回 ready=false 与错误文案。
 * today 不传时由 core 取 generatedAt 的日期部分，不读系统时钟。
 */
export function readRiskReviewContext(
  state: ProjectState,
  options: ReadRiskReviewOptions,
): RiskReviewContextView {
  try {
    const review = buildRiskReview(state, options);
    return {
      ready: true,
      review,
      error: null,
      empty: review.counts.risks.total === 0 && review.truncation.assumptions.total === 0,
      summaryLines: riskReviewSummaryLines(review),
      truncationLines: riskReviewTruncationLines(review),
    };
  } catch (error) {
    return {
      ready: false,
      review: null,
      error: riskReviewErrorView(error),
      empty: false,
      summaryLines: [],
      truncationLines: [],
    };
  }
}
