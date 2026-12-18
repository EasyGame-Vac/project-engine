import {
  DomainError,
  EXPERIENCE_HINT_CODES,
  EXPERIENCE_OUTCOMES,
  type BuildExperienceProposalResult,
  type ExperienceContext,
  type ExperienceContextHint,
  type ExperienceDraft,
  type ExperienceObservation,
  type ExperienceOutcome,
} from '@project-engine/core';

/**
 * 版本体验验收分节的纯展示函数。
 *
 * 边界：
 * - 只做分组、摘要、文案与截断；
 * - outcome、上限、版本归属、最新观察等判断字段都来自 core 的
 *   experience-context/v1 投影与 buildExperienceProposalCommand 结果，这里不复制规则；
 * - 不读写 state、不构造命令：页面负责输入、调用 core 与提交既有命令。
 */

// ---------------------------------------------------------------------------
// 文案与截断
// ---------------------------------------------------------------------------

export const EXPERIENCE_OUTCOME_LABEL: Record<ExperienceOutcome, string> = {
  pass: '通过',
  fail: '失败',
  unknown: '未知',
};

/** 只描述展示色，不改变 outcome 本身。 */
export const EXPERIENCE_OUTCOME_TONE: Record<ExperienceOutcome, 'ok' | 'danger' | 'warn'> = {
  pass: 'ok',
  fail: 'danger',
  unknown: 'warn',
};

export const EXPERIENCE_HINT_SEVERITY_LABEL: Record<
  ExperienceContextHint['severity'],
  string
> = {
  info: '信息',
  warning: '提醒',
};

export const EXPERIENCE_TEXT_LIMIT = 140;

export interface ExperienceTextTruncation {
  text: string;
  truncated: boolean;
  /** 截断前的长度，便于说明「已截断，原 N 字」。 */
  originalLength: number;
}

/** 纯截断：保留开头，limit 必须是正整数；不静默丢内容，truncated 显式返回。 */
export function truncateExperienceText(
  text: string,
  limit: number,
): ExperienceTextTruncation {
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

// ---------------------------------------------------------------------------
// 最新观察与计数
// ---------------------------------------------------------------------------

/**
 * 每个 scenarioKey 只保留最新观察：revision 更大者胜，同 revision 取输入里靠后者。
 *
 * core 的 experience-context/v1 已经按这个口径输出；这里只是把它的结果再按
 * scenarioKey 收口，方便页面渲染，不重新判断 outcome 或版本归属。
 */
export function latestExperienceObservations(
  observations: readonly ExperienceObservation[],
): ExperienceObservation[] {
  const latest = new Map<string, ExperienceObservation>();
  for (const observation of observations) {
    const current = latest.get(observation.scenarioKey);
    if (current === undefined || observation.projectRevision >= current.projectRevision) {
      latest.set(observation.scenarioKey, observation);
    }
  }
  return [...latest.values()].sort((left, right) =>
    left.scenarioKey < right.scenarioKey ? -1 : left.scenarioKey > right.scenarioKey ? 1 : 0,
  );
}

export interface ExperienceObservationView {
  scenarioKey: string;
  title: string;
  titleFull: string;
  expectation: string;
  expectationFull: string;
  description: string;
  descriptionFull: string;
  reason: string | null;
  outcome: ExperienceOutcome;
  outcomeLabel: string;
  outcomeTone: 'ok' | 'danger' | 'warn';
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: string;
  experienceId: string | null;
  truncated: boolean;
}

/** 单条观察的展示视图：只截断长文本，所有判定字段原样搬运。 */
export function experienceObservationView(
  observation: ExperienceObservation,
  limit = EXPERIENCE_TEXT_LIMIT,
): ExperienceObservationView {
  const title = truncateExperienceText(observation.title, limit);
  const expectation = truncateExperienceText(observation.expectation, limit);
  const description = truncateExperienceText(observation.description, limit);
  return {
    scenarioKey: observation.scenarioKey,
    title: title.text,
    titleFull: observation.title,
    expectation: expectation.text,
    expectationFull: observation.expectation,
    description: description.text,
    descriptionFull: observation.description,
    reason: observation.reason,
    outcome: observation.outcome,
    outcomeLabel: EXPERIENCE_OUTCOME_LABEL[observation.outcome],
    outcomeTone: EXPERIENCE_OUTCOME_TONE[observation.outcome],
    eventId: observation.eventId,
    projectRevision: observation.projectRevision,
    recordedAt: observation.recordedAt,
    actorId: observation.actorId,
    actorType: observation.actorType,
    experienceId: observation.experienceId,
    truncated: title.truncated || expectation.truncated || description.truncated,
  };
}

/** 最新观察 → 展示视图；输入通常是 core 已去重的 observations。 */
export function experienceObservationViews(
  observations: readonly ExperienceObservation[],
  limit = EXPERIENCE_TEXT_LIMIT,
): ExperienceObservationView[] {
  return latestExperienceObservations(observations).map((observation) =>
    experienceObservationView(observation, limit),
  );
}

export interface ExperienceCountView {
  outcome: ExperienceOutcome;
  label: string;
  count: number;
}

/** 覆盖计数：顺序与取值都来自 core 的 counts，不重算。 */
export function experienceCountViews(
  context: Pick<ExperienceContext, 'counts'>,
): ExperienceCountView[] {
  return EXPERIENCE_OUTCOMES.map((outcome) => ({
    outcome,
    label: EXPERIENCE_OUTCOME_LABEL[outcome],
    count: context.counts[outcome],
  }));
}

/** 一行计数摘要；总数直接用 observations 长度，不把 counts 再加一遍。 */
export function experienceCountsSummary(
  context: Pick<ExperienceContext, 'counts' | 'observations'>,
): string {
  const counts = experienceCountViews(context)
    .map((entry) => `${entry.label} ${entry.count}`)
    .join(' · ');
  return `${counts} · 最新观察 ${context.observations.length} 条`;
}

// ---------------------------------------------------------------------------
// 显式空态
// ---------------------------------------------------------------------------

/** 版本交付承诺；空字符串给显式占位，不伪装成已填写。 */
export function experienceDeliveryText(context: Pick<ExperienceContext, 'version'>): string {
  const delivery = context.version.delivery.trim();
  return delivery.length === 0 ? '（尚未填写版本交付承诺）' : context.version.delivery;
}

/** 版本预期；null / 空白都给显式占位。 */
export function experienceExpectationText(
  context: Pick<ExperienceContext, 'version'>,
): string {
  const expectation = context.version.expectation?.trim() ?? '';
  return expectation.length === 0 ? '（尚未定义版本预期）' : context.version.expectation!;
}

export function experienceObservationEmptyText(
  context: Pick<ExperienceContext, 'observations'>,
): string | null {
  if (context.observations.length > 0) return null;
  return '暂无体验观察：记录后会按场景只显示最新一条。';
}

export function experienceInquiryEmptyText(
  context: Pick<ExperienceContext, 'inquiries'>,
): string | null {
  if (context.inquiries.length > 0) return null;
  return '没有未答问询。';
}

// ---------------------------------------------------------------------------
// 提示分组
// ---------------------------------------------------------------------------

export const EXPERIENCE_HINT_LABEL: Record<string, string> = {
  never_experienced: '从未体验',
  failed_experience: '最新体验失败',
  unknown_experience: '体验结果未知',
  stale_experience: '观察可能过期',
  open_inquiry: '未答问询',
  // 兼容旧上下文：这些 code 已不再由 core 输出，但历史数据仍可读。
  expected_observable: '预期要可观察',
  stable_scenario_key: '场景键要稳定',
  unknown_is_not_pass: '未知不等于通过',
  proposal_gate: '提案门禁',
};

export interface ExperienceHintGroup {
  code: string;
  label: string;
  severity: ExperienceContextHint['severity'];
  severityLabel: string;
  hints: ExperienceContextHint[];
  messages: string[];
  refs: string[];
  closeHints: string[];
}

const HINT_SEVERITY_RANK: Record<ExperienceContextHint['severity'], number> = {
  warning: 0,
  info: 1,
};

/**
 * 按 core 的提示 code 固定顺序分组；未知 code 保持首次出现顺序追加在末尾。
 *
 * severity 取组内最强的一条，message / refs / closeHint 原样聚合；
 * 不重新判断提示是否成立。
 */
export function groupExperienceHints(
  hints: readonly ExperienceContextHint[],
): ExperienceHintGroup[] {
  const byCode = new Map<string, ExperienceContextHint[]>();
  for (const hint of hints) {
    const list = byCode.get(hint.code) ?? [];
    list.push(hint);
    byCode.set(hint.code, list);
  }
  const known = new Set<string>(EXPERIENCE_HINT_CODES);
  const ordered = [
    ...EXPERIENCE_HINT_CODES,
    ...[...byCode.keys()].filter((code) => !known.has(code)),
  ];
  return ordered.flatMap((code) => {
    const entries = byCode.get(code);
    if (entries === undefined || entries.length === 0) return [];
    const strongest = entries.reduce((best, entry) =>
      HINT_SEVERITY_RANK[entry.severity] < HINT_SEVERITY_RANK[best.severity] ? entry : best,
    ).severity;
    return [
      {
        code,
        label: EXPERIENCE_HINT_LABEL[code] ?? code,
        severity: strongest,
        severityLabel: EXPERIENCE_HINT_SEVERITY_LABEL[strongest],
        hints: entries,
        messages: entries.map((entry) => entry.message),
        refs: [...new Set(entries.flatMap((entry) => entry.refs ?? []))],
        closeHints: [
          ...new Set(
            entries
              .map((entry) => entry.closeHint)
              .filter((entry): entry is string => typeof entry === 'string'),
          ),
        ],
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// 草案文本：JSON 解析、错误摘要与预览
// ---------------------------------------------------------------------------

export type ExperienceDraftTextResult =
  | { ok: true; draft: unknown; length: number }
  | { ok: false; kind: 'empty' | 'json'; message: string; length: number };

/**
 * 草案文本框 → JSON 值。
 *
 * 只做 JSON 语法解析；字段 / 长度 / 引用等规则由 core 的
 * parseExperienceDraft / buildExperienceProposalCommand 校验，这里不复制第二套。
 */
export function parseExperienceDraftText(text: string): ExperienceDraftTextResult {
  const length = text.length;
  if (text.trim().length === 0) {
    return { ok: false, kind: 'empty', message: '先粘贴 experience-draft/v1 JSON。', length };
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

/** 错误摘要：DomainError 保留 code，其它错误只取 message。 */
export function experienceErrorSummary(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  if (caught instanceof Error) return caught.message;
  return String(caught);
}

export const EXPERIENCE_DRAFT_PREVIEW_LIMIT = 120;

/** 草案输入的单行预览：压缩空白后截断；空文本给显式占位。 */
export function experienceDraftPreviewText(
  text: string,
  limit = EXPERIENCE_DRAFT_PREVIEW_LIMIT,
): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length === 0) return '（未粘贴草案）';
  const capped = truncateExperienceText(compact, limit);
  return capped.truncated ? `${capped.text}…` : capped.text;
}

/** 已通过 core 解析的草案摘要：字段原样展示，不重新校验。 */
export function experienceDraftSummaryLines(draft: ExperienceDraft): string[] {
  return [
    `版本 ${draft.version} · 观察 ${draft.observations.length} 条`,
    `原因：${draft.reason}`,
    `意图：${draft.intent ?? '（未填写）'} · 基线：${draft.baselineRevision ?? '当前 revision'}`,
    `提案：${draft.proposalId ?? '（页面生成）'} · 变更集：${draft.planId ?? '（同提案）'}`,
    `outcome：${draft.observations.map((entry) => `${entry.scenarioKey}=${entry.outcome}`).join(' · ')}`,
  ];
}

// ---------------------------------------------------------------------------
// 合同与预演结果摘要
// ---------------------------------------------------------------------------

/** 草案合同文案：上限与命令顺序全部来自 core 的 context.draft。 */
export function experienceDraftContractLines(draft: ExperienceContext['draft']): string[] {
  const limits = draft.limits;
  return [
    `协议：${draft.schemaVersion} · 命令：${draft.command} · outcome：${draft.outcomes.join(' / ')}`,
    `上限：observations ${limits.observations} 条 · scenarioKey ${limits.scenarioKey} 字 · title ${limits.title} 字 · expectation ${limits.expectation} 字 · description ${limits.description} 字 · reason ${limits.reason} 字 · intent ${limits.intent} 字`,
    `版本：${draft.version}`,
    `观察：${draft.observation}`,
    `校验：${draft.check}`,
    `提案：${draft.propose}`,
    `批准：${draft.approve}`,
    `应用：${draft.apply}`,
    `读回：${draft.readBack}`,
  ];
}

/** 预演结果摘要：ok / 计数 / findings 全部取自 core 返回值。 */
export function experienceProposalSummaryLines(
  result: BuildExperienceProposalResult,
): string[] {
  const lines = [
    `${result.ok ? '可记录' : '未通过'} · 提案 ${result.proposalId}（plan ${result.planId}）`,
    `基线 revision ${result.baselineRevision} · 版本 ${result.versionId} · 观察 ${result.observationCount} 条`,
    `blocking ${result.blocking} / warning ${result.warning} · findings ${result.findings.length} 条`,
  ];
  if (result.ok) {
    lines.push(
      `唯一写入命令 ${result.command.type} · 内嵌 ${result.commands.length} 条 · diff +${result.diff.added} ~${result.diff.updated} -${result.diff.removed}`,
    );
  }
  return lines;
}
