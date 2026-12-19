import type { Command } from './commands.js';
import { normalizeDelegationGrants } from './delegation.js';
import { DomainError } from './errors.js';
import { checkPlan, simulatePlan, type PlanCheckFinding } from './plan.js';
import type { CommandContext } from './runtime.js';
import type {
  DomainEvent,
  ProjectState,
  ProposalCheckFindingSummary,
  ProposalCheckSummary,
  ProposalDelegatedBy,
  ProposalDiffSummary,
  ProposalPayload,
  ProposalRecord,
  ProposalResolution,
  ProposalResolutionDecision,
  ProposalStatus,
} from './types.js';

/**
 * 提案：把一份待批准的计划记录成领域事实。
 *
 * 原则：
 * - 只通过 record_proposal 命令写入，事件类型固定为 plan.proposed；
 * - 完整命令存入事件 payload，事件大小由 PROPOSAL_COMMAND_LIMIT 兜住；
 * - 读取一律走 projectProposals 投影，前端 / CLI 不各自排序或解析事件；
 * - 校验在这里收口，命令层只负责调用，不复制规则。
 */

/** 提案内嵌命令上限：比批量命令的 50 少 1，避免「提案 + 应用」叠加放大事件。 */
export const PROPOSAL_COMMAND_LIMIT = 49;

/** proposalId / planId 的长度上限，与 schema 的 planId 保持同一量级。 */
export const PROPOSAL_ID_LIMIT = 128;

/** 提案意图的长度上限；旧事件没有该字段，读取时投影为 null。 */
const PROPOSAL_INTENT_LIMIT = 2000;

/**
 * Agent 写入门禁的固定不可逆命令清单。
 * 与 plan.ts 的 irreversible_command 审查保持同一口径；只覆盖这三类命令，
 * 不是完整权限系统，不能据此宣称 Agent 一定安全。
 */
export const IRREVERSIBLE_COMMAND_TYPES: ReadonlySet<Command['type']> = new Set([
  'complete_node',
  'cancel_node',
  'delete_node',
]);

/** 从任意命令列表中筛出不可逆命令；保持原有顺序。 */
export function irreversibleCommandsOf(commands: readonly Command[]): Command[] {
  return commands.filter((command) => IRREVERSIBLE_COMMAND_TYPES.has(command.type));
}

export interface ProposalDraftInput {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  reason: string;
  /** 这组命令要解决什么；可选，去空白后 1–2000 字。 */
  intent?: string | null;
  commands: readonly Command[];
  check: ProposalCheckSummary;
  diff: ProposalDiffSummary;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function requireText(
  value: unknown,
  field: string,
  limit = PROPOSAL_ID_LIMIT,
): string {
  if (typeof value !== 'string') {
    throw invalid(`提案字段 ${field} 必须是字符串`, { field });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw invalid(`提案字段 ${field} 不能为空`, { field });
  }
  if (trimmed.length > limit) {
    throw invalid(`提案字段 ${field} 不能超过 ${limit} 字`, { field, length: trimmed.length });
  }
  return trimmed;
}

/**
 * 可选意图：缺失 / null 视为未提供（旧事件兼容）；提供则必须是去空白后
 * 1–2000 字的字符串，空串不算「未提供」，直接拒绝。
 */
function requireIntent(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw invalid('提案字段 intent 必须是字符串', { field: 'intent' });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw invalid('提案字段 intent 不能为空', { field: 'intent' });
  }
  if (trimmed.length > PROPOSAL_INTENT_LIMIT) {
    throw invalid(`提案字段 intent 不能超过 ${PROPOSAL_INTENT_LIMIT} 字`, {
      field: 'intent',
      length: trimmed.length,
    });
  }
  return trimmed;
}

function requireNonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid(`提案字段 ${field} 必须是非负整数`, { field, value });
  }
  return value;
}

function requireSummary(
  value: unknown,
  field: string,
): ProposalDiffSummary {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`提案字段 ${field} 必须是对象`, { field });
  }
  const record = value as Record<string, unknown>;
  return {
    added: requireNonNegativeInteger(record['added'], `${field}.added`),
    updated: requireNonNegativeInteger(record['updated'], `${field}.updated`),
    removed: requireNonNegativeInteger(record['removed'], `${field}.removed`),
  };
}

function requireFinding(value: unknown, index: number): ProposalCheckFindingSummary {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`提案 check.findings[${index}] 必须是对象`, { index });
  }
  const record = value as Record<string, unknown>;
  const severity = record['severity'];
  if (severity !== 'blocking' && severity !== 'warning') {
    throw invalid(`提案 check.findings[${index}].severity 非法`, { index, severity });
  }
  const commandIndex = record['commandIndex'];
  if (
    commandIndex !== null &&
    (typeof commandIndex !== 'number' || !Number.isInteger(commandIndex) || commandIndex < 0)
  ) {
    throw invalid(`提案 check.findings[${index}].commandIndex 必须是非负整数或 null`, {
      index,
      commandIndex,
    });
  }
  const entityId = record['entityId'];
  if (entityId !== null && typeof entityId !== 'string') {
    throw invalid(`提案 check.findings[${index}].entityId 必须是字符串或 null`, {
      index,
      entityId,
    });
  }
  return {
    code: requireText(record['code'], `check.findings[${index}].code`, 64),
    severity,
    message: requireText(record['message'], `check.findings[${index}].message`, 2000),
    commandIndex,
    entityId,
  };
}

function requireCheckSummary(value: unknown): ProposalCheckSummary {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('提案字段 check 必须是对象', { field: 'check' });
  }
  const record = value as Record<string, unknown>;
  const findingsValue = record['findings'];
  if (!Array.isArray(findingsValue)) {
    throw invalid('提案字段 check.findings 必须是数组', { field: 'check.findings' });
  }
  const findings = findingsValue.map((entry, index) => requireFinding(entry, index));
  const blocking = requireNonNegativeInteger(record['blocking'], 'check.blocking');
  const warning = requireNonNegativeInteger(record['warning'], 'check.warning');
  const actualBlocking = findings.filter((finding) => finding.severity === 'blocking').length;
  const actualWarning = findings.length - actualBlocking;
  if (blocking !== actualBlocking || warning !== actualWarning) {
    throw invalid('提案检查摘要与 findings 不一致', {
      blocking,
      warning,
      actualBlocking,
      actualWarning,
    });
  }
  return { blocking, warning, findings };
}

function requireCommands(value: unknown): Command[] {
  if (!Array.isArray(value)) {
    throw invalid('提案字段 commands 必须是数组', { field: 'commands' });
  }
  if (value.length === 0) {
    throw invalid('提案必须包含至少 1 条命令', { count: 0 });
  }
  if (value.length > PROPOSAL_COMMAND_LIMIT) {
    throw invalid(`提案命令不能超过 ${PROPOSAL_COMMAND_LIMIT} 条`, {
      count: value.length,
      limit: PROPOSAL_COMMAND_LIMIT,
    });
  }
  return value.map((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalid(`提案 commands[${index}] 必须是对象`, { index });
    }
    if (typeof (entry as Record<string, unknown>)['type'] !== 'string') {
      throw invalid(`提案 commands[${index}] 缺少 type`, { index });
    }
    return entry as Command;
  });
}

/** 命令层唯一入口：校验并返回可写入事件的 payload（已去空白、已拷贝）。 */
export function assertProposalDraft(
  input: ProposalDraftInput,
  events: readonly DomainEvent[],
): ProposalPayload {
  const proposalId = requireText(input.proposalId, 'proposalId');
  const planId = requireText(input.planId, 'planId');
  const baselineRevision = requireNonNegativeInteger(input.baselineRevision, 'baselineRevision');
  const reason = requireText(input.reason, 'reason', 500);
  const intent = requireIntent(input.intent);
  const commands = requireCommands(input.commands);
  const check = requireCheckSummary(input.check);
  const diff = requireSummary(input.diff, 'diff');

  // 唯一 id 由事件流事实判定：同一 proposalId 不允许再次记录。
  const existing = events.find(
    (event) =>
      event.type === 'plan.proposed' &&
      (event.payload as Record<string, unknown>)['proposalId'] === proposalId,
  );
  if (existing !== undefined) {
    throw new DomainError('DUPLICATE', `提案 id 已存在：${proposalId}`, {
      proposalId,
      existingRevision: existing.projectRevision,
    });
  }

  return { proposalId, planId, baselineRevision, reason, intent, commands, check, diff };
}

export interface RecordProposalBuildInput {
  proposalId: string;
  /** 省略时与 proposalId 相同，与 CLI `plan propose` 口径一致。 */
  planId?: string;
  reason: string;
  intent?: string | null;
  commands: readonly Command[];
  /** 省略时取当前 revision。 */
  expectedRevision?: number;
}

export type BuildRecordProposalResult =
  | {
      ok: true;
      command: Extract<Command, { type: 'record_proposal' }>;
      proposalId: string;
      planId: string;
      baselineRevision: number;
      blocking: number;
      warning: number;
      findings: PlanCheckFinding[];
      diff: ProposalDiffSummary;
    }
  | {
      ok: false;
      proposalId: string;
      planId: string;
      baselineRevision: number;
      blocking: number;
      warning: number;
      findings: PlanCheckFinding[];
    };

/**
 * 纯函数：校验提案字段，复用 checkPlan 预演并把完整计划构造成 record_proposal 命令。
 * blocking 时返回 ok:false（不构造命令、不落库），调用方决定展示或抛错。
 * 这里不修改 state、不写事件；最终落库仍由命令层的 assertProposalDraft 把关。
 */
export function buildRecordProposalCommand(
  state: ProjectState,
  input: RecordProposalBuildInput,
  context: CommandContext,
): BuildRecordProposalResult {
  const proposalId = requireText(input.proposalId, 'proposalId');
  const planId = requireText(input.planId === undefined ? proposalId : input.planId, 'planId');
  const reason = requireText(input.reason, 'reason', 500);
  const intent = requireIntent(input.intent);
  const commands = requireCommands(input.commands);
  const baselineRevision = requireNonNegativeInteger(
    input.expectedRevision ?? state.project.revision,
    'baselineRevision',
  );

  const planContext: CommandContext = {
    ...context,
    plan: { id: planId, reason },
  };
  const findings = checkPlan(state, commands, planContext, {
    expectedRevision: baselineRevision,
  });
  const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
  const warning = findings.length - blocking;
  if (blocking > 0) {
    return { ok: false, proposalId, planId, baselineRevision, blocking, warning, findings };
  }

  const simulation = simulatePlan(state, commands, planContext);
  if (!simulation.ok) {
    const failure = simulation.failure!;
    throw invalid(
      `提案预演失败：第 ${failure.index + 1} 条命令 ${failure.type} 预演失败（${failure.code}）：${failure.message}`,
      { index: failure.index, type: failure.type, code: failure.code },
    );
  }

  const check: ProposalCheckSummary = { blocking, warning, findings };
  const command: Extract<Command, { type: 'record_proposal' }> = {
    type: 'record_proposal',
    proposalId,
    planId,
    baselineRevision,
    reason,
    ...(intent === null ? {} : { intent }),
    commands,
    check,
    diff: simulation.diff.summary,
  };
  return {
    ok: true,
    command,
    proposalId,
    planId,
    baselineRevision,
    blocking,
    warning,
    findings,
    diff: simulation.diff.summary,
  };
}

function eventInvalid(event: DomainEvent, message: string): DomainError {
  return new DomainError('INVARIANT_VIOLATION', `${event.type} 事件 ${event.eventId} 的 ${message}`, {
    eventId: event.eventId,
    projectRevision: event.projectRevision,
  });
}

type ProposalBase = Omit<ProposalRecord, 'status' | 'resolution' | 'appliedRevision'>;

/** 从事件 payload 恢复提案；payload 非法时 fail fast，不静默跳过。 */
function proposalFromEvent(event: DomainEvent): ProposalBase {
  const payload = event.payload as Record<string, unknown>;
  try {
    return {
      proposalId: requireText(payload['proposalId'], 'proposalId'),
      planId: requireText(payload['planId'], 'planId'),
      baselineRevision: requireNonNegativeInteger(payload['baselineRevision'], 'baselineRevision'),
      reason: requireText(payload['reason'], 'reason', 500),
      intent: requireIntent(payload['intent']),
      commands: requireCommands(payload['commands']),
      check: requireCheckSummary(payload['check']),
      diff: requireSummary(payload['diff'], 'diff'),
      projectId: event.projectId,
      eventId: event.eventId,
      projectRevision: event.projectRevision,
      proposedAt: event.occurredAt,
      actorId: event.actorId,
      actorType: event.actorType,
    };
  } catch (error) {
    if (error instanceof DomainError) {
      throw eventInvalid(event, error.message);
    }
    throw error;
  }
}

interface ParsedResolution {
  proposalId: string;
  planId: string;
  resolution: ProposalResolution;
}

function optionalText(value: unknown, field: string, limit = 500): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw invalid(`提案字段 ${field} 必须是字符串`, { field });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > limit) {
    throw invalid(`提案字段 ${field} 不能超过 ${limit} 字`, { field, length: trimmed.length });
  }
  return trimmed;
}

/**
 * 可选代批来源：旧事件 / 人工批准没有该字段（null）；有则必须完整合法。
 * 只有批准事件可以携带 delegatedBy，授权码复用委派策略的固定集合与顺序。
 */
function delegatedByFromPayload(
  value: unknown,
  decision: ProposalResolutionDecision,
): ProposalDelegatedBy | null {
  if (value === undefined || value === null) return null;
  if (decision !== 'approve') {
    throw invalid('只有批准事件可以携带 delegatedBy');
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('提案字段 delegatedBy 必须是对象', { field: 'delegatedBy' });
  }
  const record = value as Record<string, unknown>;
  const policyId = requireText(record['policyId'], 'delegatedBy.policyId');
  const policyEventId = requireText(record['policyEventId'], 'delegatedBy.policyEventId');
  const grantCodes = normalizeDelegationGrants(record['grantCodes']);
  if (grantCodes.length === 0) {
    throw invalid('提案字段 delegatedBy.grantCodes 不能为空', { field: 'delegatedBy.grantCodes' });
  }
  return { policyId, grantCodes, policyEventId };
}

function resolutionFromEvent(
  event: DomainEvent,
  decision: ProposalResolutionDecision,
): ParsedResolution {
  const payload = event.payload as Record<string, unknown>;
  try {
    const proposalId = requireText(payload['proposalId'], 'proposalId');
    const planId = requireText(payload['planId'], 'planId');
    const payloadReason = optionalText(payload['reason'], 'reason');
    const eventReason = optionalText(event.reason, 'reason');
    const reason = payloadReason ?? eventReason;
    if (decision === 'reject' && reason === null) {
      throw invalid('plan.rejected 必须包含非空 reason');
    }
    return {
      proposalId,
      planId,
      resolution: {
        decision,
        reason,
        eventId: event.eventId,
        projectRevision: event.projectRevision,
        resolvedAt: event.occurredAt,
        actorId: event.actorId,
        actorType: event.actorType,
        delegatedBy: delegatedByFromPayload(payload['delegatedBy'], decision),
      },
    };
  } catch (error) {
    if (error instanceof DomainError) {
      throw eventInvalid(event, error.message);
    }
    throw error;
  }
}

const PROPOSAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'plan.proposed',
  'plan.approved',
  'plan.rejected',
]);

/** 应用事实复用现有 plan 元信息：非提案事件携带同一 planId 即视为已应用。 */
function appliedPlanRevisions(events: readonly DomainEvent[]): Map<string, number> {
  const applied = new Map<string, number>();
  for (const event of events) {
    if (PROPOSAL_EVENT_TYPES.has(event.type)) continue;
    const meta = event.payload['plan'];
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) continue;
    const id = (meta as Record<string, unknown>)['id'];
    if (typeof id !== 'string' || id.length === 0) continue;
    if (!applied.has(id)) applied.set(id, event.projectRevision);
  }
  return applied;
}

/**
 * 只读投影：扫描事件流得到提案列表，按 revision 倒序（最新在前），
 * 同一 revision 内按 proposalId 升序，保证 CLI 与 Web 排序完全一致。
 * 状态与是否已应用都由事件事实计算：不新增存储字段，不修改 state，不改 revision。
 */
export function projectProposals(state: ProjectState): ProposalRecord[] {
  const drafts: Array<{
    base: ProposalBase;
    resolution: ProposalResolution | null;
  }> = [];
  const byProposalId = new Map<string, (typeof drafts)[number]>();

  for (const event of state.events) {
    if (event.type === 'plan.proposed') {
      const base = proposalFromEvent(event);
      if (byProposalId.has(base.proposalId)) {
        throw new DomainError('DUPLICATE', `提案 id 在事件流中重复：${base.proposalId}`, {
          proposalId: base.proposalId,
          eventId: event.eventId,
          projectRevision: event.projectRevision,
        });
      }
      const draft = { base, resolution: null as ProposalResolution | null };
      drafts.push(draft);
      byProposalId.set(base.proposalId, draft);
      continue;
    }
    if (event.type !== 'plan.approved' && event.type !== 'plan.rejected') continue;
    const parsed = resolutionFromEvent(
      event,
      event.type === 'plan.approved' ? 'approve' : 'reject',
    );
    const draft = byProposalId.get(parsed.proposalId);
    if (draft === undefined) {
      throw new DomainError(
        'INVARIANT_VIOLATION',
        `${event.type} 事件引用了不存在的提案：${parsed.proposalId}`,
        { proposalId: parsed.proposalId, eventId: event.eventId },
      );
    }
    if (draft.base.planId !== parsed.planId) {
      throw new DomainError(
        'INVARIANT_VIOLATION',
        `${event.type} 事件的 planId 与提案不一致：${parsed.planId} ≠ ${draft.base.planId}`,
        { proposalId: parsed.proposalId, eventId: event.eventId },
      );
    }
    if (draft.resolution !== null) {
      throw new DomainError(
        'INVARIANT_VIOLATION',
        `提案已有裁决事件，不能重复裁决：${parsed.proposalId}`,
        { proposalId: parsed.proposalId, eventId: event.eventId },
      );
    }
    draft.resolution = parsed.resolution;
  }

  const applied = appliedPlanRevisions(state.events);
  const records = drafts.map(({ base, resolution }) => {
    const appliedRevision = applied.get(base.planId) ?? null;
    const status: ProposalStatus =
      appliedRevision !== null
        ? 'applied'
        : resolution === null
          ? 'proposed'
          : resolution.decision === 'approve'
            ? 'approved'
            : 'rejected';
    return { ...base, status, resolution, appliedRevision };
  });
  return records.sort(
    (left, right) =>
      right.projectRevision - left.projectRevision ||
      (left.proposalId < right.proposalId ? -1 : left.proposalId > right.proposalId ? 1 : 0),
  );
}

/** 按 proposalId 或 planId 查找唯一提案；找不到 / 重名都 fail fast。 */
export function findProposal(state: ProjectState, ref: string): ProposalRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw invalid('提案引用不能为空', {});
  }
  const matches = projectProposals(state).filter(
    (proposal) =>
      proposal.proposalId === target ||
      proposal.proposalId === ref ||
      proposal.planId === target ||
      proposal.planId === ref,
  );
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `提案不存在：${target}`, { proposalId: target });
  }
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `提案引用不唯一：${target}`, {
      proposalId: target,
      candidates: matches.map((proposal) => proposal.proposalId),
    });
  }
  return matches[0]!;
}

export interface ResolveProposalInput {
  proposalId: string;
  decision: ProposalResolutionDecision;
  reason?: string | null;
}

export interface ProposalResolutionDraft {
  proposal: ProposalRecord;
  eventType: 'plan.approved' | 'plan.rejected';
  reason: string | null;
  payload: Record<string, unknown>;
}

/**
 * 裁决命令的唯一校验入口。
 * - 驳回必须给出非空原因；
 * - 同一提案只能裁决一次，已应用后不能再裁决；
 * - 批准时提案记录的 revision 必须仍是当前 revision，否则要求重新提案
 *   （记录 plan.proposed 本身占用一个 revision，因此以提案事件 revision 为基线）。
 */
export function assertProposalResolution(
  state: ProjectState,
  input: ResolveProposalInput,
): ProposalResolutionDraft {
  const proposalId = requireText(input.proposalId, 'proposalId');
  if (input.decision !== 'approve' && input.decision !== 'reject') {
    throw invalid(`提案裁决必须是 approve 或 reject：${String(input.decision)}`, {
      proposalId,
      decision: input.decision,
    });
  }
  const rawReason = input.reason === undefined || input.reason === null ? '' : input.reason;
  if (typeof rawReason !== 'string') {
    throw invalid('提案 reason 必须是字符串', { proposalId });
  }
  const reasonText = rawReason.trim();
  if (reasonText.length > 500) {
    throw invalid('提案 reason 不能超过 500 字', { proposalId, length: reasonText.length });
  }
  if (input.decision === 'reject' && reasonText.length === 0) {
    throw invalid('驳回提案必须给出原因（reason）', { proposalId });
  }

  const proposal = projectProposals(state).find((entry) => entry.proposalId === proposalId);
  if (proposal === undefined) {
    throw new DomainError('NODE_NOT_FOUND', `提案不存在：${proposalId}`, { proposalId });
  }

  if (proposal.status === 'approved') {
    throw new DomainError(
      'INVALID_TRANSITION',
      input.decision === 'approve'
        ? `提案已批准，不能重复批准：${proposalId}（批准不等于已应用，请使用 plan apply）`
        : `提案已批准，不能再驳回：${proposalId}`,
      { proposalId, status: proposal.status },
    );
  }
  if (proposal.status === 'rejected') {
    throw new DomainError(
      'INVALID_TRANSITION',
      input.decision === 'approve'
        ? `提案已驳回，不能批准；请重新提案：${proposalId}`
        : `提案已驳回，不能重复驳回：${proposalId}`,
      { proposalId, status: proposal.status },
    );
  }
  if (proposal.status === 'applied' || proposal.appliedRevision !== null) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `提案已应用，不能再裁决：${proposalId}`,
      { proposalId, status: proposal.status, appliedRevision: proposal.appliedRevision },
    );
  }

  if (input.decision === 'approve' && state.project.revision !== proposal.projectRevision) {
    throw new DomainError(
      'VERSION_CONFLICT',
      `提案基线 revision ${proposal.baselineRevision} 已过期：当前 revision ${state.project.revision}，请重新提案`,
      {
        proposalId,
        baselineRevision: proposal.baselineRevision,
        proposedRevision: proposal.projectRevision,
        currentRevision: state.project.revision,
      },
    );
  }

  const reason = reasonText.length === 0 ? null : reasonText;
  return {
    proposal,
    eventType: input.decision === 'approve' ? 'plan.approved' : 'plan.rejected',
    reason,
    payload: {
      proposalId: proposal.proposalId,
      planId: proposal.planId,
      baselineRevision: proposal.baselineRevision,
      reason,
    },
  };
}

/** 应用前门禁：只接受已批准且未应用的提案；重复应用在第一条命令前拒绝。 */
export function assertProposalApplicable(
  state: ProjectState,
  proposalOrRef: ProposalRecord | string,
): ProposalRecord {
  const proposal =
    typeof proposalOrRef === 'string'
      ? findProposal(state, proposalOrRef)
      : proposalOrRef;
  if (proposal.status === 'applied' || proposal.appliedRevision !== null) {
    throw new DomainError('DUPLICATE', `提案已应用，不能重复应用：${proposal.proposalId}`, {
      proposalId: proposal.proposalId,
      appliedRevision: proposal.appliedRevision,
    });
  }
  if (proposal.status === 'rejected') {
    throw new DomainError('INVALID_TRANSITION', `提案已驳回，不能应用：${proposal.proposalId}`, {
      proposalId: proposal.proposalId,
      status: proposal.status,
    });
  }
  if (proposal.status !== 'approved') {
    throw new DomainError(
      'INVALID_TRANSITION',
      `提案尚未批准，不能应用：${proposal.proposalId}（批准后才可 apply）`,
      { proposalId: proposal.proposalId, status: proposal.status },
    );
  }
  return proposal;
}

export interface AgentBatchApprovalInput {
  /** 批次声明的变更集 / 提案引用；必须等于提案的 planId，才能把应用事实落到同一 planId。 */
  planRef: string | null;
  commands: readonly Command[];
}

interface IrreversibleCommandRef {
  /** 在原命令列表中的下标（0 开始）。 */
  index: number;
  type: Command['type'];
  nodeId: string | null;
  /** 人读定位：第 N 条 complete_node（nodeId=...）。 */
  label: string;
  command: Command;
}

/** 命令对象按 key 排序后再比较，避免客户端字段顺序不同导致误判。 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => canonicalize(entry));
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) out[key] = canonicalize(record[key]);
    }
    return out;
  }
  return value;
}

function commandKey(command: Command): string {
  return JSON.stringify(canonicalize(command));
}

function irreversibleRef(command: Command, index: number): IrreversibleCommandRef {
  const nodeId =
    typeof (command as { nodeId?: unknown }).nodeId === 'string'
      ? (command as { nodeId: string }).nodeId
      : null;
  return {
    index,
    type: command.type,
    nodeId,
    label: `第 ${index + 1} 条 ${command.type}${nodeId === null ? '' : `（nodeId=${nodeId}）`}`,
    command,
  };
}

function collectIrreversibleRefs(commands: readonly Command[]): IrreversibleCommandRef[] {
  const refs: IrreversibleCommandRef[] = [];
  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index]!;
    if (IRREVERSIBLE_COMMAND_TYPES.has(command.type)) {
      refs.push(irreversibleRef(command, index));
    }
  }
  return refs;
}

function approvalRequired(message: string, details: Record<string, unknown>): DomainError {
  return new DomainError('APPROVAL_REQUIRED', message, details);
}

const PROPOSAL_STATUS_TEXT: Record<ProposalStatus, string> = {
  proposed: '尚未批准',
  approved: '已批准',
  rejected: '已驳回',
  applied: '已应用',
};

/**
 * Agent 批次写入门禁：只要批次含不可逆命令，就必须由「已批准、未应用、命令完全匹配」
 * 的提案覆盖；提案通过批次 planId 引用，且 planId 必须与提案一致，保证一次性使用
 * 由现有应用事实投影（payload.plan.id）自然成立。
 *
 * 无不可逆命令时返回 null，不改变既有 Agent 自动化行为。
 */
export function assertAgentBatchApproved(
  state: ProjectState,
  input: AgentBatchApprovalInput,
): ProposalRecord | null {
  const batchRefs = collectIrreversibleRefs(input.commands);
  if (batchRefs.length === 0) return null;
  const batchText = batchRefs.map((ref) => ref.label).join('、');
  const planRef = input.planRef?.trim() ?? '';

  if (planRef.length === 0) {
    const nextCommand = 'rdhub plan propose <计划文件> --reason <原因>';
    throw approvalRequired(
      `Agent 批次包含不可逆命令（${batchText}），但未引用已批准提案；` +
        `提案：无；缺失命令：${batchText}；下一步：${nextCommand}，批准后 rdhub plan apply <提案>`,
      {
        proposalId: null,
        planId: null,
        status: null,
        missingCommands: batchRefs,
        unsubmittedCommands: [],
        nextCommand,
      },
    );
  }

  let proposal: ProposalRecord;
  try {
    proposal = findProposal(state, planRef);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    const nextCommand = 'rdhub plan propose <计划文件> --reason <原因>';
    throw approvalRequired(
      `Agent 批次引用的提案不可用：${planRef}（${error.message}）；` +
        `提案：${planRef}；缺失命令：${batchText}；下一步：${nextCommand}`,
      {
        proposalId: planRef,
        planId: planRef,
        status: null,
        missingCommands: batchRefs,
        unsubmittedCommands: [],
        nextCommand,
      },
    );
  }

  if (proposal.status === 'applied' || proposal.appliedRevision !== null) {
    const nextCommand = 'rdhub plan propose <计划文件> --reason <原因>';
    throw approvalRequired(
      `提案已应用，不能重复支撑 Agent 不可逆命令：${proposal.proposalId}（planId=${proposal.planId}）；` +
        `提案：${proposal.proposalId}；缺失命令：${batchText}；下一步：${nextCommand}`,
      {
        proposalId: proposal.proposalId,
        planId: proposal.planId,
        status: proposal.status,
        missingCommands: batchRefs,
        unsubmittedCommands: [],
        nextCommand,
      },
    );
  }

  if (proposal.status !== 'approved') {
    const nextCommand =
      proposal.status === 'proposed'
        ? `rdhub plan approve ${proposal.proposalId}`
        : 'rdhub plan propose <计划文件> --reason <原因>';
    throw approvalRequired(
      `提案${PROPOSAL_STATUS_TEXT[proposal.status]}，不能作为不可逆命令凭据：` +
        `${proposal.proposalId}（planId=${proposal.planId}）；` +
        `提案：${proposal.proposalId}；缺失命令：${batchText}；下一步：${nextCommand}`,
      {
        proposalId: proposal.proposalId,
        planId: proposal.planId,
        status: proposal.status,
        missingCommands: batchRefs,
        unsubmittedCommands: [],
        nextCommand,
      },
    );
  }

  if (planRef !== proposal.planId) {
    const nextCommand = `rdhub plan apply ${proposal.proposalId}`;
    throw approvalRequired(
      `批次 planId 与提案不一致：${planRef} ≠ ${proposal.planId}；` +
        `提案：${proposal.proposalId}；缺失命令：${batchText}；下一步：${nextCommand}`,
      {
        proposalId: proposal.proposalId,
        planId: proposal.planId,
        requiredPlanId: proposal.planId,
        status: proposal.status,
        missingCommands: batchRefs,
        unsubmittedCommands: [],
        nextCommand,
      },
    );
  }

  const proposalRefs = collectIrreversibleRefs(proposal.commands);
  const batchKeys = batchRefs.map((ref) => commandKey(ref.command));
  const proposalKeys = proposalRefs.map((ref) => commandKey(ref.command));
  const sameCommands =
    batchKeys.length === proposalKeys.length &&
    batchKeys.every((key, index) => key === proposalKeys[index]);

  if (!sameCommands) {
    // 用多重集求差：既能定位批次里没有批准的命令，也能指出提案里没有提交的命令。
    const remainingProposalKeys = [...proposalKeys];
    const missingCommands: IrreversibleCommandRef[] = [];
    for (const ref of batchRefs) {
      const index = remainingProposalKeys.indexOf(commandKey(ref.command));
      if (index === -1) missingCommands.push(ref);
      else remainingProposalKeys.splice(index, 1);
    }
    const remainingBatchKeys = [...batchKeys];
    const unsubmittedCommands: IrreversibleCommandRef[] = [];
    for (const ref of proposalRefs) {
      const index = remainingBatchKeys.indexOf(commandKey(ref.command));
      if (index === -1) unsubmittedCommands.push(ref);
      else remainingBatchKeys.splice(index, 1);
    }
    const orderOnly = missingCommands.length === 0 && unsubmittedCommands.length === 0;
    const missingText =
      missingCommands.length === 0
        ? orderOnly
          ? '无（内容一致但顺序不同）'
          : '无'
        : missingCommands.map((ref) => ref.label).join('、');
    const unsubmittedText =
      unsubmittedCommands.length === 0
        ? '无'
        : unsubmittedCommands.map((ref) => ref.label).join('、');
    const nextCommand = `rdhub plan apply ${proposal.proposalId}`;
    throw approvalRequired(
      `Agent 批次不可逆命令与提案不一致：${proposal.proposalId}（planId=${proposal.planId}）；` +
        `提案：${proposal.proposalId}；缺失命令：${missingText}；` +
        `提案中未提交：${unsubmittedText}；下一步：${nextCommand}`,
      {
        proposalId: proposal.proposalId,
        planId: proposal.planId,
        status: proposal.status,
        missingCommands,
        unsubmittedCommands,
        orderMismatch: orderOnly,
        nextCommand,
      },
    );
  }

  return proposal;
}
