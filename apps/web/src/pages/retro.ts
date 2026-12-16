import {
  LIFECYCLE_STATUSES,
  type DeliveryShipState,
  type LifecycleStatus,
  type RetroDebt,
  type RetroDebtCode,
  type RetroDebtSeverity,
  type RetroItems,
  type RetroRisk,
  type RetroRiskSummary,
  type RiskDispositionStatus,
  type VersionRetro,
} from '@project-engine/core';
import { riskDecisionLabel, riskDispositionStatusLabel } from './risk';

/**
 * 版本复盘摘要的纯函数：
 *
 * 只做展示分组、文案、空态与截断，不重新判定债务、严重度或顺序。
 * 截断只影响显示文本，完整 message / closeHint 始终保留在视图里。
 */

export const RETRO_DEBT_GROUP_ORDER: readonly RetroDebtSeverity[] = ['blocking', 'warning'];

const RETRO_DEBT_GROUP_LABEL: Record<RetroDebtSeverity, string> = {
  blocking: '阻塞',
  warning: '提醒',
};

/** 风险处置分组的固定顺序：需要行动（已过期）在前，再当前有效、未处置。 */
export const RETRO_RISK_GROUP_ORDER: readonly RiskDispositionStatus[] = [
  'expired',
  'current',
  'none',
];

const RETRO_RISK_GROUP_LABEL: Record<RiskDispositionStatus, string> = {
  expired: '已过期',
  current: '当前有效',
  none: '未处置',
};

/** 每组默认显示的债务条数。 */
export const RETRO_DEBT_ENTRY_LIMIT = 3;

/** 单条 message / closeHint 的显示上限；超长只截显示。 */
export const RETRO_TEXT_LIMIT = 80;

const STATUS_LABEL: Record<LifecycleStatus, string> = {
  draft: '草稿',
  not_started: '未开始',
  in_progress: '进行中',
  review: '验收中',
  completed: '已完成',
  paused: '已暂停',
  cancelled: '已取消',
};

const DELIVERY_STATE_LABEL: Record<DeliveryShipState, string> = {
  missing: '未裁决',
  hold: '暂缓（hold）',
  stale: '裁决已过期',
  current: '有效（ship）',
};

export interface RetroDebtEntryView {
  debt: RetroDebt;
  /** code 的中文标签；没有约定时就是原 code。 */
  codeLabel: string;
  /** 显示用（可能截断）。 */
  message: string;
  /** 完整说明，永不截断。 */
  messageFull: string;
  /** 显示用（可能截断）。 */
  closeHint: string;
  /** 完整关闭方式，永不截断。 */
  closeHintFull: string;
}

/**
 * 债务 code 的中文标签：只翻译已有明确语义的 code，
 * 其余保持原 code，避免猜测或改写核心的固定规则。
 */
const RETRO_DEBT_CODE_LABEL: Partial<Record<RetroDebtCode, string>> = {
  risk_disposition_expired: '风险处置已过期',
  risk_accepted_without_review: '风险已接受但无复核点',
};

export function retroDebtCodeLabel(code: RetroDebtCode): string {
  return RETRO_DEBT_CODE_LABEL[code] ?? code;
}

export interface RetroDebtGroupView {
  severity: RetroDebtSeverity;
  label: string;
  /** 截断前总数。 */
  total: number;
  /** 被截掉的数量。 */
  hidden: number;
  /** 截断后的条目（完整值仍在每个 view 里）。 */
  entries: RetroDebtEntryView[];
}

export interface RetroEmptyState {
  /** 没有目标、事项、风险或检查：页面必须显式说明，而不是伪装成有内容。 */
  empty: boolean;
  title: string;
  detail: string;
}

/** 风险分节的一条展示：最新处置的中文标签与复核点文案。 */
export interface RetroRiskEntryView {
  risk: RetroRisk;
  decisionLabel: string;
  reason: string;
  reviewAt: string | null;
  status: RiskDispositionStatus;
  statusLabel: string;
  /** 复核点文案：未设置 / 有效 / 已过期；完整 reviewAt 单独保留。 */
  reviewText: string;
}

export interface RetroRiskGroupView {
  status: RiskDispositionStatus;
  label: string;
  total: number;
  entries: RetroRiskEntryView[];
}

/** 只把最新处置转成展示文案，不重算状态（状态来自核心 risk/v1 投影）。 */
export function retroRiskEntryView(risk: RetroRisk): RetroRiskEntryView {
  const disposition = risk.disposition;
  return {
    risk,
    decisionLabel: riskDecisionLabel(disposition.decision),
    reason: disposition.reason ?? '（未记录原因）',
    reviewAt: disposition.reviewAt,
    status: disposition.status,
    statusLabel: riskDispositionStatusLabel(disposition.status),
    reviewText:
      disposition.reviewAt === null
        ? '未设复核点'
        : disposition.status === 'expired'
          ? `复核 ${disposition.reviewAt}（已过期）`
          : `复核 ${disposition.reviewAt}`,
  };
}

/**
 * 风险按处置状态分组：固定 已过期 → 当前有效 → 未处置，空组保留。
 * 输入顺序即核心的固定顺序，这里只过滤，不重排。
 */
export function groupRetroRisks(risks: readonly RetroRisk[]): RetroRiskGroupView[] {
  return RETRO_RISK_GROUP_ORDER.map((status) => {
    const entries = risks
      .filter((risk) => risk.disposition.status === status)
      .map(retroRiskEntryView);
    return {
      status,
      label: RETRO_RISK_GROUP_LABEL[status],
      total: entries.length,
      entries,
    };
  });
}

/** 风险摘要文案：已接受 / 已过期，直接使用核心计数，不在页面重新判定。 */
export function retroRiskText(summary: RetroRiskSummary): string {
  return `风险处置：已接受 ${summary.accepted} 条 · 已过期 ${summary.expired} 条`;
}

export interface RetroSummaryView {
  /** 当前预期；未定义时为 null。 */
  expectation: string | null;
  /** 预期修订数；没有预期为 0。 */
  expectationRevisions: number;
  /** 事项计数文案（未知进度单独说明）。 */
  itemsText: string;
  deliveryLabel: string;
  deliveryDetail: string;
  /** 风险处置计数文案：已接受 / 已过期。 */
  riskText: string;
  /** 固定 已过期 → 当前有效 → 未处置 分组；空组保留。 */
  riskGroups: RetroRiskGroupView[];
  /** 固定顺序里的第一条债务；没有时为 null。 */
  firstDebt: RetroDebtEntryView | null;
  /** 固定 blocking → warning 分组；空组保留。 */
  groups: RetroDebtGroupView[];
  emptyState: RetroEmptyState;
}

/** 截断显示文本：不改动传入值，完整值由调用方另行保留。 */
export function truncateRetroText(text: string, limit = RETRO_TEXT_LIMIT): string {
  if (limit < 1) return '';
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function retroDebtEntryView(debt: RetroDebt): RetroDebtEntryView {
  return {
    debt,
    codeLabel: retroDebtCodeLabel(debt.code),
    message: truncateRetroText(debt.message),
    messageFull: debt.message,
    closeHint: truncateRetroText(debt.closeHint),
    closeHintFull: debt.closeHint,
  };
}

/**
 * 按固定 severity 分组并截断。
 * 输入顺序即核心的固定顺序，这里只 slice，不重排。
 */
export function groupRetroDebts(
  debts: readonly RetroDebt[],
  limit = RETRO_DEBT_ENTRY_LIMIT,
): RetroDebtGroupView[] {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`limit 必须是正整数：${limit}`);
  }
  return RETRO_DEBT_GROUP_ORDER.map((severity) => {
    const group = debts.filter((debt) => debt.severity === severity);
    const views = group.slice(0, limit).map(retroDebtEntryView);
    return {
      severity,
      label: RETRO_DEBT_GROUP_LABEL[severity],
      total: group.length,
      hidden: group.length - views.length,
      entries: views,
    };
  });
}

/** 事项计数文案：只陈述事实，未知进度始终与 0 区分。 */
export function retroItemsText(items: RetroItems): string {
  const statuses = LIFECYCLE_STATUSES.filter((status) => items.byStatus[status] > 0)
    .map((status) => `${STATUS_LABEL[status]} ${items.byStatus[status]}`)
    .join(' · ');
  const head =
    items.total === 0
      ? '共 0 个事项'
      : `共 ${items.total} 个事项${statuses === '' ? '' : `：${statuses}`}`;
  return `${head}；重开 ${items.reopenedCount} 个（${items.reopenTotal} 次）；未知进度 ${items.unknownProgressCount} 个`;
}

/** 交付裁决的一句说明；不在页面重新比较 revision。 */
function deliveryDetail(retro: VersionRetro): string {
  const delivery = retro.delivery;
  if (delivery.state === 'missing') return '尚未记录交付裁决';
  if (delivery.state === 'hold') {
    return `交付被 hold 暂缓${delivery.reason === null ? '' : `：${delivery.reason}`}`;
  }
  if (delivery.state === 'stale') {
    return `裁决记录于 revision ${delivery.projectRevision ?? '未知'}，当前 ${retro.revision}`;
  }
  return `ship 对应当前 revision ${retro.revision}`;
}

/**
 * 空态只描述结构事实：没有目标 / 事项 / 风险 / 检查。
 * 结构为空但仍有债务时，明确保留债务数量，避免把「空」读成「无事可做」。
 */
export function retroEmptyState(retro: VersionRetro): RetroEmptyState {
  const empty =
    retro.goals.length === 0 &&
    retro.items.total === 0 &&
    retro.risks.length === 0 &&
    retro.checks.total === 0;
  if (!empty) return { empty: false, title: '', detail: '' };
  return {
    empty: true,
    title: '空版本',
    detail:
      retro.debts.length === 0
        ? '没有目标、事项、风险、验收检查或债务。'
        : `没有目标、事项、风险或验收检查；仍有 ${retro.debts.length} 条债务待处理。`,
  };
}

/** 摘要卡片的唯一入口：承诺、事项计数、交付状态、首条债务与分组。 */
export function summarizeRetro(
  retro: VersionRetro,
  limit = RETRO_DEBT_ENTRY_LIMIT,
): RetroSummaryView {
  const groups = groupRetroDebts(retro.debts, limit);
  return {
    expectation: retro.target.expectation,
    expectationRevisions: retro.target.expectationRevisions,
    itemsText: retroItemsText(retro.items),
    deliveryLabel: DELIVERY_STATE_LABEL[retro.delivery.state],
    deliveryDetail: deliveryDetail(retro),
    riskText: retroRiskText(retro.riskSummary),
    riskGroups: groupRetroRisks(retro.risks),
    firstDebt: retro.debts.length === 0 ? null : retroDebtEntryView(retro.debts[0]!),
    groups,
    emptyState: retroEmptyState(retro),
  };
}
