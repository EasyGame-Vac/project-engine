/**
 * 记忆复核与记忆草案：Agent 维护记忆时的只读输入与唯一写入路径。
 *
 * memory-review/v1 是只读投影：
 * - 窗口只描述事件区间与显式截断，不重写事件；
 * - 有效结论直接复用 memory/v1，开放假设直接复用 assumption/v1；
 * - generatedAt 由调用方注入，不读系统时钟，同一 revision 输出稳定。
 *
 * memory-draft/v1 只做结构与引用存在性校验：
 * - 每条 evidence 必须是本项目现有事件的 eventId，并写进对应命令的 reason 后缀；
 * - 草案只映射为 record_conclusion / retract_conclusion / record_assumption_review；
 * - 领域语义（目标是否存在 / 是否 active、取代是否成环、baseline 是否过期…）
 *   全部交给命令层的 execute / simulatePlan，不复制第二套记忆规则。
 */
import {
  ASSUMPTION_EVIDENCE_MAX_LENGTH,
  ASSUMPTION_REASON_MAX_LENGTH,
  projectAssumptions,
  type AssumptionEntry,
  type AssumptionReviewStatus,
} from './assumption.js';
import { containingVersionId } from './brief.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { buildProjectMemory, type MemoryCounts, type MemoryEntry } from './memory.js';
import type { PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import type {
  ActorType,
  ConclusionKind,
  ConclusionScope,
  DomainEvent,
  ProjectState,
  ProposalDiffSummary,
  VersionRecord,
} from './types.js';
import { TERMINAL_STATUSES } from './types.js';

/** 记忆复核协议版本；字段一旦发布就向后兼容，只能新增。 */
export const MEMORY_REVIEW_SCHEMA_VERSION = 'memory-review/v1' as const;

/** 记忆草案协议版本；与复核输出合同使用同一个常量。 */
export const MEMORY_DRAFT_SCHEMA_VERSION = 'memory-draft/v1' as const;

/** 单次复核默认事件上限；--limit 可以收紧或放大。 */
export const MEMORY_REVIEW_EVENT_LIMIT = 50;

/** 一份草案最多多少个操作：与 record_proposal 内嵌命令上限一致。 */
export const MEMORY_DRAFT_OPERATION_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 单个操作最多引用多少个事件。 */
export const MEMORY_DRAFT_EVIDENCE_LIMIT = 20;

/** 单个 record_conclusion 操作最多取代多少个结论；复用操作上限，避免第二套数字。 */
export const MEMORY_DRAFT_SUPERSEDES_LIMIT = MEMORY_DRAFT_OPERATION_LIMIT;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const MEMORY_PROPOSAL_REASON_LIMIT = 500;

/** 单个操作 reason 上限；与 assumption.reviewed 的 reason 校验一致。 */
export const MEMORY_OPERATION_REASON_LIMIT = ASSUMPTION_REASON_MAX_LENGTH;

/** 结论文本上限；与 record_conclusion 的 text 校验一致。 */
export const MEMORY_DRAFT_TEXT_LIMIT = 2000;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const MEMORY_DRAFT_INTENT_LIMIT = 2000;

const CONCLUSION_KINDS: readonly ConclusionKind[] = ['decision', 'note', 'assumption'];
const CONCLUSION_SCOPES: readonly ConclusionScope[] = ['project', 'version', 'goal', 'item', 'system'];

// ---------------------------------------------------------------------------
// memory-review/v1：只读复核投影
// ---------------------------------------------------------------------------

/** 单节截断信息：total 是全量，kept 是实际输出。 */
export interface MemoryReviewTruncation {
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface MemoryReviewTruncations {
  events: MemoryReviewTruncation;
  conclusions: MemoryReviewTruncation;
  assumptions: MemoryReviewTruncation;
}

/** 本次复核实际生效的过滤条件。 */
export interface MemoryReviewFilter {
  versionId: string | null;
  sinceRevision: number | null;
  limit: number;
}

/** 事件窗口：since 只影响事件，不影响当前结论 / 假设。 */
export interface MemoryReviewWindow {
  sinceRevision: number | null;
  /** 窗口内最早事件的 revision；窗口为空时为 null。 */
  fromRevision: number | null;
  /** 当前项目 revision。 */
  toRevision: number;
}

/** 一条窗口事件：只保留稳定字段，不复制整份 payload。 */
export interface MemoryReviewEvent {
  eventId: string;
  type: DomainEvent['type'];
  projectRevision: number;
  occurredAt: string;
  actorId: string;
  actorType: ActorType;
  /** payload 里第一个稳定实体 id；没有时为事件自身的 nodeId，再没有为 null。 */
  entityId: string | null;
  reason: string | null;
}

/** 事件摘要：窗口内按类型计数，固定按类型字典序。 */
export interface MemoryReviewEventCount {
  type: DomainEvent['type'];
  count: number;
}

/** 假设计数：retracted 优先，四个分桶互斥。 */
export interface MemoryReviewAssumptionCounts {
  total: number;
  open: number;
  confirmed: number;
  refuted: number;
  retracted: number;
}

export interface MemoryReviewCounts {
  /** 与 memory/v1 同口径（版本过滤后、截断前）。 */
  conclusions: MemoryCounts;
  assumptions: MemoryReviewAssumptionCounts;
  /** 窗口内事件总数（截断前）。 */
  events: number;
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface MemoryReviewOutputContract {
  schemaVersion: typeof MEMORY_DRAFT_SCHEMA_VERSION;
  operations: readonly ['record_conclusion', 'retract_conclusion', 'record_assumption_review'];
  limits: {
    operations: number;
    evidence: number;
    reason: number;
    operationReason: number;
    text: number;
    intent: number;
    evidenceUri: number;
  };
  evidence: string;
  reasonSuffix: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
}

/** 边界声明：复核只读，草案只做结构与引用校验。 */
export interface MemoryReviewBoundary {
  readOnly: true;
  /** 复核本身不写任何东西。 */
  writes: readonly [];
  clock: string;
  window: string;
  version: string;
  draft: string;
  apply: string;
}

/** memory-review/v1 固定输出。 */
export interface MemoryReview {
  schemaVersion: typeof MEMORY_REVIEW_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  filter: MemoryReviewFilter;
  window: MemoryReviewWindow;
  counts: MemoryReviewCounts;
  /** 当前有效结论（memory/v1 active），已按 limit 截断。 */
  conclusions: MemoryEntry[];
  /** 尚未审查、未撤回的假设（assumption/v1 open），已按 limit 截断。 */
  assumptions: AssumptionEntry[];
  /** 已有最新审查（确认 / 推翻）且未撤回的假设，最近审查在前，已按 limit 截断。 */
  assumptionReviews: AssumptionEntry[];
  /** 窗口事件摘要（全量，不受 limit 影响）。 */
  eventCounts: MemoryReviewEventCount[];
  /** 窗口事件明细，最近在前，已按 limit 截断。 */
  events: MemoryReviewEvent[];
  /**
   * 启发式提示：固定 code 顺序与严重度，每条都带 heuristic: true 与 closeHint。
   * 只指出可能过期的注意力，不是审查结论，不改变任何记忆状态，也不进入门禁。
   */
  hints: MemoryReviewHint[];
  truncation: MemoryReviewTruncations;
  outputContract: MemoryReviewOutputContract;
  boundary: MemoryReviewBoundary;
}

export interface BuildMemoryReviewOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 只看该 revision 之后的事件（不含 since 本身）；必须是 0..当前 revision。 */
  since?: number;
  /** 只保留该版本范围的结论 / 假设（id 或唯一名称）；事件窗口仍是项目级。 */
  version?: string;
  /** 每节条目上限；必须是正整数。 */
  limit?: number;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function truncationOf(total: number, kept: number, limit: number): MemoryReviewTruncation {
  return { total, kept, limit, truncated: total > kept };
}

/** 假设的有效状态：撤回优先，保证计数互斥。 */
function assumptionStatusOf(
  entry: AssumptionEntry,
): 'open' | 'confirmed' | 'refuted' | 'retracted' {
  if (entry.retracted) return 'retracted';
  return entry.status;
}

/** 假设所属版本；project 范围始终适用，无法确定时为 null。 */
export function assumptionVersionId(state: ProjectState, entry: AssumptionEntry): string | null {
  if (entry.scope === 'version') return entry.scopeId;
  if (entry.scope === 'goal') {
    const goal = entry.scopeId === null ? undefined : state.goals?.[entry.scopeId];
    return goal !== undefined && goal.scope === 'version' ? goal.versionId : null;
  }
  if (entry.scope === 'item') {
    if (entry.scopeId === null || state.items[entry.scopeId] === undefined) return null;
    return containingVersionId(state, entry.scopeId);
  }
  return null;
}

export function assumptionInVersion(state: ProjectState, entry: AssumptionEntry, versionId: string): boolean {
  if (entry.scope === 'project') return true;
  return assumptionVersionId(state, entry) === versionId;
}

// ---------------------------------------------------------------------------
// 启发式提示：只指出注意力，不做结论、不改状态
// ---------------------------------------------------------------------------

/**
 * 提示 code 的固定顺序；hints 数组按这个顺序分组输出。
 *
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 */
export const MEMORY_REVIEW_HINT_CODES = [
  'version_terminal_entry_active',
  'assumption_open',
  'assumption_refuted_active',
  'duplicate_normalized_text',
  'source_before_window_unreferenced',
] as const;

export type MemoryReviewHintCode = (typeof MEMORY_REVIEW_HINT_CODES)[number];

export type MemoryReviewHintSeverity = 'attention' | 'info';

/** 严重度是固定映射，不随条目状态或调用方参数变化。 */
export const MEMORY_REVIEW_HINT_SEVERITY: Readonly<
  Record<MemoryReviewHintCode, MemoryReviewHintSeverity>
> = {
  version_terminal_entry_active: 'attention',
  assumption_open: 'info',
  assumption_refuted_active: 'attention',
  duplicate_normalized_text: 'attention',
  source_before_window_unreferenced: 'info',
};

/**
 * 一条启发式提示。
 *
 * heuristic 恒为 true：这是确定性的注意力提示，不是审查结论；
 * hints 不改变任何记忆状态，也不进入任何门禁或提案校验。
 */
export interface MemoryReviewHint {
  code: MemoryReviewHintCode;
  severity: MemoryReviewHintSeverity;
  heuristic: true;
  /** 人读说明：命中了什么。 */
  message: string;
  /** 关闭方式：建议动作，不是自动执行。 */
  closeHint: string;
  /** 相关稳定 id（结论 / 假设 / 版本 / 来源），去重后固定排序。 */
  refs: string[];
}

/** 每个 code 固定的关闭方式；不在提示里生成自由文本，保证可复现。 */
const HINT_CLOSE_HINTS: Readonly<Record<MemoryReviewHintCode, string>> = {
  version_terminal_entry_active:
    '确认版本是否真的已结束：仍有效的结论可移到项目范围或活跃版本，否则用 record_conclusion 取代 / retract_conclusion 撤回。',
  assumption_open:
    '用 record_assumption_review 审查该假设（confirmed / refuted），或 retract_conclusion 撤回。',
  assumption_refuted_active:
    '被推翻的假设仍然有效：重新审查（record_assumption_review）或 retract_conclusion 撤回。',
  duplicate_normalized_text:
    '确认重复条目是否同义：保留一条，其余用 retract_conclusion 撤回，或用 record_conclusion 合并。',
  source_before_window_unreferenced:
    '来源早于窗口且窗口内没有引用：确认是否仍有效；需要时用 record_conclusion 重申或 retract_conclusion 撤回。',
};

/** 文本规范化：NFKC、去首尾空白、连续空白折叠为一个空格；保留大小写。 */
function normalizedText(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

function textPreview(text: string, limit = 40): string {
  const flat = normalizedText(text);
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

/** 去重并固定排序的引用 id；空 id 直接丢弃。 */
function sortedRefs(ids: readonly (string | null)[]): string[] {
  return [...new Set(ids.filter((id): id is string => id !== null && id.length > 0))].sort(
    compareText,
  );
}

/** 结论所属版本；口径与 memory/v1 的版本过滤一致，无法确定时为 null。 */
function entryVersionId(state: ProjectState, entry: MemoryEntry): string | null {
  if (entry.scopeId === null) return null;
  if (entry.scope === 'version') return entry.scopeId;
  if (entry.scope === 'goal') {
    const goal = state.goals?.[entry.scopeId];
    return goal !== undefined && goal.scope === 'version' ? goal.versionId : null;
  }
  if (entry.scope === 'item') return containingVersionId(state, entry.scopeId);
  return null;
}

/** 已结束（completed / cancelled）且未删除的版本；其它情况为 null。 */
function terminalVersionOf(state: ProjectState, versionId: string): VersionRecord | null {
  const version = state.versions[versionId];
  if (version === undefined || version.deletedAt !== null) return null;
  return TERMINAL_STATUSES.includes(version.status) ? version : null;
}

interface MemoryReviewHintInput {
  state: ProjectState;
  since: number | undefined;
  limit: number;
  /** 有效结论（已按 limit 截断）。 */
  activeConclusions: readonly MemoryEntry[];
  /** 版本过滤后的全部假设。 */
  scopedAssumptions: readonly AssumptionEntry[];
  /** 已截断的开放假设。 */
  openAssumptions: readonly AssumptionEntry[];
  /** 已截断的已审查假设（确认 / 推翻，未撤回）。 */
  reviewedAssumptions: readonly AssumptionEntry[];
  /** 窗口内全部事件（截断前）。 */
  windowEvents: readonly DomainEvent[];
}

/**
 * 生成启发式提示。
 *
 * 纯函数、只读：
 * - 每个 code 的严重度固定，顺序按 MEMORY_REVIEW_HINT_CODES；
 * - 同一 code 内按稳定 id / 固定列表顺序排序，同一 revision 输出一致；
 * - 不修改任何记忆状态，也不判断条目是否真的过期。
 */
function buildMemoryReviewHints(input: MemoryReviewHintInput): MemoryReviewHint[] {
  const hints: MemoryReviewHint[] = [];
  const hintOf = (
    code: MemoryReviewHintCode,
    message: string,
    refs: readonly (string | null)[],
  ): MemoryReviewHint => ({
    code,
    severity: MEMORY_REVIEW_HINT_SEVERITY[code],
    heuristic: true,
    message,
    closeHint: HINT_CLOSE_HINTS[code],
    refs: sortedRefs(refs),
  });

  // 1. 所属版本已结束，但条目仍然有效。
  const refsByVersion = new Map<string, Set<string>>();
  const addVersionRef = (versionId: string | null, ref: string): void => {
    if (versionId === null || terminalVersionOf(input.state, versionId) === null) return;
    const refs = refsByVersion.get(versionId) ?? new Set<string>();
    refs.add(ref);
    refsByVersion.set(versionId, refs);
  };
  for (const entry of input.activeConclusions) {
    addVersionRef(entryVersionId(input.state, entry), entry.id);
  }
  for (const entry of input.scopedAssumptions) {
    if (entry.retracted) continue;
    addVersionRef(assumptionVersionId(input.state, entry), entry.conclusionId);
  }
  for (const versionId of [...refsByVersion.keys()].sort(compareText).slice(0, input.limit)) {
    const version = input.state.versions[versionId]!;
    const refs = refsByVersion.get(versionId)!;
    hints.push(
      hintOf(
        'version_terminal_entry_active',
        `版本「${version.name}」已结束（${version.status}），但仍有 ${refs.size} 条有效记忆 / 假设属于它。`,
        [versionId, ...refs],
      ),
    );
  }

  // 2. 开放假设：尚未审查。
  for (const entry of input.openAssumptions) {
    hints.push(
      hintOf('assumption_open', `开放假设尚未审查：${textPreview(entry.text)}`, [
        entry.conclusionId,
      ]),
    );
  }

  // 3. 被推翻的假设仍然有效（未撤回）。
  for (const entry of input.reviewedAssumptions) {
    if (entry.status !== 'refuted') continue;
    hints.push(
      hintOf(
        'assumption_refuted_active',
        `假设已被推翻但仍有效（未撤回）：${textPreview(entry.text)}`,
        [entry.conclusionId],
      ),
    );
  }

  // 4. 规范化文本完全重复：有效结论 + 未撤回假设（同一 id 只算一次）。
  const refsByText = new Map<string, Set<string>>();
  const addTextRef = (text: string, ref: string): void => {
    const key = normalizedText(text);
    if (key.length === 0) return;
    const refs = refsByText.get(key) ?? new Set<string>();
    refs.add(ref);
    refsByText.set(key, refs);
  };
  for (const entry of input.activeConclusions) addTextRef(entry.text, entry.id);
  for (const entry of input.scopedAssumptions) {
    if (entry.retracted) continue;
    addTextRef(entry.text, entry.conclusionId);
  }
  const duplicateGroups = [...refsByText.entries()]
    .filter(([, refs]) => refs.size > 1)
    .sort((left, right) => compareText(left[0], right[0]));
  for (const [text, refs] of duplicateGroups.slice(0, input.limit)) {
    hints.push(
      hintOf(
        'duplicate_normalized_text',
        `规范化文本完全重复：${refs.size} 条条目共用「${textPreview(text)}」。`,
        [...refs],
      ),
    );
  }

  // 5. 来源 revision 早于窗口，且窗口内没有任何引用。
  if (input.since !== undefined) {
    const referenced = new Set<string>();
    for (const event of input.windowEvents) {
      const entityId = eventEntityId(event);
      if (entityId !== null) referenced.add(entityId);
    }
    const stale = new Map<string, { id: string; sourceId: string; revision: number }>();
    const addStale = (id: string, sourceId: string, revision: number): void => {
      const existing = stale.get(id);
      if (existing === undefined || revision < existing.revision) {
        stale.set(id, { id, sourceId, revision });
      }
    };
    for (const entry of input.activeConclusions) {
      if (entry.source.revision >= input.since) continue;
      if (referenced.has(entry.source.id) || referenced.has(entry.id)) continue;
      addStale(entry.id, entry.source.id, entry.source.revision);
    }
    for (const entry of input.scopedAssumptions) {
      if (entry.retracted) continue;
      if (entry.recordedRevision >= input.since) continue;
      if (referenced.has(entry.conclusionId)) continue;
      addStale(entry.conclusionId, entry.conclusionId, entry.recordedRevision);
    }
    const staleEntries = [...stale.values()].sort(
      (left, right) => compareText(left.id, right.id) || left.revision - right.revision,
    );
    for (const entry of staleEntries.slice(0, input.limit)) {
      hints.push(
        hintOf(
          'source_before_window_unreferenced',
          `来源 revision ${entry.revision} 早于窗口 since ${input.since}，且窗口内没有引用：${entry.id}`,
          [entry.id, entry.sourceId],
        ),
      );
    }
  }

  return hints;
}

/** payload 里第一个稳定实体 id；顺序固定，避免同一事件在不同调用下变化。 */
const EVENT_ENTITY_KEYS = [
  'conclusionId',
  'goalId',
  'systemId',
  'versionId',
  'itemId',
  'proposalId',
  'planId',
  'recordId',
  'riskId',
  'inquiryId',
  'findingId',
  'deliveryId',
  'changeId',
] as const;

function eventEntityId(event: DomainEvent): string | null {
  for (const key of EVENT_ENTITY_KEYS) {
    const value = event.payload?.[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return event.nodeId;
}

function eventOf(event: DomainEvent): MemoryReviewEvent {
  return {
    eventId: event.eventId,
    type: event.type,
    projectRevision: event.projectRevision,
    occurredAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
    entityId: eventEntityId(event),
    reason: event.reason,
  };
}

function outputContractOf(): MemoryReviewOutputContract {
  return {
    schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
    operations: ['record_conclusion', 'retract_conclusion', 'record_assumption_review'],
    limits: {
      operations: MEMORY_DRAFT_OPERATION_LIMIT,
      evidence: MEMORY_DRAFT_EVIDENCE_LIMIT,
      reason: MEMORY_PROPOSAL_REASON_LIMIT,
      operationReason: MEMORY_OPERATION_REASON_LIMIT,
      text: MEMORY_DRAFT_TEXT_LIMIT,
      intent: MEMORY_DRAFT_INTENT_LIMIT,
      evidenceUri: ASSUMPTION_EVIDENCE_MAX_LENGTH,
    },
    evidence:
      '每条 evidence 必须引用本项目已存在的事件 eventId；不允许空数组、同一操作内重复、跨操作重复或跨项目引用。',
    reasonSuffix: '每个操作的 reason 落库时追加固定后缀 [evidence: <eventId>, ...]。',
    check: 'rdhub memory propose --from <文件> --dry-run：解析草案、校验引用并预演；不落库。',
    propose: 'rdhub memory propose --from <文件>：只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
  };
}

function boundaryOf(): MemoryReviewBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    window: '--since 只影响事件窗口（projectRevision > since）；结论与假设始终是当前状态。',
    version: '--version 只过滤结论与假设；事件窗口保持项目级。',
    draft: '草案只校验结构与 eventId 引用存在性；领域语义由命令层 execute / simulatePlan 校验。',
    apply: 'memory propose 只写提案；批准与应用是独立步骤，应用前记忆 / 实体 / 目标 / 版本不变。',
  };
}

/**
 * 构建 memory-review/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致。
 * 版本解析失败（不存在、已删除、重名）由 memory/v1 直接抛 DomainError，不猜版本。
 */
export function buildMemoryReview(
  state: ProjectState,
  options: BuildMemoryReviewOptions,
): MemoryReview {
  const limit = options.limit ?? MEMORY_REVIEW_EVENT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalid(`limit 必须是正整数：${String(limit)}`, { limit });
  }
  const since = options.since;
  if (since !== undefined) {
    if (!Number.isInteger(since) || since < 0) {
      throw invalid(`since 必须是非负整数：${String(since)}`, { since });
    }
    if (since > state.project.revision) {
      throw invalid(`since 不能超过当前 revision：${since} > ${state.project.revision}`, {
        since,
        revision: state.project.revision,
      });
    }
  }

  // 结论：counts 取全部状态；entries 只取 active，并各自截断。
  const allMemory = buildProjectMemory(state, {
    generatedAt: options.generatedAt,
    status: 'all',
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  const activeMemory = buildProjectMemory(state, {
    generatedAt: options.generatedAt,
    status: 'active',
    limit,
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  const versionId = allMemory.filter.versionId;

  // 假设：版本过滤与 memory 同口径；open 列表只保留未审查、未撤回。
  const scopedAssumptions = projectAssumptions(state).filter(
    (entry) => versionId === null || assumptionInVersion(state, entry, versionId),
  );
  const assumptionCounts: MemoryReviewAssumptionCounts = {
    total: scopedAssumptions.length,
    open: 0,
    confirmed: 0,
    refuted: 0,
    retracted: 0,
  };
  for (const entry of scopedAssumptions) assumptionCounts[assumptionStatusOf(entry)] += 1;
  const openAssumptions = scopedAssumptions.filter(
    (entry) => assumptionStatusOf(entry) === 'open',
  );
  const assumptions = openAssumptions.slice(0, limit);
  // 最新审查：只保留已有审查且未撤回的假设；顺序沿用 assumption/v1（最近活动在前）。
  const reviewedAssumptions = scopedAssumptions
    .filter((entry) => !entry.retracted && entry.latestReview !== null)
    .slice(0, limit);

  // 事件窗口：同一项目、revision > since；最近在前，limit 只截断明细。
  const windowEvents = (Array.isArray(state.events) ? state.events : [])
    .filter(
      (event) =>
        event.projectId === state.project.id &&
        (since === undefined || event.projectRevision > since),
    )
    .sort((left, right) => {
      const byRevision = right.projectRevision - left.projectRevision;
      return byRevision !== 0 ? byRevision : compareText(right.eventId, left.eventId);
    });
  const events = windowEvents.slice(0, limit).map(eventOf);

  const countsByType = new Map<DomainEvent['type'], number>();
  for (const event of windowEvents) {
    countsByType.set(event.type, (countsByType.get(event.type) ?? 0) + 1);
  }
  const eventCounts = [...countsByType.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((left, right) => compareText(left.type, right.type));

  const fromRevision =
    windowEvents.length === 0
      ? null
      : windowEvents.reduce(
          (min, event) => (event.projectRevision < min ? event.projectRevision : min),
          windowEvents[0]!.projectRevision,
        );

  const hints = buildMemoryReviewHints({
    state,
    since,
    limit,
    activeConclusions: activeMemory.entries,
    scopedAssumptions,
    openAssumptions: assumptions,
    reviewedAssumptions,
    windowEvents,
  });

  return {
    schemaVersion: MEMORY_REVIEW_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    filter: {
      versionId,
      sinceRevision: since ?? null,
      limit,
    },
    window: {
      sinceRevision: since ?? null,
      fromRevision,
      toRevision: state.project.revision,
    },
    counts: {
      conclusions: allMemory.counts,
      assumptions: assumptionCounts,
      events: windowEvents.length,
    },
    conclusions: activeMemory.entries,
    assumptions,
    assumptionReviews: reviewedAssumptions,
    eventCounts,
    events,
    hints,
    truncation: {
      events: truncationOf(windowEvents.length, events.length, limit),
      conclusions: truncationOf(
        allMemory.counts.active,
        activeMemory.entries.length,
        limit,
      ),
      assumptions: truncationOf(assumptionCounts.open, assumptions.length, limit),
    },
    outputContract: outputContractOf(),
    boundary: boundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// memory-draft/v1：结构校验 + eventId 引用 + 命令映射
// ---------------------------------------------------------------------------

export type MemoryDraftOperation =
  | {
      type: 'record_conclusion';
      kind: ConclusionKind;
      text: string;
      scope: ConclusionScope;
      scopeId?: string;
      supersedes?: string[];
      reason: string;
      evidence: string[];
    }
  | {
      type: 'retract_conclusion';
      conclusionId: string;
      reason: string;
      evidence: string[];
    }
  | {
      type: 'record_assumption_review';
      conclusionId: string;
      status: AssumptionReviewStatus;
      reason: string;
      evidence: string[];
      /** 可选证据地址（uri），映射到命令的 evidence 字段。 */
      evidenceUri?: string;
    };

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface MemoryDraft {
  schemaVersion: typeof MEMORY_DRAFT_SCHEMA_VERSION;
  proposalId?: string;
  planId?: string;
  baselineRevision?: number;
  reason: string;
  intent?: string;
  operations: MemoryDraftOperation[];
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'proposalId',
  'planId',
  'baselineRevision',
  'reason',
  'intent',
  'operations',
] as const;

const OPERATION_COMMON_FIELDS = ['type', 'evidence', 'reason'] as const;
const RECORD_CONCLUSION_FIELDS = [
  ...OPERATION_COMMON_FIELDS,
  'kind',
  'text',
  'scope',
  'scopeId',
  'supersedes',
] as const;
const RETRACT_CONCLUSION_FIELDS = [...OPERATION_COMMON_FIELDS, 'conclusionId'] as const;
const RECORD_ASSUMPTION_REVIEW_FIELDS = [
  ...OPERATION_COMMON_FIELDS,
  'conclusionId',
  'status',
  'evidenceUri',
] as const;

/**
 * 草案字段的公共解析器：对象、已知字段、必填 / 可选文本、id 数组。
 *
 * 导出给其它草案协议（如 risk-draft/v1）复用，保证「未知字段拒绝、去空白、
 * 长度上限、数组去重」只有一套口径；各协议只自己声明字段白名单。
 */
export function parseDraftObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

/** 未知字段直接拒绝：草案协议只接受自己声明的字段。 */
export function assertDraftFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw invalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

/** 必填文本：去空白后非空，并检查长度上限。 */
export function requiredDraftText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw invalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw invalid(`${field} 不能为空`, { field });
  }
  if (limit !== undefined && text.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

/** 可选文本：字段缺失返回 undefined；出现就必须通过 requiredDraftText。 */
export function optionalDraftText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredDraftText(record, key, field, limit);
}

function optionalRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('baselineRevision 必须是非负整数', { field: 'baselineRevision', value });
  }
  return value;
}

/** 字符串 id 数组：去空白、拒绝空 id 与重复；上限固定。 */
export function draftIdArray(value: unknown, field: string, limit: number, allowEmpty: boolean): string[] {
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  if (!allowEmpty && value.length === 0) {
    throw invalid(`${field} 不能为空：至少引用 1 个 id`, { field });
  }
  if (value.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 项：${value.length}`, {
      field,
      count: value.length,
      limit,
    });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      throw invalid(`${field} 只能包含字符串`, { field });
    }
    const id = raw.trim();
    if (id.length === 0) {
      throw invalid(`${field} 不能包含空 id`, { field });
    }
    if (seen.has(id)) {
      throw new DomainError('DUPLICATE', `${field} 重复引用：${id}`, { field, id });
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function parseOperation(value: unknown, index: number): MemoryDraftOperation {
  const field = `operations[${index}]`;
  const record = parseDraftObject(value, field);
  const type = record['type'];
  if (
    type !== 'record_conclusion' &&
    type !== 'retract_conclusion' &&
    type !== 'record_assumption_review'
  ) {
    throw invalid(
      `${field}.type 非法：${String(type)}（可选 record_conclusion / retract_conclusion / record_assumption_review）`,
      { field, type },
    );
  }
  const reason = requiredDraftText(record, 'reason', `${field}.reason`, MEMORY_OPERATION_REASON_LIMIT);
  const evidence = draftIdArray(record['evidence'], `${field}.evidence`, MEMORY_DRAFT_EVIDENCE_LIMIT, false);

  if (type === 'record_conclusion') {
    assertDraftFields(record, RECORD_CONCLUSION_FIELDS, field);
    const kind = record['kind'];
    if (!CONCLUSION_KINDS.includes(kind as ConclusionKind)) {
      throw invalid(`${field}.kind 非法：${String(kind)}（可选 decision / note / assumption）`, {
        field,
        kind,
      });
    }
    const text = requiredDraftText(record, 'text', `${field}.text`, MEMORY_DRAFT_TEXT_LIMIT);
    const scope = record['scope'];
    if (!CONCLUSION_SCOPES.includes(scope as ConclusionScope)) {
      throw invalid(
        `${field}.scope 非法：${String(scope)}（可选 project / version / goal / item / system）`,
        { field, scope },
      );
    }
    const scopeId = optionalDraftText(record, 'scopeId', `${field}.scopeId`);
    if (scope === 'project' && scopeId !== undefined) {
      throw invalid(`${field}：project 范围不接受 scopeId`, { field, scopeId });
    }
    if (scope !== 'project' && scopeId === undefined) {
      throw invalid(`${field}：${String(scope)} 范围必须指定 scopeId`, { field, scope });
    }
    const supersedes =
      record['supersedes'] === undefined
        ? undefined
        : draftIdArray(
            record['supersedes'],
            `${field}.supersedes`,
            MEMORY_DRAFT_SUPERSEDES_LIMIT,
            true,
          );
    return {
      type,
      kind: kind as ConclusionKind,
      text,
      scope: scope as ConclusionScope,
      ...(scopeId === undefined ? {} : { scopeId }),
      ...(supersedes === undefined ? {} : { supersedes }),
      reason,
      evidence,
    };
  }

  if (type === 'retract_conclusion') {
    assertDraftFields(record, RETRACT_CONCLUSION_FIELDS, field);
    return {
      type,
      conclusionId: requiredDraftText(record, 'conclusionId', `${field}.conclusionId`),
      reason,
      evidence,
    };
  }

  return {
    type: 'record_assumption_review',
    ...parseAssumptionReviewFields(record, field),
    reason,
    evidence,
  };
}

/** record_assumption_review 的协议字段（不含 reason / evidence）。 */
export interface AssumptionReviewDraftFields {
  conclusionId: string;
  status: AssumptionReviewStatus;
  /** 可选证据地址（uri），映射到命令的 evidence 字段。 */
  evidenceUri?: string;
}

/**
 * record_assumption_review 的字段校验：memory-draft/v1 与 risk-draft/v1 共用。
 *
 * 未知字段、非法 status、超长 evidenceUri 都在这里拒绝；
 * 目标是否存在、是否已撤回等语义仍由命令层校验。
 */
export function parseAssumptionReviewFields(
  record: Record<string, unknown>,
  field: string,
): AssumptionReviewDraftFields {
  assertDraftFields(record, RECORD_ASSUMPTION_REVIEW_FIELDS, field);
  const status = record['status'];
  if (status !== 'confirmed' && status !== 'refuted') {
    throw invalid(`${field}.status 非法：${String(status)}（可选 confirmed / refuted）`, {
      field,
      status,
    });
  }
  const evidenceUri = optionalDraftText(
    record,
    'evidenceUri',
    `${field}.evidenceUri`,
    ASSUMPTION_EVIDENCE_MAX_LENGTH,
  );
  return {
    conclusionId: requiredDraftText(record, 'conclusionId', `${field}.conclusionId`),
    status,
    ...(evidenceUri === undefined ? {} : { evidenceUri }),
  };
}

/**
 * 解析 memory-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限校验；eventId 是否存在需要 state，见
 * assertMemoryDraftEvidence；目标状态、取代关系等语义交给命令层。
 */
export function parseMemoryDraft(value: unknown): MemoryDraft {
  const record = parseDraftObject(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== MEMORY_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${MEMORY_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const proposalId = optionalDraftText(record, 'proposalId', 'proposalId');
  const planId = optionalDraftText(record, 'planId', 'planId');
  const baselineRevision = optionalRevision(record);
  const reason = requiredDraftText(record, 'reason', 'reason', MEMORY_PROPOSAL_REASON_LIMIT);
  const intent = optionalDraftText(record, 'intent', 'intent', MEMORY_DRAFT_INTENT_LIMIT);

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw invalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw invalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > MEMORY_DRAFT_OPERATION_LIMIT) {
    throw invalid(
      `operations 不能超过 ${MEMORY_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      { field: 'operations', count: rawOperations.length, limit: MEMORY_DRAFT_OPERATION_LIMIT },
    );
  }
  const operations = rawOperations.map(parseOperation);

  // 跨操作重复引用事件同样是结构错误；事件是否存在需要 state，见 assertMemoryDraftEvidence。
  assertUniqueDraftEvidence(operations);

  return {
    schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    reason,
    ...(intent === undefined ? {} : { intent }),
    operations,
  };
}

/** 草案里带 evidence 的最小操作形状；memory / risk 草案共用。 */
export interface EvidenceBearingDraftOperation {
  evidence: readonly string[];
}

/**
 * 跨操作 evidence 去重：同一 eventId 在一份草案里只能出现一次。
 * 只做结构检查，不需要 state。
 */
export function assertUniqueDraftEvidence(
  operations: readonly EvidenceBearingDraftOperation[],
): void {
  const seen = new Map<string, number>();
  operations.forEach((operation, index) => {
    for (const eventId of operation.evidence) {
      const previous = seen.get(eventId);
      if (previous !== undefined) {
        throw new DomainError(
          'DUPLICATE',
          `同一草案重复引用事件：${eventId}（operations[${previous}] 与 operations[${index}]）`,
          { eventId, firstOperationIndex: previous, operationIndex: index },
        );
      }
      seen.set(eventId, index);
    }
  });
}

/**
 * 校验 evidence 的 eventId 引用：
 * - 每个 eventId 必须存在于当前项目事件流；
 * - 同一 eventId 在一份草案里只能出现一次（跨操作也拒绝）。
 *
 * 不做任何领域语义判断，也不修改 state。
 */
export function assertDraftEvidenceEvents(
  state: ProjectState,
  operations: readonly EvidenceBearingDraftOperation[],
): void {
  const known = new Set(
    (Array.isArray(state.events) ? state.events : [])
      .filter((event) => event.projectId === state.project.id)
      .map((event) => event.eventId),
  );
  const seen = new Map<string, number>();
  operations.forEach((operation, index) => {
    for (const eventId of operation.evidence) {
      if (!known.has(eventId)) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `证据事件不存在：${eventId}（只能引用当前项目的事件）`,
          { eventId, operationIndex: index },
        );
      }
      const previous = seen.get(eventId);
      if (previous !== undefined) {
        throw new DomainError(
          'DUPLICATE',
          `同一草案重复引用事件：${eventId}（operations[${previous}] 与 operations[${index}]）`,
          { eventId, firstOperationIndex: previous, operationIndex: index },
        );
      }
      seen.set(eventId, index);
    }
  });
}

/**
 * 校验草案的 evidence 引用（memory-draft/v1）。
 * 规则见 assertDraftEvidenceEvents；不做领域语义判断。
 */
export function assertMemoryDraftEvidence(state: ProjectState, draft: MemoryDraft): void {
  assertDraftEvidenceEvents(state, draft.operations);
}

/** 固定 reason 后缀：evidence 是 eventId，不是自由文本。 */
export function memoryEvidenceSuffix(evidence: readonly string[]): string {
  return `[evidence: ${evidence.join(', ')}]`;
}

/**
 * 草案 → 命令。
 *
 * 每个操作生成一条命令，reason 追加固定 evidence 后缀；
 * 不执行命令，也不检查目标是否存在。
 */
export function memoryDraftCommands(draft: MemoryDraft): Command[] {
  return draft.operations.map((operation) => {
    const reason = `${operation.reason} ${memoryEvidenceSuffix(operation.evidence)}`;
    switch (operation.type) {
      case 'record_conclusion':
        return {
          type: 'record_conclusion',
          kind: operation.kind,
          text: operation.text,
          scope: operation.scope,
          ...(operation.scopeId === undefined ? {} : { scopeId: operation.scopeId }),
          ...(operation.supersedes === undefined ? {} : { supersedes: operation.supersedes }),
          reason,
        };
      case 'retract_conclusion':
        return {
          type: 'retract_conclusion',
          conclusionId: operation.conclusionId,
          reason,
        };
      case 'record_assumption_review':
        return {
          type: 'record_assumption_review',
          conclusionId: operation.conclusionId,
          status: operation.status,
          reason,
          ...(operation.evidenceUri === undefined ? {} : { evidence: operation.evidenceUri }),
        };
      default: {
        const exhaustive: never = operation;
        throw invalid('未知记忆草案操作', { operation: exhaustive });
      }
    }
  });
}

export interface BuildMemoryProposalInput {
  /** 草案 JSON；结构见 MemoryDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface MemoryProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildMemoryProposalResult =
  | (MemoryProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (MemoryProposalSummary & { ok: false });

/**
 * 把 memory-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构由 parseMemoryDraft 校验；
 * - eventId 引用由 assertMemoryDraftEvidence 校验；
 * - 目标 / 取代 / 撤回 / 假设状态等领域规则由 buildRecordProposalCommand 里的
 *   checkPlan + simulatePlan 复用命令层校验；
 * - baselineRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildMemoryProposalCommand(
  state: ProjectState,
  input: BuildMemoryProposalInput,
  context: CommandContext,
): BuildMemoryProposalResult {
  const draft = parseMemoryDraft(input.draft);
  assertMemoryDraftEvidence(state, draft);
  const commands = memoryDraftCommands(draft);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  const baselineRevision = draft.baselineRevision ?? state.project.revision;

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: baselineRevision,
    },
    context,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
