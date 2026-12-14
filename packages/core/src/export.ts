import { ProjectCalculator, type DerivedOptions } from './derived.js';
import type {
  DependencyEdge,
  DomainEvent,
  GoalRecord,
  ItemActivityRecord,
  ItemParentLink,
  ItemRecord,
  ProgressRecord,
  ProjectMeta,
  ProjectState,
  ProjectSummary,
  SystemLink,
  SystemRecord,
  SystemRelation,
  VersionExpectationRecord,
  VersionRecord,
} from './types.js';

/** 导出协议版本。v2 按实体拆开，导入时必须校验，避免结构漂移时静默损坏数据。 */
export const EXPORT_SCHEMA_VERSION = 'project-engine/v2';

export interface ProjectExport {
  schemaVersion: typeof EXPORT_SCHEMA_VERSION;
  exportedAt: string;
  project: ProjectMeta;
  /** 事实：实体各自独立；进度等派生字段不写回事实。 */
  items: ItemRecord[];
  systems: SystemRecord[];
  versions: VersionRecord[];
  itemParents: ItemParentLink[];
  dependencies: DependencyEdge[];
  systemLinks: SystemLink[];
  /** 系统之间的平级关系；旧导出可能没有，导入按空处理。 */
  systemRelations?: SystemRelation[];
  goals?: GoalRecord[];
  progressRecords?: ProgressRecord[];
  expectations?: VersionExpectationRecord[];
  itemActivities?: ItemActivityRecord[];
  events: DomainEvent[];
  derived: {
    computedAt: string;
    strategyVersion: string;
    summary: ProjectSummary;
  };
}

export function exportProject(
  state: ProjectState,
  options: DerivedOptions & { computedAt: string },
): ProjectExport {
  const calc = new ProjectCalculator(state, options);
  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    exportedAt: options.computedAt,
    project: { ...state.project },
    items: Object.values(state.items).map((item) => cloneItem(item)).sort(byCreatedAt),
    systems: Object.values(state.systems).map((system) => cloneSystem(system)).sort(byCreatedAt),
    versions: Object.values(state.versions).map((version) => ({ ...version })).sort(byCreatedAt),
    itemParents: state.itemParents.map((link) => ({ ...link })),
    dependencies: state.dependencies.map((edge) => ({ ...edge })),
    systemLinks: state.systemLinks.map((link) => ({ ...link })),
    systemRelations: state.systemRelations.map((relation) => ({ ...relation })),
    goals: Object.values(state.goals).map((goal) => ({ ...goal, itemIds: [...goal.itemIds] })),
    progressRecords: state.progressRecords.map((record) => ({
      ...record,
      goalDeltas: record.goalDeltas.map((delta) => ({ ...delta })),
    })),
    expectations: state.expectations.map((entry) => ({
      ...entry,
      history: entry.history.map((item) => ({ ...item })),
    })),
    itemActivities: state.itemActivities.map((item) => ({ ...item })),
    events: state.events.map((event) => ({ ...event, payload: { ...event.payload } })),
    derived: {
      computedAt: options.computedAt,
      strategyVersion: calc.strategyVersion,
      summary: calc.summary(),
    },
  };
}

function byCreatedAt(a: { createdAt: string }, b: { createdAt: string }): number {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

function cloneItem(item: ItemRecord): ItemRecord {
  return {
    ...item,
    criteria: item.criteria.map((criterion) => ({ ...criterion, evidenceIds: [...criterion.evidenceIds] })),
    evidence: item.evidence.map((evidence) => ({ ...evidence, criterionIds: [...evidence.criterionIds] })),
    constraints: [...item.constraints],
    evaluation: { type: item.evaluation.type, config: { ...item.evaluation.config } },
    metadata: { ...item.metadata },
  };
}

function cloneSystem(system: SystemRecord): SystemRecord {
  return {
    ...system,
    criteria: system.criteria.map((criterion) => ({ ...criterion, evidenceIds: [...criterion.evidenceIds] })),
    evidence: system.evidence.map((evidence) => ({ ...evidence, criterionIds: [...evidence.criterionIds] })),
    metadata: { ...system.metadata },
  };
}
