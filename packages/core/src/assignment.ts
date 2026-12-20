/**
 * 作业单与结果回收：assignment/v1 + submission/v1。
 *
 * 薄切片，只做两件事：
 * - 作业单是只读投影：直接复用 brief / work / verify / capture 的既有投影，
 *   每节固定上限，避免变成第二个开工包；
 * - 提交只编译白名单里的既有命令，再统一交给 buildRecordProposalCommand
 *   的提案门禁（checkPlan + simulatePlan），不新增写入通道。
 *
 * 不修改 state、不产生事件；批准与应用仍由人通过 plan approve / plan apply 完成。
 */
import {
  buildCaptureContext,
  type CaptureContextHint,
} from './capture.js';
import type {
  BriefContextRecord,
  BriefCriterion,
  BriefDependencies,
  BriefEvidence,
  BriefGap,
  BriefInquiries,
  BriefNext,
  BriefPolicy,
  BriefVersionQa,
} from './brief.js';
import { CHECK_OUTPUT_LIMIT, type CriterionCheck } from './checks.js';
import type { Command } from './commands.js';
import type {
  CompletionPolicyOutcome,
  CompletionPolicySource,
  CompletionRequirementSource,
} from './completion-policy.js';
import {
  buildDelegationPolicy,
  type DelegationApprovalBudget,
  type DelegationGrantView,
} from './delegation.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { resolvePlanTarget, type PlanCheckFinding } from './plan.js';
import {
  PROPOSAL_COMMAND_LIMIT,
  buildRecordProposalCommand,
} from './proposal.js';
import type { ReviewIndependence } from './review.js';
import {
  projectRounds,
  summarizeRounds,
  unresolvedOfRound,
  type RoundSummary,
  type RoundUnresolved,
} from './round.js';
import type { CommandContext } from './runtime.js';
import type {
  AcceptanceResult,
  CompletionRequirementCode,
  DelegationGrantCode,
  LifecycleStatus,
  ProgressKind,
  ProjectState,
  ProposalDiffSummary,
} from './types.js';
import {
  VERIFICATION_ATTEMPT_MAX_LENGTH,
  VERIFICATION_EVIDENCE_LIMIT,
  VERIFICATION_REASON_MAX_LENGTH,
  buildVerificationContext,
  isVerificationMethod,
  isVerificationOutcome,
  verificationContextFacts,
  type VerificationContextFact,
  type VerificationContextHint,
  type VerificationHintCode,
  type VerificationMethod,
  type VerificationOutcome,
  type VerificationOutcomeCounts,
  type VerificationStatus,
} from './verification.js';
import {
  buildWorkEpisode,
  type WorkOpenQuestion,
  type WorkReviewWarning,
  type WorkVerdictId,
} from './work.js';

/** 作业单协议版本；字段一旦发布就向后兼容，只能新增。 */
export const ASSIGNMENT_SCHEMA_VERSION = 'assignment/v1' as const;

/** 提交协议版本。 */
export const SUBMISSION_SCHEMA_VERSION = 'submission/v1' as const;

/** 每节默认条数上限：作业单是摘要，不是又一个长列表。 */
export const ASSIGNMENT_SECTION_LIMIT = 5;

/** 单次提交最多多少条操作：与 record_proposal 内嵌命令上限一致。 */
export const SUBMISSION_OPERATION_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 单段文本默认上限；与命令层的 1–2000 字口径一致。 */
export const SUBMISSION_TEXT_LIMIT = 2000;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const SUBMISSION_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const SUBMISSION_INTENT_LIMIT = 2000;

/**
 * 提交允许的操作类型：固定顺序即文档顺序。
 *
 * 每一种都只映射到既有命令；不包含完成、取消、删除、状态流转或目标修改。
 */
export const SUBMISSION_OPERATION_TYPES = [
  'set_progress',
  'add_progress_record',
  'submit_evidence',
  'record_check',
  'record_verification',
] as const;

export type SubmissionOperationType = (typeof SUBMISSION_OPERATION_TYPES)[number];

/** 白名单操作 → 底层既有命令。 */
export const SUBMISSION_OPERATION_COMMANDS: Readonly<
  Record<SubmissionOperationType, Command['type']>
> = {
  set_progress: 'set_progress',
  add_progress_record: 'add_progress_record',
  submit_evidence: 'submit_evidence',
  record_check: 'record_check',
  record_verification: 'record_verification',
};

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

// ---------------------------------------------------------------------------
// assignment/v1：固定分节的只读投影
// ---------------------------------------------------------------------------

/** 一节固定上限的列表；total 是截断前的数量。 */
export interface AssignmentSection<T> {
  entries: T[];
  total: number;
  truncated: boolean;
}

function sectionOf<T>(entries: readonly T[], limit: number): AssignmentSection<T> {
  return {
    entries: entries.slice(0, limit),
    total: entries.length,
    truncated: entries.length > limit,
  };
}

/** 作业单的目标：身份、状态与派生进度。 */
export interface AssignmentTarget {
  id: string;
  name: string;
  type: string;
  status: LifecycleStatus;
  goal: string;
  /** 派生进度；未知保持 null。 */
  progress: number | null;
  /** 所属版本；不在版本下为 null。 */
  versionId: string | null;
}

/** 验证分节里的一条条件：只搬运上下文事实，不重新判定。 */
export interface AssignmentVerificationCriterion {
  criterionId: string;
  description: string | null;
  required: boolean | null;
  status: VerificationStatus;
  latest: {
    verificationId: string;
    method: VerificationMethod;
    outcome: VerificationOutcome;
    independence: ReviewIndependence;
    stale: boolean;
    recordedAt: string;
  } | null;
  counts: VerificationOutcomeCounts;
  hints: VerificationHintCode[];
}

/** 一种提交操作的字段合同。 */
export interface AssignmentOperationContract {
  type: SubmissionOperationType;
  /** 编译后的既有命令类型。 */
  command: Command['type'];
  required: readonly string[];
  optional: readonly string[];
}

/** 提交的固定上限；与命令层共用同一口径。 */
export interface AssignmentSubmissionLimits {
  operations: number;
  text: number;
  evidence: number;
  proposalReason: number;
  intent: number;
}

/** 作业单里的提交合同：可填写模板、白名单与后续步骤。 */
export interface AssignmentSubmissionContract {
  schemaVersion: typeof SUBMISSION_SCHEMA_VERSION;
  item: string;
  baseRevision: number;
  operations: AssignmentOperationContract[];
  limits: AssignmentSubmissionLimits;
  /** 可直接复制成 result.json 的骨架；operations 留空，由提交者填写。 */
  template: WorkSubmission;
  /** 固定顺序的下一步；只描述流程，不自动执行。 */
  steps: string[];
}

/** 作业单里的一条未满足策略项：原样搬运 completion-policy/v1 的现状。 */
export interface AssignmentPolicyUnmet {
  itemId: string;
  itemName: string;
  criterionId: string;
  criterionDescription: string;
  /** 现状来源的原始状态，不做二次语义判断。 */
  outcome: CompletionPolicyOutcome;
  /** 最新检查命令；没有检查时为 null。 */
  command: string | null;
  /** 固定关闭命令；来自策略投影，不在这里重写。 */
  closeHint: string;
  source: CompletionRequirementSource;
  factId: string | null;
  independence: ReviewIndependence | null;
  independenceBasis: 'actor_snapshot' | null;
}

/** 作业单里的单条策略要求：状态 / 关闭提示 / 未满足项（各自限量）。 */
export interface AssignmentPolicyRequirement {
  code: CompletionRequirementCode;
  source: CompletionRequirementSource;
  satisfied: boolean;
  /** 固定关闭提示；与策略投影逐字一致。 */
  closeHint: string;
  /** 本次检查的条目数。 */
  checked: number;
  unmet: AssignmentSection<AssignmentPolicyUnmet>;
}

/**
 * 作业单的 policy 分节：completion-policy/v1 的定长切片。
 *
 * 来源版本与逐条要求都来自同一投影；没有策略时 empty=true、source=null、
 * requirements 为空，不伪造要求。
 */
export interface AssignmentPolicy {
  /** 有效策略来源；没有策略时为 null。 */
  source: CompletionPolicySource | null;
  requirements: AssignmentSection<AssignmentPolicyRequirement>;
  satisfied: boolean;
  empty: boolean;
  /** 未满足总数（含展示省略）。 */
  unmetTotal: number;
}

/**
 * 作业单的 delegation 分节：本轮可用授权与剩余预算。
 *
 * 全部字段来自 delegation-policy/v1 投影（与 MCP `delegation_context`、
 * CLI `rdhub authority` 同一事件投影）；这里只按 limit 截断授权视图，
 * 不重新解析事件、不重算预算，也不提供任何写入入口。
 */
export interface AssignmentDelegation {
  /** 当前有效策略 id；没有策略时为 null。 */
  policyId: string | null;
  /** 最新策略是空授权（撤销）。 */
  revoked: boolean;
  /** 生效授权码，固定顺序。 */
  grants: DelegationGrantCode[];
  /** 全部固定授权码及各自覆盖的命令；按 limit 截断。 */
  grantViews: AssignmentSection<DelegationGrantView>;
  /** 单份提案的命令上限；没有策略时为 null。 */
  maxCommands: number | null;
  /** 批准预算：已用 / 上限 / 剩余 / 是否用尽；没有策略时为 null。 */
  budget: DelegationApprovalBudget | null;
  /** 人读结论；与 delegation-policy/v1 逐字一致。 */
  summary: string;
}

/**
 * 作业单的回合分节：当前开放回合、上一回合与遗留项。
 *
 * 只搬运 round/v1 的回合事实；没有回合数据时整个分节省略，旧消费方输出不变。
 */
export interface AssignmentRound {
  /** 当前开放回合；同一事项最多一个。 */
  open: RoundSummary | null;
  /** 上一回合（最近关闭）；没有为 null。 */
  previous: RoundSummary | null;
  /** 已关闭回合总数。 */
  closedTotal: number;
  /** 遗留项：未决问题与未确认 blocking 偏差；均按 limit 截断。 */
  unresolved: RoundUnresolved;
}

/** 作业单：brief / work / verify / capture 的定长切片 + 提交合同。 */
export interface WorkAssignment {
  schemaVersion: typeof ASSIGNMENT_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  target: AssignmentTarget;
  /** brief/v1 切片：验收、条件、缺口、依赖与下一步。 */
  brief: {
    acceptance: AcceptanceResult;
    criteria: AssignmentSection<BriefCriterion>;
    gaps: AssignmentSection<BriefGap>;
    dependencies: BriefDependencies;
    next: BriefNext;
  };
  /** work/v1 切片：裁决、审查、检查、待决问题与区间记录 / 证据。 */
  work: {
    verdict: WorkVerdictId;
    verdictReason: string;
    reviewWarnings: WorkReviewWarning[];
    readyToComplete: boolean;
    blockingReasons: AssignmentSection<string>;
    checks: AssignmentSection<CriterionCheck>;
    openQuestions: AssignmentSection<WorkOpenQuestion>;
    records: AssignmentSection<BriefContextRecord>;
    evidence: AssignmentSection<BriefEvidence>;
  };
  /** verification/v1 切片：条件状态、提示与可引用事实。 */
  verification: {
    criteria: AssignmentSection<AssignmentVerificationCriterion>;
    hints: AssignmentSection<VerificationContextHint>;
    facts: AssignmentSection<VerificationContextFact>;
  };
  /** capture/v1 切片：启发式提示与未答问询。 */
  capture: {
    hints: AssignmentSection<CaptureContextHint>;
    inquiries: AssignmentSection<BriefInquiries['entries'][number]>;
  };
  /** completion-policy/v1 切片：来源版本、逐条要求、现状、关闭提示与截断。 */
  policy: AssignmentPolicy;
  /** delegation-policy/v1 切片：本轮可用授权、上限与剩余预算。 */
  delegation: AssignmentDelegation;
  submission: AssignmentSubmissionContract;
  /** round/v1 切片：当前 / 上一回合与遗留项；没有任何回合时省略。 */
  round?: AssignmentRound;
}

export interface BuildWorkAssignmentOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
  /** 调用方读取并注入的版本 Q&A；只影响上下文，不改变门禁。 */
  versionQa?: readonly BriefVersionQa[];
  /** 每节条数上限；必须是正整数，默认 ASSIGNMENT_SECTION_LIMIT。 */
  limit?: number;
}

function acceptanceOf(acceptance: AcceptanceResult): AcceptanceResult {
  return {
    ...acceptance,
    reasons: [...acceptance.reasons],
    unmetRequiredCriteria: [...acceptance.unmetRequiredCriteria],
    incompleteChildren: [...acceptance.incompleteChildren],
  };
}

function dependenciesOf(dependencies: BriefDependencies, limit: number): BriefDependencies {
  return {
    blocked: dependencies.blocked,
    prerequisites: dependencies.prerequisites.slice(0, limit).map((entry) => ({ ...entry })),
    dependents: dependencies.dependents.slice(0, limit).map((entry) => ({ ...entry })),
    rootCauses: dependencies.rootCauses.slice(0, limit).map((entry) => ({ ...entry })),
  };
}

function nextOf(next: BriefNext, limit: number): BriefNext {
  return {
    primary: next.primary,
    allowed: next.allowed.slice(0, limit).map((action) => ({ ...action })),
    forbidden: next.forbidden.slice(0, limit).map((action) => ({ ...action })),
  };
}

/**
 * 策略分节：只切片同一 completion-policy/v1 投影，不重新评估。
 *
 * - requirements 按 limit 截断，total 保留截断前数量；
 * - 每条要求的 unmet 同样按 limit 截断，total 含投影自身的展示省略；
 * - 没有策略时 source=null、requirements 为空。
 */
function policyOf(policy: BriefPolicy, limit: number): AssignmentPolicy {
  const requirements: AssignmentPolicyRequirement[] = policy.requirements.map(
    (requirement) => {
      const total = requirement.unmet.length + requirement.omitted;
      const entries = requirement.unmet
        .slice(0, limit)
        .map((entry) => ({ ...entry }));
      return {
        code: requirement.code,
        source: requirement.source,
        satisfied: requirement.satisfied,
        closeHint: requirement.closeHint,
        checked: requirement.checked,
        unmet: {
          entries,
          total,
          truncated: total > entries.length,
        },
      };
    },
  );
  return {
    source: policy.source === null ? null : { ...policy.source },
    requirements: sectionOf(requirements, limit),
    satisfied: policy.satisfied,
    empty: policy.empty,
    unmetTotal: policy.unmetTotal,
  };
}

/**
 * 授权分节：只切片 delegation-policy/v1 投影，不重新解析事件或重算预算。
 * grantViews 按 limit 截断；授权码、上限、预算与摘要保持投影原值。
 */
function delegationOf(state: ProjectState, limit: number): AssignmentDelegation {
  const projection = buildDelegationPolicy(state);
  return {
    policyId: projection.policy?.policyId ?? null,
    revoked: projection.revoked,
    grants: [...projection.grants],
    grantViews: sectionOf(
      projection.grantViews.map((view) => ({ ...view, commands: [...view.commands] })),
      limit,
    ),
    maxCommands: projection.policy?.maxCommands ?? null,
    budget: projection.budget === null ? null : { ...projection.budget },
    summary: projection.summary,
  };
}

function verificationCriterionOf(
  criterion: ReturnType<typeof buildVerificationContext>['criteria'][number],
): AssignmentVerificationCriterion {
  const latest = criterion.latest;
  return {
    criterionId: criterion.criterionId,
    description: criterion.description,
    required: criterion.required,
    status: criterion.status,
    latest:
      latest === null
        ? null
        : {
            verificationId: latest.verificationId,
            method: latest.method,
            outcome: latest.outcome,
            independence: latest.independence,
            stale: latest.stale,
            recordedAt: latest.recordedAt,
          },
    counts: { ...criterion.counts },
    hints: [...criterion.hints],
  };
}

const SUBMISSION_OPERATION_FIELDS: Readonly<
  Record<SubmissionOperationType, { required: readonly string[]; optional: readonly string[] }>
> = {
  set_progress: { required: ['type', 'value'], optional: ['reason'] },
  add_progress_record: {
    required: ['type', 'kind', 'content'],
    optional: ['outcome', 'cognition', 'decisions'],
  },
  submit_evidence: { required: ['type', 'uri'], optional: ['description', 'criterionIds'] },
  record_check: {
    required: ['type', 'criterionId', 'command', 'exitCode'],
    optional: ['output', 'timedOut', 'durationMs'],
  },
  record_verification: {
    required: ['type', 'criterionId', 'method', 'outcome', 'attempt', 'reason'],
    optional: ['evidenceIds'],
  },
};

function submissionContractOf(
  state: ProjectState,
  itemId: string,
): AssignmentSubmissionContract {
  return {
    schemaVersion: SUBMISSION_SCHEMA_VERSION,
    item: itemId,
    baseRevision: state.project.revision,
    operations: SUBMISSION_OPERATION_TYPES.map((type) => ({
      type,
      command: SUBMISSION_OPERATION_COMMANDS[type],
      required: SUBMISSION_OPERATION_FIELDS[type].required,
      optional: SUBMISSION_OPERATION_FIELDS[type].optional,
    })),
    limits: {
      operations: SUBMISSION_OPERATION_LIMIT,
      text: SUBMISSION_TEXT_LIMIT,
      evidence: VERIFICATION_EVIDENCE_LIMIT,
      proposalReason: SUBMISSION_PROPOSAL_REASON_LIMIT,
      intent: SUBMISSION_INTENT_LIMIT,
    },
    template: {
      schemaVersion: SUBMISSION_SCHEMA_VERSION,
      item: itemId,
      reason: '待填写：本次提交解决了什么',
      baseRevision: state.project.revision,
      operations: [],
    },
    steps: [
      'rdhub work assign <事项> --json > assignment.json',
      '按 submission.template 填写 result.json：operations 至少 1 条',
      'rdhub work submit <事项> --from result.json --dry-run',
      'rdhub work submit <事项> --from result.json',
      'rdhub plan approve <提案 id>',
      'rdhub plan apply <提案 id>',
      'rdhub work <事项> 读回进度 / 证据 / 检查',
    ],
  };
}

/**
 * 生成作业单。
 *
 * 纯函数、只读：
 * - 事项解析与 work/v1 契约直接复用 buildWorkEpisode（内含 brief/v1）；
 * - 验证分节复用 verification-context/v1，捕获分节复用 capture-context/v1；
 * - 授权分节复用 delegation-policy/v1，只切片不重算；
 * - 每节固定排序并截断到 limit，不写回 state、不产生事件；
 * - generatedAt 由调用方注入，同一 revision 输出稳定。
 */
export function buildWorkAssignment(
  state: ProjectState,
  targetRef: string,
  options: BuildWorkAssignmentOptions,
): WorkAssignment {
  const limit = options.limit ?? ASSIGNMENT_SECTION_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalid(`limit 必须是正整数：${limit}`, { limit });
  }

  const episode = buildWorkEpisode(state, targetRef, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
    limit,
  });
  const itemId = episode.target.id;

  const verification = buildVerificationContext(state, itemId, {
    generatedAt: options.generatedAt,
    limit,
  });
  const capture = buildCaptureContext(state, itemId, {
    generatedAt: options.generatedAt,
    limit,
    memoryLimit: limit,
  });

  // 回合分节：只切片既有 round/v1 事实；没有回合时整个字段省略，保持旧输出。
  const rounds = projectRounds(state, itemId);
  const roundDigest = summarizeRounds(rounds);
  const round: AssignmentRound | undefined =
    rounds.length === 0
      ? undefined
      : {
          open: roundDigest.open[0] ?? null,
          previous: roundDigest.closed[0] ?? null,
          closedTotal: roundDigest.closed.length,
          unresolved: unresolvedOfRound(
            episode.openQuestions,
            episode.reconcile.deviations,
            limit,
          ),
        };

  return {
    schemaVersion: ASSIGNMENT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    target: {
      id: itemId,
      name: episode.target.name,
      type: episode.target.type,
      status: episode.target.status,
      goal: episode.contract.target.goal,
      progress: episode.outcome.progress,
      versionId: episode.outcome.versionId,
    },
    brief: {
      acceptance: acceptanceOf(episode.outcome.acceptance),
      criteria: sectionOf(
        episode.contract.criteria.map((criterion) => ({
          ...criterion,
          evidenceIds: [...criterion.evidenceIds],
          evidence: criterion.evidence.map((evidence) => ({
            ...evidence,
            criterionIds: [...evidence.criterionIds],
          })),
        })),
        limit,
      ),
      gaps: sectionOf(
        episode.contract.gaps.map((gap) => ({ ...gap })),
        limit,
      ),
      dependencies: dependenciesOf(episode.contract.dependencies, limit),
      next: nextOf(episode.contract.next, limit),
    },
    work: {
      verdict: episode.verdict.id,
      verdictReason: episode.verdict.reason,
      reviewWarnings: episode.verdict.reviewWarnings.map((warning) => ({ ...warning })),
      readyToComplete: episode.outcome.review.readyToComplete,
      blockingReasons: sectionOf(episode.outcome.review.blockingReasons, limit),
      checks: sectionOf(
        episode.outcome.review.checks.map((check) => ({ ...check })),
        limit,
      ),
      openQuestions: sectionOf(
        episode.openQuestions.map((question) => ({ ...question })),
        limit,
      ),
      records: sectionOf(
        episode.records.map((record) => ({ ...record })),
        limit,
      ),
      evidence: sectionOf(
        episode.evidence.map((evidence) => ({
          ...evidence,
          criterionIds: [...evidence.criterionIds],
        })),
        limit,
      ),
    },
    verification: {
      criteria: sectionOf(verification.criteria.map(verificationCriterionOf), limit),
      hints: sectionOf(
        verification.hints.map((hint) => ({ ...hint })),
        limit,
      ),
      facts: sectionOf(
        verification.facts.map((fact) => ({ ...fact, criterionIds: [...fact.criterionIds] })),
        limit,
      ),
    },
    capture: {
      hints: sectionOf(
        capture.hints.map((hint) => ({ ...hint, refs: [...hint.refs] })),
        limit,
      ),
      inquiries: sectionOf(
        capture.inquiries.entries.map((entry) => ({ ...entry })),
        limit,
      ),
    },
    policy: policyOf(episode.contract.policy, limit),
    delegation: delegationOf(state, limit),
    submission: submissionContractOf(state, itemId),
    ...(round === undefined ? {} : { round }),
  };
}

// ---------------------------------------------------------------------------
// submission/v1：结构校验
// ---------------------------------------------------------------------------

/** 一条提交操作：字段与底层命令一致，只是去掉 nodeId / itemId。 */
export type WorkSubmissionOperation =
  | {
      type: 'set_progress';
      /** 0~1；null 表示清除人工进度。 */
      value: number | null;
      reason?: string;
    }
  | {
      type: 'add_progress_record';
      kind: ProgressKind;
      content: string;
      outcome?: string;
      cognition?: string;
      decisions?: string;
    }
  | {
      type: 'submit_evidence';
      uri: string;
      description?: string;
      /** 必须是该事项的验收条件。 */
      criterionIds?: string[];
    }
  | {
      type: 'record_check';
      criterionId: string;
      command: string;
      exitCode: number;
      output?: string;
      timedOut?: boolean;
      durationMs?: number;
    }
  | {
      type: 'record_verification';
      criterionId: string;
      method: VerificationMethod;
      outcome: VerificationOutcome;
      attempt: string;
      reason: string;
      /** 必须是该事项当前证据 id。 */
      evidenceIds?: string[];
    };

/** 提交信封 + 操作列表；只描述提交什么，不描述领域规则。 */
export interface WorkSubmission {
  schemaVersion: typeof SUBMISSION_SCHEMA_VERSION;
  /** 事项 id 或唯一名称；与调用方目标同时存在时必须一致。 */
  item?: string;
  /** 提案原因，去空白后 1–500 字。 */
  reason: string;
  /** 可选提案意图，去空白后 1–2000 字。 */
  intent?: string;
  baseRevision?: number;
  proposalId?: string;
  planId?: string;
  operations: WorkSubmissionOperation[];
}

const SUBMISSION_FIELDS = [
  'schemaVersion',
  'item',
  'reason',
  'intent',
  'baseRevision',
  'proposalId',
  'planId',
  'operations',
] as const;

const SUBMISSION_ID_LIMIT = 128;
const SUBMISSION_EVIDENCE_LIMIT = VERIFICATION_EVIDENCE_LIMIT;
const SUBMISSION_PROGRESS_REASON_LIMIT = 500;
const SUBMISSION_CHECK_COMMAND_LIMIT = 2000;

function submissionRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertSubmissionFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw invalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function requiredSubmissionText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw invalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw invalid(`${field} 不能为空`, { field });
  }
  if (limit !== undefined && text.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

function optionalSubmissionText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredSubmissionText(record, key, field, limit);
}

function optionalSubmissionRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baseRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('baseRevision 必须是非负整数', { field: 'baseRevision', value });
  }
  return value;
}

function optionalSubmissionBoolean(
  record: Record<string, unknown>,
  key: string,
  field: string,
): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw invalid(`${field} 必须是布尔值`, { field });
  }
  return value;
}

function optionalSubmissionInteger(
  record: Record<string, unknown>,
  key: string,
  field: string,
  min: number,
): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw invalid(`${field} 必须是 >= ${min} 的整数`, { field, value });
  }
  return value;
}

function submissionStringArray(
  value: unknown,
  field: string,
  limit: number,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  if (value.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 项：${value.length}`, {
      field,
      count: value.length,
      limit,
    });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      throw invalid(`${field} 只能包含字符串`, { field });
    }
    const id = raw.trim();
    if (id.length === 0) {
      throw invalid(`${field} 不能包含空 id`, { field });
    }
    if (seen.has(id)) {
      throw new DomainError('DUPLICATE', `${field} 重复引用：${id}`, { field, id });
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function parseSubmissionOperation(value: unknown, index: number): WorkSubmissionOperation {
  const field = `operations[${index}]`;
  const record = submissionRecord(value, field);
  const rawType = record['type'];
  if (
    typeof rawType !== 'string' ||
    !(SUBMISSION_OPERATION_TYPES as readonly string[]).includes(rawType)
  ) {
    throw invalid(
      `${field}.type 非法：${String(rawType)}（只支持 ${SUBMISSION_OPERATION_TYPES.join(' / ')}）`,
      { field, type: rawType },
    );
  }
  const type = rawType as SubmissionOperationType;
  const contract = SUBMISSION_OPERATION_FIELDS[type];
  assertSubmissionFields(record, ['type', ...contract.required.slice(1), ...contract.optional], field);

  switch (type) {
    case 'set_progress': {
      const rawValue = record['value'];
      if (rawValue === undefined) {
        throw invalid(`${field}.value 必填：0~1 的数字或 null`, { field });
      }
      if (
        rawValue !== null &&
        (typeof rawValue !== 'number' ||
          !Number.isFinite(rawValue) ||
          rawValue < 0 ||
          rawValue > 1)
      ) {
        throw invalid(`${field}.value 必须是 0~1 的数字或 null`, { field, value: rawValue });
      }
      const reason = optionalSubmissionText(
        record,
        'reason',
        `${field}.reason`,
        SUBMISSION_PROGRESS_REASON_LIMIT,
      );
      return {
        type,
        value: rawValue,
        ...(reason === undefined ? {} : { reason }),
      };
    }
    case 'add_progress_record': {
      const kind = record['kind'];
      if (kind !== 'implementation' && kind !== 'exploration') {
        throw invalid(`${field}.kind 非法：${String(kind)}（可选 implementation / exploration）`, {
          field,
          kind,
        });
      }
      const content = requiredSubmissionText(
        record,
        'content',
        `${field}.content`,
        SUBMISSION_TEXT_LIMIT,
      );
      const outcome = optionalSubmissionText(
        record,
        'outcome',
        `${field}.outcome`,
        SUBMISSION_TEXT_LIMIT,
      );
      const cognition = optionalSubmissionText(
        record,
        'cognition',
        `${field}.cognition`,
        SUBMISSION_TEXT_LIMIT,
      );
      const decisions = optionalSubmissionText(
        record,
        'decisions',
        `${field}.decisions`,
        SUBMISSION_TEXT_LIMIT,
      );
      return {
        type,
        kind,
        content,
        ...(outcome === undefined ? {} : { outcome }),
        ...(cognition === undefined ? {} : { cognition }),
        ...(decisions === undefined ? {} : { decisions }),
      };
    }
    case 'submit_evidence': {
      const uri = requiredSubmissionText(record, 'uri', `${field}.uri`, SUBMISSION_TEXT_LIMIT);
      const description = optionalSubmissionText(
        record,
        'description',
        `${field}.description`,
        SUBMISSION_TEXT_LIMIT,
      );
      const criterionIds = submissionStringArray(
        record['criterionIds'],
        `${field}.criterionIds`,
        PROPOSAL_COMMAND_LIMIT,
      );
      return {
        type,
        uri,
        ...(description === undefined ? {} : { description }),
        ...(criterionIds === undefined ? {} : { criterionIds }),
      };
    }
    case 'record_check': {
      const criterionId = requiredSubmissionText(
        record,
        'criterionId',
        `${field}.criterionId`,
      );
      const command = requiredSubmissionText(
        record,
        'command',
        `${field}.command`,
        SUBMISSION_CHECK_COMMAND_LIMIT,
      );
      const exitCode = record['exitCode'];
      if (typeof exitCode !== 'number' || !Number.isInteger(exitCode)) {
        throw invalid(`${field}.exitCode 必须是整数`, { field, exitCode });
      }
      const output = optionalSubmissionText(
        record,
        'output',
        `${field}.output`,
        CHECK_OUTPUT_LIMIT,
      );
      const timedOut = optionalSubmissionBoolean(record, 'timedOut', `${field}.timedOut`);
      const durationMs = optionalSubmissionInteger(
        record,
        'durationMs',
        `${field}.durationMs`,
        0,
      );
      return {
        type,
        criterionId,
        command,
        exitCode,
        ...(output === undefined ? {} : { output }),
        ...(timedOut === undefined ? {} : { timedOut }),
        ...(durationMs === undefined ? {} : { durationMs }),
      };
    }
    case 'record_verification': {
      const criterionId = requiredSubmissionText(
        record,
        'criterionId',
        `${field}.criterionId`,
      );
      const method = record['method'];
      if (!isVerificationMethod(method)) {
        throw invalid(`${field}.method 非法：${String(method)}`, { field, method });
      }
      const outcome = record['outcome'];
      if (!isVerificationOutcome(outcome)) {
        throw invalid(`${field}.outcome 非法：${String(outcome)}`, { field, outcome });
      }
      const attempt = requiredSubmissionText(
        record,
        'attempt',
        `${field}.attempt`,
        VERIFICATION_ATTEMPT_MAX_LENGTH,
      );
      const reason = requiredSubmissionText(
        record,
        'reason',
        `${field}.reason`,
        VERIFICATION_REASON_MAX_LENGTH,
      );
      const evidenceIds = submissionStringArray(
        record['evidenceIds'],
        `${field}.evidenceIds`,
        SUBMISSION_EVIDENCE_LIMIT,
      );
      return {
        type,
        criterionId,
        method,
        outcome,
        attempt,
        reason,
        ...(evidenceIds === undefined ? {} : { evidenceIds }),
      };
    }
  }
}

/** 一条操作占用的槽位：同一提交内同一个 key 只能出现一次。 */
export interface SubmissionSlot {
  /** 稳定槽位键，进入错误 details。 */
  key: string;
  /** 人读标签，进入错误信息。 */
  label: string;
}

/**
 * 一条操作占用的槽位；null 表示天然可重复的事实。
 *
 * 只把「同一位置写两次」当作重复，与 verify propose「同一验收条件最多一条操作」
 * 的既有口径一致：
 * - 进度只有一个值，第二次写入必然覆盖第一次；
 * - 同一证据 uri 重复提交只会产生两条无法区分的事实；
 * - 同一条件的检查 / 验证在同一提案里重复，结论会互相覆盖。
 * 推进记录是追加型事实，允许多条。
 */
export function submissionSlot(operation: WorkSubmissionOperation): SubmissionSlot | null {
  switch (operation.type) {
    case 'set_progress':
      return { key: 'progress', label: '进度' };
    case 'add_progress_record':
      return null;
    case 'submit_evidence':
      return { key: `evidence:${operation.uri}`, label: `证据 ${operation.uri}` };
    case 'record_check':
      return { key: `check:${operation.criterionId}`, label: `检查 ${operation.criterionId}` };
    case 'record_verification':
      return {
        key: `verification:${operation.criterionId}`,
        label: `验证 ${operation.criterionId}`,
      };
  }
}

/** 重复槽位固定报 DUPLICATE；details 带槽位 key、首次与重复下标。 */
export function assertSubmissionSlots(operations: readonly WorkSubmissionOperation[]): void {
  const first = new Map<string, number>();
  operations.forEach((operation, index) => {
    const slot = submissionSlot(operation);
    if (slot === null) return;
    const previous = first.get(slot.key);
    if (previous !== undefined) {
      throw new DomainError(
        'DUPLICATE',
        `提交槽位重复：${slot.label}（第 ${previous + 1} 与第 ${index + 1} 条）`,
        { field: `operations[${index}]`, slot: slot.key, firstIndex: previous, index },
      );
    }
    first.set(slot.key, index);
  });
}

/**
 * 解析 submission/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 上限 / 槽位重复校验；事项、条件与证据归属需要 state，
 * 见 assertSubmissionReferences；其余领域语义交给命令层提案门禁。
 */
export function parseWorkSubmission(value: unknown): WorkSubmission {
  const record = submissionRecord(value, '提交');
  assertSubmissionFields(record, SUBMISSION_FIELDS, '提交');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== SUBMISSION_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${SUBMISSION_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const item = optionalSubmissionText(record, 'item', 'item', SUBMISSION_ID_LIMIT);
  const reason = requiredSubmissionText(
    record,
    'reason',
    'reason',
    SUBMISSION_PROPOSAL_REASON_LIMIT,
  );
  const intent = optionalSubmissionText(record, 'intent', 'intent', SUBMISSION_INTENT_LIMIT);
  const baseRevision = optionalSubmissionRevision(record);
  const proposalId = optionalSubmissionText(
    record,
    'proposalId',
    'proposalId',
    SUBMISSION_ID_LIMIT,
  );
  const planId = optionalSubmissionText(record, 'planId', 'planId', SUBMISSION_ID_LIMIT);

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw invalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw invalid('operations 不能为空：至少 1 条操作', { field: 'operations' });
  }
  if (rawOperations.length > SUBMISSION_OPERATION_LIMIT) {
    throw invalid(
      `operations 不能超过 ${SUBMISSION_OPERATION_LIMIT} 条：${rawOperations.length}`,
      { field: 'operations', count: rawOperations.length, limit: SUBMISSION_OPERATION_LIMIT },
    );
  }

  const operations = rawOperations.map(parseSubmissionOperation);
  assertSubmissionSlots(operations);

  return {
    schemaVersion: SUBMISSION_SCHEMA_VERSION,
    ...(item === undefined ? {} : { item }),
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(baseRevision === undefined ? {} : { baseRevision }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    operations,
  };
}

// ---------------------------------------------------------------------------
// submission/v1 → 既有命令
// ---------------------------------------------------------------------------

/** 提交 → 命令：只做字段搬运与 nodeId / itemId 补全，不执行、不判领域规则。 */
export function submissionCommands(itemId: string, submission: WorkSubmission): Command[] {
  return submission.operations.map((operation): Command => {
    switch (operation.type) {
      case 'set_progress':
        return {
          type: 'set_progress',
          nodeId: itemId,
          value: operation.value,
          ...(operation.reason === undefined ? {} : { reason: operation.reason }),
        };
      case 'add_progress_record':
        return {
          type: 'add_progress_record',
          nodeId: itemId,
          kind: operation.kind,
          content: operation.content,
          ...(operation.outcome === undefined ? {} : { outcome: operation.outcome }),
          ...(operation.cognition === undefined ? {} : { cognition: operation.cognition }),
          ...(operation.decisions === undefined ? {} : { decisions: operation.decisions }),
        };
      case 'submit_evidence':
        return {
          type: 'submit_evidence',
          nodeId: itemId,
          uri: operation.uri,
          ...(operation.description === undefined ? {} : { description: operation.description }),
          ...(operation.criterionIds === undefined
            ? {}
            : { criterionIds: [...operation.criterionIds] }),
        };
      case 'record_check':
        return {
          type: 'record_check',
          nodeId: itemId,
          criterionId: operation.criterionId,
          command: operation.command,
          exitCode: operation.exitCode,
          ...(operation.output === undefined ? {} : { output: operation.output }),
          ...(operation.timedOut === undefined ? {} : { timedOut: operation.timedOut }),
          ...(operation.durationMs === undefined ? {} : { durationMs: operation.durationMs }),
        };
      case 'record_verification':
        return {
          type: 'record_verification',
          itemId,
          criterionId: operation.criterionId,
          method: operation.method,
          outcome: operation.outcome,
          attempt: operation.attempt,
          reason: operation.reason,
          ...(operation.evidenceIds === undefined
            ? {}
            : { evidenceIds: [...operation.evidenceIds] }),
        };
    }
  });
}

/**
 * 校验提交里需要 state 的引用：
 * - 事项必须存在且未删除；
 * - submit_evidence 的 criterionIds、record_check / record_verification 的 criterionId
 *   必须属于该事项；
 * - record_verification 的 evidenceIds 必须是该事项当前证据。
 *
 * 只检查归属，不判断条件语义；不修改 state。
 */
export function assertSubmissionReferences(
  state: ProjectState,
  itemId: string,
  submission: WorkSubmission,
): void {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }
  const criterionIds = new Set(item.criteria.map((criterion) => criterion.id));
  const evidenceIds = new Set(verificationContextFacts(state, item).map((fact) => fact.ref));

  submission.operations.forEach((operation, index) => {
    const field = `operations[${index}]`;
    if (operation.type === 'submit_evidence') {
      for (const criterionId of operation.criterionIds ?? []) {
        if (!criterionIds.has(criterionId)) {
          throw new DomainError(
            'NODE_NOT_FOUND',
            `验收条件不属于该事项：${criterionId}（事项 ${itemId}）`,
            { itemId, criterionId, field },
          );
        }
      }
    }
    if (operation.type === 'record_check' || operation.type === 'record_verification') {
      if (!criterionIds.has(operation.criterionId)) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `验收条件不属于该事项：${operation.criterionId}（事项 ${itemId}）`,
          { itemId, criterionId: operation.criterionId, field },
        );
      }
    }
    if (operation.type === 'record_verification') {
      for (const evidenceId of operation.evidenceIds ?? []) {
        if (!evidenceIds.has(evidenceId)) {
          throw new DomainError(
            'NODE_NOT_FOUND',
            `证据不属于该事项：${evidenceId}（事项 ${itemId}）`,
            { itemId, evidenceId, field },
          );
        }
      }
    }
  });
}

/**
 * 按作业单校验提交：槽位白名单、基线、上限与重复。
 *
 * - 操作类型必须出现在 assignment.submission.operations；
 * - baseRevision 与作业单 revision 不一致固定报 VERSION_CONFLICT；
 * - 条数与文本不超作业单声明的上限；
 * - 同一槽位不重复。
 *
 * 条件 / 证据归属需要完整 state，由 assertSubmissionReferences 校验；
 * 作业单分节会按 limit 截断，因此不拿截断后的列表当引用全集。
 * change id 不是 submission/v1 的字段：改动归属仍由命令层其它入口负责。
 */
export function assertSubmissionAgainstAssignment(
  assignment: WorkAssignment,
  submission: WorkSubmission,
): void {
  const slots = new Set(assignment.submission.operations.map((entry) => entry.type));
  submission.operations.forEach((operation, index) => {
    if (!slots.has(operation.type)) {
      throw invalid(
        `operations[${index}].type 不在作业单槽位内：${operation.type}（可用：${[...slots].join(' / ')}）`,
        { field: `operations[${index}]`, type: operation.type, allowed: [...slots] },
      );
    }
  });

  if (submission.baseRevision !== undefined && submission.baseRevision !== assignment.revision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `提交 baseRevision ${submission.baseRevision} 已过期：作业单 revision ${assignment.revision}`,
      {
        code: 'baseline_stale',
        field: 'baseRevision',
        baseRevision: submission.baseRevision,
        currentRevision: assignment.revision,
        itemId: assignment.target.id,
      },
    );
  }

  const limits = assignment.submission.limits;
  if (submission.operations.length > limits.operations) {
    throw invalid(
      `operations 不能超过 ${limits.operations} 条：${submission.operations.length}`,
      {
        field: 'operations',
        count: submission.operations.length,
        limit: limits.operations,
      },
    );
  }
  if (submission.reason.length > limits.proposalReason) {
    throw invalid(`reason 不能超过 ${limits.proposalReason} 字：${submission.reason.length}`, {
      field: 'reason',
      length: submission.reason.length,
      limit: limits.proposalReason,
    });
  }
  if (submission.intent !== undefined && submission.intent.length > limits.intent) {
    throw invalid(`intent 不能超过 ${limits.intent} 字：${submission.intent.length}`, {
      field: 'intent',
      length: submission.intent.length,
      limit: limits.intent,
    });
  }
  submission.operations.forEach((operation, index) => {
    if (
      operation.type === 'record_verification' &&
      (operation.evidenceIds?.length ?? 0) > limits.evidence
    ) {
      throw invalid(
        `operations[${index}].evidenceIds 不能超过 ${limits.evidence} 项：${operation.evidenceIds!.length}`,
        {
          field: `operations[${index}].evidenceIds`,
          count: operation.evidenceIds!.length,
          limit: limits.evidence,
        },
      );
    }
  });
  assertSubmissionSlots(submission.operations);
}

// ---------------------------------------------------------------------------
// 提案：复用 buildRecordProposalCommand
// ---------------------------------------------------------------------------

export interface CompileWorkSubmissionInput {
  /** submission/v1 JSON；结构见 WorkSubmission。 */
  submission: unknown;
  /** 调用方目标（CLI 事项）；与 submission.item 同时存在时必须解析为同一事项。 */
  item?: string;
  /** submission 没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
  /** 可选作业单：提供时额外校验槽位、基线与上限。 */
  assignment?: WorkAssignment;
}

export interface WorkSubmissionSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type CompileWorkSubmissionResult =
  | (WorkSubmissionSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的命令，按提交顺序。 */
      commands: Command[];
      submission: WorkSubmission;
      diff: ProposalDiffSummary;
    })
  | (WorkSubmissionSummary & {
      ok: false;
      commands: Command[];
      submission: WorkSubmission;
    });

/**
 * 把 submission/v1 编译成一条 record_proposal。
 *
 * 分工：
 * - 结构 / 槽位重复由 parseWorkSubmission 校验；
 * - 事项按 id / 唯一名称解析，CLI 目标与草案 item 不一致时拒绝；
 * - 传入作业单时，槽位白名单 / 基线 / 上限由 assertSubmissionAgainstAssignment 校验；
 * - 条件 / 证据归属由 assertSubmissionReferences 校验；
 * - 操作只映射白名单既有命令（submissionCommands）；
 * - 领域规则由 buildRecordProposalCommand 的 checkPlan + simulatePlan 复用；
 * - baseRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；批准与应用仍由人完成。
 */
export function compileWorkSubmission(
  state: ProjectState,
  input: CompileWorkSubmissionInput,
  context: CommandContext,
): CompileWorkSubmissionResult {
  const submission = parseWorkSubmission(input.submission);

  const ref = (input.item ?? submission.item ?? '').trim();
  if (ref.length === 0) {
    throw invalid('缺少事项：调用方 item 或提交 item');
  }
  const target = resolvePlanTarget(state, ref);
  if (target.kind !== 'item') {
    throw new DomainError('NODE_NOT_FOUND', `不是事项：${target.id}`, {
      item: ref,
      kind: target.kind,
    });
  }
  if (submission.item !== undefined) {
    const fromSubmission = resolvePlanTarget(state, submission.item);
    if (fromSubmission.id !== target.id) {
      throw invalid(
        `提交 item 与调用方事项不一致：${submission.item}（${fromSubmission.id}）≠ ${ref}（${target.id}）`,
        { item: submission.item, target: ref, submissionItemId: fromSubmission.id },
      );
    }
  }

  // 基线先对当前 state 校验：过期上下文不进入引用 / 提案构建，固定报 VERSION_CONFLICT。
  if (submission.baseRevision !== undefined && submission.baseRevision !== state.project.revision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `提交 baseRevision ${submission.baseRevision} 已过期：当前 revision ${state.project.revision}，请重新运行 rdhub work assign`,
      {
        code: 'baseline_stale',
        field: 'baseRevision',
        baseRevision: submission.baseRevision,
        currentRevision: state.project.revision,
        itemId: target.id,
      },
    );
  }

  if (input.assignment !== undefined) {
    if (input.assignment.target.id !== target.id) {
      throw invalid(
        `作业单事项与提交事项不一致：${input.assignment.target.id} ≠ ${target.id}`,
        {
          field: 'assignment',
          assignmentItemId: input.assignment.target.id,
          itemId: target.id,
        },
      );
    }
    assertSubmissionAgainstAssignment(input.assignment, submission);
  }

  assertSubmissionReferences(state, target.id, submission);
  const commands = submissionCommands(target.id, submission);
  if (commands.length === 0) {
    throw invalid('提交没有可编译的操作', { itemId: target.id });
  }

  const proposalId = (submission.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：提交 proposalId 或调用方生成的 proposalId');
  }
  const planId = submission.planId ?? proposalId;
  const baselineRevision = submission.baseRevision ?? state.project.revision;

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: submission.reason,
      ...(submission.intent === undefined ? {} : { intent: submission.intent }),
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
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
      commands,
      submission,
    };
  }

  return {
    ok: true,
    command: built.command,
    commands,
    submission,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    diff: built.diff,
  };
}
