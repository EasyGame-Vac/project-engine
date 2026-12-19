import {
  DELIVERY_REASON_MAX_LENGTH,
  type Command,
  type DeliveryDecision,
  type DeliveryDecisionRecord,
  type DeliveryEntry,
  type DeliveryEntryCode,
  type DeliveryJudgment,
  type DeliveryReview,
  type DeliveryRuleCode,
  type DeliverySeverity,
} from '@project-engine/core';

/**
 * 交付审查摘要的纯函数：
 *
 * 只做展示分组、文案与截断，不重新判定 ready / 严重度 / 顺序。
 * 截断只影响显示文本，完整 message / closeHint 始终保留在视图里。
 */

export const DELIVERY_GROUP_ORDER: readonly DeliverySeverity[] = ['blocking', 'warning'];

const DELIVERY_GROUP_LABEL: Record<DeliverySeverity, string> = {
  blocking: '阻塞',
  warning: '提醒',
};

/** 交付级规则的固定人读标签；任务台发现没有条目时原样显示 code。 */
export const DELIVERY_RULE_LABEL: Record<DeliveryRuleCode, string> = {
  unfinished_items: '未完成事项',
  unfinished_goals: '未完成版本目标',
  proposal_pending: '待批提案',
  proposal_approved: '已批准未应用提案',
  risk_disposed: '风险处置仍有效',
  version_status: '版本状态',
  completed_item_no_independent_approval: '缺少独立审查',
  completed_item_change_after_review: '审查后仍有改动',
  completed_item_open_finding: '未处置发现',
  completed_item_refuted_challenge: '未解决的反证挑战',
  completed_item_verification_refuted: '未解决的验证反驳',
  completed_item_verification_self_only: '验证只有自证',
  completed_item_verification_stale: '验证尝试已过期',
  experience_missing: '缺少体验观察',
  experience_failed: '体验失败',
  experience_unknown: '体验结果未知',
  promise_clause_unproven: '承诺子句未证明',
  requirement_missing: '缺少问题论证',
  requirement_assumption_open: '假设待验证',
  completion_policy_unmet: '完成策略未满足',
};

/** 条目标签：交付级规则给中文标签，其它 code 原样返回，不丢信息。 */
export function deliveryEntryLabel(code: DeliveryEntryCode): string {
  return (DELIVERY_RULE_LABEL as Partial<Record<DeliveryEntryCode, string>>)[code] ?? code;
}

/** 每组默认显示的条目上限。 */
export const DELIVERY_ENTRY_LIMIT = 3;

/** 单条 message / closeHint 的显示上限；超长只截显示。 */
export const DELIVERY_TEXT_LIMIT = 80;

export interface DeliveryEntryView {
  entry: DeliveryEntry;
  /** 可读标签：交付级规则为中文，其它 code 原样。 */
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

export interface DeliveryGroupView {
  severity: DeliverySeverity;
  label: string;
  /** 截断前总数。 */
  total: number;
  /** 被截掉的数量。 */
  hidden: number;
  /** 截断后的条目（完整值仍在每个 view 里）。 */
  entries: DeliveryEntryView[];
}

export interface DeliverySummaryView {
  /** 没有任何条目：页面显式显示空态，而不是伪装成可交付。 */
  empty: boolean;
  ready: boolean;
  conclusion: string;
  blocking: number;
  warning: number;
  /** 固定顺序里的第一条 blocking；没有时为 null。 */
  firstBlocking: DeliveryEntryView | null;
  /** 固定 blocking → warning 分组；空组保留。 */
  groups: DeliveryGroupView[];
}

/** 截断显示文本：不改动传入值，完整值由调用方另行保留。 */
export function truncateDeliveryText(text: string, limit = DELIVERY_TEXT_LIMIT): string {
  if (limit < 1) return '';
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function deliveryEntryView(entry: DeliveryEntry): DeliveryEntryView {
  return {
    entry,
    codeLabel: deliveryEntryLabel(entry.code),
    message: truncateDeliveryText(entry.message),
    messageFull: entry.message,
    closeHint: truncateDeliveryText(entry.closeHint),
    closeHintFull: entry.closeHint,
  };
}

/**
 * 按固定 severity 分组并截断。
 * 输入顺序即核心的固定顺序，这里只 slice，不重排。
 */
export function groupDeliveryEntries(
  entries: readonly DeliveryEntry[],
  limit = DELIVERY_ENTRY_LIMIT,
): DeliveryGroupView[] {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`limit 必须是正整数：${limit}`);
  }
  return DELIVERY_GROUP_ORDER.map((severity) => {
    const group = entries.filter((entry) => entry.severity === severity);
    const views = group.slice(0, limit).map(deliveryEntryView);
    return {
      severity,
      label: DELIVERY_GROUP_LABEL[severity],
      total: group.length,
      hidden: group.length - views.length,
      entries: views,
    };
  });
}

/** 结论文案：只根据 ready / blocking / warning 计数生成，不新增领域判断。 */
export function deliveryConclusion(review: DeliveryReview): string {
  if (review.blocking.length === 0 && review.warning.length === 0) {
    return '没有可审查的交付条目';
  }
  if (!review.ready) {
    return `不可交付：${review.blocking.length} 条阻塞${
      review.warning.length === 0 ? '' : `，${review.warning.length} 条提醒`
    }`;
  }
  return review.warning.length === 0
    ? '可交付：没有阻塞或提醒条目'
    : `可交付：没有阻塞条目（${review.warning.length} 条提醒需复核）`;
}

/** 摘要卡片的唯一入口：结论、计数、首条 blocking 与分组。 */
export function summarizeDelivery(
  review: DeliveryReview,
  limit = DELIVERY_ENTRY_LIMIT,
): DeliverySummaryView {
  const entries = [...review.blocking, ...review.warning];
  const groups = groupDeliveryEntries(entries, limit);
  return {
    empty: entries.length === 0,
    ready: review.ready,
    conclusion: deliveryConclusion(review),
    blocking: review.blocking.length,
    warning: review.warning.length,
    firstBlocking:
      review.blocking.length === 0 ? null : deliveryEntryView(review.blocking[0]!),
    groups,
  };
}

// ---------------------------------------------------------------------------
// 交付裁决：状态文案、表单校验与历史
//
// 页面只展示与提交命令，不在这里判定门禁：
// 状态直接来自 delivery/v1 的 decision 视图（与 core deliveryShipStatus 同口径），
// 校验只提前给出可读错误，最终仍由命令层把关。
// ---------------------------------------------------------------------------

export const DELIVERY_DECISION_LABEL: Record<DeliveryDecision, string> = {
  ship: '交付（ship）',
  hold: '暂缓（hold）',
};

/** 裁决标签；旧事件缺失 decision 时显式「未知」，不猜 ship。 */
export function deliveryDecisionLabel(decision: DeliveryDecision | null): string {
  return decision === null ? '未知' : DELIVERY_DECISION_LABEL[decision];
}

/** 最新裁决的四种状态，与 core 的 DeliveryShipState 对齐（missing 在这里叫 none）。 */
export type DeliveryDecisionState = 'none' | 'hold' | 'stale' | 'current';

export interface DeliveryDecisionStatusView {
  state: DeliveryDecisionState;
  label: string;
  detail: string;
  tone: 'neutral' | 'warn' | 'danger' | 'ok';
  reason: string | null;
}

/**
 * 最新裁决的状态文案。
 *
 * 只读取 review.decision 已有字段：current / stale 由 core 计算，
 * 页面不重新比较 revision，也不把 hold 当成可交付。
 */
export function deliveryDecisionStatus(review: DeliveryReview): DeliveryDecisionStatusView {
  const latest = review.decision;
  const reason = latest?.reason ?? null;
  if (latest === null || latest.decision === null) {
    return {
      state: 'none',
      label: '未裁决',
      detail: '尚未记录交付裁决：ship 裁决对应当前 revision 后，版本才满足完成门禁。',
      tone: 'neutral',
      reason,
    };
  }
  if (latest.decision === 'hold') {
    return {
      state: 'hold',
      label: '暂缓（hold）',
      detail: `交付被 hold 暂缓${reason === null ? '' : `：${reason}`}；确认交付需要重新裁决 ship。`,
      tone: 'warn',
      reason,
    };
  }
  if (latest.current) {
    return {
      state: 'current',
      label: '有效（ship）',
      detail: `当前 revision ${review.revision} 已有 ship 裁决${
        reason === null ? '' : `：${reason}`
      }。`,
      tone: 'ok',
      reason,
    };
  }
  return {
    state: 'stale',
    label: '已过期（ship）',
    detail: `上次 ship 裁决记录于 revision ${latest.projectRevision}，已不对应当前 revision ${review.revision}；请重新裁决。`,
    tone: 'danger',
    reason,
  };
}

/** 交付裁决表单；字段与 record_delivery 命令同口径。 */
export interface DeliveryDecisionForm {
  decision: DeliveryDecision;
  reason: string;
  /** ship 且仍有 blocking 时必须显式确认。 */
  acknowledgeBlocking: boolean;
}

/**
 * 表单校验：与命令层同口径地提前报错。
 *
 * - ship / hold 的原因都必填（命令层要求去空白后 1–2000 字）；
 * - ship 且仍有 blocking 时必须显式确认，避免「没看清阻塞就交付」。
 */
export function deliveryDecisionFormError(
  form: DeliveryDecisionForm,
  review: DeliveryReview,
): string | null {
  const reason = form.reason.trim();
  if (reason.length === 0) {
    return form.decision === 'hold'
      ? 'INVALID_ARGUMENT：hold 必须填写原因'
      : 'INVALID_ARGUMENT：ship 必须填写原因';
  }
  if (reason.length > DELIVERY_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：原因不能超过 ${DELIVERY_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }
  if (form.decision === 'ship' && review.blocking.length > 0 && !form.acknowledgeBlocking) {
    return `ACKNOWLEDGEMENT_REQUIRED：仍有 ${review.blocking.length} 条阻塞，ship 前必须确认已知风险`;
  }
  return null;
}

/** ship 且仍有 blocking 时的显式提示；其它情况为 null。 */
export function deliveryDecisionWarning(
  form: DeliveryDecisionForm,
  review: DeliveryReview,
): string | null {
  if (form.decision !== 'ship' || review.blocking.length === 0) return null;
  return `仍有 ${review.blocking.length} 条阻塞：ship 会记录「已知阻塞仍然交付」，请在原因里说明依据。`;
}

/** 只生成命令；合法性由表单校验与服务端共同把关，页面不改 state。 */
export function deliveryDecisionCommand(
  versionId: string,
  form: DeliveryDecisionForm,
): Command {
  return {
    type: 'record_delivery',
    versionId,
    decision: form.decision,
    reason: form.reason.trim(),
  };
}

export interface DeliveryHistoryEntryView {
  record: DeliveryDecisionRecord;
  decisionLabel: string;
  reason: string;
  blocking: number | null;
  warning: number | null;
  /** 是否仍对应当前 revision；只有一条能为 true。 */
  current: boolean;
}

export interface DeliveryHistoryView {
  /** 没有任何裁决：页面显式空态，不渲染伪造记录。 */
  empty: boolean;
  total: number;
  entries: DeliveryHistoryEntryView[];
}

/**
 * 历史排序：revision 倒序，同一 revision 按 eventId 倒序收尾。
 * 不修改输入、不依赖 locale。
 */
export function sortDeliveryHistory(
  records: readonly DeliveryDecisionRecord[],
): DeliveryDecisionRecord[] {
  return [...records].sort(
    (a, b) => b.projectRevision - a.projectRevision || b.eventId.localeCompare(a.eventId),
  );
}

/**
 * 裁决历史视图。
 *
 * currentRevision 只用于标记仍对应当前 revision 的那条：
 * 与审查 decision.current 同口径（事件自身 revision + reviewedRevision 非空 + decision 非空）。
 * 没有记录时 empty=true、entries 为空数组，绝不伪造一条 ship / hold。
 */
export function deliveryHistoryView(
  records: readonly DeliveryDecisionRecord[],
  currentRevision: number,
): DeliveryHistoryView {
  const sorted = sortDeliveryHistory(records);
  return {
    empty: sorted.length === 0,
    total: sorted.length,
    entries: sorted.map((record) => ({
      record,
      decisionLabel: deliveryDecisionLabel(record.decision),
      reason: record.reason ?? '（未记录原因）',
      blocking: record.blocking,
      warning: record.warning,
      current:
        record.decision !== null &&
        record.reviewedRevision !== null &&
        record.projectRevision === currentRevision,
    })),
  };
}

// ---------------------------------------------------------------------------
// 版本交付判断包：页面只读展示，不重算规则、不代做裁决
// ---------------------------------------------------------------------------

/** 判断包中页面实际消费的字段；完整包见 core 的 DeliveryJudgment。 */
export type DeliveryJudgmentFacts = Pick<DeliveryJudgment, 'delivery' | 'ship' | 'allowed'>;

export interface DeliveryJudgmentOptionView {
  decision: DeliveryDecision;
  label: string;
  allowed: boolean;
  reasons: string[];
}

export interface DeliveryJudgmentView {
  /** 交付审查结论（复用 deliveryConclusion）。 */
  conclusion: string;
  /** ship 裁决状态文案（复用 deliveryDecisionStatus）。 */
  shipLabel: string;
  shipDetail: string;
  /** 当前 revision 是否已有 ship 裁决。 */
  shipCurrent: boolean;
  /** 固定 ship → hold 顺序。 */
  options: DeliveryJudgmentOptionView[];
  /** blocking → warning，逐条保留完整关闭提示。 */
  entries: DeliveryEntryView[];
  blocking: number;
  warning: number;
}

/**
 * 版本判断包的只读摘要：
 *
 * 只读取 core 已算好的 delivery / ship / allowed，不重新判定 ready、严重度或状态；
 * 页面据此展示 blocking / warning、关闭提示与允许的裁决，真正的裁决仍在既有表单里由人提交。
 */
export function deliveryJudgmentView(judgment: DeliveryJudgmentFacts): DeliveryJudgmentView {
  const status = deliveryDecisionStatus(judgment.delivery);
  return {
    conclusion: deliveryConclusion(judgment.delivery),
    shipLabel: status.label,
    shipDetail: status.detail,
    shipCurrent: judgment.ship.current,
    options: (['ship', 'hold'] as const).map((decision) => ({
      decision,
      label: deliveryDecisionLabel(decision),
      allowed: judgment.allowed[decision].allowed,
      reasons: [...judgment.allowed[decision].reasons],
    })),
    entries: [...judgment.delivery.blocking, ...judgment.delivery.warning].map(
      deliveryEntryView,
    ),
    blocking: judgment.delivery.counts.blocking,
    warning: judgment.delivery.counts.warning,
  };
}
