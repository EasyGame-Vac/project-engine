import { describe, expect, it } from 'vitest';
import {
  BRIEF_SCHEMA_VERSION,
  WORK_SCHEMA_VERSION,
  type BriefChanges,
  type ThreadRoundOutputs,
  type WorkBrief,
  type WorkEpisode,
  type WorkReview,
} from '@project-engine/core';
import { renderWorkMarkdown, threadOutputGroups, workSections } from '../src/pages/Work';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function workBrief(overrides: Partial<WorkBrief> = {}): WorkBrief {
  return {
    schemaVersion: BRIEF_SCHEMA_VERSION,
    generatedAt: GENERATED_AT,
    projectId: 'proj_1',
    revision: 7,
    target: {
      id: 'item_1',
      name: '登录',
      type: 'task',
      status: 'in_progress',
      goal: '',
      owner: null,
      parentId: null,
      isLeaf: true,
      progress: {
        value: null,
        accepted: false,
        strategyVersion: 'manual/v1',
        unknownChildren: [],
        source: 'status',
      },
    },
    criteria: [],
    evidence: [],
    acceptance: {
      accepted: false,
      unmetRequiredCriteria: [],
      incompleteChildren: [],
      reasons: [],
    },
    dependencies: {
      prerequisites: [],
      dependents: [],
      rootCauses: [],
      blocked: false,
    },
    ready: false,
    next: { primary: null, allowed: [], forbidden: [] },
    gaps: [],
    context: {
      versionId: null,
      goals: [],
      expectation: null,
      recentRecords: [],
      confirmedQa: [],
      thread: { previousRound: null, pendingHandoffs: [], pending: { count: 0, ids: [] } },
    },
    ...overrides,
  };
}

function episode(overrides: Partial<WorkEpisode> = {}): WorkEpisode {
  const contract = workBrief();
  return {
    schemaVersion: WORK_SCHEMA_VERSION,
    generatedAt: GENERATED_AT,
    projectId: 'proj_1',
    revision: 7,
    target: { id: 'item_1', name: '登录', type: 'task', status: 'in_progress' },
    contract,
    plans: [],
    changes: null,
    records: [],
    evidence: [],
    outcome: {
      status: 'in_progress',
      acceptance: contract.acceptance,
      progress: null,
      ready: false,
      versionId: null,
      review: {
        criteria: [],
        stale: [],
        missingEvidence: [],
        readyToComplete: false,
        blockingReasons: [],
      },
    },
    verdict: { id: 'continue', reason: '仍在推进：继续完成剩余工作' },
    openQuestions: [],
    ...overrides,
  };
}

function withReview(review: Partial<WorkReview>, overrides: Partial<WorkEpisode> = {}): WorkEpisode {
  const base = episode(overrides);
  return {
    ...base,
    outcome: { ...base.outcome, review: { ...base.outcome.review, ...review } },
  };
}

const CHANGES: BriefChanges = {
  sinceRevision: 3,
  currentRevision: 7,
  events: 2,
  startRevision: 4,
  endRevision: 5,
  types: ['item.updated'],
  plans: [
    {
      planId: 'plan_1',
      reason: '修复登录',
      events: 2,
      startRevision: 4,
      endRevision: 5,
      types: ['item.updated'],
    },
  ],
};

/** 只取 Markdown 的二级标题，用来锁定分节顺序。 */
function sectionTitles(markdown: string): string[] {
  return markdown
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3));
}

describe('工作回合 Markdown 渲染', () => {
  it('按固定分节顺序输出', () => {
    const markdown = renderWorkMarkdown(episode());
    expect(sectionTitles(markdown)).toEqual([
      '契约',
      '变更集',
      '变更',
      '证据与记录',
      '验收审查',
      '结果与裁决',
      '待回答问题',
    ]);
    expect(markdown.startsWith('# 工作回合：登录\n')).toBe(true);
    expect(markdown).toContain('- revision：7');
    expect(workSections(episode()).map((section) => section.title)).toEqual(sectionTitles(markdown));
  });

  it('null 一律显示为未知，不按 0 或空串兜底', () => {
    const markdown = renderWorkMarkdown(episode());
    expect(markdown).toContain('- 进度：未知');
    expect(markdown).toContain('- 所属版本：未知');
    expect(markdown).toContain('- 负责人：未知');
    expect(markdown).toContain('- 父容器：未知');
    expect(markdown).toContain('- 下一步：未知');
  });

  it('空集合给出明确占位，而不是留空', () => {
    const markdown = renderWorkMarkdown(
      episode({ changes: { ...CHANGES, plans: [], events: 0, types: [] } }),
    );
    expect(markdown).toContain('（无变更集）');
    expect(markdown).toContain('- 变更集：0 个（无变更）');
    expect(markdown).toContain('### 推进记录（区间内 0 条）\n（无）');
    expect(markdown).toContain('### 证据（区间内 0 条）\n（无）');
    expect(markdown).toContain('（无验收条件）');
    expect(markdown).toContain('（无待决问题）');
    expect(markdown).toContain('（无缺口）');

    expect(renderWorkMarkdown(episode())).toContain('（未提供 --since）');
  });

  it('stale 条件带明确标记，且不改变条件本身', () => {
    const markdown = renderWorkMarkdown(
      withReview({
        stale: ['crit_1'],
        criteria: [
          {
            id: 'crit_1',
            description: '必须能登录',
            required: true,
            status: 'met',
            evidence: [
              {
                id: 'ev_1',
                uri: 'https://example.test/login',
                description: '登录截图',
                criterionIds: ['crit_1'],
                createdAt: GENERATED_AT,
              },
            ],
          },
        ],
      }),
    );
    expect(markdown).toContain('证据过期');
    expect(markdown).toContain('[早于时效锚点]');
    expect(markdown).toContain('✓ 必须能登录（必要 / 证据过期） id=crit_1');
  });

  it('--since 区间与变更集来自 episode，不在页面重算', () => {
    const markdown = renderWorkMarkdown(episode({ changes: CHANGES, plans: CHANGES.plans }));
    expect(markdown).toContain('- 变更起点：revision 3');
    expect(markdown).toContain('- 起点（不含）：revision 3');
    expect(markdown).toContain('- revision 范围：4–5');
    expect(markdown).toContain('- plan_1（修复登录）：事件 2，revision 4–5');
  });

  it('同一 episode 重复渲染结果完全稳定', () => {
    const value = episode({ changes: CHANGES, plans: CHANGES.plans });
    expect(renderWorkMarkdown(value)).toBe(renderWorkMarkdown(value));
  });
});

describe('线程回合产出', () => {
  const OUTPUTS: ThreadRoundOutputs = {
    recordIds: ['rec_2', 'rec_1'],
    evidenceIds: ['ev_1'],
    goalChanges: [
      { goalId: 'goal_1', field: 'goal', before: '旧目标', after: '新目标' },
      { goalId: 'goal_2', field: 'progress', before: 0.5, after: 1 },
    ],
    newRiskIds: [],
  };

  it('按固定分组投影，空集合保留分组', () => {
    const groups = threadOutputGroups(OUTPUTS);
    expect(groups.map((group) => group.label)).toEqual(['记录', '证据', '目标变更', '新建风险']);
    expect(groups.map((group) => group.id)).toEqual(['records', 'evidence', 'goals', 'risks']);
    expect(groups[0]?.values).toEqual(['rec_2', 'rec_1']);
    expect(groups[3]?.values).toEqual([]);
  });

  it('目标变更保留前后值，null 显示为「无」而不是空串', () => {
    const [goals] = threadOutputGroups(OUTPUTS).filter((group) => group.id === 'goals');
    expect(goals?.values).toEqual(['goal_1 goal：旧目标 → 新目标', 'goal_2 progress：0.5 → 1']);
    expect(threadOutputGroups({ ...OUTPUTS, goalChanges: [{ goalId: 'g', field: 'goal', before: null, after: 'x' }] })[2]?.values).toEqual([
      'g goal：（无） → x',
    ]);
  });
});
