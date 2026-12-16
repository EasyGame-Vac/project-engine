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
import { changesForItem } from './changes.js';
import { projectChecks } from './checks.js';
import { DomainError } from './errors.js';
import type {
  CriterionStatus,
  DomainEvent,
  ProjectState,
} from './types.js';

/** 回合契约投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const WORK_CONTRACT_SCHEMA_VERSION = 'work-contract/v1' as const;

/** work.contract_recorded 事件类型；与 DomainEventType 保持一致。 */
export const WORK_CONTRACT_RECORDED_EVENT_TYPE = 'work.contract_recorded' as const;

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
