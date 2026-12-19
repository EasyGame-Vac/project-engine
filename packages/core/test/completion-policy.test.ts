import { describe, expect, it } from 'vitest';
import {
  buildCompletionPolicy,
  checkPlan,
  completionPolicyRecordOfEvent,
  COMPLETION_REQUIREMENT_CODES,
  COMPLETION_REQUIREMENT_SOURCES,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  evaluateCompletionPolicy,
  latestCompletionPolicyOfVersion,
  normalizeCompletionRequirements,
  openActionableFindings,
  reviewIndependenceFor,
  type CompletionRequirementCode,
  type ProjectService,
} from '../src/index.js';
import {
  addNode,
  catchDomainError,
  completeLeaf,
  FIXED_START,
  makeService,
  submitForReview,
} from './helpers.js';

const REASON = '本版必须有新鲜检查';

function addVersion(svc: ProjectService, name = '版本一'): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function addItem(svc: ProjectService, parentId: string, name = '事项'): string {
  return addNode(svc, parentId, name);
}

function addCriterion(
  svc: ProjectService,
  itemId: string,
  description = '测试通过',
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

function markMet(svc: ProjectService, itemId: string, criterionId: string): void {
  svc.dispatch({
    type: 'submit_evidence',
    nodeId: itemId,
    uri: `test://${criterionId}`,
    criterionIds: [criterionId],
  });
}

function recordPolicy(
  svc: ProjectService,
  versionId: string,
  requirements: string[] = ['require_check'],
  reason = REASON,
) {
  return svc.dispatch({
    type: 'record_completion_policy',
    versionId,
    requirements: requirements as CompletionRequirementCode[],
    reason,
  });
}

function check(svc: ProjectService, itemId: string, criterionId: string, exitCode = 0): void {
  svc.dispatch({
    type: 'record_check',
    nodeId: itemId,
    criterionId,
    command: 'pnpm test',
    exitCode,
  });
}

function recordReview(
  svc: ProjectService,
  itemId: string,
  verdict: 'approve' | 'reject' = 'approve',
  findings?: Array<{
    criterionId: string;
    status: 'pass' | 'fail' | 'blocked' | 'concern';
    note?: string;
  }>,
): void {
  svc.dispatch({
    type: 'record_review',
    itemId,
    verdict,
    reason: '审查结论',
    ...(findings === undefined
      ? {}
      : { findings: findings.map((finding) => ({ ...finding, note: finding.note ?? '' })) }),
  });
}

/** 测试快照：只需捕获普通 JSON 事实，避免依赖运行时的 structuredClone 类型。 */
function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function recordVerification(
  svc: ProjectService,
  itemId: string,
  criterionId: string,
  outcome: 'refuted' | 'survived' | 'unknown' = 'survived',
): void {
  svc.dispatch({
    type: 'record_verification',
    itemId,
    criterionId,
    method: 'test',
    outcome,
    attempt: `验证 ${outcome}`,
    reason: '复核条件',
  });
}

function recordChallenge(
  svc: ProjectService,
  itemId: string,
  criterionId: string,
  outcome: 'refuted' | 'survived' | 'unknown' = 'survived',
): void {
  svc.dispatch({
    type: 'record_challenge',
    itemId,
    criterionId,
    method: 'counterexample',
    outcome,
    attempt: `反证 ${outcome}`,
    reason: '尝试反驳',
  });
}

function recordExperience(
  svc: ProjectService,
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
    reason: '策略测试观察',
  });
}

function recordAlignment(
  svc: ProjectService,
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

function requirementOf(svc: ProjectService, entityId: string, code: CompletionRequirementCode) {
  const entry = evaluateCompletionPolicy(svc.state, entityId).requirements.find(
    (requirement) => requirement.code === code,
  );
  if (entry === undefined) throw new Error(`要求码未评估：${code}`);
  return entry;
}

describe('record_completion_policy', () => {
  it('只追加 completion.policy_recorded，不改版本字段或状态', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const before = svc.state.versions[versionId]!;
    const revision = svc.state.project.revision;

    const events = recordPolicy(svc, versionId);

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('completion.policy_recorded');
    expect(events[0]!.payload).toEqual({
      versionId,
      requirements: ['require_check'],
      reason: REASON,
    });
    expect(events[0]!.reason).toBe(REASON);
    expect(svc.state.versions[versionId]).toEqual(before);
    expect(svc.state.project.revision).toBe(revision + 1);
  });

  it('最新一条策略完全替换旧策略', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId, ['require_check'], '第一条');
    recordPolicy(svc, versionId, ['require_check'], '第二条');

    const latest = latestCompletionPolicyOfVersion(svc.state, versionId);
    expect(latest?.reason).toBe('第二条');
    expect(buildCompletionPolicy(svc.state, versionId).source?.reason).toBe('第二条');
  });

  it('Agent 不能直接记录策略', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    svc.withActor({ id: 'agent', type: 'agent' });

    const error = catchDomainError(() => recordPolicy(svc, versionId));
    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(svc.state.events.some((event) => event.type === 'completion.policy_recorded')).toBe(
      false,
    );
  });

  it('版本必须存在、未删除、未取消', () => {
    const svc = makeService();

    expect(catchDomainError(() => recordPolicy(svc, 'missing')).code).toBe('NODE_NOT_FOUND');

    const deletedId = addVersion(svc, '将删除');
    svc.dispatch({ type: 'delete_node', nodeId: deletedId });
    expect(catchDomainError(() => recordPolicy(svc, deletedId)).code).toBe('NODE_NOT_FOUND');

    const cancelledId = addVersion(svc, '将取消');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelledId, reason: '不做了' });
    expect(catchDomainError(() => recordPolicy(svc, cancelledId)).code).toBe('INVALID_ARGUMENT');
  });

  it('版本归属：事项 id 不能当作版本记录策略', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const itemId = addItem(svc, versionId);

    const error = catchDomainError(() => recordPolicy(svc, itemId));
    expect(error.code).toBe('NODE_NOT_FOUND');
    expect(error.details['versionId']).toBe(itemId);
  });

  it('记录策略不改事项状态、进度、验收、证据或版本字段', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    markMet(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    const itemBefore = snapshot(svc.state.items[itemId]!);
    const versionBefore = snapshot(svc.state.versions[versionId]!);
    const progressBefore = svc.progress(itemId);
    const acceptanceBefore = svc.acceptanceOf(itemId);
    const revision = svc.state.project.revision;

    recordPolicy(svc, versionId, [
      'require_check',
      'require_independent_review',
      'require_verification',
      'require_challenge',
      'require_no_open_findings',
    ]);

    expect(svc.state.items[itemId]).toEqual(itemBefore);
    expect(svc.state.versions[versionId]).toEqual(versionBefore);
    expect(svc.progress(itemId)).toEqual(progressBefore);
    expect(svc.acceptanceOf(itemId)).toEqual(acceptanceBefore);
    expect(svc.state.project.revision).toBe(revision + 1);
  });

  it('空 requirements 的策略事件视为损坏，不静默变成无约束策略', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId);
    const event = svc.state.events.find(
      (entry) => entry.type === 'completion.policy_recorded',
    )!;

    const error = catchDomainError(() =>
      completionPolicyRecordOfEvent({
        ...event,
        payload: { ...event.payload, requirements: [] },
      }),
    );
    expect(error.code).toBe('INVARIANT_VIOLATION');
    expect(error.message).toContain('requirements 必须是 1–');
  });

  it('要求码必须合法、非空、不重复；原因必填', () => {
    const svc = makeService();
    const versionId = addVersion(svc);

    expect(catchDomainError(() => recordPolicy(svc, versionId, [])).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(catchDomainError(() => recordPolicy(svc, versionId, ['nope'])).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() => recordPolicy(svc, versionId, ['require_check', 'require_check']))
        .code,
    ).toBe('DUPLICATE');
    expect(catchDomainError(() => recordPolicy(svc, versionId, ['require_check'], '  ')).code).toBe(
      'INVALID_ARGUMENT',
    );
  });

  it('normalizeCompletionRequirements 输出固定顺序且不修改入参', () => {
    const input = [...COMPLETION_REQUIREMENT_CODES].reverse();
    expect(normalizeCompletionRequirements(input)).toEqual([...COMPLETION_REQUIREMENT_CODES]);
    expect(input).toEqual([...COMPLETION_REQUIREMENT_CODES].reverse());
  });

  it('要求码上限：超过上限直接拒绝', () => {
    const tooMany = Array.from({ length: 9 }, () => 'require_check');
    expect(catchDomainError(() => normalizeCompletionRequirements(tooMany)).code).toBe(
      'INVALID_ARGUMENT',
    );
  });

  it('固定要求集合每个 code 都有固定顺序与现状来源', () => {
    expect(COMPLETION_REQUIREMENT_CODES).toEqual([
      'require_check',
      'require_independent_review',
      'require_verification',
      'require_challenge',
      'require_no_open_findings',
      'require_experience_pass',
      'require_no_blocking_delivery',
      'require_promise_proof_supported',
    ]);
    expect(COMPLETION_REQUIREMENT_SOURCES).toEqual({
      require_check: 'check',
      require_independent_review: 'review',
      require_verification: 'verification',
      require_challenge: 'challenge',
      require_no_open_findings: 'finding',
      require_experience_pass: 'experience',
      require_no_blocking_delivery: 'delivery',
      require_promise_proof_supported: 'promise',
    });
  });
});

describe('完成策略门禁', () => {
  it('没有策略时行为不变：必要条件已满足即可完成，无需检查', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    markMet(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    const policy = buildCompletionPolicy(svc.state, itemId);
    expect(policy.empty).toBe(true);
    expect(policy.satisfied).toBe(true);

    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('未声明策略的版本之外的事项不受影响', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId);
    const other = addItem(svc, svc.state.project.rootId, '版本之外');
    submitForReview(svc, other);

    svc.dispatch({ type: 'complete_node', nodeId: other });
    expect(svc.state.items[other]!.status).toBe('completed');
  });

  it('必要条件没有检查时拒绝完成，并给出条件与关闭命令；补检查后成功', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    markMet(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: itemId }),
    );
    expect(error.code).toBe('COMPLETION_POLICY_UNMET');
    const unmet = error.details['unmet'] as Array<Record<string, unknown>>;
    expect(unmet).toHaveLength(1);
    expect(unmet[0]!['criterionId']).toBe(criterionId);
    expect(unmet[0]!['outcome']).toBe('none');
    expect(unmet[0]!['closeHint']).toBe(
      `rdhub check ${itemId} --criterion ${criterionId} -- <命令>`,
    );
    expect(error.details['unmetTotal']).toBe(1);
    expect((error.details['closeHints'] as string[])[0]).toContain('rdhub check');
    // 失败不改变状态。
    expect(svc.state.items[itemId]!.status).toBe('review');

    check(svc, itemId, criterionId);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');

    const readBack = buildCompletionPolicy(svc.state, itemId);
    expect(readBack.source?.versionId).toBe(versionId);
    expect(readBack.satisfied).toBe(true);
    expect(readBack.requirements[0]!.unmet).toEqual([]);
  });

  it('失败检查先由验收拦截；策略投影同样给出 fail 与关闭命令，补通过检查后完成', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    markMet(svc, itemId, criterionId);
    submitForReview(svc, itemId);
    check(svc, itemId, criterionId, 1);

    // complete_node 先检查验收：失败检查属于验收原因，策略是第二道门。
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: itemId }),
    );
    expect(error.code).toBe('ACCEPTANCE_NOT_MET');

    const projection = buildCompletionPolicy(svc.state, itemId);
    expect(projection.satisfied).toBe(false);
    const unmet = projection.requirements[0]!.unmet[0]!;
    expect(unmet.outcome).toBe('fail');
    expect(unmet.closeHint).toBe(
      `rdhub check ${itemId} --criterion ${criterionId} -- pnpm test`,
    );

    check(svc, itemId, criterionId, 0);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('只约束必要条件：可选条件没有检查也不阻断', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId);
    const itemId = addItem(svc, versionId);
    addCriterion(svc, itemId, '可选', false);
    submitForReview(svc, itemId);

    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('版本目标检查未取消的子树事项，取消事项不参与', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId);
    const open = addItem(svc, versionId, '进行中');
    const openCriterion = addCriterion(svc, open);
    markMet(svc, open, openCriterion);
    const cancelled = addItem(svc, versionId, '已取消');
    addCriterion(svc, cancelled);
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不做了' });

    const evaluation = evaluateCompletionPolicy(svc.state, versionId);
    expect(evaluation.satisfied).toBe(false);
    expect(evaluation.requirements[0]!.unmet.map((entry) => entry.itemId)).toEqual([open]);

    check(svc, open, openCriterion);
    expect(buildCompletionPolicy(svc.state, versionId).satisfied).toBe(true);
  });

  it('事项读回显示策略来源；没有策略时投影为空', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const itemId = addItem(svc, versionId);

    const empty = buildCompletionPolicy(svc.state, itemId);
    expect(empty.empty).toBe(true);
    expect(empty.source).toBeNull();
    expect(empty.requirements).toEqual([]);

    recordPolicy(svc, versionId);
    const projection = buildCompletionPolicy(svc.state, itemId);
    expect(projection.empty).toBe(false);
    expect(projection.source?.versionId).toBe(versionId);
    expect(projection.source?.reason).toBe(REASON);
    expect(projection.requirements[0]!.code).toBe('require_check');
  });
});

describe('require_independent_review', () => {
  function setup() {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId, ['require_independent_review']);
    const itemId = addItem(svc, versionId);
    return { svc, versionId, itemId };
  }

  it('没有审查：未满足', () => {
    const { svc, itemId } = setup();
    const entry = requirementOf(svc, itemId, 'require_independent_review');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('none');
    expect(entry.unmet[0]!.source).toBe('review');
  });

  it('自审：未满足', () => {
    const { svc, itemId } = setup();
    submitForReview(svc, itemId);
    recordReview(svc, itemId);

    const entry = requirementOf(svc, itemId, 'require_independent_review');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('self');
    expect(entry.unmet[0]!.independence).toBe('self');
    expect(entry.unmet[0]!.independenceBasis).toBe('actor_snapshot');
  });

  it('独立性 unknown：未满足，不折算成 independent', () => {
    const { svc, itemId } = setup();
    // 没有任何完成性事件：独立性快照为 unknown。
    recordReview(svc, itemId);

    const entry = requirementOf(svc, itemId, 'require_independent_review');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('unknown');
    expect(entry.unmet[0]!.independence).toBe('unknown');
  });

  it('独立 approve：满足；独立 reject：未满足', () => {
    const { svc, itemId } = setup();
    submitForReview(svc, itemId);
    svc.withActor({ id: 'reviewer', type: 'user' });
    recordReview(svc, itemId, 'approve');
    expect(requirementOf(svc, itemId, 'require_independent_review').satisfied).toBe(true);

    recordReview(svc, itemId, 'reject');
    const entry = requirementOf(svc, itemId, 'require_independent_review');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('reject');
  });

  it('只认事件快照：后续事件改变重算独立性也不回写策略结论', () => {
    const { svc, itemId } = setup();
    submitForReview(svc, itemId);
    svc.withActor({ id: 'reviewer', type: 'user' });
    recordReview(svc, itemId, 'approve');
    expect(requirementOf(svc, itemId, 'require_independent_review').satisfied).toBe(true);

    // reviewer 又产生一条完成性事件：按当前事件流重算会变成 self。
    svc.dispatch({ type: 'submit_evidence', nodeId: itemId, uri: 'test://later' });
    expect(reviewIndependenceFor(svc.state, itemId, 'reviewer').independence).toBe('self');
    // 策略只读审查事件里的 actor 快照，仍是 independent。
    expect(requirementOf(svc, itemId, 'require_independent_review').satisfied).toBe(true);
  });
});

describe('require_verification', () => {
  function setup() {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId, ['require_verification']);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    return { svc, versionId, itemId, criterionId };
  }

  it('没有尝试：未满足', () => {
    const { svc, itemId } = setup();
    const entry = requirementOf(svc, itemId, 'require_verification');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('unattempted');
  });

  it('unknown / refuted：未满足', () => {
    const { svc, itemId, criterionId } = setup();
    submitForReview(svc, itemId);

    recordVerification(svc, itemId, criterionId, 'unknown');
    expect(requirementOf(svc, itemId, 'require_verification').unmet[0]!.outcome).toBe(
      'unknown_outcome',
    );

    recordVerification(svc, itemId, criterionId, 'refuted');
    expect(requirementOf(svc, itemId, 'require_verification').unmet[0]!.outcome).toBe('refuted');
  });

  it('新鲜 survived：满足；主张更新后陈旧：未满足', () => {
    const { svc, itemId, criterionId } = setup();
    submitForReview(svc, itemId);
    recordVerification(svc, itemId, criterionId, 'survived');

    const satisfied = requirementOf(svc, itemId, 'require_verification');
    expect(satisfied.satisfied).toBe(true);
    expect(satisfied.unmet).toEqual([]);

    // 新的主张事件让最新验证早于基线：陈旧不算通过。
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'test://new-claim',
      criterionIds: [criterionId],
    });
    const stale = requirementOf(svc, itemId, 'require_verification');
    expect(stale.satisfied).toBe(false);
    expect(stale.unmet[0]!.outcome).toBe('self_survived');
  });
});

describe('require_challenge', () => {
  function setup() {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId, ['require_challenge']);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    return { svc, versionId, itemId, criterionId };
  }

  it('没有尝试：未满足', () => {
    const { svc, itemId } = setup();
    const entry = requirementOf(svc, itemId, 'require_challenge');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('unrecorded');
  });

  it('unknown / refuted：未满足', () => {
    const { svc, itemId, criterionId } = setup();
    recordChallenge(svc, itemId, criterionId, 'unknown');
    expect(requirementOf(svc, itemId, 'require_challenge').unmet[0]!.outcome).toBe('unknown');

    recordChallenge(svc, itemId, criterionId, 'refuted');
    expect(requirementOf(svc, itemId, 'require_challenge').unmet[0]!.outcome).toBe('refuted');
  });

  it('survived：满足', () => {
    const { svc, itemId, criterionId } = setup();
    recordChallenge(svc, itemId, criterionId, 'survived');
    const entry = requirementOf(svc, itemId, 'require_challenge');
    expect(entry.satisfied).toBe(true);
    expect(entry.unmet).toEqual([]);
  });
});

describe('require_no_open_findings', () => {
  function setup() {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId, ['require_no_open_findings']);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    return { svc, versionId, itemId, criterionId };
  }

  it('有未决发现：未满足；处置后满足', () => {
    const { svc, itemId, criterionId } = setup();
    recordReview(svc, itemId, 'reject', [
      { criterionId, status: 'fail', note: '缺少边界用例' },
    ]);

    const entry = requirementOf(svc, itemId, 'require_no_open_findings');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('fail');
    expect(entry.unmet[0]!.source).toBe('finding');

    const finding = openActionableFindings(svc.state)[0]!;
    svc.dispatch({
      type: 'resolve_finding',
      findingId: finding.findingId,
      resolution: 'fixed',
      reason: '已补边界用例',
    });
    expect(requirementOf(svc, itemId, 'require_no_open_findings').satisfied).toBe(true);
  });

  it('pass 发现不算未决', () => {
    const { svc, itemId, criterionId } = setup();
    recordReview(svc, itemId, 'approve', [{ criterionId, status: 'pass' }]);
    expect(requirementOf(svc, itemId, 'require_no_open_findings').satisfied).toBe(true);
  });
});

describe('完成策略门禁：新要求码', () => {
  it('require_independent_review：自审被拒，补独立审查后放行', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId, ['require_independent_review']);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    markMet(svc, itemId, criterionId);
    submitForReview(svc, itemId);
    recordReview(svc, itemId, 'approve');

    const before = snapshot(svc.state.items[itemId]!);
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: itemId }),
    );
    expect(error.code).toBe('COMPLETION_POLICY_UNMET');
    expect((error.details['codes'] as string[])[0]).toBe('require_independent_review');
    expect(svc.state.items[itemId]).toEqual(before);

    svc.withActor({ id: 'reviewer', type: 'user' });
    recordReview(svc, itemId, 'approve');
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('require_challenge：无尝试被拒，补 survived 反证后放行', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordPolicy(svc, versionId, ['require_challenge']);
    const itemId = addItem(svc, versionId);
    const criterionId = addCriterion(svc, itemId);
    markMet(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: itemId }),
    );
    expect(error.code).toBe('COMPLETION_POLICY_UNMET');
    expect((error.details['codes'] as string[])[0]).toBe('require_challenge');

    recordChallenge(svc, itemId, criterionId, 'survived');
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });
});

describe('版本级要求码', () => {
  function versionSetup(requirements: CompletionRequirementCode[]) {
    const svc = makeService();
    const versionId = addVersion(svc);
    svc.dispatch({ type: 'change_status', nodeId: versionId, to: 'in_progress' });
    recordPolicy(svc, versionId, requirements);
    return { svc, versionId };
  }

  it('require_experience_pass：没有观察 / fail / unknown 未满足，pass 后满足', () => {
    const { svc, versionId } = versionSetup(['require_experience_pass']);

    let entry = requirementOf(svc, versionId, 'require_experience_pass');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('none');

    recordExperience(svc, versionId, 'login', 'fail');
    entry = requirementOf(svc, versionId, 'require_experience_pass');
    expect(entry.unmet[0]!.outcome).toBe('fail');

    recordExperience(svc, versionId, 'login', 'unknown');
    entry = requirementOf(svc, versionId, 'require_experience_pass');
    expect(entry.unmet[0]!.outcome).toBe('unknown');

    recordExperience(svc, versionId, 'login', 'pass');
    entry = requirementOf(svc, versionId, 'require_experience_pass');
    expect(entry.satisfied).toBe(true);
    expect(entry.unmet).toEqual([]);
  });

  it('require_experience_pass：版本交付变化后旧观察不算 pass', () => {
    const { svc, versionId } = versionSetup(['require_experience_pass']);
    recordExperience(svc, versionId, 'login', 'pass');
    expect(requirementOf(svc, versionId, 'require_experience_pass').satisfied).toBe(true);

    svc.dispatch({ type: 'update_node', nodeId: versionId, patch: { goal: '新的交付' } });
    const entry = requirementOf(svc, versionId, 'require_experience_pass');
    expect(entry.satisfied).toBe(false);
    expect(entry.unmet[0]!.outcome).toBe('stale');
  });

  it('require_no_blocking_delivery：有 blocking 未满足；清空后满足且不把自己算成 blocking', () => {
    const { svc, versionId } = versionSetup(['require_no_blocking_delivery']);

    const before = requirementOf(svc, versionId, 'require_no_blocking_delivery');
    expect(before.satisfied).toBe(false);
    expect(before.unmet.length).toBeGreaterThan(0);
    // 内层审查关闭策略条目：策略未满足不能自证为自己未满足的原因。
    expect(
      before.unmet.some((entry) => entry.criterionDescription.includes('completion_policy_unmet')),
    ).toBe(false);

    const goalId = svc.dispatch({
      type: 'create_goal',
      name: '完成目标',
      content: '目标内容',
      scope: 'version',
      versionId,
    })[0]!.nodeId!;
    svc.dispatch({ type: 'update_goal', goalId, patch: { status: 'completed', progress: 1 } });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId,
      expectation: '版本预期',
      reason: '测试补齐预期',
    });

    const after = requirementOf(svc, versionId, 'require_no_blocking_delivery');
    expect(after.satisfied).toBe(true);
    expect(after.unmet).toEqual([]);
  });

  it('require_promise_proof_supported：未证明未满足；补齐对账、事项与审查后满足', () => {
    const { svc, versionId } = versionSetup(['require_promise_proof_supported']);
    expect(requirementOf(svc, versionId, 'require_promise_proof_supported').satisfied).toBe(false);

    const itemId = addItem(svc, versionId);
    svc.dispatch({ type: 'set_progress', nodeId: itemId, value: 1 });
    submitForReview(svc, itemId);
    recordReview(svc, itemId, 'approve');
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    // 版本级要求不约束事项完成。
    expect(svc.state.items[itemId]!.status).toBe('completed');

    const goalId = svc.dispatch({
      type: 'create_goal',
      name: '承载目标',
      content: '目标内容',
      scope: 'version',
      versionId,
      itemIds: [itemId],
    })[0]!.nodeId!;
    // 没有对账时仍有未映射 / 未知：不能声称 supported。
    expect(requirementOf(svc, versionId, 'require_promise_proof_supported').satisfied).toBe(false);

    recordAlignment(svc, versionId, [{ key: 'c1', text: '承诺', goalIds: [goalId] }]);
    const entry = requirementOf(svc, versionId, 'require_promise_proof_supported');
    expect(entry.satisfied).toBe(true);
    expect(entry.unmet).toEqual([]);
  });

  it('版本级要求不继承到事项：事项完成不受版本体验失败影响', () => {
    const { svc, versionId } = versionSetup(['require_experience_pass']);
    recordExperience(svc, versionId, 'login', 'fail');
    const itemId = addItem(svc, versionId);

    expect(buildCompletionPolicy(svc.state, itemId).requirements).toEqual([]);
    completeLeaf(svc, itemId);
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });
});

describe('版本完成：版本级策略与 ship 边界', () => {
  it('策略未满足：版本完成被拒并列出关闭路径；补齐后必须重新 ship 才能完成', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    svc.dispatch({ type: 'change_status', nodeId: versionId, to: 'review' });
    recordPolicy(svc, versionId, ['require_experience_pass']);
    svc.dispatch({
      type: 'record_delivery',
      versionId,
      decision: 'ship',
      reason: '先记录交付',
    });

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: versionId }),
    );
    expect(error.code).toBe('COMPLETION_POLICY_UNMET');
    expect(error.details['codes']).toEqual(['require_experience_pass']);
    expect(
      (error.details['closeHints'] as string[]).some((hint) => hint.includes('rdhub experience')),
    ).toBe(true);
    expect(svc.state.versions[versionId]!.status).toBe('review');

    recordExperience(svc, versionId, 'flow', 'pass');
    // 策略事实推进 revision：旧 ship 过期，既不自动解除，也不自动续期。
    expect(
      catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: versionId })).code,
    ).toBe('INVARIANT_VIOLATION');

    svc.dispatch({
      type: 'record_delivery',
      versionId,
      decision: 'ship',
      reason: '策略补齐后重新交付',
    });
    svc.dispatch({ type: 'complete_node', nodeId: versionId });
    expect(svc.state.versions[versionId]!.status).toBe('completed');
  });

  it('没有策略时行为不变：体验缺失也不额外阻断，ship 后即可完成', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    svc.dispatch({ type: 'change_status', nodeId: versionId, to: 'review' });
    svc.dispatch({
      type: 'record_delivery',
      versionId,
      decision: 'ship',
      reason: '没有策略，只需要交付裁决',
    });

    svc.dispatch({ type: 'complete_node', nodeId: versionId });
    expect(svc.state.versions[versionId]!.status).toBe('completed');
  });
});

describe('计划审查：人专属命令', () => {
  it('record_completion_policy 提示只能由人执行', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const findings = checkPlan(
      svc.state,
      [
        {
          type: 'record_completion_policy',
          versionId,
          requirements: ['require_check'],
          reason: '本轮标准',
        },
      ],
      createSystemContext({
        ids: createSequentialIds(100),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'planner', type: 'user' },
      }),
      { expectedRevision: svc.state.project.revision },
    );
    expect(findings.map((finding) => finding.code)).toEqual(['irreversible_command']);
    expect(findings[0]!.message).toContain('只能由人执行');
  });
});
