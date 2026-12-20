import { describe, expect, it } from 'vitest';
import {
  SHIFT_CONTEXT_SCHEMA_VERSION,
  SHIFT_DRAFT_OPERATION_LIMIT,
  SHIFT_DRAFT_OPERATIONS,
  SHIFT_DRAFT_SCHEMA_VERSION,
  SHIFT_FACT_KINDS,
  SHIFT_REPORT_BOUNDARY_STATEMENT,
  SHIFT_REPORT_CLOSEOUT_CODES,
  SHIFT_REPORT_LIMIT,
  SHIFT_REPORT_SCHEMA_VERSION,
  WORK_SHIFT_BOUNDARY_STATEMENT,
  WORK_SHIFT_DECISION_CODES,
  WORK_SHIFT_LIMIT,
  WORK_SHIFT_LIMIT_MAX,
  WORK_SHIFT_REASON_CODES,
  WORK_SHIFT_SCHEMA_VERSION,
  WORK_SHIFT_STOP_CODES,
  assertProposalApplicable,
  assertShiftDraftReferences,
  buildShiftContext,
  buildShiftPlan,
  buildShiftReport,
  buildShiftStartProposal,
  callAgentTool,
  DomainError,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  listAgentTools,
  parseShiftDraft,
  ProjectService,
  shiftDraftCommands,
  simulatePlan,
  type AgentToolBackend,
  type BuildWorkShiftOptions,
  type Command,
  type ProposeShiftOutput,
  type ShiftContext,
} from '../src/index.js';
import {
  FIXED_START,
  addNode,
  catchDomainError,
  completeLeaf,
  makeService,
  submitForReview,
} from './helpers.js';

function setup(name = '班次项目') {
  const svc = makeService(name);
  const version = addNode(svc, svc.rootId, 'V0.3', { type: 'version' });
  return { svc, version };
}

function build(
  svc: ProjectService,
  ref = 'V0.3',
  options: Partial<BuildWorkShiftOptions> = {},
) {
  return buildShiftPlan(svc.state, ref, {
    generatedAt: FIXED_START,
    now: FIXED_START,
    ...options,
  });
}

function declare(svc: ProjectService, itemId: string, paths: string[]): void {
  svc.dispatch({ type: 'declare_item_paths', itemId, paths, reason: '路径声明' });
}

describe('班次建议 work-shift/v1', () => {
  it('协议版本、边界与 code 表固定：班次是建议，不是锁 / 执行 / 裁决', () => {
    const { svc, version } = setup();
    addNode(svc, version, '占位');
    const plan = build(svc);

    expect(plan.schemaVersion).toBe(WORK_SHIFT_SCHEMA_VERSION);
    expect(WORK_SHIFT_SCHEMA_VERSION).toBe('work-shift/v1');
    expect(plan.boundary).toEqual({
      advisory: true,
      lock: false,
      gate: false,
      statement: WORK_SHIFT_BOUNDARY_STATEMENT,
    });
    expect(WORK_SHIFT_BOUNDARY_STATEMENT).toBe(
      '班次是建议，不是锁；提案不是执行；报告不是裁决。',
    );
    expect(plan.generatedAt).toBe(FIXED_START);
    expect(plan.now).toBe(FIXED_START);
    expect(plan.limit).toBe(WORK_SHIFT_LIMIT);
    expect(WORK_SHIFT_LIMIT_MAX).toBeGreaterThanOrEqual(WORK_SHIFT_LIMIT);
    expect(new Set(WORK_SHIFT_REASON_CODES).size).toBe(WORK_SHIFT_REASON_CODES.length);
    expect(new Set(WORK_SHIFT_DECISION_CODES).size).toBe(WORK_SHIFT_DECISION_CODES.length);
    expect(new Set(WORK_SHIFT_STOP_CODES).size).toBe(WORK_SHIFT_STOP_CODES.length);
  });

  it('版本不存在 / 已删除 / 重名：固定错误码，不静默选一个；按 id 可精确解析', () => {
    const svc = makeService('版本解析');
    const version = addNode(svc, svc.rootId, '唯一版本', { type: 'version' });
    const child = addNode(svc, version, '事项');
    addNode(svc, svc.rootId, '同名', { type: 'version' });
    addNode(svc, svc.rootId, '同名', { type: 'version' });

    expect(catchDomainError(() => build(svc, '不存在')).code).toBe('NODE_NOT_FOUND');
    const duplicate = catchDomainError(() => build(svc, '同名'));
    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.details['candidates']).toHaveLength(2);
    expect(build(svc, version).version.id).toBe(version);
    expect(build(svc, '唯一版本').version.id).toBe(version);

    svc.dispatch({ type: 'delete_node', nodeId: child });
    svc.dispatch({ type: 'delete_node', nodeId: version });
    expect(catchDomainError(() => build(svc, version)).code).toBe('NODE_NOT_FOUND');
  });

  it('--wave 非法或该波不存在：INVALID_ARGUMENT；没有可开工波次：显式 empty，不伪造空班次', () => {
    const { svc, version } = setup();
    addNode(svc, version, '事项 A');
    expect(catchDomainError(() => build(svc, 'V0.3', { wave: 0 })).code).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => build(svc, 'V0.3', { wave: -1 })).code).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => build(svc, 'V0.3', { wave: 2 })).code).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => build(svc, 'V0.3', { wave: 99 })).code).toBe('INVALID_ARGUMENT');

    const emptySvc = makeService('空版本');
    const emptyVersion = addNode(emptySvc, emptySvc.rootId, '空', { type: 'version' });
    completeLeaf(emptySvc, addNode(emptySvc, emptyVersion, '已完成'));
    const plan = build(emptySvc, '空');
    expect(plan.status).toBe('empty');
    expect(plan.shiftId).toBeNull();
    expect(plan.wave).toBeNull();
    expect(plan.shift).toEqual({ entries: [], total: 0, truncated: false });
    expect(plan.stops.entries.map((stop) => stop.code)).toContain('empty');
    expect(plan.stops.entries.find((stop) => stop.code === 'empty')?.message).toContain(
      '没有可开工波次',
    );
    expect(catchDomainError(() => build(emptySvc, '空', { wave: 1 })).code).toBe(
      'INVALID_ARGUMENT',
    );
  });

  it('Demo：8 个事项、共享路径、依赖、已租、review；--wave 1 给出班次 id、成员、冲突、占用与门禁摘要', () => {
    const { svc, version } = setup();
    const sharedA = addNode(svc, version, '共享 A');
    const sharedB = addNode(svc, version, '共享 B');
    const prerequisite = addNode(svc, version, '前置');
    const dependent = addNode(svc, version, '后继');
    const leased = addNode(svc, version, '已租');
    const review = addNode(svc, version, '待审查');
    const plain = addNode(svc, version, '普通');
    const completed = addNode(svc, version, '已完成');

    declare(svc, sharedA, ['packages/core/src']);
    declare(svc, sharedB, ['packages/core/src']);
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: dependent,
    });
    svc.dispatch({ type: 'claim_work', nodeId: leased, session: '会话-1', reason: '开始' });
    submitForReview(svc, review);
    completeLeaf(svc, completed);
    svc.dispatch({
      type: 'add_criterion',
      nodeId: sharedA,
      description: '测试通过',
      required: true,
    });

    const plan = build(svc, 'V0.3', { wave: 1 });
    expect(plan.status).toBe('ready');
    expect(plan.wave).toBe(1);
    expect(plan.shiftId).toBe(`shift:${version}:w1:r${svc.revision}`);
    expect(plan.counts.members).toBe(3);
    expect(plan.shift.entries.map((item) => item.itemId)).toEqual([
      sharedA,
      prerequisite,
      plain,
    ]);

    const conflict = plan.conflicts.entries.find(
      (entry) =>
        entry.kind === 'path_overlap' &&
        entry.itemIds.includes(sharedA) &&
        entry.itemIds.includes(sharedB),
    );
    expect(conflict?.paths).toEqual(['packages/core/src']);

    expect(plan.occupied.total).toBe(1);
    expect(plan.occupied.entries[0]?.itemId).toBe(leased);
    expect(plan.occupied.entries[0]?.lease?.session).toBe('会话-1');
    expect(plan.review.total).toBe(1);
    expect(plan.review.entries[0]?.itemId).toBe(review);
    expect(plan.excluded.total).toBe(1);
    expect(plan.excluded.entries[0]?.itemId).toBe(completed);

    const sharedEntry = plan.shift.entries.find((item) => item.itemId === sharedA)!;
    expect(sharedEntry.gate).toMatchObject({
      criteria: 1,
      required: 1,
      unknown: 1,
      accepted: false,
    });
    expect(sharedEntry.gate.unmetRequired).toHaveLength(1);
    expect(sharedEntry.lease).toBeNull();
    expect(sharedEntry.openRound).toBeNull();
    expect(sharedEntry.contract).toBe('none');
    expect(sharedEntry.contractId).toBeNull();
    expect(sharedEntry.decision).toBe('review');

    const stopCodes = plan.stops.entries.map((stop) => stop.code);
    expect(stopCodes).toEqual(
      expect.arrayContaining(['conflict', 'occupied', 'review_pending', 'acceptance_pending']),
    );
    expect(plan.stops.entries.find((stop) => stop.code === 'occupied')?.itemIds).toContain(
      leased,
    );
  });

  it('同一 revision 输出稳定；不写 state、不产生事件、不改 revision', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');
    addNode(svc, version, 'B');
    const snapshot = JSON.stringify(svc.state);
    const revision = svc.revision;
    const events = svc.state.events.length;

    const first = build(svc, 'V0.3');
    const second = build(svc, 'V0.3');
    expect(first).toEqual(second);
    expect(first.shiftId).toBe(`shift:${version}:w1:r${revision}`);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(events);
    expect(JSON.stringify(svc.state)).toBe(snapshot);
  });

  it('计数按全量，分节按 limit 独立截断；total / truncated 显式', () => {
    const { svc, version } = setup();
    // 5 个成员：一个有依赖、一个有冲突、一个有未满足门禁、两个普通。
    const withDependency = addNode(svc, version, '有依赖');
    const prerequisite = addNode(svc, version, '前置');
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: withDependency,
    });
    const sharedA = addNode(svc, version, '共享 A');
    const sharedB = addNode(svc, version, '共享 B');
    declare(svc, sharedA, ['src/a']);
    declare(svc, sharedB, ['src/a']);
    const gated = addNode(svc, version, '有门禁');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: gated,
      description: '必须通过',
      required: true,
    });
    addNode(svc, version, '普通');

    const plan = build(svc, 'V0.3', { wave: 1, limit: 2 });
    expect(plan.limit).toBe(2);
    expect(plan.counts.members).toBe(plan.shift.total);
    expect(plan.shift.total).toBeGreaterThan(2);
    expect(plan.shift.entries).toHaveLength(2);
    expect(plan.shift.truncated).toBe(true);
    expect(plan.waves[0]!.total).toBeGreaterThan(2);
    expect(plan.waves[0]!.items).toHaveLength(2);
    expect(plan.waves[0]!.truncated).toBe(true);
    expect(plan.reasons.total).toBeGreaterThan(2);
    expect(plan.reasons.entries).toHaveLength(2);
    expect(plan.reasons.truncated).toBe(true);
    expect(plan.counts.assignable).toBeGreaterThanOrEqual(plan.counts.members);
    expect(catchDomainError(() => build(svc, 'V0.3', { limit: 0 })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() => build(svc, 'V0.3', { limit: WORK_SHIFT_LIMIT_MAX + 1 })).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('now 只影响租约过期判断；缺省等于 generatedAt，不读系统时钟', () => {
    const { svc, version } = setup();
    const leased = addNode(svc, version, '已租');
    svc.dispatch({
      type: 'claim_work',
      nodeId: leased,
      session: '会话-1',
      ttlMinutes: 5,
      reason: '开始',
    });
    const atStart = build(svc, 'V0.3');
    expect(atStart.now).toBe(FIXED_START);
    expect(atStart.occupied.total).toBe(1);

    const later = '2026-11-24T10:00:00.000Z';
    const expired = build(svc, 'V0.3', { now: later });
    expect(expired.generatedAt).toBe(FIXED_START);
    expect(expired.now).toBe(later);
    expect(expired.occupied.total).toBe(0);
    expect(expired.waves[0]?.items.map((item) => item.itemId)).toContain(leased);
  });
});

function addCriterion(
  svc: ProjectService,
  itemId: string,
  description = '测试通过',
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required: true });
  return svc.state.items[itemId]!.criteria.at(-1)!.id;
}

function checkContext() {
  return createSystemContext({
    ids: createSequentialIds(),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'shift-test', type: 'agent' },
  });
}

function draftOf(
  svc: ProjectService,
  version: string,
  operations: unknown[],
  baseRevision = svc.revision,
) {
  return parseShiftDraft({
    schemaVersion: SHIFT_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision,
    wave: 1,
    operations,
  });
}

describe('班次上下文 shift-context/v1', () => {
  it('事实 ref 稳定、去重、按 kind 截断并显式标注；草案合同固定', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, 'A 核心');
    const second = addNode(svc, version, 'B 并行');
    const leased = addNode(svc, version, 'C 已租');
    const criterion = addCriterion(svc, first);
    declare(svc, first, ['packages/core/src']);
    declare(svc, second, ['packages/core/src']);
    svc.dispatch({
      type: 'claim_work',
      nodeId: leased,
      session: '会话-1',
      reason: '开始',
    });
    const before = JSON.stringify(svc.state);

    const context = buildShiftContext(svc.state, 'V0.3', {
      generatedAt: FIXED_START,
      now: FIXED_START,
      wave: 1,
    });
    expect(context.schemaVersion).toBe(SHIFT_CONTEXT_SCHEMA_VERSION);
    expect(context.baseRevision).toBe(svc.revision);
    expect(context.revision).toBe(svc.revision);
    expect(context.wave).toBe(1);
    expect(context.boundary).toMatchObject({
      advisory: true,
      lock: false,
      gate: false,
      readOnly: true,
      writes: [],
    });

    const refs = context.facts.map((fact) => fact.ref);
    expect(refs).toContain(`version:${version}`);
    expect(refs).toContain('wave:1');
    expect(refs).toContain(`item:${first}`);
    expect(refs).toContain(`item:${second}`);
    expect(refs).toContain(`criterion:${first}:${criterion}`);
    expect(refs).toContain(`path:${first}:packages/core/src`);
    expect(refs).toContain(`conflict:${[first, second].sort().join(':')}`);
    expect(refs.some((ref) => ref.startsWith('lease:'))).toBe(true);
    expect(new Set(refs).size).toBe(refs.length);

    // 固定 kind 顺序：只出现存在的种类，但相对顺序不变。
    const kinds = [...new Set(context.facts.map((fact) => fact.kind))];
    expect(kinds).toEqual(SHIFT_FACT_KINDS.filter((kind) => kinds.includes(kind)));
    expect(context.factCounts.total).toBe(refs.length);
    expect(context.factCounts.byKind.item.total).toBeGreaterThanOrEqual(3);
    expect(context.factTruncation.truncated).toBe(false);

    expect(context.draft.schemaVersion).toBe(SHIFT_DRAFT_SCHEMA_VERSION);
    expect(context.draft.operations).toEqual([...SHIFT_DRAFT_OPERATIONS]);
    expect(context.draft.limits.operations).toBe(SHIFT_DRAFT_OPERATION_LIMIT);

    expect(JSON.stringify(svc.state)).toBe(before);
    expect(
      buildShiftContext(svc.state, 'V0.3', {
        generatedAt: FIXED_START,
        now: FIXED_START,
        wave: 1,
      }),
    ).toEqual(context);

    const limited = buildShiftContext(svc.state, 'V0.3', {
      generatedAt: FIXED_START,
      now: FIXED_START,
      wave: 1,
      factLimit: 1,
    });
    expect(limited.factTruncation.limit).toBe(1);
    expect(limited.factCounts.byKind.item).toEqual({
      total: context.factCounts.byKind.item.total,
      kept: 1,
    });
    expect(
      limited.factTruncation.sections.find((section) => section.kind === 'item'),
    ).toMatchObject({ limit: 1, kept: 1, truncated: true });
  });

  it('版本不存在 / 重名与非法 factLimit 都 Fail Fast', () => {
    const { svc } = setup();
    expect(catchDomainError(() => buildShiftContext(svc.state, '不存在', {
      generatedAt: FIXED_START,
    })).code).toBe('NODE_NOT_FOUND');
    expect(catchDomainError(() => buildShiftContext(svc.state, 'V0.3', {
      generatedAt: FIXED_START,
      factLimit: 0,
    })).code).toBe('INVALID_ARGUMENT');

    addNode(svc, svc.rootId, '同名', { type: 'version' });
    addNode(svc, svc.rootId, '同名', { type: 'version' });
    expect(catchDomainError(() => buildShiftContext(svc.state, '同名', {
      generatedAt: FIXED_START,
    })).code).toBe('DUPLICATE');
  });
});

describe('班次草案 shift-draft/v1', () => {
  it('白名单固定：只允许四类操作，上限 49', () => {
    expect(SHIFT_DRAFT_OPERATIONS).toEqual([
      'claim_work',
      'open_round',
      'record_work_contract',
      'record_inquiry',
    ]);
    expect(SHIFT_DRAFT_OPERATION_LIMIT).toBe(49);
  });

  it('结构：未知字段、非法操作、超限整份拒绝', () => {
    const { svc, version } = setup();
    const item = addNode(svc, version, '事项');
    const base = {
      schemaVersion: SHIFT_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision: svc.revision,
      wave: 1,
      operations: [{ type: 'claim_work', item, reason: '开工' }],
    };

    expect(() => parseShiftDraft({ ...base, extra: 1 })).toThrowError(/未知字段/);
    expect(() => parseShiftDraft({ ...base, schemaVersion: 'shift-draft/v2' })).toThrowError(
      /schemaVersion/,
    );
    expect(() => parseShiftDraft({ ...base, wave: 0 })).toThrowError(/wave/);
    for (const type of [
      'complete_node',
      'cancel_node',
      'delete_node',
      'release_work',
      'resolve_proposal',
    ]) {
      expect(() =>
        parseShiftDraft({ ...base, operations: [{ type, item }] }),
      ).toThrowError(/type 非法/);
    }
    expect(() =>
      parseShiftDraft({
        ...base,
        operations: Array.from({ length: SHIFT_DRAFT_OPERATION_LIMIT + 1 }, () => ({
          type: 'claim_work',
          item,
          reason: '开工',
        })),
      }),
    ).toThrowError(/不能超过/);
    expect(() =>
      parseShiftDraft({
        ...base,
        operations: [{ type: 'claim_work', item, reason: '开工', ttlMinutes: 1 }],
      }),
    ).toThrowError(/ttlMinutes/);
    expect(() =>
      parseShiftDraft({
        ...base,
        operations: [
          {
            type: 'record_work_contract',
            item,
            criteriaIds: ['c-1'],
            intent: '意图',
            stopConditions: [],
            reason: '契约',
          },
        ],
      }),
    ).toThrowError(/stopConditions/);
  });

  it('引用校验：过期基线 VERSION_CONFLICT；跨波次、重复事项、借用条件都拒绝', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, 'A');
    const second = addNode(svc, version, 'B');
    const secondCriterion = addCriterion(svc, second);

    const stale = catchDomainError(() =>
      assertShiftDraftReferences(
        svc.state,
        draftOf(
          svc,
          version,
          [{ type: 'claim_work', item: first, reason: '开工' }],
          svc.revision - 1,
        ),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');

    const duplicate = catchDomainError(() =>
      assertShiftDraftReferences(
        svc.state,
        draftOf(svc, version, [
          { type: 'claim_work', item: first, reason: '开工' },
          { type: 'claim_work', item: first, reason: '再开工' },
        ]),
      ),
    );
    expect(duplicate.code).toBe('DUPLICATE');

    const borrowed = catchDomainError(() =>
      assertShiftDraftReferences(
        svc.state,
        draftOf(svc, version, [
          {
            type: 'record_work_contract',
            item: first,
            criteriaIds: [secondCriterion],
            intent: '完成',
            stopConditions: ['测试通过'],
            reason: '契约',
          },
        ]),
      ),
    );
    expect(borrowed.code).toBe('INVALID_ARGUMENT');
    expect(borrowed.message).toContain('不属于该事项');

    const later = addNode(svc, version, 'C 后继');
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: first,
      dependentId: later,
    });
    const crossWave = catchDomainError(() =>
      assertShiftDraftReferences(
        svc.state,
        draftOf(svc, version, [{ type: 'claim_work', item: later, reason: '开工' }]),
      ),
    );
    expect(crossWave.code).toBe('INVALID_ARGUMENT');
    expect(crossWave.message).toContain('不在选中波次');
  });

  it('refs 只能引用 facts[].ref：删除被引用事项后给出固定错误', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, 'A');
    const second = addNode(svc, version, 'B');
    const draft = draftOf(svc, version, [
      {
        type: 'claim_work',
        item: first,
        reason: '开工',
        refs: [`item:${second}`],
      },
    ]);
    expect(() => assertShiftDraftReferences(svc.state, draft)).not.toThrow();

    svc.dispatch({ type: 'delete_node', nodeId: second });
    const refreshed = parseShiftDraft({ ...draft, baseRevision: svc.revision });
    const error = catchDomainError(() =>
      assertShiftDraftReferences(svc.state, refreshed),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('未命中班次事实索引');
    expect(error.details['ref']).toBe(`item:${second}`);
  });

  it('Demo：2 个事项、1 条契约、1 条问询编译成 6 条命令并通过预演', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, 'A');
    const second = addNode(svc, version, 'B');
    const criterion = addCriterion(svc, first);

    const draft = draftOf(svc, version, [
      {
        type: 'claim_work',
        item: first,
        session: '班次-1',
        reason: '开工 A',
        refs: [`item:${first}`],
      },
      {
        type: 'open_round',
        item: first,
        intent: '实现 A',
        reason: '开工 A',
        refs: [`item:${first}`],
      },
      {
        type: 'claim_work',
        item: second,
        session: '班次-1',
        reason: '开工 B',
        refs: [`item:${second}`],
      },
      {
        type: 'open_round',
        item: second,
        intent: '实现 B',
        reason: '开工 B',
        refs: [`item:${second}`],
      },
      {
        type: 'record_work_contract',
        item: first,
        criteriaIds: [criterion],
        intent: '完成 A',
        stopConditions: ['测试通过'],
        reason: '记录契约',
        refs: [`criterion:${first}:${criterion}`],
      },
      {
        type: 'record_inquiry',
        scope: 'version',
        scopeId: version,
        question: 'A 与 B 是否可以并行？',
        options: [{ label: '并行' }, { label: '串行', tradeoff: '更慢但安全' }],
        blocking: true,
        refs: [`item:${first}`],
      },
    ]);

    const context = assertShiftDraftReferences(svc.state, draft);
    expect(context.wave).toBe(1);
    const commands = shiftDraftCommands(svc.state, draft);
    expect(commands.map((command) => command.type)).toEqual([
      'claim_work',
      'claim_work',
      'open_round',
      'open_round',
      'record_work_contract',
      'record_inquiry',
    ]);

    const simulation = simulatePlan(svc.state, commands, checkContext());
    expect(simulation.ok).toBe(true);
    expect(simulation.steps).toHaveLength(6);
    const eventTypes = new Set(
      simulation.state.events
        .slice(svc.state.events.length)
        .map((event) => event.type),
    );
    expect(eventTypes).toEqual(
      new Set([
        'work.claimed',
        'round.opened',
        'work.contract_recorded',
        'inquiry.recorded',
      ]),
    );
    // 预演不修改原 state。
    expect(svc.state.events).toHaveLength(
      simulation.state.events.length - 6,
    );
  });

  it('编译顺序固定：认领 → 开回合 → 契约 → 问询；组内保持草案顺序', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, 'A');
    const second = addNode(svc, version, 'B');
    const criterion = addCriterion(svc, first);
    const draft = draftOf(svc, version, [
      {
        type: 'record_inquiry',
        scope: 'project',
        question: '是否需要拆分？',
        options: [{ label: '是' }, { label: '否' }],
        blocking: false,
      },
      {
        type: 'record_work_contract',
        item: first,
        criteriaIds: [criterion],
        intent: '完成 A',
        stopConditions: ['测试通过'],
        reason: '契约',
      },
      { type: 'open_round', item: first, intent: '实现 A', reason: '开工' },
      { type: 'claim_work', item: second, reason: '开工 B' },
      { type: 'claim_work', item: first, reason: '开工 A' },
    ]);

    const commands = shiftDraftCommands(svc.state, draft);
    expect(commands.map((command) => command.type)).toEqual([
      'claim_work',
      'claim_work',
      'open_round',
      'record_work_contract',
      'record_inquiry',
    ]);
    expect(commands[0]).toMatchObject({ type: 'claim_work', nodeId: second });
    expect(commands[1]).toMatchObject({ type: 'claim_work', nodeId: first });
  });
});

function memoryBackend(svc: ProjectService): AgentToolBackend {
  return {
    getState: async () => svc.state,
    dispatch: async (command: Command, expectedRevision?: number) => {
      if (expectedRevision !== undefined && expectedRevision !== svc.revision) {
        throw new DomainError('VERSION_CONFLICT', '修订号冲突', {
          expected: expectedRevision,
          actual: svc.revision,
        });
      }
      const events = svc.dispatch(command);
      return { revision: svc.revision, events };
    },
    now: () => FIXED_START,
  };
}

describe('班次成案 shift start', () => {
  function fullDraft(svc: ProjectService, version: string) {
    const first = addNode(svc, version, 'A');
    const second = addNode(svc, version, 'B');
    const criterion = addCriterion(svc, first);
    const draft = draftOf(svc, version, [
      {
        type: 'claim_work',
        item: first,
        session: '班次-1',
        reason: '开工 A',
        refs: [`item:${first}`],
      },
      {
        type: 'open_round',
        item: first,
        intent: '实现 A',
        reason: '开工 A',
        refs: [`item:${first}`],
      },
      {
        type: 'claim_work',
        item: second,
        session: '班次-1',
        reason: '开工 B',
        refs: [`item:${second}`],
      },
      {
        type: 'open_round',
        item: second,
        intent: '实现 B',
        reason: '开工 B',
        refs: [`item:${second}`],
      },
      {
        type: 'record_work_contract',
        item: first,
        criteriaIds: [criterion],
        intent: '完成 A',
        stopConditions: ['测试通过'],
        reason: '记录契约',
        refs: [`criterion:${first}:${criterion}`],
      },
      {
        type: 'record_inquiry',
        scope: 'version',
        scopeId: version,
        question: 'A 与 B 是否可以并行？',
        options: [{ label: '并行' }, { label: '串行', tradeoff: '更慢但安全' }],
        blocking: true,
        refs: [`item:${first}`],
      },
    ]);
    return { draft, first, second, criterion };
  }

  it('Demo：落成一条 record_proposal；提案 id 与变更集 id 都是班次 id，命令与 shift check 完全一致', () => {
    const { svc, version } = setup();
    const { draft } = fullDraft(svc, version);
    const checked = shiftDraftCommands(svc.state, draft);
    const shift = build(svc, 'V0.3', { wave: 1 });
    const before = JSON.stringify(svc.state);

    const built = buildShiftStartProposal(svc.state, { draft }, checkContext());
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(shift.shiftId).not.toBeNull();
    expect(built.proposalId).toBe(shift.shiftId);
    expect(built.planId).toBe(shift.shiftId);
    expect(built.baselineRevision).toBe(svc.revision);
    expect(built.versionId).toBe(version);
    expect(built.wave).toBe(1);
    expect(built.operationCount).toBe(6);

    expect(built.command.type).toBe('record_proposal');
    expect(built.command.proposalId).toBe(shift.shiftId);
    expect(built.command.planId).toBe(shift.shiftId);
    expect(built.command.baselineRevision).toBe(svc.revision);
    expect(built.commands).toEqual(checked);
    expect(built.command.commands).toEqual(checked);
    expect(built.command.diff).toEqual(built.diff);
    expect(built.command.check.blocking).toBe(built.blocking);
    expect(built.command.check.warning).toBe(built.warning);
    expect(built.findings.every((finding) => finding.severity === 'warning')).toBe(true);

    // 成案不写 state：没有新事件，也没有新 revision。
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);
  });

  it('基线过期：stale_base blocking，不构造半成品提案', () => {
    const { svc, version } = setup();
    const item = addNode(svc, version, 'A');
    const draft = draftOf(
      svc,
      version,
      [{ type: 'claim_work', item, reason: '开工' }],
      svc.revision - 1,
    );
    const built = buildShiftStartProposal(svc.state, { draft }, checkContext());
    expect(built.ok).toBe(false);
    expect(built.blocking).toBeGreaterThan(0);
    expect(built.findings.map((finding) => finding.code)).toContain('stale_base');
    expect(built.proposalId).toBe(`shift:${version}:w1:r${svc.revision}`);
    expect(built.planId).toBe(built.proposalId);
    expect('command' in built).toBe(false);
  });

  it('refs 未命中：unknown_ref blocking，不构造提案', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, 'A');
    const second = addNode(svc, version, 'B');
    const draft = draftOf(svc, version, [
      { type: 'claim_work', item: first, reason: '开工', refs: [`item:${second}`] },
    ]);
    svc.dispatch({ type: 'delete_node', nodeId: second });
    const refreshed = parseShiftDraft({ ...draft, baseRevision: svc.revision });

    const built = buildShiftStartProposal(svc.state, { draft: refreshed }, checkContext());
    expect(built.ok).toBe(false);
    expect(built.findings.map((finding) => finding.code)).toContain('unknown_ref');
    expect('command' in built).toBe(false);
  });

  it('命令层预演 blocking：返回 findings，不构造提案，也不写库', () => {
    const { svc, version } = setup();
    const item = addNode(svc, version, 'A');
    const draft = draftOf(svc, version, [
      { type: 'claim_work', item, reason: 'TODO: 待补原因' },
    ]);
    const before = JSON.stringify(svc.state);
    const built = buildShiftStartProposal(svc.state, { draft }, checkContext());
    expect(built.ok).toBe(false);
    expect(built.findings.map((finding) => finding.code)).toContain('todo_placeholder');
    expect('command' in built).toBe(false);
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('Agent 工具：shift_context 只读；propose_shift dryRun 不写，写入只产生 plan.proposed', async () => {
    const { svc, version } = setup();
    const item = addNode(svc, version, 'A');
    const backend = memoryBackend(svc);
    const before = JSON.stringify(svc.state);

    const context = (await callAgentTool(backend, 'shift_context', {
      version: 'V0.3',
      wave: 1,
    })) as ShiftContext;
    expect(context.schemaVersion).toBe(SHIFT_CONTEXT_SCHEMA_VERSION);
    expect(context.wave).toBe(1);
    expect(context.boundary.readOnly).toBe(true);
    expect(JSON.stringify(svc.state)).toBe(before);

    const draft = draftOf(svc, version, [
      { type: 'open_round', item, intent: '实现 A', reason: '开工 A' },
    ]);
    const revision = svc.revision;
    const dry = (await callAgentTool(backend, 'propose_shift', {
      draft,
      dryRun: true,
    })) as ProposeShiftOutput;
    expect(dry.proposalOnly).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.revision).toBeNull();
    expect(dry.eventIds).toEqual([]);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);

    const written = (await callAgentTool(backend, 'propose_shift', {
      draft,
    })) as ProposeShiftOutput;
    expect(written.dryRun).toBe(false);
    expect(written.revision).toBe(svc.revision);
    expect(written.eventIds).toHaveLength(1);
    expect(written.proposalId).toBe(written.planId);
    const proposed = svc.state.events.filter((event) => event.type === 'plan.proposed');
    expect(proposed).toHaveLength(1);
    // 只成案：不批准、不应用，也不执行内嵌命令。
    expect(svc.state.events.filter((event) => event.type === 'plan.approved')).toHaveLength(0);
    expect(svc.state.events.filter((event) => event.type === 'round.opened')).toHaveLength(0);
    expect(svc.state.events.filter((event) => event.type === 'work.claimed')).toHaveLength(0);

    const names = listAgentTools().map((tool) => tool.name);
    expect(names).toContain('shift_context');
    expect(names).toContain('propose_shift');
  });
});

/** 把一份「认领 + 开回合」草案落成提案、批准并应用，返回可继续操作的新服务。 */
function applyShiftProposal(svc: ProjectService, version: string, items: string[]) {
  const draft = draftOf(
    svc,
    version,
    items.flatMap((item) => [
      {
        type: 'claim_work',
        item,
        session: '班次-1',
        ttlMinutes: 1440,
        reason: '开工',
      },
      { type: 'open_round', item, intent: `实现 ${item}`, reason: '开工' },
    ]),
  );
  const built = buildShiftStartProposal(svc.state, { draft }, checkContext());
  expect(built.ok).toBe(true);
  if (!built.ok) throw new Error('班次提案失败');
  svc.dispatch(built.command);
  svc.dispatch({
    type: 'resolve_proposal',
    proposalId: built.proposalId,
    decision: 'approve',
  });
  const proposal = assertProposalApplicable(svc.state, built.proposalId);
  const applied = simulatePlan(
    svc.state,
    proposal.commands,
    createSystemContext({
      ids: createSequentialIds(10_000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'applier', type: 'user' },
      plan: { id: proposal.planId, reason: proposal.reason },
    }),
  );
  expect(applied.ok).toBe(true);
  if (!applied.ok) throw new Error('班次应用失败');
  const service = ProjectService.fromExport(applied.state, {
    context: {
      ids: createSequentialIds(100_000),
      clock: createSteppingClock('2026-11-24T12:00:00.000Z'),
      actor: { id: 'tester', type: 'user' },
    },
  });
  return { proposal, svc: service };
}

describe('班次回执 shift-report/v1', () => {
  it('协议、边界与 closeout code 固定；没有班次 empty、只有提案 not_started，不伪造成员', () => {
    expect(SHIFT_REPORT_SCHEMA_VERSION).toBe('shift-report/v1');
    expect(SHIFT_REPORT_BOUNDARY_STATEMENT).toBe(
      '报告是投影，不是裁决；关闭回合不是完成事项。',
    );
    expect(SHIFT_REPORT_CLOSEOUT_CODES).toEqual([
      'close_round',
      'finish_round',
      'continue',
      'human_decision',
      'blocked',
    ]);
    expect(SHIFT_REPORT_LIMIT).toBeGreaterThan(0);

    const { svc, version } = setup();
    const item = addNode(svc, version, 'A');
    const empty = buildShiftReport(svc.state, { version: 'V0.3' });
    expect(empty.status).toBe('empty');
    expect(empty.shiftId).toBeNull();
    expect(empty.proposal).toBeNull();
    expect(empty.items.total).toBe(0);
    expect(empty.counts.items).toBe(0);
    expect(empty.boundary).toMatchObject({
      advisory: true,
      lock: false,
      gate: false,
      readOnly: true,
      writes: [],
    });

    const draft = draftOf(svc, version, [{ type: 'claim_work', item, reason: '开工' }]);
    const built = buildShiftStartProposal(svc.state, { draft }, checkContext());
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    svc.dispatch(built.command);

    const notStarted = buildShiftReport(svc.state, { version: 'V0.3', wave: 1 });
    expect(notStarted.status).toBe('not_started');
    expect(notStarted.shiftId).toBe(built.proposalId);
    expect(notStarted.proposal).toMatchObject({ status: 'proposed' });
    expect(notStarted.appliedRevision).toBeNull();
    expect(notStarted.items.total).toBe(0);
    expect(notStarted.counts.items).toBe(0);
    expect(notStarted.note).toContain('尚未应用');

    expect(
      catchDomainError(() => buildShiftReport(svc.state, { id: 'not-a-shift' })).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        buildShiftReport(svc.state, { id: `shift:${version}:w1:r999` }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
  });

  it('Demo：3 事项班次应用后 2 开 1 关、1 条未确认偏差、1 个可完成验收；closeout 只给三条可逆提示', async () => {
    const { svc, version } = setup();
    const a = addNode(svc, version, 'A');
    const b = addNode(svc, version, 'B');
    const c = addNode(svc, version, 'C');
    const criterionA = addCriterion(svc, a, 'A 必须通过');
    const criterionA2 = addCriterion(svc, a, 'A 仍有未满足条件');
    const criterionB = addCriterion(svc, b, 'B 必须通过');
    const criterionC = addCriterion(svc, c, 'C 仍未满足');
    const criterionC2 = addCriterion(svc, c, 'C 的契约条件');

    const applied = applyShiftProposal(svc, version, [a, b, c]);
    const after = applied.svc;

    // A：有契约、有证据，但契约后又有改动 → 唯一未确认偏差；另有条件未满足 → 不可完成。
    after.dispatch({
      type: 'submit_evidence',
      nodeId: a,
      uri: 'https://example.com/a',
      criterionIds: [criterionA],
    });
    after.dispatch({
      type: 'record_work_contract',
      itemId: a,
      criteriaIds: [criterionA],
      intent: '完成 A',
      stopConditions: ['条件满足'],
      reason: '记录契约',
    });
    after.dispatch({
      type: 'record_change',
      itemId: a,
      commit: 'abcdef1',
      summary: '契约后的改动',
      files: [{ path: 'packages/core/src/shift.ts' }],
    });

    // B：契约条件满足且有证据 → 可提交并收口。
    after.dispatch({
      type: 'submit_evidence',
      nodeId: b,
      uri: 'https://example.com/b',
      criterionIds: [criterionB],
    });
    after.dispatch({
      type: 'set_criterion_status',
      nodeId: b,
      criterionId: criterionB,
      status: 'met',
    });
    after.dispatch({
      type: 'record_work_contract',
      itemId: b,
      criteriaIds: [criterionB],
      intent: '完成 B',
      stopConditions: ['条件满足'],
      reason: '记录契约',
    });

    // C：收口班次回合后另开一轮；契约无偏差，但仍有未满足条件 → 不可完成验收。
    after.dispatch({ type: 'close_round', itemId: c, summary: 'C 阶段完成', reason: '收口' });
    after.dispatch({ type: 'open_round', itemId: c, intent: '继续 C', reason: '下一轮' });
    after.dispatch({
      type: 'submit_evidence',
      nodeId: c,
      uri: 'https://example.com/c',
      criterionIds: [criterionC2],
    });
    after.dispatch({
      type: 'set_criterion_status',
      nodeId: c,
      criterionId: criterionC2,
      status: 'met',
    });
    after.dispatch({
      type: 'record_work_contract',
      itemId: c,
      criteriaIds: [criterionC2],
      intent: '完成 C',
      stopConditions: ['条件满足'],
      reason: '记录契约',
    });

    const before = JSON.stringify(after.state);
    const revision = after.revision;
    const events = after.state.events.length;
    const report = buildShiftReport(after.state, { version: 'V0.3', wave: 1 });

    expect(report.schemaVersion).toBe(SHIFT_REPORT_SCHEMA_VERSION);
    expect(report.status).toBe('applied');
    expect(report.shiftId).toBe(applied.proposal.proposalId);
    expect(report.wave).toBe(1);
    expect(report.counts.items).toBe(3);
    expect(report.counts.roundsOpened).toBe(3);
    expect(report.counts.roundsClosed).toBe(1);
    expect(report.counts.roundsOpen).toBe(2);
    expect(report.counts.deviationsUnacknowledged).toBe(1);
    expect(report.counts.accepted).toBe(1);
    expect(report.counts.leases).toBe(3);
    expect(report.closeout.entries.map((entry) => entry.code)).toEqual([
      'close_round',
      'finish_round',
      'human_decision',
    ]);
    for (const entry of report.closeout.entries) {
      for (const command of entry.commands) {
        expect(command).not.toMatch(/complete|cancel|delete/);
      }
    }

    // 同一班次重复读取稳定；不写 state、不关回合、不完成事项。
    const again = buildShiftReport(after.state, { id: report.shiftId! });
    expect(again).toEqual(report);
    expect(after.revision).toBe(revision);
    expect(after.state.events).toHaveLength(events);
    expect(JSON.stringify(after.state)).toBe(before);

    // Agent 工具与 CLI 同源，只读。
    const viaTool = await callAgentTool(memoryBackend(after), 'shift_report', {
      version: 'V0.3',
      wave: 1,
    });
    expect(viaTool).toEqual(report);
    expect(listAgentTools().map((tool) => tool.name)).toContain('shift_report');

    // 计数全量、分节截断。
    const limited = buildShiftReport(after.state, { version: 'V0.3', wave: 1, limit: 1 });
    expect(limited.items.entries).toHaveLength(1);
    expect(limited.items.total).toBe(3);
    expect(limited.items.truncated).toBe(true);
    expect(limited.counts.items).toBe(3);
    expect(limited.counts.roundsOpen).toBe(2);
  });
});
