import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：决策草案 / 提案的领域行为在 core 测试里端到端覆盖。
 * 这里锁定 decide draft / decide propose 的 CLI 语法与注册，防止接线漂移。
 */
describe('decide draft / propose 参数', () => {
  it('decide draft：--target / --version / --out / --json 正确解析', () => {
    const args = parseArgv([
      'decide',
      'draft',
      '--target',
      'item:it-1',
      '--version',
      'V1.0',
      '--out',
      'draft.json',
      '--json',
    ]);
    expect(args.positionals).toEqual(['decide', 'draft']);
    expect(flagString(args.flags, 'target')).toBe('item:it-1');
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagString(args.flags, 'out')).toBe('draft.json');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('decide draft / propose 支持 --key=value 形式', () => {
    const draft = parseArgv([
      'decide',
      'draft',
      '--target=item:it-1',
      '--version=V0.1',
      '--out=draft.json',
    ]);
    expect(flagString(draft.flags, 'target')).toBe('item:it-1');
    expect(flagString(draft.flags, 'version')).toBe('V0.1');
    expect(flagString(draft.flags, 'out')).toBe('draft.json');

    const propose = parseArgv([
      'decide',
      'propose',
      '--from=draft.json',
      '--dry-run',
      '--json',
    ]);
    expect(propose.positionals).toEqual(['decide', 'propose']);
    expect(flagString(propose.flags, 'from')).toBe('draft.json');
    expect(flagBool(propose.flags, 'dry-run')).toBe(true);
    expect(flagBool(propose.flags, 'json')).toBe(true);
  });

  it('decide propose：--from 支持空格形式，--dry-run / --json 是布尔', () => {
    const spaced = parseArgv([
      'decide',
      'propose',
      '--from',
      'draft.json',
      '--dry-run',
    ]);
    expect(spaced.positionals).toEqual(['decide', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('draft.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const draft = parseArgv(['decide', 'draft', '--target', '--out']);
    expect(flagString(draft.flags, 'target')).toBeUndefined();
    expect(draft.flags['target']).toBe(true);
    expect(flagString(draft.flags, 'out')).toBeUndefined();
    expect(draft.flags['out']).toBe(true);

    const propose = parseArgv(['decide', 'propose', '--from']);
    expect(flagString(propose.flags, 'from')).toBeUndefined();
    expect(propose.flags['from']).toBe(true);
  });

  it('接线：帮助与 decide 子命令分派都注册了 draft / propose', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain("async 'decide draft'(");
    expect(source).toContain("async 'decide propose'(");
    expect(source).toContain('decide draft --target <kind:id>');
    expect(source).toContain('decide propose --from <文件>');
    expect(source).toContain("second === 'draft'");
    expect(source).toContain("second === 'propose'");
  });

  it('decide propose：复用 core 提案编译，--dry-run 在落库前返回且只写 record_proposal', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    const start = source.indexOf("async 'decide propose'(");
    const end = source.indexOf('async scope(ctx, args)', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain('decisionProposalCommand(');
    expect(handler).toContain('failDomain(error)');
    expect(handler).not.toContain('resolve_proposal');
    const dryRun = handler.indexOf('if (dryRun) {');
    const write = handler.indexOf('commandBatch(');
    expect(dryRun).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(dryRun);
  });
});
