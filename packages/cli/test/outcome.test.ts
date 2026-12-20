import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：回执语义在 core 测试里端到端覆盖。
 * 这里只锁定 outcome 的 CLI 语法（单段命令 + flag 解析），防止接线漂移。
 */
describe('outcome 参数', () => {
  it('outcome：提案保持 positional，--json 正确解析', () => {
    const args = parseArgv(['outcome', 'proposal-1', '--json']);
    expect(args.positionals).toEqual(['outcome', 'proposal-1']);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagBool(args.flags, 'dry-run')).toBe(false);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });

  it('outcome 是单段命令：第二个位置参数是提案引用，不会被当成子命令', () => {
    const args = parseArgv(['outcome', 'plan-1']);
    expect(args.positionals).toEqual(['outcome', 'plan-1']);
    // main.ts 只把固定前缀拼成两段子命令；outcome 不在其中，分派 key 恒为 outcome，
    // 处理器收到的第一个 positional 就是提案引用。
    expect(args.positionals.slice('outcome'.split(' ').length)).toEqual(['plan-1']);
  });

  it('--json 支持 = 形式；缺值时保持 boolean 而不是吞掉下一个 positional', () => {
    const inline = parseArgv(['outcome', 'p1', '--json=true']);
    expect(flagBool(inline.flags, 'json')).toBe(true);

    const missing = parseArgv(['outcome', 'p1', '--json']);
    expect(missing.flags['json']).toBe(true);
    expect(missing.positionals).toEqual(['outcome', 'p1']);
  });
});
