import { describe, expect, it } from 'vitest';
import {
  DomainError,
  ProjectService,
  ROUND_FACT_EVENT_TYPES,
  ROUND_INTENT_MAX_LENGTH,
  ROUND_REASON_MAX_LENGTH,
  ROUND_SUMMARY_MAX_LENGTH,
  createSequentialIds,
  createSteppingClock,
  roundStart,
  type BuildRoundFinishProposalResult,
  type RoundFactCount,
  type RoundFactEventType,
  type RoundRecord,
  type RoundWindow,
  type WorkSubmission,
} from '@project-engine/core';
import {
  EMPTY_ROUND_CLOSE_FORM,
  EMPTY_ROUND_FINISH_FORM,
  EMPTY_ROUND_OPEN_FORM,
  ROUND_FACT_LABEL,
  buildRoundPackageView,
  closeRoundCommand,
  openRoundCommand,
  parseRoundFinishForm,
  parseRoundFinishSubmission,
  previewRoundFinishProposal,
  roundCloseFormError,
  roundErrorText,
  roundFactViews,
  roundFinishFormError,
  roundFinishPreviewView,
  roundFinishProposalCommands,
  roundListView,
  roundOpenFormError,
  roundView,
  roundWindowView,
} from '../src/pages/round';

/** 与 core 同形的窗口事实：固定顺序、零计数保留。 */
function facts(overrides: Partial<Record<RoundFactEventType, number>> = {}): RoundFactCount[] {
  return ROUND_FACT_EVENT_TYPES.map((type) => ({ type, count: overrides[type] ?? 0 }));
}

function round(overrides: Partial<RoundRecord> = {}): RoundRecord {
  return {
    roundId: 'round_1',
    itemId: 'item_1',
    intent: '完成这一轮',
    reason: '开始一轮',
    openedEventId: 'evt_open_1',
    openedRevision: 3,
    openedAt: '2026-12-01T00:00:00.000Z',
    close: null,
    window: {
      fromRevision: 3,
      toRevision: 5,
      closed: false,
      facts: facts(),
      total: 0,
    },
    ...overrides,
  };
}

function closedRound(
  roundId: string,
  closedRevision: number,
  overrides: Partial<RoundRecord> = {},
): RoundRecord {
  return round({
    roundId,
    openedRevision: closedRevision - 1,
    window: {
      fromRevision: closedRevision - 1,
      toRevision: closedRevision,
      closed: true,
      facts: facts({ 'progress_record.added': 2 }),
      total: 2,
    },
    close: {
      summary: `${roundId} 摘要`,
      reason: '收工',
      closedEventId: `evt_close_${roundId}`,
      closedRevision,
      closedAt: '2026-12-02T00:00:00.000Z',
    },
    ...overrides,
  });
}

describe('回合展示视图', () => {
  it('事实逐条标注并保留 core 的固定顺序与零计数', () => {
    const views = roundFactViews(facts({ 'evidence.submitted': 2 }));
    expect(views.map((view) => view.type)).toEqual([...ROUND_FACT_EVENT_TYPES]);
    expect(views.map((view) => view.label)).toEqual(
      ROUND_FACT_EVENT_TYPES.map((type) => ROUND_FACT_LABEL[type]),
    );
    expect(views.find((view) => view.type === 'evidence.submitted')?.count).toBe(2);
    expect(views.filter((view) => view.count === 0)).toHaveLength(
      ROUND_FACT_EVENT_TYPES.length - 1,
    );
  });

  it('窗口文案只读 core 字段：区间、开放 / 关闭与有计数的事实', () => {
    const window: RoundWindow = {
      fromRevision: 3,
      toRevision: 7,
      closed: false,
      facts: facts({ 'progress_record.added': 1, 'review.recorded': 3 }),
      total: 4,
    };
    const view = roundWindowView(window);
    expect(view.rangeText).toBe('r3 → r7');
    expect(view.stateText).toBe('开放（至当前 r7）');
    expect(view.facts).toHaveLength(ROUND_FACT_EVENT_TYPES.length);
    expect(view.activeFacts.map((fact) => fact.type)).toEqual([
      'progress_record.added',
      'review.recorded',
    ]);
    expect(view.total).toBe(4);
    expect(roundWindowView({ ...window, closed: true }).stateText).toBe('已关闭');
  });

  it('单轮视图保留关闭事实；开放回合 close 为 null', () => {
    const closed = roundView(closedRound('round_x', 12));
    expect(closed.status).toBe('closed');
    expect(closed.statusLabel).toBe('已关闭');
    expect(closed.close).toEqual({
      summary: 'round_x 摘要',
      reason: '收工',
      closedRevision: 12,
      closedAt: '2026-12-02T00:00:00.000Z',
    });

    const open = roundView(round());
    expect(open.status).toBe('open');
    expect(open.statusLabel).toBe('开放');
    expect(open.close).toBeNull();
  });

  it('空态显式：没有回合时不伪造开放或已关闭回合', () => {
    expect(roundListView([])).toEqual({
      empty: true,
      open: null,
      latestClosed: null,
      closedTotal: 0,
    });
  });

  it('开放回合与最近关闭按 core 排序选取，并保留关闭总数', () => {
    const older = closedRound('round_a', 4);
    const newer = closedRound('round_b', 9);
    const open = round({
      roundId: 'round_open',
      openedRevision: 10,
      window: {
        fromRevision: 10,
        toRevision: 14,
        closed: false,
        facts: facts({ 'verification.recorded': 1 }),
        total: 1,
      },
    });

    const view = roundListView([older, open, newer]);
    expect(view.empty).toBe(false);
    expect(view.open?.roundId).toBe('round_open');
    expect(view.open?.window.activeFacts.map((fact) => fact.type)).toEqual([
      'verification.recorded',
    ]);
    expect(view.latestClosed?.roundId).toBe('round_b');
    expect(view.latestClosed?.close?.closedRevision).toBe(9);
    expect(view.closedTotal).toBe(2);
  });
});

describe('回合表单', () => {
  it('开启表单：意图与原因必填，按去空白后长度校验', () => {
    expect(roundOpenFormError(EMPTY_ROUND_OPEN_FORM)).toBe('意图 intent必填');
    expect(roundOpenFormError({ intent: '   ', reason: '原因' })).toBe('意图 intent必填');
    expect(
      roundOpenFormError({ intent: 'a'.repeat(ROUND_INTENT_MAX_LENGTH + 1), reason: '原因' }),
    ).toContain(`${ROUND_INTENT_MAX_LENGTH}`);
    expect(roundOpenFormError({ intent: '意图', reason: ' ' })).toBe('原因 reason必填');
    expect(
      roundOpenFormError({ intent: '意图', reason: 'a'.repeat(ROUND_REASON_MAX_LENGTH + 1) }),
    ).toContain(`${ROUND_REASON_MAX_LENGTH}`);
    expect(roundOpenFormError({ intent: ' 意图 ', reason: ' 原因 ' })).toBeNull();
  });

  it('关闭表单：摘要与原因必填，按去空白后长度校验', () => {
    expect(roundCloseFormError(EMPTY_ROUND_CLOSE_FORM)).toBe('摘要 summary必填');
    expect(roundCloseFormError({ summary: '  ', reason: '原因' })).toBe('摘要 summary必填');
    expect(
      roundCloseFormError({
        summary: 'a'.repeat(ROUND_SUMMARY_MAX_LENGTH + 1),
        reason: '原因',
      }),
    ).toContain(`${ROUND_SUMMARY_MAX_LENGTH}`);
    expect(roundCloseFormError({ summary: '摘要', reason: '' })).toBe('原因 reason必填');
    expect(
      roundCloseFormError({ summary: '摘要', reason: 'a'.repeat(ROUND_REASON_MAX_LENGTH + 1) }),
    ).toContain(`${ROUND_REASON_MAX_LENGTH}`);
    expect(roundCloseFormError({ summary: ' 摘要 ', reason: ' 原因 ' })).toBeNull();
  });

  it('命令构造去空白；非法表单直接抛错（Fail Fast）', () => {
    expect(openRoundCommand('item_1', { intent: '  意图  ', reason: '  原因  ' })).toEqual({
      type: 'open_round',
      itemId: 'item_1',
      intent: '意图',
      reason: '原因',
    });
    expect(() => openRoundCommand('item_1', EMPTY_ROUND_OPEN_FORM)).toThrow('意图 intent必填');

    expect(closeRoundCommand('item_1', { summary: '  摘要  ', reason: '  原因  ' })).toEqual({
      type: 'close_round',
      itemId: 'item_1',
      summary: '摘要',
      reason: '原因',
    });
    expect(() => closeRoundCommand('item_1', EMPTY_ROUND_CLOSE_FORM)).toThrow(
      '摘要 summary必填',
    );
  });

  it('错误文案：领域错误保留 code，其它错误只取 message', () => {
    expect(roundErrorText(new DomainError('INVARIANT_VIOLATION', '回合重复打开'))).toBe(
      'INVARIANT_VIOLATION：回合重复打开',
    );
    expect(roundErrorText(new Error('boom'))).toBe('boom');
    expect(roundErrorText('nope')).toBe('nope');
  });
});


const FIXED_START = '2026-12-01T09:00:00.000Z';

function makeRoundService(): ProjectService {
  return ProjectService.create(
    { name: 'T5 Web 回合', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function addRoundItem(svc: ProjectService, name = '登录事项'): { itemId: string; criterionId: string } {
  const created = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name, status: 'in_progress' },
  });
  const itemId = created.find((event) => event.type === 'item.created')?.nodeId;
  if (!itemId) throw new Error('缺少 item.created 事件');
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '能登录', required: true });
  const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
  return { itemId, criterionId };
}

function roundSubmission(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 'submission/v1',
    reason: '提交结果',
    operations: [
      { type: 'add_progress_record', kind: 'implementation', content: '修复登录' },
    ],
    ...overrides,
  };
}

describe('回合包视图', () => {
  it('无回合时仍展示契约 / 作业单摘要与下一步开始命令', () => {
    const svc = makeRoundService();
    const { itemId } = addRoundItem(svc);
    const view = buildRoundPackageView(svc.state, itemId);
    expect(view.schemaVersion).toBe('round/v1');
    expect(view.empty).toBe(true);
    expect(view.open).toBeNull();
    expect(view.latestClosed).toBeNull();
    expect(view.closedTotal).toBe(0);
    expect(view.contract.hasContract).toBe(false);
    expect(view.assignment.verdict).toBeTruthy();
    expect(view.next[0]).toContain('rdhub round start');
  });

  it('展示开放回合、契约与作业单摘要，下一步来自 core roundStart', () => {
    const svc = makeRoundService();
    const { itemId, criterionId } = addRoundItem(svc);
    const started = roundStart(svc.state, {
      item: itemId,
      intent: '修复登录',
      reason: '用户反馈',
      criteriaIds: [criterionId],
      stopConditions: ['验收通过'],
      assumptions: ['没有并发改动'],
    });
    for (const command of started.commands) svc.dispatch(command);

    const view = buildRoundPackageView(svc.state, itemId);
    expect(view.empty).toBe(false);
    expect(view.open?.roundId).toBeTruthy();
    expect(view.open?.intent).toBe('修复登录');
    expect(view.contract.hasContract).toBe(true);
    expect(view.contract.intent).toBe('修复登录');
    expect(view.contract.stopConditions).toEqual(['验收通过']);
    expect(view.contract.assumptions).toEqual(['没有并发改动']);
    expect(view.assignment.verdict).toBe(started.verdict);
    expect(view.assignment.verdictReason).toBe(started.verdictReason);
    expect(view.next).toEqual([
      `rdhub work assign ${itemId}`,
      `rdhub round close ${itemId} --summary <文本> --reason <原因>`,
    ]);
  });

  it('关闭回合后展示最近关闭与关闭总数', () => {
    const svc = makeRoundService();
    const { itemId } = addRoundItem(svc);
    svc.dispatch({ type: 'open_round', itemId, intent: '修复', reason: '开始' });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: itemId,
      kind: 'implementation',
      content: '推进一条',
    });
    svc.dispatch({
      type: 'close_round',
      itemId,
      summary: '本轮完成',
      reason: '收工',
    });

    const view = buildRoundPackageView(svc.state, itemId);
    expect(view.open).toBeNull();
    expect(view.latestClosed?.close?.summary).toBe('本轮完成');
    expect(view.closedTotal).toBe(1);
    expect(view.latestClosed?.window.activeFacts.map((fact) => fact.type)).toEqual([
      'progress_record.added',
    ]);
  });
});

describe('收口表单解析', () => {
  it('摘要必填且限长，原因可选但限长', () => {
    expect(roundFinishFormError(EMPTY_ROUND_FINISH_FORM)).toBe('摘要 summary必填');
    expect(roundFinishFormError({ ...EMPTY_ROUND_FINISH_FORM, summary: '  ' })).toBe(
      '摘要 summary必填',
    );
    expect(
      roundFinishFormError({
        ...EMPTY_ROUND_FINISH_FORM,
        summary: 'a'.repeat(ROUND_SUMMARY_MAX_LENGTH + 1),
      }),
    ).toContain(`${ROUND_SUMMARY_MAX_LENGTH}`);
    expect(
      roundFinishFormError({
        submissionText: '{}',
        summary: '摘要',
        reason: 'a'.repeat(ROUND_REASON_MAX_LENGTH + 1),
      }),
    ).toContain(`${ROUND_REASON_MAX_LENGTH}`);
    expect(
      roundFinishFormError({
        submissionText: '{}',
        summary: ' 摘要 ',
        reason: '  原因  ',
      }),
    ).toBeNull();
  });

  it('收口结果解析复用 core parseWorkSubmission：空文本 / 坏 JSON / 坏结构显式失败', () => {
    expect(parseRoundFinishSubmission('  ').ok).toBe(false);
    expect(parseRoundFinishSubmission('{').ok).toBe(false);
    const bad = parseRoundFinishSubmission('{"schemaVersion":"submission/v1"}');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe('INVALID_ARGUMENT');

    const duplicate = parseRoundFinishSubmission(
      JSON.stringify(
        roundSubmission({
          operations: [
            { type: 'set_progress', value: 0.2 },
            { type: 'set_progress', value: 0.5 },
          ],
        }),
      ),
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.code).toBe('DUPLICATE');
  });

  it('表单解析去空白，原因留空为 null', () => {
    const parsed = parseRoundFinishForm({
      submissionText: JSON.stringify(roundSubmission()),
      summary: '  本轮摘要  ',
      reason: '   ',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.summary).toBe('本轮摘要');
    expect(parsed.reason).toBeNull();
    expect(parsed.submission.operations).toHaveLength(1);

    const invalid = parseRoundFinishForm({
      submissionText: JSON.stringify(roundSubmission()),
      summary: '',
      reason: '',
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.code).toBe('INVALID_ARGUMENT');
  });
});

describe('收口提案预览', () => {
  it('预览走 core：只构造一条 record_proposal（内嵌提交命令 + close_round）且不改 state', () => {
    const svc = makeRoundService();
    const { itemId } = addRoundItem(svc);
    svc.dispatch({ type: 'open_round', itemId, intent: '修复登录', reason: '开始' });
    const revision = svc.revision;
    const eventsBefore = svc.state.events.length;

    const preview = previewRoundFinishProposal(svc.state, itemId, {
      submissionText: JSON.stringify(
        roundSubmission({ proposalId: 'proposal:web-round-finish' }),
      ),
      summary: '  登录已修复  ',
      reason: '',
    });

    expect(preview.revision).toBe(revision);
    expect(preview.result.ok).toBe(true);
    if (!preview.result.ok) throw new Error('期望成案');
    expect(preview.result.command.type).toBe('record_proposal');
    expect(preview.result.command.proposalId).toBe('proposal:web-round-finish');
    expect(preview.result.commands.map((command) => command.type)).toEqual([
      'add_progress_record',
      'close_round',
    ]);
    expect(preview.result.closeCommand.reason).toBe('提交结果');
    // 只返回一条可提交命令，且预览本身不改 state。
    const submit = roundFinishProposalCommands(preview);
    expect(submit).toHaveLength(1);
    expect(submit[0]).toEqual(preview.result.command);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventsBefore);

    const view = roundFinishPreviewView(preview.result);
    expect(view.ok).toBe(true);
    expect(view.blocking).toBe(preview.result.blocking);
    expect(view.warning).toBe(preview.result.warning);
    expect(view.diffText).toBe(
      `+${preview.result.diff.added} ~${preview.result.diff.updated} -${preview.result.diff.removed}`,
    );
    expect(view.commandCount).toBe(2);
    expect(view.commandLines).toEqual(['[1] add_progress_record', '[2] close_round']);
  });

  it('预览失败保留固定错误 code（过期基线 VERSION_CONFLICT / 未成案 finding code）', () => {
    const svc = makeRoundService();
    const { itemId } = addRoundItem(svc);
    svc.dispatch({ type: 'open_round', itemId, intent: '修复登录', reason: '开始' });

    let caught: unknown;
    try {
      previewRoundFinishProposal(svc.state, itemId, {
        submissionText: JSON.stringify(
          roundSubmission({ baseRevision: svc.revision - 1 }),
        ),
        summary: '收口',
        reason: '',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainError);
    expect(roundErrorText(caught)).toContain('VERSION_CONFLICT');

    const submission: WorkSubmission = {
      schemaVersion: 'submission/v1',
      reason: '提交结果',
      operations: [
        { type: 'add_progress_record', kind: 'implementation', content: '修复登录' },
      ],
    };
    const failed = {
      ok: false,
      proposalId: 'proposal:blocked',
      planId: 'proposal:blocked',
      itemId,
      roundId: 'round-x',
      baselineRevision: svc.revision,
      blocking: 1,
      warning: 0,
      findings: [
        {
          code: 'plan_scope_out_of_target',
          severity: 'blocking',
          message: '越出目标范围',
          commandIndex: null,
          entityId: itemId,
        },
      ],
      commands: [],
      submission,
    } satisfies BuildRoundFinishProposalResult;
    const view = roundFinishPreviewView(failed);
    expect(view.ok).toBe(false);
    expect(view.diffText).toBeNull();
    expect(view.findings).toEqual([
      {
        code: 'plan_scope_out_of_target',
        severity: 'blocking',
        commandIndex: null,
        message: '越出目标范围',
      },
    ]);
  });
});
