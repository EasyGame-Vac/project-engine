import {
  agendaBundleId,
  buildAgenda,
  type AgendaBundle,
  type AgendaRecommendation,
} from './agenda.js';
import type { Command } from './commands.js';
import type { InboxEntryType, InboxSeverity, InboxTarget } from './inbox.js';
import { IRREVERSIBLE_COMMAND_TYPES, findProposal } from './proposal.js';
import type { ProjectState, ProposalRecord, ProposalStatus } from './types.js';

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

/** 案件的三种固定选项：批准 / 驳回 / 暂不处理。 */
export type CaseOptionKey = 'approve' | 'reject' | 'hold';

/** 案件状态：空队列时显式 empty，不伪造案件。 */
export type CaseStatus = 'ready' | 'empty';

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

/** 一个固定选项及其后果。 */
export interface CaseOption {
  key: CaseOptionKey;
  label: string;
  /** 现有 CLI 命令；暂不处理为 null。 */
  command: string | null;
  /** 该选项是否会导向不可逆命令。 */
  irreversible: boolean;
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
  target: InboxTarget | null;
  proposal: CaseProposalSection | null;
  agenda: CaseAgendaSection | null;
  /** 固定三项：批准 / 驳回 / 暂不处理；空队列为空数组。 */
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
        ? `不会执行：提案已批准未应用；应用请用 rdhub plan apply ${proposal.proposalId}`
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
    ? `不写入任何事件：提案保持已批准未应用，等待人执行 rdhub plan apply ${proposal.proposalId}`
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
  return [
    {
      key: 'approve',
      label: '批准',
      command: `rdhub plan approve ${proposal.proposalId}`,
      // 批准一个含不可逆命令的提案等于放行不可逆执行：标记并永不推荐。
      irreversible: hasIrreversible,
      consequence: consequences.approve,
    },
    {
      key: 'reject',
      label: '驳回',
      command: `rdhub plan reject ${proposal.proposalId} --reason <原因>`,
      irreversible: false,
      consequence: consequences.reject,
    },
    {
      key: 'hold',
      label: '暂不处理',
      command: null,
      irreversible: false,
      consequence: consequences.hold,
    },
  ];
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
      message: '提案已批准但未应用：批准命令不可用，应用由人执行',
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
    return hold(
      approvedNotApplied
        ? '提案已批准未应用：案件不重放批准；应用由人执行'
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
    agenda: null,
    options: [],
    unknowns: [],
    recommendation: null,
    limits: LIMITS,
  };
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
 * 下一条待判断的提案案件。
 *
 * 复用 agenda（它再复用 inbox）：按议程固定的严重度 → 类型 → bundleId 顺序，
 * 取第一个提案 bundle；不重算严重度。没有提案时显式 empty：
 * 队列为空给出「没有待判断事实」，队列非空则说明本切片只支持提案。
 */
export function nextCase(state: ProjectState, options: NextCaseOptions): Case {
  const agenda = buildAgenda(state, {
    generatedAt: options.generatedAt,
    ...(options.version === undefined ? {} : { version: options.version }),
    limit: Number.MAX_SAFE_INTEGER,
  });
  const bundle = agenda.bundles.find((entry) => entry.target.kind === 'proposal');
  if (bundle === undefined) {
    return emptyCase(
      state,
      options.generatedAt,
      agenda.bundleTotal,
      agenda.bundleTotal === 0
        ? '没有待判断事实'
        : '待判断事实中没有提案：本切片只生成提案案件',
    );
  }
  const proposal = findProposal(state, bundle.target.id);
  return caseOfProposal(state, proposal, options.generatedAt, bundle, agenda.bundleTotal);
}
