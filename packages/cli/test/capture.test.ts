import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 capture 的 CLI 语法（子命令定位与 flag 解析），防止接线漂移。
 */
describe('capture 参数', () => {
  it('capture：事项保持 positional，--since 与 --json 正确解析', () => {
    const args = parseArgv(['capture', '登录', '--since', '3', '--json']);
    expect(args.positionals).toEqual(['capture', '登录']);
    expect(flagString(args.flags, 'since')).toBe('3');
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagBool(args.flags, 'dry-run')).toBe(false);
  });

  it('capture propose：--from 支持空格与 = 形式，--dry-run / --json 是布尔', () => {
    const spaced = parseArgv(['capture', 'propose', '--from', 'draft.json', '--dry-run']);
    expect(spaced.positionals).toEqual(['capture', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('draft.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['capture', 'propose', '--from=draft.json', '--json']);
    expect(inline.positionals).toEqual(['capture', 'propose']);
    expect(flagString(inline.flags, 'from')).toBe('draft.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['capture', 'propose', '--from']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });
});
