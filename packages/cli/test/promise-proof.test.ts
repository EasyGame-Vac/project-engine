import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 proof 的 CLI 语法（positional 与 flag 解析），防止接线漂移。
 */
describe('proof 参数', () => {
  it('版本保持 positional，--limit / --json 正确解析', () => {
    const args = parseArgv(['proof', 'V1.0', '--limit', '5', '--json']);
    expect(args.positionals).toEqual(['proof', 'V1.0']);
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('--limit= 支持内联形式；缺值 flag 保持 boolean，由处理器显式报错', () => {
    const inline = parseArgv(['proof', 'V1.0', '--limit=3']);
    expect(flagString(inline.flags, 'limit')).toBe('3');

    const missing = parseArgv(['proof', 'V1.0', '--limit']);
    expect(flagString(missing.flags, 'limit')).toBeUndefined();
    expect(missing.flags['limit']).toBe(true);
  });
});
