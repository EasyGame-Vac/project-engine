/**
 * 领域类型（v2：实体彻底拆开）。
 *
 * 原则：
 * 1. 每个实体是一等公民，有独立字段、独立表、独立读模型，不再有统一 NodeRecord；
 * 2. 进度 / 验收 / 阻塞 / 可执行都是派生结果，由 derived.ts 计算，不进入事实表；
 * 3. 实体之间的关系一律用独立的边表表达，不靠 type 字段区分同表行。
 */

import type { Command } from './commands.js';
import type { ChallengeMethod, ChallengeOutcome } from './challenge.js';
import type { WorkReconcileCode } from './contract.js';
import type { ReportSnapshot } from './report.js';
import type {
  ReviewCriterionSnapshot,
  ReviewFinding,
  ReviewIndependence,
  ReviewVerdict,
} from './review.js';
import type { VerificationMethod, VerificationOutcome } from './verification.js';

// ---------------------------------------------------------------------------
// 通用值类型（生命周期状态值可复用，但实体各自独立定义，不共用实体结构）
// ---------------------------------------------------------------------------

export type LifecycleStatus =
  | 'draft'
  | 'not_started'
  | 'in_progress'
  | 'review'
  | 'completed'
  | 'paused'
  | 'cancelled';

export const LIFECYCLE_STATUSES: readonly LifecycleStatus[] = [
  'draft',
  'not_started',
  'in_progress',
  'review',
  'completed',
  'paused',
  'cancelled',
];

/** 终态：不再产生进度贡献的常规状态（cancelled 是特殊终态，见范围策略）。 */
export const TERMINAL_STATUSES: readonly LifecycleStatus[] = ['completed', 'cancelled'];

/** @deprecated 兼容旧调用方；新代码请用 LifecycleStatus。 */
export type NodeStatus = LifecycleStatus;
/** @deprecated 兼容旧调用方。 */
export const NODE_STATUSES = LIFECYCLE_STATUSES;

export type CriterionStatus = 'unknown' | 'unmet' | 'met';

/** 验收条件。`met` 必须有证据支撑，见 commands.submitEvidence。 */
export interface Criterion {
  id: string;
  description: string;
  required: boolean;
  status: CriterionStatus;
  evidenceIds: string[];
}

/** 证据。可以指向外部资源（测试报告、提交、构建产物、文档）。 */
export interface Evidence {
  id: string;
  criterionIds: string[];
  uri: string;
  description: string;
  createdAt: string;
}

/**
 * criterion.witness_set 事件 payload。
 *
 * 只追加绑定事实，不修改验收条件实体字段：
 * - command 为 null 表示清除绑定；
 * - from 是绑定前的命令（首次绑定或此前已清除时为 null），用于审计。
 */
export interface CriterionWitnessSetPayload {
  nodeId: string;
  criterionId: string;
  command: string | null;
  /** 期望退出码 0–255。 */
  expectedExitCode: number;
  /** 超时毫秒 1000–600000。 */
  timeoutMs: number;
  from: string | null;
}

/** 进度策略：叶事项如何得到 0~1 的工作进度。 */
export type ProgressStrategyType =
  | 'manual'
  | 'metric'
  | 'milestone'
  | 'checklist'
  | 'evidence'
  | 'weighted';

export interface EvaluationConfig {
  type: ProgressStrategyType;
  config: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 事项：可分解、可验收、可依赖的工作单元
// ---------------------------------------------------------------------------

/**
 * 事项是唯一拥有「工作进度」的实体：叶子按评估策略求值，
 * 容器按子事项加权聚合。系统与版本都不存储 measuredProgress。
 */
export interface ItemRecord {
  id: string;
  projectId: string;
  name: string;
  goal: string;
  /** 事项种类（task / milestone / bug / research / ...），仅描述事项自身，不区分实体类型。 */
  type: string;
  status: LifecycleStatus;
  /** 相对父容器的权重，必须 > 0（与 DDL CHECK 一致）。 */
  weight: number;
  sortOrder: number;
  criteria: Criterion[];
  evidence: Evidence[];
  constraints: string[];
  evaluation: EvaluationConfig;
  metadata: Record<string, unknown>;
  /** 仅叶事项有效，0~1；容器节点禁止设置。 */
  measuredProgress: number | null;
  owner: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  version: number;
  reopenedCount: number;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// ---------------------------------------------------------------------------
// 系统：组织维度，不与事项共用实体结构
// ---------------------------------------------------------------------------

/**
 * 系统通过 SystemLink 关联事项，进度取关联事项按权重聚合。
 * 系统不是事项的父节点，不参与项目/版本聚合，避免双算。
 */
export interface SystemRecord {
  id: string;
  projectId: string;
  name: string;
  description: string;
  status: LifecycleStatus;
  criteria: Criterion[];
  evidence: Evidence[];
  metadata: Record<string, unknown>;
  version: number;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// ---------------------------------------------------------------------------
// 版本：交付一句话 + 事项容器，按版本预期衡量就绪度
// ---------------------------------------------------------------------------

/**
 * 版本是交付容器：产品上只维护名称、状态和一句话版本交付（description）。
 * 版本交付不关联目标或事项，也不单独跟踪完成度；它与版本预期互补：
 * 交付描述「这一版交付什么」，预期定义「怎么算达成」。
 * 通过 ItemParentLink 拥有事项，自身不计算工作进度（由所属事项聚合），也不存 evaluation / measuredProgress。
 * owner / plannedStart / plannedEnd 为历史兼容字段，不再参与版本定义与界面。
 */
export interface VersionRecord {
  id: string;
  projectId: string;
  name: string;
  description: string;
  status: LifecycleStatus;
  sortOrder: number;
  owner: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  metadata: Record<string, unknown>;
  version: number;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// ---------------------------------------------------------------------------
// 关系边：全部独立，不靠 parentId / type 字段复用实体表
// ---------------------------------------------------------------------------

/** 事项的容器归属：parentId 可以是事项 id，也可以是版本 id。 */
export interface ItemParentLink {
  itemId: string;
  parentId: string;
}

/** 事项 ↔ 系统 的多对多归属。 */
export interface SystemLink {
  itemId: string;
  systemId: string;
}

/**
 * 系统之间的关系：平级组织维度之间的有向关系，不带父子语义，不参与进度聚合。
 * kind 是开放字符串，由业务约定（如 depends_on / integrates_with / shares_data / supersedes）。
 */
export interface SystemRelation {
  projectId: string;
  fromSystemId: string;
  toSystemId: string;
  kind: string;
  note: string;
  createdAt: string;
}

/** 前置依赖：prerequisite 完成后 dependent 才可执行。仅事项之间有效。 */
export interface DependencyEdge {
  prerequisiteId: string;
  dependentId: string;
}

// ---------------------------------------------------------------------------
// 项目与事件
// ---------------------------------------------------------------------------

export interface ProjectMeta {
  id: string;
  name: string;
  /** 历史锚点字段，v2 不再指向节点；新代码不应依赖它。 */
  rootId: string;
  /** 每次成功命令 +1，乐观并发与事件序号基准。 */
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export type ActorType = 'user' | 'agent' | 'system';

export interface Actor {
  id: string;
  type: ActorType;
}

export type DomainEventType =
  | 'project.created'
  | 'project.updated'
  | 'item.created'
  | 'item.updated'
  | 'item.moved'
  | 'item.decomposed'
  | 'item.status_changed'
  | 'item.completed'
  | 'item.reopened'
  | 'item.cancelled'
  | 'item.deleted'
  | 'item.progress_changed'
  | 'item.weight_changed'
  | 'system.created'
  | 'system.updated'
  | 'system.deleted'
  | 'version.created'
  | 'version.updated'
  | 'version.deleted'
  | 'goal.changed'
  | 'dependency.added'
  | 'dependency.removed'
  | 'evidence.submitted'
  | 'criterion.updated'
  | 'criterion.checked'
  | 'criterion.witness_set'
  | 'item.system_linked'
  | 'item.system_unlinked'
  | 'system.relation_added'
  | 'system.relation_removed'
  | 'goal.created'
  | 'goal.updated'
  | 'goal.deleted'
  | 'goal.item_linked'
  | 'goal.item_unlinked'
  | 'item.activated'
  | 'item.deactivated'
  | 'progress_record.added'
  | 'version.expectation_changed'
  | 'item.active_in_system_changed'
  | 'project.direction_changed'
  | 'plan.proposed'
  | 'plan.approved'
  | 'plan.rejected'
  | 'conclusion.recorded'
  | 'conclusion.retracted'
  | 'assumption.reviewed'
  | 'delivery.recorded'
  | 'risk.disposition_recorded'
  | 'review.recorded'
  | 'finding.resolved'
  | 'change.recorded'
  | 'item.paths_declared'
  | 'inquiry.recorded'
  | 'inquiry.answered'
  | 'alignment.recorded'
  | 'scope.changed'
  | 'work.contract_recorded'
  | 'work.deviation_acknowledged'
  | 'work.claimed'
  | 'work.lease_released'
  | 'round.opened'
  | 'round.closed'
  | 'experience.recorded'
  | 'requirement.recorded'
  | 'source.recorded'
  | 'decision.recorded'
  | 'decision.resolved'
  | 'decision.revisited'
  | 'challenge.recorded'
  | 'verification.recorded'
  | 'completion.policy_recorded'
  | 'delegation.policy_recorded'
  | 'report.recorded';

/** 只追加的领域事件。审计记录，不承担完整事件溯源职责。 */
export interface DomainEvent {
  eventId: string;
  projectId: string;
  nodeId: string | null;
  actorId: string;
  actorType: ActorType;
  type: DomainEventType;
  projectRevision: number;
  occurredAt: string;
  payload: Record<string, unknown>;
  correlationId: string | null;
  reason: string | null;
}

/** 显式结论的语义类型：决定 / 笔记 / 假设。 */
export type ConclusionKind = 'decision' | 'note' | 'assumption';

/** 显式结论的作用范围。 */
export type ConclusionScope = 'project' | 'version' | 'goal' | 'item' | 'system';

/**
 * conclusion.recorded 事件 payload。
 * 新事件写全字段；旧事件缺失字段由投影兼容为 null，不伪造默认值。
 */
export interface ConclusionRecordedPayload {
  conclusionId: string;
  kind?: ConclusionKind | null;
  text?: string | null;
  scope?: ConclusionScope | null;
  /** project 范围固定为 null；其它范围指向实体 id。 */
  scopeId?: string | null;
  /** 被取代的结论 / 记忆条目 id；旧事件缺失时为 null。 */
  supersedes?: string[] | null;
  reason?: string | null;
}

/** conclusion.retracted 事件 payload。 */
export interface ConclusionRetractedPayload {
  conclusionId: string;
  reason?: string | null;
}

/**
 * assumption.reviewed 事件 payload。
 * 假设仍来自 conclusion.recorded（kind=assumption）；这里只追加审查事实。
 */
export interface AssumptionReviewedPayload {
  conclusionId: string;
  /** confirmed 表示确认，refuted 表示推翻。 */
  status: 'confirmed' | 'refuted';
  reason: string;
  /** 可选证据地址；未提供时为 null。 */
  evidence?: string | null;
  /** 记录时被审查的 revision；事件自身提交后项目 revision 为 +1。 */
  reviewedRevision: number;
}

// ---------------------------------------------------------------------------
// 交付裁决：delivery.recorded 事件的 payload 与只读投影
// ---------------------------------------------------------------------------

/** 人的交付决定：交付 / 暂缓。审查只是提示，裁决才是明确表态。 */
export type DeliveryDecision = 'ship' | 'hold';

/**
 * delivery.recorded 事件 payload。
 * 新事件写全字段；旧事件缺失字段由投影兼容为 null，不伪造默认值。
 */
export interface DeliveryRecordedPayload {
  deliveryId: string;
  versionId: string;
  decision: DeliveryDecision;
  reason: string;
  /** 记录时被审查的 revision；事件自身提交后项目 revision 为 +1。 */
  reviewedRevision: number;
  blocking: number;
  warning: number;
  /** delivery/v1 条目键 `code:entityId`，固定 blocking 在前、warning 在后。 */
  findingKeys: string[];
}

// ---------------------------------------------------------------------------
// 审查结论：review.recorded 事件的 payload
// ---------------------------------------------------------------------------

/**
 * review.recorded 事件 payload。
 * 只存结论、reviewedRevision 与当时的条件状态快照；名称 / 条件描述读时从当前状态解析。
 */
export interface ReviewRecordedPayload {
  reviewId: string;
  itemId: string;
  verdict: ReviewVerdict;
  reason: string;
  /** 记录时被审查的 revision；事件自身提交后项目 revision 为 +1。 */
  reviewedRevision: number;
  findings: ReviewFinding[];
  /** 当时的验收条件状态快照，不复制条件描述。 */
  criteria: ReviewCriterionSnapshot[];
}

// ---------------------------------------------------------------------------
// 发现处置：finding.resolved 事件的 payload
// ---------------------------------------------------------------------------

/** 发现处置结论：已修复 / 已接受 / 延后 / 无效。 */
export type FindingResolution = 'fixed' | 'accepted' | 'deferred' | 'invalid';

/**
 * finding.resolved 事件 payload。
 * 只追加处置决定事实，不修改事项、验收条件、证据或进度。
 * 旧事件缺失字段由投影兼容为 null，不伪造默认值。
 */
export interface FindingResolvedPayload {
  resolutionId: string;
  findingId: string;
  itemId: string | null;
  criterionId: string;
  reviewEventId: string;
  resolution: FindingResolution;
  reason: string;
  evidenceId: string | null;
  changeId: string | null;
  reviewAt: string | null;
}

// ---------------------------------------------------------------------------
// 问询：inquiry.recorded / inquiry.answered 事件的 payload
// ---------------------------------------------------------------------------

/** 问询范围：与结论范围同一口径（project / version / goal / item / system）。 */
export type InquiryScope = ConclusionScope;

/** record_inquiry 输入的一条选项；tradeoff 可选。 */
export interface InquiryOptionInput {
  label: string;
  tradeoff?: string | null;
}

/** 落库的选项：标签与取舍都已去空白；未提供 tradeoff 时为 null。 */
export interface InquiryOptionRecord {
  label: string;
  tradeoff: string | null;
}

/**
 * inquiry.recorded 事件 payload。
 * 只记录问题本身，不修改任何实体、目标、验收条件、依赖或进度。
 */
export interface InquiryRecordedPayload {
  inquiryId: string;
  scope: InquiryScope;
  /** project 范围固定为 null；其它范围为同一项目里的实体 id。 */
  scopeId: string | null;
  question: string;
  /** 1–5 条，标签唯一。 */
  options: InquiryOptionRecord[];
  /** 0 基建议下标；未提供时为 null。 */
  recommendationIndex: number | null;
  blocking: boolean;
}

/**
 * inquiry.answered 事件 payload。
 * 只追加回答事实；同一问询只能回答一次，回答不等于事项完成。
 */
export interface InquiryAnsweredPayload {
  inquiryId: string;
  /** 0 基选项下标；未选择时为 null。 */
  optionIndex: number | null;
  /** 自由回答文本；未填写时为 null。 */
  text: string | null;
  reason: string;
}

// ---------------------------------------------------------------------------
// 对账：alignment.recorded 事件的 payload 与只读投影
// ---------------------------------------------------------------------------

/**
 * 一条对账子句：key 是稳定标识，goalIds 引用该版本的目标。
 * note 可选；未提供时为 null。
 */
export interface AlignmentClauseRecord {
  key: string;
  text: string;
  goalIds: string[];
  note: string | null;
}

/** 一条支撑目标：不与任何子句引用重复，reason 说明为什么支撑。 */
export interface AlignmentSupportGoalRecord {
  goalId: string;
  reason: string;
}

/**
 * alignment.recorded 事件 payload。
 *
 * 只记录映射事实：不修改目标、事项或版本字段。
 * promise 是记录时的版本交付（已去空白），用于检测承诺是否已变化。
 */
export interface AlignmentRecordedPayload {
  alignmentId: string;
  versionId: string;
  promise: string;
  clauses: AlignmentClauseRecord[];
  supportGoals: AlignmentSupportGoalRecord[];
  reason: string;
  /** 记录时被对账的 revision；事件自身提交后项目 revision 为 +1。 */
  reviewedRevision: number;
}

// ---------------------------------------------------------------------------
// 范围决定：scope.changed 事件的 payload 与 scope/v1 投影
// ---------------------------------------------------------------------------

/** 范围决定的目标种类：对账子句或版本目标。 */
export type ScopeTargetKind = 'clause' | 'goal';

/** 范围决定：保留 / 放弃 / 新增 / 延后 / 重新规划。 */
export type ScopeResolution = 'keep' | 'drop' | 'add' | 'defer' | 'replan';

/**
 * scope.changed 事件 payload。
 *
 * 只追加决定事实，不改版本、目标、事项或预期；决定不删除任何对账事实。
 * targetSnapshot 是记录决定时的目标快照：子句存文本，目标存名称。
 */
export interface ScopeChangePayload {
  decisionId: string;
  versionId: string;
  targetKind: ScopeTargetKind;
  targetId: string;
  targetSnapshot: string;
  resolution: ScopeResolution;
  reason: string;
}

// ---------------------------------------------------------------------------
// 回合契约：work.contract_recorded 事件的 payload
// ---------------------------------------------------------------------------

/**
 * work.contract_recorded 事件 payload。
 *
 * 只记录这一回合的意图、引用的验收条件、停止条件与假设；
 * 不修改事项状态、字段或验收条件，也不阻断任何流程。
 */
export interface WorkContractRecordedPayload {
  contractId: string;
  itemId: string;
  /** 1–20 条，去重，必须属于该事项。 */
  criteriaIds: string[];
  /** 去空白后 1–500 字。 */
  intent: string;
  /** 1–5 条，每条去空白后 1–200 字。 */
  stopConditions: string[];
  /** 0–5 条，每条去空白后 1–200 字。 */
  assumptions: string[];
  /** 去空白后 1–2000 字。 */
  reason: string;
}

/**
 * work.deviation_acknowledged 事件 payload。
 *
 * 逐条确认一条当前契约偏差：只追加决定事实，不改事项、验收条件、证据、进度或状态。
 * 契约重新记录后 contractId 变化，旧确认不再适用于新契约。
 */
export interface WorkDeviationAcknowledgedPayload {
  ackId: string;
  itemId: string;
  contractId: string;
  code: WorkReconcileCode;
  entityId: string;
  reason: string;
}

/**
 * work.claimed 事件 payload。
 *
 * 租约只活在事件流：认领只追加事实，不改事项字段、状态、进度或验收。
 * fromLeaseId 指向被本次认领接替的旧租约（通常是已过期租约）；没有时为 null。
 */
export interface WorkClaimedPayload {
  leaseId: string;
  nodeId: string;
  /** 会话标签，去空白后 1–64 字；默认取认领者 id。 */
  session: string;
  /** 认领时的项目 revision；读回时作为基线。 */
  baseRevision: number;
  /** 过期时间（ISO 8601）；由注入时钟 + TTL 计算。 */
  expiresAt: string;
  fromLeaseId: string | null;
}

/**
 * work.lease_released 事件 payload。
 *
 * 交还只追加事实：不删除认领事件，也不改事项。forced 表示非持有人由人强制交还。
 */
export interface WorkLeaseReleasedPayload {
  leaseId: string;
  nodeId: string;
  reason: string;
  forced: boolean;
}

/**
 * round.opened 事件 payload。
 *
 * 一轮显式工作会话的开始：只建立回合身份与窗口起点，
 * 不修改事项状态、验收条件、证据或进度。
 * 同一事项同时最多一个开放回合，由命令层拒绝重复 open。
 */
export interface RoundOpenedPayload {
  roundId: string;
  itemId: string;
  /** 去空白后 1–2000 字：这一轮要做什么。 */
  intent: string;
  /** 去空白后 1–2000 字：为什么开启这一轮。 */
  reason: string;
}

/**
 * round.closed 事件 payload。
 *
 * 按 roundId 结束一轮：只追加收尾摘要与原因，不重开、不改事项任何字段。
 * roundId 必须指向该事项当前开放回合，由命令层校验。
 */
export interface RoundClosedPayload {
  roundId: string;
  itemId: string;
  /** 去空白后 1–2000 字：这一轮实际发生了什么。 */
  summary: string;
  /** 去空白后 1–2000 字：为什么结束这一轮。 */
  reason: string;
}

/**
 * item.paths_declared 事件 payload。
 *
 * 事项声明自己拥有的路径，作为工程现实对账的输入；
 * 只追加事实，不修改事项状态、验收条件、证据或进度。
 */
export interface PathsDeclaredPayload {
  itemId: string;
  /** 规范化后的相对路径，0–20 条，去重且稳定排序。 */
  paths: string[];
  /** 去空白后 1–2000 字。 */
  reason: string;
}

// ---------------------------------------------------------------------------
// 体验观察：experience.recorded 事件的 payload
// ---------------------------------------------------------------------------

/** 一次体验观察的结果：通过 / 不通过 / 未能判断。 */
export type ExperienceOutcome = 'pass' | 'fail' | 'unknown';

/**
 * experience.recorded 事件 payload。
 *
 * 只追加观察事实，不改版本字段、状态或进度；
 * scenarioKey 在同一版本内稳定复用，最新一条观察即该场景的当前结论。
 */
export interface ExperienceRecordedPayload {
  experienceId: string;
  versionId: string;
  scenarioKey: string;
  title: string;
  expectation: string;
  description: string;
  outcome: ExperienceOutcome;
  reason: string;
  /** 记录时被观察的 revision；事件自身提交后项目 revision 为 +1。 */
  reviewedRevision: number;
}

// ---------------------------------------------------------------------------
// 反证记录：challenge.recorded 事件的 payload
// ---------------------------------------------------------------------------

/**
 * challenge.recorded 事件 payload。
 *
 * 挑战 id 即事件 id，不建实体表。
 * 只追加反证尝试事实，不改事项状态、验收条件、证据或进度。
 */
export interface ChallengeRecordedPayload {
  itemId: string;
  criterionId: string;
  method: ChallengeMethod;
  outcome: ChallengeOutcome;
  attempt: string;
  reason: string;
  evidenceIds: string[];
}

// ---------------------------------------------------------------------------
// 验证记录：verification.recorded 事件的 payload
// ---------------------------------------------------------------------------

/**
 * verification.recorded 事件 payload。
 *
 * 验证 id 即事件 id，不建实体表。每次尝试都绑定记录时的主张基线
 * （claimRevision）与独立性快照；只追加验证事实，不改事项状态、
 * 验收条件、证据或进度。
 */
export interface VerificationRecordedPayload {
  itemId: string;
  criterionId: string;
  method: VerificationMethod;
  outcome: VerificationOutcome;
  attempt: string;
  reason: string;
  evidenceIds: string[];
  /** 记录时的事件主张基线 revision；没有主张事件时为 null。 */
  claimRevision: number | null;
  /** 记录时的事项 version。 */
  itemVersion: number;
  /** 独立性依据的完成性事件；没有可比较事件时为 null。 */
  basisEventId: string | null;
  /** 该完成性事件的操作者；没有可比较事件时为 null。 */
  basisActorId: string | null;
  /** 独立性快照：self | independent | unknown。 */
  independence: ReviewIndependence;
}

// ---------------------------------------------------------------------------
// 完成策略：completion.policy_recorded 事件的 payload
// ---------------------------------------------------------------------------

/**
 * 完成要求码。固定集合，一旦发布就向后兼容，只能追加：
 * - require_check：每条必要验收条件都必须有一次新鲜通过的检查（与 projectChecks 同口径）；
 * - require_independent_review：每个范围内事项的最新审查必须 approve 且独立性快照为 independent；
 * - require_verification：每条必要验收条件的最新验证必须 survived 且未陈旧；
 * - require_challenge：每条必要验收条件的最新反证结论必须 survived；
 * - require_no_open_findings：范围内没有需要处置的未决发现；
 * - require_experience_pass（版本级）：版本每个场景的最新体验观察都是 pass 且不陈旧；
 * - require_no_blocking_delivery（版本级）：交付审查没有 blocking 条目；
 * - require_promise_proof_supported（版本级）：承诺证明每条子句都 supported。
 *
 * unknown / unrecorded / unattempted / stale 一律不算满足。
 * 版本级要求只约束版本完成，不继承到事项 / 系统完成。
 */
export type CompletionRequirementCode =
  | 'require_check'
  | 'require_independent_review'
  | 'require_verification'
  | 'require_challenge'
  | 'require_no_open_findings'
  | 'require_experience_pass'
  | 'require_no_blocking_delivery'
  | 'require_promise_proof_supported';

/**
 * completion.policy_recorded 事件 payload。
 *
 * 策略记录在版本上；requirements 已去重并按固定顺序保存。
 * 最新一条策略事件即当前有效策略，完全替换旧策略。
 */
export interface CompletionPolicyRecordedPayload {
  versionId: string;
  requirements: CompletionRequirementCode[];
  reason: string;
}

// ---------------------------------------------------------------------------
// 委派授权：delegation.policy_recorded 事件的 payload
// ---------------------------------------------------------------------------

/**
 * 固定委派授权码。一旦发布就向后兼容，只能追加：
 * - delegate_memory：记忆整理（显式结论 / 撤回 / 假设审查）；
 * - delegate_inquiry：问询（提问 / 回答）；
 * - delegate_capture：收工捕获（进度 / 推进记录 / 改动）。
 */
export type DelegationGrantCode =
  | 'delegate_memory'
  | 'delegate_inquiry'
  | 'delegate_capture';

/**
 * delegation.policy_recorded 事件 payload。
 *
 * 项目级有界授权：grants 已去重并按固定顺序保存；空数组表示撤销。
 * 最新一条策略事件即当前有效策略，完全替换旧策略。
 * maxCommands 是单份提案的命令上限，maxApprovals 是累计批准次数上限。
 */
export interface DelegationPolicyRecordedPayload {
  policyId: string;
  grants: DelegationGrantCode[];
  maxCommands: number;
  maxApprovals: number;
  reason: string;
}

// ---------------------------------------------------------------------------
// 汇报快照：report.recorded 事件的 payload
// ---------------------------------------------------------------------------

/**
 * report.recorded 事件 payload。
 *
 * 快照字段完全沿用 report/v1，由命令层在记录时生成并冻结；
 * 客户端只能提交 label / versionId / reason，不能提交 snapshot。
 */
export interface ReportRecordedPayload {
  reportId: string;
  /** 去空白后 1–80 字。 */
  label: string;
  /** null 表示项目级快照。 */
  versionId: string | null;
  snapshot: ReportSnapshot;
}

// ---------------------------------------------------------------------------
// 需求论证：requirement.recorded 事件的 payload 与固定种类
// ---------------------------------------------------------------------------

/**
 * 需求论证的固定种类；一旦发布就向后兼容，只能追加。
 *
 * - problem：要解决的问题 / 缺口；
 * - evidence：支持或反对当前方向的事实；
 * - boundary：边界 / 不做的事；
 * - alternative：被考虑的备选与取舍；
 * - assumption：假设，必须带可证伪条件（falsify）。
 */
export type RequirementKind = 'problem' | 'evidence' | 'boundary' | 'alternative' | 'assumption';

/**
 * requirement.recorded 事件 payload。
 *
 * 只追加论证事实，不改版本字段、状态或进度。
 * supersedes 引用同一版本里当时仍有效的论证 id，由读取端派生 active / superseded。
 */
export interface RequirementRecordedPayload {
  requirementId: string;
  versionId: string;
  kind: RequirementKind;
  text: string;
  /** 来源事实引用（`kind:id`），可为空数组。 */
  refs: string[];
  /** assumption 必填的可证伪条件；其它种类可为 null。 */
  falsify: string | null;
  /** 被本条论证取代的旧论证 id。 */
  supersedes: string[];
  /** 记录原因；未提供时为 null。 */
  reason: string | null;
}

// ---------------------------------------------------------------------------
// 来源：source.recorded 事件的 payload 与只读投影
// ---------------------------------------------------------------------------

/**
 * source.recorded 事件 payload。
 *
 * 只追加需求原文与引用锚点，不改任何实体；来源文本只读，不提供编辑 / 删除。
 * chunking 记录写入时的分块规则版本，读取端遇到未知规则显示 unknown，不重切。
 */
export interface SourceRecordedPayload {
  sourceId: string;
  title: string;
  text: string;
  uri: string | null;
  chunking: string;
  reason: string | null;
}

// ---------------------------------------------------------------------------
// 风险处置：risk.disposition_recorded 事件的 payload 与只读投影
// ---------------------------------------------------------------------------

/**
 * 人对风险的态度：接受 / 缓解 / 观察。
 * 处置只是可审计的事实，不是关闭风险；风险仍由 complete_node / cancel_node 结束。
 */
export type RiskDispositionDecision = 'accept' | 'mitigate' | 'watch';

/**
 * risk.disposition_recorded 事件 payload。
 * 新事件写全字段；旧事件缺失字段由投影兼容为 null，不伪造默认值。
 */
export interface RiskDispositionRecordedPayload {
  dispositionId: string;
  riskId: string;
  decision: RiskDispositionDecision;
  reason: string;
  /** 复核日期 YYYY-MM-DD；未设置时为 null。 */
  reviewAt: string | null;
}

/**
 * 一条风险处置事实：事件 payload + 事件元信息。
 * 旧事件缺失的 payload 字段为 null；eventId / revision / 时间 / actor 来自事件本身。
 */
export interface RiskDispositionRecord {
  dispositionId: string | null;
  riskId: string | null;
  decision: RiskDispositionDecision | null;
  reason: string | null;
  reviewAt: string | null;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

// ---------------------------------------------------------------------------
// 决策：decision.recorded / decision.resolved 事件的 payload 与只读投影
// ---------------------------------------------------------------------------

/** 决策选项：key 稳定定位选项，label 供人阅读，commands 为裁决后同批执行的可逆命令。 */
export interface DecisionOptionInput {
  key: string;
  label: string;
  tradeoff?: string | null;
  commands?: Command[];
}

/** 写入事件后的选项：所有可选字段归一为 null / 空数组。 */
export interface DecisionOptionRecord {
  key: string;
  label: string;
  tradeoff: string | null;
  commands: Command[];
}

/**
 * decision.recorded 事件 payload。
 * 记录时保存完整选项与内嵌命令；选项命令上限由命令层 / 草案校验收口。
 */
export interface DecisionRecordedPayload {
  decisionId: string;
  title: string | null;
  question: string | null;
  baseRevision: number;
  reason: string;
  options: DecisionOptionRecord[];
  recommendation: string | null;
  refs: string[];
  supersedes: string[];
  revisitWhen: string | null;
}

/** decision.resolved 事件 payload：只记录选择与原因，不复制选项命令。 */
export interface DecisionResolvedPayload {
  decisionId: string;
  optionKey: string;
  optionLabel: string;
  reason: string;
  /** 所选选项声明的命令数；实际执行命令数由投影按同一 planId 核验。 */
  optionCommandCount: number;
}

/**
 * decision.revisited 事件 payload。
 *
 * 回访只是注意力事实：不重开、不重新裁决、不取代任何决定。
 * 原因必填，用于审计这次回访为什么发生。
 */
export interface DecisionRevisitedPayload {
  decisionId: string;
  reason: string;
}

// ---------------------------------------------------------------------------
// 提案：plan.proposed 事件的 payload 与只读投影
// ---------------------------------------------------------------------------

/** 提案记录时保存的检查摘要（来自 checkPlan 的固定 finding 结构）。 */
export interface ProposalCheckFindingSummary {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  /** 0 基命令下标；计划级问题为 null。 */
  commandIndex: number | null;
  entityId: string | null;
}

export interface ProposalCheckSummary {
  blocking: number;
  warning: number;
  findings: ProposalCheckFindingSummary[];
}

/** 提案记录时保存的变更集摘要；只存计数，不复制完整 diff。 */
export interface ProposalDiffSummary {
  added: number;
  updated: number;
  removed: number;
}

/**
 * plan.proposed 事件 payload。
 * 完整命令保存在事件里，便于后续批准时按同一事实复查；上限 49 条由命令层校验。
 */
export interface ProposalPayload {
  proposalId: string;
  /** 提案对应的变更集 id；文件未提供时由记录方生成。 */
  planId: string;
  /** 提案所基于的项目 revision；必须是非负整数。 */
  baselineRevision: number;
  /** 为什么提出这份计划；必须非空。 */
  reason: string;
  /** 这组命令要解决什么；可选，去空白后 1–2000 字。旧事件缺失时为 null。 */
  intent?: string | null;
  commands: Command[];
  check: ProposalCheckSummary;
  diff: ProposalDiffSummary;
}

/** 提案投影：事件事实 + 事件元信息，不进入事实表。 */
export type ProposalResolutionDecision = 'approve' | 'reject';

/** 提案状态由事件事实派生：提出 → （批准 → 已应用）或 驳回。 */
export type ProposalStatus = 'proposed' | 'approved' | 'rejected' | 'applied';

/**
 * 代批来源：哪条委派策略、哪些授权码在同一命令内批准了提案。
 * 旧事件与人工批准没有该字段，投影为 null。
 */
export interface ProposalDelegatedBy {
  policyId: string;
  grantCodes: DelegationGrantCode[];
  policyEventId: string;
}

/** 裁决事件（plan.approved / plan.rejected）的事实投影。 */
export interface ProposalResolution {
  decision: ProposalResolutionDecision;
  /** 驳回必填；批准可选。 */
  reason: string | null;
  eventId: string;
  projectRevision: number;
  resolvedAt: string;
  actorId: string;
  actorType: ActorType;
  /** 代批来源；人工批准或旧事件为 null。 */
  delegatedBy: ProposalDelegatedBy | null;
}

/**
 * 提案投影：事件事实 + 事件元信息，不进入事实表。
 * status / appliedRevision 都由事件流计算，不落额外存储字段。
 */
export interface ProposalRecord extends ProposalPayload {
  projectId: string;
  eventId: string;
  projectRevision: number;
  proposedAt: string;
  actorId: string;
  actorType: ActorType;
  status: ProposalStatus;
  resolution: ProposalResolution | null;
  /** 同一 planId 首次出现在非提案事件流中的 revision；未应用为 null。 */
  appliedRevision: number | null;
}

// ---------------------------------------------------------------------------
// 演化数据结构：独立成表，不与任何实体共用结构
// ---------------------------------------------------------------------------

export type GoalScope = 'version' | 'longterm';
export type GoalKind = 'implementation' | 'exploration';
export type GoalRemovalKind = 'achieved' | 'redirected';
export type ProgressKind = 'implementation' | 'exploration';

export interface GoalRecord {
  id: string;
  projectId: string;
  parentGoalId: string | null;
  name: string;
  content: string;
  status: LifecycleStatus;
  scope: GoalScope;
  versionId: string | null;
  systemId: string | null;
  kind: GoalKind;
  itemIds: string[];
  progress: number | null;
  removalKind: GoalRemovalKind | null;
  removalReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GoalView extends GoalRecord {}

export interface GoalDelta {
  goalId: string;
  goalName: string;
  goalContent: string;
  before: number | null;
  after: number | null;
}

export interface ProgressRecord {
  id: string;
  projectId: string;
  nodeId: string;
  kind: ProgressKind;
  content: string;
  outcome: string;
  cognition: string;
  decisions: string;
  goalDeltas: GoalDelta[];
  createdAt: string;
  actorId: string;
}

export interface ExpectationEntry {
  text: string;
  changedAt: string;
  reason: string;
}

export interface VersionExpectationRecord {
  id: string;
  projectId: string;
  ownerType: 'version' | 'project';
  ownerId: string;
  current: string;
  history: ExpectationEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface ItemActivityRecord {
  id: string;
  projectId: string;
  nodeId: string;
  systemId: string | null;
  active: boolean;
  updatedAt: string;
}

/**
 * 规范化项目状态：每个实体一个集合，关系独立成边。
 */
export interface ProjectState {
  project: ProjectMeta;
  items: Record<string, ItemRecord>;
  systems: Record<string, SystemRecord>;
  versions: Record<string, VersionRecord>;
  goals: Record<string, GoalRecord>;
  progressRecords: ProgressRecord[];
  expectations: VersionExpectationRecord[];
  itemActivities: ItemActivityRecord[];
  itemParents: ItemParentLink[];
  dependencies: DependencyEdge[];
  systemLinks: SystemLink[];
  systemRelations: SystemRelation[];
  events: DomainEvent[];
}

// ---------------------------------------------------------------------------
// 派生结果（只读，不入库）
// ---------------------------------------------------------------------------

export interface ProgressResult {
  value: number | null;
  accepted: boolean;
  strategyVersion: string;
  unknownChildren: string[];
  source: 'status' | 'measured' | 'strategy' | 'weighted';
}

export interface AcceptanceResult {
  accepted: boolean;
  unmetRequiredCriteria: string[];
  incompleteChildren: string[];
  reasons: string[];
}

export type BlockedReasonType =
  | 'prerequisite_incomplete'
  | 'prerequisite_cancelled'
  | 'prerequisite_missing';

export interface BlockedReason {
  prerequisiteId: string;
  type: BlockedReasonType;
  rootCauseId: string | null;
}

// ---------------------------------------------------------------------------
// 风险：复用事项实体（type='risk'），只派生视图，不新增表
// ---------------------------------------------------------------------------

/** 风险事项的类型标记；与缺陷同构，都是普通事项的一个种类。 */
export const RISK_ITEM_TYPE = 'risk';

/**
 * 风险严重度。来自 metadata.severity，是开放 metadata 中唯一被识别的严重度约定；
 * 缺失或非法值在 RiskView 中显式为 null，不猜测等级。
 */
export type RiskSeverity = 'low' | 'medium' | 'high' | 'critical';

export const RISK_SEVERITIES: readonly RiskSeverity[] = ['low', 'medium', 'high', 'critical'];

/**
 * 风险读模型：风险以事项为载体（type='risk'），这里是面向登记与「下一步」判断的投影。
 * 不进入事实表，也不参与交付进度聚合。
 */
export interface RiskView {
  id: string;
  name: string;
  goal: string;
  status: LifecycleStatus;
  /** metadata.severity；缺失或非法时为 null。 */
  severity: RiskSeverity | null;
  owner: string | null;
  /** 非 completed / cancelled 即开放；开放风险进入 ProjectSummary.openRiskIds。 */
  open: boolean;
  /** metadata.mitigation（应对措施）；缺失或非法时为 null。 */
  mitigation: string | null;
  /** metadata.relatedItemIds 中真实存在且未删除的事项；非法条目被显式忽略。 */
  relatedItemIds: string[];
  /** 通过 GoalRecord.itemIds 关联到该风险的目标 id。 */
  relatedGoalIds: string[];
  /** 已提交证据数：关闭风险时与明确结论（complete_node 的 reason）二选一。 */
  evidenceCount: number;
  parentId: string | null;
  /** 被忽略的 metadata 键 / 条目（如 severity、relatedItemIds[1]），便于排查而非静默吞掉。 */
  ignoredMetadataKeys: string[];
}

// ---------------------------------------------------------------------------
// 读模型：彻底按实体拆开，前端 / CLI 不再消费统一树
// ---------------------------------------------------------------------------

export interface ItemReadModel extends ItemRecord {
  /** 派生自 itemParents 边表，方便视图建树。 */
  parentId: string | null;
  progress: ProgressResult;
  acceptance: AcceptanceResult;
  blockedBy: BlockedReason[];
  ready: boolean;
  systemIds: string[];
  children: ItemReadModel[];
}

export interface SystemReadModel extends SystemRecord {
  progress: ProgressResult;
  itemIds: string[];
  /** 该系统参与的关系（出边 + 入边）。 */
  relations: SystemRelation[];
}

export interface VersionReadModel extends VersionRecord {
  itemIds: string[];
  readiness: 'unknown' | 'incomplete' | 'ready';
  expectation: string | null;
}

export interface ProjectSummary {
  projectId: string;
  revision: number;
  itemCount: number;
  leafItemCount: number;
  systemCount: number;
  versionCount: number;
  statusCounts: Record<LifecycleStatus, number>;
  /** 派生视图字段：便于依赖图与统计直接使用。 */
  nodeCount: number;
  /** 兼容旧视图字段：等价于 leafItemCount。 */
  leafCount: number;
  unknownLeafCount: number;
  readyIds: string[];
  blockedIds: string[];
  /** 仍开放（非 completed / cancelled）的风险事项 id，供「下一步」判断。 */
  openRiskIds: string[];
}

/** v2 顶层读模型：前端 / CLI 按实体分别消费。 */
export interface ProjectReadModel {
  project: ProjectMeta;
  items: ItemReadModel[];
  systems: SystemReadModel[];
  versions: VersionReadModel[];
  summary: ProjectSummary;
  strategyVersion: string;
}
