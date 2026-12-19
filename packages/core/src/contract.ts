/**
 * 回合契约协议 work-contract/v1：把「这一回合要满足哪些验收条件、何时停下、
 * 基于什么假设」变成可引用、可读回的事实。
 *
 * 只读投影 + 事件事实，不新增存储：
 * - 契约只来自 work.contract_recorded 事件，不复制到实体表；
 * - 记录契约不改事项状态、字段或验收条件；
 * - 固定字段与排序，同一 revision 输出稳定；
 * - 坏 payload 跳过，不伪造默认值。
 *
 * 契约只是记录，不阻断任何流程：这里不判定是否遵守契约，也不改变验收门禁。
 */
import { buildChallenge, challengeRefutedUnresolved } from './challenge.js';
import { changesForItem } from './changes.js';
import { projectChecks } from './checks.js';
import { DomainError } from './errors.js';
import { openActionableFindingsFor } from './findings.js';
import { itemParentId } from './graph.js';
import { buildInquiries } from './inquiry.js';
import { buildVerification, verificationSummaryFor } from './verification.js';
import type {
  ActorType,
  CriterionStatus,
  DomainEvent,
  ProjectState,
} from './types.js';

/** 回合契约投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const WORK_CONTRACT_SCHEMA_VERSION = 'work-contract/v1' as const;

/** work.contract_recorded 事件类型；与 DomainEventType 保持一致。 */
export const WORK_CONTRACT_RECORDED_EVENT_TYPE = 'work.contract_recorded' as const;

/** work.deviation_acknowledged 事件类型；与 DomainEventType 保持一致。 */
export const WORK_DEVIATION_ACKNOWLEDGED_EVENT_TYPE = 'work.deviation_acknowledged' as const;

/** 偏差确认原因去空白后的长度上限。 */
export const WORK_DEVIATION_ACK_REASON_MAX_LENGTH = 2000;

/** 单份契约引用的验收条件条数上限（至少 1 条）。 */
export const WORK_CONTRACT_CRITERIA_LIMIT = 20;

/** 停止条件条数上限（至少 1 条）。 */
export const WORK_CONTRACT_STOP_LIMIT = 5;

/** 假设条数上限（可以为 0）。 */
export const WORK_CONTRACT_ASSUMPTION_LIMIT = 5;

/** 意图去空白后的长度上限。 */
export const WORK_CONTRACT_INTENT_MAX_LENGTH = 500;

/** 单条停止条件 / 假设去空白后的长度上限。 */
export const WORK_CONTRACT_TEXT_MAX_LENGTH = 200;

/** 原因去空白后的长度上限。 */
export const WORK_CONTRACT_REASON_MAX_LENGTH = 2000;

/** changesSince 里保留的最近改动条数。 */
export const WORK_CONTRACT_RECENT_CHANGES_LIMIT = 5;

/** 契约状态：还没有记录 / 已有记录。T1 没有「关闭」语义。 */
export type WorkContractStatus = 'none' | 'open';

/** 最新检查结论；没有检查时为 null，不猜测。 */
export type WorkContractCheckOutcome = 'pass' | 'fail' | 'stale';

/**
 * 一条契约记录：事件 payload + 事件元信息。
 * 旧事件缺失的可选字段保持空数组，不伪造内容。
 */
export interface WorkContractRecord {
  contractId: string;
  itemId: string;
  criteriaIds: string[];
  intent: string;
  stopConditions: string[];
  assumptions: string[];
  reason: string;
  eventId: string;
  /** 记录该契约时的项目 revision（事件自身提交后的 revision）。 */
  projectRevision: number;
  recordedAt: string;
}

/** 最新契约摘要：只放引用契约需要的最小字段。 */
export interface WorkContractLatest {
  contractId: string;
  /** 记录该契约时的项目 revision。 */
  revision: number;
  recordedAt: string;
  intent: string;
  stopConditions: string[];
  assumptions: string[];
  reason: string;
}

/** 契约引用的验收条件的当前现状；条件已不存在时整条跳过。 */
export interface WorkContractCriterion {
  id: string;
  description: string;
  required: boolean;
  status: CriterionStatus;
  /** 当前仍存在的证据数（悬空 id 不计）。 */
  evidenceCount: number;
  /** 最新检查结论；没有检查时为 null。 */
  latestCheck: WorkContractCheckOutcome | null;
}

/** 一条契约之后的改动摘要。 */
export interface WorkContractChangeSummary {
  changeId: string;
  revision: number;
  commit: string;
  summary: string;
}

/** 最新契约之后的改动：数量 + 最近 5 条（最新在前）。 */
export interface WorkContractChangesSince {
  count: number;
  recent: WorkContractChangeSummary[];
}

/** work-contract/v1 固定输出。 */
export interface WorkContract {
  schemaVersion: typeof WORK_CONTRACT_SCHEMA_VERSION;
  projectId: string;
  itemId: string;
  revision: number;
  status: WorkContractStatus;
  latest: WorkContractLatest | null;
  criteria: WorkContractCriterion[];
  changesSince: WorkContractChangesSince;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nonEmptyTextOf(value: unknown): string | null {
  const text = textOf(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** 字符串数组：逐条去空白，任何一条为空或非字符串都视为坏 payload。 */
function textListOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const entry of value) {
    const text = nonEmptyTextOf(entry);
    if (text === null) return null;
    result.push(text);
  }
  return result;
}

/**
 * 解析单条 work.contract_recorded；不是该类型或关键字段损坏时返回 null（整条跳过）。
 *
 * 兼容口径：assumptions 缺失或为 null 时视为空数组（命令允许 0 条假设）；
 * 其余字段缺失或类型非法一律跳过，不伪造默认值。
 */
export function workContractRecordOfEvent(event: DomainEvent): WorkContractRecord | null {
  if (event.type !== WORK_CONTRACT_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const contractId = nonEmptyTextOf(payload['contractId']);
  const itemId = nonEmptyTextOf(payload['itemId']);
  if (contractId === null || itemId === null) return null;

  const criteriaIds = textListOf(payload['criteriaIds']);
  if (criteriaIds === null) return null;

  const intent = nonEmptyTextOf(payload['intent']);
  if (intent === null) return null;

  const stopConditions = textListOf(payload['stopConditions']);
  if (stopConditions === null) return null;

  const rawAssumptions = payload['assumptions'];
  const assumptions =
    rawAssumptions === undefined || rawAssumptions === null
      ? []
      : textListOf(rawAssumptions);
  if (assumptions === null) return null;

  const reason = nonEmptyTextOf(payload['reason']);
  if (reason === null) return null;

  return {
    contractId,
    itemId,
    criteriaIds,
    intent,
    stopConditions,
    assumptions,
    reason,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
  };
}

interface IndexedContractRecord {
  record: WorkContractRecord;
  index: number;
}

/** 全部有效契约记录，最新的在前；同 revision 保持事件流倒序。 */
function projectContractRecords(state: ProjectState): IndexedContractRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const records: IndexedContractRecord[] = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = workContractRecordOfEvent(event);
    if (record !== null) records.push({ record, index });
  });
  records.sort(
    (left, right) =>
      right.record.projectRevision - left.record.projectRevision || right.index - left.index,
  );
  return records;
}

/** 指定事项的最新有效契约；没有返回 null。 */
export function latestWorkContract(
  state: ProjectState,
  itemId: string,
): WorkContractRecord | null {
  return (
    projectContractRecords(state).find((entry) => entry.record.itemId === itemId)?.record ??
    null
  );
}

/** 保持首次出现顺序去重；只用于读回，不改变 payload 里的事实。 */
function uniqueIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function latestOf(record: WorkContractRecord): WorkContractLatest {
  return {
    contractId: record.contractId,
    revision: record.projectRevision,
    recordedAt: record.recordedAt,
    intent: record.intent,
    stopConditions: [...record.stopConditions],
    assumptions: [...record.assumptions],
    reason: record.reason,
  };
}

function changesSinceOf(
  state: ProjectState,
  itemId: string,
  baselineRevision: number | null,
): WorkContractChangesSince {
  if (baselineRevision === null) return { count: 0, recent: [] };
  const changes = changesForItem(state, itemId).filter(
    (record) => record.recordedRevision > baselineRevision,
  );
  return {
    count: changes.length,
    recent: changes.slice(0, WORK_CONTRACT_RECENT_CHANGES_LIMIT).map((record) => ({
      changeId: record.changeId,
      revision: record.recordedRevision,
      commit: record.commit,
      summary: record.summary,
    })),
  };
}

/**
 * 构建 work-contract/v1 投影。
 *
 * 纯函数、只读：
 * - 只读本项目事件流与事项当前状态，不修改 state、不产生事件；
 * - 坏 payload 跳过；没有契约时 status='none'、latest=null、criteria 为空；
 * - criteria 按最新契约的引用顺序，只列当前仍存在的条件，状态 / 证据 / 检查都是读时现状；
 * - changesSince 以最新契约的 revision 为基线，只统计该事项的改动记录。
 */
export function buildWorkContract(state: ProjectState, itemId: string): WorkContract {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }

  const latest = latestWorkContract(state, item.id);
  const criteriaById = new Map(item.criteria.map((criterion) => [criterion.id, criterion]));
  const evidenceIds = new Set(item.evidence.map((evidence) => evidence.id));
  const checkById = new Map(
    projectChecks(state, item.id).map((check) => [check.criterionId, check]),
  );

  const criteria =
    latest === null
      ? []
      : uniqueIds(latest.criteriaIds).flatMap((id): WorkContractCriterion[] => {
          const criterion = criteriaById.get(id);
          if (criterion === undefined) return [];
          const check = checkById.get(id);
          return [
            {
              id,
              description: criterion.description,
              required: criterion.required,
              status: criterion.status,
              evidenceCount: criterion.evidenceIds.filter((evidenceId) =>
                evidenceIds.has(evidenceId),
              ).length,
              latestCheck:
                check === undefined || check.outcome === 'none' ? null : check.outcome,
            },
          ];
        });

  return {
    schemaVersion: WORK_CONTRACT_SCHEMA_VERSION,
    projectId: state.project.id,
    itemId: item.id,
    revision: state.project.revision,
    status: latest === null ? 'none' : 'open',
    latest: latest === null ? null : latestOf(latest),
    criteria,
    changesSince: changesSinceOf(state, item.id, latest?.projectRevision ?? null),
  };
}

// ---------------------------------------------------------------------------
// 回合对账 reconcile/v1：把契约承诺与当前事实放在同一张桌上
// ---------------------------------------------------------------------------

/** 回合对账协议版本；只读投影，不新增事件或存储。 */
export const WORK_RECONCILE_SCHEMA_VERSION = 'reconcile/v1' as const;

/** 对账偏差严重度：只有 blocking 阻断 accept，warning 只展示，info 仅提示。 */
export type WorkReconcileSeverity = 'blocking' | 'warning' | 'info';

/** 固定偏差 code；数组顺序就是同一 revision 下的输出顺序。 */
export const WORK_RECONCILE_CODES = [
  'criterion_unmet',
  'no_evidence',
  'check_failed',
  'check_stale',
  'challenge_refuted',
  'verification_refuted',
  'change_after_contract',
  'open_finding',
  'unanswered_inquiry',
  'verification_self_only',
  'verification_stale',
  'contract_missing',
] as const;

export type WorkReconcileCode = (typeof WORK_RECONCILE_CODES)[number];

/** 固定严重度表：blocking 是契约内条件的硬事实缺口，其余先只展示。 */
export const WORK_RECONCILE_SEVERITY: Record<WorkReconcileCode, WorkReconcileSeverity> = {
  criterion_unmet: 'blocking',
  no_evidence: 'blocking',
  check_failed: 'blocking',
  check_stale: 'blocking',
  challenge_refuted: 'blocking',
  verification_refuted: 'blocking',
  change_after_contract: 'warning',
  open_finding: 'warning',
  unanswered_inquiry: 'warning',
  verification_self_only: 'warning',
  verification_stale: 'warning',
  contract_missing: 'info',
};

/** 一条契约偏差：来源实体、短说明与关闭提示。 */
export interface WorkReconcileDeviation {
  code: WorkReconcileCode;
  severity: WorkReconcileSeverity;
  /** 需要处理或复核的实体 id（事项、验收条件、改动、发现或问询）。 */
  entityId: string;
  message: string;
  closeHint: string;
  /** 当前契约下是否已被逐条确认；确认不改变 severity。 */
  acknowledged: boolean;
  ackReason: string | null;
  ackEventId: string | null;
  ackActorId: string | null;
  ackRevision: number | null;
  /** 确认事件的发生时间；未确认时为 null。 */
  ackRecordedAt: string | null;
}

/**
 * 一条偏差确认记录：事件 payload + 事件元信息。
 * 坏 payload 跳过，不伪造默认值。
 */
export interface WorkDeviationAckRecord {
  ackId: string;
  itemId: string;
  contractId: string;
  code: WorkReconcileCode;
  entityId: string;
  reason: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

export interface WorkReconcileCounts {
  blocking: number;
  warning: number;
  info: number;
  total: number;
}

/** reconcile/v1 固定输出。 */
export interface WorkReconcile {
  schemaVersion: typeof WORK_RECONCILE_SCHEMA_VERSION;
  projectId: string;
  itemId: string;
  revision: number;
  contractStatus: WorkContractStatus;
  contractId: string | null;
  deviations: WorkReconcileDeviation[];
  counts: WorkReconcileCounts;
  /** 没有未确认的 blocking 偏差时为 true；info / warning 不影响 ready。 */
  ready: boolean;
}

/**
 * 解析单条 work.deviation_acknowledged；不是该类型或关键字段损坏时返回 null（整条跳过）。
 */
export function workDeviationAckRecordOfEvent(
  event: DomainEvent,
): WorkDeviationAckRecord | null {
  if (event.type !== WORK_DEVIATION_ACKNOWLEDGED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const ackId = nonEmptyTextOf(payload['ackId']);
  const itemId = nonEmptyTextOf(payload['itemId']);
  const contractId = nonEmptyTextOf(payload['contractId']);
  const code = nonEmptyTextOf(payload['code']);
  const entityId = nonEmptyTextOf(payload['entityId']);
  const reason = nonEmptyTextOf(payload['reason']);
  if (
    ackId === null ||
    itemId === null ||
    contractId === null ||
    code === null ||
    entityId === null ||
    reason === null
  ) {
    return null;
  }
  if (!(WORK_RECONCILE_CODES as readonly string[]).includes(code)) return null;
  return {
    ackId,
    itemId,
    contractId,
    code: code as WorkReconcileCode,
    entityId,
    reason,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

function ackKeyOf(contractId: string, code: WorkReconcileCode, entityId: string): string {
  return `${contractId}\u0000${code}\u0000${entityId}`;
}

/**
 * 每个 contractId + code + entityId 最新的有效确认：revision 优先，其次事件流顺序。
 * 旧确认保留在事件流里，但只有最新一条用于投影。
 */
function latestWorkDeviationAcks(state: ProjectState): Map<string, WorkDeviationAckRecord> {
  const events = Array.isArray(state.events) ? state.events : [];
  const latest = new Map<string, { record: WorkDeviationAckRecord; index: number }>();
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = workDeviationAckRecordOfEvent(event);
    if (record === null) return;
    const key = ackKeyOf(record.contractId, record.code, record.entityId);
    const current = latest.get(key);
    if (
      current === undefined ||
      record.projectRevision > current.record.projectRevision ||
      (record.projectRevision === current.record.projectRevision && index > current.index)
    ) {
      latest.set(key, { record, index });
    }
  });
  const result = new Map<string, WorkDeviationAckRecord>();
  for (const [key, entry] of latest) result.set(key, entry.record);
  return result;
}

function versionIdOf(state: ProjectState, itemId: string): string | null {
  const seen = new Set<string>([itemId]);
  let cursor = itemParentId(state, itemId);
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const version = state.versions[cursor];
    if (version !== undefined) return version.deletedAt === null ? cursor : null;
    cursor = state.items[cursor] === undefined ? null : itemParentId(state, cursor);
  }
  return null;
}

const WORK_RECONCILE_CODE_RANK: Record<WorkReconcileCode, number> = Object.fromEntries(
  WORK_RECONCILE_CODES.map((code, index) => [code, index]),
) as Record<WorkReconcileCode, number>;

/** 未确认的 blocking 偏差摘要：命令层门禁消费的数据，不复制对账规则。 */
export interface UnacknowledgedBlockingDeviations {
  contractId: string | null;
  codes: WorkReconcileCode[];
  deviations: WorkReconcileDeviation[];
}

/**
 * 当前契约下未确认的 blocking 偏差；复用 buildWorkReconcile，不另写规则。
 * 无契约时 reconcile 只有 contract_missing(info)，因此返回空列表。
 */
export function unacknowledgedBlockingDeviations(
  state: ProjectState,
  itemId: string,
): UnacknowledgedBlockingDeviations {
  const reconcile = buildWorkReconcile(state, itemId);
  const deviations = reconcile.deviations.filter(
    (deviation) => deviation.severity === 'blocking' && !deviation.acknowledged,
  );
  return {
    contractId: reconcile.contractId,
    codes: [...new Set(deviations.map((deviation) => deviation.code))],
    deviations,
  };
}

/**
 * 构建 reconcile/v1 纯投影：契约承诺 vs 当前事实。
 *
 * 只读、不产生事件：
 * - 没有契约时只给一条 contract_missing(info)，accept 维持原行为；
 * - blocking 只覆盖契约内条件的硬事实缺口（未满足、无证据、检查失败 / 过期、未解决反证）；
 * - challenge_refuted 只看当前契约引用的条件：最后一次 survived 之后仍有 refuted 才算未解决，
 *   unknown 不解决；ack 后保留 severity / counts，只有新的 survived 才让偏差消失；
 * - verification_refuted / verification_self_only / verification_stale 同样只看当前契约引用的条件：
 *   refuted 是 blocking，自证与过期是 warning；同一 code 每个条件最多一条；
 * - 契约后的改动、未处置发现、未回答问询先按 warning；
 * - 固定 code 顺序，再按 entityId / message 排序，同一 revision 输出稳定。
 */
export function buildWorkReconcile(state: ProjectState, itemId: string): WorkReconcile {
  const contract = buildWorkContract(state, itemId);
  const item = state.items[contract.itemId]!;
  const contractId = contract.latest?.contractId ?? null;
  const acks = latestWorkDeviationAcks(state);
  const deviations: WorkReconcileDeviation[] = [];
  const pushDeviation = (
    code: WorkReconcileCode,
    entityId: string,
    message: string,
    closeHint: string,
  ): void => {
    const ack = contractId === null ? undefined : acks.get(ackKeyOf(contractId, code, entityId));
    deviations.push({
      code,
      severity: WORK_RECONCILE_SEVERITY[code],
      entityId,
      message,
      closeHint,
      acknowledged: ack !== undefined,
      ackReason: ack?.reason ?? null,
      ackEventId: ack?.eventId ?? null,
      ackActorId: ack?.actorId ?? null,
      ackRevision: ack?.projectRevision ?? null,
      ackRecordedAt: ack?.recordedAt ?? null,
    });
  };

  if (contract.status === 'none' || contract.latest === null) {
    pushDeviation(
      'contract_missing',
      item.id,
      `事项「${item.name}」尚未记录回合契约：承诺与事实尚未对账`,
      `记录回合契约：rdhub work contract ${item.name} --criterion <id> --intent <文本> --stop <文本> --reason <原因>`,
    );
  } else {
    const challengeCoverage = new Map(
      buildChallenge(state, item.id).criteria.map((coverage) => [
        coverage.criterionId,
        coverage,
      ]),
    );
    // 验证只算一次：同一契约条件的三种提示都从这份投影派生。
    const verification = buildVerification(state, item.id);
    for (const criterion of contract.criteria) {
      const label = `${criterion.description}（${criterion.id}）`;
      if (criterion.status !== 'met') {
        pushDeviation(
          'criterion_unmet',
          criterion.id,
          `契约验收条件未满足（${criterion.status}）：${label}`,
          `补齐验收条件事实（先补证据再标记满足）：rdhub evidence ${item.name} --criterion ${criterion.id} --uri <链接>；rdhub criterion met ${item.name} ${criterion.id}`,
        );
      }
      if (criterion.evidenceCount === 0) {
        pushDeviation(
          'no_evidence',
          criterion.id,
          `契约验收条件缺少证据：${label}`,
          `补证据：rdhub evidence ${item.name} --criterion ${criterion.id} --uri <链接>`,
        );
      }
      if (criterion.latestCheck === 'fail') {
        pushDeviation(
          'check_failed',
          criterion.id,
          `契约验收条件的检查未通过：${label}`,
          `重跑检查：rdhub check ${item.name} --criterion ${criterion.id} -- <命令>`,
        );
      }
      if (criterion.latestCheck === 'stale') {
        pushDeviation(
          'check_stale',
          criterion.id,
          `契约验收条件的检查已过期：${label}`,
          `重跑检查：rdhub check ${item.name} --criterion ${criterion.id} -- <命令>`,
        );
      }
      const coverage = challengeCoverage.get(criterion.id);
      if (coverage !== undefined && challengeRefutedUnresolved(coverage)) {
        pushDeviation(
          'challenge_refuted',
          criterion.id,
          `契约验收条件存在未解决的反证（refuted）：${label}`,
          `复核反证并记录 survived：rdhub challenge record ${item.name} --criterion ${criterion.id} --method <方法> --outcome survived --attempt "<尝试>" --reason <原因>；或确认接受：rdhub work ack ${item.name} --code challenge_refuted --entity ${criterion.id} --reason <原因>`,
        );
      }
      const verificationSummary = verificationSummaryFor(verification, criterion.id);
      if (verificationSummary.refutedUnresolved) {
        pushDeviation(
          'verification_refuted',
          criterion.id,
          `契约验收条件存在未解决的验证反驳（refuted）：${label}`,
          `复核反驳并记录 survived：rdhub verify record ${item.name} --criterion ${criterion.id} --method <方法> --outcome survived --attempt "<尝试>" --reason <原因>；或确认接受：rdhub work ack ${item.name} --code verification_refuted --entity ${criterion.id} --reason <原因>`,
        );
      }
      if (verificationSummary.selfOnly) {
        pushDeviation(
          'verification_self_only',
          criterion.id,
          `契约验收条件的最新验证只有自证（self）：${label}`,
          `由不同操作者复核：rdhub verify record ${item.name} --criterion ${criterion.id} --method <方法> --outcome survived --attempt "<尝试>" --reason <原因>`,
        );
      }
      if (verificationSummary.stale) {
        pushDeviation(
          'verification_stale',
          criterion.id,
          `契约验收条件的验证尝试早于当前主张基线：${label}`,
          `基于当前事实重新验证：rdhub verify record ${item.name} --criterion ${criterion.id} --method <方法> --outcome <结论> --attempt "<尝试>" --reason <原因>`,
        );
      }
    }

    for (const change of changesForItem(state, item.id)) {
      if (change.recordedRevision <= contract.latest.revision) continue;
      pushDeviation(
        'change_after_contract',
        change.changeId,
        `契约（revision ${contract.latest.revision}）之后有改动（revision ${change.recordedRevision}）：${change.summary}`,
        `确认改动后继续：rdhub work ack ${item.name} --code change_after_contract --entity ${change.changeId} --reason <原因>`,
      );
    }

    for (const finding of openActionableFindingsFor(state, item.id)) {
      pushDeviation(
        'open_finding',
        finding.findingId,
        `未处置审查发现（${finding.findingStatus}，条件 ${finding.criterionId}）：${finding.note}`,
        `处置发现：rdhub finding resolve ${finding.findingId} --resolution <fixed|accepted|deferred|invalid> --reason <原因>`,
      );
    }

    const versionId = versionIdOf(state, item.id);
    const eventCount = Array.isArray(state.events) ? state.events.length : 0;
    const openInquiries = buildInquiries(state, {
      status: 'open',
      limit: eventCount + 1,
    }).entries.filter(
      (entry) =>
        entry.scope === 'project' ||
        (entry.scope === 'item' && entry.scopeId === item.id) ||
        (entry.scope === 'version' && versionId !== null && entry.scopeId === versionId),
    );
    for (const inquiry of openInquiries) {
      pushDeviation(
        'unanswered_inquiry',
        inquiry.id,
        `未回答问询：${inquiry.question}`,
        `回答问询：rdhub inquiry answer ${inquiry.id} --option <n>|--text <回答> --reason <原因>`,
      );
    }
  }

  deviations.sort(
    (left, right) =>
      WORK_RECONCILE_CODE_RANK[left.code] - WORK_RECONCILE_CODE_RANK[right.code] ||
      left.entityId.localeCompare(right.entityId) ||
      left.message.localeCompare(right.message),
  );

  const counts: WorkReconcileCounts = { blocking: 0, warning: 0, info: 0, total: deviations.length };
  for (const deviation of deviations) counts[deviation.severity] += 1;

  return {
    schemaVersion: WORK_RECONCILE_SCHEMA_VERSION,
    projectId: state.project.id,
    itemId: item.id,
    revision: state.project.revision,
    contractStatus: contract.status,
    contractId,
    deviations,
    counts,
    ready: deviations.every(
      (deviation) => deviation.severity !== 'blocking' || deviation.acknowledged,
    ),
  };
}
