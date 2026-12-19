import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagNumber, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 work assign / submit 的 CLI 语法与注册，防止接线漂移。
 */
describe('work assign / submit 参数', () => {
  it('work assign：事项保持 positional，--limit 与 --json 正确解析', () => {
    const args = parseArgv(['work', 'assign', '登录', '--limit', '3', '--json']);
    expect(args.positionals).toEqual(['work', 'assign', '登录']);
    expect(flagNumber(args.flags, 'limit')).toBe(3);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagBool(args.flags, 'dry-run')).toBe(false);
  });

  it('work submit：--from 支持空格与 = 形式，--dry-run / --json 是布尔', () => {
    const spaced = parseArgv(['work', 'submit', '登录', '--from', 'result.json', '--dry-run']);
    expect(spaced.positionals).toEqual(['work', 'submit', '登录']);
    expect(flagString(spaced.flags, 'from')).toBe('result.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['work', 'submit', '登录', '--from=result.json', '--json']);
    expect(inline.positionals).toEqual(['work', 'submit', '登录']);
    expect(flagString(inline.flags, 'from')).toBe('result.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['work', 'submit', '登录', '--from']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });

  it('接线：帮助与子命令分派都注册了 work assign / work submit', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    for (const command of ['work assign', 'work submit']) {
      expect(source).toContain(`async '${command}'(`);
      expect(source).toContain(command);
    }
    expect(source).toContain("second === 'assign' || second === 'submit'");
  });

  it('work submit：在同一 state 上重建作业单校验，--dry-run 在落库前返回', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    const start = source.indexOf("async 'work submit'(");
    const end = source.indexOf('async thread(ctx, args)', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    // 作业单随提交进入 core 校验（槽位 / 基线 / 上限）。
    expect(handler).toContain('buildWorkAssignment(state, ref');
    expect(handler).toContain('assignment }');
    // 领域拒绝保留固定 code，不包装成 INTERNAL。
    expect(handler).toContain('failDomain(error)');
    // --dry-run 分支必须在 commandBatch 之前。
    const dryRun = handler.indexOf('if (dryRun) {');
    const write = handler.indexOf('commandBatch(');
    expect(dryRun).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(dryRun);
  });
});
