import { describe, expect, it } from 'vitest';
import { flagBool, flagList, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 policy 的 CLI 语法（子命令定位与 flag 解析），防止接线漂移。
 */
describe('policy 参数', () => {
  it('policy <版本|事项>：目标保持 positional，--json 正确解析', () => {
    const args = parseArgv(['policy', 'V1.0', '--json']);
    expect(args.positionals).toEqual(['policy', 'V1.0']);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagBool(args.flags, 'dry-run')).toBe(false);
    expect(flagList(args.lists, 'require')).toEqual([]);
  });

  it('policy record：--require 可重复并保留全部取值，--reason / --dry-run 正确解析', () => {
    const args = parseArgv([
      'policy',
      'record',
      'V1.0',
      '--require',
      'require_check',
      '--require',
      'require_check',
      '--reason',
      '本版必须有新鲜检查',
      '--dry-run',
    ]);
    expect(args.positionals).toEqual(['policy', 'record', 'V1.0']);
    expect(flagList(args.lists, 'require')).toEqual(['require_check', 'require_check']);
    expect(flagString(args.flags, 'reason')).toBe('本版必须有新鲜检查');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
  });

  it('--require 支持 = 形式与逗号分隔，处理器负责拆分与去重校验', () => {
    const args = parseArgv(['policy', 'record', 'V1.0', '--require=require_check,other']);
    expect(flagList(args.lists, 'require')).toEqual(['require_check,other']);
  });

  it('--require 接受全部固定要求码并保留原顺序（重复交给 core 收口）', () => {
    const codes = [
      'require_check',
      'require_independent_review',
      'require_verification',
      'require_challenge',
      'require_no_open_findings',
    ];
    const args = parseArgv([
      'policy',
      'record',
      'V1.0',
      ...codes.flatMap((code) => ['--require', code]),
      '--require',
      'require_check',
      '--reason',
      '全量策略',
    ]);
    expect(flagList(args.lists, 'require')).toEqual([...codes, 'require_check']);
  });

  it('未知要求码原样保留，不在参数层静默丢弃', () => {
    const args = parseArgv(['policy', 'record', 'V1.0', '--require', 'require_unknown']);
    expect(flagList(args.lists, 'require')).toEqual(['require_unknown']);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['policy', 'record', 'V1.0', '--require', '--reason']);
    expect(flagList(args.lists, 'require')).toEqual([]);
    expect(flagString(args.flags, 'reason')).toBeUndefined();
    expect(args.flags['reason']).toBe(true);
  });
});
