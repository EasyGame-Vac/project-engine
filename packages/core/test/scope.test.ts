import { describe, expect, it } from 'vitest';
import {
  SCOPE_CHANGE_SCHEMA_VERSION,
  SCOPE_RESOLUTIONS,
  SCOPE_SCHEMA_VERSION,
  SCOPE_TARGET_KINDS,
  buildScope,
  createSystemContext,
  simulatePlan,
  type Command,
  type DomainEvent,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type RecordScopeCommand = Extract<Command, { type: 'record_scope_change' }>;

function addVersion(svc: ProjectService, name: string, delivery = '交付一句话'): string {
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
): DomainEvent {
  return svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]?.description ?? '',
    clauses,
    supportGoals: [],
    reason: '核对版本交付与目标映射',
  })[0]!;
}

function recordScope(
  svc: ProjectService,
  versionId: string,
  overrides: Partial<RecordScopeCommand> = {},
): DomainEvent {
  return svc.dispatch({
    type: 'record_scope_change',
    versionId,
    targetKind: 'clause',
    targetId: 'clause-1',
    targetSnapshot: '第一条子句',
    resolution: 'keep',
    reason: '有意的范围调整',
    ...overrides,
  })[0]!;
}

describe('范围 scope/v1', () => {
  it('协议常量固定，投影只读且同 revision 连续输出完全一致', () => {
    expect(SCOPE_SCHEMA_VERSION).toBe('scope/v1');
    expect(SCOPE_CHANGE_SCHEMA_VERSION).toBe('scope-change/v1');
    expect(SCOPE_TARGET_KINDS).toEqual(['clause', 'goal']);
    expect(SCOPE_RESOLUTIONS).toEqual(['keep', 'drop', 'add', 'defer', 'replan']);

    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '范围可读回',
    });
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');
    recordAlignment(svc, version, [
      { key: 'c2', text: '未覆盖子句', goalIds: [] },
      { key: 'c1', text: '覆盖子句', goalIds: [goalA] },
    ]);

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const first = buildScope(svc.state, version, { generatedAt: GENERATED_AT });
    const second = buildScope(svc.state, version, { generatedAt: GENERATED_AT });

    expect(second).toEqual(first);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(first.schemaVersion).toBe('scope/v1');
    expect(first.generatedAt).toBe(GENERATED_AT);
    expect(first.version).toMatchObject({
      id: version,
      name: 'V0.1',
      delivery: '这一版交付范围',
      expectation: '范围可读回',
    });
    expect(first.alignment.status).toBe('stale');
    expect(first.alignment.staleReasons).toEqual(['goal_added']);
    // 固定排序：子句按 key，目标按 id。
    expect(first.clauses.map((clause) => clause.key)).toEqual(['c1', 'c2']);
    expect(first.goals.map((goal) => goal.id)).toEqual([goalA, goalB].sort());
    expect(first.clauses[0]).toMatchObject({ key: 'c1', covered: true, explained: true });
    expect(first.clauses[1]).toMatchObject({ key: 'c2', covered: false, explained: false });
    // 未解释漂移：先子句（按 key）后目标（按 id）。
    expect(first.drift).toEqual([
      {
        kind: 'uncovered_clause',
        targetKind: 'clause',
        targetId: 'c2',
        snapshot: '未覆盖子句',
      },
      {
        kind: 'unmapped_goal',
        targetKind: 'goal',
        targetId: goalB,
        snapshot: '目标 B',
      },
    ]);
    expect(first.counts).toMatchObject({
      clauses: 2,
      covered: 1,
      uncovered: 1,
      explainedClauses: 0,
      unexplainedClauses: 1,
      goals: 2,
      mappedGoals: 1,
      unmappedGoals: 1,
      decisions: 0,
      invalidDecisions: 0,
      drift: 2,
    });
  });

  it('record_scope_change 只追加一条 scope.changed：版本 / 目标 / 预期不变，revision +1', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    const goal = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, [{ key: 'clause-1', text: '第一条子句', goalIds: [goal] }]);

    const beforeVersion = JSON.parse(JSON.stringify(svc.state.versions[version])) as unknown;
    const beforeGoal = JSON.parse(JSON.stringify(svc.state.goals[goal])) as unknown;
    const beforeExpectation = JSON.parse(JSON.stringify(svc.state.expectations)) as unknown;
    const revision = svc.revision;

    const events = svc.dispatch({
      type: 'record_scope_change',
      versionId: version,
      targetKind: 'clause',
      targetId: 'clause-1',
      targetSnapshot: '第一条子句',
      resolution: 'keep',
      reason: '  有意的范围调整  ',
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('scope.changed');
    expect(events[0]!.nodeId).toBe(version);
    expect(events[0]!.payload).toMatchObject({
      decisionId: expect.any(String),
      versionId: version,
      targetKind: 'clause',
      targetId: 'clause-1',
      targetSnapshot: '第一条子句',
      resolution: 'keep',
      reason: '有意的范围调整',
    });
    expect(events[0]!.reason).toBe('有意的范围调整');
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.versions[version]).toEqual(beforeVersion);
    expect(svc.state.goals[goal]).toEqual(beforeGoal);
    expect(svc.state.expectations).toEqual(beforeExpectation);
  });

  it('record_scope_change 校验全部 fail fast 且不落库', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    const otherVersion = addVersion(svc, 'V0.2', '另一版交付');
    const goal = addGoal(svc, version, '目标 A');
    const otherGoal = addGoal(svc, otherVersion, '别的版本目标');
    recordAlignment(svc, version, [{ key: 'clause-1', text: '第一条子句', goalIds: [goal] }]);

    const cases: Array<{ label: string; code: string; run: () => unknown }> = [
      {
        label: '版本不存在',
        code: 'NODE_NOT_FOUND',
        run: () => recordScope(svc, 'missing-version'),
      },
      {
        label: '未知目标种类',
        code: 'INVALID_ARGUMENT',
        run: () =>
          recordScope(svc, version, { targetKind: 'item' as RecordScopeCommand['targetKind'] }),
      },
      {
        label: '未知子句 key',
        code: 'NODE_NOT_FOUND',
        run: () => recordScope(svc, version, { targetId: 'no-such-clause' }),
      },
      {
        label: '子句快照不匹配',
        code: 'INVALID_ARGUMENT',
        run: () => recordScope(svc, version, { targetSnapshot: '旧文本' }),
      },
      {
        label: '跨版本目标',
        code: 'INVALID_ARGUMENT',
        run: () =>
          recordScope(svc, version, {
            targetKind: 'goal',
            targetId: otherGoal,
            targetSnapshot: '别的版本目标',
          }),
      },
      {
        label: '目标不存在',
        code: 'NODE_NOT_FOUND',
        run: () =>
          recordScope(svc, version, {
            targetKind: 'goal',
            targetId: 'missing-goal',
            targetSnapshot: '不存在',
          }),
      },
      {
        label: '目标快照不匹配',
        code: 'INVALID_ARGUMENT',
        run: () =>
          recordScope(svc, version, {
            targetKind: 'goal',
            targetId: goal,
            targetSnapshot: '旧名称',
          }),
      },
      {
        label: '未知 resolution',
        code: 'INVALID_ARGUMENT',
        run: () =>
          recordScope(svc, version, {
            resolution: 'approve' as RecordScopeCommand['resolution'],
          }),
      },
      {
        label: '空理由',
        code: 'INVALID_ARGUMENT',
        run: () => recordScope(svc, version, { reason: '   ' }),
      },
      {
        label: '超长理由',
        code: 'INVALID_ARGUMENT',
        run: () => recordScope(svc, version, { reason: 'x'.repeat(2001) }),
      },
    ];

    for (const entry of cases) {
      const revision = svc.revision;
      const eventCount = svc.state.events.length;
      let error;
      try {
        error = catchDomainError(entry.run);
      } catch (thrown) {
        throw new Error(`${entry.label}: ${(thrown as Error).message}`);
      }
      expect(error.code, entry.label).toBe(entry.code);
      expect(svc.revision, entry.label).toBe(revision);
      expect(svc.state.events.length, entry.label).toBe(eventCount);
    }
  });

  it('同一目标同一 resolution 的重复决定被拒绝；不同 resolution 保留全部事件，投影只取最新一条', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    recordAlignment(svc, version, [{ key: 'clause-1', text: '第一条子句', goalIds: [] }]);

    recordScope(svc, version, { resolution: 'keep' });
    const revision = svc.revision;
    const error = catchDomainError(() => recordScope(svc, version, { resolution: 'keep' }));
    expect(error.code).toBe('DUPLICATE');
    expect(svc.revision).toBe(revision);

    recordScope(svc, version, { resolution: 'drop' });
    const decisions = svc.state.events.filter((event) => event.type === 'scope.changed');
    expect(decisions).toHaveLength(2);

    const scope = buildScope(svc.state, version, { generatedAt: GENERATED_AT });
    expect(scope.decisions).toHaveLength(1);
    expect(scope.decisions[0]).toMatchObject({
      targetKind: 'clause',
      targetId: 'clause-1',
      resolution: 'drop',
      valid: true,
      invalidReason: null,
    });
    expect(scope.counts.byResolution.drop).toBe(1);
    expect(scope.counts.byResolution.keep).toBe(0);
  });

  it('重新对账后快照不匹配的旧决定显式失效，不静默套用', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    const goal = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, [
      { key: 'clause-1', text: '旧子句文本', goalIds: [] },
      { key: 'clause-2', text: '稳定子句', goalIds: [goal] },
    ]);
    recordScope(svc, version, {
      targetId: 'clause-1',
      targetSnapshot: '旧子句文本',
      resolution: 'keep',
    });
    recordScope(svc, version, {
      targetKind: 'goal',
      targetId: goal,
      targetSnapshot: '目标 A',
      resolution: 'defer',
    });

    // 重新对账：子句文本变化、目标改名。
    recordAlignment(svc, version, [
      { key: 'clause-1', text: '新子句文本', goalIds: [] },
      { key: 'clause-2', text: '稳定子句', goalIds: [goal] },
    ]);
    svc.dispatch({ type: 'update_goal', goalId: goal, patch: { name: '目标 A 改名' } });

    const scope = buildScope(svc.state, version, { generatedAt: GENERATED_AT });
    expect(scope.decisions).toHaveLength(0);
    expect(scope.invalidDecisions).toHaveLength(2);
    const clause = scope.clauses.find((entry) => entry.key === 'clause-1')!;
    expect(clause.covered).toBe(false);
    expect(clause.explained).toBe(false);
    expect(clause.decision).toBeNull();
    expect(clause.invalidDecision).toMatchObject({
      targetId: 'clause-1',
      valid: false,
      invalidReason: 'snapshot_changed',
      resolution: 'keep',
    });
    const goalView = scope.goals.find((entry) => entry.id === goal)!;
    expect(goalView.mapped).toBe(true);
    expect(goalView.explained).toBe(true);
    expect(goalView.decision).toBeNull();
    expect(goalView.invalidDecision).toMatchObject({
      targetId: goal,
      valid: false,
      invalidReason: 'snapshot_changed',
      resolution: 'defer',
    });
    // 失效决定不掩盖漂移：未覆盖子句仍在未解释漂移里。
    expect(scope.drift.map((entry) => entry.targetId)).toContain('clause-1');
    expect(scope.counts.invalidDecisions).toBe(2);
  });

  it('目标消失后决定标记 target_missing', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    const goal = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, [{ key: 'clause-1', text: '第一条子句', goalIds: [goal] }]);
    recordScope(svc, version, {
      targetKind: 'goal',
      targetId: goal,
      targetSnapshot: '目标 A',
      resolution: 'keep',
    });
    svc.dispatch({
      type: 'delete_goal',
      goalId: goal,
      reason: '不再需要',
      removalKind: 'redirected',
    });

    const scope = buildScope(svc.state, version, { generatedAt: GENERATED_AT });
    expect(scope.invalidDecisions).toHaveLength(1);
    expect(scope.invalidDecisions[0]).toMatchObject({
      targetKind: 'goal',
      targetId: goal,
      invalidReason: 'target_missing',
    });
  });

  it('有效决定解释未覆盖子句 / 未映射目标，但不改变 covered / mapped 事实', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    const goal = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, [{ key: 'clause-1', text: '第一条子句', goalIds: [] }]);
    recordScope(svc, version, { resolution: 'keep' });
    recordScope(svc, version, {
      targetKind: 'goal',
      targetId: goal,
      targetSnapshot: '目标 A',
      resolution: 'add',
    });

    const scope = buildScope(svc.state, version, { generatedAt: GENERATED_AT });
    expect(scope.clauses[0]).toMatchObject({ covered: false, explained: true });
    expect(scope.goals[0]).toMatchObject({ mapped: false, explained: true });
    expect(scope.drift).toHaveLength(0);
    expect(scope.counts).toMatchObject({
      uncovered: 1,
      explainedClauses: 1,
      unexplainedClauses: 0,
      unmappedGoals: 1,
      explainedGoals: 1,
      unexplainedGoals: 0,
      decisions: 2,
    });
  });

  it('--dry-run 语义：simulatePlan 预演成功但原 state 不落库', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    recordAlignment(svc, version, [{ key: 'clause-1', text: '第一条子句', goalIds: [] }]);

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const simulation = simulatePlan(
      svc.state,
      [
        {
          type: 'record_scope_change',
          versionId: version,
          targetKind: 'clause',
          targetId: 'clause-1',
          targetSnapshot: '第一条子句',
          resolution: 'keep',
          reason: '预演一次',
        },
      ],
      createSystemContext({ actor: { id: 'scope-record', type: 'agent' } }),
    );

    expect(simulation.ok).toBe(true);
    expect(simulation.finalRevision).toBe(revision + 1);
    expect(simulation.state.events).toHaveLength(eventCount + 1);
    expect(simulation.state.events.at(-1)?.type).toBe('scope.changed');
    // 原状态完全不变：dry-run 不写回。
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('坏 payload 跳过：缺字段或未知 conclusion 不进入投影', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付范围');
    recordAlignment(svc, version, [{ key: 'clause-1', text: '第一条子句', goalIds: [] }]);

    const template = svc.state.events[0]!;
    const badEvents: DomainEvent[] = [
      {
        ...template,
        eventId: 'event-bad-1',
        type: 'scope.changed',
        nodeId: version,
        projectRevision: svc.revision + 1,
        payload: {
          decisionId: 'decision-bad-1',
          versionId: version,
          targetKind: 'clause',
          targetId: 'clause-1',
          targetSnapshot: '第一条子句',
          // 缺 resolution
          reason: '坏 payload',
        },
      },
      {
        ...template,
        eventId: 'event-bad-2',
        type: 'scope.changed',
        nodeId: version,
        projectRevision: svc.revision + 2,
        payload: {
          decisionId: 'decision-bad-2',
          versionId: version,
          targetKind: 'clause',
          targetId: 'clause-1',
          targetSnapshot: '第一条子句',
          resolution: 'bogus',
          reason: '未知 conclusion',
        },
      },
    ];
    const stateWithBadPayloads = {
      ...svc.state,
      events: [...svc.state.events, ...badEvents],
    };

    const scope = buildScope(stateWithBadPayloads, version, { generatedAt: GENERATED_AT });
    expect(scope.decisions).toHaveLength(0);
    expect(scope.invalidDecisions).toHaveLength(0);
    expect(scope.clauses[0]).toMatchObject({ explained: false, decision: null });
  });
});
