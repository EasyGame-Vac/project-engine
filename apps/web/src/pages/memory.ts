/**
 * 项目记忆页的纯函数：过滤、分组、状态排序、来源文案、取代链与空态。
 *
 * 口径说明：
 * - 版本 / 状态 / 字面查询由 core 的 buildProjectMemory 处理，页面不重算；
 * - 这里只做展示层的「类型过滤 + 固定状态分组」，同组内保持 core 的固定排序；
 * - 所有函数只读入参，不修改条目，也不产生任何命令。
 */
import type { MemoryEntry, MemoryKind, MemoryStatus } from '@project-engine/core';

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
