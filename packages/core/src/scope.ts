/**
 * 范围协议 scope/v1：把「读对账事实 → 记录范围决定 → 读回有效范围」串成只读投影。
 *
 * 只读投影 + 事件事实，不新增存储：
 * - 决定只来自 scope.changed 事件，不复制到实体表；
 * - 记录决定只追加事件，不改版本、目标、事项或预期；
 * - 失效决定（目标消失或快照变化）显式展示，绝不静默继承；
 * - 固定字段与排序，不读系统时钟，同一 revision 输出稳定；
 * - 坏 payload 跳过，不伪造默认值。
 */
import {
  buildAlignment,
  type Alignment,
  type AlignmentStaleReason,
  type AlignmentStatus,
} from './alignment.js';
import type {
  ActorType,
  DomainEvent,
  GoalKind,
  LifecycleStatus,
  ProjectState,
  ScopeResolution,
  ScopeTargetKind,
} from './types.js';

/** 范围投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const SCOPE_SCHEMA_VERSION = 'scope/v1' as const;

/** 范围决定文件的协议版本。 */
export const SCOPE_CHANGE_SCHEMA_VERSION = 'scope-change/v1' as const;

/** scope.changed 事件类型；与 DomainEventType 保持一致。 */
export const SCOPE_CHANGED_EVENT_TYPE = 'scope.changed' as const;

/** 目标种类固定顺序。 */
export const SCOPE_TARGET_KINDS: readonly ScopeTargetKind[] = ['clause', 'goal'];

/** 决定结论固定顺序。 */
export const SCOPE_RESOLUTIONS: readonly ScopeResolution[] = [
  'keep',
  'drop',
  'add',
  'defer',
  'replan',
];

/** 决定理由去空白后的长度上限；与对账原因上限（2000）同口径。 */
export const SCOPE_REASON_MAX_LENGTH = 2000;

/** 范围决定文件：`{ targetKind, targetId, targetSnapshot, resolution, reason }`。 */
export interface ScopeChangeFile {
  schemaVersion?: typeof SCOPE_CHANGE_SCHEMA_VERSION;
  versionId?: string;
  targetKind: ScopeTargetKind;
  targetId: string;
  targetSnapshot: string;
  resolution: ScopeResolution;
  reason: string;
}

/** 版本焦点：交付承诺与预期。 */
export interface ScopeVersionFocus {
  id: string;
  name: string;
  status: LifecycleStatus;
  delivery: string;
  expectation: string | null;
}

/** 当前对账摘要；没有对账记录时 alignmentId / recordedAt / actor / promise 为 null。 */
export interface ScopeAlignmentSummary {
  status: AlignmentStatus;
  staleReasons: AlignmentStaleReason[];
  alignmentId: string | null;
  promise: string | null;
  recordedAt: string | null;
  actorId: string | null;
}

/** 一条范围决定：事件 payload + 事件元信息，旧 / 坏 payload 字段为 null。 */
export interface ScopeDecisionRecord {
  decisionId: string | null;
  versionId: string;
  targetKind: ScopeTargetKind;
  targetId: string;
  targetSnapshot: string | null;
  resolution: ScopeResolution | null;
  reason: string | null;
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

/** 决定失效原因：目标已不在当前事实中，或目标快照已变化。 */
export type ScopeDecisionInvalidReason = 'target_missing' | 'snapshot_changed';

/** 投影里的一条决定：valid 为 false 时带失效原因。 */
export interface ScopeDecisionView extends ScopeDecisionRecord {
  valid: boolean;
  invalidReason: ScopeDecisionInvalidReason | null;
}

/** 子句现状：covered 是事实，explained 表示没有被未决决定解释。 */
export interface ScopeClauseView {
  key: string;
  text: string;
  covered: boolean;
  explained: boolean;
  decision: ScopeDecisionView | null;
  invalidDecision: ScopeDecisionView | null;
}

/** 版本目标现状：mapped 是是否被对账引用。 */
export interface ScopeGoalView {
  id: string;
  name: string;
  kind: GoalKind;
  status: LifecycleStatus;
  mapped: boolean;
  explained: boolean;
  decision: ScopeDecisionView | null;
  invalidDecision: ScopeDecisionView | null;
}

/** 未解释漂移：固定顺序先子句（按 key），后目标（按 id）。 */
export type ScopeDriftKind = 'uncovered_clause' | 'unmapped_goal';

export interface ScopeDrift {
  kind: ScopeDriftKind;
  targetKind: ScopeTargetKind;
  targetId: string;
  snapshot: string;
}

export interface ScopeResolutionCounts {
  keep: number;
  drop: number;
  add: number;
  defer: number;
  replan: number;
}

/** 影响计数：事实、已解释 / 未解释与决定数量。 */
export interface ScopeCounts {
  clauses: number;
  covered: number;
  uncovered: number;
  /** uncovered 中被有效决定解释的数量（uncovered = explainedClauses + unexplainedClauses）。 */
  explainedClauses: number;
  unexplainedClauses: number;
  goals: number;
  mappedGoals: number;
  unmappedGoals: number;
  /** unmapped 中被有效决定解释的数量（unmappedGoals = explainedGoals + unexplainedGoals）。 */
  explainedGoals: number;
  unexplainedGoals: number;
  decisions: number;
  invalidDecisions: number;
  drift: number;
  byResolution: ScopeResolutionCounts;
}

/** scope/v1 固定输出。 */
export interface Scope {
  schemaVersion: typeof SCOPE_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: ScopeVersionFocus;
  alignment: ScopeAlignmentSummary;
  clauses: ScopeClauseView[];
  goals: ScopeGoalView[];
  drift: ScopeDrift[];
  decisions: ScopeDecisionView[];
  invalidDecisions: ScopeDecisionView[];
  counts: ScopeCounts;
}

export interface BuildScopeOptions {
  /** 由调用方注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nonEmptyTextOf(value: unknown): string | null {
  const text = textOf(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function isTargetKind(value: unknown): value is ScopeTargetKind {
  return value === 'clause' || value === 'goal';
}

function isResolution(value: unknown): value is ScopeResolution {
  return (
    typeof value === 'string' &&
    (SCOPE_RESOLUTIONS as readonly string[]).includes(value)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * 解析单条 scope.changed；不是该类型或关键字段损坏时返回 null（整条跳过）。
 * 不伪造默认值：decisionId / versionId / targetId / targetSnapshot / resolution / reason 缺一不可。
 */
export function scopeDecisionOfEvent(event: DomainEvent): ScopeDecisionRecord | null {
  if (event.type !== SCOPE_CHANGED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const decisionId = nonEmptyTextOf(payload['decisionId']);
  const versionId = nonEmptyTextOf(payload['versionId']);
  const targetKind = payload['targetKind'];
  const targetId = nonEmptyTextOf(payload['targetId']);
  const targetSnapshot = nonEmptyTextOf(payload['targetSnapshot']);
  const resolution = payload['resolution'];
  const reason = nonEmptyTextOf(payload['reason']);
  if (
    decisionId === null ||
    versionId === null ||
    !isTargetKind(targetKind) ||
    targetId === null ||
    targetSnapshot === null ||
    !isResolution(resolution) ||
    reason === null
  ) {
    return null;
  }
  return {
    decisionId,
    versionId,
    targetKind,
    targetId,
    targetSnapshot,
    resolution,
    reason,
    projectId: event.projectId,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

function decisionKey(record: Pick<ScopeDecisionRecord, 'targetKind' | 'targetId'>): string {
  return `${record.targetKind}\u0000${record.targetId}`;
}

function targetOrder(kind: ScopeTargetKind): number {
  return kind === 'clause' ? 0 : 1;
}

/** 指定版本最新一条按目标分组的决定（每个目标只取事件流里最新一条，不静默回退旧决定）。 */
function latestDecisionsOfVersion(
  state: ProjectState,
  versionId: string,
): ScopeDecisionRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const indexed: Array<{ record: ScopeDecisionRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = scopeDecisionOfEvent(event);
    if (record === null || record.versionId !== versionId) return;
    indexed.push({ record, index });
  });
  indexed.sort(
    (left, right) =>
      right.record.projectRevision - left.record.projectRevision || right.index - left.index,
  );
  const seen = new Set<string>();
  const result: ScopeDecisionRecord[] = [];
  for (const entry of indexed) {
    const key = decisionKey(entry.record);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry.record);
  }
  result.sort(
    (left, right) =>
      targetOrder(left.targetKind) - targetOrder(right.targetKind) ||
      compareText(left.targetId, right.targetId),
  );
  return result;
}

function alignmentSummaryOf(alignment: Alignment): ScopeAlignmentSummary {
  const latest = alignment.latest;
  return {
    status: alignment.status,
    staleReasons: [...alignment.staleReasons],
    alignmentId: latest?.alignmentId ?? null,
    promise: latest?.promise ?? null,
    recordedAt: latest?.recordedAt ?? null,
    actorId: latest?.actorId ?? null,
  };
}

function referencedGoalIdsOf(alignment: Alignment): Set<string> {
  const ids = new Set<string>();
  if (alignment.latest === null) return ids;
  for (const clause of alignment.latest.clauses) {
    for (const goalId of clause.goalIds) ids.add(goalId);
  }
  for (const support of alignment.latest.supportGoals) ids.add(support.goalId);
  return ids;
}

function invalidReasonOf(
  state: ProjectState,
  versionId: string,
  alignment: Alignment,
  record: ScopeDecisionRecord,
): ScopeDecisionInvalidReason | null {
  if (record.targetKind === 'clause') {
    const clause = alignment.latest?.clauses.find((entry) => entry.key === record.targetId);
    if (clause === undefined) return 'target_missing';
    if (clause.text !== record.targetSnapshot) return 'snapshot_changed';
    return null;
  }
  const goal = state.goals?.[record.targetId];
  if (
    goal === undefined ||
    goal.scope !== 'version' ||
    goal.versionId !== versionId ||
    goal.status === 'cancelled'
  ) {
    return 'target_missing';
  }
  if (goal.name !== record.targetSnapshot) return 'snapshot_changed';
  return null;
}

function toDecisionView(
  record: ScopeDecisionRecord,
  invalidReason: ScopeDecisionInvalidReason | null,
): ScopeDecisionView {
  return {
    ...record,
    valid: invalidReason === null,
    invalidReason,
  };
}

/**
 * 构建 scope/v1 范围投影。
 *
 * 纯函数、只读：
 * - 不读写 state、不产生事件、不改 revision、不读系统时钟；
 * - 版本焦点取当前交付与预期，对账摘要取最新 alignment.recorded；
 * - 子句 / 目标现状仍如实展示 covered / mapped；有效决定只标记 explained；
 * - 同一目标只取最新一条决定；失效决定显式列出，绝不静默套用旧决定；
 * - 坏 payload 跳过；所有列表固定排序，同一 revision 输出稳定。
 */
export function buildScope(
  state: ProjectState,
  versionId: string,
  options: BuildScopeOptions,
): Scope {
  const alignment = buildAlignment(state, versionId, { generatedAt: options.generatedAt });
  const versionRecord = state.versions[alignment.version.id];
  if (versionRecord === undefined) {
    throw new Error(`版本记录缺失：${alignment.version.id}`);
  }
  const versionScopeId = versionRecord.id;
  const latest = latestDecisionsOfVersion(state, versionScopeId);
  const latestViews = latest.map((record) =>
    toDecisionView(record, invalidReasonOf(state, versionScopeId, alignment, record)),
  );
  const byTarget = new Map<string, ScopeDecisionView>();
  for (const view of latestViews) byTarget.set(decisionKey(view), view);

  const referenced = referencedGoalIdsOf(alignment);

  const clauses: ScopeClauseView[] = alignment.clauses
    .map((clause) => {
      const decision = byTarget.get(decisionKey({ targetKind: 'clause', targetId: clause.key })) ?? null;
      const validDecision = decision !== null && decision.valid ? decision : null;
      return {
        key: clause.key,
        text: clause.text,
        covered: clause.covered,
        explained: clause.covered || validDecision !== null,
        decision: validDecision,
        invalidDecision: decision !== null && !decision.valid ? decision : null,
      };
    })
    .sort((left, right) => compareText(left.key, right.key));

  const goals: ScopeGoalView[] = Object.values(state.goals ?? {})
    .filter(
      (goal) =>
        goal.scope === 'version' &&
        goal.versionId === versionScopeId &&
        goal.status !== 'cancelled',
    )
    .sort((left, right) => compareText(left.id, right.id))
    .map((goal) => {
      const mapped = referenced.has(goal.id);
      const decision = byTarget.get(decisionKey({ targetKind: 'goal', targetId: goal.id })) ?? null;
      const validDecision = decision !== null && decision.valid ? decision : null;
      return {
        id: goal.id,
        name: goal.name,
        kind: goal.kind,
        status: goal.status,
        mapped,
        explained: mapped || validDecision !== null,
        decision: validDecision,
        invalidDecision: decision !== null && !decision.valid ? decision : null,
      };
    });

  const drift: ScopeDrift[] = [];
  for (const clause of clauses) {
    if (clause.covered || clause.explained) continue;
    drift.push({
      kind: 'uncovered_clause',
      targetKind: 'clause',
      targetId: clause.key,
      snapshot: clause.text,
    });
  }
  for (const goal of goals) {
    if (goal.mapped || goal.explained) continue;
    drift.push({
      kind: 'unmapped_goal',
      targetKind: 'goal',
      targetId: goal.id,
      snapshot: goal.name,
    });
  }

  const decisions = latestViews.filter((view) => view.valid);
  const invalidDecisions = latestViews.filter((view) => !view.valid);
  const byResolution: ScopeResolutionCounts = {
    keep: 0,
    drop: 0,
    add: 0,
    defer: 0,
    replan: 0,
  };
  for (const view of decisions) {
    if (view.resolution !== null) byResolution[view.resolution] += 1;
  }

  const coveredCount = clauses.filter((clause) => clause.covered).length;
  const explainedClauses = clauses.filter((clause) => clause.explained && !clause.covered).length;
  const mappedGoals = goals.filter((goal) => goal.mapped).length;
  const explainedGoals = goals.filter((goal) => goal.explained && !goal.mapped).length;

  return {
    schemaVersion: SCOPE_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    version: {
      id: versionRecord.id,
      name: versionRecord.name,
      status: versionRecord.status,
      delivery: versionRecord.description,
      expectation: alignment.version.expectation,
    },
    alignment: alignmentSummaryOf(alignment),
    clauses,
    goals,
    drift,
    decisions,
    invalidDecisions,
    counts: {
      clauses: clauses.length,
      covered: coveredCount,
      uncovered: clauses.length - coveredCount,
      explainedClauses,
      unexplainedClauses: clauses.length - coveredCount - explainedClauses,
      goals: goals.length,
      mappedGoals,
      unmappedGoals: goals.length - mappedGoals,
      explainedGoals,
      unexplainedGoals: goals.length - mappedGoals - explainedGoals,
      decisions: latestViews.length,
      invalidDecisions: invalidDecisions.length,
      drift: drift.length,
      byResolution,
    },
  };
}

/** 供命令层复用：所有 scope.changed 事件里的合法决定。 */
export function scopeDecisions(state: ProjectState): ScopeDecisionRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const records: ScopeDecisionRecord[] = [];
  for (const event of events) {
    if (event.projectId !== state.project.id) continue;
    const record = scopeDecisionOfEvent(event);
    if (record !== null) records.push(record);
  }
  return records;
}


