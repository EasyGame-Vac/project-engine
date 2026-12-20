import {
  buildShiftPlan,
  buildShiftReport,
  type LifecycleStatus,
  type ProjectState,
  type ShiftReport,
  type ShiftReportCloseout,
  type ShiftReportCounts,
  type ShiftReportFindingEntry,
  type ShiftReportInquiryEntry,
  type ShiftReportItem,
  type ShiftReportLeaseEntry,
  type ShiftReportPendingEntry,
  type ShiftReportProposal,
  type ShiftReportProposalAfter,
  type ShiftReportStatus,
  type WorkParallelLease,
  type WorkParallelRound,
  type WorkParallelSection,
  type WorkShiftCounts,
  type WorkShiftDecisionCode,
  type WorkShiftItem,
  type WorkShiftProjection,
  type WorkShiftReasonCode,
  type WorkShiftStopCode,
} from '@project-engine/core';
import { STATUS_LABEL } from '../lib/format';
import {
  parallelConflictView,
  parallelCountsSummary,
  parallelItemView,
  parallelSectionView,
  parallelWarningView,
  type ParallelConflictView,
  type ParallelItemView,
  type ParallelSectionView,
  type ParallelWarningView,
} from './parallel';

/**
 * 版本「班次」页签的纯展示函数。
 *
 * 边界：
 * - 唯一事实来源是 core 的 work-shift/v1 与 shift-report/v1：`shiftView` 只调用
 *   `buildShiftPlan` / `buildShiftReport`，其余函数只做标签、分组与文案，
 *   不重算波次、门禁、计数、截断或 closeout；
 * - 不读系统时钟：generatedAt 必须由调用方注入（页面注入 state.project.updatedAt），
 *   core 缺省的 now 等于 generatedAt，所以这里不提供 now 选项；
 * - 只读：这里不生成任何命令，也不提供认领、启动、批准或关闭操作；
 * - 班次是建议，不是锁；提案不是执行；报告不是裁决。
 */

/** 页面固定声明：本页签只读，写入必须回到既有命令入口。 */
export const SHIFT_READ_ONLY_NOTE =
  '只读：本页签不提供认领、启动、批准或关闭操作；班次是建议，不是锁；提案不是执行；报告不是裁决。' as const;

/** closeout 只是提示：命令文本来自 core，页面不执行。 */
export const SHIFT_CLOSEOUT_NOTE = '仅提示：命令文本来自 core，页面不执行任何命令。' as const;

/** 未知 code 的兜底文案：未知值显示未知，不猜一个最像的。 */
export function shiftCodeLabel(
  table: Readonly<Record<string, string>>,
  code: string | null | undefined,
): string {
  if (code === null || code === undefined || code.trim().length === 0) return '未知';
  return table[code] ?? `未知（${code}）`;
}

export const SHIFT_PLAN_STATUS_LABEL: Record<WorkShiftProjection['status'], string> = {
  ready: '有可开工波次',
  empty: '没有可开工波次',
};

export const SHIFT_REPORT_STATUS_LABEL: Record<ShiftReportStatus, string> = {
  empty: '没有班次',
  not_started: '班次未开工（提案未应用）',
  applied: '班次已应用',
};

export const SHIFT_REASON_LABEL: Record<WorkShiftReasonCode, string> = {
  selected_wave: '入选波次',
  path_conflict: '路径冲突',
  prerequisite: '有前置',
  lease_active: '有效租约',
  round_open: '开放回合',
  review_pending: '待审查',
  acceptance_pending: '验收未过',
  contract_open: '已有契约',
};

export const SHIFT_DECISION_LABEL: Record<WorkShiftDecisionCode, string> = {
  none: '无需人判断',
  order: '需要排先后',
  hold: '被占用，需要协调',
  review: '需要验收判断',
};

export const SHIFT_STOP_LABEL: Record<WorkShiftStopCode, string> = {
  empty: '没有可开工波次',
  conflict: '存在冲突',
  occupied: '存在占用',
  review_pending: '存在待审查',
  acceptance_pending: '存在验收未过',
  blocked: '存在阻塞',
};

export const SHIFT_PENDING_SOURCE_LABEL: Record<string, string> = {
  gap: '缺口',
  criterion: '验收条件',
  check: '检查',
};

export const SHIFT_DEVIATION_SEVERITY_LABEL: Record<string, string> = {
  blocking: '阻塞',
  warning: '警告',
  info: '提示',
};

export const SHIFT_INQUIRY_SCOPE_LABEL: Record<string, string> = {
  project: '项目',
  version: '版本',
  item: '事项',
};

export const SHIFT_CLOSEOUT_CODE_LABEL: Record<string, string> = {
  close_round: '收口回合',
  finish_round: '提交并收口',
  continue: '继续下一轮',
  human_decision: '需要人判断',
  blocked: '被阻塞',
};

// ---------------------------------------------------------------------------
// 班次建议 work-shift/v1
// ---------------------------------------------------------------------------

export interface ShiftWaveOptionView {
  wave: number;
  total: number;
  kept: number;
  truncated: boolean;
  label: string;
}

export interface ShiftMemberView {
  itemId: string;
  itemName: string;
  status: LifecycleStatus;
  statusLabel: string;
  wave: number;
  pathsDeclared: boolean;
  paths: string[];
  pathsText: string;
  dependsOn: string[];
  conflicts: string[];
  gate: WorkShiftItem['gate'];
  gateText: string;
  acceptanceText: string;
  lease: WorkParallelLease | null;
  leaseText: string | null;
  openRound: WorkParallelRound | null;
  roundText: string | null;
  contractId: string | null;
  contractText: string;
  decision: WorkShiftDecisionCode;
  decisionLabel: string;
  reasons: WorkShiftReasonCode[];
  reasonLabels: string[];
  stops: WorkShiftStopCode[];
  stopLabels: string[];
}

/** 单个班次成员：字段原样搬运，只补人读路径 / 门禁 / 租约 / 回合文案。 */
export function shiftMemberView(item: WorkShiftItem): ShiftMemberView {
  const pathsText = !item.pathsDeclared
    ? '未声明（未知足迹）'
    : item.paths.length === 0
      ? '已声明但为空（空声明不等于没有足迹）'
      : item.paths.join('、');
  const leaseText =
    item.lease === null
      ? null
      : `租约 ${item.lease.leaseId} · 持有人 ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt}`;
  const roundText =
    item.openRound === null
      ? null
      : `回合 ${item.openRound.roundId} · ${item.openRound.intent} · 开启于 ${item.openRound.openedAt}`;
  const gateText =
    `条件 ${item.gate.met}/${item.gate.criteria} 已满足 · 必要 ${item.gate.required}` +
    ` · 未满足 ${item.gate.unmet} · 未知 ${item.gate.unknown} · 证据 ${item.gate.evidence}`;
  const acceptanceText = item.gate.accepted
    ? '验收通过'
    : `验收未通过（未满足必要 ${item.gate.unmetRequired.length}）`;
  return {
    itemId: item.itemId,
    itemName: item.itemName,
    status: item.status,
    statusLabel: shiftCodeLabel(STATUS_LABEL, item.status),
    wave: item.wave,
    pathsDeclared: item.pathsDeclared,
    paths: [...item.paths],
    pathsText,
    dependsOn: [...item.dependsOn],
    conflicts: [...item.conflicts],
    gate: item.gate,
    gateText,
    acceptanceText,
    lease: item.lease,
    leaseText,
    openRound: item.openRound,
    roundText,
    contractId: item.contractId,
    contractText:
      item.contract === 'none'
        ? '无契约'
        : `已有契约${item.contractId === null ? '（id 未知）' : ` ${item.contractId}`}`,
    decision: item.decision,
    decisionLabel: shiftCodeLabel(SHIFT_DECISION_LABEL, item.decision),
    reasons: [...item.reasons],
    reasonLabels: item.reasons.map((code) => shiftCodeLabel(SHIFT_REASON_LABEL, code)),
    stops: [...item.stops],
    stopLabels: item.stops.map((code) => shiftCodeLabel(SHIFT_STOP_LABEL, code)),
  };
}

export interface ShiftReasonView {
  code: WorkShiftReasonCode;
  label: string;
  message: string;
  itemIds: string[];
}

export interface ShiftDecisionView {
  code: WorkShiftDecisionCode;
  label: string;
  message: string;
  itemIds: string[];
}

export interface ShiftStopView {
  code: WorkShiftStopCode;
  label: string;
  message: string;
  itemIds: string[];
}

export interface ShiftEmptyState {
  kind: 'empty';
  title: string;
  detail: string;
}

export interface ShiftTruncationView {
  key: string;
  label: string;
  text: string;
}

/**
 * 显式截断清单：班次特有分节先列，波次与并行分节按投影顺序跟上。
 * 只复述投影的 total / truncated，不改变数量。
 */
export function shiftTruncations(plan: WorkShiftProjection): ShiftTruncationView[] {
  const sections: Array<[string, string, WorkParallelSection<unknown>]> = [
    ['shift', '班次成员', plan.shift],
    ['reasons', '原因', plan.reasons],
    ['decisions', '预期人判断', plan.decisions],
    ['stops', '停止条件', plan.stops],
    ['review', '待审查', plan.review],
    ['occupied', '已租 / 回合', plan.occupied],
    ['blocked', '阻塞', plan.blocked],
    ['excluded', '终态排除', plan.excluded],
    ['conflicts', '冲突', plan.conflicts],
    ['warnings', '足迹提示', plan.warnings],
  ];
  const waves = plan.waves
    .filter((wave) => wave.truncated)
    .map((wave) => ({
      key: `wave:${wave.wave}`,
      label: `波次 ${wave.wave}`,
      text: `波次 ${wave.wave}：只显示 ${wave.items.length}/${wave.total}（limit ${plan.limit}，已截断）`,
    }));
  return [
    ...sections
      .filter(([, , section]) => section.truncated)
      .map(([key, label, section]) => ({
        key,
        label,
        text: `${label}：只显示 ${section.entries.length}/${section.total}（limit ${plan.limit}，已截断）`,
      })),
    ...waves,
  ];
}

export function shiftCountsSummary(counts: WorkShiftCounts): string {
  return (
    `${parallelCountsSummary(counts)}` +
    ` · 班次成员 ${counts.members} · 成员冲突 ${counts.memberConflicted}` +
    ` · 成员租约 ${counts.leased} · 成员开放回合 ${counts.roundOpen}` +
    ` · 成员契约 ${counts.contracted} · 成员验收通过 ${counts.accepted}` +
    ` · 需人判断 ${counts.decisions} · 停止条件 ${counts.stops}`
  );
}

/** 空态：只在 core 明确给出 status='empty' 时出现，说明直接取自 core 的停止条件。 */
export function shiftEmptyState(plan: WorkShiftProjection): ShiftEmptyState | null {
  if (plan.status !== 'empty') return null;
  const stop = plan.stops.entries.find((entry) => entry.code === 'empty');
  return {
    kind: 'empty',
    title: '没有可开工波次',
    detail:
      stop?.message ??
      `没有可开工波次（可开工 ${plan.counts.assignable} / 叶子 ${plan.counts.leaves}）；原因未知。`,
  };
}

export interface ShiftPlanView {
  schemaVersion: WorkShiftProjection['schemaVersion'];
  projectId: string;
  revision: number;
  generatedAt: string;
  now: string;
  version: { id: string; name: string };
  limit: number;
  status: WorkShiftProjection['status'];
  statusLabel: string;
  shiftId: string | null;
  shiftIdText: string;
  wave: number | null;
  waveText: string;
  boundaryStatement: string;
  readOnlyNote: typeof SHIFT_READ_ONLY_NOTE;
  counts: WorkShiftCounts;
  countsSummary: string;
  waveOptions: ShiftWaveOptionView[];
  members: ParallelSectionView<ShiftMemberView>;
  reasons: ParallelSectionView<ShiftReasonView>;
  decisions: ParallelSectionView<ShiftDecisionView>;
  stops: ParallelSectionView<ShiftStopView>;
  conflicts: ParallelSectionView<ParallelConflictView>;
  occupied: ParallelSectionView<ParallelItemView>;
  review: ParallelSectionView<ParallelItemView>;
  blocked: ParallelSectionView<ParallelItemView>;
  excluded: ParallelSectionView<ParallelItemView>;
  warnings: ParallelSectionView<ParallelWarningView>;
  truncations: ShiftTruncationView[];
  empty: ShiftEmptyState | null;
}

/** 已构建的班次建议：只格式化，不重算波次、冲突、门禁或计数。 */
export function shiftPlanView(plan: WorkShiftProjection): ShiftPlanView {
  return {
    schemaVersion: plan.schemaVersion,
    projectId: plan.projectId,
    revision: plan.revision,
    generatedAt: plan.generatedAt,
    now: plan.now,
    version: { id: plan.version.id, name: plan.version.name },
    limit: plan.limit,
    status: plan.status,
    statusLabel: shiftCodeLabel(SHIFT_PLAN_STATUS_LABEL, plan.status),
    shiftId: plan.shiftId,
    shiftIdText: plan.shiftId ?? '无（没有可开工波次）',
    wave: plan.wave,
    waveText: plan.wave === null ? '未知（没有可开工波次）' : `第 ${plan.wave} 波`,
    boundaryStatement: plan.boundary.statement,
    readOnlyNote: SHIFT_READ_ONLY_NOTE,
    counts: plan.counts,
    countsSummary: shiftCountsSummary(plan.counts),
    waveOptions: plan.waves.map((wave) => ({
      wave: wave.wave,
      total: wave.total,
      kept: wave.items.length,
      truncated: wave.truncated,
      label: `第 ${wave.wave} 波 · ${wave.items.length}/${wave.total}${
        wave.truncated ? '（已截断）' : ''
      }`,
    })),
    members: parallelSectionView('班次成员', plan.shift, shiftMemberView),
    reasons: parallelSectionView('原因', plan.reasons, (reason) => ({
      code: reason.code,
      label: shiftCodeLabel(SHIFT_REASON_LABEL, reason.code),
      message: reason.message,
      itemIds: [...reason.itemIds],
    })),
    decisions: parallelSectionView('预期人判断', plan.decisions, (decision) => ({
      code: decision.code,
      label: shiftCodeLabel(SHIFT_DECISION_LABEL, decision.code),
      message: decision.message,
      itemIds: [...decision.itemIds],
    })),
    stops: parallelSectionView('停止条件', plan.stops, (stop) => ({
      code: stop.code,
      label: shiftCodeLabel(SHIFT_STOP_LABEL, stop.code),
      message: stop.message,
      itemIds: [...stop.itemIds],
    })),
    conflicts: parallelSectionView('冲突', plan.conflicts, parallelConflictView),
    occupied: parallelSectionView('已租 / 回合', plan.occupied, parallelItemView),
    review: parallelSectionView('待审查', plan.review, parallelItemView),
    blocked: parallelSectionView('阻塞', plan.blocked, parallelItemView),
    excluded: parallelSectionView('终态排除', plan.excluded, parallelItemView),
    warnings: parallelSectionView('足迹提示', plan.warnings, parallelWarningView),
    truncations: shiftTruncations(plan),
    empty: shiftEmptyState(plan),
  };
}

// ---------------------------------------------------------------------------
// 班次回执 shift-report/v1
// ---------------------------------------------------------------------------

export interface ShiftReportItemView {
  itemId: string;
  itemName: string | null;
  nameText: string;
  status: LifecycleStatus | null;
  statusText: string;
  claimed: number;
  roundsOpened: number;
  sourcesText: string;
  rounds: ShiftReportItem['rounds'];
  roundsText: string;
  roundEntries: Array<{
    roundId: string;
    stateText: string;
    revisionText: string;
    facts: number;
  }>;
  pending: number | null;
  pendingText: string;
  deviations: ShiftReportItem['deviations'];
  deviationsText: string;
  acceptance: ShiftReportItem['acceptance'];
  acceptanceText: string;
  lease: ShiftReportItem['lease'];
  leaseText: string;
  findings: number;
  inquiries: number;
  proposalsAfter: number;
}

/** 单个报告成员：null 一律显示未知，不伪装成 0 / 通过 / 无租约。 */
export function shiftReportItemView(item: ShiftReportItem): ShiftReportItemView {
  const rounds = item.rounds;
  const deviations =
    item.deviations === null
      ? '未知'
      : `${item.deviations.total}（阻塞 ${item.deviations.blocking} · 未确认 ${item.deviations.unacknowledged}）`;
  const acceptance =
    item.acceptance === null
      ? '未知'
      : item.acceptance.accepted
        ? '可完成'
        : `未通过（未满足必要 ${item.acceptance.unmetRequired.length}）`;
  return {
    itemId: item.itemId,
    itemName: item.itemName,
    nameText: item.itemName ?? '未知（事项不可读或已删除）',
    status: item.status,
    statusText: item.status === null ? '未知' : shiftCodeLabel(STATUS_LABEL, item.status),
    claimed: item.sources.claimed,
    roundsOpened: item.sources.roundsOpened,
    sourcesText: `认领 ${item.sources.claimed} / 开回合 ${item.sources.roundsOpened}`,
    rounds: item.rounds,
    roundsText: `开 ${rounds.opened} · 关 ${rounds.closed} · 仍开 ${rounds.open} · 窗口事实 ${rounds.facts}`,
    roundEntries: rounds.entries.map((entry) => ({
      roundId: entry.roundId,
      stateText: entry.open ? '仍开放' : '已关闭',
      revisionText:
        entry.closedRevision === null
          ? `开启于 revision ${entry.openedRevision}`
          : `revision ${entry.openedRevision} → ${entry.closedRevision}`,
      facts: entry.facts,
    })),
    pending: item.pending,
    pendingText: item.pending === null ? '未知' : String(item.pending),
    deviations: item.deviations,
    deviationsText: deviations,
    acceptance: item.acceptance,
    acceptanceText: acceptance,
    lease: item.lease,
    leaseText:
      item.lease === null
        ? '无有效租约'
        : `${item.lease.leaseId} · ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt}`,
    findings: item.findings,
    inquiries: item.inquiries,
    proposalsAfter: item.proposalsAfter,
  };
}

export interface ShiftPendingView {
  itemId: string;
  source: ShiftReportPendingEntry['source'];
  sourceLabel: string;
  id: string;
  entityId: string;
  question: string;
}

export function shiftPendingView(entry: ShiftReportPendingEntry): ShiftPendingView {
  return {
    itemId: entry.itemId,
    source: entry.source,
    sourceLabel: shiftCodeLabel(SHIFT_PENDING_SOURCE_LABEL, entry.source),
    id: entry.id,
    entityId: entry.entityId,
    question: entry.question,
  };
}

export interface ShiftDeviationView {
  itemId: string;
  code: string;
  severity: string;
  severityLabel: string;
  entityId: string;
  message: string;
  closeHint: string;
}

export function shiftDeviationView(entry: ShiftReport['deviations']['entries'][number]): ShiftDeviationView {
  return {
    itemId: entry.itemId,
    code: entry.code,
    severity: entry.severity,
    severityLabel: shiftCodeLabel(SHIFT_DEVIATION_SEVERITY_LABEL, entry.severity),
    entityId: entry.entityId,
    message: entry.message,
    closeHint: entry.closeHint,
  };
}

export interface ShiftFindingView {
  itemId: string;
  findingId: string;
  criterionId: string;
  findingStatus: ShiftReportFindingEntry['findingStatus'];
  note: string;
}

export function shiftFindingView(entry: ShiftReportFindingEntry): ShiftFindingView {
  return {
    itemId: entry.itemId,
    findingId: entry.findingId,
    criterionId: entry.criterionId,
    findingStatus: entry.findingStatus,
    note: entry.note,
  };
}

export interface ShiftInquiryView {
  inquiryId: string;
  scope: ShiftReportInquiryEntry['scope'];
  scopeLabel: string;
  scopeIdText: string;
  question: string;
  blockingText: string;
}

export function shiftInquiryView(entry: ShiftReportInquiryEntry): ShiftInquiryView {
  return {
    inquiryId: entry.inquiryId,
    scope: entry.scope,
    scopeLabel: shiftCodeLabel(SHIFT_INQUIRY_SCOPE_LABEL, entry.scope),
    scopeIdText: entry.scopeId ?? '未知（没有范围 id）',
    question: entry.question,
    blockingText: entry.blocking ? 'blocking' : '非 blocking',
  };
}

export interface ShiftLeaseView {
  itemId: string;
  leaseId: string;
  holder: string;
  holderType: ShiftReportLeaseEntry['holderType'];
  session: string;
  expiresAt: string;
  text: string;
}

export function shiftLeaseView(entry: ShiftReportLeaseEntry): ShiftLeaseView {
  return {
    itemId: entry.itemId,
    leaseId: entry.leaseId,
    holder: entry.holder,
    holderType: entry.holderType,
    session: entry.session,
    expiresAt: entry.expiresAt,
    text: `${entry.leaseId} · ${entry.holder}（${entry.holderType}） · 会话 ${entry.session} · 到期 ${entry.expiresAt}`,
  };
}

export interface ShiftAfterView {
  proposalId: string;
  planId: string;
  status: ShiftReportProposalAfter['status'];
  baselineRevision: number;
  projectRevision: number;
  appliedRevision: number | null;
  appliedRevisionText: string;
}

export function shiftAfterView(entry: ShiftReportProposalAfter): ShiftAfterView {
  return {
    proposalId: entry.proposalId,
    planId: entry.planId,
    status: entry.status,
    baselineRevision: entry.baselineRevision,
    projectRevision: entry.projectRevision,
    appliedRevision: entry.appliedRevision,
    appliedRevisionText:
      entry.appliedRevision === null ? '未应用' : `已应用 revision ${entry.appliedRevision}`,
  };
}

export interface ShiftCloseoutView {
  code: ShiftReportCloseout['code'];
  codeLabel: string;
  message: string;
  itemIds: string[];
  commands: string[];
  commandNote: typeof SHIFT_CLOSEOUT_NOTE;
}

export function shiftCloseoutView(entry: ShiftReportCloseout): ShiftCloseoutView {
  return {
    code: entry.code,
    codeLabel: shiftCodeLabel(SHIFT_CLOSEOUT_CODE_LABEL, entry.code),
    message: entry.message,
    itemIds: [...entry.itemIds],
    commands: [...entry.commands],
    commandNote: SHIFT_CLOSEOUT_NOTE,
  };
}

export interface ShiftProposalView {
  proposalId: string;
  planId: string;
  status: ShiftReportProposal['status'];
  baselineRevision: number;
  projectRevision: number;
  appliedRevision: number | null;
  reason: string;
  intent: string;
  commandCount: number;
  text: string;
}

export function shiftProposalView(proposal: ShiftReportProposal): ShiftProposalView {
  const applied = proposal.appliedRevision === null ? '未应用' : String(proposal.appliedRevision);
  return {
    proposalId: proposal.proposalId,
    planId: proposal.planId,
    status: proposal.status,
    baselineRevision: proposal.baselineRevision,
    projectRevision: proposal.projectRevision,
    appliedRevision: proposal.appliedRevision,
    reason: proposal.reason,
    intent: proposal.intent ?? '未知（未记录意图）',
    commandCount: proposal.commandCount,
    text:
      `${proposal.proposalId} · ${proposal.status} · 基线 ${proposal.baselineRevision}` +
      ` · 提出于 ${proposal.projectRevision} · 应用：${applied} · 命令 ${proposal.commandCount}`,
  };
}

export function shiftReportCountsSummary(counts: ShiftReportCounts): string {
  return (
    `成员 ${counts.items} · 已认领 ${counts.claimed}` +
    ` · 回合 开 ${counts.roundsOpened} / 关 ${counts.roundsClosed} / 仍开 ${counts.roundsOpen}` +
    ` · 未决 ${counts.pending}` +
    ` · 偏差 ${counts.deviations}（阻塞 ${counts.deviationsBlocking} · 未确认 ${counts.deviationsUnacknowledged}）` +
    ` · 验收通过 ${counts.accepted} · 发现 ${counts.findings}` +
    ` · 问询 ${counts.inquiries}（blocking ${counts.inquiriesBlocking}）` +
    ` · 租约 ${counts.leases} · 后续提案 ${counts.proposalsAfter}` +
    ` · closeout ${counts.closeout}`
  );
}

export interface ShiftReportEmptyState {
  kind: ShiftReportStatus;
  title: string;
  detail: string;
}

/** 回执空态：empty / not_started 都显式说明，不伪造成员。 */
export function shiftReportEmptyState(report: ShiftReport): ShiftReportEmptyState | null {
  if (report.status === 'applied') return null;
  return {
    kind: report.status,
    title: shiftCodeLabel(SHIFT_REPORT_STATUS_LABEL, report.status),
    detail: report.note ?? '没有可展示的班次报告内容；原因未知。',
  };
}

export interface ShiftReportView {
  schemaVersion: ShiftReport['schemaVersion'];
  projectId: string;
  revision: number;
  generatedAt: string;
  now: string;
  status: ShiftReportStatus;
  statusLabel: string;
  boundaryStatement: string;
  readOnlyNote: typeof SHIFT_READ_ONLY_NOTE;
  versionText: string;
  wave: number | null;
  waveText: string;
  shiftId: string | null;
  shiftIdText: string;
  appliedRevision: number | null;
  appliedRevisionText: string;
  note: string | null;
  proposal: ShiftProposalView | null;
  counts: ShiftReportCounts;
  countsSummary: string;
  items: ParallelSectionView<ShiftReportItemView>;
  pending: ParallelSectionView<ShiftPendingView>;
  deviations: ParallelSectionView<ShiftDeviationView>;
  findings: ParallelSectionView<ShiftFindingView>;
  inquiries: ParallelSectionView<ShiftInquiryView>;
  leases: ParallelSectionView<ShiftLeaseView>;
  after: ParallelSectionView<ShiftAfterView>;
  closeout: ParallelSectionView<ShiftCloseoutView>;
  truncations: ShiftTruncationView[];
  empty: ShiftReportEmptyState | null;
}

/** 已构建的班次回执：只映射分节与文案，不重算成员、门禁或 closeout。 */
export function shiftReportView(report: ShiftReport): ShiftReportView {
  const sections: Array<[string, string, WorkParallelSection<unknown>]> = [
    ['items', '成员', report.items],
    ['pending', '未决问题', report.pending],
    ['deviations', '未确认契约偏差', report.deviations],
    ['findings', '开放发现', report.findings],
    ['inquiries', '开放问询', report.inquiries],
    ['leases', '有效租约', report.leases],
    ['after', '班次之后的提案', report.after],
    ['closeout', 'closeout', report.closeout],
  ];
  return {
    schemaVersion: report.schemaVersion,
    projectId: report.projectId,
    revision: report.revision,
    generatedAt: report.generatedAt,
    now: report.now,
    status: report.status,
    statusLabel: shiftCodeLabel(SHIFT_REPORT_STATUS_LABEL, report.status),
    boundaryStatement: report.boundary.statement,
    readOnlyNote: SHIFT_READ_ONLY_NOTE,
    versionText:
      report.version === null ? '无版本' : `${report.version.name}（${report.version.id}）`,
    wave: report.wave,
    waveText: report.wave === null ? '未知（没有波次）' : `第 ${report.wave} 波`,
    shiftId: report.shiftId,
    shiftIdText: report.shiftId ?? '无（尚未有班次提案）',
    appliedRevision: report.appliedRevision,
    appliedRevisionText:
      report.appliedRevision === null ? '未应用' : `已应用 revision ${report.appliedRevision}`,
    note: report.note,
    proposal: report.proposal === null ? null : shiftProposalView(report.proposal),
    counts: report.counts,
    countsSummary: shiftReportCountsSummary(report.counts),
    items: parallelSectionView('成员', report.items, shiftReportItemView),
    pending: parallelSectionView('未决问题', report.pending, shiftPendingView),
    deviations: parallelSectionView('未确认契约偏差', report.deviations, shiftDeviationView),
    findings: parallelSectionView('开放发现', report.findings, shiftFindingView),
    inquiries: parallelSectionView('开放问询', report.inquiries, shiftInquiryView),
    leases: parallelSectionView('有效租约', report.leases, shiftLeaseView),
    after: parallelSectionView('班次之后的提案', report.after, shiftAfterView),
    closeout: parallelSectionView('closeout（只提示可逆命令）', report.closeout, shiftCloseoutView),
    truncations: sections
      .filter(([, , section]) => section.truncated)
      .map(([key, label, section]) => ({
        key,
        label,
        text: `${label}：只显示 ${section.entries.length}/${section.total}（limit ${report.limit}，已截断）`,
      })),
    empty: shiftReportEmptyState(report),
  };
}

// ---------------------------------------------------------------------------
// 唯一入口
// ---------------------------------------------------------------------------

export interface ShiftViewOptions {
  /** 必填：投影生成时间；页面注入 state.project.updatedAt，不读浏览器时钟。 */
  generatedAt: string;
  /** 指定波次；缺省由 core 选第一个可开工波次。 */
  wave?: number;
  /** 每节条目上限；缺省用 core 默认。 */
  limit?: number;
}

export interface ShiftView {
  plan: ShiftPlanView;
  report: ShiftReportView;
}

/**
 * 版本班次视图的唯一入口：只调用 core 的 buildShiftPlan / buildShiftReport，再格式化。
 *
 * 页面不在这里实现任何波次、冲突、门禁或 closeout 规则；同一投影同时服务 CLI 与 Web。
 * 回执跟随建议选中的波次：没有可开工波次时由 core 显式返回 empty。
 */
export function shiftView(
  state: ProjectState,
  versionRef: string,
  options: ShiftViewOptions,
): ShiftView {
  const plan = buildShiftPlan(state, versionRef, {
    generatedAt: options.generatedAt,
    ...(options.wave === undefined ? {} : { wave: options.wave }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
  const report = buildShiftReport(state, {
    version: versionRef,
    generatedAt: options.generatedAt,
    ...(plan.wave === null ? {} : { wave: plan.wave }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
  return { plan: shiftPlanView(plan), report: shiftReportView(report) };
}
