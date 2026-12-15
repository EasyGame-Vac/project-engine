import { describe, expect, it } from 'vitest';
import type { MemoryEntry } from '@project-engine/core';
import {
  DEFAULT_MEMORY_FILTER,
  filterMemoryEntries,
  groupMemoryEntries,
  memoryDetailLinks,
  memoryEmptyText,
  memoryKindLabel,
  memorySourceText,
  memorySupersedeChain,
  memoryTextPreview,
  sortMemoryEntries,
} from '../src/pages/memory';

function entry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: 'conclusion:c1:1',
    kind: 'conclusion',
    text: '采用方案 A',
    status: 'active',
    scope: 'project',
    source: {
      type: 'conclusion',
      id: 'c1',
      revision: 1,
      time: '2026-01-01T00:00:00.000Z',
    },
    supersededBy: null,
    conclusionKind: 'decision',
    scopeId: null,
    supersedes: [],
    reason: null,
    retractedReason: null,
    ...overrides,
  };
}

describe('项目记忆：过滤与排序', () => {
  const entries = [
    entry({ id: 'a', kind: 'project_direction', status: 'active' }),
    entry({ id: 'b', kind: 'version_expectation', status: 'superseded' }),
    entry({ id: 'c', kind: 'project_direction', status: 'retracted' }),
  ];

  it('按来源类型过滤，保持 core 的入参顺序', () => {
    expect(filterMemoryEntries(entries, 'project_direction').map((item) => item.id)).toEqual([
      'a',
      'c',
    ]);
    expect(filterMemoryEntries(entries, 'all').map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('固定状态顺序分组，空组保留', () => {
    const groups = groupMemoryEntries(entries);
    expect(groups.map((group) => group.status)).toEqual(['active', 'superseded', 'retracted']);
    expect(groups.map((group) => group.entries.map((item) => item.id))).toEqual([
      ['a'],
      ['b'],
      ['c'],
    ]);
    expect(groupMemoryEntries([]).map((group) => group.entries)).toEqual([[], [], []]);
  });

  it('按状态稳定排序，同状态内不改变原顺序', () => {
    const mixed = [
      entry({ id: 'old', status: 'retracted' }),
      entry({ id: 'new-1', status: 'active' }),
      entry({ id: 'mid', status: 'superseded' }),
      entry({ id: 'new-2', status: 'active' }),
    ];
    expect(sortMemoryEntries(mixed).map((item) => item.id)).toEqual([
      'new-1',
      'new-2',
      'mid',
      'old',
    ]);
  });
});

describe('项目记忆：取代链', () => {
  const a = entry({ id: 'a', status: 'superseded', supersededBy: 'b' });
  const b = entry({ id: 'b', status: 'superseded', supersededBy: 'c' });
  const c = entry({ id: 'c', status: 'active', supersededBy: null, supersedes: ['b'] });
  const byId = new Map(
    [a, b, c].map((item) => [item.id, item] as const),
  );

  it('沿 supersededBy 追到最新条目', () => {
    const chain = memorySupersedeChain('a', byId);
    expect(chain.map((link) => link.id)).toEqual(['b', 'c']);
    expect(chain.every((link) => link.entry !== null)).toBe(true);
  });

  it('详情同时给出被谁取代与取代了谁', () => {
    const middle = memoryDetailLinks(b, byId);
    expect(middle.supersededBy?.entry?.id).toBe('c');
    expect(middle.supersedes).toEqual([]);

    const latest = memoryDetailLinks(c, byId);
    expect(latest.supersededBy).toBeNull();
    expect(latest.supersedes?.map((link) => link.id)).toEqual(['b']);

    // 旧事件缺 supersedes 字段：null 表示未知，不当作「没有取代」。
    expect(memoryDetailLinks(entry({ supersedes: null }), byId).supersedes).toBeNull();
  });

  it('缺失的 id 保留下来，环不会无限循环', () => {
    const missing = memoryDetailLinks(entry({ id: 'x', supersededBy: 'gone' }), byId);
    expect(missing.supersededBy).toEqual({ id: 'gone', entry: null });

    const cycle = new Map([
      ['x', entry({ id: 'x', supersededBy: 'y' })],
      ['y', entry({ id: 'y', supersededBy: 'x' })],
    ]);
    expect(memorySupersedeChain('x', cycle).map((link) => link.id)).toEqual(['y']);
  });
});

describe('项目记忆：空态', () => {
  it('项目完全没有结论时说明来源', () => {
    const text = memoryEmptyText(DEFAULT_MEMORY_FILTER, { filteredTotal: 0, allTotal: 0 });
    expect(text).toContain('还没有可整理的结论');
    expect(text).toContain('项目方向');
  });

  it('过滤后为空时区分类型过滤与版本 / 状态 / 查询', () => {
    const kindText = memoryEmptyText(
      { ...DEFAULT_MEMORY_FILTER, kind: 'conclusion' },
      { filteredTotal: 2, allTotal: 5 },
    );
    expect(kindText).toContain('类型过滤');
    expect(kindText).toContain('2 条');

    const statusText = memoryEmptyText(
      { ...DEFAULT_MEMORY_FILTER, status: 'retracted' },
      { filteredTotal: 0, allTotal: 5 },
    );
    expect(statusText).toContain('没有匹配');
    expect(statusText).toContain('共 5 条');
  });
});

describe('项目记忆：展示助手', () => {
  it('来源文案包含类型、id、revision 与时间；时间未知时不伪造', () => {
    expect(memorySourceText(entry())).toBe(
      'conclusion c1 · revision 1 · 2026-01-01T00:00:00.000Z',
    );
    expect(
      memorySourceText(
        entry({
          source: { type: 'work_verdict', id: 'work:item_1:2', revision: 5, time: null },
        }),
      ),
    ).toBe('work_verdict work:item_1:2 · revision 5');

    expect(memoryKindLabel(entry())).toBe('显式结论/decision');
    expect(memoryKindLabel(entry({ kind: 'project_direction', conclusionKind: null }))).toBe(
      '项目方向',
    );
  });

  it('长文本只截断摘要，完整值原样保留', () => {
    const long = '很长的结论。'.repeat(30);
    const preview = memoryTextPreview(long, 20);
    expect(preview.full).toBe(long);
    expect(preview.truncated).toBe(true);
    expect(preview.summary.endsWith('…')).toBe(true);
    expect(preview.summary).toHaveLength(20);

    expect(memoryTextPreview('短结论', 20)).toEqual({
      summary: '短结论',
      full: '短结论',
      truncated: false,
    });
  });
});
