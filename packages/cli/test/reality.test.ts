import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 reality context / propose 的 CLI 语法，防止接线漂移。
 */
describe('reality context / propose 参数', () => {
  it('reality context：版本保持 positional，--limit 与 --json 正确解析', () => {
    const args = parseArgv(['reality', 'context', 'V1.0', '--limit', '5', '--json']);
    expect(args.positionals).toEqual(['reality', 'context', 'V1.0']);
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagBool(args.flags, 'dry-run')).toBe(false);
  });

  it('reality propose：--from 支持空格与 = 形式，--dry-run 是布尔', () => {
    const spaced = parseArgv(['reality', 'propose', '--from', 'draft.json', '--dry-run']);
    expect(spaced.positionals).toEqual(['reality', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('draft.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['reality', 'propose', '--from=draft.json', '--json']);
    expect(inline.positionals).toEqual(['reality', 'propose']);
    expect(flagString(inline.flags, 'from')).toBe('draft.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['reality', 'propose', '--from']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });
});
