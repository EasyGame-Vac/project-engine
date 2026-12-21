import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：案件行为在 core 测试里端到端覆盖。
 * 这里只锁定 case 的 CLI 语法，防止接线漂移。
 */
describe('case 参数', () => {
  it('case：可选提案目标 + --version / --json 正确解析', () => {
    const args = parseArgv(['case', 'proposal-1', '--version', 'V1.0', '--json']);
    expect(args.positionals).toEqual(['case', 'proposal-1']);
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('不带目标：只剩 case 本身', () => {
    const args = parseArgv(['case']);
    expect(args.positionals).toEqual(['case']);
    expect(flagString(args.flags, 'version')).toBeUndefined();
    expect(flagBool(args.flags, 'json')).toBe(false);
  });

  it('支持 --key=value 形式', () => {
    const args = parseArgv(['case', '--version=V1.0', '--json=true']);
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['case', '--version']);
    expect(flagString(args.flags, 'version')).toBeUndefined();
    expect(args.flags['version']).toBe(true);
  });

  it('case apply：可选目标 + --option / --reason / --dry-run / --json', () => {
    const args = parseArgv([
      'case',
      'apply',
      'proposal-1',
      '--option',
      'approve',
      '--reason',
      '同意',
      '--dry-run',
      '--json',
    ]);
    expect(args.positionals).toEqual(['case', 'apply', 'proposal-1']);
    expect(flagString(args.flags, 'option')).toBe('approve');
    expect(flagString(args.flags, 'reason')).toBe('同意');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('case <目标> apply：同一组 flag，目标在 apply 之前', () => {
    const args = parseArgv(['case', 'proposal-1', 'apply', '--option', 'apply']);
    expect(args.positionals).toEqual(['case', 'proposal-1', 'apply']);
    expect(flagString(args.flags, 'option')).toBe('apply');
  });

  it('--narrative：可选叙事文件路径；缺值时保持 boolean 由处理器报错', () => {
    const args = parseArgv(['case', 'proposal-1', '--narrative', 'narrative.json']);
    expect(args.positionals).toEqual(['case', 'proposal-1']);
    expect(flagString(args.flags, 'narrative')).toBe('narrative.json');

    const inline = parseArgv(['case', '--narrative=narrative.json']);
    expect(flagString(inline.flags, 'narrative')).toBe('narrative.json');

    const missing = parseArgv(['case', '--narrative']);
    expect(flagString(missing.flags, 'narrative')).toBeUndefined();
    expect(missing.flags['narrative']).toBe(true);
  });
});
