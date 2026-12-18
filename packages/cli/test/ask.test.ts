import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：事实包与草案校验在 core 的 ask 测试里覆盖。
 * 这里只锁定 ask / ask propose 的 CLI 语法，防止接线漂移。
 */
describe('ask / ask propose 参数', () => {
  it('ask：整句文本保持 positional，--version 与 --json 正确解析', () => {
    const args = parseArgv(['ask', '为什么登录卡住', '--version', 'V1 登录', '--json']);
    expect(args.positionals).toEqual(['ask', '为什么登录卡住']);
    expect(flagString(args.flags, 'version')).toBe('V1 登录');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('ask propose：子命令保持 positional，--from 支持空格与 = 形式', () => {
    const spaced = parseArgv(['ask', 'propose', '--from', 'answer.json', '--dry-run']);
    expect(spaced.positionals).toEqual(['ask', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('answer.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['ask', 'propose', '--from=answer.json', '--json']);
    expect(flagString(inline.flags, 'from')).toBe('answer.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['ask', 'propose', '--from']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });
});
