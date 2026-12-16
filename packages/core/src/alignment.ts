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
  covered: boolean;
  note: string | null;
}

/** 支撑目标的当前视图；目标不存在时 status 为 null。 */
export interface AlignmentSupportGoalView {
  goalId: string;
  reason: string;
  status: LifecycleStatus | null;
  exists: boolean;
}

/** 版本内非取消但未被任何子句 / 支撑目标引用的目标。 */
export interface AlignmentUnmappedGoal {
  id: string;
  name: string;
  status: LifecycleStatus;
  kind: GoalKind;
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
  covered: number;
  uncovered: number;
  /** 当前版本目标中被引用的数量（mappedGoals + unmappedGoals = 当前目标数）。 */
  mappedGoals: number;
  unmappedGoals: number;
  supportGoals: number;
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

/**
 * 构建 alignment/v1 对账投影。
 *
 * 纯函数、只读：
 * - 只读本项目事件流与当前目标状态，不修改 state、不产生事件；
 * - 坏 payload 跳过，旧 payload 缺失字段保持 null / 空数组；
 * - covered 只表示至少一个引用目标仍存在且非取消，不证明映射语义正确；
 * - unmappedGoals 只列版本内非取消目标，固定按 id 排序。
 */
export function buildAlignment(
  state: ProjectState,
  versionId: string,
  options: BuildAlignmentOptions,
): Alignment {
  const version = resolveVersion(state, versionId);
  const latest = latestAlignment(state, version.id);
  const staleReasons = staleReasonsOf(state, version, latest);

  const clauses: AlignmentClauseView[] =
    latest === null
      ? []
      : latest.clauses.map((clause) => {
          const goals = clause.goalIds.map((goalId) => goalFactOf(state, goalId));
          return {
            key: clause.key,
            text: clause.text,
            goalIds: [...clause.goalIds],
            goals,
            covered: goals.some((goal) => goal.exists && !goal.cancelled),
            note: clause.note,
          };
        });

  const referenced = latest === null ? new Set<string>() : referencedGoalIds(latest);
  const current = alignmentVersionGoals(state, version.id);
  const unmappedGoals: AlignmentUnmappedGoal[] = current
    .filter((goal) => !referenced.has(goal.id))
    .map((goal) => ({
      id: goal.id,
      name: goal.name,
      status: goal.status,
      kind: goal.kind,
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

  const covered = clauses.filter((clause) => clause.covered).length;
  const counts: AlignmentCounts = {
    clauses: clauses.length,
    covered,
    uncovered: clauses.length - covered,
    mappedGoals: current.filter((goal) => referenced.has(goal.id)).length,
    unmappedGoals: unmappedGoals.length,
    supportGoals: supportGoals.length,
  };

  return {
    schemaVersion: ALIGNMENT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    version: versionTargetOf(state, version),
    status:
      latest === null ? 'missing' : staleReasons.length === 0 ? 'current' : 'stale',
    staleReasons,
    clauses,
    unmappedGoals,
    supportGoals,
    counts,
    latest,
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
    if (clause.covered) continue;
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
