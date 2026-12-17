import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_TOOL_SCHEMA_VERSION,
  HANDOFF_SCHEMA_VERSION,
  DomainError,
  ProjectService,
  callAgentTool,
  listAgentTools,
  type AgentToolBackend,
  type AgentToolDispatchResult,
  type Command,
  type ItemBriefOutput,
  type NextWorkOutput,
  type ProjectContextOutput,
  type ProjectState,
  type RecordEvidenceOutput,
  type RecordProgressOutput,
} from '../src/index.js';
import { addNode, completeLeaf, makeService } from './helpers.js';

const FIXED_NOW = '2026-12-01T00:00:00.000Z';

function memoryBackend(svc: ProjectService) {
  const dispatch = vi.fn(
    async (command: Command, expectedRevision?: number): Promise<AgentToolDispatchResult> => {
      if (expectedRevision !== undefined && expectedRevision !== svc.revision) {
        throw new DomainError('VERSION_CONFLICT', '修订号冲突', {
          expected: expectedRevision,
          actual: svc.revision,
        });
      }
      const events = svc.dispatch(command);
      return { revision: svc.revision, events };
    },
  );
  const backend: AgentToolBackend = {
    getState: async () => svc.state,
    dispatch,
    now: () => FIXED_NOW,
  };
  return { backend, dispatch };
}

async function catchDomainError(fn: () => Promise<unknown>): Promise<DomainError> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error('期望抛出 DomainError，但没有抛');
}

function readyProgress(output: ProjectContextOutput, itemId: string): number | null | undefined {
  const found = output.handoff.next.readyItems.find((item) => item.id === itemId);
  if (found !== undefined) return found.progress;
  if (output.handoff.focus.firstReady?.id === itemId) {
    return output.handoff.focus.firstReady.progress;
  }
  return undefined;
}

describe('Agent 工具注册表 agent-tools/v1', () => {
  it('工具定义稳定，字段齐全且 inputSchema 拒绝额外属性', () => {
    expect(AGENT_TOOL_SCHEMA_VERSION).toBe('agent-tools/v1');
    const first = listAgentTools();
    const second = listAgentTools();
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.map((tool) => tool.name)).toEqual([
      'get_project_context',
      'next_work',
      'item_brief',
      'record_progress',
      'record_evidence',
    ]);
    for (const tool of first) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema['type']).toBe('object');
      expect(tool.inputSchema['additionalProperties']).toBe(false);
    }
    const record = first.find((tool) => tool.name === 'record_progress')!;
    expect(record.inputSchema['required']).toEqual(['item', 'value', 'reason']);
    const evidence = first.find((tool) => tool.name === 'record_evidence')!;
    expect(evidence.description).toContain('证据不等于验收通过');
    expect(evidence.inputSchema['required']).toEqual(['item', 'uri']);
    const brief = first.find((tool) => tool.name === 'item_brief')!;
    expect(brief.inputSchema['required']).toEqual(['item']);
  });

  it('get_project_context 输出项目名、revision 与既有 handoff/v1 投影，同输入稳定', async () => {
    const svc = makeService('示例项目');
    const item = addNode(svc, svc.rootId, '实现登录', { status: 'in_progress' });
    const { backend } = memoryBackend(svc);

    const one = (await callAgentTool(backend, 'get_project_context', {})) as ProjectContextOutput;
    const two = (await callAgentTool(backend, 'get_project_context', {})) as ProjectContextOutput;

    expect(one.projectId).toBe(svc.state.project.id);
    expect(one.projectName).toBe('示例项目');
    expect(one.revision).toBe(svc.revision);
    expect(one.handoff.schemaVersion).toBe(HANDOFF_SCHEMA_VERSION);
    expect(one.handoff.revision).toBe(svc.revision);
    expect(readyProgress(one, item)).toBeNull();
    expect(JSON.stringify(two)).toBe(JSON.stringify(one));
  });

  it('record_progress 经 dispatch 写入 set_progress，后续上下文 revision +1 且进度改变', async () => {
    const svc = makeService('示例项目');
    const item = addNode(svc, svc.rootId, '实现登录', { status: 'in_progress' });
    const { backend, dispatch } = memoryBackend(svc);

    const before = (await callAgentTool(backend, 'get_project_context', {})) as ProjectContextOutput;
    const written = (await callAgentTool(backend, 'record_progress', {
      item: '实现登录',
      value: 0.5,
      reason: '完成一半',
    })) as RecordProgressOutput;

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'set_progress',
      nodeId: item,
      value: 0.5,
      reason: '完成一半',
    });
    expect(written.itemId).toBe(item);
    expect(written.value).toBe(0.5);
    expect(written.revision).toBe(before.revision + 1);
    expect(written.eventIds).toHaveLength(1);

    const after = (await callAgentTool(backend, 'get_project_context', {})) as ProjectContextOutput;
    expect(after.revision).toBe(before.revision + 1);
    expect(after.handoff.revision).toBe(after.revision);
    expect(readyProgress(before, item)).toBeNull();
    expect(readyProgress(after, item)).toBe(0.5);
    expect(svc.state.items[item]?.measuredProgress).toBe(0.5);
  });

  it('不直接修改 state：dispatch 未执行时工具不改动服务状态', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '实现登录');
    const revBefore = svc.revision;
    const stateBefore: ProjectState = svc.state;
    const dispatch = vi.fn(async (): Promise<AgentToolDispatchResult> => ({
      revision: revBefore + 1,
      events: [{ eventId: 'event-x' }],
    }));
    const backend: AgentToolBackend = {
      getState: async () => svc.state,
      dispatch,
      now: () => FIXED_NOW,
    };

    const output = (await callAgentTool(backend, 'record_progress', {
      item,
      value: null,
      reason: '清空人工进度',
    })) as RecordProgressOutput;

    expect(output).toEqual({
      revision: revBefore + 1,
      itemId: item,
      value: null,
      eventIds: ['event-x'],
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(svc.state).toBe(stateBefore);
    expect(svc.revision).toBe(revBefore);
    expect(svc.state.items[item]?.measuredProgress).toBeNull();
  });

  it('事项按 id 或唯一名称解析，重名返回候选，找不到与并发冲突 fail fast', async () => {
    const svc = makeService();
    const first = addNode(svc, svc.rootId, '同名事项');
    const second = addNode(svc, svc.rootId, '同名事项');
    const { backend } = memoryBackend(svc);

    const byId = (await callAgentTool(backend, 'record_progress', {
      item: first,
      value: 0.2,
      reason: '按 id 写入',
    })) as RecordProgressOutput;
    expect(byId.itemId).toBe(first);

    const duplicate = await catchDomainError(() =>
      callAgentTool(backend, 'record_progress', {
        item: '同名事项',
        value: 0.3,
        reason: '按名称写入',
      }),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    const candidates = duplicate.details['candidates'] as Array<{ id: string; name: string }>;
    expect(candidates.map((candidate) => candidate.id)).toEqual([first, second]);

    const missing = await catchDomainError(() =>
      callAgentTool(backend, 'record_progress', {
        item: '不存在',
        value: 0.3,
        reason: '找不到',
      }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    const conflict = await catchDomainError(() =>
      callAgentTool(backend, 'record_progress', {
        item: first,
        value: 0.4,
        reason: '过期基线',
        expectedRevision: svc.revision - 1,
      }),
    );
    expect(conflict.code).toBe('VERSION_CONFLICT');
    expect(conflict.details).toMatchObject({ expected: svc.revision - 1, actual: svc.revision });
  });

  it('输入校验与未知工具抛出 DomainError', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const { backend } = memoryBackend(svc);

    const missingItem = await catchDomainError(() =>
      callAgentTool(backend, 'record_progress', { value: 0.1, reason: '缺事项' }),
    );
    expect(missingItem.code).toBe('INVALID_ARGUMENT');

    const badValue = await catchDomainError(() =>
      callAgentTool(backend, 'record_progress', { item, value: '0.1', reason: '类型错' }),
    );
    expect(badValue.code).toBe('INVALID_ARGUMENT');

    const emptyReason = await catchDomainError(() =>
      callAgentTool(backend, 'record_progress', { item, value: 0.1, reason: '   ' }),
    );
    expect(emptyReason.code).toBe('INVALID_ARGUMENT');

    const extra = await catchDomainError(() =>
      callAgentTool(backend, 'get_project_context', { project: 'other' }),
    );
    expect(extra.code).toBe('INVALID_ARGUMENT');

    const badLimit = await catchDomainError(() =>
      callAgentTool(backend, 'get_project_context', { limit: 0 }),
    );
    expect(badLimit.code).toBe('INVALID_ARGUMENT');

    const unknown = await catchDomainError(() => callAgentTool(backend, 'drop_database', {}));
    expect(unknown.code).toBe('INVALID_ARGUMENT');
    expect(unknown.details['tool']).toBe('drop_database');
  });

  it('命令层拒绝时错误透传且状态不变', async () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '容器');
    addNode(svc, parent, '子事项');
    const { backend } = memoryBackend(svc);
    const revBefore = svc.revision;

    const error = await catchDomainError(() =>
      callAgentTool(backend, 'record_progress', {
        item: parent,
        value: 0.5,
        reason: '容器不可人工上报',
      }),
    );
    expect(error.code).toBe('INVARIANT_VIOLATION');
    expect(svc.revision).toBe(revBefore);
    expect(svc.state.items[parent]?.measuredProgress).toBeNull();
  });

  it('只读工具不调用 dispatch：get_project_context / next_work / item_brief', async () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '只读事项', { status: 'in_progress' });
    const { backend, dispatch } = memoryBackend(svc);

    const context = (await callAgentTool(backend, 'get_project_context', {})) as ProjectContextOutput;
    const work = (await callAgentTool(backend, 'next_work', { version })) as NextWorkOutput;
    const brief = (await callAgentTool(backend, 'item_brief', { item })) as ItemBriefOutput;

    expect(context.revision).toBe(svc.revision);
    expect(work.items.map((entry) => entry.id)).toEqual([item]);
    expect(brief.brief.target.id).toBe(item);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('next_work：版本过滤、默认焦点版本、唯一名称与错误 fail fast', async () => {
    const svc = makeService();
    const v1 = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const v2 = addNode(svc, svc.rootId, 'V2', { type: 'version' });
    const item1 = addNode(svc, v1, '事项一', { status: 'in_progress' });
    const item2 = addNode(svc, v2, '事项二', { status: 'in_progress' });
    const { backend, dispatch } = memoryBackend(svc);

    const byId = (await callAgentTool(backend, 'next_work', { version: v2 })) as NextWorkOutput;
    expect(byId.versionId).toBe(v2);
    expect(byId.items.map((entry) => entry.id)).toEqual([item2]);

    const byName = (await callAgentTool(backend, 'next_work', { version: 'V1' })) as NextWorkOutput;
    expect(byName.versionId).toBe(v1);
    expect(byName.items.map((entry) => entry.id)).toEqual([item1]);

    const context = (await callAgentTool(backend, 'get_project_context', {})) as ProjectContextOutput;
    const byDefault = (await callAgentTool(backend, 'next_work', {})) as NextWorkOutput;
    expect(byDefault.versionId).toBe(context.handoff.versionId);
    expect(dispatch).not.toHaveBeenCalled();

    addNode(svc, svc.rootId, '同名版本', { type: 'version' });
    addNode(svc, svc.rootId, '同名版本', { type: 'version' });
    const duplicate = await catchDomainError(() =>
      callAgentTool(backend, 'next_work', { version: '同名版本' }),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    expect((duplicate.details['candidates'] as Array<{ id: string }>).length).toBe(2);

    const missing = await catchDomainError(() =>
      callAgentTool(backend, 'next_work', { version: '不存在' }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');
  });

  it('next_work：只保留未删除/未取消/未完成/非风险、叶子且 ready 的事项', async () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const ready = addNode(svc, version, '可开工', {
      status: 'in_progress',
      criteria: [{ description: '证据一' }],
      metadata: { priority: 'P1' },
    });
    const notStarted = addNode(svc, version, '未开始', { status: 'not_started' });
    const draft = addNode(svc, version, '草稿', { status: 'draft' });
    const paused = addNode(svc, version, '暂停');
    svc.dispatch({ type: 'change_status', nodeId: paused, to: 'in_progress' });
    svc.dispatch({ type: 'change_status', nodeId: paused, to: 'paused' });
    const completed = addNode(svc, version, '已完成', { status: 'in_progress' });
    completeLeaf(svc, completed);
    const cancelled = addNode(svc, version, '已取消', { status: 'in_progress' });
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不做' });
    const deleted = addNode(svc, version, '已删除');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    const risk = addNode(svc, version, '风险', { type: 'risk', status: 'in_progress' });
    const container = addNode(svc, version, '容器', { status: 'in_progress' });
    const child = addNode(svc, container, '子事项', { status: 'in_progress' });
    const prereq = addNode(svc, version, '前置', { status: 'in_progress' });
    const blocked = addNode(svc, version, '被阻塞', { status: 'in_progress' });
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prereq, dependentId: blocked });
    svc.dispatch({ type: 'set_progress', nodeId: ready, value: 0.5 });
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: ready,
      question: '是否继续？',
      options: [{ label: '是' }, { label: '否' }],
      blocking: false,
    });
    svc.dispatch({
      type: 'record_work_contract',
      itemId: ready,
      criteriaIds: [svc.state.items[ready]!.criteria[0]!.id],
      intent: '完成事项',
      stopConditions: ['验收通过'],
      reason: '开工',
    });
    const { backend } = memoryBackend(svc);

    const output = (await callAgentTool(backend, 'next_work', { version })) as NextWorkOutput;
    expect(output.schemaVersion).toBe(AGENT_TOOL_SCHEMA_VERSION);
    expect(output.revision).toBe(svc.revision);
    expect(output.versionId).toBe(version);
    expect(output.items.map((entry) => entry.id)).toEqual([ready, notStarted, prereq, child].sort());
    expect(output.total).toBe(4);
    expect(output.truncated).toBe(false);

    const readySummary = output.items.find((entry) => entry.id === ready)!;
    expect(readySummary).toMatchObject({
      id: ready,
      name: '可开工',
      path: 'V1/可开工',
      status: 'in_progress',
      progress: 0.5,
      priority: 'P1',
      openInquiries: 1,
      contractStatus: 'open',
    });
    const childSummary = output.items.find((entry) => entry.id === child)!;
    expect(childSummary.path).toBe('V1/容器/子事项');
    expect(childSummary.priority).toBeNull();
    expect(childSummary.openInquiries).toBe(0);
    expect(childSummary.contractStatus).toBe('none');
    for (const excluded of [draft, paused, completed, cancelled, deleted, risk, container, blocked]) {
      expect(output.items.some((entry) => entry.id === excluded)).toBe(false);
    }
  });

  it('next_work：默认/上限、截断、排序与同 revision 输出稳定', async () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const ids: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      ids.push(addNode(svc, version, `事项${String(index).padStart(2, '0')}`, { status: 'in_progress' }));
    }
    const { backend } = memoryBackend(svc);

    const byDefault = (await callAgentTool(backend, 'next_work', { version })) as NextWorkOutput;
    expect(byDefault.items).toHaveLength(10);
    expect(byDefault.total).toBe(12);
    expect(byDefault.truncated).toBe(true);
    expect(byDefault.items.map((entry) => entry.id)).toEqual([...ids].sort().slice(0, 10));

    const limited = (await callAgentTool(backend, 'next_work', { version, limit: 5 })) as NextWorkOutput;
    expect(limited.items).toHaveLength(5);
    expect(limited.total).toBe(12);
    expect(limited.truncated).toBe(true);

    const full = (await callAgentTool(backend, 'next_work', { version, limit: 50 })) as NextWorkOutput;
    expect(full.items).toHaveLength(12);
    expect(full.total).toBe(12);
    expect(full.truncated).toBe(false);

    const repeat = (await callAgentTool(backend, 'next_work', { version, limit: 5 })) as NextWorkOutput;
    expect(JSON.stringify(repeat)).toBe(JSON.stringify(limited));

    for (const limit of [0, 51, 1.5]) {
      const error = await catchDomainError(() =>
        callAgentTool(backend, 'next_work', { version, limit }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
    }
    const badVersion = await catchDomainError(() =>
      callAgentTool(backend, 'next_work', { version: '   ' }),
    );
    expect(badVersion.code).toBe('INVALID_ARGUMENT');
    const extra = await catchDomainError(() =>
      callAgentTool(backend, 'next_work', { project: 'p1' }),
    );
    expect(extra.code).toBe('INVALID_ARGUMENT');
  });

  it('item_brief：解析事项、生成 brief/v1、memoryLimit 与重名/未知事项', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '实现登录', {
      status: 'in_progress',
      criteria: [{ description: '条件一' }],
    });
    addNode(svc, svc.rootId, '同名事项');
    addNode(svc, svc.rootId, '同名事项');
    const { backend, dispatch } = memoryBackend(svc);

    const byId = (await callAgentTool(backend, 'item_brief', { item, memoryLimit: 1 })) as ItemBriefOutput;
    expect(byId.schemaVersion).toBe(AGENT_TOOL_SCHEMA_VERSION);
    expect(byId.revision).toBe(svc.revision);
    expect(byId.brief.schemaVersion).toBe('brief/v1');
    expect(byId.brief.generatedAt).toBe(FIXED_NOW);
    expect(byId.brief.revision).toBe(svc.revision);
    expect(byId.brief.target.id).toBe(item);
    expect(byId.brief.memory.entries.length).toBeLessThanOrEqual(1);
    expect(dispatch).not.toHaveBeenCalled();

    const byName = (await callAgentTool(backend, 'item_brief', { item: '实现登录' })) as ItemBriefOutput;
    expect(JSON.stringify(byName.brief)).toBe(JSON.stringify(byId.brief));

    const duplicate = await catchDomainError(() =>
      callAgentTool(backend, 'item_brief', { item: '同名事项' }),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    expect((duplicate.details['candidates'] as Array<{ id: string }>).length).toBe(2);

    const missing = await catchDomainError(() =>
      callAgentTool(backend, 'item_brief', { item: '不存在' }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    const badLimit = await catchDomainError(() =>
      callAgentTool(backend, 'item_brief', { item, memoryLimit: 0 }),
    );
    expect(badLimit.code).toBe('INVALID_ARGUMENT');

    const extra = await catchDomainError(() =>
      callAgentTool(backend, 'item_brief', { item, limit: 2 }),
    );
    expect(extra.code).toBe('INVALID_ARGUMENT');
  });

  it('record_evidence：只 dispatch submit_evidence，去空白、去重并返回事件 id', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '实现登录', {
      status: 'in_progress',
      criteria: [{ description: '条件一' }, { description: '条件二' }],
    });
    const [first, second] = svc.state.items[item]!.criteria.map((criterion) => criterion.id);
    const { backend, dispatch } = memoryBackend(svc);
    const before = svc.revision;

    const result = (await callAgentTool(backend, 'record_evidence', {
      item: '实现登录',
      uri: '  repo://evidence/1  ',
      description: '  提交测试报告  ',
      criterionIds: [` ${first} `, first, second!],
    })) as RecordEvidenceOutput;

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://evidence/1',
      description: '提交测试报告',
      criterionIds: [first, second],
    });
    expect(result.revision).toBe(before + 1);
    expect(result.itemId).toBe(item);
    expect(result.eventIds).toHaveLength(1);
    expect(svc.state.items[item]?.evidence[0]?.uri).toBe('repo://evidence/1');
    expect(svc.state.items[item]?.criteria.every((criterion) => criterion.status === 'met')).toBe(true);
  });

  it('record_evidence：输入校验 fail fast，跨事项条件由命令层拒绝并原样透传', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项A', {
      status: 'in_progress',
      criteria: [{ description: 'A 条件' }],
    });
    const other = addNode(svc, svc.rootId, '事项B', { status: 'in_progress' });
    const foreignCriterion = svc.state.items[item]!.criteria[0]!.id;
    const { backend, dispatch } = memoryBackend(svc);

    const missingUri = await catchDomainError(() =>
      callAgentTool(backend, 'record_evidence', { item, uri: '   ' }),
    );
    expect(missingUri.code).toBe('INVALID_ARGUMENT');
    const longUri = await catchDomainError(() =>
      callAgentTool(backend, 'record_evidence', { item, uri: 'x'.repeat(1001) }),
    );
    expect(longUri.code).toBe('INVALID_ARGUMENT');
    const longDescription = await catchDomainError(() =>
      callAgentTool(backend, 'record_evidence', {
        item,
        uri: 'repo://ok',
        description: 'x'.repeat(2001),
      }),
    );
    expect(longDescription.code).toBe('INVALID_ARGUMENT');
    const badCriteria = await catchDomainError(() =>
      callAgentTool(backend, 'record_evidence', {
        item,
        uri: 'repo://ok',
        criterionIds: 'criterion-1',
      }),
    );
    expect(badCriteria.code).toBe('INVALID_ARGUMENT');
    const tooManyCriteria = await catchDomainError(() =>
      callAgentTool(backend, 'record_evidence', {
        item,
        uri: 'repo://ok',
        criterionIds: Array.from({ length: 21 }, (_, index) => `c-${index}`),
      }),
    );
    expect(tooManyCriteria.code).toBe('INVALID_ARGUMENT');
    const emptyCriterion = await catchDomainError(() =>
      callAgentTool(backend, 'record_evidence', {
        item,
        uri: 'repo://ok',
        criterionIds: ['  '],
      }),
    );
    expect(emptyCriterion.code).toBe('INVALID_ARGUMENT');
    const extra = await catchDomainError(() =>
      callAgentTool(backend, 'record_evidence', { item, uri: 'repo://ok', reason: 'x' }),
    );
    expect(extra.code).toBe('INVALID_ARGUMENT');
    expect(dispatch).not.toHaveBeenCalled();

    const before = svc.revision;
    const crossItem = await catchDomainError(() =>
      callAgentTool(backend, 'record_evidence', {
        item: other,
        uri: 'repo://cross',
        criterionIds: [foreignCriterion],
      }),
    );
    expect(crossItem.code).toBe('NODE_NOT_FOUND');
    expect(crossItem.details).toMatchObject({
      nodeId: other,
      criterionId: foreignCriterion,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(svc.revision).toBe(before);
    expect(svc.state.items[other]?.evidence).toEqual([]);
    expect(svc.state.items[item]?.criteria[0]?.status).toBe('unknown');
  });

  it('固定会话：next_work → item_brief → record_evidence → 上下文 revision +1 且开工包出现新证据', async () => {
    const svc = makeService('示例项目');
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '实现登录', {
      status: 'in_progress',
      criteria: [{ description: '登录可用' }],
    });
    const criterion = svc.state.items[item]!.criteria[0]!.id;
    const { backend, dispatch } = memoryBackend(svc);

    const before = (await callAgentTool(backend, 'get_project_context', {})) as ProjectContextOutput;
    const work = (await callAgentTool(backend, 'next_work', { version: 'V1' })) as NextWorkOutput;
    expect(work.items[0]?.id).toBe(item);
    const briefBefore = (await callAgentTool(backend, 'item_brief', { item: '实现登录' })) as ItemBriefOutput;
    expect(briefBefore.brief.evidence).toEqual([]);

    const evidence = (await callAgentTool(backend, 'record_evidence', {
      item: '实现登录',
      uri: 'repo://docs/login-report',
      description: '登录测试报告',
      criterionIds: [criterion],
    })) as RecordEvidenceOutput;
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(evidence.revision).toBe(before.revision + 1);

    const after = (await callAgentTool(backend, 'get_project_context', {})) as ProjectContextOutput;
    expect(after.revision).toBe(before.revision + 1);
    expect(after.handoff.revision).toBe(before.revision + 1);
    const briefAfter = (await callAgentTool(backend, 'item_brief', { item })) as ItemBriefOutput;
    expect(briefAfter.brief.evidence.some((entry) => entry.uri === 'repo://docs/login-report')).toBe(
      true,
    );
  });
});
