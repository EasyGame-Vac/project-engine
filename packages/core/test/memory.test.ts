import { describe, expect, it } from 'vitest';
import {
  MEMORY_SCHEMA_VERSION,
  buildProjectMemory,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  createUuidIds,
  execute,
  listGoals,
  simulatePlan,
  type DomainEvent,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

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
    expect(memory.counts).toEqual({ total: 0, active: 0, superseded: 0, retracted: 0 });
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

  it('record_conclusion：写入事件、revision +1，并投影为 active 显式结论', () => {
    const svc = makeService();
    const revision = svc.revision;
    const events = svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '  采用方案 A  ',
      scope: 'project',
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('conclusion.recorded');
    expect(events[0]!.payload).toMatchObject({
      kind: 'decision',
      text: '采用方案 A',
      scope: 'project',
      scopeId: null,
      supersedes: [],
      reason: null,
    });
    expect(svc.revision).toBe(revision + 1);

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const entry = memory.entries.find((item) => item.kind === 'conclusion')!;
    expect(entry.id).toBe(events[0]!.payload['conclusionId']);
    expect(entry.text).toBe('采用方案 A');
    expect(entry.status).toBe('active');
    expect(entry.conclusionKind).toBe('decision');
    expect(entry.scope).toBe('project');
    expect(entry.scopeId).toBeNull();
    expect(entry.supersedes).toEqual([]);
    expect(entry.reason).toBeNull();
  });

  it('非法 scope：实体不存在 / project 带 scopeId 都 fail fast 且不增加 revision', () => {
    const svc = makeService();
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const missing = catchDomainError(() =>
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'note',
        text: '范围不存在',
        scope: 'version',
        scopeId: 'version-missing',
      }),
    );
    expect(missing.code).toBe('INVALID_ARGUMENT');

    const projectWithId = catchDomainError(() =>
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'note',
        text: 'project 不接受 id',
        scope: 'project',
        scopeId: svc.rootId,
      }),
    );
    expect(projectWithId.code).toBe('INVALID_ARGUMENT');

    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('取代链：被取代的结论在 active 消失，在 all 中保留 supersededBy', () => {
    const svc = makeService();
    const first = svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '旧结论',
      scope: 'project',
    })[0]!;
    const firstId = String(first.payload['conclusionId']);
    const second = svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '新结论',
      scope: 'project',
      supersedes: [firstId],
      reason: '推翻旧结论',
    })[0]!;
    const secondId = String(second.payload['conclusionId']);

    const active = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'active',
    });
    expect(active.entries.map((entry) => entry.id)).not.toContain(firstId);
    expect(active.entries.map((entry) => entry.id)).toContain(secondId);

    const all = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const oldEntry = all.entries.find((entry) => entry.id === firstId)!;
    expect(oldEntry.status).toBe('superseded');
    expect(oldEntry.supersededBy).toBe(secondId);
    expect(all.entries.find((entry) => entry.id === secondId)?.status).toBe('active');
  });

  it('重复取代：同一个 supersedes id 出现两次 fail fast 且不增加 revision', () => {
    const svc = makeService();
    const first = svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: 'A',
      scope: 'project',
    })[0]!;
    const firstId = String(first.payload['conclusionId']);
    const revision = svc.revision;

    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'note',
        text: 'B',
        scope: 'project',
        supersedes: [firstId, firstId],
      }),
    );
    expect(error.code).toBe('DUPLICATE');
    expect(svc.revision).toBe(revision);
  });

  it('取代环：事件流里已有环时 fail fast', () => {
    const svc = makeService();
    const base = svc.state;
    const makeEvent = (id: string, supersedes: string[]): DomainEvent => ({
      eventId: `event-${id}`,
      projectId: base.project.id,
      nodeId: null,
      actorId: 'tester',
      actorType: 'user',
      type: 'conclusion.recorded',
      projectRevision: svc.revision + 1,
      occurredAt: FIXED_START,
      payload: {
        conclusionId: id,
        kind: 'note',
        text: id,
        scope: 'project',
        scopeId: null,
        supersedes,
        reason: null,
      },
      correlationId: null,
      reason: null,
    });
    const state = {
      ...base,
      events: [...base.events, makeEvent('a', ['b']), makeEvent('b', ['a'])],
    };

    const error = catchDomainError(() =>
      execute(
        state,
        { type: 'record_conclusion', kind: 'note', text: 'C', scope: 'project' },
        createSystemContext({
          ids: createSequentialIds(),
          clock: createSteppingClock(FIXED_START),
          actor: { id: 'tester', type: 'user' },
        }),
      ),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('成环');
  });

  it('撤回：原因必填、只能撤回有效结论，撤回后状态为 retracted', () => {
    const svc = makeService();
    const recorded = svc.dispatch({
      type: 'record_conclusion',
      kind: 'assumption',
      text: '假设缓存不会过期',
      scope: 'project',
    })[0]!;
    const conclusionId = String(recorded.payload['conclusionId']);

    const revision = svc.revision;
    const emptyReason = catchDomainError(() =>
      svc.dispatch({ type: 'retract_conclusion', conclusionId, reason: '   ' }),
    );
    expect(emptyReason.code).toBe('INVALID_ARGUMENT');
    expect(svc.revision).toBe(revision);

    const events = svc.dispatch({
      type: 'retract_conclusion',
      conclusionId,
      reason: '缓存会过期',
    });
    expect(events[0]!.type).toBe('conclusion.retracted');
    expect(events[0]!.payload).toEqual({ conclusionId, reason: '缓存会过期' });
    expect(svc.revision).toBe(revision + 1);

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const entry = memory.entries.find((item) => item.id === conclusionId)!;
    expect(entry.status).toBe('retracted');
    expect(entry.retractedReason).toBe('缓存会过期');

    const again = catchDomainError(() =>
      svc.dispatch({ type: 'retract_conclusion', conclusionId, reason: '再次撤回' }),
    );
    expect(again.code).toBe('INVALID_ARGUMENT');
    expect(svc.revision).toBe(revision + 1);
  });

  it('显式结论可取代 T1 派生条目', () => {
    const svc = makeService();
    svc.dispatch({ type: 'set_project_direction', expectation: '旧方向' });
    const before = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'active',
    });
    const derived = before.entries.find((entry) => entry.kind === 'project_direction')!;

    const recorded = svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '新方向',
      scope: 'project',
      supersedes: [derived.id],
    })[0]!;
    const conclusionId = String(recorded.payload['conclusionId']);

    const all = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const replaced = all.entries.find((entry) => entry.id === derived.id)!;
    expect(replaced.status).toBe('superseded');
    expect(replaced.supersededBy).toBe(conclusionId);
  });

  it('旧结论事件：缺失字段兼容为 null，不伪造默认值', () => {
    const svc = makeService();
    const legacy: DomainEvent = {
      eventId: 'event-legacy',
      projectId: svc.state.project.id,
      nodeId: null,
      actorId: 'tester',
      actorType: 'user',
      type: 'conclusion.recorded',
      projectRevision: svc.revision + 1,
      occurredAt: FIXED_START,
      payload: { conclusionId: 'legacy-1', text: '旧事件结论' },
      correlationId: null,
      reason: null,
    };
    const state = { ...svc.state, events: [...svc.state.events, legacy] };
    const memory = buildProjectMemory(state, {
      generatedAt: state.project.updatedAt,
      status: 'all',
    });
    const entry = memory.entries.find((item) => item.id === 'legacy-1')!;
    expect(entry.text).toBe('旧事件结论');
    expect(entry.status).toBe('active');
    expect(entry.conclusionKind).toBeNull();
    expect(entry.scope).toBeNull();
    expect(entry.scopeId).toBeNull();
    expect(entry.supersedes).toBeNull();
    expect(entry.reason).toBeNull();
    expect(entry.retractedReason).toBeNull();
  });

  it('显式结论投影稳定：同一 revision 连续构建输出一致', () => {
    const svc = makeService();
    const first = svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: 'A',
      scope: 'project',
    })[0]!;
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: 'B',
      scope: 'project',
      supersedes: [String(first.payload['conclusionId'])],
    });
    const options = { generatedAt: svc.state.project.updatedAt, status: 'all' as const };
    expect(buildProjectMemory(svc.state, options)).toEqual(
      buildProjectMemory(svc.state, options),
    );
  });

  it('已回答问询派生为 inquiry_answer 决策结论；未回答不进入记忆', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const itemId = addNode(svc, versionId, '登录');
    const answeredId = String(
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'item',
        scopeId: itemId,
        question: '登录方案？',
        options: [{ label: 'A' }, { label: 'B' }],
        blocking: false,
      })[0]!.payload['inquiryId'],
    );
    const unansweredId = String(
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'project',
        question: '还没决定？',
        options: [{ label: '做' }],
        blocking: false,
      })[0]!.payload['inquiryId'],
    );
    const answerEvent = svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: answeredId,
      optionIndex: 0,
      text: '按 A 实现',
      reason: '更快',
    })[0]!;

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const entries = memory.entries.filter((entry) => entry.kind === 'inquiry_answer');
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry.id).toBe(`inquiry_answer:${answeredId}:${answerEvent.projectRevision}`);
    expect(entry.text).toBe('A 按 A 实现');
    expect(entry.conclusionKind).toBe('decision');
    expect(entry.scope).toBe('item');
    expect(entry.scopeId).toBe(itemId);
    expect(entry.reason).toBe('更快');
    expect(entry.source).toEqual({
      type: 'inquiry_answer',
      id: answeredId,
      revision: answerEvent.projectRevision,
      time: answerEvent.occurredAt,
    });
    expect(entries.some((candidate) => candidate.source.id === unansweredId)).toBe(false);

    // --version 过滤：事项问询归属事项所在版本。
    const scoped = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      version: versionId,
      status: 'all',
    });
    expect(scoped.entries.map((candidate) => candidate.id)).toContain(entry.id);
  });

  it('问询回答文本：有选项带标签，没有选项只用正文；纯选项也保留标签', () => {
    const svc = makeService();
    const textOnly = String(
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'project',
        question: '纯文本？',
        options: [{ label: '忽略' }],
        blocking: false,
      })[0]!.payload['inquiryId'],
    );
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: textOnly,
      text: '就这样',
      reason: '补充说明',
    });
    const optionOnly = String(
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'project',
        question: '纯选项？',
        options: [{ label: '选它' }],
        blocking: false,
      })[0]!.payload['inquiryId'],
    );
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: optionOnly,
      optionIndex: 0,
      reason: '没有正文',
    });

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const entries = memory.entries.filter((entry) => entry.kind === 'inquiry_answer');
    expect(entries.map((entry) => entry.text).sort()).toEqual(['就这样', '选它']);
  });

  it('问询回答按范围过滤：--version 只保留该版本与项目级回答', () => {
    const svc = makeService();
    const versionA = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const versionB = addNode(svc, svc.state.project.rootId, 'V2.0', { type: 'version' });
    const itemA = addNode(svc, versionA, '事项 A');
    const itemB = addNode(svc, versionB, '事项 B');

    const ask = (scope: 'project' | 'item' | 'version', scopeId?: string): string =>
      String(
        svc.dispatch({
          type: 'record_inquiry',
          scope,
          ...(scopeId === undefined ? {} : { scopeId }),
          question: `${scope} 问询？`,
          options: [{ label: '好' }],
          blocking: false,
        })[0]!.payload['inquiryId'],
      );
    const projectInquiry = ask('project');
    const versionAInquiry = ask('version', versionA);
    const itemAInquiry = ask('item', itemA);
    const versionBInquiry = ask('version', versionB);
    const itemBInquiry = ask('item', itemB);
    for (const inquiryId of [
      projectInquiry,
      versionAInquiry,
      itemAInquiry,
      versionBInquiry,
      itemBInquiry,
    ]) {
      svc.dispatch({
        type: 'answer_inquiry',
        inquiryId,
        optionIndex: 0,
        reason: '决定',
      });
    }

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      version: versionA,
      status: 'all',
    });
    const sourceIds = memory.entries
      .filter((entry) => entry.kind === 'inquiry_answer')
      .map((entry) => entry.source.id);
    expect(sourceIds).toContain(projectInquiry);
    expect(sourceIds).toContain(versionAInquiry);
    expect(sourceIds).toContain(itemAInquiry);
    expect(sourceIds).not.toContain(versionBInquiry);
    expect(sourceIds).not.toContain(itemBInquiry);
  });

  it('固定语义顺序：问询回答在目标移除之后、显式结论之前', () => {
    const svc = makeService();
    svc.dispatch({
      type: 'create_goal',
      name: '临时目标',
      content: '内容',
      scope: 'longterm',
    });
    const goalId = listGoals(svc.state)[0]!.id;
    svc.dispatch({
      type: 'delete_goal',
      goalId,
      reason: '目标转向',
      removalKind: 'redirected',
    });
    const inquiryId = String(
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'project',
        question: '问询？',
        options: [{ label: '答' }],
        blocking: false,
      })[0]!.payload['inquiryId'],
    );
    svc.dispatch({ type: 'answer_inquiry', inquiryId, optionIndex: 0, reason: '原因' });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: '显式结论',
      scope: 'project',
    });

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const kinds = memory.entries.map((entry) => entry.kind);
    expect(kinds.indexOf('goal_removal')).toBeLessThan(kinds.indexOf('inquiry_answer'));
    expect(kinds.indexOf('inquiry_answer')).toBeLessThan(kinds.indexOf('conclusion'));
  });

  it('后续显式结论可以 supersede 问询回答', () => {
    const svc = makeService();
    const inquiryId = String(
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'project',
        question: '问询？',
        options: [{ label: '答' }],
        blocking: false,
      })[0]!.payload['inquiryId'],
    );
    svc.dispatch({ type: 'answer_inquiry', inquiryId, optionIndex: 0, reason: '原因' });
    const derived = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'active',
    }).entries.find((entry) => entry.kind === 'inquiry_answer')!;

    const conclusionId = String(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'decision',
        text: '新的决定',
        scope: 'project',
        supersedes: [derived.id],
        reason: '重新评估',
      })[0]!.payload['conclusionId'],
    );

    const all = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const replaced = all.entries.find((entry) => entry.id === derived.id)!;
    expect(replaced.status).toBe('superseded');
    expect(replaced.supersededBy).toBe(conclusionId);
  });

  it('决策记录：一条决定一个条目，文本含标题 / 问题；裁决后同一条目读回裁决', () => {
    const svc = makeService();
    const recorded = svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:memory',
      title: '选择推进方式',
      question: '先做哪条路径？',
      reason: '需要人裁决',
      options: [
        { key: 'start', label: '直接开始', commands: [] },
        { key: 'wait', label: '暂缓', commands: [] },
      ],
    })[0]!;

    const open = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const openEntries = open.entries.filter((entry) => entry.kind === 'decision_record');
    expect(openEntries).toHaveLength(1);
    const openEntry = openEntries[0]!;
    expect(openEntry.id).toBe(`decision_record:decision:memory:${recorded.projectRevision}`);
    expect(openEntry.text).toContain('选择推进方式');
    expect(openEntry.text).toContain('先做哪条路径？');
    expect(openEntry.status).toBe('active');
    expect(openEntry.scope).toBe('project');
    expect(openEntry.conclusionKind).toBe('decision');
    expect(openEntry.reason).toBeNull();
    expect(openEntry.source).toEqual({
      type: 'decision_record',
      id: 'decision:memory',
      revision: recorded.projectRevision,
      time: recorded.occurredAt,
    });

    const resolved = svc.dispatch({
      type: 'resolve_decision',
      decisionId: 'decision:memory',
      optionKey: 'start',
      reason: '先跑通核心循环',
    })[0]!;
    const after = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const sameDecision = after.entries.filter(
      (entry) => entry.kind === 'decision_record' && entry.source.id === 'decision:memory',
    );
    expect(sameDecision).toHaveLength(1);
    const entry = sameDecision[0]!;
    expect(entry.text).toContain('选择推进方式');
    expect(entry.text).toContain('先做哪条路径？');
    expect(entry.text).toContain('直接开始');
    expect(entry.reason).toBe('先跑通核心循环');
    expect(entry.source.revision).toBe(resolved.projectRevision);
    expect(entry.source.time).toBe(resolved.occurredAt);
  });

  it('决策 supersedes 链：旧决定标为 superseded，新决定保持 active', () => {
    const svc = makeService();
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:old',
      title: '旧决定',
      reason: '旧原因',
      options: [{ key: 'keep', label: '保留', commands: [] }],
    });
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:new',
      title: '新决定',
      reason: '新原因',
      supersedes: ['decision:old'],
      options: [{ key: 'change', label: '调整', commands: [] }],
    });

    const all = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const oldEntry = all.entries.find(
      (entry) => entry.kind === 'decision_record' && entry.source.id === 'decision:old',
    )!;
    const newEntry = all.entries.find(
      (entry) => entry.kind === 'decision_record' && entry.source.id === 'decision:new',
    )!;
    expect(oldEntry.status).toBe('superseded');
    expect(oldEntry.supersededBy).toBe(newEntry.id);
    expect(newEntry.status).toBe('active');
    expect(newEntry.supersededBy).toBeNull();

    const active = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'active',
    });
    expect(active.entries.some((entry) => entry.source.id === 'decision:old')).toBe(false);
    expect(active.entries.some((entry) => entry.source.id === 'decision:new')).toBe(true);
  });

  it('决策记录只派生：不修改 state、不产生事件、revision 不变', () => {
    const svc = makeService();
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:readonly',
      title: '只读决策',
      reason: '验证只读',
      options: [{ key: 'go', label: '执行', commands: [] }],
    });
    const before = JSON.parse(JSON.stringify(svc.state)) as typeof svc.state;
    const eventCount = svc.state.events.length;
    const revision = svc.state.project.revision;

    const memory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });

    expect(memory.entries.some((entry) => entry.kind === 'decision_record')).toBe(true);
    expect(svc.state).toEqual(before);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(svc.state.project.revision).toBe(revision);
  });
});
