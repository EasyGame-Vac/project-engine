import { describe, expect, it } from 'vitest';
import {
  BRIEF_CONTEXT_LIMIT,
  BRIEF_CONTRACT_DEVIATION_LIMIT,
  BRIEF_SCHEMA_VERSION,
  BRIEF_WITNESS_RESULT_LIMIT,
  DomainError,
  buildBrief,
  buildHandoff,
  buildInbox,
  buildVersionBrief,
  buildWorkBrief,
  buildWorkReconcile,
  buildWorkThread,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  listGoals,
  simulatePlan,
  summarizeWorkThread,
  type AlignmentMapClauseInput,
  type AlignmentMapSupportGoalInput,
  type Command,
  type CompletionRequirementCode,
  type ProjectState,
  type VersionBrief,
  type WorkBrief,
} from '../src/index.js';
import {
  FIXED_START,
  addNode,
  catchDomainError,
  makeService,
  submitForReview,
} from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function brief(state: Parameters<typeof buildWorkBrief>[0], target: string): WorkBrief {
  return buildWorkBrief(state, target, { generatedAt: GENERATED_AT });
}

function versionBrief(
  state: Parameters<typeof buildVersionBrief>[0],
  target: string,
): VersionBrief {
  return buildVersionBrief(state, target, { generatedAt: GENERATED_AT });
}

/** 回合变更集：与 thread 测试同一口径的 plan 上下文。 */
function roundContext(planId: string, idStart = 1000) {
  return createSystemContext({
    ids: createSequentialIds(idStart),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'agent', type: 'agent' },
    plan: { id: planId, reason: '测试回合' },
  });
}

function applyRound(
  state: ProjectState,
  commands: Command[],
  planId: string,
  idStart = 1000,
): ProjectState {
  const result = simulatePlan(state, commands, roundContext(planId, idStart));
  expect(result.ok).toBe(true);
  return result.state;
}

function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function addVersionWithDelivery(
  svc: ReturnType<typeof makeService>,
  name: string,
  delivery: string,
): string {
  const version = addVersion(svc, name);
  svc.dispatch({ type: 'update_node', nodeId: version, patch: { goal: delivery } });
  return version;
}

function addVersionGoal(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  name: string,
): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
  })[0]!.nodeId!;
}

function recordAlignment(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  clauses: AlignmentMapClauseInput[],
  supportGoals: AlignmentMapSupportGoalInput[] = [],
): void {
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses,
    supportGoals,
    reason: '测试对账',
  });
}

function actionIds(actions: WorkBrief['next']['allowed']): string[] {
  return actions.map((action) => action.id);
}

describe('开工包 brief/v1', () => {
  it('按 id / 唯一名称解析；不存在与重名都 fail fast', () => {
    const svc = makeService();
    const unique = addNode(svc, svc.rootId, '唯一事项');
    expect(brief(svc.state, unique).target.id).toBe(unique);
    expect(brief(svc.state, '唯一事项').target.id).toBe(unique);

    const missing = catchDomainError(() => brief(svc.state, '不存在的事项'));
    expect(missing).toBeInstanceOf(DomainError);
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addNode(svc, svc.rootId, '重名事项');
    const second = addNode(svc, svc.rootId, '重名事项');
    const duplicate = catchDomainError(() => brief(svc.state, '重名事项'));
    expect(duplicate.code).toBe('DUPLICATE');
    const candidates = duplicate.details['candidates'] as Array<{ id: string; name: string }>;
    expect(candidates.map((candidate) => candidate.id)).toContain(second);
    expect(candidates).toHaveLength(2);
    // 用 id 仍然可以唯一定位，不受重名影响。
    expect(brief(svc.state, second).target.name).toBe('重名事项');
  });

  it('同一 revision 输出完全稳定，且只读不改变事实状态', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '稳定事项', {
      status: 'in_progress',
      measuredProgress: 0.4,
    });
    const before = JSON.stringify(svc.state);
    const first = brief(svc.state, item);
    const second = brief(svc.state, item);
    const after = JSON.stringify(svc.state);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.schemaVersion).toBe(BRIEF_SCHEMA_VERSION);
    expect(first.generatedAt).toBe(GENERATED_AT);
    expect(first.revision).toBe(svc.state.project.revision);
    expect(after).toBe(before);
  });

  it('进度 / 验收 / 阻塞 / ready 与 ProjectCalculator 同一口径，未知进度保持 null', () => {
    const svc = makeService();
    const prerequisite = addNode(svc, svc.rootId, '未完成前置', {
      status: 'in_progress',
      measuredProgress: 0,
    });
    const target = addNode(svc, svc.rootId, '被阻塞事项', {
      status: 'in_progress',
      measuredProgress: 0.3,
    });
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: target });
    svc.dispatch({ type: 'add_criterion', nodeId: target, description: '必须有测试', required: true });
    const unknown = addNode(svc, svc.rootId, '未知进度');

    const calculator = svc.calculator();
    const targetBrief = brief(svc.state, target);

    expect(targetBrief.acceptance).toEqual(calculator.acceptance(target));
    expect(targetBrief.dependencies.blocked).toBe(calculator.blockedBy(target).length > 0);
    expect(targetBrief.ready).toBe(calculator.isReady(target));
    expect(targetBrief.target.progress.value).toBe(calculator.progress(target).value);
    expect(targetBrief.dependencies.prerequisites.map((entry) => entry.id)).toEqual([
      prerequisite,
    ]);
    expect(targetBrief.dependencies.prerequisites[0]?.blocked).toBe(true);
    expect(targetBrief.dependencies.prerequisites[0]?.rootCauseId).toBe(prerequisite);
    expect(targetBrief.dependencies.rootCauses.map((entry) => entry.id)).toEqual([
      prerequisite,
    ]);
    expect(targetBrief.acceptance.accepted).toBe(false);
    expect(targetBrief.acceptance.unmetRequiredCriteria).toHaveLength(1);

    const unknownBrief = brief(svc.state, unknown);
    expect(unknownBrief.target.progress.value).toBeNull();
    expect(unknownBrief.target.progress.value).not.toBe(0);
  });

  it('状态到下一步动作的映射：开始 / 推进 / 验收 / 完成 / 重开 / 取消 / 阻塞', () => {
    const svc = makeService();

    const notStarted = addNode(svc, svc.rootId, '未开始');
    const notStartedBrief = brief(svc.state, notStarted);
    expect(notStartedBrief.next.primary).toBe('start');
    expect(actionIds(notStartedBrief.next.allowed)).toContain('start');
    expect(actionIds(notStartedBrief.next.forbidden)).toContain('complete');

    const inProgress = addNode(svc, svc.rootId, '进行中', { status: 'in_progress' });
    const inProgressBrief = brief(svc.state, inProgress);
    expect(inProgressBrief.next.primary).toBe('continue');
    expect(actionIds(inProgressBrief.next.allowed)).toEqual(
      expect.arrayContaining(['continue', 'submit_review']),
    );

    const review = addNode(svc, svc.rootId, '待验收', { status: 'in_progress' });
    svc.dispatch({ type: 'add_criterion', nodeId: review, description: '证据齐全', required: true });
    const criterionId = svc.state.items[review]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: review,
      uri: 'repo://test/report.txt',
      criterionIds: [criterionId],
    });
    svc.dispatch({ type: 'change_status', nodeId: review, to: 'review' });
    const reviewBrief = brief(svc.state, review);
    expect(reviewBrief.acceptance.accepted).toBe(true);
    expect(reviewBrief.next.primary).toBe('complete');
    expect(actionIds(reviewBrief.next.allowed)).toContain('complete');

    const notAccepted = addNode(svc, svc.rootId, '验收未过', { status: 'in_progress' });
    svc.dispatch({ type: 'change_status', nodeId: notAccepted, to: 'review' });
    expect(brief(svc.state, notAccepted).acceptance.accepted).toBe(true);
    // 无验收条件时 review 默认通过；补一条未满足条件后再看。
    svc.dispatch({
      type: 'add_criterion',
      nodeId: notAccepted,
      description: '还缺证据',
      required: true,
    });
    const stillReview = brief(svc.state, notAccepted);
    expect(stillReview.acceptance.accepted).toBe(false);
    expect(stillReview.next.primary).toBe('address_acceptance');
    expect(actionIds(stillReview.next.allowed)).toContain('address_acceptance');
    expect(actionIds(stillReview.next.forbidden)).toContain('complete');

    const completed = addNode(svc, svc.rootId, '已完成', { status: 'in_progress' });
    svc.dispatch({ type: 'change_status', nodeId: completed, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId: completed });
    const completedBrief = brief(svc.state, completed);
    expect(completedBrief.next.primary).toBe('reopen');
    expect(actionIds(completedBrief.next.allowed)).toContain('reopen');

    const cancelled = addNode(svc, svc.rootId, '已取消');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再需要' });
    const cancelledBrief = brief(svc.state, cancelled);
    expect(cancelledBrief.next.primary).toBeNull();
    expect(cancelledBrief.next.allowed).toHaveLength(0);

    const prerequisite = addNode(svc, svc.rootId, '阻塞前置', { status: 'in_progress' });
    const blocked = addNode(svc, svc.rootId, '被阻塞');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: blocked });
    const blockedBrief = brief(svc.state, blocked);
    expect(blockedBrief.ready).toBe(false);
    expect(blockedBrief.next.primary).toBe('wait');
    expect(actionIds(blockedBrief.next.allowed)).toContain('wait');
    expect(actionIds(blockedBrief.next.forbidden)).toContain('start');
  });
});

describe('版本开工包 brief/v1', () => {
  it('版本按 id / 唯一名称解析；不存在与重名都 fail fast，分派器自动识别事项 / 版本', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    expect(versionBrief(svc.state, version).target.id).toBe(version);
    expect(versionBrief(svc.state, 'V0.1').target.id).toBe(version);

    const missing = catchDomainError(() => versionBrief(svc.state, '不存在的版本'));
    expect(missing).toBeInstanceOf(DomainError);
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addVersion(svc, '重名版本');
    const second = addVersion(svc, '重名版本');
    const duplicate = catchDomainError(() => versionBrief(svc.state, '重名版本'));
    expect(duplicate.code).toBe('DUPLICATE');
    const candidates = duplicate.details['candidates'] as Array<{ id: string; name: string }>;
    expect(candidates.map((candidate) => candidate.id)).toContain(second);
    expect(versionBrief(svc.state, second).target.name).toBe('重名版本');

    // 分派器：版本带 targetKind，事项保持原有 WorkBrief 形状。
    const versionDispatch = buildBrief(svc.state, version, { generatedAt: GENERATED_AT });
    expect('targetKind' in versionDispatch && versionDispatch.targetKind).toBe('version');
    const item = addNode(svc, version, '事项');
    const itemDispatch = buildBrief(svc.state, item, { generatedAt: GENERATED_AT });
    expect('targetKind' in itemDispatch).toBe(false);
  });

  it('无预期时显式为 null，设置后输出当前预期与修订历史', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');

    const empty = versionBrief(svc.state, version);
    expect(empty.expectation).toBeNull();
    expect(empty.notes.some((note) => note.includes('版本预期未定义'))).toBe(true);
    expect(empty.estimatedProgress).toBeNull();
    expect(empty.progressComplete).toBe(false);

    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第一版预期',
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第二版预期',
      reason: '原型反馈',
    });
    const updated = versionBrief(svc.state, version);
    expect(updated.expectation?.current).toBe('第二版预期');
    expect(updated.expectation?.history.map((entry) => entry.text)).toEqual(['第一版预期']);
    expect(updated.expectation?.history[0]?.reason).toBe('原型反馈');
  });

  it('空版本：进度未知为 null，分节为空而不是 0', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');
    const result = versionBrief(svc.state, version);

    expect(result.progress.value).toBeNull();
    expect(result.progress.value).not.toBe(0);
    expect(result.goals).toEqual([]);
    expect(result.estimatedProgress).toBeNull();
    expect(result.readyItems).toEqual([]);
    expect(result.blockedItems).toEqual([]);
    expect(result.risks).toEqual([]);
    expect(result.context).toEqual({
      versionId: version,
      goals: [],
      expectation: null,
      recentRecords: [],
      confirmedQa: [],
      thread: { previousRound: null, pendingHandoffs: [], pending: { count: 0, ids: [] } },
    });
  });

  it('目标进度未知保持 null，并列出未知子事项', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const unknown = addNode(svc, version, '未知进度事项');

    const result = versionBrief(svc.state, version);
    expect(result.progress.value).toBeNull();
    expect(result.progress.value).not.toBe(0);
    expect(result.progress.unknownChildren).toContain(unknown);
  });

  it('可开工 / 被阻塞只取版本子树，并与 ProjectCalculator 同口径', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const otherVersion = addVersion(svc, 'V0.2');
    const ready = addNode(svc, version, '可开工', { status: 'in_progress' });
    const prerequisite = addNode(svc, version, '未完成前置', { status: 'in_progress' });
    const blocked = addNode(svc, version, '被阻塞', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: blocked,
    });
    const outside = addNode(svc, otherVersion, '版本外可开工', { status: 'in_progress' });

    const result = versionBrief(svc.state, version);
    const calculator = svc.calculator();
    expect(result.readyItems.map((item) => item.id)).toContain(ready);
    expect(result.readyItems.map((item) => item.id)).not.toContain(outside);
    expect(result.blockedItems.map((item) => item.id)).toEqual([blocked]);
    expect(result.blockedItems[0]?.blockedBy[0]?.rootCauseId).toBe(prerequisite);
    expect(calculator.isReady(ready)).toBe(true);
    expect(calculator.blockedBy(blocked).length > 0).toBe(true);
  });

  it('开放风险只取版本范围：版本子树、关联事项与关联目标，长线目标不混入', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const otherVersion = addVersion(svc, 'V0.2');
    const itemInVersion = addNode(svc, version, '版本内事项');

    const inSubtree = addNode(svc, version, '版本内风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    const linkedByItem = addNode(svc, otherVersion, '关联版本内事项的风险', {
      type: 'risk',
      metadata: { relatedItemIds: [itemInVersion] },
    });
    const outside = addNode(svc, otherVersion, '版本外风险', {
      type: 'risk',
      metadata: { severity: 'critical' },
    });
    const closed = addNode(svc, version, '已关闭风险', { type: 'risk' });
    submitForReview(svc, closed);
    svc.dispatch({ type: 'complete_node', nodeId: closed, reason: '已处理' });

    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '版本范围',
      scope: 'version',
      versionId: version,
    });
    const versionGoalId = listGoals(svc.state).find((goal) => goal.versionId === version)!.id;
    const linkedByGoal = addNode(svc, otherVersion, '关联版本目标的风险', { type: 'risk' });
    svc.dispatch({
      type: 'update_goal',
      goalId: versionGoalId,
      patch: { itemIds: [linkedByGoal] },
    });
    // 长线目标也关联同一风险，但不能把版本范围扩大到版本外。
    svc.dispatch({
      type: 'create_goal',
      name: '长线目标',
      content: '不进入版本目标',
      scope: 'longterm',
      itemIds: [linkedByGoal],
    });

    const result = versionBrief(svc.state, version);
    expect(result.risks.map((risk) => risk.id).sort()).toEqual(
      [inSubtree, linkedByItem, linkedByGoal].sort(),
    );
    expect(result.risks.map((risk) => risk.id)).not.toContain(outside);
    expect(result.risks.map((risk) => risk.id)).not.toContain(closed);
  });

  it('同一 revision 输出完全稳定，只读且不产生事件', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });

    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const first = versionBrief(svc.state, version);
    const second = versionBrief(svc.state, version);
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(first.schemaVersion).toBe(BRIEF_SCHEMA_VERSION);
    expect(first.generatedAt).toBe(GENERATED_AT);
    expect(first.revision).toBe(svc.state.project.revision);
  });

  it('版本目标全达终点只是数字门槛，不等于版本完成', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    submitForReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });

    const result = versionBrief(svc.state, version);
    expect(result.progressComplete).toBe(true);
    expect(result.notes.some((note) => note.includes('仍需回归版本预期'))).toBe(true);
    // 协议里没有「版本完成」字段：100% 只代表可进入语义评估。
    expect('completed' in result).toBe(false);
  });
});

describe('版本开工包对账分节 alignment', () => {
  it('事项开工包不变；版本开工包无记录时显式 missing', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项');

    expect('alignment' in brief(svc.state, item)).toBe(false);
    expect(versionBrief(svc.state, version).alignment).toEqual({
      status: 'missing',
      promise: null,
      clauses: [],
      truncated: false,
      unmappedGoals: [],
      supportGoals: [],
      counts: {
        clauses: 0,
        covered: 0,
        uncovered: 0,
        explainedClauses: 0,
        unexplainedClauses: 0,
        mappedGoals: 0,
        unmappedGoals: 0,
        explainedGoals: 0,
        unexplainedGoals: 0,
        supportGoals: 0,
        decisions: 0,
        invalidDecisions: 0,
        drift: 0,
      },
    });
  });

  it('有记录时输出承诺、截断的子句 / 未映射目标、支撑目标与计数，且不改变缺口 / 下一步 / 可开工', () => {
    const svc = makeService();
    const version = addVersionWithDelivery(svc, 'V0.1', '这一版交付对账');
    const goals: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      goals.push(addVersionGoal(svc, version, `目标 ${index}`));
    }

    const before = versionBrief(svc.state, version);
    const clauses: AlignmentMapClauseInput[] = [];
    for (let index = 0; index < 7; index += 1) {
      clauses.push({ key: `empty-${index}`, text: `空子句 ${index}`, goalIds: [] });
    }
    recordAlignment(svc, version, clauses, [
      { goalId: goals[0]!, reason: '作为支撑目标' },
    ]);
    const after = versionBrief(svc.state, version);

    expect(after.alignment.status).toBe('stale');
    expect(after.alignment.promise).toBe('这一版交付对账');
    expect(after.alignment.clauses).toHaveLength(5);
    expect(after.alignment.truncated).toBe(true);
    expect(after.alignment.unmappedGoals).toHaveLength(5);
    expect(after.alignment.supportGoals.map((entry) => entry.goalId)).toEqual([goals[0]]);
    expect(after.alignment.counts).toEqual({
      clauses: 7,
      covered: 0,
      uncovered: 7,
      explainedClauses: 0,
      unexplainedClauses: 7,
      mappedGoals: 1,
      unmappedGoals: 6,
      explainedGoals: 0,
      unexplainedGoals: 6,
      supportGoals: 1,
      decisions: 0,
      invalidDecisions: 0,
      drift: 13,
    });

    // 对账只是提示：缺口、下一步、可开工 / 被阻塞与进度都不变。
    expect(after.gaps).toEqual(before.gaps);
    expect(after.nextAdvances).toEqual(before.nextAdvances);
    expect(after.readyItems).toEqual(before.readyItems);
    expect(after.blockedItems).toEqual(before.blockedItems);
    expect(after.progress).toEqual(before.progress);
  });

  it('范围决定带出已解释数与失效决定数：只读，不改变缺口 / 下一步 / 可开工', () => {
    const svc = makeService();
    const version = addVersionWithDelivery(svc, 'V0.1', '这一版交付对账');
    const goalA = addVersionGoal(svc, version, '目标 A');
    const goalB = addVersionGoal(svc, version, '目标 B');
    recordAlignment(svc, version, [
      { key: 'c1', text: '已覆盖子句', goalIds: [goalA] },
      { key: 'c2', text: '未覆盖子句', goalIds: [] },
    ]);

    const before = versionBrief(svc.state, version);
    svc.dispatch({
      type: 'record_scope_change',
      versionId: version,
      targetKind: 'clause',
      targetId: 'c2',
      targetSnapshot: '未覆盖子句',
      resolution: 'keep',
      reason: '有意的范围调整',
    });
    svc.dispatch({
      type: 'record_scope_change',
      versionId: version,
      targetKind: 'goal',
      targetId: goalB,
      targetSnapshot: '目标 B',
      resolution: 'defer',
      reason: '下一版再做',
    });

    const explained = versionBrief(svc.state, version);
    expect(explained.alignment.counts).toMatchObject({
      covered: 1,
      uncovered: 1,
      explainedClauses: 1,
      unexplainedClauses: 0,
      mappedGoals: 1,
      unmappedGoals: 1,
      explainedGoals: 1,
      unexplainedGoals: 0,
      decisions: 2,
      invalidDecisions: 0,
      drift: 0,
    });
    const clause = explained.alignment.clauses.find((entry) => entry.key === 'c2')!;
    // 原始事实仍是未覆盖；explained 不是「已覆盖」。
    expect(clause).toMatchObject({ covered: false, explained: true });
    expect(clause.decision).toMatchObject({ resolution: 'keep', valid: true });
    expect(
      explained.alignment.unmappedGoals.find((entry) => entry.id === goalB),
    ).toMatchObject({ explained: true });

    // 只读提示：门禁相关分节完全不变。
    expect(explained.gaps).toEqual(before.gaps);
    expect(explained.nextAdvances).toEqual(before.nextAdvances);
    expect(explained.readyItems).toEqual(before.readyItems);
    expect(explained.blockedItems).toEqual(before.blockedItems);
    expect(explained.progress).toEqual(before.progress);

    // 已解释漂移不进入判断队列的 scope_drift 条目，接手包 pending 同口径。
    const queue = buildInbox(svc.state, { generatedAt: GENERATED_AT, version });
    expect(queue.entries.filter((entry) => entry.type === 'scope_drift')).toEqual([]);
    const handoff = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    expect(
      handoff.pending.groups
        .flatMap((group) => group.entries)
        .filter((entry) => entry.type === 'scope_drift'),
    ).toEqual([]);

    // 重新对账 + 目标改名：旧决定失效，摘要带出失效决定数并提示重新决定。
    recordAlignment(svc, version, [
      { key: 'c1', text: '已覆盖子句', goalIds: [goalA] },
      { key: 'c2', text: '未覆盖子句（修订）', goalIds: [] },
    ]);
    svc.dispatch({ type: 'update_goal', goalId: goalB, patch: { name: '目标 B 改名' } });

    const invalid = versionBrief(svc.state, version);
    expect(invalid.alignment.counts).toMatchObject({
      covered: 1,
      uncovered: 1,
      explainedClauses: 0,
      unexplainedClauses: 1,
      mappedGoals: 1,
      unmappedGoals: 1,
      explainedGoals: 0,
      unexplainedGoals: 1,
      decisions: 0,
      invalidDecisions: 2,
      drift: 2,
    });

    const invalidQueue = buildInbox(svc.state, { generatedAt: GENERATED_AT, version });
    const scopeDrift = invalidQueue.entries.filter((entry) => entry.type === 'scope_drift');
    expect(scopeDrift).toHaveLength(2);
    expect(scopeDrift.every((entry) => entry.severity === 'warning')).toBe(true);
    expect(scopeDrift.every((entry) => entry.sourceId === 'invalid_decision')).toBe(true);
    expect(scopeDrift.every((entry) => entry.closeHint.includes('重新决定'))).toBe(true);
    expect(invalid.gaps).toEqual(before.gaps);
    expect(invalid.readyItems).toEqual(before.readyItems);
  });
});

describe('开工包缺口检查 gaps', () => {
  it('无版本预期：版本目标 blocking，事项目标仅 warning，设置后关闭', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');

    const versionGap = versionBrief(svc.state, version).gaps.find(
      (gap) => gap.code === 'missing_version_expectation',
    );
    expect(versionGap?.severity).toBe('blocking');
    expect(versionGap?.entityId).toBe(version);

    const item = addNode(svc, version, '事项');
    const itemGap = brief(svc.state, item).gaps.find(
      (gap) => gap.code === 'missing_version_expectation',
    );
    expect(itemGap?.severity).toBe('warning');
    expect(itemGap?.entityId).toBe(version);

    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第一版预期',
    });
    expect(
      versionBrief(svc.state, version).gaps.some(
        (gap) => gap.code === 'missing_version_expectation',
      ),
    ).toBe(false);
    expect(
      brief(svc.state, item).gaps.some((gap) => gap.code === 'missing_version_expectation'),
    ).toBe(false);
  });

  it('无挂载目标：blocking，事项与版本目标都可用目标挂载关闭', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项');

    const itemGap = brief(svc.state, item).gaps.find((gap) => gap.code === 'missing_goal');
    expect(itemGap?.severity).toBe('blocking');
    expect(itemGap?.entityId).toBe(item);

    svc.dispatch({
      type: 'create_goal',
      name: '事项目标',
      content: '内容',
      scope: 'longterm',
      itemIds: [item],
    });
    expect(brief(svc.state, item).gaps.some((gap) => gap.code === 'missing_goal')).toBe(false);

    const versionGap = versionBrief(svc.state, version).gaps.find(
      (gap) => gap.code === 'missing_goal',
    );
    expect(versionGap?.severity).toBe('blocking');
    expect(versionGap?.entityId).toBe(version);

    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    expect(
      versionBrief(svc.state, version).gaps.some((gap) => gap.code === 'missing_goal'),
    ).toBe(false);
  });

  it('无必要验收条件：只有可选条件时仍 blocking，补必要条件后关闭', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '可选条件',
      required: false,
    });

    const gap = brief(svc.state, item).gaps.find(
      (candidate) => candidate.code === 'missing_required_criterion',
    );
    expect(gap?.severity).toBe('blocking');
    expect(gap?.entityId).toBe(item);

    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    expect(
      brief(svc.state, item).gaps.some(
        (candidate) => candidate.code === 'missing_required_criterion',
      ),
    ).toBe(false);
  });

  it('无系统归属：warning，关联系统后关闭', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const system = addNode(svc, version, '系统', { type: 'system' });
    const item = addNode(svc, version, '事项');

    const gap = brief(svc.state, item).gaps.find(
      (candidate) => candidate.code === 'missing_system',
    );
    expect(gap?.severity).toBe('warning');
    expect(gap?.entityId).toBe(item);

    svc.dispatch({ type: 'link_system', nodeId: item, systemId: system });
    expect(brief(svc.state, item).gaps.some((candidate) => candidate.code === 'missing_system')).toBe(
      false,
    );
  });

  it('被阻塞：blocking，前置完成后关闭', () => {
    const svc = makeService();
    const prerequisite = addNode(svc, svc.rootId, '前置', { status: 'in_progress' });
    const item = addNode(svc, svc.rootId, '后续');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: item });

    const gap = brief(svc.state, item).gaps.find((candidate) => candidate.code === 'blocked');
    expect(gap?.severity).toBe('blocking');
    expect(gap?.message).toContain(prerequisite);
    expect(gap?.message).toContain('前置');

    submitForReview(svc, prerequisite);
    svc.dispatch({ type: 'complete_node', nodeId: prerequisite });
    expect(brief(svc.state, item).gaps.some((candidate) => candidate.code === 'blocked')).toBe(false);
  });

  it('进度未知：warning 且未知不等于 0，补齐进度后关闭', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');

    const result = brief(svc.state, item);
    expect(result.target.progress.value).toBeNull();
    const gap = result.gaps.find((candidate) => candidate.code === 'unknown_progress');
    expect(gap?.severity).toBe('warning');
    expect(gap?.entityId).toBe(item);

    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0 });
    expect(
      brief(svc.state, item).gaps.some((candidate) => candidate.code === 'unknown_progress'),
    ).toBe(false);
  });

  it('高严重度开放风险无应对措施：blocking，补 mitigation 后关闭，低严重度不报', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const risk = addNode(svc, svc.rootId, '高风险', {
      type: 'risk',
      metadata: { severity: 'high', relatedItemIds: [item] },
    });
    addNode(svc, svc.rootId, '低风险', {
      type: 'risk',
      metadata: { severity: 'low', relatedItemIds: [item] },
    });

    const gaps = brief(svc.state, item).gaps.filter(
      (candidate) => candidate.code === 'unmitigated_high_risk',
    );
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.severity).toBe('blocking');
    expect(gaps[0]?.entityId).toBe(risk);

    svc.dispatch({
      type: 'update_node',
      nodeId: risk,
      patch: {
        metadata: {
          severity: 'high',
          relatedItemIds: [item],
          mitigation: '已安排排查',
        },
      },
    });
    expect(
      brief(svc.state, item).gaps.some(
        (candidate) => candidate.code === 'unmitigated_high_risk',
      ),
    ).toBe(false);
  });

  it('缺口排序稳定：blocking 在前，同级按规则顺序，再按 entityId', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const prerequisite = addNode(svc, version, '前置', { status: 'in_progress' });
    const item = addNode(svc, version, '事项');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: item });
    const riskA = addNode(svc, version, '风险 A', {
      type: 'risk',
      metadata: { severity: 'critical', relatedItemIds: [item] },
    });
    const riskB = addNode(svc, version, '风险 B', {
      type: 'risk',
      metadata: { severity: 'high', relatedItemIds: [item] },
    });

    const gaps = brief(svc.state, item).gaps;
    expect(gaps.map((gap) => `${gap.severity}:${gap.code}`)).toEqual([
      'blocking:missing_goal',
      'blocking:missing_required_criterion',
      'blocking:blocked',
      'blocking:unmitigated_high_risk',
      'blocking:unmitigated_high_risk',
      'warning:missing_version_expectation',
      'warning:missing_system',
      'warning:unknown_progress',
    ]);
    expect(
      gaps
        .filter((gap) => gap.code === 'unmitigated_high_risk')
        .map((gap) => gap.entityId),
    ).toEqual([riskA, riskB].sort((a, b) => a.localeCompare(b)));
    // 同一 revision 两次构建完全一致。
    expect(brief(svc.state, item).gaps).toEqual(gaps);
  });
});

describe('开工包决策上下文 context', () => {
  it('上下文为空：显式空数组与 null，不猜测内容', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '没有上下文');

    expect(brief(svc.state, item).context).toEqual({
      versionId: svc.state.project.rootId,
      goals: [],
      expectation: null,
      recentRecords: [],
      confirmedQa: [],
      thread: { previousRound: null, pendingHandoffs: [], pending: { count: 0, ids: [] } },
    });
  });

  it('只带当前版本的目标、预期、推进记录与 Q&A，不跨版本泄漏', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1');
    const v2 = addVersion(svc, 'V2');
    const item1 = addNode(svc, v1, '事项一');
    const item2 = addNode(svc, v2, '事项二');
    svc.dispatch({ type: 'set_version_expectation', versionId: v1, expectation: 'V1 预期' });
    svc.dispatch({ type: 'set_version_expectation', versionId: v2, expectation: 'V2 预期' });
    svc.dispatch({
      type: 'create_goal',
      name: '目标一',
      content: '内容一',
      scope: 'version',
      versionId: v1,
      itemIds: [item1],
    });
    svc.dispatch({
      type: 'create_goal',
      name: '目标二',
      content: '内容二',
      scope: 'version',
      versionId: v2,
      itemIds: [item2],
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item1,
      kind: 'implementation',
      content: '推进一',
      outcome: '结果一',
      cognition: '认知一',
      decisions: '决策一',
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item2,
      kind: 'exploration',
      content: '推进二',
    });

    const result = buildWorkBrief(svc.state, item1, {
      generatedAt: GENERATED_AT,
      versionQa: [
        {
          id: 'qa-v1',
          versionId: v1,
          question: 'V1 问题',
          answer: 'V1 结论',
          confirmed: true,
          sortOrder: 0,
        },
        {
          id: 'qa-v2',
          versionId: v2,
          question: 'V2 问题',
          answer: 'V2 结论',
          confirmed: true,
          sortOrder: 0,
        },
      ],
    });

    expect(result.context.versionId).toBe(v1);
    expect(result.context.expectation?.current).toBe('V1 预期');
    expect(result.context.expectation?.history).toEqual([]);
    expect(result.context.confirmedQa.map((entry) => entry.id)).toEqual(['qa-v1']);
    expect(result.context.recentRecords.map((record) => record.content)).toEqual(['推进一']);
    expect(result.context.recentRecords[0]).toMatchObject({
      kind: 'implementation',
      outcome: '结果一',
      cognition: '认知一',
      decisions: '决策一',
    });
    expect(result.context.goals.map((goal) => goal.name)).toEqual(['目标一']);
    expect(typeof result.context.goals[0]?.estimatedProgress).toBe('number');
  });

  it('未确认 Q&A 不进入结论，也不占上限名额', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项');

    const result = buildWorkBrief(svc.state, item, {
      generatedAt: GENERATED_AT,
      versionQa: [
        {
          id: 'qa-discussing',
          versionId: version,
          question: '讨论中问题',
          answer: '当前倾向',
          confirmed: false,
          sortOrder: 0,
        },
        {
          id: 'qa-confirmed',
          versionId: version,
          question: '已确认问题',
          answer: '结论',
          relatedRef: 'G1',
          confirmed: true,
          sortOrder: 1,
        },
      ],
    });

    expect(result.context.confirmedQa.map((entry) => entry.id)).toEqual(['qa-confirmed']);
    expect(result.context.confirmedQa[0]?.relatedRef).toBe('G1');
    expect(
      result.context.confirmedQa.some((entry) => entry.question.includes('讨论中')),
    ).toBe(false);
  });

  it('排序固定且有上限：目标按 id、记录与修订新的在前、Q&A 按 sortOrder', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项');
    for (let i = 0; i < 7; i += 1) {
      svc.dispatch({
        type: 'create_goal',
        name: `目标 ${i}`,
        content: `内容 ${i}`,
        scope: 'version',
        versionId: version,
        itemIds: [item],
      });
    }
    for (let i = 0; i < 7; i += 1) {
      svc.dispatch({
        type: 'add_progress_record',
        nodeId: item,
        kind: i % 2 === 0 ? 'implementation' : 'exploration',
        content: `记录 ${i}`,
        outcome: `结果 ${i}`,
        cognition: `认知 ${i}`,
        decisions: `决策 ${i}`,
      });
    }
    for (let i = 0; i < 8; i += 1) {
      svc.dispatch({
        type: 'set_version_expectation',
        versionId: version,
        expectation: `预期 ${i}`,
        reason: `原因 ${i}`,
      });
    }
    const qa = Array.from({ length: 10 }, (_, i) => ({
      id: `qa-${String(i).padStart(2, '0')}`,
      versionId: version,
      question: `问题 ${i}`,
      answer: `答案 ${i}`,
      confirmed: i % 2 === 0,
      sortOrder: i,
    }));

    const result = buildWorkBrief(svc.state, item, {
      generatedAt: GENERATED_AT,
      versionQa: qa,
    });

    const goalIds = listGoals(svc.state)
      .map((goal) => goal.id)
      .sort((a, b) => a.localeCompare(b));
    expect(result.context.goals.map((goal) => goal.id)).toEqual(
      goalIds.slice(0, BRIEF_CONTEXT_LIMIT),
    );

    const records = [...svc.state.progressRecords].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    );
    expect(result.context.recentRecords.map((record) => record.id)).toEqual(
      records.slice(0, BRIEF_CONTEXT_LIMIT).map((record) => record.id),
    );

    const history = [...svc.state.expectations[0]!.history].sort(
      (a, b) => b.changedAt.localeCompare(a.changedAt) || a.text.localeCompare(b.text),
    );
    expect(result.context.expectation?.current).toBe('预期 7');
    expect(result.context.expectation?.history.map((entry) => entry.text)).toEqual(
      history.slice(0, BRIEF_CONTEXT_LIMIT).map((entry) => entry.text),
    );

    // 偶数序号的 Q&A 已确认；先过滤再截断，讨论中的不会挤掉结论。
    expect(result.context.confirmedQa.map((entry) => entry.id)).toEqual([
      'qa-00',
      'qa-02',
      'qa-04',
      'qa-06',
      'qa-08',
    ]);

    // 同一 revision + 同一注入 Q&A：输出完全稳定。
    expect(
      buildWorkBrief(svc.state, item, { generatedAt: GENERATED_AT, versionQa: qa }),
    ).toEqual(result);
  });

  it('版本开工包同样带上下文：版本目标、版本内推进记录与 Q&A', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项');
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '版本内推进',
    });

    const result = buildVersionBrief(svc.state, version, {
      generatedAt: GENERATED_AT,
      versionQa: [
        {
          id: 'qa-1',
          versionId: version,
          question: 'Q',
          answer: 'A',
          confirmed: true,
          sortOrder: 0,
        },
      ],
    });

    expect(result.context.versionId).toBe(version);
    expect(result.context.goals.map((goal) => goal.content)).toEqual(['目标内容']);
    expect(result.context.recentRecords.map((record) => record.content)).toEqual([
      '版本内推进',
    ]);
    expect(result.context.confirmedQa.map((entry) => entry.id)).toEqual(['qa-1']);
  });

  it('事项开工包注入线程摘要：上一回合裁决 / 回流、待处理回流与未决条数', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '线程事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    const firstRevision = svc.state.project.revision;
    let state = applyRound(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '第一回合' }],
      `work:${item}:${firstRevision}`,
    );
    const secondRevision = state.project.revision;
    state = applyRound(
      state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '第二回合' }],
      `work:${item}:${secondRevision}`,
      1200,
    );

    const result = buildWorkBrief(state, item, { generatedAt: GENERATED_AT });
    // 与 thread 命令同一投影：摘要不重算裁决或未决。
    const expected = summarizeWorkThread(
      buildWorkThread(state, item, { generatedAt: GENERATED_AT }),
    );
    expect(result.context.thread).toEqual(expected);
    expect(result.context.thread.previousRound).toMatchObject({
      revision: secondRevision,
      workPlanId: `work:${item}:${secondRevision}`,
      handoffPlanId: `handoff:${item}:${secondRevision}`,
      verdict: 'continue',
      handoff: 'pending',
    });
    expect(result.context.thread.pendingHandoffs).toEqual([
      `handoff:${item}:${secondRevision}`,
      `handoff:${item}:${firstRevision}`,
    ]);
    expect(result.context.thread.pending.count).toBeGreaterThan(0);
    expect(result.context.thread.pending.ids).toEqual(
      buildWorkThread(state, item, { generatedAt: GENERATED_AT }).pending.map(
        (entry) => entry.id,
      ),
    );
    // 同一 revision 稳定。
    expect(buildWorkBrief(state, item, { generatedAt: GENERATED_AT })).toEqual(result);

    // 回流处理后不再待处理；上一回合状态同步为 applied。
    state = applyRound(
      state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '回流' }],
      `handoff:${item}:${secondRevision}`,
      1400,
    );
    const applied = buildWorkBrief(state, item, { generatedAt: GENERATED_AT });
    expect(applied.context.thread.previousRound?.handoff).toBe('applied');
    expect(applied.context.thread.pendingHandoffs).toEqual([
      `handoff:${item}:${firstRevision}`,
    ]);
  });

  it('版本开工包只汇总版本子树回合，不混入其他版本', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1');
    const v2 = addVersion(svc, 'V2');
    const item1 = addNode(svc, v1, '事项一', { status: 'in_progress' });
    const item2 = addNode(svc, v2, '事项二', { status: 'in_progress' });
    const v1Revision = svc.state.project.revision;
    let state = applyRound(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item1, kind: 'implementation', content: 'V1 回合' }],
      `work:${item1}:${v1Revision}`,
    );
    const v2Revision = state.project.revision;
    state = applyRound(
      state,
      [{ type: 'add_progress_record', nodeId: item2, kind: 'implementation', content: 'V2 回合' }],
      `work:${item2}:${v2Revision}`,
      1200,
    );

    // V2 回合 revision 更晚：若不做范围过滤就会串版本。
    const result = buildVersionBrief(state, v1, { generatedAt: GENERATED_AT });
    expect(result.context.thread.previousRound?.workPlanId).toBe(
      `work:${item1}:${v1Revision}`,
    );
    expect(result.context.thread.pendingHandoffs).toEqual([`handoff:${item1}:${v1Revision}`]);
    expect(result.context.thread.pending).toEqual({
      count: 1,
      ids: [`handoff:${item1}:${v1Revision}`],
    });
    expect(JSON.stringify(result.context.thread)).not.toContain(item2);
    // 同一 revision 稳定。
    expect(buildVersionBrief(state, v1, { generatedAt: GENERATED_AT })).toEqual(result);
  });
});

describe('开工包变更对照 changes（--since）', () => {
  function planContext(planId: string, reason: string | null = '测试变更集') {
    return createSystemContext({
      ids: createSequentialIds(1000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'agent', type: 'agent' },
      plan: { id: planId, reason },
    });
  }

  it('带 planId 的变更集按目标子树聚合：事件数、revision 范围与事件类型', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项');
    const since = svc.state.project.revision;
    const commands: Command[] = [
      { type: 'change_status', nodeId: item, to: 'in_progress' },
      { type: 'set_progress', nodeId: item, value: 0.5 },
      { type: 'add_criterion', nodeId: item, description: '验收条件' },
    ];
    const applied = simulatePlan(svc.state, commands, planContext('p-1', '推进事项'));
    expect(applied.ok).toBe(true);

    const result = buildWorkBrief(applied.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: since,
    });

    expect(result.changes).toBeDefined();
    const changes = result.changes!;
    expect(changes.sinceRevision).toBe(since);
    expect(changes.currentRevision).toBe(applied.state.project.revision);
    expect(changes.events).toBe(3);
    expect(changes.startRevision).toBe(since + 1);
    expect(changes.endRevision).toBe(since + 3);
    expect(changes.types).toEqual([
      'criterion.updated',
      'item.progress_changed',
      'item.status_changed',
    ]);
    expect(changes.plans).toHaveLength(1);
    expect(changes.plans[0]).toMatchObject({
      planId: 'p-1',
      reason: '推进事项',
      events: 3,
      startRevision: since + 1,
      endRevision: since + 3,
    });
    expect(changes.plans[0]?.types).toEqual(changes.types);
  });

  it('没有相关事件时显式为空：plans 为空、revision 范围为 null', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const applied = simulatePlan(
      svc.state,
      [{ type: 'set_progress', nodeId: item, value: 0.2 }],
      planContext('p-done'),
    );

    const result = buildWorkBrief(applied.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: applied.state.project.revision,
    });

    expect(result.changes).toEqual({
      sinceRevision: applied.state.project.revision,
      currentRevision: applied.state.project.revision,
      events: 0,
      startRevision: null,
      endRevision: null,
      types: [],
      plans: [],
    });
  });

  it('非法 revision 直接 INVALID_ARGUMENT：负数、超过当前、非整数', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    for (const sinceRevision of [-1, svc.state.project.revision + 1, 1.5]) {
      const error = catchDomainError(() =>
        buildWorkBrief(svc.state, item, { generatedAt: GENERATED_AT, sinceRevision }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.details['sinceRevision']).toBe(sinceRevision);
    }
  });

  it('无关写入不进入结果；无 nodeId 的依赖事件按两端关联过滤', () => {
    const svc = makeService();
    const target = addNode(svc, svc.rootId, '目标事项');
    const otherA = addNode(svc, svc.rootId, '其它 A');
    const otherB = addNode(svc, svc.rootId, '其它 B');
    const since = svc.state.project.revision;

    const related = simulatePlan(
      svc.state,
      [{ type: 'add_dependency', prerequisiteId: otherA, dependentId: target }],
      planContext('p-related'),
    );
    // 依赖事件 nodeId 为 null，靠 payload 的 prerequisiteId / dependentId 关联。
    const unrelated = simulatePlan(
      related.state,
      [{ type: 'add_dependency', prerequisiteId: otherA, dependentId: otherB }],
      planContext('p-unrelated'),
    );

    const result = buildWorkBrief(unrelated.state, target, {
      generatedAt: GENERATED_AT,
      sinceRevision: since,
    });

    expect(result.changes?.plans.map((plan) => plan.planId)).toEqual(['p-related']);
    expect(result.changes?.types).toEqual(['dependency.added']);
    expect(result.changes?.events).toBe(1);
  });

  it('关联目标与关联风险的事件进入范围，其它目标 / 风险不进入', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const relatedRisk = addNode(svc, svc.rootId, '关联风险', {
      type: 'risk',
      metadata: { relatedItemIds: [item] },
    });
    const otherRisk = addNode(svc, svc.rootId, '无关风险', { type: 'risk' });
    const since = svc.state.project.revision;

    const related = simulatePlan(
      svc.state,
      [
        {
          type: 'create_goal',
          name: '关联目标',
          content: '内容',
          scope: 'longterm',
          itemIds: [item],
        },
        {
          type: 'update_node',
          nodeId: relatedRisk,
          patch: { metadata: { severity: 'high', relatedItemIds: [item] } },
        },
      ],
      planContext('p-related'),
    );
    const unrelated = simulatePlan(
      related.state,
      [
        {
          type: 'update_node',
          nodeId: otherRisk,
          patch: { metadata: { severity: 'low' } },
        },
      ],
      planContext('p-other'),
    );

    const result = buildWorkBrief(unrelated.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: since,
    });

    expect(result.changes?.plans.map((plan) => plan.planId)).toEqual(['p-related']);
    expect(result.changes?.types).toEqual(['goal.created', 'item.updated']);
  });

  it('版本开工包同一口径：只取版本子树与版本目标', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const otherVersion = addVersion(svc, 'V2');
    const inside = addNode(svc, version, '版本内事项');
    const outside = addNode(svc, otherVersion, '版本外事项');
    const since = svc.state.project.revision;

    const applied = simulatePlan(
      svc.state,
      [
        { type: 'set_progress', nodeId: inside, value: 0.4 },
        { type: 'set_progress', nodeId: outside, value: 0.6 },
      ],
      planContext('p-version'),
    );

    const result = buildVersionBrief(applied.state, version, {
      generatedAt: GENERATED_AT,
      sinceRevision: since,
    });

    expect(result.changes?.events).toBe(1);
    expect(result.changes?.plans.map((plan) => plan.planId)).toEqual(['p-version']);
    expect(result.changes?.types).toEqual(['item.progress_changed']);
  });
});

describe('开工包记忆 memory（只增不改）', () => {
  it('事项开工包带当前版本的有效结论：文本 + 来源 + 状态；范围外不出现', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1');
    const v2 = addVersion(svc, 'V2');
    const item1 = addNode(svc, v1, '事项一');
    const item2 = addNode(svc, v2, '事项二');
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item1,
      kind: 'implementation',
      content: '推进一',
      decisions: '决策一',
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item2,
      kind: 'implementation',
      content: '推进二',
      decisions: '决策二',
    });

    const result = brief(svc.state, item1);
    expect(result.memory.versionId).toBe(v1);
    const texts = result.memory.entries.map((entry) => entry.text);
    expect(texts).toContain('决策一');
    expect(texts).not.toContain('决策二');
    const entry = result.memory.entries.find((candidate) => candidate.text === '决策一')!;
    expect(entry.status).toBe('active');
    expect(entry.source.type).toBe('progress_decision');
    expect(entry.source.id.length).toBeGreaterThan(0);
    // 旧字段语义不变：上下文仍是当前版本，下一步仍按同一状态推导。
    expect(result.context.versionId).toBe(v1);
    expect(result.next.primary).toBe('start');
  });

  it('版本开工包同样带版本范围记忆；空项目显式为空', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项');
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '推进',
      decisions: '版本决策',
    });

    const result = versionBrief(svc.state, version);
    expect(result.memory.versionId).toBe(version);
    expect(result.memory.entries.map((entry) => entry.text)).toContain('版本决策');
    expect(result.memory.entries.every((entry) => entry.status === 'active')).toBe(true);

    const emptySvc = makeService();
    const empty = versionBrief(emptySvc.state, emptySvc.state.project.rootId);
    expect(empty.memory).toEqual({
      versionId: emptySvc.state.project.rootId,
      entries: [],
      total: 0,
      truncated: false,
    });
  });

  it('memoryLimit 只截断记忆，不改变上下文、缺口或下一步', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项');
    for (let index = 0; index < 4; index += 1) {
      svc.dispatch({
        type: 'add_progress_record',
        nodeId: item,
        kind: 'implementation',
        content: `推进 ${index}`,
        decisions: `决策 ${index}`,
      });
    }

    const full = buildWorkBrief(svc.state, item, { generatedAt: GENERATED_AT });
    const limited = buildWorkBrief(svc.state, item, {
      generatedAt: GENERATED_AT,
      memoryLimit: 1,
    });
    expect(limited.memory.entries).toHaveLength(1);
    expect(limited.memory.truncated).toBe(true);
    expect(limited.memory.total).toBe(full.memory.total);
    expect(limited.context).toEqual(full.context);
    expect(limited.next).toEqual(full.next);
    expect(limited.gaps).toEqual(full.gaps);
  });
});

describe('开工包问询 inquiries（只读提示）', () => {
  type RecordInquiry = Extract<Command, { type: 'record_inquiry' }>;

  function ask(
    svc: ReturnType<typeof makeService>,
    overrides: Partial<RecordInquiry> = {},
  ): string {
    const event = svc.dispatch({
      type: 'record_inquiry',
      scope: 'project',
      question: '要不要做？',
      options: [{ label: '做' }, { label: '不做' }],
      blocking: false,
      ...overrides,
    })[0]!;
    return String(event.payload['inquiryId']);
  }

  it('事项包：只含该事项、所属版本与项目范围的 open 问询；已回答不出现', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1');
    const v2 = addVersion(svc, 'V2');
    const item1 = addNode(svc, v1, '事项一');
    const item2 = addNode(svc, v2, '事项二');
    const projectInquiry = ask(svc);
    const versionInquiry = ask(svc, { scope: 'version', scopeId: v1 });
    const itemInquiry = ask(svc, { scope: 'item', scopeId: item1 });
    const answered = ask(svc, { scope: 'item', scopeId: item1 });
    const otherItem = ask(svc, { scope: 'item', scopeId: item2 });
    const otherVersion = ask(svc, { scope: 'version', scopeId: v2 });
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: answered,
      optionIndex: 0,
      reason: '已回答',
    });

    const result = brief(svc.state, item1);
    const ids = result.inquiries.entries.map((entry) => entry.id);
    expect(ids).toContain(projectInquiry);
    expect(ids).toContain(versionInquiry);
    expect(ids).toContain(itemInquiry);
    expect(ids).not.toContain(answered);
    expect(ids).not.toContain(otherItem);
    expect(ids).not.toContain(otherVersion);
    expect(result.inquiries.total).toBe(3);
    expect(result.inquiries.truncated).toBe(false);
  });

  it('版本包：收集该版本、子树内目标 / 事项 / 系统与项目范围的 open 问询', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const otherVersion = addVersion(svc, 'V2');
    const item = addNode(svc, version, '事项');
    const otherItem = addNode(svc, otherVersion, '别处事项');
    const system = addNode(svc, version, '战斗系统', { type: 'system' });
    svc.dispatch({ type: 'link_system', nodeId: item, systemId: system });
    const goal = String(
      svc.dispatch({
        type: 'create_goal',
        name: '版本目标',
        content: '交付',
        scope: 'version',
        versionId: version,
      })[0]!.nodeId,
    );

    const projectInquiry = ask(svc);
    const versionInquiry = ask(svc, { scope: 'version', scopeId: version });
    const itemInquiry = ask(svc, { scope: 'item', scopeId: item });
    const systemInquiry = ask(svc, { scope: 'system', scopeId: system });
    const goalInquiry = ask(svc, { scope: 'goal', scopeId: goal });
    const otherItemInquiry = ask(svc, { scope: 'item', scopeId: otherItem });
    const otherVersionInquiry = ask(svc, { scope: 'version', scopeId: otherVersion });

    const result = versionBrief(svc.state, version);
    const ids = result.inquiries.entries.map((entry) => entry.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        projectInquiry,
        versionInquiry,
        itemInquiry,
        systemInquiry,
        goalInquiry,
      ]),
    );
    expect(ids).not.toContain(otherItemInquiry);
    expect(ids).not.toContain(otherVersionInquiry);
    expect(result.inquiries.total).toBe(5);
  });

  it('上限 5 条：total 统计截断前数量，blocking 在前且输出稳定', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    for (let index = 0; index < 7; index += 1) {
      ask(svc, {
        question: `问询 ${index}？`,
        blocking: index === 2,
      });
    }

    const first = brief(svc.state, item);
    const second = brief(svc.state, item);
    expect(first.inquiries.entries).toHaveLength(5);
    expect(first.inquiries.total).toBe(7);
    expect(first.inquiries.truncated).toBe(true);
    expect(first.inquiries.entries[0]!.blocking).toBe(true);
    expect(second.inquiries).toEqual(first.inquiries);
  });

  it('问询不改变缺口、下一步或 ready；构建保持只读', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项');
    const before = brief(svc.state, item);
    const versionBefore = versionBrief(svc.state, version);

    ask(svc, { scope: 'item', scopeId: item, blocking: true });
    const answered = ask(svc, { scope: 'version', scopeId: version });
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: answered,
      optionIndex: 0,
      reason: '回答',
    });

    const snapshot = JSON.stringify(svc.state);
    const after = brief(svc.state, item);
    const versionAfter = versionBrief(svc.state, version);
    expect(JSON.stringify(svc.state)).toBe(snapshot);
    expect(after.gaps).toEqual(before.gaps);
    expect(after.next).toEqual(before.next);
    expect(after.ready).toBe(before.ready);
    expect(versionAfter.gaps).toEqual(versionBefore.gaps);
    expect(versionAfter.nextAdvances).toEqual(versionBefore.nextAdvances);
    expect(after.inquiries.entries).toHaveLength(1);
  });
});


describe('开工包契约偏差 contractDeviations（只读投影）', () => {
  function contractFixture(svc: ReturnType<typeof makeService>, criteria: number) {
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '契约事项', { status: 'in_progress' });
    const criterionIds: string[] = [];
    for (let index = 0; index < criteria; index += 1) {
      svc.dispatch({
        type: 'add_criterion',
        nodeId: item,
        description: `条件 ${index}`,
        required: true,
      });
      criterionIds.push(svc.state.items[item]!.criteria.at(-1)!.id);
    }
    return { version, item, criterionIds };
  }

  function recordContract(
    svc: ReturnType<typeof makeService>,
    itemId: string,
    criteriaIds: string[],
  ): void {
    svc.dispatch({
      type: 'record_work_contract',
      itemId,
      criteriaIds,
      intent: '完成这一回合',
      stopConditions: ['验收通过'],
      reason: '测试契约',
    });
  }

  it('无契约时为空；有契约时固定 code 顺序并带 ack 状态与理由；三个投影同口径', () => {
    const svc = makeService();
    const { version, item, criterionIds } = contractFixture(svc, 1);
    const criterionId = criterionIds[0]!;

    const before = brief(svc.state, item);
    expect(before.contractDeviations).toEqual({
      contractId: null,
      entries: [],
      total: 0,
      truncated: false,
    });

    recordContract(svc, item, [criterionId]);
    const reconcile = buildWorkReconcile(svc.state, item);
    const due = brief(svc.state, item);
    expect(due.contractDeviations.contractId).toBe(reconcile.contractId);
    expect(due.contractDeviations.entries.map((entry) => entry.code)).toEqual([
      'criterion_unmet',
      'no_evidence',
    ]);
    expect(due.contractDeviations.entries).toEqual(reconcile.deviations);
    expect(due.contractDeviations.entries.every((entry) => !entry.acknowledged)).toBe(true);
    expect(due.contractDeviations.entries.every((entry) => entry.entityId === criterionId)).toBe(
      true,
    );

    svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'criterion_unmet',
      entityId: criterionId,
      reason: '人已核对，接受未满足偏差',
    });
    const acknowledged = brief(svc.state, item);
    const acked = acknowledged.contractDeviations.entries.find(
      (entry) => entry.code === 'criterion_unmet',
    )!;
    expect(acked).toMatchObject({
      acknowledged: true,
      ackReason: '人已核对，接受未满足偏差',
      entityId: criterionId,
    });
    // 已确认偏差仍带出；顺序与 reconcile 一致。
    expect(acknowledged.contractDeviations.entries).toEqual(
      buildWorkReconcile(svc.state, item).deviations,
    );
    expect(acknowledged.contractDeviations.total).toBe(2);

    const queue = buildInbox(svc.state, { generatedAt: GENERATED_AT, version });
    const queueEntries = queue.entries.filter((entry) => entry.type === 'contract_deviation');
    const queueAck = queueEntries.find((entry) => entry.sourceId === 'criterion_unmet')!;
    const queueOpen = queueEntries.find((entry) => entry.sourceId === 'no_evidence')!;
    expect(queueAck.severity).toBe('info');
    expect(queueAck.message).toContain('人已核对，接受未满足偏差');
    expect(queueOpen.severity).toBe('blocking');
    expect(queueOpen.closeHint).toContain('work ack');

    const handoff = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    const pending = handoff.pending.groups.flatMap((group) => group.entries);
    expect(pending.some((entry) => entry.type === 'contract_deviation' && entry.severity === 'blocking')).toBe(
      true,
    );
    // 同一偏差在 brief / inbox / handoff 的来源与关闭提示不漂移。
    expect(queueOpen.message).toContain(reconcile.deviations[1]!.entityId);
    expect(pending.find((entry) => entry.sourceId === 'no_evidence')?.closeHint).toBe(
      queueOpen.closeHint,
    );

    // 补齐事实后偏差消失：三个投影都不再带出。
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://fixed.txt',
      criterionIds: [criterionId],
    });
    expect(brief(svc.state, item).contractDeviations).toEqual({
      contractId: buildWorkReconcile(svc.state, item).contractId,
      entries: [],
      total: 0,
      truncated: false,
    });
    expect(
      buildInbox(svc.state, { generatedAt: GENERATED_AT, version }).entries.some(
        (entry) => entry.type === 'contract_deviation',
      ),
    ).toBe(false);
    expect(
      buildHandoff(svc.state, { generatedAt: GENERATED_AT, version }).pending.groups.flatMap(
        (group) => group.entries,
      ).some((entry) => entry.type === 'contract_deviation'),
    ).toBe(false);
  });

  it('固定上限截断并保留截断前总数；同一 revision 输出稳定', () => {
    const svc = makeService();
    const { item, criterionIds } = contractFixture(svc, 4);
    recordContract(svc, item, criterionIds);

    const first = brief(svc.state, item);
    const second = brief(svc.state, item);
    expect(first.contractDeviations.entries).toHaveLength(BRIEF_CONTRACT_DEVIATION_LIMIT);
    expect(first.contractDeviations.total).toBe(8);
    expect(first.contractDeviations.truncated).toBe(true);
    expect(first.contractDeviations.entries.map((entry) => entry.code)).toEqual([
      'criterion_unmet',
      'criterion_unmet',
      'criterion_unmet',
      'criterion_unmet',
      'no_evidence',
    ]);
    expect(second).toEqual(first);
  });
});

describe('开工包完成策略 policy（只读引用，不新增缺口规则）', () => {
  function recordPolicy(
    svc: ReturnType<typeof makeService>,
    versionId: string,
    requirements: CompletionRequirementCode[] = ['require_check'],
  ): void {
    svc.dispatch({
      type: 'record_completion_policy',
      versionId,
      requirements,
      reason: '本版必须有新鲜检查',
    });
  }

  function policyFixture(
    svc: ReturnType<typeof makeService>,
    criteria = 1,
  ): { version: string; item: string; criterionIds: string[] } {
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '策略事项', { status: 'in_progress' });
    const criterionIds: string[] = [];
    for (let index = 0; index < criteria; index += 1) {
      svc.dispatch({
        type: 'add_criterion',
        nodeId: item,
        description: `条件 ${index}`,
        required: true,
      });
      criterionIds.push(svc.state.items[item]!.criteria.at(-1)!.id);
    }
    return { version, item, criterionIds };
  }

  it('无策略时为空；有策略时引用同一投影的未满足项与关闭提示，不新增缺口', () => {
    const svc = makeService();
    const { version, item, criterionIds } = policyFixture(svc);
    const criterionId = criterionIds[0]!;

    const withoutPolicy = brief(svc.state, item);
    expect(withoutPolicy.policy.empty).toBe(true);
    expect(withoutPolicy.policy.source).toBeNull();
    expect(withoutPolicy.policy.requirements).toEqual([]);
    expect(withoutPolicy.policy.hints).toEqual([]);
    expect(withoutPolicy.policy.satisfied).toBe(true);

    recordPolicy(svc, version);
    const due = brief(svc.state, item);
    expect(due.policy.empty).toBe(false);
    expect(due.policy.source?.versionId).toBe(version);
    expect(due.policy.satisfied).toBe(false);
    expect(due.policy.unmetTotal).toBe(1);
    expect(due.policy.requirements.map((entry) => entry.code)).toEqual(['require_check']);
    expect(due.policy.requirements[0]!.unmet[0]!.criterionId).toBe(criterionId);
    expect(due.policy.requirements[0]!.closeHint).toContain('rdhub check');
    // hints 复用要求码与同一关闭提示，不新增提示词表。
    expect(due.policy.hints).toEqual([
      {
        code: 'require_check',
        source: 'check',
        unmet: 1,
        closeHint: due.policy.requirements[0]!.closeHint,
      },
    ]);
    // 缺口规则保持固定：记录策略不改变任何既有缺口。
    expect(due.gaps).toEqual(withoutPolicy.gaps);

    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    const satisfied = brief(svc.state, item);
    expect(satisfied.policy.satisfied).toBe(true);
    expect(satisfied.policy.hints).toEqual([]);
    expect(satisfied.policy.unmetTotal).toBe(0);
  });

  it('同一 revision 输出稳定且只读：不产生事件、不改 state', () => {
    const svc = makeService();
    const { version, item } = policyFixture(svc, 2);
    recordPolicy(svc, version, ['require_check', 'require_verification']);
    const before = JSON.stringify(svc.state);
    const eventCount = svc.state.events.length;

    const first = brief(svc.state, item);
    const second = brief(svc.state, item);
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events).toHaveLength(eventCount);
  });
});

describe('开工包见证 witness（只读摘要，固定上限）', () => {
  function addCriterion(
    svc: ReturnType<typeof makeService>,
    nodeId: string,
    description: string,
    required = true,
  ): string {
    svc.dispatch({ type: 'add_criterion', nodeId, description, required });
    return svc.state.items[nodeId]!.criteria.at(-1)!.id;
  }

  it('未绑定为空；绑定后带命令 / 期望 / 超时 / 关闭命令，最近结果固定上限并标注截断', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '见证事项');
    const bound = addCriterion(svc, item, '测试通过');
    const unbound = addCriterion(svc, item, '未绑定');

    const empty = brief(svc.state, item);
    expect(empty.criteria.map((criterion) => criterion.witness)).toEqual([null, null]);

    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: item,
      criterionId: bound,
      command: '  pnpm test  ',
      expectedExitCode: 2,
      timeoutMs: 5000,
    });
    const boundBrief = brief(svc.state, item);
    const witness = boundBrief.criteria.find((criterion) => criterion.id === bound)!.witness!;
    const untouched = boundBrief.criteria.find((criterion) => criterion.id === unbound)!;
    expect(untouched.witness).toBeNull();
    expect(witness).toEqual({
      command: 'pnpm test',
      expectedExitCode: 2,
      timeoutMs: 5000,
      latest: null,
      staleReason: null,
      closeCommand: `rdhub witness run ${item} --criterion ${bound}`,
      truncation: {
        total: 0,
        kept: 0,
        limit: BRIEF_WITNESS_RESULT_LIMIT,
        truncated: false,
      },
    });

    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: bound,
      command: 'pnpm test',
      exitCode: 2,
    });
    const first = brief(svc.state, item).criteria.find((entry) => entry.id === bound)!.witness!;
    expect(first.latest).toMatchObject({ matched: true, exitCode: 2, staleReason: null });
    expect(first.truncation).toEqual({
      total: 1,
      kept: 1,
      limit: BRIEF_WITNESS_RESULT_LIMIT,
      truncated: false,
    });

    // 第二条同命令检查：只展示最新一条，总数保留。
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: bound,
      command: 'pnpm test',
      exitCode: 0,
    });
    const second = brief(svc.state, item).criteria.find((entry) => entry.id === bound)!.witness!;
    expect(second.latest).toMatchObject({ matched: false, exitCode: 0 });
    expect(second.truncation).toEqual({
      total: 2,
      kept: 1,
      limit: BRIEF_WITNESS_RESULT_LIMIT,
      truncated: true,
    });
  });

  it('改动后 stale 原因进入摘要；只读投影不改变 revision / 事件 / state', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '见证事项');
    const criterionId = addCriterion(svc, item, '测试通过');
    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '修改实现',
      files: [{ path: 'src/a.ts' }],
    });

    const before = JSON.stringify(svc.state);
    const eventCount = svc.state.events.length;
    const revision = svc.state.project.revision;
    const first = brief(svc.state, item);
    const second = brief(svc.state, item);
    expect(second).toEqual(first);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(JSON.stringify(svc.state)).toBe(before);

    const witness = first.criteria.find((entry) => entry.id === criterionId)!.witness!;
    expect(witness.staleReason).toBe('changed_after_check');
    expect(witness.latest).toMatchObject({
      matched: true,
      exitCode: 0,
      staleReason: 'changed_after_check',
    });

    // 清除绑定后摘要回到 null。
    svc.dispatch({ type: 'set_criterion_witness', nodeId: item, criterionId });
    expect(brief(svc.state, item).criteria[0]!.witness).toBeNull();
  });
});
