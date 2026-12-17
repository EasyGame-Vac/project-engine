import { describe, expect, it } from 'vitest';
import type { MemoryEntry, MemoryReview, ProposalRecord } from '@project-engine/core';
import {
  DEFAULT_MEMORY_FILTER,
  filterMemoryEntries,
  groupMemoryEntries,
  isMemoryProposal,
  memoryDetailLinks,
  memoryEmptyText,
  memoryKindLabel,
  memoryMaintenancePermissionText,
  memoryProposalEmptyText,
  memoryReviewEmptyText,
  memoryReviewSummaryLines,
  memoryReviewTruncationLines,
  memoryReviewTruncationText,
  memoryReviewWindowText,
  memorySourceText,
  memorySupersedeChain,
  memoryTextPreview,
  parseMemoryReviewWindow,
  pendingMemoryProposals,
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

function review(overrides: Partial<MemoryReview> = {}): MemoryReview {
  return {
    schemaVersion: 'memory-review/v1',
    generatedAt: '2026-01-01T00:00:00.000Z',
    projectId: 'project:1',
    revision: 7,
    filter: { versionId: null, sinceRevision: null, limit: 50 },
    window: { sinceRevision: null, fromRevision: 1, toRevision: 7 },
    counts: {
      conclusions: { total: 2, active: 1, superseded: 1, retracted: 0 },
      assumptions: { total: 1, open: 1, confirmed: 0, refuted: 0, retracted: 0 },
      events: 6,
    },
    conclusions: [],
    assumptions: [],
    eventCounts: [],
    events: [],
    truncation: {
      events: { total: 6, kept: 6, limit: 50, truncated: false },
      conclusions: { total: 1, kept: 1, limit: 50, truncated: false },
      assumptions: { total: 1, kept: 1, limit: 50, truncated: false },
    },
    outputContract: {
      schemaVersion: 'memory-draft/v1',
      operations: ['record_conclusion', 'retract_conclusion', 'record_assumption_review'],
      limits: {
        operations: 49,
        evidence: 20,
        reason: 500,
        operationReason: 500,
        text: 2000,
        intent: 2000,
        evidenceUri: 500,
      },
      evidence: '',
      reasonSuffix: '',
      check: '',
      propose: '',
      approve: '',
      apply: '',
    },
    boundary: {
      readOnly: true,
      writes: [],
      clock: '',
      window: '',
      version: '',
      draft: '',
      apply: '',
    },
    ...overrides,
  };
}

function proposal(overrides: Partial<ProposalRecord> = {}): ProposalRecord {
  return {
    proposalId: 'proposal:1',
    planId: 'plan:1',
    baselineRevision: 3,
    reason: '维护记忆',
    intent: null,
    commands: [
      {
        type: 'record_conclusion',
        kind: 'note',
        text: '新结论',
        scope: 'project',
        reason: '维护',
      },
    ],
    check: { blocking: 0, warning: 0, findings: [] },
    diff: { added: 0, updated: 0, removed: 0 },
    projectId: 'project:1',
    eventId: 'event:1',
    projectRevision: 4,
    proposedAt: '2026-01-01T00:00:00.000Z',
    actorId: 'agent',
    actorType: 'agent',
    status: 'proposed',
    resolution: null,
    appliedRevision: null,
    ...overrides,
  };
}

describe('项目记忆：维护窗口输入', () => {
  it('空 since 表示全部，版本空串为 null，数字原样透传', () => {
    expect(parseMemoryReviewWindow({ since: '  ', versionId: '' })).toEqual({
      ok: true,
      since: null,
      versionId: null,
    });
    expect(parseMemoryReviewWindow({ since: ' 3 ', versionId: ' version:1 ' })).toEqual({
      ok: true,
      since: 3,
      versionId: 'version:1',
    });
    expect(parseMemoryReviewWindow({ since: '0', versionId: '' })).toEqual({
      ok: true,
      since: 0,
      versionId: null,
    });
  });

  it('非整数与负数在进入 core 前给出可读错误', () => {
    for (const since of ['abc', '-1', '1.5']) {
      const parsed = parseMemoryReviewWindow({ since, versionId: '' });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.message).toContain('非负整数');
    }
  });

  it('窗口文案区分有事件与无事件', () => {
    expect(memoryReviewWindowText(review())).toBe('revision 1..7');
    expect(
      memoryReviewWindowText(
        review({ window: { sinceRevision: 5, fromRevision: null, toRevision: 7 } }),
      ),
    ).toBe('revision （无事件）..7');
  });
});

describe('项目记忆：复核摘要与截断', () => {
  it('摘要只搬运 core 的数字与文案', () => {
    const lines = memoryReviewSummaryLines(
      review({
        filter: { versionId: 'version:1', sinceRevision: 3, limit: 10 },
        window: { sinceRevision: 3, fromRevision: 4, toRevision: 7 },
      }),
    );
    expect(lines[0]).toContain('memory-review/v1');
    expect(lines[0]).toContain('revision 7');
    expect(lines[1]).toContain('revision 4..7');
    expect(lines[1]).toContain('since 3');
    expect(lines[1]).toContain('版本 version:1');
    expect(lines[1]).toContain('上限 10');
    expect(lines[2]).toContain('事件 6 条');
    expect(lines[2]).toContain('有效 1');
    expect(lines[3]).toContain('待审查 1');
    expect(lines[4]).toContain('memory-draft/v1');
    expect(lines[5]).toContain('只读');
  });

  it('未截断不给提示，截断时保留全量与上限', () => {
    expect(
      memoryReviewTruncationText({ total: 3, kept: 3, limit: 3, truncated: false }, '事件'),
    ).toBeNull();
    expect(
      memoryReviewTruncationText({ total: 120, kept: 50, limit: 50, truncated: true }, '事件明细'),
    ).toBe('事件明细已截断：共 120 条，只显示 50 条（上限 50）。');

    const lines = memoryReviewTruncationLines(
      review({
        truncation: {
          events: { total: 120, kept: 50, limit: 50, truncated: true },
          conclusions: { total: 2, kept: 2, limit: 50, truncated: false },
          assumptions: { total: 80, kept: 50, limit: 50, truncated: true },
        },
      }),
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('事件明细');
    expect(lines[1]).toContain('开放假设');
  });
});

describe('项目记忆：维护空态', () => {
  it('无事件时只描述窗口，不声称没有结论', () => {
    expect(
      memoryReviewEmptyText(
        review({ counts: { ...review().counts, events: 0 } }),
      ),
    ).toBe('当前项目还没有事件：复核窗口为空。');
    const withSince = memoryReviewEmptyText(
      review({
        counts: { ...review().counts, events: 0 },
        window: { sinceRevision: 5, fromRevision: null, toRevision: 7 },
      }),
    );
    expect(withSince).toContain('since revision 5');
    expect(withSince).toContain('结论与假设仍按当前状态展示');
    expect(
      memoryReviewEmptyText(review({ counts: { ...review().counts, events: 2 } })),
    ).toBeNull();
  });

  it('提案空态区分只读、已裁决与从未有提案', () => {
    expect(memoryProposalEmptyText({ pending: 1, memoryTotal: 1, writable: true })).toBeNull();
    expect(memoryProposalEmptyText({ pending: 0, memoryTotal: 0, writable: false })).toContain(
      '只读',
    );
    expect(memoryProposalEmptyText({ pending: 0, memoryTotal: 2, writable: true })).toContain(
      '裁决或应用',
    );
    expect(memoryProposalEmptyText({ pending: 0, memoryTotal: 0, writable: true })).toContain(
      '还没有记忆提案',
    );
  });

  it('无权限提示只读可见范围', () => {
    expect(memoryMaintenancePermissionText(true)).toBeNull();
    expect(memoryMaintenancePermissionText(false)).toContain('不能在判断台');
  });
});

describe('项目记忆：记忆提案筛选', () => {
  it('只有全部命令都是记忆命令才算记忆提案', () => {
    expect(isMemoryProposal(proposal())).toBe(true);
    expect(
      isMemoryProposal({
        commands: [
          {
            type: 'record_assumption_review',
            conclusionId: 'conclusion:1',
            status: 'confirmed',
            reason: '证据充分',
          },
        ],
      }),
    ).toBe(true);
    expect(
      isMemoryProposal({
        commands: [
          { type: 'record_conclusion', kind: 'note', text: 'x', scope: 'project' },
          { type: 'change_status', nodeId: 'item:1', to: 'in_progress' },
        ],
      }),
    ).toBe(false);
    expect(isMemoryProposal({ commands: [] })).toBe(false);
  });

  it('只保留待批提案，保持最新在前的输入顺序', () => {
    const pendingA = proposal({ proposalId: 'proposal:a', projectRevision: 5 });
    const pendingB = proposal({ proposalId: 'proposal:b', projectRevision: 4 });
    const approved = proposal({ proposalId: 'proposal:c', status: 'approved' });
    const other = proposal({
      proposalId: 'proposal:d',
      commands: [{ type: 'change_status', nodeId: 'item:1', to: 'in_progress' }],
    });
    expect(
      pendingMemoryProposals([pendingA, approved, other, pendingB]).map(
        (entry) => entry.proposalId,
      ),
    ).toEqual(['proposal:a', 'proposal:b']);
  });
});
