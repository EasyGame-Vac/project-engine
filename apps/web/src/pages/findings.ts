import {
  FINDING_REASON_MAX_LENGTH,
  FINDING_RESOLUTIONS,
  changesForItem,
  isFindingReviewDate,
  projectFindings,
  type ChangeRecord,
  type Command,
  type FindingRecord,
  type FindingResolution,
  type FindingResolutionRecord,
  type FindingState,
  type ProjectState,
  type ReviewFindingKind,
  type ReviewFindingStatus,
} from '@project-engine/core';
import { shortCommit } from './changes';
import { REVIEW_FINDING_STATUS_LABEL, reviewFindingKindLabel } from './review';

/**
 * 审查发现面板与处置表单的纯函数：
 *
 * 投影只消费 core 的 finding/v1（projectFindings）与 change/v1（changesForItem）结果，
 * 页面不重新计算发现状态、复核线索或目标归属。
 * 表单只做与命令层 / schema 同口径的输入校验，最终仍由服务端把关。
 */

const UNKNOWN = '未知';

/** 处置结论文案；与命令层固定四种取值同源。 */
export const FINDING_RESOLUTION_LABEL: Record<FindingResolution, string> = {
  fixed: '已修复（fixed）',
  accepted: '已接受（accepted）',
  deferred: '延后复核（deferred）',
  invalid: '无效（invalid）',
};

export function findingResolutionLabel(value: FindingResolution | string | null): string {
  if (value === null) return UNKNOWN;
  return (
    FINDING_RESOLUTION_LABEL[value as FindingResolution] ?? `未知处置（${String(value)}）`
  );
}

export const FINDING_STATE_LABEL: Record<FindingState, string> = {
  open: '未处置',
  resolved: '已处置',
};

/** 发现状态直接复用审查面板的文案，避免两处口径漂移。 */
export function findingStatusLabel(status: ReviewFindingStatus | string): string {
  return (
    REVIEW_FINDING_STATUS_LABEL[status as ReviewFindingStatus] ??
    `未知状态（${String(status)}）`
  );
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** 目标读时解析：悬空 id 保留并显式显示未知，不伪造 uri / commit。 */
function evidenceTargetLabel(
  evidenceId: string,
  uriOf: ReadonlyMap<string, string>,
): string {
  const uri = uriOf.get(evidenceId);
  return uri === undefined ? `未知证据（${evidenceId}）` : `证据 ${uri}（${evidenceId}）`;
}

function changeTargetLabel(
  changeId: string,
  commitOf: ReadonlyMap<string, string>,
): string {
  const commit = commitOf.get(changeId);
  return commit === undefined
    ? `未知改动（${changeId}）`
    : `改动 ${shortCommit(commit)}（${changeId}）`;
}

/** 投影上下文：条件、证据与改动全部由调用方从 core 读模型传入。 */
export interface FindingViewContext {
  criteria?: readonly { id: string; description: string; evidenceIds: readonly string[] }[];
  evidence?: readonly { id: string; uri: string }[];
  changes?: readonly ChangeRecord[];
  itemId?: string;
}

/** 一条发现的展示投影；只读，不改变发现状态。 */
export interface FindingView {
  finding: FindingRecord;
  findingId: string;
  /** 来源审查 id；旧事件缺失时为 null。 */
  sourceReviewId: string | null;
  /** 来源审查展示标签：优先 reviewId，缺失时回退事件 id。 */
  sourceReviewLabel: string;
  reviewRevision: number;
  recordedAt: string;
  criterionId: string;
  /** 条件描述（读时解析）；条件已不存在时为 null。 */
  criterionDescription: string | null;
  status: ReviewFindingStatus;
  statusLabel: string;
  kind: ReviewFindingKind;
  kindLabel: string;
  note: string;
  state: FindingState;
  stateLabel: string;
  /** 发现指向的目标，悬空 / 缺失时为 null。 */
  evidenceTargetId: string | null;
  changeTargetId: string | null;
  /** 目标展示文案（证据 uri / 改动 commit）；悬空显式显示未知。 */
  targetLabels: string[];
  /** 来源审查之后该事项的改动（最新在前）。 */
  changesSinceFinding: ChangeRecord[];
  latestResolution: FindingResolutionRecord | null;
}

/**
 * 单条发现投影。
 *
 * 目标解析与「发现后的改动」只比较 projected revision，不重新判定处置或提示。
 */
export function findingView(finding: FindingRecord, context: FindingViewContext = {}): FindingView {
  const criteria = context.criteria ?? [];
  const criterion = criteria.find((entry) => entry.id === finding.criterionId);
  const uriOf = new Map((context.evidence ?? []).map((entry) => [entry.id, entry.uri] as const));
  const commitOf = new Map(
    (context.changes ?? []).map((entry) => [entry.changeId, entry.commit] as const),
  );
  const changesSinceFinding = (context.changes ?? []).filter(
    (change) =>
      (context.itemId === undefined || change.itemId === context.itemId) &&
      change.recordedRevision > finding.recordedRevision,
  );
  const targetLabels = [
    ...(finding.evidenceId === null ? [] : [evidenceTargetLabel(finding.evidenceId, uriOf)]),
    ...(finding.changeId === null ? [] : [changeTargetLabel(finding.changeId, commitOf)]),
  ];
  return {
    finding,
    findingId: finding.findingId,
    sourceReviewId: finding.reviewId,
    sourceReviewLabel: finding.reviewId ?? finding.reviewEventId,
    reviewRevision: finding.recordedRevision,
    recordedAt: finding.recordedAt,
    criterionId: finding.criterionId,
    criterionDescription: criterion?.description ?? null,
    status: finding.findingStatus,
    statusLabel: findingStatusLabel(finding.findingStatus),
    kind: finding.kind,
    kindLabel: reviewFindingKindLabel(finding.kind),
    note: finding.note,
    state: finding.status,
    stateLabel: FINDING_STATE_LABEL[finding.status],
    evidenceTargetId: finding.evidenceId,
    changeTargetId: finding.changeId,
    targetLabels,
    changesSinceFinding,
    latestResolution: finding.latestResolution,
  };
}

export interface FindingListViewOptions {
  /** 默认只看未处置；true 时包含已处置。 */
  includeResolved?: boolean;
}

export interface FindingListView {
  /** 按当前筛选后的条目，保持 core projectFindings 的稳定顺序。 */
  entries: FindingView[];
  total: number;
  openCount: number;
  resolvedCount: number;
  includeResolved: boolean;
}

/** 发现列表投影：排序、状态与目标解析全部来自 core，页面只切换是否包含已处置。 */
export function findingListView(
  findings: readonly FindingRecord[],
  context: FindingViewContext = {},
  options: FindingListViewOptions = {},
): FindingListView {
  const includeResolved = options.includeResolved ?? false;
  const views = findings.map((finding) => findingView(finding, context));
  return {
    entries: includeResolved ? views : views.filter((view) => view.state === 'open'),
    total: views.length,
    openCount: views.filter((view) => view.state === 'open').length,
    resolvedCount: views.filter((view) => view.state === 'resolved').length,
    includeResolved,
  };
}

/** 指定事项的发现列表：直接复用 core 的 finding/v1 与 change/v1 投影。 */
export function itemFindingListView(
  state: ProjectState,
  itemId: string,
  options: FindingListViewOptions = {},
): FindingListView {
  const item = state.items[itemId];
  const findings = projectFindings(state).filter((finding) => finding.itemId === itemId);
  return findingListView(
    findings,
    {
      criteria: item?.criteria.map((criterion) => ({
        id: criterion.id,
        description: criterion.description,
        evidenceIds: criterion.evidenceIds,
      })),
      evidence: item?.evidence.map((evidence) => ({ id: evidence.id, uri: evidence.uri })),
      changes: changesForItem(state, itemId),
      itemId,
    },
    options,
  );
}

// ---------------------------------------------------------------------------
// resolve_finding：表单 → 命令
// ---------------------------------------------------------------------------

/** 处置表单：resolution 为空表示尚未选择；空字符串目标表示不指定。 */
export interface FindingResolutionForm {
  resolution: FindingResolution | '';
  reason: string;
  /** 仅 deferred 使用；必须是 YYYY-MM-DD 的真实日期。 */
  reviewAt: string;
  evidenceId: string;
  changeId: string;
}

export function emptyFindingResolutionForm(): FindingResolutionForm {
  return {
    resolution: '',
    reason: '',
    reviewAt: '',
    evidenceId: '',
    changeId: '',
  };
}

/** 表单校验上下文：条件归属、改动归属与证据归属都来自当前读模型。 */
export interface FindingFormContext extends FindingViewContext {
  criterionId?: string;
}

/**
 * 表单校验：与命令层同口径地提前报错，最终仍由服务端把关。
 *
 * - 必须选择固定四种处置结论；
 * - 原因去空白后 1–2000 字；
 * - 只有 deferred 可以填写复核日期，填写时必须是真实日历日期；
 * - 可选证据必须属于该发现的条件；可选改动必须存在且属于该事项。
 */
export function findingResolutionFormError(
  form: FindingResolutionForm,
  context: FindingFormContext = {},
): string | null {
  if (!(FINDING_RESOLUTIONS as readonly string[]).includes(form.resolution)) {
    return 'INVALID_ARGUMENT：必须选择处置结论（fixed / accepted / deferred / invalid）';
  }
  const reason = form.reason.trim();
  if (reason.length === 0) return 'INVALID_ARGUMENT：处置原因必填';
  if (reason.length > FINDING_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：处置原因不能超过 ${FINDING_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }

  const reviewAt = form.reviewAt.trim();
  if (reviewAt.length > 0) {
    if (form.resolution !== 'deferred') {
      return `INVALID_ARGUMENT：只有 deferred 处置可以设置复核日期：${form.resolution}`;
    }
    if (!isFindingReviewDate(reviewAt)) {
      return `INVALID_ARGUMENT：复核日期必须是 YYYY-MM-DD 的真实日期：${reviewAt}`;
    }
  }

  const evidenceId = form.evidenceId.trim();
  if (evidenceId.length > 0) {
    if (context.evidence !== undefined && !context.evidence.some((entry) => entry.id === evidenceId)) {
      return `NODE_NOT_FOUND：证据不存在：${evidenceId}`;
    }
    const criterion = (context.criteria ?? []).find((entry) => entry.id === context.criterionId);
    if (criterion !== undefined && !criterion.evidenceIds.includes(evidenceId)) {
      return `INVALID_ARGUMENT：证据不属于该条件：${evidenceId}（条件 ${criterion.id}）`;
    }
  }

  const changeId = form.changeId.trim();
  if (changeId.length > 0 && context.changes !== undefined) {
    const change = context.changes.find((entry) => entry.changeId === changeId);
    if (change === undefined) {
      return `NODE_NOT_FOUND：改动不存在：${changeId}`;
    }
    if (context.itemId !== undefined && change.itemId !== context.itemId) {
      return `INVALID_ARGUMENT：改动不属于该事项：${changeId}（属于 ${change.itemId}）`;
    }
  }
  return null;
}

/**
 * 只构造命令：原因与可选目标去首尾空白，空目标不带字段；
 * reviewAt 只在 deferred 且已填写时提交。不校验、不执行、不改 state。
 */
export function resolveFindingCommand(
  findingId: string,
  form: FindingResolutionForm,
): Command {
  if (form.resolution === '') {
    throw new Error('INVALID_ARGUMENT：必须选择处置结论');
  }
  const evidenceId = form.evidenceId.trim();
  const changeId = form.changeId.trim();
  const reviewAt = form.reviewAt.trim();
  return {
    type: 'resolve_finding',
    findingId: findingId.trim(),
    resolution: form.resolution,
    reason: form.reason.trim(),
    ...(evidenceId.length === 0 ? {} : { evidenceId }),
    ...(changeId.length === 0 ? {} : { changeId }),
    ...(form.resolution !== 'deferred' || reviewAt.length === 0 ? {} : { reviewAt }),
  };
}

/** 未处置发现的单行摘要：来源审查 + 条件 + 类型 + 说明；供工作回合只读面板复用。 */
export function findingSummaryText(view: FindingView): string {
  const criterion =
    view.criterionDescription === null
      ? `未知条件（${view.criterionId}）`
      : oneLine(view.criterionDescription);
  const note = view.note.trim().length === 0 ? '（无说明）' : oneLine(view.note);
  return `${view.stateLabel} · ${view.statusLabel} · ${view.kindLabel} · ${criterion} · ${note}`;
}
