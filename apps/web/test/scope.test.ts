import { describe, expect, it } from 'vitest';
import {
  SCOPE_REASON_MAX_LENGTH,
  SCOPE_RESOLUTIONS,
  SCOPE_SCHEMA_VERSION,
  SCOPE_TARGET_KINDS,
  type Scope,
  type ScopeClauseView,
  type ScopeDecisionView,
  type ScopeGoalView,
  type ScopeResolution,
  type ScopeTargetKind,
} from '@project-engine/core';
import {
  SCOPE_RESOLUTION_LABEL,
  SCOPE_TARGET_KIND_LABEL,
  scopeDecisionCommand,
  scopeDecisionDisplay,
  scopeDecisionFormError,
  scopeExplainedDrift,
  scopePanelEmpty,
  scopeResolutionOptions,
  scopeTargetKindOptions,
  scopeTargetOptions,
  scopeTargetSnapshot,
  type ScopeDecisionForm,
} from '../src/pages/scope';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function decision(overrides: Partial<ScopeDecisionView> = {}): ScopeDecisionView {
  return {
    decisionId: 'dec_1',
    versionId: 'ver_1',
    targetKind: 'clause',
    targetId: 'c1',
    targetSnapshot: '第一条子句',
    resolution: 'keep',
    reason: '有意的范围调整',
    projectId: 'proj_1',
    eventId: 'evt_1',
    projectRevision: 3,
    recordedAt: '2026-12-01T00:00:00.000Z',
    actorId: 'user_1',
    actorType: 'user',
    valid: true,
    invalidReason: null,
    ...overrides,
  };
}

function clause(overrides: Partial<ScopeClauseView> = {}): ScopeClauseView {
  return {
    key: 'c1',
    text: '第一条子句',
    covered: false,
    explained: false,
    decision: null,
    invalidDecision: null,
    ...overrides,
  };
}

function goal(overrides: Partial<ScopeGoalView> = {}): ScopeGoalView {
  return {
    id: 'goal_1',
    name: '目标 A',
    kind: 'implementation',
    status: 'in_progress',
    mapped: false,
    explained: false,
    decision: null,
    invalidDecision: null,
    ...overrides,
  };
}

function makeScope(overrides: Partial<Scope> = {}): Scope {
  return {
    schemaVersion: SCOPE_SCHEMA_VERSION,
    generatedAt: GENERATED_AT,
    projectId: 'proj_1',
    revision: 5,
    version: {
      id: 'ver_1',
      name: 'V0.1',
      status: 'in_progress',
      delivery: '这一版交付范围',
      expectation: null,
    },
    alignment: {
      status: 'current',
      staleReasons: [],
      alignmentId: 'align_1',
      promise: '这一版交付范围',
      recordedAt: GENERATED_AT,
      actorId: 'user_1',
    },
    clauses: [],
    goals: [],
    drift: [],
    decisions: [],
    invalidDecisions: [],
    counts: {
      clauses: 0,
      covered: 0,
      uncovered: 0,
      explainedClauses: 0,
      unexplainedClauses: 0,
      goals: 0,
      mappedGoals: 0,
      unmappedGoals: 0,
      explainedGoals: 0,
      unexplainedGoals: 0,
      decisions: 0,
      invalidDecisions: 0,
      drift: 0,
      byResolution: { keep: 0, drop: 0, add: 0, defer: 0, replan: 0 },
    },
    ...overrides,
  };
}

function form(overrides: Partial<ScopeDecisionForm> = {}): ScopeDecisionForm {
  return {
    targetKind: 'clause',
    targetId: 'c1',
    resolution: 'keep',
    reason: '保留这条子句',
    ...overrides,
  };
}

describe('范围目标选项与快照', () => {
  const scope = makeScope({
    clauses: [
      clause({ key: 'c1', text: '已覆盖', covered: true, explained: true }),
      clause({ key: 'c2', text: '已解释', decision: decision({ targetId: 'c2' }) }),
      clause({
        key: 'c3',
        text: '失效决定',
        invalidDecision: decision({ targetId: 'c3', valid: false, invalidReason: 'snapshot_changed' }),
      }),
    ],
    goals: [
      goal({ id: 'g1', name: '已映射', mapped: true }),
      goal({ id: 'g2', name: '未映射' }),
    ],
  });

  it('子句 / 目标选项只来自投影，顺序与快照原样沿用', () => {
    const clauses = scopeTargetOptions(scope, 'clause');
    expect(clauses.map((option) => option.targetId)).toEqual(['c1', 'c2', 'c3']);
    expect(clauses.map((option) => option.snapshot)).toEqual(['已覆盖', '已解释', '失效决定']);
    expect(clauses.map((option) => option.state)).toEqual(['covered', 'explained', 'invalid']);

    const goals = scopeTargetOptions(scope, 'goal');
    expect(goals.map((option) => option.targetId)).toEqual(['g1', 'g2']);
    expect(goals.map((option) => option.snapshot)).toEqual(['已映射', '未映射']);
    expect(goals.map((option) => option.state)).toEqual(['mapped', 'open']);
  });

  it('目标快照必须存在：缺失直接抛错，不猜默认值', () => {
    expect(scopeTargetSnapshot(scope, 'clause', 'c2')).toBe('已解释');
    expect(scopeTargetSnapshot(scope, 'goal', 'g2')).toBe('未映射');
    expect(() => scopeTargetSnapshot(scope, 'clause', 'missing')).toThrow(/不存在子句/);
    expect(() => scopeTargetSnapshot(scope, 'goal', 'c2')).toThrow(/不存在目标/);
  });

  it('类型 / 结论选项由 core 常量生成，标签覆盖全部取值', () => {
    expect(scopeTargetKindOptions().map((option) => option.value)).toEqual([
      ...SCOPE_TARGET_KINDS,
    ]);
    expect(scopeResolutionOptions().map((option) => option.value)).toEqual([
      ...SCOPE_RESOLUTIONS,
    ]);
    for (const option of scopeTargetKindOptions()) {
      expect(option.label).toBe(SCOPE_TARGET_KIND_LABEL[option.value]);
    }
    for (const option of scopeResolutionOptions()) {
      expect(option.label).toBe(SCOPE_RESOLUTION_LABEL[option.value]);
      expect(option.label.length).toBeGreaterThan(0);
    }
  });
});

describe('范围决定表单校验', () => {
  const scope = makeScope({
    clauses: [clause({ key: 'c1', text: '第一条子句' })],
    goals: [goal({ id: 'g1', name: '目标 A' })],
  });

  it('合法表单通过', () => {
    expect(scopeDecisionFormError(scope, form())).toBeNull();
    expect(scopeDecisionFormError(scope, form({ targetKind: 'goal', targetId: 'g1' }))).toBeNull();
  });

  it('目标种类与结论必须来自 core 常量', () => {
    expect(
      scopeDecisionFormError(scope, form({ targetKind: 'system' as ScopeTargetKind })),
    ).toContain('未知目标种类');
    expect(
      scopeDecisionFormError(scope, form({ resolution: 'maybe' as ScopeResolution })),
    ).toContain('未知范围决定');
  });

  it('目标必须存在于当前投影，且种类匹配', () => {
    expect(scopeDecisionFormError(scope, form({ targetId: '   ' }))).toContain('不能为空');
    expect(scopeDecisionFormError(scope, form({ targetId: 'missing' }))).toContain('不存在子句');
    expect(scopeDecisionFormError(scope, form({ targetKind: 'goal', targetId: 'c1' }))).toContain(
      '不存在目标',
    );
  });

  it('理由去空白后必填，长度与 core 上限一致', () => {
    expect(scopeDecisionFormError(scope, form({ reason: '   ' }))).toContain('必填');
    expect(scopeDecisionFormError(scope, form({ reason: 'a' }))).toBeNull();
    expect(
      scopeDecisionFormError(scope, form({ reason: 'a'.repeat(SCOPE_REASON_MAX_LENGTH) })),
    ).toBeNull();
    expect(
      scopeDecisionFormError(scope, form({ reason: `  ${'a'.repeat(SCOPE_REASON_MAX_LENGTH)}  ` })),
    ).toBeNull();
    const tooLong = scopeDecisionFormError(
      scope,
      form({ reason: 'a'.repeat(SCOPE_REASON_MAX_LENGTH + 1) }),
    );
    expect(tooLong).toContain('不能超过');
    expect(tooLong).toContain(String(SCOPE_REASON_MAX_LENGTH));
  });

  it('每个 core 结论都能通过校验', () => {
    for (const resolution of SCOPE_RESOLUTIONS) {
      expect(scopeDecisionFormError(scope, form({ resolution }))).toBeNull();
    }
  });
});

describe('范围决定命令', () => {
  const scope = makeScope({
    clauses: [clause({ key: 'c1', text: '第一条子句' })],
    goals: [goal({ id: 'g1', name: '目标 A' })],
  });

  it('只构造 record_scope_change：版本与快照来自投影，理由去空白', () => {
    expect(
      scopeDecisionCommand(scope, form({ resolution: 'defer', reason: '  下版再做  ' })),
    ).toEqual({
      type: 'record_scope_change',
      versionId: 'ver_1',
      targetKind: 'clause',
      targetId: 'c1',
      targetSnapshot: '第一条子句',
      resolution: 'defer',
      reason: '下版再做',
    });
  });

  it('目标决定使用目标名称作为快照', () => {
    expect(
      scopeDecisionCommand(scope, form({ targetKind: 'goal', targetId: 'g1', resolution: 'add' })),
    ).toMatchObject({
      type: 'record_scope_change',
      targetKind: 'goal',
      targetId: 'g1',
      targetSnapshot: '目标 A',
    });
  });

  it('非法表单 fail fast，不返回半成品命令', () => {
    expect(() => scopeDecisionCommand(scope, form({ targetId: 'missing' }))).toThrow(/不存在子句/);
    expect(() => scopeDecisionCommand(scope, form({ reason: '  ' }))).toThrow(/必填/);
    expect(() =>
      scopeDecisionCommand(scope, form({ resolution: 'maybe' as ScopeResolution })),
    ).toThrow(/未知范围决定/);
  });
});

describe('已解释漂移', () => {
  it('只分组未覆盖 / 未映射且有有效决定的目标，顺序先子句后目标', () => {
    const explainedClause = decision({ targetKind: 'clause', targetId: 'c2' });
    const explainedGoal = decision({ targetKind: 'goal', targetId: 'g2' });
    const scope = makeScope({
      clauses: [
        clause({ key: 'c1', covered: true, explained: true }),
        clause({ key: 'c2', text: '已解释子句', explained: true, decision: explainedClause }),
        clause({ key: 'c3', text: '未解释子句' }),
      ],
      goals: [
        goal({ id: 'g1', mapped: true }),
        goal({ id: 'g2', name: '已解释目标', explained: true, decision: explainedGoal }),
        goal({ id: 'g3', name: '未解释目标' }),
      ],
    });

    const drift = scopeExplainedDrift(scope);
    expect(drift.map((entry) => `${entry.targetKind}:${entry.targetId}`)).toEqual([
      'clause:c2',
      'goal:g2',
    ]);
    expect(drift.map((entry) => entry.snapshot)).toEqual(['已解释子句', '已解释目标']);
    expect(drift.every((entry) => entry.decision.valid)).toBe(true);
  });
});

describe('范围面板空态', () => {
  it('无对账优先：即使已有目标决定也明确提示先对账', () => {
    const scope = makeScope({
      alignment: {
        status: 'missing',
        staleReasons: [],
        alignmentId: null,
        promise: null,
        recordedAt: null,
        actorId: null,
      },
      decisions: [decision()],
    });
    expect(scopePanelEmpty(scope)?.reason).toBe('no_alignment');
  });

  it('有对账但没有漂移也没有决定：空态', () => {
    expect(scopePanelEmpty(makeScope())?.reason).toBe('empty');
  });

  it('有决定且没有漂移：全部已解释', () => {
    const scope = makeScope({ decisions: [decision()] });
    const empty = scopePanelEmpty(scope);
    expect(empty?.reason).toBe('all_explained');
    expect(empty?.detail).toContain('1 条有效决定');
  });

  it('仍有未解释漂移或失效决定时不显示空态', () => {
    expect(
      scopePanelEmpty(
        makeScope({
          drift: [
            {
              kind: 'uncovered_clause',
              targetKind: 'clause',
              targetId: 'c1',
              snapshot: '第一条子句',
            },
          ],
        }),
      ),
    ).toBeNull();
    expect(
      scopePanelEmpty(makeScope({ invalidDecisions: [decision({ valid: false })] })),
    ).toBeNull();
  });
});

describe('范围决定展示', () => {
  it('有效决定带类型、结论、理由、操作者与时间', () => {
    expect(scopeDecisionDisplay(decision())).toEqual({
      targetKindLabel: '子句',
      targetId: 'c1',
      targetSnapshot: '第一条子句',
      resolutionLabel: '保留',
      reason: '有意的范围调整',
      actorId: 'user_1',
      recordedAt: '2026-12-01T00:00:00.000Z',
      invalid: false,
      invalidReasonLabel: null,
    });
  });

  it('失效决定显式标记原因', () => {
    const display = scopeDecisionDisplay(
      decision({ valid: false, invalidReason: 'snapshot_changed' }),
    );
    expect(display.invalid).toBe(true);
    expect(display.invalidReasonLabel).toBe('目标快照已变化');
  });

  it('旧事件缺失字段显示未知，不猜默认值', () => {
    const display = scopeDecisionDisplay(
      decision({ targetSnapshot: null, resolution: null, reason: null }),
    );
    expect(display.targetSnapshot).toBe('（未知快照）');
    expect(display.resolutionLabel).toBe('未知结论');
    expect(display.reason).toBe('（未记录理由）');
  });
});
