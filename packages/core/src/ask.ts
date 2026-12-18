/**
 * 问答上下文 ask-context/v1 与回答草案 answer-draft/v1。
 *
 * 边界：
 * - 问题是字面输入：只做空白规范化与固定关键词分类，不声称理解语义；
 * - 事实全部来自既有投影（intake / intent-route / alignment / derived / checks /
 *   findings / changes / inquiry / proposal / memory），不新增存储、不改任何实体；
 * - 事实 id 只用现有实体 id、条件 id、事件 id 或它们的确定组合，不生成随机 id；
 * - generatedAt 由调用方注入，不读系统时钟，同一 revision 与同一问题输出完全一致；
 * - 回答草案只校验结构与引用，action 唯一出口是一条 record_proposal：
 *   不批准、不应用，也没有其它写入路径。
 */
import { latestAlignment } from './alignment.js';
import { projectAssumptions } from './assumption.js';
import { projectChecks } from './checks.js';
import { projectChanges } from './changes.js';
import type { Command } from './commands.js';
import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { findExpectation, listGoals } from './evolution.js';
import { projectFindings } from './findings.js';
import {
  linkedItemIds,
  tryGetItem,
  tryGetSystem,
  tryGetVersion,
  versionItemIds,
} from './graph.js';
import { buildInquiries } from './inquiry.js';
import { buildIntakeContext, type IntakeEntityMatch } from './intake.js';
import { buildIntentRoute, type IntentRoute } from './intent-route.js';
import { buildProjectMemory } from './memory.js';
import type { PlanCheckFinding } from './plan.js';
import {
  PROPOSAL_COMMAND_LIMIT,
  buildRecordProposalCommand,
  projectProposals,
} from './proposal.js';
import type { CommandContext } from './runtime.js';
import type {
  Criterion,
  DomainEvent,
  GoalRecord,
  ProjectState,
  ProposalDiffSummary,
  ProposalRecord,
  VersionRecord,
} from './types.js';

/** 问答上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const ASK_CONTEXT_SCHEMA_VERSION = 'ask-context/v1' as const;

/** 回答草案协议版本；与上下文里的回答合同使用同一个常量。 */
export const ANSWER_DRAFT_SCHEMA_VERSION = 'answer-draft/v1' as const;

/** 固定分节顺序：数组顺序就是 JSON 字段顺序。 */
export const ASK_SECTION_IDS = [
  'entities',
  'focus',
  'blocking',
  'pending',
  'evidence',
  'changes',
  'events',
  'memory',
  'unknown',
  'hints',
  'answer',
  'route',
] as const;

/** 带事实 id 的分节；unknown / hints / answer / route 不是事实分节。 */
export const ASK_FACT_SECTION_IDS = [
  'entities',
  'focus',
  'blocking',
  'pending',
  'evidence',
  'changes',
  'events',
  'memory',
] as const;

export type AskFactSectionId = (typeof ASK_FACT_SECTION_IDS)[number];

/** 允许的事实 id 前缀；每条事实的 id 必须以此开头。 */
export const ASK_FACT_PREFIXES = [
  'node',
  'goal',
  'version',
  'event',
  'check',
  'change',
  'inquiry',
  'finding',
  'proposal',
  'memory',
  'clause',
  'dependency',
] as const;

export type AskFactPrefix = (typeof ASK_FACT_PREFIXES)[number];

/** 单节事实上限：显式截断，保证事实包不会无限膨胀。 */
export const ASK_SECTION_LIMITS: Readonly<Record<AskFactSectionId, number>> = {
  entities: 12,
  focus: 10,
  blocking: 8,
  pending: 8,
  evidence: 12,
  changes: 8,
  events: 12,
  memory: 8,
};

/** 全部事实分节的合计上限；单节限额之外还要受总预算约束。 */
export const ASK_FACT_TOTAL_LIMIT = 40;

/** 问题类别对应的相关事实分节；类别没有事实时 unknown 必须非空。 */
const ASK_CATEGORY_FACT_SECTIONS: Readonly<
  Record<AskQuestionCategory, readonly AskFactSectionId[]>
> = {
  blocked: ['blocking'],
  pending: ['pending'],
  evidence: ['evidence'],
  change: ['changes'],
  memory: ['memory'],
  general: ASK_FACT_SECTION_IDS,
};

/** 固定问题类别；数组顺序就是同分时的优先级。 */
export const ASK_QUESTION_CATEGORIES = [
  'blocked',
  'pending',
  'evidence',
  'change',
  'memory',
  'general',
] as const;

export type AskQuestionCategory = (typeof ASK_QUESTION_CATEGORIES)[number];

export const ASK_QUESTION_CATEGORY_LABELS: Readonly<Record<AskQuestionCategory, string>> = {
  blocked: '阻塞',
  pending: '待决',
  evidence: '证据与检查',
  change: '改动',
  memory: '记忆',
  general: '通用',
};

/** 固定关键词表：只做子串匹配，不做分词或同义词推断。 */
export const ASK_CATEGORY_KEYWORDS: Readonly<
  Record<Exclude<AskQuestionCategory, 'general'>, readonly string[]>
> = {
  blocked: ['卡住', '卡在', '阻塞', '依赖', '前置', '不能', '无法', '失败', '错误', 'blocked'],
  pending: ['待决', '待办', '未决', '问询', '提案', '等待', '决定', 'pending'],
  evidence: ['证据', '检查', '测试', '验收', '条件', '通过', 'evidence', 'check'],
  change: ['改动', '变更', '提交', '代码', 'diff', 'change', 'commit'],
  memory: ['记忆', '结论', '假设', '记得', 'memory', 'conclusion'],
};

/** 回答草案上限；与 record_proposal 的命令上限保持一致。 */
export const ASK_ANSWER_CLAIM_LIMIT = 20;
export const ASK_ANSWER_CITATION_LIMIT = 20;
export const ASK_PROPOSAL_REASON_LIMIT = 500;
export const ASK_PROPOSAL_INTENT_LIMIT = 2000;

/** 一条事实：id 稳定，kind 由前缀决定，detail 只放可复核的既有字段。 */
export interface AskFact {
  id: string;
  kind: AskFactPrefix;
  label: string;
  detail: string | null;
  status: string | null;
}

/** 一个事实分节：total 是截断前的去重总数，kept 是实际输出。 */
export interface AskSection {
  /** 兼容字段：等于 originalLength。 */
  total: number;
  /** 兼容字段：等于 keptLength。 */
  kept: number;
  limit: number;
  truncated: boolean;
  /** 截断前的去重候选总数。 */
  originalLength: number;
  /** 实际保留的事实数。 */
  keptLength: number;
  facts: AskFact[];
}

/** 事实包总预算：合计上限与显式截断信息。 */
export interface AskBudget {
  limit: number;
  truncated: boolean;
  originalLength: number;
  keptLength: number;
}

/** 未知项不是事实：没有稳定实体 id，只说明缺什么、可怎么补。 */
export interface AskUnknown {
  code: string;
  message: string;
  refs: string[];
}

/** 启发式提示：只汇总既有投影，不是结论，也不进入任何门禁。 */
export interface AskHint {
  heuristic: true;
  code: string;
  severity: 'info' | 'warning' | 'blocking';
  message: string;
  refs: string[];
}

/** 回答合同：草案字段、引用规则与唯一写入路径。 */
export interface AskAnswerContract {
  schemaVersion: typeof ANSWER_DRAFT_SCHEMA_VERSION;
  baseRevision: string;
  question: string;
  claims: string;
  citations: string;
  unknowns: string;
  budget: string;
  action: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  findings: string;
  limits: {
    claims: number;
    citationsPerClaim: number;
    commands: number;
    reason: number;
    intent: number;
  };
}

/** ask-context/v1 固定输出。 */
export interface AskContext {
  schemaVersion: typeof ASK_CONTEXT_SCHEMA_VERSION;
  /** 调用方注入；同一 revision 相同输入输出完全一致。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  /** 规范化后的问题（去首尾空白、连续空白折叠为一个空格）。 */
  question: string;
  category: AskQuestionCategory;
  categoryReasons: string[];
  /** 焦点版本：显式 --version 或唯一命中的版本；否则 null。 */
  focusVersionId: string | null;
  /** 分节预算与总量上限的显式截断结果。 */
  budget: AskBudget;
  entities: AskSection;
  focus: AskSection;
  blocking: AskSection;
  pending: AskSection;
  evidence: AskSection;
  changes: AskSection;
  events: AskSection;
  memory: AskSection;
  unknown: AskUnknown[];
  hints: AskHint[];
  answer: AskAnswerContract;
  /** 包内路由字段：完整保留 intent-route/v1。 */
  route: IntentRoute;
}

export interface BuildAskContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 显式限定版本范围（id 或唯一名称），与 intake/v1 同口径。 */
  version?: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
}

export interface AskQuestionClassification {
  category: AskQuestionCategory;
  reasons: string[];
}

// ---------------------------------------------------------------------------
// 固定排序与文本工具
// ---------------------------------------------------------------------------

function clip(value: string, limit = 240): string {
  const text = value.trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/** 问题规范化：去首尾空白，连续空白折叠为一个空格；不做其它改写。 */
export function normalizeAskQuestion(question: string): string {
  return question.trim().replace(/\s+/g, ' ');
}

/** 固定关键词分类：命中关键词长度和最高者胜，同分按类别顺序。 */
export function classifyAskQuestion(question: string): AskQuestionClassification {
  const normalized = question.toLowerCase();
  let best: { category: AskQuestionCategory; score: number; keywords: string[] } | null = null;
  for (const category of ASK_QUESTION_CATEGORIES) {
    if (category === 'general') continue;
    const keywords = ASK_CATEGORY_KEYWORDS[category].filter((keyword) =>
      normalized.includes(keyword.toLowerCase()),
    );
    if (keywords.length === 0) continue;
    const score = keywords.reduce((sum, keyword) => sum + keyword.length, 0);
    if (best === null || score > best.score) best = { category, score, keywords };
  }
  if (best === null) {
    return { category: 'general', reasons: ['无关键词命中'] };
  }
  return {
    category: best.category,
    reasons: best.keywords.map((keyword) => `关键词：${keyword}`),
  };
}

// ---------------------------------------------------------------------------
// 事实构造
// ---------------------------------------------------------------------------

function fact(
  prefix: AskFactPrefix,
  key: string,
  label: string,
  detail: string | null = null,
  status: string | null = null,
): AskFact {
  return { id: `${prefix}:${key}`, kind: prefix, label, detail, status };
}

function nodeFactOf(state: ProjectState, id: string): AskFact | null {
  const item = tryGetItem(state, id);
  if (item !== undefined && item.deletedAt === null) {
    return fact('node', item.id, item.name, `事项 · ${item.type}`, item.status);
  }
  const system = tryGetSystem(state, id);
  if (system !== undefined && system.deletedAt === null) {
    return fact('node', system.id, system.name, '系统', system.status);
  }
  return null;
}

function versionFactOf(version: VersionRecord): AskFact {
  return fact(
    'version',
    version.id,
    version.name,
    `版本 · ${clip(version.description)}`,
    version.status,
  );
}

function goalFactOf(goal: GoalRecord): AskFact {
  return fact('goal', goal.id, goal.name, `目标 · ${clip(goal.content)}`, goal.status);
}

function entityFactOf(state: ProjectState, match: IntakeEntityMatch): AskFact {
  if (match.kind === 'version') {
    const version = tryGetVersion(state, match.id);
    if (version !== undefined) return versionFactOf(version);
    return fact('version', match.id, match.name, '版本（未找到记录）', match.status);
  }
  if (match.kind === 'goal') {
    const goal = state.goals[match.id];
    if (goal !== undefined) return goalFactOf(goal);
    return fact('goal', match.id, match.name, '目标（未找到记录）', match.status);
  }
  const node = nodeFactOf(state, match.id);
  if (node !== null) return node;
  return fact('node', match.id, match.name, `类型=${match.kind}`, match.status);
}

function clauseFactOf(key: string, text: string, goalIds: readonly string[]): AskFact {
  return fact(
    'clause',
    key,
    clip(text),
    `对账子句 · 目标：${goalIds.length === 0 ? '（无）' : goalIds.join('、')}`,
    null,
  );
}

function dependencyFactOf(
  prerequisiteId: string,
  dependentId: string,
  type: string,
  rootCauseId: string | null,
): AskFact {
  return fact(
    'dependency',
    `${prerequisiteId}->${dependentId}`,
    `${prerequisiteId} → ${dependentId}`,
    `依赖 · 类型=${type}${rootCauseId === null ? '' : ` · 根因=${rootCauseId}`}`,
    type,
  );
}

function checkFactOf(nodeId: string, criterion: Criterion, check: ReturnType<typeof projectChecks>[number]): AskFact {
  const exitCode = check.exitCode === null ? '无' : String(check.exitCode);
  return fact(
    'check',
    `${nodeId}:${criterion.id}`,
    clip(criterion.description),
    `节点=${nodeId} · 条件状态=${criterion.status} · 必需=${criterion.required} · 证据=${
      criterion.evidenceIds.length
    } · 检查=${check.outcome} · 退出码=${exitCode}${
      check.command === null ? '' : ` · 命令=${clip(check.command, 120)}`
    }`,
    check.outcome,
  );
}

function memoryFactOf(id: string, label: string, detail: string): AskFact {
  return fact('memory', id, clip(label), clip(detail), null);
}

// ---------------------------------------------------------------------------
// 分节
// ---------------------------------------------------------------------------

function buildSection(
  candidates: readonly AskFact[],
  limit: number,
  seen: Set<string>,
): AskSection {
  const unique: AskFact[] = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    unique.push(candidate);
  }
  const facts = unique.slice(0, Math.max(0, limit));
  return {
    total: unique.length,
    kept: facts.length,
    limit,
    truncated: unique.length > facts.length,
    originalLength: unique.length,
    keptLength: facts.length,
    facts,
  };
}

function sectionFacts(context: Pick<AskContext, AskFactSectionId>): AskFact[] {
  const out: AskFact[] = [];
  for (const id of ASK_FACT_SECTION_IDS) out.push(...context[id].facts);
  return out;
}

// ---------------------------------------------------------------------------
// ask-context/v1
// ---------------------------------------------------------------------------

function answerContractOf(): AskAnswerContract {
  return {
    schemaVersion: ANSWER_DRAFT_SCHEMA_VERSION,
    baseRevision:
      'baseRevision：必填非负整数，是回答所依据事实包的 revision；与当前 revision 不一致时给 stale_answer，ask propose 直接拒绝。',
    question: 'question：必填；ask propose 用它在同一 revision 重算事实包。',
    claims: 'claims[]：每条 claim 必须有非空 text 与至少一个 citations。',
    citations:
      'citations 只能引用本次 ask 事实包里的稳定 id；重算后不存在报 unknown_fact，存在但回答基线已变化报 stale_fact。',
    unknowns:
      'unknowns 只陈述不知道，不是事实、不可引用，也不会被当成通过；问题类别没有任何相关事实时 unknown 必须非空。',
    budget:
      '每个事实分节有独立预算，并且合计受总量上限约束；截断显式给出 truncated / originalLength / keptLength，不静默丢弃。',
    action:
      'action 只允许 { reason, commands, intent?, expectedRevision? }；ask propose 只把它编译成一条 record_proposal。',
    check: 'rdhub ask propose --from <文件> --dry-run：解析、重算事实包、校验引用并预演；不落库。',
    propose: 'rdhub ask propose --from <文件>：校验通过后只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只裁决，不执行。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用；ask propose 绝不自动批准或应用。',
    findings:
      'findings 固定 code 顺序：stale_answer / unknown_fact / stale_fact / fact_pack_truncated / missing_citation / empty_claim / missing_action；新规则中只有 stale_answer 与 unknown_fact 阻断提案，stale_fact 与 fact_pack_truncated 只警告。',
    limits: {
      claims: ASK_ANSWER_CLAIM_LIMIT,
      citationsPerClaim: ASK_ANSWER_CITATION_LIMIT,
      commands: PROPOSAL_COMMAND_LIMIT,
      reason: ASK_PROPOSAL_REASON_LIMIT,
      intent: ASK_PROPOSAL_INTENT_LIMIT,
    },
  };
}

function unknownEntriesOf(input: {
  entityCount: number;
  focusVersionId: string | null;
  category: AskQuestionCategory;
  sections: Pick<AskContext, AskFactSectionId>;
}): AskUnknown[] {
  const unknown: AskUnknown[] = [];
  if (input.entityCount === 0) {
    unknown.push({
      code: 'no_matching_entity',
      message: '问题没有命中任何现有实体；只做字面匹配，不推断语义。',
      refs: [],
    });
  }
  if (input.focusVersionId === null) {
    unknown.push({
      code: 'no_focus_version',
      message: '没有确定焦点版本；可用 --version <版本> 显式限定。',
      refs: [],
    });
  }
  if (input.category === 'blocked' && input.sections.blocking.facts.length === 0) {
    unknown.push({
      code: 'no_blocking_fact',
      message: '问题像在问阻塞，但事实包里没有未完成前置。',
      refs: [],
    });
  }
  if (input.category === 'pending' && input.sections.pending.facts.length === 0) {
    unknown.push({
      code: 'no_pending_fact',
      message: '问题像在问待决事项，但事实包里没有开放问询或待决提案。',
      refs: [],
    });
  }
  if (input.category === 'evidence' && input.sections.evidence.facts.length === 0) {
    unknown.push({
      code: 'no_check_fact',
      message: '问题像在问证据或检查，但事实包里没有相关条件检查。',
      refs: [],
    });
  }
  if (input.category === 'change' && input.sections.changes.facts.length === 0) {
    unknown.push({
      code: 'no_change_fact',
      message: '问题像在问改动，但事实包里没有改动记录。',
      refs: [],
    });
  }
  if (input.category === 'memory' && input.sections.memory.facts.length === 0) {
    unknown.push({
      code: 'no_memory_fact',
      message: '问题像在问记忆，但事实包里没有有效记忆条目。',
      refs: [],
    });
  }
  const relevant = ASK_CATEGORY_FACT_SECTIONS[input.category];
  if (unknown.length === 0 && relevant.every((id) => input.sections[id].facts.length === 0)) {
    unknown.push({
      code: 'no_relevant_fact',
      message: `问题类别 ${input.category} 没有任何相关事实；回答只能说明不知道。`,
      refs: [],
    });
  }
  return unknown;
}

/**
 * 回答基线不变量：问题类别没有相关事实时，unknown 必须非空。
 *
 * unknowns 只陈述不知道，不是事实，也不被当成通过；违反时 Fail Fast。
 */
export function assertAskUnknowns(context: AskContext): void {
  const relevant = ASK_CATEGORY_FACT_SECTIONS[context.category];
  const hasFacts = relevant.some((id) => context[id].facts.length > 0);
  if (hasFacts || context.unknown.length > 0) return;
  throw new DomainError(
    'INVALID_ARGUMENT',
    `问题类别 ${context.category} 没有任何相关事实，unknown 必须非空`,
    { category: context.category },
  );
}

function hintsOf(input: {
  route: IntentRoute;
  entityCount: number;
  focusVersionId: string | null;
  blocking: AskSection;
  pending: AskSection;
  evidence: AskSection;
}): AskHint[] {
  const hints: AskHint[] = [];
  hints.push({
    heuristic: true,
    code: 'route',
    severity: 'info',
    message: input.route.explanation,
    refs: input.route.recommended === null ? [] : [input.route.recommended],
  });
  if (input.entityCount === 0) {
    hints.push({
      heuristic: true,
      code: 'no_matching_entity',
      severity: 'info',
      message: '没有实体命中：可补充实体全名，或用 --version 限定版本。',
      refs: [],
    });
  }
  if (input.focusVersionId === null) {
    hints.push({
      heuristic: true,
      code: 'no_focus_version',
      severity: 'info',
      message: '没有焦点版本：版本相关分节只会给出项目级事实。',
      refs: [],
    });
  }
  if (input.blocking.total > 0) {
    hints.push({
      heuristic: true,
      code: 'blocked_items',
      severity: 'warning',
      message: `命中事项存在未完成前置：${input.blocking.total} 条。`,
      refs: input.blocking.facts.map((entry) => entry.id),
    });
  }
  const inquiries = input.pending.facts.filter((entry) => entry.kind === 'inquiry');
  if (inquiries.length > 0) {
    hints.push({
      heuristic: true,
      code: 'open_inquiries',
      severity: 'info',
      message: `存在开放问询：${inquiries.length} 条。`,
      refs: inquiries.map((entry) => entry.id),
    });
  }
  const findings = input.evidence.facts.filter((entry) => entry.kind === 'finding');
  if (findings.length > 0) {
    hints.push({
      heuristic: true,
      code: 'open_findings',
      severity: 'warning',
      message: `存在未处置发现：${findings.length} 条。`,
      refs: findings.map((entry) => entry.id),
    });
  }
  hints.push({
    heuristic: true,
    code: 'literal_scope',
    severity: 'info',
    message: '分类与命中都只基于固定关键词和字面匹配，不表示理解问题语义。',
    refs: [],
  });
  return hints;
}

/**
 * 构建 ask-context/v1。
 *
 * 纯函数、只读：同一 state / question / options 连续调用输出完全一致；
 * 不写回 state、不产生事件、不改 revision。
 */
export function buildAskContext(
  state: ProjectState,
  question: string,
  options: BuildAskContextOptions,
): AskContext {
  const normalized = normalizeAskQuestion(question);
  const intake = buildIntakeContext(state, normalized, {
    generatedAt: options.generatedAt,
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  const route = buildIntentRoute(state, normalized, {
    generatedAt: options.generatedAt,
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  const classification = classifyAskQuestion(normalized);
  const calculator = new ProjectCalculator(state, options.derived);

  const relevant = new Set<string>();
  for (const entity of intake.entities) relevant.add(entity.id);
  const focusVersionId = intake.versionId;
  if (focusVersionId !== null) relevant.add(focusVersionId);

  const seen = new Set<string>();
  // 总量预算：每个分节先取 min(单节上限, 剩余总量)，再扣减实际保留数。
  let remaining = ASK_FACT_TOTAL_LIMIT;
  const sectionLimit = (id: AskFactSectionId): number =>
    Math.min(ASK_SECTION_LIMITS[id], remaining);
  const recordSection = (section: AskSection): AskSection => {
    remaining = Math.max(0, remaining - section.keptLength);
    return section;
  };

  const entities = recordSection(
    buildSection(
      intake.entities.map((entity) => entityFactOf(state, entity)),
      sectionLimit('entities'),
      seen,
    ),
  );

  const focusCandidates: AskFact[] = [];
  if (focusVersionId !== null) {
    const version = tryGetVersion(state, focusVersionId);
    if (version !== undefined) focusCandidates.push(versionFactOf(version));
    const expectation = findExpectation(state, 'version', focusVersionId);
    if (expectation !== undefined) {
      focusCandidates.push(
        memoryFactOf(
          expectation.id,
          `版本预期：${expectation.current}`,
          `版本=${focusVersionId} · 修订=${expectation.history.length}`,
        ),
      );
    }
    for (const goal of listGoals(state)) {
      if (goal.versionId !== focusVersionId) continue;
      relevant.add(goal.id);
      focusCandidates.push(goalFactOf(goal));
    }
    const alignment = latestAlignment(state, focusVersionId);
    if (alignment !== null) {
      for (const clause of alignment.clauses) {
        for (const goalId of clause.goalIds) relevant.add(goalId);
        focusCandidates.push(clauseFactOf(clause.key, clause.text, clause.goalIds));
      }
    }
  }
  const focus = recordSection(
    buildSection(focusCandidates, sectionLimit('focus'), seen),
  );

  // 候选事项：先命中实体，再焦点版本直接拥有的事项，最后命中系统关联的事项。
  const candidateItemIds: string[] = [];
  const candidateItemSeen = new Set<string>();
  const pushItem = (id: string): void => {
    if (candidateItemSeen.has(id)) return;
    const item = state.items[id];
    if (item === undefined || item.deletedAt !== null) return;
    candidateItemSeen.add(id);
    candidateItemIds.push(id);
  };
  for (const entity of intake.entities) {
    if (entity.kind === 'item' || entity.kind === 'risk') pushItem(entity.id);
    if (entity.kind === 'system') for (const id of linkedItemIds(state, entity.id)) pushItem(id);
  }
  if (focusVersionId !== null) {
    for (const id of versionItemIds(state, focusVersionId)) pushItem(id);
  }
  for (const id of candidateItemIds) relevant.add(id);

  const blockingCandidates: AskFact[] = [];
  for (const itemId of candidateItemIds) {
    for (const blocked of calculator.blockedBy(itemId)) {
      blockingCandidates.push(
        dependencyFactOf(
          blocked.prerequisiteId,
          itemId,
          blocked.type,
          blocked.rootCauseId,
        ),
      );
      const prerequisite = nodeFactOf(state, blocked.prerequisiteId);
      if (prerequisite !== null) {
        relevant.add(blocked.prerequisiteId);
        blockingCandidates.push(prerequisite);
      }
    }
  }
  const blocking = recordSection(
    buildSection(blockingCandidates, sectionLimit('blocking'), seen),
  );

  const pendingCandidates: AskFact[] = [];
  const inquiries = buildInquiries(state, { generatedAt: options.generatedAt, status: 'open' });
  for (const inquiry of inquiries.entries) {
    const scopeRelevant =
      inquiry.scope === 'project' ||
      (inquiry.scopeId !== null && relevant.has(inquiry.scopeId)) ||
      inquiry.blocking;
    if (!scopeRelevant) continue;
    pendingCandidates.push(
      fact(
        'inquiry',
        inquiry.id,
        clip(inquiry.question),
        `问询 · 范围=${inquiry.scope}${
          inquiry.scopeId === null ? '' : `:${inquiry.scopeId}`
        } · 选项=${inquiry.options.length}${inquiry.blocking ? ' · blocking' : ''}`,
        inquiry.status,
      ),
    );
  }
  for (const proposal of projectProposals(state)) {
    if (proposal.status !== 'proposed') continue;
    pendingCandidates.push(
      fact(
        'proposal',
        proposal.proposalId,
        `提案待裁决：${clip(proposal.reason)}`,
        `提案 · 命令=${proposal.commands.length} · 基线=${proposal.baselineRevision}`,
        proposal.status,
      ),
    );
  }
  const pending = recordSection(
    buildSection(pendingCandidates, sectionLimit('pending'), seen),
  );

  const evidenceCandidates: AskFact[] = [];
  const evidenceNodeIds: string[] = [];
  const evidenceNodeSeen = new Set<string>();
  for (const entity of intake.entities) {
    if (entity.kind !== 'item' && entity.kind !== 'system') continue;
    if (evidenceNodeSeen.has(entity.id)) continue;
    evidenceNodeSeen.add(entity.id);
    evidenceNodeIds.push(entity.id);
  }
  for (const id of candidateItemIds) {
    if (evidenceNodeSeen.has(id)) continue;
    evidenceNodeSeen.add(id);
    evidenceNodeIds.push(id);
  }
  for (const nodeId of evidenceNodeIds) {
    const item = tryGetItem(state, nodeId);
    const system = item === undefined ? tryGetSystem(state, nodeId) : undefined;
    const criteria =
      item !== undefined ? item.criteria : system !== undefined ? system.criteria : null;
    if (criteria === null) continue;
    const criteriaById = new Map(criteria.map((criterion) => [criterion.id, criterion]));
    for (const check of projectChecks(state, nodeId)) {
      const criterion = criteriaById.get(check.criterionId);
      if (criterion === undefined) continue;
      evidenceCandidates.push(checkFactOf(nodeId, criterion, check));
    }
  }
  for (const finding of projectFindings(state)) {
    if (finding.status !== 'open') continue;
    if (finding.itemId !== null && !relevant.has(finding.itemId)) continue;
    if (finding.itemId !== null) relevant.add(finding.itemId);
    evidenceCandidates.push(
      fact(
        'finding',
        finding.findingId,
        `发现：${finding.kind} · ${clip(finding.note)}`,
        `条件=${finding.criterionId} · 状态=${finding.findingStatus} · revision=${finding.recordedRevision}`,
        finding.status,
      ),
    );
  }
  const evidence = recordSection(
    buildSection(evidenceCandidates, sectionLimit('evidence'), seen),
  );

  const changeRecords = projectChanges(state);
  const changeCandidates: AskFact[] = [];
  for (const record of changeRecords) {
    if (!relevant.has(record.itemId)) continue;
    changeCandidates.push(
      fact(
        'change',
        record.changeId,
        `${record.commit} · ${clip(record.summary)}`,
        `事项=${record.itemId}${record.itemName === null ? '' : `:${record.itemName}`} · 文件=${
          record.stats.files ?? '未知'
        } · +${record.stats.additions ?? '?'} -${record.stats.deletions ?? '?'}`,
        null,
      ),
    );
  }
  for (const record of changeRecords) {
    if (relevant.has(record.itemId)) continue;
    changeCandidates.push(
      fact(
        'change',
        record.changeId,
        `${record.commit} · ${clip(record.summary)}`,
        `事项=${record.itemId}${record.itemName === null ? '' : `:${record.itemName}`} · 文件=${
          record.stats.files ?? '未知'
        } · +${record.stats.additions ?? '?'} -${record.stats.deletions ?? '?'}`,
        null,
      ),
    );
  }
  const changes = recordSection(
    buildSection(changeCandidates, sectionLimit('changes'), seen),
  );

  const payloadIdKeys = [
    'versionId',
    'goalId',
    'itemId',
    'systemId',
    'scopeId',
    'riskId',
    'inquiryId',
    'proposalId',
    'conclusionId',
  ] as const;
  const eventRelevant = (event: DomainEvent): boolean => {
    if (relevant.size === 0) return true;
    if (event.nodeId !== null && relevant.has(event.nodeId)) return true;
    for (const key of payloadIdKeys) {
      const value = event.payload[key];
      if (typeof value === 'string' && relevant.has(value)) return true;
    }
    return false;
  };
  const eventCandidates: AskFact[] = [];
  for (let index = state.events.length - 1; index >= 0; index -= 1) {
    const event = state.events[index]!;
    if (event.projectId !== state.project.id || !eventRelevant(event)) continue;
    eventCandidates.push(
      fact(
        'event',
        event.eventId,
        event.type,
        `revision=${event.projectRevision} · actor=${event.actorId}${
          event.reason === null ? '' : ` · 原因=${clip(event.reason, 120)}`
        }`,
        event.type,
      ),
    );
  }
  const events = recordSection(
    buildSection(eventCandidates, sectionLimit('events'), seen),
  );

  const memoryCandidates: AskFact[] = [];
  for (const assumption of projectAssumptions(state)) {
    if (assumption.retracted) continue;
    if (
      assumption.scope !== 'project' &&
      (assumption.scopeId === null || !relevant.has(assumption.scopeId))
    ) {
      continue;
    }
    memoryCandidates.push(
      memoryFactOf(
        assumption.conclusionId,
        assumption.text,
        `假设 · 状态=${assumption.status}${
          assumption.reason === null ? '' : ` · 原因=${clip(assumption.reason, 120)}`
        }`,
      ),
    );
  }
  const projectMemory = buildProjectMemory(state, {
    generatedAt: options.generatedAt,
    status: 'active',
  });
  const relevantMemory = projectMemory.entries.filter(
    (entry) => entry.scope === 'project' || (entry.scopeId !== null && relevant.has(entry.scopeId)),
  );
  const otherMemory = projectMemory.entries.filter(
    (entry) => !(entry.scope === 'project' || (entry.scopeId !== null && relevant.has(entry.scopeId))),
  );
  for (const entry of [...relevantMemory, ...otherMemory]) {
    memoryCandidates.push(
      memoryFactOf(
        entry.id,
        entry.text,
        `记忆 · 类型=${entry.kind} · 状态=${entry.status} · 范围=${
          entry.scope ?? '未知'
        }${entry.scopeId === null ? '' : `:${entry.scopeId}`}`,
      ),
    );
  }
  const memory = recordSection(
    buildSection(memoryCandidates, sectionLimit('memory'), seen),
  );

  const sections = {
    entities,
    focus,
    blocking,
    pending,
    evidence,
    changes,
    events,
    memory,
  } satisfies Pick<AskContext, AskFactSectionId>;
  const unknown = unknownEntriesOf({
    entityCount: intake.entities.length,
    focusVersionId,
    category: classification.category,
    sections,
  });
  const hints = hintsOf({
    route,
    entityCount: intake.entities.length,
    focusVersionId,
    blocking,
    pending,
    evidence,
  });
  const budget: AskBudget = {
    limit: ASK_FACT_TOTAL_LIMIT,
    truncated: ASK_FACT_SECTION_IDS.some((id) => sections[id].truncated),
    originalLength: ASK_FACT_SECTION_IDS.reduce(
      (sum, id) => sum + sections[id].originalLength,
      0,
    ),
    keptLength: ASK_FACT_SECTION_IDS.reduce((sum, id) => sum + sections[id].keptLength, 0),
  };

  const context: AskContext = {
    schemaVersion: ASK_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    question: normalized,
    category: classification.category,
    categoryReasons: classification.reasons,
    focusVersionId,
    budget,
    entities,
    focus,
    blocking,
    pending,
    evidence,
    changes,
    events,
    memory,
    unknown,
    hints,
    answer: answerContractOf(),
    route,
  };
  assertAskUnknowns(context);
  return context;
}

/** 事实包里的全部稳定事实 id；回答草案的 citations 只能引用这些 id。 */
export function askFactIds(context: AskContext): Set<string> {
  return new Set(sectionFacts(context).map((entry) => entry.id));
}

// ---------------------------------------------------------------------------
// answer-draft/v1
// ---------------------------------------------------------------------------

export interface AnswerDraftClaim {
  text: string;
  citations: string[];
}

/** action 的唯一形状：只描述要记录成提案的计划，不描述其它写入。 */
export interface AnswerDraftAction {
  reason: string;
  commands: Command[];
  intent?: string;
  expectedRevision?: number;
}

export interface AnswerDraft {
  schemaVersion: typeof ANSWER_DRAFT_SCHEMA_VERSION;
  question: string;
  /** 回答所依据事实包的 revision；与当前 revision 不一致时提案被拒绝。 */
  baseRevision: number;
  claims: AnswerDraftClaim[];
  action?: AnswerDraftAction;
}

const ANSWER_DRAFT_FIELDS = [
  'schemaVersion',
  'question',
  'baseRevision',
  'claims',
  'action',
] as const;
const ANSWER_CLAIM_FIELDS = ['text', 'citations'] as const;
const ANSWER_ACTION_FIELDS = [
  'reason',
  'commands',
  'intent',
  'expectedRevision',
] as const;

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function draftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertDraftFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw invalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function requiredText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') throw invalid(`${field} 必须是字符串`, { field });
  const text = value.trim();
  if (text.length === 0) throw invalid(`${field} 不能为空`, { field });
  if (limit !== undefined && text.length > limit) {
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
  return requiredText(record, key, field, limit);
}

function requiredRevision(
  record: Record<string, unknown>,
  key: string,
  field: string,
): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid(`${field} 必须是非负整数`, { field, value });
  }
  return value;
}

function parseAnswerClaim(value: unknown, index: number): AnswerDraftClaim {
  const field = `claims[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, ANSWER_CLAIM_FIELDS, field);
  const textValue = record['text'];
  if (typeof textValue !== 'string') throw invalid(`${field}.text 必须是字符串`, { field });
  const citationsValue = record['citations'];
  if (!Array.isArray(citationsValue)) {
    throw invalid(`${field}.citations 必须是数组`, { field });
  }
  if (citationsValue.length > ASK_ANSWER_CITATION_LIMIT) {
    throw invalid(
      `${field}.citations 不能超过 ${ASK_ANSWER_CITATION_LIMIT} 条：${citationsValue.length}`,
      { field, limit: ASK_ANSWER_CITATION_LIMIT },
    );
  }
  const citations: string[] = [];
  const seen = new Set<string>();
  citationsValue.forEach((entry, citationIndex) => {
    if (typeof entry !== 'string') {
      throw invalid(`${field}.citations[${citationIndex}] 必须是字符串`, {
        field,
        citationIndex,
      });
    }
    const citation = entry.trim();
    if (citation.length === 0) {
      throw invalid(`${field}.citations[${citationIndex}] 不能为空`, { field, citationIndex });
    }
    if (seen.has(citation)) return;
    seen.add(citation);
    citations.push(citation);
  });
  return { text: textValue.trim(), citations };
}

function parseAnswerAction(value: unknown): AnswerDraftAction {
  const record = draftRecord(value, 'action');
  assertDraftFields(record, ANSWER_ACTION_FIELDS, 'action');
  const reason = requiredText(record, 'reason', 'action.reason', ASK_PROPOSAL_REASON_LIMIT);
  const intent = optionalText(record, 'intent', 'action.intent', ASK_PROPOSAL_INTENT_LIMIT);
  const expectedRevisionValue = record['expectedRevision'];
  if (
    expectedRevisionValue !== undefined &&
    (typeof expectedRevisionValue !== 'number' ||
      !Number.isInteger(expectedRevisionValue) ||
      expectedRevisionValue < 0)
  ) {
    throw invalid('action.expectedRevision 必须是非负整数', {
      field: 'action.expectedRevision',
      value: expectedRevisionValue,
    });
  }
  const commandsValue = record['commands'];
  if (!Array.isArray(commandsValue)) {
    throw invalid('action.commands 必须是数组', { field: 'action.commands' });
  }
  if (commandsValue.length === 0) {
    throw invalid('action.commands 至少需要 1 条命令', { field: 'action.commands' });
  }
  if (commandsValue.length > PROPOSAL_COMMAND_LIMIT) {
    throw invalid(
      `action.commands 不能超过 ${PROPOSAL_COMMAND_LIMIT} 条：${commandsValue.length}`,
      { field: 'action.commands', limit: PROPOSAL_COMMAND_LIMIT },
    );
  }
  const commands = commandsValue.map((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalid(`action.commands[${index}] 必须是对象`, { index });
    }
    if (typeof (entry as Record<string, unknown>)['type'] !== 'string') {
      throw invalid(`action.commands[${index}] 缺少 type`, { index });
    }
    return entry as Command;
  });
  return {
    reason,
    commands,
    ...(intent === undefined ? {} : { intent }),
    ...(expectedRevisionValue === undefined
      ? {}
      : { expectedRevision: expectedRevisionValue as number }),
  };
}

/**
 * 解析 answer-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 上限校验；claim 的引用是否存在需要同一 revision 的
 * 事实包，见 buildAskProposalCommand。
 */
export function parseAnswerDraft(value: unknown): AnswerDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, ANSWER_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== ANSWER_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${ANSWER_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const question = requiredText(record, 'question', 'question', 2000);
  const baseRevision = requiredRevision(record, 'baseRevision', 'baseRevision');
  const claimsValue = record['claims'];
  if (!Array.isArray(claimsValue)) throw invalid('claims 必须是数组', { field: 'claims' });
  if (claimsValue.length > ASK_ANSWER_CLAIM_LIMIT) {
    throw invalid(`claims 不能超过 ${ASK_ANSWER_CLAIM_LIMIT} 条：${claimsValue.length}`, {
      field: 'claims',
      limit: ASK_ANSWER_CLAIM_LIMIT,
    });
  }
  const claims = claimsValue.map(parseAnswerClaim);
  const action =
    record['action'] === undefined ? undefined : parseAnswerAction(record['action']);
  return {
    schemaVersion: ANSWER_DRAFT_SCHEMA_VERSION,
    question,
    baseRevision,
    claims,
    ...(action === undefined ? {} : { action }),
  };
}

// ---------------------------------------------------------------------------
// answer-draft/v1 → 一条 record_proposal
// ---------------------------------------------------------------------------

/** 草案级 finding；code 固定小写，便于 CLI / Agent 稳定判断。 */
export interface AskProposalFinding {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  claimIndex: number | null;
  citation: string | null;
  commandIndex: number | null;
}

export interface BuildAskProposalInput {
  /** 草案 JSON；结构见 AnswerDraft。 */
  draft: unknown;
  /** 提案 id；由调用方生成。 */
  proposalId: string;
  /** 与 ask 相同口径的版本范围。 */
  version?: string;
  /** 重算事实包时注入；缺省取当前 project.updatedAt。 */
  generatedAt?: string;
}

export interface AskProposalSummary {
  proposalId: string;
  question: string;
  revision: number;
  /** 草案声明的回答基线；旧草案缺省时按当前 revision 兼容。 */
  baseRevision: number;
  factCount: number;
  claims: number;
  citations: number;
  blocking: number;
  warning: number;
  findings: AskProposalFinding[];
}

export type BuildAskProposalResult =
  | (AskProposalSummary & {
      ok: true;
      planId: string;
      baselineRevision: number;
      command: Extract<Command, { type: 'record_proposal' }>;
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (AskProposalSummary & {
      ok: false;
      planId: string | null;
      baselineRevision: number | null;
    });

/** 固定 finding code 顺序；同 code 保持产生顺序。 */
export const ASK_PROPOSAL_FINDING_CODES = [
  'stale_answer',
  'unknown_fact',
  'stale_fact',
  'fact_pack_truncated',
  'missing_citation',
  'empty_claim',
  'missing_action',
] as const;

function askFinding(
  code: string,
  message: string,
  extra: Partial<Pick<AskProposalFinding, 'claimIndex' | 'citation' | 'commandIndex'>> = {},
  severity: AskProposalFinding['severity'] = 'blocking',
): AskProposalFinding {
  return {
    code,
    severity,
    message,
    claimIndex: extra.claimIndex ?? null,
    citation: extra.citation ?? null,
    commandIndex: extra.commandIndex ?? null,
  };
}

/** 稳定排序：已知 ask code 按固定顺序，其余（plan 规则）保持原相对顺序排在后面。 */
export function sortAskFindings(findings: readonly AskProposalFinding[]): AskProposalFinding[] {
  const rank = new Map<string, number>(
    ASK_PROPOSAL_FINDING_CODES.map((code, index) => [code, index]),
  );
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((left, right) => {
      const leftRank = rank.get(left.finding.code) ?? ASK_PROPOSAL_FINDING_CODES.length;
      const rightRank = rank.get(right.finding.code) ?? ASK_PROPOSAL_FINDING_CODES.length;
      return leftRank - rightRank || left.index - right.index;
    })
    .map((entry) => entry.finding);
}

function planFindingToAsk(finding: PlanCheckFinding): AskProposalFinding {
  return {
    code: finding.code,
    severity: finding.severity,
    message: finding.message,
    claimIndex: null,
    citation: null,
    commandIndex: finding.commandIndex,
  };
}

/**
 * 兼容旧调用者（MCP propose_answer 只传 draft）：缺失 baseRevision 时按当前
 * revision 补齐，再由 parseAnswerDraft 统一校验。CLI / Web 入口会先调用严格的
 * parseAnswerDraft，因此用户可见路径仍然必须显式携带 baseRevision。
 */
function fillLegacyBaseRevision(value: unknown, revision: number): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record['schemaVersion'] !== ANSWER_DRAFT_SCHEMA_VERSION) return value;
  if (record['baseRevision'] !== undefined) return value;
  return { ...record, baseRevision: revision };
}

/**
 * 把 answer-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构与上限由 parseAnswerDraft 校验；
 * - baseRevision 必须与当前 revision 一致，否则 stale_answer 阻断；
 * - claim 引用必须在同一 revision 重算的 ask 事实包里解析：
 *   不存在报 unknown_fact（阻断），基线已变化但事实仍在报 stale_fact（警告）；
 * - action 命令的领域规则由 buildRecordProposalCommand 里的 checkPlan + simulatePlan 复用；
 * - 只构造 record_proposal，不批准、不应用，也不直接执行 action 命令。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildAskProposalCommand(
  state: ProjectState,
  input: BuildAskProposalInput,
  context: CommandContext,
): BuildAskProposalResult {
  const proposalId = input.proposalId.trim();
  if (proposalId.length === 0) throw invalid('缺少提案 id：proposalId');
  const draft = parseAnswerDraft(fillLegacyBaseRevision(input.draft, state.project.revision));
  const generatedAt = input.generatedAt ?? state.project.updatedAt;
  const askContext = buildAskContext(state, draft.question, {
    generatedAt,
    ...(input.version === undefined ? {} : { version: input.version }),
  });
  const factIds = askFactIds(askContext);
  const citations = new Set(draft.claims.flatMap((claim) => claim.citations));
  const answerStale = draft.baseRevision !== askContext.revision;

  const findings: AskProposalFinding[] = [];
  if (answerStale) {
    findings.push(
      askFinding(
        'stale_answer',
        `回答基线 revision ${draft.baseRevision} 已过期：当前为 ${askContext.revision}，请重新生成回答`,
      ),
    );
  }
  if (askContext.budget.truncated) {
    findings.push(
      askFinding(
        'fact_pack_truncated',
        `事实包已截断：originalLength ${askContext.budget.originalLength} / keptLength ${askContext.budget.keptLength}（总量上限 ${askContext.budget.limit}）`,
        {},
        'warning',
      ),
    );
  }
  if (draft.claims.length === 0) {
    findings.push(askFinding('empty_claim', 'claims 不能为空：至少给出 1 条带引用的 claim'));
  }
  draft.claims.forEach((claim, claimIndex) => {
    if (claim.text.length === 0) {
      findings.push(
        askFinding('empty_claim', `claims[${claimIndex}].text 不能为空`, { claimIndex }),
      );
    }
    if (claim.citations.length === 0) {
      findings.push(
        askFinding('missing_citation', `claims[${claimIndex}] 至少需要 1 个引用`, {
          claimIndex,
        }),
      );
    }
    for (const citation of claim.citations) {
      if (factIds.has(citation)) {
        if (answerStale) {
          findings.push(
            askFinding(
              'stale_fact',
              `claims[${claimIndex}] 引用的事实可能已变化：${citation}（回答基线 ${draft.baseRevision} ≠ 当前 ${askContext.revision}）`,
              { claimIndex, citation },
              'warning',
            ),
          );
        }
        continue;
      }
      findings.push(
        askFinding(
          'unknown_fact',
          `claims[${claimIndex}] 引用了事实包里不存在的事实：${citation}`,
          { claimIndex, citation },
        ),
      );
    }
  });
  if (draft.action === undefined) {
    findings.push(askFinding('missing_action', 'action 缺失：ask propose 只接受可编译成提案的动作'));
  }

  const ordered = sortAskFindings(findings);
  const blocking = ordered.filter((entry) => entry.severity === 'blocking').length;
  const warning = ordered.length - blocking;
  const summary: AskProposalSummary = {
    proposalId,
    question: askContext.question,
    revision: state.project.revision,
    baseRevision: draft.baseRevision,
    factCount: factIds.size,
    claims: draft.claims.length,
    citations: citations.size,
    blocking,
    warning,
    findings: ordered,
  };
  if (blocking > 0 || draft.action === undefined) {
    return { ...summary, ok: false, planId: null, baselineRevision: null };
  }

  const baselineRevision = draft.action.expectedRevision ?? state.project.revision;
  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId: proposalId,
      reason: draft.action.reason,
      ...(draft.action.intent === undefined ? {} : { intent: draft.action.intent }),
      commands: draft.action.commands,
      expectedRevision: baselineRevision,
    },
    context,
  );
  if (!built.ok) {
    const planFindings = built.findings.map(planFindingToAsk);
    const merged = sortAskFindings([...ordered, ...planFindings]);
    const mergedBlocking = merged.filter((entry) => entry.severity === 'blocking').length;
    return {
      ...summary,
      ok: false,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      blocking: mergedBlocking,
      warning: merged.length - mergedBlocking,
      findings: merged,
    };
  }

  return {
    ...summary,
    ok: true,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    command: built.command,
    commands: built.command.commands,
    diff: built.diff,
  };
}
