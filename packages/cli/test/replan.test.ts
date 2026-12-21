import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagNumber, flagString, parseArgv } from '../src/args.js';

function mainSource(): string {
  return readFileSync(fileURLToPath(new URL('../src/main.ts', import.meta.url)), 'utf8');
}

function handlerSource(name: string, endMarker: string): string {
  const source = mainSource();
  const start = source.indexOf(`async '${name}'`);
  const end = source.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

/**
 * CLI 处理器是 core 的薄接线：上下文 / 草案 / 成案的领域行为在 core 测试里端到端覆盖。
 * 这里只锁定 replan 的 CLI 语法、帮助与「只读 / 只落一条提案」的接线约束。
 */
describe('replan 参数', () => {
  it('context：版本保持 positional，--limit / --json / --out 支持空格与 = 形式', () => {
    const spaced = parseArgv([
      'replan',
      'context',
      'V1.0',
      '--limit',
      '5',
      '--json',
      '--out',
      'context.json',
    ]);
    expect(spaced.positionals).toEqual(['replan', 'context', 'V1.0']);
    expect(flagNumber(spaced.flags, 'limit')).toBe(5);
    expect(flagBool(spaced.flags, 'json')).toBe(true);
    expect(flagString(spaced.flags, 'out')).toBe('context.json');

    const inline = parseArgv(['replan', 'context', 'V1.0', '--limit=3', '--out=ctx.json']);
    expect(inline.positionals).toEqual(['replan', 'context', 'V1.0']);
    expect(flagNumber(inline.flags, 'limit')).toBe(3);
    expect(flagString(inline.flags, 'out')).toBe('ctx.json');
  });

  it('draft：--out 可省略；propose：--from / --dry-run / --json 正确解析', () => {
    const draft = parseArgv(['replan', 'draft', 'V1.0', '--out', 'draft.json']);
    expect(draft.positionals).toEqual(['replan', 'draft', 'V1.0']);
    expect(flagString(draft.flags, 'out')).toBe('draft.json');

    const propose = parseArgv([
      'replan',
      'propose',
      '--from',
      'draft.json',
      '--dry-run',
      '--json',
    ]);
    expect(propose.positionals).toEqual(['replan', 'propose']);
    expect(flagString(propose.flags, 'from')).toBe('draft.json');
    expect(flagBool(propose.flags, 'dry-run')).toBe(true);
    expect(flagBool(propose.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['replan', 'propose', '--from']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
    expect(args.flags['from']).toBe(true);
  });
});

describe('replan CLI 接线', () => {
  it('帮助与分派注册三段子命令', () => {
    const source = mainSource();
    expect(source).toContain(
      'replan context <版本> [--limit N] [--json] [--out <文件>]',
    );
    expect(source).toContain('replan draft <版本> [--out <文件>]');
    expect(source).toContain('replan propose --from <文件> [--dry-run] [--json]');
    expect(source).toContain("'replan'");
    expect(source).toContain("async 'replan context'(ctx, args)");
    expect(source).toContain("async 'replan draft'(ctx, args)");
    expect(source).toContain("async 'replan propose'(ctx, args)");
  });

  it('context 只读：调用 buildReplanContext，不发出任何命令', () => {
    const handler = handlerSource('replan context', '/**\n   * 修订草案骨架');
    expect(handler).toContain('buildReplanContext(state, version.id, {');
    expect(handler).toContain('renderReplanContext(context)');
    expect(handler).toContain("flagNumber(args.flags, 'limit')");
    expect(handler).toContain("flagString(args.flags, 'out')");
    expect(handler).toContain('writeFileSync(out');
    expect(handler).not.toContain('commandBatch');
    expect(handler).not.toContain('sendCommand');
  });

  it('draft 是占位骨架：addresses 取信号 ref，不写项目', () => {
    const handler = handlerSource('replan draft', '/**\n   * 修订草案成案');
    expect(handler).toContain('const skeleton: ReplanDraft = {');
    expect(handler).toContain('context.signals');
    expect(handler).toContain('.slice(0, context.draft.limits.addresses)');
    expect(handler).toContain('.map((signal) => signal.ref)');
    expect(handler).toContain('draft: context.draftContext.skeleton');
    expect(handler).not.toContain('commandBatch');
    expect(handler).not.toContain('sendCommand');
  });

  it('propose：--dry-run 早于 commandBatch；非 dry-run 只提交一条 record_proposal', () => {
    const handler = handlerSource('replan propose', '/**\n   * 提案回执');
    expect(handler).toContain('buildReplanProposalCommand(');
    expect(handler).toContain("flagString(args.flags, 'from')");
    expect(handler).toContain("flagBool(args.flags, 'dry-run')");
    const dryIndex = handler.indexOf('if (dryRun)');
    const batchIndex = handler.indexOf('ctx.client.commandBatch');
    expect(dryIndex).toBeGreaterThan(-1);
    expect(batchIndex).toBeGreaterThan(dryIndex);
    expect(handler.slice(dryIndex, batchIndex)).toContain('return;');
    expect(handler.match(/commandBatch\(/g)).toHaveLength(1);
    expect(handler).toContain('commands: [built.command]');
    expect(handler).toContain("built.command.type !== 'record_proposal'");
    expect(handler).toContain('expectedRevision: state.project.revision');
  });

  it('propose 只成案：不自动批准、不自动应用、不执行内嵌命令', () => {
    const handler = handlerSource('replan propose', '/**\n   * 提案回执');
    expect(handler).not.toContain('resolve_proposal');
    expect(handler).not.toContain("decision: 'approve'");
    expect(handler).not.toContain("decision: 'reject'");
    expect(handler).not.toContain('assertProposalApplicable');
    expect(handler).toContain('未批准、未应用');
  });
});
