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
  type ProjectContextOutput,
  type ProjectState,
  type RecordProgressOutput,
} from '../src/index.js';
import { addNode, makeService } from './helpers.js';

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
    expect(first.map((tool) => tool.name)).toEqual(['get_project_context', 'record_progress']);
    for (const tool of first) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema['type']).toBe('object');
      expect(tool.inputSchema['additionalProperties']).toBe(false);
    }
    const record = first.find((tool) => tool.name === 'record_progress')!;
    expect(record.inputSchema['required']).toEqual(['item', 'value', 'reason']);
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
});
