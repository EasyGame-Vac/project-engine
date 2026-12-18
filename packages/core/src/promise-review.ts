/**
 * 版本承诺答辩上下文与承诺草案：Agent 从承诺反面提问时的只读输入与唯一写入路径。
 *
 * promise-review/v1 是只读投影：
 * - 版本承诺（delivery）、预期与修订历史、目标、事项直接复用 brief/v1（buildVersionBrief）；
 * - 对账子句、范围决定与有效范围复用 alignment/v1（buildAlignment / effectiveScope）；
 * - 记忆复用 memory/v1（buildProjectMemory），未答问询复用 inquiry/v1（buildInquiries）；
 * - 当前发现复用 mission/v1（buildMissionBoard），不复制任务台 / 对账规则；
 * - 启发式提示按固定 code 顺序聚合既有事实并标注 heuristic: true，不是结论；
 * - generatedAt 由调用方注入，不读系统时钟，同一 revision 输出稳定。
 *
 * promise-draft/v1 只做结构与引用校验：
 * - 每条 issue 固定映射为一条 record_inquiry（scope=version、scopeId=versionId、
 *   blocking 缺省 false）；
 * - 同一 (kind, 引用) 重复稳定拒绝；blocking issue 最多 5 条，超出稳定拒绝；
 * - 每类引用都校验存在性与归属 / 时效（clauseKey 当前对账、goalId 属于版本、
 *   qaId 来自注入的版本 Q&A、memoryId 在版本 / 项目有效范围、inquiryId 仍未回答）；
 * - 领域语义（版本 / 目标 / 问询是否存在、实体是否活跃、基线是否过期…）全部交给命令层
 *   execute / checkPlan / simulatePlan，不复制第二套规则。
 *
 * 问题是输入，不是结论：上下文只提供事实与线索，问题只能通过提案落成 inquiry.recorded。
 */
import {
  alignmentVersionGoals,
  buildAlignment,
  effectiveScope,
  type AlignmentClauseView,
  type AlignmentCounts,
  type AlignmentDecisionView,
  type AlignmentRecord,
  type AlignmentStaleReason,
  type AlignmentStatus,
  type AlignmentSupportGoalView,
  type AlignmentUnmappedGoal,
} from './alignment.js';
import { projectAssumptions } from './assumption.js';
import {
  buildVersionBrief,
  containingVersionId,
  type BriefContextExpectation,
  type BriefVersionGoal,
  type BriefVersionQa,
} from './brief.js';
import type { Command } from './commands.js';
import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { isItemActive } from './evolution.js';
import { descendantItemIds, systemIdsOf } from './graph.js';
import {
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  buildInquiries,
  findInquiry,
  type InquiryEntry,
} from './inquiry.js';
import { buildProjectMemory, type MemoryEntry } from './memory.js';
import { buildMissionBoard, type MissionFinding } from './mission.js';
import type { PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import type {
  ExpectationEntry,
  GoalKind,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
} from './types.js';

/** 承诺答辩上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const PROMISE_REVIEW_SCHEMA_VERSION = 'promise-review/v1' as const;

/** 承诺草案协议版本。 */
export const PROMISE_DRAFT_SCHEMA_VERSION = 'promise-draft/v1' as const;

/** 上下文默认列表上限（有效记忆 / 未答问询 / 每类 Q&A）。 */
export const PROMISE_REVIEW_LIMIT = 50;

/** 一份草案最多多少条 issue：与 record_proposal 内嵌命令上限一致。 */
export const PROMISE_DRAFT_ISSUE_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 一份草案最多多少条 blocking issue；超过稳定拒绝，避免一次塞入几十条阻塞问题。 */
export const PROMISE_DRAFT_BLOCKING_LIMIT = 5;

/** 草案 reason 上限；同时作为提案原因的一部分，实际落库还须满足提案的 500 字上限。 */
export const PROMISE_DRAFT_REASON_LIMIT = 2000;

/** 单条 issue 的 claim / question / note 上限。 */
export const PROMISE_DRAFT_TEXT_LIMIT = 2000;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const PROMISE_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const PROMISE_DRAFT_INTENT_LIMIT = 2000;

/** 固定枚举：一条 issue 指向承诺层的一类对象。 */
export const PROMISE_ISSUE_KINDS = [
  'promise',
  'expectation',
  'goal',
  'item',
  'clause',
  'decision',
  'qa',
  'memory',
  'inquiry',
  'finding',
  'other',
] as const;

export type PromiseIssueKind = (typeof PROMISE_ISSUE_KINDS)[number];

/**
 * 提示 code 的固定顺序；hints 数组按这个顺序输出。
 *
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 */
export const PROMISE_REVIEW_HINT_CODES = [
  'expectation_missing',
  'expectation_stale',
  'alignment_missing',
  'alignment_stale',
  'clause_unserved',
  'goal_unmapped',
  'goal_without_verifiable_item',
  'qa_unconfirmed',
  'open_assumption',
] as const;

export type PromiseReviewHintCode = (typeof PROMISE_REVIEW_HINT_CODES)[number];

export type PromiseReviewHintSeverity = 'blocking' | 'warning' | 'info';

/** 每个 code 固定的关闭方式；不在提示里生成自由文本，保证可复现。 */
export const PROMISE_HINT_CLOSE_HINTS: Readonly<Record<PromiseReviewHintCode, string>> = {
  expectation_missing: '先写清这一版要达成的结果：rdhub expect <版本> <预期> --reason <原因>。',
  expectation_stale: '复核版本预期是否仍代表当前意图；需要时修订预期并写明原因。',
  alignment_missing: '记录承诺与目标的映射：rdhub align record <文件>（promise 必须等于当前版本交付）。',
  alignment_stale: '承诺或目标已变化：重新对账并记录新的映射。',
  clause_unserved: '为没有目标承载的子句补目标，或记录范围决定说明取舍。',
  goal_unmapped: '确认目标是否服务当前承诺：补充对账映射，或记录范围决定。',
  goal_without_verifiable_item: '为目标挂载可验证的活跃事项，或调整目标范围。',
  qa_unconfirmed: '确认讨论中的 Q&A：rdhub qa confirm <id>，或删除不再需要的条目。',
  open_assumption: '审查开放假设：rdhub assumption review <id> --status confirmed|refuted --reason <原因>。',
};

/** 兼容别名：隐藏提示关闭方式常量。 */
export const PROMISE_REVIEW_HINT_CLOSE_HINTS = PROMISE_HINT_CLOSE_HINTS;

/** 一条启发式提示。 */
export interface PromiseContextHint {
  code: PromiseReviewHintCode;
  severity: PromiseReviewHintSeverity;
  heuristic: true;
  /** 人读说明：命中了什么。 */
  message: string;
  /** 关闭方式：建议动作，不是自动执行。 */
  closeHint: string;
  /** 相关稳定 id，去重后固定排序。 */
  refs: string[];
}

/** 版本上下文：承诺、预期与修订历史、对账子句与范围决定。 */
export interface PromiseVersionContext {
  id: string;
  name: string;
  /** 对齐状态（missing / current / stale）。 */
  status: AlignmentStatus;
  /** 版本自身生命周期状态。 */
  versionStatus: LifecycleStatus;
  delivery: string;
  /** 最近一次对账记录的承诺；没有记录时为 null。 */
  promise: string | null;
  expectation: string | null;
  expectationRevisions: ExpectationEntry[];
  commitment: BriefContextExpectation | null;
  staleReasons: AlignmentStaleReason[];
  clauses: AlignmentClauseView[];
  unmappedGoals: AlignmentUnmappedGoal[];
  supportGoals: AlignmentSupportGoalView[];
  decisions: AlignmentDecisionView[];
  invalidDecisions: AlignmentDecisionView[];
  counts: AlignmentCounts;
  latest: AlignmentRecord | null;
}

/** 版本目标上下文：brief 的目标事实 + 对账映射与范围决定。 */
export interface PromiseGoalContext extends BriefVersionGoal {
  content: string;
  kind: GoalKind;
  mapped: boolean;
  explained: boolean;
  decision: AlignmentDecisionView | null;
  invalidDecision: AlignmentDecisionView | null;
}

/** 版本子树事项上下文：只读事实 + 派生进度。 */
export interface PromiseItemContext {
  id: string;
  name: string;
  type: string;
  status: LifecycleStatus;
  goal: string;
  progress: number | null;
  active: boolean;
  goalIds: string[];
  systemIds: string[];
}

/** 一条版本 Q&A 的只读投影。 */
export interface PromiseQaEntry {
  id: string;
  versionId: string;
  question: string;
  answer: string;
  relatedRef: string;
  confirmed: boolean;
  sortOrder: number;
}

/** 有效记忆：复用 brief/v1 的版本范围过滤与截断口径。 */
export interface PromiseMemoryContext {
  versionId: string;
  entries: MemoryEntry[];
  total: number;
  truncated: boolean;
}

/** 未答问询：只含 open，blocking 在前，固定排序并截断。 */
export interface PromiseInquiriesContext {
  entries: InquiryEntry[];
  total: number;
  truncated: boolean;
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface PromiseDraftContract {
  schemaVersion: typeof PROMISE_DRAFT_SCHEMA_VERSION;
  issueKinds: readonly PromiseIssueKind[];
  limits: {
    issues: number;
    blocking: number;
    reason: number;
    text: number;
    options: number;
    optionLabel: number;
    optionTradeoff: number;
    intent: number;
    proposalReason: number;
  };
  versionId: string;
  issue: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 边界声明：上下文只读，草案只做结构与引用校验。 */
export interface PromiseContextBoundary {
  readOnly: true;
  /** 上下文本身不写任何东西。 */
  writes: readonly [];
  clock: string;
  facts: string;
  hints: string;
  draft: string;
  apply: string;
  statement: string;
}

/** promise-review/v1 固定输出。 */
export interface PromiseReview {
  schemaVersion: typeof PROMISE_REVIEW_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  versionId: string;
  version: PromiseVersionContext;
  goals: PromiseGoalContext[];
  items: PromiseItemContext[];
  /** 兼容别名：当前对账子句（与 version.clauses 同口径）。 */
  clauses: AlignmentClauseView[];
  /** 兼容别名：有效范围决定（与 version.decisions 同口径）。 */
  decisions: AlignmentDecisionView[];
  /** 兼容别名：失效范围决定（与 version.invalidDecisions 同口径）。 */
  invalidDecisions: AlignmentDecisionView[];
  confirmedQa: PromiseQaEntry[];
  unconfirmedQa: PromiseQaEntry[];
  memory: PromiseMemoryContext;
  inquiries: PromiseInquiriesContext;
  /** 当前任务台发现（mission/v1 原样复用；固定排序）。 */
  findings: MissionFinding[];
  hints: PromiseContextHint[];
  draft: PromiseDraftContract;
  boundary: PromiseContextBoundary;
}

export interface BuildPromiseReviewOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
  /** 调用方读取并注入的版本 Q&A；未传等价于没有 Q&A。 */
  versionQa?: readonly BriefVersionQa[];
  /** 列表上限（记忆 / 问询 / 每类 Q&A）；必须是正整数，默认 PROMISE_REVIEW_LIMIT。 */
  limit?: number;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function positiveLimit(value: number | undefined, fallback: number): number {
  const limit = value ?? fallback;
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalid(`limit 必须是正整数：${String(limit)}`, { field: 'limit', limit });
  }
  return limit;
}

function draftContractOf(): PromiseDraftContract {
  return {
    schemaVersion: PROMISE_DRAFT_SCHEMA_VERSION,
    issueKinds: PROMISE_ISSUE_KINDS,
    limits: {
      issues: PROMISE_DRAFT_ISSUE_LIMIT,
      blocking: PROMISE_DRAFT_BLOCKING_LIMIT,
      reason: PROMISE_DRAFT_REASON_LIMIT,
      text: PROMISE_DRAFT_TEXT_LIMIT,
      options: INQUIRY_OPTION_LIMIT,
      optionLabel: INQUIRY_OPTION_LABEL_MAX_LENGTH,
      optionTradeoff: INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
      intent: PROMISE_DRAFT_INTENT_LIMIT,
      proposalReason: PROMISE_PROPOSAL_REASON_LIMIT,
    },
    versionId: 'versionId：版本 id 或唯一名称；每条 issue 都会落成该版本的问询。',
    issue:
      'issue：kind 固定枚举，claim / question 必填；options 1–5 条（label 唯一），recommendationIndex 为 0 基下标。',
    check: 'rdhub promise propose --from <文件> --dry-run：解析草案、校验引用并预演；不落库。',
    propose: 'rdhub promise propose --from <文件>：只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子写入 N 条 inquiry.recorded。',
    readBack: 'rdhub inquiries --status open：读回新问题；回答不等于验收结论。',
  };
}

function boundaryOf(): PromiseContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '版本承诺 / 预期 / 目标来自 brief/v1，对账子句与范围决定来自 alignment/v1，记忆来自 memory/v1，问询来自 inquiry/v1，发现来自 mission/v1；本包不重算规则。',
    hints: '提示汇总既有投影并固定标注 heuristic: true；只是注意力，不是结论，不改变任何状态。',
    draft: '草案只校验结构（含重复引用与 blocking 上限）与引用时效 / 归属；领域语义由命令层 execute / checkPlan / simulatePlan 校验。',
    apply: 'promise propose 只写提案；批准与应用是独立步骤，应用前版本 / 目标 / 事项 / 问询不变。',
    statement:
      '问题是输入，不是结论：草案只是待回答的问题，回答也不替代验收门禁；所有写入只能通过显式提案与批准完成。',
  };
}

/** 版本问询范围：该版本、子树内事项 / 系统、版本目标与项目（与 alignment/brief 同口径）。 */
function versionInquiryScope(
  state: ProjectState,
  versionId: string,
): (entry: InquiryEntry) => boolean {
  const itemIds = new Set(descendantItemIds(state, versionId));
  const systemIds = new Set<string>();
  for (const id of [versionId, ...itemIds]) {
    for (const systemId of systemIdsOf(state, id)) systemIds.add(systemId);
  }
  const goalIds = new Set(alignmentVersionGoals(state, versionId).map((goal) => goal.id));
  return (entry) =>
    entry.scope === 'project' ||
    (entry.scope === 'version' && entry.scopeId === versionId) ||
    (entry.scope === 'item' && entry.scopeId !== null && itemIds.has(entry.scopeId)) ||
    (entry.scope === 'goal' && entry.scopeId !== null && goalIds.has(entry.scopeId)) ||
    (entry.scope === 'system' && entry.scopeId !== null && systemIds.has(entry.scopeId));
}

/** 假设所属版本；project 范围始终适用，无法确定时为 null。 */
function assumptionVersionId(
  state: ProjectState,
  scope: string | null,
  scopeId: string | null,
): string | null {
  if (scope === 'version') return scopeId;
  if (scope === 'goal') {
    const goal = scopeId === null ? undefined : state.goals?.[scopeId];
    return goal !== undefined && goal.scope === 'version' ? goal.versionId : null;
  }
  if (scope === 'item') {
    if (scopeId === null || state.items[scopeId] === undefined) return null;
    return containingVersionId(state, scopeId);
  }
  return null;
}

function hintOf(
  code: PromiseReviewHintCode,
  severity: PromiseReviewHintSeverity,
  message: string,
  refs: readonly string[],
): PromiseContextHint {
  return {
    code,
    severity,
    heuristic: true,
    message,
    closeHint: PROMISE_HINT_CLOSE_HINTS[code],
    refs: [...new Set(refs)].sort(compareText),
  };
}

/** 汇总既有发现 / 开放假设为固定 code 顺序的启发式提示，不新增判定。 */
function buildPromiseHints(
  state: ProjectState,
  versionId: string,
  findings: readonly MissionFinding[],
): PromiseContextHint[] {
  const hintFindings = (
    code: PromiseReviewHintCode,
    findingCode: MissionFinding['code'],
  ): PromiseContextHint | null => {
    const matched = findings.filter((finding) => finding.code === findingCode);
    if (matched.length === 0) return null;
    const severity: PromiseReviewHintSeverity = matched.some(
      (finding) => finding.severity === 'blocking',
    )
      ? 'blocking'
      : 'warning';
    const first = matched[0]!;
    const message =
      matched.length === 1 ? first.message : `${first.message}（共 ${matched.length} 条）`;
    return hintOf(
      code,
      severity,
      message,
      matched.map((finding) => finding.entityId),
    );
  };

  const hints: PromiseContextHint[] = [];
  const mappings: Array<[PromiseReviewHintCode, MissionFinding['code']]> = [
    ['expectation_missing', 'expectation_missing'],
    ['expectation_stale', 'expectation_stale'],
    ['alignment_missing', 'promise_alignment_missing'],
    ['alignment_stale', 'promise_alignment_stale'],
    ['clause_unserved', 'promise_clause_uncovered'],
    ['goal_unmapped', 'goal_outside_promise'],
    ['goal_without_verifiable_item', 'goal_without_active_item'],
    ['qa_unconfirmed', 'unconfirmed_qa'],
  ];
  for (const [code, findingCode] of mappings) {
    const hint = hintFindings(code, findingCode);
    if (hint !== null) hints.push(hint);
  }

  const openAssumptions = projectAssumptions(state).filter(
    (entry) =>
      !entry.retracted &&
      entry.status === 'open' &&
      (entry.scope === 'project' ||
        assumptionVersionId(state, entry.scope, entry.scopeId) === versionId),
  );
  if (openAssumptions.length > 0) {
    const first = openAssumptions[0]!;
    const message =
      openAssumptions.length === 1
        ? `开放假设尚未审查：${first.text}`
        : `开放假设尚未审查：${first.text}（共 ${openAssumptions.length} 条）`;
    hints.push(
      hintOf(
        'open_assumption',
        'info',
        message,
        openAssumptions.map((entry) => entry.conclusionId),
      ),
    );
  }
  return hints;
}

function sortedExpectationHistory(revisions: readonly ExpectationEntry[]): ExpectationEntry[] {
  return [...revisions]
    .sort((left, right) => right.changedAt.localeCompare(left.changedAt) || left.text.localeCompare(right.text))
    .map((entry) => ({ ...entry }));
}

/**
 * 构建 promise-review/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致。
 * 版本解析失败（不存在、已删除、重名）由 brief/v1 直接抛 DomainError，不猜目标。
 */
export function buildPromiseReview(
  state: ProjectState,
  target: string,
  options: BuildPromiseReviewOptions,
): PromiseReview {
  const limit = positiveLimit(options.limit, PROMISE_REVIEW_LIMIT);
  const briefOptions = {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  };
  // 任务台直接复用 buildVersionBrief 的合同分节与对齐发现，不复制版本规则。
  const board = buildMissionBoard(state, target, briefOptions);
  const brief = board.contract;
  const versionId = brief.target.id;
  const alignment = buildAlignment(state, versionId, { generatedAt: options.generatedAt });
  const scope = effectiveScope(state, versionId, { generatedAt: options.generatedAt });

  const goalViewById = new Map(scope.goals.map((goal) => [goal.id, goal]));
  const goals: PromiseGoalContext[] = brief.goals.map((goal) => {
    const record = state.goals?.[goal.id];
    const view = goalViewById.get(goal.id);
    return {
      ...goal,
      content: record?.content ?? '',
      kind: record?.kind ?? view?.kind ?? 'implementation',
      mapped: view?.mapped ?? false,
      explained: view?.explained ?? false,
      decision: view?.decision ?? null,
      invalidDecision: view?.invalidDecision ?? null,
    };
  });

  const calculator = new ProjectCalculator(state, options.derived);
  const goalIdsByItem = new Map<string, string[]>();
  for (const goal of Object.values(state.goals ?? {})) {
    for (const itemId of goal.itemIds) {
      const list = goalIdsByItem.get(itemId) ?? [];
      list.push(goal.id);
      goalIdsByItem.set(itemId, list);
    }
  }
  const items: PromiseItemContext[] = [];
  for (const id of descendantItemIds(state, versionId)) {
    const item = state.items[id];
    if (item === undefined || item.deletedAt !== null) continue;
    items.push({
      id: item.id,
      name: item.name,
      type: item.type,
      status: item.status,
      goal: item.goal,
      progress: calculator.progress(item.id).value,
      active: isItemActive(state, item.id),
      goalIds: (goalIdsByItem.get(item.id) ?? []).slice().sort(compareText),
      systemIds: systemIdsOf(state, item.id).slice().sort(compareText),
    });
  }

  const qaEntries: PromiseQaEntry[] = (options.versionQa ?? [])
    .filter((entry) => entry.versionId === versionId)
    .sort(
      (left, right) =>
        (left.sortOrder ?? 0) - (right.sortOrder ?? 0) || compareText(left.id, right.id),
    )
    .map((entry) => ({
      id: entry.id,
      versionId: entry.versionId,
      question: entry.question,
      answer: entry.answer,
      relatedRef: entry.relatedRef ?? '',
      confirmed: entry.confirmed,
      sortOrder: entry.sortOrder ?? 0,
    }));
  const confirmedQa = qaEntries.filter((entry) => entry.confirmed).slice(0, limit);
  const unconfirmedQa = qaEntries.filter((entry) => !entry.confirmed).slice(0, limit);

  const memoryBoard = buildProjectMemory(state, {
    generatedAt: options.generatedAt,
    status: 'active',
    version: versionId,
    limit,
  });
  const memory: PromiseMemoryContext = {
    versionId,
    entries: memoryBoard.entries,
    total: memoryBoard.counts.total,
    truncated: memoryBoard.truncated,
  };

  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const openInquiries = buildInquiries(state, {
    generatedAt: options.generatedAt,
    status: 'open',
    limit: eventCount + 1,
  });
  const inScope = versionInquiryScope(state, versionId);
  const matchedInquiries = openInquiries.entries.filter(inScope);
  const inquiryEntries = matchedInquiries.slice(0, limit);
  const inquiries: PromiseInquiriesContext = {
    entries: inquiryEntries,
    total: matchedInquiries.length,
    truncated: matchedInquiries.length > inquiryEntries.length,
  };

  const expectationRevisions = sortedExpectationHistory(brief.expectation?.history ?? []);
  const clauses = alignment.clauses.map((clause) => ({ ...clause }));
  const decisions = scope.decisions.map((decision) => ({ ...decision }));
  const invalidDecisions = scope.invalidDecisions.map((decision) => ({ ...decision }));
  const version: PromiseVersionContext = {
    id: versionId,
    name: brief.target.name,
    status: alignment.status,
    versionStatus: brief.target.status,
    delivery: brief.target.description,
    promise: alignment.latest?.promise ?? null,
    expectation: brief.expectation?.current ?? null,
    expectationRevisions,
    commitment: brief.context.expectation,
    staleReasons: [...alignment.staleReasons],
    clauses,
    unmappedGoals: alignment.unmappedGoals.map((goal) => ({ ...goal })),
    supportGoals: alignment.supportGoals.map((goal) => ({ ...goal })),
    decisions,
    invalidDecisions,
    counts: { ...alignment.counts },
    latest: alignment.latest,
  };

  const findings = board.findings.map((finding) => ({ ...finding }));

  return {
    schemaVersion: PROMISE_REVIEW_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    versionId,
    version,
    goals,
    items,
    clauses,
    decisions,
    invalidDecisions,
    confirmedQa,
    unconfirmedQa,
    memory,
    inquiries,
    findings,
    hints: buildPromiseHints(state, versionId, findings),
    draft: draftContractOf(),
    boundary: boundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// promise-draft/v1：结构校验 + 引用校验 + 命令映射
// ---------------------------------------------------------------------------

export interface PromiseDraftOption {
  label: string;
  tradeoff?: string;
}

export interface PromiseDraftIssue {
  kind: PromiseIssueKind;
  clauseKey?: string;
  goalId?: string;
  qaId?: string;
  memoryId?: string;
  inquiryId?: string;
  claim: string;
  question: string;
  options: PromiseDraftOption[];
  recommendationIndex?: number;
  blocking?: boolean;
  note?: string;
}

/** 草案信封 + issue 列表；只描述要提什么问题，不描述领域规则。 */
export interface PromiseDraft {
  schemaVersion: typeof PROMISE_DRAFT_SCHEMA_VERSION;
  versionId: string;
  reason: string;
  intent?: string;
  baselineRevision?: number;
  proposalId?: string;
  planId?: string;
  issues: PromiseDraftIssue[];
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'versionId',
  'reason',
  'intent',
  'baselineRevision',
  'proposalId',
  'planId',
  'issues',
] as const;

const ISSUE_FIELDS = [
  'kind',
  'clauseKey',
  'goalId',
  'qaId',
  'memoryId',
  'inquiryId',
  'claim',
  'question',
  'options',
  'recommendationIndex',
  'blocking',
  'note',
] as const;

const OPTION_FIELDS = ['label', 'tradeoff'] as const;

function draftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertDraftFields(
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

function requiredText(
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

function optionalText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredText(record, key, field, limit);
}

function optionalBoolean(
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

function optionalRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('baselineRevision 必须是非负整数', { field: 'baselineRevision', value });
  }
  return value;
}

function parseOption(value: unknown, field: string): PromiseDraftOption {
  const record = draftRecord(value, field);
  assertDraftFields(record, OPTION_FIELDS, field);
  const label = requiredText(
    record,
    'label',
    `${field}.label`,
    INQUIRY_OPTION_LABEL_MAX_LENGTH,
  );
  const tradeoff = optionalText(
    record,
    'tradeoff',
    `${field}.tradeoff`,
    INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  );
  return {
    label,
    ...(tradeoff === undefined ? {} : { tradeoff }),
  };
}

function parseIssue(value: unknown, index: number): PromiseDraftIssue {
  const field = `issues[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, ISSUE_FIELDS, field);

  const kind = record['kind'];
  if (
    typeof kind !== 'string' ||
    !(PROMISE_ISSUE_KINDS as readonly string[]).includes(kind)
  ) {
    throw invalid(
      `${field}.kind 非法：${String(kind)}（可选 ${PROMISE_ISSUE_KINDS.join(' / ')}）`,
      { field: `${field}.kind`, kind },
    );
  }

  const clauseKey = optionalText(record, 'clauseKey', `${field}.clauseKey`);
  const goalId = optionalText(record, 'goalId', `${field}.goalId`);
  const qaId = optionalText(record, 'qaId', `${field}.qaId`);
  const memoryId = optionalText(record, 'memoryId', `${field}.memoryId`);
  const inquiryId = optionalText(record, 'inquiryId', `${field}.inquiryId`);
  const claim = requiredText(
    record,
    'claim',
    `${field}.claim`,
    PROMISE_DRAFT_TEXT_LIMIT,
  );
  const question = requiredText(
    record,
    'question',
    `${field}.question`,
    PROMISE_DRAFT_TEXT_LIMIT,
  );

  const rawOptions = record['options'];
  if (!Array.isArray(rawOptions)) {
    throw invalid(`${field}.options 必须是数组`, { field: `${field}.options` });
  }
  if (rawOptions.length === 0 || rawOptions.length > INQUIRY_OPTION_LIMIT) {
    throw invalid(
      `${field}.options 必须是 1–${INQUIRY_OPTION_LIMIT} 条：${rawOptions.length}`,
      {
        field: `${field}.options`,
        count: rawOptions.length,
        limit: INQUIRY_OPTION_LIMIT,
      },
    );
  }
  const options = rawOptions.map((entry, optionIndex) =>
    parseOption(entry, `${field}.options[${optionIndex}]`),
  );
  const labels = new Set<string>();
  options.forEach((option, optionIndex) => {
    if (labels.has(option.label)) {
      throw new DomainError('DUPLICATE', `选项标签重复：${option.label}`, {
        field: `${field}.options[${optionIndex}].label`,
        label: option.label,
        issueIndex: index,
      });
    }
    labels.add(option.label);
  });

  const rawRecommendation = record['recommendationIndex'];
  let recommendationIndex: number | undefined;
  if (rawRecommendation !== undefined) {
    if (
      typeof rawRecommendation !== 'number' ||
      !Number.isInteger(rawRecommendation) ||
      rawRecommendation < 0 ||
      rawRecommendation >= options.length
    ) {
      throw invalid(
        `${field}.recommendationIndex 必须是 0–${options.length - 1} 的整数：${String(rawRecommendation)}`,
        {
          field: `${field}.recommendationIndex`,
          recommendationIndex: rawRecommendation,
          optionCount: options.length,
        },
      );
    }
    recommendationIndex = rawRecommendation;
  }

  const blocking = optionalBoolean(record, 'blocking', `${field}.blocking`);
  const note = optionalText(record, 'note', `${field}.note`, PROMISE_DRAFT_TEXT_LIMIT);

  return {
    kind: kind as PromiseIssueKind,
    ...(clauseKey === undefined ? {} : { clauseKey }),
    ...(goalId === undefined ? {} : { goalId }),
    ...(qaId === undefined ? {} : { qaId }),
    ...(memoryId === undefined ? {} : { memoryId }),
    ...(inquiryId === undefined ? {} : { inquiryId }),
    claim,
    question,
    options,
    ...(recommendationIndex === undefined ? {} : { recommendationIndex }),
    ...(blocking === undefined ? {} : { blocking }),
    ...(note === undefined ? {} : { note }),
  };
}

/** issue 上需要做引用时效 / 归属校验的字段；顺序固定，供重复引用守卫稳定报错。 */
const ISSUE_REFERENCE_FIELDS = [
  'clauseKey',
  'goalId',
  'qaId',
  'memoryId',
  'inquiryId',
] as const;

type IssueReferenceField = (typeof ISSUE_REFERENCE_FIELDS)[number];

/** 同一 kind 重复引用同一对象稳定拒绝；与 kind 一起构成 (kind, 引用) 键。 */
function assertUniqueIssueReferences(issues: readonly PromiseDraftIssue[]): void {
  const seen = new Map<string, { index: number }>();
  issues.forEach((issue, index) => {
    for (const field of ISSUE_REFERENCE_FIELDS) {
      const id = issue[field];
      if (id === undefined) continue;
      const key = `${issue.kind}\u0000${field}\u0000${id}`;
      const first = seen.get(key);
      if (first !== undefined) {
        throw new DomainError(
          'DUPLICATE',
          `同一 kind 重复引用同一对象：${issue.kind} / ${field} = ${id}`,
          {
            field,
            kind: issue.kind,
            id,
            issueIndex: index,
            firstIndex: first.index,
          },
        );
      }
      seen.set(key, { index });
    }
  });
}

/** blocking issue 有上限；超过稳定拒绝，不依赖模型自觉。 */
function assertBlockingIssueLimit(issues: readonly PromiseDraftIssue[]): void {
  const blocking = issues.filter((issue) => issue.blocking === true).length;
  if (blocking > PROMISE_DRAFT_BLOCKING_LIMIT) {
    throw invalid(
      `blocking issue 不能超过 ${PROMISE_DRAFT_BLOCKING_LIMIT} 条：${blocking}`,
      {
        field: 'issues',
        blocking,
        limit: PROMISE_DRAFT_BLOCKING_LIMIT,
      },
    );
  }
}

/**
 * 解析 promise-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限 / 选项内部一致性 / 重复引用与 blocking 上限校验；
 * 引用是否存在 / 归属 / 是否仍未回答需要 state，见 assertPromiseDraftReferences；
 * 领域语义交给命令层 execute / checkPlan / simulatePlan。
 */
export function parsePromiseDraft(value: unknown): PromiseDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== PROMISE_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${PROMISE_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const versionId = requiredText(record, 'versionId', 'versionId');
  const reason = requiredText(
    record,
    'reason',
    'reason',
    PROMISE_DRAFT_REASON_LIMIT,
  );
  const intent = optionalText(record, 'intent', 'intent', PROMISE_DRAFT_INTENT_LIMIT);
  const baselineRevision = optionalRevision(record);
  const proposalId = optionalText(record, 'proposalId', 'proposalId');
  const planId = optionalText(record, 'planId', 'planId');

  const rawIssues = record['issues'];
  if (!Array.isArray(rawIssues)) {
    throw invalid('issues 必须是数组', { field: 'issues' });
  }
  if (rawIssues.length === 0) {
    throw invalid('issues 不能为空：至少 1 条 issue', { field: 'issues' });
  }
  if (rawIssues.length > PROMISE_DRAFT_ISSUE_LIMIT) {
    throw invalid(
      `issues 不能超过 ${PROMISE_DRAFT_ISSUE_LIMIT} 条：${rawIssues.length}`,
      {
        field: 'issues',
        count: rawIssues.length,
        limit: PROMISE_DRAFT_ISSUE_LIMIT,
      },
    );
  }
  const issues = rawIssues.map(parseIssue);
  assertUniqueIssueReferences(issues);
  assertBlockingIssueLimit(issues);

  return {
    schemaVersion: PROMISE_DRAFT_SCHEMA_VERSION,
    versionId,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    issues,
  };
}

export interface PromiseDraftReferenceOptions {
  /** 调用方注入的版本 Q&A；传入时 qaId 必须命中该版本的条目。 */
  versionQa?: readonly BriefVersionQa[];
}

/**
 * 校验草案里需要 state 的引用：
 * - versionId 必须是存在的版本（id 或唯一名称）；
 * - clauseKey 必须来自当前对账子句；
 * - goalId 必须属于该版本；
 * - memoryId 必须在该版本 / 项目的有效记忆范围内；
 * - inquiryId 必须仍未回答；
 * - qaId 必须来自注入的版本 Q&A（未注入时不猜测是否存在）。
 *
 * 只检查存在性与归属，不判断条件语义；不修改 state。
 */
export function assertPromiseDraftReferences(
  state: ProjectState,
  draft: PromiseDraft,
  options: PromiseDraftReferenceOptions = {},
): void {
  assertUniqueIssueReferences(draft.issues);
  assertBlockingIssueLimit(draft.issues);
  const brief = buildVersionBrief(state, draft.versionId, {
    generatedAt: state.project.updatedAt,
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });
  const versionId = brief.target.id;
  const alignment = buildAlignment(state, versionId, {
    generatedAt: state.project.updatedAt,
  });
  const clauseKeys = new Set(alignment.clauses.map((clause) => clause.key));
  const goalIds = new Set(alignmentVersionGoals(state, versionId).map((goal) => goal.id));
  const memoryIds = new Set(
    buildProjectMemory(state, {
      generatedAt: state.project.updatedAt,
      status: 'active',
      version: versionId,
    }).entries.map((entry) => entry.id),
  );
  const qaById =
    options.versionQa === undefined
      ? null
      : new Map(
          options.versionQa
            .filter((entry) => entry.versionId === versionId)
            .map((entry) => [entry.id, entry]),
        );

  draft.issues.forEach((issue, index) => {
    if (issue.clauseKey !== undefined && !clauseKeys.has(issue.clauseKey)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `对账子句不存在：${issue.clauseKey}（版本 ${versionId}）`,
        { versionId, clauseKey: issue.clauseKey, issueIndex: index },
      );
    }
    if (issue.goalId !== undefined && !goalIds.has(issue.goalId)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `目标不存在或不属于该版本：${issue.goalId}（版本 ${versionId}）`,
        { versionId, goalId: issue.goalId, issueIndex: index },
      );
    }
    if (issue.memoryId !== undefined && !memoryIds.has(issue.memoryId)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `记忆不存在或不在该版本有效范围：${issue.memoryId}（版本 ${versionId}）`,
        { versionId, memoryId: issue.memoryId, issueIndex: index },
      );
    }
    if (issue.inquiryId !== undefined) {
      const inquiry = findInquiry(state, issue.inquiryId);
      if (inquiry === null) {
        throw new DomainError('NODE_NOT_FOUND', `问询不存在：${issue.inquiryId}`, {
          versionId,
          inquiryId: issue.inquiryId,
          issueIndex: index,
        });
      }
      if (inquiry.status !== 'open') {
        throw invalid(`问询已回答，不能再引用：${issue.inquiryId}`, {
          versionId,
          inquiryId: issue.inquiryId,
          status: inquiry.status,
          issueIndex: index,
        });
      }
    }
    if (issue.qaId !== undefined && qaById !== null && !qaById.has(issue.qaId)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `版本 Q&A 不存在或不属于该版本：${issue.qaId}（版本 ${versionId}）`,
        { versionId, qaId: issue.qaId, issueIndex: index },
      );
    }
  });
}

/**
 * 草案 → 命令。
 *
 * 每条 issue 固定映射为一条 record_inquiry；不执行命令，也不检查版本 / 引用是否存在。
 */
export function promiseDraftCommands(versionId: string, draft: PromiseDraft): Command[] {
  return draft.issues.map((issue) => ({
    type: 'record_inquiry',
    scope: 'version',
    scopeId: versionId,
    question: issue.question,
    options: issue.options.map((option) => ({
      label: option.label,
      ...(option.tradeoff === undefined ? {} : { tradeoff: option.tradeoff }),
    })),
    ...(issue.recommendationIndex === undefined
      ? {}
      : { recommendationIndex: issue.recommendationIndex }),
    blocking: issue.blocking ?? false,
  }));
}

function promiseProposalReason(draft: PromiseDraft): string {
  const kinds: PromiseIssueKind[] = [];
  for (const issue of draft.issues) {
    if (!kinds.includes(issue.kind)) kinds.push(issue.kind);
  }
  const reason = `[${kinds.join(', ')}] ${draft.reason}`;
  if (reason.length > PROMISE_PROPOSAL_REASON_LIMIT) {
    throw invalid(
      `提案 reason 不能超过 ${PROMISE_PROPOSAL_REASON_LIMIT} 字：${reason.length}`,
      {
        field: 'reason',
        length: reason.length,
        limit: PROMISE_PROPOSAL_REASON_LIMIT,
      },
    );
  }
  return reason;
}

export interface BuildPromiseProposalInput {
  /** 草案 JSON；结构见 PromiseDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
  /** 调用方读取并注入的版本 Q&A；用于 qaId 引用校验。 */
  versionQa?: readonly BriefVersionQa[];
}

export interface PromiseProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标版本。 */
  versionId: string;
  /** 草案解析出的 issue 数量（每条落成一条 record_inquiry）。 */
  issueCount: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildPromiseProposalResult =
  | (PromiseProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 issues 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (PromiseProposalSummary & { ok: false });

/**
 * 把 promise-draft/v1 编译成 N 条 record_inquiry，再落成一条 record_proposal。
 *
 * 分工：
 * - 结构由 parsePromiseDraft 校验；
 * - 版本 / 子句 / 目标 / Q&A / 记忆 / 问询引用由 assertPromiseDraftReferences 校验；
 * - 领域语义由 buildRecordProposalCommand 里的 checkPlan + simulatePlan 复用命令层校验；
 * - baselineRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildPromiseProposalCommand(
  state: ProjectState,
  input: BuildPromiseProposalInput,
  context: CommandContext,
): BuildPromiseProposalResult {
  const draft = parsePromiseDraft(input.draft);
  const brief = buildVersionBrief(state, draft.versionId, {
    generatedAt: state.project.updatedAt,
    ...(input.versionQa === undefined ? {} : { versionQa: input.versionQa }),
  });
  assertPromiseDraftReferences(state, draft, {
    ...(input.versionQa === undefined ? {} : { versionQa: input.versionQa }),
  });
  const versionId = brief.target.id;
  const commands = promiseDraftCommands(versionId, draft);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  const baselineRevision = draft.baselineRevision ?? state.project.revision;
  const reason = promiseProposalReason(draft);

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason,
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
      versionId,
      issueCount: commands.length,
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
    versionId,
    issueCount: commands.length,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
