import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagNumber, flagString, parseArgv } from '../src/args.js';

function mainSource(): string {
  return readFileSync(fileURLToPath(new URL('../src/main.ts', import.meta.url)), 'utf8');
}

describe('inception 参数', () => {
  it('inception propose：--from 支持空格与 = 形式，--id / --reason / --intent / --expected-revision / --dry-run / --json 正确解析', () => {
    const spaced = parseArgv([
      'inception',
      'propose',
      '--from',
      'inception.json',
      '--id',
      'proposal:demo',
      '--reason',
      '定义 V1',
      '--intent',
      '把来源变成版本定义',
      '--expected-revision',
      '7',
      '--dry-run',
    ]);
    expect(spaced.positionals).toEqual(['inception', 'propose']);
    expect(flagString(spaced.flags, 'from')).toBe('inception.json');
    expect(flagString(spaced.flags, 'id')).toBe('proposal:demo');
    expect(flagString(spaced.flags, 'reason')).toBe('定义 V1');
    expect(flagString(spaced.flags, 'intent')).toBe('把来源变成版本定义');
    expect(flagString(spaced.flags, 'expected-revision')).toBe('7');
    expect(flagBool(spaced.flags, 'dry-run')).toBe(true);
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv([
      'inception',
      'propose',
      '--from=inception.json',
      '--expected-revision=3',
      '--json',
    ]);
    expect(flagString(inline.flags, 'from')).toBe('inception.json');
    expect(flagString(inline.flags, 'expected-revision')).toBe('3');
    expect(flagBool(inline.flags, 'json')).toBe(true);
    expect(flagBool(inline.flags, 'dry-run')).toBe(false);
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['inception', 'propose', '--from', '--id']);
    expect(flagString(args.flags, 'from')).toBeUndefined();
    expect(args.flags['from']).toBe(true);
    expect(flagString(args.flags, 'id')).toBeUndefined();
    expect(args.flags['id']).toBe(true);
  });
});

describe('inception CLI 接线', () => {
  it('帮助与子命令分派注册 inception propose', () => {
    const source = mainSource();
    expect(source).toContain("first === 'inception' && second === 'propose'");
    expect(source).toContain("async 'inception propose'(ctx, args)");
    expect(source).toContain('inception propose --from <文件>');
    expect(source).toContain('--expected-revision <n>');
    expect(source).toContain('--dry-run 只预演不落库');
  });

  it('inception propose：本地读 --from，--dry-run 不落库，非 dry-run 只提交一条 record_proposal', () => {
    const source = mainSource();
    const start = source.indexOf("async 'inception propose'(ctx, args)");
    const end = source.indexOf("async 'plan init'(ctx, args)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);

    expect(handler).toContain('readFileSync(file');
    expect(handler).toContain('compileInceptionProposal(');
    expect(handler).toContain("flagBool(args.flags, 'dry-run')");
    expect(handler).toContain("flagString(args.flags, 'expected-revision')");
    expect(handler).toContain('failDomain(error)');
    expect(handler).toContain('commands: [built.command]');
    // 不批准、不应用、不执行内嵌命令。
    expect(handler).not.toContain('resolve_proposal');
    expect(handler).not.toContain("type: 'record_requirement'");
    expect(handler).not.toContain("type: 'record_inquiry'");

    // --dry-run 分支必须早于 commandBatch，命中后直接 return。
    const dryIndex = handler.indexOf('if (dryRun)');
    const batchIndex = handler.indexOf('commandBatch');
    expect(dryIndex).toBeGreaterThan(-1);
    expect(batchIndex).toBeGreaterThan(dryIndex);
    expect(handler.slice(dryIndex, batchIndex)).toContain('return;');
  });
});

describe('inception draft|check CLI 接线', () => {
  it('inception draft：版本位置参数与 --source / --out 正确解析', () => {
    const args = parseArgv([
      'inception',
      'draft',
      'V1.0',
      '--source',
      'source-1',
      '--out',
      'inception.json',
    ]);
    expect(args.positionals).toEqual(['inception', 'draft', 'V1.0']);
    expect(flagString(args.flags, 'source')).toBe('source-1');
    expect(flagString(args.flags, 'out')).toBe('inception.json');
  });

  it('inception check：--from 支持空格与 = 形式，--json 正确解析', () => {
    const spaced = parseArgv(['inception', 'check', '--from', 'inception.json']);
    expect(spaced.positionals).toEqual(['inception', 'check']);
    expect(flagString(spaced.flags, 'from')).toBe('inception.json');
    expect(flagBool(spaced.flags, 'json')).toBe(false);

    const inline = parseArgv(['inception', 'check', '--from=inception.json', '--json']);
    expect(flagString(inline.flags, 'from')).toBe('inception.json');
    expect(flagBool(inline.flags, 'json')).toBe(true);
  });

  it('帮助与子命令分派注册 inception draft / check', () => {
    const source = mainSource();
    expect(source).toContain("first === 'inception' && second === 'draft'");
    expect(source).toContain("first === 'inception' && second === 'check'");
    expect(source).toContain("async 'inception draft'(ctx, args)");
    expect(source).toContain("async 'inception check'(ctx, args)");
    expect(source).toContain('inception draft <版本> [--source <来源>] [--out <文件>]');
    expect(source).toContain('inception check --from <文件> [--json]');
  });

  it('inception draft：只写本地文件 / stdout，不派发命令、不改项目', () => {
    const source = mainSource();
    const start = source.indexOf("async 'inception draft'(ctx, args)");
    const end = source.indexOf("async 'inception check'(ctx, args)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);

    expect(handler).toContain('exportInceptionDraft(');
    expect(handler).toContain("flagString(args.flags, 'source')");
    expect(handler).toContain("flagString(args.flags, 'out')");
    expect(handler).toContain('writeFileSync');
    expect(handler).toContain('failDomain(error)');
    expect(handler).not.toContain('dispatch(');
    expect(handler).not.toContain('commandBatch');
  });

  it('inception check：本地读 --from，复用 checkInceptionDraft，有 blocking 时退出码 1', () => {
    const source = mainSource();
    const start = source.indexOf("async 'inception check'(ctx, args)");
    const end = source.indexOf("async 'inception propose'(ctx, args)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);

    expect(handler).toContain('readFileSync(file');
    expect(handler).toContain('checkInceptionDraft(');
    expect(handler).toContain("flagString(args.flags, 'from')");
    expect(handler).toContain("flagBool(args.flags, 'json')");
    expect(handler).toContain('process.exitCode = 1');
    // 只读：不派发命令、不落提案。
    expect(handler).not.toContain('dispatch(');
    expect(handler).not.toContain('commandBatch');
  });

  it('inception propose --dry-run 复用 checkInceptionDraft', () => {
    const source = mainSource();
    const start = source.indexOf("async 'inception propose'(ctx, args)");
    const end = source.indexOf("async 'plan init'(ctx, args)", start);
    const handler = source.slice(start, end);
    expect(handler).toContain('checkInceptionDraft(');
  });
});

describe('inception context CLI 接线', () => {
  it('inception context：--source / --limit / --json / --out 正确解析', () => {
    const args = parseArgv([
      'inception',
      'context',
      'V1.0',
      '--source',
      'source-1',
      '--limit',
      '5',
      '--out',
      'inception-context.json',
      '--json',
    ]);
    expect(args.positionals).toEqual(['inception', 'context', 'V1.0']);
    expect(flagString(args.flags, 'source')).toBe('source-1');
    expect(flagNumber(args.flags, 'limit')).toBe(5);
    expect(flagString(args.flags, 'out')).toBe('inception-context.json');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('帮助与子命令分派注册 inception context', () => {
    const source = mainSource();
    expect(source).toContain("first === 'inception' && second === 'context'");
    expect(source).toContain("async 'inception context'(ctx, args)");
    expect(source).toContain('inception context <版本>');
    expect(source).toContain('--source <来源>');
  });

  it('inception context：只读投影，支持 --source / --limit / --json / --out，不写命令', () => {
    const source = mainSource();
    const start = source.indexOf("async 'inception context'(ctx, args)");
    const end = source.indexOf('* 起始提案：inception-draft/v1', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);

    expect(handler).toContain('buildInceptionContext(');
    expect(handler).toContain("flagString(args.flags, 'source')");
    expect(handler).toContain("flagNumber(args.flags, 'limit')");
    expect(handler).toContain("flagString(args.flags, 'out')");
    expect(handler).toContain('writeFileSync');
    expect(handler).toContain('failDomain(error)');
    // 只读：不派发命令、不落提案。
    expect(handler).not.toContain('dispatch(');
    expect(handler).not.toContain('commandBatch');
    expect(handler).not.toContain('record_proposal');
  });
});
