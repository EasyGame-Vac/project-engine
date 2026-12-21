import { describe, expect, it } from 'vitest';
import {
  REPLAN_ADDRESS_LIMIT,
  REPLAN_CONTEXT_SCHEMA_VERSION,
  REPLAN_DRAFT_SCHEMA_VERSION,
  REPLAN_FACT_KINDS,
  REPLAN_HINT_CODES,
  REPLAN_SIGNAL_REF_PREFIX,
  assertReplanDraftRefs,
  buildPlanReview,
  buildReplanContext,
  buildReplanProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  execute,
  findProposal,
  parseReplanDraft,
  projectSources,
  replanSignalRef,
  simulatePlan,
  type ProjectState,
  type ReplanContext,
  type VersionDraft,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function addVersion(svc: ReturnType<typeof makeService>, name: string, delivery = ''): string {
  const id = addNode(svc, svc.state.project.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function recordAlignment(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  clauses: Array<{ key: string; text: string; goalIds: string[] }>,
): void {
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses,
    reason: '记录映射',
  });
}

/**
 * 演示版本：
 * - 一条来源原文 → 2 块，且没有论证引用；
 * - 一条对账子句没有目标 → promise-proof 的 clause_unmapped。
 */
function demoState(): { state: ProjectState; versionId: string } {
  const svc = makeService('计划修订项目');
  const versionId = addVersion(svc, 'V1.0', '交付登录闭环');
  svc.dispatch({ type: 'change_status', nodeId: versionId, to: 'in_progress' });
  svc.dispatch({
    type: 'record_source',
    title: '登录 PRD',
    text: '第一段：登录必须可用。\n\n第二段：登录失败要可恢复。',
  });
  recordAlignment(svc, versionId, [
    { key: 'c1', text: '登录必须可用', goalIds: [] },
  ]);
  return { state: svc.state, versionId };
}

function signalOf(context: ReplanContext, stage: 'source' | 'promise') {
  const signal = context.signals.find((entry) => entry.stage === stage);
  if (signal === undefined) throw new Error(`缺少 ${stage} 信号`);
  return signal;
}

function sampleDraft(
  context: ReplanContext,
  versionId: string,
): Record<string, unknown> {
  const source = signalOf(context, 'source');
  const promise = signalOf(context, 'promise');
  return {
    schemaVersion: REPLAN_DRAFT_SCHEMA_VERSION,
    baseRevision: context.baseRevision,
    reason: '补登录目标与事项，回应来源未映射与承诺无目标',
    addresses: [source.ref, promise.ref],
    draft: {
      schemaVersion: 'version-draft/v1',
      draftId: 'replan-demo',
      version: versionId,
      baseRevision: context.baseRevision,
      delivery: null,
      expectation: null,
      goals: [
        {
          key: 'g-login',
          name: '登录目标',
          content: '完成登录闭环',
          kind: 'implementation',
          items: ['i-login'],
          serves: ['c1'],
        },
      ],
      systems: [],
      items: [
        {
          key: 'i-login',
          name: '登录事项',
          goal: 'g-login',
          type: null,
          parent: null,
          system: null,
          criteria: [{ description: '登录可用', required: true }],
          dependsOn: [],
        },
      ],
    },
  };
}

/** 走完提案：记录 → 批准（不应用）→ 应用。 */
function landProposal(
  state: ProjectState,
  command: Extract<ReturnType<typeof buildReplanProposalCommand> & { ok: true }, { ok: true }>['command'],
  start = 50_000,
): ProjectState {
  const record = simulatePlan(
    state,
    [command],
    createSystemContext({
      ids: createSequentialIds(start),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'tester', type: 'user' },
    }),
  );
  expect(record.ok, JSON.stringify(record.failure)).toBe(true);
  const proposed = findProposal(record.state, command.proposalId);
  if (proposed === null) throw new Error('提案不存在');
  expect(proposed.status).toBe('proposed');

  const approve = simulatePlan(
    record.state,
    [
      {
        type: 'resolve_proposal',
        proposalId: command.proposalId,
        decision: 'approve',
        reason: '同意落地',
      },
    ],
    createSystemContext({
      ids: createSequentialIds(start + 1000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'tester', type: 'user' },
    }),
  );
  expect(approve.ok, JSON.stringify(approve.failure)).toBe(true);
  const approved = findProposal(approve.state, command.proposalId);
  if (approved === null) throw new Error('批准后提案不存在');
  expect(approved.status).toBe('approved');
  expect(approved.appliedRevision).toBeNull();

  const applied = simulatePlan(
    approve.state,
    approved.commands,
    createSystemContext({
      ids: createSequentialIds(start + 2000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'applier', type: 'user' },
      plan: { id: approved.planId, reason: approved.reason },
    }),
  );
  expect(applied.ok, JSON.stringify(applied.failure)).toBe(true);
  return applied.state;
}

describe('replan-context/v1', () => {
  it('协议固定：信号 ref 前缀、事实种类与提示顺序', () => {
    expect(REPLAN_CONTEXT_SCHEMA_VERSION).toBe('replan-context/v1');
    expect(REPLAN_DRAFT_SCHEMA_VERSION).toBe('replan-draft/v1');
    expect(REPLAN_SIGNAL_REF_PREFIX).toBe('signal:');
    expect(REPLAN_FACT_KINDS).toEqual([
      'signal',
      'source',
      'clause',
      'requirement',
      'inquiry',
    ]);
    expect(REPLAN_HINT_CODES).toEqual([
      'heuristic_attention',
      'no_signal',
      'signals_truncated',
    ]);
    expect(
      replanSignalRef({ stage: 'source', code: 'unmapped_chunk', refId: 'source:s1:c1' }),
    ).toBe('signal:source:unmapped_chunk:source:s1:c1');
  });

  it('演示：来源未映射 + 承诺子句无目标 → 信号带稳定 ref，事实可引用', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });

    expect(context.schemaVersion).toBe(REPLAN_CONTEXT_SCHEMA_VERSION);
    expect(context.baseRevision).toBe(state.project.revision);
    expect(context.version).toMatchObject({
      id: versionId,
      name: 'V1.0',
      promise: '交付登录闭环',
    });
    expect(context.review.schemaVersion).toBe('plan-review/v1');

    const source = signalOf(context, 'source');
    expect(source.code).toBe('unmapped_chunk');
    expect(source.heuristic).toBe(true);
    const promise = signalOf(context, 'promise');
    expect(promise.code).toBe('clause_unmapped');
    expect(promise.refId).toBe('c1');

    const refs = context.signals.map((signal) => signal.ref);
    expect(new Set(refs).size).toBe(refs.length);
    for (const signal of context.signals) {
      expect(signal.ref.startsWith(REPLAN_SIGNAL_REF_PREFIX)).toBe(true);
      expect(signal.heuristic).toBe(true);
      expect(context.facts.some((fact) => fact.ref === signal.ref && fact.kind === 'signal')).toBe(
        true,
      );
    }

    expect(context.draftContext.version.id).toBe(versionId);
    expect(context.draftContext.tree.version).toBe(versionId);
    expect(context.sourceBlocks.map((block) => block.ref)).toEqual(
      projectSources(state).flatMap((entry) => entry.chunkRefs),
    );
    expect(context.hints.every((hint) => hint.heuristic)).toBe(true);
    expect(context.hints.map((hint) => hint.code)).toContain('heuristic_attention');
    expect(context.draft.schemaVersion).toBe(REPLAN_DRAFT_SCHEMA_VERSION);
    expect(context.draft.addressSource).toBe('signals[].ref');
    expect(context.draft.limits.addresses).toBe(REPLAN_ADDRESS_LIMIT);
  });

  it('ref 与 plan-review 动作一一对应，且同一输入输出完全一致', () => {
    const { state, versionId } = demoState();
    const first = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const second = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    expect(second).toEqual(first);

    const review = buildPlanReview(state, versionId, { generatedAt: GENERATED_AT });
    const actions = review.stages.flatMap((stage) => stage.actions);
    expect(first.signals.map((signal) => signal.ref)).toEqual(
      actions.map((action) => replanSignalRef(action)),
    );
  });

  it('只读：不改 state、不产生事件、不改 revision', () => {
    const { state, versionId } = demoState();
    const before = JSON.stringify(state);
    const revision = state.project.revision;
    const events = state.events.length;

    buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });

    expect(JSON.stringify(state)).toBe(before);
    expect(state.project.revision).toBe(revision);
    expect(state.events).toHaveLength(events);
  });

  it('计数 / 截断显式：limit 与 sourceBlockLimit 收紧时保留 total 并标注 truncated', () => {
    const { state, versionId } = demoState();
    const full = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const limited = buildReplanContext(state, versionId, {
      generatedAt: GENERATED_AT,
      limit: 1,
      sourceBlockLimit: 1,
    });

    expect(limited.counts.signals.total).toBe(full.counts.signals.total);
    expect(limited.signals.length).toBeLessThanOrEqual(full.signals.length);
    expect(limited.truncation.signals.truncated).toBe(limited.review.truncated);
    expect(limited.truncation.sourceBlocks).toEqual({
      total: full.sourceBlocks.length,
      kept: 1,
      limit: 1,
      truncated: full.sourceBlocks.length > 1,
    });
    expect(limited.facts.filter((fact) => fact.kind === 'source')).toHaveLength(1);

    expect(() =>
      buildReplanContext(state, versionId, { generatedAt: GENERATED_AT, limit: 0 }),
    ).toThrowError();
    expect(() =>
      buildReplanContext(state, versionId, {
        generatedAt: GENERATED_AT,
        sourceBlockLimit: 1.5,
      }),
    ).toThrowError();
    expect(() =>
      buildReplanContext(state, versionId, { generatedAt: '   ' }),
    ).toThrowError();
  });
});

describe('replan-draft/v1 解析与地址校验', () => {
  it('合法信封：schemaVersion 可省略，输出固定 v1；地址去空白', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const raw = sampleDraft(context, versionId) as Record<string, unknown>;
    delete raw['schemaVersion'];
    raw['addresses'] = (raw['addresses'] as string[]).map((address) => `  ${address}  `);

    const draft = parseReplanDraft(raw);
    expect(draft.schemaVersion).toBe(REPLAN_DRAFT_SCHEMA_VERSION);
    expect(draft.addresses).toEqual([signalOf(context, 'source').ref, signalOf(context, 'promise').ref]);
    expect(draft.intent).toBeUndefined();
  });

  it('未知字段、错误 schemaVersion、非法 baseRevision、空 reason 全部拒绝', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const base = sampleDraft(context, versionId);

    expect(catchDomainError(() => parseReplanDraft({ ...base, extra: true })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() => parseReplanDraft({ ...base, schemaVersion: 'replan-draft/v2' })).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() => parseReplanDraft({ ...base, baseRevision: -1 })).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() => parseReplanDraft({ ...base, reason: '   ' })).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('addresses 为空、重复、超过上限或非字符串全部拒绝', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const base = sampleDraft(context, versionId);
    const address = signalOf(context, 'source').ref;

    expect(catchDomainError(() => parseReplanDraft({ ...base, addresses: [] })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() => parseReplanDraft({ ...base, addresses: [address, address] })).code,
    ).toBe('DUPLICATE');
    expect(
      catchDomainError(() =>
        parseReplanDraft({
          ...base,
          addresses: Array.from({ length: REPLAN_ADDRESS_LIMIT + 1 }, (_, index) => `signal:${index}`),
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() => parseReplanDraft({ ...base, addresses: [address, 42] })).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('内层 draft 复用 parseVersionDraft：非法草案与未知字段直接拒绝', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const base = sampleDraft(context, versionId);
    expect(
      catchDomainError(() =>
        parseReplanDraft({
          ...base,
          draft: { ...(base['draft'] as Record<string, unknown>), draftId: '含 空格' },
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        parseReplanDraft({
          ...base,
          draft: { ...(base['draft'] as Record<string, unknown>), extra: true },
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('baseRevision 过期 → VERSION_CONFLICT', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const draft = parseReplanDraft({
      ...sampleDraft(context, versionId),
      baseRevision: context.baseRevision + 1,
    });
    expect(catchDomainError(() => assertReplanDraftRefs(state, draft, context)).code).toBe(
      'VERSION_CONFLICT',
    );
  });

  it('未知 address、版本不匹配、空草案全部拒绝', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });

    const unknown = parseReplanDraft({
      ...sampleDraft(context, versionId),
      addresses: ['signal:source:unmapped_chunk:missing'],
    });
    expect(catchDomainError(() => assertReplanDraftRefs(state, unknown, context)).code).toBe(
      'INVALID_ARGUMENT',
    );

    const two = makeService('双版本项目');
    const firstVersion = addVersion(two, 'V1.0');
    const secondVersion = addVersion(two, 'V2.0');
    const twoContext = buildReplanContext(two.state, firstVersion, {
      generatedAt: GENERATED_AT,
    });
    const mismatched = parseReplanDraft({
      baseRevision: twoContext.baseRevision,
      reason: '测试版本不匹配',
      addresses: ['signal:placeholder'],
      draft: {
        ...(sampleDraft(context, versionId)['draft'] as Record<string, unknown>),
        version: secondVersion,
      },
    });
    expect(catchDomainError(() => assertReplanDraftRefs(two.state, mismatched, twoContext)).code).toBe(
      'INVALID_ARGUMENT',
    );

    const empty = parseReplanDraft({
      ...sampleDraft(context, versionId),
      draft: {
        ...(sampleDraft(context, versionId)['draft'] as Record<string, unknown>),
        goals: [],
        systems: [],
        items: [],
      },
    });
    expect(catchDomainError(() => assertReplanDraftRefs(state, empty, context)).code).toBe(
      'INVALID_ARGUMENT',
    );

    const valid = parseReplanDraft(sampleDraft(context, versionId));
    expect(() => assertReplanDraftRefs(state, valid, context)).not.toThrow();
  });
});

describe('replan propose：只成案', () => {
  it('合法草案 → 一条 record_proposal，命令来自版本草案，且不改 state', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const before = JSON.stringify(state);
    const built = buildReplanProposalCommand(
      state,
      { draft: sampleDraft(context, versionId), proposalId: 'proposal:replan-demo' },
      createSystemContext({ actor: { id: 'replan-propose', type: 'agent' } }),
    );

    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.proposalId).toBe('proposal:replan-demo');
    expect(built.command.commands.length).toBe(built.commandCount);
    expect(built.addresses).toEqual([
      signalOf(context, 'source').ref,
      signalOf(context, 'promise').ref,
    ]);
    expect(built.versionId).toBe(versionId);
    expect(built.landingPlanId).not.toBe(built.planId);
    expect(JSON.stringify(state)).toBe(before);
  });

  it('草案有 blocking 缺口时拒绝，不构造提案', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const sample = sampleDraft(context, versionId);
    const draft = sample['draft'] as Record<string, unknown>;
    const items = draft['items'] as Array<Record<string, unknown>>;
    const built = buildReplanProposalCommand(
      state,
      {
        draft: {
          ...sample,
          draft: {
            ...draft,
            items: [{ ...items[0], parent: 'i-login' }],
          },
        },
        proposalId: 'proposal:replan-cycle',
      },
      createSystemContext({ actor: { id: 'replan-propose', type: 'agent' } }),
    );

    expect(built.ok).toBe(false);
    expect('command' in built).toBe(false);
    expect(built.blocking).toBeGreaterThan(0);
    expect(built.findings.some((finding) => finding.code === 'parent_cycle')).toBe(true);
  });

  it('超过提案命令上限明确拒绝', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const sample = sampleDraft(context, versionId);
    const draft = sample['draft'] as Record<string, unknown>;
    const goals = Array.from({ length: 25 }, (_, index) => ({
      key: `g${index}`,
      name: `目标 ${index}`,
      content: `目标内容 ${index}`,
      kind: 'implementation',
      items: [`i${index}`],
      serves: ['c1'],
    }));
    const items = Array.from({ length: 25 }, (_, index) => ({
      key: `i${index}`,
      name: `事项 ${index}`,
      goal: `g${index}`,
      type: null,
      parent: null,
      system: null,
      criteria: [{ description: `条件 ${index}`, required: true }],
      dependsOn: [],
    }));
    const built = buildReplanProposalCommand(
      state,
      {
        draft: { ...sample, draft: { ...draft, goals, items } },
        proposalId: 'proposal:replan-too-many',
      },
      createSystemContext({ actor: { id: 'replan-propose', type: 'agent' } }),
    );

    expect(built.ok).toBe(false);
    expect(built.commandCount).toBeGreaterThan(49);
    expect(
      built.findings.some((finding) => finding.code === 'too_many_structure_commands'),
    ).toBe(true);
  });

  it('演示：两条信号 → 声明 addresses 的修订草案 → 成案应用补目标 / 事项 / 条件；再用既有命令关闭信号', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const sourceSignal = signalOf(context, 'source');
    const promiseSignal = signalOf(context, 'promise');

    const built = buildReplanProposalCommand(
      state,
      { draft: sampleDraft(context, versionId), proposalId: 'proposal:replan-demo' },
      createSystemContext({ actor: { id: 'replan-propose', type: 'agent' } }),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const applied = landProposal(state, built.command);
    const goal = Object.values(applied.goals).find((entry) => entry.name === '登录目标')!;
    const item = Object.values(applied.items).find((entry) => entry.name === '登录事项')!;
    expect(goal).toBeDefined();
    expect(item.criteria).toHaveLength(1);
    expect(item.criteria[0]!.required).toBe(true);

    // 版本草案的命令集不含 record_alignment / record_requirement：
    // 用既有命令关闭这两条信号，再体检确认它们消失。
    const withAlignment = execute(
      applied,
      {
        type: 'record_alignment',
        versionId,
        promise: applied.versions[versionId]!.description,
        clauses: [{ key: 'c1', text: '登录必须可用', goalIds: [goal.id] }],
        reason: '补目标映射',
      },
      createSystemContext({
        ids: createSequentialIds(120_000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      }),
    ).state;
    const source = projectSources(withAlignment)[0]!;
    const closed = execute(
      withAlignment,
      {
        type: 'record_requirement',
        versionId,
        kind: 'evidence',
        text: '登录需求来源已接住',
        refs: source.chunks.map((chunk) => chunk.ref),
      },
      createSystemContext({
        ids: createSequentialIds(130_000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      }),
    ).state;

    const after = buildPlanReview(closed, versionId, { generatedAt: GENERATED_AT });
    const afterActions = after.stages.flatMap((stage) => stage.actions);
    expect(
      afterActions.some(
        (action) => action.stage === 'source' && action.code === 'unmapped_chunk',
      ),
    ).toBe(false);
    expect(
      afterActions.some(
        (action) =>
          action.stage === 'promise' &&
          action.code === 'clause_unmapped' &&
          action.refId === 'c1',
      ),
    ).toBe(false);
    expect(sourceSignal.ref).not.toBe(promiseSignal.ref);
  });

  it('缺少 proposalId 时拒绝', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    expect(() =>
      buildReplanProposalCommand(
        state,
        { draft: sampleDraft(context, versionId) },
        createSystemContext({ actor: { id: 'replan-propose', type: 'agent' } }),
      ),
    ).toThrowError();
  });

  it('非 dry-run 与 dry-run 共用同一预演：提案命令只有 record_proposal', () => {
    const { state, versionId } = demoState();
    const context = buildReplanContext(state, versionId, { generatedAt: GENERATED_AT });
    const built = buildReplanProposalCommand(
      state,
      { draft: sampleDraft(context, versionId), proposalId: 'proposal:replan-demo' },
      createSystemContext({ actor: { id: 'replan-propose', type: 'agent' } }),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands.every((command) => command.type !== 'resolve_proposal')).toBe(
      true,
    );
    expect(built.commands).toEqual(built.command.commands);
  });
});

describe('版本草案引用', () => {
  it('VersionDraft 类型仍由 draft.ts 唯一拥有', () => {
    const draft: VersionDraft = {
      schemaVersion: 'version-draft/v1',
      draftId: 'shape',
      version: 'v',
      delivery: null,
      expectation: null,
      goals: [],
      systems: [],
      items: [],
    };
    expect(draft.schemaVersion).toBe('version-draft/v1');
  });
});
