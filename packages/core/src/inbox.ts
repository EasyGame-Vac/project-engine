import { effectiveScope } from './alignment.js';
import { containingVersionId, type BriefVersionQa } from './brief.js';
import { buildWorkReconcile, type WorkReconcileDeviation } from './contract.js';
import { projectDecisions, type DecisionRecord } from './decision.js';
import {
  deliveryShipStatus,
  projectDeliveryDecisions,
  type DeliveryDecisionRecord,
} from './delivery.js';
import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { openActionableFindings, type FindingRecord } from './findings.js';
import { ancestorItemIds, descendantItemIds } from './graph.js';
import { buildInquiries, type InquiryEntry } from './inquiry.js';
import {
  buildMissionBoard,
  type MissionBoard,
  type MissionFinding,
  type MissionRound,
} from './mission.js';
import {
  OUTCOME_REPEAT_THRESHOLD,
  buildOutcomeLedger,
  type OutcomeLedgerEntry,
} from './outcome.js';
import { planMetaOfEvent } from './plan.js';
import { projectProposals } from './proposal.js';
import {
  currentRiskDisposition,
  riskDispositionLabel,
  riskToday,
  type RiskDispositionStatus,
} from './risk.js';
import { projectReviews, type ReviewRecord } from './review.js';
import {
  parseHandoffPlanId,
  parseWorkPlanId,
  reviewExpiredBy,
  reviewFindingsOf,
  roundVerdict,
} from './thread.js';
import {
  RISK_ITEM_TYPE,
  type DomainEvent,
  type ProjectState,
  type ProposalRecord,
  type RiskView,
} from './types.js';
import { buildWorkEpisode, type WorkVerdictId } from './work.js';

/**
 * 判断队列协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件。
 */
export const INBOX_SCHEMA_VERSION = 'inbox/v1' as const;

/**
 * 判断队列的严重度。
 *
 * 只按「要不要在交付前处理」分级：
 * - blocking：不处理就可能把未对齐的事实当成可交付；
 * - warning：不会直接误判，但需要判断或复核；
 * - info：只需知晓，不阻断。
 */
export type InboxSeverity = 'blocking' | 'warning' | 'info';

/** 固定严重度顺序：越靠前越需要先判断。 */
export const INBOX_SEVERITIES: readonly InboxSeverity[] = ['blocking', 'warning', 'info'];

/** 项目级归属的展示名称：无法确定版本的提案明确归到项目级，不猜版本。 */
export const INBOX_PROJECT_SCOPE_NAME = '项目级' as const;

/**
 * 条目来源类型；固定顺序即同一严重度下的输出顺序。
 *
 * - finding：版本任务台的对齐发现（原样聚合，不重算规则）；
 * - review_finding：审查里未处置且需要处理的发现（fail / blocked / concern）；
 * - round：没有最终裁决或回流待处理的回合；
 * - risk：版本范围内的开放风险；
 * - review：处于 review 的事项的验收审查；
 *   以及最新审查结论为 reject 的事项（sourceId=review_verdict，有效 blocking / 过期 warning）；
 * - delivery：处于 review 的版本缺少针对当前状态的 ship 裁决；
 * - blocked：进行中但被依赖阻塞的事项；
 * - proposal：待批提案（基线过期时为 blocking）；
 * - inquiry：未回答的问询（blocking 问询为 blocking，其余为 warning）；
 * - contract_deviation：回合契约对账偏差（未确认 blocking → blocking，已确认 → info，
 *   未确认 warning → warning；contract_missing 只是提示，不进入队列）；
 * - scope_drift：对账漂移的范围决定状态（只有未解释漂移 → warning；
 *   失效决定 → warning 并提示重新决定；已解释漂移不进入队列）；
 * - decision：未裁决的开放决定与满足条件的已裁决回访候选（固定 info，只提示知晓，不阻断）。
 * - outcome_repeated：同一引用在已应用提案里被反复尝试且最近连续未关闭
 *   （连续 2 次 warning，≥3 次 blocking；只是注意力，不阻断任何命令）。
 */
export type InboxEntryType =
  | 'finding'
  | 'review_finding'
  | 'round'
  | 'risk'
  | 'review'
  | 'delivery'
  | 'blocked'
  | 'proposal'
  | 'inquiry'
  | 'contract_deviation'
  | 'scope_drift'
  | 'decision'
  | 'outcome_repeated';

/** 固定类型顺序。 */
export const INBOX_ENTRY_TYPES: readonly InboxEntryType[] = [
  'finding',
  'review_finding',
  'round',
  'risk',
  'review',
  'delivery',
  'blocked',
  'proposal',
  'inquiry',
  'contract_deviation',
  'scope_drift',
  'decision',
  'outcome_repeated',
];

/**
 * 条目归属的目标类型。
 *
 * target 只回答「这条事实要决定谁」：不参与严重度、来源或关闭方式的判定。
 * 枚举只追加不修改；agenda 等消费者按它合并条目。
 */
export type InboxTargetKind =
  | 'proposal'
  | 'inquiry'
  | 'item'
  | 'version'
  | 'risk'
  | 'round'
  | 'qa'
  | 'goal'
  | 'decision'
  | 'unknown';

/** 固定目标类型顺序：只用于稳定输出，不表示优先级。 */
export const INBOX_TARGET_KINDS: readonly InboxTargetKind[] = [
  'proposal',
  'inquiry',
  'item',
  'version',
  'risk',
  'round',
  'qa',
  'goal',
  'decision',
  'unknown',
];

/** 条目归属的目标：同一 target 在 agenda 里只出现一个 bundle。 */
export interface InboxTarget {
  kind: InboxTargetKind;
  id: string;
}

/** 默认条目上限：跨版本聚合可能很重，默认截断；--limit 可调整。 */
export const INBOX_ENTRY_LIMIT = 20;

/**
 * 每个版本最多列出的未处置审查发现条数。
 *
 * 未处置发现可能很多；这里先按严重度与年龄排序再截断，避免淹没其它判断事实。
 * 处置（finding.resolved）后对应条目立即消失。
 */
export const INBOX_REVIEW_FINDING_LIMIT = 10;

/**
 * 未确认版本 Q&A 进入判断队列的年龄阈值（天）。
 *
 * 刚提出的讨论先留在版本页；只有超过该天数仍未确认的结论才需要人判断。
 * 阈值是产品判断而非领域不变量：导出常量便于统一调整，年龄无法解析时不进入。
 */
export const INBOX_QA_AGE_DAYS = 30;

/** 最近处理事实的上限：只回读最近闭环记忆，不复制完整事件流。 */
export const INBOX_RESOLVED_LIMIT = 10;

/**
 * 最近处理事实的来源；固定规则见 collectResolved。
 *
 * - verdict：work:<事项>:<revision> 变更集里的明确裁决（accept / rework / redirect），
 *   以及提案的 plan.approved / plan.rejected 裁决（message 明确写提案）；
 * - completed：未被上述变更集吸收的完成事件；
 * - reopened：未被上述变更集吸收的重开事件。
 */
export type InboxResolvedKind = 'verdict' | 'handoff' | 'completed' | 'reopened';

/** 固定类型顺序：同一 revision 下的稳定排序。 */
export const INBOX_RESOLVED_KINDS: readonly InboxResolvedKind[] = [
  'verdict',
  'handoff',
  'completed',
  'reopened',
];

/**
 * 一条最近处理事实。
 *
 * 全部从事件流回读：不新增存储、不写回状态；无法归类的事件不进入。
 */
export interface InboxResolved {
  kind: InboxResolvedKind;
  /** 锚点事件的 revision；列表按它倒序。 */
  revision: number;
  /** 锚点事件 id：同一 revision 的稳定排序键。 */
  eventId: string;
  /** 锚点事件时间。 */
  occurredAt: string;
  /** 变更集 id；独立完成 / 重开事件为 null。 */
  planId: string | null;
  /** 相关实体（事项 / 风险 / 目标 / 版本）；无法确定时为 null。 */
  entityId: string | null;
  /** 实体当前名称；实体不存在时为 null。 */
  entityName: string | null;
  /** 只有 verdict 有值：work 回合的固定裁决（continue 不进入）。 */
  verdict: WorkVerdictId | null;
  /** 人读说明：哪条事实已经处理完。 */
  message: string;
}

/**
 * 一条待判断事实。
 *
 * 每条都必须说明「为什么需要判断」并给出非空的关闭方式；
 * entityId 是去重键：同一实体只保留优先级最高的一条。
 */
export interface InboxEntry {
  /** 去重实体 id（版本、目标、事项、风险、Q&A、验收条件、回合变更集、提案…）。 */
  entityId: string;
  /**
   * 归属目标：这条事实要决定的对象（提案 / 问询 / 事项 / 版本 / 风险 / 回合 / Q&A 等）。
   *
   * 只做归属，不参与严重度或来源判定；同一 target 的条目在 agenda 里合并成一个 bundle。
   */
  target: InboxTarget;
  type: InboxEntryType;
  severity: InboxSeverity;
  /**
   * 所属版本；跨版本事实去重后保留排序最前的一条。
   * 项目级归属（例如无法确定所属版本的待批提案）为 null，不猜一个版本。
   */
  versionId: string | null;
  /** 版本名称；项目级归属时为 INBOX_PROJECT_SCOPE_NAME。 */
  versionName: string;
  /** 来源内部的具体标记（finding code / work planId / 风险或事项 id）。 */
  sourceId: string;
  /** 人读说明：哪条事实、为什么需要判断。 */
  message: string;
  /** 关闭方式：可执行命令或明确操作；保证非空。 */
  closeHint: string;
  /** 事实时间锚点；无法确定时为 null。 */
  since: string | null;
  /** 相对 generatedAt 的天数；since 或 generatedAt 无法解析时为 null。 */
  ageDays: number | null;
}

/** 条目统计；永远与 entries 一一对应（total 等于 entries.length）。 */
export interface InboxCounts {
  total: number;
  bySeverity: Record<InboxSeverity, number>;
  byType: Record<InboxEntryType, number>;
}

/** 判断队列：跨版本待判断事实的统一只读出口。 */
export interface Inbox {
  schemaVersion: typeof INBOX_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  /** 只处理该版本时为目标 id；跨版本聚合为 null。 */
  versionId: string | null;
  /** 去重后、截断前的条目总数。 */
  total: number;
  /** entries 是否被 limit 截断。 */
  truncated: boolean;
  /** 固定排序并截断后的条目；counts 就是这些条目的统计。 */
  entries: InboxEntry[];
  counts: InboxCounts;
  /**
   * 最近处理：从事件流回读的裁决 / 回流 / 完成 / 重开事实。
   *
   * revision 倒序、最多 INBOX_RESOLVED_LIMIT 条；与 entries / counts 完全独立。
   */
  resolved: InboxResolved[];
}

/**
 * 判断队列使用的版本 Q&A：复用 BriefVersionQa 口径，另带年龄锚点。
 *
 * `updatedAt` 缺省时退回所属版本的 updatedAt；两者都无法解析时不进入队列
 * （未知年龄不等于超龄，绝不按 0 天兜底）。
 */
export interface InboxVersionQa extends BriefVersionQa {
  /** 条目更新时间；CLI / Web 注入的 VersionQa 自带该字段。 */
  updatedAt?: string;
}

export interface BuildInboxOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /**
   * 风险处置复核点比较用的当天（YYYY-MM-DD）。
   * 缺省取 generatedAt 的日期部分；仍不读系统时钟。
   */
  today?: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
  /**
   * 调用方读取并注入的版本 Q&A。
   *
   * 只收「未确认」且年龄超过 INBOX_QA_AGE_DAYS 的条目；按版本过滤，
   * 条目只保留问题与关联，不复制答案全文。不传等价于没有 Q&A。
   */
  versionQa?: readonly InboxVersionQa[];
  /** 只处理该版本（id 或唯一名称）；解析错误与 mission 完全一致。 */
  version?: string;
  /** 条目上限；必须是正整数，默认 INBOX_ENTRY_LIMIT。 */
  limit?: number;
}

const DAY_MS = 86_400_000;

const SEVERITY_RANK: Record<InboxSeverity, number> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

/**
 * 年龄：事实时间锚点到 generatedAt 的天数。
 *
 * 只做解析与相减：任一时刻无法解析就返回 null，绝不按 0 天兜底。
 */
function ageDaysOf(since: string | null, generatedAt: string): number | null {
  if (since === null) return null;
  const then = Date.parse(since);
  const now = Date.parse(generatedAt);
  if (Number.isNaN(then) || Number.isNaN(now)) return null;
  return Math.max(0, Math.floor((now - then) / DAY_MS));
}

/**
 * 活跃版本：未删除且未取消，按 id 固定排序（不遍历已取消版本）。
 *
 * 项目锚点版本（project.rootId）只是历史容器，不是交付版本；默认不遍历它，
 * 否则每个项目都会带上「锚点版本未定义预期」之类的噪声。显式 --version 仍可指定。
 */
function activeVersions(state: ProjectState) {
  return Object.values(state.versions)
    .filter(
      (version) =>
        version.id !== state.project.rootId &&
        version.deletedAt === null &&
        version.status !== 'cancelled',
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** 实体自己的时间锚点：事项 / 目标 / 版本；找不到时为 null。 */
function entityUpdatedAt(state: ProjectState, entityId: string): string | null {
  return (
    state.items[entityId]?.updatedAt ??
    state.goals?.[entityId]?.updatedAt ??
    state.versions[entityId]?.updatedAt ??
    null
  );
}

/**
 * 回合的时间锚点：该变更集最后一个事件的时间。
 *
 * 事件先后按 projectRevision、再按 eventId，不依赖数组顺序；
 * 没有事件时返回 null。
 */
function roundTime(state: ProjectState, planId: string): string | null {
  let latest: DomainEvent | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (planMetaOfEvent(event)?.id !== planId) continue;
    if (
      latest === null ||
      event.projectRevision > latest.projectRevision ||
      (event.projectRevision === latest.projectRevision && event.eventId > latest.eventId)
    ) {
      latest = event;
    }
  }
  return latest?.occurredAt ?? null;
}

/** 两个事件里较晚的一个：先比 revision，再比 eventId，不依赖数组顺序。 */
function laterEvent(a: DomainEvent, b: DomainEvent): DomainEvent {
  if (a.projectRevision !== b.projectRevision) {
    return a.projectRevision > b.projectRevision ? a : b;
  }
  return a.eventId >= b.eventId ? a : b;
}

/** 实体当前名称；不存在时为 null（已删除实体仍保留名称）。 */
function entityNameOf(state: ProjectState, entityId: string | null): string | null {
  if (entityId === null) return null;
  return (
    state.items[entityId]?.name ??
    state.goals?.[entityId]?.name ??
    state.versions[entityId]?.name ??
    state.systems[entityId]?.name ??
    null
  );
}

/**
 * 实体归属目标：事项 / 风险 / 目标 / 版本；找不到时明确标 unknown。
 *
 * 只按现有实体类型归属，不根据文案猜来源；风险复用事项实体，所以先看 type。
 */
function entityTarget(state: ProjectState, entityId: string): InboxTarget {
  const item = state.items[entityId];
  if (item !== undefined) {
    return { kind: item.type === RISK_ITEM_TYPE ? 'risk' : 'item', id: entityId };
  }
  if (state.goals?.[entityId] !== undefined) return { kind: 'goal', id: entityId };
  if (state.versions[entityId] !== undefined) return { kind: 'version', id: entityId };
  return { kind: 'unknown', id: entityId };
}

const RESOLVED_VERDICT_LABEL: Record<WorkVerdictId, string> = {
  accept: '受理',
  rework: '打回',
  redirect: '改向',
  continue: '继续',
};

const RESOLVED_KIND_RANK: Record<InboxResolvedKind, number> = {
  verdict: 0,
  handoff: 1,
  completed: 2,
  reopened: 3,
};

function resolvedEntry(
  state: ProjectState,
  kind: InboxResolvedKind,
  anchor: DomainEvent,
  planId: string | null,
  entityId: string | null,
  verdict: WorkVerdictId | null,
): InboxResolved {
  const entityName = entityNameOf(state, entityId);
  const entity = entityName ?? entityId ?? '未知实体';
  const plan = planId === null ? '' : `（${planId}）`;
  const message =
    kind === 'verdict'
      ? `回合裁决 ${verdict === null ? '未知' : RESOLVED_VERDICT_LABEL[verdict]}：${entity}${plan}`
      : kind === 'handoff'
        ? `回流已应用：${entity}${plan}`
        : kind === 'completed'
          ? `完成：${entity}`
          : `重开：${entity}`;
  return {
    kind,
    revision: anchor.projectRevision,
    eventId: anchor.eventId,
    occurredAt: anchor.occurredAt,
    planId,
    entityId,
    entityName,
    verdict,
    message,
  };
}

/**
 * 交付裁决的最近处理条目。
 *
 * 复用 verdict 事实种类：ship / hold 与工作回合裁决同属「明确决定」，
 * 不新增 resolved 协议字段；版本名从当前状态回读。
 */
function deliveryResolvedEntry(
  state: ProjectState,
  record: DeliveryDecisionRecord,
): InboxResolved {
  const entityName = entityNameOf(state, record.versionId);
  const entity = entityName ?? record.versionId ?? '未知版本';
  const decision =
    record.decision === 'ship' ? '交付' : record.decision === 'hold' ? '暂缓' : '未知';
  const reason = record.reason === null ? '' : `；原因：${record.reason}`;
  return {
    kind: 'verdict',
    revision: record.projectRevision,
    eventId: record.eventId,
    occurredAt: record.recordedAt,
    planId: null,
    entityId: record.versionId,
    entityName,
    verdict: null,
    message: `交付裁决 ${decision}：${entity}${reason}`,
  };
}

/** 决定裁决的最近处理条目：与提案 / 交付裁决同属「明确决定」，复用 verdict 事实种类。 */
function decisionResolvedEntry(decision: DecisionRecord): InboxResolved {
  const resolution = decision.resolution!;
  const heading = decision.title ?? decision.question ?? decision.decisionId;
  return {
    kind: 'verdict',
    revision: resolution.projectRevision,
    eventId: resolution.eventId,
    occurredAt: resolution.resolvedAt,
    planId: resolution.planId,
    entityId: decision.decisionId,
    entityName: heading,
    verdict: null,
    message: `决定已裁决：${heading} · ${resolution.optionLabel}（${resolution.optionKey}）；原因：${resolution.reason}`,
  };
}

/** 最近处理固定排序：revision 倒序，再按类型 / 变更集稳定收尾。 */
function compareResolved(a: InboxResolved, b: InboxResolved): number {
  return (
    b.revision - a.revision ||
    b.eventId.localeCompare(a.eventId) ||
    RESOLVED_KIND_RANK[a.kind] - RESOLVED_KIND_RANK[b.kind] ||
    (a.planId ?? '').localeCompare(b.planId ?? '') ||
    (a.entityId ?? '').localeCompare(b.entityId ?? '')
  );
}

/**
 * 最近处理：从事件流回读闭环事实。
 *
 * 固定规则（按优先级）：
 * 1. `handoff:<事项>:<revision>` 变更集 → 一条 handoff（锚点取该变更集最后一条事件）；
 * 2. `work:<事项>:<revision>` 变更集 → 复用 roundVerdict；continue 表示还没有裁决，不进入；
 * 3. 其余事件里只认 `item.completed` / `item.reopened`；
 * 4. 其它事件一律不进入，不猜测「已处理」。
 *
 * 同一变更集只产生一条；revision 倒序，最多 INBOX_RESOLVED_LIMIT。
 * 只读事件流：不改变 entries、counts 或任何存储字段。
 */
function collectResolved(
  state: ProjectState,
  proposals: readonly ProposalRecord[],
  decisions: readonly DecisionRecord[],
): InboxResolved[] {
  const groups = new Map<string, DomainEvent[]>();
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    const planId = planMetaOfEvent(event)?.id;
    if (planId === undefined) continue;
    const group = groups.get(planId);
    if (group === undefined) groups.set(planId, [event]);
    else group.push(event);
  }

  const resolved: InboxResolved[] = [];
  const claimed = new Set<string>();
  for (const [planId, events] of groups) {
    const anchor = events.reduce(laterEvent);
    const handoff = parseHandoffPlanId(planId);
    if (handoff !== null) {
      resolved.push(resolvedEntry(state, 'handoff', anchor, planId, handoff.itemId, null));
      for (const event of events) claimed.add(event.eventId);
      continue;
    }
    const work = parseWorkPlanId(planId);
    if (work === null) continue;
    const verdict = roundVerdict(state, events);
    if (verdict === 'continue') continue;
    resolved.push(resolvedEntry(state, 'verdict', anchor, planId, work.itemId, verdict));
    for (const event of events) claimed.add(event.eventId);
  }

  for (const event of state.events) {
    if (event.projectId !== state.project.id || claimed.has(event.eventId)) continue;
    if (event.type !== 'item.completed' && event.type !== 'item.reopened') continue;
    resolved.push(
      resolvedEntry(
        state,
        event.type === 'item.completed' ? 'completed' : 'reopened',
        event,
        null,
        event.nodeId,
        null,
      ),
    );
  }

  // 交付裁决：ship / hold 都是明确的决定；已被变更集吸收的事件不重复归类。
  for (const record of projectDeliveryDecisions(state)) {
    if (claimed.has(record.eventId)) continue;
    resolved.push(deliveryResolvedEntry(state, record));
  }

  for (const proposal of proposals) {
    const resolution = proposal.resolution;
    if (resolution === null) continue;
    const reasonText = resolution.reason === null ? '' : `；原因：${resolution.reason}`;
    resolved.push({
      // 复用 verdict 事实种类：提案裁决与工作回合裁决同属「明确决定」。
      kind: 'verdict',
      revision: resolution.projectRevision,
      eventId: resolution.eventId,
      occurredAt: resolution.resolvedAt,
      planId: proposal.planId,
      entityId: proposal.proposalId,
      entityName: null,
      verdict: null,
      message:
        resolution.decision === 'approve'
          ? `提案已批准：${proposal.proposalId}（${proposal.reason}）${reasonText}`
          : `提案已驳回：${proposal.proposalId}（${proposal.reason}）${reasonText}`,
    });
  }

  // 决定裁决：只回读已有 resolution 的决定；未裁决决定仍在 entries 里。
  for (const decision of decisions) {
    if (decision.resolution === null) continue;
    resolved.push(decisionResolvedEntry(decision));
  }

  return resolved.sort(compareResolved).slice(0, INBOX_RESOLVED_LIMIT);
}


/** 提案命令中引用实体 id 的结构化字段；不扫描 metadata，避免把任意文本当成实体引用。 */
const PROPOSAL_REFERENCE_KEYS: ReadonlySet<string> = new Set([
  'nodeId',
  'parentId',
  'newParentId',
  'goalId',
  'parentGoalId',
  'versionId',
  'systemId',
  'fromSystemId',
  'toSystemId',
  'prerequisiteId',
  'dependentId',
  'itemId',
  'itemIds',
]);

interface ProposalReferenceScan {
  ids: string[];
  /** 命令显式写成 versionId: null（例如改成长期目标）：明确是项目级，不靠其它引用猜版本。 */
  explicitProject: boolean;
}

function scanProposalReferences(value: unknown, out: ProposalReferenceScan): void {
  if (Array.isArray(value)) {
    for (const entry of value) scanProposalReferences(entry, out);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'metadata') continue;
    if (PROPOSAL_REFERENCE_KEYS.has(key)) {
      if (typeof entry === 'string' && entry.length > 0) {
        out.ids.push(entry);
      } else if (Array.isArray(entry)) {
        for (const item of entry) {
          if (typeof item === 'string' && item.length > 0) out.ids.push(item);
        }
      } else if (key === 'versionId' && entry === null) {
        out.explicitProject = true;
      }
      continue;
    }
    if (entry !== null && typeof entry === 'object') scanProposalReferences(entry, out);
  }
}

type ProposalRefVersion =
  | { kind: 'version'; versionId: string }
  | { kind: 'project' }
  | { kind: 'unknown' };

/** 把单个引用保守解析为版本 / 项目级 / 未知；系统、长期目标与根锚点都按项目级处理。 */
function versionOfProposalRef(state: ProjectState, ref: string): ProposalRefVersion {
  if (ref === state.project.rootId) return { kind: 'project' };
  if (state.versions[ref] !== undefined) return { kind: 'version', versionId: ref };
  if (state.items[ref] !== undefined) {
    const ancestor = ancestorItemIds(state, ref).find(
      (id) => id !== state.project.rootId && state.versions[id] !== undefined,
    );
    return ancestor === undefined
      ? { kind: 'project' }
      : { kind: 'version', versionId: ancestor };
  }
  if (state.goals[ref] !== undefined) {
    const goal = state.goals[ref];
    if (
      goal.scope === 'version' &&
      goal.versionId !== null &&
      goal.versionId !== state.project.rootId &&
      state.versions[goal.versionId] !== undefined
    ) {
      return { kind: 'version', versionId: goal.versionId };
    }
    return { kind: 'project' };
  }
  if (state.systems[ref] !== undefined) return { kind: 'project' };
  return { kind: 'unknown' };
}

/**
 * 提案所属版本：只由命令里的结构化引用确定。
 *
 * - 所有引用都明确落在同一个版本 → 该版本；
 * - 没有引用、混合多个版本、引用项目级实体（系统 / 长期目标 / 根锚点）或存在无法解析的引用
 *   → 明确返回 null（项目级），绝不猜一个版本。
 * - 同一提案引用同一版本的多个事项只算一个候选，不会产生多条条目。
 */
function proposalVersionId(state: ProjectState, proposal: ProposalRecord): string | null {
  const scan: ProposalReferenceScan = { ids: [], explicitProject: false };
  for (const command of proposal.commands) scanProposalReferences(command, scan);
  if (scan.explicitProject || scan.ids.length === 0) return null;
  const versions = new Set<string>();
  for (const id of scan.ids) {
    const resolved = versionOfProposalRef(state, id);
    if (resolved.kind !== 'version') return null;
    versions.add(resolved.versionId);
  }
  if (versions.size !== 1) return null;
  return [...versions][0] ?? null;
}

/** 待批提案条目：基线（记录提案时的 revision）过期时 blocking，并提示重新提案。 */
function proposalEntry(
  state: ProjectState,
  proposal: ProposalRecord,
  generatedAt: string,
  versionId: string | null,
): InboxEntry {
  // 与 assertProposalResolution 同口径：批准要求记录提案时的 revision 仍是当前 revision。
  const expired = proposal.projectRevision !== state.project.revision;
  const versionName =
    versionId === null
      ? INBOX_PROJECT_SCOPE_NAME
      : (state.versions[versionId]?.name ?? versionId);
  const summary =
    `待批提案「${proposal.reason}」：基线 revision ${proposal.baselineRevision}，` +
    `命令 ${proposal.commands.length} 条，检查 blocking ${proposal.check.blocking} / warning ${proposal.check.warning}，` +
    `diff +${proposal.diff.added} ~${proposal.diff.updated} -${proposal.diff.removed}`;
  return {
    entityId: proposal.proposalId,
    target: { kind: 'proposal', id: proposal.proposalId },
    type: 'proposal',
    severity: expired ? 'blocking' : 'warning',
    versionId,
    versionName,
    sourceId: proposal.proposalId,
    message: expired
      ? `${summary}；基线已过期：当前 revision ${state.project.revision}，请重新提案`
      : summary,
    closeHint: expired
      ? `重新提案：rdhub plan propose <计划文件> --reason <原因>；或 rdhub plan reject ${proposal.proposalId} --reason <原因> 驳回旧提案`
      : `rdhub plan approve ${proposal.proposalId} 或 rdhub plan reject ${proposal.proposalId} --reason <原因>；也可在判断台审查后批准/驳回`,
    since: proposal.proposedAt,
    ageDays: ageDaysOf(proposal.proposedAt, generatedAt),
  };
}

function findingEntry(
  state: ProjectState,
  board: MissionBoard,
  finding: MissionFinding,
): InboxEntry {
  const since = entityUpdatedAt(state, finding.entityId);
  return {
    entityId: finding.entityId,
    target: entityTarget(state, finding.entityId),
    type: 'finding',
    severity: finding.severity,
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: finding.code,
    message: finding.message,
    closeHint: finding.closeHint,
    since,
    ageDays: ageDaysOf(since, board.generatedAt),
  };
}

/**
 * 未确认且超龄的版本 Q&A：只保留问题与关联，不复制答案全文。
 *
 * 年龄锚点优先取条目自己的 updatedAt，缺省时退回版本 updatedAt；
 * 无法解析或未超过 INBOX_QA_AGE_DAYS 时返回 null（不进入队列）。
 */
function qaEntry(
  state: ProjectState,
  board: MissionBoard,
  qa: InboxVersionQa,
): InboxEntry | null {
  if (qa.versionId !== board.contract.target.id || qa.confirmed) return null;
  const since = qa.updatedAt ?? state.versions[qa.versionId]?.updatedAt ?? null;
  const ageDays = ageDaysOf(since, board.generatedAt);
  if (ageDays === null || ageDays <= INBOX_QA_AGE_DAYS) return null;
  const related =
    qa.relatedRef === undefined || qa.relatedRef.length === 0 ? '' : `（关联：${qa.relatedRef}）`;
  return {
    entityId: qa.id,
    target: { kind: 'qa', id: qa.id },
    type: 'finding',
    severity: 'warning',
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: 'unconfirmed_qa',
    message: `版本 Q&A「${qa.question}」已 ${ageDays} 天未确认${related}：讨论中的结论不能作为交付依据`,
    closeHint: `rdhub qa confirm ${qa.id}`,
    since,
    ageDays,
  };
}

/**
 * 未裁决决定条目：只收 open 决定，固定 info（只提示，不阻断任何命令）。
 *
 * 决定不归属某个版本：版本为项目级（versionId null），同一决定只出现一条；
 * 消息带标题 / 选项数 / 记录 revision / 年龄，关闭方式指向 decide resolve。
 */
function decisionEntry(decision: DecisionRecord, generatedAt: string): InboxEntry {
  const heading = decision.title ?? decision.question ?? decision.decisionId;
  const age = ageDaysOf(decision.recordedAt, generatedAt);
  return {
    entityId: decision.decisionId,
    target: { kind: 'decision', id: decision.decisionId },
    type: 'decision',
    severity: 'info',
    versionId: null,
    versionName: INBOX_PROJECT_SCOPE_NAME,
    sourceId: decision.decisionId,
    message: `未裁决决定「${heading}」：选项 ${decision.options.length} 条，记录于 revision ${decision.projectRevision}，${
      age === null ? '记录时间未知' : `已记录 ${age} 天`
    }`,
    closeHint: `rdhub decide resolve ${decision.decisionId} --option <key> --reason <原因>；查看简报：rdhub decide context --target decision:${decision.decisionId}`,
    since: decision.recordedAt,
    ageDays: age,
  };
}

/**
 * 回访条目：已裁决、带 revisitWhen 且其后确有项目事件的决定。
 *
 * 仍复用 decision 类型（同一决定不会同时是 open 与回访候选），固定 info；
 * 消息只报回访条件与已记录后续事件数，不判断条件语义，也不阻断任何命令。
 */
function decisionRevisitEntry(decision: DecisionRecord, generatedAt: string): InboxEntry | null {
  const candidate = decision.revisitCandidate;
  if (candidate === null) return null;
  const heading = decision.title ?? decision.question ?? decision.decisionId;
  const since =
    decision.lastRevisit?.revisitedAt ?? decision.resolution?.resolvedAt ?? decision.recordedAt;
  const age = ageDaysOf(since, generatedAt);
  return {
    entityId: decision.decisionId,
    target: { kind: 'decision', id: decision.decisionId },
    type: 'decision',
    severity: 'info',
    versionId: null,
    versionName: INBOX_PROJECT_SCOPE_NAME,
    sourceId: 'decision_revisit',
    message: `已裁决决定「${heading}」可回访：条件「${candidate.revisitWhen}」，其后 ${candidate.eventCount} 条事件（自 revision ${candidate.sinceRevision} 起），${
      age === null ? '时间未知' : `已过 ${age} 天`
    }`,
    closeHint: `rdhub decide revisit ${decision.decisionId} --reason <原因>；查看简报：rdhub decide context --target decision:${decision.decisionId}`,
    since,
    ageDays: age,
  };
}

/**
 * 重复推进条目：同一引用被多次尝试且最近连续未关闭。
 *
 * 只消费 outcome-ledger/v1 的聚合（attemptCount / consecutiveOpen / lastStatus…），
 * 不重算检查、审查或验收状态；严重度只是注意力级别：
 * 连续 2 次未关闭为 warning，超过阈值（≥3）为 blocking，但不阻断任何命令。
 */
function outcomeRepeatedEntry(
  version: { id: string; name: string },
  entry: OutcomeLedgerEntry,
): InboxEntry {
  const closedBy = entry.lastClosedBy === null ? '' : `/${entry.lastClosedBy}`;
  return {
    entityId: `outcome_repeated:${version.id}:${entry.ref}`,
    target: { kind: 'version', id: version.id },
    type: 'outcome_repeated',
    severity: entry.consecutiveOpen > OUTCOME_REPEAT_THRESHOLD ? 'blocking' : 'warning',
    versionId: version.id,
    versionName: version.name,
    sourceId: entry.ref,
    message: `同一引用「${entry.ref}」已有 ${entry.attemptCount} 次已应用尝试，最近连续 ${entry.consecutiveOpen} 次未关闭（最新 ${entry.lastStatus}${closedBy} · ${entry.lastPlanId}）`,
    closeHint: `rdhub outcome --version ${version.id} --ref ${entry.ref} 查看推进回执`,
    since: null,
    ageDays: null,
  };
}

/** 全部未回答问询；limit 用事件数 + 1，保证不因列表上限漏掉范围过滤前的条目。 */
function openInquiriesOf(state: ProjectState): InquiryEntry[] {
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  return buildInquiries(state, { status: 'open', limit: eventCount + 1 }).entries;
}

/**
 * 问询所属版本：与开工包的范围口径一致，只按实体归属确定，不猜版本。
 *
 * 项目范围与无法确定版本的实体为 null；版本、事项与版本目标沿现有归属解析。
 */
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
 * 问询条目：已回答不进入；blocking 问询为 blocking，其余为 warning。
 *
 * 只陈述「需要回答」，不把 blocking 误读成完成门禁；关闭方式统一指向 inquiry answer。
 */
function inquiryEntry(
  state: ProjectState,
  inquiry: InquiryEntry,
  generatedAt: string,
): InboxEntry {
  const versionId = inquiryVersionId(state, inquiry);
  const versionName =
    versionId === null
      ? INBOX_PROJECT_SCOPE_NAME
      : (state.versions[versionId]?.name ?? versionId);
  const scopeName =
    inquiry.scopeName ??
    (inquiry.scope === 'project' ? state.project.name : (inquiry.scopeId ?? '未知范围'));
  const optionsText =
    inquiry.options.length === 0
      ? '（无选项）'
      : inquiry.options
          .map(
            (option, index) =>
              `${index}. ${option.label}${option.tradeoff === null ? '' : `（${option.tradeoff}）`}`,
          )
          .join('；');
  const recommendation =
    inquiry.recommendationIndex === null
      ? '无'
      : `${inquiry.recommendationIndex}. ${
          inquiry.options[inquiry.recommendationIndex]?.label ?? '未知选项'
        }`;
  const age = ageDaysOf(inquiry.askedAt, generatedAt);
  return {
    entityId: inquiry.id,
    target: { kind: 'inquiry', id: inquiry.id },
    type: 'inquiry',
    severity: inquiry.blocking ? 'blocking' : 'warning',
    versionId,
    versionName,
    sourceId: inquiry.id,
    message: `问询「${inquiry.question}」需要回答；范围 ${inquiry.scope}「${scopeName}」；选项：${optionsText}；建议：${recommendation}；${
      age === null ? '提出时间未知' : `已提出 ${age} 天`
    }`,
    closeHint: `rdhub inquiry answer ${inquiry.id} --option <n>|--text <回答> --reason <原因>`,
    since: inquiry.askedAt,
    ageDays: age,
  };
}

/**
 * 回合条目：无裁决（verdict 为 continue，没有最终判断）或回流待处理。
 *
 * 同一回合的两种原因合并成一条；实体是 work 变更集 id，不同回合不互相吞并。
 */
function roundEntry(state: ProjectState, board: MissionBoard, round: MissionRound): InboxEntry {
  const noVerdict = round.verdict === 'continue';
  const pending = round.handoff === 'pending';
  const parts: string[] = [];
  if (noVerdict) parts.push('没有最终裁决（continue）');
  if (pending) parts.push(`回流待处理：${round.handoffPlanId}`);
  const since = roundTime(state, round.workPlanId);
  return {
    entityId: round.workPlanId,
    target: { kind: 'round', id: round.workPlanId },
    type: 'round',
    severity: 'warning',
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: round.workPlanId,
    message: `事项「${round.itemName}」的回合 revision ${round.revision}：${parts.join('；')}`,
    closeHint: pending
      ? `rdhub mission plan ${board.contract.target.name} 生成回流建议；或 rdhub work close ${round.itemName} --verdict <accept|rework|redirect> --reason <原因> --handoff`
      : `rdhub work ${round.itemName} 查看回合后裁决：rdhub work close ${round.itemName} --verdict <accept|rework|redirect> --reason <原因>`,
    since,
    ageDays: ageDaysOf(since, board.generatedAt),
  };
}

/**
 * 风险严重度映射：处置过期一律 blocking，有效处置降为 info；
 * 无处置时低 / 未知只提示，中 / 高 / 危急需要复核。
 *
 * 不重新判定风险等级：severity 直接来自 RiskView。
 */
function riskSeverity(risk: RiskView, status: RiskDispositionStatus): InboxSeverity {
  if (status === 'expired') return 'blocking';
  if (status === 'current') return 'info';
  return risk.severity === null || risk.severity === 'low' ? 'info' : 'warning';
}

function riskEntry(
  state: ProjectState,
  board: MissionBoard,
  risk: RiskView,
  today: string,
): InboxEntry {
  const since = state.items[risk.id]?.updatedAt ?? null;
  const severityText = risk.severity === null ? '严重度未知' : risk.severity;
  const disposition = currentRiskDisposition(state, risk.id, today);
  const record = disposition.record;
  const decision = record?.decision ?? null;
  const reviewAt = record?.reviewAt ?? null;
  const statusText =
    disposition.status === 'expired'
      ? '已过期'
      : disposition.status === 'current'
        ? '有效'
        : null;
  const dispositionText =
    decision === null
      ? ''
      : `；处置：${riskDispositionLabel(decision)}${
          record?.reason === null || record?.reason === undefined ? '' : `（${record.reason}）`
        }· ${
          reviewAt === null
            ? '未设复核点'
            : `复核点 ${reviewAt}${statusText === null ? '' : `（${statusText}）`}`
        }`;
  return {
    entityId: risk.id,
    target: { kind: 'risk', id: risk.id },
    type: 'risk',
    severity: riskSeverity(risk, disposition.status),
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: risk.id,
    message: `开放风险「${risk.name}」（${severityText}）${
      risk.mitigation === null ? '没有应对措施' : '已有应对措施'
    }${dispositionText}`,
    closeHint: `rdhub complete ${risk.name} --reason <结论> 或 rdhub cancel ${risk.name} --reason <原因>${
      risk.mitigation === null ? '；也可在 metadata.mitigation 补充应对' : ''
    }${
      disposition.status === 'expired'
        ? `；重新处置：rdhub risk dispose ${risk.name} <accept|mitigate|watch> --reason <原因> --review-at <YYYY-MM-DD>`
        : ''
    }`,
    since,
    ageDays: ageDaysOf(since, board.generatedAt),
  };
}

/**
 * 验收审查条目：复用 work/v1 的 buildWorkEpisode，不重写验收 / 证据时效规则。
 *
 * 可完成时仍需要人裁决，所以是 warning；不可完成是 blocking 并列出固定阻断原因。
 */
function reviewEntry(
  state: ProjectState,
  board: MissionBoard,
  itemId: string,
  options: BuildInboxOptions,
): InboxEntry {
  const item = state.items[itemId]!;
  const episode = buildWorkEpisode(state, itemId, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
  });
  const review = episode.outcome.review;
  const ready = review.readyToComplete;
  const since = item.updatedAt;

  const criterionById = new Map(
    review.criteria.map((criterion) => [criterion.id, criterion] as const),
  );
  const checkNotes: string[] = [];
  const reruns: string[] = [];
  for (const check of review.checks) {
    if (check.outcome !== 'fail' && check.outcome !== 'stale') continue;
    const criterion = criterionById.get(check.criterionId);
    const description = criterion?.description ?? check.criterionId;
    // 必要条件的结论已经写进 blockingReasons，不再重复；可选条件在这里补充。
    if (criterion?.required !== true) {
      checkNotes.push(
        `${check.outcome === 'fail' ? '检查未通过' : '检查已过期'}（可选）：${description}`,
      );
    }
    reruns.push(
      `rdhub check ${item.name} --criterion ${check.criterionId} -- ${check.command ?? '<命令>'}`,
    );
  }
  const checkSuffix = checkNotes.length === 0 ? '' : `；${checkNotes.join('；')}`;
  const rerunSuffix = reruns.length === 0 ? '' : `；重跑检查：${reruns.join('；')}`;

  return {
    entityId: itemId,
    target: { kind: 'item', id: itemId },
    type: 'review',
    severity: ready ? 'warning' : 'blocking',
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: itemId,
    message:
      (ready
        ? `事项「${item.name}」处于 review，验收审查可完成，等待裁决`
        : `事项「${item.name}」处于 review，验收审查未通过：${
            review.blockingReasons.length === 0
              ? '存在未知阻断'
              : review.blockingReasons.join('；')
          }`) + checkSuffix,
    closeHint:
      (ready
        ? `rdhub work close ${item.name} --verdict accept --reason <原因>；或 rdhub work ${item.name} 复核`
        : `rdhub work ${item.name} 查看验收审查；补齐证据或验收条件后 rdhub complete ${item.name}`) +
      rerunSuffix,
    since,
    ageDays: ageDaysOf(since, options.generatedAt),
  };
}

/**
 * 审查结论条目：最新结论是 reject 时进入判断台。
 *
 * - 有效驳回是 blocking；审查之后发生契约变更（固定闭集见 REVIEW_CONTRACT_EVENT_TYPES）
 *   则降为 warning，并提示重新审查；
 * - approve 不产生条目；
 * - 复用 review 类型，sourceId 固定为 review_verdict：entityId 与 review 状态条目同为事项 id，
 *   compareEntries 让审查结论优先，同一事项只保留一条；
 * - 失败条件读时从当前事项解析，悬空 id 显示为未知，不抛错。
 */
function reviewVerdictEntry(
  state: ProjectState,
  board: MissionBoard,
  itemId: string,
  record: ReviewRecord,
): InboxEntry {
  const item = state.items[itemId]!;
  const expiredBy = reviewExpiredBy(state, itemId, record);
  const findings = reviewFindingsOf(state, itemId, record).filter(
    (finding) => finding.status === 'fail' || finding.status === 'blocked',
  );
  const findingText =
    findings.length === 0
      ? '没有逐条失败条件'
      : findings
          .map((finding) => {
            const label =
              finding.description ?? `未知条件（${finding.criterionId}）`;
            return `${finding.status === 'fail' ? '不满足' : '无法判断'}：${label}${
              finding.note.length === 0 ? '' : ` · ${finding.note}`
            }`;
          })
          .join('；');
  const expiredText =
    expiredBy === null
      ? ''
      : `；审查记录于 revision ${record.projectRevision}，之后契约已变更（${expiredBy.type} · revision ${expiredBy.revision}），结论已过期，请重新审查`;
  return {
    entityId: itemId,
    target: { kind: 'item', id: itemId },
    type: 'review',
    severity: expiredBy === null ? 'blocking' : 'warning',
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: 'review_verdict',
    message: `事项「${item.name}」的最新审查结论是驳回（reject · revision ${
      record.projectRevision
    }）：${record.reason ?? '（无原因）'}；失败条件：${findingText}${expiredText}`,
    closeHint:
      expiredBy === null
        ? `rdhub review ${item.name} 复核；修订后 rdhub review record ${item.name} --verdict approve --reason <原因>`
        : `契约已变更：rdhub review ${item.name} 重新审查，再 rdhub review record ${item.name} --verdict approve|reject --reason <原因>`,
    since: record.recordedAt,
    ageDays: ageDaysOf(record.recordedAt, board.generatedAt),
  };
}

/**
 * 契约偏差严重度映射：固定规则，不重算 reconcile。
 *
 * 已确认偏差一律降为 info（不再占 blocking 名额）；未确认 blocking 保持 blocking，
 * 未确认 warning 保持 warning。
 */
function contractDeviationSeverity(deviation: WorkReconcileDeviation): InboxSeverity {
  if (deviation.acknowledged) return 'info';
  if (deviation.severity === 'blocking') return 'blocking';
  if (deviation.severity === 'warning') return 'warning';
  return 'info';
}

/**
 * 契约偏差条目：直接复用 reconcile/v1 的偏差，不在这里重新判定规则。
 *
 * entityId 带事项 / code / 来源实体，避免同一验收条件的多条偏差互相去重；
 * 已确认偏差仍保留，消息里带确认理由，关闭提示始终指向修复事实或 work ack。
 */
function contractDeviationEntry(
  state: ProjectState,
  board: MissionBoard,
  item: { id: string; name: string },
  deviation: WorkReconcileDeviation,
): InboxEntry {
  const since = state.items[item.id]?.updatedAt ?? null;
  const ackText = deviation.acknowledged
    ? `；已确认：${deviation.ackReason ?? '（无理由）'}`
    : '';
  const ackHint =
    !deviation.acknowledged && deviation.severity === 'blocking'
      ? `；或确认偏差：rdhub work ack ${item.name} --code ${deviation.code} --entity ${deviation.entityId} --reason <原因>`
      : '';
  return {
    entityId: `contract_deviation:${item.id}:${deviation.code}:${deviation.entityId}`,
    target: { kind: 'item', id: item.id },
    type: 'contract_deviation',
    severity: contractDeviationSeverity(deviation),
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: deviation.code,
    message: `事项「${item.name}」契约偏差 ${deviation.code}（来源 ${deviation.entityId}）：${deviation.message}${ackText}`,
    closeHint: `${deviation.closeHint}${ackHint}`,
    since,
    ageDays: ageDaysOf(since, board.generatedAt),
  };
}

/** 未解释漂移固定 warning：提醒复核，不冒充 blocking 门禁。 */
const INBOX_SCOPE_DRIFT_SEVERITY: InboxSeverity = 'warning';

/** 失效决定固定 warning：需要重新决定，但不阻断任何命令。 */
const INBOX_SCOPE_DECISION_SEVERITY: InboxSeverity = 'warning';

/**
 * 范围漂移条目：复用 alignment/v1 的 effectiveScope，不在这里重算决定匹配。
 *
 * 固定规则：
 * - 只有未解释漂移进入队列（warning）；已解释漂移仍保留在对账投影里，不重复刷屏；
 * - 失效决定单独一条 warning，关闭方式明确要求重新决定；
 * - 没有对账记录时不产生条目：先有对账，才有可解释的漂移。
 */
function scopeDriftEntries(
  state: ProjectState,
  board: MissionBoard,
  generatedAt: string,
): InboxEntry[] {
  const version = board.contract.target;
  const effective = effectiveScope(state, version.id, { generatedAt });
  if (effective.latest === null) return [];
  const since = effective.latest.recordedAt;
  const entries: InboxEntry[] = [];

  for (const drift of effective.drift) {
    // 已解释漂移不重复刷屏；失效决定由下面的「需要重新决定」条目统一提示。
    if (drift.explained || drift.invalidDecision !== null) continue;
    const clause = drift.kind === 'uncovered_clause';
    entries.push({
      entityId: `scope_drift:${version.id}:${drift.targetKind}:${drift.targetId}`,
      target:
        drift.targetKind === 'goal'
          ? { kind: 'goal', id: drift.targetId }
          : { kind: 'version', id: version.id },
      type: 'scope_drift',
      severity: INBOX_SCOPE_DRIFT_SEVERITY,
      versionId: version.id,
      versionName: version.name,
      sourceId: drift.kind,
      message: clause
        ? `版本「${version.name}」对账子句「${drift.snapshot}」（${drift.targetId}）未覆盖任何当前有效目标，且没有范围决定解释`
        : `版本「${version.name}」目标「${drift.snapshot}」（${drift.targetId}）未被任何对账子句或支撑目标引用，且没有范围决定解释`,
      closeHint: clause
        ? `rdhub scope ${version.name} 查看漂移；rdhub align record <文件> 重新对账，或 rdhub scope record ${version.name} --from <文件> 记录范围决定`
        : `rdhub scope ${version.name} 查看漂移；为目标补充子句引用后 rdhub align record <文件>，或 rdhub scope record ${version.name} --from <文件> 记录范围决定`,
      since,
      ageDays: ageDaysOf(since, generatedAt),
    });
  }

  for (const decision of effective.invalidDecisions) {
    entries.push({
      entityId: `scope_decision:${version.id}:${decision.targetKind}:${decision.targetId}`,
      target:
        decision.targetKind === 'goal'
          ? { kind: 'goal', id: decision.targetId }
          : { kind: 'version', id: version.id },
      type: 'scope_drift',
      severity: INBOX_SCOPE_DECISION_SEVERITY,
      versionId: version.id,
      versionName: version.name,
      sourceId: 'invalid_decision',
      message: `版本「${version.name}」的范围决定 ${decision.decisionId}（${decision.targetKind} ${decision.targetId} → ${decision.resolution}）已失效（${
        decision.invalidReason === 'target_missing' ? '目标已不存在' : '目标快照已变化'
      }）：需要重新决定`,
      closeHint: `rdhub scope ${version.name} 查看失效决定：需要重新决定；rdhub scope record ${version.name} --from <文件>`,
      since: decision.recordedAt,
      ageDays: ageDaysOf(decision.recordedAt, generatedAt),
    });
  }

  return entries;
}

/**
 * 未处置审查发现条目：直接复用 finding/v1 的 open 投影，不重算处置规则。
 *
 * - 只收 fail / blocked / concern；pass 表示条件已满足，不进入判断台；
 * - 严重度映射：fail / blocked → blocking（high），concern → warning（medium）；
 * - entityId 固定为 findingId：同一发现只出现一条；
 * - 消息带来源审查与事项，关闭方式指向 finding resolve。
 */
function reviewFindingEntry(
  state: ProjectState,
  board: MissionBoard,
  finding: FindingRecord,
): InboxEntry {
  const item = finding.itemId === null ? undefined : state.items[finding.itemId];
  const itemName = item?.name ?? finding.itemId ?? '未知事项';
  const criterion = item?.criteria.find((entry) => entry.id === finding.criterionId);
  const criterionText = criterion?.description ?? `未知条件（${finding.criterionId}）`;
  const reviewLabel = finding.reviewId ?? finding.reviewEventId;
  const noteText = finding.note.length === 0 ? '' : ` · ${finding.note}`;
  return {
    entityId: finding.findingId,
    target:
      finding.itemId === null
        ? { kind: 'unknown', id: finding.findingId }
        : { kind: 'item', id: finding.itemId },
    type: 'review_finding',
    severity: finding.findingStatus === 'concern' ? 'warning' : 'blocking',
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: finding.findingId,
    message: `事项「${itemName}」的审查发现 ${finding.findingId}（${finding.findingStatus} · 来源审查 ${reviewLabel} · revision ${finding.recordedRevision}）：${criterionText}${noteText}`,
    closeHint: `rdhub finding resolve ${finding.findingId} --resolution <fixed|accepted|deferred|invalid> --reason <原因>`,
    since: finding.recordedAt,
    ageDays: ageDaysOf(finding.recordedAt, board.generatedAt),
  };
}

/**
 * 版本交付条目：处于 review 且没有「针对当前 revision」的 ship 裁决。
 *
 * 三种原因用不同文案区分：未裁决 / ship 已过期 / 被 hold。
 * entityId 使用交付事实的合成键，避免与同一版本的 mission finding 在去重时互相吞并。
 */
function deliveryEntry(
  state: ProjectState,
  board: MissionBoard,
  latest: DeliveryDecisionRecord | null,
  shipState: 'missing' | 'hold' | 'stale',
): InboxEntry {
  const version = board.contract.target;
  const since = latest?.recordedAt ?? state.versions[version.id]?.updatedAt ?? null;
  const command = `rdhub delivery record ${version.name} ship --reason <原因>`;
  const reasonSuffix =
    latest?.reason === null || latest?.reason === undefined ? '' : `：${latest.reason}`;
  const message =
    shipState === 'hold'
      ? `版本「${version.name}」处于 review，交付被 hold 暂缓${reasonSuffix}：确认交付需重新裁决 ship`
      : shipState === 'stale'
        ? `版本「${version.name}」处于 review，交付 ship 裁决已过期（记录于 revision ${
            latest?.projectRevision ?? '未知'
          }，当前 ${state.project.revision}）：请重新裁决`
        : `版本「${version.name}」处于 review，尚未记录交付裁决：完成前必须针对当前状态给出 ship`;
  return {
    entityId: `delivery:${version.id}`,
    target: { kind: 'version', id: version.id },
    type: 'delivery',
    severity: 'blocking',
    versionId: version.id,
    versionName: version.name,
    sourceId: latest?.eventId ?? version.id,
    message,
    closeHint: `${command}；rdhub delivery ${version.name} 查看审查`,
    since,
    ageDays: ageDaysOf(since, board.generatedAt),
  };
}

/** 进行中但被依赖阻塞：阻塞原因复用 ProjectCalculator，不重新判定依赖规则。 */
function blockedEntry(
  state: ProjectState,
  calculator: ProjectCalculator,
  board: MissionBoard,
  itemId: string,
): InboxEntry {
  const item = state.items[itemId]!;
  const blockers = calculator.blockedBy(itemId);
  const names = blockers.map(
    (reason) => state.items[reason.prerequisiteId]?.name ?? reason.prerequisiteId,
  );
  const since = item.updatedAt;
  return {
    entityId: itemId,
    target: { kind: 'item', id: itemId },
    type: 'blocked',
    severity: 'warning',
    versionId: board.contract.target.id,
    versionName: board.contract.target.name,
    sourceId: itemId,
    message: `事项「${item.name}」正在推进但被 ${blockers.length} 个前置阻塞：${names.join('、')}`,
    closeHint: `完成或取消前置，或 rdhub dep rm <前置> ${item.name}；rdhub brief ${item.name} 查看依赖`,
    since,
    ageDays: ageDaysOf(since, board.generatedAt),
  };
}

/**
 * 每个事项的最新审查结论。
 *
 * projectReviews 已按 revision 倒序，第一次出现即最新；旧 / 坏事件缺少 itemId 时不归到任何事项。
 */
function latestReviewsByItem(state: ProjectState): Map<string, ReviewRecord> {
  const byItem = new Map<string, ReviewRecord>();
  for (const record of projectReviews(state)) {
    if (record.itemId === null || byItem.has(record.itemId)) continue;
    byItem.set(record.itemId, record);
  }
  return byItem;
}

/** 按事项归档需要处置的未决发现：同一发现只出现一次。 */
function openFindingsByItem(state: ProjectState): Map<string, FindingRecord[]> {
  const byItem = new Map<string, FindingRecord[]>();
  for (const finding of openActionableFindings(state)) {
    if (finding.itemId === null) continue;
    const list = byItem.get(finding.itemId);
    if (list === undefined) byItem.set(finding.itemId, [finding]);
    else list.push(finding);
  }
  return byItem;
}

/** 一个版本任务台的待判断事实；全部复用既有投影，不重算 mission / work 规则。 */
function entriesOfBoard(
  state: ProjectState,
  calculator: ProjectCalculator,
  board: MissionBoard,
  options: BuildInboxOptions,
  latestReviews: ReadonlyMap<string, ReviewRecord>,
  findingsByItem: ReadonlyMap<string, FindingRecord[]>,
): InboxEntry[] {
  const entries: InboxEntry[] = [];
  const reviewFindingEntries: InboxEntry[] = [];

  for (const finding of board.findings) {
    entries.push(findingEntry(state, board, finding));
  }

  // 对账漂移与范围决定：与 alignment / brief 共用 effectiveScope，不重算匹配规则。
  entries.push(...scopeDriftEntries(state, board, options.generatedAt));

  // 重复推进：只消费台账聚合，不重算任何状态；上限取最大整数，避免默认截断吞掉条目。
  for (const ledgerEntry of buildOutcomeLedger(state, board.contract.target.id, {
    generatedAt: board.generatedAt,
    limit: Number.MAX_SAFE_INTEGER,
  }).entries) {
    if (!ledgerEntry.repeated) continue;
    entries.push(outcomeRepeatedEntry(board.contract.target, ledgerEntry));
  }

  for (const qa of options.versionQa ?? []) {
    const entry = qaEntry(state, board, qa);
    if (entry !== null) entries.push(entry);
  }

  for (const round of board.rounds) {
    if (round.verdict !== 'continue' && round.handoff !== 'pending') continue;
    entries.push(roundEntry(state, board, round));
  }

  const today = riskToday(options.today, board.generatedAt);
  for (const risk of board.contract.risks) {
    entries.push(riskEntry(state, board, risk, today));
  }

  // 版本处于 review 时，交付门禁要求一次针对当前 revision 的 ship 裁决。
  if (board.contract.target.status === 'review') {
    const ship = deliveryShipStatus(state, board.contract.target.id);
    if (ship.state !== 'current') {
      entries.push(deliveryEntry(state, board, ship.latest, ship.state));
    }
  }

  for (const itemId of descendantItemIds(state, board.contract.target.id)) {
    const item = state.items[itemId];
    if (item === undefined || item.deletedAt !== null || item.type === RISK_ITEM_TYPE) {
      continue;
    }
    const latestReview = latestReviews.get(itemId);
    if (
      latestReview !== undefined &&
      latestReview.verdict === 'reject' &&
      item.status !== 'completed' &&
      item.status !== 'cancelled'
    ) {
      entries.push(reviewVerdictEntry(state, board, itemId, latestReview));
    }
    if (item.status === 'review') {
      entries.push(reviewEntry(state, board, itemId, options));
    }
    if (item.status === 'in_progress' && calculator.blockedBy(itemId).length > 0) {
      entries.push(blockedEntry(state, calculator, board, itemId));
    }
    if (item.status !== 'completed' && item.status !== 'cancelled') {
      const reconcile = buildWorkReconcile(state, itemId);
      for (const deviation of reconcile.deviations) {
        if (deviation.code === 'contract_missing') continue;
        entries.push(contractDeviationEntry(state, board, item, deviation));
      }
    }
    for (const finding of findingsByItem.get(itemId) ?? []) {
      reviewFindingEntries.push(reviewFindingEntry(state, board, finding));
    }
  }

  // 未处置发现先按严重度与年龄排序，再按版本截断，避免淹没其它判断事实。
  reviewFindingEntries.sort(compareEntries);
  entries.push(...reviewFindingEntries.slice(0, INBOX_REVIEW_FINDING_LIMIT));

  return entries;
}

/**
 * 同一实体、同一类型下的来源优先级。
 *
 * 审查结论（review_verdict）优先于验收审查状态：事项同时处于 review 且有有效驳回时，
 * 去重只保留审查结论，不再重复刷屏。
 */
const INBOX_SOURCE_RANK: Readonly<Record<string, number>> = { review_verdict: 0 };

function sourceRank(sourceId: string): number {
  return INBOX_SOURCE_RANK[sourceId] ?? 1;
}

/** 年龄排序：已知时间在前且旧的在先；无法解析的时间排最后，不按 0 天兜底。 */
function compareSince(a: InboxEntry, b: InboxEntry): number {
  const at = a.since === null ? null : Date.parse(a.since);
  const bt = b.since === null ? null : Date.parse(b.since);
  if (at === null && bt === null) return 0;
  if (at === null) return 1;
  if (bt === null) return -1;
  return at - bt;
}

/**
 * 固定排序：严重度 → 类型 → 实体 → 来源优先级 → 来源 → 说明。
 *
 * 未处置发现是同类事实：同一严重度下按年龄（旧的先）再按 findingId，
 * 让长期未处置的发现先被看到；其它类型保持原有排序。
 */
function compareEntries(a: InboxEntry, b: InboxEntry): number {
  const severity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (severity !== 0) return severity;
  const type = INBOX_ENTRY_TYPES.indexOf(a.type) - INBOX_ENTRY_TYPES.indexOf(b.type);
  if (type !== 0) return type;
  if (a.type === 'review_finding' && b.type === 'review_finding') {
    const age = compareSince(a, b);
    if (age !== 0) return age;
  }
  return (
    a.entityId.localeCompare(b.entityId) ||
    sourceRank(a.sourceId) - sourceRank(b.sourceId) ||
    a.sourceId.localeCompare(b.sourceId) ||
    a.message.localeCompare(b.message)
  );
}

/**
 * 按实体去重：排序后的第一条即该实体的最高优先级事实。
 *
 * 典型例子：高严重度风险同时出现在 mission finding 与开放风险里，只保留一条。
 */
function dedupeByEntity(entries: readonly InboxEntry[]): InboxEntry[] {
  const seen = new Set<string>();
  const out: InboxEntry[] = [];
  for (const entry of entries) {
    if (seen.has(entry.entityId)) continue;
    seen.add(entry.entityId);
    out.push(entry);
  }
  return out;
}

function countEntries(entries: readonly InboxEntry[]): InboxCounts {
  const bySeverity: Record<InboxSeverity, number> = { blocking: 0, warning: 0, info: 0 };
  const byType: Record<InboxEntryType, number> = {
    finding: 0,
    review_finding: 0,
    round: 0,
    risk: 0,
    review: 0,
    delivery: 0,
    blocked: 0,
    proposal: 0,
    inquiry: 0,
    contract_deviation: 0,
    scope_drift: 0,
    decision: 0,
    outcome_repeated: 0,
  };
  for (const entry of entries) {
    bySeverity[entry.severity] += 1;
    byType[entry.type] += 1;
  }
  return { total: entries.length, bySeverity, byType };
}

/**
 * 生成判断队列。
 *
 * 纯函数、只读：
 * - 默认遍历全部未取消版本；显式 --version 时只处理该版本，解析错误与 mission 一致；
 * - 聚合全部来自既有投影：任务台发现 / 回合 / 风险、work 验收审查、依赖阻塞、
 *   未处置审查发现（fail / blocked / concern），以及未确认且超龄的版本 Q&A
 *   （只保留问题与关联，closeHint 指向 qa confirm）；
 * - 固定严重度与类型排序，按实体去重；limit 只截断输出，counts 与 entries 一致；
 * - generatedAt 由调用方注入，年龄无法解析时为 null；
 * - resolved 只回读事件流里的裁决 / 回流 / 完成 / 重开，与 entries / counts 独立；
 * - 不产生事件、不改 revision。
 */
export function buildInbox(state: ProjectState, options: BuildInboxOptions): Inbox {
  const limit = options.limit ?? INBOX_ENTRY_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }

  // 提案事件合法性与状态统一由 projectProposals 投影收口；重复 / 畸形事件 fail fast。
  const proposals = projectProposals(state);

  // Q&A 由判断队列自己按年龄阈值收口，不再交给 mission 的 unconfirmed_qa 发现，
  // 否则未超龄的讨论也会混进队列。
  const briefOptions = {
    generatedAt: options.generatedAt,
    ...(options.today === undefined ? {} : { today: options.today }),
    ...(options.derived === undefined ? {} : { derived: options.derived }),
  };

  const boards: MissionBoard[] = [];
  if (options.version !== undefined) {
    // 与 mission 共用同一入口：未知 / 已删除 / 重名版本的错误完全同口径。
    boards.push(buildMissionBoard(state, options.version, briefOptions));
  } else {
    for (const version of activeVersions(state)) {
      boards.push(buildMissionBoard(state, version.id, briefOptions));
    }
  }

  const calculator = new ProjectCalculator(state, options.derived);
  const latestReviews = latestReviewsByItem(state);
  const findingsByItem = openFindingsByItem(state);
  const entries: InboxEntry[] = [];
  for (const board of boards) {
    entries.push(
      ...entriesOfBoard(state, calculator, board, options, latestReviews, findingsByItem),
    );
  }

  // 提案独立于版本任务台收集一次：同一提案只出现一条，不会按版本重复。
  // 显式 --version 时保留该版本提案与项目级提案，其它版本的提案不混入。
  const targetVersionId = options.version === undefined ? null : (boards[0]?.contract.target.id ?? null);
  for (const proposal of proposals) {
    if (proposal.status !== 'proposed') continue;
    const versionId = proposalVersionId(state, proposal);
    if (
      options.version !== undefined &&
      versionId !== null &&
      versionId !== targetVersionId
    ) {
      continue;
    }
    entries.push(proposalEntry(state, proposal, options.generatedAt, versionId));
  }

  // 问询同样独立于版本任务台收集一次：同一问询只出现一条，不会按版本重复。
  // 已回答不进入；默认聚合跳过已取消 / 已删除版本，显式 --version 仍可指定。
  for (const inquiry of openInquiriesOf(state)) {
    const versionId = inquiryVersionId(state, inquiry);
    if (versionId !== null) {
      const version = state.versions[versionId];
      if (version === undefined || version.deletedAt !== null) continue;
      if (options.version !== undefined) {
        if (versionId !== targetVersionId) continue;
      } else if (version.status === 'cancelled') {
        continue;
      }
    }
    entries.push(inquiryEntry(state, inquiry, options.generatedAt));
  }

  // 决定独立于版本任务台收集一次：open 决定进入未裁决条目；
  // resolved 且满足回访候选的进入回访条目；被取代的决定两者都不进入。
  const decisions = projectDecisions(state);
  for (const decision of decisions) {
    if (decision.status === 'open') {
      entries.push(decisionEntry(decision, options.generatedAt));
      continue;
    }
    if (decision.status !== 'resolved') continue;
    const revisitEntry = decisionRevisitEntry(decision, options.generatedAt);
    if (revisitEntry !== null) entries.push(revisitEntry);
  }

  const deduped = dedupeByEntity(entries.sort(compareEntries));
  const limited = deduped.slice(0, limit);

  return {
    schemaVersion: INBOX_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    versionId: targetVersionId,
    total: deduped.length,
    truncated: limited.length < deduped.length,
    entries: limited,
    counts: countEntries(limited),
    resolved: collectResolved(state, proposals, decisions),
  };
}
