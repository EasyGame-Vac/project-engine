/**
 * 体验覆盖 experience-cover/v1：把外部描述的场景接到「目标 → 事项 → 条件 → 观察」链路。
 *
 * 原则：
 * - 场景来自 experience-scenarios 描述性数据，不在事件账本里（eventSourced: false）；
 * - 观察只来自 experience.recorded 事件，只按 scenarioKey === scenario.id 绑定，
 *   绝不按标题或前缀猜测；
 * - 覆盖是只读投影：不写 state、不产生事件、不改 revision，也不进入任何门禁；
 * - generatedAt 由调用方注入，不读系统时钟；同一 revision / 输入输出稳定。
 */
import { DomainError } from './errors.js';
import {
  buildExperienceContext,
  type ExperienceObservation,
} from './experience.js';
import type {
  ExperienceOutcome,
  GoalRecord,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
} from './types.js';

/** 体验覆盖协议版本；字段一旦发布就向后兼容，只能新增。 */
export const EXPERIENCE_COVER_SCHEMA_VERSION = 'experience-cover/v1' as const;

/** 单次输出最多渲染多少个版本场景。 */
export const EXPERIENCE_COVER_SCENARIO_LIMIT = 100;

/** 单个场景最多渲染多少个事项。 */
export const EXPERIENCE_COVER_ITEM_LIMIT = 100;

/** 最多渲染多少条未绑定观察。 */
export const EXPERIENCE_COVER_UNBOUND_OBSERVATION_LIMIT = 100;

/**
 * 缺口 code 的固定顺序；gaps 数组与全局计数都按这个顺序输出。
 *
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 */
export const EXPERIENCE_COVER_GAP_CODES = [
  'scenario_no_goal',
  'scenario_goal_missing',
  'goal_no_item',
  'item_unfinished',
  'criterion_unmet',
  'never_experienced',
  'failed_experience',
  'unknown_experience',
] as const;

export type ExperienceCoverGapCode = (typeof EXPERIENCE_COVER_GAP_CODES)[number];

/** 每个缺口的下一步动作；只是建议，不自动执行。 */
export const EXPERIENCE_COVER_GAP_HINTS: Readonly<Record<ExperienceCoverGapCode, string>> = {
  scenario_no_goal: '给场景补至少一个目标：rdhub scenario update <场景id> <JSON文件>（goalIds）。',
  scenario_goal_missing: '场景引用的目标不存在：先建目标，或从场景移除失效引用。',
  goal_no_item: '目标还没有事项：把可交付的工作拆成事项并 link_goal_item。',
  item_unfinished: '事项未完成：推进或完成事项后再复验场景。',
  criterion_unmet: '必要条件未满足：补证据或调整验收条件，然后重新验证。',
  never_experienced:
    '至少记录一次真实体验：rdhub experience propose --from <文件>；没有验证就写 unknown。',
  failed_experience: '复现失败场景并修复，然后用同一 scenarioKey 重新记录观察。',
  unknown_experience: '补做验证或缩小场景，直到能给出 pass / fail；不要用 pass 代替 unknown。',
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

/**
 * 场景的结构输入：最小字段即可，调用方可以直接传 experience-scenarios API 的记录。
 *
 * goalIds 与兼容字段 goalId 会合并去重；两者都没有就是「场景无目标」。
 */
export interface ExperienceScenarioInput {
  id: string;
  versionId: string;
  title: string;
  description?: string;
  goalIds?: readonly string[];
  /** 兼容单目标场景；与 goalIds 合并，不覆盖。 */
  goalId?: string | null;
  sortOrder?: number;
}

/** 场景里的单个事项视图：状态与必要条件都来自 ProjectState。 */
export interface ExperienceCoverItem {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 通过目标 itemIds 关联到该事项的目标 id，固定排序。 */
  goalIds: string[];
  requiredCriteria: number;
  metRequiredCriteria: number;
  /** 未满足的必要条件：id + 描述，按 id 固定排序。 */
  unmetCriteria: { id: string; description: string }[];
  /** 非 completed 即未完成；cancelled 也算未完成。 */
  unfinished: boolean;
}

/** 单场景覆盖摘要：全部计数字段都来自完整数据，不受渲染截断影响。 */
export interface ExperienceCoverage {
  goals: number;
  goalsMissing: number;
  items: number;
  finishedItems: number;
  unmetCriteria: number;
  experienced: boolean;
  outcome: ExperienceOutcome | null;
  gaps: number;
  /** 没有任何缺口。只是描述性结论，不是验收事实。 */
  complete: boolean;
}

/** 单场景输出：场景 → 目标 → 事项 → 条件 → 最新观察。 */
export interface ExperienceCoverScenario {
  scenarioId: string;
  title: string;
  /** 场景声明的目标 id（含不存在的引用），固定排序。 */
  goalIds: string[];
  /** 目标关联到的现存事项 id，固定排序。 */
  itemIds: string[];
  /** 事项详情；最多 EXPERIENCE_COVER_ITEM_LIMIT 条。 */
  items: ExperienceCoverItem[];
  itemsTotal: number;
  itemsTruncated: boolean;
  /** 只按 scenarioKey === scenarioId 绑定；没有就是 null。 */
  latestObservation: ExperienceObservation | null;
  /** 固定 code 顺序，去重。 */
  gaps: ExperienceCoverGapCode[];
  coverage: ExperienceCoverage;
}

/** 全局计数：按完整数据统计，不受截断影响。 */
export interface ExperienceCoverCounts {
  /** 调用方传入的场景总数。 */
  inputScenarios: number;
  /** 解析到当前版本的场景数。 */
  scenarios: number;
  /** 属于其他版本而忽略的场景数。 */
  ignoredScenarios: number;
  completeScenarios: number;
  /** 被场景引用的现存目标数（去重）。 */
  goals: number;
  /** 被场景引用但不存在的目标数（去重）。 */
  missingGoals: number;
  /** 关联到的现存事项数（去重）。 */
  items: number;
  /** 其中已完成的事项数（去重）。 */
  finishedItems: number;
  /** 未满足的必要条件数（事项 + 条件去重）。 */
  unmetCriteria: number;
  /** 当前版本的全部最新观察，按 outcome 计数（含未绑定）。 */
  observations: { pass: number; fail: number; unknown: number };
  boundObservations: number;
  unboundObservations: number;
  /** 含该缺口的场景数；键齐全，固定 code 顺序。 */
  byGap: Record<ExperienceCoverGapCode, number>;
}

/** 一节显式截断：total 是完整数量，kept 是实际渲染数量。 */
export interface ExperienceCoverTruncatedSection {
  section: 'scenarios' | 'items' | 'unbound_observations';
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface ExperienceCoverTruncation {
  truncated: boolean;
  /** 固定顺序：scenarios / items / unbound_observations，始终三节。 */
  sections: ExperienceCoverTruncatedSection[];
}

/** 边界声明：只读投影，不是事实，也不是门禁。 */
export interface ExperienceCoverBoundary {
  readOnly: true;
  writes: readonly [];
  clock: string;
  scenarios: string;
  observations: string;
  coverage: string;
  gate: string;
}

/** experience-cover/v1 固定输出。 */
export interface ExperienceCover {
  schemaVersion: typeof EXPERIENCE_COVER_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  /** 生成覆盖时的项目 revision；覆盖本身不推进它。 */
  baseRevision: number;
  /** 场景是外部描述性数据，不是事件账本事实。 */
  eventSourced: false;
  version: { id: string; name: string; status: LifecycleStatus };
  scenarios: ExperienceCoverScenario[];
  /** 本版本中 scenarioKey 未命中任何场景 id 的最新观察。 */
  unboundObservations: ExperienceObservation[];
  counts: ExperienceCoverCounts;
  truncation: ExperienceCoverTruncation;
  notes: string[];
  boundary: ExperienceCoverBoundary;
}

export interface BuildExperienceCoverOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
}

interface NormalizedScenario {
  id: string;
  versionId: string;
  title: string;
  goalIds: string[];
  sortOrder: number;
}

function scenarioText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalid(`${field} 必须是非空字符串`, { field });
  }
  return value.trim();
}

/** 结构校验：坏场景直接拒绝，不静默跳过或补默认值。 */
function normalizeScenario(value: ExperienceScenarioInput, index: number): NormalizedScenario {
  const field = `scenarios[${index}]`;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  const record = value as unknown as Record<string, unknown>;
  const id = scenarioText(record['id'], `${field}.id`);
  const versionId = scenarioText(record['versionId'], `${field}.versionId`);
  const title = scenarioText(record['title'], `${field}.title`);

  const goalIds = new Set<string>();
  const rawGoalIds = record['goalIds'];
  if (rawGoalIds !== undefined) {
    if (!Array.isArray(rawGoalIds)) {
      throw invalid(`${field}.goalIds 必须是数组`, { field: `${field}.goalIds` });
    }
    rawGoalIds.forEach((entry, goalIndex) => {
      goalIds.add(scenarioText(entry, `${field}.goalIds[${goalIndex}]`));
    });
  }
  const rawGoalId = record['goalId'];
  if (rawGoalId !== undefined && rawGoalId !== null) {
    goalIds.add(scenarioText(rawGoalId, `${field}.goalId`));
  }

  const rawSortOrder = record['sortOrder'];
  if (
    rawSortOrder !== undefined &&
    (typeof rawSortOrder !== 'number' || !Number.isInteger(rawSortOrder))
  ) {
    throw invalid(`${field}.sortOrder 必须是整数`, {
      field: `${field}.sortOrder`,
      value: rawSortOrder,
    });
  }

  return {
    id,
    versionId,
    title,
    goalIds: [...goalIds].sort(compareText),
    sortOrder: rawSortOrder ?? 0,
  };
}

function itemView(item: ItemRecord, goalIds: readonly string[]): ExperienceCoverItem {
  const required = item.criteria.filter((criterion) => criterion.required);
  const unmet = required
    .filter((criterion) => criterion.status !== 'met')
    .map((criterion) => ({ id: criterion.id, description: criterion.description }))
    .sort((left, right) => compareText(left.id, right.id));
  return {
    id: item.id,
    name: item.name,
    status: item.status,
    goalIds: [...goalIds].sort(compareText),
    requiredCriteria: required.length,
    metRequiredCriteria: required.length - unmet.length,
    unmetCriteria: unmet,
    unfinished: item.status !== 'completed',
  };
}

function buildScenario(
  state: ProjectState,
  scenario: NormalizedScenario,
  observationByKey: ReadonlyMap<string, ExperienceObservation>,
): ExperienceCoverScenario {
  const goals: GoalRecord[] = [];
  const missingGoalIds: string[] = [];
  for (const goalId of scenario.goalIds) {
    const goal = state.goals[goalId];
    if (goal === undefined) missingGoalIds.push(goalId);
    else goals.push(goal);
  }

  const goalIdsByItem = new Map<string, Set<string>>();
  const goalsWithItems = new Set<string>();
  for (const goal of goals) {
    for (const itemId of new Set(goal.itemIds)) {
      const item = state.items[itemId];
      if (item === undefined || item.deletedAt !== null) continue;
      goalsWithItems.add(goal.id);
      const owners = goalIdsByItem.get(itemId) ?? new Set<string>();
      owners.add(goal.id);
      goalIdsByItem.set(itemId, owners);
    }
  }

  const itemIds = [...goalIdsByItem.keys()].sort(compareText);
  const items = itemIds.map((itemId) =>
    itemView(state.items[itemId]!, [...(goalIdsByItem.get(itemId) ?? [])]),
  );
  const latestObservation = observationByKey.get(scenario.id) ?? null;

  const gapSet = new Set<ExperienceCoverGapCode>();
  if (scenario.goalIds.length === 0) gapSet.add('scenario_no_goal');
  if (missingGoalIds.length > 0) gapSet.add('scenario_goal_missing');
  if (goals.some((goal) => !goalsWithItems.has(goal.id))) gapSet.add('goal_no_item');
  if (items.some((item) => item.unfinished)) gapSet.add('item_unfinished');
  if (items.some((item) => item.unmetCriteria.length > 0)) gapSet.add('criterion_unmet');
  if (latestObservation === null) gapSet.add('never_experienced');
  else if (latestObservation.outcome === 'fail') gapSet.add('failed_experience');
  else if (latestObservation.outcome === 'unknown') gapSet.add('unknown_experience');

  const gaps = EXPERIENCE_COVER_GAP_CODES.filter((code) => gapSet.has(code));
  const keptItems = items.slice(0, EXPERIENCE_COVER_ITEM_LIMIT);
  const coverage: ExperienceCoverage = {
    goals: scenario.goalIds.length,
    goalsMissing: missingGoalIds.length,
    items: items.length,
    finishedItems: items.filter((item) => !item.unfinished).length,
    unmetCriteria: items.reduce((sum, item) => sum + item.unmetCriteria.length, 0),
    experienced: latestObservation !== null,
    outcome: latestObservation?.outcome ?? null,
    gaps: gaps.length,
    complete: gaps.length === 0,
  };

  return {
    scenarioId: scenario.id,
    title: scenario.title,
    goalIds: [...scenario.goalIds],
    itemIds,
    items: keptItems,
    itemsTotal: items.length,
    itemsTruncated: items.length > keptItems.length,
    latestObservation,
    gaps,
    coverage,
  };
}

function boundaryOf(): ExperienceCoverBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    scenarios:
      '场景来自 experience-scenarios 外部描述性数据，不在事件账本里（eventSourced: false）；可能比事件旧。',
    observations:
      '观察只来自 experience.recorded 事件，只按 scenarioKey === scenario.id 绑定，不按标题或前缀猜测。',
    coverage:
      '覆盖是由场景 / 目标 / 事项 / 条件 / 最新观察派生的只读投影；不是验收事实，也不证明场景真的可用。',
    gate: '覆盖不进入任何门禁、提案校验或完成策略；判定仍以事件事实为准。',
  };
}

function truncationOf(
  scenarios: { total: number; kept: number },
  items: { total: number; kept: number },
  unboundObservations: { total: number; kept: number },
): ExperienceCoverTruncation {
  const sections: ExperienceCoverTruncatedSection[] = [
    {
      section: 'scenarios',
      total: scenarios.total,
      kept: scenarios.kept,
      limit: EXPERIENCE_COVER_SCENARIO_LIMIT,
      truncated: scenarios.total > scenarios.kept,
    },
    {
      section: 'items',
      total: items.total,
      kept: items.kept,
      limit: EXPERIENCE_COVER_ITEM_LIMIT,
      truncated: items.total > items.kept,
    },
    {
      section: 'unbound_observations',
      total: unboundObservations.total,
      kept: unboundObservations.kept,
      limit: EXPERIENCE_COVER_UNBOUND_OBSERVATION_LIMIT,
      truncated: unboundObservations.total > unboundObservations.kept,
    },
  ];
  return { truncated: sections.some((section) => section.truncated), sections };
}

/**
 * 构建 experience-cover/v1。
 *
 * 纯函数、只读：同一 state / scenarios / generatedAt 输出完全一致。
 * 版本解析失败（不存在、已删除、重名）由 experience-context/v1 直接抛 DomainError，
 * 不猜版本；坏场景同样显式拒绝。
 */
export function buildExperienceCoverage(
  state: ProjectState,
  versionRef: string,
  scenarios: readonly ExperienceScenarioInput[],
  options: BuildExperienceCoverOptions,
): ExperienceCover {
  const context = buildExperienceContext(state, versionRef, {
    generatedAt: options.generatedAt,
  });

  const normalized = scenarios.map(normalizeScenario);
  const seen = new Set<string>();
  normalized.forEach((scenario, index) => {
    if (seen.has(scenario.id)) {
      throw new DomainError('DUPLICATE', `体验场景 id 重复：${scenario.id}`, {
        scenarioId: scenario.id,
        index,
      });
    }
    seen.add(scenario.id);
  });

  const versionScenarios = normalized
    .filter((scenario) => scenario.versionId === context.version.id)
    .sort(
      (left, right) => left.sortOrder - right.sortOrder || compareText(left.id, right.id),
    );
  const ignoredScenarios = normalized.length - versionScenarios.length;

  const observationByKey = new Map(
    context.observations.map((observation) => [observation.scenarioKey, observation]),
  );
  const built = versionScenarios.map((scenario) =>
    buildScenario(state, scenario, observationByKey),
  );

  const scenarioIds = new Set(versionScenarios.map((scenario) => scenario.id));
  const unbound = context.observations.filter(
    (observation) => !scenarioIds.has(observation.scenarioKey),
  );

  const byGap = Object.fromEntries(
    EXPERIENCE_COVER_GAP_CODES.map((code) => [code, 0]),
  ) as Record<ExperienceCoverGapCode, number>;
  for (const scenario of built) {
    for (const code of scenario.gaps) byGap[code] += 1;
  }

  const goalIds = new Set<string>();
  const missingGoalIds = new Set<string>();
  const itemIds = new Set<string>();
  const finishedItemIds = new Set<string>();
  const unmetCriteria = new Set<string>();
  for (const scenario of built) {
    for (const goalId of scenario.goalIds) {
      if (state.goals[goalId] === undefined) missingGoalIds.add(goalId);
      else goalIds.add(goalId);
    }
    for (const itemId of scenario.itemIds) {
      itemIds.add(itemId);
      const item = state.items[itemId];
      if (item === undefined) continue;
      if (item.status === 'completed') finishedItemIds.add(itemId);
      for (const criterion of item.criteria) {
        if (criterion.required && criterion.status !== 'met') {
          unmetCriteria.add(`${itemId}\u0000${criterion.id}`);
        }
      }
    }
  }

  const observationCounts = { pass: 0, fail: 0, unknown: 0 };
  for (const observation of context.observations) {
    observationCounts[observation.outcome] += 1;
  }
  const boundObservations = built.filter(
    (scenario) => scenario.latestObservation !== null,
  ).length;

  const scenarioKept = Math.min(built.length, EXPERIENCE_COVER_SCENARIO_LIMIT);
  const itemTotal = built.reduce((sum, scenario) => sum + scenario.itemsTotal, 0);
  const itemKept = built.reduce(
    (sum, scenario) => sum + Math.min(scenario.itemsTotal, EXPERIENCE_COVER_ITEM_LIMIT),
    0,
  );
  const unboundKept = Math.min(unbound.length, EXPERIENCE_COVER_UNBOUND_OBSERVATION_LIMIT);
  const truncation = truncationOf(
    { total: built.length, kept: scenarioKept },
    { total: itemTotal, kept: itemKept },
    { total: unbound.length, kept: unboundKept },
  );

  const notes: string[] = [
    '场景是外部描述性数据（eventSourced: false），可能比事件账本旧；覆盖不是事实，也不进入门禁。',
  ];
  if (built.length === 0) {
    notes.push('该版本没有体验场景：scenarios 为空，不代表已覆盖。');
  }
  if (ignoredScenarios > 0) {
    notes.push(`已忽略 ${ignoredScenarios} 个其他版本的体验场景。`);
  }
  if (unbound.length > 0) {
    notes.push(
      `${unbound.length} 条最新观察未绑定到本版本场景：只按 scenarioKey === scenario.id 绑定，不按标题或前缀猜测。`,
    );
  }
  if (truncation.truncated) {
    notes.push('输出已截断：全局计数仍按完整数据统计，详情见 truncation。');
  }

  return {
    schemaVersion: EXPERIENCE_COVER_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: context.baseRevision,
    eventSourced: false,
    version: {
      id: context.version.id,
      name: context.version.name,
      status: context.version.status,
    },
    scenarios: built.slice(0, EXPERIENCE_COVER_SCENARIO_LIMIT),
    unboundObservations: unbound.slice(0, EXPERIENCE_COVER_UNBOUND_OBSERVATION_LIMIT),
    counts: {
      inputScenarios: normalized.length,
      scenarios: built.length,
      ignoredScenarios,
      completeScenarios: built.filter((scenario) => scenario.coverage.complete).length,
      goals: goalIds.size,
      missingGoals: missingGoalIds.size,
      items: itemIds.size,
      finishedItems: finishedItemIds.size,
      unmetCriteria: unmetCriteria.size,
      observations: observationCounts,
      boundObservations,
      unboundObservations: unbound.length,
      byGap,
    },
    truncation,
    notes,
    boundary: boundaryOf(),
  };
}
