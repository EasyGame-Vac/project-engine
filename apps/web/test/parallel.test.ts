import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  buildWorkParallel,
  createSequentialIds,
  createSteppingClock,
  type NewNodeInput,
} from '@project-engine/core';
import {
  PARALLEL_READ_ONLY_NOTE,
  WORK_PARALLEL_CONFLICT_LABEL,
  parallelEmptyState,
  parallelProjectionView,
  parallelTruncations,
  parallelUnknownFootprint,
  parallelView,
  parallelWaveView,
} from '../src/pages/parallel';

/**
 * 并行开工视图测试：前半段用真实 core 投影验证「页面只转发」，
 * 后半段覆盖空版本 / 全部被占用 / 未知足迹 / 显式截断等明确状态。
 */

const FIXED_START = '2026-12-01T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T5 并行开工', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function addNode(
  svc: ProjectService,
  parentId: string,
  name: string,
  input: Partial<NewNodeInput> = {},
): string {
  const events = svc.dispatch({
    type: 'create_node',
    parentId,
    input: { name, ...input },
  });
  const created = events.find(
    (event) =>
      event.type === 'item.created' ||
      event.type === 'version.created' ||
      event.type === 'system.created',
  );
  if (!created || created.nodeId === null) throw new Error(`缺少创建事件：${name}`);
  return created.nodeId;
}

function setup(name = 'V0.1') {
  const svc = makeService();
  const version = addNode(svc, svc.rootId, name, { type: 'version' });
  return { svc, version };
}

function build(
  svc: ProjectService,
  version: string,
  options: { limit?: number } = {},
) {
  return parallelView(svc.state, version, {
    generatedAt: FIXED_START,
    now: FIXED_START,
    ...options,
  });
}

describe('并行开工视图：只转发 work-parallel/v1', () => {
  it('空版本：显式空态，不伪装成可开工', () => {
    const { svc, version } = setup();
    const view = build(svc, version);

    expect(view.waves).toEqual([]);
    expect(view.counts.leaves).toBe(0);
    expect(view.empty).toEqual({
      kind: 'empty_version',
      title: '空版本',
      detail: '版本子树内没有未删除叶子事项，没有可安排的并行工作。',
    });
    expect(view.unknownFootprint.text).toContain('没有可开工事项');
    expect(view.countsSummary).toContain('叶子 0');
    expect(view.boundaryStatement).toContain('不是锁');
  });

  it('全部被占用：租约与开放回合都进 occupied，空态明确说明', () => {
    const { svc, version } = setup('V0.2');
    const leased = addNode(svc, version, '已租事项');
    const roundItem = addNode(svc, version, '开放回合');
    svc.dispatch({ type: 'claim_work', nodeId: leased, session: '会话-1', reason: '开始' });
    svc.dispatch({ type: 'open_round', itemId: roundItem, intent: '排查', reason: '开始' });

    const view = build(svc, version);
    expect(view.waves).toEqual([]);
    expect(view.empty?.kind).toBe('all_occupied');
    expect(view.empty?.detail).toContain('2 个叶子事项');
    expect(view.occupied.entries).toHaveLength(2);

    const leaseEntry = view.occupied.entries.find((entry) => entry.itemId === leased)!;
    expect(leaseEntry.leaseText).toContain('会话-1');
    expect(leaseEntry.leaseText).toContain('到期');
    expect(leaseEntry.assignable).toBe(false);

    const roundEntry = view.occupied.entries.find((entry) => entry.itemId === roundItem)!;
    expect(roundEntry.roundText).toContain('回合');
    expect(roundEntry.roundText).toContain('排查');
  });

  it('按波次分组保留 core 顺序：依赖把事项推到更晚波次', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, 'A 前置');
    const second = addNode(svc, version, 'B 依赖 A');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: first, dependentId: second });

    const view = build(svc, version);
    expect(view.waves.map((wave) => wave.wave)).toEqual([1, 2]);
    expect(view.waves[0]!.items.map((item) => item.itemId)).toEqual([first]);
    expect(view.waves[1]!.items[0]!.itemId).toBe(second);
    expect(view.waves[1]!.items[0]!.dependsOn).toEqual([first]);
    expect(view.waves[1]!.items[0]!.pathsText).toContain('未声明');
  });

  it('未知足迹：同系统冲突与跨系统提示都直接来自投影', () => {
    const { svc, version } = setup();
    const system = addNode(svc, version, '系统', { type: 'system' });
    const sameA = addNode(svc, version, '同系统 A');
    const sameB = addNode(svc, version, '同系统 B');
    svc.dispatch({ type: 'link_system', nodeId: sameA, systemId: system });
    svc.dispatch({ type: 'link_system', nodeId: sameB, systemId: system });
    const crossA = addNode(svc, version, '跨系统 A');
    const crossB = addNode(svc, version, '跨系统 B');

    const view = build(svc, version);
    expect(view.unknownFootprint.undeclared.map((item) => item.itemId).sort()).toEqual(
      [crossA, crossB, sameA, sameB].sort(),
    );
    expect(view.unknownFootprint.crossSystem.length).toBeGreaterThan(0);
    expect(view.unknownFootprint.crossSystem[0]!.label).toBe(
      '未知足迹 · 跨系统仅提示',
    );
    expect(view.unknownFootprint.text).toContain('未声明路径');

    const unknownConflict = view.conflicts.entries.find(
      (conflict) => conflict.kind === 'unknown_footprint',
    );
    expect(unknownConflict).toBeDefined();
    expect(unknownConflict!.kindLabel).toBe(
      WORK_PARALLEL_CONFLICT_LABEL.unknown_footprint,
    );
  });

  it('显式截断：波次与分节都复述 total / truncated，计数仍是全量', () => {
    const { svc, version } = setup();
    const leasedA = addNode(svc, version, 'A');
    const leasedB = addNode(svc, version, 'B');
    addNode(svc, version, 'C');
    svc.dispatch({ type: 'claim_work', nodeId: leasedA, reason: '开始' });
    svc.dispatch({ type: 'claim_work', nodeId: leasedB, reason: '开始' });

    const view = build(svc, version, { limit: 1 });
    expect(view.limit).toBe(1);
    // occupied 只有 1 条可见，但 total / counts 仍是全量。
    expect(view.counts.occupied).toBe(2);
    expect(view.occupied).toMatchObject({ total: 2, kept: 1, truncated: true });
    expect(view.occupied.truncationText).toContain('1/2');
    expect(view.truncations.map((entry) => entry.key)).toContain('occupied');

    // 波次 1 有 1 个可开工事项，未被截断；投影里的波次合计来自 core。
    expect(view.counts.assignable).toBe(1);
    expect(view.waves).toHaveLength(1);
    expect(view.waves[0]!.truncated).toBe(false);
    expect(view.waves[0]!.truncationText).toBeNull();
  });

  it('波次截断：limit 只截断展示，counts 仍统计全部可开工事项', () => {
    const { svc, version } = setup();
    for (const name of ['A', 'B', 'C']) addNode(svc, version, name);

    const view = build(svc, version, { limit: 1 });
    expect(view.counts.assignable).toBe(3);
    expect(view.waves).toHaveLength(1);
    expect(view.waves[0]).toMatchObject({ wave: 1, total: 3, kept: 1, truncated: true });
    expect(view.waves[0]!.truncationText).toContain('1/3');
    expect(view.truncations.map((entry) => entry.key)).toContain('wave:1');
  });

  it('只转发投影：波次编号、成员、计数与冲突和 buildWorkParallel 完全一致', () => {
    const { svc, version } = setup();
    const left = addNode(svc, version, '共享目录 A');
    const right = addNode(svc, version, '共享目录 B');
    svc.dispatch({
      type: 'declare_item_paths',
      itemId: left,
      paths: ['apps/web'],
      reason: '路径声明',
    });
    svc.dispatch({
      type: 'declare_item_paths',
      itemId: right,
      paths: ['apps/web/src'],
      reason: '路径声明',
    });

    const projection = buildWorkParallel(svc.state, version, {
      generatedAt: FIXED_START,
      now: FIXED_START,
    });
    const view = parallelProjectionView(projection);

    expect(view.counts).toEqual(projection.counts);
    expect(
      view.waves.map((wave) => ({
        wave: wave.wave,
        total: wave.total,
        kept: wave.kept,
        truncated: wave.truncated,
        ids: wave.items.map((item) => item.itemId),
      })),
    ).toEqual(
      projection.waves.map((wave) => ({
        wave: wave.wave,
        total: wave.total,
        kept: wave.items.length,
        truncated: wave.truncated,
        ids: wave.items.map((item) => item.itemId),
      })),
    );
    expect(view.conflicts.entries.map((conflict) => conflict.itemIds)).toEqual(
      projection.conflicts.entries.map((conflict) => conflict.itemIds),
    );
    expect(view.conflicts.entries[0]!.pathsText).toBe('apps/web');
    expect(parallelWaveView(projection.waves[0]!).items.map((item) => item.itemId)).toEqual(
      projection.waves[0]!.items.map((item) => item.itemId),
    );
    expect(parallelUnknownFootprint(projection).empty).toBe(true);
    expect(parallelTruncations(projection)).toEqual([]);
    expect(parallelEmptyState(projection)).toBeNull();
  });

  it('只读：视图不携带命令，也不提供认领 / 交还 / 批准 / 应用入口', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');
    const view = build(svc, version);

    expect(PARALLEL_READ_ONLY_NOTE).toContain('只读');
    expect(PARALLEL_READ_ONLY_NOTE).toContain('不是锁');
    const item = view.waves[0]!.items[0]!;
    expect(item).not.toHaveProperty('command');
    expect(item).not.toHaveProperty('apply');
    expect(JSON.stringify(view)).not.toMatch(
      /"(type|command)":"(claim_work|release_work|record_delivery|apply_)"/,
    );
  });
});
