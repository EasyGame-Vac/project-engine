import { describe, expect, it } from 'vitest';
import { flagBool, flagNumber, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 cover 的 CLI 语法（子命令定位、版本 positional 与 flag 解析），防止接线漂移。
 */
describe('cover 参数', () => {
  it('cover：版本保持 positional，--json 正确解析', () => {
    const args = parseArgv(['cover', 'V0.1', '--json']);
    expect(args.positionals).toEqual(['cover', 'V0.1']);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagString(args.flags, 'version')).toBeUndefined();
  });

  it('cover：没有版本时 positionals 只有命令本身，处理器据此报用法', () => {
    const args = parseArgv(['cover']);
    expect(args.positionals).toEqual(['cover']);
    expect(flagBool(args.flags, 'json')).toBe(false);
  });

  it('cover context：版本在子命令后保持 positional，--limit / --json 正确解析', () => {
    const args = parseArgv(['cover', 'context', 'V0.1', '--limit', '5', '--json']);
    expect(args.positionals).toEqual(['cover', 'context', 'V0.1']);
    expect(flagNumber(args.flags, 'limit')).toBe(5);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('cover propose：--from 支持空格与 = 形式，--dry-run / --json 是布尔', () => {
    const spaced = parseArgv(['cover', 'propose', '--from', 'draft.json', '--dry-run']);
    expect(spaced.positionals).toEqual(['cover', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('draft.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['cover', 'propose', '--from=draft.json', '--json']);
    expect(inline.positionals).toEqual(['cover', 'propose']);
    expect(flagString(inline.flags, 'from')).toBe('draft.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['cover', 'propose', '--from']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });
});
