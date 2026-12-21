import {
  agendaBundleId,
  buildAgenda,
  isIrreversibleAgendaCommand,
  type Agenda,
  type AgendaBundle,
  type AgendaRecommendation,
} from './agenda.js';
import type { Command } from './commands.js';
import type { WorkReconcileDeviation } from './contract.js';
import {
  DELIVERY_REASON_MAX_LENGTH,
  deliveryShipStatus,
  type DeliveryPolicyStatus,
  type DeliveryShipState,
} from './delivery.js';
import {
  DECISION_IRREVERSIBLE_COMMANDS,
  DECISION_REASON_MAX_LENGTH,
  assertDecisionResolution,
  findDecision,
  projectDecisions,
  type DecisionRecord,
  type DecisionResolution,
} from './decision.js';
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import {
  FINDING_REASON_MAX_LENGTH,
  FINDING_RESOLUTIONS,
  findFinding,
  isFindingReviewDate,
  type FindingRecord,
  type FindingResolutionRecord,
} from './findings.js';
import type { InboxEntryType, InboxSeverity, InboxTarget } from './inbox.js';
import {
  INQUIRY_ANSWER_TEXT_MAX_LENGTH,
  INQUIRY_REASON_MAX_LENGTH,
  buildInquiries,
  findInquiry,
  type InquiryAnswer,
  type InquiryEntry,
  type InquiryStatus,
} from './inquiry.js';
import {
  IRREVERSIBLE_COMMAND_TYPES,
  assertProposalApplicable,
  assertProposalResolution,
  findProposal,
  projectProposals,
} from './proposal.js';
import {
  ROUND_REASON_MAX_LENGTH,
  ROUND_SUMMARY_MAX_LENGTH,
  projectRounds,
  roundItemIds,
  roundSectionOf,
  type RoundRecord,
  type RoundSection,
} from './round.js';
import {
  RISK_DISPOSITION_DECISIONS,
  RISK_DISPOSITION_LABELS,
  RISK_REASON_MAX_LENGTH,
  currentRiskDisposition,
  isRiskReviewDate,
  projectRiskDispositions,
  riskToday,
  type RiskDispositionStatus,
} from './risk.js';
import { parseWorkPlanId } from './thread.js';
import type {
  DeliveryDecision,
  FindingResolution,
  LifecycleStatus,
  ProjectState,
  ProposalRecord,
  ProposalStatus,
  RiskDispositionDecision,
  RiskSeverity,
} from './types.js';
import {
  buildWorkEpisode,
  draftWorkVerdictPlan,
  type WorkOpenQuestion,
  type WorkVerdictAction,
  type WorkVerdictId,
} from './work.js';

/**
 * 判断案件协议版本。
 *
 * 只读投影：把「下一条待判断的提案」收成一个最小充分案件。
 * 复用 inbox / agenda 的严重度与关闭方式、proposal 的命令与检查、plan 的 diff 摘要，
 * 不重新判定任何规则，也不写回状态。
 */
export const CASE_SCHEMA_VERSION = 'case/v1' as const;

/** 每个案件最多列出的提案命令；提案本身上限 49，保留同一上限即可不丢。 */
export const CASE_COMMAND_LIMIT = 49;

/** 每个案件最多列出的检查发现；超出显式截断。 */
export const CASE_CHECK_LIMIT = 10;

/** 每个案件最多列出的判断台条目；超出显式截断。 */
export const CASE_AGENDA_ENTRY_LIMIT = 5;

/** 单段文本上限：命令摘要与检查消息超出时显式标记截断。 */
export const CASE_TEXT_LIMIT = 500;

/** 问询选项上限：与 inquiry/v1 的选项上限一致，不丢选项。 */
export const CASE_INQUIRY_OPTION_LIMIT = 5;

/** 每条发现最多列出的处置历史条数；超出显式截断。 */
export const CASE_FINDING_RESOLUTION_LIMIT = 10;

/** 决定选项上限：与 decision/v1 的选项上限一致，不丢选项。 */
export const CASE_DECISION_OPTION_LIMIT = 5;

/** 回合分节最多列出的显式回合数；超出显式截断。 */
export const CASE_ROUND_LIMIT = 10;

/** 回合分节里未决问题 / 偏差的条目上限。 */
export const CASE_ROUND_ENTRY_LIMIT = 10;

/**
 * 案件的选项 key：固定动作 + 带参数的动作。
 *
 * 同类选项可能有多条（问询的每个选项、决定的每个选项），key 带上参数保证唯一，
 * 推荐才能稳定指向其中一条。
 */
export type CaseOptionKey =
  | 'approve'
  | 'reject'
  | 'apply'
  | 'hold'
  | 'open'
  | 'answer-text'
  | `answer:${number}`
  | `resolve:${FindingResolution}`
  | `decide:${string}`
  | 'round-close'
  | 'work:accept'
  | 'work:rework'
  | 'work:redirect'
  | `dispose:${RiskDispositionDecision}`
  | `delivery:${DeliveryDecision}`;

/** 案件状态：空队列时显式 empty，不伪造案件。 */
export type CaseStatus = 'ready' | 'empty';

/** 可成案的目标类型；枚举只追加不修改。 */
export type CaseTargetKind =
  | 'proposal'
  | 'inquiry'
  | 'finding'
  | 'decision'
  | 'round'
  | 'risk'
  | 'delivery';

/** 固定顺序：只用于稳定输出与错误文案，不表示优先级。 */
export const CASE_TARGET_KINDS: readonly CaseTargetKind[] = [
  'proposal',
  'inquiry',
  'finding',
  'decision',
  'round',
  'risk',
  'delivery',
];

/** 案件唯一目标。 */
export interface CaseTarget {
  kind: CaseTargetKind;
  id: string;
}

/** 一条 revision 事实：基线 / 记录提案 / 当前。 */
export interface CaseRevisionFact {
  /** 稳定事实 id：revision:<role>:<n>。 */
  factId: string;
  role: 'baseline' | 'proposed' | 'current';
  revision: number;
  note: string;
}

/** 一条按序命令事实。 */
export interface CaseCommandFact {
  /** 稳定事实 id：command:<i>:<type>。 */
  factId: string;
  /** 0 基下标。 */
  index: number;
  type: Command['type'];
  /** 是否属于 IRREVERSIBLE_COMMAND_TYPES。 */
  irreversible: boolean;
  /** 单行 JSON 摘要；超长时显式截断。 */
  summary: string;
  summaryTruncated: boolean;
}

/** 一条检查发现事实。 */
export interface CaseCheckFindingFact {
  /** 稳定事实 id：check:<code>（同 code 重复时追加下标）。 */
  factId: string;
  code: string;
  severity: 'blocking' | 'warning';
  message: string;
  messageTruncated: boolean;
  commandIndex: number | null;
  entityId: string | null;
}

/** 检查分节：摘要计数来自提案，明细显式截断。 */
export interface CaseCheckSection {
  blocking: number;
  warning: number;
  total: number;
  kept: number;
  truncated: boolean;
  findings: CaseCheckFindingFact[];
}

/** 一条 diff 摘要事实。 */
export interface CaseDiffEntryFact {
  /** 稳定事实 id：diff:<kind>:<n>。 */
  factId: string;
  kind: 'added' | 'updated' | 'removed';
  count: number;
}

/** diff 分节：只复用提案记录的摘要计数。 */
export interface CaseDiffSection {
  added: number;
  updated: number;
  removed: number;
  facts: CaseDiffEntryFact[];
}

/** 判断台的一条 inbox 事实。 */
export interface CaseAgendaEntryFact {
  /** 稳定事实 id：inbox:<entityId>。 */
  factId: string;
  entityId: string;
  type: InboxEntryType;
  severity: InboxSeverity;
  message: string;
  closeHint: string;
}

/** 判断台分节：严重度、关闭方式与推荐全部原样来自 agenda。 */
export interface CaseAgendaSection {
  /** 稳定事实 id：agenda:<targetKind>:<targetId>。 */
  factId: string;
  bundleId: string;
  target: InboxTarget;
  title: string;
  type: InboxEntryType;
  severity: InboxSeverity;
  entryTotal: number;
  kept: number;
  truncated: boolean;
  entries: CaseAgendaEntryFact[];
  /** 判断台自己的推荐；案件推荐可能更保守。 */
  recommended: AgendaRecommendation | null;
  recommendationReason: string;
}

/** 提案分节：事实、命令、检查与 diff。 */
export interface CaseProposalSection {
  /** 稳定事实 id：proposal:<id>。 */
  factId: string;
  proposalId: string;
  planId: string;
  reason: string;
  intent: string | null;
  status: ProposalStatus;
  proposedAt: string;
  baselineRevision: number;
  /** 记录 plan.proposed 时的 revision：批准要求它等于当前 revision。 */
  proposedRevision: number;
  currentRevision: number;
  /** 基线已过期：批准会被 VERSION_CONFLICT 拒绝。 */
  expired: boolean;
  /** 已批准但尚未应用。 */
  approvedNotApplied: boolean;
  revisions: CaseRevisionFact[];
  commandTotal: number;
  commandTruncated: boolean;
  commands: CaseCommandFact[];
  checks: CaseCheckSection;
  diff: CaseDiffSection;
}

/** 问询的一个选项事实：直接来自 inquiry/v1，不重新解释。 */
export interface CaseInquiryOptionFact {
  /** 稳定事实 id：inquiry-option:<i>。 */
  factId: string;
  /** 0 基下标。 */
  index: number;
  label: string;
  tradeoff: string | null;
  /** 是否命中问询记录的 recommendationIndex（只标记，不改变选项）。 */
  recommended: boolean;
}

/** 问询分节：问题、范围、选项、回答与注意力标记。 */
export interface CaseInquirySection {
  /** 稳定事实 id：inquiry:<id>。 */
  factId: string;
  inquiryId: string;
  status: InquiryStatus;
  /** 只是注意力：不是验收门禁，回答也不改变验收 / 进度 / 完成。 */
  blocking: boolean;
  scope: InquiryEntry['scope'];
  scopeId: string | null;
  scopeName: string | null;
  /** 范围实体已删除或不存在。 */
  staleScope: boolean;
  question: string;
  askedBy: string;
  askedRevision: number;
  askedAt: string;
  age: number | null;
  optionTotal: number;
  options: CaseInquiryOptionFact[];
  recommendationIndex: number | null;
  answer: InquiryAnswer | null;
}

/** 一条发现处置事实：直接来自 finding/v1 的处置历史。 */
export interface CaseFindingResolutionFact {
  /** 稳定事实 id：finding-resolution:<i>:<resolution|none>。 */
  factId: string;
  resolution: FindingResolution | null;
  reason: string | null;
  reviewAt: string | null;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: string;
}

/** 发现分节：审查发现 + 处置历史；处置永远不等于事项完成。 */
export interface CaseFindingSection {
  /** 稳定事实 id：finding:<id>。 */
  factId: string;
  findingId: string;
  itemId: string | null;
  criterionId: string;
  findingStatus: FindingRecord['findingStatus'];
  kind: FindingRecord['kind'];
  note: string;
  evidenceId: string | null;
  changeId: string | null;
  reviewId: string | null;
  reviewEventId: string;
  recordedRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: string;
  status: FindingRecord['status'];
  resolutionTotal: number;
  kept: number;
  truncated: boolean;
  resolutions: CaseFindingResolutionFact[];
  latestResolution: CaseFindingResolutionFact | null;
  /** 固定为 false：处置只记录结论，不完成事项、不改变验收。 */
  completesItem: false;
}

/** 决定的一个选项事实：命令逐条摘要，不可逆由决策模块自己的集合判定。 */
export interface CaseDecisionOptionFact {
  /** 稳定事实 id：decision-option:<key>。 */
  factId: string;
  key: string;
  label: string;
  tradeoff: string | null;
  commandCount: number;
  commandTypes: string[];
  /** 含 DECISION_IRREVERSIBLE_COMMANDS：只能转提案。 */
  irreversible: boolean;
  irreversibleTypes: string[];
  /** 是否命中决策记录的 recommendation。 */
  recommended: boolean;
}

/** 决定分节：问题、选项、裁决与回访；裁决永远是人专属。 */
export interface CaseDecisionSection {
  /** 稳定事实 id：decision:<id>。 */
  factId: string;
  decisionId: string;
  title: string | null;
  question: string | null;
  reason: string;
  baseRevision: number;
  recommendation: string | null;
  refs: string[];
  supersedes: string[];
  revisitWhen: string | null;
  status: DecisionRecord['status'];
  recordedRevision: number;
  recordedAt: string;
  supersededBy: string | null;
  resolution: DecisionResolution | null;
  revisitCandidate: DecisionRecord['revisitCandidate'];
  optionTotal: number;
  options: CaseDecisionOptionFact[];
}

/** 回合判断事实的固定种类。 */
export type CaseRoundJudgmentKind =
  | 'no_final_verdict'
  | 'handoff_pending'
  | 'blocking_deviation';

/**
 * 一条回合判断事实：无最终裁决 / 回流待处理 / 未确认 blocking 偏差各自一条。
 * 全部来自既有投影，不在这里重新判定严重度。
 */
export interface CaseRoundJudgmentFact {
  factId: string;
  kind: CaseRoundJudgmentKind;
  entityId: string;
  message: string;
  /** 只有 blocking_deviation 有值：false 表示未确认。 */
  acknowledged: boolean | null;
}

/** 回合分节：显式回合记录 + 既有工作投影的判断事实。 */
export interface CaseRoundSection {
  /** 稳定事实 id：round:<itemId>。 */
  factId: string;
  itemId: string;
  itemName: string;
  roundTotal: number;
  kept: number;
  truncated: boolean;
  rounds: RoundRecord[];
  openRound: RoundRecord | null;
  latestClosed: RoundRecord | null;
  /** 上一工作回合的 work 变更集 id；没有时为 null。 */
  workPlanId: string | null;
  /** 既有工作投影的裁决；continue 表示没有最终裁决。 */
  verdict: WorkVerdictId;
  verdictReason: string;
  noFinalVerdict: boolean;
  /** 待处理回流的 handoff planId；没有时为空数组。 */
  pendingHandoffs: string[];
  openQuestions: RoundSection<WorkOpenQuestion>;
  /** 全部 blocking 偏差（含已确认），顺序来自 reconcile/v1。 */
  blockingDeviations: RoundSection<WorkReconcileDeviation>;
  blockingAcknowledged: number;
  blockingUnacknowledged: number;
  judgments: CaseRoundJudgmentFact[];
}

/** 一条风险处置事实：直接来自 risk/v1，不重新解释。 */
export interface CaseRiskDispositionFact {
  /** 稳定事实 id：risk-disposition:<eventId>。 */
  factId: string;
  decision: RiskDispositionDecision | null;
  reason: string | null;
  reviewAt: string | null;
  /** 相对注入的今天：none / current / expired。 */
  status: RiskDispositionStatus;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: string;
}

/** 风险分节：风险实体原样 + 最新处置；处置永远不是关闭。 */
export interface CaseRiskSection {
  /** 稳定事实 id：risk:<riskId>。 */
  factId: string;
  riskId: string;
  name: string;
  goal: string;
  status: LifecycleStatus;
  /** 非 completed / cancelled 即开放；直接来自 RiskView。 */
  open: boolean;
  /** metadata.severity；缺失或非法为 null，不猜测等级。 */
  severity: RiskSeverity | null;
  owner: string | null;
  mitigation: string | null;
  relatedItemIds: string[];
  relatedGoalIds: string[];
  evidenceCount: number;
  /** 最新处置事实；没有处置为 null。 */
  disposition: CaseRiskDispositionFact | null;
  dispositionStatus: RiskDispositionStatus;
  dispositionTotal: number;
  /** 固定 false：处置只记录态度，不关闭风险。 */
  closesRisk: false;
  /** 固定 false：案件不提供完成 / 取消入口。 */
  offersCompletion: false;
}

/** 一条交付裁决事实：原样来自 delivery/v1，不在这里判断当前 / 过期。 */
export interface CaseDeliveryDecisionFact {
  /** 稳定事实 id：delivery-decision:<eventId>。 */
  factId: string;
  deliveryId: string | null;
  decision: DeliveryDecision | null;
  reason: string | null;
  reviewedRevision: number | null;
  projectRevision: number;
  recordedAt: string;
  blocking: number | null;
  warning: number | null;
  findingKeys: string[] | null;
}

/** 交付分节：ship 状态与完成策略来自 delivery/v1；裁决不是完成。 */
export interface CaseDeliverySection {
  /** 稳定事实 id：delivery:<versionId>。 */
  factId: string;
  versionId: string;
  versionName: string;
  versionStatus: LifecycleStatus;
  /** 当前 ship 裁决口径：missing / hold / stale / current。 */
  shipState: DeliveryShipState;
  /** ship 是否针对当前 revision 有效。 */
  shipCurrent: boolean;
  /** 最新交付裁决；从未记录为 null。 */
  latest: CaseDeliveryDecisionFact | null;
  /** 版本完成策略现状：只读，不参与 ship / hold 判定。 */
  policy: DeliveryPolicyStatus;
  /** 判断台里该版本的 delivery 条目：严重度与关闭方式原样。 */
  entries: CaseAgendaEntryFact[];
  /** 固定 false：裁决只记录决定，不完成版本。 */
  completesVersion: false;
}

/** 一个固定选项及其后果。 */
export interface CaseOption {
  key: CaseOptionKey;
  label: string;
  /** 现有 CLI 命令；暂不处理或缺参数时为 null。 */
  command: string | null;
  /** 该选项是否会导向不可逆命令。 */
  irreversible: boolean;
  /** 只能由人执行（例如裁决决定）。 */
  humanOnly: boolean;
  /** 选择后的后果：包括“会被拒绝”的明确说明。 */
  consequence: string;
}

/** 一项未知：案件不能保证的事实，引用依据事实 id。 */
export interface CaseUnknown {
  code: string;
  message: string;
  factIds: string[];
}

/** 保守建议：永远只有一条，且永不推荐不可逆命令。 */
export interface CaseRecommendation {
  option: CaseOptionKey;
  label: string;
  command: string | null;
  reason: string;
  /** 依据事实 id：全部指向案件里已有的事实。 */
  factIds: string[];
}

/** 案件固定上限：显式声明，不静默截断。 */
export interface CaseLimits {
  commands: number;
  checks: number;
  agendaEntries: number;
}

/** 判断案件：单目标、固定分节。 */
export interface Case {
  schemaVersion: typeof CASE_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  status: CaseStatus;
  /** 空态等状态说明；正常案件为 null。 */
  note: string | null;
  /** 判断队列的 bundle 总数（不是案件数）。 */
  queueTotal: number;
  /** 案件唯一目标；空队列为 null。 */
  target: CaseTarget | null;
  proposal: CaseProposalSection | null;
  inquiry: CaseInquirySection | null;
  finding: CaseFindingSection | null;
  decision: CaseDecisionSection | null;
  round: CaseRoundSection | null;
  risk: CaseRiskSection | null;
  delivery: CaseDeliverySection | null;
  agenda: CaseAgendaSection | null;
  /** 该目标可执行或可打开的全部选项；空队列为空数组。 */
  options: CaseOption[];
  unknowns: CaseUnknown[];
  recommendation: CaseRecommendation | null;
  limits: CaseLimits;
}

export interface BuildCaseOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
}

export interface NextCaseOptions extends BuildCaseOptions {
  /** 只处理该版本（id 或唯一名称）；与 inbox / agenda 同口径。 */
  version?: string;
}

const LIMITS: CaseLimits = {
  commands: CASE_COMMAND_LIMIT,
  checks: CASE_CHECK_LIMIT,
  agendaEntries: CASE_AGENDA_ENTRY_LIMIT,
};

function clip(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return { text: `${text.slice(0, limit)}…`, truncated: true };
}

function proposalFactId(proposalId: string): string {
  return `proposal:${proposalId}`;
}

function revisionFactId(role: CaseRevisionFact['role'], revision: number): string {
  return `revision:${role}:${revision}`;
}

/**
 * 检查事实 id：默认 check:<code>；同一 code 重复时追加该条的 0 基下标，
 * 保证 id 唯一且由事件内容确定。
 */
function checkFactIds(findings: readonly { code: string }[]): string[] {
  const seen = new Map<string, number>();
  return findings.map((finding, index) => {
    const count = seen.get(finding.code) ?? 0;
    seen.set(finding.code, count + 1);
    return count === 0 ? `check:${finding.code}` : `check:${finding.code}:${index}`;
  });
}

function revisionFacts(proposal: ProposalRecord, currentRevision: number): CaseRevisionFact[] {
  return [
    {
      factId: revisionFactId('baseline', proposal.baselineRevision),
      role: 'baseline',
      revision: proposal.baselineRevision,
      note: '提案记录时的基线 revision',
    },
    {
      factId: revisionFactId('proposed', proposal.projectRevision),
      role: 'proposed',
      revision: proposal.projectRevision,
      note: '记录提案事件的 revision；批准要求它等于当前 revision',
    },
    {
      factId: revisionFactId('current', currentRevision),
      role: 'current',
      revision: currentRevision,
      note: '当前项目 revision',
    },
  ];
}

function commandFacts(commands: readonly Command[]): CaseCommandFact[] {
  return commands.slice(0, CASE_COMMAND_LIMIT).map((command, index) => {
    const summary = clip(JSON.stringify(command), CASE_TEXT_LIMIT);
    return {
      factId: `command:${index}:${command.type}`,
      index,
      type: command.type,
      irreversible: IRREVERSIBLE_COMMAND_TYPES.has(command.type),
      summary: summary.text,
      summaryTruncated: summary.truncated,
    };
  });
}

function checkSection(proposal: ProposalRecord): CaseCheckSection {
  const ids = checkFactIds(proposal.check.findings);
  const findings = proposal.check.findings.slice(0, CASE_CHECK_LIMIT).map((finding, index) => {
    const message = clip(finding.message, CASE_TEXT_LIMIT);
    return {
      factId: ids[index]!,
      code: finding.code,
      severity: finding.severity,
      message: message.text,
      messageTruncated: message.truncated,
      commandIndex: finding.commandIndex,
      entityId: finding.entityId,
    };
  });
  return {
    blocking: proposal.check.blocking,
    warning: proposal.check.warning,
    total: proposal.check.findings.length,
    kept: findings.length,
    truncated: findings.length < proposal.check.findings.length,
    findings,
  };
}

function diffSection(proposal: ProposalRecord): CaseDiffSection {
  const { added, updated, removed } = proposal.diff;
  return {
    added,
    updated,
    removed,
    facts: [
      { factId: `diff:added:${added}`, kind: 'added', count: added },
      { factId: `diff:updated:${updated}`, kind: 'updated', count: updated },
      { factId: `diff:removed:${removed}`, kind: 'removed', count: removed },
    ],
  };
}

function agendaSection(bundle: AgendaBundle): CaseAgendaSection {
  const entries = bundle.entries.slice(0, CASE_AGENDA_ENTRY_LIMIT);
  return {
    factId: agendaBundleId(bundle.target),
    bundleId: bundle.bundleId,
    target: bundle.target,
    title: bundle.title,
    type: bundle.type,
    severity: bundle.severity,
    entryTotal: bundle.entryTotal,
    kept: entries.length,
    truncated: entries.length < bundle.entryTotal,
    entries: entries.map((entry) => ({
      factId: `inbox:${entry.entityId}`,
      entityId: entry.entityId,
      type: entry.type,
      severity: entry.severity,
      message: entry.message,
      closeHint: entry.closeHint,
    })),
    recommended: bundle.recommended,
    recommendationReason: bundle.recommendationReason,
  };
}

function optionConsequences(
  proposal: ProposalRecord,
  expired: boolean,
  approvedNotApplied: boolean,
  irreversibleTypes: readonly string[],
): { approve: string; reject: string; hold: string } {
  const irreversibleText =
    irreversibleTypes.length === 0 ? '' : `（不可逆：${irreversibleTypes.join(' / ')}）`;
  const approve =
    proposal.status === 'proposed'
      ? expired
        ? '会被拒绝（VERSION_CONFLICT）：基线已过期，请重新提案'
        : `会记录批准；之后可用 rdhub plan apply ${proposal.proposalId} 应用命令${irreversibleText}`
      : approvedNotApplied
        ? `不会执行：提案已批准未应用；应用请用 rdhub case apply ${proposal.proposalId} --option apply（等价于 rdhub plan apply ${proposal.proposalId}）`
        : proposal.status === 'rejected'
          ? '不会执行：提案已驳回；请重新提案'
          : '不会执行：提案已应用';
  const reject =
    proposal.status === 'proposed'
      ? '会记录驳回并移出判断队列；必须给出原因'
      : proposal.status === 'approved'
        ? '会被拒绝（INVALID_TRANSITION）：提案已批准'
        : proposal.status === 'rejected'
          ? '会被拒绝：提案已驳回'
          : '会被拒绝：提案已应用';
  const hold = approvedNotApplied
    ? `不写入任何事件：提案保持已批准未应用，等待人执行 rdhub case apply ${proposal.proposalId} --option apply（等价于 rdhub plan apply ${proposal.proposalId}）`
    : proposal.status === 'proposed'
      ? '不写入任何事件：提案保持待批并继续留在判断队列'
      : `不写入任何事件：提案保持${proposal.status === 'rejected' ? '已驳回' : '已应用'}状态`;
  return { approve, reject, hold };
}

function optionsOf(
  proposal: ProposalRecord,
  expired: boolean,
  approvedNotApplied: boolean,
  hasIrreversible: boolean,
  irreversibleTypes: readonly string[],
): CaseOption[] {
  const consequences = optionConsequences(
    proposal,
    expired,
    approvedNotApplied,
    irreversibleTypes,
  );
  const options: CaseOption[] = [
    {
      key: 'approve',
      label: '批准',
      command: `rdhub plan approve ${proposal.proposalId}`,
      // 批准一个含不可逆命令的提案等于放行不可逆执行：标记并永不推荐。
      irreversible: hasIrreversible,
      humanOnly: false,
      consequence: consequences.approve,
    },
    {
      key: 'reject',
      label: '驳回',
      command: `rdhub plan reject ${proposal.proposalId} --reason <原因>`,
      irreversible: false,
      humanOnly: false,
      consequence: consequences.reject,
    },
  ];
  // 应用是批准之后的独立动作：只在已批准未应用时给出，绝不与批准合并。
  if (approvedNotApplied) {
    options.push({
      key: 'apply',
      label: '应用',
      command: `rdhub case apply ${proposal.proposalId} --option apply`,
      // 含不可逆命令的应用标记为不可逆，永不推荐。
      irreversible: hasIrreversible,
      humanOnly: false,
      consequence: hasIrreversible
        ? `会执行提案命令（含不可逆：${irreversibleTypes.join(' / ')}）；执行后无法撤销，必须先看清命令`
        : '会执行提案命令并记录应用事实；这是批准之后的独立动作，不重放批准',
    });
  }
  options.push({
    key: 'hold',
    label: '暂不处理',
    command: null,
    irreversible: false,
    humanOnly: false,
    consequence: consequences.hold,
  });
  return options;
}

function unknownsOf(
  proposal: ProposalRecord,
  currentRevision: number,
  expired: boolean,
  approvedNotApplied: boolean,
  hasIrreversible: boolean,
  irreversibleFactIds: readonly string[],
  revisionFactIds: readonly string[],
  blockingCheckFactIds: readonly string[],
  inAgenda: boolean,
): CaseUnknown[] {
  const proposalFact = proposalFactId(proposal.proposalId);
  const unknowns: CaseUnknown[] = [];
  if (proposal.intent === null) {
    unknowns.push({
      code: 'intent_missing',
      message: '提案没有记录意图（旧事件）：只能按原因与命令判断',
      factIds: [proposalFact],
    });
  }
  if (expired) {
    unknowns.push({
      code: 'baseline_stale',
      message: `基线已过期：批准要求记录提案时的 revision ${proposal.projectRevision} 等于当前 revision ${currentRevision}`,
      factIds: [...revisionFactIds],
    });
  }
  if (hasIrreversible) {
    unknowns.push({
      code: 'irreversible_commands',
      message: '含不可逆命令：执行后无法撤销，后果不能由案件保证',
      factIds: [...irreversibleFactIds],
    });
  }
  if (!inAgenda) {
    unknowns.push({
      code: 'not_in_agenda',
      message: '提案不在判断台（已裁决或不在该版本）：没有可复用的严重度与关闭方式',
      factIds: [proposalFact],
    });
  }
  if (proposal.check.blocking > 0) {
    unknowns.push({
      code: 'check_blocking',
      message: `提案记录时有 ${proposal.check.blocking} 条 blocking 检查：批准前必须先处理`,
      factIds: [...blockingCheckFactIds],
    });
  }
  if (approvedNotApplied) {
    unknowns.push({
      code: 'approved_not_applied',
      message: '提案已批准但未应用：批准命令不可用，应用由人显式选择 apply',
      factIds: [proposalFact],
    });
  }
  if (proposal.status === 'rejected' || proposal.status === 'applied') {
    unknowns.push({
      code: 'proposal_closed',
      message: `提案已${proposal.status === 'rejected' ? '驳回' : '应用'}：批准与驳回都不能再执行`,
      factIds: [proposalFact],
    });
  }
  return unknowns;
}

/**
 * 保守建议：永远只有一条。
 *
 * - 已裁决 / 已应用 / 已批准未应用 → 暂不处理（不重放裁决，也不擅自应用）；
 * - 基线过期 → 暂不处理（批准会被 VERSION_CONFLICT 拒绝）；
 * - 含不可逆命令 → 暂不处理（永不推荐不可逆）；
 * - 有 blocking 检查 → 暂不处理（先处理检查）；
 * - 其余待批提案 → 批准。
 */
function recommendationOf(
  proposal: ProposalRecord,
  expired: boolean,
  approvedNotApplied: boolean,
  hasIrreversible: boolean,
  irreversibleFactIds: readonly string[],
  revisionFactIds: readonly string[],
  blockingCheckFactIds: readonly string[],
  agendaFactId: string | null,
): CaseRecommendation {
  const proposalFact = proposalFactId(proposal.proposalId);
  const hold = (reason: string, factIds: string[]): CaseRecommendation => ({
    option: 'hold',
    label: '暂不处理',
    command: null,
    reason,
    factIds,
  });

  if (proposal.status !== 'proposed') {
    // 已批准未应用且没有不可逆命令：可以显式应用；含不可逆命令时永不推荐。
    if (approvedNotApplied && !hasIrreversible) {
      return {
        option: 'apply',
        label: '应用',
        command: `rdhub case apply ${proposal.proposalId} --option apply`,
        reason: '提案已批准未应用，且没有不可逆命令：可显式应用；应用仍是独立动作',
        factIds: [proposalFact, ...revisionFactIds],
      };
    }
    return hold(
      approvedNotApplied
        ? '提案已批准未应用（含不可逆命令）：案件不重放批准，也永不推荐不可逆应用'
        : `提案状态为 ${proposal.status}：没有可安全执行的批准或驳回`,
      [proposalFact, ...revisionFactIds],
    );
  }
  if (expired) {
    return hold('基线已过期：批准会被 VERSION_CONFLICT 拒绝，先重新提案或驳回旧提案', [
      proposalFact,
      ...revisionFactIds,
    ]);
  }
  if (hasIrreversible) {
    return hold('含不可逆命令：永不推荐批准', [proposalFact, ...irreversibleFactIds]);
  }
  if (proposal.check.blocking > 0) {
    return hold('检查有 blocking：先处理再批准', [proposalFact, ...blockingCheckFactIds]);
  }
  return {
    option: 'approve',
    label: '批准',
    command: `rdhub plan approve ${proposal.proposalId}`,
    reason: '提案未过期、没有不可逆命令、没有 blocking 检查',
    factIds: [proposalFact, ...revisionFactIds, ...(agendaFactId === null ? [] : [agendaFactId])],
  };
}

function caseOfProposal(
  state: ProjectState,
  proposal: ProposalRecord,
  generatedAt: string,
  bundle: AgendaBundle | null,
  queueTotal: number,
): Case {
  const currentRevision = state.project.revision;
  const expired = proposal.projectRevision !== currentRevision;
  const approvedNotApplied =
    proposal.status === 'approved' && proposal.appliedRevision === null;

  const revisions = revisionFacts(proposal, currentRevision);
  const revisionFactIds = revisions.map((fact) => fact.factId);
  const commands = commandFacts(proposal.commands);
  const irreversibleCommands = proposal.commands
    .map((command, index) => ({ command, index }))
    .filter(({ command }) => IRREVERSIBLE_COMMAND_TYPES.has(command.type));
  const hasIrreversible = irreversibleCommands.length > 0;
  const irreversibleFactIds = irreversibleCommands.map(
    ({ command, index }) => `command:${index}:${command.type}`,
  );
  const irreversibleTypes = [...new Set(irreversibleCommands.map(({ command }) => command.type))];

  const checks = checkSection(proposal);
  const diff = diffSection(proposal);
  const agenda = bundle === null ? null : agendaSection(bundle);
  const blockingCheckFactIds = checks.findings
    .filter((finding) => finding.severity === 'blocking')
    .map((finding) => finding.factId);
  // 明细被截断时仍保留一条可追溯的依据：退回提案事实本身。
  const blockingBasis =
    blockingCheckFactIds.length === 0
      ? [proposalFactId(proposal.proposalId)]
      : blockingCheckFactIds;

  return {
    schemaVersion: CASE_SCHEMA_VERSION,
    generatedAt,
    projectId: state.project.id,
    revision: currentRevision,
    status: 'ready',
    note: null,
    queueTotal,
    target: { kind: 'proposal', id: proposal.proposalId },
    inquiry: null,
    finding: null,
    decision: null,
    round: null,
    risk: null,
    delivery: null,
    proposal: {
      factId: proposalFactId(proposal.proposalId),
      proposalId: proposal.proposalId,
      planId: proposal.planId,
      reason: proposal.reason,
      intent: proposal.intent ?? null,
      status: proposal.status,
      proposedAt: proposal.proposedAt,
      baselineRevision: proposal.baselineRevision,
      proposedRevision: proposal.projectRevision,
      currentRevision,
      expired,
      approvedNotApplied,
      revisions,
      commandTotal: proposal.commands.length,
      commandTruncated: commands.length < proposal.commands.length,
      commands,
      checks,
      diff,
    },
    agenda,
    options: optionsOf(proposal, expired, approvedNotApplied, hasIrreversible, irreversibleTypes),
    unknowns: unknownsOf(
      proposal,
      currentRevision,
      expired,
      approvedNotApplied,
      hasIrreversible,
      irreversibleFactIds,
      revisionFactIds,
      blockingBasis,
      agenda !== null,
    ),
    recommendation: recommendationOf(
      proposal,
      expired,
      approvedNotApplied,
      hasIrreversible,
      irreversibleFactIds,
      revisionFactIds,
      blockingBasis,
      agenda?.factId ?? null,
    ),
    limits: LIMITS,
  };
}

function emptyCase(
  state: ProjectState,
  generatedAt: string,
  queueTotal: number,
  note: string,
): Case {
  return {
    schemaVersion: CASE_SCHEMA_VERSION,
    generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    status: 'empty',
    note,
    queueTotal,
    target: null,
    proposal: null,
    inquiry: null,
    finding: null,
    decision: null,
    round: null,
    risk: null,
    delivery: null,
    agenda: null,
    options: [],
    unknowns: [],
    recommendation: null,
    limits: LIMITS,
  };
}

// ---------------------------------------------------------------------------
// T2：目标分派与固定映射（只搬运既有投影，不新增规则）
// ---------------------------------------------------------------------------

/** 一个已解析的成案目标；只有对应分节非空。 */
interface ResolvedCaseTarget {
  target: CaseTarget;
  proposal: ProposalRecord | null;
  inquiry: InquiryEntry | null;
  finding: FindingRecord | null;
  decision: DecisionRecord | null;
  roundItemId: string | null;
}

function resolvedTarget(target: CaseTarget): ResolvedCaseTarget {
  return {
    target,
    proposal: null,
    inquiry: null,
    finding: null,
    decision: null,
    roundItemId: null,
  };
}

function unsupportedTarget(kind: string, id: string): DomainError {
  return new DomainError(
    'INVALID_ARGUMENT',
    `不支持的目标类型：${kind}（支持 ${CASE_TARGET_KINDS.join(' / ')}）`,
    { kind, id },
  );
}

/** 显式 `kind:id` 前缀：只在整串 id 没有命中时才尝试，避免拆坏自带冒号的 id。 */
function resolveKindPrefixedTarget(
  state: ProjectState,
  ref: string,
): ResolvedCaseTarget | null {
  const separator = ref.indexOf(':');
  if (separator <= 0) return null;
  const kind = ref.slice(0, separator);
  const id = ref.slice(separator + 1).trim();
  if (id.length === 0) return null;

  switch (kind) {
    case 'proposal': {
      const proposal = findProposal(state, id);
      return { ...resolvedTarget({ kind: 'proposal', id: proposal.proposalId }), proposal };
    }
    case 'inquiry': {
      const inquiry = findInquiry(state, id);
      if (inquiry === null) {
        throw new DomainError('NODE_NOT_FOUND', `问询不存在：${id}`, { inquiryId: id });
      }
      return { ...resolvedTarget({ kind: 'inquiry', id: inquiry.id }), inquiry };
    }
    case 'finding': {
      const finding = findFinding(state, id);
      if (finding === null) {
        throw new DomainError('NODE_NOT_FOUND', `发现不存在：${id}`, { findingId: id });
      }
      return { ...resolvedTarget({ kind: 'finding', id: finding.findingId }), finding };
    }
    case 'decision': {
      const decision = projectDecisions(state).find((entry) => entry.decisionId === id);
      if (decision === undefined) {
        throw new DomainError('NODE_NOT_FOUND', `决策不存在：${id}`, { decisionId: id });
      }
      return {
        ...resolvedTarget({ kind: 'decision', id: decision.decisionId }),
        decision,
      };
    }
    case 'round': {
      for (const itemId of roundItemIds(state)) {
        if (itemId === id || projectRounds(state, itemId).some((round) => round.roundId === id)) {
          return { ...resolvedTarget({ kind: 'round', id: itemId }), roundItemId: itemId };
        }
      }
      const work = parseWorkPlanId(id);
      if (work !== null && state.items[work.itemId] !== undefined) {
        return {
          ...resolvedTarget({ kind: 'round', id: work.itemId }),
          roundItemId: work.itemId,
        };
      }
      throw new DomainError('NODE_NOT_FOUND', `回合目标不存在：${id}`, { roundId: id });
    }
    case 'risk': {
      const risk = state.items[id];
      if (risk === undefined || risk.deletedAt !== null || risk.type !== 'risk') {
        throw new DomainError('NODE_NOT_FOUND', `风险不存在：${id}`, { riskId: id });
      }
      return resolvedTarget({ kind: 'risk', id });
    }
    case 'delivery': {
      const version = state.versions[id];
      if (version === undefined || version.deletedAt !== null) {
        throw new DomainError('NODE_NOT_FOUND', `版本不存在：${id}`, { versionId: id });
      }
      return resolvedTarget({ kind: 'delivery', id: version.id });
    }
    case 'item':
    case 'version':
    case 'qa':
    case 'goal':
    case 'system':
    case 'unknown':
      throw unsupportedTarget(kind, id);
    default:
      return null;
  }
}

/**
 * 解析案件目标：先精确 id，再提案 planId / 回合变更集 id / 有回合的事项 id，
 * 最后才尝试显式 `kind:id` 前缀。
 *
 * 同一引用命中多个类型时保持 DUPLICATE，绝不按导入顺序悄悄选一个；
 * 命中不支持的实体类型时固定 INVALID_ARGUMENT；完全不存在时 NODE_NOT_FOUND。
 */
function resolveCaseTarget(state: ProjectState, ref: string): ResolvedCaseTarget {
  const target = typeof ref === 'string' ? ref.trim() : '';
  if (target.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '案件目标不能为空', { ref });
  }

  const matches: ResolvedCaseTarget[] = [];
  for (const proposal of projectProposals(state)) {
    if (proposal.proposalId !== target) continue;
    matches.push({ ...resolvedTarget({ kind: 'proposal', id: proposal.proposalId }), proposal });
  }
  const inquiry = findInquiry(state, target);
  if (inquiry !== null) {
    matches.push({ ...resolvedTarget({ kind: 'inquiry', id: inquiry.id }), inquiry });
  }
  const finding = findFinding(state, target);
  if (finding !== null) {
    matches.push({ ...resolvedTarget({ kind: 'finding', id: finding.findingId }), finding });
  }
  const risk = state.items[target];
  if (risk !== undefined && risk.deletedAt === null && risk.type === 'risk') {
    matches.push(resolvedTarget({ kind: 'risk', id: risk.id }));
  }
  for (const decision of projectDecisions(state)) {
    if (decision.decisionId !== target) continue;
    matches.push({
      ...resolvedTarget({ kind: 'decision', id: decision.decisionId }),
      decision,
    });
  }
  for (const itemId of roundItemIds(state)) {
    if (!projectRounds(state, itemId).some((round) => round.roundId === target)) continue;
    matches.push({ ...resolvedTarget({ kind: 'round', id: itemId }), roundItemId: itemId });
  }

  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `案件目标不唯一：${target}`, {
      target,
      candidates: matches.map((match) => `${match.target.kind}:${match.target.id}`),
    });
  }
  if (matches.length === 1) return matches[0]!;

  // 提案还接受 planId：与 findProposal 同口径，不存在才继续往下找。
  try {
    const proposal = findProposal(state, target);
    return { ...resolvedTarget({ kind: 'proposal', id: proposal.proposalId }), proposal };
  } catch (error) {
    if (!(error instanceof DomainError) || error.code !== 'NODE_NOT_FOUND') throw error;
  }

  // 回合还接受 work 变更集 id（work:<事项>:<revision>）。
  const work = parseWorkPlanId(target);
  if (work !== null && state.items[work.itemId] !== undefined) {
    return {
      ...resolvedTarget({ kind: 'round', id: work.itemId }),
      roundItemId: work.itemId,
    };
  }

  // 有回合事件的事项 id 也可以直接成案。
  if (state.items[target] !== undefined && roundItemIds(state).includes(target)) {
    return { ...resolvedTarget({ kind: 'round', id: target }), roundItemId: target };
  }

  const prefixed = resolveKindPrefixedTarget(state, target);
  if (prefixed !== null) return prefixed;

  const unsupportedKind =
    state.items[target] !== undefined
      ? 'item'
      : state.versions[target] !== undefined
        ? 'version'
        : state.goals?.[target] !== undefined
          ? 'goal'
          : state.systems[target] !== undefined
            ? 'system'
            : null;
  if (unsupportedKind !== null) throw unsupportedTarget(unsupportedKind, target);

  throw new DomainError('NODE_NOT_FOUND', `案件目标不存在：${target}`, { target });
}

/** 案件外壳：单目标、单分节；没有的分节显式为 null。 */
function caseOfSection(
  state: ProjectState,
  generatedAt: string,
  queueTotal: number,
  target: CaseTarget,
  bundle: AgendaBundle | null,
  section: Partial<
    Pick<
      Case,
      'proposal' | 'inquiry' | 'finding' | 'decision' | 'round' | 'risk' | 'delivery'
    >
  >,
  options: CaseOption[],
  unknowns: CaseUnknown[],
  recommendation: CaseRecommendation | null,
): Case {
  return {
    schemaVersion: CASE_SCHEMA_VERSION,
    generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    status: 'ready',
    note: null,
    queueTotal,
    target,
    proposal: null,
    inquiry: null,
    finding: null,
    decision: null,
    round: null,
    risk: null,
    delivery: null,
    ...section,
    agenda: bundle === null ? null : agendaSection(bundle),
    options,
    unknowns,
    recommendation,
    limits: LIMITS,
  };
}

/** 判断台 bundle：先按目标直接匹配，再按条目实体 / 回合变更集匹配。 */
function agendaBundleForTarget(agenda: Agenda, target: CaseTarget): AgendaBundle | null {
  for (const bundle of agenda.bundles) {
    if (
      (target.kind === 'proposal' ||
        target.kind === 'inquiry' ||
        target.kind === 'decision' ||
        target.kind === 'risk') &&
      bundle.target.kind === target.kind &&
      bundle.target.id === target.id
    ) {
      return bundle;
    }
    if (target.kind === 'finding' && bundle.entries.some((entry) => entry.entityId === target.id)) {
      return bundle;
    }
    if (
      target.kind === 'delivery' &&
      bundle.target.kind === 'version' &&
      bundle.target.id === target.id &&
      bundle.entries.some((entry) => entry.type === 'delivery')
    ) {
      return bundle;
    }
    if (
      target.kind === 'round' &&
      bundle.entries.some(
        (entry) =>
          entry.target.kind === 'round' &&
          (entry.target.id.startsWith(`work:${target.id}:`) ||
            entry.entityId.startsWith(`work:${target.id}:`)),
      )
    ) {
      return bundle;
    }
  }
  return null;
}

/** agenda bundle → 案件目标；不支持的 bundle 返回 null，由调用方跳过。 */
function caseTargetOfBundle(bundle: AgendaBundle): CaseTarget | null {
  switch (bundle.target.kind) {
    case 'proposal':
      return { kind: 'proposal', id: bundle.target.id };
    case 'inquiry':
      return { kind: 'inquiry', id: bundle.target.id };
    case 'decision':
      return { kind: 'decision', id: bundle.target.id };
    case 'round': {
      const work = parseWorkPlanId(bundle.target.id);
      return work === null ? null : { kind: 'round', id: work.itemId };
    }
    case 'risk':
      return { kind: 'risk', id: bundle.target.id };
    case 'version': {
      // 版本 bundle 只有在带 delivery 条目时才是交付案件；其它版本事实不冒充。
      const delivery = bundle.entries.find((candidate) => candidate.type === 'delivery');
      return delivery === undefined ? null : { kind: 'delivery', id: bundle.target.id };
    }
    case 'item':
    case 'unknown': {
      const entry = bundle.entries.find((candidate) => candidate.type === 'review_finding');
      return entry === undefined ? null : { kind: 'finding', id: entry.entityId };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 问询
// ---------------------------------------------------------------------------

function inquiryFactId(id: string): string {
  return `inquiry:${id}`;
}

function inquiryOptionFactId(index: number): string {
  return `inquiry-option:${index}`;
}

function inquirySection(entry: InquiryEntry): CaseInquirySection {
  const options = entry.options.slice(0, CASE_INQUIRY_OPTION_LIMIT).map((option, index) => ({
    factId: inquiryOptionFactId(index),
    index,
    label: option.label,
    tradeoff: option.tradeoff,
    recommended: entry.recommendationIndex === index,
  }));
  return {
    factId: inquiryFactId(entry.id),
    inquiryId: entry.id,
    status: entry.status,
    blocking: entry.blocking,
    scope: entry.scope,
    scopeId: entry.scopeId,
    scopeName: entry.scopeName,
    staleScope: entry.staleScope,
    question: entry.question,
    askedBy: entry.askedBy,
    askedRevision: entry.askedRevision,
    askedAt: entry.askedAt,
    age: entry.age,
    optionTotal: entry.options.length,
    options,
    recommendationIndex: entry.recommendationIndex,
    answer: entry.answer,
  };
}

const INQUIRY_ANSWER_EFFECT =
  '只追加回答事实：blocking 只是注意力，回答不改变验收、进度或完成状态，也不是门禁';

function inquiryOptions(entry: InquiryEntry): CaseOption[] {
  const options: CaseOption[] = [];
  if (entry.status === 'open') {
    entry.options.slice(0, CASE_INQUIRY_OPTION_LIMIT).forEach((option, index) => {
      options.push({
        key: `answer:${index}`,
        label: `回答：${option.label}`,
        command: `rdhub inquiry answer ${entry.id} --option ${index} --reason <原因>`,
        irreversible: false,
        humanOnly: false,
        consequence: `${INQUIRY_ANSWER_EFFECT}${
          option.tradeoff === null ? '' : `；取舍：${option.tradeoff}`
        }`,
      });
    });
    options.push({
      key: 'answer-text',
      label: '自由回答',
      command: `rdhub inquiry answer ${entry.id} --text <回答> --reason <原因>`,
      irreversible: false,
      humanOnly: false,
      consequence: `${INQUIRY_ANSWER_EFFECT}；同一问询只能回答一次`,
    });
  }
  options.push({
    key: 'open',
    label: '打开问询',
    command: 'rdhub inquiries --status open',
    irreversible: false,
    humanOnly: false,
    consequence: '只读：列出问询投影，不写入任何事件',
  });
  options.push({
    key: 'hold',
    label: '暂不处理',
    command: null,
    irreversible: false,
    humanOnly: false,
    consequence: '不写入任何事件：问询保持当前状态',
  });
  return options;
}

/**
 * 只有推荐选项存在且唯一时才给建议：仍不自动回答，命令只是待执行的回答。
 * 已回答、没有 recommendationIndex 或标签不唯一时返回 null。
 */
function inquiryRecommendation(
  entry: InquiryEntry,
  options: readonly CaseOption[],
): CaseRecommendation | null {
  if (entry.status !== 'open') return null;
  const index = entry.recommendationIndex;
  if (index === null) return null;
  const option = entry.options[index];
  if (option === undefined) return null;
  if (entry.options.filter((candidate) => candidate.label === option.label).length !== 1) {
    return null;
  }
  const key = `answer:${index}` as CaseOptionKey;
  const caseOption = options.find((candidate) => candidate.key === key);
  if (caseOption === undefined || caseOption.command === null) return null;
  return {
    option: key,
    label: caseOption.label,
    command: caseOption.command,
    reason: `问询记录了唯一建议选项「${option.label}」；建议不自动回答，仍需人确认后执行命令`,
    factIds: [inquiryFactId(entry.id), inquiryOptionFactId(index)],
  };
}

function inquiryUnknowns(entry: InquiryEntry): CaseUnknown[] {
  const factId = inquiryFactId(entry.id);
  const unknowns: CaseUnknown[] = [];
  if (entry.blocking) {
    unknowns.push({
      code: 'blocking_attention',
      message: 'blocking 只是注意力：回答不改变验收、进度或完成状态，也不是门禁',
      factIds: [factId],
    });
  }
  if (entry.staleScope) {
    unknowns.push({
      code: 'stale_scope',
      message: '范围实体已删除或不存在：只能按记录时的范围 id 理解',
      factIds: [factId],
    });
  }
  if (entry.status === 'answered') {
    unknowns.push({
      code: 'already_answered',
      message: '问询已回答：同一问询只能回答一次，不再提供回答选项',
      factIds: [factId],
    });
  }
  if (entry.options.length === 0) {
    unknowns.push({
      code: 'no_options',
      message: '问询没有可用选项：只能自由回答或打开判断包',
      factIds: [factId],
    });
  }
  return unknowns;
}

function caseOfInquiry(
  state: ProjectState,
  entry: InquiryEntry,
  generatedAt: string,
  bundle: AgendaBundle | null,
  queueTotal: number,
): Case {
  const section = inquirySection(entry);
  const options = inquiryOptions(entry);
  return caseOfSection(
    state,
    generatedAt,
    queueTotal,
    { kind: 'inquiry', id: entry.id },
    bundle,
    { inquiry: section },
    options,
    inquiryUnknowns(entry),
    inquiryRecommendation(entry, options),
  );
}

// ---------------------------------------------------------------------------
// 发现
// ---------------------------------------------------------------------------

function findingFactId(id: string): string {
  return `finding:${id}`;
}

function findingResolutionFactId(index: number, resolution: FindingResolution | null): string {
  return `finding-resolution:${index}:${resolution ?? 'none'}`;
}

function findingResolutionFact(
  record: FindingResolutionRecord,
  index: number,
): CaseFindingResolutionFact {
  return {
    factId: findingResolutionFactId(index, record.resolution),
    resolution: record.resolution,
    reason: record.reason,
    reviewAt: record.reviewAt,
    projectRevision: record.projectRevision,
    recordedAt: record.recordedAt,
    actorId: record.actorId,
    actorType: record.actorType,
  };
}

function findingSection(finding: FindingRecord): CaseFindingSection {
  const indexed = finding.resolutions.map((record, index) => ({ record, index }));
  const kept = indexed.slice(-CASE_FINDING_RESOLUTION_LIMIT);
  const resolutions = kept.map(({ record, index }) => findingResolutionFact(record, index));
  return {
    factId: findingFactId(finding.findingId),
    findingId: finding.findingId,
    itemId: finding.itemId,
    criterionId: finding.criterionId,
    findingStatus: finding.findingStatus,
    kind: finding.kind,
    note: finding.note,
    evidenceId: finding.evidenceId,
    changeId: finding.changeId,
    reviewId: finding.reviewId,
    reviewEventId: finding.reviewEventId,
    recordedRevision: finding.recordedRevision,
    recordedAt: finding.recordedAt,
    actorId: finding.actorId,
    actorType: finding.actorType,
    status: finding.status,
    resolutionTotal: finding.resolutions.length,
    kept: resolutions.length,
    truncated: resolutions.length < finding.resolutions.length,
    resolutions,
    latestResolution: resolutions.at(-1) ?? null,
    completesItem: false,
  };
}

const FINDING_RESOLUTION_CONSEQUENCE: Record<FindingResolution, string> = {
  fixed: '记录处置 fixed：只说明问题已修复，不等于事项完成、验收通过或发现重开',
  accepted: '记录处置 accepted：接受该风险，不等于事项完成或验收通过',
  deferred: '记录处置 deferred：延后处理（可带复核日期），不等于事项完成',
  invalid: '记录处置 invalid：判定发现无效，不等于事项完成或验收通过',
};

function findingOptions(
  state: ProjectState,
  finding: FindingRecord,
): CaseOption[] {
  const options: CaseOption[] = FINDING_RESOLUTIONS.map((resolution) => ({
    key: `resolve:${resolution}` as CaseOptionKey,
    label: `处置：${resolution}`,
    command:
      resolution === 'deferred'
        ? `rdhub finding resolve ${finding.findingId} --resolution deferred --reason <原因> --review-at <YYYY-MM-DD>`
        : `rdhub finding resolve ${finding.findingId} --resolution ${resolution} --reason <原因>`,
    irreversible: false,
    humanOnly: false,
    consequence: `${FINDING_RESOLUTION_CONSEQUENCE[resolution]}；处置只追加 finding.resolved`,
  }));
  options.push({
    key: 'open',
    label: '打开未决发现',
    command:
      finding.itemId !== null && state.items[finding.itemId] !== undefined
        ? `rdhub findings --item ${finding.itemId}`
        : 'rdhub findings --status open',
    irreversible: false,
    humanOnly: false,
    consequence: '只读：列出发现与处置历史，不写入任何事件',
  });
  options.push({
    key: 'hold',
    label: '暂不处理',
    command: null,
    irreversible: false,
    humanOnly: false,
    consequence: '不写入任何事件：发现保持当前状态',
  });
  return options;
}

function findingUnknowns(state: ProjectState, finding: FindingRecord): CaseUnknown[] {
  const factId = findingFactId(finding.findingId);
  const unknowns: CaseUnknown[] = [];
  if (finding.itemId === null || state.items[finding.itemId] === undefined) {
    unknowns.push({
      code: 'item_missing',
      message: '发现对应的事项不存在：无法解析当前验收条件',
      factIds: [factId],
    });
  } else if (state.items[finding.itemId]!.deletedAt !== null) {
    unknowns.push({
      code: 'item_deleted',
      message: '发现对应的事项已删除：处置仍可记录，但不能代表事项仍在推进',
      factIds: [factId],
    });
  }
  if (finding.status === 'resolved') {
    const latest = finding.latestResolution;
    unknowns.push({
      code: 'already_resolved',
      message: '发现已有处置：再次处置只追加新事实，不重开发现，也不改变事项状态',
      factIds: [
        factId,
        ...(latest === null
          ? []
          : [findingResolutionFactId(finding.resolutions.length - 1, latest.resolution)]),
      ],
    });
  }
  if (finding.findingStatus === 'pass') {
    unknowns.push({
      code: 'pass_not_actionable',
      message: '该发现状态为 pass：条件已满足，处置不是完成门禁',
      factIds: [factId],
    });
  }
  return unknowns;
}

function caseOfFinding(
  state: ProjectState,
  finding: FindingRecord,
  generatedAt: string,
  bundle: AgendaBundle | null,
  queueTotal: number,
): Case {
  const section = findingSection(finding);
  const options = findingOptions(state, finding);
  const open = options.find((option) => option.key === 'open');
  return caseOfSection(
    state,
    generatedAt,
    queueTotal,
    { kind: 'finding', id: finding.findingId },
    bundle,
    { finding: section },
    options,
    findingUnknowns(state, finding),
    open === undefined
      ? null
      : {
          option: 'open',
          label: open.label,
          command: open.command,
          reason: '四种处置结论需要人判断；处置只记录结论，不等于事项完成',
          factIds: [section.factId],
        },
  );
}

// ---------------------------------------------------------------------------
// 决定
// ---------------------------------------------------------------------------

function decisionFactId(id: string): string {
  return `decision:${id}`;
}

function decisionOptionFactId(key: string): string {
  return `decision-option:${key}`;
}

function decisionSection(record: DecisionRecord): CaseDecisionSection {
  const options = record.options.slice(0, CASE_DECISION_OPTION_LIMIT).map((option) => {
    const irreversibleTypes = [
      ...new Set(
        option.commands
          .filter((command) => DECISION_IRREVERSIBLE_COMMANDS.has(command.type))
          .map((command) => command.type),
      ),
    ];
    return {
      factId: decisionOptionFactId(option.key),
      key: option.key,
      label: option.label,
      tradeoff: option.tradeoff,
      commandCount: option.commands.length,
      commandTypes: [...new Set(option.commands.map((command) => command.type))],
      irreversible: irreversibleTypes.length > 0,
      irreversibleTypes,
      recommended: record.recommendation === option.key,
    };
  });
  return {
    factId: decisionFactId(record.decisionId),
    decisionId: record.decisionId,
    title: record.title,
    question: record.question,
    reason: record.reason,
    baseRevision: record.baseRevision,
    recommendation: record.recommendation,
    refs: record.refs,
    supersedes: record.supersedes,
    revisitWhen: record.revisitWhen,
    status: record.status,
    recordedRevision: record.projectRevision,
    recordedAt: record.recordedAt,
    supersededBy: record.supersededBy,
    resolution: record.resolution,
    revisitCandidate: record.revisitCandidate,
    optionTotal: record.options.length,
    options,
  };
}

function decisionOptions(record: DecisionRecord, section: CaseDecisionSection): CaseOption[] {
  const options: CaseOption[] = section.options.map((option) => {
    const key = `decide:${option.key}` as CaseOptionKey;
    if (record.status !== 'open') {
      return {
        key,
        label: `选择：${option.label}`,
        command: null,
        irreversible: option.irreversible,
        humanOnly: true,
        consequence: `决策状态为 ${record.status}：不能再裁决；打开简报查看已有结论`,
      };
    }
    if (option.irreversible) {
      return {
        key,
        label: `选择（转提案）：${option.label}`,
        command: null,
        irreversible: true,
        humanOnly: true,
        consequence:
          `不能直接裁决：选项含不可逆或受限命令 ${option.irreversibleTypes.join(' / ')}；` +
          '请转提案：rdhub decide propose --from <文件>，批准后再应用',
      };
    }
    return {
      key,
      label: `裁决：${option.label}`,
      command: `rdhub decide resolve ${record.decisionId} --option ${option.key} --reason <原因>`,
      irreversible: false,
      humanOnly: true,
      consequence:
        option.commandCount === 0
          ? '人专属裁决：Agent 不能执行；该选项没有内嵌命令，只记录裁决'
          : `人专属裁决：Agent 不能执行；会记录裁决并执行该选项的 ${option.commandCount} 条可逆命令`,
    };
  });
  options.push({
    key: 'open',
    label: '打开决定简报',
    command: `rdhub decide context --target decision:${record.decisionId}`,
    irreversible: false,
    humanOnly: false,
    consequence: '只读：查看决定上下文与选项，不写入任何事件',
  });
  options.push({
    key: 'hold',
    label: '暂不处理',
    command: null,
    irreversible: false,
    humanOnly: false,
    consequence: '不写入任何事件：决定保持当前状态',
  });
  return options;
}

function decisionRecommendation(
  record: DecisionRecord,
  section: CaseDecisionSection,
  options: readonly CaseOption[],
): CaseRecommendation {
  const openOption = options.find((option) => option.key === 'open')!;
  const recommendedKey = record.recommendation;
  if (record.status === 'open' && recommendedKey !== null) {
    const optionFact = section.options.find((option) => option.key === recommendedKey);
    const caseOption = options.find(
      (option) => option.key === (`decide:${recommendedKey}` as CaseOptionKey),
    );
    if (
      optionFact !== undefined &&
      caseOption !== undefined &&
      caseOption.command !== null &&
      !caseOption.irreversible
    ) {
      return {
        option: caseOption.key,
        label: caseOption.label,
        command: caseOption.command,
        reason: `决策记录了唯一建议选项「${optionFact.label}」；裁决人专属，建议不自动执行`,
        factIds: [section.factId, optionFact.factId],
      };
    }
    return {
      option: 'open',
      label: openOption.label,
      command: openOption.command,
      reason: '记录的推荐选项不可直接裁决（含不可逆命令或已关闭）：只建议打开简报',
      factIds: [
        section.factId,
        ...(optionFact === undefined ? [] : [optionFact.factId]),
      ],
    };
  }
  return {
    option: 'open',
    label: openOption.label,
    command: openOption.command,
    reason: '裁决人专属：建议先打开简报，不自动裁决',
    factIds: [section.factId],
  };
}

function decisionUnknowns(record: DecisionRecord, section: CaseDecisionSection): CaseUnknown[] {
  const unknowns: CaseUnknown[] = [];
  if (record.status !== 'open') {
    unknowns.push({
      code: 'decision_closed',
      message: `决策已${record.status === 'resolved' ? '裁决' : '被取代'}：不能再执行裁决命令`,
      factIds: [section.factId],
    });
  }
  for (const option of section.options) {
    if (!option.irreversible) continue;
    unknowns.push({
      code: 'irreversible_option',
      message: `选项「${option.label}」含不可逆或受限命令：只能转提案，不能直接裁决`,
      factIds: [option.factId],
    });
  }
  if (
    record.recommendation !== null &&
    section.options.find((option) => option.key === record.recommendation)?.irreversible === true
  ) {
    unknowns.push({
      code: 'recommendation_requires_proposal',
      message: '决策记录的推荐选项含不可逆命令：案件只给转提案提示',
      factIds: [section.factId, decisionOptionFactId(record.recommendation)],
    });
  }
  if (record.revisitCandidate !== null) {
    unknowns.push({
      code: 'revisit_candidate',
      message: `已裁决决定可回访：条件「${record.revisitCandidate.revisitWhen}」，其后 ${record.revisitCandidate.eventCount} 条事件`,
      factIds: [section.factId],
    });
  }
  return unknowns;
}

function caseOfDecision(
  state: ProjectState,
  record: DecisionRecord,
  generatedAt: string,
  bundle: AgendaBundle | null,
  queueTotal: number,
): Case {
  const section = decisionSection(record);
  const options = decisionOptions(record, section);
  return caseOfSection(
    state,
    generatedAt,
    queueTotal,
    { kind: 'decision', id: record.decisionId },
    bundle,
    { decision: section },
    options,
    decisionUnknowns(record, section),
    decisionRecommendation(record, section, options),
  );
}

// ---------------------------------------------------------------------------
// 回合
// ---------------------------------------------------------------------------

function roundFactId(itemId: string): string {
  return `round:${itemId}`;
}

function roundSection(
  state: ProjectState,
  itemId: string,
  generatedAt: string,
): CaseRoundSection {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }
  const rounds = projectRounds(state, itemId);
  const kept = rounds.slice(-CASE_ROUND_LIMIT);
  const openRound = rounds.find((round) => round.close === null) ?? null;
  const latestClosed = [...rounds].reverse().find((round) => round.close !== null) ?? null;

  const episode = buildWorkEpisode(state, itemId, {
    generatedAt,
    limit: CASE_ROUND_ENTRY_LIMIT,
  });
  const noFinalVerdict = episode.verdict.id === 'continue';
  const pendingHandoffs = [...episode.thread.pendingHandoffs];
  const blocking = episode.reconcile.deviations.filter(
    (deviation) => deviation.severity === 'blocking',
  );
  const blockingAcknowledged = blocking.filter((deviation) => deviation.acknowledged).length;
  const blockingUnacknowledged = blocking.length - blockingAcknowledged;

  const judgments: CaseRoundJudgmentFact[] = [];
  if (noFinalVerdict) {
    judgments.push({
      factId: `round-verdict:${itemId}:continue`,
      kind: 'no_final_verdict',
      entityId: itemId,
      message: `没有最终裁决（continue）：${episode.verdict.reason}`,
      acknowledged: null,
    });
  }
  for (const planId of pendingHandoffs) {
    judgments.push({
      factId: `handoff:${planId}`,
      kind: 'handoff_pending',
      entityId: planId,
      message: `回流待处理：${planId} 尚未应用`,
      acknowledged: null,
    });
  }
  const seenDeviations = new Map<string, number>();
  for (const deviation of blocking) {
    if (deviation.acknowledged) continue;
    const base = `deviation:${deviation.code}:${deviation.entityId}`;
    const count = seenDeviations.get(base) ?? 0;
    seenDeviations.set(base, count + 1);
    judgments.push({
      factId: count === 0 ? base : `${base}:${count}`,
      kind: 'blocking_deviation',
      entityId: deviation.entityId,
      message: `未确认 blocking 偏差 ${deviation.code}：${deviation.message}`,
      acknowledged: false,
    });
  }

  return {
    factId: roundFactId(itemId),
    itemId,
    itemName: item.name,
    roundTotal: rounds.length,
    kept: kept.length,
    truncated: kept.length < rounds.length,
    rounds: kept,
    openRound,
    latestClosed,
    workPlanId: episode.thread.previousRound?.workPlanId ?? null,
    verdict: episode.verdict.id,
    verdictReason: episode.verdict.reason,
    noFinalVerdict,
    pendingHandoffs,
    openQuestions: roundSectionOf(episode.openQuestions, CASE_ROUND_ENTRY_LIMIT),
    blockingDeviations: roundSectionOf(blocking, CASE_ROUND_ENTRY_LIMIT),
    blockingAcknowledged,
    blockingUnacknowledged,
    judgments,
  };
}

function roundOptions(section: CaseRoundSection): CaseOption[] {
  const options: CaseOption[] = [];
  if (section.openRound !== null) {
    options.push({
      key: 'round-close',
      label: '关闭回合',
      command: `rdhub round close ${section.itemName} --summary <文本> --reason <原因>`,
      irreversible: false,
      humanOnly: false,
      consequence:
        '只关闭回合窗口并记录摘要 / 原因：不给出最终工作裁决，也不完成事项',
    });
  }
  options.push({
    key: 'work:accept',
    label: '最终裁决：受理',
    command: `rdhub work close ${section.itemName} --verdict accept --reason <原因>`,
    irreversible: true,
    humanOnly: true,
    consequence: '受理是最终裁决并导向完成事项（不可逆）；案件永不推荐它',
  });
  options.push({
    key: 'work:rework',
    label: '最终裁决：打回',
    command: `rdhub work close ${section.itemName} --verdict rework --reason <原因>`,
    irreversible: false,
    humanOnly: true,
    consequence: '记录打回并重开事项：不完成事项',
  });
  options.push({
    key: 'work:redirect',
    label: '最终裁决：改向',
    command: `rdhub work close ${section.itemName} --verdict redirect --reason <原因> --goal <新目标>`,
    irreversible: false,
    humanOnly: true,
    consequence: '记录改向并更新目标：不完成事项',
  });
  options.push({
    key: 'open',
    label: '打开工作回合',
    command: `rdhub work ${section.itemName}`,
    irreversible: false,
    humanOnly: false,
    consequence: '只读：查看契约、验收、未决与回合事实，不写入任何事件',
  });
  options.push({
    key: 'hold',
    label: '暂不处理',
    command: null,
    irreversible: false,
    humanOnly: false,
    consequence: '不写入任何事件：回合与事项保持当前状态',
  });
  return options;
}

function roundUnknowns(section: CaseRoundSection): CaseUnknown[] {
  const unknowns: CaseUnknown[] = [];
  if (section.roundTotal === 0) {
    unknowns.push({
      code: 'no_round_records',
      message: '事项没有显式 round/v1 记录：回合判断只能来自工作投影',
      factIds: [section.factId],
    });
  }
  if (section.openRound === null) {
    unknowns.push({
      code: 'no_open_round',
      message: '没有开放回合：只能查看历史或开始新回合',
      factIds: [section.factId],
    });
  }
  if (section.verdict === 'accept') {
    unknowns.push({
      code: 'already_accepted',
      message: '工作投影已有受理裁决：案件不重放裁决，也不自动完成事项',
      factIds: [section.factId],
    });
  }
  return unknowns;
}

/**
 * 回合建议：永远只建议只读打开，不自动 accept。
 * 依据事实 id 全部来自回合分节里已有的判断事实。
 */
function roundRecommendation(section: CaseRoundSection): CaseRecommendation {
  const reasons: string[] = [];
  if (section.noFinalVerdict) reasons.push('没有最终裁决');
  if (section.pendingHandoffs.length > 0) reasons.push('回流待处理');
  if (section.blockingUnacknowledged > 0) reasons.push('未确认 blocking 偏差');
  return {
    option: 'open',
    label: '打开工作回合',
    command: `rdhub work ${section.itemName}`,
    reason: `建议先打开工作回合（只读）：${
      reasons.length === 0 ? '回合材料需要人判断' : reasons.join('、')
    }；不自动 accept`,
    factIds: [section.factId, ...section.judgments.map((judgment) => judgment.factId)],
  };
}

function caseOfRound(
  state: ProjectState,
  itemId: string,
  generatedAt: string,
  bundle: AgendaBundle | null,
  queueTotal: number,
): Case {
  const section = roundSection(state, itemId, generatedAt);
  return caseOfSection(
    state,
    generatedAt,
    queueTotal,
    { kind: 'round', id: itemId },
    bundle,
    { round: section },
    roundOptions(section),
    roundUnknowns(section),
    roundRecommendation(section),
  );
}

// ---------------------------------------------------------------------------
// 风险
// ---------------------------------------------------------------------------

function riskFactId(id: string): string {
  return `risk:${id}`;
}

function riskDispositionFactId(eventId: string): string {
  return `risk-disposition:${eventId}`;
}

function riskSection(state: ProjectState, riskId: string, today: string): CaseRiskSection {
  const risk = new ProjectCalculator(state).risks().find((entry) => entry.id === riskId);
  if (risk === undefined) {
    throw new DomainError('NODE_NOT_FOUND', `风险不存在：${riskId}`, { riskId });
  }
  const disposition = currentRiskDisposition(state, riskId, today);
  const record = disposition.record;
  const total = projectRiskDispositions(state).filter((entry) => entry.riskId === riskId).length;
  return {
    factId: riskFactId(risk.id),
    riskId: risk.id,
    name: risk.name,
    goal: risk.goal,
    status: risk.status,
    open: risk.open,
    severity: risk.severity,
    owner: risk.owner,
    mitigation: risk.mitigation,
    relatedItemIds: risk.relatedItemIds,
    relatedGoalIds: risk.relatedGoalIds,
    evidenceCount: risk.evidenceCount,
    disposition:
      record === null
        ? null
        : {
            factId: riskDispositionFactId(record.eventId),
            decision: record.decision,
            reason: record.reason,
            reviewAt: record.reviewAt,
            status: disposition.status,
            projectRevision: record.projectRevision,
            recordedAt: record.recordedAt,
            actorId: record.actorId,
            actorType: record.actorType,
          },
    dispositionStatus: disposition.status,
    dispositionTotal: total,
    closesRisk: false,
    offersCompletion: false,
  };
}

const RISK_DISPOSE_EFFECT =
  '只追加 risk.disposition_recorded：处置 ≠ 关闭，不改变风险状态、验收、依赖或 ready，也不提供完成 / 取消';

function riskOptions(section: CaseRiskSection): CaseOption[] {
  const options: CaseOption[] = RISK_DISPOSITION_DECISIONS.map((decision) => ({
    key: `dispose:${decision}` as CaseOptionKey,
    label: `处置：${RISK_DISPOSITION_LABELS[decision]}`,
    command: `rdhub risk dispose ${section.riskId} ${decision} --reason <原因> [--review-at <YYYY-MM-DD>]`,
    irreversible: false,
    humanOnly: false,
    consequence: `${RISK_DISPOSE_EFFECT}${section.open ? '' : '；风险已关闭，命令会被拒绝'}`,
  }));
  options.push({
    key: 'open',
    label: '打开风险处置历史',
    command: `rdhub risk dispositions --risk ${section.riskId}`,
    irreversible: false,
    humanOnly: false,
    consequence: '只读：列出风险处置投影，不写入任何事件',
  });
  return options;
}

function riskUnknowns(section: CaseRiskSection): CaseUnknown[] {
  const unknowns: CaseUnknown[] = [];
  const dispositionFact = section.disposition?.factId;
  const dispositionFactIds =
    dispositionFact === undefined ? [section.factId] : [section.factId, dispositionFact];
  if (!section.open) {
    unknowns.push({
      code: 'risk_closed',
      message: '风险已完成或取消：处置命令会被拒绝；案件不提供完成 / 取消入口',
      factIds: [section.factId],
    });
  }
  if (section.severity === null) {
    unknowns.push({
      code: 'severity_unknown',
      message: '风险没有可识别的严重度（metadata.severity）：不猜测等级',
      factIds: [section.factId],
    });
  }
  if (section.dispositionStatus === 'expired') {
    unknowns.push({
      code: 'disposition_expired',
      message: `最新处置已过复核点 ${section.disposition?.reviewAt ?? '未知'}：需要重新处置或明确接受`,
      factIds: dispositionFactIds,
    });
  } else if (section.dispositionStatus === 'none') {
    unknowns.push({
      code: 'no_disposition',
      message: '风险还没有处置记录：处置只是记录态度，不关闭风险',
      factIds: [section.factId],
    });
  }
  return unknowns;
}

function riskRecommendation(section: CaseRiskSection): CaseRecommendation {
  return {
    option: 'open',
    label: '打开风险处置历史',
    command: `rdhub risk dispositions --risk ${section.riskId}`,
    reason: '处置结论需要人判断：建议先打开处置历史；不自动处置，处置也不等于关闭',
    factIds: [
      section.factId,
      ...(section.disposition === null ? [] : [section.disposition.factId]),
    ],
  };
}

function caseOfRisk(
  state: ProjectState,
  riskId: string,
  generatedAt: string,
  bundle: AgendaBundle | null,
  queueTotal: number,
): Case {
  const today = riskToday(undefined, generatedAt);
  const section = riskSection(state, riskId, today);
  return caseOfSection(
    state,
    generatedAt,
    queueTotal,
    { kind: 'risk', id: riskId },
    bundle,
    { risk: section },
    riskOptions(section),
    riskUnknowns(section),
    riskRecommendation(section),
  );
}

// ---------------------------------------------------------------------------
// 交付
// ---------------------------------------------------------------------------

function deliveryFactId(versionId: string): string {
  return `delivery:${versionId}`;
}

function deliveryDecisionFactId(eventId: string): string {
  return `delivery-decision:${eventId}`;
}

function deliverySection(
  state: ProjectState,
  versionId: string,
  bundle: AgendaBundle | null,
): CaseDeliverySection {
  const version = state.versions[versionId];
  if (version === undefined || version.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${versionId}`, { versionId });
  }
  const ship = deliveryShipStatus(state, versionId);
  const latest = ship.latest;
  const entries = (bundle?.entries ?? []).filter((entry) => entry.type === 'delivery');
  return {
    factId: deliveryFactId(version.id),
    versionId: version.id,
    versionName: version.name,
    versionStatus: version.status,
    shipState: ship.state,
    shipCurrent: ship.state === 'current',
    latest:
      latest === null
        ? null
        : {
            factId: deliveryDecisionFactId(latest.eventId),
            deliveryId: latest.deliveryId,
            decision: latest.decision,
            reason: latest.reason,
            reviewedRevision: latest.reviewedRevision,
            projectRevision: latest.projectRevision,
            recordedAt: latest.recordedAt,
            blocking: latest.blocking,
            warning: latest.warning,
            findingKeys: latest.findingKeys,
          },
    policy: ship.policy,
    entries: entries.map((entry) => ({
      factId: `inbox:${entry.entityId}`,
      entityId: entry.entityId,
      type: entry.type,
      severity: entry.severity,
      message: entry.message,
      closeHint: entry.closeHint,
    })),
    completesVersion: false,
  };
}

function deliveryOptions(section: CaseDeliverySection): CaseOption[] {
  const shipCommand = `rdhub delivery record ${section.versionName} ship --reason <原因>`;
  const holdCommand = `rdhub delivery record ${section.versionName} hold --reason <原因>`;
  return [
    {
      key: 'delivery:ship',
      label: '交付裁决：ship',
      command: shipCommand,
      // 与判断台同一口径：ship 命令属于不可逆词，且永远需要人显式确认。
      irreversible: isIrreversibleAgendaCommand(shipCommand),
      humanOnly: true,
      consequence:
        '人专属：只追加 delivery.recorded（ship），不会自动完成版本；版本完成仍走原验收 / 完成策略门禁。ship 标记不可逆，需显式确认',
    },
    {
      key: 'delivery:hold',
      label: '交付裁决：hold',
      command: holdCommand,
      irreversible: isIrreversibleAgendaCommand(holdCommand),
      humanOnly: true,
      consequence:
        '人专属：只追加 delivery.recorded（hold）；保持暂缓，不改变版本状态，也不完成版本',
    },
    {
      key: 'open',
      label: '打开交付审查',
      command: `rdhub delivery ${section.versionName}`,
      irreversible: false,
      humanOnly: false,
      consequence: '只读：查看 delivery/v1 审查与完成策略，不写入任何事件',
    },
  ];
}

function deliveryUnknowns(section: CaseDeliverySection): CaseUnknown[] {
  const unknowns: CaseUnknown[] = [];
  const latestFactIds =
    section.latest === null ? [section.factId] : [section.factId, section.latest.factId];
  if (section.shipState !== 'current') {
    unknowns.push({
      code: 'ship_not_current',
      message:
        section.shipState === 'missing'
          ? '还没有针对当前状态的 ship 裁决：完成前必须由人裁决'
          : section.shipState === 'hold'
            ? '最新交付裁决是 hold：需要重新裁决'
            : 'ship 裁决已过期：revision 已推进，需要重新裁决',
      factIds: latestFactIds,
    });
  }
  if (section.policy.unmetTotal > 0) {
    unknowns.push({
      code: 'completion_policy_unmet',
      message: `版本完成策略仍有 ${section.policy.unmetTotal} 条未满足：交付裁决不会替你完成版本`,
      factIds: [section.factId],
    });
  }
  if (section.entries.length === 0) {
    unknowns.push({
      code: 'not_in_agenda',
      message: '当前没有 delivery 待判断条目：ship 可能已有效；案件只展示现状',
      factIds: [section.factId],
    });
  }
  return unknowns;
}

function deliveryRecommendation(section: CaseDeliverySection): CaseRecommendation {
  return {
    option: 'open',
    label: '打开交付审查',
    command: `rdhub delivery ${section.versionName}`,
    reason:
      '交付裁决人专属且永不推荐：先打开交付审查看清 blocking / 完成策略，再决定 ship 或 hold',
    factIds: [
      section.factId,
      ...(section.latest === null ? [] : [section.latest.factId]),
      ...section.entries.map((entry) => entry.factId),
    ],
  };
}

function caseOfDelivery(
  state: ProjectState,
  versionId: string,
  generatedAt: string,
  bundle: AgendaBundle | null,
  queueTotal: number,
): Case {
  const section = deliverySection(state, versionId, bundle);
  return caseOfSection(
    state,
    generatedAt,
    queueTotal,
    { kind: 'delivery', id: versionId },
    bundle,
    { delivery: section },
    deliveryOptions(section),
    deliveryUnknowns(section),
    deliveryRecommendation(section),
  );
}

/** 按已解析目标生成案件；分节只来自既有投影。 */
function caseForTarget(
  state: ProjectState,
  resolved: ResolvedCaseTarget,
  options: BuildCaseOptions,
  bundle: AgendaBundle | null,
  queueTotal: number,
): Case {
  switch (resolved.target.kind) {
    case 'proposal':
      return caseOfProposal(
        state,
        resolved.proposal ?? findProposal(state, resolved.target.id),
        options.generatedAt,
        bundle,
        queueTotal,
      );
    case 'inquiry': {
      const inquiry = resolved.inquiry ?? findInquiry(state, resolved.target.id);
      if (inquiry === null) {
        throw new DomainError('NODE_NOT_FOUND', `问询不存在：${resolved.target.id}`, {
          inquiryId: resolved.target.id,
        });
      }
      return caseOfInquiry(state, inquiry, options.generatedAt, bundle, queueTotal);
    }
    case 'finding': {
      const finding = resolved.finding ?? findFinding(state, resolved.target.id);
      if (finding === null) {
        throw new DomainError('NODE_NOT_FOUND', `发现不存在：${resolved.target.id}`, {
          findingId: resolved.target.id,
        });
      }
      return caseOfFinding(state, finding, options.generatedAt, bundle, queueTotal);
    }
    case 'decision': {
      const decision =
        resolved.decision ?? findDecision(state, resolved.target.id);
      return caseOfDecision(state, decision, options.generatedAt, bundle, queueTotal);
    }
    case 'round': {
      const itemId = resolved.roundItemId ?? resolved.target.id;
      return caseOfRound(state, itemId, options.generatedAt, bundle, queueTotal);
    }
    case 'risk':
      return caseOfRisk(state, resolved.target.id, options.generatedAt, bundle, queueTotal);
    case 'delivery':
      return caseOfDelivery(state, resolved.target.id, options.generatedAt, bundle, queueTotal);
  }
}

/**
 * 通用案件入口：解析任意支持的目标（提案 / 问询 / 发现 / 决定 / 回合 / 风险 / 交付）。
 *
 * 纯函数、只读：只搬运既有投影，不新增门禁、不写事件；
 * 目标不存在 / 类型不支持时固定 NODE_NOT_FOUND / INVALID_ARGUMENT。
 */
export function buildCase(
  state: ProjectState,
  ref: string,
  options: BuildCaseOptions,
): Case {
  const resolved = resolveCaseTarget(state, ref);
  const agenda = buildAgenda(state, {
    generatedAt: options.generatedAt,
    limit: Number.MAX_SAFE_INTEGER,
    // 案件需要完整 bundle 才能识别其中的 delivery 条目；展示仍由 agendaSection 截断。
    entryLimit: Number.MAX_SAFE_INTEGER,
  });
  return caseForTarget(
    state,
    resolved,
    options,
    agendaBundleForTarget(agenda, resolved.target),
    agenda.bundleTotal,
  );
}

/**
 * 为指定提案生成案件。
 *
 * 纯函数、只读：提案按 id / planId 解析，不存在 / 不唯一保持
 * NODE_NOT_FOUND / DUPLICATE；判断台分节复用 agenda，不重算严重度。
 */
export function buildCaseForProposal(
  state: ProjectState,
  ref: string,
  options: BuildCaseOptions,
): Case {
  const proposal = findProposal(state, ref);
  const agenda = buildAgenda(state, {
    generatedAt: options.generatedAt,
    limit: Number.MAX_SAFE_INTEGER,
  });
  const bundle =
    agenda.bundles.find(
      (entry) => entry.target.kind === 'proposal' && entry.target.id === proposal.proposalId,
    ) ?? null;
  return caseOfProposal(state, proposal, options.generatedAt, bundle, agenda.bundleTotal);
}

/**
 * 下一条待判断案件。
 *
 * 复用 agenda（它再复用 inbox）：按议程固定的严重度 → 类型 → bundleId 顺序，
 * 取第一个可成案的 bundle；不重算严重度，也不把不支持的目标伪装成案件。
 * 没有可成案目标时显式 empty：队列为空给出「没有待判断事实」，
 * 队列非空则说明哪些目标类型可以成案。
 */
export function nextCase(state: ProjectState, options: NextCaseOptions): Case {
  const agenda = buildAgenda(state, {
    generatedAt: options.generatedAt,
    ...(options.version === undefined ? {} : { version: options.version }),
    limit: Number.MAX_SAFE_INTEGER,
    entryLimit: Number.MAX_SAFE_INTEGER,
  });
  for (const bundle of agenda.bundles) {
    const target = caseTargetOfBundle(bundle);
    if (target === null) continue;
    return caseForTarget(
      state,
      { ...resolvedTarget(target) },
      { generatedAt: options.generatedAt },
      bundle,
      agenda.bundleTotal,
    );
  }
  return emptyCase(
    state,
    options.generatedAt,
    agenda.bundleTotal,
    agenda.bundleTotal === 0
      ? '没有待判断事实'
      : `待判断事实中没有可成案的目标：支持 ${CASE_TARGET_KINDS.join(' / ')}`,
  );
}

// ---------------------------------------------------------------------------
// 案件动作：把一次显式裁决编译成要提交的命令
// ---------------------------------------------------------------------------

/** `case apply` 的输入：各类案件共用，各选项只读取自己需要的字段。 */
export interface CaseActionInput {
  reason?: string | null;
  /** answer-text 的自由回答正文。 */
  answerText?: string | null;
  /** resolve:deferred 的复核日期。 */
  reviewAt?: string | null;
  /** round-close 的回合摘要。 */
  roundSummary?: string | null;
  /** work:redirect 的新目标。 */
  workGoal?: string | null;
}

/** 校验并归一后的输入：全部去空白，空串归一为 null。 */
export interface CaseActionInputView {
  optionKey: CaseOptionKey;
  reason: string | null;
  answerText: string | null;
  reviewAt: string | null;
  roundSummary: string | null;
  workGoal: string | null;
}

/** 一次案件动作要提交的批次与可选的 plan 元信息。 */
export interface CaseActionPlan {
  optionKey: CaseOptionKey;
  /** command：提交一条裁决命令；apply：提交提案自己的命令。 */
  mode: 'command' | 'apply';
  /** 要提交给 commandBatch 的命令；顺序即提案记录的顺序。 */
  commands: Command[];
  /** apply 时随命令提交的变更集 id；command 时为 null。 */
  planId: string | null;
  /** apply 时随命令提交的变更集原因；command 时为 null。 */
  reason: string | null;
  /** 执行前必须显式确认：人专属选项（决定裁决、最终受理裁决）永远为 true。 */
  requiresConfirmation: boolean;
}

function actionText(
  value: string | null | undefined,
  field: keyof CaseActionInput,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new DomainError('INVALID_ARGUMENT', `case apply 的 ${field} 必须是字符串`, {
      field,
    });
  }
  const text = value.trim();
  return text.length === 0 ? null : text;
}

function requireSection<T>(value: T | null, kind: CaseTargetKind): T {
  if (value === null) {
    throw new DomainError('INVALID_ARGUMENT', `案件缺少 ${kind} 分节`, { kind });
  }
  return value;
}

function unsupportedOption(judgement: Case, optionKey: CaseOptionKey, label: string): DomainError {
  return new DomainError('INVALID_ARGUMENT', `${label}案件不支持选项：${optionKey}`, {
    optionKey,
    target: judgement.target,
    options: judgement.options.map((option) => option.key),
  });
}

/**
 * 校验 `case apply` 的输入：各类案件共用同一入口。
 *
 * 必填字段按选项断言（驳回原因、问询回答、处置原因、裁决原因、回合摘要、
 * 改向目标），长度上限复用各协议常量。状态错误不在这里预判：
 * 提案交给 assertProposalResolution / assertProposalApplicable，
 * 决定交给 assertDecisionResolution，回合裁决交给 draftWorkVerdictPlan。
 */
export function assertCaseActionInput(
  judgement: Case,
  optionKey: CaseOptionKey,
  input: CaseActionInput = {},
): CaseActionInputView {
  if (judgement.status !== 'ready' || judgement.target === null) {
    throw new DomainError('INVALID_ARGUMENT', '案件为空：没有可执行的选项', { optionKey });
  }

  const reason = actionText(input.reason, 'reason');
  const answerText = actionText(input.answerText, 'answerText');
  const reviewAt = actionText(input.reviewAt, 'reviewAt');
  const roundSummary = actionText(input.roundSummary, 'roundSummary');
  const workGoal = actionText(input.workGoal, 'workGoal');
  const kind = judgement.target.kind;

  if (kind === 'proposal') {
    const proposal = requireSection(judgement.proposal, 'proposal');
    if (optionKey !== 'approve' && optionKey !== 'reject' && optionKey !== 'apply') {
      throw unsupportedOption(judgement, optionKey, '提案');
    }
    if (reason !== null && reason.length > 500) {
      throw new DomainError('INVALID_ARGUMENT', '提案 reason 不能超过 500 字', {
        field: 'reason',
        length: reason.length,
      });
    }
    if (optionKey === 'reject' && reason === null) {
      throw new DomainError('INVALID_ARGUMENT', '驳回提案必须给出原因（reason）', {
        proposalId: proposal.proposalId,
      });
    }
  } else if (kind === 'inquiry') {
    const inquiry = requireSection(judgement.inquiry, 'inquiry');
    if (optionKey === 'answer-text') {
      if (answerText === null) {
        throw new DomainError('INVALID_ARGUMENT', '选项与正文至少提供一个', {
          optionKey,
        });
      }
      if (answerText.length > INQUIRY_ANSWER_TEXT_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `回答正文去空白后不能超过 ${INQUIRY_ANSWER_TEXT_MAX_LENGTH} 字（当前 ${answerText.length} 字）`,
          { field: 'answerText', length: answerText.length },
        );
      }
    } else if (optionKey.startsWith('answer:')) {
      const index = Number(optionKey.slice('answer:'.length));
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= inquiry.options.length
      ) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `选项下标必须是 0–${Math.max(0, inquiry.options.length - 1)} 的整数`,
          { optionIndex: index, optionCount: inquiry.options.length },
        );
      }
    } else {
      throw unsupportedOption(judgement, optionKey, '问询');
    }
    if (inquiry.answer !== null) {
      throw new DomainError('DUPLICATE', `问询已回答，不能重复回答：${inquiry.inquiryId}`, {
        inquiryId: inquiry.inquiryId,
        answeredRevision: inquiry.answer.answeredRevision,
      });
    }
    if (reason === null) {
      throw new DomainError('INVALID_ARGUMENT', '必须填写回答原因', {
        inquiryId: inquiry.inquiryId,
      });
    }
    if (reason.length > INQUIRY_REASON_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `回答原因去空白后不能超过 ${INQUIRY_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`,
        { field: 'reason', length: reason.length },
      );
    }
  } else if (kind === 'finding') {
    const finding = requireSection(judgement.finding, 'finding');
    if (!optionKey.startsWith('resolve:')) {
      throw unsupportedOption(judgement, optionKey, '发现');
    }
    const resolution = optionKey.slice('resolve:'.length) as FindingResolution;
    if (!FINDING_RESOLUTIONS.includes(resolution)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        '必须选择处置结论（fixed / accepted / deferred / invalid）',
        { resolution },
      );
    }
    if (reason === null) {
      throw new DomainError('INVALID_ARGUMENT', '处置原因必填', {
        findingId: finding.findingId,
      });
    }
    if (reason.length > FINDING_REASON_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `处置原因不能超过 ${FINDING_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`,
        { field: 'reason', length: reason.length },
      );
    }
    if (reviewAt !== null) {
      if (resolution !== 'deferred') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `只有 deferred 处置可以设置复核日期：${resolution}`,
          { resolution, reviewAt },
        );
      }
      if (!isFindingReviewDate(reviewAt)) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `复核日期必须是 YYYY-MM-DD 的真实日期：${reviewAt}`,
          { reviewAt },
        );
      }
    }
  } else if (kind === 'risk') {
    const risk = requireSection(judgement.risk, 'risk');
    if (!optionKey.startsWith('dispose:')) {
      throw unsupportedOption(judgement, optionKey, '风险');
    }
    const decision = optionKey.slice('dispose:'.length) as RiskDispositionDecision;
    if (!RISK_DISPOSITION_DECISIONS.includes(decision)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        '必须选择处置结论（accept / mitigate / watch）',
        { decision },
      );
    }
    if (reason === null) {
      throw new DomainError('INVALID_ARGUMENT', '处置原因必填', {
        riskId: risk.riskId,
      });
    }
    if (reason.length > RISK_REASON_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `处置原因不能超过 ${RISK_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`,
        { field: 'reason', length: reason.length },
      );
    }
    if (reviewAt !== null && !isRiskReviewDate(reviewAt)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `复核日期必须是 YYYY-MM-DD 的真实日期：${reviewAt}`,
        { reviewAt },
      );
    }
  } else if (kind === 'delivery') {
    const delivery = requireSection(judgement.delivery, 'delivery');
    if (!optionKey.startsWith('delivery:')) {
      throw unsupportedOption(judgement, optionKey, '交付');
    }
    const decision = optionKey.slice('delivery:'.length) as DeliveryDecision;
    if (decision !== 'ship' && decision !== 'hold') {
      throw new DomainError('INVALID_ARGUMENT', '必须选择交付裁决（ship / hold）', {
        decision,
      });
    }
    if (reason === null) {
      throw new DomainError('INVALID_ARGUMENT', '交付裁决必须说明原因', {
        versionId: delivery.versionId,
      });
    }
    if (reason.length > DELIVERY_REASON_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `交付裁决原因不能超过 ${DELIVERY_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`,
        { field: 'reason', length: reason.length },
      );
    }
    if (reviewAt !== null) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        '交付裁决不支持复核点（--review-at）：该参数只用于风险处置',
        { reviewAt },
      );
    }
  } else if (kind === 'decision') {
    const decision = requireSection(judgement.decision, 'decision');
    if (!optionKey.startsWith('decide:')) {
      throw unsupportedOption(judgement, optionKey, '决定');
    }
    const decisionOptionKey = optionKey.slice('decide:'.length);
    if (reason === null) {
      throw new DomainError('INVALID_ARGUMENT', '裁决必须说明原因', {
        decisionId: decision.decisionId,
      });
    }
    if (reason.length > DECISION_REASON_MAX_LENGTH) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `裁决原因不能超过 ${DECISION_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`,
        { field: 'reason', length: reason.length },
      );
    }
    if (!decision.options.some((option) => option.key === decisionOptionKey)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `决定选项不存在：${decision.decisionId} / ${decisionOptionKey}`,
        { decisionId: decision.decisionId, optionKey: decisionOptionKey },
      );
    }
    if (decision.status !== 'open') {
      throw new DomainError(
        'INVALID_TRANSITION',
        `决定已${decision.status === 'resolved' ? '裁决' : '被取代'}：不能再执行选项 ${decisionOptionKey}`,
        { decisionId: decision.decisionId, status: decision.status },
      );
    }
  } else {
    const round = requireSection(judgement.round, 'round');
    if (optionKey === 'round-close') {
      if (round.openRound === null) {
        throw new DomainError('INVALID_TRANSITION', `事项没有开放回合：${round.itemName}`, {
          itemId: round.itemId,
        });
      }
      if (roundSummary === null) {
        throw new DomainError('INVALID_ARGUMENT', '摘要 summary必填', {
          field: 'roundSummary',
        });
      }
      if (roundSummary.length > ROUND_SUMMARY_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `摘要 summary去空白后必须是 1–${ROUND_SUMMARY_MAX_LENGTH} 字（当前 ${roundSummary.length} 字）`,
          { field: 'roundSummary', length: roundSummary.length },
        );
      }
      if (reason === null) {
        throw new DomainError('INVALID_ARGUMENT', '原因 reason必填', { field: 'reason' });
      }
      if (reason.length > ROUND_REASON_MAX_LENGTH) {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `原因 reason去空白后必须是 1–${ROUND_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`,
          { field: 'reason', length: reason.length },
        );
      }
    } else if (optionKey.startsWith('work:')) {
      const verdict = optionKey.slice('work:'.length) as WorkVerdictAction;
      if (verdict !== 'accept' && verdict !== 'rework' && verdict !== 'redirect') {
        throw unsupportedOption(judgement, optionKey, '回合');
      }
      if (reason === null) {
        throw new DomainError('INVALID_ARGUMENT', '最终裁决必须说明原因', {
          itemId: round.itemId,
          verdict,
        });
      }
      if (verdict === 'redirect' && workGoal === null) {
        throw new DomainError('INVALID_ARGUMENT', '改向必须给出新目标（goal）', {
          itemId: round.itemId,
          verdict,
        });
      }
    } else {
      throw unsupportedOption(judgement, optionKey, '回合');
    }
  }

  return { optionKey, reason, answerText, reviewAt, roundSummary, workGoal };
}

/**
 * 把一次显式选择编译成要提交的命令：各类案件共用同一条执行路径。
 *
 * - 提案 approve / reject：只构造 resolve_proposal，规则来自 assertProposalResolution；
 * - 提案 apply：只构造提案自己的命令与 plan 元信息，门禁来自 assertProposalApplicable；
 * - 问询 / 发现 / 决定 / 回合：只构造各命令层已有命令，参数与 Web 表单一一对应。
 * 纯函数：不修改 state、不写事件；是否 dryRun 由调用方决定。
 */
export function caseActionPlan(
  state: ProjectState,
  judgement: Case,
  optionKey: CaseOptionKey,
  input: CaseActionInput = {},
): CaseActionPlan {
  const action = assertCaseActionInput(judgement, optionKey, input);
  const option = judgement.options.find((entry) => entry.key === optionKey);
  const requiresConfirmation = option?.humanOnly ?? false;
  const target = judgement.target!;

  if (target.kind === 'proposal') {
    const proposal = requireSection(judgement.proposal, 'proposal');
    if (action.optionKey === 'approve' || action.optionKey === 'reject') {
      const resolution = assertProposalResolution(state, {
        proposalId: proposal.proposalId,
        decision: action.optionKey,
        reason: action.reason,
      });
      return {
        optionKey: action.optionKey,
        mode: 'command',
        commands: [
          {
            type: 'resolve_proposal',
            proposalId: resolution.proposal.proposalId,
            decision: action.optionKey,
            ...(resolution.reason === null ? {} : { reason: resolution.reason }),
          },
        ],
        planId: null,
        reason: null,
        requiresConfirmation,
      };
    }
    const applicable = assertProposalApplicable(state, proposal.proposalId);
    return {
      optionKey: 'apply',
      mode: 'apply',
      commands: [...applicable.commands],
      planId: applicable.planId,
      // 显式原因覆盖提案记录的原因；缺省时与 plan apply 完全一致。
      reason: action.reason ?? applicable.reason,
      requiresConfirmation,
    };
  }

  let commands: Command[];
  if (target.kind === 'inquiry') {
    const inquiry = requireSection(judgement.inquiry, 'inquiry');
    commands =
      action.optionKey === 'answer-text'
        ? [
            {
              type: 'answer_inquiry',
              inquiryId: inquiry.inquiryId,
              text: action.answerText!,
              reason: action.reason!,
            },
          ]
        : [
            {
              type: 'answer_inquiry',
              inquiryId: inquiry.inquiryId,
              optionIndex: Number(action.optionKey.slice('answer:'.length)),
              reason: action.reason!,
            },
          ];
  } else if (target.kind === 'finding') {
    const finding = requireSection(judgement.finding, 'finding');
    const resolution = action.optionKey.slice('resolve:'.length) as FindingResolution;
    commands = [
      {
        type: 'resolve_finding',
        findingId: finding.findingId,
        resolution,
        reason: action.reason!,
        ...(resolution === 'deferred' && action.reviewAt !== null
          ? { reviewAt: action.reviewAt }
          : {}),
      },
    ];
  } else if (target.kind === 'decision') {
    const decision = requireSection(judgement.decision, 'decision');
    const decisionOptionKey = action.optionKey.slice('decide:'.length);
    const resolved = assertDecisionResolution(
      state,
      { decisionId: decision.decisionId, optionKey: decisionOptionKey, reason: action.reason! },
      'user',
    );
    commands = [
      {
        type: 'resolve_decision',
        decisionId: decision.decisionId,
        optionKey: decisionOptionKey,
        reason: action.reason!,
      },
      ...resolved.commands,
    ];
  } else if (target.kind === 'risk') {
    const risk = requireSection(judgement.risk, 'risk');
    const decision = action.optionKey.slice('dispose:'.length) as RiskDispositionDecision;
    commands = [
      {
        type: 'record_risk_disposition',
        riskId: risk.riskId,
        decision,
        reason: action.reason!,
        ...(action.reviewAt === null ? {} : { reviewAt: action.reviewAt }),
      },
    ];
  } else if (target.kind === 'delivery') {
    const delivery = requireSection(judgement.delivery, 'delivery');
    const decision = action.optionKey.slice('delivery:'.length) as DeliveryDecision;
    commands = [
      {
        type: 'record_delivery',
        versionId: delivery.versionId,
        decision,
        reason: action.reason!,
      },
    ];
  } else {
    const round = requireSection(judgement.round, 'round');
    if (action.optionKey === 'round-close') {
      commands = [
        {
          type: 'close_round',
          itemId: round.itemId,
          summary: action.roundSummary!,
          reason: action.reason!,
        },
      ];
    } else {
      const verdict = action.optionKey.slice('work:'.length) as WorkVerdictAction;
      commands = draftWorkVerdictPlan(state, round.itemId, {
        verdict,
        reason: action.reason!,
        ...(verdict === 'redirect' ? { goal: action.workGoal! } : {}),
      });
    }
  }

  return {
    optionKey,
    mode: 'command',
    commands,
    planId: null,
    reason: null,
    requiresConfirmation,
  };
}

// ---------------------------------------------------------------------------
// T3：案件叙事 case-narrative/v1（论证必须逐句引用）
// ---------------------------------------------------------------------------

/**
 * 案件叙事协议版本。
 *
 * 叙事只是材料：外部模型写「为什么选这个、最强反方、还缺什么」，
 * 每条论证都必须逐句落到本案已有的事实 id；它不改变事实、选项、命令或任何门禁。
 */
export const CASE_NARRATIVE_SCHEMA_VERSION = 'case-narrative/v1' as const;

/** 固定标注：论证是材料，不是裁决。 */
export const CASE_NARRATIVE_NOTICE = '论证是材料，不是裁决' as const;

/** 叙事源文本上限：超过时整份拒绝，不静默截断。 */
export const CASE_NARRATIVE_SOURCE_LIMIT = 64 * 1024;

/** 叙事最多列出的论证条数。 */
export const CASE_NARRATIVE_CLAIM_LIMIT = 12;

/** 单条论证文本上限。 */
export const CASE_NARRATIVE_TEXT_LIMIT = 500;

/** 每条论证的引用数下限 / 上限。 */
export const CASE_NARRATIVE_CITE_MIN = 1;
export const CASE_NARRATIVE_CITE_MAX = 8;

/** 单个引用 id 的长度上限。 */
export const CASE_NARRATIVE_CITE_LIMIT = 200;

/** 叙事 unknowns 的条数与单条文本上限。 */
export const CASE_NARRATIVE_UNKNOWN_LIMIT = 8;
export const CASE_NARRATIVE_UNKNOWN_TEXT_LIMIT = 300;

/** 叙事推荐选项 key 的长度上限。 */
export const CASE_NARRATIVE_OPTION_KEY_LIMIT = 200;

/** 叙事推荐与不可逆选项冲突时的固定警告文案。 */
export const CASE_NARRATIVE_IRREVERSIBLE_WARNING =
  '叙事推荐了不可逆选项：不采纳叙事推荐，保留核心建议';

/**
 * 叙事校验的固定原因码；DomainError.code 统一为 INVALID_ARGUMENT，
 * details.reason 给出这里的具体分类，details.path 指出位置。
 */
export const CASE_NARRATIVE_ERROR_REASONS = [
  'bad_json',
  'invalid_shape',
  'too_long',
  'empty_cite',
  'unknown_cite',
  'unknown_option',
] as const;

export type CaseNarrativeErrorReason = (typeof CASE_NARRATIVE_ERROR_REASONS)[number];

/** 叙事里的一条论证：文本 + 至少一条、至多八条引用。 */
export interface CaseNarrativeClaimDraft {
  text: string;
  cites: string[];
}

/** 解析后的 case-narrative/v1：只含形状，引用是否命中由 buildCaseNarrative 校验。 */
export interface CaseNarrativeDraft {
  schemaVersion: typeof CASE_NARRATIVE_SCHEMA_VERSION;
  claims: CaseNarrativeClaimDraft[];
  /** 叙事想推荐的既有选项 key；未给出为 null。 */
  recommendedOptionKey: string | null;
  /** 叙事自己声明的未知：只是材料，不并入案件的 unknowns。 */
  unknowns: string[];
}

/** 通过校验的一条论证：顺序与输入一致，引用全部命中本案事实 id。 */
export interface CaseNarrativeClaim {
  /** 0 基下标，对应输入 claims 的顺序。 */
  index: number;
  text: string;
  cites: string[];
}

/** 叙事推荐被忽略时的固定警告；案件自己的保守建议保持不变。 */
export interface CaseNarrativeWarning {
  code: 'irreversible_recommendation';
  message: typeof CASE_NARRATIVE_IRREVERSIBLE_WARNING;
  optionKey: CaseOptionKey;
  optionLabel: string;
  /** 案件自己的保守建议；不被叙事改变。 */
  coreRecommendation: CaseOptionKey | null;
}

/** 校验后的叙事材料：只读，不改变案件。 */
export interface CaseNarrativeReport {
  schemaVersion: typeof CASE_NARRATIVE_SCHEMA_VERSION;
  /** 固定标注：论证是材料，不是裁决。 */
  notice: typeof CASE_NARRATIVE_NOTICE;
  claims: CaseNarrativeClaim[];
  /** 采纳的叙事推荐；未给出或与不可逆选项冲突时为 null。 */
  recommendedOptionKey: CaseOptionKey | null;
  warning: CaseNarrativeWarning | null;
  unknowns: string[];
}

/** 叙事里一条被拒绝的引用：path 是 JSON 位置，cite 是原始引用。 */
export interface CaseNarrativeRejectedCite {
  path: string;
  cite: string;
}

function narrativeError(
  reason: CaseNarrativeErrorReason,
  path: string,
  message: string,
  details: Record<string, unknown> = {},
): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, { reason, path, ...details });
}

function narrativeRecord(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw narrativeError('invalid_shape', path, `${path} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

function assertNarrativeFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw narrativeError(
        'invalid_shape',
        `${path}.${key}`,
        `${path} 含未知字段：${key}（可用：${allowed.join(' / ')}）`,
        { field: key },
      );
    }
  }
}

function narrativeText(value: unknown, path: string, limit: number): string {
  if (typeof value !== 'string') {
    throw narrativeError('invalid_shape', path, `${path} 必须是字符串`);
  }
  const text = value.trim();
  if (text.length === 0) {
    throw narrativeError('invalid_shape', path, `${path} 不能为空`);
  }
  if (text.length > limit) {
    throw narrativeError('too_long', path, `${path} 不能超过 ${limit} 字：${text.length}`, {
      limit,
      length: text.length,
    });
  }
  return text;
}

function parseNarrativeClaim(value: unknown, index: number): CaseNarrativeClaimDraft {
  const path = `$.claims[${index}]`;
  const record = narrativeRecord(value, path);
  assertNarrativeFields(record, ['text', 'cites'], path);
  const text = narrativeText(record['text'], `${path}.text`, CASE_NARRATIVE_TEXT_LIMIT);

  const citesValue = record['cites'];
  if (!Array.isArray(citesValue)) {
    throw narrativeError('invalid_shape', `${path}.cites`, `${path}.cites 必须是数组`);
  }
  if (citesValue.length < CASE_NARRATIVE_CITE_MIN) {
    throw narrativeError(
      'empty_cite',
      `${path}.cites`,
      `${path}.cites 至少需要 ${CASE_NARRATIVE_CITE_MIN} 条引用`,
    );
  }
  if (citesValue.length > CASE_NARRATIVE_CITE_MAX) {
    throw narrativeError(
      'too_long',
      `${path}.cites`,
      `${path}.cites 不能超过 ${CASE_NARRATIVE_CITE_MAX} 条：${citesValue.length}`,
      { limit: CASE_NARRATIVE_CITE_MAX, length: citesValue.length },
    );
  }

  const cites: string[] = [];
  const seen = new Set<string>();
  citesValue.forEach((entry, citeIndex) => {
    const citePath = `${path}.cites[${citeIndex}]`;
    if (typeof entry !== 'string') {
      throw narrativeError('invalid_shape', citePath, `${citePath} 必须是字符串`);
    }
    const cite = entry.trim();
    if (cite.length === 0) {
      throw narrativeError('empty_cite', citePath, `${citePath} 不能为空`);
    }
    if (cite.length > CASE_NARRATIVE_CITE_LIMIT) {
      throw narrativeError(
        'too_long',
        citePath,
        `${citePath} 不能超过 ${CASE_NARRATIVE_CITE_LIMIT} 字：${cite.length}`,
        { limit: CASE_NARRATIVE_CITE_LIMIT, length: cite.length },
      );
    }
    // 重复引用只保留第一次：不改变顺序，也不让重复占满 8 条上限。
    if (seen.has(cite)) return;
    seen.add(cite);
    cites.push(cite);
  });

  return { text, cites };
}

/**
 * 解析 case-narrative/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 上限校验；引用是否存在需要本案的事实 id，
 * 见 buildCaseNarrative。未知字段一律拒绝，避免悄悄引入新语义。
 */
export function parseCaseNarrative(value: unknown): CaseNarrativeDraft {
  const path = '$';
  const record = narrativeRecord(value, path);
  assertNarrativeFields(
    record,
    ['schemaVersion', 'claims', 'recommendedOptionKey', 'unknowns'],
    path,
  );
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== CASE_NARRATIVE_SCHEMA_VERSION) {
    throw narrativeError(
      'invalid_shape',
      '$.schemaVersion',
      `schemaVersion 必须是 ${CASE_NARRATIVE_SCHEMA_VERSION}：${String(schemaVersion)}`,
    );
  }

  const claimsValue = record['claims'];
  if (!Array.isArray(claimsValue)) {
    throw narrativeError('invalid_shape', '$.claims', '$.claims 必须是数组');
  }
  if (claimsValue.length === 0) {
    throw narrativeError('invalid_shape', '$.claims', '$.claims 至少需要 1 条论证');
  }
  if (claimsValue.length > CASE_NARRATIVE_CLAIM_LIMIT) {
    throw narrativeError(
      'too_long',
      '$.claims',
      `$.claims 不能超过 ${CASE_NARRATIVE_CLAIM_LIMIT} 条：${claimsValue.length}`,
      { limit: CASE_NARRATIVE_CLAIM_LIMIT, length: claimsValue.length },
    );
  }
  const claims = claimsValue.map(parseNarrativeClaim);

  let recommendedOptionKey: string | null = null;
  const optionValue = record['recommendedOptionKey'];
  if (optionValue !== undefined && optionValue !== null) {
    recommendedOptionKey = narrativeText(
      optionValue,
      '$.recommendedOptionKey',
      CASE_NARRATIVE_OPTION_KEY_LIMIT,
    );
  }

  let unknowns: string[] = [];
  const unknownsValue = record['unknowns'];
  if (unknownsValue !== undefined) {
    if (!Array.isArray(unknownsValue)) {
      throw narrativeError('invalid_shape', '$.unknowns', '$.unknowns 必须是数组');
    }
    if (unknownsValue.length > CASE_NARRATIVE_UNKNOWN_LIMIT) {
      throw narrativeError(
        'too_long',
        '$.unknowns',
        `$.unknowns 不能超过 ${CASE_NARRATIVE_UNKNOWN_LIMIT} 条：${unknownsValue.length}`,
        { limit: CASE_NARRATIVE_UNKNOWN_LIMIT, length: unknownsValue.length },
      );
    }
    unknowns = unknownsValue.map((entry, index) =>
      narrativeText(entry, `$.unknowns[${index}]`, CASE_NARRATIVE_UNKNOWN_TEXT_LIMIT),
    );
  }

  return {
    schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
    claims,
    recommendedOptionKey,
    unknowns,
  };
}

/**
 * 解析叙事 JSON 文本。
 *
 * 坏 JSON 固定 bad_json，并在能取到位置时给出 position / line / column；
 * 源文本超过上限时整份拒绝，不再尝试解析。
 */
export function parseCaseNarrativeText(text: string): CaseNarrativeDraft {
  if (text.length > CASE_NARRATIVE_SOURCE_LIMIT) {
    throw narrativeError(
      'too_long',
      '$',
      `叙事文本不能超过 ${CASE_NARRATIVE_SOURCE_LIMIT} 字符：${text.length}`,
      { limit: CASE_NARRATIVE_SOURCE_LIMIT, length: text.length },
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const details: Record<string, unknown> = {};
    const match = /position (\d+)/.exec(raw);
    // 新版 V8 的截断错误不带 position：输入末尾就是解析失败的位置。
    const position =
      match !== null
        ? Number(match[1])
        : /Unexpected end of JSON input/.test(raw)
          ? text.length
          : null;
    if (position !== null) {
      const before = text.slice(0, position);
      details['position'] = position;
      details['line'] = before.split('\n').length;
      details['column'] = position - before.lastIndexOf('\n');
    }
    throw narrativeError('bad_json', '$', `叙事不是合法 JSON：${raw}`, details);
  }
  return parseCaseNarrative(value);
}

/**
 * 案件里全部稳定事实 id：递归收集 factId 字段，按首次出现顺序去重。
 *
 * 叙事只能引用这里列出的 id；新增分节只要带 factId 就自动可用，
 * 不需要在叙事校验里逐个分节枚举。
 */
export function caseFactIds(judgment: Case): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'factId' && typeof entry === 'string') {
        if (!seen.has(entry)) {
          seen.add(entry);
          ids.push(entry);
        }
        continue;
      }
      visit(entry);
    }
  };
  visit(judgment);
  return ids;
}

/**
 * 把 case-narrative/v1 校验成可渲染的材料。
 *
 * - 每条 cite 必须命中本案事实 id；不命中时逐条收集、整份拒绝并指出位置；
 * - recommendedOptionKey 必须是本案既有选项；
 * - 推荐不可逆选项时不采纳，保留案件核心建议并给固定 warning；
 * - 纯函数：不修改案件、不新增选项、不改命令、不写事件。
 */
export function buildCaseNarrative(judgment: Case, value: unknown): CaseNarrativeReport {
  const draft = parseCaseNarrative(value);

  const factIds = new Set(caseFactIds(judgment));
  const rejected: CaseNarrativeRejectedCite[] = [];
  draft.claims.forEach((claim, claimIndex) => {
    claim.cites.forEach((cite, citeIndex) => {
      if (!factIds.has(cite)) {
        rejected.push({ path: `$.claims[${claimIndex}].cites[${citeIndex}]`, cite });
      }
    });
  });
  if (rejected.length > 0) {
    const first = rejected[0]!;
    throw narrativeError(
      'unknown_cite',
      first.path,
      `叙事引用了本案不存在的事实 id：${rejected.length} 条（首个：${first.path} = ${first.cite}）`,
      { rejected },
    );
  }

  let recommendedOptionKey: CaseOptionKey | null = null;
  let warning: CaseNarrativeWarning | null = null;
  if (draft.recommendedOptionKey !== null) {
    const option = judgment.options.find((entry) => entry.key === draft.recommendedOptionKey);
    if (option === undefined) {
      throw narrativeError(
        'unknown_option',
        '$.recommendedOptionKey',
        `叙事推荐的选项不存在：${draft.recommendedOptionKey}（可用：${
          judgment.options.map((entry) => entry.key).join(' / ') || '无'
        }）`,
        {
          optionKey: draft.recommendedOptionKey,
          options: judgment.options.map((entry) => entry.key),
        },
      );
    }
    if (option.irreversible) {
      warning = {
        code: 'irreversible_recommendation',
        message: CASE_NARRATIVE_IRREVERSIBLE_WARNING,
        optionKey: option.key,
        optionLabel: option.label,
        coreRecommendation: judgment.recommendation?.option ?? null,
      };
    } else {
      recommendedOptionKey = option.key;
    }
  }

  return {
    schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
    notice: CASE_NARRATIVE_NOTICE,
    claims: draft.claims.map((claim, index) => ({
      index,
      text: claim.text,
      cites: claim.cites,
    })),
    recommendedOptionKey,
    warning,
    unknowns: draft.unknowns,
  };
}
