import { buildAlignment } from './alignment.js';
import { containingVersionId } from './brief.js';
import { projectChecks } from './checks.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { findFinding } from './findings.js';
import { findInquiry } from './inquiry.js';
import { planMetaOfEvent } from './plan.js';
import { findProposal, projectProposals } from './proposal.js';
import {
  isRiskReviewDate,
  latestRiskDisposition,
  riskDispositionLabel,
  riskDispositionStatus,
  riskToday,
} from './risk.js';
import { buildScope } from './scope.js';
import type {
  DomainEvent,
  ProjectState,
  ProposalRecord,
  ProposalStatus,
} from './types.js';

/**
 * 提案回执 plan-outcome/v1：一份已应用的提案到底留下了什么。
 *
 * 原则：
 * - 只读：不写 state、不产生事件、不改 revision；
 * - 只回答「这份提案写下的引用现在是什么状态」，不重新判定审查 / 验收 / 交付；
 * - closed 只表示该引用当前不再是问题状态，不证明根因消除；open 表示仍是；
 *   无法判定一律 unknown，绝不当作通过；
 * - closedBy 只按最新相关事件的 plan 元信息归因，不按时间猜；
 * - generatedAt / today 由调用方注入，不读系统时钟，同一 revision 输出稳定。
 */

/** 回执协议版本；字段一旦发布就向后兼容，只能新增。 */
export const PLAN_OUTCOME_SCHEMA_VERSION = 'plan-outcome/v1' as const;

/** 可复核来源；顺序固定，供调用方稳定展示。 */
export const OUTCOME_SOURCES = [
  'finding',
  'inquiry',
  'alignment',
  'scope',
  'experience',
  'risk',
  'check',
] as const;

export type OutcomeSource = (typeof OUTCOME_SOURCES)[number];

/** 引用当前状态：不再是问题 / 仍是问题 / 无法判定。 */
export const OUTCOME_STATUSES = ['closed', 'open', 'unknown'] as const;

export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];

/**
 * 关闭归因：
 * - plan：最新相关事实来自本提案（planId 相同）；
 * - later：最新相关事实来自别的变更集 / 单命令。
 * 仍打开或无法判定时为 null。
 */
export type OutcomeClosedBy = 'plan' | 'later';

/** 提案是否已有回执；未应用时显式 not_applied，不伪造回执。 */
export type PlanOutcomeState = 'applied' | 'not_applied';

/**
 * 固定边界声明：回执不是第二套验收 / 审查。
 * 文本输出必须原样打印这一段。
 */
export const OUTCOME_BOUNDARY_STATEMENT =
  '本回执只回答「这份提案写下的引用现在是什么状态」：closed 只表示该引用当前不再是问题状态，不证明根因消除；open 表示仍是；unknown 表示无法判定。不重新判定审查、验收或交付，也不推荐完成、取消或删除。';

/** 提案头：定位与状态，全部来自 proposal/v1 投影。 */
export interface PlanOutcomeProposal {
  proposalId: string;
  planId: string;
  status: ProposalStatus;
  /** 应用事实所在 revision；未应用为 null。 */
  appliedRevision: number | null;
  baselineRevision: number;
  reason: string;
  commandCount: number;
}

/** 一条可复核引用：稳定 ref + 当前状态 + 依据。 */
export interface PlanOutcomeTarget {
  /** 稳定引用，如 `finding:<id>`、`check:<事项>:<条件>`。 */
  ref: string;
  source: OutcomeSource;
  /** 人读标签：来自事实本身，缺失时退回 id。 */
  label: string;
  status: OutcomeStatus;
  closedBy: OutcomeClosedBy | null;
  /** 状态依据的人读说明；不重新判定审查 / 验收 / 交付。 */
  detail: string;
  /** 状态依据的事件 revision；无法定位为 null。 */
  basisRevision: number | null;
}

export interface PlanOutcomeCounts {
  targets: number;
  closed: number;
  open: number;
  unknown: number;
  unobservableCommands: number;
}

/** plan-outcome/v1 固定输出。 */
export interface PlanOutcome {
  schemaVersion: typeof PLAN_OUTCOME_SCHEMA_VERSION;
  generatedAt: string;
  /** 复核点比较用的当天日期；由 generatedAt 或调用方注入，不读系统时钟。 */
  today: string;
  projectId: string;
  /** 生成回执时的项目 revision；回执本身不推进它。 */
  revision: number;
  proposal: PlanOutcomeProposal;
  state: PlanOutcomeState;
  /** state=not_applied 时的说明；applied 时为 null。 */
  notAppliedReason: string | null;
  counts: PlanOutcomeCounts;
  targets: PlanOutcomeTarget[];
  /** 不属于七类可复核命令的命令数；它们没有回执，绝不计为通过。 */
  unobservableCommands: number;
  boundary: string;
}

export interface BuildPlanOutcomeOptions {
  /** 由调用方注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 由调用方注入的当天日期（YYYY-MM-DD）；省略时取 generatedAt 的日期部分。 */
  today?: string;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 事件先后：先比 revision，再比 eventId，不依赖数组顺序。 */
function isLater(candidate: DomainEvent, current: DomainEvent): boolean {
  if (candidate.projectRevision !== current.projectRevision) {
    return candidate.projectRevision > current.projectRevision;
  }
  return candidate.eventId > current.eventId;
}

/** 事件流里最新一条匹配事件；事件按追加顺序保存，同 revision 取靠后者。 */
function latestEvent(
  events: readonly DomainEvent[],
  matches: (event: DomainEvent) => boolean,
): DomainEvent | null {
  let latest: DomainEvent | null = null;
  for (const event of events) {
    if (matches(event)) latest = event;
  }
  return latest;
}

function eventOfId(events: readonly DomainEvent[], eventId: string | null): DomainEvent | null {
  if (eventId === null) return null;
  return events.find((event) => event.eventId === eventId) ?? null;
}

/** 关闭归因：只比较最新相关事件的 planId，不按时间猜。 */
function closedByOf(event: DomainEvent | null, planId: string): OutcomeClosedBy | null {
  if (event === null) return null;
  return planMetaOfEvent(event)?.id === planId ? 'plan' : 'later';
}

function targetOf(
  ref: string,
  source: OutcomeSource,
  label: string,
  status: OutcomeStatus,
  closedBy: OutcomeClosedBy | null,
  detail: string,
  basisRevision: number | null,
): PlanOutcomeTarget {
  return {
    ref,
    source,
    label: label.trim().length === 0 ? ref : label,
    status,
    closedBy: status === 'closed' ? closedBy : null,
    detail,
    basisRevision,
  };
}

// ---------------------------------------------------------------------------
// 七类来源的现状读取：复用既有投影，不重算领域规则
// ---------------------------------------------------------------------------

function findingTarget(
  state: ProjectState,
  command: Extract<Command, { type: 'resolve_finding' }>,
  planId: string,
  today: string,
): PlanOutcomeTarget {
  const findingId = textOf(command.findingId);
  const ref = `finding:${findingId.length === 0 ? '?' : findingId}`;
  const finding = findingId.length === 0 ? null : findFinding(state, findingId);
  if (finding === null) {
    return targetOf(ref, 'finding', findingId, 'unknown', null, '发现不存在或不属于当前项目', null);
  }
  const latest = finding.latestResolution;
  if (latest === null) {
    return targetOf(
      ref,
      'finding',
      finding.note,
      'open',
      null,
      `未处置（审查结论 ${finding.findingStatus}）`,
      finding.recordedRevision,
    );
  }
  const event = eventOfId(state.events, latest.eventId);
  let detail = `处置 ${latest.resolution}`;
  if (latest.reason !== null) detail += `：${latest.reason}`;
  if (latest.resolution === 'deferred' && latest.reviewAt !== null) {
    detail += `；复核日期 ${latest.reviewAt}`;
    if (today >= latest.reviewAt) detail += '（已到）';
  }
  return targetOf(
    ref,
    'finding',
    finding.note,
    'closed',
    closedByOf(event, planId),
    detail,
    latest.projectRevision,
  );
}

function inquiryTarget(
  state: ProjectState,
  command: Extract<Command, { type: 'answer_inquiry' }>,
  planId: string,
): PlanOutcomeTarget {
  const inquiryId = textOf(command.inquiryId);
  const ref = `inquiry:${inquiryId.length === 0 ? '?' : inquiryId}`;
  const inquiry = inquiryId.length === 0 ? null : findInquiry(state, inquiryId);
  if (inquiry === null) {
    return targetOf(ref, 'inquiry', inquiryId, 'unknown', null, '问询不存在或不属于当前项目', null);
  }
  if (inquiry.answer === null) {
    return targetOf(
      ref,
      'inquiry',
      inquiry.question,
      'open',
      null,
      `未回答${inquiry.blocking ? '（阻塞）' : ''}`,
      inquiry.askedRevision,
    );
  }
  const answer = inquiry.answer;
  const event = latestEvent(
    state.events,
    (entry) =>
      entry.type === 'inquiry.answered' && textOf(entry.payload['inquiryId']) === inquiryId,
  );
  const answerText = answer.optionLabel ?? answer.text ?? '（选项已失效）';
  return targetOf(
    ref,
    'inquiry',
    inquiry.question,
    'closed',
    closedByOf(event, planId),
    `已回答：${answerText}`,
    answer.answeredRevision,
  );
}

function alignmentTarget(
  state: ProjectState,
  command: Extract<Command, { type: 'record_alignment' }>,
  planId: string,
  options: BuildPlanOutcomeOptions,
): PlanOutcomeTarget {
  const versionId = textOf(command.versionId);
  const ref = `alignment:${versionId.length === 0 ? '?' : versionId}`;
  const version = state.versions[versionId];
  if (version === undefined || version.deletedAt !== null) {
    return targetOf(ref, 'alignment', versionId, 'unknown', null, '版本不存在或已删除', null);
  }
  const alignment = buildAlignment(state, versionId, { generatedAt: options.generatedAt });
  const latest = alignment.latest;
  if (latest === null) {
    return targetOf(ref, 'alignment', version.name, 'unknown', null, '没有对账记录', null);
  }
  const event = eventOfId(state.events, latest.eventId);
  if (alignment.status === 'current') {
    return targetOf(
      ref,
      'alignment',
      version.name,
      'closed',
      closedByOf(event, planId),
      '对账仍对应当前版本交付与目标',
      latest.projectRevision,
    );
  }
  if (alignment.status === 'stale') {
    return targetOf(
      ref,
      'alignment',
      version.name,
      'open',
      null,
      `对账已过期：${alignment.staleReasons.join('、')}`,
      latest.projectRevision,
    );
  }
  return targetOf(ref, 'alignment', version.name, 'unknown', null, '对账状态未知', latest.projectRevision);
}

function scopeTarget(
  state: ProjectState,
  command: Extract<Command, { type: 'record_scope_change' }>,
  planId: string,
  options: BuildPlanOutcomeOptions,
): PlanOutcomeTarget {
  const versionId = textOf(command.versionId);
  const targetKind = command.targetKind === 'goal' ? 'goal' : 'clause';
  const targetId = textOf(command.targetId);
  const ref = `scope:${versionId.length === 0 ? '?' : versionId}:${targetKind}:${
    targetId.length === 0 ? '?' : targetId
  }`;
  const version = state.versions[versionId];
  if (version === undefined || version.deletedAt !== null) {
    return targetOf(ref, 'scope', targetId, 'unknown', null, '版本不存在或已删除', null);
  }
  const scope = buildScope(state, versionId, { generatedAt: options.generatedAt });
  const decision = [...scope.decisions, ...scope.invalidDecisions].find(
    (entry) => entry.targetKind === targetKind && entry.targetId === targetId,
  );
  if (decision === undefined) {
    return targetOf(ref, 'scope', targetId, 'unknown', null, '没有该目标的范围决定', null);
  }
  const event = eventOfId(state.events, decision.eventId);
  if (decision.valid) {
    return targetOf(
      ref,
      'scope',
      `${targetKind} ${targetId}`,
      'closed',
      closedByOf(event, planId),
      `范围决定 ${decision.resolution ?? '未知'} 仍有效`,
      decision.projectRevision,
    );
  }
  if (decision.invalidReason === 'snapshot_changed') {
    return targetOf(
      ref,
      'scope',
      `${targetKind} ${targetId}`,
      'open',
      null,
      '目标快照已变化，范围决定失效',
      decision.projectRevision,
    );
  }
  return targetOf(
    ref,
    'scope',
    `${targetKind} ${targetId}`,
    'unknown',
    null,
    '目标已不存在，无法判定',
    decision.projectRevision,
  );
}

interface ExperienceFact {
  outcome: string;
  title: string;
  event: DomainEvent;
}

/** 指定版本 + 场景的最新体验观察；坏 payload 跳过，不猜结论。 */
function latestExperience(
  state: ProjectState,
  versionId: string,
  scenarioKey: string,
): ExperienceFact | null {
  let latest: ExperienceFact | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (event.type !== 'experience.recorded') continue;
    if (textOf(event.payload['versionId']) !== versionId) continue;
    if (textOf(event.payload['scenarioKey']) !== scenarioKey) continue;
    const outcome = event.payload['outcome'];
    if (outcome !== 'pass' && outcome !== 'fail' && outcome !== 'unknown') continue;
    latest = { outcome, title: textOf(event.payload['title']), event };
  }
  return latest;
}

function experienceTarget(
  state: ProjectState,
  command: Extract<Command, { type: 'record_experience' }>,
  planId: string,
): PlanOutcomeTarget {
  const versionId = textOf(command.versionId);
  const scenarioKey = textOf(command.scenarioKey);
  const ref = `experience:${versionId.length === 0 ? '?' : versionId}:${
    scenarioKey.length === 0 ? '?' : scenarioKey
  }`;
  const version = state.versions[versionId];
  if (version === undefined || version.deletedAt !== null) {
    return targetOf(ref, 'experience', scenarioKey, 'unknown', null, '版本不存在或已删除', null);
  }
  const observation = latestExperience(state, versionId, scenarioKey);
  if (observation === null) {
    return targetOf(ref, 'experience', scenarioKey, 'unknown', null, '没有该场景的体验观察', null);
  }
  const status: OutcomeStatus =
    observation.outcome === 'pass'
      ? 'closed'
      : observation.outcome === 'fail'
        ? 'open'
        : 'unknown';
  return targetOf(
    ref,
    'experience',
    observation.title,
    status,
    status === 'closed' ? closedByOf(observation.event, planId) : null,
    `最新观察 ${observation.outcome}`,
    observation.event.projectRevision,
  );
}

function riskTarget(
  state: ProjectState,
  command: Extract<Command, { type: 'record_risk_disposition' }>,
  planId: string,
  today: string,
): PlanOutcomeTarget {
  const riskId = textOf(command.riskId);
  const ref = `risk:${riskId.length === 0 ? '?' : riskId}`;
  const risk = state.items[riskId];
  if (risk === undefined || risk.deletedAt !== null) {
    return targetOf(ref, 'risk', riskId, 'unknown', null, '风险不存在或已删除', null);
  }
  const disposition = latestRiskDisposition(state, riskId);
  const dispositionStatus = riskDispositionStatus(disposition, today);
  const dispositionDetail =
    disposition === null
      ? '尚未处置'
      : `最新处置 ${riskDispositionLabel(disposition.decision)}${
          dispositionStatus === 'expired' ? '（复核日期已过）' : ''
        }`;

  if (risk.status !== 'completed' && risk.status !== 'cancelled') {
    return targetOf(
      ref,
      'risk',
      risk.name,
      'open',
      null,
      `${dispositionDetail}；处置不等于关闭`,
      disposition?.projectRevision ?? null,
    );
  }

  const closingEvent = latestEvent(
    state.events,
    (event) =>
      event.nodeId === riskId &&
      (event.type === 'item.completed' ||
        event.type === 'item.cancelled' ||
        event.type === 'item.status_changed' ||
        event.type === 'item.reopened'),
  );
  return targetOf(
    ref,
    'risk',
    risk.name,
    'closed',
    closedByOf(closingEvent, planId),
    `风险状态 ${risk.status}；${dispositionDetail}`,
    closingEvent?.projectRevision ?? null,
  );
}

function checkTarget(
  state: ProjectState,
  command: Extract<Command, { type: 'record_check' }>,
  planId: string,
): PlanOutcomeTarget {
  const nodeId = textOf(command.nodeId);
  const criterionId = textOf(command.criterionId);
  const ref = `check:${nodeId.length === 0 ? '?' : nodeId}:${
    criterionId.length === 0 ? '?' : criterionId
  }`;
  const entity = state.items[nodeId] ?? state.systems[nodeId];
  if (entity === undefined || entity.deletedAt !== null) {
    return targetOf(ref, 'check', criterionId, 'unknown', null, '事项或系统不存在 / 已删除', null);
  }
  const criterion = entity.criteria.find((entry) => entry.id === criterionId);
  if (criterion === undefined) {
    return targetOf(ref, 'check', criterionId, 'unknown', null, '验收条件不存在', null);
  }
  const check = projectChecks(state, nodeId).find((entry) => entry.criterionId === criterionId);
  if (check === undefined) {
    return targetOf(ref, 'check', criterion.description, 'unknown', null, '没有检查记录', null);
  }
  const checkEvent = latestEvent(
    state.events,
    (event) =>
      event.type === 'criterion.checked' &&
      event.nodeId === nodeId &&
      event.payload['criterionId'] === criterionId &&
      typeof event.payload['exitCode'] === 'number',
  );

  let outcome = check.outcome;
  let detail: string;
  if (outcome === 'pass') {
    const laterChange =
      checkEvent === null
        ? null
        : latestEvent(
            state.events,
            (event) =>
              event.type === 'change.recorded' &&
              (event.nodeId === nodeId || event.payload['itemId'] === nodeId) &&
              isLater(event, checkEvent),
          );
    if (laterChange !== null) {
      outcome = 'stale';
      detail = '检查之后又记录了该事项的改动';
    } else {
      detail = '最近检查通过';
    }
  } else if (outcome === 'fail') {
    detail = `最近检查失败（退出码 ${String(check.exitCode)}）`;
  } else if (outcome === 'stale') {
    detail = '检查已过期（之后有重开或条件重置）';
  } else {
    return targetOf(ref, 'check', criterion.description, 'unknown', null, '没有检查记录', null);
  }

  if (outcome === 'pass') {
    return targetOf(
      ref,
      'check',
      criterion.description,
      'closed',
      closedByOf(checkEvent, planId),
      detail,
      check.revision,
    );
  }
  return targetOf(ref, 'check', criterion.description, 'open', null, detail, check.revision);
}

function targetOfCommand(
  state: ProjectState,
  command: Command,
  planId: string,
  options: BuildPlanOutcomeOptions,
  today: string,
): PlanOutcomeTarget | null {
  switch (command.type) {
    case 'resolve_finding':
      return findingTarget(state, command, planId, today);
    case 'answer_inquiry':
      return inquiryTarget(state, command, planId);
    case 'record_alignment':
      return alignmentTarget(state, command, planId, options);
    case 'record_scope_change':
      return scopeTarget(state, command, planId, options);
    case 'record_experience':
      return experienceTarget(state, command, planId);
    case 'record_risk_disposition':
      return riskTarget(state, command, planId, today);
    case 'record_check':
      return checkTarget(state, command, planId);
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

const PROPOSAL_STATUS_REASON: Record<ProposalStatus, string> = {
  proposed: '提案尚未批准（proposed）',
  approved: '提案已批准但尚未应用（approved）',
  rejected: '提案已驳回（rejected）',
  applied: '提案已应用（applied）',
};

function proposalHeader(proposal: ProposalRecord): PlanOutcomeProposal {
  return {
    proposalId: proposal.proposalId,
    planId: proposal.planId,
    status: proposal.status,
    appliedRevision: proposal.appliedRevision,
    baselineRevision: proposal.baselineRevision,
    reason: proposal.reason,
    commandCount: proposal.commands.length,
  };
}

function emptyCounts(): PlanOutcomeCounts {
  return { targets: 0, closed: 0, open: 0, unknown: 0, unobservableCommands: 0 };
}

/**
 * 构建 plan-outcome/v1。
 *
 * 纯函数、只读：
 * - 提案不存在 / 重名由 findProposal fail fast（NODE_NOT_FOUND / DUPLICATE）；
 * - 未应用（proposed / approved / rejected）显式返回 not_applied，不构建 target；
 * - 只有七类可复核命令建 target，其它命令只计数，绝不计为通过；
 * - 每个 target 的 status 复用既有投影（finding / inquiry / alignment / scope /
 *   experience / risk / checks），无法判定为 unknown；
 * - closedBy 只比较最新相关事件的 planId，不按时间猜；
 * - 不修改 state、不产生事件、不改 revision；相同输入输出完全一致。
 */
export function buildPlanOutcome(
  state: ProjectState,
  ref: string,
  options: BuildPlanOutcomeOptions,
): PlanOutcome {
  if (typeof options.generatedAt !== 'string' || options.generatedAt.trim().length === 0) {
    throw invalid('generatedAt 必须由调用方注入', { field: 'generatedAt' });
  }
  if (options.today !== undefined && !isRiskReviewDate(options.today)) {
    throw invalid(`today 必须是 YYYY-MM-DD 的真实日期：${options.today}`, {
      field: 'today',
      today: options.today,
    });
  }
  const today = riskToday(options.today, options.generatedAt);
  const proposal = findProposal(state, ref);
  const header = proposalHeader(proposal);
  const base = {
    schemaVersion: PLAN_OUTCOME_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    today,
    projectId: state.project.id,
    revision: state.project.revision,
    proposal: header,
    boundary: OUTCOME_BOUNDARY_STATEMENT,
  } as const;

  if (proposal.status !== 'applied' || proposal.appliedRevision === null) {
    return {
      ...base,
      state: 'not_applied',
      notAppliedReason: PROPOSAL_STATUS_REASON[proposal.status],
      counts: emptyCounts(),
      targets: [],
      unobservableCommands: 0,
    };
  }

  const byRef = new Map<string, PlanOutcomeTarget>();
  let unobservableCommands = 0;
  for (const command of proposal.commands) {
    const target = targetOfCommand(state, command, proposal.planId, options, today);
    if (target === null) {
      unobservableCommands += 1;
      continue;
    }
    // 同一引用在一个提案里出现多次时，后执行的命令覆盖前一条；ref 保持首次出现的位置。
    byRef.set(target.ref, target);
  }
  const targets = [...byRef.values()];
  const counts: PlanOutcomeCounts = {
    targets: targets.length,
    closed: targets.filter((target) => target.status === 'closed').length,
    open: targets.filter((target) => target.status === 'open').length,
    unknown: targets.filter((target) => target.status === 'unknown').length,
    unobservableCommands,
  };
  return {
    ...base,
    state: 'applied',
    notAppliedReason: null,
    counts,
    targets,
    unobservableCommands,
  };
}

// ---------------------------------------------------------------------------
// 推进回执台账 outcome-ledger/v1：同一缺口被试过几次
// ---------------------------------------------------------------------------

/**
 * 台账协议版本；字段一旦发布就向后兼容，只能新增。
 *
 * 台账只聚合 plan-outcome/v1 已有的 target，不新增事实、不改门禁：
 * 同一 ref 的 attempts 全部来自已应用提案的回执，没有手工写入入口。
 */
export const OUTCOME_LEDGER_SCHEMA_VERSION = 'outcome-ledger/v1' as const;

/**
 * 重复阈值：同一引用最近连续未关闭达到该次数即为 repeated。
 *
 * repeated 只是注意力标记，不是失败判决，也不阻断任何命令。
 */
export const OUTCOME_REPEAT_THRESHOLD = 2 as const;

/** 默认条目上限：跨提案聚合可能很多，默认显式截断；--limit 可调整。 */
export const OUTCOME_LEDGER_ENTRY_LIMIT = 50;

/** 一次已应用提案留下的尝试：只来自 plan-outcome/v1 的 target。 */
export interface OutcomeLedgerAttempt {
  proposalId: string;
  planId: string;
  /** 应用事实所在 revision；排序与「最近一次」都以它为准。 */
  revision: number;
  status: OutcomeStatus;
  closedBy: OutcomeClosedBy | null;
  basisRevision: number | null;
}

/** 同一 ref 的聚合：历史尝试 + 最近连续未关闭 + 最新一次回执。 */
export interface OutcomeLedgerEntry {
  ref: string;
  source: OutcomeSource;
  label: string;
  attemptCount: number;
  /**
   * 从最近一次尝试往前数，连续 status 不为 closed 的次数。
   *
   * 遇到一次 closed 归零；unknown 只表示无法判定，仍算未关闭，绝不当成通过。
   */
  consecutiveOpen: number;
  lastStatus: OutcomeStatus;
  lastClosedBy: OutcomeClosedBy | null;
  lastPlanId: string;
  lastRevision: number;
  /** consecutiveOpen 达到 OUTCOME_REPEAT_THRESHOLD；只是注意力，不是判决。 */
  repeated: boolean;
}

/** 截断前的全量计数；status 按每个 ref 的最新状态计。 */
export interface OutcomeLedgerCounts {
  refs: number;
  attempts: number;
  repeated: number;
  closed: number;
  open: number;
  unknown: number;
}

/** outcome-ledger/v1 固定输出。 */
export interface OutcomeLedger {
  schemaVersion: typeof OUTCOME_LEDGER_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  versionId: string;
  versionName: string;
  /** 只看该引用时为引用本身；未过滤为 null。 */
  ref: string | null;
  limit: number;
  /** 过滤后、截断前的条目数。 */
  total: number;
  truncated: boolean;
  entries: OutcomeLedgerEntry[];
  /** 截断前全量计数，与 entries 是否截断无关。 */
  counts: OutcomeLedgerCounts;
}

export interface BuildOutcomeLedgerOptions {
  /** 由调用方注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 由调用方注入的当天日期（YYYY-MM-DD）；省略时取 generatedAt 的日期部分。 */
  today?: string;
  /** 只看该稳定引用（精确匹配）；省略表示全部。 */
  ref?: string;
  /** 条目上限；必须是正整数，默认 OUTCOME_LEDGER_ENTRY_LIMIT。 */
  limit?: number;
}

/** 版本解析与 brief / mission 同口径：先 id，再唯一名称；从不猜。 */
function resolveLedgerVersion(
  state: ProjectState,
  target: string,
): { id: string; name: string } {
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return { id: byId.id, name: byId.name };
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, { target, deleted: true });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (matches.length === 1) return { id: matches[0]!.id, name: matches[0]!.name };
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

/** 引用冒号后的第一段；ref 由本模块自己生成，各段不含转义。 */
function firstSegment(value: string): string {
  const index = value.indexOf(':');
  return index === -1 ? value : value.slice(0, index);
}

/** 问询归属的版本：与 inbox / brief 的范围口径一致，只按实体归属解析。 */
function inquiryVersionOf(state: ProjectState, inquiryId: string): string | null {
  const inquiry = findInquiry(state, inquiryId);
  if (inquiry === null) return null;
  switch (inquiry.scope) {
    case 'version':
      return inquiry.scopeId;
    case 'item':
      return inquiry.scopeId === null ? null : containingVersionId(state, inquiry.scopeId);
    case 'goal': {
      const goal = inquiry.scopeId === null ? undefined : state.goals[inquiry.scopeId];
      return goal !== undefined && goal.scope === 'version' ? goal.versionId : null;
    }
    case 'project':
    case 'system':
      return null;
  }
}

/**
 * target 归属的版本：只按 ref 里的稳定 id 和现有实体归属解析。
 *
 * 无法归属（实体不存在 / 已删除 / 项目级）一律 null：宁可不出现在台账里，
 * 也不把未知事实塞进某个版本。
 */
function targetVersionOf(state: ProjectState, target: PlanOutcomeTarget): string | null {
  const tail = target.ref.slice(target.ref.indexOf(':') + 1);
  switch (target.source) {
    case 'alignment':
      return tail.length === 0 || tail === '?' ? null : tail;
    case 'scope':
    case 'experience': {
      const versionId = firstSegment(tail);
      return versionId.length === 0 || versionId === '?' ? null : versionId;
    }
    case 'check': {
      const nodeId = firstSegment(tail);
      if (nodeId.length === 0 || nodeId === '?') return null;
      const version = state.versions[nodeId];
      if (version !== undefined) return version.deletedAt === null ? nodeId : null;
      return containingVersionId(state, nodeId);
    }
    case 'finding': {
      const finding = findFinding(state, tail);
      return finding === null || finding.itemId === null
        ? null
        : containingVersionId(state, finding.itemId);
    }
    case 'inquiry':
      return inquiryVersionOf(state, tail);
    case 'risk':
      return state.items[tail] === undefined ? null : containingVersionId(state, tail);
  }
}

function ledgerLimit(value: number | undefined): number {
  if (value === undefined) return OUTCOME_LEDGER_ENTRY_LIMIT;
  if (!Number.isInteger(value) || value < 1) {
    throw invalid(`limit 必须是正整数：${value}`, { limit: value });
  }
  return value;
}

/**
 * 构建 outcome-ledger/v1。
 *
 * 纯函数、只读：
 * - 版本按 id / 唯一名称解析，错误与 brief / mission 同口径；
 * - 只扫描已应用提案，每个提案对同一 ref 最多贡献一次 attempt；
 * - attempt 的状态直接复用 buildPlanOutcome，不在这里重算检查 / 审查 / 验收；
 * - 版本归属只按 target ref 的实体归属确定，无法归属的不进入任何版本台账；
 * - consecutiveOpen 从最近一次往前数，遇到 closed 归零；unknown 仍算未关闭；
 * - fixed 排序：repeated → consecutiveOpen 倒序 → 最近 revision 倒序 → ref；
 * - limit 显式截断，counts 始终是截断前的全量；
 * - 不修改 state、不产生事件、不改 revision；相同输入输出完全一致。
 */
export function buildOutcomeLedger(
  state: ProjectState,
  versionRef: string,
  options: BuildOutcomeLedgerOptions,
): OutcomeLedger {
  if (typeof options.generatedAt !== 'string' || options.generatedAt.trim().length === 0) {
    throw invalid('generatedAt 必须由调用方注入', { field: 'generatedAt' });
  }
  if (options.today !== undefined && !isRiskReviewDate(options.today)) {
    throw invalid(`today 必须是 YYYY-MM-DD 的真实日期：${options.today}`, {
      field: 'today',
      today: options.today,
    });
  }
  const limit = ledgerLimit(options.limit);
  const ref = options.ref === undefined ? null : options.ref.trim();
  if (ref !== null && ref.length === 0) {
    throw invalid('ref 不能为空', { field: 'ref' });
  }
  const version = resolveLedgerVersion(state, versionRef);

  const applied = projectProposals(state)
    .filter((proposal) => proposal.status === 'applied' && proposal.appliedRevision !== null)
    .sort(
      (left, right) =>
        (left.appliedRevision ?? 0) - (right.appliedRevision ?? 0) ||
        left.proposalId.localeCompare(right.proposalId),
    );

  interface Group {
    target: PlanOutcomeTarget;
    attempts: OutcomeLedgerAttempt[];
  }
  const groups = new Map<string, Group>();
  for (const proposal of applied) {
    const outcome = buildPlanOutcome(state, proposal.proposalId, {
      generatedAt: options.generatedAt,
      ...(options.today === undefined ? {} : { today: options.today }),
    });
    if (outcome.state !== 'applied') continue;
    for (const target of outcome.targets) {
      if (targetVersionOf(state, target) !== version.id) continue;
      const attempt: OutcomeLedgerAttempt = {
        proposalId: proposal.proposalId,
        planId: proposal.planId,
        revision: proposal.appliedRevision ?? 0,
        status: target.status,
        closedBy: target.closedBy,
        basisRevision: target.basisRevision,
      };
      const group = groups.get(target.ref);
      if (group === undefined) groups.set(target.ref, { target, attempts: [attempt] });
      else group.attempts.push(attempt);
    }
  }

  const all: OutcomeLedgerEntry[] = [];
  for (const [entryRef, group] of groups) {
    if (ref !== null && entryRef !== ref) continue;
    const attempts = group.attempts.sort(
      (left, right) =>
        left.revision - right.revision ||
        left.planId.localeCompare(right.planId) ||
        left.proposalId.localeCompare(right.proposalId),
    );
    const last = attempts[attempts.length - 1]!;
    let consecutiveOpen = 0;
    for (let index = attempts.length - 1; index >= 0; index -= 1) {
      if (attempts[index]!.status === 'closed') break;
      consecutiveOpen += 1;
    }
    all.push({
      ref: entryRef,
      source: group.target.source,
      label: group.target.label,
      attemptCount: attempts.length,
      consecutiveOpen,
      lastStatus: last.status,
      lastClosedBy: last.closedBy,
      lastPlanId: last.planId,
      lastRevision: last.revision,
      repeated: consecutiveOpen >= OUTCOME_REPEAT_THRESHOLD,
    });
  }

  all.sort(
    (left, right) =>
      (left.repeated === right.repeated ? 0 : left.repeated ? -1 : 1) ||
      right.consecutiveOpen - left.consecutiveOpen ||
      right.lastRevision - left.lastRevision ||
      left.ref.localeCompare(right.ref),
  );

  const counts: OutcomeLedgerCounts = {
    refs: all.length,
    attempts: all.reduce((sum, entry) => sum + entry.attemptCount, 0),
    repeated: all.filter((entry) => entry.repeated).length,
    closed: all.filter((entry) => entry.lastStatus === 'closed').length,
    open: all.filter((entry) => entry.lastStatus === 'open').length,
    unknown: all.filter((entry) => entry.lastStatus === 'unknown').length,
  };
  const entries = all.slice(0, limit);
  return {
    schemaVersion: OUTCOME_LEDGER_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    versionId: version.id,
    versionName: version.name,
    ref,
    limit,
    total: all.length,
    truncated: entries.length < all.length,
    entries,
    counts,
  };
}
