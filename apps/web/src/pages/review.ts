import {
  CHALLENGE_ATTEMPT_MAX_LENGTH,
  CHALLENGE_EVIDENCE_LIMIT,
  CHALLENGE_METHODS,
  CHALLENGE_OUTCOMES,
  CHALLENGE_REASON_MAX_LENGTH,
  REVIEW_FALSIFICATION_HINT_CODES,
  REVIEW_FINDING_KINDS,
  REVIEW_INDEPENDENCE_VALUES,
  REVIEW_FINDING_STATUSES,
  REVIEW_REASON_MAX_LENGTH,
  REVIEW_VERDICTS,
  challengeSummaryOf,
  isChallengeMethod,
  isChallengeOutcome,
  type ChallengeCriterionStatus,
  type ChallengeCriterionSummary,
  type ChallengeHintCode,
  type ChallengeMethod,
  type ChallengeOutcome,
  type ChallengeOutcomeCounts,
  type ChallengeProjection,
  type ChallengeRecord,
  type ChangeRecord,
  type CheckOutcome,
  type Command,
  type CriterionStatus,
  type ReviewFalsificationHintCode,
  type ReviewFinding,
  type ReviewFindingKind,
  type ReviewFindingStatus,
  type ReviewIndependence,
  type ReviewPacket,
  type ReviewPacketCriterion,
  type ReviewPacketEvidence,
  type ReviewRecord,
  type ReviewVerdict,
  type ThreadReviewEntry,
} from '@project-engine/core';

/**
 * 独立审查面板的纯函数：
 *
 * 审查包分节、逐条条件发现草稿、record_review 命令构造、过期与结论文案。
 * 页面只负责展示与提交；这里不读时钟、不改 state，也不提前判定服务端结果。
 * 审查包字段全部来自 core 的 review/v1 投影（与 CLI `rdhub review` 同一函数）。
 */

const UNKNOWN = '未知';
const NONE = '（无）';
const NOT_FILLED = '（未填写）';

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function percent(value: number | null): string {
  return value === null ? UNKNOWN : `${Math.round(value * 100)}%`;
}

function yesNo(value: boolean): string {
  return value ? '是' : '否';
}

function textOr(value: string, fallback: string): string {
  return value.trim().length === 0 ? fallback : oneLine(value);
}

// ---------------------------------------------------------------------------
// 文案：结论、发现状态、过期
// ---------------------------------------------------------------------------

export const REVIEW_VERDICT_LABEL: Record<ReviewVerdict, string> = {
  approve: '通过（approve）',
  reject: '驳回（reject）',
};

/** 旧 / 坏事件缺失结论时显式「未知」，不猜 approve。 */
export function reviewVerdictLabel(verdict: ReviewVerdict | null): string {
  return verdict === null ? '未知结论' : REVIEW_VERDICT_LABEL[verdict];
}

export const REVIEW_FINDING_STATUS_LABEL: Record<ReviewFindingStatus, string> = {
  pass: '满足（pass）',
  fail: '不满足（fail）',
  blocked: '受阻（blocked）',
  concern: '有保留（concern）',
};

/** 草稿状态：none 表示该条件不提交发现。 */
export type ReviewFindingDraftStatus = ReviewFindingStatus | 'none';

export const REVIEW_FINDING_DRAFT_STATUS_LABEL: Record<ReviewFindingDraftStatus, string> = {
  none: '不记录',
  ...REVIEW_FINDING_STATUS_LABEL,
};

/** 发现类型文案；与 CLI 的 kind 取值同源，包含原始 code 以便对照。 */
export const REVIEW_FINDING_KIND_LABEL: Record<ReviewFindingKind, string> = {
  evidence: '证据问题（evidence）',
  check: '检查问题（check）',
  counterexample: '反例（counterexample）',
  drift: '漂移（drift）',
  other: '其它（other）',
};

export function reviewFindingKindLabel(kind: ReviewFindingKind | string): string {
  return (
    REVIEW_FINDING_KIND_LABEL[kind as ReviewFindingKind] ??
    `未知类型（${String(kind)}）`
  );
}

/** 可证伪性提示码文案；启发式提示，不是审查结论。 */
export const REVIEW_FALSIFICATION_HINT_LABEL: Record<ReviewFalsificationHintCode, string> = {
  no_check: '未检查（no_check）',
  check_failed: '检查未通过（check_failed）',
  check_stale: '检查已过期（check_stale）',
  change_after_review: '审查后有改动（change_after_review）',
  no_review_with_change: '有改动但未审查（no_review_with_change）',
  evidence_before_change: '证据早于改动（evidence_before_change）',
};

export function reviewFalsificationHintLabel(code: ReviewFalsificationHintCode | string): string {
  return (
    REVIEW_FALSIFICATION_HINT_LABEL[code as ReviewFalsificationHintCode] ??
    `未知提示（${String(code)}）`
  );
}

/** 挑战覆盖状态文案；未知状态不伪造成通过，unknown 明确标为未验证。 */
export const CHALLENGE_STATUS_LABEL: Record<ChallengeCriterionStatus, string> = {
  unrecorded: '未挑战（unrecorded）',
  refuted: '反证成立（refuted）',
  survived: '幸存（survived）',
  unknown: '未验证（unknown）',
};

export function challengeStatusLabel(status: ChallengeCriterionStatus | string): string {
  return (
    CHALLENGE_STATUS_LABEL[status as ChallengeCriterionStatus] ??
    `未知状态（${String(status)}）`
  );
}

/** 挑战方法文案；包含原始 code 以便对照 CLI。 */
export const CHALLENGE_METHOD_LABEL: Record<ChallengeMethod, string> = {
  counterexample: '反例（counterexample）',
  test: '测试（test）',
  inspection: '检查（inspection）',
  question: '提问（question）',
};

export function challengeMethodLabel(method: ChallengeMethod | string): string {
  return (
    CHALLENGE_METHOD_LABEL[method as ChallengeMethod] ??
    `未知方法（${String(method)}）`
  );
}

/** 挑战结论文案；unknown 明确标为未验证，不算通过。 */
export const CHALLENGE_OUTCOME_LABEL: Record<ChallengeOutcome, string> = {
  refuted: '反证成立（refuted）',
  survived: '幸存（survived）',
  unknown: '未验证（unknown）',
};

export function challengeOutcomeLabel(outcome: ChallengeOutcome | string): string {
  return (
    CHALLENGE_OUTCOME_LABEL[outcome as ChallengeOutcome] ??
    `未知结论（${String(outcome)}）`
  );
}

/** 挑战状态对应的视觉语义：refuted 警示、survived 通过、unknown 未验证。 */
export function challengeStatusTone(
  status: ChallengeCriterionStatus,
): 'neutral' | 'danger' | 'ok' | 'warn' {
  if (status === 'refuted') return 'danger';
  if (status === 'survived') return 'ok';
  if (status === 'unknown') return 'warn';
  return 'neutral';
}

/** 挑战提示码文案；启发式提示，不是审查结论。 */
export const CHALLENGE_HINT_LABEL: Record<ChallengeHintCode, string> = {
  no_challenge: '未挑战（no_challenge）',
  challenge_refuted: '反证成立（challenge_refuted）',
  challenge_unknown: '未验证（challenge_unknown）',
  challenge_stale: '挑战可能陈旧（challenge_stale）',
};

/** 兼容别名：挑战提示文案。 */
export const REVIEW_CHALLENGE_HINT_LABEL = CHALLENGE_HINT_LABEL;

export function challengeHintLabel(code: ChallengeHintCode | string): string {
  return (
    CHALLENGE_HINT_LABEL[code as ChallengeHintCode] ??
    `未知挑战提示（${String(code)}）`
  );
}

export const reviewChallengeHintLabel = challengeHintLabel;

// ---------------------------------------------------------------------------
// 反证台账：覆盖视图与记录表单（只读投影 / 命令构造，不重算规则）
// ---------------------------------------------------------------------------

export interface ChallengeRecordView {
  record: ChallengeRecord;
  methodLabel: string;
  outcomeLabel: string;
  evidenceLabel: string;
}

export interface ChallengeCriterionView {
  criterionId: string;
  description: string | null;
  required: boolean | null;
  status: ChallengeCriterionStatus;
  statusLabel: string;
  tone: 'neutral' | 'danger' | 'ok' | 'warn';
  /** unknown 明确标为未验证，绝不折算为通过。 */
  unverified: boolean;
  latest: ChallengeRecordView | null;
  counts: ChallengeOutcomeCounts;
  countsLabel: string;
  /** 全部历史，保持 core 的旧 → 新顺序。 */
  history: ChallengeRecordView[];
  stale: boolean;
  staleLabel: string | null;
  hints: ChallengeHintCode[];
  hintLabels: string[];
}

function challengeRecordView(record: ChallengeRecord): ChallengeRecordView {
  return {
    record,
    methodLabel: challengeMethodLabel(record.method),
    outcomeLabel: challengeOutcomeLabel(record.outcome),
    evidenceLabel:
      record.evidenceIds.length === 0 ? '无证据' : record.evidenceIds.join('、'),
  };
}

/**
 * 由 challenge/v1 投影与最近改动 / 审查 revision 派生页面视图。
 *
 * 顺序与条件描述来自 core 投影；陈旧与提示复用 challengeSummaryOf，
 * 页面只做文案与色调映射，不自行判定通过或过期。
 */
export function challengeCriterionViews(
  projection: ChallengeProjection,
  latestChangeRevision: number | null = null,
  latestReviewRevision: number | null = null,
): ChallengeCriterionView[] {
  return projection.criteria.map((coverage) => {
    const summary: ChallengeCriterionSummary = challengeSummaryOf({
      coverage,
      latestChangeRevision,
      latestReviewRevision,
    });
    return {
      criterionId: summary.criterionId,
      description: summary.description,
      required: summary.required,
      status: summary.status,
      statusLabel: challengeStatusLabel(summary.status),
      tone: challengeStatusTone(summary.status),
      unverified: summary.status === 'unknown',
      latest: summary.latest === null ? null : challengeRecordView(summary.latest),
      counts: summary.counts,
      countsLabel: `反证成立 ${summary.counts.refuted} · 幸存 ${summary.counts.survived} · 未验证 ${summary.counts.unknown}`,
      history: coverage.history.map(challengeRecordView),
      stale: summary.stale,
      staleLabel: summary.stale ? '陈旧：最新挑战之后有改动或审查' : null,
      hints: [...summary.hints],
      hintLabels: summary.hints.map((code) => challengeHintLabel(code)),
    };
  });
}

export interface ChallengeForm {
  criterionId: string;
  /** 未选择时为 ''，校验阶段明确报错。 */
  method: ChallengeMethod | '';
  outcome: ChallengeOutcome | '';
  attempt: string;
  reason: string;
  evidenceIds: string[];
}

/** 新表单默认不预选 method / outcome，也不带证据。 */
export function emptyChallengeForm(criterionId: string): ChallengeForm {
  return { criterionId, method: '', outcome: '', attempt: '', reason: '', evidenceIds: [] };
}

export interface ChallengeValidationContext {
  criteria?: readonly Pick<ReviewPacketCriterion, 'id'>[];
  evidence?: readonly Pick<ReviewPacketEvidence, 'id'>[];
}

/**
 * 反证记录表单校验：与命令层 / schema 同口径提前报错，最终仍由服务端把关。
 */
export function challengeFormError(
  form: ChallengeForm,
  context: ChallengeValidationContext = {},
): string | null {
  const criterionId = typeof form.criterionId === 'string' ? form.criterionId.trim() : '';
  if (criterionId.length === 0) return 'INVALID_ARGUMENT：验收条件 id 不能为空';
  if (
    context.criteria !== undefined &&
    !context.criteria.some((criterion) => criterion.id === criterionId)
  ) {
    return `NODE_NOT_FOUND：验收条件不属于该事项：${criterionId}`;
  }
  if (!isChallengeMethod(form.method)) {
    return `INVALID_ARGUMENT：method 非法：${String(form.method)}（可选 ${CHALLENGE_METHODS.join(' / ')}）`;
  }
  if (!isChallengeOutcome(form.outcome)) {
    return `INVALID_ARGUMENT：outcome 非法：${String(form.outcome)}（可选 ${CHALLENGE_OUTCOMES.join(' / ')}）`;
  }
  const attempt = typeof form.attempt === 'string' ? form.attempt.trim() : '';
  if (attempt.length === 0 || attempt.length > CHALLENGE_ATTEMPT_MAX_LENGTH) {
    return `INVALID_ARGUMENT：尝试 attempt 去空白后必须是 1–${CHALLENGE_ATTEMPT_MAX_LENGTH} 字：${attempt.length}`;
  }
  const reason = typeof form.reason === 'string' ? form.reason.trim() : '';
  if (reason.length === 0 || reason.length > CHALLENGE_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：原因 reason 去空白后必须是 1–${CHALLENGE_REASON_MAX_LENGTH} 字：${reason.length}`;
  }
  if (!Array.isArray(form.evidenceIds)) {
    return 'INVALID_ARGUMENT：evidenceIds 必须是数组';
  }
  if (form.evidenceIds.length > CHALLENGE_EVIDENCE_LIMIT) {
    return `INVALID_ARGUMENT：evidenceIds 不能超过 ${CHALLENGE_EVIDENCE_LIMIT} 条：${form.evidenceIds.length}`;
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

/**
 * 只构造 record_challenge 命令：去首尾空白、空证据不带字段。
 * 不校验、不执行；调用方必须先通过 challengeFormError。
 */
export function challengeRecordCommand(itemId: string, form: ChallengeForm): Command {
  if (itemId.trim().length === 0) {
    throw new Error('INVALID_ARGUMENT：事项 id 不能为空');
  }
  const invalid = challengeFormError(form);
  if (invalid !== null) throw new Error(invalid);
  const evidenceIds = form.evidenceIds.map((id) => id.trim());
  return {
    type: 'record_challenge',
    itemId,
    criterionId: form.criterionId.trim(),
    method: form.method as ChallengeMethod,
    outcome: form.outcome as ChallengeOutcome,
    attempt: form.attempt.trim(),
    reason: form.reason.trim(),
    ...(evidenceIds.length === 0 ? {} : { evidenceIds }),
  };
}

/** 审查独立性文案；只陈述操作者事实，不评价审查质量。 */
export const REVIEW_INDEPENDENCE_LABEL: Record<ReviewIndependence, string> = {
  self: '同一操作者（self）',
  independent: '独立（independent）',
  unknown: '未知（unknown）',
};

export function reviewIndependenceLabel(value: ReviewIndependence | string): string {
  return (
    REVIEW_INDEPENDENCE_LABEL[value as ReviewIndependence] ??
    `未知（${String(value)}）`
  );
}

export interface ReviewExpiryView {
  state: 'none' | 'current' | 'expired';
  label: string;
  detail: string;
  tone: 'neutral' | 'ok' | 'warn';
}

/**
 * 最新审查结论的过期文案。
 *
 * 过期与否由 core 的 buildThreadReview 判定（契约变更事件闭集），这里只解释结果：
 * 不重新比较 revision，也不把「没有结论」当成有效结论。
 */
export function reviewExpiryView(entry: ThreadReviewEntry | null): ReviewExpiryView {
  if (entry === null) {
    return {
      state: 'none',
      label: '未审查',
      detail: '该事项还没有审查结论；提交后会记录当时的条件状态快照。',
      tone: 'neutral',
    };
  }
  if (entry.expired) {
    const change = entry.expiredBy;
    return {
      state: 'expired',
      label: '结论已过期',
      detail:
        change === null
          ? `结论记录于 revision ${entry.projectRevision}，之后发生了契约变更；请重新审查。`
          : `revision ${change.revision} 的 ${change.type} 变更晚于结论（revision ${entry.projectRevision}）；请重新审查。`,
      tone: 'warn',
    };
  }
  const reviewed =
    entry.reviewedRevision === null ? '' : `（审查时 revision ${entry.reviewedRevision}）`;
  return {
    state: 'current',
    label: '结论有效',
    detail: `最新结论记录于 revision ${entry.projectRevision}${reviewed}，之后没有契约变更。`,
    tone: 'ok',
  };
}

// ---------------------------------------------------------------------------
// 审查包分节：只投影 ReviewPacket，不重算规则
// ---------------------------------------------------------------------------

export type ReviewSectionId =
  | 'contract'
  | 'criteria'
  | 'evidence'
  | 'checks'
  | 'falsification'
  | 'questions';

export interface ReviewSection {
  id: ReviewSectionId;
  title: string;
  /** 不含标题的 Markdown 正文；空集合也必须给出明确占位。 */
  lines: string[];
}

const CRITERION_STATUS_LABEL: Record<CriterionStatus, string> = {
  met: '满足',
  unmet: '未满足',
  unknown: '未知',
};

const CHECK_OUTCOME_LABEL: Record<CheckOutcome, string> = {
  pass: '通过',
  fail: '未通过',
  stale: '已过期',
  none: '未检查',
};

function contractLines(packet: ReviewPacket): string[] {
  const item = packet.item;
  const contract = packet.contract;
  return [
    `- 审查包：${oneLine(item.name)}（${item.id}）· ${packet.schemaVersion}`,
    `- 项目：${packet.projectId} · revision ${packet.revision}`,
    `- 生成于：${packet.generatedAt}`,
    `- 类型：${item.type} · 状态：${item.status} · 负责人：${item.owner ?? UNKNOWN}`,
    `- 父容器：${item.parentId ?? UNKNOWN} · 叶子：${yesNo(item.isLeaf)}`,
    `- 目标说明：${textOr(item.goal, NOT_FILLED)}`,
    `- 进度：${percent(contract.progress.value)}（来源 ${contract.progress.source}，策略 ${contract.progress.strategyVersion}，已确认 ${yesNo(contract.progress.accepted)}）`,
    `- ready：${yesNo(contract.ready)}`,
    '',
    '### 验收',
    `- 通过：${yesNo(contract.acceptance.accepted)}`,
    `- 未满足的必要条件：${
      contract.acceptance.unmetRequiredCriteria.length === 0
        ? NONE
        : contract.acceptance.unmetRequiredCriteria.join('、')
    }`,
    `- 未完成子事项：${
      contract.acceptance.incompleteChildren.length === 0
        ? NONE
        : contract.acceptance.incompleteChildren.join('、')
    }`,
    `- 原因：${
      contract.acceptance.reasons.length === 0
        ? NONE
        : contract.acceptance.reasons.map(oneLine).join('；')
    }`,
    `- 依赖阻塞：${
      contract.blockedBy.length === 0
        ? NONE
        : contract.blockedBy
            .map(
              (reason) =>
                `${reason.type}（${reason.prerequisiteId}${
                  reason.rootCauseId === null ? '' : `，根因 ${reason.rootCauseId}`
                }）`,
            )
            .join('；')
    }`,
  ];
}

function criteriaLines(packet: ReviewPacket): string[] {
  const required = packet.criteria.filter((criterion) => criterion.required).length;
  return [
    `- 合计 ${packet.criteria.length} 条（必要 ${required}，可选 ${packet.criteria.length - required}）`,
    ...(packet.criteria.length === 0
      ? ['（无验收条件）']
      : packet.criteria.map(
          (criterion) =>
            `- [${CRITERION_STATUS_LABEL[criterion.status]}] ${
              criterion.required ? '必要' : '可选'
            } ${oneLine(criterion.description)}（${criterion.id}）· 证据 ${
              criterion.evidenceIds.length
            } 条 · 检查 ${CHECK_OUTCOME_LABEL[criterion.check]}`,
        )),
  ];
}

function evidenceLines(packet: ReviewPacket): string[] {
  return [
    `- 合计 ${packet.evidence.length} 条`,
    ...(packet.evidence.length === 0
      ? ['（无证据）']
      : packet.evidence.map((evidence) => {
          const description =
            evidence.description.trim().length === 0 ? '' : ` · ${oneLine(evidence.description)}`;
          const criteria =
            evidence.criterionIds.length === 0
              ? ''
              : ` · 条件 ${evidence.criterionIds.join('、')}`;
          return `- ${oneLine(evidence.uri)}（${evidence.id}）${description} · ${evidence.createdAt}${criteria}`;
        })),
  ];
}

function checksLines(packet: ReviewPacket): string[] {
  const checked = packet.checks.filter((check) => check.outcome !== 'none');
  return [
    `- 合计 ${packet.checks.length} 条，已检查 ${checked.length} 条`,
    ...(checked.length === 0
      ? ['（还没有检查结论）']
      : checked.map((check) => {
          const extras = [
            check.exitCode === null ? null : `退出码 ${check.exitCode}`,
            check.timedOut ? '超时' : null,
            check.durationMs === null ? null : `${check.durationMs}ms`,
            check.occurredAt,
            check.command,
          ].filter((value): value is string => value !== null);
          return `- ${check.criterionId}：${CHECK_OUTCOME_LABEL[check.outcome]}${
            extras.length === 0 ? '' : `（${extras.join('，')}）`
          }`;
        })),
  ];
}

function falsificationLines(packet: ReviewPacket): string[] {
  return [
    `- 合计 ${packet.falsification.length} 条（启发式提示，不是审查结论）`,
    ...(packet.falsification.length === 0
      ? ['（无必要条件）']
      : packet.falsification.map((entry) => {
          const evidence =
            entry.evidence.count === 0
              ? '证据 0'
              : `证据 ${entry.evidence.count}${
                  entry.evidence.summary === null ? '' : ` · ${entry.evidence.summary}`
                }`;
          const change =
            entry.latestChangeRevision === null ? NONE : `revision ${entry.latestChangeRevision}`;
          const review =
            entry.latestReviewRevision === null ? NONE : `revision ${entry.latestReviewRevision}`;
          const hints =
            entry.hints.length === 0
              ? NONE
              : entry.hints.map((code) => reviewFalsificationHintLabel(code)).join('、');
          const challenge = entry.challenge as typeof entry.challenge | undefined;
          const challengeText =
            challenge === undefined
              ? '挑战（未携带）'
              : `挑战 ${challengeStatusLabel(challenge.status)} · refuted ${challenge.counts.refuted} · survived ${challenge.counts.survived} · unknown ${challenge.counts.unknown} · 挑战提示 ${
                  challenge.hints.length === 0
                    ? NONE
                    : challenge.hints.map((code) => challengeHintLabel(code)).join('、')
                }${challenge.stale ? ' · 已陈旧' : ''} · 启发式`;
          return `- ${oneLine(entry.claim)}（${entry.criterionId}）· ${evidence} · 检查 ${
            CHECK_OUTCOME_LABEL[entry.check]
          } · 最近改动 ${change} · 最近审查 ${review} · 提示 ${hints} · ${challengeText}`;
        })),
  ];
}

function questionLines(packet: ReviewPacket): string[] {
  return [
    `- 合计 ${packet.openQuestions.length} 条`,
    ...(packet.openQuestions.length === 0
      ? ['（无未决问题）']
      : packet.openQuestions.map(
          (question) =>
            `- [${question.code}] ${oneLine(question.message)}${
              question.criterionId === null ? '' : `（条件 ${question.criterionId}）`
            }`,
        )),
  ];
}

/** 固定顺序：契约 → 条件 → 证据 → 检查 → 可证伪性 → 未决问题（与 CLI 一致）。 */
export function reviewPacketSections(packet: ReviewPacket): ReviewSection[] {
  return [
    { id: 'contract', title: '契约', lines: contractLines(packet) },
    { id: 'criteria', title: '验收条件', lines: criteriaLines(packet) },
    { id: 'evidence', title: '证据', lines: evidenceLines(packet) },
    { id: 'checks', title: '检查结论', lines: checksLines(packet) },
    { id: 'falsification', title: '可证伪性', lines: falsificationLines(packet) },
    { id: 'questions', title: '未决问题', lines: questionLines(packet) },
  ];
}

// ---------------------------------------------------------------------------
// 审查历史：顺序与描述解析
// ---------------------------------------------------------------------------

export interface ReviewHistoryFindingView {
  criterionId: string;
  /** 当前验收条件描述；条件已不存在时为 null。 */
  description: string | null;
  status: ReviewFindingStatus;
  statusLabel: string;
  kind: ReviewFindingKind;
  kindLabel: string;
  evidenceId: string | null;
  changeId: string | null;
  /** 目标读时解析后的展示文案；悬空 id 显示为未知。 */
  targets: string[];
  note: string;
}

export interface ReviewHistoryEntryView {
  record: ReviewRecord;
  verdictLabel: string;
  reason: string;
  independence: ReviewIndependence;
  independenceLabel: string;
  independenceDetail: string;
  findings: ReviewHistoryFindingView[];
  criteria: Array<{ criterionId: string; description: string | null; status: CriterionStatus }>;
}

export interface ReviewHistoryView {
  /** 没有任何结论：页面显式空态，不渲染伪造记录。 */
  empty: boolean;
  total: number;
  entries: ReviewHistoryEntryView[];
}

export interface ReviewHistoryContext {
  evidence?: readonly Pick<ReviewPacketEvidence, 'id' | 'uri'>[];
  /** 该事项的完整改动列表（不受审查包 changes 分节截断影响）。 */
  changes?: readonly { changeId: string; commit: string }[];
  itemId?: string;
}

function asHistoryContext(
  input: ReviewHistoryContext | ReviewPacket | undefined,
): ReviewHistoryContext {
  if (input === undefined) return {};
  if ('changes' in input && !Array.isArray(input.changes) && input.changes !== undefined) {
    const packet = input as ReviewPacket;
    return {
      evidence: packet.evidence,
      // 审查包的 changes 列表可能被截断；截断时只能解析其中已有的记录，但不伪造。
      changes: packet.changes.records,
      itemId: packet.item.id,
    };
  }
  return input as ReviewHistoryContext;
}

function evidenceTargetLabel(
  evidenceId: string,
  evidenceOf: ReadonlyMap<string, string>,
): string {
  const uri = evidenceOf.get(evidenceId);
  return uri === undefined ? `未知证据（${evidenceId}）` : `证据 ${uri}（${evidenceId}）`;
}

function changeTargetLabel(changeId: string, changeOf: ReadonlyMap<string, string>): string {
  const commit = changeOf.get(changeId);
  return commit === undefined
    ? `未知改动（${changeId}）`
    : `改动 ${commit.slice(0, 12)}（${changeId}）`;
}

function independenceDetailOf(record: ReviewRecord): string {
  if (record.independence === 'independent') {
    const basis =
      record.basisEventId === null
        ? '最近完成性事件'
        : `最近完成性事件 ${record.basisEventId}`;
    return `${basis}的操作者为 ${record.basisActorId ?? UNKNOWN}，与审查者 ${record.actorId} 不同。`;
  }
  if (record.independence === 'self') {
    const basis =
      record.basisEventId === null
        ? '最近完成性事件'
        : `最近完成性事件 ${record.basisEventId}`;
    return `${basis}的操作者为 ${record.basisActorId ?? UNKNOWN}，与审查者相同：属于自审，不冒充独立审查。`;
  }
  return '没有可比较的完成性事件，或旧审查未记录独立性快照，无法判断。';
}

/**
 * 审查历史视图。
 *
 * 不重排：输入顺序即 core projectReviews 的固定顺序（最新在前）。
 * 条件描述、证据 uri 与改动 commit 读时从当前投影解析；悬空 id 保留并显示为未知，
 * 不伪造描述或目标。kind 缺省按 core 口径为 other。
 */
export function reviewHistoryView(
  records: readonly ReviewRecord[],
  criteria: readonly ReviewPacketCriterion[],
  context?: ReviewHistoryContext | ReviewPacket,
): ReviewHistoryView {
  const resolved = asHistoryContext(context);
  const descriptionOf = new Map(
    criteria.map((criterion) => [criterion.id, criterion.description] as const),
  );
  const evidenceOf = new Map((resolved.evidence ?? []).map((entry) => [entry.id, entry.uri] as const));
  const changeOf = new Map(
    (resolved.changes ?? []).map((entry) => [entry.changeId, entry.commit] as const),
  );
  const entries = records.map((record): ReviewHistoryEntryView => {
    const rawIndependence = record.independence as string | undefined;
    const independence: ReviewIndependence =
      rawIndependence !== undefined &&
      (REVIEW_INDEPENDENCE_VALUES as readonly string[]).includes(rawIndependence)
        ? (rawIndependence as ReviewIndependence)
        : 'unknown';
    return {
      record,
      verdictLabel: reviewVerdictLabel(record.verdict),
      reason: record.reason === null ? '（未记录原因）' : record.reason,
      independence,
      independenceLabel: reviewIndependenceLabel(independence),
      independenceDetail: independenceDetailOf({ ...record, independence }),
      findings: record.findings.map((finding) => {
        const kind = finding.kind ?? 'other';
        const evidenceId = finding.evidenceId ?? null;
        const changeId = finding.changeId ?? null;
        const targets = [
          ...(evidenceId === null ? [] : [evidenceTargetLabel(evidenceId, evidenceOf)]),
          ...(changeId === null ? [] : [changeTargetLabel(changeId, changeOf)]),
        ];
        return {
          criterionId: finding.criterionId,
          description: descriptionOf.get(finding.criterionId) ?? null,
          status: finding.status,
          statusLabel: REVIEW_FINDING_STATUS_LABEL[finding.status],
          kind,
          kindLabel: reviewFindingKindLabel(kind),
          evidenceId,
          changeId,
          targets,
          note: finding.note,
        };
      }),
      criteria: record.criteria.map((snapshot) => ({
        criterionId: snapshot.criterionId,
        description: descriptionOf.get(snapshot.criterionId) ?? null,
        status: snapshot.status,
      })),
    };
  });
  return { empty: entries.length === 0, total: entries.length, entries };
}

// ---------------------------------------------------------------------------
// 逐条条件发现草稿与表单
// ---------------------------------------------------------------------------

export interface ReviewFindingDraft {
  criterionId: string;
  /** none：不提交该条发现。 */
  status: ReviewFindingDraftStatus;
  /** 发现类型；缺省 other（与 core 旧事件同口径）。 */
  kind?: ReviewFindingKind;
  /** 可选目标：证据 id（必须属于该条件）。 */
  evidenceId?: string;
  /** 可选目标：改动 id（必须属于该事项）。 */
  changeId?: string;
  note: string;
}

export interface ReviewForm {
  verdict: ReviewVerdict;
  reason: string;
  findings: ReviewFindingDraft[];
}

/** 每条验收条件一行草稿；默认不记录，绝不替用户预判 pass 或目标。 */
export function reviewFindingDrafts(packet: Pick<ReviewPacket, 'criteria'>): ReviewFindingDraft[] {
  return packet.criteria.map((criterion) => ({
    criterionId: criterion.id,
    status: 'none',
    kind: 'other',
    evidenceId: '',
    changeId: '',
    note: '',
  }));
}

/**
 * 把已有草稿对齐到当前条件列表：按条件顺序保留同 id 的状态、类型、目标与说明，
 * 新条件补 none，已删除的条件丢弃（不能提交到不存在的条件）。
 */
export function reconcileReviewDrafts(
  drafts: readonly ReviewFindingDraft[],
  criteria: readonly ReviewPacketCriterion[],
): ReviewFindingDraft[] {
  const byId = new Map(drafts.map((draft) => [draft.criterionId, draft] as const));
  return criteria.map((criterion) => {
    const existing = byId.get(criterion.id);
    return {
      criterionId: criterion.id,
      status: existing?.status ?? 'none',
      kind: existing?.kind ?? 'other',
      evidenceId: existing?.evidenceId ?? '',
      changeId: existing?.changeId ?? '',
      note: existing?.note ?? '',
    };
  });
}

/** 校验上下文：审查包、显式字段或旧签名的条件数组都可以。 */
export interface ReviewValidationContext {
  criteria?: readonly ReviewPacketCriterion[];
  evidence?: readonly Pick<ReviewPacketEvidence, 'id' | 'criterionIds'>[];
  changes?: readonly Pick<ChangeRecord, 'changeId' | 'itemId'>[];
  itemId?: string;
  /** 审查包 changes 分节被截断时，不能用它判断改动不存在。 */
  changesComplete?: boolean;
}

type ReviewValidationInput =
  | readonly ReviewPacketCriterion[]
  | ReviewPacket
  | (ReviewValidationContext & {
      criteria: readonly ReviewPacketCriterion[];
    });

interface ResolvedValidationContext {
  criteria: readonly ReviewPacketCriterion[];
  evidence: readonly Pick<ReviewPacketEvidence, 'id' | 'criterionIds'>[] | undefined;
  changes: readonly Pick<ChangeRecord, 'changeId' | 'itemId'>[] | undefined;
  itemId: string | undefined;
}

function resolveValidationContext(input: ReviewValidationInput): ResolvedValidationContext {
  if (Array.isArray(input)) {
    return { criteria: input, evidence: undefined, changes: undefined, itemId: undefined };
  }
  const raw = input as ReviewPacket | (ReviewValidationContext & {
    criteria: readonly ReviewPacketCriterion[];
  });
  if ('item' in raw && 'changes' in raw && !Array.isArray(raw.changes)) {
    const packet = raw as ReviewPacket;
    return {
      criteria: packet.criteria,
      evidence: packet.evidence,
      changes: packet.changes.truncated ? undefined : packet.changes.records,
      itemId: packet.item.id,
    };
  }
  const context = raw as ReviewValidationContext & {
    criteria: readonly ReviewPacketCriterion[];
  };
  return {
    criteria: context.criteria,
    evidence: context.evidence,
    changes: context.changes,
    itemId: context.itemId,
  };
}

/** 发现说明上限；与命令 schema 的 note.max(2000) 同口径。 */
export const REVIEW_NOTE_MAX_LENGTH = 2000;

/**
 * 表单校验：与命令层 / schema 同口径地提前报错，最终仍由服务端把关。
 *
 * - 原因去空白后 1–2000 字；
 * - 发现必须引用存在的条件、同一条件只能一次、kind 属于固定五种、说明不超过 2000 字；
 * - 提供的 evidenceId 必须存在且属于该条件；提供的 changeId 必须存在且属于该事项；
 * - approve 不能携带 fail / blocked（reject 不限）。
 *
 * 旧签名 `(form, criteria)` 仍可用；传入审查包或上下文时额外校验目标归属。
 */
export function reviewFormError(
  form: ReviewForm,
  input: ReviewValidationInput,
): string | null {
  const context = resolveValidationContext(input);
  const criteria = context.criteria;
  if (!(REVIEW_VERDICTS as readonly string[]).includes(form.verdict)) {
    return `INVALID_ARGUMENT：审查结论非法：${String(form.verdict)}（可选 approve / reject）`;
  }
  const reason = form.reason.trim();
  if (reason.length === 0) return 'INVALID_ARGUMENT：审查原因必填';
  if (reason.length > REVIEW_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：审查原因不能超过 ${REVIEW_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }

  const known = new Set(criteria.map((criterion) => criterion.id));
  const criterionById = new Map(criteria.map((criterion) => [criterion.id, criterion] as const));
  const evidenceIds = new Set((context.evidence ?? []).map((evidence) => evidence.id));
  const changeById = new Map(
    (context.changes ?? []).map((change) => [change.changeId, change] as const),
  );
  const seen = new Set<string>();
  for (const draft of form.findings) {
    // none 不会进入命令，也就不参与条件存在性 / 重复 / 目标校验。
    if (draft.status === 'none') continue;
    if (!known.has(draft.criterionId)) {
      return `NODE_NOT_FOUND：验收条件不存在：${draft.criterionId}`;
    }
    if (seen.has(draft.criterionId)) {
      return `DUPLICATE：同一验收条件重复发现：${draft.criterionId}`;
    }
    seen.add(draft.criterionId);
    if (!(REVIEW_FINDING_STATUSES as readonly string[]).includes(draft.status)) {
      return `INVALID_ARGUMENT：审查发现状态非法：${String(draft.status)}（可选 pass / fail / blocked / concern）`;
    }
    const kind = draft.kind ?? 'other';
    if (!(REVIEW_FINDING_KINDS as readonly string[]).includes(kind)) {
      return `INVALID_ARGUMENT：审查发现类型非法：${String(draft.kind)}（可选 evidence / check / counterexample / drift / other）`;
    }
    const evidenceId = draft.evidenceId?.trim() ?? '';
    if (evidenceId.length > 0) {
      const criterion = criterionById.get(draft.criterionId)!;
      if (context.evidence !== undefined && !evidenceIds.has(evidenceId)) {
        return `NODE_NOT_FOUND：证据不存在：${evidenceId}`;
      }
      if (!criterion.evidenceIds.includes(evidenceId)) {
        return `INVALID_ARGUMENT：证据不属于该条件：${evidenceId}（条件 ${draft.criterionId}）`;
      }
    }
    const changeId = draft.changeId?.trim() ?? '';
    if (changeId.length > 0 && context.changes !== undefined) {
      const change = changeById.get(changeId);
      if (change === undefined) {
        return `NODE_NOT_FOUND：改动不存在：${changeId}`;
      }
      if (context.itemId !== undefined && change.itemId !== context.itemId) {
        return `INVALID_ARGUMENT：改动不属于该事项：${changeId}（属于 ${change.itemId}）`;
      }
    }
    const note = draft.note.trim();
    if (note.length > REVIEW_NOTE_MAX_LENGTH) {
      return `INVALID_ARGUMENT：发现说明不能超过 ${REVIEW_NOTE_MAX_LENGTH} 字（${draft.criterionId} 当前 ${note.length} 字）`;
    }
  }

  if (form.verdict === 'approve') {
    const blocking = form.findings.filter(
      (draft) => draft.status === 'fail' || draft.status === 'blocked',
    );
    if (blocking.length > 0) {
      return `INVALID_ARGUMENT：approve 不能携带 fail / blocked 发现：${blocking
        .map((draft) => draft.criterionId)
        .join('、')}`;
    }
  }
  return null;
}

/**
 * 只构造命令：原因与说明去首尾空白，none 不提交，空发现不带 findings 字段；
 * kind 缺省 other，目标 id 去空白后为空则不带该字段。
 * 不校验、不执行、不改 state；调用方必须先通过 reviewFormError。
 */
export function reviewRecordCommand(itemId: string, form: ReviewForm): Command {
  const findings: ReviewFinding[] = form.findings.flatMap((draft) => {
    if (draft.status === 'none') return [];
    const evidenceId = draft.evidenceId?.trim() ?? '';
    const changeId = draft.changeId?.trim() ?? '';
    return [
      {
        criterionId: draft.criterionId,
        status: draft.status,
        kind: draft.kind ?? 'other',
        ...(evidenceId.length === 0 ? {} : { evidenceId }),
        ...(changeId.length === 0 ? {} : { changeId }),
        note: draft.note.trim(),
      },
    ];
  });
  return {
    type: 'record_review',
    itemId,
    verdict: form.verdict,
    reason: form.reason.trim(),
    ...(findings.length === 0 ? {} : { findings }),
  };
}

// ---------------------------------------------------------------------------
// 错误文案与提交保护
// ---------------------------------------------------------------------------

/**
 * 服务端 / 领域错误的统一文案：code 与原因都显示。
 * 批量命令失败带 applied 时追加已执行步数；不据此修改任何页面状态。
 */
export function reviewErrorText(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : String(caught);
  const record = caught as { code?: unknown; applied?: unknown } | null;
  const code = record?.code;
  let text = typeof code === 'string' && code.length > 0 ? `${code}：${message}` : message;
  if (typeof record?.applied === 'number' && record.applied > 0) {
    text += `（已执行 ${record.applied} 步）`;
  }
  return text;
}

/**
 * 同步提交锁：按钮禁用之外的第二道保护。
 *
 * React 的 busy state 要到下一次渲染才生效，同一 tick 的重复点击仍会进来；
 * 页面在发起请求前 tryLock，finally 里 unlock，保证只产生一条命令。
 */
export interface ReviewSubmitLock {
  isLocked(): boolean;
  /** 拿到锁返回 true；已在提交中返回 false。 */
  tryLock(): boolean;
  unlock(): void;
}

export function createReviewSubmitLock(): ReviewSubmitLock {
  let locked = false;
  return {
    isLocked: () => locked,
    tryLock: () => {
      if (locked) return false;
      locked = true;
      return true;
    },
    unlock: () => {
      locked = false;
    },
  };
}
