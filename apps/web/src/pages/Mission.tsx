import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  DomainError,
  buildAlignment,
  buildAlignmentPacket,
  buildDeliveryReview,
  buildMissionBoard,
  draftMissionPlan,
  latestRiskDisposition,
  projectDeliveryDecisions,
  projectRiskDispositions,
  RISK_DISPOSITION_DECISIONS,
  type Alignment,
  type Command,
  type DeliveryDecision,
  type DeliveryReview,
  type MissionBoard,
  type MissionSectionId,
  type RiskDispositionDecision,
  type RiskDispositionRecord,
  type WorkVerdictId,
} from '@project-engine/core';
import { EntityLink } from '../components/EntityLink';
import { PageHeader } from '../components/PageHeader';
import { StatusPill, Tag } from '../components/Pills';
import { api, ApiError, type CommandBatchResult } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { allVersionViews, canWrite, copyText, entityName, type PageProps } from './shared';
import { formatDiffValue, groupPlanDiff, summarizeBatch } from './PlanReview';
import {
  deliveryDecisionCommand,
  deliveryDecisionFormError,
  deliveryDecisionStatus,
  deliveryDecisionWarning,
  deliveryHistoryView,
  summarizeDelivery,
  type DeliveryDecisionForm,
  type DeliverySummaryView,
} from './delivery';
import {
  riskDecisionLabel,
  riskDisposeCommand,
  riskDispositionExpiryText,
  riskDispositionFormError,
  riskHistoryView,
  type RiskDispositionForm,
} from './risk';
import {
  ALIGNMENT_BLOCKED_NEXT_STEP,
  ALIGNMENT_BLOCKED_TITLE,
  ALIGNMENT_STATUS_LABEL,
  alignmentBlockedReason,
  alignmentRecordCommand,
  alignmentStaleSummary,
  alignmentStatusTone,
  parseAlignmentMapInput,
  type AlignmentMapParseResult,
} from './alignment';

/**
 * 版本任务台。
 *
 * 数据全部来自 packages/core 的 buildMissionBoard / draftMissionPlan（与 CLI 同一函数）：
 * 页面只负责选择版本、分节展示、跳转实体与转发变更集，不在这里重算进度、验收、目标或风险。
 * 复杂编辑仍留在版本/事项/目标详情页，避免任务台膨胀成第二个 Versions 页。
 */

const UNKNOWN = '未知';

const SECTION_LABEL: Record<MissionSectionId, string> = {
  delivery: '版本交付',
  expectation: '版本预期',
  goals: '版本目标',
  progress: '进度与验收',
  work: '可开工与被阻塞',
  risks: '开放风险',
  next: '下一步建议',
};

const SEVERITY_LABEL: Record<'blocking' | 'warning', string> = {
  blocking: '阻塞',
  warning: '提醒',
};

/** 原因只展示开头，完整内容在事件流与 CLI 投影里。 */
function truncate(text: string, max = 40): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** 摘要只留最新一条处置；完整历史在「处置」对话框里。 */
function riskDispositionText(record: RiskDispositionRecord | null, today: string): string {
  if (record === null || record.decision === null) return '处置：未处置';
  return `处置：${riskDecisionLabel(record.decision)} · ${truncate(
    record.reason ?? '',
  )} · ${riskDispositionExpiryText(record, today)}`;
}

/** 回合裁决的中文标签；与工作回合页保持同一词表。 */
const ROUND_VERDICT_LABEL: Record<WorkVerdictId, string> = {
  accept: '接受',
  rework: '打回',
  continue: '继续',
  redirect: '改向',
};

function pct(value: number | null): string {
  return value === null ? UNKNOWN : `${Math.round(value * 100)}%`;
}

/** 领域错误必须带 code；网络/批量错误同样保留 ApiError code。 */
function errorText(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  if (caught instanceof ApiError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}

type BoardResult =
  | { kind: 'empty' }
  | {
      kind: 'ready';
      board: MissionBoard;
      delivery: DeliveryReview;
      deliverySummary: DeliverySummaryView;
      alignment: Alignment;
    }
  | { kind: 'error'; message: string };

interface MissionPreview {
  commands: Command[];
  expectedRevision: number;
  result: CommandBatchResult;
}

function MissionSection({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section className="mission-section">
      <header className="mission-section-head">
        <h2>{title}</h2>
        {note ? <span className="muted small">{note}</span> : null}
      </header>
      {children}
    </section>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="mission-empty-line">{children}</p>;
}

/** 服务端 diff 预览：只投影 PlanDiff，不改写 before/after。 */
function DiffPreview({ diff }: { diff: CommandBatchResult['diff'] }) {
  const groups = useMemo(() => groupPlanDiff(diff), [diff]);
  if (!diff) return null;
  if (groups.length === 0) {
    return <p className="mission-empty-line">变更集为空：命令执行后事实集合没有变化。</p>;
  }
  return (
    <div className="plan-diff">
      <p className="plan-diff-summary">
        变更集合计：<span className="is-added">+{diff.summary.added}</span>{' '}
        <span className="is-updated">~{diff.summary.updated}</span>{' '}
        <span className="is-removed">-{diff.summary.removed}</span>
      </p>
      {groups.map((group) => (
        <section key={group.collection} className="plan-diff-group">
          <header className="plan-diff-group-head">
            <h3>{group.label}</h3>
            <span className="muted small">
              +{group.added.length} ~{group.updated.length} -{group.removed.length}
            </span>
          </header>
          <ul className="plan-diff-list">
            {[...group.added, ...group.updated, ...group.removed].map((entry) => (
              <li key={`${entry.kind}-${entry.id}`} className={`plan-diff-entry is-${entry.kind}`}>
                <span className="plan-diff-marker" aria-hidden="true">
                  {entry.kind === 'added' ? '+' : entry.kind === 'removed' ? '-' : '~'}
                </span>
                <div className="plan-diff-entry-body">
                  <div className="plan-diff-entry-title">
                    <strong>{entry.label}</strong>
                    <code>{entry.id}</code>
                  </div>
                  {entry.fields.length === 0 ? null : (
                    <ul className="plan-diff-fields">
                      {entry.fields.map((field) => (
                        <li key={field.field}>
                          <span className="plan-diff-field">{field.field}</span>
                          {entry.kind === 'added' ? (
                            <span>{formatDiffValue(field.after)}</span>
                          ) : entry.kind === 'removed' ? (
                            <span>{formatDiffValue(field.before)}</span>
                          ) : (
                            <span>
                              {formatDiffValue(field.before)}{' '}
                              <span className="muted">→</span> {formatDiffValue(field.after)}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function MissionPage({
  workspace,
  me,
  query,
  onQuery,
  onNavigate,
  onOpenSystem,
  onRunCommands,
  selectedNodeId,
  onReload,
}: PageProps) {
  const state = workspace.service.state;
  const projectId = state.project.id;
  const writable = canWrite(me.role);
  const versions = useMemo(() => allVersionViews(workspace), [workspace]);
  // 版本选择复用统一版本视图；从其它页带 node 进来时优先用它。
  const versionId =
    selectedNodeId && versions.some((version) => version.id === selectedNodeId)
      ? selectedNodeId
      : versions[0]?.id ?? null;

  const result = useMemo<BoardResult>(() => {
    if (!versionId) return { kind: 'empty' };
    try {
      const generatedAt = state.project.updatedAt;
      const board = buildMissionBoard(state, versionId, { generatedAt });
      const delivery = buildDeliveryReview(state, versionId, { generatedAt });
      // 对账面板的所有状态、覆盖、计数与过期原因都来自这一个投影，页面不重算。
      const alignment = buildAlignment(state, versionId, { generatedAt });
      return {
        kind: 'ready',
        board,
        delivery,
        deliverySummary: summarizeDelivery(delivery),
        alignment,
      };
    } catch (caught) {
      return { kind: 'error', message: errorText(caught) };
    }
  }, [state, versionId]);

  const board = result.kind === 'ready' ? result.board : null;
  const deliverySummary = result.kind === 'ready' ? result.deliverySummary : null;
  const deliveryReview = result.kind === 'ready' ? result.delivery : null;
  const alignment = result.kind === 'ready' ? result.alignment : null;
  const alignmentBlocked = alignment === null ? null : alignmentBlockedReason(alignment);
  const deliveryStatus =
    deliveryReview === null ? null : deliveryDecisionStatus(deliveryReview);
  // 历史只取当前版本的裁决；排序与空态由纯函数统一处理。
  const deliveryHistory = useMemo(
    () =>
      deliveryHistoryView(
        projectDeliveryDecisions(state).filter(
          (record) => versionId !== null && record.versionId === versionId,
        ),
        state.project.revision,
      ),
    [state, versionId],
  );

  const [plan, setPlan] = useState<Command[] | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [preview, setPreview] = useState<MissionPreview | null>(null);
  const [applyResult, setApplyResult] = useState<CommandBatchResult | null>(null);
  const [busy, setBusy] = useState<
    'preview' | 'apply' | 'delivery' | 'risk' | 'alignment' | null
  >(null);
  const [deliveryDecision, setDeliveryDecision] = useState<DeliveryDecision>('ship');
  const [deliveryReason, setDeliveryReason] = useState('');
  const [deliveryAcknowledge, setDeliveryAcknowledge] = useState(false);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  const [riskDialogId, setRiskDialogId] = useState<string | null>(null);
  const [riskDecision, setRiskDecision] = useState<RiskDispositionDecision>('accept');
  const [riskReason, setRiskReason] = useState('');
  const [riskReviewAt, setRiskReviewAt] = useState('');
  const [riskError, setRiskError] = useState<string | null>(null);
  const [alignmentText, setAlignmentText] = useState('');
  const [alignmentParse, setAlignmentParse] = useState<AlignmentMapParseResult | null>(null);
  const [alignmentError, setAlignmentError] = useState<string | null>(null);
  const [alignmentCopied, setAlignmentCopied] = useState(false);

  // 切版本后旧的命令、预览与裁决/处置表单都不可信，必须清空。
  useEffect(() => {
    setPlan(null);
    setPlanError(null);
    setPreview(null);
    setApplyResult(null);
    setDeliveryDecision('ship');
    setDeliveryReason('');
    setDeliveryAcknowledge(false);
    setDeliveryError(null);
    setRiskDialogId(null);
    setRiskDecision('accept');
    setRiskReason('');
    setRiskReviewAt('');
    setRiskError(null);
    setAlignmentText('');
    setAlignmentParse(null);
    setAlignmentError(null);
    setAlignmentCopied(false);
  }, [versionId]);

  const deliveryForm: DeliveryDecisionForm = {
    decision: deliveryDecision,
    reason: deliveryReason,
    acknowledgeBlocking: deliveryAcknowledge,
  };
  const deliveryWarning =
    deliveryReview === null ? null : deliveryDecisionWarning(deliveryForm, deliveryReview);

  const draft = () => {
    if (!versionId) return;
    try {
      setPlan(draftMissionPlan(state, versionId));
      setPlanError(null);
      setPreview(null);
      setApplyResult(null);
    } catch (caught) {
      setPlan(null);
      setPlanError(errorText(caught));
    }
  };

  const runPreview = () => {
    if (!plan || busy) return;
    setBusy('preview');
    setPlanError(null);
    void (async () => {
      try {
        const expectedRevision = state.project.revision;
        const batch = await api.commandBatch(projectId, {
          commands: plan,
          expectedRevision,
          dryRun: true,
        });
        setPreview({ commands: plan, expectedRevision, result: batch });
      } catch (caught) {
        setPreview(null);
        setPlanError(errorText(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  const runApply = () => {
    if (!preview || busy || !writable) return;
    setBusy('apply');
    setPlanError(null);
    void (async () => {
      try {
        // 用预览时的基线而不是最新 revision：预览后有人写入就应 409，而不是静默重试。
        const batch = await api.commandBatch(projectId, {
          commands: preview.commands,
          expectedRevision: preview.expectedRevision,
          dryRun: false,
        });
        setApplyResult(batch);
        setPlan(null);
        setPreview(null);
        await onReload();
      } catch (caught) {
        setPreview(null);
        setPlanError(errorText(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  /**
   * 记录交付裁决：只生成 record_delivery 命令，经现有命令通道写入。
   * 成功后由 onRunCommands 刷新工作区，审查与历史随之重算；失败展示服务端 code 与原因。
   */
  const submitDelivery = () => {
    if (!versionId || deliveryReview === null || busy !== null || !writable) return;
    const invalid = deliveryDecisionFormError(deliveryForm, deliveryReview);
    if (invalid !== null) {
      setDeliveryError(invalid);
      return;
    }
    setBusy('delivery');
    setDeliveryError(null);
    void (async () => {
      try {
        await onRunCommands([deliveryDecisionCommand(versionId, deliveryForm)]);
        setDeliveryReason('');
        setDeliveryAcknowledge(false);
      } catch (caught) {
        setDeliveryError(errorText(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  const openRiskDialog = (riskId: string) => {
    setRiskDialogId(riskId);
    setRiskDecision('accept');
    setRiskReason('');
    setRiskReviewAt('');
    setRiskError(null);
  };

  const closeRiskDialog = () => {
    if (busy !== null) return;
    setRiskDialogId(null);
    setRiskError(null);
  };

  /**
   * 记录风险处置：只生成 record_risk_disposition 命令，经现有命令通道写入。
   * 成功后由 onRunCommands 刷新工作区，历史随之重算；失败展示服务端 code 与原因。
   */
  const submitRiskDisposition = () => {
    if (riskDialogId === null || busy !== null || !writable) return;
    const form: RiskDispositionForm = {
      decision: riskDecision,
      reason: riskReason,
      reviewAt: riskReviewAt,
    };
    const invalid = riskDispositionFormError(form);
    if (invalid !== null) {
      setRiskError(invalid);
      return;
    }
    setBusy('risk');
    setRiskError(null);
    void (async () => {
      try {
        await onRunCommands([riskDisposeCommand(riskDialogId, form)]);
        setRiskReason('');
        setRiskReviewAt('');
      } catch (caught) {
        setRiskError(errorText(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  /**
   * 复制上下文包：点击时才构建 alignment-packet/v1，内容与 CLI align 同源。
   * 剪贴板 API 不存在或构建失败时不静默。
   */
  const copyAlignmentPacket = () => {
    if (versionId === null) return;
    try {
      const packet = buildAlignmentPacket(state, versionId, {
        generatedAt: state.project.updatedAt,
      });
      copyText(JSON.stringify(packet, null, 2));
      setAlignmentCopied(true);
      setAlignmentError(null);
    } catch (caught) {
      setAlignmentCopied(false);
      setAlignmentError(errorText(caught));
    }
  };

  /** 解析文本框：只提示 JSON 与顶层形状，不替代命令层校验。 */
  const parseAlignment = (): AlignmentMapParseResult | null => {
    if (versionId === null || alignmentText.trim().length === 0) {
      setAlignmentParse(null);
      return null;
    }
    const parsed = parseAlignmentMapInput(alignmentText, versionId);
    setAlignmentParse(parsed);
    return parsed;
  };

  /**
   * 记录对账：前端只解析映射形状，命令经现有批量接口写入并带 expectedRevision。
   * 成功后才清空输入并刷新；失败保留输入，展示服务端错误码与信息，不做乐观更新。
   */
  const submitAlignment = () => {
    if (versionId === null || busy !== null || !writable || alignment === null) return;
    const parsed = alignmentParse ?? parseAlignment();
    if (parsed === null || parsed.map === null) return;
    const map = parsed.map;
    setBusy('alignment');
    setAlignmentError(null);
    void (async () => {
      try {
        await api.commandBatch(projectId, {
          commands: [alignmentRecordCommand(map, versionId)],
          expectedRevision: state.project.revision,
          dryRun: false,
        });
        setAlignmentText('');
        setAlignmentParse(null);
        setAlignmentCopied(false);
        await onReload();
      } catch (caught) {
        setAlignmentError(errorText(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  const contract = board?.contract ?? null;
  // 页面注入「今天」，与 core 的 riskDispositionStatus 分工：投影只判断，不读时钟。
  const today = new Date().toISOString().slice(0, 10);
  const riskDialogRisk = contract?.risks.find((risk) => risk.id === riskDialogId) ?? null;
  // 完整历史只在对话框里；与 CLI 一样直接过滤 core 的处置投影，再统一排序与计数。
  const riskDialogHistory =
    riskDialogRisk === null
      ? null
      : riskHistoryView(
          projectRiskDispositions(state).filter(
            (record) => record.riskId === riskDialogRisk.id,
          ),
          today,
        );

  return (
    <>
      <PageHeader
        page="mission"
        query={query}
        onQuery={onQuery}
        searchable={false}
        actions={
          <label className="brief-picker">
            <span>版本</span>
            <select
              value={versionId ?? ''}
              disabled={versions.length === 0}
              onChange={(event) => onNavigate('mission', event.target.value || undefined)}
            >
              {versions.length === 0 ? <option value="">还没有版本</option> : null}
              {versions.map((version) => (
                <option key={version.id} value={version.id}>
                  {version.name}
                </option>
              ))}
            </select>
          </label>
        }
        note={board ? `revision ${board.revision}` : undefined}
      />

      <div className="page-body mission-page">
        {versions.length === 0 ? (
          <section className="mission-empty">
            <h2>还没有版本</h2>
            <p className="muted">先在版本页新建版本，任务台才有可对照的交付目标与版本预期。</p>
          </section>
        ) : result.kind === 'error' ? (
          <p className="notice notice-warn">{result.message}</p>
        ) : board && contract ? (
          <>
            <div className="brief-meta mission-meta">
              <span>版本：{contract.target.name}</span>
              <span>状态：{contract.target.status}</span>
              <span>交付：{contract.target.description || '（未填写）'}</span>
              <span>交付进度：{pct(contract.progress.value)}</span>
              <span>估算进度：{pct(contract.estimatedProgress)}</span>
              <span>验收：{contract.progress.accepted ? '已满足' : '未满足'}</span>
              <span>revision：{board.revision}</span>
              <span>生成于：{formatDateTime(board.generatedAt)}</span>
              <span>协议：{board.schemaVersion}</span>
              <span>后续挂载点：{board.mounts.length === 0 ? '（无）' : board.mounts.length}</span>
            </div>

            <section className="mission-focus">
              <div>
                <span className="mission-eyebrow">
                  焦点 · {SECTION_LABEL[board.focus.section]}
                </span>
                <p>{board.focus.reason}</p>
              </div>
              {board.focus.entityId ? (
                <EntityLink
                  state={state}
                  id={board.focus.entityId}
                  label={entityName(state, board.focus.entityId)}
                  className="entity-chip"
                  onNavigate={onNavigate}
                  onOpenSystem={onOpenSystem}
                />
              ) : null}
            </section>

            <MissionSection
              title="交付审查"
              note={
                deliverySummary === null
                  ? undefined
                  : deliverySummary.empty
                    ? '空态'
                    : `blocking ${deliverySummary.blocking} / warning ${deliverySummary.warning}`
              }
            >
              {deliverySummary === null ? (
                <EmptyLine>（没有可审查的交付条目）</EmptyLine>
              ) : (
                <>
                  <p className="mission-expectation">
                    <Tag tone={deliverySummary.ready ? 'ok' : 'danger'}>
                      {deliverySummary.ready ? '可交付' : '不可交付'}
                    </Tag>{' '}
                    {deliverySummary.conclusion}
                  </p>
                  {deliverySummary.empty ? (
                    <EmptyLine>
                      （没有交付审查条目：版本还没有可审查的事实，或全部事实已关闭）
                    </EmptyLine>
                  ) : (
                    <>
                      {deliverySummary.firstBlocking === null ? (
                        <EmptyLine>（没有阻塞条目）</EmptyLine>
                      ) : (
                        <ul className="mission-findings">
                          <li className="mission-finding is-blocking">
                            <div className="mission-finding-head">
                              <Tag tone="danger">首条阻塞</Tag>
                              <code>{deliverySummary.firstBlocking.entry.code}</code>
                              <EntityLink
                                state={state}
                                id={deliverySummary.firstBlocking.entry.entityId}
                                label={entityName(
                                  state,
                                  deliverySummary.firstBlocking.entry.entityId,
                                )}
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                              />
                            </div>
                            <p>{deliverySummary.firstBlocking.message}</p>
                            <p className="mission-close-hint">
                              关闭：{deliverySummary.firstBlocking.closeHint}
                            </p>
                          </li>
                        </ul>
                      )}
                      {deliverySummary.groups.map((group) => (
                        <div key={group.severity}>
                          <h3 className="mission-subhead">
                            {group.label} {group.total} 条
                            {group.hidden > 0
                              ? `（只显示前 ${group.entries.length} 条，另有 ${group.hidden} 条）`
                              : ''}
                          </h3>
                          {group.entries.length === 0 ? (
                            <EmptyLine>（无）</EmptyLine>
                          ) : (
                            <ul className="mission-list">
                              {group.entries.map((entry) => (
                                <li key={`${entry.entry.code}-${entry.entry.entityId}-${entry.entry.message}`}>
                                  <Tag tone={group.severity === 'blocking' ? 'danger' : 'warn'}>
                                    {group.label}
                                  </Tag>
                                  <code>{entry.entry.code}</code>
                                  <span>{entry.message}</span>
                                  <span className="muted small">关闭：{entry.closeHint}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                </>
              )}
            </MissionSection>

            <MissionSection
              title="交付裁决"
              note={deliveryStatus === null ? undefined : deliveryStatus.label}
            >
              {deliveryStatus === null ? (
                <EmptyLine>（没有可裁决的版本）</EmptyLine>
              ) : (
                <>
                  <p className="mission-expectation">
                    <Tag tone={deliveryStatus.tone}>{deliveryStatus.label}</Tag>{' '}
                    {deliveryStatus.detail}
                  </p>

                  <details className="mission-history" open>
                    <summary>裁决历史 {deliveryHistory.total} 条（revision 倒序）</summary>
                    {deliveryHistory.empty ? (
                      <EmptyLine>
                        （还没有交付裁决：记录 ship / hold 后会出现在这里）
                      </EmptyLine>
                    ) : (
                      <ul className="mission-list">
                        {deliveryHistory.entries.map((item) => (
                          <li key={item.record.eventId}>
                            <Tag tone={item.current ? 'ok' : 'neutral'}>
                              {item.decisionLabel}
                            </Tag>
                            <span className="muted small">
                              revision {item.record.projectRevision}
                            </span>
                            {item.current ? (
                              <Tag tone="ok">当前</Tag>
                            ) : (
                              <Tag tone="muted">历史</Tag>
                            )}
                            <span>{item.reason}</span>
                            <span className="muted small">
                              blocking {item.blocking ?? '未知'} / warning{' '}
                              {item.warning ?? '未知'} ·{' '}
                              {formatDateTime(item.record.recordedAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>

                  <form
                    className="form-grid"
                    onSubmit={(event) => {
                      event.preventDefault();
                      submitDelivery();
                    }}
                  >
                    <div className="field field-wide">
                      <span>裁决</span>
                      <div className="inbox-verdict-options">
                        {(['ship', 'hold'] as const).map((value) => (
                          <label key={value} className="inbox-verdict-option">
                            <input
                              type="radio"
                              name="delivery-decision"
                              value={value}
                              checked={deliveryDecision === value}
                              disabled={busy !== null}
                              onChange={() => {
                                setDeliveryDecision(value);
                                setDeliveryError(null);
                              }}
                            />
                            <span>{value === 'ship' ? '交付（ship）' : '暂缓（hold）'}</span>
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
                        value={deliveryReason}
                        disabled={busy !== null}
                        placeholder={
                          deliveryDecision === 'hold'
                            ? '为什么暂缓交付…'
                            : '为什么可以交付（或已知阻塞仍然交付）…'
                        }
                        onChange={(event) => {
                          setDeliveryReason(event.target.value);
                          setDeliveryError(null);
                        }}
                      />
                      <span className="field-hint">
                        与 CLI 同口径：去空白后 1–2000 字，记录进 delivery.recorded 事件。
                      </span>
                    </label>

                    {deliveryWarning === null ? null : (
                      <div className="field field-wide">
                        <p className="notice notice-warn">{deliveryWarning}</p>
                        <label className="inbox-verdict-option">
                          <input
                            type="checkbox"
                            checked={deliveryAcknowledge}
                            disabled={busy !== null}
                            onChange={(event) => {
                              setDeliveryAcknowledge(event.target.checked);
                              setDeliveryError(null);
                            }}
                          />
                          <span>我已知仍有阻塞，仍要记录 ship</span>
                        </label>
                      </div>
                    )}

                    {deliveryError ? (
                      <p className="notice notice-warn">{deliveryError}</p>
                    ) : null}

                    <div className="mission-plan-actions">
                      <button
                        type="submit"
                        className="primary"
                        disabled={busy !== null || !writable}
                      >
                        {busy === 'delivery'
                          ? '提交中…'
                          : `记录${deliveryDecision === 'ship' ? ' ship' : ' hold'}`}
                      </button>
                      {!writable ? <Tag tone="neutral">只读</Tag> : null}
                    </div>
                  </form>
                </>
              )}
            </MissionSection>

            <MissionSection
              title="对齐发现"
              note={
                board.findings.length === 0
                  ? '0 条'
                  : `${board.findings.length} 条（阻塞 ${
                      board.findings.filter((finding) => finding.severity === 'blocking').length
                    }）`
              }
            >
              {board.findings.length === 0 ? (
                <EmptyLine>（无对齐发现）</EmptyLine>
              ) : (
                <ul className="mission-findings">
                  {board.findings.map((finding, index) => (
                    <li
                      key={`${finding.code}-${finding.entityId}-${index}`}
                      className={`mission-finding is-${finding.severity}`}
                    >
                      <div className="mission-finding-head">
                        <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                          {SEVERITY_LABEL[finding.severity]}
                        </Tag>
                        <code>{finding.code}</code>
                        <EntityLink
                          state={state}
                          id={finding.entityId}
                          label={entityName(state, finding.entityId)}
                          onNavigate={onNavigate}
                          onOpenSystem={onOpenSystem}
                        />
                      </div>
                      <p>{finding.message}</p>
                      <p className="mission-close-hint">关闭：{finding.closeHint}</p>
                    </li>
                  ))}
                </ul>
              )}
            </MissionSection>

            {alignment ? (
              <MissionSection
                title="承诺对账"
                note={`${alignment.schemaVersion} · revision ${alignment.revision}`}
              >
                <p className="mission-expectation">
                  <Tag tone={alignmentStatusTone(alignment.status)}>
                    {ALIGNMENT_STATUS_LABEL[alignment.status]}
                  </Tag>{' '}
                  {alignment.status === 'missing'
                    ? '还没有记录过对账：复制上下文包，交给 AI 生成 alignment-map/v1，再粘贴提交。'
                    : alignment.status === 'current'
                      ? '最新对账仍对应当前承诺与目标。'
                      : `对账已过期：${alignmentStaleSummary(alignment) ?? '原因未知'}。`}
                </p>

                {alignment.status === 'stale' ? (
                  <p className="notice notice-warn">
                    承诺或目标已变化，请重新对账：复制上下文包 → 交给 AI → 粘贴结果并提交。
                  </p>
                ) : null}

                {alignment.latest === null ? null : (
                  <p className="muted small">
                    最近记录：{alignment.latest.alignmentId} · revision{' '}
                    {alignment.latest.projectRevision} ·{' '}
                    {formatDateTime(alignment.latest.recordedAt)} · {alignment.latest.actorId}
                    {alignment.latest.reason === null
                      ? ''
                      : ` · 原因：${alignment.latest.reason}`}
                  </p>
                )}

                <p className="mission-alignment-counts muted small">
                  <span>
                    子句 {alignment.counts.clauses}（覆盖 {alignment.counts.covered} / 未覆盖{' '}
                    {alignment.counts.uncovered}）
                  </span>
                  <span>
                    目标映射 {alignment.counts.mappedGoals} / 未映射{' '}
                    {alignment.counts.unmappedGoals}
                  </span>
                  <span>支撑目标 {alignment.counts.supportGoals}</span>
                </p>

                {alignmentBlocked === null ? null : (
                  <div className="mission-alignment-empty">
                    <strong>{ALIGNMENT_BLOCKED_TITLE[alignmentBlocked]}</strong>
                    <p>{ALIGNMENT_BLOCKED_NEXT_STEP[alignmentBlocked]}</p>
                  </div>
                )}

                <h3 className="mission-subhead">子句覆盖与引用目标</h3>
                {alignment.clauses.length === 0 ? (
                  <EmptyLine>
                    （还没有记录子句：提交 alignment-map/v1 后会出现在这里）
                  </EmptyLine>
                ) : (
                  <ul className="mission-list">
                    {alignment.clauses.map((clause) => (
                      <li key={clause.key} className="mission-alignment-clause">
                        <code>{clause.key}</code>
                        <Tag tone={clause.covered ? 'ok' : 'warn'}>
                          {clause.covered ? '已覆盖' : '未覆盖'}
                        </Tag>
                        <span>{clause.text}</span>
                        <span className="mission-alignment-refs">
                          <span className="muted small">引用目标：</span>
                          {clause.goals.length === 0 ? (
                            <span className="muted small">（无）</span>
                          ) : (
                            clause.goals.map((goal) => (
                              <span key={goal.id} className="mission-alignment-ref">
                                {goal.exists ? (
                                  <EntityLink
                                    state={state}
                                    id={goal.id}
                                    label={goal.name ?? goal.id}
                                    onNavigate={onNavigate}
                                    onOpenSystem={onOpenSystem}
                                  />
                                ) : (
                                  <span className="muted">{goal.id}（目标不存在）</span>
                                )}
                                <code>{goal.id}</code>
                                {goal.status === null ? null : (
                                  <span className="muted small">{goal.status}</span>
                                )}
                                {goal.cancelled ? <Tag tone="warn">已取消</Tag> : null}
                              </span>
                            ))
                          )}
                        </span>
                        {clause.note === null ? null : (
                          <span className="muted small">备注：{clause.note}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                <h3 className="mission-subhead">
                  未映射目标 {alignment.unmappedGoals.length}
                </h3>
                {alignment.unmappedGoals.length === 0 ? (
                  <EmptyLine>（无：当前版本目标都已被子句或支撑目标引用）</EmptyLine>
                ) : (
                  <ul className="mission-list">
                    {alignment.unmappedGoals.map((goal) => (
                      <li key={goal.id}>
                        <EntityLink
                          state={state}
                          id={goal.id}
                          label={goal.name}
                          onNavigate={onNavigate}
                          onOpenSystem={onOpenSystem}
                        />
                        <StatusPill status={goal.status} />
                        <code>{goal.id}</code>
                        <Tag tone="warn">未映射</Tag>
                      </li>
                    ))}
                  </ul>
                )}

                <h3 className="mission-subhead">支持目标 {alignment.counts.supportGoals}</h3>
                {alignment.supportGoals.length === 0 ? (
                  <EmptyLine>（无）</EmptyLine>
                ) : (
                  <ul className="mission-list">
                    {alignment.supportGoals.map((support, index) => (
                      <li key={`${support.goalId}-${index}`}>
                        {support.exists ? (
                          <EntityLink
                            state={state}
                            id={support.goalId}
                            onNavigate={onNavigate}
                            onOpenSystem={onOpenSystem}
                          />
                        ) : (
                          <span className="muted">{support.goalId}（目标不存在）</span>
                        )}
                        <code>{support.goalId}</code>
                        {support.status === null ? null : (
                          <span className="muted small">{support.status}</span>
                        )}
                        <span>{support.reason}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {alignmentBlocked === null ? (
                  <>
                    <h3 className="mission-subhead">记录对账</h3>
                    <div className="mission-plan-actions">
                      <button
                        type="button"
                        className="ghost"
                        onClick={copyAlignmentPacket}
                        disabled={busy !== null}
                      >
                        复制上下文包
                      </button>
                      {alignmentCopied ? <Tag tone="ok">已复制</Tag> : null}
                      <span className="muted small">
                        包内含版本交付、预期、目标、事项、记忆与问询（alignment-packet/v1）。
                      </span>
                    </div>

                    <label className="field field-wide">
                      <span>alignment-map/v1（粘贴 AI 返回的 JSON）</span>
                      <textarea
                        rows={8}
                        value={alignmentText}
                        disabled={busy !== null}
                        placeholder={
                          '{\n  "versionId": "...",\n  "promise": "...",\n  "clauses": [{ "key": "...", "text": "...", "goalIds": ["..."] }],\n  "reason": "..."\n}'
                        }
                        onChange={(event) => {
                          setAlignmentText(event.target.value);
                          setAlignmentParse(null);
                          setAlignmentError(null);
                        }}
                      />
                      <span className="field-hint">
                        文本框内容不落库，刷新即失；前端只提示 JSON 与顶层字段形状，承诺、长度、唯一性与目标归属由命令层校验。
                      </span>
                    </label>

                    {alignmentParse === null ? null : alignmentParse.issues.length > 0 ? (
                      <ul className="mission-alignment-issues">
                        {alignmentParse.issues.map((issue, index) => (
                          <li key={index}>{issue}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="muted small">
                        已解析：versionId {alignmentParse.map?.versionId ?? ''} · 子句{' '}
                        {alignmentParse.map?.clauses.length ?? 0} 条 · 支撑目标{' '}
                        {alignmentParse.map?.supportGoals?.length ?? 0} 条
                      </p>
                    )}
                    {alignmentParse?.hints.map((hint, index) => (
                      <p key={index} className="notice notice-warn">
                        {hint}
                      </p>
                    ))}

                    {alignmentError ? (
                      <p className="notice notice-warn">{alignmentError}</p>
                    ) : null}

                    <div className="mission-plan-actions">
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => parseAlignment()}
                        disabled={busy !== null || alignmentText.trim().length === 0}
                      >
                        解析
                      </button>
                      <button
                        type="button"
                        className="primary"
                        onClick={submitAlignment}
                        disabled={
                          busy !== null || !writable || alignmentText.trim().length === 0
                        }
                      >
                        {busy === 'alignment' ? '提交中…' : '记录对账'}
                      </button>
                      {!writable ? <Tag tone="neutral">只读</Tag> : null}
                    </div>
                    <p className="muted small">
                      提交带 expectedRevision = {alignment.revision}：项目被其它端修改时服务端会返回
                      409，而不会静默重试。
                    </p>
                  </>
                ) : null}
              </MissionSection>
            ) : null}

            <MissionSection
              title="最近回合"
              note={
                board.rounds.length === 0
                  ? '0 个'
                  : `${board.rounds.length} 个 · 待处理回流 ${
                      board.rounds.filter((round) => round.handoff === 'pending').length
                    }`
              }
            >
              {board.rounds.length === 0 ? (
                <EmptyLine>（还没有工作回合：在事项上开始一轮工作后，这里会汇总裁决与回流状态）</EmptyLine>
              ) : (
                <ul className="mission-rounds">
                  {board.rounds.map((round) => (
                    <li
                      key={round.workPlanId}
                      className={`mission-round${round.handoff === 'pending' ? ' is-pending' : ''}`}
                    >
                      <button
                        type="button"
                        className="link-button mission-round-item"
                        onClick={() => onNavigate('work', round.itemId)}
                      >
                        {round.itemName}
                      </button>
                      <span className="muted small">revision {round.revision}</span>
                      <Tag tone="neutral">裁决 {ROUND_VERDICT_LABEL[round.verdict]}</Tag>
                      <Tag tone={round.handoff === 'pending' ? 'warn' : 'ok'}>
                        {round.handoff === 'pending' ? '回流待处理' : '回流已应用'}
                      </Tag>
                    </li>
                  ))}
                </ul>
              )}
            </MissionSection>

            <MissionSection title="版本预期">
              {contract.expectation === null ? (
                <EmptyLine>（尚未定义版本预期）</EmptyLine>
              ) : (
                <>
                  <p className="mission-expectation">{contract.expectation.current}</p>
                  {contract.expectation.history.length === 0 ? (
                    <EmptyLine>修订历史：（无）</EmptyLine>
                  ) : (
                    <details className="mission-history">
                      <summary>修订历史 {contract.expectation.history.length} 条</summary>
                      {contract.expectation.history.map((entry, index) => (
                        <p key={index} className="muted small">
                          {formatDateTime(entry.changedAt)} · {entry.text}
                          {entry.reason ? ` · 依据：${entry.reason}` : ''}
                        </p>
                      ))}
                    </details>
                  )}
                </>
              )}
            </MissionSection>

            <MissionSection
              title="版本目标"
              note={`${contract.goals.length} 个 · 估算 ${pct(contract.estimatedProgress)} · ${
                contract.progressComplete ? '数字门槛已达终点（不代表版本完成）' : '数字门槛未达终点'
              }`}
            >
              {contract.goals.length === 0 ? (
                <EmptyLine>（无版本目标）</EmptyLine>
              ) : (
                <ul className="mission-list">
                  {contract.goals.map((goal) => (
                    <li key={goal.id}>
                      <EntityLink
                        state={state}
                        id={goal.id}
                        label={goal.name}
                        onNavigate={onNavigate}
                        onOpenSystem={onOpenSystem}
                      />
                      <StatusPill status={goal.status} />
                      <span className="muted small">
                        进度 {pct(goal.progress)} · 活跃 {goal.activeItemCount}/{goal.itemIds.length}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </MissionSection>

            <MissionSection
              title="可开工与被阻塞"
              note={`可开工 ${contract.readyItems.length} · 被阻塞 ${contract.blockedItems.length}`}
            >
              <h3 className="mission-subhead">可开工事项</h3>
              {contract.readyItems.length === 0 ? (
                <EmptyLine>（无）</EmptyLine>
              ) : (
                <ul className="mission-list">
                  {contract.readyItems.map((item) => (
                    <li key={item.id}>
                      <EntityLink
                        state={state}
                        id={item.id}
                        label={item.name}
                        onNavigate={onNavigate}
                        onOpenSystem={onOpenSystem}
                      />
                      <StatusPill status={item.status} />
                      <span className="muted small">进度 {pct(item.progress)}</span>
                    </li>
                  ))}
                </ul>
              )}

              <h3 className="mission-subhead">被阻塞事项</h3>
              {contract.blockedItems.length === 0 ? (
                <EmptyLine>（无）</EmptyLine>
              ) : (
                <ul className="mission-list">
                  {contract.blockedItems.map((item) => (
                    <li key={item.id}>
                      <EntityLink
                        state={state}
                        id={item.id}
                        label={item.name}
                        onNavigate={onNavigate}
                        onOpenSystem={onOpenSystem}
                      />
                      <StatusPill status={item.status} />
                      <span className="muted small">进度 {pct(item.progress)}</span>
                      <span className="muted small">
                        阻塞：
                        {item.blockedBy.map((reason, index) => (
                          <span key={`${reason.prerequisiteId}-${index}`}>
                            {index > 0 ? '、' : ''}
                            <EntityLink
                              state={state}
                              id={reason.prerequisiteId}
                              onNavigate={onNavigate}
                              onOpenSystem={onOpenSystem}
                            />
                            {reason.rootCauseName ? `→根因 ${reason.rootCauseName}` : ''}
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </MissionSection>

            <MissionSection title="开放风险" note={`${contract.risks.length} 条 · 处置 ≠ 关闭`}>
              {contract.risks.length === 0 ? (
                <EmptyLine>（无）</EmptyLine>
              ) : (
                <ul className="mission-list">
                  {contract.risks.map((risk) => (
                    <li key={risk.id}>
                      <EntityLink
                        state={state}
                        id={risk.id}
                        label={risk.name}
                        onNavigate={onNavigate}
                        onOpenSystem={onOpenSystem}
                      />
                      <StatusPill status={risk.status} />
                      <Tag tone={risk.severity === 'high' || risk.severity === 'critical' ? 'danger' : 'neutral'}>
                        {risk.severity ?? '未分级'}
                      </Tag>
                      <span className="muted small">
                        应对：{risk.mitigation ?? '（无）'}
                      </span>
                      <span className="muted small">
                        {riskDispositionText(latestRiskDisposition(state, risk.id), today)}
                      </span>
                      <button
                        type="button"
                        className="link-button"
                        disabled={!writable}
                        onClick={() => openRiskDialog(risk.id)}
                      >
                        处置
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </MissionSection>

            <MissionSection title="评估备注" note={`${contract.notes.length} 条`}>
              {contract.notes.length === 0 ? (
                <EmptyLine>（无）</EmptyLine>
              ) : (
                <ul className="mission-list">
                  {contract.notes.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ul>
              )}
            </MissionSection>

            <MissionSection title="下一步建议" note={`${contract.nextAdvances.length} 条`}>
              {contract.nextAdvances.length === 0 ? (
                <EmptyLine>（无）</EmptyLine>
              ) : (
                <ul className="mission-list">
                  {contract.nextAdvances.map((advance, index) => {
                    const entityId = advance.nodeId ?? advance.goalId ?? advance.versionId;
                    return (
                      <li key={index}>
                        <Tag tone="neutral">{advance.kind}</Tag>
                        <span>{advance.reason}</span>
                        {entityId ? (
                          <EntityLink
                            state={state}
                            id={entityId}
                            onNavigate={onNavigate}
                            onOpenSystem={onOpenSystem}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </MissionSection>

            <MissionSection
              title="任务台变更集"
              note="只生成可逆命令；TODO 占位需人工补全后再应用"
            >
              <div className="mission-plan-actions">
                <button type="button" className="ghost" onClick={draft} disabled={busy !== null}>
                  生成变更集
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={runPreview}
                  disabled={!plan || busy !== null || !writable}
                >
                  {busy === 'preview' ? '预览中…' : '预览 diff'}
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={runApply}
                  disabled={!preview || busy !== null || !writable}
                >
                  {busy === 'apply' ? '应用中…' : '应用'}
                </button>
                {!writable ? <Tag tone="neutral">只读</Tag> : null}
              </div>

              {planError ? <p className="notice notice-warn">{planError}</p> : null}

              {plan === null ? (
                <EmptyLine>还没有生成变更集：先点「生成变更集」。</EmptyLine>
              ) : (
                <details className="mission-commands" open>
                  <summary>命令 {plan.length} 条</summary>
                  <ol className="mission-command-list">
                    {plan.map((command, index) => (
                      <li key={index}>
                        <span className="plan-step-index">{index + 1}</span>
                        <strong>{command.type}</strong>
                        <details className="mission-command-json">
                          <summary>JSON</summary>
                          <code>{JSON.stringify(command, null, 2)}</code>
                        </details>
                      </li>
                    ))}
                  </ol>
                </details>
              )}

              {preview ? (
                <div className="mission-preview">
                  <p className="plan-preview-summary">{summarizeBatch(preview.result)}</p>
                  <p className="muted small">
                    应用时带 expectedRevision = {preview.expectedRevision}；预览后若项目被其它端修改，
                    服务端会返回 409，而不会静默重试。
                  </p>
                  <DiffPreview diff={preview.result.diff} />
                </div>
              ) : null}

              {applyResult ? (
                <div className="mission-preview">
                  <p className="notice notice-ok">{summarizeBatch(applyResult)}</p>
                  <DiffPreview diff={applyResult.diff} />
                </div>
              ) : null}
            </MissionSection>

            {riskDialogRisk !== null && riskDialogHistory !== null ? (
              <div className="modal-backdrop" onClick={closeRiskDialog}>
                <div
                  className="modal-card modal-card-wide"
                  role="dialog"
                  aria-modal="true"
                  aria-label={`风险处置：${riskDialogRisk.name}`}
                  onClick={(event) => event.stopPropagation()}
                >
                  <div className="modal-head">
                    <h2>风险处置 · {riskDialogRisk.name}</h2>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={closeRiskDialog}
                      disabled={busy !== null}
                      aria-label="关闭"
                    >
                      ×
                    </button>
                  </div>
                  <p className="muted small">
                    处置 ≠ 关闭：只记录一条审计事实，风险状态仍由完成 / 取消决定。
                  </p>

                  <form
                    className="form-grid"
                    onSubmit={(event) => {
                      event.preventDefault();
                      submitRiskDisposition();
                    }}
                  >
                    <div className="field field-wide">
                      <span>决策</span>
                      <div className="inbox-verdict-options">
                        {RISK_DISPOSITION_DECISIONS.map((value) => (
                          <label key={value} className="inbox-verdict-option">
                            <input
                              type="radio"
                              name="risk-decision"
                              value={value}
                              checked={riskDecision === value}
                              disabled={busy !== null}
                              onChange={() => {
                                setRiskDecision(value);
                                setRiskError(null);
                              }}
                            />
                            <span>
                              {riskDecisionLabel(value)}（{value}）
                            </span>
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
                        value={riskReason}
                        disabled={busy !== null}
                        placeholder="为什么接受 / 缓解 / 观察这条风险…"
                        onChange={(event) => {
                          setRiskReason(event.target.value);
                          setRiskError(null);
                        }}
                      />
                      <span className="field-hint">
                        与 CLI 同口径：去空白后 1–2000 字，记录进 risk.disposition_recorded 事件。
                      </span>
                    </label>

                    <label className="field field-wide">
                      <span>
                        复核点<em className="muted small">可选</em>
                      </span>
                      <input
                        type="date"
                        value={riskReviewAt}
                        disabled={busy !== null}
                        onChange={(event) => {
                          setRiskReviewAt(event.target.value);
                          setRiskError(null);
                        }}
                      />
                      <span className="field-hint">
                        YYYY-MM-DD 的真实日期；留空表示不设复核点（不会过期）。
                      </span>
                    </label>

                    {riskError ? <p className="notice notice-warn">{riskError}</p> : null}

                    <div className="mission-plan-actions">
                      <button
                        type="submit"
                        className="primary"
                        disabled={busy !== null || !writable}
                      >
                        {busy === 'risk' ? '提交中…' : '记录处置'}
                      </button>
                      {!writable ? <Tag tone="neutral">只读</Tag> : null}
                    </div>
                  </form>

                  <details className="mission-history" open>
                    <summary>处置历史 {riskDialogHistory.total} 条（revision 倒序）</summary>
                    {riskDialogHistory.empty ? (
                      <EmptyLine>
                        （还没有处置记录：记录接受 / 缓解 / 观察后会出现在这里）
                      </EmptyLine>
                    ) : (
                      <ul className="mission-list">
                        {riskDialogHistory.entries.map((item) => (
                          <li key={item.record.eventId}>
                            <Tag tone={item.latest ? 'ok' : 'neutral'}>
                              {item.decisionLabel}
                            </Tag>
                            <span className="muted small">
                              revision {item.record.projectRevision}
                            </span>
                            {item.latest ? (
                              <Tag tone="ok">最新</Tag>
                            ) : (
                              <Tag tone="muted">历史</Tag>
                            )}
                            <Tag
                              tone={
                                item.status === 'expired'
                                  ? 'warn'
                                  : item.status === 'current'
                                    ? 'ok'
                                    : 'muted'
                              }
                            >
                              {item.statusLabel}
                            </Tag>
                            <span>{item.reason}</span>
                            <span className="muted small">
                              {item.expiryText} · {formatDateTime(item.record.recordedAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <section className="mission-empty">
            <h2>还没有选择版本</h2>
            <p className="muted">从上方选择版本，查看任务台。</p>
          </section>
        )}
      </div>
    </>
  );
}
