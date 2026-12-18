import { describe, expect, it } from 'vitest';
import {
  ANSWER_DRAFT_SCHEMA_VERSION,
  ProjectService,
  buildAskContext,
  createSequentialIds,
  createSteppingClock,
} from '@project-engine/core';
import {
  ASK_SECTION_TITLES,
  askFacts,
  askPackSummary,
  askSectionViews,
  checkAskDraft,
  renderAskContextText,
} from '../src/pages/Ask';

/**
 * 问项目页的纯展示与校验入口测试。
 * 事实包、引用判定、提案命令都来自 core；这里只锁定页面的分节 / 空态 / 截断展示与映射。
 */

const FIXED_START = '2026-12-01T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T2 问项目', status: 'in_progress' },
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
  const events = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name, status: 'in_progress' },
  });
  const itemId = events.find((event) => event.type === 'item.created')?.nodeId;
  if (!itemId) throw new Error('缺少 item.created 事件');
  return itemId;
}

function ask(svc: ProjectService, question: string) {
  return buildAskContext(svc.state, question, { generatedAt: svc.state.project.updatedAt });
}

interface DraftOptions {
  baseRevision: number;
  question?: string;
  citations?: string[];
  commandNodeId?: string;
  expectedRevision?: number;
}

function answerDraft(citation: string, itemId: string, options: DraftOptions) {
  return {
    schemaVersion: ANSWER_DRAFT_SCHEMA_VERSION,
    question: options.question ?? '登录',
    baseRevision: options.baseRevision,
    claims: [
      {
        text: '登录事项存在',
        citations: options.citations ?? [citation],
      },
    ],
    action: {
      reason: '记录问答提案',
      commands: [
        {
          type: 'add_progress_record',
          nodeId: options.commandNodeId ?? itemId,
          kind: 'implementation',
          content: '问答提案',
        },
      ],
      ...(options.expectedRevision === undefined
        ? {}
        : { expectedRevision: options.expectedRevision }),
    },
  };
}

describe('ask-context 分节展示', () => {
  it('按固定顺序输出 8 个事实分节，并带 core 的 fact id 与来源', () => {
    const svc = makeService();
    const item = addItem(svc);
    const context = ask(svc, '登录');

    const views = askSectionViews(context);
    expect(views.map((view) => view.id)).toEqual([
      'entities',
      'focus',
      'blocking',
      'pending',
      'evidence',
      'changes',
      'events',
      'memory',
    ]);
    expect(views.map((view) => view.title)).toEqual(
      views.map((view) => ASK_SECTION_TITLES[view.id]),
    );
    const entity = views[0]!.section.facts.find((fact) => fact.id === `node:${item}`);
    expect(entity?.kind).toBe('node');
    expect(entity?.label).toBe('登录');
  });

  it('未匹配实体时给出显式空态与 unknown 码，不伪造事实', () => {
    const svc = makeService();
    const context = ask(svc, '完全不存在的问题');
    const summary = askPackSummary(context);
    const entities = askSectionViews(context)[0]!;

    expect(entities.empty).toBe(true);
    expect(entities.truncation).toBeNull();
    expect(summary.unknownCodes).toContain('no_matching_entity');
    expect(summary.unknownCodes).toContain('no_focus_version');
  });

  it('超过单节上限时标记截断并保留 core 的 total / kept / limit', () => {
    const svc = makeService();
    for (let index = 1; index <= 13; index += 1) addItem(svc, `登录 ${index}`);
    const context = ask(svc, '登录');
    const entities = askSectionViews(context)[0]!;

    expect(entities.section.total).toBeGreaterThan(entities.section.limit);
    expect(entities.section.kept).toBe(entities.section.limit);
    expect(entities.section.truncated).toBe(true);
    expect(entities.truncation).toContain('已截断');
    expect(askPackSummary(context).truncated).toContain('entities');
  });

  it('复制文本与 CLI 同序：固定分节、空分节显式（无）、末尾未知与提示', () => {
    const svc = makeService();
    const text = renderAskContextText(ask(svc, '完全不存在的问题'));
    const titles = [
      '实体：',
      '焦点：',
      '阻塞：',
      '待决事项：',
      '证据与检查：',
      '最近改动：',
      '相关事件：',
      '记忆：',
      '未知：',
      '提示：',
      '回答合同：',
    ];
    const positions = titles.map((title) => text.indexOf(title));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(text).toContain('  （无）');
  });
});

describe('回答草案校验', () => {
  function fixture() {
    const svc = makeService();
    const item = addItem(svc);
    const context = ask(svc, '登录');
    const citation = askFacts(context).find((fact) => fact.id === `node:${item}`)?.id;
    if (!citation) throw new Error('事实包里缺少 node 事实');
    return { svc, item, citation };
  }

  it('合法回答映射 claim → 引用事实，并生成一条 record_proposal', () => {
    const { svc, item, citation } = fixture();
    const check = checkAskDraft({
      state: svc.state,
      draftText: JSON.stringify(
        answerDraft(citation, item, { baseRevision: svc.state.project.revision }),
      ),
      proposalId: 'proposal:web-ask-ok',
      actorId: 'tester',
    });

    expect(check.kind).toBe('checked');
    if (check.kind !== 'checked') return;
    expect(check.result.ok).toBe(true);
    expect(check.claims[0]?.citations[0]).toMatchObject({
      id: citation,
      dangling: false,
    });
    expect(check.claims[0]?.citations[0]?.fact?.id).toBe(citation);
    expect(check.baseline).toEqual({
      baseRevision: svc.state.project.revision,
      expectedRevision: null,
      currentRevision: svc.state.project.revision,
      stale: false,
      staleAnswer: false,
    });
    expect(check.unknownCitations).toEqual([]);
    if (check.result.ok) expect(check.result.command.type).toBe('record_proposal');
  });

  it('悬空引用来自 core 的 unknown_fact，不被页面当成有效事实', () => {
    const { svc, item, citation } = fixture();
    const check = checkAskDraft({
      state: svc.state,
      draftText: JSON.stringify(
        answerDraft(citation, item, {
          baseRevision: svc.state.project.revision,
          citations: ['node:missing'],
        }),
      ),
      proposalId: 'proposal:web-ask-dangling',
      actorId: 'tester',
    });

    expect(check.kind).toBe('checked');
    if (check.kind !== 'checked') return;
    expect(check.result.ok).toBe(false);
    expect(check.result.findings.map((finding) => finding.code)).toContain('unknown_fact');
    expect(check.claims[0]?.citations[0]).toMatchObject({
      id: 'node:missing',
      fact: null,
      dangling: true,
    });
    expect(check.unknownCitations).toEqual(['node:missing']);
  });

  it('基线过期由 core 的 baseline_stale 标记，并拒绝记录提案', () => {
    const { svc, item, citation } = fixture();
    const staleRevision = Math.max(0, svc.state.project.revision - 1);
    const check = checkAskDraft({
      state: svc.state,
      draftText: JSON.stringify(
        answerDraft(citation, item, {
          baseRevision: svc.state.project.revision,
          expectedRevision: staleRevision,
        }),
      ),
      proposalId: 'proposal:web-ask-stale',
      actorId: 'tester',
    });

    expect(check.kind).toBe('checked');
    if (check.kind !== 'checked') return;
    expect(check.result.ok).toBe(false);
    expect(check.baseline).toMatchObject({
      expectedRevision: staleRevision,
      currentRevision: svc.state.project.revision,
      stale: true,
    });
    expect(check.result.findings.map((finding) => finding.code)).toContain('baseline_stale');
  });

  it('回答基线过期：stale_answer 阻断，引用仍在时给 stale_fact 警告', () => {
    const { svc, item, citation } = fixture();
    const baseRevision = svc.state.project.revision;
    svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name: '新事项', status: 'in_progress' },
    });
    const check = checkAskDraft({
      state: svc.state,
      draftText: JSON.stringify(answerDraft(citation, item, { baseRevision })),
      proposalId: 'proposal:web-ask-stale-answer',
      actorId: 'tester',
    });

    expect(check.kind).toBe('checked');
    if (check.kind !== 'checked') return;
    expect(check.result.ok).toBe(false);
    const codes = check.result.findings.map((finding) => finding.code);
    expect(codes).toContain('stale_answer');
    expect(codes).toContain('stale_fact');
    expect(
      check.result.findings.find((finding) => finding.code === 'stale_answer')?.severity,
    ).toBe('blocking');
    expect(
      check.result.findings.find((finding) => finding.code === 'stale_fact')?.severity,
    ).toBe('warning');
    expect(check.claims[0]?.citations[0]).toMatchObject({
      id: citation,
      dangling: false,
      stale: true,
    });
    expect(check.staleCitations).toEqual([citation]);
    expect(check.baseline.staleAnswer).toBe(true);
  });

  it('缺 action 时仍展示 claim 映射，但不产生可提交命令', () => {
    const { svc, item, citation } = fixture();
    const draft = answerDraft(citation, item, {
      baseRevision: svc.state.project.revision,
    }) as Record<string, unknown>;
    delete draft['action'];
    const check = checkAskDraft({
      state: svc.state,
      draftText: JSON.stringify(draft),
      proposalId: 'proposal:web-ask-no-action',
      actorId: 'tester',
    });

    expect(check.kind).toBe('checked');
    if (check.kind !== 'checked') return;
    expect(check.result.ok).toBe(false);
    expect(check.result.findings.map((finding) => finding.code)).toContain('missing_action');
    expect(check.claims[0]?.citations[0]?.fact?.id).toBe(citation);
  });

  it('action 命令非法时由 core 的 plan 预演报错，页面不自行放行', () => {
    const { svc, item, citation } = fixture();
    const check = checkAskDraft({
      state: svc.state,
      draftText: JSON.stringify(
        answerDraft(citation, item, {
          baseRevision: svc.state.project.revision,
          commandNodeId: 'node:missing',
        }),
      ),
      proposalId: 'proposal:web-ask-bad-command',
      actorId: 'tester',
    });

    expect(check.kind).toBe('checked');
    if (check.kind !== 'checked') return;
    expect(check.result.ok).toBe(false);
    expect(check.result.findings.some((finding) => finding.commandIndex !== null)).toBe(true);
  });

  it('非法 JSON 与非法草案结构分别给出显式错误', () => {
    const { svc } = fixture();
    const invalidJson = checkAskDraft({
      state: svc.state,
      draftText: '{',
      proposalId: 'proposal:web-ask-json',
      actorId: 'tester',
    });
    expect(invalidJson.kind).toBe('json-error');

    const invalidDraft = checkAskDraft({
      state: svc.state,
      draftText: JSON.stringify({ schemaVersion: 'answer-draft/v0' }),
      proposalId: 'proposal:web-ask-shape',
      actorId: 'tester',
    });
    expect(invalidDraft.kind).toBe('draft-error');
    if (invalidDraft.kind === 'draft-error') {
      expect(invalidDraft.message).toContain('schemaVersion');
    }

    const noBaseRevision = answerDraft('node:missing', svc.rootId, {
      baseRevision: svc.state.project.revision,
    }) as Record<string, unknown>;
    delete noBaseRevision['baseRevision'];
    const missingBase = checkAskDraft({
      state: svc.state,
      draftText: JSON.stringify(noBaseRevision),
      proposalId: 'proposal:web-ask-base-missing',
      actorId: 'tester',
    });
    expect(missingBase.kind).toBe('draft-error');
    if (missingBase.kind === 'draft-error') {
      expect(missingBase.message).toContain('baseRevision');
    }
  });
});
