import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 cover 的 CLI 语法（版本 positional 与 flag 解析），防止接线漂移。
 */
describe('cover 参数', () => {
  it('cover：版本保持 positional，--json 正确解析', () => {
    const args = parseArgv(['cover', 'V0.1', '--json']);
    expect(args.positionals).toEqual(['cover', 'V0.1']);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagString(args.flags, 'version')).toBeUndefined();
  });

  it('cover：没有版本时 positionals 只有命令本身，处理器据此报用法', () => {
    const args = parseArgv(['cover']);
    expect(args.positionals).toEqual(['cover']);
    expect(flagBool(args.flags, 'json')).toBe(false);
  });
});
