import { describe, expect, it } from 'vitest';
import {
  INCEPTION_CONTEXT_SCHEMA_VERSION,
  ProjectService,
  createSequentialIds,
  createSteppingClock,
  type DomainEvent,
} from '@project-engine/core';
import {
  INCEPTION_READ_ONLY_NOTE,
  inceptionCommandHints,
  inceptionCountLines,
  inceptionDraftCommand,
  inceptionErrorText,
  inceptionInquiryEmptyText,
  inceptionRequirementEmptyText,
  inceptionSourceEmptyText,
  inceptionSourceViews,
  inceptionTruncationLines,
  inceptionTruncationViews,
  inceptionView,
  readInceptionContext,
} from '../src/pages/inception';

const FIXED_START = '2026-12-21T09:00:00.000Z';
const GENERATED_AT = '2026-12-21T00:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T5 开题', status: 'in_progress' },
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
  svc.dispatch({ type: 'update_node', nodeId: event.nodeId, patch: { goal: '用户可以登录' } });
  return event.nodeId;
}

function recordSource(svc: ProjectService, title: string, text: string): string {
  const events = svc.dispatch({ type: 'record_source', title, text });
  const event = events.find((entry: DomainEvent) => entry.type === 'source.recorded');
  return String(event!.payload['sourceId']);
}

function recordRequirement(
  svc: ProjectService,
  versionId: string,
  kind: 'problem' | 'evidence',
  text: string,
  refs: string[],
): string {
  return svc.dispatch({
    type: 'record_requirement',
    versionId,
    kind,
    text,
    ...(refs.length === 0 ? {} : { refs }),
  })[0]!.payload['requirementId'] as string;
}

function recordInquiry(svc: ProjectService, versionId: string, question: string): string {
  return String(
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: versionId,
      question,
      options: [{ label: '做' }, { label: '不做', tradeoff: '范围更小' }],
      recommendationIndex: 1,
      blocking: true,
    })[0]!.payload['inquiryId'],
  );
}

function setup(): {
  svc: ProjectService;
  version: string;
  sourceId: string;
  refs: string[];
} {
  const svc = makeService();
  const version = addVersion(svc);
  const text = ['第一段登录需求', '第二段错误提示', '第三段权限']
    .map((part, index) => `${part}：${String(index + 1).repeat(1200)}`)
    .join('\n\n');
  const sourceId = recordSource(svc, '登录 PRD', text);
  const refs = Array.from({ length: 3 }, (_, index) => `source:${sourceId}:c${index + 1}`);
  recordRequirement(svc, version, 'problem', '登录失败没有提示', [refs[0]!]);
  recordRequirement(svc, version, 'evidence', '观察记录支持这个问题', [refs[1]!]);
  recordInquiry(svc, version, '是否需要短信登录？');
  return { svc, version, sourceId, refs };
}

describe('开题：inception-context/v1 只读展示', () => {
  it('Demo：版本页列出来源块、现有论证、待答问询与一条可复制的 inception draft 命令', () => {
    const { svc, version, sourceId, refs } = setup();
    const before = JSON.stringify(svc.state);
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const context = readInceptionContext(svc.state, version, { generatedAt: GENERATED_AT });
    const view = inceptionView(context);

    // 只读：同一投影不写 state、不改 revision、不产生事件。
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(INCEPTION_READ_ONLY_NOTE).toContain('只读');

    expect(view.schemaVersion).toBe(INCEPTION_CONTEXT_SCHEMA_VERSION);
    expect(view.baseRevision).toBe(revision);
    expect(view.versionName).toBe('V1.0');
    expect(view.promiseText).toBe('用户可以登录');
    expect(view.expectationText).toContain('尚未定义版本预期');

    expect(view.sources.map((entry) => entry.sourceId)).toEqual([sourceId]);
    expect(view.sources[0]?.chunks.map((chunk) => chunk.ref)).toEqual(refs);
    expect(view.sources[0]?.chunkRefsText).toContain(refs[0]!);
    expect(view.sourceEmptyText).toBeNull();

    expect(view.requirements).toHaveLength(2);
    expect(view.requirements[0]?.kindLabel).toBe('问题');
    expect(view.requirements[0]?.statusLabel).toBe('有效');
    expect(view.requirements[0]?.refsText).toContain(refs[0]!);
    expect(view.requirementEmptyText).toBeNull();

    expect(view.inquiries).toHaveLength(1);
    expect(view.inquiries[0]?.entry.question).toBe('是否需要短信登录？');
    expect(view.inquiries[0]?.blockingText).toBe('阻塞');
    expect(view.inquiries[0]?.recommendationText).toContain('不做');
    expect(view.inquiryEmptyText).toBeNull();

    expect(view.commands).toHaveLength(1);
    expect(view.commands[0]?.command).toBe(
      `rdhub inception draft ${version} --out inception-draft.json`,
    );
    expect(view.commands[0]?.command).toContain('inception draft');
    expect(view.commands[0]?.note).toContain('页面不执行');
    expect(inceptionDraftCommand(version)).toBe(view.commands[0]?.command);
    expect(inceptionCommandHints(context).map((hint) => hint.key)).toEqual(['draft']);

    // 规则原样来自投影；提示顺序与 core 一致，不重排。
    expect(view.rules).toEqual([...context.rules]);
    expect(view.hints.map((entry) => entry.hint.code)).toEqual(
      context.hints.map((hint) => hint.code),
    );
    expect(view.hints.some((entry) => entry.label === '未答问询')).toBe(true);
  });

  it('截断显式：每节 kept/total 来自 core，遍历顺序沿用投影字段顺序', () => {
    const { svc, version } = setup();
    const context = readInceptionContext(svc.state, version, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    const view = inceptionView(context);

    expect(context.truncation.sources).toEqual({ total: 1, kept: 1, limit: 1, truncated: false });
    expect(context.truncation.requirements).toEqual({
      total: 2,
      kept: 1,
      limit: 1,
      truncated: true,
    });
    expect(view.truncationLines).toEqual([
      '现有论证已截断：只显示 1/2（上限 1）；计数仍按全量。',
    ]);
    expect(view.truncations.map((entry) => entry.key)).toEqual(
      Object.keys(context.truncation),
    );
    expect(
      view.truncations.find((entry) => entry.key === 'requirements')?.text,
    ).toContain('计数仍按全量');
    // 计数按全量，不按截断后的列表。
    expect(inceptionCountLines(context).join('\n')).toContain('未答问询 1 条');
  });

  it('未知分块规则与块数不一致显式显示，不补齐、不重切', () => {
    const [view] = inceptionSourceViews({
      sources: [
        {
          sourceId: 'source:old',
          title: '旧来源',
          uri: null,
          chunking: 'unknown',
          chunkCount: 2,
          chunks: [{ ref: 'source:old:c1', index: 1, text: '一' }],
        },
      ],
    });

    expect(view?.chunkingText).toContain('unknown');
    expect(view?.chunkingText).toContain('不按新规则重切');
    expect(view?.chunkMismatchText).toContain('块数不一致');
    expect(view?.chunkMismatchText).toContain('2');
    expect(view?.chunkMismatchText).toContain('1');
  });

  it('空态与错误文案固定；未知版本直接报 DomainError', () => {
    const svc = makeService();
    const version = addVersion(svc);
    const context = readInceptionContext(svc.state, version, { generatedAt: GENERATED_AT });

    expect(inceptionSourceEmptyText(context)).toContain('还没有记录任何来源原文');
    expect(inceptionRequirementEmptyText(context)).toContain('还没有任何需求论证');
    expect(inceptionInquiryEmptyText(context)).toBe('当前版本范围内没有未回答问询。');
    expect(inceptionTruncationLines(context)).toEqual([]);
    expect(inceptionTruncationViews(context)).toHaveLength(6);

    const caught = (() => {
      try {
        readInceptionContext(svc.state, 'missing-version', { generatedAt: GENERATED_AT });
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(caught).not.toBeNull();
    expect(inceptionErrorText(caught)).toContain('NODE_NOT_FOUND');
  });
});
