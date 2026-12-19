import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 witness 命令的 CLI 语法（子命令定位、flag 与 `--` 命令分隔），防止接线漂移。
 */
describe('witness 命令参数', () => {
  it('witness 读回：节点保持 positional，--json 是布尔', () => {
    const args = parseArgv(['witness', '登录', '--json']);
    expect(args.positionals).toEqual(['witness', '登录']);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagBool(args.flags, 'dry-run')).toBe(false);
  });

  it('witness bind：-- 之前的 flag 解析，-- 之后整段都是命令', () => {
    const args = parseArgv([
      'witness',
      'bind',
      '登录',
      '--criterion',
      'criterion_1',
      '--expect',
      '1',
      '--timeout',
      '5000',
      '--',
      'pnpm',
      'test',
      '--watch',
    ]);
    expect(args.positionals).toEqual([
      'witness',
      'bind',
      '登录',
      'pnpm',
      'test',
      '--watch',
    ]);
    expect(flagString(args.flags, 'criterion')).toBe('criterion_1');
    expect(flagString(args.flags, 'expect')).toBe('1');
    expect(flagString(args.flags, 'timeout')).toBe('5000');
  });

  it('witness run：--criterion / --dry-run / --json 正确解析', () => {
    const args = parseArgv([
      'witness',
      'run',
      '登录',
      '--criterion',
      'criterion_1',
      '--dry-run',
      '--json',
    ]);
    expect(args.positionals).toEqual(['witness', 'run', '登录']);
    expect(flagString(args.flags, 'criterion')).toBe('criterion_1');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['witness', 'bind', '登录', '--criterion']);
    expect(flagString(args.flags, 'criterion')).toBeUndefined();
  });
});
