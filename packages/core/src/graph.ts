import { DomainError } from './errors.js';
import type { ItemRecord, ProjectState, SystemRecord, VersionRecord } from './types.js';

/** 实体种类：v2 里三者是独立集合、独立表，不再靠 type 字段区分。 */
export type EntityKind = 'item' | 'system' | 'version';

export function entityKind(state: ProjectState, id: string): EntityKind | null {
  if (state.items[id] !== undefined) return 'item';
  if (state.systems[id] !== undefined) return 'system';
  if (state.versions[id] !== undefined) return 'version';
  return null;
}

/** 统一实体查找，用于事件/审计等不关心实体种类的场景。 */
export function getEntity(
  state: ProjectState,
  id: string,
): ItemRecord | SystemRecord | VersionRecord {
  const kind = entityKind(state, id);
  const value =
    kind === 'item'
      ? state.items[id]
      : kind === 'system'
        ? state.systems[id]
        : kind === 'version'
          ? state.versions[id]
          : undefined;
  if (!value) {
    throw new DomainError('NODE_NOT_FOUND', `实体不存在：${id}`, { entityId: id });
  }
  return value;
}

export function getItem(state: ProjectState, id: string): ItemRecord {
  const item = state.items[id];
  if (!item) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在：${id}`, { itemId: id });
  }
  return item;
}

export function tryGetItem(state: ProjectState, id: string): ItemRecord | undefined {
  return state.items[id];
}

export function getSystem(state: ProjectState, id: string): SystemRecord {
  const system = state.systems[id];
  if (!system) {
    throw new DomainError('INVALID_ARGUMENT', `系统不存在：${id}`, { systemId: id });
  }
  return system;
}

export function tryGetSystem(state: ProjectState, id: string): SystemRecord | undefined {
  return state.systems[id];
}

export function getVersion(state: ProjectState, id: string): VersionRecord {
  const version = state.versions[id];
  if (!version) {
    throw new DomainError('INVALID_ARGUMENT', `版本不存在：${id}`, { versionId: id });
  }
  return version;
}

export function tryGetVersion(state: ProjectState, id: string): VersionRecord | undefined {
  return state.versions[id];
}

/** @deprecated 兼容旧调用方；只查事项，新代码请用 getItem / getEntity。 */
export const getNode = getItem;
/** @deprecated 兼容旧调用方；只查事项。 */
export const tryGetNode = tryGetItem;

/** 事项的容器 id（事项或版本），无父返回 null。 */
export function itemParentId(state: ProjectState, itemId: string): string | null {
  return state.itemParents.find((link) => link.itemId === itemId)?.parentId ?? null;
}

/** 有效（未软删除）子事项，按 sortOrder 再按 id 排序，保证渲染稳定。 */
export function childItemIds(state: ProjectState, parentId: string): string[] {
  const ids = state.itemParents
    .filter((link) => link.parentId === parentId)
    .map((link) => link.itemId)
    .filter((id) => state.items[id]?.deletedAt === null);
  ids.sort((a, b) => {
    const ia = state.items[a]!;
    const ib = state.items[b]!;
    return ia.sortOrder - ib.sortOrder || (ia.id < ib.id ? -1 : ia.id > ib.id ? 1 : 0);
  });
  return ids;
}

export function hasActiveChildItems(state: ProjectState, id: string): boolean {
  return childItemIds(state, id).length > 0;
}

/** 父容器优先的祖先链（不含自身），用于「移动到自身后代」等校验。 */
export function ancestorItemIds(state: ProjectState, itemId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([itemId]);
  let current = itemParentId(state, itemId);
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    out.push(current);
    current = state.items[current] ? itemParentId(state, current) : null;
  }
  return out;
}

/** 后代事项（深度优先，不含自身）。 */
export function descendantItemIds(state: ProjectState, itemId: string): string[] {
  const out: string[] = [];
  const stack = [...childItemIds(state, itemId)].reverse();
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) break;
    out.push(next);
    stack.push(...childItemIds(state, next).reverse());
  }
  return out;
}

export function isAncestorOf(state: ProjectState, ancestorId: string, itemId: string): boolean {
  return ancestorItemIds(state, itemId).includes(ancestorId);
}

export function depthOf(state: ProjectState, itemId: string): number {
  return ancestorItemIds(state, itemId).length;
}

export function activeItemIds(state: ProjectState): string[] {
  return Object.values(state.items)
    .filter((item) => item.deletedAt === null)
    .map((item) => item.id);
}

/** 系统是否存在且未删除。 */
export function isSystemNode(state: ProjectState, id: string): boolean {
  return state.systems[id]?.deletedAt === null;
}

/** 事项所属的系统 id（未删除的系统）。 */
export function systemIdsOf(state: ProjectState, itemId: string): string[] {
  return state.systemLinks
    .filter((link) => link.itemId === itemId && isSystemNode(state, link.systemId))
    .map((link) => link.systemId);
}

/** 系统下关联的事项 id（未软删），按 sortOrder 再 id 稳定排序。 */
export function linkedItemIds(state: ProjectState, systemId: string): string[] {
  const ids = state.systemLinks
    .filter((link) => link.systemId === systemId && link.itemId !== systemId)
    .map((link) => link.itemId)
    .filter((id) => state.items[id]?.deletedAt === null);
  ids.sort((a, b) => {
    const ia = state.items[a]!;
    const ib = state.items[b]!;
    return ia.sortOrder - ib.sortOrder || (ia.id < ib.id ? -1 : ia.id > ib.id ? 1 : 0);
  });
  return ids;
}

/** 版本直接拥有的事项 id（未软删）。 */
export function versionItemIds(state: ProjectState, versionId: string): string[] {
  return childItemIds(state, versionId);
}
