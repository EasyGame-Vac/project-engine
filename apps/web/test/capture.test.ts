import { describe, expect, it } from 'vitest';
import {
  CAPTURE_DRAFT_SCHEMA_VERSION,
  ProjectService,
  buildCaptureContext,
  buildCaptureProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  type Command,
} from '@project-engine/core';
import {
  CAPTURE_CHANGE_EMPTY_TEXT,
  CAPTURE_INQUIRY_EMPTY_TEXT,
  CAPTURE_MEMORY_EMPTY_TEXT,
  CAPTURE_RECORD_EMPTY_TEXT,
  CAPTURE_TURN_EMPTY_TEXT,
  captureChangeLine,
  captureCommandPreview,
  captureDraftPreviewText,
  captureEmptyStates,
  captureErrorText,
  captureProposalView,
  captureRecordMeta,
  captureSectionCounts,
  captureTurnView,
  captureWindowSummary,
  parseCaptureDraftText,
  parseCaptureSince,
  truncateCaptureText,
} from '../src/pages/capture';

/**
 * 纯展示函数测试：since 解析 / 窗口摘要 / 空态 / 分节计数 / 草案文本 / 截断。
 * 末尾用真实 core 投影与提案预演验证「字段来自 core 输出」，页面不重算规则。
 */

const FIXED_START = '2026-12-01T09:00:00.000Z';
const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T2 收工归档', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function addItem(svc: ProjectService, name = '登录'): string {
  const created = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name, status: 'in_progress' },
  });
  const itemId = created.find((event) => event.type === 'item.created')?.nodeId;
  if (!itemId) throw new Error('缺少 item.created 事件');
  return itemId;
}

function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'capture-propose', type: 'agent' },
  });
}

describe('since 输入解析', () => {
  it('空输入表示从项目开始，数字转成 revision', () => {
    expect(parseCaptureSince('')).toEqual({ ok: true, value: null });
    expect(parseCaptureSince('  ')).toEqual({ ok: true, value: null });
    expect(parseCaptureSince('0')).toEqual({ ok: true, value: 0 });
    expect(parseCaptureSince(' 7 ')).toEqual({ ok: true, value: 7 });
  });

  it('非整数 / 负数 / 小数显式失败，不静默兜底', () => {
    for (const text of ['abc', '-1', '1.5', '1e3']) {
      const result = parseCaptureSince(text);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain('since');
    }
  });
});

describe('窗口摘要与空态', () => {
  it('空窗口显式给空态与截断信息', () => {
    const summary = captureWindowSummary({
      sinceRevision: 0,
      currentRevision: 3,
      changes: { entries: [], total: 0, truncated: false },
      turns: { entries: [], total: 0, truncated: false },
    });

    expect(summary).toMatchObject({
      sinceRevision: 0,
      currentRevision: 3,
      sinceLabel: '从项目开始（全部历史）',
      revisionLabel: 'revision 0 → 3',
      empty: true,
    });
    expect(summary.changes).toMatchObject({
      empty: true,
      emptyText: CAPTURE_CHANGE_EMPTY_TEXT,
      truncatedText: null,
    });
    expect(summary.turns).toMatchObject({
      empty: true,
      emptyText: CAPTURE_TURN_EMPTY_TEXT,
      truncatedText: null,
    });
  });

  it('截断提示只搬运 total 与已显示条数', () => {
    const summary = captureWindowSummary({
      sinceRevision: 5,
      currentRevision: 9,
      changes: { entries: [], total: 3, truncated: true },
      turns: { entries: [], total: 1, truncated: false },
    });

    expect(summary.sinceLabel).toBe('自 revision 5 之后');
    expect(summary.empty).toBe(false);
    expect(summary.changes.truncatedText).toBe('仅显示最近 0 条，共 3 条（已截断）');
    expect(summary.turns.truncatedText).toBe('仅显示最近 0 条，共 1 条（已截断）');
  });
});

describe('分节计数与命令预览', () => {
  const commands: Command[] = [
    { type: 'set_progress', nodeId: 'i', value: 0.5 },
    { type: 'add_progress_record', nodeId: 'i', kind: 'implementation', content: '完成' },
    {
      type: 'record_change',
      itemId: 'i',
      commit: 'abcdef1',
      summary: '改动',
      files: [{ path: 'a.ts' }],
    },
    { type: 'record_conclusion', kind: 'note', text: '结论', scope: 'project' },
    {
      type: 'record_inquiry',
      scope: 'item',
      scopeId: 'i',
      question: '做不做？',
      options: [{ label: '做' }],
      blocking: false,
    },
  ];

  it('按 core 五节顺序计数', () => {
    const counts = captureSectionCounts(commands);
    expect(counts.map((entry) => [entry.section, entry.count])).toEqual([
      ['progress', 1],
      ['record', 1],
      ['changes', 1],
      ['conclusions', 1],
      ['inquiries', 1],
    ]);
    expect(counts[0]!.commandType).toBe('set_progress');
  });

  it('白名单外的命令直接失败，不猜分节', () => {
    expect(() =>
      captureSectionCounts([{ type: 'create_node', parentId: 'p', input: { name: 'x' } }]),
    ).toThrow('白名单外');
  });

  it('命令预览超限时显式截断', () => {
    const preview = captureCommandPreview(commands, 2);
    expect(preview).toMatchObject({ shown: 2, total: 5, truncated: true });
    expect(preview.lines).toEqual(['[1] set_progress（进度）', '[2] add_progress_record（推进记录）']);
    expect(preview.truncatedText).toBe('仅预览前 2 条，共 5 条（已截断）');
    expect(captureCommandPreview(commands).truncated).toBe(false);
    expect(() => captureCommandPreview(commands, 0)).toThrow('正整数');
  });
});

describe('草案文本解析与截断', () => {
  it('空文本与非法 JSON 显式失败，合法 JSON 原样返回', () => {
    expect(parseCaptureDraftText('   ')).toMatchObject({ ok: false, kind: 'empty' });

    const invalid = parseCaptureDraftText('{');
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(invalid.kind).toBe('json');
    expect(invalid.message).toContain('JSON 解析失败');

    expect(parseCaptureDraftText('{"item":"x"}')).toEqual({
      ok: true,
      draft: { item: 'x' },
      length: 12,
    });
  });

  it('超过上限保留开头并显式标记，原长不丢', () => {
    expect(truncateCaptureText('abcdef', 4)).toEqual({
      text: 'abcd',
      truncated: true,
      originalLength: 6,
    });
    expect(truncateCaptureText('abc', 3)).toEqual({
      text: 'abc',
      truncated: false,
      originalLength: 3,
    });
    expect(() => truncateCaptureText('abc', 0)).toThrow('正整数');
    expect(() => truncateCaptureText('abc', 1.5)).toThrow('正整数');
  });

  it('草案单行预览：压缩空白、空占位、超长加省略号', () => {
    expect(captureDraftPreviewText('  {\n  "item": "x"\n}  ')).toBe('{ "item": "x" }');
    expect(captureDraftPreviewText('   ')).toBe('（未粘贴草案）');
    expect(captureDraftPreviewText('abcdef', 4)).toBe('abcd…');
  });

  it('错误文案保留领域 code', () => {
    expect(captureErrorText(Object.assign(new Error('坏输入'), { code: 'INVALID_ARGUMENT' }))).toBe(
      'INVALID_ARGUMENT：坏输入',
    );
    expect(captureErrorText('plain')).toBe('plain');
  });
});

describe('与 core capture-context/v1 / capture-draft/v1 同源', () => {
  it('零事件事项：改动 / 回合 / 记录 / 记忆 / 问询都有显式空态', () => {
    const svc = makeService();
    const item = addItem(svc);

    const capture = buildCaptureContext(svc.state, item, { generatedAt: GENERATED_AT });
    expect(captureWindowSummary(capture.window).empty).toBe(true);
    expect(captureEmptyStates(capture)).toEqual({
      changes: CAPTURE_CHANGE_EMPTY_TEXT,
      turns: CAPTURE_TURN_EMPTY_TEXT,
      records: CAPTURE_RECORD_EMPTY_TEXT,
      memory: CAPTURE_MEMORY_EMPTY_TEXT,
      inquiries: CAPTURE_INQUIRY_EMPTY_TEXT,
    });
  });

  it('窗口内的改动与回合来自 core，since 前进后归零', () => {
    const svc = makeService();
    const item = addItem(svc);
    const roundStart = svc.revision;
    const planned = new ProjectService(svc.state, {
      context: {
        ids: createSequentialIds(9000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'agent', type: 'agent' },
        plan: { id: `work:${item}:${roundStart}`, reason: '本回合' },
      },
    });
    planned.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '回合内推进',
    });
    planned.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'abcdef1',
      summary: '第一次改动',
      files: [{ path: 'a.ts' }],
    });

    const inWindow = buildCaptureContext(planned.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: roundStart,
    });
    const summary = captureWindowSummary(inWindow.window);
    expect(summary).toMatchObject({ sinceRevision: roundStart, empty: false });
    expect(summary.changes.total).toBe(1);
    expect(summary.turns.total).toBe(1);
    expect(captureEmptyStates(inWindow)).toMatchObject({ changes: null, turns: null });

    const turn = captureTurnView(inWindow.window.turns.entries[0]!);
    expect(turn).toMatchObject({
      revision: roundStart,
      workPlanId: `work:${item}:${roundStart}`,
      handoffLabel: '回流待处理',
    });
    expect(turn.commandTypesText).toContain('add_progress_record');
    expect(captureRecordMeta(inWindow.records[0]!)).toContain('实现性推进');
    expect(captureChangeLine(inWindow.window.changes.entries[0]!)).toContain('abcdef1');

    const afterWindow = buildCaptureContext(planned.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: planned.state.project.revision,
    });
    expect(captureWindowSummary(afterWindow.window).empty).toBe(true);
  });

  it('草案预演：五节计数与命令都来自 buildCaptureProposalCommand', () => {
    const svc = makeService();
    const item = addItem(svc);

    const result = buildCaptureProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: CAPTURE_DRAFT_SCHEMA_VERSION,
          item,
          reason: '收工整理',
          progress: { value: 0.5 },
          record: { kind: 'implementation', content: '完成登录' },
          changes: [{ commit: 'abcdef1', summary: '实现登录', files: [{ path: 'src/login.ts' }] }],
          conclusions: [{ kind: 'note', text: '复用会话', scope: 'project' }],
          inquiries: [{ question: '会话多久过期？', options: ['30 分钟', '7 天'], blocking: false }],
        },
        proposalId: 'proposal-web-capture-1',
      },
      context(),
    );

    expect(result.ok).toBe(true);
    const view = captureProposalView(result);
    expect(view).toMatchObject({
      ok: true,
      proposalId: 'proposal-web-capture-1',
      totalCommands: 5,
      blocking: 0,
      warning: 0,
    });
    expect(view.sections.map((entry) => [entry.section, entry.count])).toEqual([
      ['progress', 1],
      ['record', 1],
      ['changes', 1],
      ['conclusions', 1],
      ['inquiries', 1],
    ]);
    expect(view.commandPreview.truncated).toBe(false);
    expect(view.diffText).toMatch(/^\+\d+ ~\d+ -\d+$/);
  });

  it('草案未通过时 findings 原样展示，差异为空', () => {
    const svc = makeService();
    const item = addItem(svc);

    const result = buildCaptureProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: CAPTURE_DRAFT_SCHEMA_VERSION,
          item,
          reason: '越界进度',
          progress: { value: 2 },
        },
        proposalId: 'proposal-web-capture-2',
      },
      context(),
    );

    expect(result.ok).toBe(false);
    const view = captureProposalView(result);
    expect(view.ok).toBe(false);
    expect(view.diffText).toBeNull();
    expect(view.findings.length).toBeGreaterThan(0);
    expect(view.findings.some((finding) => finding.severity === 'blocking')).toBe(true);
  });
});
