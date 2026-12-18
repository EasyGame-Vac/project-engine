/**
 * 需求论证协议 requirement/v1：把「读版本 → 写论证草案 → 校验 → 提案 → 应用 → 读回」
 * 串成一条可复现的薄切片。
 *
 * 原则：
 * - 论证只来自 requirement.recorded 事件，不复制到实体表，也不改版本字段或状态；
 * - requirement-context/v1 是只读投影：版本承诺 / 预期 / 子句 / 目标沿用 alignment 口径，
 *   无对账时子句退化成一条 delivery 伪子句并显式标 source: 'delivery'；
 * - 来源事实索引使用固定前缀（version / clause / goal / item / qa / memory / inquiry /
 *   finding / scope），草案 refs 必须命中索引；qa 只能由调用方读 API 后注入；
 * - requirement-draft/v1 只做结构校验，并只编译白名单命令 record_requirement；
 * - 草案全部包进既有提案门禁（buildRecordProposalCommand），批准并应用后才落事实；
 * - 每节固定上限并显式截断；提示 heuristic 恒为 true，只是注意力，不是结论；
 * - generatedAt 由调用方注入，不读系统时钟，同一 revision 输出稳定。
 */
import {
  ALIGNMENT_CLAUSE_LIMIT,
  alignmentVersionGoals,
  effectiveScope,
} from './alignment.js';
import type { BriefVersionQa } from './brief.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { isOpenFindingActionable, projectFindings } from './findings.js';
import { descendantItemIds, systemIdsOf } from './graph.js';
import { buildInquiries, type InquiryEntry } from './inquiry.js';
import { buildProjectMemory } from './memory.js';
import type { PlanCheckFinding } from './plan.js';
import { buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import type {
  ActorType,
  DomainEvent,
  ItemRecord,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
  RequirementKind,
  VersionRecord,
} from './types.js';

/** 论证投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const REQUIREMENT_SCHEMA_VERSION = 'requirement/v1' as const;

/** 上下文包的协议版本。 */
export const REQUIREMENT_CONTEXT_SCHEMA_VERSION = 'requirement-context/v1' as const;

/** 草案文件的协议版本。 */
export const REQUIREMENT_DRAFT_SCHEMA_VERSION = 'requirement-draft/v1' as const;

/** requirement.recorded 事件类型；与 DomainEventType 保持一致。 */
export const REQUIREMENT_RECORDED_EVENT_TYPE = 'requirement.recorded' as const;

/** 合法论证种类；顺序即展示顺序。 */
export const REQUIREMENT_KINDS: readonly RequirementKind[] = [
  'problem',
  'evidence',
  'boundary',
  'alternative',
  'assumption',
];

/**
 * 单份草案最多多少条论证：与 record_proposal 内嵌命令上限一致（49）。
 * 这里用字面量而不是引用 proposal.ts：模块间存在 ESM 循环，顶层读取会早于对方初始化。
 */
export const REQUIREMENT_ENTRY_LIMIT = 49;

/** 论证文本去空白后的长度上限。 */
export const REQUIREMENT_TEXT_MAX_LENGTH = 2000;

/** 可证伪条件去空白后的长度上限。 */
export const REQUIREMENT_FALSIFY_MAX_LENGTH = 2000;

/** 记录原因去空白后的长度上限。 */
export const REQUIREMENT_REASON_MAX_LENGTH = 2000;

/** 单条引用去空白后的长度上限。 */
export const REQUIREMENT_REF_MAX_LENGTH = 200;

/** 单条论证最多引用多少条事实。 */
export const REQUIREMENT_REFS_LIMIT = 20;

/** 单条论证最多取代多少条旧论证。 */
export const REQUIREMENT_SUPERSEDES_LIMIT = 10;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const REQUIREMENT_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const REQUIREMENT_INTENT_MAX_LENGTH = 2000;

/** proposalId / planId 长度上限；与 proposal.ts 同口径。 */
export const REQUIREMENT_PROPOSAL_ID_LIMIT = 128;

/** 版本引用（id 或名称）去空白后的长度上限；与实体名称上限一致。 */
export const REQUIREMENT_VERSION_REF_MAX_LENGTH = 200;

/** 固定排序：按 UTF-16 码元比较，不受运行环境 locale 影响。 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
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

/** kind 是否是枚举值；命令层与投影共用同一收口。 */
export function isRequirementKind(value: unknown): value is RequirementKind {
  return (
    typeof value === 'string' && (REQUIREMENT_KINDS as readonly string[]).includes(value)
  );
}

/** 版本解析：id 优先，其次唯一名称；不存在 / 已删除 / 重名都 fail fast。 */
function resolveVersion(state: ProjectState, target: string): VersionRecord {
  const ref = typeof target === 'string' ? target.trim() : '';
  if (ref.length === 0) throw invalid('版本引用不能为空', {});
  const byId = state.versions[ref];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${ref}`, {
      versionId: ref,
      deleted: true,
    });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === ref)
    .sort((left, right) => compareText(left.id, right.id));
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${ref}」，请用 id 指定`, {
      target: ref,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${ref}`, { target: ref });
  }
  return matches[0]!;
}

// ---------------------------------------------------------------------------
// requirement/v1：版本论证的只读投影
// ---------------------------------------------------------------------------

/** 论证当前状态：active 为当前有效，superseded 为被后续论证取代。 */
export type RequirementStatus = 'active' | 'superseded';

/**
 * 一条论证：事件 payload + 事件元信息 + 由事件流派生的状态。
 * 旧 / 坏 payload 缺失的可选字段为 null / 空数组。
 */
export interface RequirementEntry {
  requirementId: string;
  versionId: string;
  kind: RequirementKind;
  text: string;
  refs: string[];
  falsify: string | null;
  supersedes: string[];
  reason: string | null;
  status: RequirementStatus;
  supersededBy: string | null;
  projectId: string;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

export interface RequirementEntryCounts {
  total: number;
  active: number;
  superseded: number;
  /** 只统计活动论证。 */
  byKind: Record<RequirementKind, number>;
}

/** requirement/v1 固定输出。 */
export interface RequirementProjection {
  schemaVersion: typeof REQUIREMENT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  versionId: string;
  /** 全部论证，按 revision / 事件顺序（旧 → 新）。 */
  entries: RequirementEntry[];
  /** 当前有效论证，顺序同 entries。 */
  active: RequirementEntry[];
  counts: RequirementEntryCounts;
}

export interface BuildRequirementOptions {
  /** 由调用方注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
}

function stringArrayOf(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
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
 * 解析单条 requirement.recorded。
 * 关键字段（id / versionId / kind / text）缺失或非法时返回 null，整条跳过，
 * 不伪造默认值；可选字段缺失保持 null / 空数组。
 */
export function requirementRecordedOfEvent(event: DomainEvent): RequirementEntry | null {
  if (event === null || typeof event !== 'object') return null;
  if (event.type !== REQUIREMENT_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const requirementId = nonEmptyTextOf(payload['requirementId']);
  const versionId = nonEmptyTextOf(payload['versionId']);
  const kind = payload['kind'];
  const text = nonEmptyTextOf(payload['text']);
  if (requirementId === null || versionId === null || !isRequirementKind(kind) || text === null) {
    return null;
  }
  const refs = stringArrayOf(payload['refs']);
  const supersedes = stringArrayOf(payload['supersedes']);
  if (refs === null || supersedes === null) return null;
  const revision = factRevisionOfEvent(event);
  return {
    requirementId,
    versionId,
    kind,
    text,
    refs,
    falsify: nonEmptyTextOf(payload['falsify']),
    supersedes,
    reason: nonEmptyTextOf(payload['reason']),
    status: 'active',
    supersededBy: null,
    projectId: typeof event.projectId === 'string' ? event.projectId : '',
    eventId: typeof event.eventId === 'string' ? event.eventId : '',
    projectRevision: revision ?? 0,
    recordedAt: typeof event.occurredAt === 'string' ? event.occurredAt : '',
    actorId: typeof event.actorId === 'string' ? event.actorId : '',
    actorType: event.actorType,
  };
}

/** 环上的论证 id；自指边在构图前已排除，坏边（目标不存在）也已忽略。 */
function cyclicRequirementIds(edges: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const visitState = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cyclic = new Set<string>();
  const visit = (node: string): void => {
    visitState.set(node, 1);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      const status = visitState.get(next) ?? 0;
      if (status === 0) {
        visit(next);
      } else if (status === 1) {
        const at = stack.lastIndexOf(next);
        for (let index = at; index < stack.length; index += 1) cyclic.add(stack[index]!);
      }
    }
    stack.pop();
    visitState.set(node, 2);
  };
  for (const node of edges.keys()) {
    if ((visitState.get(node) ?? 0) === 0) visit(node);
  }
  return cyclic;
}

/**
 * 指定版本的全部论证，按 revision / 事件顺序排列。
 *
 * 取代关系只由要求里的 supersedes 推导：被取代的论证标 superseded，
 * 同一目标只认第一条取代事实，不静默回退。
 *
 * 旧 / 畸形事件守卫：坏 payload 跳过；同一 requirementId 只认最早一条；
 * 自指边和成环边被忽略（相关条目保持 active），不伪造一个环上的状态。
 */
export function requirementEntriesOfVersion(
  state: ProjectState,
  versionId: string,
): RequirementEntry[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const indexed: Array<{ entry: RequirementEntry; index: number }> = [];
  events.forEach((event, index) => {
    if (event === null || typeof event !== 'object') return;
    if (event.projectId !== state.project.id) return;
    const entry = requirementRecordedOfEvent(event);
    if (entry === null || entry.versionId !== versionId) return;
    indexed.push({ entry, index });
  });
  indexed.sort(
    (left, right) =>
      left.entry.projectRevision - right.entry.projectRevision || left.index - right.index,
  );
  const byId = new Map<string, RequirementEntry>();
  for (const { entry } of indexed) {
    if (!byId.has(entry.requirementId)) byId.set(entry.requirementId, entry);
  }
  const edges = new Map<string, Set<string>>();
  for (const entry of byId.values()) {
    const targets = new Set<string>();
    for (const targetId of entry.supersedes) {
      if (targetId === entry.requirementId) continue;
      if (!byId.has(targetId)) continue;
      targets.add(targetId);
    }
    edges.set(entry.requirementId, targets);
  }
  const cyclic = cyclicRequirementIds(edges);
  for (const entry of byId.values()) {
    if (cyclic.has(entry.requirementId)) continue;
    for (const targetId of edges.get(entry.requirementId) ?? []) {
      if (cyclic.has(targetId)) continue;
      const target = byId.get(targetId);
      if (target === undefined || target.status !== 'active') continue;
      target.status = 'superseded';
      target.supersededBy = entry.requirementId;
    }
  }
  return [...byId.values()];
}

function entryCounts(entries: readonly RequirementEntry[]): RequirementEntryCounts {
  const byKind: Record<RequirementKind, number> = {
    problem: 0,
    evidence: 0,
    boundary: 0,
    alternative: 0,
    assumption: 0,
  };
  let active = 0;
  for (const entry of entries) {
    if (entry.status !== 'active') continue;
    active += 1;
    byKind[entry.kind] += 1;
  }
  return { total: entries.length, active, superseded: entries.length - active, byKind };
}

/**
 * 构建 requirement/v1 论证投影。
 *
 * 纯函数、只读：不修改 state、不产生事件、不改 revision。
 * 版本解析失败（不存在、已删除、重名）直接抛 DomainError，不猜版本。
 */
export function buildRequirement(
  state: ProjectState,
  versionRef: string,
  options: BuildRequirementOptions,
): RequirementProjection {
  const version = resolveVersion(state, versionRef);
  const entries = requirementEntriesOfVersion(state, version.id);
  return {
    schemaVersion: REQUIREMENT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    versionId: version.id,
    entries,
    active: entries.filter((entry) => entry.status === 'active'),
    counts: entryCounts(entries),
  };
}

// ---------------------------------------------------------------------------
// requirement-context/v1：多来源只读上下文
// ---------------------------------------------------------------------------

/** 来源事实前缀；顺序即索引输出顺序，一旦发布必须向后兼容。 */
export type RequirementFactKind =
  | 'version'
  | 'clause'
  | 'goal'
  | 'item'
  | 'qa'
  | 'memory'
  | 'inquiry'
  | 'finding'
  | 'scope';

export const REQUIREMENT_FACT_KINDS: readonly RequirementFactKind[] = [
  'version',
  'clause',
  'goal',
  'item',
  'qa',
  'memory',
  'inquiry',
  'finding',
  'scope',
];

/** 来源事实索引里的一条：ref 是草案 refs 唯一可引用的字符串。 */
export interface RequirementFact {
  /** 稳定引用：`kind:id`。 */
  ref: string;
  kind: RequirementFactKind;
  id: string;
  /** 人读摘要。 */
  label: string;
  /** 来源自身状态 / 分类；没有时为 null。 */
  detail: string | null;
  /**
   * 来源最后一次变化的项目 revision；无法从事件流计算（例如调用方注入的 Q&A）时为 null。
   * 只用于识别「同一事实是否在基线之后变化」，不解释变化语义。
   */
  sourceRevision: number | null;
}

/**
 * 事实指纹：事实 id + 来源 revision。
 * 只回答「是不是同一修订」，不回答「改了什么」；来源 revision 未知时显式写 unknown。
 */
export function requirementFactFingerprint(
  fact: Pick<RequirementFact, 'ref' | 'sourceRevision'>,
): string {
  return `${fact.ref}@${fact.sourceRevision === null ? 'unknown' : `r${fact.sourceRevision}`}`;
}

/** 一条对账子句；没有对账时为 delivery 伪子句。 */
export interface RequirementClauseEntry {
  key: string;
  ref: string;
  text: string;
  source: 'alignment' | 'delivery';
  goalIds: string[];
  covered: boolean;
  explained: boolean;
  /** 有效范围决定的结论；没有时为 null。 */
  decision: string | null;
}

/** 版本焦点：承诺与预期。 */
export interface RequirementContextVersion {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 版本交付一句话（promise）。 */
  promise: string;
  expectation: string | null;
}

export interface RequirementContextCounts {
  /** 论证计数：按全部事件统计，不受上下文截断影响。 */
  requirements: RequirementEntryCounts;
  /** 来源事实计数：只统计保留下来的 refs。 */
  facts: {
    total: number;
    byKind: Record<RequirementFactKind, number>;
  };
}

/** 单节截断信息：total 是全量，kept 是保留数。 */
export interface RequirementContextTruncation {
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
  /** 上游投影本身到达固定上限：total 可能不是全量。 */
  sourceCapped?: boolean;
}

export type RequirementContextTruncations = Record<
  | 'clauses'
  | 'goals'
  | 'items'
  | 'qa'
  | 'memory'
  | 'inquiries'
  | 'findings'
  | 'scopes'
  | 'requirements',
  RequirementContextTruncation
>;

/** 提示 code 的固定顺序；hints 数组按这个顺序输出。 */
export const REQUIREMENT_HINT_CODES = [
  'no_requirement',
  'stale_requirement',
  'uncovered_clause',
  'open_inquiry',
  'open_finding',
] as const;

export type RequirementHintCode = (typeof REQUIREMENT_HINT_CODES)[number];

/** 提示严重度只是注意力排序，不参与任何门禁。 */
export type RequirementHintSeverity = 'warning' | 'info';

/** 每个 code 固定的关闭方式；不在提示里生成自由文本，保证可复现。 */
export const REQUIREMENT_HINT_CLOSE_HINTS: Readonly<Record<RequirementHintCode, string>> = {
  no_requirement:
    '先写一份 requirement-draft/v1：问题 / 证据 / 边界 / 备选 / 假设各就各位；假设必须写可证伪条件。',
  stale_requirement: '版本承诺或预期已变化：按当前版本重新核对论证，必要时用 supersedes 取代旧条目。',
  uncovered_clause: '为未覆盖子句补目标，或记录范围决定说明它为何不在本版范围。',
  open_inquiry: '先回答未决问题：rdhub inquiry answer <id>；新问题写进问询记录。',
  open_finding: '处置未决审查发现：rdhub finding resolve <id> --resolution ... --reason ...。',
};

/**
 * 一条启发式提示：heuristic 恒为 true。
 * 这是确定性的注意力信号，不是论证结论；不改变任何状态，也不进入任何门禁。
 */
export interface RequirementContextHint {
  code: RequirementHintCode;
  severity: RequirementHintSeverity;
  heuristic: true;
  message: string;
  closeHint: string;
  refs: string[];
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface RequirementDraftContract {
  schemaVersion: typeof REQUIREMENT_DRAFT_SCHEMA_VERSION;
  command: 'record_requirement';
  kinds: readonly RequirementKind[];
  limits: {
    requirements: number;
    text: number;
    falsify: number;
    refs: number;
    ref: number;
    supersedes: number;
    reason: number;
    intent: number;
  };
  /** refs 只能引用上下文 facts[].ref。 */
  referenceSource: 'facts[].ref';
  version: string;
  entry: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 边界声明：上下文只读，草案只编译白名单命令。 */
export interface RequirementContextBoundary {
  readOnly: true;
  writes: readonly [];
  clock: string;
  facts: string;
  hints: string;
  draft: string;
  apply: string;
}

/** requirement-context/v1 固定输出。 */
export interface RequirementContext {
  schemaVersion: typeof REQUIREMENT_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  /** 生成上下文时的项目 revision；上下文本身不推进它。 */
  baseRevision: number;
  version: RequirementContextVersion;
  /** 对账子句；没有对账时是唯一一条 delivery 伪子句。 */
  clauses: RequirementClauseEntry[];
  /** 现有活动论证（已被取代的不重复列出，计数里仍可见）。 */
  requirements: RequirementEntry[];
  /** 来源事实索引：固定前缀，草案 refs 必须命中。 */
  facts: RequirementFact[];
  counts: RequirementContextCounts;
  truncation: RequirementContextTruncations;
  /** 启发式提示：固定 code 顺序，每条 heuristic: true。 */
  hints: RequirementContextHint[];
  draft: RequirementDraftContract;
  boundary: RequirementContextBoundary;
}

export interface BuildRequirementContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 调用方通过 API 读取的版本 Q&A；缺省时不伪造条目。 */
  versionQa?: readonly BriefVersionQa[];
  /** 每节上限覆盖；必须是正整数。缺省用各节默认值。 */
  limit?: number;
}

/** 各节默认上限：来源多，但每节都必须有界。函数形式避免 ESM 循环初始化时读未就绪常量。 */
function defaultLimits(): RequirementContextLimits {
  return {
    clauses: ALIGNMENT_CLAUSE_LIMIT,
    goals: 50,
    items: 100,
    qa: 20,
    memory: 20,
    inquiries: 20,
    findings: 20,
    scopes: 20,
    requirements: REQUIREMENT_ENTRY_LIMIT,
  };
}

type RequirementContextLimitKey = keyof RequirementContextLimits;
type RequirementContextLimits = {
  clauses: number;
  goals: number;
  items: number;
  qa: number;
  memory: number;
  inquiries: number;
  findings: number;
  scopes: number;
  requirements: number;
};

function resolveLimits(limit: number | undefined): RequirementContextLimits {
  const resolved = defaultLimits();
  if (limit === undefined) return resolved;
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalid(`limit 必须是正整数：${String(limit)}`, { limit });
  }
  for (const key of Object.keys(resolved) as RequirementContextLimitKey[]) {
    resolved[key] = limit;
  }
  return resolved;
}

function truncationOf(total: number, kept: number, limit: number): RequirementContextTruncation {
  return { total, kept, limit, truncated: total > kept };
}

function factOf(
  kind: RequirementFactKind,
  id: string,
  label: string,
  detail: string | null = null,
  sourceRevision: number | null = null,
): RequirementFact {
  return { ref: `${kind}:${id}`, kind, id, label, detail, sourceRevision };
}

/** 事件的项目 revision；缺失 / 非法时为 null，不猜测。 */
function factRevisionOfEvent(event: DomainEvent): number | null {
  const value = (event as { projectRevision?: unknown }).projectRevision;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** payload 里可能标识来源实体的字段；只按 id 建索引，不读文本语义。 */
const FACT_ID_KEYS: ReadonlySet<string> = new Set([
  'goalId',
  'goalIds',
  'itemId',
  'itemIds',
  'versionId',
  'versionIds',
  'systemIds',
  'inquiryId',
  'requirementId',
  'conclusionId',
  'decisionId',
  'targetId',
  'findingId',
  'criterionId',
  'evidenceId',
  'changeId',
  'proposalId',
  'planId',
  'reviewId',
  'key',
]);

interface FactRevisionIndex {
  /** 任意事件 nodeId → 最大 revision。 */
  byNode: Map<string, number>;
  /** payload 中出现的稳定 id → 最大 revision。 */
  byPayload: Map<string, number>;
  /** 版本自身事件（version.*）→ 最大 revision。 */
  byVersionEvent: Map<string, number>;
}

function bumpRevision(map: Map<string, number>, id: string, revision: number): void {
  if (id.length === 0) return;
  const current = map.get(id);
  if (current === undefined || revision > current) map.set(id, revision);
}

/** 递归收集 payload 里的 id 字符串；只认固定字段名，不把自由文本当引用。 */
function collectFactIds(value: unknown, key: string, apply: (id: string) => void): void {
  if (typeof value === 'string') {
    if (FACT_ID_KEYS.has(key)) apply(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFactIds(item, key, apply);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
    collectFactIds(child, childKey, apply);
  }
}

/**
 * 只读事件索引：把每条来源事实映射到它最后一次变化的项目 revision。
 * 旧 / 畸形事件按字段守卫跳过，不重放、不修复。
 */
function buildFactRevisionIndex(state: ProjectState): FactRevisionIndex {
  const index: FactRevisionIndex = {
    byNode: new Map(),
    byPayload: new Map(),
    byVersionEvent: new Map(),
  };
  const events = Array.isArray(state.events) ? state.events : [];
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    const revision = factRevisionOfEvent(event);
    if (revision === null) continue;
    const nodeId = typeof event.nodeId === 'string' ? event.nodeId : null;
    if (nodeId !== null) {
      bumpRevision(index.byNode, nodeId, revision);
      if (typeof event.type === 'string' && event.type.startsWith('version.')) {
        bumpRevision(index.byVersionEvent, nodeId, revision);
      }
    }
    collectFactIds(event.payload, '', (id) => bumpRevision(index.byPayload, id, revision));
  }
  return index;
}

/** 事实 id 的来源 revision：node 与 payload 索引取最大；都不命中为 null。 */
function sourceRevisionOf(index: FactRevisionIndex, id: string): number | null {
  const byNode = index.byNode.get(id);
  const byPayload = index.byPayload.get(id);
  if (byNode === undefined) return byPayload ?? null;
  if (byPayload === undefined) return byNode;
  return Math.max(byNode, byPayload);
}

/**
 * 版本问询范围：该版本、子树内事项 / 系统、版本目标与项目。
 * 与 alignment-packet/v1 同一口径；这里只用于筛选来源事实。
 */
function versionInquiryScope(
  state: ProjectState,
  versionId: string,
): (entry: InquiryEntry) => boolean {
  const itemIds = new Set(descendantItemIds(state, versionId));
  const systemIds = new Set<string>();
  for (const id of [versionId, ...itemIds]) {
    for (const systemId of systemIdsOf(state, id)) systemIds.add(systemId);
  }
  const goalIds = new Set(alignmentVersionGoals(state, versionId).map((goal) => goal.id));
  return (entry) =>
    entry.scope === 'project' ||
    (entry.scope === 'version' && entry.scopeId === versionId) ||
    (entry.scope === 'item' && entry.scopeId !== null && itemIds.has(entry.scopeId)) ||
    (entry.scope === 'goal' && entry.scopeId !== null && goalIds.has(entry.scopeId)) ||
    (entry.scope === 'system' && entry.scopeId !== null && systemIds.has(entry.scopeId));
}

/** 版本承诺 / 预期的最近变更 revision；没有变更时返回 null。 */
function versionAnchorRevision(state: ProjectState, versionId: string): number | null {
  let anchor: number | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== versionId) continue;
    if (event.type !== 'version.updated' && event.type !== 'version.expectation_changed') continue;
    if (anchor === null || event.projectRevision > anchor) anchor = event.projectRevision;
  }
  return anchor;
}

function hintOf(
  code: RequirementHintCode,
  severity: RequirementHintSeverity,
  message: string,
  refs: readonly string[] = [],
): RequirementContextHint {
  return {
    code,
    severity,
    heuristic: true,
    message,
    closeHint: REQUIREMENT_HINT_CLOSE_HINTS[code],
    refs: [...new Set(refs)].sort(compareText).slice(0, 20),
  };
}

interface BuildHintsInput {
  state: ProjectState;
  versionId: string;
  requirements: readonly RequirementEntry[];
  clauses: readonly RequirementClauseEntry[];
  inquiries: readonly InquiryEntry[];
  findings: readonly { findingId: string }[];
}

function buildHints(input: BuildHintsInput): RequirementContextHint[] {
  const hints = new Map<RequirementHintCode, RequirementContextHint>();
  const push = (hint: RequirementContextHint): void => {
    hints.set(hint.code, hint);
  };

  if (input.requirements.length === 0) {
    push(
      hintOf('no_requirement', 'info', '版本还没有任何需求论证。', [
        `version:${input.versionId}`,
      ]),
    );
  }

  const anchor = versionAnchorRevision(input.state, input.versionId);
  if (anchor !== null) {
    const stale = input.requirements.filter((entry) => entry.projectRevision < anchor);
    if (stale.length > 0) {
      push(
        hintOf(
          'stale_requirement',
          'warning',
          `${stale.length} 条活动论证早于版本最近一次承诺 / 预期变更（r${anchor}），可能已过期。`,
          stale.map((entry) => entry.requirementId),
        ),
      );
    }
  }

  const uncovered = input.clauses.filter(
    (clause) => clause.source === 'alignment' && !clause.covered && !clause.explained,
  );
  if (uncovered.length > 0) {
    push(
      hintOf(
        'uncovered_clause',
        'warning',
        `${uncovered.length} 条对账子句没有覆盖目标，也没有范围决定解释。`,
        uncovered.map((clause) => clause.ref),
      ),
    );
  }

  if (input.inquiries.length > 0) {
    const blocking = input.inquiries.some((inquiry) => inquiry.blocking);
    push(
      hintOf(
        'open_inquiry',
        blocking ? 'warning' : 'info',
        `还有 ${input.inquiries.length} 条未回答问询${blocking ? '（含阻塞问询）' : ''}。`,
        input.inquiries.map((inquiry) => inquiry.id),
      ),
    );
  }

  if (input.findings.length > 0) {
    push(
      hintOf(
        'open_finding',
        'warning',
        `${input.findings.length} 条审查发现仍未处置。`,
        input.findings.map((finding) => finding.findingId),
      ),
    );
  }

  return REQUIREMENT_HINT_CODES.flatMap((code) => {
    const hint = hints.get(code);
    return hint === undefined ? [] : [hint];
  });
}

function draftContractOf(): RequirementDraftContract {
  return {
    schemaVersion: REQUIREMENT_DRAFT_SCHEMA_VERSION,
    command: 'record_requirement',
    kinds: [...REQUIREMENT_KINDS],
    limits: {
      requirements: REQUIREMENT_ENTRY_LIMIT,
      text: REQUIREMENT_TEXT_MAX_LENGTH,
      falsify: REQUIREMENT_FALSIFY_MAX_LENGTH,
      refs: REQUIREMENT_REFS_LIMIT,
      ref: REQUIREMENT_REF_MAX_LENGTH,
      supersedes: REQUIREMENT_SUPERSEDES_LIMIT,
      reason: REQUIREMENT_REASON_MAX_LENGTH,
      intent: REQUIREMENT_INTENT_MAX_LENGTH,
    },
    referenceSource: 'facts[].ref',
    version: 'version：版本 id 或唯一名称。',
    entry:
      'requirements[]：kind 为 problem / evidence / boundary / alternative / assumption；assumption 必须写 falsify；refs 只能引用 facts[].ref。',
    check: 'rdhub requirement propose --from <文件> --dry-run：解析草案、校验引用并预演；不落库。',
    propose: 'rdhub requirement propose --from <文件>：只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
    readBack: 'rdhub requirement <版本>：应用后读回活动论证。',
  };
}

function boundaryOf(): RequirementContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '版本 / 子句 / 目标取自 alignment 投影；事项取版本子树；Q&A 由调用方注入；记忆 / 问询 / 发现 / 范围决定各自复用现有投影。',
    hints:
      '启发式提示：只是注意力，不是结论；不进入门禁，也不改变任何状态。',
    draft:
      '草案只校验结构与引用，并只编译 record_requirement；版本存在性 / 状态 / supersedes 由命令层预演校验。',
    apply:
      'requirement propose 只写提案；批准与应用是独立步骤，应用前不出现任何 requirement.recorded。',
  };
}

/**
 * 构建 requirement-context/v1。
 *
 * 纯函数、只读：同一 state / generatedAt / versionQa / limit 输出完全一致。
 * 版本解析失败（不存在、已删除、重名）直接抛 DomainError，不猜版本。
 */
export function buildRequirementContext(
  state: ProjectState,
  versionRef: string,
  options: BuildRequirementContextOptions,
): RequirementContext {
  const limits = resolveLimits(options.limit);
  const version = resolveVersion(state, versionRef);
  const scope = effectiveScope(state, version.id, { generatedAt: options.generatedAt });
  const revisions = buildFactRevisionIndex(state);

  const versionRecord = state.versions[version.id]!;
  const clauseEntries: RequirementClauseEntry[] =
    scope.latest === null
      ? [
          {
            key: 'delivery',
            ref: 'clause:delivery',
            text: version.description,
            source: 'delivery',
            goalIds: [],
            covered: false,
            explained: false,
            decision: null,
          },
        ]
      : scope.clauses.map((clause) => ({
          key: clause.key,
          ref: `clause:${clause.key}`,
          text: clause.text,
          source: 'alignment' as const,
          goalIds: [...clause.goalIds],
          covered: clause.covered,
          explained: clause.explained,
          decision: clause.decision?.resolution ?? null,
        }));
  const clauses = clauseEntries.slice(0, limits.clauses);

  // 事实索引的各节先取全量，再由统一 limit 截断。
  const goalAll: RequirementFact[] = scope.goals.map((goal) =>
    factOf(
      'goal',
      goal.id,
      goal.name,
      `${goal.kind} · ${goal.status}`,
      sourceRevisionOf(revisions, goal.id),
    ),
  );
  const itemsAll: ItemRecord[] = descendantItemIds(state, version.id)
    .map((id) => state.items[id])
    .filter(
      (item): item is ItemRecord =>
        item !== undefined && item.deletedAt === null && item.status !== 'cancelled',
    )
    .sort((left, right) => compareText(left.id, right.id));
  const itemFactsAll = itemsAll.map((item) =>
    factOf('item', item.id, item.name, item.status, sourceRevisionOf(revisions, item.id)),
  );
  const qaAll = [...(options.versionQa ?? [])]
    .filter((entry) => entry.confirmed && entry.versionId === version.id)
    .sort(
      (left, right) =>
        (left.sortOrder ?? 0) - (right.sortOrder ?? 0) || compareText(left.id, right.id),
    )
    .map((entry) => factOf('qa', entry.id, entry.question, entry.answer));
  const memoryAll = buildProjectMemory(state, {
    generatedAt: options.generatedAt,
    version: version.id,
    status: 'active',
  }).entries.map((entry) =>
    factOf(
      'memory',
      entry.id,
      entry.text,
      entry.kind,
      sourceRevisionOf(revisions, entry.source.id),
    ),
  );
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const inScope = versionInquiryScope(state, version.id);
  const openInquiries = buildInquiries(state, {
    generatedAt: options.generatedAt,
    status: 'open',
    limit: Math.max(1, eventCount + 1),
  }).entries.filter(inScope);
  const inquiryAll = openInquiries.map((entry) =>
    factOf(
      'inquiry',
      entry.id,
      entry.question,
      entry.blocking ? 'blocking' : null,
      entry.askedRevision,
    ),
  );
  const itemIdSet = new Set(descendantItemIds(state, version.id));
  const openFindings = projectFindings(state).filter(
    (finding) =>
      isOpenFindingActionable(finding) &&
      finding.itemId !== null &&
      itemIdSet.has(finding.itemId),
  );
  const findingAll = openFindings.map((finding) =>
    factOf(
      'finding',
      finding.findingId,
      finding.note,
      `${finding.kind} · ${finding.findingStatus}`,
      finding.recordedRevision,
    ),
  );
  const scopeAll = scope.decisions.map((decision) =>
    factOf(
      'scope',
      decision.decisionId,
      `${decision.targetKind}:${decision.targetId}`,
      decision.resolution,
      decision.projectRevision,
    ),
  );

  const facts: RequirementFact[] = [
    factOf(
      'version',
      version.id,
      version.name,
      version.status,
      revisions.byVersionEvent.get(version.id) ?? null,
    ),
    ...clauses.map((clause) =>
      factOf(
        'clause',
        clause.key,
        clause.text.length === 0 ? '（交付为空）' : clause.text,
        clause.source === 'delivery'
          ? 'delivery'
          : clause.covered
            ? 'covered'
            : clause.explained
              ? 'explained'
              : 'uncovered',
        clause.source === 'delivery'
          ? (revisions.byVersionEvent.get(version.id) ?? null)
          : (revisions.byPayload.get(clause.key) ?? null),
      ),
    ),
    ...goalAll.slice(0, limits.goals),
    ...itemFactsAll.slice(0, limits.items),
    ...qaAll.slice(0, limits.qa),
    ...memoryAll.slice(0, limits.memory),
    ...inquiryAll.slice(0, limits.inquiries),
    ...findingAll.slice(0, limits.findings),
    ...scopeAll.slice(0, limits.scopes),
  ];

  const byKind: Record<RequirementFactKind, number> = {
    version: 0,
    clause: 0,
    goal: 0,
    item: 0,
    qa: 0,
    memory: 0,
    inquiry: 0,
    finding: 0,
    scope: 0,
  };
  for (const fact of facts) byKind[fact.kind] += 1;

  const requirementEntries = requirementEntriesOfVersion(state, version.id);
  const activeRequirements = requirementEntries.filter((entry) => entry.status === 'active');
  const requirements = activeRequirements.slice(0, limits.requirements);

  return {
    schemaVersion: REQUIREMENT_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: state.project.revision,
    version: {
      id: versionRecord.id,
      name: versionRecord.name,
      status: versionRecord.status,
      promise: scope.version.delivery,
      expectation: scope.version.expectation,
    },
    clauses,
    requirements,
    facts,
    counts: {
      requirements: entryCounts(requirementEntries),
      facts: { total: facts.length, byKind },
    },
    truncation: {
      clauses: truncationOf(clauseEntries.length, clauses.length, limits.clauses),
      goals: truncationOf(goalAll.length, Math.min(goalAll.length, limits.goals), limits.goals),
      items: truncationOf(
        itemFactsAll.length,
        Math.min(itemFactsAll.length, limits.items),
        limits.items,
      ),
      qa: truncationOf(qaAll.length, Math.min(qaAll.length, limits.qa), limits.qa),
      memory: truncationOf(
        memoryAll.length,
        Math.min(memoryAll.length, limits.memory),
        limits.memory,
      ),
      inquiries: truncationOf(
        inquiryAll.length,
        Math.min(inquiryAll.length, limits.inquiries),
        limits.inquiries,
      ),
      findings: truncationOf(
        findingAll.length,
        Math.min(findingAll.length, limits.findings),
        limits.findings,
      ),
      scopes: truncationOf(scopeAll.length, Math.min(scopeAll.length, limits.scopes), limits.scopes),
      requirements: truncationOf(
        activeRequirements.length,
        requirements.length,
        limits.requirements,
      ),
    },
    hints: buildHints({
      state,
      versionId: version.id,
      requirements: activeRequirements,
      clauses: clauseEntries,
      inquiries: openInquiries,
      findings: openFindings,
    }),
    draft: draftContractOf(),
    boundary: boundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// requirement-draft/v1：结构校验 + 命令映射
// ---------------------------------------------------------------------------

/** 草案里的一条论证：字段与 record_requirement 同名同义。 */
export interface RequirementDraftEntry {
  kind: RequirementKind;
  text: string;
  refs?: string[];
  falsify?: string;
  supersedes?: string[];
  reason?: string;
}

/** 草案信封 + 论证列表；只描述要提交什么，不描述领域规则。 */
export interface RequirementDraft {
  schemaVersion: typeof REQUIREMENT_DRAFT_SCHEMA_VERSION;
  version: string;
  baseRevision: number;
  reason: string;
  intent?: string;
  proposalId?: string;
  planId?: string;
  requirements: RequirementDraftEntry[];
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'version',
  'versionId',
  'baseRevision',
  'reason',
  'intent',
  'proposalId',
  'planId',
  'requirements',
] as const;

const ENTRY_FIELDS = ['kind', 'text', 'refs', 'falsify', 'supersedes', 'reason'] as const;

function draftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertDraftFields(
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

function requiredText(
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

function optionalText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredText(record, key, field, limit);
}

function optionalTextArray(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit: number,
  textLimit: number,
): string[] | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  if (value.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 条：${value.length}`, {
      field,
      count: value.length,
      limit,
    });
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    const text = typeof entry === 'string' ? entry.trim() : '';
    if (text.length === 0 || text.length > textLimit) {
      throw invalid(`${field}[${index}] 去空白后必须是 1–${textLimit} 字：${text.length}`, {
        field,
        index,
        length: text.length,
        limit: textLimit,
      });
    }
    if (seen.has(text)) {
      throw new DomainError('DUPLICATE', `${field} 在草案内重复：${text}`, {
        field,
        index,
        value: text,
      });
    }
    seen.add(text);
    result.push(text);
  }
  return result;
}

function parseDraftEntry(value: unknown, index: number): RequirementDraftEntry {
  const field = `requirements[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, ENTRY_FIELDS, field);
  const kind = record['kind'];
  if (!isRequirementKind(kind)) {
    throw invalid(
      `${field}.kind 非法：${String(kind)}（可选 ${REQUIREMENT_KINDS.join(' / ')}）`,
      { field: `${field}.kind`, kind },
    );
  }
  const text = requiredText(record, 'text', `${field}.text`, REQUIREMENT_TEXT_MAX_LENGTH);
  const refs = optionalTextArray(
    record,
    'refs',
    `${field}.refs`,
    REQUIREMENT_REFS_LIMIT,
    REQUIREMENT_REF_MAX_LENGTH,
  );
  const falsify = optionalText(
    record,
    'falsify',
    `${field}.falsify`,
    REQUIREMENT_FALSIFY_MAX_LENGTH,
  );
  if (kind === 'assumption' && falsify === undefined) {
    throw invalid(`${field}.falsify：assumption 必须给出可证伪条件`, {
      field: `${field}.falsify`,
      kind,
    });
  }
  const supersedes = optionalTextArray(
    record,
    'supersedes',
    `${field}.supersedes`,
    REQUIREMENT_SUPERSEDES_LIMIT,
    REQUIREMENT_REF_MAX_LENGTH,
  );
  const reason = optionalText(
    record,
    'reason',
    `${field}.reason`,
    REQUIREMENT_REASON_MAX_LENGTH,
  );
  return {
    kind,
    text,
    ...(refs === undefined ? {} : { refs }),
    ...(falsify === undefined ? {} : { falsify }),
    ...(supersedes === undefined ? {} : { supersedes }),
    ...(reason === undefined ? {} : { reason }),
  };
}

/**
 * 解析 requirement-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限 / 草案内唯一性校验；
 * baseRevision 与 refs 命中由 buildRequirementProposalCommand 对照当前上下文校验。
 */
export function parseRequirementDraft(value: unknown): RequirementDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== REQUIREMENT_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${REQUIREMENT_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  if (record['version'] !== undefined && record['versionId'] !== undefined) {
    throw invalid('version 与 versionId 只能提供一个', { field: 'version' });
  }
  const versionKey = record['version'] !== undefined ? 'version' : 'versionId';
  const version = requiredText(
    record,
    versionKey,
    'version',
    REQUIREMENT_VERSION_REF_MAX_LENGTH,
  );
  const rawBaseRevision = record['baseRevision'];
  if (
    typeof rawBaseRevision !== 'number' ||
    !Number.isInteger(rawBaseRevision) ||
    rawBaseRevision < 0
  ) {
    throw invalid('baseRevision 必须是非负整数', {
      field: 'baseRevision',
      value: rawBaseRevision,
    });
  }
  const reason = requiredText(record, 'reason', 'reason', REQUIREMENT_PROPOSAL_REASON_LIMIT);
  const intent = optionalText(record, 'intent', 'intent', REQUIREMENT_INTENT_MAX_LENGTH);
  const proposalId = optionalText(
    record,
    'proposalId',
    'proposalId',
    REQUIREMENT_PROPOSAL_ID_LIMIT,
  );
  const planId = optionalText(record, 'planId', 'planId', REQUIREMENT_PROPOSAL_ID_LIMIT);

  const rawRequirements = record['requirements'];
  if (!Array.isArray(rawRequirements)) {
    throw invalid('requirements 必须是数组', { field: 'requirements' });
  }
  if (rawRequirements.length === 0) {
    throw invalid('requirements 不能为空：至少 1 条论证', { field: 'requirements' });
  }
  if (rawRequirements.length > REQUIREMENT_ENTRY_LIMIT) {
    throw invalid(
      `requirements 不能超过 ${REQUIREMENT_ENTRY_LIMIT} 条：${rawRequirements.length}`,
      { field: 'requirements', count: rawRequirements.length, limit: REQUIREMENT_ENTRY_LIMIT },
    );
  }
  const requirements = rawRequirements.map(parseDraftEntry);

  // 同一条论证只写一次：kind + text 完全相同的条目是重复，直接拒绝。
  const seenEntries = new Map<string, number>();
  requirements.forEach((entry, index) => {
    const key = `${entry.kind}\u0000${entry.text}`;
    const first = seenEntries.get(key);
    if (first !== undefined) {
      throw new DomainError(
        'DUPLICATE',
        `requirements[${index}] 与 requirements[${first}] 重复：${entry.kind} + 相同文本`,
        { kind: entry.kind, text: entry.text, index, firstIndex: first },
      );
    }
    seenEntries.set(key, index);
  });

  return {
    schemaVersion: REQUIREMENT_DRAFT_SCHEMA_VERSION,
    version,
    baseRevision: rawBaseRevision,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    requirements,
  };
}

/**
 * 草案 → 命令。
 *
 * 只编译白名单命令 record_requirement；不执行命令，也不检查版本是否存在。
 */
export function requirementDraftCommands(
  versionId: string,
  draft: RequirementDraft,
): Command[] {
  return draft.requirements.map((entry) => ({
    type: 'record_requirement',
    versionId,
    kind: entry.kind,
    text: entry.text,
    ...(entry.refs === undefined ? {} : { refs: entry.refs }),
    ...(entry.falsify === undefined ? {} : { falsify: entry.falsify }),
    ...(entry.supersedes === undefined ? {} : { supersedes: entry.supersedes }),
    ...(entry.reason === undefined ? {} : { reason: entry.reason }),
  }));
}

/** 草案级 finding；code 固定小写，便于 CLI / Agent 稳定判断。 */
export interface RequirementProposalFinding {
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  /** 0 开始的草案条目下标；草案级问题为 null。 */
  entryIndex: number | null;
  /** 相关事实指纹或取代目标；无法定位时为 null。 */
  ref: string | null;
  commandIndex: number | null;
  entityId: string | null;
}

/** 固定 finding code 顺序；同 code 保持产生顺序。 */
export const REQUIREMENT_PROPOSAL_FINDING_CODES = [
  'stale_base',
  'unknown_fact',
  'stale_fact',
] as const;

function requirementFinding(
  code: string,
  severity: RequirementProposalFinding['severity'],
  message: string,
  extra: Partial<
    Pick<RequirementProposalFinding, 'entryIndex' | 'ref' | 'commandIndex' | 'entityId'>
  > = {},
): RequirementProposalFinding {
  return {
    code,
    severity,
    message,
    entryIndex: extra.entryIndex ?? null,
    ref: extra.ref ?? null,
    commandIndex: extra.commandIndex ?? null,
    entityId: extra.entityId ?? null,
  };
}

/** 稳定排序：已知 requirement code 按固定顺序，其余（plan 规则）保持原相对顺序排在后面。 */
export function sortRequirementFindings(
  findings: readonly RequirementProposalFinding[],
): RequirementProposalFinding[] {
  const rank = new Map<string, number>(
    REQUIREMENT_PROPOSAL_FINDING_CODES.map((code, index) => [code, index]),
  );
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort((left, right) => {
      const leftRank = rank.get(left.finding.code) ?? REQUIREMENT_PROPOSAL_FINDING_CODES.length;
      const rightRank = rank.get(right.finding.code) ?? REQUIREMENT_PROPOSAL_FINDING_CODES.length;
      return leftRank - rightRank || left.index - right.index;
    })
    .map((entry) => entry.finding);
}

function planFindingToRequirement(finding: PlanCheckFinding): RequirementProposalFinding {
  return {
    code: finding.code,
    severity: finding.severity,
    message: finding.message,
    entryIndex: null,
    ref: null,
    commandIndex: finding.commandIndex,
    entityId: finding.entityId,
  };
}

export interface BuildRequirementProposalInput {
  /** 草案 JSON；结构见 RequirementDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
  /** 调用方通过 API 读取的版本 Q&A，用于来源事实索引。 */
  versionQa?: readonly BriefVersionQa[];
}

export interface RequirementProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标版本。 */
  versionId: string;
  /** 内嵌的 record_requirement 条数。 */
  requirementCount: number;
  blocking: number;
  warning: number;
  findings: RequirementProposalFinding[];
}

export type BuildRequirementProposalResult =
  | (RequirementProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 requirements 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (RequirementProposalSummary & { ok: false });

/**
 * 把 requirement-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构 / 长度 / 草案内唯一性由 parseRequirementDraft 校验；
 * - baseRevision 过期报 stale_base（blocking），refs 未命中报 unknown_fact（blocking），
 *   ref 仍在但来源 revision 晚于基线报 stale_fact（warning，不阻断）；
 * - 版本存在性、状态、supersedes 有效性由命令层预演校验；
 * - 只记录提案，不批准、不执行内嵌命令。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildRequirementProposalCommand(
  state: ProjectState,
  input: BuildRequirementProposalInput,
  context: CommandContext,
): BuildRequirementProposalResult {
  const draft = parseRequirementDraft(input.draft);
  const version = resolveVersion(state, draft.version);
  const requirementContext = buildRequirementContext(state, version.id, {
    generatedAt: state.project.updatedAt,
    ...(input.versionQa === undefined ? {} : { versionQa: input.versionQa }),
  });
  const commands = requirementDraftCommands(version.id, draft);
  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;

  const findings: RequirementProposalFinding[] = [];
  if (draft.baseRevision !== requirementContext.baseRevision) {
    findings.push(
      requirementFinding(
        'stale_base',
        'blocking',
        `草案基线 revision ${draft.baseRevision} 已过期：当前 revision ${requirementContext.baseRevision}，请重新读取 requirement context`,
        { entityId: version.id },
      ),
    );
  }

  const factByRef = new Map(requirementContext.facts.map((fact) => [fact.ref, fact]));
  draft.requirements.forEach((entry, entryIndex) => {
    for (const ref of entry.refs ?? []) {
      const fact = factByRef.get(ref);
      if (fact === undefined) {
        findings.push(
          requirementFinding(
            'unknown_fact',
            'blocking',
            `requirements[${entryIndex}].refs 未命中来源事实索引：${ref}`,
            { entryIndex, ref },
          ),
        );
        continue;
      }
      if (fact.sourceRevision === null || fact.sourceRevision <= draft.baseRevision) continue;
      const fingerprint = requirementFactFingerprint(fact);
      findings.push(
        requirementFinding(
          'stale_fact',
          'warning',
          `requirements[${entryIndex}].refs 引用的事实自基线后已变化：${fingerprint}（草案基线 r${draft.baseRevision}，来源 r${fact.sourceRevision}）；请重新核对，不自动套用`,
          { entryIndex, ref: fingerprint, entityId: fact.id },
        ),
      );
    }
  });

  const ordered = sortRequirementFindings(findings);
  const blocking = ordered.filter((finding) => finding.severity === 'blocking').length;
  const warning = ordered.length - blocking;
  if (blocking > 0) {
    return {
      ok: false,
      proposalId,
      planId,
      baselineRevision: draft.baseRevision,
      versionId: version.id,
      requirementCount: commands.length,
      blocking,
      warning,
      findings: ordered,
    };
  }

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: draft.baseRevision,
    },
    context,
  );

  const merged = sortRequirementFindings([
    ...ordered,
    ...built.findings.map(planFindingToRequirement),
  ]);
  const mergedBlocking = merged.filter((finding) => finding.severity === 'blocking').length;
  const mergedWarning = merged.length - mergedBlocking;

  if (!built.ok) {
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: version.id,
      requirementCount: commands.length,
      blocking: mergedBlocking,
      warning: mergedWarning,
      findings: merged,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: version.id,
    requirementCount: commands.length,
    blocking: mergedBlocking,
    warning: mergedWarning,
    findings: merged,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
