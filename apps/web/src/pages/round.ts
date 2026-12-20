import {
  DomainError,
  ROUND_INTENT_MAX_LENGTH,
  ROUND_REASON_MAX_LENGTH,
  ROUND_SUMMARY_MAX_LENGTH,
  summarizeRounds,
  type Command,
  type RoundFactCount,
  type RoundFactEventType,
  type RoundRecord,
  type RoundWindow,
} from '@project-engine/core';

/**
 * 推进回合的展示与表单纯函数。
 *
 * 回合、窗口与事实计数全部来自 core 的 round/v1 投影：
 * 这里只做标签、排序后的摘要与命令构造，不在浏览器重算回合规则或门禁。
 * 表单校验与命令层同口径（去空白后必填且不超上限），最终仍由服务端把关。
 */

export const ROUND_FACT_LABEL: Record<RoundFactEventType, string> = {
  'progress_record.added': '推进记录',
  'evidence.submitted': '证据',
  'criterion.checked': '条件检查',
  'challenge.recorded': '反证',
  'verification.recorded': '验证',
  'review.recorded': '审查',
};

export interface RoundFactView {
  type: RoundFactEventType;
  label: string;
  count: number;
}

/** 逐条标注事实；保留 core 的固定顺序与零计数，不增删条目。 */
export function roundFactViews(facts: readonly RoundFactCount[]): RoundFactView[] {
  return facts.map((fact) => ({
    type: fact.type,
    label: ROUND_FACT_LABEL[fact.type],
    count: fact.count,
  }));
}

export interface RoundWindowView {
  /** 窗口 revision 区间：`r3 → r7`。 */
  rangeText: string;
  /** 窗口是否已随 close 固定。 */
  stateText: string;
  /** core 固定顺序，零计数也保留。 */
  facts: RoundFactView[];
  /** 只保留有计数的条目，供紧凑展示。 */
  activeFacts: RoundFactView[];
  total: number;
}

/** 窗口只做文案：区间、是否关闭与事实计数都直接读 core 已算好的字段。 */
export function roundWindowView(window: RoundWindow): RoundWindowView {
  const facts = roundFactViews(window.facts);
  return {
    rangeText: `r${window.fromRevision} → r${window.toRevision}`,
    stateText: window.closed ? '已关闭' : `开放（至当前 r${window.toRevision}）`,
    facts,
    activeFacts: facts.filter((fact) => fact.count > 0),
    total: window.total,
  };
}

export interface RoundCloseView {
  summary: string;
  reason: string;
  closedRevision: number;
  closedAt: string;
}

export interface RoundView {
  roundId: string;
  status: 'open' | 'closed';
  statusLabel: string;
  intent: string;
  reason: string;
  openedRevision: number;
  openedAt: string;
  window: RoundWindowView;
  /** 开放回合为 null。 */
  close: RoundCloseView | null;
}

export function roundView(round: RoundRecord): RoundView {
  return {
    roundId: round.roundId,
    status: round.close === null ? 'open' : 'closed',
    statusLabel: round.close === null ? '开放' : '已关闭',
    intent: round.intent,
    reason: round.reason,
    openedRevision: round.openedRevision,
    openedAt: round.openedAt,
    window: roundWindowView(round.window),
    close:
      round.close === null
        ? null
        : {
            summary: round.close.summary,
            reason: round.close.reason,
            closedRevision: round.close.closedRevision,
            closedAt: round.close.closedAt,
          },
  };
}

export interface RoundListView {
  /** 没有任何回合：页面显式空态，而不是伪装成一轮。 */
  empty: boolean;
  /** 当前开放回合；没有时为 null。 */
  open: RoundView | null;
  /** 最近关闭回合（关闭 revision 倒序第一条）；没有时为 null。 */
  latestClosed: RoundView | null;
  closedTotal: number;
}

/**
 * 回合列表摘要：分类与顺序复用 core 的 summarizeRounds（开放按开启 revision 倒序，
 * 关闭按关闭 revision 倒序），再按 roundId 取回原始记录以保留事实计数。
 */
export function roundListView(rounds: readonly RoundRecord[]): RoundListView {
  const digest = summarizeRounds(rounds);
  const records = new Map(rounds.map((round) => [round.roundId, round]));
  const recordOf = (roundId: string): RoundRecord => {
    const record = records.get(roundId);
    if (record === undefined) {
      throw new Error(`回合摘要缺少原始记录：${roundId}`);
    }
    return record;
  };
  const open = digest.open[0];
  const latestClosed = digest.closed[0];
  return {
    empty: rounds.length === 0,
    open: open === undefined ? null : roundView(recordOf(open.roundId)),
    latestClosed:
      latestClosed === undefined ? null : roundView(recordOf(latestClosed.roundId)),
    closedTotal: digest.closed.length,
  };
}

export interface RoundOpenForm {
  intent: string;
  reason: string;
}

export interface RoundCloseForm {
  summary: string;
  reason: string;
}

export const EMPTY_ROUND_OPEN_FORM: RoundOpenForm = { intent: '', reason: '' };
export const EMPTY_ROUND_CLOSE_FORM: RoundCloseForm = { summary: '', reason: '' };

function requiredText(value: string, label: string, limit: number): string | null {
  const text = value.trim();
  if (text.length === 0) return `${label}必填`;
  if (text.length > limit) {
    return `${label}去空白后必须是 1–${limit} 字（当前 ${text.length} 字）`;
  }
  return null;
}

/** 开启表单校验：意图与原因必填且不超上限；返回 null 表示可提交。 */
export function roundOpenFormError(form: RoundOpenForm): string | null {
  return (
    requiredText(form.intent, '意图 intent', ROUND_INTENT_MAX_LENGTH) ??
    requiredText(form.reason, '原因 reason', ROUND_REASON_MAX_LENGTH)
  );
}

/** 关闭表单校验：摘要与原因必填且不超上限；返回 null 表示可提交。 */
export function roundCloseFormError(form: RoundCloseForm): string | null {
  return (
    requiredText(form.summary, '摘要 summary', ROUND_SUMMARY_MAX_LENGTH) ??
    requiredText(form.reason, '原因 reason', ROUND_REASON_MAX_LENGTH)
  );
}

/** 只构造 open_round 命令；表单非法时直接抛错（Fail Fast），命令层仍会再校验。 */
export function openRoundCommand(itemId: string, form: RoundOpenForm): Command {
  const invalid = roundOpenFormError(form);
  if (invalid !== null) throw new Error(invalid);
  return {
    type: 'open_round',
    itemId,
    intent: form.intent.trim(),
    reason: form.reason.trim(),
  };
}

/** 只构造 close_round 命令；表单非法时直接抛错（Fail Fast），命令层仍会再校验。 */
export function closeRoundCommand(itemId: string, form: RoundCloseForm): Command {
  const invalid = roundCloseFormError(form);
  if (invalid !== null) throw new Error(invalid);
  return {
    type: 'close_round',
    itemId,
    summary: form.summary.trim(),
    reason: form.reason.trim(),
  };
}

/** 统一错误文案：领域错误保留 code，其它错误只取 message。 */
export function roundErrorText(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}
