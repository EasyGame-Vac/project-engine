import { describe, expect, it } from 'vitest';
import {
  ALIGNMENT_CLAUSE_LIMIT,
  PLAN_COMMAND_LIMIT,
  buildDraftContext,
  checkVersionDraft,
  compileVersionDraftIncremental,
  compileVersionDraftProposal,
  compileVersionDraftStructure,
  compileVersionDraftWiring,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  diffVersionDraft,
  exportVersionDraft,
  hasVersionDraftEntities,
  isBlockingDraftGap,
  itemParentId,
  parseVersionDraft,
  planMetaOfEvent,
  projectProposals,
  simulatePlan,
  systemIdsOf,
  versionDraftPlanId,
  versionDraftUpdatePlanId,
  type Command,
  type VersionDraft,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

function planContext(planId: string, start = 1000) {
  return createSystemContext({
    ids: createSequentialIds(start),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'draft-applier', type: 'agent' },
    plan: { id: planId, reason: '草案测试' },
  });
}

function recordAlignment(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  clauses: Array<{ key: string; text: string; goalIds: string[] }>,
): void {
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]?.description ?? '',
    clauses,
    supportGoals: [],
    reason: '核对版本交付与目标映射',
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

  it('baseRevision 可选：只接受非负整数，缺失不写字段', () => {
    expect(parseVersionDraft({ draftId: 'base', version: 'v' }).baseRevision).toBeUndefined();
    expect(
      parseVersionDraft({ draftId: 'base', version: 'v', baseRevision: null }).baseRevision,
    ).toBeUndefined();
    expect(
      parseVersionDraft({ draftId: 'base', version: 'v', baseRevision: 3 }).baseRevision,
    ).toBe(3);
    expect(
      parseVersionDraft({ draftId: 'base', version: 'v', baseRevision: 0 }).baseRevision,
    ).toBe(0);

    for (const bad of [-1, 1.5, '1', true]) {
      const error = catchDomainError(() =>
        parseVersionDraft({ draftId: 'base', version: 'v', baseRevision: bad }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
    }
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
        metadata: { draftKey: { draftId: 'pay-v1', key: 'api-charge' } },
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

/** 把草案两阶段落到状态上，断言每阶段可预演。 */
function applyDraft(svc: ReturnType<typeof makeService>, draft: VersionDraft) {
  const structure = simulatePlan(
    svc.state,
    compileVersionDraftStructure(svc.state, draft),
    planContext(versionDraftPlanId(draft, 'structure'), 1000),
  );
  expect(structure.ok, JSON.stringify(structure.failure)).toBe(true);
  const wiring = simulatePlan(
    structure.state,
    compileVersionDraftWiring(structure.state, draft),
    planContext(versionDraftPlanId(draft, 'wiring'), 2000),
  );
  expect(wiring.ok, JSON.stringify(wiring.failure)).toBe(true);
  return wiring.state;
}

describe('版本草案缺口检查', () => {
  it('重复 key 都是 blocking', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'dup',
      version: svc.rootId,
      goals: [
        { key: 'g', name: '目标一', content: '第一个' },
        { key: 'g', name: '目标二', content: '第二个' },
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

    const blocking = checkVersionDraft(svc.state, draft).filter(isBlockingDraftGap);
    expect(blocking.filter((entry) => entry.code === 'duplicate_key')).toHaveLength(3);
  });

  it('未知版本 / 父事项 / 系统 / 依赖 / 目标挂载都是 blocking', () => {
    const svc = makeService();
    const unresolved = checkVersionDraft(
      svc.state,
      parseVersionDraft({ draftId: 'bad-version', version: '不存在的版本' }),
    );
    expect(unresolved.map((entry) => entry.code)).toContain('unknown_version');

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

    const unknown = checkVersionDraft(svc.state, draft).filter(
      (entry) => entry.code === 'dependency_unknown',
    );
    expect(unknown.map((entry) => entry.entityKey)).toEqual([
      'missing-dep',
      'missing-goal-item',
      'missing-parent',
      'missing-system',
    ]);
    expect(unknown.every(isBlockingDraftGap)).toBe(true);
  });

  it('父事项 / 依赖成环都是 blocking，自引用也算环', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'cycle',
      version: svc.rootId,
      items: [
        { key: 'a', name: 'A', parent: 'b', dependsOn: ['b'] },
        { key: 'b', name: 'B', parent: 'a', dependsOn: ['a'] },
      ],
    });

    const gaps = checkVersionDraft(svc.state, draft);
    expect(gaps.filter((entry) => entry.code === 'parent_cycle')).toHaveLength(1);
    expect(gaps.filter((entry) => entry.code === 'dependency_cycle')).toHaveLength(1);
    expect(
      gaps
        .filter((entry) => entry.code === 'parent_cycle' || entry.code === 'dependency_cycle')
        .every(isBlockingDraftGap),
    ).toBe(true);

    const self = parseVersionDraft({
      draftId: 'self-cycle',
      version: svc.rootId,
      items: [{ key: 'self', name: '自引用', parent: 'self', dependsOn: ['self'] }],
    });
    const selfGaps = checkVersionDraft(svc.state, self);
    expect(selfGaps.find((entry) => entry.code === 'parent_cycle')?.message).toContain(
      'self → self',
    );
    expect(selfGaps.find((entry) => entry.code === 'dependency_cycle')?.message).toContain(
      'self → self',
    );
  });

  it('缺口顺序固定：blocking 在前，同一 revision 输出稳定', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'order',
      version: 'missing-version',
      goals: [{ key: 'g', name: '目标', content: '内容' }],
      items: [
        { key: 'a', name: 'A', parent: 'b', dependsOn: ['b', 'missing'] },
        { key: 'b', name: 'B', parent: 'a', dependsOn: ['a'] },
        { key: 'c', name: 'C' },
      ],
    });

    const gaps = checkVersionDraft(svc.state, draft);
    expect(gaps.map((entry) => entry.code)).toEqual([
      'unknown_version',
      'parent_cycle',
      'dependency_unknown',
      'dependency_cycle',
      'goal_without_item',
      'item_without_goal',
      'item_without_goal',
      'item_without_goal',
      'item_without_system',
      'item_without_system',
      'item_without_system',
      'item_without_required_criterion',
      'item_without_required_criterion',
      'item_without_required_criterion',
    ]);
    expect(checkVersionDraft(svc.state, draft)).toEqual(gaps);
  });

  it('blocking 阻止 apply，warning 不阻止', () => {
    const svc = makeService();
    const warningOnly = parseVersionDraft({
      draftId: 'warn-only',
      version: svc.rootId,
      items: [{ key: 'a', name: '事项' }],
    });
    const warnings = checkVersionDraft(svc.state, warningOnly);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.filter(isBlockingDraftGap)).toEqual([]);

    const blocked = parseVersionDraft({
      draftId: 'blocked',
      version: svc.rootId,
      items: [{ key: 'a', name: '事项', dependsOn: ['missing'] }],
    });
    expect(checkVersionDraft(svc.state, blocked).some(isBlockingDraftGap)).toBe(true);
  });

  it('阶段命令超过批量上限 50 都是 blocking', () => {
    const svc = makeService();
    const tooManyStructure = parseVersionDraft({
      draftId: 'too-many-structure',
      version: svc.rootId,
      items: Array.from({ length: PLAN_COMMAND_LIMIT + 1 }, (_, index) => ({
        key: `i${index}`,
        name: `事项 ${index}`,
      })),
    });
    expect(
      checkVersionDraft(svc.state, tooManyStructure)
        .filter(isBlockingDraftGap)
        .map((entry) => entry.code),
    ).toContain('too_many_structure_commands');

    const prerequisiteA = addNode(svc, svc.rootId, '前置 A');
    const prerequisiteB = addNode(svc, svc.rootId, '前置 B');
    const tooManyWiring = parseVersionDraft({
      draftId: 'too-many-wiring',
      version: svc.rootId,
      items: Array.from({ length: 26 }, (_, index) => ({
        key: `i${index}`,
        name: `事项 ${index}`,
        dependsOn: [prerequisiteA, prerequisiteB],
      })),
    });
    const codes = checkVersionDraft(svc.state, tooManyWiring)
      .filter(isBlockingDraftGap)
      .map((entry) => entry.code);
    expect(codes).toContain('too_many_wiring_commands');
    expect(codes).not.toContain('too_many_structure_commands');
  });

  it('基线过期只提示 stale_base，不阻断；旧草案缺失基线不提示', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'stale',
      version: svc.rootId,
      baseRevision: svc.revision,
    });

    // 基线一致：没有提示。
    expect(checkVersionDraft(svc.state, draft).some((entry) => entry.code === 'stale_base')).toBe(
      false,
    );

    // 旧草案没有 baseRevision：不新增提示。
    const legacy = parseVersionDraft({ draftId: 'legacy', version: svc.rootId });
    expect(checkVersionDraft(svc.state, legacy).some((entry) => entry.code === 'stale_base')).toBe(
      false,
    );

    // 改一条事项后 revision 前进：同一草案提示过期，但仍可 apply。
    addNode(svc, svc.rootId, '后来新增的事项');
    const gaps = checkVersionDraft(svc.state, draft);
    const stale = gaps.find((entry) => entry.code === 'stale_base');
    expect(stale).toMatchObject({ severity: 'warning', entityKey: null });
    expect(stale?.message).toContain(`revision ${draft.baseRevision}`);
    expect(stale?.message).toContain(`revision ${svc.revision}`);
    expect(gaps.filter(isBlockingDraftGap)).toEqual([]);
    expect(checkVersionDraft(svc.state, draft)).toEqual(gaps);
  });

  it('导出往返：导出的草案没有 blocking，且保留现有树的 warning', () => {
    const svc = makeService();
    svc.dispatch({ type: 'change_goal', nodeId: svc.rootId, goal: '支付 v1' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: svc.rootId,
      expectation: '支付可用',
    });
    const state = applyDraft(svc, sampleDraft(svc.rootId));

    const exported = exportVersionDraft(state, svc.rootId);
    expect(exported.baseRevision).toBe(state.project.revision);
    expect(exported.delivery).toBe('支付 v1');
    expect(exported.expectation).toBe('支付可用');
    expect(exported.goals).toHaveLength(2);
    expect(exported.systems).toHaveLength(2);
    expect(exported.items).toHaveLength(4);

    const byName = new Map(exported.items.map((item) => [item.name, item]));
    expect(byName.get('支付根事项')!.parent).toBeNull();
    expect(byName.get('支付接口')!.parent).toBe(byName.get('支付根事项')!.key);
    expect(byName.get('支付接口')!.dependsOn).toEqual([byName.get('支付页面')!.key]);

    const gaps = checkVersionDraft(state, exported);
    expect(gaps.filter(isBlockingDraftGap)).toEqual([]);
    expect(new Set(gaps.map((entry) => entry.code))).toEqual(
      new Set([
        'item_without_goal',
        'duplicate_existing_name',
        'goal_without_clause',
        'clause_unserved',
      ]),
    );

    // 同一 revision 输出稳定。
    expect(exportVersionDraft(state, svc.rootId)).toEqual(exported);
  });

  it('检查和导出只读：不改 state、不产生事件、不改 revision', () => {
    const svc = makeService();
    const state = applyDraft(svc, sampleDraft(svc.rootId));
    const snapshot = JSON.parse(JSON.stringify(state)) as typeof state;
    const revision = state.project.revision;
    const events = state.events.length;

    checkVersionDraft(state, exportVersionDraft(state, svc.rootId));
    exportVersionDraft(state, svc.rootId);

    expect(state).toEqual(snapshot);
    expect(state.project.revision).toBe(revision);
    expect(state.events).toHaveLength(events);
  });

  it('draft context 骨架与导出树都带当前 revision', () => {
    const svc = makeService();
    const context = buildDraftContext(svc.state, svc.rootId, { generatedAt: FIXED_START });
    expect(context.skeleton.baseRevision).toBe(svc.revision);
    expect(context.tree.baseRevision).toBe(svc.revision);
    expect(
      checkVersionDraft(svc.state, context.skeleton).some(
        (entry) => entry.code === 'stale_base',
      ),
    ).toBe(false);
  });
});

describe('版本草案 serves 声明与覆盖检查', () => {
  it('旧草案没有 serves：照常解析，缺省不写字段，check 不阻断', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);

    expect(draft.goals[0]!.serves).toBeUndefined();
    const gaps = checkVersionDraft(svc.state, draft);
    expect(gaps.filter(isBlockingDraftGap)).toEqual([]);
    expect(gaps.map((entry) => entry.code)).toContain('goal_without_clause');
    // 没有对账时只有 delivery 单子句。
    expect(
      gaps
        .filter((entry) => entry.code === 'clause_unserved')
        .map((entry) => entry.entityKey),
    ).toEqual(['delivery']);
  });

  it('serves 校验：合法 key 去重，非法 key / 超上限 fail fast', () => {
    const parsed = parseVersionDraft({
      draftId: 'serves',
      version: 'v1',
      goals: [
        { key: 'g', name: '目标', content: '内容', serves: ['c1', 'c1', ' c2 '] },
      ],
    });
    expect(parsed.goals[0]!.serves).toEqual(['c1', 'c2']);

    const badKey = catchDomainError(() =>
      parseVersionDraft({
        draftId: 'bad-serves',
        version: 'v',
        goals: [{ key: 'g', name: 'G', content: 'C', serves: ['含 空格'] }],
      }),
    );
    expect(badKey.code).toBe('INVALID_ARGUMENT');

    const tooMany = catchDomainError(() =>
      parseVersionDraft({
        draftId: 'too-many-serves',
        version: 'v',
        goals: [
          {
            key: 'g',
            name: 'G',
            content: 'C',
            serves: Array.from(
              { length: ALIGNMENT_CLAUSE_LIMIT + 1 },
              (_, index) => `c${index}`,
            ),
          },
        ],
      }),
    );
    expect(tooMany.code).toBe('INVALID_ARGUMENT');
  });

  it('有对账时按对账子句检查：unknown_clause / goal_without_clause / clause_unserved 都是 warning', () => {
    const svc = makeService();
    recordAlignment(svc, svc.rootId, [
      { key: 'c1', text: '子句一', goalIds: [] },
      { key: 'c2', text: '子句二', goalIds: [] },
    ]);
    const draft = parseVersionDraft({
      draftId: 'coverage',
      version: svc.rootId,
      goals: [
        { key: 'g1', name: '目标一', content: '内容一', serves: ['c1', 'missing'] },
        { key: 'g2', name: '目标二', content: '内容二' },
      ],
    });

    const gaps = checkVersionDraft(svc.state, draft);
    const coverage = gaps.filter((entry) =>
      ['unknown_clause', 'goal_without_clause', 'clause_unserved'].includes(entry.code),
    );
    expect(coverage.every((entry) => !isBlockingDraftGap(entry))).toBe(true);
    expect(
      gaps.filter((entry) => entry.code === 'unknown_clause').map((entry) => entry.entityKey),
    ).toEqual(['missing']);
    expect(
      gaps
        .filter((entry) => entry.code === 'goal_without_clause')
        .map((entry) => entry.entityKey),
    ).toEqual(['g2']);
    expect(
      gaps
        .filter((entry) => entry.code === 'clause_unserved')
        .map((entry) => entry.entityKey),
    ).toEqual(['c2']);
  });

  it('无对账时 delivery 是唯一子句：serves delivery 即已服务', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'delivery-only',
      version: svc.rootId,
      goals: [{ key: 'g', name: '目标', content: '内容', serves: ['delivery'] }],
    });

    const gaps = checkVersionDraft(svc.state, draft);
    expect(
      gaps.some((entry) =>
        ['clause_unserved', 'unknown_clause', 'goal_without_clause'].includes(entry.code),
      ),
    ).toBe(false);
  });

  it('serves 只是生成期注解：diff 不算漂移，增量不产生命令，export 不臆造映射', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const state = applyDraft(svc, draft);
    const withServes = parseVersionDraft({
      ...draft,
      goals: draft.goals.map((goal, index) =>
        index === 0 ? { ...goal, serves: ['delivery'] } : goal,
      ),
    });

    expect(diffVersionDraft(state, withServes).drifted).toEqual([]);
    expect(compileVersionDraftIncremental(state, withServes)).toEqual([]);
    expect(
      exportVersionDraft(state, svc.rootId).goals.every((goal) => goal.serves === undefined),
    ).toBe(true);
  });
});

/** 已落地草案的实体按名称查找（测试断言用）。 */
function itemByName(state: ReturnType<typeof makeService>['state'], name: string) {
  const item = Object.values(state.items).find((entry) => entry.name === name);
  if (item === undefined) throw new Error(`事项不存在：${name}`);
  return item;
}

function systemByName(state: ReturnType<typeof makeService>['state'], name: string) {
  const system = Object.values(state.systems).find((entry) => entry.name === name);
  if (system === undefined) throw new Error(`系统不存在：${name}`);
  return system;
}

/** 只改一个事项字段，模拟草案第二版。 */
function reviseItem(
  draft: VersionDraft,
  key: string,
  patch: Partial<VersionDraft['items'][number]>,
): VersionDraft {
  return parseVersionDraft({
    ...draft,
    items: draft.items.map((item) => (item.key === key ? { ...item, ...patch } : item)),
  });
}

describe('版本草案差异与增量', () => {
  it('同一草案第二次应用生成 0 条命令，diff 也为空', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const state = applyDraft(svc, draft);

    expect(compileVersionDraftIncremental(state, draft)).toEqual([]);
    expect(diffVersionDraft(state, draft)).toMatchObject({
      added: [],
      drifted: [],
      missing: [],
    });
  });

  it('父级变化只生成 move_node，不重建实体', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const state = applyDraft(svc, draft);
    const uiPay = itemByName(state, '支付页面');
    const apiRoot = itemByName(state, '支付根事项');

    const next = reviseItem(draft, 'ui-pay', { parent: 'api-root' });
    const commands = compileVersionDraftIncremental(state, next);

    expect(commands).toEqual([
      { type: 'move_node', nodeId: uiPay.id, newParentId: apiRoot.id },
    ]);
    expect(diffVersionDraft(state, next).drifted).toEqual([
      expect.objectContaining({ kind: 'item', key: 'ui-pay', changes: ['parent'] }),
    ]);

    const simulation = simulatePlan(
      state,
      commands,
      planContext(versionDraftUpdatePlanId(next, state.project.revision), 3000),
    );
    expect(simulation.ok, JSON.stringify(simulation.failure)).toBe(true);
    expect(compileVersionDraftIncremental(simulation.state, next)).toEqual([]);

    // parent: null 表示回到版本下，而不是「不约束」。
    const back = reviseItem(next, 'ui-pay', { parent: null });
    expect(compileVersionDraftIncremental(simulation.state, back)).toEqual([
      { type: 'move_node', nodeId: uiPay.id, newParentId: svc.rootId },
    ]);
  });

  it('系统归属变化只生成 unlink_system / link_system', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const state = applyDraft(svc, draft);
    const uiPay = itemByName(state, '支付页面');
    const apiSystem = systemByName(state, '支付服务');
    const uiSystem = systemByName(state, '支付前端');

    const next = reviseItem(draft, 'ui-pay', { system: 'api' });
    const commands = compileVersionDraftIncremental(state, next);

    expect(commands).toEqual([
      { type: 'unlink_system', nodeId: uiPay.id, systemId: uiSystem.id },
      { type: 'link_system', nodeId: uiPay.id, systemId: apiSystem.id },
    ]);
    expect(diffVersionDraft(state, next).drifted).toEqual([
      expect.objectContaining({ kind: 'item', key: 'ui-pay', changes: ['system'] }),
    ]);
  });

  it('依赖变化只生成 remove_dependency / add_dependency', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const state = applyDraft(svc, draft);
    const apiCharge = itemByName(state, '支付接口');
    const uiPay = itemByName(state, '支付页面');
    const uiRoot = itemByName(state, '前端根事项');

    const next = reviseItem(draft, 'api-charge', { dependsOn: ['ui-root'] });
    const commands = compileVersionDraftIncremental(state, next);

    expect(commands).toEqual([
      { type: 'remove_dependency', prerequisiteId: uiPay.id, dependentId: apiCharge.id },
      { type: 'add_dependency', prerequisiteId: uiRoot.id, dependentId: apiCharge.id },
    ]);

    const removed = compileVersionDraftIncremental(
      state,
      reviseItem(draft, 'api-charge', { dependsOn: [] }),
    );
    expect(removed).toEqual([
      { type: 'remove_dependency', prerequisiteId: uiPay.id, dependentId: apiCharge.id },
    ]);
  });

  it('草案中删掉的条目只在 diff 里报告，不生成删除命令', () => {
    const svc = makeService();
    const base = parseVersionDraft({
      draftId: 'shrink',
      version: svc.rootId,
      goals: [{ key: 'g', name: '目标', content: '内容', items: ['a', 'b'] }],
      systems: [{ key: 's', name: '系统' }],
      items: [
        { key: 'a', name: 'A', system: 's', criteria: ['a 可用'] },
        { key: 'b', name: 'B', system: 's', criteria: ['b 可用'] },
      ],
    });
    const state = applyDraft(svc, base);

    const smaller = parseVersionDraft({
      ...base,
      items: base.items.filter((item) => item.key === 'a'),
    });
    const diff = diffVersionDraft(state, smaller);
    expect(diff.missing).toEqual([
      expect.objectContaining({ kind: 'item', key: 'b', name: 'B' }),
    ]);

    const commands = compileVersionDraftIncremental(state, smaller);
    expect(commands.some((command) => command.type === 'delete_node')).toBe(false);
  });

  it('目标在版本内重名直接拒绝（blocking）', () => {
    const svc = makeService();
    svc.dispatch({
      type: 'create_goal',
      scope: 'version',
      versionId: svc.rootId,
      name: '同名目标',
      content: '第一个',
    });
    svc.dispatch({
      type: 'create_goal',
      scope: 'version',
      versionId: svc.rootId,
      name: '同名目标',
      content: '第二个',
    });
    const draft = parseVersionDraft({
      draftId: 'dup-goal',
      version: svc.rootId,
      goals: [{ key: 'g', name: '同名目标', content: '第三个' }],
    });

    expect(catchDomainError(() => diffVersionDraft(svc.state, draft)).code).toBe('DUPLICATE');
    expect(
      catchDomainError(() => compileVersionDraftIncremental(svc.state, draft)).code,
    ).toBe('DUPLICATE');
  });

  it('diff 只读：不改 state、不产生事件、不改 revision', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const state = applyDraft(svc, draft);
    const snapshot = JSON.parse(JSON.stringify(state)) as typeof state;
    const revision = state.project.revision;
    const events = state.events.length;

    diffVersionDraft(state, draft);
    compileVersionDraftIncremental(state, draft);

    expect(state).toEqual(snapshot);
    expect(state.project.revision).toBe(revision);
    expect(state.events).toHaveLength(events);
  });
});


/** 走完提案：记录 → 批准（不应用）→ 应用；返回新 state 并校验不回写旧 state。 */
function landProposal(
  state: ReturnType<typeof makeService>['state'],
  built: ReturnType<typeof compileVersionDraftProposal>,
  start = 50_000,
) {
  expect(built.ok).toBe(true);
  if (!built.ok) throw new Error('期望提案可成案');
  const record = simulatePlan(
    state,
    [built.command],
    createSystemContext({
      ids: createSequentialIds(start),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'tester', type: 'user' },
    }),
  );
  expect(record.ok, JSON.stringify(record.failure)).toBe(true);
  const proposed = projectProposals(record.state).find(
    (entry) => entry.proposalId === built.proposalId,
  )!;
  expect(proposed.status).toBe('proposed');

  const approve = simulatePlan(
    record.state,
    [
      {
        type: 'resolve_proposal',
        proposalId: built.proposalId,
        decision: 'approve',
        reason: '同意落地',
      },
    ],
    createSystemContext({
      ids: createSequentialIds(start + 1000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'tester', type: 'user' },
    }),
  );
  expect(approve.ok, JSON.stringify(approve.failure)).toBe(true);
  const approved = projectProposals(approve.state).find(
    (entry) => entry.proposalId === built.proposalId,
  )!;
  expect(approved.status).toBe('approved');
  expect(approved.appliedRevision).toBeNull();

  const applied = simulatePlan(
    approve.state,
    approved.commands,
    createSystemContext({
      ids: createSequentialIds(start + 2000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'applier', type: 'user' },
      plan: { id: approved.planId, reason: approved.reason },
    }),
  );
  expect(applied.ok, JSON.stringify(applied.failure)).toBe(true);
  const done = projectProposals(applied.state).find(
    (entry) => entry.proposalId === built.proposalId,
  )!;
  expect(done.status).toBe('applied');
  return applied.state;
}

describe('版本草案成案 draft propose', () => {
  it('默认只成案结构阶段：一条 record_proposal，提案 planId 与落地 planId 分离，不改 state', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const before = JSON.stringify(svc.state);
    const built = compileVersionDraftProposal(svc.state, draft, {
      proposalId: 'proposal:pay-structure',
      reason: '先成案结构阶段',
    });

    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.phase).toBe('structure');
    expect(built.mode).toBe('structure');
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.proposalId).toBe('proposal:pay-structure');
    expect(built.planId).not.toBe(versionDraftPlanId(draft, 'structure'));
    expect(built.planId).not.toBe(versionDraftPlanId(draft, 'wiring'));
    expect(built.landingPlanId).toBe(versionDraftPlanId(draft, 'structure'));
    expect(built.command.commands).toEqual(
      compileVersionDraftStructure(svc.state, draft),
    );
    expect(built.command.commands.length).toBe(built.commandCount);
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('结构未应用时 --phase wiring 明确拒绝并给出下一步，不生成半份提案', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const built = compileVersionDraftProposal(svc.state, draft, {
      phase: 'wiring',
      proposalId: 'proposal:pay-wiring-too-early',
    });

    expect(built.ok).toBe(false);
    expect('command' in built).toBe(false);
    expect(built.blocking).toBeGreaterThan(0);
    const phaseFinding = built.findings.find((entry) => entry.code === 'phase_not_applied');
    expect(phaseFinding).toMatchObject({
      code: 'phase_not_applied',
      severity: 'blocking',
      source: 'phase',
    });
    expect(phaseFinding?.message).toContain('--phase structure');
    expect(phaseFinding?.message).toContain('draft propose');
    expect(svc.state.events).toEqual(makeService().state.events);
  });

  it('待批 / 已批准的结构提案不等于结构已应用：提案 planId 不会触发落地阶段', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const structureBuilt = compileVersionDraftProposal(svc.state, draft, {
      proposalId: 'proposal:pay-structure',
    });
    expect(structureBuilt.ok).toBe(true);
    if (!structureBuilt.ok) return;

    // 模拟最坏路径：记录提案时也带上了提案自己的 planId。
    const recorded = simulatePlan(
      svc.state,
      [structureBuilt.command],
      createSystemContext({
        ids: createSequentialIds(30_000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
        plan: { id: structureBuilt.planId, reason: '成案' },
      }),
    );
    expect(recorded.ok, JSON.stringify(recorded.failure)).toBe(true);
    expect(
      recorded.state.events.some(
        (event) => planMetaOfEvent(event)?.id === structureBuilt.planId,
      ),
    ).toBe(true);
    expect(
      recorded.state.events.some(
        (event) => planMetaOfEvent(event)?.id === versionDraftPlanId(draft, 'structure'),
      ),
    ).toBe(false);

    const wiring = compileVersionDraftProposal(recorded.state, draft, {
      phase: 'wiring',
      proposalId: 'proposal:pay-wiring',
    });
    expect(wiring.ok).toBe(false);
    expect(wiring.findings.some((entry) => entry.code === 'phase_not_applied')).toBe(true);
  });

  it('提案不自动批准 / 应用：批准前事项 / 条件 / 进度 / 版本字段不变', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      ...sampleDraft(svc.rootId),
      delivery: '可以完成支付',
      expectation: '支付链路稳定',
    });
    const versionBefore = svc.state.versions[svc.rootId]!;
    const built = compileVersionDraftProposal(svc.state, draft, {
      proposalId: 'proposal:pay-structure',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const events = svc.dispatch(built.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.state.items).toEqual({});
    expect(svc.state.goals).toEqual({});
    expect(svc.state.versions[svc.rootId]).toEqual(versionBefore);

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: built.proposalId,
      decision: 'approve',
      reason: '同意结构阶段',
    });
    const proposal = projectProposals(svc.state).find(
      (entry) => entry.proposalId === built.proposalId,
    )!;
    expect(proposal.status).toBe('approved');
    expect(proposal.appliedRevision).toBeNull();
    expect(svc.state.items).toEqual({});
    expect(svc.state.goals).toEqual({});
    expect(svc.state.versions[svc.rootId]).toEqual(versionBefore);
  });

  it('结构应用后接线可成案：已有 draftKey 时走增量一条提案，应用后目标挂上事项', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const structureBuilt = compileVersionDraftProposal(svc.state, draft, {
      proposalId: 'proposal:pay-structure',
    });
    expect(structureBuilt.ok).toBe(true);
    if (!structureBuilt.ok) return;
    const structureState = landProposal(svc.state, structureBuilt);
    expect(Object.keys(structureState.items).length).toBeGreaterThan(0);

    const wiringBuilt = compileVersionDraftProposal(structureState, draft, {
      phase: 'wiring',
      proposalId: 'proposal:pay-wiring',
    });
    expect(wiringBuilt.ok).toBe(true);
    if (!wiringBuilt.ok) return;
    expect(wiringBuilt.phase).toBe('wiring');
    expect(wiringBuilt.mode).toBe('incremental');
    expect(wiringBuilt.command.type).toBe('record_proposal');
    expect(wiringBuilt.command.commands).toEqual(
      compileVersionDraftIncremental(structureState, draft),
    );
    expect(wiringBuilt.planId).not.toBe(
      versionDraftUpdatePlanId(draft, structureState.project.revision),
    );
    expect(wiringBuilt.planId).not.toBe(versionDraftPlanId(draft, 'wiring'));

    const wiringState = landProposal(structureState, wiringBuilt, 70_000);
    const item = (name: string) =>
      Object.values(wiringState.items).find((entry) => entry.name === name)!;
    const apiCharge = item('支付接口');
    const apiRoot = item('支付根事项');
    const checkout = Object.values(wiringState.goals).find(
      (goal) => goal.name === '结算目标',
    )!;
    expect(itemParentId(wiringState, apiCharge.id)).toBe(apiRoot.id);
    expect(systemIdsOf(wiringState, apiCharge.id)).toEqual([
      Object.values(wiringState.systems).find((entry) => entry.name === '支付服务')!.id,
    ]);
    expect(checkout.itemIds).toContain(apiCharge.id);
    expect(wiringState.dependencies).toContainEqual({
      prerequisiteId: item('支付页面').id,
      dependentId: apiCharge.id,
    });
  });

  it('已有 draftKey 时结构阶段再次成案也走增量：一条提案包含全部差异命令', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    const structureBuilt = compileVersionDraftProposal(svc.state, draft, {
      proposalId: 'proposal:pay-structure',
    });
    expect(structureBuilt.ok).toBe(true);
    if (!structureBuilt.ok) return;
    const structureState = landProposal(svc.state, structureBuilt);

    const changed = parseVersionDraft({
      ...draft,
      items: draft.items.map((item) =>
        item.key === 'api-charge' ? { ...item, name: '支付接口（改）' } : item,
      ),
    });
    const incrementalBuilt = compileVersionDraftProposal(structureState, changed, {
      proposalId: 'proposal:pay-update',
    });
    expect(incrementalBuilt.ok).toBe(true);
    if (!incrementalBuilt.ok) return;
    expect(incrementalBuilt.mode).toBe('incremental');
    expect(incrementalBuilt.command.commands).toEqual(
      compileVersionDraftIncremental(structureState, changed),
    );
    expect(incrementalBuilt.command.commands.length).toBeGreaterThan(1);
    expect(incrementalBuilt.command.commands).toContainEqual(
      expect.objectContaining({ type: 'update_node' }),
    );
  });

  it('无 draftKey 但结构已应用（仅目标）时，接线阶段走 compileVersionDraftWiring', () => {
    const svc = makeService();
    const existingItemId = addNode(svc, svc.rootId, '已有事项');
    const draft = parseVersionDraft({
      draftId: 'goal-only',
      version: svc.rootId,
      goals: [
        {
          key: 'g',
          name: '已有目标',
          content: '把已有事项挂上目标',
          items: [existingItemId],
        },
      ],
    });
    const early = compileVersionDraftProposal(svc.state, draft, {
      phase: 'wiring',
      proposalId: 'proposal:goal-only-wiring-early',
    });
    expect(early.ok).toBe(false);
    expect(early.findings.some((entry) => entry.code === 'phase_not_applied')).toBe(true);

    const structureBuilt = compileVersionDraftProposal(svc.state, draft, {
      proposalId: 'proposal:goal-only-structure',
    });
    expect(structureBuilt.ok).toBe(true);
    if (!structureBuilt.ok) return;
    const structureState = landProposal(svc.state, structureBuilt, 90_000);
    expect(hasVersionDraftEntities(structureState, draft.draftId)).toBe(false);

    const wiringBuilt = compileVersionDraftProposal(structureState, draft, {
      phase: 'wiring',
      proposalId: 'proposal:goal-only-wiring',
    });
    expect(wiringBuilt.ok).toBe(true);
    if (!wiringBuilt.ok) return;
    expect(wiringBuilt.mode).toBe('wiring');
    expect(wiringBuilt.command.commands).toEqual(
      compileVersionDraftWiring(structureState, draft),
    );
  });

  it('有 blocking 缺口时返回 findings，不构造提案、不写库', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'blocked-cycle',
      version: svc.rootId,
      goals: [{ key: 'g', name: '目标', content: '内容', items: ['a', 'b'] }],
      items: [
        { key: 'a', name: '事项 A', parent: 'b', criteria: ['可用'] },
        { key: 'b', name: '事项 B', parent: 'a', criteria: ['可用'] },
      ],
    });
    const before = JSON.stringify(svc.state);
    const built = compileVersionDraftProposal(svc.state, draft, {
      proposalId: 'proposal:blocked',
    });

    expect(built.ok).toBe(false);
    expect('command' in built).toBe(false);
    expect(built.commandCount).toBe(0);
    const blockingFinding = built.findings.find(
      (entry) => entry.code === 'parent_cycle',
    );
    expect(blockingFinding).toMatchObject({
      code: 'parent_cycle',
      severity: 'blocking',
      source: 'draft',
    });
    expect(built.blocking).toBeGreaterThan(0);
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('命令超过提案上限 49 条时拒绝，并提示按阶段或拆草案', () => {
    const svc = makeService();
    const goals = Array.from({ length: PLAN_COMMAND_LIMIT + 1 }, () => null).map(
      (_, index) => ({
        key: `g-${index}`,
        name: `目标 ${index}`,
        content: `内容 ${index}`,
        items: ['a'],
      }),
    );
    const draft = parseVersionDraft({
      draftId: 'too-many',
      version: svc.rootId,
      goals,
      items: [{ key: 'a', name: '唯一事项', system: 's', criteria: ['可用'] }],
      systems: [{ key: 's', name: '唯一系统' }],
    });
    // 50 个目标 + 系统 + 事项 => 结构阶段超过 49 条。
    const built = compileVersionDraftProposal(svc.state, draft, {
      proposalId: 'proposal:too-many',
    });
    expect(built.ok).toBe(false);
    expect('command' in built).toBe(false);
    const limitFinding = built.findings.find(
      (entry) => entry.code === 'too_many_structure_commands',
    );
    expect(limitFinding).toMatchObject({
      code: 'too_many_structure_commands',
      severity: 'blocking',
      source: 'limit',
    });
    expect(limitFinding?.message).toContain('49');
    expect(limitFinding?.message).toContain('拆分草案');
    expect(limitFinding?.message).toContain('按阶段');
  });
});
