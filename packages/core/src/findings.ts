import { reviewOfEvent } from './review.js';
import type {
  ActorType,
  DomainEvent,
  FindingResolution,
  ProjectState,
} from './types.js';
import type {
  ReviewFindingKind,
  ReviewFindingStatus,
} from './review.js';

/**
 * 审查发现协议（finding/v1）：把 review.recorded 里的每条发现投影成可引用、
 * 可处置的对象。
 *
 * - 发现 id 固定为 `${reviewId ?? eventId}:${criterionId}`；旧事件缺 reviewId 时
 *   回退事件 id，不猜测、不回填历史；
 * - finding.resolved 只追加处置事实，不修改事项状态、验收条件、证据或进度；
 * - 同一发现重复处置时以最新一条为准，全部历史保留；
 * - 缺失 / 非法 payload 一律跳过，不伪造默认值，也不抛错。
 */

/** 发现投影的协议版本。 */
export const FINDING_SCHEMA_VERSION = 'finding/v1' as const;

/** finding.resolved 事件类型；与 DomainEventType 保持一致。 */
export const FINDING_RESOLVED_EVENT_TYPE = 'finding.resolved' as const;

/** 合法的发现处置结论。 */
export const FINDING_RESOLUTIONS: readonly FindingResolution[] = [
  'fixed',
  'accepted',
  'deferred',
  'invalid',
];

/** 处置原因长度上限；命令层与 schema 校验共用同一口径。 */
export const FINDING_REASON_MAX_LENGTH = 2000;

/** 发现当前状态：尚未处置 / 已有最新处置。 */
export type FindingState = 'open' | 'resolved';

/**
 * 需要处置的未决发现状态：pass 表示条件已满足，不进入判断台或回合提醒。
 *
 * 固定顺序即严重度：fail → blocked → concern。
 */
export const ACTIONABLE_FINDING_STATUSES: readonly ReviewFindingStatus[] = [
  'fail',
  'blocked',
  'concern',
];

/** YYYY-MM-DD 且必须是真实日历日期（拒绝 2026-02-30）。 */
export function isFindingReviewDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** 发现稳定 id：`${reviewId ?? eventId}:${criterionId}`。 */
export function findingIdOf(
  reviewId: string | null,
  eventId: string,
  criterionId: string,
): string {
  return `${reviewId ?? eventId}:${criterionId}`;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function resolutionOf(value: unknown): FindingResolution | null {
  return FINDING_RESOLUTIONS.includes(value as FindingResolution)
    ? (value as FindingResolution)
    : null;
}

function nonEmptyTextOf(value: unknown): string | null {
  const text = textOf(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** 一条发现处置事实：事件 payload + 事件元信息；旧事件缺失字段为 null。 */
export interface FindingResolutionRecord {
  resolutionId: string | null;
  findingId: string | null;
  itemId: string | null;
  criterionId: string | null;
  reviewEventId: string | null;
  resolution: FindingResolution | null;
  reason: string | null;
  evidenceId: string | null;
  changeId: string | null;
  reviewAt: string | null;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

/** 解析单条 finding.resolved 事件；不是该类型返回 null。 */
export function findingResolutionOfEvent(
  event: DomainEvent,
): FindingResolutionRecord | null {
  if (event.type !== FINDING_RESOLVED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  return {
    resolutionId: nonEmptyTextOf(payload['resolutionId']),
    findingId: nonEmptyTextOf(payload['findingId']),
    itemId: nonEmptyTextOf(payload['itemId']),
    criterionId: nonEmptyTextOf(payload['criterionId']),
    reviewEventId: nonEmptyTextOf(payload['reviewEventId']),
    resolution: resolutionOf(payload['resolution']),
    reason: textOf(payload['reason']),
    evidenceId: nonEmptyTextOf(payload['evidenceId']),
    changeId: nonEmptyTextOf(payload['changeId']),
    reviewAt: nonEmptyTextOf(payload['reviewAt']),
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/** 审查发现的可处置投影；不进入事实表，也不参与任何门禁。 */
export interface FindingRecord {
  /** 稳定 id：`${reviewId ?? eventId}:${criterionId}`。 */
  findingId: string;
  projectId: string;
  itemId: string | null;
  criterionId: string;
  /** 审查当时的发现状态（pass / fail / blocked / concern）。 */
  findingStatus: ReviewFindingStatus;
  kind: ReviewFindingKind;
  note: string;
  evidenceId: string | null;
  changeId: string | null;
  /** 审查 id；旧事件缺失时为 null。 */
  reviewId: string | null;
  reviewEventId: string;
  /** 审查事件所在 revision。 */
  recordedRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
  /** 当前处置状态：没有处置为 open，有处置为 resolved。 */
  status: FindingState;
  /** 最新一条处置；没有处置时为 null。 */
  latestResolution: FindingResolutionRecord | null;
  /** 全部处置历史，按 revision / 事件顺序（旧 → 新）。 */
  resolutions: FindingResolutionRecord[];
}

interface IndexedFinding {
  entry: FindingRecord;
  eventIndex: number;
  criterionIndex: number;
}

interface IndexedResolution {
  record: FindingResolutionRecord;
  eventIndex: number;
}

/**
 * 发现投影：只读、稳定排序。
 *
 * 发现来自本项目事件流里的 review.recorded；旧事件缺 reviewId 时只用事件 id 回退。
 * 同一 findingId 重复出现（历史 reviewId 不唯一）时只认事件流里的第一条，不修改历史。
 * finding.resolved 按 revision / 事件顺序归档，最新一条决定 status / latestResolution。
 */
export function projectFindings(state: ProjectState): FindingRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const findings = new Map<string, IndexedFinding>();
  const resolutions = new Map<string, IndexedResolution[]>();

  events.forEach((event, eventIndex) => {
    if (event.projectId !== state.project.id) return;
    const review = reviewOfEvent(event);
    if (review === null) return;
    const reviewId =
      review.reviewId !== null && review.reviewId.trim().length > 0 ? review.reviewId : null;
    review.findings.forEach((finding, criterionIndex) => {
      const findingId = findingIdOf(reviewId, review.eventId, finding.criterionId);
      if (findings.has(findingId)) return;
      findings.set(findingId, {
        eventIndex,
        criterionIndex,
        entry: {
          findingId,
          projectId: review.projectId,
          itemId: review.itemId,
          criterionId: finding.criterionId,
          findingStatus: finding.status,
          kind: finding.kind ?? 'other',
          note: finding.note,
          evidenceId: finding.evidenceId ?? null,
          changeId: finding.changeId ?? null,
          reviewId,
          reviewEventId: review.eventId,
          recordedRevision: review.projectRevision,
          recordedAt: review.recordedAt,
          actorId: review.actorId,
          actorType: review.actorType,
          status: 'open',
          latestResolution: null,
          resolutions: [],
        },
      });
    });
  });

  events.forEach((event, eventIndex) => {
    if (event.projectId !== state.project.id) return;
    const record = findingResolutionOfEvent(event);
    if (
      record === null ||
      record.findingId === null ||
      record.resolution === null ||
      !findings.has(record.findingId)
    ) {
      return;
    }
    const list = resolutions.get(record.findingId) ?? [];
    list.push({ record, eventIndex });
    resolutions.set(record.findingId, list);
  });

  for (const [findingId, indexed] of findings) {
    const list = (resolutions.get(findingId) ?? []).sort(
      (left, right) =>
        left.record.projectRevision - right.record.projectRevision ||
        left.eventIndex - right.eventIndex,
    );
    indexed.entry.resolutions = list.map((item) => item.record);
    const latest = indexed.entry.resolutions.at(-1) ?? null;
    indexed.entry.latestResolution = latest;
    indexed.entry.status = latest === null ? 'open' : 'resolved';
  }

  return [...findings.values()]
    .sort(
      (left, right) =>
        right.entry.recordedRevision - left.entry.recordedRevision ||
        right.eventIndex - left.eventIndex ||
        left.criterionIndex - right.criterionIndex ||
        (left.entry.findingId < right.entry.findingId
          ? -1
          : left.entry.findingId > right.entry.findingId
            ? 1
            : 0),
    )
    .map((item) => item.entry);
}

/** 按稳定 id 查找当前项目的发现；不存在返回 null。 */
export function findFinding(state: ProjectState, findingId: string): FindingRecord | null {
  return projectFindings(state).find((entry) => entry.findingId === findingId) ?? null;
}

/** 发现是否仍需处置：已处置或 pass 不进入判断台 / 回合提醒。 */
export function isOpenFindingActionable(finding: FindingRecord): boolean {
  return (
    finding.status === 'open' &&
    ACTIONABLE_FINDING_STATUSES.includes(finding.findingStatus)
  );
}

/** 全项目需要处置的未决发现；顺序与 projectFindings 一致（最新在前）。 */
export function openActionableFindings(state: ProjectState): FindingRecord[] {
  return projectFindings(state).filter(isOpenFindingActionable);
}

/** 指定事项需要处置的未决发现；没有匹配返回空数组。 */
export function openActionableFindingsFor(
  state: ProjectState,
  itemId: string,
): FindingRecord[] {
  return openActionableFindings(state).filter((finding) => finding.itemId === itemId);
}

/** 全部发现处置事实投影（最新在前）；没有匹配发现或坏 payload 的事件被跳过。 */
export function projectFindingResolutions(state: ProjectState): FindingResolutionRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const records: Array<{ record: FindingResolutionRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = findingResolutionOfEvent(event);
    if (record === null || record.findingId === null || record.resolution === null) return;
    records.push({ record, index });
  });
  records.sort(
    (a, b) => b.record.projectRevision - a.record.projectRevision || b.index - a.index,
  );
  return records.map((entry) => entry.record);
}
