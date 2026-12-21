import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { childItemIds, versionItemIds } from './graph.js';
import type {
  ActorType,
  DomainEvent,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
  RiskSeverity,
  RiskView,
} from './types.js';
import { RISK_ITEM_TYPE } from './types.js';

/**
 * 汇报快照协议版本。
 *
 * 快照一旦留档就必须向后兼容：只能新增字段，不能删除或改变既有字段语义；
 * 只有破坏性变更才升级版本号。周期边界统一使用 revision，不使用日期，避免把汇报做成排期。
 */
export const REPORT_SCHEMA_VERSION = 'report/v1' as const;

/** report.recorded 事件类型；与 DomainEventType 保持一致。 */
export const REPORT_RECORDED_EVENT_TYPE = 'report.recorded' as const;

/** 汇报标签上限：去空白后 1–80 字。 */
export const REPORT_LABEL_MAX_LENGTH = 80;

/** 汇报原因上限：与其它 reason 同口径，去空白后 1–2000 字。 */
export const REPORT_REASON_MAX_LENGTH = 2000;

/** 严重缺陷的既有约定：缺陷事项 metadata.severity === '严重'。 */
export const SEVERE_DEFECT_ITEM_TYPE = 'defect';
export const SEVERE_DEFECT_SEVERITY = '严重';

/** 汇报周期：左开右闭的 revision 区间，(fromRevision, toRevision]。 */
export interface ReportRevisionRange {
  fromRevision: number;
  toRevision: number;
}

/** 汇报范围：null 表示整个项目，否则限定到某个版本的子树。 */
export interface ReportScope {
  versionId: string | null;
}

export interface ReportItemRef {
  id: string;
  name: string;
  type: string;
  status: LifecycleStatus;
  owner: string | null;
  weight: number;
  sortOrder: number;
  /** 来自 ProjectCalculator，未知显式为 null，不按 0 兜底。 */
  progress: number | null;
  /** 是否存在未完成前置；与 ProjectCalculator.blockedBy 同一口径。 */
  blocked: boolean;
  completedAt: string | null;
}

/** 风险单独成节，字段来自 ProjectCalculator 的 RiskView，避免两套校验口径。 */
export interface ReportRiskRef {
  id: string;
  name: string;
  goal: string;
  status: LifecycleStatus;
  severity: RiskSeverity | null;
  owner: string | null;
  mitigation: string | null;
  evidenceCount: number;
}

export interface ReportDefectRef extends ReportItemRef {
  severity: string;
}

/** 这些计数彼此独立，允许重叠（例如进行中的事项也可能被阻塞或进度未知）。 */
export interface ReportCounts {
  completed: number;
  inProgress: number;
  blocked: number;
  unknown: number;
  openRisks: number;
  severeDefects: number;
}

export type ReportCountKey = keyof ReportCounts;
export type ReportCountDelta = Record<ReportCountKey, number>;

export interface ReportSnapshot {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  /** 生成时间由调用方注入；缺省退回项目最近更新时间，保证纯函数不读系统时钟。 */
  generatedAt: string;
  projectId: string;
  projectName: string;
  /** 生成时的项目 revision，等于 period.toRevision。 */
  revision: number;
  period: ReportRevisionRange;
  scope: ReportScope;
  progress: {
    value: number | null;
    strategyVersion: string;
  };
  counts: ReportCounts;
  completed: ReportItemRef[];
  inProgress: ReportItemRef[];
  blocked: ReportItemRef[];
  unknown: ReportItemRef[];
  openRisks: ReportRiskRef[];
  severeDefects: ReportDefectRef[];
  qualityGate: {
    passed: boolean;
    openSevereDefectCount: number;
  };
}

/** 集合差异按 id 判断，保持各自快照中的稳定顺序。 */
export interface ReportSetDiff<T> {
  added: T[];
  removed: T[];
}

export interface ReportDiff {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  projectId: string;
  scope: ReportScope;
  /** 对比周期：(before.revision, after.revision]。 */
  period: ReportRevisionRange;
  progress: {
    before: number | null;
    after: number | null;
    /** 任一端未知时为 null，不把未知当成 0。 */
    delta: number | null;
  };
  counts: {
    before: ReportCounts;
    after: ReportCounts;
    delta: ReportCountDelta;
  };
  completed: ReportSetDiff<ReportItemRef>;
  inProgress: ReportSetDiff<ReportItemRef>;
  blocked: ReportSetDiff<ReportItemRef>;
  unknown: ReportSetDiff<ReportItemRef>;
  openRisks: ReportSetDiff<ReportRiskRef>;
  severeDefects: ReportSetDiff<ReportDefectRef>;
  qualityGate: {
    before: boolean;
    after: boolean;
    changed: boolean;
  };
  changed: boolean;
}

export interface BuildReportSnapshotOptions {
  /** 限定版本范围；缺省为整个项目。 */
  versionId?: string | null;
  /** 周期起点 revision，默认 0，不能大于当前 revision。 */
  fromRevision?: number;
  /** 生成时间；缺省使用 state.project.updatedAt，调用方有固定时钟时应显式传入。 */
  generatedAt?: string;
  /** 与 ProjectCalculator 相同的派生策略，保证汇报口径一致。 */
  derived?: DerivedOptions;
}

/**
 * 从事实与派生结果生成可留档的汇报快照。
 *
 * - 完成 / 进行中 / 阻塞 / 未知只统计交付事项的叶子，风险、缺陷、缺陷库单独成节；
 * - 每个事项的进度与阻塞都直接调用 ProjectCalculator，不在汇报层重写规则；
 * - 所有列表按稳定规则排序，相同 state + 参数生成的结构完全一致。
 */
export function buildReportSnapshot(
  state: ProjectState,
  options: BuildReportSnapshotOptions = {},
): ReportSnapshot {
  const revision = state.project.revision;
  const fromRevision = options.fromRevision ?? 0;
  if (!Number.isInteger(fromRevision) || fromRevision < 0) {
    throw new DomainError('INVALID_ARGUMENT', '汇报周期起点必须是非负整数 revision', {
      fromRevision,
    });
  }
  if (fromRevision > revision) {
    throw new DomainError('INVALID_ARGUMENT', '汇报周期起点不能大于当前 revision', {
      fromRevision,
      revision,
    });
  }

  const versionId = options.versionId ?? null;
  const scope: ReportScope = { versionId };
  const scopedItems = collectScopedItems(state, versionId);
  const scopeIds = new Set(scopedItems.map((item) => item.id));
  const calculator = new ProjectCalculator(state, options.derived);
  const itemRefs = new Map<string, ReportItemRef>();
  const refOf = (item: ItemRecord): ReportItemRef => {
    const cached = itemRefs.get(item.id);
    if (cached) return cached;
    const ref: ReportItemRef = {
      id: item.id,
      name: item.name,
      type: item.type,
      status: item.status,
      owner: item.owner,
      weight: item.weight,
      sortOrder: item.sortOrder,
      progress: calculator.progress(item.id).value,
      blocked: calculator.blockedBy(item.id).length > 0,
      completedAt: item.completedAt,
    };
    itemRefs.set(item.id, ref);
    return ref;
  };

  const workLeaves = scopedItems.filter(
    (item) => isDeliveryItem(item) && childItemIds(state, item.id).length === 0,
  );
  const completed = workLeaves
    .filter((item) => item.status === 'completed')
    .map(refOf)
    .sort(byCompletedAt);
  const inProgress = workLeaves
    .filter((item) => item.status === 'in_progress')
    .map(refOf)
    .sort(bySortOrder);
  const blocked = workLeaves
    .filter((item) => refOf(item).blocked)
    .map(refOf)
    .sort(bySortOrder);
  const unknown = workLeaves
    .filter((item) => item.status !== 'cancelled' && refOf(item).progress === null)
    .map(refOf)
    .sort(bySortOrder);

  const openRisks = calculator
    .risks()
    .filter((risk) => risk.open && scopeIds.has(risk.id))
    .map(toRiskRef);

  const severeDefects = scopedItems
    .filter((item) => isOpenSevereDefect(item))
    .map((item) => {
      const ref = refOf(item);
      return {
        ...ref,
        severity: SEVERE_DEFECT_SEVERITY,
      };
    })
    .sort(bySortOrder);

  const progress = calculator.progress(versionId ?? state.project.rootId);
  const counts: ReportCounts = {
    completed: completed.length,
    inProgress: inProgress.length,
    blocked: blocked.length,
    unknown: unknown.length,
    openRisks: openRisks.length,
    severeDefects: severeDefects.length,
  };

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: options.generatedAt ?? state.project.updatedAt,
    projectId: state.project.id,
    projectName: state.project.name,
    revision,
    period: { fromRevision, toRevision: revision },
    scope,
    progress: {
      value: progress.value,
      strategyVersion: progress.strategyVersion,
    },
    counts,
    completed,
    inProgress,
    blocked,
    unknown,
    openRisks,
    severeDefects,
    qualityGate: {
      passed: severeDefects.length === 0,
      openSevereDefectCount: severeDefects.length,
    },
  };
}

/**
 * 对比两次汇报快照。周期完全由 revision 推导：before.revision → after.revision。
 * 项目、范围、协议版本不一致或时间倒流时直接抛错，不做静默兜底。
 */
export function diffReportSnapshots(
  before: ReportSnapshot,
  after: ReportSnapshot,
): ReportDiff {
  assertSchemaVersion(before.schemaVersion);
  assertSchemaVersion(after.schemaVersion);
  if (before.projectId !== after.projectId) {
    throw new DomainError('PROJECT_MISMATCH', '不能对比不同项目的汇报快照', {
      before: before.projectId,
      after: after.projectId,
    });
  }
  if (before.scope.versionId !== after.scope.versionId) {
    throw new DomainError('INVALID_ARGUMENT', '不能对比不同范围的汇报快照', {
      before: before.scope.versionId,
      after: after.scope.versionId,
    });
  }
  if (after.revision < before.revision) {
    throw new DomainError('INVALID_ARGUMENT', '汇报周期不能倒退：after.revision 小于 before.revision', {
      beforeRevision: before.revision,
      afterRevision: after.revision,
    });
  }

  const countsDelta = deltaCounts(before.counts, after.counts);
  const completed = diffById(before.completed, after.completed);
  const inProgress = diffById(before.inProgress, after.inProgress);
  const blocked = diffById(before.blocked, after.blocked);
  const unknown = diffById(before.unknown, after.unknown);
  const openRisks = diffById(before.openRisks, after.openRisks);
  const severeDefects = diffById(before.severeDefects, after.severeDefects);
  const progressDelta =
    before.progress.value === null || after.progress.value === null
      ? null
      : after.progress.value - before.progress.value;
  const qualityGateChanged = before.qualityGate.passed !== after.qualityGate.passed;

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    projectId: before.projectId,
    scope: before.scope,
    period: { fromRevision: before.revision, toRevision: after.revision },
    progress: {
      before: before.progress.value,
      after: after.progress.value,
      delta: progressDelta,
    },
    counts: {
      before: before.counts,
      after: after.counts,
      delta: countsDelta,
    },
    completed,
    inProgress,
    blocked,
    unknown,
    openRisks,
    severeDefects,
    qualityGate: {
      before: before.qualityGate.passed,
      after: after.qualityGate.passed,
      changed: qualityGateChanged,
    },
    changed:
      before.progress.value !== after.progress.value ||
      qualityGateChanged ||
      Object.values(countsDelta).some((value) => value !== 0) ||
      hasChanges(completed) ||
      hasChanges(inProgress) ||
      hasChanges(blocked) ||
      hasChanges(unknown) ||
      hasChanges(openRisks) ||
      hasChanges(severeDefects),
  };
}

/**
 * 一条已留档的汇报：report.recorded 事件里的快照原文 + 事件元信息。
 *
 * snapshot 在记录时冻结；读回只返回历史，不按当前项目重算。
 */
export interface ReportCheckpoint {
  reportId: string;
  label: string;
  /** null 表示项目级快照。 */
  versionId: string | null;
  snapshot: ReportSnapshot;
  projectId: string;
  eventId: string;
  /** 记录该快照的事件 revision（快照自身的 revision 是记录前的项目 revision）。 */
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
  reason: string | null;
}

const REPORT_COUNT_KEYS: readonly ReportCountKey[] = [
  'completed',
  'inProgress',
  'blocked',
  'unknown',
  'openRisks',
  'severeDefects',
];

const REPORT_LIST_KEYS = [
  'completed',
  'inProgress',
  'blocked',
  'unknown',
  'openRisks',
  'severeDefects',
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkpointInvalid(event: DomainEvent, message: string): DomainError {
  return new DomainError(
    'INVARIANT_VIOLATION',
    `${REPORT_RECORDED_EVENT_TYPE} 事件 ${event.eventId} 的 ${message}`,
    { eventId: event.eventId, projectRevision: event.projectRevision },
  );
}

/**
 * 校验 report.recorded 里的 snapshot 仍是 report/v1 的完整形状。
 *
 * 快照是历史事实：字段缺失或协议未知时 fail fast，不按当前项目补算，
 * 也不静默截断。只校验协议字段，不重新计算任何值。
 */
function assertSnapshotOfEvent(event: DomainEvent, value: unknown): ReportSnapshot {
  if (!isPlainRecord(value)) throw checkpointInvalid(event, 'snapshot 必须是对象');
  if (value['schemaVersion'] !== REPORT_SCHEMA_VERSION) {
    throw checkpointInvalid(
      event,
      `snapshot.schemaVersion 不受支持：${String(value['schemaVersion'])}`,
    );
  }
  const projectId = value['projectId'];
  if (typeof projectId !== 'string' || projectId.length === 0) {
    throw checkpointInvalid(event, 'snapshot.projectId 缺失或为空');
  }
  if (typeof value['projectName'] !== 'string') {
    throw checkpointInvalid(event, 'snapshot.projectName 必须是字符串');
  }
  const generatedAt = value['generatedAt'];
  if (typeof generatedAt !== 'string' || generatedAt.trim().length === 0) {
    throw checkpointInvalid(event, 'snapshot.generatedAt 缺失或为空');
  }
  const revision = value['revision'];
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) {
    throw checkpointInvalid(event, `snapshot.revision 必须是非负整数：${String(revision)}`);
  }
  const period = value['period'];
  if (
    !isPlainRecord(period) ||
    typeof period['fromRevision'] !== 'number' ||
    !Number.isInteger(period['fromRevision']) ||
    period['fromRevision'] < 0 ||
    period['fromRevision'] > revision ||
    period['toRevision'] !== revision
  ) {
    throw checkpointInvalid(event, 'snapshot.period 必须是 (fromRevision, revision] 的 revision 区间');
  }
  const scope = value['scope'];
  if (
    !isPlainRecord(scope) ||
    (scope['versionId'] !== null &&
      (typeof scope['versionId'] !== 'string' || scope['versionId'].length === 0))
  ) {
    throw checkpointInvalid(event, 'snapshot.scope.versionId 必须是 null 或非空字符串');
  }
  const progress = value['progress'];
  if (
    !isPlainRecord(progress) ||
    (progress['value'] !== null && typeof progress['value'] !== 'number') ||
    typeof progress['strategyVersion'] !== 'string'
  ) {
    throw checkpointInvalid(event, 'snapshot.progress 必须是 { value: number|null, strategyVersion: string }');
  }
  const counts = value['counts'];
  if (!isPlainRecord(counts)) throw checkpointInvalid(event, 'snapshot.counts 必须是对象');
  for (const key of REPORT_COUNT_KEYS) {
    const count = counts[key];
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw checkpointInvalid(event, `snapshot.counts.${key} 必须是非负整数：${String(count)}`);
    }
  }
  for (const key of REPORT_LIST_KEYS) {
    if (!Array.isArray(value[key])) {
      throw checkpointInvalid(event, `snapshot.${key} 必须是数组`);
    }
  }
  const qualityGate = value['qualityGate'];
  if (
    !isPlainRecord(qualityGate) ||
    typeof qualityGate['passed'] !== 'boolean' ||
    typeof qualityGate['openSevereDefectCount'] !== 'number'
  ) {
    throw checkpointInvalid(event, 'snapshot.qualityGate 必须是 { passed: boolean, openSevereDefectCount: number }');
  }
  return value as unknown as ReportSnapshot;
}

/**
 * 解析单条 report.recorded。
 *
 * payload 固定为 { reportId, label, versionId, snapshot }，不接受客户端提交快照；
 * 关键字段损坏时 fail fast（INVARIANT_VIOLATION），避免坏历史被当成锚点。
 */
export function reportCheckpointOfEvent(event: DomainEvent): ReportCheckpoint | null {
  if (event === null || typeof event !== 'object') return null;
  if (event.type !== REPORT_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload;
  if (!isPlainRecord(payload)) throw checkpointInvalid(event, 'payload 必须是对象');
  const reportId = typeof payload['reportId'] === 'string' ? payload['reportId'].trim() : '';
  if (reportId.length === 0) throw checkpointInvalid(event, 'reportId 缺失或为空');
  const label = typeof payload['label'] === 'string' ? payload['label'].trim() : '';
  if (label.length === 0 || label.length > REPORT_LABEL_MAX_LENGTH) {
    throw checkpointInvalid(
      event,
      `label 去空白后必须是 1–${REPORT_LABEL_MAX_LENGTH} 字：${label.length}`,
    );
  }
  const rawVersionId = payload['versionId'];
  let versionId: string | null;
  if (rawVersionId === null || rawVersionId === undefined) {
    versionId = null;
  } else if (typeof rawVersionId === 'string' && rawVersionId.trim().length > 0) {
    versionId = rawVersionId.trim();
  } else {
    throw checkpointInvalid(event, 'versionId 必须是 null 或非空字符串');
  }
  const snapshot = assertSnapshotOfEvent(event, payload['snapshot']);
  if (snapshot.projectId !== event.projectId) {
    throw checkpointInvalid(
      event,
      `snapshot.projectId 与事件项目不一致：${snapshot.projectId} != ${event.projectId}`,
    );
  }
  if (snapshot.scope.versionId !== versionId) {
    throw checkpointInvalid(
      event,
      `versionId 与 snapshot.scope.versionId 不一致：${String(versionId)} != ${String(snapshot.scope.versionId)}`,
    );
  }
  return {
    reportId,
    label,
    versionId,
    snapshot,
    projectId: event.projectId,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
    reason: event.reason,
  };
}

/** 全部汇报快照，按 revision（再按 eventId）升序；读回历史，不重算。 */
export function projectReportCheckpoints(state: ProjectState): ReportCheckpoint[] {
  const checkpoints: ReportCheckpoint[] = [];
  for (const event of state.events) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    const checkpoint = reportCheckpointOfEvent(event);
    if (checkpoint !== null) checkpoints.push(checkpoint);
  }
  return checkpoints.sort(
    (a, b) =>
      a.projectRevision - b.projectRevision ||
      (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0),
  );
}

/**
 * 同范围最近一次汇报快照：versionId 给出时只取该版本，否则只取项目级。
 * 不同范围绝不混用；没有时返回 null。
 */
export function latestReportCheckpoint(
  state: ProjectState,
  versionId?: string | null,
): ReportCheckpoint | null {
  const scope = versionId === undefined || versionId === null ? null : versionId.trim();
  if (scope !== null && scope.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', 'versionId 不能为空字符串', { versionId });
  }
  let latest: ReportCheckpoint | null = null;
  for (const checkpoint of projectReportCheckpoints(state)) {
    if (checkpoint.versionId !== scope) continue;
    latest = checkpoint;
  }
  return latest;
}

function collectScopedItems(state: ProjectState, versionId: string | null): ItemRecord[] {
  const ids = new Set<string>();
  if (versionId === null) {
    for (const item of Object.values(state.items)) {
      if (item.deletedAt === null) ids.add(item.id);
    }
  } else {
    const version = state.versions[versionId];
    if (!version || version.deletedAt !== null) {
      throw new DomainError('INVALID_ARGUMENT', `汇报范围版本不存在：${versionId}`, { versionId });
    }
    const stack = [...versionItemIds(state, versionId)].reverse();
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === undefined) break;
      if (ids.has(next)) continue;
      const item = state.items[next];
      if (!item || item.deletedAt !== null) continue;
      ids.add(next);
      stack.push(...childItemIds(state, next).reverse());
    }
  }
  return [...ids]
    .map((id) => state.items[id])
    .filter((item): item is ItemRecord => item !== undefined && item.deletedAt === null);
}

/** 交付统计排除风险、缺陷与缺陷库；它们各自单独成节。 */
function isDeliveryItem(item: ItemRecord): boolean {
  return item.type !== RISK_ITEM_TYPE && item.type !== 'defect' && item.type !== 'defect_group';
}

function isOpenSevereDefect(item: ItemRecord): boolean {
  return (
    item.type === SEVERE_DEFECT_ITEM_TYPE &&
    item.metadata['severity'] === SEVERE_DEFECT_SEVERITY &&
    item.status !== 'completed' &&
    item.status !== 'cancelled'
  );
}

function toRiskRef(risk: RiskView): ReportRiskRef {
  return {
    id: risk.id,
    name: risk.name,
    goal: risk.goal,
    status: risk.status,
    severity: risk.severity,
    owner: risk.owner,
    mitigation: risk.mitigation,
    evidenceCount: risk.evidenceCount,
  };
}

function bySortOrder(a: ReportItemRef, b: ReportItemRef): number {
  return a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
}

function byCompletedAt(a: ReportItemRef, b: ReportItemRef): number {
  return (
    (b.completedAt ?? '').localeCompare(a.completedAt ?? '') ||
    a.sortOrder - b.sortOrder ||
    a.id.localeCompare(b.id)
  );
}

function assertSchemaVersion(schemaVersion: string): void {
  if (schemaVersion !== REPORT_SCHEMA_VERSION) {
    throw new DomainError('INVALID_ARGUMENT', `不支持的汇报快照协议版本：${schemaVersion}`, {
      schemaVersion,
      supported: REPORT_SCHEMA_VERSION,
    });
  }
}

function diffById<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
): ReportSetDiff<T> {
  const beforeIds = new Set(before.map((entry) => entry.id));
  const afterIds = new Set(after.map((entry) => entry.id));
  return {
    added: after.filter((entry) => !beforeIds.has(entry.id)),
    removed: before.filter((entry) => !afterIds.has(entry.id)),
  };
}

function hasChanges<T>(diff: ReportSetDiff<T>): boolean {
  return diff.added.length > 0 || diff.removed.length > 0;
}

function deltaCounts(before: ReportCounts, after: ReportCounts): ReportCountDelta {
  return {
    completed: after.completed - before.completed,
    inProgress: after.inProgress - before.inProgress,
    blocked: after.blocked - before.blocked,
    unknown: after.unknown - before.unknown,
    openRisks: after.openRisks - before.openRisks,
    severeDefects: after.severeDefects - before.severeDefects,
  };
}
