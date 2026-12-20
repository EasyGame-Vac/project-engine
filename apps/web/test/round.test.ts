import { describe, expect, it } from 'vitest';
import {
  DomainError,
  ROUND_FACT_EVENT_TYPES,
  ROUND_INTENT_MAX_LENGTH,
  ROUND_REASON_MAX_LENGTH,
  ROUND_SUMMARY_MAX_LENGTH,
  type RoundFactCount,
  type RoundFactEventType,
  type RoundRecord,
  type RoundWindow,
} from '@project-engine/core';
import {
  EMPTY_ROUND_CLOSE_FORM,
  EMPTY_ROUND_OPEN_FORM,
  ROUND_FACT_LABEL,
  closeRoundCommand,
  openRoundCommand,
  roundCloseFormError,
  roundErrorText,
  roundFactViews,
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
