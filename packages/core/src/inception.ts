/**
 * inception-draft/v1：把「一个版本要怎么定义」写成一份草案，编译成一条提案。
 *
 * 一份草案同时表达：
 * - 版本交付与预期（update_node / set_version_expectation）；
 * - 来源支撑的论证（record_requirement，sourceRefs 引用来源块、refs 引用事实索引）；
 * - 待回答问询（record_inquiry）；
 * - 版本树结构（内嵌 version-draft/v1，只编译 structure 阶段）。
 *
 * 分工：
 * - 本文件只做信封 / 字段 / 引用校验与固定顺序编译，不复制树规则：
 *   内嵌 draft 复用 parseVersionDraft / checkVersionDraft / compileVersionDraftStructure；
 * - 命令检查与预演复用 buildRecordProposalCommand（checkPlan / simulatePlan）；
 * - 只成案：不批准、不应用、不执行内嵌命令，最终仍由命令层的 record_proposal 把关。
 */
import type { Command } from './commands.js';
import {
  checkVersionDraft,
  compileVersionDraftStructure,
  parseVersionDraft,
  type VersionDraft,
  type VersionDraftGap,
} from './draft.js';
import { DRAFT_CONTEXT_RULES } from './draft-context.js';
import { DomainError } from './errors.js';
import { findExpectation } from './evolution.js';
import {
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  INQUIRY_SCOPES,
} from './inquiry.js';
import type { PlanCheckFinding } from './plan.js';
import {
  PROPOSAL_COMMAND_LIMIT,
  buildRecordProposalCommand,
  projectProposals,
} from './proposal.js';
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
import { createSystemContext, type CommandContext } from './runtime.js';
import {
  SOURCE_CONTEXT_SCHEMA_VERSION,
  buildSourceContext,
  sourceOf,
  type SourceContext,
} from './source.js';
import type {
  InquiryOptionInput,
  InquiryScope,
  ProjectState,
  ProposalDiffSummary,
  RequirementKind,
  VersionRecord,
} from './types.js';

/** 草案协议版本；固定值，未知版本直接拒绝。 */
export const INCEPTION_DRAFT_SCHEMA_VERSION = 'inception-draft/v1' as const;

/** 版本引用 / 来源引用 / 事实引用的文本上限。 */
const VERSION_REF_MAX_LENGTH = 200;
const CONTENT_LIMIT = 2000;
const REASON_LIMIT = 500;
const INTENT_LIMIT = 2000;

/** 单条论证最多引用几个来源块；与 source-draft/v1 同口径。 */
export const INCEPTION_SOURCE_REFS_LIMIT = 5;

/** 草案内论证 / 问询的条数上限：与提案内嵌命令上限一致。 */
export const INCEPTION_ENTRY_LIMIT = PROPOSAL_COMMAND_LIMIT;

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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
  return requiredText(record, key, field, limit);
}

function textArray(
  value: unknown,
  field: string,
  min: number,
  limit: number,
  textLimit = REQUIREMENT_REF_MAX_LENGTH,
): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  if (value.length < min) {
    throw invalid(`${field} 至少需要 ${min} 条：${value.length}`, {
      field,
      count: value.length,
      min,
    });
  }
  if (value.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 条：${value.length}`, {
      field,
      count: value.length,
      limit,
    });
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const text = typeof entry === 'string' ? entry.trim() : '';
    if (text.length === 0 || text.length > textLimit) {
      throw invalid(`${field}[${index}] 去空白后必须是 1–${textLimit} 字：${text.length}`, {
        field,
        index,
        length: text.length,
        limit: textLimit,
      });
    }
    if (seen.has(text)) {
      throw new DomainError('DUPLICATE', `${field} 在草案内重复：${text}`, {
        field,
        index,
        value: text,
      });
    }
    seen.add(text);
    result.push(text);
  }
  return result;
}

// ---------------------------------------------------------------------------
// 草案结构
// ---------------------------------------------------------------------------

/** 一条论证：字段与 record_requirement 同名同义；sourceRefs 只用于来源块引用。 */
export interface InceptionRequirementEntry {
  kind: RequirementKind;
  text: string;
  sourceRefs: string[];
  refs?: string[];
  falsify?: string;
  supersedes?: string[];
  reason?: string;
}

/** 一条问询：字段与 record_inquiry 同名同义；scope 缺省为 version。 */
export interface InceptionInquiryEntry {
  scope?: InquiryScope;
  scopeId?: string;
  question: string;
  options: InquiryOptionInput[];
  recommendationIndex?: number;
  blocking: boolean;
}

/** 草案信封；draft 是内嵌的 version-draft/v1（只编译结构阶段）。 */
export interface InceptionDraft {
  schemaVersion: typeof INCEPTION_DRAFT_SCHEMA_VERSION;
  version: string;
  baseRevision: number;
  reason: string;
  intent?: string;
  delivery?: string;
  expectation?: string;
  requirements: InceptionRequirementEntry[];
  inquiries: InceptionInquiryEntry[];
  draft?: VersionDraft;
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'version',
  'baseRevision',
  'reason',
  'intent',
  'delivery',
  'expectation',
  'requirements',
  'inquiries',
  'draft',
] as const;

const REQUIREMENT_FIELDS = [
  'kind',
  'text',
  'sourceRefs',
  'refs',
  'falsify',
  'supersedes',
  'reason',
] as const;

const INQUIRY_FIELDS = [
  'scope',
  'scopeId',
  'question',
  'options',
  'recommendationIndex',
  'blocking',
] as const;

function parseRequirement(value: unknown, index: number): InceptionRequirementEntry {
  const field = `requirements[${index}]`;
  const record = asRecord(value, field);
  assertFields(record, REQUIREMENT_FIELDS, field);
  const kind = record['kind'];
  if (!isRequirementKind(kind)) {
    throw invalid(
      `${field}.kind 非法：${String(kind)}（可选 ${REQUIREMENT_KINDS.join(' / ')}）`,
      { field: `${field}.kind`, kind },
    );
  }
  const text = requiredText(record, 'text', `${field}.text`, REQUIREMENT_TEXT_MAX_LENGTH);
  const sourceRefs = textArray(
    record['sourceRefs'],
    `${field}.sourceRefs`,
    0,
    INCEPTION_SOURCE_REFS_LIMIT,
  );
  const refs =
    record['refs'] === undefined
      ? undefined
      : textArray(record['refs'], `${field}.refs`, 0, REQUIREMENT_REFS_LIMIT);
  const mergedRefs = [...new Set([...sourceRefs, ...(refs ?? [])])];
  if (mergedRefs.length > REQUIREMENT_REFS_LIMIT) {
    throw invalid(
      `${field}.refs 与 sourceRefs 合并去重后不能超过 ${REQUIREMENT_REFS_LIMIT} 条：${mergedRefs.length}`,
      { field: `${field}.refs`, count: mergedRefs.length, limit: REQUIREMENT_REFS_LIMIT },
    );
  }
  const falsify = optionalText(record, 'falsify', `${field}.falsify`, REQUIREMENT_FALSIFY_MAX_LENGTH);
  if (kind === 'assumption' && falsify === undefined) {
    throw invalid(`${field}.falsify：assumption 必须给出可证伪条件`, {
      field: `${field}.falsify`,
      kind,
    });
  }
  const supersedes =
    record['supersedes'] === undefined
      ? undefined
      : textArray(
          record['supersedes'],
          `${field}.supersedes`,
          0,
          REQUIREMENT_SUPERSEDES_LIMIT,
        );
  const reason = optionalText(record, 'reason', `${field}.reason`, REQUIREMENT_REASON_MAX_LENGTH);
  return {
    kind,
    text,
    sourceRefs,
    ...(refs === undefined ? {} : { refs }),
    ...(falsify === undefined ? {} : { falsify }),
    ...(supersedes === undefined ? {} : { supersedes }),
    ...(reason === undefined ? {} : { reason }),
  };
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
    const record = asRecord(entry, itemField);
    assertFields(record, ['label', 'tradeoff'], itemField);
    const label = requiredText(record, 'label', `${itemField}.label`, INQUIRY_OPTION_LABEL_MAX_LENGTH);
    if (seen.has(label)) {
      throw new DomainError('DUPLICATE', `${field} 选项重复：${label}`, {
        field,
        index,
        label,
      });
    }
    seen.add(label);
    const tradeoff = optionalText(
      record,
      'tradeoff',
      `${itemField}.tradeoff`,
      INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
    );
    return { label, ...(tradeoff === undefined ? {} : { tradeoff }) };
  });
}

function parseInquiry(value: unknown, index: number): InceptionInquiryEntry {
  const field = `inquiries[${index}]`;
  const record = asRecord(value, field);
  assertFields(record, INQUIRY_FIELDS, field);
  const scopeValue = record['scope'];
  if (scopeValue !== undefined && !INQUIRY_SCOPES.includes(scopeValue as InquiryScope)) {
    throw invalid(
      `${field}.scope 非法：${String(scopeValue)}（可选 ${INQUIRY_SCOPES.join(' / ')}）`,
      { field: `${field}.scope`, scope: scopeValue },
    );
  }
  const scope = scopeValue as InquiryScope | undefined;
  const scopeId = optionalText(record, 'scopeId', `${field}.scopeId`, VERSION_REF_MAX_LENGTH);
  if (scope === 'project' && scopeId !== undefined) {
    throw invalid(`${field}：project 范围不接受 scopeId`, { field, scopeId });
  }
  const question = requiredText(
    record,
    'question',
    `${field}.question`,
    INQUIRY_QUESTION_MAX_LENGTH,
  );
  const options = parseInquiryOptions(record['options'], `${field}.options`);
  const rawIndex = record['recommendationIndex'];
  let recommendationIndex: number | undefined;
  if (rawIndex !== undefined) {
    if (
      typeof rawIndex !== 'number' ||
      !Number.isInteger(rawIndex) ||
      rawIndex < 0 ||
      rawIndex >= options.length
    ) {
      throw invalid(
        `${field}.recommendationIndex 必须是 0..${options.length - 1} 的整数：${String(rawIndex)}`,
        { field: `${field}.recommendationIndex`, value: rawIndex },
      );
    }
    recommendationIndex = rawIndex;
  }
  const blocking = record['blocking'];
  if (blocking !== undefined && typeof blocking !== 'boolean') {
    throw invalid(`${field}.blocking 必须是布尔值`, { field: `${field}.blocking`, blocking });
  }
  return {
    ...(scope === undefined ? {} : { scope }),
    ...(scopeId === undefined ? {} : { scopeId }),
    question,
    options,
    ...(recommendationIndex === undefined ? {} : { recommendationIndex }),
    blocking: blocking ?? false,
  };
}

/**
 * 解析 inception-draft/v1 的结构。
 *
 * 只做白名单字段 / 类型 / 长度 / 数组上限校验；版本、基线与引用命中由
 * compileInceptionProposal 对照当前状态校验。未知 schemaVersion 直接拒绝，不猜。
 */
export function parseInceptionDraft(value: unknown): InceptionDraft {
  const record = asRecord(value, '草案');
  assertFields(record, DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== INCEPTION_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${INCEPTION_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion', value: schemaVersion },
    );
  }
  const version = requiredText(record, 'version', 'version', VERSION_REF_MAX_LENGTH);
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
  const reason = requiredText(record, 'reason', 'reason', REASON_LIMIT);
  const intent = optionalText(record, 'intent', 'intent', INTENT_LIMIT);
  const delivery = optionalText(record, 'delivery', 'delivery', CONTENT_LIMIT);
  const expectation = optionalText(record, 'expectation', 'expectation', CONTENT_LIMIT);

  const rawRequirements = record['requirements'];
  if (rawRequirements !== undefined && !Array.isArray(rawRequirements)) {
    throw invalid('requirements 必须是数组', { field: 'requirements' });
  }
  if (Array.isArray(rawRequirements) && rawRequirements.length > INCEPTION_ENTRY_LIMIT) {
    throw invalid(
      `requirements 不能超过 ${INCEPTION_ENTRY_LIMIT} 条：${rawRequirements.length}`,
      { field: 'requirements', count: rawRequirements.length, limit: INCEPTION_ENTRY_LIMIT },
    );
  }
  const requirements = (rawRequirements ?? []).map(parseRequirement);

  const rawInquiries = record['inquiries'];
  if (rawInquiries !== undefined && !Array.isArray(rawInquiries)) {
    throw invalid('inquiries 必须是数组', { field: 'inquiries' });
  }
  if (Array.isArray(rawInquiries) && rawInquiries.length > INCEPTION_ENTRY_LIMIT) {
    throw invalid(
      `inquiries 不能超过 ${INCEPTION_ENTRY_LIMIT} 条：${rawInquiries.length}`,
      { field: 'inquiries', count: rawInquiries.length, limit: INCEPTION_ENTRY_LIMIT },
    );
  }
  const inquiries = (rawInquiries ?? []).map(parseInquiry);

  const draft =
    record['draft'] === undefined ? undefined : parseVersionDraft(record['draft']);

  return {
    schemaVersion: INCEPTION_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision: rawBaseRevision,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(delivery === undefined ? {} : { delivery }),
    ...(expectation === undefined ? {} : { expectation }),
    requirements,
    inquiries,
    ...(draft === undefined ? {} : { draft }),
  };
}

// ---------------------------------------------------------------------------
// 编译：固定顺序 → 一条 record_proposal
// ---------------------------------------------------------------------------

/** 编译选项：提案身份与基线由调用方提供，草案只描述内容。 */
export interface CompileInceptionProposalOptions {
  /** 提案 id；缺省时拒绝（CLI 生成 proposal:<uuid>）。 */
  proposalId?: string;
  /** 提案 planId；缺省由 proposalId 派生，始终与草案结构落地 planId 分离。 */
  planId?: string;
  /** 覆盖草案 reason。 */
  reason?: string;
  /** 覆盖草案 intent。 */
  intent?: string;
  /** 额外的基线断言；与草案 baseRevision 一样必须等于当前 revision。 */
  expectedRevision?: number;
  /** 预演上下文；缺省使用核心默认 agent 上下文。 */
  context?: CommandContext;
}

/** finding 来源：草案级校验或命令层预演。 */
export type InceptionProposalFindingSource = 'draft' | 'plan';

/** 统一 finding：code / severity / message + 定位（命令序号或草案实体）。 */
export interface InceptionProposalFinding {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  source: InceptionProposalFindingSource;
  /** 0 开始的命令下标；草案级问题为 null。 */
  commandIndex: number | null;
  /** 草案 key / 引用；无法定位时为 null。 */
  entityKey: string | null;
  entityId: string | null;
}

export interface InceptionProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  versionId: string;
  commandCount: number;
  commands: Command[];
  blocking: number;
  warning: number;
  findings: InceptionProposalFinding[];
  /** 内嵌 draft 含接线内容（父事项 / 系统 / 依赖 / 目标挂载）：本次只编译结构阶段。 */
  wiringDeferred: boolean;
  /** 固定顺序的下一步提示。 */
  nextSteps: string[];
}

export type CompileInceptionProposalResult =
  | (InceptionProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      diff: ProposalDiffSummary;
    })
  | (InceptionProposalSummary & { ok: false });

/** 结果类型别名，便于调用方按领域名引用。 */
export type InceptionProposalResult = CompileInceptionProposalResult;

function resolveVersion(state: ProjectState, ref: string): VersionRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw invalid('版本引用不能为空', { field: 'version' });
  }
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, { versionId: target });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((a, b) => compareText(a.id, b.id));
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { version: target });
  }
  return matches[0]!;
}

function proposalPlanId(proposalId: string): string {
  // 与 draft:<draftId>:structure 等落地 planId 保持分离，避免待批提案被当成已应用阶段。
  return proposalId.startsWith('proposal:') ? proposalId : `proposal:${proposalId}`;
}

function findingOfGap(entry: VersionDraftGap): InceptionProposalFinding {
  return {
    code: entry.code,
    severity: entry.severity,
    message: entry.message,
    source: 'draft',
    commandIndex: null,
    entityKey: entry.entityKey,
    entityId: null,
  };
}

function findingOfPlan(entry: PlanCheckFinding): InceptionProposalFinding {
  return {
    code: entry.code,
    severity: entry.severity,
    message: entry.message,
    source: 'plan',
    commandIndex: entry.commandIndex,
    entityKey: null,
    entityId: entry.entityId,
  };
}

function sortFindings(
  findings: readonly InceptionProposalFinding[],
): InceptionProposalFinding[] {
  return findings
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      const severity =
        (left.entry.severity === 'blocking' ? 0 : 1) -
        (right.entry.severity === 'blocking' ? 0 : 1);
      if (severity !== 0) return severity;
      // 有命令定位的按命令序号；草案级 finding 保持产生顺序。
      const a = left.entry.commandIndex;
      const b = right.entry.commandIndex;
      if (a !== null && b !== null && a !== b) return a - b;
      if (a !== null && b === null) return -1;
      if (a === null && b !== null) return 1;
      return left.index - right.index;
    })
    .map(({ entry }) => entry);
}

function countBySeverity(findings: readonly InceptionProposalFinding[]): {
  blocking: number;
  warning: number;
} {
  const blocking = findings.filter((entry) => entry.severity === 'blocking').length;
  return { blocking, warning: findings.length - blocking };
}

/** 内嵌 draft 是否声明了只有 wiring 阶段才落地的内容。 */
function hasWiringContent(draft: VersionDraft): boolean {
  return (
    draft.goals.some((goal) => goal.items.length > 0) ||
    draft.items.some(
      (item) =>
        item.parent !== null || item.system !== null || item.dependsOn.length > 0,
    )
  );
}

function uniqueRefs(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * 把 inception-draft/v1 编译成一条提案（record_proposal），只成案，不落地。
 *
 * 固定顺序：
 * 1. 版本交付 update_node；
 * 2. 版本预期 set_version_expectation；
 * 3. record_requirement（sourceRefs 与 refs 合并去重）；
 * 4. record_inquiry；
 * 5. 内嵌 draft 的 structure 阶段命令。
 *
 * 校验顺序：解析 → 版本解析 → 基线 → 引用命中 → 内嵌 draft 缺口 → 条数 → 命令预演。
 * 基线过期抛 VERSION_CONFLICT；未知版本 / 来源块 / 事实引用直接报错，不猜。
 * 纯函数：不修改 state、不写事件。
 */
export function compileInceptionProposal(
  state: ProjectState,
  value: unknown,
  options: CompileInceptionProposalOptions = {},
): CompileInceptionProposalResult {
  const draft = parseInceptionDraft(value);
  const version = resolveVersion(state, draft.version);

  if (draft.baseRevision !== state.project.revision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${state.project.revision}，请重新读取草案基线`,
      {
        baseRevision: draft.baseRevision,
        currentRevision: state.project.revision,
        versionId: version.id,
      },
    );
  }
  if (options.expectedRevision !== undefined && options.expectedRevision !== state.project.revision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `调用方基线 revision ${options.expectedRevision} 与当前 revision ${state.project.revision} 不一致`,
      {
        expectedRevision: options.expectedRevision,
        currentRevision: state.project.revision,
        versionId: version.id,
      },
    );
  }

  const proposalId = options.proposalId?.trim() ?? '';
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：options.proposalId');
  }
  const planId = options.planId?.trim() || proposalPlanId(proposalId);
  if (planId.length === 0) {
    throw invalid('提案 planId 不能为空', { field: 'planId' });
  }

  // 事实索引与来源块都来自同一 source-context/v1；提高上限避免截断造成假阴性。
  const sourceContext = buildSourceContext(state, version.id, {
    generatedAt: state.project.updatedAt,
    limit: Math.max(1, state.events.length + 1),
  });
  const chunkRefs = new Set<string>();
  for (const source of sourceContext.sources) {
    for (const chunk of source.chunks) chunkRefs.add(chunk.ref);
  }
  const factRefs = new Set(sourceContext.facts.map((fact) => fact.ref));

  draft.requirements.forEach((entry, index) => {
    for (const ref of entry.sourceRefs) {
      if (chunkRefs.has(ref)) continue;
      throw invalid(
        `requirements[${index}].sourceRefs 未命中来源块：${ref}（先 source add，或改用 source:<id>:cN）`,
        { field: `requirements[${index}].sourceRefs`, index, ref },
      );
    }
    for (const ref of entry.refs ?? []) {
      if (factRefs.has(ref)) continue;
      throw invalid(
        `requirements[${index}].refs 未命中当前事实索引 facts[].ref：${ref}`,
        { field: `requirements[${index}].refs`, index, ref },
      );
    }
  });

  // 内嵌 draft：复用 version-draft/v1 的解析与缺口规则，只做结构阶段。
  let embedded: VersionDraft | null = draft.draft ?? null;
  let delivery = draft.delivery;
  let expectation = draft.expectation;
  if (embedded !== null) {
    const embeddedVersion = resolveVersion(state, embedded.version);
    if (embeddedVersion.id !== version.id) {
      throw invalid(
        `内嵌 draft 的目标版本与草案不一致：${embedded.version} ≠ ${draft.version}（${version.id}）`,
        { field: 'draft.version', draftVersion: embedded.version, version: draft.version },
      );
    }
    if (embedded.delivery !== null) {
      if (delivery !== undefined && delivery !== embedded.delivery) {
        throw invalid('delivery 同时在草案与内嵌 draft 中给出且不一致', {
          field: 'delivery',
          envelope: delivery,
          draft: embedded.delivery,
        });
      }
      delivery = delivery ?? embedded.delivery;
    }
    if (embedded.expectation !== null) {
      if (expectation !== undefined && expectation !== embedded.expectation) {
        throw invalid('expectation 同时在草案与内嵌 draft 中给出且不一致', {
          field: 'expectation',
          envelope: expectation,
          draft: embedded.expectation,
        });
      }
      expectation = expectation ?? embedded.expectation;
    }
    // 信封拥有交付 / 预期；结构阶段不再重复生成这两条命令。
    embedded = {
      ...embedded,
      version: version.id,
      delivery: null,
      expectation: null,
    };
  }

  const draftGaps: InceptionProposalFinding[] = [];
  if (embedded !== null) {
    // 用有效交付 / 预期做缺口检查，避免把信封已提供的内容误报成缺失；
    // 条数上限由本函数统一检查，这里不重复报告两阶段上限。
    const checkDraft: VersionDraft = {
      ...embedded,
      delivery: delivery ?? null,
      expectation: expectation ?? null,
    };
    for (const gap of checkVersionDraft(state, checkDraft)) {
      if (gap.code === 'too_many_structure_commands' || gap.code === 'too_many_wiring_commands') {
        continue;
      }
      draftGaps.push(findingOfGap(gap));
    }
  }
  const initialFindings = sortFindings(draftGaps);
  const initialCounts = countBySeverity(initialFindings);
  const wiringDeferred = embedded !== null && hasWiringContent(embedded);
  const nextSteps: string[] = [];
  if (wiringDeferred) {
    nextSteps.push(
      '草案含接线内容（父事项 / 系统归属 / 依赖 / 目标挂载）：本次只编译结构阶段；' +
        '提案应用后用 rdhub draft propose <version-draft 文件> --phase wiring 继续',
    );
  }

  const baseSummary = (): InceptionProposalSummary => ({
    proposalId,
    planId,
    baselineRevision: draft.baseRevision,
    versionId: version.id,
    commandCount: 0,
    commands: [],
    blocking: initialCounts.blocking,
    warning: initialCounts.warning,
    findings: initialFindings,
    wiringDeferred,
    nextSteps,
  });

  if (initialCounts.blocking > 0) {
    return { ok: false, ...baseSummary() };
  }

  const commands: Command[] = [];
  if (delivery !== undefined && version.description !== delivery) {
    commands.push({ type: 'update_node', nodeId: version.id, patch: { goal: delivery } });
  }
  if (expectation !== undefined) {
    const current = findExpectation(state, 'version', version.id)?.current ?? null;
    if (current !== expectation) {
      commands.push({
        type: 'set_version_expectation',
        versionId: version.id,
        expectation,
        reason: options.reason?.trim() || draft.reason,
      });
    }
  }
  for (const entry of draft.requirements) {
    const refs = uniqueRefs([...entry.sourceRefs, ...(entry.refs ?? [])]);
    commands.push({
      type: 'record_requirement',
      versionId: version.id,
      kind: entry.kind,
      text: entry.text,
      ...(refs.length === 0 ? {} : { refs }),
      ...(entry.falsify === undefined ? {} : { falsify: entry.falsify }),
      ...(entry.supersedes === undefined ? {} : { supersedes: entry.supersedes }),
      ...(entry.reason === undefined ? {} : { reason: entry.reason }),
    });
  }
  for (const [index, entry] of draft.inquiries.entries()) {
    const scope = entry.scope ?? 'version';
    const scopeId =
      scope === 'project'
        ? undefined
        : (entry.scopeId ?? (scope === 'version' ? version.id : undefined));
    if (scope !== 'project' && scopeId === undefined) {
      throw invalid(`inquiries[${index}]：${scope} 范围必须指定 scopeId`, {
        field: `inquiries[${index}].scopeId`,
        scope,
      });
    }
    commands.push({
      type: 'record_inquiry',
      scope,
      ...(scopeId === undefined ? {} : { scopeId }),
      question: entry.question,
      options: entry.options.map((option) => ({ ...option })),
      ...(entry.recommendationIndex === undefined
        ? {}
        : { recommendationIndex: entry.recommendationIndex }),
      blocking: entry.blocking,
    });
  }
  if (embedded !== null) {
    commands.push(...compileVersionDraftStructure(state, embedded));
  }

  const limitFindings: InceptionProposalFinding[] = [];
  // 唯一 id 由提案投影判定；命令层 assertProposalDraft 仍会把关，这里提前给出同一结论。
  if (projectProposals(state).some((record) => record.proposalId === proposalId)) {
    limitFindings.push({
      code: 'duplicate_proposal_id',
      severity: 'blocking',
      message: `提案 id 已存在：${proposalId}；请换一个 id，不会覆盖或重复记录`,
      source: 'draft',
      commandIndex: null,
      entityKey: 'proposalId',
      entityId: proposalId,
    });
  }
  if (commands.length === 0) {
    limitFindings.push({
      code: 'empty_plan',
      severity: 'blocking',
      message: '草案没有可成案的命令：版本交付 / 预期 / 论证 / 问询 / 结构都已是最新或不含内容',
      source: 'draft',
      commandIndex: null,
      entityKey: null,
      entityId: version.id,
    });
  } else if (commands.length > PROPOSAL_COMMAND_LIMIT) {
    limitFindings.push({
      code: 'too_many_commands',
      severity: 'blocking',
      message:
        `草案共 ${commands.length} 条命令，超过提案上限 ${PROPOSAL_COMMAND_LIMIT} 条：` +
        '请按阶段拆分（版本交付 / 预期 / 论证 / 问询一份，draft 结构阶段（structure）一份；' +
        '接线阶段（wiring）用 rdhub draft propose <文件> --phase wiring）；本次不生成提案',
      source: 'draft',
      commandIndex: null,
      entityKey: null,
      entityId: version.id,
    });
  }

  if (limitFindings.length > 0) {
    const findings = sortFindings([...initialFindings, ...limitFindings]);
    const counts = countBySeverity(findings);
    return {
      ok: false,
      ...baseSummary(),
      commandCount: commands.length,
      commands,
      blocking: counts.blocking,
      warning: counts.warning,
      findings,
    };
  }

  const reason = options.reason?.trim() || draft.reason;
  const intent = options.intent?.trim() || draft.intent;
  const context =
    options.context ??
    createSystemContext({ actor: { id: 'inception-propose', type: 'agent' } });
  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason,
      ...(intent === undefined ? {} : { intent }),
      commands,
      expectedRevision: draft.baseRevision,
    },
    context,
  );

  const findings = sortFindings([
    ...initialFindings,
    ...built.findings.map(findingOfPlan),
  ]);
  const counts = countBySeverity(findings);
  const summary: InceptionProposalSummary = {
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: version.id,
    commandCount: commands.length,
    commands,
    blocking: counts.blocking,
    warning: counts.warning,
    findings,
    wiringDeferred,
    nextSteps,
  };
  if (!built.ok) {
    return { ok: false, ...summary };
  }
  return {
    ok: true,
    ...summary,
    command: built.command,
    diff: built.diff,
  };
}

// ---------------------------------------------------------------------------
// 骨架导出与检查：同一份草案，先看会生成什么，再决定是否成案
// ---------------------------------------------------------------------------

export interface ExportInceptionDraftOptions {
  /** 只保留这一条来源：生成一条带来源块引用的占位论证。 */
  source?: string;
}

/**
 * 导出一份可直接填写的 inception-draft/v1 骨架。
 *
 * 只读：version 统一解析成 id，baseRevision 取当前 revision，数组默认为空。
 * --source 时只放一条占位论证：sourceRefs 填该来源的真实分块引用，text 以
 * `TODO:` 开头，保证未填写前 check 会明确报占位而不是悄悄通过。
 */
export function exportInceptionDraft(
  state: ProjectState,
  versionRef: string,
  options: ExportInceptionDraftOptions = {},
): InceptionDraft {
  const version = resolveVersion(state, versionRef);
  const requirements: InceptionRequirementEntry[] = [];
  if (options.source !== undefined) {
    if (options.source.trim().length === 0) {
      throw invalid('source 不能为空：来源 id / source:<id> / 唯一标题', { field: 'source' });
    }
    const source = sourceOf(state, options.source);
    requirements.push({
      kind: 'evidence',
      text: `TODO: 填写来源「${source.title}」支撑的论证`,
      sourceRefs: source.chunks
        .slice(0, INCEPTION_SOURCE_REFS_LIMIT)
        .map((chunk) => chunk.ref),
    });
  }
  return inceptionSkeletonOf(version.id, state.project.revision, requirements);
}

/** 检查选项与编译选项同一口径：不新增第二套基线 / 提案身份。 */
export type CheckInceptionDraftOptions = CompileInceptionProposalOptions;

/**
 * 一次检查的全部结论：findings 与 compileInceptionProposal 完全同源。
 * ok=false 时命令仍然列出（可能是超限的那一批），但不构造提案。
 */
export interface InceptionDraftCheck {
  ok: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number | null;
  currentRevision: number;
  versionId: string | null;
  commandCount: number;
  /** 提案内嵌命令上限（PROPOSAL_COMMAND_LIMIT）。 */
  commandLimit: number;
  /** 上限余量：max(0, commandLimit - commandCount)。 */
  remaining: number;
  commands: Command[];
  blocking: number;
  warning: number;
  findings: InceptionProposalFinding[];
  wiringDeferred: boolean;
  nextSteps: string[];
  /** 预演成功时的最终 diff 摘要；有 blocking 时为 undefined。 */
  diff?: ProposalDiffSummary;
}

/** check 未显式给提案 id 时的占位：不落库，只为复用同一条编译 / 预演路径。 */
const INCEPTION_CHECK_PROPOSAL_ID = 'proposal:inception-check';

function findingOfError(error: DomainError): InceptionProposalFinding {
  const field = error.details['field'];
  const entityId =
    typeof error.details['versionId'] === 'string'
      ? error.details['versionId']
      : typeof error.details['proposalId'] === 'string'
        ? error.details['proposalId']
        : typeof error.details['sourceId'] === 'string'
          ? error.details['sourceId']
          : null;
  return {
    code: error.code.toLowerCase(),
    severity: 'blocking',
    message: error.message,
    source: 'draft',
    commandIndex: null,
    entityKey: typeof field === 'string' ? field : null,
    entityId,
  };
}

function failedInceptionCheck(
  state: ProjectState,
  error: DomainError,
  proposalId: string,
): InceptionDraftCheck {
  const versionId = error.details['versionId'];
  const baselineRevision = error.details['baseRevision'];
  return {
    ok: false,
    proposalId,
    planId: proposalId,
    baselineRevision: typeof baselineRevision === 'number' ? baselineRevision : null,
    currentRevision: state.project.revision,
    versionId: typeof versionId === 'string' ? versionId : null,
    commandCount: 0,
    commandLimit: PROPOSAL_COMMAND_LIMIT,
    remaining: PROPOSAL_COMMAND_LIMIT,
    commands: [],
    blocking: 1,
    warning: 0,
    findings: [findingOfError(error)],
    wiringDeferred: false,
    nextSteps: [],
  };
}

/**
 * 只读检查一份 inception-draft/v1：结构 / 字段 / 引用 / 基线 / 内嵌版本草案，
 * 再对编译出的每条命令跑 checkPlan / simulatePlan，汇总成 findings。
 *
 * 与 compileInceptionProposal 共用同一个编译入口：能成案时 findings、命令数、
 * diff 与提案完全一致；不能成案时把 DomainError 收敛成一条 blocking finding
 * （code 为错误码小写），不落库、不抛可预期错误。
 */
export function checkInceptionDraft(
  state: ProjectState,
  value: unknown,
  options: CheckInceptionDraftOptions = {},
): InceptionDraftCheck {
  const proposalId = options.proposalId?.trim() || INCEPTION_CHECK_PROPOSAL_ID;
  try {
    const compiled = compileInceptionProposal(state, value, { ...options, proposalId });
    return {
      ok: compiled.ok,
      proposalId: compiled.proposalId,
      planId: compiled.planId,
      baselineRevision: compiled.baselineRevision,
      currentRevision: state.project.revision,
      versionId: compiled.versionId,
      commandCount: compiled.commandCount,
      commandLimit: PROPOSAL_COMMAND_LIMIT,
      remaining: Math.max(0, PROPOSAL_COMMAND_LIMIT - compiled.commandCount),
      commands: compiled.commands,
      blocking: compiled.blocking,
      warning: compiled.warning,
      findings: compiled.findings,
      wiringDeferred: compiled.wiringDeferred,
      nextSteps: compiled.nextSteps,
      ...(compiled.ok ? { diff: compiled.diff } : {}),
    };
  } catch (error) {
    // 只有领域拒绝收敛成 finding；实现缺陷继续抛出。
    if (!(error instanceof DomainError)) throw error;
    return failedInceptionCheck(state, error, proposalId);
  }
}

// ---------------------------------------------------------------------------
// inception-context/v1：写草案前的同一份只读输入
// ---------------------------------------------------------------------------

/** 起始上下文的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const INCEPTION_CONTEXT_SCHEMA_VERSION = 'inception-context/v1' as const;

/**
 * 在 draft-context 规则之外补充的来源 / 承诺规则。
 * 只描述输入怎么读，不新增领域规则，也不替代 compileInceptionProposal 的校验。
 */
export const INCEPTION_CONTEXT_SOURCE_RULES: readonly string[] = [
  '论证先引用来源：sourceRefs 只能命中 sources[].chunks[].ref；refs 只能命中 facts[].ref；未知引用直接拒绝，不猜。',
  '版本承诺与预期以 clauses[] / version 为准：不要凭记忆改写；确需调整时在草案 delivery / expectation 明确写出并说明原因。',
  '未答问询先回答或写进草案 inquiries；未决问题不能当成已定事实。',
  '截断是显式的：truncation 里 truncated=true 的节只看到 total 的一部分；先提高 --limit 再下结论。',
  '从 skeleton 开始：只填这一版真实的内容；空内容或未填引用会在 inception propose 时被拒绝并说明缺什么。',
];

/** 起始上下文规则：复用 draft-context 的同一份约定，再补来源与承诺规则。 */
export const INCEPTION_CONTEXT_RULES: readonly string[] = [
  ...DRAFT_CONTEXT_RULES,
  ...INCEPTION_CONTEXT_SOURCE_RULES,
];

/** 起始草案最终可能编译出的命令类型白名单；不新增命令。 */
export const INCEPTION_DRAFT_COMMANDS = [
  'update_node',
  'set_version_expectation',
  'record_requirement',
  'record_inquiry',
  'create_goal',
  'create_node',
] as const;

export type InceptionDraftCommandType = (typeof INCEPTION_DRAFT_COMMANDS)[number];

/** 起始草案合同：字段上限 / 命令白名单 / 固定顺序 / 边界。 */
export interface InceptionDraftContract {
  schemaVersion: typeof INCEPTION_DRAFT_SCHEMA_VERSION;
  /** 嵌入字段遵循的上下文协议；不复制它的实现。 */
  embeddedSourceContext: typeof SOURCE_CONTEXT_SCHEMA_VERSION;
  commands: readonly InceptionDraftCommandType[];
  /** 固定编译顺序；同一草案内不重排。 */
  order: readonly string[];
  limits: {
    version: number;
    reason: number;
    intent: number;
    delivery: number;
    expectation: number;
    entries: number;
    commands: number;
    requirementText: number;
    requirementSourceRefs: number;
    requirementRefs: number;
    requirementFalsify: number;
    requirementSupersedes: number;
    requirementReason: number;
    inquiryQuestion: number;
    inquiryOptions: number;
    inquiryOptionLabel: number;
    inquiryOptionTradeoff: number;
  };
  referenceSource: 'sources[].chunks[].ref';
  factSource: 'facts[].ref';
  envelope: string;
  requirement: string;
  inquiry: string;
  structure: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 固定边界声明：上下文只是输入，不是生成器。 */
export const INCEPTION_CONTEXT_BOUNDARY_STATEMENT =
  '上下文是输入，不是生成器：只读投影 source-context/v1，给出规则、骨架与草案合同；不自动生成草案，也不调用 LLM。' as const;

export interface InceptionContextBoundary {
  readOnly: true;
  writes: readonly [];
  statement: typeof INCEPTION_CONTEXT_BOUNDARY_STATEMENT;
  generator: false;
  llm: false;
  clock: string;
  source: string;
  draft: string;
  apply: string;
}

/**
 * inception-context/v1 固定输出。
 *
 * 来源 / 分块 / 承诺子句 / 目标与事项 / 现有论证 / 未答问询 / facts / 计数 /
 * 截断 / 提示逐字段嵌入 source-context/v1，本协议不重算这些规则。
 */
export interface InceptionContext {
  schemaVersion: typeof INCEPTION_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  /** 生成上下文时的项目 revision；上下文本身不推进它。 */
  baseRevision: number;
  /** 嵌入字段的协议版本；以下字段与该版本的 buildSourceContext 输出同口径。 */
  sourceContextSchemaVersion: typeof SOURCE_CONTEXT_SCHEMA_VERSION;
  version: SourceContext['version'];
  sources: SourceContext['sources'];
  clauses: SourceContext['clauses'];
  goals: SourceContext['goals'];
  items: SourceContext['items'];
  requirements: SourceContext['requirements'];
  inquiries: SourceContext['inquiries'];
  facts: SourceContext['facts'];
  counts: SourceContext['counts'];
  truncation: SourceContext['truncation'];
  hints: SourceContext['hints'];
  rules: readonly string[];
  /** 合法空 inception-draft/v1：信封 + 空数组，供 Agent 直接填写。 */
  skeleton: InceptionDraft;
  draftContract: InceptionDraftContract;
  boundary: InceptionContextBoundary;
}

export interface BuildInceptionContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 沿用 source-context 的每节上限；必须是正整数。 */
  limit?: number;
  /** 只保留这一条来源及其 source fact；未知 / 重名来源直接报错。 */
  source?: string;
}

const INCEPTION_SKELETON_REASON = '（待填写）这一版要定义什么、为什么现在定义';

function inceptionSkeletonOf(
  versionId: string,
  baseRevision: number,
  requirements: InceptionRequirementEntry[] = [],
): InceptionDraft {
  return {
    schemaVersion: INCEPTION_DRAFT_SCHEMA_VERSION,
    version: versionId,
    baseRevision,
    reason: INCEPTION_SKELETON_REASON,
    requirements,
    inquiries: [],
  };
}

function inceptionContextSourcesOf(
  state: ProjectState,
  context: SourceContext,
  sourceRef: string | undefined,
): { sources: SourceContext['sources']; facts: SourceContext['facts'] } {
  if (sourceRef === undefined) {
    return { sources: context.sources, facts: context.facts };
  }
  if (sourceRef.trim().length === 0) {
    throw invalid('source 不能为空：来源 id / source:<id> / 唯一标题', { field: 'source' });
  }
  const focus = sourceOf(state, sourceRef);
  const sources = context.sources.filter((entry) => entry.sourceId === focus.sourceId);
  if (sources.length === 0) {
    throw invalid(
      `来源不在上下文上限内：${focus.sourceId}（提高 --limit 后重试，不静默当空）`,
      {
        field: 'source',
        sourceId: focus.sourceId,
        limit: context.truncation.sources.limit,
      },
    );
  }
  return {
    sources,
    // 只收紧来源与来源 fact；其余事实（子句 / 目标 / 事项 / 论证 / 问询）原样保留。
    facts: context.facts.filter(
      (fact) => fact.kind !== 'source' || fact.id === focus.sourceId,
    ),
  };
}

function inceptionDraftContractOf(): InceptionDraftContract {
  return {
    schemaVersion: INCEPTION_DRAFT_SCHEMA_VERSION,
    embeddedSourceContext: SOURCE_CONTEXT_SCHEMA_VERSION,
    commands: [...INCEPTION_DRAFT_COMMANDS],
    order: [
      'delivery: update_node',
      'expectation: set_version_expectation',
      'requirements: record_requirement[]',
      'inquiries: record_inquiry[]',
      'structure: create_goal[] → create_node[]',
    ],
    limits: {
      version: VERSION_REF_MAX_LENGTH,
      reason: REASON_LIMIT,
      intent: INTENT_LIMIT,
      delivery: CONTENT_LIMIT,
      expectation: CONTENT_LIMIT,
      entries: INCEPTION_ENTRY_LIMIT,
      commands: PROPOSAL_COMMAND_LIMIT,
      requirementText: REQUIREMENT_TEXT_MAX_LENGTH,
      requirementSourceRefs: INCEPTION_SOURCE_REFS_LIMIT,
      requirementRefs: REQUIREMENT_REFS_LIMIT,
      requirementFalsify: REQUIREMENT_FALSIFY_MAX_LENGTH,
      requirementSupersedes: REQUIREMENT_SUPERSEDES_LIMIT,
      requirementReason: REQUIREMENT_REASON_MAX_LENGTH,
      inquiryQuestion: INQUIRY_QUESTION_MAX_LENGTH,
      inquiryOptions: INQUIRY_OPTION_LIMIT,
      inquiryOptionLabel: INQUIRY_OPTION_LABEL_MAX_LENGTH,
      inquiryOptionTradeoff: INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
    },
    referenceSource: 'sources[].chunks[].ref',
    factSource: 'facts[].ref',
    envelope:
      '信封：schemaVersion / version / baseRevision / reason / intent? / delivery? / expectation? / requirements[] / inquiries[] / draft?；未知字段直接拒绝。',
    requirement:
      'requirements[]：kind / text / sourceRefs[] / refs? / falsify? / supersedes? / reason?；sourceRefs 命中来源块，refs 命中 facts[].ref；assumption 必须写 falsify。',
    inquiry:
      'inquiries[]：scope? / scopeId? / question / options[1–N] / recommendationIndex? / blocking?；project 范围不接受 scopeId。',
    structure:
      'draft 是 version-draft/v1：复用 parseVersionDraft / checkVersionDraft；这里只编译结构阶段，接线内容留给后续阶段。',
    check:
      'rdhub inception propose --from <文件> --dry-run：解析、校验基线 / 引用并逐条命令预演，不落库。',
    propose:
      'rdhub inception propose --from <文件>：校验通过后只记录一条 record_proposal（plan.proposed），不批准、不应用。',
    approve: 'rdhub plan approve <提案 id>：只裁决，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案编译出的既有命令。',
    readBack: 'rdhub inception context <版本>：应用后重新读取上下文，确认缺口是否消失。',
  };
}

function inceptionBoundaryOf(): InceptionContextBoundary {
  return {
    readOnly: true,
    writes: [],
    statement: INCEPTION_CONTEXT_BOUNDARY_STATEMENT,
    generator: false,
    llm: false,
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    source:
      '来源 / 分块 / 承诺子句 / 目标与事项 / 现有论证 / 未答问询 / facts / 计数 / 截断逐字段嵌入 source-context/v1；不在这里重算筛选、承诺或树规则。',
    draft:
      'rules / skeleton / draftContract 只是写草案的输入：skeleton 是合法空信封；内容仍由 Agent 填写，并经 inception propose 校验。',
    apply:
      '不写 state、不产生事件、不改 revision；不批准、不应用、不执行任何命令，也不生成草案内容。',
  };
}

/**
 * 构建 inception-context/v1：AI 写开题草案前看到的同一份输入。
 *
 * 纯函数、只读：同一 state / versionRef / generatedAt / limit / source 输出完全一致。
 * 来源、承诺子句、目标与事项、论证、问询、facts 与截断直接嵌入
 * source-context/v1，不重算；未知版本 / 未知来源直接抛 DomainError。
 */
export function buildInceptionContext(
  state: ProjectState,
  versionRef: string,
  options: BuildInceptionContextOptions,
): InceptionContext {
  if (typeof options.generatedAt !== 'string' || options.generatedAt.trim().length === 0) {
    throw invalid('generatedAt 必须由调用方注入', { field: 'generatedAt' });
  }
  const embedded = buildSourceContext(state, versionRef, {
    generatedAt: options.generatedAt,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
  const { sources, facts } = inceptionContextSourcesOf(state, embedded, options.source);
  return {
    schemaVersion: INCEPTION_CONTEXT_SCHEMA_VERSION,
    generatedAt: embedded.generatedAt,
    projectId: embedded.projectId,
    baseRevision: embedded.baseRevision,
    sourceContextSchemaVersion: embedded.schemaVersion,
    version: embedded.version,
    sources,
    clauses: embedded.clauses,
    goals: embedded.goals,
    items: embedded.items,
    requirements: embedded.requirements,
    inquiries: embedded.inquiries,
    facts,
    counts: embedded.counts,
    truncation: embedded.truncation,
    hints: embedded.hints,
    rules: [...INCEPTION_CONTEXT_RULES],
    skeleton: inceptionSkeletonOf(embedded.version.id, embedded.baseRevision),
    draftContract: inceptionDraftContractOf(),
    boundary: inceptionBoundaryOf(),
  };
}
