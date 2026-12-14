import { execute, type Command } from './commands.js';
import { findStructuralDeadlock } from './dependencies.js';
import { DomainError, type ErrorCode } from './errors.js';
import { ancestorItemIds, childItemIds, itemParentId, systemIdsOf } from './graph.js';
import type { CommandContext } from './runtime.js';
import { RISK_ITEM_TYPE } from './types.js';
import type { DependencyEdge, ProjectState, SystemLink } from './types.js';

/**
 * 变更集元信息：标识一组事件来自同一个变更集。
 * 只用于审计聚合，不是事件溯源主键，也不提供回滚。
 */
export interface PlanMeta {
  /** 客户端提供的变更集 id；写入事件保留键 `plan`，并成为 correlationId 的前缀。 */
  id: string;
  /** 为什么提交这组变更；可读原因，可为空。 */
  reason: string | null;
}

/** 从事件 payload 的保留键 `plan` 读取变更集元信息；非变更集事件返回 null。 */
export function planMetaOfEvent(event: {
  payload: Record<string, unknown>;
}): PlanMeta | null {
  const value = event.payload['plan'];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = record['id'];
  if (typeof id !== 'string' || id.length === 0) return null;
  const reason = record['reason'];
  return { id, reason: typeof reason === 'string' ? reason : null };
}

/** 同一 planId 只能应用一次；重复提交必须在执行任何命令前拒绝。 */
function assertPlanNotApplied(state: ProjectState, plan: PlanMeta | null): void {
  if (plan === null) return;
  const existing = state.events.find((event) => planMetaOfEvent(event)?.id === plan.id);
  if (existing) {
    throw new DomainError('DUPLICATE', `变更集 id 已存在：${plan.id}`, {
      planId: plan.id,
      existingRevision: existing.projectRevision,
    });
  }
}

/** 单条命令的事件摘要：只保留预览需要的字段，不复制完整 payload。 */
export interface PlanEventSummary {
  type: string;
  nodeId: string | null;
  projectRevision: number;
}

/** 单条命令的执行结果摘要。 */
export interface PlanStep {
  /** 在 commands 数组中的下标（0 开始）。 */
  index: number;
  type: Command['type'];
  /** 该命令提交后的项目 revision。 */
  revision: number;
  events: PlanEventSummary[];
}

/** 首个失败命令的定位信息；index 从 0 开始。 */
export interface PlanFailure {
  index: number;
  type: Command['type'];
  code: ErrorCode;
  message: string;
  details: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 变更集 diff：只比较事实集合，按 id 匹配
// ---------------------------------------------------------------------------

/** diff 覆盖的事实集合；顺序固定，CLI 与测试都依赖它。 */
export type PlanDiffCollection =
  | 'items'
  | 'systems'
  | 'versions'
  | 'goals'
  | 'dependencies'
  | 'systemLinks';

export type PlanDiffKind = 'added' | 'updated' | 'removed';

/** 单个字段的事实变化；added 没有 before，removed 没有 after。 */
export interface PlanDiffField {
  field: string;
  before: unknown;
  after: unknown;
}

export interface PlanDiffEntry {
  collection: PlanDiffCollection;
  /** 实体 id；边为 `from->to`。 */
  id: string;
  kind: PlanDiffKind;
  /** 稳定可读标签：实体用 name，边用 `from → to`。 */
  label: string;
  /**
   * added / removed：实体的完整事实快照（已排除簿记与进度字段）；
   * updated：只包含实际变化的字段。字段一律按名称排序。
   */
  fields: PlanDiffField[];
}

export interface PlanDiffGroup {
  collection: PlanDiffCollection;
  added: PlanDiffEntry[];
  updated: PlanDiffEntry[];
  removed: PlanDiffEntry[];
}

export interface PlanDiffSummary {
  added: number;
  updated: number;
  removed: number;
}

export interface PlanDiff {
  /** 只包含有变化的集合，顺序固定为 items / systems / versions / goals / dependencies / systemLinks。 */
  groups: PlanDiffGroup[];
  summary: PlanDiffSummary;
}

/**
 * 不参与 diff 的字段：
 * - `version` / `updatedAt` 是每次写入都会变的簿记字段，不代表业务事实；
 * - `measuredProgress` / `progress` 是进度值，审阅变更集时不作为实体事实变更，
 *   避免与派生进度混淆。
 * 派生读模型（progress / acceptance / blockedBy / ready …）本来就不在 ProjectState 里，
 * 因此这里只比较事实记录，天然不会把派生值算成变更。
 */
const BOOKKEEPING_FIELDS = ['version', 'updatedAt'] as const;

const ITEM_EXCLUDED_FIELDS = new Set<string>([...BOOKKEEPING_FIELDS, 'measuredProgress']);
const GOAL_EXCLUDED_FIELDS = new Set<string>([...BOOKKEEPING_FIELDS, 'progress']);
const DEFAULT_EXCLUDED_FIELDS = new Set<string>(BOOKKEEPING_FIELDS);

/** 固定排序：按 UTF-16 码元比较，不受运行环境 locale 影响。 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 键排序后的 JSON，用于对普通 JSON 事实做稳定深比较。 */
function canonical(value: unknown): string {
  const text = JSON.stringify(value, (_key, current: unknown) => {
    if (current !== null && typeof current === 'object' && !Array.isArray(current)) {
      const record = current as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .sort(compareText)
          .map((key) => [key, record[key]]),
      );
    }
    return current;
  });
  return text === undefined ? String(value) : text;
}

function asFacts(record: object): Record<string, unknown> {
  return record as Record<string, unknown>;
}

function snapshotFields(
  record: Record<string, unknown>,
  excluded: ReadonlySet<string>,
  kind: 'added' | 'removed',
): PlanDiffField[] {
  return Object.keys(record)
    .filter((field) => !excluded.has(field))
    .sort(compareText)
    .map((field) => ({
      field,
      before: kind === 'removed' ? record[field] : undefined,
      after: kind === 'added' ? record[field] : undefined,
    }));
}

function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  excluded: ReadonlySet<string>,
): PlanDiffField[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes: PlanDiffField[] = [];
  for (const field of names) {
    if (excluded.has(field)) continue;
    if (canonical(before[field]) === canonical(after[field])) continue;
    changes.push({ field, before: before[field], after: after[field] });
  }
  return changes.sort((a, b) => compareText(a.field, b.field));
}

const byEntryId = (a: PlanDiffEntry, b: PlanDiffEntry): number => compareText(a.id, b.id);

function makeEntry(
  collection: PlanDiffCollection,
  id: string,
  kind: PlanDiffKind,
  label: string,
  fields: PlanDiffField[],
): PlanDiffEntry {
  return { collection, id, kind, label, fields };
}

function diffRecords<T extends { id: string; name?: string }>(
  before: Record<string, T>,
  after: Record<string, T>,
  collection: PlanDiffCollection,
  excluded: ReadonlySet<string>,
): PlanDiffGroup | null {
  const added: PlanDiffEntry[] = [];
  const updated: PlanDiffEntry[] = [];
  const removed: PlanDiffEntry[] = [];
  const label = (record: T): string =>
    typeof record.name === 'string' && record.name.length > 0 ? record.name : record.id;

  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const previous = before[id];
    const next = after[id];
    // 引用未变直接跳过：只对真正受影响的 id 做字段级比较，不做整树 diff。
    if (previous === next) continue;
    if (previous === undefined && next !== undefined) {
      added.push(
        makeEntry(
          collection,
          id,
          'added',
          label(next),
          snapshotFields(asFacts(next), excluded, 'added'),
        ),
      );
      continue;
    }
    if (next === undefined && previous !== undefined) {
      removed.push(
        makeEntry(
          collection,
          id,
          'removed',
          label(previous),
          snapshotFields(asFacts(previous), excluded, 'removed'),
        ),
      );
      continue;
    }
    if (previous === undefined || next === undefined) continue;
    const fields = changedFields(asFacts(previous), asFacts(next), excluded);
    if (fields.length > 0) {
      updated.push(makeEntry(collection, id, 'updated', label(next), fields));
    }
  }

  added.sort(byEntryId);
  updated.sort(byEntryId);
  removed.sort(byEntryId);
  if (added.length + updated.length + removed.length === 0) return null;
  return { collection, added, updated, removed };
}

function diffEdges<T>(
  before: readonly T[],
  after: readonly T[],
  collection: PlanDiffCollection,
  keyOf: (edge: T) => string,
  fieldsOf: (edge: T, kind: 'added' | 'removed') => PlanDiffField[],
  labelOf: (key: string) => string,
): PlanDiffGroup | null {
  const previous = new Map(before.map((edge) => [keyOf(edge), edge]));
  const next = new Map(after.map((edge) => [keyOf(edge), edge]));
  const added: PlanDiffEntry[] = [];
  const removed: PlanDiffEntry[] = [];

  for (const key of new Set([...previous.keys(), ...next.keys()])) {
    const beforeEdge = previous.get(key);
    const afterEdge = next.get(key);
    if (beforeEdge !== undefined && afterEdge === undefined) {
      removed.push(
        makeEntry(collection, key, 'removed', labelOf(key), fieldsOf(beforeEdge, 'removed')),
      );
    } else if (beforeEdge === undefined && afterEdge !== undefined) {
      added.push(makeEntry(collection, key, 'added', labelOf(key), fieldsOf(afterEdge, 'added')));
    }
  }

  added.sort(byEntryId);
  removed.sort(byEntryId);
  if (added.length + removed.length === 0) return null;
  return { collection, added, updated: [], removed };
}

function dependencyFields(edge: DependencyEdge, kind: 'added' | 'removed'): PlanDiffField[] {
  return [
    {
      field: 'prerequisiteId',
      before: kind === 'removed' ? edge.prerequisiteId : undefined,
      after: kind === 'added' ? edge.prerequisiteId : undefined,
    },
    {
      field: 'dependentId',
      before: kind === 'removed' ? edge.dependentId : undefined,
      after: kind === 'added' ? edge.dependentId : undefined,
    },
  ];
}

function systemLinkFields(link: SystemLink, kind: 'added' | 'removed'): PlanDiffField[] {
  return [
    {
      field: 'itemId',
      before: kind === 'removed' ? link.itemId : undefined,
      after: kind === 'added' ? link.itemId : undefined,
    },
    {
      field: 'systemId',
      before: kind === 'removed' ? link.systemId : undefined,
      after: kind === 'added' ? link.systemId : undefined,
    },
  ];
}

/**
 * 计算两次事实状态之间的实体级变更集。
 * 纯函数、不构造读模型、不遍历父子树；相同输入永远得到相同输出。
 */
export function diffProjectState(before: ProjectState, after: ProjectState): PlanDiff {
  const groups = [
    diffRecords(before.items, after.items, 'items', ITEM_EXCLUDED_FIELDS),
    diffRecords(before.systems, after.systems, 'systems', DEFAULT_EXCLUDED_FIELDS),
    diffRecords(before.versions, after.versions, 'versions', DEFAULT_EXCLUDED_FIELDS),
    diffRecords(before.goals, after.goals, 'goals', GOAL_EXCLUDED_FIELDS),
    diffEdges(
      before.dependencies,
      after.dependencies,
      'dependencies',
      (edge) => `${edge.prerequisiteId}->${edge.dependentId}`,
      dependencyFields,
      (key) => key.replace('->', ' → '),
    ),
    diffEdges(
      before.systemLinks,
      after.systemLinks,
      'systemLinks',
      (link) => `${link.itemId}->${link.systemId}`,
      systemLinkFields,
      (key) => key.replace('->', ' → '),
    ),
  ].filter((group): group is PlanDiffGroup => group !== null);

  const summary: PlanDiffSummary = { added: 0, updated: 0, removed: 0 };
  for (const group of groups) {
    summary.added += group.added.length;
    summary.updated += group.updated.length;
    summary.removed += group.removed.length;
  }
  return { groups, summary };
}

export interface PlanSimulation {
  ok: boolean;
  /** 本次预演所属的变更集元信息；未携带 plan 的单命令 / 预演为 null。 */
  plan: PlanMeta | null;
  startRevision: number;
  /** 成功命令全部提交后的 revision；失败时是失败前已提交命令的 revision。 */
  finalRevision: number;
  steps: PlanStep[];
  failure: PlanFailure | null;
  /**
   * 起始状态到最终状态的事实级变更集。
   * 失败时是失败命令之前的中间状态 diff，仅用于定位问题，不得据此落库。
   */
  diff: PlanDiff;
  /**
   * 成功命令执行后的最终状态；失败时是失败命令之前的中间状态。
   * 调用方只能在 ok === true 时落库，失败时的部分状态不得持久化。
   */
  state: ProjectState;
}

/**
 * 纯函数批量预演：按顺序复用 execute，遇到第一条失败命令立即停止。
 * 不做 I/O，也不修改传入的 state；revision 与事件由 execute 正常生成，
 * 因此成功 N 条命令会让 revision 增加 N（每条命令各自 commit），而不是 +1。
 */
export function simulatePlan(
  state: ProjectState,
  commands: readonly Command[],
  ctx: CommandContext,
): PlanSimulation {
  const plan = ctx.plan ?? null;
  assertPlanNotApplied(state, plan);
  let current = state;
  const steps: PlanStep[] = [];

  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index]!;
    try {
      const result = execute(current, command, ctx);
      current = result.state;
      steps.push({
        index,
        type: command.type,
        revision: result.state.project.revision,
        events: result.events.map((event) => ({
          type: event.type,
          nodeId: event.nodeId,
          projectRevision: event.projectRevision,
        })),
      });
    } catch (error) {
      // 只有领域拒绝被当作「计划可预期地失败」；其它异常继续抛出，避免掩盖实现缺陷。
      if (!(error instanceof DomainError)) throw error;
      return {
        ok: false,
        plan,
        startRevision: state.project.revision,
        finalRevision: current.project.revision,
        steps,
        failure: {
          index,
          type: command.type,
          code: error.code,
          message: error.message,
          details: error.details,
        },
        diff: diffProjectState(state, current),
        state: current,
      };
    }
  }

  return {
    ok: true,
    plan,
    startRevision: state.project.revision,
    finalRevision: current.project.revision,
    steps,
    failure: null,
    diff: diffProjectState(state, current),
    state: current,
  };
}

// ---------------------------------------------------------------------------
// 变更集骨架：从当前状态解析真实 ID，只生成结构性命令
// ---------------------------------------------------------------------------

export type PlanTargetKind = 'item' | 'system' | 'version';

export interface PlanTarget {
  id: string;
  kind: PlanTargetKind;
  name: string;
}

/**
 * 目标引用支持 id 或唯一名称（事项 / 系统 / 版本统一查找）。
 * 不存在与重名都在这里 fail fast，绝不回退到猜测。
 */
export function resolvePlanTarget(state: ProjectState, ref: string): PlanTarget {
  const target = ref.trim();
  if (target.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '目标不能为空', {});
  }

  const byId: PlanTarget[] = [];
  const item = state.items[target];
  if (item) byId.push({ id: item.id, kind: 'item', name: item.name });
  const system = state.systems[target];
  if (system) byId.push({ id: system.id, kind: 'system', name: system.name });
  const version = state.versions[target];
  if (version) byId.push({ id: version.id, kind: 'version', name: version.name });
  if (byId.length > 1) {
    throw new DomainError('DUPLICATE', `目标 id 不唯一：「${target}」`, {
      target,
      candidates: byId,
    });
  }
  if (byId.length === 1) {
    const found = byId[0]!;
    const record =
      found.kind === 'item'
        ? state.items[found.id]
        : found.kind === 'system'
          ? state.systems[found.id]
          : state.versions[found.id];
    if (record?.deletedAt != null) {
      throw new DomainError('NODE_NOT_FOUND', `目标已删除：「${target}」`, { target });
    }
    return found;
  }

  const matches: PlanTarget[] = [
    ...Object.values(state.items)
      .filter((record) => record.deletedAt === null && record.name === target)
      .map((record) => ({ id: record.id, kind: 'item' as const, name: record.name })),
    ...Object.values(state.systems)
      .filter((record) => record.deletedAt === null && record.name === target)
      .map((record) => ({ id: record.id, kind: 'system' as const, name: record.name })),
    ...Object.values(state.versions)
      .filter((record) => record.deletedAt === null && record.name === target)
      .map((record) => ({ id: record.id, kind: 'version' as const, name: record.name })),
  ];
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `目标名称不唯一：「${target}」`, {
      target,
      candidates: matches,
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `目标不存在：「${target}」`, { target });
}

/** 骨架里所有占位内容都以 TODO 开头，避免看起来像已经做出的业务决定。 */
const TODO_PREFIX = 'TODO: ';

function todoRiskCommand(state: ProjectState): Command {
  return {
    type: 'create_node',
    parentId: state.project.rootId,
    input: {
      name: `${TODO_PREFIX}风险名称`,
      type: RISK_ITEM_TYPE,
      goal: `${TODO_PREFIX}风险描述`,
      metadata: {
        severity: 'medium',
        mitigation: `${TODO_PREFIX}应对措施`,
        todo: true,
      },
    },
  };
}

function todoItemCommand(
  parentId: string,
  name: string,
  extra: { type?: string; goal?: string } = {},
): Command {
  return {
    type: 'create_node',
    parentId,
    input: {
      name: `${TODO_PREFIX}${name}`,
      ...(extra.type ? { type: extra.type } : {}),
      ...(extra.goal ? { goal: `${TODO_PREFIX}${extra.goal}` } : {}),
      metadata: { todo: true },
    },
  };
}

function versionDraft(state: ProjectState, versionId: string): Command[] {
  return [
    todoItemCommand(versionId, '事项名称', { goal: '一句话目标' }),
    todoItemCommand(versionId, '里程碑名称', { type: 'milestone', goal: '达成标准' }),
    {
      type: 'create_goal',
      scope: 'version',
      versionId,
      name: `${TODO_PREFIX}版本目标`,
      content: `${TODO_PREFIX}本版本要达成的结果`,
      kind: 'implementation',
    },
    todoRiskCommand(state),
  ];
}

function itemDraft(state: ProjectState, itemId: string): Command[] {
  const item = state.items[itemId]!;
  const commands: Command[] = [
    {
      type: 'add_criterion',
      nodeId: item.id,
      description: `${TODO_PREFIX}验收条件（可度量）`,
    },
  ];

  const versionId = ancestorItemIds(state, item.id).find((id) => state.versions[id] !== undefined);
  commands.push({
    type: 'create_goal',
    ...(versionId
      ? { scope: 'version' as const, versionId }
      : { scope: 'longterm' as const }),
    name: `${TODO_PREFIX}目标名称`,
    content: `${TODO_PREFIX}目标内容`,
    kind: 'implementation',
    itemIds: [item.id],
  });

  // 只有在没有歧义时才挂系统：多个系统时交给用户选择，不猜。
  const systems = Object.values(state.systems).filter((record) => record.deletedAt === null);
  const linkedSystems = new Set(systemIdsOf(state, item.id));
  if (systems.length === 1 && !linkedSystems.has(systems[0]!.id)) {
    commands.push({ type: 'link_system', nodeId: item.id, systemId: systems[0]!.id });
  }

  // 依赖只连接同级的相邻前序事项；若会成环或死锁则跳过，保证骨架一定能预演。
  const parentId = itemParentId(state, item.id) ?? state.project.rootId;
  const siblings = childItemIds(state, parentId);
  const index = siblings.indexOf(item.id);
  const previousId = index > 0 ? siblings[index - 1] : undefined;
  if (previousId !== undefined) {
    const edge: DependencyEdge = { prerequisiteId: previousId, dependentId: item.id };
    const exists = state.dependencies.some(
      (current) =>
        current.prerequisiteId === edge.prerequisiteId &&
        current.dependentId === edge.dependentId,
    );
    const deadlock = findStructuralDeadlock({
      ...state,
      dependencies: [...state.dependencies, edge],
    });
    if (!exists && deadlock === null) commands.push({ type: 'add_dependency', ...edge });
  }

  commands.push(todoRiskCommand(state));
  return commands;
}

function systemDraft(state: ProjectState, systemId: string): Command[] {
  return [
    {
      type: 'add_criterion',
      nodeId: systemId,
      description: `${TODO_PREFIX}验收条件（可度量）`,
    },
    {
      type: 'create_goal',
      scope: 'longterm',
      systemId,
      name: `${TODO_PREFIX}目标名称`,
      content: `${TODO_PREFIX}目标内容`,
      kind: 'implementation',
    },
    todoRiskCommand(state),
  ];
}

/**
 * 从当前状态生成变更集骨架：
 * - 版本：补事项 / 里程碑、版本目标、风险；
 * - 事项：补验收条件、目标、唯一可确定的系统归属、同级前序依赖、风险；
 * - 系统：补验收条件、长线目标、风险。
 *
 * 只生成结构性命令，绝不生成 complete / cancel / delete 这类不可逆操作。
 * 所有引用的实体 ID 都从 state 解析；无法唯一确定的关系宁可不生成。
 */
export function draftPlanFor(state: ProjectState, target: string): Command[] {
  const resolved = resolvePlanTarget(state, target);
  switch (resolved.kind) {
    case 'version':
      return versionDraft(state, resolved.id);
    case 'item':
      return itemDraft(state, resolved.id);
    case 'system':
      return systemDraft(state, resolved.id);
  }
}
