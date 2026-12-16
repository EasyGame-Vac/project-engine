import { describe, expect, it } from 'vitest';
import {
  REVIEW_FALSIFICATION_HINT_CODES,
  REVIEW_FINDING_KINDS,
  REVIEW_FINDING_STATUSES,
  REVIEW_INDEPENDENCE_VALUES,
  REVIEW_REASON_MAX_LENGTH,
  REVIEW_SCHEMA_VERSION,
  REVIEW_VERDICTS,
  type ReviewPacket,
  type ReviewPacketCriterion,
  type ReviewRecord,
  type ThreadReviewEntry,
} from '@project-engine/core';
import { commandBatchRequestSchema } from '@project-engine/schema';
import {
  REVIEW_FALSIFICATION_HINT_LABEL,
  REVIEW_FINDING_KIND_LABEL,
  REVIEW_FINDING_STATUS_LABEL,
  REVIEW_INDEPENDENCE_LABEL,
  REVIEW_NOTE_MAX_LENGTH,
  REVIEW_VERDICT_LABEL,
  createReviewSubmitLock,
  reconcileReviewDrafts,
  reviewErrorText,
  reviewExpiryView,
  reviewFalsificationHintLabel,
  reviewFindingDrafts,
  reviewFindingKindLabel,
  reviewFormError,
  reviewHistoryView,
  reviewIndependenceLabel,
  reviewPacketSections,
  reviewRecordCommand,
  reviewVerdictLabel,
  type ReviewForm,
} from '../src/pages/review';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function criterion(overrides: Partial<ReviewPacketCriterion> = {}): ReviewPacketCriterion {
  return {
    id: 'crit_1',
    description: '必须能登录',
    required: true,
    status: 'unmet',
    evidenceIds: [],
    check: 'fail',
    ...overrides,
  };
}

function record(overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    reviewId: 'review_1',
    itemId: 'item_1',
    verdict: 'approve',
    reason: '验收通过',
    reviewedRevision: 7,
    findings: [],
    criteria: [],
    independence: 'unknown',
    basisEventId: null,
    basisActorId: null,
    projectId: 'proj_1',
    eventId: 'evt_1',
    projectRevision: 8,
    recordedAt: GENERATED_AT,
    actorId: 'user_1',
    actorType: 'user',
    ...overrides,
  };
}

function threadEntry(overrides: Partial<ThreadReviewEntry> = {}): ThreadReviewEntry {
  return {
    reviewId: 'review_1',
    eventId: 'evt_1',
    verdict: 'approve',
    reason: '验收通过',
    reviewedRevision: 7,
    projectRevision: 8,
    recordedAt: GENERATED_AT,
    roundRevision: 5,
    expired: false,
    expiredBy: null,
    findings: [],
    ...overrides,
  };
}

function packet(overrides: Partial<ReviewPacket> = {}): ReviewPacket {
  const criteria = overrides.criteria ?? [criterion()];
  return {
    schemaVersion: REVIEW_SCHEMA_VERSION,
    generatedAt: GENERATED_AT,
    projectId: 'proj_1',
    revision: 9,
    item: {
      id: 'item_1',
      name: '登录',
      goal: '支持登录',
      type: 'task',
      status: 'in_progress',
      owner: 'alice',
      parentId: null,
      isLeaf: true,
    },
    contract: {
      acceptance: {
        accepted: false,
        unmetRequiredCriteria: ['crit_1'],
        incompleteChildren: [],
        reasons: ['必要验收条件未满足'],
      },
      progress: {
        value: 0.5,
        accepted: false,
        strategyVersion: 'manual/v1',
        unknownChildren: [],
        source: 'strategy',
      },
      ready: false,
      blockedBy: [
        { prerequisiteId: 'item_2', type: 'prerequisite_incomplete', rootCauseId: 'item_2' },
      ],
    },
    criteria,
    evidence: [
      {
        id: 'ev_1',
        uri: 'file:///tmp/log.txt',
        description: '运行日志',
        criterionIds: ['crit_1'],
        createdAt: GENERATED_AT,
      },
    ],
    checks: [
      {
        criterionId: 'crit_1',
        outcome: 'fail',
        command: 'pnpm test',
        exitCode: 1,
        timedOut: false,
        durationMs: 120,
        revision: 8,
        occurredAt: GENERATED_AT,
      },
    ],
    changes: {
      records: [],
      count: 0,
      truncated: false,
      stats: { files: 0, additions: 0, deletions: 0 },
    },
    falsification: [
      {
        criterionId: 'crit_1',
        claim: '必须能登录',
        evidence: { count: 1, summary: 'file:///tmp/log.txt' },
        check: 'fail',
        latestChangeRevision: 8,
        latestReviewRevision: null,
        hints: ['check_failed'],
      },
    ],
    openQuestions: [
      { code: 'check_failed', criterionId: 'crit_1', message: '检查未通过：必须能登录' },
    ],
    latest: null,
    history: [],
    ...overrides,
  };
}

function form(overrides: Partial<ReviewForm> = {}): ReviewForm {
  return { verdict: 'approve', reason: '验收通过', findings: [], ...overrides };
}

const CRITERIA = [criterion(), criterion({ id: 'crit_2', description: '必须能登出' })];

describe('审查包分节', () => {
  it('固定顺序，且每节来自 ReviewPacket 字段', () => {
    const sections = reviewPacketSections(packet());
    expect(sections.map((section) => section.id)).toEqual([
      'contract',
      'criteria',
      'evidence',
      'checks',
      'falsification',
      'questions',
    ]);
    const text = Object.fromEntries(
      sections.map((section) => [section.id, section.lines.join('\n')]),
    );
    expect(text.contract).toContain('登录（item_1）');
    expect(text.contract).toContain('revision 9');
    expect(text.contract).toContain('50%');
    expect(text.contract).toContain('ready：否');
    expect(text.contract).toContain('必要验收条件未满足');
    expect(text.contract).toContain('prerequisite_incomplete（item_2');
    expect(text.criteria).toContain('必须能登录（crit_1）');
    expect(text.criteria).toContain('必要');
    expect(text.criteria).toContain('检查 未通过');
    expect(text.evidence).toContain('file:///tmp/log.txt（ev_1）');
    expect(text.checks).toContain('pnpm test');
    expect(text.checks).toContain('退出码 1');
    expect(text.falsification).toContain('必须能登录（crit_1）');
    expect(text.falsification).toContain('file:///tmp/log.txt');
    expect(text.falsification).toContain('检查 未通过');
    expect(text.falsification).toContain('检查未通过（check_failed）');
    expect(text.questions).toContain('[check_failed] 检查未通过：必须能登录');
  });

  it('空集合给出明确占位，不留空行', () => {
    const empty = packet({
      criteria: [],
      evidence: [],
      checks: [],
      falsification: [],
      openQuestions: [],
      contract: {
        ...packet().contract,
        acceptance: {
          accepted: true,
          unmetRequiredCriteria: [],
          incompleteChildren: [],
          reasons: [],
        },
        blockedBy: [],
      },
    });
    const text = reviewPacketSections(empty)
      .map((section) => section.lines.join('\n'))
      .join('\n');
    expect(text).toContain('（无验收条件）');
    expect(text).toContain('（无证据）');
    expect(text).toContain('（还没有检查结论）');
    expect(text).toContain('（无必要条件）');
    expect(text).toContain('（无未决问题）');
    expect(text).toContain('未满足的必要条件：（无）');
    expect(text).toContain('依赖阻塞：（无）');
  });

  it('不修改传入的审查包', () => {
    const input = packet();
    const snapshot = JSON.parse(JSON.stringify(input)) as ReviewPacket;
    reviewPacketSections(input);
    expect(input).toEqual(snapshot);
  });
});

describe('逐条条件发现草稿', () => {
  it('每条条件一行，默认不记录，不替用户预判 pass', () => {
    const drafts = reviewFindingDrafts(packet({ criteria: CRITERIA }));
    expect(drafts).toEqual([
      {
        criterionId: 'crit_1',
        status: 'none',
        kind: 'other',
        evidenceId: '',
        changeId: '',
        note: '',
      },
      {
        criterionId: 'crit_2',
        status: 'none',
        kind: 'other',
        evidenceId: '',
        changeId: '',
        note: '',
      },
    ]);
  });

  it('对齐当前条件：保留同 id 草稿、补新条件、丢弃已删除条件', () => {
    const reconciled = reconcileReviewDrafts(
      [
        { criterionId: 'crit_2', status: 'concern', note: '保留' },
        { criterionId: 'gone', status: 'fail', note: '已删除' },
      ],
      CRITERIA,
    );
    expect(reconciled).toEqual([
      {
        criterionId: 'crit_1',
        status: 'none',
        kind: 'other',
        evidenceId: '',
        changeId: '',
        note: '',
      },
      {
        criterionId: 'crit_2',
        status: 'concern',
        kind: 'other',
        evidenceId: '',
        changeId: '',
        note: '保留',
      },
    ]);
  });

  it('保留已有 kind 与目标草稿', () => {
    const reconciled = reconcileReviewDrafts(
      [
        {
          criterionId: 'crit_1',
          status: 'fail',
          kind: 'evidence',
          evidenceId: 'ev_1',
          changeId: 'chg_1',
          note: '',
        },
      ],
      CRITERIA,
    );
    expect(reconciled[0]).toMatchObject({
      criterionId: 'crit_1',
      status: 'fail',
      kind: 'evidence',
      evidenceId: 'ev_1',
      changeId: 'chg_1',
    });
  });
});

describe('审查表单校验', () => {
  it('原因必填且不超过 core 的上限', () => {
    expect(reviewFormError(form({ reason: '   ' }), CRITERIA)).toContain('原因必填');
    const tooLong = reviewFormError(
      form({ reason: 'x'.repeat(REVIEW_REASON_MAX_LENGTH + 1) }),
      CRITERIA,
    );
    expect(tooLong).toContain('INVALID_ARGUMENT');
    expect(tooLong).toContain(String(REVIEW_REASON_MAX_LENGTH));
  });

  it('approve 不能携带 fail / blocked，reject 不限', () => {
    const findFail = form({
      findings: [{ criterionId: 'crit_1', status: 'fail', note: '' }],
    });
    expect(reviewFormError(findFail, CRITERIA)).toContain('approve 不能携带 fail / blocked');
    expect(
      reviewFormError(
        form({ findings: [{ criterionId: 'crit_1', status: 'blocked', note: '' }] }),
        CRITERIA,
      ),
    ).toContain('approve 不能携带 fail / blocked');
    expect(reviewFormError({ ...findFail, verdict: 'reject' }, CRITERIA)).toBeNull();
    expect(
      reviewFormError(
        form({
          findings: [
            { criterionId: 'crit_1', status: 'pass', note: '' },
            { criterionId: 'crit_2', status: 'concern', note: '有保留' },
          ],
        }),
        CRITERIA,
      ),
    ).toBeNull();
  });

  it('未知条件、重复条件、超长说明与非法结论都拒绝', () => {
    expect(
      reviewFormError(
        form({ findings: [{ criterionId: 'missing', status: 'pass', note: '' }] }),
        CRITERIA,
      ),
    ).toContain('NODE_NOT_FOUND');
    expect(
      reviewFormError(
        form({
          findings: [
            { criterionId: 'crit_1', status: 'pass', note: '' },
            { criterionId: 'crit_1', status: 'concern', note: '' },
          ],
        }),
        CRITERIA,
      ),
    ).toContain('DUPLICATE');
    expect(
      reviewFormError(
        form({
          findings: [
            { criterionId: 'crit_1', status: 'pass', note: 'x'.repeat(REVIEW_NOTE_MAX_LENGTH + 1) },
          ],
        }),
        CRITERIA,
      ),
    ).toContain('INVALID_ARGUMENT');
    expect(
      reviewFormError(form({ verdict: 'maybe' as never }), CRITERIA),
    ).toContain('审查结论非法');
  });

  it('校验 kind、证据与改动目标：存在且归属正确才通过', () => {
    const base = packet({
      criteria: CRITERIA.map((entry) =>
        entry.id === 'crit_1' ? { ...entry, evidenceIds: ['ev_1'] } : entry,
      ),
    });
    const context = {
      criteria: base.criteria,
      evidence: base.evidence,
      changes: [
        { changeId: 'chg_1', itemId: 'item_1' },
        { changeId: 'chg_other', itemId: 'item_2' },
      ],
      itemId: 'item_1',
    };
    const fail = (overrides: Record<string, unknown>) =>
      reviewFormError(
        form({
          verdict: 'reject',
          findings: [{ criterionId: 'crit_1', status: 'fail', note: '', ...overrides }],
        }),
        context,
      );
    expect(fail({ kind: 'bogus' })).toContain('审查发现类型非法');
    expect(fail({ evidenceId: 'missing' })).toContain('NODE_NOT_FOUND');
    expect(fail({ evidenceId: 'missing' })).toContain('证据不存在');
    expect(
      reviewFormError(
        form({
          verdict: 'reject',
          findings: [
            {
              criterionId: 'crit_2',
              status: 'fail',
              kind: 'evidence',
              evidenceId: 'ev_1',
              note: '',
            },
          ],
        }),
        context,
      ),
    ).toContain('证据不属于该条件');
    expect(fail({ changeId: 'missing' })).toContain('改动不存在');
    expect(fail({ changeId: 'chg_other' })).toContain('改动不属于该事项');
    expect(
      fail({
        kind: 'evidence',
        evidenceId: 'ev_1',
        changeId: 'chg_1',
      }),
    ).toBeNull();
  });

  it('none 不参与条件存在性 / 重复校验', () => {
    expect(
      reviewFormError(
        form({
          findings: [
            { criterionId: 'missing', status: 'none', note: '' },
            { criterionId: 'crit_1', status: 'none', note: '' },
            { criterionId: 'crit_1', status: 'none', note: '' },
          ],
        }),
        CRITERIA,
      ),
    ).toBeNull();
  });
});

describe('record_review 命令构造', () => {
  it('原因与说明去空白、none 不提交、空发现不带 findings', () => {
    expect(
      reviewRecordCommand('item_1', {
        verdict: 'approve',
        reason: '  验收通过  ',
        findings: [
          { criterionId: 'crit_1', status: 'pass', note: '  已核对  ' },
          { criterionId: 'crit_2', status: 'none', note: '不提交' },
        ],
      }),
    ).toEqual({
      type: 'record_review',
      itemId: 'item_1',
      verdict: 'approve',
      reason: '验收通过',
      findings: [
        { criterionId: 'crit_1', status: 'pass', kind: 'other', note: '已核对' },
      ],
    });

    expect(
      reviewRecordCommand('item_1', form({ findings: [{ criterionId: 'crit_1', status: 'none', note: '' }] })),
    ).toEqual({
      type: 'record_review',
      itemId: 'item_1',
      verdict: 'approve',
      reason: '验收通过',
    });
  });

  it('保留 kind 与非空目标 id，去掉空白与空目标', () => {
    expect(
      reviewRecordCommand('item_1', {
        verdict: 'reject',
        reason: '缺证据',
        findings: [
          {
            criterionId: 'crit_1',
            status: 'fail',
            kind: 'evidence',
            evidenceId: '  ev_1  ',
            changeId: '  chg_1 ',
            note: '  说明  ',
          },
          {
            criterionId: 'crit_2',
            status: 'concern',
            kind: 'drift',
            evidenceId: '   ',
            changeId: '',
            note: '',
          },
        ],
      }),
    ).toEqual({
      type: 'record_review',
      itemId: 'item_1',
      verdict: 'reject',
      reason: '缺证据',
      findings: [
        {
          criterionId: 'crit_1',
          status: 'fail',
          kind: 'evidence',
          evidenceId: 'ev_1',
          changeId: 'chg_1',
          note: '说明',
        },
        {
          criterionId: 'crit_2',
          status: 'concern',
          kind: 'drift',
          note: '',
        },
      ],
    });
  });

  it('同一表单得到同一命令（可重复、无副作用）', () => {
    const input = form({
      verdict: 'reject',
      reason: '  缺证据  ',
      findings: [{ criterionId: 'crit_1', status: 'blocked', note: ' 环境不可用 ' }],
    });
    expect(reviewRecordCommand('item_1', input)).toEqual(reviewRecordCommand('item_1', input));
    expect(input.reason).toBe('  缺证据  ');
  });

  it('构造出的命令通过服务端同一份 command schema', () => {
    const approve = reviewRecordCommand(
      'item_1',
      form({ findings: [{ criterionId: 'crit_1', status: 'pass', note: 'ok' }] }),
    );
    const reject = reviewRecordCommand('item_1', {
      verdict: 'reject',
      reason: '缺证据',
      findings: [{ criterionId: 'crit_1', status: 'fail', note: '' }],
    });
    for (const command of [approve, reject]) {
      const parsed = commandBatchRequestSchema.safeParse({ commands: [command] });
      expect(parsed.success).toBe(true);
    }
  });

  it('文案覆盖 core 的全部结论与发现状态', () => {
    for (const verdict of REVIEW_VERDICTS) {
      expect(REVIEW_VERDICT_LABEL[verdict]).toBeTruthy();
      expect(reviewVerdictLabel(verdict)).toBe(REVIEW_VERDICT_LABEL[verdict]);
    }
    expect(reviewVerdictLabel(null)).toBe('未知结论');
    for (const status of REVIEW_FINDING_STATUSES) {
      expect(REVIEW_FINDING_STATUS_LABEL[status]).toBeTruthy();
    }
    for (const kind of REVIEW_FINDING_KINDS) {
      expect(REVIEW_FINDING_KIND_LABEL[kind]).toContain(kind);
      expect(reviewFindingKindLabel(kind)).toBe(REVIEW_FINDING_KIND_LABEL[kind]);
    }
    expect(reviewFindingKindLabel('bogus')).toContain('bogus');
    for (const code of REVIEW_FALSIFICATION_HINT_CODES) {
      expect(REVIEW_FALSIFICATION_HINT_LABEL[code]).toContain(code);
      expect(reviewFalsificationHintLabel(code)).toBe(REVIEW_FALSIFICATION_HINT_LABEL[code]);
    }
    expect(reviewFalsificationHintLabel('bogus')).toContain('bogus');
    for (const value of REVIEW_INDEPENDENCE_VALUES) {
      expect(REVIEW_INDEPENDENCE_LABEL[value]).toContain(value);
      expect(reviewIndependenceLabel(value)).toBe(REVIEW_INDEPENDENCE_LABEL[value]);
    }
  });
});

describe('过期与结论文案', () => {
  it('没有结论时不伪装成有效', () => {
    const view = reviewExpiryView(null);
    expect(view.state).toBe('none');
    expect(view.label).toBe('未审查');
    expect(view.tone).toBe('neutral');
  });

  it('未过期显示有效与 revision', () => {
    const view = reviewExpiryView(threadEntry());
    expect(view.state).toBe('current');
    expect(view.tone).toBe('ok');
    expect(view.detail).toContain('revision 8');
    expect(view.detail).toContain('revision 7');
  });

  it('过期解释最早一条契约变更，不重新判定', () => {
    const view = reviewExpiryView(
      threadEntry({
        expired: true,
        expiredBy: {
          eventId: 'evt_9',
          type: 'criterion.updated',
          revision: 12,
          occurredAt: GENERATED_AT,
        },
      }),
    );
    expect(view.state).toBe('expired');
    expect(view.tone).toBe('warn');
    expect(view.detail).toContain('revision 12');
    expect(view.detail).toContain('criterion.updated');
    expect(view.detail).toContain('revision 8');
  });
});

describe('审查历史视图', () => {
  it('空历史显式空态', () => {
    expect(reviewHistoryView([], CRITERIA)).toEqual({ empty: true, total: 0, entries: [] });
  });

  it('保持 core 的顺序，解析条件描述并保留悬空 id', () => {
    const history = reviewHistoryView(
      [
        record({
          eventId: 'evt_2',
          verdict: 'reject',
          reason: null,
          findings: [
            { criterionId: 'crit_1', status: 'fail', note: '断言失败' },
            { criterionId: 'gone', status: 'blocked', note: '' },
          ],
          criteria: [{ criterionId: 'gone', status: 'met' }],
        }),
        record({ eventId: 'evt_1', verdict: 'approve', reason: '第一次通过' }),
      ],
      CRITERIA,
    );
    expect(history.empty).toBe(false);
    expect(history.total).toBe(2);
    expect(history.entries.map((entry) => entry.record.eventId)).toEqual(['evt_2', 'evt_1']);
    const latest = history.entries[0]!;
    expect(latest.verdictLabel).toBe(REVIEW_VERDICT_LABEL.reject);
    expect(latest.reason).toBe('（未记录原因）');
    expect(latest.findings[0]).toMatchObject({
      criterionId: 'crit_1',
      description: '必须能登录',
      statusLabel: REVIEW_FINDING_STATUS_LABEL.fail,
    });
    expect(latest.findings[1]).toMatchObject({ criterionId: 'gone', description: null });
    expect(latest.criteria[0]).toMatchObject({ criterionId: 'gone', description: null });
  });

  it('显示 kind、目标解析与独立性；未知目标显式标注', () => {
    const history = reviewHistoryView(
      [
        record({
          eventId: 'evt_2',
          verdict: 'reject',
          independence: 'independent',
          basisEventId: 'evt_0',
          basisActorId: 'bob',
          actorId: 'alice',
          findings: [
            {
              criterionId: 'crit_1',
              status: 'fail',
              kind: 'evidence',
              evidenceId: 'ev_1',
              changeId: 'chg_1',
              note: '',
            },
            {
              criterionId: 'crit_2',
              status: 'blocked',
              kind: 'drift',
              evidenceId: 'ev_missing',
              changeId: 'chg_missing',
              note: '',
            },
          ],
        }),
      ],
      CRITERIA,
      {
        evidence: [{ id: 'ev_1', uri: 'file:///tmp/log.txt' }],
        changes: [{ changeId: 'chg_1', commit: 'abcdef1234567890' }],
      },
    );
    const entry = history.entries[0]!;
    expect(entry.independence).toBe('independent');
    expect(entry.independenceLabel).toContain('independent');
    expect(entry.independenceDetail).toContain('bob');
    expect(entry.findings[0]).toMatchObject({
      kind: 'evidence',
      kindLabel: REVIEW_FINDING_KIND_LABEL.evidence,
      targets: ['证据 file:///tmp/log.txt（ev_1）', '改动 abcdef123456（chg_1）'],
    });
    expect(entry.findings[1]).toMatchObject({
      kind: 'drift',
      targets: ['未知证据（ev_missing）', '未知改动（chg_missing）'],
    });
    expect(entry.findings[1]!.kindLabel).toContain('drift');
  });

  it('旧记录缺 kind 或非法独立性时按未知口径展示', () => {
    const history = reviewHistoryView(
      [
        record({
          findings: [
            {
              criterionId: 'crit_1',
              status: 'pass',
              kind: undefined,
              note: '',
            },
          ],
          independence: 'bogus' as never,
        }),
      ],
      CRITERIA,
    );
    expect(history.entries[0]!.findings[0]!.kind).toBe('other');
    expect(history.entries[0]!.findings[0]!.targets).toEqual([]);
    expect(history.entries[0]!.independenceLabel).toContain('unknown');
  });
});

describe('提交中保护', () => {
  it('同步锁只放行一次，解锁后才能再次提交', () => {
    const lock = createReviewSubmitLock();
    expect(lock.isLocked()).toBe(false);
    expect(lock.tryLock()).toBe(true);
    expect(lock.tryLock()).toBe(false);
    expect(lock.isLocked()).toBe(true);
    lock.unlock();
    expect(lock.tryLock()).toBe(true);
  });

  it('重复点击只产生一条命令，请求结束后才允许下一条', () => {
    const lock = createReviewSubmitLock();
    let commands = 0;
    const click = () => {
      if (!lock.tryLock()) return;
      commands += 1;
      // 模拟异步提交：不在同一 tick 解锁。
    };
    click();
    click();
    expect(commands).toBe(1);
    lock.unlock();
    click();
    expect(commands).toBe(2);
  });
});

describe('错误文案', () => {
  it('同时显示 code 与原因，批量失败追加已执行步数', () => {
    const error = Object.assign(new Error('验收条件不存在：crit_9'), {
      code: 'NODE_NOT_FOUND',
      applied: 2,
    });
    expect(reviewErrorText(error)).toBe(
      'NODE_NOT_FOUND：验收条件不存在：crit_9（已执行 2 步）',
    );
    expect(reviewErrorText(new Error('普通失败'))).toBe('普通失败');
    expect(reviewErrorText('字符串失败')).toBe('字符串失败');
  });
});
