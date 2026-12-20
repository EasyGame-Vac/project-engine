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

  it('shift context / shift check / shift start：子命令参数解析', () => {
    const context = parseArgv(['shift', 'context', 'V0.3', '--wave', '2', '--json']);
    expect(context.positionals).toEqual(['shift', 'context', 'V0.3']);
    expect(flagString(context.flags, 'wave')).toBe('2');
    expect(flagBool(context.flags, 'json')).toBe(true);

    const check = parseArgv(['shift', 'check', '--from', 'draft.json', '--json']);
    expect(check.positionals).toEqual(['shift', 'check']);
    expect(flagString(check.flags, 'from')).toBe('draft.json');
    expect(flagBool(check.flags, 'json')).toBe(true);

    const start = parseArgv(['shift', 'start', '--from', 'draft.json', '--dry-run', '--json']);
    expect(start.positionals).toEqual(['shift', 'start']);
    expect(flagString(start.flags, 'from')).toBe('draft.json');
    expect(flagBool(start.flags, 'dry-run')).toBe(true);
    expect(flagBool(start.flags, 'json')).toBe(true);

    const missing = parseArgv(['shift', 'check', '--from']);
    expect(missing.flags['from']).toBe(true);
    expect(flagString(missing.flags, 'from')).toBeUndefined();
  });

  it('接线：shift context / shift check / shift start 处理器、帮助与分派都注册', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain("async 'shift context'(");
    expect(source).toContain("async 'shift check'(");
    expect(source).toContain("async 'shift start'(");
    expect(source).toContain('shift context <版本> [--wave N] [--json]');
    expect(source).toContain('shift check --from <文件> [--json]');
    expect(source).toContain('shift start --from <文件> [--dry-run] [--json]');
    expect(source).toContain("first === 'shift' &&");
    expect(source).toContain("second === 'context' ||");
    expect(source).toContain("second === 'check' ||");
    expect(source).toContain("second === 'start'");
  });

  it('shift report：--wave / --id / --limit / --json 正确解析', () => {
    const args = parseArgv([
      'shift',
      'report',
      'V0.3',
      '--wave',
      '1',
      '--id',
      'shift:version-1:w1:r3',
      '--limit',
      '5',
      '--json',
    ]);
    expect(args.positionals).toEqual(['shift', 'report', 'V0.3']);
    expect(flagString(args.flags, 'wave')).toBe('1');
    expect(flagString(args.flags, 'id')).toBe('shift:version-1:w1:r3');
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);

    const missing = parseArgv(['shift', 'report', 'V0.3', '--id']);
    expect(missing.flags['id']).toBe(true);
    expect(flagString(missing.flags, 'id')).toBeUndefined();
  });

  it('接线：shift report 处理器、帮助与分派都注册', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain("async 'shift report'(");
    expect(source).toContain(
      'shift report <版本> [--wave N] [--id <shiftId>] [--limit N] [--json]',
    );
    expect(source).toContain("second === 'report'");
  });
});
