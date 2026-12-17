import { describe, expect, it } from 'vitest';
import { flagBool, flagNumber, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定新命令的 CLI 语法（子命令定位与 flag 解析），防止接线漂移。
 */
describe('memory review / propose 参数', () => {
  it('memory review：子命令保持 positional，since / version / limit / json 正确解析', () => {
    const args = parseArgv([
      'memory',
      'review',
      '--since',
      '3',
      '--version',
      'V1.0',
      '--limit',
      '10',
      '--json',
    ]);
    expect(args.positionals).toEqual(['memory', 'review']);
    expect(flagNumber(args.flags, 'since')).toBe(3);
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagNumber(args.flags, 'limit')).toBe(10);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('memory propose：--from 支持空格与 = 形式，--dry-run 是布尔', () => {
    const spaced = parseArgv(['memory', 'propose', '--from', 'draft.json', '--dry-run']);
    expect(spaced.positionals).toEqual(['memory', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('draft.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['memory', 'propose', '--from=draft.json', '--json']);
    expect(flagString(inline.flags, 'from')).toBe('draft.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['memory', 'review', '--since', '--limit']);
    expect(flagString(args.flags, 'since')).toBeUndefined();
    expect(flagNumber(args.flags, 'since')).toBeUndefined();
    expect(flagString(args.flags, 'limit')).toBeUndefined();
  });
});
