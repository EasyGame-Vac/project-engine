import { describe, expect, it } from 'vitest';
import type { ChangeRecord } from '@project-engine/core';
import { commandBatchRequestSchema } from '@project-engine/schema';
import {
  CHANGE_EMPTY_TEXT,
  changeErrorText,
  changeFileText,
  changeFormError,
  changeListView,
  changeStatsText,
  groupChangesByItem,
  recordChangeCommand,
  shortCommit,
  type ChangeForm,
} from '../src/pages/changes';

const COMMIT = 'a'.repeat(40);
const RECORDED_AT = '2026-12-01T00:00:00.000Z';

function record(overrides: Partial<ChangeRecord> = {}): ChangeRecord {
  return {
    changeId: 'evt_1',
    itemId: 'item_1',
    itemName: '登录',
    commit: COMMIT,
    summary: '修复登录',
    files: [{ path: 'src/login.ts', status: 'modified', additions: 3, deletions: 1 }],
    stats: { files: 1, additions: 3, deletions: 1 },
    filesTruncated: false,
    recordedAt: RECORDED_AT,
    recordedRevision: 8,
    actor: { id: 'user_1', type: 'user' },
    ...overrides,
  };
}

function form(overrides: Partial<ChangeForm> = {}): ChangeForm {
  return { commit: COMMIT, summary: '修复登录', files: 'src/login.ts', ...overrides };
}

describe('改动展示助手', () => {
  it('commit 短标签与 CLI 一致：去空白后最多 12 位', () => {
    expect(shortCommit(COMMIT)).toBe('a'.repeat(12));
    expect(shortCommit('  abcdef1  ')).toBe('abcdef1');
    expect(shortCommit('')).toBe('');
  });

  it('统计未知时显示未知，不按 0 兜底', () => {
    const text = changeStatsText({ files: null, additions: null, deletions: null });
    expect(text).toContain('文件 未知');
    expect(text).toContain('+未知');
    expect(text).toContain('-未知');
    expect(text).not.toContain('0');
    expect(changeStatsText({ files: 2, additions: 10, deletions: 4 })).toBe('文件 2 · +10 -4');
  });

  it('文件状态缺失显示未知，文件行同时给出增删', () => {
    expect(changeFileText({ path: 'a.ts', status: null, additions: null, deletions: 2 })).toBe(
      'a.ts（未知，+未知 -2）',
    );
    expect(
      changeFileText({ path: 'b.ts', status: 'added', additions: 5, deletions: 0 }),
    ).toBe('b.ts（新增，+5 -0）');
  });

  it('按事项分组，保持输入顺序（最新在前）', () => {
    const records = [
      record({ changeId: 'c3', itemId: 'item_1' }),
      record({ changeId: 'c2', itemId: 'item_2', itemName: '注册' }),
      record({ changeId: 'c1', itemId: 'item_1', itemName: null }),
    ];
    const groups = groupChangesByItem(records);
    expect(groups.map((group) => group.itemId)).toEqual(['item_1', 'item_2']);
    expect(groups[0]?.records.map((entry) => entry.changeId)).toEqual(['c3', 'c1']);
    expect(groups[0]?.itemName).toBe('登录');
    expect(groups[1]?.itemName).toBe('注册');
  });

  it('空状态与截断提示都由输入决定', () => {
    const empty = changeListView([]);
    expect(empty.empty).toBe(true);
    expect(empty.groups).toEqual([]);
    expect(empty.truncatedNote).toBeNull();
    expect(CHANGE_EMPTY_TEXT.length).toBeGreaterThan(0);

    const truncated = changeListView([record()], 5);
    expect(truncated.empty).toBe(false);
    expect(truncated.total).toBe(5);
    expect(truncated.truncatedNote).toContain('共 5 条');
  });
});

describe('record_change 命令构造', () => {
  it('与 CLI 同口径：commit 去空白、路径规范化、只带提供的 totals', () => {
    const command = recordChangeCommand(
      'item_1',
      form({ commit: `  ${COMMIT.toUpperCase()}  `, files: ' src/a.ts \n./b.ts\n\n' }),
    );
    expect(command).toEqual({
      type: 'record_change',
      itemId: 'item_1',
      commit: COMMIT.toUpperCase(),
      summary: '修复登录',
      files: [{ path: 'src/a.ts' }, { path: 'b.ts' }],
    });
    expect(commandBatchRequestSchema.safeParse({ commands: [command] }).success).toBe(true);

    const withTotals = recordChangeCommand(
      'item_1',
      form({ totalFiles: '3', totalAdditions: '10', totalDeletions: '2' }),
    );
    expect(withTotals).toMatchObject({ totals: { files: 3, additions: 10, deletions: 2 } });
    expect(commandBatchRequestSchema.safeParse({ commands: [withTotals] }).success).toBe(true);
  });

  it('同一输入重复构造结果完全一致', () => {
    expect(recordChangeCommand('item_1', form())).toEqual(recordChangeCommand('item_1', form()));
  });

  it('非法表单直接拒绝构造命令', () => {
    expect(() => recordChangeCommand('item_1', form({ commit: 'bad' }))).toThrow('INVALID_ARGUMENT');
  });
});

describe('record_change 表单校验', () => {
  it('commit 去空白后必须是 7–64 位十六进制', () => {
    expect(changeFormError(form({ commit: '' }))).toContain('INVALID_ARGUMENT');
    expect(changeFormError(form({ commit: 'xyz' }))).toContain('commit');
    expect(changeFormError(form({ commit: 'abcdef' }))).toContain('commit');
    expect(changeFormError(form({ commit: 'a'.repeat(65) }))).toContain('commit');
    expect(changeFormError(form({ commit: 'a'.repeat(7) }))).toBeNull();
  });

  it('说明去空白后 1–2000 字', () => {
    expect(changeFormError(form({ summary: '   ' }))).toContain('改动说明');
    expect(changeFormError(form({ summary: 'x'.repeat(2001) }))).toContain('改动说明');
  });

  it('文件至少一条、必须是相对路径且不能重复', () => {
    expect(changeFormError(form({ files: '  \n ' }))).toContain('至少 1 条');
    expect(changeFormError(form({ files: '/abs.ts' }))).toContain('相对路径');
    expect(changeFormError(form({ files: 'a/../b.ts' }))).toContain('相对路径');
    expect(changeFormError(form({ files: 'a.ts\n./a.ts' }))).toContain('DUPLICATE');
  });

  it('totals 必须是非负整数，files 不得小于文件条数', () => {
    expect(changeFormError(form({ totalFiles: '-1' }))).toContain('非负整数');
    expect(changeFormError(form({ totalAdditions: 'x' }))).toContain('非负整数');
    expect(changeFormError(form({ files: 'a.ts\nb.ts', totalFiles: '1' }))).toContain('不能小于');
  });

  it('合法表单返回 null', () => {
    expect(changeFormError(form())).toBeNull();
    expect(changeFormError(form({ totalFiles: '1', totalAdditions: '3', totalDeletions: '1' }))).toBeNull();
  });
});

describe('改动错误文案', () => {
  it('服务端错误同时显示 code 与原因', () => {
    expect(
      changeErrorText(Object.assign(new Error('事项不存在'), { code: 'NODE_NOT_FOUND' })),
    ).toBe('NODE_NOT_FOUND：事项不存在');
    expect(changeErrorText(new Error('普通失败'))).toBe('普通失败');
    expect(changeErrorText('字符串失败')).toBe('字符串失败');
  });

  it('批量失败的已执行步数追加在末尾', () => {
    expect(
      changeErrorText(Object.assign(new Error('第二步失败'), { code: 'INVALID_ARGUMENT', applied: 1 })),
    ).toBe('INVALID_ARGUMENT：第二步失败（已执行 1 步）');
  });
});
