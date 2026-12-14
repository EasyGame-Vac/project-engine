import { execute, type Command } from './commands.js';
import { DomainError, type ErrorCode } from './errors.js';
import type { CommandContext } from './runtime.js';
import type { DependencyEdge, ProjectState, SystemLink } from './types.js';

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
    startRevision: state.project.revision,
    finalRevision: current.project.revision,
    steps,
    failure: null,
    diff: diffProjectState(state, current),
    state: current,
  };
}
