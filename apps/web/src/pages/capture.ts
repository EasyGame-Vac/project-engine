import {
  CAPTURE_HINT_CODES,
  CAPTURE_SECTIONS,
  CAPTURE_SECTION_COMMANDS,
  type BriefContextRecord,
  type BuildCaptureProposalResult,
  type CaptureContext,
  type CaptureContextHint,
  type CaptureHintCode,
  type CaptureList,
  type CaptureSection,
  type CaptureTurn,
  type CaptureWindow,
  type ChangeRecord,
  type Command,
} from '@project-engine/core';
import { changeStatsText, shortCommit } from './changes';

/**
 * 收工归档分节的纯展示函数。
 *
 * 边界：
 * - 只做摘要、分组、文案与截断；
 * - 窗口 / 改动 / 回合 / 记录 / 记忆 / 问询与提案预演全部来自 core 的
 *   capture-context/v1 与 buildCaptureProposalCommand，这里不重算任何规则；
 * - 不读写 state、不构造命令：页面负责输入与提交。
 */

// ---------------------------------------------------------------------------
// 分节文案与空态
// ---------------------------------------------------------------------------

export const CAPTURE_SECTION_LABEL: Record<CaptureSection, string> = {
  progress: '进度',
  record: '推进记录',
  changes: '改动',
  conclusions: '结论',
  inquiries: '问询',
};

export const CAPTURE_CHANGE_EMPTY_TEXT = '窗口内没有改动。';
export const CAPTURE_TURN_EMPTY_TEXT = '窗口内没有回合。';
export const CAPTURE_RECORD_EMPTY_TEXT = '没有最近推进记录。';
export const CAPTURE_MEMORY_EMPTY_TEXT = '没有有效记忆。';
export const CAPTURE_INQUIRY_EMPTY_TEXT = '没有未回答问询。';
export const CAPTURE_WINDOW_EMPTY_TEXT = '窗口内没有改动，也没有回合。';

// ---------------------------------------------------------------------------
// since 输入
// ---------------------------------------------------------------------------

export type CaptureSinceResult =
  | { ok: true; value: number | null }
  | { ok: false; message: string };

/**
 * since 输入框 → 可选 revision。
 *
 * 只做语法解析（空 = 从项目开始，非负安全整数）；范围是否落在
 * 0~当前 revision 由 core 的 buildWorkBrief / buildCaptureContext 校验。
 */
export function parseCaptureSince(text: string): CaptureSinceResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, message: `since 必须是非负整数：${trimmed}` };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    return { ok: false, message: `since 过大：${trimmed}` };
  }
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// 窗口摘要
// ---------------------------------------------------------------------------

export interface CaptureListSummary {
  total: number;
  shown: number;
  truncated: boolean;
  empty: boolean;
  /** 空态文案；非空时仍是固定文案，由页面决定是否显示。 */
  emptyText: string;
  /** 截断提示；没有截断为 null。 */
  truncatedText: string | null;
}

/** 只搬运 core 的 CaptureList 计数并生成文案，不自行过滤或排序。 */
export function captureListSummary<T>(
  list: CaptureList<T>,
  emptyText: string,
): CaptureListSummary {
  const shown = list.entries.length;
  const truncated = list.truncated || list.total > shown;
  return {
    total: list.total,
    shown,
    truncated,
    empty: list.total === 0,
    emptyText,
    truncatedText: truncated ? `仅显示最近 ${shown} 条，共 ${list.total} 条（已截断）` : null,
  };
}

export interface CaptureWindowSummary {
  sinceRevision: number;
  currentRevision: number;
  sinceLabel: string;
  revisionLabel: string;
  changes: CaptureListSummary;
  turns: CaptureListSummary;
  empty: boolean;
}

/** 窗口摘要：since 文案、当前 revision、改动 / 回合计数与截断全部来自 core 输出。 */
export function captureWindowSummary(window: CaptureWindow): CaptureWindowSummary {
  return {
    sinceRevision: window.sinceRevision,
    currentRevision: window.currentRevision,
    sinceLabel:
      window.sinceRevision === 0
        ? '从项目开始（全部历史）'
        : `自 revision ${window.sinceRevision} 之后`,
    revisionLabel: `revision ${window.sinceRevision} → ${window.currentRevision}`,
    changes: captureListSummary(window.changes, CAPTURE_CHANGE_EMPTY_TEXT),
    turns: captureListSummary(window.turns, CAPTURE_TURN_EMPTY_TEXT),
    empty: window.changes.total === 0 && window.turns.total === 0,
  };
}

export interface CaptureEmptyStates {
  changes: string | null;
  turns: string | null;
  records: string | null;
  memory: string | null;
  inquiries: string | null;
}

/** 各列表显式空态：非空返回 null，由页面显示列表本身。 */
export function captureEmptyStates(context: CaptureContext): CaptureEmptyStates {
  return {
    changes: context.window.changes.total === 0 ? CAPTURE_CHANGE_EMPTY_TEXT : null,
    turns: context.window.turns.total === 0 ? CAPTURE_TURN_EMPTY_TEXT : null,
    records: context.records.length === 0 ? CAPTURE_RECORD_EMPTY_TEXT : null,
    memory: context.memory.total === 0 ? CAPTURE_MEMORY_EMPTY_TEXT : null,
    inquiries: context.inquiries.total === 0 ? CAPTURE_INQUIRY_EMPTY_TEXT : null,
  };
}

// ---------------------------------------------------------------------------
// 启发式提示：按 core 的固定 code 顺序分组
// ---------------------------------------------------------------------------

export const CAPTURE_HINT_LABEL: Record<CaptureHintCode, string> = {
  no_changes_since_baseline: '基线后无改动',
  progress_not_reported: '未上报进度',
  open_inquiry: '未答问询',
  evidence_missing: '缺少证据',
  round_without_capture: '回合未归档',
};

export const CAPTURE_HINT_EMPTY_TEXT = '没有启发式提示。';

export interface CaptureHintGroup {
  code: CaptureHintCode;
  label: string;
  hints: CaptureContextHint[];
  messages: string[];
  refs: string[];
  closeHints: string[];
}

/**
 * 按 core 的提示 code 固定顺序分组。
 *
 * 输入可以是 hints 数组，也可以是上下文本身；只聚合 core 给出的 code /
 * message / refs / closeHint，不重新判断提示是否成立。
 */
export function groupCaptureHints(
  source: readonly CaptureContextHint[] | Pick<CaptureContext, 'hints'>,
): CaptureHintGroup[] {
  const hints = 'hints' in source ? source.hints : source;
  const byCode = new Map<CaptureHintCode, CaptureContextHint[]>();
  for (const hint of hints) {
    const list = byCode.get(hint.code) ?? [];
    list.push(hint);
    byCode.set(hint.code, list);
  }
  return CAPTURE_HINT_CODES.flatMap((code) => {
    const entries = byCode.get(code);
    if (entries === undefined || entries.length === 0) return [];
    return [
      {
        code,
        label: CAPTURE_HINT_LABEL[code],
        hints: entries,
        messages: entries.map((entry) => entry.message),
        refs: [...new Set(entries.flatMap((entry) => entry.refs))],
        closeHints: [...new Set(entries.map((entry) => entry.closeHint))],
      },
    ];
  });
}

export const groupCaptureHintsByCode = groupCaptureHints;

/** 提示行文案：标签、说明、refs 与关闭提示全部来自 core。 */
export function captureHintLines(hints: readonly CaptureContextHint[]): string[] {
  return hints.map((hint) => {
    const refs = hint.refs.length === 0 ? '' : `（${hint.refs.join(', ')}）`;
    return `[启发式] ${CAPTURE_HINT_LABEL[hint.code]}：${hint.message}${refs} · 关闭：${hint.closeHint}`;
  });
}

/** 空态：有提示返回 null，由页面显示分组本身。 */
export function captureHintEmptyText(
  hints: readonly CaptureContextHint[],
): string | null {
  return hints.length === 0 ? CAPTURE_HINT_EMPTY_TEXT : null;
}

// ---------------------------------------------------------------------------
// 条目文案
// ---------------------------------------------------------------------------

/** 单条改动：短 commit + 摘要 + 统计 + revision；字段原样来自 core。 */
export function captureChangeLine(change: ChangeRecord): string {
  const summary = change.summary.length === 0 ? '（未填写摘要）' : change.summary;
  return `${shortCommit(change.commit)} · ${summary} · ${changeStatsText(change.stats)} · revision ${change.recordedRevision}`;
}

export interface CaptureTurnView extends CaptureTurn {
  handoffLabel: string;
  commandTypesText: string;
}

/** 回合展示：只把 core 的 handoff 枚举翻成文案，不重新判断回流状态。 */
export function captureTurnView(turn: CaptureTurn): CaptureTurnView {
  return {
    ...turn,
    handoffLabel: turn.handoff === 'applied' ? '回流已应用' : '回流待处理',
    commandTypesText:
      turn.commandTypes.length === 0 ? '（没有命令）' : turn.commandTypes.join(' / '),
  };
}

export function captureTurnViews(turns: readonly CaptureTurn[]): CaptureTurnView[] {
  return turns.map(captureTurnView);
}

/** 推进记录的补充信息：类型 / 结果 / 认知 / 决策，空字段不占位。 */
export function captureRecordMeta(record: BriefContextRecord): string {
  const parts = [record.kind === 'exploration' ? '探索性推进' : '实现性推进'];
  if (record.outcome.trim().length > 0) parts.push(`结果：${record.outcome}`);
  if (record.cognition.trim().length > 0) parts.push(`认知：${record.cognition}`);
  if (record.decisions.trim().length > 0) parts.push(`决策：${record.decisions}`);
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------
// 草案文本：JSON 解析与展示截断
// ---------------------------------------------------------------------------

export type CaptureDraftTextResult =
  | { ok: true; draft: unknown; length: number }
  | { ok: false; kind: 'empty' | 'json'; message: string; length: number };

/**
 * 草案文本框 → JSON 值。
 *
 * 只做 JSON 语法解析；字段 / 长度 / 引用等规则由 core 的
 * buildCaptureProposalCommand → parseCaptureDraft 校验，这里不复制第二套。
 */
export function parseCaptureDraftText(text: string): CaptureDraftTextResult {
  const length = text.length;
  if (text.trim().length === 0) {
    return { ok: false, kind: 'empty', message: '先粘贴 capture-draft/v1 JSON。', length };
  }
  try {
    return { ok: true, draft: JSON.parse(text), length };
  } catch (caught) {
    return {
      ok: false,
      kind: 'json',
      message: `JSON 解析失败：${caught instanceof Error ? caught.message : String(caught)}`,
      length,
    };
  }
}

export interface CaptureTextTruncation {
  text: string;
  truncated: boolean;
  /** 截断前的长度，便于说明「已截断，原 N 字」。 */
  originalLength: number;
}

/** 纯截断：保留开头，limit 必须是正整数；不静默丢内容，truncated 显式返回。 */
export function truncateCaptureText(text: string, limit: number): CaptureTextTruncation {
  if (typeof text !== 'string') {
    throw new Error(`文本必须是字符串：${typeof text}`);
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`截断上限必须是正整数：${String(limit)}`);
  }
  const originalLength = text.length;
  const truncated = originalLength > limit;
  return {
    text: truncated ? text.slice(0, limit) : text,
    truncated,
    originalLength,
  };
}

/** 草案输入的单行预览：压缩空白后截断；空文本给显式占位。 */
export const CAPTURE_DRAFT_PREVIEW_LIMIT = 120;

export function captureDraftPreviewText(
  text: string,
  limit = CAPTURE_DRAFT_PREVIEW_LIMIT,
): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length === 0) return '（未粘贴草案）';
  const capped = truncateCaptureText(compact, limit);
  return capped.truncated ? `${capped.text}…` : capped.text;
}

// ---------------------------------------------------------------------------
// 分节计数与命令预览
// ---------------------------------------------------------------------------

export interface CaptureSectionCount {
  section: CaptureSection;
  label: string;
  commandType: Command['type'];
  count: number;
}

function sectionOf(commandType: Command['type']): CaptureSection {
  const section = CAPTURE_SECTIONS.find(
    (entry) => CAPTURE_SECTION_COMMANDS[entry] === commandType,
  );
  if (section === undefined) {
    throw new Error(`capture 草案出现白名单外的命令：${commandType}`);
  }
  return section;
}

/** 按 core 的五节顺序计数；未知命令直接失败，不猜归属。 */
export function captureSectionCounts(
  commands: readonly Command[],
): CaptureSectionCount[] {
  const counts = new Map<CaptureSection, number>(
    CAPTURE_SECTIONS.map((section) => [section, 0]),
  );
  for (const command of commands) {
    const section = sectionOf(command.type);
    counts.set(section, (counts.get(section) ?? 0) + 1);
  }
  return CAPTURE_SECTIONS.map((section) => ({
    section,
    label: CAPTURE_SECTION_LABEL[section],
    commandType: CAPTURE_SECTION_COMMANDS[section],
    count: counts.get(section) ?? 0,
  }));
}

export const CAPTURE_COMMAND_PREVIEW_LIMIT = 12;

export interface CaptureCommandPreview {
  lines: string[];
  shown: number;
  total: number;
  truncated: boolean;
  truncatedText: string | null;
}

/** 命令逐条预览：只显示序号、命令类型与所属节，超出上限显式截断。 */
export function captureCommandPreview(
  commands: readonly Command[],
  limit = CAPTURE_COMMAND_PREVIEW_LIMIT,
): CaptureCommandPreview {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`命令预览上限必须是正整数：${String(limit)}`);
  }
  const kept = commands.slice(0, limit);
  return {
    lines: kept.map(
      (command, index) =>
        `[${index + 1}] ${command.type}（${CAPTURE_SECTION_LABEL[sectionOf(command.type)]}）`,
    ),
    shown: kept.length,
    total: commands.length,
    truncated: commands.length > kept.length,
    truncatedText:
      commands.length > kept.length
        ? `仅预览前 ${kept.length} 条，共 ${commands.length} 条（已截断）`
        : null,
  };
}

// ---------------------------------------------------------------------------
// 预演结果
// ---------------------------------------------------------------------------

export interface CaptureProposalView {
  ok: boolean;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  sections: CaptureSectionCount[];
  totalCommands: number;
  commandPreview: CaptureCommandPreview;
  findings: Array<{
    severity: 'blocking' | 'warning';
    code: string;
    message: string;
    commandIndex: number | null;
  }>;
  /** 只有通过时才有差异摘要；未通过为 null。 */
  diffText: string | null;
}

/** 预演结果视图：所有判断字段来自 buildCaptureProposalCommand 的返回值。 */
export function captureProposalView(result: BuildCaptureProposalResult): CaptureProposalView {
  return {
    ok: result.ok,
    proposalId: result.proposalId,
    planId: result.planId,
    baselineRevision: result.baselineRevision,
    blocking: result.blocking,
    warning: result.warning,
    sections: captureSectionCounts(result.commands),
    totalCommands: result.commands.length,
    commandPreview: captureCommandPreview(result.commands),
    findings: result.findings.map((finding) => ({
      severity: finding.severity,
      code: finding.code,
      message: finding.message,
      commandIndex: finding.commandIndex,
    })),
    diffText: result.ok
      ? `+${result.diff.added} ~${result.diff.updated} -${result.diff.removed}`
      : null,
  };
}

/** 领域 / JSON 错误的统一文案：有 code 时带上，不吞原因。 */
export function captureErrorText(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : String(caught);
  const code = (caught as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.length > 0 ? `${code}：${message}` : message;
}
