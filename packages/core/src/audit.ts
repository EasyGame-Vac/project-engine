/**
 * 核对上下文与核对草案：Agent 核对证据时的只读输入包与唯一写入路径。
 *
 * audit-context/v1 是只读投影：
 * - 事项事实、版本承诺直接复用 brief/v1（buildWorkBrief）；
 * - 逐条件的证据 / 检查（含已存输出尾部）/ 发现 / 可证伪提示复用 review/v1
 *   （buildReviewPacket）与既有投影（projectChecks / projectFindings）；
 * - 事项改动记录复用 change/v1（projectChanges）；
 * - 版本对账子句复用 alignment/v1（buildAlignment）；
 * - diff 工件由调用方注入（Record<commit, AuditArtifactInput>），core 不运行 git；
 *   每提交与总量都有预算，截断显式给出 truncated / originalLength / keptLength；
 * - hints 按固定 code 顺序汇总既有事实，每条 heuristic: true 且带 closeHint：
 *   提示是启发式的，不是审查结论，不改变任何门禁；
 * - generatedAt 由调用方注入，不读系统时钟，同一 revision 输出稳定。
 *
 * audit-draft/v1 只做结构与引用校验：
 * - 每条评估固定映射为一条 record_review 发现（supported→pass、weak→concern、
 *   contradicted→fail、unverifiable→blocked）；
 * - 领域语义（事项是否活跃、条件 / 证据 / 改动归属、提案基线…）全部交给命令层
 *   execute / checkPlan / simulatePlan，不复制第二套审查规则。
 *
 * 核对是输入，不是审查结论：上下文只提供事实与线索，结论只能通过提案落成
 * review.recorded。
 */
import {
  containingVersionId,
  buildWorkBrief,
  type BriefContextExpectation,
  type BriefEvidence,
  type BriefTarget,
  type BriefVersionQa,
  type WorkBrief,
} from './brief.js';
import { buildReviewPacket } from './review.js';
import { projectChecks, type CriterionCheck } from './checks.js';
import { projectChanges, type ChangeRecord } from './changes.js';
import { projectFindings, type FindingRecord } from './findings.js';
import {
  buildAlignment,
  type AlignmentClauseView,
  type AlignmentCounts,
  type AlignmentStaleReason,
  type AlignmentStatus,
} from './alignment.js';
import { execute, type Command } from './commands.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import type { PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import {
  REVIEW_FINDING_KINDS,
  type ReviewFinding,
  type ReviewFindingKind,
  type ReviewFindingStatus,
  type ReviewPacketFalsification,
} from './review.js';
import type {
  AcceptanceResult,
  CriterionStatus,
  Evidence,
  ProjectState,
  ProposalDiffSummary,
} from './types.js';

/** 核对上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const AUDIT_CONTEXT_SCHEMA_VERSION = 'audit-context/v1' as const;

/** 核对草案协议版本。 */
export const AUDIT_DRAFT_SCHEMA_VERSION = 'audit-draft/v1' as const;

/** 一份草案最多多少条评估：与 record_proposal 内嵌命令上限一致。 */
export const AUDIT_ASSESSMENT_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 草案 reason 上限；同时作为提案原因，实际落库还须满足提案的 500 字上限。 */
export const AUDIT_REASON_LIMIT = 2000;

/** 单条评估说明上限。 */
export const AUDIT_NOTE_LIMIT = 2000;

/** 草案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const AUDIT_INTENT_LIMIT = 2000;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const AUDIT_PROPOSAL_REASON_LIMIT = 500;

/** 注入 diff 工件的每提交字符上限。 */
export const AUDIT_DIFF_COMMIT_LIMIT = 20000;

/** 一次核对上下文中所有 diff 工件的总量字符上限。 */
export const AUDIT_DIFF_TOTAL_LIMIT = 100000;

/**
 * 旧的单工件上限；等价于每提交上限，保留导出以兼容既有调用方。
 * @deprecated 使用 AUDIT_DIFF_COMMIT_LIMIT。
 */
export const AUDIT_DIFF_LIMIT = AUDIT_DIFF_COMMIT_LIMIT;

/** 核对结论：通过 / 驳回；与 record_review 的 verdict 同一词表。 */
export type AuditVerdict = 'approve' | 'reject';

export const AUDIT_VERDICTS: readonly AuditVerdict[] = ['approve', 'reject'];

/** 单条评估的核对结论。 */
export type AuditAssessmentVerdict = 'supported' | 'weak' | 'contradicted' | 'unverifiable';

export const AUDIT_ASSESSMENT_VERDICTS: readonly AuditAssessmentVerdict[] = [
  'supported',
  'weak',
  'contradicted',
  'unverifiable',
];

/**
 * 固定映射：核对结论 → record_review 发现状态。
 * 这里只做协议搬运，不判断条件是否真的满足。
 */
export const AUDIT_ASSESSMENT_FINDING_STATUS: Record<
  AuditAssessmentVerdict,
  ReviewFindingStatus
> = {
  supported: 'pass',
  weak: 'concern',
  contradicted: 'fail',
  unverifiable: 'blocked',
};

// ---------------------------------------------------------------------------
// 启发式提示：固定 code 顺序，只指出注意力，不做结论、不改门禁
// ---------------------------------------------------------------------------

/**
 * 提示 code 的固定顺序；hints 数组按这个顺序输出。
 *
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 */
export const AUDIT_HINT_CODES = [
  'no_evidence',
  'no_check',
  'check_failed',
  'check_stale',
  'evidence_before_change',
  'check_before_change',
  'diff_unavailable',
  'supported_without_citation',
] as const;

export type AuditHintCode = (typeof AUDIT_HINT_CODES)[number];

/**
 * 一条启发式提示。
 *
 * heuristic 恒为 true：这是确定性的注意力提示，不是审查结论；
 * hints 不改变任何条件 / 证据 / 状态，也不进入任何门禁或提案校验。
 */
export interface AuditContextHint {
  code: AuditHintCode;
  heuristic: true;
  /** 人读说明：命中了什么。 */
  message: string;
  /** 关闭方式：建议动作，不是自动执行。 */
  closeHint: string;
  /** 相关稳定 id（条件 / 发现 / commit），去重后固定排序。 */
  refs: string[];
}

/** 每个 code 固定的关闭方式；不在提示里生成自由文本，保证可复现。 */
export const AUDIT_HINT_CLOSE_HINTS: Readonly<Record<AuditHintCode, string>> = {
  no_evidence: '补充该条件的证据：rdhub evidence add 或在核对草案中引用现有证据。',
  no_check: '记录一次检查：rdhub check <事项> <条件> -- <命令>；草案只能引用已存的检查。',
  check_failed: '先修复失败原因并重新检查；草案不能把失败的检查当作 supported 依据。',
  check_stale: '条件已重置或事项已重开：重新检查后再核对，旧检查结论不再可信。',
  evidence_before_change: '证据早于最近改动：确认改动后证据仍有效，必要时补交新证据或重新检查。',
  check_before_change: '检查早于最近改动：在最新改动上重新检查，再引用检查 revision。',
  diff_unavailable: '确认本地仓库与 commit：rdhub local path <目录>，并确认该改动已提交、可读取。',
  supported_without_citation: 'supported 评估必须引用事实：证据 / 改动 / 最新检查 revision；先补引用或改判。',
};

const AUDIT_HINT_MESSAGES: Readonly<Record<AuditHintCode, string>> = {
  no_evidence: '必要条件没有关联证据',
  no_check: '必要条件没有检查记录',
  check_failed: '最新检查未通过',
  check_stale: '最新检查已过期',
  evidence_before_change: '证据早于最近改动',
  check_before_change: '检查早于最近改动',
  diff_unavailable: 'diff 工件不可用',
  supported_without_citation: 'supported 但没有事实引用',
};

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

// ---------------------------------------------------------------------------
// diff 工件：调用方注入文本，core 只负责确定性截断
// ---------------------------------------------------------------------------

/**
 * 可用的 diff 工件：text 已按预算截断。
 *
 * - originalLength 是读取时的原长（截断前）；
 * - keptLength 是 text 的实际长度；
 * - truncated 为 true 时 originalLength > keptLength，截断永远可解释。
 */
export interface AuditArtifactAvailable {
  text: string;
  truncated: boolean;
  originalLength: number;
  keptLength: number;
}

/** 不可用的 diff 工件：必须给出原因（非 git 仓库 / 未知 commit / 未注入…）。 */
export interface AuditArtifactUnavailable {
  unavailable: string;
}

export type AuditArtifactInput = AuditArtifactAvailable | AuditArtifactUnavailable;

/**
 * 纯函数：把 diff 文本截断到 limit 字符（保留开头，diff 从文件头开始读）。
 *
 * limit 必须是正整数；返回值显式带上 truncated / originalLength / keptLength，
 * 让「截断」可解释，而不是静默丢内容。
 */
export function capAuditDiff(text: string, limit: number): AuditArtifactAvailable {
  if (typeof text !== 'string') {
    throw invalid('diff 文本必须是字符串', { textType: typeof text });
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalid(`diff 上限必须是正整数：${String(limit)}`, { limit });
  }
  const originalLength = text.length;
  const truncated = originalLength > limit;
  const kept = truncated ? text.slice(0, limit) : text;
  return {
    text: kept,
    truncated,
    originalLength,
    keptLength: kept.length,
  };
}

/** 单次核对上下文的 diff 预算；省略项使用默认常量。 */
export interface AuditDiffBudget {
  /** 每个 commit 的上限；默认 AUDIT_DIFF_COMMIT_LIMIT。 */
  commitLimit?: number;
  /** 所有 commit 合计的上限；默认 AUDIT_DIFF_TOTAL_LIMIT。 */
  totalLimit?: number;
}

/** 一个工件按预算截断后的结果；keptLength 供调用方扣减总量。 */
export interface AuditDiffBudgeted {
  artifact: AuditArtifactInput;
  keptLength: number;
}

function positiveLimit(value: number | undefined, fallback: number, field: string): number {
  const limit = value ?? fallback;
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalid(`${field} 必须是正整数：${String(limit)}`, { field, limit });
  }
  return limit;
}

/**
 * 纯函数：按每提交上限与剩余总量预算截断一个已注入的 diff 工件。
 *
 * - 不可用工件原样返回，keptLength 为 0，不消耗预算；
 * - 可用工件的 text 最多保留 min(commitLimit, remaining) 个字符；
 * - truncated 合并注入时的截断标记与本次截断；originalLength 保持注入时的原长，
 *   keptLength 是本次实际保留的长度：截断永远可解释，不静默。
 */
export function budgetAuditDiff(
  artifact: AuditArtifactInput,
  commitLimit: number,
  remaining: number,
): AuditDiffBudgeted {
  if (!Number.isInteger(commitLimit) || commitLimit < 1) {
    throw invalid(`每提交 diff 上限必须是正整数：${String(commitLimit)}`, { commitLimit });
  }
  if (!Number.isInteger(remaining) || remaining < 0) {
    throw invalid(`剩余 diff 预算必须是非负整数：${String(remaining)}`, { remaining });
  }
  if ('unavailable' in artifact) return { artifact, keptLength: 0 };
  const allowance = Math.min(commitLimit, remaining);
  const text =
    artifact.text.length > allowance ? artifact.text.slice(0, allowance) : artifact.text;
  return {
    artifact: {
      text,
      truncated: artifact.truncated || text.length < artifact.text.length,
      originalLength: artifact.originalLength,
      keptLength: text.length,
    },
    keptLength: text.length,
  };
}

// ---------------------------------------------------------------------------
// audit-context/v1：只读投影
// ---------------------------------------------------------------------------

/** 事项事实：目标摘要 + 是否可开工 + 验收结论，全部来自 brief/v1。 */
export interface AuditContextItem {
  target: BriefTarget;
  ready: boolean;
  acceptance: AcceptanceResult;
}

/** 版本承诺：预期来自 brief/v1，对账子句原样来自 alignment/v1。 */
export interface AuditContextVersion {
  id: string;
  name: string;
  delivery: string;
  expectation: string | null;
  commitment: BriefContextExpectation | null;
  status: AlignmentStatus;
  staleReasons: AlignmentStaleReason[];
  clauses: AlignmentClauseView[];
  counts: AlignmentCounts;
}

/**
 * 单条必要条件的核对输入。
 *
 * - evidence 是条件关联证据的元信息（悬空 id 被忽略而不是猜测内容）；
 * - check 是最新检查，含已存的输出尾部（与 projectChecks 同一口径）；
 * - findings 是该条件的全部发现（finding/v1，含处置状态）；
 * - falsification 是 review/v1 的可证伪提示（启发式，不是结论）；
 * - changeIds 指向事项级改动，改动本身不区分条件。
 */
export interface AuditContextCriterion {
  id: string;
  description: string;
  required: boolean;
  status: CriterionStatus;
  evidenceIds: string[];
  evidence: BriefEvidence[];
  check: CriterionCheck;
  findings: FindingRecord[];
  falsification: ReviewPacketFalsification | null;
  changeIds: string[];
}

/** 一条事项改动 + 调用方注入的 diff 工件（可用或不可用原因显式）。 */
export interface AuditContextChange extends ChangeRecord {
  artifact: AuditArtifactInput;
}

/** 工件总览：数量固定，不因工件不可用而隐藏条目。 */
export interface AuditContextArtifacts {
  total: number;
  available: number;
  unavailable: number;
  truncated: number;
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface AuditDraftContract {
  schemaVersion: typeof AUDIT_DRAFT_SCHEMA_VERSION;
  verdicts: readonly AuditVerdict[];
  assessmentVerdicts: readonly AuditAssessmentVerdict[];
  kinds: readonly ReviewFindingKind[];
  mapping: Record<AuditAssessmentVerdict, ReviewFindingStatus>;
  limits: {
    assessments: number;
    reason: number;
    note: number;
    intent: number;
    proposalReason: number;
    evidenceIdsPerAssessment: number;
    changeIdsPerAssessment: number;
  };
  fields: string;
  assessmentFields: string;
  item: string;
  propose: string;
  proposeWrite: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 边界声明：上下文只读，草案只做结构与引用校验。 */
export interface AuditContextBoundary {
  readOnly: true;
  /** 上下文本身不写任何东西。 */
  writes: readonly [];
  clock: string;
  facts: string;
  artifacts: string;
  hints: string;
  draft: string;
  apply: string;
  conclusion: string;
}

/** audit-context/v1 固定输出。 */
export interface AuditContext {
  schemaVersion: typeof AUDIT_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  item: AuditContextItem;
  version: AuditContextVersion | null;
  criteria: AuditContextCriterion[];
  changes: AuditContextChange[];
  /** 启发式提示：按 AUDIT_HINT_CODES 固定顺序，每条 heuristic: true；不是审查结论。 */
  hints: AuditContextHint[];
  artifacts: AuditContextArtifacts;
  draft: AuditDraftContract;
  boundary: AuditContextBoundary;
}

export interface BuildAuditContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略，保证与树 / 汇报口径一致。 */
  derived?: DerivedOptions;
  /** 调用方读取并注入的版本 Q&A；core 只保留已确认且属于当前版本的条目。 */
  versionQa?: readonly BriefVersionQa[];
  /**
   * 调用方读取并注入的 diff 工件：key 是改动 commit。
   * 缺失的 commit 显式标记不可用；core 不运行 git。
   */
  artifacts?: Record<string, AuditArtifactInput>;
  /** 每提交与总量预算；省略时使用 AUDIT_DIFF_COMMIT_LIMIT / AUDIT_DIFF_TOTAL_LIMIT。 */
  diffBudget?: AuditDiffBudget;
}

function draftContractOf(): AuditDraftContract {
  return {
    schemaVersion: AUDIT_DRAFT_SCHEMA_VERSION,
    verdicts: AUDIT_VERDICTS,
    assessmentVerdicts: AUDIT_ASSESSMENT_VERDICTS,
    kinds: REVIEW_FINDING_KINDS,
    mapping: { ...AUDIT_ASSESSMENT_FINDING_STATUS },
    limits: {
      assessments: AUDIT_ASSESSMENT_LIMIT,
      reason: AUDIT_REASON_LIMIT,
      note: AUDIT_NOTE_LIMIT,
      intent: AUDIT_INTENT_LIMIT,
      proposalReason: AUDIT_PROPOSAL_REASON_LIMIT,
      evidenceIdsPerAssessment: 1,
      changeIdsPerAssessment: 1,
    },
    fields: 'item / reason / verdict / assessments / intent? / baselineRevision? / proposalId? / planId?',
    assessmentFields:
      'criterionId / verdict / kind?（contradicted 必填）/ note / evidenceIds? / changeIds? / checkRevision?',
    item: 'item：事项 id 或唯一名称；只核对事项（系统 / 版本条件不在本草案内）。',
    propose:
      'rdhub audit propose --from <文件> --dry-run：解析草案、校验引用并预演；不落库。',
    proposeWrite:
      'rdhub audit propose --from <文件>：只记录一条 record_proposal（plan.proposed），内嵌唯一一条 record_review。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用，追加 review.recorded。',
    readBack: 'rdhub findings --status open：读回非 supported 评估生成的发现与引用。',
  };
}

function boundaryOf(): AuditContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '事项 / 版本承诺来自 brief/v1，条件 / 检查 / 发现 / 可证伪提示来自 review/v1，改动来自 change/v1，发现来自 finding/v1，对账子句来自 alignment/v1；本包不重算规则。检查输出只用 record_check 已存的尾部，不重跑命令。',
    artifacts:
      'diff 工件由调用方读取并注入（Record<commit, AuditArtifactInput>）；core 不运行 git。每提交与总量都有上限，截断显式给出 truncated / originalLength / keptLength；缺失或不可用时显式给出原因。',
    hints:
      '提示按 AUDIT_HINT_CODES 固定顺序汇总既有事实，每条 heuristic: true 并带 closeHint；是启发式信号，不是审查结论，不改变任何门禁。',
    draft: '草案只校验结构与引用；领域语义由命令层 execute / checkPlan / simulatePlan 校验。',
    apply: 'audit propose 只写提案；批准与应用是独立步骤，应用前事项 / 条件 / 其余实体不变。',
    conclusion: '核对是输入，不是审查结论：上下文只提供事实与线索，结论只能通过提案落成 review.recorded。',
  };
}

function toAuditEvidence(evidence: {
  id: string;
  uri: string;
  description: string;
  criterionIds: string[];
  createdAt: string;
}): BriefEvidence {
  return {
    id: evidence.id,
    uri: evidence.uri,
    description: evidence.description,
    criterionIds: [...evidence.criterionIds],
    createdAt: evidence.createdAt,
  };
}

function artifactSummary(changes: readonly AuditContextChange[]): AuditContextArtifacts {
  let available = 0;
  let truncated = 0;
  for (const change of changes) {
    if ('unavailable' in change.artifact) continue;
    available += 1;
    if (change.artifact.truncated) truncated += 1;
  }
  return {
    total: changes.length,
    available,
    unavailable: changes.length - available,
    truncated,
  };
}

/** 解析时间；不可解析返回 null，绝不猜测先后。 */
function timeOf(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** 可解析时间的最大值；全部不可解析时为 null。 */
function latestTime(values: readonly string[]): number | null {
  let latest: number | null = null;
  for (const value of values) {
    const at = timeOf(value);
    if (at === null) continue;
    latest = latest === null ? at : Math.max(latest, at);
  }
  return latest;
}

function sortedRefs(refs: Iterable<string>): string[] {
  return [...new Set(refs)].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

/**
 * 生成启发式提示。
 *
 * 纯函数、只读：
 * - 每个 code 最多一条，顺序严格按 AUDIT_HINT_CODES；
 * - refs 去重后固定排序，同一 revision 输出一致；
 * - 只汇总既有事实（证据 / 检查 / 改动 / 工件 / 发现），不修改状态，也不判断条件是否真的满足。
 */
function buildAuditHints(
  criteria: readonly AuditContextCriterion[],
  changes: readonly AuditContextChange[],
): AuditContextHint[] {
  const refsByCode = new Map<AuditHintCode, Set<string>>();
  const add = (code: AuditHintCode, ref: string): void => {
    const refs = refsByCode.get(code) ?? new Set<string>();
    refs.add(ref);
    refsByCode.set(code, refs);
  };
  const latestChangeAt = timeOf(changes[0]?.recordedAt ?? null);

  for (const criterion of criteria) {
    const check = criterion.check;
    if (criterion.evidence.length === 0) add('no_evidence', criterion.id);
    if (check.outcome === 'none') add('no_check', criterion.id);
    if (check.outcome === 'fail') add('check_failed', criterion.id);
    if (check.outcome === 'stale') add('check_stale', criterion.id);

    const evidenceAt = latestTime(criterion.evidence.map((entry) => entry.createdAt));
    if (evidenceAt !== null && latestChangeAt !== null && evidenceAt < latestChangeAt) {
      add('evidence_before_change', criterion.id);
    }
    const checkAt = timeOf(check.occurredAt);
    if (checkAt !== null && latestChangeAt !== null && checkAt < latestChangeAt) {
      add('check_before_change', criterion.id);
    }

    // 已落库的 pass 发现没有任何事实引用，或条件声称满足却没有证据 / 检查。
    for (const finding of criterion.findings) {
      if (
        finding.findingStatus === 'pass' &&
        finding.evidenceId === null &&
        finding.changeId === null
      ) {
        add('supported_without_citation', finding.findingId);
      }
    }
    if (
      criterion.status === 'met' &&
      criterion.evidence.length === 0 &&
      check.revision === null
    ) {
      add('supported_without_citation', criterion.id);
    }
  }

  for (const change of changes) {
    if ('unavailable' in change.artifact) add('diff_unavailable', change.commit);
  }

  return AUDIT_HINT_CODES.filter((code) => (refsByCode.get(code)?.size ?? 0) > 0).map((code) => {
    const refs = sortedRefs(refsByCode.get(code)!);
    return {
      code,
      heuristic: true,
      message: `${AUDIT_HINT_MESSAGES[code]}：${refs.join('、')}`,
      closeHint: AUDIT_HINT_CLOSE_HINTS[code],
      refs,
    };
  });
}

/**
 * 构建 audit-context/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致，不产生事件。
 * 事项解析失败（不存在、已删除、重名）由 brief/v1 直接抛 DomainError，不猜目标。
 */
export function buildAuditContext(
  state: ProjectState,
  target: string,
  options: BuildAuditContextOptions,
): AuditContext {
  const brief = buildWorkBrief(state, target, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });
  const item = state.items[brief.target.id];
  if (item === undefined) {
    throw new DomainError('INVARIANT_VIOLATION', `开工包事项不存在：${brief.target.id}`, {
      itemId: brief.target.id,
    });
  }
  const packet = buildReviewPacket(state, brief.target.id, {
    generatedAt: options.generatedAt,
  });

  const checkById = new Map(
    projectChecks(state, brief.target.id).map((check) => [check.criterionId, check]),
  );
  const falsificationById = new Map(
    packet.falsification.map((entry) => [entry.criterionId, entry]),
  );
  const itemChanges = projectChanges(state).filter((change) => change.itemId === brief.target.id);
  const itemFindings = projectFindings(state).filter(
    (finding) => finding.itemId === brief.target.id,
  );
  const injected = options.artifacts ?? {};
  const commitLimit = positiveLimit(
    options.diffBudget?.commitLimit,
    AUDIT_DIFF_COMMIT_LIMIT,
    'diffBudget.commitLimit',
  );
  const totalLimit = positiveLimit(
    options.diffBudget?.totalLimit,
    AUDIT_DIFF_TOTAL_LIMIT,
    'diffBudget.totalLimit',
  );
  let remainingDiff = totalLimit;

  const changes: AuditContextChange[] = itemChanges.map((change) => {
    const budgeted = budgetAuditDiff(
      injected[change.commit] ?? {
        unavailable: `未注入 commit ${change.commit} 的 diff 工件`,
      },
      commitLimit,
      remainingDiff,
    );
    remainingDiff -= budgeted.keptLength;
    return {
      ...change,
      files: change.files.map((file) => ({ ...file })),
      stats: { ...change.stats },
      actor: { ...change.actor },
      artifact: budgeted.artifact,
    };
  });
  const changeIds = changes.map((change) => change.changeId);

  const criteria: AuditContextCriterion[] = item.criteria
    .filter((criterion) => criterion.required)
    .map((criterion) => {
      const check = checkById.get(criterion.id);
      if (check === undefined) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          `projectChecks 缺少条件：${criterion.id}`,
          { itemId: item.id, criterionId: criterion.id },
        );
      }
      const evidence = criterion.evidenceIds
        .map((evidenceId) => item.evidence.find((entry) => entry.id === evidenceId))
        .filter((entry): entry is Evidence => entry !== undefined)
        .map(toAuditEvidence);
      return {
        id: criterion.id,
        description: criterion.description,
        required: criterion.required,
        status: criterion.status,
        evidenceIds: [...criterion.evidenceIds],
        evidence,
        check,
        findings: itemFindings.filter((finding) => finding.criterionId === criterion.id),
        falsification: falsificationById.get(criterion.id) ?? null,
        changeIds: [...changeIds],
      };
    });

  const versionId = containingVersionId(state, brief.target.id);
  let version: AuditContextVersion | null = null;
  if (versionId !== null) {
    const record = state.versions[versionId];
    if (record === undefined) {
      throw new DomainError('INVARIANT_VIOLATION', `版本不存在：${versionId}`, {
        versionId,
      });
    }
    const alignment = buildAlignment(state, versionId, {
      generatedAt: options.generatedAt,
    });
    version = {
      id: record.id,
      name: record.name,
      delivery: record.description,
      expectation: alignment.version.expectation,
      commitment: brief.context.expectation,
      status: alignment.status,
      staleReasons: [...alignment.staleReasons],
      clauses: alignment.clauses,
      counts: alignment.counts,
    };
  }

  return {
    schemaVersion: AUDIT_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    item: {
      target: brief.target,
      ready: brief.ready,
      acceptance: brief.acceptance,
    },
    version,
    criteria,
    changes,
    hints: buildAuditHints(criteria, changes),
    artifacts: artifactSummary(changes),
    draft: draftContractOf(),
    boundary: boundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// audit-draft/v1：结构校验 + 引用校验 + 命令映射
// ---------------------------------------------------------------------------

/** 一条评估：结论由 verdict 表达，kind 只在需要解释发现类型时给出。 */
export interface AuditAssessmentDraft {
  criterionId: string;
  verdict: AuditAssessmentVerdict;
  /** contradicted 必填；其余可选。 */
  kind?: ReviewFindingKind;
  note: string;
  /** 该条件现有的证据 id；T1 每条发现只带一个引用，最多 1 个。 */
  evidenceIds?: string[];
  /** 该事项现有的改动 id；T1 每条发现只带一个引用，最多 1 个。 */
  changeIds?: string[];
  /** 必须是该条件最新的检查 revision。 */
  checkRevision?: number;
}

/** 草案信封：只描述要提交什么，不描述领域规则。 */
export interface AuditDraft {
  item: string;
  reason: string;
  verdict: AuditVerdict;
  assessments: AuditAssessmentDraft[];
  intent?: string;
  baselineRevision?: number;
  proposalId?: string;
  planId?: string;
}

const DRAFT_FIELDS = [
  'item',
  'reason',
  'verdict',
  'assessments',
  'intent',
  'baselineRevision',
  'proposalId',
  'planId',
] as const;

const ASSESSMENT_FIELDS = [
  'criterionId',
  'verdict',
  'kind',
  'note',
  'evidenceIds',
  'changeIds',
  'checkRevision',
] as const;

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
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredText(record, key, field, limit);
}

function optionalRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('baselineRevision 必须是非负整数', { field: 'baselineRevision', value });
  }
  return value;
}

/** 引用列表：T1 只允许 0..1 个；去空白、拒绝空串与重复。 */
function optionalIdList(
  record: Record<string, unknown>,
  key: string,
  field: string,
): string[] | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  if (value.length === 0) {
    throw invalid(`${field} 不能为空数组`, { field });
  }
  if (value.length > 1) {
    throw invalid(`${field} 最多 1 个（record_review 每条发现只带一个引用）`, {
      field,
      count: value.length,
    });
  }
  const seen = new Set<string>();
  return value.map((entry, index) => {
    if (typeof entry !== 'string') {
      throw invalid(`${field}[${index}] 必须是字符串`, { field, index });
    }
    const text = entry.trim();
    if (text.length === 0) {
      throw invalid(`${field}[${index}] 不能为空`, { field, index });
    }
    if (seen.has(text)) {
      throw new DomainError('DUPLICATE', `${field} 重复：${text}`, { field, id: text });
    }
    seen.add(text);
    return text;
  });
}

function optionalCheckRevision(record: Record<string, unknown>): number | undefined {
  const value = record['checkRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('checkRevision 必须是非负整数', { field: 'checkRevision', value });
  }
  return value;
}

function parseAssessment(value: unknown, index: number): AuditAssessmentDraft {
  const field = `assessments[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, ASSESSMENT_FIELDS, field);

  const criterionId = requiredText(record, 'criterionId', `${field}.criterionId`);
  const verdict = record['verdict'];
  if (
    typeof verdict !== 'string' ||
    !(AUDIT_ASSESSMENT_VERDICTS as readonly string[]).includes(verdict)
  ) {
    throw invalid(
      `${field}.verdict 非法：${String(verdict)}（可选 ${AUDIT_ASSESSMENT_VERDICTS.join(' / ')}）`,
      { field: `${field}.verdict`, verdict },
    );
  }
  let kind: ReviewFindingKind | undefined;
  if (record['kind'] !== undefined) {
    const rawKind = record['kind'];
    if (
      typeof rawKind !== 'string' ||
      !(REVIEW_FINDING_KINDS as readonly string[]).includes(rawKind)
    ) {
      throw invalid(
        `${field}.kind 非法：${String(rawKind)}（可选 ${REVIEW_FINDING_KINDS.join(' / ')}）`,
        { field: `${field}.kind`, kind: rawKind },
      );
    }
    kind = rawKind as ReviewFindingKind;
  }
  if (verdict === 'contradicted' && kind === undefined) {
    throw invalid(`${field}：contradicted 评估必须给出 kind`, {
      field: `${field}.kind`,
      criterionId,
    });
  }
  const note = requiredText(record, 'note', `${field}.note`, AUDIT_NOTE_LIMIT);
  const evidenceIds = optionalIdList(record, 'evidenceIds', `${field}.evidenceIds`);
  const changeIds = optionalIdList(record, 'changeIds', `${field}.changeIds`);
  const checkRevision = optionalCheckRevision(record);

  return {
    criterionId,
    verdict: verdict as AuditAssessmentVerdict,
    ...(kind === undefined ? {} : { kind }),
    note,
    ...(evidenceIds === undefined ? {} : { evidenceIds }),
    ...(changeIds === undefined ? {} : { changeIds }),
    ...(checkRevision === undefined ? {} : { checkRevision }),
  };
}

/**
 * 解析 audit-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限 / 内部一致性校验：
 * - 未知字段、缺字段、类型错误一律 INVALID_ARGUMENT；
 * - 同一条件重复评估是 DUPLICATE；
 * - approve 不允许 contradicted；reject 至少要有一条非 supported 评估；
 * - 条件是否存在、证据 / 改动归属、检查 revision 等需要 state 的引用，
 *   由 buildAuditProposalCommand 复用命令层与既有投影校验。
 */
export function parseAuditDraft(value: unknown): AuditDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');

  const item = requiredText(record, 'item', 'item');
  const reason = requiredText(record, 'reason', 'reason', AUDIT_REASON_LIMIT);
  const verdict = record['verdict'];
  if (verdict !== 'approve' && verdict !== 'reject') {
    throw invalid(`verdict 非法：${String(verdict)}（可选 approve / reject）`, {
      field: 'verdict',
      verdict,
    });
  }
  const intent = optionalText(record, 'intent', 'intent', AUDIT_INTENT_LIMIT);
  const baselineRevision = optionalRevision(record);
  const proposalId = optionalText(record, 'proposalId', 'proposalId');
  const planId = optionalText(record, 'planId', 'planId');

  const rawAssessments = record['assessments'];
  if (!Array.isArray(rawAssessments)) {
    throw invalid('assessments 必须是数组', { field: 'assessments' });
  }
  if (rawAssessments.length === 0) {
    throw invalid('assessments 不能为空：至少 1 条评估', { field: 'assessments' });
  }
  if (rawAssessments.length > AUDIT_ASSESSMENT_LIMIT) {
    throw invalid(`assessments 不能超过 ${AUDIT_ASSESSMENT_LIMIT} 条：${rawAssessments.length}`, {
      field: 'assessments',
      count: rawAssessments.length,
      limit: AUDIT_ASSESSMENT_LIMIT,
    });
  }
  const assessments = rawAssessments.map(parseAssessment);
  const seen = new Set<string>();
  for (const assessment of assessments) {
    if (seen.has(assessment.criterionId)) {
      throw new DomainError('DUPLICATE', `同一验收条件重复评估：${assessment.criterionId}`, {
        criterionId: assessment.criterionId,
      });
    }
    seen.add(assessment.criterionId);
  }

  if (verdict === 'approve') {
    const contradicted = assessments.filter(
      (assessment) => assessment.verdict === 'contradicted',
    );
    if (contradicted.length > 0) {
      throw invalid(
        `approve 不能携带 contradicted 评估：${contradicted
          .map((assessment) => assessment.criterionId)
          .join('、')}`,
        { criterionIds: contradicted.map((assessment) => assessment.criterionId) },
      );
    }
  }
  if (verdict === 'reject') {
    const challenged = assessments.filter(
      (assessment) => assessment.verdict !== 'supported',
    );
    if (challenged.length === 0) {
      throw invalid('reject 至少要有一条非 supported 评估', { field: 'assessments' });
    }
  }

  return {
    item,
    reason,
    verdict,
    assessments,
    ...(intent === undefined ? {} : { intent }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
  };
}

/**
 * 校验草案里需要 state 的引用：
 * - criterionId 必须是目标事项现有的条件；
 * - evidenceIds 必须属于该条件；
 * - changeIds 必须是该事项现有的改动；
 * - checkRevision 必须是该条件最新的检查 revision；
 * - approve 不允许必要条件的 unverifiable。
 *
 * 只读，不修改 state；其它领域语义仍由命令层 execute 校验。
 */
export function assertAuditDraftReferences(
  state: ProjectState,
  brief: Pick<WorkBrief, 'target' | 'criteria'>,
  draft: AuditDraft,
): void {
  const item = state.items[brief.target.id];
  if (item === undefined) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在：${brief.target.id}`, {
      itemId: brief.target.id,
    });
  }
  const criteria = new Map(brief.criteria.map((criterion) => [criterion.id, criterion]));
  const checks = new Map(
    projectChecks(state, item.id).map((check) => [check.criterionId, check]),
  );
  const changes = new Map(
    projectChanges(state)
      .filter((change) => change.itemId === item.id)
      .map((change) => [change.changeId, change]),
  );

  draft.assessments.forEach((assessment, index) => {
    const criterion = criteria.get(assessment.criterionId);
    if (criterion === undefined) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `验收条件不存在：${assessment.criterionId}（事项 ${item.id}）`,
        { itemId: item.id, criterionId: assessment.criterionId, assessmentIndex: index },
      );
    }

    for (const evidenceId of assessment.evidenceIds ?? []) {
      const evidence = item.evidence.find((entry) => entry.id === evidenceId);
      if (evidence === undefined) {
        throw new DomainError('NODE_NOT_FOUND', `证据不存在：${evidenceId}`, {
          itemId: item.id,
          criterionId: assessment.criterionId,
          evidenceId,
          assessmentIndex: index,
        });
      }
      if (!criterion.evidenceIds.includes(evidenceId)) {
        throw invalid(`证据不属于该条件：${evidenceId}（条件 ${assessment.criterionId}）`, {
          itemId: item.id,
          criterionId: assessment.criterionId,
          evidenceId,
          assessmentIndex: index,
        });
      }
    }

    for (const changeId of assessment.changeIds ?? []) {
      if (!changes.has(changeId)) {
        throw new DomainError('NODE_NOT_FOUND', `改动不存在：${changeId}`, {
          itemId: item.id,
          criterionId: assessment.criterionId,
          changeId,
          assessmentIndex: index,
        });
      }
    }

    if (assessment.checkRevision !== undefined) {
      const check = checks.get(assessment.criterionId);
      if (check === undefined || check.revision === null) {
        throw invalid(`该条件没有检查记录，不能引用 checkRevision：${assessment.criterionId}`, {
          itemId: item.id,
          criterionId: assessment.criterionId,
          checkRevision: assessment.checkRevision,
          assessmentIndex: index,
        });
      }
      if (check.revision !== assessment.checkRevision) {
        throw invalid(
          `checkRevision 不是最新检查：引用 ${assessment.checkRevision}，最新 ${check.revision}（条件 ${assessment.criterionId}）`,
          {
            itemId: item.id,
            criterionId: assessment.criterionId,
            checkRevision: assessment.checkRevision,
            latestCheckRevision: check.revision,
            assessmentIndex: index,
          },
        );
      }
      if (check.outcome === 'stale') {
        throw invalid(
          `checkRevision 指向已过期的检查：${assessment.criterionId} revision ${assessment.checkRevision}；重新检查后再核对`,
          {
            itemId: item.id,
            criterionId: assessment.criterionId,
            checkRevision: assessment.checkRevision,
            checkOutcome: check.outcome,
            assessmentIndex: index,
          },
        );
      }
    }

    // supported 是「有事实支持」的结论：存在可引用事实时必须至少引用一个，
    // 防止 AI 引用自己没看过的事实。没有任何可引用事实的简单事项保持可用。
    if (assessment.verdict === 'supported') {
      const cited =
        (assessment.evidenceIds?.length ?? 0) > 0 ||
        (assessment.changeIds?.length ?? 0) > 0 ||
        assessment.checkRevision !== undefined;
      const hasCitableFact =
        criterion.evidenceIds.length > 0 ||
        (checks.get(assessment.criterionId)?.revision ?? null) !== null ||
        changes.size > 0;
      if (!cited && hasCitableFact) {
        throw invalid(
          `supported 评估必须引用至少一个事实：evidenceIds / changeIds / checkRevision（条件 ${assessment.criterionId}）`,
          {
            itemId: item.id,
            criterionId: assessment.criterionId,
            assessmentIndex: index,
          },
        );
      }
    }

    if (
      draft.verdict === 'approve' &&
      assessment.verdict === 'unverifiable' &&
      criterion.required
    ) {
      throw invalid(
        `approve 不允许必要条件的 unverifiable 评估：${assessment.criterionId}`,
        { itemId: item.id, criterionId: assessment.criterionId, assessmentIndex: index },
      );
    }
  });
}

/** 草案 → 唯一一条 record_review；只做字段搬运。 */
function auditDraftReviewCommand(
  itemId: string,
  draft: AuditDraft,
): Extract<Command, { type: 'record_review' }> {
  const findings: ReviewFinding[] = draft.assessments.map((assessment) => ({
    criterionId: assessment.criterionId,
    status: AUDIT_ASSESSMENT_FINDING_STATUS[assessment.verdict],
    kind: assessment.kind ?? 'other',
    ...(assessment.evidenceIds?.[0] === undefined
      ? {}
      : { evidenceId: assessment.evidenceIds[0] }),
    ...(assessment.changeIds?.[0] === undefined ? {} : { changeId: assessment.changeIds[0] }),
    note: assessment.note,
  }));
  return {
    type: 'record_review',
    itemId,
    verdict: draft.verdict,
    reason: draft.reason,
    findings,
  };
}

export interface BuildAuditProposalInput {
  /** 草案 JSON；结构见 AuditDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface AuditProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标事项。 */
  itemId: string;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildAuditProposalResult =
  | (AuditProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的唯一命令：record_review。 */
      reviewCommand: Extract<Command, { type: 'record_review' }>;
      diff: ProposalDiffSummary;
    })
  | (AuditProposalSummary & { ok: false });

/**
 * 把 audit-draft/v1 编译成一条 record_review，再落成一条 record_proposal。
 *
 * 分工：
 * - 结构由 parseAuditDraft 校验；
 * - 条件 / 证据 / 改动 / 检查 revision 引用由 assertAuditDraftReferences 校验；
 * - 事项活跃、条件归属、审查理由、approve 携带 fail / blocked 等领域规则由
 *   execute 复用命令层校验；
 * - 提案本身复用 buildRecordProposalCommand：既有 checkPlan 预演 + 事实 diff；
 * - baselineRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildAuditProposalCommand(
  state: ProjectState,
  input: BuildAuditProposalInput,
  context: CommandContext,
): BuildAuditProposalResult {
  const draft = parseAuditDraft(input.draft);
  // 复用 brief/v1 的事项解析：id 优先、唯一名称次之；不存在 / 已删除 / 重名都显式失败。
  const brief = buildWorkBrief(state, draft.item, { generatedAt: state.project.updatedAt });
  assertAuditDraftReferences(state, brief, draft);

  const reviewCommand = auditDraftReviewCommand(brief.target.id, draft);
  // 复用命令层校验：草案里的引用与状态只在 commands.ts 维护一套规则。
  execute(state, reviewCommand, context);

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
      itemId: brief.target.id,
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
    itemId: brief.target.id,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    reviewCommand,
    diff: built.diff,
  };
}
