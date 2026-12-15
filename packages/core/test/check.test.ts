import { describe, expect, it } from 'vitest';
import { CHECK_OUTPUT_LIMIT, projectChecks, type ProjectService } from '../src/index.js';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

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

function checkOf(svc: ProjectService, itemId: string, criterionId: string) {
  return projectChecks(svc.state, itemId).find((entry) => entry.criterionId === criterionId)!;
}

describe('record_check', () => {
  it('只追加 criterion.checked 事件，不修改实体或验收条件', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    const before = svc.state.items[itemId]!;
    const revision = svc.state.project.revision;

    const events = svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
      output: 'ok',
      durationMs: 12,
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('criterion.checked');
    expect(events[0]!.payload).toEqual({
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
      passed: true,
      output: 'ok',
      timedOut: false,
      durationMs: 12,
    });
    const after = svc.state.items[itemId]!;
    expect(after.version).toBe(before.version);
    expect(after.criteria).toEqual(before.criteria);
    expect(svc.state.project.revision).toBe(revision + 1);
  });

  it('不传输出时事件里是 null，timedOut 默认 false', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    const events = svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'false',
      exitCode: 1,
    });
    expect(events[0]!.payload).toMatchObject({
      passed: false,
      output: null,
      timedOut: false,
      durationMs: null,
    });
  });

  it('非法输入显式失败：节点 / 条件不存在、空命令、非整数退出码、输出超限', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'record_check',
          nodeId: 'missing',
          criterionId,
          command: 'true',
          exitCode: 0,
        }),
      ).code,
    ).toBe('NODE_NOT_FOUND');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'record_check',
          nodeId: itemId,
          criterionId: 'criterion_missing',
          command: 'true',
          exitCode: 0,
        }),
      ).code,
    ).toBe('NODE_NOT_FOUND');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'record_check',
          nodeId: itemId,
          criterionId,
          command: '   ',
          exitCode: 0,
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'record_check',
          nodeId: itemId,
          criterionId,
          command: 'true',
          exitCode: 1.5,
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'record_check',
          nodeId: itemId,
          criterionId,
          command: 'true',
          exitCode: 0,
          output: 'x'.repeat(CHECK_OUTPUT_LIMIT + 1),
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'record_check',
          nodeId: itemId,
          criterionId,
          command: 'true',
          exitCode: 0,
          durationMs: -1,
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });
});

describe('检查投影 projectChecks', () => {
  it('给出 none / fail / pass，最新检查覆盖旧检查，同一 revision 连续投影一致', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);

    const empty = projectChecks(svc.state, itemId);
    expect(empty).toHaveLength(1);
    expect(empty[0]).toMatchObject({ criterionId, outcome: 'none', exitCode: null });
    expect(projectChecks(svc.state, itemId)).toEqual(empty);

    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'false',
      exitCode: 1,
    });
    expect(checkOf(svc, itemId, criterionId).outcome).toBe('fail');

    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'true',
      exitCode: 0,
    });
    expect(checkOf(svc, itemId, criterionId)).toMatchObject({
      outcome: 'pass',
      exitCode: 0,
      command: 'true',
    });
    expect(projectChecks(svc.state, itemId)).toEqual(projectChecks(svc.state, itemId));
  });

  it('条件被重置（update_criterion 改描述）后，旧检查变 stale', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'true',
      exitCode: 0,
    });
    expect(checkOf(svc, itemId, criterionId).outcome).toBe('pass');

    svc.dispatch({
      type: 'update_criterion',
      nodeId: itemId,
      criterionId,
      description: '新口径',
    });

    expect(checkOf(svc, itemId, criterionId)).toMatchObject({
      outcome: 'stale',
      exitCode: 0,
    });
  });

  it('事项重开后，旧检查变 stale', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'file:///report',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'true',
      exitCode: 0,
    });
    submitForReview(svc, itemId);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(checkOf(svc, itemId, criterionId).outcome).toBe('pass');

    svc.dispatch({ type: 'reopen_node', nodeId: itemId });

    expect(checkOf(svc, itemId, criterionId).outcome).toBe('stale');
  });
});

describe('完成门禁', () => {
  it('必要条件的检查失败时拒绝完成并写原因，重跑通过后可以完成', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'file:///report',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'false',
      exitCode: 1,
    });
    submitForReview(svc, itemId);

    const acceptance = svc.acceptanceOf(itemId);
    expect(acceptance.accepted).toBe(false);
    expect(acceptance.reasons.join('；')).toContain('检查未通过');

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: itemId }),
    );
    expect(error.code).toBe('ACCEPTANCE_NOT_MET');
    expect(error.message).toContain('检查未通过');

    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'true',
      exitCode: 0,
    });
    expect(svc.acceptanceOf(itemId).accepted).toBe(true);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('必要条件的检查过期时同样拒绝完成', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'file:///report',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'true',
      exitCode: 0,
    });
    svc.dispatch({
      type: 'update_criterion',
      nodeId: itemId,
      criterionId,
      description: '新口径',
    });
    // 新口径重新补证据，但旧检查仍然早于重置锚点。
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'file:///report-2',
      criterionIds: [criterionId],
    });
    submitForReview(svc, itemId);

    const acceptance = svc.acceptanceOf(itemId);
    expect(acceptance.accepted).toBe(false);
    expect(acceptance.reasons.join('；')).toContain('检查已过期');
  });

  it('没有检查记录的条件行为不变；可选条件的检查失败不阻断', () => {
    const untouched = makeService();
    const untouchedId = addNode(untouched, untouched.state.project.rootId, '无检查');
    const untouchedCriterion = addCriterion(untouched, untouchedId);
    untouched.dispatch({
      type: 'submit_evidence',
      nodeId: untouchedId,
      uri: 'file:///report',
      criterionIds: [untouchedCriterion],
    });
    expect(untouched.acceptanceOf(untouchedId).accepted).toBe(true);

    const optional = makeService();
    const optionalId = addNode(optional, optional.state.project.rootId, '可选检查');
    const optionalCriterion = addCriterion(optional, optionalId, '可选条件', false);
    optional.dispatch({
      type: 'record_check',
      nodeId: optionalId,
      criterionId: optionalCriterion,
      command: 'false',
      exitCode: 1,
    });
    expect(optional.acceptanceOf(optionalId).accepted).toBe(true);
  });
});
