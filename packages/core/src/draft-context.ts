/**
 * 草案上下文 draft-context/v1：AI 拆解版本前的完整、稳定、可复现输入。
 *
 * 只读投影：
 * - 不修改 state、不产生事件、不改 revision、不读系统时钟或网络；
 * - 版本 / 事项 / 记忆 / 未答问询直接复用 alignment-packet/v1 的投影，
 *   现有树直接复用 exportVersionDraft，不在这里重写筛选规则；
 * - 有当前对账时子句取 scope/v1 同一投影（effectiveScope），没有对账时
 *   退化成一条 delivery 伪子句并显式标 source: 'delivery'；
 * - 每节固定上限并显式标注截断，不静默丢；
 * - 活动需求论证复用 requirement/v1 的取代推导，problem / boundary / assumption
 *   优先，其余按记录顺序；已被取代的条目不进入上下文；
 * - 版本 Q&A 只能由调用方通过 API 读取后注入，core 不读数据库、不发请求。
 */
import {
  ALIGNMENT_CLAUSE_LIMIT,
  ALIGNMENT_PACKET_INQUIRY_LIMIT,
  ALIGNMENT_PACKET_ITEM_LIMIT,
  ALIGNMENT_PACKET_MEMORY_LIMIT,
  buildAlignmentPacket,
  effectiveScope,
  type AlignmentClauseView,
  type AlignmentPacketInquiry,
  type AlignmentPacketItem,
  type AlignmentPacketMemory,
  type AlignmentPacketVersion,
} from './alignment.js';
import { VERSION_DRAFT_SCHEMA_VERSION, exportVersionDraft, type VersionDraft } from './draft.js';
import { DomainError } from './errors.js';
import {
  requirementEntriesOfVersion,
  type RequirementEntry,
} from './requirement.js';
import type { ProjectState, RequirementKind } from './types.js';

export const DRAFT_CONTEXT_SCHEMA_VERSION = 'draft-context/v1' as const;

/** 默认上限：与上游投影的固定上限同口径，上下文只收紧、不放大。 */
export const DRAFT_CONTEXT_CLAUSE_LIMIT = ALIGNMENT_CLAUSE_LIMIT;
export const DRAFT_CONTEXT_ITEM_LIMIT = ALIGNMENT_PACKET_ITEM_LIMIT;
export const DRAFT_CONTEXT_MEMORY_LIMIT = ALIGNMENT_PACKET_MEMORY_LIMIT;
export const DRAFT_CONTEXT_INQUIRY_LIMIT = ALIGNMENT_PACKET_INQUIRY_LIMIT;
export const DRAFT_CONTEXT_DECISION_LIMIT = ALIGNMENT_CLAUSE_LIMIT;
export const DRAFT_CONTEXT_VERSION_QA_LIMIT = 20;
export const DRAFT_CONTEXT_REQUIREMENT_LIMIT = 20;

/** 论证展示优先级：先放约束拆解最需要的种类，其余按记录顺序。 */
export const DRAFT_CONTEXT_REQUIREMENT_PRIORITY: readonly RequirementKind[] = [
  'problem',
  'boundary',
  'assumption',
  'evidence',
  'alternative',
];

/** 固定拆解规则文案：给 Agent 的同一份约定，不随项目变化。 */
export const DRAFT_CONTEXT_RULES: readonly string[] = [
  '一个版本只写这一版要交付的东西：目标写清要达成什么，事项写清最小可验收的落地单元。',
  '每条目标至少挂一个事项；事项的 goal 填目标 key，不要留空。',
  '每个事项至少一条必选验收条件，条件要可观察、可验证；不要写「做好」「优化」这类无法判定的描述。',
  '优先复用现有系统与事项；新系统只在职责确实独立时创建，key 保持稳定、可读。',
  '依赖只写真实前置；能并行的不要串行，也不要用依赖表达层级（层级用 parent）。',
  '草案只描述结构：先 check，再 diff，最后 apply；apply --dry-run 通过后再正式应用。',
  'delivery / expectation 默认保持 null；只有拆解明确要求调整版本承诺时才填写。',
];

/** 调用方注入的版本 Q&A；与 brief 的 BriefVersionQa 同形，字段多出来会被忽略。 */
export interface DraftContextVersionQa {
  id: string;
  versionId: string;
  question: string;
  answer: string;
  /** 关联目标或事项标号；空串表示未关联。 */
  relatedRef?: string;
  /** false 表示讨论中，绝不进入上下文。 */
  confirmed: boolean;
  /** 版本内展示顺序；缺省按 0 处理。 */
  sortOrder?: number;
}

/** 上下文里的版本 Q&A：只保留已确认条目，不复制讨论状态。 */
export interface DraftContextVersionQaEntry {
  id: string;
  question: string;
  answer: string;
  relatedRef: string;
}

/** 没有对账时的 delivery 伪子句：显式标出来源，不伪装成对账子句。 */
export interface DraftContextDeliveryClause {
  key: 'delivery';
  text: string;
  source: 'delivery';
  goalIds: [];
  goals: [];
  covered: false;
  explained: false;
  decision: null;
  invalidDecision: null;
  note: null;
}

/** 一条子句：对账子句原样投影，或没有对账时的 delivery 伪子句。 */
export type DraftContextClause = AlignmentClauseView | DraftContextDeliveryClause;

export interface DraftContextOutputContract {
  /** 草案协议版本：skeleton 与填入的草案必须是这个版本。 */
  schemaVersion: typeof VERSION_DRAFT_SCHEMA_VERSION;
  /** 与 parseVersionDraft 相同的字段上限。 */
  limits: {
    draftId: number;
    version: number;
    key: number;
    name: number;
    content: number;
    criterion: number;
    itemType: number;
  };
  /** 固定顺序：先校验，再对比，最后落地。 */
  order: readonly ['check', 'diff', 'apply'];
  check: string;
  diff: string;
  apply: string;
}

/** 单节截断信息：total 是全量（上游投影已封顶时见 sourceCapped）。 */
export interface DraftContextTruncation {
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
  /** 上游投影本身到达固定上限：total 可能不是全量。 */
  sourceCapped?: boolean;
}

export interface DraftContextTruncations {
  clauses: DraftContextTruncation;
  items: DraftContextTruncation;
  memory: DraftContextTruncation;
  inquiries: DraftContextTruncation;
  decisions: DraftContextTruncation;
  versionQa: DraftContextTruncation;
  requirements: DraftContextTruncation;
}

/** 可调整的上限；未传的节使用默认值。 */
export interface DraftContextLimits {
  clauses: number;
  items: number;
  memory: number;
  inquiries: number;
  decisions: number;
  versionQa: number;
  requirements: number;
}

export interface BuildDraftContextOptions {
  /** 由调用方注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 调用方通过 API 读取的版本 Q&A；缺省时不伪造空结论。 */
  versionQa?: readonly DraftContextVersionQa[];
  /** 收紧各节上限；非法值直接 INVALID_ARGUMENT。 */
  limits?: Partial<DraftContextLimits>;
}

/** draft-context/v1 固定输出。 */
export interface DraftContext {
  schemaVersion: typeof DRAFT_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  /** 生成上下文时的项目 revision；上下文本身不推进它。 */
  baseRevision: number;
  version: AlignmentPacketVersion;
  clauses: DraftContextClause[];
  expectation: string | null;
  versionQa: DraftContextVersionQaEntry[];
  memory: AlignmentPacketMemory[];
  inquiries: AlignmentPacketInquiry[];
  /** 当前活动论证：problem / boundary / assumption 优先，已取代的不列出。 */
  requirements: RequirementEntry[];
  items: AlignmentPacketItem[];
  /** 现有版本的同构草案树（exportVersionDraft）。 */
  tree: VersionDraft;
  /** 合法 VersionDraft 信封 + 空数组：先填结构，再补内容。 */
  skeleton: VersionDraft;
  rules: readonly string[];
  outputContract: DraftContextOutputContract;
  truncation: DraftContextTruncations;
}

/** 与 parseVersionDraft 的私有上限保持一致；改这里必须同步 draft.ts。 */
const VERSION_DRAFT_FIELD_LIMITS = {
  draftId: 100,
  version: 200,
  key: 100,
  name: 200,
  content: 2000,
  criterion: 500,
  itemType: 40,
} as const;

const DEFAULT_LIMITS: DraftContextLimits = {
  clauses: DRAFT_CONTEXT_CLAUSE_LIMIT,
  items: DRAFT_CONTEXT_ITEM_LIMIT,
  memory: DRAFT_CONTEXT_MEMORY_LIMIT,
  inquiries: DRAFT_CONTEXT_INQUIRY_LIMIT,
  decisions: DRAFT_CONTEXT_DECISION_LIMIT,
  versionQa: DRAFT_CONTEXT_VERSION_QA_LIMIT,
  requirements: DRAFT_CONTEXT_REQUIREMENT_LIMIT,
};

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function resolveLimits(overrides: Partial<DraftContextLimits> | undefined): DraftContextLimits {
  const resolved: DraftContextLimits = { ...DEFAULT_LIMITS };
  if (overrides === undefined) return resolved;
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof DraftContextLimits)[]) {
    const value = overrides[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 1) {
      throw invalid(`limits.${key} 必须是正整数：${String(value)}`, { key, value });
    }
    resolved[key] = value;
  }
  return resolved;
}

function truncationOf(total: number, kept: number, limit: number): DraftContextTruncation {
  return { total, kept, limit, truncated: total > kept };
}

function packetTruncationOf(
  total: number,
  kept: number,
  limit: number,
  packetCap: number,
): DraftContextTruncation {
  const entry = truncationOf(total, kept, limit);
  if (total >= packetCap) entry.sourceCapped = true;
  return entry;
}

/** 建议 draftId：保留版本 id 可读部分，带 revision 避免与已落地草案撞 planId。 */
function suggestedDraftId(versionId: string, revision: number): string {
  const sanitized =
    versionId
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'version';
  const suffix = `-r${revision}`;
  const room = VERSION_DRAFT_FIELD_LIMITS.draftId - 'ai-'.length - suffix.length;
  return `ai-${sanitized.slice(0, Math.max(1, room))}${suffix}`;
}

function outputContractOf(): DraftContextOutputContract {
  return {
    schemaVersion: VERSION_DRAFT_SCHEMA_VERSION,
    limits: { ...VERSION_DRAFT_FIELD_LIMITS },
    order: ['check', 'diff', 'apply'],
    check: 'rdhub draft check <文件>：结构 / 引用 / 命令上限，有 blocking 时退出码 1。',
    diff: 'rdhub draft diff <文件>：新增 / 漂移 / 缺失，只读；缺失只报告不删除。',
    apply:
      'rdhub draft apply <文件> --dry-run 预演通过后再 apply；首次两阶段结构 → 接线，已有 draftKey 时走增量。',
  };
}

function deliveryClause(delivery: string): DraftContextDeliveryClause {
  return {
    key: 'delivery',
    text: delivery,
    source: 'delivery',
    goalIds: [],
    goals: [],
    covered: false,
    explained: false,
    decision: null,
    invalidDecision: null,
    note: null,
  };
}

/**
 * 构建 draft-context/v1。
 *
 * 纯函数、只读：同一 state / generatedAt / versionQa / limits 输出完全一致。
 * 版本解析失败（不存在、已删除、重名）直接抛 DomainError，不猜版本。
 */
export function buildDraftContext(
  state: ProjectState,
  versionRef: string,
  options: BuildDraftContextOptions,
): DraftContext {
  const limits = resolveLimits(options.limits);
  const packet = buildAlignmentPacket(state, versionRef, { generatedAt: options.generatedAt });
  const versionId = packet.version.id;
  const scope = effectiveScope(state, versionId, { generatedAt: options.generatedAt });

  const sourceClauses: AlignmentClauseView[] = scope.latest === null ? [] : scope.clauses;

  let decisionKept = 0;
  let decisionTotal = 0;
  for (const clause of sourceClauses) {
    if (clause.decision !== null) decisionTotal += 1;
    if (clause.invalidDecision !== null) decisionTotal += 1;
  }
  const takeDecision = <T>(decision: T | null): T | null => {
    if (decision === null) return null;
    if (decisionKept >= limits.decisions) return null;
    decisionKept += 1;
    return decision;
  };

  const clauses: DraftContextClause[] =
    scope.latest === null
      ? [deliveryClause(packet.version.delivery)]
      : sourceClauses.slice(0, limits.clauses).map((clause) => ({
          ...clause,
          goalIds: [...clause.goalIds],
          goals: clause.goals.map((goal) => ({ ...goal })),
          decision: takeDecision(clause.decision),
          invalidDecision: takeDecision(clause.invalidDecision),
        }));

  const versionQaAll = [...(options.versionQa ?? [])]
    .filter((entry) => entry.confirmed && entry.versionId === versionId)
    .sort((left, right) => (left.sortOrder ?? 0) - (right.sortOrder ?? 0) || left.id.localeCompare(right.id));
  const versionQa: DraftContextVersionQaEntry[] = versionQaAll
    .slice(0, limits.versionQa)
    .map((entry) => ({
      id: entry.id,
      question: entry.question,
      answer: entry.answer,
      relatedRef: entry.relatedRef ?? '',
    }));

  const items = packet.items.slice(0, limits.items);
  const memory = packet.memory.slice(0, limits.memory);
  const inquiries = packet.inquiries.slice(0, limits.inquiries);
  const requirementEntries = requirementEntriesOfVersion(state, versionId).filter(
    (entry) => entry.status === 'active',
  );
  const requirementPriority = (kind: RequirementKind): number => {
    const index = DRAFT_CONTEXT_REQUIREMENT_PRIORITY.indexOf(kind);
    return index === -1 ? DRAFT_CONTEXT_REQUIREMENT_PRIORITY.length : index;
  };
  const requirements = requirementEntries
    .map((entry, index) => ({ entry, index }))
    .sort(
      (left, right) =>
        requirementPriority(left.entry.kind) - requirementPriority(right.entry.kind) ||
        left.index - right.index,
    )
    .slice(0, limits.requirements)
    .map(({ entry }) => entry);
  const tree = exportVersionDraft(state, versionId);

  const skeleton: VersionDraft = {
    schemaVersion: VERSION_DRAFT_SCHEMA_VERSION,
    draftId: suggestedDraftId(versionId, state.project.revision),
    version: versionId,
    baseRevision: state.project.revision,
    delivery: null,
    expectation: null,
    goals: [],
    systems: [],
    items: [],
  };

  return {
    schemaVersion: DRAFT_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: state.project.revision,
    version: packet.version,
    clauses,
    expectation: packet.version.expectation,
    versionQa,
    memory,
    inquiries,
    requirements,
    items,
    tree,
    skeleton,
    rules: [...DRAFT_CONTEXT_RULES],
    outputContract: outputContractOf(),
    truncation: {
      clauses: truncationOf(
        scope.latest === null ? 1 : sourceClauses.length,
        clauses.length,
        limits.clauses,
      ),
      items: packetTruncationOf(
        packet.items.length,
        items.length,
        limits.items,
        ALIGNMENT_PACKET_ITEM_LIMIT,
      ),
      memory: packetTruncationOf(
        packet.memory.length,
        memory.length,
        limits.memory,
        ALIGNMENT_PACKET_MEMORY_LIMIT,
      ),
      inquiries: packetTruncationOf(
        packet.inquiries.length,
        inquiries.length,
        limits.inquiries,
        ALIGNMENT_PACKET_INQUIRY_LIMIT,
      ),
      decisions: truncationOf(decisionTotal, decisionKept, limits.decisions),
      versionQa: truncationOf(versionQaAll.length, versionQa.length, limits.versionQa),
      requirements: truncationOf(
        requirementEntries.length,
        requirements.length,
        limits.requirements,
      ),
    },
  };
}
