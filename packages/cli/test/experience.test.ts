import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 experience 的 CLI 语法（子命令定位与 flag 解析），防止接线漂移。
 */
describe('experience 参数', () => {
  it('experience：版本保持 positional，--json 正确解析', () => {
    const args = parseArgv(['experience', 'V1.0', '--json']);
    expect(args.positionals).toEqual(['experience', 'V1.0']);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagBool(args.flags, 'dry-run')).toBe(false);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });

  it('experience propose：--from 支持空格与 = 形式，--dry-run / --json 是布尔', () => {
    const spaced = parseArgv([
      'experience',
      'propose',
      '--from',
      'draft.json',
      '--dry-run',
    ]);
    expect(spaced.positionals).toEqual(['experience', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('draft.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['experience', 'propose', '--from=draft.json', '--json']);
    expect(inline.positionals).toEqual(['experience', 'propose']);
    expect(flagString(inline.flags, 'from')).toBe('draft.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['experience', 'propose', '--from']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });
});
