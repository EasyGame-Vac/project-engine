import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { buildHandoff, type Handoff } from './handoff.js';
import type { ItemRecord, ProjectState } from './types.js';

/**
 * Agent 工具协议版本。
 *
 * 工具定义、输入校验与结果形状共享同一注册表；后续工具复用这里的后端接口与错误口径。
 */
export const AGENT_TOOL_SCHEMA_VERSION = 'agent-tools/v1' as const;

export interface AgentToolDispatchResult {
  revision: number;
  events: ReadonlyArray<{ eventId: string }>;
}

/** Agent 工具后端：只负责读取状态、经由命令层写入与提供稳定时间源。 */
export interface AgentToolBackend {
  getState(): Promise<ProjectState>;
  dispatch(command: Command, expectedRevision?: number): Promise<AgentToolDispatchResult>;
  now(): string;
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ProjectContextOutput {
  projectId: string;
  projectName: string;
  revision: number;
  handoff: Handoff;
}

export interface RecordProgressOutput {
  revision: number;
  itemId: string;
  value: number | null;
  eventIds: string[];
}

const GET_PROJECT_CONTEXT_NAME = 'get_project_context';
const RECORD_PROGRESS_NAME = 'record_progress';

/** 工具注册表：顺序与输出稳定，不依赖调用时刻。 */
export function listAgentTools(): AgentToolDefinition[] {
  return [
    {
      name: GET_PROJECT_CONTEXT_NAME,
      description:
        '读取当前项目上下文：项目名、revision 与既有 handoff/v1 投影（焦点、有效记忆、待判断、下一步、变更摘要）。只读。',
      inputSchema: {
        type: 'object',
        properties: {
          version: {
            type: 'string',
            minLength: 1,
            description: '聚焦版本（id 或唯一名称）；省略时取默认活跃版本。',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            description: '每节条数上限（正整数）；省略时使用 handoff/v1 默认值。',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: RECORD_PROGRESS_NAME,
      description:
        '记录事项人工进度：按事项 id 或唯一名称解析，只构造 set_progress 命令并经由命令层写入。',
      inputSchema: {
        type: 'object',
        properties: {
          item: {
            type: 'string',
            minLength: 1,
            description: '事项 id 或唯一名称。',
          },
          value: {
            type: ['number', 'null'],
            description: '进度值（0~1 的数字）或 null 表示未知。',
          },
          reason: {
            type: 'string',
            minLength: 1,
            description: '记录进度的原因。',
          },
          expectedRevision: {
            type: 'integer',
            minimum: 0,
            description: '可选乐观并发基线；与当前 revision 不一致时拒绝。',
          },
        },
        required: ['item', 'value', 'reason'],
        additionalProperties: false,
      },
    },
  ];
}

function asArgumentsObject(input: unknown, tool: string): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new DomainError('INVALID_ARGUMENT', `工具参数必须是对象：${tool}`, { tool });
  }
  return input as Record<string, unknown>;
}

function assertKnownKeys(
  args: Record<string, unknown>,
  allowed: readonly string[],
  tool: string,
): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw new DomainError('INVALID_ARGUMENT', `未知参数：${key}`, { tool, key });
    }
  }
}

function requireNonEmptyString(
  value: unknown,
  field: string,
  tool: string,
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 必须是非空字符串`, { tool, field });
  }
  return value;
}

function optionalNonNegativeInteger(
  value: unknown,
  field: string,
  tool: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 必须是非负整数`, { tool, field });
  }
  return value;
}

function resolveProgressItem(state: ProjectState, ref: string): ItemRecord {
  const byId = state.items[ref];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${ref}`, { target: ref, deleted: true });
  }

  const matches = Object.values(state.items)
    .filter((item) => item.deletedAt === null && item.name === ref)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matches.length === 1) return matches[0] as ItemRecord;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个事项叫「${ref}」，请用 id 指定`, {
      target: ref,
      candidates: matches.map((item) => ({ id: item.id, name: item.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `事项不存在：${ref}`, { target: ref });
}

async function getProjectContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProjectContextOutput> {
  const tool = GET_PROJECT_CONTEXT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'limit'], tool);

  const version = args['version'];
  if (version !== undefined) requireNonEmptyString(version, 'version', tool);

  const limit = args['limit'];
  if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1)) {
    throw new DomainError('INVALID_ARGUMENT', 'limit 必须是正整数', { tool, limit });
  }

  const state = await backend.getState();
  const handoff = buildHandoff(state, {
    generatedAt: backend.now(),
    ...(version === undefined ? {} : { version: version as string }),
    ...(limit === undefined ? {} : { limit: limit as number }),
  });
  return {
    projectId: state.project.id,
    projectName: state.project.name,
    revision: state.project.revision,
    handoff,
  };
}

async function recordProgress(
  backend: AgentToolBackend,
  input: unknown,
): Promise<RecordProgressOutput> {
  const tool = RECORD_PROGRESS_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['item', 'value', 'reason', 'expectedRevision'], tool);

  const itemRef = requireNonEmptyString(args['item'], 'item', tool);
  const value = args['value'];
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new DomainError('INVALID_ARGUMENT', 'value 必须是数字或 null', { tool });
  }
  const reason = requireNonEmptyString(args['reason'], 'reason', tool);
  const expectedRevision = optionalNonNegativeInteger(
    args['expectedRevision'],
    'expectedRevision',
    tool,
  );

  const state = await backend.getState();
  if (expectedRevision !== undefined && expectedRevision !== state.project.revision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `修订号冲突：期望 ${expectedRevision}，实际 ${state.project.revision}`,
      { expected: expectedRevision, actual: state.project.revision },
    );
  }

  const item = resolveProgressItem(state, itemRef);
  const command: Command = {
    type: 'set_progress',
    nodeId: item.id,
    value: value as number | null,
    reason,
  };
  const result = await backend.dispatch(command, expectedRevision);
  return {
    revision: result.revision,
    itemId: item.id,
    value: value as number | null,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 调用 Agent 工具：领域拒绝以 DomainError 抛出，由协议层转成工具错误内容。
 */
export async function callAgentTool(
  backend: AgentToolBackend,
  name: string,
  input: unknown = {},
): Promise<unknown> {
  switch (name) {
    case GET_PROJECT_CONTEXT_NAME:
      return getProjectContext(backend, input);
    case RECORD_PROGRESS_NAME:
      return recordProgress(backend, input);
    default:
      throw new DomainError('INVALID_ARGUMENT', `未知工具：${name}`, { tool: name });
  }
}
