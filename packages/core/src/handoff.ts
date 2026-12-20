/**
 * 接手包：新会话用一条只读命令看清「现在在哪、哪些结论有效、什么待判断、下一步做什么」。
 *
 * 不新增存储、不修改任何实体：
 * - 焦点 / 下一步 / 变更摘要复用版本开工包（brief/v1）与任务台发现；
 * - 有效记忆复用项目记忆（memory/v1）；
 * - 待判断复用判断队列（inbox/v1）；
 * - 每节固定条数上限，固定排序，同一 revision 输出稳定。
 */
import {
  buildMissionBoard,
  type MissionFinding,
} from './mission.js';
import {
  INBOX_SEVERITIES,
  buildInbox,
  type InboxEntry,
  type InboxSeverity,
} from './inbox.js';
import {
  buildProjectMemory,
  type MemoryEntry,
} from './memory.js';
import type {
  AdvanceSuggestion,
} from './evolution.js';
import type {
  BriefChangePlan,
  BriefChanges,
  BriefGap,
  BriefScopedItem,
  BriefVersionQa,
} from './brief.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { descendantItemIds } from './graph.js';
import {
  buildRoundUnresolved,
  mergeRoundUnresolved,
  projectRounds,
  roundItemIds,
  roundSectionOf,
  summarizeRounds,
  type RoundSection,
  type RoundSummary,
  type RoundUnresolved,
} from './round.js';
import type { LifecycleStatus, ProjectState } from './types.js';

/**
 * 接手包协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 */
export const HANDOFF_SCHEMA_VERSION = 'handoff/v1' as const;

/** 固定必需分节；顺序即输出顺序。round 是可选新增分节，没有回合数据时不出现。 */
export type HandoffSectionId = 'focus' | 'memory' | 'pending' | 'next' | 'changes';

export const HANDOFF_SECTIONS: readonly HandoffSectionId[] = [
  'focus',
  'memory',
  'pending',
  'next',
  'changes',
];

/** 每节默认条数上限：接手包是摘要，不是又一个长列表。 */
export const HANDOFF_SECTION_LIMIT = 5;

/** 焦点里的一条阻断判断：来源、说明与关闭方式。 */
export interface HandoffFocusIssue {
  /** inbox：判断队列条目；gap：版本开工包的阻断缺口。 */
  source: 'inbox' | 'gap';
  code: string;
  message: string;
  entityId: string;
  /** 可执行关闭方式；缺口没有单独字段时复用 message 里的提示，保持 null。 */
  closeHint: string | null;
}

/**
 * 焦点：一眼看清当前版本、首条阻断判断、首个可开工事项与预期是否可能过期。
 *
 * 全部来自既有投影，不在这里重新判定严重度或门禁。
 */
export interface HandoffFocus {
  versionId: string;
  versionName: string;
  versionStatus: LifecycleStatus;
  /** 当前版本预期；未定义时为 null。 */
  expectation: string | null;
  /** 预期最后修订后版本范围内仍有变更集 / 回合事件（mission 的 expectation_stale）。 */
  expectationStale: boolean;
  /** 首条阻断判断：判断队列 blocking 优先，其次版本开工包的 blocking 缺口。 */
  firstBlocking: HandoffFocusIssue | null;
  /** 首个可开工事项（版本子树内，固定排序的第一条）；没有时为 null。 */
  firstReady: BriefScopedItem | null;
}

/** 有效记忆：只含 active 结论，保留来源与状态。 */
export interface HandoffMemory {
  /** 选取范围：版本 id；null 表示项目级。 */
  versionId: string | null;
  /** 截断前的有效结论总数。 */
  total: number;
  truncated: boolean;
  entries: MemoryEntry[];
}

/** 待判断：判断队列条目按严重度分组。 */
export interface HandoffPendingGroup {
  severity: InboxSeverity;
  entries: InboxEntry[];
}

export interface HandoffPending {
  /** 去重后、截断前的条目总数。 */
  total: number;
  truncated: boolean;
  /** 固定严重度顺序；空分组不出现。 */
  groups: HandoffPendingGroup[];
}

/** 下一步：可开工事项与 nextAdvances 建议。 */
export interface HandoffNext {
  readyItems: BriefScopedItem[];
  /** 截断前的可开工事项总数。 */
  totalReady: number;
  advances: AdvanceSuggestion[];
  /** 截断前的建议总数。 */
  totalAdvances: number;
}

/** 自某 revision 以来的相关变更摘要；plans 按上限截断。 */
export interface HandoffChanges extends BriefChanges {
  truncated: boolean;
}

/**
 * 接手包的回合分节：当前开放、最近关闭与未决。
 *
 * 范围是聚焦版本的子树；没有回合数据时整个分节省略，旧消费方输出不变。
 */
export interface HandoffRound {
  /** 当前开放回合，按开启 revision 倒序；最多 limit 条。 */
  open: RoundSection<RoundSummary>;
  /** 最近关闭回合摘要；没有为 null。 */
  latestClosed: RoundSummary | null;
  /** 已关闭回合总数。 */
  closedTotal: number;
  /** 遗留项：未决问题与未确认 blocking 偏差；均按 limit 截断。 */
  unresolved: RoundUnresolved;
}

/** 接手包：固定分节的只读投影。 */
export interface Handoff {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  /** 本次聚焦的版本；未指定 --version 时取第一个活跃版本，没有活跃版本时取项目根。 */
  versionId: string;
  focus: HandoffFocus;
  memory: HandoffMemory;
  pending: HandoffPending;
  next: HandoffNext;
  changes: HandoffChanges | null;
  /** round/v1 切片：当前开放、最近关闭与未决；没有任何回合时省略。 */
  round?: HandoffRound;
}

export interface BuildHandoffOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
  /** 聚焦版本（id 或唯一名称）；不传时取第一个活跃版本，没有活跃版本时取项目根。 */
  version?: string;
  /** 变更对照起点（不含）；不传时 changes 为 null。 */
  sinceRevision?: number;
  /** 每节条数上限；必须是正整数，默认 HANDOFF_SECTION_LIMIT。 */
  limit?: number;
  /** 调用方读取并注入的版本 Q&A；只影响判断队列 / 上下文，不改变门禁。 */
  versionQa?: readonly BriefVersionQa[];
}

/**
 * 默认焦点版本：第一个未取消、未删除的非根版本；没有时回到项目根。
 *
 * 与 inbox 的 activeVersions 同一口径（排除根锚点），但接手包始终需要一个版本焦点，
 * 因此没有活跃版本时显式使用项目根，而不是给出空结果。
 */
export function defaultFocusVersionId(state: ProjectState): string {
  const active = Object.values(state.versions)
    .filter(
      (version) =>
        version.id !== state.project.rootId &&
        version.deletedAt === null &&
        version.status !== 'cancelled',
    )
    .sort((left, right) => left.id.localeCompare(right.id));
  return active[0]?.id ?? state.project.rootId;
}

function focusIssueOfEntry(entry: InboxEntry): HandoffFocusIssue {
  return {
    source: 'inbox',
    code: entry.sourceId,
    message: entry.message,
    entityId: entry.entityId,
    closeHint: entry.closeHint,
  };
}

function focusIssueOfGap(gap: BriefGap): HandoffFocusIssue {
  return {
    source: 'gap',
    code: gap.code,
    message: gap.message,
    entityId: gap.entityId,
    closeHint: null,
  };
}

function changesOf(
  changes: BriefChanges | undefined,
  limit: number,
): HandoffChanges | null {
  if (changes === undefined) return null;
  const plans: BriefChangePlan[] = changes.plans.slice(0, limit).map((plan) => ({
    ...plan,
    types: [...plan.types],
  }));
  return {
    sinceRevision: changes.sinceRevision,
    currentRevision: changes.currentRevision,
    events: changes.events,
    startRevision: changes.startRevision,
    endRevision: changes.endRevision,
    types: [...changes.types],
    plans,
    truncated: plans.length < changes.plans.length,
  };
}

/**
 * 回合分节：只聚合聚焦版本子树内的 round/v1 事实。
 *
 * - 开放 / 关闭列表按固定顺序截断，total 保留截断前数量；
 * - 未决只取当前开放与最近关闭两条回合所属事项的遗留项，按稳定键合并；
 * - 没有任何回合时返回 undefined，保持旧输出。
 */
function roundOfHandoff(
  state: ProjectState,
  versionId: string,
  options: {
    generatedAt: string;
    limit: number;
    derived?: DerivedOptions;
    versionQa?: readonly BriefVersionQa[];
  },
): HandoffRound | undefined {
  const scope = new Set([versionId, ...descendantItemIds(state, versionId)]);
  const itemIds = roundItemIds(state).filter(
    (itemId) => scope.has(itemId) && state.items[itemId]?.deletedAt === null,
  );
  if (itemIds.length === 0) return undefined;
  const digest = summarizeRounds(itemIds.flatMap((itemId) => projectRounds(state, itemId)));
  if (digest.open.length === 0 && digest.closed.length === 0) return undefined;

  // 未决只来自展示中的两条回合，避免为整棵子树重算作业单。
  const unresolvedItems = [
    ...new Set(
      [digest.open[0]?.itemId, digest.closed[0]?.itemId].filter(
        (itemId): itemId is string => itemId !== undefined,
      ),
    ),
  ];
  const unresolved = mergeRoundUnresolved(
    unresolvedItems.map((itemId) =>
      buildRoundUnresolved(state, itemId, {
        generatedAt: options.generatedAt,
        limit: options.limit,
        ...(options.derived === undefined ? {} : { derived: options.derived }),
        ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
      }),
    ),
    options.limit,
  );

  return {
    open: roundSectionOf(digest.open, options.limit),
    latestClosed: digest.closed[0] ?? null,
    closedTotal: digest.closed.length,
    unresolved,
  };
}

/**
 * 生成接手包。
 *
 * 纯函数、只读：
 * - 版本按 id / 唯一名称解析（未指定时取第一个活跃版本，根版本兜底）；
 * - 焦点与下一步复用版本开工包 / 任务台发现，待判断复用判断队列，有效记忆复用项目记忆；
 * - 每节固定排序并截断，不写回 state、不产生事件、不改 revision；
 * - generatedAt 由调用方注入，同一 revision 输出稳定。
 */
export function buildHandoff(state: ProjectState, options: BuildHandoffOptions): Handoff {
  const limit = options.limit ?? HANDOFF_SECTION_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }

  const focusRef = options.version ?? defaultFocusVersionId(state);
  const board = buildMissionBoard(state, focusRef, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
    ...(options.sinceRevision === undefined ? {} : { sinceRevision: options.sinceRevision }),
    memoryLimit: limit,
  });
  const contract = board.contract;
  const versionId = contract.target.id;

  const memory = buildProjectMemory(state, {
    generatedAt: options.generatedAt,
    version: versionId,
    status: 'active',
    limit,
  });

  const inbox = buildInbox(state, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
    version: versionId,
    limit,
  });

  const groups: HandoffPendingGroup[] = INBOX_SEVERITIES.map((severity) => ({
    severity,
    entries: inbox.entries.filter((entry) => entry.severity === severity),
  })).filter((group) => group.entries.length > 0);

  const firstBlockingEntry = groups.find((group) => group.severity === 'blocking')?.entries[0];
  const firstBlockingGap = contract.gaps.find((gap) => gap.severity === 'blocking');
  const firstBlocking: HandoffFocusIssue | null =
    firstBlockingEntry !== undefined
      ? focusIssueOfEntry(firstBlockingEntry)
      : firstBlockingGap !== undefined
        ? focusIssueOfGap(firstBlockingGap)
        : null;

  const expectationStale = board.findings.some(
    (finding: MissionFinding) => finding.code === 'expectation_stale',
  );

  const round = roundOfHandoff(state, versionId, {
    generatedAt: options.generatedAt,
    limit,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });

  return {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    versionId,
    focus: {
      versionId,
      versionName: contract.target.name,
      versionStatus: contract.target.status,
      expectation: contract.expectation?.current ?? null,
      expectationStale,
      firstBlocking,
      firstReady: contract.readyItems[0] ?? null,
    },
    memory: {
      versionId: memory.filter.versionId,
      total: memory.counts.total,
      truncated: memory.truncated,
      entries: memory.entries,
    },
    pending: {
      total: inbox.total,
      truncated: inbox.truncated,
      groups,
    },
    next: {
      readyItems: contract.readyItems.slice(0, limit),
      totalReady: contract.readyItems.length,
      advances: contract.nextAdvances.slice(0, limit),
      totalAdvances: contract.nextAdvances.length,
    },
    changes: changesOf(contract.changes, limit),
    ...(round === undefined ? {} : { round }),
  };
}
