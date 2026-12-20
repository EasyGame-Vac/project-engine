import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CHALLENGE_EVIDENCE_LIMIT,
  CHALLENGE_METHODS,
  CHALLENGE_OUTCOMES,
  DomainError,
  FINDING_RESOLUTIONS,
  VERIFICATION_ATTEMPT_MAX_LENGTH,
  VERIFICATION_DRAFT_INTENT_LIMIT,
  VERIFICATION_DRAFT_OPERATION_LIMIT,
  VERIFICATION_EVIDENCE_LIMIT,
  VERIFICATION_PROPOSAL_REASON_LIMIT,
  VERIFICATION_REASON_MAX_LENGTH,
  buildAuditContext,
  buildAuditProposalCommand,
  buildCaptureContext,
  buildCaptureProposalCommand,
  buildChallenge,
  buildCompletionPolicy,
  buildJudgment,
  buildReviewPacket,
  buildVerification,
  buildVerificationProposalCommand,
  changesForItem,
  createSystemContext,
  isItemActive,
  listGoals,
  listProgressRecords,
  type BuildAuditProposalResult,
  type BuildCaptureProposalResult,
  type BuildVerificationProposalResult,
  type CaptureContext,
  type Command,
  type CommandContext,
  type GoalRecord,
  type ItemReadModel,
  type ProjectState,
  type ProposalRecord,
  type VerificationMethod,
  type VerificationOutcome,
  type WorkAssignment,
} from '@project-engine/core';
import { DetailBar } from '../components/DetailBar';
import { NodeDialog } from '../components/NodeDialog';
import { Tag } from '../components/Pills';
import { createGoalProgressResolver } from '../lib/goal-progress';
import { api } from '../lib/api';
import { ProposalDetail, inboxErrorText } from './Inbox';
import {
  acceptProposal,
  itemPreReviewProposals,
  proposalCurrentFacts,
  proposalResolutionCommand,
  proposalReviewViews,
  reviewsAppliedSince,
} from './proposal';
import {
  CHANGE_EMPTY_TEXT,
  changeErrorText,
  changeFileText,
  changeFormError,
  changeStatsText,
  recordChangeCommand,
  shortCommit,
  type ChangeForm,
} from './changes';
import {
  FINDING_RESOLUTION_LABEL,
  emptyFindingResolutionForm,
  findingResolutionFormError,
  findingResolutionLabel,
  itemFindingListView,
  resolveFindingCommand,
  type FindingFormContext,
  type FindingResolutionForm,
  type FindingView,
} from './findings';
import {
  AUDIT_CRITERION_STATUS_LABEL,
  AUDIT_HINT_LABEL,
  auditArtifactSummary,
  auditDraftPreviewText,
  groupAuditCriteria,
  groupAuditHints,
  parseAuditDraftText,
} from './audit';
import {
  CAPTURE_WINDOW_EMPTY_TEXT,
  captureChangeLine,
  captureDraftPreviewText,
  captureEmptyStates,
  captureErrorText,
  captureProposalView,
  captureRecordMeta,
  captureTurnView,
  captureWindowSummary,
  parseCaptureDraftText,
  parseCaptureSince,
} from './capture';
import {
  CHALLENGE_METHOD_LABEL,
  CHALLENGE_OUTCOME_LABEL,
  challengeCriterionViews,
  challengeFormError,
  challengeRecordCommand,
  createReviewSubmitLock,
  emptyChallengeForm,
  reviewErrorText,
  reviewHistoryView,
  REVIEW_FINDING_STATUS_LABEL,
  reviewFindingKindLabel,
  type ChallengeForm,
} from './review';
import {
  inquiryAgeText,
  inquiryAnsweredText,
  inquiryListEmptyText,
  inquiryOptionsText,
  inquiryRecommendationText,
  inquiryScopeText,
  itemInquiries,
} from './inquiry';
import {
  EMPTY_ROUND_CLOSE_FORM,
  EMPTY_ROUND_FINISH_FORM,
  EMPTY_ROUND_OPEN_FORM,
  buildRoundPackageView,
  closeRoundCommand,
  openRoundCommand,
  previewRoundFinishProposal,
  roundErrorText,
  roundFinishPreviewView,
  roundFinishProposalCommands,
  type RoundCloseForm,
  type RoundFinishForm,
  type RoundFinishPreview,
  type RoundOpenForm,
  type RoundPackageView,
  type RoundView,
} from './round';
import {
  CHECK_OUTCOME_LABEL,
  canWrite,
  checkDetails,
  checkOutputSummary,
  copyText,
  type PageProps,
} from './shared';
import {
  VERIFICATION_METHOD_OPTIONS,
  VERIFICATION_OUTCOME_OPTIONS,
  emptyVerificationForm,
  groupVerificationHints,
  groupVerificationCriteria,
  parseVerificationDraftText,
  verificationCriterionViews,
  verificationCountsText,
  verificationDraftPreviewText,
  verificationErrorText,
  verificationFormError,
  type VerificationForm,
} from './verification';
import {
  completionCloseCommands,
  completionOutcomeLabel,
  completionOutcomeTone,
  completionPolicySourceText,
  completionPolicySummaryText,
  completionRequirementLabel,
} from './completion';
import {
  assignmentErrorText,
  assignmentJsonText,
  assignmentStaleText,
  assignmentSummaryLines,
  assignmentTemplateText,
  buildItemAssignment,
  newSubmissionProposalId,
  parseSubmissionText,
  previewItemSubmission,
  submissionPreviewView,
  submissionTextPreview,
  type SubmissionPreview,
} from './assignment';
import {
  WITNESS_FORM_LIMITS_TEXT,
  witnessBindCommand,
  witnessBindingText,
  witnessClearCommand,
  witnessCriterionViews,
  witnessEmptyText,
  witnessErrorText,
  witnessFormError,
  witnessFormFromView,
  witnessLatestText,
  witnessRunCommand,
  witnessStatus,
  witnessStatusLabel,
  witnessStatusTone,
  type WitnessCriterionView,
  type WitnessForm,
} from './witness';

function flatten(node: ItemReadModel): ItemReadModel[] {
  return [node, ...node.children.flatMap(flatten)];
}

/** 提案 id 只需在项目内唯一；随机片段避免同一毫秒内重复。 */
function newAuditProposalId(): string {
  return `proposal:web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 收工提案与核对提案分开前缀，便于在提案列表里区分来源。 */
function newCaptureProposalId(): string {
  return `proposal:web-capture-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 验证提案单独前缀：与直接记账的验证记录区分来源。 */
function newVerificationProposalId(): string {
  return `proposal:web-verification-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function stamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function percent(value: number | null): string {
  return value === null ? '未估算' : `${Math.round(value * 100)}%`;
}

/**
 * 单条发现的展示与处置表单。
 *
 * 发现字段全部来自 core finding/v1 投影；这里只维护输入与提交状态，
 * 成功后交给工作区刷新重新投影，不做乐观更新。
 */
function FindingDispositionRow({
  entry,
  writable,
  context,
  onRunCommands,
}: {
  entry: FindingView;
  writable: boolean;
  context: FindingFormContext;
  onRunCommands: (commands: readonly Command[]) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<FindingResolutionForm>(emptyFindingResolutionForm);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const criterion = (context.criteria ?? []).find((item) => item.id === entry.criterionId);
  const evidenceOptions = (context.evidence ?? []).filter((evidence) =>
    criterion === undefined ? false : criterion.evidenceIds.includes(evidence.id),
  );
  const changeOptions = context.changes ?? [];

  const patch = (value: Partial<FindingResolutionForm>) => {
    setForm((current) => ({ ...current, ...value }));
    setError(null);
    setNotice(null);
  };

  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (!writable || busy) return;
    const invalid = findingResolutionFormError(form, {
      ...context,
      criterionId: entry.criterionId,
    });
    if (invalid !== null) {
      setError(invalid);
      setNotice(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        await onRunCommands([resolveFindingCommand(entry.findingId, form)]);
        setEditing(false);
        setForm(emptyFindingResolutionForm());
        setNotice('已提交处置；发现与工作区以服务端刷新后的结果为准。');
      } catch (caught) {
        setError(reviewErrorText(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  const targetText =
    entry.targetLabels.length === 0 ? '（无目标）' : entry.targetLabels.join(' · ');
  const changesText =
    entry.changesSinceFinding.length === 0
      ? '发现后无改动'
      : `${entry.changesSinceFinding.length} 条：${entry.changesSinceFinding
          .map((change) => shortCommit(change.commit))
          .join('、')}`;

  return (
    <li className={`finding-row finding-row-${entry.state}`}>
      <div className="finding-head">
        <Tag
          tone={
            entry.status === 'fail'
              ? 'danger'
              : entry.status === 'blocked'
                ? 'warn'
                : 'neutral'
          }
        >
          {entry.statusLabel}
        </Tag>
        <Tag tone={entry.state === 'open' ? 'warn' : 'ok'}>{entry.stateLabel}</Tag>
        <strong>
          {entry.criterionDescription ?? `未知条件（${entry.criterionId}）`}
        </strong>
        <code className="finding-id">{entry.findingId}</code>
      </div>
      <p className="muted small">
        来源审查 {entry.sourceReviewLabel} · revision {entry.reviewRevision} ·{' '}
        {stamp(entry.recordedAt)} · 类型 {entry.kindLabel}
      </p>
      <p>{entry.note.trim().length === 0 ? '（无说明）' : entry.note}</p>
      <p className="muted small">
        目标：{targetText} · 发现后的改动：{changesText}
      </p>
      {entry.latestResolution === null ? null : (
        <p className="muted small">
          最新处置：{findingResolutionLabel(entry.latestResolution.resolution)} ·{' '}
          {entry.latestResolution.reason ?? '（未记录原因）'}
          {entry.latestResolution.reviewAt === null
            ? ''
            : ` · 复核日期 ${entry.latestResolution.reviewAt}`}
          {entry.finding.resolutions.length <= 1
            ? ''
            : ` · 历史 ${entry.finding.resolutions.length} 次`}
        </p>
      )}
      {writable ? (
        <button
          type="button"
          className="ghost"
          disabled={busy}
          onClick={() => {
            setEditing((value) => !value);
            setError(null);
            setNotice(null);
          }}
        >
          {editing ? '收起处置' : entry.state === 'open' ? '处置发现' : '重新处置'}
        </button>
      ) : null}
      {editing && writable ? (
        <form className="evo-form finding-form" onSubmit={submit}>
          <div className="form-row">
            <label>
              处置结论
              <select
                value={form.resolution}
                disabled={busy}
                onChange={(event) =>
                  patch({ resolution: event.target.value as FindingResolutionForm['resolution'] })
                }
              >
                <option value="">选择处置结论…</option>
                {FINDING_RESOLUTIONS.map((value) => (
                  <option key={value} value={value}>
                    {FINDING_RESOLUTION_LABEL[value]}
                  </option>
                ))}
              </select>
            </label>
            {form.resolution === 'deferred' ? (
              <label>
                复核日期
                <input
                  type="date"
                  value={form.reviewAt}
                  disabled={busy}
                  onChange={(event) => patch({ reviewAt: event.target.value })}
                />
              </label>
            ) : null}
          </div>
          <label>
            原因<em className="required">必填</em>
            <textarea
              rows={2}
              value={form.reason}
              disabled={busy}
              placeholder="说明处置依据（去空白后 1–2000 字）"
              onChange={(event) => patch({ reason: event.target.value })}
            />
          </label>
          <div className="form-row">
            <label>
              证据目标（可选）
              <select
                value={form.evidenceId}
                disabled={busy || evidenceOptions.length === 0}
                onChange={(event) => patch({ evidenceId: event.target.value })}
              >
                <option value="">（不指定证据）</option>
                {evidenceOptions.map((evidence) => (
                  <option key={evidence.id} value={evidence.id}>
                    证据 {evidence.uri}（{evidence.id}）
                  </option>
                ))}
              </select>
            </label>
            <label>
              改动目标（可选）
              <select
                value={form.changeId}
                disabled={busy || changeOptions.length === 0}
                onChange={(event) => patch({ changeId: event.target.value })}
              >
                <option value="">（不指定改动）</option>
                {changeOptions.map((change) => (
                  <option key={change.changeId} value={change.changeId}>
                    改动 {shortCommit(change.commit)}（{change.changeId}）
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-row">
            <button type="submit" disabled={busy}>
              {busy ? '提交中…' : '提交处置'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setError(null);
                setNotice(null);
              }}
            >
              取消
            </button>
          </div>
        </form>
      ) : null}
      {error === null ? null : <p className="notice notice-warn">{error}</p>}
      {notice === null ? null : <p className="notice notice-ok">{notice}</p>}
    </li>
  );
}

/**
 * 反证记录表单：字段只做输入与本地校验，写入统一经 commandBatch。
 * 成功后刷新工作区重新读 challenge/v1 投影，不做乐观更新。
 */
function ChallengeRecordForm({
  projectId,
  itemId,
  criterionId,
  evidence,
  onReload,
}: {
  projectId: string;
  itemId: string;
  criterionId: string;
  evidence: readonly { id: string; uri: string }[];
  onReload: () => Promise<void>;
}) {
  const [form, setForm] = useState<ChallengeForm>(() => emptyChallengeForm(criterionId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lock = useRef(createReviewSubmitLock());

  const patch = (next: Partial<ChallengeForm>) => {
    setForm((current) => ({ ...current, ...next }));
    setError(null);
    setNotice(null);
  };

  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (busy || !lock.current.tryLock()) return;
    const invalid = challengeFormError(form, {
      criteria: [{ id: criterionId }],
      evidence,
    });
    if (invalid !== null) {
      lock.current.unlock();
      setError(invalid);
      setNotice(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        const command = challengeRecordCommand(itemId, form);
        await api.commandBatch(projectId, { commands: [command] });
        await onReload();
        setForm(emptyChallengeForm(criterionId));
        setNotice('已记录反证；覆盖与历史以刷新后的结果为准。');
      } catch (caught) {
        setError(reviewErrorText(caught));
      } finally {
        lock.current.unlock();
        setBusy(false);
      }
    })();
  };

  return (
    <form className="evo-form finding-form challenge-form" onSubmit={submit}>
      <div className="form-row">
        <label>
          方法<em className="required">必填</em>
          <select
            value={form.method}
            disabled={busy}
            onChange={(event) =>
              patch({ method: event.target.value as ChallengeForm['method'] })
            }
          >
            <option value="">选择反证方法…</option>
            {CHALLENGE_METHODS.map((method) => (
              <option key={method} value={method}>
                {CHALLENGE_METHOD_LABEL[method]}
              </option>
            ))}
          </select>
        </label>
        <label>
          结论<em className="required">必填</em>
          <select
            value={form.outcome}
            disabled={busy}
            onChange={(event) =>
              patch({ outcome: event.target.value as ChallengeForm['outcome'] })
            }
          >
            <option value="">选择结论…</option>
            {CHALLENGE_OUTCOMES.map((outcome) => (
              <option key={outcome} value={outcome}>
                {CHALLENGE_OUTCOME_LABEL[outcome]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        尝试<em className="required">必填</em>
        <textarea
          rows={2}
          value={form.attempt}
          disabled={busy}
          placeholder="做了什么尝试（去空白后 1–2000 字）"
          onChange={(event) => patch({ attempt: event.target.value })}
        />
      </label>
      <label>
        原因<em className="required">必填</em>
        <textarea
          rows={2}
          value={form.reason}
          disabled={busy}
          placeholder="说明为何得出该结论（去空白后 1–2000 字）"
          onChange={(event) => patch({ reason: event.target.value })}
        />
      </label>
      <div className="challenge-evidence-field">
        <span className="muted small">
          证据（可选，最多 {CHALLENGE_EVIDENCE_LIMIT} 条）
        </span>
        {evidence.length === 0 ? (
          <span className="muted small">（该事项还没有证据）</span>
        ) : (
          <div className="challenge-evidence-list">
            {evidence.map((item) => {
              const checked = form.evidenceIds.includes(item.id);
              return (
                <label key={item.id} className="challenge-evidence-option">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={(event) =>
                      patch({
                        evidenceIds: event.target.checked
                          ? [...form.evidenceIds.filter((id) => id !== item.id), item.id]
                          : form.evidenceIds.filter((id) => id !== item.id),
                      })
                    }
                  />
                  证据 {item.uri}（{item.id}）
                </label>
              );
            })}
          </div>
        )}
      </div>
      <div className="form-row">
        <button type="submit" disabled={busy}>
          {busy ? '提交中…' : '提交反证'}
        </button>
      </div>
      {error === null ? null : <p className="notice notice-warn">{error}</p>}
      {notice === null ? null : <p className="notice notice-ok">{notice}</p>}
    </form>
  );
}

/**
 * 验证记录表单：字段只做输入与本地校验，写入统一经页面命令入口。
 * 成功后由命令入口刷新工作区重新读 verification/v1 投影，不做乐观更新。
 */
function VerificationRecordForm({
  itemId,
  criterionId,
  evidence,
  onSubmit,
}: {
  itemId: string;
  criterionId: string;
  evidence: readonly { id: string; uri: string }[];
  onSubmit: (commands: readonly Command[]) => Promise<void>;
}) {
  const [form, setForm] = useState<VerificationForm>(() => emptyVerificationForm(criterionId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lock = useRef(createReviewSubmitLock());

  const patch = (next: Partial<VerificationForm>) => {
    setForm((current) => ({ ...current, ...next }));
    setError(null);
    setNotice(null);
  };

  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (busy || !lock.current.tryLock()) return;
    const invalid = verificationFormError(form, {
      criteria: [{ id: criterionId }],
      evidence,
    });
    if (invalid !== null) {
      lock.current.unlock();
      setError(invalid);
      setNotice(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const evidenceIds = form.evidenceIds.map((id) => id.trim());
    const command: Command = {
      type: 'record_verification',
      itemId,
      criterionId: form.criterionId.trim(),
      method: form.method as VerificationMethod,
      outcome: form.outcome as VerificationOutcome,
      attempt: form.attempt.trim(),
      reason: form.reason.trim(),
      ...(evidenceIds.length === 0 ? {} : { evidenceIds }),
    };
    void (async () => {
      try {
        await onSubmit([command]);
        setForm(emptyVerificationForm(criterionId));
        setNotice('已记录验证；台账与独立性以服务端刷新后的结果为准。');
      } catch (caught) {
        setError(verificationErrorText(caught));
      } finally {
        lock.current.unlock();
        setBusy(false);
      }
    })();
  };

  return (
    <form className="evo-form finding-form challenge-form" onSubmit={submit}>
      <div className="form-row">
        <label>
          方法<em className="required">必填</em>
          <select
            value={form.method}
            disabled={busy}
            onChange={(event) =>
              patch({ method: event.target.value as VerificationForm['method'] })
            }
          >
            <option value="">选择验证方法…</option>
            {VERIFICATION_METHOD_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          结论<em className="required">必填</em>
          <select
            value={form.outcome}
            disabled={busy}
            onChange={(event) =>
              patch({ outcome: event.target.value as VerificationForm['outcome'] })
            }
          >
            <option value="">选择结论…</option>
            {VERIFICATION_OUTCOME_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        尝试<em className="required">必填</em>
        <textarea
          rows={2}
          value={form.attempt}
          disabled={busy}
          placeholder={`做了什么尝试（去空白后 1–${VERIFICATION_ATTEMPT_MAX_LENGTH} 字）`}
          onChange={(event) => patch({ attempt: event.target.value })}
        />
      </label>
      <label>
        原因<em className="required">必填</em>
        <textarea
          rows={2}
          value={form.reason}
          disabled={busy}
          placeholder={`说明为何得出该结论（去空白后 1–${VERIFICATION_REASON_MAX_LENGTH} 字）`}
          onChange={(event) => patch({ reason: event.target.value })}
        />
      </label>
      <div className="challenge-evidence-field">
        <span className="muted small">
          证据（可选，最多 {VERIFICATION_EVIDENCE_LIMIT} 条）
        </span>
        {evidence.length === 0 ? (
          <span className="muted small">（该事项还没有证据）</span>
        ) : (
          <div className="challenge-evidence-list">
            {evidence.map((item) => {
              const checked = form.evidenceIds.includes(item.id);
              return (
                <label key={item.id} className="challenge-evidence-option">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    onChange={(event) =>
                      patch({
                        evidenceIds: event.target.checked
                          ? [...form.evidenceIds.filter((id) => id !== item.id), item.id]
                          : form.evidenceIds.filter((id) => id !== item.id),
                      })
                    }
                  />
                  证据 {item.uri}（{item.id}）
                </label>
              );
            })}
          </div>
        )}
      </div>
      <div className="form-row">
        <button type="submit" disabled={busy}>
          {busy ? '提交中…' : '提交验证'}
        </button>
      </div>
      {error === null ? null : <p className="notice notice-warn">{error}</p>}
      {notice === null ? null : <p className="notice notice-ok">{notice}</p>}
    </form>
  );
}

/**
 * 见证绑定表单：绑定 / 清除都只构造 set_criterion_witness，经 onRunCommands 写入。
 * 非法输入在本地报错，不构造请求；Web 不执行任何命令，运行只给可复制的 CLI。
 */
function WitnessBindingForm({
  nodeId,
  entry,
  onSubmit,
}: {
  nodeId: string;
  entry: WitnessCriterionView;
  onSubmit: (commands: readonly Command[]) => Promise<void>;
}) {
  const [form, setForm] = useState<WitnessForm>(() => witnessFormFromView(entry));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const patch = (next: Partial<WitnessForm>) => {
    setForm((current) => ({ ...current, ...next }));
    setError(null);
    setNotice(null);
  };

  const run = (commands: readonly Command[], success: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        await onSubmit(commands);
        setNotice(success);
      } catch (caught) {
        setError(
          caught instanceof DomainError
            ? `${caught.code}：${caught.message}`
            : witnessErrorText(caught),
        );
      } finally {
        setBusy(false);
      }
    })();
  };

  const bind = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (busy) return;
    const invalid = witnessFormError(form);
    if (invalid !== null) {
      setError(invalid);
      setNotice(null);
      return;
    }
    let command: Command;
    try {
      command = witnessBindCommand(nodeId, entry.criterionId, form);
    } catch (caught) {
      setError(witnessErrorText(caught));
      setNotice(null);
      return;
    }
    run([command], '已绑定见证；最近结果以刷新后的服务端投影为准。');
  };

  const clear = () => {
    if (busy || entry.command === null) return;
    let command: Command;
    try {
      command = witnessClearCommand(nodeId, entry.criterionId);
    } catch (caught) {
      setError(witnessErrorText(caught));
      setNotice(null);
      return;
    }
    run([command], '已清除见证绑定；历史检查仍保留。');
  };

  return (
    <form className="evo-form finding-form witness-form" onSubmit={bind}>
      <label>
        见证命令<em className="required">必填</em>
        <textarea
          rows={2}
          value={form.command}
          disabled={busy}
          placeholder="例如 pnpm test（只在本地执行，Web 不运行）"
          onChange={(event) => patch({ command: event.target.value })}
        />
      </label>
      <div className="form-row">
        <label>
          期望退出码
          <input
            inputMode="numeric"
            value={form.expectedExitCode}
            disabled={busy}
            placeholder="0（默认）"
            onChange={(event) => patch({ expectedExitCode: event.target.value })}
          />
        </label>
        <label>
          超时（毫秒）
          <input
            inputMode="numeric"
            value={form.timeoutMs}
            disabled={busy}
            placeholder="120000（默认）"
            onChange={(event) => patch({ timeoutMs: event.target.value })}
          />
        </label>
      </div>
      <p className="muted small">{WITNESS_FORM_LIMITS_TEXT}</p>
      <div className="form-row">
        <button type="submit" disabled={busy}>
          {busy ? '提交中…' : '绑定见证'}
        </button>
        <button
          type="button"
          className="ghost"
          disabled={busy || entry.command === null}
          onClick={clear}
        >
          清除见证
        </button>
      </div>
      {error === null ? null : <p className="notice notice-warn">{error}</p>}
      {notice === null ? null : <p className="notice notice-ok">{notice}</p>}
    </form>
  );
}

/** 单轮展示：状态、窗口事实与关闭摘要全部来自 round/v1 视图，不在页面重判。 */
function RoundCard({ round }: { round: RoundView }) {
  return (
    <div className="round-card">
      <div className="finding-head">
        <Tag tone={round.status === 'open' ? 'ok' : 'neutral'}>{round.statusLabel}</Tag>
        <strong>{round.roundId}</strong>
        <span className="muted small">
          开启 r{round.openedRevision} · {stamp(round.openedAt)}
        </span>
      </div>
      <p className="muted small">意图：{round.intent}</p>
      <p className="muted small">原因：{round.reason}</p>
      <p className="muted small">
        窗口 {round.window.rangeText} · {round.window.stateText} · 事实 {round.window.total} 条
      </p>
      {round.window.activeFacts.length === 0 ? (
        <p className="muted small">窗口内还没有计数事实。</p>
      ) : (
        <p className="muted small">
          {round.window.activeFacts.map((fact) => `${fact.label} ${fact.count}`).join(' · ')}
        </p>
      )}
      {round.close === null ? null : (
        <p className="muted small">
          关闭 r{round.close.closedRevision} · {stamp(round.close.closedAt)}：
          {round.close.summary}（{round.close.reason}）
        </p>
      )}
    </div>
  );
}

/**
 * 推进回合分节：回合包、契约 / 作业单摘要、下一步命令与开 / 关 / 收口表单。
 *
 * 回合、契约、作业单与收口提案全部来自 core（buildRound / roundStart /
 * roundFinishProposalCommand）；页面只做展示与输入。收口确认后只提交一条
 * record_proposal，不批准、不应用、不执行任何内嵌命令。
 */
function RoundPanel({
  itemId,
  revision,
  state,
  context,
  view,
  projectionError,
  writable,
  onRunCommands,
}: {
  itemId: string;
  revision: number;
  state: ProjectState;
  context: CommandContext;
  view: RoundPackageView | null;
  projectionError: string | null;
  writable: boolean;
  onRunCommands: (commands: readonly Command[]) => Promise<void>;
}) {
  const [openForm, setOpenForm] = useState<RoundOpenForm>(EMPTY_ROUND_OPEN_FORM);
  const [closeForm, setCloseForm] = useState<RoundCloseForm>(EMPTY_ROUND_CLOSE_FORM);
  const [finishForm, setFinishForm] = useState<RoundFinishForm>(EMPTY_ROUND_FINISH_FORM);
  const [finishPreview, setFinishPreview] = useState<RoundFinishPreview | null>(null);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [finishNotice, setFinishNotice] = useState<string | null>(null);
  const [finishSubmitting, setFinishSubmitting] = useState(false);
  const finishLock = useRef(createReviewSubmitLock());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const patchOpen = (next: Partial<RoundOpenForm>) => {
    setOpenForm((current) => ({ ...current, ...next }));
    setError(null);
    setNotice(null);
  };

  const patchClose = (next: Partial<RoundCloseForm>) => {
    setCloseForm((current) => ({ ...current, ...next }));
    setError(null);
    setNotice(null);
  };

  const patchFinish = (next: Partial<RoundFinishForm>) => {
    setFinishForm((current) => ({ ...current, ...next }));
    setFinishPreview(null);
    setFinishError(null);
    setFinishNotice(null);
  };

  const run = (build: () => readonly Command[], success: string, reset: () => void) => {
    if (busy) return;
    let commands: readonly Command[];
    try {
      commands = build();
    } catch (caught) {
      setError(roundErrorText(caught));
      setNotice(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        await onRunCommands(commands);
        reset();
        setNotice(success);
      } catch (caught) {
        setError(roundErrorText(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  const submitOpen = (event: { preventDefault(): void }) => {
    event.preventDefault();
    run(
      () => [openRoundCommand(itemId, openForm)],
      '已开启回合；窗口与事实以刷新后的投影为准。',
      () => setOpenForm(EMPTY_ROUND_OPEN_FORM),
    );
  };

  const submitClose = (event: { preventDefault(): void }) => {
    event.preventDefault();
    run(
      () => [closeRoundCommand(itemId, closeForm)],
      '已关闭回合；最近关闭与事实以刷新后的投影为准。',
      () => setCloseForm(EMPTY_ROUND_CLOSE_FORM),
    );
  };

  /** 预演收口：直接调用 core roundFinishProposalCommand，不写库、不执行内嵌命令。 */
  const previewFinish = () => {
    if (finishSubmitting) return;
    try {
      const preview = previewRoundFinishProposal(state, itemId, finishForm, context);
      setFinishPreview(preview);
      if (preview.result.ok) {
        setFinishError(null);
      } else {
        const codes = [...new Set(preview.result.findings.map((finding) => finding.code))];
        setFinishError(
          codes.length === 0 ? '预览未通过' : `预览未通过：${codes.join(' / ')}`,
        );
      }
      setFinishNotice(null);
    } catch (caught) {
      setFinishPreview(null);
      setFinishError(roundErrorText(caught));
      setFinishNotice(null);
    }
  };

  /** 确认收口：只提交预演得到的一条 record_proposal；批准 / 应用仍在预审提案。 */
  const submitFinish = () => {
    if (busy || finishSubmitting || !writable) return;
    const preview = finishPreview;
    if (preview === null || !preview.result.ok) return;
    if (preview.revision !== revision) {
      setFinishError(
        `revision 已从 ${preview.revision} 前进到 ${revision}，请重新预演`,
      );
      return;
    }
    if (!finishLock.current.tryLock()) return;
    const commands = roundFinishProposalCommands(preview);
    if (commands.length !== 1 || commands[0]?.type !== 'record_proposal') {
      finishLock.current.unlock();
      setFinishError('收口提案必须且只能提交一条 record_proposal');
      return;
    }
    const proposalId = preview.result.proposalId;
    setFinishSubmitting(true);
    setFinishError(null);
    setFinishNotice(null);
    void (async () => {
      try {
        await onRunCommands(commands);
        setFinishNotice(
          `已提交提案 ${proposalId}；批准与应用在「预审提案」中进行，Web 不执行内嵌命令。`,
        );
        setFinishPreview(null);
        setFinishForm(EMPTY_ROUND_FINISH_FORM);
      } catch (caught) {
        setFinishError(roundErrorText(caught));
      } finally {
        finishLock.current.unlock();
        setFinishSubmitting(false);
      }
    })();
  };

  const open = view?.open ?? null;
  const finishView =
    finishPreview === null ? null : roundFinishPreviewView(finishPreview.result);

  return (
    <div className="panel">
      <div className="between">
        <h2>推进回合</h2>
        <span className="muted small">
          {view === null
            ? `round/v1 · revision ${revision}`
            : `${view.schemaVersion} · revision ${view.revision}`}
        </span>
      </div>
      <p className="muted small">
        回合、契约、作业单摘要与下一步命令来自 core 的 round/v1 / round-start/v1 投影；
        收口提案由 roundFinishProposalCommand 构建，确认后只提交一条 record_proposal，
        不在页面重算规则、不批准、不应用、不执行内嵌命令。
      </p>

      {projectionError === null ? null : (
        <p className="notice notice-warn">{projectionError}</p>
      )}
      {view === null ? (
        <p className="muted small">回合投影不可用。</p>
      ) : (
        <>
          {view.empty ? (
            <p className="muted small">
              该事项还没有回合：开启一轮后，窗口内的事实会在这里计数。
            </p>
          ) : (
            <>
              {open === null ? (
                <p className="muted small">当前没有开放回合。</p>
              ) : (
                <RoundCard round={open} />
              )}
              {view.latestClosed === null ? (
                <p className="muted small">还没有已关闭回合。</p>
              ) : (
                <RoundCard round={view.latestClosed} />
              )}
              <p className="muted small">
                已关闭回合共 {view.closedTotal} 个（各节最多 {view.limit} 条）。
              </p>
            </>
          )}

          <h4>契约（{view.contract.statusText}）</h4>
          {!view.contract.hasContract ? (
            <p className="muted small">尚未记录回合契约。</p>
          ) : (
            <>
              <p className="muted small">意图：{view.contract.intent ?? '（无）'}</p>
              <p className="muted small">
                契约：{view.contract.contractId ?? '（未知）'} · revision{' '}
                {view.contract.revision ?? '?'}
                {view.contract.recordedAt === null
                  ? ''
                  : ` · ${stamp(view.contract.recordedAt)}`}
              </p>
              <p className="muted small">
                停止条件：
                {view.contract.stopConditions.length === 0
                  ? '无'
                  : view.contract.stopConditions.join('、')}
              </p>
              <p className="muted small">
                假设：
                {view.contract.assumptions.length === 0
                  ? '无'
                  : view.contract.assumptions.join('、')}
              </p>
            </>
          )}
          <p className="muted small">
            blocking 偏差：
            {view.contract.blocking.total === 0
              ? '无'
              : `${view.contract.blocking.total} 条（${view.contract.readyText}）`}
          </p>
          {view.contract.blocking.entries.length === 0 ? null : (
            <ul className="finding-list">
              {view.contract.blocking.entries.map((deviation) => (
                <li key={`${deviation.code}-${deviation.entityId}`} className="muted small">
                  <code>{deviation.code}</code> {deviation.message}
                  {deviation.acknowledged
                    ? `（已确认：${deviation.ackReason ?? '无理由'}）`
                    : '（未确认）'}
                </li>
              ))}
            </ul>
          )}
          {view.contract.blocking.truncatedText === null ? null : (
            <p className="muted small">{view.contract.blocking.truncatedText}</p>
          )}

          <h4>作业单摘要</h4>
          <p className="muted small">
            裁决 {view.assignment.verdict}：{view.assignment.verdictReason} ·{' '}
            {view.assignment.readyText} · 条件 {view.assignment.criteria} · 缺口{' '}
            {view.assignment.gaps} · 检查 {view.assignment.checks} · 提交操作{' '}
            {view.assignment.submissionOperations}
          </p>
          <p className="muted small">
            阻断原因 {view.assignment.blockingReasons.entries.length}/
            {view.assignment.blockingReasons.total}：
            {view.assignment.blockingReasons.entries.length === 0
              ? '无'
              : view.assignment.blockingReasons.entries.join('；')}
          </p>
          {view.assignment.blockingReasons.truncatedText === null ? null : (
            <p className="muted small">{view.assignment.blockingReasons.truncatedText}</p>
          )}
          <p className="muted small">
            未决问题 {view.assignment.openQuestions.entries.length}/
            {view.assignment.openQuestions.total}：
            {view.assignment.openQuestions.entries.length === 0 ? '无' : ''}
          </p>
          {view.assignment.openQuestions.entries.length === 0 ? null : (
            <ul className="finding-list">
              {view.assignment.openQuestions.entries.map((question) => (
                <li
                  key={`${question.source}:${question.id}:${question.entityId}`}
                  className="muted small"
                >
                  [{question.source}] {question.question}（entity={question.entityId}）
                </li>
              ))}
            </ul>
          )}
          {view.assignment.openQuestions.truncatedText === null ? null : (
            <p className="muted small">{view.assignment.openQuestions.truncatedText}</p>
          )}

          <h4>下一步命令</h4>
          {view.next.length === 0 ? (
            <p className="muted small">没有下一步命令。</p>
          ) : (
            <ul className="finding-list">
              {view.next.map((line) => (
                <li key={line} className="muted small">
                  <code>{line}</code>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small">以上命令只作提示，Web 不执行任何内嵌命令。</p>
        </>
      )}

      {!writable ? (
        <p className="muted small">
          只读成员可以查看回合与预演收口提案，不能开启、关闭或提交提案。
        </p>
      ) : null}
      {view === null ? (
        <p className="muted small">回合投影不可用时不能提交回合命令。</p>
      ) : open === null ? (
        writable ? (
          <form className="evo-form" onSubmit={submitOpen}>
            <h4>开启回合</h4>
            <div className="form-row">
              <label>
                意图<em className="required">必填</em>
                <input
                  value={openForm.intent}
                  disabled={busy}
                  placeholder="这一轮要做什么"
                  onChange={(event) => patchOpen({ intent: event.target.value })}
                />
              </label>
              <label>
                原因<em className="required">必填</em>
                <input
                  value={openForm.reason}
                  disabled={busy}
                  placeholder="为什么开启这一轮"
                  onChange={(event) => patchOpen({ reason: event.target.value })}
                />
              </label>
            </div>
            <div className="form-row">
              <button type="submit" disabled={busy}>
                {busy ? '提交中…' : '开启回合'}
              </button>
            </div>
          </form>
        ) : null
      ) : (
        <>
          {writable ? (
            <form className="evo-form" onSubmit={submitClose}>
              <h4>关闭回合 {open.roundId}</h4>
              <div className="form-row">
                <label>
                  摘要<em className="required">必填</em>
                  <textarea
                    rows={2}
                    value={closeForm.summary}
                    disabled={busy}
                    placeholder="这一轮实际发生了什么"
                    onChange={(event) => patchClose({ summary: event.target.value })}
                  />
                </label>
                <label>
                  原因<em className="required">必填</em>
                  <input
                    value={closeForm.reason}
                    disabled={busy}
                    placeholder="为什么结束这一轮"
                    onChange={(event) => patchClose({ reason: event.target.value })}
                  />
                </label>
              </div>
              <div className="form-row">
                <button type="submit" disabled={busy}>
                  {busy ? '提交中…' : '关闭回合'}
                </button>
              </div>
            </form>
          ) : null}

          <div className="evo-form">
            <h4>收口提案（submission/v1 + 摘要）</h4>
            <p className="muted small">
              先预演再记录提案：submission/v1 的结构、槽位、基线与引用由 core 校验，
              提案末尾自动附带 close_round；确认后只提交一条 record_proposal，
              批准与应用在「预审提案」中进行，Web 不批准、不应用、不执行内嵌命令。
            </p>
            <label>
              结果 JSON（submission/v1）<em className="required">必填</em>
              <textarea
                rows={8}
                value={finishForm.submissionText}
                disabled={finishSubmitting}
                placeholder={`{"schemaVersion":"submission/v1","item":"${itemId}","reason":"本次提交解决了什么","baseRevision":${revision},"operations":[{"type":"add_progress_record","kind":"implementation","content":"做了什么"}]}`}
                onChange={(event) => patchFinish({ submissionText: event.target.value })}
              />
            </label>
            <p className="muted small">
              预览：{submissionTextPreview(finishForm.submissionText)}
            </p>
            <div className="form-row">
              <label>
                摘要<em className="required">必填</em>
                <textarea
                  rows={2}
                  value={finishForm.summary}
                  disabled={finishSubmitting}
                  placeholder="这一轮实际发生了什么（去空白后 1–2000 字）"
                  onChange={(event) => patchFinish({ summary: event.target.value })}
                />
              </label>
              <label>
                关闭原因（可选）
                <input
                  value={finishForm.reason}
                  disabled={finishSubmitting}
                  placeholder="留空则复用 submission.reason"
                  onChange={(event) => patchFinish({ reason: event.target.value })}
                />
              </label>
            </div>
            <div className="proposal-actions">
              <button
                type="button"
                disabled={finishSubmitting || finishForm.submissionText.trim().length === 0}
                onClick={previewFinish}
              >
                预演收口提案
              </button>
              <button
                type="button"
                className="primary"
                disabled={
                  !writable ||
                  busy ||
                  finishSubmitting ||
                  finishPreview === null ||
                  !finishPreview.result.ok ||
                  finishPreview.revision !== revision
                }
                onClick={submitFinish}
              >
                {finishSubmitting ? '提交中…' : '确认记录提案'}
              </button>
            </div>
            {finishError === null ? null : (
              <p className="notice notice-warn">{finishError}</p>
            )}
            {finishNotice === null ? null : (
              <p className="notice notice-ok">{finishNotice}</p>
            )}
            {finishPreview === null || finishView === null ? null : (
              <section className="plan-result">
                <div className="panel-head">
                  <h3>预演：{finishView.proposalId}</h3>
                  <span
                    className={`plan-badge${finishView.ok ? ' is-applied' : ''}`}
                  >
                    {finishView.ok ? '可记录' : '未通过'}
                  </span>
                </div>
                <p className="muted small">
                  回合 {finishView.roundId} · 变更集 {finishView.planId} · 基线 revision{' '}
                  {finishView.baselineRevision} · 预演时当前 {finishPreview.revision} ·
                  现在 {revision} · blocking {finishView.blocking} / warning{' '}
                  {finishView.warning}
                  {finishView.diffText === null
                    ? ''
                    : ` · 差异 ${finishView.diffText}`}
                </p>
                {finishPreview.revision === revision ? null : (
                  <p className="notice notice-warn">revision 已变化：重新预演后再记录。</p>
                )}
                <p className="muted small">
                  内嵌命令 {finishView.commandCount} 条（确认后只提交 1 条
                  record_proposal，不执行内嵌命令）：
                </p>
                {finishView.commandLines.length === 0 ? (
                  <p className="muted small">没有编译出命令。</p>
                ) : (
                  <ul className="proposal-findings">
                    {finishView.commandLines.map((line, index) => (
                      <li key={`finish-command-${index}`} className="proposal-finding">
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {finishView.commandLinesTruncatedText === null ? null : (
                  <p className="muted small">{finishView.commandLinesTruncatedText}</p>
                )}
                <h4>检查发现</h4>
                {finishView.findings.length === 0 ? (
                  <p className="muted small">没有检查发现。</p>
                ) : (
                  <ul className="proposal-findings">
                    {finishView.findings.map((finding, index) => (
                      <li
                        key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                        className={`proposal-finding is-${
                          finding.severity === 'blocking' ? 'blocking' : 'warning'
                        }`}
                      >
                        <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                          {finding.severity}
                        </Tag>
                        <span>{finding.code}</span>
                        {finding.commandIndex === null ? null : (
                          <span className="muted small">
                            第 {finding.commandIndex + 1} 条
                          </span>
                        )}
                        <span>{finding.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        </>
      )}
      {error === null ? null : <p className="notice notice-warn">{error}</p>}
      {notice === null ? null : <p className="notice notice-ok">{notice}</p>}
    </div>
  );
}

/** 事项详情：事项概览 / 挂载目标 / 推进记录三个页签。 */
export function ItemDetailPage({
  workspace,
  me,
  onCommand,
  onRunCommands,
  onNavigate,
  onBack,
  onUpdateNode,
  onReload,
  selectedNodeId,
}: PageProps) {
  const state = workspace.service.state;
  const resolveGoalProgress = useMemo(() => createGoalProgressResolver(state), [state]);
  const all = useMemo(() => flatten(workspace.service.itemTree()), [workspace]);
  const node = all.find((item) => item.id === selectedNodeId);
  const systems = Object.values(state.systems).filter((item) => item.deletedAt === null && item.status !== 'cancelled');
  const versions = Object.values(state.versions).filter((item) => item.deletedAt === null);
  const systemName = (id: string) => systems.find((item) => item.id === id)?.name ?? id;
  const versionName = (id: string | null) => (id ? versions.find((item) => item.id === id)?.name ?? null : null);
  const writable = canWrite(me.role);
  const [editingItem, setEditingItem] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);
  const [itemSaving, setItemSaving] = useState(false);
  const [prerequisite, setPrerequisite] = useState('');
  const [showAllFindings, setShowAllFindings] = useState(false);
  const [showAllInquiries, setShowAllInquiries] = useState(false);

  const goals = useMemo(
    () => listGoals(state).filter((goal) => goal.status !== 'cancelled' && goal.itemIds.includes(selectedNodeId ?? '')),
    [state, selectedNodeId],
  );
  const records = useMemo(
    () => listProgressRecords(state).filter((record) => record.nodeId === selectedNodeId),
    [state, selectedNodeId],
  );
  // 改动事实来自 core 的事件投影（与 CLI `rdhub changes --item` 同一函数），不在页面重算。
  const changes = useMemo(
    () => (selectedNodeId ? changesForItem(state, selectedNodeId) : []),
    [state, selectedNodeId],
  );
  // 回合来自 core 的 round/v1 投影：窗口事实与开放 / 关闭状态都由 core 计算；
  // 这里只捕获投影错误并展示，不在页面重判回合或门禁。
  const roundData = useMemo((): { view: RoundPackageView | null; error: string | null } => {
    if (!selectedNodeId) return { view: null, error: null };
    try {
      return { view: buildRoundPackageView(state, selectedNodeId), error: null };
    } catch (caught) {
      return { view: null, error: roundErrorText(caught) };
    }
  }, [state, selectedNodeId]);
  // 见证来自 core checks.ts 的 projectWitnesses：绑定、最近同命令检查与过期原因都在 core 判定。
  const witnessViews = useMemo(
    () =>
      selectedNodeId && state.items[selectedNodeId] !== undefined
        ? witnessCriterionViews(state, selectedNodeId)
        : [],
    [state, selectedNodeId],
  );
  // 审查历史来自 core 的 review/v1 投影；目标与独立性只读展示，不在页面重算。
  const reviewHistory = useMemo(() => {
    if (!selectedNodeId || !state.items[selectedNodeId]) return null;
    const packet = buildReviewPacket(state, selectedNodeId, {
      generatedAt: state.project.updatedAt,
    });
    return {
      packet,
      view: reviewHistoryView(packet.history, packet.criteria, {
        evidence: packet.evidence,
        changes: changesForItem(state, selectedNodeId),
        itemId: selectedNodeId,
      }),
    };
  }, [state, selectedNodeId]);
  // 反证台账来自 core challenge/v1 投影；陈旧与提示只通过 core 摘要派生，不在页面判定。
  const challengeView = useMemo(() => {
    if (!selectedNodeId || !state.items[selectedNodeId]) return null;
    const projection = buildChallenge(state, selectedNodeId);
    const latestChangeRevision =
      changes.length === 0
        ? null
        : changes.reduce(
            (max, change) => Math.max(max, change.recordedRevision),
            0,
          );
    const latestReviewRevision = reviewHistory?.packet.latest?.projectRevision ?? null;
    return {
      projection,
      criteria: challengeCriterionViews(
        projection,
        latestChangeRevision,
        latestReviewRevision,
      ),
    };
  }, [state, selectedNodeId, changes, reviewHistory]);
  // 验证台账来自 core verification/v1 投影；状态、独立性、陈旧与提示全部由 core 派生，
  // 页面只做文案与分组，不重算规则。
  const verificationLedger = useMemo(() => {
    if (!selectedNodeId || !state.items[selectedNodeId]) return null;
    return buildVerification(state, selectedNodeId);
  }, [state, selectedNodeId]);
  const verificationViews = useMemo(
    () => (verificationLedger === null ? [] : verificationCriterionViews(verificationLedger)),
    [verificationLedger],
  );
  const verificationStatusGroups = useMemo(
    () => groupVerificationCriteria(verificationViews),
    [verificationViews],
  );
  const verificationHintGroups = useMemo(
    () => groupVerificationHints(verificationViews),
    [verificationViews],
  );
  // 判断请求来自 core 的 judgment/v1 信封（与 CLI judge / MCP judge_item 同一函数）；
  // 非 review 事项明确 decision:null，页面不伪造条件清单。
  const judgment = useMemo(() => {
    if (!selectedNodeId || !state.items[selectedNodeId]) return null;
    return buildJudgment(state, selectedNodeId, { generatedAt: state.project.updatedAt });
  }, [state, selectedNodeId]);
  // 完成契约来自 completion-policy/v1：事项沿父链继承所属版本的有效策略；只读，不写事件。
  const completionPolicy = useMemo(
    () =>
      selectedNodeId && state.items[selectedNodeId] !== undefined
        ? buildCompletionPolicy(state, selectedNodeId)
        : null,
    [state, selectedNodeId],
  );
  const completionCommands = useMemo(
    () => (completionPolicy === null ? [] : completionCloseCommands(completionPolicy)),
    [completionPolicy],
  );
  // 证据核对上下文来自 core 的 audit-context/v1（与 CLI `rdhub audit context` 同一函数）；
  // 非 review 事项不构建，分节显示显式空态。diff 工件在 Web 无法读取，全部显式不可用。
  const auditContext = useMemo(() => {
    if (!selectedNodeId) return null;
    const item = state.items[selectedNodeId];
    if (item === undefined || item.status !== 'review') return null;
    return buildAuditContext(state, item.id, { generatedAt: state.project.updatedAt });
  }, [state, selectedNodeId]);
  const auditGroups = useMemo(
    () => (auditContext === null ? [] : groupAuditCriteria(auditContext.criteria)),
    [auditContext],
  );
  const auditHintGroups = useMemo(
    () => (auditContext === null ? [] : groupAuditHints(auditContext.criteria)),
    [auditContext],
  );
  const auditArtifacts = useMemo(
    () => (auditContext === null ? null : auditArtifactSummary(auditContext.artifacts)),
    [auditContext],
  );
  // 审查发现来自 core 的 finding/v1 投影；已处置切换只改筛选，不重算规则。
  const findings = useMemo(
    () =>
      selectedNodeId
        ? itemFindingListView(state, selectedNodeId, { includeResolved: showAllFindings })
        : null,
    [state, selectedNodeId, showAllFindings],
  );
  const findingContext = useMemo<FindingFormContext>(() => {
    if (!selectedNodeId) return {};
    const item = state.items[selectedNodeId];
    return {
      criteria: item?.criteria.map((criterion) => ({
        id: criterion.id,
        description: criterion.description,
        evidenceIds: criterion.evidenceIds,
      })),
      evidence: item?.evidence.map((evidence) => ({ id: evidence.id, uri: evidence.uri })),
      changes,
      itemId: selectedNodeId,
    };
  }, [state, selectedNodeId, changes]);
  // 问询来自 inquiry/v1 投影：只按该事项、所属版本与项目范围收窄，不重算范围或严重度。
  const inquiries = useMemo(
    () =>
      selectedNodeId
        ? itemInquiries(state, selectedNodeId, {
            includeAnswered: showAllInquiries,
            generatedAt: state.project.updatedAt,
          })
        : [],
    [state, selectedNodeId, showAllInquiries],
  );
  const active = selectedNodeId ? isItemActive(state, selectedNodeId) : false;
  const overrides = selectedNodeId
    ? state.itemActivities.filter((item) => item.nodeId === selectedNodeId && item.systemId !== null)
    : [];

  const [tab, setTab] = useState<'all' | 'goals' | 'history' | 'changes' | 'reviews'>('all');
  const [recordingChange, setRecordingChange] = useState(false);
  const [changeCommit, setChangeCommit] = useState('');
  const [changeSummary, setChangeSummary] = useState('');
  const [changeFiles, setChangeFiles] = useState('');
  const [changeError, setChangeError] = useState<string | null>(null);
  const [changeNotice, setChangeNotice] = useState<string | null>(null);
  const [changeSaving, setChangeSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newScope, setNewScope] = useState<'version' | 'longterm'>('longterm');
  const [newVersion, setNewVersion] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordText, setRecordText] = useState('');
  const [recordKind, setRecordKind] = useState<'implementation' | 'exploration'>('implementation');
  const [recordCognition, setRecordCognition] = useState('');
  const [recordDecision, setRecordDecision] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [splittingId, setSplittingId] = useState<string | null>(null);
  const [splitName, setSplitName] = useState('');
  const [proposalRejectReasons, setProposalRejectReasons] = useState<Record<string, string>>({});
  const [proposalBusy, setProposalBusy] = useState<string | null>(null);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [proposalNotice, setProposalNotice] = useState<string | null>(null);
  const [appliedProposal, setAppliedProposal] = useState<{
    proposalId: string;
    startRevision: number;
    revision: number;
  } | null>(null);
  const [auditDraftText, setAuditDraftText] = useState('');
  const [auditDraftError, setAuditDraftError] = useState<string | null>(null);
  const [auditPreview, setAuditPreview] = useState<{
    revision: number;
    result: BuildAuditProposalResult;
  } | null>(null);
  const [auditNotice, setAuditNotice] = useState<string | null>(null);
  const [captureSince, setCaptureSince] = useState('');
  const [captureDraftText, setCaptureDraftText] = useState('');
  const [captureDraftError, setCaptureDraftError] = useState<string | null>(null);
  const [capturePreview, setCapturePreview] = useState<{
    revision: number;
    result: BuildCaptureProposalResult;
  } | null>(null);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const [verificationDraftText, setVerificationDraftText] = useState('');
  const [verificationDraftError, setVerificationDraftError] = useState<string | null>(null);
  const [verificationPreview, setVerificationPreview] = useState<{
    revision: number;
    result: BuildVerificationProposalResult;
  } | null>(null);
  const [verificationNotice, setVerificationNotice] = useState<string | null>(null);
  const [verificationSubmitting, setVerificationSubmitting] = useState(false);
  const [assignment, setAssignment] = useState<WorkAssignment | null>(null);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const [assignmentNotice, setAssignmentNotice] = useState<string | null>(null);
  const [submissionText, setSubmissionText] = useState('');
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [submissionPreview, setSubmissionPreview] = useState<SubmissionPreview | null>(null);
  const [submissionNotice, setSubmissionNotice] = useState<string | null>(null);
  const [submissionSubmitting, setSubmissionSubmitting] = useState(false);

  // 收工归档来自 core 的 capture-context/v1（与 CLI `rdhub capture` 同一函数）；
  // since 只做语法解析，范围是否合法由 core 校验，页面不重算窗口规则。
  const captureSinceParse = useMemo(() => parseCaptureSince(captureSince), [captureSince]);
  const captureBuild = useMemo((): {
    context: CaptureContext | null;
    error: string | null;
  } => {
    if (!selectedNodeId) return { context: null, error: null };
    if (!captureSinceParse.ok) return { context: null, error: captureSinceParse.message };
    try {
      return {
        context: buildCaptureContext(state, selectedNodeId, {
          generatedAt: state.project.updatedAt,
          ...(captureSinceParse.value === null
            ? {}
            : { sinceRevision: captureSinceParse.value }),
        }),
        error: null,
      };
    } catch (caught) {
      return { context: null, error: captureErrorText(caught) };
    }
  }, [state, selectedNodeId, captureSinceParse]);

  // 待处理预审提案来自 core 的提案投影；页面只按事项收窄，不重算状态。
  const preReviewProposals = useMemo(
    () => (selectedNodeId ? itemPreReviewProposals(state, selectedNodeId) : []),
    [state, selectedNodeId],
  );
  const proposalContext = useMemo(
    () => createSystemContext({ actor: { id: me.id, type: 'user' } }),
    [me.id],
  );
  // 预审视图与「与当前事实的差异」都由 core 投影 / 预演计算，不在页面复制规则。
  const preReviewViews = useMemo(
    () =>
      preReviewProposals.map((proposal) => ({
        proposal,
        reviews: proposalReviewViews(state, proposal),
        current: proposalCurrentFacts(state, proposal, proposalContext),
      })),
    [preReviewProposals, state, proposalContext],
  );
  // 应用后新产生的审查直接读 review/v1，不解析批量结果拼发现。
  const appliedReviews = useMemo(
    () =>
      appliedProposal === null || !selectedNodeId
        ? []
        : reviewsAppliedSince(state, selectedNodeId, appliedProposal.startRevision),
    [state, appliedProposal, selectedNodeId],
  );

  useEffect(() => {
    // 切换事项后旧提案的结果不再属于当前页面；只清展示，不改服务端事实。
    setProposalError(null);
    setProposalNotice(null);
    setAppliedProposal(null);
    setAuditDraftText('');
    setAuditDraftError(null);
    setAuditPreview(null);
    setAuditNotice(null);
    setCaptureDraftText('');
    setCaptureDraftError(null);
    setCapturePreview(null);
    setCaptureNotice(null);
    setVerificationDraftText('');
    setVerificationDraftError(null);
    setVerificationPreview(null);
    setVerificationNotice(null);
    setVerificationSubmitting(false);
    setAssignment(null);
    setAssignmentError(null);
    setAssignmentNotice(null);
    setSubmissionText('');
    setSubmissionError(null);
    setSubmissionPreview(null);
    setSubmissionNotice(null);
    setSubmissionSubmitting(false);
  }, [selectedNodeId]);

  if (!node) {
    return (
      <div className="page-body item-detail-page">
        <DetailBar onBack={onBack} kind="事项" />
        <div className="panel">事项不存在或已被删除。</div>
      </div>
    );
  }

  /**
   * 接受预审提案：未批准时先提交既有批准命令，再用批准后的 revision 走既有 plan apply。
   * 失败原样展示服务端 code / 原因；不自动重试，也不在前端改提案状态。
   */
  const acceptProposalAction = (proposal: ProposalRecord) => {
    if (proposalBusy !== null || !writable) return;
    setProposalBusy(`${proposal.proposalId}:accept`);
    setProposalError(null);
    setProposalNotice(null);
    setAppliedProposal(null);
    void (async () => {
      try {
        const outcome = await acceptProposal(
          { commandBatch: (body) => api.commandBatch(state.project.id, body) },
          proposal,
          state.project.revision,
        );
        setAppliedProposal({
          proposalId: proposal.proposalId,
          startRevision: outcome.applied.startRevision,
          revision: outcome.applied.revision,
        });
        setProposalNotice(
          `已接受提案 ${proposal.proposalId}：revision ${outcome.applied.startRevision} → ${outcome.applied.revision}；审查与发现以刷新后的结果为准。`,
        );
        setTab('reviews');
      } catch (caught) {
        setProposalError(inboxErrorText(caught));
      } finally {
        setProposalBusy(null);
      }
      // 无论成功失败都刷新：成功读回审查，失败纠正可能落后的本地状态；不自动重试。
      await onReload().catch((caught: unknown) => setProposalError(inboxErrorText(caught)));
    })();
  };

  /**
   * 驳回预审提案：走既有 resolve_proposal（plan reject），理由必填。
   * 空理由在本地先被拒绝，服务端仍会再校验一次。
   */
  const rejectProposalAction = (proposal: ProposalRecord) => {
    if (proposalBusy !== null || !writable) return;
    const reason = proposalRejectReasons[proposal.proposalId] ?? '';
    let command: Command;
    try {
      command = proposalResolutionCommand(proposal.proposalId, 'reject', reason);
    } catch (caught) {
      setProposalError(caught instanceof Error ? caught.message : String(caught));
      setProposalNotice(null);
      return;
    }
    setProposalBusy(`${proposal.proposalId}:reject`);
    setProposalError(null);
    setProposalNotice(null);
    void (async () => {
      try {
        const result = await api.commandBatch(state.project.id, {
          commands: [command],
          expectedRevision: state.project.revision,
        });
        setProposalNotice(
          `已驳回提案 ${proposal.proposalId}：revision ${result.startRevision} → ${result.revision}；没有记录审查。`,
        );
        setProposalRejectReasons((current) => {
          const next = { ...current };
          delete next[proposal.proposalId];
          return next;
        });
      } catch (caught) {
        setProposalError(inboxErrorText(caught));
      } finally {
        setProposalBusy(null);
      }
      // 刷新失败只提示，不覆盖服务端裁决结果；不自动重试。
      await onReload().catch((caught: unknown) => setProposalError(inboxErrorText(caught)));
    })();
  };

  /**
   * 预演核对草案：JSON → core 的 buildAuditProposalCommand（与 CLI `audit propose` 同一函数）。
   * 只读：结构、引用与领域规则都在 core / 命令层校验，页面不复制第二套。
   */
  const previewAuditProposal = () => {
    if (auditContext === null) return;
    const parsed = parseAuditDraftText(auditDraftText);
    if (!parsed.ok) {
      setAuditPreview(null);
      setAuditDraftError(parsed.message);
      setAuditNotice(null);
      return;
    }
    try {
      const result = buildAuditProposalCommand(
        state,
        { draft: parsed.draft, proposalId: newAuditProposalId() },
        createSystemContext({ actor: { id: me.id, type: 'user' } }),
      );
      setAuditPreview({ revision: state.project.revision, result });
      setAuditDraftError(null);
      setAuditNotice(null);
    } catch (caught) {
      setAuditPreview(null);
      setAuditDraftError(
        caught instanceof DomainError
          ? `${caught.code}：${caught.message}`
          : caught instanceof Error
            ? caught.message
            : String(caught),
      );
      setAuditNotice(null);
    }
  };

  /** 记录提案：只提交预演得到的既有 record_proposal 命令，走页面统一的 onCommand。 */
  const recordAuditProposal = () => {
    if (auditPreview === null || !auditPreview.result.ok || !writable) return;
    if (auditPreview.revision !== state.project.revision) {
      setAuditDraftError(
        `revision 已从 ${auditPreview.revision} 前进到 ${state.project.revision}，请重新预演`,
      );
      return;
    }
    onCommand(auditPreview.result.command);
    setAuditNotice(
      `已提交提案 ${auditPreview.result.proposalId}；批准与应用在「预审提案」中进行。`,
    );
    setAuditPreview(null);
    setAuditDraftError(null);
  };

  /**
   * 预演收工草案：JSON → core 的 buildCaptureProposalCommand（与 CLI `capture propose` 同一函数）。
   * 只读：结构、引用与领域规则都在 core / 命令层校验，页面不复制第二套。
   */
  const previewCaptureProposal = () => {
    const parsed = parseCaptureDraftText(captureDraftText);
    if (!parsed.ok) {
      setCapturePreview(null);
      setCaptureDraftError(parsed.message);
      setCaptureNotice(null);
      return;
    }
    try {
      const result = buildCaptureProposalCommand(
        state,
        { draft: parsed.draft, proposalId: newCaptureProposalId() },
        createSystemContext({ actor: { id: me.id, type: 'user' } }),
      );
      setCapturePreview({ revision: state.project.revision, result });
      setCaptureDraftError(null);
      setCaptureNotice(null);
    } catch (caught) {
      setCapturePreview(null);
      setCaptureDraftError(captureErrorText(caught));
      setCaptureNotice(null);
    }
  };

  /** 记录收工提案：只提交预演得到的既有 record_proposal 命令，走页面统一的 onCommand。 */
  const recordCaptureProposal = () => {
    if (capturePreview === null || !capturePreview.result.ok || !writable) return;
    if (capturePreview.revision !== state.project.revision) {
      setCaptureDraftError(
        `revision 已从 ${capturePreview.revision} 前进到 ${state.project.revision}，请重新预演`,
      );
      return;
    }
    onCommand(capturePreview.result.command);
    setCaptureNotice(
      `已提交提案 ${capturePreview.result.proposalId}；批准与应用在「预审提案」中进行。`,
    );
    setCapturePreview(null);
    setCaptureDraftError(null);
  };

  /**
   * 预演验证草案：JSON → core 的 buildVerificationProposalCommand
   *（与 CLI `rdhub verify propose --dry-run` 同一函数）。
   * 只读：结构、引用、基线与领域规则都在 core / 命令层校验，页面不复制第二套。
   */
  const previewVerificationProposal = () => {
    const parsed = parseVerificationDraftText(verificationDraftText);
    if (!parsed.ok) {
      setVerificationPreview(null);
      setVerificationDraftError(parsed.message);
      setVerificationNotice(null);
      return;
    }
    try {
      const result = buildVerificationProposalCommand(
        state,
        { draft: parsed.draft, proposalId: newVerificationProposalId() },
        proposalContext,
      );
      setVerificationPreview({ revision: state.project.revision, result });
      setVerificationDraftError(null);
      setVerificationNotice(null);
    } catch (caught) {
      setVerificationPreview(null);
      setVerificationDraftError(
        caught instanceof DomainError
          ? `${caught.code}：${caught.message}`
          : verificationErrorText(caught),
      );
      setVerificationNotice(null);
    }
  };

  /**
   * 记录验证提案：只提交预演得到的 record_proposal，经页面命令入口写入；
   * 成功刷新后才提示，失败显示服务端错误码，不乐观更新，也不批准 / 应用。
   */
  const recordVerificationProposal = () => {
    const preview = verificationPreview;
    if (
      preview === null ||
      !preview.result.ok ||
      !writable ||
      verificationSubmitting
    ) {
      return;
    }
    if (preview.revision !== state.project.revision) {
      setVerificationDraftError(
        `revision 已从 ${preview.revision} 前进到 ${state.project.revision}，请重新预演`,
      );
      return;
    }
    const command = preview.result.command;
    const proposalId = preview.result.proposalId;
    setVerificationSubmitting(true);
    setVerificationDraftError(null);
    setVerificationNotice(null);
    void (async () => {
      try {
        await onRunCommands([command]);
        setVerificationNotice(
          `已提交提案 ${proposalId}；批准与应用在「预审提案」中进行。`,
        );
        setVerificationPreview(null);
      } catch (caught) {
        setVerificationDraftError(verificationErrorText(caught));
      } finally {
        setVerificationSubmitting(false);
      }
    })();
  };

  /**
   * 生成作业单：直接调用 core 的 buildWorkAssignment（与 CLI `rdhub work assign` 同源）。
   * 只读投影，不写库；生成结果用于复制与提交模板。
   */
  const generateAssignment = () => {
    try {
      const next = buildItemAssignment(state, node.id);
      setAssignment(next);
      setAssignmentError(null);
      setAssignmentNotice(`已生成作业单：${next.schemaVersion} · revision ${next.revision}`);
      setSubmissionError(null);
      setSubmissionPreview(null);
      setSubmissionNotice(null);
    } catch (caught) {
      setAssignment(null);
      setAssignmentError(assignmentErrorText(caught));
      setAssignmentNotice(null);
    }
  };

  /** 复制完整作业单 JSON：只写剪贴板，不执行任何命令。 */
  const copyAssignmentJson = () => {
    if (assignment === null) return;
    copyText(assignmentJsonText(assignment));
    setAssignmentNotice('已复制作业单 JSON。');
  };

  /** 复制结果模板：operations 留空，需要提交者填写后再预演。 */
  const copyAssignmentTemplate = () => {
    if (assignment === null) return;
    copyText(assignmentTemplateText(assignment));
    setAssignmentNotice('已复制结果模板：填写 operations 后再预演。');
  };

  /**
   * 预演提交结果：文本先由 core 在本地解析 / 校验，再调用 compileWorkSubmission。
   * 非法文本只显示本地错误，不触发任何请求；预演本身也不写库。
   */
  const previewSubmissionProposal = () => {
    if (assignment === null) {
      setSubmissionError('先生成作业单。');
      setSubmissionPreview(null);
      return;
    }
    const stale = assignmentStaleText(assignment, state.project.revision);
    if (stale !== null) {
      setSubmissionError(stale);
      setSubmissionPreview(null);
      setSubmissionNotice(null);
      return;
    }
    const parsed = parseSubmissionText(submissionText);
    if (!parsed.ok) {
      setSubmissionError(parsed.message);
      setSubmissionPreview(null);
      setSubmissionNotice(null);
      return;
    }
    try {
      const preview = previewItemSubmission(
        state,
        assignment,
        parsed.submission,
        newSubmissionProposalId(),
        proposalContext,
      );
      setSubmissionPreview(preview);
      setSubmissionError(null);
      setSubmissionNotice(null);
    } catch (caught) {
      setSubmissionPreview(null);
      setSubmissionError(assignmentErrorText(caught));
      setSubmissionNotice(null);
    }
  };

  /**
   * 成案：只提交预演得到的 record_proposal，经页面命令入口写入。
   * 不批准、不应用；批准与应用仍在「预审提案」中进行。
   */
  const recordSubmissionProposal = () => {
    if (
      submissionPreview === null ||
      !submissionPreview.result.ok ||
      !writable ||
      submissionSubmitting
    ) {
      return;
    }
    if (submissionPreview.revision !== state.project.revision) {
      setSubmissionError(
        `revision 已从 ${submissionPreview.revision} 前进到 ${state.project.revision}，请重新预演`,
      );
      return;
    }
    const command = submissionPreview.result.command;
    const proposalId = submissionPreview.result.proposalId;
    setSubmissionSubmitting(true);
    setSubmissionError(null);
    setSubmissionNotice(null);
    void (async () => {
      try {
        await onRunCommands([command]);
        setSubmissionNotice(`已记录提案 ${proposalId}；批准与应用在「预审提案」中进行。`);
        setSubmissionPreview(null);
      } catch (caught) {
        setSubmissionError(assignmentErrorText(caught));
      } finally {
        setSubmissionSubmitting(false);
      }
    })();
  };

  const docLinks: { url: string; title?: string }[] = Array.isArray(node.metadata['docLinks'])
    ? (node.metadata['docLinks'] as { url: string; title?: string }[]).filter(
        (doc) => typeof doc?.url === 'string' && doc.url,
      )
    : [];
  const docKind = (url: string): string | null => {
    if (url.startsWith('repo://')) return '仓库文件';
    if (/feishu\.cn\/(docx|docs|wiki)\//.test(url)) return '飞书文档';
    if (/feishu\.cn\/(sheets|base)\//.test(url)) return '飞书表格';
    return null;
  };
  /** 顶部面包屑的上下文：优先版本名，其次父事项名。 */
  const parentName = node.parentId
    ? versions.find((item) => item.id === node.parentId)?.name
      ?? all.find((item) => item.id === node.parentId)?.name
      ?? null
    : null;
  const systemOptions = systems.map((item) => ({ value: item.id, label: item.name }));
  const candidates = all.filter(
    (candidate) =>
      candidate.id !== node.id &&
      !node.blockedBy.some((reason) => reason.prerequisiteId === candidate.id) &&
      candidate.status !== 'cancelled',
  );
  interface ProgressNote {
    text: string;
    createdAt: string;
  }
  const progressNotes: ProgressNote[] = Array.isArray(node.metadata['progressNotes'])
    ? (node.metadata['progressNotes'] as ProgressNote[]).filter(
        (note) => typeof note?.text === 'string' && note.text,
      )
    : [];

  const submitGoal = () => {
    if (!newName.trim()) return;
    const scope = newScope;
    onCommand({
      type: 'create_goal',
      parentGoalId: scope === 'version' && newVersion ? newVersion : null,
      name: newName.trim(),
      content: newName.trim(),
      scope,
      versionId: scope === 'version' ? newVersion || null : null,
      systemId: node.systemIds[0] ?? null,
      kind: 'implementation',
      itemIds: [node.id],
    });
    setNewName('');
    setCreating(false);
  };

  const submitRecord = () => {
    if (!recordText.trim()) return;
    onCommand({
      type: 'add_progress_record',
      nodeId: node.id,
      kind: recordKind,
      content: recordText.trim(),
      cognition: recordCognition.trim() || undefined,
      decisions: recordDecision.trim() || undefined,
    });
    setRecordText('');
    setRecordCognition('');
    setRecordDecision('');
    setRecording(false);
  };

  /**
   * 记录改动：只构造 record_change 命令并交给服务端。
   * 成功与否以服务端结果为准：不做乐观更新，时间线由工作区刷新后重新投影。
   */
  const submitChange = () => {
    const form: ChangeForm = {
      commit: changeCommit,
      summary: changeSummary,
      files: changeFiles,
    };
    const invalid = changeFormError(form);
    if (invalid !== null) {
      setChangeError(invalid);
      setChangeNotice(null);
      return;
    }
    setChangeSaving(true);
    setChangeError(null);
    setChangeNotice(null);
    void (async () => {
      try {
        await onRunCommands([recordChangeCommand(node.id, form)]);
        setChangeCommit('');
        setChangeSummary('');
        setChangeFiles('');
        setRecordingChange(false);
        setChangeNotice('已记录改动；时间线以服务端刷新后的结果为准。');
      } catch (caught) {
        setChangeError(changeErrorText(caught));
      } finally {
        setChangeSaving(false);
      }
    })();
  };

  const goalCard = (goal: GoalRecord) => {
    const info = resolveGoalProgress(goal.id);
    const value = Math.round(info.progress * 100);
    return (
      <div className="panel item-goal-card" key={goal.id}>
        <div className="between">
          <strong>{value === 100 ? '✓ ' : ''}{goal.name}</strong>
          <strong className="item-goal-percent">{value}%</strong>
        </div>
        <div className="track">
          <div className={`fill${value === 100 ? ' done' : ''}`} style={{ width: `${value}%` }} />
        </div>
        <div className="item-goal-meta">
          <Tag tone={goal.scope === 'version' ? 'accent' : 'neutral'}>
            {goal.scope === 'version' ? `${versionName(goal.versionId) ?? '版本'} 版本目标` : '长线目标'}
          </Tag>
          <Tag tone={goal.kind === 'exploration' ? 'warn' : 'neutral'}>
            {goal.kind === 'exploration' ? '探索性' : '实现性'}
          </Tag>
          <span className="item-goal-linked">↗ {node.name}</span>
        {writable ? (
          <>
            <button type="button" onClick={() => {
              setEditingId(goal.id);
              setEditName(goal.name);
            }}>编辑</button>
            <button type="button" onClick={() => { setSplittingId(goal.id); setSplitName(''); }}>拆分</button>
            <button type="button" onClick={() => {
              if (window.confirm(`移除目标「${goal.name}」？历史记录会保留。`)) {
                onCommand({ type: 'delete_goal', goalId: goal.id, reason: '事项内移除', removalKind: 'redirected' });
              }
            }}>移除</button>
            <button type="button" onClick={() => onCommand({ type: 'unlink_goal_item', goalId: goal.id, nodeId: node.id })}>解除挂载</button>
          </>
        ) : null}
      </div>
      {editingId === goal.id ? (
        <div className="form-row">
          <label>目标名称<input value={editName} onChange={(event) => setEditName(event.target.value)} /></label>
          <button type="button" onClick={() => {
            if (!editName.trim()) return;
            onCommand({
              type: 'update_goal',
              goalId: goal.id,
              patch: { name: editName.trim() },
              reason: '事项详情内调整',
            });
            setEditingId(null);
          }}>保存</button>
          <button type="button" onClick={() => setEditingId(null)}>取消</button>
        </div>
      ) : null}
      {splittingId === goal.id ? (
        <div className="form-row">
          <label>子目标名称<input value={splitName} onChange={(event) => setSplitName(event.target.value)} /></label>
          <button type="button" onClick={() => {
            if (!splitName.trim()) return;
            onCommand({
              type: 'create_goal',
              parentGoalId: goal.id,
              name: splitName.trim(),
              content: splitName.trim(),
              scope: goal.scope,
              versionId: goal.versionId,
              systemId: goal.systemId,
              kind: goal.kind,
              itemIds: [node.id],
            });
            setSplitName('');
            setSplittingId(null);
          }}>创建子目标</button>
          <button type="button" onClick={() => setSplittingId(null)}>取消</button>
        </div>
      ) : null}
    </div>
    );
  };

  const timeline = (
    <div className="panel">
      <h2>推进时间线</h2>
      <div className="timeline">
        {records.map((record) => (
          <div className="timeline-event" key={record.id}>
            <div className="timeline-head">
              <small>{stamp(record.createdAt)}</small>
              <Tag tone={record.kind === 'exploration' ? 'warn' : 'neutral'}>
                {record.kind === 'exploration' ? '探索性推进' : '实现性推进'}
              </Tag>
            </div>
            <strong>{record.content}</strong>
            {record.cognition ? <p>认知：{record.cognition}</p> : null}
            {record.decisions ? <p>决策：{record.decisions}</p> : null}
            {record.goalDeltas.map((delta) => (
              <span className="impact" key={delta.goalId}>
                {delta.goalName || delta.goalId} · {percent(delta.before)} → {percent(delta.after)}
              </span>
            ))}
          </div>
        ))}
        {records.length === 0 ? <p className="muted small">暂无推进记录。</p> : null}
      </div>
    </div>
  );

  const changeTimeline = (
    <div className="panel">
      <div className="between">
        <h2>改动时间线 ({changes.length})</h2>
        {writable ? (
          <button
            type="button"
            onClick={() => {
              setRecordingChange((value) => !value);
              setChangeError(null);
              setChangeNotice(null);
            }}
          >
            ＋ 记录改动
          </button>
        ) : null}
      </div>
      {recordingChange && writable ? (
        <div className="evo-form">
          <div className="form-row">
            <label>
              commit
              <input
                value={changeCommit}
                disabled={changeSaving}
                placeholder="7–64 位十六进制"
                onChange={(event) => {
                  setChangeCommit(event.target.value);
                  setChangeError(null);
                  setChangeNotice(null);
                }}
              />
            </label>
            <label>
              说明
              <input
                value={changeSummary}
                disabled={changeSaving}
                placeholder="这次改了什么"
                onChange={(event) => {
                  setChangeSummary(event.target.value);
                  setChangeError(null);
                  setChangeNotice(null);
                }}
              />
            </label>
          </div>
          <label>
            文件（每行一个相对路径）
            <textarea
              rows={4}
              value={changeFiles}
              disabled={changeSaving}
              placeholder={'src/a.ts\nsrc/b.ts'}
              onChange={(event) => {
                setChangeFiles(event.target.value);
                setChangeError(null);
                setChangeNotice(null);
              }}
            />
          </label>
          <div className="form-row">
            <button type="button" disabled={changeSaving} onClick={submitChange}>
              {changeSaving ? '提交中…' : '保存改动'}
            </button>
            <button
              type="button"
              disabled={changeSaving}
              onClick={() => setRecordingChange(false)}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}
      {changeError === null ? null : <p className="notice notice-warn">{changeError}</p>}
      {changeNotice === null ? null : <p className="notice notice-ok">{changeNotice}</p>}
      <div className="timeline">
        {changes.map((change) => (
          <div className="timeline-event" key={change.changeId}>
            <div className="timeline-head">
              <small>{stamp(change.recordedAt)}</small>
              <Tag tone="neutral">revision {change.recordedRevision}</Tag>
              <code>{shortCommit(change.commit)}</code>
              {change.filesTruncated ? <Tag tone="warn">文件已截断</Tag> : null}
            </div>
            <strong>{change.summary.length === 0 ? '（未填写摘要）' : change.summary}</strong>
            <p className="muted small">{changeStatsText(change.stats)}</p>
            {change.files.length === 0 ? (
              <p className="muted small">（没有文件记录）</p>
            ) : (
              <ul className="change-files">
                {change.files.map((file) => (
                  <li key={file.path}>{changeFileText(file)}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {changes.length === 0 ? <p className="muted small">{CHANGE_EMPTY_TEXT}</p> : null}
      </div>
    </div>
  );

  const reviewPanel = (
    <div className="panel">
      <h2>审查历史 ({reviewHistory?.view.total ?? 0})</h2>
      {reviewHistory === null || reviewHistory.view.empty ? (
        <p className="muted small">暂无审查结论。</p>
      ) : (
        <div className="timeline">
          {reviewHistory.view.entries.map((entry) => (
            <div className="timeline-event" key={entry.record.eventId}>
              <div className="timeline-head">
                <small>{stamp(entry.record.recordedAt)}</small>
                <Tag tone={entry.record.verdict === 'approve' ? 'ok' : 'danger'}>
                  {entry.verdictLabel}
                </Tag>
                <Tag tone={entry.independence === 'independent' ? 'ok' : 'neutral'}>
                  {entry.independenceLabel}
                </Tag>
                <span className="muted small">
                  revision {entry.record.projectRevision} · 审查于{' '}
                  {entry.record.reviewedRevision ?? '未知'} · {entry.record.actorId}
                </span>
              </div>
              <p>{entry.reason}</p>
              <p className="muted small">{entry.independenceDetail}</p>
              {entry.findings.length === 0 ? null : (
                <ul>
                  {entry.findings.map((finding) => (
                    <li key={finding.criterionId}>
                      {finding.statusLabel} · {finding.kindLabel} ·{' '}
                      {finding.description ?? `未知条件（${finding.criterionId}）`}
                      {finding.targets.length === 0 ? '' : ` · ${finding.targets.join(' · ')}`}
                      {finding.note.length === 0 ? '' : ` · ${finding.note}`}
                    </li>
                  ))}
                </ul>
              )}
              {entry.criteria.length === 0 ? null : (
                <p className="muted small">
                  条件快照：
                  {entry.criteria
                    .map(
                      (snapshot) =>
                        `${snapshot.description ?? `未知条件（${snapshot.criterionId}）`}=${
                          snapshot.status
                        }`,
                    )
                    .join('、')}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const reviewFindingsPanel =
    findings === null ? null : (
      <div className="panel">
        <div className="between">
          <h2>
            审查发现 ({findings.openCount} 未处置 / {findings.total})
          </h2>
          <button
            type="button"
            className="ghost"
            onClick={() => setShowAllFindings((value) => !value)}
          >
            {showAllFindings ? '只看未处置' : `显示全部（${findings.total}）`}
          </button>
        </div>
        <p className="muted small">
          发现来自审查结论的 finding/v1 投影；已处置历史保留，不改事项状态或验收条件。
        </p>
        {findings.entries.length === 0 ? (
          <p className="muted small">
            {showAllFindings ? '暂无审查发现。' : '没有未处置的审查发现。'}
          </p>
        ) : (
          <ul className="finding-list">
            {findings.entries.map((entry) => (
              <FindingDispositionRow
                key={entry.findingId}
                entry={entry}
                writable={writable}
                context={findingContext}
                onRunCommands={onRunCommands}
              />
            ))}
          </ul>
        )}
      </div>
    );

  const challengePanel =
    challengeView === null ? null : (
      <div className="panel">
        <div className="between">
          <h2>反证台账 ({challengeView.criteria.length})</h2>
          <span className="muted small">
            {challengeView.projection.schemaVersion} · revision{' '}
            {challengeView.projection.revision}
          </span>
        </div>
        <p className="muted small">
          按验收条件展示最新结论、计数、历史与陈旧标记；提示是启发式，不是审查结论，
          也不改变事项状态或门禁。unknown 明确标为未验证，不算通过。
        </p>
        {challengeView.criteria.length === 0 ? (
          <p className="muted small">该事项没有验收条件。</p>
        ) : (
          <ul className="finding-list challenge-list">
            {challengeView.criteria.map((entry) => (
              <li
                key={entry.criterionId}
                className={`finding-row challenge-row challenge-row-${entry.status}`}
              >
                <div className="finding-head">
                  <Tag tone={entry.tone}>{entry.statusLabel}</Tag>
                  {entry.stale ? <Tag tone="warn">陈旧</Tag> : null}
                  {entry.unverified ? <Tag tone="warn">未验证，不算通过</Tag> : null}
                  <strong>
                    {entry.description ?? `未知条件（${entry.criterionId}）`}
                  </strong>
                  <code className="finding-id">{entry.criterionId}</code>
                </div>
                <p className="muted small">{entry.countsLabel}</p>
                {entry.stale && entry.staleLabel !== null ? (
                  <p className="notice notice-warn">{entry.staleLabel}</p>
                ) : null}
                {entry.hints.length === 0 ? null : (
                  <p className="muted small">
                    挑战提示：{entry.hintLabels.join(' / ')}
                  </p>
                )}
                {entry.latest === null ? (
                  <p className="muted small">最新结论：还没有挑战记录。</p>
                ) : (
                  <p className="muted small">
                    最新结论：{entry.latest.outcomeLabel} · {entry.latest.methodLabel} ·{' '}
                    {entry.latest.record.attempt} · 原因 {entry.latest.record.reason} ·
                    证据 {entry.latest.evidenceLabel} · revision{' '}
                    {entry.latest.record.projectRevision} · {entry.latest.record.actorId} ·{' '}
                    {stamp(entry.latest.record.recordedAt)}
                  </p>
                )}
                {entry.history.length === 0 ? null : (
                  <details>
                    <summary className="muted small">历史 {entry.history.length} 次</summary>
                    <ul>
                      {entry.history.map((item) => (
                        <li key={item.record.challengeId} className="muted small">
                          revision {item.record.projectRevision} · {item.outcomeLabel} ·{' '}
                          {item.methodLabel} · {item.record.attempt} · 原因{' '}
                          {item.record.reason} · 证据 {item.evidenceLabel} ·{' '}
                          {item.record.actorId} · {stamp(item.record.recordedAt)}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {writable ? (
                  <details className="challenge-record">
                    <summary>记录反证</summary>
                    <ChallengeRecordForm
                      key={entry.criterionId}
                      projectId={state.project.id}
                      itemId={node.id}
                      criterionId={entry.criterionId}
                      evidence={(reviewHistory?.packet.evidence ?? []).map((item) => ({
                        id: item.id,
                        uri: item.uri,
                      }))}
                      onReload={onReload}
                    />
                  </details>
                ) : (
                  <p className="muted small">只读成员可以查看覆盖，不能记录反证。</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    );

  const verificationPanel =
    verificationLedger === null ? null : (
      <div className="panel">
        <div className="between">
          <h2>验证台账 ({verificationLedger.criteria.length})</h2>
          <span className="muted small">
            {verificationLedger.schemaVersion} · revision {verificationLedger.revision}
          </span>
        </div>
        <p className="muted small">
          与 CLI `rdhub verify` 同源：主张基线、尝试、独立性与提示来自 verification/v1；
          提示是启发式的，不是审查结论，也不改变事项状态或门禁。unknown 不算通过。
        </p>
        <p className="muted small verification-counts">
          {verificationCountsText(verificationLedger.counts)}
        </p>
        {verificationStatusGroups.length === 0 ? null : (
          <p className="muted small">
            {verificationStatusGroups
              .map((group) => `${group.label} ${group.criteria.length}`)
              .join(' · ')}
          </p>
        )}
        {verificationLedger.unresolved.length === 0 ? null : (
          <div className="notice notice-warn">
            <strong>未解决的反证 {verificationLedger.unresolved.length} 条：</strong>
            <ul>
              {verificationLedger.unresolved.map((entry) => (
                <li key={`${entry.criterionId}-${entry.verificationId}`}>
                  <span className="verification-refutation">反证未解决</span>{' '}
                  {entry.criterionId} · revision {entry.projectRevision} · {entry.attempt} ·{' '}
                  {stamp(entry.recordedAt)}
                </li>
              ))}
            </ul>
          </div>
        )}
        {verificationViews.length === 0 ? (
          <p className="muted small">该事项没有验收条件。</p>
        ) : (
          <ul className="finding-list verification-list">
            {verificationViews.map((entry) => (
              <li
                key={entry.criterionId}
                className={`finding-row verification-row verification-row-${entry.status}`}
              >
                <div className="finding-head">
                  <Tag tone={entry.tone}>{entry.statusLabel}</Tag>
                  {entry.latest === null ? null : (
                    <span className={`verification-independence is-${entry.independence}`}>
                      {entry.independenceLabel}
                    </span>
                  )}
                  {entry.notPassed ? <Tag tone="warn">不算通过</Tag> : null}
                  {entry.refutedUnresolved ? (
                    <span className="verification-refutation">反证未解决</span>
                  ) : null}
                  {entry.required === false ? <Tag tone="muted">非必需</Tag> : null}
                  <strong>
                    {entry.description ?? `未知条件（${entry.criterionId}）`}
                  </strong>
                  <code className="finding-id">{entry.criterionId}</code>
                </div>
                <p className="muted small verification-baseline">{entry.baselineText}</p>
                <p className="muted small verification-counts">{entry.countsLabel}</p>
                {entry.unresolvedLabel === null ? null : (
                  <p className="notice notice-warn">{entry.unresolvedLabel}</p>
                )}
                {entry.hints.length === 0 ? null : (
                  <p className="muted small">验证提示：{entry.hintLabels.join(' / ')}</p>
                )}
                {entry.latest === null ? (
                  <p className="muted small">最新尝试：还没有验证记录。</p>
                ) : (
                  <p className="muted small">
                    最新尝试：{entry.latest.summary} ·{' '}
                    {stamp(entry.latest.attempt.recordedAt)}
                  </p>
                )}
                {entry.attempts.length === 0 ? null : (
                  <details>
                    <summary className="muted small">
                      历史 {entry.attempts.length} 次
                    </summary>
                    <ul>
                      {entry.attempts.map((attempt) => (
                        <li key={attempt.attempt.verificationId} className="muted small">
                          {attempt.summary} · {stamp(attempt.attempt.recordedAt)}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {entry.truncationLabel === null ? null : (
                  <p className="muted small">{entry.truncationLabel}</p>
                )}
                {writable && node.status === 'review' ? (
                  <details className="challenge-record">
                    <summary>记录验证</summary>
                    <VerificationRecordForm
                      key={entry.criterionId}
                      itemId={node.id}
                      criterionId={entry.criterionId}
                      evidence={node.evidence.map((item) => ({
                        id: item.id,
                        uri: item.uri,
                      }))}
                      onSubmit={onRunCommands}
                    />
                  </details>
                ) : (
                  <p className="muted small">
                    {node.status === 'review'
                      ? '只读成员可以查看验证台账，不能记录验证。'
                      : '只有 review 中的事项可以记录验证；台账仍可查看。'}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}

        <h4>提示分组 ({verificationHintGroups.length})</h4>
        {verificationHintGroups.length === 0 ? (
          <p className="muted small">没有验证提示。</p>
        ) : (
          <ul className="finding-list">
            {verificationHintGroups.map((group) => (
              <li key={group.hint}>
                <div className="finding-head">
                  <Tag tone="warn">{group.label}</Tag>
                  <code className="finding-id">{group.hint}</code>
                </div>
                <p className="muted small">
                  {group.criteria
                    .map(
                      (entry) =>
                        `${entry.description ?? '未知条件'}（${entry.criterionId}）`,
                    )
                    .join('、')}
                </p>
              </li>
            ))}
          </ul>
        )}

        <h4>验证草案</h4>
        <p className="muted small">
          草案由 core 校验（verification-draft/v1）：先预演，再记录提案；
          记录只写 record_proposal，不批准、不应用。
        </p>
        <label className="field">
          <span>草案 JSON</span>
          <textarea
            rows={8}
            value={verificationDraftText}
            placeholder={`{"schemaVersion":"verification-draft/v1","item":"${node.id}","reason":"验证尝试","baseRevision":${state.project.revision},"operations":[{"type":"record_verification","criterionId":"条件 id","method":"test","outcome":"unknown","attempt":"做了什么","reason":"依据"}]}`}
            onChange={(event) => {
              setVerificationDraftText(event.target.value);
              setVerificationDraftError(null);
              setVerificationNotice(null);
              setVerificationPreview(null);
            }}
          />
        </label>
        <p className="muted small">
          预览：{verificationDraftPreviewText(verificationDraftText)}
        </p>
        <p className="muted small">
          上限：操作 {VERIFICATION_DRAFT_OPERATION_LIMIT} 条 · attempt{' '}
          {VERIFICATION_ATTEMPT_MAX_LENGTH} 字 · reason {VERIFICATION_REASON_MAX_LENGTH} 字 ·
          证据 {VERIFICATION_EVIDENCE_LIMIT} 条 · 提案 reason{' '}
          {VERIFICATION_PROPOSAL_REASON_LIMIT} 字 · intent {VERIFICATION_DRAFT_INTENT_LIMIT} 字。
        </p>
        <div className="proposal-actions">
          <button
            type="button"
            disabled={verificationDraftText.trim().length === 0 || verificationSubmitting}
            onClick={previewVerificationProposal}
          >
            预演
          </button>
          <button
            type="button"
            className="primary"
            disabled={
              !writable ||
              verificationSubmitting ||
              verificationPreview === null ||
              !verificationPreview.result.ok ||
              verificationPreview.revision !== state.project.revision
            }
            onClick={recordVerificationProposal}
          >
            {verificationSubmitting ? '记录中…' : '记录提案'}
          </button>
        </div>
        {writable ? null : (
          <p className="muted small">只读成员可以预演，但不能记录提案。</p>
        )}
        {verificationDraftError === null ? null : (
          <p className="notice notice-warn">{verificationDraftError}</p>
        )}
        {verificationNotice === null ? null : (
          <p className="notice notice-ok">{verificationNotice}</p>
        )}
        {verificationPreview === null ? null : (
          <section className="plan-result">
            <div className="panel-head">
              <h3>预演：{verificationPreview.result.proposalId}</h3>
              <span
                className={`plan-badge${verificationPreview.result.ok ? ' is-applied' : ''}`}
              >
                {verificationPreview.result.ok ? '可记录' : '未通过'}
              </span>
            </div>
            <p className="muted small">
              基线 revision {verificationPreview.result.baselineRevision} · 预演时当前{' '}
              {verificationPreview.revision} · 现在 {state.project.revision} · blocking{' '}
              {verificationPreview.result.blocking} / warning{' '}
              {verificationPreview.result.warning}
            </p>
            {verificationPreview.revision === state.project.revision ? null : (
              <p className="notice notice-warn">revision 已变化：重新预演后再记录。</p>
            )}
            {verificationPreview.result.ok ? (
              <p className="muted small">
                草案命令 {verificationPreview.result.commands.length} 条 · 差异 +
                {verificationPreview.result.diff.added} ~
                {verificationPreview.result.diff.updated} -
                {verificationPreview.result.diff.removed}
              </p>
            ) : null}
            {verificationPreview.result.findings.length === 0 ? (
              <p className="muted small">没有检查发现。</p>
            ) : (
              <ul className="proposal-findings">
                {verificationPreview.result.findings.map((finding, index) => (
                  <li
                    key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                    className={`proposal-finding is-${
                      finding.severity === 'blocking' ? 'blocking' : 'warning'
                    }`}
                  >
                    <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                      {finding.severity}
                    </Tag>
                    <span>{finding.code}</span>
                    {finding.commandIndex === null ? null : (
                      <span className="muted small">第 {finding.commandIndex + 1} 条</span>
                    )}
                    <span>{finding.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    );

  /**
   * 见证分节：绑定、最近同命令结果与过期原因全部来自 core 的 witness 投影。
   * Web 不执行命令（服务端不能运行本地命令）：只展示并复制 witness run。
   */
  const witnessEmpty = witnessEmptyText(witnessViews);
  const witnessPanel = (
    <div className="panel">
      <div className="between">
        <h2>见证 ({witnessViews.filter((entry) => entry.command !== null).length})</h2>
        <span className="muted small">witness · revision {state.project.revision}</span>
      </div>
      <p className="muted small">
        见证把验收条件绑定到一条可复核的命令。这里只读展示绑定与最近同命令结果，
        不执行命令：Web / 服务端不能运行本地命令，请复制 CLI 命令在本地执行。
      </p>
      {witnessViews.length === 0 ? (
        <p className="muted small">该事项没有验收条件。</p>
      ) : witnessEmpty === null ? null : (
        <p className="muted small">{witnessEmpty}</p>
      )}
      {witnessViews.length === 0 ? null : (
        <ul className="finding-list">
          {witnessViews.map((entry) => {
            const status = witnessStatus(entry);
            const runCommand = witnessRunCommand(node.id, entry.criterionId);
            return (
              <li key={entry.criterionId} className={`witness-row witness-row-${status}`}>
                <div className="finding-head">
                  <Tag tone={witnessStatusTone(status)}>{witnessStatusLabel(status)}</Tag>
                  <strong>{entry.description ?? `未知条件（${entry.criterionId}）`}</strong>
                  <code className="finding-id">{entry.criterionId}</code>
                </div>
                {entry.command === null ? (
                  <p className="muted small">没有见证绑定。</p>
                ) : (
                  <>
                    <p className="muted small witness-command">
                      <code>{entry.command}</code>
                    </p>
                    <p className="muted small">{witnessBindingText(entry)}</p>
                    <p className="muted small witness-latest">
                      {witnessLatestText(entry)}
                      {entry.occurredAt === null ? '' : ` · ${stamp(entry.occurredAt)}`}
                    </p>
                    {entry.staleText === null ? null : (
                      <p className="notice notice-warn">
                        已过期：{entry.staleText}；重新运行见证后再判断。
                      </p>
                    )}
                    <div className="witness-actions">
                      <code>{runCommand}</code>
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => copyText(runCommand)}
                      >
                        复制 witness run
                      </button>
                    </div>
                  </>
                )}
                {writable ? (
                  <details className="witness-bind">
                    <summary>{entry.command === null ? '绑定见证' : '重新绑定 / 清除'}</summary>
                    <WitnessBindingForm
                      key={`${entry.criterionId}:${entry.command ?? ''}:${entry.expectedExitCode ?? ''}:${entry.timeoutMs ?? ''}`}
                      nodeId={node.id}
                      entry={entry}
                      onSubmit={onRunCommands}
                    />
                  </details>
                ) : (
                  <p className="muted small">只读成员可以查看见证，不能绑定或清除。</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  const judgmentPanel =
    judgment === null ? null : (
      <div className="panel">
        <h2>判断请求</h2>
        <p className="muted small">
          来自 judgment/v1 只读信封：组合开工包 brief/v1、审查包 review/v1 与 finding/v1；
          CLI `rdhub judge` / MCP `judge_item` 同源，不记录结论、不产生事件。
        </p>
        <p className="muted small">
          {judgment.reason} · revision {judgment.revision}
        </p>
        {judgment.decision === null ? null : (
          <>
            <p className="muted small">
              必要条件 {judgment.decision.criteria.length} 条 · 未处置发现{' '}
              {judgment.decision.openFindingsTotal} 条 · 未决问题{' '}
              {judgment.decision.openQuestions.length} 条 · 问询{' '}
              {judgment.decision.inquiries.total} 条未答
            </p>
            {judgment.decision.criteria.length === 0 ? (
              <p className="muted small">没有必要的验收条件。</p>
            ) : (
              <ul className="finding-list">
                {judgment.decision.criteria.map((criterion) => (
                  <li key={criterion.criterionId}>
                    <div className="finding-head">
                      <Tag tone={criterion.status === 'met' ? 'ok' : 'warn'}>
                        {criterion.status}
                      </Tag>
                      <Tag
                        tone={
                          criterion.check.outcome === 'fail'
                            ? 'danger'
                            : criterion.check.outcome === 'stale'
                              ? 'warn'
                              : 'neutral'
                        }
                      >
                        检查 {criterion.check.outcome}
                      </Tag>
                      <strong>{criterion.description}</strong>
                      <code className="finding-id">{criterion.criterionId}</code>
                    </div>
                    <p className="muted small">
                      证据 {criterion.evidence.length} 条 · 最近改动{' '}
                      {criterion.latestChangeRevision === null
                        ? '未知'
                        : `r${criterion.latestChangeRevision}`}{' '}
                      · 历史发现 {criterion.findings.length} 条 · 可证伪提示{' '}
                      {criterion.falsification.hints.length === 0
                        ? '无'
                        : criterion.falsification.hints.join(', ')}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    );

  /**
   * 完成契约分节：只读 completion-policy/v1。
   * 策略由所属版本声明，页面只展示来源、逐条要求、未满足项与关闭命令，不直接写入。
   */
  const completionPanel =
    completionPolicy === null ? null : (
      <div className="panel">
        <div className="between">
          <h2>完成契约</h2>
          <span className="muted small">
            {completionPolicy.schemaVersion} · revision {completionPolicy.revision}
          </span>
        </div>
        <p className="muted small">
          来自 completion-policy/v1 只读投影：策略由所属版本声明，事项沿父链继承；
          这里只展示未满足项与关闭命令，不直接写入。声明或调整策略在版本页进行。
        </p>
        {completionPolicy.empty ? (
          <p className="muted small">所属版本还没有声明完成契约，默认不额外约束。</p>
        ) : (
          <>
            <div className="version-accept-list">
              <div>
                <span>来源</span>
                <b>{completionPolicySourceText(completionPolicy)}</b>
              </div>
              <div>
                <span>版本</span>
                <b>
                  {versionName(completionPolicy.source?.versionId ?? null) ??
                    completionPolicy.source?.versionId ??
                    '—'}
                </b>
              </div>
              <div>
                <span>原因</span>
                <b>{completionPolicy.source?.reason ?? '—'}</b>
              </div>
              <div>
                <span>结论</span>
                <b className={completionPolicy.satisfied ? undefined : 'is-warn-text'}>
                  {completionPolicySummaryText(completionPolicy)}
                </b>
              </div>
            </div>

            {completionPolicy.requirements.map((entry) => (
              <div key={entry.code} className="completion-requirement">
                <div className="finding-head">
                  <Tag tone={entry.satisfied ? 'ok' : 'warn'}>
                    {entry.satisfied ? '已满足' : '未满足'}
                  </Tag>
                  <b>{completionRequirementLabel(entry.code)}</b>
                  <code>{entry.code}</code>
                  <span className="muted small">检查 {entry.checked} 条</span>
                </div>
                {entry.unmet.length === 0 ? null : (
                  <ul className="finding-list">
                    {entry.unmet.map((unmet, index) => (
                      <li
                        key={`${unmet.itemId}:${unmet.criterionId}:${unmet.factId ?? index}`}
                      >
                        <div className="finding-head">
                          <Tag tone={completionOutcomeTone(unmet.source, unmet.outcome)}>
                            {completionOutcomeLabel(unmet.source, unmet.outcome)}
                          </Tag>
                          <span>{unmet.itemName}</span>
                          <code className="finding-id">{unmet.itemId}</code>
                        </div>
                        <p className="muted small">
                          {unmet.criterionDescription}
                          {unmet.criterionId.length === 0
                            ? ''
                            : ` · 条件 ${unmet.criterionId}`}
                        </p>
                        <div className="completion-command">
                          <code>{unmet.closeHint}</code>
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => copyText(unmet.closeHint)}
                          >
                            复制关闭命令
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {entry.omitted > 0 ? (
                  <p className="muted small">… 另有 {entry.omitted} 条未显示</p>
                ) : null}
              </div>
            ))}

            {completionCommands.length === 0 ? null : (
              <div className="modal-actions">
                <button
                  type="button"
                  className="ghost"
                  onClick={() => copyText(completionCommands.join('\n'))}
                >
                  复制全部关闭命令（{completionCommands.length}）
                </button>
              </div>
            )}
          </>
        )}
      </div>
    );

  /**
   * 证据核对分节：条件 / 证据 / 检查 / 改动全部来自 audit-context/v1；
   * 草案预演与提案命令来自 buildAuditProposalCommand（与 CLI `audit propose` 同源）。
   * 页面只负责分组、文案与输入，不重算任何审查规则。
   */
  const auditPanel = (
    <div className="panel">
      <div className="between">
        <h2>证据核对</h2>
        {auditContext === null ? null : (
          <span className="muted small">
            {auditContext.schemaVersion} · revision {auditContext.revision}
          </span>
        )}
      </div>
      <p className="muted small">
        与 CLI `rdhub audit context` 同源：条件、证据、检查、发现与改动只读展示；
        草案只通过提案落库，不直接改事项。
      </p>

      {node.status !== 'review' ? (
        <p className="muted small">
          该事项不在 review 状态（当前 {node.status}），没有可核对的验收证据。
        </p>
      ) : auditContext === null ? (
        <p className="muted small">核对上下文不可用。</p>
      ) : (
        <>
          {auditContext.version === null ? (
            <p className="muted small">不在版本内：没有版本承诺与对账子句。</p>
          ) : (
            <p className="muted small">
              版本 {auditContext.version.name} · 对账 {auditContext.version.status} · 子句{' '}
              {auditContext.version.clauses.length} 条（覆盖 {auditContext.version.counts.covered} /
              未覆盖 {auditContext.version.counts.uncovered} / 未解释漂移{' '}
              {auditContext.version.counts.drift}）
            </p>
          )}

          <h4>条件 ({auditContext.criteria.length})</h4>
          {auditContext.criteria.length === 0 ? (
            <p className="muted small">没有必要的验收条件。</p>
          ) : (
            auditGroups.map((group) => (
              <section key={group.status}>
                <p className="muted small">
                  <Tag
                    tone={
                      group.status === 'met'
                        ? 'ok'
                        : group.status === 'unmet'
                          ? 'danger'
                          : 'warn'
                    }
                  >
                    {group.label}
                  </Tag>{' '}
                  {group.criteria.length} 条
                </p>
                <ul className="finding-list">
                  {group.criteria.map((criterion) => {
                    const check = criterion.check;
                    const hints = criterion.falsification?.hints ?? [];
                    const evidenceText =
                      criterion.evidenceIds.length === 0
                        ? '无关联证据'
                        : criterion.evidence.length === 0
                          ? `引用 ${criterion.evidenceIds.length} 条证据，但都不可解析`
                          : `${criterion.evidence
                              .map((entry) => `${entry.uri}（${entry.id}）`)
                              .join('、')}${
                              criterion.evidenceIds.length === criterion.evidence.length
                                ? ''
                                : `（另有 ${
                                    criterion.evidenceIds.length - criterion.evidence.length
                                  } 条不可解析）`
                            }`;
                    return (
                      <li key={criterion.id}>
                        <div className="finding-head">
                          <Tag
                            tone={
                              criterion.status === 'met'
                                ? 'ok'
                                : criterion.status === 'unmet'
                                  ? 'danger'
                                  : 'warn'
                            }
                          >
                            {AUDIT_CRITERION_STATUS_LABEL[criterion.status]}
                          </Tag>
                          <Tag
                            tone={
                              check.outcome === 'fail'
                                ? 'danger'
                                : check.outcome === 'stale'
                                  ? 'warn'
                                  : 'neutral'
                            }
                          >
                            检查 {CHECK_OUTCOME_LABEL[check.outcome]}
                          </Tag>
                          <strong>{criterion.description}</strong>
                          <code className="finding-id">{criterion.id}</code>
                        </div>
                        <p className="muted small">证据：{evidenceText}</p>
                        <p className="muted small">
                          检查：{CHECK_OUTCOME_LABEL[check.outcome]} · {checkDetails(check)}
                          {check.command === null ? '' : ` · ${check.command}`}
                        </p>
                        {check.output === null || check.output.length === 0 ? null : (
                          <details>
                            <summary className="muted small">
                              输出尾部 · {checkOutputSummary(check.output) ?? '（空）'}
                            </summary>
                            <pre className="mono">{check.output}</pre>
                          </details>
                        )}
                        <p className="muted small">
                          发现：{criterion.findings.length} 条
                          {criterion.findings.length === 0 ? '（无）' : ''}
                        </p>
                        {criterion.findings.length === 0 ? null : (
                          <ul>
                            {criterion.findings.map((finding) => (
                              <li key={finding.findingId} className="muted small">
                                {REVIEW_FINDING_STATUS_LABEL[finding.findingStatus]} ·{' '}
                                {reviewFindingKindLabel(finding.kind)} ·{' '}
                                {finding.status === 'open' ? '未处置' : '已处置'} ·{' '}
                                {finding.note.trim().length === 0 ? '（无说明）' : finding.note}
                                {finding.evidenceId === null
                                  ? ''
                                  : ` · 证据 ${finding.evidenceId}`}
                                {finding.changeId === null ? '' : ` · 改动 ${finding.changeId}`}
                              </li>
                            ))}
                          </ul>
                        )}
                        <p className="muted small">
                          可证伪提示：
                          {hints.length === 0
                            ? '无'
                            : hints.map((hint) => AUDIT_HINT_LABEL[hint]).join(' / ')}
                        </p>
                        <p className="muted small">
                          相关改动：{criterion.changeIds.length} 条（见下表）
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}

          <h4>可证伪提示分组 ({auditHintGroups.length})</h4>
          {auditHintGroups.length === 0 ? (
            <p className="muted small">没有可证伪提示。</p>
          ) : (
            <ul className="finding-list">
              {auditHintGroups.map((group) => (
                <li key={group.hint}>
                  <div className="finding-head">
                    <Tag tone="warn">{group.label}</Tag>
                    <code className="finding-id">{group.hint}</code>
                  </div>
                  <p className="muted small">
                    {group.criteria
                      .map((entry) => `${entry.description}（${entry.id}）`)
                      .join('、')}
                  </p>
                </li>
              ))}
            </ul>
          )}

          <h4>改动与 diff 工件 ({auditContext.changes.length})</h4>
          <p className="muted small">{auditArtifacts?.label}</p>
          {auditContext.changes.length === 0 ? (
            <p className="muted small">该事项还没有改动记录。</p>
          ) : (
            <ul className="finding-list">
              {auditContext.changes.map((change) => (
                <li key={change.changeId}>
                  <div className="timeline-head">
                    <code>{shortCommit(change.commit)}</code>
                    <span>{change.summary.length === 0 ? '（未填写摘要）' : change.summary}</span>
                    <Tag tone="neutral">revision {change.recordedRevision}</Tag>
                    <span className="muted small">{changeStatsText(change.stats)}</span>
                  </div>
                  {'unavailable' in change.artifact ? (
                    <p className="muted small">diff 不可用：{change.artifact.unavailable}</p>
                  ) : (
                    <details>
                      <summary className="muted small">
                        diff 工件 · {change.artifact.text.length} 字
                        {change.artifact.truncated
                          ? `（已截断，原 ${change.artifact.originalLength} 字）`
                          : ''}
                      </summary>
                      <pre className="mono">{change.artifact.text}</pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )}

          <h4>核对草案</h4>
          <p className="muted small">
            结构与引用由 core 校验（{auditContext.draft.schemaVersion}）：先预演，再记录提案。
          </p>
          <label className="field">
            <span>草案 JSON</span>
            <textarea
              rows={8}
              value={auditDraftText}
              placeholder={
                '{"item":"事项 id 或唯一名称","reason":"核对理由","verdict":"approve","assessments":[{"criterionId":"条件 id","verdict":"supported","note":"证据说明"}]}'
              }
              onChange={(event) => {
                setAuditDraftText(event.target.value);
                setAuditDraftError(null);
                setAuditNotice(null);
                setAuditPreview(null);
              }}
            />
          </label>
          <p className="muted small">预览：{auditDraftPreviewText(auditDraftText)}</p>
          <p className="muted small">
            上限：评估 {auditContext.draft.limits.assessments} 条 · note{' '}
            {auditContext.draft.limits.note} 字 · intent {auditContext.draft.limits.intent} 字 ·
            提案 reason {auditContext.draft.limits.proposalReason} 字。
          </p>
          <div className="proposal-actions">
            <button
              type="button"
              disabled={auditDraftText.trim().length === 0}
              onClick={previewAuditProposal}
            >
              预演
            </button>
            <button
              type="button"
              className="primary"
              disabled={
                !writable ||
                auditPreview === null ||
                !auditPreview.result.ok ||
                auditPreview.revision !== state.project.revision
              }
              onClick={recordAuditProposal}
            >
              记录提案
            </button>
          </div>
          {writable ? null : (
            <p className="muted small">只读成员可以预演，但不能记录提案。</p>
          )}
          {auditDraftError === null ? null : (
            <p className="notice notice-warn">{auditDraftError}</p>
          )}
          {auditNotice === null ? null : <p className="notice notice-ok">{auditNotice}</p>}
          {auditPreview === null ? null : (
            <section className="plan-result">
              <div className="panel-head">
                <h3>预演：{auditPreview.result.proposalId}</h3>
                <span
                  className={`plan-badge${auditPreview.result.ok ? ' is-applied' : ''}`}
                >
                  {auditPreview.result.ok ? '可记录' : '未通过'}
                </span>
              </div>
              <p className="muted small">
                基线 revision {auditPreview.result.baselineRevision} · 预演时当前{' '}
                {auditPreview.revision} · 现在 {state.project.revision} · blocking{' '}
                {auditPreview.result.blocking} / warning {auditPreview.result.warning}
              </p>
              {auditPreview.revision === state.project.revision ? null : (
                <p className="notice notice-warn">revision 已变化：重新预演后再记录。</p>
              )}
              {auditPreview.result.ok ? (
                <p className="muted small">
                  record_review：{auditPreview.result.reviewCommand.verdict} ·{' '}
                  {(auditPreview.result.reviewCommand.findings ?? []).length} 条发现 · diff +
                  {auditPreview.result.diff.added} ~{auditPreview.result.diff.updated} -
                  {auditPreview.result.diff.removed}
                </p>
              ) : null}
              {auditPreview.result.findings.length === 0 ? (
                <p className="muted small">没有检查发现。</p>
              ) : (
                <ul className="proposal-findings">
                  {auditPreview.result.findings.map((finding, index) => (
                    <li
                      key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                      className={`proposal-finding is-${
                        finding.severity === 'blocking' ? 'blocking' : 'warning'
                      }`}
                    >
                      <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                        {finding.severity}
                      </Tag>
                      <span>{finding.code}</span>
                      {finding.commandIndex === null ? null : (
                        <span className="muted small">第 {finding.commandIndex + 1} 条</span>
                      )}
                      <span>{finding.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );

  const assignmentStale =
    assignment === null ? null : assignmentStaleText(assignment, state.project.revision);
  const submissionView =
    submissionPreview === null ? null : submissionPreviewView(submissionPreview.result);
  const submissionPlaceholder =
    assignment === null
      ? '{"schemaVersion":"submission/v1","reason":"本次提交解决了什么","operations":[...]}'
      : `{"schemaVersion":"submission/v1","item":"${assignment.submission.item}","reason":"本次提交解决了什么","baseRevision":${assignment.submission.baseRevision},"operations":[{"type":"add_progress_record","kind":"implementation","content":"做了什么"}]}`;

  /**
   * 作业单分节：生成 / 复制 / 结果文本校验 / 预演与成案 / 提案结果展示。
   * 作业单与预演全部直接调用 core；成案只提交 record_proposal，
   * 批准与应用仍走既有「预审提案」路径。
   */
  const assignmentPanel = (
    <div className="panel">
      <div className="between">
        <h2>作业单</h2>
        {assignment === null ? null : (
          <span className="muted small">
            {assignment.schemaVersion} · revision {assignment.revision}
          </span>
        )}
      </div>
      <p className="muted small">
        与 CLI `rdhub work assign` / `work submit` 同源：作业单是只读投影；
        结果只编译成提案，批准与应用仍在「预审提案」中进行，不直接写入。
      </p>
      <div className="proposal-actions">
        <button type="button" onClick={generateAssignment}>
          生成作业单
        </button>
        {assignment === null ? null : (
          <>
            <button type="button" onClick={copyAssignmentJson}>
              复制作业单 JSON
            </button>
            <button type="button" onClick={copyAssignmentTemplate}>
              复制结果模板
            </button>
          </>
        )}
      </div>
      {assignmentNotice === null ? null : <p className="muted small">{assignmentNotice}</p>}
      {assignmentError === null ? null : <p className="notice notice-warn">{assignmentError}</p>}
      {assignmentStale === null ? null : <p className="notice notice-warn">{assignmentStale}</p>}
      {assignment === null ? null : (
        <>
          <ul className="assignment-summary">
            {assignmentSummaryLines(assignment).map((line) => (
              <li key={line} className="muted small">
                {line}
              </li>
            ))}
          </ul>
          <details className="assignment-steps">
            <summary className="muted small">
              提交步骤（{assignment.submission.steps.length}）
            </summary>
            <ol>
              {assignment.submission.steps.map((step) => (
                <li key={step} className="muted small">
                  <code>{step}</code>
                </li>
              ))}
            </ol>
          </details>

          <h4>结果文本</h4>
          <p className="muted small">
            粘贴 submission/v1 JSON。结构、槽位、基线与引用先由 core 在本地校验；
            预演只构建提案，不写库。检查（record_check）只是 Agent 提供的事实，
            Web 不执行命令，也不构成服务端执行证明。
          </p>
          <label className="field">
            <span>结果 JSON</span>
            <textarea
              rows={8}
              value={submissionText}
              placeholder={submissionPlaceholder}
              onChange={(event) => {
                setSubmissionText(event.target.value);
                setSubmissionError(null);
                setSubmissionNotice(null);
                setSubmissionPreview(null);
              }}
            />
          </label>
          <p className="muted small">预览：{submissionTextPreview(submissionText)}</p>
          <div className="proposal-actions">
            <button
              type="button"
              disabled={submissionText.trim().length === 0 || submissionSubmitting}
              onClick={previewSubmissionProposal}
            >
              预演
            </button>
            <button
              type="button"
              className="primary"
              disabled={
                !writable ||
                submissionSubmitting ||
                submissionPreview === null ||
                !submissionPreview.result.ok ||
                submissionPreview.revision !== state.project.revision
              }
              onClick={recordSubmissionProposal}
            >
              {submissionSubmitting ? '记录中…' : '记录提案'}
            </button>
          </div>
          {writable ? null : (
            <p className="muted small">只读成员可以预演，但不能记录提案。</p>
          )}
          {submissionError === null ? null : (
            <p className="notice notice-warn">{submissionError}</p>
          )}
          {submissionNotice === null ? null : (
            <p className="notice notice-ok">{submissionNotice}</p>
          )}
          {submissionPreview === null || submissionView === null ? null : (
            <section className="plan-result">
              <div className="panel-head">
                <h3>预演：{submissionView.proposalId}</h3>
                <span className={`plan-badge${submissionView.ok ? ' is-applied' : ''}`}>
                  {submissionView.ok ? '可记录' : '未通过'}
                </span>
              </div>
              <p className="muted small">
                变更集 {submissionView.planId} · 基线 revision{' '}
                {submissionView.baselineRevision} · 预演时当前 {submissionPreview.revision} ·
                现在 {state.project.revision} · blocking {submissionView.blocking} / warning{' '}
                {submissionView.warning}
                {submissionView.diffText === null ? '' : ` · 差异 ${submissionView.diffText}`}
              </p>
              {submissionPreview.revision === state.project.revision ? null : (
                <p className="notice notice-warn">revision 已变化：重新预演后再记录。</p>
              )}
              <p className="muted small">
                操作 {submissionView.operationLines.length} 条 · 命令{' '}
                {submissionView.commandCount} 条
              </p>
              <ul className="proposal-findings">
                {submissionView.operationLines.map((line, index) => (
                  <li key={`operation-${index}`} className="proposal-finding">
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
              <h4>内嵌命令</h4>
              {submissionView.commandLines.length === 0 ? (
                <p className="muted small">没有编译出命令。</p>
              ) : (
                <ul className="proposal-findings">
                  {submissionView.commandLines.map((line, index) => (
                    <li key={`command-${index}`} className="proposal-finding">
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              )}
              {submissionView.commandLinesTruncatedText === null ? null : (
                <p className="muted small">{submissionView.commandLinesTruncatedText}</p>
              )}
              <h4>检查发现</h4>
              {submissionView.findings.length === 0 ? (
                <p className="muted small">没有检查发现。</p>
              ) : (
                <ul className="proposal-findings">
                  {submissionView.findings.map((finding, index) => (
                    <li
                      key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                      className={`proposal-finding is-${
                        finding.severity === 'blocking' ? 'blocking' : 'warning'
                      }`}
                    >
                      <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                        {finding.severity}
                      </Tag>
                      <span>{finding.code}</span>
                      {finding.commandIndex === null ? null : (
                        <span className="muted small">第 {finding.commandIndex + 1} 条</span>
                      )}
                      <span>{finding.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );

  const captureContext = captureBuild.context;
  const captureWindowView =
    captureContext === null ? null : captureWindowSummary(captureContext.window);
  const captureEmpty = captureContext === null ? null : captureEmptyStates(captureContext);
  const capturePreviewView =
    capturePreview === null ? null : captureProposalView(capturePreview.result);

  /**
   * 收工归档分节：窗口 / 改动 / 回合 / 记录 / 记忆 / 问询全部来自 capture-context/v1；
   * 草案预演与提案命令来自 buildCaptureProposalCommand（与 CLI `rdhub capture` / `capture propose` 同源）。
   * 页面只负责分组、文案与输入，不重算任何规则。
   */
  const capturePanel = (
    <div className="panel">
      <div className="between">
        <h2>收工归档</h2>
        {captureContext === null ? null : (
          <span className="muted small">
            {captureContext.schemaVersion} · revision {captureContext.baseRevision}
          </span>
        )}
      </div>
      <p className="muted small">
        与 CLI `rdhub capture` 同源：窗口、改动、回合、记录、记忆与问询只读展示；
        草案只通过提案落库，不直接改事项。
      </p>
      <label className="field">
        <span>since revision（不含；留空从项目开始）</span>
        <input
          value={captureSince}
          inputMode="numeric"
          placeholder={`0–${state.project.revision}`}
          onChange={(event) => {
            setCaptureSince(event.target.value);
            setCaptureDraftError(null);
            setCaptureNotice(null);
          }}
        />
      </label>
      {captureBuild.error === null ? null : (
        <p className="notice notice-warn">{captureBuild.error}</p>
      )}
      {captureContext === null || captureWindowView === null || captureEmpty === null ? null : (
        <>
          <p className="muted small">
            窗口 {captureWindowView.revisionLabel} · {captureWindowView.sinceLabel} · 改动{' '}
            {captureWindowView.changes.total} 条 · 回合 {captureWindowView.turns.total} 个
            {captureWindowView.empty ? ` · ${CAPTURE_WINDOW_EMPTY_TEXT}` : ''}
          </p>

          <h4>改动 ({captureContext.window.changes.total})</h4>
          {captureEmpty.changes === null ? (
            <>
              <ul className="finding-list">
                {captureContext.window.changes.entries.map((change) => (
                  <li key={change.changeId}>
                    <div className="timeline-head">
                      <Tag tone="neutral">revision {change.recordedRevision}</Tag>
                      {change.filesTruncated ? <Tag tone="warn">文件已截断</Tag> : null}
                    </div>
                    <p>{captureChangeLine(change)}</p>
                  </li>
                ))}
              </ul>
              {captureWindowView.changes.truncatedText === null ? null : (
                <p className="muted small">{captureWindowView.changes.truncatedText}</p>
              )}
            </>
          ) : (
            <p className="muted small">{captureEmpty.changes}</p>
          )}

          <h4>回合 ({captureContext.window.turns.total})</h4>
          {captureEmpty.turns === null ? (
            <>
              <ul className="finding-list">
                {captureContext.window.turns.entries.map((turn) => {
                  const view = captureTurnView(turn);
                  return (
                    <li key={turn.workPlanId}>
                      <div className="timeline-head">
                        <Tag tone="neutral">revision {turn.revision}</Tag>
                        <Tag tone={turn.handoff === 'applied' ? 'ok' : 'warn'}>
                          {view.handoffLabel}
                        </Tag>
                        <code>{turn.workPlanId}</code>
                      </div>
                      <p className="muted small">
                        裁决 {turn.verdict} · 回流 {turn.handoffPlanId}
                      </p>
                      <p className="muted small">命令：{view.commandTypesText}</p>
                    </li>
                  );
                })}
              </ul>
              {captureWindowView.turns.truncatedText === null ? null : (
                <p className="muted small">{captureWindowView.turns.truncatedText}</p>
              )}
            </>
          ) : (
            <p className="muted small">{captureEmpty.turns}</p>
          )}

          <h4>最近推进记录 ({captureContext.records.length})</h4>
          {captureEmpty.records === null ? (
            <ul className="finding-list">
              {captureContext.records.map((record) => (
                <li key={record.id}>
                  <div className="timeline-head">
                    <small>{stamp(record.createdAt)}</small>
                  </div>
                  <p>{record.content}</p>
                  <p className="muted small">{captureRecordMeta(record)}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">{captureEmpty.records}</p>
          )}

          <h4>有效记忆 ({captureContext.memory.total})</h4>
          {captureEmpty.memory === null ? (
            <>
              <ul className="finding-list">
                {captureContext.memory.entries.map((entry) => (
                  <li key={entry.id}>
                    <p>{entry.text}</p>
                    <p className="muted small">
                      {entry.kind} · {entry.status} · revision {entry.source.revision}
                    </p>
                  </li>
                ))}
              </ul>
              {captureContext.memory.truncated ? (
                <p className="muted small">
                  仅显示前 {captureContext.memory.entries.length} 条，共{' '}
                  {captureContext.memory.total} 条（已截断）
                </p>
              ) : null}
            </>
          ) : (
            <p className="muted small">{captureEmpty.memory}</p>
          )}

          <h4>未回答问询 ({captureContext.inquiries.total})</h4>
          {captureEmpty.inquiries === null ? (
            <ul className="finding-list">
              {captureContext.inquiries.entries.map((entry) => (
                <li key={entry.id}>
                  <div className="timeline-head">
                    <Tag tone={entry.blocking ? 'danger' : 'warn'}>
                      {entry.blocking ? '阻塞' : '待回答'}
                    </Tag>
                    <span className="muted small">revision {entry.askedRevision}</span>
                    {entry.scopeName === null ? null : (
                      <span className="muted small">{entry.scopeName}</span>
                    )}
                  </div>
                  <p>{entry.question}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">{captureEmpty.inquiries}</p>
          )}

          <h4>收工草案</h4>
          <p className="muted small">
            结构与引用由 core 校验（{captureContext.outputContract.schemaVersion}）：先预演，再记录提案。
            五节映射：
            {captureContext.outputContract.sections
              .map(
                (section) =>
                  `${section} → ${captureContext.outputContract.commands[section]}`,
              )
              .join('；')}
          </p>
          <label className="field">
            <span>草案 JSON</span>
            <textarea
              rows={8}
              value={captureDraftText}
              placeholder={`{"schemaVersion":"capture-draft/v1","item":"${node.id}","reason":"收工整理","progress":{"value":0.5}}`}
              onChange={(event) => {
                setCaptureDraftText(event.target.value);
                setCaptureDraftError(null);
                setCaptureNotice(null);
                setCapturePreview(null);
              }}
            />
          </label>
          <p className="muted small">预览：{captureDraftPreviewText(captureDraftText)}</p>
          <div className="proposal-actions">
            <button
              type="button"
              disabled={captureDraftText.trim().length === 0}
              onClick={previewCaptureProposal}
            >
              预演
            </button>
            <button
              type="button"
              className="primary"
              disabled={
                !writable ||
                capturePreview === null ||
                !capturePreview.result.ok ||
                capturePreview.revision !== state.project.revision
              }
              onClick={recordCaptureProposal}
            >
              记录提案
            </button>
          </div>
          {writable ? null : (
            <p className="muted small">只读成员可以预演，但不能记录提案。</p>
          )}
          {captureDraftError === null ? null : (
            <p className="notice notice-warn">{captureDraftError}</p>
          )}
          {captureNotice === null ? null : (
            <p className="notice notice-ok">{captureNotice}</p>
          )}
          {capturePreview === null || capturePreviewView === null ? null : (
            <section className="plan-result">
              <div className="panel-head">
                <h3>预演：{capturePreviewView.proposalId}</h3>
                <span
                  className={`plan-badge${capturePreviewView.ok ? ' is-applied' : ''}`}
                >
                  {capturePreviewView.ok ? '可记录' : '未通过'}
                </span>
              </div>
              <p className="muted small">
                基线 revision {capturePreviewView.baselineRevision} · 预演时当前{' '}
                {capturePreview.revision} · 现在 {state.project.revision} · blocking{' '}
                {capturePreviewView.blocking} / warning {capturePreviewView.warning}
                {capturePreviewView.diffText === null
                  ? ''
                  : ` · 差异 ${capturePreviewView.diffText}`}
              </p>
              {capturePreview.revision === state.project.revision ? null : (
                <p className="notice notice-warn">revision 已变化：重新预演后再记录。</p>
              )}
              <p className="muted small">
                命令 {capturePreviewView.totalCommands} 条：
                {capturePreviewView.sections
                  .map((entry) => `${entry.label} ${entry.count}`)
                  .join(' · ')}
              </p>
              {capturePreviewView.commandPreview.lines.length === 0 ? (
                <p className="muted small">草案没有编译出命令。</p>
              ) : (
                <ul className="proposal-findings">
                  {capturePreviewView.commandPreview.lines.map((line) => (
                    <li key={line} className="proposal-finding">
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              )}
              {capturePreviewView.commandPreview.truncatedText === null ? null : (
                <p className="muted small">
                  {capturePreviewView.commandPreview.truncatedText}
                </p>
              )}
              {capturePreviewView.findings.length === 0 ? (
                <p className="muted small">没有检查发现。</p>
              ) : (
                <ul className="proposal-findings">
                  {capturePreviewView.findings.map((finding, index) => (
                    <li
                      key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                      className={`proposal-finding is-${
                        finding.severity === 'blocking' ? 'blocking' : 'warning'
                      }`}
                    >
                      <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                        {finding.severity}
                      </Tag>
                      <span>{finding.code}</span>
                      {finding.commandIndex === null ? null : (
                        <span className="muted small">第 {finding.commandIndex + 1} 条</span>
                      )}
                      <span>{finding.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );

  /**
   * 预审提案裁决面：展示 AI 当时看到的同一份事实（裁决 / 发现 / 差异），
   * 接受只走既有 plan apply，驳回只走既有 plan reject；不在这里重算合法性。
   */
  const preReviewPanel = (
    <div className="panel">
      <div className="between">
        <h2>预审提案 ({preReviewViews.length})</h2>
        <span className="muted small">
          接受 = 批准（如未批准）+ 应用；驳回 = 记录 plan.rejected
        </span>
      </div>
      <p className="muted small">
        提案、检查与命令都来自事件事实；接受只应用提案自己的命令，不改变事项状态，
        也不替代验收门禁。合法性与基线冲突由服务端命令层判断。
      </p>
      {preReviewViews.length === 0 ? (
        <p className="muted small">暂无待处理的预审提案。</p>
      ) : (
        <ul className="plan-proposal-list">
          {preReviewViews.map(({ proposal, reviews, current }) => {
            const acceptBusy = proposalBusy === `${proposal.proposalId}:accept`;
            const rejectBusy = proposalBusy === `${proposal.proposalId}:reject`;
            return (
              <li key={proposal.proposalId} className="plan-proposal-item">
                <ProposalDetail proposal={proposal} currentRevision={state.project.revision} />

                {proposal.resolution === null ? null : (
                  <p className="muted small">
                    裁决：
                    {proposal.resolution.decision === 'approve' ? '已批准' : '已驳回'} · revision{' '}
                    {proposal.resolution.projectRevision} ·{' '}
                    {proposal.resolution.reason ?? '（未记录原因）'}
                  </p>
                )}

                <section className="proposal-section">
                  <h4>预审裁决与发现</h4>
                  {reviews.length === 0 ? (
                    <p className="muted small">提案里没有 record_review 命令。</p>
                  ) : (
                    reviews.map((review, index) => (
                      <div key={`${review.itemId}-${index}`} className="proposal-review-view">
                        <p>
                          <Tag tone={review.verdict === 'approve' ? 'ok' : 'danger'}>
                            {review.verdictLabel}
                          </Tag>{' '}
                          <code>{review.itemId}</code>
                        </p>
                        <p>{review.reason}</p>
                        {review.findings.length === 0 ? (
                          <p className="muted small">没有发现。</p>
                        ) : (
                          <ul className="proposal-findings">
                            {review.findings.map((finding) => (
                              <li
                                key={finding.criterionId}
                                className={`proposal-finding is-${
                                  finding.status === 'fail' || finding.status === 'blocked'
                                    ? 'blocking'
                                    : 'warning'
                                }`}
                              >
                                <Tag
                                  tone={
                                    finding.status === 'pass'
                                      ? 'ok'
                                      : finding.status === 'fail' ||
                                          finding.status === 'blocked'
                                        ? 'danger'
                                        : 'warn'
                                  }
                                >
                                  {finding.statusLabel}
                                </Tag>
                                <span>{finding.kindLabel}</span>
                                <strong>
                                  {finding.description ??
                                    `未知条件（${finding.criterionId}）`}
                                </strong>
                                <span className="muted small">
                                  当前条件：
                                  {finding.criterionExists
                                    ? (finding.currentStatus ?? '未知')
                                    : '不存在'}
                                </span>
                                {finding.note.length === 0 ? null : (
                                  <span>{finding.note}</span>
                                )}
                                {finding.evidenceId === null ? null : (
                                  <code className="proposal-finding-entity">
                                    证据 {finding.evidenceId}
                                    {finding.evidenceKnown === false ? '（未知）' : ''}
                                  </code>
                                )}
                                {finding.changeId === null ? null : (
                                  <code className="proposal-finding-entity">
                                    改动 {finding.changeId}
                                    {finding.changeKnown === false ? '（未知）' : ''}
                                  </code>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))
                  )}
                </section>

                <section className="proposal-section">
                  <h4>与当前事实的差异</h4>
                  <p className="muted small">
                    提案记录于 revision {current.recordedRevision}（基线{' '}
                    {current.baselineRevision}），当前 revision {current.currentRevision}
                    {current.revisionDrift === 0
                      ? '，没有前进'
                      : `，已前进 ${current.revisionDrift}`}
                    。
                  </p>
                  {current.baselineExpired ? (
                    <p className="notice notice-warn">
                      基线已过期：接受会返回服务端 VERSION_CONFLICT，请重新提案。
                    </p>
                  ) : null}
                  {current.preview.kind === 'ok' ? (
                    <p className="muted small">
                      按当前事实可预演：{current.preview.steps} 条命令；实体变更 +
                      {current.preview.diff.summary.added} ~
                      {current.preview.diff.summary.updated} -
                      {current.preview.diff.summary.removed}
                      {current.preview.diffMatchesRecorded
                        ? '（与提案记录的差异一致）'
                        : `（提案记录 +${proposal.diff.added} ~${proposal.diff.updated} -${proposal.diff.removed}，当前事实已变化）`}
                    </p>
                  ) : current.preview.kind === 'failed' ? (
                    <p className="notice notice-warn">
                      按当前事实预演失败：第 {current.preview.failure.index + 1} 条{' '}
                      {current.preview.failure.type}（{current.preview.failure.code}）：
                      {current.preview.failure.message}
                    </p>
                  ) : (
                    <p className="notice notice-warn">
                      {current.preview.code}：{current.preview.message}
                    </p>
                  )}
                </section>

                {writable ? (
                  <div className="proposal-action-form">
                    <label className="field">
                      <span>
                        驳回原因<em className="required">驳回时必填</em>
                      </span>
                      <textarea
                        rows={2}
                        value={proposalRejectReasons[proposal.proposalId] ?? ''}
                        disabled={proposalBusy !== null}
                        placeholder="说明为什么驳回这份预审…"
                        onChange={(event) => {
                          const value = event.target.value;
                          setProposalRejectReasons((current) => ({
                            ...current,
                            [proposal.proposalId]: value,
                          }));
                          setProposalError(null);
                        }}
                      />
                    </label>
                    <div className="proposal-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={proposalBusy !== null}
                        onClick={() => acceptProposalAction(proposal)}
                      >
                        {acceptBusy
                          ? '接受中…'
                          : proposal.status === 'proposed'
                            ? '接受（批准并应用）'
                            : '应用已批准提案'}
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={proposalBusy !== null || proposal.status !== 'proposed'}
                        onClick={() => rejectProposalAction(proposal)}
                      >
                        {rejectBusy ? '驳回中…' : '驳回提案'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="notice notice-warn">只读成员可以查看提案，但不能裁决。</p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {proposalError === null ? null : <p className="notice notice-warn">{proposalError}</p>}
      {proposalNotice === null ? null : <p className="notice notice-ok">{proposalNotice}</p>}

      {appliedProposal === null ? null : (
        <section className="plan-result">
          <div className="panel-head">
            <h3>应用结果：{appliedProposal.proposalId}</h3>
            <span className="plan-badge is-applied">已落库</span>
          </div>
          <p className="muted small">
            revision {appliedProposal.startRevision} → {appliedProposal.revision}
            ；以下审查与发现从应用后的状态读回。
          </p>
          {appliedReviews.length === 0 ? (
            <p className="muted small">还没有读回新审查：刷新后重试。</p>
          ) : (
            <ul className="proposal-findings">
              {appliedReviews.map((review) => (
                <li
                  key={review.reviewId ?? `review-${review.projectRevision}`}
                  className="proposal-finding"
                >
                  <Tag tone={review.verdict === 'approve' ? 'ok' : 'danger'}>
                    {review.verdictLabel}
                  </Tag>
                  <span className="muted small">
                    revision {review.projectRevision} · {review.reviewId ?? '未知审查 id'}
                  </span>
                  <span>{review.reason ?? '（未记录原因）'}</span>
                  {review.findings.map((finding) => (
                    <span key={finding.criterionId} className="muted small">
                      {finding.statusLabel} · {finding.kindLabel} ·{' '}
                      {finding.description ?? `未知条件（${finding.criterionId}）`}
                      {finding.note.length === 0 ? '' : ` · ${finding.note}`}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );

  const inquiryPanel = (
    <div className="panel">
      <div className="between">
        <h2>问询 ({inquiries.length})</h2>
        <button
          type="button"
          className="ghost"
          onClick={() => setShowAllInquiries((value) => !value)}
        >
          {showAllInquiries ? '只看未答' : '显示全部'}
        </button>
      </div>
      <p className="muted small">
        来自 inquiry/v1 投影：该事项、所属版本与项目范围；不重算范围或严重度。
      </p>
      {inquiries.length === 0 ? (
        <p className="muted small">{inquiryListEmptyText(showAllInquiries)}</p>
      ) : (
        <ul className="inquiry-list">
          {inquiries.map((entry) => {
            const recommendation = inquiryRecommendationText(entry);
            const answered = inquiryAnsweredText(entry);
            return (
              <li key={entry.id} className={`inquiry-entry is-${entry.status}`}>
                <div className="timeline-head">
                  <Tag
                    tone={
                      entry.status === 'answered' ? 'ok' : entry.blocking ? 'danger' : 'warn'
                    }
                  >
                    {entry.status === 'answered'
                      ? '已回答'
                      : entry.blocking
                        ? '阻塞'
                        : '待回答'}
                  </Tag>
                  <Tag tone="muted">{inquiryScopeText(entry)}</Tag>
                  <span className="muted small">{inquiryAgeText(entry)}</span>
                  <span className="muted small">提问者：{entry.askedBy}</span>
                  <span className="muted small">revision {entry.askedRevision}</span>
                </div>
                <p>{entry.question}</p>
                <p className="muted small">选项：{inquiryOptionsText(entry)}</p>
                {recommendation === null ? null : (
                  <p className="muted small">{recommendation}</p>
                )}
                {answered === null ? null : <p className="muted small">{answered}</p>}
                {entry.answer === null ? null : (
                  <p className="muted small">
                    回答者：{entry.answer.answeredBy} · revision {entry.answer.answeredRevision} ·{' '}
                    {stamp(entry.answer.answeredAt)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  const goalPanel = (
    <div className="panel">
      <div className="between">
        <h2>挂载目标 ({goals.length})</h2>
        {writable ? <button type="button" onClick={() => setCreating((value) => !value)}>＋ 挂载目标</button> : null}
      </div>
      {creating && writable ? (
        <div className="form-row item-create-goal">
          <label>目标名称<input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="例如：完成首版配置" /></label>
          <label>范围
            <select value={newScope} onChange={(event) => setNewScope(event.target.value as 'version' | 'longterm')}>
              <option value="longterm">长线目标</option>
              <option value="version">版本目标</option>
            </select>
          </label>
          {newScope === 'version' ? (
            <label>所属版本
              <select value={newVersion} onChange={(event) => setNewVersion(event.target.value)}>
                <option value="">选择版本</option>
                {versions.map((version) => <option key={version.id} value={version.id}>{version.name}</option>)}
              </select>
            </label>
          ) : null}
          <button type="button" disabled={!newName.trim()} onClick={submitGoal}>创建并挂载</button>
        </div>
      ) : null}
      <div className="evo-list">
        {goals.map(goalCard)}
        {goals.length === 0 ? <p className="muted small">暂无挂载目标，可先创建目标。</p> : null}
      </div>
    </div>
  );

  return (
    <div className="page-body item-detail-page">
      <DetailBar
        onBack={onBack}
        kind="事项"
        context={parentName}
        actions={
          <>
            {writable ? (
              <button
                type="button"
                className="ghost"
                onClick={() => { setItemError(null); setEditingItem(true); }}
              >
                编辑事项
              </button>
            ) : null}
            {writable ? (
              <button type="button" className="primary" onClick={() => setRecording((value) => !value)}>
                ＋ 推进记录
              </button>
            ) : null}
          </>
        }
      />
      <div className="item-detail-hero">
        <div className="eyebrow">ITEM / 事项详情</div>
        <h1>{node.name}</h1>
        <p>{node.goal || '（未填写目标）'}</p>
      </div>

        <div className="panel item-active-panel">
          <div className="between">
            <div>
              <strong>事项活跃状态</strong>
              <p className="muted small">仅代表关注范围，不代表事项完成度</p>
            </div>
            {writable ? (
              <button
                type="button"
                className={`item-switch${active ? ' on' : ''}`}
                onClick={() => onCommand({ type: 'set_item_active', nodeId: node.id, active: !active })}
              >
                {active ? '● 活跃' : '○ 不活跃'}
              </button>
            ) : (
              <Tag tone={active ? 'ok' : 'neutral'}>{active ? '活跃' : '不活跃'}</Tag>
            )}
          </div>
          <div className="item-chips">
            {node.systemIds.map((id) => <Tag key={id} tone="neutral">◇ {systemName(id)}</Tag>)}
            {overrides.map((item) => (
              <span className="muted small" key={item.id}>
                {systemName(item.systemId ?? '')}：{item.active ? '活跃' : '不活跃'}
              </span>
            ))}
          </div>
        </div>

        <div className="panel">
          <div className="detail-card-title">关联文档</div>
          {docLinks.length > 0 ? (
            <ul className="doc-links">
              {docLinks.map((doc) => (
                <li key={doc.url}>
                  {docKind(doc.url) ? <Tag tone="neutral">{docKind(doc.url)}</Tag> : null}
                  {doc.url.startsWith('repo://') ? (
                    <span className="mono" title="在仓库主机执行 rdhub local resolve 解析">
                      {doc.title || doc.url}
                    </span>
                  ) : (
                    <a href={doc.url} target="_blank" rel="noreferrer">
                      {doc.title || doc.url}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">还没有关联文档</p>
          )}
          <p className="muted small">添加或移除请在「编辑事项」中操作。</p>
        </div>

        <div className="panel">
          <div className="between">
            <div>
              <strong>前置依赖</strong>
              <p className="muted small">只有前置事项完成后，这个事项才可开工。</p>
            </div>
          </div>
          {node.blockedBy.length === 0 ? (
            <p className="muted small">没有阻塞。</p>
          ) : (
            <ul className="dep-list">
              {node.blockedBy.map((reason) => (
                <li key={`${reason.prerequisiteId}-${reason.type}`}>
                  <Tag tone="danger">阻塞</Tag>
                  <span className="dep-name">
                    {all.find((item) => item.id === reason.prerequisiteId)?.name ?? reason.prerequisiteId}
                  </span>
                  <span className="muted small">
                    {reason.type === 'prerequisite_incomplete'
                      ? '未完成'
                      : reason.type === 'prerequisite_cancelled'
                        ? '已取消'
                        : '不存在'}
                    {reason.rootCauseId && reason.rootCauseId !== reason.prerequisiteId
                      ? `（根因：${all.find((item) => item.id === reason.rootCauseId)?.name ?? reason.rootCauseId}）`
                      : ''}
                  </span>
                  {writable ? (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onCommand({
                        type: 'remove_dependency',
                        prerequisiteId: reason.prerequisiteId,
                        dependentId: node.id,
                      })}
                    >
                      移除
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {writable ? (
            <div className="row">
              <select value={prerequisite} onChange={(event) => setPrerequisite(event.target.value)}>
                <option value="">选择前置事项…</option>
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={prerequisite === ''}
                onClick={() => {
                  if (!prerequisite) return;
                  onCommand({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: node.id });
                  setPrerequisite('');
                }}
              >
                添加依赖
              </button>
            </div>
          ) : null}
        </div>

        {progressNotes.length > 0 ? (
          <div className="panel">
            <div className="detail-card-title">历史备注</div>
            <ul className="note-list">
              {progressNotes.map((note, index) => (
                <li key={`${note.createdAt}-${index}`}>
                  <span className="note-text">{note.text}</span>
                  <span className="muted small">{stamp(note.createdAt)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {recording && writable ? (
          <div className="panel evo-form">
            <h2>新增推进记录</h2>
            <div className="form-row">
              <label>推进类型
                <select value={recordKind} onChange={(event) => setRecordKind(event.target.value as 'implementation' | 'exploration')}>
                  <option value="implementation">实现性推进</option>
                  <option value="exploration">探索性推进</option>
                </select>
              </label>
              <label>推进内容<input value={recordText} onChange={(event) => setRecordText(event.target.value)} /></label>
            </div>
            <div className="form-row">
              <label>认知<input value={recordCognition} onChange={(event) => setRecordCognition(event.target.value)} /></label>
              <label>决策<input value={recordDecision} onChange={(event) => setRecordDecision(event.target.value)} /></label>
            </div>
            <div className="form-row">
              <button type="button" disabled={!recordText.trim()} onClick={submitRecord}>保存记录</button>
              <button type="button" onClick={() => setRecording(false)}>取消</button>
            </div>
          </div>
        ) : null}

        <div className="tab-strip">
          <button type="button" className={tab === 'all' ? 'tab active' : 'tab'} onClick={() => setTab('all')}>事项概览</button>
          <button type="button" className={tab === 'goals' ? 'tab active' : 'tab'} onClick={() => setTab('goals')}>挂载目标</button>
          <button type="button" className={tab === 'history' ? 'tab active' : 'tab'} onClick={() => setTab('history')}>推进记录</button>
          <button type="button" className={tab === 'changes' ? 'tab active' : 'tab'} onClick={() => setTab('changes')}>改动记录</button>
          <button type="button" className={tab === 'reviews' ? 'tab active' : 'tab'} onClick={() => setTab('reviews')}>审查历史</button>
        </div>

        {tab !== 'history' && tab !== 'changes' && tab !== 'reviews' ? goalPanel : null}
        {tab !== 'goals' && tab !== 'changes' && tab !== 'reviews' ? timeline : null}
        {tab !== 'goals' && tab !== 'history' && tab !== 'reviews' ? changeTimeline : null}
        {tab === 'all' || tab === 'reviews' ? preReviewPanel : null}
        {tab === 'all' ? completionPanel : null}
        {tab === 'all' || tab === 'reviews' ? judgmentPanel : null}
        {tab === 'all' || tab === 'reviews' ? auditPanel : null}
        {tab === 'all' || tab === 'reviews' ? challengePanel : null}
        {tab === 'all' || tab === 'reviews' ? verificationPanel : null}
        {tab === 'all' || tab === 'reviews' ? witnessPanel : null}
        {tab === 'all' ? assignmentPanel : null}
        {tab === 'all' ? (
          <RoundPanel
            key={node.id}
            itemId={node.id}
            revision={state.project.revision}
            state={state}
            context={proposalContext}
            view={roundData.view}
            projectionError={roundData.error}
            writable={writable}
            onRunCommands={onRunCommands}
          />
        ) : null}
        {tab === 'all' ? capturePanel : null}
        {tab === 'all' || tab === 'reviews' ? reviewFindingsPanel : null}
        {tab === 'all' || tab === 'reviews' ? reviewPanel : null}
        {tab === 'all' ? inquiryPanel : null}

        {editingItem ? (
          <NodeDialog
            title="编辑事项"
            fields={[
              { key: 'name', label: '事项名称', initial: node.name, required: true },
              {
                key: 'goal',
                label: '目标',
                type: 'textarea',
                initial: node.goal,
                placeholder: '这个节点要交付什么',
              },
              {
                key: 'weight',
                label: '权重',
                type: 'number' as const,
                placeholder: `当前 ${node.weight}`,
                hint: '相对父容器的权重，必须大于 0；留空保持当前权重。',
              },
              {
                key: 'systems',
                label: '从属系统',
                type: 'multi' as const,
                options: systemOptions,
                initial: node.systemIds.join(','),
                hint: '勾选该事项归属的系统；系统不是父节点。',
              },
              {
                key: 'docLinks',
                label: '关联文档',
                type: 'textarea',
                initial: docLinks
                  .map((doc) => (doc.title ? `${doc.title}|${doc.url}` : doc.url))
                  .join('\n'),
                placeholder: '每行一条：标题|链接',
                hint: '每行一条，标题可省略；保存后更新事项的关联文档列表。',
              },
            ]}
            submitLabel="保存修改"
            busy={itemSaving}
            error={itemError}
            onClose={() => { setEditingItem(false); setItemError(null); }}
            onSubmit={(values) => {
              const weightText = (values['weight'] ?? '').trim();
              const weight = weightText === '' ? undefined : Number(weightText);
              if (weight !== undefined && (!Number.isFinite(weight) || weight <= 0)) {
                setItemError('权重必须是大于 0 的有限数');
                return;
              }
              const weightChanged = weight !== undefined && weight !== node.weight;
              setItemSaving(true);
              setItemError(null);
              const parsedDocs = (values['docLinks'] ?? '')
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean)
                .map((line) => {
                  const parts = line.split('|');
                  const title = (parts[0] ?? '').trim();
                  const url = parts.slice(1).join('|').trim();
                  return url ? { url, title } : { url: line };
                });
              const desired = new Set(
                (values['systems'] ?? '').split(',').map((id) => id.trim()).filter(Boolean),
              );
              const current = new Set(node.systemIds);
              void (async () => {
                await onUpdateNode(node.id, {
                  name: values['name']?.trim() ?? node.name,
                  goal: values['goal']?.trim() ?? '',
                  metadata: { ...node.metadata, docLinks: parsedDocs },
                  ...(weightChanged && weight !== undefined ? { weight } : {}),
                });
                for (const id of current) {
                  if (!desired.has(id)) {
                    onCommand({ type: 'unlink_system', nodeId: node.id, systemId: id });
                  }
                }
                for (const id of desired) {
                  if (!current.has(id)) {
                    onCommand({ type: 'link_system', nodeId: node.id, systemId: id });
                  }
                }
                setEditingItem(false);
              })()
                .catch((caught: unknown) => {
                  const message = caught instanceof Error ? caught.message : String(caught);
                  // App 先发 update_node 再发 set_weight：后者失败时基础字段可能已经保存。
                  setItemError(
                    weightChanged
                      ? `${message}（基础信息可能已保存，但权重未确认；请重新打开编辑核对权重）`
                      : message,
                  );
                })
                .finally(() => setItemSaving(false));
            }}
          />
        ) : null}
    </div>
  );
}
