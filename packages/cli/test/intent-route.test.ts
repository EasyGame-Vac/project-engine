import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 的 intent-route 测试里覆盖。
 * 这里只锁定 ask 的 CLI 语法（整句文本与 flag 解析），防止接线漂移。
 */
describe('ask 参数', () => {
  it('整句文本保持 positional，--version 与 --json 正确解析', () => {
    const args = parseArgv(['ask', '登录做完了，帮我收个工', '--version', 'V1 登录', '--json']);
    expect(args.positionals).toEqual(['ask', '登录做完了，帮我收个工']);
    expect(flagString(args.flags, 'version')).toBe('V1 登录');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('文本可以是多个 positional：处理器用空格重新拼接', () => {
    const args = parseArgv(['ask', '登录', '做完了', '帮我', '收工']);
    expect(args.positionals).toEqual(['ask', '登录', '做完了', '帮我', '收工']);
  });

  it('缺值 --version 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['ask', '收工', '--version']);
    expect(flagString(args.flags, 'version')).toBeUndefined();
  });

  it('支持 --version= 与 --json=false 形式', () => {
    const args = parseArgv(['ask', '收工', '--version=V1', '--json=false']);
    expect(flagString(args.flags, 'version')).toBe('V1');
    expect(flagBool(args.flags, 'json')).toBe(false);
  });
});
