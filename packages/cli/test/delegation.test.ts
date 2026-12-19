import { describe, expect, it } from 'vitest';
import { flagBool, flagList, flagNumber, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：授权与评估的领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 authority 的 CLI 语法（子命令定位与 flag 解析），防止接线漂移。
 */
describe('authority 参数', () => {
  it('authority：单段只读命令，--json 正确解析', () => {
    const args = parseArgv(['authority', '--json']);
    expect(args.positionals).toEqual(['authority']);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('authority record：--grant 可重复，预算 / 原因 / --dry-run / --revoke 正确解析', () => {
    const args = parseArgv([
      'authority',
      'record',
      '--grant',
      'delegate_memory',
      '--grant',
      'delegate_inquiry,delegate_memory',
      '--max-commands',
      '5',
      '--max-approvals',
      '20',
      '--reason',
      '记忆整理可代批',
      '--dry-run',
      '--revoke',
    ]);
    expect(args.positionals).toEqual(['authority', 'record']);
    expect(flagList(args.lists, 'grant')).toEqual([
      'delegate_memory',
      'delegate_inquiry,delegate_memory',
    ]);
    expect(flagNumber(args.flags, 'max-commands')).toBe(5);
    expect(flagNumber(args.flags, 'max-approvals')).toBe(20);
    expect(flagString(args.flags, 'reason')).toBe('记忆整理可代批');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'revoke')).toBe(true);
  });

  it('authority check：提案引用保持 positional，--json 正确解析', () => {
    const args = parseArgv(['authority', 'check', 'proposal-1', '--json']);
    expect(args.positionals).toEqual(['authority', 'check', 'proposal-1']);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('authority preview：--grant 可重复，预算与 --json 正确解析', () => {
    const args = parseArgv([
      'authority',
      'preview',
      '--grant',
      'delegate_memory',
      '--grant',
      'delegate_inquiry,delegate_capture',
      '--max-commands',
      '3',
      '--max-approvals',
      '10',
      '--json',
    ]);
    expect(args.positionals).toEqual(['authority', 'preview']);
    expect(flagList(args.lists, 'grant')).toEqual([
      'delegate_memory',
      'delegate_inquiry,delegate_capture',
    ]);
    expect(flagNumber(args.flags, 'max-commands')).toBe(3);
    expect(flagNumber(args.flags, 'max-approvals')).toBe(10);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('--grant 支持 = 形式与逗号分隔，原值保留（拆分 / 去重交给 core）', () => {
    const args = parseArgv([
      'authority',
      'record',
      '--grant=delegate_memory,delegate_capture',
    ]);
    expect(flagList(args.lists, 'grant')).toEqual(['delegate_memory,delegate_capture']);
  });

  it('未知授权码原样保留，不在参数层静默丢弃', () => {
    const args = parseArgv(['authority', 'record', '--grant', 'delegate_unknown']);
    expect(flagList(args.lists, 'grant')).toEqual(['delegate_unknown']);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['authority', 'record', '--grant', '--max-commands']);
    expect(flagList(args.lists, 'grant')).toEqual([]);
    expect(flagNumber(args.flags, 'max-commands')).toBeUndefined();
    expect(args.flags['max-commands']).toBe(true);
  });
});
