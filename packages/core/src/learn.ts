/**
 * 交付学习 learn-context/v1 与学习草案 learn-draft/v1：
 * 把「交付后的证据」变成下一版可读、可写、可校验、只成案的输入。
 *
 * learn-context/v1 是只读投影：
 * - 来源版本固定给出名称、状态、交付裁决、版本预期与修订数；
 * - 目标版本未指定时 target 为 null，只在 candidates 列出可选版本，不猜目标；
 * - 九个分节固定顺序，每节独立上限并显式给出 truncated / originalLength / keptLength；
 * - 每节只搬运既有投影（retro / promise-proof / experience / findings / inquiry /
 *   requirement / memory / checks），不在这里重算任何规则；
 * - 无法判定的值显式标 unknown，不按 0 或空串兜底；
 * - hints 全部 heuristic: true，只是注意力，不是结论，也不进入门禁。
 *
 * learn-draft/v1 只做结构与引用校验：
 * - 只允许 set_version_expectation / record_requirement / record_conclusion / record_inquiry；
 * - 字段与既有命令一一对应，目标版本由信封的 toVersion 提供；
 * - baseRevision 必须等于当前 revision，refs 只能引用 learn-context/v1 的 facts[].ref；
 * - 领域语义（版本 / 目标 / 事项 / 系统是否存在、取代是否有效…）全部交给命令层
 *   checkPlan / simulatePlan，不复制第二套规则。
 */
import { projectChecks } from './checks.js';
import type { Command } from './commands.js';
import { descendantItemIds } from './graph.js';
import {
  deliveryShipStatus,
  projectDeliveryDecisions,
  type DeliveryShipState,
} from './delivery.js';
import { DomainError } from './errors.js';
import { findExpectation } from './evolution.js';
import { buildExperienceContext } from './experience.js';
import { projectFindings } from './findings.js';
import {
  INQUIRY_ENTRY_LIMIT,
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  buildInquiries,
} from './inquiry.js';
import {
  MEMORY_DRAFT_INTENT_LIMIT,
  MEMORY_DRAFT_SUPERSEDES_LIMIT,
  MEMORY_DRAFT_TEXT_LIMIT,
  MEMORY_OPERATION_REASON_LIMIT,
  MEMORY_PROPOSAL_REASON_LIMIT,
  assertDraftFields,
  draftIdArray,
  optionalDraftText,
  parseDraftObject,
  requiredDraftText,
} from './memory-review.js';
import { buildProjectMemory } from './memory.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import { PROMISE_PROOF_LIMIT_MAX, buildPromiseProof } from './promise-proof.js';
import {
  REQUIREMENT_FALSIFY_MAX_LENGTH,
  REQUIREMENT_KINDS,
  REQUIREMENT_REASON_MAX_LENGTH,
  REQUIREMENT_REFS_LIMIT,
  REQUIREMENT_REF_MAX_LENGTH,
  REQUIREMENT_SUPERSEDES_LIMIT,
  REQUIREMENT_TEXT_MAX_LENGTH,
  REQUIREMENT_VERSION_REF_MAX_LENGTH,
  isRequirementKind,
  requirementEntriesOfVersion,
  type RequirementEntry,
} from './requirement.js';
import { buildVersionRetro, type RetroDebt, type VersionRetro } from './retro-review.js';
import type { CommandContext } from './runtime.js';
import type { DerivedOptions } from './derived.js';
import type {
  ConclusionKind,
  ConclusionScope,
  DeliveryDecision,
  InquiryOptionInput,
  InquiryScope,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
  RequirementKind,
  VersionRecord,
} from './types.js';
import type { PlanCheckFinding } from './plan.js';

/** 学习上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const LEARN_CONTEXT_SCHEMA_VERSION = 'learn-context/v1' as const;

/** 学习草案协议版本；与上下文合同使用同一个常量。 */
export const LEARN_DRAFT_SCHEMA_VERSION = 'learn-draft/v1' as const;

/**
 * 九个分节的固定顺序。新增分节只能追加到末尾，保证既有顺序不变。
 */
export const LEARN_SECTION_KEYS = [
  'delivery',
  'debts',
  'promise',
  'experience',
  'findings',
  'inquiries',
  'requirements',
  'memory',
  'checks',
] as const;

export type LearnSectionKey = (typeof LEARN_SECTION_KEYS)[number];

/** 单节默认上限；--limit 与 limits 可以收紧或放大，但必须是正整数。 */
export const LEARN_SECTION_LIMIT = 20;

/** 一份草案最多多少个操作：与 record_proposal 内嵌命令上限一致。 */
export const LEARN_DRAFT_OPERATION_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const LEARN_PROPOSAL_REASON_LIMIT = MEMORY_PROPOSAL_REASON_LIMIT;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const LEARN_DRAFT_INTENT_LIMIT = MEMORY_DRAFT_INTENT_LIMIT;

/** proposalId / planId 上限；与既有提案协议一致。 */
export const LEARN_PROPOSAL_ID_LIMIT = 128;

/** 草案白名单操作；顺序即合同里的固定顺序。 */
export const LEARN_DRAFT_OPERATIONS = [
  'set_version_expectation',
  'record_requirement',
  'record_conclusion',
  'record_inquiry',
] as const;

export type LearnDraftOperationType = (typeof LEARN_DRAFT_OPERATIONS)[number];

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// 版本解析与摘要
// ---------------------------------------------------------------------------

function compareVersions(left: VersionRecord, right: VersionRecord): number {
  return left.sortOrder - right.sortOrder || compareText(left.id, right.id);
}

/**
 * 版本引用：id 优先，其次唯一名称；空引用 / 不存在 / 重名都 fail fast，不猜版本。
 */
function resolveVersionRef(state: ProjectState, ref: string): VersionRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw invalid('版本引用不能为空', { field: 'version' });
  }
  const versions = Object.values(state.versions)
    .filter((version) => version.deletedAt === null)
    .sort(compareVersions);
  const byId = versions.find((version) => version.id === target);
  if (byId !== undefined) return byId;
  const matches = versions.filter((version) => version.name === target);
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
  }
  return matches[0]!;
}

/**
 * 默认来源版本：最近一次交付裁决所属版本；没有任何裁决时取固定排序的最后一个
 * （最近创建的版本）。这是来源的默认值，不影响目标选择（目标永远不猜）。
 */
function resolveSourceVersion(state: ProjectState, ref: string | undefined): VersionRecord {
  if (ref !== undefined) return resolveVersionRef(state, ref);
  const versions = Object.values(state.versions)
    .filter((version) => version.deletedAt === null)
    .sort(compareVersions);
  if (versions.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', '项目还没有版本：先创建版本再学习', {});
  }
  const byId = new Map(versions.map((version) => [version.id, version]));
  // delivery 投影已按 revision 倒序；这里只借用顺序，不复制规则。
  for (const record of projectDeliveryDecisions(state)) {
    if (record.versionId === null) continue;
    const version = byId.get(record.versionId);
    if (version !== undefined) return version;
  }
  return versions[versions.length - 1]!;
}

/** 来源版本：名称、状态、交付裁决、版本预期与修订数。 */
export interface LearnSource {
  versionId: string;
  name: string;
  status: LifecycleStatus;
  delivery: {
    state: DeliveryShipState;
    decision: DeliveryDecision | null;
    reason: string | null;
    /** 裁决事件自身的 projectRevision；没有裁决时为 null。 */
    revision: number | null;
    reviewedRevision: number | null;
    recordedAt: string | null;
  };
  expectation: string | null;
  expectationRevisions: number;
}

/** 目标版本：未指定时整个对象为 null。 */
export interface LearnTarget {
  versionId: string;
  name: string;
  status: LifecycleStatus;
  expectation: string | null;
  expectationRevisions: number;
}

/** 可选目标版本；只列事实，不排序成推荐。 */
export interface LearnCandidate {
  versionId: string;
  name: string;
  status: LifecycleStatus;
}

function expectationOf(
  state: ProjectState,
  versionId: string,
): { expectation: string | null; revisions: number } {
  const record = findExpectation(state, 'version', versionId);
  if (record === undefined) return { expectation: null, revisions: 0 };
  return { expectation: record.current, revisions: record.history.length + 1 };
}

function sourceOf(state: ProjectState, version: VersionRecord): LearnSource {
  const ship = deliveryShipStatus(state, version.id);
  const latest = ship.latest;
  const { expectation, revisions } = expectationOf(state, version.id);
  return {
    versionId: version.id,
    name: version.name,
    status: version.status,
    delivery: {
      state: ship.state,
      decision: latest?.decision ?? null,
      reason: latest?.reason ?? null,
      revision: latest?.projectRevision ?? null,
      reviewedRevision: latest?.reviewedRevision ?? null,
      recordedAt: latest?.recordedAt ?? null,
    },
    expectation,
    expectationRevisions: revisions,
  };
}

function targetOf(state: ProjectState, version: VersionRecord): LearnTarget {
  const { expectation, revisions } = expectationOf(state, version.id);
  return {
    versionId: version.id,
    name: version.name,
    status: version.status,
    expectation,
    expectationRevisions: revisions,
  };
}

// ---------------------------------------------------------------------------
// learn-context/v1：固定分节、事实与显式截断
// ---------------------------------------------------------------------------

/** 一条稳定事实：ref 是跨 revision 稳定的 id，detail 只做人读说明。 */
export interface LearnFact {
  ref: string;
  section: LearnSectionKey;
  kind: string;
  label: string;
  detail: string;
  /** true 表示当前事实无法判定（例如没有检查、没有裁决），不是「值为 0」。 */
  unknown: boolean;
}

/** 单节：固定上限、显式截断与本节引用。 */
export interface LearnSection {
  key: LearnSectionKey;
  limit: number;
  originalLength: number;
  keptLength: number;
  truncated: boolean;
  /** 本节全量里有多少条 unknown（不受截断影响）。 */
  unknown: number;
  /** 保留事实的 ref，顺序同 facts。 */
  refs: string[];
}

/** 单节截断信息；与 sections[] 同值，另给出上游是否已封顶。 */
export interface LearnSectionTruncation {
  limit: number;
  originalLength: number;
  keptLength: number;
  truncated: boolean;
  unknown: number;
  /** true 表示上游投影自身到达固定上限，originalLength 可能不是全量。 */
  sourceCapped: boolean;
}

export type LearnTruncations = Record<LearnSectionKey, LearnSectionTruncation>;

export interface LearnSectionCounts {
  total: number;
  kept: number;
  unknown: number;
}

export type LearnCounts = Record<LearnSectionKey, LearnSectionCounts>;

/** 启发式提示：heuristic 恒为 true，只是注意力，不是结论。 */
export interface LearnHint {
  code: string;
  severity: 'attention' | 'info';
  heuristic: true;
  message: string;
  closeHint: string;
  refs: string[];
}

/** 草案合同：给 Agent 的同一份约定，不随项目变化。 */
export interface LearnDraftContract {
  schemaVersion: typeof LEARN_DRAFT_SCHEMA_VERSION;
  operations: readonly LearnDraftOperationType[];
  limits: {
    operations: number;
    refs: number;
    reason: number;
    intent: number;
    text: number;
    inquiryOptions: number;
  };
  envelope: string;
  reference: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** learn-context/v1 固定输出。 */
export interface LearnContext {
  schemaVersion: typeof LEARN_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectRevision: number;
  source: LearnSource;
  target: LearnTarget | null;
  candidates: LearnCandidate[];
  /** 固定九节，顺序同 LEARN_SECTION_KEYS。 */
  sections: LearnSection[];
  /** 全部保留事实，按分节顺序拼接。 */
  facts: LearnFact[];
  counts: LearnCounts;
  truncation: LearnTruncations;
  hints: LearnHint[];
  contract: LearnDraftContract;
}

/** 可调整的上限；未传的节使用 LEARN_SECTION_LIMIT。 */
export type LearnLimits = Partial<Record<LearnSectionKey, number>> & {
  /** 所有节的统一默认值；单节 limits 覆盖它。 */
  all?: number;
};

export interface BuildLearnContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 来源版本 id 或唯一名称；缺省取最近交付的版本，没有裁决时取固定排序第一个。 */
  version?: string;
  /** 目标版本 id 或唯一名称；不传时 target 为 null，只列 candidates。 */
  to?: string;
  /** 所有节的统一上限。 */
  limit?: number;
  /** 单节覆盖上限。 */
  limits?: LearnLimits;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
}

interface BuiltSection {
  facts: LearnFact[];
  sourceCapped: boolean;
}

function resolveLimits(limit: number | undefined, overrides: LearnLimits | undefined): Record<LearnSectionKey, number> {
  const fallback = limit ?? overrides?.all ?? LEARN_SECTION_LIMIT;
  if (!Number.isInteger(fallback) || fallback < 1) {
    throw invalid(`limit 必须是正整数：${String(limit ?? overrides?.all)}`, {
      limit: limit ?? overrides?.all,
    });
  }
  const resolved = Object.fromEntries(
    LEARN_SECTION_KEYS.map((key) => [key, fallback]),
  ) as Record<LearnSectionKey, number>;
  for (const key of LEARN_SECTION_KEYS) {
    const value = overrides?.[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 1) {
      throw invalid(`limits.${key} 必须是正整数：${String(value)}`, { key, value });
    }
    resolved[key] = value;
  }
  return resolved;
}

function sectionOf(key: LearnSectionKey, facts: LearnFact[], sourceCapped = false): BuiltSection {
  return { facts, sourceCapped };
}

function deliverySection(source: LearnSource, retro: VersionRetro): BuiltSection {
  const decision = source.delivery.decision;
  const facts: LearnFact[] = [
    {
      ref: `delivery:${source.versionId}:decision`,
      section: 'delivery',
      kind: 'delivery_decision',
      label: decision ?? 'unknown',
      detail:
        `state=${source.delivery.state}` +
        `; revision=${source.delivery.revision === null ? 'unknown' : source.delivery.revision}` +
        (source.delivery.reason === null ? '' : `; reason=${source.delivery.reason}`),
      unknown: decision === null,
    },
    {
      ref: `delivery:${source.versionId}:expectation`,
      section: 'delivery',
      kind: 'version_expectation',
      label: source.expectation ?? '(未设置)',
      detail: `修订 ${source.expectationRevisions}`,
      unknown: false,
    },
    {
      ref: `delivery:${source.versionId}:promise`,
      section: 'delivery',
      kind: 'version_delivery',
      label: retro.target.description.length === 0 ? 'unknown' : retro.target.description,
      detail: `版本状态=${retro.target.status}`,
      unknown: retro.target.description.length === 0,
    },
  ];
  return sectionOf('delivery', facts);
}

function debtFact(debt: RetroDebt): LearnFact {
  return {
    ref: `debt:${debt.code}:${debt.entityId}`,
    section: 'debts',
    kind: 'debt',
    label: debt.message,
    detail: `严重度=${debt.severity}; 关闭=${debt.closeHint}`,
    unknown: false,
  };
}

function promiseSection(
  state: ProjectState,
  sourceId: string,
  generatedAt: string,
  derived: DerivedOptions | undefined,
): BuiltSection {
  const proof = buildPromiseProof(state, sourceId, {
    generatedAt,
    limit: PROMISE_PROOF_LIMIT_MAX,
    ...(derived === undefined ? {} : { derived }),
  });
  const facts = proof.clauses.map((clause) => ({
    ref: `promise:${clause.key}`,
    section: 'promise' as const,
    kind: 'promise_clause',
    label: clause.text.trim().length === 0 ? 'unknown' : clause.text,
    detail:
      `status=${clause.status}; source=${clause.source}; supported=${clause.supported}` +
      `; gaps=${clause.gaps.length === 0 ? '(无)' : clause.gaps.map((gap) => gap.code).join(',')}`,
    unknown: clause.text.trim().length === 0,
  }));
  return sectionOf('promise', facts, proof.truncated);
}

function experienceSection(
  state: ProjectState,
  sourceId: string,
  generatedAt: string,
): { section: BuiltSection; failed: number; unknown: number } {
  const context = buildExperienceContext(state, sourceId, { generatedAt });
  const facts = context.observations.map((observation) => ({
    ref: `experience:${observation.scenarioKey}`,
    section: 'experience' as const,
    kind: 'experience_observation',
    label: observation.title,
    detail:
      `outcome=${observation.outcome}` +
      (observation.description.length === 0 ? '' : `; ${observation.description}`) +
      (observation.reason === null ? '' : `; reason=${observation.reason}`),
    unknown: observation.outcome === 'unknown',
  }));
  return {
    section: sectionOf('experience', facts),
    failed: context.counts.fail,
    unknown: context.counts.unknown,
  };
}

function findingSection(state: ProjectState, itemIds: ReadonlySet<string>): BuiltSection {
  const facts = projectFindings(state)
    .filter((finding) => finding.itemId !== null && itemIds.has(finding.itemId))
    .sort((left, right) => compareText(left.findingId, right.findingId))
    .map((finding) => ({
      ref: `finding:${finding.findingId}`,
      section: 'findings' as const,
      kind: 'finding',
      label: finding.note.length === 0 ? finding.kind : finding.note,
      detail: `status=${finding.status}; criterion=${finding.criterionId}; item=${finding.itemId ?? 'unknown'}`,
      unknown: finding.itemId === null,
    }));
  return sectionOf('findings', facts);
}

function inquirySection(
  state: ProjectState,
  relevantIds: ReadonlySet<string>,
  generatedAt: string,
): { section: BuiltSection; blocking: number } {
  const board = buildInquiries(state, { generatedAt, limit: INQUIRY_ENTRY_LIMIT });
  const entries = board.entries.filter(
    (entry) =>
      entry.scope === 'project' ||
      (entry.scopeId !== null && relevantIds.has(entry.scopeId)),
  );
  const facts = entries.map((entry) => ({
    ref: `inquiry:${entry.id}`,
    section: 'inquiries' as const,
    kind: 'inquiry',
    label: entry.question,
    detail:
      `status=${entry.status}; blocking=${entry.blocking}; scope=${entry.scope}` +
      (entry.scopeId === null ? '' : `/${entry.scopeId}`) +
      (entry.answer === null ? '' : `; answer=${entry.answer.optionLabel ?? entry.answer.text ?? '(空)'}`),
    unknown: entry.staleScope,
  }));
  return {
    section: sectionOf('inquiries', facts, board.truncated),
    blocking: entries.filter((entry) => entry.status === 'open' && entry.blocking).length,
  };
}

function requirementSection(
  state: ProjectState,
  versionIds: readonly string[],
): { section: BuiltSection; activeAssumptions: number } {
  const seen = new Set<string>();
  const entries: RequirementEntry[] = [];
  for (const versionId of versionIds) {
    for (const entry of requirementEntriesOfVersion(state, versionId)) {
      if (seen.has(entry.requirementId)) continue;
      seen.add(entry.requirementId);
      entries.push(entry);
    }
  }
  const facts = entries.map((entry) => ({
    ref: `requirement:${entry.requirementId}`,
    section: 'requirements' as const,
    kind: 'requirement',
    label: `${entry.kind}: ${entry.text}`,
    detail:
      `status=${entry.status}; version=${entry.versionId}` +
      (entry.falsify === null ? '' : `; falsify=${entry.falsify}`) +
      (entry.refs.length === 0 ? '' : `; refs=${entry.refs.join(',')}`),
    unknown: false,
  }));
  return {
    section: sectionOf('requirements', facts),
    activeAssumptions: entries.filter(
      (entry) => entry.status === 'active' && entry.kind === 'assumption',
    ).length,
  };
}

function memorySection(
  state: ProjectState,
  versionIds: readonly string[],
  generatedAt: string,
): { section: BuiltSection; active: number } {
  const seen = new Set<string>();
  const entries = [];
  for (const versionId of versionIds) {
    const memory = buildProjectMemory(state, {
      generatedAt,
      version: versionId,
      status: 'all',
    });
    for (const entry of memory.entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      entries.push(entry);
    }
  }
  const facts = entries.map((entry) => ({
    ref: `memory:${entry.id}`,
    section: 'memory' as const,
    kind: 'memory',
    label: entry.text,
    detail:
      `kind=${entry.kind}; status=${entry.status}; scope=${entry.scope ?? 'unknown'}` +
      (entry.scopeId === null ? '' : `/${entry.scopeId}`) +
      (entry.source.time === null ? '' : `; time=${entry.source.time}`),
    unknown: entry.scope === null,
  }));
  return {
    section: sectionOf('memory', facts),
    active: entries.filter((entry) => entry.status === 'active').length,
  };
}

function checkSection(
  state: ProjectState,
  itemIds: readonly string[],
): { section: BuiltSection; failed: number; stale: number; unknown: number } {
  const facts: LearnFact[] = [];
  let failed = 0;
  let stale = 0;
  let unknown = 0;
  for (const itemId of itemIds) {
    const item = state.items[itemId];
    if (item === undefined || item.deletedAt !== null) continue;
    const descriptions = new Map(item.criteria.map((criterion) => [criterion.id, criterion.description]));
    for (const check of projectChecks(state, itemId)) {
      if (check.outcome === 'fail') failed += 1;
      if (check.outcome === 'stale') stale += 1;
      if (check.outcome === 'none') unknown += 1;
      facts.push({
        ref: `check:${itemId}:${check.criterionId}`,
        section: 'checks',
        kind: 'criterion_check',
        label: descriptions.get(check.criterionId) ?? 'unknown',
        detail:
          `outcome=${check.outcome}` +
          `; command=${check.command ?? 'unknown'}` +
          `; revision=${check.revision === null ? 'unknown' : check.revision}`,
        unknown: check.outcome === 'none',
      });
    }
  }
  return { section: sectionOf('checks', facts), failed, stale, unknown };
}

interface HintInput {
  source: LearnSource;
  targetSelected: boolean;
  candidateCount: number;
  debts: number;
  promiseBlocking: number;
  experienceFailed: number;
  experienceUnknown: number;
  openFindings: number;
  blockingInquiries: number;
  checksFailed: number;
  checksUnknown: number;
  activeAssumptions: number;
  activeMemory: number;
  truncatedSections: LearnSectionKey[];
}

function hint(
  code: string,
  severity: LearnHint['severity'],
  message: string,
  closeHint: string,
  refs: readonly string[] = [],
): LearnHint {
  return {
    code,
    severity,
    heuristic: true,
    message,
    closeHint,
    refs: [...new Set(refs)].sort(compareText),
  };
}

/** 启发式提示：固定顺序、固定关闭提示；只是注意力，不是结论。 */
function buildLearnHints(input: HintInput): LearnHint[] {
  const hints: LearnHint[] = [];
  const delivery = input.source.delivery;
  if (delivery.decision === null) {
    hints.push(
      hint(
        'delivery_decision_missing',
        'attention',
        `来源版本「${input.source.name}」还没有交付裁决：交付与否未知`,
        '记录交付裁决：rdhub delivery record <版本> ship|hold --reason <原因>。',
        [`delivery:${input.source.versionId}:decision`],
      ),
    );
  } else if (delivery.decision === 'hold') {
    hints.push(
      hint(
        'delivery_decision_hold',
        'attention',
        `来源版本「${input.source.name}」交付被 hold 暂缓`,
        '确认交付后重新裁决：rdhub delivery record <版本> ship --reason <原因>。',
        [`delivery:${input.source.versionId}:decision`],
      ),
    );
  } else if (delivery.state === 'stale') {
    hints.push(
      hint(
        'delivery_decision_stale',
        'attention',
        `来源版本「${input.source.name}」的 ship 裁决已不对应当前 revision`,
        '针对当前状态重新裁决，或把旧裁决只当作历史事实。',
        [`delivery:${input.source.versionId}:decision`],
      ),
    );
  }
  if (!input.targetSelected) {
    hints.push(
      hint(
        'target_not_selected',
        'info',
        `未指定目标版本：候选 ${input.candidateCount} 个，不猜目标`,
        '用 --to <版本> 指定学习要写入的版本。',
        [],
      ),
    );
  }
  if (input.debts > 0) {
    hints.push(
      hint(
        'debts_open',
        'attention',
        `来源版本仍有 ${input.debts} 条未清债务`,
        '逐条查看 debts 分节的关闭提示。',
        [],
      ),
    );
  }
  if (input.promiseBlocking > 0) {
    hints.push(
      hint(
        'promise_blocking',
        'attention',
        `承诺有 ${input.promiseBlocking} 条子句处于 blocking`,
        '先补齐子句覆盖或目标映射，再谈下一版承诺。',
        [],
      ),
    );
  }
  if (input.experienceFailed > 0 || input.experienceUnknown > 0) {
    hints.push(
      hint(
        'experience_needs_attention',
        input.experienceFailed > 0 ? 'attention' : 'info',
        `体验最新观察：失败 ${input.experienceFailed} / 未知 ${input.experienceUnknown}`,
        '失败场景修复后重测；未知场景补做验证，不要用 pass 代替 unknown。',
        [],
      ),
    );
  }
  if (input.openFindings > 0) {
    hints.push(
      hint(
        'findings_open',
        'attention',
        `有 ${input.openFindings} 条未处置的审查发现`,
        'rdhub finding resolve <发现> --resolution fixed|accepted|deferred|invalid --reason <原因>。',
        [],
      ),
    );
  }
  if (input.blockingInquiries > 0) {
    hints.push(
      hint(
        'inquiries_blocking',
        'attention',
        `有 ${input.blockingInquiries} 条未回答的阻塞问询`,
        '先回答：rdhub inquiry answer <id> --option <下标> --reason <原因>。',
        [],
      ),
    );
  }
  if (input.checksFailed > 0 || input.checksUnknown > 0) {
    hints.push(
      hint(
        'checks_need_attention',
        input.checksFailed > 0 ? 'attention' : 'info',
        `验收检查：失败 ${input.checksFailed} / 未检查 ${input.checksUnknown}（未知不按通过）`,
        '失败先修复再重跑 rdhub check；未检查的补跑或明确接受风险。',
        [],
      ),
    );
  }
  if (input.activeAssumptions > 0) {
    hints.push(
      hint(
        'assumptions_active',
        'info',
        `版本仍有 ${input.activeAssumptions} 条有效假设论证`,
        '逐条确认或推翻；未验证的假设不要当成结论。',
        [],
      ),
    );
  }
  if (input.activeMemory > 0) {
    hints.push(
      hint(
        'memory_active',
        'info',
        `版本范围内有 ${input.activeMemory} 条有效记忆`,
        '写下一版草案前先读一遍，避免重复或冲突的结论。',
        [],
      ),
    );
  }
  if (input.truncatedSections.length > 0) {
    hints.push(
      hint(
        'section_truncated',
        'info',
        `有分节被截断：${input.truncatedSections.join(' / ')}`,
        '提高 --limit 或分节读取完整内容；被截断不代表没有更多事实。',
        [],
      ),
    );
  }
  return hints;
}

function contractOf(): LearnDraftContract {
  return {
    schemaVersion: LEARN_DRAFT_SCHEMA_VERSION,
    operations: [...LEARN_DRAFT_OPERATIONS],
    limits: {
      operations: LEARN_DRAFT_OPERATION_LIMIT,
      refs: REQUIREMENT_REFS_LIMIT,
      reason: LEARN_PROPOSAL_REASON_LIMIT,
      intent: LEARN_DRAFT_INTENT_LIMIT,
      text: MEMORY_DRAFT_TEXT_LIMIT,
      inquiryOptions: INQUIRY_OPTION_LIMIT,
    },
    envelope:
      '信封：schemaVersion / fromVersion / toVersion / baseRevision / reason / intent? / proposalId? / planId? / operations（1–49）。',
    reference:
      'refs 只能引用本上下文 facts[].ref（如 debt:<code>:<entityId>、requirement:<id>、memory:<id>）；未知 ref 直接阻断。',
    check: 'rdhub learn <来源版本> --to <目标版本> --json：先读上下文，再写草案。',
    propose:
      'rdhub learn propose --from <文件> --dry-run：解析结构、校验基线 / refs 并逐条命令预演，不落库。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
    readBack:
      '应用后读回：rdhub learn <来源版本> --to <目标版本>、rdhub requirement <目标版本>、rdhub memory、rdhub inquiries。',
  };
}

/**
 * 构建 learn-context/v1。
 *
 * 纯函数、只读：同一 state / generatedAt / 版本 / 上限输出完全一致。
 * 版本解析失败（不存在、已删除、重名）直接抛 DomainError，不猜版本；目标未指定时显式为 null。
 */
export function buildLearnContext(
  state: ProjectState,
  options: BuildLearnContextOptions,
): LearnContext {
  const limits = resolveLimits(options.limit, options.limits);
  const sourceVersion = resolveSourceVersion(state, options.version);
  const targetVersion =
    options.to === undefined ? null : resolveVersionRef(state, options.to);
  const source = sourceOf(state, sourceVersion);
  const target = targetVersion === null ? null : targetOf(state, targetVersion);

  const retro = buildVersionRetro(state, sourceVersion.id, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
  });
  const sourceSubtree = descendantItemIds(state, sourceVersion.id);
  const targetSubtree = targetVersion === null ? [] : descendantItemIds(state, targetVersion.id);
  const itemIds = new Set([...sourceSubtree, ...targetSubtree]);
  const goalIds = new Set(
    Object.values(state.goals ?? {})
      .filter(
        (goal) =>
          goal.scope === 'version' &&
          goal.versionId !== null &&
          (goal.versionId === sourceVersion.id ||
            (targetVersion !== null && goal.versionId === targetVersion.id)),
      )
      .map((goal) => goal.id),
  );
  const relevantIds = new Set<string>([
    sourceVersion.id,
    ...(targetVersion === null ? [] : [targetVersion.id]),
    ...itemIds,
    ...goalIds,
  ]);
  const versionIds = [sourceVersion.id, ...(targetVersion === null ? [] : [targetVersion.id])];

  const delivery = deliverySection(source, retro);
  const debts = sectionOf('debts', retro.debts.map(debtFact));
  const promise = promiseSection(state, sourceVersion.id, options.generatedAt, options.derived);
  const experience = experienceSection(state, sourceVersion.id, options.generatedAt);
  const findings = findingSection(state, itemIds);
  const inquiries = inquirySection(state, relevantIds, options.generatedAt);
  const requirements = requirementSection(state, versionIds);
  const memory = memorySection(state, versionIds, options.generatedAt);
  const checks = checkSection(state, [...sourceSubtree, ...targetSubtree]);

  const built: Record<LearnSectionKey, BuiltSection> = {
    delivery,
    debts,
    promise,
    experience: experience.section,
    findings,
    inquiries: inquiries.section,
    requirements: requirements.section,
    memory: memory.section,
    checks: checks.section,
  };

  const sections: LearnSection[] = [];
  const facts: LearnFact[] = [];
  const counts = {} as LearnCounts;
  const truncation = {} as LearnTruncations;
  const truncatedSections: LearnSectionKey[] = [];

  for (const key of LEARN_SECTION_KEYS) {
    const entries = built[key].facts;
    const limit = limits[key];
    const kept = entries.slice(0, limit);
    const unknown = entries.filter((entry) => entry.unknown).length;
    const truncated = entries.length > kept.length;
    if (truncated) truncatedSections.push(key);
    sections.push({
      key,
      limit,
      originalLength: entries.length,
      keptLength: kept.length,
      truncated,
      unknown,
      refs: kept.map((entry) => entry.ref),
    });
    facts.push(...kept);
    counts[key] = { total: entries.length, kept: kept.length, unknown };
    truncation[key] = {
      limit,
      originalLength: entries.length,
      keptLength: kept.length,
      truncated,
      unknown,
      sourceCapped: built[key].sourceCapped,
    };
  }

  const candidates = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.id !== sourceVersion.id)
    .sort(compareVersions)
    .map((version) => ({
      versionId: version.id,
      name: version.name,
      status: version.status,
    }));

  const hints = buildLearnHints({
    source,
    targetSelected: targetVersion !== null,
    candidateCount: candidates.length,
    debts: retro.debts.length,
    promiseBlocking: promise.facts.filter((entry) => entry.detail.includes('status=blocking')).length,
    experienceFailed: experience.failed,
    experienceUnknown: experience.unknown,
    openFindings: findings.facts.filter((entry) => entry.detail.includes('status=open')).length,
    blockingInquiries: inquiries.blocking,
    checksFailed: checks.failed,
    checksUnknown: checks.unknown,
    activeAssumptions: requirements.activeAssumptions,
    activeMemory: memory.active,
    truncatedSections,
  });

  return {
    schemaVersion: LEARN_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectRevision: state.project.revision,
    source,
    target,
    candidates,
    sections,
    facts,
    counts,
    truncation,
    hints,
    contract: contractOf(),
  };
}

// ---------------------------------------------------------------------------
// learn-draft/v1：结构校验 + 引用校验 + 命令编译
// ---------------------------------------------------------------------------

export interface LearnSetExpectationOperation {
  type: 'set_version_expectation';
  expectation: string;
  reason?: string;
}

export interface LearnRequirementOperation {
  type: 'record_requirement';
  kind: RequirementKind;
  text: string;
  refs?: string[];
  falsify?: string;
  supersedes?: string[];
  reason?: string;
}

export interface LearnConclusionOperation {
  type: 'record_conclusion';
  kind: ConclusionKind;
  text: string;
  scope: ConclusionScope;
  scopeId?: string;
  supersedes?: string[];
  reason?: string;
}

export interface LearnInquiryOperation {
  type: 'record_inquiry';
  scope: InquiryScope;
  scopeId?: string;
  question: string;
  options: InquiryOptionInput[];
  recommendationIndex?: number;
  blocking: boolean;
}

export type LearnDraftOperation =
  | LearnSetExpectationOperation
  | LearnRequirementOperation
  | LearnConclusionOperation
  | LearnInquiryOperation;

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface LearnDraft {
  schemaVersion: typeof LEARN_DRAFT_SCHEMA_VERSION;
  fromVersion: string;
  toVersion: string;
  baseRevision: number;
  reason: string;
  intent?: string;
  proposalId?: string;
  planId?: string;
  operations: LearnDraftOperation[];
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'fromVersion',
  'toVersion',
  'baseRevision',
  'reason',
  'intent',
  'proposalId',
  'planId',
  'operations',
] as const;

const SET_EXPECTATION_FIELDS = ['type', 'expectation', 'reason'] as const;
const REQUIREMENT_FIELDS = [
  'type',
  'kind',
  'text',
  'refs',
  'falsify',
  'supersedes',
  'reason',
] as const;
const CONCLUSION_FIELDS = [
  'type',
  'kind',
  'text',
  'scope',
  'scopeId',
  'supersedes',
  'reason',
] as const;
const INQUIRY_FIELDS = [
  'type',
  'scope',
  'scopeId',
  'question',
  'options',
  'recommendationIndex',
  'blocking',
] as const;

const CONCLUSION_KINDS: readonly ConclusionKind[] = ['decision', 'note', 'assumption'];
const CONCLUSION_SCOPES: readonly ConclusionScope[] = [
  'project',
  'version',
  'goal',
  'item',
  'system',
];

function optionalBoolean(record: Record<string, unknown>, key: string, field: string): boolean {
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

function parseScope(
  record: Record<string, unknown>,
  field: string,
): { scope: InquiryScope; scopeId: string | undefined } {
  const scope = record['scope'];
  if (!CONCLUSION_SCOPES.includes(scope as ConclusionScope)) {
    throw invalid(
      `${field}.scope 非法：${String(scope)}（可选 ${CONCLUSION_SCOPES.join(' / ')}）`,
      { field, scope },
    );
  }
  const scopeId = optionalDraftText(record, 'scopeId', `${field}.scopeId`);
  if (scope === 'project' && scopeId !== undefined) {
    throw invalid(`${field}：project 范围不接受 scopeId`, { field, scopeId });
  }
  if (scope !== 'project' && scopeId === undefined) {
    throw invalid(`${field}：${String(scope)} 范围必须指定 scopeId`, { field, scope });
  }
  return { scope: scope as InquiryScope, scopeId };
}

function parseOperation(value: unknown, index: number): LearnDraftOperation {
  const field = `operations[${index}]`;
  const record = parseDraftObject(value, field);
  const type = record['type'];
  if (typeof type !== 'string' || !(LEARN_DRAFT_OPERATIONS as readonly string[]).includes(type)) {
    throw invalid(
      `${field}.type 非法：${String(type)}（可选 ${LEARN_DRAFT_OPERATIONS.join(' / ')}）`,
      { field, type },
    );
  }

  if (type === 'set_version_expectation') {
    assertDraftFields(record, SET_EXPECTATION_FIELDS, field);
    const expectation = requiredDraftText(record, 'expectation', `${field}.expectation`, 2000);
    const reason = optionalDraftText(record, 'reason', `${field}.reason`, MEMORY_OPERATION_REASON_LIMIT);
    return { type, expectation, ...(reason === undefined ? {} : { reason }) };
  }

  if (type === 'record_requirement') {
    assertDraftFields(record, REQUIREMENT_FIELDS, field);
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

  if (type === 'record_conclusion') {
    assertDraftFields(record, CONCLUSION_FIELDS, field);
    const kind = record['kind'];
    if (!CONCLUSION_KINDS.includes(kind as ConclusionKind)) {
      throw invalid(
        `${field}.kind 非法：${String(kind)}（可选 ${CONCLUSION_KINDS.join(' / ')}）`,
        { field, kind },
      );
    }
    const text = requiredDraftText(record, 'text', `${field}.text`, MEMORY_DRAFT_TEXT_LIMIT);
    const { scope, scopeId } = parseScope(record, field);
    const supersedes =
      record['supersedes'] === undefined
        ? undefined
        : draftIdArray(
            record['supersedes'],
            `${field}.supersedes`,
            MEMORY_DRAFT_SUPERSEDES_LIMIT,
            true,
          );
    const reason = optionalDraftText(
      record,
      'reason',
      `${field}.reason`,
      MEMORY_OPERATION_REASON_LIMIT,
    );
    return {
      type,
      kind: kind as ConclusionKind,
      text,
      scope,
      ...(scopeId === undefined ? {} : { scopeId }),
      ...(supersedes === undefined ? {} : { supersedes }),
      ...(reason === undefined ? {} : { reason }),
    };
  }

  assertDraftFields(record, INQUIRY_FIELDS, field);
  const { scope, scopeId } = parseScope(record, field);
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
  const blocking = optionalBoolean(record, 'blocking', `${field}.blocking`);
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
 * 解析 learn-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限校验；
 * baseRevision 与 refs 命中由 buildLearnProposalCommand 对照当前上下文校验。
 */
export function parseLearnDraft(value: unknown): LearnDraft {
  const record = parseDraftObject(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== LEARN_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${LEARN_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const fromVersion = requiredDraftText(
    record,
    'fromVersion',
    'fromVersion',
    REQUIREMENT_VERSION_REF_MAX_LENGTH,
  );
  const toVersion = requiredDraftText(
    record,
    'toVersion',
    'toVersion',
    REQUIREMENT_VERSION_REF_MAX_LENGTH,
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
  const reason = requiredDraftText(record, 'reason', 'reason', LEARN_PROPOSAL_REASON_LIMIT);
  const intent = optionalDraftText(record, 'intent', 'intent', LEARN_DRAFT_INTENT_LIMIT);
  const proposalId = optionalDraftText(
    record,
    'proposalId',
    'proposalId',
    LEARN_PROPOSAL_ID_LIMIT,
  );
  const planId = optionalDraftText(record, 'planId', 'planId', LEARN_PROPOSAL_ID_LIMIT);

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw invalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw invalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > LEARN_DRAFT_OPERATION_LIMIT) {
    throw invalid(
      `operations 不能超过 ${LEARN_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      { field: 'operations', count: rawOperations.length, limit: LEARN_DRAFT_OPERATION_LIMIT },
    );
  }
  const operations = rawOperations.map(parseOperation);

  return {
    schemaVersion: LEARN_DRAFT_SCHEMA_VERSION,
    fromVersion,
    toVersion,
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
 * 只编译白名单命令；不执行命令，也不检查目标是否存在。
 * set_version_expectation / record_requirement 写入 toVersionId，其余操作使用草案里的 scopeId。
 */
export function learnDraftCommands(draft: LearnDraft, toVersionId: string): Command[] {
  return draft.operations.map((operation) => {
    switch (operation.type) {
      case 'set_version_expectation':
        return {
          type: 'set_version_expectation',
          versionId: toVersionId,
          expectation: operation.expectation,
          ...(operation.reason === undefined ? {} : { reason: operation.reason }),
        };
      case 'record_requirement':
        return {
          type: 'record_requirement',
          versionId: toVersionId,
          kind: operation.kind,
          text: operation.text,
          ...(operation.refs === undefined ? {} : { refs: operation.refs }),
          ...(operation.falsify === undefined ? {} : { falsify: operation.falsify }),
          ...(operation.supersedes === undefined ? {} : { supersedes: operation.supersedes }),
          ...(operation.reason === undefined ? {} : { reason: operation.reason }),
        };
      case 'record_conclusion':
        return {
          type: 'record_conclusion',
          kind: operation.kind,
          text: operation.text,
          scope: operation.scope,
          ...(operation.scopeId === undefined ? {} : { scopeId: operation.scopeId }),
          ...(operation.supersedes === undefined ? {} : { supersedes: operation.supersedes }),
          ...(operation.reason === undefined ? {} : { reason: operation.reason }),
        };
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
      default: {
        const exhaustive: never = operation;
        throw invalid('未知学习草案操作', { operation: exhaustive });
      }
    }
  });
}

/** 草案级 finding；code 固定小写，便于 CLI / Agent 稳定判断。 */
export interface LearnProposalFinding {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  /** 0 开始的操作下标；草案级问题为 null。 */
  operationIndex: number | null;
  /** 相关 ref 或实体 id；无法定位时为 null。 */
  ref: string | null;
  commandIndex: number | null;
  entityId: string | null;
}

/** 固定 finding code 顺序；同 code 保持产生顺序。 */
export const LEARN_PROPOSAL_FINDING_CODES = [
  'stale_base',
  'unknown_ref',
] as const;

function learnFinding(
  code: string,
  severity: LearnProposalFinding['severity'],
  message: string,
  extra: Partial<
    Pick<LearnProposalFinding, 'operationIndex' | 'ref' | 'commandIndex' | 'entityId'>
  > = {},
): LearnProposalFinding {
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

function planFindingToLearn(finding: PlanCheckFinding): LearnProposalFinding {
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

function sortLearnFindings(findings: readonly LearnProposalFinding[]): LearnProposalFinding[] {
  const rank = new Map<string, number>(
    LEARN_PROPOSAL_FINDING_CODES.map((code, index) => [code, index]),
  );
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((left, right) => {
      const leftRank = rank.get(left.finding.code) ?? LEARN_PROPOSAL_FINDING_CODES.length;
      const rightRank = rank.get(right.finding.code) ?? LEARN_PROPOSAL_FINDING_CODES.length;
      return leftRank - rightRank || left.index - right.index;
    })
    .map((entry) => entry.finding);
}

export interface BuildLearnProposalInput {
  /** 草案 JSON；结构见 LearnDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface LearnProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  fromVersionId: string;
  toVersionId: string;
  /** 内嵌的草案命令条数。 */
  operationCount: number;
  blocking: number;
  warning: number;
  findings: LearnProposalFinding[];
}

export type BuildLearnProposalResult =
  | (LearnProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (LearnProposalSummary & { ok: false });

/**
 * 把 learn-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构 / 长度由 parseLearnDraft 校验；
 * - 来源 / 目标版本必须存在（不猜），baseRevision 过期报 stale_base（blocking），
 *   refs 未命中 learn-context/v1 的 facts[].ref 报 unknown_ref（blocking）；
 * - 其余领域语义由命令层 checkPlan / simulatePlan 预演；
 * - 只记录提案，不批准、不执行内嵌命令。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildLearnProposalCommand(
  state: ProjectState,
  input: BuildLearnProposalInput,
  context: CommandContext,
): BuildLearnProposalResult {
  const draft = parseLearnDraft(input.draft);
  const fromVersion = resolveVersionRef(state, draft.fromVersion);
  const toVersion = resolveVersionRef(state, draft.toVersion);
  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  const learnContext = buildLearnContext(state, {
    generatedAt: state.project.updatedAt,
    version: fromVersion.id,
    to: toVersion.id,
  });
  const commands = learnDraftCommands(draft, toVersion.id);

  const findings: LearnProposalFinding[] = [];
  if (draft.baseRevision !== learnContext.projectRevision) {
    findings.push(
      learnFinding(
        'stale_base',
        'blocking',
        `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${learnContext.projectRevision}，请重新读取学习上下文`,
        { entityId: fromVersion.id },
      ),
    );
  }

  const factRefs = new Set(learnContext.facts.map((fact) => fact.ref));
  draft.operations.forEach((operation, operationIndex) => {
    if (operation.type === 'record_requirement') {
      for (const ref of operation.refs ?? []) {
        if (!factRefs.has(ref)) {
          findings.push(
            learnFinding(
              'unknown_ref',
              'blocking',
              `operations[${operationIndex}].refs 未命中学习上下文 facts[].ref：${ref}`,
              { operationIndex, ref },
            ),
          );
        }
      }
      for (const id of operation.supersedes ?? []) {
        const ref = `requirement:${id}`;
        if (!factRefs.has(ref)) {
          findings.push(
            learnFinding(
              'unknown_ref',
              'blocking',
              `operations[${operationIndex}].supersedes 引用的论证不在学习上下文里：${id}`,
              { operationIndex, ref },
            ),
          );
        }
      }
    }
    if (operation.type === 'record_conclusion') {
      for (const id of operation.supersedes ?? []) {
        const ref = `memory:${id}`;
        if (!factRefs.has(ref)) {
          findings.push(
            learnFinding(
              'unknown_ref',
              'blocking',
              `operations[${operationIndex}].supersedes 引用的结论不在学习上下文里：${id}`,
              { operationIndex, ref },
            ),
          );
        }
      }
    }
  });

  const ordered = sortLearnFindings(findings);
  const blocking = ordered.filter((finding) => finding.severity === 'blocking').length;
  const warning = ordered.length - blocking;
  if (blocking > 0) {
    return {
      ok: false,
      proposalId,
      planId,
      baselineRevision: draft.baseRevision,
      fromVersionId: fromVersion.id,
      toVersionId: toVersion.id,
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

  const merged = sortLearnFindings([
    ...ordered,
    ...built.findings.map(planFindingToLearn),
  ]);
  const mergedBlocking = merged.filter((finding) => finding.severity === 'blocking').length;
  const mergedWarning = merged.length - mergedBlocking;

  if (!built.ok) {
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      fromVersionId: fromVersion.id,
      toVersionId: toVersion.id,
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
    fromVersionId: fromVersion.id,
    toVersionId: toVersion.id,
    operationCount: commands.length,
    blocking: mergedBlocking,
    warning: mergedWarning,
    findings: merged,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
