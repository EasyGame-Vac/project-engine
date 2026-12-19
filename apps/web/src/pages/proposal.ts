import {
  DomainError,
  delegationGrantCommandsOf,
  evaluateDelegation,
  normalizeDelegationPolicyInput,
  projectChanges,
  projectProposals,
  projectReviews,
  simulatePlan,
  type Command,
  type CommandContext,
  type CriterionStatus,
  type DelegationApprovalBudget,
  type DelegationGrantCode,
  type DelegationPolicyRecord,
  type PlanDiff,
  type PlanFailure,
  type ProjectState,
  type ProposalRecord,
  type ProposalResolutionDecision,
  type ReviewFindingKind,
  type ReviewFindingStatus,
  type ReviewVerdict,
} from '@project-engine/core';
import { proposalActionCommand, proposalActionError, proposalDetailView } from './Inbox';
import {
  REVIEW_FINDING_STATUS_LABEL,
  reviewFindingKindLabel,
  reviewVerdictLabel,
} from './review';

/**
 * 预审提案的裁决面纯函数。
 *
 * 边界：
 * - 只消费 core 的提案 / 审查 / 发现 / 改动投影与 simulatePlan 预演，不复制领域规则；
 * - 不直接改 state：接受 / 驳回只构造既有命令（resolve_proposal 与带 plan 元信息的批量应用），
 *   合法性、基线冲突与验收门禁全部由服务端命令层判断；
 * - 页面只负责输入与提交状态，这里保持可单测。
 */

type ProposalReviewCommand = Extract<Command, { type: 'record_review' }>;

/** 提案内嵌的审查命令；其它命令原样留在提案里，不在这里解释。 */
export function proposalReviewCommands(proposal: ProposalRecord): ProposalReviewCommand[] {
  return proposal.commands.filter(
    (command): command is ProposalReviewCommand => command.type === 'record_review',
  );
}

/**
 * 事项页的待处理预审提案：
 * - 只保留未终结状态：proposed（待批）与 approved（已批准待应用）；
 * - 只保留内嵌 record_review 指向该事项的提案；
 * - 顺序沿用 projectProposals（revision 倒序），页面不重排。
 */
export function itemPreReviewProposals(
  state: ProjectState,
  itemId: string,
): ProposalRecord[] {
  return projectProposals(state).filter(
    (proposal) =>
      (proposal.status === 'proposed' || proposal.status === 'approved') &&
      proposalReviewCommands(proposal).some((command) => command.itemId === itemId),
  );
}

// ---------------------------------------------------------------------------
// 预审裁决与发现：只读视图，引用对当前事实解析
// ---------------------------------------------------------------------------

export interface ProposalReviewFindingView {
  criterionId: string;
  /** 当前事实里的条件描述；条件已不存在为 null（不伪造）。 */
  description: string | null;
  /** 当前事实里条件是否仍存在。 */
  criterionExists: boolean;
  /** 当前条件状态；条件不存在为 null。 */
  currentStatus: CriterionStatus | null;
  status: ReviewFindingStatus;
  statusLabel: string;
  kind: ReviewFindingKind;
  kindLabel: string;
  note: string;
  evidenceId: string | null;
  /** 证据引用在当前事实里是否可解析；没有引用为 null。 */
  evidenceKnown: boolean | null;
  changeId: string | null;
  /** 改动引用在当前事实里是否可解析；没有引用为 null。 */
  changeKnown: boolean | null;
}

export interface ProposalReviewView {
  itemId: string;
  verdict: ReviewVerdict;
  verdictLabel: string;
  reason: string;
  findings: ProposalReviewFindingView[];
}

/**
 * 提案里的每条 record_review 转成只读视图。
 *
 * 条件描述 / 状态与证据、改动引用一律对当前事实解析；悬空引用显式标为未知，
 * 不猜测内容，也不把「现在不存在」当成提案当时的结论。
 */
export function proposalReviewViews(
  state: ProjectState,
  proposal: ProposalRecord,
): ProposalReviewView[] {
  const changes = new Map(
    projectChanges(state).map((change) => [change.changeId, change] as const),
  );
  return proposalReviewCommands(proposal).map((command) => {
    const item = state.items[command.itemId];
    const criteria = new Map(
      (item?.criteria ?? []).map((criterion) => [criterion.id, criterion] as const),
    );
    const evidence = new Set((item?.evidence ?? []).map((entry) => entry.id));
    return {
      itemId: command.itemId,
      verdict: command.verdict,
      verdictLabel: reviewVerdictLabel(command.verdict),
      reason: command.reason,
      findings: (command.findings ?? []).map((finding) => {
        const criterion = criteria.get(finding.criterionId);
        const kind = finding.kind ?? 'other';
        return {
          criterionId: finding.criterionId,
          description: criterion?.description ?? null,
          criterionExists: criterion !== undefined,
          currentStatus: criterion?.status ?? null,
          status: finding.status,
          statusLabel: REVIEW_FINDING_STATUS_LABEL[finding.status],
          kind,
          kindLabel: reviewFindingKindLabel(kind),
          note: finding.note,
          evidenceId: finding.evidenceId ?? null,
          evidenceKnown:
            finding.evidenceId === undefined ? null : evidence.has(finding.evidenceId),
          changeId: finding.changeId ?? null,
          changeKnown:
            finding.changeId === undefined ? null : changes.has(finding.changeId),
        };
      }),
    };
  });
}

// ---------------------------------------------------------------------------
// 与当前事实的差异：复用 simulatePlan 预演，不重算规则
// ---------------------------------------------------------------------------

export interface ProposalApplyPreviewOk {
  kind: 'ok';
  /** 可执行的命令条数。 */
  steps: number;
  diff: PlanDiff;
  /** 与提案记录时的 diff 摘要是否一致；不一致说明当前事实已偏离提案。 */
  diffMatchesRecorded: boolean;
}

export interface ProposalApplyPreviewFailed {
  kind: 'failed';
  failure: PlanFailure;
}

export interface ProposalApplyPreviewError {
  kind: 'error';
  code: string;
  message: string;
}

export type ProposalApplyPreviewResult =
  | ProposalApplyPreviewOk
  | ProposalApplyPreviewFailed
  | ProposalApplyPreviewError;

/**
 * 按当前事实预演提案命令（只读）。
 *
 * 复用 core 的 simulatePlan：与真正应用同一套校验与事件生成，
 * 但绝不落库。失败只归因到第一条命令；非领域异常继续抛出，不掩盖实现缺陷。
 */
export function previewProposalApply(
  state: ProjectState,
  proposal: ProposalRecord,
  context: CommandContext,
): ProposalApplyPreviewResult {
  const planContext: CommandContext = {
    ...context,
    plan: { id: proposal.planId, reason: proposal.reason },
  };
  try {
    const simulation = simulatePlan(state, proposal.commands, planContext);
    if (!simulation.ok) {
      return { kind: 'failed', failure: simulation.failure! };
    }
    return {
      kind: 'ok',
      steps: simulation.steps.length,
      diff: simulation.diff,
      diffMatchesRecorded:
        simulation.diff.summary.added === proposal.diff.added &&
        simulation.diff.summary.updated === proposal.diff.updated &&
        simulation.diff.summary.removed === proposal.diff.removed,
    };
  } catch (error) {
    if (error instanceof DomainError) {
      return { kind: 'error', code: error.code, message: error.message };
    }
    throw error;
  }
}

export interface ProposalCurrentFacts {
  currentRevision: number;
  recordedRevision: number;
  baselineRevision: number;
  /** 当前 revision 相对提案记录 revision 的前进量（不小于 0）。 */
  revisionDrift: number;
  /** 待批且记录 revision 不是当前 revision：与 core 批准门禁同一展示口径。 */
  baselineExpired: boolean;
  preview: ProposalApplyPreviewResult;
}

/** 一次算齐「提案当时」与「当前事实」的对比材料；只读。 */
export function proposalCurrentFacts(
  state: ProjectState,
  proposal: ProposalRecord,
  context: CommandContext,
): ProposalCurrentFacts {
  return {
    currentRevision: state.project.revision,
    recordedRevision: proposal.projectRevision,
    baselineRevision: proposal.baselineRevision,
    revisionDrift: Math.max(0, state.project.revision - proposal.projectRevision),
    baselineExpired: proposalDetailView(proposal, state.project.revision).baselineExpired,
    preview: previewProposalApply(state, proposal, context),
  };
}

// ---------------------------------------------------------------------------
// 裁决命令：只构造既有命令，不执行、不改 state
// ---------------------------------------------------------------------------

/** 应用提案的批量请求：与 CLI `plan apply` 同形，带 plan 元信息让应用事实落回同一 planId。 */
export interface ProposalApplyRequest {
  commands: Command[];
  expectedRevision: number;
  planId: string;
  reason: string;
}

/**
 * 构造应用请求。
 *
 * 命令必须是提案自己的命令（不追加、不改写），planId / reason 也必须来自提案：
 * 应用事实由既有 plan 元信息投影，重复应用由命令层拒绝。
 */
export function proposalApplyRequest(
  proposal: Pick<ProposalRecord, 'commands' | 'planId' | 'reason'>,
  expectedRevision: number,
): ProposalApplyRequest {
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error(`expectedRevision 必须是非负整数：${expectedRevision}`);
  }
  if (proposal.commands.length === 0) {
    throw new Error('提案没有可应用的命令');
  }
  return {
    commands: [...proposal.commands],
    expectedRevision,
    planId: proposal.planId,
    reason: proposal.reason,
  };
}

/**
 * 构造裁决命令：先复用判断台的本地校验（与命令层同口径），再复用命令构造。
 * 空理由的驳回在这里就被拒绝；服务端仍会再校验一次。
 */
export function proposalResolutionCommand(
  proposalId: string,
  decision: ProposalResolutionDecision,
  reason: string,
): Command {
  const invalid = proposalActionError(decision, reason);
  if (invalid !== null) throw new Error(invalid);
  return proposalActionCommand(proposalId, decision, reason);
}

// ---------------------------------------------------------------------------
// 接受编排：未批准先批准，再应用；全部走既有命令
// ---------------------------------------------------------------------------

/** 批量命令请求的最小形状；Web 客户端可携带 planId / reason。 */
export interface ProposalBatchRequest {
  commands: Command[];
  expectedRevision: number;
  planId?: string;
  reason?: string;
}

/** 只声明接受流程需要的结果字段，便于测试注入。 */
export interface ProposalBatchClient {
  commandBatch(body: ProposalBatchRequest): Promise<{ startRevision: number; revision: number }>;
}

export interface ProposalAcceptResult {
  /** 批准步骤；提案已批准时为 null。 */
  approval: { startRevision: number; revision: number } | null;
  /** 应用步骤（既有 plan apply）。 */
  applied: { startRevision: number; revision: number };
}

/**
 * 接受提案 = （未批准时）既有 plan approve + 既有 plan apply。
 *
 * 批准与应用分开提交：先写 plan.approved，再用批准后的最新 revision 应用提案命令。
 * 这里只编排既有命令；基线过期、命令失败等错误原样抛给页面展示，不自行放行。
 */
export async function acceptProposal(
  client: ProposalBatchClient,
  proposal: ProposalRecord,
  expectedRevision: number,
): Promise<ProposalAcceptResult> {
  if (proposal.status !== 'proposed' && proposal.status !== 'approved') {
    throw new Error(`提案状态不可接受：${proposal.status}（${proposal.proposalId}）`);
  }
  let revision = expectedRevision;
  let approval: ProposalAcceptResult['approval'] = null;
  if (proposal.status === 'proposed') {
    const approved = await client.commandBatch({
      commands: [proposalActionCommand(proposal.proposalId, 'approve', '')],
      expectedRevision: revision,
    });
    approval = { startRevision: approved.startRevision, revision: approved.revision };
    revision = approved.revision;
  }
  const applied = await client.commandBatch(proposalApplyRequest(proposal, revision));
  return {
    approval,
    applied: { startRevision: applied.startRevision, revision: applied.revision },
  };
}

// ---------------------------------------------------------------------------
// 应用结果：从应用后的状态读回生成的审查与发现
// ---------------------------------------------------------------------------

export interface AppliedReviewFindingView {
  criterionId: string;
  description: string | null;
  status: ReviewFindingStatus;
  statusLabel: string;
  kind: ReviewFindingKind;
  kindLabel: string;
  note: string;
}

export interface AppliedReviewView {
  reviewId: string | null;
  verdict: ReviewVerdict | null;
  verdictLabel: string;
  reason: string | null;
  projectRevision: number;
  recordedAt: string;
  findings: AppliedReviewFindingView[];
}

/**
 * 应用后新产生的审查结论（projectRevision 严格大于 sinceRevisionExclusive）。
 *
 * 直接读 core 的 review/v1 投影：页面不解析批量结果、不自行拼发现，
 * 条件描述对当前事项解析，悬空条件显式未知。
 */
export function reviewsAppliedSince(
  state: ProjectState,
  itemId: string,
  sinceRevisionExclusive: number,
): AppliedReviewView[] {
  const descriptionOf = new Map(
    (state.items[itemId]?.criteria ?? []).map(
      (criterion) => [criterion.id, criterion.description] as const,
    ),
  );
  return projectReviews(state)
    .filter(
      (review) =>
        review.itemId === itemId && review.projectRevision > sinceRevisionExclusive,
    )
    .map((review) => ({
      reviewId: review.reviewId,
      verdict: review.verdict,
      verdictLabel: reviewVerdictLabel(review.verdict),
      reason: review.reason,
      projectRevision: review.projectRevision,
      recordedAt: review.recordedAt,
      findings: review.findings.map((finding) => {
        const kind = finding.kind ?? 'other';
        return {
          criterionId: finding.criterionId,
          description: descriptionOf.get(finding.criterionId) ?? null,
          status: finding.status,
          statusLabel: REVIEW_FINDING_STATUS_LABEL[finding.status],
          kind,
          kindLabel: reviewFindingKindLabel(kind),
          note: finding.note,
        };
      }),
    }));
}

// ---------------------------------------------------------------------------
// 授权与代批：只读展示、徽标与既有命令构造
// ---------------------------------------------------------------------------

/**
 * 固定授权码的人读名称；键与 core 的固定集合一致，
 * 将来新增授权码时类型检查会强制在这里补齐。
 */
export const DELEGATION_GRANT_LABEL: Record<DelegationGrantCode, string> = {
  delegate_memory: '记忆整理',
  delegate_inquiry: '问询',
  delegate_capture: '收工捕获',
};

export function delegationGrantLabel(code: DelegationGrantCode): string {
  return DELEGATION_GRANT_LABEL[code];
}

/** 某个授权码覆盖的命令类型（展示用）；白名单仍只有 core 一份。 */
export function delegationGrantTypeText(code: DelegationGrantCode): string {
  return delegationGrantCommandsOf(code).join('、');
}

/**
 * 授权码摘要：空数组表示撤销，显式写「无授权（撤销）」，
 * 不显示成「0 条」这种会被误读为仍有策略的计数。
 */
export function delegationGrantText(codes: readonly DelegationGrantCode[]): string {
  return codes.length === 0
    ? '无授权（撤销）'
    : codes.map((code) => delegationGrantLabel(code)).join('、');
}

/** 批准预算摘要：没有策略时显式「无策略」，不伪造 0/0。 */
export function delegationBudgetText(
  budget: Pick<DelegationApprovalBudget, 'used' | 'max' | 'remaining' | 'exhausted'> | null,
): string {
  if (budget === null) return '（无策略）';
  return `${budget.used}/${budget.max}（剩余 ${budget.remaining}${
    budget.exhausted ? '，已用尽' : ''
  }）`;
}

export interface ProposalDelegationBadge {
  /** delegated：已有裁决来源；delegatable：当前策略会代批这份待批提案。 */
  kind: 'delegated' | 'delegatable';
  label: string;
  policyId: string;
  grantCodes: DelegationGrantCode[];
  grantText: string;
  title: string;
}

/**
 * 提案的「代批」来源徽标。
 *
 * - 已有裁决时只展示事实：delegatedBy（人工批准或旧事件为 null，不伪造）；
 * - 待批提案只在当前策略确实可代批时提示「可代批」，撤销后自然消失；
 * - 评估失败不阻断列表：徽标只是提示，不改变提案本身。
 */
export function proposalDelegationBadge(
  state: ProjectState,
  proposal: ProposalRecord,
): ProposalDelegationBadge | null {
  const source = proposal.resolution?.delegatedBy ?? null;
  if (source !== null) {
    const grantCodes = [...source.grantCodes];
    const grantText = delegationGrantText(grantCodes);
    return {
      kind: 'delegated',
      label: '代批',
      policyId: source.policyId,
      grantCodes,
      grantText,
      title: `代批来源：策略 ${source.policyId}（${grantText}）`,
    };
  }
  if (proposal.status !== 'proposed') return null;
  try {
    const evaluation = evaluateDelegation(state, proposal);
    if (!evaluation.canDelegate || evaluation.policy === null) return null;
    const grantCodes = [...evaluation.grants];
    const grantText = delegationGrantText(grantCodes);
    return {
      kind: 'delegatable',
      label: '可代批',
      policyId: evaluation.policy.policyId,
      grantCodes,
      grantText,
      title: `当前策略可代批：策略 ${evaluation.policy.policyId}（${grantText}）`,
    };
  } catch {
    return null;
  }
}

export interface DelegationPolicyForm {
  grants: readonly DelegationGrantCode[];
  /** 保留输入原文：范围与整数校验仍走 core 的同一归一。 */
  maxCommands: string;
  maxApprovals: string;
  reason: string;
}

export interface DelegationPolicyFormValue {
  grants: DelegationGrantCode[];
  maxCommands: number;
  maxApprovals: number;
  reason: string;
}

export type DelegationPolicyFormResult =
  | { ok: true; value: DelegationPolicyFormValue }
  | { ok: false; message: string };

function budgetInteger(raw: string, field: string): number {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`${field} 必须是整数：${text.length === 0 ? '（未填写）' : text}`);
  }
  return Number(text);
}

export type DelegationPreviewFormResult =
  | { ok: true; value: Pick<DelegationPolicyFormValue, 'grants' | 'maxCommands' | 'maxApprovals'> }
  | { ok: false; message: string };

/**
 * 影响预览只需要授权码与预算：原因不参与预览，也不在这里假装校验。
 * 仍复用 core 的同一归一，非法预算在本地就失败、不发请求。
 */
export function normalizeDelegationPreviewForm(form: {
  grants: readonly DelegationGrantCode[];
  maxCommands: string;
  maxApprovals: string;
}): DelegationPreviewFormResult {
  try {
    const normalized = normalizeDelegationPolicyInput({
      grants: [...form.grants],
      maxCommands: budgetInteger(form.maxCommands, 'maxCommands'),
      maxApprovals: budgetInteger(form.maxApprovals, 'maxApprovals'),
      reason: '预览',
    });
    return {
      ok: true,
      value: {
        grants: normalized.grants,
        maxCommands: normalized.maxCommands,
        maxApprovals: normalized.maxApprovals,
      },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** 表单 → 归一值：授权码、预算范围与原因长度全部复用 core，本地失败就不发请求。 */
export function normalizeDelegationPolicyForm(
  form: DelegationPolicyForm,
): DelegationPolicyFormResult {
  const preview = normalizeDelegationPreviewForm(form);
  if (!preview.ok) return preview;
  try {
    const normalized = normalizeDelegationPolicyInput({
      ...preview.value,
      reason: form.reason,
    });
    return { ok: true, value: normalized };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** 记录授权：唯一写入仍是既有的 record_delegation_policy。 */
export function delegationPolicyCommand(value: DelegationPolicyFormValue): Command {
  return {
    type: 'record_delegation_policy',
    grants: [...value.grants],
    maxCommands: value.maxCommands,
    maxApprovals: value.maxApprovals,
    reason: value.reason,
  };
}

/**
 * 撤销授权：记录空授权（最新一条策略完全替换旧策略）。
 * 撤销后预算不再生效，预算字段沿用当前策略（没有时 1/1）只为满足事件固定形状；
 * 原因仍然必填。
 */
export function revokeDelegationPolicyForm(
  reason: string,
  current: Pick<DelegationPolicyRecord, 'maxCommands' | 'maxApprovals'> | null = null,
): DelegationPolicyFormResult {
  return normalizeDelegationPolicyForm({
    grants: [],
    maxCommands: String(current?.maxCommands ?? 1),
    maxApprovals: String(current?.maxApprovals ?? 1),
    reason,
  });
}
