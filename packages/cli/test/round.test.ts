import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：回合行为在 core 测试里端到端覆盖。
 * 这里只锁定 round 子命令的 CLI 语法与注册，防止接线漂移。
 */
describe('round finish 参数与接线', () => {
  it('round finish：事项保持 positional，--from / --summary / --reason / --dry-run / --json 正确解析', () => {
    const args = parseArgv([
      'round',
      'finish',
      '登录',
      '--from',
      'submission.json',
      '--summary',
      '登录已修复',
      '--reason',
      '已验证',
      '--dry-run',
      '--json',
    ]);
    expect(args.positionals).toEqual(['round', 'finish', '登录']);
    expect(flagString(args.flags, 'from')).toBe('submission.json');
    expect(flagString(args.flags, 'summary')).toBe('登录已修复');
    expect(flagString(args.flags, 'reason')).toBe('已验证');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('接线：帮助、子命令分派与处理器都注册了 round finish', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain("async 'round finish'(");
    expect(source).toContain('round finish <事项>');
    expect(source).toContain("second === 'finish'");
  });

  it('round finish：核心成案，dry-run 不落库，真实运行只写一条 record_proposal', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    const start = source.indexOf("async 'round finish'(");
    const end = source.indexOf("async capture(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);

    // 领域判断在 core：解析文件后交给 roundFinishProposalCommand。
    expect(handler).toContain('roundFinishProposalCommand(');
    expect(handler).toContain('failDomain(error)');
    // dry-run 提前返回；真实运行只写提案命令。
    expect(handler).toContain("flagBool(args.flags, 'dry-run')");
    expect(handler).toContain('commands: [built.command]');
  });
});

describe('round start 参数与接线', () => {
  it('round start：事项保持 positional，--intent / --reason / --json 正确解析', () => {
    const args = parseArgv([
      'round',
      'start',
      '登录',
      '--intent',
      '修复登录',
      '--reason',
      '用户反馈',
      '--json',
    ]);
    expect(args.positionals).toEqual(['round', 'start', '登录']);
    expect(flagString(args.flags, 'intent')).toBe('修复登录');
    expect(flagString(args.flags, 'reason')).toBe('用户反馈');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['round', 'start', '登录', '--intent']);
    expect(flagString(args.flags, 'intent')).toBeUndefined();
  });

  it('接线：帮助与子命令分派都注册了 round start', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain("async 'round start'(");
    expect(source).toContain('round start <事项>');
    expect(source).toContain("second === 'start'");
  });

  it('round start：先由 core 判定，落库后重新读取再输出', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    const start = source.indexOf("async 'round start'(");
    const end = source.indexOf("async 'round show'(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);

    // 领域判断在 core：解析事项、检查开放回合、组装回合包。
    expect(handler).toContain('roundStart(state');
    // 只在有命令时落库，然后重新读取同一投影（回合 id 由命令层生成）。
    expect(handler).toContain('if (started.command !== null)');
    expect(handler).toContain('sendCommand(ctx, project.id, started.command)');
    expect(handler).toContain('roundStart(reread.state');
    // 领域拒绝保留固定 code，不包装成 INTERNAL。
    expect(handler).toContain('failDomain(error)');
    // --json 输出同一个回合包。
    expect(handler).toContain('print(started)');
  });
});
