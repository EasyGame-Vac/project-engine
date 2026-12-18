/**
 * 承诺证明投影 promise-proof/v1：从版本承诺走到事项验收事实的只读链条。
 *
 * 只读投影，不新增存储、不重算其它模块的规则：
 * - 子句、范围决定与有效范围复用 alignment/v1（effectiveScope / 最新对账）；
 * - 事项范围复用 graph 的版本子树，目标归属复用 GoalRecord.itemIds；
 * - 事项进度复用 derived 的 ProjectCalculator；
 * - 条件检查复用 checks 的 projectChecks，审查结论复用 review 的 projectReviews；
 * - 事项活跃复用 evolution 的 isItemActive。
 *
 * 输出按固定 gap code 顺序聚合，同类 gap 合并计数；supported 只表示链条没有 gap，
 * 不表示承诺已被证明。generatedAt 由调用方注入，不读系统时钟。
 *
 * 不保证（承诺证明是只读投影，不是裁决）：
 * - supported 不写回任何字段，不改变事项状态、验收条件、证据、进度或版本裁决；
 * - 未知一律按固定 unknown code 显式报告，不用 0 / 100 / 空串 / 版本名伪造缺失事实；
 * - 任何 unknown 存在时都不给出 supported（保守口径，宁可少证明）；
 * - 子句事项列表与每类 gap 引用按固定上限截断，counts 始终按全量统计；
 * - 旧 / 坏事件只被忽略或记成 unknown，不重放、不修复、不猜测 payload。
 */
import {
  effectiveScope,
  type AlignmentDecisionView,
  type AlignmentGoalView,
  type AlignmentStatus,
  type AlignmentStaleReason,
  type EffectiveScope,
} from './alignment.js';
import { projectChecks } from './checks.js';
import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { isItemActive } from './evolution.js';
import { descendantItemIds, getVersion } from './graph.js';
import { projectReviews } from './review.js';
import type { LifecycleStatus, ProjectState } from './types.js';

/** 承诺证明协议版本；字段一旦发布就向后兼容，只能新增。 */
export const PROMISE_PROOF_SCHEMA_VERSION = 'promise-proof/v1' as const;

/** 默认最多返回多少条子句；--limit 可覆盖。 */
export const PROMISE_PROOF_LIMIT = 20;

/** --limit 的上限；超过即拒绝，避免一次投影无界膨胀。 */
export const PROMISE_PROOF_LIMIT_MAX = 200;

/** 每条子句最多列出多少个事项。 */
export const PROMISE_PROOF_ITEM_LIMIT = 20;

/** 每类 gap / hint 最多保留多少个去重引用。 */
export const PROMISE_PROOF_REF_LIMIT = 10;

/**
 * gap code 的固定顺序；gaps / hints / counts.byCode 都按这个顺序输出。
 *
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 */
export const PROMISE_PROOF_GAP_CODES = [
  'clause_unmapped',
  'goal_without_active_item',
  'item_unfinished',
  'criterion_unmet',
  'evidence_missing',
  'check_failed',
  'check_stale',
  'check_missing',
  'review_missing',
  'review_rejected',
] as const;

export type PromiseProofGapCode = (typeof PROMISE_PROOF_GAP_CODES)[number];

export type PromiseProofSeverity = 'blocking' | 'warning';

/** 每个 gap code 固定的严重度；不由调用方改写。 */
export const PROMISE_PROOF_GAP_SEVERITY: Readonly<
  Record<PromiseProofGapCode, PromiseProofSeverity>
> = {
  clause_unmapped: 'warning',
  goal_without_active_item: 'warning',
  item_unfinished: 'blocking',
  criterion_unmet: 'blocking',
  evidence_missing: 'blocking',
  check_failed: 'blocking',
  check_stale: 'warning',
  check_missing: 'warning',
  review_missing: 'warning',
  review_rejected: 'blocking',
};

/** 每个 gap code 固定的关闭方式；提示只是建议，不自动执行。 */
export const PROMISE_PROOF_GAP_CLOSE_HINTS: Readonly<Record<PromiseProofGapCode, string>> = {
  clause_unmapped:
    '为子句补目标映射，或记录 drop / defer / replan 范围决定说明取舍：rdhub align record <文件> / rdhub scope record <版本> --from <文件>。',
  goal_without_active_item: '为目标挂载活跃事项，或调整目标范围：rdhub goal <目标>。',
  item_unfinished: '推进或完成事项：rdhub work <事项>。',
  criterion_unmet: '满足必要条件：rdhub criterion met <事项> <条件>。',
  evidence_missing: '补证据：rdhub evidence <事项> --criterion <条件> --uri <链接>。',
  check_failed: '修复后重新检查：rdhub check <事项> <条件> -- <命令>。',
  check_stale: '条件或事项已变化：重新检查：rdhub check <事项> <条件> -- <命令>。',
  check_missing: '补检查记录：rdhub check <事项> <条件> -- <命令>。',
  review_missing:
    '记录审查：rdhub review record <事项> --verdict approve|reject --reason <原因>。',
  review_rejected:
    '处理驳回原因后重新审查：rdhub review record <事项> --verdict approve|reject --reason <原因>。',
};

const GAP_LABELS: Readonly<Record<PromiseProofGapCode, string>> = {
  clause_unmapped: '子句没有可用目标承载',
  goal_without_active_item: '目标没有活跃事项承载',
  item_unfinished: '事项未完成',
  criterion_unmet: '必要条件未满足',
  evidence_missing: '必要条件缺证据',
  check_failed: '必要条件检查失败',
  check_stale: '必要条件检查已过期',
  check_missing: '必要条件没有检查记录',
  review_missing: '已完成事项没有审查结论',
  review_rejected: '已完成事项的最新审查为驳回',
};

/** 只有 drop / defer / replan 解释未覆盖子句；keep / add 不算解释。 */
const EXPLAINING_SCOPE_RESOLUTIONS: readonly string[] = ['drop', 'defer', 'replan'];

/** 版本目标：版本自身的事实 + 当前对账状态。 */
export interface PromiseProofVersion {
  id: string;
  name: string;
  status: LifecycleStatus;
  delivery: string;
  expectation: string | null;
  alignment: AlignmentStatus;
  staleReasons: AlignmentStaleReason[];
}

/** 子句引用的目标：事实原样保留，mapped / explained 只来自 alignment/v1。 */
export interface PromiseProofGoal {
  id: string;
  name: string | null;
  status: LifecycleStatus | null;
  exists: boolean;
  cancelled: boolean;
  mapped: boolean;
  explained: boolean;
  /** 该目标名下、版本子树内且活跃的事项；已取消 / 不活跃的不在此列。 */
  activeItemIds: string[];
}

/** 一条列出的事项：缺名 / 缺状态时保持 null，由渲染层显示未知。 */
export interface PromiseProofItem {
  id: string;
  name: string | null;
  status: LifecycleStatus | null;
  progress: number | null;
}

/** 一条子句的事项摘要：total 是链条内事项，cancelled / inactive 只计数不展开。 */
export interface PromiseProofItemSummary {
  total: number;
  completed: number;
  unfinished: number;
  cancelled: number;
  inactive: number;
  /** 链条内事项进度平均值；没有可用进度时为 null。 */
  progress: number | null;
  /** 最多列出的前 PROMISE_PROOF_ITEM_LIMIT 个事项，按 id 排序。 */
  entries: PromiseProofItem[];
  limit: number;
  truncated: boolean;
  /** 截断前的事项总数（等于 total）。 */
  originalCount: number;
  /** 实际列出的事项数。 */
  keptCount: number;
}

/** 同类 gap 合并后的条目：count 是出现次数，refs 是稳定 id。 */
export interface PromiseProofGap {
  code: PromiseProofGapCode;
  severity: PromiseProofSeverity;
  count: number;
  message: string;
  refs: string[];
  refLimit: number;
  truncated: boolean;
  /** 截断前的去重引用数。 */
  originalCount: number;
  /** 实际保留的引用数。 */
  keptCount: number;
}

export type PromiseProofClauseSource = 'alignment' | 'delivery';

export type PromiseProofClauseStatus = 'supported' | 'explained' | 'warning' | 'blocking';

/** 一条子句：key / 文本 / 来源 / 目标 / 事项摘要 / gap / 是否 supported / 状态。 */
export interface PromiseProofClause {
  key: string;
  text: string;
  source: PromiseProofClauseSource;
  goals: PromiseProofGoal[];
  items: PromiseProofItemSummary;
  gaps: PromiseProofGap[];
  /** 只表示链条没有 gap，不表示承诺已被证明。 */
  supported: boolean;
  status: PromiseProofClauseStatus;
}

/** 启发式提示：汇总同类 gap，不改变任何事实。 */
export interface PromiseProofHint {
  code: PromiseProofGapCode;
  severity: PromiseProofSeverity;
  heuristic: true;
  count: number;
  message: string;
  closeHint: string;
  refs: string[];
  refLimit: number;
  truncated: boolean;
  originalCount: number;
  keptCount: number;
}

/** 无法由当前事实判定的点；unknowns 只陈述不知道，不当作通过。 */
export const PROMISE_PROOF_UNKNOWN_CODES = [
  'alignment_missing',
  'goal_missing',
  'item_progress_unknown',
  'clause_text_missing',
  'goal_name_missing',
  'item_missing',
  'item_name_missing',
  'criterion_missing',
  'check_command_missing',
  'review_verdict_missing',
  'event_payload_missing',
] as const;

export type PromiseProofUnknownCode = (typeof PROMISE_PROOF_UNKNOWN_CODES)[number];

const UNKNOWN_LABELS: Readonly<Record<PromiseProofUnknownCode, string>> = {
  alignment_missing: '没有对账记录：子句回退为版本交付，承诺到目标的映射未知',
  goal_missing: '子句引用的目标已不存在',
  item_progress_unknown: '事项进度未知（仍是未知，不按 0 或 100 计）',
  clause_text_missing: '子句文本为空：显示未知，不用版本名或其它字段顶替',
  goal_name_missing: '目标名缺失：显示未知，不用 id 顶替',
  item_missing: '目标引用的事项已不存在：跳过该事项，不伪造状态',
  item_name_missing: '事项名缺失：显示未知，不用 id 顶替',
  criterion_missing: '事项引用的验收条件已不存在：跳过该条件，不猜测结论',
  check_command_missing: '检查记录缺失命令：结论保留，命令显示未知',
  review_verdict_missing: '审查记录缺失结论：显示未知，不当作通过',
  event_payload_missing: '旧 / 坏事件缺少必要 payload：忽略该事件并继续',
};

export interface PromiseProofUnknown {
  code: PromiseProofUnknownCode;
  count: number;
  message: string;
  refs: string[];
}

export interface PromiseProofCounts {
  clauses: number;
  explainedClauses: number;
  supportedClauses: number;
  unprovenClauses: number;
  goals: number;
  cancelledGoals: number;
  missingGoals: number;
  items: number;
  completedItems: number;
  unfinishedItems: number;
  cancelledItems: number;
  inactiveItems: number;
  gaps: number;
  blocking: number;
  warning: number;
  byCode: Record<PromiseProofGapCode, number>;
}

/** promise-proof/v1 固定输出。 */
export interface PromiseProof {
  schemaVersion: typeof PROMISE_PROOF_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: PromiseProofVersion;
  clauses: PromiseProofClause[];
  counts: PromiseProofCounts;
  truncated: boolean;
  hints: PromiseProofHint[];
  unknowns: PromiseProofUnknown[];
}

export interface BuildPromiseProofOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
  /** 最多返回多少条子句；必须是正整数，默认 PROMISE_PROOF_LIMIT。 */
  limit?: number;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function positiveLimit(value: number | undefined, fallback: number, max: number): number {
  const limit = value ?? fallback;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw invalid(`limit 必须是 1..${max} 的整数：${String(limit)}`, {
      field: 'limit',
      limit,
      max,
    });
  }
  return limit;
}

/** 一条待展开的子句：视图事实 + 是否被有效范围决定解释。 */
interface ClauseSeed {
  key: string;
  text: string;
  source: PromiseProofClauseSource;
  goalIds: string[];
  covered: boolean;
  decision: AlignmentDecisionView | null;
}

/**
 * 子句来源：
 * - 有最新对账时，按对账记录里的子句顺序（不是 key 排序）；
 * - 没有对账时，回退为单一 delivery 子句：文本取版本交付，空时取版本名称，
 *   目标取该版本全部未取消目标。
 */
function clauseSeeds(scope: EffectiveScope): ClauseSeed[] {
  if (scope.latest !== null) {
    const byKey = new Map(scope.clauses.map((clause) => [clause.key, clause]));
    return scope.latest.clauses.map((record) => {
      const view = byKey.get(record.key);
      return {
        key: record.key,
        text: record.text,
        source: 'alignment',
        goalIds: [...record.goalIds],
        covered: view?.covered ?? false,
        decision: view?.decision ?? null,
      };
    });
  }
  const delivery = scope.version.delivery.trim();
  return [
    {
      key: 'delivery',
      text: delivery.length > 0 ? scope.version.delivery : scope.version.name,
      source: 'delivery',
      goalIds: scope.goals.map((goal) => goal.id),
      covered: scope.goals.length > 0,
      decision: null,
    },
  ];
}

function explainedByScope(clause: ClauseSeed): boolean {
  return (
    clause.decision !== null &&
    clause.decision.valid &&
    EXPLAINING_SCOPE_RESOLUTIONS.includes(clause.decision.resolution)
  );
}

/** 目标事实 + 该目标名下事项的活跃 / 取消 / 不活跃分类。 */
interface GoalChain {
  fact: PromiseProofGoal;
  cancelledItemIds: string[];
  inactiveItemIds: string[];
  /** goal 引用了、但 state.items 里不存在的事项 id。 */
  missingItemIds: string[];
}

function goalChainOf(
  state: ProjectState,
  goalId: string,
  scopeGoalById: Map<string, AlignmentGoalView>,
  subtree: Set<string>,
): GoalChain {
  const record = state.goals?.[goalId];
  const view = scopeGoalById.get(goalId);
  const exists = record !== undefined;
  const status = record?.status ?? null;
  const cancelled = status === 'cancelled';
  const name = typeof record?.name === 'string' && record.name.trim().length > 0 ? record.name : null;
  const activeItemIds: string[] = [];
  const cancelledItemIds: string[] = [];
  const inactiveItemIds: string[] = [];
  const missingItemIds: string[] = [];
  if (record !== undefined && !cancelled) {
    const declared = Array.isArray(record.itemIds) ? record.itemIds : [];
    for (const id of [...new Set(declared)].sort(compareText)) {
      const item = state.items[id];
      if (item === undefined) {
        missingItemIds.push(id);
        continue;
      }
      if (!subtree.has(id) || item.deletedAt !== null) continue;
      if (item.status === 'cancelled') {
        cancelledItemIds.push(id);
      } else if (!isItemActive(state, id)) {
        inactiveItemIds.push(id);
      } else {
        activeItemIds.push(id);
      }
    }
  }
  return {
    fact: {
      id: goalId,
      name,
      status,
      exists,
      cancelled,
      mapped: view?.mapped ?? false,
      explained: view?.explained ?? false,
      activeItemIds,
    },
    cancelledItemIds,
    inactiveItemIds,
    missingItemIds,
  };
}

/** 一次 gap 出现；最终按 code 合并。 */
interface GapOccurrence {
  code: PromiseProofGapCode;
  refs: string[];
}

function gapMessage(code: PromiseProofGapCode, count: number): string {
  const label = GAP_LABELS[code];
  return count > 1 ? `${label}（${count} 处）` : label;
}

function capRefs(refs: Iterable<string>): {
  refs: string[];
  refLimit: number;
  truncated: boolean;
  originalCount: number;
  keptCount: number;
} {
  const sorted = [...new Set(refs)].sort(compareText);
  const kept = sorted.slice(0, PROMISE_PROOF_REF_LIMIT);
  return {
    refs: kept,
    refLimit: PROMISE_PROOF_REF_LIMIT,
    truncated: sorted.length > kept.length,
    originalCount: sorted.length,
    keptCount: kept.length,
  };
}

function mergeGaps(occurrences: readonly GapOccurrence[]): PromiseProofGap[] {
  const merged = new Map<PromiseProofGapCode, { count: number; refs: Set<string> }>();
  for (const occurrence of occurrences) {
    const entry = merged.get(occurrence.code) ?? { count: 0, refs: new Set<string>() };
    entry.count += 1;
    for (const ref of occurrence.refs) entry.refs.add(ref);
    merged.set(occurrence.code, entry);
  }
  return PROMISE_PROOF_GAP_CODES.filter((code) => merged.has(code)).map((code) => {
    const entry = merged.get(code)!;
    return {
      code,
      severity: PROMISE_PROOF_GAP_SEVERITY[code],
      count: entry.count,
      message: gapMessage(code, entry.count),
      ...capRefs(entry.refs),
    };
  });
}

function clauseStatusOf(
  gaps: readonly PromiseProofGap[],
  explained: boolean,
): PromiseProofClauseStatus {
  if (gaps.some((gap) => gap.severity === 'blocking')) return 'blocking';
  if (gaps.length > 0) return 'warning';
  return explained ? 'explained' : 'supported';
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * 构建 promise-proof/v1。
 *
 * 纯函数、只读：不修改 state、不产生事件、不改 revision；同一 state / options 输出完全一致。
 * 版本解析失败（不存在、已删除、重名）由 alignment/v1 直接抛 DomainError，不猜目标。
 */
export function buildPromiseProof(
  state: ProjectState,
  target: string,
  options: BuildPromiseProofOptions,
): PromiseProof {
  const limit = positiveLimit(options.limit, PROMISE_PROOF_LIMIT, PROMISE_PROOF_LIMIT_MAX);
  const scope = effectiveScope(state, target, { generatedAt: options.generatedAt });
  const versionId = scope.version.id;
  const version = getVersion(state, versionId);
  const subtree = new Set(descendantItemIds(state, versionId));
  const calculator = new ProjectCalculator(state, options.derived);
  const reviews = projectReviews(state);
  const scopeGoalById = new Map(scope.goals.map((goal) => [goal.id, goal]));
  const events = Array.isArray(state.events) ? state.events : [];

  const unknownRefs = new Map<PromiseProofUnknownCode, Set<string>>();
  const addUnknown = (code: PromiseProofUnknownCode, ref: string): void => {
    const refs = unknownRefs.get(code) ?? new Set<string>();
    refs.add(ref);
    unknownRefs.set(code, refs);
  };

  const allClauses: PromiseProofClause[] = [];
  const goalIds = new Set<string>();
  const cancelledGoalIds = new Set<string>();
  const missingGoalIds = new Set<string>();
  const itemIds = new Set<string>();
  const completedItemIds = new Set<string>();
  const unfinishedItemIds = new Set<string>();
  const cancelledItemIds = new Set<string>();
  const inactiveItemIds = new Set<string>();
  const progressUnknownItemIds = new Set<string>();
  const hintMerged = new Map<PromiseProofGapCode, { count: number; refs: Set<string> }>();
  let explainedClauses = 0;

  for (const seed of clauseSeeds(scope)) {
    const explained = !seed.covered && explainedByScope(seed);
    if (explained) explainedClauses += 1;

    const goals: PromiseProofGoal[] = [];
    const chainItemIds = new Set<string>();
    const clauseCancelledItemIds = new Set<string>();
    const clauseInactiveItemIds = new Set<string>();
    const occurrences: GapOccurrence[] = [];

    if (!seed.covered && !explained) {
      occurrences.push({ code: 'clause_unmapped', refs: [seed.key] });
    }

    for (const goalId of seed.goalIds) {
      const chain = goalChainOf(state, goalId, scopeGoalById, subtree);
      goals.push(chain.fact);
      for (const id of chain.cancelledItemIds) clauseCancelledItemIds.add(id);
      for (const id of chain.inactiveItemIds) clauseInactiveItemIds.add(id);
      for (const id of chain.missingItemIds) addUnknown('item_missing', id);
      if (!chain.fact.exists) {
        missingGoalIds.add(goalId);
        addUnknown('goal_missing', goalId);
        continue;
      }
      if (chain.fact.name === null) addUnknown('goal_name_missing', goalId);
      if (chain.fact.cancelled) {
        cancelledGoalIds.add(goalId);
        continue;
      }
      goalIds.add(goalId);
      if (chain.fact.activeItemIds.length === 0) {
        occurrences.push({ code: 'goal_without_active_item', refs: [goalId] });
      }
      for (const id of chain.fact.activeItemIds) chainItemIds.add(id);
    }

    const orderedItemIds = [...chainItemIds].sort(compareText);
    const progressValues: number[] = [];
    const itemEntries: PromiseProofItem[] = [];
    let completed = 0;
    for (const id of orderedItemIds) {
      const item = state.items[id]!;
      itemIds.add(id);
      const progress = calculator.progress(id).value;
      if (progress !== null) progressValues.push(progress);
      else progressUnknownItemIds.add(id);
      const itemName =
        typeof item.name === 'string' && item.name.trim().length > 0 ? item.name : null;
      if (itemName === null) addUnknown('item_name_missing', id);
      itemEntries.push({ id, name: itemName, status: item.status ?? null, progress });

      const rawCriteria = Array.isArray(item.criteria) ? item.criteria : null;
      if (rawCriteria === null) addUnknown('criterion_missing', id);
      const criteria = (rawCriteria ?? []).filter(
        (criterion) =>
          criterion !== null &&
          typeof criterion === 'object' &&
          typeof criterion.id === 'string' &&
          criterion.id.length > 0,
      );
      if (rawCriteria !== null && criteria.length !== rawCriteria.length) {
        addUnknown('criterion_missing', id);
      }
      const criteriaIds = new Set(criteria.map((criterion) => criterion.id));
      for (const event of events) {
        if (event.projectId !== state.project.id || event.nodeId !== id) continue;
        if (event.type !== 'criterion.checked') continue;
        const payload = event.payload;
        if (payload === null || typeof payload !== 'object') {
          addUnknown('event_payload_missing', event.eventId);
          continue;
        }
        const criterionId = payload['criterionId'];
        if (typeof criterionId !== 'string' || criterionId.length === 0) {
          addUnknown('event_payload_missing', event.eventId);
          continue;
        }
        if (!criteriaIds.has(criterionId)) {
          addUnknown('criterion_missing', `${id}:${criterionId}`);
          continue;
        }
        const exitCode = payload['exitCode'];
        if (typeof exitCode !== 'number' || !Number.isInteger(exitCode)) {
          addUnknown('event_payload_missing', event.eventId);
        } else if (
          typeof payload['command'] !== 'string' ||
          payload['command'].trim().length === 0
        ) {
          addUnknown('check_command_missing', `${id}:${criterionId}`);
        }
      }

      const latestReview = reviews.find((record) => record.itemId === id) ?? null;
      if (latestReview !== null && latestReview.verdict === null) {
        addUnknown('review_verdict_missing', latestReview.reviewId ?? latestReview.eventId);
      }

      if (item.status !== 'completed') {
        unfinishedItemIds.add(id);
        occurrences.push({ code: 'item_unfinished', refs: [id] });
        // 未完成事项只报一条阻断，不展开条件 / 检查 / 审查细节，避免噪音盖过价值。
        continue;
      }
      completedItemIds.add(id);
      completed += 1;

      if (latestReview === null) {
        occurrences.push({ code: 'review_missing', refs: [id] });
        addUnknown('review_verdict_missing', id);
      } else if (latestReview.verdict === null) {
        occurrences.push({ code: 'review_missing', refs: [id] });
      } else if (latestReview.verdict === 'reject') {
        occurrences.push({
          code: 'review_rejected',
          refs: [id, latestReview.reviewId ?? latestReview.eventId],
        });
      }

      // 坏条件只影响本事项：用过滤后的副本重算检查，不修改真实 state。
      const checkState =
        rawCriteria !== null && criteria.length === rawCriteria.length
          ? state
          : { ...state, items: { ...state.items, [id]: { ...item, criteria } } };
      const checkById = new Map(
        projectChecks(checkState, id).map((check) => [check.criterionId, check]),
      );
      const evidence = Array.isArray(item.evidence) ? item.evidence : [];
      for (const criterion of criteria) {
        // 与验收门禁同口径：只展开必要条件；可选条件不制造 blocking。
        if (!criterion.required) continue;
        if (criterion.status !== 'met') {
          occurrences.push({ code: 'criterion_unmet', refs: [id, criterion.id] });
        }
        const evidenceIds = Array.isArray(criterion.evidenceIds) ? criterion.evidenceIds : [];
        const hasEvidence = evidenceIds.some((evidenceId) =>
          evidence.some((entry) => entry.id === evidenceId),
        );
        if (!hasEvidence) {
          occurrences.push({ code: 'evidence_missing', refs: [id, criterion.id] });
        }
        const check = checkById.get(criterion.id);
        const outcome = check?.outcome ?? 'none';
        if (check !== undefined && outcome !== 'none' && check.command === null) {
          addUnknown('check_command_missing', `${id}:${criterion.id}`);
        }
        if (outcome === 'fail') {
          occurrences.push({ code: 'check_failed', refs: [id, criterion.id] });
        } else if (outcome === 'stale') {
          occurrences.push({ code: 'check_stale', refs: [id, criterion.id] });
        } else if (outcome === 'none') {
          occurrences.push({ code: 'check_missing', refs: [id, criterion.id] });
        }
      }
    }

    for (const id of clauseCancelledItemIds) cancelledItemIds.add(id);
    for (const id of clauseInactiveItemIds) inactiveItemIds.add(id);

    // 提示从原始出现聚合，先于 refs 截断，因此 originalCount 仍是全量。
    for (const occurrence of occurrences) {
      const entry = hintMerged.get(occurrence.code) ?? { count: 0, refs: new Set<string>() };
      entry.count += 1;
      for (const ref of occurrence.refs) entry.refs.add(ref);
      hintMerged.set(occurrence.code, entry);
    }

    const gaps = mergeGaps(occurrences);
    if (seed.text.trim().length === 0) addUnknown('clause_text_missing', seed.key);
    allClauses.push({
      key: seed.key,
      text: seed.text,
      source: seed.source,
      goals,
      items: {
        total: orderedItemIds.length,
        completed,
        unfinished: orderedItemIds.length - completed,
        cancelled: clauseCancelledItemIds.size,
        inactive: clauseInactiveItemIds.size,
        progress: average(progressValues),
        entries: itemEntries.slice(0, PROMISE_PROOF_ITEM_LIMIT),
        limit: PROMISE_PROOF_ITEM_LIMIT,
        truncated: itemEntries.length > PROMISE_PROOF_ITEM_LIMIT,
        originalCount: itemEntries.length,
        keptCount: Math.min(itemEntries.length, PROMISE_PROOF_ITEM_LIMIT),
      },
      gaps,
      supported: gaps.length === 0,
      status: clauseStatusOf(gaps, explained),
    });
  }

  const byCode = Object.fromEntries(
    PROMISE_PROOF_GAP_CODES.map((code) => [code, 0]),
  ) as Record<PromiseProofGapCode, number>;
  let gaps = 0;
  let blocking = 0;
  let warning = 0;
  for (const clause of allClauses) {
    for (const gap of clause.gaps) {
      byCode[gap.code] += gap.count;
      gaps += gap.count;
      if (gap.severity === 'blocking') blocking += gap.count;
      else warning += gap.count;
    }
  }

  const hints: PromiseProofHint[] = PROMISE_PROOF_GAP_CODES.filter((code) =>
    hintMerged.has(code),
  ).map((code) => {
    const entry = hintMerged.get(code)!;
    return {
      code,
      severity: PROMISE_PROOF_GAP_SEVERITY[code],
      heuristic: true,
      count: entry.count,
      message: gapMessage(code, entry.count),
      closeHint: PROMISE_PROOF_GAP_CLOSE_HINTS[code],
      ...capRefs(entry.refs),
    };
  });

  if (scope.latest === null) addUnknown('alignment_missing', versionId);
  for (const itemId of progressUnknownItemIds) addUnknown('item_progress_unknown', itemId);
  const unknowns: PromiseProofUnknown[] = PROMISE_PROOF_UNKNOWN_CODES.filter((code) =>
    unknownRefs.has(code),
  ).map((code) => {
    const refs = [...unknownRefs.get(code)!].sort(compareText);
    return { code, count: refs.length, message: UNKNOWN_LABELS[code], refs };
  });

  // 保守口径：有任何未知就不声称 supported；只改本地投影，不写回 state。
  if (unknowns.length > 0) {
    for (const clause of allClauses) {
      if (!clause.supported) continue;
      clause.supported = false;
      if (clause.status === 'supported') clause.status = 'warning';
    }
  }

  const supportedClauses = allClauses.filter((clause) => clause.supported).length;
  const counts: PromiseProofCounts = {
    clauses: allClauses.length,
    explainedClauses,
    supportedClauses,
    unprovenClauses: allClauses.length - supportedClauses,
    goals: goalIds.size,
    cancelledGoals: cancelledGoalIds.size,
    missingGoals: missingGoalIds.size,
    items: itemIds.size,
    completedItems: completedItemIds.size,
    unfinishedItems: unfinishedItemIds.size,
    cancelledItems: cancelledItemIds.size,
    inactiveItems: inactiveItemIds.size,
    gaps,
    blocking,
    warning,
    byCode,
  };

  return {
    schemaVersion: PROMISE_PROOF_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    version: {
      id: version.id,
      name: version.name,
      status: version.status,
      delivery: scope.version.delivery,
      expectation: scope.version.expectation,
      alignment: scope.status,
      staleReasons: [...scope.staleReasons],
    },
    clauses: allClauses.slice(0, limit),
    counts,
    truncated: allClauses.length > limit,
    hints,
    unknowns,
  };
}
