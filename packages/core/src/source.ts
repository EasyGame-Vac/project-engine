import {
  ALIGNMENT_CLAUSE_LIMIT,
  alignmentVersionGoals,
  effectiveScope,
  type AlignmentClauseView,
} from './alignment.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { descendantItemIds, systemIdsOf } from './graph.js';
import { buildInquiries, type InquiryEntry } from './inquiry.js';
import { buildRecordProposalCommand } from './proposal.js';
import {
  REQUIREMENT_FALSIFY_MAX_LENGTH,
  REQUIREMENT_INTENT_MAX_LENGTH,
  REQUIREMENT_PROPOSAL_ID_LIMIT,
  REQUIREMENT_PROPOSAL_REASON_LIMIT,
  REQUIREMENT_REASON_MAX_LENGTH,
  REQUIREMENT_REF_MAX_LENGTH,
  REQUIREMENT_REFS_LIMIT,
  REQUIREMENT_SUPERSEDES_LIMIT,
  REQUIREMENT_TEXT_MAX_LENGTH,
  REQUIREMENT_VERSION_REF_MAX_LENGTH,
  isRequirementKind,
  requirementEntriesOfVersion,
  type RequirementEntry,
} from './requirement.js';
import type { CommandContext } from './runtime.js';
import type {
  DomainEvent,
  GoalRecord,
  ItemRecord,
  ProjectState,
  ProposalDiffSummary,
  RequirementKind,
  VersionRecord,
} from './types.js';

/**
 * 来源事实协议 source/v1。
 *
 * 来源只把需求原文与引用锚点记成事件事实，不复制到实体表，
 * 也不解析成目标 / 事项；不提供编辑、删除、附件或版本。
 */

/** 来源投影的协议版本。 */
export const SOURCE_SCHEMA_VERSION = 'source/v1' as const;

/** source.recorded 事件类型；与 DomainEventType 保持一致。 */
export const SOURCE_RECORDED_EVENT_TYPE = 'source.recorded' as const;

/** 来源原文上限；命令层与 schema 共用同一口径。 */
export const SOURCE_TEXT_MAX_LENGTH = 20000;

/** 单块上限；分块规则固定，不随调用方变化。 */
export const SOURCE_CHUNK_MAX_LENGTH = 2000;

/** 当前分块规则版本；写进事件 payload，读取端不按新规则重切旧事实。 */
export const SOURCE_CHUNKING_VERSION = 'paragraph-2000/v1' as const;

/** 标题上限。 */
export const SOURCE_TITLE_MAX_LENGTH = 200;

/** 可选来源地址上限。 */
export const SOURCE_URI_MAX_LENGTH = 1000;

/** 可选记录原因上限。 */
export const SOURCE_REASON_MAX_LENGTH = 2000;

/** 一块来源正文；ref 是后续草案 / 论证可引用的稳定锚点。 */
export interface SourceChunk {
  /** `source:<sourceId>:c<序号>`，序号从 1 开始。 */
  ref: string;
  /** 1 基序号。 */
  index: number;
  text: string;
}

/** 一条来源事实：事件 payload + 事件元信息 + 按事件中 chunking 派生的块。 */
export interface SourceEntry {
  schemaVersion: typeof SOURCE_SCHEMA_VERSION;
  sourceId: string;
  title: string;
  text: string;
  uri: string | null;
  /** 已知规则写规则版本；未知 / 旧规则显示 unknown，不按新规则重切。 */
  chunking: string;
  reason: string | null;
  chunks: SourceChunk[];
  /** 与 chunks.map(chunk => chunk.ref) 一致；方便引用列表直接读取。 */
  chunkRefs: string[];
  chunkCount: number;
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: DomainEvent['actorType'];
}

function nonEmptyTextOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().length === 0 ? null : value;
}

function rawTextOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.length === 0 ? null : value;
}

/**
 * paragraph-2000/v1 固定分块：
 * 1. CRLF → LF；
 * 2. 按空行分段；
 * 3. 逐段用空行累积，超过 2000 字另起一块；
 * 4. 超长单段按 2000 字硬切。
 *
 * 纯函数：同一文本重复调用结果完全一致，每块都不超过 SOURCE_CHUNK_MAX_LENGTH。
 */
export function chunkSourceText(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n');
  const paragraphs = normalized
    .split(/\n[ \t]*\n+/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);

  const chunks: string[] = [];
  let current = '';
  const flush = (): void => {
    if (current.length > 0) {
      chunks.push(current);
      current = '';
    }
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > SOURCE_CHUNK_MAX_LENGTH) {
      flush();
      let offset = 0;
      while (offset < paragraph.length) {
        const piece = paragraph.slice(offset, offset + SOURCE_CHUNK_MAX_LENGTH);
        offset += piece.length;
        if (offset < paragraph.length) chunks.push(piece);
        else current = piece;
      }
      continue;
    }
    if (current.length === 0) {
      current = paragraph;
    } else if (current.length + 2 + paragraph.length <= SOURCE_CHUNK_MAX_LENGTH) {
      current = `${current}\n\n${paragraph}`;
    } else {
      flush();
      current = paragraph;
    }
  }
  flush();
  return chunks;
}

/**
 * 解析单条 source.recorded。
 * 关键字段（sourceId / title / text）缺失或非法时返回 null，整条跳过；
 * chunking 未知时显式显示 unknown，绝不按当前规则重切原文。
 */
export function sourceRecordedOfEvent(event: DomainEvent): SourceEntry | null {
  if (event === null || typeof event !== 'object') return null;
  if (event.type !== SOURCE_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const sourceId = nonEmptyTextOf(payload['sourceId']);
  const title = nonEmptyTextOf(payload['title']);
  const text = rawTextOf(payload['text']);
  if (sourceId === null || title === null || text === null) return null;

  const rawChunking = typeof payload['chunking'] === 'string' ? payload['chunking'] : '';
  const knownChunking = rawChunking === SOURCE_CHUNKING_VERSION;
  const chunking = knownChunking ? SOURCE_CHUNKING_VERSION : 'unknown';
  const chunks: SourceChunk[] = knownChunking
    ? chunkSourceText(text).map((chunkText, index) => ({
        ref: `source:${sourceId}:c${index + 1}`,
        index: index + 1,
        text: chunkText,
      }))
    : [];

  return {
    schemaVersion: SOURCE_SCHEMA_VERSION,
    sourceId,
    title,
    text,
    uri: nonEmptyTextOf(payload['uri']),
    chunking,
    reason: nonEmptyTextOf(payload['reason']),
    chunks,
    chunkRefs: chunks.map((chunk) => chunk.ref),
    chunkCount: chunks.length,
    projectId: typeof event.projectId === 'string' ? event.projectId : '',
    eventId: typeof event.eventId === 'string' ? event.eventId : '',
    projectRevision:
      typeof event.projectRevision === 'number' && Number.isInteger(event.projectRevision)
        ? event.projectRevision
        : 0,
    recordedAt: typeof event.occurredAt === 'string' ? event.occurredAt : '',
    actorId: typeof event.actorId === 'string' ? event.actorId : '',
    actorType: event.actorType,
  };
}

/**
 * 全部来源投影：只从事件流派生，不读也不写实体表。
 * 按 revision / 事件流顺序（旧 → 新）稳定排序；坏 payload 跳过，同一 sourceId 只认最早一条。
 */
export function projectSources(state: ProjectState): SourceEntry[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const indexed: Array<{ entry: SourceEntry; index: number }> = [];
  events.forEach((event, index) => {
    if (event === null || typeof event !== 'object') return;
    if (event.projectId !== state.project.id) return;
    const entry = sourceRecordedOfEvent(event);
    if (entry === null) return;
    indexed.push({ entry, index });
  });
  indexed.sort(
    (left, right) =>
      left.entry.projectRevision - right.entry.projectRevision || left.index - right.index,
  );
  const seen = new Set<string>();
  const entries: SourceEntry[] = [];
  for (const { entry } of indexed) {
    if (seen.has(entry.sourceId)) continue;
    seen.add(entry.sourceId);
    entries.push(entry);
  }
  return entries;
}

function sourceIdLookupOf(ref: string): string {
  const trimmed = ref.trim();
  if (!trimmed.startsWith('source:')) return trimmed;
  const parts = trimmed.split(':');
  if (parts.length >= 2 && parts[1] !== undefined && parts[1].length > 0) return parts[1];
  return trimmed;
}

/**
 * 按来源 id、`source:<id>` / `source:<id>:cN` 或唯一标题解析一条来源。
 * 不存在时抛 NODE_NOT_FOUND，details.sourceId 固定给出查找的 sourceId。
 */
export function sourceOf(state: ProjectState, ref: string): SourceEntry {
  const sources = projectSources(state);
  const lookup = sourceIdLookupOf(ref);
  const byId = sources.find((source) => source.sourceId === lookup);
  if (byId !== undefined) return byId;

  const trimmed = ref.trim();
  const byExactTitle = sources.filter((source) => source.title === trimmed);
  if (byExactTitle.length === 1) return byExactTitle[0]!;
  if (byExactTitle.length > 1) {
    throw new DomainError(
      'DUPLICATE',
      `有 ${byExactTitle.length} 条来源叫「${trimmed}」，请用 sourceId 指定`,
      {
        sourceId: lookup,
        candidates: byExactTitle.map((source) => ({
          sourceId: source.sourceId,
          title: source.title,
        })),
      },
    );
  }

  throw new DomainError('NODE_NOT_FOUND', `来源不存在：${trimmed}`, { sourceId: lookup });
}

// ---------------------------------------------------------------------------
// source-context/v1：来源原文 + 版本承诺 / 对账子句 / 目标与事项 / 论证 / 问询
// ---------------------------------------------------------------------------

/** 来源上下文的协议版本。 */
export const SOURCE_CONTEXT_SCHEMA_VERSION = 'source-context/v1' as const;

/** 草案文件的协议版本。 */
export const SOURCE_DRAFT_SCHEMA_VERSION = 'source-draft/v1' as const;

/** 单条操作最多引用几条来源块；最少 1 条。 */
export const SOURCE_DRAFT_SOURCE_REFS_LIMIT = 5;

/** 单条操作可选 refs 上限；与 record_requirement 的 refs 校验一致。 */
export const SOURCE_DRAFT_REFS_LIMIT = REQUIREMENT_REFS_LIMIT;

/** 单份草案最多多少条操作：与 record_proposal 内嵌命令上限一致（49）。 */
export const SOURCE_DRAFT_OPERATION_LIMIT = 49;

/** 草案白名单操作：只有 record_requirement。 */
export const SOURCE_DRAFT_OPERATIONS = ['record_requirement'] as const;
export type SourceDraftOperationType = (typeof SOURCE_DRAFT_OPERATIONS)[number];

/** 来源上下文启发式提示 code；固定顺序，只是注意力不是结论。 */
export const SOURCE_HINT_CODES = [
  'no_source',
  'no_requirement',
  'stale_requirement',
  'uncovered_clause',
  'open_inquiry',
] as const;

export type SourceHintCode = (typeof SOURCE_HINT_CODES)[number];
export type SourceHintSeverity = 'warning' | 'info';

export const SOURCE_HINT_CLOSE_HINTS: Readonly<Record<SourceHintCode, string>> = {
  no_source: '先用 rdhub source add --from <文件> --title <标题> 记录来源原文，再写草案引用来源块。',
  no_requirement:
    '先写一份 source-draft/v1：每条 record_requirement 用 sourceRefs 引用 1–5 个来源块，可选 refs 引用 facts[].ref。',
  stale_requirement: '版本承诺或预期已变化：按当前来源重新核对现有论证，必要时用 supersedes 取代旧条目。',
  uncovered_clause: '为未覆盖子句补目标，或记录范围决定说明它为何不在本版范围。',
  open_inquiry: '先回答未决问题：rdhub inquiry answer <id>；新问题写进问询记录。',
};

export interface SourceHint {
  code: SourceHintCode;
  severity: SourceHintSeverity;
  heuristic: true;
  message: string;
  closeHint: string;
  refs: string[];
}

export type SourceContextClauseSource = 'alignment' | 'delivery';

export interface SourceContextClause {
  key: string;
  ref: string;
  text: string;
  source: SourceContextClauseSource;
  goalIds: string[];
  covered: boolean;
  explained: boolean;
  decision: string | null;
}

export interface SourceContextVersion {
  id: string;
  name: string;
  status: VersionRecord['status'];
  promise: string;
  expectation: string | null;
}

export interface SourceContextSource {
  sourceId: string;
  title: string;
  uri: string | null;
  chunking: string;
  chunkCount: number;
  chunks: SourceChunk[];
}

export interface SourceContextGoal {
  id: string;
  name: string;
  kind: string;
  status: string;
}

export interface SourceContextItem {
  id: string;
  name: string;
  status: string;
}

export type SourceFactKind = 'source' | 'clause' | 'goal' | 'item' | 'requirement' | 'inquiry';

export const SOURCE_FACT_KINDS: readonly SourceFactKind[] = [
  'source',
  'clause',
  'goal',
  'item',
  'requirement',
  'inquiry',
];

export interface SourceFact {
  ref: string;
  kind: SourceFactKind;
  id: string;
  label: string;
  detail: string | null;
  sourceRevision: number | null;
}

export interface SourceContextCounts {
  sources: { total: number; kept: number; chunks: number };
  clauses: { total: number; kept: number };
  goals: { total: number; kept: number };
  items: { total: number; kept: number };
  requirements: {
    total: number;
    active: number;
    superseded: number;
    byKind: Record<RequirementKind, number>;
  };
  inquiries: { total: number; blocking: number; kept: number };
  facts: { total: number; byKind: Record<SourceFactKind, number> };
}

export interface SourceContextTruncation {
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface SourceContextTruncations {
  sources: SourceContextTruncation;
  clauses: SourceContextTruncation;
  goals: SourceContextTruncation;
  items: SourceContextTruncation;
  requirements: SourceContextTruncation;
  inquiries: SourceContextTruncation;
}

export interface SourceDraftContract {
  schemaVersion: typeof SOURCE_DRAFT_SCHEMA_VERSION;
  command: 'record_requirement';
  operations: readonly string[];
  kinds: readonly RequirementKind[];
  limits: {
    operations: number;
    text: number;
    sourceRefsMin: number;
    sourceRefs: number;
    refs: number;
    falsify: number;
    supersedes: number;
    reason: number;
    intent: number;
  };
  referenceSource: 'sources[].chunks[].ref';
  factSource: 'facts[].ref';
  envelope: string;
  operation: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

export interface SourceContextBoundary {
  readOnly: true;
  writes: readonly [];
  clock: string;
  facts: string;
  hints: string;
  draft: string;
  apply: string;
}

export interface SourceContext {
  schemaVersion: typeof SOURCE_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  /** 生成上下文时的项目 revision；上下文本身不推进它。 */
  baseRevision: number;
  version: SourceContextVersion;
  sources: SourceContextSource[];
  clauses: SourceContextClause[];
  goals: SourceContextGoal[];
  items: SourceContextItem[];
  /** 现有论证（含 active / superseded 与 refs）。 */
  requirements: RequirementEntry[];
  /** 未答问询（当前版本范围内）。 */
  inquiries: InquiryEntry[];
  facts: SourceFact[];
  counts: SourceContextCounts;
  truncation: SourceContextTruncations;
  hints: SourceHint[];
  draft: SourceDraftContract;
  boundary: SourceContextBoundary;
}

export interface BuildSourceContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 覆盖每节上限；必须是正整数。缺省用各节默认值。 */
  limit?: number;
}

type SourceContextLimits = {
  sources: number;
  clauses: number;
  goals: number;
  items: number;
  requirements: number;
  inquiries: number;
};

function sourceContextDefaultLimits(): SourceContextLimits {
  return {
    sources: 20,
    clauses: ALIGNMENT_CLAUSE_LIMIT,
    goals: 50,
    items: 100,
    requirements: SOURCE_DRAFT_OPERATION_LIMIT,
    inquiries: 20,
  };
}

function sourceContextLimitsOf(limit: number | undefined): SourceContextLimits {
  const resolved = sourceContextDefaultLimits();
  if (limit === undefined) return resolved;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${String(limit)}`, { limit });
  }
  for (const key of Object.keys(resolved) as Array<keyof SourceContextLimits>) {
    resolved[key] = limit;
  }
  return resolved;
}

function sourceContextTruncationOf(
  total: number,
  kept: number,
  limit: number,
): SourceContextTruncation {
  return { total, kept, limit, truncated: total > kept };
}

function resolveSourceVersion(state: ProjectState, target: string): VersionRecord {
  const ref = typeof target === 'string' ? target.trim() : '';
  if (ref.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '版本引用不能为空', {});
  }
  const byId = state.versions[ref];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${ref}`, {
      versionId: ref,
      deleted: true,
    });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === ref)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${ref}」，请用 id 指定`, {
      target: ref,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${ref}`, { target: ref });
  }
  return matches[0]!;
}

interface SourceRevisionIndex {
  byNode: Map<string, number>;
  byPayload: Map<string, number>;
  bySource: Map<string, number>;
  byVersionEvent: Map<string, number>;
}

const SOURCE_FACT_ID_KEYS: ReadonlySet<string> = new Set([
  'goalId',
  'goalIds',
  'itemId',
  'itemIds',
  'versionId',
  'versionIds',
  'inquiryId',
  'requirementId',
  'key',
  'sourceId',
]);

function bumpSourceRevision(map: Map<string, number>, id: string, revision: number): void {
  if (id.length === 0) return;
  const current = map.get(id);
  if (current === undefined || revision > current) map.set(id, revision);
}

function collectSourceFactIds(value: unknown, key: string, apply: (id: string) => void): void {
  if (typeof value === 'string') {
    if (SOURCE_FACT_ID_KEYS.has(key)) apply(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectSourceFactIds(item, key, apply);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
    collectSourceFactIds(child, childKey, apply);
  }
}

function buildSourceRevisionIndex(state: ProjectState): SourceRevisionIndex {
  const index: SourceRevisionIndex = {
    byNode: new Map(),
    byPayload: new Map(),
    bySource: new Map(),
    byVersionEvent: new Map(),
  };
  const events = Array.isArray(state.events) ? state.events : [];
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    const revision = event.projectRevision;
    if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) continue;
    if (typeof event.nodeId === 'string') {
      bumpSourceRevision(index.byNode, event.nodeId, revision);
      if (event.type === 'version.updated' || event.type === 'version.expectation_changed') {
        bumpSourceRevision(index.byVersionEvent, event.nodeId, revision);
      }
    }
    if (event.type === SOURCE_RECORDED_EVENT_TYPE) {
      const payload = event.payload as Record<string, unknown>;
      if (typeof payload['sourceId'] === 'string') {
        bumpSourceRevision(index.bySource, payload['sourceId'], revision);
      }
    }
    collectSourceFactIds(event.payload, '', (id) => bumpSourceRevision(index.byPayload, id, revision));
  }
  return index;
}

function sourceRevisionOfFact(index: SourceRevisionIndex, id: string): number | null {
  const byNode = index.byNode.get(id);
  const byPayload = index.byPayload.get(id);
  if (byNode === undefined) return byPayload ?? null;
  if (byPayload === undefined) return byNode;
  return Math.max(byNode, byPayload);
}

function sourceFactOf(
  kind: SourceFactKind,
  id: string,
  label: string,
  detail: string | null,
  sourceRevision: number | null,
): SourceFact {
  return { ref: `${kind}:${id}`, kind, id, label, detail, sourceRevision };
}

function sourceInquiryScope(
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

function sourceVersionAnchorRevision(state: ProjectState, versionId: string): number | null {
  let anchor: number | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== versionId) continue;
    if (event.type !== 'version.updated' && event.type !== 'version.expectation_changed') continue;
    if (anchor === null || event.projectRevision > anchor) anchor = event.projectRevision;
  }
  return anchor;
}

function sourceHintOf(
  code: SourceHintCode,
  severity: SourceHintSeverity,
  message: string,
  refs: readonly string[] = [],
): SourceHint {
  return {
    code,
    severity,
    heuristic: true,
    message,
    closeHint: SOURCE_HINT_CLOSE_HINTS[code],
    refs: [...new Set(refs)].sort().slice(0, 20),
  };
}

function sourceDraftContractOf(): SourceDraftContract {
  return {
    schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
    command: 'record_requirement',
    operations: [...SOURCE_DRAFT_OPERATIONS],
    kinds: ['problem', 'evidence', 'boundary', 'alternative', 'assumption'],
    limits: {
      operations: SOURCE_DRAFT_OPERATION_LIMIT,
      text: REQUIREMENT_TEXT_MAX_LENGTH,
      sourceRefsMin: 1,
      sourceRefs: SOURCE_DRAFT_SOURCE_REFS_LIMIT,
      refs: SOURCE_DRAFT_REFS_LIMIT,
      falsify: REQUIREMENT_FALSIFY_MAX_LENGTH,
      supersedes: REQUIREMENT_SUPERSEDES_LIMIT,
      reason: REQUIREMENT_REASON_MAX_LENGTH,
      intent: REQUIREMENT_INTENT_MAX_LENGTH,
    },
    referenceSource: 'sources[].chunks[].ref',
    factSource: 'facts[].ref',
    envelope:
      '信封：schemaVersion / version（或 versionId）/ baseRevision / reason / intent? / proposalId? / planId? / operations（1–49）。',
    operation:
      'operations[]：type 只能是 record_requirement；sourceRefs 1–5 条必须命中 source chunks[].ref；可选 refs 必须命中 facts[].ref；编译时 sourceRefs 与 refs 按顺序去重并入命令 refs；assumption 必须写 falsify；未知字段一律拒绝。',
    check: 'rdhub source propose --from <文件> --dry-run：解析草案、校验基线 / 引用并逐条命令预演，不落库。',
    propose: 'rdhub source propose --from <文件>：校验通过后只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只裁决，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
    readBack: 'rdhub requirement <版本>：应用后读回论证与来源引用。',
  };
}

function sourceBoundaryOf(): SourceContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '来源 / 分块取自 source.recorded 投影；版本承诺 / 对账子句 / 目标 / 事项沿用 alignment 口径；现有论证与未答问询各自复用现有投影。',
    hints: '启发式提示：只是注意力，不是结论；不进入门禁，也不改变任何状态。',
    draft:
      '草案只校验结构与引用，并只编译白名单命令 record_requirement；sourceRefs 必须命中来源块，refs 必须命中 facts[].ref。',
    apply:
      'source propose 只写一条 record_proposal；不批准、不应用、不执行内嵌命令；应用前不出现任何 requirement.recorded。',
  };
}

/**
 * 构建 source-context/v1。
 *
 * 纯函数、只读：同一 state / generatedAt / limit 输出完全一致。
 * 不写 state、不产生事件、不改 revision；版本解析失败直接抛 DomainError。
 */
export function buildSourceContext(
  state: ProjectState,
  versionRef: string,
  options: BuildSourceContextOptions,
): SourceContext {
  const limits = sourceContextLimitsOf(options.limit);
  const version = resolveSourceVersion(state, versionRef);
  const scope = effectiveScope(state, version.id, { generatedAt: options.generatedAt });
  const revisions = buildSourceRevisionIndex(state);

  const clauseEntries: SourceContextClause[] =
    scope.latest === null
      ? [
          {
            key: 'delivery',
            ref: 'clause:delivery',
            text: version.description,
            source: 'delivery',
            goalIds: [],
            covered: false,
            explained: false,
            decision: null,
          },
        ]
      : scope.clauses.map((clause: AlignmentClauseView) => ({
          key: clause.key,
          ref: `clause:${clause.key}`,
          text: clause.text,
          source: 'alignment' as const,
          goalIds: [...clause.goalIds],
          covered: clause.covered,
          explained: clause.explained,
          decision: clause.decision?.resolution ?? null,
        }));
  const clauses = clauseEntries.slice(0, limits.clauses);

  const allSources = projectSources(state);
  const sourceEntries: SourceContextSource[] = allSources.map((source) => ({
    sourceId: source.sourceId,
    title: source.title,
    uri: source.uri,
    chunking: source.chunking,
    chunkCount: source.chunkCount,
    chunks: source.chunks.map((chunk) => ({ ...chunk })),
  }));
  const sources = sourceEntries.slice(0, limits.sources);

  const allGoals: GoalRecord[] = alignmentVersionGoals(state, version.id);
  const goalsAll: SourceContextGoal[] = allGoals.map((goal) => ({
    id: goal.id,
    name: goal.name,
    kind: goal.kind,
    status: goal.status,
  }));
  const goals = goalsAll.slice(0, limits.goals);

  const itemsAll: SourceContextItem[] = descendantItemIds(state, version.id)
    .map((id) => state.items[id])
    .filter(
      (item): item is ItemRecord =>
        item !== undefined && item.deletedAt === null && item.status !== 'cancelled',
    )
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map((item) => ({ id: item.id, name: item.name, status: item.status }));
  const items = itemsAll.slice(0, limits.items);

  const requirementAll = requirementEntriesOfVersion(state, version.id);
  const requirements = requirementAll.slice(0, limits.requirements);

  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const inScope = sourceInquiryScope(state, version.id);
  const inquiriesAll = buildInquiries(state, {
    generatedAt: options.generatedAt,
    status: 'open',
    limit: Math.max(1, eventCount + 1),
  }).entries.filter(inScope);
  const inquiries = inquiriesAll.slice(0, limits.inquiries);

  const facts: SourceFact[] = [
    ...sources.map((source) =>
      sourceFactOf(
        'source',
        source.sourceId,
        source.title,
        `${source.chunkCount} 块`,
        revisions.bySource.get(source.sourceId) ?? null,
      ),
    ),
    ...clauses.map((clause) =>
      sourceFactOf(
        'clause',
        clause.key,
        clause.text.length === 0 ? '（交付为空）' : clause.text,
        clause.source === 'delivery'
          ? 'delivery'
          : clause.covered
            ? 'covered'
            : clause.explained
              ? 'explained'
              : 'uncovered',
        clause.source === 'delivery'
          ? (revisions.byVersionEvent.get(version.id) ?? null)
          : (revisions.byPayload.get(clause.key) ?? null),
      ),
    ),
    ...goals.map((goal) =>
      sourceFactOf(
        'goal',
        goal.id,
        goal.name,
        `${goal.kind} · ${goal.status}`,
        sourceRevisionOfFact(revisions, goal.id),
      ),
    ),
    ...items.map((item) =>
      sourceFactOf(
        'item',
        item.id,
        item.name,
        item.status,
        sourceRevisionOfFact(revisions, item.id),
      ),
    ),
    ...requirements.map((entry) =>
      sourceFactOf(
        'requirement',
        entry.requirementId,
        entry.text,
        `${entry.kind} · ${entry.status}`,
        entry.projectRevision,
      ),
    ),
    ...inquiries.map((entry) =>
      sourceFactOf(
        'inquiry',
        entry.id,
        entry.question,
        entry.blocking ? 'blocking' : null,
        entry.askedRevision,
      ),
    ),
  ];

  const factsByKind: Record<SourceFactKind, number> = {
    source: 0,
    clause: 0,
    goal: 0,
    item: 0,
    requirement: 0,
    inquiry: 0,
  };
  for (const fact of facts) factsByKind[fact.kind] += 1;

  const requirementByKind: Record<RequirementKind, number> = {
    problem: 0,
    evidence: 0,
    boundary: 0,
    alternative: 0,
    assumption: 0,
  };
  let activeRequirements = 0;
  for (const entry of requirementAll) {
    if (entry.status === 'active') {
      activeRequirements += 1;
      requirementByKind[entry.kind] = (requirementByKind[entry.kind] ?? 0) + 1;
    }
  }
  const supersededRequirements = requirementAll.length - activeRequirements;

  const hintsMap = new Map<SourceHintCode, SourceHint>();
  const pushHint = (hint: SourceHint): void => {
    hintsMap.set(hint.code, hint);
  };
  if (allSources.length === 0) {
    pushHint(sourceHintOf('no_source', 'warning', '还没有记录任何来源原文。', [`version:${version.id}`]));
  }
  if (requirementAll.length === 0) {
    pushHint(sourceHintOf('no_requirement', 'info', '版本还没有任何需求论证。', [`version:${version.id}`]));
  }
  const anchor = sourceVersionAnchorRevision(state, version.id);
  if (anchor !== null) {
    const stale = requirementAll.filter(
      (entry) => entry.status === 'active' && entry.projectRevision < anchor,
    );
    if (stale.length > 0) {
      pushHint(
        sourceHintOf(
          'stale_requirement',
          'warning',
          `${stale.length} 条活动论证早于版本最近一次承诺 / 预期变更（r${anchor}），可能已过期。`,
          stale.map((entry) => entry.requirementId),
        ),
      );
    }
  }
  const uncovered = clauseEntries.filter(
    (clause) => clause.source === 'alignment' && !clause.covered && !clause.explained,
  );
  if (uncovered.length > 0) {
    pushHint(
      sourceHintOf(
        'uncovered_clause',
        'warning',
        `${uncovered.length} 条对账子句没有覆盖目标，也没有范围决定解释。`,
        uncovered.map((clause) => clause.ref),
      ),
    );
  }
  if (inquiries.length > 0) {
    const blocking = inquiries.some((entry) => entry.blocking);
    pushHint(
      sourceHintOf(
        'open_inquiry',
        blocking ? 'warning' : 'info',
        `还有 ${inquiries.length} 条未回答问询${blocking ? '（含阻塞问询）' : ''}。`,
        inquiries.map((entry) => entry.id),
      ),
    );
  }
  const hints = SOURCE_HINT_CODES.flatMap((code) => {
    const hint = hintsMap.get(code);
    return hint === undefined ? [] : [hint];
  });

  const keptChunks = sources.reduce((sum, source) => sum + source.chunks.length, 0);

  return {
    schemaVersion: SOURCE_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: state.project.revision,
    version: {
      id: version.id,
      name: version.name,
      status: version.status,
      promise: scope.version.delivery,
      expectation: scope.version.expectation,
    },
    sources,
    clauses,
    goals,
    items,
    requirements,
    inquiries,
    facts,
    counts: {
      sources: { total: sourceEntries.length, kept: sources.length, chunks: keptChunks },
      clauses: { total: clauseEntries.length, kept: clauses.length },
      goals: { total: goalsAll.length, kept: goals.length },
      items: { total: itemsAll.length, kept: items.length },
      requirements: {
        total: requirementAll.length,
        active: activeRequirements,
        superseded: supersededRequirements,
        byKind: requirementByKind,
      },
      inquiries: {
        total: inquiriesAll.length,
        blocking: inquiriesAll.filter((entry) => entry.blocking).length,
        kept: inquiries.length,
      },
      facts: { total: facts.length, byKind: factsByKind },
    },
    truncation: {
      sources: sourceContextTruncationOf(sourceEntries.length, sources.length, limits.sources),
      clauses: sourceContextTruncationOf(clauseEntries.length, clauses.length, limits.clauses),
      goals: sourceContextTruncationOf(goalsAll.length, goals.length, limits.goals),
      items: sourceContextTruncationOf(itemsAll.length, items.length, limits.items),
      requirements: sourceContextTruncationOf(
        requirementAll.length,
        requirements.length,
        limits.requirements,
      ),
      inquiries: sourceContextTruncationOf(
        inquiriesAll.length,
        inquiries.length,
        limits.inquiries,
      ),
    },
    hints,
    draft: sourceDraftContractOf(),
    boundary: sourceBoundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// source-coverage/v1：按来源块看哪些块还没有有效论证引用
// ---------------------------------------------------------------------------

/** 来源覆盖的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const SOURCE_COVERAGE_SCHEMA_VERSION = 'source-coverage/v1' as const;

/** 块覆盖状态；顺序即固定展示顺序。 */
export const SOURCE_COVERAGE_STATUSES = [
  'mapped',
  'superseded_only',
  'unmapped',
  'unknown',
] as const;

export type SourceCoverageStatus = (typeof SOURCE_COVERAGE_STATUSES)[number];

/** 每节默认条目上限；--limit 可覆盖。 */
export const SOURCE_COVERAGE_SOURCE_LIMIT = 100;
export const SOURCE_COVERAGE_CHUNK_LIMIT = 100;

/** 单块最多列出多少条引用它的论证 id；计数始终按全量。 */
export const SOURCE_COVERAGE_REQUIREMENT_ID_LIMIT = 20;

/** 提示里最多列出多少个 ref；计数始终按全量。 */
export const SOURCE_COVERAGE_HINT_REF_LIMIT = 20;

/**
 * 固定边界声明：覆盖只是引用覆盖投影，不是验证、完成或门禁。
 */
export const SOURCE_COVERAGE_BOUNDARY_STATEMENT =
  '来源覆盖只是引用覆盖投影：mapped 只表示存在有效论证精确引用了该块，不证明论证正确、需求已验证或版本可以完成；覆盖不进入任何门禁，不改变 ready / complete / work close / ship。' as const;

/** 来源覆盖启发式提示 code；固定顺序，只是注意力不是结论。 */
export const SOURCE_COVERAGE_HINT_CODES = [
  'no_source',
  'no_requirement',
  'superseded_only_chunk',
  'unmapped_chunk',
  'unknown_chunking',
] as const;

export type SourceCoverageHintCode = (typeof SOURCE_COVERAGE_HINT_CODES)[number];

/** 每个提示 code 的下一步建议；只是启发式建议，不自动执行。 */
export const SOURCE_COVERAGE_HINT_CLOSE_HINTS: Readonly<Record<SourceCoverageHintCode, string>> = {
  no_source:
    '先用 rdhub source add --from <文件> --title <标题> 记录来源原文，再写草案引用来源块。',
  no_requirement:
    '先写一份 source-draft/v1 并用 rdhub source propose --from <文件> 落成提案：record_requirement 的 sourceRefs 引用来源块。',
  superseded_only_chunk:
    '这些块只有已被取代的旧论证引用：按当前来源写一份 source-draft/v1，用 rdhub source propose --from <文件> 以有效论证引用它们，必要时 supersedes 旧论证。',
  unmapped_chunk:
    '下一步：写一份 source-draft/v1 的 record_requirement 并用 sourceRefs 引用未映射块，再运行 rdhub source propose --from <文件>（结构见 rdhub source context <版本>）。',
  unknown_chunking:
    '这些来源的 chunking 未知：不按新规则重切原文；如需覆盖，用当前规则重新记录来源原文。',
};

export interface SourceCoverageHint {
  code: SourceCoverageHintCode;
  severity: SourceHintSeverity;
  heuristic: true;
  message: string;
  closeHint: string;
  refs: string[];
  refsTotal: number;
  refsTruncated: boolean;
}

/** 一节显式截断：total 是完整数量，kept 是实际输出数量。 */
export interface SourceCoverageSection {
  section: 'sources' | 'chunks';
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface SourceCoverageTruncation {
  truncated: boolean;
  sources: SourceCoverageSection;
  chunks: SourceCoverageSection;
  /** 固定顺序：sources / chunks。 */
  sections: SourceCoverageSection[];
}

/** 一块（或一条未知 chunking 的来源）的覆盖明细。 */
export interface SourceCoverageChunk {
  sourceId: string;
  sourceTitle: string;
  chunking: string;
  /** 真实块 ref；chunking 未知时为 null（不伪造 ref）。 */
  ref: string | null;
  /** 1 基块序号；chunking 未知时为 null。 */
  index: number | null;
  status: SourceCoverageStatus;
  activeRequirementIds: string[];
  supersededRequirementIds: string[];
  activeCount: number;
  supersededCount: number;
  truncation: {
    active: { total: number; kept: number; limit: number; truncated: boolean };
    superseded: { total: number; kept: number; limit: number; truncated: boolean };
  };
}

/** 单个来源的覆盖摘要；状态按「unknown 优先，再 mapped > superseded_only > unmapped」聚合。 */
export interface SourceCoverageSource {
  sourceId: string;
  title: string;
  chunking: string;
  chunkCount: number;
  status: SourceCoverageStatus;
  counts: {
    chunks: number;
    mapped: number;
    supersededOnly: number;
    unmapped: number;
    unknown: number;
    byStatus: Record<SourceCoverageStatus, number>;
  };
}

export interface SourceCoverageCounts {
  sources: number;
  /** 覆盖条目数：真实来源块 + 未知 chunking 的占位条目。 */
  chunks: number;
  mapped: number;
  supersededOnly: number;
  superseded_only: number;
  unmapped: number;
  unknown: number;
  requirements: {
    total: number;
    active: number;
    superseded: number;
  };
  byStatus: Record<SourceCoverageStatus, number>;
}

export interface SourceCoverageBoundary {
  readOnly: true;
  writes: readonly [];
  statement: typeof SOURCE_COVERAGE_BOUNDARY_STATEMENT;
  clock: string;
  facts: string;
  status: string;
  hints: string;
  gate: string;
  truncation: string;
}

/** source-coverage/v1 固定输出。 */
export interface SourceCoverage {
  schemaVersion: typeof SOURCE_COVERAGE_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  /** 生成覆盖时的项目 revision；覆盖本身不推进它。 */
  baseRevision: number;
  version: {
    id: string;
    name: string;
    status: VersionRecord['status'];
  };
  /** 来源摘要；最多 limits.sources 条。 */
  sources: SourceCoverageSource[];
  /** 按来源 / 块顺序的覆盖明细；最多 limits.chunks 条。 */
  chunks: SourceCoverageChunk[];
  counts: SourceCoverageCounts;
  truncation: SourceCoverageTruncation;
  hints: SourceCoverageHint[];
  boundary: SourceCoverageBoundary;
}

export interface BuildSourceCoverageOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 覆盖每节上限；必须是正整数。缺省用各节默认值。 */
  limit?: number;
}

interface SourceCoverageLimits {
  sources: number;
  chunks: number;
}

function sourceCoverageLimitsOf(limit: number | undefined): SourceCoverageLimits {
  const resolved: SourceCoverageLimits = {
    sources: SOURCE_COVERAGE_SOURCE_LIMIT,
    chunks: SOURCE_COVERAGE_CHUNK_LIMIT,
  };
  if (limit === undefined) return resolved;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${String(limit)}`, { limit });
  }
  resolved.sources = limit;
  resolved.chunks = limit;
  return resolved;
}

function sourceCoverageSectionOf(
  section: SourceCoverageSection['section'],
  total: number,
  kept: number,
  limit: number,
): SourceCoverageSection {
  return { section, total, kept, limit, truncated: total > kept };
}

function sourceCoverageIdListOf(ids: readonly string[]): {
  ids: string[];
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
} {
  const total = ids.length;
  const keptIds = ids.slice(0, SOURCE_COVERAGE_REQUIREMENT_ID_LIMIT);
  return {
    ids: keptIds,
    total,
    kept: keptIds.length,
    limit: SOURCE_COVERAGE_REQUIREMENT_ID_LIMIT,
    truncated: total > keptIds.length,
  };
}

function sourceCoverageHintOf(
  code: SourceCoverageHintCode,
  severity: SourceHintSeverity,
  message: string,
  refs: readonly string[] = [],
): SourceCoverageHint {
  const unique = [...new Set(refs)].sort();
  const kept = unique.slice(0, SOURCE_COVERAGE_HINT_REF_LIMIT);
  return {
    code,
    severity,
    heuristic: true,
    message,
    closeHint: SOURCE_COVERAGE_HINT_CLOSE_HINTS[code],
    refs: kept,
    refsTotal: unique.length,
    refsTruncated: unique.length > kept.length,
  };
}

function sourceCoverageBoundaryOf(): SourceCoverageBoundary {
  return {
    readOnly: true,
    writes: [],
    statement: SOURCE_COVERAGE_BOUNDARY_STATEMENT,
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '来源与来源块取自 source.recorded 投影；论证 status 与取代关系沿用 requirement/v1 的同一投影。',
    status:
      '块状态只由有效 / 被取代论证 refs 对该块 ref 的精确字符串命中决定；不按文本相似度、标题或前缀猜测。未知 chunking 给 unknown，不按 unmapped 处理。',
    hints: '提示 code 固定顺序，全部 heuristic: true 且带 closeHint，只是注意力不是结论。',
    gate: '覆盖不进入任何门禁、提案校验或完成策略；ready / complete / work close / ship 都不受覆盖影响。',
    truncation: '计数按完整数据统计；分节截断与逐块论证 id 列表截断均显式保留 total / kept / truncated。',
  };
}

/**
 * 构建 source-coverage/v1。
 *
 * 纯函数、只读：不写 state、不产生事件、不改 revision；同一 state / generatedAt / limit 输出一致。
 * 按来源块给出 mapped | superseded_only | unmapped | unknown：
 * - 有效论证 refs 精确命中块 ref → mapped；
 * - 仅被已取代论证 refs 精确命中 → superseded_only；
 * - 两者都没有 → unmapped；
 * - 来源 chunking 未知 → unknown（不重切原文，也不按 unmapped 处理）。
 * 覆盖只是注意力投影，不是验证结论，不进入任何门禁。
 */
export function buildSourceCoverage(
  state: ProjectState,
  versionRef: string,
  options: BuildSourceCoverageOptions,
): SourceCoverage {
  const limits = sourceCoverageLimitsOf(options.limit);
  const version = resolveSourceVersion(state, versionRef);
  const allSources = projectSources(state);
  const allRequirements = requirementEntriesOfVersion(state, version.id);

  const activeByRef = new Map<string, string[]>();
  const supersededByRef = new Map<string, string[]>();
  const knownChunkRefs = new Set<string>();
  for (const source of allSources) {
    if (source.chunking === 'unknown') continue;
    for (const chunk of source.chunks) knownChunkRefs.add(chunk.ref);
  }
  for (const entry of allRequirements) {
    const target = entry.status === 'active' ? activeByRef : supersededByRef;
    for (const ref of entry.refs) {
      if (!knownChunkRefs.has(ref)) continue;
      const ids = target.get(ref) ?? [];
      if (!ids.includes(entry.requirementId)) ids.push(entry.requirementId);
      target.set(ref, ids);
    }
  }

  const allChunks: SourceCoverageChunk[] = [];
  const allSourceSummaries: SourceCoverageSource[] = [];
  for (const source of allSources) {
    const sourceEntries: SourceCoverageChunk[] = [];
    if (source.chunking === 'unknown') {
      const placeholder: SourceCoverageChunk = {
        sourceId: source.sourceId,
        sourceTitle: source.title,
        chunking: source.chunking,
        ref: null,
        index: null,
        status: 'unknown',
        activeRequirementIds: [],
        supersededRequirementIds: [],
        activeCount: 0,
        supersededCount: 0,
        truncation: {
          active: { total: 0, kept: 0, limit: SOURCE_COVERAGE_REQUIREMENT_ID_LIMIT, truncated: false },
          superseded: {
            total: 0,
            kept: 0,
            limit: SOURCE_COVERAGE_REQUIREMENT_ID_LIMIT,
            truncated: false,
          },
        },
      };
      sourceEntries.push(placeholder);
    } else {
      for (const chunk of source.chunks) {
        const activeIds = activeByRef.get(chunk.ref) ?? [];
        const supersededIds = supersededByRef.get(chunk.ref) ?? [];
        const status: SourceCoverageStatus =
          activeIds.length > 0
            ? 'mapped'
            : supersededIds.length > 0
              ? 'superseded_only'
              : 'unmapped';
        const activeList = sourceCoverageIdListOf(activeIds);
        const supersededList = sourceCoverageIdListOf(supersededIds);
        sourceEntries.push({
          sourceId: source.sourceId,
          sourceTitle: source.title,
          chunking: source.chunking,
          ref: chunk.ref,
          index: chunk.index,
          status,
          activeRequirementIds: activeList.ids,
          supersededRequirementIds: supersededList.ids,
          activeCount: activeList.total,
          supersededCount: supersededList.total,
          truncation: {
            active: {
              total: activeList.total,
              kept: activeList.kept,
              limit: activeList.limit,
              truncated: activeList.truncated,
            },
            superseded: {
              total: supersededList.total,
              kept: supersededList.kept,
              limit: supersededList.limit,
              truncated: supersededList.truncated,
            },
          },
        });
      }
    }

    const byStatus: Record<SourceCoverageStatus, number> = {
      mapped: 0,
      superseded_only: 0,
      unmapped: 0,
      unknown: 0,
    };
    for (const entry of sourceEntries) byStatus[entry.status] += 1;
    const summaryStatus: SourceCoverageStatus =
      source.chunking === 'unknown'
        ? 'unknown'
        : byStatus.mapped > 0
          ? 'mapped'
          : byStatus.superseded_only > 0
            ? 'superseded_only'
            : byStatus.unmapped > 0
              ? 'unmapped'
              : 'unknown';
    allSourceSummaries.push({
      sourceId: source.sourceId,
      title: source.title,
      chunking: source.chunking,
      chunkCount: source.chunkCount,
      status: summaryStatus,
      counts: {
        chunks: sourceEntries.length,
        mapped: byStatus.mapped,
        supersededOnly: byStatus.superseded_only,
        unmapped: byStatus.unmapped,
        unknown: byStatus.unknown,
        byStatus,
      },
    });
    allChunks.push(...sourceEntries);
  }

  const byStatus: Record<SourceCoverageStatus, number> = {
    mapped: 0,
    superseded_only: 0,
    unmapped: 0,
    unknown: 0,
  };
  for (const entry of allChunks) byStatus[entry.status] += 1;

  const activeRequirements = allRequirements.filter((entry) => entry.status === 'active');
  const supersededRequirements = allRequirements.filter((entry) => entry.status !== 'active');

  const sourcesKept = allSourceSummaries.slice(0, limits.sources);
  const chunksKept = allChunks.slice(0, limits.chunks);
  const sourcesSection = sourceCoverageSectionOf(
    'sources',
    allSourceSummaries.length,
    sourcesKept.length,
    limits.sources,
  );
  const chunksSection = sourceCoverageSectionOf(
    'chunks',
    allChunks.length,
    chunksKept.length,
    limits.chunks,
  );
  const truncation: SourceCoverageTruncation = {
    truncated: sourcesSection.truncated || chunksSection.truncated,
    sources: sourcesSection,
    chunks: chunksSection,
    sections: [sourcesSection, chunksSection],
  };

  const hintMap = new Map<SourceCoverageHintCode, SourceCoverageHint>();
  const unknownSources = allSources.filter((source) => source.chunking === 'unknown');
  const supersededOnlyRefs = allChunks
    .filter((entry) => entry.status === 'superseded_only' && entry.ref !== null)
    .map((entry) => entry.ref!);
  const unmappedRefs = allChunks
    .filter((entry) => entry.status === 'unmapped' && entry.ref !== null)
    .map((entry) => entry.ref!);

  if (allSources.length === 0) {
    hintMap.set(
      'no_source',
      sourceCoverageHintOf('no_source', 'warning', '还没有记录任何来源原文。', [
        `version:${version.id}`,
      ]),
    );
  }
  if (allRequirements.length === 0) {
    hintMap.set(
      'no_requirement',
      sourceCoverageHintOf('no_requirement', 'info', '版本还没有任何论证。', [
        `version:${version.id}`,
      ]),
    );
  }
  if (supersededOnlyRefs.length > 0) {
    const listed = supersededOnlyRefs.slice(0, SOURCE_COVERAGE_HINT_REF_LIMIT);
    hintMap.set(
      'superseded_only_chunk',
      sourceCoverageHintOf(
        'superseded_only_chunk',
        'warning',
        `${supersededOnlyRefs.length} 个来源块只被已取代论证引用：${listed.join('、')}${
          supersededOnlyRefs.length > listed.length
            ? ` 等（共 ${supersededOnlyRefs.length} 块）`
            : ''
        }。`,
        supersededOnlyRefs,
      ),
    );
  }
  if (unmappedRefs.length > 0) {
    const listed = unmappedRefs.slice(0, SOURCE_COVERAGE_HINT_REF_LIMIT);
    hintMap.set(
      'unmapped_chunk',
      sourceCoverageHintOf(
        'unmapped_chunk',
        'warning',
        `${unmappedRefs.length} 个来源块没有任何有效或被取代论证引用：${listed.join('、')}${
          unmappedRefs.length > listed.length ? ` 等（共 ${unmappedRefs.length} 块）` : ''
        }。`,
        unmappedRefs,
      ),
    );
  }
  if (unknownSources.length > 0) {
    hintMap.set(
      'unknown_chunking',
      sourceCoverageHintOf(
        'unknown_chunking',
        'warning',
        `${unknownSources.length} 个来源的分块规则未知（chunking=unknown）：不重切原文，也不按未映射处理。`,
        unknownSources.map((source) => `source:${source.sourceId}`),
      ),
    );
  }
  const hints = SOURCE_COVERAGE_HINT_CODES.flatMap((code) => {
    const hint = hintMap.get(code);
    return hint === undefined ? [] : [hint];
  });

  const counts: SourceCoverageCounts = {
    sources: allSources.length,
    chunks: allChunks.length,
    mapped: byStatus.mapped,
    supersededOnly: byStatus.superseded_only,
    superseded_only: byStatus.superseded_only,
    unmapped: byStatus.unmapped,
    unknown: byStatus.unknown,
    requirements: {
      total: allRequirements.length,
      active: activeRequirements.length,
      superseded: supersededRequirements.length,
    },
    byStatus,
  };

  return {
    schemaVersion: SOURCE_COVERAGE_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: state.project.revision,
    version: {
      id: version.id,
      name: version.name,
      status: version.status,
    },
    sources: sourcesKept,
    chunks: chunksKept,
    counts,
    truncation,
    hints,
    boundary: sourceCoverageBoundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// source-draft/v1：结构校验 + 引用校验 + 命令编译
// ---------------------------------------------------------------------------

/** 草案里的一条操作：只允许 record_requirement，字段与命令同名同义。 */
export interface SourceDraftOperation {
  type: SourceDraftOperationType;
  kind: RequirementKind;
  text: string;
  sourceRefs: string[];
  refs?: string[];
  falsify?: string;
  supersedes?: string[];
  reason?: string;
}

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface SourceDraft {
  schemaVersion: typeof SOURCE_DRAFT_SCHEMA_VERSION;
  version: string;
  baseRevision: number;
  reason: string;
  intent?: string;
  proposalId?: string;
  planId?: string;
  operations: SourceDraftOperation[];
}

const SOURCE_DRAFT_FIELDS = [
  'schemaVersion',
  'version',
  'versionId',
  'baseRevision',
  'reason',
  'intent',
  'proposalId',
  'planId',
  'operations',
] as const;

const SOURCE_OPERATION_FIELDS = [
  'type',
  'kind',
  'text',
  'sourceRefs',
  'refs',
  'falsify',
  'supersedes',
  'reason',
] as const;

function sourceInvalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function sourceDraftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw sourceInvalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertSourceDraftFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw sourceInvalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function requiredSourceText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw sourceInvalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw sourceInvalid(`${field} 不能为空`, { field });
  }
  if (text.length > limit) {
    throw sourceInvalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

function optionalSourceText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredSourceText(record, key, field, limit);
}

function sourceTextArray(
  value: unknown,
  field: string,
  min: number,
  limit: number,
): string[] {
  if (!Array.isArray(value)) {
    throw sourceInvalid(`${field} 必须是数组`, { field });
  }
  if (value.length < min) {
    throw sourceInvalid(`${field} 至少需要 ${min} 条：${value.length}`, {
      field,
      count: value.length,
      min,
    });
  }
  if (value.length > limit) {
    throw sourceInvalid(`${field} 不能超过 ${limit} 条：${value.length}`, {
      field,
      count: value.length,
      limit,
    });
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const text = typeof entry === 'string' ? entry.trim() : '';
    if (text.length === 0 || text.length > REQUIREMENT_REF_MAX_LENGTH) {
      throw sourceInvalid(
        `${field}[${index}] 去空白后必须是 1–${REQUIREMENT_REF_MAX_LENGTH} 字：${text.length}`,
        { field, index, length: text.length, limit: REQUIREMENT_REF_MAX_LENGTH },
      );
    }
    if (seen.has(text)) {
      throw new DomainError('DUPLICATE', `${field} 在草案内重复：${text}`, {
        field,
        index,
        value: text,
      });
    }
    seen.add(text);
    result.push(text);
  }
  return result;
}

function parseSourceOperation(value: unknown, index: number): SourceDraftOperation {
  const field = `operations[${index}]`;
  const record = sourceDraftRecord(value, field);
  const type = record['type'];
  if (typeof type !== 'string' || !(SOURCE_DRAFT_OPERATIONS as readonly string[]).includes(type)) {
    throw sourceInvalid(
      `${field}.type 非法：${String(type)}（只允许 ${SOURCE_DRAFT_OPERATIONS.join(' / ')}）`,
      { field: `${field}.type`, type },
    );
  }
  assertSourceDraftFields(record, SOURCE_OPERATION_FIELDS, field);
  const kind = record['kind'];
  if (!isRequirementKind(kind)) {
    throw sourceInvalid(
      `${field}.kind 非法：${String(kind)}（可选 problem / evidence / boundary / alternative / assumption）`,
      { field: `${field}.kind`, kind },
    );
  }
  const text = requiredSourceText(record, 'text', `${field}.text`, REQUIREMENT_TEXT_MAX_LENGTH);
  const sourceRefs = sourceTextArray(
    record['sourceRefs'],
    `${field}.sourceRefs`,
    1,
    SOURCE_DRAFT_SOURCE_REFS_LIMIT,
  );
  const refs =
    record['refs'] === undefined
      ? undefined
      : sourceTextArray(record['refs'], `${field}.refs`, 0, SOURCE_DRAFT_REFS_LIMIT);
  const mergedRefs = [...new Set([...sourceRefs, ...(refs ?? [])])];
  if (mergedRefs.length > REQUIREMENT_REFS_LIMIT) {
    throw sourceInvalid(
      `${field}.refs 与 sourceRefs 合并去重后不能超过 ${REQUIREMENT_REFS_LIMIT} 条：${mergedRefs.length}`,
      { field: `${field}.refs`, count: mergedRefs.length, limit: REQUIREMENT_REFS_LIMIT },
    );
  }
  const falsify = optionalSourceText(
    record,
    'falsify',
    `${field}.falsify`,
    REQUIREMENT_FALSIFY_MAX_LENGTH,
  );
  if (kind === 'assumption' && falsify === undefined) {
    throw sourceInvalid(`${field}.falsify：assumption 必须给出可证伪条件`, {
      field: `${field}.falsify`,
      kind,
    });
  }
  const supersedes =
    record['supersedes'] === undefined
      ? undefined
      : sourceTextArray(
          record['supersedes'],
          `${field}.supersedes`,
          0,
          REQUIREMENT_SUPERSEDES_LIMIT,
        );
  const reason = optionalSourceText(
    record,
    'reason',
    `${field}.reason`,
    REQUIREMENT_REASON_MAX_LENGTH,
  );
  return {
    type: 'record_requirement',
    kind,
    text,
    sourceRefs,
    ...(refs === undefined ? {} : { refs }),
    ...(falsify === undefined ? {} : { falsify }),
    ...(supersedes === undefined ? {} : { supersedes }),
    ...(reason === undefined ? {} : { reason }),
  };
}

/**
 * 解析 source-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限 / 草案内唯一性校验；
 * baseRevision 与 sourceRefs / refs 命中由 buildSourceProposalCommand 对照当前上下文校验。
 */
export function parseSourceDraft(value: unknown): SourceDraft {
  const record = sourceDraftRecord(value, '草案');
  assertSourceDraftFields(record, SOURCE_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== SOURCE_DRAFT_SCHEMA_VERSION) {
    throw sourceInvalid(
      `schemaVersion 必须是 ${SOURCE_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  if (record['version'] !== undefined && record['versionId'] !== undefined) {
    throw sourceInvalid('version 与 versionId 只能提供一个', { field: 'version' });
  }
  const versionKey = record['version'] !== undefined ? 'version' : 'versionId';
  const version = requiredSourceText(
    record,
    versionKey,
    'version',
    REQUIREMENT_VERSION_REF_MAX_LENGTH,
  );
  const rawBaseRevision = record['baseRevision'];
  if (
    typeof rawBaseRevision !== 'number' ||
    !Number.isInteger(rawBaseRevision) ||
    rawBaseRevision < 0
  ) {
    throw sourceInvalid('baseRevision 必须是非负整数', {
      field: 'baseRevision',
      value: rawBaseRevision,
    });
  }
  const reason = requiredSourceText(record, 'reason', 'reason', REQUIREMENT_PROPOSAL_REASON_LIMIT);
  const intent = optionalSourceText(record, 'intent', 'intent', REQUIREMENT_INTENT_MAX_LENGTH);
  const proposalId = optionalSourceText(
    record,
    'proposalId',
    'proposalId',
    REQUIREMENT_PROPOSAL_ID_LIMIT,
  );
  const planId = optionalSourceText(record, 'planId', 'planId', REQUIREMENT_PROPOSAL_ID_LIMIT);

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw sourceInvalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw sourceInvalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > SOURCE_DRAFT_OPERATION_LIMIT) {
    throw sourceInvalid(
      `operations 不能超过 ${SOURCE_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      { field: 'operations', count: rawOperations.length, limit: SOURCE_DRAFT_OPERATION_LIMIT },
    );
  }
  const operations = rawOperations.map(parseSourceOperation);

  const seenOperations = new Map<string, number>();
  operations.forEach((operation, index) => {
    const key = `${operation.kind}\u0000${operation.text}`;
    const first = seenOperations.get(key);
    if (first !== undefined) {
      throw new DomainError(
        'DUPLICATE',
        `operations[${index}] 与 operations[${first}] 重复：${operation.kind} + 相同文本`,
        { kind: operation.kind, text: operation.text, index, firstIndex: first },
      );
    }
    seenOperations.set(key, index);
  });

  return {
    schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision: rawBaseRevision,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    operations,
  };
}

/**
 * 对照当前 source-context/v1 校验草案引用：
 * - sourceRefs 必须命中 sources[].chunks[].ref；
 * - refs 必须命中 facts[].ref；
 * 任何未命中都 fail fast，不返回半成品。
 */
export function assertSourceDraftRefs(draft: SourceDraft, context: SourceContext): void {
  const chunkRefs = new Set<string>();
  for (const source of context.sources) {
    for (const chunk of source.chunks) chunkRefs.add(chunk.ref);
  }
  const factRefs = new Set(context.facts.map((fact) => fact.ref));
  draft.operations.forEach((operation, operationIndex) => {
    for (const ref of operation.sourceRefs) {
      if (chunkRefs.has(ref)) continue;
      throw sourceInvalid(
        `operations[${operationIndex}].sourceRefs 未命中来源块：${ref}（可能是上下文截断；提高 --limit 后重试）`,
        { field: `operations[${operationIndex}].sourceRefs`, operationIndex, ref },
      );
    }
    for (const ref of operation.refs ?? []) {
      if (factRefs.has(ref)) continue;
      throw sourceInvalid(
        `operations[${operationIndex}].refs 未命中上下文 facts[].ref：${ref}（可能是上下文截断；提高 --limit 后重试）`,
        { field: `operations[${operationIndex}].refs`, operationIndex, ref },
      );
    }
  });
}

/**
 * 草案 → 命令。
 *
 * 只编译白名单命令 record_requirement；sourceRefs 与 refs 按顺序去重并入命令 refs。
 * 不执行命令，也不检查版本或实体是否存在。
 */
export function sourceDraftCommands(versionId: string, draft: SourceDraft): Command[] {
  return draft.operations.map((operation) => ({
    type: 'record_requirement',
    versionId,
    kind: operation.kind,
    text: operation.text,
    refs: [...new Set([...operation.sourceRefs, ...(operation.refs ?? [])])],
    ...(operation.falsify === undefined ? {} : { falsify: operation.falsify }),
    ...(operation.supersedes === undefined ? {} : { supersedes: operation.supersedes }),
    ...(operation.reason === undefined ? {} : { reason: operation.reason }),
  }));
}

export interface SourceProposalFinding {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  operationIndex: number | null;
  ref: string | null;
  commandIndex: number | null;
  entityId: string | null;
}

function sourcePlanFinding(finding: {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  commandIndex: number | null;
  entityId: string | null;
}): SourceProposalFinding {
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

export interface BuildSourceProposalInput {
  /** 草案 JSON；结构见 SourceDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface SourceProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标版本。 */
  versionId: string;
  /** 内嵌的 record_requirement 条数。 */
  operationCount: number;
  blocking: number;
  warning: number;
  findings: SourceProposalFinding[];
}

export type BuildSourceProposalResult =
  | (SourceProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (SourceProposalSummary & { ok: false });

/**
 * 把 source-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构 / 长度 / 白名单由 parseSourceDraft 校验；
 * - baseRevision 必须等于当前 revision，否则抛 VERSION_CONFLICT；
 * - sourceRefs 必须命中来源块、refs 必须命中 facts[].ref，否则抛 INVALID_ARGUMENT；
 * - 版本存在性 / 状态 / supersedes 等领域语义由命令层 checkPlan / simulatePlan 预演校验；
 * - 只记录提案，不批准、不执行内嵌命令。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildSourceProposalCommand(
  state: ProjectState,
  input: BuildSourceProposalInput,
  context: CommandContext,
): BuildSourceProposalResult {
  const draft = parseSourceDraft(input.draft);
  const version = resolveSourceVersion(state, draft.version);
  const sourceContext = buildSourceContext(state, version.id, {
    generatedAt: state.project.updatedAt,
  });
  if (draft.baseRevision !== sourceContext.baseRevision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${sourceContext.baseRevision}，请重新读取 source context`,
      {
        baseRevision: draft.baseRevision,
        currentRevision: sourceContext.baseRevision,
        versionId: version.id,
      },
    );
  }
  assertSourceDraftRefs(draft, sourceContext);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw sourceInvalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  const commands = sourceDraftCommands(version.id, draft);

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
  const findings = built.findings.map(sourcePlanFinding);
  const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
  const warning = findings.length - blocking;

  if (!built.ok) {
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: version.id,
      operationCount: commands.length,
      blocking,
      warning,
      findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: version.id,
    operationCount: commands.length,
    blocking,
    warning,
    findings,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
