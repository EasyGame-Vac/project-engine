import type {
  DeliveryEntry,
  DeliveryReview,
  DeliverySeverity,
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

/** 每组默认显示的条目上限。 */
export const DELIVERY_ENTRY_LIMIT = 3;

/** 单条 message / closeHint 的显示上限；超长只截显示。 */
export const DELIVERY_TEXT_LIMIT = 80;

export interface DeliveryEntryView {
  entry: DeliveryEntry;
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
