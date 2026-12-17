/**
 * 对账协议 alignment/v1：把「版本交付 → 目标」的映射变成可引用、可读回的事实。
 *
 * 只读投影 + 事件事实，不新增存储：
 * - 映射只来自 alignment.recorded 事件，不复制到实体表；
 * - 记录映射不改目标、事项或版本字段；
 * - 固定字段与排序，同一 revision 输出稳定；
 * - 坏 payload 跳过，不伪造默认值。
 *
 * 覆盖数只说明「有目标引用」，不说明目标真的服务于承诺；
 * 对账是提醒，不是证明，语义质量仍需人复核。
 */
import type { Command } from './commands.js';
import { findExpectation } from './evolution.js';
import { descendantItemIds, systemIdsOf } from './graph.js';
import { buildInquiries, type InquiryEntry, type InquiryOption } from './inquiry.js';
import { buildProjectMemory, type MemoryKind, type MemoryStatus } from './memory.js';
import { DomainError } from './errors.js';
import { simulatePlan } from './plan.js';
import { createSequentialIds, createSystemContext } from './runtime.js';
import type {
  ActorType,
  AlignmentClauseRecord,
  AlignmentSupportGoalRecord,
  DomainEvent,
  GoalKind,
  GoalRecord,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
  ScopeResolution,
  ScopeTargetKind,
  VersionRecord,
} from './types.js';

/** 对账投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const ALIGNMENT_SCHEMA_VERSION = 'alignment/v1' as const;

/** 上下文包的协议版本。 */
export const ALIGNMENT_PACKET_SCHEMA_VERSION = 'alignment-packet/v1' as const;

/** 映射文件的协议版本。 */
export const ALIGNMENT_MAP_SCHEMA_VERSION = 'alignment-map/v1' as const;

/** alignment.recorded 事件类型；与 DomainEventType 保持一致。 */
export const ALIGNMENT_RECORDED_EVENT_TYPE = 'alignment.recorded' as const;

/** 子句条数上限（至少 1 条）。 */
export const ALIGNMENT_CLAUSE_LIMIT = 12;

/** 子句 key 去空白后的长度上限。 */
export const ALIGNMENT_KEY_MAX_LENGTH = 64;

/** 子句 key 允许的字符：字母、数字、点、下划线、连字符。 */
export const ALIGNMENT_KEY_PATTERN = /^[A-Za-z0-9._-]+$/;

/** 子句文本去空白后的长度上限。 */
export const ALIGNMENT_TEXT_MAX_LENGTH = 500;

/** 单条子句引用的目标数上限。 */
export const ALIGNMENT_CLAUSE_GOAL_LIMIT = 20;

/** 支撑理由去空白后的长度上限。 */
export const ALIGNMENT_SUPPORT_REASON_MAX_LENGTH = 500;

/** 整体原因去空白后的长度上限。 */
export const ALIGNMENT_REASON_MAX_LENGTH = 2000;

/** 上下文包内事项上限。 */
export const ALIGNMENT_PACKET_ITEM_LIMIT = 200;

/** 上下文包内记忆条目上限。 */
export const ALIGNMENT_PACKET_MEMORY_LIMIT = 20;

/** 上下文包内未回答问询上限。 */
export const ALIGNMENT_PACKET_INQUIRY_LIMIT = 20;

/** key 是否合法：去空白后 1–64 且只含字母、数字、`.`、`_`、`-`。 */
export function isAlignmentKey(value: string): boolean {
  const key = value.trim();
  return (
    key.length > 0 &&
    key.length <= ALIGNMENT_KEY_MAX_LENGTH &&
    ALIGNMENT_KEY_PATTERN.test(key)
  );
}

// ---------------------------------------------------------------------------
// 上下文包 alignment-packet/v1
// ---------------------------------------------------------------------------

/** 版本上下文：交付一句话与当前预期；没有预期时为 null。 */
export interface AlignmentPacketVersion {
  id: string;
  name: string;
  delivery: string;
  expectation: string | null;
}

/** 包内目标：非取消的版本目标。 */
export interface AlignmentPacketGoal {
  id: string;
  name: string;
  content: string;
  kind: GoalKind;
  status: LifecycleStatus;
  itemIds: string[];
}

/** 包内事项：版本子树内未取消的事项。 */
export interface AlignmentPacketItem {
  id: string;
  name: string;
  status: LifecycleStatus;
  goal: string;
  systemIds: string[];
}

/** 包内记忆：版本或项目范围的条目，保留当前状态。 */
export interface AlignmentPacketMemory {
  id: string;
  kind: MemoryKind;
  text: string;
  status: MemoryStatus;
}

/** 包内未回答问询。 */
export interface AlignmentPacketInquiry {
  id: string;
  question: string;
  options: InquiryOption[];
  blocking: boolean;
}

/**
 * 映射写出规范：子句 1–12 条、key 规则、引用必须来自包内目标。
 * 这是给写映射的人 / Agent 的合同，不是语义判定器。
 */
export interface AlignmentOutputContract {
  schemaVersion: typeof ALIGNMENT_MAP_SCHEMA_VERSION;
  clauses: { min: 1; max: typeof ALIGNMENT_CLAUSE_LIMIT };
  key: {
    pattern: string;
    minLength: 1;
    maxLength: typeof ALIGNMENT_KEY_MAX_LENGTH;
  };
  text: { minLength: 1; maxLength: typeof ALIGNMENT_TEXT_MAX_LENGTH };
  goalIdsPerClause: { min: 0; max: typeof ALIGNMENT_CLAUSE_GOAL_LIMIT };
  supportReason: { minLength: 1; max: typeof ALIGNMENT_SUPPORT_REASON_MAX_LENGTH };
  reason: { minLength: 1; max: typeof ALIGNMENT_REASON_MAX_LENGTH };
  /** 引用必须来自包内目标：只能是 packet.goals 里的 id。 */
  referenceSource: 'packet.goals';
}

/** alignment-packet/v1 固定输出。 */
export interface AlignmentPacket {
  schemaVersion: typeof ALIGNMENT_PACKET_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: AlignmentPacketVersion;
  goals: AlignmentPacketGoal[];
  items: AlignmentPacketItem[];
  memory: AlignmentPacketMemory[];
  inquiries: AlignmentPacketInquiry[];
  outputContract: AlignmentOutputContract;
}

export interface BuildAlignmentPacketOptions {
  /** 由调用方注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
}

/** 版本目标的唯一口径：属于该版本、未取消；与 evaluateVersion 一致。 */
export function alignmentVersionGoals(
  state: ProjectState,
  versionId: string,
): GoalRecord[] {
  return Object.values(state.goals ?? {})
    .filter(
      (goal) =>
        goal.scope === 'version' &&
        goal.versionId === versionId &&
        goal.status !== 'cancelled',
    )
    .sort((left, right) => left.id.localeCompare(right.id));
}

/** 版本解析：id 优先，其次唯一名称；不存在 / 已删除 / 重名都 fail fast。 */
function resolveVersion(state: ProjectState, target: string): VersionRecord {
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, {
      target,
      deleted: true,
    });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (matches.length === 1) return matches[0] as VersionRecord;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
}

function versionTargetOf(state: ProjectState, version: VersionRecord): AlignmentPacketVersion {
  return {
    id: version.id,
    name: version.name,
    delivery: version.description,
    expectation: findExpectation(state, 'version', version.id)?.current ?? null,
  };
}

function outputContract(): AlignmentOutputContract {
  return {
    schemaVersion: ALIGNMENT_MAP_SCHEMA_VERSION,
    clauses: { min: 1, max: ALIGNMENT_CLAUSE_LIMIT },
    key: {
      pattern: ALIGNMENT_KEY_PATTERN.source,
      minLength: 1,
      maxLength: ALIGNMENT_KEY_MAX_LENGTH,
    },
    text: { minLength: 1, maxLength: ALIGNMENT_TEXT_MAX_LENGTH },
    goalIdsPerClause: { min: 0, max: ALIGNMENT_CLAUSE_GOAL_LIMIT },
    supportReason: { minLength: 1, max: ALIGNMENT_SUPPORT_REASON_MAX_LENGTH },
    reason: { minLength: 1, max: ALIGNMENT_REASON_MAX_LENGTH },
    referenceSource: 'packet.goals',
  };
}

/** 版本问询范围：该版本、子树内事项 / 系统、版本目标与项目。 */
function versionInquiryScope(
  state: ProjectState,
  versionId: string,
): (entry: InquiryEntry) => boolean {
  const itemIds = new Set(descendantItemIds(state, versionId));
  const systemIds = new Set<string>();
  for (const id of [versionId, ...itemIds]) {
    for (const systemId of systemIdsOf(state, id)) systemIds.add(systemId);
  }
  const goalIds = new Set(alignmentVersionGoals(state, versionId).map((goal) => goal.id));
  return (entry) =>
    entry.scope === 'project' ||
    (entry.scope === 'version' && entry.scopeId === versionId) ||
    (entry.scope === 'item' && entry.scopeId !== null && itemIds.has(entry.scopeId)) ||
    (entry.scope === 'goal' && entry.scopeId !== null && goalIds.has(entry.scopeId)) ||
    (entry.scope === 'system' && entry.scopeId !== null && systemIds.has(entry.scopeId));
}

/**
 * 构建 alignment-packet/v1 上下文包。
 *
 * 纯函数、只读：
 * - 不修改 state、不产生事件、不改 revision；
 * - 目标只取该版本的非取消目标，事项只取版本子树内未取消事项（上限 200）；
 * - 记忆取版本 / 项目范围（上限 20），问询取范围内未回答条目（上限 20）；
 * - 所有列表固定排序，同一 revision 输出稳定。
 */
export function buildAlignmentPacket(
  state: ProjectState,
  versionId: string,
  options: BuildAlignmentPacketOptions,
): AlignmentPacket {
  const version = resolveVersion(state, versionId);
  const goals = alignmentVersionGoals(state, version.id).map((goal) => ({
    id: goal.id,
    name: goal.name,
    content: goal.content,
    kind: goal.kind,
    status: goal.status,
    itemIds: [...goal.itemIds],
  }));

  const items = descendantItemIds(state, version.id)
    .map((id) => state.items[id])
    .filter(
      (item): item is ItemRecord =>
        item !== undefined && item.deletedAt === null && item.status !== 'cancelled',
    )
    .sort((left, right) => left.id.localeCompare(right.id))
    .slice(0, ALIGNMENT_PACKET_ITEM_LIMIT)
    .map((item) => ({
      id: item.id,
      name: item.name,
      status: item.status,
      goal: item.goal,
      systemIds: systemIdsOf(state, item.id).slice().sort(),
    }));

  const memory = buildProjectMemory(state, {
    generatedAt: options.generatedAt,
    version: version.id,
    status: 'all',
    limit: ALIGNMENT_PACKET_MEMORY_LIMIT,
  }).entries.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    text: entry.text,
    status: entry.status,
  }));

  const inScope = versionInquiryScope(state, version.id);
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const inquiries = buildInquiries(state, {
    generatedAt: options.generatedAt,
    status: 'open',
    limit: Math.max(1, eventCount + 1),
  })
    .entries.filter(inScope)
    .slice(0, ALIGNMENT_PACKET_INQUIRY_LIMIT)
    .map((entry) => ({
      id: entry.id,
      question: entry.question,
      options: entry.options.map((option) => ({ ...option })),
      blocking: entry.blocking,
    }));

  return {
    schemaVersion: ALIGNMENT_PACKET_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    version: versionTargetOf(state, version),
    goals,
    items,
    memory,
    inquiries,
    outputContract: outputContract(),
  };
}

// ---------------------------------------------------------------------------
// 映射输入 alignment-map/v1
// ---------------------------------------------------------------------------

/** 映射文件里的一条子句；语义与 key / 目标归属由命令层校验。 */
export interface AlignmentMapClauseInput {
  key: string;
  text: string;
  goalIds: string[];
  note?: string | null;
}

/** 映射文件里的一条支撑目标。 */
export interface AlignmentMapSupportGoalInput {
  goalId: string;
  reason: string;
}

/**
 * alignment-map/v1 文件：
 * `{ versionId, promise, clauses, supportGoals?, reason }`。
 * CLI 只做结构解析；长度、唯一性、目标归属等语义一律由命令层校验。
 */
export interface AlignmentMap {
  schemaVersion?: typeof ALIGNMENT_MAP_SCHEMA_VERSION;
  versionId: string;
  promise: string;
  clauses: AlignmentMapClauseInput[];
  supportGoals?: AlignmentMapSupportGoalInput[];
  reason: string;
}

// ---------------------------------------------------------------------------
// 对账投影 alignment/v1
// ---------------------------------------------------------------------------

/** 对账状态：没有记录 / 记录仍对应当前事实 / 记录已过期。 */
export type AlignmentStatus = 'missing' | 'current' | 'stale';

/** 过期原因；数组顺序固定为这里声明的顺序。 */
export const ALIGNMENT_STALE_REASONS = [
  'promise_changed',
  'goal_added',
  'goal_removed',
] as const;

export type AlignmentStaleReason = (typeof ALIGNMENT_STALE_REASONS)[number];

/** 被引用目标的当前事实；不存在时 name / status 为 null，绝不猜。 */
export interface AlignmentGoalFact {
  id: string;
  name: string | null;
  status: LifecycleStatus | null;
  exists: boolean;
  cancelled: boolean;
}

/** 一条子句的当前视图：goals 是读时解析的现状，covered 只看是否存在且非取消。 */
export interface AlignmentClauseView {
  key: string;
  text: string;
  goalIds: string[];
  goals: AlignmentGoalFact[];
  /** 原始事实：至少一个引用目标仍存在且非取消。 */
  covered: boolean;
  /**
   * 是否已解释：已覆盖，或有有效的范围决定。
   * 绝不表示需求已验证，也不把未覆盖写成已覆盖。
   */
  explained: boolean;
  /** 有效的范围决定；没有时为 null。 */
  decision: AlignmentDecisionView | null;
  /** 最新但已失效的范围决定；没有时为 null。 */
  invalidDecision: AlignmentDecisionView | null;
  note: string | null;
}

/** 支撑目标的当前视图；目标不存在时 status 为 null。 */
export interface AlignmentSupportGoalView {
  goalId: string;
  reason: string;
  status: LifecycleStatus | null;
  exists: boolean;
}

/** 决定失效原因：目标已不在当前事实中，或目标快照已变化。 */
export type AlignmentDecisionInvalidReason = 'target_missing' | 'snapshot_changed';

/**
 * 范围决定视图：附在事实上，不修改事实。
 *
 * valid=false 时 invalidReason 说明为什么不再适用；绝不静默继承旧决定。
 */
export interface AlignmentDecisionView {
  decisionId: string;
  targetKind: ScopeTargetKind;
  targetId: string;
  targetSnapshot: string;
  resolution: ScopeResolution;
  reason: string;
  valid: boolean;
  invalidReason: AlignmentDecisionInvalidReason | null;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
}

/** 版本目标的当前视图：mapped 是原始事实，explained 只附加决定语义。 */
export interface AlignmentGoalView {
  id: string;
  name: string;
  status: LifecycleStatus;
  kind: GoalKind;
  mapped: boolean;
  explained: boolean;
  decision: AlignmentDecisionView | null;
  invalidDecision: AlignmentDecisionView | null;
}

/**
 * 版本内非取消但未被任何子句 / 支撑目标引用的目标。
 *
 * 即使 explained=true 也仍然列出：决定只解释漂移，不把目标写成已映射。
 */
export interface AlignmentUnmappedGoal {
  id: string;
  name: string;
  status: LifecycleStatus;
  kind: GoalKind;
  explained: boolean;
  decision: AlignmentDecisionView | null;
  invalidDecision: AlignmentDecisionView | null;
}

/** 原始漂移种类：未覆盖子句 / 未映射目标。 */
export type AlignmentDriftKind = 'uncovered_clause' | 'unmapped_goal';

/** 一条原始漂移及决定是否解释它；explained 不改变 kind / 事实。 */
export interface AlignmentDrift {
  kind: AlignmentDriftKind;
  targetKind: ScopeTargetKind;
  targetId: string;
  snapshot: string;
  /** 有有效的范围决定解释；原始事实仍是未覆盖 / 未映射。 */
  explained: boolean;
  decision: AlignmentDecisionView | null;
  invalidDecision: AlignmentDecisionView | null;
}

/**
 * 一条对账记录：事件 payload + 事件元信息。
 * 旧 payload 缺失的字段为 null；supportGoals 缺失时为空数组。
 */
export interface AlignmentRecord {
  alignmentId: string;
  versionId: string;
  promise: string | null;
  clauses: AlignmentClauseRecord[];
  supportGoals: AlignmentSupportGoalRecord[];
  reason: string | null;
  reviewedRevision: number | null;
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

export interface AlignmentCounts {
  /** 记录里的子句数。 */
  clauses: number;
  /** 原始事实：至少一个引用目标存在且非取消。 */
  covered: number;
  uncovered: number;
  /** uncovered 中被有效决定解释的数量（uncovered = explainedClauses + unexplainedClauses）。 */
  explainedClauses: number;
  unexplainedClauses: number;
  /** 当前版本目标中被引用的数量（mappedGoals + unmappedGoals = 当前目标数）。 */
  mappedGoals: number;
  unmappedGoals: number;
  /** unmapped 中被有效决定解释的数量（unmappedGoals = explainedGoals + unexplainedGoals）。 */
  explainedGoals: number;
  unexplainedGoals: number;
  supportGoals: number;
  /** 每个目标最新一条有效决定的数量。 */
  decisions: number;
  /** 最新但已失效的决定数量（不静默套用）。 */
  invalidDecisions: number;
  /** 未解释漂移数（未覆盖子句 + 未映射目标）。 */
  drift: number;
}

/**
 * 有效范围：对账原始事实 + 范围决定。
 *
 * alignment / brief / inbox 三个消费面都从这里取数，不各自重算匹配规则。
 * 事实字段（covered / mapped / unmappedGoals）保持原样，决定只解释、不覆盖。
 */
export interface EffectiveScope {
  version: AlignmentPacketVersion;
  status: AlignmentStatus;
  staleReasons: AlignmentStaleReason[];
  clauses: AlignmentClauseView[];
  /** 当前版本全部非取消目标：mapped 是事实，explained 只是附加语义。 */
  goals: AlignmentGoalView[];
  /** goals 中未映射的子集；explained=true 的条目也保留。 */
  unmappedGoals: AlignmentUnmappedGoal[];
  supportGoals: AlignmentSupportGoalView[];
  /** 原始漂移，固定顺序先子句（按 key）后目标（按 id）。 */
  drift: AlignmentDrift[];
  /** 每个目标最新一条有效决定，固定按目标种类 / id 排序。 */
  decisions: AlignmentDecisionView[];
  /** 每个目标最新一条但已失效的决定。 */
  invalidDecisions: AlignmentDecisionView[];
  counts: AlignmentCounts;
  latest: AlignmentRecord | null;
}

/** alignment/v1 固定输出。 */
export interface Alignment {
  schemaVersion: typeof ALIGNMENT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: AlignmentPacketVersion;
  status: AlignmentStatus;
  staleReasons: AlignmentStaleReason[];
  clauses: AlignmentClauseView[];
  unmappedGoals: AlignmentUnmappedGoal[];
  supportGoals: AlignmentSupportGoalView[];
  counts: AlignmentCounts;
  latest: AlignmentRecord | null;
}

export interface BuildAlignmentOptions {
  /** 由调用方注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nonEmptyTextOf(value: unknown): string | null {
  const text = textOf(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function integerOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function clauseOf(value: unknown): AlignmentClauseRecord | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const key = nonEmptyTextOf(record['key']);
  const text = textOf(record['text']);
  if (key === null || text === null) return null;
  if (!Array.isArray(record['goalIds'])) return null;
  const goalIds: string[] = [];
  for (const entry of record['goalIds']) {
    const goalId = nonEmptyTextOf(entry);
    if (goalId === null) return null;
    goalIds.push(goalId);
  }
  const rawNote = record['note'];
  const note = rawNote === undefined || rawNote === null ? null : textOf(rawNote);
  if (rawNote !== undefined && rawNote !== null && note === null) return null;
  return { key, text, goalIds, note };
}

function supportGoalOf(value: unknown): AlignmentSupportGoalRecord | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const goalId = nonEmptyTextOf(record['goalId']);
  const reason = textOf(record['reason']);
  if (goalId === null || reason === null) return null;
  return { goalId, reason };
}

/**
 * 解析单条 alignment.recorded；不是该类型或关键字段损坏时返回 null（整条跳过）。
 *
 * 旧 payload 容错：note 缺失为 null，supportGoals 缺失为空数组；
 * 其余关键字段缺失视为坏 payload，不伪造默认值。
 */
export function alignmentRecordOfEvent(event: DomainEvent): AlignmentRecord | null {
  if (event.type !== ALIGNMENT_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const alignmentId = nonEmptyTextOf(payload['alignmentId']);
  const versionId = nonEmptyTextOf(payload['versionId']);
  if (alignmentId === null || versionId === null) return null;

  const promise = textOf(payload['promise']);
  const reason = textOf(payload['reason']);
  const reviewedRevision = integerOf(payload['reviewedRevision']);

  if (!Array.isArray(payload['clauses'])) return null;
  const clauses: AlignmentClauseRecord[] = [];
  for (const entry of payload['clauses']) {
    const clause = clauseOf(entry);
    if (clause === null) return null;
    clauses.push(clause);
  }

  const rawSupport = payload['supportGoals'];
  const supportGoals: AlignmentSupportGoalRecord[] = [];
  if (rawSupport !== undefined && rawSupport !== null) {
    if (!Array.isArray(rawSupport)) return null;
    for (const entry of rawSupport) {
      const support = supportGoalOf(entry);
      if (support === null) return null;
      supportGoals.push(support);
    }
  }

  return {
    alignmentId,
    versionId,
    promise,
    clauses,
    supportGoals,
    reason,
    reviewedRevision,
    projectId: event.projectId,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

interface IndexedAlignmentRecord {
  record: AlignmentRecord;
  index: number;
}

/** 全部有效对账记录，最新的在前；同 revision 保持事件流倒序。 */
function projectAlignmentRecords(state: ProjectState): IndexedAlignmentRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const records: IndexedAlignmentRecord[] = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = alignmentRecordOfEvent(event);
    if (record !== null) records.push({ record, index });
  });
  records.sort(
    (left, right) =>
      right.record.projectRevision - left.record.projectRevision || right.index - left.index,
  );
  return records;
}

/** 指定版本的最新有效对账记录；没有返回 null。 */
export function latestAlignment(
  state: ProjectState,
  versionId: string,
): AlignmentRecord | null {
  return (
    projectAlignmentRecords(state).find((entry) => entry.record.versionId === versionId)
      ?.record ?? null
  );
}

function referencedGoalIds(record: AlignmentRecord): Set<string> {
  const ids = new Set<string>();
  for (const clause of record.clauses) {
    for (const goalId of clause.goalIds) ids.add(goalId);
  }
  for (const support of record.supportGoals) ids.add(support.goalId);
  return ids;
}

function goalFactOf(state: ProjectState, goalId: string): AlignmentGoalFact {
  const goal = state.goals?.[goalId];
  if (goal === undefined) {
    return { id: goalId, name: null, status: null, exists: false, cancelled: false };
  }
  return {
    id: goalId,
    name: goal.name,
    status: goal.status,
    exists: true,
    cancelled: goal.status === 'cancelled',
  };
}

/** 过期原因：固定顺序，集合差只描述事实，不判断映射意图。 */
function staleReasonsOf(
  state: ProjectState,
  version: VersionRecord,
  latest: AlignmentRecord | null,
): AlignmentStaleReason[] {
  if (latest === null) return [];
  const reasons: AlignmentStaleReason[] = [];
  if (latest.promise === null || latest.promise.trim() !== version.description.trim()) {
    reasons.push('promise_changed');
  }
  const current = alignmentVersionGoals(state, version.id);
  const currentIds = new Set(current.map((goal) => goal.id));
  const referenced = referencedGoalIds(latest);
  if (current.some((goal) => !referenced.has(goal.id))) reasons.push('goal_added');
  if ([...referenced].some((goalId) => !currentIds.has(goalId))) reasons.push('goal_removed');
  return reasons;
}

const ALIGNMENT_SCOPE_RESOLUTIONS: readonly ScopeResolution[] = [
  'keep',
  'drop',
  'add',
  'defer',
  'replan',
];

function scopeTargetKindOf(value: unknown): ScopeTargetKind | null {
  return value === 'clause' || value === 'goal' ? value : null;
}

function scopeResolutionOf(value: unknown): ScopeResolution | null {
  return typeof value === 'string' &&
    (ALIGNMENT_SCOPE_RESOLUTIONS as readonly string[]).includes(value)
    ? (value as ScopeResolution)
    : null;
}

/** scope.changed 的最小读回结构：只保留决定本身与事件锚点。 */
interface AlignmentDecisionRecord {
  decisionId: string;
  versionId: string;
  targetKind: ScopeTargetKind;
  targetId: string;
  targetSnapshot: string;
  resolution: ScopeResolution;
  reason: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
}

/**
 * 解析单条 scope.changed；关键字段损坏时返回 null（整条跳过）。
 * 与 scope/v1 同口径，不伪造默认值。
 */
function decisionRecordOfEvent(event: DomainEvent): AlignmentDecisionRecord | null {
  if (event.type !== 'scope.changed') return null;
  const payload = event.payload ?? {};
  const decisionId = nonEmptyTextOf(payload['decisionId']);
  const versionId = nonEmptyTextOf(payload['versionId']);
  const targetKind = scopeTargetKindOf(payload['targetKind']);
  const targetId = nonEmptyTextOf(payload['targetId']);
  const targetSnapshot = nonEmptyTextOf(payload['targetSnapshot']);
  const resolution = scopeResolutionOf(payload['resolution']);
  const reason = nonEmptyTextOf(payload['reason']);
  if (
    decisionId === null ||
    versionId === null ||
    targetKind === null ||
    targetId === null ||
    targetSnapshot === null ||
    resolution === null ||
    reason === null
  ) {
    return null;
  }
  return {
    decisionId,
    versionId,
    targetKind,
    targetId,
    targetSnapshot,
    resolution,
    reason,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
  };
}

function decisionKey(
  record: Pick<AlignmentDecisionRecord, 'targetKind' | 'targetId'>,
): string {
  return `${record.targetKind}\u0000${record.targetId}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function decisionTargetOrder(kind: ScopeTargetKind): number {
  return kind === 'clause' ? 0 : 1;
}

/**
 * 指定版本每个目标的最新一条决定：revision 倒序取第一条，不静默回退旧决定。
 * 输出固定先子句后目标、同类按 id。
 */
function latestDecisionRecordsOfVersion(
  state: ProjectState,
  versionId: string,
): AlignmentDecisionRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const indexed: Array<{ record: AlignmentDecisionRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = decisionRecordOfEvent(event);
    if (record === null || record.versionId !== versionId) return;
    indexed.push({ record, index });
  });
  indexed.sort(
    (left, right) =>
      right.record.projectRevision - left.record.projectRevision || right.index - left.index,
  );
  const seen = new Set<string>();
  const result: AlignmentDecisionRecord[] = [];
  for (const entry of indexed) {
    const key = decisionKey(entry.record);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry.record);
  }
  return result.sort(
    (left, right) =>
      decisionTargetOrder(left.targetKind) - decisionTargetOrder(right.targetKind) ||
      compareText(left.targetId, right.targetId),
  );
}

/** 决定是否仍对应当前事实：目标消失或快照变化都显式失效。 */
function decisionInvalidReasonOf(
  state: ProjectState,
  versionId: string,
  latest: AlignmentRecord | null,
  record: AlignmentDecisionRecord,
): AlignmentDecisionInvalidReason | null {
  if (record.targetKind === 'clause') {
    const clause = latest?.clauses.find((entry) => entry.key === record.targetId);
    if (clause === undefined) return 'target_missing';
    if (clause.text !== record.targetSnapshot) return 'snapshot_changed';
    return null;
  }
  const goal = state.goals?.[record.targetId];
  if (
    goal === undefined ||
    goal.scope !== 'version' ||
    goal.versionId !== versionId ||
    goal.status === 'cancelled'
  ) {
    return 'target_missing';
  }
  if (goal.name !== record.targetSnapshot) return 'snapshot_changed';
  return null;
}

function decisionViewOf(
  record: AlignmentDecisionRecord,
  invalidReason: AlignmentDecisionInvalidReason | null,
): AlignmentDecisionView {
  return {
    decisionId: record.decisionId,
    targetKind: record.targetKind,
    targetId: record.targetId,
    targetSnapshot: record.targetSnapshot,
    resolution: record.resolution,
    reason: record.reason,
    valid: invalidReason === null,
    invalidReason,
    eventId: record.eventId,
    projectRevision: record.projectRevision,
    recordedAt: record.recordedAt,
  };
}

/**
 * 构建有效范围：alignment / brief / inbox 共用的唯一口径。
 *
 * 纯函数、只读：
 * - 只读本项目事件流与当前目标状态，不修改 state、不产生事件；
 * - 事实字段保持原样：covered / mapped / unmappedGoals 不被决定改写；
 * - 有效决定只标记 explained 并附 decision；失效决定附 invalidDecision，绝不套用；
 * - 漂移固定先子句（按 key）后目标（按 id），同一 revision 输出稳定。
 */
export function effectiveScope(
  state: ProjectState,
  versionId: string,
  options: BuildAlignmentOptions,
): EffectiveScope {
  const version = resolveVersion(state, versionId);
  const latest = latestAlignment(state, version.id);
  const staleReasons = staleReasonsOf(state, version, latest);

  const decisionViews = latestDecisionRecordsOfVersion(state, version.id).map((record) =>
    decisionViewOf(record, decisionInvalidReasonOf(state, version.id, latest, record)),
  );
  const byTarget = new Map<string, AlignmentDecisionView>();
  for (const view of decisionViews) byTarget.set(decisionKey(view), view);

  const decisionFor = (targetKind: ScopeTargetKind, targetId: string) => {
    const view = byTarget.get(decisionKey({ targetKind, targetId })) ?? null;
    return {
      decision: view !== null && view.valid ? view : null,
      invalidDecision: view !== null && !view.valid ? view : null,
    };
  };

  const clauses: AlignmentClauseView[] =
    latest === null
      ? []
      : latest.clauses
          .map((clause) => {
            const goals = clause.goalIds.map((goalId) => goalFactOf(state, goalId));
            const covered = goals.some((goal) => goal.exists && !goal.cancelled);
            const { decision, invalidDecision } = decisionFor('clause', clause.key);
            return {
              key: clause.key,
              text: clause.text,
              goalIds: [...clause.goalIds],
              goals,
              covered,
              explained: covered || decision !== null,
              decision,
              invalidDecision,
              note: clause.note,
            };
          })
          .sort((left, right) => compareText(left.key, right.key));

  const referenced = latest === null ? new Set<string>() : referencedGoalIds(latest);
  const goals: AlignmentGoalView[] = alignmentVersionGoals(state, version.id).map((goal) => {
    const mapped = referenced.has(goal.id);
    const { decision, invalidDecision } = decisionFor('goal', goal.id);
    return {
      id: goal.id,
      name: goal.name,
      status: goal.status,
      kind: goal.kind,
      mapped,
      explained: mapped || decision !== null,
      decision,
      invalidDecision,
    };
  });

  const unmappedGoals: AlignmentUnmappedGoal[] = goals
    .filter((goal) => !goal.mapped)
    .map((goal) => ({
      id: goal.id,
      name: goal.name,
      status: goal.status,
      kind: goal.kind,
      explained: goal.explained,
      decision: goal.decision,
      invalidDecision: goal.invalidDecision,
    }));

  const supportGoals: AlignmentSupportGoalView[] =
    latest === null
      ? []
      : latest.supportGoals.map((support) => {
          const goal = state.goals?.[support.goalId];
          return {
            goalId: support.goalId,
            reason: support.reason,
            status: goal?.status ?? null,
            exists: goal !== undefined,
          };
        });

  const drift: AlignmentDrift[] = [];
  for (const clause of clauses) {
    if (clause.covered) continue;
    drift.push({
      kind: 'uncovered_clause',
      targetKind: 'clause',
      targetId: clause.key,
      snapshot: clause.text,
      explained: clause.decision !== null,
      decision: clause.decision,
      invalidDecision: clause.invalidDecision,
    });
  }
  for (const goal of goals) {
    if (goal.mapped) continue;
    drift.push({
      kind: 'unmapped_goal',
      targetKind: 'goal',
      targetId: goal.id,
      snapshot: goal.name,
      explained: goal.decision !== null,
      decision: goal.decision,
      invalidDecision: goal.invalidDecision,
    });
  }

  const covered = clauses.filter((clause) => clause.covered).length;
  const explainedClauses = clauses.filter(
    (clause) => !clause.covered && clause.decision !== null,
  ).length;
  const mappedGoals = goals.filter((goal) => goal.mapped).length;
  const explainedGoals = goals.filter((goal) => !goal.mapped && goal.decision !== null).length;
  const decisions = decisionViews.filter((view) => view.valid);
  const invalidDecisions = decisionViews.filter((view) => !view.valid);
  const counts: AlignmentCounts = {
    clauses: clauses.length,
    covered,
    uncovered: clauses.length - covered,
    explainedClauses,
    unexplainedClauses: clauses.length - covered - explainedClauses,
    mappedGoals,
    unmappedGoals: goals.length - mappedGoals,
    explainedGoals,
    unexplainedGoals: goals.length - mappedGoals - explainedGoals,
    supportGoals: supportGoals.length,
    decisions: decisions.length,
    invalidDecisions: invalidDecisions.length,
    drift: drift.filter((entry) => !entry.explained).length,
  };

  return {
    version: versionTargetOf(state, version),
    status: latest === null ? 'missing' : staleReasons.length === 0 ? 'current' : 'stale',
    staleReasons,
    clauses,
    goals,
    unmappedGoals,
    supportGoals,
    drift,
    decisions,
    invalidDecisions,
    counts,
    latest,
  };
}

/**
 * 构建 alignment/v1 对账投影。
 *
 * 纯函数、只读：
 * - 只读本项目事件流与当前目标状态，不修改 state、不产生事件；
 * - 坏 payload 跳过，旧 payload 缺失字段保持 null / 空数组；
 * - covered 只表示至少一个引用目标仍存在且非取消，不证明映射语义正确；
 * - explained 只附加范围决定的解释，绝不把未覆盖写成已覆盖；
 * - unmappedGoals 只列版本内非取消目标，固定按 id 排序。
 */
export function buildAlignment(
  state: ProjectState,
  versionId: string,
  options: BuildAlignmentOptions,
): Alignment {
  const effective = effectiveScope(state, versionId, options);
  return {
    schemaVersion: ALIGNMENT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    version: effective.version,
    status: effective.status,
    staleReasons: effective.staleReasons,
    clauses: effective.clauses,
    unmappedGoals: effective.unmappedGoals,
    supportGoals: effective.supportGoals,
    counts: effective.counts,
    latest: effective.latest,
  };
}

// ---------------------------------------------------------------------------
// 对账修复骨架：缺口 → 可审查命令
// ---------------------------------------------------------------------------

/** 修复骨架里目标名称的最大长度；与命令层 validateName 的上限一致。 */
export const ALIGNMENT_REPAIR_NAME_MAX_LENGTH = 200;

const ALIGNMENT_REPAIR_TODO_PREFIX = 'TODO: ';

function repairGoalName(text: string, key: string): string {
  const trimmed = text.trim();
  const base = trimmed.length === 0 ? `子句 ${key}` : trimmed;
  return base.slice(0, ALIGNMENT_REPAIR_NAME_MAX_LENGTH);
}

/**
 * 从对账缺口生成修复骨架（Command[]）。
 *
 * 只读、规则固定且保守：
 * - status=stale 时返回空数组：过期映射上只提示重新对账，不生成任何命令；
 * - 每个 uncovered 子句生成一个 create_goal：名称取子句文本（截断到 200），
 *   内容以 TODO 开头并说明承诺子句，scope=version、versionId 必填、kind=implementation；
 * - 每个 unmapped 目标生成一条 update_goal：只在 content 末尾追加 TODO，
 *   不删除原内容、不改状态；目标使用真实 id；
 * - 没有缺口时返回空数组，不编造命令；
 * - 绝不生成 complete_node / cancel_node / delete_node / delete_goal；
 * - 生成后立即 simulatePlan 预演，失败时抛错，不返回半成品。
 *
 * 纯函数：不写回 state、不产生事件；同一输入输出完全一致。
 */
export function draftAlignmentRepair(state: ProjectState, versionId: string): Command[] {
  const alignment = buildAlignment(state, versionId, {
    generatedAt: state.project.updatedAt,
  });
  const version = resolveVersion(state, versionId);
  if (alignment.status === 'stale') return [];

  const commands: Command[] = [];
  for (const clause of alignment.clauses) {
    // 已解释的漂移不再生成修复命令：决定已经说明它是有意的范围调整。
    if (clause.covered || clause.explained) continue;
    commands.push({
      type: 'create_goal',
      scope: 'version',
      versionId: version.id,
      name: repairGoalName(clause.text, clause.key),
      content:
        `${ALIGNMENT_REPAIR_TODO_PREFIX}补齐承诺子句「${clause.text}」的服务目标；` +
        '确认目标内容与验收方式后再应用',
      kind: 'implementation',
    });
  }

  const clauseKeys = alignment.clauses.map((clause) => clause.key).join(', ');
  for (const goal of alignment.unmappedGoals) {
    if (goal.explained) continue;
    const record = state.goals?.[goal.id];
    if (record === undefined) continue;
    const todo = `${ALIGNMENT_REPAIR_TODO_PREFIX}确认是否服务承诺：${clauseKeys}`;
    const content = record.content.trimEnd();
    commands.push({
      type: 'update_goal',
      goalId: record.id,
      patch: {
        content: content.length === 0 ? todo : `${content} ${todo}`,
      },
    });
  }

  const simulation = simulatePlan(
    state,
    commands,
    createSystemContext({
      ids: createSequentialIds(),
      clock: () => state.project.updatedAt,
      actor: { id: 'alignment-repair', type: 'agent' },
    }),
  );
  if (!simulation.ok) {
    const failure = simulation.failure!;
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `对账修复骨架预演失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`,
      { versionId: version.id, failure },
    );
  }
  return commands;
}
