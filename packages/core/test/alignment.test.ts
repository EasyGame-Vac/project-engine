import { describe, expect, it } from 'vitest';
import {
  ALIGNMENT_MAP_SCHEMA_VERSION,
  ALIGNMENT_PACKET_SCHEMA_VERSION,
  ALIGNMENT_SCHEMA_VERSION,
  ALIGNMENT_REPAIR_NAME_MAX_LENGTH,
  ALIGNMENT_STALE_REASONS,
  buildAlignment,
  buildAlignmentPacket,
  buildScope,
  createSequentialIds,
  createSystemContext,
  draftAlignmentRepair,
  simulatePlan,
  type Command,
  type DomainEvent,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type RecordAlignmentCommand = Extract<Command, { type: 'record_alignment' }>;
type RecordScopeCommand = Extract<Command, { type: 'record_scope_change' }>;

function addVersion(
  svc: ProjectService,
  name: string,
  delivery = '交付一句话',
): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function addGoal(svc: ProjectService, versionId: string, name: string): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
  })[0]!.nodeId!;
}

function recordAlignment(
  svc: ProjectService,
  versionId: string,
  overrides: Partial<RecordAlignmentCommand> = {},
): DomainEvent {
  const delivery = svc.state.versions[versionId]?.description ?? '';
  return svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: delivery,
    clauses: [{ key: 'clause-1', text: '第一条子句', goalIds: [] }],
    supportGoals: [],
    reason: '核对版本交付与目标映射',
    ...overrides,
  })[0]!;
}

function recordScope(
  svc: ProjectService,
  versionId: string,
  overrides: Partial<RecordScopeCommand> = {},
): DomainEvent {
  return svc.dispatch({
    type: 'record_scope_change',
    versionId,
    targetKind: 'clause',
    targetId: 'clause-1',
    targetSnapshot: '第一条子句',
    resolution: 'keep',
    reason: '有意的范围调整',
    ...overrides,
  })[0]!;
}

describe('对账 alignment/v1', () => {
  it('协议常量固定，上下文包只读、字段齐全且同 revision 稳定', () => {
    expect(ALIGNMENT_SCHEMA_VERSION).toBe('alignment/v1');
    expect(ALIGNMENT_PACKET_SCHEMA_VERSION).toBe('alignment-packet/v1');
    expect(ALIGNMENT_MAP_SCHEMA_VERSION).toBe('alignment-map/v1');
    expect(ALIGNMENT_STALE_REASONS).toEqual([
      'promise_changed',
      'goal_added',
      'goal_removed',
    ]);

    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '这一版交付对账');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '对账可读回',
    });
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');
    const cancelledGoal = addGoal(svc, version, '已取消目标');
    svc.dispatch({
      type: 'delete_goal',
      goalId: cancelledGoal,
      reason: '不再需要',
      removalKind: 'redirected',
    });

    const system = addNode(svc, svc.rootId, '系统', { type: 'system' });
    const item = addNode(svc, version, '事项 1', {
      status: 'in_progress',
      goal: '事项目标',
    });
    svc.dispatch({ type: 'link_system', nodeId: item, systemId: system });
    const cancelledItem = addNode(svc, version, '取消的事项');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelledItem, reason: '不做' });

    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: version,
      question: '版本问询？',
      options: [{ label: '是' }, { label: '否', tradeoff: '成本' }],
      blocking: true,
    });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '版本记忆条目',
      scope: 'version',
      scopeId: version,
    });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '项目记忆条目',
      scope: 'project',
    });

    const before = JSON.stringify(svc.state);
    const packet = buildAlignmentPacket(svc.state, version, { generatedAt: GENERATED_AT });
    const again = buildAlignmentPacket(svc.state, version, { generatedAt: GENERATED_AT });

    expect(packet).toEqual(again);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(packet.schemaVersion).toBe(ALIGNMENT_PACKET_SCHEMA_VERSION);
    expect(packet.generatedAt).toBe(GENERATED_AT);
    expect(packet.projectId).toBe(svc.state.project.id);
    expect(packet.revision).toBe(svc.state.project.revision);
    expect(packet.version).toEqual({
      id: version,
      name: 'V0.1',
      delivery: '这一版交付对账',
      expectation: '对账可读回',
    });
    expect(packet.goals.map((goal) => goal.id)).toEqual([goalA, goalB]);
    expect(packet.goals[0]).toMatchObject({
      id: goalA,
      name: '目标 A',
      content: '目标 A 的内容',
      kind: 'implementation',
      status: 'draft',
      itemIds: [],
    });
    expect(packet.items.map((entry) => entry.id)).toEqual([item]);
    expect(packet.items[0]).toMatchObject({
      id: item,
      name: '事项 1',
      status: 'in_progress',
      goal: '事项目标',
      systemIds: [system],
    });
    expect(packet.memory.map((entry) => entry.text)).toEqual(
      expect.arrayContaining(['版本记忆条目', '项目记忆条目']),
    );
    expect(packet.inquiries).toHaveLength(1);
    expect(packet.inquiries[0]).toMatchObject({
      question: '版本问询？',
      blocking: true,
      options: [
        { label: '是', tradeoff: null },
        { label: '否', tradeoff: '成本' },
      ],
    });
    expect(packet.outputContract).toEqual({
      schemaVersion: ALIGNMENT_MAP_SCHEMA_VERSION,
      clauses: { min: 1, max: 12 },
      key: { pattern: '^[A-Za-z0-9._-]+$', minLength: 1, maxLength: 64 },
      text: { minLength: 1, maxLength: 500 },
      goalIdsPerClause: { min: 0, max: 20 },
      supportReason: { minLength: 1, max: 500 },
      reason: { minLength: 1, max: 2000 },
      referenceSource: 'packet.goals',
    });
  });

  it('上下文包上限：事项 200、记忆 20、未回答问询 20', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '基础事项');
    const base = svc.state.items[item]!;
    const items = { ...svc.state.items };
    const itemParents = [...svc.state.itemParents];
    for (let index = 0; index < 205; index += 1) {
      const id = `bulk-${String(index).padStart(3, '0')}`;
      items[id] = { ...base, id, name: `批量事项 ${index}` };
      itemParents.push({ itemId: id, parentId: version });
    }
    for (let index = 0; index < 25; index += 1) {
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'project',
        question: `问询 ${index}？`,
        options: [{ label: '好' }],
        blocking: false,
      });
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'note',
        text: `记忆 ${index}`,
        scope: 'project',
      });
    }
    const state = { ...svc.state, items, itemParents };

    const packet = buildAlignmentPacket(state, version, { generatedAt: GENERATED_AT });
    expect(packet.items).toHaveLength(200);
    expect(packet.memory).toHaveLength(20);
    expect(packet.inquiries).toHaveLength(20);
  });

  it('record_alignment 只追加一条 alignment.recorded：字段规范化，实体不变，revision +1', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');
    const goals = svc.state.goals;
    const items = svc.state.items;
    const versions = svc.state.versions;
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const event = recordAlignment(svc, version, {
      promise: '  交付 A  ',
      clauses: [
        { key: ' c1 ', text: ' 子句一 ', goalIds: [goalA] },
        { key: 'c2', text: '子句二', goalIds: [goalB], note: ' 说明 ' },
      ],
      supportGoals: [],
      reason: '  原因  ',
    });

    expect(event.type).toBe('alignment.recorded');
    expect(event.nodeId).toBe(version);
    expect(event.payload).toEqual({
      alignmentId: expect.any(String),
      versionId: version,
      promise: '交付 A',
      clauses: [
        { key: 'c1', text: '子句一', goalIds: [goalA], note: null },
        { key: 'c2', text: '子句二', goalIds: [goalB], note: '说明' },
      ],
      supportGoals: [],
      reason: '原因',
      reviewedRevision: revision,
    });
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events).toHaveLength(eventCount + 1);
    expect(svc.state.goals).toEqual(goals);
    expect(svc.state.items).toEqual(items);
    expect(svc.state.versions).toEqual(versions);
  });

  it('record_alignment 参数校验：承诺、版本、目标归属、重复、空子句全部 fail fast 且不落库', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const otherVersion = addVersion(svc, 'V0.2', '交付 B');
    const goalA = addGoal(svc, version, '目标 A');
    const otherGoal = addGoal(svc, otherVersion, '别的版本目标');
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const cases: Array<{ run: () => unknown; code: string; label: string }> = [
      {
        label: '承诺不一致',
        run: () => recordAlignment(svc, version, { promise: '交付 B' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '版本不存在',
        run: () => recordAlignment(svc, 'missing-version'),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '目标不属于版本',
        run: () =>
          recordAlignment(svc, version, {
            clauses: [{ key: 'c1', text: '子句', goalIds: [otherGoal] }],
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '目标跨子句重复',
        run: () =>
          recordAlignment(svc, version, {
            clauses: [
              { key: 'c1', text: '子句一', goalIds: [goalA] },
              { key: 'c2', text: '子句二', goalIds: [goalA] },
            ],
          }),
        code: 'DUPLICATE',
      },
      {
        label: '同一子句内目标重复',
        run: () =>
          recordAlignment(svc, version, {
            clauses: [{ key: 'c1', text: '子句', goalIds: [goalA, goalA] }],
          }),
        code: 'DUPLICATE',
      },
      {
        label: 'key 重复',
        run: () =>
          recordAlignment(svc, version, {
            clauses: [
              { key: 'c1', text: '子句一', goalIds: [] },
              { key: ' c1 ', text: '子句二', goalIds: [] },
            ],
          }),
        code: 'DUPLICATE',
      },
      {
        label: 'key 含非法字符',
        run: () =>
          recordAlignment(svc, version, {
            clauses: [{ key: 'a b', text: '子句', goalIds: [] }],
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空子句表',
        run: () => recordAlignment(svc, version, { clauses: [] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '子句超过 12 条',
        run: () =>
          recordAlignment(svc, version, {
            clauses: Array.from({ length: 13 }, (_, index) => ({
              key: `c${index}`,
              text: '子句',
              goalIds: [],
            })),
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '子句文本为空',
        run: () =>
          recordAlignment(svc, version, {
            clauses: [{ key: 'c1', text: '   ', goalIds: [] }],
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '支撑目标与子句重复',
        run: () =>
          recordAlignment(svc, version, {
            clauses: [{ key: 'c1', text: '子句', goalIds: [goalA] }],
            supportGoals: [{ goalId: goalA, reason: '支撑' }],
          }),
        code: 'DUPLICATE',
      },
      {
        label: '整体原因为空',
        run: () => recordAlignment(svc, version, { reason: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const entry of cases) {
      const error = catchDomainError(entry.run);
      expect(error.code, entry.label).toBe(entry.code);
    }

    const mismatch = catchDomainError(() =>
      recordAlignment(svc, version, { promise: '交付 B' }),
    );
    expect(mismatch.message).toContain('交付 A');
    expect(mismatch.details).toMatchObject({ current: '交付 A', promise: '交付 B' });

    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('已取消版本拒绝记录对账', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    svc.dispatch({ type: 'cancel_node', nodeId: version, reason: '取消版本' });
    const error = catchDomainError(() => recordAlignment(svc, version));
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.details).toMatchObject({ versionId: version, status: 'cancelled' });
  });

  it('covered 只看引用目标是否仍存在且非取消；unmapped 只列版本内非取消目标', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');
    const goalC = addGoal(svc, version, '目标 C');
    const unmapped = addGoal(svc, version, '未映射目标');
    recordAlignment(svc, version, {
      clauses: [
        { key: 'a-b', text: '引用 A 与 B', goalIds: [goalA, goalB] },
        { key: 'only-c', text: '只引用 C', goalIds: [goalC] },
      ],
    });

    const initial = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(initial.status).toBe('stale');
    expect(initial.staleReasons).toEqual(['goal_added']);
    expect(initial.unmappedGoals.map((goal) => goal.id)).toEqual([unmapped]);
    expect(initial.clauses.map((clause) => clause.covered)).toEqual([true, true]);
    expect(initial.counts).toMatchObject({
      clauses: 2,
      covered: 2,
      uncovered: 0,
      mappedGoals: 3,
      unmappedGoals: 1,
      supportGoals: 0,
    });

    for (const goalId of [goalA, goalB]) {
      svc.dispatch({
        type: 'delete_goal',
        goalId,
        reason: '不再需要',
        removalKind: 'redirected',
      });
    }
    const after = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(after.clauses.map((clause) => clause.covered)).toEqual([false, true]);
    expect(after.clauses[0]!.goals).toEqual([
      expect.objectContaining({ id: goalA, exists: true, cancelled: true }),
      expect.objectContaining({ id: goalB, exists: true, cancelled: true }),
    ]);
    expect(after.counts).toMatchObject({ covered: 1, uncovered: 1 });
    expect(after.staleReasons).toContain('goal_removed');
  });

  it('三种 stale 原因按固定顺序输出：promise_changed / goal_added / goal_removed', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');
    const goalC = addGoal(svc, version, '目标 C');
    recordAlignment(svc, version, {
      clauses: [{ key: 'c1', text: '子句', goalIds: [goalA, goalB] }],
      supportGoals: [{ goalId: goalC, reason: '支撑' }],
    });

    const current = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(current.status).toBe('current');
    expect(current.staleReasons).toEqual([]);
    expect(current.supportGoals).toEqual([
      { goalId: goalC, reason: '支撑', status: 'draft', exists: true },
    ]);

    svc.dispatch({ type: 'update_node', nodeId: version, patch: { goal: '交付 B' } });
    const promiseChanged = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(promiseChanged.status).toBe('stale');
    expect(promiseChanged.staleReasons).toEqual(['promise_changed']);

    addGoal(svc, version, '新增目标');
    const goalAdded = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(goalAdded.staleReasons).toEqual(['promise_changed', 'goal_added']);

    svc.dispatch({
      type: 'delete_goal',
      goalId: goalB,
      reason: '移除',
      removalKind: 'redirected',
    });
    const goalRemoved = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(goalRemoved.staleReasons).toEqual([
      'promise_changed',
      'goal_added',
      'goal_removed',
    ]);
  });

  it('没有记录时 status=missing、latest=null；同一 revision 投影确定且只读', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    addGoal(svc, version, '目标 A');

    const missing = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(missing.status).toBe('missing');
    expect(missing.latest).toBeNull();
    expect(missing.staleReasons).toEqual([]);
    expect(missing.counts).toEqual({
      clauses: 0,
      covered: 0,
      uncovered: 0,
      explainedClauses: 0,
      unexplainedClauses: 0,
      mappedGoals: 0,
      unmappedGoals: 1,
      explainedGoals: 0,
      unexplainedGoals: 1,
      supportGoals: 0,
      decisions: 0,
      invalidDecisions: 0,
      drift: 1,
    });

    recordAlignment(svc, version);
    const before = JSON.stringify(svc.state);
    const first = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    const second = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('演示：部分映射 → 第二子句 uncovered / 目标 unmapped → 修改交付后 stale / promise_changed', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');

    const before = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(before.status).toBe('missing');

    recordAlignment(svc, version, {
      clauses: [
        { key: 'first', text: '第一条子句', goalIds: [goalA] },
        { key: 'second', text: '第二条子句', goalIds: [] },
      ],
    });

    const after = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(after.clauses.map((clause) => clause.covered)).toEqual([true, false]);
    expect(after.unmappedGoals.map((goal) => goal.id)).toEqual([goalB]);
    expect(after.counts).toMatchObject({ covered: 1, uncovered: 1, unmappedGoals: 1 });

    svc.dispatch({ type: 'update_node', nodeId: version, patch: { goal: '交付 B' } });
    const changed = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(changed.status).toBe('stale');
    expect(changed.staleReasons).toContain('promise_changed');
  });

  it('旧 / 坏 payload 容错：坏记录跳过，旧记录缺字段保持 null / 空数组', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, {
      clauses: [{ key: 'valid', text: '有效子句', goalIds: [goalA] }],
    });
    const base = svc.state.events[svc.state.events.length - 1]!;
    const bad: DomainEvent = {
      ...base,
      eventId: 'event-bad',
      projectRevision: base.projectRevision + 1,
      payload: { alignmentId: 'bad', versionId: version },
    };
    const old: DomainEvent = {
      ...base,
      eventId: 'event-old',
      projectRevision: base.projectRevision + 2,
      payload: {
        alignmentId: 'alignment-old',
        versionId: version,
        promise: '交付 A',
        clauses: [{ key: 'old', text: '旧子句', goalIds: [goalA] }],
      },
    };
    const state = { ...svc.state, events: [...svc.state.events, bad, old] };

    const alignment = buildAlignment(state, version, { generatedAt: GENERATED_AT });
    expect(alignment.latest).not.toBeNull();
    expect(alignment.latest!.alignmentId).toBe('alignment-old');
    expect(alignment.latest!.supportGoals).toEqual([]);
    expect(alignment.latest!.reason).toBeNull();
    expect(alignment.latest!.reviewedRevision).toBeNull();
    expect(alignment.clauses).toEqual([
      {
        key: 'old',
        text: '旧子句',
        goalIds: [goalA],
        goals: [
          { id: goalA, name: '目标 A', status: 'draft', exists: true, cancelled: false },
        ],
        covered: true,
        explained: true,
        decision: null,
        invalidDecision: null,
        note: null,
      },
    ]);
  });

  it('范围决定解释漂移但不改写事实：explained / decision / counts 与 scope 一致', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');
    recordAlignment(svc, version, {
      clauses: [
        { key: 'c1', text: '已覆盖子句', goalIds: [goalA] },
        { key: 'c2', text: '未覆盖子句', goalIds: [] },
      ],
    });
    recordScope(svc, version, {
      targetId: 'c2',
      targetSnapshot: '未覆盖子句',
      resolution: 'keep',
      reason: '有意的范围调整',
    });
    recordScope(svc, version, {
      targetKind: 'goal',
      targetId: goalB,
      targetSnapshot: '目标 B',
      resolution: 'defer',
      reason: '下一版再做',
    });

    const before = JSON.stringify(svc.state);
    const alignment = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    const scope = buildScope(svc.state, version, { generatedAt: GENERATED_AT });

    const clause = alignment.clauses.find((entry) => entry.key === 'c2')!;
    // 原始事实仍是未覆盖，决定只附加解释。
    expect(clause.covered).toBe(false);
    expect(clause.explained).toBe(true);
    expect(clause.decision).toMatchObject({
      targetKind: 'clause',
      targetId: 'c2',
      resolution: 'keep',
      reason: '有意的范围调整',
      valid: true,
      invalidReason: null,
    });
    expect(clause.decision?.decisionId).toEqual(expect.any(String));
    expect(clause.invalidDecision).toBeNull();

    const goal = alignment.unmappedGoals.find((entry) => entry.id === goalB)!;
    // 仍然列在未映射目标里，不把决定写成已映射。
    expect(goal).toMatchObject({ id: goalB, explained: true });
    expect(goal.decision).toMatchObject({ targetKind: 'goal', resolution: 'defer' });

    expect(alignment.counts).toMatchObject({
      clauses: 2,
      covered: 1,
      uncovered: 1,
      explainedClauses: 1,
      unexplainedClauses: 0,
      mappedGoals: 1,
      unmappedGoals: 1,
      explainedGoals: 1,
      unexplainedGoals: 0,
      decisions: 2,
      invalidDecisions: 0,
      drift: 0,
    });
    // 同一决定在 scope 与 alignment 上口径一致。
    expect(scope.counts).toMatchObject({
      covered: alignment.counts.covered,
      uncovered: alignment.counts.uncovered,
      explainedClauses: alignment.counts.explainedClauses,
      unexplainedClauses: alignment.counts.unexplainedClauses,
      mappedGoals: alignment.counts.mappedGoals,
      unmappedGoals: alignment.counts.unmappedGoals,
      explainedGoals: alignment.counts.explainedGoals,
      unexplainedGoals: alignment.counts.unexplainedGoals,
      invalidDecisions: alignment.counts.invalidDecisions,
      drift: alignment.counts.drift,
    });
    expect(buildAlignment(svc.state, version, { generatedAt: GENERATED_AT })).toEqual(alignment);
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('失效决定显式失效、不解释漂移，并保留原始未覆盖 / 未映射事实', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goal = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, {
      clauses: [{ key: 'c1', text: '旧子句', goalIds: [] }],
    });
    recordScope(svc, version, {
      targetId: 'c1',
      targetSnapshot: '旧子句',
      resolution: 'keep',
    });
    recordScope(svc, version, {
      targetKind: 'goal',
      targetId: goal,
      targetSnapshot: '目标 A',
      resolution: 'add',
    });

    // 重新对账 + 目标改名：两条旧决定都快照失效。
    recordAlignment(svc, version, {
      clauses: [{ key: 'c1', text: '新子句', goalIds: [] }],
    });
    svc.dispatch({ type: 'update_goal', goalId: goal, patch: { name: '目标 A 改名' } });

    const alignment = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    const clause = alignment.clauses.find((entry) => entry.key === 'c1')!;
    expect(clause.covered).toBe(false);
    expect(clause.explained).toBe(false);
    expect(clause.decision).toBeNull();
    expect(clause.invalidDecision).toMatchObject({
      targetId: 'c1',
      resolution: 'keep',
      valid: false,
      invalidReason: 'snapshot_changed',
    });

    const goalView = alignment.unmappedGoals.find((entry) => entry.id === goal)!;
    expect(goalView.explained).toBe(false);
    expect(goalView.decision).toBeNull();
    expect(goalView.invalidDecision).toMatchObject({
      targetId: goal,
      resolution: 'add',
      valid: false,
      invalidReason: 'snapshot_changed',
    });

    expect(alignment.counts).toMatchObject({
      covered: 0,
      uncovered: 1,
      explainedClauses: 0,
      unexplainedClauses: 1,
      mappedGoals: 0,
      unmappedGoals: 1,
      explainedGoals: 0,
      unexplainedGoals: 1,
      decisions: 0,
      invalidDecisions: 2,
      drift: 2,
    });
  });
});

describe('draftAlignmentRepair 对账修复骨架', () => {
  const forbidden = new Set([
    'complete_node',
    'cancel_node',
    'delete_node',
    'delete_goal',
  ]);

  function repairContext(svc: ProjectService) {
    return createSystemContext({
      ids: createSequentialIds(),
      clock: () => svc.state.project.updatedAt,
      actor: { id: 'tester', type: 'user' },
    });
  }

  it('uncovered 子句生成 create_goal：TODO 内容、version 范围、真实 versionId，且只读确定', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, {
      clauses: [
        { key: 'covered', text: '已覆盖子句', goalIds: [goalA] },
        { key: 'open', text: '未覆盖子句', goalIds: [] },
      ],
    });
    const alignment = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(alignment.status).toBe('current');

    const before = JSON.stringify(svc.state);
    const commands = draftAlignmentRepair(svc.state, version);
    expect(commands).toEqual([
      {
        type: 'create_goal',
        scope: 'version',
        versionId: version,
        name: '未覆盖子句',
        content: expect.stringMatching(/^TODO: /),
        kind: 'implementation',
      },
    ]);
    expect(commands.every((command) => !forbidden.has(command.type))).toBe(true);
    expect(draftAlignmentRepair(svc.state, version)).toEqual(commands);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(simulatePlan(svc.state, commands, repairContext(svc)).ok).toBe(true);
  });

  it('create_goal 名称按子句文本截断到 200，内容说明承诺子句', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const longText = '长'.repeat(260);
    recordAlignment(svc, version, {
      clauses: [{ key: 'long', text: longText, goalIds: [] }],
    });

    const commands = draftAlignmentRepair(svc.state, version);
    expect(commands).toHaveLength(1);
    const command = commands[0]!;
    if (command.type !== 'create_goal') throw new Error('应为 create_goal');
    expect(command.name).toBe(longText.slice(0, ALIGNMENT_REPAIR_NAME_MAX_LENGTH));
    expect(command.name).toHaveLength(200);
    expect(command.content.startsWith('TODO: ')).toBe(true);
    expect(command.content).toContain(longText);
  });

  it('unmapped 目标生成 update_goal：只在 content 末尾追加 TODO，不删除、不改状态', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    const original = svc.state.goals[goalA]!.content;

    const commands = draftAlignmentRepair(svc.state, version);
    expect(commands).toHaveLength(1);
    const command = commands[0]!;
    if (command.type !== 'update_goal') throw new Error('应为 update_goal');
    expect(command.goalId).toBe(goalA);
    expect(Object.keys(command.patch)).toEqual(['content']);
    expect(command.patch.content).toBe(`${original} TODO: 确认是否服务承诺：`);
    expect(simulatePlan(svc.state, commands, repairContext(svc)).ok).toBe(true);
  });

  it('status=stale 时只提示重新对账，不生成任何命令', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, {
      clauses: [{ key: 'c1', text: '子句', goalIds: [goalA] }],
    });
    addGoal(svc, version, '新增目标');
    expect(buildAlignment(svc.state, version, { generatedAt: GENERATED_AT }).status).toBe(
      'stale',
    );
    expect(draftAlignmentRepair(svc.state, version)).toEqual([]);

    svc.dispatch({ type: 'update_node', nodeId: version, patch: { goal: '交付 B' } });
    expect(buildAlignment(svc.state, version, { generatedAt: GENERATED_AT }).status).toBe(
      'stale',
    );
    expect(draftAlignmentRepair(svc.state, version)).toEqual([]);
  });

  it('没有缺口时返回空数组，不编造命令', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付 A');
    const goalA = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, {
      clauses: [{ key: 'c1', text: '已被覆盖', goalIds: [goalA] }],
    });
    const alignment = buildAlignment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(alignment.status).toBe('current');
    expect(alignment.counts.uncovered).toBe(0);
    expect(alignment.counts.unmappedGoals).toBe(0);
    expect(draftAlignmentRepair(svc.state, version)).toEqual([]);
  });

  it('版本不存在时 fail fast', () => {
    const svc = makeService();
    const error = catchDomainError(() => draftAlignmentRepair(svc.state, 'missing-version'));
    expect(error.code).toBe('NODE_NOT_FOUND');
  });
});
