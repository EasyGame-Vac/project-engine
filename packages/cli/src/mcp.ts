import type { Readable, Writable } from 'node:stream';
import {
  ASK_FACT_SECTION_IDS,
  CONVERGE_DRAFT_COMMAND_TYPES,
  CONVERGE_DRAFT_FORBIDDEN_COMMAND_TYPES,
  CONVERGE_DRAFT_SCHEMA_VERSION,
  CONVERGE_STAGES,
  CONVERGE_STAGE_LIMIT,
  CONVERGE_STAGE_LIMIT_MAX,
  DomainError,
  PROPOSAL_COMMAND_LIMIT,
  PROMISE_PROOF_LIMIT_MAX,
  REALITY_DRAFT_OPERATION_LIMIT,
  REALITY_DRAFT_SCHEMA_VERSION,
  SCOPE_REASON_MAX_LENGTH,
  SCOPE_RESOLUTIONS,
  SCOPE_TARGET_KINDS,
  SUBMISSION_OPERATION_LIMIT,
  SUBMISSION_OPERATION_TYPES,
  SUBMISSION_SCHEMA_VERSION,
  buildAskContext,
  buildAskProposalCommand,
  buildAuditContext,
  buildAuditProposalCommand,
  buildCaptureContext,
  buildCaptureProposalCommand,
  buildCase,
  buildConverge,
  buildDelegationContext,
  buildScope,
  buildRound,
  buildWorkAssignment,
  decisionProposalCommand,
  buildJudgment,
  buildDecisionContext,
  buildDeliveryJudgment,
  buildExperienceContext,
  buildExperienceProposalCommand,
  buildPromiseProof,
  buildPromiseProposalCommand,
  buildPromiseReview,
  buildRealityContext,
  buildRealityProposalCommand,
  buildRequirementContext,
  buildRequirementProposalCommand,
  buildReviewProposalCommand,
  resolveRoundItem,
  roundCloseProposalCommand,
  roundFinishProposalCommand,
  roundStart,
  callAgentTool,
  checkVersionDraft,
  compileConvergeDraft,
  compileVersionDraftStructure,
  compileVersionDraftWiring,
  compileWorkSubmission,
  createSystemContext,
  diffVersionDraft,
  isBlockingDraftGap,
  listAgentTools,
  nextCase,
  parseVersionDraft,
  type AgentToolBackend,
  type AgentToolDefinition,
  type AgentToolDispatchResult,
  type AskContext,
  type AskSection,
  type AuditContext,
  type CaptureContext,
  type Case,
  type Command,
  type CompileConvergeDraftFailure,
  type ConvergeDraftCommandType,
  type ConvergeDraftStageCount,
  type ConvergePlan,
  type ConvergeSkippedEntry,
  type ConvergeStage,
  type DecisionContext,
  type DelegationContextOutput,
  type DeliveryJudgment,
  type ErrorCode,
  type Judgment,
  type ProjectState,
  type PromiseProof,
  type PromiseReview,
  type ProposalDiffSummary,
  type RealityContext,
  type RequirementContext,
  type RoundProjection,
  type RoundStart,
  type Scope,
  type ScopeResolution,
  type ScopeTargetKind,
  type VersionDraft,
  type VersionDraftDiffEntry,
  type VersionDraftGap,
  type VersionRecord,
  type WorkAssignment,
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

const GET_SCOPE_CONTEXT_NAME = 'get_scope_context';
const RECORD_SCOPE_DECISION_NAME = 'record_scope_decision';

/**
 * 范围工具是本 MCP 入口的薄扩展：读只调用 core 的 buildScope（scope/v1），
 * 写只构造 record_scope_change 并交给命令层；MCP 不新增权限、门禁或第二套规则。
 */
const SCOPE_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: GET_SCOPE_CONTEXT_NAME,
    description:
      '读取版本范围上下文 scope/v1：交付与预期、对账摘要、子句 / 目标现状、未解释漂移、有效与失效决定、影响计数。只读；与 CLI `rdhub scope` 同源，不额外计算严重度或门禁。limit 只截断决定历史（decisions / invalidDecisions），不改变事实与计数。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description:
            '决定历史条数上限（正整数，decisions / invalidDecisions 各自截断）；省略时不截断。',
        },
      },
      required: ['version'],
      additionalProperties: false,
    },
  },
  {
    name: RECORD_SCOPE_DECISION_NAME,
    description:
      '记录一条范围决定：只构造 record_scope_change 并交给命令层，只追加 scope.changed。不批准、不应用提案，不改树、版本预期或门禁；目标存在性、跨版本归属、快照是否失效等全部由命令层校验。targetSnapshot 省略时取当前 scope/v1 投影快照，提供时原样交给命令层。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
        targetKind: {
          type: 'string',
          enum: [...SCOPE_TARGET_KINDS],
          description: '目标类型：clause（对账子句）或 goal（版本目标）。',
        },
        target: {
          type: 'string',
          minLength: 1,
          description: '目标 id：子句 key 或版本目标 id。',
        },
        targetSnapshot: {
          type: 'string',
          minLength: 1,
          description: '可选目标快照（子句文本 / 目标名称）；省略时取当前投影。',
        },
        resolution: {
          type: 'string',
          enum: [...SCOPE_RESOLUTIONS],
          description: '决定结论：keep / drop / add / defer / replan。',
        },
        reason: {
          type: 'string',
          minLength: 1,
          maxLength: SCOPE_REASON_MAX_LENGTH,
          description: `决定理由（去空白后 1~${SCOPE_REASON_MAX_LENGTH} 字）。`,
        },
        expectedRevision: {
          type: 'integer',
          minimum: 0,
          description: '可选乐观并发基线；与当前 revision 不一致时由命令层拒绝。',
        },
      },
      required: ['version', 'targetKind', 'target', 'resolution', 'reason'],
      additionalProperties: false,
    },
  },
];

const REVIEW_DRAFT_NAME = 'review_draft';

/**
 * 草案审查工具：只读投影。结构校验与规则全部来自 core
 * （parseVersionDraft → checkVersionDraft → diffVersionDraft），
 * MCP 不复制规则、不写提案、不应用、不发命令。
 */
const DRAFT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: REVIEW_DRAFT_NAME,
    description:
      '只读审查版本草案：先做结构校验，再调用 core 的 checkVersionDraft / diffVersionDraft，与 CLI `draft check` / `draft diff` 同源，并尝试统计结构 / 接线两阶段的命令数。不记录提案、不应用、不改变项目：不写库、不产生事件。gaps 全量返回；diff 只给计数与 key；阶段只给命令数统计，结构未落地时接线阶段返回 deferred。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '版本草案对象（version-draft/v1，字段与 CLI draft check 读取的草案文件一致）。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const JUDGE_ITEM_NAME = 'judge_item';

/**
 * 判断请求工具：只读信封。字段全部来自 core 的 buildJudgment
 * （内部组合 brief/v1、review/v1 与 finding/v1）；MCP 不复制规则、不记录结论。
 */
const JUDGMENT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: JUDGE_ITEM_NAME,
    description:
      '读取事项判断请求 judgment/v1：组合开工包 brief/v1、审查包 review/v1 与 finding/v1，只读。review 事项逐条必要条件给出证据 / 最新检查（含 fail / stale）/ 最近改动 / 历史发现 / 可证伪提示；非 review 事项返回 decision:null 与原因，不伪造请求。不记录结论、不产生事件、不改 revision。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称。',
        },
      },
      required: ['item'],
      additionalProperties: false,
    },
  },
];

const JUDGE_DELIVERY_NAME = 'judge_delivery';

/**
 * 版本交付判断工具：只读判断包。字段全部来自 core 的 buildDeliveryJudgment
 * （内部组合 delivery/v1、brief/v1 与 scope/v1）；MCP 不复制规则、不记录裁决。
 */
const DELIVERY_JUDGMENT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: JUDGE_DELIVERY_NAME,
    description:
      '读取版本交付判断包 judgment/v1（targetKind=version）：组合 delivery/v1、版本对账摘要、scope/v1、版本记忆与未答问询，只读。给出 blocking / warning 条目与关闭提示、当前 revision 的 ship 裁决状态，以及是否允许记录 ship / hold；hold 不会自动解除，裁决仍由人独立做出。不记录裁决、不产生事件、不改 revision。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
      },
      required: ['version'],
      additionalProperties: false,
    },
  },
];

const PROPOSE_REVIEW_NAME = 'propose_review';

/**
 * 预审提案工具：写工具，但只写一条 record_proposal（内含一条 record_review）。
 * 草案校验、命令构造与 plan 检查全部来自 core 的 buildReviewProposalCommand；
 * MCP 不复制规则，也不执行内嵌的审查命令。
 */
const REVIEW_PROPOSAL_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: PROPOSE_REVIEW_NAME,
    description:
      '把结构化预审草案落成提案：构造一条 record_proposal（内含一条 record_review），复用既有 checkPlan 预演与事实 diff，再由命令层写入。草案引用（条件 / 证据 / 改动）与状态全部由命令层校验；基线过期返回 VERSION_CONFLICT，重复 proposalId 由命令层拒绝。只记录提案，不执行审查命令；批准与应用仍由人完成。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称。',
        },
        draft: {
          type: 'object',
          description:
            '结构化预审草案：{ verdict: approve|reject, reason, findings?: [{ criterionId, status, kind?, evidenceId?, changeId?, note? }], proposalId?, planId?, baselineRevision?, intent? }。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['item', 'draft'],
      additionalProperties: false,
    },
  },
];

const AUDIT_CONTEXT_NAME = 'audit_context';
const PROPOSE_AUDIT_NAME = 'propose_audit';

/**
 * 核对工具：读只调用 core 的 buildAuditContext，写只把 audit-draft/v1
 * 构造成一条 record_proposal（内含唯一一条 record_review）并交给命令层；
 * MCP 不复制规则，也不提供批准 / 应用 / 完成入口。
 */
const AUDIT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: AUDIT_CONTEXT_NAME,
    description:
      '读取核对上下文 audit-context/v1：事项事实与验收、版本承诺与对账、逐条件的证据 / 检查 / 发现 / 可证伪提示、事项改动与 diff 工件摘要。只读；与 CLI `rdhub audit context` 同源。MCP 不运行 git，diff 工件未注入时显式标记 unavailable。不写库、不产生事件、不改 revision。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称。',
        },
      },
      required: ['item'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_AUDIT_NAME,
    description:
      '把核对草案落成提案：audit-draft/v1 编译成一条 record_review，再包成一条 record_proposal，复用既有 checkPlan 预演与事实 diff，最后由命令层写入。草案结构与引用由 core 校验；只记录提案，不执行内嵌的 record_review，不批准、不应用。dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '核对草案对象（audit-draft/v1：{ item, reason, verdict, assessments, intent?, baselineRevision?, proposalId?, planId? }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const PROMISE_REVIEW_NAME = 'promise_review';
const PROMISE_PROOF_NAME = 'promise_proof';
const PROPOSE_PROMISE_NAME = 'propose_promise';

/** MCP 承诺证明默认子句上限：取较小值，避免事实包撑爆上下文；可用 limit 覆盖。 */
export const PROMISE_PROOF_DEFAULT_LIMIT = 5;

/**
 * 承诺答辩工具：读只调用 core 的 buildPromiseReview，写只把 promise-draft/v1
 * 编译成 N 条 record_inquiry 再包成一条 record_proposal 并交给命令层；
 * MCP 不复制规则，也不提供批准 / 应用 / 完成入口。
 */
const PROMISE_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: PROMISE_REVIEW_NAME,
    description:
      '读取版本承诺答辩上下文 promise-review/v1：版本承诺与预期、目标与事项、对账子句与范围决定、Q&A、记忆、未答问询、当前发现与启发式提示。只读；与 CLI `rdhub promise review` 同源。不写库、不产生事件、不改 revision；提示固定标注 heuristic: true，不是结论。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
      },
      required: ['version'],
      additionalProperties: false,
    },
  },
  {
    name: PROMISE_PROOF_NAME,
    description:
      '读取承诺证明投影 promise-proof/v1：子句 → 目标 → 事项 → 条件 / 检查 / 审查的只读链条，与 CLI `rdhub proof` 同源。只返回事实与投影，不是审查结论或验收通过；supported 只表示链条没有 gap。limit 只截断子句列表（默认较小值；counts / hints / unknowns 仍按全量），不改 revision。不写库、不产生事件。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: PROMISE_PROOF_LIMIT_MAX,
          description: `可选：子句条数上限（1..${PROMISE_PROOF_LIMIT_MAX}）；省略时用 ${PROMISE_PROOF_DEFAULT_LIMIT}。`,
        },
      },
      required: ['version'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_PROMISE_NAME,
    description:
      '把承诺草案落成提案：promise-draft/v1 的每条 issue 编译成一条 record_inquiry，再包成一条 record_proposal，复用既有 checkPlan 预演与事实 diff，最后由命令层写入。草案结构与引用由 core 校验；只记录提案，不执行内嵌的 record_inquiry，不批准、不应用。dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '承诺草案对象（promise-draft/v1：{ schemaVersion, versionId, reason, issues, intent?, baselineRevision?, proposalId?, planId? }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const CAPTURE_CONTEXT_NAME = 'capture_context';
const PROPOSE_CAPTURE_NAME = 'propose_capture';

/**
 * 收工工具：读只调用 core 的 buildCaptureContext，写只把 capture-draft/v1
 * 构造成一条 record_proposal 并交给命令层；MCP 不复制规则，
 * 也不提供批准 / 应用 / 完成入口。
 */
const CAPTURE_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: CAPTURE_CONTEXT_NAME,
    description:
      '读取收工上下文 capture-context/v1：事项事实与进度、验收、所属版本、窗口内的改动与回合、推进记录、有效记忆与未答问询。只读；与 CLI `rdhub capture` 同源。不写库、不产生事件、不改 revision。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称。',
        },
        since: {
          type: 'integer',
          minimum: 0,
          description: '窗口起点 revision（不含）；必须是 0..当前 revision。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: 'changes / turns 每节条数上限（正整数）；省略时使用默认值。',
        },
      },
      required: ['item'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_CAPTURE_NAME,
    description:
      '把收工草案落成提案：capture-draft/v1 的五节编译成白名单命令，再包成一条 record_proposal，复用既有 checkPlan 预演与事实 diff，最后由命令层写入。草案结构与引用由 core 校验；只记录提案，不执行内嵌命令，不批准、不应用。dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '收工草案对象（capture-draft/v1：{ schemaVersion, item, reason, intent?, proposalId?, planId?, baselineRevision?, progress?, record?, changes?, conclusions?, inquiries? }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const EXPERIENCE_CONTEXT_NAME = 'experience_context';
const PROPOSE_EXPERIENCE_NAME = 'propose_experience';

/**
 * 体验工具：读只调用 core 的 buildExperienceContext，写只把 experience-draft/v1
 * 构造成一条 record_proposal 并交给命令层；MCP 不复制规则，
 * 也不提供批准 / 应用 / 完成入口。
 */
const EXPERIENCE_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: EXPERIENCE_CONTEXT_NAME,
    description:
      '读取体验上下文 experience-context/v1：版本交付 / 预期、每个场景的最新观察与计数、未答问询、固定启发式提示与草案合同。只读；与 CLI `rdhub experience` 同源。不写库、不产生事件、不改 revision。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
      },
      required: ['version'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_EXPERIENCE_NAME,
    description:
      '把体验草案落成提案：experience-draft/v1 的每条观察编译成一条 record_experience，再包成一条 record_proposal，复用既有 checkPlan 预演与事实 diff，最后由命令层写入。草案结构与引用由 core 校验；只记录提案，不执行内嵌命令，不批准、不应用。dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '体验草案对象（experience-draft/v1：{ schemaVersion, version, reason, intent?, baselineRevision?, proposalId?, planId?, observations }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const ASK_CONTEXT_NAME = 'ask_context';
const PROPOSE_ANSWER_NAME = 'propose_answer';

/** MCP 问答上下文的默认分节预算：比 core 的固定上限更小，避免事实包撑爆上下文。 */
export const ASK_CONTEXT_DEFAULT_LIMIT = 5;

/**
 * 问答工具：读只调用 core 的 buildAskContext，写只把 answer-draft/v1
 * 构造成一条 record_proposal 并交给命令层；MCP 不复制规则，
 * 也不提供批准 / 应用 / 完成入口。
 */
const ASK_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: ASK_CONTEXT_NAME,
    description:
      '读取问答上下文 ask-context/v1：问题 → 固定分节事实包 + 回答合同 + 路由。只读；与 CLI `rdhub ask` 同源。limit 只截断事实分节（默认较小值，total / kept / limit / truncated 显式标注），不改变事实与 revision。不写库、不产生事件。',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          minLength: 1,
          description: '问题文本；只做空白规范化与固定关键词分类，不推断语义。',
        },
        version: {
          type: 'string',
          minLength: 1,
          description: '可选：版本 id 或唯一名称，限定回答范围。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: `可选：每个事实分节的条数上限（正整数）；省略时用 ${ASK_CONTEXT_DEFAULT_LIMIT}。`,
        },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_ANSWER_NAME,
    description:
      '把回答草案落成提案：answer-draft/v1 校验结构、上限与事实引用后，只构造一条 record_proposal 并交给命令层，返回提案 id。引用必须在同一 revision 重算的 ask 事实包里；草案命令由既有 checkPlan 预演。只记录提案，不执行内嵌命令，不批准、不应用，也没有其它写入路径。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '回答草案对象（answer-draft/v1：{ schemaVersion, question, claims, action? }）。',
        },
        version: {
          type: 'string',
          minLength: 1,
          description: '可选：与 ask 相同口径的版本范围。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const CONVERGE_CONTEXT_NAME = 'converge_context';
const PROPOSE_CONVERGENCE_NAME = 'propose_convergence';

/**
 * 收敛工具：读只调用 core 的 buildConverge，写只把 converge-draft/v1
 * 交给 core 的 compileConvergeDraft 并落成一条 record_proposal；
 * MCP 不复制规则，也不提供批准 / 应用 / 完成 / 删除 / 状态流转入口。
 */
const CONVERGE_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: CONVERGE_CONTEXT_NAME,
    description:
      '读取收敛上下文：与 CLI `rdhub converge` 同源的只读计划 converge/v1（固定阶段 delivery → promise → finding → inquiry，含动作、未知与截断标记）与草案合同 converge-draft/v1（条目字段、允许 / 禁止命令、上限与 check / propose / approve / apply 步骤）。只读；不写库、不产生事件、不改 revision。limit 只截断每个阶段保留的动作数，不改事实与计数；MCP 不注入版本 Q&A。计划不是验收、不是裁决、不是自动执行：条目只是来源诊断的搬运，批准与应用仍由人完成。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: CONVERGE_STAGE_LIMIT_MAX,
          description: `可选：每个阶段保留的动作数上限（1..${CONVERGE_STAGE_LIMIT_MAX}）；省略时用 ${CONVERGE_STAGE_LIMIT}。`,
        },
      },
      required: ['version'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_CONVERGENCE_NAME,
    description:
      '把收敛草案 converge-draft/v1 落成提案：复用 core 的 checkConvergeDraft / compileConvergeDraft，校验结构、基线、版本与固定命令白名单并逐条预演，然后只构造一条 record_proposal 交给命令层写入。只写提案，不批准、不应用；不暴露完成 / 删除 / 状态流转入口（白名单排除 complete_node / cancel_node / delete_node / change_status / record_delivery 与提案裁决）。草案不是验收、不是裁决、不是自动执行；dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '收敛草案对象（converge-draft/v1：{ schemaVersion, generatedAt?, projectId?, baseRevision, version, entries, proposalId?, planId? }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const REQUIREMENT_CONTEXT_NAME = 'requirement_context';
const PROPOSE_REQUIREMENT_NAME = 'propose_requirement';

/** MCP 论证上下文的默认每节上限：比 core 的固定上限更小，避免事实包撑爆上下文。 */
export const REQUIREMENT_CONTEXT_DEFAULT_LIMIT = 5;

/**
 * 论证工具：读只调用 core 的 buildRequirementContext，写只把 requirement-draft/v1
 * 交给 core 的 buildRequirementProposalCommand 并落成一条 record_proposal；
 * MCP 不复制规则，也不提供批准 / 应用 / 完成入口。
 */
const REQUIREMENT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: REQUIREMENT_CONTEXT_NAME,
    description:
      '读取版本论证上下文 requirement-context/v1：版本承诺 / 预期、对账子句、活动论证、来源事实索引、计数与截断、启发式提示与草案合同。只读；与 CLI `rdhub requirement` 同源。limit 只截断各节（默认较小值，counts 仍按全量），不改变事实与 revision；MCP 不注入版本 Q&A。不写库、不产生事件。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: `可选：每节条数上限（正整数）；省略时用 ${REQUIREMENT_CONTEXT_DEFAULT_LIMIT}。`,
        },
      },
      required: ['version'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_REQUIREMENT_NAME,
    description:
      '把论证草案落成提案：requirement-draft/v1 的结构、长度、基线、版本与 refs 引用全部由 core 的 buildRequirementProposalCommand 校验，只编译白名单命令 record_requirement，再包成一条 record_proposal，复用既有 checkPlan 预演与事实 diff，最后由命令层写入。只记录提案，不执行内嵌命令，不批准、不应用。dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '论证草案对象（requirement-draft/v1：{ schemaVersion, version, baseRevision, reason, intent?, proposalId?, planId?, requirements }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const REALITY_CONTEXT_NAME = 'reality_context';
const PROPOSE_REALITY_NAME = 'propose_reality';

/**
 * 工程现实工具：读只调用 core 的 buildRealityContext，写只把 reality-draft/v1
 * 交给 core 的 buildRealityProposalCommand 并落成一条 record_proposal；
 * MCP 不复制规则，也不提供批准 / 应用 / 裁决入口，更不运行 git。
 */
const REALITY_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: REALITY_CONTEXT_NAME,
    description:
      '读取工程现实上下文 reality-context/v1：版本承诺与子句、事项路径与漂移、最近改动 / 证据 / 检查 / 审查、命令白名单、草案合同、上限与截断。只读；与 CLI `rdhub reality context` 同源。不运行 git、不接受 git 参数（改动事实只来自已记录事件）；不写库、不产生事件、不改 revision。limit 只截断各节并保留全量计数。',
    inputSchema: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          minLength: 1,
          description: '版本 id 或唯一名称。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: '每节条数上限（正整数）；省略时使用 reality-context/v1 默认值。',
        },
      },
      required: ['version'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_REALITY_NAME,
    description:
      `把工程现实草案落成提案：${REALITY_DRAFT_SCHEMA_VERSION} 的结构、白名单与引用由 core 校验，再逐条复用命令层预演，只构造一条 record_proposal（内嵌不超过 ${REALITY_DRAFT_OPERATION_LIMIT} 条白名单命令）并交给命令层写入。只写提案，不执行内嵌命令，不批准、不应用，也不暴露裁决入口；reopen_node 仍走原状态机与权限校验。dryRun 时只校验并返回摘要，不写入。`,
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '工程现实草案对象（reality-draft/v1：{ schemaVersion, version?, reason, intent?, baselineRevision?, proposalId?, planId?, operations }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const WORK_ASSIGNMENT_NAME = 'work_assignment';
const PROPOSE_SUBMISSION_NAME = 'propose_submission';

/**
 * 作业工具：读只调用 core 的 buildWorkAssignment，写只把 submission/v1
 * 交给 core 的 compileWorkSubmission 并落成一条 record_proposal；
 * MCP 不复制规则，也不提供批准 / 应用 / 完成 / 裁决入口。
 */
const WORK_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: WORK_ASSIGNMENT_NAME,
    description:
      '读取作业单 assignment/v1：brief / work / verification / capture 的定长切片 + submission 合同（白名单操作、上限、模板与后续步骤）。只读；与 CLI `rdhub work assign` 同源。limit 只截断各分节（total / truncated 保留），不改变事实与 revision。不写库、不产生事件。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: '每节条数上限（正整数）；省略时使用 assignment/v1 默认值。',
        },
      },
      required: ['item'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_SUBMISSION_NAME,
    description:
      `把作业提交落成提案：${SUBMISSION_SCHEMA_VERSION} 结构与白名单操作由 core 校验（只支持 ${SUBMISSION_OPERATION_TYPES.join(' / ')}，最多 ${SUBMISSION_OPERATION_LIMIT} 条），在同一 revision 重建作业单校验槽位 / 基线 / 上限，再复用命令层预演，只构造一条 record_proposal 交给命令层写入。只写提案：不执行内嵌命令，不批准、不应用，不暴露完成 / 裁决入口。dryRun 时只校验并返回摘要，不写入。`,
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称；与提交 item 同时存在时必须一致。',
        },
        submission: {
          type: 'object',
          description:
            '提交对象（submission/v1：{ schemaVersion, item?, reason, intent?, baseRevision?, proposalId?, planId?, operations }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['item', 'submission'],
      additionalProperties: false,
    },
  },
];

const DELEGATION_CONTEXT_NAME = 'delegation_context';

/**
 * 授权上下文工具：只读调用 core 的 buildDelegationContext（delegation/v1 台账，
 * 内部复用 delegation-policy/v1）。只注册读入口：没有记录 / 撤销授权、
 * 批准或应用工具。
 */
const DELEGATION_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: DELEGATION_CONTEXT_NAME,
    description:
      '读取委派授权上下文：当前授权码与各自覆盖的命令、单提案 / 批准上限、剩余预算、最近代批与明确不可代批的命令。只读；与 CLI `rdhub authority` 同一投影。不记录 / 撤销授权，不批准、不应用，不写库、不产生事件、不改 revision。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

const DECISION_CONTEXT_NAME = 'decision_context';
const PROPOSE_DECISION_NAME = 'propose_decision';

/**
 * 决定工具：读只调用 core 的 buildDecisionContext（decision-context/v1），
 * 写只把 decision-draft/v1 经 core 的 decisionProposalCommand 落成一条
 * record_proposal（内嵌 record_decision）；MCP 不复制规则，也不提供裁决 /
 * 批准 / 应用 / 完成 / 删除入口。
 */
const DECISION_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: DECISION_CONTEXT_NAME,
    description:
      '读取决定简报 decision-context/v1：目标 / 问题 / 事实（稳定引用）/ 选项（含命令与可逆性）/ 推荐 / 历史决策 / 未答问询 / 待批提案 / 草案合同 / 启发式提示。只读；与 CLI `rdhub decide context` 同源，复用 core buildDecisionContext；不新增门禁，不写库、不产生事件、不改 revision。limit 按节截断并显式标注，不改变事实。',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          minLength: 1,
          description: '可选目标 <kind:id>，例如 item:<id>、decision:<id>、proposal:<id>。',
        },
        version: {
          type: 'string',
          minLength: 1,
          description: '可选版本 id 或唯一名称；与议程同口径。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: '可选每节条数上限（正整数）；省略时使用核心默认上限。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_DECISION_NAME,
    description:
      '把决策草案落成提案：decision-draft/v1 结构、引用与基线由 core 的 decisionProposalCommand 校验，只构造一条 record_proposal（内嵌一条 record_decision）并交给命令层写入。只记录提案，不执行内嵌命令，不批准、不应用、不裁决；不暴露 resolve / complete / delete 入口。dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        draft: {
          type: 'object',
          description:
            '决策草案对象（decision-draft/v1：{ schemaVersion, decisionId?, title?, question?, baseRevision?, reason, options, recommendation?, refs?, supersedes?, revisitWhen? }）。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['draft'],
      additionalProperties: false,
    },
  },
];

const ROUND_CONTEXT_NAME = 'round_context';
const ROUND_START_NAME = 'round_start';
const PROPOSE_ROUND_CLOSE_NAME = 'propose_round_close';
const PROPOSE_ROUND_FINISH_NAME = 'propose_round_finish';

/**
 * 回合工具：读只调用 core 的 buildRound（round/v1），开局复用 core 的
 * roundStart，写只把收口结论经 core 的 roundCloseProposalCommand /
 * roundFinishProposalCommand 落成一条 record_proposal；MCP 不复制规则，
 * 也不提供批准 / 应用 / 完成 / 直接关回合入口。
 */
const ROUND_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: ROUND_CONTEXT_NAME,
    description:
      '读取回合上下文 round/v1：按事项 id 或唯一名称解析，返回当前开放回合、最近关闭回合、关闭总数，以及租约 / 契约 / 作业单摘要 / 收尾上下文 / 旧线程回填的定长切片。只读；与 CLI `rdhub round show` 同源，复用 core buildRound；不写库、不产生事件、不改 revision，也不改变事项状态或验收。limit 只截断各节并保留 total / truncated，不改变事实。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: '各节条数上限（正整数）；省略时使用 round/v1 默认值。',
        },
      },
      required: ['item'],
      additionalProperties: false,
    },
  },
  {
    name: ROUND_START_NAME,
    description:
      '开启回合并返回开局包 round-start/v1：复用 core roundStart，与 CLI `rdhub round start` 同源。无开放回合时必须给 intent / reason，经命令层写入一条 open_round 后重新读取输出（roundId 来自命令层）；已有开放回合时只读返回，不写事件，意图不同只标记 intentMismatch，不拒绝、不覆盖。limit 只截断各节。不记录契约（契约用 declare_contract），不改变事项状态 / 验收，不批准、不应用。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称。',
        },
        intent: {
          type: 'string',
          minLength: 1,
          description: '无开放回合时必填：这一轮要做什么。',
        },
        reason: {
          type: 'string',
          minLength: 1,
          description: '无开放回合时必填：为什么开启这一轮。',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: '各节条数上限（正整数）；省略时使用 round/v1 默认值。',
        },
      },
      required: ['item'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_ROUND_CLOSE_NAME,
    description:
      '把收口结论落成提案：复用 core 的 roundCloseProposalCommand，只构造一条 record_proposal（内嵌一条 close_round）并交给命令层写入。事项必须已有开放回合；提案字段、基线与预演由命令层把关。只写提案，不执行内嵌的 close_round，不批准、不应用、不完成事项；批准并应用后才追加 round.closed。dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称；必须已有开放回合。',
        },
        summary: {
          type: 'string',
          minLength: 1,
          description: '收尾摘要（close_round.summary）。',
        },
        reason: {
          type: 'string',
          minLength: 1,
          description: '关闭原因（close_round.reason，同时作为提案原因）。',
        },
        proposalId: {
          type: 'string',
          minLength: 1,
          description: '可选提案 id；省略时由开放回合派生 proposal:round:<roundId>。',
        },
        planId: {
          type: 'string',
          minLength: 1,
          description: '可选变更集 id；省略时与提案 id 相同。',
        },
        intent: {
          type: 'string',
          minLength: 1,
          description: '可选提案意图。',
        },
        expectedRevision: {
          type: 'integer',
          minimum: 0,
          description: '可选提案基线 revision；省略时取当前 revision。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['item', 'summary', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: PROPOSE_ROUND_FINISH_NAME,
    description:
      '把一轮的提交结果与收口落成一条提案：复用 core roundFinishProposalCommand，submission/v1 的结构 / 槽位 / 基线 / 归属校验后编译成白名单命令并在末尾追加 close_round，只构造一条 record_proposal 交给命令层写入。只写提案，不执行内嵌命令，不批准、不应用、不完成事项；批准并应用后提交事实与 round.closed 才出现。dryRun 时只校验并返回摘要，不写入。',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'string',
          minLength: 1,
          description: '事项 id 或唯一名称；必须已有开放回合。',
        },
        submission: {
          type: 'object',
          description:
            '提交对象（submission/v1：{ schemaVersion, item?, reason, intent?, baseRevision?, proposalId?, planId?, operations }）。',
        },
        summary: {
          type: 'string',
          minLength: 1,
          description: '收尾摘要（close_round.summary）。',
        },
        reason: {
          type: 'string',
          minLength: 1,
          description: '可选关闭原因（close_round.reason）；省略时复用 submission.reason。',
        },
        proposalId: {
          type: 'string',
          minLength: 1,
          description:
            '可选提案 id；省略时由 submission / 开放回合派生 proposal:round-finish:<roundId>。',
        },
        planId: {
          type: 'string',
          minLength: 1,
          description: '可选变更集 id；省略时与提案 id 相同。',
        },
        intent: {
          type: 'string',
          minLength: 1,
          description: '可选提案意图；省略时复用 submission.intent。',
        },
        expectedRevision: {
          type: 'integer',
          minimum: 0,
          description: '可选提案基线 revision；省略时取 submission.baseRevision 或当前 revision。',
        },
        dryRun: {
          type: 'boolean',
          description: '可选：只校验并返回提案摘要，不写入。',
        },
      },
      required: ['item', 'submission', 'summary'],
      additionalProperties: false,
    },
  },
];

const NEXT_CASE_NAME = 'next_case';
const CASE_NARRATIVE_NAME = 'case_narrative';

/**
 * 判断案件工具：只读。不带 target 时与 CLI `rdhub case` 共用 core 的 nextCase；
 * 带 target 时走 core 的通用案件入口 buildCase（提案目标与 CLI 同口径）。
 * case_narrative 只校验 Agent 写的叙事，不保存、不裁决。
 */
const CASE_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: NEXT_CASE_NAME,
    description:
      '读取下一条待判断案件 case/v1（只读）：不带 target 时按议程取第一个可成案目标（与 CLI `rdhub case` 共用 core nextCase）；带 target 时读取指定案件目标（core buildCase，提案目标与 CLI 同口径）。没有待判断事实时显式返回 status=empty 与 note，不伪造案件。version 只在没有 target 时限定下一条选择的版本范围。只返回材料、选项与保守建议：不批准、不驳回、不应用、不裁决，不写库、不产生事件、不改 revision；不接受叙事注入，也不把材料写进项目。',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          minLength: 1,
          description:
            '可选案件目标：提案 id / planId、问询 id、发现 id、决定 id 或回合目标；提案与 CLI `rdhub case <提案>` 同口径，其它类型走 core 的通用案件入口。',
        },
        version: {
          type: 'string',
          minLength: 1,
          description: '可选版本 id 或唯一名称；只在没有 target 时参与下一条选择。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: CASE_NARRATIVE_NAME,
    description:
      '校验 Agent 写出的案件叙事 case-narrative/v1（只读）：target / version 与 next_case 同口径定位案件，narrative 对象逐句引用本案事实 id。合法时返回报告（claims 带命中引用、warning、unknowns）与 rejectedCites=[]；坏叙事整份拒绝，错误 details.rejected 逐条列出不存在的事实引用（details.reason=unknown_cite、details.path 指向首个位置）。不保存叙事、不写库、不产生事件、不改 revision；不批准、不驳回、不应用、不裁决。',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          minLength: 1,
          description:
            '可选案件目标：提案 id / planId、问询 id、发现 id、决定 id 或回合目标；与 next_case 同口径。',
        },
        version: {
          type: 'string',
          minLength: 1,
          description: '可选版本 id 或唯一名称；只在没有 target 时参与下一条选择。',
        },
        narrative: {
          type: 'object',
          description:
            'case-narrative/v1 对象：{ schemaVersion, claims: [{ text, cites }], recommendedOptionKey?, unknowns? }；每条 cite 必须命中同一案件的事实 id。',
        },
      },
      required: ['narrative'],
      additionalProperties: false,
    },
  },
];

function mcpToolDefinitions(): AgentToolDefinition[] {
  return [
    ...listAgentTools(),
    ...SCOPE_TOOL_DEFINITIONS,
    ...DRAFT_TOOL_DEFINITIONS,
    ...JUDGMENT_TOOL_DEFINITIONS,
    ...DELIVERY_JUDGMENT_TOOL_DEFINITIONS,
    ...REVIEW_PROPOSAL_TOOL_DEFINITIONS,
    ...AUDIT_TOOL_DEFINITIONS,
    ...PROMISE_TOOL_DEFINITIONS,
    ...CAPTURE_TOOL_DEFINITIONS,
    ...EXPERIENCE_TOOL_DEFINITIONS,
    ...ASK_TOOL_DEFINITIONS,
    ...CONVERGE_TOOL_DEFINITIONS,
    ...REQUIREMENT_TOOL_DEFINITIONS,
    ...REALITY_TOOL_DEFINITIONS,
    ...WORK_TOOL_DEFINITIONS,
    ...DELEGATION_TOOL_DEFINITIONS,
    ...DECISION_TOOL_DEFINITIONS,
    ...ROUND_TOOL_DEFINITIONS,
    ...CASE_TOOL_DEFINITIONS,
  ];
}

function requireScopeString(value: unknown, field: string, tool: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 必须是非空字符串`, { tool, field });
  }
  return value;
}

function optionalScopeLimit(value: unknown, tool: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new DomainError('INVALID_ARGUMENT', 'limit 必须是正整数', { tool, limit: value });
  }
  return value;
}

function optionalExpectedRevision(value: unknown, tool: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new DomainError('INVALID_ARGUMENT', 'expectedRevision 必须是非负整数', {
      tool,
      field: 'expectedRevision',
    });
  }
  return value;
}

function optionalRevision(value: unknown, field: string, tool: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 必须是非负整数`, { tool, field });
  }
  return value;
}

/** 与核心 Agent 工具同口径：版本按 id，再按唯一名称解析。 */
function resolveScopeVersion(state: ProjectState, ref: string): VersionRecord {
  const target = ref.trim();
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, {
      target,
      deleted: true,
    });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matches.length === 1) return matches[0] as VersionRecord;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
}

function snapshotOfTarget(
  scope: Scope,
  targetKind: ScopeTargetKind,
  targetId: string,
): string | null {
  if (targetKind === 'clause') {
    return scope.clauses.find((clause) => clause.key === targetId)?.text ?? null;
  }
  return scope.goals.find((goal) => goal.id === targetId)?.name ?? null;
}

async function getScopeContext(backend: AgentToolBackend, input: unknown): Promise<Scope> {
  const tool = GET_SCOPE_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const versionRef = requireScopeString(args['version'], 'version', tool);
  const limit = optionalScopeLimit(args['limit'], tool);

  const state = await backend.getState();
  const version = resolveScopeVersion(state, versionRef);
  const scope = buildScope(state, version.id, { generatedAt: state.project.updatedAt });
  if (limit === undefined) return scope;
  return {
    ...scope,
    decisions: scope.decisions.slice(0, limit),
    invalidDecisions: scope.invalidDecisions.slice(0, limit),
  };
}

interface RecordScopeDecisionOutput {
  revision: number;
  versionId: string;
  targetKind: ScopeTargetKind;
  targetId: string;
  targetSnapshot: string;
  resolution: ScopeResolution;
  eventIds: string[];
}

async function recordScopeDecision(
  backend: AgentToolBackend,
  input: unknown,
): Promise<RecordScopeDecisionOutput> {
  const tool = RECORD_SCOPE_DECISION_NAME;
  const args = input as Record<string, unknown>;
  const versionRef = requireScopeString(args['version'], 'version', tool);

  const rawTargetKind = args['targetKind'];
  if (
    typeof rawTargetKind !== 'string' ||
    !(SCOPE_TARGET_KINDS as readonly string[]).includes(rawTargetKind)
  ) {
    throw new DomainError('INVALID_ARGUMENT', `未知目标种类：${String(rawTargetKind)}`, {
      tool,
      targetKind: rawTargetKind,
      allowed: [...SCOPE_TARGET_KINDS],
    });
  }
  const targetKind = rawTargetKind as ScopeTargetKind;

  const targetId = requireScopeString(args['target'], 'target', tool).trim();

  const rawResolution = args['resolution'];
  if (
    typeof rawResolution !== 'string' ||
    !(SCOPE_RESOLUTIONS as readonly string[]).includes(rawResolution)
  ) {
    throw new DomainError('INVALID_ARGUMENT', `未知范围决定：${String(rawResolution)}`, {
      tool,
      resolution: rawResolution,
      allowed: [...SCOPE_RESOLUTIONS],
    });
  }
  const resolution = rawResolution as ScopeResolution;

  const reason = requireScopeString(args['reason'], 'reason', tool);
  const expectedRevision = optionalExpectedRevision(args['expectedRevision'], tool);

  const state = await backend.getState();
  const version = resolveScopeVersion(state, versionRef);

  let targetSnapshot: string;
  if (args['targetSnapshot'] !== undefined) {
    targetSnapshot = requireScopeString(args['targetSnapshot'], 'targetSnapshot', tool);
  } else {
    const scope = buildScope(state, version.id, { generatedAt: state.project.updatedAt });
    // 找不到目标时不做第二套判断：用目标 id 占位，让命令层给出权威拒绝。
    targetSnapshot = snapshotOfTarget(scope, targetKind, targetId) ?? targetId;
  }

  const command: Command = {
    type: 'record_scope_change',
    versionId: version.id,
    targetKind,
    targetId,
    targetSnapshot,
    resolution,
    reason,
  };
  const result = await backend.dispatch(command, expectedRevision);
  return {
    revision: result.revision,
    versionId: version.id,
    targetKind,
    targetId,
    targetSnapshot,
    resolution,
    eventIds: result.events.map((event) => event.eventId),
  };
}

interface ReviewDraftDiffSummary {
  count: number;
  keys: string[];
}

interface ReviewDraftPhase {
  /** 可编译时的命令数；无法统计时为 null。 */
  commands: number | null;
  /** 是否因前置阶段未落地（或草案不唯一）而无法统计。 */
  deferred: boolean;
  reason: string | null;
}

interface ReviewDraftDiff {
  added: ReviewDraftDiffSummary | null;
  drifted: ReviewDraftDiffSummary | null;
  missing: ReviewDraftDiffSummary | null;
  /** 差异无法计算时（如目标版本不存在）的原因；此时三项均为 null。 */
  deferred?: { reason: string };
}

interface ReviewDraftOutput {
  readOnly: true;
  ok: boolean;
  draftId: string;
  version: string;
  blocking: number;
  warning: number;
  gaps: VersionDraftGap[];
  diff: ReviewDraftDiff;
  phases: { structure: ReviewDraftPhase; wiring: ReviewDraftPhase };
}

function summarizeDiffEntries(entries: readonly VersionDraftDiffEntry[]): ReviewDraftDiffSummary {
  return { count: entries.length, keys: entries.map((entry) => `${entry.kind}:${entry.key}`) };
}

/** 只统计可编译命令；前置阶段未落地时返回 deferred，不复制核心的估算规则。 */
function reviewPhase(compile: () => Command[]): ReviewDraftPhase {
  try {
    return { commands: compile().length, deferred: false, reason: null };
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    return { commands: null, deferred: true, reason: error.message };
  }
}

/**
 * 草案自检入口：只读 getState 后调用 core 的同名函数，与 CLI draft check / diff 同口径。
 * 不写提案、不应用、不落库；blocking 缺口是正常工具结果，不是协议错误。
 */
async function reviewDraft(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ReviewDraftOutput> {
  const args = input as Record<string, unknown>;
  const draft: VersionDraft = parseVersionDraft(args['draft']);
  const state = await backend.getState();

  const gaps = checkVersionDraft(state, draft);
  const blocking = gaps.filter(isBlockingDraftGap).length;

  let diff: ReviewDraftDiff;
  try {
    const computed = diffVersionDraft(state, draft);
    diff = {
      added: summarizeDiffEntries(computed.added),
      drifted: summarizeDiffEntries(computed.drifted),
      missing: summarizeDiffEntries(computed.missing),
    };
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    diff = { added: null, drifted: null, missing: null, deferred: { reason: error.message } };
  }

  return {
    readOnly: true,
    ok: blocking === 0,
    draftId: draft.draftId,
    version: draft.version,
    blocking,
    warning: gaps.length - blocking,
    gaps,
    diff,
    phases: {
      structure: reviewPhase(() => compileVersionDraftStructure(state, draft)),
      wiring: reviewPhase(() => compileVersionDraftWiring(state, draft)),
    },
  };
}

/**
 * 判断请求：只读 getState 后调用 core 的 buildJudgment，与 CLI judge / Web 同源。
 * 非 review 事项是正常结果（decision:null），不是错误；未知事项由 core Fail Fast。
 */
async function judgeItem(backend: AgentToolBackend, input: unknown): Promise<Judgment> {
  const args = input as Record<string, unknown>;
  const item = args['item'];
  if (typeof item !== 'string' || item.trim().length === 0) {
    throw new DomainError('INVALID_ARGUMENT', 'item 必须是非空字符串', {
      tool: JUDGE_ITEM_NAME,
      field: 'item',
    });
  }
  const state = await backend.getState();
  return buildJudgment(state, item, { generatedAt: backend.now() });
}

/**
 * 版本交付判断：只读 getState 后调用 core 的 buildDeliveryJudgment，与 CLI judge delivery / Web 同源。
 * 未知版本由 core Fail Fast；hold 状态与 allowed 原样返回，MCP 不自动解除也不代做裁决。
 */
async function judgeDelivery(
  backend: AgentToolBackend,
  input: unknown,
): Promise<DeliveryJudgment> {
  const args = input as Record<string, unknown>;
  const version = args['version'];
  if (typeof version !== 'string' || version.trim().length === 0) {
    throw new DomainError('INVALID_ARGUMENT', 'version 必须是非空字符串', {
      tool: JUDGE_DELIVERY_NAME,
      field: 'version',
    });
  }
  const state = await backend.getState();
  return buildDeliveryJudgment(state, version, { generatedAt: backend.now() });
}

interface ProposeReviewOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 预审提案：只构造并（可选）写入 record_proposal，不执行内嵌的 record_review。
 * 草案校验与 plan 检查复用 core，MCP 不新增规则或门禁。
 */
async function proposeReview(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeReviewOutput> {
  const tool = PROPOSE_REVIEW_NAME;
  const args = input as Record<string, unknown>;
  const itemRef = requireScopeString(args['item'], 'item', tool);
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = buildReviewProposalCommand(
    state,
    { item: itemRef, draft: args['draft'] },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      blocking: built.blocking,
      warning: built.warning,
      diff: built.diff,
      revision: null,
      eventIds: [],
    };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ok: true,
    dryRun: false,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 核对上下文：只读 getState 后调用 core 的 buildAuditContext，与 CLI 同口径。
 * MCP 不运行 git，diff 工件不注入（由上下文显式标记不可用）；不写库、不改 revision。
 */
async function auditContext(backend: AgentToolBackend, input: unknown): Promise<AuditContext> {
  const args = input as Record<string, unknown>;
  const itemRef = requireScopeString(args['item'], 'item', AUDIT_CONTEXT_NAME);
  const state = await backend.getState();
  return buildAuditContext(state, itemRef, { generatedAt: state.project.updatedAt });
}

interface ProposeAuditOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  itemId: string;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 核对提案：只构造并（可选）写入 record_proposal，不执行内嵌的 record_review。
 * 草案校验与 plan 检查复用 core 的 buildAuditProposalCommand，MCP 不新增规则或门禁。
 */
async function proposeAudit(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeAuditOutput> {
  const tool = PROPOSE_AUDIT_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = buildAuditProposalCommand(
    state,
    { draft: args['draft'], proposalId: context.ids.next('proposal') },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        itemId: built.itemId,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId: built.itemId,
      blocking: built.blocking,
      warning: built.warning,
      diff: built.diff,
      revision: null,
      eventIds: [],
    };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ok: true,
    dryRun: false,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    itemId: built.itemId,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 承诺答辩上下文：只读 getState 后调用 core 的 buildPromiseReview，与 CLI 同口径。
 * MCP 不注入版本 Q&A；不写库、不产生事件、不改 revision。
 */
async function promiseReview(backend: AgentToolBackend, input: unknown): Promise<PromiseReview> {
  const args = input as Record<string, unknown>;
  const versionRef = requireScopeString(args['version'], 'version', PROMISE_REVIEW_NAME);
  const state = await backend.getState();
  return buildPromiseReview(state, versionRef, { generatedAt: state.project.updatedAt });
}

/**
 * 承诺证明：只读 getState 后调用 core 的 buildPromiseProof，与 CLI `rdhub proof` 同源。
 * limit 只截断子句列表（默认较小值），counts / hints / unknowns 仍按全量；
 * 不写库、不产生事件、不改 revision。
 */
async function promiseProof(backend: AgentToolBackend, input: unknown): Promise<PromiseProof> {
  const tool = PROMISE_PROOF_NAME;
  const args = input as Record<string, unknown>;
  const versionRef = requireScopeString(args['version'], 'version', tool);
  const limit = optionalScopeLimit(args['limit'], tool) ?? PROMISE_PROOF_DEFAULT_LIMIT;
  const state = await backend.getState();
  return buildPromiseProof(state, versionRef, {
    generatedAt: state.project.updatedAt,
    limit,
  });
}

interface ProposePromiseOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  issueCount: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 承诺提案：只构造并（可选）写入 record_proposal，不执行内嵌的 record_inquiry。
 * 草案解析、引用校验与 plan 检查复用 core 的 buildPromiseProposalCommand，
 * MCP 不新增规则或门禁，也不批准、不应用。
 */
async function proposePromise(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposePromiseOutput> {
  const tool = PROPOSE_PROMISE_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = buildPromiseProposalCommand(
    state,
    { draft: args['draft'], proposalId: context.ids.next('proposal') },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        versionId: built.versionId,
        issueCount: built.issueCount,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      issueCount: built.issueCount,
      blocking: built.blocking,
      warning: built.warning,
      diff: built.diff,
      revision: null,
      eventIds: [],
    };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ok: true,
    dryRun: false,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    issueCount: built.issueCount,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 收工上下文：只读 getState 后调用 core 的 buildCaptureContext，与 CLI 同口径。
 * generatedAt 注入 project.updatedAt，同一 revision 输出稳定；不写库、不改 revision。
 */
async function captureContext(backend: AgentToolBackend, input: unknown): Promise<CaptureContext> {
  const tool = CAPTURE_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const itemRef = requireScopeString(args['item'], 'item', tool);
  const sinceRevision = optionalRevision(args['since'], 'since', tool);
  const limit = optionalScopeLimit(args['limit'], tool);
  const state = await backend.getState();
  return buildCaptureContext(state, itemRef, {
    generatedAt: state.project.updatedAt,
    ...(sinceRevision === undefined ? {} : { sinceRevision }),
    ...(limit === undefined ? {} : { limit }),
  });
}

interface ProposeCaptureOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  item: string;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 收工提案：只构造并（可选）写入 record_proposal，不执行内嵌命令。
 * 草案解析、引用校验与 plan 检查复用 core 的 buildCaptureProposalCommand，
 * MCP 不新增规则或门禁，也不批准、不应用。
 */
async function proposeCapture(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeCaptureOutput> {
  const tool = PROPOSE_CAPTURE_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = buildCaptureProposalCommand(
    state,
    { draft: args['draft'], proposalId: context.ids.next('proposal') },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        item: built.draft.item,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const summary = {
    ok: true as const,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    item: built.draft.item,
    commands: built.commands.length,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
  };

  if (dryRun) {
    return { ...summary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 体验上下文：只读 getState 后调用 core 的 buildExperienceContext，与 CLI 同口径。
 * generatedAt 注入 project.updatedAt，同一 revision 输出稳定；不写库、不改 revision。
 */
async function experienceContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ReturnType<typeof buildExperienceContext>> {
  const tool = EXPERIENCE_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const versionRef = requireScopeString(args['version'], 'version', tool);
  const state = await backend.getState();
  return buildExperienceContext(state, versionRef, { generatedAt: state.project.updatedAt });
}

interface ProposeExperienceOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  observationCount: number;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 体验提案：只构造并（可选）写入 record_proposal，不执行内嵌的 record_experience。
 * 草案解析、引用校验与 plan 检查复用 core 的 buildExperienceProposalCommand，
 * MCP 不新增规则或门禁，也不批准、不应用。
 */
async function proposeExperience(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeExperienceOutput> {
  const tool = PROPOSE_EXPERIENCE_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = buildExperienceProposalCommand(
    state,
    { draft: args['draft'], proposalId: context.ids.next('proposal') },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        versionId: built.versionId,
        observationCount: built.observationCount,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const summary = {
    ok: true as const,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    observationCount: built.observationCount,
    commands: built.commands.length,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
  };

  if (dryRun) {
    return { ...summary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/** 只截断已经算好的事实分节；total 保留截断前总数，truncated 显式标注。 */
function limitAskSection(section: AskSection, limit: number): AskSection {
  const budget = Math.min(limit, section.limit);
  const facts = section.facts.slice(0, budget);
  return {
    ...section,
    limit: budget,
    kept: facts.length,
    truncated: section.total > facts.length,
    facts,
  };
}

function limitAskContext(context: AskContext, limit: number): AskContext {
  const limited: AskContext = { ...context };
  for (const id of ASK_FACT_SECTION_IDS) {
    limited[id] = limitAskSection(context[id], limit);
  }
  return limited;
}

/**
 * 问答上下文：只读 getState 后调用 core 的 buildAskContext，与 CLI `rdhub ask` 同源。
 * limit 只缩小小节预算；不写库、不产生事件、不改 revision。
 */
async function askContext(backend: AgentToolBackend, input: unknown): Promise<AskContext> {
  const tool = ASK_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const question = requireScopeString(args['question'], 'question', tool);
  const version =
    args['version'] === undefined
      ? undefined
      : requireScopeString(args['version'], 'version', tool);
  const limit = optionalScopeLimit(args['limit'], tool) ?? ASK_CONTEXT_DEFAULT_LIMIT;

  const state = await backend.getState();
  const context = buildAskContext(state, question, {
    generatedAt: state.project.updatedAt,
    ...(version === undefined ? {} : { version }),
  });
  return limitAskContext(context, limit);
}

interface ProposeAnswerOutput {
  ok: true;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  question: string;
  /** 写入后的 revision。 */
  revision: number;
  factCount: number;
  claims: number;
  citations: number;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  eventIds: string[];
}

/**
 * 回答提案：只构造并写入 record_proposal，不执行内嵌命令。
 * 草案解析、引用校验与 plan 检查复用 core 的 buildAskProposalCommand，
 * MCP 不新增规则或门禁，也不批准、不应用。
 */
async function proposeAnswer(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeAnswerOutput> {
  const tool = PROPOSE_ANSWER_NAME;
  const args = input as Record<string, unknown>;
  const version =
    args['version'] === undefined
      ? undefined
      : requireScopeString(args['version'], 'version', tool);

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = buildAskProposalCommand(
    state,
    {
      draft: args['draft'],
      proposalId: context.ids.next('proposal'),
      generatedAt: state.project.updatedAt,
      ...(version === undefined ? {} : { version }),
    },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        question: built.question,
        revision: built.revision,
        factCount: built.factCount,
        claims: built.claims,
        citations: built.citations,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    question: built.question,
    revision: result.revision,
    factCount: built.factCount,
    claims: built.claims,
    citations: built.citations,
    commands: built.commands.length,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/** 收敛草案合同：给 Agent 的固定协议说明与命令顺序；数值全部来自 core 常量。 */
interface ConvergeDraftContract {
  schemaVersion: typeof CONVERGE_DRAFT_SCHEMA_VERSION;
  stages: readonly ConvergeStage[];
  commandTypes: readonly ConvergeDraftCommandType[];
  forbiddenCommandTypes: readonly string[];
  limits: {
    stageLimit: number;
    stageLimitMax: number;
    proposalCommands: number;
  };
  version: string;
  entry: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

interface ConvergeContextOutput {
  /** 与 CLI `rdhub converge <版本>` 同源的 converge/v1。 */
  plan: ConvergePlan;
  /** converge-draft/v1 的字段、白名单、上限与固定步骤。 */
  draft: ConvergeDraftContract;
}

function convergeDraftContract(): ConvergeDraftContract {
  return {
    schemaVersion: CONVERGE_DRAFT_SCHEMA_VERSION,
    stages: [...CONVERGE_STAGES],
    commandTypes: [...CONVERGE_DRAFT_COMMAND_TYPES],
    forbiddenCommandTypes: [...CONVERGE_DRAFT_FORBIDDEN_COMMAND_TYPES],
    limits: {
      stageLimit: CONVERGE_STAGE_LIMIT,
      stageLimitMax: CONVERGE_STAGE_LIMIT_MAX,
      proposalCommands: PROPOSAL_COMMAND_LIMIT,
    },
    version: 'version：版本 id 或唯一名称；baseRevision 必须等于草案生成时的项目 revision。',
    entry:
      'entries[]：{ stage, code, refId, severity, command, todo, refs }；command 是结构化命令且必须在 commandTypes 白名单内，todo 是没有命令时的原因，二者至少一个非空；占位符模板永远不是可执行命令。',
    check: 'rdhub converge propose --from <文件> --dry-run（MCP：propose_convergence + dryRun:true）：只校验并预演，不落库。',
    propose:
      'rdhub converge propose --from <文件>（MCP：propose_convergence）：只记录一条 record_proposal（plan.proposed），不执行内嵌命令。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
    readBack: 'rdhub converge <版本>：应用后重新读取收敛计划。',
  };
}

/**
 * 收敛上下文：只读 getState 后调用 core 的 buildConverge，与 CLI `rdhub converge` 同源。
 * limit 只映射到 stageLimit；不写库、不产生事件、不改 revision。
 */
async function convergeContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ConvergeContextOutput> {
  const tool = CONVERGE_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const versionRef = requireScopeString(args['version'], 'version', tool);
  const limit = optionalScopeLimit(args['limit'], tool);

  const state = await backend.getState();
  const plan = buildConverge(state, versionRef, {
    generatedAt: state.project.updatedAt,
    ...(limit === undefined ? {} : { stageLimit: limit }),
  });
  return { plan, draft: convergeDraftContract() };
}

/**
 * 业务拒绝仍走工具错误文本；按草案发现映射到既有错误码，
 * 不复制 core 的校验规则（规则与消息全部来自 compileConvergeDraft）。
 */
function convergeFailureCode(built: CompileConvergeDraftFailure): ErrorCode {
  const codes = new Set(built.findings.map((finding) => finding.code));
  if (codes.has('stale_draft')) return 'VERSION_CONFLICT';
  if (codes.has('project_mismatch')) return 'PROJECT_MISMATCH';
  if (codes.has('unknown_version')) return 'NODE_NOT_FOUND';
  if (built.code === 'plan_blocked') return 'PLAN_CHECK_BLOCKED' as unknown as ErrorCode;
  return 'INVALID_ARGUMENT';
}

interface ProposeConvergenceOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  version: { id: string; name: string };
  included: number;
  skipped: ConvergeSkippedEntry[];
  skippedCount: number;
  stageCounts: ConvergeDraftStageCount[];
  reason: string;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 收敛提案：只构造并（可选）写入 record_proposal，不执行内嵌命令。
 * 草案解析、白名单、预演与提案检查全部复用 core 的 compileConvergeDraft；
 * MCP 不新增规则或门禁，也不批准、不应用。
 */
async function proposeConvergence(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeConvergenceOutput> {
  const tool = PROPOSE_CONVERGENCE_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = compileConvergeDraft(state, args['draft'], context, {
    proposalId: context.ids.next('proposal'),
  });
  if (!built.ok) {
    throw new DomainError(convergeFailureCode(built), `提案未记录：${built.message}`, {
      convergeCode: built.code,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      version: built.version,
      findings: built.findings,
      planFindings: built.planFindings,
      skipped: built.skipped,
      stageCounts: built.stageCounts,
      blocking: built.blocking,
      warning: built.warning,
    });
  }

  const summary = {
    ok: true as const,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    version: built.version,
    included: built.included,
    skipped: built.skipped,
    skippedCount: built.skipped.length,
    stageCounts: built.stageCounts,
    reason: built.reason,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
  };

  if (dryRun) {
    return { ...summary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 论证上下文：只读 getState 后调用 core 的 buildRequirementContext，与 CLI 同口径。
 * limit 只截断各节（默认较小值）；MCP 不注入版本 Q&A；不写库、不产生事件、不改 revision。
 */
async function requirementContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<RequirementContext> {
  const tool = REQUIREMENT_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const versionRef = requireScopeString(args['version'], 'version', tool);
  const limit = optionalScopeLimit(args['limit'], tool) ?? REQUIREMENT_CONTEXT_DEFAULT_LIMIT;

  const state = await backend.getState();
  return buildRequirementContext(state, versionRef, {
    generatedAt: state.project.updatedAt,
    limit,
  });
}

interface ProposeRequirementOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  requirementCount: number;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 论证提案：只构造并（可选）写入 record_proposal，不执行内嵌的 record_requirement。
 * 草案解析、引用校验与 plan 检查复用 core 的 buildRequirementProposalCommand，
 * MCP 不新增规则或门禁，也不批准、不应用。
 */
async function proposeRequirement(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeRequirementOutput> {
  const tool = PROPOSE_REQUIREMENT_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = buildRequirementProposalCommand(
    state,
    { draft: args['draft'], proposalId: context.ids.next('proposal') },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        versionId: built.versionId,
        requirementCount: built.requirementCount,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const summary = {
    ok: true as const,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    requirementCount: built.requirementCount,
    commands: built.commands.length,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
  };

  if (dryRun) {
    return { ...summary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 工程现实上下文：只读 getState 后调用 core 的 buildRealityContext，与 CLI 同口径。
 * generatedAt 注入 project.updatedAt，同一 revision 输出稳定；不运行 git、不写库、不改 revision。
 */
async function realityContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<RealityContext> {
  const tool = REALITY_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const versionRef = requireScopeString(args['version'], 'version', tool);
  const limit = optionalScopeLimit(args['limit'], tool);

  const state = await backend.getState();
  return buildRealityContext(state, versionRef, {
    generatedAt: state.project.updatedAt,
    ...(limit === undefined ? {} : { limit }),
  });
}

interface ProposeRealityOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string | null;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 工程现实提案：只构造并（可选）写入 record_proposal，不执行内嵌命令。
 * 草案解析、引用校验与 plan 检查复用 core 的 buildRealityProposalCommand，
 * MCP 不新增规则或门禁，也不批准、不应用。
 */
async function proposeReality(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeRealityOutput> {
  const tool = PROPOSE_REALITY_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = buildRealityProposalCommand(
    state,
    { draft: args['draft'], proposalId: context.ids.next('proposal') },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        versionId: built.versionId,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const summary = {
    ok: true as const,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    commands: built.commands.length,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
  };

  if (dryRun) {
    return { ...summary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 作业单：只读 getState 后调用 core 的 buildWorkAssignment，与 CLI `rdhub work assign` 同源。
 * generatedAt 注入 project.updatedAt，同一 revision 输出稳定；不写库、不产生事件、不改 revision。
 */
async function workAssignment(
  backend: AgentToolBackend,
  input: unknown,
): Promise<WorkAssignment> {
  const tool = WORK_ASSIGNMENT_NAME;
  const args = input as Record<string, unknown>;
  const itemRef = requireScopeString(args['item'], 'item', tool);
  const limit = optionalScopeLimit(args['limit'], tool);

  const state = await backend.getState();
  return buildWorkAssignment(state, itemRef, {
    generatedAt: state.project.updatedAt,
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * 授权上下文：只读 getState 后调用 core 的 buildDelegationContext，与 CLI `rdhub authority` 同源。
 * 不写库、不产生事件、不改 revision；也没有记录 / 撤销授权、批准或应用的入口。
 */
async function delegationContext(backend: AgentToolBackend): Promise<DelegationContextOutput> {
  const state = await backend.getState();
  return buildDelegationContext(state);
}

interface ProposeSubmissionOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  itemId: string;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 提交提案：只构造并（可选）写入 record_proposal，不执行内嵌命令。
 * 结构、引用、槽位 / 基线与 plan 检查全部复用 core 的 compileWorkSubmission，
 * MCP 不新增规则或门禁，也不批准、不应用。
 */
async function proposeSubmission(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeSubmissionOutput> {
  const tool = PROPOSE_SUBMISSION_NAME;
  const args = input as Record<string, unknown>;
  const itemRef = requireScopeString(args['item'], 'item', tool);
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  // 同一 state 上重建作业单：槽位 / 基线 / 上限与 CLI work submit 同口径。
  const assignment = buildWorkAssignment(state, itemRef, {
    generatedAt: state.project.updatedAt,
  });
  const compiled = compileWorkSubmission(
    state,
    {
      submission: args['submission'],
      item: itemRef,
      proposalId: context.ids.next('proposal'),
      assignment,
    },
    context,
  );
  const itemId = assignment.target.id;

  if (!compiled.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${compiled.blocking} 个 blocking finding（${compiled.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: compiled.proposalId,
        planId: compiled.planId,
        baselineRevision: compiled.baselineRevision,
        itemId,
        commands: compiled.commands.length,
        blocking: compiled.blocking,
        warning: compiled.warning,
        findings: compiled.findings,
      },
    );
  }

  const summary = {
    ok: true as const,
    proposalId: compiled.proposalId,
    planId: compiled.planId,
    baselineRevision: compiled.baselineRevision,
    itemId,
    commands: compiled.commands.length,
    blocking: compiled.blocking,
    warning: compiled.warning,
    diff: compiled.diff,
  };

  if (dryRun) {
    return { ...summary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(compiled.command, compiled.baselineRevision);
  return {
    ...summary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 决定简报：只读 getState 后调用 core 的 buildDecisionContext，与 CLI `rdhub decide context` 同源。
 * generatedAt 注入 project.updatedAt，同一 revision 输出稳定；不写库、不产生事件、不改 revision。
 */
async function decisionContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<DecisionContext> {
  const tool = DECISION_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const target =
    args['target'] === undefined
      ? undefined
      : requireScopeString(args['target'], 'target', tool);
  const version =
    args['version'] === undefined
      ? undefined
      : requireScopeString(args['version'], 'version', tool);
  const limit = optionalScopeLimit(args['limit'], tool);

  const state = await backend.getState();
  return buildDecisionContext(state, {
    generatedAt: state.project.updatedAt,
    ...(target === undefined ? {} : { target }),
    ...(version === undefined ? {} : { version }),
    ...(limit === undefined ? {} : { limit }),
  });
}

interface ProposeDecisionOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  decisionId: string;
  baselineRevision: number;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 决策提案：只构造并（可选）写入 record_proposal（内嵌 record_decision），不执行内嵌命令。
 * 草案解析、引用校验与 plan 检查复用 core 的 decisionProposalCommand；
 * MCP 不新增规则或门禁，不批准、不应用、不裁决。
 */
async function proposeDecision(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeDecisionOutput> {
  const tool = PROPOSE_DECISION_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = decisionProposalCommand(state, { draft: args['draft'] }, context);
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        decisionId: built.decisionId,
        baselineRevision: built.baselineRevision,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const summary = {
    ok: true as const,
    proposalId: built.proposalId,
    planId: built.planId,
    decisionId: built.decisionId,
    baselineRevision: built.baselineRevision,
    commands: built.commands.length,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
  };

  if (dryRun) {
    return { ...summary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 回合上下文：只读 getState 后调用 core 的 buildRound，与 CLI `rdhub round show` 同源。
 * 租约过期用 backend.now() 判断；不写库、不产生事件、不改 revision。
 */
async function roundContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<RoundProjection> {
  const tool = ROUND_CONTEXT_NAME;
  const args = input as Record<string, unknown>;
  const itemRef = requireScopeString(args['item'], 'item', tool);
  const limit = optionalScopeLimit(args['limit'], tool);

  const state = await backend.getState();
  const item = resolveRoundItem(state, itemRef);
  return buildRound(state, item.id, {
    now: backend.now(),
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * 下一条判断案件：只读 getState 后调用 core。
 * 不带 target 用 nextCase（与 CLI `rdhub case` 相同），带 target 用通用 buildCase。
 * generatedAt 注入 project.updatedAt，同一 revision 输出稳定；不写库、不产生事件、不改 revision。
 */
async function nextCaseTool(backend: AgentToolBackend, input: unknown): Promise<Case> {
  const tool = NEXT_CASE_NAME;
  const args = input as Record<string, unknown>;
  const target =
    args['target'] === undefined
      ? undefined
      : requireScopeString(args['target'], 'target', tool);
  const version =
    args['version'] === undefined
      ? undefined
      : requireScopeString(args['version'], 'version', tool);

  const state = await backend.getState();
  if (target !== undefined) {
    return buildCase(state, target, { generatedAt: state.project.updatedAt });
  }
  return nextCase(state, {
    generatedAt: state.project.updatedAt,
    ...(version === undefined ? {} : { version }),
  });
}

interface ProposeRoundCloseOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  itemId: string;
  roundId: string;
  baselineRevision: number;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 收口提案：只构造并（可选）写入 record_proposal（内嵌 close_round），不执行内嵌命令。
 * 解析、开放回合守卫与 plan 检查复用 core 的 roundCloseProposalCommand；
 * MCP 不新增规则或门禁，不批准、不应用、不完成事项。
 */
async function proposeRoundClose(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeRoundCloseOutput> {
  const tool = PROPOSE_ROUND_CLOSE_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const item = requireScopeString(args['item'], 'item', tool);
  const summary = requireScopeString(args['summary'], 'summary', tool);
  const reason = requireScopeString(args['reason'], 'reason', tool);
  const proposalId =
    args['proposalId'] === undefined
      ? undefined
      : requireScopeString(args['proposalId'], 'proposalId', tool);
  const planId =
    args['planId'] === undefined ? undefined : requireScopeString(args['planId'], 'planId', tool);
  const intent =
    args['intent'] === undefined ? undefined : requireScopeString(args['intent'], 'intent', tool);
  const expectedRevision = optionalExpectedRevision(args['expectedRevision'], tool);

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = roundCloseProposalCommand(
    state,
    {
      item,
      summary,
      reason,
      ...(proposalId === undefined ? {} : { proposalId }),
      ...(planId === undefined ? {} : { planId }),
      ...(intent === undefined ? {} : { intent }),
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    },
    context,
  );
  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        itemId: built.itemId,
        roundId: built.roundId,
        baselineRevision: built.baselineRevision,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const proposalSummary = {
    ok: true as const,
    proposalId: built.proposalId,
    planId: built.planId,
    itemId: built.itemId,
    roundId: built.roundId,
    baselineRevision: built.baselineRevision,
    commands: built.commands.length,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
  };

  if (dryRun) {
    return { ...proposalSummary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...proposalSummary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 回合开局：无开放回合时经命令层写入 open_round，已有开放回合时只读返回。
 * 解析、intent / reason 必填与投影全部复用 core 的 roundStart；
 * MCP 不新增规则，也不提供契约参数（契约用 declare_contract）。
 */
async function startRound(backend: AgentToolBackend, input: unknown): Promise<RoundStart> {
  const tool = ROUND_START_NAME;
  const args = input as Record<string, unknown>;
  const itemRef = requireScopeString(args['item'], 'item', tool);
  const intent =
    args['intent'] === undefined ? undefined : requireScopeString(args['intent'], 'intent', tool);
  const reason =
    args['reason'] === undefined ? undefined : requireScopeString(args['reason'], 'reason', tool);
  const limit = optionalScopeLimit(args['limit'], tool);

  const options = {
    item: itemRef,
    now: backend.now(),
    ...(intent === undefined ? {} : { intent }),
    ...(reason === undefined ? {} : { reason }),
    ...(limit === undefined ? {} : { limit }),
  };
  const state = await backend.getState();
  const started = roundStart(state, options);
  if (started.commands.length === 0) return started;

  // 不暴露契约参数，因此这里最多只有一条 open_round；仍按顺序写入并传递 revision。
  let expectedRevision = state.project.revision;
  for (const command of started.commands) {
    const result = await backend.dispatch(command, expectedRevision);
    expectedRevision = result.revision;
  }
  // 回合 id 由命令层生成：落库后重新读取，输出与 CLI 同源。
  return roundStart(await backend.getState(), options);
}

interface ProposeRoundFinishOutput {
  ok: true;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  itemId: string;
  roundId: string;
  baselineRevision: number;
  commands: number;
  blocking: number;
  warning: number;
  diff: ProposalDiffSummary;
  /** 写入后的 revision；dryRun 时为 null。 */
  revision: number | null;
  eventIds: string[];
}

/**
 * 回合收口提案：只构造并（可选）写入一条 record_proposal（提交白名单命令 +
 * close_round），不执行内嵌命令。解析、槽位 / 基线与归属、plan 检查全部复用
 * core 的 roundFinishProposalCommand；MCP 不新增规则或门禁，不批准、不应用。
 */
async function proposeRoundFinish(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeRoundFinishOutput> {
  const tool = PROPOSE_ROUND_FINISH_NAME;
  const args = input as Record<string, unknown>;
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', { tool, field: 'dryRun' });
  }
  const dryRun = rawDryRun === true;

  const item = requireScopeString(args['item'], 'item', tool);
  const summary = requireScopeString(args['summary'], 'summary', tool);
  const reason =
    args['reason'] === undefined ? undefined : requireScopeString(args['reason'], 'reason', tool);
  const proposalId =
    args['proposalId'] === undefined
      ? undefined
      : requireScopeString(args['proposalId'], 'proposalId', tool);
  const planId =
    args['planId'] === undefined ? undefined : requireScopeString(args['planId'], 'planId', tool);
  const intent =
    args['intent'] === undefined ? undefined : requireScopeString(args['intent'], 'intent', tool);
  const expectedRevision = optionalExpectedRevision(args['expectedRevision'], tool);

  const state = await backend.getState();
  const context = createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
  const built = roundFinishProposalCommand(
    state,
    {
      item,
      submission: args['submission'],
      summary,
      ...(reason === undefined ? {} : { reason }),
      ...(proposalId === undefined ? {} : { proposalId }),
      ...(planId === undefined ? {} : { planId }),
      ...(intent === undefined ? {} : { intent }),
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    },
    context,
  );

  if (!built.ok) {
    throw new DomainError(
      'PLAN_CHECK_BLOCKED' as unknown as ErrorCode,
      `提案未记录：${built.blocking} 个 blocking finding（${built.findings
        .filter((finding) => finding.severity === 'blocking')
        .map((finding) => finding.code)
        .join('、')}）`,
      {
        proposalId: built.proposalId,
        planId: built.planId,
        itemId: built.itemId,
        roundId: built.roundId,
        baselineRevision: built.baselineRevision,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const proposalSummary = {
    ok: true as const,
    proposalId: built.proposalId,
    planId: built.planId,
    itemId: built.itemId,
    roundId: built.roundId,
    baselineRevision: built.baselineRevision,
    commands: built.commands.length,
    blocking: built.blocking,
    warning: built.warning,
    diff: built.diff,
  };

  if (dryRun) {
    return { ...proposalSummary, dryRun: true, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...proposalSummary,
    dryRun: false,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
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
  const tool = mcpToolDefinitions().find((candidate) => candidate.name === name);
  if (tool !== undefined) {
    const validationError = validateAgainstSchema(tool.inputSchema, args, 'arguments');
    if (validationError !== null) {
      throw new McpProtocolError(JSON_RPC_ERROR_CODES.invalidParams, validationError);
    }
  }
  try {
    let output: unknown;
    if (name === GET_SCOPE_CONTEXT_NAME) {
      output = await getScopeContext(backend, args);
    } else if (name === RECORD_SCOPE_DECISION_NAME) {
      output = await recordScopeDecision(backend, args);
    } else if (name === REVIEW_DRAFT_NAME) {
      output = await reviewDraft(backend, args);
    } else if (name === JUDGE_ITEM_NAME) {
      output = await judgeItem(backend, args);
    } else if (name === JUDGE_DELIVERY_NAME) {
      output = await judgeDelivery(backend, args);
    } else if (name === PROPOSE_REVIEW_NAME) {
      output = await proposeReview(backend, args);
    } else if (name === AUDIT_CONTEXT_NAME) {
      output = await auditContext(backend, args);
    } else if (name === PROPOSE_AUDIT_NAME) {
      output = await proposeAudit(backend, args);
    } else if (name === PROMISE_REVIEW_NAME) {
      output = await promiseReview(backend, args);
    } else if (name === PROMISE_PROOF_NAME) {
      output = await promiseProof(backend, args);
    } else if (name === PROPOSE_PROMISE_NAME) {
      output = await proposePromise(backend, args);
    } else if (name === CAPTURE_CONTEXT_NAME) {
      output = await captureContext(backend, args);
    } else if (name === PROPOSE_CAPTURE_NAME) {
      output = await proposeCapture(backend, args);
    } else if (name === EXPERIENCE_CONTEXT_NAME) {
      output = await experienceContext(backend, args);
    } else if (name === PROPOSE_EXPERIENCE_NAME) {
      output = await proposeExperience(backend, args);
    } else if (name === ASK_CONTEXT_NAME) {
      output = await askContext(backend, args);
    } else if (name === PROPOSE_ANSWER_NAME) {
      output = await proposeAnswer(backend, args);
    } else if (name === CONVERGE_CONTEXT_NAME) {
      output = await convergeContext(backend, args);
    } else if (name === PROPOSE_CONVERGENCE_NAME) {
      output = await proposeConvergence(backend, args);
    } else if (name === REQUIREMENT_CONTEXT_NAME) {
      output = await requirementContext(backend, args);
    } else if (name === PROPOSE_REQUIREMENT_NAME) {
      output = await proposeRequirement(backend, args);
    } else if (name === REALITY_CONTEXT_NAME) {
      output = await realityContext(backend, args);
    } else if (name === PROPOSE_REALITY_NAME) {
      output = await proposeReality(backend, args);
    } else if (name === WORK_ASSIGNMENT_NAME) {
      output = await workAssignment(backend, args);
    } else if (name === PROPOSE_SUBMISSION_NAME) {
      output = await proposeSubmission(backend, args);
    } else if (name === DELEGATION_CONTEXT_NAME) {
      output = await delegationContext(backend);
    } else if (name === DECISION_CONTEXT_NAME) {
      output = await decisionContext(backend, args);
    } else if (name === PROPOSE_DECISION_NAME) {
      output = await proposeDecision(backend, args);
    } else if (name === ROUND_CONTEXT_NAME) {
      output = await roundContext(backend, args);
    } else if (name === ROUND_START_NAME) {
      output = await startRound(backend, args);
    } else if (name === PROPOSE_ROUND_CLOSE_NAME) {
      output = await proposeRoundClose(backend, args);
    } else if (name === PROPOSE_ROUND_FINISH_NAME) {
      output = await proposeRoundFinish(backend, args);
    } else if (name === NEXT_CASE_NAME) {
      output = await nextCaseTool(backend, args);
    } else {
      output = await callAgentTool(backend, name, args);
    }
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
      return resultResponse(id, { tools: mcpToolDefinitions() });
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
    listExperienceScenarios: () => client.listExperienceScenarios(projectId),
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
