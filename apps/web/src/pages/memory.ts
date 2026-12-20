/**
 * 项目记忆页的纯函数：过滤、分组、状态排序、来源文案、取代链与空态；
 * 以及记忆维护分节的窗口输入、复核摘要、提案筛选与空态。
 *
 * 口径说明：
 * - 版本 / 状态 / 字面查询由 core 的 buildProjectMemory 处理，页面不重算；
 * - 维护窗口 / 复核计数 / 截断由 core 的 buildMemoryReview 处理，这里只做展示；
 * - 这里只做展示层的「类型过滤 + 固定状态分组」，同组内保持 core 的固定排序；
 * - 所有函数只读入参，不修改条目，也不产生任何命令。
 */
import type {
  Command,
  MemoryEntry,
  MemoryKind,
  MemoryReview,
  MemoryReviewHint,
  MemoryReviewHintCode,
  MemoryReviewHintSeverity,
  MemoryReviewTruncation,
  MemoryStatus,
  ProposalRecord,
} from '@project-engine/core';

export type MemoryStatusFilter = MemoryStatus | 'all';
export type MemoryKindFilter = MemoryKind | 'all';

/** 页面过滤条件；versionId 空串表示全部版本，query 与 PageHeader 搜索框同源。 */
export interface MemoryFilterState {
  versionId: string;
  status: MemoryStatusFilter;
  kind: MemoryKindFilter;
  query: string;
}

export const DEFAULT_MEMORY_FILTER: MemoryFilterState = {
  versionId: '',
  status: 'active',
  kind: 'all',
  query: '',
};

/** 与 core 的 KIND_RANK 一致，保证类型下拉与排序口径不各写一套。 */
export const MEMORY_KIND_ORDER: readonly MemoryKind[] = [
  'project_direction',
  'version_expectation',
  'work_verdict',
  'progress_decision',
  'progress_cognition',
  'proposal_intent',
  'proposal_rejection',
  'goal_removal',
  'inquiry_answer',
  'decision_record',
  'conclusion',
];

export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  project_direction: '项目方向',
  version_expectation: '版本预期',
  work_verdict: '回合裁决',
  progress_decision: '推进决策',
  progress_cognition: '推进认知',
  proposal_intent: '提案意图',
  proposal_rejection: '提案驳回',
  goal_removal: '目标移除',
  inquiry_answer: '问询回答',
  decision_record: '决策记录',
  conclusion: '显式结论',
};

export const MEMORY_STATUS_ORDER: readonly MemoryStatus[] = [
  'active',
  'superseded',
  'retracted',
];

export const MEMORY_STATUS_LABEL: Record<MemoryStatus, string> = {
  active: '有效',
  superseded: '已被取代',
  retracted: '已撤回',
};

/** 类型标签：显式结论带语义子类型，其它来源只用固定来源名。 */
export function memoryKindLabel(entry: MemoryEntry): string {
  const label = MEMORY_KIND_LABEL[entry.kind];
  return entry.kind === 'conclusion' && entry.conclusionKind !== null
    ? `${label}/${entry.conclusionKind}`
    : label;
}

/**
 * 只按来源类型过滤；版本 / 状态 / 字面查询已由 buildProjectMemory 过滤。
 * 返回新数组，顺序保持不变。
 */
export function filterMemoryEntries(
  entries: readonly MemoryEntry[],
  kind: MemoryKindFilter,
): MemoryEntry[] {
  return kind === 'all' ? [...entries] : entries.filter((entry) => entry.kind === kind);
}

export interface MemoryGroup {
  status: MemoryStatus;
  entries: MemoryEntry[];
}

/** 固定状态顺序分组；空组保留，页面可据此给出显式占位。 */
export function groupMemoryEntries(entries: readonly MemoryEntry[]): MemoryGroup[] {
  return MEMORY_STATUS_ORDER.map((status) => ({
    status,
    entries: entries.filter((entry) => entry.status === status),
  }));
}

/**
 * 稳定按状态排序：有效 → 已被取代 → 已撤回。
 * 同一状态内保持入参顺序（即 core 的固定排序），不重排来源。
 */
export function sortMemoryEntries(entries: readonly MemoryEntry[]): MemoryEntry[] {
  const rank = new Map(MEMORY_STATUS_ORDER.map((status, index) => [status, index]));
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort(
      (left, right) =>
        (rank.get(left.entry.status) ?? 0) - (rank.get(right.entry.status) ?? 0) ||
        left.index - right.index,
    )
    .map((item) => item.entry);
}

/** 来源文案：类型、来源 id、来源 revision 与事实时间；时间未知时不伪造。 */
export function memorySourceText(entry: MemoryEntry): string {
  const time = entry.source.time === null ? '' : ` · ${entry.source.time}`;
  return `${entry.source.type} ${entry.source.id} · revision ${entry.source.revision}${time}`;
}

export interface MemoryTextPreview {
  /** 列表用摘要，超长时以 … 结尾。 */
  summary: string;
  /** 完整原文，任何情况下都不丢。 */
  full: string;
  truncated: boolean;
}

/** 长文本摘要：只截断展示，完整值原样保留。 */
export function memoryTextPreview(text: string, limit = 140): MemoryTextPreview {
  const max = Math.max(1, limit);
  if (text.length <= max) return { summary: text, full: text, truncated: false };
  return { summary: `${text.slice(0, max - 1)}…`, full: text, truncated: true };
}

/**
 * 空态文案：先区分「项目本来就没有结论」与「过滤后为空」，
 * 再区分是类型过滤还是版本 / 状态 / 查询造成，避免把空结果说成有结论。
 */
export function memoryEmptyText(
  filter: MemoryFilterState,
  totals: { filteredTotal: number; allTotal: number },
): string {
  if (totals.allTotal === 0) {
    return '还没有可整理的结论：写下项目方向、版本预期、推进记录或提案后会自动出现。';
  }
  if (totals.filteredTotal > 0) {
    return `当前类型过滤没有匹配的结论（同条件下其它类型共 ${totals.filteredTotal} 条）。`;
  }
  const narrowed =
    filter.versionId.length > 0 ||
    filter.status !== 'all' ||
    filter.query.trim().length > 0 ||
    filter.kind !== 'all';
  if (!narrowed) {
    return `项目里已有 ${totals.allTotal} 条结论，但当前视图没有可展示的条目。`;
  }
  return `当前过滤没有匹配的结论（项目共 ${totals.allTotal} 条）：试试状态「全部」、清空查询或切换版本。`;
}

/** 取代链上的一环；entry 为 null 表示 id 存在但当前账本里找不到对应条目。 */
export interface MemoryLink {
  id: string;
  entry: MemoryEntry | null;
}

function linkTo(id: string, byId: ReadonlyMap<string, MemoryEntry>): MemoryLink {
  return { id, entry: byId.get(id) ?? null };
}

/** 详情的上下链接：被谁取代，以及本条声明取代了谁。 */
export interface MemoryDetailLinks {
  supersededBy: MemoryLink | null;
  /** null 表示旧事件没有记录 supersedes，与空数组（明确没有取代）区分。 */
  supersedes: MemoryLink[] | null;
}

export function memoryDetailLinks(
  entry: MemoryEntry,
  byId: ReadonlyMap<string, MemoryEntry>,
): MemoryDetailLinks {
  return {
    supersededBy: entry.supersededBy === null ? null : linkTo(entry.supersededBy, byId),
    supersedes:
      entry.supersedes === null ? null : entry.supersedes.map((id) => linkTo(id, byId)),
  };
}

/**
 * 沿 supersededBy 追取代链：返回后续条目（不含起点）。
 * 缺失的 id 保留为 entry=null 并停止；遇到环立即停止，绝不无限循环。
 */
export function memorySupersedeChain(
  entryId: string,
  byId: ReadonlyMap<string, MemoryEntry>,
): MemoryLink[] {
  const chain: MemoryLink[] = [];
  const seen = new Set<string>([entryId]);
  let next = byId.get(entryId)?.supersededBy ?? null;
  while (next !== null && !seen.has(next)) {
    seen.add(next);
    const link = linkTo(next, byId);
    chain.push(link);
    if (link.entry === null) break;
    next = link.entry.supersededBy;
  }
  return chain;
}

// ---------------------------------------------------------------------------
// 记忆维护：memory-review/v1 的展示层（窗口输入、摘要、提案筛选与空态）
// ---------------------------------------------------------------------------

/** 记忆草案只映射这三类命令；识别「记忆提案」只读命令类型，不重算提案状态。 */
export const MEMORY_PROPOSAL_COMMAND_TYPES: readonly Command['type'][] = [
  'record_conclusion',
  'retract_conclusion',
  'record_assumption_review',
];

export interface MemoryReviewWindowInput {
  /** since 原始输入；空串表示全部事件。 */
  since: string;
  /** 版本 id；空串表示全部版本。 */
  versionId: string;
}

export type MemoryReviewWindowResult =
  | { ok: true; since: number | null; versionId: string | null }
  | { ok: false; message: string };

/**
 * 解析维护窗口输入：只把界面文本翻译成 buildMemoryReview 的参数。
 * 是否超过当前 revision、版本是否存在仍由 core 校验并抛错，不在这里重算。
 */
export function parseMemoryReviewWindow(input: MemoryReviewWindowInput): MemoryReviewWindowResult {
  const versionId = input.versionId.trim();
  const text = input.since.trim();
  const version = versionId.length === 0 ? null : versionId;
  if (text.length === 0) return { ok: true, since: null, versionId: version };
  const since = Number(text);
  if (!Number.isInteger(since) || since < 0) {
    return { ok: false, message: `since 必须是非负整数：${input.since}` };
  }
  return { ok: true, since, versionId: version };
}

/** 窗口文案：fromRevision 为 null 表示窗口内没有事件。 */
export function memoryReviewWindowText(review: Pick<MemoryReview, 'window'>): string {
  const from = review.window.fromRevision === null ? '（无事件）' : review.window.fromRevision;
  return `revision ${from}..${review.window.toRevision}`;
}

/** 单节截断提示；未截断返回 null，页面不自己拼数字。 */
export function memoryReviewTruncationText(
  truncation: MemoryReviewTruncation,
  label: string,
): string | null {
  if (!truncation.truncated) return null;
  return `${label}已截断：共 ${truncation.total} 条，只显示 ${truncation.kept} 条（上限 ${truncation.limit}）。`;
}

/** 三节截断提示，固定顺序；没有截断时为空数组。 */
export function memoryReviewTruncationLines(review: Pick<MemoryReview, 'truncation'>): string[] {
  return [
    memoryReviewTruncationText(review.truncation.events, '事件明细'),
    memoryReviewTruncationText(review.truncation.conclusions, '有效结论'),
    memoryReviewTruncationText(review.truncation.assumptions, '开放假设'),
  ].filter((line): line is string => line !== null);
}

/** 复核包摘要：所有数字直接取自 core 投影，不在这里重算。 */
export function memoryReviewSummaryLines(review: MemoryReview): string[] {
  const conclusions = review.counts.conclusions;
  const assumptions = review.counts.assumptions;
  return [
    `${review.schemaVersion} · revision ${review.revision} · 生成于 ${review.generatedAt}`,
    `窗口 ${memoryReviewWindowText(review)} · since ${review.filter.sinceRevision ?? '全部'} · 版本 ${review.filter.versionId ?? '全部版本'} · 上限 ${review.filter.limit}`,
    `事件 ${review.counts.events} 条 · 结论 ${conclusions.total} 条（有效 ${conclusions.active} / 已被取代 ${conclusions.superseded} / 已撤回 ${conclusions.retracted}）`,
    `假设 ${assumptions.total} 条（待审查 ${assumptions.open} / 已确认 ${assumptions.confirmed} / 已推翻 ${assumptions.refuted} / 已撤回 ${assumptions.retracted}）`,
    `草案合同 ${review.outputContract.schemaVersion}：${review.outputContract.operations.join(' / ')}`,
    `边界：${review.boundary.readOnly ? '只读' : '可写'}，本次复核不写入任何领域状态。`,
  ];
}

export const MEMORY_HINT_CODE_LABEL: Record<MemoryReviewHintCode, string> = {
  version_terminal_entry_active: '版本已结束仍有有效条目',
  assumption_open: '开放假设',
  assumption_refuted_active: '被推翻假设仍有效',
  duplicate_normalized_text: '规范化文本重复',
  source_before_window_unreferenced: '来源早于窗口且无引用',
};

export const MEMORY_HINT_SEVERITY_LABEL: Record<MemoryReviewHintSeverity, string> = {
  attention: '需注意',
  info: '参考',
};

/**
 * 启发式提示行：顺序与严重度来自 core 的 hints，这里只加人读标签。
 * 提示不是审查结论，只指出注意力，不改变任何记忆状态。
 */
export function memoryReviewHintLines(hints: readonly MemoryReviewHint[]): string[] {
  return hints.map((hint) => {
    const refs = hint.refs.length === 0 ? '' : `（${hint.refs.join(', ')}）`;
    return `[${MEMORY_HINT_SEVERITY_LABEL[hint.severity]}] ${MEMORY_HINT_CODE_LABEL[hint.code]}：${hint.message}${refs} · 关闭：${hint.closeHint}`;
  });
}

/** 假设焦点：开放假设与最新审查分节文案；只展示 core 已经截断的列表。 */
export function memoryAssumptionFocusLines(
  review: Pick<MemoryReview, 'assumptions' | 'assumptionReviews'>,
): string[] {
  const open =
    review.assumptions.length === 0
      ? '开放假设：无'
      : `开放假设（${review.assumptions.length}）：${review.assumptions
          .map((entry) => memoryTextPreview(entry.text, 60).summary)
          .join('；')}`;
  const reviewed =
    review.assumptionReviews.length === 0
      ? '最新审查：无'
      : `最新审查（${review.assumptionReviews.length}）：${review.assumptionReviews
          .map(
            (entry) =>
              `${memoryTextPreview(entry.text, 60).summary} → ${entry.status}${
                entry.latestReview === null ? '' : `（r${entry.latestReview.projectRevision}）`
              }`,
          )
          .join('；')}`;
  return [open, reviewed];
}

/**
 * 事件窗口空态：只描述窗口，不把「没有事件」说成「没有结论」；
 * 结论与假设始终是当前状态，可能仍有内容。
 */
export function memoryReviewEmptyText(
  review: Pick<MemoryReview, 'counts' | 'window'>,
): string | null {
  if (review.counts.events > 0) return null;
  if (review.window.sinceRevision === null) {
    return '当前项目还没有事件：复核窗口为空。';
  }
  return `since revision ${review.window.sinceRevision} 之后没有事件：调小 since 或清空。结论与假设仍按当前状态展示。`;
}

/** 记忆提案：至少一条命令，且全部是记忆草案命令；混合计划不算。 */
export function isMemoryProposal(proposal: Pick<ProposalRecord, 'commands'>): boolean {
  return (
    proposal.commands.length > 0 &&
    proposal.commands.every((command) => MEMORY_PROPOSAL_COMMAND_TYPES.includes(command.type))
  );
}

/**
 * 待批记忆提案：状态来自 core 的 projectProposals，这里只筛选不改状态；
 * 输入顺序（最新在前）保持不变。
 */
export function pendingMemoryProposals(
  proposals: readonly ProposalRecord[],
): ProposalRecord[] {
  return proposals.filter(
    (proposal) => proposal.status === 'proposed' && isMemoryProposal(proposal),
  );
}

export interface MemoryProposalEmptyInput {
  /** 待批记忆提案数。 */
  pending: number;
  /** 该项目全部记忆提案数（含已裁决 / 已应用）。 */
  memoryTotal: number;
  /** 当前用户是否有写权限。 */
  writable: boolean;
}

/** 待批列表空态：区分只读、全部已裁决与从未有过记忆提案。 */
export function memoryProposalEmptyText(input: MemoryProposalEmptyInput): string | null {
  if (input.pending > 0) return null;
  if (!input.writable) {
    return '没有待批记忆提案；当前角色只读，可以查看，但不能在判断台裁决。';
  }
  if (input.memoryTotal > 0) {
    return '记忆提案都已裁决或应用：没有待批项。';
  }
  return '还没有记忆提案：复制复核包 JSON，用 rdhub memory propose 生成草案并记录提案。';
}

/** 只读提示：没有写权限时说明能看什么、不能做什么；有权限返回 null。 */
export function memoryMaintenancePermissionText(writable: boolean): string | null {
  return writable ? null : '只读成员可以查看维护窗口与复核包，但不能在判断台批准或驳回提案。';
}
