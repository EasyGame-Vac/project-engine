import { PassThrough, type Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  DomainError,
  ProjectService,
  createSequentialIds,
  createSteppingClock,
  type AgentToolBackend,
  type AgentToolDispatchResult,
  type Command,
} from '@project-engine/core';
import { HubClient } from '../src/client.js';
import {
  JSON_RPC_ERROR_CODES,
  MCP_LATEST_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  createHubAgentBackend,
  createMcpSession,
  runMcpServer,
  type JsonRpcResponse,
} from '../src/mcp.js';

const FIXED_NOW = '2026-12-01T00:00:00.000Z';

function makeProject() {
  const svc = ProjectService.create(
    { name: '示例项目', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock('2026-11-24T09:00:00.000Z'),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
  const events = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name: '实现登录', type: 'task', status: 'in_progress' },
  });
  const itemId = events.find((event) => event.type === 'item.created')?.nodeId;
  if (!itemId) throw new Error('测试事项创建失败');
  const dispatch = vi.fn(
    async (command: Command, expectedRevision?: number): Promise<AgentToolDispatchResult> => {
      if (expectedRevision !== undefined && expectedRevision !== svc.revision) {
        throw new DomainError('VERSION_CONFLICT', '修订号冲突', {
          expected: expectedRevision,
          actual: svc.revision,
        });
      }
      const committed = svc.dispatch(command);
      return { revision: svc.revision, events: committed };
    },
  );
  const backend: AgentToolBackend = {
    getState: async () => svc.state,
    dispatch,
    now: () => FIXED_NOW,
  };
  return { svc, itemId, backend, dispatch };
}

async function runChunks(
  backend: AgentToolBackend,
  chunks: string[],
): Promise<{ frames: JsonRpcResponse[]; text: string }> {
  const input = new PassThrough();
  const written: string[] = [];
  const output = {
    write(chunk: string | Uint8Array) {
      written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    },
  } as unknown as Writable;
  const done = runMcpServer({ backend, input, output });
  for (const chunk of chunks) input.write(chunk);
  input.end();
  await done;
  const text = written.join('');
  const frames = text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as JsonRpcResponse);
  return { frames, text };
}

function toolPayload(frame: JsonRpcResponse): {
  text: string;
  isError: boolean;
  parsed: Record<string, unknown>;
} {
  if (!('result' in frame)) throw new Error(`期望 result 帧：${JSON.stringify(frame)}`);
  const result = frame.result as {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  const text = result.content[0]?.text ?? '';
  return {
    text,
    isError: result.isError === true,
    parsed: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('MCP stdio 协议帧', () => {
  it('initialize 协商版本、返回 tools 能力与 serverInfo；通知不响应；ping 空结果', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    for (const version of MCP_PROTOCOL_VERSIONS) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: version,
        method: 'initialize',
        params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 't', version: '1' } },
      });
      expect(response).not.toBeNull();
      const result = (response as { result: Record<string, unknown> }).result;
      expect(result['protocolVersion']).toBe(version);
      expect(result['capabilities']).toMatchObject({ tools: {} });
      expect(result['serverInfo']).toMatchObject({ name: 'rdhub', version: '0.1.0' });
    }

    const negotiated = await session.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'initialize',
      params: { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    });
    expect((negotiated as { result: { protocolVersion: string } }).result.protocolVersion).toBe(
      MCP_LATEST_PROTOCOL_VERSION,
    );

    expect(
      await session.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    ).toBeNull();
    expect(await session.handleMessage({ jsonrpc: '2.0', method: 'notifications/unknown' })).toBeNull();
    expect(
      await session.handleMessage({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
        params: {},
      }),
    ).toBeNull();

    const ping = await session.handleMessage({ jsonrpc: '2.0', id: 10, method: 'ping' });
    expect(ping).toEqual({ jsonrpc: '2.0', id: 10, result: {} });
  });

  it('协议错误：未知方法 -32601、坏 JSON -32700、缺参数 -32602', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    const unknownMethod = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'resources/list',
    });
    expect(unknownMethod).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      error: { code: JSON_RPC_ERROR_CODES.methodNotFound },
    });

    expect(
      await session.handleMessage({ jsonrpc: '2.0', method: 'resources/list' }),
    ).toBeNull();

    const badJson = await session.handleLine('{"jsonrpc": "2.0", ');
    expect(badJson).not.toBeNull();
    expect(JSON.parse(badJson as string)).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: JSON_RPC_ERROR_CODES.parseError },
    });

    const missingInitializeParams = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
    });
    expect(missingInitializeParams).toMatchObject({
      id: 2,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const missingVersion = await session.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'initialize',
      params: {},
    });
    expect(missingVersion).toMatchObject({
      id: 3,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const missingCallParams = await session.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
    });
    expect(missingCallParams).toMatchObject({
      id: 4,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const missingToolName = await session.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { arguments: {} },
    });
    expect(missingToolName).toMatchObject({
      id: 5,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const missingRequiredArgs = await session.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'record_progress', arguments: { item: '实现登录' } },
    });
    expect(missingRequiredArgs).toMatchObject({
      id: 6,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const extraArgs = await session.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'get_project_context', arguments: { project: 'p1' } },
    });
    expect(extraArgs).toMatchObject({
      id: 7,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });

  it('tools/list 返回固定十个工具，schema 明确 additionalProperties:false', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);
    const response = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    if (!response || !('result' in response)) throw new Error('期望 tools/list result');
    const tools = (response.result as { tools: Array<Record<string, unknown>> }).tools;
    expect(tools.map((tool) => tool['name'])).toEqual([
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
    ]);
    for (const tool of tools) {
      expect(typeof tool['description']).toBe('string');
      const schema = tool['inputSchema'] as Record<string, unknown>;
      expect(schema['additionalProperties']).toBe(false);
      expect(schema['type']).toBe('object');
    }
  });

  it('tools/call 领域错误与未知工具返回 isError:true 的 text 内容，不是 JSON-RPC error', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    const duplicate = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'record_progress', arguments: { item: '不存在', value: 0.5, reason: 'x' } },
    });
    expect(duplicate).not.toBeNull();
    expect('result' in (duplicate as JsonRpcResponse)).toBe(true);
    const missing = toolPayload(duplicate as JsonRpcResponse);
    expect(missing.isError).toBe(true);
    expect(missing.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof missing.parsed['message']).toBe('string');
    expect(missing.parsed['details']).toBeTruthy();

    const outOfRange = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'record_progress', arguments: { item: '实现登录', value: 1.5, reason: 'x' } },
    });
    const rangeError = toolPayload(outOfRange as JsonRpcResponse);
    expect(rangeError.isError).toBe(true);
    expect(rangeError.parsed['code']).toBe('INVALID_ARGUMENT');

    const unknownTool = await session.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'unknown_tool', arguments: {} },
    });
    const unknown = toolPayload(unknownTool as JsonRpcResponse);
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('INVALID_ARGUMENT');
    expect(unknown.parsed['details']).toMatchObject({ tool: 'unknown_tool' });
  });

  it('同一输入稳定输出', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);
    const line = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_project_context', arguments: {} },
    });
    const first = await session.handleLine(line);
    const second = await session.handleLine(line);
    expect(second).toBe(first);

    const listLine = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(await session.handleLine(listLine)).toBe(await session.handleLine(listLine));
  });

  it('分块输入：跨 chunk 拼接帧，EOF 余量也处理，stdout 全为 JSON-RPC 帧', async () => {
    const { backend } = makeProject();
    const { frames, text } = await runChunks(backend, [
      '{"jsonrpc":"2.0","id":1,"meth',
      'od":"ping"}\n{"jsonrpc":"2.0",',
      '"method":"notifications/initialized"}\n',
      '{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n',
      '{"jsonrpc":"2.0","id":3,"method":"ping"}',
    ]);
    expect(frames.map((frame) => frame.id)).toEqual([1, 2, 3]);
    expect(frames[0]).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    for (const line of text.split('\n').filter((entry) => entry.length > 0)) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  it('坏 JSON 帧：返回 -32700 且不中断后续帧', async () => {
    const { backend } = makeProject();
    const { frames } = await runChunks(backend, [
      'not-json\n',
      '{"jsonrpc":"2.0","id":2,"method":"ping"}\n',
    ]);
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: JSON_RPC_ERROR_CODES.parseError },
    });
    expect(frames[1]).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  });

  it('固定会话 Demo：initialize → tools/list → get_project_context → next_work → item_brief → record_evidence → get_project_context', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const initialRevision = svc.revision;
    const requests = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: MCP_LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'demo', version: '1' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_project_context', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'next_work', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'item_brief', arguments: { item: '实现登录' } },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'record_evidence',
          arguments: {
            item: '实现登录',
            uri: '  repo://docs/login-report  ',
            description: '登录测试报告',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'get_project_context', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'item_brief', arguments: { item: '实现登录' } },
      },
    ];
    const input = `${requests.map((request) => JSON.stringify(request)).join('\n')}\n`;
    const { frames, text } = await runChunks(backend, [input]);

    expect(frames).toHaveLength(8);
    expect(text.endsWith('\n')).toBe(true);
    expect(frames[0]).toMatchObject({
      id: 1,
      result: { protocolVersion: MCP_LATEST_PROTOCOL_VERSION, capabilities: { tools: {} } },
    });

    const before = toolPayload(frames[2] as JsonRpcResponse);
    expect(before.isError).toBe(false);
    expect(before.parsed['projectName']).toBe('示例项目');
    expect(before.parsed['revision']).toBe(initialRevision);
    const beforeHandoff = before.parsed['handoff'] as {
      schemaVersion: string;
      revision: number;
      next: { readyItems: Array<{ id: string; progress: number | null }> };
    };
    expect(beforeHandoff.schemaVersion).toBe('handoff/v1');
    expect(beforeHandoff.revision).toBe(initialRevision);
    const beforeItem = beforeHandoff.next.readyItems.find((entry) => entry.id === itemId);
    expect(beforeItem?.progress).toBeNull();

    const work = toolPayload(frames[3] as JsonRpcResponse);
    expect(work.isError).toBe(false);
    expect(work.parsed['revision']).toBe(initialRevision);
    const workItems = work.parsed['items'] as Array<{ id: string }>;
    expect(workItems.map((entry) => entry.id)).toEqual([itemId]);

    const briefBefore = toolPayload(frames[4] as JsonRpcResponse);
    expect(briefBefore.isError).toBe(false);
    const briefBeforeData = briefBefore.parsed['brief'] as {
      target: { id: string };
      evidence: Array<{ uri: string }>;
    };
    expect(briefBeforeData.target.id).toBe(itemId);
    expect(briefBeforeData.evidence).toEqual([]);

    const written = toolPayload(frames[5] as JsonRpcResponse);
    expect(written.isError).toBe(false);
    expect(written.parsed['revision']).toBe(initialRevision + 1);
    expect(written.parsed['itemId']).toBe(itemId);
    expect(Array.isArray(written.parsed['eventIds'])).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'repo://docs/login-report',
      description: '登录测试报告',
    });

    const after = toolPayload(frames[6] as JsonRpcResponse);
    expect(after.isError).toBe(false);
    expect(after.parsed['revision']).toBe(initialRevision + 1);
    const afterHandoff = after.parsed['handoff'] as typeof beforeHandoff;
    expect(afterHandoff.revision).toBe(initialRevision + 1);
    const afterItem = afterHandoff.next.readyItems.find((entry) => entry.id === itemId);
    expect(afterItem?.progress).toBeNull();

    const briefAfter = toolPayload(frames[7] as JsonRpcResponse);
    expect(briefAfter.isError).toBe(false);
    const briefAfterData = briefAfter.parsed['brief'] as {
      evidence: Array<{ uri: string; description: string }>;
    };
    expect(briefAfterData.evidence).toContainEqual(
      expect.objectContaining({ uri: 'repo://docs/login-report', description: '登录测试报告' }),
    );
  });
});

describe('HubClient 到 AgentToolBackend 适配', () => {
  it('getState / dispatch / now 绑定项目 id 并保留 eventId', async () => {
    const state = { project: { id: 'p1' } };
    const getState = vi.fn(async () => state);
    const command = vi.fn(async () => ({
      revision: 7,
      events: [{ eventId: 'event-1' }, { eventId: 'event-2' }],
    }));
    const client = { getState, command } as unknown as HubClient;
    const backend = createHubAgentBackend(client, 'p1', () => FIXED_NOW);

    expect(await backend.getState()).toBe(state);
    expect(getState).toHaveBeenCalledWith('p1');
    const result = await backend.dispatch(
      { type: 'set_progress', nodeId: 'item-1', value: 0.5, reason: '适配测试' },
      6,
    );
    expect(result).toEqual({
      revision: 7,
      events: [{ eventId: 'event-1' }, { eventId: 'event-2' }],
    });
    expect(command).toHaveBeenCalledWith(
      'p1',
      { type: 'set_progress', nodeId: 'item-1', value: 0.5, reason: '适配测试' },
      6,
    );
    expect(backend.now()).toBe(FIXED_NOW);
  });

  it('命令响应缺少 eventId 时 fail fast', async () => {
    const client = {
      getState: vi.fn(),
      command: vi.fn(async () => ({ revision: 2, events: [{}] })),
    } as unknown as HubClient;
    const backend = createHubAgentBackend(client, 'p1');
    await expect(
      backend.dispatch({ type: 'set_progress', nodeId: 'item-1', value: 0.5, reason: '坏响应' }),
    ).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });
});
