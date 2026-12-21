/**
 * 计划修订 replan-context/v1 + replan-draft/v1：把计划体检信号变成可落地的结构修订。
 *
 * 分工：
 * - 上下文只读：计划体检信号（plan-review/v1，带稳定 ref）+ 草案上下文摘要
 *   （draft-context/v1）+ 来源块 / 活动论证 / 未答问询 / 稳定 facts；
 * - 草案只描述「回应哪些信号、要改成什么结构」：addresses 必须命中当前信号 ref，
 *   draft 复用 version-draft/v1 的 parseVersionDraft / checkVersionDraft；
 * - 成案只走 T1 的 compileVersionDraftProposal：白名单就是版本草案本身，
 *   最终落地仍是 draft 的既有命令集；不新增命令类型或事件类型。
 *
 * 原则：
 * - 不修改 state、不产生事件、不改 revision；generatedAt 由调用方注入；
 * - 不伪造 ref：信号 ref 由阶段 / code / refId 机械派生，重复时按稳定顺序加后缀；
 * - 截断显式保留 total / kept / truncated，不把截断当成「没有信号」；
 * - 启发式提示全部 heuristic: true：只是注意力，不是结论，也不进入门禁。
 */
import {
  DRAFT_CONTEXT_SCHEMA_VERSION,
  buildDraftContext,
  type DraftContext,
  type DraftContextClause,
  type DraftContextTruncations,
  type DraftContextVersionQa,
  type DraftContextVersionQaEntry,
} from './draft-context.js';
import {
  VERSION_DRAFT_SCHEMA_VERSION,
  compileVersionDraftProposal,
  parseVersionDraft,
  type VersionDraft,
  type VersionDraftPhase,
  type VersionDraftProposalFinding,
  type VersionDraftProposalMode,
} from './draft.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import type { ExperienceScenarioInput } from './experience-cover.js';
import {
  PLAN_REVIEW_SCHEMA_VERSION,
  PLAN_REVIEW_STAGE_LIMIT,
  PLAN_REVIEW_STAGES,
  buildPlanReview,
  type PlanReview,
  type PlanReviewAction,
  type PlanReviewSeverity,
  type PlanReviewStage,
  type PlanReviewStageView,
} from './plan-review.js';
import { PROPOSAL_COMMAND_LIMIT } from './proposal.js';
import type { Command } from './commands.js';
import type { CommandContext } from './runtime.js';
import { projectSources } from './source.js';
import type { LifecycleStatus, ProjectState, ProposalDiffSummary } from './types.js';

/** 计划修订上下文的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const REPLAN_CONTEXT_SCHEMA_VERSION = 'replan-context/v1' as const;

/** 计划修订草案的协议版本；上下文合同与解析共用同一个常量。 */
export const REPLAN_DRAFT_SCHEMA_VERSION = 'replan-draft/v1' as const;

/** 草案最多声明回应多少条信号。 */
export const REPLAN_ADDRESS_LIMIT = 20;

/** 单条 address 的长度上限。 */
export const REPLAN_ADDRESS_MAX_LENGTH = 200;

/** 修订原因的长度上限；与提案 reason 一致。 */
export const REPLAN_REASON_MAX_LENGTH = 500;

/** 修订意图的长度上限；与提案 intent 一致。 */
export const REPLAN_INTENT_MAX_LENGTH = 2000;

/** 上下文中来源块的默认上限；--limit 之外单独控制。 */
export const REPLAN_SOURCE_BLOCK_LIMIT = 50;

/** 来源块预览的长度上限：只给定位，不复制整篇原文。 */
export const REPLAN_SOURCE_PREVIEW_LENGTH = 160;

/** 信号 ref 的固定前缀；与来源块 / 子句 / 论证 ref 区分。 */
export const REPLAN_SIGNAL_REF_PREFIX = 'signal:';

/** 固定事实种类顺序；新增种类只能追加到末尾。 */
export const REPLAN_FACT_KINDS = [
  'signal',
  'source',
  'clause',
  'requirement',
  'inquiry',
] as const;

export type ReplanFactKind = (typeof REPLAN_FACT_KINDS)[number];

/** 启发式提示 code；固定顺序，只是注意力不是结论。 */
export const REPLAN_HINT_CODES = [
  'heuristic_attention',
  'no_signal',
  'signals_truncated',
] as const;

export type ReplanHintCode = (typeof REPLAN_HINT_CODES)[number];

export const REPLAN_HINT_CLOSE_HINTS: Readonly<Record<ReplanHintCode, string>> = {
  heuristic_attention:
    '把信号当作修订输入：先读 signals[].why / next，再决定改结构还是记录范围决定；信号本身不是门禁。',
  no_signal:
    '当前没有计划体检信号：没有可回应的修订入口；先运行 rdhub plan review <版本> 确认。',
  signals_truncated:
    '信号已截断：addresses 只能引用 signals[].ref；提高 --limit 后重新生成上下文再写草案。',
};

/** 一条启发式提示：heuristic 恒为 true。 */
export interface ReplanHint {
  code: ReplanHintCode;
  severity: 'info' | 'warning';
  heuristic: true;
  message: string;
  closeHint: string;
  refs: string[];
}

/**
 * 一条计划体检信号：plan-review/v1 动作原样搬运，外加稳定 ref。
 *
 * ref = `signal:<stage>:<code>:<refId>`；同一组合重复时按 plan-review 的固定排序
 * 追加 `#2`、`#3`…，保证同一 revision 的 ref 稳定且唯一。
 */
export interface ReplanSignal {
  ref: string;
  stage: PlanReviewStage;
  code: string;
  refId: string;
  severity: PlanReviewSeverity;
  heuristic: true;
  why: string;
  next: string;
  command: string | null;
  todo: string | null;
  refs: string[];
}

/** 来源块：只保留稳定 ref、定位与短预览。 */
export interface ReplanSourceBlock {
  ref: string;
  sourceId: string;
  title: string;
  index: number;
  length: number;
  preview: string;
}

/** 一条稳定事实：ref 是草案 / 提示可以引用的字符串。 */
export interface ReplanFact {
  ref: string;
  kind: ReplanFactKind;
  id: string;
  label: string;
  detail: string | null;
}

export interface ReplanVersion {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 版本承诺（交付描述）。 */
  promise: string;
  expectation: string | null;
}

/** 计划体检摘要：完整动作在 signals，这里只保留阶段计数与未知项。 */
export interface ReplanReviewSummary {
  schemaVersion: typeof PLAN_REVIEW_SCHEMA_VERSION;
  empty: boolean;
  stages: Array<
    Pick<
      PlanReviewStageView,
      'stage' | 'projection' | 'limit' | 'total' | 'kept' | 'truncated' | 'sourceTruncated'
    >
  >;
  counts: PlanReview['counts'];
  keptCounts: PlanReview['keptCounts'];
  unknowns: PlanReview['unknowns'];
  truncated: boolean;
  boundary: PlanReview['boundary'];
}

/** draft-context/v1 摘要：版本 / 子句 / 预期 / 已确认 Q&A / 现有树与骨架。 */
export interface ReplanDraftContextSummary {
  schemaVersion: typeof DRAFT_CONTEXT_SCHEMA_VERSION;
  version: DraftContext['version'];
  clauses: DraftContextClause[];
  expectation: string | null;
  versionQa: DraftContextVersionQaEntry[];
  tree: VersionDraft;
  skeleton: VersionDraft;
  truncation: DraftContextTruncations;
}

/** 草案合同：给 Agent 的同一份约定，不随项目变化。 */
export interface ReplanDraftContract {
  schemaVersion: typeof REPLAN_DRAFT_SCHEMA_VERSION;
  versionDraftSchemaVersion: typeof VERSION_DRAFT_SCHEMA_VERSION;
  addressSource: 'signals[].ref';
  limits: {
    addresses: number;
    address: number;
    reason: number;
    intent: number;
    proposalCommands: number;
  };
  envelope: string;
  address: string;
  draft: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

export interface ReplanSectionTruncation {
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface ReplanTruncations {
  /** limit 是每个 plan-review 阶段的上限。 */
  signals: ReplanSectionTruncation;
  sourceBlocks: ReplanSectionTruncation;
  /** 草案上下文自己的分节截断；原样保留。 */
  draftContext: DraftContextTruncations;
}

export interface ReplanCounts {
  signals: {
    total: number;
    kept: number;
    blocking: number;
    warning: number;
    info: number;
    byStage: Record<PlanReviewStage, number>;
  };
  sourceBlocks: { total: number; kept: number };
  clauses: { total: number; kept: number };
  requirements: { total: number; active: number; kept: number };
  inquiries: { total: number; blocking: number; kept: number };
  facts: { total: number; byKind: Record<ReplanFactKind, number> };
}

/** replan-context/v1 固定输出。 */
export interface ReplanContext {
  schemaVersion: typeof REPLAN_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  /** 生成上下文时的项目 revision；草案 baseRevision 必须等于它。 */
  baseRevision: number;
  version: ReplanVersion;
  review: ReplanReviewSummary;
  signals: ReplanSignal[];
  draftContext: ReplanDraftContextSummary;
  sourceBlocks: ReplanSourceBlock[];
  /** 活动需求论证（draft-context 已只保留 active）。 */
  requirements: DraftContext['requirements'];
  /** 未答问询（draft-context 的 alignment packet 投影）。 */
  inquiries: DraftContext['inquiries'];
  facts: ReplanFact[];
  counts: ReplanCounts;
  truncation: ReplanTruncations;
  hints: ReplanHint[];
  draft: ReplanDraftContract;
}

export interface BuildReplanContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** plan-review 每阶段最多保留的动作数；正整数，上限由 plan-review 自己拒绝。 */
  limit?: number;
  /** 风险处置复核点比较用的当天；缺省取 generatedAt 的日期部分。 */
  today?: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
  /** 调用方读取并注入的版本 Q&A；只投影已确认条目。 */
  versionQa?: readonly DraftContextVersionQa[];
  /** 外部描述性体验场景；缺省为空数组，不伪造场景。 */
  scenarios?: readonly ExperienceScenarioInput[];
  /** 来源块保留上限；默认 REPLAN_SOURCE_BLOCK_LIMIT。 */
  sourceBlockLimit?: number;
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

function assertFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (known.has(key)) continue;
    throw invalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
      field,
      key,
    });
  }
}

function requireText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw invalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) throw invalid(`${field} 不能为空`, { field });
  if (text.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

function optionalText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requireText(record, key, field, limit);
}

function signalLimitOf(value: number | undefined): number {
  if (value === undefined) return PLAN_REVIEW_STAGE_LIMIT;
  if (!Number.isInteger(value) || value < 1) {
    throw invalid(`limit 必须是正整数：${String(value)}`, { field: 'limit', limit: value });
  }
  return value;
}

function sourceBlockLimitOf(value: number | undefined): number {
  if (value === undefined) return REPLAN_SOURCE_BLOCK_LIMIT;
  if (!Number.isInteger(value) || value < 1) {
    throw invalid(`sourceBlockLimit 必须是正整数：${String(value)}`, {
      field: 'sourceBlockLimit',
      limit: value,
    });
  }
  return value;
}

/** 稳定信号 ref：阶段 + code + refId。 */
export function replanSignalRef(
  action: Pick<PlanReviewAction, 'stage' | 'code' | 'refId'>,
): string {
  return `${REPLAN_SIGNAL_REF_PREFIX}${action.stage}:${action.code}:${action.refId}`;
}

function signalsOf(review: PlanReview): ReplanSignal[] {
  const seen = new Map<string, number>();
  const signals: ReplanSignal[] = [];
  for (const stage of review.stages) {
    for (const action of stage.actions) {
      const base = replanSignalRef(action);
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      signals.push({
        ref: count === 1 ? base : `${base}#${count}`,
        stage: action.stage,
        code: action.code,
        refId: action.refId,
        severity: action.severity,
        heuristic: true,
        why: action.why,
        next: action.next,
        command: action.command,
        todo: action.todo,
        refs: [...action.refs],
      });
    }
  }
  return signals;
}

function sourceBlocksOf(
  state: ProjectState,
  limit: number,
): { blocks: ReplanSourceBlock[]; total: number } {
  const all: ReplanSourceBlock[] = [];
  for (const source of projectSources(state)) {
    for (const chunk of source.chunks) {
      all.push({
        ref: chunk.ref,
        sourceId: source.sourceId,
        title: source.title,
        index: chunk.index,
        length: chunk.text.length,
        preview: chunk.text.slice(0, REPLAN_SOURCE_PREVIEW_LENGTH),
      });
    }
  }
  return { blocks: all.slice(0, limit), total: all.length };
}

function reviewSummaryOf(review: PlanReview): ReplanReviewSummary {
  return {
    schemaVersion: PLAN_REVIEW_SCHEMA_VERSION,
    empty: review.empty,
    stages: review.stages.map((stage) => ({
      stage: stage.stage,
      projection: stage.projection,
      limit: stage.limit,
      total: stage.total,
      kept: stage.kept,
      truncated: stage.truncated,
      sourceTruncated: stage.sourceTruncated,
    })),
    counts: review.counts,
    keptCounts: review.keptCounts,
    unknowns: review.unknowns,
    truncated: review.truncated,
    boundary: review.boundary,
  };
}

function replanHintOf(
  code: ReplanHintCode,
  severity: ReplanHint['severity'],
  message: string,
  refs: readonly string[] = [],
): ReplanHint {
  return {
    code,
    severity,
    heuristic: true,
    message,
    closeHint: REPLAN_HINT_CLOSE_HINTS[code],
    refs: [...new Set(refs)].slice(0, 20),
  };
}

function replanDraftContractOf(): ReplanDraftContract {
  return {
    schemaVersion: REPLAN_DRAFT_SCHEMA_VERSION,
    versionDraftSchemaVersion: VERSION_DRAFT_SCHEMA_VERSION,
    addressSource: 'signals[].ref',
    limits: {
      addresses: REPLAN_ADDRESS_LIMIT,
      address: REPLAN_ADDRESS_MAX_LENGTH,
      reason: REPLAN_REASON_MAX_LENGTH,
      intent: REPLAN_INTENT_MAX_LENGTH,
      proposalCommands: PROPOSAL_COMMAND_LIMIT,
    },
    envelope:
      "信封：{ schemaVersion?: 'replan-draft/v1', baseRevision, reason, intent?, addresses, draft }；未知字段直接拒绝。",
    address:
      `addresses 1–${REPLAN_ADDRESS_LIMIT} 条：去空白、去重，必须命中当前上下文的 signals[].ref；未知 / 重复地址直接拒绝。`,
    draft:
      'draft 是 version-draft/v1：复用 parseVersionDraft 与 checkVersionDraft；只允许通过 compileVersionDraftProposal 编译，不新增命令或事件类型。',
    check: 'rdhub replan propose --from <文件> --dry-run：解析、校验地址与版本草案并预演，不落库。',
    propose:
      'rdhub replan propose --from <文件>：通过后只记录一条 record_proposal（plan.proposed），不批准、不应用、不执行内嵌命令。',
    approve: 'rdhub plan approve <提案 id>：只裁决，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案编译出的既有命令。',
    readBack: 'rdhub plan review <版本>：应用后重新体检，确认信号是否消失。',
  };
}

/**
 * 构建 replan-context/v1。
 *
 * 纯函数、只读：同一 state / versionId / options 输出完全一致。
 * 版本解析统一走 plan-review → delivery/v1；未知 / 已删除 / 重名直接抛 DomainError。
 */
export function buildReplanContext(
  state: ProjectState,
  versionId: string,
  options: BuildReplanContextOptions,
): ReplanContext {
  if (typeof options.generatedAt !== 'string' || options.generatedAt.trim().length === 0) {
    throw invalid('generatedAt 必须由调用方注入', { field: 'generatedAt' });
  }
  const limit = signalLimitOf(options.limit);
  const sourceBlockLimit = sourceBlockLimitOf(options.sourceBlockLimit);

  const review = buildPlanReview(state, versionId, {
    generatedAt: options.generatedAt,
    limit,
    ...(options.today === undefined ? {} : { today: options.today }),
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
    ...(options.scenarios === undefined ? {} : { scenarios: options.scenarios }),
  });
  const draftContext = buildDraftContext(state, review.version.id, {
    generatedAt: options.generatedAt,
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });
  const signals = signalsOf(review);
  const { blocks: sourceBlocks, total: sourceBlockTotal } = sourceBlocksOf(
    state,
    sourceBlockLimit,
  );

  const facts: ReplanFact[] = [
    ...signals.map((signal) => ({
      ref: signal.ref,
      kind: 'signal' as const,
      id: signal.refId,
      label: `${signal.stage}:${signal.code}`,
      detail: signal.why,
    })),
    ...sourceBlocks.map((block) => ({
      ref: block.ref,
      kind: 'source' as const,
      id: block.ref,
      label: block.title,
      detail: `第 ${block.index} 块 · ${block.length} 字`,
    })),
    ...draftContext.clauses.map((clause) => ({
      ref: `clause:${clause.key}`,
      kind: 'clause' as const,
      id: clause.key,
      label: clause.text.length === 0 ? '（交付为空）' : clause.text,
      detail: clause.covered
        ? 'covered'
        : clause.explained
          ? 'explained'
          : 'unserved',
    })),
    ...draftContext.requirements.map((entry) => ({
      ref: `requirement:${entry.requirementId}`,
      kind: 'requirement' as const,
      id: entry.requirementId,
      label: entry.text,
      detail: `${entry.kind} · ${entry.status}`,
    })),
    ...draftContext.inquiries.map((entry) => ({
      ref: `inquiry:${entry.id}`,
      kind: 'inquiry' as const,
      id: entry.id,
      label: entry.question,
      detail: entry.blocking ? 'blocking' : null,
    })),
  ];

  const factsByKind = {} as Record<ReplanFactKind, number>;
  for (const kind of REPLAN_FACT_KINDS) factsByKind[kind] = 0;
  for (const fact of facts) factsByKind[fact.kind] += 1;

  const byStage = {} as Record<PlanReviewStage, number>;
  for (const stage of PLAN_REVIEW_STAGES) byStage[stage] = 0;
  for (const signal of signals) byStage[signal.stage] += 1;

  const hints: ReplanHint[] = [
    replanHintOf(
      'heuristic_attention',
      'info',
      '计划体检信号是启发式注意力，不是结论：只作为修订计划的输入，不进入门禁。',
      signals.map((signal) => signal.ref),
    ),
  ];
  if (signals.length === 0) {
    hints.push(
      replanHintOf('no_signal', 'info', '当前没有计划体检信号：没有可回应的修订入口。'),
    );
  }
  if (review.truncated) {
    hints.push(
      replanHintOf(
        'signals_truncated',
        'warning',
        '计划体检信号已截断：addresses 只能引用已保留的 signals[].ref。',
      ),
    );
  }

  return {
    schemaVersion: REPLAN_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: state.project.revision,
    version: {
      id: review.version.id,
      name: review.version.name,
      status: review.version.status,
      promise: draftContext.version.delivery,
      expectation: draftContext.version.expectation,
    },
    review: reviewSummaryOf(review),
    signals,
    draftContext: {
      schemaVersion: DRAFT_CONTEXT_SCHEMA_VERSION,
      version: draftContext.version,
      clauses: draftContext.clauses.map((clause) => ({ ...clause })),
      expectation: draftContext.expectation,
      versionQa: draftContext.versionQa.map((entry) => ({ ...entry })),
      tree: draftContext.tree,
      skeleton: draftContext.skeleton,
      truncation: draftContext.truncation,
    },
    sourceBlocks,
    requirements: draftContext.requirements.map((entry) => ({ ...entry })),
    inquiries: draftContext.inquiries.map((entry) => ({ ...entry })),
    facts,
    counts: {
      signals: {
        total: review.counts.total,
        kept: review.keptCounts.total,
        blocking: review.counts.blocking,
        warning: review.counts.warning,
        info: review.counts.info,
        byStage,
      },
      sourceBlocks: { total: sourceBlockTotal, kept: sourceBlocks.length },
      clauses: {
        total: draftContext.truncation.clauses.total,
        kept: draftContext.clauses.length,
      },
      requirements: {
        total: draftContext.truncation.requirements.total,
        active: draftContext.requirements.length,
        kept: draftContext.requirements.length,
      },
      inquiries: {
        total: draftContext.truncation.inquiries.total,
        blocking: draftContext.inquiries.filter((entry) => entry.blocking).length,
        kept: draftContext.inquiries.length,
      },
      facts: { total: facts.length, byKind: factsByKind },
    },
    truncation: {
      signals: {
        total: review.counts.total,
        kept: review.keptCounts.total,
        limit,
        truncated: review.truncated,
      },
      sourceBlocks: {
        total: sourceBlockTotal,
        kept: sourceBlocks.length,
        limit: sourceBlockLimit,
        truncated: sourceBlockTotal > sourceBlocks.length,
      },
      draftContext: draftContext.truncation,
    },
    hints,
    draft: replanDraftContractOf(),
  };
}

// ---------------------------------------------------------------------------
// replan-draft/v1：结构校验 + 地址校验 + 复用版本草案成案
// ---------------------------------------------------------------------------

/** 修订草案：信封 + 版本草案。 */
export interface ReplanDraft {
  schemaVersion: typeof REPLAN_DRAFT_SCHEMA_VERSION;
  baseRevision: number;
  reason: string;
  intent?: string;
  /** 1–REPLAN_ADDRESS_LIMIT 条，去重，必须命中 signals[].ref。 */
  addresses: string[];
  /** 版本草案：白名单就是它本身，最终落地仍是 draft 的既有命令集。 */
  draft: VersionDraft;
}

const REPLAN_DRAFT_FIELDS = [
  'schemaVersion',
  'baseRevision',
  'reason',
  'intent',
  'addresses',
  'draft',
] as const;

/** version-draft/v1 的顶层字段；内层仍交给 parseVersionDraft，只先挡住未知字段。 */
const VERSION_DRAFT_FIELDS = [
  'schemaVersion',
  'draftId',
  'version',
  'baseRevision',
  'delivery',
  'expectation',
  'goals',
  'systems',
  'items',
] as const;

function parseAddresses(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw invalid('addresses 必须是数组', { field: 'addresses' });
  }
  if (value.length === 0) {
    throw invalid('addresses 不能为空：至少回应 1 条信号', { field: 'addresses' });
  }
  if (value.length > REPLAN_ADDRESS_LIMIT) {
    throw invalid(`addresses 不能超过 ${REPLAN_ADDRESS_LIMIT} 条：${value.length}`, {
      field: 'addresses',
      count: value.length,
      limit: REPLAN_ADDRESS_LIMIT,
    });
  }
  const seen = new Set<string>();
  return value.map((raw, index) => {
    if (typeof raw !== 'string') {
      throw invalid(`addresses[${index}] 必须是字符串`, { field: `addresses[${index}]` });
    }
    const address = raw.trim();
    if (address.length === 0) {
      throw invalid(`addresses[${index}] 不能为空`, { field: `addresses[${index}]` });
    }
    if (address.length > REPLAN_ADDRESS_MAX_LENGTH) {
      throw invalid(
        `addresses[${index}] 不能超过 ${REPLAN_ADDRESS_MAX_LENGTH} 字：${address.length}`,
        {
          field: `addresses[${index}]`,
          length: address.length,
          limit: REPLAN_ADDRESS_MAX_LENGTH,
        },
      );
    }
    if (seen.has(address)) {
      throw new DomainError('DUPLICATE', `addresses 重复：${address}`, {
        field: 'addresses',
        index,
        address,
      });
    }
    seen.add(address);
    return address;
  });
}

/**
 * 解析 replan-draft/v1 的结构。
 *
 * 只做信封形状 / 字段 / 长度 / 数组上限与草案内唯一性校验；schemaVersion 可省略，
 * 出现时必须是 v1。draft 交给 parseVersionDraft，baseRevision / addresses 命中
 * 与版本一致性由 assertReplanDraftRefs 对照当前上下文校验。
 */
export function parseReplanDraft(value: unknown): ReplanDraft {
  const record = asRecord(value, '草案');
  assertFields(record, REPLAN_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== undefined && schemaVersion !== REPLAN_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${REPLAN_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion', value: schemaVersion },
    );
  }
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
  const reason = requireText(record, 'reason', 'reason', REPLAN_REASON_MAX_LENGTH);
  const intent = optionalText(record, 'intent', 'intent', REPLAN_INTENT_MAX_LENGTH);
  const addresses = parseAddresses(record['addresses']);
  const draftRecord = asRecord(record['draft'], 'draft');
  assertFields(draftRecord, VERSION_DRAFT_FIELDS, 'draft');
  const draft = parseVersionDraft(draftRecord);
  return {
    schemaVersion: REPLAN_DRAFT_SCHEMA_VERSION,
    baseRevision: rawBaseRevision,
    reason,
    ...(intent === undefined ? {} : { intent }),
    addresses,
    draft,
  };
}

function isEmptyVersionDraft(draft: VersionDraft): boolean {
  return (
    draft.goals.length === 0 &&
    draft.systems.length === 0 &&
    draft.items.length === 0 &&
    draft.delivery === null &&
    draft.expectation === null
  );
}

/** 按 id 或唯一名称解析版本；重名 / 不存在 / 已删除都 fail fast。 */
function resolveVersionId(state: ProjectState, ref: string): string {
  const target = ref.trim();
  if (target.length === 0) {
    throw invalid('草案目标版本不能为空', { field: 'draft.version' });
  }
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt !== null) {
      throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, { versionId: target });
    }
    return byId.id;
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
  }
  return matches[0]!.id;
}

/**
 * 对照当前 replan-context/v1 校验修订草案：
 * - baseRevision 必须等于上下文 revision，否则 VERSION_CONFLICT；
 * - draft.version 必须解析到上下文同一个版本；
 * - 空版本草案直接拒绝；
 * - 每条 address 必须命中 signals[].ref（未知地址 fail fast）。
 *
 * 纯函数：不修改 state。
 */
export function assertReplanDraftRefs(
  state: ProjectState,
  draft: ReplanDraft,
  context: ReplanContext,
): void {
  if (draft.baseRevision !== context.baseRevision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${context.baseRevision}，请重新读取 replan context`,
      {
        baseRevision: draft.baseRevision,
        currentRevision: context.baseRevision,
        versionId: context.version.id,
      },
    );
  }

  const versionId = resolveVersionId(state, draft.draft.version);
  if (versionId !== context.version.id) {
    throw invalid(
      `草案目标版本与上下文不一致：草案 ${draft.draft.version}（${versionId}）/ 上下文 ${context.version.name}（${context.version.id}）；一份修订草案只能针对生成上下文的那个版本`,
      {
        field: 'draft.version',
        draftVersion: draft.draft.version,
        draftVersionId: versionId,
        contextVersionId: context.version.id,
      },
    );
  }

  if (isEmptyVersionDraft(draft.draft)) {
    throw invalid('草案为空：至少需要一个目标、系统、事项，或交付 / 预期变更', {
      field: 'draft',
    });
  }

  const signalRefs = new Set(context.signals.map((signal) => signal.ref));
  draft.addresses.forEach((address, index) => {
    if (signalRefs.has(address)) return;
    throw invalid(
      `addresses[${index}] 未命中当前计划体检信号 signals[].ref：${address}（可能是信号截断；提高 --limit 后重试）`,
      {
        field: `addresses[${index}]`,
        index,
        address,
        available: [...signalRefs],
      },
    );
  });
}

export interface BuildReplanProposalInput {
  /** 草案 JSON；结构见 ReplanDraft。 */
  draft: unknown;
  /** 草案没有提案 id；调用方必须生成并传入。 */
  proposalId?: string;
  /** 与生成上下文时一致的 plan-review 每阶段上限。 */
  limit?: number;
  /** 调用方读取并注入的版本 Q&A。 */
  versionQa?: readonly DraftContextVersionQa[];
  /** 外部描述性体验场景。 */
  scenarios?: readonly ExperienceScenarioInput[];
}

export interface ReplanProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  addresses: string[];
  draftId: string;
  phase: VersionDraftPhase;
  mode: VersionDraftProposalMode;
  landingPlanId: string | null;
  commandCount: number;
  commands: Command[];
  blocking: number;
  warning: number;
  findings: VersionDraftProposalFinding[];
}

export type BuildReplanProposalResult =
  | (ReplanProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      diff: ProposalDiffSummary;
    })
  | (ReplanProposalSummary & { ok: false });

/**
 * 把 replan-draft/v1 编译成一条 record_proposal。
 *
 * 分工：
 * - 信封由 parseReplanDraft 校验；版本草案由 parseVersionDraft 校验；
 * - 上下文基于当前 state 重建：baseRevision 过期 → VERSION_CONFLICT，
 *   未知 / 重复 address、版本不匹配、空草案 → INVALID_ARGUMENT；
 * - 缺口与命令上限全部复用 T1 的 compileVersionDraftProposal（内部 checkVersionDraft +
 *   buildRecordProposalCommand）；有 blocking 时只返回 findings，不构造提案；
 * - 只记录提案，不批准、不应用、不执行内嵌命令。
 *
 * 纯函数：不修改 state、不写事件。
 */
export function buildReplanProposalCommand(
  state: ProjectState,
  input: BuildReplanProposalInput,
  context: CommandContext,
): BuildReplanProposalResult {
  const draft = parseReplanDraft(input.draft);
  const proposalId = (input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：调用方必须生成 proposalId', { field: 'proposalId' });
  }

  const replanContext = buildReplanContext(state, draft.draft.version, {
    generatedAt: state.project.updatedAt,
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.versionQa === undefined ? {} : { versionQa: input.versionQa }),
    ...(input.scenarios === undefined ? {} : { scenarios: input.scenarios }),
  });
  assertReplanDraftRefs(state, draft, replanContext);

  const compiled = compileVersionDraftProposal(state, draft.draft, {
    proposalId,
    reason: draft.reason,
    ...(draft.intent === undefined ? {} : { intent: draft.intent }),
    context,
  });

  const summary: Omit<ReplanProposalSummary, 'blocking' | 'warning' | 'findings'> = {
    proposalId: compiled.proposalId,
    planId: compiled.planId,
    baselineRevision: compiled.baselineRevision,
    versionId: replanContext.version.id,
    addresses: [...draft.addresses],
    draftId: compiled.draftId,
    phase: compiled.phase,
    mode: compiled.mode,
    landingPlanId: compiled.landingPlanId,
    commandCount: compiled.commandCount,
    commands: compiled.commands,
  };
  const findings = compiled.findings;
  const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
  const warning = findings.length - blocking;

  if (!compiled.ok) {
    return { ok: false, ...summary, blocking, warning, findings };
  }
  return {
    ok: true,
    ...summary,
    blocking,
    warning,
    findings,
    command: compiled.command,
    diff: compiled.diff,
  };
}
