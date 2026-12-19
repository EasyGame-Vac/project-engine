import { describe, expect, it } from 'vitest';
import {
  buildCompletionPolicy,
  evaluateCompletionPolicy,
  latestCompletionPolicyOfVersion,
  normalizeCompletionRequirements,
  type CompletionRequirementCode,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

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
    const input = ['require_check'];
    expect(normalizeCompletionRequirements(input)).toEqual(['require_check']);
    expect(input).toEqual(['require_check']);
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
