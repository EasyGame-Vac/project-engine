import { describe, expect, it } from 'vitest';
import {
  DELIVERY_REASON_MAX_LENGTH,
  DELIVERY_SCHEMA_VERSION,
  type DeliveryDecisionRecord,
  type DeliveryDecisionView,
  type DeliveryEntry,
  type DeliveryReview,
} from '@project-engine/core';
import {
  DELIVERY_ENTRY_LIMIT,
  DELIVERY_RULE_LABEL,
  deliveryDecisionCommand,
  deliveryDecisionFormError,
  deliveryDecisionStatus,
  deliveryDecisionWarning,
  deliveryEntryLabel,
  deliveryEntryView,
  deliveryHistoryView,
  deliveryJudgmentView,
  groupDeliveryEntries,
  sortDeliveryHistory,
  summarizeDelivery,
} from '../src/pages/delivery';

function entry(overrides: Partial<DeliveryEntry> = {}): DeliveryEntry {
  return {
    code: 'unfinished_items',
    severity: 'blocking',
    source: 'delivery',
    message: '版本还有未完成事项',
    entityId: 'ver_1',
    closeHint: 'rdhub mission v1 查看未完成事项',
    ...overrides,
  };
}

function review(overrides: Partial<DeliveryReview> = {}): DeliveryReview {
  const blocking = overrides.blocking ?? [];
  const warning = overrides.warning ?? [];
  return {
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    generatedAt: '2026-12-01T00:00:00.000Z',
    projectId: 'proj_1',
    revision: 9,
    target: {
      id: 'ver_1',
      name: 'v1',
      status: 'in_progress',
      expectation: '预期',
      progress: null,
    },
    ready: blocking.length === 0,
    blocking,
    warning,
    counts: {
      blocking: blocking.length,
      warning: warning.length,
      total: blocking.length + warning.length,
    },
    completion: { reasons: blocking.map((item) => item.message) },
    decision: null,
    ...overrides,
  };
}

function decision(overrides: Partial<DeliveryDecisionView> = {}): DeliveryDecisionView {
  return {
    deliveryId: 'delivery_1',
    decision: 'ship',
    reason: '人工审查通过',
    reviewedRevision: 8,
    blocking: 0,
    warning: 0,
    blockingKeys: [],
    current: true,
    stale: false,
    eventId: 'evt_1',
    projectRevision: 9,
    recordedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function record(overrides: Partial<DeliveryDecisionRecord> = {}): DeliveryDecisionRecord {
  return {
    deliveryId: 'delivery_1',
    versionId: 'ver_1',
    decision: 'ship',
    reason: '人工审查通过',
    reviewedRevision: 8,
    blocking: 0,
    warning: 0,
    findingKeys: [],
    projectId: 'proj_1',
    eventId: 'evt_1',
    projectRevision: 9,
    recordedAt: '2026-12-01T00:00:00.000Z',
    actorId: 'tester',
    actorType: 'user',
    ...overrides,
  };
}

describe('交付审查摘要', () => {
  it('空态显式：没有条目时不伪装成可交付', () => {
    const summary = summarizeDelivery(review());
    expect(summary.empty).toBe(true);
    expect(summary.conclusion).toBe('没有可审查的交付条目');
    expect(summary.firstBlocking).toBeNull();
    expect(summary.blocking).toBe(0);
    expect(summary.warning).toBe(0);
    expect(summary.groups.map((group) => group.severity)).toEqual(['blocking', 'warning']);
    expect(summary.groups.every((group) => group.total === 0)).toBe(true);
  });

  it('固定按阻塞、提醒分组，保留原顺序与空组', () => {
    const blockingA = entry({ entityId: 'a', message: '阻塞 A' });
    const blockingB = entry({ entityId: 'b', message: '阻塞 B' });
    const warning = entry({ severity: 'warning', entityId: 'c', message: '提醒 C' });

    const groups = groupDeliveryEntries([blockingA, warning, blockingB]);
    expect(groups.map((group) => group.severity)).toEqual(['blocking', 'warning']);
    expect(groups.map((group) => group.entries.map((view) => view.entry.entityId))).toEqual([
      ['a', 'b'],
      ['c'],
    ]);
    expect(groups.map((group) => group.label)).toEqual(['阻塞', '提醒']);
  });

  it('首条 blocking 取固定顺序第一条，并带关闭提示', () => {
    const first = entry({ entityId: 'first', closeHint: '先处理这个' });
    const second = entry({ entityId: 'second' });
    const summary = summarizeDelivery(
      review({ blocking: [first, second], warning: [entry({ severity: 'warning' })] }),
    );

    expect(summary.ready).toBe(false);
    expect(summary.firstBlocking?.entry.entityId).toBe('first');
    expect(summary.firstBlocking?.closeHint).toBe('先处理这个');
    expect(summary.conclusion).toBe('不可交付：2 条阻塞，1 条提醒');
  });

  it('长列表截断显示，但完整值保留在视图里', () => {
    const longMessage = '很长的说明：'.repeat(20);
    const longHint = '很长的关闭提示：'.repeat(20);
    const entries = Array.from({ length: DELIVERY_ENTRY_LIMIT + 2 }, (_, index) =>
      entry({
        severity: 'warning',
        entityId: `warn_${index}`,
        message: `${longMessage}${index}`,
        closeHint: `${longHint}${index}`,
      }),
    );

    const groups = groupDeliveryEntries(entries);
    const warning = groups.find((group) => group.severity === 'warning')!;
    expect(warning.entries).toHaveLength(DELIVERY_ENTRY_LIMIT);
    expect(warning.total).toBe(entries.length);
    expect(warning.hidden).toBe(2);

    const firstView = deliveryEntryView(entries[0]!);
    expect(firstView.message.endsWith('…')).toBe(true);
    expect(firstView.message.length).toBeLessThan(firstView.messageFull.length);
    expect(firstView.messageFull).toBe(entries[0]!.message);
    expect(firstView.closeHint.endsWith('…')).toBe(true);
    expect(firstView.closeHintFull).toBe(entries[0]!.closeHint);
    expect(warning.entries[0]?.messageFull).toBe(entries[0]!.message);
    expect(warning.entries[0]?.closeHintFull).toBe(entries[0]!.closeHint);
  });

  it('体验条目使用可读标签，并固定归入提醒分组', () => {
    expect(DELIVERY_RULE_LABEL.experience_missing).toBe('缺少体验观察');
    expect(deliveryEntryLabel('experience_missing')).toBe('缺少体验观察');
    expect(deliveryEntryLabel('experience_failed')).toBe('体验失败');
    expect(deliveryEntryLabel('experience_unknown')).toBe('体验结果未知');
    expect(DELIVERY_RULE_LABEL.promise_clause_unproven).toBe('承诺子句未证明');
    expect(deliveryEntryLabel('promise_clause_unproven')).toBe('承诺子句未证明');
    // 任务台发现没有专门标签时原样显示 code，不丢信息。
    expect(deliveryEntryLabel('expectation_missing')).toBe('expectation_missing');

    const missing = entry({
      code: 'experience_missing',
      severity: 'warning',
      message: '版本处于审查中，但没有体验观察',
    });
    const groups = groupDeliveryEntries([missing]);
    expect(groups.map((group) => group.severity)).toEqual(['blocking', 'warning']);
    expect(groups[0]?.total).toBe(0);
    expect(groups[1]?.entries[0]?.codeLabel).toBe('缺少体验观察');
  });
});

describe('交付裁决表单校验', () => {
  it('hold 与 ship 都必须填写原因', () => {
    expect(
      deliveryDecisionFormError(
        { decision: 'hold', reason: '  ', acknowledgeBlocking: false },
        review(),
      ),
    ).toBe('INVALID_ARGUMENT：hold 必须填写原因');
    expect(
      deliveryDecisionFormError(
        { decision: 'ship', reason: '', acknowledgeBlocking: false },
        review(),
      ),
    ).toBe('INVALID_ARGUMENT：ship 必须填写原因');
  });

  it('原因长度与命令层同口径', () => {
    const text = deliveryDecisionFormError(
      {
        decision: 'hold',
        reason: 'a'.repeat(DELIVERY_REASON_MAX_LENGTH + 1),
        acknowledgeBlocking: false,
      },
      review(),
    );
    expect(text).toContain('不能超过');
    expect(text).toContain(String(DELIVERY_REASON_MAX_LENGTH));
  });

  it('ship 仍有 blocking 时必须显式确认；hold 不要求确认', () => {
    const blockingReview = review({ blocking: [entry()] });
    expect(
      deliveryDecisionFormError(
        { decision: 'ship', reason: '已知阻塞仍然交付', acknowledgeBlocking: false },
        blockingReview,
      ),
    ).toContain('ACKNOWLEDGEMENT_REQUIRED');
    expect(
      deliveryDecisionFormError(
        { decision: 'ship', reason: '已知阻塞仍然交付', acknowledgeBlocking: true },
        blockingReview,
      ),
    ).toBeNull();
    expect(
      deliveryDecisionFormError(
        { decision: 'hold', reason: '还有阻塞', acknowledgeBlocking: false },
        blockingReview,
      ),
    ).toBeNull();
  });

  it('ship 有 blocking 时给出显式提示，其它情况不提示', () => {
    const blockingReview = review({ blocking: [entry()] });
    expect(
      deliveryDecisionWarning(
        { decision: 'ship', reason: '交付', acknowledgeBlocking: false },
        blockingReview,
      ),
    ).toContain('仍有 1 条阻塞');
    expect(
      deliveryDecisionWarning(
        { decision: 'hold', reason: '暂缓', acknowledgeBlocking: false },
        blockingReview,
      ),
    ).toBeNull();
    expect(
      deliveryDecisionWarning(
        { decision: 'ship', reason: '交付', acknowledgeBlocking: false },
        review(),
      ),
    ).toBeNull();
  });

  it('生成 record_delivery 命令：原因去空白，页面不写 state', () => {
    expect(
      deliveryDecisionCommand('ver_1', {
        decision: 'hold',
        reason: '  还有阻塞未清  ',
        acknowledgeBlocking: false,
      }),
    ).toEqual({
      type: 'record_delivery',
      versionId: 'ver_1',
      decision: 'hold',
      reason: '还有阻塞未清',
    });
  });
});

describe('交付裁决状态文案', () => {
  it('没有裁决时显式未裁决，不伪造 ship', () => {
    const status = deliveryDecisionStatus(review());
    expect(status.state).toBe('none');
    expect(status.label).toBe('未裁决');
    expect(status.detail).toContain('尚未记录交付裁决');
    expect(status.reason).toBeNull();
    expect(status.tone).toBe('neutral');
  });

  it('旧事件 decision 缺失同样按未裁决处理', () => {
    const status = deliveryDecisionStatus(review({ decision: decision({ decision: null }) }));
    expect(status.state).toBe('none');
    expect(status.label).not.toContain('ship');
  });

  it('hold 文案保留原因，并提示需要重新 ship', () => {
    const status = deliveryDecisionStatus(
      review({
        decision: decision({
          decision: 'hold',
          reason: '还有阻塞未清',
          current: false,
          stale: true,
        }),
      }),
    );
    expect(status.state).toBe('hold');
    expect(status.label).toBe('暂缓（hold）');
    expect(status.detail).toContain('还有阻塞未清');
    expect(status.detail).toContain('重新裁决 ship');
    expect(status.tone).toBe('warn');
  });

  it('ship 过期时同时给出记录 revision 与当前 revision', () => {
    const status = deliveryDecisionStatus(
      review({
        revision: 9,
        decision: decision({ current: false, stale: true, projectRevision: 5 }),
      }),
    );
    expect(status.state).toBe('stale');
    expect(status.label).toBe('已过期（ship）');
    expect(status.detail).toContain('revision 5');
    expect(status.detail).toContain('revision 9');
    expect(status.tone).toBe('danger');
  });

  it('ship 对应当前 revision 时显示有效', () => {
    const status = deliveryDecisionStatus(
      review({ revision: 9, decision: decision({ current: true, stale: false }) }),
    );
    expect(status.state).toBe('current');
    expect(status.detail).toContain('revision 9');
    expect(status.tone).toBe('ok');
  });
});

describe('交付裁决历史', () => {
  it('按 revision 倒序稳定排序，不修改输入', () => {
    const input = [
      record({ eventId: 'evt_3', projectRevision: 3 }),
      record({ eventId: 'evt_9', projectRevision: 9 }),
      record({ eventId: 'evt_5', projectRevision: 5 }),
    ];
    const before = input.map((item) => item.eventId);

    const sorted = sortDeliveryHistory(input);
    expect(sorted.map((item) => item.projectRevision)).toEqual([9, 5, 3]);
    expect(input.map((item) => item.eventId)).toEqual(before);
  });

  it('同一 revision 按 eventId 倒序收尾，不依赖输入顺序', () => {
    const sorted = sortDeliveryHistory([
      record({ eventId: 'evt_a', projectRevision: 7 }),
      record({ eventId: 'evt_b', projectRevision: 7 }),
    ]);
    expect(sorted.map((item) => item.eventId)).toEqual(['evt_b', 'evt_a']);
  });

  it('没有历史时显式空态：entries 为空，不伪造裁决', () => {
    const history = deliveryHistoryView([], 9);
    expect(history.empty).toBe(true);
    expect(history.total).toBe(0);
    expect(history.entries).toEqual([]);
  });

  it('历史条目带标签与原因，只把对应当前 revision 的一条标为当前', () => {
    const history = deliveryHistoryView(
      [
        record({
          eventId: 'evt_current',
          decision: 'ship',
          projectRevision: 9,
          reviewedRevision: 8,
          reason: '审查通过',
        }),
        record({
          eventId: 'evt_hold',
          decision: 'hold',
          projectRevision: 6,
          reviewedRevision: 5,
          reason: null,
        }),
        record({
          eventId: 'evt_legacy',
          decision: null,
          projectRevision: 4,
          reviewedRevision: null,
        }),
      ],
      9,
    );

    expect(history.empty).toBe(false);
    expect(history.total).toBe(3);
    expect(history.entries.map((item) => item.record.eventId)).toEqual([
      'evt_current',
      'evt_hold',
      'evt_legacy',
    ]);
    expect(history.entries.map((item) => item.current)).toEqual([true, false, false]);
    expect(history.entries.map((item) => item.decisionLabel)).toEqual([
      '交付（ship）',
      '暂缓（hold）',
      '未知',
    ]);
    expect(history.entries[1]?.reason).toBe('（未记录原因）');
  });
});

describe('版本交付判断包摘要', () => {
  const ship = {
    state: 'hold' as const,
    current: false,
    latest: null,
    message: '交付被 hold 暂缓：hold 不会自动解除',
  };
  const allowed = {
    ship: { allowed: true, reasons: ['1 条 blocking 未关闭'] },
    hold: { allowed: true, reasons: ['已处于 hold'] },
  };

  it('复用审查与裁决文案：blocking 在前，保留完整关闭提示与 allowed 原因', () => {
    const view = deliveryJudgmentView({
      delivery: review({
        blocking: [entry()],
        warning: [entry({ severity: 'warning', entityId: 'w2', message: '提醒' })],
        decision: decision({
          decision: 'hold',
          reason: '暂缓',
          current: false,
          stale: true,
        }),
      }),
      ship,
      allowed,
    });

    expect(view.blocking).toBe(1);
    expect(view.warning).toBe(1);
    expect(view.entries.map((item) => item.entry.severity)).toEqual(['blocking', 'warning']);
    expect(view.entries[0]?.closeHintFull).toBe('rdhub mission v1 查看未完成事项');
    expect(view.shipLabel).toBe('暂缓（hold）');
    expect(view.shipCurrent).toBe(false);
    expect(view.options.map((option) => [option.decision, option.allowed])).toEqual([
      ['ship', true],
      ['hold', true],
    ]);
    expect(view.options[0]?.reasons).toEqual(['1 条 blocking 未关闭']);
  });

  it('ship 对应当前 revision 时明确标记为有效', () => {
    const view = deliveryJudgmentView({
      delivery: review({ decision: decision({ current: true, stale: false }) }),
      ship: { state: 'current', current: true, latest: null, message: '当前 revision 已有 ship 裁决' },
      allowed: {
        ship: { allowed: true, reasons: [] },
        hold: { allowed: true, reasons: [] },
      },
    });

    expect(view.shipCurrent).toBe(true);
    expect(view.shipLabel).toBe('有效（ship）');
    expect(view.conclusion).toBe('没有可审查的交付条目');
  });
});
