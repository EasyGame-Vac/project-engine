import { describe, expect, it } from 'vitest';
import {
  HANDOFF_SCHEMA_VERSION,
  HANDOFF_SECTIONS,
  buildHandoff,
  buildInbox,
  buildWorkBrief,
  buildWorkReconcile,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  simulatePlan,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function planContext(planId: string, idStart = 1000) {
  return createSystemContext({
    ids: createSequentialIds(idStart),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'agent', type: 'agent' },
    plan: { id: planId, reason: '接手包测试' },
  });
}

function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

describe('接手包 handoff/v1', () => {
  it('空项目：固定分节与显式空态，同一 revision 输出稳定', () => {
    const svc = makeService();
    const first = buildHandoff(svc.state, { generatedAt: GENERATED_AT });
    const second = buildHandoff(svc.state, { generatedAt: GENERATED_AT });

    expect(HANDOFF_SECTIONS).toEqual(['focus', 'memory', 'pending', 'next', 'changes']);
    expect(first.schemaVersion).toBe(HANDOFF_SCHEMA_VERSION);
    expect(first.projectId).toBe(svc.state.project.id);
    expect(first.revision).toBe(svc.state.project.revision);
    expect(first.versionId).toBe(svc.state.project.rootId);
    expect(first.memory.entries).toEqual([]);
    expect(first.memory.total).toBe(0);
    expect(first.next.readyItems).toEqual([]);
    // 空项目仍会给出「先定义预期」的建议，不是伪造工作项。
    expect(first.next.advances.every((entry) => entry.kind === 'define_expectation')).toBe(
      true,
    );
    expect(first.next.totalAdvances).toBe(first.next.advances.length);
    expect(first.changes).toBeNull();
    expect(first.focus.firstReady).toBeNull();
    expect(first.focus.expectation).toBeNull();
    expect(first.focus.expectationStale).toBe(false);
    // 根版本未定义预期：作为阻断判断出现，但只是提示，不阻止任何命令。
    expect(first.focus.firstBlocking?.source).toBe('inbox');

    expect(Object.keys(first)).toEqual([
      'schemaVersion',
      'generatedAt',
      'projectId',
      'revision',
      'versionId',
      ...HANDOFF_SECTIONS,
    ]);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('版本范围：记忆 / 待判断 / 下一步只取聚焦版本，--version 可切换', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1');
    const v2 = addVersion(svc, 'V2');
    const item1 = addNode(svc, v1, '事项一', { status: 'in_progress' });
    const item2 = addNode(svc, v2, '事项二', { status: 'in_progress' });
    svc.dispatch({ type: 'set_version_expectation', versionId: v1, expectation: 'V1 预期' });
    svc.dispatch({ type: 'set_version_expectation', versionId: v2, expectation: 'V2 预期' });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item1,
      kind: 'implementation',
      content: '推进一',
      decisions: 'V1 决策',
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item2,
      kind: 'implementation',
      content: '推进二',
      decisions: 'V2 决策',
    });
    const risk2 = addNode(svc, v2, 'V2 风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });

    const expectedDefault = [v1, v2].sort((a, b) => a.localeCompare(b))[0]!;
    expect(buildHandoff(svc.state, { generatedAt: GENERATED_AT }).versionId).toBe(
      expectedDefault,
    );

    const one = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version: v1 });
    expect(one.versionId).toBe(v1);
    expect(one.focus.versionName).toBe('V1');
    const texts = one.memory.entries.map((entry) => entry.text);
    expect(texts).toContain('V1 预期');
    expect(texts).toContain('V1 决策');
    expect(texts).not.toContain('V2 预期');
    expect(texts).not.toContain('V2 决策');
    expect(one.next.readyItems.map((item) => item.id)).toContain(item1);
    expect(one.next.readyItems.map((item) => item.id)).not.toContain(item2);
    expect(JSON.stringify(one.pending)).not.toContain(risk2);

    const two = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version: v2 });
    expect(two.memory.entries.map((entry) => entry.text)).not.toContain('V1 决策');
    expect(JSON.stringify(two.pending)).toContain(risk2);
  });

  it('焦点：首个可开工事项与预期过期提示都来自既有投影', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '可开工事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    const fresh = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    expect(fresh.focus.firstReady?.id).toBe(item);
    expect(fresh.focus.expectation).toBe('预期');
    expect(fresh.focus.expectationStale).toBe(false);
    expect(fresh.focus.firstBlocking?.source).toBe('gap');
    expect(fresh.focus.firstBlocking?.code).toBe('missing_goal');

    const applied = simulatePlan(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '推进' }],
      planContext('p-stale'),
    );
    expect(applied.ok).toBe(true);
    const stale = buildHandoff(applied.state, { generatedAt: GENERATED_AT, version });
    expect(stale.focus.expectationStale).toBe(true);
  });

  it('--since：只聚合范围内的带 plan 变更，计划列表按上限截断', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    const since = svc.state.project.revision;

    const first = simulatePlan(
      svc.state,
      [{ type: 'set_progress', nodeId: item, value: 0.5 }],
      planContext('p-1'),
    );
    expect(first.ok).toBe(true);
    const second = simulatePlan(
      first.state,
      [{ type: 'add_criterion', nodeId: item, description: '条件' }],
      planContext('p-2', 1200),
    );
    expect(second.ok).toBe(true);

    const result = buildHandoff(second.state, {
      generatedAt: GENERATED_AT,
      version,
      sinceRevision: since,
    });
    expect(result.changes).not.toBeNull();
    expect(result.changes!.sinceRevision).toBe(since);
    expect(result.changes!.currentRevision).toBe(second.state.project.revision);
    expect(result.changes!.events).toBe(2);
    expect(result.changes!.plans.map((plan) => plan.planId).sort()).toEqual(['p-1', 'p-2']);
    expect(result.changes!.truncated).toBe(false);

    const limited = buildHandoff(second.state, {
      generatedAt: GENERATED_AT,
      version,
      sinceRevision: since,
      limit: 1,
    });
    expect(limited.changes!.plans).toHaveLength(1);
    expect(limited.changes!.truncated).toBe(true);
  });

  it('--limit：每节限量且保留截断前总数', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    for (let index = 0; index < 7; index += 1) {
      svc.dispatch({
        type: 'add_progress_record',
        nodeId: item,
        kind: 'implementation',
        content: `推进 ${index}`,
        decisions: `决策 ${index}`,
      });
    }

    const full = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    const limited = buildHandoff(svc.state, {
      generatedAt: GENERATED_AT,
      version,
      limit: 2,
    });
    expect(limited.memory.entries).toHaveLength(2);
    expect(limited.memory.total).toBe(full.memory.total);
    expect(limited.memory.truncated).toBe(true);
    expect(limited.next.readyItems.length).toBeLessThanOrEqual(2);
    expect(limited.next.advances.length).toBeLessThanOrEqual(2);
    expect(limited.pending.groups.flatMap((group) => group.entries).length).toBeLessThanOrEqual(2);
  });

  it('只读：不修改 state、不产生事件、revision 不变', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '推进',
      decisions: '决策',
    });
    const before = JSON.parse(JSON.stringify(svc.state)) as typeof svc.state;
    const events = svc.state.events.length;
    const revision = svc.state.project.revision;

    buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });

    expect(svc.state).toEqual(before);
    expect(svc.state.events).toHaveLength(events);
    expect(svc.state.project.revision).toBe(revision);
  });

  it('参数非法 fail fast：limit、since、版本', () => {
    const svc = makeService();
    expect(
      catchDomainError(() => buildHandoff(svc.state, { generatedAt: GENERATED_AT, limit: 0 }))
        .code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        buildHandoff(svc.state, {
          generatedAt: GENERATED_AT,
          sinceRevision: svc.state.project.revision + 1,
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        buildHandoff(svc.state, { generatedAt: GENERATED_AT, version: '不存在的版本' }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
  });

  it('决策记录进入记忆分节：裁决后读回裁决，supersedes 旧决定标为 superseded', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: 'V1 预期',
    });
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:old',
      title: '旧决定',
      question: '是否保留旧方案？',
      reason: '需要裁决',
      options: [
        { key: 'keep', label: '保留旧方案', commands: [] },
        { key: 'drop', label: '放弃旧方案', commands: [] },
      ],
    });

    const open = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    const openEntries = open.memory.entries.filter((entry) => entry.kind === 'decision_record');
    expect(openEntries).toHaveLength(1);
    expect(openEntries[0]!.text).toContain('旧决定');
    expect(openEntries[0]!.text).toContain('是否保留旧方案？');
    expect(openEntries[0]!.source.id).toBe('decision:old');

    const resolved = svc.dispatch({
      type: 'resolve_decision',
      decisionId: 'decision:old',
      optionKey: 'keep',
      reason: '旧方案仍有效',
    })[0]!;
    const afterResolve = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    const resolvedEntries = afterResolve.memory.entries.filter(
      (entry) => entry.kind === 'decision_record' && entry.source.id === 'decision:old',
    );
    expect(resolvedEntries).toHaveLength(1);
    expect(resolvedEntries[0]!.text).toContain('保留旧方案');
    expect(resolvedEntries[0]!.reason).toBe('旧方案仍有效');
    expect(resolvedEntries[0]!.source.revision).toBe(resolved.projectRevision);

    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:new',
      title: '新决定',
      reason: '重新评估',
      supersedes: ['decision:old'],
      options: [{ key: 'new', label: '采用新方案', commands: [] }],
    });
    const afterSupersede = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    const activeDecisions = afterSupersede.memory.entries.filter(
      (entry) => entry.kind === 'decision_record',
    );
    expect(activeDecisions.map((entry) => entry.source.id)).toEqual(['decision:new']);
    expect(activeDecisions[0]!.status).toBe('active');
  });
});


describe('接手包 pending 契约偏差', () => {
  type Service = ReturnType<typeof makeService>;

  function setupContract(svc: Service) {
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '契约事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: 'V1 预期',
    });
    svc.dispatch({
      type: 'create_goal',
      name: 'V1 目标',
      content: '交付内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '契约条件',
      required: true,
    });
    const criterionId = svc.state.items[item]!.criteria.at(-1)!.id;
    svc.dispatch({
      type: 'record_work_contract',
      itemId: item,
      criteriaIds: [criterionId],
      intent: '完成这一回合',
      stopConditions: ['验收通过'],
      reason: '测试契约',
    });
    return { version, item, criterionId };
  }

  it('pending 带出未确认 blocking 与已确认偏差，遵守每节上限且与 brief / inbox 一致', () => {
    const svc = makeService();
    const { version, item, criterionId } = setupContract(svc);
    svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'criterion_unmet',
      entityId: criterionId,
      reason: '确认未满足',
    });

    const reconcile = buildWorkReconcile(svc.state, item);
    const handoff = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    const pending = handoff.pending.groups.flatMap((group) => group.entries);
    const blocking = handoff.pending.groups.find((group) => group.severity === 'blocking');
    const blockingContract = blocking?.entries.filter(
      (entry) => entry.type === 'contract_deviation',
    );
    expect(blockingContract?.map((entry) => entry.sourceId)).toEqual(['no_evidence']);
    expect(pending.find((entry) => entry.sourceId === 'criterion_unmet')?.severity).toBe('info');
    expect(pending.find((entry) => entry.sourceId === 'criterion_unmet')?.message).toContain(
      '确认未满足',
    );

    const inboxResult = buildInbox(svc.state, { generatedAt: GENERATED_AT, version });
    const brief = buildWorkBrief(svc.state, item, { generatedAt: GENERATED_AT });
    expect(brief.contractDeviations.entries).toEqual(reconcile.deviations);
    expect(
      inboxResult.entries.filter((entry) => entry.type === 'contract_deviation').map((entry) => entry.sourceId),
    ).toEqual(['no_evidence', 'criterion_unmet']);
    expect(pending.find((entry) => entry.sourceId === 'no_evidence')?.closeHint).toBe(
      inboxResult.entries.find((entry) => entry.sourceId === 'no_evidence')?.closeHint,
    );

    // 每节上限：limit=1 时 pending 只保留第一条（blocking 优先），并保留截断前总数。
    const limited = buildHandoff(svc.state, {
      generatedAt: GENERATED_AT,
      version,
      limit: 1,
    });
    const limitedEntries = limited.pending.groups.flatMap((group) => group.entries);
    expect(limitedEntries).toHaveLength(1);
    expect(limitedEntries[0]?.type).toBe('contract_deviation');
    expect(limitedEntries[0]?.sourceId).toBe('no_evidence');
    expect(limited.pending.truncated).toBe(true);
    expect(limited.pending.total).toBeGreaterThan(1);

    // 事实修复后 pending 不再出现契约偏差。
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://fixed.txt',
      criterionIds: [criterionId],
    });
    expect(
      buildHandoff(svc.state, { generatedAt: GENERATED_AT, version }).pending.groups
        .flatMap((group) => group.entries)
        .some((entry) => entry.type === 'contract_deviation'),
    ).toBe(false);
  });
});

describe('接手包 pending 范围漂移', () => {
  it('消费同一 scope_drift 条目：未解释漂移 warning，已解释漂移不入队', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    svc.dispatch({ type: 'set_version_expectation', versionId: version, expectation: 'V1 预期' });
    const goal = svc.dispatch({
      type: 'create_goal',
      name: '目标 A',
      content: '目标 A 的内容',
      scope: 'version',
      versionId: version,
    })[0]!.nodeId!;
    svc.dispatch({
      type: 'record_alignment',
      versionId: version,
      promise: svc.state.versions[version]!.description,
      clauses: [{ key: 'c1', text: '未覆盖子句', goalIds: [] }],
      supportGoals: [],
      reason: '测试对账',
    });

    const options = { generatedAt: GENERATED_AT, version, limit: 50 };
    const inbox = buildInbox(svc.state, options);
    const handoff = buildHandoff(svc.state, options);
    const inboxDrift = inbox.entries.filter((entry) => entry.type === 'scope_drift');
    const pendingDrift = handoff.pending.groups
      .flatMap((group) => group.entries)
      .filter((entry) => entry.type === 'scope_drift');

    // 接手包不另算：pending 里的条目与 inbox 完全一致。
    expect(pendingDrift).toEqual(inboxDrift);
    expect(pendingDrift.map((entry) => entry.entityId)).toEqual([
      `scope_drift:${version}:clause:c1`,
      `scope_drift:${version}:goal:${goal}`,
    ]);
    expect(pendingDrift.every((entry) => entry.severity === 'warning')).toBe(true);

    svc.dispatch({
      type: 'record_scope_change',
      versionId: version,
      targetKind: 'clause',
      targetId: 'c1',
      targetSnapshot: '未覆盖子句',
      resolution: 'keep',
      reason: '有意调整',
    });
    svc.dispatch({
      type: 'record_scope_change',
      versionId: version,
      targetKind: 'goal',
      targetId: goal,
      targetSnapshot: '目标 A',
      resolution: 'defer',
      reason: '下版再做',
    });

    const explainedHandoff = buildHandoff(svc.state, options);
    expect(
      explainedHandoff.pending.groups
        .flatMap((group) => group.entries)
        .filter((entry) => entry.type === 'scope_drift'),
    ).toEqual([]);
  });
});

describe('接手包 round 分节', () => {
  it('关闭的回合进入接手包：最近关闭摘要与遗留项可见，无回合时字段省略', () => {
    const svc = makeService('回合接手');
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '登录事项', { status: 'in_progress' });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '能登录', required: true });

    // 没有任何回合数据：分节省略，旧输出不变。
    const empty = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    expect(empty.round).toBeUndefined();
    expect(Object.keys(empty)).not.toContain('round');

    svc.dispatch({ type: 'open_round', itemId: item, intent: '排查登录', reason: '用户反馈' });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '修复登录',
    });
    svc.dispatch({ type: 'close_round', itemId: item, summary: '登录已修复', reason: '已验证' });

    const handoff = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    expect(handoff.round).toBeDefined();
    expect(handoff.round!.closedTotal).toBe(1);
    expect(handoff.round!.open.entries).toEqual([]);
    expect(handoff.round!.latestClosed?.close?.summary).toBe('登录已修复');
    expect(handoff.round!.latestClosed?.window.total).toBe(1);
    // 必要验收条件未满足：关闭后仍是遗留项。
    expect(handoff.round!.unresolved.openQuestions.total).toBeGreaterThan(0);
    expect(
      handoff.round!.unresolved.openQuestions.entries.some(
        (entry) => entry.source === 'criterion',
      ),
    ).toBe(true);

    // 同一 revision 输出稳定。
    expect(JSON.stringify(buildHandoff(svc.state, { generatedAt: GENERATED_AT, version }))).toBe(
      JSON.stringify(handoff),
    );
  });

  it('分节遵守 limit 并保留截断标记；版本子树外的回合不进入接手包', () => {
    const svc = makeService('回合接手');
    const version = addVersion(svc, 'V1');
    const other = addVersion(svc, 'V2');
    const itemA = addNode(svc, version, 'A');
    const itemB = addNode(svc, version, 'B');
    const outside = addNode(svc, other, '别处');
    svc.dispatch({ type: 'open_round', itemId: itemA, intent: 'A 轮', reason: '开始 A' });
    svc.dispatch({ type: 'open_round', itemId: itemB, intent: 'B 轮', reason: '开始 B' });
    svc.dispatch({ type: 'open_round', itemId: outside, intent: '外部回合', reason: '不该出现' });

    const limited = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version, limit: 1 });
    expect(limited.round!.open.entries).toHaveLength(1);
    expect(limited.round!.open.total).toBe(2);
    expect(limited.round!.open.truncated).toBe(true);
    // 最近开启的回合优先。
    expect(limited.round!.open.entries[0]?.itemId).toBe(itemB);
    expect(JSON.stringify(limited.round)).not.toContain(outside);
    expect(JSON.stringify(limited.round)).not.toContain('外部回合');
  });
});
