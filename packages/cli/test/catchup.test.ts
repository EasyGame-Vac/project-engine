import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：增量包行为在 core 测试里端到端覆盖。
 * 这里只锁定 catchup 的 CLI 语法与注册，防止接线漂移。
 */
describe('catchup 参数', () => {
  it('--since / --version / --limit / --json 正确解析', () => {
    const args = parseArgv([
      'catchup',
      '--since',
      '3',
      '--version',
      'V1.0',
      '--limit',
      '5',
      '--json',
    ]);
    expect(args.positionals).toEqual(['catchup']);
    expect(flagString(args.flags, 'since')).toBe('3');
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('支持 --key=value 形式', () => {
    const args = parseArgv(['catchup', '--since=0', '--limit=2']);
    expect(flagString(args.flags, 'since')).toBe('0');
    expect(flagString(args.flags, 'limit')).toBe('2');
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['catchup', '--since', '--limit']);
    expect(flagString(args.flags, 'since')).toBeUndefined();
    expect(args.flags['since']).toBe(true);
    expect(flagString(args.flags, 'limit')).toBeUndefined();
    expect(args.flags['limit']).toBe(true);
  });

  it('接线：帮助与处理器都注册了 catchup', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain('catchup [--since <revision>] [--version <版本>] [--limit N] [--json]');
    expect(source).toContain('async catchup(');
    expect(source).toContain('buildCatchup');
    expect(source).toContain('renderCatchup');
  });

  it('分节显示名覆盖 work / judgment / acceptance / risk / agent / delivery / promise，渲染器仍按 CATCHUP_SECTIONS 通用排版', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain("work: '工作'");
    expect(source).toContain("judgment: '判断'");
    expect(source).toContain("acceptance: '验收'");
    expect(source).toContain("risk: '风险'");
    expect(source).toContain("agent: 'Agent 活动'");
    expect(source).toContain("delivery: '交付'");
    expect(source).toContain("promise: '承诺'");
    expect(source).toContain('for (const section of CATCHUP_SECTIONS)');
    // 渲染器只读 entry 上已算好的字段，不重新映射 code 或 severity。
    expect(source).toContain('${entry.severity}] ${entry.code}');
    // next 只排版核心给出的 command / todo，不在 CLI 重新推导命令。
    expect(source).toContain('${entry.command ?? entry.todo ?? entry.nextStep}');
  });
});
