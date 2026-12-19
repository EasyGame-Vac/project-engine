/**
 * 完成策略 completion-policy/v1：人声明「完成前必须满足什么」，完成时检查，读回差距与关闭路径。
 *
 * 原则：
 * - 策略只来自 completion.policy_recorded 事件，不进入实体表，也不改任何实体字段或状态；
 * - 策略记录在版本上；事项的有效策略 = 所属版本最近一条策略事件（最新完全替换，不合并）；
 * - 首批只有 require_check：复用 projectChecks 的最新检查与时效口径，
 *   要求每条必要验收条件都有新鲜通过的检查；
 * - 只检查确定性事实，不做语义判断；每条未满足都给出可执行的关闭命令；
 * - 默认空策略：没有策略事件时行为与今天完全一致。
 */
import { projectChecks, type CheckOutcome } from './checks.js';
import { DomainError } from './errors.js';
import { entityKind, getItem, getSystem, getVersion, itemParentId } from './graph.js';
import type {
  ActorType,
  CompletionPolicyRecordedPayload,
  CompletionRequirementCode,
  DomainEvent,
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
 * 首批只有 require_check；新增码只能追加。
 */
export const COMPLETION_REQUIREMENT_CODES: readonly CompletionRequirementCode[] = ['require_check'];

/** 每个要求码固定的总体关闭提示。 */
export const COMPLETION_REQUIREMENT_CLOSE_HINTS: Readonly<
  Record<CompletionRequirementCode, string>
> = {
  require_check:
    '为每条必要验收条件补一次新鲜检查：rdhub check <事项> --criterion <条件> -- <命令>',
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

/** 一条未满足的必要条件及关闭命令。 */
export interface CompletionPolicyUnmetEntry {
  /** 被检查的事项 id；版本目标下是子树里的具体事项。 */
  itemId: string;
  itemName: string;
  criterionId: string;
  criterionDescription: string;
  /** 与 projectChecks 同一口径：pass / fail / stale / none。 */
  outcome: CheckOutcome;
  /** 最新检查命令；没有检查时为 null。 */
  command: string | null;
  /** 固定关闭命令：rdhub check <事项> --criterion <条件> -- <命令>。 */
  closeHint: string;
}

/** 单个要求码的完整评估（不截断，供门禁与投影共用）。 */
export interface CompletionRequirementEvaluation {
  code: CompletionRequirementCode;
  satisfied: boolean;
  /** 本次检查的必要条件数。 */
  checked: number;
  /** 未满足条目，按事项 id、条件 id 稳定排序。 */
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
      });
    }
  }
  unmet.sort(
    (left, right) =>
      (left.itemId < right.itemId ? -1 : left.itemId > right.itemId ? 1 : 0) ||
      (left.criterionId < right.criterionId ? -1 : left.criterionId > right.criterionId ? 1 : 0),
  );
  return { code: 'require_check', satisfied: unmet.length === 0, checked, unmet };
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
  const requirements = COMPLETION_REQUIREMENT_CODES.filter((code) =>
    record.requirements.includes(code),
  ).map((code) => {
    // 首批只有 require_check；新增码必须在这里给出确定性评估。
    if (code === 'require_check') return evaluateRequireCheck(state, target);
    throw new DomainError('INVARIANT_VIOLATION', `没有要求码的评估实现：${code}`, { code });
  });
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
