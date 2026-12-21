import { containingVersionId } from './brief.js';
import { changeOfEvent } from './changes.js';
import {
  deliveryDecisionOfEvent,
  deliveryShipStatus,
} from './delivery.js';
import { DomainError } from './errors.js';
import { findingResolutionOfEvent, projectFindings } from './findings.js';
import { buildInquiries, type InquiryEntry } from './inquiry.js';
import { planMetaOfEvent } from './plan.js';
import { projectProposals } from './proposal.js';
import { projectReviews } from './review.js';
import {
  isRiskReviewDate,
  projectRiskDispositions,
  riskDispositionLabel,
  riskDispositionOfEvent,
} from './risk.js';
import { RISK_ITEM_TYPE } from './types.js';
import type {
  DomainEvent,
  ItemRecord,
  ProjectState,
  ProposalRecord,
  RiskDispositionRecord,
  VersionRecord,
} from './types.js';

/**
 * 增量包 catchup/v1：自某个 revision 以来「发生了什么」的只读投影。
 *
 * 只回答窗口 `(sinceRevision, currentRevision]` 内的增量：
 * - 固定分节顺序（work、judgment、acceptance、risk、agent、delivery、promise），固定 code；
 * - 同一 `section + code + entityId` 合并一条，保留首末 revision；
 * - 读不懂的事件只计入 unknown，不推断语义；
 * - 不重算 inbox 的严重度或关闭方式：severity 是这里固定的注意力级别，
 *   next 只按固定优先级表搬运既有 CLI 出口。
 */
export const CATCHUP_SCHEMA_VERSION = 'catchup/v1' as const;

/** 固定分节顺序；后续分节只追加，不改变已有顺序。 */
export type CatchupSection =
  | 'work'
  | 'judgment'
  | 'acceptance'
  | 'risk'
  | 'agent'
  | 'delivery'
  | 'promise';

export const CATCHUP_SECTIONS: readonly CatchupSection[] = [
  'work',
  'judgment',
  'acceptance',
  'risk',
  'agent',
  'delivery',
  'promise',
];

/** 注意力级别；只用于 next 排序，不是门禁。 */
export type CatchupSeverity = 'blocking' | 'warning' | 'info';

export const CATCHUP_SEVERITIES: readonly CatchupSeverity[] = [
  'blocking',
  'warning',
  'info',
];

/** work 分节的固定 code。 */
export type CatchupWorkCode =
  | 'item_completed'
  | 'item_reopened'
  | 'item_cancelled'
  | 'progress_regressed';

/** 固定 code 顺序即同一分节内的输出顺序。 */
export const CATCHUP_WORK_CODES: readonly CatchupWorkCode[] = [
  'item_completed',
  'item_reopened',
  'item_cancelled',
  'progress_regressed',
];

/** judgment 分节的固定 code。 */
export type CatchupJudgmentCode =
  | 'proposal_pending'
  | 'proposal_approved'
  | 'proposal_rejected'
  | 'proposal_applied'
  | 'inquiry_opened'
  | 'inquiry_answered'
  | 'review_rejected'
  | 'review_approved'
  | 'finding_resolved';

/** 固定 code 顺序即同一分节内的输出顺序。 */
export const CATCHUP_JUDGMENT_CODES: readonly CatchupJudgmentCode[] = [
  'proposal_pending',
  'proposal_approved',
  'proposal_rejected',
  'proposal_applied',
  'inquiry_opened',
  'inquiry_answered',
  'review_rejected',
  'review_approved',
  'finding_resolved',
];

/** acceptance 分节的固定 code：只看验收事实的明确字段。 */
export type CatchupAcceptanceCode =
  | 'criterion_reset'
  | 'check_failed'
  | 'check_regressed'
  | 'check_stale_after_change'
  | 'evidence_submitted';

/** 固定 code 顺序即同一分节内的输出顺序。 */
export const CATCHUP_ACCEPTANCE_CODES: readonly CatchupAcceptanceCode[] = [
  'criterion_reset',
  'check_failed',
  'check_regressed',
  'check_stale_after_change',
  'evidence_submitted',
];

/** risk 分节的固定 code。 */
export type CatchupRiskCode =
  | 'risk_opened'
  | 'risk_disposed'
  | 'risk_review_overdue'
  | 'risk_closed';

/** 固定 code 顺序即同一分节内的输出顺序。 */
export const CATCHUP_RISK_CODES: readonly CatchupRiskCode[] = [
  'risk_opened',
  'risk_disposed',
  'risk_review_overdue',
  'risk_closed',
];

/** agent 分节的固定 code：每个 actor 的每类动作一条。 */
export type CatchupAgentCode =
  | 'plan_proposed'
  | 'plan_approved'
  | 'plan_rejected'
  | 'round_opened'
  | 'round_closed'
  | 'work_claimed'
  | 'lease_released'
  | 'change_recorded'
  | 'verification_recorded'
  | 'challenge_recorded';

/** 固定 code 顺序即同一分节内的输出顺序。 */
export const CATCHUP_AGENT_CODES: readonly CatchupAgentCode[] = [
  'plan_proposed',
  'plan_approved',
  'plan_rejected',
  'round_opened',
  'round_closed',
  'work_claimed',
  'lease_released',
  'change_recorded',
  'verification_recorded',
  'challenge_recorded',
];

/** delivery 分节的固定 code。 */
export type CatchupDeliveryCode =
  | 'ship_recorded'
  | 'hold_recorded'
  | 'ship_missing'
  | 'ship_stale';

/** 固定 code 顺序即同一分节内的输出顺序。 */
export const CATCHUP_DELIVERY_CODES: readonly CatchupDeliveryCode[] = [
  'ship_recorded',
  'hold_recorded',
  'ship_missing',
  'ship_stale',
];

/** promise 分节的固定 code。 */
export type CatchupPromiseCode =
  | 'alignment_recorded'
  | 'scope_changed'
  | 'completion_policy_recorded'
  | 'delegation_policy_recorded';

/** 固定 code 顺序即同一分节内的输出顺序。 */
export const CATCHUP_PROMISE_CODES: readonly CatchupPromiseCode[] = [
  'alignment_recorded',
  'scope_changed',
  'completion_policy_recorded',
  'delegation_policy_recorded',
];

export type CatchupCode =
  | CatchupWorkCode
  | CatchupJudgmentCode
  | CatchupAcceptanceCode
  | CatchupRiskCode
  | CatchupAgentCode
  | CatchupDeliveryCode
  | CatchupPromiseCode;

/** 每个分节的固定 code 表。 */
export const CATCHUP_CODES: Readonly<
  Record<CatchupSection, readonly CatchupCode[]>
> = {
  work: CATCHUP_WORK_CODES,
  judgment: CATCHUP_JUDGMENT_CODES,
  acceptance: CATCHUP_ACCEPTANCE_CODES,
  risk: CATCHUP_RISK_CODES,
  agent: CATCHUP_AGENT_CODES,
  delivery: CATCHUP_DELIVERY_CODES,
  promise: CATCHUP_PROMISE_CODES,
};

/** next 最多条数：先看最需要关注的三条，完整增量仍在 entries 里。 */
export const CATCHUP_NEXT_LIMIT = 3;

/** agent 分节每条最多保留的 eventIds；超出时消息显式标注截断，计数不丢。 */
export const CATCHUP_EVENT_IDS_LIMIT = 10;

/**
 * 固定严重度映射：只表达注意力，不复刻 inbox 规则。
 *
 * warning：需要人看一眼或处理；info：已经发生、知晓即可。
 */
const CATCHUP_SEVERITY: Record<CatchupCode, CatchupSeverity> = {
  item_completed: 'info',
  item_reopened: 'warning',
  item_cancelled: 'info',
  progress_regressed: 'warning',
  proposal_pending: 'warning',
  proposal_approved: 'info',
  proposal_rejected: 'warning',
  proposal_applied: 'info',
  inquiry_opened: 'warning',
  inquiry_answered: 'info',
  review_rejected: 'warning',
  review_approved: 'info',
  finding_resolved: 'info',
  criterion_reset: 'warning',
  check_failed: 'warning',
  check_regressed: 'warning',
  check_stale_after_change: 'warning',
  evidence_submitted: 'info',
  risk_opened: 'warning',
  risk_disposed: 'info',
  risk_review_overdue: 'warning',
  risk_closed: 'info',
  plan_proposed: 'info',
  plan_approved: 'info',
  plan_rejected: 'info',
  round_opened: 'info',
  round_closed: 'info',
  work_claimed: 'info',
  lease_released: 'info',
  change_recorded: 'info',
  verification_recorded: 'info',
  challenge_recorded: 'info',
  ship_recorded: 'info',
  hold_recorded: 'warning',
  ship_missing: 'blocking',
  ship_stale: 'warning',
  alignment_recorded: 'info',
  scope_changed: 'warning',
  completion_policy_recorded: 'info',
  delegation_policy_recorded: 'info',
};

/** next 的一条固定优先级：severity → 分节顺序 → code 顺序。 */
export interface CatchupNextPriority {
  severity: CatchupSeverity;
  section: CatchupSection;
  code: CatchupCode;
}

/**
 * next 的固定优先级表。
 *
 * 表由 severity、CATCHUP_SECTIONS 与各节 CATCHUP_CODES 机械生成：
 * 先 severity，再分节，再 code；同一键内只按 lastRevision 倒序。
 * 不在这里新增推荐语义，也不复制 inbox 规则。
 */
export const CATCHUP_NEXT_PRIORITY: readonly CatchupNextPriority[] = (() => {
  const table: CatchupNextPriority[] = [];
  for (const severity of CATCHUP_SEVERITIES) {
    for (const section of CATCHUP_SECTIONS) {
      for (const code of CATCHUP_CODES[section]) {
        if (CATCHUP_SEVERITY[code] !== severity) continue;
        table.push({ severity, section, code });
      }
    }
  }
  return table;
})();

const CATCHUP_NEXT_RANK: ReadonlyMap<string, number> = new Map(
  CATCHUP_NEXT_PRIORITY.map((entry, index) => [
    `${entry.section}\u0000${entry.code}`,
    index,
  ]),
);

/** 一条窗口内增量；id 即合并键 `section:code:entityId`。 */
export interface CatchupEntry {
  id: string;
  section: CatchupSection;
  code: CatchupCode;
  severity: CatchupSeverity;
  message: string;
  entityId: string;
  /** 实体当前名称；无法解析时为 null，绝不猜。 */
  entityName: string | null;
  /** 合并进本条的窗口事件 id，按 revision / 事件顺序。 */
  eventIds: string[];
  /** 合并事件的最小 revision。 */
  firstRevision: number;
  /** 合并事件的最大 revision。 */
  lastRevision: number;
  /** 关闭提示：只搬运既有 CLI 命令。 */
  nextStep: string;
}

/** next 条目：与 entries 同构，另给出 `command` / `todo` 恰好一个。 */
export interface CatchupNext extends CatchupEntry {
  /** 可执行且非不可逆的命令；没有时为 null。 */
  command: string | null;
  /** 没有可执行命令时的待办说明；有 command 时为 null。 */
  todo: string | null;
}

/** 一个分节的截断结果；entries 为空时显式空数组。 */
export interface CatchupSectionResult {
  section: CatchupSection;
  entries: CatchupEntry[];
  /** 截断前条目数。 */
  total: number;
  truncated: boolean;
}

/** 窗口元信息：起点不含、终点含。 */
export interface CatchupWindow {
  sinceRevision: number;
  currentRevision: number;
  /** 窗口内本项目事件总数（含未归类事件）。 */
  eventCount: number;
}

/**
 * 显式未知：窗口内没有进入任何固定 code 的事件。
 *
 * 只计数并列出事件类型（固定字典序），不推断它们代表什么。
 */
export interface CatchupUnknown {
  unclassifiedEvents: number;
  unclassifiedTypes: string[];
}

/** catchup/v1 固定输出。 */
export interface Catchup {
  schemaVersion: typeof CATCHUP_SCHEMA_VERSION;
  /** 由调用方注入；默认取 project.updatedAt，不读墙钟。 */
  generatedAt: string;
  /** 复核点比较用的今天；由调用方注入，默认取 project.updatedAt 的日期部分。 */
  today: string;
  projectId: string;
  revision: number;
  /** --version 过滤时为目标版本 id；否则 null。 */
  versionId: string | null;
  window: CatchupWindow;
  /** 固定分节顺序 work、judgment、acceptance、risk、agent、delivery、promise。 */
  sections: Record<CatchupSection, CatchupSectionResult>;
  unknown: CatchupUnknown;
  /** 按严重度 / 分节 / code / lastRevision 取前 CATCHUP_NEXT_LIMIT 条。 */
  next: CatchupNext[];
}

export interface BuildCatchupOptions {
  /** 窗口起点（不含）；必须是 0~当前 revision 的整数。 */
  sinceRevision: number;
  /** 只保留该版本范围内（或项目级）的条目；id 或唯一名称。 */
  versionId?: string;
  /** 每节条目上限；必须是正整数，省略表示不截断。 */
  limit?: number;
  /** 由调用方注入；省略时取 state.project.updatedAt，保证纯函数不读系统时钟。 */
  generatedAt?: string;
  /**
   * 复核点比较用的今天（YYYY-MM-DD）；省略时取 state.project.updatedAt 的日期部分。
   * 与 generatedAt 一样由调用方注入，绝不读取系统时钟。
   */
  today?: string;
}

interface CatchupGroup {
  section: CatchupSection;
  code: CatchupCode;
  entityId: string;
  entityName: string | null;
  message: string;
  eventIds: string[];
  firstRevision: number;
  lastRevision: number;
}

interface CatchupCandidate {
  section: CatchupSection;
  code: CatchupCode;
  entityId: string;
  entityName: string | null;
  message: string;
  /** 条目归属版本；null 表示项目级 / 无法确定。 */
  versionId: string | null;
  event: DomainEvent;
}

function nextRankOf(entry: Pick<CatchupEntry, 'section' | 'code'>): number {
  return (
    CATCHUP_NEXT_RANK.get(`${entry.section}\u0000${entry.code}`) ??
    CATCHUP_NEXT_PRIORITY.length
  );
}

/** 已确立的不可逆 CLI 动作：next 永不把它们当推荐命令。 */
const CATCHUP_IRREVERSIBLE_HINT = /\brdhub (?:complete|cancel|delete|reopen|apply)\b/;

function isIrreversibleHint(text: string): boolean {
  return CATCHUP_IRREVERSIBLE_HINT.test(text);
}

/** next 的提示先去掉不可逆命令，再决定 command / todo；不改分节里的原始提示。 */
function safeNextStepOf(entry: CatchupEntry): string {
  const segments = entry.nextStep
    .split(/[；;]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && !isIrreversibleHint(segment));
  return segments.length === 0
    ? '由人在案件 / 判断台确认下一步'
    : segments.join('；');
}

/** 只有第一段是完整、可执行且非不可逆的 rdhub 命令时才算 command。 */
function commandOfNextStep(nextStep: string): string | null {
  const first = nextStep.split('；')[0]?.trim() ?? '';
  if (!first.startsWith('rdhub ')) return null;
  if (/[<\[\]|]|\.\.\./.test(first)) return null;
  if (isIrreversibleHint(first)) return null;
  return first;
}

/** next 条目：command / todo 恰好一个非空，eventIds 独立复制。 */
function nextEntryOf(entry: CatchupEntry): CatchupNext {
  const nextStep = safeNextStepOf(entry);
  const command = commandOfNextStep(nextStep);
  return {
    ...entry,
    nextStep,
    command,
    todo: command === null ? nextStep : null,
    eventIds: [...entry.eventIds],
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function codeRank(section: CatchupSection, code: CatchupCode): number {
  return CATCHUP_CODES[section].indexOf(code);
}

function compareEvents(a: DomainEvent, b: DomainEvent): number {
  return a.projectRevision - b.projectRevision || compareText(a.eventId, b.eventId);
}

function nonEmptyText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function entityLabel(name: string | null, id: string): string {
  return name ?? id;
}

/**
 * 版本解析：先按 id，再按唯一名称。
 * 不存在 → NODE_NOT_FOUND；重名 → DUPLICATE 并列出候选，绝不猜一个。
 */
function resolveVersion(state: ProjectState, target: string): VersionRecord {
  const byId = state.versions[target];
  if (byId) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, {
      target,
      deleted: true,
    });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((a, b) => compareText(a.id, b.id));
  if (matches.length === 1) return matches[0] as VersionRecord;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
}

/** 问询版本归属：与 inbox / brief 的范围口径一致，只按实体归属确定。 */
function inquiryVersionId(state: ProjectState, inquiry: InquiryEntry): string | null {
  switch (inquiry.scope) {
    case 'project':
      return null;
    case 'version':
      return inquiry.scopeId;
    case 'item':
      return inquiry.scopeId === null ? null : containingVersionId(state, inquiry.scopeId);
    case 'goal': {
      const goal = inquiry.scopeId === null ? undefined : state.goals?.[inquiry.scopeId];
      return goal !== undefined && goal.scope === 'version' ? goal.versionId : null;
    }
    case 'system':
      return null;
  }
}

/**
 * 关闭提示：只搬运既有 CLI 命令，不新增命令，也不复刻 inbox 的关闭方式。
 */
function nextStepOf(
  code: CatchupCode,
  entityId: string,
  entityName: string | null,
): string {
  const ref = entityLabel(entityName, entityId);
  switch (code) {
    case 'item_completed':
      return `rdhub brief ${ref} 查看完成事实；返工由人决定：rdhub reopen ${ref} --reason <原因>`;
    case 'item_reopened':
      return `rdhub brief ${ref} 查看返工范围；完成后由人确认：rdhub complete ${ref}`;
    case 'item_cancelled':
      return `rdhub show ${entityId}`;
    case 'progress_regressed':
      return `rdhub brief ${ref}；重新评估后 rdhub progress ${ref} <0-100>`;
    case 'proposal_pending':
      return `rdhub plan approve ${entityId} 或 rdhub plan reject ${entityId} --reason <原因>`;
    case 'proposal_approved':
      return `rdhub plan proposals 查看已批准提案；由人确认后应用：rdhub plan apply ${entityId}`;
    case 'proposal_rejected':
      return 'rdhub plan propose <计划文件> --reason <原因>';
    case 'proposal_applied':
      return 'rdhub plan proposals 查看提案状态';
    case 'inquiry_opened':
      return `rdhub inquiry answer ${entityId} --option <n>|--text <回答> --reason <原因>`;
    case 'inquiry_answered':
      return 'rdhub inquiries --status answered 查看回答';
    case 'review_rejected':
      return `rdhub review ${ref}；修订后 rdhub review record ${ref} --verdict approve --reason <原因>`;
    case 'review_approved':
      return `rdhub brief ${ref} 查看审查结论；完成由人确认：rdhub complete ${ref}`;
    case 'finding_resolved':
      return 'rdhub findings --status resolved';
    case 'criterion_reset':
      return `rdhub brief ${ref} 核对条件；重新提交证据后 rdhub criterion met ${ref} <条件 id>`;
    case 'check_failed':
      return `rdhub check ${ref} --criterion <条件 id>；修复后重跑`;
    case 'check_regressed':
      return `rdhub check ${ref} --criterion <条件 id>；对比上次通过结果，修复后重跑`;
    case 'check_stale_after_change':
      return `rdhub check ${ref} --criterion <条件 id>；改动 / 重开后重跑再下结论`;
    case 'evidence_submitted':
      return `rdhub brief ${ref} 查看证据与验收结论`;
    case 'risk_opened':
      return `rdhub risk dispose ${ref} accept|mitigate|watch --reason <原因> [--review-at YYYY-MM-DD]`;
    case 'risk_disposed':
      return `rdhub risk review 查看复核点；到期前重新处置：rdhub risk dispose ${ref} ...`;
    case 'risk_review_overdue':
      return `rdhub risk dispose ${ref} accept|mitigate|watch --reason <原因> --review-at YYYY-MM-DD`;
    case 'risk_closed':
      return `rdhub show ${entityId}`;
    case 'plan_proposed':
      return 'rdhub plan proposals 查看待批准提案';
    case 'plan_approved':
      return 'rdhub plan proposals 查看已批准提案';
    case 'plan_rejected':
      return 'rdhub plan proposals 查看驳回原因';
    case 'round_opened':
      return 'rdhub inbox 查看开放回合';
    case 'round_closed':
      return 'rdhub inbox 查看回合摘要';
    case 'work_claimed':
      return 'rdhub work leases 查看有效租约';
    case 'lease_released':
      return 'rdhub work leases 查看租约状态';
    case 'change_recorded':
      return 'rdhub changes 查看最近改动';
    case 'verification_recorded':
      return 'rdhub inbox 查看验证结论';
    case 'challenge_recorded':
      return 'rdhub inbox 查看反证结论';
    case 'ship_recorded':
      return `rdhub delivery ${ref} 查看交付审查`;
    case 'hold_recorded':
      return `rdhub delivery ${ref} 查看交付审查；确认交付由人重新裁决：rdhub delivery record ${ref} ship --reason <原因>`;
    case 'ship_missing':
      return `rdhub delivery ${ref} 查看交付审查；由人裁决：rdhub delivery record ${ref} ship|hold --reason <原因>`;
    case 'ship_stale':
      return `rdhub delivery ${ref} 查看交付审查；针对当前 revision 重新裁决：rdhub delivery record ${ref} ship|hold --reason <原因>`;
    case 'alignment_recorded':
      return `rdhub align ${ref} 查看对账；修订：rdhub align record <文件>`;
    case 'scope_changed':
      return `rdhub scope ${ref} 查看范围决定；需要调整：rdhub scope record ${ref} --from <文件>`;
    case 'completion_policy_recorded':
      return `rdhub policy ${ref} 查看完成策略`;
    case 'delegation_policy_recorded':
      return 'rdhub authority 查看委派授权';
  }
}

/** 工作分节：只读 item.* 事件；进度只有明确回退才算增量，其余留给 unknown。 */
function classifyWork(state: ProjectState, event: DomainEvent): CatchupCandidate | null {
  if (event.nodeId === null) return null;
  const item = state.items[event.nodeId];
  const name = item?.name ?? null;
  const versionId = containingVersionId(state, event.nodeId);
  const base = {
    section: 'work' as const,
    entityId: event.nodeId,
    entityName: name,
    versionId,
    event,
  };
  const label = entityLabel(name, event.nodeId);
  switch (event.type) {
    case 'item.completed':
      return { ...base, code: 'item_completed', message: `事项「${label}」已完成` };
    case 'item.reopened':
      return { ...base, code: 'item_reopened', message: `事项「${label}」已重开` };
    case 'item.cancelled':
      return { ...base, code: 'item_cancelled', message: `事项「${label}」已取消` };
    case 'item.progress_changed': {
      const from = event.payload['from'];
      const to = event.payload['to'];
      if (typeof from !== 'number' || typeof to !== 'number' || !(to < from)) return null;
      return {
        ...base,
        code: 'progress_regressed',
        message: `事项「${label}」进度回退：${from} → ${to}`,
      };
    }
    default:
      return null;
  }
}

interface JudgmentContext {
  proposalById: ReadonlyMap<string, ProposalRecord>;
  appliedByPlan: ReadonlyMap<string, ProposalRecord>;
  inquiryById: ReadonlyMap<string, InquiryEntry>;
  findingItemById: ReadonlyMap<string, string | null>;
  reviewItemByEvent: ReadonlyMap<string, string | null>;
}

/**
 * 判断分节：提案 / 问询 / 审查 / 发现。
 *
 * 提案状态复用 proposal.ts 的投影与 appliedRevision，不重写「已应用」判定；
 * 问询、发现复用各自投影的名称与归属，坏 payload 不猜。
 */
function classifyJudgment(
  state: ProjectState,
  event: DomainEvent,
  context: JudgmentContext,
): CatchupCandidate[] {
  const out: CatchupCandidate[] = [];
  const base = {
    section: 'judgment' as const,
    event,
  };

  switch (event.type) {
    case 'plan.proposed':
    case 'plan.approved':
    case 'plan.rejected': {
      const proposalId = nonEmptyText(event.payload['proposalId']);
      if (proposalId === null) break;
      const proposal = context.proposalById.get(proposalId);
      const reason = proposal?.reason ?? proposalId;
      const code: CatchupJudgmentCode =
        event.type === 'plan.proposed'
          ? 'proposal_pending'
          : event.type === 'plan.approved'
            ? 'proposal_approved'
            : 'proposal_rejected';
      const label =
        code === 'proposal_pending'
          ? '待批准'
          : code === 'proposal_approved'
            ? '已批准'
            : '已驳回';
      out.push({
        ...base,
        code,
        entityId: proposalId,
        entityName: null,
        message: `提案「${reason}」${label}（${proposalId}）`,
        versionId: null,
      });
      break;
    }
    case 'inquiry.recorded':
    case 'inquiry.answered': {
      const inquiryId = nonEmptyText(event.payload['inquiryId']);
      if (inquiryId === null) break;
      const inquiry = context.inquiryById.get(inquiryId);
      const question = inquiry?.question ?? inquiryId;
      const code: CatchupJudgmentCode =
        event.type === 'inquiry.recorded' ? 'inquiry_opened' : 'inquiry_answered';
      out.push({
        ...base,
        code,
        entityId: inquiryId,
        entityName: inquiry?.scopeName ?? null,
        message:
          code === 'inquiry_opened'
            ? `问询「${question}」待回答（${inquiryId}）`
            : `问询「${question}」已回答（${inquiryId}）`,
        versionId: inquiry === undefined ? null : inquiryVersionId(state, inquiry),
      });
      break;
    }
    case 'review.recorded': {
      const itemId = context.reviewItemByEvent.get(event.eventId) ?? null;
      if (itemId === null) break;
      const verdict = event.payload['verdict'];
      if (verdict !== 'approve' && verdict !== 'reject') break;
      const name = state.items[itemId]?.name ?? itemId;
      const reason = nonEmptyText(event.payload['reason']);
      out.push({
        ...base,
        code: verdict === 'approve' ? 'review_approved' : 'review_rejected',
        entityId: itemId,
        entityName: name,
        message:
          verdict === 'approve'
            ? `事项「${name}」审查通过`
            : `事项「${name}」审查驳回：${reason ?? '（无原因）'}`,
        versionId: containingVersionId(state, itemId),
      });
      break;
    }
    case 'finding.resolved': {
      const record = findingResolutionOfEvent(event);
      if (record === null || record.findingId === null) break;
      const itemId = context.findingItemById.get(record.findingId) ?? null;
      const itemName = itemId === null ? null : (state.items[itemId]?.name ?? itemId);
      out.push({
        ...base,
        code: 'finding_resolved',
        entityId: record.findingId,
        entityName: itemName,
        message: `发现 ${record.findingId} 已处置：${record.resolution ?? '未知处置'}${
          itemName === null ? '' : `（事项「${itemName}」）`
        }`,
        versionId: itemId === null ? null : containingVersionId(state, itemId),
      });
      break;
    }
    default:
      break;
  }

  // 已应用：只认 proposal 投影里的 appliedRevision，不重新推导「是否已应用」。
  const planId = planMetaOfEvent(event)?.id;
  if (planId !== undefined) {
    const proposal = context.appliedByPlan.get(planId);
    if (proposal !== undefined && event.projectRevision === proposal.appliedRevision) {
      out.push({
        ...base,
        code: 'proposal_applied',
        entityId: proposal.proposalId,
        entityName: null,
        message: `提案「${proposal.reason}」已应用：revision ${proposal.appliedRevision}`,
        versionId: null,
      });
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// acceptance：只认 payload 明确字段；回归必须同事项、同条件
// ---------------------------------------------------------------------------

interface AcceptanceContext {
  /** 窗口内每个「事项 + 条件」的最新检查。 */
  latestCheckByCriterion: ReadonlyMap<string, DomainEvent>;
  /** 窗口内每个事项的最新改动 / 重开锚点。 */
  latestItemAnchor: ReadonlyMap<string, DomainEvent>;
  /** 窗口内每个「事项 + 条件」的最新重置锚点。 */
  latestCriterionAnchor: ReadonlyMap<string, DomainEvent>;
}

/** 逐事件推进的检查历史；只在同一事项、同一条件内比较。 */
interface AcceptanceRun {
  /** 最近一次带明确 passed 的检查。 */
  lastCheck: Map<string, { passed: boolean; revision: number }>;
}

function eventKey(itemId: string, criterionId: string): string {
  return `${itemId}\u0000${criterionId}`;
}

function keepLater(map: Map<string, DomainEvent>, key: string, event: DomainEvent): void {
  const current = map.get(key);
  if (current === undefined || compareEvents(event, current) > 0) map.set(key, event);
}

function criterionIdOf(event: DomainEvent): string | null {
  return nonEmptyText(event.payload['criterionId']);
}

/**
 * 条件重置：与 checks.ts 的时效锚点同口径（resetStatus / created），
 * 外加显式的 from=met 且 to≠met。
 * 只有其它字段变化、状态未变（没有 resetStatus / from / to）的更新不算。
 */
function isCriterionReset(event: DomainEvent): boolean {
  if (event.type !== 'criterion.updated') return false;
  if (event.payload['resetStatus'] === true) return true;
  const from = event.payload['from'];
  const to = event.payload['to'];
  return from === 'met' && typeof to === 'string' && to !== 'met';
}

/** 只从窗口内事件建立先后关系；不读系统时钟，也不看窗口外历史。 */
function acceptanceContextOf(events: readonly DomainEvent[]): AcceptanceContext {
  const latestCheckByCriterion = new Map<string, DomainEvent>();
  const latestItemAnchor = new Map<string, DomainEvent>();
  const latestCriterionAnchor = new Map<string, DomainEvent>();
  for (const event of events) {
    const itemId = event.nodeId;
    if (itemId === null) continue;
    if (event.type === 'criterion.checked') {
      const criterionId = criterionIdOf(event);
      if (criterionId !== null) {
        keepLater(latestCheckByCriterion, eventKey(itemId, criterionId), event);
      }
      continue;
    }
    if (event.type === 'item.reopened') {
      keepLater(latestItemAnchor, itemId, event);
      continue;
    }
    if (event.type === 'change.recorded') {
      const changedItemId = changeOfEvent(event)?.itemId;
      if (changedItemId !== undefined) keepLater(latestItemAnchor, changedItemId, event);
      continue;
    }
    if (event.type === 'criterion.updated' && isCriterionReset(event)) {
      const criterionId = criterionIdOf(event);
      if (criterionId !== null) {
        keepLater(latestCriterionAnchor, eventKey(itemId, criterionId), event);
      }
    }
  }
  return { latestCheckByCriterion, latestItemAnchor, latestCriterionAnchor };
}

function latestAnchorFor(
  context: AcceptanceContext,
  itemId: string,
  criterionId: string,
): DomainEvent | null {
  const candidates: DomainEvent[] = [];
  const itemAnchor = context.latestItemAnchor.get(itemId);
  if (itemAnchor !== undefined) candidates.push(itemAnchor);
  const criterionAnchor = context.latestCriterionAnchor.get(eventKey(itemId, criterionId));
  if (criterionAnchor !== undefined) candidates.push(criterionAnchor);
  if (candidates.length === 0) return null;
  return candidates.reduce((latest, event) => (compareEvents(event, latest) > 0 ? event : latest));
}

function entityNameOf(state: ProjectState, nodeId: string): string | null {
  return state.items[nodeId]?.name ?? state.systems[nodeId]?.name ?? null;
}

function criterionDescriptionOf(
  state: ProjectState,
  nodeId: string,
  criterionId: string,
): string {
  const criterion =
    state.items[nodeId]?.criteria.find((entry) => entry.id === criterionId) ??
    state.systems[nodeId]?.criteria.find((entry) => entry.id === criterionId);
  return criterion?.description ?? criterionId;
}

/**
 * 验收分节：
 * - criterion_reset 只认 from / to / resetStatus；
 * - check_failed 只认 passed=false；
 * - check_regressed 只在同一事项、同一条件内「先通过、后失败」；
 * - check_stale_after_change 只在窗口内最新检查早于之后的改动 / 重开 / 重置；
 * - evidence_submitted 来自 evidence.submitted。
 * 无法证明的事件不报回归，留给 unknown 计数。
 */
function classifyAcceptance(
  state: ProjectState,
  event: DomainEvent,
  context: AcceptanceContext,
  run: AcceptanceRun,
): CatchupCandidate[] {
  const nodeId = event.nodeId;
  if (nodeId === null) return [];
  const entityName = entityNameOf(state, nodeId);
  const base = {
    section: 'acceptance' as const,
    entityId: nodeId,
    entityName,
    versionId: containingVersionId(state, nodeId),
    event,
  };
  const label = entityLabel(entityName, nodeId);
  const out: CatchupCandidate[] = [];

  if (event.type === 'criterion.updated') {
    const criterionId = criterionIdOf(event);
    if (criterionId === null || !isCriterionReset(event)) return [];
    run.lastCheck.delete(eventKey(nodeId, criterionId));
    const description = criterionDescriptionOf(state, nodeId, criterionId);
    const from = event.payload['from'];
    const to = event.payload['to'];
    out.push({
      ...base,
      code: 'criterion_reset',
      message:
        typeof from === 'string' && typeof to === 'string'
          ? `事项「${label}」条件「${description}」已重置：${from} → ${to}`
          : `事项「${label}」条件「${description}」已重置（验收口径变化）`,
    });
    return out;
  }

  if (event.type === 'criterion.checked') {
    const criterionId = criterionIdOf(event);
    if (criterionId === null) return [];
    const key = eventKey(nodeId, criterionId);
    const description = criterionDescriptionOf(state, nodeId, criterionId);
    const passed = event.payload['passed'];
    const exitCode = event.payload['exitCode'];
    if (passed === false) {
      const previous = run.lastCheck.get(key);
      out.push({
        ...base,
        code: 'check_failed',
        message: `事项「${label}」条件「${description}」检查失败${
          typeof exitCode === 'number' ? `（退出码 ${exitCode}）` : ''
        }`,
      });
      if (previous?.passed === true) {
        out.push({
          ...base,
          code: 'check_regressed',
          message: `事项「${label}」条件「${description}」检查回归：revision ${previous.revision} 通过 → revision ${event.projectRevision} 失败`,
        });
      }
    }
    if (typeof passed === 'boolean') {
      run.lastCheck.set(key, { passed, revision: event.projectRevision });
    }

    // 只对窗口内该条件的最新检查报过期，避免旧检查在重跑后仍然报警。
    const latestCheck = context.latestCheckByCriterion.get(key);
    if (latestCheck !== undefined && latestCheck.eventId === event.eventId) {
      const anchor = latestAnchorFor(context, nodeId, criterionId);
      if (anchor !== null && anchor.projectRevision > event.projectRevision) {
        out.push({
          ...base,
          code: 'check_stale_after_change',
          message: `事项「${label}」条件「${description}」最新检查（revision ${event.projectRevision}）早于之后的改动 / 重开 / 重置（revision ${anchor.projectRevision}）`,
        });
      }
    }
    return out;
  }

  if (event.type === 'evidence.submitted') {
    const evidenceId = nonEmptyText(event.payload['evidenceId']);
    const uri = nonEmptyText(event.payload['uri']);
    out.push({
      ...base,
      code: 'evidence_submitted',
      message: `事项「${label}」提交证据${evidenceId === null ? '' : ` ${evidenceId}`}${
        uri === null ? '' : `：${uri}`
      }`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// risk：实体已删除或类型未知时保持未知，不猜
// ---------------------------------------------------------------------------

interface RiskContext {
  /** 每个风险的最新处置；由 risk/v1 投影按 revision 倒序取首条。 */
  latestDispositionByRisk: ReadonlyMap<string, RiskDispositionRecord>;
}

function riskContextOf(state: ProjectState): RiskContext {
  const latestDispositionByRisk = new Map<string, RiskDispositionRecord>();
  for (const record of projectRiskDispositions(state)) {
    if (record.riskId === null || latestDispositionByRisk.has(record.riskId)) continue;
    latestDispositionByRisk.set(record.riskId, record);
  }
  return { latestDispositionByRisk };
}

/** 当前仍是未删除的风险事项；其它情况（不存在 / 已删除 / 非风险）一律返回 null。 */
function riskItemOf(state: ProjectState, nodeId: string | null): ItemRecord | null {
  if (nodeId === null) return null;
  const item = state.items[nodeId];
  if (item === undefined || item.deletedAt !== null) return null;
  return item.type === RISK_ITEM_TYPE ? item : null;
}

function riskCandidate(
  state: ProjectState,
  event: DomainEvent,
  risk: ItemRecord,
  code: CatchupRiskCode,
  message: string,
): CatchupCandidate {
  return {
    section: 'risk',
    code,
    entityId: risk.id,
    entityName: risk.name,
    versionId: containingVersionId(state, risk.id),
    event,
    message,
  };
}

/**
 * 风险分节：opened / disposed / review_overdue / closed。
 *
 * - item.created 只在当前实体仍是 risk 时算 opened；
 * - 处置事件只在当前风险仍存在时投影，过期只认最新处置且 reviewAt 是真实日期；
 * - item.completed / item.cancelled 只在当前实体仍是 risk 时算 closed。
 */
function classifyRisk(
  state: ProjectState,
  event: DomainEvent,
  context: RiskContext,
  today: string,
): CatchupCandidate[] {
  switch (event.type) {
    case 'item.created': {
      const risk = riskItemOf(state, event.nodeId);
      if (risk === null) return [];
      return [riskCandidate(state, event, risk, 'risk_opened', `风险「${risk.name}」已登记`)];
    }
    case 'item.completed':
    case 'item.cancelled': {
      const risk = riskItemOf(state, event.nodeId);
      if (risk === null) return [];
      return [
        riskCandidate(
          state,
          event,
          risk,
          'risk_closed',
          `风险「${risk.name}」已${event.type === 'item.completed' ? '关闭' : '取消'}`,
        ),
      ];
    }
    case 'risk.disposition_recorded': {
      const record = riskDispositionOfEvent(event);
      const risk = riskItemOf(state, record?.riskId ?? event.nodeId);
      if (risk === null) return [];
      const out = [
        riskCandidate(
          state,
          event,
          risk,
          'risk_disposed',
          `风险「${risk.name}」记录处置：${riskDispositionLabel(record?.decision ?? null)}${
            record?.reviewAt === null || record?.reviewAt === undefined
              ? ''
              : `，复核点 ${record.reviewAt}`
          }`,
        ),
      ];
      const latest = context.latestDispositionByRisk.get(risk.id);
      if (
        latest !== undefined &&
        latest.eventId === event.eventId &&
        latest.decision !== null &&
        latest.reviewAt !== null &&
        isRiskReviewDate(latest.reviewAt) &&
        latest.reviewAt < today
      ) {
        out.push(
          riskCandidate(
            state,
            event,
            risk,
            'risk_review_overdue',
            `风险「${risk.name}」复核点已过期：${latest.reviewAt} < 今天 ${today}`,
          ),
        );
      }
      return out;
    }
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// agent：只按 actorId + action 归组，不评价做得对不对
// ---------------------------------------------------------------------------

const AGENT_ACTION_LABEL: Readonly<Record<CatchupAgentCode, string>> = {
  plan_proposed: '提出计划',
  plan_approved: '批准计划',
  plan_rejected: '驳回计划',
  round_opened: '开启回合',
  round_closed: '关闭回合',
  work_claimed: '认领工作',
  lease_released: '交还租约',
  change_recorded: '记录改动',
  verification_recorded: '记录验证',
  challenge_recorded: '记录反证',
};

/** agent 条目只有 actor id：没有既有名称投影时不猜名字。 */
function agentCandidate(event: DomainEvent, code: CatchupAgentCode): CatchupCandidate {
  const actorId = event.actorId.trim();
  return {
    section: 'agent',
    code,
    entityId: actorId.length === 0 ? 'unknown' : actorId,
    entityName: null,
    message: AGENT_ACTION_LABEL[code],
    versionId: null,
    event,
  };
}

/** Agent 活动：只把窗口内事件按 actor 与动作归组，不判断好坏。 */
function classifyAgent(event: DomainEvent): CatchupCandidate[] {
  switch (event.type) {
    case 'plan.proposed':
      return [agentCandidate(event, 'plan_proposed')];
    case 'plan.approved':
      return [agentCandidate(event, 'plan_approved')];
    case 'plan.rejected':
      return [agentCandidate(event, 'plan_rejected')];
    case 'round.opened':
      return [agentCandidate(event, 'round_opened')];
    case 'round.closed':
      return [agentCandidate(event, 'round_closed')];
    case 'work.claimed':
      return [agentCandidate(event, 'work_claimed')];
    case 'work.lease_released':
      return [agentCandidate(event, 'lease_released')];
    case 'change.recorded':
      return [agentCandidate(event, 'change_recorded')];
    case 'verification.recorded':
      return [agentCandidate(event, 'verification_recorded')];
    case 'challenge.recorded':
      return [agentCandidate(event, 'challenge_recorded')];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// delivery：裁决事件照实记录；缺失 / 过期只看窗口内的版本级写入
// ---------------------------------------------------------------------------

function classifyDelivery(state: ProjectState, event: DomainEvent): CatchupCandidate[] {
  const record = deliveryDecisionOfEvent(event);
  if (record === null || record.versionId === null || record.decision === null) return [];
  const versionId = record.versionId;
  const name = state.versions[versionId]?.name ?? null;
  const label = entityLabel(name, versionId);
  const reason = record.reason === null ? '' : `：${record.reason}`;
  return [
    {
      section: 'delivery',
      code: record.decision === 'ship' ? 'ship_recorded' : 'hold_recorded',
      entityId: versionId,
      entityName: name,
      message: `版本「${label}」记录交付 ${record.decision}${reason}`,
      versionId,
      event,
    },
  ];
}

/**
 * 事件涉及的版本：事件挂在版本实体上，或 payload 明确带 versionId / versionIds。
 *
 * 只认这些确定性字段，不从事项反推版本；delivery.recorded 是裁决本身，
 * 在计算「版本级写入」时单独排除，避免一条 ship 立刻把自己判成 stale。
 */
function versionIdsOfEvent(state: ProjectState, event: DomainEvent): string[] {
  const ids = new Set<string>();
  if (event.nodeId !== null && state.versions[event.nodeId] !== undefined) {
    ids.add(event.nodeId);
  }
  const single = nonEmptyText(event.payload['versionId']);
  if (single !== null) ids.add(single);
  const many = event.payload['versionIds'];
  if (Array.isArray(many)) {
    for (const value of many) {
      const id = nonEmptyText(value);
      if (id !== null) ids.add(id);
    }
  }
  return [...ids];
}

// ---------------------------------------------------------------------------
// promise：对账、范围决定与两类策略
// ---------------------------------------------------------------------------

function classifyPromise(state: ProjectState, event: DomainEvent): CatchupCandidate[] {
  switch (event.type) {
    case 'alignment.recorded': {
      const versionId = nonEmptyText(event.payload['versionId']);
      if (versionId === null) return [];
      const name = state.versions[versionId]?.name ?? null;
      const alignmentId = nonEmptyText(event.payload['alignmentId']);
      return [
        {
          section: 'promise',
          code: 'alignment_recorded',
          entityId: versionId,
          entityName: name,
          message: `版本「${entityLabel(name, versionId)}」记录对账${
            alignmentId === null ? '' : ` ${alignmentId}`
          }`,
          versionId,
          event,
        },
      ];
    }
    case 'scope.changed': {
      const versionId = nonEmptyText(event.payload['versionId']);
      if (versionId === null) return [];
      const name = state.versions[versionId]?.name ?? null;
      const targetKind = nonEmptyText(event.payload['targetKind']);
      const targetId = nonEmptyText(event.payload['targetId']);
      const resolution = nonEmptyText(event.payload['resolution']);
      return [
        {
          section: 'promise',
          code: 'scope_changed',
          entityId: versionId,
          entityName: name,
          message: `版本「${entityLabel(name, versionId)}」范围决定${
            targetKind === null || targetId === null
              ? ''
              : ` ${targetKind}:${targetId}`
          }${resolution === null ? '' : ` → ${resolution}`}`,
          versionId,
          event,
        },
      ];
    }
    case 'completion.policy_recorded': {
      const versionId = nonEmptyText(event.payload['versionId']);
      if (versionId === null) return [];
      const name = state.versions[versionId]?.name ?? null;
      const requirements = event.payload['requirements'];
      return [
        {
          section: 'promise',
          code: 'completion_policy_recorded',
          entityId: versionId,
          entityName: name,
          message: `版本「${entityLabel(name, versionId)}」记录完成策略${
            Array.isArray(requirements) ? `（${requirements.length} 条要求）` : ''
          }`,
          versionId,
          event,
        },
      ];
    }
    case 'delegation.policy_recorded': {
      const policyId = nonEmptyText(event.payload['policyId']);
      const grants = event.payload['grants'];
      return [
        {
          section: 'promise',
          code: 'delegation_policy_recorded',
          entityId: state.project.id,
          entityName: state.project.name,
          message: `项目记录委派策略${policyId === null ? '' : ` ${policyId}`}${
            Array.isArray(grants) ? `：授权 ${grants.length} 项` : ''
          }`,
          versionId: null,
          event,
        },
      ];
    }
    default:
      return [];
  }
}

/**
 * 构建增量包。
 *
 * 纯函数、只读：
 * - 窗口为 `(sinceRevision, currentRevision]`，只读本项目事件；
 * - sinceRevision 越界与 brief --since 同口径报错；
 * - 同一 `section + code + entityId` 合并，保留首末 revision 与全部事件 id；
 * - 未归类事件只计数并列出类型，不推断语义；
 * - generatedAt / today 由调用方注入（默认项目更新时间及其日期），同一 revision 输出完全稳定。
 */
export function buildCatchup(
  state: ProjectState,
  options: BuildCatchupOptions,
): Catchup {
  const revision = state.project.revision;
  const sinceRevision = options.sinceRevision;
  if (
    !Number.isInteger(sinceRevision) ||
    sinceRevision < 0 ||
    sinceRevision > revision
  ) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `sinceRevision 必须是 0~${revision} 之间的整数：${sinceRevision}`,
      { sinceRevision, revision },
    );
  }

  const limit = options.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }

  const generatedAt = options.generatedAt ?? state.project.updatedAt;
  if (typeof generatedAt !== 'string' || generatedAt.trim().length === 0) {
    throw new DomainError('INVALID_ARGUMENT', 'generatedAt 必须是非空字符串', {
      generatedAt,
    });
  }

  // today 与 generatedAt 一样由调用方注入；缺省取项目更新时间的日期，不读系统时钟。
  const today = options.today ?? state.project.updatedAt.slice(0, 10);
  if (!isRiskReviewDate(today)) {
    throw new DomainError('INVALID_ARGUMENT', `today 必须是 YYYY-MM-DD 的真实日期：${today}`, {
      today,
    });
  }

  const versionFilter =
    options.versionId === undefined ? null : resolveVersion(state, options.versionId).id;

  const events = state.events
    .filter(
      (event) =>
        event.projectId === state.project.id &&
        event.projectRevision > sinceRevision &&
        event.projectRevision <= revision,
    )
    .sort(compareEvents);

  // 提案：状态与 appliedRevision 全部来自既有投影。
  const proposals = projectProposals(state);
  const proposalById = new Map(proposals.map((proposal) => [proposal.proposalId, proposal]));
  const appliedByPlan = new Map<string, ProposalRecord>();
  for (const proposal of proposals) {
    const appliedRevision = proposal.appliedRevision;
    if (appliedRevision === null) continue;
    if (appliedRevision <= sinceRevision || appliedRevision > revision) continue;
    if (!appliedByPlan.has(proposal.planId)) appliedByPlan.set(proposal.planId, proposal);
  }

  // 问询 / 发现：复用各自投影，只为消息与版本归属提供当前名称。
  const eventCount = state.events.length;
  const inquiryById = new Map(
    buildInquiries(state, { limit: eventCount + 1 }).entries.map((entry) => [entry.id, entry]),
  );
  const findingItemById = new Map(
    projectFindings(state).map((finding) => [finding.findingId, finding.itemId]),
  );
  const reviewItemByEvent = new Map(
    projectReviews(state).map((review) => [review.eventId, review.itemId]),
  );

  const context: JudgmentContext = {
    proposalById,
    appliedByPlan,
    inquiryById,
    findingItemById,
    reviewItemByEvent,
  };

  // 验收 / 风险：只从窗口事件建立先后，实体类型回查当前状态。
  const acceptanceContext = acceptanceContextOf(events);
  const acceptanceRun: AcceptanceRun = { lastCheck: new Map() };
  const riskContext = riskContextOf(state);

  const groups = new Map<string, CatchupGroup>();
  const classified = new Set<string>();
  const unclassifiedTypes = new Set<string>();
  /** 窗口内每个版本最后一次版本级写入；delivery.recorded 是裁决本身，不计入。 */
  const latestVersionWrite = new Map<string, DomainEvent>();
  /** 窗口内每个版本最后一次版本级活动（含交付裁决），只用于判断 ship_missing。 */
  const latestVersionActivity = new Map<string, DomainEvent>();

  const add = (candidate: CatchupCandidate): void => {
    classified.add(candidate.event.eventId);
    // 版本过滤只影响条目：窗口与未归类统计始终是项目全量。
    if (
      versionFilter !== null &&
      candidate.versionId !== null &&
      candidate.versionId !== versionFilter
    ) {
      return;
    }
    const key = `${candidate.section}\u0000${candidate.code}\u0000${candidate.entityId}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, {
        section: candidate.section,
        code: candidate.code,
        entityId: candidate.entityId,
        entityName: candidate.entityName,
        message: candidate.message,
        eventIds: [candidate.event.eventId],
        firstRevision: candidate.event.projectRevision,
        lastRevision: candidate.event.projectRevision,
      });
      return;
    }
    existing.eventIds.push(candidate.event.eventId);
    existing.firstRevision = Math.min(existing.firstRevision, candidate.event.projectRevision);
    existing.lastRevision = Math.max(existing.lastRevision, candidate.event.projectRevision);
    existing.message = candidate.message;
    existing.entityName = candidate.entityName ?? existing.entityName;
  };

  for (const event of events) {
    const work = classifyWork(state, event);
    if (work !== null) add(work);
    const judgments = classifyJudgment(state, event, context);
    for (const judgment of judgments) add(judgment);
    const acceptances = classifyAcceptance(state, event, acceptanceContext, acceptanceRun);
    for (const acceptance of acceptances) add(acceptance);
    const riskCandidates = classifyRisk(state, event, riskContext, today);
    for (const riskCandidate of riskCandidates) add(riskCandidate);
    const agentCandidates = classifyAgent(event);
    for (const agentCandidate of agentCandidates) add(agentCandidate);
    const deliveryCandidates = classifyDelivery(state, event);
    for (const deliveryCandidate of deliveryCandidates) add(deliveryCandidate);
    const promiseCandidates = classifyPromise(state, event);
    for (const promiseCandidate of promiseCandidates) add(promiseCandidate);

    const versionIds = versionIdsOfEvent(state, event);
    if (event.type !== 'delivery.recorded') {
      for (const versionId of versionIds) {
        keepLater(latestVersionWrite, versionId, event);
      }
    }
    for (const versionId of versionIds) {
      keepLater(latestVersionActivity, versionId, event);
    }

    if (
      work === null &&
      judgments.length === 0 &&
      acceptances.length === 0 &&
      riskCandidates.length === 0 &&
      agentCandidates.length === 0 &&
      deliveryCandidates.length === 0 &&
      promiseCandidates.length === 0
    ) {
      unclassifiedTypes.add(event.type);
    }
  }

  // 有版本级活动才谈得上「缺 ship」；有版本级写入才谈得上「ship 过期」。
  // 没有 ship 时只报 ship_missing，绝不混成 ship_stale。
  for (const [versionId, anchor] of latestVersionActivity) {
    const version = state.versions[versionId];
    if (version === undefined || version.deletedAt !== null) continue;
    const latest = deliveryShipStatus(state, versionId).latest;
    if (version.status !== 'review' || latest?.decision === 'ship') continue;
    add({
      section: 'delivery',
      code: 'ship_missing',
      entityId: versionId,
      entityName: version.name,
      message:
        latest?.decision === 'hold'
          ? `版本「${version.name}」处于 review，交付被 hold 暂缓，尚无 ship 裁决`
          : `版本「${version.name}」处于 review，尚未记录交付 ship 裁决`,
      versionId,
      event: anchor,
    });
  }

  for (const [versionId, anchor] of latestVersionWrite) {
    const version = state.versions[versionId];
    if (version === undefined || version.deletedAt !== null) continue;
    const shipStatus = deliveryShipStatus(state, versionId);
    const latest = shipStatus.latest;
    if (
      shipStatus.state === 'stale' &&
      latest?.decision === 'ship' &&
      latest.reviewedRevision !== null &&
      anchor.projectRevision > latest.reviewedRevision
    ) {
      add({
        section: 'delivery',
        code: 'ship_stale',
        entityId: versionId,
        entityName: version.name,
        message: `版本「${version.name}」的 ship 裁决（revision ${latest.projectRevision}，审查基线 ${latest.reviewedRevision}）已被 revision ${anchor.projectRevision} 的版本级写入超越`,
        versionId,
        event: anchor,
      });
    }
  }

  const unclassifiedEvents = events.filter(
    (event) => !classified.has(event.eventId),
  ).length;

  const entries: CatchupEntry[] = [...groups.values()].map((group) => {
    const isAgent = group.section === 'agent';
    const eventIds = isAgent
      ? group.eventIds.slice(0, CATCHUP_EVENT_IDS_LIMIT)
      : [...group.eventIds];
    const total = group.eventIds.length;
    const message = isAgent
      ? `操作者「${group.entityId}」${
          AGENT_ACTION_LABEL[group.code as CatchupAgentCode]
        } × ${total}${
          eventIds.length < total
            ? `（eventIds 已截断：${eventIds.length}/${total}）`
            : ''
        }`
      : group.message;
    return {
      id: `${group.section}:${group.code}:${group.entityId}`,
      section: group.section,
      code: group.code,
      severity: CATCHUP_SEVERITY[group.code],
      message,
      entityId: group.entityId,
      entityName: group.entityName,
      eventIds,
      firstRevision: group.firstRevision,
      lastRevision: group.lastRevision,
      nextStep: nextStepOf(group.code, group.entityId, group.entityName),
    };
  });

  const sections = {} as Record<CatchupSection, CatchupSectionResult>;
  for (const section of CATCHUP_SECTIONS) {
    const all = entries
      .filter((entry) => entry.section === section)
      .sort(
        (a, b) =>
          codeRank(a.section, a.code) - codeRank(b.section, b.code) ||
          b.lastRevision - a.lastRevision ||
          compareText(a.entityId, b.entityId),
      );
    const kept = limit === undefined ? all : all.slice(0, limit);
    sections[section] = {
      section,
      entries: kept,
      total: all.length,
      truncated: kept.length < all.length,
    };
  }

  const next = [...entries]
    .sort(
      (a, b) =>
        nextRankOf(a) - nextRankOf(b) ||
        b.lastRevision - a.lastRevision ||
        compareText(a.entityId, b.entityId) ||
        compareText(a.id, b.id),
    )
    .slice(0, CATCHUP_NEXT_LIMIT)
    .map(nextEntryOf);

  return {
    schemaVersion: CATCHUP_SCHEMA_VERSION,
    generatedAt,
    today,
    projectId: state.project.id,
    revision,
    versionId: versionFilter,
    window: {
      sinceRevision,
      currentRevision: revision,
      eventCount: events.length,
    },
    sections,
    unknown: {
      unclassifiedEvents,
      unclassifiedTypes: [...unclassifiedTypes].sort(compareText),
    },
    next,
  };
}

// ---------------------------------------------------------------------------
// 人读简报：只排版同一个 Catchup，不重算任何字段
// ---------------------------------------------------------------------------

/** 各分节的人读标题；只用于 Markdown 排版，不参与分类。 */
export const CATCHUP_SECTION_TITLE: Readonly<Record<CatchupSection, string>> = {
  work: '工作',
  judgment: '判断',
  acceptance: '验收',
  risk: '风险',
  agent: 'Agent 活动',
  delivery: '交付',
  promise: '承诺',
};

/**
 * 包内可引用的稳定 id，按包内顺序去重：
 * `entry:<entryId>` 与 `event:<eventId>`（entry.eventIds）。
 *
 * 只读 packet，不重新构建；被 --limit 截掉的条目不在包里，因此不可引用。
 */
function stableFactIds(packet: Catchup): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const push = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const section of CATCHUP_SECTIONS) {
    for (const entry of packet.sections[section].entries) {
      push(`entry:${entry.id}`);
      for (const eventId of entry.eventIds) push(`event:${eventId}`);
    }
  }
  for (const entry of packet.next) {
    push(`entry:${entry.id}`);
    for (const eventId of entry.eventIds) push(`event:${eventId}`);
  }
  return ids;
}

/**
 * 人读简报（Markdown）：纯函数，只排版已有的 Catchup，不重算窗口、分节或 next。
 *
 * 固定包含：窗口、全部分节（空节写「无」而不是省略）、next、未知与截断说明、
 * 可引用事实 id 列表。同一 packet 输出逐字节稳定。
 */
export function renderCatchupMarkdown(packet: Catchup): string {
  const lines: string[] = [];
  lines.push(`# 增量简报 ${packet.schemaVersion}`);
  lines.push('');
  lines.push(`- 项目：${packet.projectId}`);
  lines.push(`- revision：${packet.revision}`);
  lines.push(
    `- 窗口：(${packet.window.sinceRevision}, ${packet.window.currentRevision}] · 事件 ${packet.window.eventCount} 条`,
  );
  lines.push(`- 版本：${packet.versionId ?? '全部'}`);
  lines.push(`- 生成于：${packet.generatedAt}`);
  lines.push(`- 今天：${packet.today}`);
  lines.push('');
  lines.push(
    '> 叙事不是简报内容：简报只陈述窗口内的事实；叙事只允许引用「可引用事实」中的 id，校验不保存。',
  );

  lines.push('');
  lines.push('## 未归类');
  lines.push(`- 事件：${packet.unknown.unclassifiedEvents} 条`);
  lines.push(
    `- 类型：${
      packet.unknown.unclassifiedTypes.length === 0
        ? '无'
        : packet.unknown.unclassifiedTypes.join('、')
    }`,
  );

  for (const section of CATCHUP_SECTIONS) {
    const result = packet.sections[section];
    lines.push('');
    lines.push(
      `## ${CATCHUP_SECTION_TITLE[section]}（${section}）· ${result.entries.length}/${result.total} 条${
        result.truncated ? ' · 已截断' : ''
      }`,
    );
    if (result.entries.length === 0) {
      lines.push('- 无');
      continue;
    }
    for (const entry of result.entries) {
      lines.push(`- [${entry.severity}] \`${entry.code}\` · ${entry.message}`);
      lines.push(
        `  - 实体：\`${entry.entityId}\`${
          entry.entityName === null ? '' : `（${entry.entityName}）`
        }`,
      );
      lines.push(
        `  - revision：${entry.firstRevision}..${entry.lastRevision} · 事件 ${entry.eventIds.length} 条`,
      );
      lines.push(`  - 下一步：${entry.nextStep}`);
      lines.push(
        `  - 可引用：\`entry:${entry.id}\`${entry.eventIds
          .map((eventId) => `、\`event:${eventId}\``)
          .join('')}`,
      );
    }
  }

  lines.push('');
  lines.push('## 截断说明');
  const truncated = CATCHUP_SECTIONS.map((section) => packet.sections[section]).filter(
    (result) => result.truncated,
  );
  if (truncated.length === 0) {
    lines.push('- 无截断');
  } else {
    for (const result of truncated) {
      lines.push(
        `- ${CATCHUP_SECTION_TITLE[result.section]}：已截断 ${result.entries.length}/${result.total}（--limit 调整）`,
      );
    }
  }

  lines.push('');
  lines.push(`## 下一步（前 ${packet.next.length} 条）`);
  if (packet.next.length === 0) {
    lines.push('- 无');
  } else {
    packet.next.forEach((entry, index) => {
      lines.push(
        `${index + 1}. [${entry.severity}] ${entry.section}/${entry.code} · ${entry.message}`,
      );
      lines.push(`   - 下一步：${entry.command ?? entry.todo ?? entry.nextStep}`);
    });
  }

  const facts = stableFactIds(packet);
  lines.push('');
  lines.push(`## 可引用事实（${facts.length} 个）`);
  if (facts.length === 0) {
    lines.push('- 无');
  } else {
    for (const id of facts) lines.push(`- \`${id}\``);
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 叙事合同：只校验、不保存、不进入简报或 next
// ---------------------------------------------------------------------------

export const CATCHUP_NARRATIVE_SCHEMA_VERSION = 'catchup-narrative/v1' as const;

/**
 * 叙事合同：模型对简报的叙述，只能引用包内稳定 id。
 *
 * - `sinceRevision` 必须等于简报窗口起点，防止叙事与简报错配；
 * - 每条 claim 至少一条 cite，cite 只能是 `event:<eventId>` 或 `entry:<entryId>`；
 * - 空 claim、重复 cite、未知 cite 全部拒绝；
 * - 叙事不是第二份事实：这里只返回校验结果，调用方不得保存或并入包。
 */
export interface CatchupNarrativeClaim {
  text: string;
  cites: string[];
}

export interface CatchupNarrative {
  schemaVersion: typeof CATCHUP_NARRATIVE_SCHEMA_VERSION;
  sinceRevision: number;
  claims: CatchupNarrativeClaim[];
}

/** 校验结果：整份接受时 claims 才非空；拒绝时逐条列出坏引用与原因。 */
export interface CatchupNarrativeValidation {
  accepted: boolean;
  claims: CatchupNarrativeClaim[];
  /** 被拒绝的 cite（重复或未知），按首次出现顺序去重。 */
  rejectedCites: string[];
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 校验叙事合同。纯函数：不写库、不改 revision、不修改 packet，也不把叙事并入包。
 *
 * 任何一条 claim 有问题都整份拒绝，claims 返回空数组；warnings 逐条说明原因，
 * rejectedCites 单独列出重复 / 未知的 cite。
 */
export function validateCatchupNarrative(
  packet: Catchup,
  value: unknown,
): CatchupNarrativeValidation {
  const warnings: string[] = [];
  const rejectedCites: string[] = [];
  const reject = (): CatchupNarrativeValidation => ({
    accepted: false,
    claims: [],
    rejectedCites,
    warnings,
  });
  const rejectCite = (cite: string): void => {
    if (!rejectedCites.includes(cite)) rejectedCites.push(cite);
  };

  if (!isRecord(value)) {
    warnings.push('叙事必须是 JSON 对象');
    return reject();
  }
  if (value['schemaVersion'] !== CATCHUP_NARRATIVE_SCHEMA_VERSION) {
    warnings.push(
      `schemaVersion 必须是 ${CATCHUP_NARRATIVE_SCHEMA_VERSION}：${String(value['schemaVersion'])}`,
    );
    return reject();
  }
  const sinceRevision = value['sinceRevision'];
  if (typeof sinceRevision !== 'number' || !Number.isInteger(sinceRevision)) {
    warnings.push(`sinceRevision 必须是整数：${String(sinceRevision)}`);
    return reject();
  }
  if (sinceRevision !== packet.window.sinceRevision) {
    warnings.push(
      `sinceRevision 与简报窗口不一致：${sinceRevision} ≠ ${packet.window.sinceRevision}`,
    );
    return reject();
  }
  const rawClaims = value['claims'];
  if (!Array.isArray(rawClaims)) {
    warnings.push('claims 必须是数组');
    return reject();
  }
  if (rawClaims.length === 0) {
    warnings.push('claims 不能为空');
    return reject();
  }

  const known = new Set(stableFactIds(packet));
  const claims: CatchupNarrativeClaim[] = [];
  rawClaims.forEach((rawClaim, claimIndex) => {
    const claimLabel = `claims[${claimIndex}]`;
    if (!isRecord(rawClaim)) {
      warnings.push(`${claimLabel} 必须是对象`);
      return;
    }
    const text = typeof rawClaim['text'] === 'string' ? rawClaim['text'].trim() : '';
    if (text.length === 0) warnings.push(`${claimLabel}.text 不能为空`);

    const rawCites = rawClaim['cites'];
    if (!Array.isArray(rawCites) || rawCites.length === 0) {
      warnings.push(`${claimLabel}.cites 至少一条`);
    }
    const cites: string[] = [];
    let citesValid = Array.isArray(rawCites) && rawCites.length > 0;
    if (Array.isArray(rawCites)) {
      const seen = new Set<string>();
      rawCites.forEach((rawCite, citeIndex) => {
        const citeLabel = `${claimLabel}.cites[${citeIndex}]`;
        if (typeof rawCite !== 'string' || rawCite.trim().length === 0) {
          warnings.push(`${citeLabel} 必须是非空字符串`);
          citesValid = false;
          return;
        }
        const cite = rawCite.trim();
        if (seen.has(cite)) {
          warnings.push(`${citeLabel} 重复引用：${cite}`);
          rejectCite(cite);
          citesValid = false;
          return;
        }
        seen.add(cite);
        if (!known.has(cite)) {
          warnings.push(`${citeLabel} 未知引用：${cite}`);
          rejectCite(cite);
          citesValid = false;
          return;
        }
        cites.push(cite);
      });
    }

    if (text.length > 0 && citesValid) claims.push({ text, cites });
  });

  if (warnings.length > 0) return reject();
  return { accepted: true, claims, rejectedCites, warnings };
}
