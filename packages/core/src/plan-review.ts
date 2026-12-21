/**
 * 计划体检 plan-review/v1：把五个既有只读投影合成一棵「这棵树还对不对」的固定视图。
 *
 * 与 converge/v1 的边界：
 * - converge 收的是待办诊断：每条动作都要能执行或转成 TODO，目标是让当前计划做完；
 * - plan review 收的是「计划本身可能不对」：只保留会导致计划修订的状态，
 *   让人和 AI 看到同一组信号；
 * - 两者都是只读投影：不写 state、不产生事件、不改 revision，也都不改树。
 *
 * 原则：
 * - 每个阶段只消费一个既有投影，不在这里重判：
 *   source → source-coverage/v1；promise → promise-proof/v1；outcome → outcome-ledger/v1；
 *   experience → experience-cover/v1；delivery → delivery/v1；
 * - 来源已有的 code / refs / severity / closeHint 原样搬运；来源没有 code 的（outcome）
 *   只按台账自己的状态命名，不改写来源结论；
 * - command 只在来源关闭提示本身以 `rdhub ` 开头时填写；否则显式 TODO，不猜命令；
 * - 每阶段独立上限，total / kept / truncated 显式保留，counts 按全量统计；
 * - 未知版本直接抛 DomainError；来源报告的未知进入 unknowns，不按 0 / 通过处理；
 * - 计划体检是注意力，不是门禁：不改变 ready / complete / work close / ship。
 */
import type { BriefVersionQa } from './brief.js';
import { buildDeliveryReview } from './delivery-review.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import {
  EXPERIENCE_COVER_LIMIT_MAX,
  buildExperienceCoverage,
  type ExperienceCoverGapCode,
  type ExperienceScenarioInput,
} from './experience-cover.js';
import { buildOutcomeLedger } from './outcome.js';
import {
  PROMISE_PROOF_GAP_CLOSE_HINTS,
  PROMISE_PROOF_LIMIT_MAX,
  buildPromiseProof,
} from './promise-proof.js';
import { buildSourceCoverage } from './source.js';
import type { LifecycleStatus, ProjectState } from './types.js';

/** 计划体检协议版本；字段一旦发布就向后兼容，只能新增。 */
export const PLAN_REVIEW_SCHEMA_VERSION = 'plan-review/v1' as const;

/** 固定阶段顺序：每个阶段只消费一个既有投影。 */
export const PLAN_REVIEW_STAGES = [
  'source',
  'promise',
  'outcome',
  'experience',
  'delivery',
] as const;

export type PlanReviewStage = (typeof PLAN_REVIEW_STAGES)[number];

/** 阶段 → 来源投影；顺序与 PLAN_REVIEW_STAGES 一致。 */
export const PLAN_REVIEW_STAGE_PROJECTIONS: Readonly<Record<PlanReviewStage, string>> = {
  source: 'source-coverage/v1',
  promise: 'promise-proof/v1',
  outcome: 'outcome-ledger/v1',
  experience: 'experience-cover/v1',
  delivery: 'delivery/v1',
};

/** 每个阶段默认最多保留多少条动作；--limit 可覆盖。 */
export const PLAN_REVIEW_STAGE_LIMIT = 50;

/** limit 的上限；超过即拒绝，避免一次投影无界膨胀。 */
export const PLAN_REVIEW_STAGE_LIMIT_MAX = 500;

/**
 * 固定边界声明：计划体检是注意力，不是门禁。
 *
 * 文本输出必须原样打印这一段；它不改变任何既有裁决。
 */
export const PLAN_REVIEW_BOUNDARY_STATEMENT =
  '计划体检是注意力，不是门禁：只提示计划可能哪里已经不对，不改变 ready / complete / work close / ship，也不改树。' as const;

export type PlanReviewSeverity = 'blocking' | 'warning' | 'info';

/**
 * 一条计划体检动作。
 *
 * 字段全部来自来源投影或由来源文本机械派生：
 * - code / refId / severity / why 对应来源规则、实体、严重度与说明；
 * - next 是来源给出的关闭提示；
 * - command 只在 next 第一段以 `rdhub ` 开头时填写，否则为 null；
 * - todo 只在没有 command 时填写：说明需要人做什么，或来源没有给出关闭方式。
 */
export interface PlanReviewAction {
  stage: PlanReviewStage;
  code: string;
  refId: string;
  severity: PlanReviewSeverity;
  why: string;
  next: string;
  command: string | null;
  todo: string | null;
  refs: string[];
}

/** 一个固定阶段的投影结果；total 是截断前的完整数量。 */
export interface PlanReviewStageView {
  stage: PlanReviewStage;
  /** 本阶段唯一消费的来源投影。 */
  projection: string;
  actions: PlanReviewAction[];
  limit: number;
  /** 截断前的全量动作数。 */
  total: number;
  kept: number;
  truncated: boolean;
  /** 来源投影自身已截断（例如承诺证明只返回前 N 条子句）。 */
  sourceTruncated: boolean;
}

/** 来源明确报告的未知；不猜测，也不当作通过。 */
export interface PlanReviewUnknown {
  stage: PlanReviewStage;
  code: string;
  message: string;
  count: number;
  refs: string[];
}

export interface PlanReviewCounts {
  blocking: number;
  warning: number;
  info: number;
  total: number;
}

/** 被体检版本的关键事实。 */
export interface PlanReviewVersion {
  id: string;
  name: string;
  status: LifecycleStatus;
}

/** plan-review/v1 固定输出。 */
export interface PlanReview {
  schemaVersion: typeof PLAN_REVIEW_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: PlanReviewVersion;
  /** 五个阶段都没有信号时为 true；stages 仍固定存在且 actions 为空。 */
  empty: boolean;
  /** 固定阶段顺序：source → promise → outcome → experience → delivery。 */
  stages: PlanReviewStageView[];
  /** 全量（截断前）严重度统计。 */
  counts: PlanReviewCounts;
  /** 实际保留动作的严重度统计；截断时与 counts 对照。 */
  keptCounts: PlanReviewCounts;
  unknowns: PlanReviewUnknown[];
  /** 任一阶段被截断、来源被截断。 */
  truncated: boolean;
  boundary: typeof PLAN_REVIEW_BOUNDARY_STATEMENT;
}

export interface BuildPlanReviewOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 风险处置复核点比较用的当天；缺省取 generatedAt 的日期部分。 */
  today?: string;
  /** 每个阶段最多保留的动作数；必须是 1..PLAN_REVIEW_STAGE_LIMIT_MAX 的整数。 */
  limit?: number;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
  /** 调用方读取并注入的版本 Q&A；交付审查会按版本过滤已确认条目。 */
  versionQa?: readonly BriefVersionQa[];
  /** 外部描述性体验场景；缺省为空数组，不伪造场景。 */
  scenarios?: readonly ExperienceScenarioInput[];
}

const SEVERITY_RANK: Record<PlanReviewSeverity, number> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

/**
 * 体验覆盖里会指向「计划本身」的缺口；执行类缺口（未完成、条件未满足、检查失败等）
 * 由 converge / 工作队列处理，不在这里重复。
 */
const EXPERIENCE_PLAN_GAP_CODES: ReadonlySet<ExperienceCoverGapCode> = new Set([
  'scenario_no_goal',
  'scenario_goal_missing',
  'goal_no_item',
  'never_experienced',
  'failed_experience',
  'unknown_experience',
  'clause_unserved',
  'stale_experience',
  'open_inquiry',
]);

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function stageLimitOf(value: number | undefined): number {
  const limit = value ?? PLAN_REVIEW_STAGE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > PLAN_REVIEW_STAGE_LIMIT_MAX) {
    throw invalid(`limit 必须是 1..${PLAN_REVIEW_STAGE_LIMIT_MAX} 的整数：${String(limit)}`, {
      field: 'limit',
      limit,
      max: PLAN_REVIEW_STAGE_LIMIT_MAX,
    });
  }
  return limit;
}

/**
 * 从来源关闭提示里取第一段命令。
 *
 * 只有整段提示以 `rdhub ` 开头才算命令；多段提示按中文分号切开，只取第一段。
 * 不猜测、不补全占位符：来源写的是命令模板，就原样保留模板。
 */
function commandOf(next: string): string | null {
  if (!next.startsWith('rdhub ')) return null;
  const first = next.split('；')[0]?.trim() ?? '';
  return first.length === 0 ? null : first;
}

interface ActionInput {
  stage: PlanReviewStage;
  code: string;
  refId: string;
  severity: PlanReviewSeverity;
  why: string;
  next: string;
  refs?: readonly string[];
}

/** 唯一的动作构造点：保证 command / todo 恰好一个非空。 */
function actionOf(input: ActionInput): PlanReviewAction {
  const next = input.next.trim();
  const command = commandOf(next);
  const refs = [...new Set((input.refs ?? []).filter((ref) => ref.length > 0))];
  return {
    stage: input.stage,
    code: input.code,
    refId: input.refId,
    severity: input.severity,
    why: input.why,
    next,
    command,
    todo: command !== null ? null : next.length > 0 ? next : '来源没有给出关闭方式',
    refs,
  };
}

function compareActions(a: PlanReviewAction, b: PlanReviewAction): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    a.code.localeCompare(b.code) ||
    a.refId.localeCompare(b.refId) ||
    a.why.localeCompare(b.why) ||
    a.next.localeCompare(b.next)
  );
}

function countsOf(actions: readonly PlanReviewAction[]): PlanReviewCounts {
  const counts: PlanReviewCounts = { blocking: 0, warning: 0, info: 0, total: 0 };
  for (const action of actions) {
    counts.total += 1;
    counts[action.severity] += 1;
  }
  return counts;
}

function stageViewOf(
  stage: PlanReviewStage,
  actions: readonly PlanReviewAction[],
  limit: number,
  sourceTruncated: boolean,
): PlanReviewStageView {
  const sorted = [...actions].sort(compareActions);
  const kept = sorted.slice(0, limit);
  return {
    stage,
    projection: PLAN_REVIEW_STAGE_PROJECTIONS[stage],
    actions: kept,
    limit,
    total: sorted.length,
    kept: kept.length,
    truncated: sorted.length > kept.length,
    sourceTruncated,
  };
}

/** 台账里仍值得修订计划的状态：连续未关闭达到阈值，或无法判定。 */
function outcomeCode(entry: {
  repeated: boolean;
  lastStatus: 'closed' | 'open' | 'unknown';
}): string {
  if (entry.repeated) return 'outcome_repeated';
  return entry.lastStatus === 'unknown' ? 'outcome_unknown' : 'outcome_open';
}

/**
 * 构建 plan-review/v1。
 *
 * 纯函数、只读：
 * - 版本先由 delivery/v1 按 id / 唯一名称解析，错误口径与 mission / delivery 一致；
 * - 每个阶段只搬运一个来源投影，来源 code / refs / severity / closeHint 不改写；
 * - 每阶段先按严重度 / code / 引用 / 说明稳定排序，再按同一个 limit 独立截断；
 * - counts 始终是全量，keptCounts 是截断后；total / kept / truncated 每阶段显式给出；
 * - 不修改 state、不产生事件、不改 revision，也不改变任何门禁。
 */
export function buildPlanReview(
  state: ProjectState,
  versionId: string,
  options: BuildPlanReviewOptions,
): PlanReview {
  if (typeof options.generatedAt !== 'string' || options.generatedAt.trim().length === 0) {
    throw invalid('generatedAt 必须由调用方注入', { field: 'generatedAt' });
  }
  const limit = stageLimitOf(options.limit);

  // 版本解析统一走 delivery/v1：未知 / 已删除 / 重名都在这里 Fail Fast。
  const delivery = buildDeliveryReview(state, versionId, {
    generatedAt: options.generatedAt,
    ...(options.today === undefined ? {} : { today: options.today }),
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });
  const id = delivery.target.id;

  const source = buildSourceCoverage(state, id, {
    generatedAt: options.generatedAt,
    // 只消费 hints；给来源固定的大上限，避免把本阶段的 limit 二次施加到来源。
    limit: PLAN_REVIEW_STAGE_LIMIT_MAX,
  });
  const promise = buildPromiseProof(state, id, {
    generatedAt: options.generatedAt,
    limit: PROMISE_PROOF_LIMIT_MAX,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
  });
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const outcome = buildOutcomeLedger(state, id, {
    generatedAt: options.generatedAt,
    ...(options.today === undefined ? {} : { today: options.today }),
    // 每个台账引用至少来自一次尝试事件；+1 保证拿到全部条目，再由本阶段截断。
    limit: eventCount + 1,
  });
  const experience = buildExperienceCoverage(state, id, options.scenarios ?? [], {
    generatedAt: options.generatedAt,
    limit: EXPERIENCE_COVER_LIMIT_MAX,
  });

  const collected: Record<PlanReviewStage, PlanReviewAction[]> = {
    source: [],
    promise: [],
    outcome: [],
    experience: [],
    delivery: [],
  };
  const unknownByStage: Record<PlanReviewStage, PlanReviewUnknown[]> = {
    source: [],
    promise: [],
    outcome: [],
    experience: [],
    delivery: [],
  };

  // 来源覆盖：启发式提示是来源自己的 code / severity / closeHint，原样搬运。
  for (const hint of source.hints) {
    collected.source.push(
      actionOf({
        stage: 'source',
        code: hint.code,
        refId: hint.refs[0] ?? hint.code,
        severity: hint.severity,
        why: hint.message,
        next: hint.closeHint,
        refs: hint.refs,
      }),
    );
  }

  // 承诺证明：只取「计划结构本身不对」的 gap；执行类 gap 留给 converge / 工作队列。
  // code / severity / refs / 关闭提示仍原样搬运，不在这里改判。
  for (const clause of promise.clauses) {
    const clauseText = clause.text.trim().length > 0 ? clause.text : `子句文本未知（${clause.key}）`;
    for (const gap of clause.gaps) {
      if (gap.code !== 'clause_unmapped' && gap.code !== 'goal_without_active_item') continue;
      collected.promise.push(
        actionOf({
          stage: 'promise',
          code: gap.code,
          refId: clause.key,
          severity: gap.severity,
          why: `${clauseText}：${gap.message}`,
          next: PROMISE_PROOF_GAP_CLOSE_HINTS[gap.code],
          refs: gap.refs,
        }),
      );
    }
  }
  for (const unknown of promise.unknowns) {
    unknownByStage.promise.push({
      stage: 'promise',
      code: unknown.code,
      message: unknown.message,
      count: unknown.count,
      refs: unknown.refs,
    });
  }

  // 推进回执：只取台账自己标成 repeated（连续未关闭达到阈值）或无法判定的引用；
  // 单次 open 是正常执行，不在这里升级成计划问题。台账没有关闭提示，不猜命令。
  for (const entry of outcome.entries) {
    if (!entry.repeated && entry.lastStatus !== 'unknown') continue;
    collected.outcome.push(
      actionOf({
        stage: 'outcome',
        code: outcomeCode(entry),
        refId: entry.ref,
        // 台账只提供状态与计数，没有严重度字段；统一按注意力 warning，不升级为门禁。
        severity: 'warning',
        why:
          `${entry.label}（${entry.source}）：连续 ${entry.consecutiveOpen} 次未关闭，` +
          `最近一次 ${entry.lastStatus} @ revision ${entry.lastRevision}（变更集 ${entry.lastPlanId}）`,
        next: '回执仍未关闭：复核该引用并决定是否修订计划；台账不提供自动关闭命令。',
        refs: [entry.ref, entry.lastPlanId],
      }),
    );
  }

  // 体验覆盖：场景缺口、未服务子句与未答问询都带来源 closeHint。
  for (const scenario of experience.scenarios) {
    for (const gap of scenario.gapDetails) {
      if (!EXPERIENCE_PLAN_GAP_CODES.has(gap.code)) continue;
      collected.experience.push(
        actionOf({
          stage: 'experience',
          code: gap.code,
          refId: scenario.scenarioId,
          severity: 'warning',
          why: `场景「${scenario.title}」：${gap.code}`,
          next: gap.closeHint,
          refs: gap.refs,
        }),
      );
    }
  }
  for (const clause of experience.clauses) {
    if (!clause.unserved) continue;
    collected.experience.push(
      actionOf({
        stage: 'experience',
        code: 'clause_unserved',
        refId: clause.key,
        severity: 'warning',
        why: `承诺子句未被服务：「${clause.text}」`,
        next: clause.closeHint,
        refs: clause.goalIds,
      }),
    );
  }
  for (const inquiry of experience.inquiries) {
    collected.experience.push(
      actionOf({
        stage: 'experience',
        code: 'open_inquiry',
        refId: inquiry.id,
        severity: inquiry.blocking ? 'blocking' : 'warning',
        why: `未答问询：「${inquiry.question}」`,
        next: inquiry.closeHint,
        refs: [],
      }),
    );
  }

  // 交付审查：blocking / warning 已由来源固定排序，这里只搬运。
  for (const entry of [...delivery.blocking, ...delivery.warning]) {
    collected.delivery.push(
      actionOf({
        stage: 'delivery',
        code: entry.code,
        refId: entry.entityId,
        severity: entry.severity,
        why: entry.message,
        next: entry.closeHint,
        refs: [entry.entityId],
      }),
    );
  }
  if (delivery.target.progress === null) {
    unknownByStage.delivery.push({
      stage: 'delivery',
      code: 'progress_unknown',
      message: '版本交付进度未知：不按 0 计，也不当作已完成',
      count: 1,
      refs: [id],
    });
  }

  const stages: PlanReviewStageView[] = PLAN_REVIEW_STAGES.map((stage) =>
    stageViewOf(
      stage,
      collected[stage],
      limit,
      stage === 'source'
        ? source.truncation.truncated
        : stage === 'promise'
          ? promise.truncated
          : stage === 'outcome'
            ? outcome.truncated
            : stage === 'experience'
              ? experience.truncation.truncated ||
                experience.clausesTruncated ||
                experience.inquiriesTruncated
              : false,
    ),
  );

  const allActions = PLAN_REVIEW_STAGES.flatMap((stage) =>
    [...collected[stage]].sort(compareActions),
  );
  const keptActions = stages.flatMap((stage) => stage.actions);
  const unknowns = PLAN_REVIEW_STAGES.flatMap((stage) => unknownByStage[stage]);

  return {
    schemaVersion: PLAN_REVIEW_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    version: {
      id,
      name: delivery.target.name,
      status: delivery.target.status,
    },
    empty: stages.every((stage) => stage.total === 0),
    stages,
    counts: countsOf(allActions),
    keptCounts: countsOf(keptActions),
    unknowns,
    truncated:
      stages.some((stage) => stage.truncated || stage.sourceTruncated),
    boundary: PLAN_REVIEW_BOUNDARY_STATEMENT,
  };
}
