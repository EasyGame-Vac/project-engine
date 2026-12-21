import { containingVersionId } from './brief.js';
import { changeOfEvent } from './changes.js';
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
 * - 固定分节顺序（work、judgment、acceptance、risk），固定 code；
 * - 同一 `section + code + entityId` 合并一条，保留首末 revision；
 * - 读不懂的事件只计入 unknown，不推断语义；
 * - 不重算 inbox 的严重度或关闭方式：severity 是这里固定的注意力级别，
 *   nextStep 只搬运既有 CLI 命令。
 */
export const CATCHUP_SCHEMA_VERSION = 'catchup/v1' as const;

/** 固定分节顺序；后续分节只追加，不改变已有顺序。 */
export type CatchupSection = 'work' | 'judgment' | 'acceptance' | 'risk';

export const CATCHUP_SECTIONS: readonly CatchupSection[] = [
  'work',
  'judgment',
  'acceptance',
  'risk',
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

export type CatchupCode =
  | CatchupWorkCode
  | CatchupJudgmentCode
  | CatchupAcceptanceCode
  | CatchupRiskCode;

/** 每个分节的固定 code 表。 */
export const CATCHUP_CODES: Readonly<
  Record<CatchupSection, readonly CatchupCode[]>
> = {
  work: CATCHUP_WORK_CODES,
  judgment: CATCHUP_JUDGMENT_CODES,
  acceptance: CATCHUP_ACCEPTANCE_CODES,
  risk: CATCHUP_RISK_CODES,
};

/** next 最多条数：先看最需要关注的三条，完整增量仍在 entries 里。 */
export const CATCHUP_NEXT_LIMIT = 3;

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
};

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

/** next 条目与 entries 同构：优先级排序后的前几条。 */
export type CatchupNext = CatchupEntry;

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
  /** 固定分节顺序 work、judgment、acceptance、risk。 */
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

const SEVERITY_RANK: Record<CatchupSeverity, number> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

const SECTION_RANK: Record<CatchupSection, number> = {
  work: 0,
  judgment: 1,
  acceptance: 2,
  risk: 3,
};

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
      return `rdhub brief ${ref}；如需返工：rdhub reopen ${ref} --reason <原因>`;
    case 'item_reopened':
      return `rdhub brief ${ref} 查看返工范围；完成后 rdhub complete ${ref}`;
    case 'item_cancelled':
      return `rdhub show ${entityId}`;
    case 'progress_regressed':
      return `rdhub brief ${ref}；重新评估后 rdhub progress ${ref} <0-100>`;
    case 'proposal_pending':
      return `rdhub plan approve ${entityId} 或 rdhub plan reject ${entityId} --reason <原因>`;
    case 'proposal_approved':
      return `rdhub plan apply ${entityId}`;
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
      return `rdhub complete ${ref}`;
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
    if (
      work === null &&
      judgments.length === 0 &&
      acceptances.length === 0 &&
      riskCandidates.length === 0
    ) {
      unclassifiedTypes.add(event.type);
    }
  }

  const unclassifiedEvents = events.filter(
    (event) => !classified.has(event.eventId),
  ).length;

  const entries: CatchupEntry[] = [...groups.values()].map((group) => ({
    id: `${group.section}:${group.code}:${group.entityId}`,
    section: group.section,
    code: group.code,
    severity: CATCHUP_SEVERITY[group.code],
    message: group.message,
    entityId: group.entityId,
    entityName: group.entityName,
    eventIds: [...group.eventIds],
    firstRevision: group.firstRevision,
    lastRevision: group.lastRevision,
    nextStep: nextStepOf(group.code, group.entityId, group.entityName),
  }));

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
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        SECTION_RANK[a.section] - SECTION_RANK[b.section] ||
        codeRank(a.section, a.code) - codeRank(b.section, b.code) ||
        b.lastRevision - a.lastRevision ||
        compareText(a.entityId, b.entityId) ||
        compareText(a.id, b.id),
    )
    .slice(0, CATCHUP_NEXT_LIMIT)
    .map((entry) => ({ ...entry, eventIds: [...entry.eventIds] }));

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
