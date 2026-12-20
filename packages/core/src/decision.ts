/**
 * 决策协议 decision/v1：把人的裁决变成可记录、可执行、可读回的事实。
 *
 * 原则：
 * - 决策只来自 decision.recorded / decision.resolved 事件，不进入实体表；
 * - 选项内嵌可逆命令，由调用方把 resolve_decision 与选项命令作为同一原子批提交；
 * - resolve 只接受可逆命令；不可逆 / 受限选项只能转提案；
 * - Agent 只能记录决策，不能裁决；命令层与 plan 不可逆集合双重拦截；
 * - 投影只读、按 revision 倒序，同一 planId 下核验实际执行命令数（只读标记）。
 */
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import type { PlanCheckFinding } from './plan.js';
import {
  PROPOSAL_ID_LIMIT,
  buildRecordProposalCommand,
} from './proposal.js';
import { createSystemContext, type CommandContext } from './runtime.js';
import type {
  ActorType,
  DecisionOptionInput,
  DecisionOptionRecord,
  DecisionRecordedPayload,
  DecisionResolvedPayload,
  DecisionRevisitedPayload,
  DomainEvent,
  ProjectState,
  ProposalDiffSummary,
} from './types.js';

/** 决策投影协议版本；字段一旦发布就向后兼容，只能新增。 */
export const DECISION_SCHEMA_VERSION = 'decision/v1' as const;

/** 决策草案协议版本。 */
export const DECISION_DRAFT_SCHEMA_VERSION = 'decision-draft/v1' as const;

/** decision.recorded 事件类型；与 DomainEventType 保持一致。 */
export const DECISION_RECORDED_EVENT_TYPE = 'decision.recorded' as const;

/** decision.resolved 事件类型；与 DomainEventType 保持一致。 */
export const DECISION_RESOLVED_EVENT_TYPE = 'decision.resolved' as const;

/** decision.revisited 事件类型；与 DomainEventType 保持一致。 */
export const DECISION_REVISITED_EVENT_TYPE = 'decision.revisited' as const;

/** 单份决策的选项数上限（至少 1 条）。 */
export const DECISION_OPTION_LIMIT = 5;

/** 单个选项内嵌命令上限；允许 0 条（空操作选项只记录选择）。 */
export const DECISION_OPTION_COMMAND_LIMIT = 20;

/** 整份决策的内嵌命令上限；与提案 / 批量命令口径对齐。 */
export const DECISION_COMMAND_LIMIT = 49;

export const DECISION_ID_MAX_LENGTH = 128;
export const DECISION_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
export const DECISION_OPTION_KEY_MAX_LENGTH = 64;
export const DECISION_OPTION_KEY_PATTERN = /^[A-Za-z0-9._-]+$/;
export const DECISION_OPTION_LABEL_MAX_LENGTH = 200;
export const DECISION_OPTION_TRADEOFF_MAX_LENGTH = 500;
export const DECISION_TITLE_MAX_LENGTH = 200;
export const DECISION_QUESTION_MAX_LENGTH = 2000;
export const DECISION_REASON_MAX_LENGTH = 500;
export const DECISION_REF_MAX_LENGTH = 200;
export const DECISION_REFS_LIMIT = 20;
export const DECISION_SUPERSEDES_LIMIT = 10;
export const DECISION_REVISIT_WHEN_MAX_LENGTH = 500;

/**
 * 选项内嵌命令不能是决策 / 提案元命令：
 * 防止通过内嵌命令绕过单批原子边界或递归放大事件。
 */
export const DECISION_FORBIDDEN_NESTED_COMMANDS: ReadonlySet<Command['type']> = new Set([
  'record_decision',
  'resolve_decision',
  'revisit_decision',
  'record_proposal',
  'resolve_proposal',
]);

/**
 * resolve 不能直接执行的不可逆命令；与 plan.ts 的不可逆口径保持一致。
 * 涉及这些命令的选项只能转成提案，由人批准后应用。
 */
export const DECISION_IRREVERSIBLE_COMMANDS: ReadonlySet<Command['type']> = new Set([
  'complete_node',
  'cancel_node',
  'delete_node',
  'resolve_decision',
  'revisit_decision',
  'record_decision',
  'record_proposal',
  'resolve_proposal',
]);

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function duplicate(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('DUPLICATE', message, details);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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
  limit: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw invalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw invalid(`${field} 不能为空`, { field });
  }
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
  if (record[key] === undefined || record[key] === null) return undefined;
  return requiredText(record, key, field, limit);
}

function requiredId(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit: number,
  pattern: RegExp,
): string {
  const value = requiredText(record, key, field, limit);
  if (!pattern.test(value)) {
    throw invalid(`${field} 含非法字符：${value}`, { field, value });
  }
  return value;
}

function optionalTextArray(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit: number,
  textLimit: number,
): string[] {
  const value = record[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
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
      throw duplicate(`${field} 重复：${text}`, { field, index, value: text });
    }
    seen.add(text);
    result.push(text);
  }
  return result;
}

function requireCommands(value: unknown, field: string): Command[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  if (value.length > DECISION_OPTION_COMMAND_LIMIT) {
    throw invalid(`${field} 不能超过 ${DECISION_OPTION_COMMAND_LIMIT} 条：${value.length}`, {
      field,
      count: value.length,
      limit: DECISION_OPTION_COMMAND_LIMIT,
    });
  }
  return value.map((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalid(`${field}[${index}] 必须是命令对象`, { field, index });
    }
    const type = (entry as Record<string, unknown>)['type'];
    if (typeof type !== 'string' || type.length === 0) {
      throw invalid(`${field}[${index}] 缺少命令 type`, { field, index });
    }
    if (DECISION_FORBIDDEN_NESTED_COMMANDS.has(type as Command['type'])) {
      throw invalid(`${field}[${index}] 不允许内嵌元命令：${type}`, {
        field,
        index,
        type,
      });
    }
    return entry as Command;
  });
}

function parseOptions(
  value: unknown,
  field: string,
): { options: DecisionOptionRecord[]; totalCommands: number } {
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  if (value.length < 1 || value.length > DECISION_OPTION_LIMIT) {
    throw invalid(`${field} 必须是 1–${DECISION_OPTION_LIMIT} 条：${value.length}`, {
      field,
      count: value.length,
      limit: DECISION_OPTION_LIMIT,
    });
  }
  const keys = new Set<string>();
  const labels = new Set<string>();
  const options: DecisionOptionRecord[] = [];
  let totalCommands = 0;

  for (const [index, raw] of value.entries()) {
    const itemField = `${field}[${index}]`;
    const record = draftRecord(raw, itemField);
    assertDraftFields(record, ['key', 'label', 'tradeoff', 'commands'], itemField);
    const key = requiredId(
      record,
      'key',
      `${itemField}.key`,
      DECISION_OPTION_KEY_MAX_LENGTH,
      DECISION_OPTION_KEY_PATTERN,
    );
    if (keys.has(key)) {
      throw duplicate(`选项 key 重复：${key}`, { field: `${itemField}.key`, index, key });
    }
    keys.add(key);
    const label = requiredText(
      record,
      'label',
      `${itemField}.label`,
      DECISION_OPTION_LABEL_MAX_LENGTH,
    );
    if (labels.has(label)) {
      throw duplicate(`选项 label 重复：${label}`, {
        field: `${itemField}.label`,
        index,
        label,
      });
    }
    labels.add(label);
    const tradeoff = optionalText(
      record,
      'tradeoff',
      `${itemField}.tradeoff`,
      DECISION_OPTION_TRADEOFF_MAX_LENGTH,
    );
    const commands = requireCommands(record['commands'], `${itemField}.commands`);
    totalCommands += commands.length;
    if (totalCommands > DECISION_COMMAND_LIMIT) {
      throw invalid(
        `选项命令总数不能超过 ${DECISION_COMMAND_LIMIT} 条：${totalCommands}`,
        { field: `${itemField}.commands`, count: totalCommands, limit: DECISION_COMMAND_LIMIT },
      );
    }
    options.push({ key, label, tradeoff: tradeoff ?? null, commands });
  }
  return { options, totalCommands };
}

interface NormalizedDecisionFields {
  decisionId?: string;
  title: string | null;
  question: string | null;
  baseRevision?: number;
  reason: string;
  options: DecisionOptionRecord[];
  recommendation: string | null;
  refs: string[];
  supersedes: string[];
  revisitWhen: string | null;
}

function normalizeDecisionFields(
  record: Record<string, unknown>,
  field: string,
): NormalizedDecisionFields {
  const decisionId =
    record['decisionId'] === undefined || record['decisionId'] === null
      ? undefined
      : requiredId(
          record,
          'decisionId',
          `${field}.decisionId`,
          DECISION_ID_MAX_LENGTH,
          DECISION_ID_PATTERN,
        );

  let baseRevision: number | undefined;
  const rawBaseRevision = record['baseRevision'];
  if (rawBaseRevision !== undefined && rawBaseRevision !== null) {
    if (
      typeof rawBaseRevision !== 'number' ||
      !Number.isInteger(rawBaseRevision) ||
      rawBaseRevision < 0
    ) {
      throw invalid(`${field}.baseRevision 必须是非负整数`, {
        field: `${field}.baseRevision`,
        value: rawBaseRevision,
      });
    }
    baseRevision = rawBaseRevision;
  }

  const title = optionalText(record, 'title', `${field}.title`, DECISION_TITLE_MAX_LENGTH);
  const question = optionalText(
    record,
    'question',
    `${field}.question`,
    DECISION_QUESTION_MAX_LENGTH,
  );
  if (title === undefined && question === undefined) {
    throw invalid(`${field} 必须至少提供 title 或 question`, {
      field,
      title: record['title'],
      question: record['question'],
    });
  }

  const reason = requiredText(record, 'reason', `${field}.reason`, DECISION_REASON_MAX_LENGTH);
  const { options } = parseOptions(record['options'], `${field}.options`);
  const keys = new Set(options.map((option) => option.key));

  const recommendation = optionalText(
    record,
    'recommendation',
    `${field}.recommendation`,
    DECISION_OPTION_KEY_MAX_LENGTH,
  );
  if (recommendation !== undefined && !keys.has(recommendation)) {
    throw invalid(`${field}.recommendation 必须命中选项 key：${recommendation}`, {
      field: `${field}.recommendation`,
      recommendation,
      keys: [...keys],
    });
  }

  const refs = optionalTextArray(
    record,
    'refs',
    `${field}.refs`,
    DECISION_REFS_LIMIT,
    DECISION_REF_MAX_LENGTH,
  );
  const supersedes = optionalTextArray(
    record,
    'supersedes',
    `${field}.supersedes`,
    DECISION_SUPERSEDES_LIMIT,
    DECISION_REF_MAX_LENGTH,
  );
  const revisitWhen = optionalText(
    record,
    'revisitWhen',
    `${field}.revisitWhen`,
    DECISION_REVISIT_WHEN_MAX_LENGTH,
  );

  return {
    ...(decisionId === undefined ? {} : { decisionId }),
    title: title ?? null,
    question: question ?? null,
    ...(baseRevision === undefined ? {} : { baseRevision }),
    reason,
    options,
    recommendation: recommendation ?? null,
    refs,
    supersedes,
    revisitWhen: revisitWhen ?? null,
  };
}

/** decision-draft/v1：由 CLI / Agent 产出的可审查草案。 */
export interface DecisionDraft {
  schemaVersion: typeof DECISION_DRAFT_SCHEMA_VERSION;
  decisionId?: string;
  title?: string;
  question?: string;
  baseRevision?: number;
  reason: string;
  options: DecisionOptionRecord[];
  recommendation?: string;
  refs?: string[];
  supersedes?: string[];
  revisitWhen?: string;
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'decisionId',
  'title',
  'question',
  'baseRevision',
  'reason',
  'options',
  'recommendation',
  'refs',
  'supersedes',
  'revisitWhen',
] as const;

/**
 * 解析 decision-draft/v1 的结构。
 * 只做形状 / 类型 / 长度 / 唯一性 / 命令上限与 recommendation 命中校验；
 * supersedes 是否存在由命令层结合事件流校验。
 */
export function parseDecisionDraft(value: unknown): DecisionDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');
  if (record['schemaVersion'] !== DECISION_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${DECISION_DRAFT_SCHEMA_VERSION}：${String(record['schemaVersion'])}`,
      { field: 'schemaVersion' },
    );
  }
  const fields = normalizeDecisionFields(record, '草案');
  return {
    schemaVersion: DECISION_DRAFT_SCHEMA_VERSION,
    ...(fields.decisionId === undefined ? {} : { decisionId: fields.decisionId }),
    ...(fields.title === null ? {} : { title: fields.title }),
    ...(fields.question === null ? {} : { question: fields.question }),
    ...(fields.baseRevision === undefined ? {} : { baseRevision: fields.baseRevision }),
    reason: fields.reason,
    options: fields.options,
    ...(fields.recommendation === null ? {} : { recommendation: fields.recommendation }),
    ...(fields.refs.length === 0 ? {} : { refs: fields.refs }),
    ...(fields.supersedes.length === 0 ? {} : { supersedes: fields.supersedes }),
    ...(fields.revisitWhen === null ? {} : { revisitWhen: fields.revisitWhen }),
  };
}

export interface DecisionDraftInput {
  decisionId?: string;
  title?: string | null;
  question?: string | null;
  baseRevision?: number;
  reason: string;
  options: readonly DecisionOptionInput[];
  recommendation?: string | null;
  refs?: readonly string[];
  supersedes?: readonly string[];
  revisitWhen?: string | null;
}

export interface AssertDecisionDraftDefaults {
  decisionId: string;
  baseRevision: number;
}

/** 命令层唯一入口：校验结构、decisionId 唯一与 supersedes 引用，返回事件 payload。 */
export function assertDecisionDraft(
  input: DecisionDraftInput,
  events: readonly DomainEvent[],
  defaults: AssertDecisionDraftDefaults,
): DecisionRecordedPayload {
  const fields = normalizeDecisionFields(
    input as unknown as Record<string, unknown>,
    '决策',
  );
  const decisionId = requiredId(
    { decisionId: fields.decisionId ?? defaults.decisionId },
    'decisionId',
    '决策.decisionId',
    DECISION_ID_MAX_LENGTH,
    DECISION_ID_PATTERN,
  );
  const baseRevision = fields.baseRevision ?? defaults.baseRevision;
  if (!Number.isInteger(baseRevision) || baseRevision < 0) {
    throw invalid('决策.baseRevision 必须是非负整数', { baseRevision });
  }

  const existingIds = new Set<string>();
  for (const event of events) {
    if (event.type !== DECISION_RECORDED_EVENT_TYPE) continue;
    const id = event.payload['decisionId'];
    if (typeof id === 'string') existingIds.add(id);
  }
  if (existingIds.has(decisionId)) {
    throw duplicate(`决策 id 已存在：${decisionId}`, { decisionId });
  }
  for (const target of fields.supersedes) {
    if (target === decisionId) {
      throw invalid('决策不能 supersedes 自身', { decisionId });
    }
    if (!existingIds.has(target)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `supersedes 只能引用已存在的决策：${target}`,
        { decisionId, supersedes: target },
      );
    }
  }

  return {
    decisionId,
    title: fields.title,
    question: fields.question,
    baseRevision,
    reason: fields.reason,
    options: fields.options,
    recommendation: fields.recommendation,
    refs: fields.refs,
    supersedes: fields.supersedes,
    revisitWhen: fields.revisitWhen,
  };
}

/** 决策草案落成提案的输入；也接受直接传草案。 */
export interface DecisionProposalInput {
  draft: unknown;
  /** 草案未提供决策 id 时使用稳定派生 id；调用方可显式覆盖提案 id。 */
  proposalId?: string;
  planId?: string;
  intent?: string;
  expectedRevision?: number;
}

export interface DecisionProposalSummary {
  proposalId: string;
  planId: string;
  decisionId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildDecisionProposalResult =
  | (DecisionProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** record_proposal 内嵌的唯一命令：record_decision。 */
      decisionCommand: Extract<Command, { type: 'record_decision' }>;
      /** 与 decisionCommand 相同，便于与其它提案结果统一读取。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (DecisionProposalSummary & { ok: false });

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalValue(entry === undefined ? null : entry));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) ordered[key] = canonicalValue(entry);
    }
    return ordered;
  }
  return value;
}

function stableDigest(text: string): string {
  let left = 0x811c9dc5;
  let right = 0x9e3779b9;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    left = Math.imul(left ^ code, 0x01000193);
    right = Math.imul(
      right ^ (code + 0x9e3779b9 + (index << 6) + (index >>> 2)),
      0x85ebca6b,
    );
  }
  const hex = (value: number): string => (value >>> 0).toString(16).padStart(8, '0');
  return `${hex(left)}${hex(right)}`;
}

/**
 * 把 decision-draft/v1 落成一条 record_proposal（内嵌 record_decision）。
 *
 * - 结构与上限由 parseDecisionDraft 校验；
 * - decisionId / baseRevision / supersedes 等由 assertDecisionDraft 复用命令层规则；
 * - record_decision 的领域校验与 diff 摘要由 buildRecordProposalCommand 的命令层预演完成；
 * - proposalId / planId / 缺省 decisionId 均由草案内容稳定派生，可重试且不会随机漂移；
 * - 只成案，不批准、不应用；不可逆选项可以保留在草案里，生成时绝不自动推荐。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function decisionProposalCommand(
  state: ProjectState,
  input: DecisionProposalInput,
  context?: CommandContext,
): BuildDecisionProposalResult;
export function decisionProposalCommand(
  state: ProjectState,
  draft: DecisionDraft | unknown,
  context?: CommandContext,
): BuildDecisionProposalResult;
export function decisionProposalCommand(
  state: ProjectState,
  input: unknown,
  context?: CommandContext,
): BuildDecisionProposalResult {
  const wrapper: DecisionProposalInput =
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    'draft' in (input as Record<string, unknown>)
      ? (input as DecisionProposalInput)
      : { draft: input };
  const draft = parseDecisionDraft(wrapper.draft);
  const baseRevision = draft.baseRevision ?? wrapper.expectedRevision ?? state.project.revision;
  const canonical = canonicalValue({
    schemaVersion: draft.schemaVersion,
    decisionId: draft.decisionId ?? null,
    title: draft.title ?? null,
    question: draft.question ?? null,
    baseRevision,
    reason: draft.reason,
    options: draft.options,
    recommendation: draft.recommendation ?? null,
    refs: draft.refs ?? [],
    supersedes: draft.supersedes ?? [],
    revisitWhen: draft.revisitWhen ?? null,
  });
  const digest = stableDigest(JSON.stringify(canonical));
  const decisionId = draft.decisionId ?? `decision:${digest}`;

  const explicitProposalId = wrapper.proposalId?.trim();
  const proposalCandidate =
    explicitProposalId && explicitProposalId.length > 0
      ? explicitProposalId
      : draft.decisionId === undefined
        ? `proposal:decision:${digest}`
        : `proposal:${draft.decisionId}`;
  const proposalId =
    proposalCandidate.length <= PROPOSAL_ID_LIMIT
      ? proposalCandidate
      : `proposal:decision:${stableDigest(proposalCandidate)}`;
  const planId = wrapper.planId?.trim() || proposalId;

  const payload = assertDecisionDraft(
    {
      decisionId,
      ...(draft.title === undefined ? {} : { title: draft.title }),
      ...(draft.question === undefined ? {} : { question: draft.question }),
      baseRevision,
      reason: draft.reason,
      options: draft.options.map((option) => ({
        key: option.key,
        label: option.label,
        ...(option.tradeoff === null ? {} : { tradeoff: option.tradeoff }),
        commands: option.commands,
      })),
      ...(draft.recommendation === undefined ? {} : { recommendation: draft.recommendation }),
      ...(draft.refs === undefined ? {} : { refs: draft.refs }),
      ...(draft.supersedes === undefined ? {} : { supersedes: draft.supersedes }),
      ...(draft.revisitWhen === undefined ? {} : { revisitWhen: draft.revisitWhen }),
    },
    state.events,
    { decisionId, baseRevision },
  );

  const decisionCommand: Extract<Command, { type: 'record_decision' }> = {
    type: 'record_decision',
    decisionId: payload.decisionId,
    ...(payload.title === null ? {} : { title: payload.title }),
    ...(payload.question === null ? {} : { question: payload.question }),
    baseRevision: payload.baseRevision,
    reason: payload.reason,
    options: payload.options.map((option) => ({
      key: option.key,
      label: option.label,
      ...(option.tradeoff === null ? {} : { tradeoff: option.tradeoff }),
      commands: option.commands,
    })),
    ...(payload.recommendation === null ? {} : { recommendation: payload.recommendation }),
    refs: payload.refs,
    ...(payload.supersedes.length === 0 ? {} : { supersedes: payload.supersedes }),
    ...(payload.revisitWhen === null ? {} : { revisitWhen: payload.revisitWhen }),
  };

  const effectiveContext =
    context ??
    createSystemContext({
      actor: { id: 'decision-propose', type: 'agent' },
    });
  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: payload.reason,
      ...(wrapper.intent === undefined ? {} : { intent: wrapper.intent }),
      commands: [decisionCommand],
      expectedRevision: baseRevision,
    },
    effectiveContext,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        decisionId: payload.decisionId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      decisionId: payload.decisionId,
      baselineRevision: built.baselineRevision,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    decisionId: payload.decisionId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    decisionCommand,
    commands: [decisionCommand],
    diff: built.diff,
  };
}

export interface DecisionResolutionInput {
  decisionId: string;
  optionKey: string;
  reason: string;
}

export interface DecisionResolutionResult {
  payload: DecisionResolvedPayload;
  commands: Command[];
  decision: DecisionRecord;
  option: DecisionOptionRecord;
}

/**
 * resolve 命令层的唯一校验入口：
 * - Agent 一律拒绝；
 * - 决策必须仍为 open，所选选项必须存在；
 * - 所选选项内嵌命令必须全部可逆且不是受限元命令，否则提示转提案。
 */
export function assertDecisionResolution(
  state: ProjectState,
  input: DecisionResolutionInput,
  actorType: ActorType,
): DecisionResolutionResult {
  if (actorType === 'agent') {
    throw new DomainError(
      'APPROVAL_REQUIRED',
      'Agent 不能裁决决策：resolve_decision 只能由人执行（Agent 只能记录决策或转提案）',
      { actorType, hint: '请由人裁决；Agent 可记录决策或把命令转成提案' },
    );
  }
  const record = input as unknown as Record<string, unknown>;
  const decisionId = requiredId(
    record,
    'decisionId',
    'resolve_decision.decisionId',
    DECISION_ID_MAX_LENGTH,
    DECISION_ID_PATTERN,
  );
  const optionKey = requiredId(
    record,
    'optionKey',
    'resolve_decision.optionKey',
    DECISION_OPTION_KEY_MAX_LENGTH,
    DECISION_OPTION_KEY_PATTERN,
  );
  const reason = requiredText(
    record,
    'reason',
    'resolve_decision.reason',
    DECISION_REASON_MAX_LENGTH,
  );

  const decision = findDecision(state, decisionId);
  if (decision.resolution !== null || decision.status === 'resolved') {
    throw new DomainError(
      'INVALID_TRANSITION',
      `决策已裁决，不能重复 resolve：${decisionId}`,
      {
        decisionId,
        status: decision.status,
        resolvedRevision: decision.resolution?.projectRevision ?? null,
      },
    );
  }
  if (decision.status === 'superseded' || decision.supersededBy !== null) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `决策已被取代，不能 resolve：${decisionId}（被 ${decision.supersededBy ?? '未知决策'} 取代）`,
      { decisionId, status: decision.status, supersededBy: decision.supersededBy },
    );
  }
  if (decision.status !== 'open') {
    throw new DomainError('INVALID_TRANSITION', `决策当前状态不可裁决：${decision.status}`, {
      decisionId,
      status: decision.status,
    });
  }

  const option = decision.options.find((entry) => entry.key === optionKey);
  if (option === undefined) {
    throw invalid(`决策选项不存在：${decisionId} · ${optionKey}`, {
      decisionId,
      optionKey,
      options: decision.options.map((entry) => entry.key),
    });
  }

  for (const command of option.commands) {
    if (DECISION_IRREVERSIBLE_COMMANDS.has(command.type)) {
      throw new DomainError(
        'APPROVAL_REQUIRED',
        `所选选项 ${option.key} 含不可逆或受限命令 ${command.type}，不能直接 resolve；` +
          '请将该选项转成提案（record_proposal），批准后再应用',
        {
          decisionId,
          optionKey,
          commandType: command.type,
          hint: '请转提案：record_proposal → 人批准 → 应用',
        },
      );
    }
  }

  return {
    payload: {
      decisionId: decision.decisionId,
      optionKey: option.key,
      optionLabel: option.label,
      reason,
      optionCommandCount: option.commands.length,
    },
    commands: [...option.commands],
    decision,
    option,
  };
}

export interface DecisionRevisitInput {
  decisionId: string;
  reason: string;
}

export interface DecisionRevisitResult {
  payload: DecisionRevisitedPayload;
  decision: DecisionRecord;
}

/**
 * revisit 命令层的唯一校验入口：
 * - 决策必须存在；
 * - 已被取代的决策不能回访（回访不重开、不取代、不改变状态）；
 * - 原因必填，只追加 decision.revisited 事件。
 */
export function assertDecisionRevisit(
  state: ProjectState,
  input: DecisionRevisitInput,
): DecisionRevisitResult {
  const record = input as unknown as Record<string, unknown>;
  const decisionId = requiredId(
    record,
    'decisionId',
    'revisit_decision.decisionId',
    DECISION_ID_MAX_LENGTH,
    DECISION_ID_PATTERN,
  );
  const reason = requiredText(
    record,
    'reason',
    'revisit_decision.reason',
    DECISION_REASON_MAX_LENGTH,
  );
  const decision = findDecision(state, decisionId);
  if (decision.status === 'superseded' || decision.supersededBy !== null) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `决策已被取代，不能回访：${decisionId}（被 ${decision.supersededBy ?? '未知决策'} 取代）`,
      { decisionId, status: decision.status, supersededBy: decision.supersededBy },
    );
  }
  return {
    payload: { decisionId: decision.decisionId, reason },
    decision,
  };
}

// ---------------------------------------------------------------------------
// decision/v1：只读投影
// ---------------------------------------------------------------------------

export type DecisionStatus = 'open' | 'resolved' | 'superseded';

export interface DecisionResolution {
  optionKey: string;
  optionLabel: string;
  reason: string;
  eventId: string;
  projectRevision: number;
  resolvedAt: string;
  actorId: string;
  actorType: ActorType;
  /** 同一原子批次的 planId；无法取得时为 null。 */
  planId: string | null;
  /** 所选选项声明的命令数。 */
  commandCount: number;
  /** 同一 planId 下裁决事件之后实际出现的命令批次数；无 planId 时为 null。 */
  executedCommandCount: number | null;
  /** 实际执行数与选项声明数是否一致；无 planId 时为 null（只读标记，不是门禁）。 */
  commandCountMatches: boolean | null;
}

/** 一次已记录的回访：只追加事实，不改变决定状态或裁决。 */
export interface DecisionRevisit {
  reason: string;
  eventId: string;
  projectRevision: number;
  revisitedAt: string;
  actorId: string;
  actorType: ActorType;
}

/**
 * 回访候选：已裁决、带 revisitWhen、且在其后确有项目事件。
 *
 * 只看已记录事件的先后与数量，不判断回访条件的语义；
 * 已有回访时，起点为最近一次回访（之后又有新事件才重新进入候选）。
 */
export interface DecisionRevisitCandidate {
  revisitWhen: string;
  /** 计数起点 revision：最近一次回访，否则为裁决事件。 */
  sinceRevision: number;
  /** 起点之后的项目事件数（严格大于 0 才成为候选）。 */
  eventCount: number;
}

export interface DecisionRecord extends DecisionRecordedPayload {
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
  status: DecisionStatus;
  resolution: DecisionResolution | null;
  supersededBy: string | null;
  /** 该决定的回访事件，按 revision / eventId 升序。 */
  revisits: DecisionRevisit[];
  /** 最近一次回访；没有时为 null。 */
  lastRevisit: DecisionRevisit | null;
  /** 回访候选；不满足条件时为 null。 */
  revisitCandidate: DecisionRevisitCandidate | null;
}

export interface DecisionCounts {
  total: number;
  open: number;
  resolved: number;
  superseded: number;
}

export interface DecisionProjection {
  schemaVersion: typeof DECISION_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  counts: DecisionCounts;
  decisions: DecisionRecord[];
}

export interface BuildDecisionOptions {
  /** 由调用方注入；缺省使用 project.updatedAt，同一 revision 输出稳定。 */
  generatedAt?: string;
}

function eventInvalid(event: DomainEvent, message: string): DomainError {
  return new DomainError(
    'INVARIANT_VIOLATION',
    `${event.type} 事件 ${event.eventId} 的 ${message}`,
    { eventId: event.eventId, projectRevision: event.projectRevision },
  );
}

function planIdOfEvent(event: DomainEvent): string | null {
  const meta = event.payload['plan'];
  if (meta === null || meta === undefined) return null;
  if (typeof meta !== 'object' || Array.isArray(meta)) return null;
  const id = (meta as Record<string, unknown>)['id'];
  return typeof id === 'string' && id.length > 0 ? id : null;
}

interface DraftDecision extends DecisionRecord {
  resolution: DecisionResolution | null;
  supersededBy: string | null;
}

interface ParsedResolved {
  payload: DecisionResolvedPayload;
  planId: string | null;
}

function parsedRecordedPayload(event: DomainEvent): DecisionRecordedPayload {
  try {
    const fields = normalizeDecisionFields(event.payload, 'payload');
    const decisionId = requiredId(
      { decisionId: fields.decisionId },
      'decisionId',
      'payload.decisionId',
      DECISION_ID_MAX_LENGTH,
      DECISION_ID_PATTERN,
    );
    if (fields.baseRevision === undefined) {
      throw invalid('payload.baseRevision 不能为空', { field: 'baseRevision' });
    }
    return {
      decisionId,
      title: fields.title,
      question: fields.question,
      baseRevision: fields.baseRevision,
      reason: fields.reason,
      options: fields.options,
      recommendation: fields.recommendation,
      refs: fields.refs,
      supersedes: fields.supersedes,
      revisitWhen: fields.revisitWhen,
    };
  } catch (error) {
    if (error instanceof DomainError) throw eventInvalid(event, error.message);
    throw error;
  }
}

function parsedResolvedPayload(event: DomainEvent): ParsedResolved {
  try {
    const payload = event.payload;
    const decisionId = requiredId(
      payload,
      'decisionId',
      'payload.decisionId',
      DECISION_ID_MAX_LENGTH,
      DECISION_ID_PATTERN,
    );
    const optionKey = requiredId(
      payload,
      'optionKey',
      'payload.optionKey',
      DECISION_OPTION_KEY_MAX_LENGTH,
      DECISION_OPTION_KEY_PATTERN,
    );
    const optionLabel = requiredText(
      payload,
      'optionLabel',
      'payload.optionLabel',
      DECISION_OPTION_LABEL_MAX_LENGTH,
    );
    const reason = requiredText(
      payload,
      'reason',
      'payload.reason',
      DECISION_REASON_MAX_LENGTH,
    );
    const rawCount = payload['optionCommandCount'];
    if (
      typeof rawCount !== 'number' ||
      !Number.isInteger(rawCount) ||
      rawCount < 0 ||
      rawCount > DECISION_COMMAND_LIMIT
    ) {
      throw invalid('payload.optionCommandCount 必须是非负整数且不超过上限', {
        field: 'optionCommandCount',
        value: rawCount,
      });
    }
    return {
      payload: {
        decisionId,
        optionKey,
        optionLabel,
        reason,
        optionCommandCount: rawCount,
      },
      planId: planIdOfEvent(event),
    };
  } catch (error) {
    if (error instanceof DomainError) throw eventInvalid(event, error.message);
    throw error;
  }
}

function parsedRevisitedPayload(event: DomainEvent): DecisionRevisitedPayload {
  try {
    const payload = event.payload;
    const decisionId = requiredId(
      payload,
      'decisionId',
      'payload.decisionId',
      DECISION_ID_MAX_LENGTH,
      DECISION_ID_PATTERN,
    );
    const reason = requiredText(
      payload,
      'reason',
      'payload.reason',
      DECISION_REASON_MAX_LENGTH,
    );
    return { decisionId, reason };
  } catch (error) {
    if (error instanceof DomainError) throw eventInvalid(event, error.message);
    throw error;
  }
}

function eventAfter(a: DomainEvent, revision: number, eventId: string): boolean {
  if (a.projectRevision !== revision) return a.projectRevision > revision;
  return a.eventId > eventId;
}

function executedCommandCount(
  events: readonly DomainEvent[],
  resolution: DecisionResolution,
): number | null {
  if (resolution.planId === null) return null;
  const revisions = new Set<number>();
  for (const event of events) {
    if (event.projectRevision <= resolution.projectRevision) continue;
    if (planIdOfEvent(event) !== resolution.planId) continue;
    revisions.add(event.projectRevision);
  }
  return revisions.size;
}

/**
 * 扫描事件流得到决策列表，按 revision 倒序、同一 revision 内按 decisionId 升序。
 * 坏 payload 直接 fail fast；不修改 state、不改 revision。
 */
export function projectDecisions(state: ProjectState): DecisionRecord[] {
  const drafts: DraftDecision[] = [];
  const byId = new Map<string, DraftDecision>();

  for (const event of state.events) {
    if (event.type === DECISION_RECORDED_EVENT_TYPE) {
      const payload = parsedRecordedPayload(event);
      if (byId.has(payload.decisionId)) {
        throw new DomainError('DUPLICATE', `决策 id 在事件流中重复：${payload.decisionId}`, {
          decisionId: payload.decisionId,
          eventId: event.eventId,
          projectRevision: event.projectRevision,
        });
      }
      const draft: DraftDecision = {
        ...payload,
        projectId: event.projectId,
        eventId: event.eventId,
        projectRevision: event.projectRevision,
        recordedAt: event.occurredAt,
        actorId: event.actorId,
        actorType: event.actorType,
        status: 'open',
        resolution: null,
        supersededBy: null,
        revisits: [],
        lastRevisit: null,
        revisitCandidate: null,
      };
      drafts.push(draft);
      byId.set(payload.decisionId, draft);
      continue;
    }
    if (event.type === DECISION_REVISITED_EVENT_TYPE) {
      const payload = parsedRevisitedPayload(event);
      const draft = byId.get(payload.decisionId);
      if (draft === undefined) {
        throw eventInvalid(event, `回访引用了不存在的决策：${payload.decisionId}`);
      }
      draft.revisits.push({
        reason: payload.reason,
        eventId: event.eventId,
        projectRevision: event.projectRevision,
        revisitedAt: event.occurredAt,
        actorId: event.actorId,
        actorType: event.actorType,
      });
      continue;
    }
    if (event.type !== DECISION_RESOLVED_EVENT_TYPE) continue;
    const parsed = parsedResolvedPayload(event);
    const draft = byId.get(parsed.payload.decisionId);
    if (draft === undefined) {
      throw eventInvalid(event, `引用了不存在的决策：${parsed.payload.decisionId}`);
    }
    if (draft.resolution !== null) {
      throw eventInvalid(event, `决策已有裁决事件，不能重复裁决：${parsed.payload.decisionId}`);
    }
    const option = draft.options.find((entry) => entry.key === parsed.payload.optionKey);
    if (option === undefined) {
      throw eventInvalid(
        event,
        `裁决引用了不存在的选项：${parsed.payload.optionKey}`,
      );
    }
    if (option.label !== parsed.payload.optionLabel) {
      throw eventInvalid(
        event,
        `裁决选项标签与记录不一致：${parsed.payload.optionLabel} ≠ ${option.label}`,
      );
    }
    if (option.commands.length !== parsed.payload.optionCommandCount) {
      throw eventInvalid(
        event,
        `裁决选项命令数与记录不一致：${parsed.payload.optionCommandCount} ≠ ${option.commands.length}`,
      );
    }
    draft.resolution = {
      optionKey: parsed.payload.optionKey,
      optionLabel: parsed.payload.optionLabel,
      reason: parsed.payload.reason,
      eventId: event.eventId,
      projectRevision: event.projectRevision,
      resolvedAt: event.occurredAt,
      actorId: event.actorId,
      actorType: event.actorType,
      planId: parsed.planId,
      commandCount: parsed.payload.optionCommandCount,
      executedCommandCount: null,
      commandCountMatches: null,
    };
  }

  for (const draft of drafts) {
    for (const target of draft.supersedes) {
      if (target === draft.decisionId) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          `决策 supersedes 自身：${draft.decisionId}`,
          { decisionId: draft.decisionId },
        );
      }
      const superseded = byId.get(target);
      if (superseded === undefined) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          `决策 supersedes 引用了不存在的决策：${target}`,
          { decisionId: draft.decisionId, supersedes: target },
        );
      }
      superseded.supersededBy = draft.decisionId;
    }
  }

  const records = drafts.map((draft) => {
    let resolution = draft.resolution;
    if (resolution !== null) {
      const executed = executedCommandCount(state.events, resolution);
      resolution = {
        ...resolution,
        executedCommandCount: executed,
        commandCountMatches: executed === null ? null : executed === resolution.commandCount,
      };
    }
    const status: DecisionStatus =
      draft.supersededBy !== null
        ? 'superseded'
        : resolution !== null
          ? 'resolved'
          : 'open';
    const revisits = [...draft.revisits].sort(
      (left, right) =>
        left.projectRevision - right.projectRevision || left.eventId.localeCompare(right.eventId),
    );
    const lastRevisit = revisits.at(-1) ?? null;
    let revisitCandidate: DecisionRevisitCandidate | null = null;
    if (status === 'resolved' && resolution !== null && draft.revisitWhen !== null) {
      const anchorRevision = lastRevisit?.projectRevision ?? resolution.projectRevision;
      const anchorEventId = lastRevisit?.eventId ?? resolution.eventId;
      let eventCount = 0;
      for (const event of state.events) {
        if (event.projectId !== state.project.id) continue;
        if (!eventAfter(event, anchorRevision, anchorEventId)) continue;
        eventCount += 1;
      }
      if (eventCount > 0) {
        revisitCandidate = {
          revisitWhen: draft.revisitWhen,
          sinceRevision: anchorRevision,
          eventCount,
        };
      }
    }
    return { ...draft, status, resolution, revisits, lastRevisit, revisitCandidate };
  });

  return records.sort(
    (left, right) =>
      right.projectRevision - left.projectRevision ||
      compareText(left.decisionId, right.decisionId),
  );
}

/** decision/v1 固定输出：计数与列表都来自同一事件投影。 */
export function buildDecisions(
  state: ProjectState,
  options: BuildDecisionOptions = {},
): DecisionProjection {
  const decisions = projectDecisions(state);
  const counts: DecisionCounts = {
    total: decisions.length,
    open: 0,
    resolved: 0,
    superseded: 0,
  };
  for (const decision of decisions) counts[decision.status] += 1;
  return {
    schemaVersion: DECISION_SCHEMA_VERSION,
    generatedAt: options.generatedAt ?? state.project.updatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    counts,
    decisions,
  };
}

/** 按 decisionId 查找决策；找不到 / 空引用都 fail fast。 */
export function findDecision(state: ProjectState, ref: string): DecisionRecord {
  const target = typeof ref === 'string' ? ref.trim() : '';
  if (target.length === 0) {
    throw invalid('决策引用不能为空', {});
  }
  const matches = projectDecisions(state).filter(
    (decision) => decision.decisionId === target || decision.decisionId === ref,
  );
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `决策不存在：${target}`, { decisionId: target });
  }
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `决策引用不唯一：${target}`, {
      decisionId: target,
      candidates: matches.map((decision) => decision.decisionId),
    });
  }
  return matches[0]!;
}
