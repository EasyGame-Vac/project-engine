/**
 * 体验覆盖 experience-cover/v1：把外部描述的场景接到「目标 → 事项 → 条件 → 检查 → 观察」链路。
 *
 * 原则：
 * - 场景来自 experience-scenarios 描述性数据，不在事件账本里（eventSourced: false）；
 * - 观察只来自 experience.recorded 事件：scenarioKey === scenario.id 是确定绑定，
 *   scenarioKey === scenario.title 且同版本标题唯一只列为启发式候选，绝不按前缀 / 相似度猜测；
 * - 检查直接复用 projectChecks，子句复用 alignment/v1，问询复用 experience-context/v1，
 *   不在这里重算规则；
 * - 覆盖是只读投影：不写 state、不产生事件、不改 revision，也不进入任何门禁；
 * - generatedAt 由调用方注入，不读系统时钟；同一 revision / 输入输出稳定。
 */
import { buildAlignment } from './alignment.js';
import { projectChecks, type CheckOutcome } from './checks.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import {
  EXPERIENCE_DESCRIPTION_MAX_LENGTH,
  EXPERIENCE_EXPECTATION_MAX_LENGTH,
  EXPERIENCE_INTENT_MAX_LENGTH,
  EXPERIENCE_OUTCOMES,
  EXPERIENCE_PROPOSAL_ID_LIMIT,
  EXPERIENCE_PROPOSAL_REASON_LIMIT,
  EXPERIENCE_SCENARIO_KEY_MAX_LENGTH,
  EXPERIENCE_SCENARIO_KEY_PATTERN,
  EXPERIENCE_TITLE_MAX_LENGTH,
  EXPERIENCE_VERSION_REF_MAX_LENGTH,
  buildExperienceContext,
  isExperienceOutcome,
  type ExperienceObservation,
} from './experience.js';
import {
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  INQUIRY_SCOPES,
} from './inquiry.js';
import {
  assertDraftFields,
  draftIdArray,
  optionalDraftText,
  parseDraftObject,
  requiredDraftText,
} from './memory-review.js';
import type { PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import {
  REQUIREMENT_FALSIFY_MAX_LENGTH,
  REQUIREMENT_KINDS,
  REQUIREMENT_REASON_MAX_LENGTH,
  REQUIREMENT_REFS_LIMIT,
  REQUIREMENT_REF_MAX_LENGTH,
  REQUIREMENT_SUPERSEDES_LIMIT,
  REQUIREMENT_TEXT_MAX_LENGTH,
  isRequirementKind,
} from './requirement.js';
import type { CommandContext } from './runtime.js';
import type {
  CriterionStatus,
  ExperienceOutcome,
  GoalRecord,
  InquiryOptionInput,
  InquiryScope,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
  RequirementKind,
} from './types.js';

/** 体验覆盖协议版本；字段一旦发布就向后兼容，只能新增。 */
export const EXPERIENCE_COVER_SCHEMA_VERSION = 'experience-cover/v1' as const;

/** 单次输出最多渲染多少个版本场景。 */
export const EXPERIENCE_COVER_SCENARIO_LIMIT = 100;

/** 单个场景最多渲染多少个事项。 */
export const EXPERIENCE_COVER_ITEM_LIMIT = 100;

/** 单个场景最多渲染多少条条件检查。 */
export const EXPERIENCE_COVER_CHECK_LIMIT = 100;

/** 最多渲染多少条承诺子句。 */
export const EXPERIENCE_COVER_CLAUSE_LIMIT = 100;

/** 最多渲染多少条未答问询。 */
export const EXPERIENCE_COVER_INQUIRY_LIMIT = 100;

/** 最多渲染多少条未绑定观察。 */
export const EXPERIENCE_COVER_UNBOUND_OBSERVATION_LIMIT = 100;

/** --limit / options.limit 允许的最大值；每节都受这个上限约束。 */
export const EXPERIENCE_COVER_LIMIT_MAX = 500;

/**
 * 缺口 code 的固定顺序；gaps 数组与全局计数都按这个顺序输出。
 *
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 * 场景级 code 按「含该缺口的场景数」计数；版本级 code
 * （clause_unserved / open_inquiry）按对应条目数计数。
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
  'evidence_missing',
  'check_failed',
  'check_stale',
  'clause_unserved',
  'stale_experience',
  'open_inquiry',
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
  evidence_missing: '补证据：rdhub evidence <事项> --criterion <条件> --uri <链接>；没有证据不要标记满足。',
  check_failed: '修复后重新检查：rdhub check <事项> --criterion <条件> -- <命令>。',
  check_stale: '条件或事项已变化：重新检查：rdhub check <事项> --criterion <条件> -- <命令>。',
  clause_unserved:
    '为子句补目标映射，或记录范围决定说明取舍：rdhub align record <文件> / rdhub scope record <版本> --from <文件>。',
  stale_experience: '版本交付或预期已变化：按当前版本重新体验并记录；旧观察只代表过去。',
  open_inquiry: '先回答未决问题：rdhub inquiry answer <id>；新问题写进草案或问询记录。',
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

/** 单节渲染上限：省略时用该节默认值；显式值必须是 1..MAX 的整数。 */
function limitOf(value: number | undefined, fallback: number): number {
  const limit = value ?? fallback;
  if (!Number.isInteger(limit) || limit < 1 || limit > EXPERIENCE_COVER_LIMIT_MAX) {
    throw invalid(
      `limit 必须是 1..${EXPERIENCE_COVER_LIMIT_MAX} 的整数：${String(limit)}`,
      { field: 'limit', limit: value ?? null, max: EXPERIENCE_COVER_LIMIT_MAX },
    );
  }
  return limit;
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

/**
 * 一条条件的检查视图：结论直接来自 projectChecks，不在这里重判。
 *
 * outcome=none 表示没有检查记录：保持未知，绝不按通过。
 */
export interface ExperienceCoverCheck {
  itemId: string;
  itemName: string;
  criterionId: string;
  criterionDescription: string;
  required: boolean;
  criterionStatus: CriterionStatus;
  /** criterion.evidenceIds 中真实存在于事项 evidence 的数量。 */
  evidenceCount: number;
  outcome: CheckOutcome;
  command: string | null;
  exitCode: number | null;
  revision: number | null;
  occurredAt: string | null;
}

/**
 * 标题候选：scenarioKey === scenario.title 且同版本标题唯一。
 *
 * 只是启发式线索，不是绑定；binding 恒为 unique_title，heuristic 恒为 true。
 */
export interface ExperienceCoverTitleCandidate {
  observation: ExperienceObservation;
  binding: 'unique_title';
  heuristic: true;
  /** 复用 experience-context/v1 的 stale 判定。 */
  stale: boolean;
}

/** 一条场景缺口的固定说明：heuristic 恒为 true，closeHint 只是建议。 */
export interface ExperienceCoverGapDetail {
  code: ExperienceCoverGapCode;
  heuristic: true;
  closeHint: string;
  /** 相关稳定引用，去重后固定排序。 */
  refs: string[];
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

/** 单场景输出：场景 → 目标 → 事项 → 条件 / 检查 → 观察。 */
export interface ExperienceCoverScenario {
  scenarioId: string;
  title: string;
  /** 场景声明的目标 id（含不存在的引用），固定排序。 */
  goalIds: string[];
  /** 目标关联到的现存事项 id，固定排序。 */
  itemIds: string[];
  /** 事项详情；最多 EXPERIENCE_COVER_ITEM_LIMIT 条（或 --limit）。 */
  items: ExperienceCoverItem[];
  itemsTotal: number;
  itemsTruncated: boolean;
  /** 条件检查；最多 EXPERIENCE_COVER_CHECK_LIMIT 条（或 --limit）。 */
  checks: ExperienceCoverCheck[];
  checksTotal: number;
  checksTruncated: boolean;
  /** 只按 scenarioKey === scenarioId 绑定；没有就是 null。 */
  latestObservation: ExperienceObservation | null;
  /** 版本交付 / 预期变化后为 true；与 experience-context/v1 同一判定。 */
  latestObservationStale: boolean;
  /** 唯一标题候选；不参与绑定，也不假装成观察。 */
  titleCandidates: ExperienceCoverTitleCandidate[];
  /** 固定 code 顺序，去重。 */
  gaps: ExperienceCoverGapCode[];
  /** 与 gaps 一一对应：每条都带 heuristic: true 与 closeHint。 */
  gapDetails: ExperienceCoverGapDetail[];
  coverage: ExperienceCoverage;
}

/**
 * 一条承诺子句的当前视图；直接来自 alignment/v1。
 *
 * unserved 只表示「未覆盖且没有被有效范围决定解释」，与 promise-proof
 * 的 clause_unmapped 同口径；已解释的未覆盖子句保留 explained 事实但不计缺口。
 */
export interface ExperienceCoverClause {
  key: string;
  text: string;
  goalIds: string[];
  covered: boolean;
  explained: boolean;
  decisionId: string | null;
  unserved: boolean;
  heuristic: true;
  closeHint: string;
}

/** 一条未答问询；来自 experience-context/v1（内部同一 buildInquiries 投影）。 */
export interface ExperienceCoverInquiry {
  id: string;
  question: string;
  options: { label: string; tradeoff: string | null }[];
  blocking: boolean;
  heuristic: true;
  closeHint: string;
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
  /** 按同版本唯一标题列出的启发式候选数。 */
  titleCandidates: number;
  /** 早于版本最近交付 / 预期变更的最新观察数（复用 experience 判定）。 */
  staleObservations: number;
  /**
   * 含该缺口的数量；键齐全，固定 code 顺序。
   * 场景级 code 按场景计；clause_unserved / open_inquiry 按条目计。
   */
  byGap: Record<ExperienceCoverGapCode, number>;
}

/** 一节显式截断：total 是完整数量，kept 是实际渲染数量。 */
export interface ExperienceCoverTruncatedSection {
  section:
    | 'scenarios'
    | 'items'
    | 'unbound_observations'
    | 'checks'
    | 'clauses'
    | 'inquiries';
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface ExperienceCoverTruncation {
  truncated: boolean;
  /**
   * 固定顺序：scenarios / items / unbound_observations / checks / clauses / inquiries。
   * 新增节只能追加，始终保留既有顺序。
   */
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
  gaps: string;
  checks: string;
  clauses: string;
  inquiries: string;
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
  /** 本版本中既未命中场景 id、也不是唯一标题候选的最新观察。 */
  unboundObservations: ExperienceObservation[];
  /** 当前版本对账子句；最多 EXPERIENCE_COVER_CLAUSE_LIMIT 条（或 --limit）。 */
  clauses: ExperienceCoverClause[];
  clausesTotal: number;
  clausesTruncated: boolean;
  /** 当前版本未答问询；最多 EXPERIENCE_COVER_INQUIRY_LIMIT 条（或 --limit）。 */
  inquiries: ExperienceCoverInquiry[];
  inquiriesTotal: number;
  inquiriesTruncated: boolean;
  counts: ExperienceCoverCounts;
  truncation: ExperienceCoverTruncation;
  notes: string[];
  boundary: ExperienceCoverBoundary;
}

export interface BuildExperienceCoverOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 所有分节的渲染上限；省略时各节用各自默认值。 */
  limit?: number;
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

interface BuildScenarioInput {
  state: ProjectState;
  scenario: NormalizedScenario;
  latestObservation: ExperienceObservation | null;
  titleCandidates: readonly ExperienceObservation[];
  staleKeys: ReadonlySet<string>;
  itemLimit: number;
  checkLimit: number;
}

function buildScenario(input: BuildScenarioInput): ExperienceCoverScenario {
  const { state, scenario } = input;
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

  const gapRefs = new Map<ExperienceCoverGapCode, Set<string>>();
  const addGap = (code: ExperienceCoverGapCode, refs: readonly string[] = []): void => {
    const entries = gapRefs.get(code) ?? new Set<string>();
    for (const ref of refs) entries.add(ref);
    gapRefs.set(code, entries);
  };

  if (scenario.goalIds.length === 0) addGap('scenario_no_goal', [scenario.id]);
  if (missingGoalIds.length > 0) addGap('scenario_goal_missing', missingGoalIds);
  const goalsWithoutItems = goals
    .filter((goal) => !goalsWithItems.has(goal.id))
    .map((goal) => goal.id);
  if (goalsWithoutItems.length > 0) addGap('goal_no_item', goalsWithoutItems);
  const unfinished = items.filter((item) => item.unfinished).map((item) => item.id);
  if (unfinished.length > 0) addGap('item_unfinished', unfinished);
  const unmet = items.flatMap((item) =>
    item.unmetCriteria.map((criterion) => `${item.id}:${criterion.id}`),
  );
  if (unmet.length > 0) addGap('criterion_unmet', unmet);

  const latestObservation = input.latestObservation;
  if (latestObservation === null) {
    addGap('never_experienced', [scenario.id]);
  } else if (latestObservation.outcome === 'fail') {
    addGap('failed_experience', [latestObservation.scenarioKey]);
  } else if (latestObservation.outcome === 'unknown') {
    addGap('unknown_experience', [latestObservation.scenarioKey]);
  }
  const latestObservationStale =
    latestObservation !== null && input.staleKeys.has(latestObservation.scenarioKey);
  if (latestObservation !== null && latestObservationStale) {
    addGap('stale_experience', [latestObservation.scenarioKey, latestObservation.eventId]);
  }

  // 检查直接复用 projectChecks：none 保持未知，只有 fail / stale 才是缺口。
  const allChecks: ExperienceCoverCheck[] = [];
  for (const itemId of itemIds) {
    const item = state.items[itemId]!;
    const criteriaById = new Map(item.criteria.map((criterion) => [criterion.id, criterion]));
    const evidenceIds = new Set(
      (Array.isArray(item.evidence) ? item.evidence : []).map((evidence) => evidence.id),
    );
    for (const check of projectChecks(state, itemId)) {
      const criterion = criteriaById.get(check.criterionId);
      if (criterion === undefined) continue;
      const evidenceCount = criterion.evidenceIds.filter((id) => evidenceIds.has(id)).length;
      allChecks.push({
        itemId,
        itemName: item.name,
        criterionId: criterion.id,
        criterionDescription: criterion.description,
        required: criterion.required,
        criterionStatus: criterion.status,
        evidenceCount,
        outcome: check.outcome,
        command: check.command,
        exitCode: check.exitCode,
        revision: check.revision,
        occurredAt: check.occurredAt,
      });
      if (!criterion.required) continue;
      // 与验收门禁同口径：缺口只展开必要条件；可选条件仍在 checks 里可见。
      const ref = `${itemId}:${criterion.id}`;
      if (evidenceCount === 0) addGap('evidence_missing', [ref]);
      if (check.outcome === 'fail') addGap('check_failed', [ref]);
      else if (check.outcome === 'stale') addGap('check_stale', [ref]);
    }
  }

  const gaps = EXPERIENCE_COVER_GAP_CODES.filter((code) => gapRefs.has(code));
  const gapDetails: ExperienceCoverGapDetail[] = gaps.map((code) => ({
    code,
    heuristic: true,
    closeHint: EXPERIENCE_COVER_GAP_HINTS[code],
    refs: [...(gapRefs.get(code) ?? [])].sort(compareText),
  }));

  const keptItems = items.slice(0, input.itemLimit);
  const keptChecks = allChecks.slice(0, input.checkLimit);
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
    checks: keptChecks,
    checksTotal: allChecks.length,
    checksTruncated: allChecks.length > keptChecks.length,
    latestObservation,
    latestObservationStale,
    titleCandidates: input.titleCandidates.map((observation) => ({
      observation,
      binding: 'unique_title',
      heuristic: true,
      stale: input.staleKeys.has(observation.scenarioKey),
    })),
    gaps,
    gapDetails,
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
      '观察只来自 experience.recorded 事件：scenarioKey === scenario.id 是确定绑定；唯一标题只列为启发式候选；不按前缀或相似度猜测。',
    coverage:
      '覆盖是由场景 / 目标 / 事项 / 条件 / 检查 / 最新观察派生的只读投影；不是验收事实，也不证明场景真的可用。',
    gate: '覆盖不进入任何门禁、提案校验或完成策略；ready / complete / ship 与命令合法性都不受缺口影响。',
    gaps: '缺口 code 固定顺序；每条 heuristic: true 且带 closeHint，只是注意力信号，不是判定。',
    checks: '检查结论直接来自 projectChecks（pass / fail / stale / none）：none 保持未知，不按通过。',
    clauses:
      '承诺子句来自 alignment/v1：covered 只表示存在非取消目标，不证明语义正确；已解释的未覆盖子句不计缺口。',
    inquiries:
      '未答问询来自 experience-context/v1（与 buildInquiries 同一投影）；回答状态不由覆盖判定。',
  };
}

interface SectionSize {
  total: number;
  kept: number;
  limit: number;
}

function truncationOf(sections: {
  scenarios: SectionSize;
  items: SectionSize;
  unboundObservations: SectionSize;
  checks: SectionSize;
  clauses: SectionSize;
  inquiries: SectionSize;
}): ExperienceCoverTruncation {
  const entryOf = (
    section: ExperienceCoverTruncatedSection['section'],
    size: SectionSize,
  ): ExperienceCoverTruncatedSection => ({
    section,
    ...size,
    truncated: size.total > size.kept,
  });
  // 固定顺序：既有三节在前，新节只追加。
  const entries: ExperienceCoverTruncatedSection[] = [
    entryOf('scenarios', sections.scenarios),
    entryOf('items', sections.items),
    entryOf('unbound_observations', sections.unboundObservations),
    entryOf('checks', sections.checks),
    entryOf('clauses', sections.clauses),
    entryOf('inquiries', sections.inquiries),
  ];
  return { truncated: entries.some((entry) => entry.truncated), sections: entries };
}

/**
 * 构建 experience-cover/v1。
 *
 * 纯函数、只读：同一 state / scenarios / generatedAt / limit 输出完全一致。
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
  // 子句只从 alignment/v1 取；覆盖不重新解释承诺。
  const alignment = buildAlignment(state, context.version.id, {
    generatedAt: options.generatedAt,
  });

  const limits = {
    scenarios: limitOf(options.limit, EXPERIENCE_COVER_SCENARIO_LIMIT),
    items: limitOf(options.limit, EXPERIENCE_COVER_ITEM_LIMIT),
    checks: limitOf(options.limit, EXPERIENCE_COVER_CHECK_LIMIT),
    clauses: limitOf(options.limit, EXPERIENCE_COVER_CLAUSE_LIMIT),
    inquiries: limitOf(options.limit, EXPERIENCE_COVER_INQUIRY_LIMIT),
    unboundObservations: limitOf(options.limit, EXPERIENCE_COVER_UNBOUND_OBSERVATION_LIMIT),
  };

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

  // 绑定只在确定时成立：id 优先；标题只有在同版本唯一时才是启发式候选。
  const scenarioIds = new Set(versionScenarios.map((scenario) => scenario.id));
  const titleCounts = new Map<string, number>();
  for (const scenario of versionScenarios) {
    titleCounts.set(scenario.title, (titleCounts.get(scenario.title) ?? 0) + 1);
  }
  const titleOwner = new Map<string, string>();
  for (const scenario of versionScenarios) {
    if (titleCounts.get(scenario.title) === 1) titleOwner.set(scenario.title, scenario.id);
  }
  const candidatesByScenario = new Map<string, ExperienceObservation[]>();
  const unbound: ExperienceObservation[] = [];
  for (const observation of context.observations) {
    if (scenarioIds.has(observation.scenarioKey)) continue;
    const owner = titleOwner.get(observation.scenarioKey);
    if (owner === undefined) {
      unbound.push(observation);
      continue;
    }
    const entries = candidatesByScenario.get(owner) ?? [];
    entries.push(observation);
    candidatesByScenario.set(owner, entries);
  }

  // 复用 experience-context/v1 的 stale 判定：同一版本锚点，不在这里重算。
  const staleHint = context.hints.find((hint) => hint.code === 'stale_experience');
  const staleKeys = new Set(staleHint?.refs ?? []);

  const built = versionScenarios.map((scenario) =>
    buildScenario({
      state,
      scenario,
      latestObservation: observationByKey.get(scenario.id) ?? null,
      titleCandidates: candidatesByScenario.get(scenario.id) ?? [],
      staleKeys,
      itemLimit: limits.items,
      checkLimit: limits.checks,
    }),
  );

  const allClauses: ExperienceCoverClause[] = alignment.clauses.map((clause) => ({
    key: clause.key,
    text: clause.text,
    goalIds: [...clause.goalIds],
    covered: clause.covered,
    explained: clause.explained,
    decisionId: clause.decision?.decisionId ?? null,
    unserved: !clause.covered && !clause.explained,
    heuristic: true,
    closeHint: EXPERIENCE_COVER_GAP_HINTS.clause_unserved,
  }));
  const allInquiries: ExperienceCoverInquiry[] = context.inquiries.map((inquiry) => ({
    id: inquiry.id,
    question: inquiry.question,
    options: inquiry.options.map((option) => ({ ...option })),
    blocking: inquiry.blocking,
    heuristic: true,
    closeHint: EXPERIENCE_COVER_GAP_HINTS.open_inquiry,
  }));

  const byGap = Object.fromEntries(
    EXPERIENCE_COVER_GAP_CODES.map((code) => [code, 0]),
  ) as Record<ExperienceCoverGapCode, number>;
  for (const scenario of built) {
    for (const code of scenario.gaps) byGap[code] += 1;
  }
  byGap['clause_unserved'] = allClauses.filter((clause) => clause.unserved).length;
  byGap['open_inquiry'] = allInquiries.length;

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
  const titleCandidates = built.reduce(
    (sum, scenario) => sum + scenario.titleCandidates.length,
    0,
  );

  const truncation = truncationOf({
    scenarios: {
      total: built.length,
      kept: Math.min(built.length, limits.scenarios),
      limit: limits.scenarios,
    },
    items: {
      total: built.reduce((sum, scenario) => sum + scenario.itemsTotal, 0),
      kept: built.reduce(
        (sum, scenario) => sum + Math.min(scenario.itemsTotal, limits.items),
        0,
      ),
      limit: limits.items,
    },
    unboundObservations: {
      total: unbound.length,
      kept: Math.min(unbound.length, limits.unboundObservations),
      limit: limits.unboundObservations,
    },
    checks: {
      total: built.reduce((sum, scenario) => sum + scenario.checksTotal, 0),
      kept: built.reduce(
        (sum, scenario) => sum + Math.min(scenario.checksTotal, limits.checks),
        0,
      ),
      limit: limits.checks,
    },
    clauses: {
      total: allClauses.length,
      kept: Math.min(allClauses.length, limits.clauses),
      limit: limits.clauses,
    },
    inquiries: {
      total: allInquiries.length,
      kept: Math.min(allInquiries.length, limits.inquiries),
      limit: limits.inquiries,
    },
  });

  const notes: string[] = [
    '场景是外部描述性数据（eventSourced: false），可能比事件账本旧；覆盖不是事实，也不进入门禁。',
    '缺口是启发式提示（heuristic: true），每节独立截断；不改变 ready / complete / ship，也不改变任何命令的合法性。',
  ];
  if (built.length === 0) {
    notes.push('该版本没有体验场景：scenarios 为空，不代表已覆盖。');
  }
  if (ignoredScenarios > 0) {
    notes.push(`已忽略 ${ignoredScenarios} 个其他版本的体验场景。`);
  }
  if (titleCandidates > 0) {
    notes.push(
      `${titleCandidates} 条观察按「同版本唯一标题」列为启发式候选：标题不是场景 id，候选不构成确定绑定。`,
    );
  }
  if (unbound.length > 0) {
    notes.push(
      `${unbound.length} 条最新观察未绑定到本版本场景：只按 scenarioKey === scenario.id 确定绑定，不按前缀或相似度猜测。`,
    );
  }
  if (staleKeys.size > 0) {
    notes.push(
      `${staleKeys.size} 条最新观察早于版本最近一次交付 / 预期变更：已按 experience-context/v1 的同一判定标 stale。`,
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
    scenarios: built.slice(0, limits.scenarios),
    unboundObservations: unbound.slice(0, limits.unboundObservations),
    clauses: allClauses.slice(0, limits.clauses),
    clausesTotal: allClauses.length,
    clausesTruncated: allClauses.length > limits.clauses,
    inquiries: allInquiries.slice(0, limits.inquiries),
    inquiriesTotal: allInquiries.length,
    inquiriesTruncated: allInquiries.length > limits.inquiries,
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
      titleCandidates,
      staleObservations: staleKeys.size,
      byGap,
    },
    truncation,
    notes,
    boundary: boundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// cover-context/v1：覆盖 + 事实索引 + 草案合同
// ---------------------------------------------------------------------------

/** 覆盖上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const COVER_CONTEXT_SCHEMA_VERSION = 'cover-context/v1' as const;

/** 覆盖草案协议版本；与上下文合同使用同一个常量。 */
export const COVER_DRAFT_SCHEMA_VERSION = 'cover-draft/v1' as const;

/**
 * 事实索引的固定前缀顺序。新增种类只能追加到末尾，保证既有 ref 与顺序不变。
 *
 * ref 统一是 `kind:id`：kind 来自本表，id 只用现有实体 id、条件 id 或它们的
 * 确定组合，不生成随机 id。
 */
export const COVER_FACT_KINDS = [
  'version',
  'scenario',
  'goal',
  'item',
  'check',
  'clause',
  'inquiry',
  'experience',
] as const;

export type CoverFactKind = (typeof COVER_FACT_KINDS)[number];

/** 每种事实默认最多保留多少条；--limit 可以收紧或放大，但受覆盖上限约束。 */
export const COVER_FACT_KIND_LIMIT = 100;

/** 问询 scopeId 的长度上限；与其它实体引用同一口径。 */
export const COVER_SCOPE_ID_MAX_LENGTH = 200;

/** 一条稳定事实：ref 是草案 refs 唯一可引用的字符串。 */
export interface CoverFact {
  ref: string;
  kind: CoverFactKind;
  id: string;
  label: string;
  detail: string | null;
}

/** 单种事实的计数：total 是截断前全量，kept 是实际输出。 */
export interface CoverFactKindCount {
  total: number;
  kept: number;
}

export interface CoverFactCounts {
  total: number;
  kept: number;
  byKind: Record<CoverFactKind, CoverFactKindCount>;
}

/** 单种事实的显式截断：不静默丢。 */
export interface CoverFactSectionTruncation {
  kind: CoverFactKind;
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface CoverFactTruncation {
  limit: number;
  truncated: boolean;
  /** 固定 COVER_FACT_KINDS 顺序。 */
  sections: CoverFactSectionTruncation[];
}

/** 草案合同：给 Agent 的同一份约定，不随项目变化。 */
export interface CoverDraftContract {
  schemaVersion: typeof COVER_DRAFT_SCHEMA_VERSION;
  operations: readonly CoverDraftOperationType[];
  limits: {
    operations: number;
    refs: number;
    ref: number;
    text: number;
    falsify: number;
    supersedes: number;
    reason: number;
    intent: number;
    inquiryOptions: number;
  };
  envelope: string;
  reference: string;
  scenario: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/**
 * cover-context/v1：experience-cover/v1 的全部字段 + 事实索引 + 草案合同。
 *
 * 只是只读输入：不自动生成草案、不调用 LLM、不写 state。
 */
export interface CoverContext extends Omit<ExperienceCover, 'schemaVersion'> {
  schemaVersion: typeof COVER_CONTEXT_SCHEMA_VERSION;
  /** 稳定事实索引：草案 refs 只能引用这里的 ref。 */
  facts: CoverFact[];
  factCounts: CoverFactCounts;
  factTruncation: CoverFactTruncation;
  draft: CoverDraftContract;
}

interface CoverFactBuckets {
  byKind: Record<CoverFactKind, CoverFact[]>;
}

function emptyFactBuckets(): CoverFactBuckets {
  return {
    byKind: {
      version: [],
      scenario: [],
      goal: [],
      item: [],
      check: [],
      clause: [],
      inquiry: [],
      experience: [],
    },
  };
}

/** 从覆盖投影收集事实候选：只搬运已存在的字段，不重算任何规则。 */
function coverFactBuckets(state: ProjectState, cover: ExperienceCover): CoverFactBuckets {
  const buckets = emptyFactBuckets();
  const seen = new Set<string>();
  const push = (
    kind: CoverFactKind,
    id: string,
    label: string,
    detail: string | null = null,
  ): void => {
    const ref = `${kind}:${id}`;
    if (seen.has(ref)) return;
    seen.add(ref);
    buckets.byKind[kind].push({ ref, kind, id, label, detail });
  };

  push(
    'version',
    cover.version.id,
    cover.version.name,
    `版本 · ${cover.version.status} · revision ${cover.baseRevision}`,
  );
  for (const scenario of cover.scenarios) {
    push(
      'scenario',
      scenario.scenarioId,
      scenario.title,
      `场景 · 目标 ${scenario.goalIds.length} · 事项 ${scenario.itemIds.length} · 缺口 ${scenario.gaps.length}`,
    );
    for (const goalId of scenario.goalIds) {
      const goal = state.goals[goalId];
      if (goal === undefined) {
        push('goal', goalId, goalId, '目标缺失：场景引用但当前不存在');
      } else {
        push('goal', goalId, goal.name, `目标 · ${goal.status} · ${goal.kind}`);
      }
    }
    for (const item of scenario.items) {
      push(
        'item',
        item.id,
        item.name,
        `事项 · ${item.status}${item.unfinished ? ' · 未完成' : ''}`,
      );
    }
    for (const check of scenario.checks) {
      push(
        'check',
        `${check.itemId}:${check.criterionId}`,
        check.criterionDescription,
        `事项=${check.itemId} · 必需=${check.required} · 条件=${check.criterionStatus} · 检查=${check.outcome} · 证据=${check.evidenceCount}`,
      );
    }
    if (scenario.latestObservation !== null) {
      const observation = scenario.latestObservation;
      push(
        'experience',
        observation.scenarioKey,
        observation.title,
        `观察 · outcome=${observation.outcome} · event=${observation.eventId} · r${observation.projectRevision}${
          scenario.latestObservationStale ? ' · stale' : ''
        }`,
      );
    }
    for (const candidate of scenario.titleCandidates) {
      const observation = candidate.observation;
      push(
        'experience',
        observation.scenarioKey,
        observation.title,
        `观察（标题候选，非绑定） · outcome=${observation.outcome} · event=${observation.eventId} · r${observation.projectRevision}${
          candidate.stale ? ' · stale' : ''
        }`,
      );
    }
  }
  for (const observation of cover.unboundObservations) {
    push(
      'experience',
      observation.scenarioKey,
      observation.title,
      `未绑定观察 · outcome=${observation.outcome} · event=${observation.eventId} · r${observation.projectRevision}`,
    );
  }
  for (const clause of cover.clauses) {
    push(
      'clause',
      clause.key,
      clause.text.length === 0 ? '（子句为空）' : clause.text,
      `子句 · covered=${clause.covered} · explained=${clause.explained}${
        clause.unserved ? ' · unserved' : ''
      }`,
    );
  }
  for (const inquiry of cover.inquiries) {
    push(
      'inquiry',
      inquiry.id,
      inquiry.question,
      `问询 · blocking=${inquiry.blocking} · 选项=${inquiry.options.length}`,
    );
  }
  return buckets;
}

function buildCoverFacts(
  state: ProjectState,
  cover: ExperienceCover,
  limit: number,
): { facts: CoverFact[]; counts: CoverFactCounts; truncation: CoverFactTruncation } {
  const buckets = coverFactBuckets(state, cover);
  const facts: CoverFact[] = [];
  const byKind = {} as Record<CoverFactKind, CoverFactKindCount>;
  const sections: CoverFactSectionTruncation[] = [];
  let total = 0;
  for (const kind of COVER_FACT_KINDS) {
    const all = buckets.byKind[kind];
    const kept = all.slice(0, limit);
    total += all.length;
    byKind[kind] = { total: all.length, kept: kept.length };
    sections.push({
      kind,
      total: all.length,
      kept: kept.length,
      limit,
      truncated: all.length > kept.length,
    });
    facts.push(...kept);
  }
  return {
    facts,
    counts: { total, kept: facts.length, byKind },
    truncation: { limit, truncated: sections.some((section) => section.truncated), sections },
  };
}

function coverDraftContractOf(): CoverDraftContract {
  return {
    schemaVersion: COVER_DRAFT_SCHEMA_VERSION,
    operations: [...COVER_DRAFT_OPERATIONS],
    limits: {
      operations: PROPOSAL_COMMAND_LIMIT,
      refs: REQUIREMENT_REFS_LIMIT,
      ref: REQUIREMENT_REF_MAX_LENGTH,
      text: REQUIREMENT_TEXT_MAX_LENGTH,
      falsify: REQUIREMENT_FALSIFY_MAX_LENGTH,
      supersedes: REQUIREMENT_SUPERSEDES_LIMIT,
      reason: EXPERIENCE_PROPOSAL_REASON_LIMIT,
      intent: EXPERIENCE_INTENT_MAX_LENGTH,
      inquiryOptions: INQUIRY_OPTION_LIMIT,
    },
    envelope:
      '信封：schemaVersion / version（或 versionId）/ baseRevision / reason / intent? / proposalId? / planId? / operations（1–49）。',
    reference:
      'record_requirement.refs 只能引用本上下文 facts[].ref（如 scenario:<id>、goal:<id>、item:<id>、check:<事项>:<条件>、clause:<key>、inquiry:<id>、experience:<scenarioKey>）；未知 ref 直接阻断。',
    scenario:
      'record_experience.scenarioKey 不绑定场景表：命中场景 id 才进入覆盖；未命中只给 unbound_scenario 警告，不阻断（§46.12，不制造假门禁）。',
    check: 'rdhub cover propose --from <文件> --dry-run：解析草案、校验基线 / refs 并逐条命令预演，不落库。',
    propose: 'rdhub cover propose --from <文件>：校验通过后只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只裁决，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
    readBack: 'rdhub cover <版本>：应用后读回覆盖、观察与缺口。',
  };
}

/**
 * 构建 cover-context/v1。
 *
 * 纯函数、只读：同一 state / scenarios / generatedAt / limit 输出完全一致。
 * 不自动生成草案，也不调用 LLM；草案由人或 Agent 编写。
 */
export function buildCoverContext(
  state: ProjectState,
  versionRef: string,
  scenarios: readonly ExperienceScenarioInput[],
  options: BuildExperienceCoverOptions,
): CoverContext {
  const cover = buildExperienceCoverage(state, versionRef, scenarios, options);
  const factLimit = limitOf(options.limit, COVER_FACT_KIND_LIMIT);
  const built = buildCoverFacts(state, cover, factLimit);
  return {
    ...cover,
    schemaVersion: COVER_CONTEXT_SCHEMA_VERSION,
    facts: built.facts,
    factCounts: built.counts,
    factTruncation: built.truncation,
    draft: coverDraftContractOf(),
    notes: [
      ...cover.notes,
      'cover-context 只增加事实索引与草案合同：不自动生成草案，也不调用 LLM。',
      '草案只允许 record_inquiry / record_experience / record_requirement；cover propose 只记录提案，不批准、不应用。',
    ],
  };
}

// ---------------------------------------------------------------------------
// cover-draft/v1：结构校验 + 引用校验 + 命令编译
// ---------------------------------------------------------------------------

/** 草案白名单操作；顺序即合同里的固定顺序。 */
export const COVER_DRAFT_OPERATIONS = [
  'record_inquiry',
  'record_experience',
  'record_requirement',
] as const;

export type CoverDraftOperationType = (typeof COVER_DRAFT_OPERATIONS)[number];

export interface CoverInquiryOperation {
  type: 'record_inquiry';
  scope: InquiryScope;
  scopeId?: string;
  question: string;
  options: InquiryOptionInput[];
  recommendationIndex?: number;
  blocking: boolean;
}

export interface CoverExperienceOperation {
  type: 'record_experience';
  scenarioKey: string;
  title: string;
  expectation: string;
  description: string;
  outcome: ExperienceOutcome;
}

export interface CoverRequirementOperation {
  type: 'record_requirement';
  kind: RequirementKind;
  text: string;
  refs?: string[];
  falsify?: string;
  supersedes?: string[];
  reason?: string;
}

export type CoverDraftOperation =
  | CoverInquiryOperation
  | CoverExperienceOperation
  | CoverRequirementOperation;

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface CoverDraft {
  schemaVersion: typeof COVER_DRAFT_SCHEMA_VERSION;
  version: string;
  baseRevision: number;
  reason: string;
  intent?: string;
  proposalId?: string;
  planId?: string;
  operations: CoverDraftOperation[];
}

const COVER_DRAFT_FIELDS = [
  'schemaVersion',
  'version',
  'versionId',
  'baseRevision',
  'reason',
  'intent',
  'proposalId',
  'planId',
  'operations',
] as const;

const COVER_INQUIRY_FIELDS = [
  'type',
  'scope',
  'scopeId',
  'question',
  'options',
  'recommendationIndex',
  'blocking',
] as const;

const COVER_EXPERIENCE_FIELDS = [
  'type',
  'scenarioKey',
  'title',
  'expectation',
  'description',
  'outcome',
] as const;

const COVER_REQUIREMENT_FIELDS = [
  'type',
  'kind',
  'text',
  'refs',
  'falsify',
  'supersedes',
  'reason',
] as const;

function requiredBoolean(
  record: Record<string, unknown>,
  key: string,
  field: string,
): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') {
    throw invalid(`${field} 必须是布尔值`, { field, value });
  }
  return value;
}

function optionalIndex(
  record: Record<string, unknown>,
  key: string,
  field: string,
  max: number,
): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= max) {
    throw invalid(`${field} 必须是 0..${max - 1} 的整数：${String(value)}`, { field, value });
  }
  return value;
}

function parseInquiryOptions(value: unknown, field: string): InquiryOptionInput[] {
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  if (value.length < 1 || value.length > INQUIRY_OPTION_LIMIT) {
    throw invalid(`${field} 必须是 1–${INQUIRY_OPTION_LIMIT} 条：${value.length}`, {
      field,
      count: value.length,
      limit: INQUIRY_OPTION_LIMIT,
    });
  }
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const itemField = `${field}[${index}]`;
    const record = parseDraftObject(entry, itemField);
    assertDraftFields(record, ['label', 'tradeoff'], itemField);
    const label = requiredDraftText(
      record,
      'label',
      `${itemField}.label`,
      INQUIRY_OPTION_LABEL_MAX_LENGTH,
    );
    if (seen.has(label)) {
      throw new DomainError('DUPLICATE', `${field} 选项重复：${label}`, {
        field,
        index,
        label,
      });
    }
    seen.add(label);
    const tradeoff = optionalDraftText(
      record,
      'tradeoff',
      `${itemField}.tradeoff`,
      INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
    );
    return { label, ...(tradeoff === undefined ? {} : { tradeoff }) };
  });
}

function parseInquiryScope(
  record: Record<string, unknown>,
  field: string,
): { scope: InquiryScope; scopeId: string | undefined } {
  const scope = record['scope'];
  if (!INQUIRY_SCOPES.includes(scope as InquiryScope)) {
    throw invalid(
      `${field}.scope 非法：${String(scope)}（可选 ${INQUIRY_SCOPES.join(' / ')}）`,
      { field, scope },
    );
  }
  const scopeId = optionalDraftText(record, 'scopeId', `${field}.scopeId`, COVER_SCOPE_ID_MAX_LENGTH);
  if (scope === 'project' && scopeId !== undefined) {
    throw invalid(`${field}：project 范围不接受 scopeId`, { field, scopeId });
  }
  if (scope !== 'project' && scopeId === undefined) {
    throw invalid(`${field}：${String(scope)} 范围必须指定 scopeId`, { field, scope });
  }
  return { scope: scope as InquiryScope, scopeId };
}

function parseCoverOperation(value: unknown, index: number): CoverDraftOperation {
  const field = `operations[${index}]`;
  const record = parseDraftObject(value, field);
  const type = record['type'];
  if (typeof type !== 'string' || !(COVER_DRAFT_OPERATIONS as readonly string[]).includes(type)) {
    throw invalid(
      `${field}.type 非法：${String(type)}（可选 ${COVER_DRAFT_OPERATIONS.join(' / ')}）`,
      { field, type },
    );
  }

  if (type === 'record_requirement') {
    assertDraftFields(record, COVER_REQUIREMENT_FIELDS, field);
    const kind = record['kind'];
    if (!isRequirementKind(kind)) {
      throw invalid(
        `${field}.kind 非法：${String(kind)}（可选 ${REQUIREMENT_KINDS.join(' / ')}）`,
        { field, kind },
      );
    }
    const text = requiredDraftText(record, 'text', `${field}.text`, REQUIREMENT_TEXT_MAX_LENGTH);
    const refs =
      record['refs'] === undefined
        ? undefined
        : draftIdArray(record['refs'], `${field}.refs`, REQUIREMENT_REFS_LIMIT, false);
    const falsify = optionalDraftText(
      record,
      'falsify',
      `${field}.falsify`,
      REQUIREMENT_FALSIFY_MAX_LENGTH,
    );
    if (kind === 'assumption' && falsify === undefined) {
      throw invalid(`${field}.falsify：assumption 必须给出可证伪条件`, {
        field: `${field}.falsify`,
        kind,
      });
    }
    const supersedes =
      record['supersedes'] === undefined
        ? undefined
        : draftIdArray(
            record['supersedes'],
            `${field}.supersedes`,
            REQUIREMENT_SUPERSEDES_LIMIT,
            false,
          );
    const reason = optionalDraftText(
      record,
      'reason',
      `${field}.reason`,
      REQUIREMENT_REASON_MAX_LENGTH,
    );
    return {
      type,
      kind,
      text,
      ...(refs === undefined ? {} : { refs }),
      ...(falsify === undefined ? {} : { falsify }),
      ...(supersedes === undefined ? {} : { supersedes }),
      ...(reason === undefined ? {} : { reason }),
    };
  }

  if (type === 'record_experience') {
    assertDraftFields(record, COVER_EXPERIENCE_FIELDS, field);
    const scenarioKey = requiredDraftText(
      record,
      'scenarioKey',
      `${field}.scenarioKey`,
      EXPERIENCE_SCENARIO_KEY_MAX_LENGTH,
    );
    if (!EXPERIENCE_SCENARIO_KEY_PATTERN.test(scenarioKey)) {
      throw invalid(
        `${field}.scenarioKey 只能包含字母、数字、点、下划线、连字符：${scenarioKey}`,
        { field: `${field}.scenarioKey`, scenarioKey },
      );
    }
    const title = requiredDraftText(record, 'title', `${field}.title`, EXPERIENCE_TITLE_MAX_LENGTH);
    const expectation = requiredDraftText(
      record,
      'expectation',
      `${field}.expectation`,
      EXPERIENCE_EXPECTATION_MAX_LENGTH,
    );
    const description = requiredDraftText(
      record,
      'description',
      `${field}.description`,
      EXPERIENCE_DESCRIPTION_MAX_LENGTH,
    );
    const outcome = record['outcome'];
    if (!isExperienceOutcome(outcome)) {
      throw invalid(
        `${field}.outcome 非法：${String(outcome)}（可选 ${EXPERIENCE_OUTCOMES.join(' / ')}）`,
        { field: `${field}.outcome`, outcome },
      );
    }
    return { type, scenarioKey, title, expectation, description, outcome };
  }

  assertDraftFields(record, COVER_INQUIRY_FIELDS, field);
  const { scope, scopeId } = parseInquiryScope(record, field);
  const question = requiredDraftText(
    record,
    'question',
    `${field}.question`,
    INQUIRY_QUESTION_MAX_LENGTH,
  );
  const options = parseInquiryOptions(record['options'], `${field}.options`);
  const recommendationIndex = optionalIndex(
    record,
    'recommendationIndex',
    `${field}.recommendationIndex`,
    options.length,
  );
  const blocking = requiredBoolean(record, 'blocking', `${field}.blocking`);
  return {
    type: 'record_inquiry',
    scope,
    ...(scopeId === undefined ? {} : { scopeId }),
    question,
    options,
    ...(recommendationIndex === undefined ? {} : { recommendationIndex }),
    blocking,
  };
}

/**
 * 解析 cover-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限校验；baseRevision 与 refs 命中由
 * buildCoverProposalCommand 对照当前 cover-context/v1 校验。
 */
export function parseCoverDraft(value: unknown): CoverDraft {
  const record = parseDraftObject(value, '草案');
  assertDraftFields(record, COVER_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== COVER_DRAFT_SCHEMA_VERSION) {
    throw invalid(`schemaVersion 必须是 ${COVER_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`, {
      field: 'schemaVersion',
    });
  }
  if (record['version'] !== undefined && record['versionId'] !== undefined) {
    throw invalid('version 与 versionId 只能提供一个', { field: 'version' });
  }
  const versionKey = record['version'] !== undefined ? 'version' : 'versionId';
  const version = requiredDraftText(
    record,
    versionKey,
    'version',
    EXPERIENCE_VERSION_REF_MAX_LENGTH,
  );
  const rawBaseRevision = record['baseRevision'];
  if (
    typeof rawBaseRevision !== 'number' ||
    !Number.isInteger(rawBaseRevision) ||
    rawBaseRevision < 0
  ) {
    throw invalid('baseRevision 必须是非负整数', {
      field: 'baseRevision',
      value: rawBaseRevision,
    });
  }
  const reason = requiredDraftText(record, 'reason', 'reason', EXPERIENCE_PROPOSAL_REASON_LIMIT);
  const intent = optionalDraftText(record, 'intent', 'intent', EXPERIENCE_INTENT_MAX_LENGTH);
  const proposalId = optionalDraftText(
    record,
    'proposalId',
    'proposalId',
    EXPERIENCE_PROPOSAL_ID_LIMIT,
  );
  const planId = optionalDraftText(record, 'planId', 'planId', EXPERIENCE_PROPOSAL_ID_LIMIT);

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw invalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw invalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > PROPOSAL_COMMAND_LIMIT) {
    throw invalid(
      `operations 不能超过 ${PROPOSAL_COMMAND_LIMIT} 个：${rawOperations.length}`,
      { field: 'operations', count: rawOperations.length, limit: PROPOSAL_COMMAND_LIMIT },
    );
  }
  const operations = rawOperations.map(parseCoverOperation);

  return {
    schemaVersion: COVER_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision: rawBaseRevision,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    operations,
  };
}

/**
 * 草案 → 命令。
 *
 * 只编译白名单命令 record_inquiry / record_experience / record_requirement；
 * 不执行命令，也不检查版本或实体是否存在。
 */
export function coverDraftCommands(versionId: string, draft: CoverDraft): Command[] {
  return draft.operations.map((operation) => {
    switch (operation.type) {
      case 'record_inquiry':
        return {
          type: 'record_inquiry',
          scope: operation.scope,
          ...(operation.scopeId === undefined ? {} : { scopeId: operation.scopeId }),
          question: operation.question,
          options: operation.options.map((option) => ({ ...option })),
          ...(operation.recommendationIndex === undefined
            ? {}
            : { recommendationIndex: operation.recommendationIndex }),
          blocking: operation.blocking,
        };
      case 'record_experience':
        return {
          type: 'record_experience',
          versionId,
          scenarioKey: operation.scenarioKey,
          title: operation.title,
          expectation: operation.expectation,
          description: operation.description,
          outcome: operation.outcome,
          reason: draft.reason,
        };
      case 'record_requirement':
        return {
          type: 'record_requirement',
          versionId,
          kind: operation.kind,
          text: operation.text,
          ...(operation.refs === undefined ? {} : { refs: operation.refs }),
          ...(operation.falsify === undefined ? {} : { falsify: operation.falsify }),
          ...(operation.supersedes === undefined ? {} : { supersedes: operation.supersedes }),
          ...(operation.reason === undefined ? {} : { reason: operation.reason }),
        };
      default: {
        const exhaustive: never = operation;
        throw invalid('未知覆盖草案操作', { operation: exhaustive });
      }
    }
  });
}

/** 草案级 finding；code 固定小写，便于 CLI / Agent 稳定判断。 */
export interface CoverProposalFinding {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  /** 0 开始的操作下标；草案级问题为 null。 */
  operationIndex: number | null;
  /** 相关 ref；无法定位时为 null。 */
  ref: string | null;
  commandIndex: number | null;
  entityId: string | null;
}

/** 固定 finding code 顺序；同 code 保持产生顺序。 */
export const COVER_PROPOSAL_FINDING_CODES = [
  'stale_base',
  'unknown_ref',
  'unbound_scenario',
] as const;

function coverFinding(
  code: string,
  severity: CoverProposalFinding['severity'],
  message: string,
  extra: Partial<
    Pick<CoverProposalFinding, 'operationIndex' | 'ref' | 'commandIndex' | 'entityId'>
  > = {},
): CoverProposalFinding {
  return {
    code,
    severity,
    message,
    operationIndex: extra.operationIndex ?? null,
    ref: extra.ref ?? null,
    commandIndex: extra.commandIndex ?? null,
    entityId: extra.entityId ?? null,
  };
}

function sortCoverFindings(
  findings: readonly CoverProposalFinding[],
): CoverProposalFinding[] {
  const rank = new Map<string, number>(
    COVER_PROPOSAL_FINDING_CODES.map((code, index) => [code, index]),
  );
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((left, right) => {
      const leftRank = rank.get(left.finding.code) ?? COVER_PROPOSAL_FINDING_CODES.length;
      const rightRank = rank.get(right.finding.code) ?? COVER_PROPOSAL_FINDING_CODES.length;
      return leftRank - rightRank || left.index - right.index;
    })
    .map((entry) => entry.finding);
}

function planFindingToCover(finding: PlanCheckFinding): CoverProposalFinding {
  return {
    code: finding.code,
    severity: finding.severity,
    message: finding.message,
    operationIndex: null,
    ref: null,
    commandIndex: finding.commandIndex,
    entityId: finding.entityId,
  };
}

export interface BuildCoverProposalInput {
  /** 草案 JSON；结构见 CoverDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
  /** 版本体验场景；与 rdhub cover 使用同一份外部描述性数据。 */
  scenarios?: readonly ExperienceScenarioInput[];
}

export interface CoverProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标版本。 */
  versionId: string;
  /** 内嵌的草案命令条数。 */
  operationCount: number;
  blocking: number;
  warning: number;
  findings: CoverProposalFinding[];
}

export type BuildCoverProposalResult =
  | (CoverProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (CoverProposalSummary & { ok: false });

/**
 * 把 cover-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构 / 长度由 parseCoverDraft 校验；
 * - baseRevision 必须等于当前 revision，否则 stale_base（blocking）；
 * - record_requirement.refs 必须命中 cover-context/v1 的 facts[].ref，
 *   否则 unknown_ref（blocking）；
 * - record_experience.scenarioKey 不强制绑定场景表：未命中只给 unbound_scenario
 *   警告（§46.12），命中场景 id 时应用后自然进入覆盖；
 * - 其余领域语义由命令层 checkPlan / simulatePlan 预演；
 * - 只记录提案，不批准、不执行内嵌命令。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildCoverProposalCommand(
  state: ProjectState,
  input: BuildCoverProposalInput,
  context: CommandContext,
): BuildCoverProposalResult {
  const draft = parseCoverDraft(input.draft);
  const coverContext = buildCoverContext(
    state,
    draft.version,
    input.scenarios ?? [],
    { generatedAt: state.project.updatedAt },
  );
  const versionId = coverContext.version.id;
  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  const commands = coverDraftCommands(versionId, draft);

  const findings: CoverProposalFinding[] = [];
  if (draft.baseRevision !== coverContext.baseRevision) {
    findings.push(
      coverFinding(
        'stale_base',
        'blocking',
        `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${coverContext.baseRevision}，请重新读取 cover context`,
        { entityId: versionId },
      ),
    );
  }

  const factRefs = new Set(coverContext.facts.map((fact) => fact.ref));
  const scenarioIds = new Set(coverContext.scenarios.map((scenario) => scenario.scenarioId));
  const titleCounts = new Map<string, number>();
  for (const scenario of coverContext.scenarios) {
    titleCounts.set(scenario.title, (titleCounts.get(scenario.title) ?? 0) + 1);
  }

  draft.operations.forEach((operation, operationIndex) => {
    if (operation.type === 'record_requirement') {
      for (const ref of operation.refs ?? []) {
        if (factRefs.has(ref)) continue;
        findings.push(
          coverFinding(
            'unknown_ref',
            'blocking',
            `operations[${operationIndex}].refs 未命中 cover 事实索引：${ref}（可能是上下文截断；提高 --limit 后重试）`,
            { operationIndex, ref },
          ),
        );
      }
    }
    if (operation.type === 'record_experience' && !scenarioIds.has(operation.scenarioKey)) {
      const titleCandidate = titleCounts.get(operation.scenarioKey) === 1;
      findings.push(
        coverFinding(
          'unbound_scenario',
          'warning',
          `operations[${operationIndex}].scenarioKey 未命中当前版本场景：${operation.scenarioKey}；仍允许记录（§46.12：不按场景表强绑），但不会进入覆盖${
            titleCandidate ? '，只会列为唯一标题候选' : ''
          }`,
          { operationIndex, ref: `scenario:${operation.scenarioKey}` },
        ),
      );
    }
  });

  const ordered = sortCoverFindings(findings);
  const blocking = ordered.filter((finding) => finding.severity === 'blocking').length;
  const warning = ordered.length - blocking;
  if (blocking > 0) {
    return {
      ok: false,
      proposalId,
      planId,
      baselineRevision: draft.baseRevision,
      versionId,
      operationCount: commands.length,
      blocking,
      warning,
      findings: ordered,
    };
  }

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: draft.baseRevision,
    },
    context,
  );

  const merged = sortCoverFindings([
    ...ordered,
    ...built.findings.map(planFindingToCover),
  ]);
  const mergedBlocking = merged.filter((finding) => finding.severity === 'blocking').length;
  const mergedWarning = merged.length - mergedBlocking;

  if (!built.ok) {
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId,
      operationCount: commands.length,
      blocking: mergedBlocking,
      warning: mergedWarning,
      findings: merged,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId,
    operationCount: commands.length,
    blocking: mergedBlocking,
    warning: mergedWarning,
    findings: merged,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
