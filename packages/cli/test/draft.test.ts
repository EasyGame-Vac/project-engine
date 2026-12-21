import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

function mainSource(): string {
  return readFileSync(fileURLToPath(new URL('../src/main.ts', import.meta.url)), 'utf8');
}

/**
 * CLI 处理器是 core 的薄接线：分阶段 / 增量 / 缺口拒绝的领域行为在 core 测试里端到端覆盖。
 * 这里锁定 draft propose 的 CLI 语法、帮助与"只落一条提案、不批准不应用"的接线约束。
 */
describe('draft propose 参数', () => {
  it('位置参数是草案文件，--phase / --id / --reason / --intent / --dry-run / --json 正确解析', () => {
    const args = parseArgv([
      'draft',
      'propose',
      'draft.json',
      '--phase',
      'wiring',
      '--id',
      'proposal-1',
      '--reason',
      '结构已应用，接线成案',
      '--intent',
      '把目标挂上事项',
      '--dry-run',
      '--json',
    ]);
    expect(args.positionals).toEqual(['draft', 'propose', 'draft.json']);
    expect(flagString(args.flags, 'phase')).toBe('wiring');
    expect(flagString(args.flags, 'id')).toBe('proposal-1');
    expect(flagString(args.flags, 'reason')).toBe('结构已应用，接线成案');
    expect(flagString(args.flags, 'intent')).toBe('把目标挂上事项');
    expect(flagBool(args.flags, 'dry-run')).toBe(true);
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('支持 --key=value 形式；缺值 flag 保持 boolean 交给处理器显式报错', () => {
    const inline = parseArgv([
      'draft',
      'propose',
      'draft.json',
      '--phase=structure',
      '--id=proposal-2',
      '--reason=先成案结构',
    ]);
    expect(inline.positionals).toEqual(['draft', 'propose', 'draft.json']);
    expect(flagString(inline.flags, 'phase')).toBe('structure');
    expect(flagString(inline.flags, 'id')).toBe('proposal-2');
    expect(flagString(inline.flags, 'reason')).toBe('先成案结构');

    const missing = parseArgv(['draft', 'propose', 'draft.json', '--phase', '--id']);
    expect(flagString(missing.flags, 'phase')).toBeUndefined();
    expect(missing.flags['phase']).toBe(true);
    expect(flagString(missing.flags, 'id')).toBeUndefined();
    expect(missing.flags['id']).toBe(true);
  });
});

describe('draft propose CLI 接线', () => {
  it('帮助与子命令分派注册 draft propose，帮助显式写阶段顺序与提案上限', () => {
    const source = mainSource();
    expect(source).toContain("async 'draft propose'(ctx, args)");
    expect(source).toContain(
      'draft propose <文件> [--phase structure|wiring] [--id <提案>] [--reason <原因>] [--intent <文本>] [--dry-run] [--json]',
    );
    expect(source).toContain('新草案默认只允许 --phase structure');
    expect(source).toContain('结构未应用时拒绝 --phase wiring');
    expect(source).toContain('提案 planId 与落地 planId 分离');
    expect(source).toContain('已有 draftKey 时走增量一条提案');
    expect(source).toContain('命令不超过提案上限 49 条');
    // draft 已在 twoWordPrefixes 中，draft propose 会被拆成两段 key。
    expect(source).toContain("'draft'");
  });

  it('draft propose 调用 core 的 compileVersionDraftProposal，并按阶段透传参数', () => {
    const source = mainSource();
    const start = source.indexOf("async 'draft propose'(ctx, args)");
    const end = source.indexOf("/** 草案校验", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain('readVersionDraft(file)');
    expect(handler).toContain('compileVersionDraftProposal(state, draft, {');
    expect(handler).toContain("flagString(args.flags, 'phase')");
    expect(handler).toContain("phaseFlag ?? 'structure'");
    expect(handler).toContain("phase !== 'structure' && phase !== 'wiring'");
    expect(handler).toContain("flagString(args.flags, 'id')");
    expect(handler).toContain("flagString(args.flags, 'reason')");
    expect(handler).toContain("flagString(args.flags, 'intent')");
    expect(handler).toContain("flagBool(args.flags, 'dry-run')");
    expect(handler).toContain('failDomain(error)');
  });

  it('blocking 缺口逐条输出 code / severity，退出码 1，不落库', () => {
    const source = mainSource();
    const start = source.indexOf("async 'draft propose'(ctx, args)");
    const end = source.indexOf("/** 草案校验", start);
    const handler = source.slice(start, end);
    expect(handler).toContain('if (!built.ok)');
    expect(handler).toContain('for (const finding of built.findings)');
    expect(handler).toContain('[${finding.severity}] ${finding.code}');
    expect(handler).toContain('process.exitCode = 1;');
    expect(handler).toContain('不会记录半成品提案');
    const blockingIndex = handler.indexOf('if (!built.ok)');
    const batchIndex = handler.indexOf('ctx.client.commandBatch');
    expect(blockingIndex).toBeGreaterThan(-1);
    expect(blockingIndex).toBeLessThan(batchIndex);
  });

  it('--dry-run 只预演且早于 commandBatch；非 dry-run 只提交一条 record_proposal', () => {
    const source = mainSource();
    const start = source.indexOf("async 'draft propose'(ctx, args)");
    const end = source.indexOf("/** 草案校验", start);
    const handler = source.slice(start, end);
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

  it('只成案：不自动批准、不自动应用、不执行内嵌命令或裁决命令', () => {
    const source = mainSource();
    const start = source.indexOf("async 'draft propose'(ctx, args)");
    const end = source.indexOf("/** 草案校验", start);
    const handler = source.slice(start, end);
    expect(handler).not.toContain('resolve_proposal');
    expect(handler).not.toContain("decision: 'approve'");
    expect(handler).not.toContain("decision: 'reject'");
    expect(handler).not.toContain('assertProposalApplicable');
    expect(handler).not.toContain('built.commands');
    expect(handler).toContain('未批准、未应用');
  });
});
