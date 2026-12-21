import {
  DomainError,
  SOURCE_COVERAGE_STATUSES,
  buildSourceCoverage,
  projectSources,
  type ProjectState,
  type SourceCoverage,
  type SourceCoverageChunk,
  type SourceCoverageSource,
  type SourceCoverageStatus,
  type SourceEntry,
} from '@project-engine/core';

/**
 * 版本「需求源头」分节的纯展示函数。
 *
 * 边界：
 * - 唯一事实来源是 core 的 source/v1（`projectSources`）与 source-coverage/v1
 *   （`buildSourceCoverage`）：这里只做分组、计数文案、截断 / 空态 / 错误文案，
 *   不重切来源、不重算块覆盖状态、不复制覆盖规则；
 * - 只读：不写 state、不发写请求，也不提供添加来源、批准、应用或编辑入口；
 * - 草案命令只是一条可复制的 CLI 提示，页面不执行任何命令。
 */

/** 页面固定声明：本分节只读，写入仍在 CLI / MCP。 */
export const SOURCE_READ_ONLY_NOTE =
  '只读：本分节只展示 source/v1 与 source-coverage/v1；不添加来源、不批准、不应用、不编辑，写路径仍在 CLI / MCP。' as const;

/** 一条可复制的草案命令：命令文本固定，页面不执行。 */
export const SOURCE_DRAFT_COMMAND = 'rdhub source propose --from <文件>' as const;

/** 草案命令的固定说明：复制到终端执行，页面只展示。 */
export const SOURCE_DRAFT_COMMAND_NOTE =
  '仅提示：复制到终端执行；页面不执行、不批准、不应用任何命令。' as const;

/** 块覆盖状态标签；状态本身与顺序都来自 core。 */
export const SOURCE_STATUS_LABEL: Record<SourceCoverageStatus, string> = {
  mapped: '已引用',
  superseded_only: '仅被取代论证引用',
  unmapped: '未映射',
  unknown: '分块未知',
};

export type SourceStatusTone = 'ok' | 'warn' | 'neutral';

/** 状态色调只影响展示，不参与任何判定。 */
export const SOURCE_STATUS_TONE: Record<SourceCoverageStatus, SourceStatusTone> = {
  mapped: 'ok',
  superseded_only: 'warn',
  unmapped: 'warn',
  unknown: 'neutral',
};

export interface SourceViewOptions {
  /** 必须显式注入，保证不读浏览器时钟；同一 state 可复现。 */
  generatedAt: string;
  /** 覆盖每节上限；缺省用 core 默认值。 */
  limit?: number;
}

export interface SourceProjectionView {
  /** source/v1：全部来源事实，用于展示原文。 */
  sources: SourceEntry[];
  /** source-coverage/v1：按来源块给出覆盖状态与计数。 */
  coverage: SourceCoverage;
}

/**
 * 读取同一份投影：source/v1 + source-coverage/v1。
 * 版本不存在 / 重名时由 core 抛 DomainError，页面用 `sourceErrorText` 展示。
 */
export function readSourceProjection(
  state: ProjectState,
  versionId: string,
  options: SourceViewOptions,
): SourceProjectionView {
  return {
    sources: projectSources(state),
    coverage: buildSourceCoverage(state, versionId, options),
  };
}

export interface SourceCountView {
  status: SourceCoverageStatus;
  label: string;
  count: number;
  tone: SourceStatusTone;
}

/** 块覆盖计数：顺序与计数都来自 core 的 counts.byStatus。 */
export function sourceCoverageCountViews(
  coverage: Pick<SourceCoverage, 'counts'>,
): SourceCountView[] {
  return SOURCE_COVERAGE_STATUSES.map((status) => ({
    status,
    label: SOURCE_STATUS_LABEL[status],
    count: coverage.counts.byStatus[status],
    tone: SOURCE_STATUS_TONE[status],
  }));
}

/** 一行覆盖摘要；计数按全量，不受分节截断影响。 */
export function sourceCoverageSummaryText(
  coverage: Pick<SourceCoverage, 'counts'>,
): string {
  const counts = coverage.counts;
  return `来源 ${counts.sources} 个 · 块 ${counts.chunks} 块 · 已引用 ${counts.mapped} / 仅被取代 ${counts.supersededOnly} / 未映射 ${counts.unmapped} / 分块未知 ${counts.unknown}`;
}

export interface SourceGroupSourceView {
  source: SourceCoverageSource;
  /** 来源原文来自 source/v1；缺失时给显式占位，不伪装成空文本。 */
  text: string;
  uri: string | null;
}

export interface SourceGroupView {
  status: SourceCoverageStatus;
  label: string;
  tone: SourceStatusTone;
  sources: SourceGroupSourceView[];
}

/**
 * 按 core 的固定状态顺序分组；组内保持 coverage.sources 的顺序。
 * 原文按 sourceId 从 source/v1 取，不用覆盖投影补写正文。
 */
export function groupSourceViews(
  sources: readonly SourceEntry[],
  coverage: Pick<SourceCoverage, 'sources'>,
): SourceGroupView[] {
  const byId = new Map(sources.map((source) => [source.sourceId, source]));
  return SOURCE_COVERAGE_STATUSES.flatMap((status) => {
    const entries = coverage.sources
      .filter((source) => source.status === status)
      .map((source) => {
        const entry = byId.get(source.sourceId);
        return {
          source,
          text: entry?.text ?? '（source/v1 中缺少来源原文）',
          uri: entry?.uri ?? null,
        };
      });
    return entries.length === 0
      ? []
      : [
          {
            status,
            label: SOURCE_STATUS_LABEL[status],
            tone: SOURCE_STATUS_TONE[status],
            sources: entries,
          },
        ];
  });
}

export interface SourceChunkView {
  chunk: SourceCoverageChunk;
  /** 块引用；unknown chunking 时不伪造 ref，与 core / CLI 文案一致。 */
  label: string;
  statusLabel: string;
  tone: SourceStatusTone;
  activeText: string;
  supersededText: string;
}

/** 单块视图：只格式化 core 给出的 ref / status / 论证 id 与截断字段。 */
export function sourceChunkView(chunk: SourceCoverageChunk): SourceChunkView {
  const activeSuffix = chunk.truncation.active.truncated
    ? ` 等（已列 ${chunk.truncation.active.kept}/${chunk.truncation.active.total}）`
    : '';
  const supersededSuffix = chunk.truncation.superseded.truncated
    ? ` 等（已列 ${chunk.truncation.superseded.kept}/${chunk.truncation.superseded.total}）`
    : '';
  return {
    chunk,
    label:
      chunk.ref === null
        ? `source:${chunk.sourceId}（unknown chunking）`
        : chunk.ref,
    statusLabel: SOURCE_STATUS_LABEL[chunk.status],
    tone: SOURCE_STATUS_TONE[chunk.status],
    activeText:
      chunk.activeCount === 0
        ? '（无有效论证）'
        : `${chunk.activeCount} 条有效论证：${chunk.activeRequirementIds.join('、')}${activeSuffix}`,
    supersededText:
      chunk.supersededCount === 0
        ? '（无被取代论证）'
        : `${chunk.supersededCount} 条被取代论证：${chunk.supersededRequirementIds.join('、')}${supersededSuffix}`,
  };
}

/** 全部块视图，顺序与 coverage.chunks 一致。 */
export function sourceChunkViews(
  coverage: Pick<SourceCoverage, 'chunks'>,
): SourceChunkView[] {
  return coverage.chunks.map(sourceChunkView);
}

/**
 * 未映射块列表：只按 core 已算好的 status 选择，不重新判断覆盖。
 * 计数仍以 coverage.counts.unmapped 为准；分节截断由截断文案显式说明。
 */
export function unmappedChunkViews(
  coverage: Pick<SourceCoverage, 'chunks'>,
): SourceChunkView[] {
  return coverage.chunks
    .filter((chunk) => chunk.status === 'unmapped')
    .map(sourceChunkView);
}

/** 空态：没有来源原文时给固定文案，不伪造成员。 */
export function sourceEmptyText(coverage: Pick<SourceCoverage, 'counts'>): string | null {
  if (coverage.counts.sources > 0) return null;
  return '还没有记录任何来源原文：先用 CLI 运行 rdhub source add 记录来源，再写草案引用来源块。';
}

/** 未映射块空态：区分「还没有块」与「块都被接住」。 */
export function unmappedChunkEmptyText(
  coverage: Pick<SourceCoverage, 'counts'>,
): string | null {
  if (coverage.counts.unmapped > 0) return null;
  if (coverage.counts.chunks === 0) return '还没有来源块。';
  return '没有未映射块：每个来源块都至少被一条有效或被取代论证引用。';
}

/** 截断文案：只读 core 的 total / kept / limit，计数仍按全量。 */
export function sourceTruncationLines(
  coverage: Pick<SourceCoverage, 'truncation'>,
): string[] {
  const lines: string[] = [];
  for (const section of coverage.truncation.sections) {
    if (!section.truncated) continue;
    const label = section.section === 'sources' ? '来源' : '来源块';
    lines.push(
      `${label}已截断：只显示 ${section.kept}/${section.total}（上限 ${section.limit}）；计数仍按全量。`,
    );
  }
  return lines;
}

export interface SourceDraftCommandView {
  command: string;
  note: string;
}

/** 一条可复制的草案命令；只是提示，不是页面入口。 */
export function sourceDraftCommandView(): SourceDraftCommandView {
  return { command: SOURCE_DRAFT_COMMAND, note: SOURCE_DRAFT_COMMAND_NOTE };
}

/** 错误文案：DomainError 带 code，其余给可读消息。 */
export function sourceErrorText(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}
