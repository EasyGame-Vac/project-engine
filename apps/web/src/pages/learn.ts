import {
  DomainError,
  buildLearnContext,
  type LearnContext,
  type LearnSectionKey,
  type ProjectState,
} from '@project-engine/core';

/**
 * 版本页「交付学习」的纯函数：
 *
 * - readLearnContext：读取 learn-context/v1，失败时给出可读错误而不是抛进渲染；
 * - learnSummaryLines / learnTruncationLines：来源摘要与显式截断文案；
 * - LEARN_SECTION_LABEL / learnSectionLabel：固定分节的中文标签；
 * - learnHintTone：启发式提示的严重度 → 现有 Tag 色调；
 * - learnErrorView：DomainError 与普通错误的统一映射。
 *
 * 这里只读，不生成命令，也不修改 state；写入仍走 CLI 的 learn propose。
 */

/** 固定分节标签；顺序由 core 的 LEARN_SECTION_KEYS 决定。 */
export const LEARN_SECTION_LABEL: Record<LearnSectionKey, string> = {
  delivery: '交付',
  debts: '债务',
  promise: '承诺',
  experience: '体验',
  findings: '发现',
  inquiries: '问询',
  requirements: '论证',
  memory: '记忆',
  checks: '检查',
};

/** 分节标签；未知 key 显式保留原始 key，不猜语义。 */
export function learnSectionLabel(key: LearnSectionKey | string): string {
  return LEARN_SECTION_LABEL[key as LearnSectionKey] ?? key;
}

/** 提示严重度 → 现有 Tag 色调；这只是注意力排序。 */
export function learnHintTone(severity: 'attention' | 'info'): 'warn' | 'accent' {
  return severity === 'attention' ? 'warn' : 'accent';
}

/** 错误映射：DomainError 保留 code，普通错误退回 message。 */
export function learnErrorView(error: unknown): string {
  if (error instanceof DomainError) return `${error.code}：${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface LearnContextView {
  ready: boolean;
  context: LearnContext | null;
  error: string | null;
  /** 没有任何事实：页面显式空态。 */
  empty: boolean;
  summaryLines: string[];
  truncationLines: string[];
}

export interface ReadLearnContextOptions {
  generatedAt: string;
  version?: string;
  to?: string;
  limit?: number;
}

/** 摘要：一行一个事实；unknown 计数显式出现。 */
export function learnSummaryLines(context: LearnContext): string[] {
  const source = context.source;
  const lines = [
    `来源 ${source.name}：状态 ${source.status} · 交付 ${source.delivery.decision ?? 'unknown'}（${source.delivery.state}）· 裁决 revision ${source.delivery.revision ?? 'unknown'}`,
    `版本预期：${source.expectation ?? '（未设置）'}（修订 ${source.expectationRevisions}）`,
    context.target === null
      ? `目标：未指定（候选 ${context.candidates.length} 个，不猜）`
      : `目标 ${context.target.name}：预期 ${context.target.expectation ?? '（未设置）'}（修订 ${context.target.expectationRevisions}）`,
  ];
  lines.push(
    context.sections
      .map(
        (section) =>
          `${learnSectionLabel(section.key)} ${section.keptLength}/${section.originalLength}` +
          (section.unknown === 0 ? '' : ` unknown ${section.unknown}`),
      )
      .join(' · '),
  );
  return lines;
}

/** 截断：只有真的截断 / 上游封顶时才提示。 */
export function learnTruncationLines(context: LearnContext): string[] {
  const lines: string[] = [];
  for (const section of context.sections) {
    if (!section.truncated) continue;
    lines.push(
      `${learnSectionLabel(section.key)}已截断：显示 ${section.keptLength}/${section.originalLength}（上限 ${section.limit}）`,
    );
  }
  for (const section of context.sections) {
    if (!context.truncation[section.key].sourceCapped) continue;
    lines.push(
      `${learnSectionLabel(section.key)}：上游投影已封顶，originalLength 可能不是全量`,
    );
  }
  return lines;
}

/** 读取学习上下文：成功返回投影与摘要，失败返回 ready=false 与错误文案。 */
export function readLearnContext(
  state: ProjectState,
  options: ReadLearnContextOptions,
): LearnContextView {
  try {
    const context = buildLearnContext(state, options);
    return {
      ready: true,
      context,
      error: null,
      empty: context.facts.length === 0,
      summaryLines: learnSummaryLines(context),
      truncationLines: learnTruncationLines(context),
    };
  } catch (error) {
    return {
      ready: false,
      context: null,
      error: learnErrorView(error),
      empty: false,
      summaryLines: [],
      truncationLines: [],
    };
  }
}
