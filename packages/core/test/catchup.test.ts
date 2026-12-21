import { describe, expect, it } from 'vitest';
import {
  CATCHUP_SCHEMA_VERSION,
  ProjectService,
  buildCatchup,
  createSequentialIds,
  createSteppingClock,
  projectFindings,
  type BuildCatchupOptions,
  type Catchup,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

type Service = ReturnType<typeof makeService>;

function catchup(state: ProjectState, options: Partial<BuildCatchupOptions> = {}): Catchup {
  return buildCatchup(state, { sinceRevision: 0, ...options });
}

function addVersion(svc: Service, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

/** 把一个无子事项推进到 review，便于完成 / 审查。 */
function toReview(svc: Service, itemId: string): void {
  const item = svc.state.items[itemId]!;
  if (item.status === 'draft' || item.status === 'not_started') {
    svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'in_progress' });
  }
  svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'review' });
}

describe('增量包 catchup/v1', () => {
  it('空窗口显式：eventCount 0、各节 entries 空、next 空，不伪造「一切正常」', () => {
    const svc = makeService();
    const revision = svc.state.project.revision;
    const result = catchup(svc.state, { sinceRevision: revision });

    expect(result.schemaVersion).toBe(CATCHUP_SCHEMA_VERSION);
    expect(result.generatedAt).toBe(svc.state.project.updatedAt);
    expect(result.revision).toBe(revision);
    expect(result.window).toEqual({
      sinceRevision: revision,
      currentRevision: revision,
      eventCount: 0,
    });
    expect(result.sections.work.entries).toEqual([]);
    expect(result.sections.judgment.entries).toEqual([]);
    expect(result.next).toEqual([]);
    expect(result.unknown).toEqual({ unclassifiedEvents: 0, unclassifiedTypes: [] });
  });

  it('同一 revision、同一 sinceRevision 输出完全稳定（generatedAt 由调用方注入）', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.8 });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.2 });

    const options = { sinceRevision: 0, generatedAt: FIXED_START };
    const first = buildCatchup(svc.state, options);
    const second = buildCatchup(svc.state, options);
    expect(second).toEqual(first);
    expect(first.generatedAt).toBe(FIXED_START);
  });

  it('sinceRevision 必须是 0..currentRevision 的整数，越界与 brief --since 同口径', () => {
    const svc = makeService();
    const revision = svc.state.project.revision;
    for (const bad of [-1, revision + 1, 1.5, Number.NaN]) {
      const error = catchDomainError(() =>
        buildCatchup(svc.state, { sinceRevision: bad }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.message).toBe(
        `sinceRevision 必须是 0~${revision} 之间的整数：${bad}`,
      );
    }
  });

  it('完成与重开分别保留：重开为 warning 并带 nextStep；重复完成按合并键保留首末 revision', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '登录', { status: 'in_progress' });

    toReview(svc, item);
    const completed = svc.dispatch({ type: 'complete_node', nodeId: item });
    const firstComplete = completed.find((event) => event.type === 'item.completed')!;
    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '返工' });
    toReview(svc, item);
    const completedAgain = svc.dispatch({ type: 'complete_node', nodeId: item });
    const secondComplete = completedAgain.find((event) => event.type === 'item.completed')!;

    const result = catchup(svc.state);
    const work = result.sections.work.entries;
    const done = work.filter((entry) => entry.code === 'item_completed');
    const reopened = work.filter((entry) => entry.code === 'item_reopened');

    expect(done).toHaveLength(1);
    expect(reopened).toHaveLength(1);
    expect(done[0]!.entityId).toBe(item);
    expect(done[0]!.eventIds).toHaveLength(2);
    expect(done[0]!.firstRevision).toBe(firstComplete.projectRevision);
    expect(done[0]!.lastRevision).toBe(secondComplete.projectRevision);
    expect(done[0]!.firstRevision).toBeLessThan(done[0]!.lastRevision);
    expect(reopened[0]!.entityId).toBe(item);
    expect(reopened[0]!.severity).toBe('warning');
    expect(reopened[0]!.nextStep.trim().length).toBeGreaterThan(0);
  });

  it('进度回退单独成条：to < from 为 warning，其余进度变化留给 unknown', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const since = svc.state.project.revision;
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.2 });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.8 });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0.3 });

    const result = catchup(svc.state, { sinceRevision: since });
    const regressed = result.sections.work.entries.filter(
      (entry) => entry.code === 'progress_regressed',
    );
    expect(regressed).toHaveLength(1);
    expect(regressed[0]!.severity).toBe('warning');
    expect(regressed[0]!.message).toContain('0.8 → 0.3');
    expect(regressed[0]!.eventIds).toHaveLength(1);
    // 0.2 → 0.8 不是回退：不猜测语义，只计入 unknown。
    expect(result.unknown.unclassifiedTypes).toContain('item.progress_changed');
    expect(result.unknown.unclassifiedEvents).toBe(2);
  });

  it('提案状态复用既有投影：pending → approved → rejected / applied 都由事件事实决定', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'record_proposal',
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: svc.state.project.revision,
      reason: '暂停事项',
      commands: [{ type: 'change_status', nodeId: item, to: 'paused' }],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 1, removed: 0 },
    });

    const pending = catchup(svc.state).sections.judgment.entries.find(
      (entry) => entry.code === 'proposal_pending',
    );
    expect(pending?.entityId).toBe('proposal-1');

    svc.dispatch({ type: 'resolve_proposal', proposalId: 'proposal-1', decision: 'approve' });
    const approved = catchup(svc.state).sections.judgment.entries.find(
      (entry) => entry.code === 'proposal_approved',
    );
    expect(approved?.entityId).toBe('proposal-1');
    expect(approved?.nextStep).toContain('rdhub plan apply proposal-1');

    // 模拟 plan apply：同一 planId 的命令事件即应用事实。
    const applied = new ProjectService(svc.state, {
      context: {
        ids: createSequentialIds(9000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'plan-apply', type: 'agent' },
        plan: { id: 'plan-1', reason: '暂停事项' },
      },
    });
    applied.dispatch({ type: 'change_status', nodeId: item, to: 'paused' });
    const appliedEntry = catchup(applied.state).sections.judgment.entries.find(
      (entry) => entry.code === 'proposal_applied',
    );
    expect(appliedEntry?.entityId).toBe('proposal-1');
    expect(appliedEntry?.lastRevision).toBe(applied.state.project.revision);

    const rejectedSvc = makeService();
    rejectedSvc.dispatch({
      type: 'record_proposal',
      proposalId: 'proposal-2',
      planId: 'plan-2',
      baselineRevision: rejectedSvc.state.project.revision,
      reason: '重新规划',
      commands: [{ type: 'set_project_direction', expectation: '方向' }],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 1, updated: 0, removed: 0 },
    });
    rejectedSvc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal-2',
      decision: 'reject',
      reason: '不采纳',
    });
    const rejected = catchup(rejectedSvc.state).sections.judgment.entries.find(
      (entry) => entry.code === 'proposal_rejected',
    );
    expect(rejected?.entityId).toBe('proposal-2');
    expect(rejected?.severity).toBe('warning');
  });

  it('问询、审查与发现：打开 / 回答、驳回 / 通过、处置都进入判断分节', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '通过', required: true });
    const criterionId = svc.state.items[item]!.criteria[0]!.id;
    toReview(svc, item);

    const inquiryEvents = svc.dispatch({
      type: 'record_inquiry',
      question: '是否继续？',
      scope: 'item',
      scopeId: item,
      options: [{ label: '继续' }],
      blocking: true,
    });
    const inquiryId = inquiryEvents.find((event) => event.type === 'inquiry.recorded')!
      .payload['inquiryId'] as string;
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId,
      optionIndex: 0,
      reason: '确认继续',
    });

    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '证据不足',
      findings: [{ criterionId, status: 'fail', note: '没有测试报告' }],
    });
    const findingId = projectFindings(svc.state)[0]!.findingId;
    svc.dispatch({
      type: 'resolve_finding',
      findingId,
      resolution: 'fixed',
      reason: '已补测试',
    });

    const judgment = catchup(svc.state).sections.judgment.entries;
    expect(judgment.find((entry) => entry.code === 'inquiry_opened')?.entityId).toBe(inquiryId);
    expect(judgment.find((entry) => entry.code === 'inquiry_answered')?.entityId).toBe(
      inquiryId,
    );
    expect(judgment.find((entry) => entry.code === 'review_rejected')?.entityId).toBe(item);
    expect(judgment.find((entry) => entry.code === 'finding_resolved')?.entityId).toBe(
      findingId,
    );

    const approveSvc = makeService();
    const approveItem = addNode(approveSvc, approveSvc.state.project.rootId, '事项', {
      status: 'in_progress',
    });
    toReview(approveSvc, approveItem);
    approveSvc.dispatch({
      type: 'record_review',
      itemId: approveItem,
      verdict: 'approve',
      reason: '满足',
    });
    expect(
      catchup(approveSvc.state).sections.judgment.entries.find(
        (entry) => entry.code === 'review_approved',
      )?.entityId,
    ).toBe(approveItem);
  });

  it('未归类事件只计数并列出类型，固定字典序，不推断语义', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const since = svc.state.project.revision;
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'paused' });
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'in_progress' });

    const result = catchup(svc.state, { sinceRevision: since });
    expect(result.window.eventCount).toBe(2);
    expect(result.unknown.unclassifiedEvents).toBe(2);
    expect(result.unknown.unclassifiedTypes).toEqual(['item.status_changed']);
    expect(result.sections.work.entries).toEqual([]);
    expect(result.sections.judgment.entries).toEqual([]);
  });

  it('版本过滤只保留该版本范围与项目级条目；limit 按节截断并保留 total', () => {
    const svc = makeService();
    const versionA = addVersion(svc, 'V-A');
    const versionB = addVersion(svc, 'V-B');
    const itemA = addNode(svc, versionA, 'A 事项', { status: 'in_progress' });
    const itemB = addNode(svc, versionB, 'B 事项', { status: 'in_progress' });
    for (const item of [itemA, itemB]) {
      toReview(svc, item);
      svc.dispatch({ type: 'complete_node', nodeId: item });
    }

    const all = catchup(svc.state);
    expect(
      all.sections.work.entries.filter((entry) => entry.code === 'item_completed'),
    ).toHaveLength(2);

    const filtered = catchup(svc.state, { versionId: 'V-A' });
    expect(filtered.versionId).toBe(versionA);
    const completed = filtered.sections.work.entries.filter(
      (entry) => entry.code === 'item_completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]!.entityId).toBe(itemA);

    const limited = catchup(svc.state, { limit: 1 });
    expect(limited.sections.work.entries).toHaveLength(1);
    expect(limited.sections.work.total).toBeGreaterThan(1);
    expect(limited.sections.work.truncated).toBe(true);
  });

  it('next 按 severity → 分节 → code → lastRevision 倒序取前 3，每条带关闭提示', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    toReview(svc, item);
    svc.dispatch({ type: 'complete_node', nodeId: item });
    svc.dispatch({ type: 'reopen_node', nodeId: item, reason: '返工' });

    const result = catchup(svc.state);
    expect(result.next.length).toBeGreaterThan(0);
    expect(result.next.length).toBeLessThanOrEqual(3);
    expect(result.next[0]!.severity).toBe('warning');
    for (const entry of result.next) {
      expect(entry.nextStep.trim().length).toBeGreaterThan(0);
    }
  });
});
