import { describe, expect, it } from 'vitest';
import {
  WORK_SHIFT_BOUNDARY_STATEMENT,
  WORK_SHIFT_DECISION_CODES,
  WORK_SHIFT_LIMIT,
  WORK_SHIFT_LIMIT_MAX,
  WORK_SHIFT_REASON_CODES,
  WORK_SHIFT_SCHEMA_VERSION,
  WORK_SHIFT_STOP_CODES,
  buildShiftPlan,
  type BuildWorkShiftOptions,
  type ProjectService,
} from '../src/index.js';
import {
  FIXED_START,
  addNode,
  catchDomainError,
  completeLeaf,
  makeService,
  submitForReview,
} from './helpers.js';

function setup(name = '班次项目') {
  const svc = makeService(name);
  const version = addNode(svc, svc.rootId, 'V0.3', { type: 'version' });
  return { svc, version };
}

function build(
  svc: ProjectService,
  ref = 'V0.3',
  options: Partial<BuildWorkShiftOptions> = {},
) {
  return buildShiftPlan(svc.state, ref, {
    generatedAt: FIXED_START,
    now: FIXED_START,
    ...options,
  });
}

function declare(svc: ProjectService, itemId: string, paths: string[]): void {
  svc.dispatch({ type: 'declare_item_paths', itemId, paths, reason: '路径声明' });
}

describe('班次建议 work-shift/v1', () => {
  it('协议版本、边界与 code 表固定：班次是建议，不是锁 / 执行 / 裁决', () => {
    const { svc, version } = setup();
    addNode(svc, version, '占位');
    const plan = build(svc);

    expect(plan.schemaVersion).toBe(WORK_SHIFT_SCHEMA_VERSION);
    expect(WORK_SHIFT_SCHEMA_VERSION).toBe('work-shift/v1');
    expect(plan.boundary).toEqual({
      advisory: true,
      lock: false,
      gate: false,
      statement: WORK_SHIFT_BOUNDARY_STATEMENT,
    });
    expect(WORK_SHIFT_BOUNDARY_STATEMENT).toBe(
      '班次是建议，不是锁；提案不是执行；报告不是裁决。',
    );
    expect(plan.generatedAt).toBe(FIXED_START);
    expect(plan.now).toBe(FIXED_START);
    expect(plan.limit).toBe(WORK_SHIFT_LIMIT);
    expect(WORK_SHIFT_LIMIT_MAX).toBeGreaterThanOrEqual(WORK_SHIFT_LIMIT);
    expect(new Set(WORK_SHIFT_REASON_CODES).size).toBe(WORK_SHIFT_REASON_CODES.length);
    expect(new Set(WORK_SHIFT_DECISION_CODES).size).toBe(WORK_SHIFT_DECISION_CODES.length);
    expect(new Set(WORK_SHIFT_STOP_CODES).size).toBe(WORK_SHIFT_STOP_CODES.length);
  });

  it('版本不存在 / 已删除 / 重名：固定错误码，不静默选一个；按 id 可精确解析', () => {
    const svc = makeService('版本解析');
    const version = addNode(svc, svc.rootId, '唯一版本', { type: 'version' });
    const child = addNode(svc, version, '事项');
    addNode(svc, svc.rootId, '同名', { type: 'version' });
    addNode(svc, svc.rootId, '同名', { type: 'version' });

    expect(catchDomainError(() => build(svc, '不存在')).code).toBe('NODE_NOT_FOUND');
    const duplicate = catchDomainError(() => build(svc, '同名'));
    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.details['candidates']).toHaveLength(2);
    expect(build(svc, version).version.id).toBe(version);
    expect(build(svc, '唯一版本').version.id).toBe(version);

    svc.dispatch({ type: 'delete_node', nodeId: child });
    svc.dispatch({ type: 'delete_node', nodeId: version });
    expect(catchDomainError(() => build(svc, version)).code).toBe('NODE_NOT_FOUND');
  });

  it('--wave 非法或该波不存在：INVALID_ARGUMENT；没有可开工波次：显式 empty，不伪造空班次', () => {
    const { svc, version } = setup();
    addNode(svc, version, '事项 A');
    expect(catchDomainError(() => build(svc, 'V0.3', { wave: 0 })).code).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => build(svc, 'V0.3', { wave: -1 })).code).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => build(svc, 'V0.3', { wave: 2 })).code).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => build(svc, 'V0.3', { wave: 99 })).code).toBe('INVALID_ARGUMENT');

    const emptySvc = makeService('空版本');
    const emptyVersion = addNode(emptySvc, emptySvc.rootId, '空', { type: 'version' });
    completeLeaf(emptySvc, addNode(emptySvc, emptyVersion, '已完成'));
    const plan = build(emptySvc, '空');
    expect(plan.status).toBe('empty');
    expect(plan.shiftId).toBeNull();
    expect(plan.wave).toBeNull();
    expect(plan.shift).toEqual({ entries: [], total: 0, truncated: false });
    expect(plan.stops.entries.map((stop) => stop.code)).toContain('empty');
    expect(plan.stops.entries.find((stop) => stop.code === 'empty')?.message).toContain(
      '没有可开工波次',
    );
    expect(catchDomainError(() => build(emptySvc, '空', { wave: 1 })).code).toBe(
      'INVALID_ARGUMENT',
    );
  });

  it('Demo：8 个事项、共享路径、依赖、已租、review；--wave 1 给出班次 id、成员、冲突、占用与门禁摘要', () => {
    const { svc, version } = setup();
    const sharedA = addNode(svc, version, '共享 A');
    const sharedB = addNode(svc, version, '共享 B');
    const prerequisite = addNode(svc, version, '前置');
    const dependent = addNode(svc, version, '后继');
    const leased = addNode(svc, version, '已租');
    const review = addNode(svc, version, '待审查');
    const plain = addNode(svc, version, '普通');
    const completed = addNode(svc, version, '已完成');

    declare(svc, sharedA, ['packages/core/src']);
    declare(svc, sharedB, ['packages/core/src']);
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: dependent,
    });
    svc.dispatch({ type: 'claim_work', nodeId: leased, session: '会话-1', reason: '开始' });
    submitForReview(svc, review);
    completeLeaf(svc, completed);
    svc.dispatch({
      type: 'add_criterion',
      nodeId: sharedA,
      description: '测试通过',
      required: true,
    });

    const plan = build(svc, 'V0.3', { wave: 1 });
    expect(plan.status).toBe('ready');
    expect(plan.wave).toBe(1);
    expect(plan.shiftId).toBe(`shift:${version}:w1:r${svc.revision}`);
    expect(plan.counts.members).toBe(3);
    expect(plan.shift.entries.map((item) => item.itemId)).toEqual([
      sharedA,
      prerequisite,
      plain,
    ]);

    const conflict = plan.conflicts.entries.find(
      (entry) =>
        entry.kind === 'path_overlap' &&
        entry.itemIds.includes(sharedA) &&
        entry.itemIds.includes(sharedB),
    );
    expect(conflict?.paths).toEqual(['packages/core/src']);

    expect(plan.occupied.total).toBe(1);
    expect(plan.occupied.entries[0]?.itemId).toBe(leased);
    expect(plan.occupied.entries[0]?.lease?.session).toBe('会话-1');
    expect(plan.review.total).toBe(1);
    expect(plan.review.entries[0]?.itemId).toBe(review);
    expect(plan.excluded.total).toBe(1);
    expect(plan.excluded.entries[0]?.itemId).toBe(completed);

    const sharedEntry = plan.shift.entries.find((item) => item.itemId === sharedA)!;
    expect(sharedEntry.gate).toMatchObject({
      criteria: 1,
      required: 1,
      unknown: 1,
      accepted: false,
    });
    expect(sharedEntry.gate.unmetRequired).toHaveLength(1);
    expect(sharedEntry.lease).toBeNull();
    expect(sharedEntry.openRound).toBeNull();
    expect(sharedEntry.contract).toBe('none');
    expect(sharedEntry.contractId).toBeNull();
    expect(sharedEntry.decision).toBe('review');

    const stopCodes = plan.stops.entries.map((stop) => stop.code);
    expect(stopCodes).toEqual(
      expect.arrayContaining(['conflict', 'occupied', 'review_pending', 'acceptance_pending']),
    );
    expect(plan.stops.entries.find((stop) => stop.code === 'occupied')?.itemIds).toContain(
      leased,
    );
  });

  it('同一 revision 输出稳定；不写 state、不产生事件、不改 revision', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');
    addNode(svc, version, 'B');
    const snapshot = JSON.stringify(svc.state);
    const revision = svc.revision;
    const events = svc.state.events.length;

    const first = build(svc, 'V0.3');
    const second = build(svc, 'V0.3');
    expect(first).toEqual(second);
    expect(first.shiftId).toBe(`shift:${version}:w1:r${revision}`);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(events);
    expect(JSON.stringify(svc.state)).toBe(snapshot);
  });

  it('计数按全量，分节按 limit 独立截断；total / truncated 显式', () => {
    const { svc, version } = setup();
    // 5 个成员：一个有依赖、一个有冲突、一个有未满足门禁、两个普通。
    const withDependency = addNode(svc, version, '有依赖');
    const prerequisite = addNode(svc, version, '前置');
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: withDependency,
    });
    const sharedA = addNode(svc, version, '共享 A');
    const sharedB = addNode(svc, version, '共享 B');
    declare(svc, sharedA, ['src/a']);
    declare(svc, sharedB, ['src/a']);
    const gated = addNode(svc, version, '有门禁');
    svc.dispatch({
      type: 'add_criterion',
      nodeId: gated,
      description: '必须通过',
      required: true,
    });
    addNode(svc, version, '普通');

    const plan = build(svc, 'V0.3', { wave: 1, limit: 2 });
    expect(plan.limit).toBe(2);
    expect(plan.counts.members).toBe(plan.shift.total);
    expect(plan.shift.total).toBeGreaterThan(2);
    expect(plan.shift.entries).toHaveLength(2);
    expect(plan.shift.truncated).toBe(true);
    expect(plan.waves[0]!.total).toBeGreaterThan(2);
    expect(plan.waves[0]!.items).toHaveLength(2);
    expect(plan.waves[0]!.truncated).toBe(true);
    expect(plan.reasons.total).toBeGreaterThan(2);
    expect(plan.reasons.entries).toHaveLength(2);
    expect(plan.reasons.truncated).toBe(true);
    expect(plan.counts.assignable).toBeGreaterThanOrEqual(plan.counts.members);
    expect(catchDomainError(() => build(svc, 'V0.3', { limit: 0 })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() => build(svc, 'V0.3', { limit: WORK_SHIFT_LIMIT_MAX + 1 })).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('now 只影响租约过期判断；缺省等于 generatedAt，不读系统时钟', () => {
    const { svc, version } = setup();
    const leased = addNode(svc, version, '已租');
    svc.dispatch({
      type: 'claim_work',
      nodeId: leased,
      session: '会话-1',
      ttlMinutes: 5,
      reason: '开始',
    });
    const atStart = build(svc, 'V0.3');
    expect(atStart.now).toBe(FIXED_START);
    expect(atStart.occupied.total).toBe(1);

    const later = '2026-11-24T10:00:00.000Z';
    const expired = build(svc, 'V0.3', { now: later });
    expect(expired.generatedAt).toBe(FIXED_START);
    expect(expired.now).toBe(later);
    expect(expired.occupied.total).toBe(0);
    expect(expired.waves[0]?.items.map((item) => item.itemId)).toContain(leased);
  });
});
