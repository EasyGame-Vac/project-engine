import { describe, expect, it } from 'vitest';
import {
  DECISION_CONTEXT_SCHEMA_VERSION,
  DECISION_CONTEXT_SECTION_LIMITS,
  buildDecisionContext,
  decisionContextTargetRef,
  parseDecisionContextTarget,
  projectDecisions,
  type DecisionContext,
  type DecisionContextSection,
  type ProjectState,
} from '../src/index.js';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Service = ReturnType<typeof makeService>;

const SECTIONS = Object.keys(DECISION_CONTEXT_SECTION_LIMITS) as DecisionContextSection[];

function addVersion(svc: Service, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function addCriterion(svc: Service, itemId: string, description = '测试通过'): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required: true });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

/** 把事项挂进版本目标：避免 active_item_without_goal 干扰其它条目。 */
function mount(svc: Service, version: string, itemIds: string[]): string {
  svc.dispatch({
    type: 'create_goal',
    name: `目标 ${version}`,
    content: '目标内容',
    scope: 'version',
    versionId: version,
    itemIds,
  });
  const goal = Object.values(svc.state.goals).find((entry) => entry.versionId === version);
  if (!goal) throw new Error('目标未创建');
  return goal.id;
}

/** 一条 review 拒绝的事项：同一 target 同时有验收审查与未处置发现。 */
function reviewRejectedProject() {
  const svc = makeService();
  const version = addVersion(svc, 'V0.1');
  const item = addNode(svc, version, '审查事项', { status: 'in_progress' });
  mount(svc, version, [item]);
  const criterion = addCriterion(svc, item);
  submitForReview(svc, item);
  svc.dispatch({
    type: 'record_review',
    itemId: item,
    verdict: 'reject',
    reason: '证据不足',
    findings: [{ criterionId: criterion, status: 'fail', note: '没有测试报告' }],
  });
  return { svc, version, item };
}

function context(
  state: ProjectState,
  options: Parameters<typeof buildDecisionContext>[1] = {},
): DecisionContext {
  return buildDecisionContext(state, { generatedAt: GENERATED_AT, ...options });
}

describe('决定简报 decision-context/v1', () => {
  it('目标不存在时 fail fast；target 格式非法时给出 INVALID_ARGUMENT', () => {
    const { svc } = reviewRejectedProject();

    const missing = catchDomainError(() => context(svc.state, { target: 'item:missing' }));
    expect(missing.code).toBe('NODE_NOT_FOUND');
    expect(missing.message).toContain('item:missing');

    const malformed = catchDomainError(() => context(svc.state, { target: 'item' }));
    expect(malformed.code).toBe('INVALID_ARGUMENT');

    const badKind = catchDomainError(() => context(svc.state, { target: 'wat:1' }));
    expect(badKind.code).toBe('INVALID_ARGUMENT');

    expect(parseDecisionContextTarget('item: abc ')).toEqual({ kind: 'item', id: 'abc' });
    expect(decisionContextTargetRef({ kind: 'item', id: 'x' })).toBe('node:x');
    expect(decisionContextTargetRef({ kind: 'inquiry', id: 'x' })).toBe('inquiry:x');
    expect(decisionContextTargetRef({ kind: 'proposal', id: 'x' })).toBe('proposal:x');
  });

  it('空议程显式为空：不伪造 target / 事实 / 选项，hints 全部 heuristic', () => {
    const svc = makeService();
    const result = context(svc.state);

    expect(result.schemaVersion).toBe(DECISION_CONTEXT_SCHEMA_VERSION);
    expect(result.status).toBe('empty');
    expect(result.target).toBeNull();
    expect(result.question).toBeNull();
    expect(result.facts).toEqual([]);
    expect(result.options).toEqual([]);
    expect(result.recommendation).toBeNull();
    expect(result.recommendationReason).toBeNull();
    expect(result.priorDecisions).toEqual([]);
    expect(result.openInquiries).toEqual([]);
    expect(result.openProposals).toEqual([]);
    expect(result.hints.length).toBeGreaterThan(0);
    expect(result.hints.every((hint) => hint.heuristic === true)).toBe(true);
    for (const section of SECTIONS) {
      if (section === 'hints') continue;
      expect(result.truncation[section]).toEqual({ kept: 0, total: 0, truncated: false });
    }
    expect(result.truncation.hints).toEqual({
      kept: result.hints.length,
      total: result.hints.length,
      truncated: false,
    });
    expect(result.counts).toEqual({
      facts: 0,
      options: 0,
      reversibleOptions: 0,
      irreversibleOptions: 0,
      optionsWithoutCommand: 0,
      priorDecisions: 0,
      openInquiries: 0,
      openProposals: 0,
      hints: result.hints.length,
    });
  });

  it('按 target 取同一 bundle：事实带稳定引用，选项含可逆 / 不可逆，给出推荐与草案合同', () => {
    const { svc, item } = reviewRejectedProject();
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:existing',
      title: '已有决定',
      reason: '记录过',
      options: [{ key: 'a', label: '选项 A', commands: [] }],
      refs: [`node:${item}`],
    });

    const result = context(svc.state, { target: `item:${item}` });
    expect(result.status).toBe('ready');
    expect(result.target).toEqual({
      kind: 'item',
      id: item,
      name: '审查事项',
      ref: `node:${item}`,
    });
    expect(result.question).toContain('审查事项');
    expect(result.facts.length).toBeGreaterThan(0);
    expect(result.facts.every((fact) => fact.ref.startsWith('inbox:'))).toBe(true);
    expect(new Set(result.facts.map((fact) => fact.ref)).size).toBe(result.facts.length);

    expect(result.options.some((option) => option.irreversible)).toBe(true);
    expect(
      result.options.some((option) => option.command !== null && !option.irreversible),
    ).toBe(true);
    expect(result.recommendation).not.toBeNull();
    expect(result.recommendationReason).not.toBeNull();

    expect(result.priorDecisions.map((entry) => entry.decisionId)).toContain(
      'decision:existing',
    );
    expect(result.draftContract.schemaVersion).toBe('decision-draft/v1');
    expect(result.draftContract.baseRevision).toBe(svc.revision);
    expect(result.draftContract.references).toContain(`node:${item}`);
    expect(result.hints.every((hint) => hint.heuristic === true)).toBe(true);

    // 同一 target 的既有决策能被稳定匹配。
    const existing = projectDecisions(svc.state)[0]!;
    expect(result.priorDecisions[0]!.ref).toBe(`decision:${existing.decisionId}`);
  });

  it('决定目标：parse 接受 decision:<id>，ref 返回 decision:<id>，简报含稳定事实与选项', () => {
    const svc = makeService();
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:ctx',
      title: '选择路径',
      reason: '需要裁决',
      options: [
        { key: 'a', label: '路径 A', commands: [] },
        { key: 'b', label: '路径 B', commands: [] },
      ],
    });

    expect(parseDecisionContextTarget('decision:decision:ctx')).toEqual({
      kind: 'decision',
      id: 'decision:ctx',
    });
    expect(decisionContextTargetRef({ kind: 'decision', id: 'decision:ctx' })).toBe(
      'decision:decision:ctx',
    );

    const result = context(svc.state, { target: 'decision:decision:ctx' });
    expect(result.status).toBe('ready');
    expect(result.target).toEqual({
      kind: 'decision',
      id: 'decision:ctx',
      name: '选择路径',
      ref: 'decision:decision:ctx',
    });
    expect(result.facts).toHaveLength(1);
    expect(result.facts[0]).toMatchObject({
      ref: 'inbox:decision:ctx',
      type: 'decision',
      severity: 'info',
    });
    expect(result.facts[0]?.message).toContain('选择路径');
    expect(result.options.map((option) => option.label)).toEqual(['打开简报', '裁决决定']);
    expect(result.options[0]).toMatchObject({
      ref: 'option:decision:ctx:0',
      command: 'rdhub decide context --target decision:decision:ctx',
      irreversible: false,
    });
    expect(result.options[1]).toMatchObject({
      ref: 'option:decision:ctx:1',
      command: null,
      irreversible: true,
    });
    expect(result.options[1]?.note).toContain(
      'rdhub decide resolve decision:ctx --option <key> --reason <原因>',
    );
    expect(result.recommendation).toMatchObject({
      optionRef: 'option:decision:ctx:0',
      command: 'rdhub decide context --target decision:decision:ctx',
    });
    expect(result.draftContract.references).toContain('decision:decision:ctx');
    expect(result.draftContract.references).toContain('inbox:decision:ctx');
    expect(result.hints.every((hint) => hint.heuristic === true)).toBe(true);

    // 裁决后不再有 bundle：目标仍存在，名称来自决定投影。
    svc.dispatch({
      type: 'resolve_decision',
      decisionId: 'decision:ctx',
      optionKey: 'a',
      reason: '选择路径 A',
    });
    const resolved = context(svc.state, { target: 'decision:decision:ctx' });
    expect(resolved.status).toBe('empty');
    expect(resolved.target).toEqual({
      kind: 'decision',
      id: 'decision:ctx',
      name: '选择路径',
      ref: 'decision:decision:ctx',
    });

    // 不存在的决定 fail fast。
    const missing = catchDomainError(() =>
      context(svc.state, { target: 'decision:missing' }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');
    expect(missing.message).toContain('decision:missing');
  });

  it('分节固定上限并显式截断：kept + 剩余 = total，counts 等于保留数', () => {
    const { svc, item } = reviewRejectedProject();
    const full = context(svc.state, { target: `item:${item}` });
    const limited = context(svc.state, { target: `item:${item}`, limit: 1 });

    for (const section of SECTIONS) {
      const meta = limited.truncation[section];
      expect(meta.kept).toBe(Math.min(1, full.truncation[section].total));
      expect(meta.total).toBe(full.truncation[section].total);
      expect(meta.truncated).toBe(meta.total > meta.kept);
      expect(meta.kept + (meta.total - meta.kept)).toBe(meta.total);
    }
    expect(limited.facts).toHaveLength(limited.counts.facts);
    expect(limited.options).toHaveLength(limited.counts.options);
    expect(limited.priorDecisions).toHaveLength(limited.counts.priorDecisions);
    expect(limited.openInquiries).toHaveLength(limited.counts.openInquiries);
    expect(limited.openProposals).toHaveLength(limited.counts.openProposals);
    expect(limited.hints).toHaveLength(limited.counts.hints);

    const invalidLimit = catchDomainError(() =>
      context(svc.state, { target: `item:${item}`, limit: 0 }),
    );
    expect(invalidLimit.code).toBe('INVALID_ARGUMENT');
  });

  it('同一 revision + 同一参数输出完全一致', () => {
    const { svc, item } = reviewRejectedProject();
    const first = context(svc.state, { target: `item:${item}` });
    const second = context(svc.state, { target: `item:${item}` });
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));

    const withDefaultTime = buildDecisionContext(svc.state, { target: `item:${item}` });
    expect(withDefaultTime.generatedAt).toBe(svc.state.project.updatedAt);
  });

  it('只读：不产生事件、不改 revision、不改 state', () => {
    const { svc, item } = reviewRejectedProject();
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const result = context(svc.state, { target: `item:${item}` });
    expect(result.revision).toBe(revisionBefore);

    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
  });
});
