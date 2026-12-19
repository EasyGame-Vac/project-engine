import { describe, expect, it } from 'vitest';
import {
  BRIEF_SCHEMA_VERSION,
  WORK_DEVIATION_ACK_REASON_MAX_LENGTH,
  WORK_RECONCILE_SCHEMA_VERSION,
  WORK_RECONCILE_SEVERITY,
  WORK_SCHEMA_VERSION,
  type BriefChanges,
  type CriterionCheck,
  type ThreadRoundOutputs,
  type WorkBrief,
  type WorkEpisode,
  type WorkReconcile,
  type WorkReconcileDeviation,
  type WorkReview,
} from '@project-engine/core';
import { briefSections } from '../src/pages/Brief';
import { checkOutputSummary, rerunCheckCommand } from '../src/pages/shared';
import {
  EMPTY_WORK_DEVIATION_ACK_FORM,
  workAcceptBlockedReason,
  workDeviationAckCommand,
  workDeviationAckError,
  workDeviationAckForm,
  workDeviationCodeOptions,
  workDeviationEntityOptions,
  workDeviationKey,
  workDeviationOptions,
  workReconcileLines,
  workVerdictFormError,
  type WorkDeviationAckForm,
} from '../src/pages/work';
import { renderWorkMarkdown, threadOutputGroups, workSections } from '../src/pages/Work';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function check(overrides: Partial<CriterionCheck> = {}): CriterionCheck {
  return {
    criterionId: 'crit_1',
    outcome: 'fail',
    command: 'pnpm test',
    exitCode: 1,
    output: 'first line\nAssertionError: expected 1 to be 2',
    timedOut: false,
    durationMs: 1234,
    revision: 7,
    occurredAt: GENERATED_AT,
    ...overrides,
  };
}

const CHECKED_CRITERION = {
  id: 'crit_1',
  description: '必须能登录',
  required: true,
  status: 'unmet' as const,
  evidence: [],
};

function deviation(
  overrides: Partial<WorkReconcileDeviation> = {},
): WorkReconcileDeviation {
  const code = overrides.code ?? 'criterion_unmet';
  return {
    code,
    severity: WORK_RECONCILE_SEVERITY[code],
    entityId: 'crit_1',
    message: '契约验收条件未满足（unmet）：必须能登录（crit_1）',
    closeHint: '补齐验收条件事实（先补证据再标记满足）',
    acknowledged: false,
    ackReason: null,
    ackEventId: null,
    ackActorId: null,
    ackRevision: null,
    ackRecordedAt: null,
    ...overrides,
  };
}

function reconcile(overrides: Partial<WorkReconcile> = {}): WorkReconcile {
  const deviations = overrides.deviations ?? [];
  const counts = { blocking: 0, warning: 0, info: 0, total: deviations.length };
  for (const entry of deviations) counts[entry.severity] += 1;
  return {
    schemaVersion: WORK_RECONCILE_SCHEMA_VERSION,
    projectId: 'proj_1',
    itemId: 'item_1',
    revision: 7,
    contractStatus: 'recorded',
    contractId: 'contract_1',
    deviations,
    counts,
    ready: deviations.every(
      (entry) => entry.severity !== 'blocking' || entry.acknowledged,
    ),
    ...overrides,
    ...(overrides.counts === undefined ? { counts } : {}),
  };
}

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
        checks: [],
        checkFailed: [],
        checkStale: [],
        readyToComplete: false,
        blockingReasons: [],
      },
    },
    verdict: { id: 'continue', reason: '仍在推进：继续完成剩余工作' },
    openQuestions: [],
    reconcile: reconcile(),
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
      '回合对账',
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

  it('验收审查展示检查状态、命令、输出摘要、时间与重跑命令', () => {
    const markdown = renderWorkMarkdown(
      withReview({
        criteria: [CHECKED_CRITERION],
        checks: [check()],
        checkFailed: ['crit_1'],
      }),
    );
    expect(markdown).toContain(
      `  - 检查：未通过（退出码 1，耗时 1234ms，revision 7，${GENERATED_AT}）`,
    );
    expect(markdown).toContain('  - 输出：AssertionError: expected 1 to be 2');
    expect(markdown).toContain('  - 重跑：rdhub check 登录 --criterion crit_1 -- pnpm test');
  });

  it('失败与过期的检查结论明确区分', () => {
    const stale = renderWorkMarkdown(
      withReview({
        criteria: [CHECKED_CRITERION],
        checks: [check({ outcome: 'stale' })],
        checkStale: ['crit_1'],
      }),
    );
    expect(stale).toContain('  - 检查：已过期');
    expect(stale).not.toContain('  - 检查：未通过');

    const failed = renderWorkMarkdown(
      withReview({
        criteria: [CHECKED_CRITERION],
        checks: [check()],
        checkFailed: ['crit_1'],
      }),
    );
    expect(failed).toContain('  - 检查：未通过');
    expect(failed).not.toContain('  - 检查：已过期');
  });

  it('没有检查时验收审查保持原样', () => {
    const markdown = renderWorkMarkdown(
      withReview({
        criteria: [{ ...CHECKED_CRITERION, status: 'met' }],
        checks: [
          check({
            outcome: 'none',
            command: null,
            exitCode: null,
            output: null,
            durationMs: null,
            revision: null,
            occurredAt: null,
          }),
        ],
      }),
    );
    expect(markdown).toContain('✓ 必须能登录（必要） id=crit_1');
    expect(markdown).not.toContain('  - 检查：');
    expect(markdown).not.toContain('  - 输出：');
    expect(markdown).not.toContain('  - 重跑：');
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

describe('检查展示助手', () => {
  it('输出摘要只取最后一条非空行并截断', () => {
    expect(checkOutputSummary('first\n  second  \n\n')).toBe('second');
    expect(checkOutputSummary(null)).toBeNull();
    expect(checkOutputSummary('   ')).toBeNull();
    expect(checkOutputSummary('x'.repeat(300), 10)).toBe('xxxxxxxxx…');
  });

  it('重跑命令只生成文本，参数按需引用', () => {
    expect(rerunCheckCommand('登录', 'crit_1', 'pnpm test')).toBe(
      'rdhub check 登录 --criterion crit_1 -- pnpm test',
    );
    expect(rerunCheckCommand('登录 页面', "crit'1", 'pnpm test -- --run')).toBe(
      "rdhub check '登录 页面' --criterion 'crit'\\''1' -- pnpm test -- --run",
    );
  });
});

describe('开工包验收条件检查摘要', () => {
  const brief = workBrief({
    criteria: [
      {
        id: 'crit_1',
        description: '必须能登录',
        required: true,
        status: 'met',
        evidenceIds: [],
        evidence: [],
      },
    ],
  });

  const acceptance = (checks: CriterionCheck[]): string =>
    briefSections(brief, checks)
      .find((section) => section.id === 'acceptance')
      ?.lines.join('\n') ?? '';

  it('有检查时显示最新结论与时间', () => {
    expect(acceptance([check({ outcome: 'pass', exitCode: 0 })])).toContain(
      `检查：通过，退出码 0，${GENERATED_AT}`,
    );
    expect(acceptance([check({ outcome: 'stale' })])).toContain('检查：已过期');
  });

  it('没有检查时保持原有渲染', () => {
    expect(acceptance([])).not.toContain('检查：');
  });
});

describe('回合对账展示', () => {
  it('显示 code、严重度、来源实体、关闭提示与未确认状态', () => {
    const text = workReconcileLines(reconcile({ deviations: [deviation()] })).join('\n');
    expect(text).toContain('[blocking · 阻断] criterion_unmet');
    expect(text).toContain('entity=crit_1');
    expect(text).toContain('关闭：补齐验收条件事实');
    expect(text).toContain('未确认');
    expect(text).not.toContain('已确认：');
  });

  it('已确认时显示理由与确认信息', () => {
    const text = workReconcileLines(
      reconcile({
        deviations: [
          deviation({
            acknowledged: true,
            ackReason: '已补证据并复核',
            ackActorId: 'user_1',
            ackRevision: 7,
            ackRecordedAt: GENERATED_AT,
          }),
        ],
      }),
    ).join('\n');
    expect(text).toContain('已确认：已补证据并复核');
    expect(text).toContain(`操作者 user_1 · ${GENERATED_AT} · revision 7`);
    expect(text).not.toContain('- 未确认');
  });

  it('challenge_refuted 按 blocking 展示，ack 后仍显示确认理由', () => {
    const refuted = reconcile({
      deviations: [deviation({ code: 'challenge_refuted' })],
    });
    const text = workReconcileLines(refuted).join('\n');
    expect(text).toContain('[blocking · 阻断] challenge_refuted（反证未解决）');
    expect(text).toContain('entity=crit_1');
    expect(text).toContain('未确认');

    const acked = reconcile({
      deviations: [
        deviation({
          code: 'challenge_refuted',
          acknowledged: true,
          ackReason: '已复核反证，仍接受',
        }),
      ],
    });
    expect(workReconcileLines(acked).join('\n')).toContain('已确认：已复核反证，仍接受');
  });

  it('空状态与无契约各有明确文案', () => {
    expect(workReconcileLines(reconcile()).join('\n')).toContain(
      '（无偏差：契约承诺与当前事实一致。）',
    );
    const noContract = workReconcileLines(
      reconcile({
        contractStatus: 'none',
        contractId: null,
        deviations: [
          deviation({
            code: 'contract_missing',
            entityId: 'item_1',
            message: '尚未记录回合契约',
          }),
        ],
      }),
    ).join('\n');
    expect(noContract).toContain('（无契约：该事项尚未记录回合契约');
    expect(noContract).toContain('contract_missing');
  });
});

describe('偏差确认（ack）表单', () => {
  const current = reconcile({
    deviations: [
      deviation(),
      deviation({ code: 'no_evidence', entityId: 'crit_2' }),
      deviation({ code: 'criterion_unmet', entityId: 'crit_3' }),
    ],
  });
  const validForm: WorkDeviationAckForm = {
    code: 'criterion_unmet',
    entityId: 'crit_1',
    reason: '已人工核对',
  };

  it('选项只来自当前偏差，code / entity 按对账投影过滤', () => {
    const options = workDeviationOptions(current);
    expect(options.map((option) => option.key)).toEqual([
      'criterion_unmet@crit_1',
      'no_evidence@crit_2',
      'criterion_unmet@crit_3',
    ]);
    expect(workDeviationKey('criterion_unmet', 'crit_1')).toBe('criterion_unmet@crit_1');
    expect(options[0]?.label).toBe('criterion_unmet · blocking · crit_1（未确认）');
    expect(workDeviationCodeOptions(current)).toEqual(['criterion_unmet', 'no_evidence']);
    expect(workDeviationEntityOptions(current, 'criterion_unmet').map((o) => o.entityId)).toEqual([
      'crit_1',
      'crit_3',
    ]);
    expect(workDeviationEntityOptions(current, 'no_evidence').map((o) => o.entityId)).toEqual([
      'crit_2',
    ]);
    expect(workDeviationEntityOptions(current, '')).toEqual([]);
  });

  it('回填表单保留当前偏差的 code / entity 与已有理由', () => {
    const form = workDeviationAckForm(
      deviation({ entityId: 'crit_3', acknowledged: true, ackReason: '旧理由' }),
    );
    expect(form).toEqual({ code: 'criterion_unmet', entityId: 'crit_3', reason: '旧理由' });
    expect(workDeviationAckForm(deviation())).toEqual({
      code: 'criterion_unmet',
      entityId: 'crit_1',
      reason: '',
    });
  });

  it('原因必填且长度与 core 常量一致', () => {
    expect(workDeviationAckError({ ...validForm, reason: '   ' }, current)).toBe(
      '偏差确认原因必填',
    );
    expect(
      workDeviationAckError(
        { ...validForm, reason: 'x'.repeat(WORK_DEVIATION_ACK_REASON_MAX_LENGTH) },
        current,
      ),
    ).toBeNull();
    expect(
      workDeviationAckError(
        { ...validForm, reason: 'x'.repeat(WORK_DEVIATION_ACK_REASON_MAX_LENGTH + 1) },
        current,
      ),
    ).toContain(`1–${WORK_DEVIATION_ACK_REASON_MAX_LENGTH} 字`);
  });

  it('拒绝非当前偏差与无契约', () => {
    expect(workDeviationAckError(EMPTY_WORK_DEVIATION_ACK_FORM, current)).toBe(
      '请选择当前偏差的 code',
    );
    expect(
      workDeviationAckError(
        { ...validForm, code: 'unknown' as WorkDeviationAckForm['code'] },
        current,
      ),
    ).toContain('未知契约偏差 code');
    expect(workDeviationAckError({ ...validForm, entityId: 'crit_missing' }, current)).toBe(
      '当前契约下不存在该偏差：criterion_unmet@crit_missing',
    );
    expect(
      workDeviationAckError(validForm, reconcile({ contractStatus: 'none', contractId: null })),
    ).toContain('还没有回合契约');
  });

  it('challenge_refuted 可回填并只构造 acknowledge_work_deviation', () => {
    const currentChallenge = reconcile({
      deviations: [deviation({ code: 'challenge_refuted' })],
    });
    const deviationEntry = currentChallenge.deviations[0]!;
    const form = workDeviationAckForm(deviationEntry);
    expect(form).toEqual({ code: 'challenge_refuted', entityId: 'crit_1', reason: '' });
    expect(workDeviationAckError({ ...form, reason: '接受' }, currentChallenge)).toBeNull();
    expect(
      workDeviationAckCommand(
        'item_1',
        { ...form, entityId: ' crit_1 ', reason: '  已复核  ' },
        currentChallenge,
      ),
    ).toEqual({
      type: 'acknowledge_work_deviation',
      itemId: 'item_1',
      code: 'challenge_refuted',
      entityId: 'crit_1',
      reason: '已复核',
    });
  });

  it('提交只构造 acknowledge_work_deviation 并去空白', () => {
    const command = workDeviationAckCommand('item_1', {
      ...validForm,
      entityId: ' crit_1 ',
      reason: '  已人工核对  ',
    }, current);
    expect(command).toEqual({
      type: 'acknowledge_work_deviation',
      itemId: 'item_1',
      code: 'criterion_unmet',
      entityId: 'crit_1',
      reason: '已人工核对',
    });
    expect(() =>
      workDeviationAckCommand('item_1', { ...validForm, reason: '' }, current),
    ).toThrow('偏差确认原因必填');
  });
});

describe('accept 门禁与裁决表单', () => {
  const blocking = reconcile({
    deviations: [
      deviation(),
      deviation({ code: 'change_after_contract', entityId: 'chg_1' }),
    ],
  });

  it('未确认 blocking 偏差阻断 accept 并说明原因', () => {
    const reason = workAcceptBlockedReason(blocking);
    expect(reason).toContain('1 条未确认的 blocking 偏差');
    expect(reason).toContain('criterion_unmet@crit_1');
    expect(reason).not.toContain('change_after_contract');
  });

  it('challenge_refuted 未确认时阻断 accept，确认后放行', () => {
    const refuted = reconcile({
      deviations: [deviation({ code: 'challenge_refuted' })],
    });
    expect(workAcceptBlockedReason(refuted)).toContain('challenge_refuted@crit_1');
    expect(
      workVerdictFormError({ verdict: 'accept', reason: '完成', goal: '' }, refuted),
    ).toContain('WORK_CONTRACT_DEVIATION');
    expect(
      workAcceptBlockedReason(
        reconcile({
          deviations: [
            deviation({
              code: 'challenge_refuted',
              acknowledged: true,
              ackReason: '复核后接受',
            }),
          ],
        }),
      ),
    ).toBeNull();
  });

  it('已确认 blocking、warning / info 或空偏差不阻断 accept', () => {
    expect(
      workAcceptBlockedReason(
        reconcile({
          deviations: [deviation({ acknowledged: true, ackReason: '确认接受' })],
        }),
      ),
    ).toBeNull();
    expect(
      workAcceptBlockedReason(
        reconcile({
          deviations: [deviation({ code: 'change_after_contract', entityId: 'chg_1' })],
        }),
      ),
    ).toBeNull();
    expect(workAcceptBlockedReason(reconcile())).toBeNull();
  });

  it('accept 禁用时 rework / redirect 仍通过校验', () => {
    expect(
      workVerdictFormError({ verdict: 'accept', reason: '完成', goal: '' }, blocking),
    ).toContain('WORK_CONTRACT_DEVIATION');
    expect(
      workVerdictFormError({ verdict: 'rework', reason: '继续修复', goal: '' }, blocking),
    ).toBeNull();
    expect(
      workVerdictFormError({ verdict: 'redirect', reason: '调整方向', goal: '新目标' }, blocking),
    ).toBeNull();
    expect(
      workVerdictFormError({ verdict: 'redirect', reason: '调整方向', goal: '' }, blocking),
    ).toContain('改向必须给出新目标');
    expect(
      workVerdictFormError({ verdict: 'rework', reason: '   ', goal: '' }, blocking),
    ).toContain('裁决原因必填');
    expect(
      workVerdictFormError({ verdict: 'accept', reason: '完成', goal: '' }, reconcile()),
    ).toBeNull();
  });
});
