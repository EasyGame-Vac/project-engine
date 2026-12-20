/**
 * 项目记忆：把已有事实整理成带来源与状态的结论账本（memory/v1）。
 *
 * 不新增存储、不修改任何实体：
 * - 每条结论都有稳定 id（来源类型 + 来源 id + revision）；
 * - 状态只做保守推断：同一方向 / 同一版本预期的历史条目被下一条取代，
 *   其它来源默认 active，不猜测语义取代；
 * - generatedAt 由调用方注入，同一 revision 输出稳定。
 */
import { containingVersionId } from './brief.js';
import { projectDecisions } from './decision.js';
import { DomainError } from './errors.js';
import { listProgressRecords } from './evolution.js';
import { buildInquiries } from './inquiry.js';
import { planMetaOfEvent } from './plan.js';
import { projectProposals } from './proposal.js';
import type {
  ConclusionKind,
  ConclusionScope,
  DomainEvent,
  ProjectState,
  VersionExpectationRecord,
  VersionRecord,
} from './types.js';

/**
 * 记忆协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 */
export const MEMORY_SCHEMA_VERSION = 'memory/v1' as const;

/** 结论状态：active 为当前有效，superseded 为被后续结论取代，retracted 为被显式撤回。 */
export type MemoryStatus = 'active' | 'superseded' | 'retracted';

/** 结论作用范围；与显式结论命令使用同一套范围值。 */
export type MemoryScope = ConclusionScope;

/** 固定来源；顺序即同一时间下的稳定排序顺序。 */
export type MemoryKind =
  | 'project_direction'
  | 'version_expectation'
  | 'work_verdict'
  | 'progress_decision'
  | 'progress_cognition'
  | 'proposal_intent'
  | 'proposal_rejection'
  | 'goal_removal'
  | 'inquiry_answer'
  | 'decision_record'
  | 'conclusion';

/** 来源元信息：类型、来源 id、来源自身 revision 与事实时间。 */
export interface MemorySource {
  /** 来源类型；与 kind 一致，保证 id 可直接由「类型 + id + revision」派生。 */
  type: MemoryKind;
  /** 来源实体 / 记录的稳定 id（预期记录、推进记录、提案、变更集、目标…）。 */
  id: string;
  /**
   * 来源自身的修订序号：
   * - 方向 / 预期：历史条目从 1 开始，当前值为 history.length + 1；
   * - 问询回答：回答事件的项目 revision；
   * - 决策记录：该决定最近一条事件（记录或裁决）的项目 revision；
   * - 其它来源：事实落库时的项目 revision；旧数据缺事件时为 0。
   */
  revision: number;
  /** 事实时间；无法确定时为 null。 */
  time: string | null;
}

/** 一条结论；字段固定，便于 CLI / Web / JSON 使用同一口径。 */
export interface MemoryEntry {
  /** 稳定 id：派生条目为 `${source.type}:${source.id}:${source.revision}`；显式结论为 conclusionId。 */
  id: string;
  kind: MemoryKind;
  text: string;
  status: MemoryStatus;
  /** 作用范围；旧结论事件缺失时为 null，不猜测。 */
  scope: MemoryScope | null;
  source: MemorySource;
  /** 被哪条结论取代；active / retracted 条目为 null。 */
  supersededBy: string | null;
  /** 结论的语义类型；问询回答 / 决策记录固定为 decision，其它派生条目或旧事件缺失时为 null。 */
  conclusionKind: ConclusionKind | null;
  /** 结论指向的实体 id；project 范围或旧事件缺失时为 null。 */
  scopeId: string | null;
  /** 显式结论声明的取代目标；旧事件缺失时为 null（新事件无取代时为 []）。 */
  supersedes: string[] | null;
  /** 记录原因；旧事件缺失时为 null。 */
  reason: string | null;
  /** 撤回原因；未撤回或旧事件缺失时为 null。 */
  retractedReason: string | null;
}

export interface MemoryCounts {
  total: number;
  active: number;
  superseded: number;
  retracted: number;
}

/** 本次查询实际生效的过滤条件。 */
export interface MemoryFilter {
  /** 版本范围；null 表示全部。 */
  versionId: string | null;
  /** 字面查询；null 表示不过滤。 */
  query: string | null;
  status: MemoryStatus | 'all';
  /** 条目上限；null 表示不限。 */
  limit: number | null;
}

/** 项目记忆：只读结论账本。 */
export interface ProjectMemory {
  schemaVersion: typeof MEMORY_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  filter: MemoryFilter;
  /** 当前过滤下、截断前的统计。 */
  counts: MemoryCounts;
  /** 过滤、固定排序并截断后的结论。 */
  entries: MemoryEntry[];
  /** entries 是否被 limit 截断。 */
  truncated: boolean;
}

export interface BuildProjectMemoryOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 只保留该版本范围（id 或唯一名称）：该版本的结论 + 项目级结论。 */
  version?: string;
  /** 字面查询：大小写不敏感的子串，匹配结论文本、类型与来源。 */
  query?: string;
  /** 状态过滤；默认 active。 */
  status?: MemoryStatus | 'all';
  /** 条目上限；必须是正整数。 */
  limit?: number;
}

/** 内部候选：结论 + 用于 --version 过滤的版本归属。 */
interface MemoryCandidate {
  entry: MemoryEntry;
  versionId: string | null;
}

/** 固定语义顺序：方向 / 预期最通用，其次回合、推进、提案、目标移除、问询回答、决策记录、显式结论。 */
const KIND_RANK: Record<MemoryKind, number> = {
  project_direction: 0,
  version_expectation: 1,
  work_verdict: 2,
  progress_decision: 3,
  progress_cognition: 4,
  proposal_intent: 5,
  proposal_rejection: 6,
  goal_removal: 7,
  inquiry_answer: 8,
  decision_record: 9,
  conclusion: 10,
};

/** 版本解析：先按 id，再按唯一名称；不存在 / 重名都 fail fast。 */
function resolveVersion(state: ProjectState, target: string): VersionRecord {
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, { target, deleted: true });
  }

  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DomainError(
      'DUPLICATE',
      `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`,
      {
        target,
        candidates: matches.map((version) => ({ id: version.id, name: version.name })),
      },
    );
  }
  throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
}

/** 兼容旧快照：集合缺失视为「尚未设置」；类型不对是配置错误，必须抛出。 */
function expectationsOf(state: ProjectState): VersionExpectationRecord[] {
  const value = (state as Partial<ProjectState>).expectations;
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new DomainError('INVALID_ARGUMENT', '记忆数据格式错误：expectations 不是数组', {
      field: 'expectations',
    });
  }
  return value;
}

function sourceOf(
  type: MemoryKind,
  id: string,
  revision: number,
  time: string | null,
): MemorySource {
  return { type, id, revision, time };
}

function entryOf(
  kind: MemoryKind,
  text: string,
  scope: MemoryScope | null,
  source: MemorySource,
): MemoryEntry {
  return {
    id: `${source.type}:${source.id}:${source.revision}`,
    kind,
    text,
    status: 'active',
    scope,
    source,
    supersededBy: null,
    conclusionKind: null,
    scopeId: null,
    supersedes: null,
    reason: null,
    retractedReason: null,
  };
}

/**
 * 方向 / 预期的历史链：同一记录的历史条目被下一条取代，当前值永远 active。
 * revision 使用记录自身的修订序号（历史 1..n，当前 n+1），不依赖项目 revision。
 */
function expectationCandidates(
  record: VersionExpectationRecord,
  kind: 'project_direction' | 'version_expectation',
  scope: 'project' | 'version',
  versionId: string | null,
): MemoryCandidate[] {
  const history = Array.isArray(record.history) ? record.history : [];
  const facts = [
    ...history.map((item, index) => ({
      text: item.text,
      time: item.changedAt,
      revision: index + 1,
    })),
    { text: record.current, time: record.updatedAt, revision: history.length + 1 },
  ];
  const entries = facts.map((fact) =>
    entryOf(
      kind,
      fact.text,
      scope,
      sourceOf(kind, record.id, fact.revision, fact.time),
    ),
  );
  for (let index = 0; index < entries.length - 1; index += 1) {
    const current = entries[index]!;
    current.status = 'superseded';
    current.supersededBy = entries[index + 1]!.id;
  }
  return entries.map((entry) => ({ entry, versionId }));
}

/** 事件中第一次出现的目标 revision；旧数据缺事件时返回 0。 */
function eventRevision(
  state: ProjectState,
  type: DomainEvent['type'],
  match: (event: DomainEvent) => boolean,
): number {
  const events = Array.isArray(state.events) ? state.events : [];
  for (const event of events) {
    if (event.type === type && match(event)) return event.projectRevision;
  }
  return 0;
}

/** 解析 work:<itemId>:<revision>；畸形 id 返回 null，绝不猜一个回合。 */
function parseWorkPlanId(planId: string): { itemId: string; revision: number } | null {
  if (!planId.startsWith('work:')) return null;
  const rest = planId.slice('work:'.length);
  const at = rest.lastIndexOf(':');
  if (at <= 0) return null;
  const itemId = rest.slice(0, at);
  const revisionText = rest.slice(at + 1);
  if (!/^\d+$/.test(revisionText)) return null;
  const revision = Number(revisionText);
  if (!Number.isSafeInteger(revision)) return null;
  return { itemId, revision };
}

/** 工作回合裁决：按 work 变更集聚合事件，取变更集 reason 作为裁决结论。 */
function workRoundCandidates(state: ProjectState): MemoryCandidate[] {
  const groups = new Map<
    string,
    { itemId: string; revision: number; reason: string | null; time: string | null }
  >();
  const events = Array.isArray(state.events) ? state.events : [];
  for (const event of events) {
    if (event.projectId !== state.project.id) continue;
    const meta = planMetaOfEvent(event);
    if (meta === null) continue;
    const parsed = parseWorkPlanId(meta.id);
    if (parsed === null) continue;
    const existing = groups.get(meta.id);
    if (existing === undefined) {
      groups.set(meta.id, {
        itemId: parsed.itemId,
        revision: parsed.revision,
        reason: meta.reason,
        time: event.occurredAt,
      });
      continue;
    }
    if (existing.reason === null && meta.reason !== null) existing.reason = meta.reason;
    if (existing.time === null || event.occurredAt < existing.time) {
      existing.time = event.occurredAt;
    }
  }

  const out: MemoryCandidate[] = [];
  for (const [planId, group] of groups) {
    const reason = group.reason?.trim() ?? '';
    if (reason.length === 0) continue;
    const versionId =
      state.items[group.itemId] === undefined
        ? null
        : containingVersionId(state, group.itemId);
    out.push({
      entry: entryOf(
        'work_verdict',
        reason,
        'item',
        sourceOf('work_verdict', planId, group.revision, group.time),
      ),
      versionId,
    });
  }
  return out;
}

/** 推进记录：decisions / cognition 各自成为一条结论，保留原文，不拆句。 */
function progressCandidates(state: ProjectState): MemoryCandidate[] {
  const out: MemoryCandidate[] = [];
  for (const record of listProgressRecords(state)) {
    const versionId =
      state.items[record.nodeId] === undefined
        ? null
        : containingVersionId(state, record.nodeId);
    const revision = eventRevision(
      state,
      'progress_record.added',
      (event) => event.payload['recordId'] === record.id,
    );
    const decisions = record.decisions.trim();
    if (decisions.length > 0) {
      out.push({
        entry: entryOf(
          'progress_decision',
          decisions,
          'item',
          sourceOf('progress_decision', record.id, revision, record.createdAt),
        ),
        versionId,
      });
    }
    const cognition = record.cognition.trim();
    if (cognition.length > 0) {
      out.push({
        entry: entryOf(
          'progress_cognition',
          cognition,
          'item',
          sourceOf('progress_cognition', record.id, revision, record.createdAt),
        ),
        versionId,
      });
    }
  }
  return out;
}

/** 提案：intent 与驳回原因各自成为一条结论；提案是项目级事实。 */
function proposalCandidates(state: ProjectState): MemoryCandidate[] {
  const out: MemoryCandidate[] = [];
  for (const proposal of projectProposals(state)) {
    const intent = proposal.intent?.trim() ?? '';
    if (intent.length > 0) {
      out.push({
        entry: entryOf(
          'proposal_intent',
          intent,
          'project',
          sourceOf('proposal_intent', proposal.proposalId, proposal.projectRevision, proposal.proposedAt),
        ),
        versionId: null,
      });
    }
    const resolution = proposal.resolution;
    if (resolution?.decision === 'reject') {
      const reason = resolution.reason?.trim() ?? '';
      if (reason.length > 0) {
        out.push({
          entry: entryOf(
            'proposal_rejection',
            reason,
            'project',
            sourceOf(
              'proposal_rejection',
              proposal.proposalId,
              resolution.projectRevision,
              resolution.resolvedAt,
            ),
          ),
          versionId: null,
        });
      }
    }
  }
  return out;
}

/** 目标移除：removalReason 是目标退出历史时留下的明确结论。 */
function goalRemovalCandidates(state: ProjectState): MemoryCandidate[] {
  const out: MemoryCandidate[] = [];
  const goals = state.goals ?? {};
  for (const goal of Object.values(goals)) {
    const reason = goal.removalReason?.trim() ?? '';
    if (reason.length === 0) continue;
    out.push({
      entry: entryOf(
        'goal_removal',
        reason,
        'goal',
        sourceOf(
          'goal_removal',
          goal.id,
          eventRevision(state, 'goal.deleted', (event) => event.nodeId === goal.id),
          goal.updatedAt,
        ),
      ),
      versionId: goal.scope === 'version' ? goal.versionId : null,
    });
  }
  return out;
}

/** 范围实体所属版本；project / system / 无法确定时返回 null，不猜测。 */
function scopeVersionId(
  state: ProjectState,
  scope: MemoryScope | null,
  scopeId: string | null,
): string | null {
  if (scopeId === null) return null;
  if (scope === 'version') return scopeId;
  if (scope === 'goal') {
    const goal = state.goals?.[scopeId];
    return goal !== undefined && goal.scope === 'version' ? goal.versionId : null;
  }
  if (scope === 'item') {
    return state.items[scopeId] === undefined
      ? null
      : containingVersionId(state, scopeId);
  }
  return null;
}

/**
 * 已回答问询：每条有效回答派生为一条 decision 结论。
 *
 * 文本原样拼接选项标签与回答正文，不做改写；未回答的问询没有回答事实，不进入记忆。
 * 来源 revision 是回答事件的项目 revision，因此 id 稳定为 inquiry_answer:<问询>:<回答 revision>。
 */
function inquiryAnswerCandidates(state: ProjectState): MemoryCandidate[] {
  const out: MemoryCandidate[] = [];
  // 每条问询至少一条 recorded 事件，因此事件数 + 1 足够枚举全部问询而不截断。
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const answered = buildInquiries(state, {
    status: 'answered',
    limit: eventCount + 1,
  });
  for (const inquiry of answered.entries) {
    const answer = inquiry.answer;
    if (answer === null) continue;
    const text = [answer.optionLabel, answer.text]
      .filter((part): part is string => part !== null && part.length > 0)
      .join(' ');
    if (text.length === 0) continue;
    const entry = entryOf(
      'inquiry_answer',
      text,
      inquiry.scope,
      sourceOf('inquiry_answer', inquiry.id, answer.answeredRevision, answer.answeredAt),
    );
    entry.conclusionKind = 'decision';
    entry.scopeId = inquiry.scopeId;
    entry.reason = answer.reason;
    out.push({
      entry,
      versionId: scopeVersionId(state, inquiry.scope, inquiry.scopeId),
    });
  }
  return out;
}

/**
 * 决策记录：每条决定派生为一个条目，文本按原文拼接标题 / 问题 / 裁决选项。
 *
 * 来源 id 使用 decisionId，因此同一条决定在记录与裁决后仍然只有一个条目；
 * revision / time 取该决定最近一条事件（记录或裁决），不另算 revision。
 * 新决定声明的 supersedes 直接指向旧决定的条目，交给统一状态推导。
 */
function decisionCandidates(state: ProjectState): MemoryCandidate[] {
  const out: MemoryCandidate[] = [];
  const decisions = projectDecisions(state);
  const byDecisionId = new Map<string, MemoryEntry>();

  for (const decision of decisions) {
    const resolution = decision.resolution;
    const text = [decision.title, decision.question, resolution?.optionLabel ?? null]
      .filter((part): part is string => part !== null && part.length > 0)
      .join(' ');
    const entry = entryOf(
      'decision_record',
      text,
      'project',
      sourceOf(
        'decision_record',
        decision.decisionId,
        resolution?.projectRevision ?? decision.projectRevision,
        resolution?.resolvedAt ?? decision.recordedAt,
      ),
    );
    entry.conclusionKind = 'decision';
    entry.reason = resolution?.reason ?? null;
    byDecisionId.set(decision.decisionId, entry);
    out.push({ entry, versionId: null });
  }

  for (const decision of decisions) {
    const entry = byDecisionId.get(decision.decisionId);
    if (entry === undefined) continue;
    for (const target of decision.supersedes) {
      const superseded = byDecisionId.get(target);
      if (superseded !== undefined) superseded.supersededBy = entry.id;
    }
  }
  return out;
}

const CONCLUSION_KINDS: readonly ConclusionKind[] = ['decision', 'note', 'assumption'];
const CONCLUSION_SCOPES: readonly MemoryScope[] = ['project', 'version', 'goal', 'item', 'system'];

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function conclusionKindOf(value: unknown): ConclusionKind | null {
  return CONCLUSION_KINDS.includes(value as ConclusionKind) ? (value as ConclusionKind) : null;
}

function conclusionScopeOf(value: unknown): MemoryScope | null {
  return CONCLUSION_SCOPES.includes(value as MemoryScope) ? (value as MemoryScope) : null;
}

/** 显式结论事件投影：字段缺失保持 null，不伪造 kind / scope / 原因。 */
interface ExplicitConclusion {
  id: string;
  kind: ConclusionKind | null;
  text: string;
  scope: MemoryScope | null;
  scopeId: string | null;
  supersedes: string[] | null;
  reason: string | null;
  retracted: boolean;
  retractedReason: string | null;
  source: MemorySource;
}

/**
 * 只解析同一项目事件流里的显式结论。
 * 结论 id 是字符串引用：跨项目事件一律不参与，避免 id 混用。
 */
function explicitConclusions(state: ProjectState): ExplicitConclusion[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const byId = new Map<string, ExplicitConclusion>();

  for (const event of events) {
    if (event.projectId !== state.project.id) continue;
    if (event.type !== 'conclusion.recorded') continue;
    const payload = event.payload ?? {};
    const id = stringOrNull(payload['conclusionId']);
    if (id === null || id.length === 0) continue;
    // 同一 id 只认第一次记录：重复事件不改变来源 revision / 时间。
    if (byId.has(id)) continue;
    const rawSupersedes = payload['supersedes'];
    const supersedes = Array.isArray(rawSupersedes)
      ? rawSupersedes.filter((value): value is string => typeof value === 'string')
      : null;
    byId.set(id, {
      id,
      kind: conclusionKindOf(payload['kind']),
      text: stringOrNull(payload['text']) ?? '',
      scope: conclusionScopeOf(payload['scope']),
      scopeId: stringOrNull(payload['scopeId']),
      supersedes,
      reason: stringOrNull(payload['reason']),
      retracted: false,
      retractedReason: null,
      source: sourceOf('conclusion', id, event.projectRevision, event.occurredAt),
    });
  }

  // 撤回单独一遍：事件顺序不影响已记录结论的最终撤回状态。
  for (const event of events) {
    if (event.projectId !== state.project.id) continue;
    if (event.type !== 'conclusion.retracted') continue;
    const payload = event.payload ?? {};
    const id = stringOrNull(payload['conclusionId']);
    if (id === null) continue;
    const target = byId.get(id);
    if (target === undefined) continue;
    target.retracted = true;
    target.retractedReason = stringOrNull(payload['reason']);
  }

  return [...byId.values()];
}

/** 显式结论的版本归属：无法确定时按项目级处理。 */
function conclusionVersionId(state: ProjectState, conclusion: ExplicitConclusion): string | null {
  return scopeVersionId(state, conclusion.scope, conclusion.scopeId);
}

function explicitEntry(conclusion: ExplicitConclusion): MemoryEntry {
  return {
    ...entryOf('conclusion', conclusion.text, conclusion.scope, conclusion.source),
    id: conclusion.id,
    conclusionKind: conclusion.kind,
    scopeId: conclusion.scopeId,
    supersedes: conclusion.supersedes,
    reason: conclusion.reason,
    retractedReason: conclusion.retractedReason,
  };
}

/**
 * 统一推导状态：派生链与显式 supersedes 边进入同一张有向图。
 * 显式条目可以取代派生条目；派生条目携带的边也能反过来取代显式条目。
 */
function applyMemoryStatuses(
  candidates: MemoryCandidate[],
  explicit: readonly ExplicitConclusion[],
): void {
  const byId = new Map<string, MemoryEntry>();
  for (const candidate of candidates) byId.set(candidate.entry.id, candidate.entry);

  const incoming = new Map<string, Set<string>>();
  const addEdge = (source: string, target: string): void => {
    if (!byId.has(target)) return;
    const sources = incoming.get(target) ?? new Set<string>();
    sources.add(source);
    incoming.set(target, sources);
  };

  // 派生链本身的取代边（例如版本预期的历史 → 当前）。
  for (const candidate of candidates) {
    if (candidate.entry.supersededBy !== null) {
      addEdge(candidate.entry.supersededBy, candidate.entry.id);
    }
  }
  // 显式结论声明的取代边。
  for (const conclusion of explicit) {
    for (const target of conclusion.supersedes ?? []) addEdge(conclusion.id, target);
  }

  for (const conclusion of explicit) {
    const entry = byId.get(conclusion.id);
    if (entry === undefined) continue;
    if (conclusion.retracted) {
      entry.status = 'retracted';
      entry.supersededBy = null;
      continue;
    }
    const sources = incoming.get(conclusion.id);
    if (sources !== undefined && sources.size > 0) {
      entry.status = 'superseded';
      entry.supersededBy = [...sources].sort()[0]!;
    }
  }

  for (const candidate of candidates) {
    if (candidate.entry.kind === 'conclusion') continue;
    const sources = incoming.get(candidate.entry.id);
    if (sources === undefined || sources.size === 0) continue;
    candidate.entry.status = 'superseded';
    candidate.entry.supersededBy = [...sources].sort()[0]!;
  }
}

/** 全部记忆条目（未过滤、未排序）；命令层用它解析 supersedes / 撤回引用。 */
export function projectMemoryEntries(state: ProjectState): MemoryEntry[] {
  return memoryCandidates(state).map((candidate) => candidate.entry);
}

function memoryCandidates(state: ProjectState): MemoryCandidate[] {
  const candidates: MemoryCandidate[] = [];
  for (const record of expectationsOf(state)) {
    if (record.ownerType === 'project' && record.ownerId === state.project.id) {
      candidates.push(...expectationCandidates(record, 'project_direction', 'project', null));
    } else if (record.ownerType === 'version') {
      candidates.push(
        ...expectationCandidates(record, 'version_expectation', 'version', record.ownerId),
      );
    }
  }
  candidates.push(...workRoundCandidates(state));
  candidates.push(...progressCandidates(state));
  candidates.push(...proposalCandidates(state));
  candidates.push(...goalRemovalCandidates(state));
  candidates.push(...inquiryAnswerCandidates(state));
  candidates.push(...decisionCandidates(state));

  const explicit = explicitConclusions(state);
  for (const conclusion of explicit) {
    candidates.push({
      entry: explicitEntry(conclusion),
      versionId: conclusionVersionId(state, conclusion),
    });
  }
  applyMemoryStatuses(candidates, explicit);
  return candidates;
}

/** --version 口径：项目级结论始终适用；其余必须属于目标版本。 */
function inVersionScope(candidate: MemoryCandidate, versionId: string | null): boolean {
  if (versionId === null) return true;
  if (candidate.entry.scope === 'project') return true;
  return candidate.versionId === versionId;
}

/** 字面查询：只做大小写不敏感的子串匹配，不解释语义。 */
function matchesQuery(entry: MemoryEntry, query: string): boolean {
  const needle = query.toLowerCase();
  const haystack = [
    entry.text,
    entry.kind,
    entry.source.type,
    entry.source.id,
    entry.scope,
  ]
    .join('\n')
    .toLowerCase();
  return haystack.includes(needle);
}

/** 固定排序：语义类别 → 时间倒序 → 来源 id → 来源 revision → 稳定 id。 */
function compareMemoryEntries(left: MemoryEntry, right: MemoryEntry): number {
  const rank = KIND_RANK[left.kind] - KIND_RANK[right.kind];
  if (rank !== 0) return rank;

  const leftTime = left.source.time ?? '';
  const rightTime = right.source.time ?? '';
  if (leftTime !== rightTime) return rightTime.localeCompare(leftTime);

  const bySourceId = left.source.id.localeCompare(right.source.id);
  if (bySourceId !== 0) return bySourceId;

  if (left.source.revision !== right.source.revision) {
    return right.source.revision - left.source.revision;
  }
  return left.id.localeCompare(right.id);
}

/**
 * 生成项目记忆。
 *
 * 纯函数、只读：
 * - 来源固定：项目方向、版本预期、推进记录 decisions / cognition、提案 intent / 驳回原因、
 *   工作回合裁决 reason、目标 removalReason、已回答问询、决策记录、显式结论事件；
 * - 方向 / 预期的历史链与显式 supersedes 在统一图上推导状态，不猜测其它语义取代；
 * - 所有列表固定排序，不写回 state、不产生事件、不改 revision。
 */
export function buildProjectMemory(
  state: ProjectState,
  options: BuildProjectMemoryOptions,
): ProjectMemory {
  const status = options.status ?? 'active';
  if (
    status !== 'active' &&
    status !== 'superseded' &&
    status !== 'retracted' &&
    status !== 'all'
  ) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `status 必须是 active|superseded|retracted|all：${String(status)}`,
      { status },
    );
  }
  const limit = options.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new DomainError('INVALID_ARGUMENT', `limit 必须是正整数：${limit}`, { limit });
  }
  const version =
    options.version === undefined ? null : resolveVersion(state, options.version);
  const query = options.query?.trim() ?? '';

  const candidates: MemoryCandidate[] = memoryCandidates(state);
  const scoped = candidates.filter((candidate) =>
    inVersionScope(candidate, version?.id ?? null),
  );
  const queried =
    query.length === 0
      ? scoped
      : scoped.filter((candidate) => matchesQuery(candidate.entry, query));
  const matched = queried
    .filter((candidate) => status === 'all' || candidate.entry.status === status)
    .map((candidate) => candidate.entry)
    .sort(compareMemoryEntries);

  const counts: MemoryCounts = {
    total: matched.length,
    active: matched.filter((entry) => entry.status === 'active').length,
    superseded: matched.filter((entry) => entry.status === 'superseded').length,
    retracted: matched.filter((entry) => entry.status === 'retracted').length,
  };
  const entries = limit === undefined ? matched : matched.slice(0, limit);

  return {
    schemaVersion: MEMORY_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    filter: {
      versionId: version?.id ?? null,
      query: query.length === 0 ? null : query,
      status,
      limit: limit ?? null,
    },
    counts,
    entries,
    truncated: entries.length < matched.length,
  };
}
