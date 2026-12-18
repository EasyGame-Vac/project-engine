import {
  DomainError,
  REQUIREMENT_KINDS,
  buildRequirementContext,
  buildRequirementProposalCommand,
  parseRequirementDraft,
  type BriefVersionQa,
  type BuildRequirementContextOptions,
  type BuildRequirementProposalResult,
  type CommandContext,
  type ProjectState,
  type RequirementContext,
  type RequirementContextHint,
  type RequirementContextTruncations,
  type RequirementDraft,
  type RequirementEntry,
  type RequirementFactKind,
  type RequirementHintCode,
  type RequirementHintSeverity,
  type RequirementKind,
} from '@project-engine/core';

/**
 * 版本「需求论证」分节的纯展示与请求函数。
 *
 * 边界：
 * - 上下文、草案结构、引用命中、基线与提案预演全部来自 core 的
 *   requirement-context/v1 与 buildRequirementProposalCommand，这里不复制规则；
 * - 只做分组、标签、截断文案、骨架模板与 DomainError 文案映射；
 * - 不读写 state、不构造 record_requirement：页面只提交 core 给出的 record_proposal。
 */

// ---------------------------------------------------------------------------
// 固定标签（只做人读映射，不参与判定）
// ---------------------------------------------------------------------------

export const REQUIREMENT_KIND_LABEL: Record<RequirementKind, string> = {
  problem: '问题',
  evidence: '证据',
  boundary: '边界',
  alternative: '备选',
  assumption: '假设',
};

export const REQUIREMENT_HINT_LABEL: Record<RequirementHintCode, string> = {
  no_requirement: '还没有论证',
  stale_requirement: '论证可能过期',
  uncovered_clause: '子句未覆盖',
  open_inquiry: '未答问询',
  open_finding: '未处置发现',
};

export const REQUIREMENT_HINT_SEVERITY_LABEL: Record<RequirementHintSeverity, string> = {
  warning: '提醒',
  info: '信息',
};

/** 截断节的展示顺序与名称；顺序跟 core 的固定字段顺序一致。 */
const REQUIREMENT_TRUNCATION_ORDER: readonly (keyof RequirementContextTruncations)[] = [
  'clauses',
  'goals',
  'items',
  'qa',
  'memory',
  'inquiries',
  'findings',
  'scopes',
  'requirements',
];

const REQUIREMENT_TRUNCATION_LABEL: Record<
  keyof RequirementContextTruncations,
  string
> = {
  clauses: '对账子句',
  goals: '目标',
  items: '事项',
  qa: '版本 Q&A',
  memory: '记忆',
  inquiries: '问询',
  findings: '审查发现',
  scopes: '范围决定',
  requirements: '活动论证',
};

// ---------------------------------------------------------------------------
// 读取上下文
// ---------------------------------------------------------------------------

/**
 * 读取版本论证上下文：直接调用 core，不在这里增删字段或重新筛选。
 * 版本不存在 / 已删除 / 重名时由 core 抛 DomainError，页面用错误映射展示。
 */
export function readRequirementContext(
  state: ProjectState,
  versionId: string,
  options: BuildRequirementContextOptions,
): RequirementContext {
  return buildRequirementContext(state, versionId, options);
}

/** 版本交付承诺；空字符串给显式占位，不伪装成已填写。 */
export function requirementPromiseText(
  context: Pick<RequirementContext, 'version'>,
): string {
  const promise = context.version.promise.trim();
  return promise.length === 0 ? '（尚未填写版本交付承诺）' : context.version.promise;
}

/** 版本预期；null / 空白都给显式占位。 */
export function requirementExpectationText(
  context: Pick<RequirementContext, 'version'>,
): string {
  const expectation = context.version.expectation?.trim() ?? '';
  return expectation.length === 0 ? '（尚未定义版本预期）' : context.version.expectation!;
}

// ---------------------------------------------------------------------------
// 活动论证分组
// ---------------------------------------------------------------------------

export interface RequirementKindGroup {
  kind: RequirementKind;
  label: string;
  entries: RequirementEntry[];
}

/**
 * 按 core 的固定 kind 顺序分组；组内保持 core 的顺序，空组不输出。
 * context.requirements 已经是活动条目（被取代的不重复列出）。
 */
export function groupRequirementEntries(
  entries: readonly RequirementEntry[],
): RequirementKindGroup[] {
  const byKind = new Map<RequirementKind, RequirementEntry[]>();
  for (const entry of entries) {
    const list = byKind.get(entry.kind) ?? [];
    list.push(entry);
    byKind.set(entry.kind, list);
  }
  return REQUIREMENT_KINDS.flatMap((kind) => {
    const group = byKind.get(kind);
    if (group === undefined || group.length === 0) return [];
    return [{ kind, label: REQUIREMENT_KIND_LABEL[kind], entries: group }];
  });
}

// ---------------------------------------------------------------------------
// 提示
// ---------------------------------------------------------------------------

export interface RequirementHintView {
  code: RequirementHintCode;
  label: string;
  severity: RequirementHintSeverity;
  severityLabel: string;
  heuristic: true;
  message: string;
  closeHint: string;
  refs: string[];
  refsText: string;
}

/** 提示视图：code 顺序与字段全部沿用 core，这里只补标签。 */
export function requirementHintViews(
  hints: readonly RequirementContextHint[],
): RequirementHintView[] {
  return hints.map((hint) => ({
    code: hint.code,
    label: REQUIREMENT_HINT_LABEL[hint.code],
    severity: hint.severity,
    severityLabel: REQUIREMENT_HINT_SEVERITY_LABEL[hint.severity],
    heuristic: hint.heuristic,
    message: hint.message,
    closeHint: hint.closeHint,
    refs: [...hint.refs],
    refsText: hint.refs.length === 0 ? '（无引用）' : hint.refs.join('、'),
  }));
}

// ---------------------------------------------------------------------------
// 空态与截断
// ---------------------------------------------------------------------------

/**
 * 活动论证空态：区分「从未记录」与「有记录但都被取代」。
 * 空不等于没有问题，也不代表验收通过。
 */
export function requirementEmptyText(
  context: Pick<RequirementContext, 'requirements' | 'counts'>,
): string | null {
  if (context.requirements.length > 0) return null;
  if (context.counts.requirements.total > 0) {
    return `没有活动论证：${context.counts.requirements.superseded} 条已被取代，不再重复展示。`;
  }
  return '还没有需求论证：写一份草案，或从「填入骨架」开始。';
}

/** 提示空态：提示只是注意力，不是结论。 */
export function requirementHintEmptyText(
  context: Pick<RequirementContext, 'hints'>,
): string | null {
  if (context.hints.length > 0) return null;
  return '没有启发式提示：提示只是注意力，不是验收结论。';
}

/** 截断说明：只读 core 的 truncation 标记与计数，不重新计算上限。 */
export function requirementTruncationLines(
  context: Pick<RequirementContext, 'truncation'>,
): string[] {
  return REQUIREMENT_TRUNCATION_ORDER.flatMap((key) => {
    const entry = context.truncation[key];
    if (!entry.truncated && entry.sourceCapped !== true) return [];
    const parts = [`${REQUIREMENT_TRUNCATION_LABEL[key]} ${entry.kept}/${entry.total}（上限 ${entry.limit}）`];
    if (entry.sourceCapped === true) parts.push('上游投影已达上限，total 可能不是全量');
    return [parts.join(' · ')];
  });
}

// ---------------------------------------------------------------------------
// 草案骨架与合同
// ---------------------------------------------------------------------------

/** 每种论证在骨架里优先引用的事实类型；只从上下文已有 facts 里选。 */
const SKELETON_REF_KINDS: Record<RequirementKind, readonly RequirementFactKind[]> = {
  problem: ['version', 'clause', 'qa', 'inquiry'],
  evidence: ['item', 'qa', 'memory', 'finding', 'goal'],
  boundary: ['clause', 'scope', 'goal'],
  alternative: ['goal', 'scope', 'clause'],
  assumption: ['inquiry', 'finding', 'memory', 'version'],
};

const SKELETON_TEXT: Record<RequirementKind, string> = {
  problem: '（待填写）这一版要解决的问题：谁在什么场景下遇到什么困难。',
  evidence: '（待填写）支持这个问题的证据：数据、体验观察、问询结论或已确认 Q&A。',
  boundary: '（待填写）边界：本版明确不做什么，什么情况算超出范围。',
  alternative: '（待填写）备选方案：还考虑过什么，为什么当前选择更合适。',
  assumption: '（待填写）尚未证实的假设。',
};

const SKELETON_FALSIFY =
  '（待填写）如果观察到……（反例或指标阈值），这条假设就不成立。';

function skeletonRefs(
  context: RequirementContext,
  kind: RequirementKind,
): string[] {
  const preferred = new Set<RequirementFactKind>(SKELETON_REF_KINDS[kind]);
  const refs = context.facts
    .filter((fact) => preferred.has(fact.kind))
    .slice(0, 2)
    .map((fact) => fact.ref);
  if (refs.length > 0) return [...new Set(refs)];
  const fallback = context.facts[0]?.ref;
  return fallback === undefined ? [] : [fallback];
}

/**
 * 从上下文生成一份合法的 requirement-draft/v1 骨架（JSON 文本）。
 *
 * - 版本、基线 revision、协议版本与 kind 列表都取自 core 的上下文 / 合同；
 * - refs 只引用当前 facts 索引里存在的条目；
 * - assumption 带 falsify，保证 parseRequirementDraft 能通过；
 * - 这只是待人工改写的模板，页面不在这里判断论证是否成立。
 */
export function requirementDraftSkeleton(
  context: RequirementContext,
  options: { reason?: string } = {},
): string {
  const reason =
    options.reason ??
    `为「${context.version.name}」补齐需求论证（骨架，待人工修改）`;
  const skeleton = {
    schemaVersion: context.draft.schemaVersion,
    version: context.version.id,
    baseRevision: context.baseRevision,
    reason,
    requirements: context.draft.kinds.map((kind) => ({
      kind,
      text: SKELETON_TEXT[kind],
      refs: skeletonRefs(context, kind),
      ...(kind === 'assumption' ? { falsify: SKELETON_FALSIFY } : {}),
    })),
  };
  return `${JSON.stringify(skeleton, null, 2)}\n`;
}

/** 草案合同文案：上限与命令顺序全部来自 core 的 context.draft。 */
export function requirementDraftContractLines(
  draft: RequirementContext['draft'],
): string[] {
  const limits = draft.limits;
  return [
    `协议：${draft.schemaVersion} · 命令：${draft.command} · kind：${draft.kinds.join(' / ')}`,
    `上限：论证 ${limits.requirements} 条 · 文本 ${limits.text} 字 · 可证伪 ${limits.falsify} 字 · 引用 ${limits.refs} 条 / 每条 ${limits.ref} 字 · 取代 ${limits.supersedes} 条 · 原因 ${limits.reason} 字 · 意图 ${limits.intent} 字`,
    `引用来源：${draft.referenceSource}`,
    `版本：${draft.version}`,
    `条目：${draft.entry}`,
    `校验：${draft.check}`,
    `提案：${draft.propose}`,
    `批准：${draft.approve}`,
    `应用：${draft.apply}`,
    `读回：${draft.readBack}`,
  ];
}

// ---------------------------------------------------------------------------
// 草案文本：JSON 解析、错误映射与摘要
// ---------------------------------------------------------------------------

export type RequirementDraftTextResult =
  | { ok: true; draft: RequirementDraft }
  | {
      ok: false;
      kind: 'empty' | 'json' | 'shape';
      /** 领域错误码；空文本 / JSON 语法错误没有 code。 */
      code: string | null;
      message: string;
    };

/**
 * 草案文本框 → 已校验草案。
 *
 * 只做 JSON 语法解析，结构 / 长度 / kind / falsify 由 core 的
 * parseRequirementDraft 校验，这里不复制第二套规则。
 */
export function parseRequirementDraftText(text: string): RequirementDraftTextResult {
  if (text.trim().length === 0) {
    return {
      ok: false,
      kind: 'empty',
      code: null,
      message: '先粘贴或生成 requirement-draft/v1 草案。',
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (caught) {
    return {
      ok: false,
      kind: 'json',
      code: null,
      message: `JSON 解析失败：${caught instanceof Error ? caught.message : String(caught)}`,
    };
  }
  try {
    return { ok: true, draft: parseRequirementDraft(value) };
  } catch (caught) {
    if (caught instanceof DomainError) {
      return { ok: false, kind: 'shape', code: caught.code, message: caught.message };
    }
    throw caught;
  }
}

/** 已通过 core 解析的草案摘要：字段原样展示，不重新校验。 */
export function requirementDraftSummaryLines(draft: RequirementDraft): string[] {
  const counts = REQUIREMENT_KINDS.map((kind) => {
    const count = draft.requirements.filter((entry) => entry.kind === kind).length;
    return count === 0 ? null : `${REQUIREMENT_KIND_LABEL[kind]} ${count}`;
  }).filter((entry): entry is string => entry !== null);
  return [
    `版本 ${draft.version} · 基线 r${draft.baseRevision} · 论证 ${draft.requirements.length} 条`,
    `kind：${counts.join(' · ')}`,
    `原因：${draft.reason}`,
    `提案：${draft.proposalId ?? '（页面生成）'} · 变更集：${draft.planId ?? '（同提案）'}`,
  ];
}

/**
 * 错误映射：DomainError 保留 code；带 code 的 Error（如 API 错误）也保留 code，
 * 其它 Error 只取 message。页面用它展示上下文 / 草案失败原因，不把错误改写成成功。
 */
export function requirementErrorSummary(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  if (caught instanceof Error) {
    const code = (caught as Error & { code?: unknown }).code;
    return typeof code === 'string' && code.trim().length > 0
      ? `${code}：${caught.message}`
      : caught.message;
  }
  return String(caught);
}

// ---------------------------------------------------------------------------
// propose 请求
// ---------------------------------------------------------------------------

export interface RequirementProposeInput {
  /** 草案 JSON 文本。 */
  text: string;
  /** 页面生成的提案 id；草案自身带 proposalId 时以草案为准。 */
  proposalId: string;
  /** 命令上下文：actor / clock / ids 由调用方注入。 */
  context: CommandContext;
  /** 本页已加载的版本 Q&A，用于来源事实索引。 */
  versionQa?: readonly BriefVersionQa[];
}

export type RequirementProposeOutcome =
  | {
      ok: true;
      draft: RequirementDraft;
      /** core 的预演结果；ok:false 时带 blocking findings。 */
      result: BuildRequirementProposalResult;
    }
  | {
      ok: false;
      kind: 'empty' | 'json' | 'shape' | 'domain';
      code: string | null;
      message: string;
    };

/**
 * propose 请求：草案文本 → core 的 buildRequirementProposalCommand。
 *
 * 结构、引用命中与基线由 core 校验；版本存在性 / 状态 / supersedes 仍由命令层预演。
 * 返回 ok:true 只表示拿到了预演结果，不代表提案可记录：result.ok 才是 core 的判断。
 * 非领域异常继续抛出（fail fast），不把实现缺陷伪装成用户输入错误。
 */
export function proposeRequirementDraft(
  state: ProjectState,
  input: RequirementProposeInput,
): RequirementProposeOutcome {
  const parsed = parseRequirementDraftText(input.text);
  if (!parsed.ok) return parsed;
  try {
    const result = buildRequirementProposalCommand(
      state,
      {
        draft: parsed.draft,
        proposalId: input.proposalId,
        ...(input.versionQa === undefined ? {} : { versionQa: input.versionQa }),
      },
      input.context,
    );
    return { ok: true, draft: parsed.draft, result };
  } catch (caught) {
    if (caught instanceof DomainError) {
      return { ok: false, kind: 'domain', code: caught.code, message: caught.message };
    }
    throw caught;
  }
}

/** 预演结果摘要：ok / 计数 / findings 全部取自 core 返回值。 */
export function requirementProposalSummaryLines(
  result: BuildRequirementProposalResult,
): string[] {
  const lines = [
    `${result.ok ? '可记录' : '未通过'} · 提案 ${result.proposalId}（变更集 ${result.planId}）`,
    `基线 revision ${result.baselineRevision} · 版本 ${result.versionId} · 论证 ${result.requirementCount} 条`,
    `blocking ${result.blocking} / warning ${result.warning} · findings ${result.findings.length} 条`,
  ];
  if (result.ok) {
    lines.push(
      `唯一写入命令 ${result.command.type} · 内嵌 ${result.commands.length} 条 · diff +${result.diff.added} ~${result.diff.updated} -${result.diff.removed}`,
    );
  } else {
    lines.push('修正后重新预演；不会记录半成品提案。');
  }
  return lines;
}

/**
 * 成案后的提示：只给出提案 id 与待批状态。
 * record_proposal 只写 plan.proposed，批准与应用是独立步骤，因此不能显示为已生效。
 */
export function requirementProposalNotice(proposalId: string): string {
  const id = proposalId.trim();
  if (id.length === 0) throw new Error('提案 id 不能为空');
  return `提案 ${id} 已记录 · 状态：待批准（尚未生效）`;
}
