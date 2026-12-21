import { describe, expect, it } from 'vitest';
import {
  REQUIREMENT_CONTEXT_SCHEMA_VERSION,
  SOURCE_CHUNK_MAX_LENGTH,
  SOURCE_CHUNKING_VERSION,
  SOURCE_CONTEXT_SCHEMA_VERSION,
  SOURCE_COVERAGE_SCHEMA_VERSION,
  SOURCE_COVERAGE_BOUNDARY_STATEMENT,
  SOURCE_COVERAGE_HINT_CODES,
  SOURCE_DRAFT_OPERATION_LIMIT,
  SOURCE_DRAFT_SCHEMA_VERSION,
  SOURCE_DRAFT_SOURCE_REFS_LIMIT,
  SOURCE_SCHEMA_VERSION,
  SOURCE_TEXT_MAX_LENGTH,
  ProjectService,
  assertSourceDraftRefs,
  buildRequirement,
  buildRequirementContext,
  buildSourceContext,
  buildSourceCoverage,
  buildSourceProposalCommand,
  chunkSourceText,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseSourceDraft,
  projectSources,
  requirementEntriesOfVersion,
  sourceDraftCommands,
  sourceOf,
  type Command,
  type DomainEvent,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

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

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'source-propose', type: 'agent' },
  });
}

function addVersion(svc: ProjectService, name = 'V1.0', delivery = '玩家可以完成一局'): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function addGoal(svc: ProjectService, versionId: string, name: string): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
  })[0]!.nodeId!;
}

/** 3 段 PRD，每段 >1000 字，确保分块结果是 c1..c3。 */
function recordThreeChunkPrd(svc: ProjectService): { sourceId: string; refs: string[] } {
  const text = [
    `第一段：${'甲'.repeat(1200)}`,
    `第二段：${'乙'.repeat(1200)}`,
    `第三段：${'丙'.repeat(1200)}`,
  ].join('\n\n');
  const events = svc.dispatch({ type: 'record_source', title: '登录 PRD', text });
  const payload = events.find((event) => event.type === 'source.recorded')!.payload;
  const sourceId = String(payload['sourceId']);
  return {
    sourceId,
    refs: [`source:${sourceId}:c1`, `source:${sourceId}:c2`, `source:${sourceId}:c3`],
  };
}

function draft(
  version: string,
  baseRevision: number,
  operations: unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision,
    reason: '从来源提取承诺与边界',
    operations,
    ...overrides,
  };
}

function applyProposal(service: ProjectService, proposalId: string): ProjectService {
  const record = service.state.events
    .filter((event) => event.type === 'plan.proposed')
    .map((event) => event.payload as Record<string, unknown>)
    .find((payload) => payload['proposalId'] === proposalId);
  if (record === undefined) throw new Error(`提案不存在：${proposalId}`);
  const commands = record['commands'] as Command[];
  const applied = new ProjectService(service.state, {
    context: {
      ids: createSequentialIds(5000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'plan-apply', type: 'agent' },
      plan: { id: String(record['planId']), reason: String(record['reason']) },
    },
  });
  for (const command of commands) applied.dispatch(command);
  return applied;
}

describe('来源上下文 source-context/v1', () => {
  it('只读且确定：baseRevision / 来源分块 / 承诺子句 / 目标事项 / 现有论证 / 未答问询 / facts / hints', () => {
    const svc = makeService('来源上下文');
    const version = addVersion(svc);
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '玩家能完成一局',
    });
    const { sourceId, refs } = recordThreeChunkPrd(svc);
    const goal = addGoal(svc, version, '登录目标');
    const item = addNode(svc, version, '登录事项');
    svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'problem',
      text: '玩家不知道怎么开始',
      refs: [refs[0]!],
    });
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: version,
      question: '登录失败提示什么？',
      options: [{ label: '错误码' }],
      blocking: true,
    });

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const entityBefore = JSON.stringify({
      items: svc.state.items,
      versions: svc.state.versions,
      goals: svc.state.goals,
    });

    const first = buildSourceContext(svc.state, version, { generatedAt: GENERATED_AT });
    const second = buildSourceContext(svc.state, 'V1.0', { generatedAt: GENERATED_AT });

    expect(second).toEqual(first);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(
      JSON.stringify({
        items: svc.state.items,
        versions: svc.state.versions,
        goals: svc.state.goals,
      }),
    ).toBe(entityBefore);

    expect(first.schemaVersion).toBe(SOURCE_CONTEXT_SCHEMA_VERSION);
    expect(first.baseRevision).toBe(revision);
    expect(first.version).toMatchObject({
      id: version,
      name: 'V1.0',
      promise: '玩家可以完成一局',
      expectation: '玩家能完成一局',
    });
    expect(first.sources).toHaveLength(1);
    expect(first.sources[0]).toMatchObject({
      sourceId,
      title: '登录 PRD',
      chunkCount: 3,
    });
    expect(first.sources[0]!.chunks.map((chunk) => chunk.ref)).toEqual(refs);
    expect(first.clauses).toEqual([
      {
        key: 'delivery',
        ref: 'clause:delivery',
        text: '玩家可以完成一局',
        source: 'delivery',
        goalIds: [],
        covered: false,
        explained: false,
        decision: null,
      },
    ]);
    expect(first.goals.map((entry) => entry.id)).toEqual([goal]);
    expect(first.items.map((entry) => entry.id)).toEqual([item]);
    expect(first.requirements).toHaveLength(1);
    expect(first.requirements[0]).toMatchObject({
      kind: 'problem',
      status: 'active',
      refs: [refs[0]!],
    });
    expect(first.inquiries).toHaveLength(1);
    expect(first.inquiries[0]).toMatchObject({ blocking: true });

    const factRefs = first.facts.map((fact) => fact.ref);
    expect(new Set(factRefs).size).toBe(factRefs.length);
    for (const ref of [
      `source:${sourceId}`,
      'clause:delivery',
      `goal:${goal}`,
      `item:${item}`,
      `requirement:${first.requirements[0]!.requirementId}`,
      `inquiry:${first.inquiries[0]!.id}`,
    ]) {
      expect(factRefs).toContain(ref);
    }
    expect(new Set(first.facts.map((fact) => fact.kind))).toEqual(
      new Set(['source', 'clause', 'goal', 'item', 'requirement', 'inquiry']),
    );
    expect(first.counts.requirements).toMatchObject({
      total: 1,
      active: 1,
      superseded: 0,
      byKind: { problem: 1, evidence: 0, boundary: 0, alternative: 0, assumption: 0 },
    });
    expect(first.hints.map((hint) => hint.code)).toContain('open_inquiry');
    for (const hint of first.hints) expect(hint.heuristic).toBe(true);
    expect(first.draft).toMatchObject({
      schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
      command: 'record_requirement',
      operations: ['record_requirement'],
      referenceSource: 'sources[].chunks[].ref',
      factSource: 'facts[].ref',
    });
    expect(first.boundary.readOnly).toBe(true);
    expect(first.boundary.writes).toEqual([]);
  });

  it('--limit 截断每节且计数反映全量；空项目给 no_source / no_requirement 提示', () => {
    const svc = makeService('来源截断');
    const version = addVersion(svc);
    expect(buildSourceContext(svc.state, version, { generatedAt: GENERATED_AT }).hints.map((h) => h.code))
      .toEqual(['no_source', 'no_requirement']);

    recordThreeChunkPrd(svc);
    addGoal(svc, version, '目标 1');
    addGoal(svc, version, '目标 2');
    addNode(svc, version, '事项 1');
    addNode(svc, version, '事项 2');
    for (const text of ['论证 1', '论证 2']) {
      svc.dispatch({ type: 'record_requirement', versionId: version, kind: 'evidence', text });
    }

    const built = buildSourceContext(svc.state, version, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    expect(built.sources).toHaveLength(1);
    expect(built.goals).toHaveLength(1);
    expect(built.items).toHaveLength(1);
    expect(built.requirements).toHaveLength(1);
    expect(built.truncation.sources).toMatchObject({ total: 1, kept: 1 });
    expect(built.truncation.goals).toMatchObject({ total: 2, kept: 1, truncated: true });
    expect(built.truncation.items).toMatchObject({ total: 2, kept: 1, truncated: true });
    expect(built.truncation.requirements).toMatchObject({ total: 2, kept: 1, truncated: true });
    expect(built.counts.goals).toMatchObject({ total: 2, kept: 1 });
    expect(built.counts.items).toMatchObject({ total: 2, kept: 1 });
    expect(built.counts.requirements).toMatchObject({ total: 2, active: 2 });
    expect(
      catchDomainError(() => buildSourceContext(svc.state, version, { generatedAt: GENERATED_AT, limit: 0 })).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('未知版本稳定报错', () => {
    const svc = makeService('来源上下文');
    const missing = catchDomainError(() =>
      buildSourceContext(svc.state, 'version-missing', { generatedAt: GENERATED_AT }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');
  });
});

describe('来源草案 source-draft/v1', () => {
  it('只允许 record_requirement，sourceRefs 与 refs 按顺序去重并入命令 refs', () => {
    const parsed = parseSourceDraft({
      schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
      version: '  V1.0  ',
      baseRevision: 4,
      reason: '  从 PRD 提取承诺与边界  ',
      intent: '  只写论证  ',
      proposalId: ' proposal:1 ',
      operations: [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '  玩家不知道怎么开始  ',
          sourceRefs: [' source:s1:c1 ', 'source:s1:c2'],
          refs: ['source:s1:c2', 'goal:g1'],
        },
        {
          type: 'record_requirement',
          kind: 'assumption',
          text: '玩家会回来',
          sourceRefs: ['source:s1:c3'],
          falsify: '  次日留存低于 10%  ',
          reason: '  来自数据  ',
        },
      ],
    });

    expect(parsed).toMatchObject({
      version: 'V1.0',
      baseRevision: 4,
      reason: '从 PRD 提取承诺与边界',
      intent: '只写论证',
      proposalId: 'proposal:1',
    });
    expect(parsed.operations[0]).toMatchObject({
      type: 'record_requirement',
      kind: 'problem',
      text: '玩家不知道怎么开始',
      sourceRefs: ['source:s1:c1', 'source:s1:c2'],
      refs: ['source:s1:c2', 'goal:g1'],
    });
    expect(sourceDraftCommands('version_1', parsed)).toEqual([
      {
        type: 'record_requirement',
        versionId: 'version_1',
        kind: 'problem',
        text: '玩家不知道怎么开始',
        refs: ['source:s1:c1', 'source:s1:c2', 'goal:g1'],
      },
      {
        type: 'record_requirement',
        versionId: 'version_1',
        kind: 'assumption',
        text: '玩家会回来',
        refs: ['source:s1:c3'],
        falsify: '次日留存低于 10%',
        reason: '来自数据',
      },
    ]);
  });

  it('非白名单命令、未知字段、未知 kind、sourceRefs 超限、assumption 缺 falsify 都拒绝', () => {
    const parse = (value: Record<string, unknown>) =>
      catchDomainError(() => parseSourceDraft(value));
    const op = {
      type: 'record_requirement',
      kind: 'problem',
      text: '问题',
      sourceRefs: ['source:s1:c1'],
    };

    expect(parse(draft('V1.0', 0, [])).code).toBe('INVALID_ARGUMENT');
    for (const badType of ['record_goal', 'delete_node', 'record_requirement_extra', undefined]) {
      const error = parse(draft('V1.0', 0, [{ ...op, type: badType }]));
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.message).toContain('type');
    }
    expect(parse(draft('V1.0', 0, [{ ...op, extra: 1 }])).message).toContain('未知字段');
    expect(parse(draft('V1.0', 0, [op], { extra: 1 })).message).toContain('未知字段');
    expect(parse(draft('V1.0', 0, [{ ...op, kind: 'guess' }])).message).toContain('kind');
    expect(parse(draft('V1.0', 0, [{ ...op, sourceRefs: [] }])).message).toContain(
      'sourceRefs',
    );
    expect(
      parse(
        draft('V1.0', 0, [
          {
            ...op,
            sourceRefs: Array.from(
              { length: SOURCE_DRAFT_SOURCE_REFS_LIMIT + 1 },
              (_, index) => `source:s1:c${index + 1}`,
            ),
          },
        ]),
      ).message,
    ).toContain('sourceRefs');
    expect(
      parse(draft('V1.0', 0, [{ ...op, kind: 'assumption' }])).message,
    ).toContain('falsify');
    expect(
      parse(
        draft('V1.0', 0, [
          { ...op },
          { ...op },
        ]),
      ).code,
    ).toBe('DUPLICATE');
    expect(parse(draft('V1.0', -1, [op])).message).toContain('baseRevision');
    expect(parse(draft('V1.0', 0, [op], { schemaVersion: 'source-draft/v2' })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      parse(
        draft(
          'V1.0',
          0,
          Array.from({ length: SOURCE_DRAFT_OPERATION_LIMIT + 1 }, (_, index) => ({
            ...op,
            text: `问题 ${index}`,
          })),
        ),
      ).message,
    ).toContain('不能超过');
  });

  it('assertSourceDraftRefs 对未知来源块与未知 facts 引用 fail fast', () => {
    const svc = makeService('来源引用');
    const version = addVersion(svc);
    const { refs } = recordThreeChunkPrd(svc);
    const built = buildSourceContext(svc.state, version, { generatedAt: GENERATED_AT });

    const unknownChunk = parseSourceDraft(
      draft(version, svc.revision, [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '问题',
          sourceRefs: ['source:missing:c1'],
        },
      ]),
    );
    const chunkError = catchDomainError(() => assertSourceDraftRefs(unknownChunk, built));
    expect(chunkError.code).toBe('INVALID_ARGUMENT');
    expect(chunkError.details).toMatchObject({ operationIndex: 0, ref: 'source:missing:c1' });

    const unknownFact = parseSourceDraft(
      draft(version, svc.revision, [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '问题',
          sourceRefs: [refs[0]!],
          refs: ['goal:missing'],
        },
      ]),
    );
    const factError = catchDomainError(() => assertSourceDraftRefs(unknownFact, built));
    expect(factError.code).toBe('INVALID_ARGUMENT');
    expect(factError.details).toMatchObject({ operationIndex: 0, ref: 'goal:missing' });

    const valid = parseSourceDraft(
      draft(version, svc.revision, [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '问题',
          sourceRefs: [refs[0]!],
          refs: [`clause:delivery`],
        },
      ]),
    );
    expect(() => assertSourceDraftRefs(valid, built)).not.toThrow();
  });
});

describe('来源提案 source propose', () => {
  it('基线过期返回 VERSION_CONFLICT；未知引用阻断且都不落库', () => {
    const svc = makeService('来源提案');
    const version = addVersion(svc);
    const { refs } = recordThreeChunkPrd(svc);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const stale = catchDomainError(() =>
      buildSourceProposalCommand(
        svc.state,
        {
          draft: draft(version, revision - 1, [
            {
              type: 'record_requirement',
              kind: 'problem',
              text: '问题',
              sourceRefs: [refs[0]!],
            },
          ]),
          proposalId: 'proposal:stale',
        },
        context(),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.details).toMatchObject({ baseRevision: revision - 1, currentRevision: revision });

    for (const operations of [
      [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '未知来源块',
          sourceRefs: ['source:missing:c1'],
        },
      ],
      [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '未知事实引用',
          sourceRefs: [refs[0]!],
          refs: ['goal:missing'],
        },
      ],
      [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '未知字段',
          sourceRefs: [refs[0]!],
          extra: true,
        },
      ],
      [
        {
          type: 'record_goal',
          kind: 'problem',
          text: '非白名单命令',
          sourceRefs: [refs[0]!],
        },
      ],
    ]) {
      const error = catchDomainError(() =>
        buildSourceProposalCommand(
          svc.state,
          { draft: draft(version, revision, operations), proposalId: 'proposal:bad' },
          context(),
        ),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
    }

    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('Demo：3 段 PRD → 草案 2 条（problem 引 c1、boundary 引 c3）→ 提案 → 批准应用 → 论证读回', () => {
    const svc = makeService('来源提案 Demo');
    const version = addVersion(svc);
    const { refs } = recordThreeChunkPrd(svc);
    const before = JSON.stringify(svc.state);

    const built = buildSourceProposalCommand(
      svc.state,
      {
        draft: draft(version, svc.revision, [
          {
            type: 'record_requirement',
            kind: 'problem',
            text: '玩家不知道怎么开始登录',
            sourceRefs: [refs[0]!],
          },
          {
            type: 'record_requirement',
            kind: 'boundary',
            text: '本版不做第三方登录',
            sourceRefs: [refs[2]!],
          },
        ]),
        proposalId: 'proposal:demo',
      },
      context(),
    );

    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案可记录');
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toHaveLength(2);
    expect(built.command.commands.map((command) => command.type)).toEqual([
      'record_requirement',
      'record_requirement',
    ]);
    expect(JSON.stringify(svc.state)).toBe(before);

    const events = svc.dispatch(built.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.state.events.some((event) => event.type === 'requirement.recorded')).toBe(false);

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:demo',
      decision: 'approve',
      reason: '人批准',
    });
    const applied = applyProposal(svc, 'proposal:demo');

    const recorded = applied.state.events.filter(
      (event) => event.type === 'requirement.recorded',
    );
    expect(recorded).toHaveLength(2);
    expect(requirementEntriesOfVersion(applied.state, version)).toMatchObject([
      { kind: 'problem', text: '玩家不知道怎么开始登录', refs: [refs[0]!], status: 'active' },
      { kind: 'boundary', text: '本版不做第三方登录', refs: [refs[2]!], status: 'active' },
    ]);

    const requirement = buildRequirement(applied.state, version, {
      generatedAt: GENERATED_AT,
    });
    expect(requirement.entries).toHaveLength(2);
    expect(requirement.entries.map((entry) => entry.refs)).toEqual([
      [refs[0]!],
      [refs[2]!],
    ]);

    const readBack = buildRequirementContext(applied.state, version, {
      generatedAt: GENERATED_AT,
    });
    expect(readBack.requirements).toHaveLength(2);
    expect(readBack.requirements[0]!.refs).toContain(refs[0]!);
    expect(readBack.requirements[1]!.refs).toContain(refs[2]!);
    expect(readBack.schemaVersion).toBe(REQUIREMENT_CONTEXT_SCHEMA_VERSION);
  });
});

describe('来源覆盖 source-coverage/v1', () => {
  /** 5 段 PRD，每段 >1000 字，分块结果固定为 c1..c5。 */
  function recordFiveChunkPrd(svc: ProjectService): { sourceId: string; refs: string[] } {
    const text = ['一', '二', '三', '四', '五']
      .map((label, index) => `第${label}段：${String(index + 1).repeat(1200)}`)
      .join('\n\n');
    const events = svc.dispatch({ type: 'record_source', title: '登录 PRD', text });
    const payload = events.find((event) => event.type === 'source.recorded')!.payload;
    const sourceId = String(payload['sourceId']);
    return {
      sourceId,
      refs: Array.from({ length: 5 }, (_, index) => `source:${sourceId}:c${index + 1}`),
    };
  }

  function requirementIdOf(events: DomainEvent[]): string {
    return String(
      events.find((event) => event.type === 'requirement.recorded')!.payload['requirementId'],
    );
  }

  it('Demo：5 块来源中 2 mapped / 1 superseded_only / 2 unmapped，提示列出未映射块并给下一条草案命令', () => {
    const svc = makeService('来源覆盖 Demo');
    const version = addVersion(svc);
    const { sourceId, refs } = recordFiveChunkPrd(svc);

    const oldEvents = svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'evidence',
      text: '旧论证只引用第三块',
      refs: [refs[2]!],
    });
    const oldId = requirementIdOf(oldEvents);
    const activeEvents = svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'problem',
      text: '问题引用第一块',
      refs: [refs[0]!],
      supersedes: [oldId],
    });
    const activeA = requirementIdOf(activeEvents);
    const activeB = requirementIdOf(
      svc.dispatch({
        type: 'record_requirement',
        versionId: version,
        kind: 'boundary',
        text: '边界引用第二块',
        refs: [refs[1]!],
      }),
    );

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const before = JSON.stringify(svc.state);

    const first = buildSourceCoverage(svc.state, version, { generatedAt: GENERATED_AT });
    const second = buildSourceCoverage(svc.state, 'V1.0', { generatedAt: GENERATED_AT });
    expect(second).toEqual(first);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    expect(first.schemaVersion).toBe(SOURCE_COVERAGE_SCHEMA_VERSION);
    expect(first.schemaVersion).toBe('source-coverage/v1');
    expect(first.baseRevision).toBe(revision);
    expect(first.version).toMatchObject({ id: version, name: 'V1.0' });
    expect(first.sources).toHaveLength(1);
    expect(first.sources[0]).toMatchObject({
      sourceId,
      chunking: SOURCE_CHUNKING_VERSION,
      chunkCount: 5,
      status: 'mapped',
    });

    expect(first.chunks.map((chunk) => chunk.ref)).toEqual(refs);
    expect(first.chunks.map((chunk) => chunk.status)).toEqual([
      'mapped',
      'mapped',
      'superseded_only',
      'unmapped',
      'unmapped',
    ]);
    expect(first.chunks[0]).toMatchObject({
      activeRequirementIds: [activeA],
      supersededRequirementIds: [],
      activeCount: 1,
      supersededCount: 0,
    });
    expect(first.chunks[1]).toMatchObject({
      activeRequirementIds: [activeB],
      supersededRequirementIds: [],
      activeCount: 1,
      supersededCount: 0,
    });
    expect(first.chunks[2]).toMatchObject({
      activeRequirementIds: [],
      supersededRequirementIds: [oldId],
      activeCount: 0,
      supersededCount: 1,
    });
    expect(first.chunks[3]).toMatchObject({
      activeRequirementIds: [],
      supersededRequirementIds: [],
      status: 'unmapped',
    });
    expect(first.chunks[4]).toMatchObject({
      activeRequirementIds: [],
      supersededRequirementIds: [],
      status: 'unmapped',
    });

    expect(first.counts).toMatchObject({
      sources: 1,
      chunks: 5,
      mapped: 2,
      supersededOnly: 1,
      superseded_only: 1,
      unmapped: 2,
      unknown: 0,
      byStatus: { mapped: 2, superseded_only: 1, unmapped: 2, unknown: 0 },
      requirements: { total: 3, active: 2, superseded: 1 },
    });
    expect(first.truncation.truncated).toBe(false);
    expect(first.truncation.sections.map((section) => section.section)).toEqual([
      'sources',
      'chunks',
    ]);
    expect(first.truncation.chunks).toMatchObject({
      section: 'chunks',
      total: 5,
      kept: 5,
      truncated: false,
    });

    expect(first.hints.map((hint) => hint.code)).toEqual([
      'superseded_only_chunk',
      'unmapped_chunk',
    ]);
    for (const hint of first.hints) expect(hint.heuristic).toBe(true);
    const unmappedHint = first.hints.find((hint) => hint.code === 'unmapped_chunk')!;
    expect(unmappedHint).toMatchObject({
      severity: 'warning',
      heuristic: true,
      refs: [refs[3]!, refs[4]!],
      refsTotal: 2,
      refsTruncated: false,
    });
    expect(unmappedHint.message).toContain(refs[3]!);
    expect(unmappedHint.message).toContain(refs[4]!);
    expect(unmappedHint.closeHint).toContain('rdhub source propose --from');
    const supersededHint = first.hints.find((hint) => hint.code === 'superseded_only_chunk')!;
    expect(supersededHint.refs).toEqual([refs[2]!]);

    expect(SOURCE_COVERAGE_HINT_CODES).toEqual([
      'no_source',
      'no_requirement',
      'superseded_only_chunk',
      'unmapped_chunk',
      'unknown_chunking',
    ]);
    expect(first.boundary).toMatchObject({
      readOnly: true,
      writes: [],
      statement: SOURCE_COVERAGE_BOUNDARY_STATEMENT,
    });
    expect(first.boundary.statement).toContain('不进入任何门禁');
    expect(first.boundary.statement).toContain('ready / complete / work close / ship');
  });

  it('状态只由 refs 精确命中决定：文本相似 / 前缀 / 后代 ref 都不算；有效+被取代同时命中仍为 mapped', () => {
    const svc = makeService('来源覆盖精确命中');
    const version = addVersion(svc);
    const { sourceId, refs } = recordFiveChunkPrd(svc);
    const chunk2Text = projectSources(svc.state)[0]!.chunks[1]!.text;

    // 文本与第二块完全相同，但只引用第一块：第二块不能按文本相似度算命中。
    svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'problem',
      text: chunk2Text,
      refs: [refs[0]!],
    });
    // 前缀与后代 ref 都不等于块 ref 本身。
    svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'evidence',
      text: '前缀引用不算命中',
      refs: [`source:${sourceId}:c`, `${refs[3]!}:extra`],
    });
    // 第一块同时被有效与已取代论证引用：状态仍是 mapped。
    const oldId = requirementIdOf(
      svc.dispatch({
        type: 'record_requirement',
        versionId: version,
        kind: 'evidence',
        text: '旧论证也引用第一块',
        refs: [refs[0]!],
      }),
    );
    const activeId = requirementIdOf(
      svc.dispatch({
        type: 'record_requirement',
        versionId: version,
        kind: 'boundary',
        text: '新论证取代旧论证并引用第一块',
        refs: [refs[0]!],
        supersedes: [oldId],
      }),
    );

    const coverage = buildSourceCoverage(svc.state, version, { generatedAt: GENERATED_AT });
    expect(coverage.chunks.map((chunk) => chunk.status)).toEqual([
      'mapped',
      'unmapped',
      'unmapped',
      'unmapped',
      'unmapped',
    ]);
    expect(coverage.chunks[0]).toMatchObject({
      status: 'mapped',
      activeRequirementIds: [expect.any(String), activeId],
      supersededRequirementIds: [oldId],
      activeCount: 2,
      supersededCount: 1,
    });
    expect(coverage.chunks[1]!.status).toBe('unmapped');
    expect(coverage.chunks[3]!.status).toBe('unmapped');
    expect(coverage.counts).toMatchObject({ mapped: 1, supersededOnly: 0, unmapped: 4 });
  });

  it('--limit 按节截断并保留全量计数；逐块论证 id 列表超限显式截断', () => {
    const svc = makeService('来源覆盖截断');
    const version = addVersion(svc);
    const { refs } = recordFiveChunkPrd(svc);
    for (let index = 0; index < 21; index += 1) {
      svc.dispatch({
        type: 'record_requirement',
        versionId: version,
        kind: 'evidence',
        text: `论证 ${index + 1}`,
        refs: [refs[0]!],
      });
    }

    const coverage = buildSourceCoverage(svc.state, version, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    expect(coverage.sources).toHaveLength(1);
    expect(coverage.chunks).toHaveLength(1);
    expect(coverage.counts).toMatchObject({
      chunks: 5,
      mapped: 1,
      unmapped: 4,
      requirements: { total: 21, active: 21, superseded: 0 },
    });
    expect(coverage.truncation).toMatchObject({
      truncated: true,
      sources: { total: 1, kept: 1, limit: 1, truncated: false },
      chunks: { total: 5, kept: 1, limit: 1, truncated: true },
    });
    expect(coverage.chunks[0]).toMatchObject({
      ref: refs[0]!,
      status: 'mapped',
      activeCount: 21,
      supersededCount: 0,
    });
    expect(coverage.chunks[0]!.activeRequirementIds).toHaveLength(20);
    expect(coverage.chunks[0]!.truncation.active).toEqual({
      total: 21,
      kept: 20,
      limit: 20,
      truncated: true,
    });
    expect(coverage.chunks[0]!.truncation.superseded).toEqual({
      total: 0,
      kept: 0,
      limit: 20,
      truncated: false,
    });

    const badLimit = catchDomainError(() =>
      buildSourceCoverage(svc.state, version, { generatedAt: GENERATED_AT, limit: 0 }),
    );
    expect(badLimit.code).toBe('INVALID_ARGUMENT');
    const badLimitFraction = catchDomainError(() =>
      buildSourceCoverage(svc.state, version, { generatedAt: GENERATED_AT, limit: 1.5 }),
    );
    expect(badLimitFraction.code).toBe('INVALID_ARGUMENT');
  });

  it('空来源与空版本是固定空态；未知 chunking 给 unknown 不按 unmapped 处理；未知版本报 NODE_NOT_FOUND', () => {
    const svc = makeService('来源覆盖空态');
    const version = addVersion(svc);
    const empty = buildSourceCoverage(svc.state, version, { generatedAt: GENERATED_AT });
    expect(empty.sources).toEqual([]);
    expect(empty.chunks).toEqual([]);
    expect(empty.counts).toMatchObject({
      sources: 0,
      chunks: 0,
      mapped: 0,
      supersededOnly: 0,
      unmapped: 0,
      unknown: 0,
      requirements: { total: 0, active: 0, superseded: 0 },
    });
    expect(empty.truncation).toMatchObject({
      truncated: false,
      sources: { total: 0, kept: 0, truncated: false },
      chunks: { total: 0, kept: 0, truncated: false },
    });
    expect(empty.hints.map((hint) => hint.code)).toEqual(['no_source', 'no_requirement']);
    for (const hint of empty.hints) expect(hint.heuristic).toBe(true);
    expect(buildSourceCoverage(svc.state, version, { generatedAt: GENERATED_AT })).toEqual(empty);

    const missing = catchDomainError(() =>
      buildSourceCoverage(svc.state, 'version-missing', { generatedAt: GENERATED_AT }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    // 未知 chunking 的来源不重切原文；即使论证 refs 写了看似块引用，也保持 unknown。
    svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'problem',
      text: '引用旧来源理论块',
      refs: ['source:source-legacy:c1'],
    });
    const stateWithUnknown: ProjectState = {
      ...svc.state,
      events: [
        ...svc.state.events,
        legacySourceEvent(svc, {
          sourceId: 'source-legacy',
          title: '旧来源',
          text: '甲'.repeat(4500),
          uri: null,
          chunking: 'future/v9',
          reason: null,
        }),
      ],
    };
    const unknown = buildSourceCoverage(stateWithUnknown, version, {
      generatedAt: GENERATED_AT,
    });
    expect(unknown.sources).toHaveLength(1);
    expect(unknown.sources[0]).toMatchObject({
      sourceId: 'source-legacy',
      chunking: 'unknown',
      chunkCount: 0,
      status: 'unknown',
    });
    expect(unknown.chunks).toHaveLength(1);
    expect(unknown.chunks[0]).toMatchObject({
      sourceId: 'source-legacy',
      chunking: 'unknown',
      ref: null,
      index: null,
      status: 'unknown',
      activeRequirementIds: [],
      supersededRequirementIds: [],
    });
    expect(unknown.counts).toMatchObject({
      sources: 1,
      chunks: 1,
      mapped: 0,
      supersededOnly: 0,
      unmapped: 0,
      unknown: 1,
      byStatus: { mapped: 0, superseded_only: 0, unmapped: 0, unknown: 1 },
    });
    expect(unknown.hints.map((hint) => hint.code)).toEqual(['unknown_chunking']);
    expect(unknown.hints[0]).toMatchObject({
      refs: ['source:source-legacy'],
      heuristic: true,
    });
  });
});
