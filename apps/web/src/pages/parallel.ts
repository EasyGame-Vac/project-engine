import {
  buildWorkParallel,
  type BuildWorkParallelOptions,
  type LifecycleStatus,
  type ProjectState,
  type WorkParallelConflict,
  type WorkParallelConflictKind,
  type WorkParallelCounts,
  type WorkParallelItem,
  type WorkParallelLease,
  type WorkParallelProjection,
  type WorkParallelReasonCode,
  type WorkParallelRound,
  type WorkParallelSection,
  type WorkParallelWarning,
  type WorkParallelWarningCode,
  type WorkParallelWave,
} from '@project-engine/core';

/**
 * 版本「并行开工」分节的纯展示函数。
 *
 * 边界：
 * - 唯一事实来源是 core 的 work-parallel/v1：`parallelView` 只调用 `buildWorkParallel`，
 *   其余函数只对已构建投影做标签、分组与文案，不重算波次、冲突、计数或截断；
 * - 不读系统时钟：generatedAt / now 全部由调用方注入；
 * - 只读：这里不生成任何命令，也不提供认领、交还、批准或应用操作；
 * - 并行只是建议，不是锁，也不是门禁；租约是事实，不是并发锁。
 */

/** 页面固定声明：本分节只读，写入必须回到既有命令入口。 */
export const PARALLEL_READ_ONLY_NOTE =
  '只读：本分节不提供认领、交还、批准或应用操作；并行只是建议，不是锁，也不是门禁。' as const;

export const WORK_PARALLEL_CONFLICT_LABEL: Record<WorkParallelConflictKind, string> = {
  path_overlap: '声明路径重叠',
  unknown_footprint: '未知足迹（同系统保守串行）',
};

export const WORK_PARALLEL_WARNING_LABEL: Record<WorkParallelWarningCode, string> = {
  unknown_footprint_cross_system: '未知足迹 · 跨系统仅提示',
  empty_paths: '已声明路径但为空',
};

export const WORK_PARALLEL_REASON_LABEL: Record<WorkParallelReasonCode, string> = {
  excluded_completed: '已完成',
  excluded_cancelled: '已取消',
  review_pending: '待审查',
  occupied_lease: '已有租约',
  occupied_round: '开放回合',
  blocked_external: '版本外前置',
  blocked_internal: '版本内前置',
  path_conflict: '路径冲突',
  unknown_footprint: '未知足迹',
  unknown_footprint_cross_system: '跨系统提示',
  empty_paths: '空路径声明',
};

export interface ParallelReasonView {
  code: WorkParallelReasonCode;
  label: string;
  message: string;
}

export interface ParallelItemView {
  itemId: string;
  itemName: string;
  status: LifecycleStatus;
  wave: number | null;
  assignable: boolean;
  systems: string[];
  pathsDeclared: boolean;
  paths: string[];
  pathsText: string;
  dependsOn: string[];
  blockedExternal: string[];
  blockedInternal: string[];
  conflicts: string[];
  lease: WorkParallelLease | null;
  leaseText: string | null;
  openRound: WorkParallelRound | null;
  roundText: string | null;
  reasons: ParallelReasonView[];
}

/** 单条事项：字段原样搬运，只补人读路径 / 租约 / 回合文案。 */
export function parallelItemView(item: WorkParallelItem): ParallelItemView {
  const pathsText = !item.pathsDeclared
    ? '未声明（未知足迹）'
    : item.paths.length === 0
      ? '已声明但为空（空声明不等于没有足迹）'
      : item.paths.join('、');
  const leaseText =
    item.lease === null
      ? null
      : `租约 ${item.lease.leaseId} · 持有人 ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt}`;
  const roundText =
    item.openRound === null
      ? null
      : `回合 ${item.openRound.roundId} · ${item.openRound.intent} · 开启于 ${item.openRound.openedAt}`;
  return {
    itemId: item.itemId,
    itemName: item.itemName,
    status: item.status,
    wave: item.wave,
    assignable: item.assignable,
    systems: [...item.systems],
    pathsDeclared: item.pathsDeclared,
    paths: [...item.paths],
    pathsText,
    dependsOn: [...item.dependsOn],
    blockedExternal: [...item.blockedExternal],
    blockedInternal: [...item.blockedInternal],
    conflicts: [...item.conflicts],
    lease: item.lease,
    leaseText,
    roundText,
    openRound: item.openRound,
    reasons: item.reasons.map((reason) => ({
      code: reason.code,
      label: WORK_PARALLEL_REASON_LABEL[reason.code],
      message: reason.message,
    })),
  };
}

export interface ParallelWaveView {
  wave: number;
  total: number;
  kept: number;
  truncated: boolean;
  headerText: string;
  truncationText: string | null;
  items: ParallelItemView[];
}

/** 单个波次：保持投影顺序与编号，只补标题与截断说明。 */
export function parallelWaveView(wave: WorkParallelWave): ParallelWaveView {
  const kept = wave.items.length;
  return {
    wave: wave.wave,
    total: wave.total,
    kept,
    truncated: wave.truncated,
    headerText: `波次 ${wave.wave} · ${kept}/${wave.total}`,
    truncationText: wave.truncated
      ? `波次 ${wave.wave}：只显示 ${kept}/${wave.total}（已截断）`
      : null,
    items: wave.items.map(parallelItemView),
  };
}

export interface ParallelSectionView<T> {
  entries: T[];
  total: number;
  kept: number;
  truncated: boolean;
  truncationText: string | null;
}

/** 分节包装：只映射条目并复述 core 的 total / truncated，不改变数量。 */
export function parallelSectionView<T, V>(
  title: string,
  section: WorkParallelSection<T>,
  map: (entry: T) => V,
): ParallelSectionView<V> {
  const entries = section.entries.map(map);
  return {
    entries,
    total: section.total,
    kept: entries.length,
    truncated: section.truncated,
    truncationText: section.truncated
      ? `${title}：只显示 ${entries.length}/${section.total}（已截断）`
      : null,
  };
}

export interface ParallelConflictView {
  key: string;
  kind: WorkParallelConflictKind;
  kindLabel: string;
  itemIds: [string, string];
  paths: string[];
  pathsText: string;
  systemIds: string[];
  systemsText: string;
}

export function parallelConflictView(conflict: WorkParallelConflict): ParallelConflictView {
  return {
    key: `${conflict.kind}:${conflict.itemIds.join('|')}:${conflict.paths.join(',')}`,
    kind: conflict.kind,
    kindLabel: WORK_PARALLEL_CONFLICT_LABEL[conflict.kind],
    itemIds: [conflict.itemIds[0], conflict.itemIds[1]],
    paths: [...conflict.paths],
    pathsText: conflict.paths.length === 0 ? '（无共享路径）' : conflict.paths.join('、'),
    systemIds: [...conflict.systemIds],
    systemsText: conflict.systemIds.length === 0 ? '（无共同系统）' : conflict.systemIds.join('、'),
  };
}

export interface ParallelWarningView {
  key: string;
  code: WorkParallelWarningCode;
  label: string;
  message: string;
  itemIds: string[];
  systemIds: string[];
}

export function parallelWarningView(warning: WorkParallelWarning): ParallelWarningView {
  return {
    key: `${warning.code}:${warning.itemIds.join('|')}:${warning.systemIds.join(',')}`,
    code: warning.code,
    label: WORK_PARALLEL_WARNING_LABEL[warning.code],
    message: warning.message,
    itemIds: [...warning.itemIds],
    systemIds: [...warning.systemIds],
  };
}

export interface ParallelUnknownFootprintView {
  /** 波次内未声明路径的事项（保持投影顺序）。 */
  undeclared: ParallelItemView[];
  /** 已声明但路径列表为空的事项。 */
  emptyDeclared: ParallelItemView[];
  /** core 给出的跨系统提示：只提示，不声称安全。 */
  crossSystem: ParallelWarningView[];
  empty: boolean;
  text: string;
}

/** 未知足迹分组：只过滤投影已有字段与警告，不重新判断是否冲突。 */
export function parallelUnknownFootprint(
  projection: WorkParallelProjection,
): ParallelUnknownFootprintView {
  const waveItems = projection.waves.flatMap((wave) => wave.items);
  const undeclared = waveItems
    .filter((item) => !item.pathsDeclared)
    .map(parallelItemView);
  const emptyDeclared = waveItems
    .filter((item) => item.pathsDeclared && item.paths.length === 0)
    .map(parallelItemView);
  const crossSystem = projection.warnings.entries
    .filter((warning) => warning.code === 'unknown_footprint_cross_system')
    .map(parallelWarningView);
  const empty = undeclared.length === 0 && emptyDeclared.length === 0 && crossSystem.length === 0;
  const text =
    projection.counts.assignable === 0
      ? '没有可开工事项：未知足迹规则本次没有参与判断。'
      : empty
        ? '没有未知足迹：波次内事项都已声明路径。'
        : `未知足迹：${undeclared.length} 个波次事项未声明路径 · ${emptyDeclared.length} 个已声明但为空 · ${crossSystem.length} 条跨系统提示（仅提示，不声称安全）。`;
  return { undeclared, emptyDeclared, crossSystem, empty, text };
}

export type ParallelEmptyKind = 'empty_version' | 'all_occupied' | 'no_waves';

export interface ParallelEmptyState {
  kind: ParallelEmptyKind;
  title: string;
  detail: string;
}

/** 空态：只在没有波次时给出；计数全部来自投影。 */
export function parallelEmptyState(
  projection: WorkParallelProjection,
): ParallelEmptyState | null {
  if (projection.waves.length > 0) return null;
  const counts = projection.counts;
  if (counts.leaves === 0) {
    return {
      kind: 'empty_version',
      title: '空版本',
      detail: '版本子树内没有未删除叶子事项，没有可安排的并行工作。',
    };
  }
  if (counts.occupied === counts.leaves) {
    return {
      kind: 'all_occupied',
      title: '全部被占用',
      detail: `${counts.leaves} 个叶子事项都有有效租约或开放回合，没有可开工波次。`,
    };
  }
  return {
    kind: 'no_waves',
    title: '没有可开工波次',
    detail: `可开工 0 · 已占用 ${counts.occupied} · 待审查 ${counts.review} · 阻塞 ${counts.blocked} · 终态排除 ${counts.excluded}。`,
  };
}

export interface ParallelTruncationView {
  key: string;
  label: string;
  text: string;
}

/** 显式截断清单：波次与每个分节都从投影的 total / truncated 复述。 */
export function parallelTruncations(
  projection: WorkParallelProjection,
): ParallelTruncationView[] {
  const result: ParallelTruncationView[] = [];
  for (const wave of projection.waves) {
    if (!wave.truncated) continue;
    result.push({
      key: `wave:${wave.wave}`,
      label: `波次 ${wave.wave}`,
      text: `波次 ${wave.wave}：只显示 ${wave.items.length}/${wave.total}（limit ${projection.limit}，已截断）`,
    });
  }
  const sections: Array<[string, string, WorkParallelSection<unknown>]> = [
    ['conflicts', '冲突', projection.conflicts],
    ['warnings', '足迹提示', projection.warnings],
    ['review', '待审查', projection.review],
    ['occupied', '已占用', projection.occupied],
    ['blocked', '阻塞', projection.blocked],
    ['excluded', '终态排除', projection.excluded],
  ];
  for (const [key, label, section] of sections) {
    if (!section.truncated) continue;
    result.push({
      key,
      label,
      text: `${label}：只显示 ${section.entries.length}/${section.total}（limit ${projection.limit}，已截断）`,
    });
  }
  return result;
}

export interface ParallelCountView {
  key: keyof WorkParallelCounts;
  label: string;
  value: number;
}

const PARALLEL_COUNT_LABEL: Record<keyof WorkParallelCounts, string> = {
  leaves: '叶子',
  excluded: '终态排除',
  completed: '已完成',
  cancelled: '已取消',
  review: '待审查',
  occupied: '已占用',
  blocked: '阻塞',
  assignable: '可开工',
  conflicted: '有冲突',
  undeclared: '未声明路径',
  waves: '波次',
};

const PARALLEL_COUNT_ORDER = Object.keys(
  PARALLEL_COUNT_LABEL,
) as Array<keyof WorkParallelCounts>;

export function parallelCountViews(
  counts: WorkParallelCounts,
): ParallelCountView[] {
  return PARALLEL_COUNT_ORDER.map((key) => ({
    key,
    label: PARALLEL_COUNT_LABEL[key],
    value: counts[key],
  }));
}

/** 计数摘要：完成 / 取消单列在排除之后，与协议语义一致。 */
export function parallelCountsSummary(counts: WorkParallelCounts): string {
  return (
    `叶子 ${counts.leaves} · 排除 ${counts.excluded}（完成 ${counts.completed} / 取消 ${counts.cancelled}）` +
    ` · 待审查 ${counts.review} · 已占用 ${counts.occupied} · 阻塞 ${counts.blocked}` +
    ` · 可开工 ${counts.assignable} · 有冲突 ${counts.conflicted} · 未声明路径 ${counts.undeclared}` +
    ` · 波次 ${counts.waves}`
  );
}

export interface ParallelView {
  schemaVersion: WorkParallelProjection['schemaVersion'];
  projectId: string;
  revision: number;
  generatedAt: string;
  now: string;
  version: { id: string; name: string };
  boundaryStatement: string;
  readOnlyNote: typeof PARALLEL_READ_ONLY_NOTE;
  limit: number;
  counts: WorkParallelCounts;
  countViews: ParallelCountView[];
  countsSummary: string;
  waves: ParallelWaveView[];
  empty: ParallelEmptyState | null;
  unknownFootprint: ParallelUnknownFootprintView;
  review: ParallelSectionView<ParallelItemView>;
  occupied: ParallelSectionView<ParallelItemView>;
  blocked: ParallelSectionView<ParallelItemView>;
  excluded: ParallelSectionView<ParallelItemView>;
  conflicts: ParallelSectionView<ParallelConflictView>;
  warnings: ParallelSectionView<ParallelWarningView>;
  truncations: ParallelTruncationView[];
}

/**
 * 已构建投影的格式化：不重算波次、冲突或计数，也不读写 state。
 */
export function parallelProjectionView(
  projection: WorkParallelProjection,
): ParallelView {
  return {
    schemaVersion: projection.schemaVersion,
    projectId: projection.projectId,
    revision: projection.revision,
    generatedAt: projection.generatedAt,
    now: projection.now,
    version: { id: projection.version.id, name: projection.version.name },
    boundaryStatement: projection.boundary.statement,
    readOnlyNote: PARALLEL_READ_ONLY_NOTE,
    limit: projection.limit,
    counts: projection.counts,
    countViews: parallelCountViews(projection.counts),
    countsSummary: parallelCountsSummary(projection.counts),
    waves: projection.waves.map(parallelWaveView),
    empty: parallelEmptyState(projection),
    unknownFootprint: parallelUnknownFootprint(projection),
    review: parallelSectionView('待审查', projection.review, parallelItemView),
    occupied: parallelSectionView('已占用', projection.occupied, parallelItemView),
    blocked: parallelSectionView('阻塞', projection.blocked, parallelItemView),
    excluded: parallelSectionView('终态排除', projection.excluded, parallelItemView),
    conflicts: parallelSectionView('冲突', projection.conflicts, parallelConflictView),
    warnings: parallelSectionView('足迹提示', projection.warnings, parallelWarningView),
    truncations: parallelTruncations(projection),
  };
}

/**
 * 版本并行开工视图的唯一入口：直接调用 core 的 buildWorkParallel，再格式化。
 *
 * 页面不在这里实现任何波次、冲突或占用规则；同一投影同时服务 CLI 与 Web。
 */
export function parallelView(
  state: ProjectState,
  versionRef: string,
  options: BuildWorkParallelOptions,
): ParallelView {
  return parallelProjectionView(buildWorkParallel(state, versionRef, options));
}
