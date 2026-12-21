import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  SOURCE_COVERAGE_SCHEMA_VERSION,
  SOURCE_SCHEMA_VERSION,
  createSequentialIds,
  createSteppingClock,
  type DomainEvent,
} from '@project-engine/core';
import {
  SOURCE_DRAFT_COMMAND,
  SOURCE_READ_ONLY_NOTE,
  groupSourceViews,
  readSourceProjection,
  sourceChunkViews,
  sourceCoverageCountViews,
  sourceCoverageSummaryText,
  sourceDraftCommandView,
  sourceEmptyText,
  sourceErrorText,
  sourceTruncationLines,
  unmappedChunkEmptyText,
  unmappedChunkViews,
} from '../src/pages/source';

const FIXED_START = '2026-12-01T09:00:00.000Z';
const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T5 需求源头', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function addVersion(svc: ProjectService): string {
  const events = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name: 'V1.0', type: 'version' },
  });
  const event = events.find((entry) => entry.nodeId !== null);
  if (!event?.nodeId) throw new Error('缺少创建事件');
  return event.nodeId;
}

function recordRequirement(
  svc: ProjectService,
  versionId: string,
  kind: 'problem' | 'evidence' | 'boundary',
  text: string,
  extra: Record<string, unknown> = {},
): string {
  return svc.dispatch({
    type: 'record_requirement',
    versionId,
    kind,
    text,
    ...extra,
  })[0]!.payload['requirementId'] as string;
}

function recordFiveChunkSource(svc: ProjectService): { sourceId: string; refs: string[] } {
  const text = ['一', '二', '三', '四', '五']
    .map((label, index) => `第${label}段：${String(index + 1).repeat(1200)}`)
    .join('\n\n');
  const events = svc.dispatch({ type: 'record_source', title: '登录 PRD', text });
  const sourceId = String(
    events.find((entry: DomainEvent) => entry.type === 'source.recorded')!.payload['sourceId'],
  );
  return {
    sourceId,
    refs: Array.from({ length: 5 }, (_, index) => `source:${sourceId}:c${index + 1}`),
  };
}

describe('需求源头：source/v1 + source-coverage/v1 只读展示', () => {
  it('Demo：5 块来源 2 mapped / 1 superseded_only / 2 unmapped，列出未映射块与草案命令', () => {
    const svc = makeService();
    const version = addVersion(svc);
    const { sourceId, refs } = recordFiveChunkSource(svc);

    const oldId = recordRequirement(svc, version, 'evidence', '旧论证只引用第三块', {
      refs: [refs[2]!],
    });
    recordRequirement(svc, version, 'problem', '问题引用第一块', {
      refs: [refs[0]!],
      supersedes: [oldId],
    });
    recordRequirement(svc, version, 'boundary', '边界引用第二块', { refs: [refs[1]!] });

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const before = JSON.stringify(svc.state);

    const view = readSourceProjection(svc.state, version, { generatedAt: GENERATED_AT });
    expect(view.sources[0]?.schemaVersion).toBe(SOURCE_SCHEMA_VERSION);
    expect(view.coverage.schemaVersion).toBe(SOURCE_COVERAGE_SCHEMA_VERSION);
    expect(view.coverage.boundary.readOnly).toBe(true);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    expect(view.coverage.chunks.map((chunk) => chunk.status)).toEqual([
      'mapped',
      'mapped',
      'superseded_only',
      'unmapped',
      'unmapped',
    ]);

    const counts = sourceCoverageCountViews(view.coverage);
    expect(counts.map((entry) => [entry.status, entry.count])).toEqual([
      ['mapped', 2],
      ['superseded_only', 1],
      ['unmapped', 2],
      ['unknown', 0],
    ]);
    expect(sourceCoverageSummaryText(view.coverage)).toContain('来源 1 个');
    expect(sourceCoverageSummaryText(view.coverage)).toContain('未映射 2');

    const unmapped = unmappedChunkViews(view.coverage);
    expect(unmapped.map((entry) => entry.label)).toEqual([refs[3], refs[4]]);
    expect(unmapped.every((entry) => entry.statusLabel === '未映射')).toBe(true);
    expect(sourceChunkViews(view.coverage)).toHaveLength(5);

    const groups = groupSourceViews(view.sources, view.coverage);
    expect(groups.map((group) => group.status)).toEqual(['mapped']);
    expect(groups[0]?.sources[0]?.source.sourceId).toBe(sourceId);
    expect(groups[0]?.sources[0]?.text).toContain('第一段');

    expect(sourceDraftCommandView()).toEqual({
      command: SOURCE_DRAFT_COMMAND,
      note: expect.stringContaining('页面不执行'),
    });
    expect(SOURCE_READ_ONLY_NOTE).toContain('只读');
  });

  it('截断文案来自 core 的 total / kept / limit，计数仍按全量', () => {
    const svc = makeService();
    const version = addVersion(svc);
    recordFiveChunkSource(svc);
    const view = readSourceProjection(svc.state, version, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });

    expect(view.coverage.chunks).toHaveLength(1);
    expect(view.coverage.counts.chunks).toBe(5);
    expect(sourceTruncationLines(view.coverage)).toEqual([
      '来源块已截断：只显示 1/5（上限 1）；计数仍按全量。',
    ]);
    expect(unmappedChunkViews(view.coverage)).toHaveLength(1);
    expect(view.coverage.counts.unmapped).toBe(5);
  });

  it('空态与错误文案固定：无来源 / 未知版本直接报 DomainError', () => {
    const svc = makeService();
    const version = addVersion(svc);
    const view = readSourceProjection(svc.state, version, { generatedAt: GENERATED_AT });

    expect(view.coverage.counts.sources).toBe(0);
    expect(sourceEmptyText(view.coverage)).toContain('还没有记录任何来源原文');
    expect(unmappedChunkEmptyText(view.coverage)).toBe('还没有来源块。');

    const caught = (() => {
      try {
        readSourceProjection(svc.state, 'missing-version', { generatedAt: GENERATED_AT });
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(caught).not.toBeNull();
    expect(sourceErrorText(caught)).toContain('NODE_NOT_FOUND');
  });
});
