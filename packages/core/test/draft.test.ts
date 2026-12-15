import { describe, expect, it } from 'vitest';
import {
  PLAN_COMMAND_LIMIT,
  checkVersionDraft,
  compileVersionDraftStructure,
  compileVersionDraftWiring,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  itemParentId,
  parseVersionDraft,
  simulatePlan,
  systemIdsOf,
  versionDraftPlanId,
  type Command,
  type VersionDraft,
} from '../src/index.js';
import { FIXED_START, catchDomainError, makeService } from './helpers.js';

function planContext(planId: string, start = 1000) {
  return createSystemContext({
    ids: createSequentialIds(start),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'draft-applier', type: 'agent' },
    plan: { id: planId, reason: '草案测试' },
  });
}

/** 现有版本 + 2 个目标 + 2 个系统 + 4 个事项（含验收条件、系统归属、目标挂载、1 条依赖）。 */
function sampleDraft(version: string): VersionDraft {
  return parseVersionDraft({
    draftId: 'pay-v1',
    version,
    goals: [
      {
        key: 'checkout',
        name: '结算目标',
        content: '用户可以完成结算',
        kind: 'implementation',
        items: ['api-charge', 'ui-pay'],
      },
      {
        key: 'payout',
        name: '出款目标',
        content: '出款过程可追踪',
        items: ['ui-pay'],
      },
    ],
    systems: [
      { key: 'api', name: '支付服务' },
      { key: 'ui', name: '支付前端' },
    ],
    items: [
      {
        key: 'api-root',
        name: '支付根事项',
        system: 'api',
        criteria: ['接口可用'],
      },
      {
        key: 'api-charge',
        name: '支付接口',
        parent: 'api-root',
        system: 'api',
        criteria: [{ description: '返回 200', required: true }],
        dependsOn: ['ui-pay'],
      },
      {
        key: 'ui-root',
        name: '前端根事项',
        system: 'ui',
        criteria: ['页面可用'],
      },
      {
        key: 'ui-pay',
        name: '支付页面',
        parent: 'ui-root',
        system: 'ui',
        criteria: ['可以支付'],
      },
    ],
  });
}

describe('版本草案 parseVersionDraft', () => {
  it('规范化默认值并保留重复 key 交给 check 报告', () => {
    const draft = parseVersionDraft({
      draftId: '  demo-1  ',
      version: ' v1 ',
      items: [{ key: 'a', name: ' A ', criteria: ['必须通过'] }],
    });

    expect(draft.schemaVersion).toBe('version-draft/v1');
    expect(draft.draftId).toBe('demo-1');
    expect(draft.version).toBe('v1');
    expect(draft.delivery).toBeNull();
    expect(draft.expectation).toBeNull();
    expect(draft.goals).toEqual([]);
    expect(draft.systems).toEqual([]);
    expect(draft.items[0]).toMatchObject({
      key: 'a',
      name: 'A',
      goal: '',
      type: null,
      parent: null,
      system: null,
      dependsOn: [],
      criteria: [{ description: '必须通过', required: true }],
    });
  });

  it('非法草案 fail fast', () => {
    const schema = catchDomainError(() =>
      parseVersionDraft({ draftId: 'x', version: 'v', schemaVersion: 'version-draft/v2' }),
    );
    expect(schema.code).toBe('INVALID_ARGUMENT');

    const id = catchDomainError(() => parseVersionDraft({ draftId: '含空格 id', version: 'v' }));
    expect(id.code).toBe('INVALID_ARGUMENT');

    const missingVersion = catchDomainError(() => parseVersionDraft({ draftId: 'x' }));
    expect(missingVersion.code).toBe('INVALID_ARGUMENT');
  });
});

describe('版本草案两阶段落地', () => {
  it('结构命令创建目标 / 系统 / 事项并携带验收条件', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);

    const commands = compileVersionDraftStructure(svc.state, draft);

    expect(commands.map((command) => command.type)).toEqual([
      'create_goal',
      'create_goal',
      'create_node',
      'create_node',
      'create_node',
      'create_node',
      'create_node',
      'create_node',
    ]);
    const systems = commands.filter(
      (command): command is Extract<Command, { type: 'create_node' }> =>
        command.type === 'create_node' && command.input.type === 'system',
    );
    expect(systems.map((command) => command.input.name)).toEqual(['支付服务', '支付前端']);
    const item = commands.find(
      (command) =>
        command.type === 'create_node' && command.input.name === '支付接口',
    );
    expect(item).toMatchObject({
      type: 'create_node',
      input: {
        criteria: [{ description: '返回 200', required: true }],
        metadata: { versionDraft: { draftId: 'pay-v1', key: 'api-charge' } },
      },
    });
  });

  it('两阶段后的状态完整：树、目标挂载、系统归属、依赖都出现，revision 增量等于命令数', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const structurePlanId = versionDraftPlanId(draft, 'structure');
    const wiringPlanId = versionDraftPlanId(draft, 'wiring');

    const structureCommands = compileVersionDraftStructure(svc.state, draft);
    const structure = simulatePlan(
      svc.state,
      structureCommands,
      planContext(structurePlanId, 1000),
    );
    expect(structure.ok).toBe(true);
    expect(structure.finalRevision - structure.startRevision).toBe(structureCommands.length);

    // 结构 plan 已应用：同一草案不再长第二棵树。
    expect(compileVersionDraftStructure(structure.state, draft)).toEqual([]);
    const duplicate = catchDomainError(() =>
      simulatePlan(structure.state, [], planContext(structurePlanId, 2000)),
    );
    expect(duplicate.code).toBe('DUPLICATE');

    const wiringCommands = compileVersionDraftWiring(structure.state, draft);
    expect(wiringCommands.map((command) => command.type)).toEqual([
      'move_node',
      'move_node',
      'link_goal_item',
      'link_goal_item',
      'link_goal_item',
      'link_system',
      'link_system',
      'link_system',
      'link_system',
      'add_dependency',
    ]);
    const wiring = simulatePlan(
      structure.state,
      wiringCommands,
      planContext(wiringPlanId, 2000),
    );
    expect(wiring.ok, JSON.stringify(wiring.failure)).toBe(true);
    expect(wiring.finalRevision - wiring.startRevision).toBe(wiringCommands.length);
    expect(wiring.finalRevision - svc.revision).toBe(
      structureCommands.length + wiringCommands.length,
    );

    const state = wiring.state;
    const item = (name: string) => Object.values(state.items).find((entry) => entry.name === name)!;
    const apiRoot = item('支付根事项');
    const apiCharge = item('支付接口');
    const uiRoot = item('前端根事项');
    const uiPay = item('支付页面');

    expect(itemParentId(state, apiCharge.id)).toBe(apiRoot.id);
    expect(itemParentId(state, uiPay.id)).toBe(uiRoot.id);
    expect(systemIdsOf(state, apiCharge.id)).toEqual([Object.values(state.systems).find((s) => s.name === '支付服务')!.id]);
    expect(systemIdsOf(state, uiPay.id)).toEqual([Object.values(state.systems).find((s) => s.name === '支付前端')!.id]);

    const checkout = Object.values(state.goals).find((goal) => goal.name === '结算目标')!;
    const payout = Object.values(state.goals).find((goal) => goal.name === '出款目标')!;
    expect(new Set(checkout.itemIds)).toEqual(new Set([apiCharge.id, uiPay.id]));
    expect(payout.itemIds).toEqual([uiPay.id]);

    expect(state.dependencies).toContainEqual({
      prerequisiteId: uiPay.id,
      dependentId: apiCharge.id,
    });

    // 接线幂等：关系都在以后不再生成命令。
    expect(compileVersionDraftWiring(state, draft)).toEqual([]);
  });
});

describe('版本草案缺口检查', () => {
  it('重复 key 与重复目标名称都是 blocking', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'dup',
      version: svc.rootId,
      goals: [
        { key: 'g', name: '同名目标', content: '第一个' },
        { key: 'g', name: '同名目标', content: '第二个' },
      ],
      systems: [
        { key: 's', name: '系统一' },
        { key: 's', name: '系统二' },
      ],
      items: [
        { key: 'a', name: '事项一' },
        { key: 'a', name: '事项二' },
      ],
    });

    const gaps = checkVersionDraft(svc.state, draft);
    const blocking = gaps.filter((entry) => entry.severity === 'blocking');

    expect(blocking.filter((entry) => entry.code === 'duplicate_key')).toHaveLength(3);
    expect(blocking.filter((entry) => entry.code === 'duplicate_goal_name')).toHaveLength(1);
  });

  it('未知父事项 / 系统 / 依赖 / 目标挂载都报告', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'unknown',
      version: svc.rootId,
      goals: [{ key: 'g', name: '目标', content: '内容', items: ['missing-goal-item'] }],
      systems: [{ key: 's', name: '系统' }],
      items: [
        {
          key: 'a',
          name: '事项',
          parent: 'missing-parent',
          system: 'missing-system',
          dependsOn: ['missing-dep'],
        },
      ],
    });

    const codes = checkVersionDraft(svc.state, draft).map((entry) => entry.code);
    expect(codes).toContain('unknown_parent');
    expect(codes).toContain('unknown_system');
    expect(codes).toContain('unknown_dependency');
    expect(codes).toContain('unknown_goal_item');
  });

  it('目标版本无法解析时报告 version_unresolved', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'bad-version',
      version: '不存在的版本',
      items: [{ key: 'a', name: '事项' }],
    });

    const blocking = checkVersionDraft(svc.state, draft).filter(
      (entry) => entry.severity === 'blocking',
    );
    expect(blocking.map((entry) => entry.code)).toContain('version_unresolved');
  });

  it('父事项 / 依赖成环都是 blocking', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'cycle',
      version: svc.rootId,
      items: [
        { key: 'a', name: 'A', parent: 'b', dependsOn: ['b'] },
        { key: 'b', name: 'B', parent: 'a', dependsOn: ['a'] },
      ],
    });

    const codes = checkVersionDraft(svc.state, draft).map((entry) => entry.code);
    expect(codes).toContain('parent_cycle');
    expect(codes).toContain('dependency_cycle');
  });

  it('阶段命令超限时 blocking', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'too-many',
      version: svc.rootId,
      items: Array.from({ length: PLAN_COMMAND_LIMIT + 1 }, (_, index) => ({
        key: `i${index}`,
        name: `事项 ${index}`,
      })),
    });

    const blocking = checkVersionDraft(svc.state, draft).filter(
      (entry) => entry.severity === 'blocking',
    );
    expect(blocking.map((entry) => entry.code)).toContain('structure_command_limit');
  });
});
