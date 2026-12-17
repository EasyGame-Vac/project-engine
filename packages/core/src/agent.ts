import { buildWorkBrief, containingVersionId, type WorkBrief } from './brief.js';
import type { Command } from './commands.js';
import { latestWorkContract, type WorkContractStatus } from './contract.js';
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import { childItemIds, descendantItemIds, itemParentId } from './graph.js';
import { buildHandoff, defaultFocusVersionId, type Handoff } from './handoff.js';
import { buildInquiries } from './inquiry.js';
import type { ItemRecord, LifecycleStatus, ProjectState, VersionRecord } from './types.js';
import { RISK_ITEM_TYPE } from './types.js';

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

export interface NextWorkItem {
  id: string;
  name: string;
  path: string;
  status: LifecycleStatus;
  progress: number | null;
  priority: string | null;
  openInquiries: number;
  contractStatus: WorkContractStatus;
}

export interface NextWorkOutput {
  schemaVersion: typeof AGENT_TOOL_SCHEMA_VERSION;
  revision: number;
  versionId: string;
  items: NextWorkItem[];
  total: number;
  truncated: boolean;
}

export interface ItemBriefOutput {
  schemaVersion: typeof AGENT_TOOL_SCHEMA_VERSION;
  revision: number;
  brief: WorkBrief;
}

export interface RecordEvidenceOutput {
  revision: number;
  itemId: string;
  eventIds: string[];
}

const GET_PROJECT_CONTEXT_NAME = 'get_project_context';
const NEXT_WORK_NAME = 'next_work';
const ITEM_BRIEF_NAME = 'item_brief';
const RECORD_PROGRESS_NAME = 'record_progress';
const RECORD_EVIDENCE_NAME = 'record_evidence';

const NEXT_WORK_DEFAULT_LIMIT = 10;
const NEXT_WORK_MAX_LIMIT = 50;
const EVIDENCE_URI_MAX_LENGTH = 1000;
const EVIDENCE_DESCRIPTION_MAX_LENGTH = 2000;
const EVIDENCE_CRITERIA_MAX = 20;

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
      name: NEXT_WORK_NAME,
      description:
        '读取下一步可开工事项：版本按 id 或唯一名称解析，省略时使用 handoff/v1 的默认焦点版本；只列未删除、未取消、未完成、非风险、叶子且 ready 的事项。只读，limit 默认 10（1~50）。',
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
            maximum: NEXT_WORK_MAX_LIMIT,
            description: '返回事项上限（1~50 的整数）；默认 10。',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: ITEM_BRIEF_NAME,
      description:
        '读取事项开工包 brief/v1：按事项 id 或唯一名称解析，返回事实、验收、依赖、缺口与上下文；只读。',
      inputSchema: {
        type: 'object',
        properties: {
          item: {
            type: 'string',
            minLength: 1,
            description: '事项 id 或唯一名称。',
          },
          memoryLimit: {
            type: 'integer',
            minimum: 1,
            description: '有效记忆条数上限（正整数）；省略时使用 brief/v1 默认值。',
          },
        },
        required: ['item'],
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
    {
      name: RECORD_EVIDENCE_NAME,
      description:
        '提交事项证据声明：按事项 id 或唯一名称解析，只构造 submit_evidence 命令并经由命令层写入。证据不等于验收通过，只是待审查的声明。',
      inputSchema: {
        type: 'object',
        properties: {
          item: {
            type: 'string',
            minLength: 1,
            description: '事项 id 或唯一名称。',
          },
          uri: {
            type: 'string',
            minLength: 1,
            maxLength: EVIDENCE_URI_MAX_LENGTH,
            description: '证据链接或路径（去空白后 1~1000 字符）。',
          },
          description: {
            type: 'string',
            maxLength: EVIDENCE_DESCRIPTION_MAX_LENGTH,
            description: '证据说明（去空白后最多 2000 字符）。',
          },
          criterionIds: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            maxItems: EVIDENCE_CRITERIA_MAX,
            uniqueItems: true,
            description: '关联验收条件 id（去重后最多 20 条）。',
          },
        },
        required: ['item', 'uri'],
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

function optionalPositiveInteger(
  value: unknown,
  field: string,
  tool: string,
  maximum?: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    (maximum !== undefined && value > maximum)
  ) {
    const range = maximum === undefined ? '正整数' : `1~${maximum} 的整数`;
    throw new DomainError('INVALID_ARGUMENT', `${field} 必须是${range}`, { tool, field });
  }
  return value;
}

function resolveAgentItem(state: ProjectState, ref: string): ItemRecord {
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

function resolveAgentVersion(state: ProjectState, ref: string): VersionRecord {
  const byId = state.versions[ref];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${ref}`, {
      target: ref,
      deleted: true,
    });
  }

  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === ref)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matches.length === 1) return matches[0] as VersionRecord;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${ref}」，请用 id 指定`, {
      target: ref,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `版本不存在：${ref}`, { target: ref });
}

function itemPath(state: ProjectState, itemId: string): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = itemId;
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const item = state.items[cursor];
    if (item !== undefined) {
      names.unshift(item.name);
      cursor = itemParentId(state, cursor);
      continue;
    }
    const version = state.versions[cursor];
    if (version !== undefined) {
      names.unshift(version.name);
      break;
    }
    break;
  }
  return names.join('/');
}

function priorityOf(item: ItemRecord): string | null {
  const raw = item.metadata['priority'];
  return typeof raw === 'string' ? raw : null;
}

async function nextWork(backend: AgentToolBackend, input: unknown): Promise<NextWorkOutput> {
  const tool = NEXT_WORK_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'limit'], tool);

  const version = args['version'];
  if (version !== undefined) requireNonEmptyString(version, 'version', tool);
  const limit =
    optionalPositiveInteger(args['limit'], 'limit', tool, NEXT_WORK_MAX_LIMIT) ??
    NEXT_WORK_DEFAULT_LIMIT;

  const state = await backend.getState();
  const versionId =
    version === undefined
      ? defaultFocusVersionId(state)
      : resolveAgentVersion(state, version as string).id;

  const calculator = new ProjectCalculator(state);
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const openInquiries = buildInquiries(state, {
    status: 'open',
    limit: eventCount + 1,
  }).entries;

  const ready: Array<{ versionId: string; item: ItemRecord }> = [];
  for (const id of descendantItemIds(state, versionId)) {
    const item = state.items[id];
    if (item === undefined || item.deletedAt !== null) continue;
    if (item.type === RISK_ITEM_TYPE) continue;
    if (item.status === 'cancelled' || item.status === 'completed') continue;
    if (childItemIds(state, id).length > 0) continue;
    if (!calculator.isReady(id)) continue;
    ready.push({ versionId: containingVersionId(state, id) ?? versionId, item });
  }
  ready.sort(
    (left, right) =>
      left.versionId.localeCompare(right.versionId) || left.item.id.localeCompare(right.item.id),
  );

  const total = ready.length;
  const items: NextWorkItem[] = ready.slice(0, limit).map(({ item }) => {
    const itemVersionId = containingVersionId(state, item.id);
    const openForItem = openInquiries.filter(
      (entry) =>
        entry.scope === 'project' ||
        (entry.scope === 'item' && entry.scopeId === item.id) ||
        (entry.scope === 'version' &&
          itemVersionId !== null &&
          entry.scopeId === itemVersionId),
    ).length;
    return {
      id: item.id,
      name: item.name,
      path: itemPath(state, item.id),
      status: item.status,
      progress: calculator.progress(item.id).value,
      priority: priorityOf(item),
      openInquiries: openForItem,
      contractStatus: latestWorkContract(state, item.id) === null ? 'none' : 'open',
    };
  });

  return {
    schemaVersion: AGENT_TOOL_SCHEMA_VERSION,
    revision: state.project.revision,
    versionId,
    items,
    total,
    truncated: total > items.length,
  };
}

async function itemBrief(backend: AgentToolBackend, input: unknown): Promise<ItemBriefOutput> {
  const tool = ITEM_BRIEF_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['item', 'memoryLimit'], tool);

  const itemRef = requireNonEmptyString(args['item'], 'item', tool);
  const memoryLimit = optionalPositiveInteger(args['memoryLimit'], 'memoryLimit', tool);

  const state = await backend.getState();
  const item = resolveAgentItem(state, itemRef);
  const brief = buildWorkBrief(state, item.id, {
    generatedAt: backend.now(),
    ...(memoryLimit === undefined ? {} : { memoryLimit }),
  });
  return {
    schemaVersion: AGENT_TOOL_SCHEMA_VERSION,
    revision: state.project.revision,
    brief,
  };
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

  const item = resolveAgentItem(state, itemRef);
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

async function recordEvidence(
  backend: AgentToolBackend,
  input: unknown,
): Promise<RecordEvidenceOutput> {
  const tool = RECORD_EVIDENCE_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['item', 'uri', 'description', 'criterionIds'], tool);

  const itemRef = requireNonEmptyString(args['item'], 'item', tool);

  const rawUri = args['uri'];
  if (typeof rawUri !== 'string') {
    throw new DomainError('INVALID_ARGUMENT', 'uri 必须是非空字符串', { tool, field: 'uri' });
  }
  const uri = rawUri.trim();
  if (uri.length === 0 || uri.length > EVIDENCE_URI_MAX_LENGTH) {
    throw new DomainError('INVALID_ARGUMENT', `uri 去空白后长度必须在 1~${EVIDENCE_URI_MAX_LENGTH}`, {
      tool,
      field: 'uri',
    });
  }

  let description: string | undefined;
  if (args['description'] !== undefined) {
    const rawDescription = args['description'];
    if (typeof rawDescription !== 'string') {
      throw new DomainError('INVALID_ARGUMENT', 'description 必须是字符串', {
        tool,
        field: 'description',
      });
    }
    description = rawDescription.trim();
    if (description.length > EVIDENCE_DESCRIPTION_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `description 去空白后不能超过 ${EVIDENCE_DESCRIPTION_MAX_LENGTH} 字符`,
        { tool, field: 'description' },
      );
    }
  }

  let criterionIds: string[] | undefined;
  if (args['criterionIds'] !== undefined) {
    const rawCriterionIds = args['criterionIds'];
    if (!Array.isArray(rawCriterionIds)) {
      throw new DomainError('INVALID_ARGUMENT', 'criterionIds 必须是字符串数组', {
        tool,
        field: 'criterionIds',
      });
    }
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const entry of rawCriterionIds) {
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        throw new DomainError('INVALID_ARGUMENT', 'criterionIds 每项必须是非空字符串', {
          tool,
          field: 'criterionIds',
        });
      }
      const id = entry.trim();
      if (seen.has(id)) continue;
      seen.add(id);
      unique.push(id);
    }
    if (unique.length > EVIDENCE_CRITERIA_MAX) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `criterionIds 去重后不能超过 ${EVIDENCE_CRITERIA_MAX} 条`,
        { tool, field: 'criterionIds' },
      );
    }
    criterionIds = unique;
  }

  const state = await backend.getState();
  const item = resolveAgentItem(state, itemRef);
  const command: Command = {
    type: 'submit_evidence',
    nodeId: item.id,
    uri,
    ...(description === undefined ? {} : { description }),
    ...(criterionIds === undefined ? {} : { criterionIds }),
  };
  const result = await backend.dispatch(command);
  return {
    revision: result.revision,
    itemId: item.id,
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
    case NEXT_WORK_NAME:
      return nextWork(backend, input);
    case ITEM_BRIEF_NAME:
      return itemBrief(backend, input);
    case RECORD_PROGRESS_NAME:
      return recordProgress(backend, input);
    case RECORD_EVIDENCE_NAME:
      return recordEvidence(backend, input);
    default:
      throw new DomainError('INVALID_ARGUMENT', `未知工具：${name}`, { tool: name });
  }
}
