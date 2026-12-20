import { describe, expect, it } from 'vitest';
import {
  DECLARED_PATHS_LIMIT,
  PARALLEL_CONTEXT_SCHEMA_VERSION,
  PARALLEL_DRAFT_OPERATION_LIMIT,
  PARALLEL_DRAFT_OPERATIONS,
  PARALLEL_DRAFT_SCHEMA_VERSION,
  PROPOSAL_COMMAND_LIMIT,
  REALITY_REASON_MAX_LENGTH,
  WORK_PARALLEL_BOUNDARY_STATEMENT,
  WORK_PARALLEL_LIMIT,
  WORK_PARALLEL_LIMIT_MAX,
  WORK_PARALLEL_REASON_CODES,
  WORK_PARALLEL_SCHEMA_VERSION,
  WORK_PARALLEL_WAVE_BOUNDARY_STATEMENT,
  buildParallelContext,
  buildParallelProposalCommand,
  buildWaveClaimCommands,
  buildWaveReleaseCommands,
  buildWorkParallel,
  createSystemContext,
  parseParallelDraft,
  parallelDraftCommands,
  projectProposals,
  type BuildWaveClaimOptions,
  type BuildWaveReleaseOptions,
  type BuildWorkParallelOptions,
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

function setup(name = '并行项目') {
  const svc = makeService(name);
  const version = addNode(svc, svc.rootId, 'V0.3', { type: 'version' });
  return { svc, version };
}

function build(
  svc: ProjectService,
  ref = 'V0.3',
  options: Partial<BuildWorkParallelOptions> = {},
) {
  return buildWorkParallel(svc.state, ref, {
    generatedAt: FIXED_START,
    now: FIXED_START,
    ...options,
  });
}

function declare(svc: ProjectService, itemId: string, paths: string[]): void {
  svc.dispatch({ type: 'declare_item_paths', itemId, paths, reason: '路径声明' });
}

function itemOf(projection: ReturnType<typeof build>, itemId: string) {
  const all = [
    ...projection.waves.flatMap((wave) => wave.items),
    ...projection.review.entries,
    ...projection.occupied.entries,
    ...projection.blocked.entries,
    ...projection.excluded.entries,
  ];
  return all.find((entry) => entry.itemId === itemId);
}

describe('并行建议 work-parallel/v1', () => {
  it('协议版本与边界固定：只是建议，不是锁，也不是门禁', () => {
    const { svc, version } = setup();
    addNode(svc, version, '事项 A');
    const projection = build(svc);

    expect(projection.schemaVersion).toBe(WORK_PARALLEL_SCHEMA_VERSION);
    expect(WORK_PARALLEL_SCHEMA_VERSION).toBe('work-parallel/v1');
    expect(projection.boundary).toEqual({
      advisory: true,
      lock: false,
      gate: false,
      statement: WORK_PARALLEL_BOUNDARY_STATEMENT,
    });
    expect(WORK_PARALLEL_BOUNDARY_STATEMENT).toContain('不是锁');
    expect(WORK_PARALLEL_BOUNDARY_STATEMENT).toContain('不是覆盖证明');
    expect(WORK_PARALLEL_BOUNDARY_STATEMENT).toContain('不是门禁');
    expect(projection.generatedAt).toBe(FIXED_START);
    expect(projection.now).toBe(FIXED_START);
    expect(projection.limit).toBe(WORK_PARALLEL_LIMIT);
  });

  it('版本不存在 / 不唯一：固定错误码，不静默选一个；按 id 可精确解析', () => {
    const svc = makeService('版本解析');
    addNode(svc, svc.rootId, '同名版本', { type: 'version' });
    addNode(svc, svc.rootId, '同名版本', { type: 'version' });

    expect(catchDomainError(() => build(svc, '不存在')).code).toBe('NODE_NOT_FOUND');
    const duplicate = catchDomainError(() => build(svc, '同名版本'));
    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.details['candidates']).toHaveLength(2);

    const version = addNode(svc, svc.rootId, '唯一版本', { type: 'version' });
    expect(build(svc, version).version.id).toBe(version);
    expect(build(svc, '唯一版本').version.id).toBe(version);
  });

  it('只取版本子树叶子：容器不计数，completed / cancelled 显式排除，review 单列', () => {
    const { svc, version } = setup();
    const container = addNode(svc, version, '容器');
    const leafUnderContainer = addNode(svc, container, '容器下的叶子');
    const completed = addNode(svc, version, '已完成');
    completeLeaf(svc, completed);
    const cancelled = addNode(svc, version, '已取消');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不做' });
    const review = addNode(svc, version, '待审查');
    submitForReview(svc, review);
    const plain = addNode(svc, version, '普通');

    const projection = build(svc);
    expect(projection.counts).toMatchObject({
      leaves: 5,
      excluded: 2,
      completed: 1,
      cancelled: 1,
      review: 1,
      occupied: 0,
      blocked: 0,
      assignable: 2,
      waves: 1,
    });
    expect(projection.counts.leaves).toBe(
      projection.counts.completed +
        projection.counts.cancelled +
        projection.counts.occupied +
        projection.counts.review +
        projection.counts.blocked +
        projection.counts.assignable,
    );
    expect(projection.review.entries.map((entry) => entry.itemId)).toEqual([review]);
    expect(projection.review.entries[0]!.reasons.map((reason) => reason.code)).toContain(
      'review_pending',
    );
    expect(itemOf(projection, review)?.wave).toBeNull();
    expect(itemOf(projection, container)).toBeUndefined();
    expect(itemOf(projection, leafUnderContainer)?.wave).toBe(1);
    expect(itemOf(projection, plain)?.wave).toBe(1);
    const excludedIds = projection.excluded.entries.map((entry) => entry.itemId);
    expect(excludedIds).toEqual(expect.arrayContaining([completed, cancelled]));
  });

  it('依赖分层：未完成前置在更早波次，dependsOn 保留前置 id', () => {
    const { svc, version } = setup();
    const prerequisite = addNode(svc, version, '前置');
    const dependent = addNode(svc, version, '后继');
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: dependent,
    });

    const projection = build(svc);
    const prerequisiteEntry = itemOf(projection, prerequisite)!;
    const dependentEntry = itemOf(projection, dependent)!;
    expect(prerequisiteEntry.wave).toBe(1);
    expect(dependentEntry.wave).toBe(2);
    expect(dependentEntry.dependsOn).toEqual([prerequisite]);
    expect(prerequisiteEntry.assignable).toBe(true);
  });

  it('前置在版本子树之外且未完成：标 blocked_external，不混入可开工波次', () => {
    const { svc, version } = setup();
    const outside = addNode(svc, svc.rootId, '外部前置');
    const inside = addNode(svc, version, '内部事项');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: outside, dependentId: inside });

    const projection = build(svc);
    const entry = projection.blocked.entries.find((candidate) => candidate.itemId === inside)!;
    expect(entry.blockedExternal).toEqual([outside]);
    expect(entry.assignable).toBe(false);
    expect(entry.wave).toBeNull();
    expect(entry.reasons.map((reason) => reason.code)).toContain('blocked_external');
    expect(projection.waves.flatMap((wave) => wave.items).map((item) => item.itemId)).not.toContain(
      inside,
    );
    expect(projection.counts.blocked).toBe(1);
    expect(projection.counts.assignable).toBe(0);
  });

  it('版本子树内的前置不可开工（cancelled）时标 blocked_internal，不进入波次', () => {
    const { svc, version } = setup();
    const cancelled = addNode(svc, version, '取消的前置');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不做' });
    const dependent = addNode(svc, version, '后继');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: cancelled, dependentId: dependent });

    const projection = build(svc);
    const entry = projection.blocked.entries.find((candidate) => candidate.itemId === dependent)!;
    expect(entry.blockedInternal).toEqual([cancelled]);
    expect(entry.blockedExternal).toEqual([]);
    expect(projection.counts.completed + projection.counts.cancelled).toBe(1);
  });

  it('路径冲突：相等或目录前缀重叠不同波，冲突保留共享路径与双方 id', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, '核心目录');
    const second = addNode(svc, version, '并行文件');
    declare(svc, first, ['packages/core/src']);
    declare(svc, second, ['packages/core/src/parallel.ts']);

    const projection = build(svc);
    expect(itemOf(projection, first)!.wave).toBe(1);
    expect(itemOf(projection, second)!.wave).toBe(2);
    expect(projection.conflicts.entries).toHaveLength(1);
    const conflict = projection.conflicts.entries[0]!;
    expect(conflict.itemIds).toEqual([first, second]);
    expect(conflict.kind).toBe('path_overlap');
    expect(conflict.paths).toEqual(['packages/core/src']);
    expect(itemOf(projection, first)!.conflicts).toEqual([second]);
    expect(itemOf(projection, second)!.conflicts).toEqual([first]);
  });

  it('未声明路径：pathsDeclared=false；同系统内保守串行', () => {
    const { svc, version } = setup();
    const system = addNode(svc, version, '系统', { type: 'system' });
    const first = addNode(svc, version, '同系统 A');
    const second = addNode(svc, version, '同系统 B');
    svc.dispatch({ type: 'link_system', nodeId: first, systemId: system });
    svc.dispatch({ type: 'link_system', nodeId: second, systemId: system });

    const projection = build(svc);
    expect(itemOf(projection, first)!.pathsDeclared).toBe(false);
    expect(itemOf(projection, first)!.paths).toEqual([]);
    expect(itemOf(projection, first)!.wave).toBe(1);
    expect(itemOf(projection, second)!.wave).toBe(2);
    expect(projection.conflicts.entries[0]!.kind).toBe('unknown_footprint');
    expect(projection.conflicts.entries[0]!.systemIds).toEqual([system]);
  });

  it('未声明路径：跨系统不串行，只给 warning，绝不声称安全', () => {
    const { svc, version } = setup();
    const systemA = addNode(svc, version, '系统 A', { type: 'system' });
    const systemB = addNode(svc, version, '系统 B', { type: 'system' });
    const crossA = addNode(svc, version, '跨系统 A');
    const crossB = addNode(svc, version, '跨系统 B');
    svc.dispatch({ type: 'link_system', nodeId: crossA, systemId: systemA });
    svc.dispatch({ type: 'link_system', nodeId: crossB, systemId: systemB });

    const projection = build(svc);
    const warnings = projection.warnings.entries.filter(
      (warning) =>
        warning.code === 'unknown_footprint_cross_system' &&
        warning.itemIds.includes(crossA) &&
        warning.itemIds.includes(crossB),
    );
    expect(warnings).toHaveLength(1);
    expect(itemOf(projection, crossA)!.wave).toBe(1);
    expect(itemOf(projection, crossB)!.wave).toBe(1);
    expect(
      itemOf(projection, crossA)!.reasons.map((reason) => reason.code),
    ).toContain('unknown_footprint_cross_system');
  });

  it('已租 / 有开放回合的事项进入 occupied，含持有人、到期时间与回合 id', () => {
    const { svc, version } = setup();
    const leased = addNode(svc, version, '已租事项');
    const roundItem = addNode(svc, version, '开放回合');
    const free = addNode(svc, version, '空闲事项');
    svc.dispatch({ type: 'claim_work', nodeId: leased, session: '会话-1', reason: '开始' });
    svc.dispatch({ type: 'open_round', itemId: roundItem, intent: '排查', reason: '开始' });

    const projection = build(svc);
    expect(projection.counts.occupied).toBe(2);
    expect(projection.counts.assignable).toBe(1);
    const leasedEntry = projection.occupied.entries.find((entry) => entry.itemId === leased)!;
    expect(leasedEntry.lease).toMatchObject({
      holder: 'tester',
      holderType: 'user',
      session: '会话-1',
    });
    expect(Date.parse(leasedEntry.lease!.expiresAt)).toBeGreaterThan(Date.parse(FIXED_START));
    expect(leasedEntry.assignable).toBe(false);
    const roundEntry = projection.occupied.entries.find((entry) => entry.itemId === roundItem)!;
    expect(roundEntry.openRound?.roundId).toBeTruthy();
    expect(roundEntry.openRound?.intent).toBe('排查');
    const waveIds = projection.waves.flatMap((wave) => wave.items.map((item) => item.itemId));
    expect(waveIds).toEqual([free]);
  });

  it('逐节上限与显式截断：limit 只截断分节，counts 仍是全量', () => {
    const { svc, version } = setup();
    for (const name of ['A', 'B', 'C']) addNode(svc, version, name);
    const projection = build(svc, 'V0.3', { limit: 1 });

    expect(projection.limit).toBe(1);
    expect(projection.waves).toHaveLength(1);
    const wave = projection.waves[0]!;
    expect(wave.items).toHaveLength(1);
    expect(wave.total).toBe(3);
    expect(wave.truncated).toBe(true);
    expect(projection.counts.assignable).toBe(3);
    expect(() => build(svc, 'V0.3', { limit: 0 })).toThrowError();
    expect(() =>
      build(svc, 'V0.3', { limit: WORK_PARALLEL_LIMIT_MAX + 1 }),
    ).toThrowError();
  });

  it('同一 revision 输出稳定；不写 state、不产生事件、不改 revision', () => {
    const { svc, version } = setup();
    const item = addNode(svc, version, '事项');
    declare(svc, item, ['packages/core/src']);
    const before = JSON.stringify(svc.state);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const first = build(svc);
    const second = build(svc);
    expect(second).toEqual(first);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('Demo：8 个事项（2 个共享路径、1 个依赖、1 个已租）输出 3 个波次与一条冲突解释', () => {
    const { svc, version } = setup('Demo 项目');
    const a = addNode(svc, version, 'A 核心目录');
    const b = addNode(svc, version, 'B 并行模块');
    const c = addNode(svc, version, 'C 依赖 B');
    const d = addNode(svc, version, 'D 已租');
    const e = addNode(svc, version, 'E 协议');
    const f = addNode(svc, version, 'F 文档');
    const g = addNode(svc, version, 'G 脚本');
    const h = addNode(svc, version, 'H API');
    declare(svc, a, ['packages/core/src']);
    declare(svc, b, ['packages/core/src/parallel.ts']);
    declare(svc, c, ['packages/cli/src']);
    declare(svc, d, ['apps/web']);
    declare(svc, e, ['packages/schema/src']);
    declare(svc, f, ['docs']);
    declare(svc, g, ['scripts']);
    declare(svc, h, ['packages/api/src']);
    svc.dispatch({ type: 'add_dependency', prerequisiteId: b, dependentId: c });
    svc.dispatch({ type: 'claim_work', nodeId: d, reason: '开始' });

    const projection = build(svc);
    expect(projection.waves.map((wave) => wave.wave)).toEqual([1, 2, 3]);
    expect(projection.waves.map((wave) => wave.items.length)).toEqual([5, 1, 1]);
    expect(projection.waves[1]!.items[0]!.itemId).toBe(b);
    expect(projection.waves[2]!.items[0]!.itemId).toBe(c);
    expect(projection.occupied.entries.map((entry) => entry.itemId)).toEqual([d]);
    expect(projection.conflicts.entries).toHaveLength(1);
    expect(projection.conflicts.entries[0]!.itemIds).toEqual([a, b]);
    expect(projection.conflicts.entries[0]!.paths).toEqual(['packages/core/src']);
    expect(projection.counts).toMatchObject({
      leaves: 8,
      occupied: 1,
      assignable: 7,
      conflicted: 2,
      waves: 3,
    });
    expect(WORK_PARALLEL_REASON_CODES).toContain('path_conflict');
  });
});

describe('波次批量认领与交还', () => {
  function claimPlan(
    svc: ProjectService,
    ref = 'V0.3',
    wave = 1,
    options: Partial<BuildWaveClaimOptions> = {},
  ) {
    return buildWaveClaimCommands(svc.state, ref, wave, {
      session: 'agent-a',
      reason: '并行认领',
      now: FIXED_START,
      ...options,
    });
  }

  function releasePlan(
    svc: ProjectService,
    ref = 'V0.3',
    wave = 1,
    options: Partial<BuildWaveReleaseOptions> = {},
  ) {
    return buildWaveReleaseCommands(svc.state, ref, wave, {
      reason: '并行交还',
      now: FIXED_START,
      ...options,
    });
  }

  it('认领计划只生成 claim_work：session / ttl / reason 原样落到既有命令', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');
    addNode(svc, version, 'B');

    const plan = claimPlan(svc, 'V0.3', 1, { ttlMinutes: 30 });
    expect(plan.wave).toBe(1);
    expect(plan.version.name).toBe('V0.3');
    expect(plan.commands).toHaveLength(2);
    for (const command of plan.commands) {
      expect(command.type).toBe('claim_work');
      expect(command.session).toBe('agent-a');
      expect(command.ttlMinutes).toBe(30);
      expect(command.reason).toBe('并行认领');
    }
    expect(plan.items.map((item) => item.status)).toEqual(['planned', 'planned']);
    expect(plan.items.every((item) => item.leaseId === null)).toBe(true);
    expect(new Set(plan.items.map((item) => item.itemId)).size).toBe(plan.items.length);
    expect(plan.items.every((item) => item.itemId === plan.commands.find(
      (command) => command.nodeId === item.itemId,
    )?.nodeId)).toBe(true);
    expect(plan.boundary).toBe(WORK_PARALLEL_WAVE_BOUNDARY_STATEMENT);
    expect(plan.boundary).toContain('租约是事实不是门禁');
    expect(plan.boundary).toContain('并行只是建议');
  });

  it('波次不存在或不是正整数：INVALID_ARGUMENT，details 给出可用波次', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');

    const missing = catchDomainError(() => claimPlan(svc, 'V0.3', 9));
    expect(missing.code).toBe('INVALID_ARGUMENT');
    expect(missing.details['wave']).toBe(9);
    expect(missing.details['waves']).toEqual([1]);

    expect(catchDomainError(() => claimPlan(svc, 'V0.3', 0)).code).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => releasePlan(svc, 'V0.3', 1.5)).code).toBe(
      'INVALID_ARGUMENT',
    );
  });

  it('事项已被他人持有：WORK_LEASED 整批拒绝，错误里保留边界声明', () => {
    const { svc, version } = setup();
    const held = addNode(svc, version, '被持有');
    addNode(svc, version, '空闲');
    svc.dispatch({
      type: 'claim_work',
      nodeId: held,
      session: 'agent-other',
      reason: '别的会话',
    });

    const error = catchDomainError(() => claimPlan(svc, 'V0.3', 1, { session: 'agent-a' }));
    expect(error.code).toBe('WORK_LEASED');
    expect(error.details['nodeId']).toBe(held);
    expect(error.details['session']).toBe('agent-other');
    expect(error.details['leaseId']).toBeTruthy();
    expect(error.message).toContain('整批拒绝');
    expect(error.message).toContain('租约是事实不是门禁');
    expect(error.message).toContain('并行只是建议');
  });

  it('重复认领同一批：明确 already_claimed，不再生成命令，也不写事件', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');
    addNode(svc, version, 'B');
    const first = claimPlan(svc);
    for (const command of first.commands) svc.dispatch(command);
    const eventCount = svc.state.events.length;
    const revision = svc.revision;

    const again = claimPlan(svc);
    expect(again.commands).toEqual([]);
    expect(again.items.map((item) => item.status)).toEqual([
      'already_claimed',
      'already_claimed',
    ]);
    for (const item of again.items) {
      expect(item.leaseId).toBeTruthy();
      expect(item.expiresAt).toBeTruthy();
      expect(item.session).toBe('agent-a');
    }
    expect(svc.state.events).toHaveLength(eventCount);
    expect(svc.revision).toBe(revision);
  });

  it('成功认领只追加 work.claimed：不改事项、进度或验收，输出 leaseId / expiresAt', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');
    addNode(svc, version, 'B');
    const plan = claimPlan(svc);
    const beforeItems = JSON.stringify(svc.state.items);
    const beforeProgress = JSON.stringify(svc.state.progressRecords);
    const beforeParents = JSON.stringify(svc.state.itemParents);
    const beforeDependencies = JSON.stringify(svc.state.dependencies);
    const beforeEvents = svc.state.events.length;
    const beforeRevision = svc.revision;

    for (const command of plan.commands) svc.dispatch(command);

    const added = svc.state.events.slice(beforeEvents);
    expect(added.map((event) => event.type)).toEqual(['work.claimed', 'work.claimed']);
    for (const event of added) {
      expect(typeof event.payload['leaseId']).toBe('string');
      expect(typeof event.payload['expiresAt']).toBe('string');
      expect(event.payload['session']).toBe('agent-a');
    }
    expect(JSON.stringify(svc.state.items)).toBe(beforeItems);
    expect(JSON.stringify(svc.state.progressRecords)).toBe(beforeProgress);
    expect(JSON.stringify(svc.state.itemParents)).toBe(beforeParents);
    expect(JSON.stringify(svc.state.dependencies)).toBe(beforeDependencies);
    expect(svc.revision).toBe(beforeRevision + plan.commands.length);
  });

  it('交还计划只生成 release_work；无有效租约时整批拒绝', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');
    addNode(svc, version, 'B');

    const missing = catchDomainError(() => releasePlan(svc));
    expect(missing.code).toBe('WORK_LEASE_NOT_FOUND');
    expect(missing.message).toContain('整批拒绝');
    expect(missing.message).toContain('租约是事实不是门禁');

    const claim = claimPlan(svc);
    for (const command of claim.commands) svc.dispatch(command);

    const release = releasePlan(svc);
    expect(release.commands).toHaveLength(2);
    for (const command of release.commands) {
      expect(command.type).toBe('release_work');
      expect(command.reason).toBe('并行交还');
    }
    expect(release.items.every((item) => item.leaseId !== null)).toBe(true);

    const beforeEvents = svc.state.events.length;
    for (const command of release.commands) svc.dispatch(command);
    expect(svc.state.events.slice(beforeEvents).map((event) => event.type)).toEqual([
      'work.lease_released',
      'work.lease_released',
    ]);
  });

  it('计划构建是只读的：不写 state、不产生事件、不改 revision', () => {
    const { svc, version } = setup();
    addNode(svc, version, 'A');
    const before = JSON.stringify(svc.state);
    const revision = svc.revision;

    claimPlan(svc);
    expect(() => releasePlan(svc)).toThrowError();
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.revision).toBe(revision);
  });
});

describe('并行上下文 parallel-context/v1', () => {
  function context(
    svc: ProjectService,
    ref = 'V0.3',
    options: Partial<BuildWorkParallelOptions> = {},
  ) {
    return buildParallelContext(svc.state, ref, {
      generatedAt: FIXED_START,
      now: FIXED_START,
      ...options,
    });
  }

  it('只读给出版本 / 事项 / 波次 / 已声明路径 / 冲突 / 稳定事实 ref / 计数与截断 / 草案合同', () => {
    const { svc, version } = setup();
    const first = addNode(svc, version, 'A 核心');
    const second = addNode(svc, version, 'B 并行');
    declare(svc, first, ['packages/core/src']);
    declare(svc, second, ['packages/core/src/parallel.ts']);
    const before = JSON.stringify(svc.state);

    const projection = context(svc);
    expect(projection.schemaVersion).toBe(PARALLEL_CONTEXT_SCHEMA_VERSION);
    expect(projection.baseRevision).toBe(svc.revision);
    expect(projection.revision).toBe(svc.revision);
    expect(projection.version).toMatchObject({
      id: version,
      name: 'V0.3',
      status: svc.state.versions[version]!.status,
      description: svc.state.versions[version]!.description,
    });
    expect(projection.waves.map((wave) => wave.wave)).toEqual([1, 2]);
    expect(projection.conflicts.entries).toHaveLength(1);

    const refs = projection.facts.map((fact) => fact.ref);
    expect(refs).toContain(`version:${version}`);
    expect(refs).toContain(`item:${first}`);
    expect(refs).toContain(`item:${second}`);
    expect(refs).toContain('wave:1');
    expect(refs).toContain(`conflict:${[first, second].sort().join(':')}`);
    expect(refs).toContain(`path:${first}:packages/core/src`);
    expect(new Set(refs).size).toBe(refs.length);
    expect(projection.factCounts.total).toBe(refs.length);
    expect(projection.factTruncation.truncated).toBe(false);

    expect(projection.draft.schemaVersion).toBe(PARALLEL_DRAFT_SCHEMA_VERSION);
    expect(projection.draft.operations).toEqual([...PARALLEL_DRAFT_OPERATIONS]);
    expect(projection.draft.forbidden).toEqual(
      expect.arrayContaining([
        'completion',
        'cancellation',
        'deletion',
        'status_transition',
        'lease',
        'proposal_resolution',
      ]),
    );
    expect(projection.boundary).toMatchObject({
      advisory: true,
      lock: false,
      gate: false,
      readOnly: true,
      writes: [],
    });
    expect(projection.boundary.pathIntent).toContain('不是覆盖证明');

    expect(JSON.stringify(svc.state)).toBe(before);
    expect(context(svc)).toEqual(projection);
  });

  it('上限显式截断：分节与事实都保留全量计数', () => {
    const { svc, version } = setup();
    for (const name of ['A', 'B', 'C']) addNode(svc, version, name);

    const projection = context(svc, 'V0.3', { limit: 1 });
    expect(projection.limit).toBe(1);
    expect(projection.waves[0]!.items).toHaveLength(1);
    expect(projection.waves[0]!.total).toBe(3);
    expect(projection.waves[0]!.truncated).toBe(true);
    expect(projection.counts.assignable).toBe(3);
    expect(projection.factCounts.byKind.item).toEqual({ total: 3, kept: 1 });
    expect(projection.factTruncation.truncated).toBe(true);
    expect(
      projection.factTruncation.sections.find((section) => section.kind === 'item'),
    ).toMatchObject({ total: 3, kept: 1, limit: 1, truncated: true });
  });

  it('版本不存在 / 已删除 / 重名与非法 limit 都 Fail Fast', () => {
    const { svc, version } = setup();
    expect(catchDomainError(() => context(svc, '不存在')).code).toBe('NODE_NOT_FOUND');
    expect(catchDomainError(() => context(svc, 'V0.3', { limit: 0 })).code).toBe(
      'INVALID_ARGUMENT',
    );

    addNode(svc, svc.rootId, '同名', { type: 'version' });
    addNode(svc, svc.rootId, '同名', { type: 'version' });
    expect(catchDomainError(() => context(svc, '同名')).code).toBe('DUPLICATE');

    svc.dispatch({ type: 'delete_node', nodeId: version });
    expect(catchDomainError(() => context(svc, version)).code).toBe('NODE_NOT_FOUND');
  });
});

describe('并行草案 parallel-draft/v1', () => {
  function proposalContext() {
    return createSystemContext({ actor: { id: 'parallel-test', type: 'agent' } });
  }

  it('白名单固定：只有 declare_item_paths / record_inquiry；操作上限与提案命令上限一致', () => {
    expect(PARALLEL_DRAFT_OPERATIONS).toEqual(['declare_item_paths', 'record_inquiry']);
    expect(PARALLEL_DRAFT_OPERATION_LIMIT).toBe(PROPOSAL_COMMAND_LIMIT);
  });

  it('解析：去空白、路径与选项规范化、refs 去重；未知字段 / 非法类型 / 超限整份拒绝', () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '事项');

    const draft = parseParallelDraft({
      schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
      version: ` ${version} `,
      baseRevision: svc.revision,
      reason: ' 补足迹 ',
      intent: ' 并行 ',
      operations: [
        {
          type: 'declare_item_paths',
          item: ` ${item} `,
          paths: ['./src//a.ts'],
          reason: ' 拥有路径 ',
          refs: [` item:${item} `],
        },
        {
          type: 'record_inquiry',
          scope: 'item',
          scopeId: item,
          question: ' 是否需要拆分？ ',
          options: [{ label: ' 是 ' }, { label: '否', tradeoff: ' 保持串行 ' }],
          recommendationIndex: 0,
          blocking: true,
          refs: ['wave:1'],
        },
      ],
    });
    expect(draft).toMatchObject({
      schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision: svc.revision,
      reason: '补足迹',
      intent: '并行',
    });
    expect(draft.operations[0]).toEqual({
      type: 'declare_item_paths',
      item,
      paths: ['src/a.ts'],
      reason: '拥有路径',
      refs: [`item:${item}`],
    });
    expect(draft.operations[1]).toMatchObject({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: item,
      question: '是否需要拆分？',
      recommendationIndex: 0,
      blocking: true,
      refs: ['wave:1'],
    });

    const base = {
      schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision: svc.revision,
      reason: '原因',
      operations: [{ type: 'declare_item_paths', item, paths: [], reason: '声明' }],
    };
    expect(() => parseParallelDraft({ ...base, extra: 1 })).toThrowError(/未知字段/);
    expect(() => parseParallelDraft({ ...base, schemaVersion: 'parallel-draft/v2' })).toThrowError(
      /schemaVersion/,
    );
    for (const type of [
      'complete_node',
      'cancel_node',
      'delete_node',
      'claim_work',
      'release_work',
      'resolve_proposal',
    ]) {
      expect(() =>
        parseParallelDraft({ ...base, operations: [{ type, item }] }),
      ).toThrowError(/type 非法/);
    }
    expect(() =>
      parseParallelDraft({
        ...base,
        operations: Array.from(
          { length: PARALLEL_DRAFT_OPERATION_LIMIT + 1 },
          () => base.operations[0],
        ),
      }),
    ).toThrowError(/不能超过/);
    expect(() =>
      parseParallelDraft({
        ...base,
        operations: [
          {
            type: 'declare_item_paths',
            item,
            paths: Array.from({ length: DECLARED_PATHS_LIMIT + 1 }, (_, index) => `p/${index}`),
            reason: '声明',
          },
        ],
      }),
    ).toThrowError(/最多 20/);
    expect(() =>
      parseParallelDraft({
        ...base,
        operations: [
          { type: 'declare_item_paths', item, paths: ['../escape'], reason: '声明' },
        ],
      }),
    ).toThrowError(/相对路径/);
    expect(() =>
      parseParallelDraft({
        ...base,
        operations: [
          {
            type: 'declare_item_paths',
            item,
            paths: [],
            reason: 'x'.repeat(REALITY_REASON_MAX_LENGTH + 1),
          },
        ],
      }),
    ).toThrowError(/不能超过/);
    expect(() =>
      parseParallelDraft({
        ...base,
        operations: [
          {
            type: 'record_inquiry',
            scope: 'project',
            scopeId: item,
            question: 'q',
            options: [{ label: 'a' }],
            blocking: false,
          },
        ],
      }),
    ).toThrowError(/不接受 scopeId/);
    expect(() =>
      parseParallelDraft({
        ...base,
        operations: [
          {
            type: 'record_inquiry',
            scope: 'item',
            question: 'q',
            options: [{ label: 'a' }],
            blocking: false,
          },
        ],
      }),
    ).toThrowError(/必须指定 scopeId/);
    expect(() =>
      parseParallelDraft({
        ...base,
        operations: [
          {
            type: 'record_inquiry',
            scope: 'project',
            question: 'q',
            options: [{ label: 'a' }, { label: 'a' }],
            blocking: false,
          },
        ],
      }),
    ).toThrowError(/选项重复/);
  });

  it('引用必须存在且归属：事项属于版本子树；问询范围实体必须存在', () => {
    const { svc, version } = setup();
    const inner = addNode(svc, version, '版本内');
    const outer = addNode(svc, svc.rootId, '版本外');
    const draftOf = (operations: unknown[]) =>
      parseParallelDraft({
        schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
        version,
        baseRevision: svc.revision,
        reason: '校验引用',
        operations,
      });
    const build = (operations: unknown[]) =>
      buildParallelProposalCommand(
        svc.state,
        { draft: draftOf(operations), proposalId: 'proposal:refs' },
        proposalContext(),
      );

    expect(() =>
      build([{ type: 'declare_item_paths', item: outer, paths: [], reason: 'x' }]),
    ).toThrowError(/不属于该版本/);
    expect(() =>
      build([{ type: 'declare_item_paths', item: 'missing', paths: [], reason: 'x' }]),
    ).toThrowError(/事项不存在/);
    expect(() =>
      build([
        {
          type: 'record_inquiry',
          scope: 'item',
          scopeId: 'missing',
          question: '问题',
          options: [{ label: 'a' }],
          blocking: false,
        },
      ]),
    ).toThrowError(/事项不存在/);

    const commands = parallelDraftCommands(
      svc.state,
      draftOf([
        { type: 'declare_item_paths', item: inner, paths: ['src'], reason: '拥有路径' },
        {
          type: 'record_inquiry',
          scope: 'item',
          scopeId: inner,
          question: '是否需要拆分？',
          options: [{ label: '是' }, { label: '否' }],
          blocking: true,
        },
      ]),
    );
    expect(commands[0]).toMatchObject({
      type: 'declare_item_paths',
      itemId: inner,
      paths: ['src'],
      reason: '拥有路径',
    });
    expect(commands[1]).toMatchObject({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: inner,
      blocking: true,
    });
    expect('refs' in commands[0]!).toBe(false);
  });

  it('refs 必须命中上下文事实：未知 ref 整份拒绝，不构造提案', () => {
    const { svc, version } = setup();
    const item = addNode(svc, version, '事项');
    const draftOf = (refs: string[]) => ({
      schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision: svc.revision,
      reason: '补足迹',
      operations: [
        { type: 'declare_item_paths', item, paths: ['src'], reason: '拥有路径', refs },
      ],
    });

    const known = buildParallelProposalCommand(
      svc.state,
      { draft: draftOf([`item:${item}`]), proposalId: 'proposal:known' },
      proposalContext(),
    );
    expect(known.ok).toBe(true);

    const unknown = buildParallelProposalCommand(
      svc.state,
      { draft: draftOf(['item:missing']), proposalId: 'proposal:unknown' },
      proposalContext(),
    );
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.findings.map((finding) => finding.code)).toContain('unknown_ref');
    expect(unknown.findings.find((finding) => finding.code === 'unknown_ref')).toMatchObject({
      severity: 'blocking',
      ref: 'item:missing',
    });
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);
  });

  it('baseRevision 必须等于当前 revision：过期给 stale_base 并整份拒绝', () => {
    const { svc, version } = setup();
    const item = addNode(svc, version, '事项');
    const stale = buildParallelProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
          version,
          baseRevision: svc.revision - 1,
          reason: '补足迹',
          operations: [
            { type: 'declare_item_paths', item, paths: ['src'], reason: '拥有路径' },
          ],
        },
        proposalId: 'proposal:stale',
      },
      proposalContext(),
    );
    expect(stale.ok).toBe(false);
    if (stale.ok) return;
    expect(stale.findings.map((finding) => finding.code)).toContain('stale_base');
    expect(stale.baselineRevision).toBe(svc.revision - 1);
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);
  });

  it('parallel propose：只记录一条 record_proposal；应用前不出现内嵌事件', () => {
    const { svc, version } = setup();
    const item = addNode(svc, version, '事项');
    const before = svc.revision;
    const built = buildParallelProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
          version,
          baseRevision: svc.revision,
          reason: '补足迹并提问',
          operations: [
            {
              type: 'declare_item_paths',
              item,
              paths: ['packages/core/src/parallel.ts'],
              reason: '拥有并行模块',
              refs: [`item:${item}`],
            },
            {
              type: 'record_inquiry',
              scope: 'item',
              scopeId: item,
              question: '与另一事项是否重叠？',
              options: [{ label: '重叠，串行' }, { label: '不重叠，可并行' }],
              blocking: true,
              refs: [`item:${item}`],
            },
          ],
        },
        proposalId: 'proposal:p1',
      },
      proposalContext(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands.map((command) => command.type)).toEqual([
      'declare_item_paths',
      'record_inquiry',
    ]);

    const events = svc.dispatch(built.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.revision).toBe(before + 1);
    expect(svc.state.events.some((event) => event.type === 'item.paths_declared')).toBe(false);
    expect(svc.state.events.some((event) => event.type === 'inquiry.recorded')).toBe(false);
    expect(projectProposals(svc.state).map((proposal) => proposal.proposalId)).toEqual([
      'proposal:p1',
    ]);
  });
});
