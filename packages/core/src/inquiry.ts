/**
 * 问询协议 inquiry/v1：把 inquiry.recorded / inquiry.answered 投影成
 * 可引用、可回答、可读回的事实。
 *
 * 不新增存储、不修改任何实体：
 * - 问询只来自事件流，不复制到实体表；
 * - 回答只追加事实，同一问询只回答一次；回答不等于事项完成，也不是门禁；
 * - 固定字段与排序，同一 revision 输出稳定；
 * - 坏 payload 跳过，不伪造默认值，也不抛错。
 */
import { DomainError } from './errors.js';
import type { DomainEvent, InquiryScope, ProjectState } from './types.js';

/** 问询投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const INQUIRY_SCHEMA_VERSION = 'inquiry/v1' as const;

/** inquiry.recorded 事件类型；与 DomainEventType 保持一致。 */
export const INQUIRY_RECORDED_EVENT_TYPE = 'inquiry.recorded' as const;

/** inquiry.answered 事件类型；与 DomainEventType 保持一致。 */
export const INQUIRY_ANSWERED_EVENT_TYPE = 'inquiry.answered' as const;

/** 合法范围；顺序即展示顺序。 */
export const INQUIRY_SCOPES: readonly InquiryScope[] = [
  'project',
  'version',
  'goal',
  'item',
  'system',
];

/** 问题去空白后的长度上限；命令层与 schema 共用同一口径。 */
export const INQUIRY_QUESTION_MAX_LENGTH = 2000;

/** 选项条数上限（至少 1 条）。 */
export const INQUIRY_OPTION_LIMIT = 5;

/** 选项标签去空白后的长度上限。 */
export const INQUIRY_OPTION_LABEL_MAX_LENGTH = 200;

/** 选项取舍（tradeoff）去空白后的长度上限。 */
export const INQUIRY_OPTION_TRADEOFF_MAX_LENGTH = 500;

/** 自由回答文本去空白后的长度上限。 */
export const INQUIRY_ANSWER_TEXT_MAX_LENGTH = 2000;

/** 回答原因去空白后的长度上限。 */
export const INQUIRY_REASON_MAX_LENGTH = 2000;

/** 列表默认上限：问询会变成噪音，超出时截断并置 truncated。 */
export const INQUIRY_ENTRY_LIMIT = 200;

/** 问询当前状态：未回答 / 已回答。 */
export type InquiryStatus = 'open' | 'answered';

/** 状态过滤：all 表示不过滤。 */
export type InquiryStatusFilter = InquiryStatus | 'all';

/** 一条选项：标签 + 可选取舍。 */
export interface InquiryOption {
  label: string;
  tradeoff: string | null;
}

/** 一条回答事实：选项下标与标签、自由文本、原因与回答者。 */
export interface InquiryAnswer {
  optionIndex: number | null;
  /** 由选项表派生；没有选择或下标失效时为 null。 */
  optionLabel: string | null;
  text: string | null;
  reason: string;
  answeredBy: string;
  answeredRevision: number;
  answeredAt: string;
}

/**
 * 一条问询：来自 inquiry.recorded，回答来自首条有效 inquiry.answered。
 * 不进入事实表，也不参与任何门禁。
 */
export interface InquiryEntry {
  id: string;
  status: InquiryStatus;
  blocking: boolean;
  scope: InquiryScope;
  scopeId: string | null;
  /** 读时解析的作用范围名称；解析不到为 null。 */
  scopeName: string | null;
  question: string;
  options: InquiryOption[];
  recommendationIndex: number | null;
  askedBy: string;
  askedRevision: number;
  askedAt: string;
  /** 距生成时刻的天数；未注入 generatedAt 或时间无法解析时为 null。 */
  age: number | null;
  answer: InquiryAnswer | null;
  /** 范围实体已删除或不存在；project 范围恒为 false。 */
  staleScope: boolean;
}

export interface InquiryCounts {
  open: number;
  /** 仍开放且 blocking 的问询数；已回答的不再计入。 */
  blocking: number;
  answered: number;
}

/** inquiry/v1 固定输出。 */
export interface InquiryBoard {
  schemaVersion: typeof INQUIRY_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  counts: InquiryCounts;
  entries: InquiryEntry[];
  /** 过滤后的条目超过上限。 */
  truncated: boolean;
}

export interface BuildInquiryOptions {
  /** 计算 age 的参照时刻；不注入时 age 为 null（纯函数不读系统时钟）。 */
  generatedAt?: string;
  /** 状态过滤；默认 all。 */
  status?: InquiryStatusFilter;
  /** 条目上限；必须是正整数，默认 INQUIRY_ENTRY_LIMIT。 */
  limit?: number;
}

const DAY_MS = 86_400_000;

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nonEmptyTextOf(value: unknown): string | null {
  const text = textOf(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function scopeOf(value: unknown): InquiryScope | null {
  return INQUIRY_SCOPES.includes(value as InquiryScope) ? (value as InquiryScope) : null;
}

/** 0 基下标：必须是整数且落在 [0, length)；否则 null，不猜测。 */
function indexOf(value: unknown, length: number): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < length
    ? value
    : null;
}

function optionOf(value: unknown): InquiryOption | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const label = nonEmptyTextOf(record['label']);
  if (label === null) return null;
  return { label, tradeoff: nonEmptyTextOf(record['tradeoff']) };
}

/** 选项数组：逐条解析，坏条目跳过；缺失或非数组时为空数组。 */
function optionsOf(value: unknown): InquiryOption[] {
  if (!Array.isArray(value)) return [];
  const options: InquiryOption[] = [];
  for (const entry of value) {
    const option = optionOf(entry);
    if (option !== null) options.push(option);
  }
  return options;
}

interface RecordedInquiry {
  inquiryId: string;
  scope: InquiryScope;
  scopeId: string | null;
  question: string;
  options: InquiryOption[];
  recommendationIndex: number | null;
  blocking: boolean;
}

/**
 * 解析单条 inquiry.recorded。
 *
 * 必要字段（id / scope / question）缺失或非法时返回 null，整条跳过；
 * 可选字段缺失时保持 null / false，不伪造合法下标或范围名称。
 */
function recordedOfEvent(event: DomainEvent): RecordedInquiry | null {
  if (event.type !== INQUIRY_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const inquiryId = nonEmptyTextOf(payload['inquiryId']);
  if (inquiryId === null) return null;
  const scope = scopeOf(payload['scope']);
  if (scope === null) return null;
  const question = nonEmptyTextOf(payload['question']);
  if (question === null) return null;
  const options = optionsOf(payload['options']);
  return {
    inquiryId,
    scope,
    scopeId: scope === 'project' ? null : nonEmptyTextOf(payload['scopeId']),
    question,
    options,
    recommendationIndex: indexOf(payload['recommendationIndex'], options.length),
    blocking: payload['blocking'] === true,
  };
}

/** 解析单条回答；问询不匹配、关键字段缺失或下标越界时返回 null（整条跳过）。 */
function answerOfEvent(event: DomainEvent, inquiry: InquiryEntry): InquiryAnswer | null {
  if (event.type !== INQUIRY_ANSWERED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  if (nonEmptyTextOf(payload['inquiryId']) !== inquiry.id) return null;
  const reason = nonEmptyTextOf(payload['reason']);
  if (reason === null) return null;
  const rawOption = payload['optionIndex'];
  const optionIndex = indexOf(rawOption, inquiry.options.length);
  // 提供了下标但不合法：坏 payload，跳过而不是猜一个选项。
  if (rawOption !== undefined && rawOption !== null && optionIndex === null) return null;
  const text = nonEmptyTextOf(payload['text']);
  if (optionIndex === null && text === null) return null;
  return {
    optionIndex,
    optionLabel:
      optionIndex === null ? null : (inquiry.options[optionIndex]?.label ?? null),
    text,
    reason,
    answeredBy: event.actorId,
    answeredRevision: event.projectRevision,
    answeredAt: event.occurredAt,
  };
}

/** 范围实体：名称读时解析；删除或缺失标记为 stale，不伪造名称。 */
function scopeFact(
  state: ProjectState,
  scope: InquiryScope,
  scopeId: string | null,
): { scopeName: string | null; staleScope: boolean } {
  if (scope === 'project') return { scopeName: state.project.name, staleScope: false };
  if (scopeId === null) return { scopeName: null, staleScope: true };
  if (scope === 'item') {
    const item = state.items[scopeId];
    return item === undefined
      ? { scopeName: null, staleScope: true }
      : { scopeName: item.name, staleScope: item.deletedAt !== null };
  }
  if (scope === 'system') {
    const system = state.systems[scopeId];
    return system === undefined
      ? { scopeName: null, staleScope: true }
      : { scopeName: system.name, staleScope: system.deletedAt !== null };
  }
  if (scope === 'version') {
    const version = state.versions[scopeId];
    return version === undefined
      ? { scopeName: null, staleScope: true }
      : { scopeName: version.name, staleScope: version.deletedAt !== null };
  }
  const goal = state.goals?.[scopeId];
  return goal === undefined
    ? { scopeName: null, staleScope: true }
    : { scopeName: goal.name, staleScope: false };
}

/** 年龄：提出时刻到生成时刻的天数；任一时刻无法解析时 null，绝不按 0 天兜底。 */
function ageDaysOf(since: string, generatedAt: string | undefined): number | null {
  if (generatedAt === undefined) return null;
  const then = Date.parse(since);
  const now = Date.parse(generatedAt);
  if (Number.isNaN(then) || Number.isNaN(now)) return null;
  return Math.max(0, Math.floor((now - then) / DAY_MS));
}

/**
 * 收集全部问询（不排序、不截断），供投影与按 id 查找共用。
 * 同一 inquiryId 只认事件流里第一条 recorded；回答按 revision / 事件顺序取第一条有效事实。
 */
function collectInquiries(state: ProjectState): InquiryEntry[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const inquiries = new Map<string, InquiryEntry>();

  for (const event of events) {
    if (event.projectId !== state.project.id) continue;
    const recorded = recordedOfEvent(event);
    if (recorded === null || inquiries.has(recorded.inquiryId)) continue;
    const { scopeName, staleScope } = scopeFact(state, recorded.scope, recorded.scopeId);
    inquiries.set(recorded.inquiryId, {
      id: recorded.inquiryId,
      status: 'open',
      blocking: recorded.blocking,
      scope: recorded.scope,
      scopeId: recorded.scopeId,
      scopeName,
      question: recorded.question,
      options: recorded.options,
      recommendationIndex: recorded.recommendationIndex,
      askedBy: event.actorId,
      askedRevision: event.projectRevision,
      askedAt: event.occurredAt,
      age: null,
      answer: null,
      staleScope,
    });
  }

  const answers = new Map<
    string,
    Array<{ answer: InquiryAnswer; revision: number; index: number }>
  >();
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    if (event.type !== INQUIRY_ANSWERED_EVENT_TYPE) return;
    const inquiryId = nonEmptyTextOf(event.payload?.['inquiryId']);
    if (inquiryId === null) return;
    const inquiry = inquiries.get(inquiryId);
    if (inquiry === undefined) return;
    const answer = answerOfEvent(event, inquiry);
    if (answer === null) return;
    const list = answers.get(inquiryId) ?? [];
    list.push({ answer, revision: event.projectRevision, index });
    answers.set(inquiryId, list);
  });

  for (const [inquiryId, list] of answers) {
    const entry = inquiries.get(inquiryId);
    if (entry === undefined) continue;
    list.sort((left, right) => left.revision - right.revision || left.index - right.index);
    entry.answer = list[0]?.answer ?? null;
    if (entry.answer !== null) entry.status = 'answered';
  }

  return [...inquiries.values()];
}

/** 固定排序：open 在前 → blocking 在前 → askedRevision 倒序 → id 升序。 */
function compareInquiries(left: InquiryEntry, right: InquiryEntry): number {
  const byStatus =
    (left.status === 'open' ? 0 : 1) - (right.status === 'open' ? 0 : 1);
  if (byStatus !== 0) return byStatus;
  const byBlocking = (left.blocking ? 0 : 1) - (right.blocking ? 0 : 1);
  if (byBlocking !== 0) return byBlocking;
  const byRevision = right.askedRevision - left.askedRevision;
  if (byRevision !== 0) return byRevision;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * 构建 inquiry/v1 投影。
 *
 * 纯函数、只读：
 * - 只读本项目事件流，不修改 state、不产生事件；
 * - 坏 payload 跳过，旧 payload 缺失字段保持 null / false；
 * - counts 统计过滤后的全部条目，entries 最多 limit 条，truncated 表示被截断；
 * - age 只在注入 generatedAt 时计算。
 */
export function buildInquiries(
  state: ProjectState,
  options: BuildInquiryOptions = {},
): InquiryBoard {
  const limit = options.limit ?? INQUIRY_ENTRY_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }
  const status = options.status ?? 'all';
  if (status !== 'all' && status !== 'open' && status !== 'answered') {
    throw new DomainError('INVALID_ARGUMENT', `status 非法：${String(status)}`, { status });
  }

  const all = collectInquiries(state);
  for (const entry of all) entry.age = ageDaysOf(entry.askedAt, options.generatedAt);
  const filtered = all.filter((entry) => status === 'all' || entry.status === status);
  filtered.sort(compareInquiries);

  const counts: InquiryCounts = { open: 0, blocking: 0, answered: 0 };
  for (const entry of filtered) {
    if (entry.status === 'open') {
      counts.open += 1;
      if (entry.blocking) counts.blocking += 1;
    } else {
      counts.answered += 1;
    }
  }

  const entries = filtered.slice(0, limit);
  return {
    schemaVersion: INQUIRY_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    counts,
    entries,
    truncated: filtered.length > entries.length,
  };
}

/** 按稳定 id 查找问询（不受列表上限影响）；不存在返回 null。 */
export function findInquiry(state: ProjectState, inquiryId: string): InquiryEntry | null {
  return collectInquiries(state).find((entry) => entry.id === inquiryId) ?? null;
}
