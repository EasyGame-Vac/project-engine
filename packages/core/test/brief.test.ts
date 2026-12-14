import { describe, expect, it } from 'vitest';
import {
  BRIEF_SCHEMA_VERSION,
  DomainError,
  buildWorkBrief,
  type WorkBrief,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function brief(state: Parameters<typeof buildWorkBrief>[0], target: string): WorkBrief {
  return buildWorkBrief(state, target, { generatedAt: GENERATED_AT });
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
