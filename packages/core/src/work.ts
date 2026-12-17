import {
  buildWorkBrief,
  containingVersionId,
  type BriefChangePlan,
  type BriefChanges,
  type BriefContextRecord,
  type BriefEvidence,
  type BuildWorkBriefOptions,
  type WorkBrief,
} from './brief.js';
import { changesForItem, projectChanges, type ChangeRecord } from './changes.js';
import { projectChecks, type CriterionCheck } from './checks.js';
import type { Command } from './commands.js';
import { buildWorkReconcile, type WorkReconcile } from './contract.js';
import { DomainError } from './errors.js';
import {
  ACTIONABLE_FINDING_STATUSES,
  openActionableFindingsFor,
} from './findings.js';
import { buildInquiries, type InquiryOption } from './inquiry.js';
import { planMetaOfEvent } from './plan.js';
import { latestReviewFor, type ReviewFindingStatus } from './review.js';
import {
  buildWorkThread,
  reviewExpiredBy,
  summarizeWorkThread,
  type WorkThreadSummary,
} from './thread.js';
import {
  RISK_ITEM_TYPE,
  type AcceptanceResult,
  type CriterionStatus,
  type DomainEvent,
  type InquiryScope,
  type LifecycleStatus,
  type ProjectState,
} from './types.js';

/**
 * 工作回合协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件。
 */
export const WORK_SCHEMA_VERSION = 'work/v1' as const;

/** records / evidence 每类默认上限：区间再长也只保留最近的条目。 */
export const WORK_ENTRY_LIMIT = 10;

/** 裁决词表；固定规则顺序见 WORK_VERDICT_ORDER。 */
export type WorkVerdictId = 'accept' | 'rework' | 'continue' | 'redirect';

/**
 * 固定裁决规则顺序：先匹配先返回。
 * redirect（终态）→ rework（验收未过）→ accept（验收通过）→ continue（其余）。
 */
export const WORK_VERDICT_ORDER: readonly WorkVerdictId[] = [
  'redirect',
  'rework',
  'accept',
  'continue',
];

export interface WorkVerdict {
  id: WorkVerdictId;
  /** 为什么给出这个裁决；只解释规则，不改写事实。 */
  reason: string;
  /**
   * 最新审查的提醒：自审、审查后仍有改动。
   *
   * 只是提示，不是门禁：不改变裁决 id，也绝不阻止 accept。
   */
  reviewWarnings: WorkReviewWarning[];
}

/** 回合裁决的审查提醒码；固定顺序见 WORK_REVIEW_WARNING_CODES。 */
export type WorkReviewWarningCode = 'self_review' | 'change_after_review' | 'open_finding';

export const WORK_REVIEW_WARNING_CODES: readonly WorkReviewWarningCode[] = [
  'self_review',
  'change_after_review',
  'open_finding',
];

/** 一条审查提醒：只陈述事实，不评价审查质量。 */
export interface WorkReviewWarning {
  code: WorkReviewWarningCode;
  /**
   * 相关审查 id：优先 reviewId，旧事件退回 eventId。
   * open_finding 取最新一条未处置发现的来源审查。
   */
  reviewId: string;
  message: string;
}

/** 可落库的回合裁决；continue 只是只读提示，不产生命令。 */
export type WorkVerdictAction = 'accept' | 'rework' | 'redirect';

/** 裁决输入：原因必填；redirect 必须给出新目标。 */
export interface WorkVerdictPlanInput {
  verdict: WorkVerdictAction;
  /** accept 作为完成说明；rework / redirect 作为推进记录内容。 */
  reason: string;
  /** redirect 的新目标；其它裁决忽略。 */
  goal?: string;
}

/** 验收审查里的单条验收条件：只投影事实，不重新判定状态。 */
export interface WorkReviewCriterion {
  id: string;
  description: string;
  required: boolean;
  status: CriterionStatus;
  /** 已解析的证据；悬空 id 与契约一样被忽略。 */
  evidence: BriefEvidence[];
}

/**
 * 验收审查：证据时效 + 检查结论 + 可完成判断。
 *
 * 这是提示，不是验收门禁：它不改变 `complete_node` 的校验，也不写回任何状态。
 * `stale` / `missingEvidence` / `checkFailed` / `checkStale` 都按验收条件 id 列出，顺序固定。
 */
export interface WorkReview {
  /** 每条验收条件（必要 / 状态 / 证据），顺序与契约一致。 */
  criteria: WorkReviewCriterion[];
  /**
   * 证据已过期的验收条件 id。
   *
   * 口径：取该条件最新一条证据的时间，早于最近一次 `item.reopened`，
   * 或早于该条件最近一次带 `resetStatus` / `created` 的 `criterion.updated`。
   * 没有证据、没有锚点事件或时间无法解析时都不判过期。
   */
  stale: string[];
  /** 没有任何证据的必要验收条件 id。 */
  missingEvidence: string[];
  /**
   * 检查投影：每条验收条件的最新检查与时效结论，顺序与 `projectChecks` 一致。
   *
   * 直接复用 checks.ts 的投影，不在 work 里重新判定 pass / fail / stale。
   */
  checks: CriterionCheck[];
  /** 检查未通过的验收条件 id；顺序与 checks 一致。 */
  checkFailed: string[];
  /** 检查已过期的验收条件 id；顺序与 checks 一致。 */
  checkStale: string[];
  /** review + 验收通过 + 必要条件证据齐全且不 stale + 必要检查通过且不过期；与 complete_node 门禁无关。 */
  readyToComplete: boolean;
  /** 不能完成的固定原因；readyToComplete 为 true 时为空数组。 */
  blockingReasons: string[];
}

/** 当前结论：事实字段 + 派生结果，未知进度显式为 null。 */
export interface WorkOutcome {
  status: LifecycleStatus;
  acceptance: AcceptanceResult;
  /** 派生进度；未知保持 null，绝不按 0 兜底。 */
  progress: number | null;
  ready: boolean;
  /** 所属版本（沿父链向上找第一个版本容器）；不在版本下为 null。 */
  versionId: string | null;
  /** 验收审查：证据时效与可完成判断。 */
  review: WorkReview;
}

/** 待决问题：只来自 blocking 缺口、未满足的必要验收条件与必要检查。 */
export interface WorkOpenQuestion {
  source: 'gap' | 'criterion' | 'check';
  /** 缺口 code 或验收条件 id。 */
  id: string;
  /** 需要处理的实体 id。 */
  entityId: string;
  /** 人读问题：缺了什么、怎么关闭。 */
  question: string;
}

/** 工作回合里列出的 open blocking 问询上限：问询只是提醒，不是门禁。 */
export const WORK_OPEN_INQUIRY_LIMIT = 5;

/**
 * 一条与当前事项相关的 open blocking 问询。
 *
 * 只投影事实，不进入 reviewWarnings，也不改变裁决 id：
 * 已回答后立即从列表消失，accept 仍由验收门禁决定。
 */
export interface WorkOpenInquiry {
  inquiryId: string;
  question: string;
  options: InquiryOption[];
  recommendationIndex: number | null;
  scope: InquiryScope;
  askedRevision: number;
}

/**
 * 一次工作的只读投影。
 *
 * 与开工包共用 brief/v1 的契约，不重复实现事件范围 / 聚合规则：
 * contract 就是 buildWorkBrief 的结果，plans / changes 只是它的切片。
 */
export interface WorkEpisode {
  schemaVersion: typeof WORK_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  target: {
    id: string;
    name: string;
    type: string;
    status: LifecycleStatus;
  };
  /** 完整开工包契约：目标、验收、依赖、缺口、上下文，以及 --since 时的变更对照。 */
  contract: WorkBrief;
  /** 区间内按变更集聚合；无 --since 时为空数组。 */
  plans: BriefChangePlan[];
  /** 区间总体；无 --since 时为 null。 */
  changes: BriefChanges | null;
  /**
   * 本回合窗口内的改动事实：`recordedRevision` 落在 (回合起始, 当前] 区间，
   * 按 revision 倒序（最新在前），最多 limit 条。
   *
   * 窗口起点优先用 `sinceRevision`，否则用最近一个工作回合的 revision；
   * 都没有时为空数组。这里逐条列出 `change.recorded` 事实，
   * 与上面的 `changes`（变更集聚合）并存，不代表审查结论。
   */
  changeFacts: ChangeRecord[];
  /** 窗口内的改动总数（截断前）；`changeFacts.length < changeCount` 表示已截断。 */
  changeCount: number;
  /** 区间起始时刻之后的推进记录（固定排序、限量）。 */
  records: BriefContextRecord[];
  /** 区间起始时刻之后的证据（固定排序、限量）。 */
  evidence: BriefEvidence[];
  outcome: WorkOutcome;
  verdict: WorkVerdict;
  openQuestions: WorkOpenQuestion[];
  /**
   * 与该事项、所属版本或项目范围相关的 open blocking 问询，最多 WORK_OPEN_INQUIRY_LIMIT 条。
   *
   * 不是 reviewWarnings：不改变裁决 id，也不阻止 accept；回答后立即消失。
   */
  openInquiries: WorkOpenInquiry[];
  /**
   * 线程摘要：上一回合、待处理回流、未决条数与 id。
   *
   * 只增字段：完整回合明细仍用 thread 命令；这里只放 id、状态与一句话。
   */
  thread: WorkThreadSummary;
  /** 回合对账：契约承诺与当前事实的偏差；blocking 门禁只作用于 accept。 */
  reconcile: WorkReconcile;
}

export interface BuildWorkEpisodeOptions extends BuildWorkBriefOptions {
  /** records / evidence 的上限；必须是正整数，默认 WORK_ENTRY_LIMIT。 */
  limit?: number;
}

/**
 * 目标只解析事项：版本目标在 T1 明确报「暂只支持事项」，而不是按名称猜一个事项。
 *
 * 有事项候选时交给 buildWorkBrief 处理（它已实现 id → 唯一名称与重名候选）；
 * 这里只补「目标是版本」这一条更精确的错误。
 */
function assertItemTarget(state: ProjectState, target: string): void {
  const itemById = state.items[target];
  if (itemById !== undefined) return;

  const versionById = state.versions[target];
  if (versionById !== undefined && versionById.deletedAt === null) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `work/v1 暂只支持事项目标：${target} 是版本`,
      { target, kind: 'version', versionId: versionById.id },
    );
  }

  const itemNameMatches = Object.values(state.items).filter(
    (item) => item.deletedAt === null && item.name === target,
  );
  if (itemNameMatches.length > 0) return;

  const versionNameMatches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (versionNameMatches.length > 0) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `work/v1 暂只支持事项目标：「${target}」是版本`,
      {
        target,
        kind: 'version',
        candidates: versionNameMatches.map((version) => ({
          id: version.id,
          name: version.name,
        })),
      },
    );
  }
}

function timeOf(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * 最近一次匹配事件的时间：按 projectRevision 排序，同一 revision 再按 eventId，
 * 保证事件的先后不依赖数组顺序。没有匹配事件或时间无法解析时为 null。
 */
function latestEventTime(
  state: ProjectState,
  nodeId: string,
  matches: (event: DomainEvent) => boolean,
): number | null {
  let latest: DomainEvent | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== nodeId) continue;
    if (!matches(event)) continue;
    if (
      latest === null ||
      event.projectRevision > latest.projectRevision ||
      (event.projectRevision === latest.projectRevision && event.eventId > latest.eventId)
    ) {
      latest = event;
    }
  }
  return latest === null ? null : timeOf(latest.occurredAt);
}

/** 条件里最新一条证据的时间；全部无法解析时为 null（不据此判过期）。 */
function latestEvidenceTime(evidence: readonly BriefEvidence[]): number | null {
  let latest: number | null = null;
  for (const entry of evidence) {
    const at = timeOf(entry.createdAt);
    if (at === null) continue;
    latest = latest === null ? at : Math.max(latest, at);
  }
  return latest;
}

/**
 * 区间起始时刻：项目内 projectRevision <= sinceRevision 的最后一个事件时间。
 *
 * revision 是项目全局序号，因此这里看全部项目事件，不只是开工包范围；
 * 没有 --since 或没有更早事件时返回 null（等价于全部历史）。
 */
function intervalStartTime(state: ProjectState, sinceRevision: number | undefined): number | null {
  if (sinceRevision === undefined) return null;
  let boundary: number | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (event.projectRevision > sinceRevision) continue;
    const at = timeOf(event.occurredAt);
    if (at === null) continue;
    boundary = boundary === null ? at : Math.max(boundary, at);
  }
  return boundary;
}

/** 只保留区间起始时刻之后的条目；时间无法解析时不丢事实。 */
function afterIntervalStart<T extends { createdAt: string }>(
  entries: readonly T[],
  boundary: number | null,
): T[] {
  if (boundary === null) return [...entries];
  return entries.filter((entry) => {
    const at = timeOf(entry.createdAt);
    return at === null || at > boundary;
  });
}

/** 固定排序：最近的在前，同一时刻按 id。 */
function byRecentThenId<T extends { id: string; createdAt: string }>(a: T, b: T): number {
  const at = timeOf(a.createdAt) ?? 0;
  const bt = timeOf(b.createdAt) ?? 0;
  return bt - at || a.id.localeCompare(b.id);
}

/**
 * 回合提醒：自审、审查后仍有改动、该事项仍有未处置发现。
 *
 * 只读事实：独立性来自 review 事件快照；改动窗口以审查事件自身的 revision 为界，
 * 旧审查缺少 reviewedRevision 也能判断。提醒不是门禁，不改变裁决 id。
 * open_finding 追加在固定顺序末尾，处置（finding.resolved）后立即消失。
 */
function reviewWarningsOf(state: ProjectState, itemId: string): WorkReviewWarning[] {
  const warnings: WorkReviewWarning[] = [];
  const latest = latestReviewFor(state, itemId);
  if (latest !== null) {
    const reviewId = latest.reviewId ?? latest.eventId;
    if (latest.independence === 'self') {
      warnings.push({
        code: 'self_review',
        reviewId,
        message: `最新审查由同一操作者记录（${latest.actorId}）：自审不冒充独立审查`,
      });
    }
    const latestChange = changesForItem(state, itemId)[0] ?? null;
    if (latestChange !== null && latestChange.recordedRevision > latest.projectRevision) {
      warnings.push({
        code: 'change_after_review',
        reviewId,
        message: `最新审查（revision ${latest.projectRevision}）之后仍有改动（最新 revision ${latestChange.recordedRevision}）：结论可能已过期`,
      });
    }
  }

  const openFindings = openActionableFindingsFor(state, itemId);
  if (openFindings.length > 0) {
    const counts: Record<ReviewFindingStatus, number> = {
      pass: 0,
      fail: 0,
      blocked: 0,
      concern: 0,
    };
    for (const finding of openFindings) counts[finding.findingStatus] += 1;
    const summary = ACTIONABLE_FINDING_STATUSES.filter((status) => counts[status] > 0)
      .map((status) => `${status} ${counts[status]}`)
      .join(' / ');
    const ids = openFindings.map((finding) => finding.findingId).join('、');
    const newest = openFindings[0]!;
    warnings.push({
      code: 'open_finding',
      reviewId: newest.reviewId ?? newest.reviewEventId,
      message: `未处置审查发现 ${openFindings.length} 条（${summary}）：${ids}；处置后提醒立即消失`,
    });
  }

  return warnings;
}

/** 固定规则：先匹配先返回，顺序与 WORK_VERDICT_ORDER 一致。 */
function verdictRule(contract: WorkBrief): { id: WorkVerdictId; reason: string } {
  const status = contract.target.status;
  const accepted = contract.acceptance.accepted;

  if (status === 'cancelled') {
    return { id: 'redirect', reason: '事项已取消：停止推进，转向其它工作' };
  }
  if (status === 'paused') {
    return { id: 'redirect', reason: '事项已暂停：先决定恢复还是转向' };
  }
  if (!accepted && (status === 'review' || status === 'completed')) {
    return {
      id: 'rework',
      reason:
        status === 'completed'
          ? '已完成但验收条件不再满足：重开并补齐必要条件或证据'
          : '验收未通过：补齐必要验收条件或证据后重新提交',
    };
  }
  if (accepted && (status === 'review' || status === 'completed')) {
    return {
      id: 'accept',
      reason: status === 'completed' ? '已完成且验收满足：可接受' : '验收已满足：可接受并完成',
    };
  }
  if (contract.dependencies.blocked) {
    return { id: 'continue', reason: '被前置阻塞：等待前置完成，或先处理阻塞根因' };
  }
  return { id: 'continue', reason: '仍在推进：继续完成剩余工作' };
}

/** 裁决 = 固定规则 + 审查提醒；提醒不改变 id，也不阻止 accept。 */
function verdictOf(state: ProjectState, contract: WorkBrief): WorkVerdict {
  return {
    ...verdictRule(contract),
    reviewWarnings: reviewWarningsOf(state, contract.target.id),
  };
}

/** 待决问题只来自固定的三类来源，顺序即缺口排序 + 条件顺序 + 检查顺序。 */
function openQuestionsOf(contract: WorkBrief, review: WorkReview): WorkOpenQuestion[] {
  const questions: WorkOpenQuestion[] = [];
  for (const gap of contract.gaps) {
    if (gap.severity !== 'blocking') continue;
    questions.push({
      source: 'gap',
      id: gap.code,
      entityId: gap.entityId,
      question: gap.message,
    });
  }
  for (const criterion of contract.criteria) {
    if (!criterion.required || criterion.status === 'met') continue;
    questions.push({
      source: 'criterion',
      id: criterion.id,
      entityId: contract.target.id,
      question: `必要验收条件未满足（${criterion.status}）：${criterion.description}`,
    });
  }
  const criterionById = new Map(
    review.criteria.map((criterion) => [criterion.id, criterion] as const),
  );
  for (const check of review.checks) {
    if (check.outcome !== 'fail' && check.outcome !== 'stale') continue;
    const criterion = criterionById.get(check.criterionId);
    // 检查是追加事实：只有必要条件的检查会进入阻断问题，可选检查仍保留在 review.checks。
    if (criterion === undefined || !criterion.required) continue;
    const outcomeText = check.outcome === 'fail' ? '检查未通过' : '检查已过期';
    questions.push({
      source: 'check',
      id: check.criterionId,
      entityId: contract.target.id,
      question: `必要验收条件的${outcomeText}${
        check.exitCode === null ? '' : `（退出码 ${check.exitCode}）`
      }：${criterion.description}${
        check.command === null
          ? ''
          : `；重跑：rdhub check ${contract.target.name} --criterion ${check.criterionId} -- ${check.command}`
      }`,
    });
  }
  return questions;
}

/**
 * 与当前事项相关的 open blocking 问询：事项自身、所属版本与项目范围。
 *
 * 直接复用 inquiry/v1 的投影与固定排序，只做范围过滤、blocking 过滤与截断；
 * 不把问询写进 reviewWarnings，也不参与裁决规则。
 */
function openInquiriesOf(
  state: ProjectState,
  itemId: string,
  versionId: string | null,
): WorkOpenInquiry[] {
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  return buildInquiries(state, { status: 'open', limit: eventCount + 1 })
    .entries.filter(
      (entry) =>
        entry.blocking &&
        (entry.scope === 'project' ||
          (entry.scope === 'item' && entry.scopeId === itemId) ||
          (entry.scope === 'version' && versionId !== null && entry.scopeId === versionId)),
    )
    .slice(0, WORK_OPEN_INQUIRY_LIMIT)
    .map((entry) => ({
      inquiryId: entry.id,
      question: entry.question,
      options: entry.options.map((option) => ({
        label: option.label,
        tradeoff: option.tradeoff,
      })),
      recommendationIndex: entry.recommendationIndex,
      scope: entry.scope,
      askedRevision: entry.askedRevision,
    }));
}

/**
 * 验收审查：把每条条件的证据时效与「现在能不能完成」放在一起。
 *
 * 只读提示，不是门禁：
 * - 时效锚点取最近一次 `item.reopened` 与该条件最近一次 `criterion.updated`
 *   中带 `resetStatus` / `created` 的事件，两者取更晚者；
 * - 条件是否 stale 以「最新一条证据」为准：重提新证据即可恢复，旧证据仍保留在事实里；
 * - 没有锚点事件时绝不把历史证据全判 stale；
 * - 检查结论直接来自 checks.ts 的 `projectChecks`：work 只决定是否阻断，不重新判定 pass / fail / stale；
 * - `readyToComplete` 只回答提示层面的可完成性，`complete_node` 仍按原门禁校验。
 */
function buildReview(state: ProjectState, contract: WorkBrief): WorkReview {
  const criteria: WorkReviewCriterion[] = contract.criteria.map((criterion) => ({
    id: criterion.id,
    description: criterion.description,
    required: criterion.required,
    status: criterion.status,
    evidence: criterion.evidence.map((evidence) => ({
      ...evidence,
      criterionIds: [...evidence.criterionIds],
    })),
  }));

  const reopenAt = latestEventTime(
    state,
    contract.target.id,
    (event) => event.type === 'item.reopened',
  );

  const stale: string[] = [];
  const missingEvidence: string[] = [];
  for (const criterion of criteria) {
    const resetAt = latestEventTime(
      state,
      contract.target.id,
      (event) =>
        event.type === 'criterion.updated' &&
        event.payload['criterionId'] === criterion.id &&
        (event.payload['resetStatus'] === true || event.payload['created'] === true),
    );
    const anchors = [reopenAt, resetAt].filter((value): value is number => value !== null);
    const anchor = anchors.length === 0 ? null : Math.max(...anchors);
    const evidenceAt = latestEvidenceTime(criterion.evidence);

    if (criterion.required && criterion.evidence.length === 0) missingEvidence.push(criterion.id);
    if (anchor !== null && evidenceAt !== null && evidenceAt < anchor) stale.push(criterion.id);
  }
  stale.sort((a, b) => a.localeCompare(b));
  missingEvidence.sort((a, b) => a.localeCompare(b));

  // 检查结论只取 T1 投影；这里不复制时效规则。
  const checks = projectChecks(state, contract.target.id);
  const checkFailed = checks
    .filter((check) => check.outcome === 'fail')
    .map((check) => check.criterionId);
  const checkStale = checks
    .filter((check) => check.outcome === 'stale')
    .map((check) => check.criterionId);

  const byId = new Map(criteria.map((criterion) => [criterion.id, criterion]));
  const describe = (ids: readonly string[]): string =>
    ids
      .map((id) => {
        const criterion = byId.get(id);
        return criterion === undefined ? id : `${criterion.description}(${id})`;
      })
      .join('、');

  const blockingReasons: string[] = [];
  if (contract.target.status !== 'review') {
    blockingReasons.push(`当前状态为 ${contract.target.status}，不在验收阶段（review）`);
  }
  if (!contract.acceptance.accepted) {
    blockingReasons.push(
      `验收未通过：${
        contract.acceptance.reasons.length === 0
          ? '必要验收条件或必要子事项未满足'
          : contract.acceptance.reasons.join('；')
      }`,
    );
  }
  const staleRequired = stale.filter((id) => byId.get(id)?.required === true);
  if (staleRequired.length > 0) {
    blockingReasons.push(`必要条件的证据已过期：${describe(staleRequired)}`);
  }
  if (missingEvidence.length > 0) {
    blockingReasons.push(`必要条件缺少证据：${describe(missingEvidence)}`);
  }
  const failedRequired = checkFailed.filter((id) => byId.get(id)?.required === true);
  if (failedRequired.length > 0) {
    blockingReasons.push(`必要条件的检查未通过：${describe(failedRequired)}`);
  }
  const staleCheckRequired = checkStale.filter((id) => byId.get(id)?.required === true);
  if (staleCheckRequired.length > 0) {
    blockingReasons.push(`必要条件的检查已过期：${describe(staleCheckRequired)}`);
  }

  return {
    criteria,
    stale,
    missingEvidence,
    checks,
    checkFailed,
    checkStale,
    readyToComplete: blockingReasons.length === 0,
    blockingReasons,
  };
}

/** 裁决写进推进记录的审查摘要：固定字段与顺序，不复制完整 review。 */
function reviewSummary(review: WorkReview): string {
  const ids = (values: readonly string[]): string => (values.length === 0 ? '无' : values.join('、'));
  return [
    `验收审查：${review.readyToComplete ? '可完成' : '不可完成'}`,
    `阻断：${review.blockingReasons.length === 0 ? '无' : review.blockingReasons.join('；')}`,
    `过期证据：${ids(review.stale)}`,
    `缺少证据：${ids(review.missingEvidence)}`,
    ...(review.checkFailed.length === 0 ? [] : [`检查未通过：${ids(review.checkFailed)}`]),
    ...(review.checkStale.length === 0 ? [] : [`检查已过期：${ids(review.checkStale)}`]),
  ].join('；');
}

/**
 * 回合裁决：把「接受 / 打回 / 改向」组合成已有命令，不新增命令类型。
 *
 * - accept：只在 `readyToComplete` 时生成 `complete_node`，绝不绕过验收门禁；
 * - rework：review / paused 退回 in_progress，completed 先 reopen，再写推进记录；
 * - redirect：改目标（必填）并写推进记录，保留目标变更事件。
 *
 * 纯函数：不写回 state、不产生事件；条件不满足时抛 DomainError 并列出阻断原因。
 */
export function draftWorkVerdictPlan(
  state: ProjectState,
  itemId: string,
  input: WorkVerdictPlanInput,
): Command[] {
  const contract = buildWorkBrief(state, itemId, { generatedAt: state.project.updatedAt });
  const item = state.items[contract.target.id];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在：${itemId}`, { itemId });
  }

  const reason = input.reason.trim();
  if (reason.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', `${input.verdict} 裁决必须说明原因`, {
      itemId: item.id,
      verdict: input.verdict,
    });
  }

  if (input.verdict === 'accept') {
    // 回合裁决规则：最新审查若仍是当前有效的 reject，先拒绝 accept。
    // 无审查、approve 或审查后契约已变更（过期）都不阻断；这不是 complete_node 的验收门禁。
    const latestReview = latestReviewFor(state, item.id);
    if (
      latestReview !== null &&
      latestReview.verdict === 'reject' &&
      reviewExpiredBy(state, item.id, latestReview) === null
    ) {
      const descriptionOf = new Map(
        item.criteria.map((criterion) => [criterion.id, criterion.description] as const),
      );
      const failedCriteria = latestReview.findings
        .filter((finding) => finding.status === 'fail' || finding.status === 'blocked')
        .map((finding) => ({
          criterionId: finding.criterionId,
          description: descriptionOf.get(finding.criterionId) ?? null,
          status: finding.status,
          note: finding.note,
        }));
      const reviewId = latestReview.reviewId ?? latestReview.eventId;
      const failedText =
        failedCriteria.length === 0
          ? ''
          : `；失败条件：${failedCriteria
              .map((entry) =>
                entry.description === null
                  ? `${entry.criterionId}（${entry.status}）`
                  : `${entry.description}（${entry.criterionId}，${entry.status}）`,
              )
              .join('、')}`;
      throw new DomainError(
        'REVIEW_REJECTED',
        `审查驳回（${reviewId}）：${latestReview.reason ?? '未说明原因'}${failedText}。` +
          `请处理后重审（rdhub review record ${item.name} --verdict approve --reason <原因>），` +
          '或改判 --verdict rework|redirect',
        {
          itemId: item.id,
          verdict: input.verdict,
          reviewId: latestReview.reviewId,
          reviewEventId: latestReview.eventId,
          reason: latestReview.reason,
          failedCriteria,
        },
      );
    }

    const reconcile = buildWorkReconcile(state, item.id);
    const blockingDeviations = reconcile.deviations.filter(
      (deviation) => deviation.severity === 'blocking' && !deviation.acknowledged,
    );
    if (blockingDeviations.length > 0) {
      const deviationText = blockingDeviations
        .map(
          (deviation) =>
            `${deviation.code}@${deviation.entityId} ${deviation.message}（关闭：${deviation.closeHint}）`,
        )
        .join('；');
      throw new DomainError(
        'WORK_CONTRACT_DEVIATION',
        `存在未确认的契约阻断偏差，不能接受完成：${deviationText}。` +
          `请运行 rdhub work ${item.name} 查看对账并补齐事实，或改判 --verdict rework|redirect`,
        {
          itemId: item.id,
          verdict: input.verdict,
          contractId: reconcile.contractId,
          codes: [...new Set(blockingDeviations.map((deviation) => deviation.code))],
          deviations: blockingDeviations,
        },
      );
    }

    const review = buildReview(state, contract);
    if (!review.readyToComplete) {
      throw new DomainError(
        'ACCEPTANCE_NOT_MET',
        `不能接受完成：${review.blockingReasons.join('；')}`,
        {
          itemId: item.id,
          verdict: input.verdict,
          blockingReasons: [...review.blockingReasons],
          stale: [...review.stale],
          missingEvidence: [...review.missingEvidence],
        },
      );
    }
    return [{ type: 'complete_node', nodeId: item.id, reason }];
  }

  if (input.verdict === 'rework') {
    const review = buildReview(state, contract);
    const commands: Command[] = [];
    if (item.status === 'review' || item.status === 'paused') {
      commands.push({ type: 'change_status', nodeId: item.id, to: 'in_progress', reason });
    } else if (item.status === 'completed') {
      commands.push({ type: 'reopen_node', nodeId: item.id, reason });
    } else if (item.status !== 'in_progress') {
      throw new DomainError('INVALID_TRANSITION', `不能打回：当前状态为 ${item.status}`, {
        itemId: item.id,
        status: item.status,
        allowed: ['review', 'paused', 'completed', 'in_progress'],
      });
    }
    commands.push({
      type: 'add_progress_record',
      nodeId: item.id,
      kind: 'implementation',
      content: reason,
      decisions: reviewSummary(review),
    });
    return commands;
  }

  const goal = input.goal?.trim() ?? '';
  if (goal.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '改向必须给出新目标（goal）', {
      itemId: item.id,
      verdict: input.verdict,
    });
  }
  return [
    { type: 'change_goal', nodeId: item.id, goal, reason },
    {
      type: 'add_progress_record',
      nodeId: item.id,
      kind: 'implementation',
      content: reason,
      decisions: `改向：${item.goal} → ${goal}`,
    },
  ];
}

/** 回流建议输入：与裁决计划同口径；redirect 仍需给出新目标。 */
export interface MissionHandoffInput {
  verdict: WorkVerdictAction;
  reason: string;
  /** redirect 的新目标；其它裁决忽略。 */
  goal?: string;
}

export interface MissionHandoffOptions {
  /**
   * 回合起始 revision；默认取当前 state 的 revision。
   *
   * CLI 在裁决预演后的状态上生成回流建议，但仍用裁决前的 revision 作为回合号，
   * 这样 work 与 handoff 两个变更集能按同一回合配对。
   */
  revision?: number;
}

/**
 * 一次回合回流建议。
 *
 * 全部字段都是派生结果：命令只是建议，绝不在这里执行；`applied` 按 planId
 * 在事件流里是否出现计算，不新增存储字段。
 */
export interface MissionHandoff {
  itemId: string;
  /** 回合起始 revision。 */
  revision: number;
  /** 独立变更集 id：handoff:<itemId>:<revision>，同一回合只能应用一次。 */
  planId: string;
  verdict: WorkVerdictAction;
  /** 与工作回合同口径的验收审查。 */
  review: WorkReview;
  /** 建议命令；空数组表示没有建议。全部可逆，绝不包含 complete / cancel / delete。 */
  commands: Command[];
  /** 该回流变更集是否已应用。 */
  applied: boolean;
}

/** 回流变更集 id：与 work:<itemId>:<revision> 独立，但共用同一回合 revision。 */
export function missionHandoffPlanId(itemId: string, revision: number): string {
  return `handoff:${itemId}:${revision}`;
}

/** 目标是否已经终态（已完成 / 已取消 / 已删除）；缺失条目视为不再阻塞。 */
function goalItemTerminal(state: ProjectState, itemId: string): boolean {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) return true;
  return item.status === 'completed' || item.status === 'cancelled';
}

/**
 * 回合回流：把一轮工作的结论整理成版本意图上的可逆建议。
 *
 * 固定规则（只建议，不应用）：
 * - accept：挂载该事项、且全部事项都已终态的目标 → `update_goal(status=completed)`；
 * - rework：把返工原因补成一条验收条件；有阻断原因时登记一个风险事项；
 * - redirect：目标未落地时给出 `change_goal`，对齐挂载目标的描述，并登记方向风险。
 *
 * 纯函数：不写回 state、不产生事件；没有建议时返回空 `commands`，
 * 而不是编造一条命令。是否应用由调用方走批量接口与 `plan check` 决定。
 */
export function draftMissionHandoff(
  state: ProjectState,
  itemId: string,
  input: MissionHandoffInput,
  options: MissionHandoffOptions = {},
): MissionHandoff {
  const contract = buildWorkBrief(state, itemId, { generatedAt: state.project.updatedAt });
  const item = state.items[contract.target.id];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在：${itemId}`, { itemId });
  }
  const reason = input.reason.trim();
  if (reason.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', `${input.verdict} 回流必须说明原因`, {
      itemId: item.id,
      verdict: input.verdict,
    });
  }

  const revision = options.revision ?? state.project.revision;
  if (!Number.isInteger(revision) || revision < 0) {
    throw new DomainError('INVALID_ARGUMENT', `revision 必须是非负整数：${revision}`, { revision });
  }
  const planId = missionHandoffPlanId(item.id, revision);
  const review = buildReview(state, contract);
  const commands: Command[] = [];

  const mountedGoals = Object.values(state.goals ?? {})
    .filter(
      (goal) =>
        goal.status !== 'completed' &&
        goal.status !== 'cancelled' &&
        goal.itemIds.includes(item.id),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const riskParentId = containingVersionId(state, item.id) ?? state.project.rootId;

  if (input.verdict === 'accept') {
    for (const goal of mountedGoals) {
      if (!goal.itemIds.every((id) => goalItemTerminal(state, id))) continue;
      commands.push({
        type: 'update_goal',
        goalId: goal.id,
        patch: { status: 'completed' },
        reason: `回合受理，目标事项已全部终态：${reason}`,
      });
    }
  } else if (input.verdict === 'rework') {
    const description = `返工补充：${reason}`;
    if (!item.criteria.some((criterion) => criterion.description === description)) {
      commands.push({
        type: 'add_criterion',
        nodeId: item.id,
        description,
        required: true,
      });
    }
    if (review.blockingReasons.length > 0) {
      commands.push({
        type: 'create_node',
        parentId: riskParentId,
        input: {
          name: `返工风险：${item.name}`,
          type: RISK_ITEM_TYPE,
          goal: review.blockingReasons.join('；'),
          metadata: {
            severity: 'medium',
            relatedItemIds: [item.id],
            source: 'work-handoff',
          },
        },
      });
    }
  } else {
    const goal = input.goal?.trim() ?? '';
    if (goal.length === 0) {
      throw new DomainError('INVALID_ARGUMENT', '改向回流必须给出新目标（goal）', {
        itemId: item.id,
        verdict: input.verdict,
      });
    }
    // 裁决已改过目标时不再重复；独立调用（尚未裁决）仍会给出这条建议。
    if (item.goal !== goal) {
      commands.push({
        type: 'change_goal',
        nodeId: item.id,
        goal,
        reason: `回合改向：${reason}`,
      });
    }
    for (const mounted of mountedGoals) {
      if (mounted.content.includes(goal)) continue;
      commands.push({
        type: 'update_goal',
        goalId: mounted.id,
        patch: { content: `${mounted.content}\n改向：${goal}` },
        reason: `回合改向，目标内容对齐新方向：${reason}`,
      });
    }
    commands.push({
      type: 'create_node',
      parentId: riskParentId,
      input: {
        name: `改向风险：${item.name}`,
        type: RISK_ITEM_TYPE,
        goal: `方向调整为：${goal}`,
        metadata: {
          severity: 'medium',
          relatedItemIds: [item.id],
          source: 'work-handoff',
        },
      },
    });
  }

  const applied = state.events.some((event) => planMetaOfEvent(event)?.id === planId);
  return {
    itemId: item.id,
    revision,
    planId,
    verdict: input.verdict,
    review,
    commands,
    applied,
  };
}

/**
 * 生成一次工作的只读投影。
 *
 * 纯函数、只读：
 * - 目标只解析事项；版本目标显式拒绝；
 * - 契约直接复用 buildWorkBrief，不重写验收 / 依赖 / 缺口 / --since 规则；
 * - plans / changes 只是契约里变更对照的切片；
 * - changeFacts / changeCount 是本回合窗口内的改动事实：revision 区间、最新在前、限量；
 * - records / evidence 按区间起始时刻过滤并限量，未知进度保持 null；
 * - thread 是 buildWorkThread 的压缩摘要（与 thread 命令同口径），无 --since 也带上一回合；
 * - generatedAt 由调用方注入，所有列表固定排序。
 */
export function buildWorkEpisode(
  state: ProjectState,
  targetRef: string,
  options: BuildWorkEpisodeOptions,
): WorkEpisode {
  const limit = options.limit ?? WORK_ENTRY_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }

  assertItemTarget(state, targetRef);
  const contract = buildWorkBrief(state, targetRef, options);
  const boundary = intervalStartTime(state, options.sinceRevision);

  const records = afterIntervalStart(contract.context.recentRecords, boundary)
    .sort(byRecentThenId)
    .slice(0, limit);
  const evidence = afterIntervalStart(contract.evidence, boundary)
    .sort(byRecentThenId)
    .slice(0, limit);

  const versionId = containingVersionId(state, contract.target.id);
  const review = buildReview(state, contract);
  const outcome: WorkOutcome = {
    status: contract.target.status,
    acceptance: contract.acceptance,
    progress: contract.target.progress.value,
    ready: contract.ready,
    versionId,
    review,
  };

  // 与 thread 命令同一实现：摘要不重算裁决 / 未决，只做压缩。
  const thread = summarizeWorkThread(
    buildWorkThread(state, contract.target.id, { generatedAt: options.generatedAt }),
  );

  // 回合窗口：优先调用方给的 --since 起点，否则用最近一个工作回合的 revision。
  // 起点 revision 本身不计入（projectRevision > roundStart），与 brief --since 同口径。
  const roundStart = options.sinceRevision ?? thread.previousRound?.revision ?? null;
  const windowChanges =
    roundStart === null
      ? []
      : projectChanges(state).filter(
          (record) =>
            record.recordedRevision > roundStart &&
            record.recordedRevision <= state.project.revision,
        );

  return {
    schemaVersion: WORK_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    target: {
      id: contract.target.id,
      name: contract.target.name,
      type: contract.target.type,
      status: contract.target.status,
    },
    contract,
    plans: contract.changes === undefined ? [] : contract.changes.plans.map((plan) => ({
      ...plan,
      types: [...plan.types],
    })),
    changes: contract.changes ?? null,
    changeFacts: windowChanges.slice(0, limit),
    changeCount: windowChanges.length,
    records,
    evidence,
    outcome,
    verdict: verdictOf(state, contract),
    openQuestions: openQuestionsOf(contract, review),
    openInquiries: openInquiriesOf(state, contract.target.id, versionId),
    thread,
    reconcile: buildWorkReconcile(state, contract.target.id),
  };
}
