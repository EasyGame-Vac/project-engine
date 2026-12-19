import { useEffect, useMemo, useState } from 'react';
import {
  DELEGATION_GRANT_CODES,
  DELEGATION_MAX_APPROVALS_LIMIT,
  DELEGATION_MAX_APPROVALS_MIN,
  DELEGATION_MAX_COMMANDS_LIMIT,
  DELEGATION_MAX_COMMANDS_MIN,
  INTAKE_ENTITY_KINDS,
  PROPOSAL_COMMAND_LIMIT,
  buildDelegationLedger,
  buildIntakeContext,
  checkPlan,
  createSystemContext,
  previewDelegation,
  projectProposals,
  simulatePlan,
  type Command,
  type DelegationGrantCode,
  type DelegationPreview,
  type IntakeContext,
  type IntakeEntityKind,
  type IntakeEntityMatch,
  type PlanCheckCode,
  type PlanCheckFinding,
  type PlanCheckSeverity,
  type PlanDiff,
  type PlanDiffCollection,
  type PlanDiffEntry,
  type PlanDiffGroup,
  type ProjectState,
  type ProposalCheckSummary,
  type ProposalDiffSummary,
  type ProposalRecord,
} from '@project-engine/core';
import { commandBatchRequestSchema } from '@project-engine/schema';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { ProposalDetail, PROPOSAL_STATUS_LABEL, inboxErrorText, intentSummary } from './Inbox';
import {
  api,
  ApiError,
  type CommandBatchResult,
  type VersionQa,
} from '../lib/api';
import { formatDateTime } from '../lib/format';
import {
  delegationBudgetText,
  delegationGrantLabel,
  delegationGrantText,
  delegationGrantTypeText,
  delegationPolicyCommand,
  normalizeDelegationPolicyForm,
  normalizeDelegationPreviewForm,
  proposalDelegationBadge,
  revokeDelegationPolicyForm,
} from './proposal';
import { canWrite, type PageProps } from './shared';

// ---------------------------------------------------------------------------
// 纯函数：解析、分组、错误展示。页面只负责状态与渲染，便于单测。
// ---------------------------------------------------------------------------

export interface ParsedPlan {
  commands: Command[];
  expectedRevision?: number;
  dryRun?: boolean;
  planId?: string;
  reason?: string;
}

/** 提案记录命令的本地草稿；检查 / diff 摘要都在前端预演后随事件保存。 */
export interface ProposalDraft {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  reason: string;
  /** 意图原文（已去首尾空白）；未填写时不带该字段，由 core 投影为 null。 */
  intent?: string;
  commands: Command[];
  check: ProposalCheckSummary;
  diff: ProposalDiffSummary;
}

/** 记录提案后的结果提示：只缓存当时的意图文本，后续编辑不影响已记录的事实。 */
interface ProposalNotice {
  text: string;
  intent: string | null;
}

export interface PlanParseError {
  kind: 'empty' | 'json' | 'shape' | 'command';
  message: string;
  /** 0 基命令下标；只有命令级错误才有。 */
  commandIndex?: number;
  commandType?: string;
}

export type PlanParseResult =
  | { ok: true; plan: ParsedPlan }
  | { ok: false; error: PlanParseError };

function commandTypeAt(value: unknown, index: number): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const commands = (value as { commands?: unknown }).commands;
  if (!Array.isArray(commands)) return undefined;
  const command = commands[index];
  if (command === null || typeof command !== 'object' || Array.isArray(command)) return undefined;
  const type = (command as { type?: unknown }).type;
  return typeof type === 'string' ? type : undefined;
}

/**
 * 解析粘贴/上传的计划文本。兼容 CLI 的两种写法：
 * `{ "commands": [...], "expectedRevision"?: number, "dryRun"?: boolean }`
 * 或裸命令数组。JSON 之外的结构一律用同一份 schema 校验，错误定位到第几条命令。
 */
export function parsePlanText(text: string): PlanParseResult {
  if (text.trim().length === 0) {
    return { ok: false, error: { kind: 'empty', message: '请先粘贴或上传计划文件' } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (caught) {
    const detail = caught instanceof Error ? caught.message : String(caught);
    return { ok: false, error: { kind: 'json', message: `JSON 解析失败：${detail}` } };
  }

  const candidate = Array.isArray(parsed) ? { commands: parsed } : parsed;
  if (
    candidate === null ||
    typeof candidate !== 'object' ||
    Array.isArray(candidate) ||
    !Array.isArray((candidate as { commands?: unknown }).commands)
  ) {
    return {
      ok: false,
      error: {
        kind: 'shape',
        message: '计划必须是 { "commands": [...] } 或直接是命令数组',
      },
    };
  }

  const checked = commandBatchRequestSchema.safeParse(candidate);
  if (!checked.success) {
    const issues = checked.error.issues;
    const commandIssue = issues.find(
      (issue) => issue.path[0] === 'commands' && typeof issue.path[1] === 'number',
    );
    if (commandIssue) {
      const index = commandIssue.path[1] as number;
      const type = commandTypeAt(candidate, index);
      const field = commandIssue.path.slice(2).map(String).join('.');
      return {
        ok: false,
        error: {
          kind: 'command',
          commandIndex: index,
          ...(type === undefined ? {} : { commandType: type }),
          message: `第 ${index + 1} 条命令${type ? `（${type}）` : ''}校验失败：${
            field || '结构'
          } ${commandIssue.message}`,
        },
      };
    }
    const issue = issues[0];
    const path = issue ? issue.path.map(String).join('.') : '';
    return {
      ok: false,
      error: {
        kind: 'shape',
        message: `计划校验失败：${path || '整体'} ${issue?.message ?? '结构不合法'}`,
      },
    };
  }

  const plan = checked.data as ParsedPlan;
  return { ok: true, plan };
}

export const DIFF_COLLECTION_LABEL: Record<PlanDiffCollection, string> = {
  items: '事项',
  systems: '系统',
  versions: '版本',
  goals: '目标',
  dependencies: '依赖',
  systemLinks: '系统关联',
};

export interface PlanDiffGroupView extends PlanDiffGroup {
  label: string;
  total: number;
}

/** 保留服务端的固定集合顺序，只补展示标签与合计。 */
export function groupPlanDiff(diff: PlanDiff | undefined): PlanDiffGroupView[] {
  if (!diff) return [];
  return diff.groups.map((group) => ({
    ...group,
    label: DIFF_COLLECTION_LABEL[group.collection],
    total: group.added.length + group.updated.length + group.removed.length,
  }));
}

/** 意图上下文固定分组标签。 */
export const INTAKE_KIND_LABEL: Record<IntakeEntityKind, string> = {
  item: '事项',
  system: '系统',
  version: '版本',
  goal: '目标',
  risk: '风险',
};

export interface IntakeGroupView {
  kind: IntakeEntityKind;
  label: string;
  entries: IntakeEntityMatch[];
}

/**
 * 按核心固定类型顺序分组；只保留有命中的组。
 * 空上下文返回空数组，页面用显式「未匹配任何实体」而不是伪造分组。
 */
export function groupIntakeEntities(
  context: Pick<IntakeContext, 'entities'>,
): IntakeGroupView[] {
  return INTAKE_ENTITY_KINDS.map((kind) => ({
    kind,
    label: INTAKE_KIND_LABEL[kind],
    entries: context.entities.filter((entry) => entry.kind === kind),
  })).filter((group) => group.entries.length > 0);
}

/** 意图审查规则；顺序即 core 的固定规则顺序。 */
const INTENT_FINDING_CODES: readonly PlanCheckCode[] = [
  'intent_no_target',
  'intent_no_acceptance',
  'intent_uncovered_goal',
  'intent_scope_drift',
];

export interface IntentFindingGroupView {
  severity: PlanCheckSeverity;
  label: string;
  entries: PlanCheckFinding[];
}

/**
 * 只保留意图规则的 finding，按 blocking → warning 固定分组。
 * 组内保持 checkPlan 的原始顺序；没有意图 finding 时返回空数组（页面不显示）。
 */
export function groupIntentFindings(
  findings: readonly PlanCheckFinding[],
): IntentFindingGroupView[] {
  const intentFindings = findings.filter((finding) =>
    INTENT_FINDING_CODES.includes(finding.code),
  );
  return (['blocking', 'warning'] as const)
    .map((severity) => ({
      severity,
      label: severity === 'blocking' ? '需处理' : '提醒',
      entries: intentFindings.filter((finding) => finding.severity === severity),
    }))
    .filter((group) => group.entries.length > 0);
}

export function formatDiffValue(value: unknown): string {
  if (value === undefined) return '（无）';
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

export function summarizeBatch(result: CommandBatchResult): string {
  const mode = result.dryRun ? '预演' : '已应用';
  return `${mode} ${result.commands.length} 条命令：revision ${result.startRevision} → ${result.revision}（+${result.revisionDelta}）`;
}

export interface PlanFailureView {
  title: string;
  message: string;
  commandIndex: number | null;
  commandType: string | null;
  conflict: boolean;
}

/** 把服务端错误转成能定位到第几条命令的展示信息；409 明确要求刷新。 */
export function describePlanFailure(error: unknown): PlanFailureView {
  if (error instanceof ApiError) {
    const details =
      error.details !== null && typeof error.details === 'object'
        ? (error.details as Record<string, unknown>)
        : {};
    const commandIndex =
      typeof details['commandIndex'] === 'number' ? details['commandIndex'] : null;
    const commandType =
      typeof details['commandType'] === 'string' ? details['commandType'] : null;
    const conflict = error.status === 409 || error.code === 'VERSION_CONFLICT';
    if (conflict) {
      return {
        title: '项目已被其它端修改',
        message: `期望 revision ${String(details['expected'] ?? '?')}，实际 ${String(
          details['actual'] ?? '?',
        )}。请刷新项目状态后重新预览（若计划文件声明了 expectedRevision，也需要一并更新）；不会自动重试。`,
        commandIndex: null,
        commandType: null,
        conflict: true,
      };
    }
    return {
      title:
        commandIndex === null
          ? '计划执行失败'
          : `第 ${commandIndex + 1} 条命令${commandType ? `（${commandType}）` : ''}执行失败`,
      message: error.message,
      commandIndex,
      commandType,
      conflict: false,
    };
  }
  return {
    title: '计划执行失败',
    message: error instanceof Error ? error.message : String(error),
    commandIndex: null,
    commandType: null,
    conflict: false,
  };
}

export type ProposalDraftResult =
  | { ok: true; draft: ProposalDraft }
  | { ok: false; message: string; findings: PlanCheckFinding[] };

/**
 * 存为提案前的本地预演：与 CLI 一样先 checkPlan，再用同一份命令取 diff 摘要。
 * blocking 时拒绝，不把半成品写进事件流；排序与读取仍由 projectProposals 统一负责。
 */
export function buildProposalDraft(input: {
  state: ProjectState;
  commands: Command[];
  proposalId: string;
  planId: string;
  baselineRevision: number;
  reason: string;
  actorId: string;
  /** 意图原文；去空白后为空视为未提供，不写入提案。 */
  intentText?: string;
  /** 意图上下文；只有用户在页面上填写了意图文本时才传入。 */
  intent?: IntakeContext;
}): ProposalDraftResult {
  const {
    state,
    commands,
    proposalId,
    planId,
    baselineRevision,
    reason,
    actorId,
    intentText,
    intent,
  } = input;
  const recordedIntent = intentText?.trim() ?? '';
  const context = () =>
    createSystemContext({
      actor: { id: actorId, type: 'user' },
      plan: { id: planId, reason },
    });

  const findings = checkPlan(state, commands, context(), {
    expectedRevision: baselineRevision,
    ...(intent === undefined ? {} : { intent }),
  });
  const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
  const warning = findings.length - blocking;
  if (blocking > 0) {
    return {
      ok: false,
      message: `提案检查未通过：blocking ${blocking} / warning ${warning}，请先修正计划`,
      findings,
    };
  }

  const simulation = simulatePlan(state, commands, context());
  if (!simulation.ok) {
    return {
      ok: false,
      message: `提案预演失败：第 ${simulation.failure!.index + 1} 条 ${simulation.failure!.type} ${simulation.failure!.message}`,
      findings,
    };
  }

  return {
    ok: true,
    draft: {
      proposalId,
      planId,
      baselineRevision,
      reason,
      ...(recordedIntent.length === 0 ? {} : { intent: recordedIntent }),
      commands,
      check: { blocking, warning, findings },
      diff: simulation.diff.summary,
    },
  };
}

/**
 * 记录提案命令：草稿字段原样交给命令层，意图只去首尾空白、不截断；
 * 缺失时不带 intent 字段。门禁仍由 core / 服务端判断，页面不自行放行。
 */
export function proposalRecordCommand(draft: ProposalDraft): Command {
  const { intent, ...rest } = draft;
  const text = intent?.trim() ?? '';
  return {
    type: 'record_proposal',
    ...rest,
    ...(text.length === 0 ? {} : { intent: text }),
  };
}

// ---------------------------------------------------------------------------
// 页面
// ---------------------------------------------------------------------------

function DiffEntry({ entry }: { entry: PlanDiffEntry }) {
  const marker = entry.kind === 'added' ? '+' : entry.kind === 'removed' ? '-' : '~';
  return (
    <li className={`plan-diff-entry is-${entry.kind}`}>
      <span className="plan-diff-marker" aria-hidden="true">{marker}</span>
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
                    {formatDiffValue(field.before)} <span className="muted">→</span>{' '}
                    {formatDiffValue(field.after)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function DiffPanel({ diff }: { diff: PlanDiff | undefined }) {
  const groups = useMemo(() => groupPlanDiff(diff), [diff]);
  if (!diff) return null;
  if (groups.length === 0) {
    return <p className="muted small">变更集为空：命令执行后事实集合没有变化。</p>;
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
            {group.added.map((entry) => <DiffEntry key={`added-${entry.id}`} entry={entry} />)}
            {group.updated.map((entry) => <DiffEntry key={`updated-${entry.id}`} entry={entry} />)}
            {group.removed.map((entry) => <DiffEntry key={`removed-${entry.id}`} entry={entry} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** 意图审查 findings：固定 blocking → warning 分组；页面只在填写意图时渲染。 */
function IntentFindings({ findings }: { findings: readonly PlanCheckFinding[] }) {
  const groups = useMemo(() => groupIntentFindings(findings), [findings]);
  if (groups.length === 0) {
    return <p className="muted small">意图审查：没有需要提示的 finding。</p>;
  }
  return (
    <div className="plan-intent-findings">
      <h3>意图审查</h3>
      {groups.map((group) => (
        <section key={group.severity} className="plan-diff-group">
          <header className="plan-diff-group-head">
            <h4>{group.label}</h4>
            <span className="muted small">{group.entries.length} 条</span>
          </header>
          <ul className="plan-diff-list">
            {group.entries.map((entry) => (
              <li
                key={`${entry.code}-${entry.commandIndex ?? 'plan'}-${entry.entityId ?? ''}`}
                className="plan-diff-entry"
              >
                <div className="plan-diff-entry-body">
                  <div className="plan-diff-entry-title">
                    <strong>{entry.code}</strong>
                    <code>{entry.severity}</code>
                  </div>
                  <p className="muted small">{entry.message}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function StepList({ result }: { result: CommandBatchResult }) {
  return (
    <ol className="plan-steps">
      {result.commands.map((step) => (
        <li key={step.index}>
          <span className="plan-step-index">{step.index + 1}</span>
          <strong>{step.type}</strong>
          <span className="muted">→ revision {step.revision}</span>
          <span className="muted">
            {step.events.map((event) => event.type).join('、') || '无事件'}
          </span>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------
// 授权与监督：独立分节，所有写入都经 onRunCommands
// ---------------------------------------------------------------------------

function DelegationPanel({
  state,
  proposals,
  writable,
  onRunCommands,
}: {
  state: ProjectState;
  proposals: readonly ProposalRecord[];
  writable: boolean;
  onRunCommands: PageProps['onRunCommands'];
}) {
  const ledger = useMemo(
    () => buildDelegationLedger(state, proposals),
    [state, proposals],
  );
  const currentPolicy = ledger.policy;

  const [grants, setGrants] = useState<DelegationGrantCode[]>([]);
  const [maxCommands, setMaxCommands] = useState('5');
  const [maxApprovals, setMaxApprovals] = useState('10');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const preview: DelegationPreview | null = useMemo(() => {
    const parsed = normalizeDelegationPreviewForm({ grants, maxCommands, maxApprovals });
    if (!parsed.ok) return null;
    try {
      return previewDelegation(state, parsed.value, proposals);
    } catch {
      // 预览是只读提示：失败就不显示，不改变表单与提案。
      return null;
    }
  }, [state, proposals, grants, maxCommands, maxApprovals]);

  const toggleGrant = (code: DelegationGrantCode) => {
    setGrants((previous) =>
      DELEGATION_GRANT_CODES.filter((candidate) =>
        candidate === code ? !previous.includes(candidate) : previous.includes(candidate),
      ),
    );
    setNotice(null);
  };

  const run = (revoke: boolean) => {
    if (busy || !writable) return;
    const result = revoke
      ? revokeDelegationPolicyForm(reason, currentPolicy)
      : normalizeDelegationPolicyForm({ grants, maxCommands, maxApprovals, reason });
    if (!result.ok) {
      // 非法输入在本地失败：不构造请求，也不调用 onRunCommands。
      setError(result.message);
      setNotice(null);
      return;
    }
    const command = delegationPolicyCommand(result.value);
    setError(null);
    setNotice(null);
    setBusy(true);
    void (async () => {
      try {
        await onRunCommands([command]);
        setNotice(
          revoke
            ? '已撤销授权（记录空授权）'
            : `已记录授权：${delegationGrantText(result.value.grants)}`,
        );
        setReason('');
        if (revoke) setGrants([]);
      } catch (caught) {
        setError(inboxErrorText(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <section className="panel plan-delegation">
      <div className="panel-head">
        <h2>授权与监督</h2>
        <span className="muted small">
          授权只来自 delegation.policy_recorded；最新一条即当前策略，空授权表示撤销
        </span>
      </div>

      <div className="delegation-summary">
        <section className="delegation-block">
          <h3>当前授权</h3>
          {currentPolicy === null ? (
            <p className="muted small">
              还没有授权记录。记录后 Agent 的提案才可能在授权范围内被代批。
            </p>
          ) : (
            <>
              <p>
                <Tag tone={ledger.revoked ? 'warn' : 'ok'}>
                  {ledger.revoked ? '已撤销' : '生效中'}
                </Tag>{' '}
                <strong>{delegationGrantText(ledger.grants)}</strong>
              </p>
              <p className="muted small">
                策略 <code>{currentPolicy.policyId}</code> · r{currentPolicy.projectRevision} ·{' '}
                {formatDateTime(currentPolicy.recordedAt)} · {currentPolicy.actorId}
              </p>
              <p className="muted small">原因：{currentPolicy.reason}</p>
            </>
          )}
        </section>

        <section className="delegation-block">
          <h3>预算</h3>
          {ledger.budget === null ? (
            <p className="muted small">（无策略）</p>
          ) : (
            <>
              <p>批准预算：{delegationBudgetText(ledger.budget)}</p>
              <p className="muted small">
                每份提案最多 {ledger.budget.maxCommands} 条命令
                {ledger.budget.active ? '' : '（授权已撤销，预算不再生效）'}
              </p>
            </>
          )}
        </section>
      </div>

      <section className="delegation-block">
        <h3>策略历史</h3>
        {ledger.policyHistory.length === 0 ? (
          <p className="muted small">还没有策略历史。</p>
        ) : (
          <ul className="delegation-history">
            {ledger.policyHistory.map((entry) => (
              <li key={entry.eventId} className={entry.current ? 'is-current' : undefined}>
                <div className="delegation-history-head">
                  <Tag tone={entry.revoked ? 'warn' : 'muted'}>
                    {entry.revoked ? '撤销' : '授权'}
                  </Tag>
                  {entry.current ? <Tag tone="ok">当前</Tag> : null}
                  <code>{entry.policyId}</code>
                  <span className="muted small">
                    r{entry.projectRevision} · {formatDateTime(entry.recordedAt)} ·{' '}
                    {entry.actorId}
                  </span>
                </div>
                <p>
                  {delegationGrantText(entry.grants)} · 每份提案最多 {entry.maxCommands} 条命令
                  · 累计 {entry.maxApprovals} 次批准
                </p>
                <p className="muted small">原因：{entry.reason}</p>
              </li>
            ))}
          </ul>
        )}
        {ledger.policyHistoryTruncated ? (
          <p className="muted small">
            … 另有 {ledger.policyHistoryTotal - ledger.policyHistory.length} 条未显示（截断）
          </p>
        ) : null}
      </section>

      <section className="delegation-block">
        <h3>代批历史</h3>
        {ledger.approvals.length === 0 ? (
          <p className="muted small">还没有代批记录。</p>
        ) : (
          <ul className="delegation-history">
            {ledger.approvals.map((entry) => (
              <li key={`${entry.proposalId}-${entry.approvalEventId}`}>
                <div className="delegation-history-head">
                  <Tag tone="accent">代批</Tag>
                  <code>{entry.proposalId}</code>
                  <span className="muted small">
                    {PROPOSAL_STATUS_LABEL[entry.status]} · 批准 r{entry.approvalRevision} ·
                    应用 {entry.appliedRevision === null ? '未应用' : `r${entry.appliedRevision}`}
                  </span>
                </div>
                <p className="muted small">
                  来源策略 <code>{entry.policyId}</code>（{delegationGrantText(entry.grantCodes)}）
                  · 命令 {entry.commandCount}：{entry.commandSummary || '（无）'}
                </p>
              </li>
            ))}
          </ul>
        )}
        {ledger.approvalsTruncated ? (
          <p className="muted small">
            … 另有 {ledger.approvalsTotal - ledger.approvals.length} 次未显示（截断）
          </p>
        ) : null}
      </section>

      <form
        className="delegation-form"
        onSubmit={(event) => {
          event.preventDefault();
          run(false);
        }}
      >
        <fieldset className="delegation-grants" disabled={busy || !writable}>
          <legend>授权码（0–3 条；全不选并用「撤销授权」记录空授权）</legend>
          {DELEGATION_GRANT_CODES.map((code) => (
            <label key={code} className="delegation-grant">
              <input
                type="checkbox"
                checked={grants.includes(code)}
                onChange={() => toggleGrant(code)}
              />
              <span>
                <strong>{delegationGrantLabel(code)}</strong> <code>{code}</code>
              </span>
              <span className="muted small">覆盖：{delegationGrantTypeText(code)}</span>
            </label>
          ))}
        </fieldset>

        <div className="delegation-budget-row">
          <label className="field">
            <span>
              每份提案最多命令数（{DELEGATION_MAX_COMMANDS_MIN}–{DELEGATION_MAX_COMMANDS_LIMIT}）
            </span>
            <input
              type="number"
              min={DELEGATION_MAX_COMMANDS_MIN}
              max={DELEGATION_MAX_COMMANDS_LIMIT}
              value={maxCommands}
              onChange={(event) => {
                setMaxCommands(event.target.value);
                setNotice(null);
              }}
              disabled={busy || !writable}
            />
          </label>
          <label className="field">
            <span>
              累计最多批准次数（{DELEGATION_MAX_APPROVALS_MIN}–{DELEGATION_MAX_APPROVALS_LIMIT}）
            </span>
            <input
              type="number"
              min={DELEGATION_MAX_APPROVALS_MIN}
              max={DELEGATION_MAX_APPROVALS_LIMIT}
              value={maxApprovals}
              onChange={(event) => {
                setMaxApprovals(event.target.value);
                setNotice(null);
              }}
              disabled={busy || !writable}
            />
          </label>
        </div>

        <label className="field">
          <span>原因（必填，1–2000 字）</span>
          <input
            type="text"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setNotice(null);
            }}
            placeholder="为什么授权 / 撤销；会随策略事件保存"
            disabled={busy || !writable}
          />
        </label>

        {error ? <p className="notice notice-warn">{error}</p> : null}
        {notice ? <p className="notice notice-ok">{notice}</p> : null}
        {writable ? null : (
          <p className="muted small">只读成员可以查看授权与历史，但不能记录或撤销。</p>
        )}

        <div className="delegation-actions">
          <button type="submit" className="primary" disabled={busy || !writable}>
            {busy ? '提交中…' : '记录授权'}
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => run(true)}
            disabled={busy || !writable}
          >
            撤销授权
          </button>
        </div>
      </form>

      <section className="delegation-block">
        <h3>影响预览（只读）</h3>
        {preview === null ? (
          <p className="muted small">填写合法的授权码与预算后显示：不落库、不改提案。</p>
        ) : proposals.length === 0 ? (
          <p className="muted small">还没有提案可预览。</p>
        ) : (
          <>
            <p>{preview.summary}</p>
            <p className="muted small">
              重放预算：已用 {preview.budget.used}/{preview.budget.max} · 剩余{' '}
              {preview.budget.remaining}
              {preview.budget.exhausted ? '（已用尽）' : ''}
            </p>
            {preview.matches.length === 0 ? (
              <p className="muted small">没有提案会被代批。</p>
            ) : (
              <ul className="delegation-history">
                {preview.matches.map((match) => (
                  <li key={match.proposalId}>
                    <div className="delegation-history-head">
                      <code>{match.proposalId}</code>
                      <span className="muted small">
                        变更集 {match.planId} · 命令 {match.commandCount} ·{' '}
                        {PROPOSAL_STATUS_LABEL[match.status]}
                      </span>
                    </div>
                    <p className="muted small">
                      {delegationGrantText(match.grantCodes)} · 代批后剩余预算{' '}
                      {match.remainingAfter}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {preview.matchesTruncated ? (
              <p className="muted small">
                … 另有 {preview.matched - preview.matches.length} 份未显示（截断；全量{' '}
                {preview.matched} 份）
              </p>
            ) : null}
          </>
        )}
      </section>
    </section>
  );
}

export function PlanReviewPage({ workspace, me, onReload, onRunCommands, selectedNodeId }: PageProps) {
  const state = workspace.service.state;
  const projectId = state.project.id;
  const currentRevision = state.project.revision;
  const selectedVersion = selectedNodeId ? state.versions[selectedNodeId] : undefined;
  const writable = canWrite(me.role);

  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<PlanParseError | null>(null);
  const [serverFailure, setServerFailure] = useState<PlanFailureView | null>(null);
  const [preview, setPreview] = useState<{
    result: CommandBatchResult;
    expectedRevision: number;
    commands: Command[];
  } | null>(null);
  const [applyResult, setApplyResult] = useState<CommandBatchResult | null>(null);
  const [busy, setBusy] = useState<'preview' | 'apply' | 'refresh' | 'propose' | null>(null);
  const [proposalReason, setProposalReason] = useState('');
  const [proposalNotice, setProposalNotice] = useState<ProposalNotice | null>(null);
  const [intent, setIntent] = useState('');
  const [intentFindings, setIntentFindings] = useState<PlanCheckFinding[]>([]);
  const [versionQa, setVersionQa] = useState<VersionQa[]>([]);
  const proposals: ProposalRecord[] = useMemo(() => projectProposals(state), [state]);

  useEffect(() => {
    let cancelled = false;
    void api
      .listVersionQa(projectId)
      .then((rows) => {
        if (!cancelled) setVersionQa(rows);
      })
      .catch(() => {
        // 读取失败只影响「未确认问题」分节，不阻断意图匹配本身。
        if (!cancelled) setVersionQa([]);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const intake = useMemo(
    () =>
      buildIntakeContext(state, intent, {
        generatedAt: state.project.updatedAt,
        versionQa,
      }),
    [state, intent, versionQa],
  );
  const intakeGroups = useMemo(() => groupIntakeEntities(intake), [intake]);

  const resetOutcome = () => {
    setParseError(null);
    setServerFailure(null);
    setPreview(null);
    setApplyResult(null);
    setProposalNotice(null);
    setIntentFindings([]);
  };

  const onTextChange = (value: string) => {
    setText(value);
    resetOutcome();
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const content = await file.text();
      setFileName(file.name);
      onTextChange(content);
    } catch (caught) {
      setFileName(file.name);
      resetOutcome();
      setParseError({
        kind: 'json',
        message: `读取文件失败：${caught instanceof Error ? caught.message : String(caught)}`,
      });
    }
  };

  const handlePreview = () => {
    if (busy) return;
    const parsed = parsePlanText(text);
    if (!parsed.ok) {
      setPreview(null);
      setApplyResult(null);
      setServerFailure(null);
      setParseError(parsed.error);
      return;
    }
    setParseError(null);
    setApplyResult(null);
    setServerFailure(null);
    setBusy('preview');
    const expectedRevision = parsed.plan.expectedRevision ?? currentRevision;
    void (async () => {
      try {
        const result = await api.commandBatch(projectId, {
          commands: parsed.plan.commands,
          expectedRevision,
          dryRun: true,
        });
        setPreview({ result, expectedRevision, commands: parsed.plan.commands });
        // 意图审查是本地只读提示：与服务端预览使用同一批命令，不改变命令合法性。
        // 它失败不应掩盖已经成功的服务端预览，因此这里只清空提示。
        if (intent.trim().length > 0) {
          try {
            setIntentFindings(
              checkPlan(
                state,
                parsed.plan.commands,
                createSystemContext({ actor: { id: me.id, type: 'user' } }),
                { expectedRevision, intent: intake },
              ),
            );
          } catch {
            setIntentFindings([]);
          }
        } else {
          setIntentFindings([]);
        }
      } catch (caught) {
        setPreview(null);
        setServerFailure(describePlanFailure(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  const handleApply = () => {
    if (busy || !preview || !writable) return;
    setBusy('apply');
    setServerFailure(null);
    void (async () => {
      try {
        const result = await api.commandBatch(projectId, {
          commands: preview.commands,
          // 用预览时的基线，而不是最新 revision：预览后有人写入就必须 409。
          expectedRevision: preview.expectedRevision,
          dryRun: false,
        });
        setApplyResult(result);
        setPreview(null);
        try {
          await onReload();
        } catch (caught) {
          setServerFailure(describePlanFailure(caught));
        }
      } catch (caught) {
        const failure = describePlanFailure(caught);
        setServerFailure(failure);
        // 冲突或失败后旧预览都不可再信；强制重新预览，避免重复点击。
        setPreview(null);
      } finally {
        setBusy(null);
      }
    })();
  };

  const handlePropose = () => {
    if (busy || !writable) return;
    const parsed = parsePlanText(text);
    if (!parsed.ok) {
      setParseError(parsed.error);
      return;
    }
    if (parsed.plan.commands.length > PROPOSAL_COMMAND_LIMIT) {
      setParseError({
        kind: 'command',
        message: `提案最多 ${PROPOSAL_COMMAND_LIMIT} 条命令：当前 ${parsed.plan.commands.length} 条`,
      });
      return;
    }
    const reason = proposalReason.trim() || parsed.plan.reason?.trim() || '';
    if (!reason) {
      setParseError({ kind: 'shape', message: '存为提案必须填写原因' });
      return;
    }

    setParseError(null);
    setServerFailure(null);
    setProposalNotice(null);
    setBusy('propose');
    void (async () => {
      try {
        const proposalId = `proposal:${crypto.randomUUID()}`;
        const draft = buildProposalDraft({
          state,
          commands: parsed.plan.commands,
          proposalId,
          planId: parsed.plan.planId?.trim() || proposalId,
          baselineRevision: parsed.plan.expectedRevision ?? currentRevision,
          reason,
          actorId: me.id,
          intentText: intent,
          ...(intent.trim().length > 0 ? { intent: intake } : {}),
        });
        if (!draft.ok) {
          const first = draft.findings.find((finding) => finding.severity === 'blocking');
          setServerFailure({
            title: '提案检查未通过',
            message: first ? `${draft.message}；首个问题：${first.message}` : draft.message,
            commandIndex: first?.commandIndex ?? null,
            commandType: null,
            conflict: false,
          });
          return;
        }
        const command = proposalRecordCommand(draft.draft);
        const result = await api.commandBatch(projectId, {
          commands: [command],
          expectedRevision: currentRevision,
        });
        setProposalNotice({
          text: `已存为提案 ${draft.draft.proposalId}：revision ${result.startRevision} → ${result.revision}`,
          intent: draft.draft.intent ?? null,
        });
        setProposalReason('');
        setPreview(null);
        setApplyResult(null);
        await onReload();
      } catch (caught) {
        setServerFailure(describePlanFailure(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  const handleRefresh = () => {
    if (busy) return;
    setBusy('refresh');
    void (async () => {
      try {
        await onReload();
        setServerFailure(null);
      } catch (caught) {
        setServerFailure(describePlanFailure(caught));
      } finally {
        setBusy(null);
      }
    })();
  };

  return (
    <>
      <PageHeader
        page="planReview"
        query=""
        onQuery={() => undefined}
        searchable={false}
        actions={
          <span className="plan-revision" title="当前项目修订号">
            revision <strong>{currentRevision}</strong>
          </span>
        }
      />
      <div className="page-body plan-review">
        <section className="panel plan-input">
          <div className="panel-head">
            <h2>新意图</h2>
            <span className="muted small">
              只读上下文：命中事项 / 系统 / 版本 / 目标 / 风险，不写入、不产生事件
            </span>
          </div>
          <label className="field">
            <span>意图文本</span>
            <input
              type="text"
              value={intent}
              onChange={(event) => {
                setIntent(event.target.value);
                // 意图变了，上一次预览的意图审查就不再可信。
                setIntentFindings([]);
              }}
              placeholder="例如：下一版补齐登录与权限"
            />
          </label>
          {intent.trim().length === 0 ? (
            <p className="muted small">输入意图后显示命中的实体与版本上下文。</p>
          ) : (
            <div className="plan-diff">
              {intake.matched ? (
                intakeGroups.map((group) => (
                  <section key={group.kind} className="plan-diff-group">
                    <header className="plan-diff-group-head">
                      <h3>{group.label}</h3>
                      <span className="muted small">{group.entries.length} 个</span>
                    </header>
                    <ul className="plan-diff-list">
                      {group.entries.map((entry) => (
                        <li key={`${entry.kind}-${entry.id}`} className="plan-diff-entry">
                          <div className="plan-diff-entry-body">
                            <div className="plan-diff-entry-title">
                              <strong>{entry.name}</strong>
                              <code>{entry.id}</code>
                            </div>
                            <p className="muted small">
                              命中：{entry.matchedTerms.join('、')}（来源{' '}
                              {entry.matchedBy.join(' / ')}）
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))
              ) : (
                <p className="notice notice-warn">
                  未匹配任何实体：只做名称 / 词元 / 标签匹配，不推断语义。
                </p>
              )}
              {intake.version === null ? (
                <p className="muted small">
                  版本上下文未确定：未命中版本或命中多个版本，不做猜测。
                </p>
              ) : (
                <section className="plan-diff-group">
                  <header className="plan-diff-group-head">
                    <h3>版本上下文：{intake.version.versionName}</h3>
                    <code>{intake.version.versionId}</code>
                  </header>
                  <p className="muted small">
                    版本预期：{intake.version.expectation ?? '（未设置）'}
                  </p>

                  <h4>版本目标（{intake.version.goals.length}）</h4>
                  {intake.version.goals.length === 0 ? (
                    <p className="muted small">（无）</p>
                  ) : (
                    <ul className="plan-diff-list">
                      {intake.version.goals.map((goal) => (
                        <li key={goal.id}>
                          <strong>{goal.name}</strong> <code>{goal.id}</code>{' '}
                          <span className="muted small">状态={goal.status}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <h4>开放风险（{intake.version.openRisks.length}）</h4>
                  {intake.version.openRisks.length === 0 ? (
                    <p className="muted small">（无）</p>
                  ) : (
                    <ul className="plan-diff-list">
                      {intake.version.openRisks.map((risk) => (
                        <li key={risk.id}>
                          <strong>{risk.name}</strong> <code>{risk.id}</code>{' '}
                          <span className="muted small">
                            严重度={risk.severity ?? '未知'} 应对=
                            {risk.mitigation ?? '（未设置）'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  <h4>未确认问题（{intake.version.unconfirmedQa.length}）</h4>
                  {intake.version.unconfirmedQa.length === 0 ? (
                    <p className="muted small">（无）</p>
                  ) : (
                    <ul className="plan-diff-list">
                      {intake.version.unconfirmedQa.map((qa) => (
                        <li key={qa.id}>
                          <strong>{qa.question}</strong>{' '}
                          <span className="muted small">
                            {qa.relatedRef.length === 0 ? '' : `关联：${qa.relatedRef}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </div>
          )}
        </section>

        {!writable ? (
          <p className="notice notice-warn">只读成员可以查看，但不能预览或应用变更集。</p>
        ) : null}
        {selectedVersion ? (
          <p className="muted small">
            从版本进入：<strong>{selectedVersion.name}</strong>（{selectedVersion.id}）。计划仍作用于整个项目。
          </p>
        ) : null}

        <section className="panel plan-input">
          <div className="panel-head">
            <h2>粘贴或上传计划</h2>
            <span className="muted small">
              支持 <code>{'{ "commands": [...] }'}</code> 或裸命令数组，1–50 条
            </span>
          </div>
          <label className="field">
            <span>计划文本</span>
            <textarea
              className="plan-textarea"
              value={text}
              onChange={(event) => onTextChange(event.target.value)}
              placeholder={'{\n  "commands": [\n    { "type": "change_status", "nodeId": "...", "to": "in_progress" }\n  ]\n}'}
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>提案原因（存为提案时必填）</span>
            <input
              type="text"
              value={proposalReason}
              onChange={(event) => {
                setProposalReason(event.target.value);
                setProposalNotice(null);
              }}
              placeholder="为什么提出这份计划；计划文件里的 reason 也可作为默认值"
            />
          </label>
          <div className="plan-input-row">
            <label className="plan-file">
              上传文件
              <input
                type="file"
                accept=".json,application/json,.txt,text/plain"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  void onFile(file);
                  event.target.value = '';
                }}
              />
            </label>
            {fileName ? <span className="muted small">已读取：{fileName}</span> : null}
            <span className="plan-input-spacer" />
            <button type="button" className="ghost" onClick={() => onTextChange('')} disabled={busy !== null}>
              清空
            </button>
            <button
              type="button"
              className="ghost"
              onClick={handlePreview}
              disabled={busy !== null || !writable}
            >
              {busy === 'preview' ? '预览中…' : '预览'}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={handlePropose}
              disabled={busy !== null || !writable}
            >
              {busy === 'propose' ? '记录中…' : '存为提案'}
            </button>
            <button
              type="button"
              className="primary"
              onClick={handleApply}
              disabled={busy !== null || !preview || !writable}
            >
              {busy === 'apply' ? '应用中…' : '应用'}
            </button>
          </div>
          <p className="field-hint">
            计划全文只留在当前页面内存，不写入 localStorage；刷新或离开页面即丢失。
          </p>
        </section>

        {parseError ? <p className="notice notice-warn">{parseError.message}</p> : null}
        {proposalNotice ? (
          <p className="notice notice-ok">
            {proposalNotice.text}
            {proposalNotice.intent === null ? null : (
              <>
                {' '}· 意图：
                <span title={proposalNotice.intent}>
                  {intentSummary(proposalNotice.intent)}
                </span>
              </>
            )}
          </p>
        ) : null}

        {serverFailure ? (
          <div className="notice notice-warn plan-failure">
            <div>
              <strong>{serverFailure.title}</strong>
              <p>{serverFailure.message}</p>
            </div>
            {serverFailure.conflict ? (
              <button type="button" className="ghost" onClick={handleRefresh} disabled={busy !== null}>
                {busy === 'refresh' ? '刷新中…' : '刷新项目状态'}
              </button>
            ) : null}
          </div>
        ) : null}

        <section className="panel plan-proposals">
          <div className="panel-head">
            <h2>待批提案</h2>
            <span className="muted small">{proposals.length} 条 · 最新在前</span>
          </div>
          {proposals.length === 0 ? (
            <p className="muted small">还没有提案。粘贴或上传计划后点击「存为提案」。</p>
          ) : (
            <ul className="plan-proposal-list">
              {proposals.map((proposal) => {
                const badge = proposalDelegationBadge(state, proposal);
                return (
                  <li key={proposal.proposalId} className="plan-proposal-item">
                    {badge ? (
                      <p className="plan-proposal-delegation">
                        <Tag
                          tone={badge.kind === 'delegated' ? 'accent' : 'muted'}
                          title={badge.title}
                        >
                          {badge.label}
                        </Tag>
                        <span className="muted small">
                          策略 <code>{badge.policyId}</code> · {badge.grantText}
                        </span>
                      </p>
                    ) : null}
                    <ProposalDetail proposal={proposal} currentRevision={currentRevision} />
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <DelegationPanel
          state={state}
          proposals={proposals}
          writable={writable}
          onRunCommands={onRunCommands}
        />

        {applyResult ? (
          <section className="panel plan-result">
            <div className="panel-head">
              <h2>应用结果</h2>
              <span className="plan-badge is-applied">已落库</span>
            </div>
            <p className="notice notice-ok">{summarizeBatch(applyResult)}</p>
            <p className="muted small">
              revision 已从 {applyResult.startRevision} 变为 {applyResult.revision}，概览与侧边栏应显示新值；
              若没有变化，请手动刷新。
            </p>
            <StepList result={applyResult} />
            <DiffPanel diff={applyResult.diff} />
          </section>
        ) : null}

        {preview ? (
          <section className="panel plan-preview">
            <div className="panel-head">
              <h2>服务端预览</h2>
              <span className="plan-badge">未落库</span>
            </div>
            <p className="plan-preview-summary">{summarizeBatch(preview.result)}</p>
            <p className="muted small">
              应用时将带 expectedRevision = {preview.expectedRevision}；预览后若项目被其它端修改，
              服务端会返回 409，而不会静默重试。
            </p>
            {intent.trim().length > 0 ? <IntentFindings findings={intentFindings} /> : null}
            <StepList result={preview.result} />
            <DiffPanel diff={preview.result.diff} />
          </section>
        ) : null}
      </div>
    </>
  );
}
