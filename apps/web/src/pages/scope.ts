import {
  SCOPE_REASON_MAX_LENGTH,
  SCOPE_RESOLUTIONS,
  SCOPE_TARGET_KINDS,
  type Command,
  type Scope,
  type ScopeDecisionInvalidReason,
  type ScopeDecisionView,
  type ScopeResolution,
  type ScopeTargetKind,
} from '@project-engine/core';

/**
 * 范围面板的纯函数：标签、目标选项、表单校验与 record_scope_change 命令构造。
 *
 * 不重新判定漂移、覆盖或失效：这些只来自 core 的 buildScope 投影。
 * 选项与目标快照直接取投影里的 clauses / goals；命令层仍是最终校验者。
 */

/** 目标种类标签；值与 core 的 ScopeTargetKind 一一对应。 */
export const SCOPE_TARGET_KIND_LABEL: Record<ScopeTargetKind, string> = {
  clause: '子句',
  goal: '目标',
};

/** 决定结论标签；值与 core 的 ScopeResolution 一一对应，选项仍由 core 常量生成。 */
export const SCOPE_RESOLUTION_LABEL: Record<ScopeResolution, string> = {
  keep: '保留',
  drop: '放弃',
  add: '新增',
  defer: '推迟',
  replan: '重规划',
};

/** 失效原因标签；与 core 的 ScopeDecisionInvalidReason 一一对应。 */
export const SCOPE_INVALID_REASON_LABEL: Record<ScopeDecisionInvalidReason, string> = {
  target_missing: '目标已不存在',
  snapshot_changed: '目标快照已变化',
};

/** 目标类型选项，顺序沿用 core 常量。 */
export function scopeTargetKindOptions(): Array<{ value: ScopeTargetKind; label: string }> {
  return SCOPE_TARGET_KINDS.map((value) => ({
    value,
    label: SCOPE_TARGET_KIND_LABEL[value],
  }));
}

/** 决定结论选项，顺序沿用 core 常量。 */
export function scopeResolutionOptions(): Array<{ value: ScopeResolution; label: string }> {
  return SCOPE_RESOLUTIONS.map((value) => ({
    value,
    label: SCOPE_RESOLUTION_LABEL[value],
  }));
}

/** 目标在投影里的现状；全部来自 core 已经算好的布尔值。 */
export type ScopeTargetState = 'covered' | 'mapped' | 'explained' | 'invalid' | 'open';

export const SCOPE_TARGET_STATE_LABEL: Record<ScopeTargetState, string> = {
  covered: '已覆盖',
  mapped: '已映射',
  explained: '已解释',
  invalid: '决定失效',
  open: '未解释',
};

export interface ScopeTargetOption {
  targetKind: ScopeTargetKind;
  targetId: string;
  /** 当前事实里的快照：子句文本 / 目标名称；提交决定时原样使用。 */
  snapshot: string;
  label: string;
  state: ScopeTargetState;
  stateLabel: string;
}

/**
 * 当前对账事实里的目标选项：子句按 key、目标按 id，顺序完全沿用投影。
 * 不从页面 state 拼选项，也不重新匹配目标归属。
 */
export function scopeTargetOptions(scope: Scope, kind: ScopeTargetKind): ScopeTargetOption[] {
  if (kind === 'clause') {
    return scope.clauses.map((clause) => {
      const state: ScopeTargetState = clause.covered
        ? 'covered'
        : clause.decision !== null
          ? 'explained'
          : clause.invalidDecision !== null
            ? 'invalid'
            : 'open';
      return {
        targetKind: 'clause',
        targetId: clause.key,
        snapshot: clause.text,
        label: `${clause.key} · ${clause.text}`,
        state,
        stateLabel: SCOPE_TARGET_STATE_LABEL[state],
      };
    });
  }
  return scope.goals.map((goal) => {
    const state: ScopeTargetState = goal.mapped
      ? 'mapped'
      : goal.decision !== null
        ? 'explained'
        : goal.invalidDecision !== null
          ? 'invalid'
          : 'open';
    return {
      targetKind: 'goal',
      targetId: goal.id,
      snapshot: goal.name,
      label: `${goal.name} · ${goal.id}`,
      state,
      stateLabel: SCOPE_TARGET_STATE_LABEL[state],
    };
  });
}

/** 按种类与 id 查当前目标；不存在返回 null，由调用方决定如何提示。 */
export function scopeTargetOption(
  scope: Scope,
  kind: ScopeTargetKind,
  targetId: string,
): ScopeTargetOption | null {
  return scopeTargetOptions(scope, kind).find((option) => option.targetId === targetId) ?? null;
}

/** 目标快照必须来自当前投影；目标不存在时直接抛错，绝不猜一个快照。 */
export function scopeTargetSnapshot(
  scope: Scope,
  kind: ScopeTargetKind,
  targetId: string,
): string {
  const option = scopeTargetOption(scope, kind, targetId);
  if (option === null) {
    throw new Error(`当前对账事实中不存在${SCOPE_TARGET_KIND_LABEL[kind]}：${targetId}`);
  }
  return option.snapshot;
}

/** 范围决定表单；字段与 record_scope_change 命令同口径。 */
export interface ScopeDecisionForm {
  targetKind: ScopeTargetKind;
  targetId: string;
  resolution: ScopeResolution;
  reason: string;
}

/**
 * 表单校验：与命令层同口径地提前报错。
 *
 * - 目标种类 / 结论必须来自 core 常量；
 * - 目标必须存在于当前 scope/v1 投影；
 * - 理由去空白后必须是 1–SCOPE_REASON_MAX_LENGTH 字。
 */
export function scopeDecisionFormError(scope: Scope, form: ScopeDecisionForm): string | null {
  if (!(SCOPE_TARGET_KINDS as readonly string[]).includes(form.targetKind)) {
    return `INVALID_ARGUMENT：未知目标种类：${String(form.targetKind)}`;
  }
  if (!(SCOPE_RESOLUTIONS as readonly string[]).includes(form.resolution)) {
    return `INVALID_ARGUMENT：未知范围决定：${String(form.resolution)}`;
  }
  const targetId = form.targetId.trim();
  if (targetId.length === 0) {
    return `INVALID_ARGUMENT：${SCOPE_TARGET_KIND_LABEL[form.targetKind]}目标不能为空`;
  }
  if (scopeTargetOption(scope, form.targetKind, targetId) === null) {
    return `INVALID_ARGUMENT：当前对账事实中不存在${SCOPE_TARGET_KIND_LABEL[form.targetKind]}：${targetId}`;
  }
  const reason = form.reason.trim();
  if (reason.length === 0) {
    return `INVALID_ARGUMENT：范围决定理由必填（去空白后 1–${SCOPE_REASON_MAX_LENGTH} 字）`;
  }
  if (reason.length > SCOPE_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：范围决定理由不能超过 ${SCOPE_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }
  return null;
}

/**
 * 只构造 record_scope_change；合法性由表单校验与服务端共同把关，页面不改 state。
 * targetSnapshot 取当前投影，versionId 取当前版本，理由去空白。
 */
export function scopeDecisionCommand(scope: Scope, form: ScopeDecisionForm): Command {
  const invalid = scopeDecisionFormError(scope, form);
  if (invalid !== null) throw new Error(invalid);
  const targetId = form.targetId.trim();
  return {
    type: 'record_scope_change',
    versionId: scope.version.id,
    targetKind: form.targetKind,
    targetId,
    targetSnapshot: scopeTargetSnapshot(scope, form.targetKind, targetId),
    resolution: form.resolution,
    reason: form.reason.trim(),
  };
}

/** 已解释漂移：未覆盖 / 未映射，但已有有效决定；只做投影布尔值的分组展示。 */
export interface ScopeExplainedDrift {
  targetKind: ScopeTargetKind;
  targetId: string;
  snapshot: string;
  decision: ScopeDecisionView;
}

/** 固定顺序：先子句（按 key），后目标（按 id），与 core 投影顺序一致。 */
export function scopeExplainedDrift(scope: Scope): ScopeExplainedDrift[] {
  const result: ScopeExplainedDrift[] = [];
  for (const clause of scope.clauses) {
    if (clause.covered || !clause.explained || clause.decision === null) continue;
    result.push({
      targetKind: 'clause',
      targetId: clause.key,
      snapshot: clause.text,
      decision: clause.decision,
    });
  }
  for (const goal of scope.goals) {
    if (goal.mapped || !goal.explained || goal.decision === null) continue;
    result.push({
      targetKind: 'goal',
      targetId: goal.id,
      snapshot: goal.name,
      decision: goal.decision,
    });
  }
  return result;
}

export interface ScopeDecisionDisplay {
  targetKindLabel: string;
  targetId: string;
  /** 记录时的快照；旧事件缺失时显式未知。 */
  targetSnapshot: string;
  resolutionLabel: string;
  reason: string;
  actorId: string;
  recordedAt: string;
  invalid: boolean;
  invalidReasonLabel: string | null;
}

/** 决定行的展示字段；缺失字段显式未知，不猜默认值。 */
export function scopeDecisionDisplay(view: ScopeDecisionView): ScopeDecisionDisplay {
  return {
    targetKindLabel: SCOPE_TARGET_KIND_LABEL[view.targetKind],
    targetId: view.targetId,
    targetSnapshot: view.targetSnapshot ?? '（未知快照）',
    resolutionLabel:
      view.resolution === null ? '未知结论' : SCOPE_RESOLUTION_LABEL[view.resolution],
    reason: view.reason ?? '（未记录理由）',
    actorId: view.actorId,
    recordedAt: view.recordedAt,
    invalid: !view.valid,
    invalidReasonLabel:
      view.invalidReason === null ? null : SCOPE_INVALID_REASON_LABEL[view.invalidReason],
  };
}

export type ScopePanelEmptyReason = 'no_alignment' | 'empty' | 'all_explained';

export interface ScopePanelEmpty {
  reason: ScopePanelEmptyReason;
  title: string;
  detail: string;
}

/**
 * 面板空态文案：无对账 / 空 / 全部已解释三种情况明确区分。
 * 仍有未解释漂移或失效决定时返回 null（这些分节自己展示），不吞掉事实。
 */
export function scopePanelEmpty(scope: Scope): ScopePanelEmpty | null {
  if (scope.alignment.alignmentId === null) {
    return {
      reason: 'no_alignment',
      title: '还没有对账记录',
      detail:
        '先在版本页记录承诺对账（alignment-map/v1）；范围面板只读对账事实，没有对账就没有可决定的子句。',
    };
  }
  if (scope.drift.length > 0 || scope.invalidDecisions.length > 0) return null;
  if (scope.decisions.length === 0) {
    return {
      reason: 'empty',
      title: '没有需要解释的范围漂移',
      detail: '当前子句都已覆盖、目标都已映射；还没有记录过范围决定。',
    };
  }
  return {
    reason: 'all_explained',
    title: '所有漂移都已解释',
    detail: `${scope.decisions.length} 条有效决定解释了当前漂移；如需调整结论，可再记录一条新决定。`,
  };
}
