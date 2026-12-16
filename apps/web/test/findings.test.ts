import { describe, expect, it } from 'vitest';
import {
  FINDING_REASON_MAX_LENGTH,
  type ChangeRecord,
  type FindingRecord,
  type FindingResolutionRecord,
} from '@project-engine/core';
import {
  emptyFindingResolutionForm,
  findingListView,
  findingResolutionFormError,
  findingResolutionLabel,
  findingSummaryText,
  resolveFindingCommand,
  type FindingFormContext,
  type FindingResolutionForm,
} from '../src/pages/findings';

const RECORDED_AT = '2026-12-01T00:00:00.000Z';

function resolution(
  overrides: Partial<FindingResolutionRecord> = {},
): FindingResolutionRecord {
  return {
    resolutionId: 'fr_1',
    findingId: 'review_1:crit_1',
    itemId: 'item_1',
    criterionId: 'crit_1',
    reviewEventId: 'evt_review',
    resolution: 'fixed',
    reason: '已补充报告',
    evidenceId: null,
    changeId: null,
    reviewAt: null,
    eventId: 'evt_resolution',
    projectRevision: 9,
    recordedAt: RECORDED_AT,
    actorId: 'user_1',
    actorType: 'user',
    ...overrides,
  };
}

function finding(overrides: Partial<FindingRecord> = {}): FindingRecord {
  return {
    findingId: 'review_1:crit_1',
    projectId: 'proj_1',
    itemId: 'item_1',
    criterionId: 'crit_1',
    findingStatus: 'fail',
    kind: 'evidence',
    note: '缺少报告',
    evidenceId: 'ev_1',
    changeId: 'change_old',
    reviewId: 'review_1',
    reviewEventId: 'evt_review',
    recordedRevision: 5,
    recordedAt: RECORDED_AT,
    actorId: 'user_1',
    actorType: 'user',
    status: 'open',
    latestResolution: null,
    resolutions: [],
    ...overrides,
  };
}

function change(overrides: Partial<ChangeRecord> = {}): ChangeRecord {
  return {
    changeId: 'change_old',
    itemId: 'item_1',
    itemName: '登录',
    commit: 'a'.repeat(40),
    summary: '旧改动',
    files: [],
    stats: { files: 1, additions: 1, deletions: 0 },
    filesTruncated: false,
    recordedAt: RECORDED_AT,
    recordedRevision: 4,
    actor: { id: 'user_1', type: 'user' },
    ...overrides,
  };
}

const CONTEXT: FindingFormContext = {
  criteria: [{ id: 'crit_1', description: '必须能登录', evidenceIds: ['ev_1'] }],
  evidence: [{ id: 'ev_1', uri: 'docs/report.md' }],
  changes: [
    change({ changeId: 'change_old', commit: 'a'.repeat(40), recordedRevision: 4 }),
    change({
      changeId: 'change_new',
      commit: 'b'.repeat(40),
      summary: '发现后的修复',
      recordedRevision: 7,
    }),
    change({
      changeId: 'change_other',
      itemId: 'item_2',
      commit: 'c'.repeat(40),
      recordedRevision: 8,
    }),
  ],
  itemId: 'item_1',
  criterionId: 'crit_1',
};

function form(overrides: Partial<FindingResolutionForm> = {}): FindingResolutionForm {
  return {
    resolution: 'fixed',
    reason: '已补充测试报告',
    reviewAt: '',
    evidenceId: '',
    changeId: '',
    ...overrides,
  };
}

describe('审查发现投影', () => {
  it('默认只看未处置，解析来源、条件与目标，并只列出发现后的改动', () => {
    const open = finding();
    const resolved = finding({
      findingId: 'review_1:crit_2',
      criterionId: 'crit_2',
      status: 'resolved',
      latestResolution: resolution({ findingId: 'review_1:crit_2', criterionId: 'crit_2' }),
      resolutions: [resolution({ findingId: 'review_1:crit_2', criterionId: 'crit_2' })],
    });

    const view = findingListView([open, resolved], CONTEXT);
    expect(view.includeResolved).toBe(false);
    expect(view.total).toBe(2);
    expect(view.openCount).toBe(1);
    expect(view.resolvedCount).toBe(1);
    expect(view.entries.map((entry) => entry.findingId)).toEqual(['review_1:crit_1']);
    expect(view.entries[0]).toMatchObject({
      sourceReviewLabel: 'review_1',
      reviewRevision: 5,
      criterionDescription: '必须能登录',
      statusLabel: '不满足（fail）',
      kindLabel: '证据问题（evidence）',
      stateLabel: '未处置',
      targetLabels: [
        '证据 docs/report.md（ev_1）',
        `改动 ${'a'.repeat(12)}（change_old）`,
      ],
    });
    // 只有严格晚于发现 revision 的本人事项改动进入「发现后的改动」。
    expect(view.entries[0]!.changesSinceFinding.map((entry) => entry.changeId)).toEqual([
      'change_new',
    ]);
  });

  it('切换全部时包含已处置，并保留悬空目标的未知文案', () => {
    const dangling = finding({
      findingId: 'review_1:crit_2',
      criterionId: 'crit_gone',
      evidenceId: 'ev_gone',
      changeId: 'change_gone',
      status: 'resolved',
      latestResolution: resolution(),
      resolutions: [resolution()],
    });

    const view = findingListView([dangling], CONTEXT, { includeResolved: true });
    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]).toMatchObject({
      criterionDescription: null,
      targetLabels: ['未知证据（ev_gone）', '未知改动（change_gone）'],
      stateLabel: '已处置',
      latestResolution: expect.objectContaining({ resolution: 'fixed' }),
    });
    expect(findingSummaryText(view.entries[0]!)).toContain('未知条件（crit_gone）');
    expect(findingResolutionLabel('deferred')).toBe('延后复核（deferred）');
    expect(findingResolutionLabel('nope')).toBe('未知处置（nope）');
  });
});

describe('审查发现处置表单', () => {
  it('默认表单未选择处置结论，必须先选择', () => {
    const empty = emptyFindingResolutionForm();
    expect(empty).toEqual({
      resolution: '',
      reason: '',
      reviewAt: '',
      evidenceId: '',
      changeId: '',
    });
    expect(findingResolutionFormError(empty, CONTEXT)).toBe(
      'INVALID_ARGUMENT：必须选择处置结论（fixed / accepted / deferred / invalid）',
    );
  });

  it('原因必填且不超过上限', () => {
    expect(findingResolutionFormError(form({ reason: '   ' }), CONTEXT)).toBe(
      'INVALID_ARGUMENT：处置原因必填',
    );
    expect(
      findingResolutionFormError(form({ reason: 'a'.repeat(FINDING_REASON_MAX_LENGTH + 1) }), CONTEXT),
    ).toContain(`不能超过 ${FINDING_REASON_MAX_LENGTH} 字`);
    expect(findingResolutionFormError(form({ reason: '  已补充  ' }), CONTEXT)).toBeNull();
  });

  it('只有 deferred 可以带真实复核日期', () => {
    expect(
      findingResolutionFormError(form({ resolution: 'fixed', reviewAt: '2026-12-31' }), CONTEXT),
    ).toBe('INVALID_ARGUMENT：只有 deferred 处置可以设置复核日期：fixed');
    expect(
      findingResolutionFormError(
        form({ resolution: 'deferred', reviewAt: '2026-02-30' }),
        CONTEXT,
      ),
    ).toBe('INVALID_ARGUMENT：复核日期必须是 YYYY-MM-DD 的真实日期：2026-02-30');
    expect(
      findingResolutionFormError(
        form({ resolution: 'deferred', reviewAt: '2026-12-31' }),
        CONTEXT,
      ),
    ).toBeNull();
  });

  it('可选证据必须属于该条件，可选改动必须属于该事项', () => {
    expect(
      findingResolutionFormError(form({ evidenceId: 'ev_other' }), {
        ...CONTEXT,
        evidence: [...(CONTEXT.evidence ?? []), { id: 'ev_other', uri: 'docs/other.md' }],
      }),
    ).toBe('INVALID_ARGUMENT：证据不属于该条件：ev_other（条件 crit_1）');
    expect(findingResolutionFormError(form({ evidenceId: 'ev_missing' }), CONTEXT)).toBe(
      'NODE_NOT_FOUND：证据不存在：ev_missing',
    );
    expect(findingResolutionFormError(form({ changeId: 'change_missing' }), CONTEXT)).toBe(
      'NODE_NOT_FOUND：改动不存在：change_missing',
    );
    expect(findingResolutionFormError(form({ changeId: 'change_other' }), CONTEXT)).toBe(
      'INVALID_ARGUMENT：改动不属于该事项：change_other（属于 item_2）',
    );
    expect(findingResolutionFormError(form({ changeId: 'change_new' }), CONTEXT)).toBeNull();
  });

  it('命令去空白，空目标不带字段，reviewAt 只在 deferred 提交', () => {
    expect(
      resolveFindingCommand(' review_1:crit_1 ', {
        resolution: 'fixed',
        reason: ' 已修复 ',
        reviewAt: '2026-12-31',
        evidenceId: ' ev_1 ',
        changeId: '  ',
      }),
    ).toEqual({
      type: 'resolve_finding',
      findingId: 'review_1:crit_1',
      resolution: 'fixed',
      reason: '已修复',
      evidenceId: 'ev_1',
    });
    expect(
      resolveFindingCommand('review_1:crit_1', form({ resolution: 'deferred', reviewAt: ' 2026-12-31 ' })),
    ).toMatchObject({ resolution: 'deferred', reviewAt: '2026-12-31' });
    expect(() =>
      resolveFindingCommand('review_1:crit_1', form({ resolution: '' })),
    ).toThrow('INVALID_ARGUMENT');
  });
});
