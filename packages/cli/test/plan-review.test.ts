import { describe, expect, it } from 'vitest';
import { flagBool, flagNumber, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 `plan review` 的 CLI 语法，防止接线漂移。
 */
describe('plan review 参数', () => {
  it('版本保持 positional，--limit 支持空格与 = 形式，--json 正确解析', () => {
    const spaced = parseArgv(['plan', 'review', 'V1.0', '--limit', '5', '--json']);
    expect(spaced.positionals).toEqual(['plan', 'review', 'V1.0']);
    expect(flagNumber(spaced.flags, 'limit')).toBe(5);
    expect(flagBool(spaced.flags, 'json')).toBe(true);

    const inline = parseArgv(['plan', 'review', 'V1.0', '--limit=3']);
    expect(inline.positionals).toEqual(['plan', 'review', 'V1.0']);
    expect(flagNumber(inline.flags, 'limit')).toBe(3);
    expect(flagBool(inline.flags, 'json')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['plan', 'review', 'V1.0', '--limit']);
    expect(flagNumber(args.flags, 'limit')).toBeUndefined();
    expect(args.flags['limit']).toBe(true);
  });
});
