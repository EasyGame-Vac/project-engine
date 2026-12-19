/**
 * 委派授权 delegation-policy/v1：人记录一条有界授权，命令层校验，只读读回，
 * 并对真实提案给出「是否可以代批」的确定性判断。
 *
 * 原则：
 * - 授权只来自 delegation.policy_recorded 事件，不进入实体表，也不改任何实体字段或状态；
 * - 项目级、固定授权码、固定白名单命令集合，第一版不支持自定义规则；
 * - 最新一条策略事件即当前有效策略，完全替换旧策略；空授权表示撤销；
 * - 授权码与命令白名单都是固定顺序：展示、payload 与评估结果不依赖调用方顺序；
 * - evaluateDelegation 只读：不写事件、不改 revision、不执行提案里的任何命令。
 */
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import type {
  ActorType,
  DelegationGrantCode,
  DelegationPolicyRecordedPayload,
  DomainEvent,
  ProjectState,
  ProposalRecord,
  ProposalStatus,
} from './types.js';

/** 委派策略投影协议版本；字段一旦发布就向后兼容，只能新增。 */
export const DELEGATION_POLICY_SCHEMA_VERSION = 'delegation-policy/v1' as const;

/** delegation.policy_recorded 事件类型；与 DomainEventType 保持一致。 */
export const DELEGATION_POLICY_RECORDED_EVENT_TYPE = 'delegation.policy_recorded' as const;

/** 单条策略最多声明的授权码数量；0 条表示撤销。 */
export const DELEGATION_GRANT_LIMIT = 3;

/** 单份提案的命令预算范围。 */
export const DELEGATION_MAX_COMMANDS_MIN = 1;
export const DELEGATION_MAX_COMMANDS_LIMIT = 20;

/** 累计批准预算范围。 */
export const DELEGATION_MAX_APPROVALS_MIN = 1;
export const DELEGATION_MAX_APPROVALS_LIMIT = 100;

/** 策略原因去空白后的长度上限；与其它「原因」字段同口径。 */
export const DELEGATION_POLICY_REASON_MAX_LENGTH = 2000;

/** policyId 的长度上限；与其它事件内稳定 id 同口径。 */
export const DELEGATION_POLICY_ID_MAX_LENGTH = 128;

/**
 * 固定授权码顺序：payload、投影与评估结果都按这个顺序，不依赖调用方顺序。
 * 一旦发布只能追加，不能重排或删除。
 */
export const DELEGATION_GRANT_CODES: readonly DelegationGrantCode[] = [
  'delegate_memory',
  'delegate_inquiry',
  'delegate_capture',
];

/**
 * 固定白名单：每个授权码只覆盖这些命令类型。
 *
 * 一旦发布只能追加，不能删除，也不能把命令挪到别的授权码下。
 * 不包含任何状态流转、完成、取消、删除、提案裁决，也不包含委派策略自身：
 * 授权不能扩大授权。
 */
export const DELEGATION_GRANT_COMMANDS: Readonly<
  Record<DelegationGrantCode, readonly Command['type'][]>
> = {
  delegate_memory: ['record_conclusion', 'retract_conclusion', 'record_assumption_review'],
  delegate_inquiry: ['record_inquiry', 'answer_inquiry'],
  delegate_capture: ['set_progress', 'add_progress_record', 'record_change'],
};

/**
 * 即使将来白名单误加也不能代批的命令：人专属 / 不可逆 / 裁决 / 提案类。
 *
 * 与 plan.PERSON_ONLY_COMMANDS、plan.IRREVERSIBLE_COMMANDS、proposal 的提案生命周期
 * 保持同一口径；这里不能 import 它们（plan/proposal 反向依赖 commands），所以显式列出。
 * 白名单本身已经排除了这些命令，本集合是第二道防线。
 */
export const DELEGATION_FORBIDDEN_COMMANDS: ReadonlySet<Command['type']> = new Set([
  // 人专属：策略与授权只能由人记录。
  'record_completion_policy',
  'record_delegation_policy',
  // 不可逆：完成 / 取消 / 删除 / 裁决。
  'complete_node',
  'cancel_node',
  'delete_node',
  'resolve_decision',
  // 裁决类事实。
  'record_delivery',
  'record_risk_disposition',
  'record_review',
  'resolve_finding',
  // 提案生命周期：提案不能代批提案。
  'record_proposal',
  'resolve_proposal',
]);

/** 是否是固定授权码；命令层与投影共用同一收口。 */
export function isDelegationGrantCode(value: unknown): value is DelegationGrantCode {
  return (
    typeof value === 'string' &&
    (DELEGATION_GRANT_CODES as readonly string[]).includes(value)
  );
}

/** 某个授权码覆盖的命令类型（拷贝，调用方不能改固定白名单）。 */
export function delegationGrantCommandsOf(code: DelegationGrantCode): Command['type'][] {
  return [...DELEGATION_GRANT_COMMANDS[code]];
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

/**
 * 授权码规范化：必须是固定集合、最多 3 条；重复授权码按固定顺序去重。
 * 非法输入 fail fast，不静默丢弃未知授权码。
 */
export function normalizeDelegationGrants(rawValues: unknown): DelegationGrantCode[] {
  if (!Array.isArray(rawValues)) {
    throw invalid('grants 必须是数组', { field: 'grants' });
  }
  if (rawValues.length > DELEGATION_GRANT_LIMIT) {
    throw invalid(`grants 不能超过 ${DELEGATION_GRANT_LIMIT} 条：${rawValues.length}`, {
      field: 'grants',
      count: rawValues.length,
      limit: DELEGATION_GRANT_LIMIT,
    });
  }
  const seen = new Set<DelegationGrantCode>();
  for (const [index, raw] of rawValues.entries()) {
    if (!isDelegationGrantCode(raw)) {
      throw invalid(
        `grants[${index}] 不是合法授权码：${String(raw)}（可选 ${DELEGATION_GRANT_CODES.join(' / ')}）`,
        { field: 'grants', index, code: raw, allowed: [...DELEGATION_GRANT_CODES] },
      );
    }
    seen.add(raw);
  }
  return DELEGATION_GRANT_CODES.filter((code) => seen.has(code));
}

export interface DelegationPolicyInput {
  grants: unknown;
  maxCommands: unknown;
  maxApprovals: unknown;
  reason: unknown;
}

export interface NormalizedDelegationPolicy {
  grants: DelegationGrantCode[];
  maxCommands: number;
  maxApprovals: number;
  reason: string;
}

function normalizeInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(`${field} 必须是 ${min}–${max} 的整数：${String(value)}`, {
      field,
      value,
      min,
      max,
    });
  }
  return value;
}

/**
 * 命令层 / 事件投影共用的字段校验：授权码、两个预算与原因。
 * 输出已去空白并按固定顺序排列，调用方不再二次归一。
 */
export function normalizeDelegationPolicyInput(
  input: DelegationPolicyInput,
): NormalizedDelegationPolicy {
  const grants = normalizeDelegationGrants(input.grants);
  const maxCommands = normalizeInteger(
    input.maxCommands,
    'maxCommands',
    DELEGATION_MAX_COMMANDS_MIN,
    DELEGATION_MAX_COMMANDS_LIMIT,
  );
  const maxApprovals = normalizeInteger(
    input.maxApprovals,
    'maxApprovals',
    DELEGATION_MAX_APPROVALS_MIN,
    DELEGATION_MAX_APPROVALS_LIMIT,
  );
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0 || reason.length > DELEGATION_POLICY_REASON_MAX_LENGTH) {
    throw invalid(
      `原因去空白后必须是 1–${DELEGATION_POLICY_REASON_MAX_LENGTH} 字：${reason.length}`,
      { field: 'reason', length: reason.length, limit: DELEGATION_POLICY_REASON_MAX_LENGTH },
    );
  }
  return { grants, maxCommands, maxApprovals, reason };
}

// ---------------------------------------------------------------------------
// delegation-policy/v1：事件投影与有效策略
// ---------------------------------------------------------------------------

/** 一条落库的策略事实：事件 payload + 事件元信息。 */
export interface DelegationPolicyRecord extends DelegationPolicyRecordedPayload {
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

function eventInvalid(event: DomainEvent, message: string): DomainError {
  return new DomainError(
    'INVARIANT_VIOLATION',
    `${event.type} 事件 ${event.eventId} 的 ${message}`,
    { eventId: event.eventId, projectRevision: event.projectRevision },
  );
}

/**
 * 解析单条 delegation.policy_recorded。
 *
 * 关键字段损坏时 fail fast（INVARIANT_VIOLATION）：授权是治理事实，
 * 静默跳过坏事件会让预算与白名单悄悄失效。未知授权码同样拒绝，不猜测语义。
 */
export function delegationPolicyRecordOfEvent(
  event: DomainEvent,
): DelegationPolicyRecord | null {
  if (event === null || typeof event !== 'object') return null;
  if (event.type !== DELEGATION_POLICY_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw eventInvalid(event, 'payload 必须是对象');
  }
  const raw = payload as Record<string, unknown>;
  const policyId = typeof raw['policyId'] === 'string' ? raw['policyId'].trim() : '';
  if (policyId.length === 0 || policyId.length > DELEGATION_POLICY_ID_MAX_LENGTH) {
    throw eventInvalid(
      event,
      `policyId 缺失、为空或超过 ${DELEGATION_POLICY_ID_MAX_LENGTH} 字`,
    );
  }
  try {
    const normalized = normalizeDelegationPolicyInput({
      grants: raw['grants'],
      maxCommands: raw['maxCommands'],
      maxApprovals: raw['maxApprovals'],
      reason: raw['reason'],
    });
    return {
      policyId,
      ...normalized,
      projectId: event.projectId,
      eventId: event.eventId,
      projectRevision: event.projectRevision,
      recordedAt: event.occurredAt,
      actorId: event.actorId,
      actorType: event.actorType,
    };
  } catch (error) {
    if (error instanceof DomainError) throw eventInvalid(event, error.message);
    throw error;
  }
}

/** 事件先后：先比 revision，再比 eventId，不依赖数组顺序。 */
function isLater(candidate: DomainEvent, current: DomainEvent): boolean {
  if (candidate.projectRevision !== current.projectRevision) {
    return candidate.projectRevision > current.projectRevision;
  }
  return candidate.eventId > current.eventId;
}

/**
 * 项目当前有效的委派策略：最近一条 delegation.policy_recorded；没有时为 null。
 * 最新事件完全替换旧策略，不合并授权码。
 */
export function latestDelegationPolicy(state: ProjectState): DelegationPolicyRecord | null {
  let latestEvent: DomainEvent | null = null;
  let latestRecord: DelegationPolicyRecord | null = null;
  for (const event of state.events) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    if (event.type !== DELEGATION_POLICY_RECORDED_EVENT_TYPE) continue;
    const record = delegationPolicyRecordOfEvent(event);
    if (record === null) continue;
    if (latestEvent === null || isLater(event, latestEvent)) {
      latestEvent = event;
      latestRecord = record;
    }
  }
  return latestRecord;
}

/** 批准预算：已用 / 上限 / 剩余 / 是否用尽。 */
export interface DelegationApprovalBudget {
  used: number;
  max: number;
  remaining: number;
  exhausted: boolean;
}

/**
 * 已用批准预算 = 最新策略事件之后的 plan.approved 事件数。
 *
 * 本切片不自动批准任何提案，因此这是只读上界：它不证明这些批准确实来自委派，
 * 只保证预算不会因为「批准发生过」而被低估。
 */
export function delegationApprovalBudget(
  state: ProjectState,
  policy: DelegationPolicyRecord | null,
): DelegationApprovalBudget | null {
  if (policy === null) return null;
  const used = state.events.filter(
    (event) =>
      event.projectId === state.project.id &&
      event.type === 'plan.approved' &&
      event.projectRevision > policy.projectRevision,
  ).length;
  return {
    used,
    max: policy.maxApprovals,
    remaining: Math.max(0, policy.maxApprovals - used),
    exhausted: used >= policy.maxApprovals,
  };
}

/** 投影里的单个固定授权码：是否生效 + 固定白名单。 */
export interface DelegationGrantView {
  code: DelegationGrantCode;
  granted: boolean;
  commands: Command['type'][];
}

/** delegation-policy/v1 固定输出。 */
export interface DelegationPolicyProjection {
  schemaVersion: typeof DELEGATION_POLICY_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  /** 当前有效策略事件；没有时为 null。 */
  policy: DelegationPolicyRecord | null;
  /** 最新策略是空授权（撤销）。 */
  revoked: boolean;
  /** 生效授权码，固定顺序。 */
  grants: DelegationGrantCode[];
  /** 全部固定授权码及白名单；granted 标记当前是否生效。 */
  grantViews: DelegationGrantView[];
  /** 批准预算；没有策略时为 null。 */
  budget: DelegationApprovalBudget | null;
  /** 人读结论。 */
  summary: string;
}

function policySummary(
  policy: DelegationPolicyRecord | null,
  budget: DelegationApprovalBudget | null,
): string {
  if (policy === null) return '无授权';
  if (policy.grants.length === 0) return '无授权：策略已撤销';
  return `授权：${policy.grants.join('、')}，预算 ${budget?.used ?? 0}/${policy.maxApprovals}`;
}

/** 构建 delegation-policy/v1 投影：只读，不修改 state、不产生事件。 */
export function buildDelegationPolicy(state: ProjectState): DelegationPolicyProjection {
  const policy = latestDelegationPolicy(state);
  const grants = policy?.grants ?? [];
  const budget = delegationApprovalBudget(state, policy);
  return {
    schemaVersion: DELEGATION_POLICY_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    policy,
    revoked: policy !== null && grants.length === 0,
    grants: [...grants],
    grantViews: DELEGATION_GRANT_CODES.map((code) => ({
      code,
      granted: grants.includes(code),
      commands: delegationGrantCommandsOf(code),
    })),
    budget,
    summary: policySummary(policy, budget),
  };
}

// ---------------------------------------------------------------------------
// 对真实提案的只读评估
// ---------------------------------------------------------------------------

/** 单条命令的授权评估。 */
export interface DelegationCommandView {
  /** 0 基命令下标。 */
  index: number;
  type: Command['type'];
  granted: boolean;
  /** 覆盖该命令的授权码，固定顺序；未命中为空数组。 */
  grants: DelegationGrantCode[];
  /** 是否属于禁止代批的命令（人专属 / 不可逆 / 裁决 / 提案类）。 */
  forbidden: boolean;
  /** 逐条原因。 */
  reason: string;
}

/** 单份提案的命令预算。 */
export interface DelegationCommandBudget {
  used: number;
  max: number | null;
  exceeded: boolean;
}

/** 一份提案的完整委派评估。 */
export interface DelegationEvaluation {
  projectId: string;
  revision: number;
  policy: DelegationPolicyRecord | null;
  /** 存在非空授权（不代表预算一定够）。 */
  authorized: boolean;
  revoked: boolean;
  /** 整份提案是否可以代批。 */
  canDelegate: boolean;
  /** 命中的授权码并集，固定顺序。 */
  grants: DelegationGrantCode[];
  commands: DelegationCommandView[];
  /** 禁止代批的命令；正常提案为空。 */
  forbiddenCommands: DelegationCommandView[];
  /** 提案检查摘要里的 blocking 数；调用方未提供 check 时为 null。 */
  blocking: number | null;
  commandBudget: DelegationCommandBudget;
  approvalBudget: DelegationApprovalBudget | null;
  /** 顶层原因，固定优先级：无授权 → 命令未覆盖 → 禁止命令 → blocking → 命令预算 → 批准预算。 */
  reasons: string[];
  /** 一句话结论；CLI 文本输出直接使用。 */
  summary: string;
}

/** 评估只需要命令列表与检查摘要；接受提案投影便于 CLI 直接传入。 */
export type DelegationProposalLike = {
  commands: readonly Command[];
  check?: { blocking?: number } | null;
};

/** 单条命令的覆盖事实：与策略是否有效无关，供评估与预览共用。 */
interface CommandCoverage {
  index: number;
  type: Command['type'];
  grants: DelegationGrantCode[];
  forbidden: boolean;
}

/** 按固定授权码顺序计算每条命令被哪些已授权码覆盖；缺 type 直接 fail fast。 */
function commandCoverage(
  commands: readonly Command[],
  grantSet: ReadonlySet<DelegationGrantCode>,
): CommandCoverage[] {
  return commands.map((command, index) => {
    const type = command === null || typeof command !== 'object' ? undefined : command.type;
    if (typeof type !== 'string') {
      throw invalid(`commands[${index}] 缺少 type`, { index });
    }
    const covering = DELEGATION_GRANT_CODES.filter(
      (code) =>
        grantSet.has(code) &&
        DELEGATION_GRANT_COMMANDS[code].includes(type as Command['type']),
    );
    return {
      index,
      type: type as Command['type'],
      grants: covering,
      forbidden: DELEGATION_FORBIDDEN_COMMANDS.has(type as Command['type']),
    };
  });
}

/**
 * 只读评估一份提案能否由当前授权代批。
 *
 * 纯函数：不修改 state、不写事件、不改 revision，也不检查提案是否已批准。
 * 每条命令按固定授权码顺序匹配白名单；未知命令类型只视为未覆盖，不猜测授权。
 */
export function evaluateDelegation(
  state: ProjectState,
  input: readonly Command[] | DelegationProposalLike,
): DelegationEvaluation {
  const proposalLike = Array.isArray(input) ? null : (input as DelegationProposalLike);
  const commands: readonly Command[] = Array.isArray(input)
    ? (input as readonly Command[])
    : proposalLike!.commands;
  if (!Array.isArray(commands)) {
    throw invalid('commands 必须是数组', { field: 'commands' });
  }
  let blocking: number | null = null;
  const rawCheck = proposalLike?.check;
  if (rawCheck !== undefined && rawCheck !== null) {
    const value = rawCheck.blocking;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw invalid('check.blocking 必须是非负整数', { field: 'check.blocking', value });
    }
    blocking = value;
  }

  const policy = latestDelegationPolicy(state);
  const authorized = policy !== null && policy.grants.length > 0;
  const revoked = policy !== null && policy.grants.length === 0;
  const grantSet = new Set(policy?.grants ?? []);

  const commandViews: DelegationCommandView[] = commandCoverage(commands, grantSet).map(
    (coverage) => {
      const reason =
        policy === null
          ? '无授权：没有可用的委派策略'
          : revoked
            ? '无授权：委派策略已撤销'
            : coverage.grants.length > 0
              ? `可代批：由 ${coverage.grants.join('、')} 覆盖`
              : '不可代批：命令不在授权集合内';
      return {
        ...coverage,
        granted: coverage.grants.length > 0,
        reason,
      };
    },
  );
  const forbiddenCommands = commandViews.filter((view) => view.forbidden);

  const grants = DELEGATION_GRANT_CODES.filter((code) =>
    commandViews.some((view) => view.grants.includes(code)),
  );
  const commandBudget: DelegationCommandBudget = {
    used: commands.length,
    max: policy?.maxCommands ?? null,
    exceeded: policy !== null && commands.length > policy.maxCommands,
  };
  const approvalBudget = delegationApprovalBudget(state, policy);

  const reasons: string[] = [];
  if (policy === null) {
    reasons.push('无授权');
  } else if (revoked) {
    reasons.push('无授权：策略已撤销');
  } else if (commands.length === 0) {
    reasons.push('不可代批：没有命令');
  } else {
    if (commandViews.some((view) => !view.granted)) {
      reasons.push('不可代批：命令不在授权集合内');
    }
    if (forbiddenCommands.length > 0) {
      reasons.push(
        `不可代批：包含禁止代批的命令（${forbiddenCommands
          .map((view) => view.type)
          .join('、')}）`,
      );
    }
    if (blocking !== null && blocking > 0) {
      reasons.push(`不可代批：提案检查存在 blocking（${blocking}）`);
    }
    if (commandBudget.exceeded) {
      reasons.push(
        `不可代批：命令数超出预算（${commandBudget.used}/${commandBudget.max ?? 0}）`,
      );
    }
    if (approvalBudget !== null && approvalBudget.exhausted) {
      reasons.push(
        `不可代批：批准预算已用尽（${approvalBudget.used}/${approvalBudget.max}）`,
      );
    }
  }

  const summary =
    reasons.length > 0
      ? reasons[0]!
      : `可代批：${grants.join('、')}，${commandBudget.used}/${commandBudget.max ?? 0} 条命令，预算 ${approvalBudget?.used ?? 0}/${approvalBudget?.max ?? 0}`;

  return {
    projectId: state.project.id,
    revision: state.project.revision,
    policy,
    authorized,
    revoked,
    canDelegate: reasons.length === 0,
    grants,
    commands: commandViews,
    forbiddenCommands,
    blocking,
    commandBudget,
    approvalBudget,
    reasons,
    summary,
  };
}

/** plan.approved 里 delegatedBy 的策略来源；字段与 ProposalDelegatedBy 一致。 */
export interface DelegationApprovalSource {
  policyId: string;
  grantCodes: DelegationGrantCode[];
  policyEventId: string;
}

/** 一次可代批的批准：来源 + 固定以「代批」开头的 reason。 */
export interface DelegatedApproval {
  source: DelegationApprovalSource;
  reason: string;
}

/**
 * 代批守卫的唯一判断入口：所有守卫通过时返回批准来源，否则返回 null。
 *
 * 纯只读：不修改 state、不写事件、不改 revision。守卫失败不抛错
 * （命令本身的非法输入仍由 evaluateDelegation fail fast），调用方只需回退为普通提案。
 */
export function delegatedApprovalFor(
  state: ProjectState,
  proposal: DelegationProposalLike,
): DelegatedApproval | null {
  const evaluation = evaluateDelegation(state, proposal);
  if (!evaluation.canDelegate || evaluation.policy === null) return null;
  const grantCodes = [...evaluation.grants];
  if (grantCodes.length === 0) return null;
  return {
    source: {
      policyId: evaluation.policy.policyId,
      grantCodes,
      policyEventId: evaluation.policy.eventId,
    },
    reason: `代批：${grantCodes.join('、')}（策略 ${evaluation.policy.policyId}）`,
  };
}

// ---------------------------------------------------------------------------
// delegation/v1：监督台账与影响预览（只读）
// ---------------------------------------------------------------------------

/** 台账协议版本；与策略投影同属委派读面，但字段一旦发布同样只能新增。 */
export const DELEGATION_LEDGER_SCHEMA_VERSION = 'delegation/v1' as const;

/**
 * 台账固定输出上限：事件流可以无限长，输出必须有界。
 * 截断只影响展示，全量计数始终单独给出。
 */
export const DELEGATION_LEDGER_POLICY_LIMIT = 20;
export const DELEGATION_LEDGER_APPROVAL_LIMIT = 20;
export const DELEGATION_LEDGER_PREVIEW_LIMIT = 20;
export const DELEGATION_LEDGER_HINT_REF_LIMIT = 5;

/** 预算「将尽」的启发式阈值：剩余不超过上限的 1/5（至少 1）。 */
function budgetNearlyExhausted(budget: DelegationApprovalBudget): boolean {
  if (budget.exhausted) return false;
  return budget.remaining <= Math.max(1, Math.floor(budget.max / 5));
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * 全部委派策略事件，最新在前（revision 降序，同 revision 按 policyId、eventId 升序）。
 * 只读：不改 state、不写事件。
 */
export function delegationPolicyHistory(state: ProjectState): DelegationPolicyRecord[] {
  const records: DelegationPolicyRecord[] = [];
  for (const event of state.events) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    if (event.type !== DELEGATION_POLICY_RECORDED_EVENT_TYPE) continue;
    const record = delegationPolicyRecordOfEvent(event);
    if (record !== null) records.push(record);
  }
  records.sort(
    (left, right) =>
      right.projectRevision - left.projectRevision ||
      compareText(left.policyId, right.policyId) ||
      compareText(left.eventId, right.eventId),
  );
  return records;
}

/** 台账里的一条策略历史；字段来自事件事实，不复制实体状态。 */
export interface DelegationPolicyHistoryEntry {
  policyId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
  grants: DelegationGrantCode[];
  maxCommands: number;
  maxApprovals: number;
  reason: string;
  /** 空授权即撤销。 */
  revoked: boolean;
  /** 是否为当前有效策略（最新一条）。 */
  current: boolean;
}

/** 当前策略的预算读面：批准预算 + 单份提案命令上限。 */
export interface DelegationLedgerBudget extends DelegationApprovalBudget {
  /** 当前策略是否仍有非空授权；撤销后预算不再生效。 */
  active: boolean;
  /** 单份提案的命令上限。 */
  maxCommands: number;
}

/** 一次带代批来源的批准；批准与应用 revision 分开记录。 */
export interface DelegationApprovalEntry {
  proposalId: string;
  planId: string;
  policyId: string;
  policyEventId: string;
  grantCodes: DelegationGrantCode[];
  /** 提案命令数。 */
  commandCount: number;
  /** 固定顺序的命令摘要：`type×count`，类型按字典序。 */
  commandSummary: string;
  approvalEventId: string;
  approvalRevision: number;
  approvedAt: string;
  /** 应用 revision；未应用为 null。 */
  appliedRevision: number | null;
  /** 提案当前状态（由提案投影给出）。 */
  status: ProposalStatus;
  /** 是否已应用（appliedRevision 非 null）。 */
  applied: boolean;
}

/** 启发式提示：明确标记 heuristic，不作为门禁结论。 */
export interface DelegationLedgerHint {
  code:
    | 'budget_exhausted'
    | 'budget_low'
    | 'delegated_not_applied'
    | 'post_revoke_unsupervised';
  /** 固定标记：提示是启发式的，不是授权或拒绝的依据。 */
  heuristic: true;
  message: string;
  /** 相关数量（全量，不是截断后的）。 */
  count: number;
  /** 相关 id，固定排序、固定上限。 */
  refs: string[];
  refsTruncated: boolean;
}

/** delegation/v1 台账固定输出。 */
export interface DelegationLedgerProjection {
  schemaVersion: typeof DELEGATION_LEDGER_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  /** 当前有效策略；与 delegation-policy/v1 同一投影。 */
  policy: DelegationPolicyRecord | null;
  revoked: boolean;
  grants: DelegationGrantCode[];
  /** 当前策略预算；没有策略时为 null。 */
  budget: DelegationLedgerBudget | null;
  /** 策略历史，最新在前，最多 DELEGATION_LEDGER_POLICY_LIMIT 条。 */
  policyHistory: DelegationPolicyHistoryEntry[];
  policyHistoryTotal: number;
  policyHistoryTruncated: boolean;
  /** 代批历史，最新在前，最多 DELEGATION_LEDGER_APPROVAL_LIMIT 条。 */
  approvals: DelegationApprovalEntry[];
  approvalsTotal: number;
  approvalsTruncated: boolean;
  /** 固定顺序：预算用尽 → 预算将尽 → 代批未应用 → 撤销后未监督。 */
  hints: DelegationLedgerHint[];
  summary: string;
}

function assertProposalList(
  state: ProjectState,
  proposals: readonly ProposalRecord[],
): void {
  if (!Array.isArray(proposals)) {
    throw invalid('proposals 必须是数组', { field: 'proposals' });
  }
  for (const [index, proposal] of proposals.entries()) {
    if (proposal === null || typeof proposal !== 'object') {
      throw invalid(`proposals[${index}] 必须是对象`, { index });
    }
    if (typeof proposal.projectId === 'string' && proposal.projectId !== state.project.id) {
      throw invalid(`proposals[${index}] 不属于当前项目`, {
        index,
        projectId: proposal.projectId,
        expected: state.project.id,
      });
    }
  }
}

/** 命令摘要：总数 + 按类型计数的固定摘要，不复制完整命令。 */
function commandSummaryOf(commands: readonly Command[]): { count: number; summary: string } {
  const counts = new Map<string, number>();
  for (const command of commands) {
    const type =
      command !== null && typeof command === 'object' && typeof command.type === 'string'
        ? command.type
        : 'unknown';
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const summary = [...counts.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([type, count]) => `${type}×${count}`)
    .join('、');
  return { count: commands.length, summary };
}

function ledgerHintRefs(refs: readonly string[]): { refs: string[]; refsTruncated: boolean } {
  return {
    refs: refs.slice(0, DELEGATION_LEDGER_HINT_REF_LIMIT),
    refsTruncated: refs.length > DELEGATION_LEDGER_HINT_REF_LIMIT,
  };
}

/**
 * 构建 delegation/v1 监督台账：策略历史、代批历史、预算与启发式提示。
 *
 * proposals 必须来自 projectProposals(state)（同一提案投影），本函数不自行解析
 * plan.proposed，避免两套提案语义。纯只读：不修改 state、不写事件、不改提案状态。
 */
export function buildDelegationLedger(
  state: ProjectState,
  proposals: readonly ProposalRecord[],
): DelegationLedgerProjection {
  assertProposalList(state, proposals);
  const policyProjection = buildDelegationPolicy(state);
  const history = delegationPolicyHistory(state);
  const currentEventId = policyProjection.policy?.eventId ?? null;

  const policyHistory: DelegationPolicyHistoryEntry[] = history.map((record) => ({
    policyId: record.policyId,
    eventId: record.eventId,
    projectRevision: record.projectRevision,
    recordedAt: record.recordedAt,
    actorId: record.actorId,
    actorType: record.actorType,
    grants: [...record.grants],
    maxCommands: record.maxCommands,
    maxApprovals: record.maxApprovals,
    reason: record.reason,
    revoked: record.grants.length === 0,
    current: record.eventId === currentEventId,
  }));

  const approvals: DelegationApprovalEntry[] = proposals
    .filter(
      (proposal) =>
        proposal.resolution !== null &&
        proposal.resolution.decision === 'approve' &&
        proposal.resolution.delegatedBy !== null,
    )
    .map((proposal) => {
      const resolution = proposal.resolution!;
      const source = resolution.delegatedBy!;
      const commandSummary = commandSummaryOf(proposal.commands);
      return {
        proposalId: proposal.proposalId,
        planId: proposal.planId,
        policyId: source.policyId,
        policyEventId: source.policyEventId,
        grantCodes: [...source.grantCodes],
        commandCount: commandSummary.count,
        commandSummary: commandSummary.summary,
        approvalEventId: resolution.eventId,
        approvalRevision: resolution.projectRevision,
        approvedAt: resolution.resolvedAt,
        appliedRevision: proposal.appliedRevision,
        status: proposal.status,
        applied: proposal.appliedRevision !== null,
      };
    })
    .sort(
      (left, right) =>
        right.approvalRevision - left.approvalRevision ||
        compareText(left.proposalId, right.proposalId),
    );

  const budget: DelegationLedgerBudget | null =
    policyProjection.budget === null
      ? null
      : {
          ...policyProjection.budget,
          active: policyProjection.grants.length > 0,
          maxCommands: policyProjection.policy?.maxCommands ?? 0,
        };

  const hints: DelegationLedgerHint[] = [];
  if (budget !== null && budget.active) {
    if (budget.exhausted) {
      hints.push({
        code: 'budget_exhausted',
        heuristic: true,
        message: `批准预算已用尽（${budget.used}/${budget.max}）：后续提案不会代批`,
        count: budget.used,
        ...ledgerHintRefs([]),
      });
    } else if (budgetNearlyExhausted(budget)) {
      hints.push({
        code: 'budget_low',
        heuristic: true,
        message: `批准预算将尽（剩余 ${budget.remaining}/${budget.max}）`,
        count: budget.remaining,
        ...ledgerHintRefs([]),
      });
    }
  }

  const notApplied = approvals.filter(
    (entry) => entry.status === 'approved' && entry.appliedRevision === null,
  );
  if (notApplied.length > 0) {
    hints.push({
      code: 'delegated_not_applied',
      heuristic: true,
      message: `代批已批准但未应用：${notApplied.length} 份`,
      count: notApplied.length,
      ...ledgerHintRefs(notApplied.map((entry) => entry.proposalId)),
    });
  }

  if (policyProjection.revoked && policyProjection.policy !== null) {
    const revokeRevision = policyProjection.policy.projectRevision;
    const unsupervised = proposals
      .filter(
        (proposal) =>
          proposal.status === 'proposed' && proposal.projectRevision > revokeRevision,
      )
      .sort(
        (left, right) =>
          left.projectRevision - right.projectRevision ||
          compareText(left.proposalId, right.proposalId),
      );
    if (unsupervised.length > 0) {
      hints.push({
        code: 'post_revoke_unsupervised',
        heuristic: true,
        message: `撤销后仍有 ${unsupervised.length} 份未监督提案`,
        count: unsupervised.length,
        ...ledgerHintRefs(unsupervised.map((proposal) => proposal.proposalId)),
      });
    }
  }

  const policyHistoryTotal = policyHistory.length;
  const approvalsTotal = approvals.length;
  const summary =
    policyProjection.policy === null
      ? `无授权（历史策略 ${policyHistoryTotal} 条，代批 ${approvalsTotal} 次）`
      : policyProjection.revoked
        ? `无授权：策略已撤销（历史策略 ${policyHistoryTotal} 条，代批 ${approvalsTotal} 次）`
        : `授权：${policyProjection.grants.join('、')}，预算 ${
            budget?.used ?? 0
          }/${budget?.max ?? 0}（剩余 ${budget?.remaining ?? 0}），代批 ${approvalsTotal} 次`;

  return {
    schemaVersion: DELEGATION_LEDGER_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    policy: policyProjection.policy,
    revoked: policyProjection.revoked,
    grants: [...policyProjection.grants],
    budget,
    policyHistory: policyHistory.slice(0, DELEGATION_LEDGER_POLICY_LIMIT),
    policyHistoryTotal,
    policyHistoryTruncated: policyHistoryTotal > DELEGATION_LEDGER_POLICY_LIMIT,
    approvals: approvals.slice(0, DELEGATION_LEDGER_APPROVAL_LIMIT),
    approvalsTotal,
    approvalsTruncated: approvalsTotal > DELEGATION_LEDGER_APPROVAL_LIMIT,
    hints,
    summary,
  };
}

// ---------------------------------------------------------------------------
// 影响预览：假设策略对历史提案重放（只读，不落库）
// ---------------------------------------------------------------------------

/** 预览输入：与 record_delegation_policy 同字段，但不写原因、不产生事件。 */
export interface DelegationPreviewInput {
  grants: unknown;
  maxCommands: unknown;
  maxApprovals: unknown;
}

/** 一份在假设策略下会被代批的历史提案。 */
export interface DelegationPreviewMatch {
  proposalId: string;
  planId: string;
  commandCount: number;
  /** 命中的授权码并集，固定顺序。 */
  grantCodes: DelegationGrantCode[];
  /** 这次代批消耗后的剩余批准预算。 */
  remainingAfter: number;
  /** 提案当前状态，仅供定位；预览不改变它。 */
  status: ProposalStatus;
}

/** delegation/v1 影响预览固定输出。 */
export interface DelegationPreview {
  schemaVersion: typeof DELEGATION_LEDGER_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  /** 固定标记：策略是假设的，没有落库。 */
  hypothetical: true;
  policy: {
    grants: DelegationGrantCode[];
    maxCommands: number;
    maxApprovals: number;
  };
  /** 参与重放的历史提案总数。 */
  total: number;
  /** 会被代批的提案数（全量）。 */
  matched: number;
  /** 命中明细，按提案时间正序，最多 DELEGATION_LEDGER_PREVIEW_LIMIT 条。 */
  matches: DelegationPreviewMatch[];
  matchesTruncated: boolean;
  /** 重放后的批准预算。 */
  budget: {
    max: number;
    used: number;
    remaining: number;
    exhausted: boolean;
  };
  summary: string;
}

/**
 * 若采用给定策略，历史提案中哪些会被代批。
 *
 * 重放规则与真实代批守卫同口径：命令全部被授权码覆盖、无禁止命令、
 * check.blocking 为 0、命令数不超过 maxCommands、批准预算未用尽；
 * 按提案时间正序消耗预算。预览是反事实：不读取当前策略与当前预算，
 * 同一事件流与同一参数输出稳定。纯只读：不改变任何提案状态。
 */
export function previewDelegation(
  state: ProjectState,
  input: DelegationPreviewInput,
  proposals: readonly ProposalRecord[],
): DelegationPreview {
  assertProposalList(state, proposals);
  // 复用命令层的同一归一；reason 只是占位，不进入结果。
  const normalized = normalizeDelegationPolicyInput({ ...input, reason: 'preview' });
  const grantSet = new Set(normalized.grants);
  const ordered = [...proposals].sort(
    (left, right) =>
      left.projectRevision - right.projectRevision ||
      compareText(left.proposalId, right.proposalId),
  );

  const matches: DelegationPreviewMatch[] = [];
  let used = 0;
  for (const proposal of ordered) {
    const coverage = commandCoverage(proposal.commands, grantSet);
    const forbidden = coverage.filter((entry) => entry.forbidden);
    const remaining = normalized.maxApprovals - used;
    const blocked =
      coverage.length === 0 ||
      coverage.some((entry) => entry.grants.length === 0) ||
      forbidden.length > 0 ||
      proposal.check.blocking > 0 ||
      coverage.length > normalized.maxCommands ||
      remaining <= 0;
    if (blocked) continue;
    used += 1;
    matches.push({
      proposalId: proposal.proposalId,
      planId: proposal.planId,
      commandCount: coverage.length,
      grantCodes: DELEGATION_GRANT_CODES.filter((code) =>
        coverage.some((entry) => entry.grants.includes(code)),
      ),
      remainingAfter: normalized.maxApprovals - used,
      status: proposal.status,
    });
  }

  const total = ordered.length;
  const matched = matches.length;
  const shown = matches.slice(0, DELEGATION_LEDGER_PREVIEW_LIMIT);
  return {
    schemaVersion: DELEGATION_LEDGER_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    hypothetical: true,
    policy: {
      grants: [...normalized.grants],
      maxCommands: normalized.maxCommands,
      maxApprovals: normalized.maxApprovals,
    },
    total,
    matched,
    matches: shown,
    matchesTruncated: matched > shown.length,
    budget: {
      max: normalized.maxApprovals,
      used,
      remaining: normalized.maxApprovals - used,
      exhausted: used >= normalized.maxApprovals,
    },
    summary: `若采用该策略，历史 ${total} 份提案中 ${matched} 份会被代批`,
  };
}
