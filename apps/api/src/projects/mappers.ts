import type {
  Criterion,
  DependencyEdge,
  DomainEvent,
  Evidence,
  ExpectationEntry,
  GoalDelta,
  GoalRecord,
  ItemActivityRecord,
  ItemParentLink,
  ItemRecord,
  LifecycleStatus,
  ProgressRecord,
  ProjectState,
  SystemLink,
  SystemRecord,
  SystemRelation,
  VersionExpectationRecord,
  VersionRecord,
} from '@project-engine/core';
import type { Prisma } from '../generated/prisma/client.js';

export type ItemRow = Prisma.ItemGetPayload<Record<string, never>>;
export type SystemRow = Prisma.SystemGetPayload<Record<string, never>>;
export type VersionRow = Prisma.VersionGetPayload<Record<string, never>>;
export type ItemParentRow = Prisma.ItemParentGetPayload<Record<string, never>>;
export type CriterionRow = Prisma.CriterionGetPayload<Record<string, never>>;
export type EvidenceRow = Prisma.EvidenceGetPayload<{ include: { criterionLinks: true } }>;
export type ProjectRow = Prisma.ProjectGetPayload<Record<string, never>>;
export type DependencyRow = Prisma.DependencyGetPayload<Record<string, never>>;
export type SystemLinkRow = Prisma.SystemLinkGetPayload<Record<string, never>>;
export type SystemRelationRow = Prisma.SystemRelationGetPayload<Record<string, never>>;
export type EventRow = Prisma.EventGetPayload<Record<string, never>>;
export type GoalRow = Prisma.GoalGetPayload<Record<string, never>>;
export type ProgressRecordRow = Prisma.ProgressRecordGetPayload<Record<string, never>>;
export type VersionExpectationRow = Prisma.VersionExpectationGetPayload<Record<string, never>>;
export type ItemActivityRow = Prisma.ItemActivityGetPayload<Record<string, never>>;
export type ExpectationEntryRow = Prisma.ExpectationEntryGetPayload<Record<string, never>>;
export type GoalItemRow = Prisma.GoalItemGetPayload<Record<string, never>>;
export type GoalDeltaRow = Prisma.GoalDeltaGetPayload<Record<string, never>>;

function asObject(value: Prisma.JsonValue | null): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function asStringArray(value: Prisma.JsonValue | null): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

/** 按 nodeId 分组后还原双向关联：evidence.criterionIds ↔ criterion.evidenceIds。 */
export function criteriaAndEvidenceOf(
  nodeId: string,
  criterionRows: readonly CriterionRow[],
  evidenceRows: readonly EvidenceRow[],
): { criteria: Criterion[]; evidence: Evidence[] } {
  const mine = evidenceRows.filter((row) => row.nodeId === nodeId);
  const evidence: Evidence[] = mine
    .map((row) => ({
      id: row.id,
      criterionIds: row.criterionLinks.map((link) => link.criterionId),
      uri: row.uri,
      description: row.description,
      createdAt: row.createdAt,
    }))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const criteria: Criterion[] = criterionRows
    .filter((row) => row.nodeId === nodeId)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .map((row) => ({
      id: row.id,
      description: row.description,
      required: row.isRequired,
      status: row.status as Criterion['status'],
      evidenceIds: evidence
        .filter((entry) => entry.criterionIds.includes(row.id))
        .map((entry) => entry.id),
    }));
  return { criteria, evidence };
}

export function toItemRecord(
  row: ItemRow,
  criterionRows: readonly CriterionRow[],
  evidenceRows: readonly EvidenceRow[],
): ItemRecord {
  const { criteria, evidence } = criteriaAndEvidenceOf(row.id, criterionRows, evidenceRows);
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    goal: row.goal,
    type: row.type,
    status: row.status as LifecycleStatus,
    weight: row.weight,
    sortOrder: row.sortOrder,
    criteria,
    evidence,
    constraints: asStringArray(row.constraints),
    evaluation: {
      type: row.evaluationType as ItemRecord['evaluation']['type'],
      config: asObject(row.evaluationConfig),
    },
    metadata: asObject(row.metadata),
    measuredProgress: row.measuredProgress,
    owner: row.owner,
    plannedStart: row.plannedStart,
    plannedEnd: row.plannedEnd,
    version: row.version,
    reopenedCount: row.reopenedCount,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function toSystemRecord(
  row: SystemRow,
  criterionRows: readonly CriterionRow[],
  evidenceRows: readonly EvidenceRow[],
): SystemRecord {
  const { criteria, evidence } = criteriaAndEvidenceOf(row.id, criterionRows, evidenceRows);
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    description: row.description,
    status: row.status as LifecycleStatus,
    criteria,
    evidence,
    metadata: asObject(row.metadata),
    version: row.version,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function toVersionRecord(row: VersionRow): VersionRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    description: row.description,
    status: row.status as LifecycleStatus,
    sortOrder: row.sortOrder,
    owner: row.owner,
    plannedStart: row.plannedStart,
    plannedEnd: row.plannedEnd,
    metadata: asObject(row.metadata),
    version: row.version,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function toDomainEvent(row: EventRow): DomainEvent {
  return {
    eventId: row.eventId,
    projectId: row.projectId,
    nodeId: row.nodeId,
    actorId: row.actorId,
    actorType: row.actorType as DomainEvent['actorType'],
    type: row.type as DomainEvent['type'],
    projectRevision: row.projectRevision,
    occurredAt: row.occurredAt,
    payload: asObject(row.payload),
    correlationId: row.correlationId,
    reason: row.reason,
  };
}

export function toGoalRecord(row: GoalRow, itemIds: string[]): GoalRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    parentGoalId: row.parentGoalId,
    name: row.name,
    content: row.content,
    status: row.status as LifecycleStatus,
    scope: row.scope as GoalRecord['scope'],
    versionId: row.versionId,
    systemId: row.systemId,
    kind: row.kind as GoalRecord['kind'],
    itemIds,
    progress: row.progress,
    removalKind: row.removalKind as GoalRecord['removalKind'],
    removalReason: row.removalReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toProgressRecord(row: ProgressRecordRow, goalDeltas: GoalDelta[]): ProgressRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    nodeId: row.nodeId,
    kind: row.kind as ProgressRecord['kind'],
    content: row.content,
    outcome: row.outcome,
    cognition: row.cognition,
    decisions: row.decisions,
    goalDeltas,
    createdAt: row.createdAt,
    actorId: row.actorId,
  };
}

export function toExpectation(
  row: VersionExpectationRow,
  history: ExpectationEntry[],
): VersionExpectationRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    ownerType: row.ownerType as VersionExpectationRecord['ownerType'],
    ownerId: row.ownerId,
    current: row.current,
    history,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toItemActivity(row: ItemActivityRow): ItemActivityRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    nodeId: row.nodeId,
    systemId: row.systemId === '' ? null : row.systemId,
    active: row.active,
    updatedAt: row.updatedAt,
  };
}

export interface ProjectStateRows {
  project: ProjectRow;
  items: ItemRow[];
  systems: SystemRow[];
  versions: VersionRow[];
  itemParents: ItemParentRow[];
  criteria: CriterionRow[];
  evidence: EvidenceRow[];
  dependencies: DependencyRow[];
  systemLinks: SystemLinkRow[];
  systemRelations: SystemRelationRow[];
  events: EventRow[];
  goals: GoalRow[];
  progressRecords: ProgressRecordRow[];
  expectations: VersionExpectationRow[];
  itemActivities: ItemActivityRow[];
  expectationEntries: ExpectationEntryRow[];
  goalItems: GoalItemRow[];
  goalDeltas: GoalDeltaRow[];
}

export function toProjectState(rows: ProjectStateRows): ProjectState {
  const items: Record<string, ItemRecord> = {};
  for (const row of rows.items) {
    items[row.id] = toItemRecord(row, rows.criteria, rows.evidence);
  }
  const systems: Record<string, SystemRecord> = {};
  for (const row of rows.systems) {
    systems[row.id] = toSystemRecord(row, rows.criteria, rows.evidence);
  }
  const versions: Record<string, VersionRecord> = {};
  for (const row of rows.versions) versions[row.id] = toVersionRecord(row);

  const itemParents: ItemParentLink[] = rows.itemParents.map((row) => ({
    itemId: row.itemId,
    parentId: row.parentId,
  }));

  const dependencies: DependencyEdge[] = rows.dependencies.map((row) => ({
    prerequisiteId: row.prerequisiteId,
    dependentId: row.dependentId,
  }));

  const systemLinks: SystemLink[] = rows.systemLinks.map((row) => ({
    itemId: row.itemId,
    systemId: row.systemId,
  }));

  const systemRelations: SystemRelation[] = rows.systemRelations.map((row) => ({
    projectId: row.projectId,
    fromSystemId: row.fromSystemId,
    toSystemId: row.toSystemId,
    kind: row.kind,
    note: row.note,
    createdAt: row.createdAt,
  }));

  const itemsByGoal = new Map<string, string[]>();
  for (const link of rows.goalItems) {
    const list = itemsByGoal.get(link.goalId) ?? [];
    list.push(link.nodeId);
    itemsByGoal.set(link.goalId, list);
  }
  const goals: Record<string, GoalRecord> = {};
  for (const row of rows.goals) {
    goals[row.id] = toGoalRecord(row, itemsByGoal.get(row.id) ?? []);
  }

  const deltasByRecord = new Map<string, GoalDelta[]>();
  for (const row of rows.goalDeltas) {
    const list = deltasByRecord.get(row.recordId) ?? [];
    list.push({
      goalId: row.goalId,
      goalName: row.goalName,
      goalContent: row.goalContent,
      before: row.beforeValue,
      after: row.afterValue,
    });
    deltasByRecord.set(row.recordId, list);
  }

  const historyByExpectation = new Map<string, ExpectationEntry[]>();
  for (const row of rows.expectationEntries) {
    const list = historyByExpectation.get(row.expectationId) ?? [];
    list.push({ text: row.text, changedAt: row.changedAt, reason: row.reason });
    historyByExpectation.set(row.expectationId, list);
  }

  return {
    project: {
      id: rows.project.id,
      name: rows.project.name,
      rootId: rows.project.rootId,
      revision: rows.project.revision,
      createdAt: rows.project.createdAt,
      updatedAt: rows.project.updatedAt,
    },
    items,
    systems,
    versions,
    goals,
    progressRecords: rows.progressRecords.map((row) =>
      toProgressRecord(row, deltasByRecord.get(row.id) ?? []),
    ),
    expectations: rows.expectations.map((row) =>
      toExpectation(row, historyByExpectation.get(row.id) ?? []),
    ),
    itemActivities: rows.itemActivities.map(toItemActivity),
    itemParents,
    dependencies,
    systemLinks,
    systemRelations,
    events: rows.events.map(toDomainEvent),
  };
}
