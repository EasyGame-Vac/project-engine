import {
  DomainError,
  buildPlanReview,
  type BriefVersionQa,
  type ExperienceScenarioInput,
  type PlanReview,
  type PlanReviewAction,
  type PlanReviewSeverity,
  type PlanReviewStage,
  type PlanReviewStageView,
  type PlanReviewUnknown,
  type ProjectState,
} from '@project-engine/core';

/**
 * 版本「计划体检」分节的纯展示函数。
 *
 * 边界：
 * - 唯一事实来源是 core 的 plan-review/v1（`buildPlanReview`）：这里只做阶段标签、
 *   严重度 / code 标签、计数与截断文案、空态 / 未知 / 错误文案；
 * - 不重排动作、不重算严重度、不重新截断、不复制信号规则：阶段顺序、动作顺序、
 *   total / kept / limit / truncated / sourceTruncated 全部原样读取；
 * - 只读：不写 state、不发写请求，也不提供草案编辑、批准、应用或改树入口；
 * - CLI 命令只作为可复制文本展示，页面不执行。
 */

/** 页面固定声明：本分节只读，写路径仍在 CLI / MCP。 */
export const PLAN_REVIEW_READ_ONLY_NOTE =
  '只读：本分节只展示 plan-review/v1；不编辑草案、不批准、不应用、不改树，写路径仍在 CLI / MCP。' as const;

/** 阶段人读标签；顺序由 core 的 PLAN_REVIEW_STAGES 决定，这里只按 stage 取名。 */
export const PLAN_REVIEW_STAGE_LABEL: Record<PlanReviewStage, string> = {
  source: '来源',
  promise: '承诺',
  outcome: '回执',
  experience: '体验',
  delivery: '交付',
};

export const PLAN_REVIEW_SEVERITY_LABEL: Record<PlanReviewSeverity, string> = {
  blocking: '阻塞',
  warning: '提醒',
  info: '信息',
};

export type PlanReviewTone = 'danger' | 'warn' | 'neutral';

/** 严重度只做颜色映射，不改变值。 */
export function planReviewSeverityTone(severity: PlanReviewSeverity): PlanReviewTone {
  return severity === 'blocking' ? 'danger' : severity === 'warning' ? 'warn' : 'neutral';
}

/**
 * code 标签：阶段 + 原始 code。
 *
 * 不维护第二套 code 字典，避免与 core 的规则漂移；未知 code 也原样显示。
 */
export function planReviewCodeLabel(
  action: Pick<PlanReviewAction, 'stage' | 'code'>,
): string {
  return `${PLAN_REVIEW_STAGE_LABEL[action.stage]} · ${action.code}`;
}

function refsText(refs: readonly string[]): string {
  return refs.length === 0 ? '（无引用）' : refs.join('、');
}

// ---------------------------------------------------------------------------
// 读取同一份投影
// ---------------------------------------------------------------------------

export interface PlanReviewReadOptions {
  /** 必须显式注入，保证不读浏览器时钟；同一 state 可复现。 */
  generatedAt: string;
  /** 每个阶段最多保留的动作数；缺省用 core 默认值。 */
  limit?: number;
  /** 外部描述性体验场景；缺省为空数组，不伪造场景。 */
  scenarios?: readonly ExperienceScenarioInput[];
  /** 调用方读取的版本 Q&A；未确认条目由 core 过滤。 */
  versionQa?: readonly BriefVersionQa[];
}

/**
 * 读取 plan-review/v1。
 * 版本不存在 / 重名时由 core 抛 DomainError，页面用 `planReviewErrorText` 展示。
 */
export function readPlanReview(
  state: ProjectState,
  versionId: string,
  options: PlanReviewReadOptions,
): PlanReview {
  return buildPlanReview(state, versionId, options);
}

/** 错误文案：DomainError 带 code，其余给可读消息。 */
export function planReviewErrorText(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}

// ---------------------------------------------------------------------------
// 动作与阶段分组
// ---------------------------------------------------------------------------

export interface PlanReviewActionView {
  key: string;
  stage: PlanReviewStage;
  stageLabel: string;
  code: string;
  codeLabel: string;
  refId: string;
  severity: PlanReviewSeverity;
  severityLabel: string;
  tone: PlanReviewTone;
  why: string;
  /** 来源关闭提示原文。 */
  next: string;
  command: string | null;
  todo: string | null;
  refs: string[];
  refsText: string;
}

/** 单条动作：字段原样搬运，只补标签与缺失说明。 */
export function planReviewActionView(
  action: PlanReviewAction,
  index: number,
): PlanReviewActionView {
  return {
    key: `${action.stage}:${action.code}:${action.refId}:${index}`,
    stage: action.stage,
    stageLabel: PLAN_REVIEW_STAGE_LABEL[action.stage],
    code: action.code,
    codeLabel: planReviewCodeLabel(action),
    refId: action.refId,
    severity: action.severity,
    severityLabel: PLAN_REVIEW_SEVERITY_LABEL[action.severity],
    tone: planReviewSeverityTone(action.severity),
    why: action.why,
    next: action.next,
    command: action.command,
    todo: action.todo,
    refs: [...action.refs],
    refsText: refsText(action.refs),
  };
}

export interface PlanReviewStageGroup {
  stage: PlanReviewStage;
  label: string;
  /** 本阶段唯一消费的来源投影，来自 core。 */
  projection: string;
  actions: PlanReviewActionView[];
  limit: number;
  total: number;
  kept: number;
  truncated: boolean;
  sourceTruncated: boolean;
  /** 截断说明；没有截断时为 null。 */
  truncationText: string | null;
  /** 阶段空态；total 不为 0 时为 null。 */
  emptyText: string | null;
}

/** 阶段截断文案：只读 core 的标记与计数，不重新计算上限。 */
export function planReviewStageTruncationText(
  stage: Pick<PlanReviewStageView, 'truncated' | 'sourceTruncated' | 'kept' | 'total' | 'limit'>,
): string | null {
  const parts: string[] = [];
  if (stage.truncated) {
    parts.push(`本阶段仅保留 ${stage.kept}/${stage.total} 条（上限 ${stage.limit}）`);
  }
  if (stage.sourceTruncated) {
    parts.push('来源投影自身已截断：未展示的条目不在本页');
  }
  return parts.length === 0 ? null : parts.join('；');
}

/** 单个阶段分组：动作顺序完全沿用 core。 */
export function planReviewStageGroup(view: PlanReviewStageView): PlanReviewStageGroup {
  return {
    stage: view.stage,
    label: PLAN_REVIEW_STAGE_LABEL[view.stage],
    projection: view.projection,
    actions: view.actions.map(planReviewActionView),
    limit: view.limit,
    total: view.total,
    kept: view.kept,
    truncated: view.truncated,
    sourceTruncated: view.sourceTruncated,
    truncationText: planReviewStageTruncationText(view),
    emptyText: planReviewStageEmptyText(view),
  };
}

/** 按 core 已固定的阶段顺序分组；不重排、不合并，也不丢弃空阶段。 */
export function planReviewStageGroups(
  review: Pick<PlanReview, 'stages'>,
): PlanReviewStageGroup[] {
  return review.stages.map(planReviewStageGroup);
}

/** 阶段空态：只有 total 为 0 才显示；不把未知当作空。 */
export function planReviewStageEmptyText(
  stage: Pick<PlanReviewStageView, 'total'>,
): string | null {
  return stage.total === 0 ? '（本阶段无信号）' : null;
}

// ---------------------------------------------------------------------------
// 未知
// ---------------------------------------------------------------------------

export interface PlanReviewUnknownView {
  key: string;
  stage: PlanReviewStage;
  stageLabel: string;
  code: string;
  message: string;
  count: number;
  refs: string[];
  refsText: string;
}

export function planReviewUnknownViews(
  unknowns: readonly PlanReviewUnknown[],
): PlanReviewUnknownView[] {
  return unknowns.map((unknown, index) => ({
    key: `${unknown.stage}:${unknown.code}:${index}`,
    stage: unknown.stage,
    stageLabel: PLAN_REVIEW_STAGE_LABEL[unknown.stage],
    code: unknown.code,
    message: unknown.message,
    count: unknown.count,
    refs: [...unknown.refs],
    refsText: refsText(unknown.refs),
  }));
}

export interface PlanReviewUnknownState {
  kind: 'none' | 'present';
  title: string;
  detail: string;
}

/** 未知态文案：未知不当作通过，也不按 0 兜底。 */
export function planReviewUnknownState(
  review: Pick<PlanReview, 'unknowns'>,
): PlanReviewUnknownState {
  if (review.unknowns.length === 0) {
    return { kind: 'none', title: '没有未知项', detail: '来源没有报告缺失或无法归属的事实。' };
  }
  return {
    kind: 'present',
    title: `${review.unknowns.length} 类未知`,
    detail: '未知不当作通过，也不按 0 兜底；请按条目里的引用人工确认。',
  };
}

// ---------------------------------------------------------------------------
// 计数、截断与空态
// ---------------------------------------------------------------------------

export interface PlanReviewCountsView {
  blocking: number;
  warning: number;
  info: number;
  total: number;
  keptBlocking: number;
  keptWarning: number;
  keptInfo: number;
  keptTotal: number;
  summaryText: string;
}

/** 计数摘要：counts 始终是全量，keptCounts 只在截断时对照展示。 */
export function planReviewCountsView(
  review: Pick<PlanReview, 'counts' | 'keptCounts' | 'truncated'>,
): PlanReviewCountsView {
  const { counts, keptCounts } = review;
  const base = `信号 ${counts.total} 条 · 阻塞 ${counts.blocking} / 提醒 ${counts.warning} / 信息 ${counts.info}`;
  const summaryText = !review.truncated
    ? base
    : counts.total === keptCounts.total
      ? `${base}；存在截断：部分来源投影自身已截断`
      : `${base}；已截断：实际展示 ${keptCounts.total} 条（阻塞 ${keptCounts.blocking} / 提醒 ${keptCounts.warning} / 信息 ${keptCounts.info}）`;
  return {
    blocking: counts.blocking,
    warning: counts.warning,
    info: counts.info,
    total: counts.total,
    keptBlocking: keptCounts.blocking,
    keptWarning: keptCounts.warning,
    keptInfo: keptCounts.info,
    keptTotal: keptCounts.total,
    summaryText,
  };
}

/** 整份体检的截断说明：区分阶段截断与来源截断。 */
export function planReviewTruncationText(
  review: Pick<PlanReview, 'truncated' | 'stages'>,
): string | null {
  if (!review.truncated) return null;
  const stageTruncated = review.stages
    .filter((stage) => stage.truncated)
    .map((stage) => PLAN_REVIEW_STAGE_LABEL[stage.stage]);
  const sourceTruncated = review.stages
    .filter((stage) => stage.sourceTruncated)
    .map((stage) => PLAN_REVIEW_STAGE_LABEL[stage.stage]);
  const parts: string[] = [];
  if (stageTruncated.length > 0) parts.push(`阶段动作被截断：${stageTruncated.join('、')}`);
  if (sourceTruncated.length > 0) parts.push(`来源投影已截断：${sourceTruncated.join('、')}`);
  return parts.length === 0 ? '已截断（详情见各阶段）' : parts.join('；');
}

export interface PlanReviewEmptyState {
  kind: 'empty';
  title: string;
  detail: string;
}

/**
 * 体检空态：empty 由 core 判定，这里只给文案。
 * 空不等于验收通过，也不改变任何门禁。
 */
export function planReviewEmptyState(
  review: Pick<PlanReview, 'empty'>,
): PlanReviewEmptyState | null {
  if (!review.empty) return null;
  return {
    kind: 'empty',
    title: '没有计划体检信号',
    detail:
      '五个阶段都没有会导致计划修订的条目。空态不等于通过，也不改变 ready / complete / work close / ship。',
  };
}

// ---------------------------------------------------------------------------
// 下一步命令：只生成可复制文本，页面不执行
// ---------------------------------------------------------------------------

/** POSIX shell 单引号引用；只用于生成可复制文本，不执行。 */
export function planReviewShellArg(value: string): string {
  if (value.length === 0) throw new Error('参数不能为空');
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value)
    ? value
    : `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface PlanReviewCommandHint {
  label: string;
  command: string;
  detail: string;
}

/**
 * 一条可复制的 `replan context` 命令：把计划体检信号带稳定 ref 交给 AI 修订计划。
 * 页面只展示，不执行、不批准、不应用。
 */
export function planReviewCommandHint(versionRef: string): PlanReviewCommandHint {
  const ref = versionRef.trim();
  if (ref.length === 0) throw new Error('版本引用不能为空');
  return {
    label: '生成计划修订上下文',
    command: `rdhub replan context ${planReviewShellArg(ref)}`,
    detail: '仅提示：复制到终端执行；页面不执行、不批准、不应用任何命令。',
  };
}

// ---------------------------------------------------------------------------
// 整页视图
// ---------------------------------------------------------------------------

export interface PlanReviewVersionView {
  id: string;
  name: string;
  status: PlanReview['version']['status'];
}

export interface PlanReviewView {
  schemaVersion: string;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: PlanReviewVersionView;
  counts: PlanReviewCountsView;
  empty: boolean;
  emptyState: PlanReviewEmptyState | null;
  truncated: boolean;
  truncationText: string | null;
  stages: PlanReviewStageGroup[];
  unknowns: PlanReviewUnknownView[];
  unknownState: PlanReviewUnknownState;
  boundary: string;
  commandHint: PlanReviewCommandHint;
}

/** 页面唯一入口：把 core plan-review/v1 原样映射成可渲染视图。 */
export function planReviewView(review: PlanReview): PlanReviewView {
  return {
    schemaVersion: review.schemaVersion,
    generatedAt: review.generatedAt,
    projectId: review.projectId,
    revision: review.revision,
    version: {
      id: review.version.id,
      name: review.version.name,
      status: review.version.status,
    },
    counts: planReviewCountsView(review),
    empty: review.empty,
    emptyState: planReviewEmptyState(review),
    truncated: review.truncated,
    truncationText: planReviewTruncationText(review),
    stages: planReviewStageGroups(review),
    unknowns: planReviewUnknownViews(review.unknowns),
    unknownState: planReviewUnknownState(review),
    boundary: review.boundary,
    commandHint: planReviewCommandHint(review.version.id),
  };
}
