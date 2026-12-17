import {
  BRIEF_SCHEMA_VERSION,
  buildWorkBrief,
  type BriefContractDeviations,
  type BriefEvidence,
  type BriefGap,
  type BriefInquiries,
  type BriefVersionQa,
  type WorkBrief,
} from './brief.js';
import { execute, type Command } from './commands.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { FINDING_SCHEMA_VERSION, projectFindings, type FindingRecord } from './findings.js';
import { resolvePlanTarget, type PlanCheckFinding } from './plan.js';
import { buildRecordProposalCommand } from './proposal.js';
import {
  REVIEW_FINDING_KINDS,
  REVIEW_FINDING_STATUSES,
  REVIEW_SCHEMA_VERSION,
  REVIEW_VERDICTS,
  buildReviewPacket,
  type ReviewFindingKind,
  type ReviewFindingStatus,
  type ReviewOpenQuestion,
  type ReviewPacket,
  type ReviewPacketChanges,
  type ReviewPacketCheck,
  type ReviewPacketContract,
  type ReviewPacketFalsification,
  type ReviewPacketOpenFinding,
  type ReviewRecord,
  type ReviewVerdict,
} from './review.js';
import type { CommandContext } from './runtime.js';
import type {
  CriterionStatus,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
} from './types.js';

/**
 * 判断请求协议。
 *
 * 这是「现在要我判断什么」的只读信封：不新增表或事件，只组合既有投影
 * （开工包 brief/v1、审查包 review/v1、发现 finding/v1），不复制任何规则。
 * 同一 revision 与同一 generatedAt 输出完全一致；不产生事件、不推进 revision。
 */
export const JUDGMENT_SCHEMA_VERSION = 'judgment/v1' as const;

/**
 * 判断请求的来源投影版本。
 *
 * 每个分节的来源在字段注释里单独标明；这里集中声明版本，便于调用方核对口径。
 */
export interface JudgmentSources {
  /** 事项 / 条件 / 证据 / 问询 / 契约偏差 / 缺口：brief/v1。 */
  brief: typeof BRIEF_SCHEMA_VERSION;
  /** 契约 / 检查 / 改动 / 可证伪 / 未决问题 / 未处置发现 / 审查历史：review/v1。 */
  review: typeof REVIEW_SCHEMA_VERSION;
  /** 历史发现与处置：finding/v1。 */
  findings: typeof FINDING_SCHEMA_VERSION;
}

/**
 * 一条必要验收条件的判断材料。
 *
 * 只挑选既有投影字段，不重新判定条件是否满足；证据、检查、改动、发现、提示
 * 各自保留原投影的未知表达（null / none / 空数组），不把未知写成 0。
 */
export interface JudgmentCriterion {
  criterionId: string;
  /** brief/v1：条件描述。 */
  description: string;
  /** brief/v1：是否必要；判断请求只列必要条件。 */
  required: boolean;
  /** brief/v1：当前条件状态（unknown / unmet / met）。 */
  status: CriterionStatus;
  /** brief/v1：条件关联的证据；悬空 id 读时被忽略，不猜测内容。 */
  evidence: BriefEvidence[];
  /**
   * review/v1 checks：该条件最新检查。
   * 没有检查时 outcome 为 none，命令 / 退出码 / revision 等全部为 null。
   */
  check: ReviewPacketCheck;
  /** review/v1 changes：该事项最近一次改动的 revision；没有改动为 null。 */
  latestChangeRevision: number | null;
  /** finding/v1：该条件的历史发现（最新在前，含已处置与 pass）。 */
  findings: FindingRecord[];
  /** review/v1 falsification：该条件的可证伪提示；不是审查结论。 */
  falsification: ReviewPacketFalsification;
}

/**
 * 待判断请求：只在事项处于 review 时出现。
 *
 * 每个字段都直接来自既有 builder（见 sources 与字段注释），本模块不新增判断规则。
 */
export interface JudgmentDecision {
  /** 为什么需要判断：事项处于 review，等待审查结论。 */
  reason: string;
  /** 必要验收条件，逐条给出证据 / 检查 / 最近改动 / 历史发现 / 可证伪提示。 */
  criteria: JudgmentCriterion[];
  /** review/v1：契约（验收 / 进度 / ready / 阻塞）。 */
  contract: ReviewPacketContract;
  /** review/v1：最近改动分节（记录、计数、截断标记、合计）。 */
  changes: ReviewPacketChanges;
  /** review/v1：未处置发现（启发式复核线索，不是审查结论）。 */
  openFindings: ReviewPacketOpenFinding[];
  /** review/v1：截断前的未处置发现总数。 */
  openFindingsTotal: number;
  /** review/v1：openFindings 是否因上限被截断。 */
  openFindingsTruncated: boolean;
  /** review/v1：未决问题。 */
  openQuestions: ReviewOpenQuestion[];
  /** review/v1：最新审查结论；从未审查为 null。 */
  latestReview: ReviewRecord | null;
  /** review/v1：审查历史（最新在前，包含 latestReview）。 */
  history: ReviewRecord[];
  /** brief/v1：当前范围未回答问询（限量）。 */
  inquiries: BriefInquiries;
  /** brief/v1：契约偏差（限量，复用 reconcile/v1）。 */
  contractDeviations: BriefContractDeviations;
  /** brief/v1：开工前事实缺口；只是提示，不是门禁。 */
  gaps: BriefGap[];
}

export interface Judgment {
  schemaVersion: typeof JUDGMENT_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 与同一 generatedAt 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  item: {
    id: string;
    name: string;
    status: LifecycleStatus;
  };
  /**
   * 待判断请求；只有 review 事项才有。
   * 其它状态一律为 null，并在 reason 说明原因，不伪造请求。
   */
  decision: JudgmentDecision | null;
  /** decision 的原因：有请求时说明请求，没有时说明为什么没有。 */
  reason: string;
  /** 来源投影版本；所有字段都来自这些既有投影。 */
  sources: JudgmentSources;
}

export interface BuildJudgmentOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略，保证与树 / 汇报口径一致。 */
  derived?: DerivedOptions;
  /** 调用方读取并注入的版本 Q&A；只影响开工包上下文，不影响判断条件。 */
  versionQa?: readonly BriefVersionQa[];
}

const SOURCES: JudgmentSources = {
  brief: BRIEF_SCHEMA_VERSION,
  review: REVIEW_SCHEMA_VERSION,
  findings: FINDING_SCHEMA_VERSION,
};

/**
 * 逐条必要条件：复用开工包的条件与证据、审查包的检查与可证伪提示、
 * finding/v1 的历史发现；不新增任何判定。
 */
function buildCriterionRequests(
  state: ProjectState,
  itemId: string,
  briefCriteria: WorkBrief['criteria'],
  packet: ReviewPacket,
): JudgmentCriterion[] {
  const checkById = new Map(packet.checks.map((check) => [check.criterionId, check]));
  const falsificationById = new Map(
    packet.falsification.map((entry) => [entry.criterionId, entry]),
  );

  const findingsByCriterion = new Map<string, FindingRecord[]>();
  for (const finding of projectFindings(state)) {
    if (finding.itemId !== itemId) continue;
    const list = findingsByCriterion.get(finding.criterionId) ?? [];
    list.push(finding);
    findingsByCriterion.set(finding.criterionId, list);
  }

  return briefCriteria
    .filter((criterion) => criterion.required)
    .map((criterion) => {
      const check = checkById.get(criterion.id);
      const falsification = falsificationById.get(criterion.id);
      // 两个投影都由同一事项条件集派生：缺条目说明内部不一致，直接失败而不是补默认值。
      if (check === undefined || falsification === undefined) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          `判断请求缺少必要条件投影：${criterion.id}`,
          {
            itemId,
            criterionId: criterion.id,
            hasCheck: check !== undefined,
            hasFalsification: falsification !== undefined,
          },
        );
      }
      return {
        criterionId: criterion.id,
        description: criterion.description,
        required: criterion.required,
        status: criterion.status,
        evidence: criterion.evidence.map((evidence) => ({
          ...evidence,
          criterionIds: [...evidence.criterionIds],
        })),
        check,
        latestChangeRevision: falsification.latestChangeRevision,
        findings: findingsByCriterion.get(criterion.id) ?? [],
        falsification,
      };
    });
}

/**
 * 生成判断请求信封。
 *
 * 纯函数、只读：
 * - 事项按 id / 唯一名称解析（复用开工包），不存在 / 已删除直接抛错；
 * - 只有处于 review 的事项才有 decision；其它状态返回 decision: null 与原因；
 * - decision 内的字段全部来自 brief/v1、review/v1 与 finding/v1，不复制规则；
 * - generatedAt 由调用方注入，所有列表沿用原投影的固定排序。
 */
export function buildJudgment(
  state: ProjectState,
  target: string,
  options: BuildJudgmentOptions,
): Judgment {
  const brief = buildWorkBrief(state, target, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });
  const item = state.items[brief.target.id];
  if (item === undefined) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `开工包指向不存在的事项：${brief.target.id}`,
      { itemId: brief.target.id },
    );
  }

  const base: Omit<Judgment, 'decision' | 'reason'> = {
    schemaVersion: JUDGMENT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    item: {
      id: item.id,
      name: item.name,
      status: item.status,
    },
    sources: { ...SOURCES },
  };

  if (item.status !== 'review') {
    return {
      ...base,
      decision: null,
      reason: `事项状态为 ${item.status}，不在 review：没有待判断请求`,
    };
  }

  const packet = buildReviewPacket(state, item.id, { generatedAt: options.generatedAt });
  const decision: JudgmentDecision = {
    reason: '事项处于 review：等待审查结论',
    criteria: buildCriterionRequests(state, item.id, brief.criteria, packet),
    contract: packet.contract,
    changes: packet.changes,
    openFindings: packet.openFindings,
    openFindingsTotal: packet.openFindingsTotal,
    openFindingsTruncated: packet.openFindingsTruncated,
    openQuestions: packet.openQuestions,
    latestReview: packet.latest,
    history: packet.history,
    inquiries: brief.inquiries,
    contractDeviations: brief.contractDeviations,
    gaps: brief.gaps,
  };
  return { ...base, decision, reason: decision.reason };
}

// ---------------------------------------------------------------------------
// 结构化预审草案 → record_review 命令 → record_proposal 提案
// ---------------------------------------------------------------------------

/** 发现说明的长度上限，与 schema 的 record_review.findings[].note 一致。 */
const REVIEW_DRAFT_NOTE_LIMIT = 2000;

const REVIEW_DRAFT_FIELDS = [
  'verdict',
  'reason',
  'findings',
  'proposalId',
  'planId',
  'baselineRevision',
  'intent',
] as const;

const REVIEW_DRAFT_FINDING_FIELDS = [
  'criterionId',
  'status',
  'kind',
  'evidenceId',
  'changeId',
  'note',
] as const;

/** 预审草案里单条发现的输入：引用与状态最终由 record_review 命令层校验。 */
export interface ReviewDraftFinding {
  criterionId: string;
  status: ReviewFindingStatus;
  kind?: ReviewFindingKind;
  evidenceId?: string;
  changeId?: string;
  /** 省略时写入空串。 */
  note?: string;
}

/**
 * 结构化预审草案（文件 / MCP 参数的 JSON 形状）。
 *
 * 只描述「要记录的审查结论」与提案元信息，不直接写事实：
 * - verdict / reason / findings 构成一条 record_review；
 * - proposalId / planId / baselineRevision / intent 是可选的提案信封字段；
 * - 条件归属、证据 / 改动引用、状态与类型是否合法全部由命令层校验，
 *   这里只做结构解析，不复制领域规则。
 */
export interface ReviewDraft {
  verdict: ReviewVerdict;
  /**
   * 审查原因，去空白后 1–2000 字。
   * 同一条文本也作为提案原因，因此实际落库时还须满足提案的 500 字上限。
   */
  reason: string;
  findings?: ReviewDraftFinding[];
  /** 省略时由调用方生成；也用于拒绝重复提案。 */
  proposalId?: string;
  /** 省略时等于 proposalId。 */
  planId?: string;
  /** 省略时取当前 revision；与当前不一致返回 VERSION_CONFLICT。 */
  baselineRevision?: number;
  /** 可选提案意图，去空白后 1–2000 字。 */
  intent?: string;
}

function draftInvalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function draftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw draftInvalid(`${field} 必须是对象`, { field });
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
      throw draftInvalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function draftText(record: Record<string, unknown>, key: string, field: string): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw draftInvalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw draftInvalid(`${field} 不能为空`, { field });
  }
  return text;
}

function optionalDraftText(
  record: Record<string, unknown>,
  key: string,
  field: string,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return draftText(record, key, field);
}

function optionalDraftNote(
  record: Record<string, unknown>,
  key: string,
  field: string,
): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw draftInvalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length > REVIEW_DRAFT_NOTE_LIMIT) {
    throw draftInvalid(`${field} 不能超过 ${REVIEW_DRAFT_NOTE_LIMIT} 字`, {
      field,
      length: text.length,
    });
  }
  return text;
}

function optionalDraftRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw draftInvalid('baselineRevision 必须是非负整数', { field: 'baselineRevision', value });
  }
  return value;
}

function parseDraftFinding(value: unknown, index: number): ReviewDraftFinding {
  const field = `findings[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, REVIEW_DRAFT_FINDING_FIELDS, field);

  const criterionId = draftText(record, 'criterionId', `${field}.criterionId`);
  const status = record['status'];
  if (
    typeof status !== 'string' ||
    !(REVIEW_FINDING_STATUSES as readonly string[]).includes(status)
  ) {
    throw draftInvalid(
      `${field}.status 非法：${String(status)}（可选 ${REVIEW_FINDING_STATUSES.join(' / ')}）`,
      { field: `${field}.status`, status },
    );
  }
  let kind: ReviewFindingKind | undefined;
  if (record['kind'] !== undefined) {
    const rawKind = record['kind'];
    if (
      typeof rawKind !== 'string' ||
      !(REVIEW_FINDING_KINDS as readonly string[]).includes(rawKind)
    ) {
      throw draftInvalid(
        `${field}.kind 非法：${String(rawKind)}（可选 ${REVIEW_FINDING_KINDS.join(' / ')}）`,
        { field: `${field}.kind`, kind: rawKind },
      );
    }
    kind = rawKind as ReviewFindingKind;
  }
  const evidenceId = optionalDraftText(record, 'evidenceId', `${field}.evidenceId`);
  const changeId = optionalDraftText(record, 'changeId', `${field}.changeId`);
  const note = optionalDraftNote(record, 'note', `${field}.note`);

  return {
    criterionId,
    status: status as ReviewFindingStatus,
    ...(kind === undefined ? {} : { kind }),
    ...(evidenceId === undefined ? {} : { evidenceId }),
    ...(changeId === undefined ? {} : { changeId }),
    ...(note === undefined ? {} : { note }),
  };
}

/**
 * 解析并校验预审草案的结构（不解析引用）。
 *
 * 未知字段、缺字段、类型错误一律 INVALID_ARGUMENT；
 * verdict / status / kind 只接受既有词表。引用归属、理由长度等仍由命令层把关。
 */
export function parseReviewDraft(value: unknown): ReviewDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, REVIEW_DRAFT_FIELDS, '草案');

  const verdict = record['verdict'];
  if (
    typeof verdict !== 'string' ||
    !(REVIEW_VERDICTS as readonly string[]).includes(verdict)
  ) {
    throw draftInvalid(
      `verdict 非法：${String(verdict)}（可选 ${REVIEW_VERDICTS.join(' / ')}）`,
      { field: 'verdict', verdict },
    );
  }
  const reason = draftText(record, 'reason', 'reason');

  let findings: ReviewDraftFinding[] | undefined;
  if (record['findings'] !== undefined) {
    const rawFindings = record['findings'];
    if (!Array.isArray(rawFindings)) {
      throw draftInvalid('findings 必须是数组', { field: 'findings' });
    }
    findings = rawFindings.map((entry, index) => parseDraftFinding(entry, index));
  }

  const proposalId = optionalDraftText(record, 'proposalId', 'proposalId');
  const planId = optionalDraftText(record, 'planId', 'planId');
  const baselineRevision = optionalDraftRevision(record);
  const intent = optionalDraftText(record, 'intent', 'intent');

  return {
    verdict: verdict as ReviewVerdict,
    reason,
    ...(findings === undefined ? {} : { findings }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    ...(intent === undefined ? {} : { intent }),
  };
}

export interface BuildReviewProposalInput {
  /** 事项 id 或唯一名称。 */
  item: string;
  /** 草案 JSON；结构见 ReviewDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface ReviewProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildReviewProposalResult =
  | (ReviewProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的唯一命令：record_review。 */
      reviewCommand: Extract<Command, { type: 'record_review' }>;
      diff: ProposalDiffSummary;
    })
  | (ReviewProposalSummary & { ok: false });

/**
 * 把结构化预审草案落成提案命令。
 *
 * 分工：
 * - 草案结构由 parseReviewDraft 校验；
 * - 事项按 id / 唯一名称解析；
 * - record_review 的引用 / 状态 / 理由等规则由命令层在预演中校验（不复制规则）；
 * - 提案本身复用 buildRecordProposalCommand：既有 checkPlan 预演 + 事实 diff；
 * - baselineRevision 过期时返回 VERSION_CONFLICT（与提案批准口径一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildReviewProposalCommand(
  state: ProjectState,
  input: BuildReviewProposalInput,
  context: CommandContext,
): BuildReviewProposalResult {
  const draft = parseReviewDraft(input.draft);
  const target = resolvePlanTarget(state, input.item);
  if (target.kind !== 'item') {
    throw new DomainError('NODE_NOT_FOUND', `不是事项：${target.id}`, {
      item: input.item,
      kind: target.kind,
    });
  }

  const reviewCommand: Extract<Command, { type: 'record_review' }> = {
    type: 'record_review',
    itemId: target.id,
    verdict: draft.verdict,
    reason: draft.reason,
    ...(draft.findings === undefined
      ? {}
      : {
          findings: draft.findings.map((finding) => ({
            criterionId: finding.criterionId,
            status: finding.status,
            ...(finding.kind === undefined ? {} : { kind: finding.kind }),
            ...(finding.evidenceId === undefined ? {} : { evidenceId: finding.evidenceId }),
            ...(finding.changeId === undefined ? {} : { changeId: finding.changeId }),
            note: finding.note ?? '',
          })),
        }),
  };

  // 复用命令层校验：草案里的引用与状态只在 commands.ts 维护一套规则。
  execute(state, reviewCommand, context);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw draftInvalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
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
      commands: [reviewCommand],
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
    command: built.command,
    reviewCommand,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    diff: built.diff,
  };
}
