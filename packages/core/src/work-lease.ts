/**
 * 工作租约协议 work-lease/v1：把「认领 → 独占 → 读回 → 交还」变成可读回的事实。
 *
 * 只读投影 + 事件事实，不新增存储：
 * - 租约只来自 work.claimed / work.lease_released 事件，不复制到实体表；
 * - 认领 / 交还不改事项状态、字段、进度或验收条件；
 * - 过期只按注入的 now 与 expiresAt 比较，不按事件数组顺序猜测；
 * - 固定状态集合与排序，同一 revision + now 输出稳定；
 * - 坏 payload 整条跳过，不伪造默认值。
 *
 * 租约不是门禁：这里只回答「谁在什么时候持有到什么时候」，不阻断完成或验收。
 */
import { DomainError } from './errors.js';
import type { CommandContext } from './runtime.js';
import type { ActorType, DomainEvent, ProjectState } from './types.js';

/** 租约投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const WORK_LEASE_SCHEMA_VERSION = 'work-lease/v1' as const;

/** work.claimed 事件类型；与 DomainEventType 保持一致。 */
export const WORK_CLAIMED_EVENT_TYPE = 'work.claimed' as const;

/** work.lease_released 事件类型；与 DomainEventType 保持一致。 */
export const WORK_LEASE_RELEASED_EVENT_TYPE = 'work.lease_released' as const;

/** 默认租约时长（分钟）。 */
export const WORK_LEASE_TTL_DEFAULT_MINUTES = 60;

/** 租约时长下限（分钟）。 */
export const WORK_LEASE_TTL_MIN_MINUTES = 5;

/** 租约时长上限（分钟）。 */
export const WORK_LEASE_TTL_MAX_MINUTES = 1440;

/** 会话标签去空白后的长度上限。 */
export const WORK_LEASE_SESSION_MAX_LENGTH = 64;

/** 认领 / 交还原因去空白后的长度上限。 */
export const WORK_LEASE_REASON_MAX_LENGTH = 500;

/** 租约台账默认返回条数。 */
export const WORK_LEASE_LIST_LIMIT = 50;

/** 租约台账单次最多返回条数。 */
export const WORK_LEASE_LIST_MAX_LIMIT = 200;

/** 固定状态集合；数组顺序就是台账的排序优先级。 */
export const WORK_LEASE_STATUSES = [
  'active',
  'expired',
  'released',
  'superseded',
  'item_closed',
] as const;

export type WorkLeaseStatus = (typeof WORK_LEASE_STATUSES)[number];

/** 一次交还的事实：事件 payload + 事件元信息。 */
export interface WorkLeaseRelease {
  leaseId: string;
  nodeId: string;
  reason: string;
  forced: boolean;
  eventId: string;
  projectRevision: number;
  releasedAt: string;
  actorId: string;
  actorType: ActorType;
}

/**
 * 一条租约：认领事件 payload + 事件元信息 + 读时派生的状态。
 * release 是唯一可能为 null 的终态来源；status / active 都是派生结果。
 */
export interface WorkLeaseRecord {
  leaseId: string;
  nodeId: string;
  session: string;
  baseRevision: number;
  expiresAt: string;
  fromLeaseId: string | null;
  /** 认领原因（事件 reason）；旧事件没有时为 null。 */
  reason: string | null;
  eventId: string;
  projectRevision: number;
  claimedAt: string;
  actorId: string;
  actorType: ActorType;
  status: WorkLeaseStatus;
  active: boolean;
  /** 最新一条有效交还事件；未交还时为 null。 */
  release: WorkLeaseRelease | null;
}

export interface WorkLeaseCounts {
  active: number;
  expired: number;
  released: number;
  superseded: number;
  item_closed: number;
  total: number;
}

/** work-lease/v1 固定输出。 */
export interface WorkLeaseProjection {
  schemaVersion: typeof WORK_LEASE_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  /** 本次判断过期使用的注入时间。 */
  now: string;
  leases: WorkLeaseRecord[];
  /** 过滤后全部租约的计数（不受 limit 截断影响）。 */
  counts: WorkLeaseCounts;
  limit: number;
  truncated: boolean;
}

export interface WorkLeaseProjectionOptions {
  /** 只看某个节点的租约。 */
  itemId?: string;
  /** 返回条数上限，默认 50，最大 200。 */
  limit?: number;
}

function textOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function boundedTextOf(value: unknown, maxLength: number): string | null {
  const text = textOf(value);
  if (text === null || text.length > maxLength) return null;
  return text;
}

function integerOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function isoTimeOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export interface WorkClaimRecord {
  leaseId: string;
  nodeId: string;
  session: string;
  baseRevision: number;
  expiresAt: string;
  fromLeaseId: string | null;
  reason: string | null;
  eventId: string;
  projectRevision: number;
  claimedAt: string;
  actorId: string;
  actorType: ActorType;
}

/**
 * 解析单条 work.claimed；不是该类型或关键字段损坏时返回 null（整条跳过）。
 * 会话标签按 64 字上限归一化，超限视为坏 payload，不静默截断事实。
 */
export function workClaimRecordOfEvent(event: DomainEvent): WorkClaimRecord | null {
  if (event.type !== WORK_CLAIMED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const leaseId = textOf(payload['leaseId']);
  const nodeId = textOf(payload['nodeId']);
  const session = boundedTextOf(payload['session'], WORK_LEASE_SESSION_MAX_LENGTH);
  const baseRevision = integerOf(payload['baseRevision']);
  const expiresAt = isoTimeOf(payload['expiresAt']);
  if (
    leaseId === null ||
    nodeId === null ||
    session === null ||
    baseRevision === null ||
    expiresAt === null
  ) {
    return null;
  }
  const rawFrom = payload['fromLeaseId'];
  const fromLeaseId =
    rawFrom === undefined || rawFrom === null
      ? null
      : textOf(rawFrom);
  if (rawFrom !== undefined && rawFrom !== null && fromLeaseId === null) return null;
  const reason =
    event.reason === null
      ? null
      : boundedTextOf(event.reason, WORK_LEASE_REASON_MAX_LENGTH);
  return {
    leaseId,
    nodeId,
    session,
    baseRevision,
    expiresAt,
    fromLeaseId,
    reason,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    claimedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/** 解析单条 work.lease_released；不是该类型或关键字段损坏时返回 null（整条跳过）。 */
export function workLeaseReleaseRecordOfEvent(
  event: DomainEvent,
): WorkLeaseRelease | null {
  if (event.type !== WORK_LEASE_RELEASED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const leaseId = textOf(payload['leaseId']);
  const nodeId = textOf(payload['nodeId']);
  const reason = boundedTextOf(payload['reason'], WORK_LEASE_REASON_MAX_LENGTH);
  const rawForced = payload['forced'];
  const forced = rawForced === undefined ? false : rawForced;
  if (
    leaseId === null ||
    nodeId === null ||
    reason === null ||
    typeof forced !== 'boolean'
  ) {
    return null;
  }
  return {
    leaseId,
    nodeId,
    reason,
    forced,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    releasedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

interface Indexed<T> {
  record: T;
  index: number;
}

function newerThan(
  left: { projectRevision: number; index: number },
  right: { projectRevision: number; index: number },
): boolean {
  return (
    left.projectRevision > right.projectRevision ||
    (left.projectRevision === right.projectRevision && left.index > right.index)
  );
}

/** 全部有效认领，按 revision / 事件顺序倒序；同一 leaseId 只保留最新一条。 */
function projectClaims(state: ProjectState): Array<Indexed<WorkClaimRecord>> {
  const events = Array.isArray(state.events) ? state.events : [];
  const all: Array<Indexed<WorkClaimRecord>> = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = workClaimRecordOfEvent(event);
    if (record !== null) all.push({ record, index });
  });
  all.sort(
    (left, right) =>
      right.record.projectRevision - left.record.projectRevision || right.index - left.index,
  );
  const seen = new Set<string>();
  return all.filter((entry) => {
    if (seen.has(entry.record.leaseId)) return false;
    seen.add(entry.record.leaseId);
    return true;
  });
}

/** 每个 leaseId 的最新有效交还；旧交还只保留在事件流里。 */
function projectReleases(state: ProjectState): Map<string, WorkLeaseRelease> {
  const events = Array.isArray(state.events) ? state.events : [];
  const latest = new Map<string, Indexed<WorkLeaseRelease>>();
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = workLeaseReleaseRecordOfEvent(event);
    if (record === null) return;
    const current = latest.get(record.leaseId);
    if (
      current === undefined ||
      newerThan(
        { projectRevision: record.projectRevision, index },
        { projectRevision: current.record.projectRevision, index: current.index },
      )
    ) {
      latest.set(record.leaseId, { record, index });
    }
  });
  const result = new Map<string, WorkLeaseRelease>();
  for (const [leaseId, entry] of latest) result.set(leaseId, entry.record);
  return result;
}

function normalizeNow(now: string): { iso: string; time: number } {
  const time = Date.parse(now);
  if (!Number.isFinite(time)) {
    throw new DomainError('INVALID_ARGUMENT', `租约判断时间不合法：${String(now)}`, { now });
  }
  return { iso: new Date(time).toISOString(), time };
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return WORK_LEASE_LIST_LIMIT;
  const truncated = Math.trunc(limit);
  if (truncated < 1) return 1;
  return Math.min(truncated, WORK_LEASE_LIST_MAX_LIMIT);
}

function emptyCounts(): WorkLeaseCounts {
  return { active: 0, expired: 0, released: 0, superseded: 0, item_closed: 0, total: 0 };
}

const STATUS_RANK: Record<WorkLeaseStatus, number> = Object.fromEntries(
  WORK_LEASE_STATUSES.map((status, index) => [status, index]),
) as Record<WorkLeaseStatus, number>;

/**
 * 构建 work-lease/v1 投影。
 *
 * 纯函数、只读：
 * - 状态优先级固定为 active → expired → released → superseded → item_closed，
 *   同一状态内按认领 revision、事件顺序倒序；这是台账的展示顺序；
 * - released 是显式交还事实，优先于时间过期；superseded 表示被更新的认领接替；
 *   item_closed 表示事项已不存在 / 删除 / 完成 / 取消；最后才看 expiresAt <= now；
 * - counts 统计过滤后的全部租约，limit 只截断 leases，truncated 标明是否截断。
 */
export function projectWorkLeases(
  state: ProjectState,
  now: string,
  options: WorkLeaseProjectionOptions = {},
): WorkLeaseProjection {
  const normalizedNow = normalizeNow(now);
  const claims = projectClaims(state);
  const releases = projectReleases(state);

  const claimById = new Map(claims.map((entry) => [entry.record.leaseId, entry]));
  const superseded = new Set<string>();
  for (const entry of claims) {
    const from = entry.record.fromLeaseId;
    if (from === null) continue;
    const previous = claimById.get(from);
    if (
      previous !== undefined &&
      newerThan(
        { projectRevision: entry.record.projectRevision, index: entry.index },
        { projectRevision: previous.record.projectRevision, index: previous.index },
      )
    ) {
      superseded.add(from);
    }
  }

  const records = claims.map((entry) => {
    const claim = entry.record;
    const release = releases.get(claim.leaseId) ?? null;
    const item = state.items[claim.nodeId];
    const itemClosed =
      item === undefined ||
      item.deletedAt !== null ||
      item.status === 'completed' ||
      item.status === 'cancelled';
    const status: WorkLeaseStatus =
      release !== null
        ? 'released'
        : superseded.has(claim.leaseId)
          ? 'superseded'
          : itemClosed
            ? 'item_closed'
            : Date.parse(claim.expiresAt) <= normalizedNow.time
              ? 'expired'
              : 'active';
    const record: WorkLeaseRecord = {
      leaseId: claim.leaseId,
      nodeId: claim.nodeId,
      session: claim.session,
      baseRevision: claim.baseRevision,
      expiresAt: claim.expiresAt,
      fromLeaseId: claim.fromLeaseId,
      reason: claim.reason,
      eventId: claim.eventId,
      projectRevision: claim.projectRevision,
      claimedAt: claim.claimedAt,
      actorId: claim.actorId,
      actorType: claim.actorType,
      status,
      active: status === 'active',
      release,
    };
    return { record, index: entry.index };
  });

  records.sort(
    (left, right) =>
      STATUS_RANK[left.record.status] - STATUS_RANK[right.record.status] ||
      right.record.projectRevision - left.record.projectRevision ||
      right.index - left.index ||
      left.record.leaseId.localeCompare(right.record.leaseId),
  );

  const filtered =
    options.itemId === undefined
      ? records
      : records.filter((entry) => entry.record.nodeId === options.itemId);
  const counts = emptyCounts();
  for (const entry of filtered) {
    counts[entry.record.status] += 1;
    counts.total += 1;
  }

  const limit = normalizeLimit(options.limit);
  const leases = filtered.slice(0, limit).map((entry) => entry.record);
  return {
    schemaVersion: WORK_LEASE_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    now: normalizedNow.iso,
    leases,
    counts,
    limit,
    truncated: leases.length < filtered.length,
  };
}

/** 指定节点当前有效的租约；没有（或已过期 / 交还 / 被接替 / 事项关闭）时为 null。 */
export function activeWorkLease(
  state: ProjectState,
  nodeId: string,
  now: string,
): WorkLeaseRecord | null {
  const projection = projectWorkLeases(state, now, {
    itemId: nodeId,
    limit: WORK_LEASE_LIST_MAX_LIMIT,
  });
  return projection.leases.find((lease) => lease.status === 'active') ?? null;
}

/** 有效租约的可读事实：持有人、会话、过期时间与下一步交还提示。 */
export interface WorkLeaseAvailability {
  leaseId: string;
  nodeId: string;
  holder: string;
  holderType: ActorType;
  session: string;
  expiresAt: string;
  /** 下一条可执行命令：持有人交还 / 人强制交还 / 等待过期。 */
  releaseHint: string;
}

function releaseHintFor(lease: WorkLeaseRecord): string {
  return (
    `下一步：持有人运行 rdhub work release ${lease.nodeId} --reason <原因> 交还，` +
    `或人运行 rdhub work release ${lease.nodeId} --force --reason <原因> 强制收走，` +
    `也可等待租约过期（${lease.expiresAt}）后继续`
  );
}

/**
 * 写入守卫：按注入时钟判断节点的有效租约（过期即失效）。
 *
 * - 无租约、已过期、已交还、被接替或事项已关闭：放行，返回 null；
 * - 人（user）保留监督权，始终放行；
 * - Agent 只在租约持有人是自己时放行；其他 Agent 一律 WORK_LEASED，
 *   details 给出持有人、会话、过期时间与下一条命令提示。
 *
 * 只读：不修改状态，也不改变验收门禁本身的判断。
 */
export function assertWorkLeaseAvailable(
  state: ProjectState,
  nodeId: string,
  ctx: Pick<CommandContext, 'actor' | 'clock'>,
  now: string = ctx.clock(),
): WorkLeaseAvailability | null {
  const lease = activeWorkLease(state, nodeId, now);
  if (lease === null) return null;
  const releaseHint = releaseHintFor(lease);
  const availability: WorkLeaseAvailability = {
    leaseId: lease.leaseId,
    nodeId: lease.nodeId,
    holder: lease.actorId,
    holderType: lease.actorType,
    session: lease.session,
    expiresAt: lease.expiresAt,
    releaseHint,
  };
  if (ctx.actor.type !== 'agent' || lease.actorId === ctx.actor.id) return availability;
  throw new DomainError(
    'WORK_LEASED',
    `事项被有效租约独占：${lease.nodeId} 由 ${lease.actorId} 持有（会话 ${lease.session}），` +
      `过期 ${lease.expiresAt}；当前 ${ctx.actor.id}（${ctx.actor.type}）不能推进。${releaseHint}`,
    {
      nodeId: lease.nodeId,
      leaseId: lease.leaseId,
      holder: lease.actorId,
      holderType: lease.actorType,
      session: lease.session,
      expiresAt: lease.expiresAt,
      actorId: ctx.actor.id,
      actorType: ctx.actor.type,
      releaseHint,
    },
  );
}
