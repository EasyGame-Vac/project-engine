import { DomainError } from './errors.js';
import { entityKind, getItem } from './graph.js';
import type { CommandContext } from './runtime.js';
import type {
  DomainEvent,
  DomainEventType,
  ItemRecord,
  ProjectMeta,
  ProjectState,
  SystemRecord,
  VersionRecord,
} from './types.js';

/** 命令执行结果：新状态 + 本次产生的事件（已带修订号）。 */
export interface CommandResult {
  state: ProjectState;
  events: DomainEvent[];
}

/** 命令内部产出的未编号事件，提交时统一盖修订号 / 时间 / actor。 */
export interface DraftEvent {
  type: DomainEventType;
  nodeId: string | null;
  payload: Record<string, unknown>;
  reason: string | null;
}

export function draftEvent(
  type: DomainEventType,
  nodeId: string | null,
  payload: Record<string, unknown> = {},
  reason: string | null = null,
): DraftEvent {
  return { type, nodeId, payload, reason };
}

/**
 * 提交：修订号 +1，把 draft 事件编号后追加到事件流。
 * 一次命令只加一次修订号，保证同一事务内的事件可被识别为同一批。
 */
export function commit(
  state: ProjectState,
  drafts: readonly DraftEvent[],
  ctx: CommandContext,
): CommandResult {
  const revision = state.project.revision + 1;
  const now = ctx.clock();

  const events: DomainEvent[] = drafts.map((draft) => ({
    eventId: ctx.ids.next('event'),
    projectId: state.project.id,
    nodeId: draft.nodeId,
    actorId: ctx.actor.id,
    actorType: ctx.actor.type,
    type: draft.type,
    projectRevision: revision,
    occurredAt: now,
    payload: draft.payload,
    correlationId: ctx.correlationId,
    reason: draft.reason,
  }));

  return {
    state: {
      ...state,
      project: { ...state.project, revision, updatedAt: now },
      events: [...state.events, ...events],
    },
    events,
  };
}

/** 拷贝式更新单个事项：保证旧快照不被修改，同时递增版本号。 */
export function patchItem(
  state: ProjectState,
  itemId: string,
  patch: Partial<ItemRecord>,
  now: string,
): ProjectState {
  const current = getItem(state, itemId);
  const updated: ItemRecord = {
    ...current,
    ...patch,
    id: current.id,
    projectId: current.projectId,
    version: current.version + 1,
    updatedAt: now,
  };
  return {
    ...state,
    items: { ...state.items, [itemId]: updated },
  };
}

/** 拷贝式更新系统（独立集合）。 */
export function patchSystem(
  state: ProjectState,
  systemId: string,
  patch: Partial<SystemRecord>,
  now: string,
): ProjectState {
  const current = state.systems[systemId];
  if (!current) throw new DomainError('INVALID_ARGUMENT', `系统不存在：${systemId}`, { systemId });
  const updated: SystemRecord = {
    ...current,
    ...patch,
    id: current.id,
    projectId: current.projectId,
    version: current.version + 1,
    updatedAt: now,
  };
  return { ...state, systems: { ...state.systems, [systemId]: updated } };
}

/** 拷贝式更新版本（独立集合）。 */
export function patchVersion(
  state: ProjectState,
  versionId: string,
  patch: Partial<VersionRecord>,
  now: string,
): ProjectState {
  const current = state.versions[versionId];
  if (!current) throw new DomainError('INVALID_ARGUMENT', `版本不存在：${versionId}`, { versionId });
  const updated: VersionRecord = {
    ...current,
    ...patch,
    id: current.id,
    projectId: current.projectId,
    version: current.version + 1,
    updatedAt: now,
  };
  return { ...state, versions: { ...state.versions, [versionId]: updated } };
}

/** 按实体种类分发更新；用于状态/删除等跨实体命令。 */
export function patchEntity(
  state: ProjectState,
  entityId: string,
  patch: Record<string, unknown>,
  now: string,
): ProjectState {
  const kind = entityKind(state, entityId);
  if (kind === 'item') return patchItem(state, entityId, patch as Partial<ItemRecord>, now);
  if (kind === 'system') return patchSystem(state, entityId, patch as Partial<SystemRecord>, now);
  if (kind === 'version') return patchVersion(state, entityId, patch as Partial<VersionRecord>, now);
  throw new DomainError('NODE_NOT_FOUND', `实体不存在：${entityId}`, { entityId });
}

/** @deprecated 兼容旧调用方，等价于 patchItem。 */
export const patchNode = patchItem;

export function validateWeight(weight: number, nodeId: string): void {
  if (!Number.isFinite(weight) || weight <= 0) {
    throw new DomainError('INVALID_ARGUMENT', `权重必须是大于 0 的有限数：${nodeId}`, {
      nodeId,
      weight,
    });
  }
}

export function validateProgressValue(value: number, nodeId: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new DomainError('INVALID_ARGUMENT', `进度必须在 0~1 之间：${nodeId}`, {
      nodeId,
      value,
    });
  }
}

export function validateName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '节点名称不能为空', {});
  }
  if (trimmed.length > 200) {
    throw new DomainError('INVALID_ARGUMENT', '节点名称不能超过 200 字', { name });
  }
  return trimmed;
}

export function newProjectMeta(
  input: { id: string; name: string; rootId: string },
  now: string,
): ProjectMeta {
  return {
    id: input.id,
    name: input.name,
    rootId: input.rootId,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
}
