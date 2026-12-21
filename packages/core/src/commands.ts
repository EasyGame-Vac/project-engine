import {
  ALIGNMENT_CLAUSE_GOAL_LIMIT,
  ALIGNMENT_CLAUSE_LIMIT,
  ALIGNMENT_KEY_MAX_LENGTH,
  ALIGNMENT_REASON_MAX_LENGTH,
  ALIGNMENT_SUPPORT_REASON_MAX_LENGTH,
  ALIGNMENT_TEXT_MAX_LENGTH,
  alignmentVersionGoals,
  isAlignmentKey,
  latestAlignment,
  type AlignmentMapClauseInput,
  type AlignmentMapSupportGoalInput,
} from './alignment.js';
import {
  SCOPE_REASON_MAX_LENGTH,
  SCOPE_RESOLUTIONS,
  SCOPE_TARGET_KINDS,
  scopeDecisions,
} from './scope.js';
import {
  CHALLENGE_ATTEMPT_MAX_LENGTH,
  CHALLENGE_EVIDENCE_LIMIT,
  CHALLENGE_METHODS,
  CHALLENGE_OUTCOMES,
  CHALLENGE_REASON_MAX_LENGTH,
  isChallengeMethod,
  isChallengeOutcome,
  type ChallengeMethod,
  type ChallengeOutcome,
} from './challenge.js';
import {
  ROUND_INTENT_MAX_LENGTH,
  ROUND_REASON_MAX_LENGTH,
  ROUND_SUMMARY_MAX_LENGTH,
  openRoundOf,
} from './round.js';
import {
  VERIFICATION_ATTEMPT_MAX_LENGTH,
  VERIFICATION_EVIDENCE_LIMIT,
  VERIFICATION_METHODS,
  VERIFICATION_OUTCOMES,
  VERIFICATION_REASON_MAX_LENGTH,
  isVerificationMethod,
  isVerificationOutcome,
  verificationClaimRevision,
  verificationIndependenceFor,
  type VerificationMethod,
  type VerificationOutcome,
} from './verification.js';
import {
  EXPERIENCE_DESCRIPTION_MAX_LENGTH,
  EXPERIENCE_EXPECTATION_MAX_LENGTH,
  EXPERIENCE_OUTCOMES,
  EXPERIENCE_REASON_MAX_LENGTH,
  EXPERIENCE_SCENARIO_KEY_MAX_LENGTH,
  EXPERIENCE_TITLE_MAX_LENGTH,
  isExperienceOutcome,
  isExperienceScenarioKey,
} from './experience.js';
import {
  REQUIREMENT_FALSIFY_MAX_LENGTH,
  REQUIREMENT_REASON_MAX_LENGTH,
  REQUIREMENT_RECORDED_EVENT_TYPE,
  REQUIREMENT_REF_MAX_LENGTH,
  REQUIREMENT_REFS_LIMIT,
  REQUIREMENT_SUPERSEDES_LIMIT,
  REQUIREMENT_TEXT_MAX_LENGTH,
  isRequirementKind,
  requirementEntriesOfVersion,
} from './requirement.js';
import {
  SOURCE_CHUNKING_VERSION,
  SOURCE_REASON_MAX_LENGTH,
  SOURCE_TEXT_MAX_LENGTH,
  SOURCE_TITLE_MAX_LENGTH,
  SOURCE_URI_MAX_LENGTH,
} from './source.js';
import { assertNoDependencyCycle, assertDependencyEndpoints, findStructuralDeadlock } from './dependencies.js';
import {
  CHECK_OUTPUT_LIMIT,
  projectWitnesses,
  WITNESS_COMMAND_MAX_LENGTH,
  WITNESS_DEFAULT_TIMEOUT_MS,
  WITNESS_EXPECTED_EXIT_MAX,
  WITNESS_EXPECTED_EXIT_MIN,
  WITNESS_TIMEOUT_MAX_MS,
  WITNESS_TIMEOUT_MIN_MS,
} from './checks.js';
import {
  COMPLETION_POLICY_REASON_MAX_LENGTH,
  COMPLETION_POLICY_UNMET_DISPLAY_LIMIT,
  COMPLETION_REQUIREMENT_CLOSE_HINTS,
  evaluateCompletionPolicy,
  normalizeCompletionRequirements,
} from './completion-policy.js';
import {
  REPORT_LABEL_MAX_LENGTH,
  REPORT_REASON_MAX_LENGTH,
  buildReportSnapshot,
  latestReportCheckpoint,
} from './report.js';
import { delegatedApprovalFor, normalizeDelegationPolicyInput } from './delegation.js';
import {
  assertDeliveryShipCurrent,
  DELIVERY_REASON_MAX_LENGTH,
  deliveryDecisionSnapshot,
} from './delivery.js';
import { buildDeliveryReview } from './delivery-review.js';
import { ProjectCalculator } from './derived.js';
import {
  WORK_CONTRACT_ASSUMPTION_LIMIT,
  WORK_CONTRACT_CRITERIA_LIMIT,
  WORK_CONTRACT_INTENT_MAX_LENGTH,
  WORK_CONTRACT_REASON_MAX_LENGTH,
  WORK_CONTRACT_STOP_LIMIT,
  WORK_CONTRACT_TEXT_MAX_LENGTH,
  WORK_DEVIATION_ACK_REASON_MAX_LENGTH,
  WORK_RECONCILE_CODES,
  buildWorkReconcile,
  latestWorkContract,
  unacknowledgedBlockingDeviations,
  type WorkReconcileCode,
} from './contract.js';
import {
  WORK_LEASE_LIST_MAX_LIMIT,
  WORK_LEASE_REASON_MAX_LENGTH,
  WORK_LEASE_SESSION_MAX_LENGTH,
  WORK_LEASE_TTL_DEFAULT_MINUTES,
  WORK_LEASE_TTL_MAX_MINUTES,
  WORK_LEASE_TTL_MIN_MINUTES,
  activeWorkLease,
  assertWorkLeaseAvailable,
  projectWorkLeases,
} from './work-lease.js';
import { findExpectation, requireGoal, requireVersion } from './evolution.js';
import { DomainError } from './errors.js';
import {
  normalizeRecordedChange,
  projectChanges,
  type ChangeFileInput,
  type ChangeTotals,
} from './changes.js';
import {
  REALITY_REASON_MAX_LENGTH,
  normalizeDeclaredPaths,
} from './reality.js';
import {
  childItemIds,
  getEntity,
  getItem,
  getSystem,
  getVersion,
  isAncestorOf,
  isSystemNode,
  itemParentId,
  tryGetItem,
} from './graph.js';
import {
  assertDecisionDraft,
  assertDecisionResolution,
  assertDecisionRevisit,
} from './decision.js';
import { assertProposalDraft, assertProposalResolution } from './proposal.js';
import { projectMemoryEntries } from './memory.js';
import {
  ASSUMPTION_EVIDENCE_MAX_LENGTH,
  ASSUMPTION_REASON_MAX_LENGTH,
  ASSUMPTION_REVIEW_STATUSES,
  type AssumptionReviewStatus,
} from './assumption.js';
import {
  RISK_DISPOSITION_DECISIONS,
  RISK_REASON_MAX_LENGTH,
  isRiskReviewDate,
} from './risk.js';
import {
  FINDING_REASON_MAX_LENGTH,
  FINDING_RESOLUTIONS,
  findFinding,
  isFindingReviewDate,
} from './findings.js';
import {
  INQUIRY_ANSWER_TEXT_MAX_LENGTH,
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  INQUIRY_REASON_MAX_LENGTH,
  findInquiry,
} from './inquiry.js';
import {
  REVIEW_FINDING_KINDS,
  REVIEW_FINDING_STATUSES,
  REVIEW_REASON_MAX_LENGTH,
  reviewIndependenceFor,
  type ReviewFinding,
  type ReviewVerdict,
} from './review.js';
import {
  buildCriteria,
  createItemRecord,
  createSystemRecord,
  createVersionRecord,
  type NewItemInput,
} from './project.js';
import type { CommandContext } from './runtime.js';
import { assertTransition } from './state.js';
import {
  commit,
  draftEvent,
  patchEntity,
  patchItem,
  patchSystem,
  validateName,
  validateProgressValue,
  validateWeight,
} from './transaction.js';
import type { CommandResult, DraftEvent } from './transaction.js';
import { RISK_ITEM_TYPE } from './types.js';
import type {
  AlignmentClauseRecord,
  AlignmentSupportGoalRecord,
  ChallengeRecordedPayload,
  CompletionRequirementCode,
  ConclusionKind,
  ConclusionScope,
  CriterionStatus,
  CriterionWitnessSetPayload,
  DecisionOptionInput,
  DeliveryDecision,
  DelegationGrantCode,
  EvaluationConfig,
  ExperienceOutcome,
  ExperienceRecordedPayload,
  FindingResolution,
  GoalDelta,
  InquiryOptionInput,
  InquiryScope,
  GoalKind,
  GoalRecord,
  GoalRemovalKind,
  GoalScope,
  ItemActivityRecord,
  ItemRecord,
  LifecycleStatus,
  ProgressKind,
  ProgressRecord,
  ProjectState,
  ProposalCheckSummary,
  ProposalDiffSummary,
  ProposalResolutionDecision,
  RequirementKind,
  RequirementRecordedPayload,
  ReportRecordedPayload,
  SourceRecordedPayload,
  RiskDispositionDecision,
  RoundClosedPayload,
  RoundOpenedPayload,
  ScopeResolution,
  ScopeTargetKind,
  SystemRecord,
  VerificationRecordedPayload,
  VersionExpectationRecord,
  VersionRecord,
} from './types.js';

export interface NodePatch {
  name?: string;
  goal?: string;
  /** @deprecated v2 实体类型由所属集合决定，不再可变。 */
  type?: string;
  owner?: string | null;
  plannedStart?: string | null;
  plannedEnd?: string | null;
  constraints?: string[];
  metadata?: Record<string, unknown>;
  evaluation?: EvaluationConfig;
  sortOrder?: number;
}

const PATCHABLE_KEYS: ReadonlySet<string> = new Set([
  'name',
  'goal',
  'owner',
  'plannedStart',
  'plannedEnd',
  'constraints',
  'metadata',
  'evaluation',
  'sortOrder',
  'type',
]);

export type Command =
  | { type: 'create_node'; parentId: string; input: NewItemInput & { type?: string } }
  | { type: 'update_node'; nodeId: string; patch: NodePatch; expectedVersion?: number }
  | { type: 'move_node'; nodeId: string; newParentId: string; sortOrder?: number }
  | { type: 'decompose_node'; nodeId: string; children: NewItemInput[] }
  | { type: 'change_status'; nodeId: string; to: LifecycleStatus; reason?: string }
  | { type: 'complete_node'; nodeId: string; reason?: string }
  | { type: 'reopen_node'; nodeId: string; reason?: string }
  | { type: 'cancel_node'; nodeId: string; reason: string; cascade?: boolean }
  | { type: 'delete_node'; nodeId: string; reason?: string }
  | { type: 'set_progress'; nodeId: string; value: number | null; reason?: string }
  | { type: 'set_weight'; nodeId: string; weight: number }
  | { type: 'change_goal'; nodeId: string; goal: string; reason?: string }
  | { type: 'add_dependency'; prerequisiteId: string; dependentId: string }
  | { type: 'remove_dependency'; prerequisiteId: string; dependentId: string }
  | { type: 'link_system'; nodeId: string; systemId: string }
  | { type: 'unlink_system'; nodeId: string; systemId: string }
  | {
      type: 'link_system_relation';
      fromSystemId: string;
      toSystemId: string;
      kind: string;
      note?: string;
    }
  | {
      type: 'unlink_system_relation';
      fromSystemId: string;
      toSystemId: string;
      kind: string;
    }
  | {
      type: 'submit_evidence';
      nodeId: string;
      uri: string;
      description?: string;
      criterionIds?: string[];
    }
  | { type: 'set_criterion_status'; nodeId: string; criterionId: string; status: CriterionStatus }
  | { type: 'add_criterion'; nodeId: string; description: string; required?: boolean }
  | {
      type: 'update_criterion';
      nodeId: string;
      criterionId: string;
      description?: string;
      required?: boolean;
    }
  | {
      type: 'record_check';
      nodeId: string;
      criterionId: string;
      /** 实际执行的命令文本；只作为可复核事实保存，不在服务端重跑。 */
      command: string;
      /** 进程退出码；0 视为通过。 */
      exitCode: number;
      /** 截断后的输出尾部；不传表示不记录输出。 */
      output?: string;
      timedOut?: boolean;
      durationMs?: number;
    }
  | {
      type: 'set_criterion_witness';
      /** 必须是存在、未删除的事项或系统。 */
      nodeId: string;
      /** 必须属于该节点。 */
      criterionId: string;
      /** 去空白后 1–4000 字；省略或 null 表示清除绑定。 */
      command?: string | null;
      /** 期望退出码 0–255；默认 0。 */
      expectedExitCode?: number;
      /** 超时毫秒 1000–600000；默认 120000。 */
      timeoutMs?: number;
    }
  | {
      type: 'create_goal';
      parentGoalId?: string | null;
      name: string;
      content: string;
      scope: GoalScope;
      versionId?: string | null;
      systemId?: string | null;
      kind?: GoalKind;
      itemIds?: string[];
    }
  | {
      type: 'update_goal';
      goalId: string;
      patch: {
        name?: string;
        content?: string;
        status?: LifecycleStatus;
        parentGoalId?: string | null;
        scope?: GoalScope;
        versionId?: string | null;
        systemId?: string | null;
        kind?: GoalKind;
        itemIds?: string[];
        progress?: number | null;
      };
      reason?: string;
    }
  | { type: 'delete_goal'; goalId: string; reason: string; removalKind: GoalRemovalKind }
  | { type: 'link_goal_item'; goalId: string; nodeId: string }
  | { type: 'unlink_goal_item'; goalId: string; nodeId: string }
  | { type: 'set_item_active'; nodeId: string; active: boolean; reason?: string }
  | {
      type: 'set_item_active_in_system';
      nodeId: string;
      systemId: string;
      active: boolean | null;
      reason?: string;
    }
  | { type: 'set_project_direction'; expectation: string; reason?: string }
  | {
      type: 'add_progress_record';
      nodeId: string;
      kind: ProgressKind;
      content: string;
      outcome?: string;
      cognition?: string;
      decisions?: string;
      goalDeltas?: GoalDelta[];
    }
  | { type: 'set_version_expectation'; versionId: string; expectation: string; reason?: string }
  | {
      type: 'record_proposal';
      proposalId: string;
      planId: string;
      baselineRevision: number;
      reason: string;
      /** 这组命令要解决什么；可选，去空白后 1–2000 字。 */
      intent?: string;
      commands: Command[];
      check: ProposalCheckSummary;
      diff: ProposalDiffSummary;
    }
  | {
      type: 'resolve_proposal';
      proposalId: string;
      decision: ProposalResolutionDecision;
      /** 驳回必填；批准可选。 */
      reason?: string;
    }
  | {
      type: 'record_conclusion';
      kind: ConclusionKind;
      text: string;
      scope: ConclusionScope;
      /** project 范围不接受；其它范围必须是存在的实体 id。 */
      scopeId?: string;
      /** 只能引用当前有效结论；禁止自引用、重复与环。 */
      supersedes?: string[];
      reason?: string;
    }
  | {
      type: 'retract_conclusion';
      conclusionId: string;
      /** 必须给出原因，且只能撤回有效结论。 */
      reason: string;
    }
  | {
      type: 'record_assumption_review';
      /** 必须是存在、未被撤回的 assumption 结论。 */
      conclusionId: string;
      /** confirmed 表示确认，refuted 表示推翻。 */
      status: AssumptionReviewStatus;
      /** 去空白后 1–2000 字。 */
      reason: string;
      /** 可选证据地址（uri）；提供时不能为空。 */
      evidence?: string;
    }
  | {
      type: 'record_delivery';
      versionId: string;
      decision: DeliveryDecision;
      /** 去空白后 1–2000 字。 */
      reason: string;
    }
  | {
      type: 'record_risk_disposition';
      /** 必须是存在、未删除、未完成/取消的风险事项。 */
      riskId: string;
      decision: RiskDispositionDecision;
      /** 去空白后 1–2000 字。 */
      reason: string;
      /** 可选复核日期 YYYY-MM-DD，必须是真实日期。 */
      reviewAt?: string;
    }
  | {
      type: 'record_review';
      /** 必须是存在、未删除、未完成/取消的事项。 */
      itemId: string;
      verdict: ReviewVerdict;
      /** 去空白后 1–2000 字。 */
      reason: string;
      /** 每条发现必须引用存在的验收条件，且同一条件只能出现一次。 */
      findings?: ReviewFinding[];
    }
  | {
      type: 'resolve_finding';
      /** 发现稳定 id：`${reviewId ?? eventId}:${criterionId}`。 */
      findingId: string;
      resolution: FindingResolution;
      /** 去空白后 1–2000 字。 */
      reason: string;
      /** 可选证据 id，必须属于该发现对应的验收条件。 */
      evidenceId?: string;
      /** 可选改动 id，必须属于该发现对应的事项。 */
      changeId?: string;
      /** 仅 deferred 可用：真实 YYYY-MM-DD 复核日期。 */
      reviewAt?: string;
    }
  | {
      type: 'record_change';
      /** 必须是存在、未删除的事项。 */
      itemId: string;
      /** 去空白后 7–64 位十六进制，统一转小写。 */
      commit: string;
      /** 去空白后 1–2000 字。 */
      summary: string;
      /** 至少 1 条；超过上限时由命令层按路径截断并保留总数。路径规范化后必须唯一，拒绝绝对路径与 ..。 */
      files: ChangeFileInput[];
      /** 可选总计；files 不得小于 files.length，缺省时由文件清单求和。 */
      totals?: ChangeTotals;
    }
  | {
      type: 'declare_item_paths';
      /** 必须是存在、未删除的事项。 */
      itemId: string;
      /** 0–20 条；复用改动路径规范化（相对路径、拒绝绝对路径与 ..），去重并稳定排序。 */
      paths: string[];
      /** 去空白后 1–2000 字。 */
      reason: string;
    }
  | {
      type: 'record_inquiry';
      /** project 不接受 scopeId；其它范围必须是当前项目中未删除的实体。 */
      scope: InquiryScope;
      scopeId?: string;
      /** 去空白后 1–2000 字。 */
      question: string;
      /** 1–5 条；label 去空白后 1–200 字且唯一，tradeoff 可选且去空白后 ≤500 字。 */
      options: InquiryOptionInput[];
      /** 0 基建议下标；提供时必须在选项范围内。 */
      recommendationIndex?: number;
      blocking: boolean;
    }
  | {
      type: 'answer_inquiry';
      /** 必须命中当前项目且仍未回答的问询。 */
      inquiryId: string;
      /** 与 text 至少提供一个；0 基下标且必须在选项范围内。 */
      optionIndex?: number;
      /** 去空白后 1–2000 字。 */
      text?: string;
      /** 去空白后 1–2000 字。 */
      reason: string;
    }
  | {
      type: 'record_alignment';
      /** 必须存在、未删除且未取消的版本。 */
      versionId: string;
      /** 去空白后必须等于当前版本交付；不一致时回显当前值。 */
      promise: string;
      /** 1–12 条；key 全表唯一，goalIds 跨子句不重复。 */
      clauses: AlignmentMapClauseInput[];
      /** 可选支撑目标；goalId 不得与子句引用重复。 */
      supportGoals?: AlignmentMapSupportGoalInput[];
      /** 去空白后 1–2000 字。 */
      reason: string;
    }
  | {
      type: 'record_scope_change';
      /** 必须存在且未删除的版本。 */
      versionId: string;
      /** 目标种类：对账子句或版本目标。 */
      targetKind: ScopeTargetKind;
      /** 子句 key 或版本目标 id。 */
      targetId: string;
      /** 记录决定时的目标快照：子句文本 / 目标名称，必须与当前事实一致。 */
      targetSnapshot: string;
      /** keep | drop | add | defer | replan。 */
      resolution: ScopeResolution;
      /** 去空白后 1–2000 字。 */
      reason: string;
    }
  | {
      type: 'record_work_contract';
      /** 必须是存在、未删除、未完成 / 取消的事项。 */
      itemId: string;
      /** 1–20 条，去重，必须属于该事项的验收条件。 */
      criteriaIds: string[];
      /** 去空白后 1–500 字。 */
      intent: string;
      /** 1–5 条，每条去空白后 1–200 字。 */
      stopConditions: string[];
      /** 0–5 条，每条去空白后 1–200 字。 */
      assumptions?: string[];
      /** 去空白后 1–2000 字。 */
      reason: string;
    }
  | {
      type: 'acknowledge_work_deviation';
      /** 必须是存在、未删除、未完成 / 取消的事项。 */
      itemId: string;
      /** 必须命中当前契约对账中的一条偏差。 */
      code: WorkReconcileCode;
      /** 与 code 一起定位当前偏差的来源实体 id。 */
      entityId: string;
      /** 去空白后 1–2000 字。 */
      reason: string;
    }
  | {
      type: 'claim_work';
      /** 必须是存在、未删除、未完成 / 取消的事项。 */
      nodeId: string;
      /** 租约时长（分钟）：5–1440，默认 60。 */
      ttlMinutes?: number;
      /** 会话标签：去空白后 1–64 字，默认取操作者 id。 */
      session?: string;
      /** 去空白后 1–500 字。 */
      reason: string;
    }
  | {
      type: 'release_work';
      /** 必须存在、未删除，并有当前有效租约。 */
      nodeId: string;
      /** 人可强制交还非自己的有效租约；Agent 不能用它绕过归属。 */
      force?: boolean;
      /** 去空白后 1–500 字。 */
      reason: string;
    }
  | {
      type: 'record_experience';
      /** 必须存在、未删除且未取消的版本。 */
      versionId: string;
      /** 去空白后 1–64 位字母、数字、点、下划线或连字符；同一草案内唯一。 */
      scenarioKey: string;
      /** 去空白后 1–200 字。 */
      title: string;
      /** 去空白后 1–2000 字。 */
      expectation: string;
      /** 去空白后 1–2000 字。 */
      description: string;
      /** pass | fail | unknown。 */
      outcome: ExperienceOutcome;
      /** 去空白后 1–2000 字。 */
      reason: string;
    }
  | {
      type: 'record_source';
      /** 去空白后 1–200 字。 */
      title: string;
      /** 去空白后 1–20000 字；原文只读，不提供编辑 / 删除。 */
      text: string;
      /** 可选来源地址，去空白后 1–1000 字。 */
      uri?: string;
      /** 可选原因，去空白后 1–2000 字。 */
      reason?: string;
    }
  | {
      type: 'record_requirement';
      /** 必须存在、未删除且未取消的版本。 */
      versionId: string;
      /** problem | evidence | boundary | alternative | assumption。 */
      kind: RequirementKind;
      /** 去空白后 1–2000 字。 */
      text: string;
      /** 来源事实引用，最多 20 条，去空白后 1–200 字且唯一。 */
      refs?: string[];
      /** assumption 必填：可证伪条件，去空白后 1–2000 字。 */
      falsify?: string;
      /** 被取代的旧论证 id：必须仍有效，最多 20 条且唯一。 */
      supersedes?: string[];
      /** 去空白后 1–2000 字。 */
      reason?: string;
    }
  | {
      type: 'record_challenge';
      /** 必须是存在、未删除的事项。 */
      itemId: string;
      /** 必须属于该事项的验收条件。 */
      criterionId: string;
      /** counterexample | test | inspection | question。 */
      method: ChallengeMethod;
      /** refuted | survived | unknown；unknown 不算通过。 */
      outcome: ChallengeOutcome;
      /** 去空白后 1–2000 字；必填并进入投影。 */
      attempt: string;
      /** 去空白后 1–2000 字。 */
      reason: string;
      /** 可选证据 id，最多 20 条；每条必须属于该事项，不得重复。 */
      evidenceIds?: string[];
    }
  | {
      type: 'open_round';
      /** 必须是存在、未删除的事项。 */
      itemId: string;
      /** 去空白后 1–2000 字：这一轮要做什么。 */
      intent: string;
      /** 去空白后 1–2000 字：为什么开启这一轮。 */
      reason: string;
    }
  | {
      type: 'close_round';
      /** 必须是存在、未删除且当前有开放回合的事项。 */
      itemId: string;
      /** 去空白后 1–2000 字：这一轮实际发生了什么。 */
      summary: string;
      /** 去空白后 1–2000 字：为什么结束这一轮。 */
      reason: string;
    }
  | {
      type: 'record_verification';
      /** 必须是存在、未删除且处于 review 的事项。 */
      itemId: string;
      /** 必须属于该事项的验收条件。 */
      criterionId: string;
      /** counterexample | test | inspection | question。 */
      method: VerificationMethod;
      /** refuted | survived | unknown；unknown 不算通过。 */
      outcome: VerificationOutcome;
      /** 去空白后 1–2000 字；必填并进入投影。 */
      attempt: string;
      /** 去空白后 1–2000 字。 */
      reason: string;
      /** 可选证据 id，最多 20 条；每条必须属于该事项，不得重复。 */
      evidenceIds?: string[];
    }
  | {
      type: 'record_completion_policy';
      /** 必须是存在、未删除、未取消的版本。 */
      versionId: string;
      /** 要求码：固定集合，1–8 条，必须合法且不重复；保存时按固定顺序。 */
      requirements: CompletionRequirementCode[];
      /** 去空白后 1–2000 字；人声明这条策略的原因。 */
      reason: string;
    }
  | {
      type: 'record_report';
      /** 去空白后 1–80 字。 */
      label: string;
      /** 可选版本范围；必须存在、未删除，省略表示项目级。 */
      versionId?: string;
      /** 去空白后 1–2000 字；人记录这次汇报的原因。 */
      reason: string;
    }
  | {
      type: 'record_delegation_policy';
      /** 固定授权码：0–3 条；空数组表示撤销；重复按固定顺序去重。 */
      grants: DelegationGrantCode[];
      /** 单份提案最多可代批的命令数：1–20。 */
      maxCommands: number;
      /** 累计最多可代批的批准次数：1–100。 */
      maxApprovals: number;
      /** 去空白后 1–2000 字；人声明这条授权的原因。 */
      reason: string;
    }
  | {
      type: 'record_decision';
      /** 省略时由命令层生成；提供时必须去空白后 1–128 位字母、数字、点、下划线、冒号或连字符。 */
      decisionId?: string;
      /** title 与 question 至少提供一个。 */
      title?: string | null;
      question?: string | null;
      /** 省略时取当前项目 revision；提供时必须是非负整数。 */
      baseRevision?: number;
      /** 去空白后 1–500 字。 */
      reason: string;
      /** 1–5 条；key / label 各自唯一；每个选项内嵌 0–20 条可逆命令，整份最多 49 条。 */
      options: DecisionOptionInput[];
      /** 提供时必须命中选项 key。 */
      recommendation?: string | null;
      /** 来源引用，最多 20 条，去空白后 1–200 字且唯一。 */
      refs?: string[];
      /** 被取代的已有决策 id，最多 10 条且唯一。 */
      supersedes?: string[];
      /** 可选回访条件，去空白后 1–500 字。 */
      revisitWhen?: string | null;
    }
  | {
      type: 'resolve_decision';
      /** 必须命中仍为 open 的决策；Agent 不能执行。 */
      decisionId: string;
      /** 必须命中该决策的选项 key。 */
      optionKey: string;
      /** 去空白后 1–500 字。 */
      reason: string;
    }
  | {
      type: 'revisit_decision';
      /** 必须命中已存在且未被取代的决策。 */
      decisionId: string;
      /** 去空白后 1–500 字。 */
      reason: string;
    };

function assertPatchKeys(patch: NodePatch): void {
  for (const key of Object.keys(patch)) {
    if (!PATCHABLE_KEYS.has(key)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `update_node 不允许修改 ${key}；状态用 change_status/complete_node，进度用 set_progress，` +
          `权重用 set_weight，结构用 move_node/decompose_node`,
        { key },
      );
    }
  }
}

function requireActiveEntity(state: ProjectState, id: string): ItemRecord | SystemRecord | VersionRecord {
  const entity = getEntity(state, id);
  if (entity.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `实体已删除：${id}`, { nodeId: id });
  }
  return entity;
}

function requireActiveItem(state: ProjectState, id: string): ItemRecord {
  const item = getItem(state, id);
  if (item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${id}`, { nodeId: id });
  }
  return item;
}

/** 系统是组织维度，不是容器：事项只能挂在项目 / 版本 / 事项下。 */
function assertNotSystemParent(state: ProjectState, parentId: string): void {
  if (isSystemNode(state, parentId)) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `系统不能作为父容器，事项请用 link_system 关联系统：${parentId}`,
      { parentId },
    );
  }
}

function setItemParent(state: ProjectState, itemId: string, parentId: string | null): ProjectState {
  const rest = state.itemParents.filter((link) => link.itemId !== itemId);
  return {
    ...state,
    itemParents: parentId === null ? rest : [...rest, { itemId, parentId }],
  };
}

/** 新建事项时一并建立系统归属，保证「建事项 + 关联系统」是一次原子命令。 */
function linksForNewItem(
  state: ProjectState,
  itemId: string,
  systemIds: readonly string[] | undefined,
): { links: Array<{ itemId: string; systemId: string }>; events: DraftEvent[] } {
  const links: Array<{ itemId: string; systemId: string }> = [];
  const events: DraftEvent[] = [];
  const seen = new Set<string>();
  for (const systemId of systemIds ?? []) {
    if (seen.has(systemId)) continue;
    seen.add(systemId);
    if (!isSystemNode(state, systemId)) {
      throw new DomainError('INVALID_ARGUMENT', `目标不是系统：${systemId}`, { systemId });
    }
    links.push({ itemId, systemId });
    events.push(draftEvent('item.system_linked', itemId, { systemId }));
  }
  return { links, events };
}

/** 实体事件名：按实体种类分发，审计时能直接区分。 */
function entityEvent(prefix: 'item' | 'system' | 'version', action: string): DomainEventName {
  return `${prefix}.${action}` as DomainEventName;
}

type DomainEventName = Parameters<typeof draftEvent>[0];

/**
 * 契约文本列表：去空白并校验条数 / 单条长度。
 * min=0 时允许缺省（视为空数组）；其余缺失、非数组、超限都 fail fast。
 */
function contractTexts(
  label: string,
  rawValues: readonly string[] | undefined,
  limit: number,
  min: number,
): string[] {
  if (rawValues === undefined) {
    if (min === 0) return [];
    throw new DomainError('INVALID_ARGUMENT', `${label}至少需要 ${min} 条`, { min });
  }
  if (!Array.isArray(rawValues) || rawValues.length < min || rawValues.length > limit) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${label}必须是 ${min}–${limit} 条：${
        Array.isArray(rawValues) ? rawValues.length : '非数组'
      }`,
      { count: Array.isArray(rawValues) ? rawValues.length : null, limit },
    );
  }
  const result: string[] = [];
  for (const [index, raw] of rawValues.entries()) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text.length === 0 || text.length > WORK_CONTRACT_TEXT_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `第 ${index} 条${label}去空白后必须是 1–${WORK_CONTRACT_TEXT_MAX_LENGTH} 字：${text.length}`,
        { index, length: text.length, limit: WORK_CONTRACT_TEXT_MAX_LENGTH },
      );
    }
    result.push(text);
  }
  return result;
}

/** 论证引用数组：去空白、限长、去重；缺省为空数组。 */
function requirementRefs(
  raw: readonly string[] | undefined,
  field: 'refs' | 'supersedes',
): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 必须是数组`, { field });
  }
  const limit = field === 'refs' ? REQUIREMENT_REFS_LIMIT : REQUIREMENT_SUPERSEDES_LIMIT;
  if (raw.length > limit) {
    throw new DomainError('INVALID_ARGUMENT', `${field} 不能超过 ${limit} 条：${raw.length}`, {
      field,
      count: raw.length,
      limit,
    });
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const ref = typeof entry === 'string' ? entry.trim() : '';
    if (ref.length === 0 || ref.length > REQUIREMENT_REF_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `${field}[${index}] 去空白后必须是 1–${REQUIREMENT_REF_MAX_LENGTH} 字：${ref.length}`,
        { field, index, length: ref.length, limit: REQUIREMENT_REF_MAX_LENGTH },
      );
    }
    if (seen.has(ref)) {
      throw new DomainError('DUPLICATE', `${field} 重复引用：${ref}`, { field, index, ref });
    }
    seen.add(ref);
    result.push(ref);
  }
  return result;
}

/**
 * 取代链成环检查：把同一版本已有取代边与本次新增边放在一张图上。
 * 只拒绝「从新条目出发又回到新条目」的环；旧事件里的无关环不阻断新写入。
 * 自指边与畸形目标在构图时忽略，不猜测。
 */
function assertNoRequirementCycle(
  state: ProjectState,
  versionId: string,
  newId: string,
  targets: readonly string[],
): void {
  const adjacency = new Map<string, Set<string>>();
  const addEdge = (from: string, to: string): void => {
    const next = adjacency.get(from) ?? new Set<string>();
    next.add(to);
    adjacency.set(from, next);
  };
  const events = Array.isArray(state.events) ? state.events : [];
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    if (event.type !== REQUIREMENT_RECORDED_EVENT_TYPE) continue;
    const payload = event.payload;
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) continue;
    if (payload['versionId'] !== versionId) continue;
    const id = typeof payload['requirementId'] === 'string' ? payload['requirementId'] : '';
    if (id.length === 0) continue;
    const raw = payload['supersedes'];
    if (!Array.isArray(raw)) continue;
    for (const target of raw) {
      if (typeof target !== 'string') continue;
      const text = target.trim();
      if (text.length === 0 || text === id) continue;
      addEdge(id, text);
    }
  }
  for (const target of targets) addEdge(newId, target);

  const visiting = new Set<string>();
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (node: string): void => {
    if (done.has(node)) return;
    if (visiting.has(node)) {
      if (node !== newId) return;
      const cycle = [...path.slice(path.indexOf(newId)), newId];
      throw new DomainError('INVALID_ARGUMENT', `论证取代关系成环：${cycle.join(' → ')}`, {
        cycle,
      });
    }
    visiting.add(node);
    path.push(node);
    for (const next of adjacency.get(node) ?? []) visit(next);
    path.pop();
    visiting.delete(node);
    done.add(node);
  };
  visit(newId);
}

function kindOf(state: ProjectState, id: string): 'item' | 'system' | 'version' {
  if (state.items[id] !== undefined) return 'item';
  if (state.systems[id] !== undefined) return 'system';
  if (state.versions[id] !== undefined) return 'version';
  throw new DomainError('NODE_NOT_FOUND', `实体不存在：${id}`, { nodeId: id });
}

/**
 * 完成策略是完成前置检查：未满足时拒绝，并给出可执行的关闭路径。
 *
 * 不替代 delivery.recorded：版本仍必须先有当前 ship 裁决；
 * 策略未满足不是 hold，也不会改变任何交付裁决。
 */
function assertCompletionPolicySatisfied(
  state: ProjectState,
  entity: ItemRecord | SystemRecord | VersionRecord,
): void {
  const policy = evaluateCompletionPolicy(state, entity.id);
  if (policy.satisfied) return;
  const unmetRequirements = policy.requirements.filter((entry) => !entry.satisfied);
  const allUnmet = unmetRequirements.flatMap((entry) => entry.unmet);
  const shown = allUnmet.slice(0, COMPLETION_POLICY_UNMET_DISPLAY_LIMIT);
  const closeHints = [...new Set(shown.map((entry) => entry.closeHint))];
  const examples = shown
    .slice(0, 3)
    .map((entry) => `${entry.itemName}·${entry.criterionDescription}（${entry.outcome}）`)
    .join('；');
  throw new DomainError(
    'COMPLETION_POLICY_UNMET',
    `完成策略未满足（来源版本 ${policy.source?.versionId ?? '未知'}）：` +
      `${allUnmet.length} 条必要条件未满足${examples.length === 0 ? '' : `，例如 ${examples}`}。` +
      `关闭：${closeHints.slice(0, 3).join('；')}`,
    {
      nodeId: entity.id,
      policySource: policy.source,
      codes: unmetRequirements.map((entry) => entry.code),
      requirements: unmetRequirements.map((entry) => ({
        code: entry.code,
        source: entry.source,
        closeHint: COMPLETION_REQUIREMENT_CLOSE_HINTS[entry.code],
        unmet: entry.unmet.length,
      })),
      unmet: shown,
      unmetTotal: allUnmet.length,
      truncated: allUnmet.length > shown.length,
      closeHints,
    },
  );
}

/**
 * 命令入口：唯一允许的写入方式。
 * 命令协议保持兼容，内部按实体集合分发写入，不修改入参。
 */
export function execute(
  state: ProjectState,
  command: Command,
  ctx: CommandContext,
): CommandResult {
  const now = ctx.clock();

  switch (command.type) {
    case 'create_node': {
      const parentKind = kindOf(state, command.parentId);
      const parent = requireActiveEntity(state, command.parentId);
      assertNotSystemParent(state, command.parentId);
      const declaredType = command.input.type;
      if (declaredType === 'system') {
        const system = createSystemRecord(command.input, state.project.id, ctx);
        const next: ProjectState = { ...state, systems: { ...state.systems, [system.id]: system } };
        return commit(
          next,
          [draftEvent('system.created', system.id, { name: system.name })],
          ctx,
        );
      }
      if (declaredType === 'version') {
        const version = createVersionRecord(command.input, state.project.id, ctx);
        const next: ProjectState = {
          ...state,
          versions: { ...state.versions, [version.id]: version },
        };
        return commit(
          next,
          [draftEvent('version.created', version.id, { name: version.name })],
          ctx,
        );
      }
      const siblings = childItemIds(state, command.parentId);
      const item = createItemRecord(
        command.input,
        { projectId: state.project.id, parentId: null, sortOrder: siblings.length },
        ctx,
      );
      const attached = linksForNewItem(state, item.id, command.input.systemIds);
      let next: ProjectState = setItemParent(
        {
          ...state,
          items: { ...state.items, [item.id]: item },
          systemLinks: [...state.systemLinks, ...attached.links],
        },
        item.id,
        parent.id,
      );
      const drafts: DraftEvent[] = [
        draftEvent('item.created', item.id, {
          name: item.name,
          parentId: parent.id,
          parentKind,
        }),
        ...attached.events,
      ];
      // 事项长出第一个子事项后变成容器：清掉人工进度，避免「容器带手工百分比」。
      if (
        parentKind === 'item' &&
        siblings.length === 0 &&
        (getItem(state, parent.id).evaluation.type === 'manual' ||
          getItem(state, parent.id).measuredProgress !== null)
      ) {
        const old = getItem(state, parent.id);
        next = patchItem(
          next,
          parent.id,
          { measuredProgress: null, evaluation: { type: 'weighted', config: {} } },
          now,
        );
        drafts.push(
          draftEvent('item.updated', parent.id, {
            becameContainer: true,
            clearedMeasuredProgress: old.measuredProgress,
          }),
        );
      }
      return commit(next, drafts, ctx);
    }

    case 'update_node': {
      assertPatchKeys(command.patch);
      const entity = requireActiveEntity(state, command.nodeId);
      if (command.expectedVersion !== undefined && command.expectedVersion !== entity.version) {
        throw new DomainError('VERSION_CONFLICT', '实体已被其他操作修改，请刷新后重试', {
          nodeId: entity.id,
          expectedVersion: command.expectedVersion,
          actualVersion: entity.version,
        });
      }
      const kind = kindOf(state, command.nodeId);
      const patch = { ...command.patch };
      if (patch.name !== undefined) patch.name = validateName(patch.name);
      if (patch.evaluation !== undefined && !patch.evaluation.type) {
        throw new DomainError('INVALID_CONFIG', '评估策略必须指定 type', { nodeId: entity.id });
      }
      let next: ProjectState;
      if (kind === 'item') {
        if (patch.evaluation !== undefined && kindOf(state, command.nodeId) !== 'item') {
          throw new DomainError('INVALID_ARGUMENT', '只有事项支持评估策略', { nodeId: entity.id });
        }
        next = patchItem(state, entity.id, patch, now);
      } else if (kind === 'system') {
        const systemPatch: Record<string, unknown> = {};
        if (patch.name !== undefined) systemPatch.name = patch.name;
        // 系统说明存在 description；CLI/页面的 --goal 对应它。
        if (patch.goal !== undefined) systemPatch.description = String(patch.goal).trim();
        if (patch.metadata !== undefined) systemPatch.metadata = patch.metadata;
        next = patchSystem(state, entity.id, systemPatch, now);
      } else {
        // 只放实际提供的字段：写死 undefined 键会覆盖实体原值（patchVersion 直接展开 patch）。
        const versionPatch: Record<string, unknown> = {};
        if (patch.name !== undefined) versionPatch.name = patch.name;
        // 版本的交付画面存在 description 字段；CLI/页面的 --goal 对应它。
        if (patch.goal !== undefined) versionPatch.description = String(patch.goal).trim();
        if (patch.owner !== undefined) versionPatch.owner = patch.owner;
        if (patch.plannedStart !== undefined) versionPatch.plannedStart = patch.plannedStart;
        if (patch.plannedEnd !== undefined) versionPatch.plannedEnd = patch.plannedEnd;
        if (patch.metadata !== undefined) versionPatch.metadata = patch.metadata;
        if (patch.sortOrder !== undefined) versionPatch.sortOrder = patch.sortOrder;
        next = patchEntity(state, entity.id, versionPatch, now);
      }
      return commit(
        next,
        [
          draftEvent(entityEvent(kind, 'updated'), entity.id, {
            fields: Object.keys(command.patch),
            from: pickFields(entity as object, Object.keys(command.patch)),
          }),
        ],
        ctx,
      );
    }

    case 'move_node': {
      if (command.nodeId === state.project.rootId) {
        throw new DomainError('ROOT_CONSTRAINT', '项目锚点版本不能移动', { nodeId: command.nodeId });
      }
      const item = requireActiveItem(state, command.nodeId);
      const oldParentId = itemParentId(state, item.id);
      if (command.newParentId === item.id) {
        throw new DomainError('INVALID_ARGUMENT', '事项不能移动到自身之下', { nodeId: item.id });
      }
      if (isAncestorOf(state, item.id, command.newParentId)) {
        throw new DomainError('INVALID_ARGUMENT', '事项不能移动到自己的后代之下', {
          nodeId: item.id,
          newParentId: command.newParentId,
        });
      }
      const newParent = requireActiveEntity(state, command.newParentId);
      assertNotSystemParent(state, command.newParentId);
      const sortOrder = command.sortOrder ?? childItemIds(state, newParent.id).length;
      let next = patchItem(state, item.id, { sortOrder }, now);
      next = setItemParent(next, item.id, newParent.id);
      if (kindOf(state, newParent.id) === 'item' && childItemIds(next, newParent.id).length === 1) {
        next = patchItem(
          next,
          newParent.id,
          { measuredProgress: null, evaluation: { type: 'weighted', config: {} } },
          now,
        );
      }
      if (oldParentId !== null && childItemIds(next, oldParentId).length === 0) {
        next = patchItem(
          next,
          oldParentId,
          { measuredProgress: null, evaluation: { type: 'manual', config: {} } },
          now,
        );
      }
      const deadlock = findStructuralDeadlock(next);
      if (deadlock) {
        throw new DomainError(
          'DEADLOCK_DETECTED',
          `移动后依赖与父子完成条件形成死锁：${deadlock.join(' → ')}`,
          { cycle: deadlock },
        );
      }
      const drafts: DraftEvent[] = [
        draftEvent('item.moved', item.id, {
          fromParentId: oldParentId,
          toParentId: newParent.id,
          sortOrder,
        }),
      ];
      if (oldParentId !== null && childItemIds(next, oldParentId).length === 0) {
        drafts.push(draftEvent('item.updated', oldParentId, { becameLeaf: true }));
      }
      return commit(next, drafts, ctx);
    }

    case 'decompose_node': {
      const item = requireActiveItem(state, command.nodeId);
      if (command.children.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '分解必须至少包含一个子事项', {
          nodeId: item.id,
        });
      }
      const drafts: DraftEvent[] = [];
      let next: ProjectState = patchItem(
        state,
        item.id,
        { measuredProgress: null, evaluation: { type: 'weighted', config: {} } },
        now,
      );
      if (item.measuredProgress !== null) {
        drafts.push(
          draftEvent('item.updated', item.id, {
            becameContainer: true,
            clearedMeasuredProgress: item.measuredProgress,
          }),
        );
      }
      const createdIds: string[] = [];
      let order = childItemIds(next, item.id).length;
      for (const input of command.children) {
        const child = createItemRecord(
          input,
          { projectId: state.project.id, parentId: null, sortOrder: order },
          ctx,
        );
        const attached = linksForNewItem(next, child.id, input.systemIds);
        next = setItemParent(
          {
            ...next,
            items: { ...next.items, [child.id]: child },
            systemLinks: [...next.systemLinks, ...attached.links],
          },
          child.id,
          item.id,
        );
        createdIds.push(child.id);
        order += 1;
        drafts.push(
          draftEvent('item.created', child.id, {
            name: child.name,
            parentId: item.id,
            viaDecompose: true,
          }),
          ...attached.events,
        );
      }
      drafts.push(draftEvent('item.decomposed', item.id, { childIds: createdIds }));
      return commit(next, drafts, ctx);
    }

    case 'change_status': {
      assertWorkLeaseAvailable(state, command.nodeId, ctx, now);
      const entity = requireActiveEntity(state, command.nodeId);
      if (command.to === 'completed') {
        throw new DomainError(
          'INVALID_TRANSITION',
          '完成必须走 complete_node，以便校验验收条件',
          { nodeId: entity.id },
        );
      }
      if (command.to === 'cancelled') {
        throw new DomainError(
          'INVALID_TRANSITION',
          '取消必须走 cancel_node，以记录原因并处理级联',
          { nodeId: entity.id },
        );
      }
      assertTransition(entity.status, command.to, entity.id);
      const patch: Record<string, unknown> = { status: command.to };
      if (command.to === 'in_progress' && entity.status === 'completed') patch.completedAt = null;
      const next = patchEntity(state, entity.id, patch, now);
      return commit(
        next,
        [
          draftEvent(
            entityEvent(kindOf(state, entity.id), 'status_changed'),
            entity.id,
            { from: entity.status, to: command.to },
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'complete_node': {
      assertWorkLeaseAvailable(state, command.nodeId, ctx, now);
      const entity = requireActiveEntity(state, command.nodeId);
      if (entity.status !== 'review') {
        throw new DomainError(
          'INVALID_TRANSITION',
          `实体当前为 ${entity.status}，需先提交验收（change_status → review）才能完成`,
          { nodeId: entity.id, status: entity.status },
        );
      }
      if (kindOf(state, entity.id) === 'item' && latestWorkContract(state, entity.id) !== null) {
        const blocking = unacknowledgedBlockingDeviations(state, entity.id);
        if (blocking.deviations.length > 0) {
          const deviationText = blocking.deviations
            .map(
              (deviation) =>
                `${deviation.code}@${deviation.entityId} ${deviation.message}（关闭：${deviation.closeHint}）`,
            )
            .join('；');
          throw new DomainError(
            'WORK_CONTRACT_DEVIATION',
            `存在未确认的契约阻断偏差，不能接受完成：${deviationText}。` +
              `请运行 rdhub work ${entity.name} 查看对账并补齐事实，或改判 --verdict rework|redirect`,
            {
              nodeId: entity.id,
              itemId: entity.id,
              contractId: blocking.contractId,
              codes: [...blocking.codes],
              deviations: blocking.deviations,
            },
          );
        }
      }
      const calc = new ProjectCalculator(state);
      const acceptance = calc.acceptance(entity.id);
      if (!acceptance.accepted) {
        throw new DomainError(
          'ACCEPTANCE_NOT_MET',
          `验收未通过：${acceptance.reasons.join('；')}`,
          { nodeId: entity.id, ...acceptance },
        );
      }
      // 验收通过之后再看人声明的完成策略：默认空策略不改变任何行为。
      // 版本级要求只在版本目标上评估；事项 / 系统不为版本的体验、交付面或承诺证明负责。
      const completingVersion = kindOf(state, entity.id) === 'version';
      if (!completingVersion) {
        assertCompletionPolicySatisfied(state, entity);
      }
      if (kindOf(state, entity.id) === 'item') {
        const item = getItem(state, entity.id);
        if (item.type === RISK_ITEM_TYPE) {
          const conclusion = command.reason?.trim() ?? '';
          if (item.evidence.length === 0 && conclusion.length === 0) {
            throw new DomainError(
              'INVARIANT_VIOLATION',
              '关闭风险必须提供证据（submit_evidence）或明确结论（complete_node 的 reason）',
              { nodeId: item.id, evidenceCount: item.evidence.length },
            );
          }
        }
      }
      // 版本完成是交付决定：验收通过还不够，必须有一次针对当前 revision 的 ship 裁决。
      // 策略只在 ship 裁决之外加严：先看 ship，再看版本级要求；未满足不是 hold。
      if (completingVersion) {
        assertDeliveryShipCurrent(state, entity.id);
        assertCompletionPolicySatisfied(state, entity);
      }
      const next = patchEntity(
        state,
        entity.id,
        { status: 'completed', completedAt: now },
        now,
      );
      return commit(
        next,
        [
          draftEvent(
            entityEvent(kindOf(state, entity.id), 'completed'),
            entity.id,
            { from: 'review' },
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'reopen_node': {
      assertWorkLeaseAvailable(state, command.nodeId, ctx, now);
      const entity = requireActiveEntity(state, command.nodeId);
      if (entity.status !== 'completed') {
        throw new DomainError('INVALID_TRANSITION', `只有已完成实体可以重新打开：${entity.status}`, {
          nodeId: entity.id,
          status: entity.status,
        });
      }
      const kind = kindOf(state, entity.id);
      const patch: Record<string, unknown> = { status: 'in_progress', completedAt: null };
      // 返工次数只属于事项；系统与版本没有该字段，写入会在重载后丢失。
      if (kind === 'item') {
        patch.reopenedCount = getItem(state, entity.id).reopenedCount + 1;
      }
      const next = patchEntity(state, entity.id, patch, now);
      return commit(
        next,
        [
          draftEvent(
            entityEvent(kind, 'reopened'),
            entity.id,
            {},
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'cancel_node': {
      assertWorkLeaseAvailable(state, command.nodeId, ctx, now);
      if (command.nodeId === state.project.rootId) {
        throw new DomainError('ROOT_CONSTRAINT', '项目锚点版本不能取消', { nodeId: command.nodeId });
      }
      const entity = requireActiveEntity(state, command.nodeId);
      if (command.reason.trim().length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '取消必须给出原因', { nodeId: entity.id });
      }
      const kind = kindOf(state, entity.id);
      const targets = [entity.id];
      // 版本是事项容器，取消版本时必须一并取消其下的事项（逐节点产生事件）。
      if ((command.cascade ?? true) && (kind === 'item' || kind === 'version')) {
        const stack = [...childItemIds(state, entity.id)];
        while (stack.length > 0) {
          const current = stack.pop();
          if (current === undefined) break;
          targets.push(current);
          stack.push(...childItemIds(state, current));
        }
      }
      let next = state;
      const drafts: DraftEvent[] = [];
      for (const targetId of targets) {
        const target = getEntity(next, targetId);
        if (target.status === 'cancelled') continue;
        next = patchEntity(next, targetId, { status: 'cancelled' }, now);
        drafts.push(
          draftEvent(
            entityEvent(kindOf(next, targetId), 'cancelled'),
            targetId,
            { from: target.status, cascadeRoot: entity.id, cascaded: targetId !== entity.id },
            command.reason,
          ),
        );
      }
      if (drafts.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '目标实体已经是取消状态', { nodeId: entity.id });
      }
      return commit(next, drafts, ctx);
    }

    case 'delete_node': {
      assertWorkLeaseAvailable(state, command.nodeId, ctx, now);
      if (command.nodeId === state.project.rootId) {
        throw new DomainError('ROOT_CONSTRAINT', '项目锚点版本不能删除', { nodeId: command.nodeId });
      }
      const entity = requireActiveEntity(state, command.nodeId);
      if (entity.status !== 'draft' && entity.status !== 'not_started') {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          '只有 draft / not_started 实体可以删除；已开展的工作请使用 cancel_node 保留历史',
          { nodeId: entity.id, status: entity.status },
        );
      }
      const kind = kindOf(state, entity.id);
      if (kind === 'item') {
        if (childItemIds(state, entity.id).length > 0) {
          throw new DomainError('INVARIANT_VIOLATION', '不能删除仍有子事项的事项', {
            nodeId: entity.id,
          });
        }
        if (getItem(state, entity.id).evidence.length > 0) {
          throw new DomainError('INVARIANT_VIOLATION', '已有证据的事项不能删除，请取消', {
            nodeId: entity.id,
          });
        }
      }
      // 版本与事项口径一致：仍有子事项时拒绝删除，避免留下悬空的 item_parents。
      if (kind === 'version' && childItemIds(state, entity.id).length > 0) {
        throw new DomainError('INVARIANT_VIOLATION', '不能删除仍有子事项的版本', {
          nodeId: entity.id,
        });
      }
      const refs = state.dependencies.filter(
        (edge) => edge.prerequisiteId === entity.id || edge.dependentId === entity.id,
      );
      if (refs.length > 0) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          '实体仍在依赖关系中，请先移除依赖，避免悬空引用',
          { nodeId: entity.id, dependencies: refs },
        );
      }
      const systemRefs = state.systemLinks.filter(
        (link) => link.itemId === entity.id || link.systemId === entity.id,
      );
      if (systemRefs.length > 0) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          '实体仍在系统归属关系中，请先移除关联，避免悬空引用',
          { nodeId: entity.id, systemLinks: systemRefs },
        );
      }
      const next = patchEntity(state, entity.id, { deletedAt: now }, now);
      return commit(
        next,
        [draftEvent(entityEvent(kind, 'deleted'), entity.id, { name: entity.name }, command.reason ?? null)],
        ctx,
      );
    }

    case 'set_progress': {
      const item = requireActiveItem(state, command.nodeId);
      if (item.status === 'completed') {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          '已完成事项以状态为准；如需调整进度请先 reopen_node',
          { nodeId: item.id },
        );
      }
      if (item.status === 'cancelled') {
        throw new DomainError('INVARIANT_VIOLATION', '已取消事项不接受进度上报', {
          nodeId: item.id,
        });
      }
      if (childItemIds(state, item.id).length > 0) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          '容器事项的进度由子事项聚合，不允许人工上报',
          { nodeId: item.id },
        );
      }
      if (command.value !== null) validateProgressValue(command.value, item.id);
      const next = patchItem(state, item.id, { measuredProgress: command.value }, now);
      return commit(
        next,
        [
          draftEvent(
            'item.progress_changed',
            item.id,
            { from: item.measuredProgress, to: command.value },
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'set_weight': {
      const item = requireActiveItem(state, command.nodeId);
      validateWeight(command.weight, item.id);
      const next = patchItem(state, item.id, { weight: command.weight }, now);
      return commit(
        next,
        [draftEvent('item.weight_changed', item.id, { from: item.weight, to: command.weight })],
        ctx,
      );
    }

    case 'change_goal': {
      const entity = requireActiveEntity(state, command.nodeId);
      const goal = command.goal.trim();
      if (goal.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '目标不能为空', { nodeId: entity.id });
      }
      const kind = kindOf(state, entity.id);
      let from: string;
      let next: ProjectState;
      if (kind === 'item') {
        from = getItem(state, entity.id).goal;
        next = patchItem(state, entity.id, { goal }, now);
      } else {
        // 系统 / 版本没有 goal 字段，用描述承载「一句话目标」。
        from =
          kind === 'system'
            ? getSystem(state, entity.id).description
            : getVersion(state, entity.id).description;
        next = patchEntity(state, entity.id, { description: goal }, now);
      }
      return commit(
        next,
        [
          draftEvent(
            'goal.changed',
            entity.id,
            { kind, from, to: goal },
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'add_dependency': {
      const edge = {
        prerequisiteId: command.prerequisiteId,
        dependentId: command.dependentId,
      };
      assertDependencyEndpoints(state, edge);
      assertNoDependencyCycle(state, edge);
      const next: ProjectState = { ...state, dependencies: [...state.dependencies, edge] };
      return commit(next, [draftEvent('dependency.added', null, edge)], ctx);
    }

    case 'remove_dependency': {
      const exists = state.dependencies.some(
        (edge) =>
          edge.prerequisiteId === command.prerequisiteId &&
          edge.dependentId === command.dependentId,
      );
      if (!exists) {
        throw new DomainError('INVALID_ARGUMENT', '依赖边不存在', {
          prerequisiteId: command.prerequisiteId,
          dependentId: command.dependentId,
        });
      }
      const next: ProjectState = {
        ...state,
        dependencies: state.dependencies.filter(
          (edge) =>
            !(
              edge.prerequisiteId === command.prerequisiteId &&
              edge.dependentId === command.dependentId
            ),
        ),
      };
      return commit(
        next,
        [
          draftEvent('dependency.removed', null, {
            prerequisiteId: command.prerequisiteId,
            dependentId: command.dependentId,
          }),
        ],
        ctx,
      );
    }

    case 'link_system': {
      const item = requireActiveItem(state, command.nodeId);
      if (!isSystemNode(state, command.systemId)) {
        throw new DomainError('INVALID_ARGUMENT', `目标不是系统：${command.systemId}`, {
          systemId: command.systemId,
        });
      }
      const system = getSystem(state, command.systemId);
      if (item.id === system.id) {
        throw new DomainError('INVALID_ARGUMENT', '事项不能关联自身', { nodeId: item.id });
      }
      if (item.projectId !== system.projectId) {
        throw new DomainError('PROJECT_MISMATCH', '事项与系统不属于同一项目', {
          nodeId: item.id,
          systemId: system.id,
        });
      }
      const exists = state.systemLinks.some(
        (link) => link.itemId === item.id && link.systemId === system.id,
      );
      if (exists) {
        throw new DomainError('DUPLICATE', '该事项已关联此系统', {
          nodeId: item.id,
          systemId: system.id,
        });
      }
      const link = { itemId: item.id, systemId: system.id };
      return commit(
        { ...state, systemLinks: [...state.systemLinks, link] },
        [draftEvent('item.system_linked', item.id, link)],
        ctx,
      );
    }

    case 'unlink_system': {
      const exists = state.systemLinks.some(
        (link) => link.itemId === command.nodeId && link.systemId === command.systemId,
      );
      if (!exists) {
        throw new DomainError('INVALID_ARGUMENT', '系统归属关系不存在', {
          nodeId: command.nodeId,
          systemId: command.systemId,
        });
      }
      const next: ProjectState = {
        ...state,
        systemLinks: state.systemLinks.filter(
          (link) => !(link.itemId === command.nodeId && link.systemId === command.systemId),
        ),
      };
      return commit(
        next,
        [draftEvent('item.system_unlinked', command.nodeId, { systemId: command.systemId })],
        ctx,
      );
    }

    case 'link_system_relation': {
      const from = requireActiveEntity(state, command.fromSystemId);
      const to = requireActiveEntity(state, command.toSystemId);
      if (state.systems[from.id] === undefined) {
        throw new DomainError('INVALID_ARGUMENT', `不是系统：${from.id}`, { systemId: from.id });
      }
      if (state.systems[to.id] === undefined) {
        throw new DomainError('INVALID_ARGUMENT', `不是系统：${to.id}`, { systemId: to.id });
      }
      const kind = command.kind.trim();
      if (kind.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '关系类型不能为空', {});
      }
      if (from.id === to.id) {
        throw new DomainError('INVALID_ARGUMENT', '系统不能与自身建立关系', { systemId: from.id });
      }
      if (from.projectId !== to.projectId) {
        throw new DomainError('PROJECT_MISMATCH', '两个系统不属于同一项目', {
          fromSystemId: from.id,
          toSystemId: to.id,
        });
      }
      const exists = state.systemRelations.some(
        (relation) =>
          relation.fromSystemId === from.id &&
          relation.toSystemId === to.id &&
          relation.kind === kind,
      );
      if (exists) {
        throw new DomainError('DUPLICATE', '该系统关系已存在', {
          fromSystemId: from.id,
          toSystemId: to.id,
          kind,
        });
      }
      const relation = {
        projectId: state.project.id,
        fromSystemId: from.id,
        toSystemId: to.id,
        kind,
        note: command.note?.trim() ?? '',
        createdAt: now,
      };
      return commit(
        { ...state, systemRelations: [...state.systemRelations, relation] },
        [draftEvent('system.relation_added', from.id, relation)],
        ctx,
      );
    }

    case 'unlink_system_relation': {
      const kind = command.kind.trim();
      const exists = state.systemRelations.some(
        (relation) =>
          relation.fromSystemId === command.fromSystemId &&
          relation.toSystemId === command.toSystemId &&
          relation.kind === kind,
      );
      if (!exists) {
        throw new DomainError('INVALID_ARGUMENT', '系统关系不存在', {
          fromSystemId: command.fromSystemId,
          toSystemId: command.toSystemId,
          kind,
        });
      }
      const next: ProjectState = {
        ...state,
        systemRelations: state.systemRelations.filter(
          (relation) =>
            !(
              relation.fromSystemId === command.fromSystemId &&
              relation.toSystemId === command.toSystemId &&
              relation.kind === kind
            ),
        ),
      };
      return commit(
        next,
        [
          draftEvent('system.relation_removed', command.fromSystemId, {
            toSystemId: command.toSystemId,
            kind,
          }),
        ],
        ctx,
      );
    }

    case 'submit_evidence': {
      const entity = requireActiveEntity(state, command.nodeId);
      const kind = kindOf(state, entity.id);
      if (kind === 'version') {
        throw new DomainError('INVALID_ARGUMENT', '版本不接受证据', { nodeId: entity.id });
      }
      const uri = command.uri.trim();
      if (uri.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '证据必须包含 uri（链接或路径）', {
          nodeId: entity.id,
        });
      }
      const criteria = kind === 'item'
        ? getItem(state, entity.id).criteria
        : getSystem(state, entity.id).criteria;
      const criterionIds = command.criterionIds ?? [];
      for (const criterionId of criterionIds) {
        if (!criteria.some((criterion) => criterion.id === criterionId)) {
          throw new DomainError('NODE_NOT_FOUND', `验收条件不存在：${criterionId}`, {
            nodeId: entity.id,
            criterionId,
          });
        }
      }
      const evidence = {
        id: ctx.ids.next('evidence'),
        criterionIds: [...criterionIds],
        uri,
        description: command.description?.trim() ?? '',
        createdAt: now,
      };
      const nextCriteria = criteria.map((criterion) =>
        criterionIds.includes(criterion.id)
          ? {
              ...criterion,
              status: 'met' as const,
              evidenceIds: [...criterion.evidenceIds, evidence.id],
            }
          : criterion,
      );
      const patch = {
        evidence: [...(kind === 'item' ? getItem(state, entity.id).evidence : getSystem(state, entity.id).evidence), evidence],
        criteria: nextCriteria,
      };
      const next = kind === 'item'
        ? patchItem(state, entity.id, patch, now)
        : patchSystem(state, entity.id, patch, now);
      return commit(
        next,
        [
          draftEvent('evidence.submitted', entity.id, {
            evidenceId: evidence.id,
            uri,
            criteriaSatisfied: criterionIds,
          }),
        ],
        ctx,
      );
    }

    case 'set_criterion_status': {
      const entity = requireActiveEntity(state, command.nodeId);
      const kind = kindOf(state, entity.id);
      if (kind === 'version') {
        throw new DomainError('INVALID_ARGUMENT', '版本没有验收条件', { nodeId: entity.id });
      }
      const criteria = kind === 'item'
        ? getItem(state, entity.id).criteria
        : getSystem(state, entity.id).criteria;
      const criterion = criteria.find((c) => c.id === command.criterionId);
      if (!criterion) {
        throw new DomainError('NODE_NOT_FOUND', `验收条件不存在：${command.criterionId}`, {
          nodeId: entity.id,
        });
      }
      if (!['unknown', 'unmet', 'met'].includes(command.status)) {
        throw new DomainError('INVALID_ARGUMENT', `非法的验收状态：${command.status}`, {});
      }
      if (command.status === 'met' && criterion.evidenceIds.length === 0) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          '把验收条件标记为满足必须提交证据（submit_evidence）',
          { nodeId: entity.id, criterionId: criterion.id },
        );
      }
      const nextCriteria = criteria.map((c) =>
        c.id === criterion.id ? { ...c, status: command.status } : c,
      );
      const next = kind === 'item'
        ? patchItem(state, entity.id, { criteria: nextCriteria }, now)
        : patchSystem(state, entity.id, { criteria: nextCriteria }, now);
      return commit(
        next,
        [
          draftEvent('criterion.updated', entity.id, {
            criterionId: criterion.id,
            from: criterion.status,
            to: command.status,
          }),
        ],
        ctx,
      );
    }

    case 'add_criterion': {
      const entity = requireActiveEntity(state, command.nodeId);
      const kind = kindOf(state, entity.id);
      if (kind === 'version') {
        throw new DomainError('INVALID_ARGUMENT', '版本没有验收条件', { nodeId: entity.id });
      }
      const description = command.description.trim();
      if (description.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '验收条件描述不能为空', { nodeId: entity.id });
      }
      const criterion = buildCriteria(
        [{ description, required: command.required }],
        () => ctx.ids.next('criterion'),
      )[0]!;
      const criteria = kind === 'item'
        ? getItem(state, entity.id).criteria
        : getSystem(state, entity.id).criteria;
      const next = kind === 'item'
        ? patchItem(state, entity.id, { criteria: [...criteria, criterion] }, now)
        : patchSystem(state, entity.id, { criteria: [...criteria, criterion] }, now);
      return commit(
        next,
        [
          draftEvent('criterion.updated', entity.id, {
            criterionId: criterion.id,
            created: true,
            required: criterion.required,
          }),
        ],
        ctx,
      );
    }

    case 'update_criterion': {
      const entity = requireActiveEntity(state, command.nodeId);
      const kind = kindOf(state, entity.id);
      if (kind === 'version') {
        throw new DomainError('INVALID_ARGUMENT', '版本没有验收条件', { nodeId: entity.id });
      }
      const criteria = kind === 'item'
        ? getItem(state, entity.id).criteria
        : getSystem(state, entity.id).criteria;
      const criterion = criteria.find((c) => c.id === command.criterionId);
      if (!criterion) {
        throw new DomainError('NODE_NOT_FOUND', `验收条件不存在：${command.criterionId}`, {
          nodeId: entity.id,
          criterionId: command.criterionId,
        });
      }
      const description = command.description === undefined
        ? criterion.description
        : command.description.trim();
      if (description.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '验收条件描述不能为空', { nodeId: entity.id });
      }
      const changedText = description !== criterion.description;
      const nextCriteria = criteria.map((c) =>
        c.id === criterion.id
          ? {
              ...c,
              description,
              required: command.required ?? c.required,
              // 描述变化意味着验收口径变化，旧证据不再自动成立，退回未判定。
              ...(changedText ? { status: 'unknown' as CriterionStatus } : {}),
            }
          : c,
      );
      const next = kind === 'item'
        ? patchItem(state, entity.id, { criteria: nextCriteria }, now)
        : patchSystem(state, entity.id, { criteria: nextCriteria }, now);
      return commit(
        next,
        [
          draftEvent('criterion.updated', entity.id, {
            criterionId: criterion.id,
            description,
            required: command.required ?? criterion.required,
            resetStatus: changedText,
          }),
        ],
        ctx,
      );
    }

    case 'record_check': {
      const entity = requireActiveEntity(state, command.nodeId);
      const kind = kindOf(state, entity.id);
      if (kind === 'version') {
        throw new DomainError('INVALID_ARGUMENT', '版本没有验收条件', { nodeId: entity.id });
      }
      const criteria =
        kind === 'item' ? getItem(state, entity.id).criteria : getSystem(state, entity.id).criteria;
      const criterion = criteria.find((entry) => entry.id === command.criterionId);
      if (!criterion) {
        throw new DomainError('NODE_NOT_FOUND', `验收条件不存在：${command.criterionId}`, {
          nodeId: entity.id,
          criterionId: command.criterionId,
        });
      }
      const checkCommand = command.command.trim();
      if (checkCommand.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '检查命令不能为空', {
          nodeId: entity.id,
          criterionId: criterion.id,
        });
      }
      if (!Number.isInteger(command.exitCode)) {
        throw new DomainError('INVALID_ARGUMENT', `检查退出码必须是整数：${command.exitCode}`, {
          nodeId: entity.id,
          criterionId: criterion.id,
          exitCode: command.exitCode,
        });
      }
      if (command.output !== undefined && command.output.length > CHECK_OUTPUT_LIMIT) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `检查输出不能超过 ${CHECK_OUTPUT_LIMIT} 字符（CLI 只保留尾部；--no-output 可关闭）`,
          {
            nodeId: entity.id,
            criterionId: criterion.id,
            length: command.output.length,
            limit: CHECK_OUTPUT_LIMIT,
          },
        );
      }
      if (
        command.durationMs !== undefined &&
        (!Number.isInteger(command.durationMs) || command.durationMs < 0)
      ) {
        throw new DomainError('INVALID_ARGUMENT', `检查耗时必须是非负整数：${command.durationMs}`, {
          nodeId: entity.id,
          criterionId: criterion.id,
          durationMs: command.durationMs,
        });
      }
      return commit(
        state,
        [
          draftEvent('criterion.checked', entity.id, {
            criterionId: criterion.id,
            command: checkCommand,
            exitCode: command.exitCode,
            passed: command.exitCode === 0,
            output: command.output ?? null,
            timedOut: command.timedOut === true,
            durationMs: command.durationMs ?? null,
          }),
        ],
        ctx,
      );
    }

    case 'set_criterion_witness': {
      // 绑定是事实：只追加 criterion.witness_set，不改验收条件实体字段。
      const entity = requireActiveEntity(state, command.nodeId);
      const kind = kindOf(state, entity.id);
      if (kind === 'version') {
        throw new DomainError('INVALID_ARGUMENT', '版本没有验收条件', { nodeId: entity.id });
      }
      const criteria =
        kind === 'item' ? getItem(state, entity.id).criteria : getSystem(state, entity.id).criteria;
      const criterion = criteria.find((entry) => entry.id === command.criterionId);
      if (!criterion) {
        throw new DomainError('NODE_NOT_FOUND', `验收条件不存在：${command.criterionId}`, {
          nodeId: entity.id,
          criterionId: command.criterionId,
        });
      }
      let witnessCommand: string | null = null;
      if (command.command !== undefined && command.command !== null) {
        witnessCommand = command.command.trim();
        if (witnessCommand.length === 0) {
          throw new DomainError('INVALID_ARGUMENT', '见证命令不能为空；清除绑定请省略 command', {
            nodeId: entity.id,
            criterionId: criterion.id,
          });
        }
        if (witnessCommand.length > WITNESS_COMMAND_MAX_LENGTH) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `见证命令不能超过 ${WITNESS_COMMAND_MAX_LENGTH} 字：${witnessCommand.length}`,
            {
              nodeId: entity.id,
              criterionId: criterion.id,
              length: witnessCommand.length,
              limit: WITNESS_COMMAND_MAX_LENGTH,
            },
          );
        }
      }
      const expectedExitCode = command.expectedExitCode ?? 0;
      if (
        !Number.isInteger(expectedExitCode) ||
        expectedExitCode < WITNESS_EXPECTED_EXIT_MIN ||
        expectedExitCode > WITNESS_EXPECTED_EXIT_MAX
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `期望退出码必须是 ${WITNESS_EXPECTED_EXIT_MIN}–${WITNESS_EXPECTED_EXIT_MAX} 的整数：${expectedExitCode}`,
          { nodeId: entity.id, criterionId: criterion.id, expectedExitCode },
        );
      }
      const timeoutMs = command.timeoutMs ?? WITNESS_DEFAULT_TIMEOUT_MS;
      if (
        !Number.isInteger(timeoutMs) ||
        timeoutMs < WITNESS_TIMEOUT_MIN_MS ||
        timeoutMs > WITNESS_TIMEOUT_MAX_MS
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `见证超时必须是 ${WITNESS_TIMEOUT_MIN_MS}–${WITNESS_TIMEOUT_MAX_MS} 毫秒的整数：${timeoutMs}`,
          { nodeId: entity.id, criterionId: criterion.id, timeoutMs },
        );
      }
      const from =
        projectWitnesses(state, entity.id).find((entry) => entry.criterionId === criterion.id)
          ?.command ?? null;
      const payload: CriterionWitnessSetPayload = {
        nodeId: entity.id,
        criterionId: criterion.id,
        command: witnessCommand,
        expectedExitCode,
        timeoutMs,
        from,
      };
      return commit(
        state,
        [draftEvent('criterion.witness_set', entity.id, { ...payload })],
        ctx,
      );
    }

    case 'create_goal': {
      const content = command.content.trim();
      if (!content) throw new DomainError('INVALID_ARGUMENT', '目标内容不能为空', {});
      const parentGoalId = command.parentGoalId ?? null;
      if (parentGoalId !== null) requireGoal(state, parentGoalId);
      const versionId = assertGoalPlacement(state, command.scope, command.versionId ?? null);
      const itemIds = assertGoalItems(state, command.itemIds ?? []);
      const systemId = assertGoalSystem(state, command.systemId ?? null);
      const kind = command.kind ?? 'implementation';
      assertGoalKind(kind);
      const goal: GoalRecord = {
        id: ctx.ids.next('goal'),
        projectId: state.project.id,
        parentGoalId,
        name: validateName(command.name),
        content,
        status: 'draft',
        scope: command.scope,
        versionId,
        systemId,
        kind,
        itemIds,
        progress: null,
        removalKind: null,
        removalReason: null,
        createdAt: now,
        updatedAt: now,
      };
      return commit(
        { ...state, goals: { ...state.goals, [goal.id]: goal } },
        [draftEvent('goal.created', goal.id, { name: goal.name, scope: goal.scope, systemId, kind })],
        ctx,
      );
    }

    case 'update_goal': {
      const goal = requireGoal(state, command.goalId);
      const allowed = new Set([
        'name',
        'content',
        'status',
        'parentGoalId',
        'scope',
        'versionId',
        'systemId',
        'kind',
        'itemIds',
        'progress',
      ]);
      for (const key of Object.keys(command.patch)) {
        if (!allowed.has(key)) {
          throw new DomainError('INVALID_ARGUMENT', `update_goal 不允许修改 ${key}`, { key });
        }
      }
      const patch = command.patch;
      const name = patch.name === undefined ? goal.name : validateName(patch.name);
      let content = goal.content;
      if (patch.content !== undefined) {
        content = patch.content.trim();
        if (!content) throw new DomainError('INVALID_ARGUMENT', '目标内容不能为空', { goalId: goal.id });
      }
      const status = patch.status === undefined ? goal.status : patch.status;
      const parentGoalId = patch.parentGoalId === undefined ? goal.parentGoalId : patch.parentGoalId;
      if (parentGoalId !== null) requireGoal(state, parentGoalId);
      const scope = patch.scope ?? goal.scope;
      const versionId =
        patch.versionId !== undefined
          ? patch.versionId
          : patch.scope !== undefined
            ? null
            : goal.versionId;
      assertGoalPlacement(state, scope, versionId);
      const itemIds = patch.itemIds === undefined ? goal.itemIds : assertGoalItems(state, patch.itemIds);
      const systemId =
        patch.systemId === undefined ? goal.systemId : assertGoalSystem(state, patch.systemId);
      const kind = patch.kind === undefined ? goal.kind : patch.kind;
      assertGoalKind(kind);
      let progress = goal.progress;
      if (patch.progress !== undefined) {
        progress = patch.progress;
        if (progress !== null) validateProgressValue(progress, goal.id);
      }
      const nextGoal: GoalRecord = {
        ...goal,
        name,
        content,
        status,
        parentGoalId,
        scope,
        versionId,
        systemId,
        kind,
        itemIds,
        progress,
        updatedAt: now,
      };
      return commit(
        { ...state, goals: { ...state.goals, [goal.id]: nextGoal } },
        [draftEvent('goal.updated', goal.id, pickFields(patch, [...allowed]), command.reason ?? null)],
        ctx,
      );
    }

    case 'delete_goal': {
      const goal = requireGoal(state, command.goalId);
      if (!command.reason.trim()) {
        throw new DomainError('INVALID_ARGUMENT', '删除目标必须说明原因', { goalId: goal.id });
      }
      if (command.removalKind !== 'achieved' && command.removalKind !== 'redirected') {
        throw new DomainError('INVALID_ARGUMENT', 'removalKind 必须是 achieved 或 redirected', {
          removalKind: command.removalKind,
        });
      }
      const nextGoal: GoalRecord = {
        ...goal,
        status: 'cancelled',
        removalKind: command.removalKind,
        removalReason: command.reason,
        updatedAt: now,
      };
      return commit(
        { ...state, goals: { ...state.goals, [goal.id]: nextGoal } },
        [
          draftEvent(
            'goal.deleted',
            goal.id,
            { name: goal.name, removalKind: command.removalKind },
            command.reason,
          ),
        ],
        ctx,
      );
    }

    case 'link_goal_item':
    case 'unlink_goal_item': {
      const goal = requireGoal(state, command.goalId);
      const item = requireActiveItem(state, command.nodeId);
      const has = goal.itemIds.includes(item.id);
      if (command.type === 'link_goal_item' && has) {
        throw new DomainError('DUPLICATE', '事项已挂载该目标', { goalId: goal.id, nodeId: item.id });
      }
      if (command.type === 'unlink_goal_item' && !has) {
        throw new DomainError('INVALID_ARGUMENT', '事项未挂载该目标', { goalId: goal.id, nodeId: item.id });
      }
      const itemIds =
        command.type === 'link_goal_item'
          ? [...goal.itemIds, item.id]
          : goal.itemIds.filter((id) => id !== item.id);
      const nextGoal: GoalRecord = { ...goal, itemIds, updatedAt: now };
      return commit(
        { ...state, goals: { ...state.goals, [goal.id]: nextGoal } },
        [
          draftEvent(
            command.type === 'link_goal_item' ? 'goal.item_linked' : 'goal.item_unlinked',
            goal.id,
            { itemId: item.id },
          ),
        ],
        ctx,
      );
    }

    case 'set_item_active': {
      requireActiveItem(state, command.nodeId);
      const next = upsertItemActivity(state, command.nodeId, null, command.active, now);
      return commit(
        next,
        [
          draftEvent(
            command.active ? 'item.activated' : 'item.deactivated',
            command.nodeId,
            { active: command.active },
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'set_item_active_in_system': {
      requireActiveItem(state, command.nodeId);
      if (!isSystemNode(state, command.systemId)) {
        throw new DomainError('INVALID_ARGUMENT', `不是系统：${command.systemId}`, {
          systemId: command.systemId,
        });
      }
      if (
        !state.systemLinks.some(
          (link) => link.itemId === command.nodeId && link.systemId === command.systemId,
        )
      ) {
        throw new DomainError('INVALID_ARGUMENT', '事项未归属该系统，不能设置系统内活跃', {
          nodeId: command.nodeId,
          systemId: command.systemId,
        });
      }
      const next = upsertItemActivity(state, command.nodeId, command.systemId, command.active, now);
      return commit(
        next,
        [
          draftEvent(
            'item.active_in_system_changed',
            command.nodeId,
            { systemId: command.systemId, active: command.active },
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'set_project_direction': {
      const expectation = command.expectation.trim();
      if (!expectation) throw new DomainError('INVALID_ARGUMENT', '项目方向不能为空', {});
      const ownerId = state.project.id;
      const previous = findExpectation(state, 'project', ownerId);
      const record: VersionExpectationRecord = {
        id: previous?.id ?? ctx.ids.next('expectation'),
        projectId: state.project.id,
        ownerType: 'project',
        ownerId,
        current: expectation,
        history: [
          ...(previous?.history ?? []),
          { text: previous?.current ?? '', changedAt: now, reason: command.reason?.trim() ?? '' },
        ].filter((entry) => entry.text !== ''),
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      };
      return commit(
        upsertExpectation(state, record),
        [
          draftEvent(
            'project.direction_changed',
            ownerId,
            { from: previous?.current ?? null, to: expectation },
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'add_progress_record': {
      const item = requireActiveItem(state, command.nodeId);
      const content = command.content.trim();
      if (!content) {
        throw new DomainError('INVALID_ARGUMENT', '推进记录内容不能为空', { nodeId: item.id });
      }
      const deltas: GoalDelta[] = [];
      const goalPatches = new Map<string, { progress: number | null }>();
      for (const delta of command.goalDeltas ?? []) {
        const goal = requireGoal(state, delta.goalId);
        if (
          delta.before !== null &&
          delta.before !== undefined &&
          delta.before !== goal.progress
        ) {
          throw new DomainError(
            'INVARIANT_VIOLATION',
            `目标进度基线不一致：${goal.id}，当前 ${goal.progress ?? 'null'}，记录 ${delta.before}`,
            { goalId: goal.id, before: delta.before, actual: goal.progress },
          );
        }
        if (delta.after !== null) validateProgressValue(delta.after, goal.id);
        deltas.push({
          goalId: goal.id,
          goalName: goal.name,
          goalContent: goal.content,
          before: goal.progress,
          after: delta.after,
        });
        goalPatches.set(goal.id, { progress: delta.after });
      }
      const record: ProgressRecord = {
        id: ctx.ids.next('progress'),
        projectId: state.project.id,
        nodeId: item.id,
        kind: command.kind,
        content,
        outcome: command.outcome?.trim() ?? '',
        cognition: command.cognition?.trim() ?? '',
        decisions: command.decisions?.trim() ?? '',
        goalDeltas: deltas,
        createdAt: now,
        actorId: ctx.actor.id,
      };
      let next: ProjectState = {
        ...state,
        progressRecords: [...state.progressRecords, record],
      };
      const drafts = [
        draftEvent('progress_record.added', item.id, {
          recordId: record.id,
          kind: record.kind,
          goalDeltas: deltas,
        }),
      ];
      for (const [goalId, patch] of goalPatches) {
        const goal = requireGoal(next, goalId);
        const nextGoal: GoalRecord = { ...goal, progress: patch.progress, updatedAt: now };
        next = { ...next, goals: { ...next.goals, [goalId]: nextGoal } };
        drafts.push(draftEvent('goal.updated', goalId, { progress: patch.progress }, '推进记录更新'));
      }
      return commit(next, drafts, ctx);
    }

    case 'set_version_expectation': {
      const version = requireVersion(state, command.versionId);
      const expectation = command.expectation.trim();
      if (!expectation) {
        throw new DomainError('INVALID_ARGUMENT', '版本预期不能为空', { versionId: version.id });
      }
      const previous = findExpectation(state, 'version', version.id);
      const record: VersionExpectationRecord = {
        id: previous?.id ?? ctx.ids.next('expectation'),
        projectId: state.project.id,
        ownerType: 'version',
        ownerId: version.id,
        current: expectation,
        history: [
          ...(previous?.history ?? []),
          { text: previous?.current ?? '', changedAt: now, reason: command.reason?.trim() ?? '' },
        ].filter((entry) => entry.text !== ''),
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      };
      return commit(
        upsertExpectation(state, record),
        [
          draftEvent(
            'version.expectation_changed',
            version.id,
            { from: previous?.current ?? null, to: expectation },
            command.reason ?? null,
          ),
        ],
        ctx,
      );
    }

    case 'record_proposal': {
      // 提案只追加事实事件，不改任何实体；完整命令留在 payload，供后续批准复查。
      const payload = assertProposalDraft(command, state.events);
      const drafts: DraftEvent[] = [
        draftEvent('plan.proposed', null, { ...payload }, payload.reason),
      ];
      // 代批守卫：只有 Agent 记录且当前授权完全覆盖时才在同一命令内追加批准。
      // 守卫失败只保留普通提案：不报错、不改提案内容；两条事件共享同一个 revision。
      if (ctx.actor.type === 'agent') {
        const delegated = delegatedApprovalFor(state, payload);
        if (delegated !== null) {
          drafts.push(
            draftEvent(
              'plan.approved',
              null,
              {
                proposalId: payload.proposalId,
                planId: payload.planId,
                baselineRevision: payload.baselineRevision,
                reason: delegated.reason,
                delegatedBy: delegated.source,
              },
              delegated.reason,
            ),
          );
        }
      }
      return commit(state, drafts, ctx);
    }

    case 'resolve_proposal': {
      // 裁决与应用分开提交：这里只写 plan.approved / plan.rejected，不执行提案命令。
      if (ctx.plan) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          '裁决命令必须单独提交，不能携带 planId（裁决与应用分开）',
          { planId: ctx.plan.id },
        );
      }
      const resolution = assertProposalResolution(state, command);
      return commit(
        state,
        [draftEvent(resolution.eventType, null, resolution.payload, resolution.reason)],
        ctx,
      );
    }

    case 'record_conclusion': {
      const text = command.text.trim();
      if (text.length === 0 || text.length > 2000) {
        throw new DomainError('INVALID_ARGUMENT', `结论文本去空白后必须是 1–2000 字：${text.length}`, {
          length: text.length,
        });
      }
      if (!CONCLUSION_KINDS.has(command.kind)) {
        throw new DomainError('INVALID_ARGUMENT', `结论 kind 非法：${String(command.kind)}`, {
          kind: command.kind,
        });
      }
      const scopeId = assertConclusionScope(state, command.scope, command.scopeId);
      const conclusionId = ctx.ids.next('conclusion');
      const targets: string[] = [];
      const seen = new Set<string>();
      for (const raw of command.supersedes ?? []) {
        const id = raw.trim();
        if (id.length === 0) {
          throw new DomainError('INVALID_ARGUMENT', 'supersedes 不能包含空 id', {});
        }
        if (id === conclusionId) {
          throw new DomainError('INVALID_ARGUMENT', '结论不能取代自身', {
            conclusionId,
          });
        }
        if (seen.has(id)) {
          throw new DomainError('DUPLICATE', `supersedes 重复引用：${id}`, { conclusionId: id });
        }
        seen.add(id);
        targets.push(id);
      }
      assertNoConclusionCycle(state, conclusionId, targets);
      if (targets.length > 0) {
        const entries = new Map(projectMemoryEntries(state).map((entry) => [entry.id, entry]));
        for (const id of targets) {
          const entry = entries.get(id);
          if (entry === undefined) {
            throw new DomainError(
              'NODE_NOT_FOUND',
              `结论不存在：${id}（只能引用当前项目的有效结论）`,
              { conclusionId: id },
            );
          }
          if (entry.status !== 'active') {
            throw new DomainError(
              'INVALID_ARGUMENT',
              `只能取代有效结论：${id}（当前 ${entry.status}）`,
              { conclusionId: id, status: entry.status },
            );
          }
        }
      }
      const reason = command.reason?.trim() ?? '';
      const eventReason = reason.length === 0 ? null : reason;
      return commit(
        state,
        [
          draftEvent(
            'conclusion.recorded',
            scopeId,
            {
              conclusionId,
              kind: command.kind,
              text,
              scope: command.scope,
              scopeId,
              supersedes: targets,
              reason: eventReason,
            },
            eventReason,
          ),
        ],
        ctx,
      );
    }

    case 'record_delivery': {
      // 裁决是快照事实：只追加一条 delivery.recorded，不改任何实体字段。
      const version = state.versions[command.versionId];
      if (version === undefined || version.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${command.versionId}`, {
          versionId: command.versionId,
        });
      }
      if (version.status === 'cancelled') {
        throw new DomainError('INVALID_ARGUMENT', '已取消版本不能记录交付裁决', {
          versionId: version.id,
          status: version.status,
        });
      }
      if (version.status === 'completed') {
        throw new DomainError('INVALID_ARGUMENT', '已完成版本不能记录交付裁决', {
          versionId: version.id,
          status: version.status,
        });
      }
      if (command.decision !== 'ship' && command.decision !== 'hold') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `裁决 decision 非法：${String(command.decision)}`,
          { decision: command.decision },
        );
      }
      const reason = command.reason.trim();
      if (reason.length === 0 || reason.length > DELIVERY_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `裁决原因去空白后必须是 1–${DELIVERY_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: DELIVERY_REASON_MAX_LENGTH },
        );
      }
      const review = buildDeliveryReview(state, version.id, { generatedAt: now });
      const snapshot = deliveryDecisionSnapshot(review);
      return commit(
        state,
        [
          draftEvent(
            'delivery.recorded',
            version.id,
            {
              deliveryId: ctx.ids.next('delivery'),
              versionId: version.id,
              decision: command.decision,
              reason,
              reviewedRevision: state.project.revision,
              blocking: snapshot.blocking,
              warning: snapshot.warning,
              findingKeys: snapshot.findingKeys,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_risk_disposition': {
      // 处置是审计事实：只追加一条 risk.disposition_recorded，不改风险字段或状态。
      const risk = state.items[command.riskId];
      if (risk === undefined || risk.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `风险不存在或已删除：${command.riskId}`, {
          riskId: command.riskId,
        });
      }
      if (risk.type !== RISK_ITEM_TYPE) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `只有风险事项可以记录处置：${command.riskId}（type=${risk.type}）`,
          { riskId: risk.id, type: risk.type },
        );
      }
      if (risk.status === 'completed' || risk.status === 'cancelled') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `已完成或已取消的风险不能再记录处置：${risk.name}（${risk.status}）`,
          { riskId: risk.id, status: risk.status },
        );
      }
      if (!RISK_DISPOSITION_DECISIONS.includes(command.decision)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `处置 decision 非法：${String(command.decision)}（可选 accept / mitigate / watch）`,
          { decision: command.decision },
        );
      }
      const reason = command.reason.trim();
      if (reason.length === 0 || reason.length > RISK_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `处置原因去空白后必须是 1–${RISK_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: RISK_REASON_MAX_LENGTH },
        );
      }
      const reviewAt = command.reviewAt === undefined ? null : command.reviewAt.trim();
      if (reviewAt !== null && !isRiskReviewDate(reviewAt)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `复核日期必须是 YYYY-MM-DD 的真实日期：${command.reviewAt}`,
          { reviewAt: command.reviewAt },
        );
      }
      return commit(
        state,
        [
          draftEvent(
            'risk.disposition_recorded',
            risk.id,
            {
              dispositionId: ctx.ids.next('riskdisposition'),
              riskId: risk.id,
              decision: command.decision,
              reason,
              reviewAt,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'resolve_finding': {
      // 处置是决定事实：只追加一条 finding.resolved，不改事项 / 条件 / 证据 / 进度。
      const findingId = command.findingId?.trim() ?? '';
      if (findingId.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '发现 id 不能为空', {});
      }
      const finding = findFinding(state, findingId);
      if (finding === null) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `发现不存在或不属于当前项目：${findingId}`,
          { findingId },
        );
      }
      if (!FINDING_RESOLUTIONS.includes(command.resolution)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `处置 resolution 非法：${String(command.resolution)}（可选 fixed / accepted / deferred / invalid）`,
          { resolution: command.resolution },
        );
      }
      const reason = command.reason.trim();
      if (reason.length === 0 || reason.length > FINDING_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `处置原因去空白后必须是 1–${FINDING_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: FINDING_REASON_MAX_LENGTH },
        );
      }
      const item = finding.itemId === null ? undefined : state.items[finding.itemId];
      const evidenceId =
        command.evidenceId === undefined ? null : command.evidenceId.trim();
      if (evidenceId !== null) {
        if (evidenceId.length === 0) {
          throw new DomainError('INVALID_ARGUMENT', '证据 id 不能为空', { findingId });
        }
        if (item === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `发现对应事项不存在：${finding.itemId ?? '未知'}`, {
            findingId,
            itemId: finding.itemId,
          });
        }
        const criterion = item.criteria.find((entry) => entry.id === finding.criterionId);
        if (criterion === undefined) {
          throw new DomainError(
            'NODE_NOT_FOUND',
            `验收条件不存在：${finding.criterionId}`,
            { findingId, itemId: item.id, criterionId: finding.criterionId },
          );
        }
        const evidence = item.evidence.find((entry) => entry.id === evidenceId);
        if (evidence === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `证据不存在：${evidenceId}`, {
            findingId,
            itemId: item.id,
            evidenceId,
          });
        }
        if (!criterion.evidenceIds.includes(evidenceId)) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `证据不属于该条件：${evidenceId}（条件 ${finding.criterionId}）`,
            { findingId, itemId: item.id, criterionId: finding.criterionId, evidenceId },
          );
        }
      }
      const changeId = command.changeId === undefined ? null : command.changeId.trim();
      if (changeId !== null) {
        if (changeId.length === 0) {
          throw new DomainError('INVALID_ARGUMENT', '改动 id 不能为空', { findingId });
        }
        if (item === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `发现对应事项不存在：${finding.itemId ?? '未知'}`, {
            findingId,
            itemId: finding.itemId,
          });
        }
        const change = projectChanges(state).find((entry) => entry.changeId === changeId);
        if (change === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `改动不存在：${changeId}`, {
            findingId,
            itemId: item.id,
            changeId,
          });
        }
        if (change.itemId !== item.id) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `改动不属于该事项：${changeId}（属于 ${change.itemId}）`,
            { findingId, itemId: item.id, changeId, changeItemId: change.itemId },
          );
        }
      }
      const reviewAt = command.reviewAt === undefined ? null : command.reviewAt.trim();
      if (reviewAt !== null && command.resolution !== 'deferred') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `只有 deferred 处置可以设置复核日期：${command.resolution}`,
          { resolution: command.resolution, reviewAt: command.reviewAt },
        );
      }
      if (reviewAt !== null && !isFindingReviewDate(reviewAt)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `复核日期必须是 YYYY-MM-DD 的真实日期：${command.reviewAt}`,
          { reviewAt: command.reviewAt },
        );
      }
      return commit(
        state,
        [
          draftEvent(
            'finding.resolved',
            finding.itemId,
            {
              resolutionId: ctx.ids.next('findingresolution'),
              findingId: finding.findingId,
              itemId: finding.itemId,
              criterionId: finding.criterionId,
              reviewEventId: finding.reviewEventId,
              resolution: command.resolution,
              reason,
              evidenceId,
              changeId,
              reviewAt,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_review': {
      // 审查结论是快照事实：只追加一条 review.recorded，不改事项状态或字段。
      const item = state.items[command.itemId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.itemId}`, {
          itemId: command.itemId,
        });
      }
      if (item.status === 'completed' || item.status === 'cancelled') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `已完成或已取消的事项不能再记录审查：${item.name}（${item.status}）`,
          { itemId: item.id, status: item.status },
        );
      }
      if (command.verdict !== 'approve' && command.verdict !== 'reject') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `审查 verdict 非法：${String(command.verdict)}（可选 approve / reject）`,
          { verdict: command.verdict },
        );
      }
      const reason = command.reason.trim();
      if (reason.length === 0 || reason.length > REVIEW_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `审查原因去空白后必须是 1–${REVIEW_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: REVIEW_REASON_MAX_LENGTH },
        );
      }
      const findings: ReviewFinding[] = [];
      const seenCriteria = new Set<string>();
      const changes =
        (command.findings ?? []).some((finding) => finding.changeId !== undefined)
          ? projectChanges(state)
          : [];
      for (const raw of command.findings ?? []) {
        const criterionId = raw.criterionId?.trim() ?? '';
        const criterion = item.criteria.find((entry) => entry.id === criterionId);
        if (criterion === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `验收条件不存在：${raw.criterionId}`, {
            itemId: item.id,
            criterionId: raw.criterionId,
          });
        }
        if (seenCriteria.has(criterionId)) {
          throw new DomainError('DUPLICATE', `同一验收条件重复发现：${criterionId}`, {
            itemId: item.id,
            criterionId,
          });
        }
        seenCriteria.add(criterionId);
        if (!REVIEW_FINDING_STATUSES.includes(raw.status)) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `审查发现状态非法：${String(raw.status)}（可选 pass / fail / blocked / concern）`,
            { criterionId, status: raw.status },
          );
        }
        const kind = raw.kind ?? 'other';
        if (!REVIEW_FINDING_KINDS.includes(kind)) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `审查发现类型非法：${String(raw.kind)}（可选 evidence / check / counterexample / drift / other）`,
            { criterionId, kind: raw.kind },
          );
        }
        const evidenceId = raw.evidenceId === undefined ? undefined : raw.evidenceId.trim();
        if (evidenceId !== undefined) {
          if (evidenceId.length === 0) {
            throw new DomainError('INVALID_ARGUMENT', '证据 id 不能为空', { criterionId });
          }
          const evidence = item.evidence.find((entry) => entry.id === evidenceId);
          if (evidence === undefined) {
            throw new DomainError('NODE_NOT_FOUND', `证据不存在：${evidenceId}`, {
              itemId: item.id,
              criterionId,
              evidenceId,
            });
          }
          if (!criterion.evidenceIds.includes(evidenceId)) {
            throw new DomainError(
              'INVALID_ARGUMENT',
              `证据不属于该条件：${evidenceId}（条件 ${criterionId}）`,
              { itemId: item.id, criterionId, evidenceId },
            );
          }
        }
        const changeId = raw.changeId === undefined ? undefined : raw.changeId.trim();
        if (changeId !== undefined) {
          if (changeId.length === 0) {
            throw new DomainError('INVALID_ARGUMENT', '改动 id 不能为空', { criterionId });
          }
          const change = changes.find((entry) => entry.changeId === changeId);
          if (change === undefined) {
            throw new DomainError('NODE_NOT_FOUND', `改动不存在：${changeId}`, {
              itemId: item.id,
              criterionId,
              changeId,
            });
          }
          if (change.itemId !== item.id) {
            throw new DomainError(
              'INVALID_ARGUMENT',
              `改动不属于该事项：${changeId}（属于 ${change.itemId}）`,
              { itemId: item.id, criterionId, changeId, changeItemId: change.itemId },
            );
          }
        }
        findings.push({
          criterionId,
          status: raw.status,
          kind,
          ...(evidenceId === undefined ? {} : { evidenceId }),
          ...(changeId === undefined ? {} : { changeId }),
          note: raw.note?.trim() ?? '',
        });
      }
      if (command.verdict === 'approve') {
        const blocking = findings.filter(
          (finding) => finding.status === 'fail' || finding.status === 'blocked',
        );
        if (blocking.length > 0) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `approve 不能携带 fail / blocked 发现：${blocking
              .map((finding) => finding.criterionId)
              .join('、')}`,
            { criterionIds: blocking.map((finding) => finding.criterionId) },
          );
        }
      }
      // 独立性由事实算出并快照：与该事项此前最近一条完成性事件的 actor 比较。
      // 只陈述操作者是否相同，不评价审查质量，也不阻止任何命令。
      const independence = reviewIndependenceFor(state, item.id, ctx.actor.id);
      return commit(
        state,
        [
          draftEvent(
            'review.recorded',
            item.id,
            {
              reviewId: ctx.ids.next('review'),
              itemId: item.id,
              verdict: command.verdict,
              reason,
              reviewedRevision: state.project.revision,
              findings,
              criteria: item.criteria.map((criterion) => ({
                criterionId: criterion.id,
                status: criterion.status,
              })),
              ...independence,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'retract_conclusion': {
      const reason = command.reason.trim();
      if (reason.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '撤回结论必须给出原因', {});
      }
      const entries = new Map(projectMemoryEntries(state).map((entry) => [entry.id, entry]));
      const entry = entries.get(command.conclusionId);
      if (entry === undefined) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `结论不存在：${command.conclusionId}（只能引用当前项目的结论）`,
          { conclusionId: command.conclusionId },
        );
      }
      if (entry.kind !== 'conclusion') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `只能撤回显式结论：${command.conclusionId}（来源 ${entry.source.type}）`,
          { conclusionId: command.conclusionId, source: entry.source.type },
        );
      }
      if (entry.status !== 'active') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `只能撤回有效结论：${command.conclusionId}（当前 ${entry.status}）`,
          { conclusionId: command.conclusionId, status: entry.status },
        );
      }
      return commit(
        state,
        [
          draftEvent(
            'conclusion.retracted',
            null,
            { conclusionId: entry.id, reason },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_assumption_review': {
      // 审查是快照事实：只追加 assumption.reviewed，不改假设文本或任何实体字段。
      const conclusionId = command.conclusionId.trim();
      if (conclusionId.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '假设 id 不能为空', {});
      }
      const entries = new Map(projectMemoryEntries(state).map((entry) => [entry.id, entry]));
      const target = entries.get(conclusionId);
      if (target === undefined) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `结论不存在：${conclusionId}（只能引用当前项目的结论）`,
          { conclusionId },
        );
      }
      if (target.kind !== 'conclusion' || target.conclusionKind !== 'assumption') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `不是假设：${conclusionId}（来源 ${target.source.type}` +
            `${target.conclusionKind === null ? '' : `/${target.conclusionKind}`}）`,
          { conclusionId, source: target.source.type, kind: target.conclusionKind },
        );
      }
      if (target.status === 'retracted') {
        throw new DomainError('INVALID_ARGUMENT', `假设已撤回：${conclusionId}`, {
          conclusionId,
          status: target.status,
        });
      }
      if (!ASSUMPTION_REVIEW_STATUSES.includes(command.status)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `审查 status 非法：${String(command.status)}（可选 confirmed / refuted）`,
          { status: command.status },
        );
      }
      const reason = command.reason.trim();
      if (reason.length === 0 || reason.length > ASSUMPTION_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `审查原因去空白后必须是 1–${ASSUMPTION_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: ASSUMPTION_REASON_MAX_LENGTH },
        );
      }
      const evidence = command.evidence === undefined ? null : command.evidence.trim();
      if (
        evidence !== null &&
        (evidence.length === 0 || evidence.length > ASSUMPTION_EVIDENCE_MAX_LENGTH)
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `证据去空白后必须是 1–${ASSUMPTION_EVIDENCE_MAX_LENGTH} 字：${evidence.length}`,
          { length: evidence.length, limit: ASSUMPTION_EVIDENCE_MAX_LENGTH },
        );
      }
      return commit(
        state,
        [
          draftEvent(
            'assumption.reviewed',
            null,
            {
              conclusionId: target.id,
              status: command.status,
              reason,
              evidence,
              reviewedRevision: state.project.revision,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_change': {
      // 改动记录是审计事实：只追加一条 change.recorded，不改事项状态或字段。
      const item = state.items[command.itemId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.itemId}`, {
          itemId: command.itemId,
        });
      }
      const normalized = normalizeRecordedChange({
        commit: command.commit,
        summary: command.summary,
        files: command.files,
        ...(command.totals === undefined ? {} : { totals: command.totals }),
      });
      const duplicate = projectChanges(state).find(
        (record) => record.itemId === item.id && record.commit === normalized.commit,
      );
      if (duplicate !== undefined) {
        throw new DomainError(
          'CHANGE_ALREADY_RECORDED',
          `该事项已记录同一 commit：${item.name} · ${normalized.commit}`,
          { itemId: item.id, commit: normalized.commit, changeId: duplicate.changeId },
        );
      }
      return commit(
        state,
        [
          draftEvent(
            'change.recorded',
            item.id,
            {
              changeId: ctx.ids.next('change'),
              itemId: item.id,
              itemName: item.name,
              commit: normalized.commit,
              summary: normalized.summary,
              files: normalized.files,
              stats: normalized.stats,
              filesTruncated: normalized.filesTruncated,
            },
            normalized.summary,
          ),
        ],
        ctx,
      );
    }

    case 'declare_item_paths': {
      // 路径声明是审计事实：只追加一条 item.paths_declared，不改事项状态或字段。
      const item = state.items[command.itemId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.itemId}`, {
          itemId: command.itemId,
        });
      }
      const paths = normalizeDeclaredPaths(command.paths);
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > REALITY_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `声明原因去空白后必须是 1–${REALITY_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: REALITY_REASON_MAX_LENGTH },
        );
      }
      return commit(
        state,
        [
          draftEvent(
            'item.paths_declared',
            item.id,
            { itemId: item.id, paths, reason },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_inquiry': {
      // 问询是待回答的事实：只追加 inquiry.recorded，不改任何实体或进度。
      const scopeId = assertInquiryScope(state, command.scope, command.scopeId);
      const question = typeof command.question === 'string' ? command.question.trim() : '';
      if (question.length === 0 || question.length > INQUIRY_QUESTION_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `问题去空白后必须是 1–${INQUIRY_QUESTION_MAX_LENGTH} 字：${question.length}`,
          { length: question.length, limit: INQUIRY_QUESTION_MAX_LENGTH },
        );
      }
      const rawOptions = command.options ?? [];
      if (rawOptions.length === 0 || rawOptions.length > INQUIRY_OPTION_LIMIT) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `选项必须是 1–${INQUIRY_OPTION_LIMIT} 条：${rawOptions.length}`,
          { count: rawOptions.length, limit: INQUIRY_OPTION_LIMIT },
        );
      }
      const options: Array<{ label: string; tradeoff: string | null }> = [];
      const labels = new Set<string>();
      for (const [index, raw] of rawOptions.entries()) {
        const label = raw?.label?.trim() ?? '';
        if (label.length === 0 || label.length > INQUIRY_OPTION_LABEL_MAX_LENGTH) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `选项标签去空白后必须是 1–${INQUIRY_OPTION_LABEL_MAX_LENGTH} 字：第 ${index} 条 ${label.length}`,
            { index, length: label.length, limit: INQUIRY_OPTION_LABEL_MAX_LENGTH },
          );
        }
        if (labels.has(label)) {
          throw new DomainError('DUPLICATE', `选项标签重复：${label}`, { index, label });
        }
        labels.add(label);
        const rawTradeoff = raw?.tradeoff;
        const tradeoff =
          rawTradeoff === undefined || rawTradeoff === null
            ? null
            : typeof rawTradeoff === 'string'
              ? rawTradeoff.trim()
              : '';
        if (
          tradeoff !== null &&
          (tradeoff.length === 0 || tradeoff.length > INQUIRY_OPTION_TRADEOFF_MAX_LENGTH)
        ) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `选项取舍去空白后必须是 1–${INQUIRY_OPTION_TRADEOFF_MAX_LENGTH} 字：第 ${index} 条 ${tradeoff.length}`,
            { index, length: tradeoff.length, limit: INQUIRY_OPTION_TRADEOFF_MAX_LENGTH },
          );
        }
        options.push({ label, tradeoff });
      }
      const recommendationIndex = command.recommendationIndex;
      if (recommendationIndex !== undefined) {
        if (
          !Number.isInteger(recommendationIndex) ||
          recommendationIndex < 0 ||
          recommendationIndex >= options.length
        ) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `建议下标必须是 0–${options.length - 1} 的整数：${String(recommendationIndex)}`,
            { recommendationIndex, optionCount: options.length },
          );
        }
      }
      if (typeof command.blocking !== 'boolean') {
        throw new DomainError('INVALID_ARGUMENT', 'blocking 必须是布尔值', {
          blocking: command.blocking,
        });
      }
      return commit(
        state,
        [
          draftEvent('inquiry.recorded', scopeId, {
            inquiryId: ctx.ids.next('inquiry'),
            scope: command.scope,
            scopeId,
            question,
            options,
            recommendationIndex: recommendationIndex ?? null,
            blocking: command.blocking,
          }),
        ],
        ctx,
      );
    }

    case 'answer_inquiry': {
      // 回答是决定事实：只追加一条 inquiry.answered；同一问询只能回答一次。
      const inquiryId =
        typeof command.inquiryId === 'string' ? command.inquiryId.trim() : '';
      if (inquiryId.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '问询 id 不能为空', {});
      }
      const inquiry = findInquiry(state, inquiryId);
      if (inquiry === null) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `问询不存在或不属于当前项目：${inquiryId}`,
          { inquiryId },
        );
      }
      if (inquiry.answer !== null) {
        throw new DomainError(
          'DUPLICATE',
          `问询已回答，不能重复回答：${inquiryId}`,
          { inquiryId, answeredRevision: inquiry.answer.answeredRevision },
        );
      }
      const optionIndex = command.optionIndex;
      if (optionIndex !== undefined) {
        if (
          !Number.isInteger(optionIndex) ||
          optionIndex < 0 ||
          optionIndex >= inquiry.options.length
        ) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `选项下标必须是 0–${Math.max(0, inquiry.options.length - 1)} 的整数：${String(optionIndex)}`,
            { optionIndex, optionCount: inquiry.options.length },
          );
        }
      }
      const text =
        command.text === undefined
          ? null
          : typeof command.text === 'string'
            ? command.text.trim()
            : '';
      if (
        text !== null &&
        (text.length === 0 || text.length > INQUIRY_ANSWER_TEXT_MAX_LENGTH)
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `回答文本去空白后必须是 1–${INQUIRY_ANSWER_TEXT_MAX_LENGTH} 字：${text.length}`,
          { length: text.length, limit: INQUIRY_ANSWER_TEXT_MAX_LENGTH },
        );
      }
      if (optionIndex === undefined && text === null) {
        throw new DomainError('INVALID_ARGUMENT', 'optionIndex 与 text 至少提供一个', {
          inquiryId,
        });
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > INQUIRY_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `回答原因去空白后必须是 1–${INQUIRY_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: INQUIRY_REASON_MAX_LENGTH },
        );
      }
      return commit(
        state,
        [
          draftEvent(
            'inquiry.answered',
            inquiry.scopeId,
            {
              inquiryId,
              optionIndex: optionIndex ?? null,
              text,
              reason,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_alignment': {
      // 对账是快照事实：只追加一条 alignment.recorded，不改目标、事项或版本字段。
      const version = state.versions[command.versionId];
      if (version === undefined || version.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${command.versionId}`, {
          versionId: command.versionId,
        });
      }
      if (version.status === 'cancelled') {
        throw new DomainError('INVALID_ARGUMENT', '已取消版本不能记录对账', {
          versionId: version.id,
          status: version.status,
        });
      }

      const delivery = version.description.trim();
      const promise =
        typeof command.promise === 'string' ? command.promise.trim() : null;
      if (promise === null || promise !== delivery) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `承诺与当前版本交付不一致：当前交付为「${delivery}」`,
          {
            versionId: version.id,
            promise: promise ?? command.promise,
            current: delivery,
          },
        );
      }

      if (
        !Array.isArray(command.clauses) ||
        command.clauses.length < 1 ||
        command.clauses.length > ALIGNMENT_CLAUSE_LIMIT
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `子句必须是 1–${ALIGNMENT_CLAUSE_LIMIT} 条：${
            Array.isArray(command.clauses) ? command.clauses.length : '非数组'
          }`,
          { count: Array.isArray(command.clauses) ? command.clauses.length : null },
        );
      }

      const versionGoalIds = new Set(
        alignmentVersionGoals(state, version.id).map((goal) => goal.id),
      );
      const clauses: AlignmentClauseRecord[] = [];
      const keys = new Set<string>();
      const referencedGoalIds = new Set<string>();

      for (const [index, raw] of command.clauses.entries()) {
        const key = typeof raw?.key === 'string' ? raw.key.trim() : '';
        if (!isAlignmentKey(key)) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `第 ${index} 条子句 key 必须是去空白后 1–${ALIGNMENT_KEY_MAX_LENGTH} 位字母、数字、点、下划线或连字符：${key}`,
            { index, key },
          );
        }
        if (keys.has(key)) {
          throw new DomainError('DUPLICATE', `子句 key 重复：${key}`, { index, key });
        }
        keys.add(key);

        const text = typeof raw?.text === 'string' ? raw.text.trim() : '';
        if (text.length === 0 || text.length > ALIGNMENT_TEXT_MAX_LENGTH) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `第 ${index} 条子句文本去空白后必须是 1–${ALIGNMENT_TEXT_MAX_LENGTH} 字：${text.length}`,
            { index, length: text.length, limit: ALIGNMENT_TEXT_MAX_LENGTH },
          );
        }

        if (!Array.isArray(raw?.goalIds)) {
          throw new DomainError('INVALID_ARGUMENT', `第 ${index} 条子句 goalIds 必须是数组`, {
            index,
          });
        }
        if (raw.goalIds.length > ALIGNMENT_CLAUSE_GOAL_LIMIT) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `第 ${index} 条子句最多引用 ${ALIGNMENT_CLAUSE_GOAL_LIMIT} 个目标：${raw.goalIds.length}`,
            { index, count: raw.goalIds.length, limit: ALIGNMENT_CLAUSE_GOAL_LIMIT },
          );
        }

        const goalIds: string[] = [];
        for (const rawGoalId of raw.goalIds) {
          const goalId = typeof rawGoalId === 'string' ? rawGoalId.trim() : '';
          if (goalId.length === 0) {
            throw new DomainError('INVALID_ARGUMENT', `第 ${index} 条子句包含空目标引用`, {
              index,
            });
          }
          if (referencedGoalIds.has(goalId)) {
            throw new DomainError('DUPLICATE', `目标被重复引用：${goalId}`, {
              index,
              goalId,
            });
          }
          const goal = state.goals?.[goalId];
          if (goal === undefined) {
            throw new DomainError('NODE_NOT_FOUND', `目标不存在：${goalId}`, {
              index,
              goalId,
            });
          }
          if (goal.status === 'cancelled') {
            throw new DomainError('INVALID_ARGUMENT', `目标已取消：${goalId}`, {
              index,
              goalId,
              status: goal.status,
            });
          }
          if (!versionGoalIds.has(goal.id)) {
            throw new DomainError(
              'INVALID_ARGUMENT',
              `目标不属于该版本：${goalId}（版本 ${version.id}）`,
              { index, goalId, versionId: version.id, goalVersionId: goal.versionId },
            );
          }
          referencedGoalIds.add(goal.id);
          goalIds.push(goal.id);
        }

        const rawNote = raw?.note;
        if (rawNote !== undefined && rawNote !== null && typeof rawNote !== 'string') {
          throw new DomainError('INVALID_ARGUMENT', `第 ${index} 条子句 note 必须是字符串`, {
            index,
          });
        }
        const note =
          typeof rawNote === 'string' && rawNote.trim().length > 0
            ? rawNote.trim()
            : null;

        clauses.push({ key, text, goalIds, note });
      }

      const rawSupportGoals = command.supportGoals ?? [];
      if (!Array.isArray(rawSupportGoals)) {
        throw new DomainError('INVALID_ARGUMENT', 'supportGoals 必须是数组', {});
      }
      const supportGoals: AlignmentSupportGoalRecord[] = [];
      for (const [index, raw] of rawSupportGoals.entries()) {
        const goalId = typeof raw?.goalId === 'string' ? raw.goalId.trim() : '';
        if (goalId.length === 0) {
          throw new DomainError('INVALID_ARGUMENT', `第 ${index} 条支撑目标缺少 goalId`, {
            index,
          });
        }
        if (referencedGoalIds.has(goalId)) {
          throw new DomainError('DUPLICATE', `支撑目标已在子句或前文引用：${goalId}`, {
            index,
            goalId,
          });
        }
        const goal = state.goals?.[goalId];
        if (goal === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `目标不存在：${goalId}`, {
            index,
            goalId,
          });
        }
        if (goal.status === 'cancelled') {
          throw new DomainError('INVALID_ARGUMENT', `目标已取消：${goalId}`, {
            index,
            goalId,
            status: goal.status,
          });
        }
        if (!versionGoalIds.has(goal.id)) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `目标不属于该版本：${goalId}（版本 ${version.id}）`,
            { index, goalId, versionId: version.id, goalVersionId: goal.versionId },
          );
        }
        const supportReason =
          typeof raw?.reason === 'string' ? raw.reason.trim() : '';
        if (
          supportReason.length === 0 ||
          supportReason.length > ALIGNMENT_SUPPORT_REASON_MAX_LENGTH
        ) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `第 ${index} 条支撑理由去空白后必须是 1–${ALIGNMENT_SUPPORT_REASON_MAX_LENGTH} 字：${supportReason.length}`,
            { index, length: supportReason.length, limit: ALIGNMENT_SUPPORT_REASON_MAX_LENGTH },
          );
        }
        referencedGoalIds.add(goal.id);
        supportGoals.push({ goalId: goal.id, reason: supportReason });
      }

      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > ALIGNMENT_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `对账原因去空白后必须是 1–${ALIGNMENT_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: ALIGNMENT_REASON_MAX_LENGTH },
        );
      }

      return commit(
        state,
        [
          draftEvent(
            'alignment.recorded',
            version.id,
            {
              alignmentId: ctx.ids.next('alignment'),
              versionId: version.id,
              promise,
              clauses,
              supportGoals,
              reason,
              reviewedRevision: state.project.revision,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_scope_change': {
      // 范围决定是事实：只追加一条 scope.changed，不改版本、目标、事项或预期。
      const version = state.versions[command.versionId];
      if (version === undefined || version.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${command.versionId}`, {
          versionId: command.versionId,
        });
      }

      const targetKind = command.targetKind;
      if (!(SCOPE_TARGET_KINDS as readonly string[]).includes(targetKind)) {
        throw new DomainError('INVALID_ARGUMENT', `未知目标种类：${String(targetKind)}`, {
          targetKind,
          allowed: [...SCOPE_TARGET_KINDS],
        });
      }
      const targetId = typeof command.targetId === 'string' ? command.targetId.trim() : '';
      if (targetId.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '范围决定的目标 id 不能为空', {
          versionId: version.id,
          targetKind,
        });
      }
      const targetSnapshot =
        typeof command.targetSnapshot === 'string' ? command.targetSnapshot.trim() : '';
      if (targetSnapshot.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '范围决定的目标快照不能为空', {
          versionId: version.id,
          targetKind,
          targetId,
        });
      }
      const resolution = command.resolution;
      if (!(SCOPE_RESOLUTIONS as readonly string[]).includes(resolution)) {
        throw new DomainError('INVALID_ARGUMENT', `未知范围决定：${String(resolution)}`, {
          resolution,
          allowed: [...SCOPE_RESOLUTIONS],
        });
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > SCOPE_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `范围决定理由去空白后必须是 1–${SCOPE_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: SCOPE_REASON_MAX_LENGTH },
        );
      }

      if (targetKind === 'clause') {
        const latest = latestAlignment(state, version.id);
        if (latest === null) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `版本尚未记录对账，不能对子句记录范围决定：${version.name}`,
            { versionId: version.id, targetKind, targetId },
          );
        }
        const clause = latest.clauses.find((entry) => entry.key === targetId);
        if (clause === undefined) {
          throw new DomainError(
            'NODE_NOT_FOUND',
            `最新对账中不存在子句：${targetId}（版本 ${version.name}）`,
            { versionId: version.id, targetKind, targetId },
          );
        }
        if (clause.text !== targetSnapshot) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `子句快照不匹配：${targetId} 当前文本为「${clause.text}」`,
            {
              versionId: version.id,
              targetKind,
              targetId,
              targetSnapshot,
              current: clause.text,
            },
          );
        }
      } else {
        const goal = state.goals?.[targetId];
        if (goal === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `目标不存在：${targetId}`, {
            versionId: version.id,
            targetKind,
            targetId,
          });
        }
        if (goal.scope !== 'version' || goal.versionId !== version.id) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `目标不属于该版本：${targetId}（版本 ${version.name}）`,
            {
              versionId: version.id,
              targetKind,
              targetId,
              goalScope: goal.scope,
              goalVersionId: goal.versionId,
            },
          );
        }
        if (goal.status === 'cancelled') {
          throw new DomainError('INVALID_ARGUMENT', `目标已取消：${targetId}`, {
            versionId: version.id,
            targetId,
            status: goal.status,
          });
        }
        if (goal.name !== targetSnapshot) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `目标快照不匹配：${targetId} 当前名称为「${goal.name}」`,
            {
              versionId: version.id,
              targetKind,
              targetId,
              targetSnapshot,
              current: goal.name,
            },
          );
        }
      }

      const duplicate = scopeDecisions(state).find(
        (entry) =>
          entry.versionId === version.id &&
          entry.targetKind === targetKind &&
          entry.targetId === targetId &&
          entry.resolution === resolution &&
          entry.targetSnapshot === targetSnapshot,
      );
      if (duplicate !== undefined) {
        throw new DomainError(
          'DUPLICATE',
          `同一目标同一结论的重复决定：${targetKind}:${targetId} → ${resolution}`,
          {
            versionId: version.id,
            targetKind,
            targetId,
            resolution,
            decisionId: duplicate.decisionId,
          },
        );
      }

      return commit(
        state,
        [
          draftEvent(
            'scope.changed',
            version.id,
            {
              decisionId: ctx.ids.next('scope-decision'),
              versionId: version.id,
              targetKind,
              targetId,
              targetSnapshot,
              resolution,
              reason,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_work_contract': {
      // 契约是记录事实：只追加一条 work.contract_recorded，不改事项、条件或状态。
      const item = state.items[command.itemId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.itemId}`, {
          itemId: command.itemId,
        });
      }
      if (item.status === 'cancelled') {
        throw new DomainError('INVALID_ARGUMENT', `已取消事项不能记录回合契约：${item.name}`, {
          itemId: item.id,
          status: item.status,
        });
      }
      if (item.status === 'completed') {
        throw new DomainError('INVALID_ARGUMENT', `已完成事项不能记录回合契约：${item.name}`, {
          itemId: item.id,
          status: item.status,
        });
      }

      const rawCriteria = command.criteriaIds;
      if (
        !Array.isArray(rawCriteria) ||
        rawCriteria.length < 1 ||
        rawCriteria.length > WORK_CONTRACT_CRITERIA_LIMIT
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `契约验收条件必须是 1–${WORK_CONTRACT_CRITERIA_LIMIT} 条：${
            Array.isArray(rawCriteria) ? rawCriteria.length : '非数组'
          }`,
          {
            itemId: item.id,
            count: Array.isArray(rawCriteria) ? rawCriteria.length : null,
            limit: WORK_CONTRACT_CRITERIA_LIMIT,
          },
        );
      }
      const criteriaIds: string[] = [];
      const seenCriteria = new Set<string>();
      for (const raw of rawCriteria) {
        const criterionId = typeof raw === 'string' ? raw.trim() : '';
        if (criterionId.length === 0) {
          throw new DomainError('INVALID_ARGUMENT', '契约验收条件不能包含空 id', {
            itemId: item.id,
          });
        }
        if (seenCriteria.has(criterionId)) {
          throw new DomainError('DUPLICATE', `契约验收条件重复：${criterionId}`, {
            itemId: item.id,
            criterionId,
          });
        }
        if (!item.criteria.some((criterion) => criterion.id === criterionId)) {
          throw new DomainError(
            'NODE_NOT_FOUND',
            `验收条件不属于该事项：${criterionId}（事项 ${item.id}）`,
            { itemId: item.id, criterionId },
          );
        }
        seenCriteria.add(criterionId);
        criteriaIds.push(criterionId);
      }

      const intent = typeof command.intent === 'string' ? command.intent.trim() : '';
      if (intent.length === 0 || intent.length > WORK_CONTRACT_INTENT_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `契约意图去空白后必须是 1–${WORK_CONTRACT_INTENT_MAX_LENGTH} 字：${intent.length}`,
          { length: intent.length, limit: WORK_CONTRACT_INTENT_MAX_LENGTH },
        );
      }
      const stopConditions = contractTexts(
        '停止条件',
        command.stopConditions,
        WORK_CONTRACT_STOP_LIMIT,
        1,
      );
      const assumptions = contractTexts(
        '假设',
        command.assumptions,
        WORK_CONTRACT_ASSUMPTION_LIMIT,
        0,
      );
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > WORK_CONTRACT_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `契约原因去空白后必须是 1–${WORK_CONTRACT_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: WORK_CONTRACT_REASON_MAX_LENGTH },
        );
      }

      return commit(
        state,
        [
          draftEvent(
            'work.contract_recorded',
            item.id,
            {
              contractId: ctx.ids.next('contract'),
              itemId: item.id,
              criteriaIds,
              intent,
              stopConditions,
              assumptions,
              reason,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'acknowledge_work_deviation': {
      // 偏差确认是决定事实：只追加一条 work.deviation_acknowledged，不改任何实体或状态。
      const item = state.items[command.itemId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.itemId}`, {
          itemId: command.itemId,
        });
      }
      if (item.status === 'completed') {
        throw new DomainError('INVALID_ARGUMENT', `已完成事项不能确认偏差：${item.name}`, {
          itemId: item.id,
          status: item.status,
        });
      }
      if (item.status === 'cancelled') {
        throw new DomainError('INVALID_ARGUMENT', `已取消事项不能确认偏差：${item.name}`, {
          itemId: item.id,
          status: item.status,
        });
      }
      const code = command.code;
      if (!(WORK_RECONCILE_CODES as readonly string[]).includes(code)) {
        throw new DomainError('INVALID_ARGUMENT', `未知契约偏差 code：${String(code)}`, {
          itemId: item.id,
          code,
        });
      }
      const entityId = typeof command.entityId === 'string' ? command.entityId.trim() : '';
      if (entityId.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '偏差来源实体 id 不能为空', {
          itemId: item.id,
        });
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > WORK_DEVIATION_ACK_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `偏差确认原因去空白后必须是 1–${WORK_DEVIATION_ACK_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: WORK_DEVIATION_ACK_REASON_MAX_LENGTH },
        );
      }

      const reconcile = buildWorkReconcile(state, item.id);
      if (reconcile.contractStatus === 'none' || reconcile.contractId === null) {
        throw new DomainError('INVALID_ARGUMENT', `事项尚未记录回合契约，不能确认偏差：${item.name}`, {
          itemId: item.id,
          contractId: null,
        });
      }
      const deviation = reconcile.deviations.find(
        (entry) => entry.code === code && entry.entityId === entityId,
      );
      if (deviation === undefined) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `当前契约下不存在该偏差：${code}@${entityId}（事项 ${item.name}）`,
          {
            itemId: item.id,
            contractId: reconcile.contractId,
            code,
            entityId,
          },
        );
      }

      return commit(
        state,
        [
          draftEvent(
            'work.deviation_acknowledged',
            item.id,
            {
              ackId: ctx.ids.next('ack'),
              itemId: item.id,
              contractId: reconcile.contractId,
              code,
              entityId,
              reason,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'claim_work': {
      // 认领是租约事实：只追加一条 work.claimed，不改事项字段、状态、进度或验收。
      const item = state.items[command.nodeId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.nodeId}`, {
          nodeId: command.nodeId,
        });
      }
      if (item.status === 'completed') {
        throw new DomainError('INVALID_ARGUMENT', `已完成事项不能认领：${item.name}`, {
          nodeId: item.id,
          status: item.status,
        });
      }
      if (item.status === 'cancelled') {
        throw new DomainError('INVALID_ARGUMENT', `已取消事项不能认领：${item.name}`, {
          nodeId: item.id,
          status: item.status,
        });
      }

      const ttlMinutes = command.ttlMinutes ?? WORK_LEASE_TTL_DEFAULT_MINUTES;
      if (
        !Number.isInteger(ttlMinutes) ||
        ttlMinutes < WORK_LEASE_TTL_MIN_MINUTES ||
        ttlMinutes > WORK_LEASE_TTL_MAX_MINUTES
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `租约时长必须是 ${WORK_LEASE_TTL_MIN_MINUTES}–${WORK_LEASE_TTL_MAX_MINUTES} 分钟的整数：${String(
            command.ttlMinutes,
          )}`,
          {
            ttlMinutes: command.ttlMinutes ?? null,
            min: WORK_LEASE_TTL_MIN_MINUTES,
            max: WORK_LEASE_TTL_MAX_MINUTES,
          },
        );
      }

      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > WORK_LEASE_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `认领原因去空白后必须是 1–${WORK_LEASE_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: WORK_LEASE_REASON_MAX_LENGTH },
        );
      }

      const rawSession = command.session ?? ctx.actor.id;
      const session = typeof rawSession === 'string' ? rawSession.trim() : '';
      if (session.length === 0 || session.length > WORK_LEASE_SESSION_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `会话标签去空白后必须是 1–${WORK_LEASE_SESSION_MAX_LENGTH} 字：${session.length}`,
          { length: session.length, limit: WORK_LEASE_SESSION_MAX_LENGTH },
        );
      }

      const current = activeWorkLease(state, item.id, now);
      if (current !== null) {
        throw new DomainError(
          'WORK_LEASED',
          `事项已有有效租约：${item.name}（${current.leaseId}）由 ${current.actorId} 持有，` +
            `会话 ${current.session}，过期 ${current.expiresAt}`,
          {
            nodeId: item.id,
            leaseId: current.leaseId,
            holder: current.actorId,
            holderType: current.actorType,
            session: current.session,
            expiresAt: current.expiresAt,
            baseRevision: current.baseRevision,
          },
        );
      }

      const nowMs = Date.parse(now);
      if (!Number.isFinite(nowMs)) {
        throw new DomainError('INVALID_ARGUMENT', `时钟时间不合法：${String(now)}`, { now });
      }
      // 只有紧邻的上一条租约已过期时才作为本次认领的来源；
      // 已交还 / 更早的历史租约不再被接替。
      const previousLeases = projectWorkLeases(state, now, {
        itemId: item.id,
        limit: WORK_LEASE_LIST_MAX_LIMIT,
      }).leases;
      let latestLease = previousLeases[0] ?? null;
      for (const lease of previousLeases) {
        if (latestLease === null || lease.projectRevision > latestLease.projectRevision) {
          latestLease = lease;
        }
      }
      const fromLeaseId = latestLease?.status === 'expired' ? latestLease.leaseId : null;

      return commit(
        state,
        [
          draftEvent(
            'work.claimed',
            item.id,
            {
              leaseId: ctx.ids.next('lease'),
              nodeId: item.id,
              session,
              baseRevision: state.project.revision,
              expiresAt: new Date(nowMs + ttlMinutes * 60_000).toISOString(),
              fromLeaseId,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'release_work': {
      // 交还是租约事实：只追加一条 work.lease_released，不改事项或任何实体字段。
      const item = state.items[command.nodeId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.nodeId}`, {
          nodeId: command.nodeId,
        });
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > WORK_LEASE_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `交还原因去空白后必须是 1–${WORK_LEASE_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: WORK_LEASE_REASON_MAX_LENGTH },
        );
      }

      const lease = activeWorkLease(state, item.id, now);
      if (lease === null) {
        const latest =
          projectWorkLeases(state, now, {
            itemId: item.id,
            limit: WORK_LEASE_LIST_MAX_LIMIT,
          }).leases[0] ?? null;
        throw new DomainError(
          'WORK_LEASE_NOT_FOUND',
          latest === null
            ? `事项没有租约：${item.name}`
            : `事项没有有效租约（最新 ${latest.leaseId} 状态 ${latest.status}）：${item.name}`,
          {
            nodeId: item.id,
            latestLeaseId: latest?.leaseId ?? null,
            latestStatus: latest?.status ?? null,
          },
        );
      }

      const owned = lease.actorId === ctx.actor.id;
      const requestedForce = command.force === true;
      if (!owned && (ctx.actor.type !== 'user' || !requestedForce)) {
        throw new DomainError(
          'WORK_LEASE_NOT_OWNER',
          `租约不属于当前操作者：持有人 ${lease.actorId}（${lease.actorType}），` +
            `当前 ${ctx.actor.id}（${ctx.actor.type}）` +
            (ctx.actor.type === 'user'
              ? '；人可以加 --force 强制交还'
              : '；Agent 只能交还自己的租约'),
          {
            nodeId: item.id,
            leaseId: lease.leaseId,
            holder: lease.actorId,
            holderType: lease.actorType,
            actorId: ctx.actor.id,
            actorType: ctx.actor.type,
          },
        );
      }

      return commit(
        state,
        [
          draftEvent(
            'work.lease_released',
            item.id,
            {
              leaseId: lease.leaseId,
              nodeId: item.id,
              reason,
              // 只有非持有人由人强制交还才算 forced；持有人自己交还只是普通释放。
              forced: !owned,
            },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_experience': {
      // 体验观察是事实：只追加一条 experience.recorded，不改版本字段、状态或进度。
      const version = state.versions[command.versionId];
      if (version === undefined || version.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${command.versionId}`, {
          versionId: command.versionId,
        });
      }
      if (version.status === 'cancelled') {
        throw new DomainError('INVALID_ARGUMENT', `已取消版本不能记录体验观察：${version.name}`, {
          versionId: version.id,
          status: version.status,
        });
      }
      const scenarioKey =
        typeof command.scenarioKey === 'string' ? command.scenarioKey.trim() : '';
      if (!isExperienceScenarioKey(scenarioKey)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `scenarioKey 必须是去空白后 1–${EXPERIENCE_SCENARIO_KEY_MAX_LENGTH} 位字母、数字、点、下划线或连字符：${scenarioKey}`,
          { scenarioKey: command.scenarioKey },
        );
      }
      const title = typeof command.title === 'string' ? command.title.trim() : '';
      if (title.length === 0 || title.length > EXPERIENCE_TITLE_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `体验标题去空白后必须是 1–${EXPERIENCE_TITLE_MAX_LENGTH} 字：${title.length}`,
          { length: title.length, limit: EXPERIENCE_TITLE_MAX_LENGTH },
        );
      }
      const expectation =
        typeof command.expectation === 'string' ? command.expectation.trim() : '';
      if (expectation.length === 0 || expectation.length > EXPERIENCE_EXPECTATION_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `体验预期去空白后必须是 1–${EXPERIENCE_EXPECTATION_MAX_LENGTH} 字：${expectation.length}`,
          { length: expectation.length, limit: EXPERIENCE_EXPECTATION_MAX_LENGTH },
        );
      }
      const description =
        typeof command.description === 'string' ? command.description.trim() : '';
      if (description.length === 0 || description.length > EXPERIENCE_DESCRIPTION_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `体验说明去空白后必须是 1–${EXPERIENCE_DESCRIPTION_MAX_LENGTH} 字：${description.length}`,
          { length: description.length, limit: EXPERIENCE_DESCRIPTION_MAX_LENGTH },
        );
      }
      if (!isExperienceOutcome(command.outcome)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `outcome 非法：${String(command.outcome)}（可选 ${EXPERIENCE_OUTCOMES.join(' / ')}）`,
          { outcome: command.outcome },
        );
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > EXPERIENCE_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `体验原因去空白后必须是 1–${EXPERIENCE_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: EXPERIENCE_REASON_MAX_LENGTH },
        );
      }
      const payload: ExperienceRecordedPayload = {
        experienceId: ctx.ids.next('experience'),
        versionId: version.id,
        scenarioKey,
        title,
        expectation,
        description,
        outcome: command.outcome,
        reason,
        reviewedRevision: state.project.revision,
      };
      return commit(
        state,
        [draftEvent('experience.recorded', version.id, { ...payload }, reason)],
        ctx,
      );
    }

    case 'record_source': {
      // 来源是事实：只追加一条 source.recorded，不改任何实体字段、状态或进度。
      const title = typeof command.title === 'string' ? command.title.trim() : '';
      if (title.length === 0 || title.length > SOURCE_TITLE_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `来源标题去空白后必须是 1–${SOURCE_TITLE_MAX_LENGTH} 字：${title.length}`,
          { field: 'title', length: title.length, limit: SOURCE_TITLE_MAX_LENGTH },
        );
      }
      const text = typeof command.text === 'string' ? command.text.trim() : '';
      if (text.length === 0 || text.length > SOURCE_TEXT_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `来源文本去空白后必须是 1–${SOURCE_TEXT_MAX_LENGTH} 字：${text.length}`,
          { field: 'text', length: text.length, limit: SOURCE_TEXT_MAX_LENGTH },
        );
      }
      let uri: string | null = null;
      if (command.uri !== undefined) {
        if (typeof command.uri !== 'string') {
          throw new DomainError('INVALID_ARGUMENT', '来源地址 uri 必须是字符串', {
            field: 'uri',
          });
        }
        const trimmed = command.uri.trim();
        if (trimmed.length === 0 || trimmed.length > SOURCE_URI_MAX_LENGTH) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `来源地址 uri 去空白后必须是 1–${SOURCE_URI_MAX_LENGTH} 字：${trimmed.length}`,
            { field: 'uri', length: trimmed.length, limit: SOURCE_URI_MAX_LENGTH },
          );
        }
        uri = trimmed;
      }
      let reason: string | null = null;
      if (command.reason !== undefined) {
        if (typeof command.reason !== 'string') {
          throw new DomainError('INVALID_ARGUMENT', '来源原因 reason 必须是字符串', {
            field: 'reason',
          });
        }
        const trimmed = command.reason.trim();
        if (trimmed.length > SOURCE_REASON_MAX_LENGTH) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `来源原因 reason 去空白后不能超过 ${SOURCE_REASON_MAX_LENGTH} 字：${trimmed.length}`,
            { field: 'reason', length: trimmed.length, limit: SOURCE_REASON_MAX_LENGTH },
          );
        }
        reason = trimmed.length === 0 ? null : trimmed;
      }
      const payload: SourceRecordedPayload = {
        sourceId: ctx.ids.next('source'),
        title,
        text,
        uri,
        chunking: SOURCE_CHUNKING_VERSION,
        reason,
      };
      return commit(
        state,
        [draftEvent('source.recorded', null, { ...payload }, payload.reason)],
        ctx,
      );
    }

    case 'record_requirement': {
      // 论证是事实：只追加一条 requirement.recorded，不改版本字段、状态或进度。
      const version = state.versions[command.versionId];
      if (version === undefined || version.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${command.versionId}`, {
          versionId: command.versionId,
        });
      }
      if (version.status === 'cancelled') {
        throw new DomainError('INVALID_ARGUMENT', `已取消版本不能记录需求论证：${version.name}`, {
          versionId: version.id,
          status: version.status,
        });
      }
      if (!isRequirementKind(command.kind)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `论证 kind 非法：${String(command.kind)}（可选 problem / evidence / boundary / alternative / assumption）`,
          { kind: command.kind },
        );
      }
      const text = typeof command.text === 'string' ? command.text.trim() : '';
      if (text.length === 0 || text.length > REQUIREMENT_TEXT_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `论证文本去空白后必须是 1–${REQUIREMENT_TEXT_MAX_LENGTH} 字：${text.length}`,
          { length: text.length, limit: REQUIREMENT_TEXT_MAX_LENGTH },
        );
      }
      const refs = requirementRefs(command.refs, 'refs');
      const supersedes = requirementRefs(command.supersedes, 'supersedes');
      const requirementId = ctx.ids.next('requirement');
      const active = new Set(
        requirementEntriesOfVersion(state, version.id)
          .filter((entry) => entry.status === 'active')
          .map((entry) => entry.requirementId),
      );
      for (const target of supersedes) {
        if (target === requirementId) {
          throw new DomainError('INVALID_ARGUMENT', '论证不能取代自身', { requirementId });
        }
        if (!active.has(target)) {
          throw new DomainError(
            'NODE_NOT_FOUND',
            `supersedes 只能引用当前有效论证：${target}（版本 ${version.name}）`,
            { versionId: version.id, requirementId: target },
          );
        }
      }
      assertNoRequirementCycle(state, version.id, requirementId, supersedes);
      const falsify = typeof command.falsify === 'string' ? command.falsify.trim() : '';
      if (falsify.length > REQUIREMENT_FALSIFY_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `可证伪条件去空白后不能超过 ${REQUIREMENT_FALSIFY_MAX_LENGTH} 字：${falsify.length}`,
          { length: falsify.length, limit: REQUIREMENT_FALSIFY_MAX_LENGTH },
        );
      }
      if (command.kind === 'assumption' && falsify.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', 'assumption 必须给出可证伪条件（falsify）', {
          kind: command.kind,
        });
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length > REQUIREMENT_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `论证原因去空白后不能超过 ${REQUIREMENT_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: REQUIREMENT_REASON_MAX_LENGTH },
        );
      }
      const payload: RequirementRecordedPayload = {
        requirementId,
        versionId: version.id,
        kind: command.kind,
        text,
        refs,
        falsify: falsify.length === 0 ? null : falsify,
        supersedes,
        reason: reason.length === 0 ? null : reason,
      };
      return commit(
        state,
        [draftEvent('requirement.recorded', version.id, { ...payload }, payload.reason)],
        ctx,
      );
    }

    case 'record_challenge': {
      // 反证尝试是事实：只追加 challenge.recorded，不改事项状态、字段、条件、证据或进度。
      const item = state.items[command.itemId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.itemId}`, {
          itemId: command.itemId,
        });
      }
      const criterionId = typeof command.criterionId === 'string' ? command.criterionId.trim() : '';
      if (criterionId.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '验收条件 id 不能为空', { itemId: item.id });
      }
      if (!item.criteria.some((criterion) => criterion.id === criterionId)) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `验收条件不属于该事项：${criterionId}（事项 ${item.id}）`,
          { itemId: item.id, criterionId },
        );
      }
      if (!isChallengeMethod(command.method)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `method 非法：${String(command.method)}（可选 ${CHALLENGE_METHODS.join(' / ')}）`,
          { itemId: item.id, method: command.method },
        );
      }
      if (!isChallengeOutcome(command.outcome)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `outcome 非法：${String(command.outcome)}（可选 ${CHALLENGE_OUTCOMES.join(' / ')}）`,
          { itemId: item.id, outcome: command.outcome },
        );
      }
      const attempt = typeof command.attempt === 'string' ? command.attempt.trim() : '';
      if (attempt.length === 0 || attempt.length > CHALLENGE_ATTEMPT_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `尝试 attempt 去空白后必须是 1–${CHALLENGE_ATTEMPT_MAX_LENGTH} 字：${attempt.length}`,
          { length: attempt.length, limit: CHALLENGE_ATTEMPT_MAX_LENGTH },
        );
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > CHALLENGE_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `原因 reason 去空白后必须是 1–${CHALLENGE_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: CHALLENGE_REASON_MAX_LENGTH },
        );
      }
      const rawEvidenceIds = command.evidenceIds ?? [];
      if (!Array.isArray(rawEvidenceIds)) {
        throw new DomainError('INVALID_ARGUMENT', 'evidenceIds 必须是数组', { itemId: item.id });
      }
      if (rawEvidenceIds.length > CHALLENGE_EVIDENCE_LIMIT) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `evidenceIds 不能超过 ${CHALLENGE_EVIDENCE_LIMIT} 条：${rawEvidenceIds.length}`,
          { itemId: item.id, count: rawEvidenceIds.length, limit: CHALLENGE_EVIDENCE_LIMIT },
        );
      }
      const evidenceIds: string[] = [];
      const seenEvidence = new Set<string>();
      for (const raw of rawEvidenceIds) {
        const evidenceId = typeof raw === 'string' ? raw.trim() : '';
        if (evidenceId.length === 0) {
          throw new DomainError('INVALID_ARGUMENT', 'evidenceIds 不能包含空 id', {
            itemId: item.id,
          });
        }
        if (seenEvidence.has(evidenceId)) {
          throw new DomainError('DUPLICATE', `evidenceIds 重复：${evidenceId}`, {
            itemId: item.id,
            evidenceId,
          });
        }
        if (!item.evidence.some((evidence) => evidence.id === evidenceId)) {
          throw new DomainError(
            'NODE_NOT_FOUND',
            `证据不属于该事项：${evidenceId}（事项 ${item.id}）`,
            { itemId: item.id, evidenceId },
          );
        }
        seenEvidence.add(evidenceId);
        evidenceIds.push(evidenceId);
      }
      const payload: ChallengeRecordedPayload = {
        itemId: item.id,
        criterionId,
        method: command.method,
        outcome: command.outcome,
        attempt,
        reason,
        evidenceIds,
      };
      return commit(
        state,
        [draftEvent('challenge.recorded', item.id, { ...payload }, reason)],
        ctx,
      );
    }

    case 'open_round': {
      // 回合开启是事实：只追加 round.opened，不改事项状态、字段、条件、证据或进度。
      const item = requireActiveItem(state, command.itemId);
      const intent = typeof command.intent === 'string' ? command.intent.trim() : '';
      if (intent.length === 0 || intent.length > ROUND_INTENT_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `意图 intent 去空白后必须是 1–${ROUND_INTENT_MAX_LENGTH} 字：${intent.length}`,
          { itemId: item.id, length: intent.length, limit: ROUND_INTENT_MAX_LENGTH },
        );
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > ROUND_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `原因 reason 去空白后必须是 1–${ROUND_REASON_MAX_LENGTH} 字：${reason.length}`,
          { itemId: item.id, length: reason.length, limit: ROUND_REASON_MAX_LENGTH },
        );
      }
      const existing = openRoundOf(state, item.id);
      if (existing !== null) {
        throw new DomainError(
          'DUPLICATE',
          `事项已有开放回合：${existing.roundId}（自 revision ${existing.openedRevision}）`,
          {
            itemId: item.id,
            roundId: existing.roundId,
            openedRevision: existing.openedRevision,
          },
        );
      }
      const payload: RoundOpenedPayload = {
        roundId: ctx.ids.next('round'),
        itemId: item.id,
        intent,
        reason,
      };
      return commit(state, [draftEvent('round.opened', item.id, { ...payload }, reason)], ctx);
    }

    case 'close_round': {
      // 回合关闭是事实：只追加 round.closed，窗口由 roundId 配对固定。
      const item = requireActiveItem(state, command.itemId);
      const summary = typeof command.summary === 'string' ? command.summary.trim() : '';
      if (summary.length === 0 || summary.length > ROUND_SUMMARY_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `摘要 summary 去空白后必须是 1–${ROUND_SUMMARY_MAX_LENGTH} 字：${summary.length}`,
          { itemId: item.id, length: summary.length, limit: ROUND_SUMMARY_MAX_LENGTH },
        );
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > ROUND_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `原因 reason 去空白后必须是 1–${ROUND_REASON_MAX_LENGTH} 字：${reason.length}`,
          { itemId: item.id, length: reason.length, limit: ROUND_REASON_MAX_LENGTH },
        );
      }
      const open = openRoundOf(state, item.id);
      if (open === null) {
        throw new DomainError('INVALID_TRANSITION', `事项没有开放回合：${item.name}`, {
          itemId: item.id,
        });
      }
      const payload: RoundClosedPayload = {
        roundId: open.roundId,
        itemId: item.id,
        summary,
        reason,
      };
      return commit(state, [draftEvent('round.closed', item.id, { ...payload }, reason)], ctx);
    }

    case 'record_verification': {
      // 验证尝试是事实：只追加 verification.recorded，不改事项状态、字段、条件、证据或进度。
      const item = state.items[command.itemId];
      if (item === undefined || item.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${command.itemId}`, {
          itemId: command.itemId,
        });
      }
      if (item.status !== 'review') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `只有 review 中的事项才能记录验证：${item.name}（${item.status}）`,
          { itemId: item.id, status: item.status },
        );
      }
      const criterionId = typeof command.criterionId === 'string' ? command.criterionId.trim() : '';
      if (criterionId.length === 0) {
        throw new DomainError('INVALID_ARGUMENT', '验收条件 id 不能为空', { itemId: item.id });
      }
      if (!item.criteria.some((criterion) => criterion.id === criterionId)) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `验收条件不属于该事项：${criterionId}（事项 ${item.id}）`,
          { itemId: item.id, criterionId },
        );
      }
      if (!isVerificationMethod(command.method)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `method 非法：${String(command.method)}（可选 ${VERIFICATION_METHODS.join(' / ')}）`,
          { itemId: item.id, method: command.method },
        );
      }
      if (!isVerificationOutcome(command.outcome)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `outcome 非法：${String(command.outcome)}（可选 ${VERIFICATION_OUTCOMES.join(' / ')}）`,
          { itemId: item.id, outcome: command.outcome },
        );
      }
      const attempt = typeof command.attempt === 'string' ? command.attempt.trim() : '';
      if (attempt.length === 0 || attempt.length > VERIFICATION_ATTEMPT_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `尝试 attempt 去空白后必须是 1–${VERIFICATION_ATTEMPT_MAX_LENGTH} 字：${attempt.length}`,
          { length: attempt.length, limit: VERIFICATION_ATTEMPT_MAX_LENGTH },
        );
      }
      const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
      if (reason.length === 0 || reason.length > VERIFICATION_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `原因 reason 去空白后必须是 1–${VERIFICATION_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: VERIFICATION_REASON_MAX_LENGTH },
        );
      }
      const rawEvidenceIds = command.evidenceIds ?? [];
      if (!Array.isArray(rawEvidenceIds)) {
        throw new DomainError('INVALID_ARGUMENT', 'evidenceIds 必须是数组', { itemId: item.id });
      }
      if (rawEvidenceIds.length > VERIFICATION_EVIDENCE_LIMIT) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `evidenceIds 不能超过 ${VERIFICATION_EVIDENCE_LIMIT} 条：${rawEvidenceIds.length}`,
          { itemId: item.id, count: rawEvidenceIds.length, limit: VERIFICATION_EVIDENCE_LIMIT },
        );
      }
      const evidenceIds: string[] = [];
      const seenEvidence = new Set<string>();
      for (const raw of rawEvidenceIds) {
        const evidenceId = typeof raw === 'string' ? raw.trim() : '';
        if (evidenceId.length === 0) {
          throw new DomainError('INVALID_ARGUMENT', 'evidenceIds 不能包含空 id', {
            itemId: item.id,
          });
        }
        if (seenEvidence.has(evidenceId)) {
          throw new DomainError('DUPLICATE', `evidenceIds 重复：${evidenceId}`, {
            itemId: item.id,
            evidenceId,
          });
        }
        if (!item.evidence.some((evidence) => evidence.id === evidenceId)) {
          throw new DomainError(
            'NODE_NOT_FOUND',
            `证据不属于该事项：${evidenceId}（事项 ${item.id}）`,
            { itemId: item.id, evidenceId },
          );
        }
        seenEvidence.add(evidenceId);
        evidenceIds.push(evidenceId);
      }
      // 快照记录时的主张基线、事项版本与独立性：事后可复核这条尝试绑定的是什么。
      const independence = verificationIndependenceFor(state, item.id, ctx.actor.id);
      const payload: VerificationRecordedPayload = {
        itemId: item.id,
        criterionId,
        method: command.method,
        outcome: command.outcome,
        attempt,
        reason,
        evidenceIds,
        claimRevision: verificationClaimRevision(state, item.id, criterionId),
        itemVersion: item.version,
        ...independence,
      };
      return commit(
        state,
        [draftEvent('verification.recorded', item.id, { ...payload }, reason)],
        ctx,
      );
    }

    case 'record_completion_policy': {
      // 策略是人的约束声明：只追加 completion.policy_recorded，不改实体字段或状态。
      if (ctx.actor.type === 'agent') {
        throw new DomainError(
          'APPROVAL_REQUIRED',
          'Agent 不能记录完成策略：record_completion_policy 只能由人执行',
          { actorType: ctx.actor.type, hint: '请由人记录；Agent 可以把建议写成提案' },
        );
      }
      const version = state.versions[command.versionId];
      if (version === undefined || version.deletedAt !== null) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `版本不存在或已删除：${command.versionId}`,
          { versionId: command.versionId },
        );
      }
      if (version.status === 'cancelled') {
        throw new DomainError('INVALID_ARGUMENT', '已取消版本不能记录完成策略', {
          versionId: version.id,
          status: version.status,
        });
      }
      const requirements = normalizeCompletionRequirements(command.requirements);
      const reason = command.reason.trim();
      if (reason.length === 0 || reason.length > COMPLETION_POLICY_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `策略原因去空白后必须是 1–${COMPLETION_POLICY_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: COMPLETION_POLICY_REASON_MAX_LENGTH },
        );
      }
      return commit(
        state,
        [
          draftEvent(
            'completion.policy_recorded',
            version.id,
            { versionId: version.id, requirements, reason },
            reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_delegation_policy': {
      // 授权是人的治理声明：只追加 delegation.policy_recorded，不改实体字段或状态。
      // 与 resolve_decision 同口径：Agent actor 一律拒绝，不给任何绕过路径。
      if (ctx.actor.type === 'agent') {
        throw new DomainError(
          'APPROVAL_REQUIRED',
          'Agent 不能记录委派策略：record_delegation_policy 只能由人执行',
          { actorType: ctx.actor.type, hint: '请由人记录；Agent 可以把建议写成提案' },
        );
      }
      // 项目级事实：必须有存在的项目；事件由 commit 落到同一个 projectId。
      const projectId =
        typeof state.project?.id === 'string' ? state.project.id.trim() : '';
      if (projectId.length === 0) {
        throw new DomainError('NODE_NOT_FOUND', '项目不存在：无法记录委派策略', {});
      }
      const normalized = normalizeDelegationPolicyInput({
        grants: command.grants,
        maxCommands: command.maxCommands,
        maxApprovals: command.maxApprovals,
        reason: command.reason,
      });
      const policyId = ctx.ids.next('delegation-policy');
      return commit(
        state,
        [
          draftEvent(
            'delegation.policy_recorded',
            null,
            { policyId, ...normalized },
            normalized.reason,
          ),
        ],
        ctx,
      );
    }

    case 'record_report': {
      // 汇报快照是人的留档：Agent 一律拒绝，与 record_completion_policy 同口径。
      if (ctx.actor.type === 'agent') {
        throw new DomainError(
          'APPROVAL_REQUIRED',
          'Agent 不能记录汇报快照：record_report 只能由人执行',
          { actorType: ctx.actor.type, hint: '请由人记录；Agent 可以继续工作，由人在阶段边界留档' },
        );
      }
      const label = command.label.trim();
      if (label.length === 0 || label.length > REPORT_LABEL_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `汇报标签去空白后必须是 1–${REPORT_LABEL_MAX_LENGTH} 字：${label.length}`,
          { length: label.length, limit: REPORT_LABEL_MAX_LENGTH },
        );
      }
      const reason = command.reason.trim();
      if (reason.length === 0 || reason.length > REPORT_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `汇报原因去空白后必须是 1–${REPORT_REASON_MAX_LENGTH} 字：${reason.length}`,
          { length: reason.length, limit: REPORT_REASON_MAX_LENGTH },
        );
      }
      const versionId = command.versionId ?? null;
      if (versionId !== null) {
        const version = state.versions[versionId];
        if (version === undefined || version.deletedAt !== null) {
          throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${versionId}`, {
            versionId,
          });
        }
      }
      // 快照完全由命令层生成：周期起点接同范围上一份快照，生成时间取注入时钟。
      const fromRevision =
        latestReportCheckpoint(state, versionId)?.snapshot.revision ?? 0;
      const snapshot = buildReportSnapshot(state, {
        ...(versionId === null ? {} : { versionId }),
        fromRevision,
        generatedAt: now,
      });
      const reportId = ctx.ids.next('report');
      const payload: ReportRecordedPayload = { reportId, label, versionId, snapshot };
      return commit(
        state,
        [draftEvent('report.recorded', versionId, { ...payload }, reason)],
        ctx,
      );
    }

    case 'record_decision': {
      // 决策是事实：只追加 decision.recorded，不改实体字段 / 状态 / 进度。
      const decisionId =
        command.decisionId === undefined ? ctx.ids.next('decision') : command.decisionId;
      const payload = assertDecisionDraft(command, state.events, {
        decisionId,
        baseRevision: state.project.revision,
      });
      return commit(
        state,
        [draftEvent('decision.recorded', null, { ...payload }, payload.reason)],
        ctx,
      );
    }

    case 'resolve_decision': {
      // 只记录裁决事实；选项命令由调用方以同一批次紧随其后提交并由 simulatePlan 原子预演。
      const resolved = assertDecisionResolution(state, command, ctx.actor.type);
      return commit(
        state,
        [draftEvent('decision.resolved', null, { ...resolved.payload }, resolved.payload.reason)],
        ctx,
      );
    }

    case 'revisit_decision': {
      // 回访只是注意力事实：只追加 decision.revisited，不重开 / 不裁决 / 不取代。
      const revisited = assertDecisionRevisit(state, command);
      return commit(
        state,
        [draftEvent('decision.revisited', null, { ...revisited.payload }, revisited.payload.reason)],
        ctx,
      );
    }

    default: {
      const exhaustive: never = command;
      throw new DomainError('INVALID_ARGUMENT', '未知命令', { command: exhaustive });
    }
  }
}

const CONCLUSION_KINDS: ReadonlySet<string> = new Set(['decision', 'note', 'assumption']);
const CONCLUSION_SCOPES: ReadonlySet<string> = new Set([
  'project',
  'version',
  'goal',
  'item',
  'system',
]);

/** 范围必须指向同一项目里存在的实体；project 不接受 scopeId。 */
function assertScopeTarget(
  state: ProjectState,
  scope: ConclusionScope,
  rawScopeId: string | undefined,
  label: string,
): string | null {
  if (!CONCLUSION_SCOPES.has(scope)) {
    throw new DomainError('INVALID_ARGUMENT', `${label} scope 非法：${String(scope)}`, { scope });
  }
  const provided = rawScopeId?.trim() ?? '';
  if (scope === 'project') {
    if (provided.length > 0) {
      throw new DomainError('INVALID_ARGUMENT', 'project 范围不接受 scopeId', {
        scopeId: rawScopeId,
      });
    }
    return null;
  }
  if (provided.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', `${scope} 范围必须指定 scopeId`, { scope });
  }
  if (scope === 'version') {
    const version = requireVersion(state, provided);
    if (version.deletedAt !== null) {
      throw new DomainError('NODE_NOT_FOUND', `版本已删除：${provided}`, { versionId: provided });
    }
    return version.id;
  }
  if (scope === 'goal') {
    return requireGoal(state, provided).id;
  }
  if (scope === 'item') {
    return requireActiveItem(state, provided).id;
  }
  const system = getSystem(state, provided);
  if (system.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `系统已删除：${provided}`, { systemId: provided });
  }
  return system.id;
}

/** 结论范围：与问询同一口径，错误信息带领域名。 */
function assertConclusionScope(
  state: ProjectState,
  scope: ConclusionScope,
  rawScopeId: string | undefined,
): string | null {
  return assertScopeTarget(state, scope, rawScopeId, '结论');
}

/** 问询范围：project 不接受 scopeId，其它范围必须命中未删除实体。 */
function assertInquiryScope(
  state: ProjectState,
  scope: InquiryScope,
  rawScopeId: string | undefined,
): string | null {
  return assertScopeTarget(state, scope, rawScopeId, '问询');
}

/** 把全部显式取代边（含本次新增）当有向图检查环；旧事件里的环也 fail fast。 */
function assertNoConclusionCycle(
  state: ProjectState,
  newId: string,
  newTargets: readonly string[],
): void {
  const adjacency = new Map<string, Set<string>>();
  const addEdge = (from: string, to: string): void => {
    const targets = adjacency.get(from) ?? new Set<string>();
    targets.add(to);
    adjacency.set(from, targets);
  };
  const events = Array.isArray(state.events) ? state.events : [];
  for (const event of events) {
    if (event.projectId !== state.project.id) continue;
    if (event.type !== 'conclusion.recorded') continue;
    const payload = event.payload ?? {};
    const id = payload['conclusionId'];
    if (typeof id !== 'string' || id.length === 0) continue;
    const raw = payload['supersedes'];
    if (!Array.isArray(raw)) continue;
    for (const target of raw) {
      if (typeof target === 'string' && target.length > 0) addEdge(id, target);
    }
  }
  for (const target of newTargets) addEdge(newId, target);

  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (node: string, path: string[]): void => {
    if (done.has(node)) return;
    if (visiting.has(node)) {
      const cycle = [...path.slice(path.indexOf(node)), node];
      throw new DomainError('INVALID_ARGUMENT', `结论取代关系成环：${cycle.join(' → ')}`, {
        cycle,
      });
    }
    visiting.add(node);
    for (const next of adjacency.get(node) ?? []) visit(next, [...path, node]);
    visiting.delete(node);
    done.add(node);
  };
  for (const node of adjacency.keys()) visit(node, []);
}

function assertGoalPlacement(
  state: ProjectState,
  scope: GoalScope,
  versionId: string | null,
): string | null {
  if (scope === 'version') {
    if (!versionId) {
      throw new DomainError('INVALID_ARGUMENT', '版本目标必须指定 versionId', {});
    }
    requireVersion(state, versionId);
    return versionId;
  }
  if (versionId !== null) {
    throw new DomainError('INVALID_ARGUMENT', '长线目标不能绑定版本', { versionId });
  }
  return null;
}

function assertGoalKind(kind: GoalKind): void {
  if (kind !== 'implementation' && kind !== 'exploration') {
    throw new DomainError('INVALID_ARGUMENT', '目标 kind 非法', { kind });
  }
}

function upsertItemActivity(
  state: ProjectState,
  itemId: string,
  systemId: string | null,
  active: boolean | null,
  now: string,
): ProjectState {
  const id = `${itemId}:${systemId ?? ''}`;
  const existing = state.itemActivities.find((item) => item.id === id);
  if (active === null) {
    if (!existing) return state;
    return {
      ...state,
      itemActivities: state.itemActivities.filter((item) => item.id !== id),
    };
  }
  const record: ItemActivityRecord = {
    id,
    projectId: state.project.id,
    nodeId: itemId,
    systemId,
    active,
    updatedAt: now,
  };
  return {
    ...state,
    itemActivities: existing
      ? state.itemActivities.map((item) => (item.id === id ? record : item))
      : [...state.itemActivities, record],
  };
}

function upsertExpectation(
  state: ProjectState,
  record: VersionExpectationRecord,
): ProjectState {
  const exists = state.expectations.some((entry) => entry.id === record.id);
  return {
    ...state,
    expectations: exists
      ? state.expectations.map((entry) => (entry.id === record.id ? record : entry))
      : [...state.expectations, record],
  };
}

function assertGoalSystem(state: ProjectState, systemId: string | null): string | null {
  if (systemId === null) return null;
  if (!isSystemNode(state, systemId)) {
    throw new DomainError('INVALID_ARGUMENT', `目标服务的实体不是系统：${systemId}`, { systemId });
  }
  return getSystem(state, systemId).id;
}

function assertGoalItems(state: ProjectState, ids: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const id of ids) {
    requireActiveItem(state, id);
    if (seen.has(id)) {
      throw new DomainError('DUPLICATE', `目标重复挂载事项：${id}`, { nodeId: id });
    }
    seen.add(id);
  }
  return [...ids];
}

function pickFields<T extends object>(source: T, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    out[key] = (source as Record<string, unknown>)[key];
  }
  return out;
}
