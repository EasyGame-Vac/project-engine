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
import {
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  INQUIRY_SCOPES,
} from './inquiry.js';
import {
  assertDraftFields,
  draftIdArray,
  optionalDraftText,
  parseDraftObject,
  requiredDraftText,
} from './memory-review.js';
import type { PlanCheckFinding } from './plan.js';
import { buildRecordProposalCommand } from './proposal.js';
import {
  DECLARED_PATHS_LIMIT,
  REALITY_REASON_MAX_LENGTH,
  latestPathsDeclarations,
  normalizeDeclaredPaths,
  pathCoveredBy,
  resolveRealityItem,
} from './reality.js';
import { openRoundOf, type RoundRecord } from './round.js';
import type { CommandContext } from './runtime.js';
import type {
  ActorType,
  InquiryOptionInput,
  InquiryScope,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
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

// ---------------------------------------------------------------------------
// AI 补足迹：parallel-context/v1、parallel-draft/v1 与提案
// ---------------------------------------------------------------------------

/** 并行上下文的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const PARALLEL_CONTEXT_SCHEMA_VERSION = 'parallel-context/v1' as const;

/** 并行草案的协议版本；与上下文合同使用同一个常量。 */
export const PARALLEL_DRAFT_SCHEMA_VERSION = 'parallel-draft/v1' as const;

/**
 * 一份草案最多多少个操作：与 record_proposal 的提案命令上限
 * （PROPOSAL_COMMAND_LIMIT = 49）一致；parallel.test.ts 断言两者相等。
 *
 * 这里不 import proposal 的常量做模块求值，避免 commands.ts 的依赖环。
 */
export const PARALLEL_DRAFT_OPERATION_LIMIT = 49;

/** 草案只允许这两类操作；顺序即合同里的固定顺序。 */
export const PARALLEL_DRAFT_OPERATIONS = ['declare_item_paths', 'record_inquiry'] as const;

export type ParallelDraftOperationType = (typeof PARALLEL_DRAFT_OPERATIONS)[number];

/** 草案明确不包含的决定：完成 / 取消 / 删除 / 状态流转 / 租约 / 提案裁决。 */
export const PARALLEL_DRAFT_FORBIDDEN = [
  'completion',
  'cancellation',
  'deletion',
  'status_transition',
  'lease',
  'proposal_resolution',
] as const;

export type ParallelDraftForbidden = (typeof PARALLEL_DRAFT_FORBIDDEN)[number];

/** 事实索引的固定种类顺序；新增种类只能追加到末尾。 */
export const PARALLEL_FACT_KINDS = ['version', 'item', 'wave', 'conflict', 'path'] as const;

export type ParallelFactKind = (typeof PARALLEL_FACT_KINDS)[number];

/** 每种事实默认最多保留多少条；上下文的 limit 可以收紧。 */
export const PARALLEL_FACT_KIND_LIMIT = 100;

/** 单个操作最多引用多少条上下文事实。 */
export const PARALLEL_DRAFT_REFS_LIMIT = 20;

/** 单条事实 ref 的长度上限。 */
export const PARALLEL_DRAFT_REF_MAX_LENGTH = 200;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const PARALLEL_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const PARALLEL_DRAFT_INTENT_LIMIT = 2000;

/** 提案 id / 变更集 id 长度上限；与 proposal 的 id 校验同一量级。 */
export const PARALLEL_PROPOSAL_ID_LIMIT = 128;

/** 问询 scopeId 的长度上限。 */
export const PARALLEL_SCOPE_ID_MAX_LENGTH = 200;

/** 版本引用长度上限。 */
export const PARALLEL_VERSION_REF_MAX_LENGTH = 200;

/** 上下文里的版本焦点：名称、交付描述与状态。 */
export interface ParallelContextVersion {
  id: string;
  name: string;
  /** 版本交付一句话（VersionRecord.description）。 */
  description: string;
  status: LifecycleStatus;
}

/** 一条稳定事实：ref 是草案 refs 唯一可引用的字符串。 */
export interface ParallelFact {
  ref: string;
  kind: ParallelFactKind;
  id: string;
  label: string;
  detail: string | null;
}

/** 单种事实的计数：total 是截断前全量，kept 是实际输出。 */
export interface ParallelFactKindCount {
  total: number;
  kept: number;
}

export interface ParallelFactCounts {
  total: number;
  kept: number;
  byKind: Record<ParallelFactKind, ParallelFactKindCount>;
}

/** 单种事实的显式截断：不静默丢。 */
export interface ParallelFactSectionTruncation {
  kind: ParallelFactKind;
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface ParallelFactTruncation {
  limit: number;
  truncated: boolean;
  /** 固定 PARALLEL_FACT_KINDS 顺序。 */
  sections: ParallelFactSectionTruncation[];
}

/** 草案合同：给 Agent 的同一份约定，不随项目变化。 */
export interface ParallelDraftContract {
  schemaVersion: typeof PARALLEL_DRAFT_SCHEMA_VERSION;
  operations: readonly ParallelDraftOperationType[];
  forbidden: readonly ParallelDraftForbidden[];
  limits: {
    operations: number;
    paths: number;
    reason: number;
    question: number;
    inquiryOptions: number;
    refs: number;
    ref: number;
    intent: number;
    proposalReason: number;
  };
  envelope: string;
  reference: string;
  pathIntent: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/**
 * 上下文边界：仍是建议不是锁；额外说明只读、路径只是意图、草案只成案。
 */
export interface ParallelContextBoundary extends WorkParallelBoundary {
  readOnly: true;
  writes: readonly [];
  pathIntent: string;
  facts: string;
  draft: string;
}

/**
 * parallel-context/v1：work-parallel/v1 的全部字段 + 事实索引 + 草案合同。
 *
 * 只是只读输入：不自动生成草案、不调用 LLM、不写 state。
 */
export interface ParallelContext
  extends Omit<WorkParallelProjection, 'schemaVersion' | 'version' | 'boundary'> {
  schemaVersion: typeof PARALLEL_CONTEXT_SCHEMA_VERSION;
  /** 生成上下文时的项目 revision；草案 baseRevision 必须等于它。 */
  baseRevision: number;
  version: ParallelContextVersion;
  boundary: ParallelContextBoundary;
  /** 稳定事实索引：草案 refs 只能引用这里的 ref。 */
  facts: ParallelFact[];
  factCounts: ParallelFactCounts;
  factTruncation: ParallelFactTruncation;
  draft: ParallelDraftContract;
}

export type BuildParallelContextOptions = BuildWorkParallelOptions;

interface ParallelFactBuckets {
  byKind: Record<ParallelFactKind, ParallelFact[]>;
}

function emptyParallelFactBuckets(): ParallelFactBuckets {
  return {
    byKind: { version: [], item: [], wave: [], conflict: [], path: [] },
  };
}

/** 从并行投影收集事实候选：只搬运已存在的字段，不重算任何规则。 */
function parallelFactBuckets(
  state: ProjectState,
  projection: WorkParallelProjection,
): ParallelFactBuckets {
  const buckets = emptyParallelFactBuckets();
  const seen = new Set<string>();
  const push = (
    kind: ParallelFactKind,
    id: string,
    label: string,
    detail: string | null = null,
  ): void => {
    const ref = `${kind}:${id}`;
    if (seen.has(ref)) return;
    seen.add(ref);
    buckets.byKind[kind].push({ ref, kind, id, label, detail });
  };

  const version = state.versions[projection.version.id];
  push(
    'version',
    projection.version.id,
    projection.version.name,
    version === undefined
      ? '版本缺失'
      : `版本 · ${version.status} · revision ${projection.revision} · ${
          version.description.length === 0 ? '交付为空' : version.description
        }`,
  );

  const items: WorkParallelItem[] = [];
  for (const wave of projection.waves) {
    push(
      'wave',
      String(wave.wave),
      `波次 ${wave.wave}`,
      `可开工 ${wave.total} 个${wave.truncated ? '（上下文已截断）' : ''}`,
    );
    items.push(...wave.items);
  }
  items.push(
    ...projection.review.entries,
    ...projection.occupied.entries,
    ...projection.blocked.entries,
    ...projection.excluded.entries,
  );
  for (const item of items) {
    const goal = state.items[item.itemId]?.goal ?? '';
    const paths = item.pathsDeclared
      ? item.paths.length === 0
        ? '已声明但为空'
        : item.paths.join(', ')
      : '未声明';
    push(
      'item',
      item.itemId,
      item.itemName,
      `事项 · ${item.status} · 波次 ${item.wave ?? '无'} · 路径 ${paths} · 系统 ${
        item.systems.length === 0 ? '无' : item.systems.join(', ')
      }${goal.length === 0 ? '' : ` · 目标 ${goal}`}`,
    );
    for (const path of item.paths) {
      push(
        'path',
        `${item.itemId}:${path}`,
        path,
        `事项 ${item.itemId} 的声明路径（意图，不是覆盖证明）`,
      );
    }
  }
  for (const conflict of projection.conflicts.entries) {
    const overlap =
      conflict.kind === 'path_overlap'
        ? `共享路径 ${conflict.paths.join(', ')}`
        : '未知足迹';
    // ref 用排序后的双方 id：与树内顺序无关，跨 revision 保持稳定。
    push(
      'conflict',
      [...conflict.itemIds].sort(compareText).join(':'),
      `${conflict.itemIds[0]} ↔ ${conflict.itemIds[1]}`,
      `${conflict.kind} · ${overlap}${
        conflict.systemIds.length === 0 ? '' : ` · 系统 ${conflict.systemIds.join(', ')}`
      } · 需要人确认是否重叠`,
    );
  }
  return buckets;
}

function buildParallelFacts(
  state: ProjectState,
  projection: WorkParallelProjection,
  limit: number,
): { facts: ParallelFact[]; counts: ParallelFactCounts; truncation: ParallelFactTruncation } {
  const buckets = parallelFactBuckets(state, projection);
  const facts: ParallelFact[] = [];
  const byKind = {} as Record<ParallelFactKind, ParallelFactKindCount>;
  const sections: ParallelFactSectionTruncation[] = [];
  let total = 0;
  for (const kind of PARALLEL_FACT_KINDS) {
    const all = buckets.byKind[kind];
    const kept = all.slice(0, limit);
    total += all.length;
    byKind[kind] = { total: all.length, kept: kept.length };
    sections.push({
      kind,
      total: all.length,
      kept: kept.length,
      limit,
      truncated: all.length > kept.length,
    });
    facts.push(...kept);
  }
  return {
    facts,
    counts: { total, kept: facts.length, byKind },
    truncation: {
      limit,
      truncated: sections.some((section) => section.truncated),
      sections,
    },
  };
}

function parallelDraftContractOf(): ParallelDraftContract {
  return {
    schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
    operations: [...PARALLEL_DRAFT_OPERATIONS],
    forbidden: [...PARALLEL_DRAFT_FORBIDDEN],
    limits: {
      operations: PARALLEL_DRAFT_OPERATION_LIMIT,
      paths: DECLARED_PATHS_LIMIT,
      reason: REALITY_REASON_MAX_LENGTH,
      question: INQUIRY_QUESTION_MAX_LENGTH,
      inquiryOptions: INQUIRY_OPTION_LIMIT,
      refs: PARALLEL_DRAFT_REFS_LIMIT,
      ref: PARALLEL_DRAFT_REF_MAX_LENGTH,
      intent: PARALLEL_DRAFT_INTENT_LIMIT,
      proposalReason: PARALLEL_PROPOSAL_REASON_LIMIT,
    },
    envelope:
      '信封：schemaVersion / version / baseRevision / reason / intent? / proposalId? / planId? / operations（1–49）。',
    reference:
      '每个操作的 refs（可选）只能引用本上下文 facts[].ref（version:<id>、item:<id>、wave:<n>、conflict:<左>:<右>、path:<事项>:<路径>）；未知 ref 直接阻断。',
    pathIntent:
      'declare_item_paths 复用 reality 的同一命令与同一上限：0–20 条相对路径，原因 1–2000 字；路径是意图，不是覆盖证明。',
    check:
      'rdhub parallel propose --from <文件> --dry-run：解析草案、校验基线与 refs 并逐条命令预演，不落库。',
    propose:
      'rdhub parallel propose --from <文件>：校验通过后只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只裁决提案，不执行草案命令；Agent 不能批准。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令；Agent 不能应用。',
    readBack: 'rdhub parallel context <版本>：应用后读回路径声明、冲突与波次。',
  };
}

/**
 * 构建 parallel-context/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致。
 * 投影默认使用最大分节上限，避免 AI 只看到前 10 个事项；事实按 limit 独立截断。
 * 不自动生成草案，也不调用 LLM。
 */
export function buildParallelContext(
  state: ProjectState,
  versionRef: string,
  options: BuildParallelContextOptions,
): ParallelContext {
  const projection = buildWorkParallel(state, versionRef, {
    ...options,
    limit: options.limit ?? WORK_PARALLEL_LIMIT_MAX,
  });
  const version = state.versions[projection.version.id];
  if (version === undefined) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${projection.version.id}`, {
      versionId: projection.version.id,
    });
  }
  // 事实索引独立于分节上限：limit 只截断展示分节与事实本身，
  // 不让事实计数把「被截断」误报成全量。
  const factSource =
    options.limit === undefined || options.limit === WORK_PARALLEL_LIMIT_MAX
      ? projection
      : buildWorkParallel(state, versionRef, { ...options, limit: WORK_PARALLEL_LIMIT_MAX });
  const built = buildParallelFacts(
    state,
    factSource,
    options.limit ?? PARALLEL_FACT_KIND_LIMIT,
  );
  return {
    ...projection,
    schemaVersion: PARALLEL_CONTEXT_SCHEMA_VERSION,
    baseRevision: state.project.revision,
    version: {
      id: version.id,
      name: version.name,
      description: version.description,
      status: version.status,
    },
    boundary: {
      ...projection.boundary,
      readOnly: true,
      writes: [],
      pathIntent:
        '路径声明是意图，不是覆盖证明；上下文只展示已声明路径，不把声明当成已覆盖。',
      facts:
        '事实 ref 只用现有实体 id 与确定组合（kind:id），不生成随机 id；草案 refs 只能引用 facts[].ref。',
      draft:
        '草案只允许 declare_item_paths / record_inquiry；不自动生成草案，也不调用 LLM。',
    },
    facts: built.facts,
    factCounts: built.counts,
    factTruncation: built.truncation,
    draft: parallelDraftContractOf(),
  };
}

// ---------------------------------------------------------------------------
// parallel-draft/v1：结构校验 + 引用校验 + 命令编译
// ---------------------------------------------------------------------------

/**
 * 一条路径声明操作：字段与 declare_item_paths 命令同名同义。
 * refs 只是草案引用（命中上下文事实），不进入命令。
 */
export interface ParallelDeclarePathsOperation {
  type: 'declare_item_paths';
  item: string;
  paths: string[];
  reason: string;
  refs?: string[];
}

/** 一条问询操作：字段与 record_inquiry 命令同名同义；refs 不进入命令。 */
export interface ParallelInquiryOperation {
  type: 'record_inquiry';
  scope: InquiryScope;
  scopeId?: string;
  question: string;
  options: InquiryOptionInput[];
  recommendationIndex?: number;
  blocking: boolean;
  refs?: string[];
}

export type ParallelDraftOperation =
  | ParallelDeclarePathsOperation
  | ParallelInquiryOperation;

/** 草案信封 + 操作列表；baseRevision 必填且必须等于当前 revision。 */
export interface ParallelDraft {
  schemaVersion: typeof PARALLEL_DRAFT_SCHEMA_VERSION;
  version: string;
  baseRevision: number;
  reason: string;
  intent?: string;
  proposalId?: string;
  planId?: string;
  operations: ParallelDraftOperation[];
}

const PARALLEL_DRAFT_FIELDS = [
  'schemaVersion',
  'version',
  'baseRevision',
  'reason',
  'intent',
  'proposalId',
  'planId',
  'operations',
] as const;

const PARALLEL_DECLARE_PATHS_FIELDS = ['type', 'item', 'paths', 'reason', 'refs'] as const;

const PARALLEL_INQUIRY_FIELDS = [
  'type',
  'scope',
  'scopeId',
  'question',
  'options',
  'recommendationIndex',
  'blocking',
  'refs',
] as const;

function parallelInvalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

/** refs：去空白、拒绝空值与重复、固定条数与单条长度上限。 */
function parallelDraftRefs(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  const refs = draftIdArray(value, field, PARALLEL_DRAFT_REFS_LIMIT, false);
  for (const ref of refs) {
    if (ref.length > PARALLEL_DRAFT_REF_MAX_LENGTH) {
      throw parallelInvalid(
        `${field} 单条 ref 不能超过 ${PARALLEL_DRAFT_REF_MAX_LENGTH} 字：${ref.length}`,
        { field, ref, length: ref.length, limit: PARALLEL_DRAFT_REF_MAX_LENGTH },
      );
    }
  }
  return refs;
}

function parseParallelInquiryOptions(value: unknown, field: string): InquiryOptionInput[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw parallelInvalid(`${field} 必须是 1–${INQUIRY_OPTION_LIMIT} 条的数组`, { field });
  }
  if (value.length > INQUIRY_OPTION_LIMIT) {
    throw parallelInvalid(`${field} 不能超过 ${INQUIRY_OPTION_LIMIT} 条：${value.length}`, {
      field,
      count: value.length,
      limit: INQUIRY_OPTION_LIMIT,
    });
  }
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const at = `${field}[${index}]`;
    const record = parseDraftObject(raw, at);
    assertDraftFields(record, ['label', 'tradeoff'], at);
    const label = requiredDraftText(
      record,
      'label',
      `${at}.label`,
      INQUIRY_OPTION_LABEL_MAX_LENGTH,
    );
    if (seen.has(label)) {
      throw new DomainError('DUPLICATE', `${field} 选项重复：${label}`, {
        field,
        index,
        label,
      });
    }
    seen.add(label);
    const tradeoff = optionalDraftText(
      record,
      'tradeoff',
      `${at}.tradeoff`,
      INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
    );
    return { label, ...(tradeoff === undefined ? {} : { tradeoff }) };
  });
}

function parseParallelOperation(value: unknown, index: number): ParallelDraftOperation {
  const field = `operations[${index}]`;
  const record = parseDraftObject(value, field);
  const type = record['type'];
  if (
    typeof type !== 'string' ||
    !(PARALLEL_DRAFT_OPERATIONS as readonly string[]).includes(type)
  ) {
    throw parallelInvalid(
      `${field}.type 非法：${String(type)}（只支持 ${PARALLEL_DRAFT_OPERATIONS.join(
        ' / ',
      )}；完成、取消、删除、状态流转、租约、提案裁决都不在草案里）`,
      { field, type },
    );
  }

  if (type === 'declare_item_paths') {
    assertDraftFields(record, PARALLEL_DECLARE_PATHS_FIELDS, field);
    const item = requiredDraftText(record, 'item', `${field}.item`);
    if (!Array.isArray(record['paths'])) {
      throw parallelInvalid(`${field}.paths 必须是数组`, { field: `${field}.paths` });
    }
    // 与 reality 的 declare_item_paths 同一字段上限与同一规范化。
    const paths = normalizeDeclaredPaths(
      record['paths'].map((entry, pathIndex) => {
        if (typeof entry !== 'string') {
          throw parallelInvalid(`${field}.paths[${pathIndex}] 必须是字符串`, {
            field: `${field}.paths[${pathIndex}]`,
          });
        }
        return entry;
      }),
    );
    const reason = requiredDraftText(
      record,
      'reason',
      `${field}.reason`,
      REALITY_REASON_MAX_LENGTH,
    );
    const refs = parallelDraftRefs(record['refs'], `${field}.refs`);
    return { type, item, paths, reason, ...(refs === undefined ? {} : { refs }) };
  }

  assertDraftFields(record, PARALLEL_INQUIRY_FIELDS, field);
  const rawScope = record['scope'];
  if (
    typeof rawScope !== 'string' ||
    !(INQUIRY_SCOPES as readonly string[]).includes(rawScope)
  ) {
    throw parallelInvalid(
      `${field}.scope 非法：${String(rawScope)}（可选 ${INQUIRY_SCOPES.join(' / ')}）`,
      { field, scope: rawScope },
    );
  }
  const scope = rawScope as InquiryScope;
  const scopeId = optionalDraftText(
    record,
    'scopeId',
    `${field}.scopeId`,
    PARALLEL_SCOPE_ID_MAX_LENGTH,
  );
  if (scope === 'project' && scopeId !== undefined) {
    throw parallelInvalid(`${field}.scopeId：project 范围不接受 scopeId`, {
      field: `${field}.scopeId`,
    });
  }
  if (scope !== 'project' && scopeId === undefined) {
    throw parallelInvalid(`${field}.scopeId：${scope} 范围必须指定 scopeId`, {
      field: `${field}.scopeId`,
      scope,
    });
  }
  const question = requiredDraftText(
    record,
    'question',
    `${field}.question`,
    INQUIRY_QUESTION_MAX_LENGTH,
  );
  const options = parseParallelInquiryOptions(record['options'], `${field}.options`);
  let recommendationIndex: number | undefined;
  if (record['recommendationIndex'] !== undefined) {
    const raw = record['recommendationIndex'];
    if (
      typeof raw !== 'number' ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw >= options.length
    ) {
      throw parallelInvalid(
        `${field}.recommendationIndex 必须是 0..${options.length - 1} 的整数`,
        { field: `${field}.recommendationIndex`, value: raw },
      );
    }
    recommendationIndex = raw;
  }
  const blocking = record['blocking'];
  if (typeof blocking !== 'boolean') {
    throw parallelInvalid(`${field}.blocking 必须是布尔值`, {
      field: `${field}.blocking`,
    });
  }
  const refs = parallelDraftRefs(record['refs'], `${field}.refs`);
  return {
    type: 'record_inquiry',
    scope,
    ...(scopeId === undefined ? {} : { scopeId }),
    question,
    options,
    ...(recommendationIndex === undefined ? {} : { recommendationIndex }),
    blocking,
    ...(refs === undefined ? {} : { refs }),
  };
}

/**
 * 解析 parallel-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限与操作白名单校验；baseRevision、版本归属
 * 与 refs 命中由 buildParallelProposalCommand 对照当前 parallel-context/v1 校验。
 */
export function parseParallelDraft(value: unknown): ParallelDraft {
  const record = parseDraftObject(value, '草案');
  assertDraftFields(record, PARALLEL_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== PARALLEL_DRAFT_SCHEMA_VERSION) {
    throw parallelInvalid(
      `schemaVersion 必须是 ${PARALLEL_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const version = requiredDraftText(
    record,
    'version',
    'version',
    PARALLEL_VERSION_REF_MAX_LENGTH,
  );
  const rawBaseRevision = record['baseRevision'];
  if (
    typeof rawBaseRevision !== 'number' ||
    !Number.isInteger(rawBaseRevision) ||
    rawBaseRevision < 0
  ) {
    throw parallelInvalid('baseRevision 必须是非负整数', {
      field: 'baseRevision',
      value: rawBaseRevision,
    });
  }
  const reason = requiredDraftText(
    record,
    'reason',
    'reason',
    PARALLEL_PROPOSAL_REASON_LIMIT,
  );
  const intent = optionalDraftText(
    record,
    'intent',
    'intent',
    PARALLEL_DRAFT_INTENT_LIMIT,
  );
  const proposalId = optionalDraftText(
    record,
    'proposalId',
    'proposalId',
    PARALLEL_PROPOSAL_ID_LIMIT,
  );
  const planId = optionalDraftText(
    record,
    'planId',
    'planId',
    PARALLEL_PROPOSAL_ID_LIMIT,
  );

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw parallelInvalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw parallelInvalid('operations 不能为空：至少 1 个操作', {
      field: 'operations',
    });
  }
  if (rawOperations.length > PARALLEL_DRAFT_OPERATION_LIMIT) {
    throw parallelInvalid(
      `operations 不能超过 ${PARALLEL_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      {
        field: 'operations',
        count: rawOperations.length,
        limit: PARALLEL_DRAFT_OPERATION_LIMIT,
      },
    );
  }

  return {
    schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision: rawBaseRevision,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    operations: rawOperations.map(parseParallelOperation),
  };
}

function assertParallelInquiryScope(
  state: ProjectState,
  scope: InquiryScope,
  scopeId: string | undefined,
  operationIndex: number,
  subtree: ReadonlySet<string>,
): void {
  if (scope === 'project') return;
  const id = scopeId!;
  if (scope === 'version') {
    const target = state.versions[id];
    if (target === undefined || target.deletedAt !== null) {
      throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${id}`, {
        versionId: id,
        operationIndex,
      });
    }
    return;
  }
  if (scope === 'goal') {
    if (state.goals[id] === undefined) {
      throw new DomainError('NODE_NOT_FOUND', `目标不存在：${id}`, {
        goalId: id,
        operationIndex,
      });
    }
    return;
  }
  if (scope === 'item') {
    const target = state.items[id];
    if (target === undefined || target.deletedAt !== null) {
      throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${id}`, {
        itemId: id,
        operationIndex,
      });
    }
    if (!subtree.has(id)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `事项不属于该版本：${target.name}（${target.id}）`,
        { itemId: id, operationIndex },
      );
    }
    return;
  }
  const target = state.systems[id];
  if (target === undefined || target.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `系统不存在或已删除：${id}`, {
      systemId: id,
      operationIndex,
    });
  }
}

/**
 * 校验草案引用的实体：版本必须存在；事项必须存在且属于版本子树；
 * 问询范围实体必须存在（item 范围同样限定版本子树）。
 * 只检查归属，不判断状态机或权限；不修改 state。
 */
export function assertParallelDraftReferences(
  state: ProjectState,
  draft: ParallelDraft,
): void {
  const version = resolveParallelVersion(state, draft.version);
  const subtree = new Set(descendantItemIds(state, version.id));
  draft.operations.forEach((operation, index) => {
    if (operation.type === 'record_inquiry') {
      assertParallelInquiryScope(
        state,
        operation.scope,
        operation.scopeId,
        index,
        subtree,
      );
      return;
    }
    const item = resolveRealityItem(state, operation.item);
    if (!subtree.has(item.id)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `事项不属于该版本：${item.name}（${item.id}）不在 ${version.name}（${version.id}）子树`,
        { itemId: item.id, versionId: version.id, operationIndex: index },
      );
    }
  });
}

/**
 * 草案 → 命令。
 *
 * 只编译白名单命令 declare_item_paths / record_inquiry；refs 只是草案引用，
 * 不进入命令。不执行命令，领域语义仍由命令层校验。
 */
export function parallelDraftCommands(
  state: ProjectState,
  draft: ParallelDraft,
): Command[] {
  return draft.operations.map((operation) => {
    if (operation.type === 'record_inquiry') {
      return {
        type: 'record_inquiry',
        scope: operation.scope,
        ...(operation.scopeId === undefined ? {} : { scopeId: operation.scopeId }),
        question: operation.question,
        options: operation.options.map((option) => ({
          label: option.label,
          ...(option.tradeoff === undefined ? {} : { tradeoff: option.tradeoff }),
        })),
        ...(operation.recommendationIndex === undefined
          ? {}
          : { recommendationIndex: operation.recommendationIndex }),
        blocking: operation.blocking,
      };
    }
    const item = resolveRealityItem(state, operation.item);
    return {
      type: 'declare_item_paths',
      itemId: item.id,
      paths: [...operation.paths],
      reason: operation.reason,
    };
  });
}

/** 草案级 finding；code 固定小写，便于 CLI / Agent 稳定判断。 */
export interface ParallelProposalFinding {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  /** 0 开始的操作下标；草案级问题为 null。 */
  operationIndex: number | null;
  /** 相关 ref；无法定位时为 null。 */
  ref: string | null;
  commandIndex: number | null;
  entityId: string | null;
}

/** 固定 finding code 顺序；同 code 保持产生顺序。 */
export const PARALLEL_PROPOSAL_FINDING_CODES = ['stale_base', 'unknown_ref'] as const;

function parallelFinding(
  code: string,
  severity: ParallelProposalFinding['severity'],
  message: string,
  extra: Partial<
    Pick<
      ParallelProposalFinding,
      'operationIndex' | 'ref' | 'commandIndex' | 'entityId'
    >
  > = {},
): ParallelProposalFinding {
  return {
    code,
    severity,
    message,
    operationIndex: extra.operationIndex ?? null,
    ref: extra.ref ?? null,
    commandIndex: extra.commandIndex ?? null,
    entityId: extra.entityId ?? null,
  };
}

function sortParallelFindings(
  findings: readonly ParallelProposalFinding[],
): ParallelProposalFinding[] {
  const rank = new Map<string, number>(
    PARALLEL_PROPOSAL_FINDING_CODES.map((code, index) => [code, index]),
  );
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((left, right) => {
      const leftRank =
        rank.get(left.finding.code) ?? PARALLEL_PROPOSAL_FINDING_CODES.length;
      const rightRank =
        rank.get(right.finding.code) ?? PARALLEL_PROPOSAL_FINDING_CODES.length;
      return leftRank - rightRank || left.index - right.index;
    })
    .map((entry) => entry.finding);
}

function planFindingToParallel(finding: PlanCheckFinding): ParallelProposalFinding {
  return {
    code: finding.code,
    severity: finding.severity,
    message: finding.message,
    operationIndex: null,
    ref: null,
    commandIndex: finding.commandIndex,
    entityId: finding.entityId,
  };
}

export interface BuildParallelProposalInput {
  /** 草案 JSON；结构见 ParallelDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface ParallelProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标版本。 */
  versionId: string;
  /** 内嵌的草案命令条数。 */
  operationCount: number;
  blocking: number;
  warning: number;
  findings: ParallelProposalFinding[];
}

export type BuildParallelProposalResult =
  | (ParallelProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (ParallelProposalSummary & { ok: false });

/**
 * 把 parallel-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构 / 长度 / 操作白名单由 parseParallelDraft 校验；
 * - 版本归属与事项 / 问询范围引用由 assertParallelDraftReferences 校验；
 * - baseRevision 必须等于当前 revision，否则 stale_base（blocking）；
 * - 每个操作的 refs 必须命中 parallel-context/v1 的 facts[].ref，否则
 *   unknown_ref（blocking）；
 * - 领域语义（状态机、权限、重复声明…）由 buildRecordProposalCommand 里的
 *   checkPlan + simulatePlan 逐条复用命令层校验。
 *
 * 纯函数：不修改 state、不写事件；只生成提案命令，不批准、不应用。
 */
export function buildParallelProposalCommand(
  state: ProjectState,
  input: BuildParallelProposalInput,
  context: CommandContext,
): BuildParallelProposalResult {
  const draft = parseParallelDraft(input.draft);
  const parallelContext = buildParallelContext(state, draft.version, {
    generatedAt: state.project.updatedAt,
    now: state.project.updatedAt,
  });
  const versionId = parallelContext.version.id;
  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw parallelInvalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  assertParallelDraftReferences(state, draft);
  const commands = parallelDraftCommands(state, draft);

  const findings: ParallelProposalFinding[] = [];
  if (draft.baseRevision !== parallelContext.baseRevision) {
    findings.push(
      parallelFinding(
        'stale_base',
        'blocking',
        `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${parallelContext.baseRevision}，请重新读取 parallel context`,
        { entityId: versionId },
      ),
    );
  }
  const factRefs = new Set(parallelContext.facts.map((fact) => fact.ref));
  draft.operations.forEach((operation, operationIndex) => {
    for (const ref of operation.refs ?? []) {
      if (factRefs.has(ref)) continue;
      findings.push(
        parallelFinding(
          'unknown_ref',
          'blocking',
          `operations[${operationIndex}].refs 未命中 parallel 事实索引：${ref}（可能是上下文截断；提高 limit 后重试）`,
          { operationIndex, ref },
        ),
      );
    }
  });

  const ordered = sortParallelFindings(findings);
  const blocking = ordered.filter((finding) => finding.severity === 'blocking').length;
  const warning = ordered.length - blocking;
  if (blocking > 0) {
    return {
      ok: false,
      proposalId,
      planId,
      baselineRevision: draft.baseRevision,
      versionId,
      operationCount: commands.length,
      blocking,
      warning,
      findings: ordered,
    };
  }

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: draft.baseRevision,
    },
    context,
  );

  const merged = sortParallelFindings([
    ...ordered,
    ...built.findings.map(planFindingToParallel),
  ]);
  const mergedBlocking = merged.filter(
    (finding) => finding.severity === 'blocking',
  ).length;
  const mergedWarning = merged.length - mergedBlocking;

  if (!built.ok) {
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId,
      operationCount: commands.length,
      blocking: mergedBlocking,
      warning: mergedWarning,
      findings: merged,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId,
    operationCount: commands.length,
    blocking: mergedBlocking,
    warning: mergedWarning,
    findings: merged,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
