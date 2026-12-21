import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  createSequentialIds,
  createSteppingClock,
  type IntakeContext,
  type IntakeEntityKind,
  type IntakeEntityMatch,
  type PlanCheckFinding,
  type PlanDiff,
} from '@project-engine/core';
import { ApiError } from '../src/lib/api';
import {
  buildProposalDraft,
  describePlanFailure,
  formatDiffValue,
  groupIntentFindings,
  groupIntakeEntities,
  groupPlanDiff,
  parsePlanText,
  proposalRecordCommand,
  summarizeBatch,
  type ParsedPlan,
  type ProposalDraft,
} from '../src/pages/PlanReview';
import {
  PLAN_REVIEW_READ_ONLY_NOTE,
  planReviewCommandHint,
  planReviewCountsView,
  planReviewEmptyState,
  planReviewErrorText,
  planReviewShellArg,
  planReviewStageEmptyText,
  planReviewStageGroups,
  planReviewTruncationText,
  planReviewUnknownState,
  planReviewUnknownViews,
  planReviewView,
  readPlanReview,
} from '../src/pages/planReview';

const VALID_COMMAND = { type: 'change_status', nodeId: 'item_1', to: 'in_progress' } as const;

function planOf(text: string): ParsedPlan {
  const parsed = parsePlanText(text);
  if (!parsed.ok) throw new Error(`expected valid plan, got: ${parsed.error.message}`);
  return parsed.plan;
}

describe('parsePlanText', () => {
  it('接受 { commands, expectedRevision, dryRun } 并保留可选字段', () => {
    const plan = planOf(
      JSON.stringify({ commands: [VALID_COMMAND], expectedRevision: 7, dryRun: true }),
    );
    expect(plan.commands).toEqual([VALID_COMMAND]);
    expect(plan.expectedRevision).toBe(7);
    expect(plan.dryRun).toBe(true);
  });

  it('兼容裸命令数组（与 CLI apply 相同）', () => {
    expect(planOf(JSON.stringify([VALID_COMMAND])).commands).toEqual([VALID_COMMAND]);
  });

  it('空文本直接提示先粘贴或上传', () => {
    const parsed = parsePlanText('   ');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.kind).toBe('empty');
  });

  it('非法 JSON 保留解析器信息', () => {
    const parsed = parsePlanText('{ "commands": [');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.kind).toBe('json');
      expect(parsed.error.message).toContain('JSON 解析失败');
    }
  });

  it('缺少 commands 数组时拒绝', () => {
    const parsed = parsePlanText(JSON.stringify({ commands: 'nope' }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.kind).toBe('shape');
  });

  it('把命令校验错误定位到第几条（0 基下标 + 1）', () => {
    const parsed = parsePlanText(
      JSON.stringify({
        commands: [VALID_COMMAND, { type: 'change_status', nodeId: '', to: 'in_progress' }],
      }),
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.kind).toBe('command');
      expect(parsed.error.commandIndex).toBe(1);
      expect(parsed.error.commandType).toBe('change_status');
      expect(parsed.error.message).toContain('第 2 条命令');
      expect(parsed.error.message).toContain('nodeId');
    }
  });

  it('超过 50 条时由协议上限拒绝', () => {
    const commands = Array.from({ length: 51 }, () => VALID_COMMAND);
    const parsed = parsePlanText(JSON.stringify({ commands }));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.kind).toBe('shape');
      expect(parsed.error.message).toContain('commands');
    }
  });
});

describe('groupPlanDiff', () => {
  const diff: PlanDiff = {
    groups: [
      {
        collection: 'items',
        added: [],
        updated: [
          {
            collection: 'items',
            id: 'item_1',
            kind: 'updated',
            label: '登录',
            fields: [{ field: 'status', before: 'not_started', after: 'in_progress' }],
          },
        ],
        removed: [],
      },
      {
        collection: 'goals',
        added: [
          {
            collection: 'goals',
            id: 'goal_1',
            kind: 'added',
            label: '完成登录',
            fields: [{ field: 'name', before: undefined, after: '完成登录' }],
          },
        ],
        updated: [],
        removed: [],
      },
    ],
    summary: { added: 1, updated: 1, removed: 0 },
  };

  it('保留服务端固定顺序并补上中文标签与合计', () => {
    const groups = groupPlanDiff(diff);
    expect(groups.map((group) => group.collection)).toEqual(['items', 'goals']);
    expect(groups.map((group) => group.label)).toEqual(['事项', '目标']);
    expect(groups.map((group) => group.total)).toEqual([1, 1]);
  });

  it('没有 diff 时返回空数组，不伪造变更', () => {
    expect(groupPlanDiff(undefined)).toEqual([]);
  });
});

describe('groupIntakeEntities', () => {
  function entity(kind: IntakeEntityKind, id: string, name: string): IntakeEntityMatch {
    return {
      kind,
      id,
      name,
      status: 'in_progress',
      score: name.length,
      matchedBy: ['name'],
      matchedTerms: [name],
    };
  }

  function context(entities: IntakeEntityMatch[]): Pick<IntakeContext, 'entities'> {
    return { entities };
  }

  it('按固定类型顺序分组，并保留组内命中顺序', () => {
    const groups = groupIntakeEntities(
      context([
        entity('risk', 'risk_1', '登录风险'),
        entity('item', 'item_2', '登录功能'),
        entity('version', 'version_1', 'V1 登录'),
        entity('item', 'item_1', '登录'),
        entity('goal', 'goal_1', '登录目标'),
      ]),
    );

    expect(groups.map((group) => group.kind)).toEqual([
      'item',
      'version',
      'goal',
      'risk',
    ]);
    expect(groups.map((group) => group.label)).toEqual(['事项', '版本', '目标', '风险']);
    expect(groups[0]?.entries.map((entry) => entry.id)).toEqual(['item_2', 'item_1']);
  });

  it('空上下文返回空数组，不伪造分组', () => {
    expect(groupIntakeEntities(context([]))).toEqual([]);
  });
});

describe('groupIntentFindings', () => {
  function finding(
    code: PlanCheckFinding['code'],
    severity: PlanCheckFinding['severity'],
    entityId: string | null = null,
    commandIndex: number | null = null,
  ): PlanCheckFinding {
    return { code, severity, message: code, entityId, commandIndex };
  }

  it('只保留意图规则，按 blocking → warning 固定分组并保持组内顺序', () => {
    const groups = groupIntentFindings([
      finding('intent_no_acceptance', 'blocking', 'item-1', 0),
      finding('out_of_scope', 'blocking', 'item-9', 0),
      finding('intent_uncovered_goal', 'warning', 'goal-1'),
      finding('intent_scope_drift', 'warning', 'item-2', 1),
    ]);

    expect(groups.map((group) => group.severity)).toEqual(['blocking', 'warning']);
    expect(groups.map((group) => group.label)).toEqual(['需处理', '提醒']);
    expect(groups[0]?.entries.map((entry) => entry.code)).toEqual(['intent_no_acceptance']);
    expect(groups[1]?.entries.map((entry) => entry.code)).toEqual([
      'intent_uncovered_goal',
      'intent_scope_drift',
    ]);
  });

  it('没有意图 finding 时返回空数组（无意图不显示）', () => {
    expect(groupIntentFindings([])).toEqual([]);
    expect(groupIntentFindings([finding('out_of_scope', 'warning')])).toEqual([]);
  });
});

describe('错误与结果展示', () => {
  it('409 冲突明确提示刷新，并带期望/实际 revision', () => {
    const failure = describePlanFailure(
      new ApiError('VERSION_CONFLICT', '修订号冲突', 409, { expected: 5, actual: 6 }),
    );
    expect(failure.conflict).toBe(true);
    expect(failure.title).toBe('项目已被其它端修改');
    expect(failure.message).toContain('期望 revision 5');
    expect(failure.message).toContain('实际 6');
    expect(failure.message).toContain('不会自动重试');
  });

  it('批量失败用 details 指出第几条命令与类型', () => {
    const failure = describePlanFailure(
      new ApiError('INVALID_TRANSITION', '批量命令第 2 条执行失败', 400, {
        commandIndex: 1,
        commandType: 'update_node',
      }),
    );
    expect(failure.conflict).toBe(false);
    expect(failure.commandIndex).toBe(1);
    expect(failure.title).toBe('第 2 条命令（update_node）执行失败');
  });

  it('普通异常也能得到可读信息', () => {
    const failure = describePlanFailure(new Error('网络中断'));
    expect(failure.title).toBe('计划执行失败');
    expect(failure.message).toBe('网络中断');
  });

  it('预演与应用的结果摘要区分是否落库', () => {
    const base = {
      ok: true,
      startRevision: 3,
      revision: 5,
      revisionDelta: 2,
      commands: [],
    };
    expect(summarizeBatch({ ...base, dryRun: true })).toContain('预演');
    expect(summarizeBatch({ ...base, dryRun: false })).toContain('已应用');
    expect(summarizeBatch({ ...base, dryRun: false })).toContain('revision 3 → 5（+2）');
  });

  it('diff 值稳定格式化，undefined 显示为（无）', () => {
    expect(formatDiffValue(undefined)).toBe('（无）');
    expect(formatDiffValue('进行中')).toBe('"进行中"');
    expect(formatDiffValue({ b: 1, a: 2 })).toBe('{"b":1,"a":2}');
  });
});

describe('提案意图', () => {
  function draft(overrides: Partial<ProposalDraft> = {}): ProposalDraft {
    return {
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: 1,
      reason: '推进登录',
      commands: [VALID_COMMAND],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 1, updated: 0, removed: 0 },
      ...overrides,
    };
  }

  it('提交命令包含 intent，且去掉首尾空白', () => {
    expect(proposalRecordCommand(draft({ intent: '  补齐登录权限  ' }))).toEqual({
      type: 'record_proposal',
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: 1,
      reason: '推进登录',
      intent: '补齐登录权限',
      commands: [VALID_COMMAND],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 1, updated: 0, removed: 0 },
    });
  });

  it('没有意图或只有空白时不带 intent 字段', () => {
    expect(proposalRecordCommand(draft())).not.toHaveProperty('intent');
    expect(proposalRecordCommand(draft({ intent: '   ' }))).not.toHaveProperty('intent');
  });

  it('长意图不截断提交，完整值进入命令', () => {
    const long = '补齐登录、权限与审计日志。'.repeat(80);
    expect(proposalRecordCommand(draft({ intent: long }))).toMatchObject({ intent: long });
  });

  it('buildProposalDraft 把去空白的意图写进草稿', () => {
    const svc = ProjectService.create(
      { name: '测试项目', status: 'in_progress' },
      {
        context: {
          ids: createSequentialIds(),
          clock: createSteppingClock('2026-11-24T09:00:00.000Z'),
          actor: { id: 'tester', type: 'user' },
        },
      },
    );
    const result = buildProposalDraft({
      state: svc.state,
      commands: [{ type: 'create_node', parentId: svc.rootId, input: { name: '登录' } }],
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: svc.revision,
      reason: '补齐登录',
      actorId: 'tester',
      intentText: '  补齐登录权限  ',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.intent).toBe('补齐登录权限');
    expect(proposalRecordCommand(result.draft)).toMatchObject({ intent: '补齐登录权限' });
  });
});

describe('计划体检：plan-review/v1 只读展示', () => {
  const REVIEW_START = '2026-12-01T09:00:00.000Z';
  const REVIEW_GENERATED_AT = '2026-12-01T00:00:00.000Z';

  function catchError(run: () => unknown): unknown {
    try {
      run();
      return null;
    } catch (error) {
      return error;
    }
  }

  function makeReviewService(): ProjectService {
    return ProjectService.create(
      { name: 'T5 计划体检', status: 'in_progress' },
      {
        context: {
          ids: createSequentialIds(),
          clock: createSteppingClock(REVIEW_START),
          actor: { id: 'tester', type: 'user' },
        },
      },
    );
  }

  function addReviewVersion(svc: ProjectService): string {
    const events = svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name: 'V1.0', type: 'version' },
    });
    const event = events.find((entry) => entry.nodeId !== null);
    if (!event?.nodeId) throw new Error('缺少创建事件');
    return event.nodeId;
  }

  /** 演示：2 块未映射来源 + 1 条无目标的对齐子句。 */
  function demoReviewState(): { svc: ProjectService; versionId: string } {
    const svc = makeReviewService();
    const versionId = addReviewVersion(svc);
    svc.dispatch({ type: 'update_node', nodeId: versionId, patch: { goal: '交付登录闭环' } });
    svc.dispatch({ type: 'record_source', title: '登录 PRD', text: '甲'.repeat(2500) });
    svc.dispatch({
      type: 'record_alignment',
      versionId,
      promise: '交付登录闭环',
      clauses: [{ key: 'c1', text: '登录必须可用', goalIds: [] }],
      reason: '记录映射',
    });
    return { svc, versionId };
  }

  it('Demo：阶段分组、每条信号的 why / next 与可复制的 replan context 命令，且只读', () => {
    const { svc, versionId } = demoReviewState();
    const before = JSON.stringify(svc.state);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const review = readPlanReview(svc.state, versionId, { generatedAt: REVIEW_GENERATED_AT });
    expect(review.schemaVersion).toBe('plan-review/v1');
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    const view = planReviewView(review);
    expect(view.stages.map((stage) => stage.stage)).toEqual([
      'source',
      'promise',
      'outcome',
      'experience',
      'delivery',
    ]);
    expect(view.stages.map((stage) => stage.label)).toEqual([
      '来源',
      '承诺',
      '回执',
      '体验',
      '交付',
    ]);
    expect(view.stages.map((stage) => stage.projection)).toEqual([
      'source-coverage/v1',
      'promise-proof/v1',
      'outcome-ledger/v1',
      'experience-cover/v1',
      'delivery/v1',
    ]);
    expect(view.empty).toBe(false);
    expect(view.emptyState).toBeNull();
    expect(view.truncated).toBe(false);
    expect(view.truncationText).toBeNull();

    // 分组不重排：每组动作顺序与 core 完全一致。
    const groups = planReviewStageGroups(review);
    for (let index = 0; index < review.stages.length; index += 1) {
      expect(groups[index]!.actions.map((action) => action.code)).toEqual(
        review.stages[index]!.actions.map((action) => action.code),
      );
    }

    const actions = view.stages.flatMap((stage) => stage.actions);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action.why.length).toBeGreaterThan(0);
      expect(action.next.length).toBeGreaterThan(0);
      expect(action.codeLabel).toContain(action.code);
      expect(['阻塞', '提醒', '信息']).toContain(action.severityLabel);
      // command / todo 恰好一个非空：命令可复制，或显式 TODO。
      expect(action.command === null || action.todo === null).toBe(true);
      expect(action.command !== null || action.todo !== null).toBe(true);
    }
    expect(actions.some((action) => action.code === 'unmapped_chunk')).toBe(true);
    expect(actions.some((action) => action.code === 'clause_unmapped')).toBe(true);

    expect(view.counts.total).toBe(review.counts.total);
    expect(view.counts.summaryText).toContain('信号');
    expect(view.commandHint.command).toBe(`rdhub replan context ${versionId}`);
    expect(view.commandHint.detail).toContain('页面不执行');
    expect(PLAN_REVIEW_READ_ONLY_NOTE).toContain('只读');
    expect(view.boundary).toContain('不是门禁');
  });

  it('截断：每阶段上限与全量计数并排显示，不重算', () => {
    const { svc, versionId } = demoReviewState();
    const full = readPlanReview(svc.state, versionId, { generatedAt: REVIEW_GENERATED_AT });
    const limited = readPlanReview(svc.state, versionId, {
      generatedAt: REVIEW_GENERATED_AT,
      limit: 1,
    });
    const view = planReviewView(limited);

    expect(view.counts.total).toBe(full.counts.total);
    expect(view.counts.summaryText).toContain('已截断');
    expect(view.truncationText).toContain('阶段动作被截断');
    expect(planReviewTruncationText(full)).toBeNull();

    for (const stage of view.stages) {
      const source = full.stages.find((entry) => entry.stage === stage.stage)!;
      expect(stage.total).toBe(source.total);
      expect(stage.kept).toBe(Math.min(1, source.total));
      expect(stage.actions.length).toBeLessThanOrEqual(1);
      if (source.total > 1) {
        expect(stage.truncated).toBe(true);
        expect(stage.truncationText).toContain('上限 1');
      }
    }
  });

  it('空态、未知与错误文案固定：不按 0 或通过兜底', () => {
    expect(planReviewEmptyState({ empty: true })).toMatchObject({ kind: 'empty' });
    expect(planReviewEmptyState({ empty: false })).toBeNull();
    expect(planReviewStageEmptyText({ total: 0 })).toBe('（本阶段无信号）');
    expect(planReviewStageEmptyText({ total: 2 })).toBeNull();
    expect(planReviewUnknownState({ unknowns: [] }).kind).toBe('none');

    const svc = makeReviewService();
    const versionId = addReviewVersion(svc);
    const review = readPlanReview(svc.state, versionId, { generatedAt: REVIEW_GENERATED_AT });
    expect(planReviewUnknownState(review).kind).toBe('present');
    const unknowns = planReviewUnknownViews(review.unknowns);
    expect(unknowns.length).toBeGreaterThan(0);
    expect(unknowns.every((entry) => entry.stageLabel.length > 0)).toBe(true);

    const caught = catchError(() =>
      readPlanReview(svc.state, 'missing-version', { generatedAt: REVIEW_GENERATED_AT }),
    );
    expect(caught).not.toBeNull();
    expect(planReviewErrorText(caught)).toContain('NODE_NOT_FOUND');
  });

  it('命令引用安全转义；计数视图只读 core 字段', () => {
    expect(planReviewShellArg('version_1')).toBe('version_1');
    expect(planReviewShellArg('V 1.0')).toBe("'V 1.0'");
    expect(planReviewShellArg("a'b")).toBe("'a'\\''b'");
    expect(() => planReviewShellArg('')).toThrowError();
    expect(() => planReviewCommandHint('   ')).toThrowError();
    expect(planReviewCommandHint('version_1').command).toBe('rdhub replan context version_1');

    const counts = planReviewCountsView({
      counts: { blocking: 1, warning: 2, info: 0, total: 3 },
      keptCounts: { blocking: 1, warning: 1, info: 0, total: 2 },
      truncated: true,
    });
    expect(counts.summaryText).toContain('实际展示 2 条');
    expect(counts.total).toBe(3);
    expect(counts.keptTotal).toBe(2);
  });
});
