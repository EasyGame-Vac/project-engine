import { describe, expect, it } from 'vitest';
import type { InboxEntry } from '@project-engine/core';
import { groupInboxEntries, inboxRoundItemId } from '../src/pages/Inbox';

function entry(overrides: Partial<InboxEntry> = {}): InboxEntry {
  return {
    entityId: 'item_1',
    type: 'finding',
    severity: 'warning',
    versionId: 'ver_1',
    versionName: 'v1',
    sourceId: 'expectation_missing',
    message: '缺少版本预期',
    closeHint: 'rdhub mission v1',
    since: null,
    ageDays: null,
    ...overrides,
  };
}

describe('判断台分组', () => {
  it('固定按阻塞、提醒、提示分组，空组保留', () => {
    const groups = groupInboxEntries([
      entry({ entityId: 'a', severity: 'info' }),
      entry({ entityId: 'b', severity: 'blocking' }),
      entry({ entityId: 'c', severity: 'warning' }),
      entry({ entityId: 'd', severity: 'blocking' }),
    ]);

    expect(groups.map((group) => group.severity)).toEqual(['blocking', 'warning', 'info']);
    expect(groups.map((group) => group.entries.map((item) => item.entityId))).toEqual([
      ['b', 'd'],
      ['c'],
      ['a'],
    ]);
  });

  it('只从回合条目解析工作回合的事项 id，畸形 planId 不猜', () => {
    expect(inboxRoundItemId(entry({ type: 'round', sourceId: 'work:item_9:4' }))).toBe('item_9');
    expect(inboxRoundItemId(entry({ type: 'round', sourceId: 'work:item_9:abc' }))).toBeNull();
    expect(inboxRoundItemId(entry({ type: 'finding', sourceId: 'work:item_9:4' }))).toBeNull();
  });
});
