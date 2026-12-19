import { describe, expect, it } from 'vitest';
import {
  WITNESS_COMMAND_MAX_LENGTH,
  WITNESS_DEFAULT_TIMEOUT_MS,
  evaluateWitnessGates,
  projectChecks,
  projectWitnesses,
  type DomainEvent,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

function addCriterion(
  svc: ProjectService,
  nodeId: string,
  description = '测试通过',
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId, description, required });
  const criteria = svc.state.items[nodeId]?.criteria ?? svc.state.systems[nodeId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

function witnessOf(svc: ProjectService, nodeId: string, criterionId: string) {
  return projectWitnesses(svc.state, nodeId).find((entry) => entry.criterionId === criterionId)!;
}

function bindWitness(
  svc: ProjectService,
  nodeId: string,
  criterionId: string,
  command = 'pnpm test',
  expectedExitCode?: number,
): void {
  svc.dispatch({
    type: 'set_criterion_witness',
    nodeId,
    criterionId,
    command,
    ...(expectedExitCode === undefined ? {} : { expectedExitCode }),
  });
}

function recordWitnessCheck(
  svc: ProjectService,
  nodeId: string,
  criterionId: string,
  command = 'pnpm test',
  exitCode = 0,
): void {
  svc.dispatch({ type: 'record_check', nodeId, criterionId, command, exitCode });
}

function satisfyCriterion(svc: ProjectService, nodeId: string, criterionId: string): void {
  svc.dispatch({
    type: 'submit_evidence',
    nodeId,
    uri: 'file:///report',
    criterionIds: [criterionId],
  });
}

let changeSequence = 0;

/** 记录一条改动，返回该事件的 revision；commit 每次唯一。 */
function recordChange(svc: ProjectService, itemId: string, summary = '修改订单校验'): number {
  changeSequence += 1;
  const events = svc.dispatch({
    type: 'record_change',
    itemId,
    commit: changeSequence.toString(16).padStart(40, '0'),
    summary,
    files: [{ path: 'src/order.ts' }],
  });
  return events[0]!.projectRevision;
}

function gateOf(svc: ProjectService, nodeId: string, criterionId: string) {
  return evaluateWitnessGates(svc.state, nodeId).find(
    (gate) => gate.criterionId === criterionId,
  )!;
}

describe('set_criterion_witness', () => {
  it('只追加 criterion.witness_set 事件，不修改实体或验收条件', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    const before = svc.state.items[itemId]!;
    const revision = svc.state.project.revision;

    const events = svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: '  pnpm test  ',
      expectedExitCode: 1,
      timeoutMs: 5000,
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('criterion.witness_set');
    expect(events[0]!.payload).toEqual({
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      expectedExitCode: 1,
      timeoutMs: 5000,
      from: null,
    });
    const after = svc.state.items[itemId]!;
    expect(after.version).toBe(before.version);
    expect(after.criteria).toEqual(before.criteria);
    expect(svc.state.project.revision).toBe(revision + 1);
  });

  it('默认期望退出码 0 与默认超时；重复绑定 from 是上一条命令', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);

    const first = svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
    });
    expect(first[0]!.payload).toMatchObject({
      expectedExitCode: 0,
      timeoutMs: WITNESS_DEFAULT_TIMEOUT_MS,
      from: null,
    });

    const second = svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: 'pnpm lint',
    });
    expect(second[0]!.payload).toMatchObject({ command: 'pnpm lint', from: 'pnpm test' });
  });

  it('省略 command 表示清除绑定，from 保留清除前的命令', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
    });

    const cleared = svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
    });
    expect(cleared[0]!.payload).toMatchObject({ command: null, from: 'pnpm test' });
    expect(witnessOf(svc, itemId, criterionId)).toMatchObject({
      command: null,
      expectedExitCode: null,
      timeoutMs: null,
      check: null,
    });
  });

  it('系统节点也支持绑定', () => {
    const svc = makeService();
    const systemId = addNode(svc, svc.state.project.rootId, '系统', { type: 'system' });
    const criterionId = addCriterion(svc, systemId);
    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: systemId,
      criterionId,
      command: 'pnpm test',
    });
    expect(witnessOf(svc, systemId, criterionId).command).toBe('pnpm test');
  });

  it('非法输入显式失败：节点 / 条件不存在、版本、空命令、退出码与超时越界', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    const versionId = addNode(svc, svc.state.project.rootId, '版本', { type: 'version' });

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'set_criterion_witness',
          nodeId: 'missing',
          criterionId,
          command: 'true',
        }),
      ).code,
    ).toBe('NODE_NOT_FOUND');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'set_criterion_witness',
          nodeId: itemId,
          criterionId: 'criterion_missing',
          command: 'true',
        }),
      ).code,
    ).toBe('NODE_NOT_FOUND');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'set_criterion_witness',
          nodeId: versionId,
          criterionId,
          command: 'true',
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'set_criterion_witness',
          nodeId: itemId,
          criterionId,
          command: '   ',
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'set_criterion_witness',
          nodeId: itemId,
          criterionId,
          command: 'x'.repeat(WITNESS_COMMAND_MAX_LENGTH + 1),
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    for (const expectedExitCode of [-1, 256, 1.5]) {
      expect(
        catchDomainError(() =>
          svc.dispatch({
            type: 'set_criterion_witness',
            nodeId: itemId,
            criterionId,
            command: 'true',
            expectedExitCode,
          }),
        ).code,
      ).toBe('INVALID_ARGUMENT');
    }

    for (const timeoutMs of [999, 600001, 1.5]) {
      expect(
        catchDomainError(() =>
          svc.dispatch({
            type: 'set_criterion_witness',
            nodeId: itemId,
            criterionId,
            command: 'true',
            timeoutMs,
          }),
        ).code,
      ).toBe('INVALID_ARGUMENT');
    }
  });
});

describe('见证投影 projectWitnesses', () => {
  it('没有绑定时每条件都是空绑定，按条件 id 固定排序且可重复投影', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const first = addCriterion(svc, itemId, '条件一');
    const second = addCriterion(svc, itemId, '条件二');

    const projected = projectWitnesses(svc.state, itemId);
    expect(projected.map((entry) => entry.criterionId)).toEqual(
      [first, second].sort((a, b) => a.localeCompare(b)),
    );
    for (const entry of projected) {
      expect(entry).toMatchObject({
        command: null,
        expectedExitCode: null,
        timeoutMs: null,
        check: null,
      });
    }
    expect(projectWitnesses(svc.state, itemId)).toEqual(projected);
  });

  it('最新绑定生效；检查只匹配同命令，且取同命令里最新的一条', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      expectedExitCode: 0,
    });

    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });
    expect(witnessOf(svc, itemId, criterionId).check).toMatchObject({
      matched: false,
      exitCode: 1,
    });

    // 不同命令的检查不进入见证结果。
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'pnpm lint',
      exitCode: 0,
    });
    expect(witnessOf(svc, itemId, criterionId).check).toMatchObject({
      matched: false,
      exitCode: 1,
    });

    // 同命令的更新检查覆盖旧检查。
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    expect(witnessOf(svc, itemId, criterionId).check).toMatchObject({
      matched: true,
      exitCode: 0,
    });

    // 重新绑定期望退出码后，matched 按最新绑定重算。
    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      expectedExitCode: 1,
    });
    expect(witnessOf(svc, itemId, criterionId).check).toMatchObject({
      matched: false,
      exitCode: 0,
    });
  });

  it('清除绑定后不再匹配旧检查', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    expect(witnessOf(svc, itemId, criterionId).check).not.toBeNull();

    svc.dispatch({ type: 'set_criterion_witness', nodeId: itemId, criterionId });
    expect(witnessOf(svc, itemId, criterionId)).toMatchObject({ command: null, check: null });
  });

  it('绑定本身不改变 projectChecks 口径', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const criterionId = addCriterion(svc, itemId);
    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
    });
    expect(projectChecks(svc.state, itemId)[0]!.outcome).toBe('none');

    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    expect(projectChecks(svc.state, itemId)[0]!.outcome).toBe('pass');
  });
});

describe('完成门禁：绑定见证必须匹配且通过', () => {
  it('绑定但未运行：拒绝完成，reason 含「见证未运行」与下一条 witness run', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    satisfyCriterion(svc, itemId, criterionId);
    bindWitness(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    const acceptance = svc.acceptanceOf(itemId);
    expect(acceptance.accepted).toBe(false);
    const text = acceptance.reasons.join('；');
    expect(text).toContain('见证未运行');
    expect(text).toContain('witness run');

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: itemId }),
    );
    expect(error.code).toBe('ACCEPTANCE_NOT_MET');
    expect(error.message).toContain('见证未运行');
    expect(error.message).toContain('witness run');
  });

  it('运行失败：退出码不等于期望时拒绝完成，并给出下一条命令', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    satisfyCriterion(svc, itemId, criterionId);
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId, 'pnpm test', 1);
    submitForReview(svc, itemId);

    const acceptance = svc.acceptanceOf(itemId);
    expect(acceptance.accepted).toBe(false);
    const text = acceptance.reasons.join('；');
    expect(text).toContain('见证未通过');
    expect(text).toContain('witness run');

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'complete_node', nodeId: itemId }),
    );
    expect(error.code).toBe('ACCEPTANCE_NOT_MET');

    recordWitnessCheck(svc, itemId, criterionId, 'pnpm test', 0);
    expect(svc.acceptanceOf(itemId).accepted).toBe(true);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('命令不一致：最近检查是别的命令时仍算未运行并拒绝完成', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    satisfyCriterion(svc, itemId, criterionId);
    bindWitness(svc, itemId, criterionId, 'pnpm test');
    recordWitnessCheck(svc, itemId, criterionId, 'pnpm lint', 0);
    submitForReview(svc, itemId);

    const acceptance = svc.acceptanceOf(itemId);
    expect(acceptance.accepted).toBe(false);
    const text = acceptance.reasons.join('；');
    expect(text).toContain('见证未运行');
    expect(text).toContain('命令不一致');
    expect(text).toContain('witness run');
    expect(catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: itemId })).code).toBe(
      'ACCEPTANCE_NOT_MET',
    );
  });

  it('见证通过但条件不是 met：仍按原证据门禁阻断', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    const acceptance = svc.acceptanceOf(itemId);
    expect(acceptance.accepted).toBe(false);
    const text = acceptance.reasons.join('；');
    expect(text).toContain('必要验收条件未满足');
    expect(text).not.toContain('见证未运行');
    expect(text).not.toContain('见证未通过');
    expect(catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: itemId })).code).toBe(
      'ACCEPTANCE_NOT_MET',
    );
  });

  it('见证通过且条件 met：允许完成', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    satisfyCriterion(svc, itemId, criterionId);
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    expect(svc.acceptanceOf(itemId).accepted).toBe(true);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('回归：没有见证绑定时行为不变', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    satisfyCriterion(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    expect(svc.acceptanceOf(itemId).accepted).toBe(true);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('清除绑定后不再参与门禁', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    satisfyCriterion(svc, itemId, criterionId);
    bindWitness(svc, itemId, criterionId);
    svc.dispatch({ type: 'set_criterion_witness', nodeId: itemId, criterionId });
    submitForReview(svc, itemId);

    expect(svc.acceptanceOf(itemId).accepted).toBe(true);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('可选条件即使绑定见证也不阻断完成', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId, '可选条件', false);
    bindWitness(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    expect(svc.acceptanceOf(itemId).accepted).toBe(true);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });
});

describe('见证时效：改动让旧结论过期', () => {
  it('检查后记录改动：见证 stale，完成被阻断；重跑同命令后恢复', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    satisfyCriterion(svc, itemId, criterionId);
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId);
    submitForReview(svc, itemId);

    expect(witnessOf(svc, itemId, criterionId)).toMatchObject({
      staleReason: null,
      check: { matched: true, exitCode: 0, staleReason: null },
    });
    expect(svc.acceptanceOf(itemId).accepted).toBe(true);

    const changeRevision = recordChange(svc, itemId);
    const stale = witnessOf(svc, itemId, criterionId);
    expect(stale.staleReason).toBe('changed_after_check');
    expect(stale.check).toMatchObject({
      matched: true,
      exitCode: 0,
      staleReason: 'changed_after_check',
    });
    expect(stale.check!.revision).toBeLessThan(changeRevision);
    expect(gateOf(svc, itemId, criterionId)).toMatchObject({
      status: 'not_run',
      staleReason: 'changed_after_check',
    });

    const acceptance = svc.acceptanceOf(itemId);
    expect(acceptance.accepted).toBe(false);
    expect(acceptance.reasons.join('；')).toContain('见证未运行');
    expect(
      catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: itemId })).code,
    ).toBe('ACCEPTANCE_NOT_MET');

    recordWitnessCheck(svc, itemId, criterionId);
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBeNull();
    expect(gateOf(svc, itemId, criterionId).status).toBe('passed');
    expect(svc.acceptanceOf(itemId).accepted).toBe(true);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(svc.state.items[itemId]!.status).toBe('completed');
  });

  it('事项重开后旧见证过期；重跑后恢复', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    satisfyCriterion(svc, itemId, criterionId);
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId);
    submitForReview(svc, itemId);
    svc.dispatch({ type: 'complete_node', nodeId: itemId });
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBeNull();

    svc.dispatch({ type: 'reopen_node', nodeId: itemId });
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBe('changed_after_check');
    expect(gateOf(svc, itemId, criterionId).status).toBe('not_run');

    recordWitnessCheck(svc, itemId, criterionId);
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBeNull();
  });

  it('条件重置后旧见证过期；只改 required 不算重置', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId);

    svc.dispatch({ type: 'update_criterion', nodeId: itemId, criterionId, required: false });
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBeNull();

    svc.dispatch({
      type: 'update_criterion',
      nodeId: itemId,
      criterionId,
      description: '新口径',
    });
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBe('changed_after_check');

    recordWitnessCheck(svc, itemId, criterionId);
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBeNull();
  });

  it('其它条件的重置不算本见证过期', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId, '条件一');
    const otherId = addCriterion(svc, itemId, '条件二');
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId);

    svc.dispatch({
      type: 'update_criterion',
      nodeId: itemId,
      criterionId: otherId,
      description: '另一口径',
    });
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBeNull();
  });

  it('没有检查或改动早于检查时不伪造过期', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    bindWitness(svc, itemId, criterionId);

    // 没有检查：未知就是未知。
    expect(witnessOf(svc, itemId, criterionId)).toMatchObject({
      check: null,
      staleReason: null,
    });

    recordChange(svc, itemId);
    recordWitnessCheck(svc, itemId, criterionId);
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBeNull();
  });

  it('按 revision 判断，不依赖事件数组顺序', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    bindWitness(svc, itemId, criterionId);
    recordChange(svc, itemId);
    recordWitnessCheck(svc, itemId, criterionId);

    const fresh = { ...svc.state, events: [...svc.state.events].reverse() };
    expect(projectWitnesses(fresh, itemId)).toEqual(projectWitnesses(svc.state, itemId));
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBeNull();

    recordChange(svc, itemId);
    const stale = { ...svc.state, events: [...svc.state.events].reverse() };
    expect(projectWitnesses(stale, itemId)).toEqual(projectWitnesses(svc.state, itemId));
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBe('changed_after_check');
  });

  it('只影响绑定见证：未绑定条件的检查口径不变', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const boundId = addCriterion(svc, itemId, '已绑定');
    const unboundId = addCriterion(svc, itemId, '未绑定');
    bindWitness(svc, itemId, boundId);
    recordWitnessCheck(svc, itemId, boundId);
    recordWitnessCheck(svc, itemId, unboundId);

    recordChange(svc, itemId);

    expect(projectChecks(svc.state, itemId).map((entry) => entry.outcome)).toEqual([
      'pass',
      'pass',
    ]);
    expect(witnessOf(svc, itemId, boundId).staleReason).toBe('changed_after_check');
    expect(witnessOf(svc, itemId, unboundId)).toMatchObject({
      command: null,
      check: null,
      staleReason: null,
    });
  });

  it('清除绑定后不再显示过期', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId);
    recordChange(svc, itemId);
    expect(witnessOf(svc, itemId, criterionId).staleReason).toBe('changed_after_check');

    svc.dispatch({ type: 'set_criterion_witness', nodeId: itemId, criterionId });
    expect(witnessOf(svc, itemId, criterionId)).toMatchObject({
      command: null,
      check: null,
      staleReason: null,
    });
  });

  it('兼容旧 change.recorded：nodeId 缺失时按 payload.itemId 归属', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '验收事项');
    const criterionId = addCriterion(svc, itemId);
    bindWitness(svc, itemId, criterionId);
    recordWitnessCheck(svc, itemId, criterionId);

    const legacy: DomainEvent = {
      eventId: 'legacy-change',
      projectId: svc.state.project.id,
      nodeId: null,
      actorId: 'legacy-user',
      actorType: 'user',
      type: 'change.recorded',
      projectRevision: svc.revision + 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      payload: {
        itemId,
        commit: 'f'.repeat(40),
        summary: '旧改动记录',
        files: [{ path: 'src/order.ts' }],
      },
      correlationId: null,
      reason: null,
    };
    const state = { ...svc.state, events: [...svc.state.events, legacy] };
    expect(projectWitnesses(state, itemId)[0]!.staleReason).toBe('changed_after_check');
  });
});
