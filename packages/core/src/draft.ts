import {
  ALIGNMENT_CLAUSE_LIMIT,
  isAlignmentKey,
  latestAlignment,
} from './alignment.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { findExpectation } from './evolution.js';
import { descendantItemIds, itemParentId, systemIdsOf } from './graph.js';
import { PLAN_COMMAND_LIMIT, planMetaOfEvent, type PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import { createSystemContext, type CommandContext } from './runtime.js';
import type {
  GoalKind,
  GoalRecord,
  ItemRecord,
  ProjectState,
  ProposalDiffSummary,
  SystemRecord,
  VersionRecord,
} from './types.js';

/**
 * 版本草案：把「一个版本要怎么长出来」写成文件，先校验，再分两阶段落地。
 *
 * 两阶段不是原子的：
 * - structure：建目标 / 系统 / 事项（含验收条件），是新增实体的阶段；
 * - wiring：按当前状态补父事项、目标挂载、系统归属与依赖，只生成缺失命令。
 *
 * 新建实体的 id 由命令层生成，草案里只认稳定 key；落地时把
 * `metadata.draftKey = { draftId, key }` 写进系统 / 事项，后续增量据此找回真实 id。
 * 目标没有 metadata，按「版本 + 名称」唯一解析。
 */
export const VERSION_DRAFT_SCHEMA_VERSION = 'version-draft/v1';

/** 系统 / 事项上记录草案来源的 metadata 键；增量阶段靠它找回真实 id。 */
export const VERSION_DRAFT_METADATA_KEY = 'draftKey';

/** 早期草案标记；只读兼容，不再写入。 */
const LEGACY_VERSION_DRAFT_METADATA_KEY = 'versionDraft';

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
  /**
   * 该目标服务哪些版本子句（对账子句 key；没有对账时为 delivery）。
   * 只是生成期注解：声明是待复核映射，不是覆盖证明，也不进入落地命令。
   */
  serves?: string[];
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
  /** 生成草案时的项目 revision；旧草案可以没有，缺失时不做基线提醒。 */
  baseRevision?: number;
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

/** 可选 revision：缺失（undefined / null）不写字段；出现时必须是非负整数。 */
function optionalRevision(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid(`${field} 必须是非负整数`, { field, value });
  }
  return value;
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

/**
 * serves 是可选注解：缺省保持缺省（旧草案兼容），声明时按对账子句 key 规则校验。
 * 去重后最多 ALIGNMENT_CLAUSE_LIMIT 条。
 */
function parseServes(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalid(`${field} 必须是字符串数组`, { field });
  const seen = new Set<string>();
  const serves: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const key = requireText(value[index], `${field}[${index}]`, KEY_LIMIT);
    if (!isAlignmentKey(key)) {
      throw invalid(
        `${field}[${index}] 不是合法子句 key：${key}（字母、数字、点、下划线、连字符，最长 64）`,
        { field: `${field}[${index}]`, key },
      );
    }
    if (seen.has(key)) continue;
    seen.add(key);
    serves.push(key);
  }
  if (serves.length > ALIGNMENT_CLAUSE_LIMIT) {
    throw invalid(`${field} 最多 ${ALIGNMENT_CLAUSE_LIMIT} 条`, {
      field,
      length: serves.length,
    });
  }
  return serves;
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
  const serves = parseServes(record['serves'], `${field}.serves`);
  return {
    key: requireText(record['key'], `${field}.key`, KEY_LIMIT),
    name: requireText(record['name'], `${field}.name`, NAME_LIMIT),
    content: requireText(record['content'], `${field}.content`, CONTENT_LIMIT),
    kind: kind ?? 'implementation',
    items: stringList(record['items'], `${field}.items`),
    ...(serves === undefined ? {} : { serves }),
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
  const baseRevision = optionalRevision(record['baseRevision'], 'baseRevision');
  return {
    schemaVersion: VERSION_DRAFT_SCHEMA_VERSION,
    draftId,
    version: requireText(record['version'], 'version', NAME_LIMIT),
    ...(baseRevision === undefined ? {} : { baseRevision }),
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
  const value =
    record.metadata[VERSION_DRAFT_METADATA_KEY] ??
    record.metadata[LEGACY_VERSION_DRAFT_METADATA_KEY];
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

// ---------------------------------------------------------------------------
// 草案差异与增量：只补差异，不复制树，不生成删除
// ---------------------------------------------------------------------------

export type VersionDraftDiffKind = 'goal' | 'system' | 'item';

export interface VersionDraftDiffEntry {
  kind: VersionDraftDiffKind;
  /** 草案 key；缺失条目是落地时记录的 draftKey。 */
  key: string;
  name: string;
  /** 现有实体 id；新增条目为 null。 */
  id: string | null;
  /** 漂移字段（固定顺序）；新增 / 缺失条目为空数组。 */
  changes: string[];
}

export interface VersionDraftDiff {
  draftId: string;
  versionId: string;
  /** 草案有、现状没有的条目。 */
  added: VersionDraftDiffEntry[];
  /** 两边都有但字段不一致的条目。 */
  drifted: VersionDraftDiffEntry[];
  /** 已按 draftKey 落地、但草案里已删掉的条目：只报告，不删除。 */
  missing: VersionDraftDiffEntry[];
}

/** 增量变更集的 planId：同一 revision 只应用一次。 */
export function versionDraftUpdatePlanId(
  draft: Pick<VersionDraft, 'draftId'>,
  revision: number,
): string {
  return `draft:${draft.draftId}:update:${revision}`;
}

/** 该项目里是否已有草案落地的系统 / 事项（draftKey）；有就走增量，不再新建树。 */
export function hasVersionDraftEntities(state: ProjectState, draftId: string): boolean {
  const marked = (record: { deletedAt: string | null; metadata: Record<string, unknown> }) =>
    record.deletedAt === null && markerOf(record)?.draftId === draftId;
  return (
    Object.values(state.systems).some(marked) || Object.values(state.items).some(marked)
  );
}

/** 草案内 key 与目标名称必须唯一：匹配靠它们，重复就无法稳定解析。 */
function assertUniqueDraftKeys(draft: VersionDraft): void {
  const checkKeys = (label: string, keys: readonly string[]): void => {
    const seen = new Set<string>();
    for (const key of keys) {
      if (seen.has(key)) {
        throw new DomainError('DUPLICATE', `草案${label} key 重复：${key}`, { key });
      }
      seen.add(key);
    }
  };
  checkKeys('目标', draft.goals.map((goal) => goal.key));
  checkKeys('系统', draft.systems.map((system) => system.key));
  checkKeys('事项', draft.items.map((item) => item.key));

  const names = new Set<string>();
  for (const goal of draft.goals) {
    if (names.has(goal.name)) {
      throw new DomainError('DUPLICATE', `草案目标名称重复：${goal.name}`, {
        name: goal.name,
      });
    }
    names.add(goal.name);
  }
}

function sameIdSet(left: Iterable<string>, right: Iterable<string>): boolean {
  const a = new Set(left);
  const b = new Set(right);
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/** 草案引用 → 已存在实体的 id；未落地时为 null（增量跳过，不猜）。 */
function knownItemId(
  state: ProjectState,
  ref: string,
  ids: ReadonlyMap<string, string>,
): string | null {
  const fromDraft = ids.get(ref);
  if (fromDraft !== undefined) return fromDraft;
  const existing = state.items[ref];
  return existing !== undefined && existing.deletedAt === null ? existing.id : null;
}

function knownSystemId(
  state: ProjectState,
  ref: string,
  ids: ReadonlyMap<string, string>,
): string | null {
  const fromDraft = ids.get(ref);
  if (fromDraft !== undefined) return fromDraft;
  const existing = state.systems[ref];
  return existing !== undefined && existing.deletedAt === null ? existing.id : null;
}

/** 差异比较用：未落地引用保留占位，保证「草案声明了但现状没有」一定显示为漂移。 */
function diffItemRef(
  state: ProjectState,
  ref: string,
  ids: ReadonlyMap<string, string>,
): string {
  return knownItemId(state, ref, ids) ?? `draft:${ref}`;
}

function diffSystemRef(
  state: ProjectState,
  ref: string,
  ids: ReadonlyMap<string, string>,
): string {
  return knownSystemId(state, ref, ids) ?? `draft:${ref}`;
}

interface DraftMatches {
  goals: Map<string, GoalRecord>;
  systems: Map<string, SystemRecord>;
  items: Map<string, ItemRecord>;
}

/**
 * 按 draftKey 匹配系统 / 事项，目标按版本内唯一名称匹配。
 * 同一 key 对应多个实体、目标重名都直接抛 DUPLICATE（blocking），绝不猜。
 */
function matchDraftEntities(
  state: ProjectState,
  version: VersionRecord,
  draft: VersionDraft,
): DraftMatches {
  const goals = new Map<string, GoalRecord>();
  for (const goal of draft.goals) {
    const found = findGoalForDraft(state, version.id, goal.name);
    if (found !== null) goals.set(goal.key, found);
  }
  const systems = new Map<string, SystemRecord>();
  for (const system of draft.systems) {
    const found = findMarked(state.systems, draft.draftId, system.key);
    if (found !== null) systems.set(system.key, found);
  }
  const items = new Map<string, ItemRecord>();
  for (const item of draft.items) {
    const found = findMarked(state.items, draft.draftId, item.key);
    if (found !== null) items.set(item.key, found);
  }
  return { goals, systems, items };
}

/**
 * 草案与现状的差异：按 draftKey 匹配出新增 / 漂移 / 缺失。
 * 只读：不写 state、不产生事件；缺失条目只报告，不生成删除。
 * 目标没有 metadata，只按版本内唯一名称匹配。
 */
export function diffVersionDraft(state: ProjectState, draft: VersionDraft): VersionDraftDiff {
  assertUniqueDraftKeys(draft);
  const version = requireVersion(state, draft.version);
  const matches = matchDraftEntities(state, version, draft);
  const itemIds = new Map([...matches.items].map(([key, item]) => [key, item.id]));
  const systemIds = new Map([...matches.systems].map(([key, system]) => [key, system.id]));

  const added: VersionDraftDiffEntry[] = [];
  const drifted: VersionDraftDiffEntry[] = [];

  for (const goal of draft.goals) {
    const found = matches.goals.get(goal.key);
    if (found === undefined) {
      added.push({ kind: 'goal', key: goal.key, name: goal.name, id: null, changes: [] });
      continue;
    }
    const changes: string[] = [];
    if (found.content !== goal.content) changes.push('content');
    if (found.kind !== goal.kind) changes.push('kind');
    const desiredItems = goal.items.map((ref) => diffItemRef(state, ref, itemIds));
    if (!sameIdSet(desiredItems, found.itemIds)) changes.push('items');
    if (changes.length > 0) {
      drifted.push({ kind: 'goal', key: goal.key, name: goal.name, id: found.id, changes });
    }
  }

  for (const system of draft.systems) {
    const found = matches.systems.get(system.key);
    if (found === undefined) {
      added.push({
        kind: 'system',
        key: system.key,
        name: system.name,
        id: null,
        changes: [],
      });
      continue;
    }
    if (found.name !== system.name) {
      drifted.push({
        kind: 'system',
        key: system.key,
        name: system.name,
        id: found.id,
        changes: ['name'],
      });
    }
  }

  for (const item of draft.items) {
    const found = matches.items.get(item.key);
    if (found === undefined) {
      added.push({ kind: 'item', key: item.key, name: item.name, id: null, changes: [] });
      continue;
    }
    const changes: string[] = [];
    if (found.name !== item.name) changes.push('name');
    if (found.goal !== item.goal) changes.push('goal');
    if (item.type !== null && found.type !== item.type) changes.push('type');
    const desiredParent =
      item.parent === null ? version.id : diffItemRef(state, item.parent, itemIds);
    if (itemParentId(state, found.id) !== desiredParent) changes.push('parent');
    const desiredSystems =
      item.system === null ? [] : [diffSystemRef(state, item.system, systemIds)];
    if (!sameIdSet(desiredSystems, systemIdsOf(state, found.id))) changes.push('system');
    const desiredDependencies = item.dependsOn.map((ref) =>
      diffItemRef(state, ref, itemIds),
    );
    const currentDependencies = state.dependencies
      .filter((edge) => edge.dependentId === found.id)
      .map((edge) => edge.prerequisiteId);
    if (!sameIdSet(desiredDependencies, currentDependencies)) changes.push('dependsOn');
    if (changes.length > 0) {
      drifted.push({ kind: 'item', key: item.key, name: item.name, id: found.id, changes });
    }
  }

  const draftItemKeys = new Set(draft.items.map((item) => item.key));
  const draftSystemKeys = new Set(draft.systems.map((system) => system.key));
  const missing: VersionDraftDiffEntry[] = [];
  for (const system of Object.values(state.systems)) {
    if (system.deletedAt !== null) continue;
    const marker = markerOf(system);
    if (marker === null || marker.draftId !== draft.draftId) continue;
    if (draftSystemKeys.has(marker.key)) continue;
    missing.push({
      kind: 'system',
      key: marker.key,
      name: system.name,
      id: system.id,
      changes: [],
    });
  }
  for (const item of Object.values(state.items)) {
    if (item.deletedAt !== null) continue;
    const marker = markerOf(item);
    if (marker === null || marker.draftId !== draft.draftId) continue;
    if (draftItemKeys.has(marker.key)) continue;
    missing.push({ kind: 'item', key: marker.key, name: item.name, id: item.id, changes: [] });
  }
  missing.sort(
    (a, b) =>
      compareText(a.kind, b.kind) ||
      compareText(a.key, b.key) ||
      compareText(a.id ?? '', b.id ?? ''),
  );

  return { draftId: draft.draftId, versionId: version.id, added, drifted, missing };
}

/**
 * 增量落地：对比现状只生成最小命令。
 *
 * - 只生成 create / update_node / update_goal / move_node / link_system / unlink_system /
 *   link_goal_item / unlink_goal_item / add_dependency / remove_dependency 等补差命令；
 * - 不生成任何删除命令：草案里删掉的条目只由 diff 报告；
 * - 新建实体的 id 由命令层生成，同一批里无法引用，因此新实体的父子 / 系统 / 依赖
 *   只会带上当前可解析的部分，剩余接线在下一次应用补齐；
 * - 目标按版本内唯一名称匹配，重名直接 DUPLICATE。
 */
export function compileVersionDraftIncremental(
  state: ProjectState,
  draft: VersionDraft,
): Command[] {
  assertUniqueDraftKeys(draft);
  const version = requireVersion(state, draft.version);
  const matches = matchDraftEntities(state, version, draft);
  const itemIds = new Map([...matches.items].map(([key, item]) => [key, item.id]));
  const systemIds = new Map([...matches.systems].map(([key, system]) => [key, system.id]));
  const goalIds = new Map([...matches.goals].map(([key, goal]) => [key, goal.id]));

  const commands: Command[] = [];

  if (draft.delivery !== null && version.description !== draft.delivery) {
    commands.push({
      type: 'update_node',
      nodeId: version.id,
      patch: { goal: draft.delivery },
    });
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
    const found = matches.goals.get(goal.key);
    if (found === undefined) {
      const itemRefs: string[] = [];
      const seen = new Set<string>();
      for (const ref of goal.items) {
        const id = knownItemId(state, ref, itemIds);
        if (id !== null && !seen.has(id)) {
          seen.add(id);
          itemRefs.push(id);
        }
      }
      commands.push({
        type: 'create_goal',
        scope: 'version',
        versionId: version.id,
        name: goal.name,
        content: goal.content,
        kind: goal.kind,
        ...(itemRefs.length === 0 ? {} : { itemIds: itemRefs }),
      });
      continue;
    }
    const patch: { content?: string; kind?: GoalKind } = {};
    if (found.content !== goal.content) patch.content = goal.content;
    if (found.kind !== goal.kind) patch.kind = goal.kind;
    if (Object.keys(patch).length > 0) {
      commands.push({
        type: 'update_goal',
        goalId: found.id,
        patch,
        reason: `草案 ${draft.draftId}`,
      });
    }
  }

  for (const system of draft.systems) {
    const found = matches.systems.get(system.key);
    if (found === undefined) {
      commands.push({
        type: 'create_node',
        parentId: version.id,
        input: {
          name: system.name,
          type: 'system',
          metadata: markerMetadata(draft.draftId, system.key),
        },
      });
      continue;
    }
    if (found.name !== system.name) {
      commands.push({
        type: 'update_node',
        nodeId: found.id,
        patch: { name: system.name },
      });
    }
  }

  for (const item of draft.items) {
    const found = matches.items.get(item.key);
    if (found === undefined) {
      const parentId =
        item.parent === null
          ? version.id
          : (knownItemId(state, item.parent, itemIds) ?? version.id);
      const systemId =
        item.system === null ? null : knownSystemId(state, item.system, systemIds);
      commands.push({
        type: 'create_node',
        parentId,
        input: {
          name: item.name,
          ...(item.goal.length === 0 ? {} : { goal: item.goal }),
          ...(item.type === null ? {} : { type: item.type }),
          criteria: item.criteria.map((criterion) => ({
            description: criterion.description,
            required: criterion.required,
          })),
          metadata: markerMetadata(draft.draftId, item.key),
          ...(systemId === null ? {} : { systemIds: [systemId] }),
        },
      });
      continue;
    }

    const patch: { name?: string; goal?: string; type?: string } = {};
    if (found.name !== item.name) patch.name = item.name;
    if (found.goal !== item.goal) patch.goal = item.goal;
    if (item.type !== null && found.type !== item.type) patch.type = item.type;
    if (Object.keys(patch).length > 0) {
      commands.push({ type: 'update_node', nodeId: found.id, patch });
    }

    const parentId =
      item.parent === null ? version.id : knownItemId(state, item.parent, itemIds);
    if (parentId !== null) {
      if (parentId === found.id) {
        throw new DomainError('INVALID_ARGUMENT', `事项不能以自身为父事项：${item.key}`, {
          draftId: draft.draftId,
          key: item.key,
        });
      }
      if (itemParentId(state, found.id) !== parentId) {
        commands.push({ type: 'move_node', nodeId: found.id, newParentId: parentId });
      }
    }

    const currentSystemIds = systemIdsOf(state, found.id);
    if (item.system === null) {
      for (const systemId of [...currentSystemIds].sort(compareText)) {
        commands.push({ type: 'unlink_system', nodeId: found.id, systemId });
      }
    } else {
      const desiredSystemId = knownSystemId(state, item.system, systemIds);
      if (desiredSystemId !== null) {
        for (const systemId of [...currentSystemIds].sort(compareText)) {
          if (systemId !== desiredSystemId) {
            commands.push({ type: 'unlink_system', nodeId: found.id, systemId });
          }
        }
        if (!currentSystemIds.includes(desiredSystemId)) {
          commands.push({
            type: 'link_system',
            nodeId: found.id,
            systemId: desiredSystemId,
          });
        }
      }
    }

    const existingPrerequisites = state.dependencies
      .filter((edge) => edge.dependentId === found.id)
      .map((edge) => edge.prerequisiteId);
    const existingSet = new Set(existingPrerequisites);
    const desiredPrerequisites: string[] = [];
    const desiredSet = new Set<string>();
    let unresolved = false;
    for (const ref of item.dependsOn) {
      const id = knownItemId(state, ref, itemIds);
      if (id === null) {
        unresolved = true;
        continue;
      }
      if (id === found.id) {
        throw new DomainError('INVALID_ARGUMENT', `事项不能依赖自身：${item.key}`, {
          draftId: draft.draftId,
          key: item.key,
        });
      }
      if (desiredSet.has(id)) continue;
      desiredSet.add(id);
      desiredPrerequisites.push(id);
    }
    if (!unresolved) {
      for (const prerequisiteId of [...existingSet].sort(compareText)) {
        if (!desiredSet.has(prerequisiteId)) {
          commands.push({
            type: 'remove_dependency',
            prerequisiteId,
            dependentId: found.id,
          });
        }
      }
    }
    for (const prerequisiteId of desiredPrerequisites) {
      if (!existingSet.has(prerequisiteId)) {
        commands.push({ type: 'add_dependency', prerequisiteId, dependentId: found.id });
      }
    }
  }

  for (const goal of draft.goals) {
    const goalId = goalIds.get(goal.key);
    if (goalId === undefined) continue;
    const record = state.goals[goalId]!;
    const current = new Set(record.itemIds);
    const desired: string[] = [];
    const desiredSet = new Set<string>();
    let unresolved = false;
    for (const ref of goal.items) {
      const id = knownItemId(state, ref, itemIds);
      if (id === null) {
        unresolved = true;
        continue;
      }
      if (desiredSet.has(id)) continue;
      desiredSet.add(id);
      desired.push(id);
    }
    if (!unresolved) {
      for (const nodeId of [...current].sort(compareText)) {
        if (!desiredSet.has(nodeId)) {
          commands.push({ type: 'unlink_goal_item', goalId, nodeId });
        }
      }
    }
    for (const nodeId of desired) {
      if (!current.has(nodeId)) {
        commands.push({ type: 'link_goal_item', goalId, nodeId });
      }
    }
  }

  return commands;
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
    baseRevision: state.project.revision,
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
  | 'stale_base'
  | 'missing_delivery'
  | 'unknown_clause'
  | 'goal_without_clause'
  | 'clause_unserved'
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
  'stale_base',
  'missing_delivery',
  'unknown_clause',
  'goal_without_clause',
  'clause_unserved',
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
  stale_base: 'warning',
  missing_delivery: 'warning',
  unknown_clause: 'warning',
  goal_without_clause: 'warning',
  clause_unserved: 'warning',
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
 * 草案的 serves 声明对当前子句集的覆盖情况。
 *
 * - 子句集始终取最新对账：有对账用对账子句，否则退回 delivery 单子句；
 *   对账是否过期不在这里另造规则（过期已有显式状态）；
 * - 只读、纯函数；版本无法解析时返回空集合，由 check 的 unknown_version 报告；
 * - 声明是待复核映射，不是覆盖证明：这里只描述缺口，不做门禁。
 */
export interface VersionDraftClauseCoverage {
  /** 当前子句 key，固定排序。 */
  clauses: string[];
  /** 有目标 serves 声明的子句 key。 */
  served: string[];
  /** 没有目标 serves 声明的子句 key。 */
  unserved: string[];
  /** serves 里不存在于当前子句集的 key（去重、固定排序）。 */
  unknown: string[];
  /** 没有声明任何 serves 的目标 key。 */
  goalsWithoutClause: string[];
}

export function versionDraftClauseCoverage(
  state: ProjectState,
  draft: VersionDraft,
): VersionDraftClauseCoverage {
  let version: VersionRecord | null = null;
  try {
    version = resolveVersion(state, draft.version);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
  }
  if (version === null) {
    return { clauses: [], served: [], unserved: [], unknown: [], goalsWithoutClause: [] };
  }

  const latest = latestAlignment(state, version.id);
  const clauses =
    latest === null
      ? ['delivery']
      : [...new Set(latest.clauses.map((clause) => clause.key))].sort(compareText);
  const clauseSet = new Set(clauses);
  const served = new Set<string>();
  const unknown = new Set<string>();
  const goalsWithoutClause: string[] = [];
  for (const goal of draft.goals) {
    const serves = goal.serves ?? [];
    if (serves.length === 0) {
      goalsWithoutClause.push(goal.key);
      continue;
    }
    for (const key of serves) {
      if (clauseSet.has(key)) served.add(key);
      else unknown.add(key);
    }
  }
  return {
    clauses,
    served: clauses.filter((key) => served.has(key)),
    unserved: clauses.filter((key) => !served.has(key)),
    unknown: [...unknown].sort(compareText),
    goalsWithoutClause,
  };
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

  // 基线只是提醒：项目级 revision 变化频繁，不伪装成冲突检测；并发仍由 expectedRevision 保证。
  if (draft.baseRevision !== undefined && draft.baseRevision !== state.project.revision) {
    push(
      'stale_base',
      `草案基线 revision ${draft.baseRevision} 与当前 revision ${state.project.revision} 不一致：重新拉 draft context 或确认差异；不阻断落地`,
    );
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

    // serves 覆盖：全部为 warning；声明是待复核映射，不是覆盖证明，不阻断 apply。
    const coverage = versionDraftClauseCoverage(state, draft);
    for (const key of coverage.unknown) {
      push(
        'unknown_clause',
        `草案引用了不存在的子句：${key}；声明是待复核映射，不是覆盖证明，不阻断落地`,
        key,
      );
    }
    for (const goalKey of coverage.goalsWithoutClause) {
      push(
        'goal_without_clause',
        `目标 ${goalKey} 没有声明 serves：无法确认它服务于哪个版本子句；声明是待复核映射，不是覆盖证明，不阻断落地`,
        goalKey,
      );
    }
    for (const key of coverage.unserved) {
      push(
        'clause_unserved',
        `子句 ${key} 没有被任何目标声明服务；声明是待复核映射，不是覆盖证明，不阻断落地`,
        key,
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

// ---------------------------------------------------------------------------
// 版本草案 → 一条提案：按阶段只成案，不批准、不应用
// ---------------------------------------------------------------------------

export type VersionDraftProposalMode = VersionDraftPhase | 'incremental';

export type VersionDraftProposalFindingSource = 'phase' | 'draft' | 'limit' | 'plan';

/** 提案编译的 findings：统一 code / severity / message，附带来源与定位。 */
export interface VersionDraftProposalFinding {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  source: VersionDraftProposalFindingSource;
  entityKey: string | null;
  commandIndex: number | null;
  entityId: string | null;
}

export interface CompileVersionDraftProposalOptions {
  /** 阶段；默认 structure。新草案只允许 structure，wiring 要求结构阶段已应用。 */
  phase?: VersionDraftPhase;
  /** 提案 id；缺省由草案与阶段派生。 */
  proposalId?: string;
  /** 提案 planId；缺省派生自 proposalId，且始终与落地 planId 分离。 */
  planId?: string;
  /** 提案原因；缺省使用「草案 <draftId> <phase> 提案」。 */
  reason?: string;
  intent?: string;
  /** 预演上下文；缺省使用核心默认 agent 上下文。 */
  context?: CommandContext;
  /** 提案基线 revision；缺省为当前项目 revision。 */
  expectedRevision?: number;
}

export interface VersionDraftProposalSummary {
  proposalId: string;
  /** 提案自身的 planId，和落地 planId（draft:<draftId>:<phase> / update:<rev>）分离。 */
  planId: string;
  baselineRevision: number;
  draftId: string;
  versionId: string | null;
  phase: VersionDraftPhase;
  mode: VersionDraftProposalMode;
  /** 该阶段落地时使用的 planId；仅用于区分展示，不写入提案。 */
  landingPlanId: string | null;
  commandCount: number;
  commands: Command[];
  blocking: number;
  warning: number;
  findings: VersionDraftProposalFinding[];
}

export type CompileVersionDraftProposalResult =
  | (VersionDraftProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      diff: ProposalDiffSummary;
    })
  | (VersionDraftProposalSummary & { ok: false });

/** 结果类型别名，便于调用方按领域名引用。 */
export type VersionDraftProposalResult = CompileVersionDraftProposalResult;

function proposalFinding(
  code: string,
  severity: 'blocking' | 'warning',
  message: string,
  source: VersionDraftProposalFindingSource,
  fields: Partial<
    Pick<VersionDraftProposalFinding, 'entityKey' | 'commandIndex' | 'entityId'>
  > = {},
): VersionDraftProposalFinding {
  return {
    code,
    severity,
    message,
    source,
    entityKey: fields.entityKey ?? null,
    commandIndex: fields.commandIndex ?? null,
    entityId: fields.entityId ?? null,
  };
}

function gapToProposalFinding(entry: VersionDraftGap): VersionDraftProposalFinding {
  return proposalFinding(entry.code, entry.severity, entry.message, 'draft', {
    entityKey: entry.entityKey,
  });
}

function planFindingToProposalFinding(
  entry: PlanCheckFinding,
): VersionDraftProposalFinding {
  return proposalFinding(entry.code, entry.severity, entry.message, 'plan', {
    commandIndex: entry.commandIndex,
    entityId: entry.entityId,
  });
}

/** 固定排序：blocking 在前；同严重度保留来源顺序，不依赖 locale。 */
function sortProposalFindings(
  findings: readonly VersionDraftProposalFinding[],
): VersionDraftProposalFinding[] {
  return findings
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      const severity =
        (left.entry.severity === 'blocking' ? 0 : 1) -
        (right.entry.severity === 'blocking' ? 0 : 1);
      return severity || left.index - right.index;
    })
    .map(({ entry }) => entry);
}

function countBlocking(findings: readonly VersionDraftProposalFinding[]): {
  blocking: number;
  warning: number;
} {
  const blocking = findings.filter((entry) => entry.severity === 'blocking').length;
  return { blocking, warning: findings.length - blocking };
}

function defaultProposalPlanId(proposalId: string): string {
  // 提案 id 以 proposal: 开头时可直接复用；否则加前缀，避免撞上 draft:<id>:<phase> 落地 planId。
  return proposalId.startsWith('proposal:') ? proposalId : `proposal:${proposalId}`;
}

/**
 * 把版本草案按阶段编译成一条提案（record_proposal），只成案，不批准、不应用。
 *
 * 分工：
 * - 缺口校验复用 checkVersionDraft；有 blocking 时只返回 findings，不构造提案；
 * - 新草案默认只允许 structure；wiring 要求结构阶段已应用；
 * - 已有 draftKey（或结构阶段已应用）时改走 compileVersionDraftIncremental，
 *   一条提案只补差异；
 * - 命令检查与预演复用 buildRecordProposalCommand（不复制 checkPlan / simulatePlan 规则）；
 * - 提案 planId 与落地 planId 分离，待批提案不会被误判成已应用阶段。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由命令层的 record_proposal 把关。
 */
export function compileVersionDraftProposal(
  state: ProjectState,
  draft: VersionDraft,
  options: CompileVersionDraftProposalOptions = {},
): CompileVersionDraftProposalResult {
  const phase = options.phase ?? 'structure';
  if (phase !== 'structure' && phase !== 'wiring') {
    throw invalid(`草案提案阶段只能是 structure 或 wiring：${String(phase)}`, {
      field: 'phase',
      value: phase,
    });
  }

  const proposalId =
    options.proposalId === undefined
      ? `proposal:draft:${draft.draftId}:${phase}`
      : options.proposalId.trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：options.proposalId 不能为空', { field: 'proposalId' });
  }

  const rawPlanId = options.planId === undefined ? undefined : options.planId.trim();
  if (options.planId !== undefined && (rawPlanId ?? '').length === 0) {
    throw invalid('提案 planId 不能为空', { field: 'planId' });
  }
  const planId = rawPlanId ?? defaultProposalPlanId(proposalId);

  const baselineRevision = options.expectedRevision ?? state.project.revision;
  let versionId: string | null = null;
  try {
    versionId = requireVersion(state, draft.version).id;
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
  }

  const structurePlanId = versionDraftPlanId(draft, 'structure');
  const hasDraftKey = hasVersionDraftEntities(state, draft.draftId);
  let structureApplied = phaseApplied(state, structurePlanId) || hasDraftKey;
  if (!structureApplied && versionId !== null) {
    try {
      structureApplied = compileVersionDraftStructure(state, draft).length === 0;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }

  const mode: VersionDraftProposalMode =
    hasDraftKey || (phase === 'structure' && structureApplied)
      ? 'incremental'
      : phase;

  const landingPlanId =
    mode === 'structure'
      ? structurePlanId
      : mode === 'wiring'
        ? versionDraftPlanId(draft, 'wiring')
        : versionDraftUpdatePlanId(draft, state.project.revision);

  if (
    planId === structurePlanId ||
    planId === versionDraftPlanId(draft, 'wiring') ||
    planId === versionDraftUpdatePlanId(draft, state.project.revision)
  ) {
    throw invalid(`提案 planId 必须与落地 planId 分离：${planId}`, {
      field: 'planId',
      planId,
      landingPlanId,
    });
  }

  // 命令上限按当前实际编译阶段判断；checkVersionDraft 的两阶段上限只用于 draft check。
  const draftGaps = checkVersionDraft(state, draft).filter(
    (entry) =>
      entry.code !== 'too_many_structure_commands' &&
      entry.code !== 'too_many_wiring_commands',
  );
  const findingsBeforeCompile: VersionDraftProposalFinding[] = draftGaps.map(
    gapToProposalFinding,
  );

  if (phase === 'wiring' && !structureApplied) {
    findingsBeforeCompile.unshift(
      proposalFinding(
        'phase_not_applied',
        'blocking',
        '结构阶段尚未应用：不能先成案接线阶段（--phase wiring）。' +
          `下一步：先运行 rdhub draft propose <文件> --phase structure，` +
          `再 rdhub plan approve <提案> 与 rdhub plan apply <提案>，之后才能 --phase wiring；本次不生成提案。`,
        'phase',
      ),
    );
  }

  const initialFindings = sortProposalFindings(findingsBeforeCompile);
  const initialCounts = countBlocking(initialFindings);
  const baseSummary = (): VersionDraftProposalSummary => ({
    proposalId,
    planId,
    baselineRevision,
    draftId: draft.draftId,
    versionId,
    phase,
    mode,
    landingPlanId,
    commandCount: 0,
    commands: [],
    blocking: initialCounts.blocking,
    warning: initialCounts.warning,
    findings: initialFindings,
  });

  if (initialCounts.blocking > 0) {
    return { ok: false, ...baseSummary() };
  }

  let commands: Command[];
  try {
    if (mode === 'structure') {
      commands = compileVersionDraftStructure(state, draft);
    } else if (mode === 'wiring') {
      commands = compileVersionDraftWiring(state, draft);
    } else {
      commands = compileVersionDraftIncremental(state, draft);
    }
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    const failure = proposalFinding(error.code, 'blocking', error.message, 'draft');
    const findings = sortProposalFindings([...initialFindings, failure]);
    const counts = countBlocking(findings);
    return {
      ok: false,
      ...baseSummary(),
      blocking: counts.blocking,
      warning: counts.warning,
      findings,
    };
  }

  const commandFindings: VersionDraftProposalFinding[] = [];
  if (commands.length === 0) {
    commandFindings.push(
      proposalFinding(
        'empty_plan',
        'blocking',
        `当前阶段（${mode}）没有可成案的命令：草案与现状已一致，未生成提案`,
        'limit',
      ),
    );
  } else if (commands.length > PROPOSAL_COMMAND_LIMIT) {
    const code =
      mode === 'structure'
        ? 'too_many_structure_commands'
        : phase === 'wiring'
          ? 'too_many_wiring_commands'
          : 'too_many_commands';
    const label =
      mode === 'structure'
        ? '结构阶段'
        : mode === 'wiring'
          ? '接线阶段'
          : phase === 'wiring'
            ? '接线阶段（增量）'
            : '增量';
    commandFindings.push(
      proposalFinding(
        code,
        'blocking',
        `${label} ${commands.length} 条命令，超过提案上限 ${PROPOSAL_COMMAND_LIMIT} 条：` +
          '请按阶段（structure / wiring）分别提议，或拆分草案后再试；本次不生成提案',
        'limit',
      ),
    );
  }

  if (commandFindings.length > 0) {
    const findings = sortProposalFindings([...initialFindings, ...commandFindings]);
    const counts = countBlocking(findings);
    return {
      ok: false,
      ...baseSummary(),
      commandCount: commands.length,
      commands,
      blocking: counts.blocking,
      warning: counts.warning,
      findings,
    };
  }

  const reason =
    options.reason === undefined
      ? `草案 ${draft.draftId} ${phase} 提案`
      : options.reason.trim();
  const context =
    options.context ??
    createSystemContext({ actor: { id: 'draft-propose', type: 'agent' } });
  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason,
      ...(options.intent === undefined ? {} : { intent: options.intent }),
      commands,
      expectedRevision: baselineRevision,
    },
    context,
  );

  const planFindings = built.findings.map(planFindingToProposalFinding);
  const findings = sortProposalFindings([...initialFindings, ...planFindings]);
  const counts = countBlocking(findings);
  const summary: VersionDraftProposalSummary = {
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    draftId: draft.draftId,
    versionId,
    phase,
    mode,
    landingPlanId,
    commandCount: commands.length,
    commands,
    blocking: counts.blocking,
    warning: counts.warning,
    findings,
  };

  if (!built.ok) {
    return { ok: false, ...summary };
  }
  return {
    ok: true,
    ...summary,
    command: built.command,
    diff: built.diff,
  };
}
