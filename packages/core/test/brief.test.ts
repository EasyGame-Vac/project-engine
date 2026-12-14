import { describe, expect, it } from 'vitest';
import {
  BRIEF_SCHEMA_VERSION,
  DomainError,
  buildBrief,
  buildVersionBrief,
  buildWorkBrief,
  listGoals,
  type VersionBrief,
  type WorkBrief,
} from '../src/index.js';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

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

function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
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
