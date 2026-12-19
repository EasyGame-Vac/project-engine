import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：租约领域行为在 core 测试里覆盖。
 * 这里只锁定 work claim / release / leases 的 CLI 语法与注册，防止接线漂移。
 */
describe('work claim / release / leases 参数', () => {
  it('work claim：事项保持 positional，--ttl / --session / --reason / --json 正确解析', () => {
    const args = parseArgv([
      'work',
      'claim',
      '登录',
      '--ttl',
      '30',
      '--session',
      'agent-a',
      '--reason',
      '开始登录校验',
      '--json',
    ]);
    expect(args.positionals).toEqual(['work', 'claim', '登录']);
    expect(flagString(args.flags, 'ttl')).toBe('30');
    expect(flagString(args.flags, 'session')).toBe('agent-a');
    expect(flagString(args.flags, 'reason')).toBe('开始登录校验');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('work release：--force 是布尔，--reason 支持 = 形式', () => {
    const args = parseArgv(['work', 'release', '登录', '--force', '--reason=交还']);
    expect(args.positionals).toEqual(['work', 'release', '登录']);
    expect(flagBool(args.flags, 'force')).toBe(true);
    expect(flagString(args.flags, 'reason')).toBe('交还');
    expect(flagBool(args.flags, 'json')).toBe(false);
  });

  it('work leases：--item 与 --json 正确解析', () => {
    const args = parseArgv(['work', 'leases', '--item', '登录', '--json']);
    expect(args.positionals).toEqual(['work', 'leases']);
    expect(flagString(args.flags, 'item')).toBe('登录');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['work', 'claim', '登录', '--reason']);
    expect(flagString(args.flags, 'reason')).toBeUndefined();
  });

  it('接线：帮助与子命令分派都注册了 work claim / release / leases', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    for (const command of ['work claim', 'work release', 'work leases']) {
      expect(source).toContain(`async '${command}'(`);
      expect(source).toContain(command);
    }
    expect(source).toContain("second === 'claim'");
    expect(source).toContain("second === 'release'");
    expect(source).toContain("second === 'leases'");
  });
});
