import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import type {
  DomainEvent,
  ProjectState,
  ProposalCheckFindingSummary,
  ProposalCheckSummary,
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

export interface ProposalDraftInput {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  reason: string;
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

  return { proposalId, planId, baselineRevision, reason, commands, check, diff };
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
