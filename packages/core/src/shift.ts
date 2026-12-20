/**
 * 班次建议 work-shift/v1：回答「这一班要做什么」。
 *
 * 只读投影，不新增存储：
 * - 版本按 id 或唯一名称解析（复用 work-parallel/v1 的解析与错误码）；
 * - 波次、冲突、occupied / review / blocked / excluded 全部复用 work-parallel/v1，
 *   这里不重算依赖、路径或租约规则；
 * - 只新增班次特有字段：班次 id、选中波次、逐事项的验收门禁摘要、开放回合、
 *   有效租约、契约状态与预期的人判断；
 * - generatedAt 必须由调用方注入，now 只用于判断租约是否过期；
 * - 每节独立上限并显式给 total / truncated；计数按全量；
 * - 不读系统时钟、不发网络请求、不写 state、不产生事件、不改 revision。
 *
 * 边界：班次是建议，不是锁；提案不是执行；报告不是裁决。
 */
import { latestWorkContract } from './contract.js';
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import {
  WORK_PARALLEL_LIMIT,
  WORK_PARALLEL_LIMIT_MAX,
  buildWorkParallel,
  type WorkParallelBoundary,
  type WorkParallelCounts,
  type WorkParallelItem,
  type WorkParallelLease,
  type WorkParallelProjection,
  type WorkParallelRound,
  type WorkParallelSection,
  type WorkParallelWave,
} from './parallel.js';
import { openRoundOf } from './round.js';
import type { LifecycleStatus, ProjectState } from './types.js';
import { activeWorkLease } from './work-lease.js';

/** 班次建议的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const WORK_SHIFT_SCHEMA_VERSION = 'work-shift/v1' as const;

/** 每节默认条目上限；与并行建议共用同一套上限。 */
export const WORK_SHIFT_LIMIT = WORK_PARALLEL_LIMIT;

/** 每节条目上限的最大值。 */
export const WORK_SHIFT_LIMIT_MAX = WORK_PARALLEL_LIMIT_MAX;

/** 固定的边界声明：班次只是建议，永远不是锁、执行或裁决。 */
export const WORK_SHIFT_BOUNDARY_STATEMENT =
  '班次是建议，不是锁；提案不是执行；报告不是裁决。' as const;

/** 固定的原因 code 顺序；只解释班次特有的事实。 */
export const WORK_SHIFT_REASON_CODES = [
  'selected_wave',
  'path_conflict',
  'prerequisite',
  'lease_active',
  'round_open',
  'review_pending',
  'acceptance_pending',
  'contract_open',
] as const;

export type WorkShiftReasonCode = (typeof WORK_SHIFT_REASON_CODES)[number];

/** 固定的预期人判断 code 顺序。 */
export const WORK_SHIFT_DECISION_CODES = [
  'none',
  'order',
  'hold',
  'review',
] as const;

export type WorkShiftDecisionCode = (typeof WORK_SHIFT_DECISION_CODES)[number];

/** 固定的停止条件 code 顺序。 */
export const WORK_SHIFT_STOP_CODES = [
  'empty',
  'conflict',
  'occupied',
  'review_pending',
  'acceptance_pending',
  'blocked',
] as const;

export type WorkShiftStopCode = (typeof WORK_SHIFT_STOP_CODES)[number];

const REASON_MESSAGES: Record<WorkShiftReasonCode, string> = {
  selected_wave: '入选本次班次波次',
  path_conflict: '声明路径重叠，需要人确认先后',
  prerequisite: '有未完成前置，按波次等待',
  lease_active: '存在有效租约',
  round_open: '存在开放回合',
  review_pending: '事项处于 review',
  acceptance_pending: '验收门禁未通过',
  contract_open: '已记录回合契约',
};

const DECISION_MESSAGES: Record<WorkShiftDecisionCode, string> = {
  none: '无需人判断，可直接开工',
  order: '需要人决定与冲突事项的先后',
  hold: '被租约或开放回合占用，需要人协调',
  review: '需要人做验收判断',
};

/** 班次边界：复用并行边界的固定形状，只替换声明文本。 */
export interface WorkShiftBoundary extends Omit<WorkParallelBoundary, 'statement'> {
  statement: typeof WORK_SHIFT_BOUNDARY_STATEMENT;
}

/**
 * 验收门禁摘要：条件计数 + 验收结论。
 *
 * accepted / unmetRequired / reasons 直接复用派生计算器的验收口径；
 * 条件计数只是当前事项条件的读时现状，不新增门禁规则。
 */
export interface WorkShiftGateSummary {
  criteria: number;
  required: number;
  met: number;
  unmet: number;
  unknown: number;
  evidence: number;
  accepted: boolean;
  unmetRequired: string[];
  reasons: string[];
}

/** 班次里的单个事项；只新增班次特有字段。 */
export interface WorkShiftItem {
  itemId: string;
  itemName: string;
  status: LifecycleStatus;
  wave: number;
  pathsDeclared: boolean;
  paths: string[];
  conflicts: string[];
  dependsOn: string[];
  gate: WorkShiftGateSummary;
  /** 开放回合；没有时为 null。 */
  openRound: WorkParallelRound | null;
  /** 有效租约；没有时为 null。 */
  lease: WorkParallelLease | null;
  /** 契约状态：还没有记录 / 已有记录。 */
  contract: 'none' | 'open';
  /** 最新契约 id；没有契约时为 null。 */
  contractId: string | null;
  /** 预期的人判断。 */
  decision: WorkShiftDecisionCode;
  reasons: WorkShiftReasonCode[];
  stops: WorkShiftStopCode[];
}

/** 聚合后的一条原因；itemIds 稳定排序。 */
export interface WorkShiftReason {
  code: WorkShiftReasonCode;
  message: string;
  itemIds: string[];
}

/** 聚合后的一条预期人判断。 */
export interface WorkShiftDecision {
  code: WorkShiftDecisionCode;
  message: string;
  itemIds: string[];
}

/** 聚合后的一条停止条件。 */
export interface WorkShiftStop {
  code: WorkShiftStopCode;
  message: string;
  itemIds: string[];
}

/** 班次计数：并行计数全量保留，只追加班次特有计数。 */
export interface WorkShiftCounts extends WorkParallelCounts {
  /** 选中波次的成员数（全量，不受分节截断影响）。 */
  members: number;
  /** 成员中带路径 / 未知足迹冲突的事项数。 */
  memberConflicted: number;
  /** 成员中存在有效租约的事项数。 */
  leased: number;
  /** 成员中存在开放回合的事项数。 */
  roundOpen: number;
  /** 成员中已有契约的事项数。 */
  contracted: number;
  /** 成员中验收门禁已通过的事项数。 */
  accepted: number;
  /** 成员中需要人判断（decision != none）的事项数。 */
  decisions: number;
  /** 停止条件条数（去重后）。 */
  stops: number;
}

/** work-shift/v1 固定输出：work-parallel/v1 的全部字段 + 班次特有字段。 */
export interface WorkShiftProjection
  extends Omit<WorkParallelProjection, 'schemaVersion' | 'boundary' | 'counts'> {
  schemaVersion: typeof WORK_SHIFT_SCHEMA_VERSION;
  boundary: WorkShiftBoundary;
  counts: WorkShiftCounts;
  /** 班次 id：shift:<版本 id>:w<波次>:r<revision>；没有可开工波次时为 null。 */
  shiftId: string | null;
  /** 选中的波次；没有可开工波次时为 null。 */
  wave: number | null;
  /** ready：有波次；empty：没有任何可开工波次（显式说明，不伪造空班次）。 */
  status: 'ready' | 'empty';
  /** 选中波次的事项；按 work-parallel/v1 的成员顺序。 */
  shift: WorkParallelSection<WorkShiftItem>;
  reasons: WorkParallelSection<WorkShiftReason>;
  decisions: WorkParallelSection<WorkShiftDecision>;
  stops: WorkParallelSection<WorkShiftStop>;
}

export interface BuildWorkShiftOptions {
  /** 必填：投影生成时间，由调用方注入。 */
  generatedAt: string;
  /** 租约过期判断时间；缺省等于 generatedAt，保证同输入可复现。 */
  now?: string;
  /** 每节条目上限；默认 WORK_SHIFT_LIMIT，最大 WORK_SHIFT_LIMIT_MAX。 */
  limit?: number;
  /** 指定波次；缺省选第一个可开工波次。 */
  wave?: number;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return WORK_SHIFT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }
  if (limit > WORK_SHIFT_LIMIT_MAX) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `limit 不能超过 ${WORK_SHIFT_LIMIT_MAX}：${limit}`,
      { limit, max: WORK_SHIFT_LIMIT_MAX },
    );
  }
  return limit;
}

function normalizeWave(wave: number | undefined): number | undefined {
  if (wave === undefined) return undefined;
  if (!Number.isInteger(wave) || wave < 1) {
    throw new DomainError('INVALID_ARGUMENT', `波次必须是正整数：${String(wave)}`, { wave });
  }
  return wave;
}

function sectionOf<T>(
  entries: readonly T[],
  limit: number,
  total = entries.length,
): WorkParallelSection<T> {
  const kept = entries.slice(0, limit);
  return { entries: kept, total, truncated: total > kept.length };
}

/** 把并行分节重新裁到本次班次的 limit；total 保持全量。 */
function relimitSection<T>(
  section: WorkParallelSection<T>,
  limit: number,
): WorkParallelSection<T> {
  return sectionOf(section.entries, limit, section.total);
}

/** 波次内事项同样按 limit 显式截断；total 保持全量。 */
function relimitWave(wave: WorkParallelWave, limit: number): WorkParallelWave {
  const items = wave.items.slice(0, limit);
  return { wave: wave.wave, items, total: wave.total, truncated: wave.total > items.length };
}

function gateSummary(
  state: ProjectState,
  itemId: string,
  calculator: ProjectCalculator,
): WorkShiftGateSummary {
  const item = state.items[itemId]!;
  const acceptance = calculator.acceptance(itemId);
  const criteria = item.criteria;
  return {
    criteria: criteria.length,
    required: criteria.filter((criterion) => criterion.required).length,
    met: criteria.filter((criterion) => criterion.status === 'met').length,
    unmet: criteria.filter((criterion) => criterion.status === 'unmet').length,
    unknown: criteria.filter((criterion) => criterion.status === 'unknown').length,
    evidence: item.evidence.length,
    accepted: acceptance.accepted,
    unmetRequired: [...acceptance.unmetRequiredCriteria],
    reasons: [...acceptance.reasons],
  };
}

function decisionOf(
  item: WorkParallelItem,
  gate: WorkShiftGateSummary,
  lease: WorkParallelLease | null,
  round: WorkParallelRound | null,
): WorkShiftDecisionCode {
  if (lease !== null || round !== null) return 'hold';
  if (item.status === 'review') return 'review';
  if (!gate.accepted) return 'review';
  if (item.conflicts.length > 0) return 'order';
  return 'none';
}

function reasonsOf(
  item: WorkParallelItem,
  gate: WorkShiftGateSummary,
  lease: WorkParallelLease | null,
  round: WorkParallelRound | null,
  contract: 'none' | 'open',
): WorkShiftReasonCode[] {
  const reasons: WorkShiftReasonCode[] = ['selected_wave'];
  if (item.conflicts.length > 0) reasons.push('path_conflict');
  if (item.dependsOn.length > 0) reasons.push('prerequisite');
  if (lease !== null) reasons.push('lease_active');
  if (round !== null) reasons.push('round_open');
  if (item.status === 'review') reasons.push('review_pending');
  if (!gate.accepted) reasons.push('acceptance_pending');
  if (contract === 'open') reasons.push('contract_open');
  return reasons;
}

function stopsOf(
  item: WorkParallelItem,
  gate: WorkShiftGateSummary,
  lease: WorkParallelLease | null,
  round: WorkParallelRound | null,
): WorkShiftStopCode[] {
  const stops: WorkShiftStopCode[] = [];
  if (item.conflicts.length > 0) stops.push('conflict');
  if (lease !== null || round !== null) stops.push('occupied');
  if (item.status === 'review') stops.push('review_pending');
  if (!gate.accepted) stops.push('acceptance_pending');
  return stops;
}

interface CodedItem<C extends string> {
  itemId: string;
  codes: readonly C[];
}

/** 按固定 code 顺序聚合；没有出现的 code 不输出。 */
function aggregate<C extends string>(
  codes: readonly C[],
  entries: readonly CodedItem<C>[],
  message: (code: C, itemIds: readonly string[]) => string,
): Array<{ code: C; message: string; itemIds: string[] }> {
  const buckets = new Map<C, Set<string>>();
  for (const entry of entries) {
    for (const code of entry.codes) {
      const bucket = buckets.get(code) ?? new Set<string>();
      bucket.add(entry.itemId);
      buckets.set(code, bucket);
    }
  }
  return codes.flatMap((code) => {
    const bucket = buckets.get(code);
    if (bucket === undefined) return [];
    const itemIds = [...bucket].sort(compareText);
    return [{ code, message: message(code, itemIds), itemIds }];
  });
}

function stopMessage(
  code: WorkShiftStopCode,
  itemIds: readonly string[],
  counts: WorkParallelCounts,
): string {
  switch (code) {
    case 'empty':
      return `没有可开工波次（可开工 ${counts.assignable} / 叶子 ${counts.leaves}）`;
    case 'conflict':
      return `班次成员存在路径 / 未知足迹冲突：${itemIds.join(', ')}`;
    case 'occupied':
      return `版本内存在被租约或开放回合占用的事项：${itemIds.join(', ')}`;
    case 'review_pending':
      return `版本内存在待判断的 review 事项：${itemIds.join(', ')}`;
    case 'acceptance_pending':
      return `班次成员存在未通过的验收门禁：${itemIds.join(', ')}`;
    case 'blocked':
      return `版本内存在被阻塞事项：${itemIds.join(', ')}`;
  }
}

/**
 * 构建 work-shift/v1 班次建议。
 *
 * 纯函数、只读：
 * - 先用 work-parallel/v1 的完整视角解析版本、分层与冲突，再按 limit 裁剪各分节；
 * - 未指定波次时选第一个可开工波次；指定波次不存在直接 INVALID_ARGUMENT；
 * - 没有任何可开工波次时 status='empty'、shiftId=null，并给 empty 停止条件；
 * - 不写库、不产生事件、不改 revision。
 */
export function buildShiftPlan(
  state: ProjectState,
  versionRef: string,
  options: BuildWorkShiftOptions,
): WorkShiftProjection {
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
  const limit = normalizeLimit(options.limit);
  const requestedWave = normalizeWave(options.wave);

  // 先用上限构建完整并行视图：counts / total 始终是全量，班次分节再按 limit 裁剪。
  const full = buildWorkParallel(state, versionRef, {
    generatedAt: options.generatedAt,
    ...(options.now === undefined ? {} : { now: options.now }),
    limit: WORK_SHIFT_LIMIT_MAX,
  });

  const selected =
    requestedWave === undefined
      ? (full.waves[0] ?? null)
      : (full.waves.find((wave) => wave.wave === requestedWave) ?? null);
  if (requestedWave !== undefined && selected === null) {
    const waves = full.waves.map((wave) => wave.wave);
    throw new DomainError(
      'INVALID_ARGUMENT',
      `波次不存在：第 ${requestedWave} 波（可用波次：${waves.length === 0 ? '无' : waves.join(', ')}）`,
      { wave: requestedWave, waves },
    );
  }

  const calculator = new ProjectCalculator(state);
  const shiftItems: WorkShiftItem[] = (selected?.items ?? []).map((item) => {
    if (item.wave === null) {
      throw new DomainError(
        'INVARIANT_VIOLATION',
        `波次成员缺少波次编号：${item.itemId}`,
        { itemId: item.itemId },
      );
    }
    const wave = item.wave;
    const lease = activeWorkLease(state, item.itemId, full.now);
    const leaseView: WorkParallelLease | null =
      lease === null
        ? null
        : {
            leaseId: lease.leaseId,
            holder: lease.actorId,
            holderType: lease.actorType,
            session: lease.session,
            expiresAt: lease.expiresAt,
          };
    const round = openRoundOf(state, item.itemId);
    const roundView: WorkParallelRound | null =
      round === null
        ? null
        : { roundId: round.roundId, intent: round.intent, openedAt: round.openedAt };
    const contract = latestWorkContract(state, item.itemId);
    const contractStatus = contract === null ? 'none' : 'open';
    const gate = gateSummary(state, item.itemId, calculator);
    return {
      itemId: item.itemId,
      itemName: item.itemName,
      status: item.status,
      wave,
      pathsDeclared: item.pathsDeclared,
      paths: [...item.paths],
      conflicts: [...item.conflicts],
      dependsOn: [...item.dependsOn],
      gate,
      openRound: roundView,
      lease: leaseView,
      contract: contractStatus,
      contractId: contract?.contractId ?? null,
      decision: decisionOf(item, gate, leaseView, roundView),
      reasons: reasonsOf(item, gate, leaseView, roundView, contractStatus),
      stops: stopsOf(item, gate, leaseView, roundView),
    };
  });

  const reasonEntries = aggregate(
    WORK_SHIFT_REASON_CODES,
    shiftItems.map((item) => ({ itemId: item.itemId, codes: item.reasons })),
    (code) => REASON_MESSAGES[code],
  );
  const decisionEntries = aggregate(
    WORK_SHIFT_DECISION_CODES,
    shiftItems.map((item) => ({ itemId: item.itemId, codes: [item.decision] })),
    (code) => DECISION_MESSAGES[code],
  );

  const stopBuckets = new Map<WorkShiftStopCode, Set<string>>();
  const addStop = (code: WorkShiftStopCode, itemIds: readonly string[]): void => {
    const bucket = stopBuckets.get(code) ?? new Set<string>();
    for (const itemId of itemIds) bucket.add(itemId);
    stopBuckets.set(code, bucket);
  };
  if (selected === null) addStop('empty', []);
  for (const item of shiftItems) {
    for (const code of item.stops) addStop(code, [item.itemId]);
  }
  if (full.counts.occupied > 0) {
    addStop('occupied', full.occupied.entries.map((entry) => entry.itemId));
  }
  if (full.counts.review > 0) {
    addStop('review_pending', full.review.entries.map((entry) => entry.itemId));
  }
  if (full.counts.blocked > 0) {
    addStop('blocked', full.blocked.entries.map((entry) => entry.itemId));
  }
  const stopEntries: WorkShiftStop[] = WORK_SHIFT_STOP_CODES.flatMap((code) => {
    const bucket = stopBuckets.get(code);
    if (bucket === undefined) return [];
    const itemIds = [...bucket].sort(compareText);
    return [{ code, message: stopMessage(code, itemIds, full.counts), itemIds }];
  });

  const counts: WorkShiftCounts = {
    ...full.counts,
    members: selected?.total ?? 0,
    memberConflicted: shiftItems.filter((item) => item.conflicts.length > 0).length,
    leased: shiftItems.filter((item) => item.lease !== null).length,
    roundOpen: shiftItems.filter((item) => item.openRound !== null).length,
    contracted: shiftItems.filter((item) => item.contract === 'open').length,
    accepted: shiftItems.filter((item) => item.gate.accepted).length,
    decisions: shiftItems.filter((item) => item.decision !== 'none').length,
    stops: stopEntries.length,
  };

  return {
    ...full,
    schemaVersion: WORK_SHIFT_SCHEMA_VERSION,
    boundary: {
      advisory: true,
      lock: false,
      gate: false,
      statement: WORK_SHIFT_BOUNDARY_STATEMENT,
    },
    counts,
    shiftId:
      selected === null
        ? null
        : `shift:${full.version.id}:w${selected.wave}:r${full.revision}`,
    wave: selected?.wave ?? null,
    status: selected === null ? 'empty' : 'ready',
    shift: sectionOf(shiftItems, limit, selected?.total ?? 0),
    reasons: sectionOf(reasonEntries, limit),
    decisions: sectionOf(decisionEntries, limit),
    stops: sectionOf(stopEntries, limit),
    waves: full.waves.map((wave) => relimitWave(wave, limit)),
    review: relimitSection(full.review, limit),
    occupied: relimitSection(full.occupied, limit),
    blocked: relimitSection(full.blocked, limit),
    excluded: relimitSection(full.excluded, limit),
    conflicts: relimitSection(full.conflicts, limit),
    warnings: relimitSection(full.warnings, limit),
    limit,
  };
}
