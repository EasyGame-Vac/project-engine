import {
  DomainError,
  REALITY_DRIFT_CLOSE_HINTS,
  REALITY_DRIFT_CODES,
  REALITY_DRIFT_MESSAGES,
  REALITY_DRIFT_SEVERITIES,
  REALITY_REASON_MAX_LENGTH,
  normalizeDeclaredPaths,
  type Command,
  type RealityDrift,
  type RealityDriftCode,
  type RealityDriftSeverity,
  type RealityHint,
  type RealityItemEntry,
  type RealityProjection,
} from '@project-engine/core';

/**
 * 工程现实分节的纯函数：标签、固定 code 顺序分组、空态文案与 declare_item_paths 表单。
 *
 * 不重新判定漂移、严重度或覆盖：这些只来自 core 的 buildReality 投影。
 * 所有提示都按启发式展示（heuristic: true），不参与任何门禁。
 */

/** 所有提示统一的启发式文案：不是审查结论，也不改变门禁。 */
export const REALITY_HEURISTIC_TEXT =
  '启发式提示：不是审查结论，不改变 ready / complete / ship。';

/** 每条提示旁的短标签。 */
export const REALITY_HEURISTIC_LABEL = '启发式';

/** 漂移 code 的中文标签；顺序仍由 core 的 REALITY_DRIFT_CODES 决定。 */
export const REALITY_CODE_LABEL: Record<RealityDriftCode, string> = {
  change_outside_paths: '声明外改动',
  completed_with_later_change: '完成后仍有改动',
  evidence_before_change: '证据早于改动',
};

/** 严重度只是注意力排序，不参与门禁。 */
export const REALITY_SEVERITY_LABEL: Record<RealityDriftSeverity, string> = {
  warning: '提醒',
  info: '信息',
};

export const REALITY_SEVERITY_TONE: Record<RealityDriftSeverity, 'warn' | 'neutral'> = {
  warning: 'warn',
  info: 'neutral',
};

/** 没有引用时的显式占位，不留空白。 */
export const REALITY_NO_REFS_TEXT = '（无引用）';

/** 引用清单展示文本：稳定顺序直接沿用 core 投影。 */
export function realityRefsText(refs: readonly string[]): string {
  return refs.length === 0 ? REALITY_NO_REFS_TEXT : refs.join('、');
}

export interface RealityCodeCountView {
  code: RealityDriftCode;
  label: string;
  severity: RealityDriftSeverity;
  severityLabel: string;
  tone: 'warn' | 'neutral';
  message: string;
  closeHint: string;
  count: number;
}

/** 按 core 的固定 code 顺序给出计数；为 0 的 code 也保留。 */
export function realityCodeCounts(projection: RealityProjection): RealityCodeCountView[] {
  return REALITY_DRIFT_CODES.map((code) => {
    const severity = REALITY_DRIFT_SEVERITIES[code];
    return {
      code,
      label: REALITY_CODE_LABEL[code],
      severity,
      severityLabel: REALITY_SEVERITY_LABEL[severity],
      tone: REALITY_SEVERITY_TONE[severity],
      message: REALITY_DRIFT_MESSAGES[code],
      closeHint: REALITY_DRIFT_CLOSE_HINTS[code],
      count: projection.counts.byCode[code],
    };
  });
}

export interface RealityHintView {
  /** 同一 code 每事项最多一条，code + itemId 唯一。 */
  key: string;
  hint: RealityHint;
  codeLabel: string;
  severityLabel: string;
  tone: 'warn' | 'neutral';
  heuristicText: string;
  refsText: string;
}

export interface RealityHintGroupView {
  code: RealityDriftCode;
  label: string;
  severity: RealityDriftSeverity;
  severityLabel: string;
  tone: 'warn' | 'neutral';
  message: string;
  closeHint: string;
  /** 该 code 的提示总数（同一 code 每事项最多一条）。 */
  total: number;
  hints: RealityHintView[];
}

/**
 * 按固定 code 顺序分组；空组保留，页面可只渲染有内容的组。
 * 分组不重排同一 code 内的提示：顺序沿用 core 投影（条目按事项 id）。
 */
export function groupRealityHints(projection: RealityProjection): RealityHintGroupView[] {
  return REALITY_DRIFT_CODES.map((code) => {
    const severity = REALITY_DRIFT_SEVERITIES[code];
    const hints = projection.hints
      .filter((hint) => hint.code === code)
      .map((hint) => ({
        key: `${hint.code}:${hint.itemId}`,
        hint,
        codeLabel: REALITY_CODE_LABEL[hint.code],
        severityLabel: REALITY_SEVERITY_LABEL[hint.severity],
        tone: REALITY_SEVERITY_TONE[hint.severity],
        heuristicText: REALITY_HEURISTIC_TEXT,
        refsText: realityRefsText(hint.refs),
      }));
    return {
      code,
      label: REALITY_CODE_LABEL[code],
      severity,
      severityLabel: REALITY_SEVERITY_LABEL[severity],
      tone: REALITY_SEVERITY_TONE[severity],
      message: REALITY_DRIFT_MESSAGES[code],
      closeHint: REALITY_DRIFT_CLOSE_HINTS[code],
      total: hints.length,
      hints,
    };
  });
}

export interface RealityDriftView {
  code: RealityDriftCode;
  label: string;
  severityLabel: string;
  tone: 'warn' | 'neutral';
  heuristicText: string;
  count: number;
  latestRevision: number | null;
  refsText: string;
  message: string;
  closeHint: string;
}

export function realityDriftView(drift: RealityDrift): RealityDriftView {
  return {
    code: drift.code,
    label: REALITY_CODE_LABEL[drift.code],
    severityLabel: REALITY_SEVERITY_LABEL[drift.severity],
    tone: REALITY_SEVERITY_TONE[drift.severity],
    heuristicText: REALITY_HEURISTIC_TEXT,
    count: drift.count,
    latestRevision: drift.latestRevision,
    refsText: realityRefsText(drift.refs),
    message: REALITY_DRIFT_MESSAGES[drift.code],
    closeHint: REALITY_DRIFT_CLOSE_HINTS[drift.code],
  };
}

export interface RealityEntryView {
  entry: RealityItemEntry;
  declaredLabel: string;
  /** 声明路径的连接文本；没有声明时显式占位。 */
  pathsText: string;
  reasonText: string;
  drifts: RealityDriftView[];
}

/** 每事项明细：只映射已有字段与固定文案，不重新排序事项（core 已按 id 排序）。 */
export function realityEntryViews(projection: RealityProjection): RealityEntryView[] {
  return projection.entries.map((entry) => ({
    entry,
    declaredLabel: entry.declared ? '已声明' : '未声明',
    pathsText:
      entry.declaredPaths.length === 0 ? '（没有声明路径）' : entry.declaredPaths.join('、'),
    reasonText:
      entry.declaredReason === null || entry.declaredReason.length === 0
        ? '（未记录理由）'
        : entry.declaredReason,
    drifts: entry.drifts.map(realityDriftView),
  }));
}

export type RealityEmptyReason = 'no_items' | 'no_hints';

export interface RealityEmptyState {
  reason: RealityEmptyReason;
  title: string;
  detail: string;
}

/**
 * 分节空态：没有事项与没有漂移是两件事，分别说明。
 * 有漂移提示时返回 null，不吞掉事实。
 */
export function realityEmptyState(projection: RealityProjection): RealityEmptyState | null {
  if (projection.entries.length === 0) {
    return {
      reason: 'no_items',
      title: '该版本子树没有事项',
      detail: '工程现实按版本子树逐事项对账；先在版本下创建事项并记录路径声明。',
    };
  }
  if (projection.hints.length > 0) return null;
  return {
    reason: 'no_hints',
    title: '没有可提示的漂移',
    detail:
      projection.counts.undeclared > 0
        ? `没有漂移提示，但仍有 ${projection.counts.undeclared} 个事项未声明路径：未声明的改动不在对账范围内（启发式，不是结论）。`
        : '所有事项的声明路径都覆盖了之后的改动，也没有完成 / 证据顺序问题（启发式，不是结论）。',
  };
}

/** 路径声明表单；字段与 declare_item_paths 命令同口径。 */
export interface RealityDeclarationForm {
  itemId: string;
  pathsText: string;
  reason: string;
}

export const EMPTY_REALITY_DECLARATION_FORM: RealityDeclarationForm = {
  itemId: '',
  pathsText: '',
  reason: '',
};

/**
 * 路径输入：换行、英文 / 中文逗号与分号都算分隔符。
 * 保留顺序且不去重：重复路径交由命令层按 DUPLICATE 拒绝，页面不静默改输入。
 */
export function parseDeclaredPathsText(text: string): string[] {
  return text
    .split(/[\n,，;；]+/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/** 已声明路径回填输入框：每行一条。 */
export function declaredPathsText(paths: readonly string[]): string {
  return paths.join('\n');
}

/**
 * 表单校验：与命令层同口径地提前报错。
 *
 * - 事项必须非空；传入投影时还必须在当前版本子树里；
 * - 路径复用 core 的 normalizeDeclaredPaths（相对路径、拒绝 .. / 重复 / 超限）；
 * - 理由去空白后必须是 1–REALITY_REASON_MAX_LENGTH 字。
 */
export function realityDeclarationFormError(
  form: RealityDeclarationForm,
  projection?: RealityProjection | null,
): string | null {
  const itemId = form.itemId.trim();
  if (itemId.length === 0) {
    return 'INVALID_ARGUMENT：请选择要声明路径的事项';
  }
  if (
    projection !== undefined &&
    projection !== null &&
    !projection.entries.some((entry) => entry.itemId === itemId)
  ) {
    return `INVALID_ARGUMENT：事项不在当前版本子树：${itemId}`;
  }
  try {
    normalizeDeclaredPaths(parseDeclaredPathsText(form.pathsText));
  } catch (caught) {
    if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
    return caught instanceof Error ? caught.message : String(caught);
  }
  const reason = form.reason.trim();
  if (reason.length === 0) {
    return `INVALID_ARGUMENT：声明理由必填（去空白后 1–${REALITY_REASON_MAX_LENGTH} 字）`;
  }
  if (reason.length > REALITY_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：声明理由不能超过 ${REALITY_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }
  return null;
}

/**
 * 只构造 declare_item_paths；合法性由表单校验、命令层与服务端共同把关。
 * 路径复用 core 的规范化（相对路径、拒绝 .. 与重复、稳定排序），页面不改 state。
 */
export function realityDeclarationCommand(form: RealityDeclarationForm): Command {
  const invalid = realityDeclarationFormError(form);
  if (invalid !== null) throw new Error(invalid);
  return {
    type: 'declare_item_paths',
    itemId: form.itemId.trim(),
    paths: normalizeDeclaredPaths(parseDeclaredPathsText(form.pathsText)),
    reason: form.reason.trim(),
  };
}
