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
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import type {
  AcceptanceResult,
  CriterionStatus,
  DomainEvent,
  LifecycleStatus,
  ProjectState,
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
 * 验收审查：证据时效 + 可完成判断。
 *
 * 这是提示，不是验收门禁：它不改变 `complete_node` 的校验，也不写回任何状态。
 * `stale` / `missingEvidence` 都按验收条件 id 列出，顺序固定。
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
  /** review + 验收通过 + 必要条件证据齐全且不 stale；与 complete_node 门禁无关。 */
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

/** 待决问题：只来自 blocking 缺口与未满足的必要验收条件。 */
export interface WorkOpenQuestion {
  source: 'gap' | 'criterion';
  /** 缺口 code 或验收条件 id。 */
  id: string;
  /** 需要处理的实体 id。 */
  entityId: string;
  /** 人读问题：缺了什么、怎么关闭。 */
  question: string;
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
  /** 区间起始时刻之后的推进记录（固定排序、限量）。 */
  records: BriefContextRecord[];
  /** 区间起始时刻之后的证据（固定排序、限量）。 */
  evidence: BriefEvidence[];
  outcome: WorkOutcome;
  verdict: WorkVerdict;
  openQuestions: WorkOpenQuestion[];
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

/** 固定规则：先匹配先返回，顺序与 WORK_VERDICT_ORDER 一致。 */
function verdictOf(contract: WorkBrief): WorkVerdict {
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

/** 待决问题只来自固定的两类来源，顺序即缺口排序 + 条件顺序。 */
function openQuestionsOf(contract: WorkBrief): WorkOpenQuestion[] {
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
  return questions;
}

/**
 * 验收审查：把每条条件的证据时效与「现在能不能完成」放在一起。
 *
 * 只读提示，不是门禁：
 * - 时效锚点取最近一次 `item.reopened` 与该条件最近一次 `criterion.updated`
 *   中带 `resetStatus` / `created` 的事件，两者取更晚者；
 * - 条件是否 stale 以「最新一条证据」为准：重提新证据即可恢复，旧证据仍保留在事实里；
 * - 没有锚点事件时绝不把历史证据全判 stale；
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

  return {
    criteria,
    stale,
    missingEvidence,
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

/**
 * 生成一次工作的只读投影。
 *
 * 纯函数、只读：
 * - 目标只解析事项；版本目标显式拒绝；
 * - 契约直接复用 buildWorkBrief，不重写验收 / 依赖 / 缺口 / --since 规则；
 * - plans / changes 只是契约里变更对照的切片；
 * - records / evidence 按区间起始时刻过滤并限量，未知进度保持 null；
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
  const outcome: WorkOutcome = {
    status: contract.target.status,
    acceptance: contract.acceptance,
    progress: contract.target.progress.value,
    ready: contract.ready,
    versionId,
    review: buildReview(state, contract),
  };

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
    records,
    evidence,
    outcome,
    verdict: verdictOf(contract),
    openQuestions: openQuestionsOf(contract),
  };
}
