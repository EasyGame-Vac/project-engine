import { describe, expect, it } from 'vitest';
import {
  LIFECYCLE_STATUSES,
  RETRO_DEBT_CODES,
  RETRO_SCHEMA_VERSION,
  buildVersionRetro,
  type BuildRetroOptions,
  type RetroDebtCode,
  type VersionRetro,
} from '../src/index.js';
import { addNode, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function retro(
  state: Parameters<typeof buildVersionRetro>[0],
  target: string,
  options: Partial<BuildRetroOptions> = {},
): VersionRetro {
  return buildVersionRetro(state, target, { generatedAt: GENERATED_AT, ...options });
}

function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function goalIdOf(svc: ReturnType<typeof makeService>, name: string): string {
  const goal = Object.values(svc.state.goals).find((entry) => entry.name === name);
  if (goal === undefined) throw new Error(`目标未创建：${name}`);
  return goal.id;
}

describe('版本复盘 retro/v1', () => {
  it('同一 revision 连续构建完全一致，且不修改 state / 不产生事件 / 不改 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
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
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    const criterionId = addNode(svc, version, '检查事项', { status: 'in_progress' });
    svc.dispatch({ type: 'add_criterion', nodeId: criterionId, description: '测试通过' });
    const criterion = svc.state.items[criterionId]!.criteria[0]!.id;
    svc.dispatch({
      type: 'record_check',
      nodeId: criterionId,
      criterionId: criterion,
      command: 'pnpm test',
      exitCode: 1,
    });
    const riskId = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId,
      decision: 'accept',
      reason: '影响可控',
      reviewAt: '2026-12-20',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '确认交付',
    });

    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const first = retro(svc.state, version);
    const second = retro(svc.state, version);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
    expect(first.schemaVersion).toBe(RETRO_SCHEMA_VERSION);
    expect(first.revision).toBe(revisionBefore);
    expect(first.delivery.state).toBe('current');
  });

  it('空版本：显式空数组与空计数，未知进度保持 null，不伪造百分比', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');
    const review = retro(svc.state, version);

    expect(review.target.progress.value).toBeNull();
    expect(review.target.progress.value).not.toBe(0);
    expect(review.target.expectation).toBeNull();
    expect(review.target.expectationRevisions).toBe(0);
    expect(review.goals).toEqual([]);
    expect(review.risks).toEqual([]);
    expect(review.riskSummary).toEqual({ accepted: 0, expired: 0 });
    expect(review.checks.entries).toEqual([]);
    expect(review.checks.total).toBe(0);
    expect(review.checks.byOutcome).toEqual({ pass: 0, fail: 0, stale: 0, none: 0 });
    expect(review.items.total).toBe(0);
    expect(review.items.byStatus).toEqual(
      Object.fromEntries(LIFECYCLE_STATUSES.map((status) => [status, 0])),
    );
    expect(review.items.reopened).toEqual([]);
    expect(review.items.unknownProgress).toEqual([]);
    expect(review.items.reopenedCount).toBe(0);
    expect(review.items.unknownProgressCount).toBe(0);
    expect(review.delivery.state).toBe('missing');
    // 空版本仍有结构债务：预期未定义 + 未记录交付裁决。
    expect(review.debts.map((debt) => debt.code)).toEqual([
      'expectation_missing',
      'delivery_decision_missing',
    ]);
  });

  it('未知进度保持 null；风险单列，不计入普通事项计数', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '未测进度事项', { status: 'in_progress' });
    const risk = addNode(svc, version, '风险事项', {
      type: 'risk',
      metadata: { severity: 'high' },
    });

    const review = retro(svc.state, version);

    expect(review.target.progress.value).toBeNull();
    expect(review.items.total).toBe(1);
    expect(review.items.unknownProgress).toEqual([item]);
    expect(review.items.unknownProgressCount).toBe(1);
    expect(review.items.byStatus.in_progress).toBe(1);
    // 风险是独立分节：既不进入事项总数，也不进入状态计数。
    expect(review.risks.map((entry) => entry.id)).toEqual([risk]);
    // 没有处置时四个字段显式为 null / none，不伪造默认决策。
    expect(review.risks[0]?.disposition).toEqual({
      decision: null,
      reason: null,
      reviewAt: null,
      status: 'none',
    });
    expect(review.items.byStatus).not.toHaveProperty('risk');
    expect(
      Object.values(review.items.byStatus).reduce((sum, count) => sum + count, 0),
    ).toBe(review.items.total);
  });

  it('债务按固定 code 顺序出现，每条都有可执行的关闭提示', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '检查事项', { status: 'in_progress' });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '测试通过' });
    const criterion = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: criterion,
      command: 'pnpm test',
      exitCode: 1,
    });
    addNode(svc, version, '高风险', { type: 'risk', metadata: { severity: 'high' } });

    const review = retro(svc.state, version);
    const ranks = review.debts.map((debt) => RETRO_DEBT_CODES.indexOf(debt.code));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(review.debts.length).toBeGreaterThanOrEqual(3);
    for (const debt of review.debts) {
      expect(debt.closeHint.trim().length).toBeGreaterThan(0);
      expect(debt.message.trim().length).toBeGreaterThan(0);
      expect(debt.entityId.trim().length).toBeGreaterThan(0);
    }
    const codes = new Set<RetroDebtCode>(review.debts.map((debt) => debt.code));
    expect(codes.has('criterion_check_failed')).toBe(true);
    expect(codes.has('unmitigated_high_risk')).toBe(true);
    expect(codes.has('delivery_decision_missing')).toBe(true);
  });

  it('已取消目标保留 removalKind / removalReason，且不丢失目标条目', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'create_goal',
      name: '将被取消的目标',
      content: '内容',
      scope: 'version',
      versionId: version,
    });
    const goalId = goalIdOf(svc, '将被取消的目标');
    svc.dispatch({
      type: 'delete_goal',
      goalId,
      reason: '改向新目标',
      removalKind: 'redirected',
    });

    const review = retro(svc.state, version);
    const goal = review.goals.find((entry) => entry.id === goalId);

    expect(goal).toBeDefined();
    expect(goal?.status).toBe('cancelled');
    expect(goal?.removalKind).toBe('redirected');
    expect(goal?.removalReason).toBe('改向新目标');
    // 已取消目标排在未取消目标之后，固定排序不依赖插入顺序。
    expect(review.goals.at(-1)?.id).toBe(goalId);
  });

  it('风险分节附带最新处置：决策 / 原因 / 复核点 / 状态，摘要给出已接受与已过期计数', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'accept',
      reason: '影响可控',
      reviewAt: '2026-12-20',
    });

    const current = retro(svc.state, version, { today: '2026-12-15' });
    expect(current.risks.find((entry) => entry.id === risk)?.disposition).toEqual({
      decision: 'accept',
      reason: '影响可控',
      reviewAt: '2026-12-20',
      status: 'current',
    });
    expect(current.riskSummary).toEqual({ accepted: 1, expired: 0 });

    const expired = retro(svc.state, version, { today: '2026-12-21' });
    expect(expired.risks.find((entry) => entry.id === risk)?.disposition.status).toBe(
      'expired',
    );
    expect(expired.riskSummary).toEqual({ accepted: 1, expired: 1 });
  });

  it('过期判断只按注入日期：复核点当天仍有效，次日才过期', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '中风险', {
      type: 'risk',
      metadata: { severity: 'medium' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'watch',
      reason: '到期复核',
      reviewAt: '2026-12-15',
    });

    // generatedAt 是 2026-12-01；不注入 today 时按生成日期判断，仍为有效。
    expect(retro(svc.state, version).riskSummary.expired).toBe(0);
    expect(retro(svc.state, version, { today: '2026-12-15' }).riskSummary.expired).toBe(0);
    const nextDay = retro(svc.state, version, { today: '2026-12-16' });
    expect(nextDay.riskSummary.expired).toBe(1);
    expect(
      nextDay.debts.find((debt) => debt.code === 'risk_disposition_expired')?.entityId,
    ).toBe(risk);
  });

  it('已接受风险关闭后仍保留处置历史可见，但不再产生过期债务', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '已接受风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'accept',
      reason: '版本结束后接受',
      reviewAt: '2026-12-10',
    });
    submitForReview(svc, risk);
    svc.dispatch({ type: 'complete_node', nodeId: risk, reason: '结论：影响可接受' });

    const review = retro(svc.state, version, { today: '2026-12-15' });
    const entry = review.risks.find((candidate) => candidate.id === risk);
    expect(entry?.open).toBe(false);
    expect(entry?.disposition).toEqual({
      decision: 'accept',
      reason: '版本结束后接受',
      reviewAt: '2026-12-10',
      status: 'expired',
    });
    expect(review.riskSummary).toEqual({ accepted: 1, expired: 1 });
    // 债务只列需要行动的开放风险事实：已关闭风险不再报过期。
    expect(review.debts.some((debt) => debt.code === 'risk_disposition_expired')).toBe(
      false,
    );
  });

  it('风险债务按固定 code 顺序出现，过期与无复核点都给可执行关闭提示', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const expired = addNode(svc, version, '过期风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: expired,
      decision: 'watch',
      reason: '到期复核',
      reviewAt: '2026-12-01',
    });
    const accepted = addNode(svc, version, '接受风险', {
      type: 'risk',
      metadata: { severity: 'low' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: accepted,
      decision: 'accept',
      reason: '暂不处理',
    });

    const review = retro(svc.state, version, { today: '2026-12-15' });
    const ranks = review.debts.map((debt) => RETRO_DEBT_CODES.indexOf(debt.code));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

    const expiredDebt = review.debts.find(
      (debt) => debt.code === 'risk_disposition_expired',
    );
    expect(expiredDebt?.entityId).toBe(expired);
    expect(expiredDebt?.closeHint).toContain('risk dispose');

    const acceptedDebt = review.debts.find(
      (debt) => debt.code === 'risk_accepted_without_review',
    );
    expect(acceptedDebt?.entityId).toBe(accepted);
    expect(acceptedDebt?.closeHint).toContain('--review-at');
  });
});
