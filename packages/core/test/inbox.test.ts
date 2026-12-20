import { describe, expect, it } from 'vitest';
import {
  INBOX_PROJECT_SCOPE_NAME,
  INBOX_QA_AGE_DAYS,
  INBOX_RESOLVED_LIMIT,
  INBOX_SCHEMA_VERSION,
  buildHandoff,
  buildInbox,
  buildMissionBoard,
  buildProjectMemory,
  buildWorkBrief,
  buildWorkReconcile,
  createSequentialIds,
  createSystemContext,
  draftMissionHandoff,
  draftWorkVerdictPlan,
  execute,
  missionHandoffPlanId,
  projectFindings,
  simulatePlan,
  type BuildInboxOptions,
  type Command,
  type Inbox,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

/** 相对 GENERATED_AT 的固定时间点：不依赖系统时钟。 */
function daysBefore(days: number): string {
  return new Date(Date.parse(GENERATED_AT) - days * 86_400_000).toISOString();
}

type Service = ReturnType<typeof makeService>;

function addVersion(svc: Service, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function inbox(state: ProjectState, options: Partial<BuildInboxOptions> = {}): Inbox {
  return buildInbox(state, { generatedAt: GENERATED_AT, ...options });
}

function addCriterion(
  svc: Service,
  itemId: string,
  description = '测试通过',
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

type InquiryCommand = Extract<Command, { type: 'record_inquiry' }>;

/** 记录一条问询并返回稳定 id（来自 inquiry.recorded 事件）。 */
function askInquiry(svc: Service, input: Omit<InquiryCommand, 'type'>): string {
  const events = svc.dispatch({ type: 'record_inquiry', ...input });
  const recorded = events.find((event) => event.type === 'inquiry.recorded');
  if (recorded === undefined) throw new Error('问询未记录');
  return recorded.payload['inquiryId'] as string;
}

/** 把事项挂进版本目标：避免 active_item_without_goal 干扰其它条目。 */
function mount(svc: Service, version: string, itemIds: string[]): string {
  svc.dispatch({
    type: 'create_goal',
    name: `目标 ${version}`,
    content: '目标内容',
    scope: 'version',
    versionId: version,
    itemIds,
  });
  const goal = Object.values(svc.state.goals).find((entry) => entry.versionId === version);
  if (!goal) throw new Error('目标未创建');
  return goal.id;
}

/** 与 mission 测试相同的变更集上下文：时钟不早于已有事件。 */
function roundContext(state: ProjectState, planId: string, idStart = 1000) {
  return createSystemContext({
    ids: createSequentialIds(idStart),
    clock: () => state.project.updatedAt,
    actor: { id: 'tester', type: 'user' },
    plan: { id: planId, reason: '测试回合' },
  });
}

/** counts 必须与 entries 一一对应；每条 entry 都必须可关闭。 */
function expectConsistent(result: Inbox): void {
  expect(result.counts.total).toBe(result.entries.length);
  const bySeverity = { blocking: 0, warning: 0, info: 0 };
  const byType = {
    finding: 0,
    review_finding: 0,
    round: 0,
    risk: 0,
    review: 0,
    delivery: 0,
    blocked: 0,
    proposal: 0,
    inquiry: 0,
    contract_deviation: 0,
    scope_drift: 0,
    decision: 0,
    outcome_repeated: 0,
  };
  for (const entry of result.entries) {
    expect(entry.closeHint.trim().length).toBeGreaterThan(0);
    bySeverity[entry.severity] += 1;
    byType[entry.type] += 1;
  }
  expect(result.counts.bySeverity).toEqual(bySeverity);
  expect(result.counts.byType).toEqual(byType);
}

describe('判断队列 inbox/v1', () => {
  it('空队列：显式空数组与零计数，不把项目锚点版本算成交付版本', () => {
    const svc = makeService();
    const result = inbox(svc.state);

    expect(result.schemaVersion).toBe(INBOX_SCHEMA_VERSION);
    expect(result.revision).toBe(svc.state.project.revision);
    expect(result.versionId).toBeNull();
    expect(result.total).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.entries).toEqual([]);
    expect(result.counts).toEqual({
      total: 0,
      bySeverity: { blocking: 0, warning: 0, info: 0 },
      byType: {
        finding: 0,
        review_finding: 0,
        round: 0,
        risk: 0,
        review: 0,
        delivery: 0,
        blocked: 0,
        proposal: 0,
        inquiry: 0,
        contract_deviation: 0,
        scope_drift: 0,
        decision: 0,
        outcome_repeated: 0,
      },
    });
    // 没有可归类的闭环事件时是显式空数组。
    expect(result.resolved).toEqual([]);
    expect(inbox({ ...svc.state, events: [] }).resolved).toEqual([]);
    // JSON 里的空占位是显式的空数组，而不是省略字段。
    expect(JSON.stringify(result)).toContain('"entries":[]');
    expect(JSON.stringify(result)).toContain('"resolved":[]');
  });

  it('版本按 id / 唯一名称过滤；未知、重名与已删除与 mission 同口径报错', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    expect(inbox(svc.state, { version }).versionId).toBe(version);
    expect(inbox(svc.state, { version: 'V0.1' }).versionId).toBe(version);

    const missingInbox = catchDomainError(() => inbox(svc.state, { version: '不存在的版本' }));
    const missingMission = catchDomainError(() =>
      buildMissionBoard(svc.state, '不存在的版本', { generatedAt: GENERATED_AT }),
    );
    expect(missingInbox.code).toBe(missingMission.code);
    expect(missingInbox.message).toBe(missingMission.message);

    addVersion(svc, '重名版本');
    addVersion(svc, '重名版本');
    const duplicateInbox = catchDomainError(() => inbox(svc.state, { version: '重名版本' }));
    const duplicateMission = catchDomainError(() =>
      buildMissionBoard(svc.state, '重名版本', { generatedAt: GENERATED_AT }),
    );
    expect(duplicateInbox.code).toBe(duplicateMission.code);
    expect(duplicateInbox.message).toBe(duplicateMission.message);

    const deleted = addVersion(svc, '待删除版本');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    const deletedInbox = catchDomainError(() => inbox(svc.state, { version: deleted }));
    const deletedMission = catchDomainError(() =>
      buildMissionBoard(svc.state, deleted, { generatedAt: GENERATED_AT }),
    );
    expect(deletedInbox.code).toBe(deletedMission.code);
    expect(deletedInbox.message).toBe(deletedMission.message);
    expect(deletedInbox.details['deleted']).toBe(true);
  });

  it('同一 revision 连续两次输出完全一致，只读且不产生事件 / 不改 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    mount(svc, version, [item]);
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: item,
      dependentId: risk,
    });
    submitForReview(svc, item);

    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const first = inbox(svc.state);
    const second = inbox(svc.state);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
    expect(first.revision).toBe(revisionBefore);
    expectConsistent(first);
  });

  it('同一事实按实体去重：高风险同时出现在 mission finding 与风险项时只保留一条', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const highRisk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    const lowRisk = addNode(svc, version, '低风险', {
      type: 'risk',
      metadata: { severity: 'low' },
    });
    svc.dispatch({ type: 'set_version_expectation', versionId: version, expectation: '预期' });

    const result = inbox(svc.state);
    const highEntries = result.entries.filter((entry) => entry.entityId === highRisk);
    expect(highEntries).toHaveLength(1);
    // mission finding 是 blocking，风险和它同实体，保留优先级更高的一条。
    expect(highEntries[0]?.type).toBe('finding');
    expect(highEntries[0]?.sourceId).toBe('unmitigated_high_risk');
    expect(highEntries[0]?.severity).toBe('blocking');

    const lowEntry = result.entries.find((entry) => entry.entityId === lowRisk);
    expect(lowEntry?.type).toBe('risk');
    expect(lowEntry?.severity).toBe('info');
    expectConsistent(result);
  });

  it('固定排序：先严重度、再类型；blocking 永远在最前面', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    addNode(svc, version, '低风险', { type: 'risk', metadata: { severity: 'low' } });
    addNode(svc, version, '高风险', { type: 'risk', metadata: { severity: 'high' } });

    const entries = inbox(svc.state).entries;
    const rank = { blocking: 0, warning: 1, info: 2 } as const;
    for (let index = 1; index < entries.length; index += 1) {
      const previous = entries[index - 1]!;
      const current = entries[index]!;
      expect(
        rank[previous.severity] < rank[current.severity] ||
          (rank[previous.severity] === rank[current.severity] &&
            ['finding', 'round', 'risk', 'review', 'delivery', 'blocked', 'proposal'].indexOf(
              previous.type,
            ) <=
              ['finding', 'round', 'risk', 'review', 'delivery', 'blocked', 'proposal'].indexOf(
                current.type,
              )),
      ).toBe(true);
    }
  });

  it('版本交付：review 且未裁决时 blocking，带版本归属与 ship 命令', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });

    const result = inbox(svc.state);
    const entry = result.entries.find((candidate) => candidate.type === 'delivery');
    expect(entry).toMatchObject({
      type: 'delivery',
      severity: 'blocking',
      target: { kind: 'version', id: version },
      versionId: version,
      versionName: 'V0.1',
    });
    expect(entry?.message).toContain('尚未记录交付裁决');
    expect(entry?.closeHint).toContain('rdhub delivery record V0.1 ship');
    expectConsistent(result);
  });

  it('版本交付：ship 过期与 hold 分别说明原因', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '审查通过',
    });
    svc.dispatch({ type: 'set_version_expectation', versionId: version, expectation: '预期' });

    const stale = inbox(svc.state).entries.find((candidate) => candidate.type === 'delivery');
    expect(stale?.message).toContain('过期');
    expect(stale?.message).toContain('请重新裁决');

    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'hold',
      reason: '还有阻塞',
    });
    const held = inbox(svc.state).entries.find((candidate) => candidate.type === 'delivery');
    expect(held?.message).toContain('hold');
    expect(held?.message).toContain('还有阻塞');
  });

  it('版本交付：当前 ship 后条目消失并进入最近处理', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'review' });
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'ship',
      reason: '同意交付',
    });

    const result = inbox(svc.state);
    expect(result.entries.some((entry) => entry.type === 'delivery')).toBe(false);
    const resolved = result.resolved.find((entry) => entry.message.includes('交付裁决'));
    expect(resolved).toMatchObject({ entityId: version, entityName: 'V0.1' });
    expect(resolved?.message).toContain('交付');
    expectConsistent(result);
  });

  it('回合：无裁决且回流待处理合并成一条，保留时间与年龄', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    mount(svc, version, [item]);

    const roundRevision = svc.state.project.revision;
    const planId = `work:${item}:${roundRevision}`;
    const worked = simulatePlan(
      svc.state,
      [
        {
          type: 'add_progress_record',
          nodeId: item,
          kind: 'implementation',
          content: '推进记录',
        },
      ],
      roundContext(svc.state, planId),
    );
    expect(worked.ok).toBe(true);

    const result = inbox(worked.state);
    const roundEntries = result.entries.filter((entry) => entry.type === 'round');
    expect(roundEntries).toHaveLength(1);
    expect(roundEntries[0]).toMatchObject({
      entityId: planId,
      target: { kind: 'round', id: planId },
      sourceId: planId,
      severity: 'warning',
      versionId: version,
    });
    expect(roundEntries[0]?.message).toContain('没有最终裁决');
    expect(roundEntries[0]?.message).toContain('回流待处理');
    expect(roundEntries[0]?.closeHint).toContain('work close');
    expect(roundEntries[0]?.since).not.toBeNull();
    expect(roundEntries[0]?.ageDays).not.toBeNull();
    // 没有最终裁决的回合不算「已处理」。
    expect(result.resolved.some((entry) => entry.kind === 'verdict')).toBe(false);
    expectConsistent(result);
  });

  it('最近处理：work 回合的明确裁决只记一条，完成事件不重复归类', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '待裁决事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    submitForReview(svc, item);

    const planId = `work:${item}:${svc.state.project.revision}`;
    const commands = draftWorkVerdictPlan(svc.state, item, {
      verdict: 'accept',
      reason: '验收通过',
    });
    const applied = simulatePlan(svc.state, commands, roundContext(svc.state, planId, 1000));
    expect(applied.ok).toBe(true);

    const result = inbox(applied.state);
    expect(result.resolved).toHaveLength(1);
    expect(result.resolved[0]).toMatchObject({
      kind: 'verdict',
      planId,
      entityId: item,
      entityName: '待裁决事项',
      verdict: 'accept',
    });
    expect(result.resolved[0]?.revision).toBe(applied.state.project.revision);
    expect(result.resolved[0]?.message).toContain('受理');
    // item.completed 已被裁决吸收，不再单独出现。
    expect(result.resolved.some((entry) => entry.kind === 'completed')).toBe(false);
    expectConsistent(result);
  });

  it('最近处理：回流变更集记为 handoff，内部命令不单独进入记忆', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '待返工事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });

    const handoff = draftMissionHandoff(svc.state, item, {
      verdict: 'rework',
      reason: '证据不足',
    });
    expect(handoff.planId).toBe(missionHandoffPlanId(item, svc.state.project.revision));
    const applied = simulatePlan(
      svc.state,
      handoff.commands,
      roundContext(svc.state, handoff.planId, 2000),
    );
    expect(applied.ok).toBe(true);

    const result = inbox(applied.state);
    expect(result.resolved).toHaveLength(1);
    expect(result.resolved[0]).toMatchObject({
      kind: 'handoff',
      planId: handoff.planId,
      entityId: item,
      entityName: '待返工事项',
      verdict: null,
    });
    expect(result.resolved[0]?.message).toContain('回流已应用');
  });

  it('最近处理：独立完成 / 重开按 revision 倒序，且不改变 entries 与 counts', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '循环事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    submitForReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });
    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '返工' });

    const result = inbox(svc.state);
    expect(result.resolved.map((entry) => entry.kind)).toEqual(['reopened', 'completed']);
    expect(result.resolved.every((entry) => entry.entityId === item)).toBe(true);
    expect(result.resolved.every((entry) => entry.planId === null)).toBe(true);
    const revisions = result.resolved.map((entry) => entry.revision);
    expect([...revisions].sort((a, b) => b - a)).toEqual(revisions);

    // 移除这两类生命周期事件后：resolved 清空，entries / counts 完全不变。
    const withoutLifecycle = JSON.parse(JSON.stringify(svc.state)) as ProjectState;
    withoutLifecycle.events = withoutLifecycle.events.filter(
      (event) => event.type !== 'item.completed' && event.type !== 'item.reopened',
    );
    const stripped = inbox(withoutLifecycle);
    expect(stripped.resolved).toEqual([]);
    expect(stripped.entries).toEqual(result.entries);
    expect(stripped.counts).toEqual(result.counts);
  });

  it(`最近处理最多保留 INBOX_RESOLVED_LIMIT 条，revision 倒序`, () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '多轮事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    for (let index = 0; index < INBOX_RESOLVED_LIMIT; index += 1) {
      submitForReview(svc, item);
      svc.dispatch({ type: 'complete_node', nodeId: item });
      svc.dispatch({ type: 'reopen_node', nodeId: item, reason: `返工 ${index}` });
    }

    const result = inbox(svc.state);
    expect(result.resolved).toHaveLength(INBOX_RESOLVED_LIMIT);
    const revisions = result.resolved.map((entry) => entry.revision);
    expect([...revisions].sort((a, b) => b - a)).toEqual(revisions);
    expect(revisions[0]).toBe(svc.state.project.revision);
    // 同一 revision 连续两次输出完全一致。
    expect(inbox(svc.state)).toEqual(result);
  });

  it('review 事项复用验收审查：可完成是 warning，不可完成是 blocking', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const ready = addNode(svc, version, '待裁决', { status: 'in_progress' });
    const unmet = addNode(svc, version, '验收未过', { status: 'in_progress' });
    mount(svc, version, [ready, unmet]);
    svc.dispatch({
      type: 'add_criterion',
      nodeId: unmet,
      description: '必要条件',
      required: true,
    });
    submitForReview(svc, ready);
    submitForReview(svc, unmet);

    const result = inbox(svc.state);
    const byEntity = new Map(result.entries.map((entry) => [entry.entityId, entry]));

    const readyEntry = byEntity.get(ready);
    expect(readyEntry?.type).toBe('review');
    expect(readyEntry?.target).toEqual({ kind: 'item', id: ready });
    expect(readyEntry?.severity).toBe('warning');
    expect(readyEntry?.message).toContain('可完成');
    expect(readyEntry?.closeHint).toContain('work close');

    const unmetEntry = byEntity.get(unmet);
    expect(unmetEntry?.type).toBe('review');
    expect(unmetEntry?.severity).toBe('blocking');
    expect(unmetEntry?.message).toContain('验收审查未通过');
    expect(unmetEntry?.message).toContain('缺少证据');
    expect(unmetEntry?.closeHint).toContain('work');
    expectConsistent(result);
  });

  it('in_progress 但被依赖阻塞的事项：复用 ProjectCalculator 的阻塞原因', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const prerequisite = addNode(svc, version, '未完成前置', { status: 'in_progress' });
    const item = addNode(svc, version, '进行中', { status: 'in_progress' });
    mount(svc, version, [prerequisite, item]);
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: item,
    });

    const entry = inbox(svc.state).entries.find(
      (candidate) => candidate.entityId === item && candidate.type === 'blocked',
    );
    expect(entry).toBeDefined();
    expect(entry?.severity).toBe('warning');
    expect(entry?.message).toContain('未完成前置');
    expect(entry?.closeHint).toContain('dep rm');
  });

  it('失败检查进入队列：finding 为 blocking，待验收条目带上检查结论与重跑命令', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '待验收事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    const criterionId = addCriterion(svc, item, '单元测试通过');
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });
    submitForReview(svc, item);

    const before = JSON.stringify(svc.state);
    const result = inbox(svc.state);
    const failed = result.entries.filter((entry) => entry.sourceId === 'criterion_check_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.type).toBe('finding');
    expect(failed[0]?.severity).toBe('blocking');
    expect(failed[0]?.message).toContain('单元测试通过');

    const review = result.entries.find((entry) => entry.type === 'review' && entry.entityId === item);
    expect(review).toBeDefined();
    expect(review?.message).toContain('检查未通过');
    expect(review?.closeHint).toContain('rdhub check 待验收事项');
    expect(review?.closeHint).toContain('pnpm test');

    // 只读：不写回状态；同一 revision 连续两次输出一致。
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(inbox(svc.state)).toEqual(result);
    expectConsistent(result);
  });

  it('过期检查进入队列为 warning；可选条件的检查只进入待验收条目的说明', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const staleItem = addNode(svc, version, '过期事项', { status: 'in_progress' });
    const optionalItem = addNode(svc, version, '可选检查事项', { status: 'in_progress' });
    mount(svc, version, [staleItem, optionalItem]);

    const staleCriterion = addCriterion(svc, staleItem, '过期条件');
    svc.dispatch({
      type: 'record_check',
      nodeId: staleItem,
      criterionId: staleCriterion,
      command: 'pnpm test',
      exitCode: 0,
    });
    svc.dispatch({
      type: 'update_criterion',
      nodeId: staleItem,
      criterionId: staleCriterion,
      description: '新口径',
    });
    submitForReview(svc, staleItem);

    const optionalCriterion = addCriterion(svc, optionalItem, '可选条件', false);
    svc.dispatch({
      type: 'record_check',
      nodeId: optionalItem,
      criterionId: optionalCriterion,
      command: 'pnpm lint',
      exitCode: 1,
    });
    submitForReview(svc, optionalItem);

    const result = inbox(svc.state);
    const stale = result.entries.filter((entry) => entry.sourceId === 'criterion_check_stale');
    expect(stale).toHaveLength(1);
    expect(stale[0]?.severity).toBe('warning');
    expect(stale[0]?.message).toContain('新口径');

    // 可选条件不产生 mission finding，但待验收条目仍要说明检查失败并可重跑。
    expect(result.entries.some((entry) => entry.sourceId === 'criterion_check_failed')).toBe(false);
    const optionalReview = result.entries.find(
      (entry) => entry.type === 'review' && entry.entityId === optionalItem,
    );
    expect(optionalReview?.severity).toBe('warning');
    expect(optionalReview?.message).toContain('检查未通过（可选）');
    expect(optionalReview?.closeHint).toContain('rdhub check 可选检查事项');
    expect(optionalReview?.closeHint).toContain('pnpm lint');
    expectConsistent(result);
  });

  it('没有检查时行为不变：不产生检查相关条目', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '无检查事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    addCriterion(svc, item);
    submitForReview(svc, item);

    const result = inbox(svc.state);
    expect(
      result.entries.some(
        (entry) =>
          entry.sourceId === 'criterion_check_failed' ||
          entry.sourceId === 'criterion_check_stale',
      ),
    ).toBe(false);
    const review = result.entries.find((entry) => entry.type === 'review' && entry.entityId === item);
    expect(review?.closeHint).not.toContain('rdhub check');
  });

  it('默认只遍历未取消版本；显式 --version 仍可指定已取消版本', () => {
    const svc = makeService();
    addVersion(svc, '在用版本');
    const cancelled = addVersion(svc, '已取消版本');
    addNode(svc, cancelled, '取消版本下的事项', { status: 'in_progress' });
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再交付' });

    const aggregated = inbox(svc.state);
    expect(aggregated.entries.every((entry) => entry.versionId !== cancelled)).toBe(true);
    expect(aggregated.versionId).toBeNull();

    const explicit = inbox(svc.state, { version: cancelled });
    expect(explicit.versionId).toBe(cancelled);
    expect(explicit.entries.length).toBeGreaterThan(0);
    expect(explicit.entries.every((entry) => entry.versionId === cancelled)).toBe(true);
  });

  it('limit 截断输出：counts 只统计 entries，total 保留截断前数量；非法 limit 报错', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    for (let index = 0; index < 3; index += 1) {
      addNode(svc, version, `高风险 ${index}`, {
        type: 'risk',
        metadata: { severity: 'high' },
      });
    }

    const full = inbox(svc.state);
    const limited = inbox(svc.state, { limit: 1 });

    expect(full.truncated).toBe(false);
    expect(limited.entries).toHaveLength(1);
    expect(limited.counts.total).toBe(1);
    expect(limited.total).toBe(full.total);
    expect(limited.total).toBeGreaterThan(1);
    expect(limited.truncated).toBe(true);
    expectConsistent(limited);

    const invalid = catchDomainError(() => inbox(svc.state, { limit: 0 }));
    expect(invalid.code).toBe('INVALID_ARGUMENT');
  });

  it('年龄无法解析时为 null，绝不按 0 天兜底', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const state = JSON.parse(JSON.stringify(svc.state)) as ProjectState;
    state.versions[version]!.updatedAt = '不是时间';

    const result = inbox(state);
    const entry = result.entries.find((candidate) => candidate.entityId === version);
    expect(entry?.since).toBe('不是时间');
    expect(entry?.ageDays).toBeNull();

    const badGeneratedAt = inbox(state, { generatedAt: '也不是时间' });
    expect(badGeneratedAt.entries.length).toBeGreaterThan(0);
    expect(badGeneratedAt.entries.every((candidate) => candidate.ageDays === null)).toBe(true);
  });

  it(`版本 Q&A：只收未确认且超过 ${INBOX_QA_AGE_DAYS} 天的条目，closeHint 指向 qa confirm`, () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const old = INBOX_QA_AGE_DAYS + 1;
    const result = inbox(svc.state, {
      versionQa: [
        {
          id: 'qa-old',
          versionId: version,
          question: '待定问题',
          answer: '很长的讨论全文',
          relatedRef: '事项 A',
          confirmed: false,
          updatedAt: daysBefore(old),
        },
        {
          id: 'qa-fresh',
          versionId: version,
          question: '刚提出的问题',
          answer: '讨论中',
          confirmed: false,
          updatedAt: daysBefore(INBOX_QA_AGE_DAYS),
        },
        {
          id: 'qa-ok',
          versionId: version,
          question: '已定问题',
          answer: '结论',
          confirmed: true,
          updatedAt: daysBefore(old),
        },
      ],
    });

    const qa = result.entries.find((entry) => entry.entityId === 'qa-old');
    expect(qa).toMatchObject({
      type: 'finding',
      target: { kind: 'qa', id: 'qa-old' },
      sourceId: 'unconfirmed_qa',
      severity: 'warning',
      versionId: version,
      since: daysBefore(old),
      ageDays: old,
    });
    expect(qa?.closeHint).toBe('rdhub qa confirm qa-old');
    expect(qa?.message).toContain('待定问题');
    expect(qa?.message).toContain('事项 A');
    // 只保留问题与关联，不复制答案全文。
    expect(qa?.message).not.toContain('很长的讨论全文');
    // 恰好处于阈值当天不算「超过」；已确认的条目确认后消失。
    expect(result.entries.some((entry) => entry.entityId === 'qa-fresh')).toBe(false);
    expect(result.entries.some((entry) => entry.entityId === 'qa-ok')).toBe(false);
    expectConsistent(result);
  });

  it('不传版本 Q&A 时行为不变；同一 revision + 同一注入 Q&A 输出稳定且不写 Q&A', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    addNode(svc, version, '高风险', { type: 'risk', metadata: { severity: 'high' } });
    const versionQa = [
      {
        id: 'qa-old',
        versionId: version,
        question: '问题',
        answer: '答案',
        confirmed: false,
        updatedAt: daysBefore(INBOX_QA_AGE_DAYS + 1),
      },
    ];
    const before = JSON.stringify(versionQa);

    expect(inbox(svc.state, { versionQa: [] })).toEqual(inbox(svc.state));
    const first = inbox(svc.state, { versionQa });
    const second = inbox(svc.state, { versionQa });
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(versionQa)).toBe(before);
  });

  it('版本 Q&A 按版本过滤：默认不遍历已取消版本，显式 --version 仍可查看', () => {
    const svc = makeService();
    const active = addVersion(svc, '在用版本');
    const cancelled = addVersion(svc, '已取消版本');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再交付' });
    const qa = (id: string, versionId: string) => ({
      id,
      versionId,
      question: '问题',
      answer: '答案',
      confirmed: false,
      updatedAt: daysBefore(INBOX_QA_AGE_DAYS + 1),
    });

    const aggregated = inbox(svc.state, {
      versionQa: [qa('qa-active', active), qa('qa-cancelled', cancelled)],
    });
    expect(aggregated.entries.some((entry) => entry.entityId === 'qa-active')).toBe(true);
    expect(aggregated.entries.some((entry) => entry.entityId === 'qa-cancelled')).toBe(false);

    const explicit = inbox(svc.state, {
      version: cancelled,
      versionQa: [qa('qa-cancelled', cancelled)],
    });
    expect(explicit.entries.some((entry) => entry.entityId === 'qa-cancelled')).toBe(true);
  });

  it('Q&A 没有自己的时间戳时退回版本时间；都无法解析时不进入', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const qa = { id: 'qa-no-time', versionId: version, question: '问题', answer: '答案', confirmed: false };

    // 版本创建于 FIXED_START，距 GENERATED_AT 只有 7 天：未超过阈值。
    const fresh = inbox(svc.state, { versionQa: [qa] });
    expect(fresh.entries.some((entry) => entry.entityId === 'qa-no-time')).toBe(false);

    const aged = JSON.parse(JSON.stringify(svc.state)) as ProjectState;
    aged.versions[version]!.updatedAt = daysBefore(INBOX_QA_AGE_DAYS + 1);
    const result = inbox(aged, { versionQa: [qa] });
    expect(result.entries.find((entry) => entry.entityId === 'qa-no-time')?.ageDays).toBe(
      INBOX_QA_AGE_DAYS + 1,
    );

    const unparseable = JSON.parse(JSON.stringify(svc.state)) as ProjectState;
    unparseable.versions[version]!.updatedAt = '不是时间';
    const unknown = inbox(unparseable, { versionQa: [qa] });
    expect(unknown.entries.some((entry) => entry.entityId === 'qa-no-time')).toBe(false);
  });
});

describe('判断队列：问询', () => {
  it('blocking 问询为 blocking、其余为 warning；项目级跨版本只出现一次，消息含问题 / 选项 / 建议 / 范围 / 年龄', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V0.1');
    const v2 = addVersion(svc, 'V0.2');
    svc.dispatch({ type: 'set_version_expectation', versionId: v1, expectation: '预期' });
    svc.dispatch({ type: 'set_version_expectation', versionId: v2, expectation: '预期' });
    const item = addNode(svc, v1, '待问事项', { status: 'in_progress' });
    mount(svc, v1, [item]);

    const blockingId = askInquiry(svc, {
      scope: 'item',
      scopeId: item,
      question: '要不要继续推进？',
      options: [{ label: '推进' }, { label: '暂停', tradeoff: '风险更低' }],
      recommendationIndex: 1,
      blocking: true,
    });
    const versionInquiryId = askInquiry(svc, {
      scope: 'version',
      scopeId: v2,
      question: '版本范围的问题',
      options: [{ label: '保留' }],
      blocking: true,
    });
    const warningId = askInquiry(svc, {
      scope: 'project',
      question: '项目方向是否保持？',
      options: [{ label: '保持' }],
      blocking: false,
    });

    const result = inbox(svc.state);
    const inquiryEntries = result.entries.filter((entry) => entry.type === 'inquiry');
    const byId = new Map(inquiryEntries.map((entry) => [entry.entityId, entry]));

    // 项目级问询同时落在两个版本范围内，但按实体去重只保留一条。
    expect(inquiryEntries).toHaveLength(3);
    expect(inquiryEntries.filter((entry) => entry.entityId === warningId)).toHaveLength(1);

    const blocking = byId.get(blockingId)!;
    expect(blocking).toMatchObject({
      type: 'inquiry',
      target: { kind: 'inquiry', id: blockingId },
      severity: 'blocking',
      versionId: v1,
      versionName: 'V0.1',
      sourceId: blockingId,
      since: svc.state.events.find((event) => event.type === 'inquiry.recorded')!.occurredAt,
    });
    expect(blocking.message).toContain('要不要继续推进？');
    expect(blocking.message).toContain('推进');
    expect(blocking.message).toContain('暂停');
    expect(blocking.message).toContain('风险更低');
    expect(blocking.message).toContain('建议：1. 暂停');
    expect(blocking.message).toContain('item');
    expect(blocking.message).toContain('待问事项');
    expect(blocking.message).toContain('天');
    expect(blocking.message).toContain('需要回答');
    expect(blocking.message).not.toContain('已阻断完成');
    expect(blocking.closeHint).toBe(
      `rdhub inquiry answer ${blockingId} --option <n>|--text <回答> --reason <原因>`,
    );
    expect(blocking.ageDays).not.toBeNull();

    const versionInquiry = byId.get(versionInquiryId)!;
    expect(versionInquiry).toMatchObject({ severity: 'blocking', versionId: v2 });

    const warning = byId.get(warningId)!;
    expect(warning).toMatchObject({
      severity: 'warning',
      versionId: null,
      versionName: INBOX_PROJECT_SCOPE_NAME,
    });
    // 固定排序：blocking 永远在 warning 之前。
    expect(result.entries.indexOf(blocking)).toBeLessThan(result.entries.indexOf(warning));
    expectConsistent(result);
  });

  it('已回答的问询立即消失；已取消版本下的问询不进入默认聚合', () => {
    const svc = makeService();
    const active = addVersion(svc, '在用版本');
    const cancelled = addVersion(svc, '已取消版本');
    svc.dispatch({ type: 'set_version_expectation', versionId: active, expectation: '预期' });
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再交付' });

    const openId = askInquiry(svc, {
      scope: 'version',
      scopeId: active,
      question: '在用版本的问题',
      options: [{ label: 'A' }],
      blocking: true,
    });
    const cancelledId = askInquiry(svc, {
      scope: 'version',
      scopeId: cancelled,
      question: '已取消版本的问题',
      options: [{ label: 'B' }],
      blocking: true,
    });

    expect(inbox(svc.state).entries.some((entry) => entry.entityId === cancelledId)).toBe(false);

    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: openId,
      optionIndex: 0,
      reason: '已决定',
    });
    const result = inbox(svc.state);
    expect(result.entries.some((entry) => entry.entityId === openId)).toBe(false);
    expect(result.entries.some((entry) => entry.entityId === cancelledId)).toBe(false);
    expectConsistent(result);
  });

  it('handoff.pending 复用同一问询条目，焦点首条阻断可以命中 blocking 问询', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'set_version_expectation', versionId: version, expectation: '预期' });
    const inquiryId = askInquiry(svc, {
      scope: 'version',
      scopeId: version,
      question: '交付前要决定的问题',
      options: [{ label: '现在做' }, { label: '以后做' }],
      recommendationIndex: 0,
      blocking: true,
    });

    const handoff = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    const pending = handoff.pending.groups.flatMap((group) => group.entries);
    const entry = pending.find((candidate) => candidate.entityId === inquiryId);
    expect(entry).toMatchObject({ type: 'inquiry', severity: 'blocking' });
    expect(entry?.closeHint).toContain(`rdhub inquiry answer ${inquiryId}`);
    expect(handoff.focus.firstBlocking).toMatchObject({
      source: 'inbox',
      entityId: inquiryId,
      code: inquiryId,
    });
  });
});

describe('判断队列：审查结论', () => {
  function setup(name = '待审查事项') {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, name, { status: 'in_progress' });
    mount(svc, version, [item]);
    const criterion = addCriterion(svc, item, '单元测试通过');
    return { svc, version, item, criterion };
  }

  function reject(
    svc: Service,
    item: string,
    criterion: string,
    reason = '证据不足',
  ): void {
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason,
      findings: [{ criterionId: criterion, status: 'fail', note: '没有测试报告' }],
    });
  }

  it('有效 reject 是 blocking，消息列出失败条件，关闭方式指向复核 / 重审；只读', () => {
    const { svc, version, item, criterion } = setup();
    reject(svc, item, criterion);
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const result = inbox(svc.state);
    const entry = result.entries.find((candidate) => candidate.sourceId === 'review_verdict');
    expect(entry).toMatchObject({
      entityId: item,
      type: 'review',
      sourceId: 'review_verdict',
      severity: 'blocking',
      versionId: version,
      versionName: 'V0.1',
    });
    expect(entry?.message).toContain('reject');
    expect(entry?.message).toContain('证据不足');
    expect(entry?.message).toContain('单元测试通过');
    expect(entry?.message).toContain('没有测试报告');
    expect(entry?.closeHint).toContain('rdhub review');
    expect(entry?.closeHint).toContain('review record');
    expectConsistent(result);

    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
    expect(inbox(svc.state)).toEqual(result);
  });

  it('approve 不产生审查结论条目', () => {
    const { svc, item, criterion } = setup();
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '验收通过',
      findings: [{ criterionId: criterion, status: 'pass', note: '已核对' }],
    });
    const result = inbox(svc.state);
    expect(result.entries.some((entry) => entry.sourceId === 'review_verdict')).toBe(false);
    expectConsistent(result);
  });

  it('审查后契约变更：reject 降为 warning 并提示重新审查', () => {
    const { svc, item, criterion } = setup();
    reject(svc, item, criterion);
    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId: criterion,
      description: '新口径',
    });

    const result = inbox(svc.state);
    const entry = result.entries.find((candidate) => candidate.sourceId === 'review_verdict');
    expect(entry?.severity).toBe('warning');
    expect(entry?.message).toContain('已过期');
    expect(entry?.message).toContain('重新审查');
    expect(entry?.message).toContain('criterion.updated');
    expect(entry?.closeHint).toContain('重新审查');
    expectConsistent(result);
  });

  it('契约变更集合固定：条件 / 证据 / 状态 / 目标变化过期，推进记录不过期', () => {
    const cases: Array<{
      type: string;
      change: (svc: Service, item: string, criterion: string) => void;
    }> = [
      {
        type: 'criterion.updated',
        change: (svc, item, criterion) =>
          svc.dispatch({
            type: 'update_criterion',
            nodeId: item,
            criterionId: criterion,
            description: '新口径',
          }),
      },
      {
        type: 'evidence.submitted',
        change: (svc, item, criterion) =>
          svc.dispatch({
            type: 'submit_evidence',
            nodeId: item,
            uri: 'repo://evidence.txt',
            criterionIds: [criterion],
          }),
      },
      {
        type: 'item.status_changed',
        change: (svc, item) =>
          svc.dispatch({ type: 'change_status', nodeId: item, to: 'paused' }),
      },
      {
        type: 'goal.changed',
        change: (svc, item) =>
          svc.dispatch({ type: 'change_goal', nodeId: item, goal: '新目标' }),
      },
    ];

    for (const entry of cases) {
      const { svc, item, criterion } = setup();
      reject(svc, item, criterion);
      entry.change(svc, item, criterion);
      const verdict = inbox(svc.state).entries.find(
        (candidate) => candidate.sourceId === 'review_verdict',
      );
      expect(verdict?.severity, entry.type).toBe('warning');
      expect(verdict?.message, entry.type).toContain(entry.type);
    }

    // 推进记录不属于契约变更：驳回仍然有效。
    const { svc, item, criterion } = setup();
    reject(svc, item, criterion);
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '继续推进',
    });
    const effective = inbox(svc.state).entries.find(
      (candidate) => candidate.sourceId === 'review_verdict',
    );
    expect(effective?.severity).toBe('blocking');
    expect(effective?.message).not.toContain('已过期');
  });

  it('同一事项处于 review 且已有有效驳回时只保留一条，不重复刷屏', () => {
    const { svc, item, criterion } = setup();
    submitForReview(svc, item);
    reject(svc, item, criterion);

    const result = inbox(svc.state);
    const entries = result.entries.filter((entry) => entry.entityId === item);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.type).toBe('review');
    expect(entries[0]?.sourceId).toBe('review_verdict');
    expect(entries[0]?.severity).toBe('blocking');
    expect(result.counts.byType.review).toBe(1);
    expectConsistent(result);
  });
});

describe('判断队列：未处置发现', () => {
  function setup() {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '审查事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    const fail = addCriterion(svc, item, '失败条件');
    const blocked = addCriterion(svc, item, '无法判断条件');
    const concern = addCriterion(svc, item, '保留条件');
    const pass = addCriterion(svc, item, '通过条件');
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '发现问题',
      findings: [
        { criterionId: fail, status: 'fail', note: '没有测试报告' },
        { criterionId: blocked, status: 'blocked', note: '无法复现' },
        { criterionId: concern, status: 'concern', note: '先上线' },
        { criterionId: pass, status: 'pass', note: '已核对' },
      ],
    });
    return { svc, version, item, findings: projectFindings(svc.state) };
  }

  it('review_finding：按状态映射严重度，pass 不出现，带来源审查、事项与处置命令', () => {
    const { svc, version, findings } = setup();
    const result = inbox(svc.state);
    const entries = result.entries.filter((entry) => entry.type === 'review_finding');
    expect(entries).toHaveLength(3);
    const byId = new Map(entries.map((entry) => [entry.entityId, entry]));

    for (const finding of findings.filter((entry) => entry.findingStatus !== 'pass')) {
      const entry = byId.get(finding.findingId);
      expect(entry).toMatchObject({
        entityId: finding.findingId,
        sourceId: finding.findingId,
        versionId: version,
        versionName: 'V0.1',
        since: finding.recordedAt,
      });
      expect(entry?.severity).toBe(
        finding.findingStatus === 'concern' ? 'warning' : 'blocking',
      );
      expect(entry?.message).toContain('审查事项');
      expect(entry?.message).toContain('来源审查');
      expect(entry?.message).toContain(finding.reviewId ?? finding.reviewEventId);
      expect(entry?.closeHint).toContain(`rdhub finding resolve ${finding.findingId}`);
      expect(entry?.ageDays).not.toBeNull();
    }

    const passFinding = findings.find((finding) => finding.findingStatus === 'pass')!;
    expect(byId.has(passFinding.findingId)).toBe(false);
    // 同一 findingId 只出现一次。
    expect(
      result.entries.filter((entry) => entry.entityId === findings[0]!.findingId),
    ).toHaveLength(1);
    expectConsistent(result);
  });

  it('排序：blocking 发现先于 warning；同一严重度下旧的发现先出现', () => {
    const { svc, item, findings } = setup();
    const entries = inbox(svc.state).entries.filter(
      (entry) => entry.type === 'review_finding',
    );
    const failIndex = entries.findIndex((entry) => entry.severity === 'blocking');
    const concernIndex = entries.findIndex((entry) => entry.severity === 'warning');
    expect(failIndex).toBeGreaterThanOrEqual(0);
    expect(concernIndex).toBeGreaterThan(failIndex);

    // 第二次审查产生新的同严重度发现：旧的仍排在前面。
    const criterion = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '再次审查',
      findings: [{ criterionId: criterion, status: 'fail', note: '仍未通过' }],
    });
    const all = projectFindings(svc.state);
    const older = findings.find((finding) => finding.findingStatus === 'fail')!;
    const newer = all.find(
      (finding) => finding.findingId !== older.findingId && finding.findingStatus === 'fail',
    )!;
    const sorted = inbox(svc.state).entries.filter(
      (entry) => entry.type === 'review_finding',
    );
    expect(sorted.findIndex((entry) => entry.entityId === older.findingId)).toBeLessThan(
      sorted.findIndex((entry) => entry.entityId === newer.findingId),
    );
  });

  it('处置后条目立即消失，其它未处置发现保留', () => {
    const { svc, findings } = setup();
    const target = findings.find((finding) => finding.findingStatus === 'fail')!;
    svc.dispatch({
      type: 'resolve_finding',
      findingId: target.findingId,
      resolution: 'fixed',
      reason: '已补充测试报告',
    });

    const result = inbox(svc.state);
    expect(result.entries.some((entry) => entry.entityId === target.findingId)).toBe(false);
    expect(result.entries.filter((entry) => entry.type === 'review_finding')).toHaveLength(2);
    expectConsistent(result);
  });
});

describe('判断队列：风险处置', () => {
  const TODAY = '2026-12-15';

  it('风险条目带处置文案：无处置按严重度，有效处置降为 info', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const medium = addNode(svc, version, '中风险', {
      type: 'risk',
      metadata: { severity: 'medium' },
    });
    const disposed = addNode(svc, version, '已接受风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: disposed,
      decision: 'accept',
      reason: '影响可控',
      reviewAt: '2026-12-20',
    });

    const result = inbox(svc.state, { today: TODAY });
    const mediumEntry = result.entries.find(
      (entry) => entry.entityId === medium && entry.type === 'risk',
    );
    expect(mediumEntry?.severity).toBe('warning');

    const disposedEntry = result.entries.find(
      (entry) => entry.entityId === disposed && entry.type === 'risk',
    );
    expect(disposedEntry?.target).toEqual({ kind: 'risk', id: disposed });
    expect(disposedEntry?.severity).toBe('info');
    expect(disposedEntry?.message).toContain('接受');
    expect(disposedEntry?.message).toContain('影响可控');
    expect(disposedEntry?.message).toContain('复核点 2026-12-20');
    expect(disposedEntry?.message).toContain('有效');
    expectConsistent(result);
  });

  it('过期处置升为 blocking，关闭提示补充重新处置命令', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const low = addNode(svc, version, '低风险', {
      type: 'risk',
      metadata: { severity: 'low' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: low,
      decision: 'watch',
      reason: '稍后复核',
      reviewAt: '2026-12-01',
    });

    const first = inbox(svc.state, { today: TODAY });
    const entry = first.entries.find((candidate) => candidate.entityId === low);
    // 低风险本来只是 info；过期后风险条目升级为 blocking，压过任务台的 warning。
    expect(entry?.type).toBe('risk');
    expect(entry?.severity).toBe('blocking');
    expect(entry?.message).toContain('已过期');
    expect(entry?.message).toContain('观察');
    expect(entry?.closeHint).toContain('risk dispose');
    expect(inbox(svc.state, { today: TODAY })).toEqual(first);
    expectConsistent(first);
  });

  it('复核点当天仍有效；次日才过期，today 完全由调用方注入', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'accept',
      reason: '复核后接受',
      reviewAt: TODAY,
    });

    expect(
      inbox(svc.state, { today: TODAY }).entries.find((entry) => entry.entityId === risk)?.severity,
    ).toBe('info');
    expect(
      inbox(svc.state, { today: '2026-12-16' }).entries.find(
        (entry) => entry.entityId === risk,
      )?.severity,
    ).toBe('blocking');
  });
});


/** 记录一条提案：baselineRevision 默认取记录前的当前 revision，便于构造未过期提案。 */
function recordProposal(
  svc: Service,
  overrides: Partial<Record<string, unknown>> = {},
): string {
  const proposalId = (overrides['proposalId'] as string | undefined) ?? 'proposal-1';
  svc.dispatch({
    type: 'record_proposal',
    proposalId,
    planId: 'plan-1',
    baselineRevision: svc.state.project.revision,
    reason: '推进事项',
    commands: [{ type: 'set_project_direction', expectation: '方向' }],
    check: { blocking: 0, warning: 0, findings: [] },
    diff: { added: 1, updated: 0, removed: 0 },
    ...overrides,
  } as Parameters<Service['dispatch']>[0]);
  return proposalId;
}

describe('判断队列：待批提案', () => {
  it('待批提案按所属版本进入判断台：warning、含理由与基线、可批准驳回', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    const baselineRevision = svc.state.project.revision;
    recordProposal(svc, {
      proposalId: 'proposal-v1',
      planId: 'plan-v1',
      baselineRevision,
      reason: '把事项切回进行中',
      commands: [{ type: 'change_status', nodeId: item, to: 'in_progress' }],
    });

    const result = inbox(svc.state);
    const entry = result.entries.find((candidate) => candidate.entityId === 'proposal-v1');
    expect(entry).toMatchObject({
      type: 'proposal',
      target: { kind: 'proposal', id: 'proposal-v1' },
      severity: 'warning',
      versionId: version,
      versionName: 'V0.1',
      sourceId: 'proposal-v1',
      since: svc.state.events.at(-1)!.occurredAt,
    });
    expect(entry?.message).toContain('把事项切回进行中');
    expect(entry?.message).toContain(`基线 revision ${baselineRevision}`);
    expect(entry?.closeHint).toContain('plan approve proposal-v1');
    expect(entry?.closeHint).toContain('plan reject proposal-v1');
    expect(entry?.ageDays).not.toBeNull();
    expectConsistent(result);
  });

  it('无法确定版本时明确归到项目级，不猜版本', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1');
    const v2 = addVersion(svc, 'V2');
    const item1 = addNode(svc, v1, '事项一', { status: 'in_progress' });
    const item2 = addNode(svc, v2, '事项二', { status: 'in_progress' });

    recordProposal(svc, {
      proposalId: 'proposal-no-ref',
      planId: 'plan-no-ref',
      commands: [{ type: 'set_project_direction', expectation: '新方向' }],
    });
    recordProposal(svc, {
      proposalId: 'proposal-mixed',
      planId: 'plan-mixed',
      commands: [
        { type: 'change_status', nodeId: item1, to: 'in_progress' },
        { type: 'change_status', nodeId: item2, to: 'in_progress' },
      ],
    });
    recordProposal(svc, {
      proposalId: 'proposal-unknown',
      planId: 'plan-unknown',
      commands: [{ type: 'change_status', nodeId: 'missing-item', to: 'in_progress' }],
    });
    recordProposal(svc, {
      proposalId: 'proposal-longterm',
      planId: 'plan-longterm',
      commands: [{ type: 'create_goal', name: '长期目标', content: '内容', scope: 'longterm' }],
    });

    const result = inbox(svc.state);
    for (const id of ['proposal-no-ref', 'proposal-mixed', 'proposal-unknown', 'proposal-longterm']) {
      const entry = result.entries.find((candidate) => candidate.entityId === id);
      expect(entry).toMatchObject({
        type: 'proposal',
        versionId: null,
        versionName: INBOX_PROJECT_SCOPE_NAME,
      });
    }
  });

  it('同一提案引用同版本多个事项只产生一条；同版本与项目级聚合不重复', () => {
    const svc = makeService();
    const v1 = addVersion(svc, 'V1');
    const v2 = addVersion(svc, 'V2');
    const item1a = addNode(svc, v1, '事项 A', { status: 'in_progress' });
    const item1b = addNode(svc, v1, '事项 B', { status: 'in_progress' });
    const item2 = addNode(svc, v2, '事项 C', { status: 'in_progress' });

    recordProposal(svc, {
      proposalId: 'proposal-v1',
      planId: 'plan-v1',
      commands: [
        { type: 'change_status', nodeId: item1a, to: 'in_progress' },
        { type: 'change_status', nodeId: item1b, to: 'in_progress' },
      ],
    });
    recordProposal(svc, {
      proposalId: 'proposal-v2',
      planId: 'plan-v2',
      commands: [{ type: 'change_status', nodeId: item2, to: 'in_progress' }],
    });
    recordProposal(svc, {
      proposalId: 'proposal-project',
      planId: 'plan-project',
      commands: [{ type: 'set_project_direction', expectation: '项目方向' }],
    });

    const aggregated = inbox(svc.state);
    expect(aggregated.entries.filter((entry) => entry.entityId === 'proposal-v1')).toHaveLength(1);
    expect(aggregated.entries.filter((entry) => entry.entityId === 'proposal-project')).toHaveLength(1);
    expectConsistent(aggregated);

    const v1Only = inbox(svc.state, { version: v1 });
    expect(v1Only.entries.map((entry) => entry.entityId).filter((id) => id.startsWith('proposal-'))).toEqual([
      'proposal-v1',
      'proposal-project',
    ]);
    expectConsistent(v1Only);
  });

  it('基线过期（记录提案后 revision 变化）按 blocking 进入，并提示重新提案', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    recordProposal(svc, {
      proposalId: 'proposal-fresh',
      planId: 'plan-fresh',
      commands: [{ type: 'change_status', nodeId: item, to: 'in_progress' }],
    });

    const fresh = inbox(svc.state).entries.find((entry) => entry.entityId === 'proposal-fresh');
    expect(fresh?.severity).toBe('warning');
    expect(fresh?.message).not.toContain('已过期');

    addNode(svc, svc.rootId, '提案后新增事项');
    const result = inbox(svc.state);
    const stale = result.entries.find((entry) => entry.entityId === 'proposal-fresh');
    expect(stale).toMatchObject({ type: 'proposal', severity: 'blocking', versionId: version });
    expect(stale?.message).toContain('已过期');
    expect(stale?.message).toContain('重新提案');
    expect(stale?.closeHint).toContain('重新提案');
    expect(result.counts.bySeverity.blocking).toBeGreaterThanOrEqual(1);
    expectConsistent(result);
  });

  it('批准或驳回后条目消失并进入最近处理', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    recordProposal(svc, {
      proposalId: 'proposal-approve',
      planId: 'plan-approve',
      commands: [{ type: 'change_status', nodeId: item, to: 'in_progress' }],
    });
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal-approve',
      decision: 'approve',
      reason: '同意推进',
    });

    const approved = inbox(svc.state);
    expect(approved.entries.some((entry) => entry.entityId === 'proposal-approve')).toBe(false);
    const approvedResolved = approved.resolved.find((entry) => entry.entityId === 'proposal-approve');
    expect(approvedResolved).toMatchObject({
      kind: 'verdict',
      planId: 'plan-approve',
      verdict: null,
    });
    expect(approvedResolved?.message).toContain('提案已批准');
    expect(approvedResolved?.message).toContain('同意推进');

    recordProposal(svc, {
      proposalId: 'proposal-reject',
      planId: 'plan-reject',
      commands: [{ type: 'change_status', nodeId: item, to: 'in_progress' }],
    });
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal-reject',
      decision: 'reject',
      reason: '方案风险过高',
    });

    const rejected = inbox(svc.state);
    expect(rejected.entries.some((entry) => entry.entityId === 'proposal-reject')).toBe(false);
    const rejectedResolved = rejected.resolved.find((entry) => entry.entityId === 'proposal-reject');
    expect(rejectedResolved?.message).toContain('提案已驳回');
    expect(rejectedResolved?.message).toContain('方案风险过高');
    expectConsistent(rejected);
  });
});


describe('判断队列契约偏差 contract_deviation', () => {
  type Service = ReturnType<typeof makeService>;

  function setupContract(svc: Service) {
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '契约事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    const criterionId = addCriterion(svc, item, '契约条件');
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

  it('严重度映射固定：未确认 blocking / 已确认 info / warning；三个投影一致', () => {
    const svc = makeService();
    const { version, item, criterionId } = setupContract(svc);
    // 契约之后有改动 → warning 偏差。
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'abcdef1',
      summary: '契约后改动',
      files: [{ path: 'src/a.ts' }],
    });
    svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'criterion_unmet',
      entityId: criterionId,
      reason: '接受未满足偏差',
    });

    const reconcile = buildWorkReconcile(svc.state, item);
    const result = inbox(svc.state, { version });
    const entries = result.entries.filter((entry) => entry.type === 'contract_deviation');
    expect(entries.map((entry) => [entry.sourceId, entry.severity])).toEqual([
      ['no_evidence', 'blocking'],
      ['change_after_contract', 'warning'],
      ['criterion_unmet', 'info'],
    ]);
    for (const entry of entries) {
      expect(entry.versionId).toBe(version);
      expect(entry.versionName).toBe('V1');
      expect(entry.closeHint.trim().length).toBeGreaterThan(0);
      expect(entry.message).toContain('契约偏差');
    }
    const byCode = new Map(entries.map((entry) => [entry.sourceId, entry]));
    expect(byCode.get('criterion_unmet')?.message).toContain('接受未满足偏差');
    expect(byCode.get('no_evidence')?.message).toContain(criterionId);
    expect(byCode.get('no_evidence')?.closeHint).toContain('work ack');
    expect(byCode.get('change_after_contract')?.closeHint).toContain('work ack');
    // 已确认 blocking 降为 info 后不再属于 blocking 组。
    expect(
      entries.filter((entry) => entry.severity === 'blocking').map((entry) => entry.sourceId),
    ).toEqual(['no_evidence']);
    expect(result.counts.bySeverity.blocking).toBe(
      result.entries.filter((entry) => entry.severity === 'blocking').length,
    );

    const brief = buildWorkBrief(svc.state, item, { generatedAt: GENERATED_AT });
    expect(brief.contractDeviations.entries).toEqual(reconcile.deviations);
    expect(brief.contractDeviations.entries.map((entry) => [entry.code, entry.acknowledged])).toEqual(
      [
        ['criterion_unmet', true],
        ['no_evidence', false],
        ['change_after_contract', false],
      ],
    );

    const handoff = buildHandoff(svc.state, { generatedAt: GENERATED_AT, version });
    const pending = handoff.pending.groups.flatMap((group) => group.entries);
    const pendingOpen = pending.find((entry) => entry.sourceId === 'no_evidence');
    const pendingAck = pending.find((entry) => entry.sourceId === 'criterion_unmet');
    expect(pendingOpen?.severity).toBe('blocking');
    expect(pendingAck?.severity).toBe('info');
    expect(pendingOpen?.closeHint).toBe(byCode.get('no_evidence')?.closeHint);

    // 确认 warning 偏差后降为 info，不再占 warning。
    const change = reconcile.deviations.find((entry) => entry.code === 'change_after_contract')!;
    svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'change_after_contract',
      entityId: change.entityId,
      reason: '确认改动',
    });
    const after = inbox(svc.state, { version }).entries.filter(
      (entry) => entry.type === 'contract_deviation',
    );
    expect(after.find((entry) => entry.sourceId === 'change_after_contract')?.severity).toBe(
      'info',
    );
    expectConsistent(inbox(svc.state, { version }));
  });

  it('无契约不刷屏；条目可关闭且在事实修复后消失', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const item = addNode(svc, version, '无契约事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    const criterionId = addCriterion(svc, item, '条件');
    expect(
      inbox(svc.state, { version }).entries.some((entry) => entry.type === 'contract_deviation'),
    ).toBe(false);

    svc.dispatch({
      type: 'record_work_contract',
      itemId: item,
      criteriaIds: [criterionId],
      intent: '完成',
      stopConditions: ['验收通过'],
      reason: '记录契约',
    });
    const withDeviation = inbox(svc.state, { version });
    const devEntry = withDeviation.entries.find(
      (entry) => entry.type === 'contract_deviation' && entry.sourceId === 'no_evidence',
    )!;
    expect(devEntry.closeHint).toContain('evidence');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'repo://fixed.txt',
      criterionIds: [criterionId],
    });
    expect(
      inbox(svc.state, { version }).entries.some((entry) => entry.type === 'contract_deviation'),
    ).toBe(false);
    expectConsistent(inbox(svc.state, { version }));
  });
});

describe('判断队列范围漂移 scope_drift', () => {
  type Service = ReturnType<typeof makeService>;

  function addVersionGoal(svc: Service, versionId: string, name: string): string {
    return svc.dispatch({
      type: 'create_goal',
      name,
      content: `${name} 的内容`,
      scope: 'version',
      versionId,
    })[0]!.nodeId!;
  }

  function recordAlignment(
    svc: Service,
    versionId: string,
    clauses: Array<{ key: string; text: string; goalIds: string[] }>,
  ): void {
    svc.dispatch({
      type: 'record_alignment',
      versionId,
      promise: svc.state.versions[versionId]!.description,
      clauses,
      supportGoals: [],
      reason: '测试对账',
    });
  }

  function recordScope(
    svc: Service,
    versionId: string,
    targetKind: 'clause' | 'goal',
    targetId: string,
    targetSnapshot: string,
    resolution: 'keep' | 'drop' | 'add' | 'defer' | 'replan',
  ): void {
    svc.dispatch({
      type: 'record_scope_change',
      versionId,
      targetKind,
      targetId,
      targetSnapshot,
      resolution,
      reason: '测试范围决定',
    });
  }

  it('只有未解释漂移进入队列；已解释漂移不入队；失效决定 warning 且提示重新决定', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    const goalA = addVersionGoal(svc, version, '目标 A');
    const goalB = addVersionGoal(svc, version, '目标 B');
    recordAlignment(svc, version, [
      { key: 'c1', text: '已覆盖子句', goalIds: [goalA] },
      { key: 'c2', text: '未覆盖子句', goalIds: [] },
    ]);

    const first = inbox(svc.state, { version });
    const firstDrift = first.entries.filter((entry) => entry.type === 'scope_drift');
    expect(firstDrift.map((entry) => [entry.sourceId, entry.severity])).toEqual([
      ['uncovered_clause', 'warning'],
      ['unmapped_goal', 'warning'],
    ]);
    expect(firstDrift.map((entry) => entry.entityId)).toEqual([
      `scope_drift:${version}:clause:c2`,
      `scope_drift:${version}:goal:${goalB}`,
    ]);
    expect(firstDrift.every((entry) => entry.closeHint.trim().length > 0)).toBe(true);
    // 同一 revision 输出稳定。
    expect(inbox(svc.state, { version })).toEqual(first);
    expectConsistent(first);

    // 只解释子句：目标漂移仍然进入队列。
    recordScope(svc, version, 'clause', 'c2', '未覆盖子句', 'keep');
    expect(
      inbox(svc.state, { version })
        .entries.filter((entry) => entry.type === 'scope_drift')
        .map((entry) => entry.sourceId),
    ).toEqual(['unmapped_goal']);

    // 再解释目标：未解释漂移清空，不重复刷屏。
    recordScope(svc, version, 'goal', goalB, '目标 B', 'defer');
    expect(
      inbox(svc.state, { version }).entries.filter((entry) => entry.type === 'scope_drift'),
    ).toEqual([]);

    // 重新对账 + 目标改名：两条决定失效，各自一条 warning 并要求重新决定。
    recordAlignment(svc, version, [
      { key: 'c1', text: '已覆盖子句', goalIds: [goalA] },
      { key: 'c2', text: '未覆盖子句（修订）', goalIds: [] },
    ]);
    svc.dispatch({ type: 'update_goal', goalId: goalB, patch: { name: '目标 B 改名' } });

    const invalid = inbox(svc.state, { version });
    const invalidDrift = invalid.entries.filter((entry) => entry.type === 'scope_drift');
    expect(invalidDrift).toHaveLength(2);
    expect(invalidDrift.every((entry) => entry.sourceId === 'invalid_decision')).toBe(true);
    expect(invalidDrift.every((entry) => entry.severity === 'warning')).toBe(true);
    expect(invalidDrift.every((entry) => entry.closeHint.includes('重新决定'))).toBe(true);
    expect(invalidDrift.map((entry) => entry.entityId)).toEqual([
      `scope_decision:${version}:clause:c2`,
      `scope_decision:${version}:goal:${goalB}`,
    ]);
    expectConsistent(invalid);
  });

  it('没有对账记录时不产生范围漂移条目：先对账，才有可解释的漂移', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    addVersionGoal(svc, version, '目标 A');
    const result = inbox(svc.state, { version });
    expect(result.entries.some((entry) => entry.type === 'scope_drift')).toBe(false);
  });
});

describe('判断队列：未裁决决定 decision', () => {
  function recordDecision(svc: ReturnType<typeof makeService>, decisionId: string): void {
    svc.dispatch({
      type: 'record_decision',
      decisionId,
      title: '选择推进路径',
      reason: '需要人裁决',
      options: [
        { key: 'a', label: '路径 A', commands: [] },
        { key: 'b', label: '路径 B', commands: [] },
      ],
    });
  }

  it('只收 open 决定：info、项目级 target decision:<id>，消息含标题/选项数/revision/年龄', () => {
    const svc = makeService();
    recordDecision(svc, 'decision:open');
    const revision = svc.state.project.revision;

    const result = inbox(svc.state);
    const entry = result.entries.find((candidate) => candidate.entityId === 'decision:open');
    expect(entry).toMatchObject({
      target: { kind: 'decision', id: 'decision:open' },
      type: 'decision',
      severity: 'info',
      versionId: null,
      versionName: INBOX_PROJECT_SCOPE_NAME,
      sourceId: 'decision:open',
    });
    expect(entry?.since).not.toBeNull();
    expect(entry?.ageDays).not.toBeNull();
    expect(entry?.message).toContain('选择推进路径');
    expect(entry?.message).toContain('选项 2 条');
    expect(entry?.message).toContain(`revision ${revision}`);
    expect(entry?.message).toMatch(/已记录 \d+ 天/);
    expect(entry?.closeHint).toContain(
      'rdhub decide resolve decision:open --option <key> --reason <原因>',
    );
    expect(entry?.closeHint).toContain('rdhub decide context --target decision:decision:open');
    expect(result.counts.byType.decision).toBe(1);
    expectConsistent(result);
  });

  it('裁决后条目消失并进入最近处理；superseded 决定也不进入条目', () => {
    const svc = makeService();
    recordDecision(svc, 'decision:resolved');
    recordDecision(svc, 'decision:replaced');
    svc.dispatch({
      type: 'resolve_decision',
      decisionId: 'decision:resolved',
      optionKey: 'a',
      reason: '选择路径 A',
    });
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:replacement',
      title: '替代决定',
      reason: '取代旧决定',
      options: [{ key: 'c', label: '路径 C', commands: [] }],
      supersedes: ['decision:replaced'],
    });

    const result = inbox(svc.state);
    expect(result.entries.some((entry) => entry.entityId === 'decision:resolved')).toBe(false);
    expect(result.entries.some((entry) => entry.entityId === 'decision:replaced')).toBe(false);
    expect(
      result.entries.find((entry) => entry.entityId === 'decision:replacement'),
    ).toMatchObject({ type: 'decision', severity: 'info' });

    const resolved = result.resolved.find((entry) => entry.entityId === 'decision:resolved');
    expect(resolved).toMatchObject({
      kind: 'verdict',
      entityId: 'decision:resolved',
      entityName: '选择推进路径',
      verdict: null,
      planId: null,
    });
    expect(resolved?.message).toContain('决定已裁决');
    expect(resolved?.message).toContain('路径 A');
    expect(resolved?.message).toContain('选择路径 A');
    expectConsistent(result);
  });

  it('回访条目：已裁决且带 revisitWhen 的决定在后续写入后出现，回访后消失，被取代后不再出现', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待推进事项');
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:revisit',
      title: '选择推进路径',
      reason: '需要人裁决',
      revisitWhen: '一周后复核',
      options: [
        { key: 'a', label: '路径 A', commands: [] },
        { key: 'b', label: '路径 B', commands: [] },
      ],
    });
    svc.dispatch({
      type: 'resolve_decision',
      decisionId: 'decision:revisit',
      optionKey: 'a',
      reason: '选择路径 A',
    });

    // 裁决后尚无后续事件：不产生回访条目。
    expect(inbox(svc.state).entries.some((entry) => entry.entityId === 'decision:revisit')).toBe(
      false,
    );

    svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'in_progress' });
    const appeared = inbox(svc.state);
    const entry = appeared.entries.find((candidate) => candidate.entityId === 'decision:revisit');
    expect(entry).toMatchObject({
      target: { kind: 'decision', id: 'decision:revisit' },
      type: 'decision',
      severity: 'info',
      versionId: null,
      versionName: INBOX_PROJECT_SCOPE_NAME,
      sourceId: 'decision_revisit',
    });
    expect(entry?.message).toContain('一周后复核');
    expect(entry?.message).toContain('其后 1 条事件');
    expect(entry?.closeHint).toContain(
      'rdhub decide revisit decision:revisit --reason <原因>',
    );
    expectConsistent(appeared);

    svc.dispatch({
      type: 'revisit_decision',
      decisionId: 'decision:revisit',
      reason: '复核仍有效',
    });
    expect(inbox(svc.state).entries.some((entry) => entry.entityId === 'decision:revisit')).toBe(
      false,
    );

    svc.dispatch({ type: 'set_weight', nodeId: itemId, weight: 2 });
    expect(inbox(svc.state).entries.some((entry) => entry.entityId === 'decision:revisit')).toBe(
      true,
    );

    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:replacement',
      title: '改为路径 B',
      reason: '情况变化',
      options: [{ key: 'b', label: '路径 B', commands: [] }],
      supersedes: ['decision:revisit'],
    });
    const afterSupersede = inbox(svc.state);
    expect(
      afterSupersede.entries.some((entry) => entry.entityId === 'decision:revisit'),
    ).toBe(false);

    const allMemory = buildProjectMemory(svc.state, {
      generatedAt: GENERATED_AT,
      status: 'all',
    });
    const oldMemory = allMemory.entries.find(
      (entry) => entry.source.type === 'decision_record' && entry.source.id === 'decision:revisit',
    );
    const newMemory = allMemory.entries.find(
      (entry) => entry.source.type === 'decision_record' && entry.source.id === 'decision:replacement',
    );
    expect(oldMemory?.status).toBe('superseded');
    expect(oldMemory?.supersededBy).toBe(newMemory?.id);
  });
});

describe('判断队列 outcome_repeated', () => {
  let outcomeSeq = 0;
  let clockMs = Date.parse(FIXED_START);

  /** 单调时钟：检查之后的改动必须严格更新，时效锚点才能生效。 */
  function tick(): string {
    clockMs += 60_000;
    return new Date(clockMs).toISOString();
  }

  function outcomeContext(state: ProjectState, plan?: { id: string; reason: string }) {
    outcomeSeq += 1;
    return createSystemContext({
      ids: createSequentialIds(outcomeSeq * 10_000),
      clock: tick,
      actor: { id: 'tester', type: 'user' },
      ...(plan === undefined ? {} : { plan }),
    });
  }

  function runOutcome(
    state: ProjectState,
    command: Command,
    plan?: { id: string; reason: string },
  ): ProjectState {
    return execute(state, command, outcomeContext(state, plan)).state;
  }

  /** 记录 → 批准 → 应用一份提案，保证尝试来自真实已应用提案。 */
  function applyOutcomeProposal(
    state: ProjectState,
    commands: Command[],
    seq: number,
  ): ProjectState {
    const proposalId = `proposal-outcome-${seq}`;
    const planId = `plan-outcome-${seq}`;
    let next = runOutcome(state, {
      type: 'record_proposal',
      proposalId,
      planId,
      baselineRevision: state.project.revision,
      reason: '重复推进',
      commands,
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: commands.length, updated: 0, removed: 0 },
    });
    next = runOutcome(next, {
      type: 'resolve_proposal',
      proposalId,
      decision: 'approve',
      reason: '同意',
    });
    const simulation = simulatePlan(
      next,
      commands,
      outcomeContext(next, { id: planId, reason: '重复推进' }),
    );
    if (!simulation.ok) {
      const failure = simulation.failure!;
      throw new Error(`应用失败：${failure.type}（${failure.code}）${failure.message}`);
    }
    return simulation.state;
  }

  interface RepeatedFixture {
    state: ProjectState;
    version: string;
    item: string;
    criterion: string;
    ref: string;
  }

  function repeatedCheck(attempts: number): RepeatedFixture {
    const svc = makeService('重复推进');
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    const criterion = addCriterion(svc, item);
    const command: Command = {
      type: 'record_check',
      nodeId: item,
      criterionId: criterion,
      command: 'pnpm test',
      exitCode: 0,
    };
    let state = svc.state;
    for (let seq = 1; seq <= attempts; seq += 1) {
      state = applyOutcomeProposal(state, [command], seq);
    }
    // 最后一次检查之后条件又变化：检查过期，最近连续尝试都未关闭。
    state = runOutcome(state, {
      type: 'update_criterion',
      nodeId: item,
      criterionId: criterion,
      description: '测试通过（新）',
    });
    return { state, version, item, criterion, ref: `check:${item}:${criterion}` };
  }

  it('连续 2 次未关闭为 warning：target 为版本、sourceId 为引用，只读且可关闭', () => {
    const fixture = repeatedCheck(2);
    const result = inbox(fixture.state);
    const entry = result.entries.find((candidate) => candidate.type === 'outcome_repeated');

    expect(entry).toMatchObject({
      target: { kind: 'version', id: fixture.version },
      severity: 'warning',
      versionId: fixture.version,
      versionName: 'V0.1',
      sourceId: fixture.ref,
      since: null,
      ageDays: null,
    });
    expect(entry?.message).toContain(`同一引用「${fixture.ref}」`);
    expect(entry?.message).toContain('2 次已应用尝试');
    expect(entry?.message).toContain('连续 2 次未关闭');
    expect(entry?.closeHint).toContain(`rdhub outcome --version ${fixture.version} --ref ${fixture.ref}`);
    expectConsistent(result);
  });

  it('连续 3 次未关闭升为 blocking：只是注意力，不产生领域事件', () => {
    const fixture = repeatedCheck(3);
    const revision = fixture.state.project.revision;
    const eventCount = fixture.state.events.length;
    const result = inbox(fixture.state);

    expect(
      result.entries.find((candidate) => candidate.type === 'outcome_repeated')?.severity,
    ).toBe('blocking');
    expect(fixture.state.project.revision).toBe(revision);
    expect(fixture.state.events).toHaveLength(eventCount);
    expectConsistent(result);
  });
});
