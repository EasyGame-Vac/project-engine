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
  it('帮助与子命令分派注册 source / source add / source show', () => {
    const source = mainSource();
    expect(source).toContain("first === 'source' && (second === 'add' || second === 'show')");
    expect(source).toContain('async source(ctx, args)');
    expect(source).toContain("async 'source add'(ctx, args)");
    expect(source).toContain("async 'source show'(ctx, args)");
    expect(source).toContain('source add --from <文件>|--text <文本> --title <标题>');
    expect(source).toContain('source show <来源> [--json]');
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
});
