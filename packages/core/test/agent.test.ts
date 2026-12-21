import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_TOOL_SCHEMA_VERSION,
  CASE_NARRATIVE_SCHEMA_VERSION,
  HANDOFF_SCHEMA_VERSION,
  INCEPTION_CONTEXT_SCHEMA_VERSION,
  INCEPTION_DRAFT_SCHEMA_VERSION,
  MEMORY_DRAFT_SCHEMA_VERSION,
  PLAN_REVIEW_SCHEMA_VERSION,
  PROPOSAL_COMMAND_LIMIT,
  REPLAN_DRAFT_SCHEMA_VERSION,
  SOURCE_CONTEXT_SCHEMA_VERSION,
  SOURCE_DRAFT_SCHEMA_VERSION,
  DomainError,
  ProjectService,
  buildInceptionContext,
  buildMemoryReview,
  buildPlanReview,
  buildSourceContext,
  buildWorkBrief,
  buildWorkContract,
  callAgentTool,
  caseFactIds,
  listAgentTools,
  nextCase,
  projectChanges,
  projectProposals,
  replanSignalRef,
  type AgentToolBackend,
  type AgentToolDispatchResult,
  type AskInquiryOutput,
  type CaseNarrativeOutput,
  type CheckPlanOutput,
  type Command,
  type DeclareContractOutput,
  type InceptionContext,
  type ItemBriefOutput,
  type MemoryReview,
  type NextWorkOutput,
  type PlanReview,
  type ProposeInceptionOutput,
  type ProposeMemoryOutput,
  type ProposePlanOutput,
  type ProposeReplanOutput,
  type ProposeSourceOutput,
  type ProjectContextOutput,
  type ProjectState,
  type RecordChangeOutput,
  type RecordEvidenceOutput,
  type RecordProgressOutput,
  type SourceContext,
} from '../src/index.js';
import { addNode, completeLeaf, makeService } from './helpers.js';

const gitMocks = vi.hoisted(() => ({
  execFileSync: vi.fn(() => {
    throw new Error('核心与 MCP 不应调用 git');
  }),
  execSync: vi.fn(() => {
    throw new Error('核心与 MCP 不应调用 git');
  }),
  spawnSync: vi.fn(() => {
    throw new Error('核心与 MCP 不应调用 git');
  }),
}));
vi.mock('node:child_process', () => gitMocks);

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
      'declare_contract',
      'ask_inquiry',
      'record_change',
      'check_plan',
      'propose_plan',
      'memory_review',
      'propose_memory',
      'challenge_context',
      'propose_challenge',
      'verification_context',
      'propose_verification',
      'cover_context',
      'propose_cover',
      'parallel_context',
      'propose_parallel',
      'shift_context',
      'propose_shift',
      'shift_report',
      'source_context',
      'propose_source',
      'plan_review',
      'propose_replan',
      'inception_context',
      'propose_inception',
    ]);
    const names = new Set(first.map((tool) => tool.name));
    for (const forbidden of [
      'answer_inquiry',
      'complete_node',
      'change_status',
      'cancel_node',
      'delete_node',
      'record_check',
      'record_review',
      'apply_plan',
      'resolve_proposal',
      'approve_proposal',
      'set_criterion_status',
      'claim_work',
      'release_work',
    ]) {
      expect(names.has(forbidden)).toBe(false);
    }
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
    const contract = first.find((tool) => tool.name === 'declare_contract')!;
    expect(contract.description).toContain('声明不是完成');
    expect(contract.inputSchema['required']).toEqual([
      'item',
      'intent',
      'criteria',
      'stopConditions',
      'reason',
    ]);
    const inquiry = first.find((tool) => tool.name === 'ask_inquiry')!;
    expect(inquiry.description).toContain('问询不是门禁');
    expect(inquiry.inputSchema['required']).toEqual(['question', 'options', 'reason']);
    const change = first.find((tool) => tool.name === 'record_change')!;
    expect(change.inputSchema['required']).toEqual(['item', 'commit', 'summary', 'files']);
    const check = first.find((tool) => tool.name === 'check_plan')!;
    expect(check.description).toContain('只读');
    expect(check.inputSchema['required']).toEqual(['commands']);
    const propose = first.find((tool) => tool.name === 'propose_plan')!;
    expect(propose.description).toContain('不执行计划命令');
    expect(propose.inputSchema['required']).toEqual(['commands', 'reason', 'proposalId']);
    const memoryReview = first.find((tool) => tool.name === 'memory_review')!;
    expect(memoryReview.description).toContain('只读');
    expect(memoryReview.inputSchema['required']).toBeUndefined();
    const proposeMemory = first.find((tool) => tool.name === 'propose_memory')!;
    expect(proposeMemory.description).toContain('不批准');
    expect(proposeMemory.description).toContain('不应用');
    expect(proposeMemory.inputSchema['required']).toEqual(['draft']);
    const coverContext = first.find((tool) => tool.name === 'cover_context')!;
    expect(coverContext.description).toContain('只读');
    expect(coverContext.inputSchema['required']).toEqual(['version']);
    const proposeCover = first.find((tool) => tool.name === 'propose_cover')!;
    expect(proposeCover.description).toContain('不批准');
    expect(proposeCover.description).toContain('不应用');
    expect(proposeCover.inputSchema['required']).toEqual(['draft']);
    const parallelContext = first.find((tool) => tool.name === 'parallel_context')!;
    expect(parallelContext.description).toContain('只读');
    expect(parallelContext.description).toContain('认领仍由人执行 CLI');
    expect(parallelContext.inputSchema['required']).toEqual(['version']);
    const proposeParallel = first.find((tool) => tool.name === 'propose_parallel')!;
    expect(proposeParallel.description).toContain('只成案');
    expect(proposeParallel.description).toContain('不批准');
    expect(proposeParallel.description).toContain('不应用');
    expect(proposeParallel.inputSchema['required']).toEqual(['draft']);
    const sourceContext = first.find((tool) => tool.name === 'source_context')!;
    expect(sourceContext.description).toContain('只读');
    expect(sourceContext.description).toContain('不写库');
    expect(sourceContext.inputSchema['required']).toEqual(['version']);
    expect(
      Object.keys(sourceContext.inputSchema['properties'] as Record<string, unknown>),
    ).toEqual(['version', 'limit']);
    const proposeSource = first.find((tool) => tool.name === 'propose_source')!;
    expect(proposeSource.description).toContain('只成案');
    expect(proposeSource.description).toContain('不批准');
    expect(proposeSource.description).toContain('不应用');
    expect(proposeSource.description).toContain('record_requirement');
    expect(proposeSource.inputSchema['required']).toEqual(['draft']);
    expect(
      Object.keys(proposeSource.inputSchema['properties'] as Record<string, unknown>),
    ).toEqual(['draft', 'dryRun']);
    const planReview = first.find((tool) => tool.name === 'plan_review')!;
    expect(planReview.description).toContain('只读');
    expect(planReview.description).toContain('不写库');
    expect(planReview.description).toContain('不是门禁');
    expect(planReview.inputSchema['required']).toEqual(['version']);
    expect(
      Object.keys(planReview.inputSchema['properties'] as Record<string, unknown>),
    ).toEqual(['version', 'limit']);
    const proposeReplan = first.find((tool) => tool.name === 'propose_replan')!;
    expect(proposeReplan.description).toContain('只成案');
    expect(proposeReplan.description).toContain('不批准');
    expect(proposeReplan.description).toContain('不应用');
    expect(proposeReplan.inputSchema['required']).toEqual(['draft']);
    expect(
      Object.keys(proposeReplan.inputSchema['properties'] as Record<string, unknown>),
    ).toEqual(['draft', 'dryRun']);
    const inceptionContext = first.find((tool) => tool.name === 'inception_context')!;
    expect(inceptionContext.description).toContain('只读');
    expect(inceptionContext.description).toContain('不写库');
    expect(inceptionContext.description).toContain('buildInceptionContext');
    expect(inceptionContext.inputSchema['required']).toEqual(['version']);
    expect(
      Object.keys(inceptionContext.inputSchema['properties'] as Record<string, unknown>),
    ).toEqual(['version', 'source', 'limit']);
    const proposeInception = first.find((tool) => tool.name === 'propose_inception')!;
    expect(proposeInception.description).toContain('只成案');
    expect(proposeInception.description).toContain('不批准');
    expect(proposeInception.description).toContain('不应用');
    expect(proposeInception.description).toContain('record_proposal');
    expect(proposeInception.inputSchema['required']).toEqual(['draft']);
    expect(
      Object.keys(proposeInception.inputSchema['properties'] as Record<string, unknown>),
    ).toEqual(['draft', 'dryRun']);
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

  it('declare_contract：按 id/唯一名称与条件 id/描述解析、去重并只 dispatch record_work_contract', async () => {
    const svc = makeService('示例项目');
    const item = addNode(svc, svc.rootId, '实现支付', {
      status: 'in_progress',
      criteria: [{ description: '下单成功' }, { description: '失败可重试' }],
    });
    const [first, second] = svc.state.items[item]!.criteria.map((criterion) => criterion.id);
    const { backend, dispatch } = memoryBackend(svc);
    const beforeItem = JSON.stringify(svc.state.items[item]);
    const beforeRevision = svc.revision;

    const result = (await callAgentTool(backend, 'declare_contract', {
      item: '实现支付',
      intent: '  完成支付主链路  ',
      criteria: [` ${first} `, '失败可重试', second, '下单成功'],
      stopConditions: ['  验收通过  ', '遇到阻塞'],
      assumptions: ['  接口保持兼容  '],
      reason: '  本回合先打通支付  ',
    })) as DeclareContractOutput;

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'record_work_contract',
      itemId: item,
      criteriaIds: [first, second],
      intent: '完成支付主链路',
      stopConditions: ['验收通过', '遇到阻塞'],
      assumptions: ['接口保持兼容'],
      reason: '本回合先打通支付',
    });
    expect(result.revision).toBe(beforeRevision + 1);
    expect(result.itemId).toBe(item);
    expect(result.criteriaIds).toEqual([first, second]);
    expect(result.eventIds).toHaveLength(1);
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);
    expect(svc.state.items[item]?.status).toBe('in_progress');
    expect(svc.state.items[item]?.criteria.map((criterion) => criterion.status)).toEqual([
      'unknown',
      'unknown',
    ]);
    const contract = buildWorkContract(svc.state, item);
    expect(contract.status).toBe('open');
    expect(contract.latest?.intent).toBe('完成支付主链路');
    expect(contract.criteria.map((criterion) => criterion.id)).toEqual([first, second]);

    const project_ = (await callAgentTool(backend, 'declare_contract', {
      item,
      intent: '再声明一次',
      criteria: [first],
      stopConditions: ['验收通过'],
      reason: '无需假设',
    })) as DeclareContractOutput;
    expect(project_.criteriaIds).toEqual([first]);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls[1]?.[0]).not.toHaveProperty('assumptions');
  });

  it('declare_contract：跨事项条件、空文本与超限 fail fast 且不 dispatch', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项A', {
      status: 'in_progress',
      criteria: [{ description: 'A 条件' }],
    });
    const other = addNode(svc, svc.rootId, '事项B', {
      status: 'in_progress',
      criteria: [{ description: 'B 条件' }],
    });
    const criterion = svc.state.items[item]!.criteria[0]!.id;
    const foreign = svc.state.items[other]!.criteria[0]!.id;
    const { backend, dispatch } = memoryBackend(svc);
    const before = svc.revision;

    const base = {
      item,
      intent: '完成事项',
      criteria: [criterion],
      stopConditions: ['验收通过'],
      reason: '记录契约',
    };
    const cases: Array<{ label: string; input: Record<string, unknown>; code: string }> = [
      { label: '空事项', input: { ...base, item: '   ' }, code: 'INVALID_ARGUMENT' },
      { label: '未知事项', input: { ...base, item: '不存在' }, code: 'NODE_NOT_FOUND' },
      { label: '空意图', input: { ...base, intent: '  ' }, code: 'INVALID_ARGUMENT' },
      { label: '意图超长', input: { ...base, intent: 'x'.repeat(501) }, code: 'INVALID_ARGUMENT' },
      { label: '条件非数组', input: { ...base, criteria: criterion }, code: 'INVALID_ARGUMENT' },
      { label: '条件为空', input: { ...base, criteria: [] }, code: 'INVALID_ARGUMENT' },
      { label: '条件项为空', input: { ...base, criteria: ['  '] }, code: 'INVALID_ARGUMENT' },
      {
        label: '条件超过 20 条',
        input: {
          ...base,
          criteria: Array.from({ length: 21 }, (_, index) => `不存在条件-${index}`),
        },
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '跨事项条件',
        input: { ...base, criteria: [foreign] },
        code: 'NODE_NOT_FOUND',
      },
      { label: '未知条件', input: { ...base, criteria: ['不存在'] }, code: 'NODE_NOT_FOUND' },
      {
        label: '停止条件为空',
        input: { ...base, stopConditions: [] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '停止条件超 5 条',
        input: {
          ...base,
          stopConditions: Array.from({ length: 6 }, (_, index) => `停止 ${index}`),
        },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '停止条件空文本',
        input: { ...base, stopConditions: ['  '] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '停止条件超长',
        input: { ...base, stopConditions: ['x'.repeat(201)] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '假设超 5 条',
        input: {
          ...base,
          assumptions: Array.from({ length: 6 }, (_, index) => `假设 ${index}`),
        },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '假设空文本',
        input: { ...base, assumptions: [' '] },
        code: 'INVALID_ARGUMENT',
      },
      { label: '空原因', input: { ...base, reason: '  ' }, code: 'INVALID_ARGUMENT' },
      { label: '原因超长', input: { ...base, reason: 'x'.repeat(2001) }, code: 'INVALID_ARGUMENT' },
      { label: '额外参数', input: { ...base, extra: true }, code: 'INVALID_ARGUMENT' },
    ];
    for (const entry of cases) {
      const error = await catchDomainError(() =>
        callAgentTool(backend, 'declare_contract', entry.input),
      );
      expect(error.code, entry.label).toBe(entry.code);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(before);
    expect(svc.state.items[item]?.criteria[0]?.status).toBe('unknown');
  });

  it('declare_contract：条件描述重复时要求用 id，解析后去重且数量上限按解析结果', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项', {
      status: 'in_progress',
      criteria: [{ description: '同名条件' }, { description: '同名条件' }],
    });
    const [first, second] = svc.state.items[item]!.criteria.map((criterion) => criterion.id);
    const { backend, dispatch } = memoryBackend(svc);

    const duplicate = await catchDomainError(() =>
      callAgentTool(backend, 'declare_contract', {
        item,
        intent: '完成事项',
        criteria: ['同名条件'],
        stopConditions: ['验收通过'],
        reason: '歧义描述',
      }),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    expect(dispatch).not.toHaveBeenCalled();

    const result = (await callAgentTool(backend, 'declare_contract', {
      item,
      intent: '完成事项',
      criteria: [first, '同名条件'.replace('同名条件', second!), second!],
      stopConditions: ['验收通过'],
      reason: '重复输入去重',
    })) as DeclareContractOutput;
    expect(result.criteriaIds).toEqual([first, second]);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('ask_inquiry：事项级与项目级范围、字符串/对象选项并只 dispatch record_inquiry', async () => {
    const svc = makeService('示例项目');
    const item = addNode(svc, svc.rootId, '实现支付', {
      status: 'in_progress',
      criteria: [{ description: '下单成功' }],
    });
    const { backend, dispatch } = memoryBackend(svc);
    const beforeItem = JSON.stringify(svc.state.items[item]);
    const beforeRevision = svc.revision;

    const itemResult = (await callAgentTool(backend, 'ask_inquiry', {
      item: '实现支付',
      question: '  支付失败时怎么重试？  ',
      options: [
        ' 立即重试 ',
        { label: '人工介入', tradeoff: ' 多一步操作 ' },
      ],
      recommendationIndex: 1,
      blocking: true,
      reason: '  需要确认重试策略  ',
    })) as AskInquiryOutput;

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: item,
      question: '支付失败时怎么重试？',
      options: [
        { label: '立即重试' },
        { label: '人工介入', tradeoff: '多一步操作' },
      ],
      recommendationIndex: 1,
      blocking: true,
    });
    expect(itemResult).toEqual({
      revision: beforeRevision + 1,
      scope: 'item',
      scopeId: item,
      eventIds: [expect.any(String)],
    });
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);
    expect(svc.state.items[item]?.status).toBe('in_progress');
    expect(svc.state.items[item]?.criteria[0]?.status).toBe('unknown');

    const globalResult = (await callAgentTool(backend, 'ask_inquiry', {
      question: '这版先做支付还是搜索？',
      options: ['支付', '搜索'],
      reason: '确认优先级',
    })) as AskInquiryOutput;
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls[1]?.[0]).toEqual({
      type: 'record_inquiry',
      scope: 'project',
      question: '这版先做支付还是搜索？',
      options: [{ label: '支付' }, { label: '搜索' }],
      blocking: false,
    });
    expect(globalResult.scope).toBe('project');
    expect(globalResult).not.toHaveProperty('scopeId');
    expect(globalResult.revision).toBe(beforeRevision + 2);

    const brief = buildWorkBrief(svc.state, item, { generatedAt: FIXED_NOW });
    expect(brief.inquiries.entries.map((entry) => entry.question)).toEqual(
      expect.arrayContaining(['支付失败时怎么重试？', '这版先做支付还是搜索？']),
    );
  });

  it('ask_inquiry：重复选项、空文本、超限、越界建议与非法参数 fail fast 且不 dispatch', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const { backend, dispatch } = memoryBackend(svc);
    const before = svc.revision;
    const base = {
      item,
      question: '问题？',
      options: ['选项A', '选项B'],
      reason: '需要决定',
    };
    const cases: Array<{ label: string; input: Record<string, unknown>; code: string }> = [
      { label: '空事项', input: { ...base, item: '  ' }, code: 'INVALID_ARGUMENT' },
      { label: '未知事项', input: { ...base, item: '不存在' }, code: 'NODE_NOT_FOUND' },
      { label: '空问题', input: { ...base, question: '  ' }, code: 'INVALID_ARGUMENT' },
      {
        label: '问题超长',
        input: { ...base, question: 'x'.repeat(2001) },
        code: 'INVALID_ARGUMENT',
      },
      { label: '选项非数组', input: { ...base, options: '选项A' }, code: 'INVALID_ARGUMENT' },
      { label: '选项为空', input: { ...base, options: [] }, code: 'INVALID_ARGUMENT' },
      {
        label: '选项超 5 条',
        input: { ...base, options: ['1', '2', '3', '4', '5', '6'] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '选项标签重复（去空白后）',
        input: { ...base, options: ['A', ' A '] },
        code: 'DUPLICATE',
      },
      {
        label: '对象标签重复',
        input: { ...base, options: [{ label: 'A' }, { label: ' A ' }] },
        code: 'DUPLICATE',
      },
      { label: '空标签', input: { ...base, options: ['  '] }, code: 'INVALID_ARGUMENT' },
      {
        label: '标签超长',
        input: { ...base, options: ['x'.repeat(201)] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '对象缺标签',
        input: { ...base, options: [{ tradeoff: '代价' }] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '取舍为空',
        input: { ...base, options: [{ label: 'A', tradeoff: '  ' }] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '取舍超长',
        input: { ...base, options: [{ label: 'A', tradeoff: 'x'.repeat(501) }] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '选项对象额外键',
        input: { ...base, options: [{ label: 'A', note: 'x' }] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '建议越界',
        input: { ...base, recommendationIndex: 2 },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '建议为负',
        input: { ...base, recommendationIndex: -1 },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '建议非整数',
        input: { ...base, recommendationIndex: 0.5 },
        code: 'INVALID_ARGUMENT',
      },
      { label: 'blocking 非布尔', input: { ...base, blocking: 'yes' }, code: 'INVALID_ARGUMENT' },
      { label: '空原因', input: { ...base, reason: '  ' }, code: 'INVALID_ARGUMENT' },
      { label: '原因超长', input: { ...base, reason: 'x'.repeat(2001) }, code: 'INVALID_ARGUMENT' },
      { label: '额外参数', input: { ...base, extra: true }, code: 'INVALID_ARGUMENT' },
    ];
    for (const entry of cases) {
      const error = await catchDomainError(() =>
        callAgentTool(backend, 'ask_inquiry', entry.input),
      );
      expect(error.code, entry.label).toBe(entry.code);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(before);
    expect(svc.state.items[item]?.status).toBe('not_started');
  });

  it('Demo：声明契约 → 提问询 → 开工包与回合契约同时可见，revision +2 且不改事项', async () => {
    const svc = makeService('示例项目');
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '实现登录', {
      status: 'in_progress',
      criteria: [{ description: '登录可用' }, { description: '失败有提示' }],
    });
    const [first, second] = svc.state.items[item]!.criteria.map((criterion) => criterion.id);
    const { backend, dispatch } = memoryBackend(svc);
    const beforeRevision = svc.revision;
    const beforeItem = JSON.stringify(svc.state.items[item]);

    await callAgentTool(backend, 'declare_contract', {
      item: '实现登录',
      intent: '打通登录主链路',
      criteria: [first, '失败有提示'],
      stopConditions: ['验收通过'],
      assumptions: ['沿用现有会话存储'],
      reason: '开工前声明本回合范围',
    });
    await callAgentTool(backend, 'ask_inquiry', {
      item: '实现登录',
      question: '失败提示放在登录页还是弹窗？',
      options: ['登录页内联', { label: '弹窗', tradeoff: '遮挡表单' }],
      recommendationIndex: 0,
      blocking: false,
      reason: '需要产品确认交互',
    });

    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(svc.revision).toBe(beforeRevision + 2);
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);
    expect(svc.state.items[item]?.status).toBe('in_progress');
    expect(svc.state.items[item]?.criteria.map((criterion) => criterion.status)).toEqual([
      'unknown',
      'unknown',
    ]);

    const contract = buildWorkContract(svc.state, item);
    expect(contract.status).toBe('open');
    expect(contract.latest).toMatchObject({
      intent: '打通登录主链路',
      stopConditions: ['验收通过'],
      assumptions: ['沿用现有会话存储'],
      reason: '开工前声明本回合范围',
    });
    expect(contract.criteria.map((criterion) => criterion.id)).toEqual([first, second]);

    const brief = (await callAgentTool(backend, 'item_brief', { item: '实现登录' })) as ItemBriefOutput;
    expect(brief.revision).toBe(beforeRevision + 2);
    expect(brief.brief.revision).toBe(beforeRevision + 2);
    expect(brief.brief.inquiries.entries).toHaveLength(1);
    expect(brief.brief.inquiries.entries[0]).toMatchObject({
      question: '失败提示放在登录页还是弹窗？',
      status: 'open',
      scope: 'item',
      scopeId: item,
      recommendationIndex: 0,
      blocking: false,
    });
    expect(brief.brief.inquiries.entries[0]?.options.map((option) => option.label)).toEqual([
      '登录页内联',
      '弹窗',
    ]);

    const work = (await callAgentTool(backend, 'next_work', { version })) as NextWorkOutput;
    expect(work.revision).toBe(beforeRevision + 2);
    expect(work.items[0]).toMatchObject({
      id: item,
      openInquiries: 1,
      contractStatus: 'open',
    });
  });

  it('record_change：只 dispatch record_change，commit / 路径规范化由命令层负责并返回规范化 commit', async () => {
    const svc = makeService('示例项目');
    const item = addNode(svc, svc.rootId, '改动事项', { status: 'in_progress' });
    const { backend, dispatch } = memoryBackend(svc);
    const beforeRevision = svc.revision;
    const beforeItem = JSON.stringify(svc.state.items[item]);

    const output = (await callAgentTool(backend, 'record_change', {
      item: '改动事项',
      commit: '  AAAAAAA  ',
      summary: '  修复校验  ',
      files: [{ path: './src//a.ts', additions: 2, deletions: 1 }],
      totals: { files: 1 },
    })) as RecordChangeOutput;

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'record_change',
      itemId: item,
      commit: '  AAAAAAA  ',
      summary: '  修复校验  ',
      files: [{ path: './src//a.ts', additions: 2, deletions: 1 }],
      totals: { files: 1 },
    });
    expect(output).toEqual({
      revision: beforeRevision + 1,
      itemId: item,
      commit: 'aaaaaaa',
      eventIds: [expect.any(String)],
    });
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);
    const [change] = projectChanges(svc.state);
    expect(change).toMatchObject({
      itemId: item,
      commit: 'aaaaaaa',
      summary: '修复校验',
      files: [{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }],
      stats: { files: 1, additions: 2, deletions: 1 },
    });
  });

  it('record_change：files 数量、字段与事项解析 fail fast 且不 dispatch', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '改动事项');
    const { backend, dispatch } = memoryBackend(svc);
    const base = {
      item,
      commit: 'a'.repeat(7),
      summary: '记录改动',
      files: [{ path: 'src/a.ts' }],
    };
    const cases: Array<{ label: string; input: Record<string, unknown>; code: string }> = [
      { label: 'files 为空', input: { ...base, files: [] }, code: 'INVALID_ARGUMENT' },
      {
        label: 'files 超过 200 条',
        input: {
          ...base,
          files: Array.from({ length: 201 }, (_, index) => ({ path: `src/${index}.ts` })),
        },
        code: 'INVALID_ARGUMENT',
      },
      { label: 'files 非数组', input: { ...base, files: 'src/a.ts' }, code: 'INVALID_ARGUMENT' },
      {
        label: '文件条目额外键',
        input: { ...base, files: [{ path: 'src/a.ts', extra: true }] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: 'totals 非对象',
        input: { ...base, totals: [] },
        code: 'INVALID_ARGUMENT',
      },
      { label: '未知事项', input: { ...base, item: '不存在' }, code: 'NODE_NOT_FOUND' },
      { label: '额外参数', input: { ...base, extra: true }, code: 'INVALID_ARGUMENT' },
    ];
    for (const entry of cases) {
      const error = await catchDomainError(() =>
        callAgentTool(backend, 'record_change', entry.input),
      );
      expect(error.code, entry.label).toBe(entry.code);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectChanges(svc.state)).toEqual([]);
  });

  it('check_plan：只读复用 checkPlan，返回 findings 且绝不 dispatch', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '待取消事项');
    const { backend, dispatch } = memoryBackend(svc);
    const beforeRevision = svc.revision;
    const beforeState = JSON.stringify(svc.state);

    const output = (await callAgentTool(backend, 'check_plan', {
      commands: [{ type: 'cancel_node', nodeId: item, reason: '不做' }],
      expectedRevision: beforeRevision,
    })) as CheckPlanOutput;

    expect(output.commands).toBe(1);
    expect(output.blocking).toBe(1);
    expect(output.warning).toBe(0);
    expect(output.findings.map((finding) => finding.code)).toContain('irreversible_command');
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(beforeRevision);
    expect(JSON.stringify(svc.state)).toBe(beforeState);
  });

  it('check_plan：预演失败、基线、目标与意图审查都转换为 finding', async () => {
    const svc = makeService();
    const target = addNode(svc, svc.rootId, '目标事项');
    const other = addNode(svc, svc.rootId, '范围外事项');
    const { backend, dispatch } = memoryBackend(svc);

    const failed = (await callAgentTool(backend, 'check_plan', {
      commands: [{ type: 'set_progress', nodeId: 'missing-item', value: 0.5 }],
      expectedRevision: svc.revision,
    })) as CheckPlanOutput;
    expect(failed.blocking).toBe(1);
    expect(failed.findings.map((finding) => finding.code)).toContain('simulation_failed');

    const missingBaseline = (await callAgentTool(backend, 'check_plan', {
      commands: [{ type: 'set_progress', nodeId: target, value: 0.2 }],
    })) as CheckPlanOutput;
    expect(missingBaseline.blocking).toBe(0);
    expect(missingBaseline.warning).toBe(1);
    expect(missingBaseline.findings[0]?.code).toBe('baseline_missing');

    const stale = (await callAgentTool(backend, 'check_plan', {
      commands: [{ type: 'set_progress', nodeId: target, value: 0.2 }],
      expectedRevision: svc.revision - 1,
    })) as CheckPlanOutput;
    expect(stale.findings.map((finding) => finding.code)).toContain('baseline_stale');

    const outOfScope = (await callAgentTool(backend, 'check_plan', {
      commands: [{ type: 'update_node', nodeId: other, patch: { name: '改名' } }],
      target,
      expectedRevision: svc.revision,
    })) as CheckPlanOutput;
    expect(outOfScope.findings.map((finding) => finding.code)).toContain('out_of_scope');

    const intent = (await callAgentTool(backend, 'check_plan', {
      commands: [{ type: 'update_node', nodeId: target, patch: { name: '改名' } }],
      intent: 'zzzzzz-完全未命中的意图',
      expectedRevision: svc.revision,
    })) as CheckPlanOutput;
    expect(intent.findings.map((finding) => finding.code)).toContain('intent_no_target');

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('propose_plan：合法计划构建完整 record_proposal 并只 dispatch 该命令，项目状态未被应用', async () => {
    const svc = makeService('示例项目');
    const item = addNode(svc, svc.rootId, '实现支付', { status: 'not_started' });
    const { backend, dispatch } = memoryBackend(svc);
    const beforeRevision = svc.revision;
    const commands: Command[] = [{ type: 'change_status', nodeId: item, to: 'in_progress' }];

    const output = (await callAgentTool(backend, 'propose_plan', {
      commands,
      reason: '  开始实现支付  ',
      proposalId: '  proposal-1  ',
      planId: 'plan-1',
      intent: '  打通支付主链路  ',
    })) as ProposePlanOutput;

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'record_proposal',
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: beforeRevision,
      reason: '开始实现支付',
      intent: '打通支付主链路',
      commands,
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 1, removed: 0 },
    });
    expect(output).toEqual({
      revision: beforeRevision + 1,
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: beforeRevision,
      blocking: 0,
      warning: 0,
      eventIds: [expect.any(String)],
    });

    const [proposal] = projectProposals(svc.state);
    expect(proposal).toMatchObject({
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: beforeRevision,
      intent: '打通支付主链路',
      commands,
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 1, removed: 0 },
      status: 'proposed',
    });
    expect(svc.state.items[item]?.status).toBe('not_started');
  });

  it('propose_plan：blocking、基线过期与预演失败都抛 PLAN_CHECK_BLOCKED 且不落库', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const { backend, dispatch } = memoryBackend(svc);
    const beforeRevision = svc.revision;

    const blocked = await catchDomainError(() =>
      callAgentTool(backend, 'propose_plan', {
        commands: [{ type: 'cancel_node', nodeId: item, reason: '不做' }],
        reason: '取消事项',
        proposalId: 'p-blocked',
      }),
    );
    expect(blocked.code).toBe('PLAN_CHECK_BLOCKED');
    expect(blocked.details).toMatchObject({
      proposalId: 'p-blocked',
      planId: 'p-blocked',
      baselineRevision: beforeRevision,
      blocking: 1,
    });
    expect(
      (blocked.details['findings'] as Array<{ code: string }>).map((finding) => finding.code),
    ).toContain('irreversible_command');

    const stale = await catchDomainError(() =>
      callAgentTool(backend, 'propose_plan', {
        commands: [{ type: 'change_status', nodeId: item, to: 'in_progress' }],
        reason: '基线过期',
        proposalId: 'p-stale',
        expectedRevision: beforeRevision - 1,
      }),
    );
    expect(stale.code).toBe('PLAN_CHECK_BLOCKED');
    expect(
      (stale.details['findings'] as Array<{ code: string }>).map((finding) => finding.code),
    ).toContain('baseline_stale');

    const simulationFailed = await catchDomainError(() =>
      callAgentTool(backend, 'propose_plan', {
        commands: [{ type: 'set_progress', nodeId: 'missing-item', value: 0.5 }],
        reason: '预演失败',
        proposalId: 'p-fail',
      }),
    );
    expect(simulationFailed.code).toBe('PLAN_CHECK_BLOCKED');
    expect(
      (simulationFailed.details['findings'] as Array<{ code: string }>).map(
        (finding) => finding.code,
      ),
    ).toContain('simulation_failed');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(beforeRevision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_plan：命令 1–49 条上限与字段校验 fail fast 且不 dispatch', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const { backend, dispatch } = memoryBackend(svc);
    const valid: Command = { type: 'set_progress', nodeId: item, value: 0.2 };
    const base = { reason: '记录提案', proposalId: 'p-limit' };
    const cases: Array<{ label: string; input: Record<string, unknown>; code: string }> = [
      { label: '空命令', input: { ...base, commands: [] }, code: 'INVALID_ARGUMENT' },
      {
        label: '超过 49 条',
        input: {
          ...base,
          commands: Array.from({ length: PROPOSAL_COMMAND_LIMIT + 1 }, () => valid),
        },
        code: 'INVALID_ARGUMENT',
      },
      { label: 'commands 非数组', input: { ...base, commands: 'x' }, code: 'INVALID_ARGUMENT' },
      {
        label: '缺 proposalId',
        input: { commands: [valid], reason: '记录提案' },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空 reason',
        input: { ...base, reason: '  ', commands: [valid] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空 intent',
        input: { ...base, intent: '  ', commands: [valid] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '负 expectedRevision',
        input: { ...base, expectedRevision: -1, commands: [valid] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '额外参数',
        input: { ...base, extra: true, commands: [valid] },
        code: 'INVALID_ARGUMENT',
      },
    ];
    for (const entry of cases) {
      const error = await catchDomainError(() =>
        callAgentTool(backend, 'propose_plan', entry.input),
      );
      expect(error.code, entry.label).toBe(entry.code);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_plan：重复 proposalId 由命令层拒绝，不新增 revision 或提案', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const { backend, dispatch } = memoryBackend(svc);

    await callAgentTool(backend, 'propose_plan', {
      commands: [{ type: 'update_node', nodeId: item, patch: { name: '改名' } }],
      reason: '第一次提案',
      proposalId: 'p-dup',
    });
    const revision = svc.revision;

    const error = await catchDomainError(() =>
      callAgentTool(backend, 'propose_plan', {
        commands: [{ type: 'update_node', nodeId: item, patch: { name: '再改名' } }],
        reason: '第二次提案',
        proposalId: 'p-dup',
        planId: 'plan-other',
      }),
    );
    expect(error.code).toBe('DUPLICATE');
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('memory_review：只读复用 buildMemoryReview，version / since / limit 生效且绝不 dispatch', async () => {
    const svc = makeService('记忆项目');
    const version = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const item = addNode(svc, version, '登录');
    svc.dispatch({ type: 'record_conclusion', kind: 'note', text: '项目笔记', scope: 'project' });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'assumption',
      text: '会话可复用',
      scope: 'item',
      scopeId: item,
    });
    const { backend, dispatch } = memoryBackend(svc);
    const before = JSON.stringify(svc.state);

    const full = (await callAgentTool(backend, 'memory_review', {})) as MemoryReview;
    expect(full).toEqual(buildMemoryReview(svc.state, { generatedAt: FIXED_NOW }));
    expect(full.boundary.readOnly).toBe(true);
    expect(full.boundary.writes).toEqual([]);

    const filtered = (await callAgentTool(backend, 'memory_review', {
      version: 'V1.0',
      since: 0,
      limit: 1,
    })) as MemoryReview;
    expect(filtered.filter).toEqual({ versionId: version, sinceRevision: 0, limit: 1 });
    expect(filtered.assumptions).toHaveLength(1);
    expect(filtered.assumptions[0]!.text).toBe('会话可复用');

    expect(dispatch).not.toHaveBeenCalled();
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('memory_review：非法参数 fail fast 且不 dispatch', async () => {
    const svc = makeService();
    const { backend, dispatch } = memoryBackend(svc);
    const cases: Array<[string, Record<string, unknown>]> = [
      ['since 负数', { since: -1 }],
      ['since 非整数', { since: 1.5 }],
      ['since 超过 revision', { since: svc.revision + 1 }],
      ['limit 0', { limit: 0 }],
      ['version 空串', { version: '  ' }],
      ['未知参数', { extra: true }],
    ];
    for (const [label, input] of cases) {
      const error = await catchDomainError(() => callAgentTool(backend, 'memory_review', input));
      expect(error.code, label).toBe('INVALID_ARGUMENT');
    }
    const unknownVersion = await catchDomainError(() =>
      callAgentTool(backend, 'memory_review', { version: '不存在' }),
    );
    expect(unknownVersion.code).toBe('NODE_NOT_FOUND');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('propose_memory：只 dispatch 一条 record_proposal，提案待批准且草案未应用', async () => {
    const svc = makeService('记忆提案');
    addNode(svc, svc.rootId, '登录');
    const evidence = svc.state.events[0]!.eventId;
    const { backend, dispatch } = memoryBackend(svc);
    const baseline = svc.revision;
    const draft = {
      schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
      proposalId: 'proposal:memory-1',
      reason: '整理登录记忆',
      intent: '记录一条结论',
      operations: [
        {
          type: 'record_conclusion',
          kind: 'decision',
          text: '登录使用短期令牌',
          scope: 'project',
          reason: '安全基线',
          evidence: [evidence],
        },
      ],
    };

    const output = (await callAgentTool(backend, 'propose_memory', {
      draft,
    })) as ProposeMemoryOutput;

    expect(dispatch).toHaveBeenCalledTimes(1);
    const [command, expectedRevision] = dispatch.mock.calls[0]!;
    expect(expectedRevision).toBe(baseline);
    expect(command.type).toBe('record_proposal');
    if (command.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(command.commands).toEqual([
      {
        type: 'record_conclusion',
        kind: 'decision',
        text: '登录使用短期令牌',
        scope: 'project',
        reason: `安全基线 [evidence: ${evidence}]`,
      },
    ]);
    expect(output).toMatchObject({
      revision: baseline + 1,
      proposalId: 'proposal:memory-1',
      planId: 'proposal:memory-1',
      baselineRevision: baseline,
      blocking: 0,
      warning: 0,
      commands: 1,
      diff: { added: 0, updated: 0, removed: 0 },
    });
    expect(output.eventIds).toHaveLength(1);

    const proposals = projectProposals(svc.state);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ proposalId: 'proposal:memory-1', status: 'proposed' });
    // 未批准、未应用：草案结论没有落成 conclusion.recorded。
    expect(svc.state.events.filter((event) => event.type === 'conclusion.recorded')).toHaveLength(
      0,
    );
  });

  it('propose_memory：非法草案、未知证据与 blocking 预演都 fail fast 且不 dispatch', async () => {
    const svc = makeService('记忆提案');
    const evidence = svc.state.events[0]!.eventId;
    const { backend, dispatch } = memoryBackend(svc);
    const before = svc.revision;

    const invalid = await catchDomainError(() =>
      callAgentTool(backend, 'propose_memory', {
        draft: { schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION, reason: '  ', operations: [] },
      }),
    );
    expect(invalid.code).toBe('INVALID_ARGUMENT');
    expect(invalid.details).toBeTruthy();

    const unknownEvidence = await catchDomainError(() =>
      callAgentTool(backend, 'propose_memory', {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          reason: '维护记忆',
          proposalId: 'proposal:bad-evidence',
          operations: [
            {
              type: 'retract_conclusion',
              conclusionId: 'conclusion:missing',
              reason: '原因',
              evidence: ['event:missing'],
            },
          ],
        },
      }),
    );
    expect(unknownEvidence.code).toBe('NODE_NOT_FOUND');

    const blocked = await catchDomainError(() =>
      callAgentTool(backend, 'propose_memory', {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          reason: '维护记忆',
          proposalId: 'proposal:blocked',
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: '笔记',
              scope: 'version',
              scopeId: 'version:missing',
              reason: '原因',
              evidence: [evidence],
            },
          ],
        },
      }),
    );
    expect(blocked.code).toBe('PLAN_CHECK_BLOCKED');
    expect(blocked.details).toMatchObject({
      proposalId: 'proposal:blocked',
      planId: 'proposal:blocked',
    });

    const missingDraft = await catchDomainError(() =>
      callAgentTool(backend, 'propose_memory', {}),
    );
    expect(missingDraft.code).toBe('INVALID_ARGUMENT');

    const extra = await catchDomainError(() =>
      callAgentTool(backend, 'propose_memory', { draft: {}, dryRun: true }),
    );
    expect(extra.code).toBe('INVALID_ARGUMENT');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(before);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('source_context 与 buildSourceContext 同源：只读，limit 截断保留全量计数，错误码同源', async () => {
    const svc = makeService('来源上下文');
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const recordSource = (title: string) =>
      svc.dispatch({
        type: 'record_source',
        title,
        text: [
          `第一段：${'甲'.repeat(1200)}`,
          `第二段：${'乙'.repeat(1200)}`,
          `第三段：${'丙'.repeat(1200)}`,
        ].join('\n\n'),
      });
    recordSource('登录 PRD');
    recordSource('登录 PRD 2');
    const { backend, dispatch } = memoryBackend(svc);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildSourceContext(svc.state, version, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const output = (await callAgentTool(backend, 'source_context', {
      version,
    })) as SourceContext;
    expect(JSON.parse(JSON.stringify(output))).toEqual(expected);
    expect(output.schemaVersion).toBe(SOURCE_CONTEXT_SCHEMA_VERSION);
    expect(output.baseRevision).toBe(revision);
    expect(output.sources).toHaveLength(2);
    expect(output.sources[0]!.chunks).toHaveLength(3);
    expect(output.sources[0]!.chunks.map((chunk) => chunk.ref)).toEqual([
      `source:${output.sources[0]!.sourceId}:c1`,
      `source:${output.sources[0]!.sourceId}:c2`,
      `source:${output.sources[0]!.sourceId}:c3`,
    ]);
    expect(output.facts.some((fact) => fact.kind === 'source')).toBe(true);
    expect(output.facts.some((fact) => fact.kind === 'clause')).toBe(true);
    expect(output.draft.schemaVersion).toBe(SOURCE_DRAFT_SCHEMA_VERSION);

    const limited = (await callAgentTool(backend, 'source_context', {
      version,
      limit: 1,
    })) as SourceContext;
    expect(limited.sources).toHaveLength(1);
    expect(limited.counts.sources).toMatchObject({ total: 2, kept: 1 });
    expect(limited.truncation.sources).toMatchObject({
      total: 2,
      kept: 1,
      limit: 1,
      truncated: true,
    });
    expect(limited.draft).toEqual(output.draft);

    const missing = await catchDomainError(() =>
      callAgentTool(backend, 'source_context', { version: '不存在' }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');
    const badLimit = await catchDomainError(() =>
      callAgentTool(backend, 'source_context', { version, limit: 0 }),
    );
    expect(badLimit.code).toBe('INVALID_ARGUMENT');
    const extra = await catchDomainError(() =>
      callAgentTool(backend, 'source_context', { version, approve: true }),
    );
    expect(extra.code).toBe('INVALID_ARGUMENT');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('Demo：source_context → propose_source 只落一条待批提案，plan 侧可见且未应用', async () => {
    const svc = makeService('来源提案 Demo');
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const events = svc.dispatch({
      type: 'record_source',
      title: '登录 PRD',
      text: [
        `第一段：${'甲'.repeat(1200)}`,
        `第二段：${'乙'.repeat(1200)}`,
        `第三段：${'丙'.repeat(1200)}`,
      ].join('\n\n'),
    });
    const sourceId = String(
      events.find((event) => event.type === 'source.recorded')!.payload['sourceId'],
    );
    const refs = [1, 2, 3].map((index) => `source:${sourceId}:c${index}`);
    const { backend, dispatch } = memoryBackend(svc);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const context = (await callAgentTool(backend, 'source_context', {
      version,
    })) as SourceContext;
    expect(context.sources[0]!.chunks.map((chunk) => chunk.ref)).toEqual(refs);
    expect(context.facts.map((fact) => fact.ref)).toContain('clause:delivery');
    expect(context.facts.map((fact) => fact.ref)).toContain(`source:${sourceId}`);

    const draft = {
      schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision: context.baseRevision,
      reason: '从来源提取问题与边界',
      operations: [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '玩家不知道怎么开始登录',
          sourceRefs: [refs[0]!],
        },
        {
          type: 'record_requirement',
          kind: 'boundary',
          text: '本版不做第三方登录',
          sourceRefs: [refs[2]!],
          refs: ['clause:delivery'],
        },
      ],
    };

    const dry = (await callAgentTool(backend, 'propose_source', {
      draft,
      dryRun: true,
    })) as ProposeSourceOutput;
    expect(dry).toMatchObject({
      proposalOnly: true,
      dryRun: true,
      baselineRevision: revision,
      versionId: version,
      operations: 2,
      blocking: 0,
      warning: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const written = (await callAgentTool(backend, 'propose_source', {
      draft,
    })) as ProposeSourceOutput;
    expect(written).toMatchObject({
      proposalOnly: true,
      dryRun: false,
      baselineRevision: revision,
      versionId: version,
      operations: 2,
      blocking: 0,
      warning: 0,
      revision: revision + 1,
    });
    expect(written.eventIds).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const [command, expectedRevision] = dispatch.mock.calls[0]!;
    expect(expectedRevision).toBe(revision);
    expect(command.type).toBe('record_proposal');
    if (command.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(command.commands.map((entry) => entry.type)).toEqual([
      'record_requirement',
      'record_requirement',
    ]);
    expect(command.commands[0]).toMatchObject({ refs: [refs[0]!] });
    expect(command.commands[1]).toMatchObject({ refs: [refs[2]!, 'clause:delivery'] });

    expect(svc.state.events).toHaveLength(eventCount + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
    expect(svc.state.events.some((event) => event.type === 'requirement.recorded')).toBe(false);
    expect(svc.state.events.some((event) => event.type === 'plan.approved')).toBe(false);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: written.proposalId, planId: written.planId, status: 'proposed' },
    ]);
  });

  it('propose_source：基线过期 / 未知引用 / 非白名单 / 未知参数 / blocking 都 fail fast 且不 dispatch', async () => {
    const svc = makeService('来源提案校验');
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const events = svc.dispatch({
      type: 'record_source',
      title: '登录 PRD',
      text: `第一段：${'甲'.repeat(1200)}`,
    });
    const sourceId = String(
      events.find((event) => event.type === 'source.recorded')!.payload['sourceId'],
    );
    const chunkRef = `source:${sourceId}:c1`;
    const { backend, dispatch } = memoryBackend(svc);
    const revision = svc.revision;
    const baseDraft = (operations: unknown[], overrides: Record<string, unknown> = {}) => ({
      schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision: revision,
      reason: '校验来源草案',
      operations,
      ...overrides,
    });
    const problemOp = (overrides: Record<string, unknown> = {}) => ({
      type: 'record_requirement',
      kind: 'problem',
      text: '问题',
      sourceRefs: [chunkRef],
      ...overrides,
    });

    const stale = await catchDomainError(() =>
      callAgentTool(backend, 'propose_source', {
        draft: baseDraft([problemOp()], { baseRevision: revision - 1 }),
      }),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.details).toMatchObject({
      baseRevision: revision - 1,
      currentRevision: revision,
    });

    const unknownChunk = await catchDomainError(() =>
      callAgentTool(backend, 'propose_source', {
        draft: baseDraft([problemOp({ sourceRefs: ['source:missing:c1'] })]),
      }),
    );
    expect(unknownChunk.code).toBe('INVALID_ARGUMENT');

    const unknownFact = await catchDomainError(() =>
      callAgentTool(backend, 'propose_source', {
        draft: baseDraft([problemOp({ refs: ['goal:missing'] })]),
      }),
    );
    expect(unknownFact.code).toBe('INVALID_ARGUMENT');

    for (const draft of [
      baseDraft([{ type: 'record_goal', kind: 'problem', text: '非白名单', sourceRefs: [chunkRef] }]),
      baseDraft([problemOp({ extra: true })]),
    ]) {
      const error = await catchDomainError(() =>
        callAgentTool(backend, 'propose_source', { draft }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
    }

    const missingDraft = await catchDomainError(() =>
      callAgentTool(backend, 'propose_source', {}),
    );
    expect(missingDraft.code).toBe('INVALID_ARGUMENT');
    const badDryRun = await catchDomainError(() =>
      callAgentTool(backend, 'propose_source', {
        draft: baseDraft([problemOp()]),
        dryRun: 'yes',
      }),
    );
    expect(badDryRun.code).toBe('INVALID_ARGUMENT');
    const extraArg = await catchDomainError(() =>
      callAgentTool(backend, 'propose_source', {
        draft: baseDraft([problemOp()]),
        apply: true,
      }),
    );
    expect(extraArg.code).toBe('INVALID_ARGUMENT');

    const blocked = await catchDomainError(() =>
      callAgentTool(backend, 'propose_source', {
        draft: baseDraft([problemOp({ supersedes: ['requirement:missing'] })]),
      }),
    );
    expect(blocked.code).toBe('PLAN_CHECK_BLOCKED');
    expect(blocked.details).toMatchObject({
      versionId: version,
      blocking: expect.any(Number),
    });
    expect(
      (blocked.details['findings'] as Array<{ code: string }>).map((finding) => finding.code),
    ).toContain('simulation_failed');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  describe('起始工具', () => {
    function recordSource(svc: ProjectService, title: string) {
      return svc.dispatch({
        type: 'record_source',
        title,
        text: [
          `第一段：${'甲'.repeat(1200)}`,
          `第二段：${'乙'.repeat(1200)}`,
          `第三段：${'丙'.repeat(1200)}`,
        ].join('\n\n'),
      });
    }

    it('inception_context 与 buildInceptionContext 同源：只读，source / limit 同口径，错误码同源', async () => {
      const svc = makeService('起始上下文');
      const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
      recordSource(svc, '登录 PRD');
      recordSource(svc, '支付 PRD');
      const { backend, dispatch } = memoryBackend(svc);
      const revision = svc.revision;
      const eventCount = svc.state.events.length;

      const expected = JSON.parse(
        JSON.stringify(
          buildInceptionContext(svc.state, version, {
            generatedAt: svc.state.project.updatedAt,
          }),
        ),
      ) as Record<string, unknown>;

      const output = (await callAgentTool(backend, 'inception_context', {
        version,
      })) as InceptionContext;
      expect(JSON.parse(JSON.stringify(output))).toEqual(expected);
      expect(output.schemaVersion).toBe(INCEPTION_CONTEXT_SCHEMA_VERSION);
      expect(output.baseRevision).toBe(revision);
      expect(output.sources).toHaveLength(2);
      expect(output.skeleton.schemaVersion).toBe(INCEPTION_DRAFT_SCHEMA_VERSION);
      expect(output.skeleton.version).toBe(version);
      expect(output.skeleton.baseRevision).toBe(revision);

      const limited = (await callAgentTool(backend, 'inception_context', {
        version,
        limit: 1,
      })) as InceptionContext;
      expect(limited.sources).toHaveLength(1);
      expect(limited.counts.sources).toMatchObject({ total: 2, kept: 1 });
      expect(limited.truncation.sources).toMatchObject({
        total: 2,
        kept: 1,
        limit: 1,
        truncated: true,
      });
      expect(limited.draftContract).toEqual(output.draftContract);

      const firstSource = limited.sources[0]!;
      const filtered = (await callAgentTool(backend, 'inception_context', {
        version,
        source: firstSource.sourceId,
      })) as InceptionContext;
      expect(filtered.sources.map((entry) => entry.sourceId)).toEqual([firstSource.sourceId]);

      const missing = await catchDomainError(() =>
        callAgentTool(backend, 'inception_context', { version: '不存在' }),
      );
      expect(missing.code).toBe('NODE_NOT_FOUND');
      const unknownSource = await catchDomainError(() =>
        callAgentTool(backend, 'inception_context', { version, source: '不存在的来源' }),
      );
      expect(unknownSource.code).toBe('NODE_NOT_FOUND');
      const badLimit = await catchDomainError(() =>
        callAgentTool(backend, 'inception_context', { version, limit: 0 }),
      );
      expect(badLimit.code).toBe('INVALID_ARGUMENT');
      const extra = await catchDomainError(() =>
        callAgentTool(backend, 'inception_context', { version, approve: true }),
      );
      expect(extra.code).toBe('INVALID_ARGUMENT');

      expect(dispatch).not.toHaveBeenCalled();
      expect(svc.revision).toBe(revision);
      expect(svc.state.events).toHaveLength(eventCount);
    });

    it('Demo：inception_context → propose_inception 只落一条待批提案，plan 侧可见且未应用', async () => {
      const svc = makeService('起始提案 Demo');
      const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
      const events = recordSource(svc, '登录 PRD');
      const sourceId = String(
        events.find((event) => event.type === 'source.recorded')!.payload['sourceId'],
      );
      const chunkRef = `source:${sourceId}:c1`;
      const { backend, dispatch } = memoryBackend(svc);
      const revision = svc.revision;
      const eventCount = svc.state.events.length;

      const context = (await callAgentTool(backend, 'inception_context', {
        version,
      })) as InceptionContext;
      const draft = {
        ...context.skeleton,
        reason: '从来源定义这一版',
        delivery: '用户可以登录',
        requirements: [
          { kind: 'problem', text: '登录失败没有提示', sourceRefs: [chunkRef] },
        ],
      };

      const dry = (await callAgentTool(backend, 'propose_inception', {
        draft,
        dryRun: true,
      })) as ProposeInceptionOutput;
      expect(dry).toMatchObject({
        proposalOnly: true,
        dryRun: true,
        baselineRevision: revision,
        versionId: version,
        commandCount: 2,
        blocking: 0,
        warning: 0,
        revision: null,
        eventIds: [],
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(projectProposals(svc.state)).toEqual([]);

      const written = (await callAgentTool(backend, 'propose_inception', {
        draft,
      })) as ProposeInceptionOutput;
      expect(written).toMatchObject({
        proposalOnly: true,
        dryRun: false,
        baselineRevision: revision,
        versionId: version,
        commandCount: 2,
        blocking: 0,
        warning: 0,
        revision: revision + 1,
      });
      expect(written.eventIds).toHaveLength(1);
      expect(dispatch).toHaveBeenCalledTimes(1);
      const [command, expectedRevision] = dispatch.mock.calls[0]!;
      expect(expectedRevision).toBe(revision);
      expect(command.type).toBe('record_proposal');
      if (command.type !== 'record_proposal') throw new Error('期望 record_proposal');
      expect(command.commands.map((entry) => entry.type)).toEqual([
        'update_node',
        'record_requirement',
      ]);

      expect(svc.state.events).toHaveLength(eventCount + 1);
      expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
      expect(svc.state.events.some((event) => event.type === 'requirement.recorded')).toBe(false);
      expect(svc.state.events.some((event) => event.type === 'plan.approved')).toBe(false);
      expect(projectProposals(svc.state)).toMatchObject([
        { proposalId: written.proposalId, planId: written.planId, status: 'proposed' },
      ]);
    });

    it('propose_inception：基线过期 / 未知引用 / 未知参数 / blocking 都 fail fast 且不 dispatch', async () => {
      const svc = makeService('起始提案校验');
      const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
      const events = recordSource(svc, '登录 PRD');
      const sourceId = String(
        events.find((event) => event.type === 'source.recorded')!.payload['sourceId'],
      );
      const chunkRef = `source:${sourceId}:c1`;
      const { backend, dispatch } = memoryBackend(svc);
      const revision = svc.revision;
      const baseDraft = (overrides: Record<string, unknown> = {}) => ({
        schemaVersion: INCEPTION_DRAFT_SCHEMA_VERSION,
        version,
        baseRevision: revision,
        reason: '校验起始草案',
        requirements: [{ kind: 'problem', text: '问题', sourceRefs: [chunkRef] }],
        inquiries: [],
        ...overrides,
      });

      const stale = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {
          draft: baseDraft({ baseRevision: revision - 1 }),
        }),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect(stale.details).toMatchObject({
        baseRevision: revision - 1,
        currentRevision: revision,
      });

      const unknownVersion = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {
          draft: baseDraft({ version: '不存在' }),
        }),
      );
      expect(unknownVersion.code).toBe('NODE_NOT_FOUND');

      const unknownChunk = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {
          draft: baseDraft({
            requirements: [
              { kind: 'problem', text: '未知来源', sourceRefs: ['source:missing:c1'] },
            ],
          }),
        }),
      );
      expect(unknownChunk.code).toBe('INVALID_ARGUMENT');

      const unknownFact = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {
          draft: baseDraft({
            requirements: [{ kind: 'evidence', text: '未知事实', refs: ['goal:missing'] }],
          }),
        }),
      );
      expect(unknownFact.code).toBe('INVALID_ARGUMENT');

      const unknownField = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', { draft: baseDraft({ extra: true }) }),
      );
      expect(unknownField.code).toBe('INVALID_ARGUMENT');

      const empty = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {
          draft: baseDraft({ requirements: [] }),
        }),
      );
      expect(empty.code).toBe('PLAN_CHECK_BLOCKED');
      expect(
        (empty.details['findings'] as Array<{ code: string }>).map((finding) => finding.code),
      ).toContain('empty_plan');

      const blocked = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {
          draft: baseDraft({
            requirements: [
              {
                kind: 'problem',
                text: '替代不存在的论证',
                supersedes: ['requirement:missing'],
              },
            ],
          }),
        }),
      );
      expect(blocked.code).toBe('PLAN_CHECK_BLOCKED');
      expect(blocked.details).toMatchObject({
        versionId: version,
        blocking: expect.any(Number),
      });
      expect(
        (blocked.details['findings'] as Array<{ code: string }>).map((finding) => finding.code),
      ).toContain('simulation_failed');

      const missingDraft = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {}),
      );
      expect(missingDraft.code).toBe('INVALID_ARGUMENT');
      const badDryRun = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {
          draft: baseDraft(),
          dryRun: 'yes',
        }),
      );
      expect(badDryRun.code).toBe('INVALID_ARGUMENT');
      const extraArg = await catchDomainError(() =>
        callAgentTool(backend, 'propose_inception', {
          draft: baseDraft(),
          apply: true,
        }),
      );
      expect(extraArg.code).toBe('INVALID_ARGUMENT');

      expect(dispatch).not.toHaveBeenCalled();
      expect(svc.revision).toBe(revision);
      expect(projectProposals(svc.state)).toEqual([]);
    });
  });

  describe('计划体检 / 修订工具', () => {
    /** 演示版本：来源未映射 + 承诺子句没有目标，两条信号都带稳定 ref。 */
    function planReviewDemo() {
      const svc = makeService('计划修订项目');
      const version = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
      svc.dispatch({ type: 'update_node', nodeId: version, patch: { goal: '交付登录闭环' } });
      svc.dispatch({ type: 'change_status', nodeId: version, to: 'in_progress' });
      svc.dispatch({
        type: 'record_source',
        title: '登录 PRD',
        text: '第一段：登录必须可用。\n\n第二段：登录失败要可恢复。',
      });
      svc.dispatch({
        type: 'record_alignment',
        versionId: version,
        promise: svc.state.versions[version]!.description,
        clauses: [{ key: 'c1', text: '登录必须可用', goalIds: [] }],
        reason: '记录映射',
      });
      return { svc, version };
    }

    function sampleReplanDraft(review: PlanReview, version: string) {
      const actions = review.stages.flatMap((stage) => stage.actions);
      const source = actions.find((action) => action.stage === 'source')!;
      const promise = actions.find((action) => action.stage === 'promise')!;
      return {
        schemaVersion: REPLAN_DRAFT_SCHEMA_VERSION,
        baseRevision: review.revision,
        reason: '补登录目标与事项，回应来源未映射与承诺无目标',
        addresses: [replanSignalRef(source), replanSignalRef(promise)],
        draft: {
          schemaVersion: 'version-draft/v1',
          draftId: 'replan-demo',
          version,
          baseRevision: review.revision,
          delivery: null,
          expectation: null,
          goals: [
            {
              key: 'g-login',
              name: '登录目标',
              content: '完成登录闭环',
              kind: 'implementation',
              items: ['i-login'],
              serves: ['c1'],
            },
          ],
          systems: [],
          items: [
            {
              key: 'i-login',
              name: '登录事项',
              goal: 'g-login',
              type: null,
              parent: null,
              system: null,
              criteria: [{ description: '登录可用', required: true }],
              dependsOn: [],
            },
          ],
        },
      };
    }

    it('plan_review 与 buildPlanReview 同源：只读，limit 截断保留全量计数，错误码同源', async () => {
      const { svc, version } = planReviewDemo();
      const { backend, dispatch } = memoryBackend(svc);
      const revision = svc.revision;
      const eventCount = svc.state.events.length;
      const generatedAt = svc.state.project.updatedAt;
      const expected = JSON.parse(
        JSON.stringify(buildPlanReview(svc.state, version, { generatedAt })),
      ) as Record<string, unknown>;

      const output = (await callAgentTool(backend, 'plan_review', { version })) as PlanReview;
      expect(JSON.parse(JSON.stringify(output))).toEqual(expected);
      expect(output.schemaVersion).toBe(PLAN_REVIEW_SCHEMA_VERSION);
      expect(output.revision).toBe(revision);
      expect(output.version.id).toBe(version);
      expect(output.stages.map((stage) => stage.stage)).toEqual([
        'source',
        'promise',
        'outcome',
        'experience',
        'delivery',
      ]);
      expect(output.stages.flatMap((stage) => stage.actions).length).toBeGreaterThan(0);
      expect(output.boundary).toContain('不是门禁');

      const limited = (await callAgentTool(backend, 'plan_review', {
        version,
        limit: 1,
      })) as PlanReview;
      for (const [index, stage] of limited.stages.entries()) {
        const full = output.stages[index]!;
        expect(stage.total).toBe(full.total);
        expect(stage.kept).toBe(Math.min(1, full.total));
        expect(stage.truncated).toBe(full.total > 1);
      }
      expect(limited.counts).toEqual(output.counts);
      expect(limited.keptCounts.total).toBeLessThanOrEqual(output.stages.length);

      const missing = await catchDomainError(() =>
        callAgentTool(backend, 'plan_review', { version: '不存在' }),
      );
      expect(missing.code).toBe('NODE_NOT_FOUND');
      const badLimit = await catchDomainError(() =>
        callAgentTool(backend, 'plan_review', { version, limit: 0 }),
      );
      expect(badLimit.code).toBe('INVALID_ARGUMENT');
      const tooLarge = await catchDomainError(() =>
        callAgentTool(backend, 'plan_review', { version, limit: 501 }),
      );
      expect(tooLarge.code).toBe('INVALID_ARGUMENT');
      const extra = await catchDomainError(() =>
        callAgentTool(backend, 'plan_review', { version, approve: true }),
      );
      expect(extra.code).toBe('INVALID_ARGUMENT');

      expect(dispatch).not.toHaveBeenCalled();
      expect(svc.revision).toBe(revision);
      expect(svc.state.events).toHaveLength(eventCount);
    });

    it('Demo：plan_review → propose_replan 只落一条待批提案，plan 侧可见且未应用', async () => {
      const { svc, version } = planReviewDemo();
      const { backend, dispatch } = memoryBackend(svc);
      const revision = svc.revision;
      const eventCount = svc.state.events.length;

      const review = (await callAgentTool(backend, 'plan_review', { version })) as PlanReview;
      const draft = sampleReplanDraft(review, version);
      expect(draft.addresses).toHaveLength(2);

      const dry = (await callAgentTool(backend, 'propose_replan', {
        draft,
        dryRun: true,
      })) as ProposeReplanOutput;
      expect(dry).toMatchObject({
        proposalOnly: true,
        dryRun: true,
        baselineRevision: revision,
        versionId: version,
        addresses: draft.addresses,
        blocking: 0,
        revision: null,
        eventIds: [],
      });
      expect(dry.commands).toBeGreaterThan(0);
      expect(dispatch).not.toHaveBeenCalled();
      expect(projectProposals(svc.state)).toEqual([]);

      const written = (await callAgentTool(backend, 'propose_replan', {
        draft,
      })) as ProposeReplanOutput;
      expect(written).toMatchObject({
        proposalOnly: true,
        dryRun: false,
        baselineRevision: revision,
        versionId: version,
        addresses: draft.addresses,
        blocking: 0,
        revision: revision + 1,
      });
      expect(written.eventIds).toHaveLength(1);
      expect(dispatch).toHaveBeenCalledTimes(1);
      const [command, expectedRevision] = dispatch.mock.calls[0]!;
      expect(expectedRevision).toBe(revision);
      expect(command.type).toBe('record_proposal');
      if (command.type !== 'record_proposal') throw new Error('期望 record_proposal');
      expect(command.commands.length).toBe(written.commands);
      expect(command.commands.every((entry) => entry.type !== 'resolve_proposal')).toBe(true);

      // 只成案：内嵌命令未执行，只追加 plan.proposed；plan 侧可见待批提案。
      expect(svc.state.events).toHaveLength(eventCount + 1);
      expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
      expect(svc.state.events.some((event) => event.type === 'plan.approved')).toBe(false);
      expect(Object.values(svc.state.items).some((item) => item.name === '登录事项')).toBe(false);
      expect(projectProposals(svc.state)).toMatchObject([
        { proposalId: written.proposalId, planId: written.planId, status: 'proposed' },
      ]);

      const after = (await callAgentTool(backend, 'plan_review', { version })) as PlanReview;
      expect(after.stages.flatMap((stage) => stage.actions).length).toBeGreaterThan(0);
    });

    it('propose_replan：基线过期 / 未知 address / 非白名单 / 未知参数 / blocking 都 fail fast 且不 dispatch', async () => {
      const { svc, version } = planReviewDemo();
      const { backend, dispatch } = memoryBackend(svc);
      const revision = svc.revision;
      const review = (await callAgentTool(backend, 'plan_review', { version })) as PlanReview;
      const sample = sampleReplanDraft(review, version);
      const baseDraft = (overrides: Record<string, unknown> = {}) => ({
        ...sample,
        ...overrides,
      });

      const stale = await catchDomainError(() =>
        callAgentTool(backend, 'propose_replan', {
          draft: baseDraft({ baseRevision: revision - 1 }),
        }),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect(stale.details).toMatchObject({
        baseRevision: revision - 1,
        currentRevision: revision,
      });

      const unknownAddress = await catchDomainError(() =>
        callAgentTool(backend, 'propose_replan', {
          draft: baseDraft({ addresses: ['signal:source:unmapped_chunk:missing'] }),
        }),
      );
      expect(unknownAddress.code).toBe('INVALID_ARGUMENT');

      const duplicateAddress = await catchDomainError(() =>
        callAgentTool(backend, 'propose_replan', {
          draft: baseDraft({ addresses: [sample.addresses[0], sample.addresses[0]] }),
        }),
      );
      expect(duplicateAddress.code).toBe('DUPLICATE');

      const unknownField = await catchDomainError(() =>
        callAgentTool(backend, 'propose_replan', {
          draft: baseDraft({
            draft: { ...sample.draft, extra: true },
          }),
        }),
      );
      expect(unknownField.code).toBe('INVALID_ARGUMENT');

      const missingDraft = await catchDomainError(() =>
        callAgentTool(backend, 'propose_replan', {}),
      );
      expect(missingDraft.code).toBe('INVALID_ARGUMENT');
      const badDryRun = await catchDomainError(() =>
        callAgentTool(backend, 'propose_replan', { draft: sample, dryRun: 'yes' }),
      );
      expect(badDryRun.code).toBe('INVALID_ARGUMENT');
      const extraArg = await catchDomainError(() =>
        callAgentTool(backend, 'propose_replan', { draft: sample, apply: true }),
      );
      expect(extraArg.code).toBe('INVALID_ARGUMENT');

      const item = sample.draft.items[0]!;
      const blocked = await catchDomainError(() =>
        callAgentTool(backend, 'propose_replan', {
          draft: baseDraft({
            draft: { ...sample.draft, items: [{ ...item, parent: 'i-login' }] },
          }),
        }),
      );
      expect(blocked.code).toBe('PLAN_CHECK_BLOCKED');
      expect(blocked.details).toMatchObject({
        versionId: version,
        blocking: expect.any(Number),
      });
      expect(
        (blocked.details['findings'] as Array<{ code: string }>).map((finding) => finding.code),
      ).toContain('parent_cycle');

      expect(dispatch).not.toHaveBeenCalled();
      expect(svc.revision).toBe(revision);
      expect(projectProposals(svc.state)).toEqual([]);
    });
  });

  it('record_change / check_plan / propose_plan 不调用 git', async () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const { backend } = memoryBackend(svc);
    const commands: Command[] = [{ type: 'set_progress', nodeId: item, value: 0.3 }];

    await callAgentTool(backend, 'record_change', {
      item,
      commit: 'b'.repeat(7),
      summary: '不调用 git',
      files: [{ path: 'src/a.ts' }],
    });
    await callAgentTool(backend, 'check_plan', {
      commands,
      expectedRevision: svc.revision,
    });
    await callAgentTool(backend, 'propose_plan', {
      commands,
      reason: '不调用 git',
      proposalId: 'p-no-git',
    });

    expect(gitMocks.execFileSync).not.toHaveBeenCalled();
    expect(gitMocks.execSync).not.toHaveBeenCalled();
    expect(gitMocks.spawnSync).not.toHaveBeenCalled();
  });

  it('Demo：记录改动 → check_plan 看到 blocking finding → propose_plan 生成待批准提案且未应用', async () => {
    const svc = makeService('示例项目');
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '实现登录', { status: 'in_progress' });
    const { backend, dispatch } = memoryBackend(svc);

    const change = (await callAgentTool(backend, 'record_change', {
      item: '实现登录',
      commit: 'c'.repeat(40),
      summary: '补充登录校验',
      files: [{ path: 'src/login.ts', status: 'modified', additions: 12, deletions: 3 }],
    })) as RecordChangeOutput;
    expect(change.revision).toBe(svc.revision);

    const checked = (await callAgentTool(backend, 'check_plan', {
      commands: [{ type: 'cancel_node', nodeId: item, reason: '取消实现' }],
      expectedRevision: svc.revision,
    })) as CheckPlanOutput;
    expect(checked.blocking).toBeGreaterThan(0);
    expect(checked.findings.some((finding) => finding.severity === 'blocking')).toBe(true);

    const proposed = (await callAgentTool(backend, 'propose_plan', {
      commands: [{ type: 'update_node', nodeId: item, patch: { name: '实现登录（含校验）' } }],
      reason: '补充登录校验后更新事项名称',
      proposalId: 'proposal:demo',
      intent: '实现登录',
      expectedRevision: svc.revision,
    })) as ProposePlanOutput;
    expect(proposed.revision).toBe(svc.revision);
    expect(dispatch).toHaveBeenCalledTimes(2);

    const proposals = projectProposals(svc.state);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      proposalId: 'proposal:demo',
      planId: 'proposal:demo',
      status: 'proposed',
      commands: [{ type: 'update_node', nodeId: item, patch: { name: '实现登录（含校验）' } }],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 1, removed: 0 },
    });
    // 项目状态未被应用：事项名称保持原值。
    expect(svc.state.items[item]?.name).toBe('实现登录');
    expect(projectChanges(svc.state)).toHaveLength(1);
  });
});

describe('case_narrative 工具', () => {
  /** 记录一条待答问询；返回问询 id。 */
  function recordInquiry(svc: ReturnType<typeof makeService>): string {
    const event = svc.dispatch({
      type: 'record_inquiry',
      scope: 'project',
      question: '叙事校验用哪个方案？',
      options: [{ label: '方案 A' }, { label: '方案 B' }],
      blocking: false,
    })[0]!;
    return String(event.payload['inquiryId']);
  }

  it('合法叙事：返回 case-narrative/v1 报告与命中引用，只读不 dispatch', async () => {
    const svc = makeService();
    recordInquiry(svc);
    const { backend, dispatch } = memoryBackend(svc);
    const generatedAt = svc.state.project.updatedAt;
    const judgment = nextCase(svc.state, { generatedAt });
    const factIds = caseFactIds(judgment);
    expect(factIds.length).toBeGreaterThan(0);
    const revision = svc.revision;
    const before = JSON.stringify(svc.state);

    const output = (await callAgentTool(backend, 'case_narrative', {
      target: judgment.target!.id,
      narrative: {
        schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
        claims: [{ text: '引用本案事实', cites: [factIds[0]!] }],
      },
    })) as CaseNarrativeOutput;

    expect(output.schemaVersion).toBe(CASE_NARRATIVE_SCHEMA_VERSION);
    expect(output.revision).toBe(revision);
    expect(output.case.target).toEqual(judgment.target);
    expect(output.claims).toEqual([
      { index: 0, text: '引用本案事实', cites: [factIds[0]!] },
    ]);
    expect(output.warning).toBeNull();
    expect(output.rejectedCites).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('坏叙事整份拒绝：details.rejected 逐条列出未知引用，不写库', async () => {
    const svc = makeService();
    recordInquiry(svc);
    const { backend, dispatch } = memoryBackend(svc);
    const revision = svc.revision;

    const error = await catchDomainError(() =>
      callAgentTool(backend, 'case_narrative', {
        narrative: {
          schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
          claims: [
            { text: '第一条', cites: ['command:9:missing'] },
            { text: '第二条', cites: ['agenda:nope'] },
          ],
        },
      }),
    );

    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.details['reason']).toBe('unknown_cite');
    expect(error.details['path']).toBe('$.claims[0].cites[0]');
    expect(error.details['rejected']).toEqual([
      { path: '$.claims[0].cites[0]', cite: 'command:9:missing' },
      { path: '$.claims[1].cites[0]', cite: 'agenda:nope' },
    ]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('未知 target 保持 NODE_NOT_FOUND，不伪造案件', async () => {
    const svc = makeService();
    const { backend, dispatch } = memoryBackend(svc);

    const error = await catchDomainError(() =>
      callAgentTool(backend, 'case_narrative', {
        target: '不存在',
        narrative: {
          schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
          claims: [{ text: '引用', cites: ['proposal:missing'] }],
        },
      }),
    );

    expect(error.code).toBe('NODE_NOT_FOUND');
    expect(dispatch).not.toHaveBeenCalled();
  });
});
