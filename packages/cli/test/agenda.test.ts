import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：议程行为在 core 测试里端到端覆盖。
 * 这里只锁定 agenda 的 CLI 语法，防止接线漂移。
 */
describe('agenda 参数', () => {
  it('agenda：--version / --limit / --json 正确解析', () => {
    const args = parseArgv(['agenda', '--version', 'V1.0', '--limit', '5', '--json']);
    expect(args.positionals).toEqual(['agenda']);
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('支持 --key=value 形式', () => {
    const args = parseArgv(['agenda', '--version=V1.0', '--limit=3']);
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagString(args.flags, 'limit')).toBe('3');
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['agenda', '--version', '--limit']);
    expect(flagString(args.flags, 'version')).toBeUndefined();
    expect(args.flags['version']).toBe(true);
    expect(flagString(args.flags, 'limit')).toBeUndefined();
    expect(args.flags['limit']).toBe(true);
  });
});
