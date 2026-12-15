import { describe, expect, it } from 'vitest';
import {
  DELIVERY_SCHEMA_VERSION,
  type DeliveryEntry,
  type DeliveryReview,
} from '@project-engine/core';
import {
  DELIVERY_ENTRY_LIMIT,
  deliveryEntryView,
  groupDeliveryEntries,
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
});
