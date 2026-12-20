import {
  EXPERIENCE_COVER_GAP_CODES,
  buildExperienceCoverage,
  type ExperienceCover,
  type ExperienceCoverClause,
  type ExperienceCoverGapCode,
  type ExperienceCoverInquiry,
  type ExperienceCoverScenario,
  type ExperienceCoverTruncatedSection,
  type ExperienceScenarioInput,
  type ProjectState,
} from '@project-engine/core';
import {
  experienceObservationView,
  type ExperienceObservationView,
} from './experience';

/**
 * 版本「体验覆盖」分节的纯展示函数。
 *
 * 边界：
 * - 只调用 core 的 buildExperienceCoverage，gap、观察、计数、截断与边界说明都原样搬运；
 * - 只做分组、中文标签、空态与摘要，不重算 gap、严重度或进度；
 * - 不读写 state、不构造命令：页面负责传入 state 与已加载场景，并且只读展示。
 */

// ---------------------------------------------------------------------------
// 标签
// ---------------------------------------------------------------------------

/** 缺口 code 的中文标签；顺序仍由 core 的 EXPERIENCE_COVER_GAP_CODES 决定。 */
export const EXPERIENCE_COVER_GAP_LABEL: Record<ExperienceCoverGapCode, string> = {
  scenario_no_goal: '场景无目标',
  scenario_goal_missing: '场景目标缺失',
  goal_no_item: '目标无事项',
  item_unfinished: '事项未完成',
  criterion_unmet: '必要条件未满足',
  never_experienced: '从未体验',
  failed_experience: '最新体验失败',
  unknown_experience: '体验结果未知',
  evidence_missing: '缺少证据',
  check_failed: '检查未通过',
  check_stale: '检查已过期',
  clause_unserved: '承诺子句未服务',
  stale_experience: '观察可能过期',
  open_inquiry: '未答问询',
};

/** 截断分节的中文名；顺序沿用 core 的 sections。 */
export const EXPERIENCE_COVER_SECTION_LABEL: Record<
  ExperienceCoverTruncatedSection['section'],
  string
> = {
  scenarios: '场景',
  items: '事项',
  unbound_observations: '未绑定观察',
  checks: '检查',
  clauses: '承诺子句',
  inquiries: '未答问询',
};

const NO_REFS_TEXT = '（无引用）';

// ---------------------------------------------------------------------------
// 计数与摘要
// ---------------------------------------------------------------------------

export interface ExperienceCoverGapCountView {
  code: ExperienceCoverGapCode;
  label: string;
  count: number;
}

/** 按 core 固定 code 顺序给出计数；为 0 的 code 也保留，页面自行过滤。 */
export function experienceCoverGapCounts(
  cover: Pick<ExperienceCover, 'counts'>,
): ExperienceCoverGapCountView[] {
  return EXPERIENCE_COVER_GAP_CODES.map((code) => ({
    code,
    label: EXPERIENCE_COVER_GAP_LABEL[code],
    count: cover.counts.byGap[code],
  }));
}

/** 摘要行：所有数字都直接来自 core 的 counts，不在这里重新统计。 */
export function experienceCoverSummaryLines(cover: ExperienceCover): string[] {
  const counts = cover.counts;
  const observations = counts.observations;
  const gaps = experienceCoverGapCounts(cover).filter((entry) => entry.count > 0);
  return [
    `${cover.version.name}（${cover.version.id}）· ${cover.schemaVersion} · revision ${cover.baseRevision}`,
    `场景 ${counts.scenarios}（完整 ${counts.completeScenarios} / 忽略 ${counts.ignoredScenarios}）· 目标 ${counts.goals}（缺失 ${counts.missingGoals}）· 事项 ${counts.items}（完成 ${counts.finishedItems}）· 未满足必要条件 ${counts.unmetCriteria}`,
    `观察：通过 ${observations.pass} / 失败 ${observations.fail} / 未知 ${observations.unknown}（已绑定 ${counts.boundObservations} · 标题候选 ${counts.titleCandidates} · 未绑定 ${counts.unboundObservations} · 过期 ${counts.staleObservations}）`,
    `缺口：${
      gaps.length === 0
        ? '（无）'
        : gaps.map((entry) => `${entry.label}（${entry.code}）${entry.count}`).join(' · ')
    }`,
  ];
}

/** 截断说明：只读 core 的 total / kept / limit，不推断丢失了什么。 */
export function experienceCoverTruncationLines(
  cover: Pick<ExperienceCover, 'truncation'>,
): string[] {
  return cover.truncation.sections
    .filter((section) => section.truncated)
    .map(
      (section) =>
        `${EXPERIENCE_COVER_SECTION_LABEL[section.section]}：显示 ${section.kept}/${section.total}（上限 ${section.limit}）`,
    );
}

// ---------------------------------------------------------------------------
// 场景分组：gap / 观察 / 标题候选
// ---------------------------------------------------------------------------

export interface ExperienceCoverGapView {
  code: ExperienceCoverGapCode;
  label: string;
  heuristic: true;
  refs: string[];
  refsText: string;
  closeHint: string;
}

/** 单场景缺口：code 顺序、引用与关闭建议都来自 core 的 gapDetails。 */
export function experienceCoverGapViews(
  scenario: Pick<ExperienceCoverScenario, 'gapDetails'>,
): ExperienceCoverGapView[] {
  return scenario.gapDetails.map((detail) => ({
    code: detail.code,
    label: EXPERIENCE_COVER_GAP_LABEL[detail.code],
    heuristic: detail.heuristic,
    refs: [...detail.refs],
    refsText: detail.refs.length === 0 ? NO_REFS_TEXT : detail.refs.join('、'),
    closeHint: detail.closeHint,
  }));
}

export interface ExperienceCoverTitleCandidateView {
  observation: ExperienceObservationView;
  stale: boolean;
  /** 固定说明：候选不是绑定。 */
  bindingLabel: string;
}

export interface ExperienceCoverScenarioView {
  scenarioId: string;
  title: string;
  complete: boolean;
  goalIds: string[];
  gaps: ExperienceCoverGapView[];
  gapEmptyText: string | null;
  observation: ExperienceObservationView | null;
  observationStale: boolean;
  observationEmptyText: string | null;
  titleCandidates: ExperienceCoverTitleCandidateView[];
  titleCandidateEmptyText: string | null;
  /** core coverage 的一行摘要，字段全部原样读取。 */
  coverageLine: string;
  itemsTruncated: boolean;
  checksTruncated: boolean;
}

function scenarioCoverageLine(scenario: ExperienceCoverScenario): string {
  const coverage = scenario.coverage;
  return [
    `目标 ${coverage.goals}${coverage.goalsMissing === 0 ? '' : `（缺失 ${coverage.goalsMissing}）`}`,
    `事项 ${coverage.items}（完成 ${coverage.finishedItems}）`,
    `未满足条件 ${coverage.unmetCriteria}`,
    `观察 ${coverage.experienced ? (coverage.outcome ?? '未知') : '无'}`,
    `缺口 ${coverage.gaps}${coverage.complete ? '（无）' : ''}`,
  ].join(' · ');
}

/** 单场景分组：不重排、不补造，全部字段来自 core 的场景条目。 */
export function experienceCoverScenarioView(
  scenario: ExperienceCoverScenario,
): ExperienceCoverScenarioView {
  const observation = scenario.latestObservation;
  return {
    scenarioId: scenario.scenarioId,
    title: scenario.title,
    complete: scenario.coverage.complete,
    goalIds: [...scenario.goalIds],
    gaps: experienceCoverGapViews(scenario),
    gapEmptyText: scenario.gaps.length === 0 ? '该场景没有覆盖缺口。' : null,
    observation:
      observation === null ? null : experienceObservationView(observation),
    observationStale: scenario.latestObservationStale,
    observationEmptyText:
      observation === null
        ? '没有确定绑定的观察：scenarioKey 必须等于场景 id。'
        : null,
    titleCandidates: scenario.titleCandidates.map((candidate) => ({
      observation: experienceObservationView(candidate.observation),
      stale: candidate.stale,
      bindingLabel: '同版本唯一标题（启发式候选，不是绑定）',
    })),
    titleCandidateEmptyText:
      scenario.titleCandidates.length === 0 ? '没有标题候选。' : null,
    coverageLine: scenarioCoverageLine(scenario),
    itemsTruncated: scenario.itemsTruncated,
    checksTruncated: scenario.checksTruncated,
  };
}

// ---------------------------------------------------------------------------
// 未绑定 / 失败观察
// ---------------------------------------------------------------------------

export interface ExperienceCoverFailedObservationView {
  observation: ExperienceObservationView;
  /** 这条失败观察在投影里的来源；只用于分组展示。 */
  source: '场景绑定' | '标题候选' | '未绑定';
}

/** 失败观察：只按 core 已给出的 outcome 过滤，不重新判断严重度。 */
export function experienceCoverFailedObservations(
  cover: ExperienceCover,
): ExperienceCoverFailedObservationView[] {
  const rows: ExperienceCoverFailedObservationView[] = [];
  for (const scenario of cover.scenarios) {
    if (scenario.latestObservation?.outcome === 'fail') {
      rows.push({
        observation: experienceObservationView(scenario.latestObservation),
        source: '场景绑定',
      });
    }
    for (const candidate of scenario.titleCandidates) {
      if (candidate.observation.outcome !== 'fail') continue;
      rows.push({
        observation: experienceObservationView(candidate.observation),
        source: '标题候选',
      });
    }
  }
  for (const observation of cover.unboundObservations) {
    if (observation.outcome !== 'fail') continue;
    rows.push({ observation: experienceObservationView(observation), source: '未绑定' });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 版本级条目：承诺子句与未答问询
// ---------------------------------------------------------------------------

export interface ExperienceCoverClauseView {
  key: string;
  text: string;
  goalIds: string[];
  status: 'covered' | 'explained' | 'unserved';
  statusLabel: string;
  closeHint: string | null;
}

function clauseView(clause: ExperienceCoverClause): ExperienceCoverClauseView {
  const status = clause.covered ? 'covered' : clause.explained ? 'explained' : 'unserved';
  return {
    key: clause.key,
    text: clause.text,
    goalIds: [...clause.goalIds],
    status,
    statusLabel:
      status === 'covered' ? '已覆盖' : status === 'explained' ? '未覆盖但已解释' : '未服务',
    closeHint: clause.unserved ? clause.closeHint : null,
  };
}

export interface ExperienceCoverInquiryView {
  id: string;
  question: string;
  blocking: boolean;
  blockingLabel: string;
  optionsText: string;
  closeHint: string;
}

function inquiryView(inquiry: ExperienceCoverInquiry): ExperienceCoverInquiryView {
  return {
    id: inquiry.id,
    question: inquiry.question,
    blocking: inquiry.blocking,
    blockingLabel: inquiry.blocking ? '阻塞' : '非阻塞',
    optionsText:
      inquiry.options.length === 0
        ? '（无选项）'
        : inquiry.options
            .map((option) =>
              option.tradeoff === null
                ? option.label
                : `${option.label}（${option.tradeoff}）`,
            )
            .join(' / '),
    closeHint: inquiry.closeHint,
  };
}

// ---------------------------------------------------------------------------
// 空态
// ---------------------------------------------------------------------------

export function experienceCoverScenarioEmptyText(
  cover: Pick<ExperienceCover, 'scenarios'>,
): string | null {
  return cover.scenarios.length === 0
    ? '该版本还没有体验场景：先到「体验场景」页签创建；空场景不代表已覆盖。'
    : null;
}

export function experienceCoverObservationEmptyText(
  cover: Pick<ExperienceCover, 'counts'>,
): string | null {
  const observations = cover.counts.observations;
  const total = observations.pass + observations.fail + observations.unknown;
  return total === 0
    ? '还没有体验观察：记录后才会出现绑定、未绑定与失败观察。'
    : null;
}

export function experienceCoverUnboundEmptyText(
  cover: Pick<ExperienceCover, 'unboundObservations'>,
): string | null {
  return cover.unboundObservations.length === 0
    ? '没有未绑定观察：只按 scenarioKey === 场景 id 确定绑定，不按前缀或相似度猜测。'
    : null;
}

/** 失败观察始终有明确文案：为空说没有，非空给出数量和下一步。 */
export function experienceCoverFailedText(cover: Pick<ExperienceCover, 'counts'>): string {
  const failed = cover.counts.observations.fail;
  return failed === 0
    ? '没有失败观察。'
    : `失败观察 ${failed} 条：复现并修复后，用同一 scenarioKey 重新记录；不要用通过代替失败。`;
}

export function experienceCoverGapEmptyText(
  cover: Pick<ExperienceCover, 'counts'>,
): string | null {
  const any = EXPERIENCE_COVER_GAP_CODES.some((code) => cover.counts.byGap[code] > 0);
  return any ? null : '没有覆盖缺口。';
}

export function experienceCoverClauseEmptyText(
  cover: Pick<ExperienceCover, 'clauses'>,
): string | null {
  return cover.clauses.length === 0 ? '没有承诺子句。' : null;
}

export function experienceCoverInquiryEmptyText(
  cover: Pick<ExperienceCover, 'inquiries'>,
): string | null {
  return cover.inquiries.length === 0 ? '没有未答问询。' : null;
}

// ---------------------------------------------------------------------------
// 总视图
// ---------------------------------------------------------------------------

export interface ExperienceCoverView {
  schemaVersion: ExperienceCover['schemaVersion'];
  generatedAt: string;
  baseRevision: number;
  eventSourced: false;
  version: ExperienceCover['version'];
  counts: ExperienceCover['counts'];
  summaryLines: string[];
  gapCounts: ExperienceCoverGapCountView[];
  scenarios: ExperienceCoverScenarioView[];
  unboundObservations: ExperienceObservationView[];
  failedObservations: ExperienceCoverFailedObservationView[];
  clauses: ExperienceCoverClauseView[];
  inquiries: ExperienceCoverInquiryView[];
  truncationLines: string[];
  notes: string[];
  gateText: string;
  coverageBoundaryText: string;
  empty: {
    scenarios: string | null;
    observations: string | null;
    unboundObservations: string | null;
    failedObservations: string;
    gaps: string | null;
    clauses: string | null;
    inquiries: string | null;
  };
}

/** 已构建投影 → 展示视图：只分组与格式化，不再判断任何规则。 */
export function experienceCoverProjectionView(cover: ExperienceCover): ExperienceCoverView {
  return {
    schemaVersion: cover.schemaVersion,
    generatedAt: cover.generatedAt,
    baseRevision: cover.baseRevision,
    eventSourced: cover.eventSourced,
    version: { ...cover.version },
    counts: {
      ...cover.counts,
      observations: { ...cover.counts.observations },
      byGap: { ...cover.counts.byGap },
    },
    summaryLines: experienceCoverSummaryLines(cover),
    gapCounts: experienceCoverGapCounts(cover),
    scenarios: cover.scenarios.map(experienceCoverScenarioView),
    unboundObservations: cover.unboundObservations.map((observation) =>
      experienceObservationView(observation),
    ),
    failedObservations: experienceCoverFailedObservations(cover),
    clauses: cover.clauses.map(clauseView),
    inquiries: cover.inquiries.map(inquiryView),
    truncationLines: experienceCoverTruncationLines(cover),
    notes: [...cover.notes],
    gateText: cover.boundary.gate,
    coverageBoundaryText: cover.boundary.coverage,
    empty: {
      scenarios: experienceCoverScenarioEmptyText(cover),
      observations: experienceCoverObservationEmptyText(cover),
      unboundObservations: experienceCoverUnboundEmptyText(cover),
      failedObservations: experienceCoverFailedText(cover),
      gaps: experienceCoverGapEmptyText(cover),
      clauses: experienceCoverClauseEmptyText(cover),
      inquiries: experienceCoverInquiryEmptyText(cover),
    },
  };
}

/**
 * 页面唯一入口：直接调用 core 的 experience-cover/v1，再映射成展示视图。
 *
 * 版本解析、场景校验、gap 判定与截断都由 core 负责；失败直接抛出（Fail Fast），
 * 页面只捕获并展示错误，不会把不可用当成空覆盖。
 */
export function experienceCoverView(
  state: ProjectState,
  versionRef: string,
  scenarios: readonly ExperienceScenarioInput[],
  options: { generatedAt: string; limit?: number },
): ExperienceCoverView {
  const cover = buildExperienceCoverage(state, versionRef, scenarios, {
    generatedAt: options.generatedAt,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
  return experienceCoverProjectionView(cover);
}
