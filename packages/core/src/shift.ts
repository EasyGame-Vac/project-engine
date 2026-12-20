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
import type { Command } from './commands.js';
import { latestWorkContract, type WorkReconcileDeviation } from './contract.js';
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import { openActionableFindingsFor, type FindingRecord } from './findings.js';
import { descendantItemIds } from './graph.js';
import {
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  INQUIRY_ENTRY_LIMIT,
  INQUIRY_SCOPES,
  buildInquiries,
} from './inquiry.js';
import {
  assertDraftFields,
  draftIdArray,
  optionalDraftText,
  parseDraftObject,
  requiredDraftText,
} from './memory-review.js';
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
import { type PlanCheckFinding, planMetaOfEvent } from './plan.js';
import { buildRecordProposalCommand, projectProposals } from './proposal.js';
import { resolveRealityItem, resolveRealityVersion } from './reality.js';
import {
  ROUND_OPENED_EVENT_TYPE,
  openRoundOf,
  projectRounds,
  type RoundRecord,
} from './round.js';
import type { CommandContext } from './runtime.js';
import type {
  ActorType,
  InquiryOptionInput,
  InquiryScope,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
  ProposalRecord,
  ProposalStatus,
  VersionRecord,
} from './types.js';
import { buildWorkEpisode, type WorkOpenQuestion } from './work.js';
import {
  WORK_CLAIMED_EVENT_TYPE,
  activeWorkLease,
  workClaimRecordOfEvent,
} from './work-lease.js';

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

// ---------------------------------------------------------------------------
// AI 写班次意图：shift-context/v1、shift-draft/v1 与命令编译
// ---------------------------------------------------------------------------

/** 班次上下文的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const SHIFT_CONTEXT_SCHEMA_VERSION = 'shift-context/v1' as const;

/** 班次草案的协议版本；上下文合同与解析共用同一个常量。 */
export const SHIFT_DRAFT_SCHEMA_VERSION = 'shift-draft/v1' as const;

/**
 * 一份草案最多多少个操作：与提案命令上限（PROPOSAL_COMMAND_LIMIT = 49）一致。
 * 这里不 import proposal 的常量，避免 commands.ts 的依赖环。
 */
export const SHIFT_DRAFT_OPERATION_LIMIT = 49;

/** 草案只允许这四类操作；顺序即编译分组顺序，问询永远最后。 */
export const SHIFT_DRAFT_OPERATIONS = [
  'claim_work',
  'open_round',
  'record_work_contract',
  'record_inquiry',
] as const;

export type ShiftDraftOperationType = (typeof SHIFT_DRAFT_OPERATIONS)[number];

/** 草案明确不包含的决定：只允许认领，不允许交还租约或裁决提案。 */
export const SHIFT_DRAFT_FORBIDDEN = [
  'completion',
  'cancellation',
  'deletion',
  'status_transition',
  'lease_release',
  'proposal_resolution',
] as const;

export type ShiftDraftForbidden = (typeof SHIFT_DRAFT_FORBIDDEN)[number];

/** 事实索引的固定种类顺序；新增种类只能追加到末尾。 */
export const SHIFT_FACT_KINDS = [
  'version',
  'wave',
  'item',
  'criterion',
  'conflict',
  'path',
  'lease',
  'round',
  'inquiry',
] as const;

export type ShiftFactKind = (typeof SHIFT_FACT_KINDS)[number];

/** 每种事实默认最多保留多少条；上下文的 factLimit 可以收紧。 */
export const SHIFT_FACT_KIND_LIMIT = 100;

/** 单个操作最多引用多少条上下文事实。 */
export const SHIFT_DRAFT_REFS_LIMIT = 20;

/** 单条事实 ref 的长度上限。 */
export const SHIFT_DRAFT_REF_MAX_LENGTH = 200;

/** 草案里事项引用的长度上限。 */
export const SHIFT_DRAFT_ITEM_REF_MAX_LENGTH = 200;

/** 一条契约最多引用多少条验收条件。 */
export const SHIFT_DRAFT_CRITERIA_LIMIT = 20;

/** 一份契约最多多少条停止条件 / 假设。 */
export const SHIFT_DRAFT_STOP_CONDITION_LIMIT = 5;
export const SHIFT_DRAFT_ASSUMPTION_LIMIT = 5;

/** 契约文本单条长度上限（停止条件 / 假设）。 */
export const SHIFT_DRAFT_TEXT_MAX_LENGTH = 200;

/** 契约意图长度上限。 */
export const SHIFT_DRAFT_CONTRACT_INTENT_MAX_LENGTH = 500;

/** 认领原因长度上限。 */
export const SHIFT_DRAFT_CLAIM_REASON_MAX_LENGTH = 500;

/** 回合意图 / 原因长度上限。 */
export const SHIFT_DRAFT_ROUND_TEXT_MAX_LENGTH = 2000;

/** 契约原因长度上限。 */
export const SHIFT_DRAFT_CONTRACT_REASON_MAX_LENGTH = 2000;

/** 会话标签长度上限。 */
export const SHIFT_DRAFT_SESSION_MAX_LENGTH = 64;

/** 认领租约时长范围（分钟）；与 claim_work 一致。 */
export const SHIFT_DRAFT_TTL_MIN_MINUTES = 5;
export const SHIFT_DRAFT_TTL_MAX_MINUTES = 1440;

/** 一条稳定事实：ref 是草案 refs 唯一可引用的字符串。 */
export interface ShiftFact {
  ref: string;
  kind: ShiftFactKind;
  id: string;
  label: string;
  detail: string | null;
}

/** 单种事实的计数：total 是截断前全量，kept 是实际输出。 */
export interface ShiftFactKindCount {
  total: number;
  kept: number;
}

export interface ShiftFactCounts {
  total: number;
  kept: number;
  byKind: Record<ShiftFactKind, ShiftFactKindCount>;
}

/** 单种事实的显式截断：不静默丢。 */
export interface ShiftFactSectionTruncation {
  kind: ShiftFactKind;
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
  /** 上游投影本身到达固定上限：total 可能不是全量。 */
  sourceCapped?: boolean;
}

export interface ShiftFactTruncation {
  limit: number;
  truncated: boolean;
  /** 固定 SHIFT_FACT_KINDS 顺序。 */
  sections: ShiftFactSectionTruncation[];
}

/** 草案合同：给 Agent 的同一份约定，不随项目变化。 */
export interface ShiftDraftContract {
  schemaVersion: typeof SHIFT_DRAFT_SCHEMA_VERSION;
  operations: readonly ShiftDraftOperationType[];
  forbidden: readonly ShiftDraftForbidden[];
  limits: {
    operations: number;
    refs: number;
    ref: number;
    criteria: number;
    stopConditions: number;
    assumptions: number;
    text: number;
    intent: number;
    claimReason: number;
    roundText: number;
    contractReason: number;
    session: number;
    ttlMinutes: number;
    question: number;
    inquiryOptions: number;
  };
  envelope: string;
  reference: string;
  ordering: string;
  check: string;
  readBack: string;
}

/** 上下文边界：仍是建议不是锁；额外说明只读、事实只是索引、草案只成案。 */
export interface ShiftContextBoundary extends WorkShiftBoundary {
  readOnly: true;
  writes: readonly [];
  facts: string;
  draft: string;
}

/**
 * shift-context/v1：work-shift/v1 的全部字段 + 基线 revision、事实索引与草案合同。
 *
 * 只是只读输入：不自动生成草案、不调用 LLM、不写 state。
 */
export interface ShiftContext
  extends Omit<WorkShiftProjection, 'schemaVersion' | 'boundary'> {
  schemaVersion: typeof SHIFT_CONTEXT_SCHEMA_VERSION;
  /** 生成上下文时的项目 revision；草案 baseRevision 必须等于它。 */
  baseRevision: number;
  boundary: ShiftContextBoundary;
  /** 稳定事实索引：草案 refs 只能引用这里的 ref。 */
  facts: ShiftFact[];
  factCounts: ShiftFactCounts;
  factTruncation: ShiftFactTruncation;
  draft: ShiftDraftContract;
}

export interface BuildShiftContextOptions extends BuildWorkShiftOptions {
  /** 每种事实的保留上限；默认 SHIFT_FACT_KIND_LIMIT。 */
  factLimit?: number;
}

interface ShiftFactBuckets {
  byKind: Record<ShiftFactKind, ShiftFact[]>;
  /** 上游问询投影已到上限：inquiry 计数可能不是全量。 */
  inquirySourceCapped: boolean;
}

function emptyShiftFactBuckets(): ShiftFactBuckets {
  return {
    byKind: {
      version: [],
      wave: [],
      item: [],
      criterion: [],
      conflict: [],
      path: [],
      lease: [],
      round: [],
      inquiry: [],
    },
    inquirySourceCapped: false,
  };
}

/** 问询范围是否属于这个版本视野：project、版本本身或版本子树内的事项。 */
function inquiryInVersionScope(
  scope: InquiryScope,
  scopeId: string | null,
  versionId: string,
  subtree: ReadonlySet<string>,
): boolean {
  if (scope === 'project') return true;
  if (scopeId === null) return false;
  if (scopeId === versionId) return true;
  return scope === 'item' && subtree.has(scopeId);
}

/** 从班次投影收集事实候选：只搬运已存在的字段，不重算任何规则。 */
function shiftFactBuckets(
  state: ProjectState,
  projection: WorkShiftProjection,
): ShiftFactBuckets {
  const buckets = emptyShiftFactBuckets();
  const seen = new Set<string>();
  const push = (
    kind: ShiftFactKind,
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
    if (item.lease !== null) {
      push(
        'lease',
        item.lease.leaseId,
        `${item.itemId} 的租约`,
        `持有人 ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt} · 不是门禁`,
      );
    }
    if (item.openRound !== null) {
      push(
        'round',
        item.openRound.roundId,
        `${item.itemId} 的开放回合`,
        `${item.openRound.intent} · 开启于 ${item.openRound.openedAt}`,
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

  // 条件只列选中波次的事项：草案只能对选中波次的事项写契约。
  for (const item of projection.shift.entries) {
    const record = state.items[item.itemId];
    for (const criterion of record?.criteria ?? []) {
      push(
        'criterion',
        `${item.itemId}:${criterion.id}`,
        criterion.description,
        `事项 ${item.itemId} · ${criterion.status} · ${
          criterion.required ? '必要' : '可选'
        } · 证据 ${criterion.evidenceIds.length}`,
      );
    }
  }

  const subtree = new Set(descendantItemIds(state, projection.version.id));
  const inquiries = buildInquiries(state, {
    status: 'open',
    limit: INQUIRY_ENTRY_LIMIT,
  });
  buckets.inquirySourceCapped = inquiries.truncated;
  for (const inquiry of inquiries.entries) {
    if (inquiry.staleScope) continue;
    if (
      !inquiryInVersionScope(
        inquiry.scope,
        inquiry.scopeId,
        projection.version.id,
        subtree,
      )
    ) {
      continue;
    }
    push(
      'inquiry',
      inquiry.id,
      inquiry.question,
      `问询 · ${inquiry.scope}${
        inquiry.scopeId === null ? '' : ` ${inquiry.scopeId}`
      } · ${inquiry.blocking ? 'blocking' : '非 blocking'} · 仍开放`,
    );
  }

  return buckets;
}

function buildShiftFacts(
  state: ProjectState,
  projection: WorkShiftProjection,
  limit: number,
): { facts: ShiftFact[]; counts: ShiftFactCounts; truncation: ShiftFactTruncation } {
  const buckets = shiftFactBuckets(state, projection);
  const facts: ShiftFact[] = [];
  const byKind = {} as Record<ShiftFactKind, ShiftFactKindCount>;
  const sections: ShiftFactSectionTruncation[] = [];
  let total = 0;
  for (const kind of SHIFT_FACT_KINDS) {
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
      ...(kind === 'inquiry' && buckets.inquirySourceCapped ? { sourceCapped: true } : {}),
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

function shiftDraftContractOf(): ShiftDraftContract {
  return {
    schemaVersion: SHIFT_DRAFT_SCHEMA_VERSION,
    operations: [...SHIFT_DRAFT_OPERATIONS],
    forbidden: [...SHIFT_DRAFT_FORBIDDEN],
    limits: {
      operations: SHIFT_DRAFT_OPERATION_LIMIT,
      refs: SHIFT_DRAFT_REFS_LIMIT,
      ref: SHIFT_DRAFT_REF_MAX_LENGTH,
      criteria: SHIFT_DRAFT_CRITERIA_LIMIT,
      stopConditions: SHIFT_DRAFT_STOP_CONDITION_LIMIT,
      assumptions: SHIFT_DRAFT_ASSUMPTION_LIMIT,
      text: SHIFT_DRAFT_TEXT_MAX_LENGTH,
      intent: SHIFT_DRAFT_CONTRACT_INTENT_MAX_LENGTH,
      claimReason: SHIFT_DRAFT_CLAIM_REASON_MAX_LENGTH,
      roundText: SHIFT_DRAFT_ROUND_TEXT_MAX_LENGTH,
      contractReason: SHIFT_DRAFT_CONTRACT_REASON_MAX_LENGTH,
      session: SHIFT_DRAFT_SESSION_MAX_LENGTH,
      ttlMinutes: SHIFT_DRAFT_TTL_MAX_MINUTES,
      question: INQUIRY_QUESTION_MAX_LENGTH,
      inquiryOptions: INQUIRY_OPTION_LIMIT,
    },
    envelope:
      '信封：schemaVersion / version / baseRevision / wave / operations（1–49）；未知字段直接拒绝。',
    reference:
      '每个操作的 refs（可选）只能引用本上下文 facts[].ref（version / wave / item / criterion / conflict / path / lease / round / inquiry 固定顺序）；未知 ref 直接拒绝。',
    ordering:
      '编译顺序固定：claim_work → open_round → record_work_contract → record_inquiry；组内保持草案顺序。',
    check:
      'rdhub shift check --from <文件>：解析、校验并编译成既有命令后 simulatePlan，不落库；blocking 时退出码非 0。',
    readBack: 'rdhub shift context <版本> [--wave N]：预演后读回波次、租约、回合与契约事实。',
  };
}

function normalizeFactLimit(limit: number | undefined): number {
  if (limit === undefined) return SHIFT_FACT_KIND_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `factLimit 必须是正整数：${limit}`, { limit });
  }
  return limit;
}

/**
 * 构建 shift-context/v1。
 *
 * 纯函数、只读：在 work-shift/v1 之上追加基线 revision、稳定事实索引与
 * shift-draft/v1 合同；不自动生成草案，也不调用 LLM。
 * 投影使用最大分节上限，避免 AI 只看到前 10 个事项；事实按 factLimit 独立截断。
 */
export function buildShiftContext(
  state: ProjectState,
  versionRef: string,
  options: BuildShiftContextOptions,
): ShiftContext {
  const { factLimit, ...shiftOptions } = options;
  const projection = buildShiftPlan(state, versionRef, {
    ...shiftOptions,
    limit: WORK_SHIFT_LIMIT_MAX,
  });
  const built = buildShiftFacts(state, projection, normalizeFactLimit(factLimit));
  return {
    ...projection,
    schemaVersion: SHIFT_CONTEXT_SCHEMA_VERSION,
    baseRevision: state.project.revision,
    boundary: {
      ...projection.boundary,
      readOnly: true,
      writes: [],
      facts:
        '事实 ref 只用现有实体 id 与确定组合（kind:id），不生成随机 id；草案 refs 只能引用 facts[].ref。',
      draft:
        '草案只允许 claim_work / open_round / record_work_contract / record_inquiry；不自动生成草案，也不调用 LLM。',
    },
    facts: built.facts,
    factCounts: built.counts,
    factTruncation: built.truncation,
    draft: shiftDraftContractOf(),
  };
}

// ---------------------------------------------------------------------------
// shift-draft/v1：结构校验 + 引用校验 + 命令编译
// ---------------------------------------------------------------------------

/** 一条认领操作：字段与 claim_work 命令同名同义；refs 只是草案引用。 */
export interface ShiftClaimWorkOperation {
  type: 'claim_work';
  item: string;
  ttlMinutes?: number;
  session?: string;
  reason: string;
  refs?: string[];
}

/** 一条开回合操作：字段与 open_round 命令同名同义。 */
export interface ShiftOpenRoundOperation {
  type: 'open_round';
  item: string;
  intent: string;
  reason: string;
  refs?: string[];
}

/** 一条契约操作：字段与 record_work_contract 命令同名同义。 */
export interface ShiftWorkContractOperation {
  type: 'record_work_contract';
  item: string;
  criteriaIds: string[];
  intent: string;
  stopConditions: string[];
  assumptions?: string[];
  reason: string;
  refs?: string[];
}

/** 一条问询操作：字段与 record_inquiry 命令同名同义。 */
export interface ShiftInquiryOperation {
  type: 'record_inquiry';
  scope: InquiryScope;
  scopeId?: string;
  question: string;
  options: InquiryOptionInput[];
  recommendationIndex?: number;
  blocking: boolean;
  refs?: string[];
}

export type ShiftDraftOperation =
  | ShiftClaimWorkOperation
  | ShiftOpenRoundOperation
  | ShiftWorkContractOperation
  | ShiftInquiryOperation;

/** 草案信封 + 操作列表；baseRevision 必填且必须等于上下文。 */
export interface ShiftDraft {
  schemaVersion: typeof SHIFT_DRAFT_SCHEMA_VERSION;
  version: string;
  baseRevision: number;
  wave: number;
  operations: ShiftDraftOperation[];
}

const SHIFT_DRAFT_FIELDS = [
  'schemaVersion',
  'version',
  'baseRevision',
  'wave',
  'operations',
] as const;

const SHIFT_CLAIM_FIELDS = ['type', 'item', 'ttlMinutes', 'session', 'reason', 'refs'] as const;

const SHIFT_ROUND_FIELDS = ['type', 'item', 'intent', 'reason', 'refs'] as const;

const SHIFT_CONTRACT_FIELDS = [
  'type',
  'item',
  'criteriaIds',
  'intent',
  'stopConditions',
  'assumptions',
  'reason',
  'refs',
] as const;

const SHIFT_INQUIRY_FIELDS = [
  'type',
  'scope',
  'scopeId',
  'question',
  'options',
  'recommendationIndex',
  'blocking',
  'refs',
] as const;

function shiftInvalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

/** refs：去空白、拒绝空值与重复、固定条数与单条长度上限。 */
function shiftDraftRefs(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  const refs = draftIdArray(value, field, SHIFT_DRAFT_REFS_LIMIT, true);
  for (const ref of refs) {
    if (ref.length > SHIFT_DRAFT_REF_MAX_LENGTH) {
      throw shiftInvalid(
        `${field} 单条 ref 不能超过 ${SHIFT_DRAFT_REF_MAX_LENGTH} 字：${ref.length}`,
        { field, ref, length: ref.length, limit: SHIFT_DRAFT_REF_MAX_LENGTH },
      );
    }
  }
  return refs;
}

/** 文本数组：去空白、去重，显式上限。 */
function shiftTextList(
  value: unknown,
  field: string,
  limit: number,
  maxLength: number,
  allowEmpty: boolean,
): string[] {
  if (!Array.isArray(value)) {
    throw shiftInvalid(`${field} 必须是数组`, { field });
  }
  if (!allowEmpty && value.length === 0) {
    throw shiftInvalid(`${field} 不能为空：至少 1 条`, { field });
  }
  if (value.length > limit) {
    throw shiftInvalid(`${field} 不能超过 ${limit} 条：${value.length}`, {
      field,
      count: value.length,
      limit,
    });
  }
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const at = `${field}[${index}]`;
    if (typeof raw !== 'string') {
      throw shiftInvalid(`${at} 必须是字符串`, { field: at });
    }
    const text = raw.trim();
    if (text.length === 0) {
      throw shiftInvalid(`${at} 不能为空`, { field: at });
    }
    if (text.length > maxLength) {
      throw shiftInvalid(`${at} 不能超过 ${maxLength} 字：${text.length}`, {
        field: at,
        length: text.length,
        limit: maxLength,
      });
    }
    if (seen.has(text)) {
      throw new DomainError('DUPLICATE', `${field} 重复条目：${text}`, { field, index, text });
    }
    seen.add(text);
    return text;
  });
}

function parseShiftInquiryOptions(value: unknown, field: string): InquiryOptionInput[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw shiftInvalid(`${field} 必须是 1–${INQUIRY_OPTION_LIMIT} 条的数组`, { field });
  }
  if (value.length > INQUIRY_OPTION_LIMIT) {
    throw shiftInvalid(`${field} 不能超过 ${INQUIRY_OPTION_LIMIT} 条：${value.length}`, {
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

function parseShiftOperation(value: unknown, index: number): ShiftDraftOperation {
  const field = `operations[${index}]`;
  const record = parseDraftObject(value, field);
  const type = record['type'];
  if (
    typeof type !== 'string' ||
    !(SHIFT_DRAFT_OPERATIONS as readonly string[]).includes(type)
  ) {
    throw shiftInvalid(
      `${field}.type 非法：${String(type)}（只支持 ${SHIFT_DRAFT_OPERATIONS.join(
        ' / ',
      )}；完成、取消、删除、状态流转、交还租约、提案裁决都不在草案里）`,
      { field, type },
    );
  }

  if (type === 'claim_work') {
    assertDraftFields(record, SHIFT_CLAIM_FIELDS, field);
    const item = requiredDraftText(
      record,
      'item',
      `${field}.item`,
      SHIFT_DRAFT_ITEM_REF_MAX_LENGTH,
    );
    let ttlMinutes: number | undefined;
    if (record['ttlMinutes'] !== undefined) {
      const raw = record['ttlMinutes'];
      if (
        typeof raw !== 'number' ||
        !Number.isInteger(raw) ||
        raw < SHIFT_DRAFT_TTL_MIN_MINUTES ||
        raw > SHIFT_DRAFT_TTL_MAX_MINUTES
      ) {
        throw shiftInvalid(
          `${field}.ttlMinutes 必须是 ${SHIFT_DRAFT_TTL_MIN_MINUTES}–${SHIFT_DRAFT_TTL_MAX_MINUTES} 的整数`,
          { field: `${field}.ttlMinutes`, value: raw },
        );
      }
      ttlMinutes = raw;
    }
    const session = optionalDraftText(
      record,
      'session',
      `${field}.session`,
      SHIFT_DRAFT_SESSION_MAX_LENGTH,
    );
    const reason = requiredDraftText(
      record,
      'reason',
      `${field}.reason`,
      SHIFT_DRAFT_CLAIM_REASON_MAX_LENGTH,
    );
    const refs = shiftDraftRefs(record['refs'], `${field}.refs`);
    return {
      type,
      item,
      ...(ttlMinutes === undefined ? {} : { ttlMinutes }),
      ...(session === undefined ? {} : { session }),
      reason,
      ...(refs === undefined ? {} : { refs }),
    };
  }

  if (type === 'open_round') {
    assertDraftFields(record, SHIFT_ROUND_FIELDS, field);
    const item = requiredDraftText(
      record,
      'item',
      `${field}.item`,
      SHIFT_DRAFT_ITEM_REF_MAX_LENGTH,
    );
    const intent = requiredDraftText(
      record,
      'intent',
      `${field}.intent`,
      SHIFT_DRAFT_ROUND_TEXT_MAX_LENGTH,
    );
    const reason = requiredDraftText(
      record,
      'reason',
      `${field}.reason`,
      SHIFT_DRAFT_ROUND_TEXT_MAX_LENGTH,
    );
    const refs = shiftDraftRefs(record['refs'], `${field}.refs`);
    return { type, item, intent, reason, ...(refs === undefined ? {} : { refs }) };
  }

  if (type === 'record_work_contract') {
    assertDraftFields(record, SHIFT_CONTRACT_FIELDS, field);
    const item = requiredDraftText(
      record,
      'item',
      `${field}.item`,
      SHIFT_DRAFT_ITEM_REF_MAX_LENGTH,
    );
    const criteriaIds = draftIdArray(
      record['criteriaIds'],
      `${field}.criteriaIds`,
      SHIFT_DRAFT_CRITERIA_LIMIT,
      false,
    );
    const intent = requiredDraftText(
      record,
      'intent',
      `${field}.intent`,
      SHIFT_DRAFT_CONTRACT_INTENT_MAX_LENGTH,
    );
    const stopConditions = shiftTextList(
      record['stopConditions'],
      `${field}.stopConditions`,
      SHIFT_DRAFT_STOP_CONDITION_LIMIT,
      SHIFT_DRAFT_TEXT_MAX_LENGTH,
      false,
    );
    const assumptions =
      record['assumptions'] === undefined
        ? undefined
        : shiftTextList(
            record['assumptions'],
            `${field}.assumptions`,
            SHIFT_DRAFT_ASSUMPTION_LIMIT,
            SHIFT_DRAFT_TEXT_MAX_LENGTH,
            true,
          );
    const reason = requiredDraftText(
      record,
      'reason',
      `${field}.reason`,
      SHIFT_DRAFT_CONTRACT_REASON_MAX_LENGTH,
    );
    const refs = shiftDraftRefs(record['refs'], `${field}.refs`);
    return {
      type,
      item,
      criteriaIds,
      intent,
      stopConditions,
      ...(assumptions === undefined ? {} : { assumptions }),
      reason,
      ...(refs === undefined ? {} : { refs }),
    };
  }

  assertDraftFields(record, SHIFT_INQUIRY_FIELDS, field);
  const rawScope = record['scope'];
  if (typeof rawScope !== 'string' || !(INQUIRY_SCOPES as readonly string[]).includes(rawScope)) {
    throw shiftInvalid(
      `${field}.scope 非法：${String(rawScope)}（可选 ${INQUIRY_SCOPES.join(' / ')}）`,
      { field, scope: rawScope },
    );
  }
  const scope = rawScope as InquiryScope;
  const scopeId = optionalDraftText(record, 'scopeId', `${field}.scopeId`, 200);
  if (scope === 'project' && scopeId !== undefined) {
    throw shiftInvalid(`${field}.scopeId：project 范围不接受 scopeId`, {
      field: `${field}.scopeId`,
    });
  }
  if (scope !== 'project' && scopeId === undefined) {
    throw shiftInvalid(`${field}.scopeId：${scope} 范围必须指定 scopeId`, {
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
  const options = parseShiftInquiryOptions(record['options'], `${field}.options`);
  let recommendationIndex: number | undefined;
  if (record['recommendationIndex'] !== undefined) {
    const raw = record['recommendationIndex'];
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw >= options.length) {
      throw shiftInvalid(
        `${field}.recommendationIndex 必须是 0..${options.length - 1} 的整数`,
        { field: `${field}.recommendationIndex`, value: raw },
      );
    }
    recommendationIndex = raw;
  }
  const blocking = record['blocking'];
  if (typeof blocking !== 'boolean') {
    throw shiftInvalid(`${field}.blocking 必须是布尔值`, {
      field: `${field}.blocking`,
    });
  }
  const refs = shiftDraftRefs(record['refs'], `${field}.refs`);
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
 * 解析 shift-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限与操作白名单校验；baseRevision、波次归属、
 * 事项 / 条件引用与 refs 命中由 assertShiftDraftReferences 对照当前上下文校验。
 */
export function parseShiftDraft(value: unknown): ShiftDraft {
  const record = parseDraftObject(value, '草案');
  assertDraftFields(record, SHIFT_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== SHIFT_DRAFT_SCHEMA_VERSION) {
    throw shiftInvalid(
      `schemaVersion 必须是 ${SHIFT_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const version = requiredDraftText(
    record,
    'version',
    'version',
    SHIFT_DRAFT_ITEM_REF_MAX_LENGTH,
  );
  const rawBaseRevision = record['baseRevision'];
  if (
    typeof rawBaseRevision !== 'number' ||
    !Number.isInteger(rawBaseRevision) ||
    rawBaseRevision < 0
  ) {
    throw shiftInvalid('baseRevision 必须是非负整数', {
      field: 'baseRevision',
      value: rawBaseRevision,
    });
  }
  const rawWave = record['wave'];
  if (typeof rawWave !== 'number' || !Number.isInteger(rawWave) || rawWave < 1) {
    throw shiftInvalid('wave 必须是正整数', { field: 'wave', value: rawWave });
  }

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw shiftInvalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw shiftInvalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > SHIFT_DRAFT_OPERATION_LIMIT) {
    throw shiftInvalid(
      `operations 不能超过 ${SHIFT_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      {
        field: 'operations',
        count: rawOperations.length,
        limit: SHIFT_DRAFT_OPERATION_LIMIT,
      },
    );
  }

  return {
    schemaVersion: SHIFT_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision: rawBaseRevision,
    wave: rawWave,
    operations: rawOperations.map(parseShiftOperation),
  };
}

function assertShiftInquiryScope(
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
 * 校验草案对当前上下文的事实引用。
 *
 * - baseRevision 必须等于当前 revision，否则 VERSION_CONFLICT；
 * - 版本必须存在，wave 必须是选中波次；
 * - 事项必须属于选中波次，同一操作类型不得重复同一事项；
 * - 契约条件必须属于该事项；
 * - 问询范围实体必须存在（item 范围限定版本子树）；
 * - 每个操作的 refs 必须命中 shift-context/v1 的 facts[].ref。
 *
 * 只做结构与引用校验，不判断状态机、租约、回合或契约语义；那些全部交给
 * 命令层的 simulatePlan。纯函数：不修改 state。
 */
export function assertShiftDraftReferences(
  state: ProjectState,
  draft: ShiftDraft,
): ShiftContext {
  if (draft.baseRevision !== state.project.revision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${state.project.revision}，请重新读取 shift context`,
      { baseRevision: draft.baseRevision, currentRevision: state.project.revision },
    );
  }

  const context = buildShiftContext(state, draft.version, {
    generatedAt: state.project.updatedAt,
    now: state.project.updatedAt,
    wave: draft.wave,
  });
  if (context.wave !== draft.wave) {
    throw shiftInvalid(
      `草案波次与上下文不一致：草案 ${draft.wave} / 上下文 ${String(context.wave)}`,
      { draftWave: draft.wave, contextWave: context.wave },
    );
  }

  assertShiftDraftStructure(state, draft, context);
  assertShiftDraftRefs(context, draft);
  return context;
}

/** 事项归属、重复操作与条件归属：对照上下文，不判断状态机。 */
function assertShiftDraftStructure(
  state: ProjectState,
  draft: ShiftDraft,
  context: ShiftContext,
): void {
  const members = new Set(context.shift.entries.map((entry) => entry.itemId));
  const subtree = new Set(descendantItemIds(state, context.version.id));
  const seen = new Set<string>();

  draft.operations.forEach((operation, index) => {
    if (operation.type === 'record_inquiry') {
      assertShiftInquiryScope(state, operation.scope, operation.scopeId, index, subtree);
      return;
    }
    const item = resolveRealityItem(state, operation.item);
    if (!members.has(item.id)) {
      const otherWave =
        context.waves.find((wave) =>
          wave.items.some((entry) => entry.itemId === item.id),
        )?.wave ?? null;
      throw new DomainError(
        'INVALID_ARGUMENT',
        context.shift.truncated
          ? `事项不在选中波次（第 ${draft.wave} 波成员超过上限 ${WORK_SHIFT_LIMIT_MAX}，无法确认）：${item.name}（${item.id}）`
          : `事项不在选中波次：${item.name}（${item.id}）${
              otherWave === null ? '' : ` 属于第 ${otherWave} 波`
            }，草案选中第 ${draft.wave} 波`,
        {
          itemId: item.id,
          wave: draft.wave,
          itemWave: otherWave,
          operationIndex: index,
        },
      );
    }
    const key = `${operation.type}:${item.id}`;
    if (seen.has(key)) {
      throw new DomainError(
        'DUPLICATE',
        `草案重复操作：${operation.type} 已针对事项 ${item.name}（${item.id}）出现过`,
        { itemId: item.id, operationType: operation.type, operationIndex: index },
      );
    }
    seen.add(key);
    if (operation.type === 'record_work_contract') {
      const record = state.items[item.id]!;
      const owned = new Set(record.criteria.map((criterion) => criterion.id));
      for (const criterionId of operation.criteriaIds) {
        if (!owned.has(criterionId)) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `验收条件不属于该事项：${criterionId}（${item.name} / ${item.id}）`,
            { itemId: item.id, criterionId, operationIndex: index },
          );
        }
      }
    }
  });
}

/** refs 必须命中事实索引；不修改 state。 */
function assertShiftDraftRefs(context: ShiftContext, draft: ShiftDraft): void {
  const factRefs = new Set(context.facts.map((fact) => fact.ref));
  draft.operations.forEach((operation, index) => {
    for (const ref of operation.refs ?? []) {
      if (factRefs.has(ref)) continue;
      throw new DomainError(
        'INVALID_ARGUMENT',
        `refs 未命中班次事实索引：${ref}（可能是上下文截断；提高 factLimit 后重试）`,
        { operationIndex: index, ref },
      );
    }
  });
}

/**
 * 草案 → 命令。
 *
 * 只编译白名单里的四类既有命令，顺序固定：
 * claim_work → open_round → record_work_contract → record_inquiry；
 * 组内保持草案顺序。refs 只是草案引用，不进入命令。
 * 不执行命令，领域语义仍由命令层校验。
 */
export function shiftDraftCommands(state: ProjectState, draft: ShiftDraft): Command[] {
  const groups = new Map<ShiftDraftOperationType, Command[]>(
    SHIFT_DRAFT_OPERATIONS.map((type) => [type, []]),
  );

  for (const operation of draft.operations) {
    const group = groups.get(operation.type)!;
    if (operation.type === 'claim_work') {
      const item = resolveRealityItem(state, operation.item);
      group.push({
        type: 'claim_work',
        nodeId: item.id,
        ...(operation.ttlMinutes === undefined
          ? {}
          : { ttlMinutes: operation.ttlMinutes }),
        ...(operation.session === undefined ? {} : { session: operation.session }),
        reason: operation.reason,
      });
      continue;
    }
    if (operation.type === 'open_round') {
      const item = resolveRealityItem(state, operation.item);
      group.push({
        type: 'open_round',
        itemId: item.id,
        intent: operation.intent,
        reason: operation.reason,
      });
      continue;
    }
    if (operation.type === 'record_work_contract') {
      const item = resolveRealityItem(state, operation.item);
      group.push({
        type: 'record_work_contract',
        itemId: item.id,
        criteriaIds: [...operation.criteriaIds],
        intent: operation.intent,
        stopConditions: [...operation.stopConditions],
        ...(operation.assumptions === undefined
          ? {}
          : { assumptions: [...operation.assumptions] }),
        reason: operation.reason,
      });
      continue;
    }
    group.push({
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
    });
  }

  return SHIFT_DRAFT_OPERATIONS.flatMap((type) => groups.get(type)!);
}

// ---------------------------------------------------------------------------
// shift start：草案 → 一条 record_proposal（只成案，不批准、不应用）
// ---------------------------------------------------------------------------

/** 提案级 finding；code 固定小写，便于 CLI / Agent 稳定判断。 */
export interface ShiftProposalFinding {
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
export const SHIFT_PROPOSAL_FINDING_CODES = ['stale_base', 'unknown_ref'] as const;

function shiftProposalFinding(
  code: string,
  severity: ShiftProposalFinding['severity'],
  message: string,
  extra: Partial<
    Pick<ShiftProposalFinding, 'operationIndex' | 'ref' | 'commandIndex' | 'entityId'>
  > = {},
): ShiftProposalFinding {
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

function sortShiftProposalFindings(
  findings: readonly ShiftProposalFinding[],
): ShiftProposalFinding[] {
  const rank = new Map<string, number>(
    SHIFT_PROPOSAL_FINDING_CODES.map((code, index) => [code, index]),
  );
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((left, right) => {
      const leftRank =
        rank.get(left.finding.code) ?? SHIFT_PROPOSAL_FINDING_CODES.length;
      const rightRank =
        rank.get(right.finding.code) ?? SHIFT_PROPOSAL_FINDING_CODES.length;
      return leftRank - rightRank || left.index - right.index;
    })
    .map((entry) => entry.finding);
}

function planFindingToShift(finding: PlanCheckFinding): ShiftProposalFinding {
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

export interface BuildShiftStartProposalInput {
  /** 草案 JSON；结构见 ShiftDraft。 */
  draft: unknown;
}

export interface ShiftProposalSummary {
  /** 提案 id = 班次 id。 */
  proposalId: string;
  /** 变更集 id = 班次 id。 */
  planId: string;
  baselineRevision: number;
  versionId: string;
  wave: number;
  /** 草案编译出的命令条数。 */
  operationCount: number;
  blocking: number;
  warning: number;
  findings: ShiftProposalFinding[];
}

export type BuildShiftStartProposalResult =
  | (ShiftProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与编译结果一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (ShiftProposalSummary & { ok: false });

/**
 * 把 shift-draft/v1 落成一条 record_proposal：提案 id 与变更集 id 都是班次 id。
 *
 * 分工：
 * - 结构 / 长度 / 操作白名单由 parseShiftDraft 校验；
 * - 上下文基于当前 state 重建：版本、波次、事项归属与 refs 必须仍然成立；
 * - baseRevision 必须等于当前 revision，否则 stale_base（blocking）；
 * - 领域语义（状态机、租约、回合、契约…）由 buildRecordProposalCommand 里的
 *   checkPlan + simulatePlan 逐条复用命令层校验；
 * - 只记录提案，不批准、不应用、不执行内嵌命令。
 *
 * 纯函数：不修改 state、不写事件；blocking 时只返回 findings，不构造半成品提案。
 */
export function buildShiftStartProposal(
  state: ProjectState,
  input: BuildShiftStartProposalInput,
  context: CommandContext,
): BuildShiftStartProposalResult {
  const draft = parseShiftDraft(input.draft);
  const shiftContext = buildShiftContext(state, draft.version, {
    generatedAt: state.project.updatedAt,
    now: state.project.updatedAt,
    wave: draft.wave,
  });
  const shiftId = shiftContext.shiftId;
  if (shiftId === null) {
    throw shiftInvalid(
      `班次为空：版本 ${shiftContext.version.name}（${shiftContext.version.id}）没有可开工波次，不能成案`,
      { versionId: shiftContext.version.id, wave: draft.wave },
    );
  }
  const baselineRevision = state.project.revision;

  const findings: ShiftProposalFinding[] = [];
  if (draft.baseRevision !== baselineRevision) {
    findings.push(
      shiftProposalFinding(
        'stale_base',
        'blocking',
        `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${baselineRevision}，请重新读取 shift context`,
        { entityId: shiftContext.version.id },
      ),
    );
  }
  const factRefs = new Set(shiftContext.facts.map((fact) => fact.ref));
  draft.operations.forEach((operation, operationIndex) => {
    for (const ref of operation.refs ?? []) {
      if (factRefs.has(ref)) continue;
      findings.push(
        shiftProposalFinding(
          'unknown_ref',
          'blocking',
          `operations[${operationIndex}].refs 未命中班次事实索引：${ref}（可能是上下文截断；提高 factLimit 后重试）`,
          { operationIndex, ref },
        ),
      );
    }
  });

  const ordered = sortShiftProposalFindings(findings);
  const blocking = ordered.filter((finding) => finding.severity === 'blocking').length;
  const warning = ordered.length - blocking;
  if (blocking > 0) {
    return {
      ok: false,
      proposalId: shiftId,
      planId: shiftId,
      baselineRevision,
      versionId: shiftContext.version.id,
      wave: draft.wave,
      // 每个操作恰好编译成一条命令；blocking 时不构造半成品提案。
      operationCount: draft.operations.length,
      blocking,
      warning,
      findings: ordered,
    };
  }

  // 归属与结构校验：与 `shift check` 同一套规则；非法引用直接 Fail Fast。
  assertShiftDraftStructure(state, draft, shiftContext);
  const commands = shiftDraftCommands(state, draft);

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId: shiftId,
      planId: shiftId,
      reason: `班次提案：${shiftId} · ${draft.operations.length} 个操作`,
      commands,
      expectedRevision: baselineRevision,
    },
    context,
  );

  const merged = sortShiftProposalFindings([
    ...ordered,
    ...built.findings.map(planFindingToShift),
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
      versionId: shiftContext.version.id,
      wave: draft.wave,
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
    versionId: shiftContext.version.id,
    wave: draft.wave,
    operationCount: commands.length,
    blocking: mergedBlocking,
    warning: mergedWarning,
    findings: merged,
    command: built.command,
    commands,
    diff: built.diff,
  };
}

// ---------------------------------------------------------------------------
// 班次回执 shift-report/v1：回答「这一班留下了什么」
// ---------------------------------------------------------------------------

/** 班次回执的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const SHIFT_REPORT_SCHEMA_VERSION = 'shift-report/v1' as const;

/** 每节默认条目上限；与班次建议共用同一套上限。 */
export const SHIFT_REPORT_LIMIT = WORK_SHIFT_LIMIT;

/** 每节条目上限的最大值。 */
export const SHIFT_REPORT_LIMIT_MAX = WORK_SHIFT_LIMIT_MAX;

/** 固定的边界声明：报告只是投影，永远不是裁决。 */
export const SHIFT_REPORT_BOUNDARY_STATEMENT =
  '报告是投影，不是裁决；关闭回合不是完成事项。' as const;

/**
 * 固定的 closeout code 顺序。
 *
 * 只提示既有可逆命令：收口 / 提交并收口 / 继续 / 人判断 / 阻塞；
 * 永不建议完成、取消或删除。
 */
export const SHIFT_REPORT_CLOSEOUT_CODES = [
  'close_round',
  'finish_round',
  'continue',
  'human_decision',
  'blocked',
] as const;

export type ShiftReportCloseoutCode = (typeof SHIFT_REPORT_CLOSEOUT_CODES)[number];

/** 回执状态：没有班次 / 只有提案未应用 / 已应用。 */
export type ShiftReportStatus = 'empty' | 'not_started' | 'applied';

/** 回执边界：仍是建议不是锁；额外声明只读、无写入。 */
export interface ShiftReportBoundary extends Omit<WorkParallelBoundary, 'statement'> {
  statement: typeof SHIFT_REPORT_BOUNDARY_STATEMENT;
  readOnly: true;
  writes: readonly [];
}

/** 定位到的班次提案摘要；字段全部来自 proposal 投影。 */
export interface ShiftReportProposal {
  proposalId: string;
  planId: string;
  status: ProposalStatus;
  baselineRevision: number;
  projectRevision: number;
  appliedRevision: number | null;
  reason: string;
  intent: string | null;
  commandCount: number;
}

/** 开放回合的窗口摘要；窗口计数来自 round/v1。 */
export interface ShiftReportRoundEntry {
  roundId: string;
  open: boolean;
  openedRevision: number;
  closedRevision: number | null;
  /** 窗口内固定事实总数。 */
  facts: number;
}

/** 单个班次成员的回合汇总。 */
export interface ShiftReportItemRounds {
  opened: number;
  closed: number;
  open: number;
  facts: number;
  entries: ShiftReportRoundEntry[];
}

/** 单个成员的契约偏差计数；条目本身原样来自 reconcile/v1。 */
export interface ShiftReportItemDeviations {
  total: number;
  blocking: number;
  unacknowledged: number;
  blockingUnacknowledged: number;
}

/** 单个成员的验收现状；直接复用 ProjectCalculator 的验收口径。 */
export interface ShiftReportItemAcceptance {
  accepted: boolean;
  criteria: number;
  required: number;
  met: number;
  unmetRequired: string[];
  reasons: string[];
}

/** 一条有效租约；是事实，不是成员依据。 */
export interface ShiftReportLeaseEntry {
  itemId: string;
  leaseId: string;
  holder: string;
  holderType: ActorType;
  session: string;
  expiresAt: string;
}

/** 单个成员：成员事实只来自班次 planId 下的 work.claimed / round.opened。 */
export interface ShiftReportItem {
  itemId: string;
  /** 事项不存在或已删除时为 null，不伪造名称。 */
  itemName: string | null;
  status: LifecycleStatus | null;
  sources: { claimed: number; roundsOpened: number };
  rounds: ShiftReportItemRounds;
  /** 未决问题数；事项不可读时为 null。 */
  pending: number | null;
  deviations: ShiftReportItemDeviations | null;
  acceptance: ShiftReportItemAcceptance | null;
  lease: ShiftReportLeaseEntry | null;
  findings: number;
  inquiries: number;
  proposalsAfter: number;
}

/** 一条未决问题；字段原样来自 work/v1。 */
export interface ShiftReportPendingEntry extends WorkOpenQuestion {
  itemId: string;
}

/** 一条未确认契约偏差；字段原样来自 reconcile/v1，只追加事项 id。 */
export interface ShiftReportDeviationEntry extends WorkReconcileDeviation {
  itemId: string;
}

/** 一条开放发现；字段原样来自 finding/v1。 */
export interface ShiftReportFindingEntry {
  itemId: string;
  findingId: string;
  criterionId: string;
  findingStatus: FindingRecord['findingStatus'];
  note: string;
}

/** 一条开放问询；字段原样来自 inquiry/v1。 */
export interface ShiftReportInquiryEntry {
  inquiryId: string;
  scope: InquiryScope;
  scopeId: string | null;
  question: string;
  blocking: boolean;
}

/** 班次之后记录的提案。 */
export interface ShiftReportProposalAfter {
  proposalId: string;
  planId: string;
  status: ProposalStatus;
  baselineRevision: number;
  projectRevision: number;
  appliedRevision: number | null;
}

/** 一条固定 closeout 提示。 */
export interface ShiftReportCloseout {
  code: ShiftReportCloseoutCode;
  message: string;
  itemIds: string[];
  /** 既有可逆命令模板；永不包含完成 / 取消 / 删除。 */
  commands: string[];
}

/** 全量计数；分节截断不影响这里。 */
export interface ShiftReportCounts {
  items: number;
  claimed: number;
  roundsOpened: number;
  roundsClosed: number;
  roundsOpen: number;
  pending: number;
  deviations: number;
  deviationsBlocking: number;
  deviationsUnacknowledged: number;
  accepted: number;
  findings: number;
  inquiries: number;
  inquiriesBlocking: number;
  leases: number;
  proposalsAfter: number;
  closeout: number;
}

/** shift-report/v1 固定输出。 */
export interface ShiftReport {
  schemaVersion: typeof SHIFT_REPORT_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  generatedAt: string;
  now: string;
  status: ShiftReportStatus;
  boundary: ShiftReportBoundary;
  version: { id: string; name: string } | null;
  wave: number | null;
  shiftId: string | null;
  proposal: ShiftReportProposal | null;
  appliedRevision: number | null;
  /** 状态说明：empty / not_started 明确说明，不伪造成员。 */
  note: string | null;
  counts: ShiftReportCounts;
  items: WorkParallelSection<ShiftReportItem>;
  pending: WorkParallelSection<ShiftReportPendingEntry>;
  deviations: WorkParallelSection<ShiftReportDeviationEntry>;
  findings: WorkParallelSection<ShiftReportFindingEntry>;
  inquiries: WorkParallelSection<ShiftReportInquiryEntry>;
  leases: WorkParallelSection<ShiftReportLeaseEntry>;
  after: WorkParallelSection<ShiftReportProposalAfter>;
  closeout: WorkParallelSection<ShiftReportCloseout>;
  limit: number;
}

export interface BuildShiftReportOptions {
  /** 版本 id 或唯一名称；给了 id 时可省略。 */
  version?: string;
  /** 波次；缺省取该版本最新已应用班次（没有已应用时取最新提案）。 */
  wave?: number;
  /** 精确班次 id（提案 id / planId）。 */
  id?: string;
  /** 每节条目上限；默认 SHIFT_REPORT_LIMIT，最大 SHIFT_REPORT_LIMIT_MAX。 */
  limit?: number;
  /** 投影生成时间；缺省 project.updatedAt。 */
  generatedAt?: string;
  /** 租约过期判断时间；缺省等于 generatedAt，保证同一 state 重复读取稳定。 */
  now?: string;
}

const SHIFT_REPORT_ID_PATTERN = /^shift:(.+):w(\d+):r(\d+)$/;

interface ParsedShiftReportId {
  versionId: string;
  wave: number;
  revision: number;
}

interface IndexedShiftReportProposal {
  proposal: ProposalRecord;
  parsed: ParsedShiftReportId;
}

interface LocatedShiftReport {
  status: ShiftReportStatus;
  version: VersionRecord;
  wave: number | null;
  proposal: ProposalRecord | null;
}

function normalizeReportTime(value: string, field: string): string {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 不是合法时间：${String(value)}`, {
      [field]: value,
    });
  }
  return new Date(time).toISOString();
}

function shiftReportBoundary(): ShiftReportBoundary {
  return {
    advisory: true,
    lock: false,
    gate: false,
    statement: SHIFT_REPORT_BOUNDARY_STATEMENT,
    readOnly: true,
    writes: [],
  };
}

function emptyReportSection<T>(): WorkParallelSection<T> {
  return { entries: [], total: 0, truncated: false };
}

function emptyShiftReportCounts(): ShiftReportCounts {
  return {
    items: 0,
    claimed: 0,
    roundsOpened: 0,
    roundsClosed: 0,
    roundsOpen: 0,
    pending: 0,
    deviations: 0,
    deviationsBlocking: 0,
    deviationsUnacknowledged: 0,
    accepted: 0,
    findings: 0,
    inquiries: 0,
    inquiriesBlocking: 0,
    leases: 0,
    proposalsAfter: 0,
    closeout: 0,
  };
}

function parseShiftReportId(id: string): ParsedShiftReportId {
  const match = SHIFT_REPORT_ID_PATTERN.exec(id.trim());
  if (match === null) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `不是班次 id：${id}（期望 shift:<版本>:w<波次>:r<revision>）`,
      { shiftId: id },
    );
  }
  const wave = Number(match[2]);
  const revision = Number(match[3]);
  if (!Number.isInteger(wave) || wave < 1) {
    throw new DomainError('INVALID_ARGUMENT', `班次 id 的波次必须是正整数：${id}`, {
      shiftId: id,
      wave: match[2],
    });
  }
  return { versionId: match[1]!, wave, revision };
}

/** 只索引 shift:<版本>:w<波次>:r<revision> 形态的提案；其它提案不参与班次定位。 */
function indexedShiftReportProposals(state: ProjectState): IndexedShiftReportProposal[] {
  return projectProposals(state).flatMap((proposal) => {
    const match = SHIFT_REPORT_ID_PATTERN.exec(proposal.proposalId);
    if (match === null) return [];
    const wave = Number(match[2]);
    const revision = Number(match[3]);
    if (!Number.isInteger(wave) || wave < 1) return [];
    return [{ proposal, parsed: { versionId: match[1]!, wave, revision } }];
  });
}

function latestShiftReportProposal(
  entries: readonly IndexedShiftReportProposal[],
): IndexedShiftReportProposal | null {
  return (
    [...entries].sort(
      (left, right) =>
        right.proposal.projectRevision - left.proposal.projectRevision ||
        compareText(left.proposal.proposalId, right.proposal.proposalId),
    )[0] ?? null
  );
}

/**
 * 定位班次：--id 精确优先；否则在「版本 + 波次」内取最新已应用提案，
 * 没有已应用时取最新提案（状态为 not_started）。没有提案时显式 empty。
 */
function locateShiftReport(
  state: ProjectState,
  options: { version?: string; wave?: number; id?: string },
): LocatedShiftReport {
  const indexed = indexedShiftReportProposals(state);

  if (options.id !== undefined) {
    const parsed = parseShiftReportId(options.id);
    const version = resolveRealityVersion(state, options.version ?? parsed.versionId);
    if (version.id !== parsed.versionId) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `班次 id 与版本不一致：${options.id} 属于 ${parsed.versionId}，但指定了 ${version.id}`,
        { shiftId: options.id, versionId: version.id, shiftVersionId: parsed.versionId },
      );
    }
    if (options.wave !== undefined && options.wave !== parsed.wave) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `班次 id 与波次不一致：${options.id} 是第 ${parsed.wave} 波，但指定了第 ${options.wave} 波`,
        { shiftId: options.id, wave: options.wave, shiftWave: parsed.wave },
      );
    }
    const match = indexed.find(
      (entry) =>
        entry.proposal.proposalId === options.id || entry.proposal.planId === options.id,
    );
    if (match === undefined) {
      throw new DomainError('NODE_NOT_FOUND', `班次提案不存在：${options.id}`, {
        shiftId: options.id,
      });
    }
    return {
      status: match.proposal.status === 'applied' ? 'applied' : 'not_started',
      version,
      wave: parsed.wave,
      proposal: match.proposal,
    };
  }

  if (options.version === undefined) {
    throw new DomainError('INVALID_ARGUMENT', '必须给出版本引用或班次 id', {});
  }
  const version = resolveRealityVersion(state, options.version);
  const candidates = indexed.filter(
    (entry) =>
      entry.parsed.versionId === version.id &&
      (options.wave === undefined || entry.parsed.wave === options.wave),
  );
  if (candidates.length === 0) {
    return { status: 'empty', version, wave: options.wave ?? null, proposal: null };
  }
  const applied = candidates.filter((entry) => entry.proposal.status === 'applied');
  const chosen = latestShiftReportProposal(applied.length > 0 ? applied : candidates)!;
  return {
    status: chosen.proposal.status === 'applied' ? 'applied' : 'not_started',
    version,
    wave: chosen.parsed.wave,
    proposal: chosen.proposal,
  };
}

function shiftReportProposalOf(proposal: ProposalRecord): ShiftReportProposal {
  return {
    proposalId: proposal.proposalId,
    planId: proposal.planId,
    status: proposal.status,
    baselineRevision: proposal.baselineRevision,
    projectRevision: proposal.projectRevision,
    appliedRevision: proposal.appliedRevision,
    reason: proposal.reason,
    intent: proposal.intent ?? null,
    commandCount: proposal.commands.length,
  };
}

function emptyShiftReport(input: {
  state: ProjectState;
  limit: number;
  generatedAt: string;
  now: string;
  status: ShiftReportStatus;
  version: VersionRecord | null;
  wave: number | null;
  proposal: ProposalRecord | null;
  note: string;
}): ShiftReport {
  return {
    schemaVersion: SHIFT_REPORT_SCHEMA_VERSION,
    projectId: input.state.project.id,
    revision: input.state.project.revision,
    generatedAt: input.generatedAt,
    now: input.now,
    status: input.status,
    boundary: shiftReportBoundary(),
    version:
      input.version === null
        ? null
        : { id: input.version.id, name: input.version.name },
    wave: input.wave,
    shiftId: input.proposal?.proposalId ?? null,
    proposal: input.proposal === null ? null : shiftReportProposalOf(input.proposal),
    appliedRevision: null,
    note: input.note,
    counts: emptyShiftReportCounts(),
    items: emptyReportSection(),
    pending: emptyReportSection(),
    deviations: emptyReportSection(),
    findings: emptyReportSection(),
    inquiries: emptyReportSection(),
    leases: emptyReportSection(),
    after: emptyReportSection(),
    closeout: emptyReportSection(),
    limit: input.limit,
  };
}

interface ShiftReportMemberFacts {
  itemId: string;
  claimed: number;
  roundIds: string[];
}

/**
 * 成员只来自该 planId 下的 work.claimed / round.opened：
 * 不读租约、不猜未开工事项；事件顺序即首次出现顺序。
 */
function shiftReportMembers(state: ProjectState, planId: string): ShiftReportMemberFacts[] {
  const members = new Map<string, ShiftReportMemberFacts>();
  const memberOf = (itemId: string): ShiftReportMemberFacts => {
    const existing = members.get(itemId);
    if (existing !== undefined) return existing;
    const created: ShiftReportMemberFacts = { itemId, claimed: 0, roundIds: [] };
    members.set(itemId, created);
    return created;
  };

  for (const event of state.events) {
    if (planMetaOfEvent(event)?.id !== planId) continue;
    if (event.type === WORK_CLAIMED_EVENT_TYPE) {
      const claim = workClaimRecordOfEvent(event);
      if (claim === null) continue;
      memberOf(claim.nodeId).claimed += 1;
      continue;
    }
    if (event.type === ROUND_OPENED_EVENT_TYPE) {
      const payload = event.payload ?? {};
      const itemId =
        typeof payload['itemId'] === 'string' && payload['itemId'].trim().length > 0
          ? payload['itemId']
          : event.nodeId;
      const roundId =
        typeof payload['roundId'] === 'string' && payload['roundId'].trim().length > 0
          ? payload['roundId']
          : null;
      if (itemId === null || roundId === null) continue;
      memberOf(itemId).roundIds.push(roundId);
    }
  }
  return [...members.values()];
}

/** 命令直接引用的事项 id；只读字段，不做语义推断。 */
function shiftReportCommandItemRefs(command: Command): string[] {
  const record = command as unknown as Record<string, unknown>;
  const refs: string[] = [];
  for (const key of ['nodeId', 'itemId', 'scopeId']) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) refs.push(value);
  }
  return refs;
}

const SHIFT_REPORT_CLOSEOUT_MESSAGES: Record<
  ShiftReportCloseoutCode,
  (itemIds: readonly string[]) => string
> = {
  close_round: (itemIds) => `先收口开放回合：${itemIds.join(', ')}`,
  finish_round: (itemIds) => `可提交并收口：${itemIds.join(', ')}`,
  continue: (itemIds) => `可开下一轮继续：${itemIds.join(', ')}`,
  human_decision: (itemIds) => `需要人判断：${itemIds.join(', ')}`,
  blocked: (itemIds) => `被阻塞：${itemIds.join(', ')}`,
};

/**
 * 构建 shift-report/v1 班次回执。
 *
 * 纯函数、只读：
 * - 按班次 id 或「版本 + 波次的最新已应用提案」定位；没有班次 = empty，
 *   只有提案未应用 = not_started，都不伪造成员；
 * - 成员只来自该 planId 下的 work.claimed / round.opened 事件，不从租约猜；
 * - 回合窗口、未决问题、契约偏差、发现、问询、租约与验收全部复用既有投影，
 *   这里只做过滤 / 计数 / 截断，不重新判定严重度；
 * - closeout 固定 code 顺序，只给既有可逆命令模板，永不建议完成 / 取消 / 删除；
 * - 不写 state、不产生事件、不关回合、不完成事项；同一 state 输出稳定。
 */
export function buildShiftReport(
  state: ProjectState,
  options: BuildShiftReportOptions = {},
): ShiftReport {
  const limit = normalizeLimit(options.limit);
  const generatedAt = normalizeReportTime(
    options.generatedAt ?? state.project.updatedAt,
    'generatedAt',
  );
  const now = normalizeReportTime(options.now ?? generatedAt, 'now');
  const wave = normalizeWave(options.wave);
  const located = locateShiftReport(state, {
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(wave === undefined ? {} : { wave }),
    ...(options.id === undefined ? {} : { id: options.id }),
  });

  if (located.status !== 'applied' || located.proposal === null) {
    const note =
      located.status === 'empty'
        ? `没有班次提案：${located.version.name}（${located.version.id}）${
            located.wave === null ? '' : `第 ${located.wave} 波`
          }尚无班次；先运行 rdhub shift 与 shift start。`
        : `班次提案尚未应用（${located.proposal!.status}）：${located.proposal!
            .proposalId}；报告不伪造成员。`;
    return emptyShiftReport({
      state,
      limit,
      generatedAt,
      now,
      status: located.status,
      version: located.version,
      wave: located.wave,
      proposal: located.proposal,
      note,
    });
  }

  const proposal = located.proposal;
  const appliedRevision = proposal.appliedRevision;
  if (appliedRevision === null) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `已应用提案缺少应用 revision：${proposal.proposalId}`,
      { proposalId: proposal.proposalId },
    );
  }
  if (located.wave === null) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `班次提案缺少波次：${proposal.proposalId}`,
      { proposalId: proposal.proposalId },
    );
  }
  const version = located.version;
  const shiftWave = located.wave;
  const shiftId = proposal.proposalId;
  const planId = proposal.planId;

  const members = shiftReportMembers(state, planId);
  const memberIds = new Set(members.map((member) => member.itemId));
  const versionScope = new Set<string>([version.id, ...descendantItemIds(state, version.id)]);
  const calculator = new ProjectCalculator(state);

  const inquiryBoard = buildInquiries(state, {
    generatedAt,
    status: 'open',
    limit: Math.max(INQUIRY_ENTRY_LIMIT, state.events.length + 1),
  });
  const inquiries: ShiftReportInquiryEntry[] = inquiryBoard.entries
    .filter((entry) => !entry.staleScope)
    .filter(
      (entry) =>
        entry.scope === 'project' ||
        (entry.scope === 'version' && entry.scopeId === version.id) ||
        (entry.scope === 'item' && entry.scopeId !== null && memberIds.has(entry.scopeId)),
    )
    .map((entry) => ({
      inquiryId: entry.id,
      scope: entry.scope,
      scopeId: entry.scopeId,
      question: entry.question,
      blocking: entry.blocking,
    }));

  const findings: ShiftReportFindingEntry[] = members
    .flatMap((member) =>
      openActionableFindingsFor(state, member.itemId).map((finding) => ({
        itemId: member.itemId,
        findingId: finding.findingId,
        criterionId: finding.criterionId,
        findingStatus: finding.findingStatus,
        note: finding.note,
      })),
    )
    .sort(
      (left, right) =>
        compareText(left.itemId, right.itemId) ||
        compareText(left.findingId, right.findingId),
    );

  const leases: ShiftReportLeaseEntry[] = members.flatMap((member) => {
    const lease = activeWorkLease(state, member.itemId, now);
    if (lease === null) return [];
    return [
      {
        itemId: member.itemId,
        leaseId: lease.leaseId,
        holder: lease.actorId,
        holderType: lease.actorType,
        session: lease.session,
        expiresAt: lease.expiresAt,
      },
    ];
  });

  const laterProposals = projectProposals(state).filter((entry) => {
    if (
      entry.proposalId === proposal.proposalId ||
      entry.planId === proposal.planId ||
      entry.projectRevision <= proposal.projectRevision
    ) {
      return false;
    }
    // 只保留触及本版本视野的提案：不回执无关版本，避免变成第二个任务台。
    return entry.commands.some((command) =>
      shiftReportCommandItemRefs(command).some((ref) => versionScope.has(ref)),
    );
  });
  const after: ShiftReportProposalAfter[] = laterProposals.map((entry) => ({
    proposalId: entry.proposalId,
    planId: entry.planId,
    status: entry.status,
    baselineRevision: entry.baselineRevision,
    projectRevision: entry.projectRevision,
    appliedRevision: entry.appliedRevision,
  }));
  const proposalsAfterByItem = new Map<string, number>();
  for (const entry of laterProposals) {
    const refs = new Set(entry.commands.flatMap(shiftReportCommandItemRefs));
    for (const itemId of refs) {
      if (!memberIds.has(itemId)) continue;
      proposalsAfterByItem.set(itemId, (proposalsAfterByItem.get(itemId) ?? 0) + 1);
    }
  }

  const roundsByItem = new Map<string, RoundRecord[]>();
  const roundsOf = (itemId: string): RoundRecord[] => {
    const cached = roundsByItem.get(itemId);
    if (cached !== undefined) return cached;
    const projected = projectRounds(state, itemId);
    roundsByItem.set(itemId, projected);
    return projected;
  };

  const items: ShiftReportItem[] = [];
  const pendingEntries: ShiftReportPendingEntry[] = [];
  const deviationEntries: ShiftReportDeviationEntry[] = [];
  const rawCloseouts: Array<{
    code: ShiftReportCloseoutCode;
    itemId: string;
    commands: string[];
  }> = [];
  let claimedItems = 0;
  let roundsOpened = 0;
  let roundsClosed = 0;
  let roundsOpen = 0;
  let pendingTotal = 0;
  let deviationsTotal = 0;
  let deviationsBlocking = 0;
  let deviationsUnacknowledged = 0;
  let acceptedItems = 0;

  for (const member of members) {
    const itemId = member.itemId;
    const item = state.items[itemId];
    const known = item !== undefined && item.deletedAt === null;
    const itemRounds = member.roundIds.map((roundId) => {
      const record = roundsOf(itemId).find((entry) => entry.roundId === roundId);
      if (record === undefined) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          `班次回合缺少 round/v1 记录：${roundId}（事项 ${itemId}）`,
          { itemId, roundId },
        );
      }
      return record;
    });
    const closed = itemRounds.filter((entry) => entry.close !== null).length;
    const open = itemRounds.length - closed;
    const facts = itemRounds.reduce((sum, entry) => sum + entry.window.total, 0);
    roundsOpened += itemRounds.length;
    roundsClosed += closed;
    roundsOpen += open;
    if (member.claimed > 0) claimedItems += 1;

    const itemInquiryEntries = inquiries.filter(
      (entry) => entry.scope === 'item' && entry.scopeId === itemId,
    );
    const itemFindingCount = findings.filter((entry) => entry.itemId === itemId).length;

    let pending: number | null = null;
    let deviations: ShiftReportItemDeviations | null = null;
    let acceptance: ShiftReportItemAcceptance | null = null;
    let unacknowledged: WorkReconcileDeviation[] = [];

    if (known) {
      const episode = buildWorkEpisode(state, itemId, {
        generatedAt,
        limit: SHIFT_REPORT_LIMIT_MAX,
      });
      pending = episode.openQuestions.length;
      pendingTotal += pending;
      pendingEntries.push(
        ...episode.openQuestions.map((question) => ({ itemId, ...question })),
      );

      const reconcile = episode.reconcile;
      const blocking = reconcile.deviations.filter(
        (entry) => entry.severity === 'blocking',
      ).length;
      const blockingUnacknowledged = reconcile.deviations.filter(
        (entry) => entry.severity === 'blocking' && !entry.acknowledged,
      ).length;
      unacknowledged = reconcile.deviations.filter((entry) => !entry.acknowledged);
      deviations = {
        total: reconcile.deviations.length,
        blocking,
        unacknowledged: unacknowledged.length,
        blockingUnacknowledged,
      };
      deviationsTotal += reconcile.deviations.length;
      deviationsBlocking += blocking;
      deviationsUnacknowledged += unacknowledged.length;
      deviationEntries.push(
        ...unacknowledged.map((deviation) => ({ itemId, ...deviation })),
      );

      const acceptanceResult = calculator.acceptance(itemId);
      acceptance = {
        accepted: acceptanceResult.accepted,
        criteria: item!.criteria.length,
        required: item!.criteria.filter((criterion) => criterion.required).length,
        met: item!.criteria.filter((criterion) => criterion.status === 'met').length,
        unmetRequired: [...acceptanceResult.unmetRequiredCriteria],
        reasons: [...acceptanceResult.reasons],
      };
      if (acceptanceResult.accepted) acceptedItems += 1;
    }

    items.push({
      itemId,
      itemName: known ? item!.name : null,
      status: known ? item!.status : null,
      sources: { claimed: member.claimed, roundsOpened: member.roundIds.length },
      rounds: {
        opened: itemRounds.length,
        closed,
        open,
        facts,
        entries: itemRounds.map((entry) => ({
          roundId: entry.roundId,
          open: entry.close === null,
          openedRevision: entry.openedRevision,
          closedRevision: entry.close?.closedRevision ?? null,
          facts: entry.window.total,
        })),
      },
      pending,
      deviations,
      acceptance,
      lease: leases.find((entry) => entry.itemId === itemId) ?? null,
      findings: itemFindingCount,
      inquiries: itemInquiryEntries.length,
      proposalsAfter: proposalsAfterByItem.get(itemId) ?? 0,
    });

    // closeout 只提示既有可逆命令：不完成、不取消、不删除。
    const terminal =
      item !== undefined && (item.status === 'completed' || item.status === 'cancelled');
    const currentOpen = known ? openRoundOf(state, itemId) : null;
    const blocked = known && calculator.blockedBy(itemId).length > 0;
    const openShiftRounds = itemRounds.filter((entry) => entry.close === null);
    const hasBlockingInquiry = itemInquiryEntries.some((entry) => entry.blocking);
    const review = known && item!.status === 'review';

    if (openShiftRounds.length > 0) {
      const canFinish =
        known &&
        !terminal &&
        acceptance?.accepted === true &&
        (deviations?.blockingUnacknowledged ?? 0) === 0 &&
        !hasBlockingInquiry;
      rawCloseouts.push(
        canFinish
          ? {
              code: 'finish_round',
              itemId,
              commands: [`rdhub round finish ${itemId} --from <提交文件> --summary <文本>`],
            }
          : {
              code: 'close_round',
              itemId,
              commands: [`rdhub round close ${itemId} --summary <文本> --reason <原因>`],
            },
      );
    }

    if (known && !terminal) {
      const hasDeviation = (deviations?.unacknowledged ?? 0) > 0;
      if (hasDeviation || review || hasBlockingInquiry) {
        const commands: string[] = [];
        for (const deviation of unacknowledged) {
          commands.push(
            `rdhub work ack ${itemId} --code ${deviation.code} --entity ${deviation.entityId} --reason <原因>`,
          );
        }
        for (const inquiry of itemInquiryEntries) {
          if (!inquiry.blocking) continue;
          commands.push(
            `rdhub inquiry answer ${inquiry.inquiryId} --option <n>|--text <回答> --reason <原因>`,
          );
        }
        if (review || commands.length === 0) commands.push(`rdhub work assign ${itemId}`);
        rawCloseouts.push({ code: 'human_decision', itemId, commands });
      }
      if (blocked) {
        rawCloseouts.push({
          code: 'blocked',
          itemId,
          commands: [`rdhub work assign ${itemId}`],
        });
      } else if (
        openShiftRounds.length === 0 &&
        currentOpen === null &&
        acceptance?.accepted !== true
      ) {
        rawCloseouts.push({
          code: 'continue',
          itemId,
          commands: [`rdhub round start ${itemId} --intent <文本> --reason <原因>`],
        });
      }
    }
  }

  const closeoutBuckets = new Map<
    ShiftReportCloseoutCode,
    { itemIds: Set<string>; commands: Set<string> }
  >();
  for (const entry of rawCloseouts) {
    const bucket = closeoutBuckets.get(entry.code) ?? {
      itemIds: new Set<string>(),
      commands: new Set<string>(),
    };
    bucket.itemIds.add(entry.itemId);
    for (const command of entry.commands) bucket.commands.add(command);
    closeoutBuckets.set(entry.code, bucket);
  }
  const closeout: ShiftReportCloseout[] = SHIFT_REPORT_CLOSEOUT_CODES.flatMap((code) => {
    const bucket = closeoutBuckets.get(code);
    if (bucket === undefined) return [];
    const itemIds = [...bucket.itemIds].sort(compareText);
    return [
      {
        code,
        message: SHIFT_REPORT_CLOSEOUT_MESSAGES[code](itemIds),
        itemIds,
        commands: [...bucket.commands].sort(compareText),
      },
    ];
  });

  const counts: ShiftReportCounts = {
    items: members.length,
    claimed: claimedItems,
    roundsOpened,
    roundsClosed,
    roundsOpen,
    pending: pendingTotal,
    deviations: deviationsTotal,
    deviationsBlocking,
    deviationsUnacknowledged,
    accepted: acceptedItems,
    findings: findings.length,
    inquiries: inquiries.length,
    inquiriesBlocking: inquiries.filter((entry) => entry.blocking).length,
    leases: leases.length,
    proposalsAfter: laterProposals.length,
    closeout: closeout.length,
  };

  return {
    schemaVersion: SHIFT_REPORT_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    generatedAt,
    now,
    status: 'applied',
    boundary: shiftReportBoundary(),
    version: { id: version.id, name: version.name },
    wave: shiftWave,
    shiftId,
    proposal: shiftReportProposalOf(proposal),
    appliedRevision,
    note: null,
    counts,
    items: sectionOf(items, limit),
    pending: sectionOf(pendingEntries, limit),
    deviations: sectionOf(deviationEntries, limit),
    findings: sectionOf(findings, limit),
    inquiries: sectionOf(inquiries, limit),
    leases: sectionOf(leases, limit),
    after: sectionOf(after, limit),
    closeout: sectionOf(closeout, limit),
    limit,
  };
}
