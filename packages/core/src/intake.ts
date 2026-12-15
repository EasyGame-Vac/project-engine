import type { BriefVersionQa } from './brief.js';
import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { findExpectation } from './evolution.js';
import {
  ancestorItemIds,
  childItemIds,
  descendantItemIds,
  itemParentId,
} from './graph.js';
import type {
  LifecycleStatus,
  ProjectState,
  RiskSeverity,
  VersionRecord,
} from './types.js';
import { RISK_ITEM_TYPE } from './types.js';

/**
 * 意图上下文协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件。
 */
export const INTAKE_SCHEMA_VERSION = 'intake/v1' as const;

/** 固定类型顺序：同一命中长度下按这个顺序输出。 */
export type IntakeEntityKind = 'item' | 'system' | 'version' | 'goal' | 'risk';

export const INTAKE_ENTITY_KINDS: readonly IntakeEntityKind[] = [
  'item',
  'system',
  'version',
  'goal',
  'risk',
];

/** 命中来源；同一实体可能同时命中多种来源。 */
export type IntakeMatchSource = 'name' | 'token' | 'tag';

const MATCH_SOURCE_ORDER: readonly IntakeMatchSource[] = ['name', 'token', 'tag'];

/** 单条命中：只保留可解释的匹配依据，不假装理解语义。 */
export interface IntakeEntityMatch {
  kind: IntakeEntityKind;
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 最长命中长度（字符数）；用于固定排序。 */
  score: number;
  /** 命中来源，按 name / token / tag 固定顺序。 */
  matchedBy: IntakeMatchSource[];
  /** 命中词元，长度倒序、同长按文本排序。 */
  matchedTerms: string[];
}

export interface IntakeVersionGoal {
  id: string;
  name: string;
  content: string;
  status: LifecycleStatus;
}

export interface IntakeVersionRisk {
  id: string;
  name: string;
  severity: RiskSeverity | null;
  mitigation: string | null;
}

/** 未确认的版本 Q&A：讨论中的问题，不作为结论。 */
export interface IntakeVersionQa {
  id: string;
  question: string;
  answer: string;
  relatedRef: string;
}

/** 版本上下文：预期、版本目标、开放风险与未确认 Q&A。 */
export interface IntakeVersionContext {
  versionId: string;
  versionName: string;
  expectation: string | null;
  goals: IntakeVersionGoal[];
  openRisks: IntakeVersionRisk[];
  unconfirmedQa: IntakeVersionQa[];
}

export interface IntakeContext {
  schemaVersion: typeof INTAKE_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定，CLI 注入 project.updatedAt。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  /** 规范化后的意图文本（已 trim）。 */
  intent: string;
  /** 固定排序后的全部命中；Web 按 kind 分组。 */
  entities: IntakeEntityMatch[];
  /** false 时 entities 为空数组，表示显式「未匹配任何实体」。 */
  matched: boolean;
  /** 显式指定或唯一命中的版本；多个版本命中时为 null，不猜。 */
  versionId: string | null;
  /** 没有确定版本时为 null，绝不套用其它版本的上下文。 */
  version: IntakeVersionContext | null;
}

export interface BuildIntakeOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /**
   * 显式限定版本范围（id 或唯一名称）。
   * 不传时只在意图唯一命中一个版本时启用版本上下文；多版本命中保持 null。
   */
  version?: string;
  /**
   * 调用方读取并注入的版本 Q&A；core 只保留未确认且属于当前版本的条目。
   * 不传等价于没有 Q&A，不读数据库也不发网络请求。
   */
  versionQa?: readonly BriefVersionQa[];
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
}

const KIND_RANK: Record<IntakeEntityKind, number> = {
  item: 0,
  system: 1,
  version: 2,
  goal: 3,
  risk: 4,
};

/** 固定排序：按 UTF-16 码元比较，不受运行环境 locale 影响。 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 意图词元：按空白与常见中英文标点切分，只保留长度 ≥ 2 的词元。
 * 不做分词、不做同义词推断；无法解释的命中一律不产生。
 */
function tokenize(intent: string): string[] {
  const parts = intent.split(/[\s,，、。.;；:：!！?？()（）[\]【】{}<>《》"'“”‘’/\\|+&_-]+/);
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of parts) {
    const token = part.trim();
    if (token.length < 2 || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

/** metadata.tags：只认字符串数组，长度 < 2 的标签不参与匹配，避免单字噪声。 */
function metadataTags(metadata: Record<string, unknown> | undefined): string[] {
  const value = metadata?.['tags'];
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const tag = entry.trim();
    if (tag.length < 2 || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

interface Candidate {
  kind: IntakeEntityKind;
  id: string;
  name: string;
  status: LifecycleStatus;
  tags: string[];
}

function candidatesOf(state: ProjectState): Candidate[] {
  const candidates: Candidate[] = [];

  for (const item of Object.values(state.items)) {
    if (item.deletedAt !== null) continue;
    candidates.push({
      kind: item.type === RISK_ITEM_TYPE ? 'risk' : 'item',
      id: item.id,
      name: item.name,
      status: item.status,
      tags: metadataTags(item.metadata),
    });
  }
  for (const system of Object.values(state.systems)) {
    if (system.deletedAt !== null) continue;
    candidates.push({
      kind: 'system',
      id: system.id,
      name: system.name,
      status: system.status,
      tags: metadataTags(system.metadata),
    });
  }
  for (const version of Object.values(state.versions)) {
    if (version.deletedAt !== null) continue;
    candidates.push({
      kind: 'version',
      id: version.id,
      name: version.name,
      status: version.status,
      tags: metadataTags(version.metadata),
    });
  }
  for (const goal of Object.values(state.goals ?? {})) {
    if (goal.status === 'cancelled') continue;
    candidates.push({
      kind: 'goal',
      id: goal.id,
      name: goal.name,
      status: goal.status,
      tags: [],
    });
  }

  return candidates;
}

/**
 * 确定性匹配：
 * - 实体全名出现在意图中；
 * - 长度 ≥ 2 的意图词元出现在实体名称中；
 * - 意图中包含 metadata.tags 中的标签。
 *
 * 同一实体可能命中多条词元；score 取最长命中长度，matchedTerms 全部保留。
 * 重名实体各自独立命中，不做「猜一个」的合并。
 */
function matchCandidate(
  candidate: Candidate,
  intent: string,
  tokens: readonly string[],
): IntakeEntityMatch | null {
  const name = candidate.name.trim();
  if (name.length < 2) return null;

  const sources = new Set<IntakeMatchSource>();
  const terms = new Set<string>();

  if (intent.includes(name)) {
    sources.add('name');
    terms.add(name);
  }

  for (const token of tokens) {
    // 与全名相同的情况已经由 name 命中覆盖，不重复记来源。
    if (token === name) continue;
    if (name.includes(token)) {
      sources.add('token');
      terms.add(token);
    }
  }

  for (const tag of candidate.tags) {
    if (intent.includes(tag)) {
      sources.add('tag');
      terms.add(tag);
    }
  }

  if (terms.size === 0) return null;

  const matchedTerms = [...terms].sort(
    (a, b) => b.length - a.length || compareText(a, b),
  );
  return {
    kind: candidate.kind,
    id: candidate.id,
    name: candidate.name,
    status: candidate.status,
    score: matchedTerms[0]!.length,
    matchedBy: MATCH_SOURCE_ORDER.filter((source) => sources.has(source)),
    matchedTerms,
  };
}

/** 固定排序：命中长度倒序 → 类型顺序 → id。 */
function compareMatches(a: IntakeEntityMatch, b: IntakeEntityMatch): number {
  return (
    b.score - a.score ||
    KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
    compareText(a.id, b.id)
  );
}

/** 版本解析：先按 id，再按唯一名称；不存在 / 重名都 fail fast。 */
function resolveVersion(state: ProjectState, ref: string): VersionRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '版本不能为空', {});
  }

  const byId = state.versions[target];
  if (byId) {
    if (byId.deletedAt !== null) {
      throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, { target });
    }
    return byId;
  }

  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((a, b) => compareText(a.id, b.id));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
}

/** 版本上下文：范围与版本开工包同一口径，只读、固定排序。 */
function buildVersionContext(
  state: ProjectState,
  version: VersionRecord,
  versionQa: readonly BriefVersionQa[] | undefined,
  derived: DerivedOptions | undefined,
): IntakeVersionContext {
  const expectation = findExpectation(state, 'version', version.id)?.current ?? null;

  const goals: IntakeVersionGoal[] = Object.values(state.goals ?? {})
    .filter(
      (goal) =>
        goal.status !== 'cancelled' &&
        goal.scope === 'version' &&
        goal.versionId === version.id,
    )
    .sort((a, b) => compareText(a.id, b.id))
    .map((goal) => ({
      id: goal.id,
      name: goal.name,
      content: goal.content,
      status: goal.status,
    }));

  const goalIds = new Set(goals.map((goal) => goal.id));
  const scopeIds = new Set([version.id, ...descendantItemIds(state, version.id)]);
  const calculator = new ProjectCalculator(state, derived);
  const openRisks: IntakeVersionRisk[] = calculator
    .risks()
    .filter(
      (risk) =>
        risk.open &&
        (scopeIds.has(risk.id) ||
          risk.relatedItemIds.some((id) => scopeIds.has(id)) ||
          risk.relatedGoalIds.some((id) => goalIds.has(id))),
    )
    .sort((a, b) => compareText(a.id, b.id))
    .map((risk) => ({
      id: risk.id,
      name: risk.name,
      severity: risk.severity,
      mitigation: risk.mitigation,
    }));

  const unconfirmedQa: IntakeVersionQa[] = (versionQa ?? [])
    .filter((entry) => entry.versionId === version.id && !entry.confirmed)
    .sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || compareText(a.id, b.id),
    )
    .map((entry) => ({
      id: entry.id,
      question: entry.question,
      answer: entry.answer,
      relatedRef: entry.relatedRef ?? '',
    }));

  return {
    versionId: version.id,
    versionName: version.name,
    expectation,
    goals,
    openRisks,
    unconfirmedQa,
  };
}

/**
 * 构建意图上下文：只读、纯函数、可解释。
 *
 * - 事项 / 系统 / 版本 / 目标 / 风险按全名、长度 ≥ 2 的词元与 metadata.tags 匹配；
 * - 按命中长度、类型顺序、id 固定排序，重名实体全部保留，不猜一个；
 * - 版本上下文只来自显式 --version 或唯一命中的版本；多版本命中显式为 null；
 * - 未知字段保持空数组 / null，空意图是显式空态；
 * - 不写回 state、不产生事件、不改 revision。
 */
export function buildIntakeContext(
  state: ProjectState,
  intent: string,
  options: BuildIntakeOptions,
): IntakeContext {
  const text = intent.trim();
  const tokens = tokenize(text);
  const entities = candidatesOf(state)
    .map((candidate) => matchCandidate(candidate, text, tokens))
    .filter((match): match is IntakeEntityMatch => match !== null)
    .sort(compareMatches);

  const version =
    options.version === undefined
      ? inferVersion(state, entities)
      : resolveVersion(state, options.version);

  return {
    schemaVersion: INTAKE_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    intent: text,
    entities,
    matched: entities.length > 0,
    versionId: version?.id ?? null,
    version:
      version === undefined
        ? null
        : buildVersionContext(state, version, options.versionQa, options.derived),
  };
}

/** 唯一命中的版本才启用版本上下文；零个或多个都返回 undefined，不猜。 */
function inferVersion(
  state: ProjectState,
  entities: readonly IntakeEntityMatch[],
): VersionRecord | undefined {
  const ids = new Set(
    entities.filter((entry) => entry.kind === 'version').map((entry) => entry.id),
  );
  if (ids.size !== 1) return undefined;
  const id = [...ids][0]!;
  const version = state.versions[id];
  return version === undefined || version.deletedAt !== null ? undefined : version;
}

// ---------------------------------------------------------------------------
// 意图范围：把命中实体展开成审查范围（与开工包 / 计划目标范围同口径）
// ---------------------------------------------------------------------------

/**
 * 意图范围：命中实体展开后的 id 并集。
 *
 * 展开口径与开工包 / 计划目标范围一致：
 * - 事项：子树 + 所属版本 + 挂载目标 + 关联系统 + 相关风险；
 * - 版本：版本子树 + 版本目标 + 关联系统 + 相关风险；
 * - 系统：系统 + 关联事项及其版本 + 挂载目标 + 相关风险；
 * - 目标：目标自身 + 挂载事项及其祖先（含所属版本）+ 版本 / 系统；
 * - 风险：风险自身 + 关联事项及其祖先 + 挂载目标。
 *
 * 传入多个状态时取并集：计划新建的实体只存在于预演后的状态，不能因此漏判。
 * 只用于审查提示，不写回 state，也不改变任何命令的合法性。
 */
export interface IntakeScope {
  /** 范围实体 id 并集（事项 / 版本 / 系统 / 目标 / 风险）。 */
  ids: ReadonlySet<string>;
  /** 需要检查是否被计划触及的版本目标；固定排序。 */
  versionGoalIds: readonly string[];
}

/** 事项所属的版本（沿父链向上找第一个版本容器）；不在版本下时为 null。 */
function versionOfItem(state: ProjectState, itemId: string): string | null {
  const seen = new Set<string>([itemId]);
  let cursor = itemParentId(state, itemId);
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    if (state.versions[cursor] !== undefined) return cursor;
    cursor = state.items[cursor] === undefined ? null : itemParentId(state, cursor);
  }
  return null;
}

function collectVersionItemIds(state: ProjectState, versionId: string): string[] {
  const out: string[] = [];
  const stack = [...childItemIds(state, versionId)];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined) break;
    out.push(id);
    stack.push(...childItemIds(state, id));
  }
  return out;
}

function metadataStringIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/** 与开工包风险范围同口径：风险自身、metadata.relatedItemIds 或挂载目标命中范围。 */
function riskIdsForScope(
  state: ProjectState,
  itemIds: ReadonlySet<string>,
  goalIds: ReadonlySet<string>,
): Set<string> {
  const ids = new Set<string>();
  for (const item of Object.values(state.items)) {
    if (item.deletedAt !== null || item.type !== RISK_ITEM_TYPE) continue;
    if (itemIds.has(item.id)) {
      ids.add(item.id);
      continue;
    }
    if (metadataStringIds(item.metadata['relatedItemIds']).some((id) => itemIds.has(id))) {
      ids.add(item.id);
      continue;
    }
    const mounted = Object.values(state.goals).some(
      (goal) =>
        goal.status !== 'cancelled' &&
        goal.itemIds.includes(item.id) &&
        goalIds.has(goal.id),
    );
    if (mounted) ids.add(item.id);
  }
  return ids;
}

function goalIdsForItems(state: ProjectState, itemIds: ReadonlySet<string>): Set<string> {
  const ids = new Set<string>();
  for (const goal of Object.values(state.goals)) {
    if (goal.itemIds.some((id) => itemIds.has(id))) ids.add(goal.id);
  }
  return ids;
}

function systemIdsForItems(state: ProjectState, itemIds: ReadonlySet<string>): Set<string> {
  const ids = new Set<string>();
  for (const link of state.systemLinks) {
    if (itemIds.has(link.itemId) && state.systems[link.systemId]?.deletedAt === null) {
      ids.add(link.systemId);
    }
  }
  return ids;
}

/** 事项范围：子树 + 所属版本 + 挂载目标 + 关联系统 + 相关风险。 */
function addItemScope(state: ProjectState, itemId: string, ids: Set<string>): void {
  const itemIds = new Set([itemId, ...descendantItemIds(state, itemId)]);
  for (const id of itemIds) ids.add(id);
  const versionId = versionOfItem(state, itemId);
  if (versionId !== null) ids.add(versionId);
  const goalIds = goalIdsForItems(state, itemIds);
  for (const id of goalIds) ids.add(id);
  for (const id of systemIdsForItems(state, itemIds)) ids.add(id);
  for (const id of riskIdsForScope(state, itemIds, goalIds)) ids.add(id);
}

/** 版本范围：版本子树 + 版本目标 + 关联系统 + 相关风险。 */
function addVersionScope(state: ProjectState, versionId: string, ids: Set<string>): void {
  ids.add(versionId);
  const itemIds = new Set(collectVersionItemIds(state, versionId));
  for (const id of itemIds) ids.add(id);
  const goalIds = goalIdsForItems(state, itemIds);
  for (const goal of Object.values(state.goals)) {
    if (goal.versionId === versionId) goalIds.add(goal.id);
  }
  for (const id of goalIds) ids.add(id);
  for (const id of systemIdsForItems(state, itemIds)) ids.add(id);
  for (const id of riskIdsForScope(state, itemIds, goalIds)) ids.add(id);
}

/** 系统范围：系统 + 关联事项及其版本 + 挂载目标 + 相关风险。 */
function addSystemScope(state: ProjectState, systemId: string, ids: Set<string>): void {
  ids.add(systemId);
  const itemIds = new Set(
    state.systemLinks.filter((link) => link.systemId === systemId).map((link) => link.itemId),
  );
  for (const id of itemIds) {
    ids.add(id);
    const versionId = versionOfItem(state, id);
    if (versionId !== null) ids.add(versionId);
  }
  const goalIds = goalIdsForItems(state, itemIds);
  for (const goal of Object.values(state.goals)) {
    if (goal.systemId === systemId) goalIds.add(goal.id);
  }
  for (const id of goalIds) ids.add(id);
  for (const id of riskIdsForScope(state, itemIds, goalIds)) ids.add(id);
}

/** 目标范围：目标自身、挂载事项及其祖先；祖先链会补齐所属版本。 */
function addGoalScope(state: ProjectState, goalId: string, ids: Set<string>): void {
  ids.add(goalId);
  const goal = state.goals[goalId];
  if (goal === undefined) return;
  if (goal.versionId !== null) ids.add(goal.versionId);
  if (goal.systemId !== null) ids.add(goal.systemId);
  for (const itemId of goal.itemIds) {
    addItemScope(state, itemId, ids);
    for (const ancestorId of ancestorItemIds(state, itemId)) ids.add(ancestorId);
  }
}

/** 风险范围：风险自身、关联事项及其祖先、挂载目标。 */
function addRiskScope(state: ProjectState, riskId: string, ids: Set<string>): void {
  addItemScope(state, riskId, ids);
  const risk = state.items[riskId];
  if (risk === undefined) return;
  for (const itemId of metadataStringIds(risk.metadata['relatedItemIds'])) {
    addItemScope(state, itemId, ids);
    for (const ancestorId of ancestorItemIds(state, itemId)) ids.add(ancestorId);
  }
  for (const goal of Object.values(state.goals)) {
    if (goal.itemIds.includes(riskId)) addGoalScope(state, goal.id, ids);
  }
}

/**
 * 与计划目标范围同口径：事项 / 系统 / 版本三种目标共用一套展开。
 * 只向 ids 追加，不读也不写其它状态。
 */
export function addTargetScope(
  state: ProjectState,
  target: { id: string; kind: 'item' | 'system' | 'version' },
  ids: Set<string>,
): void {
  if (target.kind === 'item') addItemScope(state, target.id, ids);
  else if (target.kind === 'version') addVersionScope(state, target.id, ids);
  else addSystemScope(state, target.id, ids);
}

/** 版本目标：意图直接命中的版本目标 + 唯一命中版本的上下文目标。 */
function versionGoalIdsOf(states: readonly ProjectState[], context: IntakeContext): string[] {
  const ids = new Set<string>();
  const first = states[0]!;
  for (const entity of context.entities) {
    if (entity.kind !== 'goal') continue;
    const goal = first.goals[entity.id];
    if (goal !== undefined && goal.status !== 'cancelled' && goal.scope === 'version') {
      ids.add(goal.id);
    }
  }
  for (const goal of context.version?.goals ?? []) ids.add(goal.id);
  return [...ids].sort(compareText);
}

/**
 * 解析意图范围：对每个命中实体按类型展开，再对所有状态取并集。
 * 没有命中时返回空范围，由调用方决定如何提示，不在这里猜测。
 */
export function buildIntakeScope(
  states: readonly ProjectState[],
  context: IntakeContext,
): IntakeScope {
  if (states.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '意图范围至少需要一个项目状态', {});
  }
  const ids = new Set<string>();
  for (const state of states) {
    for (const entity of context.entities) {
      switch (entity.kind) {
        case 'item':
        case 'system':
        case 'version':
          addTargetScope(state, { id: entity.id, kind: entity.kind }, ids);
          break;
        case 'goal':
          addGoalScope(state, entity.id, ids);
          break;
        case 'risk':
          addRiskScope(state, entity.id, ids);
          break;
      }
    }
  }
  return { ids, versionGoalIds: versionGoalIdsOf(states, context) };
}
