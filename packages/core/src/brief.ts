import {
  effectiveScope,
  type AlignmentClauseView,
  type AlignmentCounts,
  type AlignmentStatus,
  type AlignmentSupportGoalView,
  type AlignmentUnmappedGoal,
} from './alignment.js';
import {
  buildCompletionPolicy,
  type CompletionPolicyProjection,
  type CompletionRequirementSource,
} from './completion-policy.js';
import {
  projectWitnesses,
  type WitnessCheckResult,
  type WitnessStaleReason,
} from './checks.js';
import { buildWorkReconcile, type WorkReconcileDeviation } from './contract.js';
import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { buildInquiries, type InquiryEntry } from './inquiry.js';
import { buildProjectMemory, type MemoryEntry } from './memory.js';
import { planMetaOfEvent } from './plan.js';
import {
  autoGoalProgress,
  evaluateVersion,
  findExpectation,
  listProgressRecords,
  nextAdvances,
  type AdvanceSuggestion,
} from './evolution.js';
import { childItemIds, descendantItemIds, itemParentId, systemIdsOf } from './graph.js';
import {
  buildThreadRounds,
  pendingEntries,
  summarizeThreadEntries,
  type ThreadPendingEntry,
  type WorkThreadSummary,
} from './thread.js';
import type {
  AcceptanceResult,
  BlockedReason,
  BlockedReasonType,
  CompletionRequirementCode,
  CriterionStatus,
  DomainEvent,
  Evidence,
  ExpectationEntry,
  GoalRecord,
  ItemRecord,
  LifecycleStatus,
  ProgressRecord,
  ProgressResult,
  ProjectState,
  RiskView,
  VersionRecord,
} from './types.js';
import { RISK_ITEM_TYPE } from './types.js';

/**
 * 开工包协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件。
 */
export const BRIEF_SCHEMA_VERSION = 'brief/v1' as const;

/** 下一步动作的固定词表；输出顺序永远按这个顺序。 */
export type BriefActionId =
  | 'start'
  | 'continue'
  | 'submit_review'
  | 'complete'
  | 'reopen'
  | 'cancel'
  | 'wait'
  | 'address_acceptance';

const ACTION_ORDER: readonly BriefActionId[] = [
  'start',
  'continue',
  'submit_review',
  'complete',
  'reopen',
  'cancel',
  'wait',
  'address_acceptance',
];

export interface BriefAction {
  id: BriefActionId;
  reason: string;
}

/**
 * 开工前事实缺口。
 *
 * 这是**启发式提醒**，不是领域不变量：它不阻止任何命令，也不改变事实状态；
 * 每条缺口都必须能解释「缺了什么」并给出关闭方式。规则固定，不引入配置系统。
 */
export type BriefGapSeverity = 'blocking' | 'warning';

/** 固定规则；顺序即同一严重度下的输出顺序。 */
export type BriefGapCode =
  | 'missing_version_expectation'
  | 'missing_goal'
  | 'missing_required_criterion'
  | 'missing_system'
  | 'blocked'
  | 'unknown_progress'
  | 'unmitigated_high_risk';

export interface BriefGap {
  code: BriefGapCode;
  /** blocking：开工前应先补齐或显式接受；warning：可以开工，但应知晓。 */
  severity: BriefGapSeverity;
  /** 人读说明：缺了什么、如何关闭。 */
  message: string;
  /** 需要补齐或处理的实体 id（目标、版本、阻塞前置、风险等）。 */
  entityId: string;
}

const GAP_RULE_ORDER: readonly BriefGapCode[] = [
  'missing_version_expectation',
  'missing_goal',
  'missing_required_criterion',
  'missing_system',
  'blocked',
  'unknown_progress',
  'unmitigated_high_risk',
];

const GAP_SEVERITY_RANK: Record<BriefGapSeverity, number> = {
  blocking: 0,
  warning: 1,
};

/** 固定排序：blocking 在前，再按规则顺序，最后按 entityId。 */
function sortGaps(gaps: BriefGap[]): BriefGap[] {
  return gaps.sort(
    (a, b) =>
      GAP_SEVERITY_RANK[a.severity] - GAP_SEVERITY_RANK[b.severity] ||
      GAP_RULE_ORDER.indexOf(a.code) - GAP_RULE_ORDER.indexOf(b.code) ||
      a.entityId.localeCompare(b.entityId),
  );
}

/** 目标与状态：事实字段 + 派生进度，未知进度显式为 null。 */
export interface BriefTarget {
  id: string;
  name: string;
  type: string;
  status: LifecycleStatus;
  goal: string;
  owner: string | null;
  parentId: string | null;
  /** 没有子事项即叶子；只有叶子能上报人工进度。 */
  isLeaf: boolean;
  progress: {
    value: number | null;
    accepted: boolean;
    strategyVersion: string;
    unknownChildren: string[];
    source: ProgressResult['source'];
  };
}

export interface BriefEvidence {
  id: string;
  uri: string;
  description: string;
  criterionIds: string[];
  createdAt: string;
}

/**
 * 每条件见证结果的固定展示上限：只带最新一条同命令检查。
 *
 * 上限固定而不是配置项：开工包是摘要，完整历史仍在事件流里。
 */
export const BRIEF_WITNESS_RESULT_LIMIT = 1;

/** 单条件见证历史的截断元信息：总数、保留数、上限与是否截断。 */
export interface BriefWitnessTruncation {
  /** 与当前绑定命令相同的检查总数。 */
  total: number;
  /** 实际展示的检查数（≤ limit）。 */
  kept: number;
  limit: number;
  truncated: boolean;
}

/**
 * 开工包里的单条件见证摘要。
 *
 * 只搬运 checks.ts 的 witness 投影，不新增判定：
 * - command / expectedExitCode / timeoutMs 是最新绑定；
 * - latest 是最近一条同命令检查（固定上限 BRIEF_WITNESS_RESULT_LIMIT 条）；
 * - staleReason 与 latest.staleReason 相同，没有检查时为 null；
 * - closeCommand 是下一条可执行命令（重跑见证）。
 *
 * 未绑定见证的条件为 null；不改变验收、门禁或任何事实。
 */
export interface BriefCriterionWitness {
  command: string;
  expectedExitCode: number | null;
  timeoutMs: number | null;
  latest: WitnessCheckResult | null;
  staleReason: WitnessStaleReason | null;
  /** 关闭命令：重跑该条件见证；已带事项与条件 id，可直接执行。 */
  closeCommand: string;
  truncation: BriefWitnessTruncation;
}

export interface BriefCriterion {
  id: string;
  description: string;
  required: boolean;
  status: CriterionStatus;
  evidenceIds: string[];
  /** 按 evidenceIds 解析出的证据；悬空 id 被忽略而不是猜测内容。 */
  evidence: BriefEvidence[];
  /** 见证摘要；没有绑定见证时为 null。 */
  witness: BriefCriterionWitness | null;
}

/** 前置依赖：即使已完成也列出，便于看清完整依赖面。 */
export interface BriefPrerequisite {
  id: string;
  name: string | null;
  status: LifecycleStatus | null;
  /** 是否正被这条前置阻塞（与 ProjectCalculator.blockedBy 同一口径）。 */
  blocked: boolean;
  blockType: BlockedReasonType | null;
  rootCauseId: string | null;
  rootCauseName: string | null;
}

/** 后续依赖：本事项完成后会解锁的事项。 */
export interface BriefDependent {
  id: string;
  name: string | null;
  status: LifecycleStatus | null;
}

export interface BriefDependencies {
  prerequisites: BriefPrerequisite[];
  dependents: BriefDependent[];
  /** 阻塞根因去重后按 id 排序；名字解析不到时为 null。 */
  rootCauses: Array<{ id: string; name: string | null }>;
  blocked: boolean;
}

export interface BriefNext {
  /** 当前最该做的一步；没有可用动作（如已取消）时为 null。 */
  primary: BriefActionId | null;
  allowed: BriefAction[];
  forbidden: BriefAction[];
}

/**
 * 上下文每类列表的上限：避免历史把开工包的重点淹没。
 * 上限在过滤与排序之后生效，未确认 Q&A 不占名额。
 */
export const BRIEF_CONTEXT_LIMIT = 5;

/**
 * 调用方注入的版本 Q&A。
 *
 * core 不读数据库、不发网络请求：CLI 等调用方读取版本 Q&A 后传入，
 * 这里只保留「已确认」且属于当前版本上下文的条目。未确认的讨论不是结论。
 */
export interface BriefVersionQa {
  id: string;
  versionId: string;
  question: string;
  answer: string;
  /** 关联目标或事项标号；空串表示未关联。 */
  relatedRef?: string;
  /** false 表示讨论中，绝不进入开工包结论。 */
  confirmed: boolean;
  /** 版本内展示顺序；缺省按 0 处理。 */
  sortOrder?: number;
}

/** 关联目标：名称 / 内容 / 状态 / 自动估算进度。 */
export interface BriefContextGoal {
  id: string;
  name: string;
  content: string;
  status: LifecycleStatus;
  /** autoGoalProgress：有子目标按子目标，否则按挂载事项完成度；0~1。 */
  estimatedProgress: number;
}

/** 版本预期：当前结论 + 最近修订（新的在前，最多 BRIEF_CONTEXT_LIMIT 条）。 */
export interface BriefContextExpectation {
  current: string;
  history: ExpectationEntry[];
}

/** 最近推进记录：只保留决策相关字段。 */
export interface BriefContextRecord {
  id: string;
  nodeId: string;
  kind: ProgressRecord['kind'];
  content: string;
  outcome: string;
  cognition: string;
  decisions: string;
  createdAt: string;
}

/** 已确认的版本 Q&A；讨论中的条目不出现。 */
export interface BriefContextQa {
  id: string;
  question: string;
  answer: string;
  relatedRef: string;
}

/**
 * 决策上下文：开工时「之前为什么这样定」的只读投影。
 *
 * 与目标字段分开；空上下文用空数组 / null 显式表达，不猜测内容。
 * 所有列表有上限、固定排序，同一 revision 输出稳定。
 */
export interface BriefContext {
  /** 事项所属版本或版本自身；为 null 时没有版本预期与 Q&A。 */
  versionId: string | null;
  goals: BriefContextGoal[];
  expectation: BriefContextExpectation | null;
  recentRecords: BriefContextRecord[];
  confirmedQa: BriefContextQa[];
  /**
   * 线程上下文：上一回合裁决 / 回流、待处理回流与未决条数。
   *
   * 复用 thread/v1 投影，与 thread 命令同口径；无回合时显式为 null / 空数组。
   * 事项开工包取该事项的线程；版本开工包只聚合版本子树内的回合，不跨版本混入。
   */
  thread: WorkThreadSummary;
}

/**
 * 开工包记忆默认上限：只带当前范围最相关的有效结论。
 *
 * 记忆是只读提示：不改变验收、依赖、ready 或任何命令合法性。
 */
export const BRIEF_MEMORY_LIMIT = 5;

/**
 * 开工包里的有效记忆：按当前节点 / 版本范围选取的 active 结论。
 *
 * 来源与状态原样保留（复用 memory/v1 投影），便于判断「这条结论从哪来、是否仍有效」。
 * 空范围用空数组显式表达，不猜测内容。
 */
export interface BriefMemory {
  /** 选取范围：版本 id；null 表示没有版本范围（项目级）。 */
  versionId: string | null;
  /** 当前范围内的有效结论，固定排序并截断。 */
  entries: MemoryEntry[];
  /** 截断前的有效结论总数。 */
  total: number;
  truncated: boolean;
}

/** 开工包问询默认上限：只带最相关的未回答问题。 */
export const BRIEF_INQUIRY_LIMIT = 5;

/**
 * 开工包里的未回答问询：只含 open，blocking 在前，固定排序并截断。
 *
 * 问询只是提示：不改变缺口、下一步或任何命令合法性。
 */
export interface BriefInquiries {
  /** 当前范围内的未回答问询，最多 BRIEF_INQUIRY_LIMIT 条。 */
  entries: InquiryEntry[];
  /** 截断前的未回答问询总数。 */
  total: number;
  truncated: boolean;
}

/**
 * 开工包里的完成策略提示：只引用未满足要求，不新增提示码。
 *
 * code 直接复用 completion-policy/v1 的既有要求码；closeHint 也来自同一投影，
 * 这里不重新判定，也不生成新的规则词表。
 */
export interface BriefPolicyHint {
  code: CompletionRequirementCode;
  source: CompletionRequirementSource;
  /** 该要求下未满足的条数（含投影展示上限之外省略的条数）。 */
  unmet: number;
  /** 固定关闭提示；与策略投影逐字一致。 */
  closeHint: string;
}

/**
 * 开工包里的完成策略：直接复用 completion-policy/v1 投影。
 *
 * 只读提示：不改变缺口规则、下一步或任何命令合法性。
 * 没有策略时 empty=true、requirements / hints 为空，行为与未引入策略时一致。
 */
export interface BriefPolicy extends CompletionPolicyProjection {
  /**
   * 未满足要求的提示；code 复用要求码，不新增提示码。
   *
   * 缺口规则保持固定：策略未满足不会伪造 BriefGap，而是通过这里引用同一投影。
   */
  hints: BriefPolicyHint[];
}

/** 开工包契约偏差默认上限：只带最需要关注的偏差，避免长契约淹没开工事实。 */
export const BRIEF_CONTRACT_DEVIATION_LIMIT = 5;

/**
 * 开工包里的契约偏差：直接复用 reconcile/v1 投影，不重算规则。
 *
 * 固定 code 顺序并截断；确认不改变偏差是否出现，只带出 acknowledged 与理由。
 * 没有契约（只会有 contract_missing 提示）或全部事实已修复时 entries 为空。
 */
export interface BriefContractDeviations {
  contractId: string | null;
  /** 当前契约下的偏差，按 reconcile/v1 固定顺序，最多 BRIEF_CONTRACT_DEVIATION_LIMIT 条。 */
  entries: WorkReconcileDeviation[];
  /** 截断前的偏差总数。 */
  total: number;
  truncated: boolean;
}

/** 单个变更集在开工包范围内的相关事件聚合。 */
export interface BriefChangePlan {
  planId: string;
  reason: string | null;
  /** 该变更集在范围内的相关事件数。 */
  events: number;
  /** 相关事件的最小 / 最大 projectRevision。 */
  startRevision: number;
  endRevision: number;
  /** 事件类型去重并排序。 */
  types: string[];
}

/**
 * 自某个 revision 以来的变更对照：只聚合带 plan 元信息的事件。
 *
 * 只读审计，不重放、不提供回滚；范围按当前状态计算（见 buildBriefChanges）。
 */
export interface BriefChanges {
  /** 起点（不含）：只统计 projectRevision > sinceRevision 的事件。 */
  sinceRevision: number;
  /** 生成开工包时的项目 revision。 */
  currentRevision: number;
  /** 范围内带 plan 元信息的事件总数。 */
  events: number;
  /** 范围内事件的最小 / 最大 revision；没有事件时为 null。 */
  startRevision: number | null;
  endRevision: number | null;
  /** 范围内事件类型去重并排序。 */
  types: string[];
  /** 按 planId 聚合；endRevision 倒序，相同按 planId。 */
  plans: BriefChangePlan[];
}

export interface WorkBrief {
  schemaVersion: typeof BRIEF_SCHEMA_VERSION;
  /** 由调用方注入；为同一 revision 输出稳定，CLI 注入 project.updatedAt。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  target: BriefTarget;
  criteria: BriefCriterion[];
  evidence: BriefEvidence[];
  acceptance: AcceptanceResult;
  dependencies: BriefDependencies;
  ready: boolean;
  next: BriefNext;
  /** 开工前事实缺口；固定规则、固定排序，空数组表示没有发现缺口。 */
  gaps: BriefGap[];
  /** 决策上下文：关联目标、版本预期修订、最近推进记录与已确认 Q&A。 */
  context: BriefContext;
  /** 当前节点所属版本范围内的有效记忆；只读提示，不改变任何门禁。 */
  memory: BriefMemory;
  /** 当前节点、所属版本与项目范围内的未回答问询；只读提示，不改变任何门禁。 */
  inquiries: BriefInquiries;
  /** 当前事项的契约偏差（含已确认）；只读提示，不重算 reconcile 规则。 */
  contractDeviations: BriefContractDeviations;
  /** 当前事项继承的完成策略；只读提示，未满足项不改变缺口规则。 */
  policy: BriefPolicy;
  /** 自 sinceRevision 以来的相关变更；仅在调用方传入 sinceRevision 时出现。 */
  changes?: BriefChanges;
}

export interface BuildWorkBriefOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略，保证与树/汇报口径一致。 */
  derived?: DerivedOptions;
  /**
   * 调用方读取并注入的版本 Q&A；core 只保留已确认且属于当前版本的条目。
   * 不传等价于没有 Q&A，不读数据库也不发网络请求。
   */
  versionQa?: readonly BriefVersionQa[];
  /**
   * 变更对照起点（不含）。传入时开工包新增 changes：
   * 只聚合该 revision 之后、落在开工包范围内的带 plan 元信息事件。
   * 负数 / 大于当前 revision / 非整数直接 INVALID_ARGUMENT。
   */
  sinceRevision?: number;
  /** memory 条目上限；必须是正整数，默认 BRIEF_MEMORY_LIMIT。 */
  memoryLimit?: number;
}

function toBriefEvidence(evidence: Evidence): BriefEvidence {
  return {
    id: evidence.id,
    uri: evidence.uri,
    description: evidence.description,
    criterionIds: [...evidence.criterionIds],
    createdAt: evidence.createdAt,
  };
}

function lookupName(state: ProjectState, id: string): string | null {
  const item = state.items[id];
  if (item && item.deletedAt === null) return item.name;
  const system = state.systems[id];
  if (system && system.deletedAt === null) return system.name;
  const version = state.versions[id];
  if (version && version.deletedAt === null) return version.name;
  return null;
}

/**
 * 与绑定命令相同的合法检查事件数。
 *
 * 只用于截断标注；检查的选取仍由 checks.ts 的 projectWitnesses 负责，
 * 这里不重新判断哪条最新，也不改变任何口径。
 */
function witnessCheckCount(
  state: ProjectState,
  nodeId: string,
  criterionId: string,
  command: string,
): number {
  let total = 0;
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== nodeId) continue;
    if (event.type !== 'criterion.checked') continue;
    if (event.payload['criterionId'] !== criterionId) continue;
    const eventCommand = event.payload['command'];
    if (typeof eventCommand !== 'string' || eventCommand.trim() !== command) continue;
    const exitCode = event.payload['exitCode'];
    if (typeof exitCode !== 'number' || !Number.isInteger(exitCode)) continue;
    total += 1;
  }
  return total;
}

/**
 * 每条件的见证摘要：绑定命令、最近同命令结果、过期原因与关闭命令。
 *
 * 未绑定 / 已清除的条件不产生条目；每条件最多展示
 * BRIEF_WITNESS_RESULT_LIMIT 条结果，并用 truncation 标注是否截断。
 */
function buildBriefWitnesses(
  state: ProjectState,
  itemId: string,
): Map<string, BriefCriterionWitness> {
  const out = new Map<string, BriefCriterionWitness>();
  for (const witness of projectWitnesses(state, itemId)) {
    if (witness.command === null) continue;
    const total = witnessCheckCount(state, itemId, witness.criterionId, witness.command);
    const kept = Math.min(total, BRIEF_WITNESS_RESULT_LIMIT);
    out.set(witness.criterionId, {
      command: witness.command,
      expectedExitCode: witness.expectedExitCode,
      timeoutMs: witness.timeoutMs,
      latest: witness.check === null ? null : { ...witness.check },
      staleReason: witness.staleReason,
      closeCommand: `rdhub witness run ${itemId} --criterion ${witness.criterionId}`,
      truncation: {
        total,
        kept,
        limit: BRIEF_WITNESS_RESULT_LIMIT,
        truncated: total > kept,
      },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 缺口规则：固定、可解释、可关闭；只是启发式提醒，不是领域不变量。
// ---------------------------------------------------------------------------

/** 事项所属的版本（沿父链向上找第一个版本容器）；不在版本下时为 null。 */
export function containingVersionId(state: ProjectState, itemId: string): string | null {
  const seen = new Set<string>([itemId]);
  let cursor = itemParentId(state, itemId);
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const version = state.versions[cursor];
    if (version !== undefined) return version.deletedAt === null ? cursor : null;
    cursor = state.items[cursor] === undefined ? null : itemParentId(state, cursor);
  }
  return null;
}

/** 上下文范围：版本、关联目标、参与匹配推进记录的事项；由调用方按目标类型收窄。 */
interface ContextScope {
  versionId: string | null;
  goalIds: readonly string[];
  itemIds: readonly string[];
}

/**
 * 构建决策上下文：只读、纯函数，所有列表固定排序并截断到 BRIEF_CONTEXT_LIMIT。
 *
 * 来源口径：
 * - 关联目标：调用方给出的目标 id（事项：挂载该事项的目标；版本：版本目标），不含已取消目标；
 * - 版本预期：只取 context.versionId 对应版本，其他版本的历史不混入；
 * - 推进记录：挂在范围内事项上，或 goalDeltas 指向范围内目标的记录，最近的在最前；
 * - Q&A：只取调用方注入、已确认且 versionId 与上下文一致的条目；讨论中的永远不出现。
 */
function buildBriefContext(
  state: ProjectState,
  scope: ContextScope,
  versionQa: readonly BriefVersionQa[] | undefined,
): BriefContext {
  const goalIdSet = new Set(scope.goalIds);
  const itemIdSet = new Set(scope.itemIds);

  const goals: BriefContextGoal[] = [...goalIdSet]
    .sort((a, b) => a.localeCompare(b))
    .map((id) => state.goals?.[id])
    .filter((goal): goal is GoalRecord => goal !== undefined)
    .slice(0, BRIEF_CONTEXT_LIMIT)
    .map((goal) => ({
      id: goal.id,
      name: goal.name,
      content: goal.content,
      status: goal.status,
      estimatedProgress: autoGoalProgress(state, goal.id).progress,
    }));

  const expectationRecord =
    scope.versionId === null ? undefined : findExpectation(state, 'version', scope.versionId);
  const expectation: BriefContextExpectation | null =
    expectationRecord === undefined
      ? null
      : {
          current: expectationRecord.current,
          history: [...expectationRecord.history]
            .sort(
              (a, b) =>
                b.changedAt.localeCompare(a.changedAt) || a.text.localeCompare(b.text),
            )
            .slice(0, BRIEF_CONTEXT_LIMIT)
            .map((entry) => ({ ...entry })),
        };

  const recentRecords: BriefContextRecord[] = listProgressRecords(state)
    .filter(
      (record) =>
        itemIdSet.has(record.nodeId) ||
        record.goalDeltas.some((delta) => goalIdSet.has(delta.goalId)),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    .slice(0, BRIEF_CONTEXT_LIMIT)
    .map((record) => ({
      id: record.id,
      nodeId: record.nodeId,
      kind: record.kind,
      content: record.content,
      outcome: record.outcome,
      cognition: record.cognition,
      decisions: record.decisions,
      createdAt: record.createdAt,
    }));

  const confirmedQa: BriefContextQa[] = (versionQa ?? [])
    .filter(
      (entry) =>
        entry.confirmed &&
        scope.versionId !== null &&
        entry.versionId === scope.versionId,
    )
    .sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id),
    )
    .slice(0, BRIEF_CONTEXT_LIMIT)
    .map((entry) => ({
      id: entry.id,
      question: entry.question,
      answer: entry.answer,
      relatedRef: entry.relatedRef ?? '',
    }));

  return {
    versionId: scope.versionId,
    goals,
    expectation,
    recentRecords,
    confirmedQa,
    thread: emptyThreadSummary(),
  };
}

/**
 * 构建开工包记忆：只取当前版本范围内的 active 结论，复用 memory/v1 过滤与排序。
 *
 * 记忆只是提示：这里不修改任何事实，也不参与验收 / 依赖 / ready 判定。
 */
function buildBriefMemory(
  state: ProjectState,
  versionId: string | null,
  generatedAt: string,
  limit: number | undefined,
): BriefMemory {
  const memoryLimit = limit ?? BRIEF_MEMORY_LIMIT;
  if (!Number.isInteger(memoryLimit) || memoryLimit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `memoryLimit 必须是正整数：${memoryLimit}`, {
      memoryLimit,
    });
  }
  const memory = buildProjectMemory(state, {
    generatedAt,
    status: 'active',
    ...(versionId === null ? {} : { version: versionId }),
    limit: memoryLimit,
  });
  return {
    versionId: memory.filter.versionId,
    entries: memory.entries,
    total: memory.counts.total,
    truncated: memory.truncated,
  };
}

/**
 * 构建开工包问询：只取范围内未回答的问询，blocking 在前，最多 BRIEF_INQUIRY_LIMIT 条。
 *
 * 顺序直接复用 inquiry/v1 的固定排序；这里只做范围过滤与截断，
 * 不修改任何事实，也不参与缺口 / 下一步 / 命令合法性判定。
 */
function buildBriefInquiries(
  state: ProjectState,
  inScope: (entry: InquiryEntry) => boolean,
): BriefInquiries {
  // 每条问询至少一条 recorded 事件，因此事件数 + 1 足够枚举全部问询而不截断。
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const open = buildInquiries(state, {
    status: 'open',
    limit: eventCount + 1,
  });
  const matched = open.entries.filter(inScope);
  const entries = matched.slice(0, BRIEF_INQUIRY_LIMIT);
  return {
    entries,
    total: matched.length,
    truncated: matched.length > entries.length,
  };
}

/**
 * 构建开工包契约偏差：直接消费 buildWorkReconcile，按固定 code 顺序截断。
 *
 * contract_missing 只是「尚未记录契约」的提示，不算偏差；因此无契约时为空。
 * 已确认偏差仍保留（带 ack 状态与理由），只有事实修复后才从数组中消失。
 */
function buildBriefContractDeviations(
  state: ProjectState,
  itemId: string,
): BriefContractDeviations {
  const reconcile = buildWorkReconcile(state, itemId);
  const deviations = reconcile.deviations.filter(
    (deviation) => deviation.code !== 'contract_missing',
  );
  const entries = deviations.slice(0, BRIEF_CONTRACT_DEVIATION_LIMIT).map((deviation) => ({
    ...deviation,
  }));
  return {
    contractId: reconcile.contractId,
    entries,
    total: deviations.length,
    truncated: deviations.length > entries.length,
  };
}

/**
 * 构建开工包完成策略：直接消费 completion-policy/v1，不重算要求规则。
 *
 * hints 只从同一投影派生：每条未满足要求一条，code 复用要求码。
 * 缺口规则保持固定，策略未满足不新增 BriefGapCode。
 */
function buildBriefPolicy(state: ProjectState, itemId: string): BriefPolicy {
  const projection = buildCompletionPolicy(state, itemId);
  return {
    ...projection,
    target: { ...projection.target },
    source: projection.source === null ? null : { ...projection.source },
    requirements: projection.requirements.map((requirement) => ({
      ...requirement,
      unmet: requirement.unmet.map((entry) => ({ ...entry })),
    })),
    hints: projection.requirements
      .filter((requirement) => !requirement.satisfied)
      .map((requirement) => ({
        code: requirement.code,
        source: requirement.source,
        unmet: requirement.unmet.length + requirement.omitted,
        closeHint: requirement.closeHint,
      })),
  };
}

/** 事项问询范围：该事项、所属版本与项目；不扩散到子树或其它实体。 */
function itemInquiryScope(
  state: ProjectState,
  itemId: string,
): (entry: InquiryEntry) => boolean {
  const versionId = containingVersionId(state, itemId);
  return (entry) =>
    entry.scope === 'project' ||
    (entry.scope === 'item' && entry.scopeId === itemId) ||
    (entry.scope === 'version' && versionId !== null && entry.scopeId === versionId);
}

/** 版本问询范围：该版本、子树内目标 / 事项 / 系统与项目。 */
function versionInquiryScope(
  state: ProjectState,
  versionId: string,
): (entry: InquiryEntry) => boolean {
  const itemIds = new Set(descendantItemIds(state, versionId));
  const systemIds = new Set<string>();
  for (const id of [versionId, ...itemIds]) {
    for (const systemId of systemIdsOf(state, id)) systemIds.add(systemId);
  }
  const goalIds = new Set(
    Object.values(state.goals ?? {})
      .filter(
        (goal) =>
          (goal.scope === 'version' && goal.versionId === versionId) ||
          goal.itemIds.some((id) => itemIds.has(id)) ||
          (goal.systemId !== null && systemIds.has(goal.systemId)),
      )
      .map((goal) => goal.id),
  );
  return (entry) =>
    entry.scope === 'project' ||
    (entry.scope === 'version' && entry.scopeId === versionId) ||
    (entry.scope === 'item' && entry.scopeId !== null && itemIds.has(entry.scopeId)) ||
    (entry.scope === 'goal' && entry.scopeId !== null && goalIds.has(entry.scopeId)) ||
    (entry.scope === 'system' && entry.scopeId !== null && systemIds.has(entry.scopeId));
}

/** 空线程：没有回合时显式 null / 空数组，不猜测内容。 */
function emptyThreadSummary(): WorkThreadSummary {
  return { previousRound: null, pendingHandoffs: [], pending: { count: 0, ids: [] } };
}

/** 事项线程摘要：回合与未决全部复用 thread 投影，与 thread 命令同口径。 */
function itemThreadSummary(state: ProjectState, contract: WorkBrief): WorkThreadSummary {
  const rounds =
    buildThreadRounds(state, new Set([contract.target.id])).get(contract.target.id) ?? [];
  return summarizeThreadEntries(rounds, pendingEntries(state, contract, rounds));
}

/**
 * 版本线程摘要：只聚合版本子树内的回合，其他版本不混入。
 *
 * 版本没有单一合同，未决只统计待处理回流；验收 / 风险 / 阻塞仍由版本开工包自身分节给出，
 * 不替各事项猜测未决状态。
 */
function versionThreadSummary(
  state: ProjectState,
  itemIds: readonly string[],
): WorkThreadSummary {
  const rounds = [...buildThreadRounds(state, new Set(itemIds)).values()]
    .flat()
    .sort(
      (a, b) =>
        b.revision - a.revision ||
        a.itemId.localeCompare(b.itemId) ||
        a.workPlanId.localeCompare(b.workPlanId),
    );
  const pending: ThreadPendingEntry[] = rounds
    .filter((round) => round.handoff === 'pending')
    .map((round) => ({
      source: 'handoff',
      id: round.handoffPlanId,
      entityId: round.handoffPlanId,
      message: `回合 revision ${round.revision} 的回流待处理：${round.handoffPlanId}`,
    }));
  const summary = summarizeThreadEntries(rounds, pending);
  return {
    ...summary,
    pending: { count: summary.pendingHandoffs.length, ids: [...summary.pendingHandoffs] },
  };
}

function mountGoalIds(state: ProjectState, scopeIds: ReadonlySet<string>): Set<string> {
  return new Set(
    Object.values(state.goals ?? {})
      .filter(
        (goal) =>
          goal.status !== 'cancelled' && goal.itemIds.some((id) => scopeIds.has(id)),
      )
      .map((goal) => goal.id),
  );
}

/** 与版本开工包同一口径的风险范围，只是把「版本子树」换成「事项子树」。 */
function itemScopedRisks(
  state: ProjectState,
  calculator: ProjectCalculator,
  itemId: string,
): RiskView[] {
  const scopeIds = new Set([itemId, ...descendantItemIds(state, itemId)]);
  const goalIds = mountGoalIds(state, scopeIds);
  return calculator.risks().filter(
    (risk) =>
      risk.open &&
      (scopeIds.has(risk.id) ||
        risk.relatedItemIds.some((id) => scopeIds.has(id)) ||
        risk.relatedGoalIds.some((id) => goalIds.has(id))),
  );
}

/**
 * 范围关联的风险 id：风险自身、关联事项或关联目标命中范围。
 * 与开工包风险分节同一口径，但不要求风险仍开放：关闭风险的事件同样要看得到。
 */
function riskIdsForScope(
  calculator: ProjectCalculator,
  scopeIds: ReadonlySet<string>,
  goalIds: ReadonlySet<string>,
): Set<string> {
  const ids = new Set<string>();
  for (const risk of calculator.risks()) {
    if (
      scopeIds.has(risk.id) ||
      risk.relatedItemIds.some((id) => scopeIds.has(id)) ||
      risk.relatedGoalIds.some((id) => goalIds.has(id))
    ) {
      ids.add(risk.id);
    }
  }
  return ids;
}

/**
 * 事项开工包的变更范围：事项子树 + 与子树相交的未取消目标 + 关联风险。
 * 与风险分节的范围一致，只是不要求风险开放。
 */
function itemChangeScope(
  state: ProjectState,
  calculator: ProjectCalculator,
  itemId: string,
): Set<string> {
  const itemIds = new Set([itemId, ...descendantItemIds(state, itemId)]);
  const goalIds = mountGoalIds(state, itemIds);
  const riskIds = riskIdsForScope(calculator, itemIds, goalIds);
  return new Set([...itemIds, ...goalIds, ...riskIds]);
}

/**
 * 版本开工包的变更范围：版本自身 + 版本子树事项 + 该版本的未取消版本目标 + 关联风险。
 * 长线目标不进入版本范围，与版本开工包的风险 / 目标口径一致。
 */
function versionChangeScope(
  state: ProjectState,
  calculator: ProjectCalculator,
  versionId: string,
): Set<string> {
  const itemIds = new Set([versionId, ...descendantItemIds(state, versionId)]);
  const goalIds = new Set(
    Object.values(state.goals ?? {})
      .filter(
        (goal) =>
          goal.status !== 'cancelled' &&
          goal.scope === 'version' &&
          goal.versionId === versionId,
      )
      .map((goal) => goal.id),
  );
  const riskIds = riskIdsForScope(calculator, itemIds, goalIds);
  return new Set([...itemIds, ...goalIds, ...riskIds]);
}

/** 无 nodeId 的事件按 payload 中的显式引用键关联；plan 保留键不参与。 */
const EVENT_REFERENCE_KEYS = new Set([
  'prerequisiteId',
  'dependentId',
  'itemId',
  'goalId',
  'versionId',
]);

function payloadReferenceIds(payload: Record<string, unknown>): string[] {
  const out: string[] = [];
  const visit = (value: unknown, key: string | null): void => {
    if (key === 'plan') return;
    if (typeof value === 'string') {
      if (key !== null && EVENT_REFERENCE_KEYS.has(key)) out.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, key);
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [childKey, childValue] of Object.entries(value)) {
        visit(childValue, childKey);
      }
    }
  };
  visit(payload, null);
  return out;
}

/**
 * 事件是否落在开工包范围：
 * - 有 nodeId：nodeId 属于范围实体（子树 / 关联目标 / 关联风险）；
 * - 无 nodeId：payload 的显式引用键至少一个指向范围实体（如依赖边的两端）。
 */
function eventInBriefScope(event: DomainEvent, scopeIds: ReadonlySet<string>): boolean {
  if (event.nodeId !== null) return scopeIds.has(event.nodeId);
  return payloadReferenceIds(event.payload).some((id) => scopeIds.has(id));
}

/**
 * 构建自 sinceRevision 以来的变更对照。
 *
 * 口径：
 * - 只统计 projectId 与当前项目一致、projectRevision > sinceRevision 的事件；
 * - 范围按当前状态计算（不重放历史）：目标子树、关联目标与关联风险；
 * - 只聚合 payload 保留键 plan 存在的事件，按 planId 分组输出事件数 / revision 范围 / 事件类型；
 *   没有 plan 元信息的事件不进入聚合（与 plan log 同口径）。
 */
function buildBriefChanges(
  state: ProjectState,
  sinceRevision: number,
  scopeIds: ReadonlySet<string>,
): BriefChanges {
  if (
    !Number.isInteger(sinceRevision) ||
    sinceRevision < 0 ||
    sinceRevision > state.project.revision
  ) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `sinceRevision 必须是 0~${state.project.revision} 之间的整数：${sinceRevision}`,
      { sinceRevision, revision: state.project.revision },
    );
  }

  const groups = new Map<
    string,
    {
      planId: string;
      reason: string | null;
      events: number;
      startRevision: number;
      endRevision: number;
      types: Set<string>;
    }
  >();
  const types = new Set<string>();
  let events = 0;
  let startRevision: number | null = null;
  let endRevision: number | null = null;

  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (event.projectRevision <= sinceRevision) continue;
    if (!eventInBriefScope(event, scopeIds)) continue;
    const meta = planMetaOfEvent(event);
    if (meta === null) continue;

    events += 1;
    startRevision =
      startRevision === null ? event.projectRevision : Math.min(startRevision, event.projectRevision);
    endRevision =
      endRevision === null ? event.projectRevision : Math.max(endRevision, event.projectRevision);
    types.add(event.type);

    let group = groups.get(meta.id);
    if (group === undefined) {
      group = {
        planId: meta.id,
        reason: meta.reason,
        events: 0,
        startRevision: event.projectRevision,
        endRevision: event.projectRevision,
        types: new Set(),
      };
      groups.set(meta.id, group);
    }
    group.events += 1;
    group.startRevision = Math.min(group.startRevision, event.projectRevision);
    group.endRevision = Math.max(group.endRevision, event.projectRevision);
    group.types.add(event.type);
    if (group.reason === null && meta.reason !== null) group.reason = meta.reason;
  }

  const plans: BriefChangePlan[] = [...groups.values()]
    .map((group) => ({
      planId: group.planId,
      reason: group.reason,
      events: group.events,
      startRevision: group.startRevision,
      endRevision: group.endRevision,
      types: [...group.types].sort(),
    }))
    .sort(
      (a, b) => b.endRevision - a.endRevision || a.planId.localeCompare(b.planId),
    );

  return {
    sinceRevision,
    currentRevision: state.project.revision,
    events,
    startRevision,
    endRevision,
    types: [...types].sort(),
    plans,
  };
}

function blockerNames(state: ProjectState, blockedBy: readonly BlockedReason[]): string {
  return blockedBy
    .map((reason) => {
      const name = lookupName(state, reason.prerequisiteId);
      return name === null
        ? reason.prerequisiteId
        : `${name}(${reason.prerequisiteId})`;
    })
    .join('、');
}

function highRiskGaps(risks: readonly RiskView[]): BriefGap[] {
  return risks
    .filter(
      (risk) =>
        risk.open &&
        risk.mitigation === null &&
        (risk.severity === 'high' || risk.severity === 'critical'),
    )
    .map((risk) => ({
      code: 'unmitigated_high_risk' as const,
      severity: 'blocking' as const,
      message: `高严重度开放风险无应对措施：「${risk.name}」(${risk.severity})：请补充 mitigation 或关闭风险`,
      entityId: risk.id,
    }));
}

function workItemGaps(
  state: ProjectState,
  calculator: ProjectCalculator,
  item: ItemRecord,
  progress: ProgressResult,
  blockedBy: readonly BlockedReason[],
): BriefGap[] {
  const gaps: BriefGap[] = [];

  const versionId = containingVersionId(state, item.id);
  if (versionId !== null && findExpectation(state, 'version', versionId) === undefined) {
    const versionName = lookupName(state, versionId) ?? versionId;
    gaps.push({
      code: 'missing_version_expectation',
      severity: 'warning',
      message: `所属版本「${versionName}」未定义预期：请用 rdhub expect <版本> <预期> 补充；事项本身仍可开工`,
      entityId: versionId,
    });
  }

  if (mountGoalIds(state, new Set([item.id])).size === 0) {
    gaps.push({
      code: 'missing_goal',
      severity: 'blocking',
      message:
        '未挂载目标：请用 rdhub goal link <目标> <事项> 或 rdhub goal update <目标> --items 把事项挂到目标',
      entityId: item.id,
    });
  }

  if (!item.criteria.some((criterion) => criterion.required)) {
    gaps.push({
      code: 'missing_required_criterion',
      severity: 'blocking',
      message:
        '无必要验收条件：请用 rdhub criterion add <节点> <描述> 添加至少一条必要验收条件',
      entityId: item.id,
    });
  }

  if (systemIdsOf(state, item.id).length === 0) {
    gaps.push({
      code: 'missing_system',
      severity: 'warning',
      message: '无系统归属：请用 rdhub link <事项> <系统> 关联系统（不阻塞开工）',
      entityId: item.id,
    });
  }

  if (blockedBy.length > 0) {
    gaps.push({
      code: 'blocked',
      severity: 'blocking',
      message: `被前置阻塞：${blockerNames(state, blockedBy)}`,
      entityId: item.id,
    });
  }

  if (progress.value === null) {
    gaps.push({
      code: 'unknown_progress',
      severity: 'warning',
      message: '进度未知：补充 measuredProgress 或评估配置；未知不等于 0',
      entityId: item.id,
    });
  }

  gaps.push(...highRiskGaps(itemScopedRisks(state, calculator, item.id)));
  return sortGaps(gaps);
}

function versionBriefGaps(
  state: ProjectState,
  version: VersionRecord,
  expectationDefined: boolean,
  progress: ProgressResult,
  risks: readonly RiskView[],
  blockedItems: readonly BriefBlockedItem[],
): BriefGap[] {
  const gaps: BriefGap[] = [];

  if (!expectationDefined) {
    gaps.push({
      code: 'missing_version_expectation',
      severity: 'blocking',
      message: `版本「${version.name}」未定义预期：请用 rdhub expect <版本> <预期> 补充`,
      entityId: version.id,
    });
  }

  const versionGoals = Object.values(state.goals ?? {}).filter(
    (goal) =>
      goal.status !== 'cancelled' && goal.scope === 'version' && goal.versionId === version.id,
  );
  if (versionGoals.length === 0) {
    gaps.push({
      code: 'missing_goal',
      severity: 'blocking',
      message:
        '没有版本目标：请用 rdhub goal add <名称> --scope version --version <版本> 创建并挂载事项',
      entityId: version.id,
    });
  }

  for (const blocked of blockedItems) {
    gaps.push({
      code: 'blocked',
      severity: 'blocking',
      message: `「${blocked.name}」被前置阻塞：${blockerNames(
        state,
        blocked.blockedBy.map((reason) => ({
          prerequisiteId: reason.prerequisiteId,
          type: reason.type,
          rootCauseId: reason.rootCauseId,
        })),
      )}`,
      entityId: blocked.id,
    });
  }

  if (progress.value === null) {
    gaps.push({
      code: 'unknown_progress',
      severity: 'warning',
      message: '版本交付进度未知：补充直接归属事项的进度；未知不等于 0',
      entityId: version.id,
    });
  }

  gaps.push(...highRiskGaps(risks));
  return sortGaps(gaps);
}

/**
 * 事项解析：先按 id，再按唯一名称。
 * 不存在 → NODE_NOT_FOUND；重名 → DUPLICATE 并列出候选，绝不猜一个。
 */
function resolveItem(state: ProjectState, target: string): ItemRecord {
  const byId = state.items[target];
  if (byId) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${target}`, {
      target,
      deleted: true,
    });
  }

  const matches = Object.values(state.items)
    .filter((item) => item.deletedAt === null && item.name === target)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (matches.length === 1) return matches[0] as ItemRecord;
  if (matches.length > 1) {
    throw new DomainError(
      'DUPLICATE',
      `有 ${matches.length} 个事项叫「${target}」，请用 id 指定`,
      {
        target,
        candidates: matches.map((item) => ({ id: item.id, name: item.name })),
      },
    );
  }
  throw new DomainError('NODE_NOT_FOUND', `事项不存在：${target}`, { target });
}

function pickPrimary(
  status: LifecycleStatus,
  accepted: boolean,
  blocked: boolean,
): BriefActionId | null {
  if (status === 'cancelled') return null;
  if (blocked) return 'wait';
  if (status === 'completed') return 'reopen';
  if (status === 'review') return accepted ? 'complete' : 'address_acceptance';
  if (status === 'in_progress') return 'continue';
  return 'start';
}

/**
 * 状态 → 下一步动作。
 *
 * 口径：allowed / forbidden 是对「现在该做什么」的完整划分，不是命令合法性的逐条复刻；
 * 终态、阻塞、验收结果优先于状态。所有动作按 ACTION_ORDER 输出，保证稳定。
 */
function buildNext(
  item: ItemRecord,
  accepted: boolean,
  blocked: boolean,
  prerequisites: readonly BriefPrerequisite[],
): BriefNext {
  const status = item.status;
  const blockerNames = prerequisites
    .filter((entry) => entry.blocked)
    .map((entry) => entry.name ?? entry.id)
    .join('、');
  const entries: Array<[BriefActionId, boolean, string]> = [];
  const add = (id: BriefActionId, allowed: boolean, reason: string): void => {
    entries.push([id, allowed, reason]);
  };

  if (status === 'cancelled') {
    add('start', false, '已取消，不能开始');
    add('continue', false, '已取消');
    add('submit_review', false, '已取消');
    add('complete', false, '已取消');
    add('reopen', false, '已取消不能重开；如需继续请新建事项');
    add('cancel', false, '已取消');
    add('wait', false, '已取消');
    add('address_acceptance', false, '已取消');
  } else if (status === 'completed') {
    add('start', false, '已完成；如需继续请用 reopen');
    add('continue', false, '已完成');
    add('submit_review', false, '已完成');
    add('complete', false, '已完成');
    add('reopen', true, '可重新打开（→ in_progress）');
    add('cancel', true, '可取消（需原因）');
    add('wait', false, '已完成，无需等待');
    add('address_acceptance', false, '已完成');
  } else if (blocked) {
    add('start', false, `被前置阻塞：${blockerNames}`);
    add('continue', false, `被前置阻塞：${blockerNames}`);
    add('submit_review', false, `被前置阻塞：${blockerNames}`);
    add('complete', false, `被前置阻塞：${blockerNames}`);
    add('reopen', false, '未完成，无需重开');
    add('cancel', true, '可取消（需原因）');
    add('wait', true, `等待前置完成：${blockerNames}`);
    add(
      'address_acceptance',
      !accepted,
      accepted ? '验收已满足' : '可补齐验收条件或证据',
    );
  } else {
    switch (status) {
      case 'draft':
      case 'not_started':
        add('start', true, '开始推进（→ in_progress）');
        add('continue', false, '尚未开始');
        add('submit_review', false, '尚未开始，先推进');
        add('complete', false, '需先提交验收（review）');
        break;
      case 'paused':
        add('start', true, '恢复推进（→ in_progress）');
        add('continue', false, '已暂停，先恢复');
        add('submit_review', false, '已暂停，先恢复');
        add('complete', false, '需先提交验收（review）');
        break;
      case 'in_progress':
        add('start', false, '已在推进中');
        add('continue', true, '继续推进');
        add('submit_review', true, '可提交验收（→ review）');
        add('complete', false, '需先提交验收（review）');
        break;
      case 'review':
        add('start', false, '已在验收阶段');
        add('continue', false, '已在验收阶段');
        add('submit_review', false, '已提交验收');
        add(
          'complete',
          accepted,
          accepted ? '验收已通过，可完成' : '验收未通过，先补齐条件或证据',
        );
        break;
      default:
        break;
    }
    add('reopen', false, '未完成，无需重开');
    add('cancel', true, '可取消（需原因）');
    add('wait', false, '没有未完成前置');
    add('address_acceptance', !accepted, accepted ? '验收已满足' : '可补齐验收条件或证据');
  }

  const complete = ACTION_ORDER.map((id) => {
    const entry = entries.find((candidate) => candidate[0] === id);
    if (!entry) {
      throw new DomainError('INVARIANT_VIOLATION', `下一步动作缺少映射：${id}`, {
        actionId: id,
      });
    }
    return entry;
  });
  return {
    primary: pickPrimary(status, accepted, blocked),
    allowed: complete
      .filter((entry) => entry[1])
      .map(([id, , reason]) => ({ id, reason })),
    forbidden: complete
      .filter((entry) => !entry[1])
      .map(([id, , reason]) => ({ id, reason })),
  };
}

/**
 * 生成事项级开工包：一条命令给出事实、约束与行动空间。
 *
 * 纯函数、只读：
 * - 目标按 id / 唯一名称解析，失败即抛错；
 * - 进度、验收、阻塞、ready 全部复用 ProjectCalculator，不重写派生规则；
 * - 未知进度保持 null，绝不按 0 兜底；
 * - generatedAt 由调用方注入，所有列表固定排序。
 */
export function buildWorkBrief(
  state: ProjectState,
  target: string,
  options: BuildWorkBriefOptions,
): WorkBrief {
  const item = resolveItem(state, target);
  const calculator = new ProjectCalculator(state, options.derived);
  const progress = calculator.progress(item.id);
  const acceptance = calculator.acceptance(item.id);
  const blockedBy = calculator.blockedBy(item.id);
  const ready = calculator.isReady(item.id);

  const evidenceById = new Map(item.evidence.map((evidence) => [evidence.id, evidence]));
  const witnesses = buildBriefWitnesses(state, item.id);
  const criteria: BriefCriterion[] = item.criteria.map((criterion) => ({
    id: criterion.id,
    description: criterion.description,
    required: criterion.required,
    status: criterion.status,
    evidenceIds: [...criterion.evidenceIds],
    evidence: criterion.evidenceIds
      .map((id) => evidenceById.get(id))
      .filter((evidence): evidence is Evidence => evidence !== undefined)
      .map(toBriefEvidence),
    witness: witnesses.get(criterion.id) ?? null,
  }));
  const evidence = [...item.evidence]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(toBriefEvidence);

  const blockedById = new Map(blockedBy.map((reason) => [reason.prerequisiteId, reason]));
  const prerequisites: BriefPrerequisite[] = state.dependencies
    .filter((edge) => edge.dependentId === item.id)
    .map((edge) => edge.prerequisiteId)
    .sort((a, b) => a.localeCompare(b))
    .map((prerequisiteId) => {
      const prerequisite = state.items[prerequisiteId];
      const reason = blockedById.get(prerequisiteId);
      const rootCauseId = reason?.rootCauseId ?? null;
      return {
        id: prerequisiteId,
        name:
          prerequisite && prerequisite.deletedAt === null ? prerequisite.name : null,
        status: prerequisite ? prerequisite.status : null,
        blocked: reason !== undefined,
        blockType: reason?.type ?? null,
        rootCauseId,
        rootCauseName: rootCauseId === null ? null : lookupName(state, rootCauseId),
      };
    });

  const dependents: BriefDependent[] = state.dependencies
    .filter((edge) => edge.prerequisiteId === item.id)
    .map((edge) => {
      const dependent = state.items[edge.dependentId];
      return {
        id: edge.dependentId,
        name: dependent && dependent.deletedAt === null ? dependent.name : null,
        status: dependent ? dependent.status : null,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const rootCauseIds = [
    ...new Set(
      blockedBy
        .map((reason) => reason.rootCauseId)
        .filter((id): id is string => id !== null),
    ),
  ].sort();

  const dependencies: BriefDependencies = {
    prerequisites,
    dependents,
    rootCauses: rootCauseIds.map((id) => ({ id, name: lookupName(state, id) })),
    blocked: blockedBy.length > 0,
  };

  const gaps = workItemGaps(state, calculator, item, progress, blockedBy);

  const changes =
    options.sinceRevision === undefined
      ? undefined
      : buildBriefChanges(
          state,
          options.sinceRevision,
          itemChangeScope(state, calculator, item.id),
        );

  const contextVersionId = containingVersionId(state, item.id);
  const context = buildBriefContext(
    state,
    {
      versionId: contextVersionId,
      goalIds: Object.values(state.goals ?? {})
        .filter((goal) => goal.status !== 'cancelled' && goal.itemIds.includes(item.id))
        .map((goal) => goal.id),
      itemIds: [item.id],
    },
    options.versionQa,
  );
  const memory = buildBriefMemory(
    state,
    contextVersionId,
    options.generatedAt,
    options.memoryLimit,
  );
  const inquiries = buildBriefInquiries(state, itemInquiryScope(state, item.id));
  const contractDeviations = buildBriefContractDeviations(state, item.id);
  const policy = buildBriefPolicy(state, item.id);

  const brief: WorkBrief = {
    schemaVersion: BRIEF_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    target: {
      id: item.id,
      name: item.name,
      type: item.type,
      status: item.status,
      goal: item.goal,
      owner: item.owner,
      parentId: itemParentId(state, item.id),
      isLeaf: childItemIds(state, item.id).length === 0,
      progress: {
        value: progress.value,
        accepted: progress.accepted,
        strategyVersion: progress.strategyVersion,
        unknownChildren: [...progress.unknownChildren],
        source: progress.source,
      },
    },
    criteria,
    evidence,
    acceptance: {
      accepted: acceptance.accepted,
      unmetRequiredCriteria: [...acceptance.unmetRequiredCriteria],
      incompleteChildren: [...acceptance.incompleteChildren],
      reasons: [...acceptance.reasons],
    },
    dependencies,
    ready,
    next: buildNext(item, acceptance.accepted, dependencies.blocked, prerequisites),
    gaps,
    context,
    memory,
    inquiries,
    contractDeviations,
    policy,
    ...(changes === undefined ? {} : { changes }),
  };
  // 未决清单依赖已构建的合同（验收条件 / 依赖 / 风险范围），最后再回填线程摘要。
  brief.context.thread = itemThreadSummary(state, brief);
  return brief;
}

// ---------------------------------------------------------------------------
// 版本开工包：版本是交付单位，先把「交付什么 / 怎么算达成 / 谁承载 / 风险 / 下一步」放在一起。
// ---------------------------------------------------------------------------

/** 版本目标：交付描述与预期是「做什么、怎么算达成」的入口。 */
export interface BriefVersionTarget {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 一句话版本交付：这一版交付什么。 */
  description: string;
}

/** 版本预期及修订历史；未设置时整个字段为 null，不猜测内容。 */
export interface BriefExpectation {
  current: string;
  history: ExpectationEntry[];
}

/** 版本目标：进度由 evaluateVersion 自动计算，不读人工 progress 字段。 */
export interface BriefVersionGoal {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 目标自动进度；未知保持 null，绝不按 0 兜底。 */
  progress: number | null;
  itemIds: string[];
  activeItems: string[];
  activeItemCount: number;
}

/** 版本子树内的事项；进度是派生值，未知保持 null。 */
export interface BriefScopedItem {
  id: string;
  name: string;
  type: string;
  status: LifecycleStatus;
  progress: number | null;
}

/** 被阻塞事项额外给出前置与根因，口径与 ProjectCalculator.blockedBy 一致。 */
export interface BriefBlockedItem extends BriefScopedItem {
  blockedBy: Array<{
    prerequisiteId: string;
    type: BlockedReasonType;
    rootCauseId: string | null;
    rootCauseName: string | null;
  }>;
}

/** 对账分节的子句 / 未映射目标展示上限：提醒不是完整清单。 */
export const BRIEF_ALIGNMENT_LIMIT = 5;

/**
 * 版本开工包里的对账分节：alignment/v1 的只读摘要。
 *
 * 只是提示：不改变缺口、下一步或任何命令合法性。
 * 子句与未映射目标有上限；supportGoals 与 counts 保留完整统计。
 */
export interface BriefAlignment {
  status: AlignmentStatus;
  /** 最近一次对账记录的承诺；没有记录时为 null。 */
  promise: string | null;
  /** 子句当前视图，最多 BRIEF_ALIGNMENT_LIMIT 条。 */
  clauses: AlignmentClauseView[];
  /** clauses 是否被截断。 */
  truncated: boolean;
  /** 未被任何子句 / 支撑目标引用的版本目标，最多 BRIEF_ALIGNMENT_LIMIT 条。 */
  unmappedGoals: AlignmentUnmappedGoal[];
  supportGoals: AlignmentSupportGoalView[];
  counts: AlignmentCounts;
}

/**
 * 版本级开工包。
 *
 * 与事项开工包共用 brief/v1 协议版本，但字段是新增的一组，不改动 WorkBrief。
 * 只读投影：不写回派生值、不产生事件，同一 revision 输出稳定。
 */
export interface VersionBrief {
  schemaVersion: typeof BRIEF_SCHEMA_VERSION;
  /** 判别字段：事项开工包没有这个字段，保持向后兼容。 */
  targetKind: 'version';
  generatedAt: string;
  projectId: string;
  revision: number;
  target: BriefVersionTarget;
  /** 版本交付进度（直接归属事项加权聚合）；无事项或未知时为 null。 */
  progress: {
    value: number | null;
    accepted: boolean;
    strategyVersion: string;
    unknownChildren: string[];
    source: ProgressResult['source'];
  };
  expectation: BriefExpectation | null;
  goals: BriefVersionGoal[];
  /** 版本目标进度的平均值；没有版本目标时为 null。 */
  estimatedProgress: number | null;
  /**
   * 数字门槛：全部版本目标到达终点。
   * 只代表可以进入语义评估，**不代表版本完成**；是否交付仍要回归版本预期判断。
   */
  progressComplete: boolean;
  /** evaluateVersion 的 notes 原样输出，不在这里重复规则。 */
  notes: string[];
  /** 版本子树内可开工的事项（不含风险与终态事项）。 */
  readyItems: BriefScopedItem[];
  /** 版本子树内被前置阻塞的事项（不含风险与终态事项）。 */
  blockedItems: BriefBlockedItem[];
  /** 版本范围内的开放风险（版本子树、关联事项或关联目标属于该版本）。 */
  risks: RiskView[];
  /** nextAdvances(state, versionId) 原样输出。 */
  nextAdvances: AdvanceSuggestion[];
  /** 开工前事实缺口；与事项开工包共用固定规则与排序。 */
  gaps: BriefGap[];
  /** 对账只读摘要：承诺、子句、未映射目标与计数；不改变任何门禁。 */
  alignment: BriefAlignment;
  /** 决策上下文：版本目标内容、预期修订、最近推进记录与已确认 Q&A。 */
  context: BriefContext;
  /** 版本范围内的有效记忆；只读提示，不改变任何门禁。 */
  memory: BriefMemory;
  /** 版本、子树内目标 / 事项 / 系统与项目范围内的未回答问询；只读提示，不改变任何门禁。 */
  inquiries: BriefInquiries;
  /** 自 sinceRevision 以来的相关变更；仅在调用方传入 sinceRevision 时出现。 */
  changes?: BriefChanges;
}

export type Brief = WorkBrief | VersionBrief;

/**
 * 版本解析：先按 id，再按唯一名称。
 * 不存在 → NODE_NOT_FOUND；重名 → DUPLICATE 并列出候选，绝不猜一个。
 */
function resolveVersion(state: ProjectState, target: string): VersionRecord {
  const byId = state.versions[target];
  if (byId) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, {
      target,
      deleted: true,
    });
  }

  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (matches.length === 1) return matches[0] as VersionRecord;
  if (matches.length > 1) {
    throw new DomainError(
      'DUPLICATE',
      `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`,
      {
        target,
        candidates: matches.map((version) => ({ id: version.id, name: version.name })),
      },
    );
  }
  throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
}

/** 事项 / 版本自动识别；id 优先，名称重名时 fail fast。 */
function resolveBriefKind(state: ProjectState, target: string): 'item' | 'version' {
  // id 命中直接交给对应构建器；已删除实体由构建器给出更精确的错误。
  if (state.items[target] !== undefined) return 'item';
  if (state.versions[target] !== undefined) return 'version';

  const itemMatches = Object.values(state.items)
    .filter((item) => item.deletedAt === null && item.name === target)
    .sort((a, b) => a.id.localeCompare(b.id));
  const versionMatches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((a, b) => a.id.localeCompare(b.id));
  const total = itemMatches.length + versionMatches.length;
  if (total === 1) return itemMatches.length === 1 ? 'item' : 'version';
  if (total > 1) {
    throw new DomainError('DUPLICATE', `有 ${total} 个目标叫「${target}」，请用 id 指定`, {
      target,
      candidates: [
        ...itemMatches.map((item) => ({ id: item.id, name: item.name, kind: 'item' })),
        ...versionMatches.map((version) => ({
          id: version.id,
          name: version.name,
          kind: 'version',
        })),
      ].sort((a, b) => a.id.localeCompare(b.id)),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `目标不存在：${target}`, { target });
}

/** 事项 / 版本自动分派；返回类型用 targetKind 区分。 */
export function buildBrief(
  state: ProjectState,
  target: string,
  options: BuildWorkBriefOptions,
): Brief {
  return resolveBriefKind(state, target) === 'version'
    ? buildVersionBrief(state, target, options)
    : buildWorkBrief(state, target, options);
}

/**
 * 对账分节：直接复用 effectiveScope（alignment / inbox 同一口径），只做展示上限，
 * 不重算状态、过期原因或决定匹配。
 *
 * promise 取最近一条记录的承诺（记录时的版本交付）；没有记录时为 null。
 * counts 同时带出原始 covered / unmapped 与已解释 / 未解释 / 失效决定数。
 */
function buildBriefAlignment(
  state: ProjectState,
  versionId: string,
  generatedAt: string,
): BriefAlignment {
  const alignment = effectiveScope(state, versionId, { generatedAt });
  const clauses = alignment.clauses.slice(0, BRIEF_ALIGNMENT_LIMIT);
  return {
    status: alignment.status,
    promise: alignment.latest?.promise ?? null,
    clauses,
    truncated: alignment.clauses.length > clauses.length,
    unmappedGoals: alignment.unmappedGoals.slice(0, BRIEF_ALIGNMENT_LIMIT),
    supportGoals: alignment.supportGoals,
    counts: alignment.counts,
  };
}

/**
 * 生成版本级开工包。
 *
 * 纯函数、只读：
 * - 目标按 id / 唯一名称解析，失败即抛错；
 * - 交付进度复用 ProjectCalculator，目标与评估复用 evaluateVersion，建议复用 nextAdvances；
 * - 版本范围只取该版本子树；长线目标不混入版本目标，风险按版本子树 / 关联事项 / 关联目标过滤；
 * - 未知进度保持 null，100% 只是进入语义评估的门槛，绝不显示成「版本完成」；
 * - generatedAt 由调用方注入，所有列表固定排序。
 */
export function buildVersionBrief(
  state: ProjectState,
  target: string,
  options: BuildWorkBriefOptions,
): VersionBrief {
  const version = resolveVersion(state, target);
  const calculator = new ProjectCalculator(state, options.derived);
  const progress = calculator.progress(version.id);
  const readiness = evaluateVersion(state, version.id);
  const expectationRecord = findExpectation(state, 'version', version.id);

  const descendantIds = descendantItemIds(state, version.id);
  const scopeIds = new Set([version.id, ...descendantIds]);

  const readyItems: BriefScopedItem[] = [];
  const blockedItems: BriefBlockedItem[] = [];
  for (const id of descendantIds) {
    const item = state.items[id];
    if (!item || item.deletedAt !== null) continue;
    // 风险在独立分节登记，不混进「可开工 / 被阻塞」事项。
    if (item.type === RISK_ITEM_TYPE) continue;
    if (item.status === 'completed' || item.status === 'cancelled') continue;
    const itemProgress = calculator.progress(id).value;
    const blockedBy = calculator.blockedBy(id);
    if (blockedBy.length > 0) {
      blockedItems.push({
        id,
        name: item.name,
        type: item.type,
        status: item.status,
        progress: itemProgress,
        blockedBy: blockedBy
          .map((reason) => ({
            prerequisiteId: reason.prerequisiteId,
            type: reason.type,
            rootCauseId: reason.rootCauseId,
            rootCauseName:
              reason.rootCauseId === null ? null : lookupName(state, reason.rootCauseId),
          }))
          .sort((a, b) => a.prerequisiteId.localeCompare(b.prerequisiteId)),
      });
    } else if (calculator.isReady(id)) {
      readyItems.push({
        id,
        name: item.name,
        type: item.type,
        status: item.status,
        progress: itemProgress,
      });
    }
  }
  readyItems.sort((a, b) => a.id.localeCompare(b.id));
  blockedItems.sort((a, b) => a.id.localeCompare(b.id));

  // 与 nextAdvances 的版本过滤同一口径：风险本身、关联事项或关联目标落在版本范围内。
  const risks = calculator.risks().filter(
    (risk) =>
      risk.open &&
      (scopeIds.has(risk.id) ||
        risk.relatedItemIds.some((id) => scopeIds.has(id)) ||
        risk.relatedGoalIds.some((goalId) => state.goals?.[goalId]?.versionId === version.id)),
  );

  const gaps = versionBriefGaps(
    state,
    version,
    expectationRecord !== undefined,
    progress,
    risks,
    blockedItems,
  );

  const changes =
    options.sinceRevision === undefined
      ? undefined
      : buildBriefChanges(
          state,
          options.sinceRevision,
          versionChangeScope(state, calculator, version.id),
        );

  const context = buildBriefContext(
    state,
    {
      versionId: version.id,
      goalIds: Object.values(state.goals ?? {})
        .filter(
          (goal) =>
            goal.status !== 'cancelled' &&
            goal.scope === 'version' &&
            goal.versionId === version.id,
        )
        .map((goal) => goal.id),
      itemIds: descendantIds,
    },
    options.versionQa,
  );
  // 版本线程只聚合版本子树内的回合，其他版本不混入。
  context.thread = versionThreadSummary(state, descendantIds);
  const memory = buildBriefMemory(
    state,
    version.id,
    options.generatedAt,
    options.memoryLimit,
  );
  const inquiries = buildBriefInquiries(state, versionInquiryScope(state, version.id));

  return {
    schemaVersion: BRIEF_SCHEMA_VERSION,
    targetKind: 'version',
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    target: {
      id: version.id,
      name: version.name,
      status: version.status,
      description: version.description,
    },
    progress: {
      value: progress.value,
      accepted: progress.accepted,
      strategyVersion: progress.strategyVersion,
      unknownChildren: [...progress.unknownChildren],
      source: progress.source,
    },
    expectation:
      expectationRecord === undefined
        ? null
        : {
            current: expectationRecord.current,
            history: expectationRecord.history.map((entry) => ({ ...entry })),
          },
    goals: readiness.goals.map((goal) => ({
      id: goal.id,
      name: goal.name,
      status: goal.status,
      progress: goal.progress,
      itemIds: [...goal.itemIds],
      activeItems: [...goal.activeItems],
      activeItemCount: goal.activeItems.length,
    })),
    estimatedProgress: readiness.estimatedProgress,
    progressComplete: readiness.progressComplete,
    notes: [...readiness.notes],
    readyItems,
    blockedItems,
    risks,
    nextAdvances: nextAdvances(state, version.id),
    gaps,
    alignment: buildBriefAlignment(state, version.id, options.generatedAt),
    context,
    memory,
    inquiries,
    ...(changes === undefined ? {} : { changes }),
  };
}
