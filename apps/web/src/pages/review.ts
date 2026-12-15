import {
  REVIEW_FINDING_STATUSES,
  REVIEW_REASON_MAX_LENGTH,
  REVIEW_VERDICTS,
  type CheckOutcome,
  type Command,
  type CriterionStatus,
  type ReviewFinding,
  type ReviewFindingStatus,
  type ReviewPacket,
  type ReviewPacketCriterion,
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

export type ReviewSectionId = 'contract' | 'criteria' | 'evidence' | 'checks' | 'questions';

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

/** 固定顺序：契约 → 条件 → 证据 → 检查 → 未决问题。 */
export function reviewPacketSections(packet: ReviewPacket): ReviewSection[] {
  return [
    { id: 'contract', title: '契约', lines: contractLines(packet) },
    { id: 'criteria', title: '验收条件', lines: criteriaLines(packet) },
    { id: 'evidence', title: '证据', lines: evidenceLines(packet) },
    { id: 'checks', title: '检查结论', lines: checksLines(packet) },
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
  note: string;
}

export interface ReviewHistoryEntryView {
  record: ReviewRecord;
  verdictLabel: string;
  reason: string;
  findings: ReviewHistoryFindingView[];
  criteria: Array<{ criterionId: string; description: string | null; status: CriterionStatus }>;
}

export interface ReviewHistoryView {
  /** 没有任何结论：页面显式空态，不渲染伪造记录。 */
  empty: boolean;
  total: number;
  entries: ReviewHistoryEntryView[];
}

/**
 * 审查历史视图。
 *
 * 不重排：输入顺序即 core projectReviews 的固定顺序（最新在前）。
 * 条件描述读时从当前审查包解析；悬空 id 保留并显示为未知，不伪造描述。
 */
export function reviewHistoryView(
  records: readonly ReviewRecord[],
  criteria: readonly ReviewPacketCriterion[],
): ReviewHistoryView {
  const descriptionOf = new Map(
    criteria.map((criterion) => [criterion.id, criterion.description] as const),
  );
  const entries = records.map(
    (record): ReviewHistoryEntryView => ({
      record,
      verdictLabel: reviewVerdictLabel(record.verdict),
      reason: record.reason === null ? '（未记录原因）' : record.reason,
      findings: record.findings.map((finding) => ({
        criterionId: finding.criterionId,
        description: descriptionOf.get(finding.criterionId) ?? null,
        status: finding.status,
        statusLabel: REVIEW_FINDING_STATUS_LABEL[finding.status],
        note: finding.note,
      })),
      criteria: record.criteria.map((snapshot) => ({
        criterionId: snapshot.criterionId,
        description: descriptionOf.get(snapshot.criterionId) ?? null,
        status: snapshot.status,
      })),
    }),
  );
  return { empty: entries.length === 0, total: entries.length, entries };
}

// ---------------------------------------------------------------------------
// 逐条条件发现草稿与表单
// ---------------------------------------------------------------------------

export interface ReviewFindingDraft {
  criterionId: string;
  /** none：不提交该条发现。 */
  status: ReviewFindingDraftStatus;
  note: string;
}

export interface ReviewForm {
  verdict: ReviewVerdict;
  reason: string;
  findings: ReviewFindingDraft[];
}

/** 每条验收条件一行草稿；默认不记录，绝不替用户预判 pass。 */
export function reviewFindingDrafts(packet: Pick<ReviewPacket, 'criteria'>): ReviewFindingDraft[] {
  return packet.criteria.map((criterion) => ({
    criterionId: criterion.id,
    status: 'none',
    note: '',
  }));
}

/**
 * 把已有草稿对齐到当前条件列表：按条件顺序保留同 id 的状态与说明，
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
      note: existing?.note ?? '',
    };
  });
}

/** 发现说明上限；与命令 schema 的 note.max(2000) 同口径。 */
export const REVIEW_NOTE_MAX_LENGTH = 2000;

/**
 * 表单校验：与命令层 / schema 同口径地提前报错，最终仍由服务端把关。
 *
 * - 原因去空白后 1–2000 字；
 * - 发现必须引用存在的条件、同一条件只能一次、说明不超过 2000 字；
 * - approve 不能携带 fail / blocked（reject 不限）。
 */
export function reviewFormError(
  form: ReviewForm,
  criteria: readonly ReviewPacketCriterion[],
): string | null {
  if (!(REVIEW_VERDICTS as readonly string[]).includes(form.verdict)) {
    return `INVALID_ARGUMENT：审查结论非法：${String(form.verdict)}（可选 approve / reject）`;
  }
  const reason = form.reason.trim();
  if (reason.length === 0) return 'INVALID_ARGUMENT：审查原因必填';
  if (reason.length > REVIEW_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：审查原因不能超过 ${REVIEW_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }

  const known = new Set(criteria.map((criterion) => criterion.id));
  const seen = new Set<string>();
  for (const draft of form.findings) {
    // none 不会进入命令，也就不参与条件存在性 / 重复校验。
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
 * 只构造命令：原因与说明去首尾空白，none 不提交，空发现不带 findings 字段。
 * 不校验、不执行、不改 state；调用方必须先通过 reviewFormError。
 */
export function reviewRecordCommand(itemId: string, form: ReviewForm): Command {
  const findings: ReviewFinding[] = form.findings.flatMap((draft) =>
    draft.status === 'none'
      ? []
      : [
          {
            criterionId: draft.criterionId,
            status: draft.status,
            note: draft.note.trim(),
          },
        ],
  );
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
