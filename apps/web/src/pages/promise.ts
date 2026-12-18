import {
  PROMISE_REVIEW_HINT_CODES,
  PROMISE_ISSUE_KINDS,
  type BuildPromiseProposalResult,
  type LifecycleStatus,
  type MissionFinding,
  type PromiseContextHint,
  type PromiseDraftIssue,
  type PromiseIssueKind,
  type PromiseQaEntry,
  type PromiseReview,
  type PromiseReviewHintCode,
  type PromiseReviewHintSeverity,
} from '@project-engine/core';

/**
 * 版本承诺答辩分节的纯展示函数。
 *
 * 边界：
 * - 只做分组、摘要、文案与截断；
 * - 所有判断字段来自 core 的 promise-review/v1 投影与 buildPromiseProposalCommand
 *   结果（对账状态、覆盖 / 解释、发现、提示、预演 findings），这里不重算规则；
 * - 不读写 state、不构造命令：页面负责输入、调用 core 与提交既有命令。
 */

// ---------------------------------------------------------------------------
// 草案 issue 分组与展示
// ---------------------------------------------------------------------------

/** issue 类型固定顺序，与 core 的 PROMISE_ISSUE_KINDS 完全一致。 */
export const PROMISE_ISSUE_KIND_ORDER: readonly PromiseIssueKind[] = PROMISE_ISSUE_KINDS;

export const PROMISE_ISSUE_KIND_LABEL: Record<PromiseIssueKind, string> = {
  promise: '承诺',
  expectation: '预期',
  goal: '目标',
  item: '事项',
  clause: '子句',
  decision: '范围决定',
  qa: 'Q&A',
  memory: '记忆',
  inquiry: '问询',
  finding: '发现',
  other: '其他',
};

export interface PromiseIssueGroup {
  kind: PromiseIssueKind;
  label: string;
  issues: PromiseDraftIssue[];
}

/**
 * 按 core 的固定 issue 类型顺序分组，组内保持草案顺序，空组不输出。
 * 只聚合草案里已有的 issue，不重新校验结构或引用。
 */
export function groupPromiseIssues(issues: readonly PromiseDraftIssue[]): PromiseIssueGroup[] {
  const byKind = new Map<PromiseIssueKind, PromiseDraftIssue[]>();
  for (const issue of issues) {
    const list = byKind.get(issue.kind) ?? [];
    list.push(issue);
    byKind.set(issue.kind, list);
  }
  return PROMISE_ISSUE_KIND_ORDER.map((kind) => ({
    kind,
    label: PROMISE_ISSUE_KIND_LABEL[kind],
    issues: byKind.get(kind) ?? [],
  })).filter((group) => group.issues.length > 0);
}

/** 兼容别名：按 kind 分组。 */
export const groupPromiseIssuesByKind = groupPromiseIssues;

export type PromiseIssueReferenceField =
  | 'clauseKey'
  | 'goalId'
  | 'qaId'
  | 'memoryId'
  | 'inquiryId';

export interface PromiseIssueReference {
  field: PromiseIssueReferenceField;
  label: string;
  id: string;
}

const ISSUE_REFERENCE_FIELDS: readonly {
  field: PromiseIssueReferenceField;
  label: string;
}[] = [
  { field: 'clauseKey', label: '子句' },
  { field: 'goalId', label: '目标' },
  { field: 'qaId', label: 'Q&A' },
  { field: 'memoryId', label: '记忆' },
  { field: 'inquiryId', label: '问询' },
];

/** 草案 issue 显式引用的对象；只搬运字段，不检查对象是否存在。 */
export function promiseIssueRefs(issue: PromiseDraftIssue): PromiseIssueReference[] {
  return ISSUE_REFERENCE_FIELDS.flatMap(({ field, label }) => {
    const id = issue[field];
    if (id === undefined || id.trim().length === 0) return [];
    return [{ field, label, id }];
  });
}

export function promiseIssueRefsText(issue: PromiseDraftIssue): string {
  const refs = promiseIssueRefs(issue);
  if (refs.length === 0) return '无引用';
  return refs.map((ref) => `${ref.label}：${ref.id}`).join(' · ');
}

export interface PromiseIssueOptionView {
  index: number;
  label: string;
  tradeoff: string | null;
  recommended: boolean;
}

/** 选项展示：建议下标只与 core 草案字段比较，不重新推荐。 */
export function promiseIssueOptions(issue: PromiseDraftIssue): PromiseIssueOptionView[] {
  return issue.options.map((option, index) => ({
    index,
    label: option.label,
    tradeoff: option.tradeoff ?? null,
    recommended: issue.recommendationIndex === index,
  }));
}

export interface PromiseIssueView {
  index: number;
  kind: PromiseIssueKind;
  kindLabel: string;
  claim: string;
  question: string;
  refs: PromiseIssueReference[];
  refsText: string;
  options: PromiseIssueOptionView[];
  recommendationLabel: string | null;
  blocking: boolean;
  blockingLabel: string;
  note: string | null;
}

export function promiseIssueView(issue: PromiseDraftIssue, index = 0): PromiseIssueView {
  const options = promiseIssueOptions(issue);
  const recommended = options.find((option) => option.recommended) ?? null;
  return {
    index,
    kind: issue.kind,
    kindLabel: PROMISE_ISSUE_KIND_LABEL[issue.kind],
    claim: issue.claim,
    question: issue.question,
    refs: promiseIssueRefs(issue),
    refsText: promiseIssueRefsText(issue),
    options,
    recommendationLabel:
      recommended === null ? null : `建议：${recommended.label}（#${recommended.index + 1}）`,
    blocking: issue.blocking === true,
    blockingLabel: issue.blocking === true ? '阻塞' : '非阻塞',
    note: issue.note ?? null,
  };
}

export function promiseIssueViews(issues: readonly PromiseDraftIssue[]): PromiseIssueView[] {
  return issues.map((issue, index) => promiseIssueView(issue, index));
}

// ---------------------------------------------------------------------------
// 启发式提示与发现分组
// ---------------------------------------------------------------------------

/** 提示 code 固定顺序，与 core 完全一致。 */
export const PROMISE_HINT_ORDER: readonly PromiseReviewHintCode[] = PROMISE_REVIEW_HINT_CODES;

export const PROMISE_HINT_LABEL: Record<PromiseReviewHintCode, string> = {
  expectation_missing: '缺少版本预期',
  expectation_stale: '版本预期已过期',
  alignment_missing: '缺少承诺对账',
  alignment_stale: '承诺对账已过期',
  clause_unserved: '子句没有目标承载',
  goal_unmapped: '目标未映射',
  goal_without_verifiable_item: '目标没有可验证事项',
  qa_unconfirmed: 'Q&A 待确认',
  open_assumption: '开放假设',
};

/** 兼容别名。 */
export const PROMISE_HINT_CODE_LABEL = PROMISE_HINT_LABEL;

export const PROMISE_HINT_SEVERITY_LABEL: Record<PromiseReviewHintSeverity, string> = {
  blocking: '阻塞',
  warning: '提醒',
  info: '信息',
};

export interface PromiseHintGroup {
  code: PromiseReviewHintCode;
  /** 兼容别名：与 code 相同。 */
  hint: PromiseReviewHintCode;
  label: string;
  severity: PromiseReviewHintSeverity | null;
  severityLabel: string | null;
  hints: PromiseContextHint[];
  messages: string[];
  refs: string[];
  closeHints: string[];
}

const HINT_SEVERITY_RANK: Record<PromiseReviewHintSeverity, number> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

/**
 * 按 core 的提示 code 固定顺序分组。
 *
 * 输入可以是 hints 数组，也可以是 review 本身；只聚合 core 给出的 code / severity /
 * message / refs / closeHint，不重新判断提示是否成立。
 */
export function groupPromiseHints(
  source: readonly PromiseContextHint[] | Pick<PromiseReview, 'hints'>,
): PromiseHintGroup[] {
  const hints = 'hints' in source ? source.hints : source;
  const byCode = new Map<PromiseReviewHintCode, PromiseContextHint[]>();
  for (const hint of hints) {
    const list = byCode.get(hint.code) ?? [];
    list.push(hint);
    byCode.set(hint.code, list);
  }
  return PROMISE_HINT_ORDER.flatMap((code) => {
    const entries = byCode.get(code);
    if (entries === undefined || entries.length === 0) return [];
    const strongest =
      entries.reduce((best, entry) =>
        HINT_SEVERITY_RANK[entry.severity] < HINT_SEVERITY_RANK[best.severity] ? entry : best,
      ).severity;
    const refs = [...new Set(entries.flatMap((entry) => entry.refs))];
    return [
      {
        code,
        hint: code,
        label: PROMISE_HINT_LABEL[code],
        severity: strongest,
        severityLabel: PROMISE_HINT_SEVERITY_LABEL[strongest],
        hints: entries,
        messages: entries.map((entry) => entry.message),
        refs,
        closeHints: [...new Set(entries.map((entry) => entry.closeHint))],
      },
    ];
  });
}

export const groupPromiseHintsByCode = groupPromiseHints;

export interface PromiseFindingGroup {
  severity: MissionFinding['severity'];
  label: string;
  findings: MissionFinding[];
}

export const PROMISE_FINDING_SEVERITY_ORDER: readonly MissionFinding['severity'][] = [
  'blocking',
  'warning',
];

/** 按 core 的发现严重度分组；组内保持 core 顺序，不重排规则。 */
export function groupPromiseFindings(
  findings: readonly MissionFinding[],
): PromiseFindingGroup[] {
  return PROMISE_FINDING_SEVERITY_ORDER.map((severity) => ({
    severity,
    label: PROMISE_HINT_SEVERITY_LABEL[severity],
    findings: findings.filter((finding) => finding.severity === severity),
  })).filter((group) => group.findings.length > 0);
}

/** 提示行文案：严重度、标签、说明、refs 与关闭提示全部来自 core。 */
export function promiseHintLines(hints: readonly PromiseContextHint[]): string[] {
  return hints.map((hint) => {
    const refs = hint.refs.length === 0 ? '' : `（${hint.refs.join(', ')}）`;
    return `[${PROMISE_HINT_SEVERITY_LABEL[hint.severity]}] ${PROMISE_HINT_LABEL[hint.code]}：${hint.message}${refs} · 关闭：${hint.closeHint}`;
  });
}

// ---------------------------------------------------------------------------
// Q&A / 记忆 / 摘要
// ---------------------------------------------------------------------------

export function promiseQaStatusLabel(confirmed: boolean): string {
  return confirmed ? '已确认' : '讨论中（未确认）';
}

export function promiseQaAnswerText(entry: Pick<PromiseQaEntry, 'answer'>): string {
  const answer = entry.answer.trim();
  return answer.length === 0 ? '（暂未填写答案）' : entry.answer;
}

/** 摘要行：数字和状态全部直接取自 core 投影。 */
export function promiseReviewSummaryLines(review: PromiseReview): string[] {
  const memory = review.memory;
  const inquiries = review.inquiries;
  return [
    `${review.schemaVersion} · revision ${review.revision} · 生成于 ${review.generatedAt}`,
    `版本 ${review.version.name}（${review.version.id}）· 状态 ${review.version.versionStatus} · 对账 ${review.version.status}`,
    `承诺：${review.version.delivery || '（未填写版本交付）'} · 最近对账：${review.version.promise ?? '（无对账记录）'}`,
    `预期：${review.version.expectation ?? '（尚未定义预期）'} · 修订 ${review.version.expectationRevisions.length} 条`,
    `子句 ${review.version.clauses.length} 条（覆盖 ${review.version.counts.covered} / 未覆盖 ${review.version.counts.uncovered} / 未映射目标 ${review.version.counts.unmappedGoals}）`,
    `Q&A 已确认 ${review.confirmedQa.length} 条 / 讨论中 ${review.unconfirmedQa.length} 条`,
    `有效记忆 ${memory.entries.length} 条（共 ${memory.total} 条${memory.truncated ? '，已截断' : ''}）`,
    `未答问询 ${inquiries.entries.length} 条（共 ${inquiries.total} 条${inquiries.truncated ? '，已截断' : ''}）`,
    `当前发现 ${review.findings.length} 条 · 启发式提示 ${review.hints.length} 条（启发式，不是结论）`,
  ];
}

/** 摘要行兼容别名。 */
export const promiseSummaryLines = promiseReviewSummaryLines;

// ---------------------------------------------------------------------------
// 显式空态
// ---------------------------------------------------------------------------

/** 活跃版本口径与 core 终态一致：已完成 / 已取消不再是活跃版本。 */
export function promiseVersionActive(status: LifecycleStatus): boolean {
  return status !== 'completed' && status !== 'cancelled';
}

/** 兼容别名。 */
export const promiseVersionIsActive = promiseVersionActive;

export function promiseInactiveVersionText(status: LifecycleStatus): string {
  return `非活跃版本（当前 ${status}）：承诺答辩只读上下文只针对活跃版本，不能在此记录提案。`;
}

export function promiseNoAlignmentText(review: Pick<PromiseReview, 'version'>): string | null {
  if (review.version.status !== 'missing') return null;
  return '无对账记录：先记录承诺与目标的映射，才能查看对账子句与未映射目标。';
}

export function promiseQaEmptyText(
  review: Pick<PromiseReview, 'confirmedQa' | 'unconfirmedQa'>,
): string | null {
  if (review.confirmedQa.length > 0 || review.unconfirmedQa.length > 0) return null;
  return '暂无 Q&A：该版本还没有已确认或讨论中的问答。';
}

export function promiseMemoryEmptyText(review: Pick<PromiseReview, 'memory'>): string | null {
  if (review.memory.entries.length > 0) return null;
  return '暂无记忆：该版本范围内没有可用的有效记忆。';
}

export function promiseInquiryEmptyText(
  review: Pick<PromiseReview, 'inquiries'>,
): string | null {
  if (review.inquiries.entries.length > 0) return null;
  return '没有未答问询。';
}

export function promiseFindingEmptyText(review: Pick<PromiseReview, 'findings'>): string | null {
  if (review.findings.length > 0) return null;
  return '没有当前发现。';
}

export function promiseHintEmptyText(review: Pick<PromiseReview, 'hints'>): string | null {
  if (review.hints.length > 0) return null;
  return '没有启发式提示。';
}

// ---------------------------------------------------------------------------
// 草案文本：JSON 解析、截断与单行预览
// ---------------------------------------------------------------------------

export type PromiseDraftTextResult =
  | { ok: true; draft: unknown; length: number }
  | { ok: false; kind: 'empty' | 'json'; message: string; length: number };

/**
 * 草案文本框 → JSON 值。
 *
 * 只做 JSON 语法解析；字段 / 长度 / 引用等规则由 core 的
 * buildPromiseProposalCommand → parsePromiseDraft 校验，这里不复制第二套。
 */
export function parsePromiseDraftText(text: string): PromiseDraftTextResult {
  const length = text.length;
  if (text.trim().length === 0) {
    return {
      ok: false,
      kind: 'empty',
      message: '先粘贴 promise-draft/v1 JSON。',
      length,
    };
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

export interface PromiseTextTruncation {
  text: string;
  truncated: boolean;
  /** 截断前的长度，便于说明「已截断，原 N 字」。 */
  originalLength: number;
}

/** 纯截断：保留开头，limit 必须是正整数；不静默丢内容，truncated 显式返回。 */
export function truncatePromiseText(text: string, limit: number): PromiseTextTruncation {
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

/** 兼容别名：与 truncatePromiseText 相同。 */
export const truncatePromiseDraftText = truncatePromiseText;

export interface PromiseTextPreview {
  summary: string;
  full: string;
  truncated: boolean;
}

/** 长文本摘要：只截断展示，完整值原样保留。 */
export function promiseTextPreview(text: string, limit = 140): PromiseTextPreview {
  const max = Math.max(1, limit);
  if (text.length <= max) return { summary: text, full: text, truncated: false };
  return { summary: `${text.slice(0, max - 1)}…`, full: text, truncated: true };
}

/** 草案输入的单行预览：压缩空白后截断；空文本给显式占位。 */
export const PROMISE_DRAFT_PREVIEW_LIMIT = 120;

export function promiseDraftPreviewText(
  text: string,
  limit = PROMISE_DRAFT_PREVIEW_LIMIT,
): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length === 0) return '（未粘贴草案）';
  const capped = truncatePromiseText(compact, limit);
  return capped.truncated ? `${capped.text}…` : capped.text;
}

// ---------------------------------------------------------------------------
// 草案合同与预演结果摘要
// ---------------------------------------------------------------------------

/** 草案合同上限说明：数字全部来自 core 的 draft.limits / issueKinds。 */
export function promiseDraftContractLines(draft: PromiseReview['draft']): string[] {
  const limits = draft.limits;
  return [
    `协议：${draft.schemaVersion} · issue kind：${draft.issueKinds.join(' / ')}`,
    `上限：issues ${limits.issues} 条 · blocking ${limits.blocking} 条 · reason ${limits.reason} 字 · claim/question/note ${limits.text} 字 · options ${limits.options} 条 · intent ${limits.intent} 字 · 提案 reason ${limits.proposalReason} 字`,
    `版本：${draft.versionId}`,
    `issue：${draft.issue}`,
    `校验：${draft.check}`,
    `提案：${draft.propose}`,
    `批准：${draft.approve}`,
    `应用：${draft.apply}`,
    `读回：${draft.readBack}`,
  ];
}

/** 预演结果摘要：ok / 计数 / findings 全部取自 core 返回值。 */
export function promiseProposalSummaryLines(result: BuildPromiseProposalResult): string[] {
  const lines = [
    `${result.ok ? '可记录' : '未通过'} · 提案 ${result.proposalId}（plan ${result.planId}）`,
    `基线 revision ${result.baselineRevision} · 版本 ${result.versionId} · issue ${result.issueCount} 条`,
    `blocking ${result.blocking} / warning ${result.warning} · findings ${result.findings.length} 条`,
  ];
  if (result.ok) {
    lines.push(
      `唯一写入命令 ${result.command.type} · 内嵌 ${result.commands.length} 条 · diff +${result.diff.added} ~${result.diff.updated} -${result.diff.removed}`,
    );
  }
  return lines;
}
