import { DomainError } from './errors.js';
import type { DomainEvent, ProjectState } from './types.js';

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
