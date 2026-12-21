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
import { createSystemContext, type CommandContext } from './runtime.js';
import { buildSourceContext } from './source.js';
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
