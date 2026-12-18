import { describe, expect, it } from 'vitest';
import {
  CONVERGE_DRAFT_SCHEMA_VERSION,
  CONVERGE_SCHEMA_VERSION,
  CONVERGE_STAGES,
  type Command,
  type ConvergeAction,
  type ConvergeDraft,
  type ConvergePlan,
  type ConvergeStage,
  type ConvergeStageView,
} from '@project-engine/core';
import {
  CONVERGE_SEVERITY_LABEL,
  CONVERGE_STAGE_LABEL,
  CONVERGE_STAGE_SOURCE,
  convergeActionView,
  convergeCommandHints,
  convergeDraftView,
  convergeEmptyState,
  convergePlanView,
  convergeProgressText,
  convergeStageGroups,
  convergeStageTruncationText,
  convergeTruncationText,
  convergeUnknownState,
  convergeUnknownViews,
} from '../src/pages/converge';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function action(overrides: Partial<ConvergeAction> = {}): ConvergeAction {
  return {
    stage: 'delivery',
    code: 'version_unfinished_items',
    refId: 'ver_1',
    severity: 'blocking',
    why: '版本还有未完成事项',
    next: 'rdhub converge ver_1',
    command: 'rdhub converge ver_1',
    todo: null,
    refs: [],
    refsTruncated: false,
    ...overrides,
  };
}

function stageView(
  stage: ConvergeStage,
  overrides: Partial<ConvergeStageView> = {},
): ConvergeStageView {
  return {
    stage,
    actions: [],
    limit: 100,
    total: 0,
    kept: 0,
    truncated: false,
    sourceTruncated: false,
    ...overrides,
  };
}

function makePlan(overrides: Partial<ConvergePlan> = {}): ConvergePlan {
  return {
    schemaVersion: CONVERGE_SCHEMA_VERSION,
    generatedAt: GENERATED_AT,
    projectId: 'proj_1',
    revision: 7,
    version: {
      id: 'ver_1',
      name: 'V0.1',
      status: 'in_progress',
      expectation: '可用的登录闭环',
      progress: 0.5,
    },
    empty: true,
    stages: CONVERGE_STAGES.map((stage) => stageView(stage)),
    counts: { blocking: 0, warning: 0, total: 0 },
    unknowns: [],
    truncated: false,
    ...overrides,
  };
}

describe('收敛路径标签', () => {
  it('阶段与严重度标签覆盖 core 的全部取值', () => {
    expect(Object.keys(CONVERGE_STAGE_LABEL).sort()).toEqual([...CONVERGE_STAGES].sort());
    for (const stage of CONVERGE_STAGES) {
      expect(CONVERGE_STAGE_LABEL[stage].length).toBeGreaterThan(0);
      expect(CONVERGE_STAGE_SOURCE[stage]).toContain('/v1');
    }
    expect(CONVERGE_SEVERITY_LABEL).toEqual({ blocking: '阻塞', warning: '提醒' });
  });

  it('进度未知显式说明，不按 0 展示', () => {
    expect(convergeProgressText(null)).toBe('未知（不按 0 计）');
    expect(convergeProgressText(0.456)).toBe('46%');
    expect(convergeProgressText(0)).toBe('0%');
  });
});

describe('按阶段分组', () => {
  it('顺序与动作原样沿用 core 投影，空阶段也保留', () => {
    const plan = makePlan({
      stages: [
        stageView('delivery', {
          actions: [
            action({ code: 'z_code', refId: 'r2' }),
            action({ code: 'a_code', refId: 'r1' }),
          ],
          total: 2,
          kept: 2,
        }),
        stageView('promise'),
        stageView('finding'),
        stageView('inquiry'),
      ],
    });
    const groups = convergeStageGroups(plan);
    expect(groups.map((group) => group.stage)).toEqual([...CONVERGE_STAGES]);
    // 页面不按 code / severity 重排：core 给什么顺序就展示什么顺序。
    expect(groups[0]?.actions.map((entry) => entry.code)).toEqual(['z_code', 'a_code']);
    expect(groups[1]).toMatchObject({ stage: 'promise', actions: [], total: 0, kept: 0 });
  });

  it('动作字段原样搬运，command 与 TODO 都显式保留', () => {
    const withCommand = convergeActionView(
      action({
        stage: 'promise',
        code: 'goal_without_active_item',
        refId: 'c1',
        severity: 'warning',
        refs: ['goal_1', 'goal_2'],
      }),
      0,
    );
    expect(withCommand.sourceText).toBe('承诺 · goal_without_active_item');
    expect(withCommand.severityLabel).toBe('提醒');
    expect(withCommand.tone).toBe('warn');
    expect(withCommand.command).toBe('rdhub converge ver_1');
    expect(withCommand.todo).toBeNull();
    expect(withCommand.refsText).toBe('goal_1、goal_2');

    const todoOnly = convergeActionView(
      action({
        command: null,
        todo: '人工确认交付范围',
        next: '人工确认交付范围',
        refs: [],
      }),
      1,
    );
    expect(todoOnly.command).toBeNull();
    expect(todoOnly.todo).toBe('人工确认交付范围');
    expect(todoOnly.refsText).toBe('（无引用）');
    expect(todoOnly.key).not.toBe(withCommand.key);
  });
});

describe('未知与空态', () => {
  it('未知项保留阶段、code、message、count 与引用', () => {
    const views = convergeUnknownViews([
      {
        stage: 'inquiry',
        code: 'scope_stale',
        message: '问询范围实体已删除或不存在：保留原 scopeId，不伪造名称',
        count: 2,
        refs: [],
      },
    ]);
    expect(views).toEqual([
      {
        key: 'inquiry:scope_stale:0',
        stage: 'inquiry',
        stageLabel: '问询',
        code: 'scope_stale',
        message: '问询范围实体已删除或不存在：保留原 scopeId，不伪造名称',
        count: 2,
        refs: [],
        refsText: '（无引用）',
      },
    ]);
  });

  it('未知态有明确文案：没有未知时也说清楚', () => {
    expect(convergeUnknownState(makePlan())).toMatchObject({ kind: 'none' });
    const present = convergeUnknownState(
      makePlan({
        unknowns: [
          { stage: 'delivery', code: 'progress_unknown', message: '进度未知', count: 1, refs: ['ver_1'] },
        ],
      }),
    );
    expect(present.kind).toBe('present');
    expect(present.detail).toContain('不当作通过');
  });

  it('空态只由 core 的 empty 触发，并说明空不等于通过', () => {
    const empty = convergeEmptyState(makePlan({ empty: true }));
    expect(empty?.title).toBe('没有需要收敛的动作');
    expect(empty?.detail).toContain('不代表验收通过');
    expect(convergeEmptyState(makePlan({ empty: false }))).toBeNull();
  });

  it('整页视图保留版本、计数与未知态', () => {
    const view = convergePlanView(
      makePlan({
        version: {
          id: 'ver_1',
          name: 'V0.1',
          status: 'in_progress',
          expectation: null,
          progress: null,
        },
        counts: { blocking: 2, warning: 1, total: 3 },
        unknowns: [
          { stage: 'delivery', code: 'progress_unknown', message: '进度未知', count: 1, refs: ['ver_1'] },
        ],
      }),
    );
    expect(view.version.expectationText).toBe('（尚未定义预期）');
    expect(view.version.progressText).toBe('未知（不按 0 计）');
    expect(view.counts.summaryText).toBe('阻塞 2 · 提醒 1 · 共 3');
    expect(view.unknowns).toHaveLength(1);
    expect(view.emptyState?.kind).toBe('empty');
  });
});

describe('截断', () => {
  it('阶段截断文案区分动作上限与来源截断', () => {
    const view = stageView('promise', {
      limit: 1,
      total: 3,
      kept: 1,
      truncated: true,
      sourceTruncated: true,
    });
    const text = convergeStageTruncationText(view);
    expect(text).toContain('1/3');
    expect(text).toContain('上限 1');
    expect(text).toContain('来源投影自身已截断');
    expect(convergeStageTruncationText(stageView('promise'))).toBeNull();
  });

  it('整份计划的截断说明覆盖阶段、来源与引用，未截断返回 null', () => {
    const plan = makePlan({
      stages: CONVERGE_STAGES.map((stage) =>
        stage === 'promise'
          ? stageView('promise', {
              actions: [action({ stage: 'promise', refsTruncated: true })],
              limit: 1,
              total: 3,
              kept: 1,
              truncated: true,
              sourceTruncated: true,
            })
          : stageView(stage),
      ),
      truncated: true,
    });
    const text = convergeTruncationText(plan);
    expect(text).toContain('阶段动作被截断：承诺');
    expect(text).toContain('来源已截断：承诺');
    expect(text).toContain('引用列表已截断');
    expect(convergeTruncationText(makePlan())).toBeNull();
  });
});

describe('草案摘要与可复制命令', () => {
  const command: Command = {
    type: 'resolve_finding',
    findingId: 'f1',
    resolution: 'fixed',
    reason: '已修复',
  };

  it('草案阶段计数直接沿用 core 的 convergeDraftStageCounts', () => {
    const draft: ConvergeDraft = {
      schemaVersion: CONVERGE_DRAFT_SCHEMA_VERSION,
      generatedAt: GENERATED_AT,
      projectId: 'proj_1',
      baseRevision: 7,
      version: 'ver_1',
      entries: [
        {
          stage: 'delivery',
          code: 'x',
          refId: 'r1',
          severity: 'blocking',
          command: null,
          todo: '人工确认',
          refs: [],
        },
        {
          stage: 'delivery',
          code: 'y',
          refId: 'r2',
          severity: 'warning',
          command,
          todo: null,
          refs: ['r1'],
        },
        {
          stage: 'inquiry',
          code: 'z',
          refId: 'r3',
          severity: 'warning',
          command: null,
          todo: '回答问询',
          refs: [],
        },
      ],
    };
    const view = convergeDraftView(draft);
    expect(view).toMatchObject({
      schemaVersion: CONVERGE_DRAFT_SCHEMA_VERSION,
      baseRevision: 7,
      version: 'ver_1',
      entryCount: 3,
      commandCount: 1,
      todoCount: 2,
    });
    expect(view.stages.map((stage) => [stage.stage, stage.total, stage.withCommand, stage.todo]))
      .toEqual([
        ['delivery', 2, 1, 1],
        ['promise', 0, 0, 0],
        ['finding', 0, 0, 0],
        ['inquiry', 1, 0, 1],
      ]);
  });

  it('只生成 draft / propose 两条可复制命令，不包含应用或裁决', () => {
    const hints = convergeCommandHints('ver_1');
    expect(hints.map((hint) => hint.key)).toEqual(['draft', 'propose']);
    expect(hints[0]?.command).toBe(
      'rdhub converge draft ver_1 --out converge-draft.json',
    );
    expect(hints[1]?.command).toBe(
      'rdhub converge propose --from converge-draft.json --dry-run',
    );
    for (const hint of hints) {
      expect(hint.command).not.toMatch(/\b(apply|approve|record)\b/);
      expect(hint.detail.length).toBeGreaterThan(0);
    }
  });

  it('版本引用含空格时按 shell 规则引用', () => {
    expect(convergeCommandHints('V 1.0')[0]?.command).toBe(
      "rdhub converge draft 'V 1.0' --out converge-draft.json",
    );
    expect(convergeCommandHints('ver_1', 'my draft.json')[1]?.command).toBe(
      "rdhub converge propose --from 'my draft.json' --dry-run",
    );
  });

  it('空版本引用 fail fast，不生成半截命令', () => {
    expect(() => convergeCommandHints('   ')).toThrow(/版本引用不能为空/);
  });
});
