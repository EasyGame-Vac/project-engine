import { useEffect, useMemo, useState } from 'react';
import {
  DomainError,
  INBOX_ENTRY_TYPES,
  INBOX_SEVERITIES,
  buildAgenda,
  buildDecisionContext,
  buildInbox,
  buildWorkEpisode,
  decisionMatchesContextTarget,
  draftWorkVerdictPlan,
  parseWorkPlanId,
  projectDecisions,
  projectProposals,
  type Agenda,
  type AgendaBundle,
  type Command,
  type DecisionContext,
  type DecisionRecord,
  type ProposalCheckFindingSummary,
  type ProposalRecord,
  type ProposalResolutionDecision,
  type Inbox,
  type InboxEntry,
  type InboxEntryType,
  type InboxResolved,
  type InboxResolvedKind,
  type InboxSeverity,
  type InquiryEntry,
  type ProjectState,
  type WorkReview,
  type WorkVerdictAction,
} from '@project-engine/core';
import { EntityLink } from '../components/EntityLink';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { api, type VersionQa } from '../lib/api';
import { formatDateTime } from '../lib/format';
import {
  EMPTY_INQUIRY_ANSWER_FORM,
  answerInquiryCommand,
  inquiryAgeText,
  inquiryAnswerFormError,
  inquiryRecommendationText,
  inquiryScopeText,
  openInquiries,
  type InquiryAnswerForm,
} from './inquiry';
import {
  DECISION_STATUS_LABEL,
  commandLabel,
  commandListLabel,
  contextTruncationSummary,
  groupAgendaOptions,
  groupDecisionOptions,
  optionTone,
} from './decision';
import {
  allVersionViews,
  canWrite,
  riskCloseCommands,
  riskCloseError,
  type PageProps,
} from './shared';

/**
 * 判断台：跨版本待判断事实的统一入口。
 *
 * 数据全部来自 packages/core 的 buildInbox（与 CLI inbox 同一函数）：
 * 页面只负责版本筛选、严重度分组、计数、跳转与就地关闭，不在这里重算 mission / work / 依赖规则。
 * 关闭动作只调用 core 的纯函数生成命令（draftWorkVerdictPlan / riskCloseCommands），
 * 再经 onRunCommands 写入；页面不直接改 state。
 * 版本筛选只是把同一函数收窄到一个版本，不改变任何条目字段。
 */

const SEVERITY_LABEL: Record<InboxSeverity, string> = {
  blocking: '阻塞',
  warning: '提醒',
  info: '提示',
};

const SEVERITY_NOTE: Record<InboxSeverity, string> = {
  blocking: '交付前应处理',
  warning: '需要判断或复核',
  info: '知晓即可',
};

const TYPE_LABEL: Record<InboxEntryType, string> = {
  finding: '对齐发现',
  review_finding: '未处置发现',
  round: '工作回合',
  risk: '开放风险',
  review: '验收审查',
  delivery: '版本交付',
  blocked: '依赖阻塞',
  proposal: '待批提案',
  inquiry: '待回答问询',
  contract_deviation: '契约偏差',
  scope_drift: '范围漂移',
  decision: '决定',
  outcome_repeated: '重复推进',
};

const RESOLVED_LABEL: Record<InboxResolvedKind, string> = {
  verdict: '裁决',
  handoff: '回流',
  completed: '完成',
  reopened: '重开',
};

export interface InboxGroup {
  severity: InboxSeverity;
  entries: InboxEntry[];
}

/** 固定严重度顺序分组；空组也保留，页面据此给出明确占位。 */
export function groupInboxEntries(entries: readonly InboxEntry[]): InboxGroup[] {
  return INBOX_SEVERITIES.map((severity) => ({
    severity,
    entries: entries.filter((entry) => entry.severity === severity),
  }));
}

/** 回合条目的实体是 work 变更集 id：只解析已验证的 planId，畸形 id 不猜事项。 */
export function inboxRoundItemId(entry: InboxEntry): string | null {
  if (entry.type !== 'round') return null;
  return parseWorkPlanId(entry.sourceId)?.itemId ?? null;
}

/** 提案条目的实体就是 proposalId；其它条目不提供提案入口。 */
export function inboxProposalId(entry: InboxEntry): string | null {
  return entry.type === 'proposal' ? entry.entityId : null;
}

export const PROPOSAL_STATUS_LABEL: Record<ProposalRecord['status'], string> = {
  proposed: '待批',
  approved: '已批准',
  rejected: '已驳回',
  applied: '已应用',
};

/**
 * 意图展示摘要：缺失返回 null（不渲染空标签）；过长只截显示，
 * 完整值仍在提案记录与 title 里，不改变提交内容。
 */
export function intentSummary(
  intent: string | null | undefined,
  limit = 80,
): string | null {
  const text = intent?.trim() ?? '';
  if (text.length === 0) return null;
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** 提案裁决的本地校验：与 core 的 assertProposalResolution 同口径，最终仍由服务端把关。 */
export function proposalActionError(
  decision: ProposalResolutionDecision,
  reason: string,
): string | null {
  const trimmed = reason.trim();
  if (trimmed.length > 500) {
    return `INVALID_ARGUMENT：提案 reason 不能超过 500 字（当前 ${trimmed.length} 字）`;
  }
  if (decision === 'reject' && trimmed.length === 0) {
    return 'INVALID_ARGUMENT：驳回提案必须说明原因';
  }
  return null;
}

/** 从判断台直接生成 resolve_proposal 命令；仍经命令层写入，不在页面改 state。 */
export function proposalActionCommand(
  proposalId: string,
  decision: ProposalResolutionDecision,
  reason: string,
): Command {
  const trimmed = reason.trim();
  return {
    type: 'resolve_proposal',
    proposalId,
    decision,
    ...(trimmed.length === 0 ? {} : { reason: trimmed }),
  };
}

export interface ProposalDetailView {
  baselineExpired: boolean;
  baselineText: string;
  reProposeHint: string | null;
  diffSummary: string;
  checkSummary: string;
  findings: readonly ProposalCheckFindingSummary[];
  /** 意图展示文本：缺失为「未提供」，过长截断。 */
  intentText: string;
  /** 完整意图（去首尾空白）；缺失为 null，用于 title 不丢信息。 */
  intentFull: string | null;
}

/** 提案详情派生：基线是否过期与 core 同口径（待批且记录 revision 不是当前 revision）。 */
export function proposalDetailView(
  proposal: ProposalRecord,
  currentRevision: number,
): ProposalDetailView {
  const baselineExpired =
    proposal.status === 'proposed' && proposal.projectRevision !== currentRevision;
  const intentText = proposal.intent?.trim() ?? '';
  const intentFull = intentText.length === 0 ? null : intentText;
  return {
    baselineExpired,
    baselineText: `基线 revision ${proposal.baselineRevision}（记录于 revision ${proposal.projectRevision}，当前 revision ${currentRevision}）`,
    reProposeHint: baselineExpired
      ? '基线已过期：批准会被服务端拒绝，请重新提案（rdhub plan propose <计划文件> --reason <原因>）。'
      : null,
    diffSummary: `+${proposal.diff.added} ~${proposal.diff.updated} -${proposal.diff.removed}`,
    checkSummary: `blocking ${proposal.check.blocking} / warning ${proposal.check.warning}`,
    findings: proposal.check.findings,
    intentText: intentSummary(intentFull) ?? '未提供',
    intentFull,
  };
}

/**
 * 最近处理里的提案意图：只有提案裁决（verdict 种类且无工作裁决）才按
 * proposalId 关联；其它事实返回 undefined，不渲染意图标签。
 */
export function resolvedProposalIntent(
  entry: Pick<InboxResolved, 'kind' | 'verdict' | 'entityId'>,
  proposalIntents: ReadonlyMap<string, string | null>,
): string | null | undefined {
  if (entry.kind !== 'verdict' || entry.verdict !== null || entry.entityId === null) {
    return undefined;
  }
  return proposalIntents.get(entry.entityId);
}

/** 提案详情：判断台审查抽屉与变更审阅页共用同一份渲染（理由 / 基线 / diff / 检查发现 / 命令）。 */
export function ProposalDetail({
  proposal,
  currentRevision,
}: {
  proposal: ProposalRecord;
  currentRevision: number;
}) {
  const view = proposalDetailView(proposal, currentRevision);
  return (
    <div className="proposal-detail">
      <div className="proposal-detail-head">
        <div>
          <h3>{proposal.reason}</h3>
          <p className="muted small">
            <code>{proposal.proposalId}</code> · 变更集 <code>{proposal.planId}</code>
          </p>
        </div>
        <div className="proposal-detail-tags">
          <Tag tone="muted">{PROPOSAL_STATUS_LABEL[proposal.status]}</Tag>
          {view.baselineExpired ? <Tag tone="danger">基线过期</Tag> : null}
        </div>
      </div>

      {view.reProposeHint ? <p className="notice notice-warn">{view.reProposeHint}</p> : null}

      <dl className="proposal-meta">
        <div>
          <dt>理由</dt>
          <dd>{proposal.reason}</dd>
        </div>
        <div>
          <dt>意图</dt>
          <dd title={view.intentFull ?? undefined}>{view.intentText}</dd>
        </div>
        <div>
          <dt>基线</dt>
          <dd>{view.baselineText}</dd>
        </div>
        <div>
          <dt>提出</dt>
          <dd>
            {formatDateTime(proposal.proposedAt)} · {proposal.actorId}
          </dd>
        </div>
        <div>
          <dt>命令</dt>
          <dd>{proposal.commands.length} 条</dd>
        </div>
        <div>
          <dt>变更摘要</dt>
          <dd className="proposal-diff-summary">{view.diffSummary}</dd>
        </div>
      </dl>

      <section className="proposal-section">
        <h4>检查发现（{view.checkSummary}）</h4>
        {view.findings.length === 0 ? (
          <p className="muted small">无检查发现</p>
        ) : (
          <ul className="proposal-findings">
            {view.findings.map((finding, index) => (
              <li
                key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                className={`proposal-finding is-${finding.severity}`}
              >
                <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                  {finding.severity === 'blocking' ? '阻塞' : '提醒'}
                </Tag>
                <code>{finding.code}</code>
                {finding.commandIndex === null ? null : (
                  <span className="muted small">第 {finding.commandIndex + 1} 条命令</span>
                )}
                <span>{finding.message}</span>
                {finding.entityId === null ? null : (
                  <code className="proposal-finding-entity">{finding.entityId}</code>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="proposal-section">
        <h4>命令（{proposal.commands.length}）</h4>
        <ol className="proposal-commands">
          {proposal.commands.map((command, index) => (
            <li key={index}>
              <span className="muted small">{index + 1}.</span>
              <code>{command.type}</code>
              <pre className="proposal-command-json">{JSON.stringify(command)}</pre>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

/**
 * 统一错误文案：DomainError / ApiError 都带 code，批量命令失败还带 applied。
 *
 * 阻断原因来自 DomainError.details.blockingReasons；已经出现在 message 里的不重复拼接。
 * 页面只展示错误，不据此修改任何状态。
 */
export function inboxErrorText(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : String(caught);
  const record = caught as { code?: unknown; applied?: unknown } | null;
  const code = caught instanceof DomainError ? caught.code : record?.code;
  const details = caught instanceof DomainError ? caught.details : undefined;
  const blockers = Array.isArray(details?.['blockingReasons'])
    ? (details['blockingReasons'] as unknown[]).map(String)
    : [];
  const missing = blockers.filter((reason) => !message.includes(reason));
  const applied = record?.applied;

  let text = typeof code === 'string' && code.length > 0 ? `${code}：${message}` : message;
  if (missing.length > 0) text += `；阻断原因：${missing.join('；')}`;
  if (typeof applied === 'number' && applied > 0) text += `（已执行 ${applied} 步）`;
  return text;
}

/** 裁决对话框的表单值；与 core 的 WorkVerdictPlanInput 同口径。 */
export interface InboxVerdictForm {
  verdict: WorkVerdictAction;
  reason: string;
  goal: string;
}

/**
 * 裁决对话框的输入校验：只提前给出可读错误，最终仍由 draftWorkVerdictPlan 校验。
 *
 * - 原因必填；
 * - 改向必须给出新目标；
 * - 接受只在 readyToComplete 时可用，并列出阻断原因。
 */
export function verdictFormError(
  form: InboxVerdictForm,
  readyToComplete: boolean,
  blockingReasons: readonly string[] = [],
): string | null {
  if (form.reason.trim().length === 0) return 'INVALID_ARGUMENT：必须说明裁决原因';
  if (form.verdict === 'redirect' && form.goal.trim().length === 0) {
    return 'INVALID_ARGUMENT：改向必须给出新目标（goal）';
  }
  if (form.verdict === 'accept' && !readyToComplete) {
    return `ACCEPTANCE_NOT_MET：验收审查未通过${
      blockingReasons.length === 0
        ? '（存在未知阻断）'
        : `；阻断原因：${blockingReasons.join('；')}`
    }`;
  }
  return null;
}

type InboxResult =
  | {
      kind: 'ready';
      inbox: Inbox;
      /** 与 inbox 同源参数生成的议程：bundle 展开后复用同一 target 的决定简报。 */
      agenda: Agenda;
      /** 未裁决的已记录决定：决定卡只调用既有 resolve_decision。 */
      openDecisions: DecisionRecord[];
      /** proposalId → 意图；只用于最近处理就地展示，不改变 inbox/v1 字段。 */
      proposalIntents: ReadonlyMap<string, string | null>;
    }
  | { kind: 'error'; message: string };

/** 判断台就地关闭动作：工作裁决、风险关闭、提案审查或已记录决定的裁决。 */
type InboxDialog =
  | { kind: 'verdict'; itemId: string }
  | { kind: 'risk'; riskId: string }
  | { kind: 'proposal'; proposalId: string }
  | { kind: 'decision'; decisionId: string; optionKey: string };

function severityTone(severity: InboxSeverity): 'danger' | 'warn' | 'neutral' {
  if (severity === 'blocking') return 'danger';
  if (severity === 'warning') return 'warn';
  return 'neutral';
}

/** 单条事实：只展示 entry 已有字段，并给出实体 / 版本 / 回合跳转与就地关闭动作。 */
function InboxEntryRow({
  entry,
  state,
  inquiry,
  writable,
  onNavigate,
  onOpenSystem,
  onVerdict,
  onCloseRisk,
  onReviewProposal,
  onRunCommands,
}: {
  entry: InboxEntry;
  state: ProjectState;
  /** 问询条目对应的 inquiry/v1 投影；其它条目为 null。 */
  inquiry: InquiryEntry | null;
  writable: boolean;
  onNavigate: PageProps['onNavigate'];
  onOpenSystem: PageProps['onOpenSystem'];
  onVerdict: (itemId: string) => void;
  onCloseRisk: (riskId: string) => void;
  onReviewProposal: (proposalId: string) => void;
  onRunCommands: PageProps['onRunCommands'];
}) {
  const roundItemId = inboxRoundItemId(entry);
  // 只有能落到真实事项的回合 / 验收条目才提供裁决；风险条目提供关闭。
  const verdictItemId =
    entry.type === 'review' ? entry.entityId : entry.type === 'round' ? roundItemId : null;
  const canVerdict = verdictItemId !== null && state.items[verdictItemId] !== undefined;
  const canCloseRisk = entry.type === 'risk' && state.items[entry.entityId] !== undefined;

  const [answering, setAnswering] = useState(false);
  const [answerForm, setAnswerForm] = useState<InquiryAnswerForm>(EMPTY_INQUIRY_ANSWER_FORM);
  const [answerBusy, setAnswerBusy] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);

  const patchAnswer = (value: Partial<InquiryAnswerForm>) => {
    setAnswerForm((current) => ({ ...current, ...value }));
    setAnswerError(null);
  };

  const submitAnswer = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (inquiry === null || answerBusy || !writable) return;
    const invalid = inquiryAnswerFormError(answerForm, inquiry.options);
    if (invalid !== null) {
      setAnswerError(invalid);
      return;
    }
    setAnswerBusy(true);
    setAnswerError(null);
    void (async () => {
      try {
        // 只构造命令；校验、重复回答与下标越界仍由服务端命令层把关。
        await onRunCommands([answerInquiryCommand(inquiry.id, answerForm)]);
        setAnswering(false);
        setAnswerForm(EMPTY_INQUIRY_ANSWER_FORM);
      } catch (caught) {
        setAnswerError(inboxErrorText(caught));
      } finally {
        setAnswerBusy(false);
      }
    })();
  };

  const recommendation = inquiry === null ? null : inquiryRecommendationText(inquiry);

  return (
    <li className={`inbox-entry is-${entry.severity}`}>
      <div className="inbox-entry-head">
        <Tag tone={severityTone(entry.severity)}>{SEVERITY_LABEL[entry.severity]}</Tag>
        <Tag tone="muted">{TYPE_LABEL[entry.type]}</Tag>
        {entry.versionId === null ? (
          <Tag tone="muted">{entry.versionName}</Tag>
        ) : (
          <button
            type="button"
            className="link-button inbox-version-link"
            title="打开该版本的任务台"
            onClick={() => onNavigate('mission', entry.versionId!)}
          >
            {entry.versionName}
          </button>
        )}
        {entry.ageDays === null ? null : (
          <span className="muted small">已停留 {entry.ageDays} 天</span>
        )}
      </div>

      <p className="inbox-entry-message">{entry.message}</p>

      {inquiry === null ? null : (
        <div className="inquiry-card">
          <div className="inbox-entry-head">
            <Tag tone={inquiry.blocking ? 'danger' : 'warn'}>
              {inquiry.blocking ? '阻塞问询' : '非阻塞问询'}
            </Tag>
            <Tag tone="muted">{inquiryScopeText(inquiry)}</Tag>
            <span className="muted small">{inquiryAgeText(inquiry)}</span>
            <span className="muted small">提问者：{inquiry.askedBy}</span>
            <span className="muted small">revision {inquiry.askedRevision}</span>
          </div>
          <p className="inbox-entry-message">{inquiry.question}</p>
          {inquiry.options.length === 0 ? null : (
            <ol className="inquiry-options">
              {inquiry.options.map((option, index) => (
                <li
                  key={`${index}:${option.label}`}
                  className={index === inquiry.recommendationIndex ? 'is-recommended' : undefined}
                >
                  <span>
                    {index}. {option.label}
                  </span>
                  {option.tradeoff === null ? null : (
                    <span className="muted small">（{option.tradeoff}）</span>
                  )}
                  {index === inquiry.recommendationIndex ? <Tag tone="accent">建议</Tag> : null}
                </li>
              ))}
            </ol>
          )}
          {recommendation === null ? null : <p className="muted small">{recommendation}</p>}

          {writable && inquiry.status === 'open' ? (
            answering ? (
              <form className="form-grid" onSubmit={submitAnswer}>
                {inquiry.options.length === 0 ? null : (
                  <label className="field field-wide">
                    <span>选项（可留空改填正文）</span>
                    <select
                      value={answerForm.optionIndex === null ? '' : String(answerForm.optionIndex)}
                      disabled={answerBusy}
                      onChange={(event) =>
                        patchAnswer({
                          optionIndex:
                            event.target.value === '' ? null : Number(event.target.value),
                        })
                      }
                    >
                      <option value="">（不选选项）</option>
                      {inquiry.options.map((option, index) => (
                        <option key={`${index}:${option.label}`} value={index}>
                          {index}. {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="field field-wide">
                  <span>自由回答</span>
                  <textarea
                    rows={2}
                    value={answerForm.text}
                    disabled={answerBusy}
                    placeholder="选项与正文至少填一个"
                    onChange={(event) => patchAnswer({ text: event.target.value })}
                  />
                </label>
                <label className="field field-wide">
                  <span>
                    原因<em className="required">必填</em>
                  </span>
                  <textarea
                    rows={2}
                    value={answerForm.reason}
                    disabled={answerBusy}
                    placeholder="为什么这样回答…"
                    onChange={(event) => patchAnswer({ reason: event.target.value })}
                  />
                </label>
                {answerError === null ? null : (
                  <p className="notice notice-warn">{answerError}</p>
                )}
                <div className="inbox-entry-actions">
                  <button type="submit" className="primary" disabled={answerBusy}>
                    {answerBusy ? '提交中…' : '提交回答'}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={answerBusy}
                    onClick={() => {
                      setAnswering(false);
                      setAnswerError(null);
                    }}
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : (
              <div className="inbox-entry-actions">
                <button type="button" className="primary" onClick={() => setAnswering(true)}>
                  回答问询
                </button>
              </div>
            )
          ) : null}
        </div>
      )}

      <div className="inbox-entry-links">
        {entry.type === 'proposal' ? (
          <>
            <span className="muted small">提案：</span>
            <code>{entry.entityId}</code>
          </>
        ) : (
          <>
            <span className="muted small">实体：</span>
            <EntityLink
              state={state}
              id={entry.entityId}
              onNavigate={onNavigate}
              onOpenSystem={onOpenSystem}
            />
          </>
        )}
        {roundItemId === null ? null : (
          <button type="button" className="link-button" onClick={() => onNavigate('work', roundItemId)}>
            打开工作回合
          </button>
        )}
        {entry.type === 'delivery' && entry.versionId !== null ? (
          <button
            type="button"
            className="link-button"
            title="打开该版本的交付审查与裁决面板"
            onClick={() => onNavigate('mission', entry.versionId!)}
          >
            进入版本任务台
          </button>
        ) : null}
      </div>

      <p className="inbox-entry-hint">关闭：{entry.closeHint}</p>

      {writable && entry.type === 'proposal' ? (
        <div className="inbox-entry-actions">
          <button
            type="button"
            className="primary"
            onClick={() => onReviewProposal(entry.entityId)}
          >
            审查提案
          </button>
        </div>
      ) : null}

      {writable && (canVerdict || canCloseRisk) ? (
        <div className="inbox-entry-actions">
          {canVerdict ? (
            <button type="button" className="primary" onClick={() => onVerdict(verdictItemId)}>
              裁决
            </button>
          ) : null}
          {canCloseRisk ? (
            <button type="button" className="ghost" onClick={() => onCloseRisk(entry.entityId)}>
              关闭风险
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="inbox-entry-meta muted small">
        <code>{entry.sourceId}</code>
        {entry.since === null ? <span>无时间锚点</span> : <span>起始：{formatDateTime(entry.since)}</span>}
      </div>
    </li>
  );
}

/** 一条最近处理事实：只展示核心已归类的字段与实体跳转。 */
function InboxResolvedRow({
  entry,
  state,
  proposalIntent,
  onNavigate,
  onOpenSystem,
}: {
  entry: InboxResolved;
  state: ProjectState;
  /** 关联提案的意图；undefined 表示不是提案事实（不渲染），null 表示提案未提供意图。 */
  proposalIntent: string | null | undefined;
  onNavigate: PageProps['onNavigate'];
  onOpenSystem: PageProps['onOpenSystem'];
}) {
  return (
    <li className={`inbox-resolved-entry is-${entry.kind}`}>
      <div className="inbox-resolved-head">
        <Tag tone="muted">{RESOLVED_LABEL[entry.kind]}</Tag>
        {entry.verdict === null ? null : <Tag tone="neutral">{entry.verdict}</Tag>}
        <span className="muted small">revision {entry.revision}</span>
        <span className="muted small">{formatDateTime(entry.occurredAt)}</span>
      </div>
      <p className="inbox-resolved-message">{entry.message}</p>
      <div className="inbox-entry-links">
        {entry.entityId === null ? (
          <span className="muted small">无关联实体</span>
        ) : (
          <>
            <span className="muted small">实体：</span>
            <EntityLink
              state={state}
              id={entry.entityId}
              onNavigate={onNavigate}
              onOpenSystem={onOpenSystem}
            />
          </>
        )}
        {entry.planId === null ? null : <code>{entry.planId}</code>}
        {proposalIntent === undefined ? null : (
          <span className="muted small" title={proposalIntent ?? undefined}>
            意图：{intentSummary(proposalIntent) ?? '未提供'}
          </span>
        )}
      </div>
    </li>
  );
}

const VERDICT_LABEL: Record<WorkVerdictAction, string> = {
  accept: '接受',
  rework: '打回',
  redirect: '改向',
};

const VERDICT_ORDER: readonly WorkVerdictAction[] = ['accept', 'rework', 'redirect'];

/**
 * 工作裁决对话框：输入裁决 / 原因 /（改向的）新目标。
 *
 * 命令全部由 core 的 draftWorkVerdictPlan 生成，经 onRunCommands 写入；
 * 页面只负责输入、错误展示与提交，不直接改 state。
 */
function VerdictDialog({
  state,
  itemId,
  onClose,
  onRunCommands,
}: {
  state: ProjectState;
  itemId: string;
  onClose: () => void;
  onRunCommands: PageProps['onRunCommands'];
}) {
  const item = state.items[itemId];
  const reviewResult = useMemo<
    { kind: 'ready'; review: WorkReview } | { kind: 'error'; message: string }
  >(() => {
    try {
      const episode = buildWorkEpisode(state, itemId, { generatedAt: state.project.updatedAt });
      return { kind: 'ready', review: episode.outcome.review };
    } catch (caught) {
      return { kind: 'error', message: inboxErrorText(caught) };
    }
  }, [state, itemId]);

  const review = reviewResult.kind === 'ready' ? reviewResult.review : null;
  const ready = review?.readyToComplete === true;
  const blockingReasons = review?.blockingReasons ?? [];

  const [verdict, setVerdict] = useState<WorkVerdictAction>(ready ? 'accept' : 'rework');
  const [reason, setReason] = useState('');
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    reviewResult.kind === 'error' ? reviewResult.message : null,
  );

  const submit = () => {
    if (busy || reviewResult.kind === 'error') return;
    const form: InboxVerdictForm = { verdict, reason, goal };
    const invalid = verdictFormError(form, ready, blockingReasons);
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const commands: Command[] = draftWorkVerdictPlan(state, itemId, {
          verdict,
          reason,
          ...(verdict === 'redirect' ? { goal } : {}),
        });
        await onRunCommands(commands);
        onClose();
      } catch (caught) {
        setError(inboxErrorText(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card modal-card-wide"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="modal-head">
          <h2>裁决：{item?.name ?? itemId}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <p className="muted small inbox-dialog-note">
          命令由 core 的 draftWorkVerdictPlan 生成，经 onRunCommands 写入。
        </p>

        {reviewResult.kind === 'error' ? (
          <p className="notice notice-warn">{reviewResult.message}</p>
        ) : (
          <p className={ready ? 'notice notice-ok' : 'notice notice-warn'}>
            {ready
              ? '验收审查可完成：接受会提交 complete_node。'
              : `验收审查未通过：${
                  blockingReasons.length === 0 ? '存在未知阻断' : blockingReasons.join('；')
                }`}
          </p>
        )}

        <div className="form-grid">
          <div className="field field-wide">
            <span>裁决</span>
            <div className="inbox-verdict-options">
              {VERDICT_ORDER.map((value) => (
                <label key={value} className="inbox-verdict-option">
                  <input
                    type="radio"
                    name="inbox-verdict"
                    value={value}
                    checked={verdict === value}
                    disabled={value === 'accept' && !ready}
                    onChange={() => {
                      setVerdict(value);
                      setError(null);
                    }}
                  />
                  <span>{VERDICT_LABEL[value]}</span>
                  {value === 'accept' && !ready ? (
                    <span className="muted small">（仅 readyToComplete 时可用）</span>
                  ) : null}
                </label>
              ))}
            </div>
          </div>
          <label className="field field-wide">
            <span>
              原因<em className="required">必填</em>
            </span>
            <textarea
              rows={3}
              value={reason}
              placeholder="为什么接受 / 打回 / 改向…"
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          {verdict === 'redirect' ? (
            <label className="field field-wide">
              <span>
                新目标<em className="required">必填</em>
              </span>
              <input
                type="text"
                value={goal}
                placeholder="改向后的目标"
                onChange={(event) => setGoal(event.target.value)}
              />
            </label>
          ) : null}
        </div>

        {error ? <p className="notice notice-warn">{error}</p> : null}

        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || reviewResult.kind === 'error'}
          >
            {busy ? '提交中…' : `提交${VERDICT_LABEL[verdict]}`}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * 风险关闭对话框：复用 shared 的 riskCloseError / riskCloseCommands。
 *
 * 固定先提交验收（review）再 complete_node；失败时展示 code 与已执行步数。
 */
function RiskCloseDialog({
  state,
  riskId,
  onClose,
  onRunCommands,
}: {
  state: ProjectState;
  riskId: string;
  onClose: () => void;
  onRunCommands: PageProps['onRunCommands'];
}) {
  const risk = state.items[riskId];
  const evidenceCount = risk?.evidence.length ?? 0;
  const [conclusion, setConclusion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (busy) return;
    const invalid = riskCloseError(evidenceCount, conclusion);
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        await onRunCommands(riskCloseCommands(riskId, conclusion));
        onClose();
      } catch (caught) {
        setError(inboxErrorText(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card modal-card-wide"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="modal-head">
          <h2>关闭风险：{risk?.name ?? riskId}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <p className="muted small inbox-dialog-note">
          先提交验收（review），再以结论完成；任一步失败会保留错误上的已执行步数。
        </p>
        <div className="form-grid">
          <label className="field field-wide">
            <span>
              关闭结论
              {evidenceCount === 0 ? <em className="required">必填</em> : null}
            </span>
            <textarea
              rows={3}
              value={conclusion}
              placeholder="例如：评估后接受风险，影响可控"
              onChange={(event) => setConclusion(event.target.value)}
            />
            <span className="field-hint">
              {evidenceCount > 0
                ? `已有 ${evidenceCount} 份证据，结论可留空`
                : '当前没有证据，必须填写明确结论'}
            </span>
          </label>
        </div>
        {error ? <p className="notice notice-warn">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? '提交中…' : '关闭风险'}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * 提案审查抽屉：复用 ProposalDetail 展示理由 / 基线 / diff / 检查发现，
 * 批准或驳回都只生成 resolve_proposal 命令并经 onRunCommands 写入；
 * 成功后由工作区刷新让条目从待批消失并进入最近处理，失败展示服务端原因。
 */
function ProposalReviewDrawer({
  state,
  proposalId,
  writable,
  onClose,
  onRunCommands,
}: {
  state: ProjectState;
  proposalId: string;
  writable: boolean;
  onClose: () => void;
  onRunCommands: PageProps['onRunCommands'];
}) {
  const result = useMemo<
    { kind: 'ready'; proposal: ProposalRecord } | { kind: 'error'; message: string }
  >(() => {
    try {
      const proposal = projectProposals(state).find((entry) => entry.proposalId === proposalId);
      if (proposal === undefined) {
        return { kind: 'error', message: `NODE_NOT_FOUND：提案不存在：${proposalId}` };
      }
      return { kind: 'ready', proposal };
    } catch (caught) {
      return { kind: 'error', message: inboxErrorText(caught) };
    }
  }, [state, proposalId]);

  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<ProposalResolutionDecision | null>(null);
  const [error, setError] = useState<string | null>(
    result.kind === 'error' ? result.message : null,
  );

  const submit = (decision: ProposalResolutionDecision) => {
    if (busy !== null || result.kind === 'error') return;
    const invalid = proposalActionError(decision, reason);
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    setBusy(decision);
    setError(null);
    void (async () => {
      try {
        await onRunCommands([proposalActionCommand(proposalId, decision, reason)]);
        onClose();
      } catch (caught) {
        setError(inboxErrorText(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  return (
    <div className="modal-backdrop proposal-drawer-backdrop" onClick={onClose}>
      <aside
        className="proposal-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="提案审查"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="proposal-drawer-head">
          <div>
            <span className="muted small">提案审查</span>
            <h2>{result.kind === 'ready' ? result.proposal.reason : proposalId}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        {result.kind === 'error' ? (
          <p className="notice notice-warn">{result.message}</p>
        ) : (
          <>
            <ProposalDetail proposal={result.proposal} currentRevision={state.project.revision} />
            {writable ? (
              <div className="proposal-action-form">
                <label className="field">
                  <span>
                    裁决原因<em className="required">驳回时必填</em>
                  </span>
                  <textarea
                    rows={3}
                    value={reason}
                    placeholder="批准可选填写原因；驳回必须说明原因…"
                    onChange={(event) => {
                      setReason(event.target.value);
                      setError(null);
                    }}
                  />
                </label>
                <div className="proposal-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy !== null}
                    onClick={() => submit('approve')}
                  >
                    {busy === 'approve' ? '批准中…' : '批准提案'}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy !== null}
                    onClick={() => submit('reject')}
                  >
                    {busy === 'reject' ? '驳回中…' : '驳回提案'}
                  </button>
                </div>
              </div>
            ) : (
              <p className="notice notice-warn">只读成员可以查看提案详情，但不能批准或驳回。</p>
            )}
          </>
        )}

        {error ? <p className="notice notice-warn">{error}</p> : null}
      </aside>
    </div>
  );
}

/**
 * 决定卡里的命令清单：完整命令保留在 title / JSON，列表只给短标签。
 */
function DecisionCommandList({ commands }: { commands: readonly Command[] }) {
  if (commands.length === 0) {
    return <p className="muted small">无命令（只记录选择）</p>;
  }
  return (
    <ul className="decision-option-commands">
      {commands.map((command, index) => (
        <li key={index}>
          <code>{commandLabel(command)}</code>
          <span className="muted small" title={JSON.stringify(command)}>
            {JSON.stringify(command)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * 已记录、未裁决的决定：选项按可逆 / 无命令 / 不可逆分组。
 * 可逆选项给「裁决」入口；不可逆只显示「转提案」，不生成任何新命令。
 */
function OpenDecisionCard({
  decision,
  writable,
  onResolve,
}: {
  decision: DecisionRecord;
  writable: boolean;
  onResolve: (decisionId: string, optionKey: string) => void;
}) {
  const groups = groupDecisionOptions(decision);
  return (
    <article className="decision-card">
      <header className="decision-card-head">
        <Tag tone="warn">{DECISION_STATUS_LABEL[decision.status]}</Tag>
        <strong>{decision.title ?? decision.question ?? decision.decisionId}</strong>
        <code>{decision.decisionId}</code>
      </header>
      {decision.title !== null && decision.question !== null ? (
        <p className="decision-card-question">{decision.question}</p>
      ) : null}
      <p className="muted small">
        原因：{decision.reason} · 记录 r{decision.projectRevision} · 基准 r{decision.baseRevision}
        {decision.recommendation === null ? '' : ` · 记录时推荐 ${decision.recommendation}`}
      </p>
      {groups.map((group) => (
        <section className="decision-option-group" key={group.tone}>
          <h5>{group.label}</h5>
          <ul>
            {group.options.map((option) => (
              <li className={`decision-option is-${group.tone}`} key={option.key}>
                <div className="decision-option-head">
                  <strong>{option.label}</strong>
                  <code>{option.key}</code>
                  {option.tradeoff === null ? null : (
                    <span className="muted small">权衡：{option.tradeoff}</span>
                  )}
                </div>
                <DecisionCommandList commands={option.commands} />
                <div className="inbox-entry-actions">
                  {group.tone === 'irreversible' ? (
                    <span
                      className="decision-option-note"
                      title="不可逆选项不能直接裁决：请转成提案，由人批准后再应用"
                    >
                      转提案
                    </span>
                  ) : writable ? (
                    <button
                      type="button"
                      className="primary"
                      onClick={() => onResolve(decision.decisionId, option.key)}
                    >
                      裁决
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </article>
  );
}

/**
 * 同源决定简报：事实、选项、推荐、提示与草案合同都来自 core 的 decision-context/v1。
 * 页面只排版与分组，不重算规则。
 */
function DecisionContextPanel({ context }: { context: DecisionContext }) {
  const optionGroups = groupAgendaOptions(context.options);
  return (
    <div className="decision-context">
      <p className="muted small">
        {context.schemaVersion} · revision {context.revision} · 目标{' '}
        {context.target?.ref ?? '（无）'} · {contextTruncationSummary(context)}
      </p>
      {context.question === null ? null : (
        <p className="decision-context-question">{context.question}</p>
      )}

      <section className="decision-context-section">
        <h4>
          事实 <span className="muted small">{context.facts.length}/{context.truncation.facts.total}</span>
        </h4>
        {context.facts.length === 0 ? (
          <p className="muted small">（无）</p>
        ) : (
          <ul className="decision-facts">
            {context.facts.map((fact) => (
              <li key={fact.ref} className={`decision-fact is-${fact.severity}`}>
                <div className="decision-fact-head">
                  <code>{fact.ref}</code>
                  <Tag tone={severityTone(fact.severity)}>{SEVERITY_LABEL[fact.severity]}</Tag>
                  <Tag tone="muted">{TYPE_LABEL[fact.type]}</Tag>
                  <span className="muted small">{fact.versionName}</span>
                </div>
                <p>{fact.message}</p>
                <p className="muted small">关闭：{fact.closeHint}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="decision-context-section">
        <h4>
          选项 <span className="muted small">{context.options.length}/{context.truncation.options.total}</span>
        </h4>
        {optionGroups.length === 0 ? (
          <p className="muted small">（无）</p>
        ) : (
          optionGroups.map((group) => (
            <div className="decision-option-group" key={group.tone}>
              <h5>{group.label}</h5>
              <ul>
                {group.options.map((option) => (
                  <li className={`decision-option is-${group.tone}`} key={option.ref}>
                    <div className="decision-option-head">
                      <strong>{option.label}</strong>
                      <code>{option.ref}</code>
                    </div>
                    <p className="decision-option-command">
                      {option.command === null ? (
                        <span className="muted small">{option.note ?? '缺参数'}</span>
                      ) : (
                        <code>{option.command}</code>
                      )}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>

      <section className="decision-context-section">
        <h4>推荐</h4>
        {context.recommendation === null ? (
          <p className="muted small">无：{context.recommendationReason ?? '没有可推荐选项'}</p>
        ) : (
          <p>
            <strong>{context.recommendation.label}</strong> →{' '}
            <code>{context.recommendation.command}</code>
            <span className="muted small">（{context.recommendationReason}）</span>
          </p>
        )}
      </section>

      {context.priorDecisions.length === 0 ? null : (
        <section className="decision-context-section">
          <h4>
            既有决定{' '}
            <span className="muted small">
              {context.priorDecisions.length}/{context.truncation.priorDecisions.total}
            </span>
          </h4>
          <ul className="decision-prior-list">
            {context.priorDecisions.map((decision) => (
              <li key={decision.ref}>
                <code>{decision.ref}</code>
                <Tag tone="muted">{decision.status}</Tag>
                <span>{decision.title ?? decision.question ?? ''}</span>
                <span className="muted small">
                  选项 {decision.optionCount} 条 · r{decision.projectRevision}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {context.openInquiries.length === 0 && context.openProposals.length === 0 ? null : (
        <section className="decision-context-section">
          <h4>开放问询 / 提案</h4>
          <ul className="decision-prior-list">
            {context.openInquiries.map((inquiry) => (
              <li key={inquiry.ref}>
                <code>{inquiry.ref}</code>
                <Tag tone={inquiry.blocking ? 'danger' : 'muted'}>
                  {inquiry.blocking ? '阻塞问询' : '问询'}
                </Tag>
                <span>{inquiry.question}</span>
              </li>
            ))}
            {context.openProposals.map((proposal) => (
              <li key={proposal.ref}>
                <code>{proposal.ref}</code>
                <Tag tone="muted">提案</Tag>
                <span>{proposal.reason}</span>
                <span className="muted small">命令 {proposal.commandCount} 条</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="decision-context-section">
        <h4>
          提示（启发式）{' '}
          <span className="muted small">{context.hints.length}/{context.truncation.hints.total}</span>
        </h4>
        <ul className="decision-hints">
          {context.hints.map((hint) => (
            <li key={hint.code}>
              <Tag tone="muted">heuristic</Tag>
              <span>{hint.message}</span>
            </li>
          ))}
        </ul>
      </section>

      <details className="decision-contract">
        <summary>
          草案合同 <span className="muted small">{context.draftContract.schemaVersion}</span>
        </summary>
        <dl className="proposal-meta">
          <div>
            <dt>基线</dt>
            <dd>r{context.draftContract.baseRevision}</dd>
          </div>
          <div>
            <dt>必填</dt>
            <dd>{context.draftContract.required.join(' / ')}（title 或 question 至少一个）</dd>
          </div>
          <div>
            <dt>选项字段</dt>
            <dd>{context.draftContract.optionFields.join(' / ')}</dd>
          </div>
          <div>
            <dt>上限</dt>
            <dd>
              选项 {context.draftContract.limits.options} · 单选项命令{' '}
              {context.draftContract.limits.optionCommands} · 总命令{' '}
              {context.draftContract.limits.totalCommands}
            </dd>
          </div>
          <div>
            <dt>引用</dt>
            <dd>{context.draftContract.references.join('、') || '（无）'}</dd>
          </div>
          <div>
            <dt>说明</dt>
            <dd>{context.draftContract.note}</dd>
          </div>
        </dl>
      </details>
    </div>
  );
}

/**
 * 一个 agenda bundle：摘要始终可见，展开后显示同一 target 的决定简报与
 * 已记录未裁决决定的决定卡。
 */
function DecisionBundleCard({
  bundle,
  state,
  versionId,
  versionQa,
  writable,
  openDecisions,
  onResolve,
}: {
  bundle: AgendaBundle;
  state: ProjectState;
  versionId: string;
  versionQa: readonly VersionQa[];
  writable: boolean;
  openDecisions: readonly DecisionRecord[];
  onResolve: (decisionId: string, optionKey: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const contextResult = useMemo<
    { kind: 'ready'; context: DecisionContext } | { kind: 'error'; message: string } | null
  >(() => {
    // 折叠时不重算：决定简报只在展开后生成。
    if (!expanded) return null;
    try {
      return {
        kind: 'ready',
        context: buildDecisionContext(state, {
          target: `${bundle.target.kind}:${bundle.target.id}`,
          ...(versionId.length === 0 ? {} : { version: versionId }),
          ...(versionQa.length === 0 ? {} : { versionQa }),
        }),
      };
    } catch (caught) {
      return { kind: 'error', message: inboxErrorText(caught) };
    }
  }, [state, bundle, versionId, versionQa, expanded]);
  const related = openDecisions.filter((decision) =>
    decisionMatchesContextTarget(decision, bundle.target),
  );

  return (
    <article className={`decision-bundle is-${bundle.severity}`}>
      <header className="decision-bundle-head">
        <div className="decision-bundle-title">
          <Tag tone={severityTone(bundle.severity)}>{SEVERITY_LABEL[bundle.severity]}</Tag>
          <Tag tone="muted">{TYPE_LABEL[bundle.type]}</Tag>
          <strong>{bundle.title}</strong>
        </div>
        <button type="button" className="ghost" onClick={() => setExpanded((value) => !value)}>
          {expanded ? '收起简报' : '展开简报'}
        </button>
      </header>
      <p className="muted small">
        target {bundle.target.kind}:{bundle.target.id} · 条目 {bundle.entries.length}/
        {bundle.entryTotal} · 选项 {bundle.options.length}/{bundle.optionTotal} · 推荐{' '}
        {bundle.recommended?.label ?? '无'}
      </p>

      {!expanded || contextResult === null ? null : contextResult.kind === 'error' ? (
        <p className="notice notice-warn">{contextResult.message}</p>
      ) : (
        <DecisionContextPanel context={contextResult.context} />
      )}

      {!expanded ? null : related.length === 0 ? (
        <p className="muted small">该 bundle 没有未裁决的已记录决定。</p>
      ) : (
        related.map((decision) => (
          <OpenDecisionCard
            key={decision.decisionId}
            decision={decision}
            writable={writable}
            onResolve={onResolve}
          />
        ))
      )}
    </article>
  );
}

/**
 * 已记录决定的裁决对话框：
 * 只提交既有的 resolve_decision 与所选选项自带命令，二者作为同一批原子提交。
 */
function DecisionResolveDialog({
  state,
  decisionId,
  optionKey,
  onClose,
  onReload,
}: {
  state: ProjectState;
  decisionId: string;
  optionKey: string;
  onClose: () => void;
  onReload: PageProps['onReload'];
}) {
  const decision = projectDecisions(state).find((entry) => entry.decisionId === decisionId) ?? null;
  const option = decision?.options.find((entry) => entry.key === optionKey) ?? null;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tone = option === null ? 'empty' : optionTone(option.commands);

  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (busy || decision === null || option === null) return;
    if (tone === 'irreversible') {
      setError('APPROVAL_REQUIRED：不可逆选项只能转提案，不能直接裁决');
      return;
    }
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      setError('INVALID_ARGUMENT：必须说明裁决原因');
      return;
    }
    if (trimmed.length > 500) {
      setError(`INVALID_ARGUMENT：裁决原因不能超过 500 字（当前 ${trimmed.length} 字）`);
      return;
    }
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const commands: Command[] = [
          {
            type: 'resolve_decision',
            decisionId: decision.decisionId,
            optionKey: option.key,
            reason: trimmed,
          },
          ...option.commands,
        ];
        // 同一批提交：decision.resolved 与选项命令一起成功或一起失败。
        await api.commandBatch(state.project.id, { commands });
        await onReload();
        onClose();
      } catch (caught) {
        setError(inboxErrorText(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card modal-card-wide"
        onClick={(event) => event.stopPropagation()}
        onSubmit={submit}
      >
        <div className="modal-head">
          <h2>
            裁决：{decision?.title ?? decision?.question ?? decisionId}
          </h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        {decision === null || option === null ? (
          <p className="notice notice-warn">决定或选项已不存在：请刷新后重试。</p>
        ) : (
          <>
            <p className="muted small inbox-dialog-note">
              提交 resolve_decision 与所选选项命令（同一批原子）；不可逆选项只能转提案。
            </p>
            <div className="decision-resolve-summary">
              <div>
                <span className="muted small">选项</span>
                <strong>
                  {option.key}：{option.label}
                </strong>
              </div>
              <div>
                <span className="muted small">将执行的命令</span>
                <span>{commandListLabel(option.commands)}</span>
              </div>
              {option.tradeoff === null ? null : (
                <p className="muted small">权衡：{option.tradeoff}</p>
              )}
            </div>
            <label className="field field-wide">
              <span>
                裁决原因<em className="required">必填</em>
              </span>
              <textarea
                rows={3}
                value={reason}
                disabled={busy}
                placeholder="为什么选择这个选项…"
                onChange={(event) => {
                  setReason(event.target.value);
                  setError(null);
                }}
              />
            </label>
          </>
        )}
        {error ? <p className="notice notice-warn">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || decision === null || option === null || tone === 'irreversible'}
          >
            {busy ? '提交中…' : '提交裁决'}
          </button>
        </div>
      </form>
    </div>
  );
}


export function InboxPage({
  workspace,
  me,
  query,
  onQuery,
  onNavigate,
  onOpenSystem,
  onRunCommands,
  onReload,
}: PageProps) {
  const state = workspace.service.state;
  // 与 buildInbox 的默认范围一致：项目锚点版本只是历史容器，不作为交付版本筛选。
  const versions = useMemo(
    () => allVersionViews(workspace).filter((version) => version.id !== state.project.rootId),
    [workspace, state.project.rootId],
  );
  const [versionId, setVersionId] = useState('');
  const [dialog, setDialog] = useState<InboxDialog | null>(null);
  const writable = canWrite(me.role);

  // 版本 Q&A 是独立于项目状态的数据：一次取全量，由核心按版本与年龄过滤。
  const projectId = state.project.id;
  const [versionQa, setVersionQa] = useState<VersionQa[]>([]);
  const [qaError, setQaError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setQaError(null);
    void api
      .listVersionQa(projectId)
      .then((rows) => {
        if (!cancelled) setVersionQa(rows);
      })
      .catch((caught) => {
        if (cancelled) return;
        setVersionQa([]);
        setQaError(inboxErrorText(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const result = useMemo<InboxResult>(() => {
    try {
      const options = {
        // 与 CLI 一致：注入 project.updatedAt，同一 revision 输出稳定。
        generatedAt: state.project.updatedAt,
        ...(versionQa.length === 0 ? {} : { versionQa }),
        ...(versionId.length === 0 ? {} : { version: versionId }),
      };
      const inbox = buildInbox(state, options);
      const agenda = buildAgenda(state, options);
      // 最近处理里的提案裁决只带 proposalId；按同一投影补意图，不改 inbox 字段。
      const proposalIntents = new Map(
        projectProposals(state).map((proposal) => [proposal.proposalId, proposal.intent ?? null]),
      );
      const openDecisions = projectDecisions(state).filter(
        (decision) => decision.status === 'open',
      );
      return { kind: 'ready', inbox, agenda, openDecisions, proposalIntents };
    } catch (caught) {
      return { kind: 'error', message: inboxErrorText(caught) };
    }
  }, [state, versionId, versionQa]);

  const inbox = result.kind === 'ready' ? result.inbox : null;
  const agenda = result.kind === 'ready' ? result.agenda : null;
  const openDecisions = result.kind === 'ready' ? result.openDecisions : [];
  const proposalIntents = result.kind === 'ready' ? result.proposalIntents : null;
  // 不属于任何 bundle 的未裁决决定也要可见：决定卡不因议程为空而消失。
  const bundleDecisionIds = new Set(
    (agenda?.bundles ?? []).flatMap((bundle) =>
      openDecisions
        .filter((decision) => decisionMatchesContextTarget(decision, bundle.target))
        .map((decision) => decision.decisionId),
    ),
  );
  const unboundDecisions = openDecisions.filter(
    (decision) => !bundleDecisionIds.has(decision.decisionId),
  );
  const groups = useMemo(() => (inbox ? groupInboxEntries(inbox.entries) : []), [inbox]);
  // 问询卡片复用 inquiry/v1 投影补结构化字段；不按入口 message 反解析。
  const inquiryEntries = useMemo(
    () => new Map(openInquiries(state, state.project.updatedAt).map((entry) => [entry.id, entry])),
    [state],
  );
  const currentVersion = versions.find((version) => version.id === versionId) ?? null;

  return (
    <>
      <PageHeader
        page="inbox"
        query={query}
        onQuery={onQuery}
        searchable={false}
        actions={
          <label className="brief-picker">
            <span>版本</span>
            <select
              value={versionId}
              disabled={versions.length === 0}
              onChange={(event) => setVersionId(event.target.value)}
            >
              <option value="">全部版本</option>
              {versions.map((version) => (
                <option key={version.id} value={version.id}>
                  {version.name}
                </option>
              ))}
            </select>
          </label>
        }
        note={inbox ? `revision ${inbox.revision}` : undefined}
      />

      <div className="page-body inbox-page">
        {qaError ? <p className="notice notice-warn">版本 Q&A 读取失败：{qaError}</p> : null}
        {versions.length === 0 ? (
          <section className="mission-empty">
            <h2>还没有版本</h2>
            <p className="muted">先在版本页新建版本；判断台只聚合现有版本的事实，不会凭空生成条目。</p>
          </section>
        ) : result.kind === 'error' ? (
          <p className="notice notice-warn">{result.message}</p>
        ) : inbox ? (
          <>
            <div className="brief-meta inbox-summary">
              <span>
                共 {inbox.total} 条
                {inbox.truncated ? `，当前显示前 ${inbox.entries.length} 条` : ''}
              </span>
              {INBOX_SEVERITIES.map((severity) => (
                <span key={severity}>
                  {SEVERITY_LABEL[severity]} {inbox.counts.bySeverity[severity]}
                </span>
              ))}
              {INBOX_ENTRY_TYPES.map((type) => (
                <span key={type}>
                  {TYPE_LABEL[type]} {inbox.counts.byType[type]}
                </span>
              ))}
              <span>范围：{currentVersion ? currentVersion.name : '全部版本'}</span>
              <span>生成于：{formatDateTime(inbox.generatedAt)}</span>
              <span>协议：{inbox.schemaVersion}</span>
            </div>

            {agenda !== null && agenda.bundles.length > 0 ? (
              <section className="inbox-group decision-bundles">
                <header className="inbox-group-head">
                  <h2>决定 bundle</h2>
                  <span className="muted small">
                    {agenda.bundles.length}/{agenda.bundleTotal} 个 · 条目{' '}
                    {agenda.counts.bundled}/{agenda.counts.total} · 展开看同源简报
                  </span>
                </header>
                {agenda.bundleTruncated ? (
                  <p className="muted small">
                    bundle 已截断：{agenda.bundles.length}/{agenda.bundleTotal}（CLI 可用 --limit 调整）
                  </p>
                ) : null}
                <div className="decision-bundle-list">
                  {agenda.bundles.map((bundle) => (
                    <DecisionBundleCard
                      key={bundle.bundleId}
                      bundle={bundle}
                      state={state}
                      versionId={versionId}
                      versionQa={versionQa}
                      writable={writable}
                      openDecisions={openDecisions}
                      onResolve={(decisionId, optionKey) =>
                        setDialog({ kind: 'decision', decisionId, optionKey })
                      }
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {unboundDecisions.length > 0 ? (
              <section className="inbox-group">
                <header className="inbox-group-head">
                  <h2>未裁决决定</h2>
                  <span className="muted small">
                    {unboundDecisions.length} 条 · 不属于当前 bundle · 只调用 resolve_decision
                  </span>
                </header>
                <div className="decision-bundle-list">
                  {unboundDecisions.map((decision) => (
                    <OpenDecisionCard
                      key={decision.decisionId}
                      decision={decision}
                      writable={writable}
                      onResolve={(decisionId, optionKey) =>
                        setDialog({ kind: 'decision', decisionId, optionKey })
                      }
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {inbox.entries.length === 0 ? (
              <section className="mission-empty">
                <h2>没有待判断事实</h2>
                <p className="muted">
                  {currentVersion
                    ? `版本「${currentVersion.name}」当前没有需要判断的条目；切换回全部版本可查看其它版本。`
                    : '当前所有活跃版本都没有待判断条目；出现对齐发现、待裁决回合、开放风险、待验收或依赖阻塞时会自动汇总到这里。'}
                </p>
              </section>
            ) : (
              groups.map((group) => (
                <section className="inbox-group" key={group.severity}>
                  <header className="inbox-group-head">
                    <h2>{SEVERITY_LABEL[group.severity]}</h2>
                    <span className="muted small">
                      {group.entries.length} 条 · {SEVERITY_NOTE[group.severity]}
                    </span>
                  </header>
                  {group.entries.length === 0 ? (
                    <p className="mission-empty-line">（无）</p>
                  ) : (
                    <ul className="inbox-entries">
                      {group.entries.map((entry) => (
                        <InboxEntryRow
                          key={entry.entityId}
                          entry={entry}
                          state={state}
                          inquiry={inquiryEntries.get(entry.entityId) ?? null}
                          writable={writable}
                          onNavigate={onNavigate}
                          onOpenSystem={onOpenSystem}
                          onVerdict={(itemId) => setDialog({ kind: 'verdict', itemId })}
                          onCloseRisk={(riskId) => setDialog({ kind: 'risk', riskId })}
                          onReviewProposal={(proposalId) =>
                            setDialog({ kind: 'proposal', proposalId })
                          }
                          onRunCommands={onRunCommands}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              ))
            )}

            <section className="inbox-group inbox-resolved">
              <header className="inbox-group-head">
                <h2>最近处理</h2>
                <span className="muted small">
                  {inbox.resolved.length} 条 · revision 倒序 · 从事件流回读
                </span>
              </header>
              {inbox.resolved.length === 0 ? (
                <p className="mission-empty-line">
                  （无：事件流里还没有裁决 / 回流 / 完成 / 重开事实）
                </p>
              ) : (
                <ul className="inbox-resolved-list">
                  {inbox.resolved.map((entry) => (
                    <InboxResolvedRow
                      key={`${entry.kind}:${entry.eventId}`}
                      entry={entry}
                      state={state}
                      proposalIntent={
                        proposalIntents === null
                          ? undefined
                          : resolvedProposalIntent(entry, proposalIntents)
                      }
                      onNavigate={onNavigate}
                      onOpenSystem={onOpenSystem}
                    />
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : null}
      </div>

      {dialog?.kind === 'verdict' ? (
        <VerdictDialog
          state={state}
          itemId={dialog.itemId}
          onClose={() => setDialog(null)}
          onRunCommands={onRunCommands}
        />
      ) : null}
      {dialog?.kind === 'risk' ? (
        <RiskCloseDialog
          state={state}
          riskId={dialog.riskId}
          onClose={() => setDialog(null)}
          onRunCommands={onRunCommands}
        />
      ) : null}
      {dialog?.kind === 'proposal' ? (
        <ProposalReviewDrawer
          key={dialog.proposalId}
          state={state}
          proposalId={dialog.proposalId}
          writable={writable}
          onClose={() => setDialog(null)}
          onRunCommands={onRunCommands}
        />
      ) : null}
      {dialog?.kind === 'decision' ? (
        <DecisionResolveDialog
          key={`${dialog.decisionId}:${dialog.optionKey}`}
          state={state}
          decisionId={dialog.decisionId}
          optionKey={dialog.optionKey}
          onClose={() => setDialog(null)}
          onReload={onReload}
        />
      ) : null}
    </>
  );
}
