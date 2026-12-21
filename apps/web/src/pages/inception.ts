import {
  DomainError,
  INCEPTION_CONTEXT_SCHEMA_VERSION,
  SOURCE_FACT_KINDS,
  buildInceptionContext,
  type InceptionContext,
  type InquiryEntry,
  type ProjectState,
  type RequirementEntry,
  type RequirementStatus,
  type SourceChunk,
  type SourceContextTruncation,
  type SourceContextTruncations,
  type SourceFactKind,
  type SourceHint,
  type SourceHintCode,
  type SourceHintSeverity,
} from '@project-engine/core';
import { inquiryAgeText, inquiryOptionsText, inquiryRecommendationText, inquiryScopeText } from './inquiry';
import { REQUIREMENT_KIND_LABEL } from './requirement';

/**
 * 版本「开题」分节的纯展示函数。
 *
 * 边界：
 * - 唯一事实来源是 core 的 inception-context/v1（`buildInceptionContext`）：
 *   来源块、现有论证、待答问询、规则、截断与提示都原样嵌入 source-context/v1，
 *   这里只做标签、格式化与空态 / 错误文案，不重排、不重算截断、不复制提示规则；
 * - 只读：不写 state、不发写请求，也不提供草案编辑、检查、批准、应用或改树入口；
 * - 命令只是一条可复制的 CLI 文本，页面不执行任何命令。
 */

/** 页面固定声明：本分节只读，写入仍在 CLI / MCP。 */
export const INCEPTION_READ_ONLY_NOTE =
  '只读：本分节只展示 inception-context/v1；不编辑草案、不检查、不批准、不应用、不改版本树，写路径仍在 CLI / MCP。' as const;

/** 草案命令的固定说明：复制到终端执行，页面只展示。 */
export const INCEPTION_DRAFT_COMMAND_NOTE =
  '仅提示：复制到终端执行；页面不执行、不批准、不应用任何命令。' as const;

/**
 * 下一步命令：导出一份 inception-draft/v1 骨架。
 * 只生成文本，不写项目；--out 只写本地文件。
 */
export function inceptionDraftCommand(versionRef: string): string {
  return `rdhub inception draft ${versionRef} --out inception-draft.json`;
}

export interface InceptionCommandHint {
  key: 'draft';
  command: string;
  note: string;
}

/** 下一步命令提示：只有只读的骨架导出，不提供检查 / 批准 / 应用入口。 */
export function inceptionCommandHints(
  context: Pick<InceptionContext, 'version'>,
): InceptionCommandHint[] {
  return [
    {
      key: 'draft',
      command: inceptionDraftCommand(context.version.id),
      note: INCEPTION_DRAFT_COMMAND_NOTE,
    },
  ];
}

export interface InceptionViewOptions {
  /** 必须显式注入，保证不读浏览器时钟；同一 state 可复现。 */
  generatedAt: string;
  /** 覆盖 source-context 每节上限；缺省用 core 默认值。 */
  limit?: number;
  /** 只保留这一条来源及其 source fact；未知 / 重名来源由 core 直接报错。 */
  source?: string;
}

/**
 * 读取同一份投影：直接调用 core，不在这里增删字段或重新筛选。
 * 版本不存在 / 已删除 / 重名时由 core 抛 DomainError，页面用 `inceptionErrorText` 展示。
 */
export function readInceptionContext(
  state: ProjectState,
  versionId: string,
  options: InceptionViewOptions,
): InceptionContext {
  return buildInceptionContext(state, versionId, options);
}

// ---------------------------------------------------------------------------
// 固定标签（只做人读映射，不参与判定）
// ---------------------------------------------------------------------------

export const INCEPTION_FACT_KIND_LABEL: Record<SourceFactKind, string> = {
  source: '来源',
  clause: '子句',
  goal: '目标',
  item: '事项',
  requirement: '论证',
  inquiry: '问询',
};

export const INCEPTION_HINT_LABEL: Record<SourceHintCode, string> = {
  no_source: '还没有来源',
  no_requirement: '还没有论证',
  stale_requirement: '论证可能过期',
  uncovered_clause: '子句未覆盖',
  open_inquiry: '未答问询',
};

export const INCEPTION_HINT_SEVERITY_LABEL: Record<SourceHintSeverity, string> = {
  warning: '提醒',
  info: '信息',
};

export const INCEPTION_REQUIREMENT_STATUS_LABEL: Record<RequirementStatus, string> = {
  active: '有效',
  superseded: '已取代',
};

/** 截断节名称；键顺序不在这里定义，遍历时沿用 core 对象的字段顺序。 */
export const INCEPTION_TRUNCATION_LABEL: Record<keyof SourceContextTruncations, string> = {
  sources: '来源',
  clauses: '对账子句',
  goals: '目标',
  items: '事项',
  requirements: '现有论证',
  inquiries: '未答问询',
};

// ---------------------------------------------------------------------------
// 版本承诺与预期
// ---------------------------------------------------------------------------

/** 版本交付承诺；空字符串给显式占位，不伪装成已填写。 */
export function inceptionPromiseText(context: Pick<InceptionContext, 'version'>): string {
  const promise = context.version.promise.trim();
  return promise.length === 0 ? '（尚未填写版本交付承诺）' : context.version.promise;
}

/** 版本预期；null / 空白都给显式占位。 */
export function inceptionExpectationText(context: Pick<InceptionContext, 'version'>): string {
  const expectation = context.version.expectation?.trim() ?? '';
  return expectation.length === 0 ? '（尚未定义版本预期）' : context.version.expectation!;
}

// ---------------------------------------------------------------------------
// 计数：只格式化 core 已算好的数字
// ---------------------------------------------------------------------------

/** 覆盖摘要：计数全部来自 inception-context/v1 的 counts，不重新筛选。 */
export function inceptionCountLines(context: Pick<InceptionContext, 'counts'>): string[] {
  const counts = context.counts;
  const factParts = SOURCE_FACT_KINDS.map(
    (kind) => `${INCEPTION_FACT_KIND_LABEL[kind]} ${counts.facts.byKind[kind]}`,
  );
  return [
    `来源 ${counts.sources.total} 个（已列 ${counts.sources.kept}）· 来源块 ${counts.sources.chunks} 块`,
    `子句 ${counts.clauses.kept}/${counts.clauses.total} · 目标 ${counts.goals.kept}/${counts.goals.total} · 事项 ${counts.items.kept}/${counts.items.total}`,
    `现有论证 ${counts.requirements.active} 有效 / ${counts.requirements.superseded} 已取代（共 ${counts.requirements.total}）`,
    `未答问询 ${counts.inquiries.total} 条（已列 ${counts.inquiries.kept}）· 其中阻塞 ${counts.inquiries.blocking}`,
    `事实 ${counts.facts.total} 条：${factParts.join(' / ')}`,
  ];
}

// ---------------------------------------------------------------------------
// 来源块与覆盖
// ---------------------------------------------------------------------------

export interface InceptionSourceView {
  sourceId: string;
  title: string;
  uri: string | null;
  chunking: string;
  /** 未知 / 旧分块规则显式显示，不按新规则重切。 */
  chunkingText: string;
  chunkCount: number;
  chunks: SourceChunk[];
  chunkRefsText: string;
  /** 投影声明的块数与实际列出的块数不一致时显式说明，不补齐。 */
  chunkMismatchText: string | null;
}

/** 来源块视图：顺序与字段沿用 core，只补显式未知文案。 */
export function inceptionSourceViews(
  context: Pick<InceptionContext, 'sources'>,
): InceptionSourceView[] {
  return context.sources.map((source) => ({
    sourceId: source.sourceId,
    title: source.title,
    uri: source.uri,
    chunking: source.chunking,
    chunkingText:
      source.chunking === 'unknown'
        ? 'unknown（未知分块规则：不按新规则重切）'
        : source.chunking,
    chunkCount: source.chunkCount,
    chunks: source.chunks.map((chunk) => ({ ...chunk })),
    chunkRefsText:
      source.chunks.length === 0
        ? '（无块）'
        : source.chunks.map((chunk) => chunk.ref).join('、'),
    chunkMismatchText:
      source.chunkCount === source.chunks.length
        ? null
        : `块数不一致：投影声明 ${source.chunkCount} 块，实际列出 ${source.chunks.length} 块（显式显示，不补齐）。`,
  }));
}

/** 来源空态：区分「从未记录」与「被截断成 0 条」。 */
export function inceptionSourceEmptyText(
  context: Pick<InceptionContext, 'sources' | 'counts'>,
): string | null {
  if (context.sources.length > 0) return null;
  if (context.counts.sources.total > 0) {
    return `来源已截断为 0 条（共 ${context.counts.sources.total} 条）：提高 --limit 后重试，不当作没有来源。`;
  }
  return '还没有记录任何来源原文：先用 CLI 运行 rdhub source add 记录来源，再写开题草案引用来源块。';
}

// ---------------------------------------------------------------------------
// 现有论证
// ---------------------------------------------------------------------------

export interface InceptionRequirementView {
  entry: RequirementEntry;
  kindLabel: string;
  statusLabel: string;
  refsText: string;
  falsifyText: string | null;
  supersedesText: string | null;
  supersededByText: string | null;
  reasonText: string | null;
}

/** 论证视图：顺序沿用 core，只格式化已有字段。 */
export function inceptionRequirementViews(
  entries: readonly RequirementEntry[],
): InceptionRequirementView[] {
  return entries.map((entry) => ({
    entry,
    kindLabel: REQUIREMENT_KIND_LABEL[entry.kind],
    statusLabel: INCEPTION_REQUIREMENT_STATUS_LABEL[entry.status],
    refsText: entry.refs.length === 0 ? '（无引用）' : entry.refs.join('、'),
    falsifyText: entry.falsify === null ? null : `可证伪：${entry.falsify}`,
    supersedesText:
      entry.supersedes.length === 0 ? null : `取代：${entry.supersedes.join('、')}`,
    supersededByText: entry.supersededBy === null ? null : `被取代于：${entry.supersededBy}`,
    reasonText: entry.reason === null ? null : `原因：${entry.reason}`,
  }));
}

/** 论证空态：区分「从未记录」与「被截断成 0 条」。 */
export function inceptionRequirementEmptyText(
  context: Pick<InceptionContext, 'requirements' | 'counts'>,
): string | null {
  if (context.requirements.length > 0) return null;
  if (context.counts.requirements.total > 0) {
    return `现有论证已截断为 0 条（共 ${context.counts.requirements.total} 条）：提高 --limit 后重试，不当作没有论证。`;
  }
  return '版本还没有任何需求论证：在草案 requirements[] 中写 kind / text / sourceRefs 后由 CLI 校验。';
}

// ---------------------------------------------------------------------------
// 待答问询
// ---------------------------------------------------------------------------

export interface InceptionInquiryView {
  entry: InquiryEntry;
  scopeText: string;
  blockingText: string;
  optionsText: string;
  recommendationText: string | null;
  ageText: string;
}

/** 问询视图：顺序沿用 core，文案复用问询页的同一组展示函数。 */
export function inceptionInquiryViews(
  entries: readonly InquiryEntry[],
): InceptionInquiryView[] {
  return entries.map((entry) => ({
    entry,
    scopeText: inquiryScopeText(entry),
    blockingText: entry.blocking ? '阻塞' : '不阻塞',
    optionsText: inquiryOptionsText(entry),
    recommendationText: inquiryRecommendationText(entry),
    ageText: inquiryAgeText(entry),
  }));
}

/** 问询空态：区分「确实没有」与「被截断成 0 条」。 */
export function inceptionInquiryEmptyText(
  context: Pick<InceptionContext, 'inquiries' | 'counts'>,
): string | null {
  if (context.inquiries.length > 0) return null;
  if (context.counts.inquiries.total > 0) {
    return `未答问询已截断为 0 条（共 ${context.counts.inquiries.total} 条）：提高 --limit 后重试，不当作没有问询。`;
  }
  return '当前版本范围内没有未回答问询。';
}

// ---------------------------------------------------------------------------
// 提示、规则与截断
// ---------------------------------------------------------------------------

export interface InceptionHintView {
  hint: SourceHint;
  label: string;
  severityLabel: string;
  refsText: string;
}

/** 提示视图：code 顺序与字段全部沿用 core，这里只补标签。 */
export function inceptionHintViews(
  hints: readonly SourceHint[],
): InceptionHintView[] {
  return hints.map((hint) => ({
    hint,
    label: INCEPTION_HINT_LABEL[hint.code],
    severityLabel: INCEPTION_HINT_SEVERITY_LABEL[hint.severity],
    refsText: hint.refs.length === 0 ? '（无引用）' : hint.refs.join('、'),
  }));
}

/** 提示空态：提示只是注意力，不是结论。 */
export function inceptionHintEmptyText(
  context: Pick<InceptionContext, 'hints'>,
): string | null {
  if (context.hints.length > 0) return null;
  return '没有启发式提示：提示只是注意力，不是验收结论。';
}

/** 规则：原样来自 inception-context/v1，不在页面重写或裁剪。 */
export function inceptionRuleLines(context: Pick<InceptionContext, 'rules'>): string[] {
  return [...context.rules];
}

export interface InceptionTruncationView {
  key: keyof SourceContextTruncations;
  label: string;
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
  /** 每个节都显式给出 kept/total；截断时明确说明计数仍按全量。 */
  text: string;
}

/**
 * 截断视图：遍历 core 对象自身的字段顺序，不在这里硬编码排序。
 * 未截断的节也保留 kept/total，未知 / 截断都不隐藏。
 */
export function inceptionTruncationViews(
  context: Pick<InceptionContext, 'truncation'>,
): InceptionTruncationView[] {
  return (
    Object.entries(context.truncation) as Array<
      [keyof SourceContextTruncations, SourceContextTruncation]
    >
  ).map(([key, section]) => {
    const label = INCEPTION_TRUNCATION_LABEL[key];
    return {
      key,
      label,
      total: section.total,
      kept: section.kept,
      limit: section.limit,
      truncated: section.truncated,
      text: section.truncated
        ? `${label}已截断：只显示 ${section.kept}/${section.total}（上限 ${section.limit}）；计数仍按全量。`
        : `${label} ${section.kept}/${section.total}（上限 ${section.limit}，未截断）。`,
    };
  });
}

/** 只列被截断的节，用于醒目的截断提示。 */
export function inceptionTruncationLines(
  context: Pick<InceptionContext, 'truncation'>,
): string[] {
  return inceptionTruncationViews(context)
    .filter((view) => view.truncated)
    .map((view) => view.text);
}

// ---------------------------------------------------------------------------
// 错误文案与整页视图
// ---------------------------------------------------------------------------

/** 错误文案：DomainError 带 code，其余给可读消息。 */
export function inceptionErrorText(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}

export interface InceptionView {
  schemaVersion: typeof INCEPTION_CONTEXT_SCHEMA_VERSION;
  baseRevision: number;
  versionName: string;
  promiseText: string;
  expectationText: string;
  countLines: string[];
  sources: InceptionSourceView[];
  sourceEmptyText: string | null;
  requirements: InceptionRequirementView[];
  requirementEmptyText: string | null;
  inquiries: InceptionInquiryView[];
  inquiryEmptyText: string | null;
  hints: InceptionHintView[];
  hintEmptyText: string | null;
  truncations: InceptionTruncationView[];
  truncationLines: string[];
  rules: string[];
  commands: InceptionCommandHint[];
}

/**
 * 把一个 inception-context/v1 投影成页面视图。
 * 只组合上面的格式化函数；不新增筛选、排序或截断规则。
 */
export function inceptionView(context: InceptionContext): InceptionView {
  return {
    schemaVersion: context.schemaVersion,
    baseRevision: context.baseRevision,
    versionName: context.version.name,
    promiseText: inceptionPromiseText(context),
    expectationText: inceptionExpectationText(context),
    countLines: inceptionCountLines(context),
    sources: inceptionSourceViews(context),
    sourceEmptyText: inceptionSourceEmptyText(context),
    requirements: inceptionRequirementViews(context.requirements),
    requirementEmptyText: inceptionRequirementEmptyText(context),
    inquiries: inceptionInquiryViews(context.inquiries),
    inquiryEmptyText: inceptionInquiryEmptyText(context),
    hints: inceptionHintViews(context.hints),
    hintEmptyText: inceptionHintEmptyText(context),
    truncations: inceptionTruncationViews(context),
    truncationLines: inceptionTruncationLines(context),
    rules: inceptionRuleLines(context),
    commands: inceptionCommandHints(context),
  };
}
