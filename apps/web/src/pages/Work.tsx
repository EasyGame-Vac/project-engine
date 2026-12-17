import { useMemo, useRef, useState } from 'react';
import {
  REVIEW_FINDING_KINDS,
  REVIEW_FINDING_STATUSES,
  WORK_DEVIATION_ACK_REASON_MAX_LENGTH,
  buildReviewPacket,
  buildWorkEpisode,
  buildWorkThread,
  changesForItem,
  draftWorkVerdictPlan,
  type BriefChangePlan,
  type BriefChanges,
  type BriefContextRecord,
  type BriefEvidence,
  type ChangeRecord,
  type Command,
  type CriterionCheck,
  type ProjectState,
  type ReviewPacket,
  type ReviewVerdict,
  type ThreadPendingEntry,
  type ThreadPendingSource,
  type ThreadReviewEntry,
  type ThreadRound,
  type ThreadRoundOutputs,
  type WorkEpisode,
  type WorkOpenQuestion,
  type WorkReconcileCode,
  type WorkReview,
  type WorkThread,
  type WorkVerdictAction,
  type WorkVerdictId,
  type WorkBrief,
} from '@project-engine/core';
import { marked } from 'marked';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime, formatThreadValue } from '../lib/format';
import {
  CHECK_OUTCOME_LABEL,
  checkDetails,
  checkOutputSummary,
  copyText,
  rerunCheckCommand,
  canWrite,
  type PageProps,
} from './shared';
import {
  CHANGE_EMPTY_TEXT,
  changeFileText,
  changeListView,
  changeStatsText,
  shortCommit,
} from './changes';
import {
  findingSummaryText,
  itemFindingListView,
} from './findings';
import {
  REVIEW_FINDING_DRAFT_STATUS_LABEL,
  REVIEW_FINDING_KIND_LABEL,
  REVIEW_VERDICT_LABEL,
  createReviewSubmitLock,
  reconcileReviewDrafts,
  reviewErrorText,
  reviewExpiryView,
  reviewFindingDrafts,
  reviewFormError,
  reviewHistoryView,
  reviewPacketSections,
  reviewRecordCommand,
  reviewVerdictLabel,
  type ReviewFindingDraft,
  type ReviewForm,
} from './review';
import {
  EMPTY_WORK_DEVIATION_ACK_FORM,
  WORK_RECONCILE_CODE_LABEL,
  WORK_RECONCILE_SEVERITY_LABEL,
  workAcceptBlockedReason,
  workDeviationAckCommand,
  workDeviationAckError,
  workDeviationAckForm,
  workDeviationCodeOptions,
  workDeviationEntityOptions,
  workDeviationOptions,
  workReconcileLines,
  workVerdictFormError,
  type WorkDeviationAckForm,
} from './work';

/**
 * 工作回合审阅页。
 *
 * 数据全部来自 packages/core 的 buildWorkEpisode（与 CLI 同一函数）：页面只负责选择事项、
 * 输入 --since、分节展示与复制 Markdown，不在这里重算裁决、范围或验收规则。
 * 回合全文只在内存里渲染，不写入 localStorage。
 */

const UNKNOWN = '未知';
const NONE = '（无）';
const NOT_FILLED = '（未填写）';

/** 单节超过这么多行时默认折叠，避免长列表把页面撑爆。 */
const LONG_SECTION_LINES = 24;

const VERDICT_LABEL: Record<WorkVerdictId, string> = {
  accept: '接受',
  rework: '打回',
  continue: '继续',
  redirect: '改向',
};

const THREAD_SOURCE_LABEL: Record<ThreadPendingSource, string> = {
  criterion: '验收条件',
  missing_evidence: '缺少证据',
  risk: '开放风险',
  handoff: '待处理回流',
  blocked: '依赖阻塞',
};

/** 线程回合的关键产出分组：固定顺序，空集合保留分组以便页面给出占位。 */
export interface ThreadOutputGroup {
  id: 'records' | 'evidence' | 'goals' | 'risks';
  label: string;
  values: string[];
}

/** 只投影 ThreadRound.outputs，不在页面里重新推导产出。 */
export function threadOutputGroups(outputs: ThreadRoundOutputs): ThreadOutputGroup[] {
  return [
    { id: 'records', label: '记录', values: [...outputs.recordIds] },
    { id: 'evidence', label: '证据', values: [...outputs.evidenceIds] },
    {
      id: 'goals',
      label: '目标变更',
      values: outputs.goalChanges.map(
        (change) =>
          `${change.goalId} ${change.field}：${formatThreadValue(change.before)} → ${formatThreadValue(change.after)}`,
      ),
    },
    { id: 'risks', label: '新建风险', values: [...outputs.newRiskIds] },
  ];
}

export interface WorkSection {
  id: string;
  title: string;
  /** 不含标题的 Markdown 正文；空集合也必须给出明确占位。 */
  lines: string[];
}

function percent(value: number | null): string {
  return value === null ? UNKNOWN : `${Math.round(value * 100)}%`;
}

function yesNo(value: boolean): string {
  return value ? '是' : '否';
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function textOr(value: string, fallback: string): string {
  return value.length === 0 ? fallback : oneLine(value);
}

/** 固定标签 + 子项；没有子项时写明确占位，而不是留空。 */
function labeledList(label: string, entries: readonly string[]): string[] {
  if (entries.length === 0) return [`- ${label}：${NONE}`];
  return [`- ${label}：`, ...entries.map((entry) => `  - ${entry}`)];
}

function criterionMark(status: 'unknown' | 'unmet' | 'met'): string {
  if (status === 'met') return '✓';
  if (status === 'unmet') return '✗';
  return '?';
}

function evidenceLine(evidence: BriefEvidence): string {
  const description = evidence.description ? ` · ${oneLine(evidence.description)}` : '';
  return `${oneLine(evidence.uri)}${description}（id=${evidence.id}，${evidence.createdAt}）`;
}

/** 契约摘要：目标事实 + 验收结果 + 缺口 + 上下文；不重复计算任何规则。 */
function contractLines(contract: WorkBrief): string[] {
  const target = contract.target;
  const required = contract.criteria.filter((criterion) => criterion.required).length;
  return [
    `- id：${target.id}`,
    `- 名称：${oneLine(target.name)}`,
    `- 类型：${target.type}`,
    `- 状态：${target.status}`,
    `- 进度：${percent(target.progress.value)}（来源 ${target.progress.source}，策略 ${target.progress.strategyVersion}）`,
    `- 验收：${target.progress.accepted ? '已满足' : '未满足'}`,
    `- ready：${yesNo(contract.ready)}`,
    `- 叶子：${yesNo(target.isLeaf)}`,
    `- 负责人：${target.owner ?? UNKNOWN}`,
    `- 父容器：${target.parentId ?? UNKNOWN}`,
    `- 目标说明：${textOr(target.goal, NOT_FILLED)}`,
    `- 验收条件：${contract.criteria.length} 条（必要 ${required}）`,
    `- 证据：${contract.evidence.length} 条`,
    `- 依赖阻塞：${yesNo(contract.dependencies.blocked)}`,
    `- 下一步：${contract.next.primary ?? UNKNOWN}`,
    '',
    '### 验收结果',
    `- 通过：${yesNo(contract.acceptance.accepted)}`,
    ...labeledList(
      `未满足的必要条件（${contract.acceptance.unmetRequiredCriteria.length}）`,
      contract.acceptance.unmetRequiredCriteria,
    ),
    ...labeledList(
      `未完成子事项（${contract.acceptance.incompleteChildren.length}）`,
      contract.acceptance.incompleteChildren,
    ),
    ...labeledList('原因', contract.acceptance.reasons.map(oneLine)),
    '',
    `### 缺口（${contract.gaps.length}）`,
    ...(contract.gaps.length === 0
      ? ['（无缺口）']
      : contract.gaps.map(
          (gap) =>
            `- [${gap.severity}] ${gap.code}：${oneLine(gap.message)}（entity=${gap.entityId}）`,
        )),
    '',
    '### 上下文',
    `- 所属版本：${contract.context.versionId ?? UNKNOWN}`,
    `- 关联目标：${contract.context.goals.length} 个`,
    ...(contract.context.goals.length === 0
      ? [`  ${NONE}`]
      : contract.context.goals.map(
          (goal) =>
            `  - ${oneLine(goal.name)}（${goal.id}）[${goal.status}] 估算：${percent(goal.estimatedProgress)}`,
        )),
    `- 版本预期：${contract.context.expectation === null ? UNKNOWN : oneLine(contract.context.expectation.current)}`,
    `- 已确认 Q&A：${contract.context.confirmedQa.length} 条`,
  ];
}

function planLines(plans: readonly BriefChangePlan[]): string[] {
  if (plans.length === 0) return ['（无变更集）'];
  return plans.flatMap((plan) => [
    `- ${plan.planId}${plan.reason ? `（${oneLine(plan.reason)}）` : ''}：事件 ${plan.events}，revision ${plan.startRevision}–${plan.endRevision}`,
    `  - 类型：${plan.types.length === 0 ? NONE : plan.types.join('、')}`,
  ]);
}

function changesLines(changes: BriefChanges | null): string[] {
  if (changes === null) return ['（未提供 --since）'];
  const range =
    changes.startRevision === null ? '（无事件）' : `${changes.startRevision}–${changes.endRevision}`;
  return [
    `- 起点（不含）：revision ${changes.sinceRevision}`,
    `- 当前：revision ${changes.currentRevision}`,
    `- 事件：${changes.events}`,
    `- revision 范围：${range}`,
    `- 类型：${changes.types.length === 0 ? NONE : changes.types.join('、')}`,
    `- 变更集：${changes.plans.length} 个${changes.plans.length === 0 ? '（无变更）' : ''}`,
  ];
}

function recordLines(records: readonly BriefContextRecord[]): string[] {
  if (records.length === 0) return ['（无）'];
  return records.flatMap((record) => [
    `- [${record.kind}] ${oneLine(record.content)}（${record.createdAt}）`,
    ...(record.outcome ? [`  - 结果：${oneLine(record.outcome)}`] : []),
    ...(record.cognition ? [`  - 认知：${oneLine(record.cognition)}`] : []),
    ...(record.decisions ? [`  - 决策：${oneLine(record.decisions)}`] : []),
  ]);
}

function evidenceLines(evidence: readonly BriefEvidence[]): string[] {
  if (evidence.length === 0) return ['（无）'];
  return evidence.map((entry) => `- ${evidenceLine(entry)}`);
}

/** 单条检查的 Markdown 明细：状态、命令、输出摘要、时间与可复制的重跑命令。 */
function checkLines(check: CriterionCheck, targetName: string): string[] {
  if (check.outcome === 'none') return [];
  const time = check.occurredAt === null ? '' : `，${check.occurredAt}`;
  const output = checkOutputSummary(check.output);
  return [
    `  - 检查：${CHECK_OUTCOME_LABEL[check.outcome]}（${checkDetails(check)}${time}）`,
    ...(output === null ? [] : [`  - 输出：${output}`]),
    ...(check.command === null
      ? []
      : [`  - 重跑：${rerunCheckCommand(targetName, check.criterionId, check.command)}`]),
  ];
}

/** 验收审查：只投影 review 已判定的事实，页面不重新判定 stale 或检查结论。 */
function reviewLines(review: WorkReview, targetName: string): string[] {
  const stale = new Set(review.stale);
  const missing = new Set(review.missingEvidence);
  const checkById = new Map(review.checks.map((check) => [check.criterionId, check]));
  return [
    `- 现在可完成：${yesNo(review.readyToComplete)}`,
    ...labeledList('阻塞原因', review.blockingReasons.map(oneLine)),
    `- 证据过期的条件：${review.stale.length === 0 ? NONE : review.stale.join('、')}`,
    `- 缺少证据的必要条件：${review.missingEvidence.length === 0 ? NONE : review.missingEvidence.join('、')}`,
    '',
    `### 验收条件（${review.criteria.length}）`,
    ...(review.criteria.length === 0
      ? ['（无验收条件）']
      : review.criteria.flatMap((criterion) => {
          const flags = [
            criterion.required ? '必要' : '可选',
            ...(stale.has(criterion.id) ? ['证据过期'] : []),
            ...(missing.has(criterion.id) ? ['缺证据'] : []),
          ];
          const check = checkById.get(criterion.id);
          return [
            `- ${criterionMark(criterion.status)} ${oneLine(criterion.description)}（${flags.join(' / ')}） id=${criterion.id}`,
            ...(criterion.evidence.length === 0
              ? []
              : criterion.evidence.map(
                  (entry) =>
                    `  - 证据：${evidenceLine(entry)}${stale.has(criterion.id) ? ' [早于时效锚点]' : ''}`,
                )),
            ...(check === undefined ? [] : checkLines(check, targetName)),
          ];
        })),
  ];
}

function outcomeLines(episode: WorkEpisode): string[] {
  const outcome = episode.outcome;
  return [
    `- 状态：${outcome.status}`,
    `- 验收：${outcome.acceptance.accepted ? '通过' : '未通过'}`,
    `- 进度：${percent(outcome.progress)}`,
    `- ready：${yesNo(outcome.ready)}`,
    `- 所属版本：${outcome.versionId ?? UNKNOWN}`,
    `- 裁决：${episode.verdict.id}（${VERDICT_LABEL[episode.verdict.id]}）· ${oneLine(episode.verdict.reason)}`,
  ];
}

function questionLines(questions: readonly WorkOpenQuestion[]): string[] {
  if (questions.length === 0) return ['（无待决问题）'];
  return questions.map(
    (entry) => `- [${entry.source}] ${oneLine(entry.question)}（entity=${entry.entityId}）`,
  );
}

/** 分节顺序固定：契约 → 变更集 → 变更 → 证据与记录 → 验收审查 → 结果与裁决 → 待回答问题。 */
export function workSections(episode: WorkEpisode): WorkSection[] {
  return [
    { id: 'contract', title: '契约', lines: contractLines(episode.contract) },
    { id: 'plans', title: '变更集', lines: planLines(episode.plans) },
    { id: 'changes', title: '变更', lines: changesLines(episode.changes) },
    {
      id: 'evidence',
      title: '证据与记录',
      lines: [
        `### 推进记录（区间内 ${episode.records.length} 条）`,
        ...recordLines(episode.records),
        '',
        `### 证据（区间内 ${episode.evidence.length} 条）`,
        ...evidenceLines(episode.evidence),
      ],
    },
    { id: 'review', title: '验收审查', lines: reviewLines(episode.outcome.review, episode.target.name) },
    { id: 'outcome', title: '结果与裁决', lines: outcomeLines(episode) },
    { id: 'reconcile', title: '回合对账', lines: workReconcileLines(episode.reconcile) },
    { id: 'questions', title: '待回答问题', lines: questionLines(episode.openQuestions) },
  ];
}

/** 复制用的稳定 Markdown：同一 episode 永远得到同一份文本，不读时钟。 */
export function renderWorkMarkdown(episode: WorkEpisode): string {
  const lines: string[] = [
    `# 工作回合：${oneLine(episode.target.name)}`,
    '',
    `- 目标 id：${episode.target.id}`,
    `- revision：${episode.revision}`,
    `- 生成时间：${episode.generatedAt}`,
    `- 协议：${episode.schemaVersion}`,
    `- 变更起点：${episode.changes === null ? '（未提供 --since）' : `revision ${episode.changes.sinceRevision}`}`,
    '',
  ];
  for (const section of workSections(episode)) {
    lines.push(`## ${section.title}`);
    lines.push('');
    lines.push(...section.lines);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** 展示前转义原始 HTML，避免项目里的名称 / 说明注入脚本。 */
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderMarkdown(text: string): string {
  return marked.parse(escapeHtml(text), { async: false }) as string;
}

function SectionBody({ section }: { section: WorkSection }) {
  const body = (
    <div
      className="markdown-body"
      dangerouslySetInnerHTML={{ __html: renderMarkdown(section.lines.join('\n')) }}
    />
  );
  if (section.lines.length <= LONG_SECTION_LINES) return body;
  return (
    <details className="work-collapse">
      <summary>展开全部（{section.lines.length} 行）</summary>
      {body}
    </details>
  );
}

/** 复制重跑命令：只写剪贴板，不执行命令。 */
function CopyCommand({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="work-check-rerun">
      <code>{value}</code>
      <button
        type="button"
        className="ghost"
        onClick={() => {
          copyText(value);
          setCopied(true);
        }}
      >
        {copied ? '已复制' : '复制重跑命令'}
      </button>
    </div>
  );
}

/**
 * 验收检查明细：只读展示 review.checks 的投影。
 *
 * 不在浏览器里运行命令，也不重新判定 pass / fail / stale；
 * 没有检查时返回 null，页面与原来完全一致。
 */
function CheckDetails({ review, targetName }: { review: WorkReview; targetName: string }) {
  const checks = review.checks.filter((check) => check.outcome !== 'none');
  if (checks.length === 0) return null;
  const criterionById = new Map(review.criteria.map((criterion) => [criterion.id, criterion]));
  return (
    <div className="work-checks">
      <h3>检查明细</h3>
      <ul className="work-check-list">
        {checks.map((check) => {
          const criterion = criterionById.get(check.criterionId);
          const output = checkOutputSummary(check.output);
          const rerun =
            check.command === null
              ? null
              : rerunCheckCommand(targetName, check.criterionId, check.command);
          return (
            <li key={check.criterionId} className={`work-check work-check-${check.outcome}`}>
              <div className="work-check-head">
                <span className={`work-check-badge work-check-badge-${check.outcome}`}>
                  {CHECK_OUTCOME_LABEL[check.outcome]}
                </span>
                <span className="work-check-name">
                  {criterion?.description ?? check.criterionId}
                </span>
                <code className="work-check-id">{check.criterionId}</code>
              </div>
              <dl className="work-check-meta">
                <dt>命令</dt>
                <dd>{check.command === null ? '（未记录）' : <code>{check.command}</code>}</dd>
                <dt>输出</dt>
                <dd className="work-check-output">{output ?? '（未记录）'}</dd>
                <dt>时间</dt>
                <dd>
                  {check.occurredAt === null ? '未知' : formatDateTime(check.occurredAt)}
                  {' · '}
                  {checkDetails(check)}
                </dd>
              </dl>
              {rerun === null ? null : <CopyCommand value={rerun} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ThreadOutputs({ outputs }: { outputs: ThreadRoundOutputs }) {
  return (
    <dl className="thread-outputs">
      {threadOutputGroups(outputs).map((group) => (
        <div key={group.id} className="thread-output-group">
          <dt>{group.label}</dt>
          <dd>
            {group.values.length === 0 ? (
              <span className="muted">（无）</span>
            ) : (
              group.values.map((value, index) => (
                <code key={`${group.id}-${index}`} className="thread-output-value">
                  {value}
                </code>
              ))
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ThreadRoundCard({ round }: { round: ThreadRound }) {
  return (
    <li className="thread-round">
      <div className="thread-round-head">
        <span className="thread-revision">revision {round.revision}</span>
        <span className={`work-badge work-badge-${round.verdict}`}>
          裁决：{VERDICT_LABEL[round.verdict]}
        </span>
        <span className={`thread-handoff thread-handoff-${round.handoff}`}>
          回流{round.handoff === 'applied' ? '已应用' : '待处理'}
        </span>
      </div>
      <div className="thread-round-ids">
        <span>
          变更集：<code>{round.workPlanId}</code>
        </span>
        <span>
          回流：<code>{round.handoffPlanId}</code>
        </span>
      </div>
      <div className="thread-round-commands">
        <span className="thread-label">命令</span>
        {round.commandTypes.length === 0 ? (
          <span className="muted">（无）</span>
        ) : (
          round.commandTypes.map((command) => (
            <span key={command} className="thread-chip">
              {command}
            </span>
          ))
        )}
      </div>
      <ThreadOutputs outputs={round.outputs} />
    </li>
  );
}

/** 只按现有实体判断是否可跳转；未知 id 原样展示，不伪装成链接。 */
function entityExists(state: ProjectState, id: string): boolean {
  return (
    state.items[id] !== undefined ||
    state.goals?.[id] !== undefined ||
    state.systems[id] !== undefined ||
    state.versions[id] !== undefined
  );
}

function ThreadPendingRow({
  entry,
  state,
  onOpen,
}: {
  entry: ThreadPendingEntry;
  state: ProjectState;
  onOpen: (nodeId: string) => void;
}) {
  return (
    <li className={`thread-pending-item thread-pending-${entry.source}`}>
      <span className="thread-pending-source">{THREAD_SOURCE_LABEL[entry.source]}</span>
      <span className="thread-pending-message">{entry.message}</span>
      {entityExists(state, entry.entityId) ? (
        <button
          type="button"
          className="link-button thread-pending-open"
          onClick={() => onOpen(entry.entityId)}
        >
          查看详情
        </button>
      ) : (
        <code className="thread-pending-id">{entry.entityId}</code>
      )}
      {entry.source === 'handoff' ? (
        <span className="thread-handoff thread-handoff-pending">待处理</span>
      ) : null}
    </li>
  );
}

function ThreadPanel({
  thread,
  state,
  onOpen,
}: {
  thread: WorkThread;
  state: ProjectState;
  onOpen: (nodeId: string) => void;
}) {
  const pendingHandoffs = thread.pending.filter((entry) => entry.source === 'handoff').length;
  return (
    <section className="work-section thread-section">
      <header className="thread-head">
        <h2>线程时间线</h2>
        <span className="muted small">
          回合 {thread.rounds.length} 个（revision 倒序）· 未决 {thread.pending.length} 条 ·{' '}
          {thread.schemaVersion}
        </span>
        {pendingHandoffs > 0 ? (
          <span className="thread-handoff thread-handoff-pending">
            待处理回流 {pendingHandoffs}
          </span>
        ) : null}
      </header>
      {thread.rounds.length === 0 ? (
        <p className="thread-empty">
          （无回合：还没有 work:&lt;事项&gt;:&lt;revision&gt; 变更集）
        </p>
      ) : (
        <ol className="thread-rounds">
          {thread.rounds.map((round) => (
            <ThreadRoundCard key={round.workPlanId} round={round} />
          ))}
        </ol>
      )}
      <h3 className="thread-subhead">未决线程（{thread.pending.length}）</h3>
      {thread.pending.length === 0 ? (
        <p className="thread-empty">
          （无未决：没有未满足条件、缺证据、开放风险、待处理回流或依赖阻塞）
        </p>
      ) : (
        <ul className="thread-pending">
          {thread.pending.map((entry) => (
            <ThreadPendingRow
              key={`${entry.source}:${entry.id}:${entry.message}`}
              entry={entry}
              state={state}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * 改动记录分节：只读消费 WorkEpisode 的改动事实（与 CLI `rdhub changes` 同源）。
 *
 * 不重新推导统计、不合并记录，也不把未知统计当成 0；
 * 分组、短标签与截断提示全部来自 changes.ts 的纯函数。
 */
function ChangeFactsPanel({ episode }: { episode: WorkEpisode }) {
  const view = changeListView(episode.changeFacts, episode.changeCount);
  return (
    <section className="work-section change-facts">
      <header className="work-flags">
        <h2>改动记录</h2>
        <span className="muted small">
          共 {view.total} 条 · 与 CLI <code>rdhub changes</code> 同源
        </span>
      </header>
      {view.truncatedNote === null ? null : (
        <p className="muted small">{view.truncatedNote}</p>
      )}
      {view.empty ? (
        <p className="muted small">{CHANGE_EMPTY_TEXT}</p>
      ) : (
        view.groups.map((group) => (
          <div key={group.itemId} className="change-group">
            <h3 className="change-group-title">
              {group.itemName ?? group.itemId}
              <span className="muted small">
                {' '}
                {group.itemId} · {group.records.length} 条
              </span>
            </h3>
            <ol className="work-check-list">
              {group.records.map((record) => (
                <li key={record.changeId} className="work-check">
                  <div className="work-check-head">
                    <code className="change-commit">{shortCommit(record.commit)}</code>
                    <span>{record.summary}</span>
                  </div>
                  <p className="muted small">
                    {changeStatsText(record.stats)} · revision {record.recordedRevision} ·{' '}
                    {record.recordedAt}
                    {record.filesTruncated ? ' · 文件列表已截断' : ''}
                  </p>
                  {record.files.length === 0 ? null : (
                    <ul className="change-files">
                      {record.files.map((file) => (
                        <li key={file.path}>{changeFileText(file)}</li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          </div>
        ))
      )}
    </section>
  );
}

type WorkResult =
  | { kind: 'empty' }
  | { kind: 'ready'; episode: WorkEpisode; thread: WorkThread; packet: ReviewPacket }
  | { kind: 'error'; message: string };

const REVIEW_VERDICT_ORDER: readonly ReviewVerdict[] = ['approve', 'reject'];

/**
 * 独立审查面板。
 *
 * 审查包来自 core 的 buildReviewPacket（与 CLI 同一函数）；表单只构造 record_review 命令，
 * 通过 onRunCommands 写入。成功与否只以服务端结果为准：不做乐观成功，不改本地 state。
 */
function ReviewPanel({
  packet,
  changes,
  latestReview,
  writable,
  onSubmit,
}: {
  packet: ReviewPacket;
  changes: readonly ChangeRecord[];
  latestReview: ThreadReviewEntry | null;
  writable: boolean;
  onSubmit: (command: Command) => Promise<void>;
}) {
  const [verdict, setVerdict] = useState<ReviewVerdict>('approve');
  const [reason, setReason] = useState('');
  const [drafts, setDrafts] = useState<ReviewFindingDraft[]>(() => reviewFindingDrafts(packet));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const submitLock = useRef(createReviewSubmitLock());

  const expiry = reviewExpiryView(latestReview);
  const sections = useMemo(() => reviewPacketSections(packet), [packet]);
  const history = useMemo(
    () =>
      reviewHistoryView(packet.history, packet.criteria, {
        evidence: packet.evidence,
        changes,
        itemId: packet.item.id,
      }),
    [packet.history, packet.criteria, packet.evidence, packet.item.id, changes],
  );
  const effectiveDrafts = useMemo(
    () => reconcileReviewDrafts(drafts, packet.criteria),
    [drafts, packet.criteria],
  );
  const draftById = useMemo(
    () => new Map(effectiveDrafts.map((draft) => [draft.criterionId, draft] as const)),
    [effectiveDrafts],
  );
  const evidenceById = useMemo(
    () => new Map(packet.evidence.map((evidence) => [evidence.id, evidence] as const)),
    [packet.evidence],
  );

  const updateDraft = (
    criterionId: string,
    patch: Partial<Pick<ReviewFindingDraft, 'status' | 'kind' | 'evidenceId' | 'changeId' | 'note'>>,
  ) => {
    setNotice(null);
    setDrafts(
      effectiveDrafts.map((draft) =>
        draft.criterionId === criterionId ? { ...draft, ...patch } : draft,
      ),
    );
  };

  const submit = () => {
    if (!writable) return;
    // state 更新要等下一次渲染；同一 tick 的重复点击靠同步锁挡住。
    if (!submitLock.current.tryLock()) return;
    const form: ReviewForm = { verdict, reason, findings: effectiveDrafts };
    const invalid = reviewFormError(form, {
      criteria: packet.criteria,
      evidence: packet.evidence,
      changes,
      itemId: packet.item.id,
    });
    if (invalid !== null) {
      submitLock.current.unlock();
      setError(invalid);
      setNotice(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        await onSubmit(reviewRecordCommand(packet.item.id, form));
        setReason('');
        setDrafts(reviewFindingDrafts(packet));
        setNotice(`已记录审查：${reviewVerdictLabel(verdict)}；审查包与历史已重新计算。`);
      } catch (caught) {
        setError(reviewErrorText(caught));
      } finally {
        submitLock.current.unlock();
        setBusy(false);
      }
    })();
  };

  return (
    <section className="work-section review-panel" aria-busy={busy}>
      <header className="work-flags">
        <h2>独立审查</h2>
        <span className={`work-badge ${expiry.state === 'expired' ? 'work-stale' : ''}`}>
          {expiry.label}
        </span>
        <span className="muted small">
          {packet.schemaVersion} · 与 CLI <code>rdhub review</code> 同源
        </span>
      </header>
      <p
        className={
          expiry.tone === 'warn'
            ? 'notice notice-warn'
            : expiry.tone === 'ok'
              ? 'notice notice-ok'
              : 'muted small'
        }
      >
        {expiry.detail}
      </p>

      <div className="review-packet">
        {sections.map((section) => (
          <section key={section.id} className="review-packet-section">
            <h3>{section.title}</h3>
            <SectionBody section={section} />
          </section>
        ))}
      </div>

      {!writable ? (
        <p className="notice notice-warn">只读成员可以查看审查包与历史，但不能提交审查结论。</p>
      ) : null}

      <form
        className="review-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <h3>记录审查结论</h3>
        <div className="field">
          <span>结论</span>
          <div className="inbox-verdict-options">
            {REVIEW_VERDICT_ORDER.map((value) => (
              <label key={value} className="inbox-verdict-option">
                <input
                  type="radio"
                  name="review-verdict"
                  value={value}
                  checked={verdict === value}
                  disabled={busy || !writable}
                  onChange={() => {
                    setVerdict(value);
                    setError(null);
                    setNotice(null);
                  }}
                />
                <span>{REVIEW_VERDICT_LABEL[value]}</span>
              </label>
            ))}
          </div>
        </div>
        <label className="field">
          <span>
            原因<em className="required">必填</em>
          </span>
          <textarea
            rows={3}
            value={reason}
            disabled={busy || !writable}
            placeholder="为什么通过 / 驳回…（去空白后 1–2000 字）"
            onChange={(event) => {
              setReason(event.target.value);
              setError(null);
              setNotice(null);
            }}
          />
        </label>

        <section className="review-findings">
          <h4>逐条条件发现（{packet.criteria.length}）</h4>
          <p className="muted small">
            「不记录」不进入命令；approve 不能携带 fail / blocked，reject 不限；
            目标和类型与 CLI 同源，证据只能引用该条件、改动只能引用该事项。
          </p>
          {packet.criteria.length === 0 ? (
            <p className="muted small">（该事项没有验收条件，只能提交整体结论。）</p>
          ) : (
            <ul className="work-check-list">
              {packet.criteria.map((criterion) => {
                const draft = draftById.get(criterion.id) ?? {
                  criterionId: criterion.id,
                  status: 'none' as const,
                  kind: 'other' as const,
                  evidenceId: '',
                  changeId: '',
                  note: '',
                };
                const draftEvidenceId = draft.evidenceId ?? '';
                const draftChangeId = draft.changeId ?? '';
                const evidenceOptions =
                  draftEvidenceId.length > 0 && !criterion.evidenceIds.includes(draftEvidenceId)
                    ? [...criterion.evidenceIds, draftEvidenceId]
                    : criterion.evidenceIds;
                const changeOptions =
                  draftChangeId.length > 0 && !changes.some((change) => change.changeId === draftChangeId)
                    ? [
                        ...changes.map((change) => ({
                          changeId: change.changeId,
                          commit: change.commit,
                          summary: change.summary,
                        })),
                        { changeId: draftChangeId, commit: '', summary: '未知改动' },
                      ]
                    : changes.map((change) => ({
                        changeId: change.changeId,
                        commit: change.commit,
                        summary: change.summary,
                      }));
                return (
                  <li key={criterion.id} className={`work-check work-check-${criterion.check}`}>
                    <div className="work-check-head">
                      <span className="work-check-name">{criterion.description}</span>
                      <code className="work-check-id">{criterion.id}</code>
                      <span className="muted small">
                        {criterion.required ? '必要' : '可选'} · 条件
                        {criterion.status} · 检查{CHECK_OUTCOME_LABEL[criterion.check]}
                      </span>
                    </div>
                    <div className="review-finding-row">
                      <label className="field">
                        <span>发现</span>
                        <select
                          value={draft.status}
                          disabled={busy || !writable}
                          onChange={(event) =>
                            updateDraft(criterion.id, {
                              status: event.target.value as ReviewFindingDraft['status'],
                            })
                          }
                        >
                          {(
                            ['none', ...REVIEW_FINDING_STATUSES] as ReviewFindingDraft['status'][]
                          ).map((status) => (
                            <option key={status} value={status}>
                              {REVIEW_FINDING_DRAFT_STATUS_LABEL[status]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>类型</span>
                        <select
                          value={draft.kind ?? 'other'}
                          disabled={busy || !writable || draft.status === 'none'}
                          onChange={(event) =>
                            updateDraft(criterion.id, {
                              kind: event.target.value as ReviewFindingDraft['kind'],
                            })
                          }
                        >
                          {REVIEW_FINDING_KINDS.map((kind) => (
                            <option key={kind} value={kind}>
                              {REVIEW_FINDING_KIND_LABEL[kind]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>证据目标</span>
                        <select
                          value={draftEvidenceId}
                          disabled={
                            busy || !writable || draft.status === 'none' || evidenceOptions.length === 0
                          }
                          onChange={(event) =>
                            updateDraft(criterion.id, { evidenceId: event.target.value })
                          }
                        >
                          <option value="">（不指定证据）</option>
                          {evidenceOptions.map((evidenceId) => {
                            const evidence = evidenceById.get(evidenceId);
                            return (
                              <option key={evidenceId} value={evidenceId}>
                                {evidence === undefined
                                  ? `未知证据（${evidenceId}）`
                                  : `证据 ${evidence.uri}（${evidenceId}）`}
                              </option>
                            );
                          })}
                        </select>
                      </label>
                      <label className="field">
                        <span>改动目标</span>
                        <select
                          value={draftChangeId}
                          disabled={
                            busy || !writable || draft.status === 'none' || changeOptions.length === 0
                          }
                          onChange={(event) =>
                            updateDraft(criterion.id, { changeId: event.target.value })
                          }
                        >
                          <option value="">（不指定改动）</option>
                          {changeOptions.map((change) => (
                            <option key={change.changeId} value={change.changeId}>
                              {change.commit.length === 0
                                ? `未知改动（${change.changeId}）`
                                : `改动 ${shortCommit(change.commit)}（${change.changeId}）${
                                    change.summary.length === 0 ? '' : ` · ${oneLine(change.summary)}`
                                  }`}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field review-finding-note">
                        <span>说明</span>
                        <input
                          type="text"
                          value={draft.note}
                          disabled={busy || !writable || draft.status === 'none'}
                          placeholder={
                            draft.status === 'none' ? '选择发现后可填写' : '可选，最多 2000 字'
                          }
                          onChange={(event) => updateDraft(criterion.id, { note: event.target.value })}
                        />
                      </label>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {error === null ? null : <p className="notice notice-warn">{error}</p>}
        {notice === null ? null : <p className="notice notice-ok">{notice}</p>}

        <div className="modal-actions">
          <button type="submit" className="primary" disabled={busy || !writable}>
            {busy ? '提交中…' : `提交审查（${verdict === 'approve' ? '通过' : '驳回'}）`}
          </button>
        </div>
      </form>

      <section className="review-history">
        <h3>审查历史（{history.total}）</h3>
        {history.empty ? (
          <p className="muted small">（还没有审查结论）</p>
        ) : (
          <ol className="work-check-list">
            {history.entries.map((entry) => (
              <li key={entry.record.eventId} className="work-check">
                <div className="work-check-head">
                  <span
                    className={`work-check-badge ${
                      entry.record.verdict === 'approve'
                        ? 'work-check-badge-pass'
                        : entry.record.verdict === 'reject'
                          ? 'work-check-badge-fail'
                          : ''
                    }`}
                  >
                    {entry.verdictLabel}
                  </span>
                  <span className="muted small">
                    revision {entry.record.projectRevision} · 审查于{' '}
                    {entry.record.reviewedRevision ?? UNKNOWN} · {entry.record.recordedAt} ·{' '}
                    {entry.record.actorId}
                  </span>
                  <code className="work-check-id">
                    {entry.record.reviewId ?? entry.record.eventId}
                  </code>
                  <span className="muted small">
                    独立性：{entry.independenceLabel}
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
                        {finding.targets.length === 0
                          ? ''
                          : ` · ${finding.targets.join(' · ')}`}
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
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}

/**
 * 未处置发现：直接复用事项详情同一个 finding/v1 投影，不另算规则。
 *
 * 只读展示来源审查、条件、类型、说明、目标与发现后的改动；处置入口在事项详情。
 */
function WorkFindingsPanel({ state, itemId }: { state: ProjectState; itemId: string }) {
  const [showAll, setShowAll] = useState(false);
  const view = useMemo(
    () => itemFindingListView(state, itemId, { includeResolved: showAll }),
    [state, itemId, showAll],
  );
  return (
    <section className="work-section findings-panel">
      <header className="work-flags">
        <h2>审查发现</h2>
        <span className="muted small">
          {view.openCount} 未处置 / {view.total} · finding/v1
        </span>
        <button
          type="button"
          className="ghost"
          onClick={() => setShowAll((value) => !value)}
        >
          {showAll ? '只看未处置' : `显示全部（${view.total}）`}
        </button>
      </header>
      {view.entries.length === 0 ? (
        <p className="thread-empty">
          {showAll ? '暂无审查发现。' : '没有未处置的审查发现。'}
        </p>
      ) : (
        <ul className="work-check-list">
          {view.entries.map((entry) => (
            <li key={entry.findingId} className={`work-check finding-row-${entry.state}`}>
              <div className="work-check-head">
                <span
                  className={`work-check-badge work-check-badge-${
                    entry.status === 'fail'
                      ? 'fail'
                      : entry.status === 'blocked'
                        ? 'stale'
                        : 'pass'
                  }`}
                >
                  {entry.statusLabel}
                </span>
                <span className="work-check-name">{findingSummaryText(entry)}</span>
                <code className="work-check-id">{entry.findingId}</code>
              </div>
              <p className="muted small">
                来源审查 {entry.sourceReviewLabel} · revision {entry.reviewRevision} ·{' '}
                目标 {entry.targetLabels.length === 0 ? '（无）' : entry.targetLabels.join(' · ')}
                {' · '}发现后的改动{' '}
                {entry.changesSinceFinding.length === 0
                  ? '0'
                  : `${entry.changesSinceFinding.length}（${entry.changesSinceFinding
                      .map((change) => shortCommit(change.commit))
                      .join('、')}）`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * 回合对账分节：只读展示 core 的 reconcile/v1 投影，并提供偏差确认表单。
 *
 * 偏差列表、选项与 accept 门禁全部来自 episode.reconcile；
 * 提交只构造 acknowledge_work_deviation，经 onRunCommands 交给服务端命令层。
 */
function ReconcilePanel({
  episode,
  writable,
  onRunCommands,
}: {
  episode: WorkEpisode;
  writable: boolean;
  onRunCommands: PageProps['onRunCommands'];
}) {
  const reconcile = episode.reconcile;
  const options = useMemo(() => workDeviationOptions(reconcile), [reconcile]);
  const codes = useMemo(() => workDeviationCodeOptions(reconcile), [reconcile]);
  const [form, setForm] = useState<WorkDeviationAckForm>(EMPTY_WORK_DEVIATION_ACK_FORM);
  const entities = useMemo(
    () => workDeviationEntityOptions(reconcile, form.code),
    [reconcile, form.code],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canAck = reconcile.contractStatus !== 'none' && options.length > 0;

  const updateForm = (patch: Partial<WorkDeviationAckForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setError(null);
    setNotice(null);
  };

  const chooseDeviation = (code: WorkReconcileCode, entityId: string) => {
    const deviation = reconcile.deviations.find(
      (entry) => entry.code === code && entry.entityId === entityId,
    );
    if (deviation === undefined) return;
    setForm(workDeviationAckForm(deviation));
    setError(null);
    setNotice(null);
  };

  const submit = () => {
    if (busy || !writable || !canAck) return;
    const invalid = workDeviationAckError(form, reconcile);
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
        await onRunCommands([workDeviationAckCommand(episode.target.id, form, reconcile)]);
        setForm((current) => ({ ...current, reason: '' }));
        setNotice(`已确认偏差：${form.code}@${form.entityId.trim()}；对账已重新计算。`);
      } catch (caught) {
        setError(reviewErrorText(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <section className="work-section reconcile-panel" aria-busy={busy}>
      <header className="work-flags">
        <h2>回合对账</h2>
        <span className="muted small">
          {reconcile.schemaVersion} · blocking {reconcile.counts.blocking} · warning{' '}
          {reconcile.counts.warning} · info {reconcile.counts.info} · ready{' '}
          {reconcile.ready ? '是' : '否'}
        </span>
        <span
          className={`work-badge ${
            reconcile.ready ? 'work-badge-accept' : 'work-badge-rework'
          }`}
        >
          {reconcile.ready ? '无未确认阻断' : '存在未确认阻断'}
        </span>
      </header>
      <SectionBody
        section={{ id: 'reconcile', title: '回合对账', lines: workReconcileLines(reconcile) }}
      />
      {reconcile.contractStatus === 'none' ? (
        <p className="notice notice-warn">
          当前事项还没有回合契约：不能确认偏差；accept 仍按验收审查判断。
        </p>
      ) : null}
      {!writable ? (
        <p className="notice notice-warn">只读成员可以查看对账，但不能确认偏差。</p>
      ) : null}
      {!canAck ? (
        <p className="muted small">
          {reconcile.contractStatus === 'none'
            ? '（无契约：没有可确认的偏差）'
            : '（无偏差：当前没有需要确认的偏差）'}
        </p>
      ) : (
        <form
          className="review-form"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <h3>确认偏差（ack）</h3>
          <p className="muted small">
            code 与来源实体只能从当前偏差中选择；确认只追加 work.deviation_acknowledged，
            不改变事项 / 条件 / 证据。
          </p>
          <div className="form-grid">
            <label className="field">
              <span>偏差 code</span>
              <select
                value={form.code}
                disabled={busy || !writable}
                onChange={(event) => {
                  const code = event.target.value as WorkReconcileCode | '';
                  const first = options.find((option) => option.code === code);
                  updateForm({ code, entityId: first?.entityId ?? '' });
                }}
              >
                <option value="">选择当前偏差 code</option>
                {codes.map((code) => (
                  <option key={code} value={code}>
                    {code}（{WORK_RECONCILE_CODE_LABEL[code]}）
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>来源实体</span>
              <select
                value={form.entityId}
                disabled={busy || !writable || form.code === '' || entities.length === 0}
                onChange={(event) => updateForm({ entityId: event.target.value })}
              >
                <option value="">选择来源实体</option>
                {entities.map((option) => (
                  <option key={option.key} value={option.entityId}>
                    {option.entityId} · {option.severity}（
                    {WORK_RECONCILE_SEVERITY_LABEL[option.severity]}） ·{' '}
                    {option.acknowledged ? '已确认' : '未确认'} · {option.message}
                  </option>
                ))}
              </select>
            </label>
            <label className="field field-wide">
              <span>
                原因<em className="required">必填</em>
              </span>
              <textarea
                rows={3}
                value={form.reason}
                disabled={busy || !writable}
                placeholder={`为什么确认该偏差…（去空白后 1–${WORK_DEVIATION_ACK_REASON_MAX_LENGTH} 字）`}
                onChange={(event) => updateForm({ reason: event.target.value })}
              />
            </label>
          </div>
          {error === null ? null : <p className="notice notice-warn">{error}</p>}
          {notice === null ? null : <p className="notice notice-ok">{notice}</p>}
          <div className="modal-actions">
            <button type="submit" className="primary" disabled={busy || !writable}>
              {busy ? '提交中…' : '确认偏差'}
            </button>
          </div>
        </form>
      )}
      {options.length === 0 ? null : (
        <div className="work-flags">
          {options.map((option) => (
            <button
              key={option.key}
              type="button"
              className="ghost"
              disabled={busy || !writable}
              onClick={() => chooseDeviation(option.code, option.entityId)}
            >
              {option.acknowledged ? '编辑确认' : '确认'} {option.code}@{option.entityId}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * 回合裁决表单：accept 在存在未确认 blocking 偏差时禁用并说明原因；
 * rework / redirect 仍可用。命令由 core 的 draftWorkVerdictPlan 生成，经 onRunCommands 写入。
 */
function VerdictPanel({
  state,
  episode,
  writable,
  onRunCommands,
}: {
  state: ProjectState;
  episode: WorkEpisode;
  writable: boolean;
  onRunCommands: PageProps['onRunCommands'];
}) {
  const reconcile = episode.reconcile;
  const acceptBlocked = workAcceptBlockedReason(reconcile);
  const [verdict, setVerdict] = useState<WorkVerdictAction>(
    acceptBlocked === null ? 'accept' : 'rework',
  );
  const [reason, setReason] = useState('');
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = () => {
    if (busy || !writable) return;
    const form = { verdict, reason, goal };
    const invalid = workVerdictFormError(form, reconcile);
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
        const commands: Command[] = draftWorkVerdictPlan(state, episode.target.id, {
          verdict,
          reason,
          ...(verdict === 'redirect' ? { goal } : {}),
        });
        await onRunCommands(commands);
        setReason('');
        setGoal('');
        setNotice(`已提交${VERDICT_LABEL[verdict]}裁决；状态与对账已重新计算。`);
      } catch (caught) {
        setError(reviewErrorText(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <section className="work-section verdict-panel" aria-busy={busy}>
      <header className="work-flags">
        <h2>回合裁决</h2>
        <span className="muted small">
          命令由 core 的 draftWorkVerdictPlan 生成，经 onRunCommands 写入
        </span>
      </header>
      {acceptBlocked === null ? (
        <p className="notice notice-ok">没有未确认的 blocking 偏差，可以接受。</p>
      ) : (
        <p className="notice notice-warn">{acceptBlocked} rework / redirect 仍可用。</p>
      )}
      {!writable ? (
        <p className="notice notice-warn">只读成员可以查看裁决状态，但不能提交。</p>
      ) : null}
      <form
        className="review-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="field">
          <span>裁决</span>
          <div className="inbox-verdict-options">
            {(['accept', 'rework', 'redirect'] as const).map((value) => {
              const disabled =
                busy || !writable || (value === 'accept' && acceptBlocked !== null);
              return (
                <label key={value} className="inbox-verdict-option">
                  <input
                    type="radio"
                    name="work-verdict"
                    value={value}
                    checked={verdict === value}
                    disabled={disabled}
                    onChange={() => {
                      setVerdict(value);
                      setError(null);
                      setNotice(null);
                    }}
                  />
                  <span>{VERDICT_LABEL[value]}</span>
                  {value === 'accept' && acceptBlocked !== null ? (
                    <span className="muted small">（存在未确认 blocking 偏差）</span>
                  ) : null}
                </label>
              );
            })}
          </div>
        </div>
        <label className="field">
          <span>
            原因<em className="required">必填</em>
          </span>
          <textarea
            rows={3}
            value={reason}
            disabled={busy || !writable}
            placeholder="为什么接受 / 打回 / 改向…"
            onChange={(event) => {
              setReason(event.target.value);
              setError(null);
              setNotice(null);
            }}
          />
        </label>
        {verdict === 'redirect' ? (
          <label className="field">
            <span>
              新目标<em className="required">必填</em>
            </span>
            <input
              type="text"
              value={goal}
              disabled={busy || !writable}
              placeholder="改向后的目标"
              onChange={(event) => {
                setGoal(event.target.value);
                setError(null);
                setNotice(null);
              }}
            />
          </label>
        ) : null}
        {error === null ? null : <p className="notice notice-warn">{error}</p>}
        {notice === null ? null : <p className="notice notice-ok">{notice}</p>}
        <div className="modal-actions">
          <button
            type="submit"
            className="primary"
            disabled={busy || !writable || (verdict === 'accept' && acceptBlocked !== null)}
          >
            {busy ? '提交中…' : `提交${VERDICT_LABEL[verdict]}`}
          </button>
        </div>
      </form>
    </section>
  );
}

export function WorkPage({
  workspace,
  me,
  query,
  onQuery,
  selectedNodeId,
  onNavigate,
  onOpen,
  onRunCommands,
}: PageProps) {
  const state = workspace.service.state;
  const [since, setSince] = useState('');
  const [copied, setCopied] = useState(false);

  const options = useMemo(
    () =>
      Object.values(state.items)
        .filter((item) => item.deletedAt === null)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    [state],
  );

  const result = useMemo<WorkResult>(() => {
    if (!selectedNodeId) return { kind: 'empty' };
    try {
      const raw = since.trim();
      const sinceRevision = raw.length === 0 ? undefined : Number(raw);
      const generatedAt = state.project.updatedAt;
      return {
        kind: 'ready',
        episode: buildWorkEpisode(state, selectedNodeId, {
          generatedAt,
          ...(sinceRevision === undefined ? {} : { sinceRevision }),
        }),
        // 线程时间线只取 core 的同一投影，不在页面里重算回合、裁决或未决。
        thread: buildWorkThread(state, selectedNodeId, { generatedAt }),
        // 审查包与 CLI `rdhub review` 是同一个 core 投影，字段不在页面里重算。
        packet: buildReviewPacket(state, selectedNodeId, { generatedAt }),
      };
    } catch (caught) {
      return {
        kind: 'error',
        message: caught instanceof Error ? caught.message : String(caught),
      };
    }
  }, [state, selectedNodeId, since]);

  const episode = result.kind === 'ready' ? result.episode : null;
  const thread = result.kind === 'ready' ? result.thread : null;
  const packet = result.kind === 'ready' ? result.packet : null;
  const itemChanges = useMemo(
    () => (selectedNodeId ? changesForItem(state, selectedNodeId) : []),
    [state, selectedNodeId],
  );
  const markdown = useMemo(() => (episode ? renderWorkMarkdown(episode) : ''), [episode]);

  const onSelectTarget = (value: string) => {
    setCopied(false);
    onNavigate('work', value.length === 0 ? undefined : value);
  };

  const onCopy = () => {
    if (markdown.length === 0) return;
    copyText(markdown);
    setCopied(true);
  };

  return (
    <>
      <PageHeader
        page="work"
        query={query}
        onQuery={onQuery}
        searchable={false}
        actions={
          <div className="work-actions">
            <label className="work-picker">
              <span>事项</span>
              <select
                value={selectedNodeId ?? ''}
                onChange={(event) => onSelectTarget(event.target.value)}
              >
                <option value="">选择事项</option>
                {options.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="work-picker">
              <span>--since</span>
              <input
                className="work-since"
                type="number"
                min={0}
                max={state.project.revision}
                step={1}
                placeholder={`0~${state.project.revision}`}
                value={since}
                onChange={(event) => {
                  setCopied(false);
                  setSince(event.target.value);
                }}
              />
            </label>
            {episode ? (
              <button type="button" className="ghost" onClick={onCopy}>
                {copied ? '已复制 Markdown' : '复制为 Markdown'}
              </button>
            ) : null}
          </div>
        }
        note={episode ? `revision ${episode.revision}` : undefined}
      />

      <div className="page-body">
        {episode ? (
          <>
            <div className="brief-meta work-meta">
              <span>事项：{episode.target.name}</span>
              <span>状态：{episode.outcome.status}</span>
              <span>revision：{episode.revision}</span>
              <span>生成于：{formatDateTime(episode.generatedAt)}</span>
              <span>协议：{episode.schemaVersion}</span>
            </div>
            <div className="work-flags">
              <span className={`work-badge work-badge-${episode.verdict.id}`}>
                裁决：{VERDICT_LABEL[episode.verdict.id]}
              </span>
              {episode.outcome.review.stale.length > 0 ? (
                <span className="work-stale">
                  证据过期：{episode.outcome.review.stale.length}
                </span>
              ) : null}
              {episode.outcome.review.missingEvidence.length > 0 ? (
                <span className="work-missing">
                  缺少证据：{episode.outcome.review.missingEvidence.length}
                </span>
              ) : null}
            </div>
            {thread ? <ThreadPanel thread={thread} state={state} onOpen={onOpen} /> : null}
            {packet ? (
              <ReviewPanel
                key={packet.item.id}
                packet={packet}
                changes={itemChanges}
                latestReview={thread?.review.latest ?? null}
                writable={canWrite(me.role)}
                onSubmit={(command) => onRunCommands([command])}
              />
            ) : null}
            {packet ? <WorkFindingsPanel state={state} itemId={packet.item.id} /> : null}
            {workSections(episode).map((section) =>
              section.id === 'reconcile' ? (
                <ReconcilePanel
                  key={`reconcile-${episode.target.id}`}
                  episode={episode}
                  writable={canWrite(me.role)}
                  onRunCommands={onRunCommands}
                />
              ) : (
                <section key={section.id} className="work-section">
                  <h2>{section.title}</h2>
                  <SectionBody section={section} />
                  {section.id === 'review' ? (
                    <CheckDetails
                      review={episode.outcome.review}
                      targetName={episode.target.name}
                    />
                  ) : null}
                </section>
              ),
            )}
            <VerdictPanel
              key={`verdict-${episode.target.id}`}
              state={state}
              episode={episode}
              writable={canWrite(me.role)}
              onRunCommands={onRunCommands}
            />
            <ChangeFactsPanel episode={episode} />
          </>
        ) : (
          <div className="work-empty">
            <h2>{result.kind === 'error' ? '无法生成工作回合' : '还没有选择事项'}</h2>
            <p className="muted">
              {result.kind === 'error'
                ? result.message
                : '从上方选择事项，可选填 --since revision，查看与 CLI 同源的工作回合。'}
            </p>
          </div>
        )}
      </div>
    </>
  );
}
