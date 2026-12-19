/**
 * 见证 witness 的 Web 辅助：只读展示模型、表单校验与 set_criterion_witness 命令构造。
 *
 * 规则全部来自 core 的 checks.ts：这里不重算绑定、最近检查或过期原因，只做：
 * - 把 core 投影翻成页面可展示的视图与固定文案；
 * - 与命令层同口径的本地校验（非法输入在发请求前就失败）；
 * - 构造绑定 / 清除命令，以及可复制的 CLI 文本（Web 不执行任何命令）。
 */
import {
  WITNESS_COMMAND_MAX_LENGTH,
  WITNESS_DEFAULT_TIMEOUT_MS,
  WITNESS_EXPECTED_EXIT_MAX,
  WITNESS_EXPECTED_EXIT_MIN,
  WITNESS_TIMEOUT_MAX_MS,
  WITNESS_TIMEOUT_MIN_MS,
  projectWitnesses,
  type Command,
  type CriterionWitness,
  type ProjectState,
  type WitnessStaleReason,
} from '@project-engine/core';

// ---------------------------------------------------------------------------
// 展示模型
// ---------------------------------------------------------------------------

/** 过期原因的中文说明；未知值不猜测，原样保留。 */
export const WITNESS_STALE_REASON_TEXT: Readonly<Record<WitnessStaleReason, string>> = {
  changed_after_check: '检查之后又有改动、重开或条件重置，旧结论不再证明当前代码',
};

export function witnessStaleReasonText(reason: WitnessStaleReason | null): string | null {
  if (reason === null) return null;
  return WITNESS_STALE_REASON_TEXT[reason] ?? `未知过期原因（${reason}）`;
}

/** 见证状态的视觉语义；只影响标签颜色，不改变任何判定。 */
export type WitnessStatus = 'unbound' | 'stale' | 'not_run' | 'matched' | 'mismatch';
export type WitnessTone = 'neutral' | 'danger' | 'warn' | 'ok' | 'muted';

export interface WitnessCriterionView {
  criterionId: string;
  /** 条件描述；条件已不存在时明确为 null，不伪造。 */
  description: string | null;
  command: string | null;
  expectedExitCode: number | null;
  timeoutMs: number | null;
  /** 最近一条同命令检查的退出码；没有检查时为 null。 */
  latestExitCode: number | null;
  /** 最近同命令退出码是否等于期望；没有检查时为 null。 */
  matched: boolean | null;
  revision: number | null;
  occurredAt: string | null;
  staleReason: WitnessStaleReason | null;
  staleText: string | null;
  /** 可复制的 CLI 命令；未绑定时为 null。 */
  runCommand: string | null;
}

/** 没有见证绑定时的空态文案。 */
export const WITNESS_EMPTY_TEXT =
  '没有见证绑定：先绑定一条可复核的命令，再用 rdhub witness run 在本地执行。';

/** 表单上限摘要；与 core 命令层的校验范围一致。 */
export const WITNESS_FORM_LIMITS_TEXT =
  `命令 1–${WITNESS_COMMAND_MAX_LENGTH} 字 · 期望退出码 ${WITNESS_EXPECTED_EXIT_MIN}–${WITNESS_EXPECTED_EXIT_MAX} · ` +
  `超时 ${WITNESS_TIMEOUT_MIN_MS}–${WITNESS_TIMEOUT_MAX_MS}ms（留空用默认 ${WITNESS_DEFAULT_TIMEOUT_MS}ms）`;

/** 条件 id → 描述；事项与系统都覆盖，找不到就是 null。 */
function criterionDescriptions(state: ProjectState, nodeId: string): Map<string, string> {
  const out = new Map<string, string>();
  const item = state.items[nodeId];
  if (item !== undefined) {
    for (const criterion of item.criteria) out.set(criterion.id, criterion.description);
  }
  const system = state.systems[nodeId];
  if (system !== undefined) {
    for (const criterion of system.criteria) out.set(criterion.id, criterion.description);
  }
  return out;
}

/**
 * 每个验收条件的见证视图。
 *
 * 绑定、最近同命令检查与过期原因全部来自 projectWitnesses；
 * 页面只补充条件描述与可复制的运行命令。
 */
export function witnessCriterionViews(
  state: ProjectState,
  nodeId: string,
): WitnessCriterionView[] {
  const descriptions = criterionDescriptions(state, nodeId);
  return projectWitnesses(state, nodeId).map((entry: CriterionWitness) => {
    const check = entry.check;
    return {
      criterionId: entry.criterionId,
      description: descriptions.get(entry.criterionId) ?? null,
      command: entry.command,
      expectedExitCode: entry.expectedExitCode,
      timeoutMs: entry.timeoutMs,
      latestExitCode: check?.exitCode ?? null,
      matched: check?.matched ?? null,
      revision: check?.revision ?? null,
      occurredAt: check?.occurredAt ?? null,
      staleReason: entry.staleReason,
      staleText: witnessStaleReasonText(entry.staleReason),
      runCommand:
        entry.command === null ? null : witnessRunCommand(nodeId, entry.criterionId),
    };
  });
}

/** 全部条件都未绑定时返回空态文案；有绑定或没有条件时返回 null。 */
export function witnessEmptyText(views: readonly WitnessCriterionView[]): string | null {
  if (views.length === 0) return null;
  return views.some((entry) => entry.command !== null) ? null : WITNESS_EMPTY_TEXT;
}

export function witnessStatus(entry: WitnessCriterionView): WitnessStatus {
  if (entry.command === null) return 'unbound';
  if (entry.staleReason !== null) return 'stale';
  if (entry.latestExitCode === null) return 'not_run';
  return entry.matched === true ? 'matched' : 'mismatch';
}

export function witnessStatusLabel(status: WitnessStatus): string {
  switch (status) {
    case 'unbound':
      return '未绑定';
    case 'stale':
      return '已过期';
    case 'not_run':
      return '未运行';
    case 'matched':
      return '符合期望';
    case 'mismatch':
      return '不符合期望';
  }
}

export function witnessStatusTone(status: WitnessStatus): WitnessTone {
  switch (status) {
    case 'unbound':
      return 'muted';
    case 'stale':
      return 'warn';
    case 'not_run':
      return 'neutral';
    case 'matched':
      return 'ok';
    case 'mismatch':
      return 'danger';
  }
}

/** 绑定的期望值与超时的一行摘要。 */
export function witnessBindingText(entry: WitnessCriterionView): string {
  if (entry.command === null) return '未绑定见证';
  return `期望退出码 ${entry.expectedExitCode ?? 0} · 超时 ${
    entry.timeoutMs ?? WITNESS_DEFAULT_TIMEOUT_MS
  }ms`;
}

/** 最近同命令检查的一行摘要；没有结果时明确说「还没有结果」。 */
export function witnessLatestText(entry: WitnessCriterionView): string {
  if (entry.command === null) return '没有见证绑定。';
  if (entry.latestExitCode === null) return '最近同命令检查：还没有结果。';
  return `最近同命令检查：退出码 ${entry.latestExitCode} · ${
    entry.matched === true ? '符合期望' : '不符合期望'
  } · revision ${entry.revision ?? '未知'}`;
}

// ---------------------------------------------------------------------------
// 表单：本地校验与命令构造
// ---------------------------------------------------------------------------

export interface WitnessForm {
  command: string;
  expectedExitCode: string;
  timeoutMs: string;
}

export const EMPTY_WITNESS_FORM: WitnessForm = {
  command: '',
  expectedExitCode: '',
  timeoutMs: '',
};

/** 用现有绑定预填表单；重新绑定时不用重打命令。 */
export function witnessFormFromView(entry: WitnessCriterionView): WitnessForm {
  return {
    command: entry.command ?? '',
    expectedExitCode: entry.expectedExitCode === null ? '' : String(entry.expectedExitCode),
    timeoutMs: entry.timeoutMs === null ? '' : String(entry.timeoutMs),
  };
}

type ParsedInteger =
  | { ok: true; value: number }
  | { ok: false; error: string };

function parseInteger(
  raw: string,
  label: string,
  min: number,
  max: number,
  fallback: number,
): ParsedInteger {
  const text = raw.trim();
  if (text.length === 0) return { ok: true, value: fallback };
  if (!/^-?\d+$/.test(text)) return { ok: false, error: `${label}必须是整数：${text}` };
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) {
    return { ok: false, error: `${label}必须是 ${min}–${max} 的整数：${text}` };
  }
  return { ok: true, value };
}

function parseExpectedExitCode(raw: string): ParsedInteger {
  return parseInteger(
    raw,
    '期望退出码',
    WITNESS_EXPECTED_EXIT_MIN,
    WITNESS_EXPECTED_EXIT_MAX,
    0,
  );
}

function parseWitnessTimeout(raw: string): ParsedInteger {
  return parseInteger(
    raw,
    '见证超时',
    WITNESS_TIMEOUT_MIN_MS,
    WITNESS_TIMEOUT_MAX_MS,
    WITNESS_DEFAULT_TIMEOUT_MS,
  );
}

/**
 * 绑定表单的本地校验：返回第一条错误，null 表示可以构造命令。
 * 与 core 命令层同口径（去空白、长度、整数范围），非法输入绝不发请求。
 */
export function witnessFormError(form: WitnessForm): string | null {
  const command = form.command.trim();
  if (command.length === 0) return '见证命令不能为空；清除绑定请使用「清除见证」';
  if (command.length > WITNESS_COMMAND_MAX_LENGTH) {
    return `见证命令最多 ${WITNESS_COMMAND_MAX_LENGTH} 字：${command.length}`;
  }
  const expected = parseExpectedExitCode(form.expectedExitCode);
  if (!expected.ok) return expected.error;
  const timeout = parseWitnessTimeout(form.timeoutMs);
  if (!timeout.ok) return timeout.error;
  return null;
}

function requireId(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new Error(`缺少${label}`);
  return trimmed;
}

function witnessCommandText(nodeId: string, criterionId: string): string {
  return `rdhub witness run ${nodeId} --criterion ${criterionId}`;
}

/** 可复制的运行命令；只生成文本，不执行。 */
export function witnessRunCommand(nodeId: string, criterionId: string): string {
  return witnessCommandText(
    requireId(nodeId, '事项 id'),
    requireId(criterionId, '条件 id'),
  );
}

/** 构造 set_criterion_witness（绑定）；非法输入直接抛错，绝不发请求。 */
export function witnessBindCommand(
  nodeId: string,
  criterionId: string,
  form: WitnessForm,
): Command {
  const target = requireId(nodeId, '事项 id');
  const criterion = requireId(criterionId, '条件 id');
  const invalid = witnessFormError(form);
  if (invalid !== null) throw new Error(invalid);
  const expected = parseExpectedExitCode(form.expectedExitCode);
  const timeout = parseWitnessTimeout(form.timeoutMs);
  if (!expected.ok || !timeout.ok) throw new Error('见证表单未通过校验');
  return {
    type: 'set_criterion_witness',
    nodeId: target,
    criterionId: criterion,
    command: form.command.trim(),
    expectedExitCode: expected.value,
    timeoutMs: timeout.value,
  };
}

/** 构造 set_criterion_witness（清除）；只解除绑定，不删除历史检查。 */
export function witnessClearCommand(nodeId: string, criterionId: string): Command {
  return {
    type: 'set_criterion_witness',
    nodeId: requireId(nodeId, '事项 id'),
    criterionId: requireId(criterionId, '条件 id'),
    command: null,
  };
}

/** 把任意错误转成一行文案；DomainError 的 code 由调用方补充。 */
export function witnessErrorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}
