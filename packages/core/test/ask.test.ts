import { describe, expect, it } from 'vitest';
import {
  ASK_CONTEXT_SCHEMA_VERSION,
  ASK_FACT_PREFIXES,
  ASK_FACT_SECTION_IDS,
  ASK_FACT_TOTAL_LIMIT,
  ASK_SECTION_IDS,
  ANSWER_DRAFT_SCHEMA_VERSION,
  askFactIds,
  assertAskUnknowns,
  buildAskContext,
  buildAskProposalCommand,
  classifyAskQuestion,
  createSystemContext,
  parseAnswerDraft,
  projectProposals,
  type AskContext,
  type ProjectState,
} from '../src/index.js';
import { addNode, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Service = ReturnType<typeof makeService>;

function addVersion(svc: Service, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function ask(
  state: ProjectState,
  question: string,
  options: Partial<Parameters<typeof buildAskContext>[2]> = {},
): AskContext {
  return buildAskContext(state, question, { generatedAt: GENERATED_AT, ...options });
}

function proposalContext() {
  const svc = makeService();
  const version = addVersion(svc, 'V1 登录');
  const item = addNode(svc, version, '登录');
  return { svc, version, item };
}

describe('问答上下文 ask-context/v1', () => {
  it('同一 revision、同一问题连续执行输出完全一致，generatedAt 由调用方注入', () => {
    const { svc, version, item } = proposalContext();

    const first = ask(svc.state, '为什么登录卡住', { version });
    const second = ask(svc.state, '为什么登录卡住', { version });

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.generatedAt).toBe(GENERATED_AT);
    expect(first.schemaVersion).toBe(ASK_CONTEXT_SCHEMA_VERSION);
    expect(first.revision).toBe(svc.state.project.revision);
    expect(first.focusVersionId).toBe(version);
    expect(first.entities.facts.some((entry) => entry.id === `node:${item}`)).toBe(true);
  });

  it('固定分节顺序，事实 id 唯一且只用允许的前缀', () => {
    const { svc, version } = proposalContext();
    const context = ask(svc.state, '登录 收工', { version });

    expect(Object.keys(context).slice(-ASK_SECTION_IDS.length)).toEqual([...ASK_SECTION_IDS]);

    const ids = [...askFactIds(context)];
    expect(new Set(ids).size).toBe(ids.length);
    const prefixes = new Set<string>(ASK_FACT_PREFIXES);
    for (const id of ids) {
      const prefix = id.slice(0, id.indexOf(':'));
      expect(prefixes.has(prefix)).toBe(true);
    }
  });

  it('固定关键词分类：阻塞 / 待决 / 证据 / 改动 / 记忆 / 通用', () => {
    expect(classifyAskQuestion('为什么登录卡住').category).toBe('blocked');
    expect(classifyAskQuestion('还有哪些问询待决').category).toBe('pending');
    expect(classifyAskQuestion('验收条件检查通过了吗').category).toBe('evidence');
    expect(classifyAskQuestion('最近有什么改动').category).toBe('change');
    expect(classifyAskQuestion('记忆里的结论').category).toBe('memory');
    expect(classifyAskQuestion('随便说点什么').category).toBe('general');
  });

  it('阻塞分节来自依赖事实：id 是 dependency:<前置>-><事项>，并带根因', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const prerequisite = addNode(svc, version, '接口');
    const dependent = addNode(svc, version, '登录');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: dependent });

    const context = ask(svc.state, '登录卡住', { version });

    expect(context.category).toBe('blocked');
    expect(context.blocking.facts.map((entry) => entry.id)).toContain(
      `dependency:${prerequisite}->${dependent}`,
    );
    expect(context.blocking.facts.some((entry) => entry.id === `node:${prerequisite}`)).toBe(true);
  });

  it('重复 id 去重：同一事实不会因为多个来源出现两次', () => {
    const { svc, version } = proposalContext();
    const context = ask(svc.state, 'V1 登录 登录', { version });
    const ids = [...askFactIds(context)];

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => id === `version:${version}`)).toHaveLength(1);
  });

  it('没有实体命中时显式进入未知，不伪造事实', () => {
    const svc = makeService();
    const context = ask(svc.state, '完全不存在的问题');

    expect(context.entities.facts).toEqual([]);
    expect(context.unknown.map((entry) => entry.code)).toContain('no_matching_entity');
    expect(context.unknown.map((entry) => entry.code)).toContain('no_focus_version');
  });

  it('unknowns 只陈述不知道：类别没有相关事实时非空，清空后校验失败', () => {
    const svc = makeService();
    const context = ask(svc.state, '完全不存在的问题');

    expect(context.unknown.length).toBeGreaterThan(0);
    expect(() => assertAskUnknowns(context)).not.toThrow();
    expect(() =>
      assertAskUnknowns({ ...context, category: 'blocked', unknown: [] }),
    ).toThrow(/unknown/);
  });

  it('所有 hints 固定 heuristic: true，只是提示不是结论', () => {
    const { svc, version } = proposalContext();
    const context = ask(svc.state, '登录卡住', { version });

    expect(context.hints.length).toBeGreaterThan(0);
    expect(context.hints.every((hint) => hint.heuristic === true)).toBe(true);
  });

  it('总量预算：分节合计不超过 ASK_FACT_TOTAL_LIMIT，截断显式给出 originalLength / keptLength', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1 登录');
    const items: string[] = [];
    for (let index = 1; index <= 13; index += 1) {
      items.push(addNode(svc, version, `登录 ${index}`));
    }
    for (let index = 0; index < 10; index += 1) {
      svc.dispatch({
        type: 'create_goal',
        name: `目标 ${index}`,
        content: `目标 ${index} 内容`,
        scope: 'version',
        versionId: version,
      });
    }
    for (let index = 1; index <= 8; index += 1) {
      svc.dispatch({
        type: 'add_dependency',
        prerequisiteId: items[0]!,
        dependentId: items[index]!,
      });
    }
    for (let index = 0; index < 8; index += 1) {
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'project',
        question: `问题 ${index}？`,
        options: [{ label: '是' }, { label: '否' }],
        blocking: false,
      });
    }
    for (let index = 0; index < 8; index += 1) {
      svc.dispatch({
        type: 'record_change',
        itemId: items[index]!,
        commit: `000000${index}`.slice(-7),
        summary: `改动 ${index}`,
        files: [{ path: `src/file-${index}.ts`, additions: 1, deletions: 0 }],
      });
    }

    const context = ask(svc.state, '登录', { version });
    const sections = ASK_FACT_SECTION_IDS.map((id) => context[id]);
    const keptLength = sections.reduce((sum, section) => sum + section.keptLength, 0);
    const originalLength = sections.reduce((sum, section) => sum + section.originalLength, 0);

    expect(context.budget).toEqual({
      limit: ASK_FACT_TOTAL_LIMIT,
      truncated: true,
      originalLength,
      keptLength,
    });
    expect(keptLength).toBeLessThanOrEqual(ASK_FACT_TOTAL_LIMIT);
    expect(originalLength).toBeGreaterThan(keptLength);
    for (const section of sections) {
      expect(section.total).toBe(section.originalLength);
      expect(section.kept).toBe(section.keptLength);
      expect(section.keptLength).toBe(section.facts.length);
      expect(section.truncated).toBe(section.originalLength > section.keptLength);
    }
  });
});

describe('回答草案 answer-draft/v1 → 一条 record_proposal', () => {
  const context = createSystemContext({ actor: { id: 'ask-test', type: 'agent' } });

  function factIdOf(context: AskContext, prefix: string): string {
    const id = [...askFactIds(context)].find((entry) => entry.startsWith(`${prefix}:`));
    if (id === undefined) throw new Error(`事实包里没有 ${prefix}: 事实`);
    return id;
  }

  function draftFor(
    question: string,
    citations: string[],
    overrides: Record<string, unknown> = {},
  ) {
    return {
      schemaVersion: ANSWER_DRAFT_SCHEMA_VERSION,
      question,
      ...(overrides['baseRevision'] === undefined
        ? {}
        : { baseRevision: overrides['baseRevision'] }),
      claims: [{ text: '回答', citations }],
      action: {
        reason: '把回答里的动作记录成提案',
        commands: [
          {
            type: 'add_progress_record',
            nodeId: overrides['item'],
            kind: 'implementation',
            content: '问答提案',
          },
        ],
      },
    };
  }

  it('校验通过后只落一条提案：事件只有 plan.proposed，不批准、不应用', () => {
    const { svc, item } = proposalContext();
    const question = '登录';
    const contextPack = ask(svc.state, question);
    const citation = factIdOf(contextPack, 'node');
    const draft = draftFor(question, [citation], { item });

    const beforeRevision = svc.state.project.revision;
    const beforeEvents = svc.state.events.length;
    const beforeProgress = svc.state.progressRecords.length;

    const built = buildAskProposalCommand(
      svc.state,
      { draft, proposalId: 'proposal:ask-test' },
      context,
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.command.type).toBe('record_proposal');
    svc.dispatch(built.command);

    const newEvents = svc.state.events.slice(beforeEvents);
    expect(newEvents).toHaveLength(1);
    expect(newEvents[0]!.type).toBe('plan.proposed');
    expect(svc.state.project.revision).toBe(beforeRevision + 1);
    expect(svc.state.progressRecords).toHaveLength(beforeProgress);

    const proposal = projectProposals(svc.state).find(
      (entry) => entry.proposalId === 'proposal:ask-test',
    );
    expect(proposal?.status).toBe('proposed');
    expect(proposal?.resolution).toBeNull();
    expect(svc.state.events.some((event) => event.type === 'plan.approved')).toBe(false);
    expect(svc.state.events.some((event) => event.type === 'plan.rejected')).toBe(false);
  });

  it('answer-draft/v1 必须有 baseRevision：parse 严格校验非负整数', () => {
    const minimal = {
      schemaVersion: ANSWER_DRAFT_SCHEMA_VERSION,
      question: '登录',
      claims: [],
    };

    expect(() => parseAnswerDraft(minimal)).toThrow(/baseRevision/);
    expect(() => parseAnswerDraft({ ...minimal, baseRevision: -1 })).toThrow(/baseRevision/);
    expect(() => parseAnswerDraft({ ...minimal, baseRevision: 1.5 })).toThrow(/baseRevision/);
    expect(parseAnswerDraft({ ...minimal, baseRevision: 0 }).baseRevision).toBe(0);
  });

  it('baseRevision 与当前 revision 不一致：stale_answer 阻断，stale_fact 只警告', () => {
    const { svc, item } = proposalContext();
    const question = '登录';
    const contextPack = ask(svc.state, question);
    const citation = factIdOf(contextPack, 'node');
    const staleRevision = Math.max(0, svc.state.project.revision - 1);

    const built = buildAskProposalCommand(
      svc.state,
      {
        draft: draftFor(question, [citation], { item, baseRevision: staleRevision }),
        proposalId: 'proposal:ask-stale',
      },
      context,
    );

    expect(built.ok).toBe(false);
    expect(built.baseRevision).toBe(staleRevision);
    expect(built.findings.map((entry) => entry.code)).toContain('stale_answer');
    expect(built.findings.map((entry) => entry.code)).toContain('stale_fact');
    expect(built.findings.find((entry) => entry.code === 'stale_answer')?.severity).toBe(
      'blocking',
    );
    expect(built.findings.find((entry) => entry.code === 'stale_fact')?.severity).toBe(
      'warning',
    );
    expect(built.findings.find((entry) => entry.code === 'stale_fact')?.citation).toBe(
      citation,
    );
  });

  it('悬空引用报 unknown_fact，不落库', () => {
    const { svc, item } = proposalContext();
    const before = svc.state;

    const built = buildAskProposalCommand(
      svc.state,
      { draft: draftFor('登录', ['node:missing'], { item }), proposalId: 'proposal:ask-dangling' },
      context,
    );

    expect(built.ok).toBe(false);
    expect(built.findings.map((entry) => entry.code)).toContain('unknown_fact');
    expect(built.findings.find((entry) => entry.code === 'unknown_fact')?.citation).toBe(
      'node:missing',
    );
    expect(svc.state).toBe(before);
    expect(projectProposals(svc.state).some((entry) => entry.proposalId === 'proposal:ask-dangling')).toBe(
      false,
    );
  });

  it('空 claim 与缺引用分别报 empty_claim / missing_citation，不落库', () => {
    const { svc, item } = proposalContext();
    const contextPack = ask(svc.state, '登录');
    const citation = factIdOf(contextPack, 'node');

    const noClaims = draftFor('登录', [], { item });
    (noClaims as { claims: unknown[] }).claims = [];
    const empty = buildAskProposalCommand(
      svc.state,
      { draft: noClaims, proposalId: 'proposal:ask-empty' },
      context,
    );
    expect(empty.ok).toBe(false);
    expect(empty.findings.map((entry) => entry.code)).toContain('empty_claim');

    const noCitations = draftFor('登录', [], { item });
    const missing = buildAskProposalCommand(
      svc.state,
      { draft: noCitations, proposalId: 'proposal:ask-missing' },
      context,
    );
    expect(missing.ok).toBe(false);
    expect(missing.findings.map((entry) => entry.code)).toContain('missing_citation');

    const okDraft = draftFor('登录', [citation], { item });
    const ok = buildAskProposalCommand(
      svc.state,
      { draft: okDraft, proposalId: 'proposal:ask-ok' },
      context,
    );
    expect(ok.ok).toBe(true);
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);
  });

  it('缺 action 报 missing_action：没有其它写入路径', () => {
    const { svc, item } = proposalContext();
    const contextPack = ask(svc.state, '登录');
    const citation = factIdOf(contextPack, 'node');
    const draft = draftFor('登录', [citation], { item }) as Record<string, unknown>;
    delete draft['action'];

    const built = buildAskProposalCommand(
      svc.state,
      { draft, proposalId: 'proposal:ask-no-action' },
      context,
    );

    expect(built.ok).toBe(false);
    expect(built.findings.map((entry) => entry.code)).toContain('missing_action');
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);
  });
});
