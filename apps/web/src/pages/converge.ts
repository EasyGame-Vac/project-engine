import {
  convergeDraftStageCounts,
  type ConvergeAction,
  type ConvergeDraft,
  type ConvergePlan,
  type ConvergeSeverity,
  type ConvergeStage,
  type ConvergeStageView,
  type ConvergeUnknown,
} from '@project-engine/core';

/**
 * 版本「收敛路径」分节的纯展示函数。
 *
 * 边界：
 * - 全部事实来自 core 的 converge/v1 与 converge-draft/v1：这里只做标签、分组与文案；
 * - 不重算动作、严重度、阶段顺序、每阶段上限或截断标记，也不读写 state；
 * - CLI 命令只作为可复制文本展示，页面不执行、不应用、不写库。
 */

// ---------------------------------------------------------------------------
// 固定标签（只做人读映射，不参与判定）
// ---------------------------------------------------------------------------

export const CONVERGE_STAGE_LABEL: Record<ConvergeStage, string> = {
  delivery: '交付',
  promise: '承诺',
  finding: '发现',
  inquiry: '问询',
};

/** 阶段对应的来源投影；只复述 core 已固定的来源，不在这里推断规则。 */
export const CONVERGE_STAGE_SOURCE: Record<ConvergeStage, string> = {
  delivery: '来源：交付审查 delivery/v1',
  promise: '来源：承诺证明 promise-proof/v1',
  finding: '来源：仍需处置的审查发现 finding/v1',
  inquiry: '来源：未回答问询 inquiry/v1',
};

export const CONVERGE_SEVERITY_LABEL: Record<ConvergeSeverity, string> = {
  blocking: '阻塞',
  warning: '提醒',
};

export type ConvergeTone = 'neutral' | 'warn' | 'danger' | 'ok';

/** 严重度只做颜色映射，不改变值。 */
export function convergeSeverityTone(severity: ConvergeSeverity): ConvergeTone {
  return severity === 'blocking' ? 'danger' : 'warn';
}

/** 进度未知时显式说明，绝不按 0 展示。 */
export function convergeProgressText(progress: number | null): string {
  return progress === null ? '未知（不按 0 计）' : `${Math.round(progress * 100)}%`;
}

function refsText(refs: readonly string[]): string {
  return refs.length === 0 ? '（无引用）' : refs.join('、');
}

// ---------------------------------------------------------------------------
// 动作与阶段分组
// ---------------------------------------------------------------------------

export interface ConvergeActionView {
  key: string;
  stage: ConvergeStage;
  stageLabel: string;
  /** 来源投影 + code，例：承诺 · goal_without_active_item。 */
  sourceText: string;
  code: string;
  refId: string;
  severity: ConvergeSeverity;
  severityLabel: string;
  tone: ConvergeTone;
  why: string;
  /** 来源关闭提示原文。 */
  next: string;
  command: string | null;
  todo: string | null;
  refs: string[];
  refsText: string;
  refsTruncated: boolean;
}

/** 单条动作：字段原样搬运，只补标签与缺失说明。 */
export function convergeActionView(action: ConvergeAction, index: number): ConvergeActionView {
  return {
    key: `${action.stage}:${action.code}:${action.refId}:${index}`,
    stage: action.stage,
    stageLabel: CONVERGE_STAGE_LABEL[action.stage],
    sourceText: `${CONVERGE_STAGE_LABEL[action.stage]} · ${action.code}`,
    code: action.code,
    refId: action.refId,
    severity: action.severity,
    severityLabel: CONVERGE_SEVERITY_LABEL[action.severity],
    tone: convergeSeverityTone(action.severity),
    why: action.why,
    next: action.next,
    command: action.command,
    todo: action.todo,
    refs: [...action.refs],
    refsText: refsText(action.refs),
    refsTruncated: action.refsTruncated,
  };
}

export interface ConvergeStageGroup {
  stage: ConvergeStage;
  label: string;
  sourceText: string;
  actions: ConvergeActionView[];
  limit: number;
  total: number;
  kept: number;
  truncated: boolean;
  sourceTruncated: boolean;
  /** 截断说明；没有截断时为 null。 */
  truncationText: string | null;
}

/** 阶段截断文案：只读 core 的标记与计数，不重新计算上限。 */
export function convergeStageTruncationText(view: ConvergeStageView): string | null {
  const parts: string[] = [];
  if (view.truncated) {
    parts.push(`本阶段仅保留 ${view.kept}/${view.total} 条（上限 ${view.limit}）`);
  }
  if (view.sourceTruncated) {
    parts.push('来源投影自身已截断：未展示的条目不在本页');
  }
  return parts.length === 0 ? null : parts.join('；');
}

/** 单个阶段分组：动作顺序完全沿用 core。 */
export function convergeStageGroup(view: ConvergeStageView): ConvergeStageGroup {
  return {
    stage: view.stage,
    label: CONVERGE_STAGE_LABEL[view.stage],
    sourceText: CONVERGE_STAGE_SOURCE[view.stage],
    actions: view.actions.map(convergeActionView),
    limit: view.limit,
    total: view.total,
    kept: view.kept,
    truncated: view.truncated,
    sourceTruncated: view.sourceTruncated,
    truncationText: convergeStageTruncationText(view),
  };
}

/** 按 core 已固定的阶段顺序分组；不重排、不合并，也不丢弃空阶段。 */
export function convergeStageGroups(plan: ConvergePlan): ConvergeStageGroup[] {
  return plan.stages.map(convergeStageGroup);
}

// ---------------------------------------------------------------------------
// 未知
// ---------------------------------------------------------------------------

export interface ConvergeUnknownView {
  key: string;
  stage: ConvergeStage;
  stageLabel: string;
  code: string;
  message: string;
  count: number;
  refs: string[];
  refsText: string;
}

export function convergeUnknownViews(
  unknowns: readonly ConvergeUnknown[],
): ConvergeUnknownView[] {
  return unknowns.map((unknown, index) => ({
    key: `${unknown.stage}:${unknown.code}:${index}`,
    stage: unknown.stage,
    stageLabel: CONVERGE_STAGE_LABEL[unknown.stage],
    code: unknown.code,
    message: unknown.message,
    count: unknown.count,
    refs: [...unknown.refs],
    refsText: refsText(unknown.refs),
  }));
}

export interface ConvergeUnknownState {
  kind: 'none' | 'present';
  title: string;
  detail: string;
}

/** 未知态文案：未知不当作通过，也不按 0 兜底。 */
export function convergeUnknownState(plan: ConvergePlan): ConvergeUnknownState {
  if (plan.unknowns.length === 0) {
    return {
      kind: 'none',
      title: '没有未知项',
      detail: '来源没有报告缺失、失效或无法归属的事实。',
    };
  }
  return {
    kind: 'present',
    title: `${plan.unknowns.length} 类未知`,
    detail: '未知不当作通过，也不按 0 兜底；请按条目里的引用人工确认。',
  };
}

// ---------------------------------------------------------------------------
// 空态与截断
// ---------------------------------------------------------------------------

export interface ConvergeEmptyView {
  kind: 'empty';
  title: string;
  detail: string;
}

/**
 * 计划空态：empty 由 core 判定，这里只给文案。
 * 空不等于验收通过，裁决仍由人完成。
 */
export function convergeEmptyState(plan: ConvergePlan): ConvergeEmptyView | null {
  if (!plan.empty) return null;
  return {
    kind: 'empty',
    title: '没有需要收敛的动作',
    detail:
      '交付、承诺、发现与问询四个阶段都没有来源条目；空不代表验收通过，交付裁决仍由人完成。',
  };
}

/** 整份计划的截断说明：区分阶段截断、来源截断与引用截断。 */
export function convergeTruncationText(plan: ConvergePlan): string | null {
  if (!plan.truncated) return null;
  const parts: string[] = [];
  const stages = plan.stages
    .filter((stage) => stage.truncated)
    .map((stage) => CONVERGE_STAGE_LABEL[stage.stage]);
  if (stages.length > 0) parts.push(`阶段动作被截断：${stages.join('、')}`);
  const sourceStages = plan.stages
    .filter((stage) => stage.sourceTruncated)
    .map((stage) => CONVERGE_STAGE_LABEL[stage.stage]);
  if (sourceStages.length > 0) parts.push(`来源已截断：${sourceStages.join('、')}`);
  if (plan.stages.some((stage) => stage.actions.some((action) => action.refsTruncated))) {
    parts.push('部分动作的引用列表已截断');
  }
  return parts.length === 0 ? '已截断（详情见各阶段）' : parts.join('；');
}

// ---------------------------------------------------------------------------
// 整页视图
// ---------------------------------------------------------------------------

export interface ConvergeVersionView {
  id: string;
  name: string;
  status: ConvergePlan['version']['status'];
  expectationText: string;
  progressText: string;
}

export interface ConvergeCountsView {
  blocking: number;
  warning: number;
  total: number;
  summaryText: string;
}

export interface ConvergePlanView {
  schemaVersion: string;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: ConvergeVersionView;
  counts: ConvergeCountsView;
  empty: boolean;
  emptyState: ConvergeEmptyView | null;
  truncated: boolean;
  truncationText: string | null;
  stages: ConvergeStageGroup[];
  unknowns: ConvergeUnknownView[];
  unknownState: ConvergeUnknownState;
}

/** 页面唯一入口：把 core converge/v1 原样映射成可渲染视图。 */
export function convergePlanView(plan: ConvergePlan): ConvergePlanView {
  return {
    schemaVersion: plan.schemaVersion,
    generatedAt: plan.generatedAt,
    projectId: plan.projectId,
    revision: plan.revision,
    version: {
      id: plan.version.id,
      name: plan.version.name,
      status: plan.version.status,
      expectationText: plan.version.expectation ?? '（尚未定义预期）',
      progressText: convergeProgressText(plan.version.progress),
    },
    counts: {
      blocking: plan.counts.blocking,
      warning: plan.counts.warning,
      total: plan.counts.total,
      summaryText: `阻塞 ${plan.counts.blocking} · 提醒 ${plan.counts.warning} · 共 ${plan.counts.total}`,
    },
    empty: plan.empty,
    emptyState: convergeEmptyState(plan),
    truncated: plan.truncated,
    truncationText: convergeTruncationText(plan),
    stages: convergeStageGroups(plan),
    unknowns: convergeUnknownViews(plan.unknowns),
    unknownState: convergeUnknownState(plan),
  };
}

// ---------------------------------------------------------------------------
// 草案摘要与可复制命令
// ---------------------------------------------------------------------------

export interface ConvergeDraftStageView {
  stage: ConvergeStage;
  label: string;
  total: number;
  withCommand: number;
  todo: number;
}

export interface ConvergeDraftView {
  schemaVersion: string;
  baseRevision: number;
  version: string;
  entryCount: number;
  commandCount: number;
  todoCount: number;
  stages: ConvergeDraftStageView[];
}

/**
 * 草案摘要：阶段计数直接调用 core 的 convergeDraftStageCounts，不在 web 重算。
 * buildConvergeDraft 生成的条目默认都是 TODO（命令模板不直接进入 command）。
 */
export function convergeDraftView(draft: ConvergeDraft): ConvergeDraftView {
  const stages = convergeDraftStageCounts(draft.entries).map((count) => ({
    stage: count.stage,
    label: CONVERGE_STAGE_LABEL[count.stage],
    total: count.total,
    withCommand: count.withCommand,
    todo: count.todo,
  }));
  return {
    schemaVersion: draft.schemaVersion,
    baseRevision: draft.baseRevision,
    version: draft.version,
    entryCount: draft.entries.length,
    commandCount: stages.reduce((sum, stage) => sum + stage.withCommand, 0),
    todoCount: stages.reduce((sum, stage) => sum + stage.todo, 0),
    stages,
  };
}

/** POSIX shell 单引号引用；只用于生成可复制文本，不执行。 */
export function convergeShellArg(value: string): string {
  if (value.length === 0) throw new Error('参数不能为空');
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value)
    ? value
    : `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface ConvergeCommandHint {
  key: 'draft' | 'propose';
  label: string;
  command: string;
  detail: string;
}

/**
 * 只生成可复制的 CLI 命令：draft 导出草案，propose 预演提案。
 * 页面永不执行它们，也不自动应用或写库。
 */
export function convergeCommandHints(
  versionRef: string,
  draftFile = 'converge-draft.json',
): ConvergeCommandHint[] {
  const ref = versionRef.trim();
  if (ref.length === 0) throw new Error('版本引用不能为空');
  const file = draftFile.trim().length === 0 ? 'converge-draft.json' : draftFile.trim();
  return [
    {
      key: 'draft',
      label: '导出草案',
      command: `rdhub converge draft ${convergeShellArg(ref)} --out ${convergeShellArg(file)}`,
      detail: '在 CLI 生成 converge-draft/v1；网页不写文件、不写库。',
    },
    {
      key: 'propose',
      label: '预演提案',
      command: `rdhub converge propose --from ${convergeShellArg(file)} --dry-run`,
      detail: '只预演，不记录提案；确认后再去掉 --dry-run，且批准与应用仍由人完成。',
    },
  ];
}
