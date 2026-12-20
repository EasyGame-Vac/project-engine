import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：并行建议与波次批量租约的行为在 core 测试里端到端覆盖。
 * 这里只锁定 parallel 的 CLI 语法与注册，防止接线漂移。
 */
describe('parallel 参数', () => {
  it('parallel <版本>：--limit / --json 正确解析', () => {
    const args = parseArgv(['parallel', 'V0.3', '--limit', '5', '--json']);
    expect(args.positionals).toEqual(['parallel', 'V0.3']);
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('支持 --key=value 形式', () => {
    const args = parseArgv(['parallel', 'V0.3', '--limit=3']);
    expect(args.positionals).toEqual(['parallel', 'V0.3']);
    expect(flagString(args.flags, 'limit')).toBe('3');
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['parallel', 'V0.3', '--limit']);
    expect(flagString(args.flags, 'limit')).toBeUndefined();
    expect(args.flags['limit']).toBe(true);
  });

  it('parallel claim：版本保持 positional，--wave / --session / --ttl / --reason / --dry-run 正确解析', () => {
    const args = parseArgv([
      'parallel',
      'claim',
      'V0.3',
      '--wave',
      '2',
      '--session',
      'agent-a',
      '--ttl',
      '30',
      '--reason',
      '并行认领',
      '--dry-run',
      '--json',
    ]);
    expect(args.positionals).toEqual(['parallel', 'claim', 'V0.3']);
    expect(flagString(args.flags, 'wave')).toBe('2');
    expect(flagString(args.flags, 'session')).toBe('agent-a');
    expect(flagString(args.flags, 'ttl')).toBe('30');
    expect(flagString(args.flags, 'reason')).toBe('并行认领');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('parallel release：--wave / --reason= 形式 / --dry-run 正确解析', () => {
    const args = parseArgv([
      'parallel',
      'release',
      'V0.3',
      '--wave=1',
      '--reason=并行交还',
      '--dry-run',
    ]);
    expect(args.positionals).toEqual(['parallel', 'release', 'V0.3']);
    expect(flagString(args.flags, 'wave')).toBe('1');
    expect(flagString(args.flags, 'reason')).toBe('并行交还');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'json')).toBe(false);
  });

  it('缺值 flag 保持 boolean：claim / release 的 --wave 与 --session 由处理器显式报错', () => {
    const claim = parseArgv(['parallel', 'claim', 'V0.3', '--wave', '--session']);
    expect(flagString(claim.flags, 'wave')).toBeUndefined();
    expect(flagString(claim.flags, 'session')).toBeUndefined();
    const release = parseArgv(['parallel', 'release', 'V0.3', '--wave']);
    expect(flagString(release.flags, 'wave')).toBeUndefined();
  });

  it('接线：帮助与子命令分派都注册了 parallel claim / release', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    for (const command of ['parallel claim', 'parallel release']) {
      expect(source).toContain(`async '${command}'(`);
      expect(source).toContain(command);
    }
    expect(source).toContain(
      "if (first === 'parallel' && (second === 'claim' || second === 'release'))",
    );
  });

  it('parallel context：版本保持 positional，--json 正确解析', () => {
    const args = parseArgv(['parallel', 'context', 'V0.3', '--json']);
    expect(args.positionals).toEqual(['parallel', 'context', 'V0.3']);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('parallel propose：--from 支持空格与 = 形式，--dry-run / --json 是布尔', () => {
    const spaced = parseArgv(['parallel', 'propose', '--from', 'draft.json', '--dry-run']);
    expect(spaced.positionals).toEqual(['parallel', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('draft.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['parallel', 'propose', '--from=draft.json', '--json']);
    expect(flagString(inline.flags, 'from')).toBe('draft.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：propose 的 --from 由处理器显式报错', () => {
    const propose = parseArgv(['parallel', 'propose', '--from']);
    expect(flagString(propose.flags, 'from')).toBeUndefined();
    expect(propose.flags['from']).toBe(true);
  });

  it('接线：帮助与子命令分派都注册了 parallel context / propose', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    for (const command of ['parallel context', 'parallel propose']) {
      expect(source).toContain(`async '${command}'(`);
      expect(source).toContain(command);
    }
    expect(source).toContain(
      "if (first === 'parallel' && (second === 'context' || second === 'propose'))",
    );
  });
});
