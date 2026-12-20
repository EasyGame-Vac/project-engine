import {
  DomainError,
  ROUND_INTENT_MAX_LENGTH,
  ROUND_REASON_MAX_LENGTH,
  ROUND_SUMMARY_MAX_LENGTH,
  buildRound,
  parseWorkSubmission,
  roundFinishProposalCommand,
  roundStart,
  summarizeRounds,
  type BuildRoundFinishProposalResult,
  type Command,
  type CommandContext,
  type ErrorCode,
  type ProjectState,
  type RoundAssignmentSection,
  type RoundContractSection,
  type RoundFactCount,
  type RoundFactEventType,
  type RoundProjection,
  type RoundRecord,
  type RoundSection,
  type RoundWindow,
  type WorkContractStatus,
  type WorkOpenQuestion,
  type WorkReconcileDeviation,
  type WorkSubmission,
  type WorkVerdictId,
} from '@project-engine/core';

/**
 * 推进回合的展示与表单纯函数。
 *
 * 回合、窗口与事实计数全部来自 core 的 round/v1 投影：
 * 这里只做标签、排序后的摘要与命令构造，不在浏览器重算回合规则或门禁。
 * 表单校验与命令层同口径（去空白后必填且不超上限），最终仍由服务端把关。
 */

export const ROUND_FACT_LABEL: Record<RoundFactEventType, string> = {
  'progress_record.added': '推进记录',
  'evidence.submitted': '证据',
  'criterion.checked': '条件检查',
  'challenge.recorded': '反证',
  'verification.recorded': '验证',
  'review.recorded': '审查',
};

export interface RoundFactView {
  type: RoundFactEventType;
  label: string;
  count: number;
}

/** 逐条标注事实；保留 core 的固定顺序与零计数，不增删条目。 */
export function roundFactViews(facts: readonly RoundFactCount[]): RoundFactView[] {
  return facts.map((fact) => ({
    type: fact.type,
    label: ROUND_FACT_LABEL[fact.type],
    count: fact.count,
  }));
}

export interface RoundWindowView {
  /** 窗口 revision 区间：`r3 → r7`。 */
  rangeText: string;
  /** 窗口是否已随 close 固定。 */
  stateText: string;
  /** core 固定顺序，零计数也保留。 */
  facts: RoundFactView[];
  /** 只保留有计数的条目，供紧凑展示。 */
  activeFacts: RoundFactView[];
  total: number;
}

/** 窗口只做文案：区间、是否关闭与事实计数都直接读 core 已算好的字段。 */
export function roundWindowView(window: RoundWindow): RoundWindowView {
  const facts = roundFactViews(window.facts);
  return {
    rangeText: `r${window.fromRevision} → r${window.toRevision}`,
    stateText: window.closed ? '已关闭' : `开放（至当前 r${window.toRevision}）`,
    facts,
    activeFacts: facts.filter((fact) => fact.count > 0),
    total: window.total,
  };
}

export interface RoundCloseView {
  summary: string;
  reason: string;
  closedRevision: number;
  closedAt: string;
}

export interface RoundView {
  roundId: string;
  status: 'open' | 'closed';
  statusLabel: string;
  intent: string;
  reason: string;
  openedRevision: number;
  openedAt: string;
  window: RoundWindowView;
  /** 开放回合为 null。 */
  close: RoundCloseView | null;
}

export function roundView(round: RoundRecord): RoundView {
  return {
    roundId: round.roundId,
    status: round.close === null ? 'open' : 'closed',
    statusLabel: round.close === null ? '开放' : '已关闭',
    intent: round.intent,
    reason: round.reason,
    openedRevision: round.openedRevision,
    openedAt: round.openedAt,
    window: roundWindowView(round.window),
    close:
      round.close === null
        ? null
        : {
            summary: round.close.summary,
            reason: round.close.reason,
            closedRevision: round.close.closedRevision,
            closedAt: round.close.closedAt,
          },
  };
}

export interface RoundListView {
  /** 没有任何回合：页面显式空态，而不是伪装成一轮。 */
  empty: boolean;
  /** 当前开放回合；没有时为 null。 */
  open: RoundView | null;
  /** 最近关闭回合（关闭 revision 倒序第一条）；没有时为 null。 */
  latestClosed: RoundView | null;
  closedTotal: number;
}

/**
 * 回合列表摘要：分类与顺序复用 core 的 summarizeRounds（开放按开启 revision 倒序，
 * 关闭按关闭 revision 倒序），再按 roundId 取回原始记录以保留事实计数。
 */
export function roundListView(rounds: readonly RoundRecord[]): RoundListView {
  const digest = summarizeRounds(rounds);
  const records = new Map(rounds.map((round) => [round.roundId, round]));
  const recordOf = (roundId: string): RoundRecord => {
    const record = records.get(roundId);
    if (record === undefined) {
      throw new Error(`回合摘要缺少原始记录：${roundId}`);
    }
    return record;
  };
  const open = digest.open[0];
  const latestClosed = digest.closed[0];
  return {
    empty: rounds.length === 0,
    open: open === undefined ? null : roundView(recordOf(open.roundId)),
    latestClosed:
      latestClosed === undefined ? null : roundView(recordOf(latestClosed.roundId)),
    closedTotal: digest.closed.length,
  };
}

export interface RoundOpenForm {
  intent: string;
  reason: string;
}

export interface RoundCloseForm {
  summary: string;
  reason: string;
}

export const EMPTY_ROUND_OPEN_FORM: RoundOpenForm = { intent: '', reason: '' };
export const EMPTY_ROUND_CLOSE_FORM: RoundCloseForm = { summary: '', reason: '' };

function requiredText(value: string, label: string, limit: number): string | null {
  const text = value.trim();
  if (text.length === 0) return `${label}必填`;
  if (text.length > limit) {
    return `${label}去空白后必须是 1–${limit} 字（当前 ${text.length} 字）`;
  }
  return null;
}

/** 开启表单校验：意图与原因必填且不超上限；返回 null 表示可提交。 */
export function roundOpenFormError(form: RoundOpenForm): string | null {
  return (
    requiredText(form.intent, '意图 intent', ROUND_INTENT_MAX_LENGTH) ??
    requiredText(form.reason, '原因 reason', ROUND_REASON_MAX_LENGTH)
  );
}

/** 关闭表单校验：摘要与原因必填且不超上限；返回 null 表示可提交。 */
export function roundCloseFormError(form: RoundCloseForm): string | null {
  return (
    requiredText(form.summary, '摘要 summary', ROUND_SUMMARY_MAX_LENGTH) ??
    requiredText(form.reason, '原因 reason', ROUND_REASON_MAX_LENGTH)
  );
}

/** 只构造 open_round 命令；表单非法时直接抛错（Fail Fast），命令层仍会再校验。 */
export function openRoundCommand(itemId: string, form: RoundOpenForm): Command {
  const invalid = roundOpenFormError(form);
  if (invalid !== null) throw new Error(invalid);
  return {
    type: 'open_round',
    itemId,
    intent: form.intent.trim(),
    reason: form.reason.trim(),
  };
}

/** 只构造 close_round 命令；表单非法时直接抛错（Fail Fast），命令层仍会再校验。 */
export function closeRoundCommand(itemId: string, form: RoundCloseForm): Command {
  const invalid = roundCloseFormError(form);
  if (invalid !== null) throw new Error(invalid);
  return {
    type: 'close_round',
    itemId,
    summary: form.summary.trim(),
    reason: form.reason.trim(),
  };
}

/** 统一错误文案：领域错误保留 code，其它错误只取 message。 */
export function roundErrorText(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}


// ---------------------------------------------------------------------------
// 回合包视图：round/v1 投影 + 下一步命令
// ---------------------------------------------------------------------------

export interface RoundSectionView<T> {
  entries: T[];
  total: number;
  truncated: boolean;
  /** 截断时的明确文案；未截断为 null。 */
  truncatedText: string | null;
}

function roundSectionView<T>(section: RoundSection<T>): RoundSectionView<T> {
  return {
    entries: [...section.entries],
    total: section.total,
    truncated: section.truncated,
    truncatedText: section.truncated
      ? `仅显示前 ${section.entries.length} 条，共 ${section.total} 条（已截断）`
      : null,
  };
}

export interface RoundContractView {
  status: WorkContractStatus;
  statusText: string;
  hasContract: boolean;
  contractId: string | null;
  revision: number | null;
  recordedAt: string | null;
  intent: string | null;
  stopConditions: string[];
  assumptions: string[];
  blocking: RoundSectionView<WorkReconcileDeviation>;
  ready: boolean;
  readyText: string;
}

/** 契约分节只搬运 round/v1 已算好的字段与切片，不重新判定偏差或门禁。 */
export function roundContractView(contract: RoundContractSection): RoundContractView {
  const hasContract = contract.status !== 'none' && contract.intent !== null;
  return {
    status: contract.status,
    statusText: hasContract ? '已记录' : '未记录',
    hasContract,
    contractId: contract.contractId,
    revision: contract.revision,
    recordedAt: contract.recordedAt,
    intent: contract.intent,
    stopConditions: [...contract.stopConditions],
    assumptions: [...contract.assumptions],
    blocking: roundSectionView(contract.blocking),
    ready: contract.ready,
    readyText: contract.ready ? '无未确认 blocking' : '存在未确认 blocking',
  };
}

export interface RoundAssignmentView {
  verdict: WorkVerdictId;
  verdictReason: string;
  readyToComplete: boolean;
  readyText: string;
  criteria: number;
  gaps: number;
  checks: number;
  submissionOperations: number;
  blockingReasons: RoundSectionView<string>;
  openQuestions: RoundSectionView<WorkOpenQuestion>;
}

/** 作业单摘要只读 round/v1 的 assignment 切片，不重算裁决或可完成性。 */
export function roundAssignmentView(assignment: RoundAssignmentSection): RoundAssignmentView {
  return {
    verdict: assignment.verdict,
    verdictReason: assignment.verdictReason,
    readyToComplete: assignment.readyToComplete,
    readyText: assignment.readyToComplete ? '可完成' : '不可完成',
    criteria: assignment.criteria,
    gaps: assignment.gaps,
    checks: assignment.checks,
    submissionOperations: assignment.submissionOperations,
    blockingReasons: roundSectionView(assignment.blockingReasons),
    openQuestions: roundSectionView(assignment.openQuestions),
  };
}

export interface RoundPackageView {
  schemaVersion: string;
  itemId: string;
  itemName: string;
  revision: number;
  limit: number;
  empty: boolean;
  open: RoundView | null;
  latestClosed: RoundView | null;
  closedTotal: number;
  contract: RoundContractView;
  assignment: RoundAssignmentView;
  /** 固定下一步命令，来自 core round-start/v1；只展示，Web 不执行。 */
  next: string[];
}

/** round/v1 投影 → 页面视图；回合、契约、作业单与下一步全部来自 core。 */
export function roundPackageView(
  projection: RoundProjection,
  next: readonly string[],
): RoundPackageView {
  return {
    schemaVersion: projection.schemaVersion,
    itemId: projection.itemId,
    itemName: projection.itemName,
    revision: projection.revision,
    limit: projection.limit,
    empty: projection.open === null && projection.latestClosed === null,
    open: projection.open === null ? null : roundView(projection.open),
    latestClosed:
      projection.latestClosed === null ? null : roundView(projection.latestClosed),
    closedTotal: projection.closedCount,
    contract: roundContractView(projection.contract),
    assignment: roundAssignmentView(projection.assignment),
    next: [...next],
  };
}

/**
 * 事项回合同步包：buildRound 给回合 / 契约 / 作业单，roundStart 给下一步命令。
 *
 * 无开放回合时 roundStart 必须带非空意图 / 原因，这里只借用它生成固定的下一步提示；
 * 不落库、不改 state，页面也不自行拼命令。
 */
export function buildRoundPackageView(state: ProjectState, itemId: string): RoundPackageView {
  const projection = buildRound(state, itemId, { now: state.project.updatedAt });
  const started = roundStart(
    state,
    projection.open === null
      ? { item: itemId, intent: '意图', reason: '原因' }
      : { item: itemId },
  );
  return roundPackageView(projection, started.next);
}

// ---------------------------------------------------------------------------
// 收口表单解析与提案预览
// ---------------------------------------------------------------------------

export interface RoundFinishForm {
  /** 粘贴的 submission/v1 JSON 文本。 */
  submissionText: string;
  /** 关闭回合的摘要；必填且不超上限。 */
  summary: string;
  /** 关闭原因；可留空，留空时由 core 复用 submission.reason。 */
  reason: string;
}

export const EMPTY_ROUND_FINISH_FORM: RoundFinishForm = {
  submissionText: '',
  summary: '',
  reason: '',
};

/** 收口表单文本校验：摘要必填且不超上限；原因可选但给出时不能超上限。 */
export function roundFinishFormError(form: RoundFinishForm): string | null {
  const summaryError = requiredText(
    form.summary,
    '摘要 summary',
    ROUND_SUMMARY_MAX_LENGTH,
  );
  if (summaryError !== null) return summaryError;
  const reason = form.reason.trim();
  if (reason.length > ROUND_REASON_MAX_LENGTH) {
    return `原因 reason去空白后必须是 1–${ROUND_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }
  return null;
}

export type RoundFinishSubmissionParseResult =
  | { ok: true; submission: WorkSubmission }
  | { ok: false; code: ErrorCode | null; message: string };

/**
 * 收口结果文本 → submission/v1。
 *
 * 只做 JSON 语法解析与 core parseWorkSubmission 结构校验；
 * 基线、槽位与归属由 roundFinishProposalCommand 在预览时统一校验。
 */
export function parseRoundFinishSubmission(
  text: string,
): RoundFinishSubmissionParseResult {
  if (text.trim().length === 0) {
    return {
      ok: false,
      code: null,
      message: '先粘贴 submission/v1 JSON（可复制作业单里的结果模板再填写 operations）。',
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (caught) {
    return {
      ok: false,
      code: null,
      message: `JSON 解析失败：${caught instanceof Error ? caught.message : String(caught)}`,
    };
  }
  try {
    return { ok: true, submission: parseWorkSubmission(value) };
  } catch (caught) {
    if (caught instanceof DomainError) {
      return { ok: false, code: caught.code, message: caught.message };
    }
    return {
      ok: false,
      code: null,
      message: caught instanceof Error ? caught.message : String(caught),
    };
  }
}

export type RoundFinishFormParseResult =
  | {
      ok: true;
      submission: WorkSubmission;
      summary: string;
      reason: string | null;
    }
  | { ok: false; code: ErrorCode | null; message: string };

/** 收口表单整体解析：文本字段先校验，再调用 core 解析 submission/v1。 */
export function parseRoundFinishForm(form: RoundFinishForm): RoundFinishFormParseResult {
  const invalid = roundFinishFormError(form);
  if (invalid !== null) {
    return { ok: false, code: 'INVALID_ARGUMENT', message: invalid };
  }
  const parsed = parseRoundFinishSubmission(form.submissionText);
  if (!parsed.ok) return parsed;
  const reason = form.reason.trim();
  return {
    ok: true,
    submission: parsed.submission,
    summary: form.summary.trim(),
    reason: reason.length === 0 ? null : reason,
  };
}

/** 预演结果 + 当时的 revision，页面据此判断是否还能提交提案。 */
export interface RoundFinishPreview {
  revision: number;
  result: BuildRoundFinishProposalResult;
}

/**
 * 预览收口提案：直接调用 core 的 roundFinishProposalCommand。
 *
 * 只构建一条 record_proposal（内嵌 submission 白名单命令 + close_round），
 * 不写库、不批准、不应用；基线 / 槽位 / 归属与 finding 全部由 core 判定。
 * 表单或领域拒绝直接抛 DomainError，调用方用 roundErrorText 保留固定 code。
 */
export function previewRoundFinishProposal(
  state: ProjectState,
  itemId: string,
  form: RoundFinishForm,
  context?: CommandContext,
): RoundFinishPreview {
  const parsed = parseRoundFinishForm(form);
  if (!parsed.ok) {
    throw new DomainError(parsed.code ?? 'INVALID_ARGUMENT', parsed.message);
  }
  const result = roundFinishProposalCommand(
    state,
    {
      item: itemId,
      submission: parsed.submission,
      summary: parsed.summary,
      ...(parsed.reason === null ? {} : { reason: parsed.reason }),
    },
    context,
  );
  return { revision: state.project.revision, result };
}

/** 兼容短名：预览与预览函数同一实现。 */
export const previewRoundFinish = previewRoundFinishProposal;

/** 确认后唯一可提交的命令：一条 record_proposal；未成案时为空。 */
export function roundFinishProposalCommands(preview: RoundFinishPreview): Command[] {
  return preview.result.ok ? [preview.result.command] : [];
}

export const ROUND_FINISH_COMMAND_PREVIEW_LIMIT = 12;

export interface RoundFinishFindingView {
  code: string;
  severity: 'blocking' | 'warning';
  commandIndex: number | null;
  message: string;
}

export interface RoundFinishPreviewView {
  ok: boolean;
  proposalId: string;
  planId: string;
  roundId: string;
  itemId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  diffText: string | null;
  commandCount: number;
  commandLines: string[];
  commandLinesTruncatedText: string | null;
  findings: RoundFinishFindingView[];
}

/** 预演结果 → 页面视图；字段全部来自 core 返回值，不在视图里重算规则。 */
export function roundFinishPreviewView(
  result: BuildRoundFinishProposalResult,
  limit = ROUND_FINISH_COMMAND_PREVIEW_LIMIT,
): RoundFinishPreviewView {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`命令预览上限必须是正整数：${String(limit)}`);
  }
  const kept = result.commands.slice(0, limit);
  return {
    ok: result.ok,
    proposalId: result.proposalId,
    planId: result.planId,
    roundId: result.roundId,
    itemId: result.itemId,
    baselineRevision: result.baselineRevision,
    blocking: result.blocking,
    warning: result.warning,
    diffText: result.ok
      ? `+${result.diff.added} ~${result.diff.updated} -${result.diff.removed}`
      : null,
    commandCount: result.commands.length,
    commandLines: kept.map((command, index) => `[${index + 1}] ${command.type}`),
    commandLinesTruncatedText:
      result.commands.length > kept.length
        ? `仅预览前 ${kept.length} 条，共 ${result.commands.length} 条（已截断）`
        : null,
    findings: result.findings.map((finding) => ({
      code: finding.code,
      severity: finding.severity,
      commandIndex: finding.commandIndex,
      message: finding.message,
    })),
  };
}
