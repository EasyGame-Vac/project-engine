/**
 * 反证记录协议 challenge/v1：把「对一条验收条件的反证尝试」变成可写、可读的事实。
 *
 * 原则：
 * - 挑战只来自 challenge.recorded 事件；挑战 id 即事件 id，不建实体表；
 * - 记录挑战只追加事件，不改事项状态、验收条件、证据或进度；
 * - method / outcome 是固定枚举；attempt 必填并进入投影；
 * - 按验收条件给出覆盖状态、计数与固定排序；unknown 不算通过；
 * - 反证投影本身不做门禁；未解决的 refuted 由 reconcile/v1 作为 blocking 偏差消费，
 *   人可以 ack 留下接受理由，新的 survived 会让偏差消失；
 * - 坏 payload 跳过，不伪造默认值。
 */
import { projectChecks, projectWitnesses } from './checks.js';
import type { CriterionCheck, CriterionWitness } from './checks.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import type {
  ActorType,
  Criterion,
  DomainEvent,
  LifecycleStatus,
  ProjectState,
} from './types.js';

/** 反证投影的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const CHALLENGE_SCHEMA_VERSION = 'challenge/v1' as const;

/** challenge.recorded 事件类型；与 DomainEventType 保持一致。 */
export const CHALLENGE_RECORDED_EVENT_TYPE = 'challenge.recorded' as const;

/** 合法的反证方法；顺序即界面展示顺序。 */
export const CHALLENGE_METHODS = [
  'counterexample',
  'test',
  'inspection',
  'question',
] as const;

export type ChallengeMethod = (typeof CHALLENGE_METHODS)[number];

/** 合法的反证结论；顺序即界面展示顺序。unknown 不算通过。 */
export const CHALLENGE_OUTCOMES = ['refuted', 'survived', 'unknown'] as const;

export type ChallengeOutcome = (typeof CHALLENGE_OUTCOMES)[number];

/** 尝试描述去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const CHALLENGE_ATTEMPT_MAX_LENGTH = 2000;

/** 记录原因去空白后的长度上限；命令层与 schema 校验共用同一口径。 */
export const CHALLENGE_REASON_MAX_LENGTH = 2000;

/** 单次挑战最多引用的证据数；命令层与 schema 校验共用同一口径。 */
export const CHALLENGE_EVIDENCE_LIMIT = 20;

/** method 是否是枚举值；用于命令层与投影统一收口。 */
export function isChallengeMethod(value: unknown): value is ChallengeMethod {
  return (
    typeof value === 'string' && (CHALLENGE_METHODS as readonly string[]).includes(value)
  );
}

/** outcome 是否是枚举值；用于命令层与投影统一收口。 */
export function isChallengeOutcome(value: unknown): value is ChallengeOutcome {
  return (
    typeof value === 'string' && (CHALLENGE_OUTCOMES as readonly string[]).includes(value)
  );
}

/** 一条反证尝试事实：事件 payload + 事件元信息。 */
export interface ChallengeRecord {
  /** 挑战 id 即事件 id，不建实体表。 */
  challengeId: string;
  itemId: string;
  criterionId: string;
  method: ChallengeMethod;
  outcome: ChallengeOutcome;
  attempt: string;
  reason: string;
  evidenceIds: string[];
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

/** 按固定 outcome 的计数。 */
export interface ChallengeOutcomeCounts {
  refuted: number;
  survived: number;
  unknown: number;
}

/** 验收条件的覆盖状态：未挑战 / 最新一次挑战结论。 */
export type ChallengeCriterionStatus = 'unrecorded' | ChallengeOutcome;

/** 一条验收条件的覆盖状态、最新结论与全部历史。 */
export interface ChallengeCriterionCoverage {
  criterionId: string;
  /** 当前条件描述；条件已不存在时为 null。 */
  description: string | null;
  /** 当前是否必需；条件已不存在时为 null。 */
  required: boolean | null;
  /** 最新一次挑战的 outcome；没有挑战为 unrecorded，unknown 不算通过。 */
  status: ChallengeCriterionStatus;
  latest: ChallengeRecord | null;
  /** 全部历史，旧 → 新（revision / 事件顺序）。 */
  history: ChallengeRecord[];
  /** 该条件全部尝试按 outcome 计数，保留历史不回退。 */
  counts: ChallengeOutcomeCounts;
}

/**
 * 挑战提示码的固定顺序；输出始终按此排序。
 *
 * - no_challenge：该条件还没有任何挑战记录；
 * - challenge_refuted：最新一次挑战结论为 refuted；
 * - challenge_unknown：最新一次挑战结论为 unknown（未知不算通过）；
 * - challenge_stale：最新挑战之后又有改动或审查，结论可能已过期。
 *
 * 提示是启发式的，不是审查结论，也不进入任何门禁。
 */
export const CHALLENGE_HINT_CODES = [
  'no_challenge',
  'challenge_refuted',
  'challenge_unknown',
  'challenge_stale',
] as const;

export type ChallengeHintCode = (typeof CHALLENGE_HINT_CODES)[number];

/**
 * 按条件的挑战摘要：覆盖状态、计数、陈旧判定与固定提示。
 *
 * 只读派生数据：heuristic 恒为 true，只是注意力，不改变事项状态或门禁。
 */
export interface ChallengeCriterionSummary {
  criterionId: string;
  description: string | null;
  required: boolean | null;
  status: ChallengeCriterionStatus;
  latest: ChallengeRecord | null;
  /** 该条件全部尝试按 outcome 计数，保留历史不回退。 */
  counts: ChallengeOutcomeCounts;
  /** 最新一次挑战的事件 revision；没有挑战为 null。 */
  latestChallengeRevision: number | null;
  /** 最近改动 revision；调用方未提供或不可知时为 null。 */
  latestChangeRevision: number | null;
  /** 最近审查事件 revision；调用方未提供或不可知时为 null。 */
  latestReviewRevision: number | null;
  /** 最近改动或最近审查晚于最新挑战。 */
  stale: boolean;
  /** 固定顺序的提示码；没有挑战时只有 no_challenge。 */
  hints: ChallengeHintCode[];
  /** 恒为 true：启发式提示，不是审查结论。 */
  heuristic: true;
}

/** 兼容别名：按条件的挑战摘要。 */
export type ChallengeSummary = ChallengeCriterionSummary;

export interface ChallengeSummaryInput {
  coverage: ChallengeCriterionCoverage;
  latestChangeRevision?: number | null;
  latestReviewRevision?: number | null;
}

/**
 * 由条件覆盖状态与最近改动 / 审查 revision 派生挑战摘要。
 *
 * 陈旧只看 revision：最近改动或最近审查严格晚于最新挑战即视为陈旧；
 * 缺数据时保持 null，绝不猜测先后。提示码始终按 CHALLENGE_HINT_CODES 固定排序。
 */
export function challengeSummaryOf(input: ChallengeSummaryInput): ChallengeCriterionSummary {
  const { coverage } = input;
  const latestChangeRevision = input.latestChangeRevision ?? null;
  const latestReviewRevision = input.latestReviewRevision ?? null;
  const latestChallengeRevision = coverage.latest?.projectRevision ?? null;
  const stale =
    latestChallengeRevision !== null &&
    ((latestChangeRevision !== null && latestChangeRevision > latestChallengeRevision) ||
      (latestReviewRevision !== null && latestReviewRevision > latestChallengeRevision));

  const hints: ChallengeHintCode[] = [];
  if (coverage.status === 'unrecorded') hints.push('no_challenge');
  else if (coverage.status === 'refuted') hints.push('challenge_refuted');
  else if (coverage.status === 'unknown') hints.push('challenge_unknown');
  if (stale) hints.push('challenge_stale');
  hints.sort(
    (left, right) => CHALLENGE_HINT_CODES.indexOf(left) - CHALLENGE_HINT_CODES.indexOf(right),
  );

  return {
    criterionId: coverage.criterionId,
    description: coverage.description,
    required: coverage.required,
    status: coverage.status,
    latest: coverage.latest,
    counts: { ...coverage.counts },
    latestChallengeRevision,
    latestChangeRevision,
    latestReviewRevision,
    stale,
    hints,
    heuristic: true,
  };
}

/**
 * 按条件 id 从 challenge/v1 投影取挑战摘要；条件不在事项当前条件里时也按历史给出摘要。
 * 调用方传入最近改动与最近审查的事件 revision，未知时传 null。
 */
export function challengeSummaryFor(
  projection: ChallengeProjection,
  criterionId: string,
  latestChangeRevision: number | null = null,
  latestReviewRevision: number | null = null,
): ChallengeCriterionSummary {
  const coverage = projection.criteria.find((entry) => entry.criterionId === criterionId) ?? {
    criterionId,
    description: null,
    required: null,
    status: 'unrecorded' as const,
    latest: null,
    history: [],
    counts: { refuted: 0, survived: 0, unknown: 0 },
  };
  return challengeSummaryOf({ coverage, latestChangeRevision, latestReviewRevision });
}

/**
 * 该条件是否存在未解决的反证：最后一次 survived 之后仍有 refuted。
 *
 * 口径：按历史顺序扫描，refuted 置为未解决，survived 清除，unknown 不改变状态。
 * 因此「refuted → unknown」仍未解决，「refuted → survived」才算解决；
 * 只看最新一次 outcome 会把 unknown 误当成已解决。
 */
export function challengeRefutedUnresolved(
  coverage: ChallengeCriterionCoverage,
): boolean {
  let unresolved = false;
  for (const record of coverage.history) {
    if (record.outcome === 'refuted') unresolved = true;
    else if (record.outcome === 'survived') unresolved = false;
  }
  return unresolved;
}

/** 反证投影的全局计数。 */
export interface ChallengeCounts {
  /** 全部挑战尝试数。 */
  total: number;
  /** 全部尝试按 outcome 计数。 */
  refuted: number;
  survived: number;
  unknown: number;
  /** 全部尝试按 method 计数。 */
  byMethod: Record<ChallengeMethod, number>;
  /** 当前事项的验收条件数。 */
  criteria: number;
  /** 还没有任何挑战记录的条件数。 */
  unrecorded: number;
}

/** challenge/v1 固定输出。 */
export interface ChallengeProjection {
  schemaVersion: typeof CHALLENGE_SCHEMA_VERSION;
  projectId: string;
  itemId: string;
  revision: number;
  /** 全部挑战事实，旧 → 新（revision / 事件顺序）。 */
  entries: ChallengeRecord[];
  /** 按事项当前条件顺序；历史条件已不存在时追加在末尾并按 id 排序。 */
  criteria: ChallengeCriterionCoverage[];
  counts: ChallengeCounts;
}

function nonEmptyText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length === 0 ? null : text;
}

function evidenceIdsOf(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const raw of value) {
    const id = nonEmptyText(raw);
    if (id === null) return null;
    result.push(id);
  }
  return result;
}

/**
 * 解析单条 challenge.recorded；不是该类型或关键字段损坏时返回 null（整条跳过）。
 * challengeId 直接取事件 id，不读取或回填额外 id 字段。
 */
export function challengeRecordOfEvent(event: DomainEvent): ChallengeRecord | null {
  if (event === null || typeof event !== 'object') return null;
  if (event.type !== CHALLENGE_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const itemId = nonEmptyText(payload['itemId']);
  const criterionId = nonEmptyText(payload['criterionId']);
  const method = payload['method'];
  const outcome = payload['outcome'];
  const attempt = nonEmptyText(payload['attempt']);
  const reason = nonEmptyText(payload['reason']);
  const evidenceIds = evidenceIdsOf(payload['evidenceIds']);
  if (
    itemId === null ||
    criterionId === null ||
    !isChallengeMethod(method) ||
    !isChallengeOutcome(outcome) ||
    attempt === null ||
    reason === null ||
    evidenceIds === null
  ) {
    return null;
  }
  return {
    challengeId: typeof event.eventId === 'string' ? event.eventId : '',
    itemId,
    criterionId,
    method,
    outcome,
    attempt,
    reason,
    evidenceIds,
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function emptyOutcomeCounts(): ChallengeOutcomeCounts {
  return { refuted: 0, survived: 0, unknown: 0 };
}

function historyCounts(history: readonly ChallengeRecord[]): ChallengeOutcomeCounts {
  const counts = emptyOutcomeCounts();
  for (const record of history) counts[record.outcome] += 1;
  return counts;
}

function coverageOf(
  criterionId: string,
  description: string | null,
  required: boolean | null,
  history: readonly ChallengeRecord[],
): ChallengeCriterionCoverage {
  const latest = history.at(-1) ?? null;
  return {
    criterionId,
    description,
    required,
    status: latest?.outcome ?? 'unrecorded',
    latest,
    history: [...history],
    counts: historyCounts(history),
  };
}

/**
 * 构建 challenge/v1 投影。
 *
 * 纯函数、只读：
 * - 只读本项目事件流与事项当前状态，不修改 state、不产生事件、不改 revision；
 * - 条件按事项当前顺序输出，保证同一 revision 输出稳定；
 * - 最新一次挑战决定条件覆盖状态，全部历史保留并按 outcome 计数；
 * - unknown 只显示为 unknown，绝不折算为通过；
 * - 坏 payload 跳过；事项不存在或已删除直接抛 DomainError。
 */
export function buildChallenge(state: ProjectState, itemId: string): ChallengeProjection {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }

  const events = Array.isArray(state.events) ? state.events : [];
  const indexed: Array<{ record: ChallengeRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event === null || typeof event !== 'object') return;
    if (event.projectId !== state.project.id) return;
    const record = challengeRecordOfEvent(event);
    if (record === null || record.itemId !== item.id) return;
    indexed.push({ record, index });
  });
  indexed.sort(
    (left, right) =>
      left.record.projectRevision - right.record.projectRevision || left.index - right.index,
  );
  const entries = indexed.map((entry) => entry.record);
  const histories = new Map<string, ChallengeRecord[]>();
  for (const record of entries) {
    const list = histories.get(record.criterionId) ?? [];
    list.push(record);
    histories.set(record.criterionId, list);
  }

  const criteria: ChallengeCriterionCoverage[] = [];
  const seenCriteria = new Set<string>();
  for (const criterion of item.criteria) {
    seenCriteria.add(criterion.id);
    criteria.push(
      coverageOf(
        criterion.id,
        criterion.description,
        criterion.required,
        histories.get(criterion.id) ?? [],
      ),
    );
  }
  const orphanIds = [...histories.keys()].filter((id) => !seenCriteria.has(id)).sort(compareText);
  for (const criterionId of orphanIds) {
    criteria.push(coverageOf(criterionId, null, null, histories.get(criterionId) ?? []));
  }

  const totals = emptyOutcomeCounts();
  const byMethod: Record<ChallengeMethod, number> = {
    counterexample: 0,
    test: 0,
    inspection: 0,
    question: 0,
  };
  for (const record of entries) {
    totals[record.outcome] += 1;
    byMethod[record.method] += 1;
  }

  return {
    schemaVersion: CHALLENGE_SCHEMA_VERSION,
    projectId: state.project.id,
    itemId: item.id,
    revision: state.project.revision,
    entries,
    criteria,
    counts: {
      total: entries.length,
      refuted: totals.refuted,
      survived: totals.survived,
      unknown: totals.unknown,
      byMethod,
      criteria: criteria.length,
      unrecorded: criteria.filter((entry) => entry.status === 'unrecorded').length,
    },
  };
}

// ---------------------------------------------------------------------------
// challenge-context/v1：Agent 只读上下文
// ---------------------------------------------------------------------------

/** 反证上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const CHALLENGE_CONTEXT_SCHEMA_VERSION = 'challenge-context/v1' as const;

/** 反证草案协议版本。 */
export const CHALLENGE_DRAFT_SCHEMA_VERSION = 'challenge-draft/v1' as const;

/**
 * 一份草案最多多少个操作：与 record_proposal 的提案命令上限
 *（PROPOSAL_COMMAND_LIMIT = 49）一致；challenge.test.ts 断言两者相等。
 *
 * 这里不 import proposal.ts：commands.ts 依赖 challenge.ts，而 proposal.ts
 * 经 plan.ts 依赖 commands.ts，运行期 import 会形成求值环。
 */
export const CHALLENGE_DRAFT_OPERATION_LIMIT = 49;

/** 上下文默认返回的最近挑战条数。 */
export const CHALLENGE_CONTEXT_RECENT_LIMIT = 10;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const CHALLENGE_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const CHALLENGE_DRAFT_INTENT_LIMIT = 2000;

/** 一条扁平提示：条件、固定 code 与启发式说明。 */
export interface ChallengeContextHint {
  criterionId: string;
  code: ChallengeHintCode;
  heuristic: true;
  message: string;
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface ChallengeDraftContract {
  schemaVersion: typeof CHALLENGE_DRAFT_SCHEMA_VERSION;
  operations: readonly ['record_challenge'];
  limits: {
    operations: number;
    attempt: number;
    reason: number;
    evidence: number;
    proposalReason: number;
    intent: number;
  };
  item: string;
  operation: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 边界声明：上下文只读，草案只做结构与引用校验。 */
export interface ChallengeContextBoundary {
  readOnly: true;
  /** 上下文本身不写任何东西。 */
  writes: readonly [];
  clock: string;
  facts: string;
  hints: string;
  draft: string;
  apply: string;
}

/** challenge-context/v1 固定输出。 */
export interface ChallengeContext {
  schemaVersion: typeof CHALLENGE_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  item: {
    id: string;
    name: string;
    type: string;
    status: LifecycleStatus;
  };
  /** 按事项当前条件顺序：覆盖状态、计数与固定提示。 */
  criteria: ChallengeCriterionSummary[];
  /** 最近挑战，最新在前；只用于阅读，不参与任何判定。 */
  recent: ChallengeRecord[];
  /** 扁平提示，按条件顺序与固定 code 顺序。 */
  hints: ChallengeContextHint[];
  draft: ChallengeDraftContract;
  boundary: ChallengeContextBoundary;
}

export interface BuildChallengeContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 最近挑战条数上限；必须是正整数。 */
  limit?: number;
}

const CHALLENGE_HINT_MESSAGES: Record<ChallengeHintCode, string> = {
  no_challenge: '该验收条件还没有任何反证尝试',
  challenge_refuted: '最新一次反证为 refuted：条件可能不成立',
  challenge_unknown: '最新一次反证为 unknown：未知不算通过',
  challenge_stale: '最新反证之后又有改动或审查：结论可能已过期',
};

function challengeDraftContractOf(): ChallengeDraftContract {
  return {
    schemaVersion: CHALLENGE_DRAFT_SCHEMA_VERSION,
    operations: ['record_challenge'],
    limits: {
      operations: CHALLENGE_DRAFT_OPERATION_LIMIT,
      attempt: CHALLENGE_ATTEMPT_MAX_LENGTH,
      reason: CHALLENGE_REASON_MAX_LENGTH,
      evidence: CHALLENGE_EVIDENCE_LIMIT,
      proposalReason: CHALLENGE_PROPOSAL_REASON_LIMIT,
      intent: CHALLENGE_DRAFT_INTENT_LIMIT,
    },
    item: 'item：事项 id 或唯一名称；所有操作都作用在该事项的验收条件上。',
    operation:
      'record_challenge：criterionId / method / outcome / attempt / reason 必填，evidenceIds 可选（最多 20 条且必须属于该事项）。',
    check: 'rdhub challenge propose --from <文件> --dry-run：解析草案、校验引用并逐条预演；不落库。',
    propose: 'rdhub challenge propose --from <文件>：只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令，之后才追加 challenge.recorded。',
    readBack: 'rdhub challenge <事项>：应用后读回覆盖状态与挑战历史。',
  };
}

function challengeContextBoundaryOf(): ChallengeContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts: '条件与覆盖状态来自 challenge/v1；最近挑战原样取自 challenge.recorded 事件。',
    hints:
      '提示来自 challenge/v1 的固定 code 与最近改动 / 审查 revision，只标注 heuristic: true；不是审查结论、不进入门禁。',
    draft: '草案只校验结构、条件归属与证据归属；领域语义由命令层 execute / simulatePlan 校验。',
    apply: 'challenge propose 只写提案；批准与应用是独立步骤，应用前不追加任何 challenge.recorded。',
  };
}

/** 按事项 id 或唯一名称解析；不存在 / 已删除 / 重名都 Fail Fast。 */
export function resolveChallengeItem(state: ProjectState, ref: string) {
  const target = ref.trim();
  const byId = state.items[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${target}`, {
      target,
      deleted: true,
    });
  }

  const matches = Object.values(state.items)
    .filter((item) => item.deletedAt === null && item.name === target)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个事项叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((item) => ({ id: item.id, name: item.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `事项不存在：${target}`, { target });
}

/** 该事项最近一条指定类型事件的 revision；没有时为 null。 */
function latestEventRevisionForItem(
  state: ProjectState,
  itemId: string,
  type: DomainEvent['type'],
): number | null {
  let latest: number | null = null;
  for (const event of Array.isArray(state.events) ? state.events : []) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    if (event.type !== type) continue;
    const payload = event.payload ?? {};
    const payloadItemId =
      typeof payload['itemId'] === 'string' ? payload['itemId'].trim() : '';
    if (payloadItemId !== itemId && event.nodeId !== itemId) continue;
    if (latest === null || event.projectRevision > latest) latest = event.projectRevision;
  }
  return latest;
}

/**
 * 构建 challenge-context/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致。
 * 条件解析失败由 buildChallenge 直接抛 DomainError，不猜目标。
 */
export function buildChallengeContext(
  state: ProjectState,
  target: string,
  options: BuildChallengeContextOptions,
): ChallengeContext {
  if (
    options.limit !== undefined &&
    (typeof options.limit !== 'number' ||
      !Number.isInteger(options.limit) ||
      options.limit < 1)
  ) {
    throw new DomainError('INVALID_ARGUMENT', 'limit 必须是正整数', {
      limit: options.limit,
    });
  }
  const item = resolveChallengeItem(state, target);
  const projection = buildChallenge(state, item.id);
  const latestChangeRevision = latestEventRevisionForItem(state, item.id, 'change.recorded');
  const latestReviewRevision = latestEventRevisionForItem(state, item.id, 'review.recorded');

  const criteria = projection.criteria.map((coverage) =>
    challengeSummaryOf({ coverage, latestChangeRevision, latestReviewRevision }),
  );
  const hints: ChallengeContextHint[] = [];
  for (const summary of criteria) {
    for (const code of summary.hints) {
      hints.push({
        criterionId: summary.criterionId,
        code,
        heuristic: true,
        message: CHALLENGE_HINT_MESSAGES[code],
      });
    }
  }

  const limit = options.limit ?? CHALLENGE_CONTEXT_RECENT_LIMIT;
  const recent = [...projection.entries].reverse().slice(0, limit);

  return {
    schemaVersion: CHALLENGE_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    item: {
      id: item.id,
      name: item.name,
      type: item.type,
      status: item.status,
    },
    criteria,
    recent,
    hints,
    draft: challengeDraftContractOf(),
    boundary: challengeContextBoundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// challenge-plan/v1：按必要验收条件生成的只读红队探针计划
// ---------------------------------------------------------------------------

/** 探针计划的协议版本；字段一旦发布就向后兼容，只能新增。 */
export const CHALLENGE_PLAN_SCHEMA_VERSION = 'challenge-plan/v1' as const;

/** 默认最多返回的探针数。 */
export const CHALLENGE_PLAN_DEFAULT_LIMIT = 20;

/**
 * 一条红队探针：只给下一步建议，不写 outcome，也不写 met。
 *
 * - method：建议的反证方法；
 * - question：该怀疑什么；
 * - command：已绑定见证时的可运行命令，否则为 null；
 * - commandReason：command 为 null 时说明原因，否则为 null；
 * - heuristic 恒为 true：计划不是尝试，更不是通过。
 */
export interface ChallengePlanProbe {
  criterionId: string;
  method: ChallengeMethod;
  question: string;
  command: string | null;
  commandReason: string | null;
  heuristic: true;
}

/** 计划的固定计数：全部条件、必要 / 可选、发出的探针与截断。 */
export interface ChallengePlanCounts {
  /** 当前事项的全部验收条件数。 */
  criteria: number;
  /** 其中必要（required）的条件数，也是探针总数上限。 */
  required: number;
  /** 其中可选的条件数；可选条件不生成探针。 */
  optional: number;
  /** 实际发出的探针数（截断后）。 */
  probes: number;
  /** 截断前的探针数。 */
  totalProbes: number;
  /** 被截断的探针数。 */
  truncated: number;
  /** 实际发出的探针按 method 计数。 */
  byMethod: Record<ChallengeMethod, number>;
  /** 实际发出的探针里带命令的数量。 */
  withCommand: number;
  /** 实际发出的探针里没有命令的数量。 */
  withoutCommand: number;
}

/** 边界声明：计划只读、只给建议。 */
export interface ChallengePlanBoundary {
  readOnly: true;
  writes: readonly [];
  kind: 'suggestion';
  facts: string;
  heuristic: string;
  context: string;
  apply: string;
}

/** challenge-plan/v1 固定输出；同一 revision 完全一致（不含时钟）。 */
export interface ChallengePlan {
  schemaVersion: typeof CHALLENGE_PLAN_SCHEMA_VERSION;
  projectId: string;
  itemId: string;
  revision: number;
  limit: number;
  /** 按事项当前条件顺序，截断后。 */
  probes: ChallengePlanProbe[];
  counts: ChallengePlanCounts;
  truncated: boolean;
  boundary: ChallengePlanBoundary;
}

export interface BuildChallengePlanOptions {
  /** 探针条数上限；必须是正整数，默认 CHALLENGE_PLAN_DEFAULT_LIMIT。 */
  limit?: number;
}

function challengePlanBoundaryOf(): ChallengePlanBoundary {
  return {
    readOnly: true,
    writes: [],
    kind: 'suggestion',
    facts:
      '条件、证据、检查、见证与反证覆盖来自现有只读投影：item.criteria / criterion.evidenceIds / projectChecks / projectWitnesses / challenge/v1。',
    heuristic:
      '每条探针都标 heuristic: true：计划不是尝试，更不是通过；不写 outcome，也不写 met。',
    context:
      'challenge context 是事实（覆盖状态、最近挑战、hints）；challenge plan 是下一步建议（该怀疑什么、可运行什么命令）。',
    apply:
      '计划不落库、不产生事件；执行探针仍需 challenge record / witness run，并各自留下事实。',
  };
}

interface ChallengeProbeFacts {
  criterion: Criterion;
  coverage: ChallengeCriterionCoverage;
  summary: ChallengeCriterionSummary;
  check: CriterionCheck;
  witness: CriterionWitness;
}

/**
 * 单条条件的探针规则：固定优先级，先命中先返回。
 *
 * 顺序：未解决 refuted → unknown → 反证陈旧 → 检查过期 → 检查失败 →
 * 无证据 → 已绑定见证 → 尚未反证 → survived 复核。
 * 只描述「该怀疑什么」，不给 outcome，也不判断条件是否满足。
 */
function challengeProbeOf(itemId: string, facts: ChallengeProbeFacts): ChallengePlanProbe {
  const { criterion, coverage, summary, check, witness } = facts;
  const command = witness.command;
  const base = {
    criterionId: criterion.id,
    command,
    commandReason:
      command === null
        ? `该条件没有绑定见证命令：先用 rdhub witness bind ${itemId} --criterion ${criterion.id} -- <命令> 绑定可复现命令`
        : null,
    heuristic: true as const,
  };

  if (challengeRefutedUnresolved(coverage)) {
    return {
      ...base,
      method: 'counterexample',
      question: '已有未解决的反证：最后一次 survived 之后仍有 refuted；现在还能复现吗？',
    };
  }
  if (summary.status === 'unknown') {
    return {
      ...base,
      method: 'inspection',
      question: '最近一次反证是 unknown：未知不算通过，还缺什么证据才能判定？',
    };
  }
  if (summary.stale) {
    return {
      ...base,
      method: 'test',
      question: '最近反证之后又有改动或审查：旧结论还适用于当前 revision 吗？',
    };
  }
  if (check.outcome === 'stale') {
    return {
      ...base,
      method: 'test',
      question: `最近检查已过期${check.command === null ? '' : `（${check.command}）`}：过期结论还能证明当前实现吗？`,
    };
  }
  if (check.outcome === 'fail') {
    return {
      ...base,
      method: 'test',
      question: `最近检查失败${check.command === null ? '' : `（${check.command}）`}：失败是否真的覆盖了这条条件？`,
    };
  }
  if (criterion.evidenceIds.length === 0) {
    return {
      ...base,
      method: 'inspection',
      question: '这条条件没有任何证据：凭什么相信它成立？',
    };
  }
  if (command !== null) {
    return {
      ...base,
      method: 'test',
      question: `见证命令已绑定：它真的覆盖这条条件，并会在当前 revision 通过吗？（rdhub witness run ${itemId} --criterion ${criterion.id}）`,
    };
  }
  if (summary.status === 'unrecorded') {
    return {
      ...base,
      method: 'question',
      question: '还没有反证尝试：最容易让这条条件不成立的情形是什么？',
    };
  }
  return {
    ...base,
    method: 'question',
    question: '最近一次反证为 survived：它是否只是因为尝试太弱才没被推翻？',
  };
}

/**
 * 构建 challenge-plan/v1。
 *
 * 纯函数、只读：
 * - 只读事项、事件流与现有投影，不修改 state、不产生事件、不改 revision；
 * - 只为必要（required）条件生成探针，按事项当前条件顺序，固定排序后按 limit 截断；
 * - 每条探针只有 method / question / 可选 command，标 heuristic: true；
 * - command 只复用已绑定见证命令；没有见证时为 null 并给出原因；
 * - 不读时钟，同一 revision 输出完全一致；事项不存在 / 重名 / 已删除或 limit 非法都 Fail Fast。
 */
export function buildChallengePlan(
  state: ProjectState,
  target: string,
  options: BuildChallengePlanOptions = {},
): ChallengePlan {
  if (
    options.limit !== undefined &&
    (typeof options.limit !== 'number' ||
      !Number.isInteger(options.limit) ||
      options.limit < 1)
  ) {
    throw new DomainError('INVALID_ARGUMENT', 'limit 必须是正整数', {
      limit: options.limit,
    });
  }
  const limit = options.limit ?? CHALLENGE_PLAN_DEFAULT_LIMIT;
  const item = resolveChallengeItem(state, target);
  const projection = buildChallenge(state, item.id);
  const checks = new Map(projectChecks(state, item.id).map((entry) => [entry.criterionId, entry]));
  const witnesses = new Map(
    projectWitnesses(state, item.id).map((entry) => [entry.criterionId, entry]),
  );
  const latestChangeRevision = latestEventRevisionForItem(state, item.id, 'change.recorded');
  const latestReviewRevision = latestEventRevisionForItem(state, item.id, 'review.recorded');
  const coverageById = new Map(
    projection.criteria.map((entry) => [entry.criterionId, entry]),
  );

  const allProbes: ChallengePlanProbe[] = [];
  let required = 0;
  let optional = 0;
  for (const criterion of item.criteria) {
    if (!criterion.required) {
      optional += 1;
      continue;
    }
    required += 1;
    // buildChallenge / projectChecks / projectWitnesses 都覆盖事项全部条件。
    const coverage = coverageById.get(criterion.id)!;
    const check = checks.get(criterion.id)!;
    const witness = witnesses.get(criterion.id)!;
    const summary = challengeSummaryOf({
      coverage,
      latestChangeRevision,
      latestReviewRevision,
    });
    allProbes.push(
      challengeProbeOf(item.id, { criterion, coverage, summary, check, witness }),
    );
  }

  const probes = allProbes.slice(0, limit);
  const byMethod: Record<ChallengeMethod, number> = {
    counterexample: 0,
    test: 0,
    inspection: 0,
    question: 0,
  };
  for (const probe of probes) byMethod[probe.method] += 1;
  const withCommand = probes.filter((probe) => probe.command !== null).length;

  return {
    schemaVersion: CHALLENGE_PLAN_SCHEMA_VERSION,
    projectId: state.project.id,
    itemId: item.id,
    revision: state.project.revision,
    limit,
    probes,
    counts: {
      criteria: item.criteria.length,
      required,
      optional,
      probes: probes.length,
      totalProbes: allProbes.length,
      truncated: allProbes.length - probes.length,
      byMethod,
      withCommand,
      withoutCommand: probes.length - withCommand,
    },
    truncated: allProbes.length > probes.length,
    boundary: challengePlanBoundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// challenge-draft/v1：结构校验 + 引用校验 + 命令映射
// ---------------------------------------------------------------------------

export interface ChallengeDraftOperation {
  type: 'record_challenge';
  criterionId: string;
  method: ChallengeMethod;
  outcome: ChallengeOutcome;
  attempt: string;
  reason: string;
  evidenceIds?: string[];
}

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface ChallengeDraft {
  schemaVersion: typeof CHALLENGE_DRAFT_SCHEMA_VERSION;
  item: string;
  reason: string;
  intent?: string;
  baselineRevision?: number;
  proposalId?: string;
  planId?: string;
  operations: ChallengeDraftOperation[];
}

const CHALLENGE_DRAFT_FIELDS = [
  'schemaVersion',
  'item',
  'reason',
  'intent',
  'baselineRevision',
  'proposalId',
  'planId',
  'operations',
] as const;

const CHALLENGE_OPERATION_FIELDS = [
  'type',
  'criterionId',
  'method',
  'outcome',
  'attempt',
  'reason',
  'evidenceIds',
] as const;

function challengeInvalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function challengeDraftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw challengeInvalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertChallengeDraftFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw challengeInvalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function requiredChallengeText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw challengeInvalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw challengeInvalid(`${field} 不能为空`, { field });
  }
  if (limit !== undefined && text.length > limit) {
    throw challengeInvalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

function optionalChallengeText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredChallengeText(record, key, field, limit);
}

function optionalChallengeRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw challengeInvalid('baselineRevision 必须是非负整数', {
      field: 'baselineRevision',
      value,
    });
  }
  return value;
}

function challengeEvidenceIds(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw challengeInvalid(`${field} 必须是数组`, { field });
  }
  if (value.length > CHALLENGE_EVIDENCE_LIMIT) {
    throw challengeInvalid(`${field} 不能超过 ${CHALLENGE_EVIDENCE_LIMIT} 项：${value.length}`, {
      field,
      count: value.length,
      limit: CHALLENGE_EVIDENCE_LIMIT,
    });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      throw challengeInvalid(`${field} 只能包含字符串`, { field });
    }
    const id = raw.trim();
    if (id.length === 0) {
      throw challengeInvalid(`${field} 不能包含空 id`, { field });
    }
    if (seen.has(id)) {
      throw new DomainError('DUPLICATE', `${field} 重复引用：${id}`, { field, id });
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

function parseChallengeOperation(value: unknown, index: number): ChallengeDraftOperation {
  const field = `operations[${index}]`;
  const record = challengeDraftRecord(value, field);
  const type = record['type'];
  if (type !== 'record_challenge') {
    throw challengeInvalid(`${field}.type 非法：${String(type)}（只支持 record_challenge）`, {
      field,
      type,
    });
  }
  assertChallengeDraftFields(record, CHALLENGE_OPERATION_FIELDS, field);

  const criterionId = requiredChallengeText(record, 'criterionId', `${field}.criterionId`);
  const method = record['method'];
  if (!isChallengeMethod(method)) {
    throw challengeInvalid(
      `${field}.method 非法：${String(method)}（可选 ${CHALLENGE_METHODS.join(' / ')}）`,
      { field, method },
    );
  }
  const outcome = record['outcome'];
  if (!isChallengeOutcome(outcome)) {
    throw challengeInvalid(
      `${field}.outcome 非法：${String(outcome)}（可选 ${CHALLENGE_OUTCOMES.join(' / ')}）`,
      { field, outcome },
    );
  }
  const attempt = requiredChallengeText(
    record,
    'attempt',
    `${field}.attempt`,
    CHALLENGE_ATTEMPT_MAX_LENGTH,
  );
  const reason = requiredChallengeText(
    record,
    'reason',
    `${field}.reason`,
    CHALLENGE_REASON_MAX_LENGTH,
  );
  const evidenceIds = challengeEvidenceIds(record['evidenceIds'], `${field}.evidenceIds`);

  return {
    type,
    criterionId,
    method,
    outcome,
    attempt,
    reason,
    ...(evidenceIds === undefined ? {} : { evidenceIds }),
  };
}

/**
 * 解析 challenge-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限校验；条件与证据归属需要 state，
 * 见 assertChallengeDraftReferences；其余领域语义交给命令层。
 */
export function parseChallengeDraft(value: unknown): ChallengeDraft {
  const record = challengeDraftRecord(value, '草案');
  assertChallengeDraftFields(record, CHALLENGE_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== CHALLENGE_DRAFT_SCHEMA_VERSION) {
    throw challengeInvalid(
      `schemaVersion 必须是 ${CHALLENGE_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const item = requiredChallengeText(record, 'item', 'item');
  const reason = requiredChallengeText(
    record,
    'reason',
    'reason',
    CHALLENGE_PROPOSAL_REASON_LIMIT,
  );
  const intent = optionalChallengeText(
    record,
    'intent',
    'intent',
    CHALLENGE_DRAFT_INTENT_LIMIT,
  );
  const baselineRevision = optionalChallengeRevision(record);
  const proposalId = optionalChallengeText(record, 'proposalId', 'proposalId');
  const planId = optionalChallengeText(record, 'planId', 'planId');

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw challengeInvalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw challengeInvalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > CHALLENGE_DRAFT_OPERATION_LIMIT) {
    throw challengeInvalid(
      `operations 不能超过 ${CHALLENGE_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      {
        field: 'operations',
        count: rawOperations.length,
        limit: CHALLENGE_DRAFT_OPERATION_LIMIT,
      },
    );
  }

  return {
    schemaVersion: CHALLENGE_DRAFT_SCHEMA_VERSION,
    item,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    operations: rawOperations.map(parseChallengeOperation),
  };
}

/**
 * 校验草案的条件与证据引用：必须属于目标事项。
 *
 * 只检查归属，不判断条件状态或尝试内容；不修改 state。
 */
export function assertChallengeDraftReferences(
  state: ProjectState,
  itemId: string,
  draft: ChallengeDraft,
): void {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }
  const criterionIds = new Set(item.criteria.map((criterion) => criterion.id));
  const evidenceIds = new Set(item.evidence.map((evidence) => evidence.id));
  draft.operations.forEach((operation, index) => {
    if (!criterionIds.has(operation.criterionId)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `验收条件不属于该事项：${operation.criterionId}（事项 ${itemId}）`,
        { itemId, criterionId: operation.criterionId, operationIndex: index },
      );
    }
    for (const evidenceId of operation.evidenceIds ?? []) {
      if (!evidenceIds.has(evidenceId)) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `证据不属于该事项：${evidenceId}（事项 ${itemId}）`,
          { itemId, evidenceId, operationIndex: index },
        );
      }
    }
  });
}

/** 草案 → 命令；只做字段搬运，不执行命令，也不检查归属。 */
export function challengeDraftCommands(
  itemId: string,
  draft: ChallengeDraft,
): Command[] {
  return draft.operations.map((operation) => ({
    type: 'record_challenge',
    itemId,
    criterionId: operation.criterionId,
    method: operation.method,
    outcome: operation.outcome,
    attempt: operation.attempt,
    reason: operation.reason,
    ...(operation.evidenceIds === undefined ? {} : { evidenceIds: operation.evidenceIds }),
  }));
}
