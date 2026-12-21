import { describe, expect, it } from 'vitest';
import {
  SOURCE_CHUNK_MAX_LENGTH,
  SOURCE_CHUNKING_VERSION,
  SOURCE_SCHEMA_VERSION,
  SOURCE_TEXT_MAX_LENGTH,
  chunkSourceText,
  projectSources,
  sourceOf,
  type Command,
  type DomainEvent,
  type ProjectState,
} from '../src/index.js';
import { catchDomainError, makeService } from './helpers.js';

type Service = ReturnType<typeof makeService>;

function entitySnapshot(state: ProjectState): string {
  return JSON.stringify({
    items: state.items,
    systems: state.systems,
    versions: state.versions,
    goals: state.goals,
    progressRecords: state.progressRecords,
    expectations: state.expectations,
    itemActivities: state.itemActivities,
    itemParents: state.itemParents,
    dependencies: state.dependencies,
    systemLinks: state.systemLinks,
    systemRelations: state.systemRelations,
  });
}

function legacySourceEvent(
  svc: Service,
  payload: Record<string, unknown>,
  overrides: Partial<DomainEvent> = {},
): DomainEvent {
  return {
    eventId: 'event-legacy-source',
    projectId: svc.state.project.id,
    nodeId: null,
    actorId: 'legacy-user',
    actorType: 'user',
    type: 'source.recorded',
    projectRevision: svc.revision + 1,
    occurredAt: '2026-12-01T00:00:00.000Z',
    payload,
    correlationId: null,
    reason: null,
    ...overrides,
  };
}

describe('来源 source/v1', () => {
  it('协议版本与上限固定', () => {
    expect(SOURCE_SCHEMA_VERSION).toBe('source/v1');
    expect(SOURCE_TEXT_MAX_LENGTH).toBe(20000);
    expect(SOURCE_CHUNK_MAX_LENGTH).toBe(2000);
    expect(SOURCE_CHUNKING_VERSION).toBe('paragraph-2000/v1');
  });

  it('分块规则固定：CRLF→LF、空行分段累积、超长单段按 2000 硬切，重复调用完全一致', () => {
    const text = `第一段\r\n\r\n第二段\r\n\r\n${'字'.repeat(4500)}`;
    const first = chunkSourceText(text);
    const second = chunkSourceText(text);
    expect(first).toEqual(second);
    expect(first).toHaveLength(4);
    expect(first[0]).toBe('第一段\n\n第二段');
    expect(first[1]).toHaveLength(2000);
    expect(first[2]).toHaveLength(2000);
    expect(first[3]).toHaveLength(500);
    for (const chunk of first) {
      expect(chunk.length).toBeLessThanOrEqual(SOURCE_CHUNK_MAX_LENGTH);
    }

    const paragraphs = Array.from({ length: 80 }, (_, index) => `${String(index).padStart(2, '0')}${'甲'.repeat(90)}`);
    const chunks = chunkSourceText(paragraphs.join('\n\n'));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(SOURCE_CHUNK_MAX_LENGTH);
    }
  });

  it('record_source 只追加一条 source.recorded：revision +1，其它实体不变', () => {
    const svc = makeService('来源项目');
    const beforeEntities = entitySnapshot(svc.state);
    const beforeRevision = svc.revision;
    const beforeEvents = svc.state.events.length;

    const events = svc.dispatch({
      type: 'record_source',
      title: '  登录 PRD  ',
      text: '  第一段\r\n\r\n第二段  ',
      uri: '  repo://docs/prd.md  ',
      reason: '  需求原文  ',
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('source.recorded');
    expect(events[0]!.nodeId).toBeNull();
    expect(svc.revision).toBe(beforeRevision + 1);
    expect(svc.state.events).toHaveLength(beforeEvents + 1);
    expect(entitySnapshot(svc.state)).toBe(beforeEntities);
    expect(events[0]!.payload).toMatchObject({
      title: '登录 PRD',
      text: '第一段\r\n\r\n第二段',
      uri: 'repo://docs/prd.md',
      chunking: SOURCE_CHUNKING_VERSION,
      reason: '需求原文',
    });
    expect(typeof events[0]!.payload['sourceId']).toBe('string');

    const sources = projectSources(svc.state);
    expect(sources).toHaveLength(1);
    const source = sources[0]!;
    expect(source).toMatchObject({
      schemaVersion: SOURCE_SCHEMA_VERSION,
      title: '登录 PRD',
      uri: 'repo://docs/prd.md',
      chunking: SOURCE_CHUNKING_VERSION,
      chunkCount: 1,
      chunkRefs: [`source:${source.sourceId}:c1`],
    });
    expect(source.chunks[0]).toMatchObject({
      ref: `source:${source.sourceId}:c1`,
      index: 1,
      text: '第一段\n\n第二段',
    });
    // 同一 revision 重复投影完全稳定。
    expect(projectSources(svc.state)).toEqual(sources);
  });

  it('拒绝空文本 / 超长文本 / 缺标题，错误码固定且不落库', () => {
    const svc = makeService('来源校验');
    const revision = svc.revision;
    const events = svc.state.events.length;

    for (const command of [
      { type: 'record_source', title: '标题', text: '   ' },
      { type: 'record_source', title: '标题', text: '字'.repeat(SOURCE_TEXT_MAX_LENGTH + 1) },
      { type: 'record_source', title: '   ', text: '正文' },
      { type: 'record_source', text: '正文' },
      { type: 'record_source', title: '标题', text: '正文', uri: 'u'.repeat(1001) },
      { type: 'record_source', title: '标题', text: '正文', reason: 'r'.repeat(2001) },
    ]) {
      const error = catchDomainError(() => svc.dispatch(command as unknown as Command));
      expect(error.code).toBe('INVALID_ARGUMENT');
    }

    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(events);
    expect(projectSources(svc.state)).toEqual([]);
  });

  it('未知来源抛 NODE_NOT_FOUND 并带 sourceId 详情，不返回空对象', () => {
    const svc = makeService('来源查询');
    const missing = catchDomainError(() => sourceOf(svc.state, 'source-missing'));
    expect(missing.code).toBe('NODE_NOT_FOUND');
    expect(missing.details).toMatchObject({ sourceId: 'source-missing' });

    const missingChunk = catchDomainError(() =>
      sourceOf(svc.state, 'source:source-missing:c1'),
    );
    expect(missingChunk.code).toBe('NODE_NOT_FOUND');
    expect(missingChunk.details).toMatchObject({ sourceId: 'source-missing' });
  });

  it('事件里的未知 chunking 显示 unknown 且不按新规则重切', () => {
    const svc = makeService('来源兼容');
    const text = '甲'.repeat(4500);
    const stateWithUnknown: ProjectState = {
      ...svc.state,
      events: [
        ...svc.state.events,
        legacySourceEvent(svc, {
          sourceId: 'source-legacy',
          title: '旧来源',
          text,
          uri: null,
          chunking: 'future/v9',
          reason: null,
        }),
      ],
    };

    const sources = projectSources(stateWithUnknown);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      sourceId: 'source-legacy',
      chunking: 'unknown',
      chunks: [],
      chunkRefs: [],
      chunkCount: 0,
      text,
    });
    expect(sourceOf(stateWithUnknown, 'source:source-legacy:c1').sourceId).toBe(
      'source-legacy',
    );
  });

  it('来源投影只来自事件，不写实体表；演示引用 source:<id>:c1..cn', () => {
    const svc = makeService('来源演示');
    const beforeEntities = entitySnapshot(svc.state);
    const text = Array.from({ length: 30 }, (_, index) => `${index}:${'需'.repeat(120)}`).join('\n\n');
    svc.dispatch({
      type: 'record_source',
      title: '登录 PRD',
      text,
      uri: 'repo://prd.md',
    });

    expect(entitySnapshot(svc.state)).toBe(beforeEntities);
    const sources = projectSources(svc.state);
    expect(sources).toHaveLength(1);
    const source = sources[0]!;
    expect(source.chunkCount).toBeGreaterThan(1);
    expect(source.chunkRefs).toEqual(
      Array.from({ length: source.chunkCount }, (_, index) => `source:${source.sourceId}:c${index + 1}`),
    );
    expect(sourceOf(svc.state, source.sourceId)).toEqual(source);
    expect(sourceOf(svc.state, `source:${source.sourceId}:c2`)).toEqual(source);
    expect(sourceOf(svc.state, '登录 PRD')).toEqual(source);
    // 不存在的 source/v1 实体表字段：文本只存在事件与投影中。
    expect('sources' in svc.state).toBe(false);
  });
});
