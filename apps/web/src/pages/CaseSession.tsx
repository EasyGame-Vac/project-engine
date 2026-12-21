import { useEffect, useMemo, useState } from 'react';
import {
  CASE_NARRATIVE_NOTICE,
  DomainError,
  RISK_DISPOSITION_LABELS,
  buildCase,
  buildCaseNarrative,
  caseActionPlan,
  nextCase,
  parseCaseNarrativeText,
  projectDecisions,
  type Case,
  type CaseDecisionSection,
  type CaseDeliverySection,
  type CaseFindingSection,
  type CaseInquirySection,
  type CaseNarrativeRejectedCite,
  type CaseNarrativeReport,
  type CaseOption,
  type CaseOptionKey,
  type CaseProposalSection,
  type CaseRiskSection,
  type CaseRoundSection,
  type CaseTargetKind,
  type Command,
  type FindingResolution,
  type ProjectState,
} from '@project-engine/core';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { PageKey } from '../pages';
import { inquiryAnswerFormError, inquiryAnsweredText, inquiryScopeText } from './inquiry';
import { inboxErrorText, proposalActionError } from './Inbox';
import { findingResolutionFormError, findingResolutionLabel } from './findings';
import { roundCloseFormError } from './round';
import { canWrite, type PageProps } from './shared';

/**
 * 判断会话：一次只处理一个 case/v1 案件。
 *
 * 边界：
 * - 案件由 core 的 nextCase / buildCase 生成，页面不重算严重度、选项或推荐；
 * - 每个按钮只把 core 选项翻译成既有命令；apply 经 commandBatch 携带 plan 元信息，
 *   其余经 onRunCommands 写入；
 * - 打开页面只读，不写库；失败保留当前案件并显示固定 code。
 */

const TARGET_KIND_LABEL: Record<CaseTargetKind, string> = {
  proposal: '提案',
  inquiry: '问询',
  finding: '发现',
  decision: '决定',
  round: '回合',
  risk: '风险',
  delivery: '交付',
};

export interface CaseSessionInput {
  reason: string;
  /** answer-text 的自由回答正文。 */
  answerText: string;
  /** round-close 的回合摘要。 */
  roundSummary: string;
  /** work:redirect 的新目标。 */
  workGoal: string;
  /** resolve:deferred 的复核日期。 */
  reviewAt: string;
}

export const EMPTY_CASE_SESSION_INPUT: CaseSessionInput = {
  reason: '',
  answerText: '',
  roundSummary: '',
  workGoal: '',
  reviewAt: '',
};

/** 统一错误文案：DomainError / ApiError 都保留 code；批量失败保留已执行步数。 */
export function caseErrorText(caught: unknown): string {
  return inboxErrorText(caught);
}

/**
 * 当前案件：给了 ref 就 buildCase，否则 nextCase。
 * generatedAt 注入 project.updatedAt，与 CLI 同口径、同 revision 输出稳定。
 */
export function buildCaseSession(state: ProjectState, ref?: string | null): Case {
  const generatedAt = state.project.updatedAt;
  const target = ref?.trim() ?? '';
  return target.length === 0
    ? nextCase(state, { generatedAt })
    : buildCase(state, target, { generatedAt });
}

/** 空态说明；正常案件返回 null。 */
export function caseEmptyText(judgement: Case): string | null {
  return judgement.status === 'empty' ? (judgement.note ?? '没有待判断事实') : null;
}

/** 该选项是否会写入命令；open / hold 只读。 */
export function caseOptionWrites(option: CaseOption): boolean {
  return option.command !== null && option.key !== 'open' && option.key !== 'hold';
}

/**
 * 执行前是否必须先展示后果摘要。
 *
 * 不可逆、人专属（交付裁决、决定、最终受理）以及 apply 都必须先确认；
 * 页面不自己判断后果，只读 core 选项上的既定标记。
 */
export function caseOptionNeedsConfirmation(option: CaseOption): boolean {
  return option.key === 'apply' || option.irreversible || option.humanOnly;
}

/** 需要理由的写选项；批准与应用的理由可选。 */
export function caseOptionReasonRequired(option: CaseOption): boolean {
  return caseOptionWrites(option) && option.key !== 'approve' && option.key !== 'apply';
}

/** 按钮禁用提示：缺哪些输入才能执行；齐全时为 null。 */
export function caseOptionRequirementText(
  option: CaseOption,
  input: CaseSessionInput,
): string | null {
  if (!caseOptionWrites(option)) return null;
  const missing: string[] = [];
  if (caseOptionReasonRequired(option) && input.reason.trim().length === 0) missing.push('理由');
  if (option.key === 'answer-text' && input.answerText.trim().length === 0) {
    missing.push('回答正文');
  }
  if (option.key === 'round-close' && input.roundSummary.trim().length === 0) {
    missing.push('回合摘要');
  }
  if (option.key === 'work:redirect' && input.workGoal.trim().length === 0) {
    missing.push('新目标');
  }
  return missing.length === 0 ? null : `需要${missing.join('、')}`;
}

/**
 * 本地输入校验：只复用既有表单校验，不替代命令层。
 * 返回 null 表示可以构造命令。
 */
export function caseOptionError(
  state: ProjectState,
  judgement: Case,
  option: CaseOption,
  input: CaseSessionInput,
): string | null {
  if (!caseOptionWrites(option)) return null;
  const reason = input.reason.trim();

  if (judgement.proposal !== null && (option.key === 'approve' || option.key === 'reject')) {
    return proposalActionError(option.key, reason);
  }
  if (judgement.proposal !== null && option.key === 'apply') {
    // 复用 core 的应用门禁与原因校验：错误码与 plan apply 一致。
    try {
      caseActionPlan(state, judgement, option.key, { reason });
    } catch (caught) {
      return caseErrorText(caught);
    }
    return null;
  }

  if (judgement.inquiry !== null && option.key.startsWith('answer:')) {
    const index = Number(option.key.slice('answer:'.length));
    return inquiryAnswerFormError(
      { optionIndex: index, text: '', reason },
      judgement.inquiry.options,
    );
  }
  if (judgement.inquiry !== null && option.key === 'answer-text') {
    return inquiryAnswerFormError(
      { optionIndex: null, text: input.answerText, reason },
      judgement.inquiry.options,
    );
  }

  if (judgement.finding !== null && option.key.startsWith('resolve:')) {
    return findingResolutionFormError({
      resolution: option.key.slice('resolve:'.length) as FindingResolution,
      reason,
      reviewAt: input.reviewAt,
      evidenceId: '',
      changeId: '',
    });
  }

  if (judgement.decision !== null && option.key.startsWith('decide:')) {
    if (reason.length === 0) return 'INVALID_ARGUMENT：裁决必须说明原因';
    if (reason.length > 500) {
      return `INVALID_ARGUMENT：裁决原因不能超过 500 字（当前 ${reason.length} 字）`;
    }
    const optionKey = option.key.slice('decide:'.length);
    const record = projectDecisions(state).find(
      (entry) => entry.decisionId === judgement.decision!.decisionId,
    );
    if (record === undefined || !record.options.some((entry) => entry.key === optionKey)) {
      return `NODE_NOT_FOUND：决定选项不存在：${judgement.decision.decisionId} / ${optionKey}`;
    }
    if (record.status !== 'open') {
      return `INVALID_TRANSITION：决定已${
        record.status === 'resolved' ? '裁决' : '被取代'
      }：不能再执行选项 ${optionKey}`;
    }
    return null;
  }

  if (judgement.risk !== null || judgement.delivery !== null) {
    // 风险 / 交付的必填字段、长度与复核日期规则全部在 core：页面只转发。
    try {
      caseActionPlan(state, judgement, option.key, {
        reason,
        reviewAt: input.reviewAt,
      });
    } catch (caught) {
      return caseErrorText(caught);
    }
    return null;
  }

  if (judgement.round !== null) {
    if (option.key === 'round-close') {
      return roundCloseFormError({ summary: input.roundSummary, reason });
    }
    if (option.key.startsWith('work:')) {
      if (reason.length === 0) return 'INVALID_ARGUMENT：最终裁决必须说明原因';
      if (option.key === 'work:redirect' && input.workGoal.trim().length === 0) {
        return 'INVALID_ARGUMENT：改向必须给出新目标（goal）';
      }
    }
  }

  if (caseOptionReasonRequired(option) && reason.length === 0) {
    return 'INVALID_ARGUMENT：该选项必须填写理由';
  }
  return null;
}

/**
 * 把 core 选项翻译成既有命令：映射只在 core（caseActionPlan），页面不复制分支。
 *
 * 只按 option.key 交给 core，不重新决定选项是否存在、顺序或推荐；
 * 不可执行（open / hold / command === null）返回空数组。
 */
export function caseOptionCommand(
  state: ProjectState,
  judgement: Case,
  option: CaseOption,
  input: CaseSessionInput,
): Command[] {
  if (!caseOptionWrites(option)) return [];
  return caseActionPlan(state, judgement, option.key, {
    reason: input.reason,
    answerText: input.answerText,
    reviewAt: input.reviewAt,
    roundSummary: input.roundSummary,
    workGoal: input.workGoal,
  }).commands;
}

/**
 * apply 选项的批量请求：与 CLI `plan apply` 同形。
 * 命令 / planId / reason 全部来自 core 的 caseActionPlan，expectedRevision 是当前基线；
 * 应用事实因此落回同一 planId，而不是逐条命令的无元信息写入。
 */
export interface CaseApplyRequest {
  commands: Command[];
  expectedRevision: number;
  planId: string;
  reason: string;
}

/**
 * 构造 apply 请求。
 *
 * 合法性（已批准未应用、未重复应用）由 core 的 caseActionPlan 复用
 * assertProposalApplicable 判断，错误码与 plan apply 一致；页面不复制规则。
 */
export function caseApplyRequest(
  state: ProjectState,
  judgement: Case,
  input: CaseSessionInput,
): CaseApplyRequest {
  const plan = caseActionPlan(state, judgement, 'apply', { reason: input.reason });
  if (plan.mode !== 'apply' || plan.planId === null || plan.reason === null) {
    throw new Error('INVALID_ARGUMENT：apply 计划缺少 plan 元信息');
  }
  return {
    commands: plan.commands,
    expectedRevision: state.project.revision,
    planId: plan.planId,
    reason: plan.reason,
  };
}

/** 不可逆操作的 dry-run 摘要；真正执行前必须先展示。 */
export interface CaseDryRunSummary {
  commands: string[];
  note: string;
}

export function caseOptionDryRun(
  judgement: Case,
  option: CaseOption,
  commands: readonly Command[],
): CaseDryRunSummary {
  if (judgement.proposal !== null && option.key === 'approve') {
    const proposal = judgement.proposal;
    return {
      commands:
        proposal.commands.length === 0
          ? ['（提案没有命令）']
          : proposal.commands.map(
              (command) =>
                `${command.index + 1}. [${command.type}]${
                  command.irreversible ? '（不可逆）' : ''
                } ${command.summary}`,
            ),
      note: `批准只记录批准，不会应用这些命令；应用仍是独立动作（rdhub plan apply ${proposal.proposalId}）。${
        proposal.commandTruncated ? '命令摘要已截断。' : ''
      }`,
    };
  }
  if (judgement.proposal !== null && option.key === 'apply') {
    const proposal = judgement.proposal;
    return {
      commands:
        proposal.commands.length === 0
          ? ['（提案没有命令）']
          : proposal.commands.map(
              (command) =>
                `${command.index + 1}. [${command.type}]${
                  command.irreversible ? '（不可逆）' : ''
                } ${command.summary}`,
            ),
      note: `应用会执行提案 ${proposal.proposalId} 的命令并记录应用事实；失败会保留当前案件。${
        proposal.commandTruncated ? '命令摘要已截断。' : ''
      }`,
    };
  }
  return {
    commands: commands.map(
      (command, index) => `${index + 1}. [${command.type}] ${JSON.stringify(command)}`,
    ),
    note: option.humanOnly
      ? '人专属操作：确认后只提交这一批命令；失败会保留当前案件。'
      : '确认后只提交这一批命令；失败会保留当前案件。',
  };
}

// ---------------------------------------------------------------------------
// 案件论证：只在浏览器里校验与展示，不发送、不写库
// ---------------------------------------------------------------------------

/** 论证面板的三种状态：空、通过校验、整份拒绝。 */
export type CaseNarrativeView =
  | { kind: 'empty' }
  | { kind: 'ready'; report: CaseNarrativeReport }
  | {
      kind: 'error';
      code: string;
      message: string;
      reason: string | null;
      path: string | null;
      /** unknown_cite 时逐条列出被拒绝的引用；其它错误为空。 */
      rejected: CaseNarrativeRejectedCite[];
    };

function rejectedCites(value: unknown): CaseNarrativeRejectedCite[] {
  if (!Array.isArray(value)) return [];
  const rejected: CaseNarrativeRejectedCite[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const path = record['path'];
    const cite = record['cite'];
    if (typeof path === 'string' && typeof cite === 'string') {
      rejected.push({ path, cite });
    }
  }
  return rejected;
}

/**
 * 把粘贴 / 选择的 case-narrative/v1 文本校验成可渲染材料。
 *
 * 解析、引用校验与不可逆推荐警告全部来自 core；页面只把结果分类展示。
 * 纯函数：不修改案件、不写库、不发请求。
 */
export function caseNarrativeView(judgement: Case, text: string): CaseNarrativeView {
  if (text.trim().length === 0) return { kind: 'empty' };
  try {
    const report = buildCaseNarrative(judgement, parseCaseNarrativeText(text));
    return { kind: 'ready', report };
  } catch (caught) {
    const details = caught instanceof DomainError ? caught.details : {};
    return {
      kind: 'error',
      code: caught instanceof DomainError ? caught.code : 'INVALID_ARGUMENT',
      message: caught instanceof Error ? caught.message : String(caught),
      reason: typeof details['reason'] === 'string' ? details['reason'] : null,
      path: typeof details['path'] === 'string' ? details['path'] : null,
      rejected: rejectedCites(details['rejected']),
    };
  }
}

// ---------------------------------------------------------------------------
// 只读分节：字段全部原样来自 case/v1
// ---------------------------------------------------------------------------

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span>
      <span className="muted small">{label}：</span>
      {children}
    </span>
  );
}

function ProposalPanel({ proposal }: { proposal: CaseProposalSection }) {
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>提案</h2>
        <code>{proposal.factId}</code>
      </header>
      <p>{proposal.reason}</p>
      <div className="brief-meta">
        <Field label="意图">{proposal.intent ?? '（未记录）'}</Field>
        <Field label="状态">
          {proposal.status}
          {proposal.expired ? ' · 基线已过期' : ''}
          {proposal.approvedNotApplied ? ' · 已批准未应用' : ''}
        </Field>
        <Field label="基线">revision {proposal.baselineRevision}</Field>
        <Field label="记录于">revision {proposal.proposedRevision}</Field>
        <Field label="当前">revision {proposal.currentRevision}</Field>
        <Field label="记录时间">{formatDateTime(proposal.proposedAt)}</Field>
      </div>
      {proposal.approvedNotApplied ? (
        <p className="notice notice-warn">
          已批准未应用：应用是独立动作，请选择下方「应用」或执行 rdhub case apply{' '}
          {proposal.proposalId} --option apply（等价于 rdhub plan apply{' '}
          {proposal.proposalId}）。
        </p>
      ) : null}

      <h4>
        命令 {proposal.commands.length}/{proposal.commandTotal}
        {proposal.commandTruncated ? '（已截断）' : ''}
      </h4>
      {proposal.commands.length === 0 ? (
        <p className="muted small">（无）</p>
      ) : (
        <ol>
          {proposal.commands.map((command) => (
            <li key={command.factId}>
              <code>{command.type}</code>
              {command.irreversible ? <Tag tone="danger">不可逆</Tag> : null}
              <span className="muted small"> {command.summary}</span>
            </li>
          ))}
        </ol>
      )}

      <h4>
        检查 blocking {proposal.checks.blocking} / warning {proposal.checks.warning} · 明细{' '}
        {proposal.checks.kept}/{proposal.checks.total}
        {proposal.checks.truncated ? '（已截断）' : ''}
      </h4>
      {proposal.checks.findings.length === 0 ? (
        <p className="muted small">（无）</p>
      ) : (
        <ul>
          {proposal.checks.findings.map((finding) => (
            <li key={finding.factId} className={`inbox-entry is-${finding.severity}`}>
              <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                {finding.severity}
              </Tag>
              <code>{finding.code}</code> {finding.message}
              {finding.commandIndex === null ? null : (
                <span className="muted small">（命令 {finding.commandIndex + 1}）</span>
              )}
              {finding.entityId === null ? null : (
                <span className="muted small">（{finding.entityId}）</span>
              )}
            </li>
          ))}
        </ul>
      )}

      <h4>
        diff +{proposal.diff.added} ~{proposal.diff.updated} -{proposal.diff.removed}
      </h4>
      <p className="muted small">
        {proposal.diff.facts.map((fact) => fact.factId).join(' / ') || '（无）'}
      </p>
    </section>
  );
}

function InquiryPanel({ inquiry }: { inquiry: CaseInquirySection }) {
  const answered = inquiryAnsweredText({ answer: inquiry.answer });
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>问询</h2>
        <code>{inquiry.factId}</code>
      </header>
      <p>{inquiry.question}</p>
      <div className="brief-meta">
        <Field label="状态">{inquiry.status}</Field>
        <Field label="注意力">{inquiry.blocking ? '阻塞问询' : '非阻塞'}</Field>
        <Field label="范围">
          {inquiryScopeText({
            scope: inquiry.scope,
            scopeId: inquiry.scopeId,
            scopeName: inquiry.scopeName,
            staleScope: inquiry.staleScope,
          })}
        </Field>
        <Field label="提问者">{inquiry.askedBy}</Field>
        <Field label="提问 revision">{inquiry.askedRevision}</Field>
        <Field label="提出时间">{formatDateTime(inquiry.askedAt)}</Field>
        <Field label="年龄">
          {inquiry.age === null ? '未知' : `${inquiry.age} 天`}
        </Field>
      </div>
      {inquiry.options.length === 0 ? (
        <p className="muted small">（没有选项）</p>
      ) : (
        <ol>
          {inquiry.options.map((option) => (
            <li key={option.factId}>
              {option.index}. {option.label}
              {option.tradeoff === null ? null : (
                <span className="muted small">（{option.tradeoff}）</span>
              )}
              {option.recommended ? <Tag tone="accent">建议</Tag> : null}
            </li>
          ))}
        </ol>
      )}
      <p className="muted small">
        记录的建议下标：
        {inquiry.recommendationIndex === null ? '无' : inquiry.recommendationIndex}
      </p>
      {answered === null ? null : <p className="notice notice-ok">已回答：{answered}</p>}
    </section>
  );
}

function FindingPanel({ finding }: { finding: CaseFindingSection }) {
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>发现</h2>
        <code>{finding.factId}</code>
      </header>
      <p>{finding.note}</p>
      <div className="brief-meta">
        <Field label="发现状态">{finding.findingStatus}</Field>
        <Field label="处置状态">{finding.status}</Field>
        <Field label="事项">{finding.itemId ?? '（无）'}</Field>
        <Field label="条件">{finding.criterionId}</Field>
        <Field label="kind">{finding.kind}</Field>
        <Field label="记录 revision">{finding.recordedRevision}</Field>
      </div>
      <h4>
        处置历史 {finding.resolutions.length}/{finding.resolutionTotal}
        {finding.truncated ? '（已截断）' : ''}
      </h4>
      {finding.resolutions.length === 0 ? (
        <p className="muted small">（无）</p>
      ) : (
        <ul>
          {finding.resolutions.map((resolution) => (
            <li key={resolution.factId}>
              <code>{resolution.factId}</code>{' '}
              {findingResolutionLabel(resolution.resolution)}
              {resolution.reason === null ? null : `：${resolution.reason}`}
              {resolution.reviewAt === null ? null : `（复核 ${resolution.reviewAt}）`}
              <span className="muted small">
                {' '}
                r{resolution.projectRevision} · {resolution.actorType}:{resolution.actorId}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">处置只记录结论，不等于事项完成或验收通过。</p>
    </section>
  );
}

function DecisionPanel({ decision }: { decision: CaseDecisionSection }) {
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>决定</h2>
        <code>{decision.factId}</code>
      </header>
      <p>{decision.title ?? decision.question ?? decision.decisionId}</p>
      {decision.title !== null && decision.question !== null ? (
        <p className="muted small">{decision.question}</p>
      ) : null}
      <p>原因：{decision.reason}</p>
      <div className="brief-meta">
        <Field label="状态">{decision.status}</Field>
        <Field label="记录推荐">{decision.recommendation ?? '无'}</Field>
        <Field label="记录 revision">{decision.recordedRevision}</Field>
        <Field label="基准 revision">{decision.baseRevision}</Field>
        {decision.revisitWhen === null ? null : (
          <Field label="回访条件">{decision.revisitWhen}</Field>
        )}
      </div>
      <h4>
        选项 {decision.options.length}/{decision.optionTotal}
      </h4>
      <ul>
        {decision.options.map((option) => (
          <li key={option.factId}>
            <strong>{option.label}</strong> <code>{option.key}</code>
            {option.recommended ? <Tag tone="accent">建议</Tag> : null}
            {option.irreversible ? <Tag tone="danger">不可逆</Tag> : null}
            <span className="muted small">
              {' '}
              · 命令 {option.commandCount} 条
              {option.commandTypes.length === 0 ? '' : `（${option.commandTypes.join(' / ')}）`}
            </span>
            {option.tradeoff === null ? null : (
              <div className="muted small">权衡：{option.tradeoff}</div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function RoundPanel({ round }: { round: CaseRoundSection }) {
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>回合</h2>
        <code>{round.factId}</code>
      </header>
      <p>{round.itemName}</p>
      <div className="brief-meta">
        <Field label="工作裁决">{round.verdict}</Field>
        <Field label="回合">
          {round.rounds.length}/{round.roundTotal}
          {round.truncated ? '（已截断）' : ''}
        </Field>
        <Field label="开放回合">{round.openRound?.roundId ?? '无'}</Field>
        <Field label="待回流">{round.pendingHandoffs.length}</Field>
        <Field label="blocking 已确认">{round.blockingAcknowledged}</Field>
        <Field label="blocking 未确认">{round.blockingUnacknowledged}</Field>
      </div>
      <p className="muted small">裁决理由：{round.verdictReason}</p>
      {round.judgments.length === 0 ? (
        <p className="muted small">（没有判断事实）</p>
      ) : (
        <ul>
          {round.judgments.map((judgment) => (
            <li key={judgment.factId} className="inbox-entry is-warning">
              <code>{judgment.kind}</code> {judgment.message}
              {judgment.acknowledged === null ? null : (
                <Tag tone={judgment.acknowledged ? 'ok' : 'danger'}>
                  {judgment.acknowledged ? '已确认' : '未确认'}
                </Tag>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RiskPanel({ risk }: { risk: CaseRiskSection }) {
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>风险</h2>
        <code>{risk.factId}</code>
      </header>
      <p>{risk.name}</p>
      <div className="brief-meta">
        <Field label="状态">
          {risk.status}
          {risk.open ? '' : ' · 已关闭'}
        </Field>
        <Field label="严重度">{risk.severity ?? '未知'}</Field>
        <Field label="负责人">{risk.owner ?? '（无）'}</Field>
        <Field label="应对措施">{risk.mitigation ?? '（无）'}</Field>
        <Field label="处置状态">{risk.dispositionStatus}</Field>
        <Field label="处置记录">{risk.dispositionTotal}</Field>
      </div>
      {risk.disposition === null ? (
        <p className="muted small">（没有处置记录）</p>
      ) : (
        <p>
          最新处置：
          {risk.disposition.decision === null
            ? '未知'
            : RISK_DISPOSITION_LABELS[risk.disposition.decision]}
          {risk.disposition.reason === null ? null : `：${risk.disposition.reason}`}
          {risk.disposition.reviewAt === null
            ? null
            : `（复核点 ${risk.disposition.reviewAt}）`}
          <span className="muted small">
            {' '}
            r{risk.disposition.projectRevision} · {risk.disposition.actorType}:
            {risk.disposition.actorId}
          </span>
        </p>
      )}
      <p className="muted small">
        处置 ≠ 关闭：只记录态度，不改变风险状态、验收、依赖或 ready；案件不提供完成 /
        取消。
      </p>
    </section>
  );
}

function DeliveryPanel({ delivery }: { delivery: CaseDeliverySection }) {
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>交付</h2>
        <code>{delivery.factId}</code>
      </header>
      <p>
        {delivery.versionName} <span className="muted small">（{delivery.versionStatus}）</span>
      </p>
      <div className="brief-meta">
        <Field label="ship 状态">
          {delivery.shipState}
          {delivery.shipCurrent ? ' · 当前有效' : ''}
        </Field>
        <Field label="完成策略">
          {delivery.policy.empty
            ? '未定义'
            : delivery.policy.satisfied
              ? '已满足'
              : `未满足 ${delivery.policy.unmetTotal}`}
        </Field>
        <Field label="判断台条目">{delivery.entries.length}</Field>
      </div>
      {delivery.latest === null ? (
        <p className="muted small">（从未记录交付裁决）</p>
      ) : (
        <p>
          最新裁决：
          {delivery.latest.decision ?? '未知'}
          {delivery.latest.reason === null ? null : `：${delivery.latest.reason}`}
          <span className="muted small">
            {' '}
            r{delivery.latest.projectRevision} · 审查 revision{' '}
            {delivery.latest.reviewedRevision ?? '未知'} · blocking{' '}
            {delivery.latest.blocking ?? '未知'} / warning {delivery.latest.warning ?? '未知'}
          </span>
        </p>
      )}
      {delivery.entries.length === 0 ? null : (
        <ul>
          {delivery.entries.map((entry) => (
            <li key={entry.factId}>
              <Tag tone={entry.severity === 'blocking' ? 'danger' : 'warn'}>
                {entry.type} · {entry.severity}
              </Tag>{' '}
              {entry.message}
              <div className="muted small">关闭：{entry.closeHint}</div>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">
        交付裁决只记录 delivery.recorded：不会自动完成版本，版本完成仍走原验收 / 完成策略门禁。
      </p>
    </section>
  );
}

function NarrativePanel({
  judgement,
  text,
  onText,
}: {
  judgement: Case;
  text: string;
  onText: (value: string) => void;
}) {
  const view = useMemo(() => caseNarrativeView(judgement, text), [judgement, text]);
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>案件论证</h2>
        <span className="muted small">case-narrative/v1 · 只留在浏览器</span>
      </header>
      <p className="muted small">
        {CASE_NARRATIVE_NOTICE}：每条论证必须引用本案事实 id；不写库、不发请求，刷新即消失。
      </p>
      <label className="field">
        <span>粘贴论证 JSON</span>
        <textarea
          rows={5}
          value={text}
          placeholder='{"schemaVersion":"case-narrative/v1","claims":[{"text":"…","cites":["proposal:…"]}]}'
          onChange={(event) => onText(event.target.value)}
        />
      </label>
      <label className="field">
        <span>或选择本地文件</span>
        <input
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            // 文件只在浏览器里读取；读完清空 input，方便再次选择同一文件。
            if (file !== undefined) void file.text().then(onText);
            event.target.value = '';
          }}
        />
      </label>

      {view.kind === 'empty' ? (
        <p className="muted small">（还没有论证）</p>
      ) : view.kind === 'error' ? (
        <div className="notice notice-warn">
          <p>
            <code>{view.code}</code>：{view.message}
          </p>
          {view.reason === null ? null : (
            <p className="muted small">
              原因：{view.reason}
              {view.path === null ? '' : ` · ${view.path}`}
            </p>
          )}
          {view.rejected.length === 0 ? null : (
            <>
              <p>被拒绝的引用 {view.rejected.length} 条：</p>
              <ul>
                {view.rejected.map((entry) => (
                  <li key={`${entry.path}:${entry.cite}`}>
                    <code>{entry.path}</code> → <code>{entry.cite}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <>
          <p className="notice notice-ok">
            {view.report.notice}（{view.report.schemaVersion}）
          </p>
          <ol>
            {view.report.claims.map((claim) => (
              <li key={claim.index}>
                {claim.text}
                <div className="muted small">
                  引用：
                  {claim.cites.map((cite) => (
                    <code key={cite}> {cite}</code>
                  ))}
                </div>
              </li>
            ))}
          </ol>
          {view.report.warning === null ? (
            <p className="muted small">
              叙事推荐：{view.report.recommendedOptionKey ?? '无'}（不替代核心建议）
            </p>
          ) : (
            <div className="notice notice-warn">
              <strong>{view.report.warning.message}</strong>
              <p>
                叙事推荐：{view.report.warning.optionKey}（{view.report.warning.optionLabel}）
                · 核心建议保持不变：{view.report.warning.coreRecommendation ?? '无'}
              </p>
            </div>
          )}
          {view.report.unknowns.length === 0 ? null : (
            <>
              <h4>叙事声明的未知 {view.report.unknowns.length}</h4>
              <ul>
                {view.report.unknowns.map((unknown, index) => (
                  <li key={index}>{unknown}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

function AgendaPanel({ judgement }: { judgement: Case }) {
  const agenda = judgement.agenda;
  if (agenda === null) {
    return (
      <p className="muted small">判断台：不在议程中（没有可复用的严重度与关闭方式）。</p>
    );
  }
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>判断台</h2>
        <code>{agenda.factId}</code>
      </header>
      <div className="brief-meta">
        <Field label="严重度">{agenda.severity}</Field>
        <Field label="类型">{agenda.type}</Field>
        <Field label="标题">{agenda.title}</Field>
        <Field label="条目">
          {agenda.kept}/{agenda.entryTotal}
          {agenda.truncated ? '（已截断）' : ''}
        </Field>
      </div>
      <ul>
        {agenda.entries.map((entry) => (
          <li key={entry.factId}>
            <Tag tone={entry.severity === 'blocking' ? 'danger' : 'muted'}>
              {entry.type} · {entry.severity}
            </Tag>{' '}
            {entry.message}
            <div className="muted small">关闭：{entry.closeHint}</div>
          </li>
        ))}
      </ul>
      <p className="muted small">
        判断台推荐：
        {agenda.recommended === null
          ? `无（${agenda.recommendationReason}）`
          : `${agenda.recommended.label} → ${agenda.recommended.command}`}
      </p>
    </section>
  );
}

function UnknownsPanel({ judgement }: { judgement: Case }) {
  if (judgement.unknowns.length === 0) return null;
  return (
    <section className="inbox-group">
      <header className="inbox-group-head">
        <h2>未知</h2>
        <span className="muted small">{judgement.unknowns.length} 项</span>
      </header>
      <ul>
        {judgement.unknowns.map((unknown) => (
          <li key={unknown.code}>
            <code>{unknown.code}</code> {unknown.message}
            {unknown.factIds.length === 0 ? null : (
              <span className="muted small">（依据：{unknown.factIds.join(', ')}）</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function openNavigation(
  judgement: Case,
  option: CaseOption,
): { page: PageKey; nodeId?: string } | null {
  if (option.key !== 'open') return null;
  if (judgement.finding !== null) {
    return judgement.finding.itemId === null
      ? { page: 'inbox' }
      : { page: 'itemDetail', nodeId: judgement.finding.itemId };
  }
  if (judgement.round !== null) return { page: 'work', nodeId: judgement.round.itemId };
  if (judgement.risk !== null) {
    return { page: 'itemDetail', nodeId: judgement.risk.riskId };
  }
  if (judgement.delivery !== null) {
    return { page: 'mission', nodeId: judgement.delivery.versionId };
  }
  if (judgement.decision !== null || judgement.inquiry !== null) return { page: 'inbox' };
  return null;
}

export function CaseSessionPage({
  workspace,
  me,
  query,
  onQuery,
  onNavigate,
  onRunCommands,
  onReload,
  selectedNodeId,
}: PageProps) {
  const state = workspace.service.state;
  const writable = canWrite(me.role);
  const [pinnedRef, setPinnedRef] = useState<string | null>(selectedNodeId ?? null);
  const [input, setInput] = useState<CaseSessionInput>(EMPTY_CASE_SESSION_INPUT);
  const [narrative, setNarrative] = useState('');
  const [busyKey, setBusyKey] = useState<CaseOptionKey | null>(null);
  const [pending, setPending] = useState<{
    option: CaseOption;
    commands: Command[];
    dryRun: CaseDryRunSummary;
    /** apply 选项需要走带 plan 元信息的批量请求；其它选项为 null。 */
    applyRequest: CaseApplyRequest | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPinnedRef(selectedNodeId ?? null);
  }, [selectedNodeId]);

  const result = useMemo<
    { kind: 'ready'; judgement: Case } | { kind: 'error'; message: string }
  >(() => {
    try {
      return { kind: 'ready', judgement: buildCaseSession(state, pinnedRef) };
    } catch (caught) {
      return { kind: 'error', message: caseErrorText(caught) };
    }
  }, [state, pinnedRef]);

  const judgement = result.kind === 'ready' ? result.judgement : null;
  const caseKey =
    judgement === null
      ? 'error'
      : `${judgement.revision}:${judgement.target?.kind ?? 'empty'}:${
          judgement.target?.id ?? ''
        }`;

  useEffect(() => {
    setInput(EMPTY_CASE_SESSION_INPUT);
    // 论证只属于当前案件：换案（含成功后前进）即清空，不跨案件保留。
    setNarrative('');
    setPending(null);
    setError(null);
  }, [caseKey]);

  const patchInput = (value: Partial<CaseSessionInput>) => {
    setInput((current) => ({ ...current, ...value }));
    setPending(null);
    setError(null);
  };

  const run = (option: CaseOption, commands: readonly Command[]) => {
    setBusyKey(option.key);
    setError(null);
    void (async () => {
      try {
        await onRunCommands(commands);
        // 成功后工作区已刷新：清空输入并回到 nextCase，自动前进到下一条。
        setInput(EMPTY_CASE_SESSION_INPUT);
        setPending(null);
        setPinnedRef(null);
      } catch (caught) {
        // 失败不前进：保留当前案件与输入，只展示固定 code。
        setError(caseErrorText(caught));
      } finally {
        setBusyKey(null);
      }
    })();
  };

  /**
   * apply 与 plan apply 同形：一次批量提交命令 + plan 元信息 + 当前基线。
   * 成功后刷新工作区；失败保留当前案件并显示固定 code。
   */
  const runApply = (option: CaseOption, request: CaseApplyRequest) => {
    setBusyKey(option.key);
    setError(null);
    void (async () => {
      try {
        await api.commandBatch(state.project.id, request);
        setInput(EMPTY_CASE_SESSION_INPUT);
        setPending(null);
        setPinnedRef(null);
        await onReload();
      } catch (caught) {
        setError(caseErrorText(caught));
      } finally {
        setBusyKey(null);
      }
    })();
  };

  const request = (option: CaseOption) => {
    if (judgement === null || busyKey !== null || !writable) return;
    const invalid = caseOptionError(state, judgement, option, input);
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    if (option.key === 'apply') {
      let applyRequest: CaseApplyRequest;
      try {
        applyRequest = caseApplyRequest(state, judgement, input);
      } catch (caught) {
        setError(caseErrorText(caught));
        return;
      }
      // 应用永远先展示 dry-run 摘要：不把「确认」与「执行」并成一步。
      setPending({
        option,
        commands: applyRequest.commands,
        dryRun: caseOptionDryRun(judgement, option, applyRequest.commands),
        applyRequest,
      });
      return;
    }
    let commands: Command[];
    try {
      commands = caseOptionCommand(state, judgement, option, input);
    } catch (caught) {
      setError(caseErrorText(caught));
      return;
    }
    if (commands.length === 0) {
      setError('INVALID_ARGUMENT：该选项不写入任何命令');
      return;
    }
    if (caseOptionNeedsConfirmation(option)) {
      setPending({
        option,
        commands,
        dryRun: caseOptionDryRun(judgement, option, commands),
        applyRequest: null,
      });
      return;
    }
    run(option, commands);
  };

  return (
    <>
      <PageHeader
        page="caseSession"
        query={query}
        onQuery={onQuery}
        searchable={false}
        note={judgement === null ? undefined : `revision ${judgement.revision}`}
        actions={
          pinnedRef === null ? undefined : (
            <button type="button" className="ghost" onClick={() => setPinnedRef(null)}>
              下一条
            </button>
          )
        }
      />

      <div className="page-body inbox-page">
        {result.kind === 'error' ? (
          <p className="notice notice-warn">{result.message}</p>
        ) : judgement === null ? null : judgement.status === 'empty' ? (
          <section className="mission-empty">
            <h2>没有待判断事实</h2>
            <p className="muted">{caseEmptyText(judgement)}</p>
            <p className="muted small">队列总数：{judgement.queueTotal}</p>
          </section>
        ) : (
          <>
            <section className="inbox-group">
              <header className="inbox-group-head">
                <h2>
                  当前案件：
                  {judgement.target === null
                    ? '空'
                    : `${TARGET_KIND_LABEL[judgement.target.kind]} ${judgement.target.id}`}
                </h2>
                <span className="muted small">
                  {judgement.schemaVersion} · 队列 {judgement.queueTotal} ·{' '}
                  {formatDateTime(judgement.generatedAt)}
                </span>
              </header>
              <div className="brief-meta">
                <Field label="状态">{judgement.status}</Field>
                <Field label="项目">{judgement.projectId}</Field>
                <Field label="revision">{judgement.revision}</Field>
                {judgement.target === null ? null : (
                  <Field label="目标">
                    {judgement.target.kind}:{judgement.target.id}
                  </Field>
                )}
              </div>
              {judgement.recommendation === null ? (
                <p className="muted small">保守建议：无</p>
              ) : (
                <div className="inbox-entry is-info">
                  <strong>保守建议：{judgement.recommendation.label}</strong>
                  <p>{judgement.recommendation.reason}</p>
                  {judgement.recommendation.command === null ? null : (
                    <code>{judgement.recommendation.command}</code>
                  )}
                  <div className="muted small">
                    依据：{judgement.recommendation.factIds.join(', ') || '（无）'}
                  </div>
                </div>
              )}
            </section>

            <AgendaPanel judgement={judgement} />
            {judgement.proposal === null ? null : (
              <ProposalPanel proposal={judgement.proposal} />
            )}
            {judgement.inquiry === null ? null : (
              <InquiryPanel inquiry={judgement.inquiry} />
            )}
            {judgement.finding === null ? null : (
              <FindingPanel finding={judgement.finding} />
            )}
            {judgement.decision === null ? null : (
              <DecisionPanel decision={judgement.decision} />
            )}
            {judgement.round === null ? null : <RoundPanel round={judgement.round} />}
            {judgement.risk === null ? null : <RiskPanel risk={judgement.risk} />}
            {judgement.delivery === null ? null : (
              <DeliveryPanel delivery={judgement.delivery} />
            )}

            <NarrativePanel
              judgement={judgement}
              text={narrative}
              onText={(value) => setNarrative(value)}
            />

            <section className="inbox-group">
              <header className="inbox-group-head">
                <h2>处理</h2>
                <span className="muted small">
                  一次只提交一个选项；成功后自动取下一条
                </span>
              </header>

              {!writable ? (
                <p className="notice notice-warn">只读成员可以查看案件，但不能执行命令。</p>
              ) : null}

              <label className="field">
                <span>
                  理由
                  {judgement.options.some(caseOptionReasonRequired) ? (
                    <em className="required">（需要理由的选项必填）</em>
                  ) : null}
                </span>
                <textarea
                  rows={3}
                  value={input.reason}
                  disabled={busyKey !== null}
                  placeholder="为什么这样判断…"
                  onChange={(event) => patchInput({ reason: event.target.value })}
                />
              </label>

              <ul className="inbox-entries">
                {judgement.options.map((option) => {
                  const writes = caseOptionWrites(option);
                  const requirement = caseOptionRequirementText(option, input);
                  const navigation = openNavigation(judgement, option);
                  return (
                    <li key={option.key} className="inbox-entry is-info">
                      <div className="inbox-entry-head">
                        <strong>{option.label}</strong>
                        <code>{option.key}</code>
                        {option.irreversible ? <Tag tone="danger">不可逆</Tag> : null}
                        {option.humanOnly ? <Tag tone="warn">人专属</Tag> : null}
                        {writes ? null : <Tag tone="muted">只读</Tag>}
                      </div>
                      <p className="inbox-entry-hint">{option.consequence}</p>
                      {option.command === null ? null : (
                        <p className="inbox-entry-hint">
                          <code>{option.command}</code>
                        </p>
                      )}

                      {option.key === 'answer-text' && writes ? (
                        <label className="field">
                          <span>回答正文</span>
                          <textarea
                            rows={2}
                            value={input.answerText}
                            disabled={busyKey !== null}
                            onChange={(event) =>
                              patchInput({ answerText: event.target.value })
                            }
                          />
                        </label>
                      ) : null}
                      {option.key === 'round-close' && writes ? (
                        <label className="field">
                          <span>回合摘要</span>
                          <textarea
                            rows={2}
                            value={input.roundSummary}
                            disabled={busyKey !== null}
                            onChange={(event) =>
                              patchInput({ roundSummary: event.target.value })
                            }
                          />
                        </label>
                      ) : null}
                      {option.key === 'work:redirect' && writes ? (
                        <label className="field">
                          <span>新目标</span>
                          <input
                            value={input.workGoal}
                            disabled={busyKey !== null}
                            onChange={(event) =>
                              patchInput({ workGoal: event.target.value })
                            }
                          />
                        </label>
                      ) : null}
                      {(option.key === 'resolve:deferred' ||
                        option.key.startsWith('dispose:')) &&
                      writes ? (
                        <label className="field">
                          <span>复核日期（可选，YYYY-MM-DD）</span>
                          <input
                            value={input.reviewAt}
                            disabled={busyKey !== null}
                            onChange={(event) =>
                              patchInput({ reviewAt: event.target.value })
                            }
                          />
                        </label>
                      ) : null}
                      {option.key.startsWith('delivery:') && writes ? (
                        <p className="muted small">
                          交付裁决必须填写理由；不支持复核点（它只用于风险处置）。
                        </p>
                      ) : null}

                      {writes ? (
                        <div className="inbox-entry-actions">
                          <button
                            type="button"
                            className={option.key === 'approve' ? 'primary' : 'ghost'}
                            disabled={
                              busyKey !== null ||
                              !writable ||
                              requirement !== null
                            }
                            title={requirement ?? undefined}
                            onClick={() => request(option)}
                          >
                            {busyKey === option.key ? '提交中…' : option.label}
                          </button>
                          {requirement === null ? null : (
                            <span className="muted small">{requirement}</span>
                          )}
                        </div>
                      ) : navigation === null ? null : (
                        <div className="inbox-entry-actions">
                          <button
                            type="button"
                            className="ghost"
                            onClick={() =>
                              onNavigate(navigation.page, navigation.nodeId)
                            }
                          >
                            打开
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>

              {pending === null ? null : (
                <div className="notice notice-warn">
                  <strong>
                    {pending.option.irreversible ? '不可逆操作' : '需要确认'}：
                    {pending.option.label}
                  </strong>
                  <p>{pending.option.consequence}</p>
                  <p>{pending.dryRun.note}</p>
                  <ol>
                    {pending.dryRun.commands.map((command, index) => (
                      <li key={index}>
                        <code>{command}</code>
                      </li>
                    ))}
                  </ol>
                  <div className="inbox-entry-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={busyKey !== null}
                      onClick={() =>
                        pending.applyRequest === null
                          ? run(pending.option, pending.commands)
                          : runApply(pending.option, pending.applyRequest)
                      }
                    >
                      确认执行
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      disabled={busyKey !== null}
                      onClick={() => setPending(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {error === null ? null : <p className="notice notice-warn">{error}</p>}
            </section>

            <UnknownsPanel judgement={judgement} />
          </>
        )}
      </div>
    </>
  );
}
