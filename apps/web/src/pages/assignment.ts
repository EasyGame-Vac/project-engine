import {
  DomainError,
  buildWorkAssignment,
  compileWorkSubmission,
  parseWorkSubmission,
  type CommandContext,
  type CompileWorkSubmissionResult,
  type ProjectState,
  type SubmissionOperationType,
  type WorkAssignment,
  type WorkSubmission,
  type WorkSubmissionOperation,
} from '@project-engine/core';

/**
 * 作业单面板的纯展示与文本解析辅助。
 *
 * 边界：
 * - 生成、结构校验与提案预演直接调用 core 的 buildWorkAssignment /
 *   parseWorkSubmission / compileWorkSubmission，与 CLI `rdhub work assign` /
 *   `work submit` 同源；
 * - 只做 JSON 文本解析、摘要、命令预览与文案，不复制领域规则；
 * - 不读写 state、不执行命令：页面负责输入与提交，批准 / 应用仍走既有提案路径。
 */

// ---------------------------------------------------------------------------
// 生成、复制与摘要
// ---------------------------------------------------------------------------

/** 对同一事项生成作业单：直接调用 core，generatedAt 注入项目更新时间以保持稳定。 */
export function buildItemAssignment(state: ProjectState, itemId: string): WorkAssignment {
  return buildWorkAssignment(state, itemId, { generatedAt: state.project.updatedAt });
}

/** 复制用：完整 assignment/v1 JSON（与 CLI `--json` 同形）。 */
export function assignmentJsonText(assignment: WorkAssignment): string {
  return JSON.stringify(assignment, null, 2);
}

/** 复制用：可直接改写成 result.json 的提交模板（operations 为空，需自行填写）。 */
export function assignmentTemplateText(assignment: WorkAssignment): string {
  return JSON.stringify(assignment.submission.template, null, 2);
}

/** 作业单与当前 revision 不一致时的明确提示；一致返回 null。 */
export function assignmentStaleText(
  assignment: WorkAssignment,
  currentRevision: number,
): string | null {
  if (assignment.revision === currentRevision) return null;
  return `作业单 revision ${assignment.revision} 已过期：当前 revision ${currentRevision}，请重新生成作业单后再预演。`;
}

function sectionText(section: {
  entries: readonly unknown[];
  total: number;
  truncated: boolean;
}): string {
  return `${section.entries.length}/${section.total}${section.truncated ? '（已截断）' : ''}`;
}

function progressText(value: number | null): string {
  return value === null ? '未估算' : `${Math.round(value * 100)}%`;
}

/** 作业单摘要：只搬运 assignment/v1 字段，不判定验收或裁决。 */
export function assignmentSummaryLines(assignment: WorkAssignment): string[] {
  const { target, brief, work, verification, capture, submission } = assignment;
  return [
    `事项：${target.name}（${target.id}） · 类型 ${target.type} · 状态 ${target.status} · 进度 ${progressText(target.progress)} · 版本 ${target.versionId ?? '（无）'}`,
    `revision ${assignment.revision} · 生成于 ${assignment.generatedAt} · 项目 ${assignment.projectId}`,
    `验收：${brief.acceptance.accepted ? '已满足' : '未满足'} · 条件 ${sectionText(brief.criteria)} · 缺口 ${sectionText(brief.gaps)} · 依赖 ${brief.dependencies.blocked ? '阻塞' : '不阻塞'}`,
    `工作裁决：${work.verdict}（${work.verdictReason}） · 可完成 ${work.readyToComplete ? '是' : '否'} · 阻塞原因 ${sectionText(work.blockingReasons)} · 检查 ${sectionText(work.checks)} · 未决问题 ${sectionText(work.openQuestions)}`,
    `验证条件 ${sectionText(verification.criteria)} · 提示 ${sectionText(verification.hints)} · 事实 ${sectionText(verification.facts)} · 收工提示 ${sectionText(capture.hints)} · 问询 ${sectionText(capture.inquiries)}`,
    `提交槽位：${submission.operations.map((entry) => `${entry.type}→${entry.command}`).join(' / ')}`,
    `上限：操作 ${submission.limits.operations} · 文本 ${submission.limits.text} · 证据 ${submission.limits.evidence} · 提案 reason ${submission.limits.proposalReason} · intent ${submission.limits.intent}`,
  ];
}

// ---------------------------------------------------------------------------
// 结果文本：JSON 解析与本地校验
// ---------------------------------------------------------------------------

export type SubmissionTextResult =
  | { ok: true; submission: WorkSubmission }
  | { ok: false; kind: 'empty' | 'json' | 'invalid'; message: string };

/**
 * 结果文本框 → submission/v1。
 *
 * 只做 JSON 语法解析与 core 的 parseWorkSubmission 结构校验；
 * 事项 / 条件 / 证据归属与提案门禁由 compileWorkSubmission 在预演时校验。
 */
export function parseSubmissionText(text: string): SubmissionTextResult {
  if (text.trim().length === 0) {
    return {
      ok: false,
      kind: 'empty',
      message: '先粘贴 submission/v1 JSON（可复制作业单里的结果模板再填写 operations）。',
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (caught) {
    return {
      ok: false,
      kind: 'json',
      message: `JSON 解析失败：${caught instanceof Error ? caught.message : String(caught)}`,
    };
  }
  try {
    return { ok: true, submission: parseWorkSubmission(value) };
  } catch (caught) {
    return { ok: false, kind: 'invalid', message: assignmentErrorText(caught) };
  }
}

export const SUBMISSION_TEXT_PREVIEW_LIMIT = 120;

/** 结果输入的单行预览：压缩空白后截断；空文本给显式占位。 */
export function submissionTextPreview(
  text: string,
  limit = SUBMISSION_TEXT_PREVIEW_LIMIT,
): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length === 0) return '（未粘贴结果）';
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
}

/** 服务端 / 本地错误统一文案：保留错误码与细节，失败不伪装成功。 */
export function assignmentErrorText(caught: unknown): string {
  if (caught instanceof DomainError) {
    const details = Object.keys(caught.details);
    return details.length === 0
      ? `${caught.code}：${caught.message}`
      : `${caught.code}：${caught.message}（${details.join(' / ')}）`;
  }
  return caught instanceof Error ? caught.message : String(caught);
}

// ---------------------------------------------------------------------------
// 提案预演
// ---------------------------------------------------------------------------

/** 预演结果 + 当时的 revision，页面据此判断是否还能成案。 */
export interface SubmissionPreview {
  /** 预演时的项目 revision。 */
  revision: number;
  /** 预演所依据的作业单 revision。 */
  assignmentRevision: number;
  result: CompileWorkSubmissionResult;
}

/** 提案 id 只需在项目内唯一；随机片段避免同一毫秒内重复。 */
export function newSubmissionProposalId(): string {
  return `proposal:web-assignment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 预演结果：直接调用 core 的 compileWorkSubmission。
 *
 * 只构建提案命令，不写库；基线、槽位、引用与领域规则全部由 core 校验。
 */
export function previewItemSubmission(
  state: ProjectState,
  assignment: WorkAssignment,
  submission: WorkSubmission,
  proposalId: string,
  context: CommandContext,
): SubmissionPreview {
  return {
    revision: state.project.revision,
    assignmentRevision: assignment.revision,
    result: compileWorkSubmission(
      state,
      { submission, item: assignment.target.id, proposalId, assignment },
      context,
    ),
  };
}

// ---------------------------------------------------------------------------
// 预演结果展示
// ---------------------------------------------------------------------------

export const SUBMISSION_COMMAND_PREVIEW_LIMIT = 12;

const OPERATION_LABEL: Record<SubmissionOperationType, string> = {
  set_progress: '设置进度',
  add_progress_record: '推进记录',
  submit_evidence: '提交证据',
  record_check: '记录检查',
  record_verification: '记录验证',
};

function briefText(text: string, limit = 80): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
}

/** 单条提交操作的单行说明；检查只是 Agent 提供的事实，不是服务端执行证明。 */
export function submissionOperationLine(
  operation: WorkSubmissionOperation,
  index: number,
): string {
  const prefix = `[${index + 1}] ${OPERATION_LABEL[operation.type]}`;
  switch (operation.type) {
    case 'set_progress':
      return `${prefix} · ${
        operation.value === null ? '清除人工进度' : `${Math.round(operation.value * 100)}%`
      }${operation.reason === undefined ? '' : ` · ${briefText(operation.reason)}`}`;
    case 'add_progress_record':
      return `${prefix} · ${
        operation.kind === 'exploration' ? '探索性' : '实现性'
      } · ${briefText(operation.content)}`;
    case 'submit_evidence':
      return `${prefix} · ${operation.uri}${
        operation.criterionIds === undefined
          ? ''
          : ` · 条件 ${operation.criterionIds.join('、')}`
      }`;
    case 'record_check':
      return `${prefix} · 条件 ${operation.criterionId} · ${briefText(operation.command)} → 退出码 ${operation.exitCode}${
        operation.timedOut === true ? '（超时）' : ''
      } · 检查事实由 Agent 提供`;
    case 'record_verification':
      return `${prefix} · 条件 ${operation.criterionId} · ${operation.method}/${operation.outcome} · ${briefText(operation.attempt)}`;
  }
}

export interface SubmissionPreviewView {
  ok: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  commandCount: number;
  diffText: string | null;
  operationLines: string[];
  commandLines: string[];
  commandLinesTruncatedText: string | null;
  findings: Array<{
    code: string;
    severity: 'blocking' | 'warning';
    commandIndex: number | null;
    message: string;
  }>;
}

/** 预演结果 → 页面视图；字段全部来自 core 返回值，不重新判定。 */
export function submissionPreviewView(
  result: CompileWorkSubmissionResult,
  limit = SUBMISSION_COMMAND_PREVIEW_LIMIT,
): SubmissionPreviewView {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`命令预览上限必须是正整数：${String(limit)}`);
  }
  const kept = result.commands.slice(0, limit);
  return {
    ok: result.ok,
    proposalId: result.proposalId,
    planId: result.planId,
    baselineRevision: result.baselineRevision,
    blocking: result.blocking,
    warning: result.warning,
    commandCount: result.commands.length,
    diffText: result.ok
      ? `+${result.diff.added} ~${result.diff.updated} -${result.diff.removed}`
      : null,
    operationLines: result.submission.operations.map(submissionOperationLine),
    commandLines: kept.map(
      (command, index) => `[${index + 1}] ${command.type}`,
    ),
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
