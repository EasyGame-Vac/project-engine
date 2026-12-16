import { DomainError } from './errors.js';
import type { CommandContext } from './runtime.js';
import {
  commit,
  draftEvent,
  newProjectMeta,
  validateName,
  validateProgressValue,
  validateWeight,
} from './transaction.js';
import type { CommandResult } from './transaction.js';
import type {
  Criterion,
  EvaluationConfig,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
  SystemRecord,
  VersionRecord,
} from './types.js';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export interface NewCriterionInput {
  description: string;
  required?: boolean;
}

export interface NewItemInput {
  name: string;
  goal?: string;
  type?: string;
  status?: Extract<LifecycleStatus, 'draft' | 'not_started' | 'in_progress'>;
  weight?: number;
  owner?: string | null;
  plannedStart?: string | null;
  plannedEnd?: string | null;
  criteria?: NewCriterionInput[];
  constraints?: string[];
  metadata?: Record<string, unknown>;
  evaluation?: EvaluationConfig;
  measuredProgress?: number | null;
  /** 新建事项时一并关联的系统 id；系统与事项不是父子关系。 */
  systemIds?: string[];
  /** 需求事项绑定的工作流类型；子需求必须填写。 */
  workflowType?: string;
}

/** @deprecated 兼容旧调用方；新代码请用 NewItemInput。 */
export type NewNodeInput = NewItemInput & { type?: string };

export interface NewSystemInput {
  name: string;
  description?: string;
  status?: Extract<LifecycleStatus, 'draft' | 'not_started' | 'in_progress'>;
  criteria?: NewCriterionInput[];
  metadata?: Record<string, unknown>;
}

export interface NewVersionInput {
  name: string;
  description?: string;
  status?: Extract<LifecycleStatus, 'draft' | 'not_started' | 'in_progress'>;
  sortOrder?: number;
  owner?: string | null;
  plannedStart?: string | null;
  plannedEnd?: string | null;
  metadata?: Record<string, unknown>;
}

export interface NewProjectInput {
  name: string;
  id?: string;
  status?: Extract<LifecycleStatus, 'draft' | 'not_started' | 'in_progress'>;
}

export function buildCriteria(
  inputs: readonly NewCriterionInput[] | undefined,
  makeId: () => string,
): Criterion[] {
  return (inputs ?? []).map((input) => {
    const description = input.description.trim();
    if (description.length === 0) {
      throw new DomainError('INVALID_ARGUMENT', '验收条件描述不能为空', {});
    }
    return {
      id: makeId(),
      description,
      required: input.required ?? true,
      status: 'unknown' as const,
      evidenceIds: [],
    };
  });
}

export function createItemRecord(
  input: NewItemInput,
  params: { projectId: string; parentId: string | null; sortOrder: number },
  ctx: CommandContext,
): ItemRecord {
  const now = ctx.clock();
  const weight = input.weight ?? 1;
  validateWeight(weight, input.name);
  if (input.measuredProgress !== null && input.measuredProgress !== undefined) {
    validateProgressValue(input.measuredProgress, input.name);
  }
  const metadata: Record<string, unknown> = { ...(input.metadata ?? {}) };
  if (input.workflowType) {
    const existing = isObject(metadata.requirement) ? metadata.requirement : {};
    metadata.requirement = { ...existing, workflowType: input.workflowType };
  }
  return {
    id: ctx.ids.next('item'),
    projectId: params.projectId,
    name: validateName(input.name),
    goal: input.goal ?? '',
    type: input.type ?? 'task',
    status: input.status ?? 'not_started',
    weight,
    sortOrder: params.sortOrder,
    criteria: buildCriteria(input.criteria, () => ctx.ids.next('criterion')),
    evidence: [],
    constraints: [...(input.constraints ?? [])],
    evaluation: input.evaluation ?? { type: 'manual', config: {} },
    metadata,
    measuredProgress: input.measuredProgress ?? null,
    owner: input.owner ?? null,
    plannedStart: input.plannedStart ?? null,
    plannedEnd: input.plannedEnd ?? null,
    version: 1,
    reopenedCount: 0,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

/** @deprecated 兼容旧调用方。 */
export const createNodeRecord = createItemRecord;

export function createSystemRecord(
  input: NewSystemInput,
  projectId: string,
  ctx: CommandContext,
): SystemRecord {
  const now = ctx.clock();
  return {
    id: ctx.ids.next('system'),
    projectId,
    name: validateName(input.name),
    description: input.description ?? '',
    status: input.status ?? 'not_started',
    criteria: buildCriteria(input.criteria, () => ctx.ids.next('criterion')),
    evidence: [],
    metadata: { ...(input.metadata ?? {}) },
    version: 1,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

export function createVersionRecord(
  input: NewVersionInput,
  projectId: string,
  ctx: CommandContext,
): VersionRecord {
  const now = ctx.clock();
  return {
    id: ctx.ids.next('version'),
    projectId,
    name: validateName(input.name),
    description: input.description ?? '',
    status: input.status ?? 'not_started',
    sortOrder: input.sortOrder ?? 0,
    owner: input.owner ?? null,
    plannedStart: input.plannedStart ?? null,
    plannedEnd: input.plannedEnd ?? null,
    metadata: { ...(input.metadata ?? {}) },
    version: 1,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

/**
 * 创建项目：同时创建一个初始版本作为事项容器（v2 没有统一根节点）。
 * rootId 仅为历史兼容字段，指向这个初始版本。
 */
export function createProject(input: NewProjectInput, ctx: CommandContext): CommandResult {
  const now = ctx.clock();
  const projectId = input.id ?? ctx.ids.next('project');
  const version = createVersionRecord(
    {
      name: input.name,
      description: input.name,
      status: input.status ?? 'not_started',
    },
    projectId,
    ctx,
  );

  const state: ProjectState = {
    project: newProjectMeta(
      { id: projectId, name: validateName(input.name), rootId: version.id },
      now,
    ),
    items: {},
    systems: {},
    versions: { [version.id]: version },
    goals: {},
    progressRecords: [],
    expectations: [],
    itemActivities: [],
    itemParents: [],
    dependencies: [],
    systemLinks: [],
    systemRelations: [],
    events: [],
  };

  return commit(
    state,
    [
      draftEvent('project.created', null, { name: state.project.name }),
      draftEvent('version.created', version.id, { name: version.name }),
    ],
    ctx,
  );
}
