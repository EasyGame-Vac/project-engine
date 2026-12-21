import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { flagBool, flagString, parseArgv } from '../src/args.js';

/**
 * CLI 处理器是 core 的薄接线：增量包行为在 core 测试里端到端覆盖。
 * 这里只锁定 catchup 的 CLI 语法与注册，防止接线漂移。
 */
describe('catchup 参数', () => {
  it('--since / --version / --limit / --json 正确解析', () => {
    const args = parseArgv([
      'catchup',
      '--since',
      '3',
      '--version',
      'V1.0',
      '--limit',
      '5',
      '--json',
    ]);
    expect(args.positionals).toEqual(['catchup']);
    expect(flagString(args.flags, 'since')).toBe('3');
    expect(flagString(args.flags, 'version')).toBe('V1.0');
    expect(flagString(args.flags, 'limit')).toBe('5');
    expect(flagBool(args.flags, 'json')).toBe(true);
  });

  it('支持 --key=value 形式', () => {
    const args = parseArgv(['catchup', '--since=0', '--limit=2']);
    expect(flagString(args.flags, 'since')).toBe('0');
    expect(flagString(args.flags, 'limit')).toBe('2');
  });

  it('缺值 flag 保持 boolean：处理器据此显式报错而不是静默取默认值', () => {
    const args = parseArgv(['catchup', '--since', '--limit']);
    expect(flagString(args.flags, 'since')).toBeUndefined();
    expect(args.flags['since']).toBe(true);
    expect(flagString(args.flags, 'limit')).toBeUndefined();
    expect(args.flags['limit']).toBe(true);
  });

  it('接线：帮助与处理器都注册了 catchup', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain('catchup [--since <revision>] [--version <版本>] [--limit N] [--json]');
    expect(source).toContain('async catchup(');
    expect(source).toContain('buildCatchup');
    expect(source).toContain('renderCatchup');
  });

  it('分节显示名覆盖 work / judgment / acceptance / risk / agent / delivery / promise，渲染器仍按 CATCHUP_SECTIONS 通用排版', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain("work: '工作'");
    expect(source).toContain("judgment: '判断'");
    expect(source).toContain("acceptance: '验收'");
    expect(source).toContain("risk: '风险'");
    expect(source).toContain("agent: 'Agent 活动'");
    expect(source).toContain("delivery: '交付'");
    expect(source).toContain("promise: '承诺'");
    expect(source).toContain('for (const section of CATCHUP_SECTIONS)');
    // 渲染器只读 entry 上已算好的字段，不重新映射 code 或 severity。
    expect(source).toContain('${entry.severity}] ${entry.code}');
    // next 只排版核心给出的 command / todo，不在 CLI 重新推导命令。
    expect(source).toContain('${entry.command ?? entry.todo ?? entry.nextStep}');
  });

  it('brief / narrative check 参数解析：--out / --from 保持原样', () => {
    const brief = parseArgv([
      'catchup',
      'brief',
      '--since',
      '3',
      '--version',
      'V1.0',
      '--limit',
      '5',
      '--out',
      'brief.md',
    ]);
    expect(brief.positionals).toEqual(['catchup', 'brief']);
    expect(flagString(brief.flags, 'since')).toBe('3');
    expect(flagString(brief.flags, 'version')).toBe('V1.0');
    expect(flagString(brief.flags, 'limit')).toBe('5');
    expect(flagString(brief.flags, 'out')).toBe('brief.md');

    const check = parseArgv([
      'catchup',
      'narrative',
      'check',
      '--from',
      'narrative.json',
      '--since',
      '2',
      '--json',
    ]);
    expect(check.positionals).toEqual(['catchup', 'narrative', 'check']);
    expect(flagString(check.flags, 'from')).toBe('narrative.json');
    expect(flagString(check.flags, 'since')).toBe('2');
    expect(flagBool(check.flags, 'json')).toBe(true);
  });

  it('接线：catchup brief 与 narrative check 在同一处理器内，brief 只写本地、check 不写库', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    expect(source).toContain(
      'catchup brief [--since <revision>] [--version <版本>] [--limit N] [--out <文件>]',
    );
    expect(source).toContain(
      'catchup narrative check --from <文件> [--since <revision>] [--json]',
    );
    expect(source).toContain("if (sub === 'brief')");
    expect(source).toContain("if (sub === 'narrative')");
    expect(source).toContain("args.positionals[1] !== 'check'");
    expect(source).toContain('renderCatchupMarkdown(packet)');
    expect(source).toContain('validateCatchupNarrative(packet, parsed)');

    const briefBlock = source.slice(
      source.indexOf("if (sub === 'brief')"),
      source.indexOf("if (sub === 'narrative')"),
    );
    // --out 只写本地文件，不经过后端命令。
    expect(briefBlock).toContain('writeFileSync(out');
    expect(briefBlock).not.toContain('sendCommand');

    const narrativeBlock = source.slice(
      source.indexOf("if (sub === 'narrative')"),
      source.indexOf("if (sub !== undefined)"),
    );
    // 叙事只校验：不保存、不写库、不改 revision、不并入包。
    expect(narrativeBlock).not.toContain('sendCommand');
    expect(narrativeBlock).not.toContain('dispatch');
    expect(narrativeBlock).toContain('process.exitCode = 1');
  });
});

describe('report 参数与接线', () => {
  it('report record / list / show 参数解析', () => {
    const record = parseArgv([
      'report',
      'record',
      'V1.0',
      '--label',
      '周一',
      '--reason',
      '周会',
    ]);
    expect(record.positionals).toEqual(['report', 'record', 'V1.0']);
    expect(flagString(record.flags, 'label')).toBe('周一');
    expect(flagString(record.flags, 'reason')).toBe('周会');

    const list = parseArgv(['report', 'list', '--json']);
    expect(list.positionals).toEqual(['report', 'list']);
    expect(flagBool(list.flags, 'json')).toBe(true);

    const show = parseArgv(['report', 'show', 'report-1', '--compare', 'report-2']);
    expect(show.positionals).toEqual(['report', 'show', 'report-1']);
    expect(flagString(show.flags, 'compare')).toBe('report-2');
  });

  it('接线：report 子命令、命令层写入与 catchup 默认锚点都已注册', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../src/main.ts', import.meta.url)),
      'utf8',
    );
    // 帮助与处理器。
    expect(source).toContain('report record [<版本>] --label <标签> --reason <原因>');
    expect(source).toContain('report list [--json]');
    expect(source).toContain('report show <id> [--compare <id>] [--json]');
    expect(source).toContain("async 'report record'(");
    expect(source).toContain("async 'report list'(");
    expect(source).toContain("async 'report show'(");
    // 写入仍走命令层；快照只读回，不在 CLI 重算。
    expect(source).toContain("type: 'record_report'");
    expect(source).toContain('projectReportCheckpoints');
    expect(source).toContain('latestReportCheckpoint');
    expect(source).toContain('diffReportSnapshots');
    // catchup 缺省锚点：--since 显式优先，否则同范围最近快照，最后才是 0。
    expect(source).toContain('resolveCatchupAnchor');
    expect(source).toContain('if (explicit !== undefined)');
    expect(source).toContain('latestReportCheckpoint(state, catchupVersionId(state, version))');
    expect(source).toContain('没有同范围汇报快照，从 revision 0 开始');
  });
});
