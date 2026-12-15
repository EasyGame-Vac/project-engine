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
  return new DomainError('INVARIANT_VIOLATION', `plan.proposed 事件 ${event.eventId} 的 ${message}`, {
    eventId: event.eventId,
    projectRevision: event.projectRevision,
  });
}

/** 从事件 payload 恢复提案；payload 非法时 fail fast，不静默跳过。 */
function proposalFromEvent(event: DomainEvent): ProposalRecord {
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

/**
 * 只读投影：扫描事件流得到提案列表，按 revision 倒序（最新在前），
 * 同一 revision 内按 proposalId 升序，保证 CLI 与 Web 排序完全一致。
 * 纯函数：不修改 state，不产生事件，不改变 revision。
 */
export function projectProposals(state: ProjectState): ProposalRecord[] {
  const records: ProposalRecord[] = [];
  const seen = new Set<string>();
  for (const event of state.events) {
    if (event.type !== 'plan.proposed') continue;
    const record = proposalFromEvent(event);
    if (seen.has(record.proposalId)) {
      throw new DomainError('DUPLICATE', `提案 id 在事件流中重复：${record.proposalId}`, {
        proposalId: record.proposalId,
        eventId: event.eventId,
        projectRevision: event.projectRevision,
      });
    }
    seen.add(record.proposalId);
    records.push(record);
  }
  return records.sort(
    (left, right) =>
      right.projectRevision - left.projectRevision ||
      (left.proposalId < right.proposalId ? -1 : left.proposalId > right.proposalId ? 1 : 0),
  );
}
