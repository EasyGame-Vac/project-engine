import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：班次行为在 core 测试里端到端覆盖。
 * 这里只锁定 shift 的 CLI 语法与注册，防止接线漂移。
 */
describe('shift 参数', () => {
  it('shift <版本>：--wave / --limit / --json 正确解析', () => {
    const args = parseArgv(['shift', 'V0.3', '--wave', '1', '--limit', '5', '--json']);
    expect(args.positionals).toEqual(['shift', 'V0.3']);
    expect(flagString(args.flags, 'wave')).toBe('1');
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('支持 --key=value 形式', () => {
    const args = parseArgv(['shift', 'V0.3', '--wave=2', '--limit=3']);
    expect(args.positionals).toEqual(['shift', 'V0.3']);
    expect(flagString(args.flags, 'wave')).toBe('2');
    expect(flagString(args.flags, 'limit')).toBe('3');
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['shift', 'V0.3', '--wave', '--limit']);
    expect(flagString(args.flags, 'wave')).toBeUndefined();
    expect(args.flags['wave']).toBe(true);
    expect(flagString(args.flags, 'limit')).toBeUndefined();
    expect(args.flags['limit']).toBe(true);
  });

  it('接线：帮助与单段命令分派都注册了 shift', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain('async shift(');
    expect(source).toContain('shift <版本> [--wave N] [--limit N] [--json]');
    // 单段命令：分派只切掉命令名，版本引用留给处理器读取。
    expect(source).toContain("args.positionals = args.positionals.slice(key.split(' ').length)");
  });
});
