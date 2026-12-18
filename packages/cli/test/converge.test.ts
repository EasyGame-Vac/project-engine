import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 converge draft / converge propose 的 CLI 语法，防止接线漂移。
 */
describe('converge draft / propose 参数', () => {
  it('converge draft：版本保持 positional，--out 支持空格与 = 形式', () => {
    const spaced = parseArgv(['converge', 'draft', 'V1.0', '--out', 'draft.json']);
    expect(spaced.positionals).toEqual(['converge', 'draft', 'V1.0']);
    expect(flagString(spaced.flags, 'out')).toBe('draft.json');

    const inline = parseArgv(['converge', 'draft', 'V1.0', '--out=draft.json']);
    expect(flagString(inline.flags, 'out')).toBe('draft.json');
  });

  it('converge propose：--from / --dry-run / --json 正确解析', () => {
    const args = parseArgv([
      'converge',
      'propose',
      '--from',
      'draft.json',
      '--dry-run',
      '--json',
    ]);
    expect(args.positionals).toEqual(['converge', 'propose']);
    expect(flagString(args.flags, 'from')).toBe('draft.json');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['converge', 'propose', '--from']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
    expect(args.flags['from']).toBe(true);

    const out = parseArgv(['converge', 'draft', 'V1.0', '--out']);
    expect(flagString(out.flags, 'out')).toBeUndefined();
    expect(out.flags['out']).toBe(true);
  });
});
