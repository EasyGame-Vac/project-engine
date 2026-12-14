/**
 * 演化式项目管理：目标 / 活跃 / 结构化推进记录 / 版本预期。
 *
 * 这些数据各自独立成表，不复用 NodeRecord：
 * - 目标是 GoalRecord，存在 state.goals；
 * - 推进记录挂在被推进的事项上，存在 state.progressRecords；
 * - 版本预期与项目方向存在 state.expectations；
 * - 事项活跃存在 state.itemActivities。
 *
 * 读取时集合缺失视为「尚未设置」；格式非法属于配置错误，必须抛出。
 */
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import { ancestorItemIds, descendantItemIds, getItem, getVersion, isSystemNode } from './graph.js';
import type {
  GoalRecord,
  GoalView,
  ProgressRecord,
  ProjectState,
  VersionExpectationRecord,
  VersionRecord,
} from './types.js';

export const VERSION_NODE_TYPE = 'version';

/**
 * 读取兼容：旧快照或尚未升级的后端可能没有演化集合字段。
 * 缺失视为「尚未设置」（空集合）；类型不对是配置错误，必须抛出。
 */
function goalsOf(state: ProjectState): Record<string, GoalRecord> {
  const value = (state as Partial<ProjectState>).goals;
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('INVALID_ARGUMENT', '演化数据格式错误：goals 不是对象', { field: 'goals' });
  }
  return value as Record<string, GoalRecord>;
}

function listOf<T>(value: T[] | undefined | null, field: string): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new DomainError('INVALID_ARGUMENT', `演化数据格式错误：${field} 不是数组`, { field });
  }
  return value as T[];
}

export function isVersionNode(state: ProjectState, id: string): boolean {
  return state.versions[id]?.deletedAt === null;
}

/** 按 id 取目标；目标已不存在返回 undefined。 */
export function getGoal(state: ProjectState, goalId: string): GoalRecord | undefined {
  return goalsOf(state)[goalId];
}

/** 查找目标；缺失直接暴露，不做兜底。 */
export function requireGoal(state: ProjectState, goalId: string): GoalRecord {
  const goal = goalsOf(state)[goalId];
  if (!goal) {
    throw new DomainError('INVALID_ARGUMENT', `目标不存在：${goalId}`, { goalId });
  }
  return goal;
}

export function isGoalRecord(state: ProjectState, id: string): boolean {
  return goalsOf(state)[id] !== undefined;
}

export function listGoals(state: ProjectState): GoalView[] {
  return Object.values(goalsOf(state)).slice().sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

export interface AutoGoalProgress {
  /** 0~1，始终有值。 */
  progress: number;
  source: 'items' | 'children' | 'completed' | 'empty';
}

/**
 * 目标进度自动计算：
 * 1. 已完成目标固定 100%；
 * 2. 有子目标时按子目标权重（挂载事项数）加权；
 * 3. 否则按挂载事项完成度；
 * 4. 都没有时 0。
 *
 * 缺陷是独立域，不参与目标进度。
 */
export function autoGoalProgress(state: ProjectState, goalId: string): AutoGoalProgress {
  const visiting = new Set<string>();
  const workItemsOf = (goal: GoalRecord) => goal.itemIds.filter((id) => {
    const item = state.items[id];
    return !!item && item.deletedAt === null && item.status !== 'cancelled' && item.type !== 'defect';
  });
  const resolve = (id: string): AutoGoalProgress => {
    const goal = state.goals[id];
    if (!goal) return { progress: 0, source: 'empty' };
    if (goal.status === 'completed') return { progress: 1, source: 'completed' };
    if (visiting.has(id)) return { progress: 0, source: 'empty' };
    visiting.add(id);
    const children = Object.values(goalsOf(state)).filter(
      (child) => child.parentGoalId === id && child.status !== 'cancelled',
    );
    let result: AutoGoalProgress;
    if (children.length > 0) {
      let sum = 0;
      let weight = 0;
      for (const child of children) {
        const childProgress = resolve(child.id);
        const childWeight = Math.max(1, workItemsOf(child).length);
        sum += childProgress.progress * childWeight;
        weight += childWeight;
      }
      result = { progress: weight > 0 ? sum / weight : 0, source: 'children' };
    } else {
      const items = workItemsOf(goal);
      result = items.length > 0
        ? {
            progress: items.filter((itemId) => state.items[itemId]?.status === 'completed').length / items.length,
            source: 'items',
          }
        : { progress: 0, source: 'empty' };
    }
    visiting.delete(id);
    return result;
  };
  return resolve(goalId);
}

export interface GoalEstimate {
  /** 子目标按重要程度（节点权重）加权的自动进度；没有子目标则为 null。 */
  value: number | null;
  contributors: Array<{ goalId: string; weight: number; progress: number | null }>;
}

/** 父目标进度的自动估算，基于子目标自动进度。 */
export function estimateGoalProgress(state: ProjectState, goalId: string): GoalEstimate {
  requireGoal(state, goalId);
  const contributors = Object.values(goalsOf(state))
    .filter((goal) => goal.parentGoalId === goalId)
    .map((goal) => ({
      goalId: goal.id,
      weight: 1,
      progress: autoGoalProgress(state, goal.id).progress,
    }));
  if (contributors.length === 0) {
    return { value: null, contributors };
  }
  const total = contributors.reduce((sum, item) => sum + item.weight, 0);
  const earned = contributors.reduce(
    (sum, item) => sum + item.weight * (item.progress as number),
    0,
  );
  return { value: total > 0 ? earned / total : null, contributors };
}

export function listProgressRecords(state: ProjectState): ProgressRecord[] {
  return listOf(state.progressRecords, 'progressRecords').slice().sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
}

/** 按 owner 定位预期；未设置返回 undefined。 */
export function findExpectation(
  state: ProjectState,
  ownerType: 'version' | 'project',
  ownerId: string,
): VersionExpectationRecord | undefined {
  return listOf(state.expectations, 'expectations').find(
    (entry) => entry.ownerType === ownerType && entry.ownerId === ownerId,
  );
}

/** 事项级活跃：未设置时按「未取消即活跃」。 */
export function isItemActive(
  state: ProjectState,
  nodeId: string,
  systemId: string | null = null,
): boolean {
  const record = listOf(state.itemActivities, 'itemActivities').find(
    (item) => item.nodeId === nodeId && item.systemId === systemId,
  );
  if (record) return record.active;
  if (systemId !== null) {
    return isItemActive(state, nodeId, null);
  }
  return getItem(state, nodeId).status !== 'cancelled';
}

export function activeWorkItemIds(state: ProjectState): string[] {
  return Object.values(state.items)
    .filter((item) =>
      item.deletedAt === null
      && item.type !== 'defect'
      && isItemActive(state, item.id),
    )
    .map((item) => item.id);
}

export interface VersionReadiness {
  versionId: string;
  expectation: string | null;
  /** 版本目标详情（不含长线目标、已取消目标）。 */
  goals: Array<{
    id: string;
    name: string;
    progress: number | null;
    status: GoalRecord['status'];
    itemIds: string[];
    activeItems: string[];
  }>;
  /** 版本目标进度的加权平均；目标进度全部自动计算，没有目标时为 null。 */
  estimatedProgress: number | null;
  /** 数字之外仍需人/AI 回归版本预期判断的事项。 */
  notes: string[];
  /** 所有版本目标都到达终点，只是进入语义评估的门槛，不等于版本完成。 */
  progressComplete: boolean;
}

/**
 * 版本评估：把版本预期、版本目标、活跃事项放到一起。
 * 不把「百分比 100%」当作版本完成，只作为进入语义评估的门槛。
 */
export function evaluateVersion(state: ProjectState, versionId: string): VersionReadiness {
  requireVersion(state, versionId);
  const expectation = findExpectation(state, 'version', versionId)?.current ?? null;
  const goals = Object.values(goalsOf(state)).filter(
    (goal) => goal.scope === 'version' && goal.versionId === versionId && goal.status !== 'cancelled',
  );
  const details = goals.map((goal) => {
    // 缺陷是独立域：即使历史目标挂过缺陷，也不计入「挂载事项」和活跃推进。
    const itemIds = goal.itemIds.filter((id) => state.items[id]?.type !== 'defect');
    return {
      id: goal.id,
      name: goal.name,
      progress: autoGoalProgress(state, goal.id).progress,
      status: goal.status,
      itemIds,
      activeItems: itemIds.filter((id) => isItemActive(state, id)),
    };
  });
  const notes: string[] = [];
  if (!expectation) notes.push('版本预期未定义：无法判断产品是否符合预期形态');
  if (goals.length === 0) notes.push('没有版本目标：交付清单还没有目标承载');
  for (const detail of details) {
    if (detail.activeItems.length === 0) {
      notes.push(`目标「${detail.name}」没有活跃事项承载推进`);
    }
  }
  const estimatedProgress = details.length > 0
    ? details.reduce((sum, detail) => sum + detail.progress, 0) / details.length
    : null;
  const progressComplete =
    expectation !== null &&
    goals.length > 0 &&
    details.every((detail) => detail.progress >= 1);
  if (progressComplete) {
    notes.push('全部版本目标已达终点；仍需回归版本预期，判断实际产品是否符合预期形态');
  }
  return { versionId, expectation, goals: details, estimatedProgress, notes, progressComplete };
}

export interface AdvanceSuggestion {
  kind: 'define_expectation' | 'advance' | 'explore' | 'reevaluate' | 'risk';
  reason: string;
  versionId: string | null;
  goalId: string | null;
  nodeId: string | null;
}

/** 事项所属的版本：沿父链向上找到第一个版本节点。 */
function versionIdOfItem(state: ProjectState, itemId: string): string | null {
  for (const ancestorId of ancestorItemIds(state, itemId)) {
    if (state.versions[ancestorId]?.deletedAt === null) return ancestorId;
  }
  return null;
}

/**
 * 下一步建议：从预期、目标、活跃事项、依赖、推进记录与风险推导，不调用 LLM。
 * 这是「执行循环 + 认知循环」的可解释部分；方向变更仍由人决定。
 *
 * 风险只是提示，不改变可执行性，也不阻塞推进；
 * 只为高严重度或关联到可推进事项的开放风险生成建议，避免噪声。
 */
export function nextAdvances(state: ProjectState, versionId?: string): AdvanceSuggestion[] {
  const calculator = new ProjectCalculator(state);
  const versions = versionId
    ? [requireVersion(state, versionId).id]
    : Object.values(state.versions)
        .filter((version) => version.deletedAt === null)
        .map((version) => version.id);
  const out: AdvanceSuggestion[] = [];
  const risks = calculator.risks();
  const riskIds = new Set(risks.map((risk) => risk.id));

  for (const id of versions) {
    if (!findExpectation(state, 'version', id)) {
      out.push({
        kind: 'define_expectation',
        reason: `版本 ${state.versions[id]?.name ?? id} 还没有预期形态，先定义再做规划`,
        versionId: id,
        goalId: null,
        nodeId: null,
      });
    }
  }

  if (!findExpectation(state, 'project', state.project.id)) {
    out.push({
      kind: 'define_expectation',
      reason: '项目整体方向尚未定义，先写下当前认知下的方向',
      versionId: null,
      goalId: null,
      nodeId: null,
    });
  }

  const relevantGoals = Object.values(goalsOf(state)).filter(
    (goal) =>
      goal.status !== 'cancelled' &&
      (versionId === undefined || (goal.scope === 'version' && goal.versionId === versionId)),
  );
  for (const goal of relevantGoals) {
    const progress = `${Math.round(autoGoalProgress(state, goal.id).progress * 100)}%`;
    // 风险不是可推进的工作项，即使通过 GoalRecord.itemIds 关联到目标。
    const workItemIds = goal.itemIds.filter(
      (id) => state.items[id]?.type !== 'defect' && !riskIds.has(id),
    );
    for (const itemId of workItemIds) {
      if (!isItemActive(state, itemId) || !calculator.isReady(itemId)) continue;
      out.push({
        kind: goal.kind === 'exploration' ? 'explore' : 'advance',
        reason: `目标「${goal.name}」进度 ${progress}，事项 ${getItem(state, itemId).name} 可推进`,
        versionId: goal.versionId,
        goalId: goal.id,
        nodeId: itemId,
      });
    }
    if (goal.kind === 'exploration' && (autoGoalProgress(state, goal.id).progress === 0 || workItemIds.length === 0)) {
      out.push({
        kind: 'explore',
        reason: `探索性目标「${goal.name}」尚未明确，需要通过推进形成认知`,
        versionId: goal.versionId,
        goalId: goal.id,
        nodeId: workItemIds[0] ?? null,
      });
    }
  }

  const scopedItemIds = versionId
    ? new Set([versionId, ...descendantItemIds(state, versionId)])
    : null;
  for (const risk of risks) {
    if (!risk.open) continue;
    if (versionId !== undefined && scopedItemIds) {
      const linkedToVersion =
        scopedItemIds.has(risk.id) ||
        risk.relatedItemIds.some((id) => scopedItemIds.has(id)) ||
        risk.relatedGoalIds.some((id) => state.goals?.[id]?.versionId === versionId);
      if (!linkedToVersion) continue;
    }
    const readyRelatedItemIds = risk.relatedItemIds.filter(
      (id) => !riskIds.has(id) && calculator.isReady(id),
    );
    const severe = risk.severity === 'high' || risk.severity === 'critical';
    if (!severe && readyRelatedItemIds.length === 0) continue;

    const goalId = versionId !== undefined
      ? risk.relatedGoalIds.find((id) => state.goals?.[id]?.versionId === versionId) ?? null
      : risk.relatedGoalIds[0] ?? null;
    const linkedGoal = goalId ? state.goals?.[goalId] : undefined;
    const relatedItemVersion = risk.relatedItemIds
      .map((id) => versionIdOfItem(state, id))
      .find((id) => id !== null) ?? null;
    const suggestionVersionId =
      versionId ??
      linkedGoal?.versionId ??
      versionIdOfItem(state, risk.id) ??
      relatedItemVersion ??
      null;
    const reasonParts = [
      risk.severity
        ? `开放风险「${risk.name}」（严重度 ${risk.severity}）`
        : `开放风险「${risk.name}」（未分级）`,
    ];
    if (readyRelatedItemIds.length > 0) {
      const names = readyRelatedItemIds
        .slice(0, 2)
        .map((id) => `「${getItem(state, id).name}」`)
        .join('、');
      reasonParts.push(`关联可推进事项 ${names}`);
    }
    if (risk.mitigation) reasonParts.push(`应对：${risk.mitigation}`);
    out.push({
      kind: 'risk',
      reason: reasonParts.join('；'),
      versionId: suggestionVersionId,
      goalId,
      nodeId: risk.id,
    });
  }

  const lastDeltaByGoal = new Map<string, { before: number | null; after: number | null }>();
  for (const record of listProgressRecords(state)) {
    for (const delta of record.goalDeltas) {
      lastDeltaByGoal.set(delta.goalId, { before: delta.before, after: delta.after });
    }
  }
  for (const [goalId, delta] of lastDeltaByGoal) {
    if (delta.before === null || delta.after === null || delta.after >= delta.before) continue;
    out.push({
      kind: 'reevaluate',
      reason: `目标「${state.goals[goalId]?.name ?? goalId}」进度从 ${Math.round(delta.before * 100)}% 回退到 ${Math.round(delta.after * 100)}%，需要判断是否仍值得推进`,
      versionId: state.goals[goalId]?.versionId ?? null,
      goalId,
      nodeId: null,
    });
  }

  const seen = new Set<string>();
  return out.filter((item) => {
    const key = `${item.kind}|${item.goalId ?? ''}|${item.nodeId ?? ''}|${item.versionId ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 查找版本；缺失直接暴露。 */
export function requireVersion(state: ProjectState, versionId: string): VersionRecord {
  return getVersion(state, versionId);
}
