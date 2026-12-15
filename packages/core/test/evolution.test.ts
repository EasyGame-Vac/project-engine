import { describe, expect, it } from 'vitest';
import {
  DomainError,
  estimateGoalProgress,
  evaluateVersion,
  findExpectation,
  isItemActive,
  nextAdvances,
  listGoals,
  listProgressRecords,
  requireGoal,
} from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService, submitForReview } from './helpers.js';

describe('演化式项目管理', () => {
  it('目标独立成表，不占用节点，长线目标可挂事项', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const itemId = addNode(svc, versionId, '道具配置');

    svc.dispatch({
      type: 'create_goal',
      name: '建立完整道具体系',
      content: '长期预期',
      scope: 'longterm',
      itemIds: [itemId],
    });
    svc.dispatch({
      type: 'create_goal',
      name: '完成首版道具配置',
      content: 'V1.0 预期',
      scope: 'version',
      versionId,
    });

    const goals = listGoals(svc.state);
    expect(goals).toHaveLength(2);
    expect(goals.find((goal) => goal.scope === 'version')?.versionId).toBe(versionId);
    expect(goals.find((goal) => goal.scope === 'longterm')?.itemIds).toEqual([itemId]);
    for (const goal of goals) {
      expect(svc.state.items[goal.id]).toBeUndefined();
    }
  });

  it('推进记录可更新目标进度，且记录基线不一致时失败', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const itemId = addNode(svc, versionId, '道具配置');
    svc.dispatch({
      type: 'create_goal',
      name: '完成首版道具配置',
      content: 'V1.0 预期',
      scope: 'version',
      versionId,
    });
    const goalId = listGoals(svc.state)[0]!.id;

    svc.dispatch({
      type: 'add_progress_record',
      nodeId: itemId,
      kind: 'implementation',
      content: '录入基础道具数据',
      cognition: '数值需要再平衡',
      decisions: '保留道具分类',
      goalDeltas: [{ goalId, goalName: '', goalContent: '', before: null, after: 0.75 }],
    });

    expect(requireGoal(svc.state, goalId).progress).toBe(0.75);
    expect(listProgressRecords(svc.state)).toHaveLength(1);
    expect(listProgressRecords(svc.state)[0]!.cognition).toBe('数值需要再平衡');

    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'add_progress_record',
        nodeId: itemId,
        kind: 'exploration',
        content: '再次推进',
        goalDeltas: [{ goalId, goalName: '', goalContent: '', before: 0.2, after: 0.9 }],
      }),
    );
    expect(error).toBeInstanceOf(DomainError);
    expect(error.code).toBe('INVARIANT_VIOLATION');
  });

  it('活跃与状态无关，可以反复切换', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const itemId = addNode(svc, versionId, '道具配置', { status: 'in_progress' });

    expect(isItemActive(svc.state, itemId)).toBe(true);
    svc.dispatch({ type: 'set_item_active', nodeId: itemId, active: false });
    expect(isItemActive(svc.state, itemId)).toBe(false);
    expect(svc.state.items[itemId]!.status).toBe('in_progress');
    svc.dispatch({ type: 'set_item_active', nodeId: itemId, active: true });
    expect(isItemActive(svc.state, itemId)).toBe(true);
  });

  it('版本预期修改保留历史', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V0.1', { type: 'version' });

    svc.dispatch({
      type: 'set_version_expectation',
      versionId,
      expectation: '做出有趣的道具驱动型战斗游戏',
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId,
      expectation: '验证战斗与道具的策略关系',
      reason: '原型体验发现收集深度不是核心',
    });

    const expectation = findExpectation(svc.state, 'version', versionId);
    expect(expectation?.current).toBe('验证战斗与道具的策略关系');
    expect(expectation?.history).toHaveLength(1);
    expect(expectation?.history[0]!.reason).toBe('原型体验发现收集深度不是核心');
  });

  it('目标的系统归属与类型会被校验', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const systemId = addNode(svc, versionId, '道具系统', { type: 'system' });
    const itemId = addNode(svc, versionId, '道具配置');

    svc.dispatch({
      type: 'create_goal',
      name: '探索策略深度',
      content: '验证玩法是否有趣',
      scope: 'version',
      versionId,
      systemId,
      kind: 'exploration',
      itemIds: [itemId],
    });
    const goal = listGoals(svc.state)[0]!;
    expect(goal.systemId).toBe(systemId);
    expect(goal.kind).toBe('exploration');

    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'create_goal',
        name: '错误系统',
        content: '不应接受事项作为系统',
        scope: 'version',
        versionId,
        systemId: itemId,
      }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('删除目标区分达成与方向调整，推进记录保留目标快照', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const itemId = addNode(svc, versionId, '道具配置');
    svc.dispatch({
      type: 'create_goal',
      name: '完成首版道具配置',
      content: 'V1.0 预期',
      scope: 'version',
      versionId,
    });
    const goalId = listGoals(svc.state)[0]!.id;
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: itemId,
      kind: 'implementation',
      content: '完成配置',
      goalDeltas: [{ goalId, goalName: '', goalContent: '', before: null, after: 1 }],
    });
    expect(listProgressRecords(svc.state)[0]!.goalDeltas[0]!.goalName).toBe('完成首版道具配置');

    const events = svc.dispatch({
      type: 'delete_goal',
      goalId,
      reason: '目标已达成',
      removalKind: 'achieved',
    });
    expect(events.find((event) => event.type === 'goal.deleted')?.payload['removalKind']).toBe('achieved');
    expect(requireGoal(svc.state, goalId).removalKind).toBe('achieved');
    expect(requireGoal(svc.state, goalId).status).toBe('cancelled');
  });

  it('项目方向可修订，历史保留', () => {
    const svc = makeService();
    svc.dispatch({ type: 'set_project_direction', expectation: '先做出可玩的核心循环' });
    svc.dispatch({
      type: 'set_project_direction',
      expectation: '改为验证道具与战斗的策略关系',
      reason: '原型反馈',
    });
    const direction = findExpectation(svc.state, 'project', svc.state.project.id);
    expect(direction?.current).toBe('改为验证道具与战斗的策略关系');
    expect(direction?.history).toHaveLength(1);
  });

  it('系统内活跃可覆盖事项级活跃，清除后回落', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    const systemId = addNode(svc, versionId, '道具系统', { type: 'system' });
    const itemId = addNode(svc, versionId, '道具配置');
    svc.dispatch({ type: 'link_system', nodeId: itemId, systemId });

    expect(isItemActive(svc.state, itemId, systemId)).toBe(true);
    svc.dispatch({
      type: 'set_item_active_in_system',
      nodeId: itemId,
      systemId,
      active: false,
    });
    expect(isItemActive(svc.state, itemId)).toBe(true);
    expect(isItemActive(svc.state, itemId, systemId)).toBe(false);
    svc.dispatch({
      type: 'set_item_active_in_system',
      nodeId: itemId,
      systemId,
      active: null,
    });
    expect(isItemActive(svc.state, itemId, systemId)).toBe(true);
  });

  it('父目标进度按子目标自动进度加权，不再接受人工估算', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V1.0', { type: 'version' });
    svc.dispatch({
      type: 'create_goal',
      name: '父目标',
      content: '建立完整体系',
      scope: 'version',
      versionId,
    });
    const parentId = listGoals(svc.state)[0]!.id;
    svc.dispatch({
      type: 'create_goal',
      parentGoalId: parentId,
      name: '子目标A',
      content: 'A',
      scope: 'version',
      versionId,
    });
    svc.dispatch({
      type: 'create_goal',
      parentGoalId: parentId,
      name: '子目标B',
      content: 'B',
      scope: 'version',
      versionId,
    });
    const [a, b] = listGoals(svc.state).filter((goal) => goal.id !== parentId);
    const itemA = addNode(svc, versionId, 'A任务', { status: 'in_progress' });
    completeLeaf(svc, itemA);
    const itemB = addNode(svc, versionId, 'B任务', { status: 'in_progress' });
    svc.dispatch({ type: 'update_goal', goalId: a!.id, patch: { itemIds: [itemA] } });
    svc.dispatch({ type: 'update_goal', goalId: b!.id, patch: { itemIds: [itemB] } });

    // 子目标进度由挂载事项完成度决定：A 完成、B 未完成，父目标为 50%。
    expect(estimateGoalProgress(svc.state, parentId).value).toBeCloseTo(0.5, 4);
  });

  it('版本目标必须指定存在的版本', () => {
    const svc = makeService();
    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'create_goal',
        name: '错误目标',
        content: '缺少版本',
        scope: 'version',
      }),
    );
    expect(error).toBeInstanceOf(DomainError);
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('版本评估把预期、目标进度与活跃缺口放在一起，不把百分比当完成', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V0.1', { type: 'version' });
    const itemId = addNode(svc, versionId, '道具配置', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId,
      expectation: '验证战斗与道具的策略关系',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '完成首版道具配置',
      content: 'V0.1 预期',
      scope: 'version',
      versionId,
      itemIds: [itemId],
    });
    const readiness = evaluateVersion(svc.state, versionId);
    expect(readiness.expectation).toBe('验证战斗与道具的策略关系');
    // 事项仍在进行中，目标自动进度为 0；人工 progress 不再参与。
    expect(readiness.estimatedProgress).toBe(0);
    expect(readiness.progressComplete).toBe(false);

    svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    const done = evaluateVersion(svc.state, versionId);
    expect(done.progressComplete).toBe(true);
    expect(done.notes.some((note) => note.includes('仍需回归版本预期'))).toBe(true);
  });

  it('开放风险按严重度或关联可推进事项进入下一步，且每个风险只出现一次', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V0.1', { type: 'version' });
    const readyItem = addNode(svc, versionId, '待推进事项', { status: 'in_progress' });
    const blockedItem = addNode(svc, versionId, '被阻塞事项', { status: 'in_progress' });
    const blocker = addNode(svc, versionId, '未完成前置');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: blocker, dependentId: blockedItem });

    // 高严重度：即使没有关联事项也要提示；关联 ready 事项时仍只生成一条。
    const severe = addNode(svc, versionId, '第三方依赖不可用', {
      type: 'risk',
      metadata: { severity: 'high', relatedItemIds: [readyItem], mitigation: '准备降级方案' },
    });
    // 非高严重度：只有关联到 ready 事项才提示。
    const linked = addNode(svc, svc.rootId, '低风险但影响推进', {
      type: 'risk',
      metadata: { severity: 'low', relatedItemIds: [readyItem] },
    });
    // 非高严重度且只关联被阻塞事项：不提示。
    addNode(svc, versionId, '只影响阻塞项的风险', {
      type: 'risk',
      metadata: { severity: 'medium', relatedItemIds: [blockedItem] },
    });
    // 无严重度、无关联：不提示。
    addNode(svc, svc.rootId, '未分级孤立风险', { type: 'risk' });
    // 已关闭的高严重度风险：不提示。
    const closed = addNode(svc, versionId, '已关闭严重风险', {
      type: 'risk',
      metadata: { severity: 'critical' },
    });
    submitForReview(svc, closed);
    svc.dispatch({ type: 'complete_node', nodeId: closed, reason: '评估后接受：影响可控' });

    const suggestions = nextAdvances(svc.state).filter((item) => item.kind === 'risk');
    expect(suggestions).toHaveLength(2);
    expect(suggestions.map((item) => item.nodeId).sort()).toEqual([severe, linked].sort());
    expect(suggestions.find((item) => item.nodeId === severe)?.reason).toContain('high');
    expect(suggestions.find((item) => item.nodeId === severe)?.reason).toContain('准备降级方案');
    expect(suggestions.find((item) => item.nodeId === linked)?.reason).toContain('待推进事项');

    // 版本过滤只保留与该版本关联的风险：高严重度风险在版本内，关联事项也在版本内。
    const scoped = nextAdvances(svc.state, versionId).filter((item) => item.kind === 'risk');
    expect(scoped.map((item) => item.nodeId).sort()).toEqual([severe, linked].sort());
    expect(scoped.every((item) => item.versionId === versionId)).toBe(true);
  });

  it('下一步建议覆盖预期缺失、可推进事项和进度回退重估', () => {
    const svc = makeService();
    const versionId = addNode(svc, svc.state.project.rootId, 'V0.1', { type: 'version' });
    const itemId = addNode(svc, versionId, '道具配置', { status: 'in_progress' });
    svc.dispatch({
      type: 'create_goal',
      name: '完成首版道具配置',
      content: 'V0.1 预期',
      scope: 'version',
      versionId,
      itemIds: [itemId],
    });
    const goalId = listGoals(svc.state)[0]!.id;

    const first = nextAdvances(svc.state);
    expect(first.some((item) => item.kind === 'define_expectation')).toBe(true);
    expect(first.some((item) => item.kind === 'advance' && item.nodeId === itemId)).toBe(true);

    svc.dispatch({
      type: 'add_progress_record',
      nodeId: itemId,
      kind: 'implementation',
      content: '配置首版道具',
      goalDeltas: [{ goalId, goalName: '完成首版道具配置', goalContent: '', before: null, after: 0.8 }],
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: itemId,
      kind: 'implementation',
      content: '发现方案问题',
      goalDeltas: [{ goalId, goalName: '完成首版道具配置', goalContent: '', before: 0.8, after: 0.6 }],
    });

    const second = nextAdvances(svc.state);
    expect(second.some((item) => item.kind === 'reevaluate' && item.goalId === goalId)).toBe(true);
  });
});
