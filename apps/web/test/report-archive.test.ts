import { describe, expect, it } from 'vitest';
import {
  REPORT_SCHEMA_VERSION,
  type ReportItemRef,
  type ReportRiskRef,
  type ReportSnapshot,
} from '@project-engine/core';
import {
  REPORT_ARCHIVE_SCHEMA_VERSION,
  ReportArchiveError,
  compareReportWithPrevious,
  getBrowserReportStorage,
  loadReportArchive,
  previousReportEntry,
  reportArchiveStorageKey,
  reportSnapshotToMarkdown,
  saveReportSnapshot,
  type ReportArchiveEntry,
  type ReportArchiveStorage,
} from '../src/lib/report-archive';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-08T00:00:00.000Z';
const T2 = '2026-12-15T00:00:00.000Z';

class MemoryStorage implements ReportArchiveStorage {
  private data = new Map<string, string>();
  readError: unknown;
  writeError: unknown;
  /** 模拟配额：条目数超过该值时写入抛 QuotaExceededError。 */
  maxEntriesPerWrite: number | null = null;

  getItem(key: string): string | null {
    if (this.readError !== undefined) throw this.readError;
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.writeError !== undefined) throw this.writeError;
    if (this.maxEntriesPerWrite !== null) {
      const parsed = JSON.parse(value) as { entries: unknown[] };
      if (parsed.entries.length > this.maxEntriesPerWrite) {
        const error = new Error('quota exceeded');
        error.name = 'QuotaExceededError';
        throw error;
      }
    }
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  raw(key: string): string | null {
    return this.data.get(key) ?? null;
  }
}

function item(id: string, name: string, progress = 1): ReportItemRef {
  return {
    id,
    name,
    type: 'task',
    status: 'completed',
    owner: null,
    weight: 1,
    sortOrder: 1,
    progress,
    blocked: false,
    completedAt: '2026-12-01',
  };
}

function risk(id: string, name: string): ReportRiskRef {
  return {
    id,
    name,
    goal: '',
    status: 'in_progress',
    severity: 'high',
    owner: null,
    mitigation: '准备降级方案',
    evidenceCount: 2,
  };
}

function snapshot(
  revision: number,
  options: {
    projectId?: string;
    versionId?: string | null;
    progress?: number | null;
    completed?: ReportItemRef[];
    inProgress?: ReportItemRef[];
    blocked?: ReportItemRef[];
    unknown?: ReportItemRef[];
    openRisks?: ReportRiskRef[];
    severeDefects?: ReportItemRef[];
  } = {},
): ReportSnapshot {
  const completed = options.completed ?? [];
  const inProgress = options.inProgress ?? [];
  const blocked = options.blocked ?? [];
  const unknown = options.unknown ?? [];
  const openRisks = options.openRisks ?? [];
  const severeDefects = options.severeDefects ?? [];
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: T0,
    projectId: options.projectId ?? 'project-1',
    projectName: '演示项目',
    revision,
    period: { fromRevision: 0, toRevision: revision },
    scope: { versionId: options.versionId ?? null },
    progress: {
      value: options.progress === undefined ? 0.5 : options.progress,
      strategyVersion: 'test/v1',
    },
    counts: {
      completed: completed.length,
      inProgress: inProgress.length,
      blocked: blocked.length,
      unknown: unknown.length,
      openRisks: openRisks.length,
      severeDefects: severeDefects.length,
    },
    completed,
    inProgress,
    blocked,
    unknown,
    openRisks,
    severeDefects: severeDefects.map((entry) => ({ ...entry, severity: '严重' })),
    qualityGate: {
      passed: severeDefects.length === 0,
      openSevereDefectCount: severeDefects.length,
    },
  };
}

function expectArchiveError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ReportArchiveError);
    expect((error as ReportArchiveError).code).toBe(code);
    return;
  }
  throw new Error(`没有抛出预期的 ArchiveError(${code})`);
}

describe('汇报档案 localStorage 逻辑', () => {
  it('保存后按 revision 倒序读取，并且只写项目隔离 key', () => {
    const storage = new MemoryStorage();
    const first = saveReportSnapshot(storage, snapshot(1), {
      label: 'W1',
      savedAt: T0,
    });
    saveReportSnapshot(storage, snapshot(2), { label: 'W2', savedAt: T1 });

    expect(first.overwritten).toBe(false);
    expect(storage.raw(reportArchiveStorageKey('project-1'))).not.toBeNull();
    expect(loadReportArchive(storage, 'project-1').map((entry) => entry.snapshot.revision)).toEqual([
      2, 1,
    ]);
    expect(loadReportArchive(storage, 'project-2')).toEqual([]);
  });

  it('同范围同标签覆盖；不同范围或不同标签保留', () => {
    const storage = new MemoryStorage();
    saveReportSnapshot(storage, snapshot(1), { label: 'W1', savedAt: T0 });
    const overwritten = saveReportSnapshot(storage, snapshot(2), { label: 'W1', savedAt: T1 });

    expect(overwritten.overwritten).toBe(true);
    expect(overwritten.entries).toHaveLength(1);
    expect(overwritten.entries[0]!.snapshot.revision).toBe(2);
    expect(overwritten.entries[0]!.savedAt).toBe(T1);

    saveReportSnapshot(storage, snapshot(2, { versionId: 'version-1' }), {
      label: 'W1',
      savedAt: T1,
    });
    saveReportSnapshot(storage, snapshot(2), { label: '专项汇报', savedAt: T2 });

    const entries = loadReportArchive(storage, 'project-1');
    expect(entries).toHaveLength(3);
    expect(entries.filter((entry) => entry.label === 'W1')).toHaveLength(2);
    expect(entries.map((entry) => entry.snapshot.scope.versionId).sort()).toEqual([
      null,
      null,
      'version-1',
    ]);
  });

  it('超过条数上限时丢弃最旧存档，并返回清理数量', () => {
    const storage = new MemoryStorage();
    saveReportSnapshot(storage, snapshot(1), { label: 'W1', savedAt: T0, maxEntries: 2 });
    saveReportSnapshot(storage, snapshot(2), { label: 'W2', savedAt: T1, maxEntries: 2 });
    const result = saveReportSnapshot(storage, snapshot(3), {
      label: 'W3',
      savedAt: T2,
      maxEntries: 2,
    });

    expect(result.pruned).toBe(1);
    expect(result.entries.map((entry) => entry.snapshot.revision)).toEqual([3, 2]);
  });

  it('配额不足时降级清理旧存档；连一条都写不进则显式抛错', () => {
    const storage = new MemoryStorage();
    saveReportSnapshot(storage, snapshot(1), { label: 'W1', savedAt: T0 });
    storage.maxEntriesPerWrite = 1;
    const degraded = saveReportSnapshot(storage, snapshot(2), { label: 'W2', savedAt: T1 });

    expect(degraded.pruned).toBe(1);
    expect(degraded.entries.map((entry) => entry.snapshot.revision)).toEqual([2]);

    const full = new MemoryStorage();
    full.maxEntriesPerWrite = 0;
    expectArchiveError(
      () => saveReportSnapshot(full, snapshot(1), { label: 'W1', savedAt: T0 }),
      'QUOTA_EXCEEDED',
    );
  });

  it('读取损坏、协议不兼容、存储禁用与非法标签都 Fail Fast', () => {
    const corrupted = new MemoryStorage();
    corrupted.setItem(reportArchiveStorageKey('project-1'), '{not json');
    expectArchiveError(() => loadReportArchive(corrupted, 'project-1'), 'CORRUPTED_ARCHIVE');

    const legacy = new MemoryStorage();
    legacy.setItem(
      reportArchiveStorageKey('project-1'),
      JSON.stringify({
        archiveVersion: REPORT_ARCHIVE_SCHEMA_VERSION,
        projectId: 'project-1',
        entries: [
          {
            archiveVersion: REPORT_ARCHIVE_SCHEMA_VERSION,
            label: 'W1',
            savedAt: T0,
            snapshot: { ...snapshot(1), schemaVersion: 'report/v0' },
          },
        ],
      }),
    );
    expectArchiveError(() => loadReportArchive(legacy, 'project-1'), 'INVALID_SNAPSHOT');

    const unreadable = new MemoryStorage();
    unreadable.readError = new Error('SecurityError');
    expectArchiveError(() => loadReportArchive(unreadable, 'project-1'), 'STORAGE_READ_FAILED');

    const unwritable = new MemoryStorage();
    unwritable.writeError = new Error('SecurityError');
    expectArchiveError(
      () => saveReportSnapshot(unwritable, snapshot(1), { label: 'W1', savedAt: T0 }),
      'STORAGE_WRITE_FAILED',
    );

    expectArchiveError(
      () => saveReportSnapshot(new MemoryStorage(), snapshot(1), { label: 'x'.repeat(81) }),
      'INVALID_LABEL',
    );
    expectArchiveError(
      () => saveReportSnapshot(new MemoryStorage(), snapshot(1), { maxEntries: 0 }),
      'INVALID_ARGUMENT',
    );
  });

  it('浏览器 localStorage 被隐私模式禁用时返回可见错误', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('access denied');
      },
    });
    try {
      expectArchiveError(() => getBrowserReportStorage(), 'STORAGE_UNAVAILABLE');
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });
});

describe('上一周期与 Markdown 导出', () => {
  it('上一周期只取同范围、revision 严格小于当前的最大者', () => {
    const entries = [
      saveEntry(snapshot(3), 'r3', T2),
      saveEntry(snapshot(1), 'r1', T0),
      saveEntry(snapshot(2, { versionId: 'version-1' }), 'v2', T1),
      saveEntry(snapshot(2), 'r2', T1),
    ];

    expect(previousReportEntry(entries, snapshot(4))?.snapshot.revision).toBe(3);
    expect(previousReportEntry(entries, snapshot(1))).toBeNull();
    expect(
      previousReportEntry(entries, snapshot(4, { versionId: 'version-1' }))?.snapshot.revision,
    ).toBe(2);
  });

  it('与上一周期对比时复用 core 的 diff，缺少上期返回 null', () => {
    const storage = new MemoryStorage();
    saveReportSnapshot(storage, snapshot(1), { label: 'W1', savedAt: T0 });
    const before = loadReportArchive(storage, 'project-1');
    const current = snapshot(2, { completed: [item('task-1', '完成任务一')] });
    const comparison = compareReportWithPrevious(current, before);

    expect(comparison?.previous.snapshot.revision).toBe(1);
    expect(comparison?.diff.period).toEqual({ fromRevision: 1, toRevision: 2 });
    expect(comparison?.diff.completed.added.map((entry) => entry.id)).toEqual(['task-1']);
    expect(compareReportWithPrevious(snapshot(1), [])).toBeNull();
  });

  it('导出 Markdown 包含快照与可选的上期对比', () => {
    const before = snapshot(1, { progress: 0.4 });
    const after = snapshot(2, {
      progress: 0.5,
      completed: [item('task-1', '完成任务一')],
      inProgress: [item('task-2', '进行中的任务', 0.4)],
      openRisks: [risk('risk-1', '依赖不可用')],
      severeDefects: [item('defect-1', '严重缺陷一', null)],
    });
    const diff = compareReportWithPrevious(after, [saveEntry(before, 'W1', T0)])?.diff;
    const markdown = reportSnapshotToMarkdown(after, diff);

    expect(markdown).toContain('# 演示项目 汇报');
    expect(markdown).toContain('- 周期：r0 → r2');
    expect(markdown).toContain('## 本期完成（1）');
    expect(markdown).toContain('- 完成任务一');
    expect(markdown).toContain('## 进行中（1）');
    expect(markdown).toContain('- 进行中的任务 · 40%');
    expect(markdown).toContain('## 开放风险（1）');
    expect(markdown).toContain('[high] 依赖不可用 · 应对：准备降级方案');
    expect(markdown).toContain('## 严重缺陷（1）');
    expect(markdown).toContain('## 与上一周期对比（r1 → r2）');
    expect(markdown).toContain('完成度：40% → 50%（+10 个百分点）');
    expect(markdown).toContain('| 本期完成 | 0 | 1 | +1 |');

    expect(reportSnapshotToMarkdown(after)).not.toContain('## 与上一周期对比');
  });
});

function saveEntry(
  value: ReportSnapshot,
  label: string,
  savedAt: string,
): ReportArchiveEntry {
  return {
    archiveVersion: REPORT_ARCHIVE_SCHEMA_VERSION,
    label,
    savedAt,
    snapshot: value,
  };
}
