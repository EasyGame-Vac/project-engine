import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseGitNameStatus, parseGitNumstat, readGitDiff, readGitDiffs } from '../src/local.js';

describe('git 改动解析（固定输出）', () => {
  it('name-status：状态映射、重命名取新路径、删除', () => {
    const output =
      'M\0src/a.ts\0A\0src/b.ts\0D\0src/c.ts\0R057\0old.ts\0new.ts\0C100\0copy-src.ts\0copy-dst.ts\0';
    expect(parseGitNameStatus(output)).toEqual([
      { status: 'modified', path: 'src/a.ts' },
      { status: 'added', path: 'src/b.ts' },
      { status: 'deleted', path: 'src/c.ts' },
      { status: 'renamed', path: 'new.ts' },
      { status: 'added', path: 'copy-dst.ts' },
    ]);
  });

  it('numstat：二进制为 null，重命名只取行列并跳过路径字段', () => {
    const output = ['3\t1\tsrc/a.ts', '-\t-\tassets/logo.png', '1\t0\t', 'old.ts', 'new.ts', ''].join('\0');
    expect(parseGitNumstat(output)).toEqual([
      { additions: 3, deletions: 1 },
      { additions: null, deletions: null },
      { additions: 1, deletions: 0 },
    ]);
  });
});

describe('diff 工件读取', () => {
  it('根路径不存在时返回显式不可用原因，不抛错；总量预算不隐藏条目', () => {
    const root = join(tmpdir(), 'rdhub-audit-diff-does-not-exist');
    const artifact = readGitDiff(root, 'abcdef1');
    expect('unavailable' in artifact).toBe(true);
    if ('unavailable' in artifact) expect(artifact.unavailable).toContain('本地路径不存在');

    const artifacts = readGitDiffs(root, ['abcdef1', 'abcdef2'], {
      commitLimit: 5,
      totalLimit: 8,
    });
    expect(Object.keys(artifacts)).toEqual(['abcdef1', 'abcdef2']);
    for (const value of Object.values(artifacts)) {
      expect('unavailable' in value).toBe(true);
    }
  });
});
