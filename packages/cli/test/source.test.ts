import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

function mainSource(): string {
  return readFileSync(fileURLToPath(new URL('../src/main.ts', import.meta.url)), 'utf8');
}

describe('source 参数', () => {
  it('source：单段只读命令，--json 是布尔', () => {
    const args = parseArgv(['source', '--json']);
    expect(args.positionals).toEqual(['source']);
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });

  it('source add：--from / --text / --title / --uri / --reason 支持空格与 = 形式', () => {
    const from = parseArgv([
      'source',
      'add',
      '--from',
      'prd.md',
      '--title',
      '登录 PRD',
      '--uri',
      'repo://prd.md',
      '--reason',
      '需求原文',
    ]);
    expect(from.positionals).toEqual(['source', 'add']);
    expect(flagString(from.flags, 'from')).toBe('prd.md');
    expect(flagString(from.flags, 'text')).toBeUndefined();
    expect(flagString(from.flags, 'title')).toBe('登录 PRD');
    expect(flagString(from.flags, 'uri')).toBe('repo://prd.md');
    expect(flagString(from.flags, 'reason')).toBe('需求原文');

    const text = parseArgv(['source', 'add', '--text=登录流程', '--title=登录 PRD', '--json']);
    expect(flagString(text.flags, 'text')).toBe('登录流程');
    expect(flagString(text.flags, 'title')).toBe('登录 PRD');
    expect(flagBool(text.flags, 'json')).toBe(true);
  });

  it('source show：来源保持 positional，--json 正确解析', () => {
    const args = parseArgv(['source', 'show', 'source-1', '--json']);
    expect(args.positionals).toEqual(['source', 'show', 'source-1']);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['source', 'add', '--from', '--title']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
    expect(args.flags['from']).toBe(true);
    expect(args.flags['title']).toBe(true);
  });
});

describe('source CLI 接线', () => {
  it('帮助与子命令分派注册 source / source add / source show / source context / source coverage / source propose', () => {
    const source = mainSource();
    expect(source).toContain(
      "(second === 'add' ||\n      second === 'show' ||\n      second === 'context' ||\n      second === 'coverage' ||\n      second === 'propose')",
    );
    expect(source).toContain('async source(ctx, args)');
    expect(source).toContain("async 'source add'(ctx, args)");
    expect(source).toContain("async 'source show'(ctx, args)");
    expect(source).toContain("async 'source context'(ctx, args)");
    expect(source).toContain("async 'source coverage'(ctx, args)");
    expect(source).toContain("async 'source propose'(ctx, args)");
    expect(source).toContain('source add --from <文件>|--text <文本> --title <标题>');
    expect(source).toContain('source show <来源> [--json]');
    expect(source).toContain('source context <版本> [--limit N] [--json]');
    expect(source).toContain('source coverage <版本> [--limit N] [--json]');
    expect(source).toContain('source propose --from <文件> [--dry-run] [--json]');
  });

  it('source add 只在本地读取 --from 文件，并拒绝同时给 --from 与 --text', () => {
    const source = mainSource();
    const start = source.indexOf("async 'source add'(ctx, args)");
    const end = source.indexOf("async 'source show'(ctx, args)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain('readFileSync(from');
    expect(handler).toContain('hasFrom && hasText');
    expect(handler).toContain('failInvalidArgument');
    expect(handler).toContain("type: 'record_source'");
    expect(handler).toContain('source.recorded');
    expect(handler).toContain('chunkSourceText');
    // 上传的命令只有文本，不包含本地文件路径。
    const commandStart = handler.indexOf('const command: Command = {');
    const commandEnd = handler.indexOf('const result = await sendCommand', commandStart);
    expect(commandStart).toBeGreaterThan(-1);
    expect(commandEnd).toBeGreaterThan(commandStart);
    expect(handler.slice(commandStart, commandEnd)).not.toContain('from');
  });

  it('source show 通过 core 解析来源，未知来源保留 failDomain 固定错误码', () => {
    const source = mainSource();
    const start = source.indexOf("async 'source show'(ctx, args)");
    const end = source.indexOf('async learn(ctx, args)', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain('sourceOf(state, ref)');
    expect(handler).toContain('failDomain(error)');
    expect(handler).toContain('renderSource(source)');
  });

  it('source context：只读调用 buildSourceContext，--limit 正整数校验，未知版本走 failDomain', () => {
    const source = mainSource();
    const start = source.indexOf("async 'source context'(ctx, args)");
    const end = source.indexOf("async 'source propose'(ctx, args)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain('buildSourceContext(state, version.id');
    expect(handler).toContain("fail('--limit 必须是正整数')");
    expect(handler).toContain('failDomain(error)');
    expect(handler).toContain('renderSourceContext(context)');
    // 只读：没有 commandBatch / sendCommand / dispatch。
    expect(handler).not.toContain('commandBatch');
    expect(handler).not.toContain('sendCommand');
    expect(handler).not.toContain('dispatch');
  });

  it('source coverage：只读调用 buildSourceCoverage，--limit 正整数校验，未知版本走 failDomain', () => {
    const source = mainSource();
    const start = source.indexOf("async 'source coverage'(ctx, args)");
    const end = source.indexOf("async 'source propose'(ctx, args)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain('buildSourceCoverage(state, version.id');
    expect(handler).toContain("fail('--limit 必须是正整数')");
    expect(handler).toContain('failDomain(error)');
    expect(handler).toContain('renderSourceCoverage(coverage)');
    expect(handler).not.toContain('commandBatch');
    expect(handler).not.toContain('sendCommand');
    expect(handler).not.toContain('dispatch');
    const renderStart = source.indexOf('function renderSourceCoverage(');
    const renderEnd = source.indexOf('function renderRequirementContext(', renderStart);
    expect(renderStart).toBeGreaterThan(-1);
    expect(renderEnd).toBeGreaterThan(renderStart);
    const render = source.slice(renderStart, renderEnd);
    expect(render).toContain('coverage.boundary.statement');
    expect(render).toContain('superseded_only');
    expect(render).toContain('hint.closeHint');
  });

  it('source propose：本地读 --from，--dry-run 不落库，非 dry-run 只提交一条 record_proposal', () => {
    const source = mainSource();
    const start = source.indexOf("async 'source propose'(ctx, args)");
    const end = source.indexOf('async learn(ctx, args)', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain('readFileSync(file');
    expect(handler).toContain('buildSourceProposalCommand(');
    expect(handler).toContain("flagBool(args.flags, 'dry-run')");
    expect(handler).toContain("failDomain(error)");
    expect(handler).toContain('commands: [built.command]');
    expect(handler).not.toContain('resolve_proposal');
    // --dry-run 分支必须早于 commandBatch，命中后直接 return。
    const dryIndex = handler.indexOf('if (dryRun)');
    const batchIndex = handler.indexOf('commandBatch');
    expect(dryIndex).toBeGreaterThan(-1);
    expect(batchIndex).toBeGreaterThan(dryIndex);
    expect(handler.slice(dryIndex, batchIndex)).toContain('return;');
    // 不批准、不应用、不执行内嵌命令。
    expect(handler).not.toContain('applyProposal');
    expect(handler).not.toContain("type: 'record_requirement'");
  });
});

describe('source context / coverage / propose 参数', () => {
  it('source context：版本保持 positional，--limit / --json 正确解析', () => {
    const args = parseArgv(['source', 'context', 'V1.0', '--limit', '5', '--json']);
    expect(args.positionals).toEqual(['source', 'context', 'V1.0']);
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });

  it('source coverage：版本保持 positional，--limit / --json 正确解析', () => {
    const args = parseArgv(['source', 'coverage', 'V1.0', '--limit', '5', '--json']);
    expect(args.positionals).toEqual(['source', 'coverage', 'V1.0']);
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
    expect(flagString(args.flags, 'from')).toBeUndefined();
  });

  it('source propose：--from 支持空格与 = 形式，--dry-run / --json 是布尔', () => {
    const spaced = parseArgv(['source', 'propose', '--from', 'draft.json', '--dry-run']);
    expect(spaced.positionals).toEqual(['source', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('draft.json');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['source', 'propose', '--from=draft.json', '--json']);
    expect(inline.positionals).toEqual(['source', 'propose']);
    expect(flagString(inline.flags, 'from')).toBe('draft.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const executed = parseArgv(['source', 'context', 'V1.0', '--limit']);
    expect(flagString(executed.flags, 'limit')).toBeUndefined();
    expect(executed.flags['limit']).toBe(true);
    const coverage = parseArgv(['source', 'coverage', 'V1.0', '--limit']);
    expect(flagString(coverage.flags, 'limit')).toBeUndefined();
    expect(coverage.flags['limit']).toBe(true);
    const propose = parseArgv(['source', 'propose', '--from']);
    expect(flagString(propose.flags, 'from')).toBeUndefined();
    expect(propose.flags['from']).toBe(true);
  });
});
