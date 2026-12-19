import { describe, expect, it } from 'vitest';
import {
  WITNESS_COMMAND_MAX_LENGTH,
  WITNESS_DEFAULT_TIMEOUT_MS,
  projectChecks,
  projectWitnesses,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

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
