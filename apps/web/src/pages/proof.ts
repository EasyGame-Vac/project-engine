import {
  PROMISE_PROOF_GAP_CLOSE_HINTS,
  type PromiseProof,
  type PromiseProofClause,
  type PromiseProofClauseSource,
  type PromiseProofClauseStatus,
  type PromiseProofCounts,
  type PromiseProofGap,
  type PromiseProofGapCode,
  type PromiseProofGoal,
  type PromiseProofHint,
  type PromiseProofItem,
  type PromiseProofItemSummary,
  type PromiseProofSeverity,
  type PromiseProofUnknown,
  type PromiseProofUnknownCode,
} from '@project-engine/core';
import {
  ALIGNMENT_STALE_REASON_LABEL,
  ALIGNMENT_STATUS_LABEL,
  alignmentStatusTone,
} from './alignment';

/**
 * 版本「承诺证明」分节的纯展示函数。
 *
 * 边界：
 * - 全部事实来自 core 的 promise-proof/v1：这里只分组、摘要、文案与截断；
 * - 不重算 gap、严重度、上限、子句状态或版本归属，也不读写 state；
 * - gap 的关闭方式直接取 core 导出的固定提示，页面只提供复制。
 */

// ---------------------------------------------------------------------------
// 固定标签（只做人读映射，不参与判定）
// ---------------------------------------------------------------------------

export const PROOF_CLAUSE_STATUS_LABEL: Record<PromiseProofClauseStatus, string> = {
  supported: 'supported',
  explained: '已解释',
  warning: '提醒',
  blocking: '阻塞',
};

export const PROOF_CLAUSE_SOURCE_LABEL: Record<PromiseProofClauseSource, string> = {
  alignment: '对账子句',
  delivery: '版本交付（无对账回退）',
};

export const PROOF_SEVERITY_LABEL: Record<PromiseProofSeverity, string> = {
  blocking: '阻塞',
  warning: '提醒',
};

export const PROOF_GAP_LABEL: Record<PromiseProofGapCode, string> = {
  clause_unmapped: '子句未映射',
  goal_without_active_item: '目标无活跃事项',
  item_unfinished: '事项未完成',
  criterion_unmet: '必要条件未满足',
  evidence_missing: '必要条件缺证据',
  check_failed: '必要条件检查失败',
  check_stale: '必要条件检查过期',
  check_missing: '必要条件缺检查',
  review_missing: '已完成事项缺审查',
  review_rejected: '最新审查为驳回',
};

export const PROOF_UNKNOWN_LABEL: Record<PromiseProofUnknownCode, string> = {
  alignment_missing: '缺少对账',
  goal_missing: '目标不存在',
  item_progress_unknown: '事项进度未知',
  clause_text_missing: '子句文本缺失',
  goal_name_missing: '目标名缺失',
  item_missing: '事项不存在',
  item_name_missing: '事项名缺失',
  criterion_missing: '验收条件缺失',
  check_command_missing: '检查命令缺失',
  review_verdict_missing: '审查结论缺失',
  event_payload_missing: '事件 payload 缺失',
};

export type ProofTone = 'neutral' | 'warn' | 'danger' | 'ok';

// ---------------------------------------------------------------------------
// 文本与截断
// ---------------------------------------------------------------------------

/** 单行展示上限；完整值始终保留在视图里。 */
export const PROOF_TEXT_LIMIT = 120;

export interface ProofTextView {
  text: string;
  full: string;
  truncated: boolean;
  originalLength: number;
}

/** 纯截断：保留开头并显式标记；非法上限直接抛错（Fail Fast）。 */
export function truncateProofText(text: string, limit = PROOF_TEXT_LIMIT): ProofTextView {
  if (typeof text !== 'string') {
    throw new Error(`文本必须是字符串：${typeof text}`);
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`截断上限必须是正整数：${String(limit)}`);
  }
  const truncated = text.length > limit;
  return {
    text: truncated ? `${text.slice(0, limit)}…` : text,
    full: text,
    truncated,
    originalLength: text.length,
  };
}

/** core 已截断的列表：保留数与全量数都来自投影，不重新计算上限。 */
export interface ProofTruncationSource {
  truncated: boolean;
  originalCount: number;
  keptCount: number;
  limit: number;
}

/** 截断说明；未截断返回 null，页面无需自己拼文案。 */
export function proofTruncationText(
  source: ProofTruncationSource,
  unit = '条',
): string | null {
  if (!source.truncated) return null;
  return `已截断：显示 ${source.keptCount}/${source.originalCount} ${unit}（上限 ${source.limit}）`;
}

/** 子句列表的截断说明：PromiseProof 只给 truncated 与全量计数，不伪造 limit。 */
export function proofClauseTruncationText(
  proof: Pick<PromiseProof, 'truncated' | 'clauses' | 'counts'>,
): string | null {
  if (!proof.truncated) return null;
  return `已截断：仅显示 ${proof.clauses.length}/${proof.counts.clauses} 条子句；计数仍按全量统计。`;
}

// ---------------------------------------------------------------------------
// gap / hint / unknown / goal / item
// ---------------------------------------------------------------------------

export interface ProofGapView {
  code: PromiseProofGapCode;
  label: string;
  severity: PromiseProofSeverity;
  severityLabel: string;
  count: number;
  message: string;
  messageFull: string;
  messageTruncated: boolean;
  refs: string[];
  refsText: string;
  /** 固定关闭方式，直接来自 core；页面只提供复制。 */
  closeHint: string;
  truncationText: string | null;
}

export function proofGapView(gap: PromiseProofGap): ProofGapView {
  const message = truncateProofText(gap.message);
  return {
    code: gap.code,
    label: PROOF_GAP_LABEL[gap.code],
    severity: gap.severity,
    severityLabel: PROOF_SEVERITY_LABEL[gap.severity],
    count: gap.count,
    message: message.text,
    messageFull: message.full,
    messageTruncated: message.truncated,
    refs: [...gap.refs],
    refsText: gap.refs.length === 0 ? '（无引用）' : gap.refs.join('、'),
    closeHint: PROMISE_PROOF_GAP_CLOSE_HINTS[gap.code],
    truncationText: proofTruncationText(
      {
        truncated: gap.truncated,
        originalCount: gap.originalCount,
        keptCount: gap.keptCount,
        limit: gap.refLimit,
      },
      '条引用',
    ),
  };
}

export interface ProofHintView {
  code: PromiseProofGapCode;
  label: string;
  severity: PromiseProofSeverity;
  severityLabel: string;
  count: number;
  message: string;
  messageFull: string;
  messageTruncated: boolean;
  closeHint: string;
  refs: string[];
  refsText: string;
  truncationText: string | null;
  heuristicText: string;
}

export function proofHintView(hint: PromiseProofHint): ProofHintView {
  const message = truncateProofText(hint.message);
  return {
    code: hint.code,
    label: PROOF_GAP_LABEL[hint.code],
    severity: hint.severity,
    severityLabel: PROOF_SEVERITY_LABEL[hint.severity],
    count: hint.count,
    message: message.text,
    messageFull: message.full,
    messageTruncated: message.truncated,
    closeHint: hint.closeHint,
    refs: [...hint.refs],
    refsText: hint.refs.length === 0 ? '（无引用）' : hint.refs.join('、'),
    truncationText: proofTruncationText(
      {
        truncated: hint.truncated,
        originalCount: hint.originalCount,
        keptCount: hint.keptCount,
        limit: hint.refLimit,
      },
      '条引用',
    ),
    heuristicText: hint.heuristic ? '启发式提示，不是结论' : '提示',
  };
}

export interface ProofUnknownView {
  code: PromiseProofUnknownCode;
  label: string;
  count: number;
  /** core 的原文，保留「不知道」而不是补成通过。 */
  message: string;
  refs: string[];
  refsText: string;
}

export function proofUnknownView(unknown: PromiseProofUnknown): ProofUnknownView {
  return {
    code: unknown.code,
    label: PROOF_UNKNOWN_LABEL[unknown.code],
    count: unknown.count,
    message: unknown.message,
    refs: [...unknown.refs],
    refsText: unknown.refs.length === 0 ? '（无引用）' : unknown.refs.join('、'),
  };
}

export interface ProofGoalView {
  id: string;
  name: string;
  status: string;
  exists: boolean;
  cancelled: boolean;
  mapped: boolean;
  explained: boolean;
  activeItemCount: number;
  metaText: string;
}

export function proofGoalView(goal: PromiseProofGoal): ProofGoalView {
  return {
    id: goal.id,
    name: goal.name ?? '未知',
    status: goal.status ?? '未知',
    exists: goal.exists,
    cancelled: goal.cancelled,
    mapped: goal.mapped,
    explained: goal.explained,
    activeItemCount: goal.activeItemIds.length,
    metaText: [
      goal.exists ? (goal.cancelled ? '已取消' : '存在') : '不存在',
      goal.mapped ? '已映射' : '未映射',
      goal.explained ? '已解释' : null,
      `活跃事项 ${goal.activeItemIds.length}`,
    ]
      .filter((part): part is string => part !== null)
      .join(' · '),
  };
}

export interface ProofItemView {
  id: string;
  /** 缺名时显式「未知」，不用 id 顶替。 */
  name: string;
  status: string;
  progressText: string;
}

function progressText(progress: number | null): string {
  return progress === null ? '进度未知' : `${Math.round(progress * 100)}%`;
}

function proofItemView(item: PromiseProofItem): ProofItemView {
  return {
    id: item.id,
    name: item.name ?? '未知',
    status: item.status ?? '未知',
    progressText: progressText(item.progress),
  };
}

export interface ProofItemSummaryView {
  total: number;
  completed: number;
  unfinished: number;
  cancelled: number;
  inactive: number;
  progressText: string;
  summaryText: string;
  entries: ProofItemView[];
  limit: number;
  originalCount: number;
  keptCount: number;
  truncationText: string | null;
}

export function proofItemSummaryView(items: PromiseProofItemSummary): ProofItemSummaryView {
  const average = items.progress === null ? '平均进度未知' : `平均进度 ${progressText(items.progress)}`;
  return {
    total: items.total,
    completed: items.completed,
    unfinished: items.unfinished,
    cancelled: items.cancelled,
    inactive: items.inactive,
    progressText: average,
    summaryText: `事项 ${items.total} 个 · 完成 ${items.completed} · 未完成 ${items.unfinished} · 取消 ${items.cancelled} · 不活跃 ${items.inactive} · ${average}`,
    entries: items.entries.map(proofItemView),
    limit: items.limit,
    originalCount: items.originalCount,
    keptCount: items.keptCount,
    truncationText: proofTruncationText(
      {
        truncated: items.truncated,
        originalCount: items.originalCount,
        keptCount: items.keptCount,
        limit: items.limit,
      },
      '条事项',
    ),
  };
}

// ---------------------------------------------------------------------------
// 子句
// ---------------------------------------------------------------------------

export interface ProofClauseView {
  key: string;
  text: string;
  textFull: string;
  textTruncated: boolean;
  textOriginalLength: number;
  source: PromiseProofClauseSource;
  sourceLabel: string;
  status: PromiseProofClauseStatus;
  statusLabel: string;
  statusTone: ProofTone;
  supported: boolean;
  supportText: string;
  goals: ProofGoalView[];
  goalsText: string;
  items: ProofItemSummaryView;
  gaps: ProofGapView[];
}

const CLAUSE_STATUS_TONE: Record<PromiseProofClauseStatus, ProofTone> = {
  supported: 'ok',
  explained: 'neutral',
  warning: 'warn',
  blocking: 'danger',
};

export function proofClauseView(clause: PromiseProofClause): ProofClauseView {
  const text = truncateProofText(clause.text);
  const goals = clause.goals.map(proofGoalView);
  return {
    key: clause.key,
    text: text.text,
    textFull: text.full,
    textTruncated: text.truncated,
    textOriginalLength: text.originalLength,
    source: clause.source,
    sourceLabel: PROOF_CLAUSE_SOURCE_LABEL[clause.source],
    status: clause.status,
    statusLabel: PROOF_CLAUSE_STATUS_LABEL[clause.status],
    statusTone: CLAUSE_STATUS_TONE[clause.status],
    supported: clause.supported,
    supportText: clause.supported
      ? '链条没有 gap（不等于承诺已证明）'
      : '未证明：存在 gap 或未知',
    goals,
    goalsText:
      goals.length === 0
        ? '目标：无'
        : `目标：${goals.map((goal) => `${goal.name}（${goal.id}）`).join('、')}`,
    items: proofItemSummaryView(clause.items),
    gaps: clause.gaps.map(proofGapView),
  };
}

// ---------------------------------------------------------------------------
// 空态与计数
// ---------------------------------------------------------------------------

export type ProofEmptyKind = 'no-clauses' | 'no-alignment' | 'no-goals' | 'all-supported';

export interface ProofEmptyView {
  kind: ProofEmptyKind;
  title: string;
  detail: string;
  tone: ProofTone;
}

/**
 * 显式空态：无子句 / 无对账 / 无目标 / 全部 supported。
 *
 * 只读取 core 投影已有的 counts 与 unknowns，不重新判断链条是否成立。
 */
export function proofEmptyStates(proof: PromiseProof): ProofEmptyView[] {
  const states: ProofEmptyView[] = [];
  if (proof.clauses.length === 0) {
    states.push({
      kind: 'no-clauses',
      title: '没有可展示的子句',
      detail: '当前对账没有子句；先记录承诺与目标的映射，再查看承诺证明。',
      tone: 'warn',
    });
  }
  if (proof.unknowns.some((unknown) => unknown.code === 'alignment_missing')) {
    states.push({
      kind: 'no-alignment',
      title: '无对账记录',
      detail: '子句回退为版本交付，承诺到目标的映射未知；先记录承诺与目标的对账，再回来查看。',
      tone: 'warn',
    });
  }
  if (proof.counts.goals === 0) {
    const extra =
      proof.counts.cancelledGoals > 0 || proof.counts.missingGoals > 0
        ? `（已取消 ${proof.counts.cancelledGoals} · 缺失 ${proof.counts.missingGoals}）`
        : '';
    states.push({
      kind: 'no-goals',
      title: '没有可承载承诺的目标',
      detail: `该版本没有活跃目标${extra}；给版本挂载目标后再查看承诺证明。`,
      tone: 'warn',
    });
  }
  if (
    proof.clauses.length > 0 &&
    proof.unknowns.length === 0 &&
    proof.counts.supportedClauses === proof.counts.clauses
  ) {
    states.push({
      kind: 'all-supported',
      title: '全部子句 supported',
      detail: 'supported 只表示链条没有 gap，不表示承诺已被证明；仍需交付裁决与人工确认。',
      tone: 'ok',
    });
  }
  return states;
}

export interface ProofCountRow {
  key: string;
  label: string;
  value: string;
  detail: string | null;
  tone: ProofTone;
}

/** 顶层计数：数字与分组全部取 core counts，不在这里重新累计。 */
export function proofCountRows(counts: PromiseProofCounts): ProofCountRow[] {
  return [
    {
      key: 'clauses',
      label: '子句',
      value: String(counts.clauses),
      detail: `supported ${counts.supportedClauses} · 未证明 ${counts.unprovenClauses} · 已解释 ${counts.explainedClauses}`,
      tone: counts.unprovenClauses > 0 ? 'warn' : 'ok',
    },
    {
      key: 'goals',
      label: '目标',
      value: String(counts.goals),
      detail: `已取消 ${counts.cancelledGoals} · 缺失 ${counts.missingGoals}`,
      tone: counts.missingGoals > 0 ? 'warn' : 'neutral',
    },
    {
      key: 'items',
      label: '事项',
      value: String(counts.items),
      detail: `完成 ${counts.completedItems} · 未完成 ${counts.unfinishedItems} · 取消 ${counts.cancelledItems} · 不活跃 ${counts.inactiveItems}`,
      tone: counts.unfinishedItems > 0 ? 'warn' : 'neutral',
    },
    {
      key: 'gaps',
      label: 'gap',
      value: String(counts.gaps),
      detail: `阻塞 ${counts.blocking} · 提醒 ${counts.warning}`,
      tone:
        counts.blocking > 0 ? 'danger' : counts.warning > 0 ? 'warn' : counts.gaps > 0 ? 'warn' : 'ok',
    },
  ];
}

/** 非零 gap code：顺序沿用 core 的 byCode 顺序，严重度不在这里推断。 */
export function proofGapCodeRows(counts: PromiseProofCounts): ProofCountRow[] {
  return (Object.keys(counts.byCode) as PromiseProofGapCode[])
    .filter((code) => counts.byCode[code] > 0)
    .map((code) => ({
      key: code,
      label: PROOF_GAP_LABEL[code],
      value: String(counts.byCode[code]),
      detail: null,
      tone: 'neutral',
    }));
}

// ---------------------------------------------------------------------------
// 整页视图
// ---------------------------------------------------------------------------

export interface ProofVersionView {
  id: string;
  name: string;
  status: PromiseProof['version']['status'];
  delivery: string;
  deliveryText: string;
  expectation: string | null;
  expectationText: string;
  alignmentLabel: string;
  alignmentTone: ProofTone;
  staleReasonsText: string | null;
}

export interface PromiseProofView {
  schemaVersion: string;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: ProofVersionView;
  counts: PromiseProofCounts;
  countRows: ProofCountRow[];
  gapCodeRows: ProofCountRow[];
  clauses: ProofClauseView[];
  clauseTotal: number;
  clauseKept: number;
  clauseTruncationText: string | null;
  hints: ProofHintView[];
  unknowns: ProofUnknownView[];
  emptyStates: ProofEmptyView[];
  boundaryText: string;
}

/** 页面唯一入口：把 core promise-proof/v1 原样映射成可渲染视图。 */
export function promiseProofView(proof: PromiseProof): PromiseProofView {
  const version = proof.version;
  return {
    schemaVersion: proof.schemaVersion,
    generatedAt: proof.generatedAt,
    projectId: proof.projectId,
    revision: proof.revision,
    version: {
      id: version.id,
      name: version.name,
      status: version.status,
      delivery: version.delivery,
      deliveryText: version.delivery.trim().length > 0 ? version.delivery : '（未填写版本交付）',
      expectation: version.expectation,
      expectationText: version.expectation ?? '（尚未定义预期）',
      alignmentLabel: ALIGNMENT_STATUS_LABEL[version.alignment],
      alignmentTone: alignmentStatusTone(version.alignment),
      staleReasonsText:
        version.staleReasons.length === 0
          ? null
          : version.staleReasons
              .map((reason) => ALIGNMENT_STALE_REASON_LABEL[reason])
              .join('、'),
    },
    counts: proof.counts,
    countRows: proofCountRows(proof.counts),
    gapCodeRows: proofGapCodeRows(proof.counts),
    clauses: proof.clauses.map(proofClauseView),
    clauseTotal: proof.counts.clauses,
    clauseKept: proof.clauses.length,
    clauseTruncationText: proofClauseTruncationText(proof),
    hints: proof.hints.map(proofHintView),
    unknowns: proof.unknowns.map(proofUnknownView),
    emptyStates: proofEmptyStates(proof),
    boundaryText:
      '承诺证明是只读投影：supported 不写回任何字段，也不改变事项、证据或版本裁决；未知一律显式报告，不当作通过。',
  };
}
