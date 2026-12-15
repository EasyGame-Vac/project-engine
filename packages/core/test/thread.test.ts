import { describe, expect, it } from 'vitest';
import {
  THREAD_PENDING_SOURCES,
  THREAD_SCHEMA_VERSION,
  buildMissionBoard,
  buildWorkThread,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  simulatePlan,
  summarizeWorkThread,
  type Command,
  type ProjectState,
  type WorkThread,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function thread(
  state: ProjectState,
  target: string,
  options: { limit?: number } = {},
): WorkThread {
  return buildWorkThread(state, target, {
    generatedAt: GENERATED_AT,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
}

/** 变更集时钟严格晚于已有事件；id 起点不同避免多次预演产生重复记录 id。 */
function planContext(state: ProjectState, planId: string, idStart = 1000) {
  const last = state.events.reduce<string | null>(
    (acc, event) => (acc === null || event.occurredAt > acc ? event.occurredAt : acc),
    null,
  );
  const start = last === null ? FIXED_START : new Date(Date.parse(last) + 60_000).toISOString();
  return createSystemContext({
    ids: createSequentialIds(idStart),
    clock: createSteppingClock(start),
    actor: { id: 'agent', type: 'agent' },
    plan: { id: planId, reason: '测试回合' },
  });
}

function applyOk(
  state: ProjectState,
  commands: Command[],
  planId: string,
  idStart = 1000,
): ProjectState {
  const result = simulatePlan(state, commands, planContext(state, planId, idStart));
  expect(result.ok).toBe(true);
  return result.state;
}

describe('工作线程 thread/v1', () => {
  it('事项按 id / 唯一名称解析；不存在 NODE_NOT_FOUND，重名 DUPLICATE 并给候选', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '唯一事项');
    expect(thread(svc.state, item).target.id).toBe(item);
    expect(thread(svc.state, '唯一事项').target.id).toBe(item);

    const missing = catchDomainError(() => thread(svc.state, '不存在的事项'));
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addNode(svc, svc.rootId, '重名事项');
    const second = addNode(svc, svc.rootId, '重名事项');
    const duplicate = catchDomainError(() => thread(svc.state, '重名事项'));
    expect(duplicate.code).toBe('DUPLICATE');
    const candidates = duplicate.details['candidates'] as Array<{ id: string; name: string }>;
    expect(candidates).toHaveLength(2);
    expect(candidates.map((candidate) => candidate.id)).toContain(second);
    // 用 id 仍然可以唯一定位。
    expect(thread(svc.state, second).target.name).toBe('重名事项');
  });

  it('空线程有明确占位；未知进度保持 null，不按 0 兜底', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '空线程');

    const result = thread(svc.state, item);
    expect(result.schemaVersion).toBe(THREAD_SCHEMA_VERSION);
    expect(result.progress).toBeNull();
    expect(result.progress).not.toBe(0);
    expect(result.rounds).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(summarizeWorkThread(result)).toEqual({
      previousRound: null,
      pendingHandoffs: [],
      pending: { count: 0, ids: [] },
    });
    expect(JSON.stringify(result)).toContain('"rounds":[]');
    expect(JSON.stringify(result)).toContain('"pending":[]');

    const invalid = catchDomainError(() => thread(svc.state, item, { limit: 0 }));
    expect(invalid.code).toBe('INVALID_ARGUMENT');
  });

  it('同一 revision 连续两次输出完全一致，只读且不产生事件 / 不改 revision', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '稳定事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    const roundRevision = svc.state.project.revision;
    const worked = applyOk(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '推进' }],
      `work:${item}:${roundRevision}`,
    );

    const before = JSON.stringify(worked);
    const eventsBefore = worked.events.length;
    const revisionBefore = worked.project.revision;

    const first = thread(worked, item);
    const second = thread(worked, item);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(worked)).toBe(before);
    expect(worked.events.length).toBe(eventsBefore);
    expect(worked.project.revision).toBe(revisionBefore);
    expect(first.revision).toBe(revisionBefore);
    expect(first.generatedAt).toBe(GENERATED_AT);
  });

  it('按 plan.id 聚合回合：revision、裁决、命令类型与关键产出都来自事件', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '有回合的事项', { status: 'in_progress' });
    const roundRevision = svc.state.project.revision;
    const workPlanId = `work:${item}:${roundRevision}`;

    const worked = applyOk(
      svc.state,
      [
        { type: 'change_goal', nodeId: item, goal: '新目标' },
        {
          type: 'add_progress_record',
          nodeId: item,
          kind: 'implementation',
          content: '推进记录',
        },
        { type: 'submit_evidence', nodeId: item, uri: 'repo://thread.txt' },
        {
          type: 'create_node',
          parentId: svc.rootId,
          input: { name: '新风险', type: 'risk', metadata: { severity: 'high' } },
        },
      ],
      workPlanId,
    );

    const result = thread(worked, item);
    expect(result.rounds).toHaveLength(1);
    const round = result.rounds[0]!;
    expect(round.itemId).toBe(item);
    expect(round.revision).toBe(roundRevision);
    expect(round.workPlanId).toBe(workPlanId);
    expect(round.handoffPlanId).toBe(`handoff:${item}:${roundRevision}`);
    expect(round.handoff).toBe('pending');
    // goal.changed 优先于其它事件。
    expect(round.verdict).toBe('redirect');
    expect(round.commandTypes).toEqual(
      expect.arrayContaining([
        'add_progress_record',
        'change_goal',
        'create_node',
        'submit_evidence',
      ]),
    );

    expect(round.outputs.recordIds).toHaveLength(1);
    expect(round.outputs.evidenceIds).toHaveLength(1);
    const goalChange = round.outputs.goalChanges.find((change) => change.field === 'goal');
    expect(goalChange).toMatchObject({ goalId: item, after: '新目标' });
    const riskId = Object.values(worked.items).find((entry) => entry.name === '新风险')!.id;
    expect(round.outputs.newRiskIds).toEqual([riskId]);
  });

  it('回合产出聚合改动事实 id：回合前的不出现，无改动时为空数组', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '改动回合', { status: 'in_progress' });
    const before = svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '回合前改动',
      files: [{ path: 'a.ts' }],
    });
    const roundRevision = svc.state.project.revision;
    const worked = applyOk(
      svc.state,
      [
        {
          type: 'record_change',
          itemId: item,
          commit: 'b'.repeat(40),
          summary: '回合内一',
          files: [{ path: 'b.ts', additions: 1 }],
        },
        {
          type: 'record_change',
          itemId: item,
          commit: 'c'.repeat(40),
          summary: '回合内二',
          files: [{ path: 'c.ts' }],
        },
        {
          type: 'add_progress_record',
          nodeId: item,
          kind: 'implementation',
          content: '推进',
        },
      ],
      `work:${item}:${roundRevision}`,
    );

    const round = thread(worked, item).rounds[0]!;
    const recordedInRound = worked.events
      .filter(
        (event) => event.type === 'change.recorded' && event.projectRevision > roundRevision,
      )
      .map((event) => event.eventId)
      .sort((a, b) => a.localeCompare(b));
    expect(recordedInRound).toHaveLength(2);
    expect(round.outputs.changeIds).toEqual(recordedInRound);
    expect(round.outputs.changeIds).not.toContain(before[0]!.eventId);

    // 没有改动事件的回合：空数组，不是 null。
    const secondRevision = worked.project.revision;
    const second = applyOk(
      worked,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '无改动' }],
      `work:${item}:${secondRevision}`,
      1200,
    );
    const emptyRound = thread(second, item).rounds[0]!;
    expect(emptyRound.revision).toBe(secondRevision);
    expect(emptyRound.outputs.changeIds).toEqual([]);
    expect(emptyRound.outputs.changeIds).not.toBeNull();

    // 只读：投影不改 state。
    const snapshot = JSON.stringify(second);
    thread(second, item);
    expect(JSON.stringify(second)).toBe(snapshot);
  });

  it('回流 applied / pending 与事件流一致', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '回流事项', { status: 'in_progress' });
    const roundRevision = svc.state.project.revision;
    const worked = applyOk(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '工作' }],
      `work:${item}:${roundRevision}`,
    );

    expect(thread(worked, item).rounds[0]!.handoff).toBe('pending');

    const handed = applyOk(
      worked,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '回流' }],
      `handoff:${item}:${roundRevision}`,
      1200,
    );
    const applied = thread(handed, item);
    expect(applied.rounds).toHaveLength(1);
    expect(applied.rounds[0]!.handoff).toBe('applied');
  });

  it('畸形 planId 不进入线程，也不会把回流误标为已应用', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '畸形变更集', { status: 'in_progress' });
    const roundRevision = svc.state.project.revision;
    let state = applyOk(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '合法' }],
      `work:${item}:${roundRevision}`,
    );

    const malformed = [
      `work::${roundRevision}`,
      `work:${item}:abc`,
      `work:${item}:-1`,
      `work:${item}:1.5`,
      `handoff:${item}:abc`,
    ];
    for (const [index, planId] of malformed.entries()) {
      state = applyOk(
        state,
        [
          {
            type: 'add_progress_record',
            nodeId: item,
            kind: 'implementation',
            content: `畸形 ${index}`,
          },
        ],
        planId,
        2000 + index * 100,
      );
    }

    const result = thread(state, item);
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]!.workPlanId).toBe(`work:${item}:${roundRevision}`);
    expect(result.rounds[0]!.handoff).toBe('pending');
  });

  it('未决来自当前事实：条件 / 缺证据 / 开放风险 / 待处理回流 / 依赖阻塞，固定排序', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '待办事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    const risk = addNode(svc, svc.rootId, '关联风险', {
      type: 'risk',
      metadata: { severity: 'high', relatedItemIds: [item] },
    });
    // 关闭的风险不算未决。
    const closedRisk = addNode(svc, svc.rootId, '已关闭风险', {
      type: 'risk',
      metadata: { relatedItemIds: [item] },
    });
    svc.dispatch({ type: 'cancel_node', nodeId: closedRisk, reason: '已处理' });
    const prerequisite = addNode(svc, svc.rootId, '未完成前置', {
      status: 'in_progress',
    });
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: item,
    });

    const roundRevision = svc.state.project.revision;
    const worked = applyOk(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '推进' }],
      `work:${item}:${roundRevision}`,
    );

    const result = thread(worked, item);
    expect(THREAD_PENDING_SOURCES).toEqual([
      'criterion',
      'missing_evidence',
      'risk',
      'handoff',
      'blocked',
    ]);
    expect(result.pending.map((entry) => entry.source)).toEqual([
      'criterion',
      'missing_evidence',
      'risk',
      'handoff',
      'blocked',
    ]);
    expect(result.pending.find((entry) => entry.source === 'risk')?.entityId).toBe(risk);
    expect(result.pending.find((entry) => entry.source === 'blocked')?.entityId).toBe(
      prerequisite,
    );
    expect(result.pending.find((entry) => entry.source === 'handoff')?.id).toBe(
      `handoff:${item}:${roundRevision}`,
    );
  });

  it('limit 只截断回合；未决仍基于全部回合，固定 revision 倒序', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '多回合事项', { status: 'in_progress' });

    let state = svc.state;
    const revisions: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const revision = state.project.revision;
      revisions.push(revision);
      state = applyOk(
        state,
        [
          {
            type: 'add_progress_record',
            nodeId: item,
            kind: 'implementation',
            content: `回合 ${index}`,
          },
        ],
        `work:${item}:${revision}`,
        1000 + index * 100,
      );
    }

    const newestFirst = [...revisions].sort((a, b) => b - a);
    const all = thread(state, item);
    expect(all.rounds.map((round) => round.revision)).toEqual(newestFirst);

    const limited = thread(state, item, { limit: 2 });
    expect(limited.rounds.map((round) => round.revision)).toEqual(newestFirst.slice(0, 2));
    expect(limited.pending.filter((entry) => entry.source === 'handoff')).toHaveLength(3);
  });

  it('摘要：上一回合、待处理回流、未决条数与 id 与 thread 同口径，固定排序且只读', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '摘要事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });

    const firstRevision = svc.state.project.revision;
    let state = applyOk(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '第一回合' }],
      `work:${item}:${firstRevision}`,
    );
    const secondRevision = state.project.revision;
    state = applyOk(
      state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '第二回合' }],
      `work:${item}:${secondRevision}`,
      1200,
    );

    const before = JSON.stringify(state);
    const full = thread(state, item);
    const summary = summarizeWorkThread(full);

    expect(summary.previousRound).toMatchObject({
      revision: secondRevision,
      workPlanId: `work:${item}:${secondRevision}`,
      handoffPlanId: `handoff:${item}:${secondRevision}`,
      verdict: 'continue',
      handoff: 'pending',
    });
    expect(summary.previousRound?.message).toContain(`revision ${secondRevision}`);
    // 固定排序：回合 revision 倒序，而不是 planId 字典序。
    expect(summary.pendingHandoffs).toEqual([
      `handoff:${item}:${secondRevision}`,
      `handoff:${item}:${firstRevision}`,
    ]);
    expect(summary.pending.count).toBe(full.pending.length);
    expect(summary.pending.ids).toEqual(full.pending.map((entry) => entry.id));
    expect(summary).toEqual(summarizeWorkThread(full));
    expect(JSON.stringify(state)).toBe(before);

    // 回流已处理的不再列为待处理；上一回合状态同步为 applied。
    state = applyOk(
      state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '回流' }],
      `handoff:${item}:${secondRevision}`,
      1400,
    );
    const applied = summarizeWorkThread(thread(state, item));
    expect(applied.previousRound?.handoff).toBe('applied');
    expect(applied.pendingHandoffs).toEqual([`handoff:${item}:${firstRevision}`]);
  });

  it('审查事实：最新结论、过期、逐条条件发现与稳定历史顺序', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '审查事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;

    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '第一次驳回',
      findings: [{ criterionId, status: 'fail', note: '缺证据' }],
    });
    const firstRevision = svc.state.project.revision;
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '第二次通过',
    });

    const result = thread(svc.state, item);
    expect(result.review.latest).toMatchObject({
      verdict: 'approve',
      reason: '第二次通过',
      expired: false,
      expiredBy: null,
    });
    expect(result.review.expired).toBe(false);
    expect(result.review.findings).toEqual([]);
    expect(result.review.history.map((entry) => entry.verdict)).toEqual(['approve', 'reject']);
    expect(result.review.history.map((entry) => entry.projectRevision)).toEqual([
      svc.state.project.revision,
      firstRevision,
    ]);
    expect(result.review.history[1]!.findings).toEqual([
      { criterionId, description: '必要条件', status: 'fail', note: '缺证据' },
    ]);
    // 同一 revision 连续两次输出完全一致。
    expect(thread(svc.state, item)).toEqual(result);
  });

  it('审查后契约变更标记过期；推进记录不算，条件更新算', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '过期事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '证据不足',
      findings: [{ criterionId, status: 'blocked', note: '' }],
    });

    expect(thread(svc.state, item).review.expired).toBe(false);
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '继续推进',
    });
    expect(thread(svc.state, item).review.expired).toBe(false);

    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId,
      description: '新口径',
    });
    const expired = thread(svc.state, item).review;
    expect(expired.expired).toBe(true);
    expect(expired.latest?.expiredBy).toMatchObject({ type: 'criterion.updated' });
  });

  it('父级移动属于契约变更：祖先 item.moved 让子事项的审查过期', () => {
    const svc = makeService();
    const grand = addNode(svc, svc.rootId, '祖父', { status: 'in_progress' });
    const parent = addNode(svc, svc.rootId, '父级', { status: 'in_progress' });
    const item = addNode(svc, parent, '子事项', { status: 'in_progress' });
    svc.dispatch({ type: 'record_review', itemId: item, verdict: 'reject', reason: '待返工' });
    expect(thread(svc.state, item).review.expired).toBe(false);

    svc.dispatch({ type: 'move_node', nodeId: parent, newParentId: grand });
    const review = thread(svc.state, item).review;
    expect(review.expired).toBe(true);
    expect(review.latest?.expiredBy?.type).toBe('item.moved');
  });

  it('结论归属回合区间：按结论前最近的回合 revision，不随 limit 改变', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '回合审查事项', { status: 'in_progress' });
    const roundRevision = svc.state.project.revision;
    let state = applyOk(
      svc.state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '第一回合' }],
      `work:${item}:${roundRevision}`,
    );
    state = applyOk(
      state,
      [{ type: 'record_review', itemId: item, verdict: 'reject', reason: '回合后驳回' }],
      'review:1',
      1200,
    );
    const reviewRevision = state.project.revision;

    const full = thread(state, item);
    expect(full.review.latest?.roundRevision).toBe(roundRevision);

    // 新回合不改变旧结论的归属；rounds 被 limit 截断也不影响。
    state = applyOk(
      state,
      [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: '第二回合' }],
      `work:${item}:${state.project.revision}`,
      1300,
    );
    const limited = thread(state, item, { limit: 1 });
    expect(limited.review.latest?.roundRevision).toBe(roundRevision);
    expect(limited.review.latest?.projectRevision).toBe(reviewRevision);
  });

  it('mission 的最近回合直接复用 thread 的裁决与回流状态', () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, 'V0.1', { type: 'version' });
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    const roundRevision = svc.state.project.revision;
    const worked = applyOk(
      svc.state,
      [
        { type: 'change_status', nodeId: item, to: 'review' },
        { type: 'complete_node', nodeId: item },
      ],
      `work:${item}:${roundRevision}`,
    );

    const threadRound = thread(worked, item).rounds[0]!;
    const missionRound = buildMissionBoard(worked, version, {
      generatedAt: GENERATED_AT,
    }).rounds[0]!;
    expect(threadRound.verdict).toBe('accept');
    expect(missionRound).toMatchObject({
      itemId: item,
      revision: threadRound.revision,
      workPlanId: threadRound.workPlanId,
      handoffPlanId: threadRound.handoffPlanId,
      verdict: threadRound.verdict,
      handoff: threadRound.handoff,
    });
  });
});
