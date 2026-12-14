import { describe, expect, it } from 'vitest';
import {
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  simulatePlan,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, makeService } from './helpers.js';

function planContext() {
  return createSystemContext({
    ids: createSequentialIds(100),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'planner', type: 'agent' },
  });
}

describe('simulatePlan 批量预演', () => {
  it('成功链按顺序执行，revision 逐条递增', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '已有事项');
    const state = svc.state;
    const start = state.project.revision;
    const commands: Command[] = [
      { type: 'change_status', nodeId: itemId, to: 'in_progress' },
      { type: 'set_progress', nodeId: itemId, value: 0.4 },
      { type: 'create_node', parentId: svc.rootId, input: { name: '计划新增' } },
    ];

    const result = simulatePlan(state, commands, planContext());

    expect(result.ok).toBe(true);
    expect(result.failure).toBeNull();
    expect(result.startRevision).toBe(start);
    expect(result.finalRevision).toBe(start + 3);
    expect(result.steps.map((step) => step.type)).toEqual([
      'change_status',
      'set_progress',
      'create_node',
    ]);
    expect(result.steps.map((step) => step.revision)).toEqual([start + 1, start + 2, start + 3]);
    expect(result.state.items[itemId]!.status).toBe('in_progress');
    expect(result.state.items[itemId]!.measuredProgress).toBe(0.4);
    expect(Object.values(result.state.items).some((item) => item.name === '计划新增')).toBe(true);

    // 纯函数：原状态不被修改。
    expect(state.project.revision).toBe(start);
    expect(state.items[itemId]!.status).not.toBe('in_progress');
    expect(Object.values(state.items).some((item) => item.name === '计划新增')).toBe(false);
  });

  it('第二步失败时停在失败点，并返回索引、类型与消息', () => {
    const svc = makeService();
    const state = svc.state;
    const start = state.project.revision;
    const commands: Command[] = [
      { type: 'create_node', parentId: svc.rootId, input: { name: '第一条' } },
      { type: 'set_progress', nodeId: 'missing-item', value: 0.5 },
      { type: 'create_node', parentId: svc.rootId, input: { name: '第三条' } },
    ];

    const result = simulatePlan(state, commands, planContext());

    expect(result.ok).toBe(false);
    expect(result.failure).not.toBeNull();
    expect(result.failure!.index).toBe(1);
    expect(result.failure!.type).toBe('set_progress');
    expect(result.failure!.code).toBe('NODE_NOT_FOUND');
    expect(result.failure!.message).toContain('missing-item');
    expect(result.steps).toHaveLength(1);
    expect(result.finalRevision).toBe(start + 1);
    expect(Object.values(result.state.items).some((item) => item.name === '第一条')).toBe(true);
    expect(Object.values(result.state.items).some((item) => item.name === '第三条')).toBe(false);
    expect(state.project.revision).toBe(start);
  });

  it('每条命令的事件与 revision 同批，最终状态保留完整事件', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '已有事项');
    const state = svc.state;
    const start = state.project.revision;
    const commands: Command[] = [
      { type: 'create_node', parentId: svc.rootId, input: { name: 'A' } },
      { type: 'create_node', parentId: svc.rootId, input: { name: 'B' } },
      { type: 'change_status', nodeId: itemId, to: 'in_progress' },
    ];

    const result = simulatePlan(state, commands, planContext());

    expect(result.ok).toBe(true);
    for (const [offset, step] of result.steps.entries()) {
      expect(step.revision).toBe(start + offset + 1);
      expect(step.events.length).toBeGreaterThan(0);
      for (const event of step.events) {
        expect(event.projectRevision).toBe(step.revision);
      }
      const persisted = result.state.events.filter(
        (event) => event.projectRevision === step.revision,
      );
      expect(persisted.map((event) => event.type)).toEqual(step.events.map((event) => event.type));
      expect(persisted.map((event) => event.nodeId)).toEqual(
        step.events.map((event) => event.nodeId),
      );
    }
    expect(result.state.events).toHaveLength(state.events.length + 3);
    expect(result.state.project.revision).toBe(start + 3);
  });
});
