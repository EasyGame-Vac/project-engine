import type { Readable, Writable } from 'node:stream';
import {
  DomainError,
  callAgentTool,
  listAgentTools,
  type AgentToolBackend,
  type AgentToolDefinition,
  type AgentToolDispatchResult,
} from '@project-engine/core';
import { HubClient, HubError } from './client.js';

/** 支持的 MCP 协议版本；协商失败时回退到列表中的最新版。 */
export const MCP_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18'] as const;
export type McpProtocolVersion = (typeof MCP_PROTOCOL_VERSIONS)[number];
export const MCP_LATEST_PROTOCOL_VERSION: McpProtocolVersion =
  MCP_PROTOCOL_VERSIONS[MCP_PROTOCOL_VERSIONS.length - 1] as McpProtocolVersion;
export const MCP_SERVER_INFO = { name: 'rdhub', version: '0.1.0' } as const;

export const JSON_RPC_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export type JsonRpcId = string | number | null;

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
  };
}

export interface JsonRpcResultResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}

export type JsonRpcResponse = JsonRpcErrorResponse | JsonRpcResultResponse;

export interface McpSession {
  handleMessage(message: unknown): Promise<JsonRpcResponse | null>;
  handleLine(line: string): Promise<string | null>;
}

export interface RunMcpServerOptions {
  backend: AgentToolBackend;
  input?: Readable;
  output?: Writable;
  diagnostic?: (message: string) => void;
}

interface ToolTextContent {
  type: 'text';
  text: string;
}

interface ToolCallResult {
  content: ToolTextContent[];
  isError?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resultResponse(id: JsonRpcId, result: unknown): JsonRpcResultResponse {
  return { jsonrpc: '2.0', id, result };
}

function errorResponse(id: JsonRpcId, code: number, message: string): JsonRpcErrorResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function matchesType(type: unknown, value: unknown): boolean {
  switch (type) {
    case 'null':
      return value === null;
    case 'object':
      return isPlainObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    default:
      return false;
  }
}

/** 只覆盖本切片工具 schema 用到的 JSON Schema 子集；失败消息直接作为 -32602 文本。 */
function validateAgainstSchema(schema: unknown, value: unknown, path: string): string | null {
  if (!isPlainObject(schema)) return null;

  const type = schema['type'];
  if (type !== undefined) {
    const types = Array.isArray(type) ? type : [type];
    if (!types.some((entry) => matchesType(entry, value))) {
      return `${path} 类型不正确`;
    }
  }

  if (typeof value === 'string') {
    const minLength = schema['minLength'];
    if (typeof minLength === 'number' && value.length < minLength) {
      return `${path} 不能为空`;
    }
  }

  if (typeof value === 'number') {
    const minimum = schema['minimum'];
    if (typeof minimum === 'number' && value < minimum) {
      return `${path} 不能小于 ${minimum}`;
    }
    const maximum = schema['maximum'];
    if (typeof maximum === 'number' && value > maximum) {
      return `${path} 不能大于 ${maximum}`;
    }
  }

  if (isPlainObject(value)) {
    const properties = isPlainObject(schema['properties']) ? schema['properties'] : {};
    const required = Array.isArray(schema['required']) ? schema['required'] : [];
    for (const key of required) {
      if (typeof key !== 'string') continue;
      if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
        return `缺少必填参数：${key}`;
      }
    }
    if (schema['additionalProperties'] === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          return `未知参数：${key}`;
        }
      }
    }
    for (const [key, entry] of Object.entries(value)) {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) continue;
      const error = validateAgainstSchema(properties[key], entry, `${path}.${key}`);
      if (error !== null) return error;
    }
  }

  return null;
}

function toolErrorResult(error: unknown): ToolCallResult {
  const payload =
    error instanceof DomainError
      ? { code: error.code, message: error.message, details: error.details }
      : error instanceof HubError
        ? { code: error.code, message: error.message, details: error.details ?? {} }
        : {
            code: 'INTERNAL',
            message: error instanceof Error ? error.message : String(error),
            details: {},
          };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError: true,
  };
}

function toolSuccessResult(output: unknown): ToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(output) }],
  };
}

async function callTool(
  backend: AgentToolBackend,
  params: Record<string, unknown>,
): Promise<ToolCallResult> {
  const name = params['name'];
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new McpProtocolError(JSON_RPC_ERROR_CODES.invalidParams, 'tools/call 缺少工具名 name');
  }
  const rawArguments = params['arguments'];
  if (rawArguments !== undefined && !isPlainObject(rawArguments)) {
    throw new McpProtocolError(JSON_RPC_ERROR_CODES.invalidParams, 'arguments 必须是对象');
  }
  const args = (rawArguments as Record<string, unknown> | undefined) ?? {};
  const tool = listAgentTools().find((candidate) => candidate.name === name);
  if (tool !== undefined) {
    const validationError = validateAgainstSchema(tool.inputSchema, args, 'arguments');
    if (validationError !== null) {
      throw new McpProtocolError(JSON_RPC_ERROR_CODES.invalidParams, validationError);
    }
  }
  try {
    const output = await callAgentTool(backend, name, args);
    return toolSuccessResult(output);
  } catch (error) {
    return toolErrorResult(error);
  }
}

class McpProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = 'McpProtocolError';
  }
}

async function dispatchMessage(
  backend: AgentToolBackend,
  message: unknown,
): Promise<JsonRpcResponse | null> {
  if (!isPlainObject(message)) {
    return errorResponse(null, JSON_RPC_ERROR_CODES.invalidRequest, 'Invalid Request');
  }
  const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
  const rawId = message['id'];
  const validId =
    typeof rawId === 'string' || typeof rawId === 'number' || rawId === null ? rawId : null;
  const id: JsonRpcId = validId;

  if (message['jsonrpc'] !== '2.0') {
    return errorResponse(hasId ? id : null, JSON_RPC_ERROR_CODES.invalidRequest, 'Invalid Request');
  }
  if (hasId && rawId !== null && typeof rawId !== 'string' && typeof rawId !== 'number') {
    return errorResponse(null, JSON_RPC_ERROR_CODES.invalidRequest, 'Invalid Request');
  }

  const method = message['method'];
  if (typeof method !== 'string' || method.length === 0) {
    return errorResponse(hasId ? id : null, JSON_RPC_ERROR_CODES.invalidRequest, 'Invalid Request');
  }

  // 没有 id 即通知：包括 notifications/initialized 与未知通知，一律不响应。
  if (!hasId) return null;

  try {
    if (method === 'initialize') {
      const params = message['params'];
      if (!isPlainObject(params)) {
        return errorResponse(id, JSON_RPC_ERROR_CODES.invalidParams, 'initialize 缺少 params');
      }
      const requested = params['protocolVersion'];
      if (typeof requested !== 'string' || requested.trim().length === 0) {
        return errorResponse(
          id,
          JSON_RPC_ERROR_CODES.invalidParams,
          'initialize 缺少 protocolVersion',
        );
      }
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : MCP_LATEST_PROTOCOL_VERSION;
      return resultResponse(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: MCP_SERVER_INFO,
      });
    }

    if (method === 'ping') {
      return resultResponse(id, {});
    }

    if (method === 'tools/list') {
      return resultResponse(id, { tools: listAgentTools() });
    }

    if (method === 'tools/call') {
      const params = message['params'];
      if (!isPlainObject(params)) {
        return errorResponse(id, JSON_RPC_ERROR_CODES.invalidParams, 'tools/call 缺少 params');
      }
      try {
        const result = await callTool(backend, params);
        return resultResponse(id, result);
      } catch (error) {
        if (error instanceof McpProtocolError) {
          return errorResponse(id, error.code, error.message);
        }
        throw error;
      }
    }

    return errorResponse(id, JSON_RPC_ERROR_CODES.methodNotFound, `方法不存在：${method}`);
  } catch (error) {
    return errorResponse(
      id,
      JSON_RPC_ERROR_CODES.internalError,
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function createMcpSession(backend: AgentToolBackend): McpSession {
  return {
    async handleMessage(message) {
      return dispatchMessage(backend, message);
    },
    async handleLine(line) {
      const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
      if (trimmed.trim().length === 0) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed) as unknown;
      } catch {
        return JSON.stringify(
          errorResponse(null, JSON_RPC_ERROR_CODES.parseError, 'Parse error'),
        );
      }
      const response = await dispatchMessage(backend, parsed);
      return response === null ? null : JSON.stringify(response);
    },
  };
}

/** 按行分隔的 JSON-RPC stdio 传输；stdout 只写帧，诊断由调用方写 stderr。 */
export async function runMcpServer(options: RunMcpServerOptions): Promise<void> {
  const { backend } = options;
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const session = createMcpSession(backend);
  const diagnostic = options.diagnostic;

  const writeFrame = (frame: string): void => {
    output.write(`${frame}\n`);
  };

  let buffer = '';
  const processLines = async (): Promise<void> => {
    if (buffer.startsWith('\uFEFF')) buffer = buffer.slice(1);
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const frame = await session.handleLine(line);
      if (frame !== null) writeFrame(frame);
      newline = buffer.indexOf('\n');
    }
  };

  for await (const chunk of input) {
    buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    await processLines();
  }
  if (buffer.trim().length > 0) {
    const frame = await session.handleLine(buffer);
    if (frame !== null) writeFrame(frame);
  }

  if (diagnostic !== undefined) diagnostic('rdhub mcp 会话结束');
}

/** 把 HubClient 适配成 AgentToolBackend；项目 id 在启动时解析一次并绑定。 */
export function createHubAgentBackend(
  client: HubClient,
  projectId: string,
  now: () => string = () => new Date().toISOString(),
): AgentToolBackend {
  return {
    getState: () => client.getState(projectId),
    async dispatch(command, expectedRevision): Promise<AgentToolDispatchResult> {
      const result = await client.command(projectId, command, expectedRevision);
      const events = Array.isArray(result.events) ? result.events : [];
      return {
        revision: result.revision,
        events: events.map((event) => {
          const eventId =
            event !== null && typeof event === 'object'
              ? (event as { eventId?: unknown }).eventId
              : undefined;
          if (typeof eventId !== 'string' || eventId.length === 0) {
            throw new HubError('BAD_RESPONSE', '命令响应缺少 eventId');
          }
          return { eventId };
        }),
      };
    },
    now,
  };
}

/** 供测试与后续协议扩展复用：按 schema 校验参数对象。 */
export function validateAgentToolArguments(
  tool: AgentToolDefinition,
  args: unknown,
): string | null {
  return validateAgainstSchema(tool.inputSchema, args, 'arguments');
}
