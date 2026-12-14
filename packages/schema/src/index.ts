import { z } from 'zod';
import {
  DomainError,
  EXPORT_SCHEMA_VERSION,
  findCycle,
  findStructuralDeadlock,
  type DependencyEdge,
  type GoalRecord,
  type ProjectState,
  type SystemLink,
} from '@project-engine/core';

/**
 * 导入/导出边界（v2：实体各自独立）。
 * 职责只有两个：结构校验（zod）+ 结构不变量校验（引用完整性、环、死锁）。
 */

const lifecycleStatusSchema = z.enum([
  'draft',
  'not_started',
  'in_progress',
  'review',
  'completed',
  'paused',
  'cancelled',
]);

const criterionSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  required: z.boolean(),
  status: z.enum(['unknown', 'unmet', 'met']),
  evidenceIds: z.array(z.string()),
});

const evidenceSchema = z.object({
  id: z.string().min(1),
  criterionIds: z.array(z.string()),
  uri: z.string().min(1),
  description: z.string(),
  createdAt: z.string().min(1),
});

const evaluationSchema = z.object({
  type: z.enum(['manual', 'metric', 'milestone', 'checklist', 'evidence', 'weighted']),
  config: z.record(z.string(), z.unknown()),
});

const itemSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  name: z.string().min(1),
  goal: z.string(),
  type: z.string(),
  status: lifecycleStatusSchema,
  weight: z.number().positive(),
  sortOrder: z.number().int(),
  criteria: z.array(criterionSchema),
  evidence: z.array(evidenceSchema),
  constraints: z.array(z.string()),
  evaluation: evaluationSchema,
  metadata: z.record(z.string(), z.unknown()),
  measuredProgress: z.number().min(0).max(1).nullable(),
  owner: z.string().nullable(),
  plannedStart: z.string().nullable(),
  plannedEnd: z.string().nullable(),
  version: z.number().int().positive(),
  reopenedCount: z.number().int().min(0),
  completedAt: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  deletedAt: z.string().nullable(),
});

const systemSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  status: lifecycleStatusSchema,
  criteria: z.array(criterionSchema),
  evidence: z.array(evidenceSchema),
  metadata: z.record(z.string(), z.unknown()),
  version: z.number().int().positive(),
  completedAt: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  deletedAt: z.string().nullable(),
});

const versionSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  status: lifecycleStatusSchema,
  sortOrder: z.number().int(),
  owner: z.string().nullable(),
  plannedStart: z.string().nullable(),
  plannedEnd: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  version: z.number().int().positive(),
  completedAt: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  deletedAt: z.string().nullable(),
});

const itemParentSchema = z.object({
  itemId: z.string().min(1),
  parentId: z.string().min(1),
});

const projectMetaSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  rootId: z.string().min(1),
  revision: z.number().int().min(0),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const dependencySchema = z.object({
  prerequisiteId: z.string().min(1),
  dependentId: z.string().min(1),
});

const systemLinkSchema = z.object({
  itemId: z.string().min(1),
  systemId: z.string().min(1),
});

const systemRelationSchema = z.object({
  projectId: z.string().min(1),
  fromSystemId: z.string().min(1),
  toSystemId: z.string().min(1),
  kind: z.string().min(1),
  note: z.string(),
  createdAt: z.string().min(1),
});

const goalSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  parentGoalId: z.string().nullable(),
  name: z.string().min(1),
  content: z.string(),
  status: lifecycleStatusSchema,
  scope: z.enum(['version', 'longterm']),
  versionId: z.string().nullable(),
  systemId: z.string().nullable(),
  kind: z.enum(['implementation', 'exploration']),
  itemIds: z.array(z.string()),
  progress: z.number().min(0).max(1).nullable(),
  removalKind: z.enum(['achieved', 'redirected']).nullable(),
  removalReason: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const progressRecordSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  nodeId: z.string().min(1),
  kind: z.enum(['implementation', 'exploration']),
  content: z.string().min(1),
  outcome: z.string(),
  cognition: z.string(),
  decisions: z.string(),
  goalDeltas: z.array(z.object({
    goalId: z.string().min(1),
    goalName: z.string(),
    goalContent: z.string(),
    before: z.number().min(0).max(1).nullable(),
    after: z.number().min(0).max(1).nullable(),
  })),
  createdAt: z.string().min(1),
  actorId: z.string().min(1),
});

const expectationSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  ownerType: z.enum(['version', 'project']),
  ownerId: z.string().min(1),
  current: z.string().min(1),
  history: z.array(z.object({
    text: z.string(),
    changedAt: z.string().min(1),
    reason: z.string(),
  })),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

const itemActivitySchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  nodeId: z.string().min(1),
  systemId: z.string().nullable(),
  active: z.boolean(),
  updatedAt: z.string().min(1),
});

const eventSchema = z.object({
  eventId: z.string().min(1),
  projectId: z.string().min(1),
  nodeId: z.string().nullable(),
  actorId: z.string().min(1),
  actorType: z.enum(['user', 'agent', 'system']),
  type: z.string().min(1),
  projectRevision: z.number().int().min(0),
  occurredAt: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  correlationId: z.string().nullable(),
  reason: z.string().nullable(),
});

export const projectExportSchema = z.object({
  schemaVersion: z.literal(EXPORT_SCHEMA_VERSION),
  exportedAt: z.string().min(1),
  project: projectMetaSchema,
  items: z.array(itemSchema),
  systems: z.array(systemSchema),
  versions: z.array(versionSchema),
  itemParents: z.array(itemParentSchema),
  dependencies: z.array(dependencySchema),
  systemLinks: z.array(systemLinkSchema),
  systemRelations: z.array(systemRelationSchema).optional().default([]),
  goals: z.array(goalSchema).optional().default([]),
  progressRecords: z.array(progressRecordSchema).optional().default([]),
  expectations: z.array(expectationSchema).optional().default([]),
  itemActivities: z.array(itemActivitySchema).optional().default([]),
  events: z.array(eventSchema),
  derived: z.object({
    computedAt: z.string().min(1),
    strategyVersion: z.string().min(1),
    summary: z.record(z.string(), z.unknown()),
  }),
});

export type ParsedProjectExport = z.infer<typeof projectExportSchema>;

export function parseProjectExport(input: unknown): ParsedProjectExport {
  const parsed = projectExportSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError('INVALID_ARGUMENT', '导出文件结构不合法', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

/** 导出 → 规范化状态，并校验结构不变量；不做「尽量修复」。 */
export function toProjectState(input: unknown): ProjectState {
  const data = parseProjectExport(input);

  const items: ProjectState['items'] = {};
  const systems: ProjectState['systems'] = {};
  const versions: ProjectState['versions'] = {};

  for (const item of data.items) {
    if (items[item.id]) throw new DomainError('DUPLICATE', `事项 ID 重复：${item.id}`, { itemId: item.id });
    if (item.projectId !== data.project.id) {
      throw new DomainError('PROJECT_MISMATCH', `事项 ${item.id} 不属于项目 ${data.project.id}`, {
        itemId: item.id,
      });
    }
    items[item.id] = item;
  }
  for (const system of data.systems) {
    if (systems[system.id]) throw new DomainError('DUPLICATE', `系统 ID 重复：${system.id}`, { systemId: system.id });
    if (system.projectId !== data.project.id) {
      throw new DomainError('PROJECT_MISMATCH', `系统 ${system.id} 不属于项目 ${data.project.id}`, {
        systemId: system.id,
      });
    }
    systems[system.id] = system;
  }
  for (const version of data.versions) {
    if (versions[version.id]) throw new DomainError('DUPLICATE', `版本 ID 重复：${version.id}`, { versionId: version.id });
    if (version.projectId !== data.project.id) {
      throw new DomainError('PROJECT_MISMATCH', `版本 ${version.id} 不属于项目 ${data.project.id}`, {
        versionId: version.id,
      });
    }
    versions[version.id] = version;
  }
  if (!versions[data.project.rootId]) {
    throw new DomainError('INVALID_ARGUMENT', `项目锚点版本不存在：${data.project.rootId}`, {});
  }

  const itemParents: ProjectState['itemParents'] = [];
  const parentByItem = new Map<string, string>();
  for (const link of data.itemParents) {
    if (!items[link.itemId]) {
      throw new DomainError('INVALID_ARGUMENT', `事项归属引用了不存在的事项：${link.itemId}`, link);
    }
    if (!items[link.parentId] && !versions[link.parentId]) {
      throw new DomainError('INVALID_ARGUMENT', `事项归属引用了不存在的容器：${link.parentId}`, link);
    }
    if (parentByItem.has(link.itemId)) {
      throw new DomainError('DUPLICATE', `事项有多个父容器：${link.itemId}`, link);
    }
    if (link.itemId === link.parentId) {
      throw new DomainError('CYCLE_DETECTED', '事项不能是自己的父容器', link);
    }
    parentByItem.set(link.itemId, link.parentId);
    itemParents.push(link);
  }
  for (const itemId of Object.keys(items)) {
    let cursor: string | undefined = itemId;
    const seen = new Set<string>();
    while (cursor !== undefined && parentByItem.has(cursor)) {
      if (seen.has(cursor)) {
        throw new DomainError('CYCLE_DETECTED', `父子关系成环：${cursor}`, { itemId });
      }
      seen.add(cursor);
      cursor = parentByItem.get(cursor);
    }
  }

  const dependencies: DependencyEdge[] = [];
  const seenEdges = new Set<string>();
  for (const edge of data.dependencies) {
    if (edge.prerequisiteId === edge.dependentId) {
      throw new DomainError('INVALID_ARGUMENT', '事项不能依赖自身', edge);
    }
    if (!items[edge.prerequisiteId] || !items[edge.dependentId]) {
      throw new DomainError('INVALID_ARGUMENT', '依赖边引用了不存在的事项', edge);
    }
    const key = `${edge.prerequisiteId}->${edge.dependentId}`;
    if (seenEdges.has(key)) throw new DomainError('DUPLICATE', '依赖边重复', edge);
    seenEdges.add(key);
    dependencies.push(edge);
  }

  const systemLinks: SystemLink[] = [];
  const seenSystemLinks = new Set<string>();
  for (const link of data.systemLinks) {
    if (!items[link.itemId] || !systems[link.systemId]) {
      throw new DomainError('INVALID_ARGUMENT', '系统归属引用了不存在的事项或系统', link);
    }
    const key = `${link.itemId}\u0000${link.systemId}`;
    if (seenSystemLinks.has(key)) throw new DomainError('DUPLICATE', '系统归属关系重复', link);
    seenSystemLinks.add(key);
    systemLinks.push(link);
  }

  const systemRelations = data.systemRelations ?? [];
  const seenRelations = new Set<string>();
  for (const relation of systemRelations) {
    if (relation.fromSystemId === relation.toSystemId) {
      throw new DomainError('INVALID_ARGUMENT', '系统不能与自身建立关系', relation);
    }
    if (!systems[relation.fromSystemId] || !systems[relation.toSystemId]) {
      throw new DomainError('INVALID_ARGUMENT', '系统关系引用了不存在的系统', relation);
    }
    const key = `${relation.fromSystemId}\u0000${relation.toSystemId}\u0000${relation.kind}`;
    if (seenRelations.has(key)) throw new DomainError('DUPLICATE', '系统关系重复', relation);
    seenRelations.add(key);
  }

  const goals: Record<string, GoalRecord> = {};
  for (const goal of data.goals ?? []) {
    if (goals[goal.id]) throw new DomainError('DUPLICATE', `目标 ID 重复：${goal.id}`, { goalId: goal.id });
    if (goal.projectId !== data.project.id) {
      throw new DomainError('PROJECT_MISMATCH', `目标 ${goal.id} 不属于项目 ${data.project.id}`, {
        goalId: goal.id,
      });
    }
    if (goal.parentGoalId !== null && !(data.goals ?? []).some((g) => g.id === goal.parentGoalId)) {
      throw new DomainError('INVALID_ARGUMENT', `父目标不存在：${goal.parentGoalId}`, { goalId: goal.id });
    }
    if (goal.versionId !== null && !versions[goal.versionId]) {
      throw new DomainError('INVALID_ARGUMENT', `目标引用的版本不存在：${goal.versionId}`, {
        goalId: goal.id,
      });
    }
    for (const itemId of goal.itemIds) {
      if (!items[itemId]) {
        throw new DomainError('INVALID_ARGUMENT', `目标挂载的事项不存在：${itemId}`, { goalId: goal.id });
      }
    }
    goals[goal.id] = goal;
  }

  const state: ProjectState = {
    project: data.project,
    items,
    systems,
    versions,
    goals,
    progressRecords: data.progressRecords ?? [],
    expectations: data.expectations ?? [],
    itemActivities: data.itemActivities ?? [],
    itemParents,
    dependencies,
    systemLinks,
    systemRelations,
    events: data.events as ProjectState['events'],
  };

  const cycle = findCycle(dependencies.map((edge) => ({ from: edge.prerequisiteId, to: edge.dependentId })));
  if (cycle) throw new DomainError('CYCLE_DETECTED', `依赖成环：${cycle.join(' → ')}`, { cycle });
  const deadlock = findStructuralDeadlock(state);
  if (deadlock) {
    throw new DomainError('DEADLOCK_DETECTED', `依赖与父子条件死锁：${deadlock.join(' → ')}`, {
      cycle: deadlock,
    });
  }
  return state;
}

export type { LifecycleStatus } from '@project-engine/core';
export * from './commands.js';
export * from './api-types.js';
