import { describe, expect, it } from 'vitest';
import {
  CHANGE_FILE_LIMIT,
  CHANGE_SCHEMA_VERSION,
  CHANGE_SUMMARY_LIMIT,
  changeOfEvent,
  changesForItem,
  normalizeChangePath,
  normalizeRecordedChange,
  projectChanges,
  type DomainEvent,
  type ProjectState,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

type Service = ReturnType<typeof makeService>;

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);

function record(
  svc: Service,
  itemId: string,
  overrides: Partial<{
    commit: string;
    summary: string;
    files: Array<{
      path: string;
      status?: 'added' | 'modified' | 'deleted' | 'renamed';
      additions?: number | null;
      deletions?: number | null;
    }>;
    totals: { files?: number; additions?: number; deletions?: number };
  }> = {},
): DomainEvent[] {
  return svc.dispatch({
    type: 'record_change',
    itemId,
    commit: COMMIT_A,
    summary: '初次改动',
    files: [{ path: 'src/a.ts' }],
    ...overrides,
  });
}

function legacyEvent(
  svc: Service,
  eventId: string,
  payload: Record<string, unknown>,
  overrides: Partial<DomainEvent> = {},
): DomainEvent {
  return {
    eventId,
    projectId: svc.state.project.id,
    nodeId: null,
    actorId: 'legacy-user',
    actorType: 'user',
    type: 'change.recorded',
    projectRevision: svc.revision + 1,
    occurredAt: '2026-12-01T00:00:00.000Z',
    payload,
    correlationId: null,
    reason: null,
    ...overrides,
  };
}

function stateWith(svc: Service, ...events: DomainEvent[]): ProjectState {
  return { ...svc.state, events: [...svc.state.events, ...events] };
}

describe('改动记录 change/v1', () => {
  it('协议版本与上限固定', () => {
    expect(CHANGE_SCHEMA_VERSION).toBe('change/v1');
    expect(CHANGE_FILE_LIMIT).toBe(200);
    expect(CHANGE_SUMMARY_LIMIT).toBe(2000);
  });

  it('record_change 只追加一条 change.recorded：revision +1，事项状态、进度、验收条件与证据不变', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '改动事项', {
      status: 'in_progress',
    });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '测试通过' });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({ type: 'submit_evidence', nodeId: item, uri: 'repo://a.ts', criterionIds: [criterionId] });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.4 });

    const beforeItem = JSON.stringify(svc.state.items[item]);
    const beforeRevision = svc.revision;
    const beforeEvents = svc.state.events.length;

    const events = record(svc, item, {
      commit: `  ${COMMIT_A.toUpperCase()}  `,
      summary: '  修复订单校验  ',
      files: [{ path: './src//order.ts', additions: 3, deletions: 1 }],
    });

    expect(svc.revision).toBe(beforeRevision + 1);
    expect(svc.state.events.length).toBe(beforeEvents + 1);
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.type).toBe('change.recorded');
    expect(event.nodeId).toBe(item);
    expect(event.reason).toBe('修复订单校验');
    expect(event.payload).toMatchObject({
      itemId: item,
      itemName: '改动事项',
      commit: COMMIT_A,
      summary: '修复订单校验',
      files: [{ path: 'src/order.ts', status: 'modified', additions: 3, deletions: 1 }],
      stats: { files: 1, additions: 3, deletions: 1 },
      filesTruncated: false,
    });
    expect(typeof event.payload['changeId']).toBe('string');

    // 事项本身完全不动：状态 / 进度 / 验收条件 / 证据。
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);
    expect(svc.state.items[item]!.status).toBe('in_progress');
    expect(svc.state.items[item]!.measuredProgress).toBe(0.4);
    expect(svc.state.items[item]!.criteria).toHaveLength(1);
    expect(svc.state.items[item]!.evidence).toHaveLength(1);

    const [change] = projectChanges(svc.state);
    expect(change).toMatchObject({
      changeId: event.eventId,
      itemId: item,
      itemName: '改动事项',
      commit: COMMIT_A,
      summary: '修复订单校验',
      recordedAt: event.occurredAt,
      recordedRevision: beforeRevision + 1,
      actor: { id: 'tester', type: 'user' },
    });
  });

  it('投影稳定且最新在前；changesForItem 只返回指定事项', () => {
    const svc = makeService();
    const itemA = addNode(svc, svc.state.project.rootId, '事项 A');
    const itemB = addNode(svc, svc.state.project.rootId, '事项 B');
    record(svc, itemA, { commit: COMMIT_A, summary: 'A 第一次' });
    record(svc, itemB, { commit: COMMIT_B, summary: 'B 第一次' });
    record(svc, itemA, { commit: 'c'.repeat(40), summary: 'A 第二次' });

    const before = JSON.stringify(svc.state);
    const first = projectChanges(svc.state);
    const second = projectChanges(svc.state);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(first.map((entry) => entry.summary)).toEqual(['A 第二次', 'B 第一次', 'A 第一次']);
    const revisions = first.map((entry) => entry.recordedRevision);
    expect([...revisions].sort((a, b) => b - a)).toEqual(revisions);

    const forA = changesForItem(svc.state, itemA);
    expect(forA.map((entry) => entry.summary)).toEqual(['A 第二次', 'A 第一次']);
    expect(forA.every((entry) => entry.itemId === itemA)).toBe(true);
    expect(changesForItem(svc.state, 'missing-item')).toEqual([]);
  });

  it('坏 payload 跳过而不抛错；字段级错误降级为 null / 空', () => {
    const svc = makeService();
    const state = stateWith(
      svc,
      legacyEvent(svc, 'bad-empty', {}),
      legacyEvent(svc, 'bad-commit', { itemId: 'item-x', commit: 'not-a-sha' }),
      legacyEvent(svc, 'other-project', { itemId: 'item-x', commit: 'abcdef1' }, {
        projectId: 'other-project',
      }),
      legacyEvent(svc, 'partial', {
        itemId: 'item-x',
        commit: 'ABCDEF1',
        itemName: 7,
        summary: 42,
        files: 'oops',
        stats: { files: -1, additions: 'x', deletions: 1.5 },
      }),
      legacyEvent(svc, 'big', {
        itemId: 'item-y',
        commit: 'abcdef2',
        summary: '大改动',
        files: Array.from({ length: CHANGE_FILE_LIMIT + 50 }, (_, index) => ({
          path: `f${index}.ts`,
          status: 'added',
          additions: 1,
        })),
      }),
    );

    const records = projectChanges(state);
    const ids = records.map((entry) => entry.changeId);
    expect(ids).not.toContain('bad-empty');
    expect(ids).not.toContain('bad-commit');
    expect(ids).not.toContain('other-project');

    const partial = records.find((entry) => entry.changeId === 'partial');
    expect(partial).toMatchObject({
      itemId: 'item-x',
      commit: 'abcdef1',
      itemName: null,
      summary: '',
      files: [],
      stats: { files: null, additions: null, deletions: null },
      filesTruncated: false,
    });

    const big = records.find((entry) => entry.changeId === 'big');
    expect(big?.files).toHaveLength(CHANGE_FILE_LIMIT);
    expect(big?.filesTruncated).toBe(true);
    expect(big?.files[0]).toEqual({
      path: 'f0.ts',
      status: 'added',
      additions: 1,
      deletions: null,
    });

    // 非本类型事件不参与投影。
    expect(changeOfEvent({ ...legacyEvent(svc, 'other-type', {}), type: 'item.updated' })).toBeNull();
  });

  it('totals：未给时由文件清单求和，files 更大时标记截断', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '汇总事项');

    record(svc, item, {
      files: [
        { path: 'a.ts', additions: 3, deletions: 1 },
        { path: 'b.ts', additions: 2, deletions: 4 },
      ],
    });
    expect(projectChanges(svc.state)[0]?.stats).toEqual({
      files: 2,
      additions: 5,
      deletions: 5,
    });

    record(svc, item, {
      commit: COMMIT_B,
      files: [{ path: 'c.ts', additions: 1 }],
      totals: { files: 10, additions: 100, deletions: 50 },
    });
    const latest = projectChanges(svc.state)[0]!;
    expect(latest.stats).toEqual({ files: 10, additions: 100, deletions: 50 });
    expect(latest.filesTruncated).toBe(true);

    // 有未知项且没有 totals 时保持 null，不把未知当 0。
    record(svc, item, { commit: 'd'.repeat(40), files: [{ path: 'd.ts' }] });
    expect(projectChanges(svc.state)[0]?.stats).toEqual({
      files: 1,
      additions: null,
      deletions: null,
    });
  });

  it('超过上限：按路径稳定排序截断，总数与全量统计保留，filesTruncated 为 true', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '截断事项');
    const count = CHANGE_FILE_LIMIT + 5;
    const files = Array.from({ length: count }, (_, index) => ({
      path: `f${String(count - index - 1).padStart(3, '0')}.ts`,
      additions: 1,
      deletions: 2,
    }));

    // 同一批文件换顺序，结果完全一致：截断稳定，统计不变。
    const normalized = normalizeRecordedChange({
      commit: COMMIT_A,
      summary: '大改动',
      files,
    });
    const reordered = normalizeRecordedChange({
      commit: COMMIT_A,
      summary: '大改动',
      files: [...files].reverse(),
    });
    expect(reordered).toEqual(normalized);
    expect(normalized.files).toHaveLength(CHANGE_FILE_LIMIT);
    expect(normalized.filesTruncated).toBe(true);
    expect(normalized.stats).toEqual({
      files: count,
      additions: count,
      deletions: count * 2,
    });
    expect(normalized.files[0]?.path).toBe('f000.ts');
    expect(normalized.files.at(-1)?.path).toBe(
      `f${String(CHANGE_FILE_LIMIT - 1).padStart(3, '0')}.ts`,
    );

    record(svc, item, { files });
    const latest = projectChanges(svc.state)[0]!;
    expect(latest.files).toHaveLength(CHANGE_FILE_LIMIT);
    expect(latest.filesTruncated).toBe(true);
    expect(latest.stats).toEqual({ files: count, additions: count, deletions: count * 2 });
  });

  it('二进制 / 无行数文件：增删为 null，总计也为 null', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '二进制事项');
    record(svc, item, {
      files: [
        { path: 'assets/logo.png', additions: null, deletions: null },
        { path: 'src/a.ts', additions: 3, deletions: 1 },
      ],
    });
    const latest = projectChanges(svc.state)[0]!;
    expect(latest.files).toEqual([
      { path: 'assets/logo.png', status: 'modified', additions: null, deletions: null },
      { path: 'src/a.ts', status: 'modified', additions: 3, deletions: 1 },
    ]);
    expect(latest.stats).toEqual({ files: 2, additions: null, deletions: null });
  });

  it('重命名：保留 renamed 状态，路径规范化，只记一条', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '重命名事项');
    record(svc, item, {
      files: [{ path: './src/新 名称.ts', status: 'renamed', additions: 0, deletions: 0 }],
    });
    const [latest] = projectChanges(svc.state);
    expect(latest?.files).toEqual([
      { path: 'src/新 名称.ts', status: 'renamed', additions: 0, deletions: 0 },
    ]);
    expect(latest?.stats).toEqual({ files: 1, additions: 0, deletions: 0 });
  });

  it('路径规范化：统一分隔符、去掉 . 与空段；绝对路径与 .. 拒绝', () => {
    expect(normalizeChangePath('./src//a.ts')).toBe('src/a.ts');
    expect(normalizeChangePath('src\\nested\\b.ts ')).toBe('src/nested/b.ts');
    expect(normalizeChangePath('a/./b/../c')).toBeNull();
    expect(normalizeChangePath('/etc/passwd')).toBeNull();
    expect(normalizeChangePath('C:/tmp/a.ts')).toBeNull();
    expect(normalizeChangePath('   ')).toBeNull();
    expect(normalizeChangePath('.')).toBeNull();
  });

  it('非法输入 fail fast，且都不落库', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '校验事项');
    const files = [{ path: 'a.ts' }];

    const cases: Array<{ code: string; run: () => unknown }> = [
      {
        code: 'NODE_NOT_FOUND',
        run: () => record(svc, 'missing-item'),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () => record(svc, item, { commit: 'abc' }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () => record(svc, item, { commit: 'g'.repeat(8) }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () => record(svc, item, { summary: '   ' }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () => record(svc, item, { summary: 'x'.repeat(CHANGE_SUMMARY_LIMIT + 1) }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () => record(svc, item, { files: [] }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () =>
          record(svc, item, {
            files: Array.from({ length: CHANGE_FILE_LIMIT + 1 }, (_, index) => ({
              path: `f${index}.ts`,
            })),
            totals: { files: CHANGE_FILE_LIMIT },
          }),
      },
      {
        code: 'DUPLICATE',
        run: () => record(svc, item, { files: [{ path: 'a/./b.ts' }, { path: 'a/b.ts' }] }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () => record(svc, item, { files: [{ path: '/etc/passwd' }] }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () => record(svc, item, { files: [{ path: 'a/../b.ts' }] }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () =>
          record(svc, item, {
            files: [{ path: 'a.ts' }, { path: 'b.ts' }],
            totals: { files: 1 },
          }),
      },
      {
        code: 'INVALID_ARGUMENT',
        run: () => record(svc, item, { files: [{ path: 'a.ts', additions: -1 }] }),
      },
    ];

    for (const entry of cases) {
      const revision = svc.revision;
      const events = svc.state.events.length;
      const error = catchDomainError(entry.run);
      expect(error.code, error.message).toBe(entry.code);
      expect(svc.revision).toBe(revision);
      expect(svc.state.events.length).toBe(events);
      expect(projectChanges(svc.state)).toEqual([]);
    }

    // 已删除事项与重复 commit 也拒绝。
    record(svc, item, { commit: COMMIT_A, files });
    const duplicate = catchDomainError(() => record(svc, item, { commit: `  ${COMMIT_A.toUpperCase()}  `, files }));
    expect(duplicate.code).toBe('CHANGE_ALREADY_RECORDED');
    expect(projectChanges(svc.state)).toHaveLength(1);

    // 同一 commit 记到另一个事项是允许的。
    const other = addNode(svc, svc.state.project.rootId, '另一事项');
    record(svc, other, { commit: COMMIT_A });
    expect(projectChanges(svc.state)).toHaveLength(2);

    svc.dispatch({ type: 'delete_node', nodeId: other });
    const deleted = catchDomainError(() => record(svc, other, { commit: COMMIT_B }));
    expect(deleted.code).toBe('NODE_NOT_FOUND');
  });
});
