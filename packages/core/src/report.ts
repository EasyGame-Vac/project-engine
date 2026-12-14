import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { childItemIds, versionItemIds } from './graph.js';
import type {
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
