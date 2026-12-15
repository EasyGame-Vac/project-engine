import { describe, expect, it } from 'vitest';
import {
  DELIVERY_RULE_CODES,
  DELIVERY_SCHEMA_VERSION,
  DomainError,
  buildDeliveryReview,
  type DeliveryReview,
  type ProjectState,
} from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function delivery(
  state: ProjectState,
  target: string,
  versionQa?: Parameters<typeof buildDeliveryReview>[2]['versionQa'],
): DeliveryReview {
  return buildDeliveryReview(state, target, {
    generatedAt: GENERATED_AT,
    ...(versionQa === undefined ? {} : { versionQa }),
  });
}

function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function addCriterion(
  svc: ReturnType<typeof makeService>,
  itemId: string,
  description = '测试通过',
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required: true });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

function goalIdOf(svc: ReturnType<typeof makeService>, name: string): string {
  const goal = Object.values(svc.state.goals).find((entry) => entry.name === name);
  if (goal === undefined) throw new Error(`目标未创建：${name}`);
  return goal.id;
}

describe('交付审查 delivery/v1', () => {
  it('协议版本固定，输出 ready / blocking / warning / completion.reasons', () => {
    expect(DELIVERY_SCHEMA_VERSION).toBe('delivery/v1');
    expect(DELIVERY_RULE_CODES).toEqual([
      'unfinished_items',
      'unfinished_goals',
      'proposal_pending',
      'proposal_approved',
      'version_status',
    ]);

    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const review = delivery(svc.state, version);

    expect(review.schemaVersion).toBe(DELIVERY_SCHEMA_VERSION);
    expect(review.projectId).toBe(svc.state.project.id);
    expect(review.revision).toBe(svc.state.project.revision);
    expect(review.generatedAt).toBe(GENERATED_AT);
    expect(typeof review.ready).toBe('boolean');
    expect(Array.isArray(review.blocking)).toBe(true);
    expect(Array.isArray(review.warning)).toBe(true);
    expect(review.counts).toEqual({
      blocking: review.blocking.length,
      warning: review.warning.length,
      total: review.blocking.length + review.warning.length,
    });
    expect(review.completion.reasons).toEqual(
      review.blocking.map((entry) => entry.message),
    );
  });

  it('版本按 id / 唯一名称解析；不存在、已删除与重名都 fail fast', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    expect(delivery(svc.state, version).target.id).toBe(version);
    expect(delivery(svc.state, 'V0.1').target.id).toBe(version);

    const missing = catchDomainError(() => delivery(svc.state, '不存在的版本'));
    expect(missing).toBeInstanceOf(DomainError);
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addVersion(svc, '重名版本');
    addVersion(svc, '重名版本');
    const duplicate = catchDomainError(() => delivery(svc.state, '重名版本'));
    expect(duplicate.code).toBe('DUPLICATE');

    const deleted = addVersion(svc, '待删除版本');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    expect(catchDomainError(() => delivery(svc.state, deleted)).code).toBe('NODE_NOT_FOUND');
  });

  it('同一 revision 连续构建完全一致，且不修改 state / 不产生事件 / 不改 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });

    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const first = delivery(svc.state, version);
    const second = delivery(svc.state, version);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
  });

  it('空版本：未知进度保持 null（不是 0），空事实显式给出', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');
    const review = delivery(svc.state, version);

    expect(review.target.progress).toBeNull();
    expect(review.target.progress).not.toBe(0);
    expect(review.target.expectation).toBeNull();
    // 预期缺失由任务台发现带入；没有目标 / 事项也显式进入交付规则。
    expect(review.blocking.map((entry) => entry.code)).toContain('expectation_missing');
    expect(review.blocking.map((entry) => entry.code)).toContain('unfinished_goals');
    expect(review.ready).toBe(false);
  });

  it('预期缺失：ready=false，expectation_missing 是首条 blocking', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const review = delivery(svc.state, version);

    expect(review.ready).toBe(false);
    expect(review.blocking[0]?.code).toBe('expectation_missing');
    expect(review.blocking[0]?.source).toBe('mission');
    expect(review.blocking[0]?.entityId).toBe(version);
    expect(review.completion.reasons[0]).toContain('未定义预期');
  });

  it('事项全完成但版本目标未完成：ready=false，unfinished_goals 指向目标', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '唯一事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    const goalId = goalIdOf(svc, '版本目标');
    completeLeaf(svc, item);

    const review = delivery(svc.state, version);
    expect(review.ready).toBe(false);
    expect(review.blocking.some((entry) => entry.code === 'unfinished_items')).toBe(false);
    const goalEntry = review.blocking.find(
      (entry) => entry.code === 'unfinished_goals' && entry.entityId === goalId,
    );
    expect(goalEntry).toBeDefined();
    expect(goalEntry?.message).toContain('版本目标');
    expect(goalEntry?.closeHint).toContain('goal update');
  });

  it('必要检查失败：ready=false，criterion_check_failed 排在交付规则之前', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '被检查事项', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item);
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });

    const review = delivery(svc.state, version);
    expect(review.ready).toBe(false);
    expect(review.blocking[0]?.code).toBe('criterion_check_failed');
    expect(review.blocking[0]?.closeHint).toContain('pnpm test');
    expect(review.blocking.map((entry) => entry.code)).toContain('unfinished_items');
  });

  it('固定排序：任务台发现保持原顺序，交付级规则按固定顺序追加', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    addNode(svc, version, '未完成事项', { status: 'in_progress' });
    addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });

    const review = delivery(svc.state, version, [
      {
        id: 'qa-open',
        versionId: version,
        question: '待定问题',
        answer: '讨论中',
        confirmed: false,
      },
    ]);

    expect(review.blocking.map((entry) => entry.code)).toEqual([
      'expectation_missing',
      'unmitigated_high_risk',
      'unfinished_items',
      'unfinished_goals',
      'version_status',
    ]);
    expect(review.warning.map((entry) => entry.code)).toEqual([
      'active_item_without_goal',
      'unknown_progress',
      'unconfirmed_qa',
    ]);
    expect(review.warning.every((entry) => entry.source === 'mission')).toBe(true);
  });

  it('版本范围内待批 / 已批准未应用提案进入审查，范围外提案不进入', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const inItem = addNode(svc, version, '版本内事项', { status: 'in_progress' });
    const outItem = addNode(svc, svc.state.project.rootId, '版本外事项', {
      status: 'in_progress',
    });

    svc.dispatch({
      type: 'record_proposal',
      proposalId: 'proposal-out',
      planId: 'plan-out',
      baselineRevision: svc.state.project.revision,
      reason: '版本外变更',
      commands: [{ type: 'change_status', nodeId: outItem, to: 'review' }],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 1, removed: 0 },
    });
    svc.dispatch({
      type: 'record_proposal',
      proposalId: 'proposal-in',
      planId: 'plan-in',
      baselineRevision: svc.state.project.revision,
      reason: '版本内变更',
      commands: [{ type: 'change_status', nodeId: inItem, to: 'review' }],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 1, removed: 0 },
    });

    const pending = delivery(svc.state, version);
    expect(
      pending.warning.filter((entry) => entry.code === 'proposal_pending').map((entry) => entry.entityId),
    ).toEqual(['proposal-in']);
    expect(pending.warning.some((entry) => entry.entityId === 'proposal-out')).toBe(false);

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal-in',
      decision: 'approve',
    });
    const approved = delivery(svc.state, version);
    const approvedEntry = approved.blocking.find(
      (entry) => entry.code === 'proposal_approved',
    );
    expect(approvedEntry?.entityId).toBe('proposal-in');
    expect(approvedEntry?.closeHint).toContain('plan apply');
  });

  it('版本状态：未开始为 blocking，进行中保持安静，暂停为 warning', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    expect(
      delivery(svc.state, version).blocking.some((entry) => entry.code === 'version_status'),
    ).toBe(true);

    svc.dispatch({ type: 'change_status', nodeId: version, to: 'in_progress' });
    expect(
      delivery(svc.state, version).blocking.some((entry) => entry.code === 'version_status'),
    ).toBe(false);

    svc.dispatch({ type: 'change_status', nodeId: version, to: 'paused' });
    const paused = delivery(svc.state, version);
    expect(paused.warning.some((entry) => entry.code === 'version_status')).toBe(true);
    expect(paused.blocking.some((entry) => entry.code === 'version_status')).toBe(false);
  });
});
