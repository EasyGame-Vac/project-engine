import { describe, expect, it } from 'vitest';
import {
  buildIntakeContext,
  checkPlan,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  draftPlanFor,
  simulatePlan,
  type Command,
  type IntakeContext,
  type PlanCheckFinding,
  type PlanDiff,
  type PlanDiffCollection,
  type PlanDiffEntry,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

function planContext() {
  return createSystemContext({
    ids: createSequentialIds(100),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'planner', type: 'agent' },
  });
}

function groupOf(diff: PlanDiff, collection: PlanDiffCollection) {
  return diff.groups.find((group) => group.collection === collection);
}

function fieldOf(entry: PlanDiffEntry, field: string) {
  return entry.fields.find((change) => change.field === field);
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

describe('变更集 diff', () => {
  it('新建事项出现在 items.added，并带事实摘要', () => {
    const svc = makeService();
    const result = simulatePlan(
      svc.state,
      [{ type: 'create_node', parentId: svc.rootId, input: { name: '新增事项', type: 'bug' } }],
      planContext(),
    );

    expect(result.ok).toBe(true);
    const items = groupOf(result.diff, 'items');
    expect(items?.added).toHaveLength(1);
    const entry = items!.added[0]!;
    expect(entry.kind).toBe('added');
    expect(entry.label).toBe('新增事项');
    expect(fieldOf(entry, 'type')?.after).toBe('bug');
    expect(fieldOf(entry, 'status')?.after).toBe('not_started');
    expect(result.diff.summary).toEqual({ added: 1, updated: 0, removed: 0 });
  });

  it('状态变化只记录 status，不混入派生进度/验收/阻塞', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '已有事项');
    const result = simulatePlan(
      svc.state,
      [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
      planContext(),
    );

    const items = groupOf(result.diff, 'items');
    expect(items?.updated).toHaveLength(1);
    const entry = items!.updated[0]!;
    expect(entry.id).toBe(itemId);
    expect(entry.fields.map((change) => change.field)).toEqual(['status']);
    expect(fieldOf(entry, 'status')).toMatchObject({ before: 'not_started', after: 'in_progress' });
    for (const derived of ['progress', 'acceptance', 'blockedBy', 'ready']) {
      expect(fieldOf(entry, derived)).toBeUndefined();
    }
  });

  it('验收条件变化记录 criteria 的 before/after', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待验收事项');
    const result = simulatePlan(
      svc.state,
      [{ type: 'add_criterion', nodeId: itemId, description: '必须通过测试' }],
      planContext(),
    );

    const entry = groupOf(result.diff, 'items')!.updated[0]!;
    expect(entry.id).toBe(itemId);
    const criteria = fieldOf(entry, 'criteria');
    expect(criteria?.before).toEqual([]);
    expect(criteria?.after).toMatchObject([
      { description: '必须通过测试', required: true, status: 'unknown' },
    ]);
  });

  it('依赖边按 from->to 匹配，新增与移除分别归入 added / removed', () => {
    const svc = makeService();
    const first = addNode(svc, svc.rootId, '前置');
    const second = addNode(svc, svc.rootId, '后续');
    const added = simulatePlan(
      svc.state,
      [{ type: 'add_dependency', prerequisiteId: first, dependentId: second }],
      planContext(),
    );

    const edgeId = `${first}->${second}`;
    const addedGroup = groupOf(added.diff, 'dependencies');
    expect(addedGroup?.added.map((entry) => entry.id)).toEqual([edgeId]);
    expect(addedGroup?.added[0]!.label).toBe(`${first} → ${second}`);

    const removed = simulatePlan(
      added.state,
      [{ type: 'remove_dependency', prerequisiteId: first, dependentId: second }],
      planContext(),
    );
    const removedGroup = groupOf(removed.diff, 'dependencies');
    expect(removedGroup?.removed.map((entry) => entry.id)).toEqual([edgeId]);
    expect(removedGroup?.added).toEqual([]);
  });

  it('目标挂载体现为 goals.updated 的 itemIds 变化', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '关联事项');
    svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '目标内容',
      scope: 'version',
      versionId: svc.rootId,
    });
    const goalId = Object.keys(svc.state.goals)[0]!;

    const result = simulatePlan(
      svc.state,
      [{ type: 'link_goal_item', goalId, nodeId: itemId }],
      planContext(),
    );

    const goals = groupOf(result.diff, 'goals');
    expect(goals?.updated).toHaveLength(1);
    const entry = goals!.updated[0]!;
    expect(entry.id).toBe(goalId);
    expect(fieldOf(entry, 'itemIds')).toMatchObject({ before: [], after: [itemId] });
  });

  it('取消显示 status=cancelled，删除显示 deletedAt', () => {
    const svc = makeService();
    const cancelledId = addNode(svc, svc.rootId, '要取消的事项');
    const cancelled = simulatePlan(
      svc.state,
      [{ type: 'cancel_node', nodeId: cancelledId, reason: '方向调整' }],
      planContext(),
    );
    const cancelEntry = groupOf(cancelled.diff, 'items')!.updated[0]!;
    expect(cancelEntry.id).toBe(cancelledId);
    expect(fieldOf(cancelEntry, 'status')).toMatchObject({
      before: 'not_started',
      after: 'cancelled',
    });

    const deletedId = addNode(svc, svc.rootId, '要删除的事项');
    const deleted = simulatePlan(
      svc.state,
      [{ type: 'delete_node', nodeId: deletedId }],
      planContext(),
    );
    const deleteEntry = groupOf(deleted.diff, 'items')!.updated[0]!;
    expect(deleteEntry.id).toBe(deletedId);
    expect(fieldOf(deleteEntry, 'deletedAt')?.before).toBeNull();
    expect(fieldOf(deleteEntry, 'deletedAt')?.after).toBe('2026-11-24T09:00:00.000Z');
  });

  it('相同 state + 相同 plan 连续两次输出完全一致', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '基准事项');
    const commands: Command[] = [
      { type: 'change_status', nodeId: itemId, to: 'in_progress' },
      { type: 'create_node', parentId: svc.rootId, input: { name: '新增事项' } },
      { type: 'add_criterion', nodeId: itemId, description: '稳定输出' },
    ];

    const first = simulatePlan(svc.state, commands, planContext());
    const second = simulatePlan(svc.state, commands, planContext());

    expect(second.diff).toEqual(first.diff);
    expect(JSON.stringify(second.diff)).toBe(JSON.stringify(first.diff));
  });

  it('纯进度命令不算实体变更', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '上报进度');
    const result = simulatePlan(
      svc.state,
      [{ type: 'set_progress', nodeId: itemId, value: 0.5 }],
      planContext(),
    );

    expect(result.state.items[itemId]!.measuredProgress).toBe(0.5);
    expect(result.diff.groups).toEqual([]);
    expect(result.diff.summary).toEqual({ added: 0, updated: 0, removed: 0 });
  });
});

describe('变更集审计元信息', () => {
  function planContextWith(
    plan: { id: string; reason: string | null },
    correlationId = 'req-1',
  ) {
    return createSystemContext({
      ids: createSequentialIds(100),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'planner', type: 'agent' },
      correlationId,
      plan,
    });
  }

  it('plan 元信息写入每条事件的 payload 保留键，并把 correlationId 改为 plan:<id>', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '已有事项');
    const plan = { id: 'p-1', reason: '推进事项' };
    const result = simulatePlan(
      svc.state,
      [
        { type: 'change_status', nodeId: itemId, to: 'in_progress' },
        { type: 'set_progress', nodeId: itemId, value: 0.5 },
      ],
      planContextWith(plan),
    );

    expect(result.plan).toEqual(plan);
    const generated = result.state.events.slice(svc.state.events.length);
    expect(generated.length).toBeGreaterThan(0);
    for (const event of generated) {
      expect(event.payload.plan).toEqual(plan);
      expect(event.correlationId).toBe('plan:p-1');
    }
    // 同一变更集内多条命令共用 planId，不会被当成重复。
    expect(new Set(generated.map((event) => (event.payload.plan as { id: string }).id))).toEqual(
      new Set(['p-1']),
    );
  });

  it('不带 plan 元信息时保持原 correlationId 与 payload', () => {
    const svc = makeService();
    const result = simulatePlan(
      svc.state,
      [{ type: 'create_node', parentId: svc.rootId, input: { name: '普通命令' } }],
      createSystemContext({
        ids: createSequentialIds(100),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
        correlationId: 'req-9',
      }),
    );

    expect(result.plan).toBeNull();
    const event = result.state.events.at(-1)!;
    expect(event.correlationId).toBe('req-9');
    expect('plan' in event.payload).toBe(false);
  });

  it('重复 planId 在执行任何命令前被明确拒绝', () => {
    const svc = makeService();
    const first = simulatePlan(
      svc.state,
      [{ type: 'create_node', parentId: svc.rootId, input: { name: '第一次' } }],
      planContextWith({ id: 'p-dup', reason: '第一次应用' }),
    );

    const error = catchDomainError(() =>
      simulatePlan(
        first.state,
        [{ type: 'create_node', parentId: svc.rootId, input: { name: '第二次' } }],
        planContextWith({ id: 'p-dup', reason: '重复应用' }),
      ),
    );
    expect(error.code).toBe('DUPLICATE');
    expect(error.details.planId).toBe('p-dup');
  });
});

describe('checkPlan 变更集审查', () => {
  function checkContext(plan?: { id: string; reason: string | null }) {
    return createSystemContext({
      ids: createSequentialIds(100),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'checker', type: 'agent' },
      ...(plan ? { plan } : {}),
    });
  }

  function codes(findings: readonly PlanCheckFinding[]): string[] {
    return findings.map((finding) => finding.code);
  }

  it('干净计划没有 finding', () => {
    const svc = makeService();
    const target = addNode(svc, svc.rootId, '目标事项');

    const findings = checkPlan(
      svc.state,
      [
        { type: 'create_node', parentId: target, input: { name: '子事项' } },
        { type: 'add_criterion', nodeId: target, description: '可度量' },
      ],
      checkContext(),
      { target, expectedRevision: svc.state.project.revision },
    );

    expect(findings).toEqual([]);
  });

  it('空计划报告 empty_plan', () => {
    const svc = makeService();
    const findings = checkPlan(svc.state, [], checkContext(), {
      expectedRevision: svc.state.project.revision,
    });

    expect(codes(findings)).toEqual(['empty_plan']);
    expect(findings[0]!.severity).toBe('blocking');
  });

  it('超过 50 条报告 too_many_commands', () => {
    const svc = makeService();
    const commands: Command[] = Array.from(
      { length: 51 },
      (_, index): Command => ({
        type: 'create_node',
        parentId: svc.rootId,
        input: { name: `批量 ${index}` },
      }),
    );

    const findings = checkPlan(svc.state, commands, checkContext(), {
      expectedRevision: svc.state.project.revision,
    });

    expect(codes(findings)).toEqual(['too_many_commands']);
  });

  it('预演失败带第 N 条与错误码', () => {
    const svc = makeService();
    const findings = checkPlan(
      svc.state,
      [
        { type: 'create_node', parentId: svc.rootId, input: { name: '第一条' } },
        { type: 'set_progress', nodeId: 'missing-item', value: 0.5 },
      ],
      checkContext(),
      { expectedRevision: svc.state.project.revision },
    );

    expect(findings).toHaveLength(1);
    const finding = findings[0]!;
    expect(finding.code).toBe('simulation_failed');
    expect(finding.severity).toBe('blocking');
    expect(finding.commandIndex).toBe(1);
    expect(finding.message).toContain('第 2 条');
    expect(finding.message).toContain('NODE_NOT_FOUND');
  });

  it('未声明基线是 warning，过期基线是 blocking', () => {
    const svc = makeService();
    const command: Command = {
      type: 'create_node',
      parentId: svc.rootId,
      input: { name: '新增' },
    };

    const missing = checkPlan(svc.state, [command], checkContext());
    expect(codes(missing)).toEqual(['baseline_missing']);
    expect(missing[0]!.severity).toBe('warning');

    const stale = checkPlan(svc.state, [command], checkContext(), {
      expectedRevision: svc.state.project.revision + 1,
    });
    expect(codes(stale)).toEqual(['baseline_stale']);
    expect(stale[0]!.severity).toBe('blocking');
  });

  it('已存在的 planId 报告 duplicate_plan_id，不重复报预演失败', () => {
    const svc = makeService();
    const first = simulatePlan(
      svc.state,
      [{ type: 'create_node', parentId: svc.rootId, input: { name: '第一次' } }],
      checkContext({ id: 'p-dup', reason: '第一次应用' }),
    );

    const findings = checkPlan(
      first.state,
      [{ type: 'create_node', parentId: svc.rootId, input: { name: '第二次' } }],
      checkContext({ id: 'p-dup', reason: '重复应用' }),
      { expectedRevision: first.state.project.revision },
    );

    expect(codes(findings)).toEqual(['duplicate_plan_id']);
  });

  it('有 planId 没 reason 报告 plan_reason_missing', () => {
    const svc = makeService();
    const findings = checkPlan(
      svc.state,
      [{ type: 'create_node', parentId: svc.rootId, input: { name: '新增' } }],
      checkContext({ id: 'p-no-reason', reason: null }),
      { expectedRevision: svc.state.project.revision },
    );

    expect(codes(findings)).toEqual(['plan_reason_missing']);
    expect(findings[0]!.severity).toBe('warning');
  });

  it('TODO: 占位报告 todo_placeholder', () => {
    const svc = makeService();
    const findings = checkPlan(
      svc.state,
      [
        {
          type: 'create_node',
          parentId: svc.rootId,
          input: { name: 'TODO: 事项名称', metadata: { todo: true } },
        },
      ],
      checkContext(),
      { expectedRevision: svc.state.project.revision },
    );

    expect(codes(findings)).toEqual(['todo_placeholder']);
    expect(findings[0]!.commandIndex).toBe(0);
  });

  it('不可逆命令报告 irreversible_command', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '要取消的事项');

    const findings = checkPlan(
      svc.state,
      [{ type: 'cancel_node', nodeId: item, reason: '方向调整' }],
      checkContext(),
      { expectedRevision: svc.state.project.revision },
    );

    expect(codes(findings)).toEqual(['irreversible_command']);
    expect(findings[0]!.entityId).toBe(item);
  });

  it('越界只在给定 target 时报告', () => {
    const svc = makeService();
    const target = addNode(svc, svc.rootId, '目标事项');
    const other = addNode(svc, svc.rootId, '无关事项');
    const commands: Command[] = [
      { type: 'update_node', nodeId: other, patch: { name: '无关事项改名' } },
    ];

    const withoutTarget = checkPlan(svc.state, commands, checkContext(), {
      expectedRevision: svc.state.project.revision,
    });
    expect(withoutTarget).toEqual([]);

    const withTarget = checkPlan(svc.state, commands, checkContext(), {
      target,
      expectedRevision: svc.state.project.revision,
    });
    expect(codes(withTarget)).toEqual(['out_of_scope']);
    expect(withTarget[0]!.entityId).toBe(other);
    expect(withTarget[0]!.severity).toBe('blocking');
  });

  it('目标后代与关联系统不算越界', () => {
    const svc = makeService();
    const target = addNode(svc, svc.rootId, '目标事项');
    const child = addNode(svc, target, '子事项');
    svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name: '支付系统', type: 'system' },
    });
    const system = Object.values(svc.state.systems).find((record) => record.name === '支付系统')!;
    svc.dispatch({ type: 'link_system', nodeId: child, systemId: system.id });

    const findings = checkPlan(
      svc.state,
      [
        { type: 'update_node', nodeId: child, patch: { name: '子事项改名' } },
        { type: 'update_node', nodeId: system.id, patch: { name: '支付系统改名' } },
      ],
      checkContext(),
      { target, expectedRevision: svc.state.project.revision },
    );

    expect(findings).toEqual([]);
  });

  it('共享维度越界给 warning 而不是 blocking', () => {
    const svc = makeService();
    const target = addNode(svc, svc.rootId, '目标事项');
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '版本目标内容',
      scope: 'version',
      versionId: svc.rootId,
    });
    const goalId = Object.keys(svc.state.goals)[0]!;

    const findings = checkPlan(
      svc.state,
      [{ type: 'update_goal', goalId, patch: { name: '版本目标改名' } }],
      checkContext(),
      { target, expectedRevision: svc.state.project.revision },
    );

    expect(codes(findings)).toEqual(['out_of_scope']);
    expect(findings[0]!.severity).toBe('warning');
  });

  it('blocking 在前，同一严重度按规则顺序', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '要取消的事项');

    const findings = checkPlan(
      svc.state,
      [
        { type: 'cancel_node', nodeId: item, reason: '方向调整' },
        { type: 'create_node', parentId: svc.rootId, input: { name: 'TODO: 后一条' } },
      ],
      checkContext({ id: 'p-order', reason: null }),
      { expectedRevision: svc.state.project.revision },
    );

    expect(codes(findings)).toEqual([
      'todo_placeholder',
      'irreversible_command',
      'plan_reason_missing',
    ]);
  });

  function intentOf(svc: ReturnType<typeof makeService>, text: string): IntakeContext {
    return buildIntakeContext(svc.state, text, { generatedAt: FIXED_START });
  }

  function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
    return addNode(svc, svc.rootId, name, { type: 'version' });
  }

  it('意图与预演 diff 无交集报告 intent_no_target', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1 登录');
    const v2 = addVersion(svc, 'V2 支付');
    const login = addNode(svc, v1, '登录功能');
    const payment = addNode(svc, v2, '支付功能');
    const intent = intentOf(svc, '登录功能');

    const outside = checkPlan(
      svc.state,
      [{ type: 'update_node', nodeId: payment, patch: { name: '支付功能改名' } }],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    expect(codes(outside)).toContain('intent_no_target');
    expect(outside.find((finding) => finding.code === 'intent_no_target')!.entityId).toBe(
      intent.entities[0]!.id,
    );

    const inside = checkPlan(
      svc.state,
      [{ type: 'update_node', nodeId: login, patch: { name: '登录功能改名' } }],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    expect(codes(inside)).not.toContain('intent_no_target');
  });

  it('新增 / 修改事项没有必要的验收条件报告 intent_no_acceptance', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1 登录');
    const login = addNode(svc, v1, '登录功能');
    const intent = intentOf(svc, '登录功能');

    const missing = checkPlan(
      svc.state,
      [{ type: 'update_node', nodeId: login, patch: { name: '登录功能改名' } }],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    const finding = missing.find((entry) => entry.code === 'intent_no_acceptance')!;
    expect(finding.severity).toBe('blocking');
    expect(finding.commandIndex).toBe(0);
    expect(finding.entityId).toBe(login);
    expect(finding.message).toContain('验收条件');

    const covered = checkPlan(
      svc.state,
      [
        { type: 'add_criterion', nodeId: login, description: '登录可用' },
        { type: 'update_node', nodeId: login, patch: { name: '登录功能改名' } },
      ],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    expect(codes(covered)).not.toContain('intent_no_acceptance');
  });

  it('命中的版本目标未被计划触及报告 intent_uncovered_goal', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1 登录');
    const login = addNode(svc, v1, '登录功能');
    const other = addNode(svc, v1, '支付功能');
    svc.dispatch({
      type: 'create_goal',
      name: '登录目标',
      content: '完成登录',
      scope: 'version',
      versionId: v1,
      itemIds: [login],
    });
    const goalId = Object.values(svc.state.goals).find((goal) => goal.name === '登录目标')!.id;
    const intent = intentOf(svc, '登录目标');

    const untouched = checkPlan(
      svc.state,
      [{ type: 'update_node', nodeId: other, patch: { name: '支付功能改名' } }],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    expect(codes(untouched)).toContain('intent_uncovered_goal');
    expect(
      untouched.find((finding) => finding.code === 'intent_uncovered_goal')!.entityId,
    ).toBe(goalId);
    expect(
      untouched.find((finding) => finding.code === 'intent_uncovered_goal')!.severity,
    ).toBe('warning');

    const touched = checkPlan(
      svc.state,
      [{ type: 'update_node', nodeId: login, patch: { name: '登录功能改名' } }],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    expect(codes(touched)).not.toContain('intent_uncovered_goal');
  });

  it('计划触及意图范围外实体报告 intent_scope_drift', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1 登录');
    const login = addNode(svc, v1, '登录功能');
    const other = addNode(svc, v1, '支付功能');
    svc.dispatch({ type: 'add_criterion', nodeId: other, description: '可度量' });
    const intent = intentOf(svc, '登录功能');

    const drift = checkPlan(
      svc.state,
      [{ type: 'update_node', nodeId: other, patch: { name: '支付功能改名' } }],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    const finding = drift.find((entry) => entry.code === 'intent_scope_drift')!;
    expect(finding.severity).toBe('warning');
    expect(finding.entityId).toBe(other);
    expect(finding.commandIndex).toBe(0);
    expect(finding.message).toContain(other);

    const inside = checkPlan(
      svc.state,
      [{ type: 'update_node', nodeId: login, patch: { name: '登录功能改名' } }],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    expect(codes(inside)).not.toContain('intent_scope_drift');
  });

  it('四条意图规则顺序固定：no_target → no_acceptance → uncovered_goal → scope_drift', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1 登录');
    const v2 = addVersion(svc, 'V2 支付');
    addNode(svc, v1, '登录功能');
    const payment = addNode(svc, v2, '支付功能');
    svc.dispatch({
      type: 'create_goal',
      name: '登录目标',
      content: '完成登录',
      scope: 'version',
      versionId: v1,
    });
    const intent = intentOf(svc, 'V1 登录');

    const findings = checkPlan(
      svc.state,
      [{ type: 'update_node', nodeId: payment, patch: { name: '支付功能改名' } }],
      checkContext(),
      { expectedRevision: svc.state.project.revision, intent },
    );
    expect(codes(findings).filter((code) => code.startsWith('intent_'))).toEqual([
      'intent_no_target',
      'intent_no_acceptance',
      'intent_uncovered_goal',
      'intent_scope_drift',
    ]);
  });

  it('不传 intent 时 findings 与现状完全一致，不出现意图规则', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1 登录');
    const v2 = addVersion(svc, 'V2 支付');
    addNode(svc, v1, '登录功能');
    const payment = addNode(svc, v2, '支付功能');
    const commands: Command[] = [
      { type: 'update_node', nodeId: payment, patch: { name: '支付功能改名' } },
    ];

    const without = checkPlan(svc.state, commands, checkContext(), {
      expectedRevision: svc.state.project.revision,
    });
    expect(without).toEqual([]);

    const withIntent = checkPlan(svc.state, commands, checkContext(), {
      expectedRevision: svc.state.project.revision,
      intent: intentOf(svc, 'V1 登录'),
    });
    expect(withIntent.some((finding) => finding.code.startsWith('intent_'))).toBe(true);
  });
});

describe('draftPlanFor 变更集骨架', () => {
  const forbidden = new Set(['complete_node', 'cancel_node', 'delete_node']);

  function addSystem(svc: ReturnType<typeof makeService>, name: string): string {
    svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name, type: 'system' },
    });
    const system = Object.values(svc.state.systems).find((record) => record.name === name);
    if (!system) throw new Error(`系统未创建：${name}`);
    return system.id;
  }

  it('版本骨架可通过预演，且不含不可逆命令', () => {
    const svc = makeService();
    const commands = draftPlanFor(svc.state, svc.rootId);

    expect(commands.length).toBeGreaterThan(0);
    expect(commands.every((command) => !forbidden.has(command.type))).toBe(true);
    expect(commands.some((command) => command.type === 'create_node')).toBe(true);
    expect(commands.some((command) => command.type === 'create_goal')).toBe(true);

    const result = simulatePlan(svc.state, commands, planContext());
    expect(result.ok).toBe(true);
    expect(result.failure).toBeNull();
  });

  it('空项目（只有根版本）也不会生成非法命令', () => {
    const svc = makeService('空项目');
    const commands = draftPlanFor(svc.state, svc.rootId);

    const result = simulatePlan(svc.state, commands, planContext());
    expect(result.ok).toBe(true);
    expect(commands.every((command) => !forbidden.has(command.type))).toBe(true);
  });

  it('事项骨架补验收条件、目标、唯一系统与同级前序依赖', () => {
    const svc = makeService();
    const systemId = addSystem(svc, '唯一系统');
    const first = addNode(svc, svc.rootId, '前置事项');
    const second = addNode(svc, svc.rootId, '后置事项');

    const commands = draftPlanFor(svc.state, second);
    expect(
      commands.some((command) => command.type === 'add_criterion' && command.nodeId === second),
    ).toBe(true);
    expect(
      commands.some(
        (command) => command.type === 'create_goal' && command.itemIds?.includes(second),
      ),
    ).toBe(true);
    expect(
      commands.some(
        (command) =>
          command.type === 'link_system' &&
          command.nodeId === second &&
          command.systemId === systemId,
      ),
    ).toBe(true);
    expect(
      commands.some(
        (command) =>
          command.type === 'add_dependency' &&
          command.prerequisiteId === first &&
          command.dependentId === second,
      ),
    ).toBe(true);

    const result = simulatePlan(svc.state, commands, planContext());
    expect(result.ok).toBe(true);
  });

  it('系统骨架补验收条件与长线目标', () => {
    const svc = makeService();
    const systemId = addSystem(svc, '支付系统');

    const commands = draftPlanFor(svc.state, systemId);
    expect(
      commands.some((command) => command.type === 'add_criterion' && command.nodeId === systemId),
    ).toBe(true);
    expect(
      commands.some((command) => command.type === 'create_goal' && command.systemId === systemId),
    ).toBe(true);

    const result = simulatePlan(svc.state, commands, planContext());
    expect(result.ok).toBe(true);
  });

  it('target 不存在时报 NODE_NOT_FOUND', () => {
    const svc = makeService();
    const error = catchDomainError(() => draftPlanFor(svc.state, '没有这个节点'));
    expect(error.code).toBe('NODE_NOT_FOUND');
  });

  it('target 重名时报 DUPLICATE 并列出候选', () => {
    const svc = makeService();
    addNode(svc, svc.rootId, '重名');
    addNode(svc, svc.rootId, '重名');

    const error = catchDomainError(() => draftPlanFor(svc.state, '重名'));
    expect(error.code).toBe('DUPLICATE');
    expect(Array.isArray(error.details.candidates)).toBe(true);
  });
});
