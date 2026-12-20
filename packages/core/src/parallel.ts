/**
 * 并行建议 work-parallel/v1：回答「版本子树里哪些未完成叶子可以同时开工」。
 *
 * 只读投影，不新增存储：
 * - 事项集合只取版本子树内的未删除叶子；completed / cancelled 显式排除，
 *   review 单列待判断，已租 / 有开放回合的事项单列 occupied；
 * - 依赖先按未完成前置分层；前置在版本子树之外且未完成时标 blocked_external，
 *   不混入可开工波次；
 * - 同层内再按声明路径冲突（相等或目录前缀重叠）与保守的未知足迹规则串行化；
 * - 路径声明、租约、回合全部复用既有投影，不复制规则；
 * - 不读系统时钟：generatedAt 必须由调用方注入，now 缺省等于 generatedAt；
 * - 不写 state、不产生事件、不改 revision；同一 revision 与同一 now 输出稳定。
 *
 * 批量认领 / 交还只生成既有的 claim_work / release_work 命令：
 * - 波次视角忽略租约事件：租约是事实层，不改变「这一批」的成员，
 *   否则重复认领会漂移到别的事项；
 * - 任一事项已被他人持有、波次不存在、事项不属于该波：整批拒绝，不返回半批；
 * - 不新增领域命令或事件，也不把租约变成并发锁。
 *
 * 边界：并行只是建议，不是锁，也不是门禁；路径声明是意图，不是覆盖证明；
 * 租约只是事实，不是门禁。
 */
import type { Command } from './commands.js';
import { findCycle } from './dependencies.js';
import { DomainError } from './errors.js';
import { childItemIds, descendantItemIds, systemIdsOf } from './graph.js';
import { latestPathsDeclarations, pathCoveredBy } from './reality.js';
import { openRoundOf, type RoundRecord } from './round.js';
import type {
  ActorType,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
  VersionRecord,
} from './types.js';
import {
  WORK_CLAIMED_EVENT_TYPE,
  WORK_LEASE_RELEASED_EVENT_TYPE,
  activeWorkLease,
  type WorkLeaseRecord,
} from './work-lease.js';

/** 并行建议的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const WORK_PARALLEL_SCHEMA_VERSION = 'work-parallel/v1' as const;

/** 每节默认条目上限。 */
export const WORK_PARALLEL_LIMIT = 10;

/** 每节条目上限的最大值；超过直接拒绝，避免一次投影无界膨胀。 */
export const WORK_PARALLEL_LIMIT_MAX = 100;

/** 固定的边界声明：永不变成调度保证。 */
export const WORK_PARALLEL_BOUNDARY_STATEMENT =
  '并行只是建议，不是锁；路径声明是意图，不是覆盖证明；租约不是门禁。' as const;

/** 固定的原因 code 顺序；输出按此顺序，零也保留在类型里。 */
export const WORK_PARALLEL_REASON_CODES = [
  'excluded_completed',
  'excluded_cancelled',
  'review_pending',
  'occupied_lease',
  'occupied_round',
  'blocked_external',
  'blocked_internal',
  'path_conflict',
  'unknown_footprint',
  'unknown_footprint_cross_system',
  'empty_paths',
] as const;

export type WorkParallelReasonCode = (typeof WORK_PARALLEL_REASON_CODES)[number];

/** 固定的警告 code；顺序即输出顺序。 */
export const WORK_PARALLEL_WARNING_CODES = [
  'unknown_footprint_cross_system',
  'empty_paths',
] as const;

export type WorkParallelWarningCode = (typeof WORK_PARALLEL_WARNING_CODES)[number];

/** 冲突种类：声明路径重叠 / 未知足迹。 */
export type WorkParallelConflictKind = 'path_overlap' | 'unknown_footprint';

/**
 * 固定边界：advisory 恒 true，lock / gate 恒 false。
 *
 * 这不是配置，而是协议的一部分：并行建议永远不能成为门禁或锁。
 */
export interface WorkParallelBoundary {
  advisory: true;
  lock: false;
  gate: false;
  statement: typeof WORK_PARALLEL_BOUNDARY_STATEMENT;
}

/** 有效租约摘要：持有人、会话与到期时间。 */
export interface WorkParallelLease {
  leaseId: string;
  holder: string;
  holderType: ActorType;
  session: string;
  expiresAt: string;
}

/** 开放回合摘要。 */
export interface WorkParallelRound {
  roundId: string;
  intent: string;
  openedAt: string;
}

/** 一条可解释的原因；message 只由固定模板与数据生成。 */
export interface WorkParallelReason {
  code: WorkParallelReasonCode;
  message: string;
  itemIds: string[];
  paths: string[];
}

/** 两个事项之间的一条串行原因。 */
export interface WorkParallelConflict {
  /** 双方事项 id；按版本子树中的事项顺序排列。 */
  itemIds: [string, string];
  kind: WorkParallelConflictKind;
  /** 重叠的声明路径（共享路径或目录前缀）；未知足迹冲突为空。 */
  paths: string[];
  /** 双方共同关联的系统；用于解释未知足迹串行。 */
  systemIds: string[];
}

/** 只提示、不串行的警告。 */
export interface WorkParallelWarning {
  code: WorkParallelWarningCode;
  itemIds: string[];
  systemIds: string[];
  message: string;
}

/** 单个事项的统一只读条目；不同分节只是字段填充不同。 */
export interface WorkParallelItem {
  itemId: string;
  itemName: string;
  status: LifecycleStatus;
  /** 关联系统 id（稳定排序）；是未知足迹规则的唯一范围证据。 */
  systems: string[];
  /** 1 起的波次编号；不在波次里时为 null。 */
  wave: number | null;
  /** 未完成的直接前置（稳定排序）；波次内事项的前置都已排在更早波次。 */
  dependsOn: string[];
  /** 未完成且无法确认完成的版本子树外前置（含缺失 / 已删除）。 */
  blockedExternal: string[];
  /** 未完成且不在可开工集合里的版本子树内前置。 */
  blockedInternal: string[];
  /** 会与之串行的其它事项 id（稳定排序）。 */
  conflicts: string[];
  pathsDeclared: boolean;
  paths: string[];
  lease: WorkParallelLease | null;
  openRound: WorkParallelRound | null;
  assignable: boolean;
  reasons: WorkParallelReason[];
}

/** 一节定长列表；total 是截断前的数量。 */
export interface WorkParallelSection<T> {
  entries: T[];
  total: number;
  truncated: boolean;
}

/** 一个波次；items 按事项顺序，超出 limit 时显式截断。 */
export interface WorkParallelWave {
  wave: number;
  items: WorkParallelItem[];
  total: number;
  truncated: boolean;
}

/**
 * 固定计数。
 *
 * leaves 是版本子树内全部未删除叶子，按优先级
 * completed / cancelled → occupied → review → blocked → assignable 恰好分完：
 * leaves = completed + cancelled + occupied + review + blocked + assignable。
 */
export interface WorkParallelCounts {
  leaves: number;
  /** completed + cancelled。 */
  excluded: number;
  completed: number;
  cancelled: number;
  /** review 分节条目数（已被 occupied 的 review 不重复计入）。 */
  review: number;
  occupied: number;
  blocked: number;
  /** 进入波次的事项数。 */
  assignable: number;
  /** 波次内存在路径 / 未知足迹冲突的事项数。 */
  conflicted: number;
  /** 波次内未声明路径的事项数。 */
  undeclared: number;
  waves: number;
}

/** work-parallel/v1 固定输出。 */
export interface WorkParallelProjection {
  schemaVersion: typeof WORK_PARALLEL_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  /** 调用方注入的生成时间；core 不读系统时钟。 */
  generatedAt: string;
  /** 租约过期判断时间（归一化为 ISO）；缺省等于 generatedAt。 */
  now: string;
  version: { id: string; name: string };
  boundary: WorkParallelBoundary;
  counts: WorkParallelCounts;
  waves: WorkParallelWave[];
  review: WorkParallelSection<WorkParallelItem>;
  occupied: WorkParallelSection<WorkParallelItem>;
  blocked: WorkParallelSection<WorkParallelItem>;
  excluded: WorkParallelSection<WorkParallelItem>;
  conflicts: WorkParallelSection<WorkParallelConflict>;
  warnings: WorkParallelSection<WorkParallelWarning>;
  limit: number;
}

export interface BuildWorkParallelOptions {
  /** 必填：投影生成时间，由调用方注入。 */
  generatedAt: string;
  /** 租约过期判断时间；缺省等于 generatedAt，保证同输入可复现。 */
  now?: string;
  /** 每节条目上限；默认 WORK_PARALLEL_LIMIT，最大 WORK_PARALLEL_LIMIT_MAX。 */
  limit?: number;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText);
}

function intersectSorted(left: readonly string[], right: readonly string[]): string[] {
  const rightSet = new Set(right);
  return [...new Set(left)].filter((value) => rightSet.has(value)).sort(compareText);
}

function normalizeTime(value: string, field: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 不是合法时间：${String(value)}`, {
      [field]: value,
    });
  }
  return new Date(time).toISOString();
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return WORK_PARALLEL_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }
  if (limit > WORK_PARALLEL_LIMIT_MAX) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `limit 不能超过 ${WORK_PARALLEL_LIMIT_MAX}：${limit}`,
      { limit, max: WORK_PARALLEL_LIMIT_MAX },
    );
  }
  return limit;
}

function sectionOf<T>(
  entries: readonly T[],
  limit: number,
  total = entries.length,
): WorkParallelSection<T> {
  const kept = entries.slice(0, limit);
  return { entries: kept, total, truncated: total > kept.length };
}

/** 版本解析：id 优先，其次唯一名称；不存在 / 已删除 / 重名都 Fail Fast。 */
function resolveParallelVersion(state: ProjectState, ref: string): VersionRecord {
  const target = typeof ref === 'string' ? ref.trim() : '';
  if (target.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '版本引用不能为空', { ref });
  }
  const alive = Object.values(state.versions).filter((version) => version.deletedAt === null);
  const byId = alive.find((version) => version.id === target);
  if (byId !== undefined) return byId;
  const byName = alive
    .filter((version) => version.name === target)
    .sort((left, right) => compareText(left.id, right.id));
  if (byName.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${byName.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: byName.map((version) => version.id),
    });
  }
  if (byName.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${target}`, { target });
  }
  return byName[0]!;
}

/** 两条声明路径集合的重叠：相等或目录前缀；返回共享路径（稳定排序）。 */
function overlapPaths(left: readonly string[], right: readonly string[]): string[] {
  const shared = new Set<string>();
  for (const a of left) {
    for (const b of right) {
      if (pathCoveredBy([a], b)) shared.add(a);
      else if (pathCoveredBy([b], a)) shared.add(b);
    }
  }
  return [...shared].sort(compareText);
}

function conflictKey(left: string, right: string): string {
  return left < right ? `${left}\u0000${right}` : `${right}\u0000${left}`;
}

interface PoolEntry {
  item: ItemRecord;
  /** 未完成且无法确认完成的子树外前置。 */
  external: string[];
  /** 未完成且位于子树内的前置。 */
  internal: string[];
  /** 全部未完成直接前置。 */
  dependsOn: string[];
  blockedExternal: string[];
  blockedInternal: string[];
}

interface ReasonBucket {
  itemIds: Set<string>;
  paths: Set<string>;
}

function reasonList(buckets: Map<WorkParallelReasonCode, ReasonBucket>): WorkParallelReason[] {
  const reasons: WorkParallelReason[] = [];
  for (const code of WORK_PARALLEL_REASON_CODES) {
    const bucket = buckets.get(code);
    if (bucket === undefined) continue;
    const itemIds = [...bucket.itemIds].sort(compareText);
    const paths = [...bucket.paths].sort(compareText);
    let message: string;
    switch (code) {
      case 'excluded_completed':
        message = '事项已完成，不参与并行安排';
        break;
      case 'excluded_cancelled':
        message = '事项已取消，不参与并行安排';
        break;
      case 'review_pending':
        message = '事项处于 review，单列待判断';
        break;
      case 'occupied_lease':
        message = '存在有效租约，单列 occupied（持有人与到期时间见 lease）';
        break;
      case 'occupied_round':
        message = '存在开放回合，单列 occupied（回合 id 见 openRound）';
        break;
      case 'blocked_external':
        message = `版本子树外的前置未完成：${itemIds.join(', ')}`;
        break;
      case 'blocked_internal':
        message = `版本子树内的前置不在可开工集合：${itemIds.join(', ')}`;
        break;
      case 'path_conflict':
        message = `声明路径重叠，与 ${itemIds.join(', ')} 串行：${paths.join(', ')}`;
        break;
      case 'unknown_footprint':
        message = `路径未声明且同系统，与 ${itemIds.join(', ')} 保守串行`;
        break;
      case 'unknown_footprint_cross_system':
        message = `路径未声明且跨系统，仅提示、不声称安全：${itemIds.join(', ')}`;
        break;
      case 'empty_paths':
        message = '已声明路径但列表为空：空声明不等于没有足迹';
        break;
    }
    reasons.push({ code, message, itemIds, paths });
  }
  return reasons;
}

function addReason(
  buckets: Map<WorkParallelReasonCode, ReasonBucket>,
  code: WorkParallelReasonCode,
  itemIds: readonly string[],
  paths: readonly string[] = [],
): void {
  const bucket = buckets.get(code) ?? { itemIds: new Set<string>(), paths: new Set<string>() };
  for (const id of itemIds) bucket.itemIds.add(id);
  for (const path of paths) bucket.paths.add(path);
  buckets.set(code, bucket);
}

/**
 * 构建 work-parallel/v1 并行建议。
 *
 * 纯函数、只读：
 * - 分类优先级固定：completed / cancelled → occupied（有效租约或开放回合）→ review →
 *   blocked（外部或内部未完成前置）→ 波次；
 * - 波次先按依赖拓扑层级，再在同层内按声明路径冲突与未知足迹规则贪心串行；
 * - 每节按 limit 截断并显式给 total / truncated；counts 始终是全量计数；
 * - 不写库、不产生事件、不改 revision。
 */
export function buildWorkParallel(
  state: ProjectState,
  versionRef: string,
  options: BuildWorkParallelOptions,
): WorkParallelProjection {
  if (
    options === null ||
    typeof options !== 'object' ||
    typeof options.generatedAt !== 'string' ||
    options.generatedAt.trim().length === 0
  ) {
    throw new DomainError('INVALID_ARGUMENT', 'generatedAt 必须由调用方注入且非空', {
      generatedAt: options?.generatedAt,
    });
  }
  const generatedAt = options.generatedAt;
  const now = normalizeTime(options.now ?? generatedAt, 'now');
  const limit = normalizeLimit(options.limit);
  const version = resolveParallelVersion(state, versionRef);

  const subtreeIds = descendantItemIds(state, version.id);
  const subtree = new Set(subtreeIds);
  const leafIds = subtreeIds.filter((id) => childItemIds(state, id).length === 0);
  const declarations = latestPathsDeclarations(state);
  const systemsById = new Map<string, string[]>();
  for (const id of leafIds) systemsById.set(id, uniqueSorted(systemIdsOf(state, id)));

  const pathsOf = (id: string): { declared: boolean; paths: string[] } => {
    const declaration = declarations.get(id);
    return declaration === undefined
      ? { declared: false, paths: [] }
      : { declared: true, paths: [...declaration.paths] };
  };

  // 1) 叶子分类：终态 → occupied → review → 待依赖判断。
  const excluded: ItemRecord[] = [];
  const occupied: Array<{
    item: ItemRecord;
    lease: WorkLeaseRecord | null;
    round: RoundRecord | null;
  }> = [];
  const review: ItemRecord[] = [];
  const pool: PoolEntry[] = [];

  for (const id of leafIds) {
    const item = state.items[id]!;
    if (item.status === 'completed' || item.status === 'cancelled') {
      excluded.push(item);
      continue;
    }
    const lease = activeWorkLease(state, id, now);
    const round = openRoundOf(state, id);
    if (lease !== null || round !== null) {
      occupied.push({ item, lease, round });
      continue;
    }
    if (item.status === 'review') {
      review.push(item);
      continue;
    }
    pool.push({
      item,
      external: [],
      internal: [],
      dependsOn: [],
      blockedExternal: [],
      blockedInternal: [],
    });
  }

  // 2) 直接前置分类：completed 视为满足；子树外 / 缺失 / 已删除 → external。
  const prerequisitesOf = new Map<string, string[]>();
  for (const edge of state.dependencies) {
    const list = prerequisitesOf.get(edge.dependentId) ?? [];
    list.push(edge.prerequisiteId);
    prerequisitesOf.set(edge.dependentId, list);
  }
  for (const entry of pool) {
    const prerequisites = uniqueSorted(prerequisitesOf.get(entry.item.id) ?? []);
    for (const prerequisiteId of prerequisites) {
      const prerequisite = state.items[prerequisiteId];
      if (prerequisite === undefined || prerequisite.deletedAt !== null) {
        entry.external.push(prerequisiteId);
        continue;
      }
      if (prerequisite.status === 'completed') continue;
      if (subtree.has(prerequisiteId)) entry.internal.push(prerequisiteId);
      else entry.external.push(prerequisiteId);
    }
    entry.external = uniqueSorted(entry.external);
    entry.internal = uniqueSorted(entry.internal);
  }

  // 3) 可开工集合的不动点：子树内的未完成前置必须自身可开工，否则保守阻塞。
  const schedulable = new Set<string>();
  for (const entry of pool) {
    if (entry.external.length === 0) schedulable.add(entry.item.id);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of pool) {
      const id = entry.item.id;
      if (!schedulable.has(id)) continue;
      if (entry.internal.some((prerequisiteId) => !schedulable.has(prerequisiteId))) {
        schedulable.delete(id);
        changed = true;
      }
    }
  }

  for (const entry of pool) {
    entry.dependsOn = uniqueSorted([...entry.external, ...entry.internal]);
    entry.blockedExternal = [...entry.external];
    entry.blockedInternal = entry.internal.filter(
      (prerequisiteId) => !schedulable.has(prerequisiteId),
    );
  }

  const scheduledEntries = pool.filter((entry) => schedulable.has(entry.item.id));
  const blockedEntries = pool.filter((entry) => !schedulable.has(entry.item.id));

  // 4) 拓扑分层：只使用可开工事项之间的依赖；环是状态不一致，Fail Fast。
  const scheduledIds = scheduledEntries.map((entry) => entry.item.id);
  const scheduledSet = new Set(scheduledIds);
  const byId = new Map(scheduledEntries.map((entry) => [entry.item.id, entry]));
  const indegree = new Map<string, number>(scheduledIds.map((id) => [id, 0]));
  const adjacency = new Map<string, string[]>();
  for (const entry of scheduledEntries) {
    for (const prerequisiteId of entry.dependsOn) {
      if (!scheduledSet.has(prerequisiteId)) continue;
      indegree.set(entry.item.id, (indegree.get(entry.item.id) ?? 0) + 1);
      const list = adjacency.get(prerequisiteId) ?? [];
      list.push(entry.item.id);
      adjacency.set(prerequisiteId, list);
    }
  }
  const queue = scheduledIds.filter((id) => (indegree.get(id) ?? 0) === 0);
  const topoOrder: string[] = [];
  const level = new Map<string, number>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    topoOrder.push(id);
    let value = 1;
    for (const prerequisiteId of byId.get(id)!.dependsOn) {
      value = Math.max(value, (level.get(prerequisiteId) ?? 0) + 1);
    }
    level.set(id, value);
    for (const next of adjacency.get(id) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  if (topoOrder.length !== scheduledIds.length) {
    const cycle =
      findCycle(
        scheduledEntries.flatMap((entry) =>
          entry.dependsOn.map((prerequisiteId) => ({
            from: prerequisiteId,
            to: entry.item.id,
          })),
        ),
      ) ?? [];
    throw new DomainError('CYCLE_DETECTED', `并行依赖存在环路：${cycle.join(' → ')}`, { cycle });
  }

  // 5) 路径与未知足迹冲突：只在可开工事项之间计算。
  const conflictPairs: WorkParallelConflict[] = [];
  const warnings: WorkParallelWarning[] = [];
  const conflictKeys = new Set<string>();
  const conflictsByItem = new Map<string, WorkParallelConflict[]>();
  const reasonBuckets = new Map<string, Map<WorkParallelReasonCode, ReasonBucket>>();
  const bucketFor = (id: string): Map<WorkParallelReasonCode, ReasonBucket> => {
    const existing = reasonBuckets.get(id);
    if (existing !== undefined) return existing;
    const created = new Map<WorkParallelReasonCode, ReasonBucket>();
    reasonBuckets.set(id, created);
    return created;
  };

  for (let i = 0; i < scheduledIds.length; i += 1) {
    const leftId = scheduledIds[i]!;
    const left = pathsOf(leftId);
    const leftSystems = systemsById.get(leftId) ?? [];
    if (left.declared && left.paths.length === 0) {
      warnings.push({
        code: 'empty_paths',
        itemIds: [leftId],
        systemIds: leftSystems,
        message: `已声明路径但列表为空：${leftId}；空声明不等于没有足迹`,
      });
      addReason(bucketFor(leftId), 'empty_paths', [leftId]);
    }
    for (let j = i + 1; j < scheduledIds.length; j += 1) {
      const rightId = scheduledIds[j]!;
      const right = pathsOf(rightId);
      const rightSystems = systemsById.get(rightId) ?? [];
      let conflict: WorkParallelConflict | null = null;
      if (left.declared && right.declared) {
        const paths = overlapPaths(left.paths, right.paths);
        if (paths.length > 0) {
          conflict = {
            itemIds: [leftId, rightId],
            kind: 'path_overlap',
            paths,
            systemIds: intersectSorted(leftSystems, rightSystems),
          };
        }
      } else {
        const systemIds = intersectSorted(leftSystems, rightSystems);
        if (systemIds.length > 0) {
          conflict = {
            itemIds: [leftId, rightId],
            kind: 'unknown_footprint',
            paths: [],
            systemIds,
          };
        } else {
          // 跨系统（含没有系统关联）：只提示，绝不声称安全。
          warnings.push({
            code: 'unknown_footprint_cross_system',
            itemIds: [leftId, rightId],
            systemIds: uniqueSorted([...leftSystems, ...rightSystems]),
            message: `路径未声明且分属不同系统：${leftId} / ${rightId}；只提示，不声称安全`,
          });
          addReason(bucketFor(leftId), 'unknown_footprint_cross_system', [rightId]);
          addReason(bucketFor(rightId), 'unknown_footprint_cross_system', [leftId]);
        }
      }
      if (conflict === null) continue;
      conflictPairs.push(conflict);
      conflictKeys.add(conflictKey(leftId, rightId));
      for (const id of [leftId, rightId]) {
        const list = conflictsByItem.get(id) ?? [];
        list.push(conflict);
        conflictsByItem.set(id, list);
      }
      if (conflict.kind === 'path_overlap') {
        addReason(bucketFor(leftId), 'path_conflict', [rightId], conflict.paths);
        addReason(bucketFor(rightId), 'path_conflict', [leftId], conflict.paths);
      } else {
        addReason(bucketFor(leftId), 'unknown_footprint', [rightId]);
        addReason(bucketFor(rightId), 'unknown_footprint', [leftId]);
      }
    }
  }

  const warningRank = new Map(
    WORK_PARALLEL_WARNING_CODES.map((code, index) => [code, index] as const),
  );
  warnings.sort(
    (left, right) =>
      (warningRank.get(left.code) ?? 0) - (warningRank.get(right.code) ?? 0) ||
      compareText(left.itemIds.join('\u0000'), right.itemIds.join('\u0000')) ||
      compareText(left.message, right.message),
  );

  // 6) 波次：拓扑层级是下界；冲突把同层事项推到更晚波次；前置必须严格更早。
  const waveOf = new Map<string, number>();
  const waveMembers = new Map<number, string[]>();
  const conflictsWith = (leftId: string, rightId: string): boolean =>
    conflictKeys.has(conflictKey(leftId, rightId));
  for (const id of topoOrder) {
    let wave = level.get(id) ?? 1;
    for (const prerequisiteId of byId.get(id)!.dependsOn) {
      wave = Math.max(wave, (waveOf.get(prerequisiteId) ?? 0) + 1);
    }
    while ((waveMembers.get(wave) ?? []).some((other) => conflictsWith(id, other))) {
      wave += 1;
    }
    waveOf.set(id, wave);
    const members = waveMembers.get(wave) ?? [];
    members.push(id);
    waveMembers.set(wave, members);
  }

  // 7) 组装统一事项条目。
  const baseItem = (item: ItemRecord): WorkParallelItem => {
    const declared = pathsOf(item.id);
    return {
      itemId: item.id,
      itemName: item.name,
      status: item.status,
      systems: systemsById.get(item.id) ?? [],
      wave: null,
      dependsOn: [],
      blockedExternal: [],
      blockedInternal: [],
      conflicts: [],
      pathsDeclared: declared.declared,
      paths: declared.paths,
      lease: null,
      openRound: null,
      assignable: false,
      reasons: [],
    };
  };

  const conflictsOf = (id: string): string[] =>
    uniqueSorted((conflictsByItem.get(id) ?? []).map((conflict) =>
      conflict.itemIds[0] === id ? conflict.itemIds[1] : conflict.itemIds[0],
    ));

  const waveEntries = new Map<string, WorkParallelItem>();
  for (const entry of scheduledEntries) {
    const item = baseItem(entry.item);
    item.wave = waveOf.get(item.itemId) ?? null;
    item.dependsOn = [...entry.dependsOn];
    item.conflicts = conflictsOf(item.itemId);
    item.assignable = true;
    item.reasons = reasonList(bucketFor(item.itemId));
    waveEntries.set(item.itemId, item);
  }

  const blockedItems = blockedEntries.map((entry) => {
    const item = baseItem(entry.item);
    item.dependsOn = [...entry.dependsOn];
    item.blockedExternal = [...entry.blockedExternal];
    item.blockedInternal = [...entry.blockedInternal];
    const buckets = bucketFor(item.itemId);
    if (entry.blockedExternal.length > 0) {
      addReason(buckets, 'blocked_external', entry.blockedExternal);
    }
    if (entry.blockedInternal.length > 0) {
      addReason(buckets, 'blocked_internal', entry.blockedInternal);
    }
    item.reasons = reasonList(buckets);
    return item;
  });

  const reviewItems = review.map((item) => {
    const entry = baseItem(item);
    addReason(bucketFor(item.id), 'review_pending', [item.id]);
    entry.reasons = reasonList(bucketFor(item.id));
    return entry;
  });

  const occupiedItems = occupied.map(({ item, lease, round }) => {
    const entry = baseItem(item);
    if (lease !== null) {
      entry.lease = {
        leaseId: lease.leaseId,
        holder: lease.actorId,
        holderType: lease.actorType,
        session: lease.session,
        expiresAt: lease.expiresAt,
      };
      addReason(bucketFor(item.id), 'occupied_lease', [item.id]);
    }
    if (round !== null) {
      entry.openRound = {
        roundId: round.roundId,
        intent: round.intent,
        openedAt: round.openedAt,
      };
      addReason(bucketFor(item.id), 'occupied_round', [item.id]);
    }
    entry.reasons = reasonList(bucketFor(item.id));
    return entry;
  });

  const excludedItems = excluded.map((item) => {
    const entry = baseItem(item);
    addReason(
      bucketFor(item.id),
      item.status === 'completed' ? 'excluded_completed' : 'excluded_cancelled',
      [item.id],
    );
    entry.reasons = reasonList(bucketFor(item.id));
    return entry;
  });

  const waves: WorkParallelWave[] = [...waveMembers.keys()]
    .sort((left, right) => left - right)
    .map((wave) => {
      const members = (waveMembers.get(wave) ?? []).map((id) => waveEntries.get(id)!);
      return {
        wave,
        items: members.slice(0, limit),
        total: members.length,
        truncated: members.length > limit,
      };
    });

  const completed = excluded.filter((item) => item.status === 'completed').length;
  const cancelled = excluded.filter((item) => item.status === 'cancelled').length;
  const counts: WorkParallelCounts = {
    leaves: leafIds.length,
    excluded: excluded.length,
    completed,
    cancelled,
    review: reviewItems.length,
    occupied: occupiedItems.length,
    blocked: blockedItems.length,
    assignable: scheduledIds.length,
    conflicted: scheduledIds.filter(
      (id) => (conflictsByItem.get(id) ?? []).length > 0,
    ).length,
    undeclared: scheduledIds.filter((id) => !pathsOf(id).declared).length,
    waves: waves.length,
  };

  return {
    schemaVersion: WORK_PARALLEL_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    generatedAt,
    now,
    version: { id: version.id, name: version.name },
    boundary: {
      advisory: true,
      lock: false,
      gate: false,
      statement: WORK_PARALLEL_BOUNDARY_STATEMENT,
    },
    counts,
    waves,
    review: sectionOf(reviewItems, limit),
    occupied: sectionOf(occupiedItems, limit),
    blocked: sectionOf(blockedItems, limit),
    excluded: sectionOf(excludedItems, limit),
    conflicts: sectionOf(conflictPairs, limit),
    warnings: sectionOf(warnings, limit),
    limit,
  };
}

// ---------------------------------------------------------------------------
// 波次批量租约：只生成既有的 claim_work / release_work
// ---------------------------------------------------------------------------

/** 批量租约计划的固定边界：租约是事实层，永不变成并发锁。 */
export const WORK_PARALLEL_WAVE_BOUNDARY_STATEMENT =
  '租约是事实不是门禁；并行只是建议，不是锁。' as const;

/** 单个事项在批量租约计划里的状态。 */
export type WorkParallelWaveItemStatus = 'planned' | 'already_claimed';

/** 批量租约计划里的单个事项；lease 字段只描述已有事实，不预测未来。 */
export interface WorkParallelWaveItem {
  itemId: string;
  itemName: string;
  status: WorkParallelWaveItemStatus;
  /** 已有有效租约时的 leaseId；尚未执行的事项为 null。 */
  leaseId: string | null;
  expiresAt: string | null;
  holder: string | null;
  holderType: ActorType | null;
  session: string | null;
}

/**
 * 一次波次批量租约计划。
 *
 * commands 只包含既有的 claim_work / release_work；items 与 commands 同序，
 * 已经由本会话持有的认领事项只出现在 items 里，不重复生成命令。
 */
export interface WorkParallelWavePlan<C extends Command = Command> {
  boundary: typeof WORK_PARALLEL_WAVE_BOUNDARY_STATEMENT;
  version: { id: string; name: string };
  revision: number;
  now: string;
  wave: number;
  commands: C[];
  items: WorkParallelWaveItem[];
}

/** 认领计划只生成 claim_work。 */
export type WorkClaimCommand = Extract<Command, { type: 'claim_work' }>;

/** 交还计划只生成 release_work。 */
export type WorkReleaseCommand = Extract<Command, { type: 'release_work' }>;

export interface BuildWaveClaimOptions {
  /** 会话标签；同一波次重复认领时凭它识别「已经是我的租约」。 */
  session: string;
  /** 租约时长（分钟），由 claim_work 命令层校验 5–1440。 */
  ttlMinutes?: number;
  reason: string;
  /** 租约过期判断时间；缺省等于 state.project.updatedAt，保证可复现。 */
  now?: string;
}

export interface BuildWaveReleaseOptions {
  reason: string;
  /** 租约过期判断时间；缺省等于 state.project.updatedAt，保证可复现。 */
  now?: string;
}

interface WaveSelection {
  version: { id: string; name: string };
  now: string;
  wave: WorkParallelWave;
}

function normalizeWaveIndex(waveIndex: number): number {
  if (!Number.isInteger(waveIndex) || waveIndex < 1) {
    throw new DomainError('INVALID_ARGUMENT', `波次必须是正整数：${String(waveIndex)}`, {
      wave: waveIndex,
    });
  }
  return waveIndex;
}

/**
 * 批量租约的波次视角：去掉租约事件后复用 work-parallel/v1。
 *
 * 租约是事实层，不参与「这一批」的成员划分：否则一次认领就会把事项移入
 * occupied，下一次同一波次会指向别的事项。只做浅拷贝，不写回，也不改 revision。
 */
function stateWithoutLeaseEvents(state: ProjectState): ProjectState {
  const events = Array.isArray(state.events) ? state.events : [];
  return {
    ...state,
    events: events.filter(
      (event) =>
        event.type !== WORK_CLAIMED_EVENT_TYPE && event.type !== WORK_LEASE_RELEASED_EVENT_TYPE,
    ),
  };
}

/** 解析版本、定位波次并校验成员：不存在 / 截断 / 不属于该波 / 重复都 Fail Fast。 */
function selectWave(
  state: ProjectState,
  versionRef: string,
  waveIndex: number,
  nowInput: string | undefined,
): WaveSelection {
  const index = normalizeWaveIndex(waveIndex);
  const now = normalizeTime(nowInput ?? state.project.updatedAt, 'now');
  const projection = buildWorkParallel(stateWithoutLeaseEvents(state), versionRef, {
    generatedAt: now,
    now,
    limit: WORK_PARALLEL_LIMIT_MAX,
  });
  const wave = projection.waves.find((candidate) => candidate.wave === index);
  if (wave === undefined) {
    const waves = projection.waves.map((candidate) => candidate.wave);
    throw new DomainError(
      'INVALID_ARGUMENT',
      `波次不存在：第 ${index} 波（可用波次：${waves.length === 0 ? '无' : waves.join(', ')}）`,
      { wave: index, waves },
    );
  }
  if (wave.truncated) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `波次 ${index} 有 ${wave.total} 个事项，超过单批上限 ${WORK_PARALLEL_LIMIT_MAX}；拒绝只处理一部分`,
      { wave: index, total: wave.total, limit: WORK_PARALLEL_LIMIT_MAX },
    );
  }
  const seen = new Set<string>();
  for (const item of wave.items) {
    if (item.wave !== index || !item.assignable) {
      throw new DomainError(
        'INVARIANT_VIOLATION',
        `波次 ${index} 含有不属于该波或不可开工的事项：${item.itemId}`,
        { wave: index, itemId: item.itemId, itemWave: item.wave, assignable: item.assignable },
      );
    }
    if (seen.has(item.itemId)) {
      throw new DomainError('INVARIANT_VIOLATION', `波次 ${index} 内事项重复：${item.itemId}`, {
        wave: index,
        itemId: item.itemId,
      });
    }
    seen.add(item.itemId);
  }
  return { version: projection.version, now, wave };
}

function leaseItem(
  item: WorkParallelItem,
  lease: WorkLeaseRecord | null,
  status: WorkParallelWaveItemStatus,
): WorkParallelWaveItem {
  return {
    itemId: item.itemId,
    itemName: item.itemName,
    status,
    leaseId: lease?.leaseId ?? null,
    expiresAt: lease?.expiresAt ?? null,
    holder: lease?.actorId ?? null,
    holderType: lease?.actorType ?? null,
    session: lease?.session ?? null,
  };
}

function trimmedText(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', `${field}不能为空`, { [field]: value });
  }
  return text;
}

/**
 * 整批认领一个波次：只生成既有 claim_work 命令。
 *
 * - 波次成员按「忽略租约」的 work-parallel/v1 视角计算，同一批不会因认领而漂移；
 * - 事项已有有效租约且会话相同：状态 already_claimed，不重复生成命令、不续租；
 * - 事项已被其它会话持有：WORK_LEASED，整批拒绝，不返回半批；
 * - 不写 state、不产生事件；真正写入仍走命令层（CLI 用 commandBatch 原子提交）。
 */
export function buildWaveClaimCommands(
  state: ProjectState,
  versionRef: string,
  waveIndex: number,
  options: BuildWaveClaimOptions,
): WorkParallelWavePlan<WorkClaimCommand> {
  const session = trimmedText(options.session, 'session');
  const reason = trimmedText(options.reason, 'reason');
  const selection = selectWave(state, versionRef, waveIndex, options.now);

  const commands: WorkClaimCommand[] = [];
  const items: WorkParallelWaveItem[] = [];
  for (const item of selection.wave.items) {
    const lease = activeWorkLease(state, item.itemId, selection.now);
    if (lease !== null && lease.session !== session) {
      throw new DomainError(
        'WORK_LEASED',
        `事项已被他人持有：${item.itemName}（${lease.leaseId}）由 ${lease.actorId} 持有，` +
          `会话 ${lease.session}，过期 ${lease.expiresAt}；整批拒绝。` +
          '租约是事实不是门禁；并行只是建议。',
        {
          wave: selection.wave.wave,
          nodeId: item.itemId,
          leaseId: lease.leaseId,
          holder: lease.actorId,
          holderType: lease.actorType,
          session: lease.session,
          expiresAt: lease.expiresAt,
        },
      );
    }
    items.push(leaseItem(item, lease, lease === null ? 'planned' : 'already_claimed'));
    if (lease !== null) continue;
    commands.push({
      type: 'claim_work',
      nodeId: item.itemId,
      session,
      ...(options.ttlMinutes === undefined ? {} : { ttlMinutes: options.ttlMinutes }),
      reason,
    });
  }

  return {
    boundary: WORK_PARALLEL_WAVE_BOUNDARY_STATEMENT,
    version: selection.version,
    revision: state.project.revision,
    now: selection.now,
    wave: selection.wave.wave,
    commands,
    items,
  };
}

/**
 * 整批交还一个波次的租约：只生成既有 release_work 命令。
 *
 * - 波次成员同样按忽略租约的视角计算，和认领计划一一对应；
 * - 任一事项没有有效租约：WORK_LEASE_NOT_FOUND，整批拒绝，不生成半批；
 * - 归属与 --force 仍由 release_work 命令层判断：Agent 只能交还自己的租约；
 * - 不写 state、不产生事件，也不把租约变成并发锁。
 */
export function buildWaveReleaseCommands(
  state: ProjectState,
  versionRef: string,
  waveIndex: number,
  options: BuildWaveReleaseOptions,
): WorkParallelWavePlan<WorkReleaseCommand> {
  const reason = trimmedText(options.reason, 'reason');
  const selection = selectWave(state, versionRef, waveIndex, options.now);

  const commands: WorkReleaseCommand[] = [];
  const items: WorkParallelWaveItem[] = [];
  for (const item of selection.wave.items) {
    const lease = activeWorkLease(state, item.itemId, selection.now);
    if (lease === null) {
      throw new DomainError(
        'WORK_LEASE_NOT_FOUND',
        `事项没有有效租约，整批拒绝交还：${item.itemName}（${item.itemId}）；` +
          '租约是事实不是门禁；并行只是建议。',
        { wave: selection.wave.wave, nodeId: item.itemId },
      );
    }
    items.push(leaseItem(item, lease, 'planned'));
    commands.push({ type: 'release_work', nodeId: item.itemId, reason });
  }

  return {
    boundary: WORK_PARALLEL_WAVE_BOUNDARY_STATEMENT,
    version: selection.version,
    revision: state.project.revision,
    now: selection.now,
    wave: selection.wave.wave,
    commands,
    items,
  };
}
