import { describe, expect, it } from 'vitest';
import { parseGitNameStatus, parseGitNumstat } from '../src/local.js';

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
