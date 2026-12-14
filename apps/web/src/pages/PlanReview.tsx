import { useMemo, useState } from 'react';
import type {
  Command,
  PlanDiff,
  PlanDiffCollection,
  PlanDiffEntry,
  PlanDiffGroup,
} from '@project-engine/core';
import { commandBatchRequestSchema } from '@project-engine/schema';
import { PageHeader } from '../components/PageHeader';
import {
  api,
  ApiError,
  type CommandBatchResult,
} from '../lib/api';
import { canWrite, type PageProps } from './shared';

// ---------------------------------------------------------------------------
// 纯函数：解析、分组、错误展示。页面只负责状态与渲染，便于单测。
// ---------------------------------------------------------------------------

export interface ParsedPlan {
  commands: Command[];
  expectedRevision?: number;
  dryRun?: boolean;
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

export function PlanReviewPage({ workspace, me, onReload, selectedNodeId }: PageProps) {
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
  const [busy, setBusy] = useState<'preview' | 'apply' | 'refresh' | null>(null);

  const resetOutcome = () => {
    setParseError(null);
    setServerFailure(null);
    setPreview(null);
    setApplyResult(null);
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
            <StepList result={preview.result} />
            <DiffPanel diff={preview.result.diff} />
          </section>
        ) : null}
      </div>
    </>
  );
}
