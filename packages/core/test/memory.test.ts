import { describe, expect, it } from 'vitest';
import {
  MEMORY_SCHEMA_VERSION,
  buildProjectMemory,
  createSteppingClock,
  createSystemContext,
  createUuidIds,
  listGoals,
  simulatePlan,
} from '../src/index.js';
import { addNode, makeService } from './helpers.js';

/** 覆盖全部固定来源的项目：方向、版本预期历史、推进记录、提案、回合裁决、目标移除。 */
function fullProject() {
  const svc = makeService('记忆项目');
  const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
  const itemId = addNode(svc, versionId, '登录');

  svc.dispatch({ type: 'set_project_direction', expectation: '先做可玩的核心循环' });
  svc.dispatch({ type: 'set_version_expectation', versionId, expectation: '旧预期' });
  svc.dispatch({ type: 'set_version_expectation', versionId, expectation: '新预期' });
  svc.dispatch({
    type: 'add_progress_record',
    nodeId: itemId,
    kind: 'implementation',
    content: '实现登录',
    decisions: '保留会话方案',
    cognition: '需要补充过期策略',
  });
  svc.dispatch({
    type: 'record_proposal',
    proposalId: 'proposal-1',
    planId: 'plan-1',
    baselineRevision: svc.revision,
    reason: '补充登录',
    intent: '为登录补充状态',
    commands: [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
    check: { blocking: 0, warning: 0, findings: [] },
    diff: { added: 0, updated: 1, removed: 0 },
  });
  svc.dispatch({
    type: 'resolve_proposal',
    proposalId: 'proposal-1',
    decision: 'reject',
    reason: '范围过大',
  });
  svc.dispatch({
    type: 'create_goal',
    name: '完成登录',
    content: '登录可用',
    scope: 'version',
    versionId,
  });
  const goalId = listGoals(svc.state)[0]!.id;
  svc.dispatch({
    type: 'delete_goal',
    goalId,
    reason: '目标转向',
    removalKind: 'redirected',
  });

  const planId = `work:${itemId}:${svc.revision}`;
  const simulation = simulatePlan(
    svc.state,
    [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
    createSystemContext({
      ids: createUuidIds(),
      clock: createSteppingClock(svc.state.project.updatedAt),
      actor: { id: 'work-close', type: 'agent' },
      plan: { id: planId, reason: '开始实现登录' },
    }),
  );
  if (!simulation.ok) throw new Error('work 预演失败');
  return { svc, state: simulation.state, versionId, itemId, goalId, planId };
}

describe('项目记忆 memory/v1', () => {
  it('空项目：固定字段与显式空态', () => {
    const svc = makeService();
    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
    });

    expect(memory.schemaVersion).toBe(MEMORY_SCHEMA_VERSION);
    expect(memory.projectId).toBe(svc.state.project.id);
    expect(memory.revision).toBe(svc.revision);
    expect(memory.filter).toEqual({
      versionId: null,
      query: null,
      status: 'active',
      limit: null,
    });
    expect(memory.counts).toEqual({ total: 0, active: 0, superseded: 0 });
    expect(memory.entries).toEqual([]);
    expect(memory.truncated).toBe(false);
  });

  it('排序稳定：同一 revision 连续构建输出完全一致，来源按固定顺序', () => {
    const { state } = fullProject();
    const options = { generatedAt: state.project.updatedAt, status: 'all' as const };
    const first = buildProjectMemory(state, options);
    const second = buildProjectMemory(state, options);

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(second).toEqual(first);
    expect(first.entries.map((entry) => entry.kind)).toEqual([
      'project_direction',
      'version_expectation',
      'version_expectation',
      'work_verdict',
      'progress_decision',
      'progress_cognition',
      'proposal_intent',
      'proposal_rejection',
      'goal_removal',
    ]);
    expect(new Set(first.entries.map((entry) => entry.id)).size).toBe(first.entries.length);
  });

  it('版本预期历史：旧条目 superseded，supersededBy 指向新条目', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    svc.dispatch({ type: 'set_version_expectation', versionId, expectation: '旧预期' });
    svc.dispatch({ type: 'set_version_expectation', versionId, expectation: '新预期' });

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      version: versionId,
      status: 'all',
    });
    const expectations = memory.entries.filter(
      (entry) => entry.kind === 'version_expectation',
    );
    expect(expectations).toHaveLength(2);
    const current = expectations.find((entry) => entry.text === '新预期')!;
    const previous = expectations.find((entry) => entry.text === '旧预期')!;
    expect(previous.status).toBe('superseded');
    expect(previous.supersededBy).toBe(current.id);
    expect(current.status).toBe('active');
    expect(current.supersededBy).toBeNull();
  });

  it('按版本过滤：只保留该版本结论与项目级结论', () => {
    const svc = makeService();
    const versionA = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const versionB = addNode(svc, svc.state.project.rootId, 'V2.0', { type: 'version' });
    const itemA = addNode(svc, versionA, '登录');
    const itemB = addNode(svc, versionB, '支付');
    svc.dispatch({ type: 'set_project_direction', expectation: '项目方向' });
    svc.dispatch({ type: 'set_version_expectation', versionId: versionA, expectation: 'V1 预期' });
    svc.dispatch({ type: 'set_version_expectation', versionId: versionB, expectation: 'V2 预期' });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: itemA,
      kind: 'implementation',
      content: 'V1 推进',
      decisions: 'V1 决策',
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: itemB,
      kind: 'implementation',
      content: 'V2 推进',
      decisions: 'V2 决策',
    });

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      version: versionA,
      status: 'all',
    });
    const texts = memory.entries.map((entry) => entry.text);
    expect(memory.filter.versionId).toBe(versionA);
    expect(texts).toContain('项目方向');
    expect(texts).toContain('V1 预期');
    expect(texts).toContain('V1 决策');
    expect(texts).not.toContain('V2 预期');
    expect(texts).not.toContain('V2 决策');

    // 名称与 id 同口径：唯一名称也能解析。
    const byName = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      version: 'V1.0',
      status: 'all',
    });
    expect(byName.filter.versionId).toBe(versionA);
  });

  it('字面查询：大小写不敏感的子串匹配，不解释正则', () => {
    const svc = makeService();
    svc.dispatch({ type: 'set_project_direction', expectation: 'Refine Combat Loop' });

    const matched = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      query: 'combat',
    });
    expect(matched.filter.query).toBe('combat');
    expect(matched.entries).toHaveLength(1);
    expect(matched.entries[0]!.text).toBe('Refine Combat Loop');

    const literal = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      query: 'combat.*',
    });
    expect(literal.entries).toEqual([]);
  });

  it('只读：不修改 state、不产生事件、revision 不变', () => {
    const { state } = fullProject();
    const before = JSON.parse(JSON.stringify(state)) as typeof state;
    const eventCount = state.events.length;
    const revision = state.project.revision;

    buildProjectMemory(state, { generatedAt: state.project.updatedAt, status: 'all' });

    expect(state).toEqual(before);
    expect(state.events).toHaveLength(eventCount);
    expect(state.project.revision).toBe(revision);
  });

  it('固定来源：推进记录 / 提案 / 回合裁决 / 目标移除都进入账本', () => {
    const { state, planId } = fullProject();
    const memory = buildProjectMemory(state, {
      generatedAt: state.project.updatedAt,
      status: 'all',
    });
    const textsOf = (kind: string) =>
      memory.entries.filter((entry) => entry.kind === kind).map((entry) => entry.text);

    expect(textsOf('progress_decision')).toEqual(['保留会话方案']);
    expect(textsOf('progress_cognition')).toEqual(['需要补充过期策略']);
    expect(textsOf('proposal_intent')).toEqual(['为登录补充状态']);
    expect(textsOf('proposal_rejection')).toEqual(['范围过大']);
    expect(textsOf('work_verdict')).toEqual(['开始实现登录']);
    expect(textsOf('goal_removal')).toEqual(['目标转向']);
    expect(memory.entries.find((entry) => entry.kind === 'work_verdict')?.source.id).toBe(planId);
  });

  it('状态过滤与 limit：截断时 truncated 为 true', () => {
    const { state } = fullProject();
    const generatedAt = state.project.updatedAt;
    const all = buildProjectMemory(state, { generatedAt, status: 'all' });
    const active = buildProjectMemory(state, { generatedAt, status: 'active' });
    const superseded = buildProjectMemory(state, { generatedAt, status: 'superseded' });

    expect(active.entries.every((entry) => entry.status === 'active')).toBe(true);
    expect(active.counts.superseded).toBe(0);
    expect(superseded.entries).toHaveLength(1);
    expect(superseded.entries[0]!.status).toBe('superseded');

    const limited = buildProjectMemory(state, { generatedAt, status: 'all', limit: 2 });
    expect(limited.entries).toHaveLength(2);
    expect(limited.counts.total).toBe(all.counts.total);
    expect(limited.truncated).toBe(true);

    const exact = buildProjectMemory(state, {
      generatedAt,
      status: 'all',
      limit: all.counts.total,
    });
    expect(exact.truncated).toBe(false);
  });
});
