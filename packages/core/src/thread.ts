import { buildWorkBrief, type WorkBrief } from './brief.js';
import { changeOfEvent } from './changes.js';
import type { Command } from './commands.js';
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import { ancestorItemIds, descendantItemIds } from './graph.js';
import { planMetaOfEvent } from './plan.js';
import {
  projectReviews,
  type ReviewFindingStatus,
  type ReviewRecord,
  type ReviewVerdict,
} from './review.js';
import {
  RISK_ITEM_TYPE,
  type DomainEvent,
  type DomainEventType,
  type LifecycleStatus,
  type ProjectState,
  type RiskView,
} from './types.js';
import { missionHandoffPlanId, type WorkVerdictId } from './work.js';

/**
 * 工作线程协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件。
 */
export const THREAD_SCHEMA_VERSION = 'thread/v1' as const;

/** 回流处理状态：只按 handoff 变更集是否出现在事件流判断，不新增存储字段。 */
export type ThreadHandoffStatus = 'applied' | 'pending';

/** 一个回合里的目标变化；只投影事件已有的事实。 */
export interface ThreadGoalChange {
  goalId: string;
  /** goal：change_goal 改写目标描述；progress：目标进度前后值。 */
  field: 'goal' | 'progress';
  before: unknown;
  after: unknown;
}

/**
 * 回合的关键产出。
 *
 * 全部从事件 payload 读取：推进记录 id、证据 id、改动事实 id、目标变化与新建风险。
 * 没有产出的字段保持空数组，不用 null 省略。
 */
export interface ThreadRoundOutputs {
  recordIds: string[];
  evidenceIds: string[];
  /** 该回合事件里的改动事实 id（changeId = 事件 id），去重并排序。 */
  changeIds: string[];
  goalChanges: ThreadGoalChange[];
  newRiskIds: string[];
}

/** 一个工作回合：work:<itemId>:<revision> 的事件聚合 + 配对的 handoff 状态。 */
export interface ThreadRound {
  itemId: string;
  /** 回合起始 revision（来自 planId，不是事件 revision）。 */
  revision: number;
  workPlanId: string;
  handoffPlanId: string;
  /** 从该回合事件推导的裁决；只作展示，不重新判定门禁。 */
  verdict: WorkVerdictId;
  handoff: ThreadHandoffStatus;
  /** 该回合落库的命令类型（由事件类型还原），去重并排序。 */
  commandTypes: string[];
  outputs: ThreadRoundOutputs;
}

/** 未决来源；顺序即输出顺序。 */
export type ThreadPendingSource =
  | 'criterion'
  | 'missing_evidence'
  | 'risk'
  | 'handoff'
  | 'blocked';

export const THREAD_PENDING_SOURCES: readonly ThreadPendingSource[] = [
  'criterion',
  'missing_evidence',
  'risk',
  'handoff',
  'blocked',
];

/**
 * 一条未决线程。
 *
 * 只来自当前事实：未满足的必要验收条件、缺证据、关联的开放风险、
 * 待处理回流与依赖阻塞；不猜测未落库的建议。
 */
export interface ThreadPendingEntry {
  source: ThreadPendingSource;
  /** 具体实体 / 变更集 id（验收条件、风险、handoff planId、前置事项）。 */
  id: string;
  /** 需要处理的实体 id；与 id 相同，保留字段便于后续按来源收窄。 */
  entityId: string;
  /** 人读说明：缺了什么、为什么未决。 */
  message: string;
}

/**
 * 会让审查结论过期的契约变更事件：固定闭集。
 *
 * 只认重开、状态变化（含完成 / 取消）、验收条件更新、证据提交、目标变化与父级移动；
 * 推进记录、检查、依赖、交付裁决等其它事件不改变验收契约，不算过期。
 * 规则同时写在 inbox / thread 测试里：新增事件类型必须先决定是否属于契约变更。
 */
export const REVIEW_CONTRACT_EVENT_TYPES: readonly DomainEventType[] = [
  'item.reopened',
  'item.status_changed',
  'item.completed',
  'item.cancelled',
  'criterion.updated',
  'evidence.submitted',
  'goal.changed',
  'item.moved',
];

/** 触发审查过期的契约变更：只记录事件事实，不复制 payload。 */
export interface ThreadReviewChange {
  eventId: string;
  type: DomainEventType;
  revision: number;
  occurredAt: string;
}

/** 逐条条件发现：条件描述读时从当前事项解析，悬空 id 不伪造。 */
export interface ThreadReviewFinding {
  criterionId: string;
  /** 当前验收条件描述；条件已不存在时为 null。 */
  description: string | null;
  status: ReviewFindingStatus;
  note: string;
}

/** 一条审查结论在线程里的投影。 */
export interface ThreadReviewEntry {
  reviewId: string | null;
  eventId: string;
  verdict: ReviewVerdict | null;
  reason: string | null;
  reviewedRevision: number | null;
  /** 审查事件提交后的项目 revision。 */
  projectRevision: number;
  recordedAt: string;
  /**
   * 结论归属的回合区间：结论之前最近的回合起始 revision。
   *
   * 早于所有回合时为 null；使用全部回合计算，不受 rounds 的 limit 影响。
   */
  roundRevision: number | null;
  /** 结论之后是否发生过契约变更。 */
  expired: boolean;
  /** 最早一条导致过期的契约变更；未过期时为 null。 */
  expiredBy: ThreadReviewChange | null;
  findings: ThreadReviewFinding[];
}

/**
 * 工作线程里的审查事实。
 *
 * latest / expired / findings 是最新结论的便捷视图；history 保留全部结论（最新在前），
 * 顺序与 review/v1 的 projectReviews 完全一致。
 */
export interface WorkThreadReview {
  latest: ThreadReviewEntry | null;
  /** 最新结论是否过期；没有结论时为 false。 */
  expired: boolean;
  /** 最新结论的逐条条件发现；没有结论时为空数组。 */
  findings: ThreadReviewFinding[];
  history: ThreadReviewEntry[];
}

/**
 * 一个事项的工作线程：历史回合 + 当前未决 + 审查事实。
 *
 * 与 work / mission 共用同一套事件聚合与裁决口径：
 * work 负责当前回合的契约与动作，mission 负责版本任务台，thread 只做「历史与未决」主干。
 */
export interface WorkThread {
  schemaVersion: typeof THREAD_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  target: {
    id: string;
    name: string;
    type: string;
    status: LifecycleStatus;
  };
  /** 派生进度；未知保持 null，绝不按 0 兜底。 */
  progress: number | null;
  /** 全部回合，revision 倒序；超过 limit 时只保留最近的 limit 个。 */
  rounds: ThreadRound[];
  /** 当前未决，固定排序；不受 rounds 的 limit 影响。 */
  pending: ThreadPendingEntry[];
  /** 审查事实：最新结论、过期状态、逐条条件发现与稳定历史。 */
  review: WorkThreadReview;
}

export interface BuildWorkThreadOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 回合上限；必须是正整数，默认不截断。 */
  limit?: number;
}

/** 上一回合摘要：只放 id、状态与一句话，完整明细仍在 WorkThread.rounds。 */
export interface WorkThreadRoundSummary {
  revision: number;
  workPlanId: string;
  handoffPlanId: string;
  verdict: WorkVerdictId;
  handoff: ThreadHandoffStatus;
  /** 一句话说明从哪来；固定文案，不复制回合产出。 */
  message: string;
}

/**
 * work 回合携带的线程摘要。
 *
 * 与 thread 命令同一口径（同一 buildWorkThread 结果）：只放 id、状态与一句话，
 * 不复制完整回合产出；固定排序，同一 revision 输出稳定。
 */
export interface WorkThreadSummary {
  /** 上一回合：最近一个 work 回合；没有回合时为 null。 */
  previousRound: WorkThreadRoundSummary | null;
  /** 待处理回流的 handoff planId；按回合 revision 倒序，同 revision 按 planId。 */
  pendingHandoffs: string[];
  /** 未决条数与 id；ids 与 thread.pending 一一对应，保持其固定顺序。 */
  pending: {
    count: number;
    ids: string[];
  };
}

/**
 * 解析 work:<itemId>:<revision>。
 *
 * 畸形 id（缺事项、缺 revision、负数、小数、非数字）一律返回 null，
 * 调用方据此把该变更集排除在线程之外，绝不猜一个回合。
 */
function parseRoundPlanId(
  planId: string,
  prefix: 'work:' | 'handoff:',
): { itemId: string; revision: number } | null {
  if (!planId.startsWith(prefix)) return null;
  const rest = planId.slice(prefix.length);
  const at = rest.lastIndexOf(':');
  if (at <= 0) return null;
  const itemId = rest.slice(0, at);
  const revisionText = rest.slice(at + 1);
  if (!/^\d+$/.test(revisionText)) return null;
  const revision = Number(revisionText);
  if (!Number.isSafeInteger(revision)) return null;
  return { itemId, revision };
}

/** work 变更集 id 的解析口径；畸形返回 null。 */
export function parseWorkPlanId(
  planId: string,
): { itemId: string; revision: number } | null {
  return parseRoundPlanId(planId, 'work:');
}

/** handoff 变更集 id 的解析口径；畸形返回 null。 */
export function parseHandoffPlanId(
  planId: string,
): { itemId: string; revision: number } | null {
  return parseRoundPlanId(planId, 'handoff:');
}

/**
 * 从 work 变更集的事件推导裁决：只看已落库的事实，不重跑门禁。
 *
 * 固定优先级：改向（goal.changed）→ 接受（item.completed）→ 打回（item.reopened）→
 * 推进记录里的改向 / 验收审查 → 继续。mission 与 thread 共用这一实现。
 */
export function roundVerdict(
  state: ProjectState,
  events: readonly DomainEvent[],
): WorkVerdictId {
  if (events.some((event) => event.type === 'goal.changed')) return 'redirect';
  if (events.some((event) => event.type === 'item.completed')) return 'accept';
  if (events.some((event) => event.type === 'item.reopened')) return 'rework';

  for (const event of events) {
    if (event.type === 'item.status_changed' && event.payload['to'] === 'in_progress') {
      return 'rework';
    }
    if (event.type !== 'progress_record.added') continue;
    const recordId = event.payload['recordId'];
    const record = state.progressRecords.find((entry) => entry.id === recordId);
    if (record === undefined) continue;
    if (record.decisions.startsWith('改向：')) return 'redirect';
    if (record.decisions.startsWith('验收审查')) return 'rework';
  }
  return 'continue';
}

/**
 * 事件类型 → 命令类型。
 *
 * 事件是命令唯一落库的结果，没有单独保存命令类型；这里只做固定还原，
 * 无法唯一判断的 criterion.updated 按 payload 区分，未知事件保留事件名。
 */
const EVENT_COMMAND: Partial<Record<DomainEventType, Command['type']>> = {
  'project.created': 'set_project_direction',
  'project.updated': 'set_project_direction',
  'project.direction_changed': 'set_project_direction',
  'item.created': 'create_node',
  'system.created': 'create_node',
  'version.created': 'create_node',
  'item.updated': 'update_node',
  'item.moved': 'move_node',
  'item.decomposed': 'decompose_node',
  'item.status_changed': 'change_status',
  'item.completed': 'complete_node',
  'item.reopened': 'reopen_node',
  'item.cancelled': 'cancel_node',
  'item.deleted': 'delete_node',
  'item.progress_changed': 'set_progress',
  'item.weight_changed': 'set_weight',
  'item.system_linked': 'link_system',
  'item.system_unlinked': 'unlink_system',
  'item.activated': 'set_item_active',
  'item.deactivated': 'set_item_active',
  'item.active_in_system_changed': 'set_item_active_in_system',
  'system.relation_added': 'link_system_relation',
  'system.relation_removed': 'unlink_system_relation',
  'goal.created': 'create_goal',
  'goal.updated': 'update_goal',
  'goal.changed': 'change_goal',
  'goal.deleted': 'delete_goal',
  'goal.item_linked': 'link_goal_item',
  'goal.item_unlinked': 'unlink_goal_item',
  'dependency.added': 'add_dependency',
  'dependency.removed': 'remove_dependency',
  'evidence.submitted': 'submit_evidence',
  'progress_record.added': 'add_progress_record',
  'version.expectation_changed': 'set_version_expectation',
};

function commandTypeOf(event: DomainEvent): string {
  if (event.type === 'criterion.updated') {
    if (event.payload['created'] === true) return 'add_criterion';
    if (
      event.payload['resetStatus'] === true ||
      typeof event.payload['description'] === 'string'
    ) {
      return 'update_criterion';
    }
    return 'set_criterion_status';
  }
  return EVENT_COMMAND[event.type] ?? event.type;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

interface GoalDeltaFact {
  goalId: string;
  before: unknown;
  after: unknown;
}

function goalDeltaFacts(value: unknown): GoalDeltaFact[] {
  if (!Array.isArray(value)) return [];
  const facts: GoalDeltaFact[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const goalId = stringValue(record['goalId']);
    if (goalId === null) continue;
    facts.push({
      goalId,
      before: record['before'] ?? null,
      after: record['after'] ?? null,
    });
  }
  return facts;
}

/** 回合关键产出：只读 payload，不做二次业务判断。 */
function roundOutputs(state: ProjectState, events: readonly DomainEvent[]): ThreadRoundOutputs {
  const recordIds = new Set<string>();
  const evidenceIds = new Set<string>();
  const changeIds = new Set<string>();
  const newRiskIds = new Set<string>();
  const goalChanges: ThreadGoalChange[] = [];
  const seenProgress = new Set<string>();

  for (const event of events) {
    if (event.type === 'change.recorded') {
      // 与 changes.ts 同一解析：坏 payload 不进产出，changeId 就是事件 id。
      const change = changeOfEvent(event);
      if (change !== null) changeIds.add(change.changeId);
      continue;
    }

    if (event.type === 'progress_record.added') {
      const recordId = stringValue(event.payload['recordId']);
      if (recordId !== null) recordIds.add(recordId);
      for (const delta of goalDeltaFacts(event.payload['goalDeltas'])) {
        goalChanges.push({
          goalId: delta.goalId,
          field: 'progress',
          before: delta.before,
          after: delta.after,
        });
        seenProgress.add(`${delta.goalId}:${JSON.stringify(delta.after)}`);
      }
      continue;
    }

    if (event.type === 'evidence.submitted') {
      const evidenceId = stringValue(event.payload['evidenceId']);
      if (evidenceId !== null) evidenceIds.add(evidenceId);
      continue;
    }

    if (event.type === 'goal.changed') {
      goalChanges.push({
        goalId: event.nodeId ?? '',
        field: 'goal',
        before: event.payload['from'] ?? null,
        after: event.payload['to'] ?? null,
      });
      continue;
    }

    if (event.type === 'goal.updated' && event.nodeId !== null) {
      const progress = event.payload['progress'];
      const key = `${event.nodeId}:${JSON.stringify(progress ?? null)}`;
      // 推进记录的 goalDeltas 已给出前后值；同一条目标进度不重复记。
      if (progress !== undefined && !seenProgress.has(key)) {
        goalChanges.push({
          goalId: event.nodeId,
          field: 'progress',
          before: null,
          after: progress,
        });
        seenProgress.add(key);
      }
      continue;
    }

    if (event.type === 'item.created' && event.nodeId !== null) {
      const item = state.items[event.nodeId];
      if (item !== undefined && item.type === RISK_ITEM_TYPE) newRiskIds.add(item.id);
    }
  }

  goalChanges.sort(
    (a, b) => a.goalId.localeCompare(b.goalId) || a.field.localeCompare(b.field),
  );

  return {
    recordIds: [...recordIds].sort((a, b) => a.localeCompare(b)),
    evidenceIds: [...evidenceIds].sort((a, b) => a.localeCompare(b)),
    changeIds: [...changeIds].sort((a, b) => a.localeCompare(b)),
    goalChanges,
    newRiskIds: [...newRiskIds].sort((a, b) => a.localeCompare(b)),
  };
}

/** 按 plan.id 聚合项目事件；其它项目或没有 plan 元信息的事件不参与。 */
function planGroups(state: ProjectState): Map<string, DomainEvent[]> {
  const groups = new Map<string, DomainEvent[]>();
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    const meta = planMetaOfEvent(event);
    if (meta === null) continue;
    const group = groups.get(meta.id);
    if (group === undefined) groups.set(meta.id, [event]);
    else group.push(event);
  }
  return groups;
}

/**
 * 全部工作回合，按事项分组。
 *
 * - 只聚合合法 `work:<itemId>:<revision>`；畸形 planId 不进入结果；
 * - `handoff:<itemId>:<revision>` 只用于标记回流 applied / pending；
 * - 每组内 revision 倒序，同 revision 按 workPlanId；纯函数、只读。
 *
 * itemIds 为空表示全部事项；mission 传入版本范围，thread 只传目标事项。
 */
export function buildThreadRounds(
  state: ProjectState,
  itemIds?: ReadonlySet<string>,
): Map<string, ThreadRound[]> {
  const groups = planGroups(state);
  const handoffPlans = new Set<string>();
  for (const planId of groups.keys()) {
    if (parseHandoffPlanId(planId) !== null) handoffPlans.add(planId);
  }

  const byItem = new Map<string, ThreadRound[]>();
  for (const [planId, events] of groups) {
    const parsed = parseWorkPlanId(planId);
    if (parsed === null) continue;
    if (itemIds !== undefined && !itemIds.has(parsed.itemId)) continue;

    const handoffPlanId = missionHandoffPlanId(parsed.itemId, parsed.revision);
    const round: ThreadRound = {
      itemId: parsed.itemId,
      revision: parsed.revision,
      workPlanId: planId,
      handoffPlanId,
      verdict: roundVerdict(state, events),
      handoff: handoffPlans.has(handoffPlanId) ? 'applied' : 'pending',
      commandTypes: [...new Set(events.map(commandTypeOf))].sort((a, b) =>
        a.localeCompare(b),
      ),
      outputs: roundOutputs(state, events),
    };
    const list = byItem.get(parsed.itemId);
    if (list === undefined) byItem.set(parsed.itemId, [round]);
    else list.push(round);
  }

  for (const list of byItem.values()) {
    list.sort(
      (a, b) => b.revision - a.revision || a.workPlanId.localeCompare(b.workPlanId),
    );
  }
  return byItem;
}

/**
 * 与开工包同一口径的开放风险范围：事项子树、关联事项或挂载目标命中范围。
 * 只投影开放风险，不重新判定严重度。
 */
function scopedOpenRisks(
  state: ProjectState,
  calculator: ProjectCalculator,
  itemId: string,
): RiskView[] {
  const scopeIds = new Set([itemId, ...descendantItemIds(state, itemId)]);
  const goalIds = new Set(
    Object.values(state.goals)
      .filter(
        (goal) =>
          goal.status !== 'cancelled' && goal.itemIds.some((id) => scopeIds.has(id)),
      )
      .map((goal) => goal.id),
  );
  return calculator
    .risks()
    .filter(
      (risk) =>
        risk.open &&
        (scopeIds.has(risk.id) ||
          risk.relatedItemIds.some((id) => scopeIds.has(id)) ||
          risk.relatedGoalIds.some((id) => goalIds.has(id))),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

const PENDING_RANK = new Map(
  THREAD_PENDING_SOURCES.map((source, index) => [source, index]),
);

/** 未决清单：固定来源顺序，再按 id / 说明；全部来自当前事实。 */
export function pendingEntries(
  state: ProjectState,
  contract: WorkBrief,
  rounds: readonly ThreadRound[],
): ThreadPendingEntry[] {
  const entries: ThreadPendingEntry[] = [];

  for (const criterion of contract.criteria) {
    if (!criterion.required) continue;
    if (criterion.status !== 'met') {
      entries.push({
        source: 'criterion',
        id: criterion.id,
        entityId: criterion.id,
        message: `必要验收条件未满足（${criterion.status}）：${criterion.description}`,
      });
    }
    if (criterion.evidence.length === 0) {
      entries.push({
        source: 'missing_evidence',
        id: criterion.id,
        entityId: criterion.id,
        message: `必要验收条件缺少证据：${criterion.description}`,
      });
    }
  }

  const calculator = new ProjectCalculator(state);
  for (const risk of scopedOpenRisks(state, calculator, contract.target.id)) {
    entries.push({
      source: 'risk',
      id: risk.id,
      entityId: risk.id,
      message: `开放风险：「${risk.name}」${
        risk.severity === null ? '' : `（${risk.severity}）`
      }`,
    });
  }

  for (const round of rounds) {
    if (round.handoff !== 'pending') continue;
    entries.push({
      source: 'handoff',
      id: round.handoffPlanId,
      entityId: round.handoffPlanId,
      message: `回合 revision ${round.revision} 的回流待处理：${round.handoffPlanId}`,
    });
  }

  for (const prerequisite of contract.dependencies.prerequisites) {
    if (!prerequisite.blocked) continue;
    entries.push({
      source: 'blocked',
      id: prerequisite.id,
      entityId: prerequisite.id,
      message: `被前置阻塞：${prerequisite.name ?? prerequisite.id}（${prerequisite.id}）`,
    });
  }

  return entries.sort(
    (a, b) =>
      (PENDING_RANK.get(a.source) ?? 0) - (PENDING_RANK.get(b.source) ?? 0) ||
      a.id.localeCompare(b.id) ||
      a.message.localeCompare(b.message),
  );
}

/** 契约变更是否作用于该事项：自身事件，或目标 / 父级移动落在祖先链上。 */
function isContractChangeFor(
  state: ProjectState,
  event: DomainEvent,
  itemId: string,
): boolean {
  if (!REVIEW_CONTRACT_EVENT_TYPES.includes(event.type)) return false;
  if (event.nodeId === null) return false;
  if (event.nodeId === itemId) return true;
  if (event.type !== 'goal.changed' && event.type !== 'item.moved') return false;
  return ancestorItemIds(state, itemId).includes(event.nodeId);
}

/**
 * 审查之后最早的一条契约变更。
 *
 * 只比较 projectRevision（再按 eventId 稳定收尾），不依赖事件数组顺序；
 * 其它事件类型不算过期。
 */
function contractChangeAfter(
  state: ProjectState,
  itemId: string,
  projectRevision: number,
): ThreadReviewChange | null {
  let earliest: DomainEvent | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (event.projectRevision <= projectRevision) continue;
    if (!isContractChangeFor(state, event, itemId)) continue;
    if (
      earliest === null ||
      event.projectRevision < earliest.projectRevision ||
      (event.projectRevision === earliest.projectRevision && event.eventId < earliest.eventId)
    ) {
      earliest = event;
    }
  }
  if (earliest === null) return null;
  return {
    eventId: earliest.eventId,
    type: earliest.type,
    revision: earliest.projectRevision,
    occurredAt: earliest.occurredAt,
  };
}

/** 审查结论是否因之后的契约变更而过期；返回最早一条变更，未过期时为 null。 */
export function reviewExpiredBy(
  state: ProjectState,
  itemId: string,
  record: ReviewRecord,
): ThreadReviewChange | null {
  return contractChangeAfter(state, itemId, record.projectRevision);
}

/** 逐条条件发现：描述读时从当前事项解析，悬空条件保留 id、描述为 null。 */
export function reviewFindingsOf(
  state: ProjectState,
  itemId: string,
  record: ReviewRecord,
): ThreadReviewFinding[] {
  const descriptionOf = new Map(
    (state.items[itemId]?.criteria ?? []).map(
      (criterion) => [criterion.id, criterion.description] as const,
    ),
  );
  return record.findings.map((finding) => ({
    criterionId: finding.criterionId,
    description: descriptionOf.get(finding.criterionId) ?? null,
    status: finding.status,
    note: finding.note,
  }));
}

/** 结论归属的回合区间：结论之前最近的回合起始 revision；早于所有回合为 null。 */
function roundRevisionOf(
  rounds: readonly ThreadRound[],
  projectRevision: number,
): number | null {
  let nearest: number | null = null;
  for (const round of rounds) {
    if (round.revision >= projectRevision) continue;
    if (nearest === null || round.revision > nearest) nearest = round.revision;
  }
  return nearest;
}

/**
 * 构建事项的审查事实。
 *
 * 纯函数、只读：
 * - history 直接复用 review/v1 的 projectReviews（最新在前），不重排；
 * - 每条结论独立判断过期：只认 REVIEW_CONTRACT_EVENT_TYPES 且晚于该结论的事件；
 * - roundRevision 用全部回合计算，不受调用方 limit 影响；
 * - 条件描述读时解析，悬空 id 不伪造。
 */
export function buildThreadReview(
  state: ProjectState,
  itemId: string,
  rounds: readonly ThreadRound[] = [],
): WorkThreadReview {
  const history = projectReviews(state)
    .filter((record) => record.itemId === itemId)
    .map((record): ThreadReviewEntry => {
      const expiredBy = reviewExpiredBy(state, itemId, record);
      return {
        reviewId: record.reviewId,
        eventId: record.eventId,
        verdict: record.verdict,
        reason: record.reason,
        reviewedRevision: record.reviewedRevision,
        projectRevision: record.projectRevision,
        recordedAt: record.recordedAt,
        roundRevision: roundRevisionOf(rounds, record.projectRevision),
        expired: expiredBy !== null,
        expiredBy,
        findings: reviewFindingsOf(state, itemId, record),
      };
    });
  const latest = history[0] ?? null;
  return {
    latest,
    expired: latest?.expired ?? false,
    findings: latest?.findings ?? [],
    history,
  };
}

/**
 * 生成事项的工作线程。
 *
 * 纯函数、只读：
 * - 事项按 id → 唯一名称解析，口径与 buildWorkBrief 完全一致；失败即抛错；
 * - 回合按事件 payload 的 plan.id 聚合，畸形 planId 排除；
 * - 未决来自当前事实，不受回合 limit 影响；
 * - 审查事实复用 review/v1 投影：最新结论、过期状态、逐条条件发现与稳定历史；
 * - 未知进度保持 null，generatedAt 由调用方注入，所有列表固定排序。
 *
 * 不产生事件、不改 revision。
 */
export function buildWorkThread(
  state: ProjectState,
  target: string,
  options: BuildWorkThreadOptions,
): WorkThread {
  const limit = options.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }

  const contract = buildWorkBrief(state, target, { generatedAt: options.generatedAt });
  const allRounds =
    buildThreadRounds(state, new Set([contract.target.id])).get(contract.target.id) ??
    [];
  const rounds = limit === undefined ? allRounds : allRounds.slice(0, limit);

  return {
    schemaVersion: THREAD_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    target: {
      id: contract.target.id,
      name: contract.target.name,
      type: contract.target.type,
      status: contract.target.status,
    },
    progress: contract.target.progress.value,
    rounds,
    pending: pendingEntries(state, contract, allRounds),
    review: buildThreadReview(state, contract.target.id, allRounds),
  };
}

/**
 * 汇总回合与未决清单：上一回合、待处理回流、未决条数与 id。
 *
 * 与 summarizeWorkThread 同一实现，供开工包在构建过程中复用：
 * brief 不能反过来调用 buildWorkThread，否则会递归。
 */
export function summarizeThreadEntries(
  rounds: readonly ThreadRound[],
  pending: readonly ThreadPendingEntry[],
): WorkThreadSummary {
  const previous = rounds[0];
  const pendingHandoffs = pending
    .filter((entry) => entry.source === 'handoff')
    .map((entry) => entry.id)
    .sort((a, b) => {
      const revisionA = parseHandoffPlanId(a)?.revision ?? -1;
      const revisionB = parseHandoffPlanId(b)?.revision ?? -1;
      return revisionB - revisionA || a.localeCompare(b);
    });

  return {
    previousRound:
      previous === undefined
        ? null
        : {
            revision: previous.revision,
            workPlanId: previous.workPlanId,
            handoffPlanId: previous.handoffPlanId,
            verdict: previous.verdict,
            handoff: previous.handoff,
            message: `revision ${previous.revision}：裁决 ${previous.verdict}，回流${
              previous.handoff === 'applied' ? '已处理' : '待处理'
            }`,
          },
    pendingHandoffs,
    pending: {
      count: pending.length,
      ids: pending.map((entry) => entry.id),
    },
  };
}

/**
 * 汇总一个工作线程：上一回合、待处理回流、未决条数与 id。
 *
 * 纯函数、只读：
 * - 全部取自 buildWorkThread 的结果，不重算裁决或未决；
 * - 固定排序：上一回合取 revision 最大的回合，待处理回流按 revision 倒序；
 * - 不写回、不产生事件，同一 revision 输出稳定。
 */
export function summarizeWorkThread(thread: WorkThread): WorkThreadSummary {
  return summarizeThreadEntries(thread.rounds, thread.pending);
}
