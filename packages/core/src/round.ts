/**
 * 回合协议 round/v1：显式工作会话的身份、边界与生命周期。
 *
 * 原则：
 * - 回合只来自 round.opened / round.closed 事件，不建实体表；
 * - 一轮由 roundId 配对：open 建立窗口，close 固定窗口，不重开；
 * - 同一事项同时最多一个开放回合（命令层拒绝重复 open）；
 * - 窗口内只统计固定事实事件（ROUND_FACT_EVENT_TYPES），按固定顺序输出，零也保留；
 * - 只读投影：不改事项状态、验收条件、证据或进度；
 * - 坏 payload 跳过，不伪造默认值；事件序列自相矛盾时 Fail Fast。
 *
 * 与 thread/v1 的边界：thread 的回合是从工作事件派生的审计轨迹；
 * 这里是显式声明的工作会话。两者不合并、不互相替代：只有事项完全没有
 * round/v1 回合时，投影才用 thread/v1 的历史回合回填 legacy 分节。
 */
import {
  assertSubmissionReferences,
  buildWorkAssignment,
  parseWorkSubmission,
  submissionCommands,
  type WorkSubmission,
} from './assignment.js';
import { buildCaptureContext, type CaptureContextHint } from './capture.js';
import type { Command } from './commands.js';
import {
  WORK_CONTRACT_ASSUMPTION_LIMIT,
  WORK_CONTRACT_CRITERIA_LIMIT,
  WORK_CONTRACT_INTENT_MAX_LENGTH,
  WORK_CONTRACT_STOP_LIMIT,
  WORK_CONTRACT_TEXT_MAX_LENGTH,
  buildWorkContract,
  type WorkContractStatus,
  type WorkReconcileDeviation,
} from './contract.js';
import type { BriefVersionQa } from './brief.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import type { InquiryEntry } from './inquiry.js';
import type { PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import { createSystemContext, type CommandContext } from './runtime.js';
import { buildThreadRounds, type ThreadRound } from './thread.js';
import type {
  DomainEvent,
  ItemRecord,
  ProjectState,
  ProposalDiffSummary,
  RoundClosedPayload,
  RoundOpenedPayload,
} from './types.js';
import { buildWorkEpisode, type WorkOpenQuestion, type WorkVerdictId } from './work.js';
import {
  projectWorkLeases,
  type WorkLeaseCounts,
  type WorkLeaseRecord,
} from './work-lease.js';

/** 回合投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const ROUND_SCHEMA_VERSION = 'round/v1' as const;

/** round.opened 事件类型；与 DomainEventType 保持一致。 */
export const ROUND_OPENED_EVENT_TYPE = 'round.opened' as const;

/** round.closed 事件类型；与 DomainEventType 保持一致。 */
export const ROUND_CLOSED_EVENT_TYPE = 'round.closed' as const;

/** 意图去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const ROUND_INTENT_MAX_LENGTH = 2000;

/** 开启 / 关闭原因去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const ROUND_REASON_MAX_LENGTH = 2000;

/** 收尾摘要去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const ROUND_SUMMARY_MAX_LENGTH = 2000;

/**
 * 窗口内计数的固定事实事件；一旦发布只能追加。
 *
 * 只统计 nodeId 指向该事项的事件，避免跨事项串账。
 * 不在这个列表里的事件不计数，也不影响窗口边界。
 */
export const ROUND_FACT_EVENT_TYPES = [
  'progress_record.added',
  'evidence.submitted',
  'criterion.checked',
  'challenge.recorded',
  'verification.recorded',
  'review.recorded',
] as const;

export type RoundFactEventType = (typeof ROUND_FACT_EVENT_TYPES)[number];

/** 一条固定事实的计数；零也保留，保证输出形状稳定。 */
export interface RoundFactCount {
  type: RoundFactEventType;
  count: number;
}

/**
 * 回合窗口：按事件顺序左开右闭 (open 之后, close 之前]；
 * 开放回合的终点是当前事件流末尾，会随新事件增长。
 */
export interface RoundWindow {
  /** 开启事件所在 revision。 */
  fromRevision: number;
  /** 关闭事件所在 revision；开放回合为当前项目 revision。 */
  toRevision: number;
  /** 窗口是否已随 close 固定。 */
  closed: boolean;
  facts: RoundFactCount[];
  total: number;
}

/** 关闭事实：摘要与原因一旦写入就不再变化。 */
export interface RoundCloseRecord {
  summary: string;
  reason: string;
  closedEventId: string;
  closedRevision: number;
  closedAt: string;
}

/** 一轮的可读投影：开启事实 + 可选的关闭事实 + 窗口计数。 */
export interface RoundRecord {
  roundId: string;
  itemId: string;
  intent: string;
  reason: string;
  openedEventId: string;
  openedRevision: number;
  openedAt: string;
  close: RoundCloseRecord | null;
  window: RoundWindow;
}

/** 回合组合视图每节的默认上限：只做摘要，避免变成第二个开工包。 */
export const ROUND_SECTION_LIMIT = 5;

/** 一节固定上限的列表；total 是截断前的数量。 */
export interface RoundSection<T> {
  entries: T[];
  total: number;
  truncated: boolean;
}

/** 定长切片：不重排、不去重，只按既有顺序保留前 limit 条。 */
export function roundSectionOf<T>(
  entries: readonly T[],
  limit: number,
  total = entries.length,
): RoundSection<T> {
  const kept = entries.slice(0, limit);
  return { entries: kept, total, truncated: total > kept.length };
}

/**
 * 回合摘要：接手包与作业单共用。
 *
 * 只搬运既有回合事实（开启 / 关闭 / 窗口），不重新判定意图或计费：
 * 窗口只保留结论字段，逐事实明细仍由 round/v1 的完整投影提供。
 */
export interface RoundSummary {
  roundId: string;
  itemId: string;
  intent: string;
  reason: string;
  openedRevision: number;
  openedAt: string;
  /** 关闭事实；开放回合为 null。 */
  close: RoundCloseRecord | null;
  window: {
    fromRevision: number;
    toRevision: number;
    closed: boolean;
    total: number;
  };
}

/** 一条回合记录的摘要；纯映射，不改变字段含义。 */
export function summarizeRound(round: RoundRecord): RoundSummary {
  return {
    roundId: round.roundId,
    itemId: round.itemId,
    intent: round.intent,
    reason: round.reason,
    openedRevision: round.openedRevision,
    openedAt: round.openedAt,
    close:
      round.close === null
        ? null
        : {
            summary: round.close.summary,
            reason: round.close.reason,
            closedEventId: round.close.closedEventId,
            closedRevision: round.close.closedRevision,
            closedAt: round.close.closedAt,
          },
    window: {
      fromRevision: round.window.fromRevision,
      toRevision: round.window.toRevision,
      closed: round.window.closed,
      total: round.window.total,
    },
  };
}

/** 回合清单摘要：开放按开启 revision 倒序，关闭按关闭 revision 倒序；相同 revision 按 roundId。 */
export interface RoundDigest {
  open: RoundSummary[];
  closed: RoundSummary[];
}

/** 汇总一组回合：只排序分类，不丢弃任何回合。 */
export function summarizeRounds(rounds: readonly RoundRecord[]): RoundDigest {
  const summaries = rounds.map(summarizeRound);
  return {
    open: summaries
      .filter((round) => round.close === null)
      .sort(
        (left, right) =>
          right.openedRevision - left.openedRevision || left.roundId.localeCompare(right.roundId),
      ),
    closed: summaries
      .filter((round) => round.close !== null)
      .sort(
        (left, right) =>
          (right.close?.closedRevision ?? 0) - (left.close?.closedRevision ?? 0) ||
          left.roundId.localeCompare(right.roundId),
      ),
  };
}

/**
 * 回合遗留项：未决问题与未确认的 blocking 契约偏差。
 *
 * 两项都来自既有投影，只做过滤与截断；确认过的偏差不再算未决。
 */
export interface RoundUnresolved {
  openQuestions: RoundSection<WorkOpenQuestion>;
  /** 只含 severity=blocking 且尚未确认的偏差。 */
  blocking: RoundSection<WorkReconcileDeviation>;
}

/** 从既有投影组装遗留项：不重新判定严重度，只过滤未确认 blocking 并按 limit 截断。 */
export function unresolvedOfRound(
  openQuestions: readonly WorkOpenQuestion[],
  deviations: readonly WorkReconcileDeviation[],
  limit: number,
): RoundUnresolved {
  const blocking = deviations.filter(
    (deviation) => deviation.severity === 'blocking' && !deviation.acknowledged,
  );
  return {
    openQuestions: roundSectionOf(openQuestions, limit),
    blocking: roundSectionOf(blocking, limit),
  };
}

/** 单个事项的遗留项：复用工作回合投影，再取未决问题与未确认 blocking 偏差。 */
export function buildRoundUnresolved(
  state: ProjectState,
  itemId: string,
  options: {
    generatedAt: string;
    limit: number;
    derived?: DerivedOptions;
    versionQa?: readonly BriefVersionQa[];
  },
): RoundUnresolved {
  const episode = buildWorkEpisode(state, itemId, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });
  return unresolvedOfRound(episode.openQuestions, episode.reconcile.deviations, options.limit);
}

/** 合并多个来源的遗留项：按稳定键去重，total 累加各来源截断前数量。 */
export function mergeRoundUnresolved(
  parts: readonly RoundUnresolved[],
  limit: number,
): RoundUnresolved {
  const questions = new Map<string, WorkOpenQuestion>();
  const blocking = new Map<string, WorkReconcileDeviation>();
  let questionTotal = 0;
  let blockingTotal = 0;
  for (const part of parts) {
    questionTotal += part.openQuestions.total;
    for (const entry of part.openQuestions.entries) {
      questions.set(`${entry.source}:${entry.id}:${entry.entityId}`, entry);
    }
    blockingTotal += part.blocking.total;
    for (const entry of part.blocking.entries) {
      blocking.set(`${entry.code}:${entry.entityId}`, entry);
    }
  }
  return {
    openQuestions: roundSectionOf([...questions.values()], limit, questionTotal),
    blocking: roundSectionOf([...blocking.values()], limit, blockingTotal),
  };
}

/** 出现过回合事件的事项 id（事件顺序去重）；只解析 itemId，不投影回合。 */
export function roundItemIds(state: ProjectState): string[] {
  const ids = new Set<string>();
  for (const event of state.events) {
    if (
      event.type !== ROUND_OPENED_EVENT_TYPE &&
      event.type !== ROUND_CLOSED_EVENT_TYPE
    ) {
      continue;
    }
    const itemId = event.payload?.['itemId'];
    if (typeof itemId === 'string' && itemId.length > 0) ids.add(itemId);
  }
  return [...ids];
}

/**
 * 租约分节：work-lease/v1 的定长切片。
 *
 * active 只是固定排序后的第一条有效租约；没有有效租约时为 null，人读显示「无」。
 */
export interface RoundLeaseSection {
  /** 判断过期使用的注入时间（归一化为 ISO）。 */
  now: string;
  active: WorkLeaseRecord | null;
  entries: WorkLeaseRecord[];
  counts: WorkLeaseCounts;
  total: number;
  truncated: boolean;
}

/**
 * 契约分节：work-contract/v1 的最新契约 + reconcile/v1 的 blocking 偏差。
 *
 * 没有契约时 status='none'、intent=null、blocking 为空，不伪造契约内容。
 */
export interface RoundContractSection {
  status: WorkContractStatus;
  contractId: string | null;
  revision: number | null;
  recordedAt: string | null;
  intent: string | null;
  stopConditions: string[];
  assumptions: string[];
  /** severity=blocking 的偏差（含已确认），按 reconcile/v1 固定顺序截断。 */
  blocking: RoundSection<WorkReconcileDeviation>;
  /** 没有未确认的 blocking 偏差；与 reconcile/v1.ready 同口径。 */
  ready: boolean;
}

/** 作业单摘要：只放裁决结论、阻断原因与未决问题，不复制整份 assignment/v1。 */
export interface RoundAssignmentSection {
  verdict: WorkVerdictId;
  verdictReason: string;
  readyToComplete: boolean;
  blockingReasons: RoundSection<string>;
  openQuestions: RoundSection<WorkOpenQuestion>;
  /** 各来源截断前的条数。 */
  criteria: number;
  gaps: number;
  checks: number;
  /** 提交合同允许的操作类型数。 */
  submissionOperations: number;
}

/** 收尾上下文分节：capture-context/v1 的启发式提示与未答问询切片。 */
export interface RoundCaptureSection {
  hints: RoundSection<CaptureContextHint>;
  inquiries: RoundSection<InquiryEntry>;
}

/**
 * 旧项目回填：thread/v1 的历史工作回合。
 *
 * 只在事项没有任何 round/v1 回合时回填；两种回合不合并、不互相替代。
 */
export interface RoundLegacySection {
  backfilled: boolean;
  rounds: RoundSection<ThreadRound>;
}

/** 单个事项的回合投影：当前开放回合、最近关闭回合与关闭总数。 */
export interface RoundProjection {
  schemaVersion: 'round/v1';
  itemId: string;
  itemName: string;
  revision: number;
  open: RoundRecord | null;
  latestClosed: RoundRecord | null;
  closedCount: number;
  /** 本节上限；所有分节共用同一预算。 */
  limit: number;
  /** 租约：谁在占用、到什么时候。 */
  leases: RoundLeaseSection;
  /** 契约：意图与 blocking 偏差。 */
  contract: RoundContractSection;
  /** 作业单摘要：裁决、阻断原因与未决问题。 */
  assignment: RoundAssignmentSection;
  /** 收尾上下文：提示与未答问询。 */
  capture: RoundCaptureSection;
  /** 旧项目回填：thread/v1 历史回合。 */
  legacy: RoundLegacySection;
}

/** 组合投影的可选输入；全部有确定性缺省，CLI 只额外注入当前时间。 */
export interface BuildRoundOptions {
  /** 租约过期判断时间；缺省用 project.updatedAt 保持可复现，CLI 注入当前时间。 */
  now?: string;
  /** 各节上限；必须是正整数，默认 ROUND_SECTION_LIMIT。 */
  limit?: number;
  /** 组合投影的生成时间；缺省用 project.updatedAt。 */
  generatedAt?: string;
  /** 与 ProjectCalculator 相同的派生策略，透传给作业单 / 工作投影。 */
  derived?: DerivedOptions;
}

interface MutableRound {
  roundId: string;
  itemId: string;
  intent: string;
  reason: string;
  openedEventId: string;
  openedRevision: number;
  openedAt: string;
  openedIndex: number;
  closedIndex: number | null;
  close: RoundCloseRecord | null;
}

function nonEmpty(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length === 0 ? null : text;
}

function parseOpened(event: DomainEvent): RoundOpenedPayload | null {
  const payload = event.payload ?? {};
  const roundId = nonEmpty(payload['roundId']);
  const itemId = nonEmpty(payload['itemId']);
  const intent = nonEmpty(payload['intent']);
  const reason = nonEmpty(payload['reason']);
  if (roundId === null || itemId === null || intent === null || reason === null) return null;
  return { roundId, itemId, intent, reason };
}

function parseClosed(event: DomainEvent): RoundClosedPayload | null {
  const payload = event.payload ?? {};
  const roundId = nonEmpty(payload['roundId']);
  const itemId = nonEmpty(payload['itemId']);
  const summary = nonEmpty(payload['summary']);
  const reason = nonEmpty(payload['reason']);
  if (roundId === null || itemId === null || summary === null || reason === null) return null;
  return { roundId, itemId, summary, reason };
}

/** 窗口内固定事实计数：按事件顺序切窗口，输出恒为固定顺序且包含零。 */
function countFacts(
  events: readonly DomainEvent[],
  itemId: string,
  fromIndex: number,
  toIndex: number,
): { facts: RoundFactCount[]; total: number } {
  const counts = new Map<RoundFactEventType, number>(
    ROUND_FACT_EVENT_TYPES.map((type) => [type, 0]),
  );
  for (let index = fromIndex + 1; index < toIndex; index += 1) {
    const event = events[index]!;
    if (event.nodeId !== itemId) continue;
    if (!(ROUND_FACT_EVENT_TYPES as readonly string[]).includes(event.type)) continue;
    const type = event.type as RoundFactEventType;
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const facts = ROUND_FACT_EVENT_TYPES.map((type) => ({ type, count: counts.get(type) ?? 0 }));
  return { facts, total: facts.reduce((sum, fact) => sum + fact.count, 0) };
}

function toRecord(
  state: ProjectState,
  round: MutableRound,
  events: readonly DomainEvent[],
): RoundRecord {
  const toIndex = round.closedIndex ?? events.length;
  const toRevision = round.close?.closedRevision ?? state.project.revision;
  const counted = countFacts(events, round.itemId, round.openedIndex, toIndex);
  return {
    roundId: round.roundId,
    itemId: round.itemId,
    intent: round.intent,
    reason: round.reason,
    openedEventId: round.openedEventId,
    openedRevision: round.openedRevision,
    openedAt: round.openedAt,
    close: round.close,
    window: {
      fromRevision: round.openedRevision,
      toRevision,
      closed: round.close !== null,
      facts: counted.facts,
      total: counted.total,
    },
  };
}

/**
 * 按事件顺序投影一个事项的全部回合。
 *
 * - 无法解析的 payload 跳过，不伪造默认值；
 * - 同一 roundId 重复打开 / 重复关闭、关闭不存在的回合、同一事项多个开放回合
 *   都是自相矛盾的事件流，直接抛 INVARIANT_VIOLATION（命令层本应阻止）。
 */
export function projectRounds(state: ProjectState, itemId: string): RoundRecord[] {
  const events = state.events;
  const byId = new Map<string, MutableRound>();
  const order: MutableRound[] = [];

  events.forEach((event, index) => {
    if (event.type === ROUND_OPENED_EVENT_TYPE) {
      const payload = parseOpened(event);
      if (payload === null || payload.itemId !== itemId) return;
      if (byId.has(payload.roundId)) {
        throw new DomainError('INVARIANT_VIOLATION', `回合重复打开：${payload.roundId}`, {
          itemId,
          roundId: payload.roundId,
          eventId: event.eventId,
        });
      }
      const round: MutableRound = {
        roundId: payload.roundId,
        itemId: payload.itemId,
        intent: payload.intent,
        reason: payload.reason,
        openedEventId: event.eventId,
        openedRevision: event.projectRevision,
        openedAt: event.occurredAt,
        openedIndex: index,
        closedIndex: null,
        close: null,
      };
      byId.set(round.roundId, round);
      order.push(round);
      return;
    }
    if (event.type === ROUND_CLOSED_EVENT_TYPE) {
      const payload = parseClosed(event);
      if (payload === null || payload.itemId !== itemId) return;
      const round = byId.get(payload.roundId);
      if (round === undefined) {
        throw new DomainError('INVARIANT_VIOLATION', `回合关闭缺少对应的打开事件：${payload.roundId}`, {
          itemId,
          roundId: payload.roundId,
          eventId: event.eventId,
        });
      }
      if (round.close !== null) {
        throw new DomainError('INVARIANT_VIOLATION', `回合重复关闭：${payload.roundId}`, {
          itemId,
          roundId: payload.roundId,
          eventId: event.eventId,
        });
      }
      round.closedIndex = index;
      round.close = {
        summary: payload.summary,
        reason: payload.reason,
        closedEventId: event.eventId,
        closedRevision: event.projectRevision,
        closedAt: event.occurredAt,
      };
    }
  });

  const stillOpen = order.filter((round) => round.close === null);
  if (stillOpen.length > 1) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `同一事项存在多个开放回合：${stillOpen.map((round) => round.roundId).join(' / ')}`,
      { itemId, roundIds: stillOpen.map((round) => round.roundId) },
    );
  }

  return order.map((round) => toRecord(state, round, events));
}

/** 当前开放回合；没有时为 null。事件流矛盾时与 projectRounds 一样 Fail Fast。 */
export function openRoundOf(state: ProjectState, itemId: string): RoundRecord | null {
  return projectRounds(state, itemId).find((round) => round.close === null) ?? null;
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return ROUND_SECTION_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }
  return limit;
}

/**
 * 单个事项的回合投影：round/v1 回合 + 各来源的定长只读切片。
 *
 * 纯函数、只读：
 * - 回合、租约、契约、作业单、收尾上下文全部复用既有投影，这里不重算规则；
 * - 每节固定顺序并截断到 limit，total / truncated 标明省略；
 * - 没有租约 / 契约时显式给 null / 'none'，不伪造；
 * - 没有任何 round/v1 回合时，用 thread/v1 的历史回合回填 legacy；
 * - 不写库、不产生事件、不改 revision。
 */
export function buildRound(
  state: ProjectState,
  itemId: string,
  options: BuildRoundOptions = {},
): RoundProjection {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }
  const limit = normalizeLimit(options.limit);
  const generatedAt = options.generatedAt ?? state.project.updatedAt;
  const now = options.now ?? state.project.updatedAt;
  const derived = options.derived === undefined ? {} : { derived: options.derived };

  const rounds = projectRounds(state, itemId);
  const closed = rounds.filter((round) => round.close !== null);

  // 各来源都是既有只读投影；round 只切片，不重新判定。
  const episode = buildWorkEpisode(state, itemId, { generatedAt, limit, ...derived });
  const assignment = buildWorkAssignment(state, itemId, { generatedAt, limit, ...derived });
  const leases = projectWorkLeases(state, now, { itemId, limit });
  const capture = buildCaptureContext(state, itemId, { generatedAt, limit, memoryLimit: limit });
  const contract = buildWorkContract(state, itemId);
  const threadRounds = buildThreadRounds(state, new Set([itemId])).get(itemId) ?? [];

  const blockingDeviations = episode.reconcile.deviations.filter(
    (deviation) => deviation.severity === 'blocking',
  );

  return {
    schemaVersion: ROUND_SCHEMA_VERSION,
    itemId,
    itemName: item.name,
    revision: state.project.revision,
    open: rounds.find((round) => round.close === null) ?? null,
    latestClosed: closed.at(-1) ?? null,
    closedCount: closed.length,
    limit,
    leases: {
      now: leases.now,
      // 状态排序固定 active 在前：有有效租约时一定落在切片里。
      active: leases.leases.find((lease) => lease.status === 'active') ?? null,
      entries: leases.leases,
      counts: leases.counts,
      total: leases.counts.total,
      truncated: leases.truncated,
    },
    contract: {
      status: contract.status,
      contractId: contract.latest?.contractId ?? null,
      revision: contract.latest?.revision ?? null,
      recordedAt: contract.latest?.recordedAt ?? null,
      intent: contract.latest?.intent ?? null,
      stopConditions: contract.latest?.stopConditions ?? [],
      assumptions: contract.latest?.assumptions ?? [],
      blocking: roundSectionOf(blockingDeviations, limit),
      ready: episode.reconcile.ready,
    },
    assignment: {
      verdict: assignment.work.verdict,
      verdictReason: assignment.work.verdictReason,
      readyToComplete: assignment.work.readyToComplete,
      blockingReasons: roundSectionOf(
        assignment.work.blockingReasons.entries,
        limit,
        assignment.work.blockingReasons.total,
      ),
      openQuestions: roundSectionOf(
        assignment.work.openQuestions.entries,
        limit,
        assignment.work.openQuestions.total,
      ),
      criteria: assignment.brief.criteria.total,
      gaps: assignment.brief.gaps.total,
      checks: assignment.work.checks.total,
      submissionOperations: assignment.submission.operations.length,
    },
    capture: {
      hints: roundSectionOf(capture.hints, limit),
      inquiries: roundSectionOf(capture.inquiries.entries, limit, capture.inquiries.total),
    },
    legacy: {
      backfilled: rounds.length === 0 && threadRounds.length > 0,
      rounds:
        rounds.length === 0
          ? roundSectionOf(threadRounds, limit)
          : { entries: [], total: 0, truncated: false },
    },
  };
}

// ---------------------------------------------------------------------------
// 收口成案：close_round → record_proposal（只成案，不批准、不应用）
// ---------------------------------------------------------------------------

/** 按事项 id 或唯一名称解析；不存在 / 已删除 / 重名都 Fail Fast。 */
export function resolveRoundItem(state: ProjectState, ref: string): ItemRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '事项引用不能为空', { ref });
  }
  const byId = state.items[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${target}`, {
      target,
      deleted: true,
    });
  }
  const matches = Object.values(state.items)
    .filter((item) => item.deletedAt === null && item.name === target)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个事项叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((item) => ({ id: item.id, name: item.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `事项不存在：${target}`, { target });
}

// ---------------------------------------------------------------------------
// 回合开局：round start（一条命令进入一轮）
// ---------------------------------------------------------------------------

/** 回合开局包版本；与 round/v1 分开，避免被当成完整回合投影。 */
export const ROUND_START_SCHEMA_VERSION = 'round-start/v1' as const;

/** roundStart 输入：事项引用 + 开轮意图 / 原因 + 可选契约；其余与 buildRound 同口径。 */
export interface RoundStartInput {
  /** 事项 id 或唯一名称。 */
  item: string;
  /** 无开放回合时必填：这一轮要做什么。带契约时同时作为契约意图（work-contract/v1 上限更严）。 */
  intent?: string;
  /** 无开放回合时必填：为什么开启这一轮。带契约时同时作为契约原因。 */
  reason?: string;
  /**
   * 契约验收条件 id（1–20 条，必须属于该事项）。
   *
   * 与 stopConditions / assumptions 任一出现即视为「开局带契约」：
   * 在 open_round 之后同批追加一条 record_work_contract。
   */
  criteriaIds?: string[];
  /** 契约停止条件（1–5 条）。 */
  stopConditions?: string[];
  /** 契约假设（0–5 条）。 */
  assumptions?: string[];
  /** 各节上限；与 buildRound 同口径。 */
  limit?: number;
  /** 租约过期判断时间；与 buildRound 同口径。 */
  now?: string;
  /** 投影生成时间；与 buildRound 同口径。 */
  generatedAt?: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
}

/**
 * 回合开局包：一条命令给出「这一轮做什么、边界是什么、下一步敲什么」。
 *
 * 只搬既有投影：回合 id / 契约状态 / 作业单裁决 / 阻断原因 / 提交操作数
 * 全部来自 round/v1；每节定长并显式截断，完整明细仍由 round show 提供。
 * 不新增判断规则，也不复制整份开工包。
 */
export interface RoundStart {
  schemaVersion: typeof ROUND_START_SCHEMA_VERSION;
  itemId: string;
  itemName: string;
  revision: number;
  /** 当前开放回合 id；无开放回合时为 null（命令落库后重新读取才有）。 */
  roundId: string | null;
  /** 调用时是否已有开放回合；true 表示不写事件。 */
  alreadyOpen: boolean;
  /** 已有开放回合但意图不同：只提示，不拒绝、不覆盖。 */
  intentMismatch: boolean;
  /** 无开放回合时要落库的唯一命令；已有开放回合时为 null。 */
  command: Extract<Command, { type: 'open_round' }> | null;
  /**
   * 与 open_round 同批的契约命令；没有契约参数或已有开放回合时为 null。
   *
   * 契约是事项级最新事实，不属于某个回合：不按 roundId 归属，也不随回合关闭消失。
   */
  contractCommand: Extract<Command, { type: 'record_work_contract' }> | null;
  /**
   * 同批原子写入的命令，按顺序：[open_round, record_work_contract?]。
   *
   * 已有开放回合时为空数组（不写事件，与 T1 一致）。
   */
  commands: Command[];
  /** 契约状态（work-contract/v1）。 */
  contractStatus: WorkContractStatus;
  /** 事项级最新契约 id（不是回合专属）；没有契约时为 null。 */
  contractId: string | null;
  /** 契约是否没有未确认的 blocking 偏差。 */
  contractReady: boolean;
  /** 作业单裁决（assignment/v1）。 */
  verdict: WorkVerdictId;
  verdictReason: string;
  readyToComplete: boolean;
  /** 阻断原因定长切片。 */
  blockingReasons: RoundSection<string>;
  /** 提交合同允许的操作类型数。 */
  submissionOperations: number;
  /** 固定下一步命令，按顺序；只是提示，不是新的判断规则。 */
  next: string[];
  /** 本节上限。 */
  limit: number;
}

/**
 * 契约验收条件：去空白、非空、不重复，且必须属于该事项。
 *
 * 与 record_work_contract 命令层同口径，但在这里提前拒绝，
 * 避免把注定失败的批次发到服务端；真正写入仍由命令层再次校验。
 */
function roundStartCriteriaIds(item: ItemRecord, raw: readonly string[] | undefined): string[] {
  if (
    !Array.isArray(raw) ||
    raw.length < 1 ||
    raw.length > WORK_CONTRACT_CRITERIA_LIMIT
  ) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `契约验收条件必须是 1–${WORK_CONTRACT_CRITERIA_LIMIT} 条：${
        Array.isArray(raw) ? raw.length : '非数组'
      }`,
      {
        itemId: item.id,
        count: Array.isArray(raw) ? raw.length : null,
        limit: WORK_CONTRACT_CRITERIA_LIMIT,
      },
    );
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const criterionId = typeof entry === 'string' ? entry.trim() : '';
    if (criterionId.length === 0) {
      throw new DomainError('INVALID_ARGUMENT', '契约验收条件不能包含空 id', {
        itemId: item.id,
      });
    }
    if (seen.has(criterionId)) {
      throw new DomainError('DUPLICATE', `契约验收条件重复：${criterionId}`, {
        itemId: item.id,
        criterionId,
      });
    }
    if (!item.criteria.some((criterion) => criterion.id === criterionId)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `验收条件不属于该事项：${criterionId}（事项 ${item.id}）`,
        { itemId: item.id, criterionId },
      );
    }
    seen.add(criterionId);
    result.push(criterionId);
  }
  return result;
}

/**
 * 契约文本列表：去空白、限长、去重；min 决定缺省是否合法。
 * 与 record_work_contract 命令层同口径，额外把重复文本当作明确错误。
 */
function roundStartContractTexts(
  label: string,
  raw: readonly string[] | undefined,
  limit: number,
  min: number,
): string[] {
  if (raw === undefined) {
    if (min === 0) return [];
    throw new DomainError('INVALID_ARGUMENT', `${label}至少需要 ${min} 条`, { min });
  }
  if (!Array.isArray(raw) || raw.length < min || raw.length > limit) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${label}必须是 ${min}–${limit} 条：${Array.isArray(raw) ? raw.length : '非数组'}`,
      { count: Array.isArray(raw) ? raw.length : null, limit },
    );
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const text = typeof entry === 'string' ? entry.trim() : '';
    if (text.length === 0 || text.length > WORK_CONTRACT_TEXT_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `第 ${index} 条${label}去空白后必须是 1–${WORK_CONTRACT_TEXT_MAX_LENGTH} 字：${text.length}`,
        { index, length: text.length, limit: WORK_CONTRACT_TEXT_MAX_LENGTH },
      );
    }
    if (seen.has(text)) {
      throw new DomainError('DUPLICATE', `${label}重复：${text}`, { index, text });
    }
    seen.add(text);
    result.push(text);
  }
  return result;
}

/** 构造与 open_round 同批的契约命令；所有字段先本地校验，写入仍走命令层。 */
function roundStartContractCommand(
  item: ItemRecord,
  input: RoundStartInput,
  intent: string,
  reason: string,
): Extract<Command, { type: 'record_work_contract' }> {
  if (intent.length > WORK_CONTRACT_INTENT_MAX_LENGTH) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `契约意图复用 --intent，去空白后不能超过 ${WORK_CONTRACT_INTENT_MAX_LENGTH} 字：${intent.length}`,
      { itemId: item.id, length: intent.length, limit: WORK_CONTRACT_INTENT_MAX_LENGTH },
    );
  }
  const criteriaIds = roundStartCriteriaIds(item, input.criteriaIds);
  const stopConditions = roundStartContractTexts(
    '停止条件',
    input.stopConditions,
    WORK_CONTRACT_STOP_LIMIT,
    1,
  );
  const assumptions = roundStartContractTexts(
    '假设',
    input.assumptions,
    WORK_CONTRACT_ASSUMPTION_LIMIT,
    0,
  );
  return {
    type: 'record_work_contract',
    itemId: item.id,
    criteriaIds,
    intent,
    stopConditions,
    ...(assumptions.length === 0 ? {} : { assumptions }),
    reason,
  };
}

/**
 * 回合开局：解析事项、检查开放回合，并在需要时给出同批的 open_round + 契约命令。
 *
 * 纯函数、只读：
 * - 无开放回合：返回一条 open_round（roundId 由命令层生成），并要求
 *   intent / reason 非空；带契约参数时再追加一条 record_work_contract。
 * - 已有开放回合：不生成命令；意图不同只标记 intentMismatch，不拒绝、不覆盖。
 *   此时再带契约参数直接拒绝（INVALID_TRANSITION），因为契约不是回合专属账本，
 *   应改用 rdhub work contract 单独记录。
 * - 非事项、不存在或已删除事项由 resolveRoundItem 统一 Fail Fast。
 */
export function roundStart(state: ProjectState, input: RoundStartInput): RoundStart {
  const item = resolveRoundItem(state, input.item);
  const intent = input.intent?.trim() ?? '';
  const reason = input.reason?.trim() ?? '';
  const projection = buildRound(state, item.id, {
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.generatedAt === undefined ? {} : { generatedAt: input.generatedAt }),
    ...(input.derived === undefined ? {} : { derived: input.derived }),
  });
  const open = projection.open;
  const contractRequested =
    input.criteriaIds !== undefined ||
    input.stopConditions !== undefined ||
    input.assumptions !== undefined;

  if (open === null) {
    if (intent.length === 0) {
      throw new DomainError('INVALID_ARGUMENT', '没有开放回合时必须给出 --intent <文本>', {
        itemId: item.id,
      });
    }
    if (reason.length === 0) {
      throw new DomainError('INVALID_ARGUMENT', '没有开放回合时必须给出 --reason <原因>', {
        itemId: item.id,
      });
    }
  } else if (contractRequested) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `事项已有开放回合：${open.roundId}；契约是事项级最新事实，不属于某个回合，请用 rdhub work contract 单独记录`,
      { itemId: item.id, roundId: open.roundId },
    );
  }

  const command: Extract<Command, { type: 'open_round' }> | null =
    open === null ? { type: 'open_round', itemId: item.id, intent, reason } : null;
  const contractCommand =
    open === null && contractRequested
      ? roundStartContractCommand(item, input, intent, reason)
      : null;
  // 同批顺序固定：先开回合，再记契约；已有开放回合时为空。
  const commands: Command[] = command === null ? [] : [command];
  if (contractCommand !== null) commands.push(contractCommand);

  return {
    schemaVersion: ROUND_START_SCHEMA_VERSION,
    itemId: item.id,
    itemName: item.name,
    revision: projection.revision,
    roundId: open?.roundId ?? null,
    alreadyOpen: open !== null,
    intentMismatch: open !== null && intent.length > 0 && intent !== open.intent,
    command,
    contractCommand,
    commands,
    contractStatus: projection.contract.status,
    contractId: projection.contract.contractId,
    contractReady: projection.contract.ready,
    verdict: projection.assignment.verdict,
    verdictReason: projection.assignment.verdictReason,
    readyToComplete: projection.assignment.readyToComplete,
    blockingReasons: projection.assignment.blockingReasons,
    submissionOperations: projection.assignment.submissionOperations,
    next:
      open === null
        ? [`rdhub round start ${item.id} --intent <文本> --reason <原因>`]
        : [
            `rdhub work assign ${item.id}`,
            `rdhub round close ${item.id} --summary <文本> --reason <原因>`,
          ],
    limit: projection.limit,
  };
}

/** 收口提案输入：只接受关闭当前开放回合所需字段，不暴露任意内嵌命令。 */
export interface RoundCloseProposalInput {
  /** 事项 id 或唯一名称。 */
  item: string;
  /** 收尾摘要；由 close_round 命令层按回合口径再次校验。 */
  summary: string;
  /** 关闭原因；同时作为提案原因（record_proposal 上限 500 字）。 */
  reason: string;
  /** 提案 id；省略时由开放回合派生 `proposal:round:<roundId>`。 */
  proposalId?: string;
  /** 变更集 id；省略时与提案 id 相同。 */
  planId?: string;
  /** 可选提案意图，原样交给 record_proposal。 */
  intent?: string;
  /** 提案基线 revision；省略时取当前 revision。 */
  expectedRevision?: number;
}

export interface RoundCloseProposalSummary {
  proposalId: string;
  planId: string;
  itemId: string;
  roundId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildRoundCloseProposalResult =
  | (RoundCloseProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** record_proposal 内嵌的唯一命令：close_round。 */
      closeCommand: Extract<Command, { type: 'close_round' }>;
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (RoundCloseProposalSummary & { ok: false });

/**
 * 把一次收口结论落成一条 record_proposal（内嵌 close_round）。
 *
 * - 事项按 id 或唯一名称解析；没有开放回合时与 close_round 命令层同口径拒绝；
 * - 内嵌命令只有一条 close_round，不提供任意命令入口；
 * - 提案字段、基线、预演与事实 diff 全部复用 buildRecordProposalCommand；
 * - 基线过期抛 VERSION_CONFLICT；其它 blocking 返回 ok:false，由调用方展示。
 *
 * 纯函数：不修改 state、不写事件、不改 revision；批准与应用仍由人完成，
 * 应用前不会出现 round.closed。
 */
export function roundCloseProposalCommand(
  state: ProjectState,
  input: RoundCloseProposalInput,
  context?: CommandContext,
): BuildRoundCloseProposalResult {
  const item = resolveRoundItem(state, input.item);
  const round = openRoundOf(state, item.id);
  if (round === null) {
    throw new DomainError('INVALID_TRANSITION', `事项没有开放回合：${item.name}`, {
      itemId: item.id,
    });
  }

  const summary = input.summary.trim();
  const reason = input.reason.trim();
  if (summary.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '摘要 summary 不能为空', { itemId: item.id });
  }
  if (reason.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '原因 reason 不能为空', { itemId: item.id });
  }
  const proposalId = input.proposalId?.trim() || `proposal:round:${round.roundId}`;
  const planId = input.planId?.trim() || proposalId;
  const baselineRevision = input.expectedRevision ?? state.project.revision;

  const closeCommand: Extract<Command, { type: 'close_round' }> = {
    type: 'close_round',
    itemId: item.id,
    summary,
    reason,
  };

  const effectiveContext =
    context ??
    createSystemContext({
      actor: { id: 'round-propose', type: 'agent' },
    });
  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason,
      ...(input.intent === undefined ? {} : { intent: input.intent }),
      commands: [closeCommand],
      expectedRevision: baselineRevision,
    },
    effectiveContext,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        itemId: item.id,
        roundId: round.roundId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      itemId: item.id,
      roundId: round.roundId,
      baselineRevision: built.baselineRevision,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    itemId: item.id,
    roundId: round.roundId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    closeCommand,
    commands: [closeCommand],
    diff: built.diff,
  };
}

/** 回合收口提案输入：submission/v1 + 关闭当前开放回合的摘要 / 可选原因。 */
export interface RoundFinishProposalInput {
  /** 事项 id 或唯一名称。 */
  item: string;
  /** submission/v1 结果；结构、槽位、基线与归属都按提交口径校验。 */
  submission: unknown;
  /** 收尾摘要；由 close_round 命令层按回合口径再次校验。 */
  summary: string;
  /** 关闭原因；省略时复用 submission.reason（提案 reason 始终是 submission.reason）。 */
  reason?: string;
  /** 提案 id；省略时由开放回合派生 `proposal:round-finish:<roundId>`。 */
  proposalId?: string;
  /** 变更集 id；省略时与提案 id 相同。 */
  planId?: string;
  /** 可选提案意图；省略时复用 submission.intent。 */
  intent?: string;
  /** 提案基线 revision；省略时取 submission.baseRevision 或当前 revision。 */
  expectedRevision?: number;
}

export interface RoundFinishProposalSummary {
  proposalId: string;
  planId: string;
  itemId: string;
  roundId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildRoundFinishProposalResult =
  | (RoundFinishProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** record_proposal 内嵌的最后一条命令：close_round。 */
      closeCommand: Extract<Command, { type: 'close_round' }>;
      /** 内嵌命令：提交白名单命令（按提交顺序）+ close_round。 */
      commands: Command[];
      submission: WorkSubmission;
      diff: ProposalDiffSummary;
    })
  | (RoundFinishProposalSummary & {
      ok: false;
      commands: Command[];
      submission: WorkSubmission;
    });

/**
 * 把一次「提交结果 + 收口」落成一条 record_proposal。
 *
 * - 事项按 id 或唯一名称解析；没有开放回合时与 close_round 命令层同口径拒绝；
 * - submission/v1 的结构 / 槽位重复由 parseWorkSubmission 校验；
 * - baseRevision 对当前 revision 过期固定报 VERSION_CONFLICT；
 * - 条件 / 证据归属由 assertSubmissionReferences 校验；
 * - 操作只映射白名单既有命令（submissionCommands），末尾追加 close_round；
 * - 命令总数必须落在 PROPOSAL_COMMAND_LIMIT 内，提案 reason 沿用 submission.reason
 *   （parseWorkSubmission 已限制 500 字）；
 * - 提案字段、基线、预演与事实 diff 全部复用 buildRecordProposalCommand。
 *
 * 纯函数：不修改 state、不写事件、不改 revision；批准与应用仍由人完成，
 * 应用前不会出现提交事实或 round.closed。
 */
export function roundFinishProposalCommand(
  state: ProjectState,
  input: RoundFinishProposalInput,
  context?: CommandContext,
): BuildRoundFinishProposalResult {
  const item = resolveRoundItem(state, input.item);
  const round = openRoundOf(state, item.id);
  if (round === null) {
    throw new DomainError('INVALID_TRANSITION', `事项没有开放回合：${item.name}`, {
      itemId: item.id,
    });
  }

  const submission = parseWorkSubmission(input.submission);
  if (submission.item !== undefined) {
    const fromSubmission = resolveRoundItem(state, submission.item);
    if (fromSubmission.id !== item.id) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `提交 item 与调用方事项不一致：${submission.item}（${fromSubmission.id}）≠ ${input.item}（${item.id}）`,
        { item: submission.item, target: input.item, submissionItemId: fromSubmission.id },
      );
    }
  }

  // 基线先对当前 state 校验：过期上下文不进入归属 / 提案构建，固定报 VERSION_CONFLICT。
  if (submission.baseRevision !== undefined && submission.baseRevision !== state.project.revision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `提交 baseRevision ${submission.baseRevision} 已过期：当前 revision ${state.project.revision}，请重新运行 rdhub work assign`,
      {
        code: 'baseline_stale',
        field: 'baseRevision',
        baseRevision: submission.baseRevision,
        currentRevision: state.project.revision,
        itemId: item.id,
      },
    );
  }

  assertSubmissionReferences(state, item.id, submission);

  const summary = input.summary.trim();
  if (summary.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '摘要 summary 不能为空', { itemId: item.id });
  }
  if (summary.length > ROUND_SUMMARY_MAX_LENGTH) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `摘要 summary 不能超过 ${ROUND_SUMMARY_MAX_LENGTH} 字：${summary.length}`,
      { itemId: item.id, length: summary.length, limit: ROUND_SUMMARY_MAX_LENGTH },
    );
  }
  const closeReason = input.reason?.trim() || submission.reason;
  if (closeReason.length > ROUND_REASON_MAX_LENGTH) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `原因 reason 不能超过 ${ROUND_REASON_MAX_LENGTH} 字：${closeReason.length}`,
      { itemId: item.id, length: closeReason.length, limit: ROUND_REASON_MAX_LENGTH },
    );
  }

  const closeCommand: Extract<Command, { type: 'close_round' }> = {
    type: 'close_round',
    itemId: item.id,
    summary,
    reason: closeReason,
  };
  const commands: Command[] = [...submissionCommands(item.id, submission), closeCommand];
  if (commands.length > PROPOSAL_COMMAND_LIMIT) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `提案命令不能超过 ${PROPOSAL_COMMAND_LIMIT} 条：提交 ${commands.length - 1} 条 + close_round 1 条`,
      {
        count: commands.length,
        limit: PROPOSAL_COMMAND_LIMIT,
        submissionCommands: commands.length - 1,
      },
    );
  }

  const proposalId =
    (submission.proposalId ?? input.proposalId ?? '').trim() ||
    `proposal:round-finish:${round.roundId}`;
  const planId = (submission.planId ?? input.planId ?? '').trim() || proposalId;
  const baselineRevision =
    input.expectedRevision ?? submission.baseRevision ?? state.project.revision;
  const intent = input.intent ?? submission.intent;

  const effectiveContext =
    context ??
    createSystemContext({
      actor: { id: 'round-finish', type: 'agent' },
    });
  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: submission.reason,
      ...(intent === undefined ? {} : { intent }),
      commands,
      expectedRevision: baselineRevision,
    },
    effectiveContext,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        itemId: item.id,
        roundId: round.roundId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      itemId: item.id,
      roundId: round.roundId,
      baselineRevision: built.baselineRevision,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
      commands,
      submission,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    itemId: item.id,
    roundId: round.roundId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    closeCommand,
    commands,
    submission,
    diff: built.diff,
  };
}
