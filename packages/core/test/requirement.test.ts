import { describe, expect, it } from 'vitest';
import {
  REQUIREMENT_CONTEXT_SCHEMA_VERSION,
  REQUIREMENT_DRAFT_SCHEMA_VERSION,
  REQUIREMENT_ENTRY_LIMIT,
  REQUIREMENT_REFS_LIMIT,
  REQUIREMENT_SCHEMA_VERSION,
  REQUIREMENT_SUPERSEDES_LIMIT,
  ProjectService,
  buildRequirement,
  buildRequirementContext,
  buildRequirementProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseRequirementDraft,
  requirementDraftCommands,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

/** 确定性命令上下文：同一输入重复构建得到同一提案。 */
function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'requirement-propose', type: 'agent' },
  });
}

function addVersion(
  svc: ProjectService,
  name = 'V1.0',
  delivery = '玩家可以完成一局',
): string {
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

function recordAlignment(
  svc: ProjectService,
  versionId: string,
  clauses: Array<{ key: string; text: string; goalIds: string[] }>,
): void {
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]?.description ?? '',
    clauses,
    supportGoals: [],
    reason: '核对版本交付与目标映射',
  });
}

/** 取出提案内嵌命令并按 plan 上下文应用，模拟 plan approve + plan apply。 */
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

function draft(
  version: string,
  baseRevision: number,
  requirements: unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: REQUIREMENT_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision,
    reason: '补齐本版需求论证',
    requirements,
    ...overrides,
  };
}

describe('论证投影 requirement/v1', () => {
  it('record_requirement 只追加 requirement.recorded：revision +1，版本字段不变', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const before = svc.state.versions[version]!;
    const revision = svc.revision;

    const events = svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'problem',
      text: '  玩家不知道怎么开始  ',
      refs: [`version:${version}`],
      reason: '  来自体验  ',
    });

    expect(events.map((event) => event.type)).toEqual(['requirement.recorded']);
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.versions[version]).toEqual(before);
    const event = events[0]!;
    expect(event.nodeId).toBe(version);
    expect(event.payload).toMatchObject({
      versionId: version,
      kind: 'problem',
      text: '玩家不知道怎么开始',
      refs: [`version:${version}`],
      falsify: null,
      supersedes: [],
      reason: '来自体验',
    });
    expect(typeof event.payload['requirementId']).toBe('string');
  });

  it('supersedes 派生 active / superseded：被取代的条目不再活动', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const first = svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'problem',
      text: '问题 A',
    })[0]!.payload['requirementId'] as string;
    const second = svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'assumption',
      text: '假设 B',
      falsify: '如果玩家不需要 A 则推翻',
      supersedes: [first],
    })[0]!.payload['requirementId'] as string;

    const projection = buildRequirement(svc.state, version, { generatedAt: GENERATED_AT });
    expect(projection.schemaVersion).toBe(REQUIREMENT_SCHEMA_VERSION);
    expect(projection.entries.map((entry) => entry.requirementId)).toEqual([first, second]);
    expect(projection.entries[0]).toMatchObject({
      status: 'superseded',
      supersededBy: second,
    });
    expect(projection.active.map((entry) => entry.requirementId)).toEqual([second]);
    expect(projection.counts).toMatchObject({
      total: 2,
      active: 1,
      superseded: 1,
      byKind: { problem: 0, evidence: 0, boundary: 0, alternative: 0, assumption: 1 },
    });

    // 已失效的条目不能再被取代：fail fast 且不落库。
    const revision = svc.revision;
    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'record_requirement',
        versionId: version,
        kind: 'evidence',
        text: '证据 C',
        supersedes: [first],
      }),
    );
    expect(error.code).toBe('NODE_NOT_FOUND');
    expect(svc.revision).toBe(revision);
  });

  it('kind / 文本 / 引用 / assumption 的 falsify 在命令层全部 fail fast', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const revision = svc.revision;
    const invalid: Array<Record<string, unknown>> = [
      { kind: 'unknown', text: 'x' },
      { kind: 'problem', text: '   ' },
      { kind: 'assumption', text: '假设' },
      { kind: 'problem', text: '问题', refs: [''] },
      { kind: 'problem', text: '问题', refs: ['a', 'a'] },
      { kind: 'problem', text: '问题', supersedes: ['missing'] },
    ];
    for (const command of invalid) {
      const error = catchDomainError(() =>
        svc.dispatch({
          type: 'record_requirement',
          versionId: version,
          ...command,
        } as unknown as Command),
      );
      expect(['INVALID_ARGUMENT', 'DUPLICATE', 'NODE_NOT_FOUND']).toContain(error.code);
    }
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.some((event) => event.type === 'requirement.recorded')).toBe(false);
  });

  it('旧 / 畸形事件被忽略：坏 payload、重复 id、自指与成环都不伪造状态', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const first = svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'problem',
      text: '问题 A',
    })[0]!.payload['requirementId'] as string;
    const second = svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'evidence',
      text: '证据 B',
      supersedes: [first],
    })[0]!.payload['requirementId'] as string;

    const state = JSON.parse(JSON.stringify(svc.state)) as typeof svc.state;
    const revision = state.project.revision + 1;
    const malformed = (payload: Record<string, unknown>) => ({
      eventId: `bad-${String(payload['requirementId'])}-${String(payload['text'])}`,
      projectId: state.project.id,
      nodeId: version,
      actorId: 'tester',
      actorType: 'user' as const,
      type: 'requirement.recorded' as const,
      projectRevision: revision,
      occurredAt: FIXED_START,
      payload,
      correlationId: null,
      reason: null,
    });
    state.events.push(
      null as unknown as (typeof state.events)[number],
      malformed({ requirementId: 'bad', versionId: version, kind: 'unknown', text: '坏 kind' }),
      malformed({ requirementId: first, versionId: version, kind: 'problem', text: '重复 id' }),
      malformed({
        requirementId: 'requirement-self',
        versionId: version,
        kind: 'problem',
        text: '自指',
        supersedes: ['requirement-self'],
      }),
      malformed({
        requirementId: 'requirement-cycle-a',
        versionId: version,
        kind: 'problem',
        text: '环 A',
        supersedes: ['requirement-cycle-b'],
      }),
      malformed({
        requirementId: 'requirement-cycle-b',
        versionId: version,
        kind: 'problem',
        text: '环 B',
        supersedes: ['requirement-cycle-a'],
      }),
    );

    const projection = buildRequirement(state, version, { generatedAt: GENERATED_AT });
    // 重复 id 只认最早一条；坏 payload 整条跳过。
    expect(projection.entries.slice(0, 2).map((entry) => entry.requirementId)).toEqual([
      first,
      second,
    ]);
    expect(projection.entries[0]).toMatchObject({ status: 'superseded', supersededBy: second });
    expect(projection.entries[1]!.status).toBe('active');
    // 自指与成环边被忽略：环上的条目保持 active，不伪造取代状态。
    const cycle = projection.entries.filter((entry) =>
      entry.requirementId.startsWith('requirement-cycle-'),
    );
    expect(cycle).toHaveLength(2);
    expect(cycle.every((entry) => entry.status === 'active')).toBe(true);
    expect(
      projection.entries.find((entry) => entry.requirementId === 'requirement-self'),
    ).toMatchObject({ status: 'active', supersededBy: null });
  });
});

describe('论证上下文 requirement-context/v1', () => {
  it('只读且确定：无对账时是单一 delivery 子句，草案合同与启发式提示固定', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '玩家能完成一局',
    });
    const item = addNode(svc, version, '登录事项');
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const first = buildRequirementContext(svc.state, version, { generatedAt: GENERATED_AT });
    const second = buildRequirementContext(svc.state, 'V1.0', { generatedAt: GENERATED_AT });

    expect(second).toEqual(first);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(first.schemaVersion).toBe(REQUIREMENT_CONTEXT_SCHEMA_VERSION);
    expect(first.baseRevision).toBe(revision);
    expect(first.version).toMatchObject({
      id: version,
      name: 'V1.0',
      promise: '玩家可以完成一局',
      expectation: '玩家能完成一局',
    });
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
    expect(first.facts.map((fact) => fact.ref)).toContain(`version:${version}`);
    expect(first.facts.map((fact) => fact.ref)).toContain('clause:delivery');
    expect(first.facts.map((fact) => fact.ref)).toContain(`item:${item}`);
    expect(first.counts.requirements).toMatchObject({ total: 0, active: 0 });
    expect(first.hints.map((hint) => hint.code)).toEqual(['no_requirement']);
    for (const hint of first.hints) expect(hint.heuristic).toBe(true);
    expect(first.draft).toMatchObject({
      schemaVersion: REQUIREMENT_DRAFT_SCHEMA_VERSION,
      command: 'record_requirement',
      kinds: ['problem', 'evidence', 'boundary', 'alternative', 'assumption'],
      referenceSource: 'facts[].ref',
    });
    expect(first.boundary.readOnly).toBe(true);
    expect(first.boundary.writes).toEqual([]);
  });

  it('来源事实索引覆盖全部固定前缀，且每条 ref 唯一', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const goal = addGoal(svc, version, '目标 A');
    const item = addNode(svc, version, '事项 A', {
      criteria: [{ description: '测试通过' }],
    });
    recordAlignment(svc, version, [
      { key: 'c1', text: '第一条子句', goalIds: [goal] },
    ]);
    svc.dispatch({
      type: 'record_scope_change',
      versionId: version,
      targetKind: 'clause',
      targetId: 'c1',
      targetSnapshot: '第一条子句',
      resolution: 'keep',
      reason: '本版保留',
    });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '先做登录',
      scope: 'version',
      scopeId: version,
    });
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: version,
      question: '登录失败提示什么？',
      options: [{ label: '错误码' }],
      blocking: true,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '还缺证据',
      findings: [
        {
          criterionId,
          status: 'fail',
          kind: 'evidence',
          note: '报告缺失',
        },
      ],
    });
    const versionQa = [
      {
        id: 'qa-1',
        versionId: version,
        question: '为什么要做？',
        answer: '用户需要',
        confirmed: true,
        sortOrder: 0,
      },
      {
        id: 'qa-2',
        versionId: version,
        question: '讨论中的问题',
        answer: '未确认',
        confirmed: false,
      },
    ];

    const built = buildRequirementContext(svc.state, version, {
      generatedAt: GENERATED_AT,
      versionQa,
    });
    const refs = built.facts.map((fact) => fact.ref);
    expect(new Set(refs).size).toBe(refs.length);
    for (const ref of [
      `version:${version}`,
      'clause:c1',
      `goal:${goal}`,
      `item:${item}`,
      'qa:qa-1',
      'inquiry:inquiry-1',
      'finding:review-1:criterion-1',
    ]) {
      expect(refs).toContain(ref);
    }
    expect(refs.some((ref) => ref.startsWith('memory:'))).toBe(true);
    expect(refs.some((ref) => ref.startsWith('scope:'))).toBe(true);
    expect(refs).not.toContain('qa:qa-2');
    const kinds = new Set(built.facts.map((fact) => fact.kind));
    expect([...kinds].sort()).toEqual(
      ['clause', 'finding', 'goal', 'inquiry', 'item', 'memory', 'qa', 'scope', 'version'].sort(),
    );
    for (const fact of built.facts) {
      expect(fact.ref).toBe(`${fact.kind}:${fact.id}`);
    }
    for (const kind of Object.keys(built.counts.facts.byKind)) {
      expect(built.counts.facts.byKind[kind as keyof typeof built.counts.facts.byKind])
        .toBeGreaterThanOrEqual(1);
    }
    expect(built.hints.map((hint) => hint.code)).toContain('open_inquiry');
    expect(built.hints.map((hint) => hint.code)).toContain('open_finding');
  });

  it('--limit 收到每节：显式截断，计数仍反映全量', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    addNode(svc, version, '事项 1');
    addNode(svc, version, '事项 2');
    addGoal(svc, version, '目标 A');
    addGoal(svc, version, '目标 B');
    for (const text of ['论证 1', '论证 2']) {
      svc.dispatch({ type: 'record_requirement', versionId: version, kind: 'evidence', text });
    }

    const built = buildRequirementContext(svc.state, version, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });

    expect(built.truncation.requirements).toMatchObject({
      total: 2,
      kept: 1,
      limit: 1,
      truncated: true,
    });
    expect(built.counts.requirements).toMatchObject({ total: 2, active: 2 });
    expect(built.truncation.items).toMatchObject({ total: 2, kept: 1, truncated: true });
    expect(built.truncation.goals).toMatchObject({ total: 2, kept: 1, truncated: true });
    // 每类事实最多保留一条，但计数不因截断而变小。
    for (const [kind, count] of Object.entries(built.counts.facts.byKind)) {
      expect(count).toBeLessThanOrEqual(1);
      if (kind === 'item' || kind === 'goal') expect(count).toBe(1);
    }
  });
});

describe('论证草案 requirement-draft/v1', () => {
  it('合法草案去空白并规范化为白名单命令', () => {
    const parsed = parseRequirementDraft({
      schemaVersion: REQUIREMENT_DRAFT_SCHEMA_VERSION,
      version: '  V1.0  ',
      baseRevision: 3,
      reason: '  补齐论证  ',
      intent: '  解释取舍  ',
      proposalId: ' proposal:1 ',
      requirements: [
        {
          kind: 'assumption',
          text: '  玩家会回来  ',
          refs: [' version:v1 ', 'qa:qa-1'],
          falsify: '  次日留存低于 10%  ',
          reason: '  来自数据  ',
        },
      ],
    });

    expect(parsed).toMatchObject({
      version: 'V1.0',
      baseRevision: 3,
      reason: '补齐论证',
      intent: '解释取舍',
      proposalId: 'proposal:1',
    });
    expect(requirementDraftCommands('version_1', parsed)).toEqual([
      {
        type: 'record_requirement',
        versionId: 'version_1',
        kind: 'assumption',
        text: '玩家会回来',
        refs: ['version:v1', 'qa:qa-1'],
        falsify: '次日留存低于 10%',
        reason: '来自数据',
      },
    ]);
  });

  it('空草案、未知 kind、assumption 缺 falsify、未知字段、条数与长度都稳定拒绝', () => {
    const parse = (value: Record<string, unknown>) =>
      catchDomainError(() => parseRequirementDraft(value));

    expect(parse(draft('V1.0', 0, [])).code).toBe('INVALID_ARGUMENT');
    expect(parse(draft('V1.0', 0, [{ kind: 'guess', text: 'x' }])).message).toContain('kind');
    expect(parse(draft('V1.0', 0, [{ kind: 'assumption', text: 'x' }])).message).toContain(
      'falsify',
    );
    expect(parse(draft('V1.0', 0, [{ kind: 'problem', text: 'x', extra: 1 }])).message).toContain(
      '未知字段',
    );
    expect(
      parse(draft('V1.0', 0, [{ kind: 'problem', text: 'x'.repeat(2001) }])).message,
    ).toContain('不能超过');
    expect(parse({ ...draft('V1.0', 0, [{ kind: 'problem', text: 'x' }]), baseRevision: -1 }).message)
      .toContain('baseRevision');
    expect(parse({ ...draft('V1.0', 0, [{ kind: 'problem', text: 'x' }]), schemaVersion: 'requirement-draft/v2' }).code)
      .toBe('INVALID_ARGUMENT');
    expect(
      parse(
        draft(
          'V1.0',
          0,
          Array.from({ length: REQUIREMENT_ENTRY_LIMIT + 1 }, (_, index) => ({
            kind: 'problem',
            text: `问题 ${index}`,
          })),
        ),
      ).message,
    ).toContain('不能超过');
    expect(REQUIREMENT_ENTRY_LIMIT).toBe(49);
  });

  it('kind + text 重复、refs / supersedes 超限都拒绝；同文本不同 kind 允许', () => {
    const parse = (value: Record<string, unknown>) =>
      catchDomainError(() => parseRequirementDraft(value));

    const duplicate = parse(
      draft('V1.0', 0, [
        { kind: 'problem', text: '同一个问题' },
        { kind: 'problem', text: '同一个问题' },
      ]),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.message).toContain('requirements[1]');

    expect(() =>
      parseRequirementDraft(
        draft('V1.0', 0, [
          { kind: 'problem', text: '同一段文本' },
          { kind: 'evidence', text: '同一段文本' },
        ]),
      ),
    ).not.toThrow();

    expect(
      parse(
        draft('V1.0', 0, [
          {
            kind: 'problem',
            text: '引用太多',
            refs: Array.from({ length: REQUIREMENT_REFS_LIMIT + 1 }, (_, index) => `ref-${index}`),
          },
        ]),
      ).message,
    ).toContain('不能超过');
    expect(REQUIREMENT_REFS_LIMIT).toBe(20);

    expect(
      parse(
        draft('V1.0', 0, [
          {
            kind: 'problem',
            text: '取代太多',
            supersedes: Array.from(
              { length: REQUIREMENT_SUPERSEDES_LIMIT + 1 },
              (_, index) => `requirement-${index}`,
            ),
          },
        ]),
      ).message,
    ).toContain('不能超过');
    expect(REQUIREMENT_SUPERSEDES_LIMIT).toBe(10);
  });
});

describe('论证提案 requirement propose', () => {
  it('合法草案只落一条 plan.proposed：批准前不出现 requirement.recorded', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;

    const built = buildRequirementProposalCommand(
      svc.state,
      {
        draft: draft(version, svc.revision, [
          { kind: 'problem', text: '玩家不知道怎么开始', refs: [`version:${version}`] },
          { kind: 'assumption', text: '玩家会回来', falsify: '次日留存低于 10%' },
        ]),
        proposalId: 'proposal:1',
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
    // 构建是纯函数：不改 state。
    expect(JSON.stringify(svc.state)).toBe(before);

    const events = svc.dispatch(built.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.state.events.length).toBe(eventsBefore + 1);
    expect(svc.state.events.some((event) => event.type === 'requirement.recorded')).toBe(false);
  });

  it('批准并应用后才出现 requirement.recorded，revision 按命令条数递增，上下文可读回', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const built = buildRequirementProposalCommand(
      svc.state,
      {
        draft: draft(version, svc.revision, [
          { kind: 'problem', text: '问题 A' },
          { kind: 'evidence', text: '证据 B' },
          { kind: 'assumption', text: '假设 C', falsify: '如果 X 不成立则推翻' },
        ]),
        proposalId: 'proposal:2',
      },
      context(),
    );
    if (!built.ok) throw new Error('期望提案可记录');

    svc.dispatch(built.command);
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:2',
      decision: 'approve',
      reason: '确认论证',
    });
    const beforeApply = svc.revision;
    const applied = applyProposal(svc, 'proposal:2');

    expect(applied.revision).toBe(beforeApply + built.commands.length);
    const recorded = applied.state.events.filter(
      (event) => event.type === 'requirement.recorded',
    );
    expect(recorded).toHaveLength(3);
    expect(recorded.map((event) => event.projectRevision)).toEqual([
      beforeApply + 1,
      beforeApply + 2,
      beforeApply + 3,
    ]);

    const readBack = buildRequirementContext(applied.state, version, {
      generatedAt: GENERATED_AT,
    });
    expect(readBack.requirements.map((entry) => entry.kind)).toEqual([
      'problem',
      'evidence',
      'assumption',
    ]);
    expect(readBack.counts.requirements).toMatchObject({
      total: 3,
      active: 3,
      superseded: 0,
      byKind: { problem: 1, evidence: 1, boundary: 0, alternative: 0, assumption: 1 },
    });
  });

  it('结构错误仍抛错；未知 ref 与过期基线给 blocking finding，且都不落库', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const item = addNode(svc, version, '事项 A');
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const throwing = [
      draft(version, revision, []),
      draft(version, revision, [{ kind: 'guess', text: 'x' }]),
      draft(version, revision, [{ kind: 'assumption', text: 'x' }]),
    ];
    for (const entry of throwing) {
      const error = catchDomainError(() =>
        buildRequirementProposalCommand(
          svc.state,
          { draft: entry, proposalId: 'proposal:bad' },
          context(),
        ),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
    }

    const blocked: Array<{ draft: Record<string, unknown>; code: string }> = [
      {
        draft: draft(version, revision, [
          { kind: 'problem', text: 'x', refs: ['memory:does-not-exist'] },
        ]),
        code: 'unknown_fact',
      },
      {
        draft: draft(version, revision - 1, [{ kind: 'problem', text: 'x' }]),
        code: 'stale_base',
      },
    ];
    for (const [index, entry] of blocked.entries()) {
      const built = buildRequirementProposalCommand(
        svc.state,
        { draft: entry.draft, proposalId: `proposal:blocked-${index}` },
        context(),
      );
      expect(built.ok, `case ${index}`).toBe(false);
      expect(
        built.findings.some(
          (finding) => finding.code === entry.code && finding.severity === 'blocking',
        ),
        `case ${index}`,
      ).toBe(true);
    }

    // 已知 ref 可以命中：item 事实来自版本子树。
    const ok = buildRequirementProposalCommand(
      svc.state,
      {
        draft: draft(version, revision, [
          { kind: 'evidence', text: '事项存在', refs: [`item:${item}`] },
        ]),
        proposalId: 'proposal:ok',
      },
      context(),
    );
    expect(ok.ok).toBe(true);

    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);
  });

  it('内嵌命令预演失败时返回 blocking，不构造提案', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    svc.dispatch({ type: 'cancel_node', nodeId: version, reason: '这一版不做了' });
    const revision = svc.revision;

    const built = buildRequirementProposalCommand(
      svc.state,
      {
        draft: draft(version, revision, [{ kind: 'problem', text: '问题' }]),
        proposalId: 'proposal:cancelled',
      },
      context(),
    );

    expect(built.ok).toBe(false);
    if (built.ok) throw new Error('期望取消版本被拒绝');
    expect(built.blocking).toBeGreaterThan(0);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);
  });

  it('baseRevision 过期阻断；事实自基线后变化只给 stale_fact 警告', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const item = addNode(svc, version, '事项 A');
    const base = svc.revision;
    svc.dispatch({ type: 'update_node', nodeId: item, patch: { name: '事项 A 改名' } });
    const changedAt = svc.revision;

    const built = buildRequirementProposalCommand(
      svc.state,
      {
        draft: draft(version, base, [
          { kind: 'evidence', text: '事项变了', refs: [`item:${item}`] },
          { kind: 'evidence', text: '版本没变', refs: [`version:${version}`] },
        ]),
        proposalId: 'proposal:stale-fact',
      },
      context(),
    );

    expect(built.ok).toBe(false);
    if (built.ok) throw new Error('期望过期基线被阻断');
    const staleBase = built.findings.filter((finding) => finding.code === 'stale_base');
    expect(staleBase).toHaveLength(1);
    expect(staleBase[0]!.severity).toBe('blocking');
    // 只有基线之后真正变过的事实才给提示；未变化的事实不猜。
    const staleFacts = built.findings.filter((finding) => finding.code === 'stale_fact');
    expect(staleFacts).toHaveLength(1);
    expect(staleFacts[0]).toMatchObject({
      severity: 'warning',
      entryIndex: 0,
      ref: `item:${item}@r${changedAt}`,
    });

    // 同一草案换成当前基线即可提案：警告不是结论，也不阻断。
    const fresh = buildRequirementProposalCommand(
      svc.state,
      {
        draft: draft(version, changedAt, [
          { kind: 'evidence', text: '事项变了', refs: [`item:${item}`] },
        ]),
        proposalId: 'proposal:fresh',
      },
      context(),
    );
    expect(fresh.ok).toBe(true);
  });

  it('proposal 前后除新增 plan.proposed 外实体 / 条件 / 证据 / 进度 / 版本字段不变', () => {
    const svc = makeService('论证项目');
    const version = addVersion(svc);
    const goal = addGoal(svc, version, '目标 A');
    const item = addNode(svc, version, '事项 A', {
      criteria: [{ description: '测试通过' }],
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'https://example.test/report',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '完成一半',
    });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.5 });

    const snapshot = () => {
      const { revision: _revision, updatedAt: _updatedAt, ...project } = svc.state.project;
      return JSON.parse(
        JSON.stringify({
          project,
          versions: svc.state.versions,
          items: svc.state.items,
          systems: svc.state.systems,
          goals: svc.state.goals,
        }),
      ) as unknown;
    };
    const before = snapshot();
    const eventCount = svc.state.events.length;

    const built = buildRequirementProposalCommand(
      svc.state,
      {
        draft: draft(version, svc.revision, [
          {
            kind: 'problem',
            text: '问题',
            refs: [`item:${item}`, `goal:${goal}`],
          },
        ]),
        proposalId: 'proposal:readonly',
      },
      context(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案可记录');
    expect(snapshot()).toEqual(before);

    svc.dispatch(built.command);
    expect(snapshot()).toEqual(before);
    expect(svc.state.events.length).toBe(eventCount + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
  });
});
