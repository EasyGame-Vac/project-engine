import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { findExpectation } from './evolution.js';
import { descendantItemIds, itemParentId, systemIdsOf } from './graph.js';
import { PLAN_COMMAND_LIMIT, planMetaOfEvent } from './plan.js';
import type {
  GoalKind,
  GoalRecord,
  ProjectState,
  VersionRecord,
} from './types.js';

/**
 * 版本草案：把「一个版本要怎么长出来」写成文件，先校验，再分两阶段落地。
 *
 * 两阶段不是原子的：
 * - structure：建目标 / 系统 / 事项（含验收条件），是新增实体的阶段；
 * - wiring：按当前状态补父事项、目标挂载、系统归属与依赖，只生成缺失命令。
 *
 * 新建实体的 id 由命令层生成，草案里只认稳定 key；结构阶段把
 * `metadata.versionDraft = { draftId, key }` 写进系统 / 事项，接线阶段据此找回真实 id。
 * 目标没有 metadata，按「版本 + 名称」唯一解析。
 */
export const VERSION_DRAFT_SCHEMA_VERSION = 'version-draft/v1';

/** 系统 / 事项上记录草案来源的 metadata 键；接线阶段靠它找回真实 id。 */
export const VERSION_DRAFT_METADATA_KEY = 'versionDraft';

/** 草案的两个落地阶段；planId 固定为 draft:<draftId>:<phase>。 */
export type VersionDraftPhase = 'structure' | 'wiring';

export interface VersionDraftCriterion {
  description: string;
  required: boolean;
}

export interface VersionDraftGoal {
  key: string;
  name: string;
  content: string;
  kind: GoalKind;
  /** 要挂载的事项 key（也可写已存在的事项 id）。 */
  items: string[];
}

export interface VersionDraftSystem {
  key: string;
  name: string;
}

export interface VersionDraftItem {
  key: string;
  name: string;
  goal: string;
  type: string | null;
  /** 父事项 key（也可写已存在的事项 id）；null 表示直接挂在版本下。 */
  parent: string | null;
  /** 系统归属 key（也可写已存在的系统 id）。 */
  system: string | null;
  criteria: VersionDraftCriterion[];
  /** 前置事项 key（也可写已存在的事项 id）。 */
  dependsOn: string[];
}

export interface VersionDraft {
  schemaVersion: typeof VERSION_DRAFT_SCHEMA_VERSION;
  /** 草案 id：进入 planId，只允许字母、数字、点、下划线、连字符。 */
  draftId: string;
  /** 目标版本：id 或唯一名称。 */
  version: string;
  /** 版本交付（一句话）；null 表示草案不修改版本描述。 */
  delivery: string | null;
  /** 版本预期；null 表示草案不修改版本预期。 */
  expectation: string | null;
  goals: VersionDraftGoal[];
  systems: VersionDraftSystem[];
  items: VersionDraftItem[];
}

const DRAFT_ID_LIMIT = 100;
const KEY_LIMIT = 100;
const NAME_LIMIT = 200;
const CONTENT_LIMIT = 2000;
const CRITERION_LIMIT = 500;

/** 固定排序：按 UTF-16 码元比较，不受运行环境 locale 影响。 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function requireText(value: unknown, field: string, limit: number): string {
  if (typeof value !== 'string') {
    throw invalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) throw invalid(`${field} 不能为空`, { field });
  if (text.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 字`, { field, length: text.length });
  }
  return text;
}

function optionalText(value: unknown, field: string, limit: number): string | null {
  if (value === undefined || value === null) return null;
  return requireText(value, field, limit);
}

function arrayField(record: Record<string, unknown>, field: string): unknown[] {
  const value = record[field];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`${field} 必须是数组`, { field });
  return value;
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`${field} 必须是字符串数组`, { field });
  const seen = new Set<string>();
  const out: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = requireText(value[index], `${field}[${index}]`, KEY_LIMIT);
    if (seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

function parseCriterion(value: unknown, field: string): VersionDraftCriterion {
  if (typeof value === 'string') {
    return { description: requireText(value, field, CRITERION_LIMIT), required: true };
  }
  const record = asRecord(value, field);
  const required = record['required'];
  if (required !== undefined && typeof required !== 'boolean') {
    throw invalid(`${field}.required 必须是布尔值`, { field: `${field}.required` });
  }
  return {
    description: requireText(record['description'], `${field}.description`, CRITERION_LIMIT),
    required: required ?? true,
  };
}

function parseGoal(value: unknown, index: number): VersionDraftGoal {
  const field = `goals[${index}]`;
  const record = asRecord(value, field);
  const kind = record['kind'];
  if (kind !== undefined && kind !== 'implementation' && kind !== 'exploration') {
    throw invalid(`${field}.kind 必须是 implementation 或 exploration`, {
      field: `${field}.kind`,
      value: kind,
    });
  }
  return {
    key: requireText(record['key'], `${field}.key`, KEY_LIMIT),
    name: requireText(record['name'], `${field}.name`, NAME_LIMIT),
    content: requireText(record['content'], `${field}.content`, CONTENT_LIMIT),
    kind: kind ?? 'implementation',
    items: stringList(record['items'], `${field}.items`),
  };
}

function parseSystem(value: unknown, index: number): VersionDraftSystem {
  const field = `systems[${index}]`;
  const record = asRecord(value, field);
  return {
    key: requireText(record['key'], `${field}.key`, KEY_LIMIT),
    name: requireText(record['name'], `${field}.name`, NAME_LIMIT),
  };
}

function parseItem(value: unknown, index: number): VersionDraftItem {
  const field = `items[${index}]`;
  const record = asRecord(value, field);
  const goal = record['goal'];
  if (goal !== undefined && goal !== null && typeof goal !== 'string') {
    throw invalid(`${field}.goal 必须是字符串`, { field: `${field}.goal` });
  }
  const criteria = arrayField(record, 'criteria').map((entry, criterionIndex) =>
    parseCriterion(entry, `${field}.criteria[${criterionIndex}]`),
  );
  return {
    key: requireText(record['key'], `${field}.key`, KEY_LIMIT),
    name: requireText(record['name'], `${field}.name`, NAME_LIMIT),
    goal: typeof goal === 'string' ? goal.trim() : '',
    type: optionalText(record['type'], `${field}.type`, 40),
    parent: optionalText(record['parent'], `${field}.parent`, KEY_LIMIT),
    system: optionalText(record['system'], `${field}.system`, KEY_LIMIT),
    criteria,
    dependsOn: stringList(record['dependsOn'], `${field}.dependsOn`),
  };
}

/**
 * 结构校验并规范化：只做形状与字段级校验，不解析项目状态引用。
 * 非法输入直接抛 DomainError（fail fast），调用方在写入任何命令前必须调用。
 */
export function parseVersionDraft(value: unknown): VersionDraft {
  const record = asRecord(value, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== undefined && schemaVersion !== VERSION_DRAFT_SCHEMA_VERSION) {
    throw invalid(`schemaVersion 必须是 ${VERSION_DRAFT_SCHEMA_VERSION}`, {
      field: 'schemaVersion',
      value: schemaVersion,
    });
  }
  const draftId = requireText(record['draftId'], 'draftId', DRAFT_ID_LIMIT);
  if (!/^[A-Za-z0-9._-]+$/.test(draftId)) {
    throw invalid('draftId 只能包含字母、数字、点、下划线、连字符', { draftId });
  }
  return {
    schemaVersion: VERSION_DRAFT_SCHEMA_VERSION,
    draftId,
    version: requireText(record['version'], 'version', NAME_LIMIT),
    delivery: optionalText(record['delivery'], 'delivery', CONTENT_LIMIT),
    expectation: optionalText(record['expectation'], 'expectation', CONTENT_LIMIT),
    goals: arrayField(record, 'goals').map(parseGoal),
    systems: arrayField(record, 'systems').map(parseSystem),
    items: arrayField(record, 'items').map(parseItem),
  };
}

/** 固定 planId：同一草案、同一阶段只能应用一次。 */
export function versionDraftPlanId(
  draft: Pick<VersionDraft, 'draftId'>,
  phase: VersionDraftPhase,
): string {
  return `draft:${draft.draftId}:${phase}`;
}

function phaseApplied(state: ProjectState, planId: string): boolean {
  return state.events.some((event) => planMetaOfEvent(event)?.id === planId);
}

function resolveVersion(state: ProjectState, ref: string): VersionRecord | null {
  const target = ref.trim();
  const byId = state.versions[target];
  if (byId !== undefined) return byId.deletedAt === null ? byId : null;
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((a, b) => compareText(a.id, b.id));
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  return matches[0] ?? null;
}

function requireVersion(state: ProjectState, ref: string): VersionRecord {
  const version = resolveVersion(state, ref);
  if (version === null) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${ref}`, { version: ref });
  }
  return version;
}

interface DraftMarker {
  draftId: string;
  key: string;
}

function markerOf(record: { metadata: Record<string, unknown> }): DraftMarker | null {
  const value = record.metadata[VERSION_DRAFT_METADATA_KEY];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const recordValue = value as Record<string, unknown>;
  const draftId = recordValue['draftId'];
  const key = recordValue['key'];
  if (typeof draftId !== 'string' || draftId.length === 0) return null;
  if (typeof key !== 'string' || key.length === 0) return null;
  return { draftId, key };
}

function marked<T extends { id: string; deletedAt: string | null; metadata: Record<string, unknown> }>(
  records: Record<string, T>,
  draftId: string,
  key: string,
): T[] {
  return Object.values(records).filter((record) => {
    if (record.deletedAt !== null) return false;
    const marker = markerOf(record);
    return marker !== null && marker.draftId === draftId && marker.key === key;
  });
}

function findMarked<
  T extends { id: string; deletedAt: string | null; metadata: Record<string, unknown> },
>(records: Record<string, T>, draftId: string, key: string): T | null {
  const matches = marked(records, draftId, key);
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `草案 key 在项目中对应多个实体：${draftId}/${key}`, {
      draftId,
      key,
      ids: matches.map((match) => match.id),
    });
  }
  return matches[0] ?? null;
}

function matchingGoals(state: ProjectState, versionId: string, name: string): GoalRecord[] {
  return Object.values(state.goals)
    .filter(
      (goal) =>
        goal.status !== 'cancelled' &&
        goal.scope === 'version' &&
        goal.versionId === versionId &&
        goal.name === name,
    )
    .sort((a, b) => compareText(a.id, b.id));
}

function findGoalForDraft(
  state: ProjectState,
  versionId: string,
  name: string,
): GoalRecord | null {
  const matches = matchingGoals(state, versionId, name);
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `目标名称在版本内不唯一：${name}`, {
      versionId,
      name,
      ids: matches.map((goal) => goal.id),
    });
  }
  return matches[0] ?? null;
}

function markerMetadata(draftId: string, key: string): Record<string, unknown> {
  return { [VERSION_DRAFT_METADATA_KEY]: { draftId, key } };
}

/**
 * 结构阶段：只补缺失的目标 / 系统 / 事项，并顺带落地版本交付与预期。
 * 结构 plan 已应用时直接返回空数组：同一草案不再长出第二棵树。
 */
export function compileVersionDraftStructure(
  state: ProjectState,
  draft: VersionDraft,
): Command[] {
  const version = requireVersion(state, draft.version);
  if (phaseApplied(state, versionDraftPlanId(draft, 'structure'))) return [];

  const commands: Command[] = [];
  if (draft.delivery !== null && version.description !== draft.delivery) {
    commands.push({ type: 'update_node', nodeId: version.id, patch: { goal: draft.delivery } });
  }
  if (draft.expectation !== null) {
    const current = findExpectation(state, 'version', version.id)?.current ?? null;
    if (current !== draft.expectation) {
      commands.push({
        type: 'set_version_expectation',
        versionId: version.id,
        expectation: draft.expectation,
        reason: `草案 ${draft.draftId}`,
      });
    }
  }

  for (const goal of draft.goals) {
    if (findGoalForDraft(state, version.id, goal.name) !== null) continue;
    commands.push({
      type: 'create_goal',
      scope: 'version',
      versionId: version.id,
      name: goal.name,
      content: goal.content,
      kind: goal.kind,
    });
  }

  for (const system of draft.systems) {
    if (findMarked(state.systems, draft.draftId, system.key) !== null) continue;
    commands.push({
      type: 'create_node',
      parentId: version.id,
      input: {
        name: system.name,
        type: 'system',
        metadata: markerMetadata(draft.draftId, system.key),
      },
    });
  }

  for (const item of draft.items) {
    if (findMarked(state.items, draft.draftId, item.key) !== null) continue;
    commands.push({
      type: 'create_node',
      parentId: version.id,
      input: {
        name: item.name,
        ...(item.goal.length === 0 ? {} : { goal: item.goal }),
        ...(item.type === null ? {} : { type: item.type }),
        criteria: item.criteria.map((criterion) => ({
          description: criterion.description,
          required: criterion.required,
        })),
        metadata: markerMetadata(draft.draftId, item.key),
      },
    });
  }

  return commands;
}

function resolveDraftItemIds(state: ProjectState, draft: VersionDraft): Map<string, string> {
  const ids = new Map<string, string>();
  for (const item of draft.items) {
    if (ids.has(item.key)) {
      throw new DomainError('DUPLICATE', `草案事项 key 重复：${item.key}`, { key: item.key });
    }
    const found = findMarked(state.items, draft.draftId, item.key);
    if (found === null) {
      throw new DomainError('NODE_NOT_FOUND', `草案事项尚未落地：${item.key}`, {
        draftId: draft.draftId,
        key: item.key,
      });
    }
    ids.set(item.key, found.id);
  }
  return ids;
}

function resolveDraftSystemIds(
  state: ProjectState,
  draft: VersionDraft,
): Map<string, string> {
  const ids = new Map<string, string>();
  for (const system of draft.systems) {
    if (ids.has(system.key)) {
      throw new DomainError('DUPLICATE', `草案系统 key 重复：${system.key}`, { key: system.key });
    }
    const found = findMarked(state.systems, draft.draftId, system.key);
    if (found === null) {
      throw new DomainError('NODE_NOT_FOUND', `草案系统尚未落地：${system.key}`, {
        draftId: draft.draftId,
        key: system.key,
      });
    }
    ids.set(system.key, found.id);
  }
  return ids;
}

function resolveDraftGoalIds(
  state: ProjectState,
  version: VersionRecord,
  draft: VersionDraft,
): Map<string, string> {
  const ids = new Map<string, string>();
  for (const goal of draft.goals) {
    if (ids.has(goal.key)) {
      throw new DomainError('DUPLICATE', `草案目标 key 重复：${goal.key}`, { key: goal.key });
    }
    const found = findGoalForDraft(state, version.id, goal.name);
    if (found === null) {
      throw new DomainError('NODE_NOT_FOUND', `草案目标尚未落地：${goal.key}`, {
        draftId: draft.draftId,
        key: goal.key,
      });
    }
    ids.set(goal.key, found.id);
  }
  return ids;
}

function resolveItemRef(
  state: ProjectState,
  draftId: string,
  ref: string,
  ids: ReadonlyMap<string, string>,
): string {
  const fromDraft = ids.get(ref);
  if (fromDraft !== undefined) return fromDraft;
  const existing = state.items[ref];
  if (existing !== undefined && existing.deletedAt === null) return existing.id;
  throw new DomainError('NODE_NOT_FOUND', `草案引用的事项不存在：${ref}`, { draftId, ref });
}

function resolveSystemRef(
  state: ProjectState,
  draftId: string,
  ref: string,
  ids: ReadonlyMap<string, string>,
): string {
  const fromDraft = ids.get(ref);
  if (fromDraft !== undefined) return fromDraft;
  const existing = state.systems[ref];
  if (existing !== undefined && existing.deletedAt === null) return existing.id;
  throw new DomainError('INVALID_ARGUMENT', `草案引用的系统不存在：${ref}`, { draftId, ref });
}

/**
 * 接线阶段：只按当前状态补缺失命令，可重复调用。
 * 依赖结构阶段已经落地；缺实体时 fail fast，不猜。
 */
export function compileVersionDraftWiring(
  state: ProjectState,
  draft: VersionDraft,
): Command[] {
  const version = requireVersion(state, draft.version);
  const itemIds = resolveDraftItemIds(state, draft);
  const systemIds = resolveDraftSystemIds(state, draft);
  const goalIds = resolveDraftGoalIds(state, version, draft);

  const moves: Command[] = [];
  const goalLinks: Command[] = [];
  const systemLinks: Command[] = [];
  const dependencies: Command[] = [];

  for (const item of draft.items) {
    if (item.parent === null) continue;
    const itemId = itemIds.get(item.key)!;
    const parentId = resolveItemRef(state, draft.draftId, item.parent, itemIds);
    if (parentId === itemId) {
      throw new DomainError('INVALID_ARGUMENT', `事项不能以自身为父事项：${item.key}`, {
        draftId: draft.draftId,
        key: item.key,
      });
    }
    if (itemParentId(state, itemId) !== parentId) {
      moves.push({ type: 'move_node', nodeId: itemId, newParentId: parentId });
    }
  }

  const goalItems = new Map(
    Object.values(state.goals).map((goal) => [goal.id, new Set(goal.itemIds)]),
  );
  for (const goal of draft.goals) {
    const goalId = goalIds.get(goal.key)!;
    const linked = goalItems.get(goalId) ?? new Set<string>();
    goalItems.set(goalId, linked);
    for (const ref of goal.items) {
      const itemId = resolveItemRef(state, draft.draftId, ref, itemIds);
      if (linked.has(itemId)) continue;
      goalLinks.push({ type: 'link_goal_item', goalId, nodeId: itemId });
      linked.add(itemId);
    }
  }

  const linkedSystems = new Set(
    state.systemLinks.map((link) => `${link.itemId}\u0000${link.systemId}`),
  );
  for (const item of draft.items) {
    if (item.system === null) continue;
    const itemId = itemIds.get(item.key)!;
    const systemId = resolveSystemRef(state, draft.draftId, item.system, systemIds);
    const key = `${itemId}\u0000${systemId}`;
    if (linkedSystems.has(key)) continue;
    systemLinks.push({ type: 'link_system', nodeId: itemId, systemId });
    linkedSystems.add(key);
  }

  const existingDependencies = new Set(
    state.dependencies.map((edge) => `${edge.prerequisiteId}\u0000${edge.dependentId}`),
  );
  for (const item of draft.items) {
    const dependentId = itemIds.get(item.key)!;
    for (const ref of item.dependsOn) {
      const prerequisiteId = resolveItemRef(state, draft.draftId, ref, itemIds);
      const key = `${prerequisiteId}\u0000${dependentId}`;
      if (existingDependencies.has(key)) continue;
      dependencies.push({ type: 'add_dependency', prerequisiteId, dependentId });
      existingDependencies.add(key);
    }
  }

  return [...moves, ...goalLinks, ...systemLinks, ...dependencies];
}

/** 导出草案的 draftId：由版本 id 派生，去掉不合法字符，保证可重复。 */
function exportDraftId(versionId: string): string {
  const sanitized = versionId.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `export-${sanitized.length === 0 ? 'version' : sanitized}`.slice(0, DRAFT_ID_LIMIT);
}

/**
 * 把现有版本导出成同构草案：版本 → 目标 / 系统 / 事项（含父事项、系统归属、验收条件、依赖）。
 * 只读：只读 state，不写回。同一 revision 输出稳定（目标按 id、系统按 id、事项按树序）。
 *
 * 有损边界：草案的事项只能挂一个系统，多系统事项只保留 id 最小的那个；
 * 挂到版本外事项的目标项保留原始事项 id（草案允许引用已存在事项）。
 */
export function exportVersionDraft(state: ProjectState, versionId: string): VersionDraft {
  const version = requireVersion(state, versionId);
  const items = descendantItemIds(state, version.id).map((id) => state.items[id]!);
  const subtree = new Set(items.map((item) => item.id));
  const itemKey = (id: string): string => `item-${id}`;

  const systemIds = new Set<string>();
  for (const item of items) {
    for (const systemId of systemIdsOf(state, item.id)) systemIds.add(systemId);
  }
  const systems: VersionDraftSystem[] = [...systemIds]
    .sort(compareText)
    .map((id) => ({ key: `system-${id}`, name: state.systems[id]!.name }));

  const goals: VersionDraftGoal[] = Object.values(state.goals)
    .filter(
      (goal) =>
        goal.status !== 'cancelled' &&
        goal.scope === 'version' &&
        goal.versionId === version.id,
    )
    .sort((a, b) => compareText(a.id, b.id))
    .map((goal) => ({
      key: `goal-${goal.id}`,
      name: goal.name,
      content: goal.content,
      kind: goal.kind,
      items: goal.itemIds
        .filter((id) => state.items[id]?.deletedAt === null)
        .map((id) => (subtree.has(id) ? itemKey(id) : id)),
    }));

  const prerequisites = new Map<string, string[]>();
  for (const edge of state.dependencies) {
    const refs = prerequisites.get(edge.dependentId) ?? [];
    refs.push(edge.prerequisiteId);
    prerequisites.set(edge.dependentId, refs);
  }

  const draftItems: VersionDraftItem[] = items.map((item) => {
    const parentId = itemParentId(state, item.id);
    const systemId = systemIdsOf(state, item.id).sort(compareText)[0] ?? null;
    return {
      key: itemKey(item.id),
      name: item.name,
      goal: item.goal,
      type: item.type.length === 0 ? null : item.type,
      parent:
        parentId === null || parentId === version.id
          ? null
          : subtree.has(parentId)
            ? itemKey(parentId)
            : parentId,
      system: systemId === null ? null : `system-${systemId}`,
      criteria: item.criteria.map((criterion) => ({
        description: criterion.description,
        required: criterion.required,
      })),
      dependsOn: [...new Set(prerequisites.get(item.id) ?? [])]
        .filter((id) => state.items[id]?.deletedAt === null)
        .sort(compareText)
        .map((id) => (subtree.has(id) ? itemKey(id) : id)),
    };
  });

  const expectation = findExpectation(state, 'version', version.id)?.current ?? null;
  return {
    schemaVersion: VERSION_DRAFT_SCHEMA_VERSION,
    draftId: exportDraftId(version.id),
    version: version.id,
    delivery: version.description.trim().length === 0 ? null : version.description,
    expectation: expectation !== null && expectation.trim().length > 0 ? expectation : null,
    goals,
    systems,
    items: draftItems,
  };
}

// ---------------------------------------------------------------------------
// 草案缺口：最小、固定顺序、只提示不改命令
// ---------------------------------------------------------------------------

export type VersionDraftGapCode =
  | 'empty_draft'
  | 'duplicate_key'
  | 'unknown_version'
  | 'missing_delivery'
  | 'goal_without_item'
  | 'item_without_goal'
  | 'item_without_system'
  | 'item_without_required_criterion'
  | 'parent_cycle'
  | 'dependency_unknown'
  | 'dependency_cycle'
  | 'duplicate_existing_name'
  | 'too_many_structure_commands'
  | 'too_many_wiring_commands';

/**
 * 固定规则顺序：输出先按严重度（blocking 在前），再按这里的顺序。
 * 只保留「无法落地」或「落地后一定缺语义」的规则；其余一律 warning。
 */
const GAP_ORDER: readonly VersionDraftGapCode[] = [
  'empty_draft',
  'duplicate_key',
  'unknown_version',
  'missing_delivery',
  'goal_without_item',
  'item_without_goal',
  'item_without_system',
  'item_without_required_criterion',
  'parent_cycle',
  'dependency_unknown',
  'dependency_cycle',
  'duplicate_existing_name',
  'too_many_structure_commands',
  'too_many_wiring_commands',
];

const GAP_SEVERITY: Readonly<Record<VersionDraftGapCode, 'blocking' | 'warning'>> = {
  empty_draft: 'warning',
  duplicate_key: 'blocking',
  unknown_version: 'blocking',
  missing_delivery: 'warning',
  goal_without_item: 'warning',
  item_without_goal: 'warning',
  item_without_system: 'warning',
  item_without_required_criterion: 'warning',
  parent_cycle: 'blocking',
  dependency_unknown: 'blocking',
  dependency_cycle: 'blocking',
  duplicate_existing_name: 'warning',
  too_many_structure_commands: 'blocking',
  too_many_wiring_commands: 'blocking',
};

const GAP_INDEX = new Map(GAP_ORDER.map((code, index) => [code, index]));

export interface VersionDraftGap {
  code: VersionDraftGapCode;
  severity: 'blocking' | 'warning';
  message: string;
  /** 相关草案 key 或引用；无法定位为 null。 */
  entityKey: string | null;
}

function gap(
  code: VersionDraftGapCode,
  message: string,
  entityKey: string | null = null,
): VersionDraftGap {
  return { code, severity: GAP_SEVERITY[code], message, entityKey };
}

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicated.add(value);
    else seen.add(value);
  }
  return [...duplicated].sort(compareText);
}

function countBy(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

/** 单出边成环检测（父事项）：返回含重复首尾的环路径。 */
function findEdgeCycle(edges: ReadonlyMap<string, string>): string[] | null {
  const checked = new Set<string>();
  for (const start of [...edges.keys()].sort(compareText)) {
    if (checked.has(start)) continue;
    const path: string[] = [];
    const index = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined) {
      const at = index.get(current);
      if (at !== undefined) return [...path.slice(at), current];
      if (checked.has(current)) break;
      index.set(current, path.length);
      path.push(current);
      current = edges.get(current);
    }
    for (const node of path) checked.add(node);
  }
  return null;
}

/** 多出边成环检测（依赖）：返回含重复首尾的环路径。 */
function findDirectedCycle(edges: ReadonlyMap<string, readonly string[]>): string[] | null {
  const visited = new Set<string>();
  const stack: string[] = [];
  const index = new Map<string, number>();

  const visit = (node: string): string[] | null => {
    const at = index.get(node);
    if (at !== undefined) return [...stack.slice(at), node];
    if (visited.has(node)) return null;
    index.set(node, stack.length);
    stack.push(node);
    for (const next of [...(edges.get(node) ?? [])].sort(compareText)) {
      const found = visit(next);
      if (found !== null) return found;
    }
    stack.pop();
    index.delete(node);
    visited.add(node);
    return null;
  };

  for (const start of [...edges.keys()].sort(compareText)) {
    const found = visit(start);
    if (found !== null) return found;
  }
  return null;
}

function estimateWiringCommands(draft: VersionDraft): number {
  const moves = draft.items.filter((item) => item.parent !== null).length;
  const goalLinks = draft.goals.reduce((sum, goal) => sum + goal.items.length, 0);
  const systemLinks = draft.items.filter((item) => item.system !== null).length;
  const dependencies = draft.items.reduce((sum, item) => sum + item.dependsOn.length, 0);
  return moves + goalLinks + systemLinks + dependencies;
}

/**
 * 最小缺口集：只报告会让草案无法安全落地或值得注意的事实。
 * 纯函数：不写 state、不产生事件；blocking 由调用方决定是否阻止 apply。
 */
export function checkVersionDraft(
  state: ProjectState,
  draft: VersionDraft,
): VersionDraftGap[] {
  const gaps: VersionDraftGap[] = [];
  const push = (
    code: VersionDraftGapCode,
    message: string,
    entityKey: string | null = null,
  ): void => {
    gaps.push(gap(code, message, entityKey));
  };

  if (
    draft.goals.length === 0 &&
    draft.systems.length === 0 &&
    draft.items.length === 0 &&
    draft.delivery === null &&
    draft.expectation === null
  ) {
    push('empty_draft', '草案为空：没有目标、系统、事项，也没有交付或预期变更');
  }

  for (const [collection, keys] of [
    ['items', draft.items.map((item) => item.key)],
    ['systems', draft.systems.map((system) => system.key)],
    ['goals', draft.goals.map((goal) => goal.key)],
  ] as const) {
    for (const key of duplicates(keys)) {
      push('duplicate_key', `${collection} 的 key 重复：${key}`, `${collection}:${key}`);
    }
  }

  let version: VersionRecord | null = null;
  try {
    version = requireVersion(state, draft.version);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    push(
      'unknown_version',
      `目标版本无法解析：${draft.version}（${error.message}）`,
      draft.version,
    );
  }

  if (version !== null) {
    const delivery = draft.delivery ?? version.description;
    if (delivery.trim().length === 0) {
      push(
        'missing_delivery',
        `版本 ${version.name} 没有交付描述，草案也没有提供`,
        version.id,
      );
    }
  }

  // 未知引用统一记 dependency_unknown（父事项 / 系统 / 前置事项 / 目标挂载事项）：
  // 固定缺口码里没有单独的 unknown_*，按「草案依赖的实体不存在」归并。
  const itemKeys = new Set(draft.items.map((item) => item.key));
  const systemKeys = new Set(draft.systems.map((system) => system.key));
  const itemExists = (ref: string): boolean => state.items[ref]?.deletedAt === null;
  const systemExists = (ref: string): boolean => state.systems[ref]?.deletedAt === null;
  const goalItemKeys = new Set(draft.goals.flatMap((goal) => goal.items));

  for (const item of draft.items) {
    if (item.parent !== null && !itemKeys.has(item.parent) && !itemExists(item.parent)) {
      push(
        'dependency_unknown',
        `事项 ${item.key} 的父事项不存在：${item.parent}`,
        item.parent,
      );
    }
    if (item.system === null) {
      push('item_without_system', `事项 ${item.key} 没有系统归属：落地后仍需要补`, item.key);
    } else if (!systemKeys.has(item.system) && !systemExists(item.system)) {
      push('dependency_unknown', `事项 ${item.key} 的系统不存在：${item.system}`, item.system);
    }
    for (const ref of item.dependsOn) {
      if (!itemKeys.has(ref) && !itemExists(ref)) {
        push(
          'dependency_unknown',
          `事项 ${item.key} 的前置事项不存在：${ref}`,
          ref,
        );
      }
    }
    if (!item.criteria.some((criterion) => criterion.required)) {
      push(
        'item_without_required_criterion',
        `事项 ${item.key} 没有必要的验收条件：落地后无法通过验收`,
        item.key,
      );
    }
    if (!goalItemKeys.has(item.key)) {
      push('item_without_goal', `事项 ${item.key} 没有被任何目标挂载`, item.key);
    }
  }

  for (const goal of draft.goals) {
    if (goal.items.length === 0) {
      push('goal_without_item', `目标 ${goal.key} 没有挂载事项`, goal.key);
    }
    for (const ref of goal.items) {
      if (!itemKeys.has(ref) && !itemExists(ref)) {
        push('dependency_unknown', `目标 ${goal.key} 挂载的事项不存在：${ref}`, ref);
      }
    }
  }

  const parentEdges = new Map<string, string>();
  for (const item of draft.items) {
    if (item.parent !== null && itemKeys.has(item.parent)) {
      parentEdges.set(item.key, item.parent);
    }
  }
  const parentCycle = findEdgeCycle(parentEdges);
  if (parentCycle !== null) {
    push('parent_cycle', `父事项成环：${parentCycle.join(' → ')}`, parentCycle[0]!);
  }

  const dependencyEdges = new Map<string, string[]>();
  for (const item of draft.items) {
    const refs = item.dependsOn.filter((ref) => itemKeys.has(ref));
    if (refs.length > 0) dependencyEdges.set(item.key, refs);
  }
  const dependencyCycle = findDirectedCycle(dependencyEdges);
  if (dependencyCycle !== null) {
    push(
      'dependency_cycle',
      `依赖成环：${dependencyCycle.join(' → ')}`,
      dependencyCycle[0]!,
    );
  }

  // 同名：目标在版本内按名称复用，重名会让接线解析不唯一；系统 / 事项重名只提示。
  const reportNameCollisions = (
    kind: string,
    draftNames: readonly string[],
    existingNames: readonly string[],
    reuseBySameName: boolean,
  ): void => {
    const draftCounts = countBy(draftNames);
    const existingCounts = countBy(existingNames);
    for (const [name, count] of [...draftCounts].sort((a, b) => compareText(a[0], b[0]))) {
      const existing = existingCounts.get(name) ?? 0;
      if (count > 1) {
        push(
          'duplicate_existing_name',
          `草案内 ${count} 个${kind}同名：${name}`,
          `${kind}:${name}`,
        );
      } else if (existing > 1) {
        push(
          'duplicate_existing_name',
          `现有 ${existing} 个${kind}同名：${name}，解析不唯一`,
          `${kind}:${name}`,
        );
      } else if (existing === 1 && !reuseBySameName) {
        push(
          'duplicate_existing_name',
          `现有${kind}同名：${name}，落地后会再建一个`,
          `${kind}:${name}`,
        );
      }
    }
  };

  const existingGoalNames =
    version === null
      ? []
      : Object.values(state.goals)
          .filter(
            (goal) =>
              goal.status !== 'cancelled' &&
              goal.scope === 'version' &&
              goal.versionId === version.id,
          )
          .map((goal) => goal.name);
  reportNameCollisions(
    '目标',
    draft.goals.map((goal) => goal.name),
    existingGoalNames,
    true,
  );
  reportNameCollisions(
    '系统',
    draft.systems.map((system) => system.name),
    Object.values(state.systems)
      .filter((system) => system.deletedAt === null)
      .map((system) => system.name),
    false,
  );
  reportNameCollisions(
    '事项',
    draft.items.map((item) => item.name),
    Object.values(state.items)
      .filter((item) => item.deletedAt === null)
      .map((item) => item.name),
    false,
  );

  if (version !== null) {
    try {
      const structureCount = compileVersionDraftStructure(state, draft).length;
      if (structureCount > PLAN_COMMAND_LIMIT) {
        push(
          'too_many_structure_commands',
          `结构阶段 ${structureCount} 条命令，超过单批上限 ${PLAN_COMMAND_LIMIT}`,
        );
      }
      let wiringCount: number;
      try {
        wiringCount = compileVersionDraftWiring(state, draft).length;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        wiringCount = estimateWiringCommands(draft);
      }
      if (wiringCount > PLAN_COMMAND_LIMIT) {
        push(
          'too_many_wiring_commands',
          `接线阶段 ${wiringCount} 条命令，超过单批上限 ${PLAN_COMMAND_LIMIT}`,
        );
      }
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }

  // 同一 code + 同一引用只保留一条；blocking 在前，再按固定规则顺序。
  const unique = new Map<string, VersionDraftGap>();
  for (const entry of gaps) {
    const key = `${entry.code}\u0000${entry.entityKey ?? ''}`;
    if (!unique.has(key)) unique.set(key, entry);
  }
  return [...unique.values()].sort((a, b) => {
    const severity = (entry: VersionDraftGap): number =>
      entry.severity === 'blocking' ? 0 : 1;
    return (
      severity(a) - severity(b) ||
      (GAP_INDEX.get(a.code) ?? 0) - (GAP_INDEX.get(b.code) ?? 0) ||
      compareText(a.entityKey ?? '', b.entityKey ?? '') ||
      compareText(a.message, b.message)
    );
  });
}

/** 类型守卫：缺口是否是 blocking。 */
export function isBlockingDraftGap(entry: VersionDraftGap): boolean {
  return entry.severity === 'blocking';
}
