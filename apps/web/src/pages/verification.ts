import {
  VERIFICATION_ATTEMPT_MAX_LENGTH,
  VERIFICATION_CLAIM_KINDS,
  VERIFICATION_EVIDENCE_LIMIT,
  VERIFICATION_HINT_CODES,
  VERIFICATION_METHODS,
  VERIFICATION_OUTCOMES,
  VERIFICATION_REASON_MAX_LENGTH,
  type ReviewIndependence,
  type VerificationAttempt,
  type VerificationClaimBaseline,
  type VerificationClaimKind,
  type VerificationCriterionLedger,
  type VerificationHintCode,
  type VerificationMethod,
  type VerificationOutcome,
  type VerificationOutcomeCounts,
  type VerificationProjection,
  type VerificationStatus,
  type VerificationTruncation,
} from '@project-engine/core';

/**
 * 验证台账面板的纯展示函数。
 *
 * 边界：
 * - 只做分组、摘要、文案与截断；
 * - 状态、独立性、陈旧、提示与计数全部来自 core 的 verification/v1 投影，
 *   这里不重算任何规则；
 * - 不读写 state、不构造命令：页面负责输入与提交。
 */

export type VerificationTagTone = 'neutral' | 'danger' | 'warn' | 'ok' | 'muted' | 'accent';

// ---------------------------------------------------------------------------
// 枚举文案
// ---------------------------------------------------------------------------

/** 验证方法文案；包含原始 code 以便对照 CLI。 */
export const VERIFICATION_METHOD_LABEL: Record<VerificationMethod, string> = {
  counterexample: '反例（counterexample）',
  test: '测试（test）',
  inspection: '检查（inspection）',
  question: '提问（question）',
};

export function verificationMethodLabel(method: VerificationMethod | string): string {
  return (
    VERIFICATION_METHOD_LABEL[method as VerificationMethod] ??
    `未知方法（${String(method)}）`
  );
}

/** 验证结论文案；unknown 明确标为不算通过。 */
export const VERIFICATION_OUTCOME_LABEL: Record<VerificationOutcome, string> = {
  refuted: '反驳成立（refuted）',
  survived: '幸存（survived）',
  unknown: '未知（unknown，不算通过）',
};

export function verificationOutcomeLabel(outcome: VerificationOutcome | string): string {
  return (
    VERIFICATION_OUTCOME_LABEL[outcome as VerificationOutcome] ??
    `未知结论（${String(outcome)}）`
  );
}

/** 条件状态文案：自证与独立必须是不同标签。 */
export const VERIFICATION_STATUS_LABEL: Record<VerificationStatus, string> = {
  unattempted: '未尝试',
  self_survived: '自证通过（同一操作者）',
  independently_survived: '独立验证通过',
  survived_unknown_actor: '通过（独立性未知）',
  refuted: '已被反驳',
  unknown_outcome: '未知（不算通过）',
};

export function verificationStatusLabel(status: VerificationStatus | string): string {
  return (
    VERIFICATION_STATUS_LABEL[status as VerificationStatus] ??
    `未知状态（${String(status)}）`
  );
}

/** 状态对应的视觉语义：refuted 警示、独立通过为 ok、自证 / 未知为提醒。 */
export function verificationStatusTone(status: VerificationStatus): VerificationTagTone {
  if (status === 'refuted') return 'danger';
  if (status === 'independently_survived') return 'ok';
  if (
    status === 'self_survived' ||
    status === 'survived_unknown_actor' ||
    status === 'unknown_outcome'
  ) {
    return 'warn';
  }
  return 'neutral';
}

/** 独立性文案；只陈述操作者事实，不评价验证质量。 */
export const VERIFICATION_INDEPENDENCE_LABEL: Record<ReviewIndependence, string> = {
  self: '自证（同一操作者）',
  independent: '独立',
  unknown: '独立性未知',
};

export function verificationIndependenceLabel(
  value: ReviewIndependence | string,
): string {
  return (
    VERIFICATION_INDEPENDENCE_LABEL[value as ReviewIndependence] ??
    `独立性未知（${String(value)}）`
  );
}

export function verificationIndependenceTone(
  value: ReviewIndependence,
): VerificationTagTone {
  if (value === 'independent') return 'ok';
  if (value === 'self') return 'warn';
  return 'muted';
}

/** 固定提示码文案；全部是启发式提示，不是审查结论。 */
export const VERIFICATION_HINT_LABEL: Record<VerificationHintCode, string> = {
  no_attempt: '未尝试（no_attempt）',
  refuted_outcome: '最新为反驳（refuted_outcome）',
  unknown_outcome: '未知不算通过（unknown_outcome）',
  self_attempt: '自证（self_attempt）',
  unknown_actor: '操作者未知（unknown_actor）',
  stale_attempt: '尝试已陈旧（stale_attempt）',
  refuted_unresolved: '反证未解决（refuted_unresolved）',
};

export function verificationHintLabel(code: VerificationHintCode | string): string {
  return (
    VERIFICATION_HINT_LABEL[code as VerificationHintCode] ??
    `未知验证提示（${String(code)}）`
  );
}

// ---------------------------------------------------------------------------
// 主张基线与尝试
// ---------------------------------------------------------------------------

/** 主张基线四类来源的文案；顺序与 core 的来源契约一致。 */
export const VERIFICATION_CLAIM_KIND_LABEL: Record<VerificationClaimKind, string> = {
  evidence: '证据',
  check: '检查',
  change: '改动',
  review: '审查',
};

/** 只搬运 core 的主张事件，拼成一行基线说明。 */
export function verificationBaselineText(baseline: VerificationClaimBaseline): string {
  const parts: string[] = [];
  for (const kind of VERIFICATION_CLAIM_KINDS) {
    const claim = baseline[kind];
    if (claim === null) continue;
    parts.push(`${VERIFICATION_CLAIM_KIND_LABEL[kind]} r${claim.revision}`);
  }
  if (parts.length === 0) {
    return '主张基线：无（还没有证据 / 检查 / 改动 / 审查）';
  }
  return `主张基线 r${baseline.revision ?? '?'}：${parts.join(' · ')}`;
}

export interface VerificationAttemptView {
  attempt: VerificationAttempt;
  methodLabel: string;
  outcomeLabel: string;
  independenceLabel: string;
  evidenceLabel: string;
  /** 记录时绑定的主张基线；旧事件缺失时明确说明，不伪造。 */
  basisLabel: string;
  staleLabel: string | null;
  /** 单行摘要，不含时间；时间由页面统一格式化。 */
  summary: string;
}

function verificationAttemptView(attempt: VerificationAttempt): VerificationAttemptView {
  const methodLabel = verificationMethodLabel(attempt.method);
  const outcomeLabel = verificationOutcomeLabel(attempt.outcome);
  const independenceLabel = verificationIndependenceLabel(attempt.independence);
  const evidenceLabel =
    attempt.evidenceIds.length === 0 ? '无证据' : attempt.evidenceIds.join('、');
  const basisLabel =
    attempt.basisRevision === null
      ? '记录时无主张基线'
      : `绑定基线 r${attempt.basisRevision}`;
  const staleLabel = attempt.stale ? '陈旧：尝试早于当前主张基线' : null;
  const parts = [
    `r${attempt.projectRevision}`,
    methodLabel,
    outcomeLabel,
    independenceLabel,
    basisLabel,
    attempt.attempt,
    `原因 ${attempt.reason}`,
    `证据 ${evidenceLabel}`,
    attempt.actorId,
  ];
  if (staleLabel !== null) parts.push(staleLabel);
  return {
    attempt,
    methodLabel,
    outcomeLabel,
    independenceLabel,
    evidenceLabel,
    basisLabel,
    staleLabel,
    summary: parts.join(' · '),
  };
}

// ---------------------------------------------------------------------------
// 逐条件视图
// ---------------------------------------------------------------------------

export interface VerificationCriterionView {
  criterionId: string;
  description: string | null;
  required: boolean | null;
  status: VerificationStatus;
  statusLabel: string;
  tone: VerificationTagTone;
  /** unknown 明确标为不算通过，绝不折算为通过。 */
  notPassed: boolean;
  independence: ReviewIndependence;
  independenceLabel: string;
  baselineRevision: number | null;
  baselineText: string;
  latest: VerificationAttemptView | null;
  /** 最近尝试，旧 → 新；更早的只进入计数。 */
  attempts: VerificationAttemptView[];
  counts: VerificationOutcomeCounts;
  countsLabel: string;
  truncation: VerificationTruncation;
  truncationLabel: string | null;
  hints: VerificationHintCode[];
  hintLabels: string[];
  refutedUnresolved: boolean;
  unresolvedLabel: string | null;
  heuristic: true;
}

function verificationCountsLabel(counts: VerificationOutcomeCounts): string {
  return `反驳 ${counts.refuted} · 幸存 ${counts.survived} · 未知 ${counts.unknown}`;
}

function verificationTruncationLabel(
  truncation: VerificationTruncation,
): string | null {
  if (!truncation.truncated) return null;
  return `历史已截断：仅显示最近 ${truncation.kept} / ${truncation.total} 次（上限 ${truncation.limit}）`;
}

/** 由 core 投影派生页面视图；不改写任何状态或提示。 */
export function verificationCriterionView(
  ledger: VerificationCriterionLedger,
): VerificationCriterionView {
  const independence = ledger.latest?.independence ?? 'unknown';
  return {
    criterionId: ledger.criterionId,
    description: ledger.description,
    required: ledger.required,
    status: ledger.status,
    statusLabel: verificationStatusLabel(ledger.status),
    tone: verificationStatusTone(ledger.status),
    notPassed: ledger.status === 'unknown_outcome',
    independence,
    independenceLabel: verificationIndependenceLabel(independence),
    baselineRevision: ledger.baseline.revision,
    baselineText: verificationBaselineText(ledger.baseline),
    latest: ledger.latest === null ? null : verificationAttemptView(ledger.latest),
    attempts: ledger.attempts.map(verificationAttemptView),
    counts: ledger.counts,
    countsLabel: verificationCountsLabel(ledger.counts),
    truncation: ledger.truncation,
    truncationLabel: verificationTruncationLabel(ledger.truncation),
    hints: [...ledger.hints],
    hintLabels: ledger.hints.map((code) => verificationHintLabel(code)),
    refutedUnresolved: ledger.refutedUnresolved,
    unresolvedLabel: ledger.refutedUnresolved
      ? '反证未解决：最近一次 survived 之后仍有 refuted，需要继续验证。'
      : null,
    heuristic: true,
  };
}

export function verificationCriterionViews(
  projection: VerificationProjection,
): VerificationCriterionView[] {
  return projection.criteria.map(verificationCriterionView);
}

// ---------------------------------------------------------------------------
// 全局计数与分组
// ---------------------------------------------------------------------------

/** 全局计数摘要；全部数字来自 core 投影。 */
export function verificationCountsText(counts: VerificationProjection['counts']): string {
  const methods = VERIFICATION_METHODS.map(
    (method) => `${verificationMethodLabel(method)} ${counts.byMethod[method]}`,
  ).join(' / ');
  return [
    `尝试 ${counts.total} 次`,
    `反驳 ${counts.refuted}`,
    `幸存 ${counts.survived}`,
    `未知 ${counts.unknown}`,
    `条件 ${counts.criteria}`,
    `未尝试 ${counts.unattempted}`,
    `自证 ${counts.selfSurvived}`,
    `独立 ${counts.independentlySurvived}`,
    `独立性未知 ${counts.survivedUnknownActor}`,
    `未解决反证 ${counts.refutedUnresolved}`,
    `陈旧 ${counts.stale}`,
    `截断 ${counts.truncated}`,
    `方法 ${methods}`,
  ].join(' · ');
}

/** 分组固定顺序：需要处理的在前，未尝试在后。 */
export const VERIFICATION_STATUS_ORDER: readonly VerificationStatus[] = [
  'refuted',
  'unknown_outcome',
  'self_survived',
  'survived_unknown_actor',
  'independently_survived',
  'unattempted',
];

export interface VerificationStatusGroup {
  status: VerificationStatus;
  label: string;
  tone: VerificationTagTone;
  criteria: VerificationCriterionView[];
}

/** 按 core 给出的条件状态分组；组内保持投影顺序，空组不输出。 */
export function groupVerificationCriteria(
  views: readonly VerificationCriterionView[],
): VerificationStatusGroup[] {
  return VERIFICATION_STATUS_ORDER.map((status) => ({
    status,
    label: verificationStatusLabel(status),
    tone: verificationStatusTone(status),
    criteria: views.filter((view) => view.status === status),
  })).filter((group) => group.criteria.length > 0);
}

export interface VerificationHintGroup {
  hint: VerificationHintCode;
  label: string;
  /** 触发该提示的条件；只带 id 与描述，不重新判断提示是否成立。 */
  criteria: Array<{ criterionId: string; description: string | null }>;
}

/** 按 core 的固定提示码分组，顺序固定为 VERIFICATION_HINT_CODES。 */
export function groupVerificationHints(
  views: readonly VerificationCriterionView[],
): VerificationHintGroup[] {
  const byHint = new Map<
    VerificationHintCode,
    Map<string, { criterionId: string; description: string | null }>
  >();
  for (const view of views) {
    for (const hint of view.hints) {
      const grouped =
        byHint.get(hint) ??
        new Map<string, { criterionId: string; description: string | null }>();
      if (!grouped.has(view.criterionId)) {
        grouped.set(view.criterionId, {
          criterionId: view.criterionId,
          description: view.description,
        });
      }
      byHint.set(hint, grouped);
    }
  }
  return VERIFICATION_HINT_CODES.filter((hint) => (byHint.get(hint)?.size ?? 0) > 0).map(
    (hint) => ({
      hint,
      label: verificationHintLabel(hint),
      criteria: [...byHint.get(hint)!.values()],
    }),
  );
}

// ---------------------------------------------------------------------------
// 草案文本：JSON 解析与单行预览
// ---------------------------------------------------------------------------

export type VerificationDraftTextResult =
  | { ok: true; draft: unknown; length: number }
  | { ok: false; kind: 'empty' | 'json'; message: string; length: number };

/**
 * 草案文本框 → JSON 值。
 *
 * 只做 JSON 语法解析；结构、引用与领域规则由 core 的
 * buildVerificationProposalCommand → parseVerificationDraft / assertVerificationDraft
 * 与命令层校验，这里不复制第二套。
 */
export function parseVerificationDraftText(text: string): VerificationDraftTextResult {
  const length = text.length;
  if (text.trim().length === 0) {
    return { ok: false, kind: 'empty', message: '先粘贴 verification-draft/v1 JSON。', length };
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

export const VERIFICATION_DRAFT_PREVIEW_LIMIT = 120;

/** 草案输入的单行预览：压缩空白后截断；空文本给显式占位。 */
export function verificationDraftPreviewText(
  text: string,
  limit = VERIFICATION_DRAFT_PREVIEW_LIMIT,
): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length === 0) return '（未粘贴草案）';
  return compact.length > limit ? `${compact.slice(0, limit)}…` : compact;
}

// ---------------------------------------------------------------------------
// 记录表单：选项、本地校验与错误文案
// ---------------------------------------------------------------------------

export const VERIFICATION_METHOD_OPTIONS: ReadonlyArray<{
  value: VerificationMethod;
  label: string;
}> = VERIFICATION_METHODS.map((method) => ({
  value: method,
  label: VERIFICATION_METHOD_LABEL[method],
}));

export const VERIFICATION_OUTCOME_OPTIONS: ReadonlyArray<{
  value: VerificationOutcome;
  label: string;
}> = VERIFICATION_OUTCOMES.map((outcome) => ({
  value: outcome,
  label: VERIFICATION_OUTCOME_LABEL[outcome],
}));

export interface VerificationForm {
  criterionId: string;
  /** 未选择时为 ''，校验阶段明确报错。 */
  method: VerificationMethod | '';
  outcome: VerificationOutcome | '';
  attempt: string;
  reason: string;
  evidenceIds: string[];
}

/** 新表单默认不预选 method / outcome，也不带证据。 */
export function emptyVerificationForm(criterionId: string): VerificationForm {
  return { criterionId, method: '', outcome: '', attempt: '', reason: '', evidenceIds: [] };
}

export interface VerificationValidationContext {
  criteria?: readonly { id: string }[];
  evidence?: readonly { id: string }[];
}

function isVerificationMethodValue(value: unknown): value is VerificationMethod {
  return (
    typeof value === 'string' &&
    (VERIFICATION_METHODS as readonly string[]).includes(value)
  );
}

function isVerificationOutcomeValue(value: unknown): value is VerificationOutcome {
  return (
    typeof value === 'string' &&
    (VERIFICATION_OUTCOMES as readonly string[]).includes(value)
  );
}

/**
 * 验证记录表单校验：与命令层 / schema 同口径提前报错，最终仍由服务端把关。
 */
export function verificationFormError(
  form: VerificationForm,
  context: VerificationValidationContext = {},
): string | null {
  const criterionId = typeof form.criterionId === 'string' ? form.criterionId.trim() : '';
  if (criterionId.length === 0) return 'INVALID_ARGUMENT：验收条件 id 不能为空';
  if (
    context.criteria !== undefined &&
    !context.criteria.some((criterion) => criterion.id === criterionId)
  ) {
    return `NODE_NOT_FOUND：验收条件不属于该事项：${criterionId}`;
  }
  if (!isVerificationMethodValue(form.method)) {
    return `INVALID_ARGUMENT：method 非法：${String(form.method)}（可选 ${VERIFICATION_METHODS.join(' / ')}）`;
  }
  if (!isVerificationOutcomeValue(form.outcome)) {
    return `INVALID_ARGUMENT：outcome 非法：${String(form.outcome)}（可选 ${VERIFICATION_OUTCOMES.join(' / ')}）`;
  }
  const attempt = typeof form.attempt === 'string' ? form.attempt.trim() : '';
  if (attempt.length === 0 || attempt.length > VERIFICATION_ATTEMPT_MAX_LENGTH) {
    return `INVALID_ARGUMENT：尝试 attempt 去空白后必须是 1–${VERIFICATION_ATTEMPT_MAX_LENGTH} 字：${attempt.length}`;
  }
  const reason = typeof form.reason === 'string' ? form.reason.trim() : '';
  if (reason.length === 0 || reason.length > VERIFICATION_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：原因 reason 去空白后必须是 1–${VERIFICATION_REASON_MAX_LENGTH} 字：${reason.length}`;
  }
  if (!Array.isArray(form.evidenceIds)) {
    return 'INVALID_ARGUMENT：evidenceIds 必须是数组';
  }
  if (form.evidenceIds.length > VERIFICATION_EVIDENCE_LIMIT) {
    return `INVALID_ARGUMENT：evidenceIds 不能超过 ${VERIFICATION_EVIDENCE_LIMIT} 条：${form.evidenceIds.length}`;
  }
  const knownEvidence =
    context.evidence === undefined
      ? null
      : new Set(context.evidence.map((evidence) => evidence.id));
  const seen = new Set<string>();
  for (const raw of form.evidenceIds) {
    const evidenceId = typeof raw === 'string' ? raw.trim() : '';
    if (evidenceId.length === 0) return 'INVALID_ARGUMENT：evidenceIds 不能包含空 id';
    if (seen.has(evidenceId)) return `DUPLICATE：evidenceIds 重复：${evidenceId}`;
    if (knownEvidence !== null && !knownEvidence.has(evidenceId)) {
      return `NODE_NOT_FOUND：证据不属于该事项：${evidenceId}`;
    }
    seen.add(evidenceId);
  }
  return null;
}

/** 服务端 / 本地错误统一文案：保留错误码，失败不伪装成功。 */
export function verificationErrorText(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : String(caught);
  const record = caught as { code?: unknown; applied?: unknown } | null;
  const code = record?.code;
  let text = typeof code === 'string' && code.length > 0 ? `${code}：${message}` : message;
  if (typeof record?.applied === 'number' && record.applied > 0) {
    text += `（已执行 ${record.applied} 步）`;
  }
  return text;
}
