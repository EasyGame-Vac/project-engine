import { describe, expect, it } from 'vitest';
import {
  DRAFT_CONTEXT_RULES,
  INCEPTION_CONTEXT_SCHEMA_VERSION,
  INCEPTION_DRAFT_SCHEMA_VERSION,
  PROPOSAL_COMMAND_LIMIT,
  ProjectService,
  buildInceptionContext,
  buildInquiries,
  buildSourceContext,
  checkInceptionDraft,
  compileInceptionProposal,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  exportInceptionDraft,
  findExpectation,
  parseInceptionDraft,
  projectSources,
  requirementEntriesOfVersion,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

type Service = ReturnType<typeof makeService>;

function context(start = 1000) {
  return createSystemContext({
    ids: createSequentialIds(start),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'inception-propose', type: 'agent' },
  });
}

function addVersion(svc: Service, name: string, delivery = ''): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function addSource(svc: Service, title: string, text: string): void {
  svc.dispatch({ type: 'record_source', title, text });
}

function draftOf(
  version: string,
  baseRevision: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: INCEPTION_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision,
    reason: '定义这一版的交付、论证与结构',
    ...overrides,
  };
}

function entitySnapshot(state: Service['state']): string {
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

/** 取出提案内嵌命令并按 plan 上下文应用，模拟人 plan approve + plan apply。 */
function applyProposal(service: Service, proposalId: string): ProjectService {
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

describe('起始草案 parseInceptionDraft', () => {
  it('固定 schemaVersion、白名单字段并规范化缺省值', () => {
    const draft = parseInceptionDraft({
      schemaVersion: 'inception-draft/v1',
      version: ' V1.0 ',
      baseRevision: 3,
      reason: ' 定义 V1 ',
      delivery: ' 用户可以登录 ',
      requirements: [
        {
          kind: 'problem',
          text: ' 登录失败没有提示 ',
          sourceRefs: ['source:source-1:c1'],
          refs: ['goal:goal-1'],
        },
      ],
      inquiries: [
        {
          question: ' 是否需要短信登录？ ',
          options: [{ label: '要' }, { label: '不要', tradeoff: '范围更小' }],
          recommendationIndex: 1,
        },
      ],
    });

    expect(draft.schemaVersion).toBe(INCEPTION_DRAFT_SCHEMA_VERSION);
    expect(draft.version).toBe('V1.0');
    expect(draft.delivery).toBe('用户可以登录');
    expect(draft.expectation).toBeUndefined();
    expect(draft.requirements[0]).toMatchObject({
      kind: 'problem',
      text: '登录失败没有提示',
      sourceRefs: ['source:source-1:c1'],
      refs: ['goal:goal-1'],
    });
    expect(draft.inquiries[0]).toMatchObject({
      question: '是否需要短信登录？',
      recommendationIndex: 1,
      blocking: false,
      options: [{ label: '要' }, { label: '不要', tradeoff: '范围更小' }],
    });
    expect(draft.draft).toBeUndefined();
  });

  it('未知字段、未知 schemaVersion、assumption 缺 falsify、project 范围带 scopeId 都 fail fast', () => {
    const base = {
      schemaVersion: INCEPTION_DRAFT_SCHEMA_VERSION,
      version: 'V1',
      baseRevision: 0,
      reason: '原因',
    };

    expect(catchDomainError(() => parseInceptionDraft({ ...base, extra: true })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() => parseInceptionDraft({ ...base, schemaVersion: 'inception-draft/v2' }))
        .code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        parseInceptionDraft({
          ...base,
          requirements: [{ kind: 'assumption', text: '假设', sourceRefs: [] }],
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        parseInceptionDraft({
          ...base,
          inquiries: [
            {
              scope: 'project',
              scopeId: 'version-1',
              question: '问题？',
              options: [{ label: '是' }],
              blocking: false,
            },
          ],
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        parseInceptionDraft({
          ...base,
          requirements: [{ kind: 'problem', text: '文本', unknown: 1 }],
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });
});

describe('起始提案 compileInceptionProposal', () => {
  function setup(): { svc: Service; version: string; chunkRef: string } {
    const svc = makeService('起始项目');
    const version = addVersion(svc, 'V1.0', '旧交付');
    addSource(svc, '登录 PRD', '第一段登录需求\n\n第二段错误提示');
    const source = projectSources(svc.state)[0]!;
    return { svc, version, chunkRef: source.chunks[0]!.ref };
  }

  function fullDraft(
    version: string,
    baseRevision: number,
    chunkRef: string,
  ): Record<string, unknown> {
    return draftOf(version, baseRevision, {
      delivery: '用户可以登录',
      expectation: '登录成功率达到 99%',
      requirements: [
        { kind: 'problem', text: '登录失败没有提示', sourceRefs: [chunkRef] },
        { kind: 'evidence', text: '已有登录接口', refs: ['clause:delivery'] },
      ],
      inquiries: [
        {
          question: '是否需要短信登录？',
          options: [{ label: '要' }, { label: '不要', tradeoff: '范围更小' }],
          blocking: true,
        },
      ],
      draft: {
        draftId: 'v1-tree',
        version,
        goals: [
          { key: 'login', name: '登录目标', content: '用户可以登录', items: ['login-api'] },
        ],
        systems: [{ key: 'auth', name: '认证服务' }],
        items: [
          { key: 'login-api', name: '登录接口', system: 'auth', criteria: ['返回 200'] },
          {
            key: 'login-ui',
            name: '登录页面',
            parent: 'login-api',
            criteria: ['页面可用'],
            dependsOn: ['login-api'],
          },
        ],
      },
    });
  }

  it('固定顺序编译成唯一 record_proposal：交付 → 预期 → 论证 → 问询 → 结构阶段', () => {
    const { svc, version, chunkRef } = setup();
    const built = compileInceptionProposal(
      svc.state,
      fullDraft(version, svc.state.project.revision, chunkRef),
      { proposalId: 'proposal:inception-1', context: context() },
    );

    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error(built.findings.map((entry) => entry.message).join('\n'));
    expect(built.commands.map((command) => command.type)).toEqual([
      'update_node',
      'set_version_expectation',
      'record_requirement',
      'record_requirement',
      'record_inquiry',
      'create_goal',
      'create_node',
      'create_node',
      'create_node',
    ]);
    // 只编译结构阶段：不生成接线命令。
    expect(built.commands.map((command) => command.type)).not.toContain('move_node');
    expect(built.commands.map((command) => command.type)).not.toContain('link_system');
    expect(built.commands.map((command) => command.type)).not.toContain('add_dependency');
    expect(built.commands.map((command) => command.type)).not.toContain('link_goal_item');
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toEqual(built.commands);
    expect(built.command.proposalId).toBe('proposal:inception-1');
    expect(built.command.planId).toBe('proposal:inception-1');
    expect(built.diff.added).toBeGreaterThan(0);
    expect(built.wiringDeferred).toBe(true);
    expect(built.nextSteps.join(' ')).toContain('draft propose');
    expect(built.nextSteps.join(' ')).toContain('--phase wiring');
  });

  it('记录提案不改任何实体；应用后 requirement / tree / inquiries 同时可见', () => {
    const { svc, version, chunkRef } = setup();
    const built = compileInceptionProposal(
      svc.state,
      fullDraft(version, svc.state.project.revision, chunkRef),
      { proposalId: 'proposal:inception-apply', context: context() },
    );
    if (!built.ok) throw new Error('预期提案可成案');

    const before = entitySnapshot(svc.state);
    const revisionBefore = svc.state.project.revision;
    svc.dispatch(built.command);
    expect(svc.state.project.revision).toBe(revisionBefore + 1);
    expect(entitySnapshot(svc.state)).toBe(before);

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: built.proposalId,
      decision: 'approve',
    });
    const applied = applyProposal(svc, built.proposalId);

    expect(applied.state.versions[version]!.description).toBe('用户可以登录');
    expect(findExpectation(applied.state, 'version', version)?.current).toBe(
      '登录成功率达到 99%',
    );
    const requirements = requirementEntriesOfVersion(applied.state, version);
    expect(requirements).toHaveLength(2);
    expect(requirements[0]!.refs).toContain(chunkRef);
    expect(requirements[1]!.refs).toContain('clause:delivery');
    expect(Object.values(applied.state.goals).some((goal) => goal.name === '登录目标')).toBe(
      true,
    );
    const itemNames = Object.values(applied.state.items).map((item) => item.name);
    expect(itemNames).toContain('登录接口');
    expect(itemNames).toContain('登录页面');
    const inquiry = buildInquiries(applied.state, {
      generatedAt: FIXED_START,
      status: 'open',
    }).entries.find((entry) => entry.question === '是否需要短信登录？');
    expect(inquiry).toBeDefined();
    expect(inquiry!.scope).toBe('version');
    expect(inquiry!.scopeId).toBe(version);
  });

  it('基线过期返回 VERSION_CONFLICT；未知版本直接 NODE_NOT_FOUND', () => {
    const { svc, version } = setup();
    const stale = catchDomainError(() =>
      compileInceptionProposal(
        svc.state,
        draftOf(version, svc.state.project.revision - 1, { delivery: '新交付' }),
        { proposalId: 'proposal:stale', context: context() },
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');

    const unknown = catchDomainError(() =>
      compileInceptionProposal(
        svc.state,
        draftOf('不存在的版本', svc.state.project.revision, { delivery: '新交付' }),
        { proposalId: 'proposal:unknown', context: context() },
      ),
    );
    expect(unknown.code).toBe('NODE_NOT_FOUND');

    // 额外的基线断言同样 fail fast。
    const pinned = catchDomainError(() =>
      compileInceptionProposal(
        svc.state,
        draftOf(version, svc.state.project.revision, { delivery: '新交付' }),
        {
          proposalId: 'proposal:pinned',
          expectedRevision: svc.state.project.revision - 1,
          context: context(),
        },
      ),
    );
    expect(pinned.code).toBe('VERSION_CONFLICT');
  });

  it('sourceRefs 必须命中来源块、refs 必须命中事实索引：未知引用整份拒绝', () => {
    const { svc, version } = setup();
    const unknownSource = catchDomainError(() =>
      compileInceptionProposal(
        svc.state,
        draftOf(version, svc.state.project.revision, {
          requirements: [
            { kind: 'problem', text: '未知来源', sourceRefs: ['source:missing:c1'] },
          ],
        }),
        { proposalId: 'proposal:bad-source', context: context() },
      ),
    );
    expect(unknownSource.code).toBe('INVALID_ARGUMENT');
    expect(unknownSource.message).toContain('source:missing:c1');

    const unknownFact = catchDomainError(() =>
      compileInceptionProposal(
        svc.state,
        draftOf(version, svc.state.project.revision, {
          requirements: [{ kind: 'evidence', text: '未知事实', refs: ['goal:missing'] }],
        }),
        { proposalId: 'proposal:bad-fact', context: context() },
      ),
    );
    expect(unknownFact.code).toBe('INVALID_ARGUMENT');
    expect(unknownFact.message).toContain('goal:missing');
  });

  function manyRequirements(count: number): unknown[] {
    return Array.from({ length: count }, (_, index) => ({
      kind: 'problem',
      text: `论证 ${index + 1}`,
    }));
  }

  it('命令超过 49 条整份拒绝，并给出按阶段拆分的提示', () => {
    const { svc, version } = setup();
    const built = compileInceptionProposal(
      svc.state,
      draftOf(version, svc.state.project.revision, {
        delivery: '新交付',
        requirements: manyRequirements(49),
      }),
      { proposalId: 'proposal:too-many', context: context() },
    );
    expect(built.ok).toBe(false);
    expect(built.commandCount).toBe(50);
    const finding = built.findings.find((entry) => entry.code === 'too_many_commands');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('49');
    expect(finding!.message).toContain('structure');
    expect(finding!.message).toContain('wiring');
    expect(finding!.message).toContain('draft propose');
    expect(built.commands).toHaveLength(50);
  });

  it('没有可成案命令时整份拒绝', () => {
    const { svc, version } = setup();
    const built = compileInceptionProposal(
      svc.state,
      draftOf(version, svc.state.project.revision),
      { proposalId: 'proposal:empty', context: context() },
    );
    expect(built.ok).toBe(false);
    expect(built.findings.some((entry) => entry.code === 'empty_plan')).toBe(true);
  });

  it('内嵌 draft 复用版本草案缺口规则：blocking 直接阻断，不生成提案', () => {
    const { svc, version } = setup();
    const built = compileInceptionProposal(
      svc.state,
      draftOf(version, svc.state.project.revision, {
        draft: {
          draftId: 'bad-tree',
          version,
          items: [
            {
              key: 'a',
              name: 'A',
              parent: '不存在的事项',
              criteria: ['必须通过'],
            },
          ],
        },
      }),
      { proposalId: 'proposal:bad-tree', context: context() },
    );
    expect(built.ok).toBe(false);
    expect(
      built.findings.some(
        (entry) => entry.code === 'dependency_unknown' && entry.severity === 'blocking',
      ),
    ).toBe(true);
  });

  it('内嵌 draft 的版本必须与信封一致；交付 / 预期不允许两边不一致', () => {
    const { svc, version } = setup();
    const other = addVersion(svc, 'V2.0');
    const mismatchVersion = catchDomainError(() =>
      compileInceptionProposal(
        svc.state,
        draftOf(version, svc.state.project.revision, {
          draft: { draftId: 'other', version: other, goals: [], systems: [], items: [] },
        }),
        { proposalId: 'proposal:mismatch', context: context() },
      ),
    );
    expect(mismatchVersion.code).toBe('INVALID_ARGUMENT');

    const mismatchDelivery = catchDomainError(() =>
      compileInceptionProposal(
        svc.state,
        draftOf(version, svc.state.project.revision, {
          delivery: '信封交付',
          draft: {
            draftId: 'delivery',
            version,
            delivery: '内嵌交付',
            goals: [],
            systems: [],
            items: [],
          },
        }),
        { proposalId: 'proposal:mismatch-delivery', context: context() },
      ),
    );
    expect(mismatchDelivery.code).toBe('INVALID_ARGUMENT');
  });
});

describe('起始上下文 buildInceptionContext', () => {
  function setup(): { svc: Service; version: string } {
    const svc = makeService('起始上下文项目');
    const version = addVersion(svc, 'V1.0', '用户可以登录');
    addSource(svc, '登录 PRD', '第一段登录需求\n\n第二段错误提示');
    addSource(svc, '支付 PRD', '支付需求');
    return { svc, version };
  }

  it('只读：revision 与实体不变，同一 revision 输出稳定，generatedAt 由调用方注入', () => {
    const { svc, version } = setup();
    const before = entitySnapshot(svc.state);
    const revision = svc.state.project.revision;
    const generatedAt = '2026-11-24T09:00:00.000Z';

    const first = buildInceptionContext(svc.state, version, { generatedAt });
    const second = buildInceptionContext(svc.state, version, { generatedAt });

    expect(first).toEqual(second);
    expect(first.schemaVersion).toBe(INCEPTION_CONTEXT_SCHEMA_VERSION);
    expect(first.generatedAt).toBe(generatedAt);
    expect(first.baseRevision).toBe(revision);
    expect(svc.state.project.revision).toBe(revision);
    expect(entitySnapshot(svc.state)).toBe(before);
    expect(first.boundary.readOnly).toBe(true);
    expect(first.boundary.writes).toEqual([]);
    expect(first.boundary.generator).toBe(false);
    expect(first.boundary.llm).toBe(false);
    expect(first.boundary.statement).toContain('上下文是输入，不是生成器');
    expect(first.boundary.statement).toContain('不自动生成草案');
    expect(first.boundary.statement).toContain('不调用 LLM');
  });

  it('逐字段嵌入 source-context/v1：字段口径一致，不重算来源 / 承诺 / 树规则', () => {
    const { svc, version } = setup();
    const generatedAt = '2026-11-24T09:00:00.000Z';
    const embedded = buildSourceContext(svc.state, version, { generatedAt });
    const context = buildInceptionContext(svc.state, version, { generatedAt });

    expect(context.sourceContextSchemaVersion).toBe(embedded.schemaVersion);
    expect(context.projectId).toBe(embedded.projectId);
    expect(context.baseRevision).toBe(embedded.baseRevision);
    expect(context.version).toEqual(embedded.version);
    expect(context.sources).toEqual(embedded.sources);
    expect(context.clauses).toEqual(embedded.clauses);
    expect(context.goals).toEqual(embedded.goals);
    expect(context.items).toEqual(embedded.items);
    expect(context.requirements).toEqual(embedded.requirements);
    expect(context.inquiries).toEqual(embedded.inquiries);
    expect(context.facts).toEqual(embedded.facts);
    expect(context.counts).toEqual(embedded.counts);
    expect(context.truncation).toEqual(embedded.truncation);
    expect(context.hints).toEqual(embedded.hints);

    // 规则复用 draft-context 的同一份约定，并补充来源 / 承诺规则。
    expect(context.rules.slice(0, DRAFT_CONTEXT_RULES.length)).toEqual([
      ...DRAFT_CONTEXT_RULES,
    ]);
    expect(context.rules.length).toBeGreaterThan(DRAFT_CONTEXT_RULES.length);
  });

  it('每节显式截断：limit 收紧时计数仍按全量', () => {
    const svc = makeService('截断项目');
    const version = addVersion(svc, 'V1.0');
    for (let index = 0; index < 3; index += 1) {
      addSource(svc, `来源 ${index}`, `内容 ${index}`);
    }

    const full = buildInceptionContext(svc.state, version, { generatedAt: FIXED_START });
    const limited = buildInceptionContext(svc.state, version, {
      generatedAt: FIXED_START,
      limit: 2,
    });

    expect(full.truncation.sources.total).toBe(3);
    expect(limited.sources).toHaveLength(2);
    expect(limited.truncation.sources).toEqual({
      total: 3,
      kept: 2,
      limit: 2,
      truncated: true,
    });
    // 计数按全量，不按截断后的列表。
    expect(limited.counts.sources.total).toBe(3);
  });

  it('--source 只收紧来源与来源 fact，未知来源报错而不静默当空', () => {
    const { svc, version } = setup();
    const first = projectSources(svc.state)[0]!;
    const filtered = buildInceptionContext(svc.state, version, {
      generatedAt: FIXED_START,
      source: first.sourceId,
    });

    expect(filtered.sources.map((entry) => entry.sourceId)).toEqual([first.sourceId]);
    expect(
      filtered.facts.filter((fact) => fact.kind === 'source').map((fact) => fact.id),
    ).toEqual([first.sourceId]);
    // 其余事实与上游全量口径一致。
    expect(filtered.facts.filter((fact) => fact.kind !== 'source')).toEqual(
      buildSourceContext(svc.state, version, { generatedAt: FIXED_START }).facts.filter(
        (fact) => fact.kind !== 'source',
      ),
    );
    expect(filtered.truncation.sources.total).toBe(2);

    const unknown = catchDomainError(() =>
      buildInceptionContext(svc.state, version, {
        generatedAt: FIXED_START,
        source: '不存在的来源',
      }),
    );
    expect(unknown.code).toBe('NODE_NOT_FOUND');
    expect(unknown.message).toContain('不存在的来源');
  });

  it('未知版本 / 非法 generatedAt 直接报错', () => {
    const { svc, version } = setup();
    expect(
      catchDomainError(() =>
        buildInceptionContext(svc.state, '不存在的版本', { generatedAt: FIXED_START }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
    expect(
      catchDomainError(() => buildInceptionContext(svc.state, version, { generatedAt: ' ' }))
        .code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('skeleton 能通过结构解析；空内容或引用未填时由编译明确拒绝', () => {
    const { svc, version } = setup();
    const contextView = buildInceptionContext(svc.state, version, {
      generatedAt: FIXED_START,
    });
    const parsed = parseInceptionDraft(contextView.skeleton);

    expect(parsed.schemaVersion).toBe(INCEPTION_DRAFT_SCHEMA_VERSION);
    expect(parsed.version).toBe(version);
    expect(parsed.baseRevision).toBe(svc.state.project.revision);
    expect(parsed.requirements).toEqual([]);
    expect(parsed.inquiries).toEqual([]);

    const empty = compileInceptionProposal(svc.state, contextView.skeleton, {
      proposalId: 'proposal:inception-skeleton',
      context: context(),
    });
    expect(empty.ok).toBe(false);
    expect(empty.findings.some((entry) => entry.code === 'empty_plan')).toBe(true);
    expect(empty.findings.find((entry) => entry.code === 'empty_plan')!.message).toContain(
      '没有可成案的命令',
    );

    const missingRef = catchDomainError(() =>
      compileInceptionProposal(
        svc.state,
        {
          ...contextView.skeleton,
          requirements: [
            { kind: 'problem', text: '来源还没填', sourceRefs: ['source:missing:c1'] },
          ],
        },
        { proposalId: 'proposal:inception-missing-ref', context: context() },
      ),
    );
    expect(missingRef.code).toBe('INVALID_ARGUMENT');
    expect(missingRef.message).toContain('source:missing:c1');
  });
});

describe('起始草案骨架 exportInceptionDraft', () => {
  it('只读：版本 id、当前基线、空数组，能被 parse / check 读回', () => {
    const svc = makeService('起始骨架项目');
    const version = addVersion(svc, 'V1.0');
    const before = entitySnapshot(svc.state);
    const revision = svc.state.project.revision;

    const skeleton = exportInceptionDraft(svc.state, version);

    expect(entitySnapshot(svc.state)).toBe(before);
    expect(svc.state.project.revision).toBe(revision);
    expect(skeleton.schemaVersion).toBe(INCEPTION_DRAFT_SCHEMA_VERSION);
    expect(skeleton.version).toBe(version);
    expect(skeleton.baseRevision).toBe(revision);
    expect(skeleton.requirements).toEqual([]);
    expect(skeleton.inquiries).toEqual([]);
    expect(parseInceptionDraft(skeleton).version).toBe(version);
    expect(
      checkInceptionDraft(svc.state, skeleton).findings.some(
        (entry) => entry.code === 'empty_plan',
      ),
    ).toBe(true);
  });

  it('--source 填真实来源块占位；未知来源直接报错', () => {
    const svc = makeService('起始骨架来源项目');
    const version = addVersion(svc, 'V1.0');
    addSource(svc, '登录 PRD', '第一段\n\n第二段');
    const source = projectSources(svc.state)[0]!;

    const skeleton = exportInceptionDraft(svc.state, version, { source: source.sourceId });

    expect(skeleton.requirements).toHaveLength(1);
    expect(skeleton.requirements[0]!.sourceRefs).toEqual(
      source.chunks.slice(0, 5).map((chunk) => chunk.ref),
    );
    expect(skeleton.requirements[0]!.text.startsWith('TODO:')).toBe(true);

    // 占位未填：check 明确报 TODO，而不是悄悄通过或误报未知引用。
    const checked = checkInceptionDraft(svc.state, skeleton);
    expect(checked.findings.some((entry) => entry.code === 'todo_placeholder')).toBe(true);
    expect(checked.findings.some((entry) => entry.code === 'invalid_argument')).toBe(false);

    expect(
      catchDomainError(() =>
        exportInceptionDraft(svc.state, version, { source: '不存在的来源' }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
  });
});

describe('起始草案检查 checkInceptionDraft', () => {
  function setup(): { svc: Service; version: string } {
    const svc = makeService('起始检查项目');
    const version = addVersion(svc, 'V1.0', '旧交付');
    return { svc, version };
  }

  function validDraft(version: string, baseRevision: number): Record<string, unknown> {
    return draftOf(version, baseRevision, {
      delivery: '新交付',
      requirements: [{ kind: 'problem', text: '登录失败没有提示' }],
    });
  }

  function manyRequirements(count: number): unknown[] {
    return Array.from({ length: count }, (_, index) => ({
      kind: 'problem',
      text: `论证 ${index + 1}`,
    }));
  }

  it('与 compile 同源：findings 完全一致，并给出命令数与提案上限余量', () => {
    const { svc, version } = setup();
    const draft = validDraft(version, svc.state.project.revision);
    const before = entitySnapshot(svc.state);

    const checked = checkInceptionDraft(svc.state, draft, {
      proposalId: 'proposal:parity',
      context: context(),
    });
    const built = compileInceptionProposal(svc.state, draft, {
      proposalId: 'proposal:parity',
      context: context(),
    });

    expect(entitySnapshot(svc.state)).toBe(before);
    expect(checked.ok).toBe(true);
    expect(checked.findings).toEqual(built.findings);
    expect(checked.commandCount).toBe(built.commandCount);
    expect(checked.commandLimit).toBe(PROPOSAL_COMMAND_LIMIT);
    expect(checked.remaining).toBe(PROPOSAL_COMMAND_LIMIT - built.commandCount);
    expect(checked.diff).toEqual(built.ok ? built.diff : undefined);
  });

  it('第 3 条引用未知：blocking finding 带 code / severity / commandIndex 与条目定位', () => {
    const { svc, version } = setup();
    const checked = checkInceptionDraft(
      svc.state,
      draftOf(version, svc.state.project.revision, {
        requirements: [
          { kind: 'problem', text: '第一条' },
          { kind: 'problem', text: '第二条' },
          { kind: 'problem', text: '第三条', sourceRefs: ['source:missing:c1'] },
        ],
      }),
    );

    expect(checked.ok).toBe(false);
    const finding = checked.findings.find((entry) =>
      entry.message.includes('source:missing:c1'),
    )!;
    expect(finding.code).toBe('invalid_argument');
    expect(finding.severity).toBe('blocking');
    expect(finding.commandIndex).toBeNull();
    expect(finding.entityKey).toBe('requirements[2].sourceRefs');
    expect(finding.message).toContain('requirements[2]');
    expect(checked.blocking).toBe(1);
  });

  it('基线过期 / 未知版本 / 未知字段都收敛成 blocking finding，不抛错', () => {
    const { svc, version } = setup();
    const revision = svc.state.project.revision;

    const stale = checkInceptionDraft(svc.state, draftOf(version, revision - 1));
    expect(stale.findings[0]!.code).toBe('version_conflict');
    expect(stale.findings[0]!.severity).toBe('blocking');

    const unknownVersion = checkInceptionDraft(svc.state, draftOf('不存在的版本', revision));
    expect(unknownVersion.findings[0]!.code).toBe('node_not_found');

    const unknownField = checkInceptionDraft(
      svc.state,
      draftOf(version, revision, { extra: true }),
    );
    expect(unknownField.findings[0]!.code).toBe('invalid_argument');
    expect(unknownField.findings[0]!.message).toContain('extra');
  });

  it('超过提案上限：命令仍列出，余量为 0，整份拒绝', () => {
    const { svc, version } = setup();
    const checked = checkInceptionDraft(
      svc.state,
      draftOf(version, svc.state.project.revision, {
        delivery: '新交付',
        requirements: manyRequirements(49),
      }),
    );

    expect(checked.ok).toBe(false);
    expect(checked.commandCount).toBe(50);
    expect(checked.commandLimit).toBe(PROPOSAL_COMMAND_LIMIT);
    expect(checked.remaining).toBe(0);
    expect(checked.commands).toHaveLength(50);
    expect(
      checked.findings.some(
        (entry) => entry.code === 'too_many_commands' && entry.severity === 'blocking',
      ),
    ).toBe(true);
  });

  it('Demo：骨架 → 第 3 条引用未知 → 修正 → propose 预演通过', () => {
    const svc = makeService('起始演示项目');
    const version = addVersion(svc, 'V1.0');
    addSource(svc, '登录 PRD', '第一段登录需求\n\n第二段错误提示');
    const source = projectSources(svc.state)[0]!;
    const chunk = source.chunks[0]!.ref;

    const skeleton = exportInceptionDraft(svc.state, version, { source: source.sourceId });
    const broken = {
      ...skeleton,
      reason: '定义登录版本',
      delivery: '用户可以登录',
      requirements: [
        { kind: 'problem', text: '第一条', sourceRefs: [chunk] },
        { kind: 'problem', text: '第二条', sourceRefs: [chunk] },
        { kind: 'problem', text: '第三条', sourceRefs: ['source:missing:c1'] },
      ],
    };

    const failed = checkInceptionDraft(svc.state, broken);
    expect(failed.ok).toBe(false);
    expect(
      failed.findings.some((entry) => entry.message.includes('requirements[2]')),
    ).toBe(true);

    const fixed = {
      ...broken,
      requirements: [
        { kind: 'problem', text: '第一条', sourceRefs: [chunk] },
        { kind: 'problem', text: '第二条', sourceRefs: [chunk] },
        { kind: 'problem', text: '第三条', sourceRefs: [chunk] },
      ],
    };
    const checked = checkInceptionDraft(svc.state, fixed);
    expect(checked.ok).toBe(true);
    const proposed = compileInceptionProposal(svc.state, fixed, {
      proposalId: 'proposal:demo',
      context: context(),
    });
    expect(proposed.ok).toBe(true);
  });

  it('重复 proposalId：在落库前作为 blocking finding 拒绝', () => {
    const { svc, version } = setup();
    const first = compileInceptionProposal(
      svc.state,
      validDraft(version, svc.state.project.revision),
      { proposalId: 'proposal:duplicate', context: context() },
    );
    if (!first.ok) throw new Error('预期首个提案可成案');
    svc.dispatch(first.command);

    const checked = checkInceptionDraft(
      svc.state,
      validDraft(version, svc.state.project.revision),
      { proposalId: 'proposal:duplicate', context: context() },
    );

    expect(checked.ok).toBe(false);
    expect(
      checked.findings.some(
        (entry) => entry.code === 'duplicate_proposal_id' && entry.severity === 'blocking',
      ),
    ).toBe(true);
  });
});
