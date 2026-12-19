/**
 * 完成策略 completion-policy/v1：人声明「完成前必须满足什么」，完成时检查，读回差距与关闭路径。
 *
 * 原则：
 * - 策略只来自 completion.policy_recorded 事件，不进入实体表，也不改任何实体字段或状态；
 * - 策略记录在版本上；事项的有效策略 = 所属版本最近一条策略事件（最新完全替换，不合并）；
 * - 每个要求码都复用既有投影（projectChecks、projectReviews、验证台账、反证投影、
 *   openActionableFindings、experience-context、delivery/v1、promise-proof/v1），
 *   这里只翻译「有 / 没有、新 / 旧、通过 / 未通过」；
 * - 版本级要求（体验 / 交付面 / 承诺证明）只约束版本完成，不继承到事项 / 系统；
 * - 只检查确定性事实，不做语义判断；每条未满足都给出可执行的关闭命令；
 * - 未知一律不算满足：unknown / unrecorded / unattempted 都不会通过；
 * - 默认空策略：没有策略事件时行为与今天完全一致。
 */
import { buildChallenge, type ChallengeCriterionStatus } from './challenge.js';
import { projectChecks, type CheckOutcome } from './checks.js';
import {
  buildDeliveryReview,
  type DeliveryEntryCode,
} from './delivery-review.js';
import { DomainError } from './errors.js';
import { buildExperienceContext } from './experience.js';
import { openActionableFindingsFor } from './findings.js';
import { entityKind, getItem, getSystem, getVersion, itemParentId } from './graph.js';
import {
  buildPromiseProof,
  PROMISE_PROOF_GAP_CLOSE_HINTS,
  type PromiseProofGapCode,
} from './promise-proof.js';
import {
  projectReviews,
  type ReviewFindingStatus,
  type ReviewIndependence,
} from './review.js';
import { buildVerification, type VerificationStatus } from './verification.js';
import type {
  ActorType,
  CompletionPolicyRecordedPayload,
  CompletionRequirementCode,
  DomainEvent,
  ExperienceOutcome,
  ProjectState,
} from './types.js';

/** 完成策略投影协议版本；字段一旦发布就向后兼容，只能新增。 */
export const COMPLETION_POLICY_SCHEMA_VERSION = 'completion-policy/v1' as const;

/** completion.policy_recorded 事件类型；与 DomainEventType 保持一致。 */
export const COMPLETION_POLICY_RECORDED_EVENT_TYPE = 'completion.policy_recorded' as const;

/** 策略原因去空白后的长度上限；与其它「原因」字段同口径。 */
export const COMPLETION_POLICY_REASON_MAX_LENGTH = 2000;

/** 单次完成策略允许的要求码数量上限（至少 1 条）。 */
export const COMPLETION_POLICY_REQUIREMENT_LIMIT = 8;

/** 投影 / 错误详情里每条要求最多展示多少条未满足项。 */
export const COMPLETION_POLICY_UNMET_DISPLAY_LIMIT = 20;

/**
 * 固定要求码顺序：展示、事件 payload 与错误详情都按这个顺序，不依赖调用方顺序。
 * 一旦发布只能追加，不能重排或删除。
 */
export const COMPLETION_REQUIREMENT_CODES: readonly CompletionRequirementCode[] = [
  'require_check',
  'require_independent_review',
  'require_verification',
  'require_challenge',
  'require_no_open_findings',
  'require_experience_pass',
  'require_no_blocking_delivery',
  'require_promise_proof_supported',
];

/**
 * 版本级要求码：只约束版本完成，不继承到事项 / 系统完成。
 *
 * 事项的标准不等于版本的标准：事项不需要为版本的体验 / 交付审查 / 承诺证明负责；
 * 版本完成则在 ship 裁决之外再检查这些版本级事实。
 */
export const VERSION_SCOPED_COMPLETION_REQUIREMENT_CODES: readonly CompletionRequirementCode[] =
  [
    'require_experience_pass',
    'require_no_blocking_delivery',
    'require_promise_proof_supported',
  ];

/** 要求码是否只在版本目标上评估。 */
export function isVersionScopedCompletionRequirement(
  code: CompletionRequirementCode,
): boolean {
  return VERSION_SCOPED_COMPLETION_REQUIREMENT_CODES.includes(code);
}

/** 每个要求码固定的现状来源：策略层只翻译既有投影，不复制规则。 */
export type CompletionRequirementSource =
  | 'check'
  | 'review'
  | 'verification'
  | 'challenge'
  | 'finding'
  | 'experience'
  | 'delivery'
  | 'promise';

export const COMPLETION_REQUIREMENT_SOURCES: Readonly<
  Record<CompletionRequirementCode, CompletionRequirementSource>
> = {
  require_check: 'check',
  require_independent_review: 'review',
  require_verification: 'verification',
  require_challenge: 'challenge',
  require_no_open_findings: 'finding',
  require_experience_pass: 'experience',
  require_no_blocking_delivery: 'delivery',
  require_promise_proof_supported: 'promise',
};

/** 每个要求码固定的总体关闭提示。 */
export const COMPLETION_REQUIREMENT_CLOSE_HINTS: Readonly<
  Record<CompletionRequirementCode, string>
> = {
  require_check:
    '为每条必要验收条件补一次新鲜检查：rdhub check <事项> --criterion <条件> -- <命令>',
  require_independent_review:
    '由不同操作者审查并批准：rdhub review record <事项> --verdict approve --reason <原因>',
  require_verification:
    '为每条必要验收条件记录一次新鲜且结论为 survived 的验证：rdhub verify record <事项> --criterion <条件> --method test --outcome survived --attempt <尝试> --reason <原因>',
  require_challenge:
    '为每条必要验收条件记录一次结论为 survived 的反证：rdhub challenge record <事项> --criterion <条件> --method counterexample --outcome survived --attempt <尝试> --reason <原因>',
  require_no_open_findings:
    '处置全部未决发现：rdhub finding resolve <发现 id> --resolution fixed|accepted|deferred|invalid --reason <原因>',
  require_experience_pass:
    '查看版本体验并补齐 pass：rdhub experience <版本>；用同一 scenarioKey 重新记录 pass：rdhub experience propose --from <文件>',
  require_no_blocking_delivery:
    '处理交付审查的 blocking 条目：rdhub delivery <版本>；逐条关闭后重新记录 ship 裁决：rdhub delivery record <版本> ship --reason <原因>',
  require_promise_proof_supported:
    '查看未证明子句并补齐：rdhub proof <版本>；为目标挂载活跃事项并补齐验收证据、检查与审查后重试',
};

/** 要求码是否是已知枚举值；命令层与投影共用同一收口。 */
export function isCompletionRequirementCode(
  value: unknown,
): value is CompletionRequirementCode {
  return (
    typeof value === 'string' &&
    (COMPLETION_REQUIREMENT_CODES as readonly string[]).includes(value)
  );
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function duplicate(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('DUPLICATE', message, details);
}

/**
 * 要求码规范化：必须是已知码、不得重复，输出按固定顺序。
 * 非法输入 fail fast，不静默丢弃。
 */
export function normalizeCompletionRequirements(
  rawValues: readonly string[],
): CompletionRequirementCode[] {
  if (!Array.isArray(rawValues)) {
    throw invalid('requirements 必须是数组', { field: 'requirements' });
  }
  if (rawValues.length < 1 || rawValues.length > COMPLETION_POLICY_REQUIREMENT_LIMIT) {
    throw invalid(
      `requirements 必须是 1–${COMPLETION_POLICY_REQUIREMENT_LIMIT} 条：${rawValues.length}`,
      { count: rawValues.length, limit: COMPLETION_POLICY_REQUIREMENT_LIMIT },
    );
  }
  const seen = new Set<string>();
  for (const [index, raw] of rawValues.entries()) {
    const code = typeof raw === 'string' ? raw.trim() : '';
    if (!isCompletionRequirementCode(code)) {
      throw invalid(
        `requirements[${index}] 不是合法要求码：${String(raw)}（可选 ${COMPLETION_REQUIREMENT_CODES.join(' / ')}）`,
        { index, code: raw, allowed: [...COMPLETION_REQUIREMENT_CODES] },
      );
    }
    if (seen.has(code)) {
      throw duplicate(`requirements 重复：${code}`, { index, code });
    }
    seen.add(code);
  }
  return COMPLETION_REQUIREMENT_CODES.filter((code) => seen.has(code));
}

// ---------------------------------------------------------------------------
// completion-policy/v1：事件投影与有效策略
// ---------------------------------------------------------------------------

/** 一条落库的策略事实：事件 payload + 事件元信息。 */
export interface CompletionPolicyRecord extends CompletionPolicyRecordedPayload {
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

/** 策略来源：当前有效策略来自哪个版本的哪条事件。 */
export interface CompletionPolicySource {
  versionId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
  reason: string;
}

/** 查询目标：版本 / 事项 / 系统。 */
export type CompletionPolicyTargetKind = 'version' | 'item' | 'system';

export interface CompletionPolicyTarget {
  kind: CompletionPolicyTargetKind;
  id: string;
  name: string;
}

/**
 * 未满足条目的现状值：固定枚举的并集。
 *
 * 各来源保留自己的原始状态，不折算成布尔：pass / survived / independent 才是通过；
 * fail / refuted / self / unknown / unrecorded / unattempted / stale 都不算满足。
 */
export type CompletionPolicyOutcome =
  | CheckOutcome
  | ReviewIndependence
  | VerificationStatus
  | ChallengeCriterionStatus
  | ReviewFindingStatus
  | ExperienceOutcome
  | DeliveryEntryCode
  | PromiseProofGapCode
  | 'reject';

/** 一条未满足的必要条件及关闭命令。 */
export interface CompletionPolicyUnmetEntry {
  /** 被检查的事项 id；版本目标下是子树里的具体事项。 */
  itemId: string;
  itemName: string;
  /** 验收条件 id；审查类要求没有条件时为 ''。 */
  criterionId: string;
  criterionDescription: string;
  /** 现状来源的原始状态，不做二次语义判断。 */
  outcome: CompletionPolicyOutcome;
  /** 最新检查命令；没有检查时为 null。 */
  command: string | null;
  /** 固定关闭命令；已带具体事项 / 条件 / 事实 id 时可直接执行。 */
  closeHint: string;
  /** 现状来自哪个既有投影。 */
  source: CompletionRequirementSource;
  /** 相关事实 id（审查 / 验证 / 反证 / 发现）；检查类为 null。 */
  factId: string | null;
  /** 事件里记录的独立性快照；没有独立性字段时为 null。 */
  independence: ReviewIndependence | null;
  /**
   * 独立性来源：固定为 actor_snapshot；null 表示该条目没有独立性概念。
   * 这里只读事件快照，不按当前事件流重算。
   */
  independenceBasis: 'actor_snapshot' | null;
}

/** 单个要求码的完整评估（不截断，供门禁与投影共用）。 */
export interface CompletionRequirementEvaluation {
  code: CompletionRequirementCode;
  /** 该要求码固定的现状来源。 */
  source: CompletionRequirementSource;
  satisfied: boolean;
  /** 本次检查的条目数（条件 / 事项 / 发现，由要求码定义）。 */
  checked: number;
  /** 未满足条目，按事项 id、条件 id、事实 id 稳定排序。 */
  unmet: CompletionPolicyUnmetEntry[];
}

/** 有效策略的完整评估；source 为 null 时 requirements 为空。 */
export interface CompletionPolicyEvaluation {
  target: CompletionPolicyTarget;
  source: CompletionPolicySource | null;
  requirements: CompletionRequirementEvaluation[];
  satisfied: boolean;
}

/** 投影里的单个要求码：评估 + 固定关闭提示 + 展示截断。 */
export interface CompletionPolicyRequirementView {
  code: CompletionRequirementCode;
  source: CompletionRequirementSource;
  satisfied: boolean;
  closeHint: string;
  checked: number;
  unmet: CompletionPolicyUnmetEntry[];
  /** 展示上限之外省略的未满足条数。 */
  omitted: number;
}

/** completion-policy/v1 固定输出。 */
export interface CompletionPolicyProjection {
  schemaVersion: typeof COMPLETION_POLICY_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  target: CompletionPolicyTarget;
  source: CompletionPolicySource | null;
  requirements: CompletionPolicyRequirementView[];
  satisfied: boolean;
  /** 没有策略事件：默认不额外约束。 */
  empty: boolean;
  /** 未满足总数（含展示省略）。 */
  unmetTotal: number;
}

function eventInvalid(event: DomainEvent, message: string): DomainError {
  return new DomainError(
    'INVARIANT_VIOLATION',
    `${event.type} 事件 ${event.eventId} 的 ${message}`,
    { eventId: event.eventId, projectRevision: event.projectRevision },
  );
}

/**
 * 解析单条 completion.policy_recorded。
 *
 * 关键字段损坏时 fail fast（INVARIANT_VIOLATION）：策略是完成门禁，
 * 静默跳过坏事件会让约束悄悄失效。未知要求码同样拒绝，不猜测语义。
 */
export function completionPolicyRecordOfEvent(
  event: DomainEvent,
): CompletionPolicyRecord | null {
  if (event === null || typeof event !== 'object') return null;
  if (event.type !== COMPLETION_POLICY_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw eventInvalid(event, 'payload 必须是对象');
  }
  const versionId =
    typeof payload['versionId'] === 'string' ? payload['versionId'].trim() : '';
  if (versionId.length === 0) {
    throw eventInvalid(event, 'versionId 缺失或为空');
  }
  const rawRequirements = payload['requirements'];
  if (!Array.isArray(rawRequirements)) {
    throw eventInvalid(event, 'requirements 必须是数组');
  }
  if (
    rawRequirements.length < 1 ||
    rawRequirements.length > COMPLETION_POLICY_REQUIREMENT_LIMIT
  ) {
    throw eventInvalid(
      event,
      `requirements 必须是 1–${COMPLETION_POLICY_REQUIREMENT_LIMIT} 条：${rawRequirements.length}`,
    );
  }
  const requirements: CompletionRequirementCode[] = [];
  const seen = new Set<string>();
  for (const raw of rawRequirements) {
    if (!isCompletionRequirementCode(raw)) {
      throw eventInvalid(event, `requirements 含未知要求码：${String(raw)}`);
    }
    if (seen.has(raw)) {
      throw eventInvalid(event, `requirements 重复：${raw}`);
    }
    seen.add(raw);
    requirements.push(raw);
  }
  const reason = typeof payload['reason'] === 'string' ? payload['reason'].trim() : '';
  if (reason.length === 0) {
    throw eventInvalid(event, 'reason 缺失或为空');
  }
  return {
    versionId,
    requirements: COMPLETION_REQUIREMENT_CODES.filter((code) => seen.has(code)),
    reason,
    projectId: event.projectId,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/** 事件先后：先比 revision，再比 eventId，不依赖数组顺序。 */
function isLater(candidate: DomainEvent, current: DomainEvent): boolean {
  if (candidate.projectRevision !== current.projectRevision) {
    return candidate.projectRevision > current.projectRevision;
  }
  return candidate.eventId > current.eventId;
}

/**
 * 某个版本当前有效的策略：最近一条 completion.policy_recorded；没有时为 null。
 * 最新事件完全替换旧策略，不合并要求码。
 */
export function latestCompletionPolicyOfVersion(
  state: ProjectState,
  versionId: string,
): CompletionPolicyRecord | null {
  let latestEvent: DomainEvent | null = null;
  let latestRecord: CompletionPolicyRecord | null = null;
  for (const event of state.events) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    if (event.type !== COMPLETION_POLICY_RECORDED_EVENT_TYPE) continue;
    const record = completionPolicyRecordOfEvent(event);
    if (record === null || record.versionId !== versionId) continue;
    if (latestEvent === null || isLater(event, latestEvent)) {
      latestEvent = event;
      latestRecord = record;
    }
  }
  return latestRecord;
}

/** 事项所属的版本（沿父链向上找第一个版本容器）；不在版本下时为 null。 */
function containingVersionId(state: ProjectState, itemId: string): string | null {
  const seen = new Set<string>([itemId]);
  let cursor = itemParentId(state, itemId);
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    if (state.versions[cursor] !== undefined) return cursor;
    cursor = state.items[cursor] === undefined ? null : itemParentId(state, cursor);
  }
  return null;
}

function targetOf(
  state: ProjectState,
  entityId: string,
): { target: CompletionPolicyTarget; versionId: string | null } {
  const kind = entityKind(state, entityId);
  if (kind === 'version') {
    const version = getVersion(state, entityId);
    if (version.deletedAt !== null) {
      throw new DomainError('NODE_NOT_FOUND', `版本已删除：${entityId}`, { nodeId: entityId });
    }
    return { target: { kind: 'version', id: version.id, name: version.name }, versionId: version.id };
  }
  if (kind === 'item') {
    const item = getItem(state, entityId);
    if (item.deletedAt !== null) {
      throw new DomainError('NODE_NOT_FOUND', `事项已删除：${entityId}`, { nodeId: entityId });
    }
    return {
      target: { kind: 'item', id: item.id, name: item.name },
      versionId: containingVersionId(state, item.id),
    };
  }
  if (kind === 'system') {
    const system = getSystem(state, entityId);
    if (system.deletedAt !== null) {
      throw new DomainError('NODE_NOT_FOUND', `系统已删除：${entityId}`, { nodeId: entityId });
    }
    // 系统是跨版本的组织维度，没有唯一所属版本，因此不继承版本策略。
    return { target: { kind: 'system', id: system.id, name: system.name }, versionId: null };
  }
  throw new DomainError('NODE_NOT_FOUND', `实体不存在：${entityId}`, { nodeId: entityId });
}

/** 固定关闭命令：有历史检查命令时原样重跑，否则留占位符。 */
function closeHintOf(itemId: string, criterionId: string, command: string | null): string {
  return `rdhub check ${itemId} --criterion ${criterionId} -- ${command ?? '<命令>'}`;
}

interface CheckTarget {
  itemId: string;
  itemName: string;
}

/**
 * require_check 的检查范围：
 * - 事项 / 系统：目标自身的必要条件；
 * - 版本：版本没有验收条件，检查版本子树里所有未取消、未删除的事项。
 */
function checkTargets(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CheckTarget[] {
  if (target.kind === 'item' || target.kind === 'system') {
    return [{ itemId: target.id, itemName: target.name }];
  }
  const out: CheckTarget[] = [];
  const stack = [target.id];
  const seen = new Set<string>([target.id]);
  while (stack.length > 0) {
    const parentId = stack.pop()!;
    for (const childId of state.itemParents
      .filter((link) => link.parentId === parentId)
      .map((link) => link.itemId)
      .sort()) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      const child = state.items[childId];
      if (child === undefined || child.deletedAt !== null) continue;
      stack.push(childId);
      if (child.status === 'cancelled') continue;
      out.push({ itemId: child.id, itemName: child.name });
    }
  }
  return out.sort((left, right) =>
    left.itemId < right.itemId ? -1 : left.itemId > right.itemId ? 1 : 0,
  );
}

function criteriaOfTarget(state: ProjectState, targetId: string) {
  const kind = entityKind(state, targetId);
  if (kind === 'item') return getItem(state, targetId).criteria;
  if (kind === 'system') return getSystem(state, targetId).criteria;
  return [];
}

function compareUnmet(left: CompletionPolicyUnmetEntry, right: CompletionPolicyUnmetEntry): number {
  const byItem = left.itemId < right.itemId ? -1 : left.itemId > right.itemId ? 1 : 0;
  if (byItem !== 0) return byItem;
  const byCriterion =
    left.criterionId < right.criterionId ? -1 : left.criterionId > right.criterionId ? 1 : 0;
  if (byCriterion !== 0) return byCriterion;
  const leftFact = left.factId ?? '';
  const rightFact = right.factId ?? '';
  return leftFact < rightFact ? -1 : leftFact > rightFact ? 1 : 0;
}

function evaluateRequireCheck(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CompletionRequirementEvaluation {
  const unmet: CompletionPolicyUnmetEntry[] = [];
  let checked = 0;
  for (const scope of checkTargets(state, target)) {
    const criteria = criteriaOfTarget(state, scope.itemId).filter(
      (criterion) => criterion.required,
    );
    if (criteria.length === 0) continue;
    const checks = new Map(
      projectChecks(state, scope.itemId).map((entry) => [entry.criterionId, entry]),
    );
    for (const criterion of criteria) {
      checked += 1;
      const check = checks.get(criterion.id);
      const outcome: CheckOutcome = check?.outcome ?? 'none';
      if (outcome === 'pass') continue;
      const command = check?.command ?? null;
      unmet.push({
        itemId: scope.itemId,
        itemName: scope.itemName,
        criterionId: criterion.id,
        criterionDescription: criterion.description,
        outcome,
        command,
        closeHint: closeHintOf(scope.itemId, criterion.id, command),
        source: 'check',
        factId: null,
        independence: null,
        independenceBasis: null,
      });
    }
  }
  unmet.sort(compareUnmet);
  return {
    code: 'require_check',
    source: COMPLETION_REQUIREMENT_SOURCES.require_check,
    satisfied: unmet.length === 0,
    checked,
    unmet,
  };
}

/**
 * require_independent_review：每个范围内事项的最新审查必须是 approve，且独立性为 independent。
 *
 * 独立性直接读 review.recorded 事件里的 actor 快照（ReviewRecord.independence），
 * 不按当前事件流重算；快照缺失 / 非法即 unknown，一律不满足。
 */
function evaluateRequireIndependentReview(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CompletionRequirementEvaluation {
  const unmet: CompletionPolicyUnmetEntry[] = [];
  const reviews = projectReviews(state);
  let checked = 0;
  for (const scope of checkTargets(state, target)) {
    if (state.items[scope.itemId] === undefined) continue;
    checked += 1;
    const latest = reviews.find((record) => record.itemId === scope.itemId) ?? null;
    const closeHint =
      `由不同操作者执行 rdhub review record ${scope.itemId} ` +
      '--verdict approve --reason <原因>';
    if (latest === null) {
      unmet.push({
        itemId: scope.itemId,
        itemName: scope.itemName,
        criterionId: '',
        criterionDescription: '尚无审查记录',
        outcome: 'none',
        command: null,
        closeHint,
        source: 'review',
        factId: null,
        independence: null,
        independenceBasis: null,
      });
      continue;
    }
    // 只认事件快照：self / unknown / reject 都不满足；unknown 绝不折算成 independent。
    if (latest.verdict === 'approve' && latest.independence === 'independent') continue;
    const outcome: CompletionPolicyOutcome =
      latest.verdict === 'reject'
        ? 'reject'
        : latest.verdict === 'approve'
          ? latest.independence
          : 'unknown';
    unmet.push({
      itemId: scope.itemId,
      itemName: scope.itemName,
      criterionId: '',
      criterionDescription:
        latest.verdict === null ? '审查结论缺失' : `最新审查结论：${latest.verdict}`,
      outcome,
      command: null,
      closeHint,
      source: 'review',
      factId: latest.reviewId ?? latest.eventId,
      independence: latest.independence,
      independenceBasis: 'actor_snapshot',
    });
  }
  unmet.sort(compareUnmet);
  return {
    code: 'require_independent_review',
    source: COMPLETION_REQUIREMENT_SOURCES.require_independent_review,
    satisfied: unmet.length === 0,
    checked,
    unmet,
  };
}

/**
 * require_verification：每条必要验收条件的最新验证必须是 survived 且未陈旧。
 *
 * 只复用 verification/v1 台账的状态：unattempted / refuted / unknown_outcome /
 * survived_unknown_actor 都不满足（未知操作者不算已知通过）；self_survived 与
 * independently_survived 满足。是否需要独立验证由 require_independent_review 表达。
 */
function evaluateRequireVerification(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CompletionRequirementEvaluation {
  const unmet: CompletionPolicyUnmetEntry[] = [];
  let checked = 0;
  for (const scope of checkTargets(state, target)) {
    const item = state.items[scope.itemId];
    if (item === undefined) continue;
    const criteria = item.criteria.filter((criterion) => criterion.required);
    if (criteria.length === 0) continue;
    const ledger = buildVerification(state, item.id);
    for (const criterion of criteria) {
      checked += 1;
      const entry = ledger.criteria.find((record) => record.criterionId === criterion.id);
      const status: VerificationStatus = entry?.status ?? 'unattempted';
      const latest = entry?.latest ?? null;
      const fresh = latest?.stale !== true;
      const knownSurvived =
        status === 'self_survived' || status === 'independently_survived';
      if (fresh && knownSurvived) continue;
      unmet.push({
        itemId: item.id,
        itemName: item.name,
        criterionId: criterion.id,
        criterionDescription: criterion.description,
        outcome: status,
        command: null,
        closeHint:
          `rdhub verify record ${item.id} --criterion ${criterion.id} ` +
          '--method test --outcome survived --attempt <尝试> --reason <原因>',
        source: 'verification',
        factId: latest?.verificationId ?? null,
        independence: latest?.independence ?? null,
        independenceBasis: latest === null ? null : 'actor_snapshot',
      });
    }
  }
  unmet.sort(compareUnmet);
  return {
    code: 'require_verification',
    source: COMPLETION_REQUIREMENT_SOURCES.require_verification,
    satisfied: unmet.length === 0,
    checked,
    unmet,
  };
}

/**
 * require_challenge：每条必要验收条件的最新反证结论必须是 survived。
 *
 * refuted / unknown / unrecorded 都不满足：反证发现反例或无法判断时，
 * 不能把它当成「已经挑战过所以通过」。
 */
function evaluateRequireChallenge(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CompletionRequirementEvaluation {
  const unmet: CompletionPolicyUnmetEntry[] = [];
  let checked = 0;
  for (const scope of checkTargets(state, target)) {
    const item = state.items[scope.itemId];
    if (item === undefined) continue;
    const criteria = item.criteria.filter((criterion) => criterion.required);
    if (criteria.length === 0) continue;
    const projection = buildChallenge(state, item.id);
    for (const criterion of criteria) {
      checked += 1;
      const coverage = projection.criteria.find((entry) => entry.criterionId === criterion.id);
      const status: ChallengeCriterionStatus = coverage?.status ?? 'unrecorded';
      if (status === 'survived') continue;
      unmet.push({
        itemId: item.id,
        itemName: item.name,
        criterionId: criterion.id,
        criterionDescription: criterion.description,
        outcome: status,
        command: null,
        closeHint:
          `rdhub challenge record ${item.id} --criterion ${criterion.id} ` +
          '--method counterexample --outcome survived --attempt <尝试> --reason <原因>',
        source: 'challenge',
        factId: coverage?.latest?.challengeId ?? null,
        independence: null,
        independenceBasis: null,
      });
    }
  }
  unmet.sort(compareUnmet);
  return {
    code: 'require_challenge',
    source: COMPLETION_REQUIREMENT_SOURCES.require_challenge,
    satisfied: unmet.length === 0,
    checked,
    unmet,
  };
}

/**
 * require_no_open_findings：范围内每个事项都没有需要处置的未决发现。
 *
 * 直接复用 openActionableFindingsFor：已处置或 pass 的发现不进入未满足清单。
 */
function evaluateRequireNoOpenFindings(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CompletionRequirementEvaluation {
  const unmet: CompletionPolicyUnmetEntry[] = [];
  let checked = 0;
  for (const scope of checkTargets(state, target)) {
    if (state.items[scope.itemId] === undefined) continue;
    checked += 1;
    for (const finding of openActionableFindingsFor(state, scope.itemId)) {
      unmet.push({
        itemId: scope.itemId,
        itemName: scope.itemName,
        criterionId: finding.criterionId,
        criterionDescription:
          finding.note.length > 0 ? finding.note : `未决发现：${finding.findingStatus}`,
        outcome: finding.findingStatus,
        command: null,
        closeHint:
          `rdhub finding resolve ${finding.findingId} ` +
          '--resolution fixed|accepted|deferred|invalid --reason <原因>',
        source: 'finding',
        factId: finding.findingId,
        independence: null,
        independenceBasis: null,
      });
    }
  }
  unmet.sort(compareUnmet);
  return {
    code: 'require_no_open_findings',
    source: COMPLETION_REQUIREMENT_SOURCES.require_no_open_findings,
    satisfied: unmet.length === 0,
    checked,
    unmet,
  };
}

/**
 * require_experience_pass（版本级）：每个场景的最新体验观察都必须是 pass 且不陈旧。
 *
 * 直接复用 experience-context/v1：没有观察、fail、unknown 都不算满足；
 * stale 提示里的场景键同样不算满足（版本交付 / 预期已变化，旧观察只代表过去）。
 */
function evaluateRequireExperiencePass(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CompletionRequirementEvaluation {
  const version = getVersion(state, target.id);
  const context = buildExperienceContext(state, version.id, {
    generatedAt: state.project.updatedAt,
  });
  const staleKeys = new Set(
    context.hints
      .filter((hint) => hint.code === 'stale_experience')
      .flatMap((hint) => hint.refs),
  );
  const unmet: CompletionPolicyUnmetEntry[] = [];
  for (const observation of context.observations) {
    const stale = staleKeys.has(observation.scenarioKey);
    if (observation.outcome === 'pass' && !stale) continue;
    unmet.push({
      itemId: version.id,
      itemName: version.name,
      criterionId: observation.scenarioKey,
      criterionDescription: observation.title,
      outcome: stale ? 'stale' : observation.outcome,
      command: null,
      closeHint:
        `rdhub experience ${version.name} 查看场景 ${observation.scenarioKey}；` +
        '修复后用同一 scenarioKey 记录 pass：rdhub experience propose --from <文件>',
      source: 'experience',
      factId: observation.experienceId ?? observation.eventId,
      independence: null,
      independenceBasis: null,
    });
  }
  if (context.observations.length === 0) {
    unmet.push({
      itemId: version.id,
      itemName: version.name,
      criterionId: '',
      criterionDescription: '尚无体验观察',
      outcome: 'none',
      command: null,
      closeHint:
        `rdhub experience ${version.name} 查看体验上下文；` +
        '记录至少一次真实体验：rdhub experience propose --from <文件>',
      source: 'experience',
      factId: null,
      independence: null,
      independenceBasis: null,
    });
  }
  unmet.sort(compareUnmet);
  return {
    code: 'require_experience_pass',
    source: COMPLETION_REQUIREMENT_SOURCES.require_experience_pass,
    satisfied: unmet.length === 0,
    checked: Math.max(context.observations.length, 1),
    unmet,
  };
}

/**
 * require_no_blocking_delivery（版本级）：交付审查不能有 blocking。
 *
 * 直接复用 delivery/v1；内层审查关闭策略条目，避免「策略未满足」把自己算成
 * 交付 blocking 而形成自证循环。这里只做前置检查，不替代 delivery.recorded。
 */
function evaluateRequireNoBlockingDelivery(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CompletionRequirementEvaluation {
  const version = getVersion(state, target.id);
  const review = buildDeliveryReview(state, version.id, {
    generatedAt: state.project.updatedAt,
    completionPolicy: false,
  });
  const unmet: CompletionPolicyUnmetEntry[] = review.blocking.map((entry) => ({
    itemId: version.id,
    itemName: version.name,
    criterionId: '',
    criterionDescription: `${entry.code}：${entry.message}`,
    outcome: entry.code,
    command: null,
    closeHint: entry.closeHint,
    source: 'delivery',
    factId: entry.entityId,
    independence: null,
    independenceBasis: null,
  }));
  unmet.sort(compareUnmet);
  return {
    code: 'require_no_blocking_delivery',
    source: COMPLETION_REQUIREMENT_SOURCES.require_no_blocking_delivery,
    satisfied: unmet.length === 0,
    checked: review.counts.blocking,
    unmet,
  };
}

/**
 * require_promise_proof_supported（版本级）：承诺证明每条子句都 supported。
 *
 * 直接复用 promise-proof/v1：supported 只表示链条没有 gap；任何 gap 或未知
 * 都会让子句不 supported，因此这里不把 warning-only 或 unknown 当成通过。
 */
function evaluateRequirePromiseProofSupported(
  state: ProjectState,
  target: CompletionPolicyTarget,
): CompletionRequirementEvaluation {
  const version = getVersion(state, target.id);
  const proof = buildPromiseProof(state, version.id, {
    generatedAt: state.project.updatedAt,
  });
  const unmet: CompletionPolicyUnmetEntry[] = [];
  for (const clause of proof.clauses) {
    if (clause.supported) continue;
    const gap =
      clause.gaps.find((entry) => entry.severity === 'blocking') ?? clause.gaps[0] ?? null;
    unmet.push({
      itemId: version.id,
      itemName: version.name,
      criterionId: clause.key,
      criterionDescription:
        gap === null ? `未证明（${clause.status}）` : `${gap.code}：${gap.message}`,
      outcome: gap?.code ?? 'unknown',
      command: null,
      closeHint:
        gap === null
          ? `rdhub proof ${version.name} 查看未证明子句；补齐目标 / 活跃事项 / 条件 / 检查 / 审查`
          : PROMISE_PROOF_GAP_CLOSE_HINTS[gap.code],
      source: 'promise',
      factId: gap?.refs[0] ?? clause.key,
      independence: null,
      independenceBasis: null,
    });
  }
  // 子句列表有展示上限：计数里仍有未证明但不在 clauses 里的子句时，显式补一条摘要。
  const visibleUnproven = proof.clauses.filter((clause) => !clause.supported).length;
  if (proof.counts.unprovenClauses > visibleUnproven) {
    unmet.push({
      itemId: version.id,
      itemName: version.name,
      criterionId: '',
      criterionDescription: `另有 ${proof.counts.unprovenClauses - visibleUnproven} 条子句未证明（超出展示上限）`,
      outcome: 'unknown',
      command: null,
      closeHint: `rdhub proof ${version.name} 查看未证明子句；补齐目标 / 活跃事项 / 条件 / 检查 / 审查`,
      source: 'promise',
      factId: null,
      independence: null,
      independenceBasis: null,
    });
  }
  unmet.sort(compareUnmet);
  return {
    code: 'require_promise_proof_supported',
    source: COMPLETION_REQUIREMENT_SOURCES.require_promise_proof_supported,
    satisfied: proof.counts.unprovenClauses === 0,
    checked: proof.counts.clauses,
    unmet,
  };
}

/** 单个要求码的确定性评估；未知码 fail fast，不静默跳过。 */
function evaluateRequirement(
  state: ProjectState,
  target: CompletionPolicyTarget,
  code: CompletionRequirementCode,
): CompletionRequirementEvaluation {
  switch (code) {
    case 'require_check':
      return evaluateRequireCheck(state, target);
    case 'require_independent_review':
      return evaluateRequireIndependentReview(state, target);
    case 'require_verification':
      return evaluateRequireVerification(state, target);
    case 'require_challenge':
      return evaluateRequireChallenge(state, target);
    case 'require_no_open_findings':
      return evaluateRequireNoOpenFindings(state, target);
    case 'require_experience_pass':
      return evaluateRequireExperiencePass(state, target);
    case 'require_no_blocking_delivery':
      return evaluateRequireNoBlockingDelivery(state, target);
    case 'require_promise_proof_supported':
      return evaluateRequirePromiseProofSupported(state, target);
    default: {
      const exhaustive: never = code;
      throw new DomainError('INVARIANT_VIOLATION', `没有要求码的评估实现：${String(exhaustive)}`, {
        code: exhaustive,
      });
    }
  }
}

/**
 * 解析并评估目标实体的有效完成策略。
 *
 * 纯函数、只读：不修改 state、不产生事件、不改 revision。
 * 没有策略时 source 为 null、requirements 为空、satisfied 为 true。
 */
export function evaluateCompletionPolicy(
  state: ProjectState,
  entityId: string,
): CompletionPolicyEvaluation {
  const { target, versionId } = targetOf(state, entityId);
  const record = versionId === null ? null : latestCompletionPolicyOfVersion(state, versionId);
  if (record === null) {
    return { target, source: null, requirements: [], satisfied: true };
  }
  const source: CompletionPolicySource = {
    versionId: record.versionId,
    eventId: record.eventId,
    projectRevision: record.projectRevision,
    recordedAt: record.recordedAt,
    actorId: record.actorId,
    actorType: record.actorType,
    reason: record.reason,
  };
  const requirements = COMPLETION_REQUIREMENT_CODES.filter(
    (code) =>
      record.requirements.includes(code) &&
      // 版本级要求只约束版本完成：事项 / 系统不为版本的体验、交付面或承诺证明负责。
      (target.kind === 'version' || !isVersionScopedCompletionRequirement(code)),
  ).map((code) => evaluateRequirement(state, target, code));
  return {
    target,
    source,
    requirements,
    satisfied: requirements.every((entry) => entry.satisfied),
  };
}

/** 构建 completion-policy/v1 投影：评估结果按展示上限截断，计数保留全量。 */
export function buildCompletionPolicy(
  state: ProjectState,
  entityId: string,
): CompletionPolicyProjection {
  const evaluation = evaluateCompletionPolicy(state, entityId);
  let unmetTotal = 0;
  const requirements = evaluation.requirements.map((entry) => {
    unmetTotal += entry.unmet.length;
    return {
      code: entry.code,
      source: entry.source,
      satisfied: entry.satisfied,
      closeHint: COMPLETION_REQUIREMENT_CLOSE_HINTS[entry.code],
      checked: entry.checked,
      unmet: entry.unmet.slice(0, COMPLETION_POLICY_UNMET_DISPLAY_LIMIT),
      omitted: Math.max(0, entry.unmet.length - COMPLETION_POLICY_UNMET_DISPLAY_LIMIT),
    };
  });
  return {
    schemaVersion: COMPLETION_POLICY_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    target: evaluation.target,
    source: evaluation.source,
    requirements,
    satisfied: evaluation.satisfied,
    empty: evaluation.source === null,
    unmetTotal,
  };
}
