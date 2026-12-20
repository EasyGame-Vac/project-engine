/**
 * 决定简报 decision-context/v1：把「这条事实要决定什么、可选什么、选了会发生什么」
 * 收在一个只读、可计算的视图里。
 *
 * 原则：
 * - 只读投影：复用 buildAgenda 的 bundle 选择与 projectDecisions，不重新推导规则；
 * - 每条事实、选项、决定都带稳定引用；分节固定上限并显式记录截断；
 * - hints 全部是启发式提示（heuristic: true），不给结论；
 * - 不读系统时钟：generatedAt 缺省用 project.updatedAt，同一 revision 输出稳定。
 */
import {
  AGENDA_ENTRY_LIMIT,
  AGENDA_OPTION_LIMIT,
  buildAgenda,
  type AgendaBundle,
} from './agenda.js';
import type { BriefVersionQa } from './brief.js';
import {
  DECISION_COMMAND_LIMIT,
  DECISION_DRAFT_SCHEMA_VERSION,
  DECISION_OPTION_COMMAND_LIMIT,
  DECISION_OPTION_LIMIT,
  DECISION_QUESTION_MAX_LENGTH,
  DECISION_REFS_LIMIT,
  DECISION_TITLE_MAX_LENGTH,
  projectDecisions,
  type DecisionDraft,
  type DecisionRecord,
  type DecisionStatus,
} from './decision.js';
import { DomainError } from './errors.js';
import {
  INBOX_TARGET_KINDS,
  type InboxEntryType,
  type InboxSeverity,
  type InboxTarget,
  type InboxTargetKind,
} from './inbox.js';
import { buildInquiries, type InquiryEntry } from './inquiry.js';
import { projectProposals } from './proposal.js';
import type { InquiryScope, ProjectState, ProposalRecord } from './types.js';

/** 决定简报协议版本；字段一旦发布就向后兼容，只能新增。 */
export const DECISION_CONTEXT_SCHEMA_VERSION = 'decision-context/v1' as const;

/** 默认每节上限；--limit 可统一覆盖。 */
export const DECISION_CONTEXT_SECTION_LIMITS = {
  facts: AGENDA_ENTRY_LIMIT,
  options: AGENDA_OPTION_LIMIT,
  priorDecisions: 10,
  openInquiries: 10,
  openProposals: 10,
  hints: 8,
} as const;

export type DecisionContextSection = keyof typeof DECISION_CONTEXT_SECTION_LIMITS;

export interface BuildDecisionContextOptions {
  /** 目标：<kind:id>，例如 item:<id>、inquiry:<id>、proposal:<id>。 */
  target?: string;
  /** 版本范围；与 agenda / inbox 同口径。 */
  version?: string;
  /** 统一覆盖每节上限；必须是正整数。 */
  limit?: number;
  /** 由调用方注入；缺省 project.updatedAt，保证同一 revision 输出稳定。 */
  generatedAt?: string;
  /** 版本 Q&A：原样交给 buildAgenda，不在简报里重算。 */
  versionQa?: readonly BriefVersionQa[];
}

export interface DecisionContextTarget {
  kind: InboxTargetKind;
  id: string;
  name: string;
  /** 稳定引用：node:<id> / inquiry:<id> / proposal:<id> / inbox:<id>。 */
  ref: string;
}

export interface DecisionContextFact {
  /** 稳定引用：inbox:<entityId>。 */
  ref: string;
  type: InboxEntryType;
  severity: InboxSeverity;
  message: string;
  closeHint: string;
  versionId: string | null;
  versionName: string;
}

export interface DecisionContextOption {
  /** 稳定引用：option:<entityId>:<序号>。 */
  ref: string;
  entityId: string;
  type: InboxEntryType;
  label: string;
  command: string | null;
  irreversible: boolean;
  note: string | null;
}

export interface DecisionContextRecommendation {
  /** 命中 options 里的稳定引用；选项被截断时为 null。 */
  optionRef: string | null;
  entityId: string;
  label: string;
  command: string;
}

export interface DecisionContextPriorDecision {
  /** 稳定引用：decision:<decisionId>。 */
  ref: string;
  decisionId: string;
  status: DecisionStatus;
  title: string | null;
  question: string | null;
  reason: string;
  recommendation: string | null;
  projectRevision: number;
  recordedAt: string;
  optionCount: number;
  resolution: {
    optionKey: string;
    optionLabel: string;
    reason: string;
    projectRevision: number;
  } | null;
}

export interface DecisionContextInquiry {
  /** 稳定引用：inquiry:<id>。 */
  ref: string;
  id: string;
  blocking: boolean;
  scope: InquiryScope;
  scopeId: string | null;
  question: string;
  options: InquiryEntry['options'];
  recommendationIndex: number | null;
  askedRevision: number;
}

export interface DecisionContextProposal {
  /** 稳定引用：proposal:<proposalId>。 */
  ref: string;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  projectRevision: number;
  reason: string;
  intent: string | null;
  commandCount: number;
  check: { blocking: number; warning: number };
  diff: { added: number; updated: number; removed: number };
}

/** Agent 起草决策时必须满足的输入合同；只描述形状，不代替裁决。 */
export interface DecisionContextDraftContract {
  schemaVersion: typeof DECISION_DRAFT_SCHEMA_VERSION;
  baseRevision: number;
  required: readonly string[];
  titleOrQuestion: true;
  optionFields: readonly string[];
  references: string[];
  limits: {
    options: number;
    optionCommands: number;
    totalCommands: number;
  };
  recommendationMustMatchOption: true;
  note: string;
}

export interface DecisionContextHint {
  code: string;
  message: string;
  /** 永远是启发式提示，不是结论。 */
  heuristic: true;
}

export interface DecisionContextSectionTruncation {
  kept: number;
  total: number;
  truncated: boolean;
}

export type DecisionContextTruncation = Record<
  DecisionContextSection,
  DecisionContextSectionTruncation
>;

export interface DecisionContextCounts {
  facts: number;
  options: number;
  reversibleOptions: number;
  irreversibleOptions: number;
  optionsWithoutCommand: number;
  priorDecisions: number;
  openInquiries: number;
  openProposals: number;
  hints: number;
}

/** decision-context/v1 固定输出。 */
export interface DecisionContext {
  schemaVersion: typeof DECISION_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  versionId: string | null;
  status: 'ready' | 'empty';
  target: DecisionContextTarget | null;
  question: string | null;
  facts: DecisionContextFact[];
  options: DecisionContextOption[];
  recommendation: DecisionContextRecommendation | null;
  recommendationReason: string | null;
  priorDecisions: DecisionContextPriorDecision[];
  openInquiries: DecisionContextInquiry[];
  openProposals: DecisionContextProposal[];
  draftContract: DecisionContextDraftContract;
  hints: DecisionContextHint[];
  counts: DecisionContextCounts;
  truncation: DecisionContextTruncation;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

/** 稳定目标引用：只由 target 决定，与条目顺序无关。 */
export function decisionContextTargetRef(target: InboxTarget): string {
  switch (target.kind) {
    case 'proposal':
      return `proposal:${target.id}`;
    case 'inquiry':
      return `inquiry:${target.id}`;
    case 'decision':
      return `decision:${target.id}`;
    case 'unknown':
      return `inbox:${target.id}`;
    default:
      return `node:${target.id}`;
  }
}

/** 解析 --target <kind:id>；kind 必须在固定枚举里，id 不能为空。 */
export function parseDecisionContextTarget(value: string): InboxTarget {
  const text = value.trim();
  const separator = text.indexOf(':');
  if (separator <= 0 || separator === text.length - 1) {
    throw invalid(`target 必须是 <kind:id>：${value}`, { target: value });
  }
  const kind = text.slice(0, separator);
  const id = text.slice(separator + 1).trim();
  if (!INBOX_TARGET_KINDS.includes(kind as InboxTargetKind)) {
    throw invalid(`target kind 非法：${kind}（可用：${INBOX_TARGET_KINDS.join(' / ')}）`, {
      target: value,
      kind,
    });
  }
  if (id.length === 0) {
    throw invalid(`target id 不能为空：${value}`, { target: value });
  }
  return { kind: kind as InboxTargetKind, id };
}

/**
 * 决定是否与目标相关：只做引用文本的精确匹配（或 <ref>: 前缀），
 * 不按消息内容猜；refs 本身是自由文本，匹配不到就不列出。
 */
export function decisionMatchesContextTarget(
  decision: DecisionRecord,
  target: InboxTarget,
): boolean {
  if (decision.decisionId === target.id) return true;
  const targetRef = decisionContextTargetRef(target);
  const candidates = new Set([
    target.id,
    targetRef,
    `${target.kind}:${target.id}`,
    `inbox:${target.id}`,
    `node:${target.id}`,
  ]);
  return decision.refs.some(
    (ref) =>
      candidates.has(ref) ||
      [...candidates].some((candidate) => ref.startsWith(`${candidate}:`)),
  );
}

function entityName(state: ProjectState, target: InboxTarget): string | null {
  return (
    state.items[target.id]?.name ??
    state.goals?.[target.id]?.name ??
    state.versions[target.id]?.name ??
    state.systems[target.id]?.name ??
    null
  );
}

/** 目标名称：实体 / 投影里查得到才算存在；查不到返回 null，由调用方 fail fast。 */
function projectedTargetName(
  state: ProjectState,
  target: InboxTarget,
  generatedAt: string,
): string | null {
  if (target.kind === 'proposal') {
    return (
      projectProposals(state).find((proposal) => proposal.proposalId === target.id)?.reason ??
      null
    );
  }
  if (target.kind === 'inquiry') {
    return (
      buildInquiries(state, { generatedAt }).entries.find((entry) => entry.id === target.id)
        ?.question ?? null
    );
  }
  if (target.kind === 'decision') {
    const decision = projectDecisions(state).find((entry) => entry.decisionId === target.id);
    return decision === undefined ? null : (decision.title ?? decision.question ?? decision.decisionId);
  }
  if (target.kind === 'unknown') return target.id;
  return entityName(state, target);
}

/** 提案是否提到目标：只比较字符串值，不做子串猜测。 */
function valueMentions(value: unknown, id: string): boolean {
  if (typeof value === 'string') return value === id;
  if (Array.isArray(value)) return value.some((entry) => valueMentions(entry, id));
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some((entry) => valueMentions(entry, id));
  }
  return false;
}

function proposalMatchesTarget(proposal: ProposalRecord, target: InboxTarget): boolean {
  if (proposal.proposalId === target.id || proposal.planId === target.id) return true;
  return proposal.commands.some((command) => valueMentions(command, target.id));
}

function inquiryMatchesTarget(entry: InquiryEntry, target: InboxTarget): boolean {
  return entry.id === target.id || entry.scopeId === target.id;
}

function truncate<T>(
  values: readonly T[],
  limit: number,
): { entries: T[]; meta: DecisionContextSectionTruncation } {
  const entries = values.slice(0, limit);
  return {
    entries,
    meta: { kept: entries.length, total: values.length, truncated: entries.length < values.length },
  };
}

function assertUniqueRefs(refs: readonly string[], section: string): void {
  const seen = new Set<string>();
  for (const ref of refs) {
    if (seen.has(ref)) {
      throw new DomainError('INVARIANT_VIOLATION', `决定简报 ${section} 引用重复：${ref}`, {
        section,
        ref,
      });
    }
    seen.add(ref);
  }
}

function hint(
  code: string,
  message: string,
): Omit<DecisionContextHint, 'heuristic'> {
  return { code, message };
}

function hintsFor(
  bundle: AgendaBundle | null,
  options: readonly DecisionContextOption[],
): DecisionContextHint[] {
  const hints: Array<Omit<DecisionContextHint, 'heuristic'>> = [];
  if (bundle === null) {
    hints.push(hint('empty_agenda', '当前没有可展开的判断 bundle；先看 inbox 或指定 --target。'));
  } else {
    hints.push(hint('bundle_source', `事实来自 ${bundle.entries.length}/${bundle.entryTotal} 条 inbox 条目；不在这里重算严重度。`));
    if (bundle.severity === 'blocking') {
      hints.push(hint('blocking_first', '该 bundle 含 blocking 事实：通常应先判断。'));
    }
    if (bundle.entryTruncated || bundle.optionTruncated) {
      hints.push(hint('agenda_truncated', 'agenda 自身有条目或选项被截断；完整清单见 rdhub agenda。'));
    }
  }
  if (options.some((option) => option.irreversible)) {
    hints.push(hint('irreversible_needs_proposal', '不可逆选项不能直接裁决：请转成提案，由人批准后再应用。'));
  }
  if (options.some((option) => option.command === null)) {
    hints.push(hint('missing_arguments', '部分选项缺参数：按 note 补齐后再执行，或打开对应判断包。'));
  }
  if (options.some((option) => option.command !== null && !option.irreversible)) {
    hints.push(hint('reversible_available', '存在可执行且可逆的选项；是否采用仍由人判断。'));
  }
  if (options.length === 0) {
    hints.push(hint('no_options', '没有原生选项：先补齐参数或打开判断包，不要凭空生成命令。'));
  }
  return hints.map((entry) => ({ ...entry, heuristic: true }));
}

/**
 * 生成决定简报。
 *
 * 纯函数、只读：
 * - 目标存在时取同一 target 的 agenda bundle；不存在时 fail fast；
 * - 目标存在但没有待判断事实时返回空简报，不伪造事实；
 * - 每节都记录 kept / total / truncated，counts 只统计保留项；
 * - 不修改 state、不产生事件、不改 revision。
 */
export function buildDecisionContext(
  state: ProjectState,
  options: BuildDecisionContextOptions = {},
): DecisionContext {
  const generatedAt = options.generatedAt ?? state.project.updatedAt;
  const limit = options.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw invalid(`limit 必须是正整数：${limit}`, { limit });
  }
  const sectionLimit = (section: DecisionContextSection): number =>
    limit ?? DECISION_CONTEXT_SECTION_LIMITS[section];

  const target = options.target === undefined ? undefined : parseDecisionContextTarget(options.target);

  const agenda = buildAgenda(state, {
    generatedAt,
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
    ...(options.version === undefined ? {} : { version: options.version }),
    // 先拿全量 bundle，才能在目标存在但排在默认上限之后时仍然找到它。
    limit: Number.MAX_SAFE_INTEGER,
    entryLimit: Number.MAX_SAFE_INTEGER,
    optionLimit: Number.MAX_SAFE_INTEGER,
  });

  const bundle =
    target === undefined
      ? (agenda.bundles[0] ?? null)
      : (agenda.bundles.find(
          (entry) => entry.target.kind === target.kind && entry.target.id === target.id,
        ) ?? null);

  let contextTarget: DecisionContextTarget | null = null;
  if (bundle !== null) {
    contextTarget = {
      kind: bundle.target.kind,
      id: bundle.target.id,
      name: bundle.targetName,
      ref: decisionContextTargetRef(bundle.target),
    };
  } else if (target !== undefined) {
    const name = projectedTargetName(state, target, generatedAt);
    if (name === null) {
      throw new DomainError('NODE_NOT_FOUND', `决定简报目标不存在：${target.kind}:${target.id}`, {
        target: `${target.kind}:${target.id}`,
      });
    }
    contextTarget = { ...target, name, ref: decisionContextTargetRef(target) };
  }

  const facts: DecisionContextFact[] = (bundle?.entries ?? []).map((entry) => ({
    ref: `inbox:${entry.entityId}`,
    type: entry.type,
    severity: entry.severity,
    message: entry.message,
    closeHint: entry.closeHint,
    versionId: entry.versionId,
    versionName: entry.versionName,
  }));
  assertUniqueRefs(facts.map((fact) => fact.ref), 'facts');

  const allOptions: DecisionContextOption[] = (bundle?.options ?? []).map(
    (option, index) => ({
      ref: `option:${option.entityId}:${index}`,
      entityId: option.entityId,
      type: option.type,
      label: option.label,
      command: option.command,
      irreversible: option.irreversible,
      note: option.note,
    }),
  );
  assertUniqueRefs(allOptions.map((option) => option.ref), 'options');

  const decisions = projectDecisions(state);
  const allPriorDecisions = (
    target === undefined
      ? decisions
      : decisions.filter((decision) => decisionMatchesContextTarget(decision, target))
  ).map<DecisionContextPriorDecision>((decision) => ({
    ref: `decision:${decision.decisionId}`,
    decisionId: decision.decisionId,
    status: decision.status,
    title: decision.title,
    question: decision.question,
    reason: decision.reason,
    recommendation: decision.recommendation,
    projectRevision: decision.projectRevision,
    recordedAt: decision.recordedAt,
    optionCount: decision.options.length,
    resolution:
      decision.resolution === null
        ? null
        : {
            optionKey: decision.resolution.optionKey,
            optionLabel: decision.resolution.optionLabel,
            reason: decision.resolution.reason,
            projectRevision: decision.resolution.projectRevision,
          },
  }));

  const inquiries = buildInquiries(state, { generatedAt }).entries.filter(
    (entry) => entry.status === 'open',
  );
  const allOpenInquiries = (
    target === undefined ? inquiries : inquiries.filter((entry) => inquiryMatchesTarget(entry, target))
  ).map<DecisionContextInquiry>((entry) => ({
    ref: `inquiry:${entry.id}`,
    id: entry.id,
    blocking: entry.blocking,
    scope: entry.scope,
    scopeId: entry.scopeId,
    question: entry.question,
    options: entry.options,
    recommendationIndex: entry.recommendationIndex,
    askedRevision: entry.askedRevision,
  }));

  const proposals = projectProposals(state).filter((proposal) => proposal.status === 'proposed');
  const allOpenProposals = (
    target === undefined
      ? proposals
      : proposals.filter((proposal) => proposalMatchesTarget(proposal, target))
  ).map<DecisionContextProposal>((proposal) => ({
    ref: `proposal:${proposal.proposalId}`,
    proposalId: proposal.proposalId,
    planId: proposal.planId,
    baselineRevision: proposal.baselineRevision,
    projectRevision: proposal.projectRevision,
    reason: proposal.reason,
    intent: proposal.intent ?? null,
    commandCount: proposal.commands.length,
    check: { blocking: proposal.check.blocking, warning: proposal.check.warning },
    diff: proposal.diff,
  }));

  const factsSection = truncate(facts, sectionLimit('facts'));
  const optionsSection = truncate(allOptions, sectionLimit('options'));
  const priorSection = truncate(allPriorDecisions, sectionLimit('priorDecisions'));
  const inquirySection = truncate(allOpenInquiries, sectionLimit('openInquiries'));
  const proposalSection = truncate(allOpenProposals, sectionLimit('openProposals'));

  const recommendation: DecisionContextRecommendation | null =
    bundle?.recommended === null || bundle?.recommended === undefined
      ? null
      : {
          optionRef:
            optionsSection.entries.find(
              (option) =>
                option.entityId === bundle.recommended!.entityId &&
                option.command === bundle.recommended!.command,
            )?.ref ?? null,
          entityId: bundle.recommended.entityId,
          label: bundle.recommended.label,
          command: bundle.recommended.command,
        };

  const recommendationReason = bundle === null ? null : bundle.recommendationReason;

  // 提示基于截断前的全量选项生成，保证同一输入下 total 不随 --limit 变化。
  const hintSection = truncate(hintsFor(bundle, allOptions), sectionLimit('hints'));

  const references = [
    ...new Set([
      ...(contextTarget === null ? [] : [contextTarget.ref]),
      ...factsSection.entries.map((fact) => fact.ref),
    ]),
  ].slice(0, DECISION_REFS_LIMIT);

  const draftContract: DecisionContextDraftContract = {
    schemaVersion: DECISION_DRAFT_SCHEMA_VERSION,
    baseRevision: state.project.revision,
    required: ['reason', 'options'],
    titleOrQuestion: true,
    optionFields: ['key', 'label', 'tradeoff?', 'commands[]'],
    references,
    limits: {
      options: DECISION_OPTION_LIMIT,
      optionCommands: DECISION_OPTION_COMMAND_LIMIT,
      totalCommands: DECISION_COMMAND_LIMIT,
    },
    recommendationMustMatchOption: true,
    note: '草案不是裁决：resolve_decision 只能由人执行；不可逆选项只能转提案。',
  };

  const question =
    bundle === null
      ? null
      : `${bundle.title}：${bundle.entries[0]?.message ?? '需要判断'}`;

  return {
    schemaVersion: DECISION_CONTEXT_SCHEMA_VERSION,
    generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    versionId: agenda.versionId,
    status: bundle === null ? 'empty' : 'ready',
    target: contextTarget,
    question,
    facts: factsSection.entries,
    options: optionsSection.entries,
    recommendation,
    recommendationReason,
    priorDecisions: priorSection.entries,
    openInquiries: inquirySection.entries,
    openProposals: proposalSection.entries,
    draftContract,
    hints: hintSection.entries,
    counts: {
      facts: factsSection.entries.length,
      options: optionsSection.entries.length,
      reversibleOptions: optionsSection.entries.filter(
        (option) => option.command !== null && !option.irreversible,
      ).length,
      irreversibleOptions: optionsSection.entries.filter((option) => option.irreversible).length,
      optionsWithoutCommand: optionsSection.entries.filter((option) => option.command === null)
        .length,
      priorDecisions: priorSection.entries.length,
      openInquiries: inquirySection.entries.length,
      openProposals: proposalSection.entries.length,
      hints: hintSection.entries.length,
    },
    truncation: {
      facts: factsSection.meta,
      options: optionsSection.meta,
      priorDecisions: priorSection.meta,
      openInquiries: inquirySection.meta,
      openProposals: proposalSection.meta,
      hints: hintSection.meta,
    },
  };
}

function isDecisionContext(value: ProjectState | DecisionContext): value is DecisionContext {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as Partial<DecisionContext>).schemaVersion === DECISION_CONTEXT_SCHEMA_VERSION &&
    'draftContract' in value
  );
}

/**
 * 从决定简报生成 decision-draft/v1 骨架。
 *
 * 约束：
 * - 只搬运简报已有字段：title 取目标名，question 取简报问题，refs 取草案合同引用；
 * - baseRevision 取当前 revision；
 * - reason 与选项都是 TODO: 占位，选项不带任何命令、不给推荐；
 * - 不裁决、不预演、不写 state；没有可展开的 bundle 时 fail fast。
 */
function decisionDraftFromContext(context: DecisionContext): DecisionDraft {
  if (context.target === null || context.status !== 'ready') {
    throw invalid('没有可起草的决定 bundle：请先指定存在的 --target <kind:id> 并查看 decide context', {
      target:
        context.target === null
          ? null
          : `${context.target.kind}:${context.target.id}`,
      status: context.status,
    });
  }
  const title =
    context.target.name.trim().slice(0, DECISION_TITLE_MAX_LENGTH) || context.target.id;
  const question = context.question?.trim().slice(0, DECISION_QUESTION_MAX_LENGTH);
  const refs = context.draftContract.references.slice(0, DECISION_REFS_LIMIT);
  return {
    schemaVersion: DECISION_DRAFT_SCHEMA_VERSION,
    title,
    ...(question === undefined || question.length === 0 ? {} : { question }),
    baseRevision: context.revision,
    reason: 'TODO: 为什么现在需要做这个决定',
    options: [
      {
        key: 'option-a',
        label: 'TODO: 选项 A（说明做法、取舍与后果）',
        tradeoff: 'TODO: 权衡与风险',
        commands: [],
      },
      {
        key: 'option-b',
        label: 'TODO: 选项 B（说明做法、取舍与后果）',
        tradeoff: 'TODO: 权衡与风险',
        commands: [],
      },
    ],
    refs,
  };
}

/** 从 state + 简报参数或现成 DecisionContext 生成可填写的决策草案骨架。 */
export function buildDecisionDraft(context: DecisionContext): DecisionDraft;
export function buildDecisionDraft(
  state: ProjectState,
  options?: BuildDecisionContextOptions,
): DecisionDraft;
export function buildDecisionDraft(
  input: ProjectState | DecisionContext,
  options: BuildDecisionContextOptions = {},
): DecisionDraft {
  const context = isDecisionContext(input) ? input : buildDecisionContext(input, options);
  return decisionDraftFromContext(context);
}
