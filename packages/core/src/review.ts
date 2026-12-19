import {
  buildChallenge,
  challengeSummaryFor,
  type ChallengeCriterionSummary,
} from './challenge.js';
import {
  changesForItem,
  type ChangeRecord,
  type ChangeStats,
} from './changes.js';
import { projectChecks, type CheckOutcome, type CriterionCheck } from './checks.js';
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import { projectFindings } from './findings.js';
import { childItemIds, getItem, itemParentId } from './graph.js';
import type {
  AcceptanceResult,
  ActorType,
  BlockedReason,
  CriterionStatus,
  DomainEvent,
  DomainEventType,
  Evidence,
  ItemRecord,
  LifecycleStatus,
  ProgressResult,
  ProjectState,
} from './types.js';

/**
 * 审查协议：把「审查包 → 审查结论 → 事件 → 再读回」打通。
 *
 * 本模块只做只读投影与协议解析，不修改事项字段：
 * 审查结论是追加事实（review.recorded），事项名称、条件描述等一律读时从当前状态解析；
 * 事件里的悬空 id 显示为未知，不抛错。同一 revision 输出完全一致。
 */

/** 审查协议版本。 */
export const REVIEW_SCHEMA_VERSION = 'review/v1' as const;

/** review.recorded 事件类型；与 DomainEventType 保持一致。 */
export const REVIEW_EVENT_TYPE = 'review.recorded' as const;

/** 审查原因长度上限；命令层与 schema 校验共用同一口径。 */
export const REVIEW_REASON_MAX_LENGTH = 2000;

/** 审查结论：通过 / 驳回。 */
export type ReviewVerdict = 'approve' | 'reject';

export const REVIEW_VERDICTS: readonly ReviewVerdict[] = ['approve', 'reject'];

/**
 * 审查独立性：只陈述操作者事实，不评价审查质量。
 *
 * - self：该事项最近一条完成性事件与本次审查由同一操作者记录；
 * - independent：两者的操作者不同；
 * - unknown：没有可比较的完成性事件，或旧事件缺少独立性快照。
 */
export type ReviewIndependence = 'self' | 'independent' | 'unknown';

export const REVIEW_INDEPENDENCE_VALUES: readonly ReviewIndependence[] = [
  'self',
  'independent',
  'unknown',
];

/**
 * 完成性事件：会推进事项完成的事实（状态 / 证据 / 检查 / 改动 / 进度）。
 *
 * 独立性只比较该事项最近一条此类事件的 actor；创建、更新、目标、依赖、
 * 审查本身等其它事件不参与比较。
 */
export const REVIEW_COMPLETENESS_EVENT_TYPES: readonly DomainEventType[] = [
  'item.status_changed',
  'item.completed',
  'item.reopened',
  'item.cancelled',
  'evidence.submitted',
  'criterion.checked',
  'change.recorded',
  'item.progress_changed',
  'progress_record.added',
];

/**
 * 针对单条验收条件的审查发现。
 *
 * - pass：确认满足；
 * - fail：确认不满足；
 * - blocked：无法判断（缺证据 / 环境不可用）；
 * - concern：满足但有保留。
 */
export type ReviewFindingStatus = 'pass' | 'fail' | 'blocked' | 'concern';

export const REVIEW_FINDING_STATUSES: readonly ReviewFindingStatus[] = [
  'pass',
  'fail',
  'blocked',
  'concern',
];

/**
 * 发现类型：指出是哪类事实不足以支持条件。
 *
 * - evidence：证据不足或与条件不符；
 * - check：检查不足、失败或过期；
 * - counterexample：存在反例；
 * - drift：实现或证据已漂移；
 * - other：其它（旧事件缺省）。
 */
export type ReviewFindingKind = 'evidence' | 'check' | 'counterexample' | 'drift' | 'other';

export const REVIEW_FINDING_KINDS: readonly ReviewFindingKind[] = [
  'evidence',
  'check',
  'counterexample',
  'drift',
  'other',
];

export interface ReviewFinding {
  criterionId: string;
  status: ReviewFindingStatus;
  /** 发现类型；旧事件缺省为 other。 */
  kind?: ReviewFindingKind;
  /** 指向该条件关联的证据 id；读时悬空引用显示未知。 */
  evidenceId?: string;
  /** 指向该事项的改动事件 id；读时悬空引用显示未知。 */
  changeId?: string;
  note: string;
}

/** 记录审查时的验收条件状态快照；描述等读时从当前事项解析。 */
export interface ReviewCriterionSnapshot {
  criterionId: string;
  status: CriterionStatus;
}

/**
 * 一条审查结论：事件 payload + 事件元信息。
 * 旧 / 坏事件缺失的 payload 字段为 null 或空数组，绝不伪造默认值。
 */
export interface ReviewRecord {
  reviewId: string | null;
  itemId: string | null;
  verdict: ReviewVerdict | null;
  reason: string | null;
  reviewedRevision: number | null;
  findings: ReviewFinding[];
  criteria: ReviewCriterionSnapshot[];
  /** 独立性快照；旧事件或无法判断时为 unknown。 */
  independence: ReviewIndependence;
  /** 独立性比较所依据的完成性事件；没有可比较事件时为 null。 */
  basisEventId: string | null;
  /** 该完成性事件的操作者；没有可比较事件时为 null。 */
  basisActorId: string | null;
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function integerOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function verdictOf(value: unknown): ReviewVerdict | null {
  return value === 'approve' || value === 'reject' ? value : null;
}

/** 独立性：只认已知值；缺失 / 非法（含旧事件）一律 unknown，不猜。 */
function independenceOf(value: unknown): ReviewIndependence {
  return value === 'self' || value === 'independent' ? value : 'unknown';
}

function findingStatusOf(value: unknown): ReviewFindingStatus | null {
  return value === 'pass' || value === 'fail' || value === 'blocked' || value === 'concern'
    ? value
    : null;
}

function criterionStatusOf(value: unknown): CriterionStatus | null {
  return value === 'unknown' || value === 'unmet' || value === 'met' ? value : null;
}

/** 旧事件缺 kind 或 kind 非法时读回 other；不丢说明。 */
function findingKindOf(value: unknown): ReviewFindingKind {
  return typeof value === 'string' && (REVIEW_FINDING_KINDS as readonly string[]).includes(value)
    ? (value as ReviewFindingKind)
    : 'other';
}

/** 可选 id：去空白后为空按缺失处理，不伪造引用。 */
function optionalIdOf(value: unknown): string | undefined {
  const text = textOf(value)?.trim();
  return text === undefined || text.length === 0 ? undefined : text;
}

/** 容错解析 findings：非法条目被忽略，重复条件只保留第一条。 */
function findingsOf(value: unknown): ReviewFinding[] {
  if (!Array.isArray(value)) return [];
  const out: ReviewFinding[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;
    const criterionId = textOf(raw['criterionId']);
    const status = findingStatusOf(raw['status']);
    if (criterionId === null || criterionId.length === 0 || status === null) continue;
    if (seen.has(criterionId)) continue;
    seen.add(criterionId);
    const evidenceId = optionalIdOf(raw['evidenceId']);
    const changeId = optionalIdOf(raw['changeId']);
    out.push({
      criterionId,
      status,
      kind: findingKindOf(raw['kind']),
      ...(evidenceId === undefined ? {} : { evidenceId }),
      ...(changeId === undefined ? {} : { changeId }),
      note: textOf(raw['note']) ?? '',
    });
  }
  return out;
}

/** 容错解析条件状态快照：非法条目被忽略，重复条件只保留第一条。 */
function criteriaOf(value: unknown): ReviewCriterionSnapshot[] {
  if (!Array.isArray(value)) return [];
  const out: ReviewCriterionSnapshot[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;
    const criterionId = textOf(raw['criterionId']);
    const status = criterionStatusOf(raw['status']);
    if (criterionId === null || criterionId.length === 0 || status === null) continue;
    if (seen.has(criterionId)) continue;
    seen.add(criterionId);
    out.push({ criterionId, status });
  }
  return out;
}

/** 解析单条 review.recorded 事件；不是该类型返回 null。 */
export function reviewOfEvent(event: DomainEvent): ReviewRecord | null {
  if (event.type !== REVIEW_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  return {
    reviewId: textOf(payload['reviewId']),
    itemId: textOf(payload['itemId']) ?? event.nodeId,
    verdict: verdictOf(payload['verdict']),
    reason: textOf(payload['reason']),
    reviewedRevision: integerOf(payload['reviewedRevision']),
    findings: findingsOf(payload['findings']),
    criteria: criteriaOf(payload['criteria']),
    independence: independenceOf(payload['independence']),
    basisEventId: optionalIdOf(payload['basisEventId']) ?? null,
    basisActorId: optionalIdOf(payload['basisActorId']) ?? null,
    projectId: event.projectId,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/**
 * 全部审查结论投影：按 revision 倒序，最新的在前。
 * 同一 revision 保持事件流倒序，排序稳定且不依赖 locale。
 */
export function projectReviews(state: ProjectState): ReviewRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const records: Array<{ record: ReviewRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = reviewOfEvent(event);
    if (record !== null) records.push({ record, index });
  });
  records.sort((a, b) => b.record.projectRevision - a.record.projectRevision || b.index - a.index);
  return records.map((entry) => entry.record);
}

/** 指定事项的最新审查结论；没有记录或旧事件缺少 itemId 时不匹配，返回 null。 */
export function latestReviewFor(state: ProjectState, itemId: string): ReviewRecord | null {
  return projectReviews(state).find((record) => record.itemId === itemId) ?? null;
}

/** 独立性的派生结果：快照进审查事件，也可从事件流重算。 */
export interface ReviewIndependenceBasis {
  independence: ReviewIndependence;
  basisEventId: string | null;
  basisActorId: string | null;
}

/**
 * 由事件流计算审查独立性：与该事项此前最近一条完成性事件的 actor 比较。
 *
 * 纯函数、只读：按 projectRevision（再按 eventId）取最新，不依赖事件数组顺序；
 * 没有完成性事件，或任一 actor 为空时无法判断，返回 unknown，不猜测。
 */
export function reviewIndependenceFor(
  state: ProjectState,
  itemId: string,
  reviewerId: string,
): ReviewIndependenceBasis {
  let latest: DomainEvent | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (event.nodeId !== itemId) continue;
    if (!REVIEW_COMPLETENESS_EVENT_TYPES.includes(event.type)) continue;
    if (
      latest === null ||
      event.projectRevision > latest.projectRevision ||
      (event.projectRevision === latest.projectRevision && event.eventId > latest.eventId)
    ) {
      latest = event;
    }
  }
  if (latest === null) {
    return { independence: 'unknown', basisEventId: null, basisActorId: null };
  }
  const basisActor = latest.actorId.trim();
  const reviewer = reviewerId.trim();
  return {
    independence:
      basisActor.length === 0 || reviewer.length === 0
        ? 'unknown'
        : basisActor === reviewer
          ? 'self'
          : 'independent',
    basisEventId: latest.eventId,
    basisActorId: basisActor.length === 0 ? null : latest.actorId,
  };
}

// ---------------------------------------------------------------------------
// 审查包：只读投影，给定事项与 revision 输出稳定
// ---------------------------------------------------------------------------

export interface ReviewPacketItem {
  id: string;
  name: string;
  goal: string;
  type: string;
  status: LifecycleStatus;
  owner: string | null;
  parentId: string | null;
  isLeaf: boolean;
}

export interface ReviewPacketEvidence {
  id: string;
  uri: string;
  description: string;
  criterionIds: string[];
  createdAt: string;
}

export interface ReviewPacketCriterion {
  id: string;
  description: string;
  required: boolean;
  status: CriterionStatus;
  evidenceIds: string[];
  /** 最新检查结论；与 projectChecks 同一口径，没有检查为 none。 */
  check: CheckOutcome;
}

/** 检查结论摘要：不复制可能很长的输出尾部。 */
export interface ReviewPacketCheck {
  criterionId: string;
  outcome: CheckOutcome;
  command: string | null;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number | null;
  revision: number | null;
  occurredAt: string | null;
}

/** 审查包里改动事实的默认上限：只展示最近 N 条，聚合统计仍覆盖全部。 */
export const REVIEW_CHANGE_LIMIT = 10;

/**
 * 审查包的改动分节：该事项的改动事实、聚合统计与截断标记。
 *
 * 只读事实，不是审查结论：commit / 文件 / 统计原样来自 change/v1 投影；
 * 统计未知时保持 null，不伪造 0。
 */
export interface ReviewPacketChanges {
  /** 该事项最近的改动事实，最新在前，最多 REVIEW_CHANGE_LIMIT 条。 */
  records: ChangeRecord[];
  /** 截断前的改动总数。 */
  count: number;
  /** records 是否因上限被截断。 */
  truncated: boolean;
  /** 全部改动的合计；任一条未知时为 null，不伪造 0。 */
  stats: ChangeStats;
}

/** 审查包里未处置发现的默认上限：只展示最严重的 N 条，总数与截断标记仍然保留。 */
export const REVIEW_OPEN_FINDING_LIMIT = 10;

/**
 * 未处置发现的启发式提示码。
 *
 * - no_change_since_finding：发现之后该事项没有改动；
 * - change_since_finding：发现之后该事项有改动；
 * - reverified_by_later_review：后续审查对同一条件给出 pass，但该发现仍未处置；
 * - no_recheck：后续审查没有再检查同一条件。
 *
 * 提示只是复核线索，不是审查结论，也不替代 finding.resolved。
 */
export type ReviewOpenFindingHintCode =
  | 'no_change_since_finding'
  | 'change_since_finding'
  | 'reverified_by_later_review'
  | 'no_recheck';

/** 提示码的固定顺序；输出始终按此排序。 */
export const REVIEW_OPEN_FINDING_HINT_CODES: readonly ReviewOpenFindingHintCode[] = [
  'no_change_since_finding',
  'change_since_finding',
  'reverified_by_later_review',
  'no_recheck',
];

/** 未处置发现的固定严重度顺序：fail → blocked → concern → pass。 */
export const REVIEW_OPEN_FINDING_STATUS_SEVERITY: readonly ReviewFindingStatus[] = [
  'fail',
  'blocked',
  'concern',
  'pass',
];

/** 发现目标（证据 / 改动）：id 原样保留，label 读时解析，悬空为 null（未知）。 */
export interface ReviewPacketFindingTarget {
  id: string;
  /** 证据为 uri，改动为 commit；目标不存在或无法解析时为 null。 */
  label: string | null;
}

/**
 * 一条未处置发现（finding/v1 的 open 投影 + 复核线索）。
 *
 * 只读事实：不推断处置，不改变 finding 状态；已处置的发现不进入本分节。
 */
export interface ReviewPacketOpenFinding {
  findingId: string;
  /** 来源审查 id；旧事件缺失时为 null。 */
  reviewId: string | null;
  /** 来源审查事件 id，始终可读。 */
  reviewEventId: string;
  /** 来源审查事件所在 revision。 */
  reviewRevision: number;
  /** 来源审查所审的 revision；旧事件缺失时为 null。 */
  reviewedRevision: number | null;
  criterionId: string;
  /** 条件描述（读时解析）；条件已不存在时为 null。 */
  criterionDescription: string | null;
  /** 审查当时的发现状态。 */
  status: ReviewFindingStatus;
  kind: ReviewFindingKind;
  note: string;
  /** 指向的证据；没有引用为 null，悬空时 label 为 null。 */
  evidence: ReviewPacketFindingTarget | null;
  /** 指向的改动；没有引用为 null，悬空时 label 为 null。 */
  change: ReviewPacketFindingTarget | null;
  /** 年龄：当前 revision 与来源审查 revision 的差。 */
  ageRevisions: number;
  /** 发现之后该事项的改动数。 */
  changesSinceFinding: number;
  /** 发现之后最近一次改动的 revision；没有改动为 null。 */
  latestChangeRevision: number | null;
  /** 复核提示，按 REVIEW_OPEN_FINDING_HINT_CODES 固定顺序。 */
  hints: ReviewOpenFindingHintCode[];
}

/**
 * 可证伪性提示码：启发式信号，帮助审查者判断必要条件「是否可能失败」。
 * 不是审查结论，不改变任何字段含义，结论仍由 review.recorded 承担。
 */
export type ReviewFalsificationHintCode =
  | 'no_check'
  | 'check_failed'
  | 'check_stale'
  | 'change_after_review'
  | 'no_review_with_change'
  | 'evidence_before_change';

/** 提示码的固定顺序；输出始终按此排序。 */
export const REVIEW_FALSIFICATION_HINT_CODES: readonly ReviewFalsificationHintCode[] = [
  'no_check',
  'check_failed',
  'check_stale',
  'change_after_review',
  'no_review_with_change',
  'evidence_before_change',
];

/**
 * 一条必要条件的可证伪性摘要。
 *
 * 全部字段来自当前只读投影；缺失的数据保持 null / 空数组，不猜测：
 * 时间不可解析时不给 evidence_before_change，旧审查缺少 reviewedRevision 时不给
 * change_after_review。
 */
export interface ReviewPacketFalsification {
  criterionId: string;
  /** 主张：验收条件描述（读时解析）。 */
  claim: string;
  /** 关联证据数与摘要：count 为条件关联的证据数，summary 为可解析证据的 uri，没有为 null。 */
  evidence: { count: number; summary: string | null };
  /** 最新检查结论，与 packet.checks 同一口径。 */
  check: CheckOutcome;
  /** 该事项最近一次改动的 revision；没有改动为 null。 */
  latestChangeRevision: number | null;
  /** 最近一次审查所审的 revision；没有审查或旧事件缺失为 null。 */
  latestReviewRevision: number | null;
  /** 启发式提示，按 REVIEW_FALSIFICATION_HINT_CODES 固定顺序；无提示为空数组。 */
  hints: ReviewFalsificationHintCode[];
  /** 挑战摘要与固定挑战提示；启发式，不是审查结论。 */
  challenge: ChallengeCriterionSummary;
}

/** 未决问题：由当前事实派生，不是领域不变量，不阻止任何命令。 */
export type ReviewOpenQuestionCode =
  | 'no_required_criterion'
  | 'unmet_required_criterion'
  | 'missing_evidence'
  | 'check_failed'
  | 'check_stale'
  | 'incomplete_child'
  | 'acceptance_incomplete';

export const REVIEW_OPEN_QUESTION_CODES: readonly ReviewOpenQuestionCode[] = [
  'no_required_criterion',
  'unmet_required_criterion',
  'missing_evidence',
  'check_failed',
  'check_stale',
  'incomplete_child',
  'acceptance_incomplete',
];

export interface ReviewOpenQuestion {
  code: ReviewOpenQuestionCode;
  /** 相关验收条件；事项级问题为 null。 */
  criterionId: string | null;
  message: string;
}

export interface ReviewPacketContract {
  acceptance: AcceptanceResult;
  progress: {
    value: number | null;
    accepted: boolean;
    strategyVersion: string;
    unknownChildren: string[];
    source: ProgressResult['source'];
  };
  ready: boolean;
  blockedBy: BlockedReason[];
}

export interface ReviewPacket {
  schemaVersion: typeof REVIEW_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定，CLI 注入 project.updatedAt。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  item: ReviewPacketItem;
  contract: ReviewPacketContract;
  criteria: ReviewPacketCriterion[];
  evidence: ReviewPacketEvidence[];
  checks: ReviewPacketCheck[];
  /** 改动事实分节：该事项的改动、聚合统计与是否截断；只读，不是审查结论。 */
  changes: ReviewPacketChanges;
  /** 必要条件的可证伪性摘要；提示是启发式的，不是审查结论。 */
  falsification: ReviewPacketFalsification[];
  openQuestions: ReviewOpenQuestion[];
  /**
   * 未处置发现（启发式复核线索，不是审查结论）：按 status 严重度 → 来源 revision 排序，
   * 最多 REVIEW_OPEN_FINDING_LIMIT 条；已处置的发现不出现。
   */
  openFindings: ReviewPacketOpenFinding[];
  /** 截断前的未处置发现总数。 */
  openFindingsTotal: number;
  /** openFindings 是否因上限被截断。 */
  openFindingsTruncated: boolean;
  /** 该事项最新结论；从未审查为 null。 */
  latest: ReviewRecord | null;
  /** 审查历史（最新在前，包含 latest）；传入 sinceRevision 时只保留其后的事件。 */
  history: ReviewRecord[];
  /** 仅在调用方传入 sinceRevision 时出现。 */
  sinceRevision?: number;
}

export interface BuildReviewPacketOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /**
   * 历史起点（不含）：history 只保留 projectRevision > sinceRevision 的审查事件。
   * latest 始终是该事项最新结论，不受过滤影响。必须是 0~当前 revision 的整数。
   */
  sinceRevision?: number;
}

function toPacketEvidence(evidence: Evidence): ReviewPacketEvidence {
  return {
    id: evidence.id,
    uri: evidence.uri,
    description: evidence.description,
    criterionIds: [...evidence.criterionIds],
    createdAt: evidence.createdAt,
  };
}

function toPacketCheck(check: CriterionCheck): ReviewPacketCheck {
  return {
    criterionId: check.criterionId,
    outcome: check.outcome,
    command: check.command,
    exitCode: check.exitCode,
    timedOut: check.timedOut,
    durationMs: check.durationMs,
    revision: check.revision,
    occurredAt: check.occurredAt,
  };
}

/** 改动事实快照：投影结果本身已是新对象，这里只固定嵌套结构，避免调用方共享引用。 */
function toPacketChange(record: ChangeRecord): ChangeRecord {
  return {
    ...record,
    files: record.files.map((file) => ({ ...file })),
    stats: { ...record.stats },
    actor: { ...record.actor },
  };
}

/**
 * 聚合统计：逐项求和，任一条未知则该项为 null（未知不是 0）。
 * 空集合的合计是已知的 0。
 */
function aggregateChangeStats(records: readonly ChangeRecord[]): ChangeStats {
  const sum = (pick: (record: ChangeRecord) => number | null): number | null => {
    let total = 0;
    for (const record of records) {
      const value = pick(record);
      if (value === null) return null;
      total += value;
    }
    return total;
  };
  return {
    files: sum((record) => record.stats.files),
    additions: sum((record) => record.stats.additions),
    deletions: sum((record) => record.stats.deletions),
  };
}

function sortOpenQuestions(questions: ReviewOpenQuestion[]): ReviewOpenQuestion[] {
  return questions.sort(
    (a, b) =>
      REVIEW_OPEN_QUESTION_CODES.indexOf(a.code) - REVIEW_OPEN_QUESTION_CODES.indexOf(b.code) ||
      (a.criterionId ?? '').localeCompare(b.criterionId ?? '') ||
      a.message.localeCompare(b.message),
  );
}

/** 解析时间；不可解析返回 null，绝不猜测先后。 */
function timeOf(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * 必要条件的可证伪性摘要：每条必要条件一项，顺序与 packet.criteria 一致。
 *
 * 提示是启发式的：
 * - no_check / check_failed / check_stale 直接来自最新检查结论；
 * - change_after_review 只在存在审查且 reviewedRevision 可读、最近改动晚于它时给出；
 * - no_review_with_change 在从未审查但已有改动时给出；
 * - evidence_before_change 只在最新证据与最近改动的时间都可解析且证据更早时给出。
 */
function buildFalsification(
  item: ItemRecord,
  criteria: readonly ReviewPacketCriterion[],
  changes: readonly ChangeRecord[],
  latestReview: ReviewRecord | null,
  challengeProjection: ReturnType<typeof buildChallenge>,
): ReviewPacketFalsification[] {
  const evidenceById = new Map(item.evidence.map((evidence) => [evidence.id, evidence]));
  const latestChange = changes[0] ?? null;
  const latestChangeAt = timeOf(latestChange?.recordedAt ?? null);
  const latestChangeRevision = latestChange?.recordedRevision ?? null;
  const latestReviewEventRevision = latestReview?.projectRevision ?? null;

  return criteria
    .filter((criterion) => criterion.required)
    .map((criterion) => {
      const associated = criterion.evidenceIds
        .map((evidenceId) => evidenceById.get(evidenceId))
        .filter((evidence): evidence is Evidence => evidence !== undefined)
        .sort((a, b) => a.id.localeCompare(b.id));

      const hints: ReviewFalsificationHintCode[] = [];
      if (criterion.check === 'none') hints.push('no_check');
      if (criterion.check === 'fail') hints.push('check_failed');
      if (criterion.check === 'stale') hints.push('check_stale');
      if (
        latestChange !== null &&
        latestReview !== null &&
        latestReview.reviewedRevision !== null &&
        latestChange.recordedRevision > latestReview.reviewedRevision
      ) {
        hints.push('change_after_review');
      }
      if (latestChange !== null && latestReview === null) hints.push('no_review_with_change');

      // 最新证据的时间：取可解析的最大值；任一时间不可解析就不比较。
      let newestEvidenceAt: number | null = null;
      for (const evidence of associated) {
        const at = timeOf(evidence.createdAt);
        if (at === null) continue;
        newestEvidenceAt = newestEvidenceAt === null ? at : Math.max(newestEvidenceAt, at);
      }
      if (
        newestEvidenceAt !== null &&
        latestChangeAt !== null &&
        newestEvidenceAt < latestChangeAt
      ) {
        hints.push('evidence_before_change');
      }

      hints.sort(
        (a, b) =>
          REVIEW_FALSIFICATION_HINT_CODES.indexOf(a) - REVIEW_FALSIFICATION_HINT_CODES.indexOf(b),
      );

      return {
        criterionId: criterion.id,
        claim: criterion.description,
        evidence: {
          count: criterion.evidenceIds.length,
          summary: associated.length === 0 ? null : associated.map((entry) => entry.uri).join('、'),
        },
        check: criterion.check,
        latestChangeRevision: latestChange?.recordedRevision ?? null,
        latestReviewRevision: latestReview?.reviewedRevision ?? null,
        hints,
        challenge: challengeSummaryFor(
          challengeProjection,
          criterion.id,
          latestChangeRevision,
          latestReviewEventRevision,
        ),
      };
    });
}

function buildOpenQuestions(
  state: ProjectState,
  item: ItemRecord,
  criteria: readonly ReviewPacketCriterion[],
  checks: readonly ReviewPacketCheck[],
  acceptance: AcceptanceResult,
): ReviewOpenQuestion[] {
  const questions: ReviewOpenQuestion[] = [];
  const descriptionOf = new Map(item.criteria.map((criterion) => [criterion.id, criterion.description]));

  if (!item.criteria.some((criterion) => criterion.required)) {
    questions.push({
      code: 'no_required_criterion',
      criterionId: null,
      message: '没有必要的验收条件：请先补充验收条件',
    });
  }

  for (const criterion of criteria) {
    if (criterion.required && criterion.status !== 'met') {
      questions.push({
        code: 'unmet_required_criterion',
        criterionId: criterion.id,
        message: `必要验收条件未满足：${criterion.description}`,
      });
    }
    if (criterion.status === 'met' && criterion.evidenceIds.length === 0) {
      questions.push({
        code: 'missing_evidence',
        criterionId: criterion.id,
        message: `验收条件已标记满足但没有证据：${criterion.description}`,
      });
    }
  }

  for (const check of checks) {
    if (check.outcome === 'fail') {
      questions.push({
        code: 'check_failed',
        criterionId: check.criterionId,
        message: `检查未通过：${descriptionOf.get(check.criterionId) ?? check.criterionId}`,
      });
    } else if (check.outcome === 'stale') {
      questions.push({
        code: 'check_stale',
        criterionId: check.criterionId,
        message: `检查已过期：${descriptionOf.get(check.criterionId) ?? check.criterionId}`,
      });
    }
  }

  for (const childId of acceptance.incompleteChildren) {
    questions.push({
      code: 'incomplete_child',
      criterionId: null,
      message: `必要子事项未完成：${state.items[childId]?.name ?? childId}`,
    });
  }

  // 验收未通过但上面没有具体条目时，保底保留验收原因，避免「不通过却无问题」。
  if (!acceptance.accepted && questions.length === 0) {
    questions.push({
      code: 'acceptance_incomplete',
      criterionId: null,
      message: `验收未通过：${acceptance.reasons.join('；')}`,
    });
  }

  return sortOpenQuestions(questions);
}

/**
 * 未处置发现：从 finding/v1 投影里取 open 条目，补上读时解析与复核线索。
 *
 * 纯函数、只读：
 * - 已处置（resolved）的发现不出现；
 * - 条件描述、证据 uri、改动 commit 一律读时解析，悬空显示未知（null），不抛错；
 * - 提示只是启发式：改动看「发现之后的 change.recorded」，复核看「来源审查之后的
 *   review.recorded 是否对同一条件给出 pass」，没有后续检查则给 no_recheck；
 * - 固定排序：status 严重度（fail → blocked → concern → pass）→ 来源 revision → findingId。
 */
function buildOpenFindings(
  state: ProjectState,
  item: ItemRecord,
  changes: readonly ChangeRecord[],
  reviews: readonly ReviewRecord[],
): ReviewPacketOpenFinding[] {
  const evidenceUriById = new Map(item.evidence.map((evidence) => [evidence.id, evidence.uri]));
  const commitById = new Map(changes.map((change) => [change.changeId, change.commit]));
  const descriptionById = new Map(
    item.criteria.map((criterion) => [criterion.id, criterion.description]),
  );
  const reviewedRevisionByEvent = new Map(
    reviews.map((review) => [review.eventId, review.reviewedRevision]),
  );
  const currentRevision = state.project.revision;

  const entries = projectFindings(state)
    .filter((finding) => finding.itemId === item.id && finding.status === 'open')
    .map((finding): ReviewPacketOpenFinding => {
      // changes 已按 revision 倒序；只认严格晚于来源审查的改动。
      const changesAfter = changes.filter(
        (change) => change.recordedRevision > finding.recordedRevision,
      );
      const laterStatuses = reviews
        .filter((review) => review.projectRevision > finding.recordedRevision)
        .flatMap((review) =>
          review.findings
            .filter((entry) => entry.criterionId === finding.criterionId)
            .map((entry) => entry.status),
        );

      const hints: ReviewOpenFindingHintCode[] = [
        changesAfter.length === 0 ? 'no_change_since_finding' : 'change_since_finding',
      ];
      if (laterStatuses.includes('pass')) {
        hints.push('reverified_by_later_review');
      } else if (laterStatuses.length === 0) {
        hints.push('no_recheck');
      }
      hints.sort(
        (left, right) =>
          REVIEW_OPEN_FINDING_HINT_CODES.indexOf(left) -
          REVIEW_OPEN_FINDING_HINT_CODES.indexOf(right),
      );

      const evidence =
        finding.evidenceId === null
          ? null
          : {
              id: finding.evidenceId,
              label: evidenceUriById.get(finding.evidenceId) ?? null,
            };
      const change =
        finding.changeId === null
          ? null
          : {
              id: finding.changeId,
              label: commitById.get(finding.changeId) ?? null,
            };

      return {
        findingId: finding.findingId,
        reviewId: finding.reviewId,
        reviewEventId: finding.reviewEventId,
        reviewRevision: finding.recordedRevision,
        reviewedRevision: reviewedRevisionByEvent.get(finding.reviewEventId) ?? null,
        criterionId: finding.criterionId,
        criterionDescription: descriptionById.get(finding.criterionId) ?? null,
        status: finding.findingStatus,
        kind: finding.kind,
        note: finding.note,
        evidence,
        change,
        ageRevisions: Math.max(0, currentRevision - finding.recordedRevision),
        changesSinceFinding: changesAfter.length,
        latestChangeRevision: changesAfter[0]?.recordedRevision ?? null,
        hints,
      };
    });

  return entries.sort(
    (left, right) =>
      REVIEW_OPEN_FINDING_STATUS_SEVERITY.indexOf(left.status) -
        REVIEW_OPEN_FINDING_STATUS_SEVERITY.indexOf(right.status) ||
      left.reviewRevision - right.reviewRevision ||
      (left.findingId < right.findingId ? -1 : left.findingId > right.findingId ? 1 : 0),
  );
}

/**
 * 生成事项审查包。
 *
 * 纯函数、只读：
 * - 事项按 id 解析，不存在 / 已删除直接抛错；
 * - 进度、验收、阻塞、ready 复用 ProjectCalculator，检查复用 projectChecks；
 * - 条件与证据来自当前事项；审查事件只提供结论与当时的条件状态快照，
 *   名称 / 描述一律读时解析，悬空 id 显示为未知，不抛错；
 * - 改动分节只投影该事项的 change.recorded 事实与合计，不改写任何结论；
 * - 可证伪性分节只给必要条件的启发式提示，不是审查结论；
 * - 未处置发现分节只投影 open 发现并给复核线索，已处置的不出现，不是审查结论；
 * - generatedAt 由调用方注入，所有列表固定排序，同一 revision 输出完全一致。
 */
export function buildReviewPacket(
  state: ProjectState,
  itemId: string,
  options: BuildReviewPacketOptions,
): ReviewPacket {
  const item = getItem(state, itemId);
  if (item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${itemId}`, { itemId });
  }

  const sinceRevision = options.sinceRevision;
  if (
    sinceRevision !== undefined &&
    (!Number.isInteger(sinceRevision) ||
      sinceRevision < 0 ||
      sinceRevision > state.project.revision)
  ) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `sinceRevision 必须是 0~${state.project.revision} 之间的整数：${String(sinceRevision)}`,
      { sinceRevision, revision: state.project.revision },
    );
  }

  const calculator = new ProjectCalculator(state);
  const progress = calculator.progress(item.id);
  const acceptance = calculator.acceptance(item.id);
  const blockedBy = calculator.blockedBy(item.id);
  const ready = calculator.isReady(item.id);

  const checks = projectChecks(state, item.id).map(toPacketCheck);
  const checkById = new Map(checks.map((check) => [check.criterionId, check]));

  const criteria: ReviewPacketCriterion[] = item.criteria.map((criterion) => ({
    id: criterion.id,
    description: criterion.description,
    required: criterion.required,
    status: criterion.status,
    evidenceIds: [...criterion.evidenceIds],
    check: checkById.get(criterion.id)?.outcome ?? 'none',
  }));

  const evidence = [...item.evidence]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(toPacketEvidence);

  const allReviews = projectReviews(state).filter((record) => record.itemId === item.id);
  const latest = allReviews[0] ?? null;
  const history =
    sinceRevision === undefined
      ? allReviews
      : allReviews.filter((record) => record.projectRevision > sinceRevision);

  // 改动事实：该事项的全部改动，最新在前；列表限量，统计覆盖全部。
  const itemChanges = changesForItem(state, item.id);
  const changes: ReviewPacketChanges = {
    records: itemChanges.slice(0, REVIEW_CHANGE_LIMIT).map(toPacketChange),
    count: itemChanges.length,
    truncated: itemChanges.length > REVIEW_CHANGE_LIMIT,
    stats: aggregateChangeStats(itemChanges),
  };

  // 未处置发现：只读复核线索；先完整排序，再按上限截断，总数与标记覆盖全部。
  const openFindingEntries = buildOpenFindings(state, item, itemChanges, allReviews);
  const challengeProjection = buildChallenge(state, item.id);

  return {
    schemaVersion: REVIEW_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    item: {
      id: item.id,
      name: item.name,
      goal: item.goal,
      type: item.type,
      status: item.status,
      owner: item.owner,
      parentId: itemParentId(state, item.id),
      isLeaf: childItemIds(state, item.id).length === 0,
    },
    contract: {
      acceptance: {
        accepted: acceptance.accepted,
        unmetRequiredCriteria: [...acceptance.unmetRequiredCriteria],
        incompleteChildren: [...acceptance.incompleteChildren],
        reasons: [...acceptance.reasons],
      },
      progress: {
        value: progress.value,
        accepted: progress.accepted,
        strategyVersion: progress.strategyVersion,
        unknownChildren: [...progress.unknownChildren],
        source: progress.source,
      },
      ready,
      blockedBy: blockedBy.map((reason) => ({ ...reason })),
    },
    criteria,
    evidence,
    checks,
    changes,
    falsification: buildFalsification(
      item,
      criteria,
      itemChanges,
      latest,
      challengeProjection,
    ),
    openQuestions: buildOpenQuestions(state, item, criteria, checks, acceptance),
    openFindings: openFindingEntries.slice(0, REVIEW_OPEN_FINDING_LIMIT),
    openFindingsTotal: openFindingEntries.length,
    openFindingsTruncated: openFindingEntries.length > REVIEW_OPEN_FINDING_LIMIT,
    latest,
    history,
    ...(sinceRevision === undefined ? {} : { sinceRevision }),
  };
}
