/**
 * 风险复核与风险草案：把「处置过但没人复查」的风险和「写了却没人再碰」的
 * 假设变成可读、可写、可校验、只成案的只读输入与唯一写入路径。
 *
 * risk-review/v1 是只读投影：
 * - 每个风险只取最新一条处置，处置状态、过期与否复用 risk/v1 的口径；
 * - 处置后的活动计数按事件流计算，没有可比较的处置时显式 unknown，不按 0；
 * - 固定 signal code 与 severity，未知就是 unknown，不猜默认值；
 * - 假设分节同时投影 memory 假设（assumption/v1）与需求论证 assumption（含 falsify），
 *   只做交叉引用，不改任何一侧状态。
 *
 * risk-draft/v1 只做结构与引用存在性校验：
 * - 只允许 record_risk_disposition / record_assumption_review / record_inquiry；
 * - assumption 操作与 memory-draft/v1 同字段、同 eventId 证据规则（直接复用
 *   memory-review 的解析器，不复制第二套口径）；
 * - 领域语义（目标是否存在、是否已完成、baseline 是否过期…）全部交给命令层的
 *   execute / simulatePlan，不复制第二套规则。
 */
import {
  ASSUMPTION_EVIDENCE_MAX_LENGTH,
  projectAssumptions,
  type AssumptionEntry,
  type AssumptionReviewStatus,
  type AssumptionStatus,
} from './assumption.js';
import { containingVersionId } from './brief.js';
import { projectChecks } from './checks.js';
import type { Command } from './commands.js';
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import { openActionableFindingsFor } from './findings.js';
import {
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
} from './inquiry.js';
import {
  MEMORY_DRAFT_EVIDENCE_LIMIT,
  MEMORY_DRAFT_INTENT_LIMIT,
  MEMORY_OPERATION_REASON_LIMIT,
  MEMORY_PROPOSAL_REASON_LIMIT,
  assertDraftEvidenceEvents,
  assertDraftFields,
  assertUniqueDraftEvidence,
  assumptionInVersion,
  assumptionVersionId,
  draftIdArray,
  memoryEvidenceSuffix,
  optionalDraftText,
  parseAssumptionReviewFields,
  parseDraftObject,
  requiredDraftText,
  type EvidenceBearingDraftOperation,
} from './memory-review.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import { requirementEntriesOfVersion } from './requirement.js';
import {
  RISK_DISPOSITION_DECISIONS,
  RISK_REASON_MAX_LENGTH,
  currentRiskDisposition,
  isRiskReviewDate,
  riskToday,
  type RiskDispositionStatus,
} from './risk.js';
import type { CommandContext } from './runtime.js';
import {
  RISK_SEVERITIES,
  type ConclusionScope,
  type DomainEvent,
  type InquiryOptionInput,
  type InquiryScope,
  type LifecycleStatus,
  type ProjectState,
  type ProposalDiffSummary,
  type RiskDispositionDecision,
  type RiskSeverity,
  type RiskView,
  type VersionRecord,
} from './types.js';
import type { PlanCheckFinding } from './plan.js';

/** 风险复核协议版本；字段一旦发布就向后兼容，只能新增。 */
export const RISK_REVIEW_SCHEMA_VERSION = 'risk-review/v1' as const;

/** 风险草案协议版本；与复核输出合同使用同一个常量。 */
export const RISK_DRAFT_SCHEMA_VERSION = 'risk-draft/v1' as const;

/** 单节默认条目上限；--limit 可以收紧或放大。 */
export const RISK_REVIEW_LIMIT = 50;

/** 一份草案最多多少个操作：与 record_proposal 内嵌命令上限一致。 */
export const RISK_DRAFT_OPERATION_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 单个操作最多引用多少个事件；与 memory-draft/v1 同一口径。 */
export const RISK_DRAFT_EVIDENCE_LIMIT = MEMORY_DRAFT_EVIDENCE_LIMIT;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const RISK_PROPOSAL_REASON_LIMIT = MEMORY_PROPOSAL_REASON_LIMIT;

/** 单个操作 reason 上限；与 risk.disposition_recorded 的 reason 校验一致。 */
export const RISK_OPERATION_REASON_LIMIT = Math.min(
  RISK_REASON_MAX_LENGTH,
  MEMORY_OPERATION_REASON_LIMIT,
);

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const RISK_DRAFT_INTENT_LIMIT = MEMORY_DRAFT_INTENT_LIMIT;

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// 固定信号码：顺序、严重度与关闭提示都是协议的一部分
// ---------------------------------------------------------------------------

/**
 * 固定 signal code 顺序；每条风险的 signals 与聚合 hints 都按这个顺序输出。
 *
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 */
export const RISK_REVIEW_SIGNAL_CODES = [
  'risk_disposition_missing',
  'risk_disposition_expired',
  'risk_mitigation_unverified',
  'risk_check_failed',
  'risk_open_finding',
  'risk_related_item_completed',
  'risk_no_related_items',
  'assumption_untested',
  'assumption_refuted_still_active',
] as const;

export type RiskReviewSignalCode = (typeof RISK_REVIEW_SIGNAL_CODES)[number];

export type RiskReviewSignalSeverity = 'attention' | 'info';

/** 严重度是固定映射，不随条目状态或调用方参数变化。 */
export const RISK_REVIEW_SIGNAL_SEVERITY: Readonly<
  Record<RiskReviewSignalCode, RiskReviewSignalSeverity>
> = {
  risk_disposition_missing: 'attention',
  risk_disposition_expired: 'attention',
  risk_mitigation_unverified: 'attention',
  risk_check_failed: 'attention',
  risk_open_finding: 'attention',
  risk_related_item_completed: 'info',
  risk_no_related_items: 'info',
  assumption_untested: 'info',
  assumption_refuted_still_active: 'attention',
};

/** 每个 code 固定的关闭方式；不在信号里生成自由文本，保证可复现。 */
export const RISK_REVIEW_SIGNAL_CLOSE_HINTS: Readonly<Record<RiskReviewSignalCode, string>> = {
  risk_disposition_missing:
    '记录处置：rdhub risk dispose <风险> accept|mitigate|watch --reason <原因> [--review-at YYYY-MM-DD]。',
  risk_disposition_expired:
    '复核点已过期：重新记录处置并更新 --review-at，或在风险已可关闭时走 complete_node / cancel_node。',
  risk_mitigation_unverified:
    '处置后没有新的证据或检查：补充证据、跑验收检查，或把处置改成 accept / watch 并说明理由。',
  risk_check_failed:
    '验收检查失败：修复后重跑 rdhub check，或更新验收条件并说明原因。',
  risk_open_finding:
    '仍有未决发现：rdhub review resolve <发现> --resolution fixed|accepted|deferred|invalid --reason <原因>。',
  risk_related_item_completed:
    '关联事项已经完成：确认风险是否随之关闭（complete_node）或仍需要保留（补充处置）。',
  risk_no_related_items:
    '风险没有关联事项或目标：补 relatedItemIds，或确认它是项目级风险并在处置里写明影响范围。',
  assumption_untested:
    '假设尚未审查：rdhub memory review 查看后用 record_assumption_review（confirmed / refuted）审查，或撤回。',
  assumption_refuted_still_active:
    '被推翻的假设仍然有效：重新审查（record_assumption_review）或 retract_conclusion 撤回。',
};

/** 一条固定信号。 */
export interface RiskReviewSignal {
  code: RiskReviewSignalCode;
  severity: RiskReviewSignalSeverity;
  /** true 表示当前无法判定（例如没有可比较的处置），不是「计数为 0」。 */
  unknown: boolean;
  message: string;
  closeHint: string;
  /** 相关稳定 id（事项 / 发现 / 假设），去重后固定排序。 */
  refs: string[];
}

function signalOf(
  code: RiskReviewSignalCode,
  message: string,
  options: { unknown?: boolean; refs?: readonly string[] } = {},
): RiskReviewSignal {
  return {
    code,
    severity: RISK_REVIEW_SIGNAL_SEVERITY[code],
    unknown: options.unknown ?? false,
    message,
    closeHint: RISK_REVIEW_SIGNAL_CLOSE_HINTS[code],
    refs: [...new Set(options.refs ?? [])].sort(compareText),
  };
}

function signalsInOrder(signals: readonly RiskReviewSignal[]): RiskReviewSignal[] {
  const rank = new Map(RISK_REVIEW_SIGNAL_CODES.map((code, index) => [code, index]));
  return [...signals].sort(
    (left, right) => (rank.get(left.code) ?? 0) - (rank.get(right.code) ?? 0),
  );
}

function closeHintOf(signals: readonly RiskReviewSignal[]): string {
  const hints = [...new Set(signals.map((signal) => signal.closeHint))];
  return hints.length === 0 ? '无需动作。' : hints.join(' ');
}

// ---------------------------------------------------------------------------
// risk-review/v1：只读复核投影
// ---------------------------------------------------------------------------

/** 单节截断信息：total 是全量，kept 是实际输出。 */
export interface RiskReviewTruncation {
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export interface RiskReviewTruncations {
  risks: RiskReviewTruncation;
  assumptions: RiskReviewTruncation;
}

/** 本次复核实际生效的范围：version 为 null 表示全部版本。 */
export interface RiskReviewScope {
  versionId: string | null;
  versionName: string | null;
}

/** 最新处置的只读投影；没有处置时字段为 null / none。 */
export interface RiskReviewDisposition {
  dispositionId: string | null;
  decision: RiskDispositionDecision | null;
  reason: string | null;
  reviewAt: string | null;
  status: RiskDispositionStatus;
  /** 处置事件所在 revision；没有处置时为 null。 */
  revision: number | null;
  recordedAt: string | null;
}

/** 处置后的活动指标。 */
export type RiskReviewActivityMetric = 'evidence' | 'check' | 'change' | 'finding' | 'inquiry';

/**
 * 计数：number 是确定值，'unknown' 表示无法判定（没有可比较的处置）。
 * 未知绝不折叠成 0。
 */
export type RiskReviewActivityCount = number | 'unknown';

/** 处置后的活动计数；sinceRevision 为 null 时全部 unknown。 */
export interface RiskReviewActivityCounts {
  sinceRevision: number | null;
  evidence: RiskReviewActivityCount;
  check: RiskReviewActivityCount;
  change: RiskReviewActivityCount;
  finding: RiskReviewActivityCount;
  inquiry: RiskReviewActivityCount;
}

export interface RiskReviewRisk {
  riskId: string;
  name: string;
  status: LifecycleStatus;
  open: boolean;
  /** metadata.severity；缺失或非法时为 null（未知），不猜等级。 */
  severity: RiskSeverity | null;
  mitigation: string | null;
  relatedItemIds: string[];
  relatedGoalIds: string[];
  disposition: RiskReviewDisposition;
  counts: RiskReviewActivityCounts;
  signals: RiskReviewSignal[];
  closeHint: string;
}

/** 假设来源：memory 结论或版本需求论证。 */
export type RiskReviewAssumptionSource = 'memory' | 'requirement';

export type RiskReviewAssumptionStatus =
  | AssumptionStatus
  | 'retracted'
  | 'active'
  | 'superseded';

export interface RiskReviewAssumptionReview {
  status: AssumptionReviewStatus;
  reason: string | null;
  evidence: string | null;
  revision: number | null;
  reviewedAt: string;
}

export interface RiskReviewAssumption {
  source: RiskReviewAssumptionSource;
  /** memory 为 conclusionId；requirement 为 requirementId。 */
  id: string;
  text: string;
  status: RiskReviewAssumptionStatus;
  /** memory 的范围；requirement 固定为 version。 */
  scope: ConclusionScope | null;
  scopeId: string | null;
  versionId: string | null;
  /** 需求论证的可证伪条件；memory 假设为 null。 */
  falsify: string | null;
  /** memory 的最新审查；requirement 没有审查机制时为 null。 */
  latestReview: RiskReviewAssumptionReview | null;
  retracted: boolean;
  signals: RiskReviewSignal[];
  closeHint: string;
}

export interface RiskReviewRiskCounts {
  total: number;
  open: number;
  closed: number;
  /** 严重度分桶；未知严重度单独计数，不并入 low。 */
  severity: Record<RiskSeverity | 'unknown', number>;
}

export interface RiskReviewDispositionCounts {
  current: number;
  expired: number;
  none: number;
}

export interface RiskReviewAssumptionCounts {
  memory: {
    total: number;
    open: number;
    confirmed: number;
    refuted: number;
    retracted: number;
  };
  requirement: {
    total: number;
    active: number;
    superseded: number;
  };
}

export interface RiskReviewSignalCount {
  code: RiskReviewSignalCode;
  severity: RiskReviewSignalSeverity;
  count: number;
}

export interface RiskReviewCounts {
  risks: RiskReviewRiskCounts;
  dispositions: RiskReviewDispositionCounts;
  assumptions: RiskReviewAssumptionCounts;
  /** 固定 code 顺序；没有命中的 code 也保留 count 0。 */
  signals: RiskReviewSignalCount[];
}

/**
 * 聚合提示：按 signal code 汇总所有条目（含被截断的条目）。
 * heuristic 恒为 true：这是确定性的注意力提示，不是审查结论，也不进入门禁。
 */
export interface RiskReviewHint {
  code: RiskReviewSignalCode;
  severity: RiskReviewSignalSeverity;
  heuristic: true;
  count: number;
  message: string;
  closeHint: string;
  refs: string[];
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface RiskReviewContract {
  readOnly: true;
  schemaVersion: typeof RISK_DRAFT_SCHEMA_VERSION;
  operations: readonly [
    'record_risk_disposition',
    'record_assumption_review',
    'record_inquiry',
  ];
  limits: {
    operations: number;
    evidence: number;
    reason: number;
    operationReason: number;
    intent: number;
    question: number;
    options: number;
    optionLabel: number;
    optionTradeoff: number;
    evidenceUri: number;
  };
  evidence: string;
  reasonSuffix: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
}

/** risk-review/v1 固定输出。 */
export interface RiskReview {
  schemaVersion: typeof RISK_REVIEW_SCHEMA_VERSION;
  generatedAt: string;
  /** 当前项目 revision；与 revision 同义，合同字段名固定为 projectRevision。 */
  projectRevision: number;
  /** 复核点 YYYY-MM-DD；显式注入优先，否则取 generatedAt 的日期部分。 */
  today: string;
  scope: RiskReviewScope;
  risks: RiskReviewRisk[];
  assumptions: RiskReviewAssumption[];
  counts: RiskReviewCounts;
  truncation: RiskReviewTruncations;
  hints: RiskReviewHint[];
  contract: RiskReviewContract;
}

export interface BuildRiskReviewOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 只保留该版本范围的风险与假设（id 或唯一名称）。 */
  version?: string;
  /** 复核点 YYYY-MM-DD；省略时取 generatedAt 的日期部分。 */
  today?: string;
  /** 每节条目上限；必须是正整数。 */
  limit?: number;
}

function truncationOf(total: number, kept: number, limit: number): RiskReviewTruncation {
  return { total, kept, limit, truncated: total > kept };
}

/** 版本解析：id 优先，其次唯一名称；不存在 / 已删除 / 重名都 fail fast。 */
function resolveScopeVersion(state: ProjectState, ref: string): VersionRecord {
  const target = ref.trim();
  if (target.length === 0) throw invalid('版本引用不能为空');
  const alive = Object.values(state.versions).filter((version) => version.deletedAt === null);
  const byId = alive.find((version) => version.id === target);
  if (byId !== undefined) return byId;
  const byName = alive.filter((version) => version.name === target);
  if (byName.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${byName.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: byName.map((version) => version.id).sort(compareText),
    });
  }
  if (byName.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${target}`, { target });
  }
  return byName[0]!;
}

/** 风险是否属于该版本：风险自身、关联事项或关联目标落在版本内。 */
function riskInVersion(
  state: ProjectState,
  risk: RiskView,
  versionId: string,
): boolean {
  if (containingVersionId(state, risk.id) === versionId) return true;
  if (risk.relatedGoalIds.some((goalId) => state.goals[goalId]?.versionId === versionId)) {
    return true;
  }
  return risk.relatedItemIds.some(
    (itemId) => state.items[itemId] !== undefined && containingVersionId(state, itemId) === versionId,
  );
}

function dispositionOf(state: ProjectState, riskId: string, today: string): RiskReviewDisposition {
  const current = currentRiskDisposition(state, riskId, today);
  const record = current.record;
  return {
    dispositionId: record?.dispositionId ?? null,
    decision: record?.decision ?? null,
    reason: record?.reason ?? null,
    reviewAt: record?.reviewAt ?? null,
    status: current.status,
    revision: record?.projectRevision ?? null,
    recordedAt: record?.recordedAt ?? null,
  };
}

/** 事件是否指向该风险；nodeId 优先，payload 里的稳定 id 兜底。 */
function eventTargetsRisk(event: DomainEvent, riskId: string): boolean {
  if (event.nodeId === riskId) return true;
  const payload = event.payload ?? {};
  return (
    payload['riskId'] === riskId ||
    payload['itemId'] === riskId ||
    payload['scopeId'] === riskId
  );
}

const ACTIVITY_METRIC_BY_EVENT: Readonly<Partial<Record<DomainEvent['type'], RiskReviewActivityMetric>>> =
  {
    'evidence.submitted': 'evidence',
    'criterion.checked': 'check',
    'change.recorded': 'change',
    'review.recorded': 'finding',
    'finding.resolved': 'finding',
    'inquiry.recorded': 'inquiry',
    'inquiry.answered': 'inquiry',
  };

/**
 * 处置后的活动计数：只数 revision 严格大于处置 revision、且指向该风险的事件。
 * 没有处置（或旧处置缺 revision）时全部 unknown，不返回 0。
 */
function activityCountsOf(
  state: ProjectState,
  riskId: string,
  sinceRevision: number | null,
): RiskReviewActivityCounts {
  if (sinceRevision === null) {
    return {
      sinceRevision: null,
      evidence: 'unknown',
      check: 'unknown',
      change: 'unknown',
      finding: 'unknown',
      inquiry: 'unknown',
    };
  }
  const counts: Record<RiskReviewActivityMetric, number> = {
    evidence: 0,
    check: 0,
    change: 0,
    finding: 0,
    inquiry: 0,
  };
  for (const event of Array.isArray(state.events) ? state.events : []) {
    if (event.projectId !== state.project.id) continue;
    if (event.projectRevision <= sinceRevision) continue;
    if (!eventTargetsRisk(event, riskId)) continue;
    const metric = ACTIVITY_METRIC_BY_EVENT[event.type];
    if (metric !== undefined) counts[metric] += 1;
  }
  return { sinceRevision, ...counts };
}

function riskSignalsOf(
  state: ProjectState,
  risk: {
    id: string;
    open: boolean;
    mitigation: string | null;
    relatedItemIds: string[];
    relatedGoalIds: string[];
  },
  disposition: RiskReviewDisposition,
  counts: RiskReviewActivityCounts,
): RiskReviewSignal[] {
  const signals: RiskReviewSignal[] = [];
  if (risk.open) {
    if (disposition.status === 'none') {
      signals.push(
        signalOf(
          'risk_disposition_missing',
          disposition.decision === null
            ? '风险没有任何处置记录。'
            : '最新处置缺少 decision，按未处置处理。',
          { refs: [risk.id] },
        ),
      );
    } else if (disposition.status === 'expired') {
      signals.push(
        signalOf(
          'risk_disposition_expired',
          `复核点 ${disposition.reviewAt ?? '（未知）'} 早于今天。`,
          { refs: [risk.id] },
        ),
      );
    }
    if (risk.mitigation !== null) {
      if (counts.sinceRevision === null) {
        signals.push(
          signalOf('risk_mitigation_unverified', '有应对措施，但没有处置可比较，无法核实。', {
            unknown: true,
            refs: [risk.id],
          }),
        );
      } else if (counts.evidence === 0 && counts.check === 0) {
        signals.push(
          signalOf(
            'risk_mitigation_unverified',
            `处置（revision ${counts.sinceRevision}）之后没有新的证据或检查。`,
            { refs: [risk.id] },
          ),
        );
      }
    }
  }

  const checks = projectChecks(state, risk.id);
  const failed = checks.filter((check) => check.outcome === 'fail');
  if (failed.length > 0) {
    signals.push(
      signalOf('risk_check_failed', `${failed.length} 个验收条件检查失败。`, {
        refs: failed.map((check) => check.criterionId),
      }),
    );
  }

  const openFindings = openActionableFindingsFor(state, risk.id);
  if (openFindings.length > 0) {
    signals.push(
      signalOf('risk_open_finding', `${openFindings.length} 个未决发现。`, {
        refs: openFindings.map((finding) => finding.findingId),
      }),
    );
  }

  const completed = risk.relatedItemIds.filter(
    (itemId) => state.items[itemId]?.status === 'completed',
  );
  if (completed.length > 0) {
    signals.push(
      signalOf('risk_related_item_completed', `${completed.length} 个关联事项已完成。`, {
        refs: completed,
      }),
    );
  }

  if (risk.relatedItemIds.length === 0 && risk.relatedGoalIds.length === 0) {
    signals.push(
      signalOf('risk_no_related_items', '风险没有关联事项或目标。', { refs: [risk.id] }),
    );
  }
  return signalsInOrder(signals);
}

function memoryAssumptionSignals(entry: AssumptionEntry): RiskReviewSignal[] {
  const status: AssumptionStatus | 'retracted' = entry.retracted ? 'retracted' : entry.status;
  const signals: RiskReviewSignal[] = [];
  if (status === 'open') {
    signals.push(
      signalOf('assumption_untested', `假设尚未审查：${entry.text}`, {
        refs: [entry.conclusionId],
      }),
    );
  }
  if (status === 'refuted') {
    signals.push(
      signalOf('assumption_refuted_still_active', `假设已被推翻但仍有效：${entry.text}`, {
        refs: [entry.conclusionId],
      }),
    );
  }
  return signals;
}

function memoryAssumptionEntry(
  state: ProjectState,
  entry: AssumptionEntry,
): RiskReviewAssumption {
  const signals = memoryAssumptionSignals(entry);
  const latest = entry.latestReview;
  return {
    source: 'memory',
    id: entry.conclusionId,
    text: entry.text,
    status: entry.retracted ? 'retracted' : entry.status,
    scope: entry.scope,
    scopeId: entry.scopeId,
    versionId: assumptionVersionId(state, entry),
    falsify: null,
    latestReview:
      latest === null
        ? null
        : {
            status: latest.status,
            reason: latest.reason,
            evidence: latest.evidence,
            revision: latest.projectRevision,
            reviewedAt: latest.reviewedAt,
          },
    retracted: entry.retracted,
    signals,
    closeHint: closeHintOf(signals),
  };
}

/** 假设所属版本：project 范围始终适用，无法确定时为 null。 */

function requirementAssumptionEntry(entry: {
  requirementId: string;
  versionId: string;
  text: string;
  falsify: string | null;
  status: 'active' | 'superseded';
  projectRevision: number;
}): RiskReviewAssumption {
  const signals =
    entry.status === 'active'
      ? [
          signalOf('assumption_untested', `论证假设仍有效（未验证）：${entry.text}`, {
            refs: [entry.requirementId],
          }),
        ]
      : [];
  return {
    source: 'requirement',
    id: entry.requirementId,
    text: entry.text,
    status: entry.status,
    scope: 'version',
    scopeId: entry.versionId,
    versionId: entry.versionId,
    falsify: entry.falsify,
    latestReview: null,
    retracted: false,
    signals,
    closeHint: closeHintOf(signals),
  };
}

function sortRisksForReview(
  left: { risk: RiskReviewRisk; severityRank: number; attention: number; open: boolean },
  right: { risk: RiskReviewRisk; severityRank: number; attention: number; open: boolean },
): number {
  if (left.open !== right.open) return left.open ? -1 : 1;
  if (left.attention !== right.attention) return right.attention - left.attention;
  if (left.severityRank !== right.severityRank) return right.severityRank - left.severityRank;
  return compareText(left.risk.riskId, right.risk.riskId);
}

function severityRank(severity: RiskSeverity | null): number {
  return severity === null ? 0 : RISK_SEVERITIES.indexOf(severity) + 1;
}

function contractOf(): RiskReviewContract {
  return {
    readOnly: true,
    schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
    operations: ['record_risk_disposition', 'record_assumption_review', 'record_inquiry'],
    limits: {
      operations: RISK_DRAFT_OPERATION_LIMIT,
      evidence: RISK_DRAFT_EVIDENCE_LIMIT,
      reason: RISK_PROPOSAL_REASON_LIMIT,
      operationReason: RISK_OPERATION_REASON_LIMIT,
      intent: RISK_DRAFT_INTENT_LIMIT,
      question: INQUIRY_QUESTION_MAX_LENGTH,
      options: INQUIRY_OPTION_LIMIT,
      optionLabel: INQUIRY_OPTION_LABEL_MAX_LENGTH,
      optionTradeoff: INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
      evidenceUri: ASSUMPTION_EVIDENCE_MAX_LENGTH,
    },
    evidence:
      '每个 evidence 必须引用本项目已存在的事件 eventId；同一草案内（跨操作）不能重复引用。record_inquiry 没有 reason 字段，不接受 evidence。',
    reasonSuffix: 'risk disposition / assumption review 落库时 reason 追加固定后缀 [evidence: <eventId>, ...]。',
    check: 'rdhub risk propose --from <文件> --dry-run：解析草案、校验引用并逐条预演；不落库。',
    propose: 'rdhub risk propose --from <文件>：只记录一条 record_proposal（plan.proposed），不批准、不应用。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
  };
}

/**
 * 构建 risk-review/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致，不修改 state、不写事件。
 */
export function buildRiskReview(
  state: ProjectState,
  options: BuildRiskReviewOptions,
): RiskReview {
  const limit = options.limit ?? RISK_REVIEW_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalid(`limit 必须是正整数：${String(limit)}`, { limit });
  }
  if (options.today !== undefined && !isRiskReviewDate(options.today)) {
    throw invalid(`today 必须是 YYYY-MM-DD 的真实日期：${options.today}`, {
      today: options.today,
    });
  }
  const today = riskToday(options.today, options.generatedAt);
  const version =
    options.version === undefined ? null : resolveScopeVersion(state, options.version);

  const calculator = new ProjectCalculator(state);
  const allRisks = calculator
    .risks()
    .filter(
      (risk) => version === null || riskInVersion(state, risk, version.id),
    );

  const riskEntries = allRisks.map((risk) => {
    const disposition = dispositionOf(state, risk.id, today);
    const counts = activityCountsOf(state, risk.id, disposition.revision);
    const signals = riskSignalsOf(state, risk, disposition, counts);
    const entry: RiskReviewRisk = {
      riskId: risk.id,
      name: risk.name,
      status: risk.status,
      open: risk.open,
      severity: risk.severity,
      mitigation: risk.mitigation,
      relatedItemIds: [...risk.relatedItemIds],
      relatedGoalIds: [...risk.relatedGoalIds],
      disposition,
      counts,
      signals,
      closeHint: closeHintOf(signals),
    };
    return {
      risk: entry,
      open: entry.open,
      severityRank: severityRank(entry.severity),
      attention: entry.signals.filter((signal) => signal.severity === 'attention').length,
    };
  });
  riskEntries.sort(sortRisksForReview);
  const sortedRisks = riskEntries.map((entry) => entry.risk);

  // 假设：memory 假设（assumption/v1）在前，需求论证 assumption（含 falsify）在后。
  const scopedMemoryAssumptions = projectAssumptions(state).filter(
    (entry) => version === null || assumptionInVersion(state, entry, version.id),
  );
  const memoryAssumptions = scopedMemoryAssumptions.map((entry) =>
    memoryAssumptionEntry(state, entry),
  );
  const requirementEntries: RiskReviewAssumption[] = [];
  if (version !== null) {
    for (const entry of requirementEntriesOfVersion(state, version.id)) {
      if (entry.kind !== 'assumption') continue;
      requirementEntries.push(requirementAssumptionEntry(entry));
    }
  } else {
    const versionIds = new Set<string>();
    for (const event of Array.isArray(state.events) ? state.events : []) {
      if (event.projectId !== state.project.id) continue;
      if (event.type !== 'requirement.recorded') continue;
      const versionId = (event.payload ?? {})['versionId'];
      if (typeof versionId === 'string' && versionId.length > 0) versionIds.add(versionId);
    }
    for (const versionId of [...versionIds].sort(compareText)) {
      for (const entry of requirementEntriesOfVersion(state, versionId)) {
        if (entry.kind !== 'assumption') continue;
        requirementEntries.push(requirementAssumptionEntry(entry));
      }
    }
  }
  requirementEntries.sort(
    (left, right) =>
      compareText(left.versionId ?? '', right.versionId ?? '') || compareText(left.id, right.id),
  );
  const allAssumptions = [...memoryAssumptions, ...requirementEntries];

  // 计数与提示都在截断前按全量计算，避免「显示几条就算几条」。
  const severityCounts: Record<RiskSeverity | 'unknown', number> = {
    low: 0,
    medium: 0,
    high: 0,
    critical: 0,
    unknown: 0,
  };
  const dispositionCounts: RiskReviewDispositionCounts = { current: 0, expired: 0, none: 0 };
  for (const risk of sortedRisks) {
    severityCounts[risk.severity ?? 'unknown'] += 1;
    dispositionCounts[risk.disposition.status] += 1;
  }
  const memoryCounts = { total: memoryAssumptions.length, open: 0, confirmed: 0, refuted: 0, retracted: 0 };
  for (const entry of memoryAssumptions) {
    if (entry.status === 'open') memoryCounts.open += 1;
    else if (entry.status === 'confirmed') memoryCounts.confirmed += 1;
    else if (entry.status === 'refuted') memoryCounts.refuted += 1;
    else if (entry.status === 'retracted') memoryCounts.retracted += 1;
  }
  const requirementCounts = {
    total: requirementEntries.length,
    active: requirementEntries.filter((entry) => entry.status === 'active').length,
    superseded: requirementEntries.filter((entry) => entry.status === 'superseded').length,
  };

  const signalCounts = new Map<RiskReviewSignalCode, number>();
  const signalRefs = new Map<RiskReviewSignalCode, Set<string>>();
  for (const signal of [
    ...sortedRisks.flatMap((risk) => risk.signals),
    ...allAssumptions.flatMap((assumption) => assumption.signals),
  ]) {
    signalCounts.set(signal.code, (signalCounts.get(signal.code) ?? 0) + 1);
    const refs = signalRefs.get(signal.code) ?? new Set<string>();
    for (const ref of signal.refs) refs.add(ref);
    signalRefs.set(signal.code, refs);
  }
  const signalSummary: RiskReviewSignalCount[] = RISK_REVIEW_SIGNAL_CODES.map((code) => ({
    code,
    severity: RISK_REVIEW_SIGNAL_SEVERITY[code],
    count: signalCounts.get(code) ?? 0,
  }));
  const hints: RiskReviewHint[] = RISK_REVIEW_SIGNAL_CODES.filter(
    (code) => (signalCounts.get(code) ?? 0) > 0,
  ).map((code) => ({
    code,
    severity: RISK_REVIEW_SIGNAL_SEVERITY[code],
    heuristic: true,
    count: signalCounts.get(code) ?? 0,
    message: `${signalCounts.get(code) ?? 0} 个条目命中 ${code}。`,
    closeHint: RISK_REVIEW_SIGNAL_CLOSE_HINTS[code],
    refs: [...(signalRefs.get(code) ?? new Set<string>())].sort(compareText).slice(0, limit),
  }));

  const risks = sortedRisks.slice(0, limit);
  const assumptions = allAssumptions.slice(0, limit);
  const openRisks = sortedRisks.filter((risk) => risk.open).length;

  return {
    schemaVersion: RISK_REVIEW_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectRevision: state.project.revision,
    today,
    scope: {
      versionId: version?.id ?? null,
      versionName: version?.name ?? null,
    },
    risks,
    assumptions,
    counts: {
      risks: {
        total: sortedRisks.length,
        open: openRisks,
        closed: sortedRisks.length - openRisks,
        severity: severityCounts,
      },
      dispositions: dispositionCounts,
      assumptions: { memory: memoryCounts, requirement: requirementCounts },
      signals: signalSummary,
    },
    truncation: {
      risks: truncationOf(sortedRisks.length, risks.length, limit),
      assumptions: truncationOf(allAssumptions.length, assumptions.length, limit),
    },
    hints,
    contract: contractOf(),
  };
}

// ---------------------------------------------------------------------------
// risk-draft/v1：结构校验 + eventId 引用 + 命令映射
// ---------------------------------------------------------------------------

export type RiskDraftOperation =
  | {
      type: 'record_risk_disposition';
      riskId: string;
      decision: RiskDispositionDecision;
      reason: string;
      reviewAt?: string;
      evidence: string[];
    }
  | {
      type: 'record_assumption_review';
      conclusionId: string;
      status: AssumptionReviewStatus;
      reason: string;
      evidence: string[];
      evidenceUri?: string;
    }
  | {
      type: 'record_inquiry';
      scope: InquiryScope;
      scopeId?: string;
      question: string;
      options: InquiryOptionInput[];
      recommendationIndex?: number;
      blocking: boolean;
    };

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface RiskDraft {
  schemaVersion: typeof RISK_DRAFT_SCHEMA_VERSION;
  baseRevision?: number;
  reason: string;
  intent?: string;
  operations: RiskDraftOperation[];
}

const RISK_DRAFT_FIELDS = [
  'schemaVersion',
  'baseRevision',
  'reason',
  'intent',
  'operations',
] as const;

const RECORD_RISK_DISPOSITION_FIELDS = [
  'type',
  'riskId',
  'decision',
  'reason',
  'reviewAt',
  'evidence',
] as const;
const RECORD_INQUIRY_FIELDS = [
  'type',
  'scope',
  'scopeId',
  'question',
  'options',
  'recommendationIndex',
  'blocking',
] as const;
const INQUIRY_OPTION_FIELDS = ['label', 'tradeoff'] as const;

const INQUIRY_SCOPES: readonly InquiryScope[] = ['project', 'version', 'goal', 'item', 'system'];

/** 带 evidence 的操作：只有处置与假设审查有 reason 可追加后缀。 */
function evidenceOf(operation: RiskDraftOperation): string[] | null {
  return operation.type === 'record_inquiry' ? null : operation.evidence;
}

function evidenceOperations(
  operations: readonly RiskDraftOperation[],
): Array<EvidenceBearingDraftOperation> {
  const out: Array<EvidenceBearingDraftOperation> = [];
  for (const operation of operations) {
    const evidence = evidenceOf(operation);
    if (evidence !== null) out.push({ evidence });
  }
  return out;
}

function baseRevisionOf(record: Record<string, unknown>): number | undefined {
  const value = record['baseRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('baseRevision 必须是非负整数', { field: 'baseRevision', value });
  }
  return value;
}

function parseInquiryOption(value: unknown, field: string): InquiryOptionInput {
  const record = parseDraftObject(value, field);
  assertDraftFields(record, INQUIRY_OPTION_FIELDS, field);
  const label = requiredDraftText(
    record,
    'label',
    `${field}.label`,
    INQUIRY_OPTION_LABEL_MAX_LENGTH,
  );
  const tradeoff = optionalDraftText(
    record,
    'tradeoff',
    `${field}.tradeoff`,
    INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  );
  return { label, ...(tradeoff === undefined ? {} : { tradeoff }) };
}

function parseRiskOperation(value: unknown, index: number): RiskDraftOperation {
  const field = `operations[${index}]`;
  const record = parseDraftObject(value, field);
  const type = record['type'];

  if (type === 'record_risk_disposition') {
    assertDraftFields(record, RECORD_RISK_DISPOSITION_FIELDS, field);
    const decision = record['decision'];
    if (!RISK_DISPOSITION_DECISIONS.includes(decision as RiskDispositionDecision)) {
      throw invalid(
        `${field}.decision 非法：${String(decision)}（可选 accept / mitigate / watch）`,
        { field, decision },
      );
    }
    const reason = requiredDraftText(
      record,
      'reason',
      `${field}.reason`,
      RISK_OPERATION_REASON_LIMIT,
    );
    const evidence = draftIdArray(
      record['evidence'],
      `${field}.evidence`,
      RISK_DRAFT_EVIDENCE_LIMIT,
      false,
    );
    const reviewAt = optionalDraftText(record, 'reviewAt', `${field}.reviewAt`);
    if (reviewAt !== undefined && !isRiskReviewDate(reviewAt)) {
      throw invalid(`${field}.reviewAt 必须是 YYYY-MM-DD 的真实日期：${reviewAt}`, {
        field: `${field}.reviewAt`,
        reviewAt,
      });
    }
    return {
      type,
      riskId: requiredDraftText(record, 'riskId', `${field}.riskId`),
      decision: decision as RiskDispositionDecision,
      reason,
      ...(reviewAt === undefined ? {} : { reviewAt }),
      evidence,
    };
  }

  if (type === 'record_assumption_review') {
    const reason = requiredDraftText(
      record,
      'reason',
      `${field}.reason`,
      MEMORY_OPERATION_REASON_LIMIT,
    );
    const evidence = draftIdArray(
      record['evidence'],
      `${field}.evidence`,
      RISK_DRAFT_EVIDENCE_LIMIT,
      false,
    );
    return {
      type,
      ...parseAssumptionReviewFields(record, field),
      reason,
      evidence,
    };
  }

  if (type === 'record_inquiry') {
    assertDraftFields(record, RECORD_INQUIRY_FIELDS, field);
    const scope = record['scope'];
    if (!INQUIRY_SCOPES.includes(scope as InquiryScope)) {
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
    const question = requiredDraftText(
      record,
      'question',
      `${field}.question`,
      INQUIRY_QUESTION_MAX_LENGTH,
    );
    const rawOptions = record['options'];
    if (!Array.isArray(rawOptions)) {
      throw invalid(`${field}.options 必须是数组`, { field: `${field}.options` });
    }
    if (rawOptions.length === 0 || rawOptions.length > INQUIRY_OPTION_LIMIT) {
      throw invalid(
        `${field}.options 必须是 1–${INQUIRY_OPTION_LIMIT} 条：${rawOptions.length}`,
        { field: `${field}.options`, count: rawOptions.length, limit: INQUIRY_OPTION_LIMIT },
      );
    }
    const options = rawOptions.map((option, optionIndex) =>
      parseInquiryOption(option, `${field}.options[${optionIndex}]`),
    );
    const seenLabels = new Set<string>();
    for (const option of options) {
      if (seenLabels.has(option.label)) {
        throw new DomainError('DUPLICATE', `${field}.options 标签重复：${option.label}`, {
          field: `${field}.options`,
          label: option.label,
        });
      }
      seenLabels.add(option.label);
    }
    const rawRecommendation = record['recommendationIndex'];
    let recommendationIndex: number | undefined;
    if (rawRecommendation !== undefined) {
      if (
        typeof rawRecommendation !== 'number' ||
        !Number.isInteger(rawRecommendation) ||
        rawRecommendation < 0 ||
        rawRecommendation >= options.length
      ) {
        throw invalid(
          `${field}.recommendationIndex 必须是 0..${options.length - 1} 的整数：${String(rawRecommendation)}`,
          { field: `${field}.recommendationIndex`, value: rawRecommendation },
        );
      }
      recommendationIndex = rawRecommendation;
    }
    const blocking = record['blocking'];
    if (typeof blocking !== 'boolean') {
      throw invalid(`${field}.blocking 必须是布尔值`, { field: `${field}.blocking` });
    }
    return {
      type,
      scope: scope as InquiryScope,
      ...(scopeId === undefined ? {} : { scopeId }),
      question,
      options,
      ...(recommendationIndex === undefined ? {} : { recommendationIndex }),
      blocking,
    };
  }

  throw invalid(
    `${field}.type 非法：${String(type)}（可选 record_risk_disposition / record_assumption_review / record_inquiry）`,
    { field, type },
  );
}

/** 同一草案里同一目标只能出现一次：重复目标直接拒绝。 */
function assertUniqueTargets(operations: readonly RiskDraftOperation[]): void {
  const seen = new Map<string, number>();
  operations.forEach((operation, index) => {
    const target =
      operation.type === 'record_risk_disposition'
        ? `risk:${operation.riskId}`
        : operation.type === 'record_assumption_review'
          ? `assumption:${operation.conclusionId}`
          : null;
    if (target === null) return;
    const previous = seen.get(target);
    if (previous !== undefined) {
      throw new DomainError(
        'DUPLICATE',
        `同一草案重复操作同一目标：${target}（operations[${previous}] 与 operations[${index}]）`,
        { target, firstOperationIndex: previous, operationIndex: index },
      );
    }
    seen.set(target, index);
  });
}

/**
 * 解析 risk-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限 / 目标唯一性校验；eventId 是否存在需要 state，
 * 见 assertRiskDraftEvidence；目标状态等语义交给命令层。
 */
export function parseRiskDraft(value: unknown): RiskDraft {
  const record = parseDraftObject(value, '草案');
  assertDraftFields(record, RISK_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== RISK_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${RISK_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const baseRevision = baseRevisionOf(record);
  const reason = requiredDraftText(record, 'reason', 'reason', RISK_PROPOSAL_REASON_LIMIT);
  const intent = optionalDraftText(record, 'intent', 'intent', RISK_DRAFT_INTENT_LIMIT);

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw invalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw invalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > RISK_DRAFT_OPERATION_LIMIT) {
    throw invalid(
      `operations 不能超过 ${RISK_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      { field: 'operations', count: rawOperations.length, limit: RISK_DRAFT_OPERATION_LIMIT },
    );
  }
  const operations = rawOperations.map(parseRiskOperation);
  assertUniqueTargets(operations);
  assertUniqueDraftEvidence(evidenceOperations(operations));

  return {
    schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
    ...(baseRevision === undefined ? {} : { baseRevision }),
    reason,
    ...(intent === undefined ? {} : { intent }),
    operations,
  };
}

/**
 * 校验草案的 evidence 引用：每个 eventId 必须存在于当前项目事件流，
 * 且同一 eventId 在一份草案里只能出现一次（跨操作也拒绝）。
 */
export function assertRiskDraftEvidence(state: ProjectState, draft: RiskDraft): void {
  assertDraftEvidenceEvents(state, evidenceOperations(draft.operations));
}

/**
 * 草案 → 命令。
 *
 * 每个操作生成一条命令；处置 / 假设审查的 reason 追加固定 evidence 后缀。
 * 不执行命令，也不检查目标是否存在。
 */
export function riskDraftCommands(draft: RiskDraft): Command[] {
  return draft.operations.map((operation) => {
    switch (operation.type) {
      case 'record_risk_disposition':
        return {
          type: 'record_risk_disposition',
          riskId: operation.riskId,
          decision: operation.decision,
          reason: `${operation.reason} ${memoryEvidenceSuffix(operation.evidence)}`,
          ...(operation.reviewAt === undefined ? {} : { reviewAt: operation.reviewAt }),
        };
      case 'record_assumption_review':
        return {
          type: 'record_assumption_review',
          conclusionId: operation.conclusionId,
          status: operation.status,
          reason: `${operation.reason} ${memoryEvidenceSuffix(operation.evidence)}`,
          ...(operation.evidenceUri === undefined ? {} : { evidence: operation.evidenceUri }),
        };
      case 'record_inquiry':
        return {
          type: 'record_inquiry',
          scope: operation.scope,
          ...(operation.scopeId === undefined ? {} : { scopeId: operation.scopeId }),
          question: operation.question,
          options: operation.options,
          ...(operation.recommendationIndex === undefined
            ? {}
            : { recommendationIndex: operation.recommendationIndex }),
          blocking: operation.blocking,
        };
      default: {
        const exhaustive: never = operation;
        throw invalid('未知风险草案操作', { operation: exhaustive });
      }
    }
  });
}

export interface BuildRiskProposalInput {
  /** 草案 JSON；结构见 RiskDraft。 */
  draft: unknown;
  /** 必填：草案没有提案 id 字段，由调用方生成。 */
  proposalId: string;
}

export interface RiskProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildRiskProposalResult =
  | (RiskProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (RiskProposalSummary & { ok: false });

/**
 * 把 risk-draft/v1 落成一条 record_proposal。
 *
 * - 结构由 parseRiskDraft 校验；
 * - eventId 引用由 assertRiskDraftEvidence 校验；
 * - 目标状态等领域规则由 buildRecordProposalCommand 的 checkPlan + simulatePlan 复用；
 * - baseRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildRiskProposalCommand(
  state: ProjectState,
  input: BuildRiskProposalInput,
  context: CommandContext,
): BuildRiskProposalResult {
  const draft = parseRiskDraft(input.draft);
  assertRiskDraftEvidence(state, draft);
  const commands = riskDraftCommands(draft);

  const proposalId = input.proposalId.trim();
  if (proposalId.length === 0) throw invalid('缺少提案 id：proposalId');
  const planId = proposalId;
  const baselineRevision = draft.baseRevision ?? state.project.revision;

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

