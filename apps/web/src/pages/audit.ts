import {
  AUDIT_HINT_CODES,
  REVIEW_FALSIFICATION_HINT_CODES,
  type AuditContextArtifacts,
  type AuditContextCriterion,
  type AuditContextHint,
  type AuditHintCode,
  type CriterionStatus,
  type ReviewFalsificationHintCode,
} from '@project-engine/core';

/**
 * 证据核对面板的纯展示函数。
 *
 * 边界：
 * - 只做分组、摘要、文案与截断；
 * - 所有判断字段来自 core 的 audit-context/v1 投影（条件状态、检查、发现、提示、
 *   工件可用性），不在这里重算规则；
 * - 不读写 state、不构造命令：页面负责输入与提交。
 */

// ---------------------------------------------------------------------------
// 条件评估分组
// ---------------------------------------------------------------------------

/** 分组固定顺序：需要处理的在前，已满足的在后。 */
export const AUDIT_CRITERION_STATUS_ORDER: readonly CriterionStatus[] = [
  'unmet',
  'unknown',
  'met',
];

export const AUDIT_CRITERION_STATUS_LABEL: Record<CriterionStatus, string> = {
  met: '已满足',
  unmet: '未满足',
  unknown: '未确认',
};

export interface AuditCriterionGroup {
  status: CriterionStatus;
  label: string;
  criteria: AuditContextCriterion[];
}

/**
 * 按 core 给出的条件状态分组。
 * 组内保持 core 的原始顺序；空组不输出（页面用 criteria.length 判断总空态）。
 */
export function groupAuditCriteria(
  criteria: readonly AuditContextCriterion[],
): AuditCriterionGroup[] {
  const byStatus = new Map<CriterionStatus, AuditContextCriterion[]>();
  for (const criterion of criteria) {
    const list = byStatus.get(criterion.status) ?? [];
    list.push(criterion);
    byStatus.set(criterion.status, list);
  }
  return AUDIT_CRITERION_STATUS_ORDER.map((status) => ({
    status,
    label: AUDIT_CRITERION_STATUS_LABEL[status],
    criteria: byStatus.get(status) ?? [],
  })).filter((group) => group.criteria.length > 0);
}

// ---------------------------------------------------------------------------
// 可证伪提示分组
// ---------------------------------------------------------------------------

/** 页面提示码：核对上下文提示 + 既有可证伪提示。 */
export type AuditHintViewCode = AuditHintCode | ReviewFalsificationHintCode;

/**
 * 页面固定提示顺序：先 AUDIT_HINT_CODES（与 core 完全一致），
 * 再追加只存在于 review/v1 可证伪提示里的 code。
 */
export const AUDIT_HINT_ORDER: readonly AuditHintViewCode[] = [
  ...AUDIT_HINT_CODES,
  ...REVIEW_FALSIFICATION_HINT_CODES.filter(
    (code) => !(AUDIT_HINT_CODES as readonly string[]).includes(code),
  ),
];

export const AUDIT_HINT_LABEL: Record<AuditHintViewCode, string> = {
  no_evidence: '没有证据',
  no_check: '没有检查',
  check_failed: '检查未通过',
  check_stale: '检查已过期',
  evidence_before_change: '证据早于改动',
  check_before_change: '检查早于改动',
  diff_unavailable: 'diff 不可用',
  supported_without_citation: 'supported 没有引用',
  change_after_review: '审查之后又有改动',
  no_review_with_change: '有改动但没有审查',
};

export interface AuditHintGroup {
  hint: AuditHintViewCode;
  label: string;
  /** 触发该提示的条件 / 引用；只带 id 与描述，不重新判断提示是否成立。 */
  criteria: Array<{ id: string; description: string }>;
}

function isContextHint(
  entry: AuditContextCriterion | AuditContextHint,
): entry is AuditContextHint {
  return 'code' in entry && 'heuristic' in entry;
}

/**
 * 按 core 的提示码分组，顺序固定为 AUDIT_HINT_ORDER。
 *
 * 输入既可以是逐条件的可证伪提示（review/v1），也可以是 context.hints
 * （audit-context/v1）；两者都只聚合 core 给出的 code，不重新判断。
 * 提示本身是启发式信号，不是审查结论。
 */
export function groupAuditHints(
  entries: readonly AuditContextCriterion[] | readonly AuditContextHint[],
): AuditHintGroup[] {
  const byCode = new Map<AuditHintViewCode, Map<string, { id: string; description: string }>>();
  const add = (code: AuditHintViewCode, entry: { id: string; description: string }): void => {
    const grouped = byCode.get(code) ?? new Map<string, { id: string; description: string }>();
    if (!grouped.has(entry.id)) grouped.set(entry.id, entry);
    byCode.set(code, grouped);
  };

  for (const entry of entries) {
    if (isContextHint(entry)) {
      const refs = entry.refs.length === 0 ? [entry.code] : entry.refs;
      for (const ref of refs) add(entry.code, { id: ref, description: entry.message });
    } else {
      for (const hint of entry.falsification?.hints ?? []) {
        add(hint, { id: entry.id, description: entry.description });
      }
    }
  }

  return AUDIT_HINT_ORDER.filter((code) => (byCode.get(code)?.size ?? 0) > 0).map((code) => ({
    hint: code,
    label: AUDIT_HINT_LABEL[code],
    criteria: [...byCode.get(code)!.values()],
  }));
}

// ---------------------------------------------------------------------------
// 工件摘要
// ---------------------------------------------------------------------------

export interface AuditArtifactSummaryView extends AuditContextArtifacts {
  /** 没有改动记录：没有工件可读。 */
  empty: boolean;
  /** 固定摘要文案；数量全部来自 core。 */
  label: string;
}

/** 只搬运 core 的工件计数并生成文案，不自行判断 diff 是否可用。 */
export function auditArtifactSummary(
  artifacts: AuditContextArtifacts,
): AuditArtifactSummaryView {
  const empty = artifacts.total === 0;
  return {
    ...artifacts,
    empty,
    label: empty
      ? '没有改动，也就没有 diff 工件。'
      : `改动 ${artifacts.total} 条 · 工件可用 ${artifacts.available} / 不可用 ${artifacts.unavailable}${
          artifacts.truncated > 0 ? ` · 截断 ${artifacts.truncated}` : ''
        }`,
  };
}

// ---------------------------------------------------------------------------
// 草案文本：JSON 解析与展示截断
// ---------------------------------------------------------------------------

export type AuditDraftTextResult =
  | { ok: true; draft: unknown; length: number }
  | { ok: false; kind: 'empty' | 'json'; message: string; length: number };

/**
 * 草案文本框 → JSON 值。
 *
 * 只做 JSON 语法解析；字段 / 长度 / 引用等规则由 core 的
 * buildAuditProposalCommand → parseAuditDraft 校验，这里不复制第二套。
 */
export function parseAuditDraftText(text: string): AuditDraftTextResult {
  const length = text.length;
  if (text.trim().length === 0) {
    return { ok: false, kind: 'empty', message: '先粘贴 audit-draft/v1 JSON。', length };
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

export interface AuditTextTruncation {
  text: string;
  truncated: boolean;
  /** 截断前的长度，便于说明「已截断，原 N 字」。 */
  originalLength: number;
}

/** 纯截断：保留开头，limit 必须是正整数；不静默丢内容，truncated 显式返回。 */
export function truncateAuditText(text: string, limit: number): AuditTextTruncation {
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
export const AUDIT_DRAFT_PREVIEW_LIMIT = 120;

export function auditDraftPreviewText(
  text: string,
  limit = AUDIT_DRAFT_PREVIEW_LIMIT,
): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length === 0) return '（未粘贴草案）';
  const capped = truncateAuditText(compact, limit);
  return capped.truncated ? `${capped.text}…` : capped.text;
}
