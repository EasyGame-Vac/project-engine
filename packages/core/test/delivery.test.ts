import { describe, expect, it } from 'vitest';
import {
  DELIVERY_RULE_CODES,
  DELIVERY_SCHEMA_VERSION,
  DomainError,
  assertDeliveryShipCurrent,
  buildDeliveryJudgment,
  buildDeliveryReview,
  deliveryFindingKey,
  deliveryShipStatus,
  latestDeliveryDecision,
  projectDeliveryDecisions,
  projectFindings,
  type DeliveryReview,
  type DomainEvent,
  type ProjectState,
} from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService, submitForReview } from './helpers.js';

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

function deliveryAt(
  state: ProjectState,
  target: string,
  today: string,
): DeliveryReview {
  return buildDeliveryReview(state, target, { generatedAt: GENERATED_AT, today });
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

function addGoal(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  name: string,
  itemIds: string[] = [],
): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
    itemIds,
  })[0]!.nodeId!;
}

function setDeliveryText(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  delivery: string,
): void {
  svc.dispatch({ type: 'update_node', nodeId: versionId, patch: { goal: delivery } });
}

function recordAlignment(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  clauses: Array<{ key: string; text: string; goalIds: string[] }>,
): void {
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses,
    reason: '记录映射',
  });
}

function recordExperience(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  scenarioKey: string,
  outcome: 'pass' | 'fail' | 'unknown',
): void {
  svc.dispatch({
    type: 'record_experience',
    versionId,
    scenarioKey,
    title: `场景 ${scenarioKey}`,
    expectation: '预期结果',
    description: '实际走查说明',
    outcome,
    reason: '交付审查测试观察',
  });
}

function recordRequirement(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  kind: 'problem' | 'boundary' | 'assumption' | 'evidence' | 'alternative',
  text: string,
): string {
  return svc.dispatch({
    type: 'record_requirement',
    versionId,
    kind,
    text,
    ...(kind === 'assumption' ? { falsify: `如果「${text}」不成立则推翻` } : {}),
  })[0]!.payload['requirementId'] as string;
}

describe('交付审查 delivery/v1', () => {
  it('协议版本固定，输出 ready / blocking / warning / completion.reasons', () => {
    expect(DELIVERY_SCHEMA_VERSION).toBe('delivery/v1');
    expect(DELIVERY_RULE_CODES).toEqual([
      'unfinished_items',
      'unfinished_goals',
      'proposal_pending',
      'proposal_approved',
      'risk_disposed',
      'completed_item_no_independent_approval',
      'completed_item_change_after_review',
      'completed_item_open_finding',
      'completed_item_refuted_challenge',
      'completed_item_verification_refuted',
      'completed_item_verification_self_only',
      'completed_item_verification_stale',
      'experience_missing',
      'experience_failed',
      'experience_unknown',
      'promise_clause_unproven',
      'requirement_missing',
      'requirement_assumption_open',
      'completion_policy_unmet',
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

  it('有效处置进入 warning：逐条列出决策、原因与复核点', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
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

    const review = deliveryAt(svc.state, version, '2026-12-15');
    const entry = review.warning.find((candidate) => candidate.code === 'risk_disposed');
    expect(entry).toMatchObject({
      code: 'risk_disposed',
      severity: 'warning',
      source: 'delivery',
      entityId: risk,
    });
    expect(entry?.message).toContain('接受');
    expect(entry?.message).toContain('影响可控');
    expect(entry?.message).toContain('复核点 2026-12-20');
    // 已接受的风险不再以「未缓解」出现在 blocking。
    expect(review.blocking.some((candidate) => candidate.entityId === risk)).toBe(false);
    expect(deliveryAt(svc.state, version, '2026-12-15')).toEqual(review);
  });

  it('过期处置进入 blocking，同一风险不再列为已处置', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const valid = addNode(svc, version, '有效处置风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    const expired = addNode(svc, version, '过期处置风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: valid,
      decision: 'accept',
      reason: '仍有效',
      reviewAt: '2026-12-20',
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: expired,
      decision: 'accept',
      reason: '旧结论',
      reviewAt: '2026-12-01',
    });

    const review = deliveryAt(svc.state, version, '2026-12-15');
    expect(
      review.blocking.some(
        (entry) => entry.code === 'risk_disposition_expired' && entry.entityId === expired,
      ),
    ).toBe(true);
    expect(
      review.warning.some((entry) => entry.code === 'risk_disposed' && entry.entityId === expired),
    ).toBe(false);
    expect(
      review.warning.some((entry) => entry.code === 'risk_disposed' && entry.entityId === valid),
    ).toBe(true);
  });

  it('审查不阻止任何命令：带着已处置 / 过期风险仍可记录交付裁决', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'accept',
      reason: '旧结论',
      reviewAt: '2026-12-01',
    });
    const before = svc.revision;

    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '已知风险，仍然交付',
    });
    expect(svc.revision).toBe(before + 1);
    expect(deliveryAt(svc.state, version, '2026-12-15').decision?.decision).toBe('ship');
  });

  it('已完成事项：无独立 approve 审查 / 审查后改动只进 warning，不改变 blocking 与交付裁决', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    // 已完成且没有审查：提醒，但不是 blocking。
    const noReview = addNode(svc, version, '无审查完成', { status: 'in_progress' });
    completeLeaf(svc, noReview);
    const baseline = delivery(svc.state, version);
    expect(
      baseline.warning.some(
        (entry) =>
          entry.code === 'completed_item_no_independent_approval' &&
          entry.entityId === noReview,
      ),
    ).toBe(true);
    expect(baseline.blocking.some((entry) => entry.entityId === noReview)).toBe(false);

    // 自审 approve 仍是提醒。
    const selfItem = addNode(svc, version, '自审完成', { status: 'in_progress' });
    submitForReview(svc, selfItem);
    svc.dispatch({
      type: 'record_review',
      itemId: selfItem,
      verdict: 'approve',
      reason: '自审通过',
    });
    svc.dispatch({ type: 'complete_node', nodeId: selfItem });
    const selfReviewed = delivery(svc.state, version);
    expect(
      selfReviewed.warning.some(
        (entry) =>
          entry.code === 'completed_item_no_independent_approval' &&
          entry.entityId === selfItem,
      ),
    ).toBe(true);
    expect(selfReviewed.blocking.some((entry) => entry.entityId === selfItem)).toBe(false);

    // 独立 approve 后完成：不再提醒独立性。
    const independent = addNode(svc, version, '独立审查完成', { status: 'in_progress' });
    submitForReview(svc, independent);
    svc.withActor({ id: 'reviewer', type: 'user' });
    svc.dispatch({
      type: 'record_review',
      itemId: independent,
      verdict: 'approve',
      reason: '独立审查通过',
    });
    svc.dispatch({ type: 'complete_node', nodeId: independent });
    const clean = delivery(svc.state, version);
    expect(
      clean.warning.some(
        (entry) =>
          entry.code === 'completed_item_no_independent_approval' &&
          entry.entityId === independent,
      ),
    ).toBe(false);

    // 审查之后又有改动：只追加提醒，blocking 与 ready 不变。
    svc.dispatch({
      type: 'record_change',
      itemId: independent,
      commit: 'b'.repeat(40),
      summary: '审查后改动',
      files: [{ path: 'src/b.ts', additions: 1, deletions: 1 }],
    });
    const changed = delivery(svc.state, version);
    expect(
      changed.warning.some(
        (entry) =>
          entry.code === 'completed_item_change_after_review' &&
          entry.entityId === independent,
      ),
    ).toBe(true);
    expect(changed.blocking.map((entry) => entry.code)).toEqual(
      clean.blocking.map((entry) => entry.code),
    );
    expect(changed.ready).toBe(clean.ready);

    // 提醒不替代交付裁决：仍可记录 ship。
    const revision = svc.revision;
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '已知提醒，仍然交付',
    });
    expect(svc.revision).toBe(revision + 1);
  });

  it('已完成事项的未处置 fail / blocked / counterexample 发现只进 warning，处置后消失', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    const item = addNode(svc, version, '有反例完成', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item, '反例条件');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/counterexample.md',
      criterionIds: [criterionId],
    });
    submitForReview(svc, item);
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '存在反例',
      findings: [
        {
          criterionId,
          status: 'fail',
          kind: 'counterexample',
          note: '存在未覆盖反例',
        },
      ],
    });
    svc.dispatch({ type: 'complete_node', nodeId: item });

    const finding = projectFindings(svc.state).find((entry) => entry.itemId === item)!;
    const before = delivery(svc.state, version);
    const entry = before.warning.find(
      (candidate) =>
        candidate.code === 'completed_item_open_finding' && candidate.entityId === item,
    );
    expect(entry).toBeDefined();
    expect(entry?.severity).toBe('warning');
    expect(entry?.message).toContain('1 条');
    expect(entry?.message).toContain(finding.findingId);
    // 只提醒，不进入 blocking，也不改变 ship 裁决。
    expect(before.blocking.some((candidate) => candidate.entityId === item)).toBe(false);
    const revision = svc.revision;
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '已知反例，仍然交付',
    });
    expect(svc.revision).toBe(revision + 1);

    svc.dispatch({
      type: 'resolve_finding',
      findingId: finding.findingId,
      resolution: 'accepted',
      reason: '接受该反例',
    });
    const after = delivery(svc.state, version);
    expect(
      after.warning.some(
        (candidate) =>
          candidate.code === 'completed_item_open_finding' && candidate.entityId === item,
      ),
    ).toBe(false);
    expect(after.blocking.map((candidate) => candidate.code)).toEqual(
      before.blocking.map((candidate) => candidate.code),
    );
  });

  it('已完成事项的未解决 refuted 挑战合并为一条 warning，survived 后消失且裁决不变', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    const item = addNode(svc, version, '有反证完成', { status: 'in_progress' });
    const criterionA = addCriterion(svc, item, '条件 A');
    const criterionB = addCriterion(svc, item, '条件 B');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/refuted-evidence.md',
      criterionIds: [criterionA, criterionB],
    });
    completeLeaf(svc, item);
    const baseline = delivery(svc.state, version);
    const baselineJudgment = buildDeliveryJudgment(svc.state, version, {
      generatedAt: GENERATED_AT,
    });

    svc.dispatch({
      type: 'record_challenge',
      itemId: item,
      criterionId: criterionA,
      method: 'counterexample',
      outcome: 'refuted',
      attempt: '条件 A 存在反例',
      reason: '复现反例',
    });
    const one = delivery(svc.state, version);
    const entry = one.warning.find(
      (candidate) =>
        candidate.code === 'completed_item_refuted_challenge' && candidate.entityId === item,
    );
    expect(entry).toBeDefined();
    expect(entry).toMatchObject({
      code: 'completed_item_refuted_challenge',
      severity: 'warning',
      source: 'delivery',
      entityId: item,
    });
    expect(entry?.message).toContain('1 条');
    expect(entry?.message).toContain(criterionA);

    // 同一事项第二条条件也 refuted：仍是同一条合并 warning，计数为 2。
    svc.dispatch({
      type: 'record_challenge',
      itemId: item,
      criterionId: criterionB,
      method: 'test',
      outcome: 'refuted',
      attempt: '条件 B 测试失败',
      reason: '测试反例',
    });
    const two = delivery(svc.state, version);
    const merged = two.warning.filter(
      (candidate) =>
        candidate.code === 'completed_item_refuted_challenge' && candidate.entityId === item,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.message).toContain('2 条');

    // 只提醒：blocking / ready / completion 与 baseline 一致，ship 裁决仍可记录。
    expect(two.blocking).toEqual(baseline.blocking);
    expect(two.ready).toBe(baseline.ready);
    expect(two.completion).toEqual(baseline.completion);
    expect(
      buildDeliveryJudgment(svc.state, version, { generatedAt: GENERATED_AT }).allowed,
    ).toEqual(baselineJudgment.allowed);
    const revision = svc.revision;
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '已知反证未解决，仍然交付',
    });
    expect(svc.revision).toBe(revision + 1);
    expect(delivery(svc.state, version).decision?.decision).toBe('ship');

    // 第一条条件记录 survived：仍未解决的是条件 B，warning 保留且计数降到 1。
    svc.dispatch({
      type: 'record_challenge',
      itemId: item,
      criterionId: criterionA,
      method: 'test',
      outcome: 'survived',
      attempt: '补跑用例未复现',
      reason: '反证被幸存取代',
    });
    const oneLeft = delivery(svc.state, version);
    const remaining = oneLeft.warning.find(
      (candidate) =>
        candidate.code === 'completed_item_refuted_challenge' && candidate.entityId === item,
    );
    expect(remaining?.message).toContain('1 条');
    expect(remaining?.message).toContain(criterionB);
    expect(remaining?.message).not.toContain(criterionA);

    // 第二条条件也 survived：warning 消失，blocking / ready 不变。
    svc.dispatch({
      type: 'record_challenge',
      itemId: item,
      criterionId: criterionB,
      method: 'test',
      outcome: 'survived',
      attempt: '补跑测试通过',
      reason: '反证已解决',
    });
    const cleared = delivery(svc.state, version);
    expect(
      cleared.warning.some(
        (candidate) =>
          candidate.code === 'completed_item_refuted_challenge' && candidate.entityId === item,
      ),
    ).toBe(false);
    expect(cleared.blocking.map((candidate) => candidate.code)).toEqual(
      baseline.blocking.map((candidate) => candidate.code),
    );
    expect(cleared.ready).toBe(baseline.ready);
  });

  it('已完成事项的验证反驳 / 自证 / 过期汇总为固定 warning，不改变交付裁决', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    const item = addNode(svc, version, '验证提醒完成', { status: 'in_progress' });
    const criterionA = addCriterion(svc, item, '条件 A');
    const criterionB = addCriterion(svc, item, '条件 B');
    const criterionC = addCriterion(svc, item, '条件 C');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/verification.md',
      criterionIds: [criterionA, criterionB, criterionC],
    });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 1 });
    submitForReview(svc, item);

    const verify = (criterionId: string, outcome: 'refuted' | 'survived'): void => {
      svc.dispatch({
        type: 'record_verification',
        itemId: item,
        criterionId,
        method: 'test',
        outcome,
        attempt: `尝试 ${outcome}`,
        reason: `结论 ${outcome}`,
      });
    };

    verify(criterionA, 'refuted');
    verify(criterionB, 'survived');
    verify(criterionC, 'survived');
    // C 的尝试之后又出现新的主张事件：尝试过期。
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/verification-later.md',
      criterionIds: [criterionC],
    });

    svc.dispatch({ type: 'complete_node', nodeId: item });
    expect(svc.state.items[item]!.status).toBe('completed');

    const review = delivery(svc.state, version);
    const entryOf = (code: string) =>
      review.warning.find(
        (candidate) => candidate.code === code && candidate.entityId === item,
      );
    expect(entryOf('completed_item_verification_refuted')).toMatchObject({
      severity: 'warning',
      source: 'delivery',
      entityId: item,
    });
    expect(entryOf('completed_item_verification_refuted')?.message).toContain(criterionA);
    expect(entryOf('completed_item_verification_self_only')?.message).toContain(criterionB);
    expect(entryOf('completed_item_verification_stale')?.message).toContain(criterionC);

    // 每个 code 同一事项只有一条。
    for (const code of [
      'completed_item_verification_refuted',
      'completed_item_verification_self_only',
      'completed_item_verification_stale',
    ]) {
      expect(
        review.warning.filter(
          (candidate) => candidate.code === code && candidate.entityId === item,
        ),
      ).toHaveLength(1);
    }

    // 只提醒：去掉验证事件后 blocking / ready / completion 完全一致。
    const withoutVerification: ProjectState = {
      ...svc.state,
      events: svc.state.events.filter((event) => event.type !== 'verification.recorded'),
    };
    const baseline = delivery(withoutVerification, version);
    expect(review.blocking).toEqual(baseline.blocking);
    expect(review.ready).toBe(baseline.ready);
    expect(review.completion).toEqual(baseline.completion);
    expect(review.warning).toHaveLength(baseline.warning.length + 3);

    // ship 仍可记录：warning 不进入交付裁决门禁。
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '已知验证提醒，仍然交付',
    });
    expect(delivery(svc.state, version).decision?.decision).toBe('ship');
  });

  it('体验提醒：版本处于 review 且无观察时给 experience_missing，其它状态不提示', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    expect(
      delivery(svc.state, version).warning.some((entry) => entry.code === 'experience_missing'),
    ).toBe(false);

    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    const review = delivery(svc.state, version);
    const entry = review.warning.find((candidate) => candidate.code === 'experience_missing');
    expect(entry).toMatchObject({
      code: 'experience_missing',
      severity: 'warning',
      source: 'delivery',
      entityId: version,
    });
    expect(entry?.closeHint).toContain('experience');
    expect(review.blocking.some((candidate) => candidate.code === 'experience_missing')).toBe(
      false,
    );
  });

  it('体验提醒：最新观察 fail / unknown 分别提示，全部 pass 不提示，blocking 与 ready 不变', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    const baseline = delivery(svc.state, version);
    const experienceCodes = (review: DeliveryReview): string[] =>
      review.warning
        .map((entry) => entry.code)
        .filter((code) => code.startsWith('experience_'));

    recordExperience(svc, version, 'login', 'pass');
    const passed = delivery(svc.state, version);
    expect(experienceCodes(passed)).toEqual([]);

    recordExperience(svc, version, 'login', 'fail');
    const failed = delivery(svc.state, version);
    expect(experienceCodes(failed)).toEqual(['experience_failed']);
    expect(failed.blocking.map((entry) => entry.code)).toEqual(
      baseline.blocking.map((entry) => entry.code),
    );
    expect(failed.ready).toBe(baseline.ready);

    recordExperience(svc, version, 'signup', 'unknown');
    const mixed = delivery(svc.state, version);
    expect(experienceCodes(mixed)).toEqual(['experience_failed', 'experience_unknown']);

    recordExperience(svc, version, 'login', 'pass');
    recordExperience(svc, version, 'signup', 'pass');
    expect(experienceCodes(delivery(svc.state, version))).toEqual([]);
  });

  it('体验提醒固定排在既有交付级规则之后', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '已完成事项', { status: 'in_progress' });
    completeLeaf(svc, item);
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });

    const codes = delivery(svc.state, version).warning.map((entry) => entry.code);
    expect(codes).toContain('completed_item_no_independent_approval');
    expect(codes).toContain('experience_missing');
    expect(codes.indexOf('experience_missing')).toBeGreaterThan(
      codes.indexOf('completed_item_no_independent_approval'),
    );
  });

  it('承诺未证明：无对账时回退 delivery 子句；没有目标时不产生条目', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '未完成事项', { status: 'in_progress' });
    addGoal(svc, version, '版本目标', [item]);

    const review = delivery(svc.state, version);
    const entries = review.warning.filter((entry) => entry.code === 'promise_clause_unproven');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      severity: 'warning',
      source: 'delivery',
      entityId: version,
    });
    expect(entries[0]?.message).toContain('1 条');
    expect(entries[0]?.message).toContain('delivery');
    expect(entries[0]?.closeHint).toContain('rdhub proof V0.1');

    // 没有目标时回退子句未被覆盖：交给既有覆盖规则，不在这里重复。
    const emptyVersion = addVersion(svc, 'V0.2');
    expect(
      delivery(svc.state, emptyVersion).warning.some(
        (entry) => entry.code === 'promise_clause_unproven',
      ),
    ).toBe(false);
  });

  it('承诺未证明：已覆盖但有 gap 的子句合并为一条 warning，未覆盖子句不重复', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    setDeliveryText(svc, version, '交付两条能力');
    const itemA = addNode(svc, version, '事项 A', { status: 'in_progress' });
    const itemB = addNode(svc, version, '事项 B', { status: 'in_progress' });
    const goalA = addGoal(svc, version, '目标 A', [itemA]);
    const goalB = addGoal(svc, version, '目标 B', [itemB]);
    recordAlignment(svc, version, [
      { key: 'c-a', text: '能力 A', goalIds: [goalA] },
      { key: 'c-b', text: '能力 B', goalIds: [goalB] },
    ]);

    const review = delivery(svc.state, version);
    const entries = review.warning.filter((entry) => entry.code === 'promise_clause_unproven');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.message).toContain('2 条');
    expect(entries[0]?.message).toContain('c-a');
    expect(entries[0]?.message).toContain('c-b');
    expect(entries[0]?.closeHint).toContain('rdhub proof V0.1');
    expect(
      review.warning.filter((entry) => entry.code === 'promise_clause_uncovered'),
    ).toHaveLength(0);
  });

  it('承诺未证明：全部子句 supported 时条目消失', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    setDeliveryText(svc, version, '交付已完成能力');
    const item = addNode(svc, version, '已完成事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '审查通过',
    });
    completeLeaf(svc, item);
    const goal = addGoal(svc, version, '已完成目标', [item]);
    recordAlignment(svc, version, [
      { key: 'c-done', text: '已完成能力', goalIds: [goal] },
    ]);

    const review = delivery(svc.state, version);
    expect(
      review.warning.some((entry) => entry.code === 'promise_clause_unproven'),
    ).toBe(false);
  });

  it('承诺未证明只是 warning：ready / blocking / ship 门禁与 judge delivery 不变', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    setDeliveryText(svc, version, '交付未完成能力');
    const item = addNode(svc, version, '未完成事项', { status: 'in_progress' });
    const goal = addGoal(svc, version, '未完成目标', [item]);
    recordAlignment(svc, version, [
      { key: 'c-gap', text: '未完成能力', goalIds: [goal] },
    ]);

    const review = delivery(svc.state, version);
    expect(
      review.warning.some((entry) => entry.code === 'promise_clause_unproven'),
    ).toBe(true);
    expect(
      review.blocking.some((entry) => entry.code === 'promise_clause_unproven'),
    ).toBe(false);
    expect(review.ready).toBe(review.blocking.length === 0);

    // judge delivery 直接复用 delivery/v1，自动继承同一条 warning。
    const judgment = buildDeliveryJudgment(svc.state, version, {
      generatedAt: GENERATED_AT,
    });
    expect(
      judgment.delivery.warning.some((entry) => entry.code === 'promise_clause_unproven'),
    ).toBe(true);

    const revision = svc.revision;
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '已知承诺未证明，仍然交付',
    });
    expect(svc.revision).toBe(revision + 1);
    expect(delivery(svc.state, version).decision?.decision).toBe('ship');
  });

  it('record_delivery 快照包含体验提醒', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    const review = delivery(svc.state, version);
    expect(review.warning.map((entry) => entry.code)).toContain('experience_missing');

    const [event] = svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '已知体验提醒仍然交付',
    });
    const payload = event!.payload;
    expect(payload['warning']).toBe(review.counts.warning);
    expect(payload['findingKeys']).toEqual(
      [...review.blocking, ...review.warning].map(deliveryFindingKey),
    );
    expect(payload['findingKeys'] as string[]).toContain(`experience_missing:${version}`);
  });

  it('需求论证提醒：review 时缺 problem / 有 assumption 才提示，且不改变 blocking / ready / 裁决', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    // 非 review：没有论证也不提示。
    expect(
      delivery(svc.state, version).warning.some((entry) =>
        entry.code.startsWith('requirement_'),
      ),
    ).toBe(false);

    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    const baseline = delivery(svc.state, version);
    const baselineJudgment = buildDeliveryJudgment(svc.state, version, {
      generatedAt: GENERATED_AT,
    });
    const missing = baseline.warning.find((entry) => entry.code === 'requirement_missing');
    expect(missing).toMatchObject({
      code: 'requirement_missing',
      severity: 'warning',
      source: 'delivery',
      entityId: version,
    });
    expect(missing?.closeHint).toContain('rdhub requirement');
    expect(
      baseline.warning.some((entry) => entry.code === 'requirement_assumption_open'),
    ).toBe(false);

    recordRequirement(svc, version, 'problem', '玩家不知道怎么开始');
    const withProblem = delivery(svc.state, version);
    expect(
      withProblem.warning.some((entry) => entry.code === 'requirement_missing'),
    ).toBe(false);

    recordRequirement(svc, version, 'assumption', '玩家会读提示');
    recordRequirement(svc, version, 'assumption', '网络始终可用');
    const withAssumptions = delivery(svc.state, version);
    const assumption = withAssumptions.warning.find(
      (entry) => entry.code === 'requirement_assumption_open',
    );
    expect(assumption).toMatchObject({
      severity: 'warning',
      source: 'delivery',
      entityId: version,
    });
    expect(assumption?.message).toContain('2 条');

    // 提醒不是门禁：blocking / ready / completion 与基线完全一致，ship / hold 允许性不变。
    expect(withAssumptions.blocking).toEqual(baseline.blocking);
    expect(withAssumptions.ready).toBe(baseline.ready);
    expect(withAssumptions.completion).toEqual(baseline.completion);
    const afterJudgment = buildDeliveryJudgment(svc.state, version, {
      generatedAt: GENERATED_AT,
    });
    expect(afterJudgment.allowed).toEqual(baselineJudgment.allowed);

    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '已知假设风险仍然交付',
    });
    expect(delivery(svc.state, version).decision?.decision).toBe('ship');
    expect(assertDeliveryShipCurrent(svc.state, version).decision).toBe('ship');
  });
});

describe('交付裁决 record_delivery', () => {
  it('只追加一条 delivery.recorded 事件，revision +1', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const revisionBefore = svc.revision;

    const events = svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '  已人工审查，同意交付  ',
    });

    expect(svc.revision).toBe(revisionBefore + 1);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('delivery.recorded');
    expect(events[0]?.nodeId).toBe(version);
    expect(events[0]?.reason).toBe('已人工审查，同意交付');
    expect(events[0]?.payload).toMatchObject({
      versionId: version,
      decision: 'ship',
      reason: '已人工审查，同意交付',
      reviewedRevision: revisionBefore,
    });
    expect(typeof events[0]?.payload['deliveryId']).toBe('string');
  });

  it('空原因与非法 decision 拒绝，且不增加 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const revisionBefore = svc.revision;

    const empty = catchDomainError(() =>
      svc.dispatch({
        type: 'record_delivery',
        versionId: version,
        decision: 'hold',
        reason: '   ',
      }),
    );
    expect(empty.code).toBe('INVALID_ARGUMENT');
    expect(svc.revision).toBe(revisionBefore);

    const illegal = catchDomainError(() =>
      svc.dispatch({
        type: 'record_delivery',
        versionId: version,
        decision: 'maybe' as 'ship',
        reason: '非法裁决',
      }),
    );
    expect(illegal.code).toBe('INVALID_ARGUMENT');
    expect(svc.revision).toBe(revisionBefore);
    expect(projectDeliveryDecisions(svc.state)).toEqual([]);
  });

  it('未知 / 已取消版本拒绝，且不增加 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');

    const missing = catchDomainError(() =>
      svc.dispatch({
        type: 'record_delivery',
        versionId: 'missing-version',
        decision: 'ship',
        reason: '版本不存在',
      }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    svc.dispatch({ type: 'cancel_node', nodeId: version, reason: '不再交付' });
    const revisionBefore = svc.revision;
    const cancelled = catchDomainError(() =>
      svc.dispatch({
        type: 'record_delivery',
        versionId: version,
        decision: 'ship',
        reason: '已取消',
      }),
    );
    expect(cancelled.code).toBe('INVALID_ARGUMENT');
    expect(svc.revision).toBe(revisionBefore);
    expect(projectDeliveryDecisions(svc.state)).toEqual([]);
  });

  it('ship 快照保留 blocking / warning 计数与 code:entityId 键', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const review = delivery(svc.state, version);
    expect(review.counts.blocking).toBeGreaterThan(0);

    const [event] = svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '明知有阻塞仍然交付',
    });
    const payload = event!.payload;

    expect(payload['blocking']).toBe(review.counts.blocking);
    expect(payload['warning']).toBe(review.counts.warning);
    expect(payload['findingKeys']).toEqual(
      [...review.blocking, ...review.warning].map(deliveryFindingKey),
    );
    expect((payload['findingKeys'] as string[]).slice(0, review.counts.blocking)).toEqual(
      review.blocking.map(deliveryFindingKey),
    );
  });

  it('hold 允许记录，并进入最新裁决投影', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'hold',
      reason: '还有阻塞，暂缓交付',
    });

    const latest = latestDeliveryDecision(svc.state, version);
    expect(latest?.decision).toBe('hold');
    expect(latest?.reason).toBe('还有阻塞，暂缓交付');
    expect(latest?.reviewedRevision).toBe(svc.revision - 1);
  });

  it('同一版本连续记录：投影按 revision 倒序且稳定，最新裁决在前', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '第一次',
    });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'hold',
      reason: '第二次',
    });

    const first = projectDeliveryDecisions(svc.state);
    expect(first.map((record) => record.decision)).toEqual(['hold', 'ship']);
    expect(first[0]!.projectRevision).toBeGreaterThan(first[1]!.projectRevision);
    expect(projectDeliveryDecisions(svc.state)).toEqual(first);
    expect(latestDeliveryDecision(svc.state, version)?.decision).toBe('hold');
  });

  it('旧事件缺字段兼容为 null，不伪造默认值', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const legacy: DomainEvent = {
      eventId: 'event-legacy',
      projectId: svc.state.project.id,
      nodeId: version,
      actorId: 'legacy-user',
      actorType: 'user',
      type: 'delivery.recorded',
      projectRevision: svc.revision + 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      payload: { deliveryId: 'delivery-legacy', versionId: version },
      correlationId: null,
      reason: null,
    };
    const state: ProjectState = { ...svc.state, events: [...svc.state.events, legacy] };

    expect(projectDeliveryDecisions(state)[0]).toMatchObject({
      deliveryId: 'delivery-legacy',
      versionId: version,
      decision: null,
      reason: null,
      reviewedRevision: null,
      blocking: null,
      warning: null,
      findingKeys: null,
    });
  });

  it('审查 decision 字段：记录后仍对应当前 revision，状态变化后标记过期', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    expect(delivery(svc.state, version).decision).toBeNull();

    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '审查通过',
    });
    const current = delivery(svc.state, version);
    expect(current.decision?.decision).toBe('ship');
    expect(current.decision?.current).toBe(true);
    expect(current.decision?.stale).toBe(false);
    expect(current.decision?.blockingKeys).toEqual(
      current.blocking.map(deliveryFindingKey),
    );

    svc.dispatch({ type: 'change_status', nodeId: version, to: 'in_progress' });
    const stale = delivery(svc.state, version);
    expect(stale.decision?.decision).toBe('ship');
    expect(stale.decision?.current).toBe(false);
    expect(stale.decision?.stale).toBe(true);
  });
});

describe('版本完成门禁 assertDeliveryShipCurrent', () => {
  function reviewedVersion(svc: ReturnType<typeof makeService>, name = 'V0.1'): string {
    const version = addVersion(svc, name);
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    return version;
  }

  it('没有裁决时拒绝完成，错误信息给出下一条命令', () => {
    const svc = makeService();
    const version = reviewedVersion(svc);

    const direct = catchDomainError(() => assertDeliveryShipCurrent(svc.state, version));
    expect(direct.code).toBe('APPROVAL_REQUIRED');
    expect(direct.message).toContain('rdhub delivery record');

    const error = catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: version }));
    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('rdhub delivery record');
    expect(svc.state.versions[version]!.status).toBe('review');
  });

  it('hold 拒绝完成，保留原因并提示重新裁决而不是强迫 ship', () => {
    const svc = makeService();
    const version = reviewedVersion(svc);
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'hold',
      reason: '还有阻塞未清',
    });

    const error = catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: version }));
    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('hold');
    expect(error.message).toContain('还有阻塞未清');
    expect(error.message).toContain('rdhub delivery record');
    expect(svc.state.versions[version]!.status).toBe('review');
  });

  it('ship 之后再有写入：裁决过期，完成再次被拒绝并提示重新裁决', () => {
    const svc = makeService();
    const version = reviewedVersion(svc);
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '第一次审查通过',
    });
    svc.dispatch({ type: 'update_node', nodeId: version, patch: { name: 'V0.1 修订' } });

    const error = catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: version }));
    expect(error.code).toBe('INVARIANT_VIOLATION');
    expect(error.message).toContain('过期');
    expect(error.message).toContain('rdhub delivery record');
    expect(svc.state.versions[version]!.status).toBe('review');
  });

  it('当前 ship 通过门禁，版本正常完成', () => {
    const svc = makeService();
    const version = reviewedVersion(svc);
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '验收通过，同意交付',
    });

    expect(assertDeliveryShipCurrent(svc.state, version).decision).toBe('ship');
    svc.dispatch({ type: 'complete_node', nodeId: version });
    expect(svc.state.versions[version]!.status).toBe('completed');
  });

  it('事项与系统完成不受交付门禁影响', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项');
    completeLeaf(svc, item);
    expect(svc.state.items[item]!.status).toBe('completed');

    const system = addNode(svc, svc.state.project.rootId, '系统', { type: 'system' });
    svc.dispatch({ type: 'change_status', nodeId: system, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId: system });
    expect(svc.state.systems[system]!.status).toBe('completed');
  });
});

describe('交付面与完成策略', () => {
  it('ship 状态附带策略现状：未满足不自动 hold，补齐也不自动解除 hold', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'in_progress' });

    const empty = deliveryShipStatus(svc.state, version);
    expect(empty.state).toBe('missing');
    expect(empty.policy).toEqual({
      empty: true,
      satisfied: true,
      sourceEventId: null,
      reason: null,
      requirements: [],
      unmetTotal: 0,
    });

    svc.dispatch({
      type: 'record_completion_policy',
      versionId: version,
      requirements: ['require_experience_pass'],
      reason: '体验必须 pass',
    });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '先记录交付',
    });

    const current = deliveryShipStatus(svc.state, version);
    expect(current.state).toBe('current');
    expect(current.policy.empty).toBe(false);
    expect(current.policy.satisfied).toBe(false);
    expect(current.policy.requirements).toEqual([
      { code: 'require_experience_pass', satisfied: false, unmet: 1 },
    ]);
    expect(current.policy.unmetTotal).toBe(1);
    expect(current.policy.reason).toBe('体验必须 pass');

    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'hold',
      reason: '暂缓交付',
    });
    expect(deliveryShipStatus(svc.state, version).state).toBe('hold');

    recordExperience(svc, version, 'login', 'pass');
    const afterFix = deliveryShipStatus(svc.state, version);
    expect(afterFix.policy.satisfied).toBe(true);
    // hold 是人的明确表态：策略补齐不会自动解除。
    expect(afterFix.state).toBe('hold');
  });

  it('交付审查显式展示未满足的策略；补齐后条目消失', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'in_progress' });
    svc.dispatch({
      type: 'record_completion_policy',
      versionId: version,
      requirements: ['require_experience_pass'],
      reason: '体验必须 pass',
    });

    const review = delivery(svc.state, version);
    const entry = review.blocking.find((item) => item.code === 'completion_policy_unmet');
    expect(entry).toBeDefined();
    expect(entry?.message).toContain('require_experience_pass');
    expect(entry?.closeHint).toContain('rdhub experience');

    recordExperience(svc, version, 'login', 'pass');
    const after = delivery(svc.state, version);
    expect(after.blocking.some((item) => item.code === 'completion_policy_unmet')).toBe(false);
  });
});
