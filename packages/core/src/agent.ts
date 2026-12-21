import { buildWorkBrief, containingVersionId, type WorkBrief } from './brief.js';
import {
  buildCase,
  buildCaseNarrative,
  nextCase,
  type Case,
  type CaseNarrativeRejectedCite,
  type CaseNarrativeReport,
} from './case.js';
import {
  CHALLENGE_DRAFT_OPERATION_LIMIT,
  CHALLENGE_DRAFT_SCHEMA_VERSION,
  assertChallengeDraftReferences,
  buildChallengeContext,
  challengeDraftCommands,
  parseChallengeDraft,
  resolveChallengeItem,
  type ChallengeContext,
} from './challenge.js';
import {
  CHANGE_FILE_LIMIT,
  CHANGE_FILE_STATUSES,
  CHANGE_SUMMARY_LIMIT,
  normalizeChangeCommit,
  type ChangeFileInput,
  type ChangeTotals,
} from './changes.js';
import type { Command } from './commands.js';
import {
  WORK_CONTRACT_ASSUMPTION_LIMIT,
  WORK_CONTRACT_CRITERIA_LIMIT,
  WORK_CONTRACT_INTENT_MAX_LENGTH,
  WORK_CONTRACT_REASON_MAX_LENGTH,
  WORK_CONTRACT_STOP_LIMIT,
  WORK_CONTRACT_TEXT_MAX_LENGTH,
  latestWorkContract,
  type WorkContractStatus,
} from './contract.js';
import {
  DELEGATION_FORBIDDEN_COMMANDS,
  DELEGATION_GRANT_CODES,
  buildDelegationLedger,
  delegationGrantCommandsOf,
  type DelegationApprovalBudget,
  type DelegationGrantView,
} from './delegation.js';
import { ProjectCalculator } from './derived.js';
import type {
  VersionDraftPhase,
  VersionDraftProposalFinding,
  VersionDraftProposalMode,
} from './draft.js';
import { DomainError, type ErrorCode } from './errors.js';
import {
  EXPERIENCE_COVER_LIMIT_MAX,
  buildCoverContext,
  buildCoverProposalCommand,
  type CoverContext,
  type CoverProposalFinding,
  type ExperienceScenarioInput,
} from './experience-cover.js';
import { childItemIds, descendantItemIds, itemParentId } from './graph.js';
import { buildHandoff, defaultFocusVersionId, type Handoff } from './handoff.js';
import { buildIntakeContext } from './intake.js';
import {
  buildInceptionContext,
  compileInceptionProposal,
  type InceptionContext,
  type InceptionProposalFinding,
} from './inception.js';
import {
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  INQUIRY_REASON_MAX_LENGTH,
  buildInquiries,
} from './inquiry.js';
import {
  buildMemoryProposalCommand,
  buildMemoryReview,
  type MemoryReview,
} from './memory-review.js';
import {
  PARALLEL_DRAFT_OPERATION_LIMIT,
  PARALLEL_DRAFT_SCHEMA_VERSION,
  WORK_PARALLEL_LIMIT_MAX,
  buildParallelContext,
  buildParallelProposalCommand,
  type ParallelContext,
  type ParallelProposalFinding,
} from './parallel.js';
import { checkPlan, type PlanCheckFinding } from './plan.js';
import { buildPlanReview, type PlanReview } from './plan-review.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand, projectProposals } from './proposal.js';
import { REPLAN_DRAFT_SCHEMA_VERSION, buildReplanProposalCommand } from './replan.js';
import { createSystemContext, type CommandContext } from './runtime.js';
import {
  SHIFT_DRAFT_OPERATION_LIMIT,
  SHIFT_DRAFT_SCHEMA_VERSION,
  SHIFT_REPORT_LIMIT_MAX,
  buildShiftContext,
  buildShiftReport,
  buildShiftStartProposal,
  type ShiftContext,
  type ShiftProposalFinding,
  type ShiftReport,
} from './shift.js';
import {
  SOURCE_DRAFT_OPERATION_LIMIT,
  SOURCE_DRAFT_SCHEMA_VERSION,
  buildSourceContext,
  buildSourceProposalCommand,
  type SourceContext,
  type SourceProposalFinding,
} from './source.js';
import type {
  DelegationGrantCode,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
  VersionRecord,
} from './types.js';
import { RISK_ITEM_TYPE } from './types.js';
import {
  VERIFICATION_DRAFT_OPERATION_LIMIT,
  VERIFICATION_DRAFT_SCHEMA_VERSION,
  assertVerificationDraft,
  buildVerificationContext,
  parseVerificationDraft,
  verificationDraftCommands,
  type VerificationContext,
} from './verification.js';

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
  /**
   * 体验场景来源（experience-scenarios 描述性数据）。
   *
   * 省略表示后端不提供：cover 工具必须显式报错，绝不把不可用当成空覆盖。
   */
  listExperienceScenarios?(): Promise<readonly ExperienceScenarioInput[]>;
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

export interface DeclareContractOutput {
  revision: number;
  itemId: string;
  criteriaIds: string[];
  eventIds: string[];
}

export interface AskInquiryOutput {
  revision: number;
  scope: 'project' | 'item';
  scopeId?: string;
  eventIds: string[];
}

export interface RecordChangeOutput {
  revision: number;
  itemId: string;
  commit: string;
  eventIds: string[];
}

export interface CheckPlanOutput {
  commands: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export interface ProposePlanOutput {
  revision: number;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  eventIds: string[];
}

export interface ProposeMemoryOutput {
  revision: number;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  commands: number;
  diff: ProposalDiffSummary;
  eventIds: string[];
}

export interface ProposeChallengeOutput {
  revision: number | null;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  itemId: string;
  blocking: number;
  warning: number;
  commands: number;
  diff: ProposalDiffSummary;
  eventIds: string[];
}

export interface ProposeVerificationOutput {
  revision: number | null;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  itemId: string;
  blocking: number;
  warning: number;
  commands: number;
  diff: ProposalDiffSummary;
  eventIds: string[];
}

/** 覆盖提案输出：只搬运 cover propose 的摘要；不暴露任何裁决字段。 */
export interface ProposeCoverOutput {
  /** 恒为 true：本工具只成案，不执行内嵌命令，也不批准 / 应用。 */
  proposalOnly: true;
  revision: number | null;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  blocking: number;
  warning: number;
  operations: number;
  findings: CoverProposalFinding[];
  diff: ProposalDiffSummary;
  eventIds: string[];
}

/** 并行提案输出：只搬运 parallel propose 的摘要；不暴露认领 / 裁决字段。 */
export interface ProposeParallelOutput {
  /** 恒为 true：本工具只成案，不执行内嵌命令，也不批准 / 应用。 */
  proposalOnly: true;
  revision: number | null;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  blocking: number;
  warning: number;
  operations: number;
  findings: ParallelProposalFinding[];
  diff: ProposalDiffSummary;
  eventIds: string[];
}

/** 班次提案输出：只搬运 shift start 的摘要；不暴露认领 / 裁决字段。 */
export interface ProposeShiftOutput {
  /** 恒为 true：本工具只成案，不执行内嵌命令，也不批准 / 应用。 */
  proposalOnly: true;
  revision: number | null;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  wave: number;
  blocking: number;
  warning: number;
  operations: number;
  findings: ShiftProposalFinding[];
  diff: ProposalDiffSummary;
  eventIds: string[];
}

/** 来源提案输出：只搬运 source propose 的摘要；不暴露裁决字段。 */
export interface ProposeSourceOutput {
  /** 恒为 true：本工具只成案，不执行内嵌命令，也不批准 / 应用。 */
  proposalOnly: true;
  revision: number | null;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  blocking: number;
  warning: number;
  operations: number;
  findings: SourceProposalFinding[];
  diff: ProposalDiffSummary;
  eventIds: string[];
}

/**
 * 计划修订提案输出：只搬运 replan propose 的摘要；不暴露裁决字段。
 *
 * addresses 是草案声明回应的信号 ref；phase / mode / landingPlanId 来自版本草案编译，
 * 只描述结构，不是批准或应用。
 */
export interface ProposeReplanOutput {
  /** 恒为 true：本工具只成案，不执行内嵌命令，也不批准 / 应用。 */
  proposalOnly: true;
  revision: number | null;
  dryRun: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  addresses: string[];
  draftId: string;
  phase: VersionDraftPhase;
  mode: VersionDraftProposalMode;
  landingPlanId: string | null;
  blocking: number;
  warning: number;
  commands: number;
  findings: VersionDraftProposalFinding[];
  diff: ProposalDiffSummary;
  eventIds: string[];
}

/** 起始提案输出：只搬运 compileInceptionProposal 的摘要；不暴露批准 / 应用字段。 */
export interface ProposeInceptionOutput {
  /** 恒为 true：本工具只成案，不执行内嵌命令，也不批准 / 应用。 */
  proposalOnly: true;
  dryRun: boolean;
  revision: number | null;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  commandCount: number;
  blocking: number;
  warning: number;
  findings: InceptionProposalFinding[];
  wiringDeferred: boolean;
  nextSteps: string[];
  diff: ProposalDiffSummary;
  eventIds: string[];
}

/** 最近一次代批的摘要：只搬运 delegation/v1 台账字段。 */
export interface DelegationContextApproval {
  proposalId: string;
  planId: string;
  grantCodes: DelegationGrantCode[];
  commandCount: number;
  commandSummary: string;
  approvedAt: string;
  applied: boolean;
}

/**
 * delegation-context/v1：MCP `delegation_context` 的只读输出。
 *
 * 授权码、上限、预算与代批历史来自 delegation/v1 台账（内部复用
 * delegation-policy/v1）；不可代批命令来自固定禁止集合。没有记录 / 撤销授权、
 * 批准或应用的字段或入口。
 */
export interface DelegationContextOutput {
  schemaVersion: typeof AGENT_TOOL_SCHEMA_VERSION;
  revision: number;
  policyId: string | null;
  revoked: boolean;
  grants: DelegationGrantCode[];
  grantViews: DelegationGrantView[];
  /** 单份提案的命令上限与累计批准上限；没有策略时为 null。 */
  limits: { maxCommands: number; maxApprovals: number } | null;
  /** 批准预算：已用 / 上限 / 剩余 / 是否用尽。 */
  budget: DelegationApprovalBudget | null;
  /** 最近的代批，最新在前；最多与台账固定上限一致。 */
  approvals: DelegationContextApproval[];
  approvalsTotal: number;
  approvalsTruncated: boolean;
  /** 明确不可代批的命令（人专属 / 不可逆 / 裁决 / 提案生命周期），固定排序。 */
  nonDelegableCommands: Command['type'][];
  summary: string;
}

/**
 * 构建 delegation_context 的只读投影：与 CLI `rdhub authority` 同源。
 *
 * 纯函数：不修改 state、不写事件、不改 revision；也不提供记录 / 撤销授权、
 * 批准或应用的入口。
 */
export function buildDelegationContext(state: ProjectState): DelegationContextOutput {
  const ledger = buildDelegationLedger(state, projectProposals(state));
  return {
    schemaVersion: AGENT_TOOL_SCHEMA_VERSION,
    revision: ledger.revision,
    policyId: ledger.policy?.policyId ?? null,
    revoked: ledger.revoked,
    grants: [...ledger.grants],
    grantViews: DELEGATION_GRANT_CODES.map((code) => ({
      code,
      granted: ledger.grants.includes(code),
      commands: delegationGrantCommandsOf(code),
    })),
    limits:
      ledger.policy === null
        ? null
        : {
            maxCommands: ledger.policy.maxCommands,
            maxApprovals: ledger.policy.maxApprovals,
          },
    budget:
      ledger.budget === null
        ? null
        : {
            used: ledger.budget.used,
            max: ledger.budget.max,
            remaining: ledger.budget.remaining,
            exhausted: ledger.budget.exhausted,
          },
    approvals: ledger.approvals.map((entry) => ({
      proposalId: entry.proposalId,
      planId: entry.planId,
      grantCodes: [...entry.grantCodes],
      commandCount: entry.commandCount,
      commandSummary: entry.commandSummary,
      approvedAt: entry.approvedAt,
      applied: entry.applied,
    })),
    approvalsTotal: ledger.approvalsTotal,
    approvalsTruncated: ledger.approvalsTruncated,
    nonDelegableCommands: [...DELEGATION_FORBIDDEN_COMMANDS].sort(),
    summary: ledger.summary,
  };
}

const GET_PROJECT_CONTEXT_NAME = 'get_project_context';
const NEXT_WORK_NAME = 'next_work';
const ITEM_BRIEF_NAME = 'item_brief';
const RECORD_PROGRESS_NAME = 'record_progress';
const RECORD_EVIDENCE_NAME = 'record_evidence';
const DECLARE_CONTRACT_NAME = 'declare_contract';
const ASK_INQUIRY_NAME = 'ask_inquiry';
const RECORD_CHANGE_NAME = 'record_change';
const CHECK_PLAN_NAME = 'check_plan';
const PROPOSE_PLAN_NAME = 'propose_plan';
const MEMORY_REVIEW_NAME = 'memory_review';
const PROPOSE_MEMORY_NAME = 'propose_memory';
const CHALLENGE_CONTEXT_NAME = 'challenge_context';
const PROPOSE_CHALLENGE_NAME = 'propose_challenge';
const VERIFICATION_CONTEXT_NAME = 'verification_context';
const PROPOSE_VERIFICATION_NAME = 'propose_verification';
const COVER_CONTEXT_NAME = 'cover_context';
const PROPOSE_COVER_NAME = 'propose_cover';
const PARALLEL_CONTEXT_NAME = 'parallel_context';
const PROPOSE_PARALLEL_NAME = 'propose_parallel';
const SHIFT_CONTEXT_NAME = 'shift_context';
const PROPOSE_SHIFT_NAME = 'propose_shift';
const SHIFT_REPORT_NAME = 'shift_report';
const SOURCE_CONTEXT_NAME = 'source_context';
const PROPOSE_SOURCE_NAME = 'propose_source';
const PLAN_REVIEW_NAME = 'plan_review';
const PROPOSE_REPLAN_NAME = 'propose_replan';
const INCEPTION_CONTEXT_NAME = 'inception_context';
const PROPOSE_INCEPTION_NAME = 'propose_inception';
const CASE_NARRATIVE_NAME = 'case_narrative';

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
        '读取事项开工包 brief/v1：按事项 id 或唯一名称解析，返回事实、验收、依赖、缺口与上下文；每条验收条件带 witness 摘要（绑定命令、最近同命令结果、过期原因、关闭命令，每条件固定上限并标注截断）。只读，不写库、不产生事件。',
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
    {
      name: DECLARE_CONTRACT_NAME,
      description:
        '声明事项回合契约：按事项 id 或唯一名称解析，验收条件按 id 或唯一描述解析并去重；只构造 record_work_contract 命令并经由命令层写入。声明不是完成，不改变事项状态、验收条件或任何门禁。',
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
            maxLength: WORK_CONTRACT_INTENT_MAX_LENGTH,
            description: '本回合打算做什么（去空白后 1~500 字）。',
          },
          criteria: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            minItems: 1,
            maxItems: WORK_CONTRACT_CRITERIA_LIMIT,
            description: '验收条件 id 或唯一描述（1~20 条，解析后去重）。',
          },
          stopConditions: {
            type: 'array',
            items: {
              type: 'string',
              minLength: 1,
              maxLength: WORK_CONTRACT_TEXT_MAX_LENGTH,
            },
            minItems: 1,
            maxItems: WORK_CONTRACT_STOP_LIMIT,
            description: '停止条件（1~5 条，每条去空白后 1~200 字）。',
          },
          assumptions: {
            type: 'array',
            items: {
              type: 'string',
              minLength: 1,
              maxLength: WORK_CONTRACT_TEXT_MAX_LENGTH,
            },
            maxItems: WORK_CONTRACT_ASSUMPTION_LIMIT,
            description: '假设（0~5 条，每条去空白后 1~200 字）。',
          },
          reason: {
            type: 'string',
            minLength: 1,
            maxLength: WORK_CONTRACT_REASON_MAX_LENGTH,
            description: '声明契约的原因（去空白后 1~2000 字）。',
          },
        },
        required: ['item', 'intent', 'criteria', 'stopConditions', 'reason'],
        additionalProperties: false,
      },
    },
    {
      name: ASK_INQUIRY_NAME,
      description:
        '提出待回答问询：给了事项时范围为该事项，否则为项目；选项支持字符串或 { label, tradeoff? }。只构造 record_inquiry 命令并经由命令层写入。问询不是门禁，不改变事项状态、验收条件或任何裁决，也不回答问询。',
      inputSchema: {
        type: 'object',
        properties: {
          item: {
            type: 'string',
            minLength: 1,
            description: '可选事项 id 或唯一名称；省略时范围为 project。',
          },
          question: {
            type: 'string',
            minLength: 1,
            maxLength: INQUIRY_QUESTION_MAX_LENGTH,
            description: '问题（去空白后 1~2000 字）。',
          },
          options: {
            type: 'array',
            minItems: 1,
            maxItems: INQUIRY_OPTION_LIMIT,
            items: {
              oneOf: [
                {
                  type: 'string',
                  minLength: 1,
                  maxLength: INQUIRY_OPTION_LABEL_MAX_LENGTH,
                },
                {
                  type: 'object',
                  properties: {
                    label: {
                      type: 'string',
                      minLength: 1,
                      maxLength: INQUIRY_OPTION_LABEL_MAX_LENGTH,
                    },
                    tradeoff: {
                      type: 'string',
                      minLength: 1,
                      maxLength: INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
                    },
                  },
                  required: ['label'],
                  additionalProperties: false,
                },
              ],
            },
            description: '1~5 条选项；标签去空白后唯一且 1~200 字，取舍 1~500 字。',
          },
          recommendationIndex: {
            type: 'integer',
            minimum: 0,
            description: '可选的 0 基建议下标，必须在选项范围内。',
          },
          blocking: {
            type: 'boolean',
            description: '是否标记为阻塞性提醒（默认 false）；问询不是门禁。',
          },
          reason: {
            type: 'string',
            minLength: 1,
            maxLength: INQUIRY_REASON_MAX_LENGTH,
            description: '提出问询的原因（去空白后 1~2000 字）。',
          },
        },
        required: ['question', 'options', 'reason'],
        additionalProperties: false,
      },
    },
    {
      name: RECORD_CHANGE_NAME,
      description:
        '记录事项改动事实：按事项 id 或唯一名称解析，只构造 record_change 命令并经由命令层写入；不改事项状态、进度、验收条件或证据。commit 与路径规范化由命令层负责。',
      inputSchema: {
        type: 'object',
        properties: {
          item: {
            type: 'string',
            minLength: 1,
            description: '事项 id 或唯一名称。',
          },
          commit: {
            type: 'string',
            minLength: 1,
            description: '提交 sha（原样交给命令层去空白、转小写并校验）。',
          },
          summary: {
            type: 'string',
            minLength: 1,
            description: '改动说明（交给命令层校验 1~2000 字）。',
          },
          files: {
            type: 'array',
            minItems: 1,
            maxItems: CHANGE_FILE_LIMIT,
            items: {
              type: 'object',
              properties: {
                path: {
                  type: 'string',
                  minLength: 1,
                  description: '文件路径（由命令层规范化并拒绝绝对路径与 ..）。',
                },
                status: {
                  type: 'string',
                  enum: ['added', 'modified', 'deleted', 'renamed'],
                },
                additions: { type: ['number', 'null'], minimum: 0 },
                deletions: { type: ['number', 'null'], minimum: 0 },
              },
              required: ['path'],
              additionalProperties: false,
            },
            description: `文件改动清单（1~${CHANGE_FILE_LIMIT} 条）。`,
          },
          totals: {
            type: 'object',
            properties: {
              files: { type: 'number', minimum: 0 },
              additions: { type: 'number', minimum: 0 },
              deletions: { type: 'number', minimum: 0 },
            },
            additionalProperties: false,
            description: '可选总计；由命令层校验并计算未知项。',
          },
        },
        required: ['item', 'commit', 'summary', 'files'],
        additionalProperties: false,
      },
    },
    {
      name: CHECK_PLAN_NAME,
      description:
        '只读审查计划：复用 checkPlan 检查命令序列并返回 blocking / warning / findings；不调用 dispatch，不落库。',
      inputSchema: {
        type: 'object',
        properties: {
          commands: {
            type: 'array',
            items: { type: 'object' },
            description: '待审查命令数组（允许为空或超限，由 checkPlan 报告 finding）。',
          },
          intent: {
            type: 'string',
            minLength: 1,
            description: '可选意图文本；提供时做意图覆盖审查。',
          },
          target: {
            type: 'string',
            minLength: 1,
            description: '可选目标（id 或唯一名称）；提供时做越界审查。',
          },
          expectedRevision: {
            type: 'integer',
            minimum: 0,
            description: '可选基线 revision；省略时 checkPlan 报告 baseline_missing warning。',
          },
        },
        required: ['commands'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_PLAN_NAME,
      description:
        '记录待批提案：先 checkPlan，有 blocking 时抛 PLAN_CHECK_BLOCKED 且不落库；否则预演取得 diff 摘要，构建完整 record_proposal 命令并经由命令层写入。只记录提案，不执行计划命令，批准与应用仍由人完成。',
      inputSchema: {
        type: 'object',
        properties: {
          commands: {
            type: 'array',
            minItems: 1,
            maxItems: PROPOSAL_COMMAND_LIMIT,
            items: { type: 'object' },
            description: `提案内嵌完整命令（1~${PROPOSAL_COMMAND_LIMIT} 条）。`,
          },
          reason: {
            type: 'string',
            minLength: 1,
            maxLength: 500,
            description: '提出提案的原因（去空白后 1~500 字）。',
          },
          proposalId: {
            type: 'string',
            minLength: 1,
            maxLength: 128,
            description: '提案唯一 id（去空白后 1~128 字；重复由命令层拒绝）。',
          },
          planId: {
            type: 'string',
            minLength: 1,
            maxLength: 128,
            description: '可选变更集 id；省略时等于 proposalId。',
          },
          intent: {
            type: 'string',
            minLength: 1,
            description: '可选提案意图（去空白后 1~2000 字）；只记录，不执行。',
          },
          expectedRevision: {
            type: 'integer',
            minimum: 0,
            description: '可选基线 revision；省略时取当前 revision。',
          },
        },
        required: ['commands', 'reason', 'proposalId'],
        additionalProperties: false,
      },
    },
    {
      name: MEMORY_REVIEW_NAME,
      description:
        '读取记忆复核 memory-review/v1：事件窗口、有效结论、开放假设、计数与截断、草案输出合同。只读，不写库、不产生事件。version 只过滤结论与假设，since 只过滤事件窗口。',
      inputSchema: {
        type: 'object',
        properties: {
          version: {
            type: 'string',
            minLength: 1,
            description: '聚焦版本（id 或唯一名称）；省略时不过滤。',
          },
          since: {
            type: 'integer',
            minimum: 0,
            description: '只看该 revision 之后的事件（不含 since 本身）；必须是 0..当前 revision。',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            description: '每节条目上限（正整数）；省略时使用 memory-review/v1 默认值。',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_MEMORY_NAME,
      description:
        '把记忆草案落成提案：复用 memory-draft/v1 结构与 eventId 引用校验及命令层预演，只构造并写入一条 record_proposal。不批准、不应用草案命令；批准与应用仍由人完成。',
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description:
              '记忆草案对象（memory-draft/v1：{ schemaVersion, reason, operations, proposalId?, planId?, baselineRevision?, intent? }）。',
          },
        },
        required: ['draft'],
        additionalProperties: false,
      },
    },
    {
      name: CHALLENGE_CONTEXT_NAME,
      description:
        '读取反证上下文 challenge-context/v1：按事项 id 或唯一名称解析，返回验收条件、现有覆盖状态、最近挑战、固定 hints 与 challenge-draft/v1 草案合同。只读，不写库、不产生事件，也不作为门禁。',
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
            description: '最近挑战条数上限（正整数）；省略时默认 10。',
          },
        },
        required: ['item'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_CHALLENGE_NAME,
      description:
        '把反证草案落成提案：复用 challenge-draft/v1 的结构、条件与证据归属校验及命令层逐条预演，只构造并写入一条 record_proposal（内嵌 record_challenge）。不批准、不应用，也不暴露任何裁决入口；批准与应用仍由人完成。',
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description: `反证草案对象（${CHALLENGE_DRAFT_SCHEMA_VERSION}：{ schemaVersion, item, reason, operations, proposalId?, planId?, baselineRevision?, intent? }，operations 最多 ${CHALLENGE_DRAFT_OPERATION_LIMIT} 条）。`,
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时只校验并返回摘要，不写入提案。',
          },
        },
        required: ['draft'],
        additionalProperties: false,
      },
    },
    {
      name: VERIFICATION_CONTEXT_NAME,
      description:
        '读取验证上下文 verification-context/v1：按事项 id 或唯一名称解析，返回主张基线、条件台账、已有尝试、可引用事实、上限、扁平 hints 与草案合同。只读，不写库、不产生事件、不改 revision，也不作为门禁；hints 恒为启发式。limit 只截断最近尝试与条件历史，不改事实与计数。',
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
            description: '最近尝试条数上限（正整数）；省略时默认 10。',
          },
        },
        required: ['item'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_VERIFICATION_NAME,
      description:
        `把验证草案落成提案：${VERIFICATION_DRAFT_SCHEMA_VERSION} 的结构、条件 / 证据引用与 baseRevision 由 core 校验，再复用命令层预演，只构造一条 record_proposal（内嵌 record_verification）并交给命令层写入。只写提案，不执行内嵌命令，不批准、不应用，也不暴露 record_verification 直接写入、resolve、批准或应用入口；批准与应用仍由人完成。dryRun 时只校验并返回摘要，不写入。`,
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description: `验证草案对象（${VERIFICATION_DRAFT_SCHEMA_VERSION}：{ schemaVersion, item, reason, intent?, baseRevision?, proposalId?, planId?, operations }，operations 最多 ${VERIFICATION_DRAFT_OPERATION_LIMIT} 条）。`,
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时只校验并返回摘要，不写入提案。',
          },
        },
        required: ['draft'],
        additionalProperties: false,
      },
    },
    {
      name: COVER_CONTEXT_NAME,
      description:
        '读取体验覆盖上下文 cover-context/v1：版本交付 / 预期、场景 → 目标 → 事项 → 条件 / 检查 → 观察的只读链路、缺口与启发式关闭建议、稳定事实索引（草案 refs 只能引用 facts[].ref）与 cover-draft/v1 草案合同。只读；与 CLI `rdhub cover context` 同源，只调用 buildCoverContext。不写库、不产生事件、不改 revision，也不进入任何门禁。场景不可用时显式报错，绝不返回空覆盖。limit 只截断各节并保留全量计数。',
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
            maximum: EXPERIENCE_COVER_LIMIT_MAX,
            description: `每节条数上限（1..${EXPERIENCE_COVER_LIMIT_MAX} 的整数）；省略时使用 experience-cover/v1 默认值。`,
          },
        },
        required: ['version'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_COVER_NAME,
      description:
        '把 cover-draft/v1 落成提案：结构 / 长度由 core 解析，基线、refs 与场景绑定对照同一 cover-context/v1 校验，再复用命令层 checkPlan / simulatePlan 预演，只构造一条 record_proposal（内嵌白名单 record_inquiry / record_experience / record_requirement）并交给命令层写入。只写提案，不执行内嵌命令，不批准、不应用，也不暴露批准 / 应用 / 场景写入 / 完成 / 裁决入口；批准与应用仍由人完成。场景不可用时显式报错，绝不按空场景校验。dryRun 时只校验并返回摘要，不写入。',
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description:
              '覆盖草案对象（cover-draft/v1：{ schemaVersion, version（或 versionId）, baseRevision, reason, intent?, proposalId?, planId?, operations }）。',
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时只校验并返回摘要，不写入提案。',
          },
        },
        required: ['draft'],
        additionalProperties: false,
      },
    },
    {
      name: PARALLEL_CONTEXT_NAME,
      description:
        '读取并行上下文 parallel-context/v1：版本、事项、波次、已声明路径、冲突、稳定事实 ref、计数与截断、边界与 parallel-draft/v1 合同。只读；与 CLI `rdhub parallel context` 同源，只调用 buildParallelContext。不写库、不产生事件、不改 revision，也不认领 / 交还 / 批准 / 应用 / 完成或裁决；认领仍由人执行 CLI。limit 只截断分节与事实并保留全量计数。',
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
            maximum: WORK_PARALLEL_LIMIT_MAX,
            description: `每节条数上限（1..${WORK_PARALLEL_LIMIT_MAX} 的整数）；省略时使用 parallel-context/v1 默认值。`,
          },
        },
        required: ['version'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_PARALLEL_NAME,
      description:
        `把 ${PARALLEL_DRAFT_SCHEMA_VERSION} 落成提案：结构 / 长度 / 操作白名单由 core 解析，版本归属、基线、refs 与事项引用对照同一 parallel-context/v1 校验，再复用命令层 checkPlan / simulatePlan 逐条预演，只构造一条 record_proposal（内嵌白名单 declare_item_paths / record_inquiry，最多 ${PARALLEL_DRAFT_OPERATION_LIMIT} 条）并交给命令层写入。只成案：不执行内嵌命令，不批准、不应用，也不暴露认领 / 交还 / 批准 / 应用 / 完成 / 裁决入口；认领与裁决仍由人执行 CLI。dryRun 时只校验并返回摘要，不写入。`,
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description: `并行草案对象（${PARALLEL_DRAFT_SCHEMA_VERSION}：{ schemaVersion, version, baseRevision, reason, intent?, proposalId?, planId?, operations }）。`,
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时只校验并返回摘要，不写入提案。',
          },
        },
        required: ['draft'],
        additionalProperties: false,
      },
    },
    {
      name: SHIFT_CONTEXT_NAME,
      description:
        '读取班次上下文 shift-context/v1：版本、波次、班次成员、验收门禁摘要、租约、开放回合、契约、稳定事实 ref、计数与截断、边界与 shift-draft/v1 合同。只读；与 CLI `rdhub shift context` 同源，只调用 buildShiftContext。不写库、不产生事件、不改 revision，也不认领 / 交还 / 批准 / 应用 / 完成或裁决；认领仍由人执行 CLI。',
      inputSchema: {
        type: 'object',
        properties: {
          version: {
            type: 'string',
            minLength: 1,
            description: '版本 id 或唯一名称。',
          },
          wave: {
            type: 'integer',
            minimum: 1,
            description: '波次（正整数）；省略时选第一个可开工波次。',
          },
        },
        required: ['version'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_SHIFT_NAME,
      description:
        `把 ${SHIFT_DRAFT_SCHEMA_VERSION} 落成提案：结构 / 长度 / 操作白名单由 core 解析，版本归属、波次、基线、refs 与事项引用对照同一 shift-context/v1 校验，再复用命令层 checkPlan / simulatePlan 逐条预演，只构造一条 record_proposal（内嵌白名单 claim_work / open_round / record_work_contract / record_inquiry，最多 ${SHIFT_DRAFT_OPERATION_LIMIT} 条）并交给命令层写入；提案 id 与变更集 id 都是班次 id。只成案：不执行内嵌命令，不批准、不应用，也不暴露认领 / 交还 / 批准 / 应用 / 完成 / 裁决入口；认领与裁决仍由人执行 CLI。dryRun 时只校验并返回摘要，不写入。`,
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description: `班次草案对象（${SHIFT_DRAFT_SCHEMA_VERSION}：{ schemaVersion, version, baseRevision, wave, operations }）。`,
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时只校验并返回摘要，不写入提案。',
          },
        },
        required: ['draft'],
        additionalProperties: false,
      },
    },
    {
      name: SHIFT_REPORT_NAME,
      description:
        '读取班次回执 shift-report/v1：按班次 id 或「版本 + 波次的最新已应用班次提案」定位，成员只来自该 planId 下的 work.claimed / round.opened（不从租约猜）；逐事项汇总回合窗口计数、未决项、契约偏差、验收状态、开放发现 / 问询、租约与班次之后的提案，并给固定 closeout（close_round / finish_round / continue / human_decision / blocked，只提示既有可逆命令）。只读；不写库、不关回合、不完成事项；报告是投影不是裁决，关闭回合不是完成事项。',
      inputSchema: {
        type: 'object',
        properties: {
          version: {
            type: 'string',
            minLength: 1,
            description: '版本 id 或唯一名称；给了 shiftId 时可省略。',
          },
          wave: {
            type: 'integer',
            minimum: 1,
            description: '波次（正整数）；省略时取该版本最新已应用班次。',
          },
          shiftId: {
            type: 'string',
            minLength: 1,
            description: '班次 id（提案 id / planId，形如 shift:<版本>:w<波次>:r<revision>）。',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: SHIFT_REPORT_LIMIT_MAX,
            description: `每节条数上限（1~${SHIFT_REPORT_LIMIT_MAX}）；省略时使用默认值。`,
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: SOURCE_CONTEXT_NAME,
      description:
        '读取来源上下文 source-context/v1：按版本 id 或唯一名称解析，返回来源原文与分块引用（sources[].chunks[].ref）、版本承诺 / 对账子句 / 目标与事项、现有论证、未答问询、稳定 facts[]、计数与截断、固定启发式提示与 source-draft/v1 草案合同。只读；与 CLI `rdhub source context` 同源，只调用 buildSourceContext。不写库、不产生事件、不改 revision；不批准、不应用，也不提供完成 / 取消 / 删除入口。limit 只截断各节并保留全量计数。',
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
            description: '每节条数上限（正整数）；省略时使用 source-context/v1 默认值。',
          },
        },
        required: ['version'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_SOURCE_NAME,
      description:
        `把 ${SOURCE_DRAFT_SCHEMA_VERSION} 落成提案：结构 / 长度 / 操作白名单由 core 解析，基线、sourceRefs（来源块）与 refs（facts[].ref）对照同一 source-context/v1 校验，再复用命令层 checkPlan / simulatePlan 预演，只构造一条 record_proposal（内嵌白名单 record_requirement，最多 ${SOURCE_DRAFT_OPERATION_LIMIT} 条）并交给命令层写入。只成案：不执行内嵌命令，不批准、不应用，也不提供完成 / 取消 / 删除入口；批准与应用仍由人完成。dryRun 时只校验并返回摘要，不写入。`,
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description: `来源草案对象（${SOURCE_DRAFT_SCHEMA_VERSION}：{ schemaVersion, version（或 versionId）, baseRevision, reason, intent?, proposalId?, planId?, operations }，operations 最多 ${SOURCE_DRAFT_OPERATION_LIMIT} 条）。`,
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时只校验并返回摘要，不写入提案。',
          },
        },
        required: ['draft'],
        additionalProperties: false,
      },
    },
    {
      name: PLAN_REVIEW_NAME,
      description:
        '读取计划体检 plan-review/v1：按版本 id 或唯一名称解析，五个固定阶段（source → promise → outcome → experience → delivery）只搬运既有投影信号，返回 counts / keptCounts / unknowns / 截断标记与固定边界声明。只读；与 CLI `rdhub plan review` 同源，只调用 buildPlanReview。不写库、不产生事件、不改 revision；不批准、不应用，也不提供完成 / 取消 / 删除 / 改状态入口。计划体检是注意力，不是门禁：不改变 ready / complete / work close / ship。limit 只截断各阶段动作并保留全量计数；MCP 不注入版本 Q&A。',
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
            description: '每阶段保留的动作数上限（正整数，上限由 plan-review/v1 校验）；省略时用默认值。',
          },
        },
        required: ['version'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_REPLAN_NAME,
      description:
        `把 ${REPLAN_DRAFT_SCHEMA_VERSION} 落成提案：信封 / addresses 长度与内层版本草案由 core 解析，addresses 必须命中同一 plan-review 信号 ref，基线、版本归属与命令缺口全部复用 buildReplanProposalCommand 的命令层校验，只构造一条 record_proposal（内嵌版本草案编译出的既有命令）并交给命令层写入。只成案：不执行内嵌命令，不批准、不应用，也不提供完成 / 取消 / 删除 / 改状态入口；批准与应用仍由人完成。dryRun 时只校验并返回摘要，不写入。`,
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description: `修订草案对象（${REPLAN_DRAFT_SCHEMA_VERSION}：{ schemaVersion?, baseRevision, reason, intent?, addresses, draft }；draft 是 version-draft/v1）。`,
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时只校验并返回摘要，不写入提案。',
          },
        },
        required: ['draft'],
        additionalProperties: false,
      },
    },
    {
      name: INCEPTION_CONTEXT_NAME,
      description:
        '读取起始上下文 inception-context/v1：版本、来源原文与分块引用、承诺子句、目标与事项、现有论证、未答问询、facts、计数与截断、固定规则、合法空草案骨架与 inception-draft/v1 合同。只读；与 CLI `rdhub inception context` 同源，只调用 buildInceptionContext。不写库、不产生事件、不改 revision；不批准、不应用，也不提供完成 / 取消 / 删除 / 改状态入口。source 只收紧来源与来源 fact；limit 沿用 source-context/v1 的每节上限并显式标注截断。',
      inputSchema: {
        type: 'object',
        properties: {
          version: {
            type: 'string',
            minLength: 1,
            description: '版本 id 或唯一名称。',
          },
          source: {
            type: 'string',
            minLength: 1,
            description: '可选：来源 id / source:<id> / 唯一标题；只收紧来源与来源 fact。',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            description: '每节条数上限（正整数）；省略时使用 source-context/v1 默认值。',
          },
        },
        required: ['version'],
        additionalProperties: false,
      },
    },
    {
      name: PROPOSE_INCEPTION_NAME,
      description:
        '把 inception-draft/v1 落成提案：信封 / 引用 / 内嵌版本草案由 core 的 compileInceptionProposal 校验，基线、版本归属与命令缺口全部复用命令层 checkPlan / simulatePlan，只构造一条 record_proposal（内嵌固定顺序的版本交付 / 预期 / 论证 / 问询 / 结构阶段命令）并交给命令层写入。只成案：不执行内嵌命令，不批准、不应用，也不提供完成 / 取消 / 删除 / 改状态入口；批准与应用仍由人完成。dryRun 时只校验并返回摘要，不写入。',
      inputSchema: {
        type: 'object',
        properties: {
          draft: {
            type: 'object',
            description:
              '起始草案对象（inception-draft/v1：{ schemaVersion, version, baseRevision, reason, intent?, delivery?, expectation?, requirements[], inquiries[], draft? }）。',
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时只校验并返回摘要，不写入提案。',
          },
        },
        required: ['draft'],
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

function boundedText(
  value: unknown,
  field: string,
  tool: string,
  maxLength: number,
): string {
  if (typeof value !== 'string') {
    throw new DomainError('INVALID_ARGUMENT', `${field} 必须是非空字符串`, { tool, field });
  }
  const text = value.trim();
  if (text.length === 0 || text.length > maxLength) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${field} 去空白后必须是 1~${maxLength} 字符`,
      { tool, field, length: text.length, limit: maxLength },
    );
  }
  return text;
}

function textList(
  value: unknown,
  field: string,
  tool: string,
  minCount: number,
  maxCount: number,
  maxLength: number,
): string[] {
  if (!Array.isArray(value)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 必须是字符串数组`, { tool, field });
  }
  if (value.length < minCount || value.length > maxCount) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${field} 必须是 ${minCount}~${maxCount} 条`,
      { tool, field, count: value.length, min: minCount, max: maxCount },
    );
  }
  return value.map((entry, index) =>
    boundedText(entry, `${field}[${index}]`, tool, maxLength),
  );
}

function resolveContractCriteria(
  item: ItemRecord,
  rawCriteria: unknown,
  tool: string,
): string[] {
  if (!Array.isArray(rawCriteria)) {
    throw new DomainError('INVALID_ARGUMENT', 'criteria 必须是字符串数组', {
      tool,
      field: 'criteria',
    });
  }
  const resolved: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of rawCriteria.entries()) {
    const field = `criteria[${index}]`;
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw new DomainError('INVALID_ARGUMENT', `${field} 必须是非空字符串`, {
        tool,
        field,
      });
    }
    const ref = entry.trim();
    const byId = item.criteria.find((criterion) => criterion.id === ref);
    let criterion = byId;
    if (criterion === undefined) {
      const byDescription = item.criteria.filter(
        (candidate) => candidate.description === ref,
      );
      if (byDescription.length > 1) {
        throw new DomainError(
          'DUPLICATE',
          `有 ${byDescription.length} 条验收条件描述为「${ref}」，请用条件 id 指定`,
          {
            tool,
            field,
            itemId: item.id,
            candidates: byDescription.map((candidate) => ({
              id: candidate.id,
              description: candidate.description,
            })),
          },
        );
      }
      if (byDescription.length === 0) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `验收条件不存在或不属于该事项：${ref}`,
          { tool, field, itemId: item.id, criterion: ref },
        );
      }
      criterion = byDescription[0] as (typeof item.criteria)[number];
    }
    if (seen.has(criterion.id)) continue;
    seen.add(criterion.id);
    resolved.push(criterion.id);
  }
  if (resolved.length < 1 || resolved.length > WORK_CONTRACT_CRITERIA_LIMIT) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `criteria 去重后必须是 1~${WORK_CONTRACT_CRITERIA_LIMIT} 条`,
      {
        tool,
        field: 'criteria',
        count: resolved.length,
        limit: WORK_CONTRACT_CRITERIA_LIMIT,
      },
    );
  }
  return resolved;
}

interface ParsedInquiryOption {
  label: string;
  tradeoff?: string;
}

function parseInquiryOptions(rawOptions: unknown, tool: string): ParsedInquiryOption[] {
  if (!Array.isArray(rawOptions)) {
    throw new DomainError('INVALID_ARGUMENT', 'options 必须是数组', {
      tool,
      field: 'options',
    });
  }
  if (rawOptions.length < 1 || rawOptions.length > INQUIRY_OPTION_LIMIT) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `options 必须是 1~${INQUIRY_OPTION_LIMIT} 条`,
      { tool, field: 'options', count: rawOptions.length, limit: INQUIRY_OPTION_LIMIT },
    );
  }
  const labels = new Set<string>();
  const options: ParsedInquiryOption[] = [];
  for (const [index, raw] of rawOptions.entries()) {
    const field = `options[${index}]`;
    let rawLabel: unknown;
    let rawTradeoff: unknown;
    if (typeof raw === 'string') {
      rawLabel = raw;
    } else if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        if (key !== 'label' && key !== 'tradeoff') {
          throw new DomainError('INVALID_ARGUMENT', `未知参数：${field}.${key}`, {
            tool,
            field: `${field}.${key}`,
          });
        }
      }
      rawLabel = record['label'];
      rawTradeoff = record['tradeoff'];
    } else {
      throw new DomainError('INVALID_ARGUMENT', `${field} 必须是字符串或选项对象`, {
        tool,
        field,
      });
    }

    const label = boundedText(
      rawLabel,
      `${field}.label`,
      tool,
      INQUIRY_OPTION_LABEL_MAX_LENGTH,
    );
    if (labels.has(label)) {
      throw new DomainError('DUPLICATE', `选项标签重复：${label}`, { tool, field, label });
    }
    labels.add(label);

    const option: ParsedInquiryOption = { label };
    if (rawTradeoff !== undefined) {
      option.tradeoff = boundedText(
        rawTradeoff,
        `${field}.tradeoff`,
        tool,
        INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
      );
    }
    options.push(option);
  }
  return options;
}

async function declareContract(
  backend: AgentToolBackend,
  input: unknown,
): Promise<DeclareContractOutput> {
  const tool = DECLARE_CONTRACT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(
    args,
    ['item', 'intent', 'criteria', 'stopConditions', 'assumptions', 'reason'],
    tool,
  );

  const itemRef = boundedText(args['item'], 'item', tool, Number.MAX_SAFE_INTEGER);
  const intent = boundedText(args['intent'], 'intent', tool, WORK_CONTRACT_INTENT_MAX_LENGTH);
  const rawCriteria = args['criteria'];
  if (!Array.isArray(rawCriteria) || rawCriteria.length < 1) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `criteria 必须是 1~${WORK_CONTRACT_CRITERIA_LIMIT} 条字符串数组`,
      { tool, field: 'criteria' },
    );
  }
  const stopConditions = textList(
    args['stopConditions'],
    'stopConditions',
    tool,
    1,
    WORK_CONTRACT_STOP_LIMIT,
    WORK_CONTRACT_TEXT_MAX_LENGTH,
  );
  const assumptions =
    args['assumptions'] === undefined
      ? undefined
      : textList(
          args['assumptions'],
          'assumptions',
          tool,
          0,
          WORK_CONTRACT_ASSUMPTION_LIMIT,
          WORK_CONTRACT_TEXT_MAX_LENGTH,
        );
  const reason = boundedText(args['reason'], 'reason', tool, WORK_CONTRACT_REASON_MAX_LENGTH);

  const state = await backend.getState();
  const item = resolveAgentItem(state, itemRef);
  const criteriaIds = resolveContractCriteria(item, rawCriteria, tool);
  const command: Command = {
    type: 'record_work_contract',
    itemId: item.id,
    criteriaIds,
    intent,
    stopConditions,
    ...(assumptions === undefined ? {} : { assumptions }),
    reason,
  };
  const result = await backend.dispatch(command);
  return {
    revision: result.revision,
    itemId: item.id,
    criteriaIds,
    eventIds: result.events.map((event) => event.eventId),
  };
}

async function askInquiry(
  backend: AgentToolBackend,
  input: unknown,
): Promise<AskInquiryOutput> {
  const tool = ASK_INQUIRY_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(
    args,
    ['item', 'question', 'options', 'recommendationIndex', 'blocking', 'reason'],
    tool,
  );

  let itemRef: string | undefined;
  if (args['item'] !== undefined) {
    itemRef = boundedText(args['item'], 'item', tool, Number.MAX_SAFE_INTEGER);
  }
  const question = boundedText(
    args['question'],
    'question',
    tool,
    INQUIRY_QUESTION_MAX_LENGTH,
  );
  const options = parseInquiryOptions(args['options'], tool);
  let recommendationIndex: number | undefined;
  if (args['recommendationIndex'] !== undefined) {
    const value = args['recommendationIndex'];
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value >= options.length
    ) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `recommendationIndex 必须是 0~${options.length - 1} 的整数`,
        { tool, field: 'recommendationIndex', optionCount: options.length },
      );
    }
    recommendationIndex = value;
  }
  const rawBlocking = args['blocking'];
  if (rawBlocking !== undefined && typeof rawBlocking !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'blocking 必须是布尔值', {
      tool,
      field: 'blocking',
    });
  }
  const blocking = rawBlocking === true;
  boundedText(args['reason'], 'reason', tool, INQUIRY_REASON_MAX_LENGTH);

  const state = await backend.getState();
  const item = itemRef === undefined ? undefined : resolveAgentItem(state, itemRef);
  const scope = item === undefined ? 'project' : 'item';
  const command: Command = {
    type: 'record_inquiry',
    scope,
    ...(item === undefined ? {} : { scopeId: item.id }),
    question,
    options,
    ...(recommendationIndex === undefined ? {} : { recommendationIndex }),
    blocking,
  };
  const result = await backend.dispatch(command);
  return {
    revision: result.revision,
    scope,
    ...(item === undefined ? {} : { scopeId: item.id }),
    eventIds: result.events.map((event) => event.eventId),
  };
}

function parseChangeFiles(value: unknown, tool: string): ChangeFileInput[] {
  if (!Array.isArray(value)) {
    throw new DomainError('INVALID_ARGUMENT', 'files 必须是数组', { tool, field: 'files' });
  }
  if (value.length < 1 || value.length > CHANGE_FILE_LIMIT) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `files 必须是 1~${CHANGE_FILE_LIMIT} 条`,
      { tool, field: 'files', count: value.length, limit: CHANGE_FILE_LIMIT },
    );
  }
  return value.map((entry, index) => {
    const field = `files[${index}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new DomainError('INVALID_ARGUMENT', `${field} 必须是对象`, { tool, field });
    }
    const record = entry as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== 'path' && key !== 'status' && key !== 'additions' && key !== 'deletions') {
        throw new DomainError('INVALID_ARGUMENT', `未知参数：${field}.${key}`, {
          tool,
          field: `${field}.${key}`,
        });
      }
    }
    const path = record['path'];
    if (typeof path !== 'string' || path.trim().length === 0) {
      throw new DomainError('INVALID_ARGUMENT', `${field}.path 必须是非空字符串`, {
        tool,
        field: `${field}.path`,
      });
    }
    const file: ChangeFileInput = { path };
    if (record['status'] !== undefined) {
      const status = record['status'];
      if (
        typeof status !== 'string' ||
        !(CHANGE_FILE_STATUSES as readonly string[]).includes(status)
      ) {
        throw new DomainError('INVALID_ARGUMENT', `${field}.status 非法`, {
          tool,
          field: `${field}.status`,
          status,
        });
      }
      file.status = status as ChangeFileInput['status'];
    }
    for (const key of ['additions', 'deletions'] as const) {
      if (record[key] === undefined) continue;
      const value = record[key];
      if (
        value !== null &&
        (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `${field}.${key} 必须是非负整数或 null`,
          { tool, field: `${field}.${key}`, value },
        );
      }
      file[key] = value;
    }
    return file;
  });
}

function parseChangeTotals(value: unknown, tool: string): ChangeTotals | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('INVALID_ARGUMENT', 'totals 必须是对象', { tool, field: 'totals' });
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'files' && key !== 'additions' && key !== 'deletions') {
      throw new DomainError('INVALID_ARGUMENT', `未知参数：totals.${key}`, {
        tool,
        field: `totals.${key}`,
      });
    }
  }
  const totals: ChangeTotals = {};
  for (const key of ['files', 'additions', 'deletions'] as const) {
    if (record[key] === undefined) continue;
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new DomainError('INVALID_ARGUMENT', `totals.${key} 必须是非负整数`, {
        tool,
        field: `totals.${key}`,
        value,
      });
    }
    totals[key] = value;
  }
  return totals;
}

function parseAgentCommands(value: unknown, tool: string): Command[] {
  if (!Array.isArray(value)) {
    throw new DomainError('INVALID_ARGUMENT', 'commands 必须是数组', {
      tool,
      field: 'commands',
    });
  }
  return value.map((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new DomainError('INVALID_ARGUMENT', `commands[${index}] 必须是对象`, {
        tool,
        field: `commands[${index}]`,
      });
    }
    if (typeof (entry as Record<string, unknown>)['type'] !== 'string') {
      throw new DomainError('INVALID_ARGUMENT', `commands[${index}].type 必须是字符串`, {
        tool,
        field: `commands[${index}].type`,
      });
    }
    return entry as Command;
  });
}

function agentSystemContext(backend: AgentToolBackend) {
  return createSystemContext({
    actor: { id: 'agent', type: 'agent' },
    clock: () => backend.now(),
  });
}

async function recordChange(
  backend: AgentToolBackend,
  input: unknown,
): Promise<RecordChangeOutput> {
  const tool = RECORD_CHANGE_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['item', 'commit', 'summary', 'files', 'totals'], tool);

  const itemRef = requireNonEmptyString(args['item'], 'item', tool);
  const commit = requireNonEmptyString(args['commit'], 'commit', tool);
  const summary = requireNonEmptyString(args['summary'], 'summary', tool);
  if (summary.trim().length > CHANGE_SUMMARY_LIMIT) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `summary 去空白后不能超过 ${CHANGE_SUMMARY_LIMIT} 字`,
      { tool, field: 'summary', length: summary.trim().length, limit: CHANGE_SUMMARY_LIMIT },
    );
  }
  const files = parseChangeFiles(args['files'], tool);
  const totals = parseChangeTotals(args['totals'], tool);

  const state = await backend.getState();
  const item = resolveAgentItem(state, itemRef);
  const command: Command = {
    type: 'record_change',
    itemId: item.id,
    commit,
    summary,
    files,
    ...(totals === undefined ? {} : { totals }),
  };
  const result = await backend.dispatch(command);
  const normalizedCommit = normalizeChangeCommit(commit);
  if (normalizedCommit === null) {
    throw new DomainError('INVARIANT_VIOLATION', `命令层接受了非法 commit：${commit}`, {
      tool,
      commit,
    });
  }
  return {
    revision: result.revision,
    itemId: item.id,
    commit: normalizedCommit,
    eventIds: result.events.map((event) => event.eventId),
  };
}

async function checkPlanTool(
  backend: AgentToolBackend,
  input: unknown,
): Promise<CheckPlanOutput> {
  const tool = CHECK_PLAN_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['commands', 'intent', 'target', 'expectedRevision'], tool);

  const commands = parseAgentCommands(args['commands'], tool);
  const intentText =
    args['intent'] === undefined
      ? undefined
      : requireNonEmptyString(args['intent'], 'intent', tool).trim();
  const target =
    args['target'] === undefined
      ? undefined
      : requireNonEmptyString(args['target'], 'target', tool).trim();
  const expectedRevision = optionalNonNegativeInteger(
    args['expectedRevision'],
    'expectedRevision',
    tool,
  );

  const state = await backend.getState();
  const intent =
    intentText === undefined
      ? undefined
      : buildIntakeContext(state, intentText, { generatedAt: backend.now() });
  const findings = checkPlan(state, commands, agentSystemContext(backend), {
    ...(target === undefined ? {} : { target }),
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
    ...(intent === undefined ? {} : { intent }),
  });
  const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
  return {
    commands: commands.length,
    blocking,
    warning: findings.length - blocking,
    findings,
  };
}

async function proposePlan(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposePlanOutput> {
  const tool = PROPOSE_PLAN_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(
    args,
    ['commands', 'reason', 'proposalId', 'planId', 'intent', 'expectedRevision'],
    tool,
  );
  const expectedRevision = optionalNonNegativeInteger(
    args['expectedRevision'],
    'expectedRevision',
    tool,
  );

  const state = await backend.getState();
  const built = buildRecordProposalCommand(
    state,
    {
      proposalId: args['proposalId'] as string,
      ...(args['planId'] === undefined ? {} : { planId: args['planId'] as string }),
      reason: args['reason'] as string,
      ...(args['intent'] === undefined ? {} : { intent: args['intent'] as string }),
      commands: args['commands'] as Command[],
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    },
    agentSystemContext(backend),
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

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    revision: result.revision,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/** 只读复核：复用 memory-review/v1，不 dispatch、不修改 state。 */
async function memoryReviewTool(
  backend: AgentToolBackend,
  input: unknown,
): Promise<MemoryReview> {
  const tool = MEMORY_REVIEW_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'since', 'limit'], tool);

  const version = args['version'];
  if (version !== undefined) requireNonEmptyString(version, 'version', tool);
  const since = optionalNonNegativeInteger(args['since'], 'since', tool);
  const limit = optionalPositiveInteger(args['limit'], 'limit', tool);

  const state = await backend.getState();
  return buildMemoryReview(state, {
    generatedAt: backend.now(),
    ...(version === undefined ? {} : { version: version as string }),
    ...(since === undefined ? {} : { since }),
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * 记忆提案：复用 memory-draft/v1 的结构 / 引用校验与命令层预演，
 * 只构造并 dispatch 一条 record_proposal；不批准、不应用。
 */
async function proposeMemory(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeMemoryOutput> {
  const tool = PROPOSE_MEMORY_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }

  const state = await backend.getState();
  const context = agentSystemContext(backend);
  const built = buildMemoryProposalCommand(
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
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    revision: result.revision,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    commands: built.commands.length,
    diff: built.diff,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/** 反证上下文：只读复用 challenge-context/v1，不写库、不产生事件。 */
async function challengeContextTool(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ChallengeContext> {
  const tool = CHALLENGE_CONTEXT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['item', 'limit'], tool);

  const itemRef = requireNonEmptyString(args['item'], 'item', tool);
  const limit = optionalPositiveInteger(args['limit'], 'limit', tool);

  const state = await backend.getState();
  return buildChallengeContext(state, itemRef, {
    generatedAt: backend.now(),
    ...(limit === undefined ? {} : { limit }),
  });
}

export interface BuildChallengeProposalInput {
  /** 草案 JSON；结构见 ChallengeDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface ChallengeProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标事项。 */
  itemId: string;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildChallengeProposalResult =
  | (ChallengeProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (ChallengeProposalSummary & { ok: false });

/**
 * 把 challenge-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构由 parseChallengeDraft 校验；
 * - 条件与证据归属由 assertChallengeDraftReferences 校验；
 * - 领域语义（事项 / 条件是否仍存在、基线是否过期…）由
 *   buildRecordProposalCommand 里的 checkPlan + simulatePlan 复用命令层校验；
 * - baselineRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildChallengeProposalCommand(
  state: ProjectState,
  input: BuildChallengeProposalInput,
  context: CommandContext,
): BuildChallengeProposalResult {
  const draft = parseChallengeDraft(input.draft);
  const item = resolveChallengeItem(state, draft.item);
  assertChallengeDraftReferences(state, item.id, draft);
  const commands = challengeDraftCommands(item.id, draft);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  const baselineRevision = draft.baselineRevision ?? state.project.revision;

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: baselineRevision,
    },
    context,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId: item.id,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    itemId: item.id,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    commands,
    diff: built.diff,
  };
}

/**
 * 反证提案：复用 challenge-draft/v1 的结构 / 引用校验与命令层逐条预演，
 * 只构造并 dispatch 一条 record_proposal；不批准、不应用。
 */
async function proposeChallenge(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeChallengeOutput> {
  const tool = PROPOSE_CHALLENGE_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft', 'dryRun'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', {
      tool,
      field: 'dryRun',
    });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = agentSystemContext(backend);
  const built = buildChallengeProposalCommand(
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
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  if (dryRun) {
    return {
      revision: null,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId: built.itemId,
      blocking: built.blocking,
      warning: built.warning,
      commands: built.commands.length,
      diff: built.diff,
      eventIds: [],
    };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    revision: result.revision,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    itemId: built.itemId,
    blocking: built.blocking,
    warning: built.warning,
    commands: built.commands.length,
    diff: built.diff,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/** 验证上下文：只读复用 verification-context/v1，不写库、不产生事件。 */
async function verificationContextTool(
  backend: AgentToolBackend,
  input: unknown,
): Promise<VerificationContext> {
  const tool = VERIFICATION_CONTEXT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['item', 'limit'], tool);

  const itemRef = requireNonEmptyString(args['item'], 'item', tool);
  const limit = optionalPositiveInteger(args['limit'], 'limit', tool);

  const state = await backend.getState();
  return buildVerificationContext(state, itemRef, {
    generatedAt: state.project.updatedAt,
    ...(limit === undefined ? {} : { limit }),
  });
}

export interface BuildVerificationProposalInput {
  /** 草案 JSON；结构见 VerificationDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface VerificationProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标事项。 */
  itemId: string;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildVerificationProposalResult =
  | (VerificationProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (VerificationProposalSummary & { ok: false });

/**
 * 把 verification-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构由 parseVerificationDraft 校验；
 * - 条件 / 证据归属与 baseRevision 由 assertVerificationDraft 校验；
 * - 领域语义（事项 / 条件是否仍存在、是否 review…）由
 *   buildRecordProposalCommand 里的 checkPlan + simulatePlan 复用命令层校验；
 * - baselineRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildVerificationProposalCommand(
  state: ProjectState,
  input: BuildVerificationProposalInput,
  context: CommandContext,
): BuildVerificationProposalResult {
  const draft = parseVerificationDraft(input.draft);
  const itemId = assertVerificationDraft(state, draft);
  const commands = verificationDraftCommands(itemId, draft);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      '缺少提案 id：草案 proposalId 或调用方生成的 proposalId',
    );
  }
  const planId = draft.planId ?? proposalId;
  const baselineRevision = draft.baseRevision ?? state.project.revision;

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: baselineRevision,
    },
    context,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    itemId,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    commands,
    diff: built.diff,
  };
}

/**
 * 验证提案：复用 verification-draft/v1 的结构 / 引用校验与命令层预演，
 * 只构造并 dispatch 一条 record_proposal；不批准、不应用。
 */
async function proposeVerification(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeVerificationOutput> {
  const tool = PROPOSE_VERIFICATION_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft', 'dryRun'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', {
      tool,
      field: 'dryRun',
    });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = agentSystemContext(backend);
  const built = buildVerificationProposalCommand(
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
      revision: null,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId: built.itemId,
      blocking: built.blocking,
      warning: built.warning,
      commands: built.commands.length,
      diff: built.diff,
      eventIds: [],
    };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    revision: result.revision,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    itemId: built.itemId,
    blocking: built.blocking,
    warning: built.warning,
    commands: built.commands.length,
    diff: built.diff,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 读取体验场景：后端不支持或响应不是数组时显式拒绝。
 *
 * 场景不可用不等于「没有场景」：绝不静默降级为空覆盖。
 */
async function experienceScenarios(
  backend: AgentToolBackend,
  tool: string,
): Promise<readonly ExperienceScenarioInput[]> {
  const read = backend.listExperienceScenarios;
  if (read === undefined) {
    throw new DomainError(
      'INVALID_CONFIG',
      '当前后端不提供体验场景：拒绝把不可用当作空覆盖',
      { tool, capability: 'experience_scenarios' },
    );
  }
  const scenarios = await read.call(backend);
  if (!Array.isArray(scenarios)) {
    throw new DomainError(
      'INVALID_CONFIG',
      '体验场景响应不是数组：拒绝当作空场景',
      { tool, capability: 'experience_scenarios' },
    );
  }
  return scenarios;
}

/** 覆盖上下文：只读复用 cover-context/v1，不写库、不产生事件。 */
async function coverContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<CoverContext> {
  const tool = COVER_CONTEXT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'limit'], tool);

  const version = requireNonEmptyString(args['version'], 'version', tool);
  const limit = optionalPositiveInteger(
    args['limit'],
    'limit',
    tool,
    EXPERIENCE_COVER_LIMIT_MAX,
  );

  const state = await backend.getState();
  const scenarios = await experienceScenarios(backend, tool);
  return buildCoverContext(state, version, scenarios, {
    generatedAt: state.project.updatedAt,
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * 覆盖提案：只构造并（可选）写入一条 record_proposal。
 *
 * 不执行内嵌命令，不批准、不应用；场景不可用时显式报错。
 */
async function proposeCover(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeCoverOutput> {
  const tool = PROPOSE_COVER_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft', 'dryRun'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', {
      tool,
      field: 'dryRun',
    });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const scenarios = await experienceScenarios(backend, tool);
  const context = agentSystemContext(backend);
  const built = buildCoverProposalCommand(
    state,
    { draft: args['draft'], proposalId: context.ids.next('proposal'), scenarios },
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
    proposalOnly: true as const,
    dryRun,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    blocking: built.blocking,
    warning: built.warning,
    operations: built.operationCount,
    findings: built.findings,
    diff: built.diff,
  };
  if (dryRun) {
    return { ...summary, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 并行上下文：只读复用 parallel-context/v1，不写库、不产生事件。
 *
 * 与 CLI `parallel context` 同一 core 函数与同一时间注入（project.updatedAt），
 * 保证 boundary 与截断字段同源；不提供认领 / 交还入口。
 */
async function parallelContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ParallelContext> {
  const tool = PARALLEL_CONTEXT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'limit'], tool);

  const version = requireNonEmptyString(args['version'], 'version', tool);
  const limit = optionalPositiveInteger(
    args['limit'],
    'limit',
    tool,
    WORK_PARALLEL_LIMIT_MAX,
  );

  const state = await backend.getState();
  return buildParallelContext(state, version, {
    generatedAt: state.project.updatedAt,
    now: state.project.updatedAt,
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * 并行提案：只构造并（可选）写入一条 record_proposal。
 *
 * 不执行内嵌命令，不认领、不交还、不批准、不应用、不裁决。
 */
async function proposeParallel(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeParallelOutput> {
  const tool = PROPOSE_PARALLEL_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft', 'dryRun'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', {
      tool,
      field: 'dryRun',
    });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = agentSystemContext(backend);
  const built = buildParallelProposalCommand(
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
    proposalOnly: true as const,
    dryRun,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    blocking: built.blocking,
    warning: built.warning,
    operations: built.operationCount,
    findings: built.findings,
    diff: built.diff,
  };
  if (dryRun) {
    return { ...summary, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 班次上下文：只读复用 shift-context/v1，不写库、不产生事件。
 *
 * 与 CLI `shift context` 同一 core 函数与同一时间注入（project.updatedAt），
 * 保证边界与截断字段同源；不提供认领 / 交还 / 批准 / 应用入口。
 */
async function shiftContextTool(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ShiftContext> {
  const tool = SHIFT_CONTEXT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'wave'], tool);

  const version = requireNonEmptyString(args['version'], 'version', tool);
  const wave = optionalPositiveInteger(args['wave'], 'wave', tool);

  const state = await backend.getState();
  return buildShiftContext(state, version, {
    generatedAt: state.project.updatedAt,
    now: state.project.updatedAt,
    ...(wave === undefined ? {} : { wave }),
  });
}

/**
 * 班次回执：只读复用 shift-report/v1，不写库、不关回合、不完成事项。
 *
 * 与 CLI `shift report` 同一 core 函数与同一时间注入（project.updatedAt），
 * 同一 state 重复读取稳定。
 */
async function shiftReportTool(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ShiftReport> {
  const tool = SHIFT_REPORT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'wave', 'shiftId', 'limit'], tool);

  const rawVersion = args['version'];
  const version =
    rawVersion === undefined ? undefined : requireNonEmptyString(rawVersion, 'version', tool);
  const wave = optionalPositiveInteger(args['wave'], 'wave', tool);
  const rawShiftId = args['shiftId'];
  const shiftId =
    rawShiftId === undefined ? undefined : requireNonEmptyString(rawShiftId, 'shiftId', tool);
  const limit = optionalPositiveInteger(args['limit'], 'limit', tool, SHIFT_REPORT_LIMIT_MAX);

  const state = await backend.getState();
  return buildShiftReport(state, {
    ...(version === undefined ? {} : { version }),
    ...(wave === undefined ? {} : { wave }),
    ...(shiftId === undefined ? {} : { id: shiftId }),
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * 班次提案：只构造并（可选）写入一条 record_proposal。
 *
 * 不执行内嵌命令，不认领、不交还、不批准、不应用、不裁决。
 */
async function proposeShift(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeShiftOutput> {
  const tool = PROPOSE_SHIFT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft', 'dryRun'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', {
      tool,
      field: 'dryRun',
    });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const built = buildShiftStartProposal(
    state,
    { draft: args['draft'] },
    agentSystemContext(backend),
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
        wave: built.wave,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const summary = {
    proposalOnly: true as const,
    dryRun,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    wave: built.wave,
    blocking: built.blocking,
    warning: built.warning,
    operations: built.operationCount,
    findings: built.findings,
    diff: built.diff,
  };
  if (dryRun) {
    return { ...summary, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/** 来源上下文：只读复用 source-context/v1，不写库、不产生事件。 */
async function sourceContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<SourceContext> {
  const tool = SOURCE_CONTEXT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'limit'], tool);

  const versionRef = requireNonEmptyString(args['version'], 'version', tool);
  const limit = optionalPositiveInteger(args['limit'], 'limit', tool);

  const state = await backend.getState();
  return buildSourceContext(state, versionRef, {
    generatedAt: state.project.updatedAt,
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * 来源提案：只构造并（可选）写入一条 record_proposal。
 *
 * 不执行内嵌命令，不批准、不应用，也不提供完成 / 取消 / 删除入口。
 */
async function proposeSource(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeSourceOutput> {
  const tool = PROPOSE_SOURCE_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft', 'dryRun'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', {
      tool,
      field: 'dryRun',
    });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = agentSystemContext(backend);
  const built = buildSourceProposalCommand(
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
        operationCount: built.operationCount,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const summary = {
    proposalOnly: true as const,
    dryRun,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    blocking: built.blocking,
    warning: built.warning,
    operations: built.operationCount,
    findings: built.findings,
    diff: built.diff,
  };
  if (dryRun) {
    return { ...summary, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 读取可选的体验场景：后端不提供时返回 undefined（core 按空场景投影），
 * 提供但不是数组时显式拒绝，绝不把坏响应当作空场景。
 */
async function optionalExperienceScenarios(
  backend: AgentToolBackend,
): Promise<readonly ExperienceScenarioInput[] | undefined> {
  const read = backend.listExperienceScenarios;
  if (read === undefined) return undefined;
  const scenarios = await read.call(backend);
  if (!Array.isArray(scenarios)) {
    throw new DomainError(
      'INVALID_CONFIG',
      '体验场景响应不是数组：拒绝当作空场景',
      { capability: 'experience_scenarios' },
    );
  }
  return scenarios;
}

/**
 * 计划体检：只读复用 plan-review/v1，不写库、不产生事件。
 *
 * 与 CLI `plan review` 同一 core 函数与同一时间注入（project.updatedAt）；
 * 不提供批准 / 应用 / 完成 / 取消 / 删除 / 改状态入口。
 */
async function planReviewTool(
  backend: AgentToolBackend,
  input: unknown,
): Promise<PlanReview> {
  const tool = PLAN_REVIEW_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'limit'], tool);

  const version = requireNonEmptyString(args['version'], 'version', tool);
  const limit = optionalPositiveInteger(args['limit'], 'limit', tool);

  const state = await backend.getState();
  const scenarios = await optionalExperienceScenarios(backend);
  return buildPlanReview(state, version, {
    generatedAt: state.project.updatedAt,
    ...(limit === undefined ? {} : { limit }),
    ...(scenarios === undefined ? {} : { scenarios }),
  });
}

/**
 * 修订提案：只构造并（可选）写入一条 record_proposal。
 *
 * 不执行内嵌命令，不批准、不应用，也不提供完成 / 取消 / 删除 / 改状态入口。
 */
async function proposeReplan(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeReplanOutput> {
  const tool = PROPOSE_REPLAN_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft', 'dryRun'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', {
      tool,
      field: 'dryRun',
    });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const scenarios = await optionalExperienceScenarios(backend);
  const context = agentSystemContext(backend);
  const built = buildReplanProposalCommand(
    state,
    {
      draft: args['draft'],
      proposalId: context.ids.next('proposal'),
      ...(scenarios === undefined ? {} : { scenarios }),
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
        versionId: built.versionId,
        draftId: built.draftId,
        phase: built.phase,
        mode: built.mode,
        landingPlanId: built.landingPlanId,
        blocking: built.blocking,
        warning: built.warning,
        findings: built.findings,
      },
    );
  }

  const summary = {
    proposalOnly: true as const,
    dryRun,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    addresses: [...built.addresses],
    draftId: built.draftId,
    phase: built.phase,
    mode: built.mode,
    landingPlanId: built.landingPlanId,
    blocking: built.blocking,
    warning: built.warning,
    commands: built.commandCount,
    findings: built.findings,
    diff: built.diff,
  };
  if (dryRun) {
    return { ...summary, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * 起始上下文：只读复用 inception-context/v1，不写库、不产生事件。
 *
 * 与 CLI `inception context` 同一 core 函数与同一时间注入（project.updatedAt），
 * 参数、截断与错误码不另起一套；不提供批准 / 应用 / 完成 / 取消 / 删除入口。
 */
async function inceptionContext(
  backend: AgentToolBackend,
  input: unknown,
): Promise<InceptionContext> {
  const tool = INCEPTION_CONTEXT_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['version', 'source', 'limit'], tool);

  const version = requireNonEmptyString(args['version'], 'version', tool);
  const source =
    args['source'] === undefined
      ? undefined
      : requireNonEmptyString(args['source'], 'source', tool);
  const limit = optionalPositiveInteger(args['limit'], 'limit', tool);

  const state = await backend.getState();
  return buildInceptionContext(state, version, {
    generatedAt: state.project.updatedAt,
    ...(source === undefined ? {} : { source }),
    ...(limit === undefined ? {} : { limit }),
  });
}

/**
 * 起始提案：复用 inception-draft/v1 的解析 / 引用校验与命令层预演，
 * 只构造并（可选）写入一条 record_proposal；不批准、不应用、不执行内嵌命令。
 */
async function proposeInception(
  backend: AgentToolBackend,
  input: unknown,
): Promise<ProposeInceptionOutput> {
  const tool = PROPOSE_INCEPTION_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['draft', 'dryRun'], tool);
  if (args['draft'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'draft 必填', { tool, field: 'draft' });
  }
  const rawDryRun = args['dryRun'];
  if (rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
    throw new DomainError('INVALID_ARGUMENT', 'dryRun 必须是布尔值', {
      tool,
      field: 'dryRun',
    });
  }
  const dryRun = rawDryRun === true;

  const state = await backend.getState();
  const context = agentSystemContext(backend);
  const built = compileInceptionProposal(state, args['draft'], {
    proposalId: context.ids.next('proposal'),
    context,
  });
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
        wiringDeferred: built.wiringDeferred,
        nextSteps: built.nextSteps,
      },
    );
  }
  if (built.command.type !== 'record_proposal') {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `起始提案只允许写一条 record_proposal：${built.command.type}`,
      { tool, type: built.command.type },
    );
  }

  const summary = {
    proposalOnly: true as const,
    dryRun,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: built.versionId,
    commandCount: built.commandCount,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    wiringDeferred: built.wiringDeferred,
    nextSteps: built.nextSteps,
    diff: built.diff,
  };
  if (dryRun) {
    return { ...summary, revision: null, eventIds: [] };
  }

  const result = await backend.dispatch(built.command, built.baselineRevision);
  return {
    ...summary,
    revision: result.revision,
    eventIds: result.events.map((event) => event.eventId),
  };
}

/**
 * case_narrative 的只读输出：顶层就是 case-narrative/v1 报告字段，
 * 另加案件定位与 revision；不包含任何裁决字段。
 */
export interface CaseNarrativeOutput extends CaseNarrativeReport {
  /** 校验时的项目 revision；只读，不随叙事改变。 */
  revision: number;
  /** 被校验案件的定位信息。 */
  case: {
    schemaVersion: Case['schemaVersion'];
    target: Case['target'];
    status: Case['status'];
  };
  /** 校验通过时恒为空；坏叙事的逐条拒绝在 DomainError.details.rejected。 */
  rejectedCites: CaseNarrativeRejectedCite[];
}

/**
 * 校验 Agent 写出的 case-narrative/v1：只读 getState，定位案件后交给
 * buildCaseNarrative。
 *
 * 与 next_case 同口径：target 优先（buildCase），否则 nextCase（version 可选）。
 * 纯投影：不 dispatch、不写事件、不改 revision，也不保存叙事；坏叙事整份拒绝。
 */
export async function caseNarrativeTool(
  backend: AgentToolBackend,
  input: unknown,
): Promise<CaseNarrativeOutput> {
  const tool = CASE_NARRATIVE_NAME;
  const args = asArgumentsObject(input, tool);
  assertKnownKeys(args, ['target', 'version', 'narrative'], tool);

  const target =
    args['target'] === undefined
      ? undefined
      : requireNonEmptyString(args['target'], 'target', tool);
  const version =
    args['version'] === undefined
      ? undefined
      : requireNonEmptyString(args['version'], 'version', tool);
  if (args['narrative'] === undefined) {
    throw new DomainError('INVALID_ARGUMENT', 'narrative 必填', { tool, field: 'narrative' });
  }

  const state = await backend.getState();
  const judgment =
    target !== undefined
      ? buildCase(state, target, { generatedAt: state.project.updatedAt })
      : nextCase(state, {
          generatedAt: state.project.updatedAt,
          ...(version === undefined ? {} : { version }),
        });

  const report = buildCaseNarrative(judgment, args['narrative']);
  return {
    ...report,
    revision: state.project.revision,
    case: {
      schemaVersion: judgment.schemaVersion,
      target: judgment.target,
      status: judgment.status,
    },
    rejectedCites: [],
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
    case DECLARE_CONTRACT_NAME:
      return declareContract(backend, input);
    case ASK_INQUIRY_NAME:
      return askInquiry(backend, input);
    case RECORD_CHANGE_NAME:
      return recordChange(backend, input);
    case CHECK_PLAN_NAME:
      return checkPlanTool(backend, input);
    case PROPOSE_PLAN_NAME:
      return proposePlan(backend, input);
    case MEMORY_REVIEW_NAME:
      return memoryReviewTool(backend, input);
    case PROPOSE_MEMORY_NAME:
      return proposeMemory(backend, input);
    case CHALLENGE_CONTEXT_NAME:
      return challengeContextTool(backend, input);
    case PROPOSE_CHALLENGE_NAME:
      return proposeChallenge(backend, input);
    case VERIFICATION_CONTEXT_NAME:
      return verificationContextTool(backend, input);
    case PROPOSE_VERIFICATION_NAME:
      return proposeVerification(backend, input);
    case COVER_CONTEXT_NAME:
      return coverContext(backend, input);
    case PROPOSE_COVER_NAME:
      return proposeCover(backend, input);
    case PARALLEL_CONTEXT_NAME:
      return parallelContext(backend, input);
    case PROPOSE_PARALLEL_NAME:
      return proposeParallel(backend, input);
    case SHIFT_CONTEXT_NAME:
      return shiftContextTool(backend, input);
    case SHIFT_REPORT_NAME:
      return shiftReportTool(backend, input);
    case PROPOSE_SHIFT_NAME:
      return proposeShift(backend, input);
    case SOURCE_CONTEXT_NAME:
      return sourceContext(backend, input);
    case PROPOSE_SOURCE_NAME:
      return proposeSource(backend, input);
    case PLAN_REVIEW_NAME:
      return planReviewTool(backend, input);
    case PROPOSE_REPLAN_NAME:
      return proposeReplan(backend, input);
    case INCEPTION_CONTEXT_NAME:
      return inceptionContext(backend, input);
    case PROPOSE_INCEPTION_NAME:
      return proposeInception(backend, input);
    case CASE_NARRATIVE_NAME:
      return caseNarrativeTool(backend, input);
    default:
      throw new DomainError('INVALID_ARGUMENT', `未知工具：${name}`, { tool: name });
  }
}
