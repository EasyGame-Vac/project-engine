import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：案件行为在 core 测试里端到端覆盖。
 * 这里只锁定 case 的 CLI 语法，防止接线漂移。
 */
describe('case 参数', () => {
  it('case：可选提案目标 + --version / --json 正确解析', () => {
    const args = parseArgv(['case', 'proposal-1', '--version', 'V1.0', '--json']);
    expect(args.positionals).toEqual(['case', 'proposal-1']);
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('不带目标：只剩 case 本身', () => {
    const args = parseArgv(['case']);
    expect(args.positionals).toEqual(['case']);
    expect(flagString(args.flags, 'version')).toBeUndefined();
    expect(flagBool(args.flags, 'json')).toBe(false);
  });

  it('支持 --key=value 形式', () => {
    const args = parseArgv(['case', '--version=V1.0', '--json=true']);
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['case', '--version']);
    expect(flagString(args.flags, 'version')).toBeUndefined();
    expect(args.flags['version']).toBe(true);
  });

  it('case apply：可选目标 + --option / --reason / --dry-run / --json', () => {
    const args = parseArgv([
      'case',
      'apply',
      'proposal-1',
      '--option',
      'approve',
      '--reason',
      '同意',
      '--dry-run',
      '--json',
    ]);
    expect(args.positionals).toEqual(['case', 'apply', 'proposal-1']);
    expect(flagString(args.flags, 'option')).toBe('approve');
    expect(flagString(args.flags, 'reason')).toBe('同意');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('case apply：五类案件共用输入 flag 与 --yes 显式确认', () => {
    const args = parseArgv([
      'case',
      'apply',
      'inquiry-1',
      '--option',
      'answer-text',
      '--reason',
      '补充',
      '--answer-text',
      '自由回答',
      '--review-at',
      '2026-12-31',
      '--round-summary',
      '回合摘要',
      '--work-goal',
      '新目标',
      '--yes',
    ]);
    expect(flagString(args.flags, 'option')).toBe('answer-text');
    expect(flagString(args.flags, 'reason')).toBe('补充');
    expect(flagString(args.flags, 'answer-text')).toBe('自由回答');
    expect(flagString(args.flags, 'review-at')).toBe('2026-12-31');
    expect(flagString(args.flags, 'round-summary')).toBe('回合摘要');
    expect(flagString(args.flags, 'work-goal')).toBe('新目标');
    expect(flagBool(args.flags, 'yes')).toBe(true);
  });

  it('case apply：风险处置带 --review-at，交付裁决带 --yes', () => {
    const risk = parseArgv([
      'case',
      'apply',
      'risk:risk-1',
      '--option',
      'dispose:mitigate',
      '--reason',
      '缓解',
      '--review-at',
      '2026-12-31',
    ]);
    expect(risk.positionals).toEqual(['case', 'apply', 'risk:risk-1']);
    expect(flagString(risk.flags, 'option')).toBe('dispose:mitigate');
    expect(flagString(risk.flags, 'reason')).toBe('缓解');
    expect(flagString(risk.flags, 'review-at')).toBe('2026-12-31');

    const delivery = parseArgv([
      'case',
      'apply',
      'delivery:version-1',
      '--option',
      'delivery:ship',
      '--reason',
      '同意交付',
      '--yes',
    ]);
    expect(delivery.positionals).toEqual(['case', 'apply', 'delivery:version-1']);
    expect(flagString(delivery.flags, 'option')).toBe('delivery:ship');
    expect(flagBool(delivery.flags, 'yes')).toBe(true);
  });

  it('case <目标> apply：同一组 flag，目标在 apply 之前', () => {
    const args = parseArgv(['case', 'proposal-1', 'apply', '--option', 'apply']);
    expect(args.positionals).toEqual(['case', 'proposal-1', 'apply']);
    expect(flagString(args.flags, 'option')).toBe('apply');
  });

  it('--narrative：可选叙事文件路径；缺值时保持 boolean 由处理器报错', () => {
    const args = parseArgv(['case', 'proposal-1', '--narrative', 'narrative.json']);
    expect(args.positionals).toEqual(['case', 'proposal-1']);
    expect(flagString(args.flags, 'narrative')).toBe('narrative.json');

    const inline = parseArgv(['case', '--narrative=narrative.json']);
    expect(flagString(inline.flags, 'narrative')).toBe('narrative.json');

    const missing = parseArgv(['case', '--narrative']);
    expect(flagString(missing.flags, 'narrative')).toBeUndefined();
    expect(missing.flags['narrative']).toBe(true);
  });
});
