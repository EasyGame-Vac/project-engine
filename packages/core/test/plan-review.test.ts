import { describe, expect, it } from 'vitest';
import {
  PLAN_REVIEW_BOUNDARY_STATEMENT,
  PLAN_REVIEW_SCHEMA_VERSION,
  PLAN_REVIEW_STAGES,
  PLAN_REVIEW_STAGE_LIMIT_MAX,
  PLAN_REVIEW_STAGE_PROJECTIONS,
  buildPlanReview,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  execute,
  findProposal,
  projectSources,
  simulatePlan,
  type PlanReview,
  type PlanReviewStage,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

let batchSeq = 0;

/** 每批命令使用独立的 id 空间与继续向前的时钟，避免与既有事件冲突 / 时间倒流。 */
function contextAfter(state: ProjectState, plan?: { id: string; reason: string }) {
  batchSeq += 1;
  const last = state.events.at(-1)?.occurredAt;
  const start =
    last === undefined ? FIXED_START : new Date(Date.parse(last) + 60_000).toISOString();
  return createSystemContext({
    ids: createSequentialIds(batchSeq * 10_000),
    clock: createSteppingClock(start),
    actor: plan === undefined ? { id: 'tester', type: 'user' } : { id: 'plan-apply', type: 'agent' },
    ...(plan === undefined ? {} : { plan }),
  });
}

function addVersion(svc: ReturnType<typeof makeService>, name: string, delivery = ''): string {
  const id = addNode(svc, svc.state.project.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function addGoal(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  name: string,
  itemIds: string[] = [],
): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
    itemIds,
  })[0]!.nodeId!;
}

function recordAlignment(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  clauses: Array<{ key: string; text: string; goalIds: string[] }>,
): void {
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses,
    reason: '记录映射',
  });
}

function stageOf(review: PlanReview, stage: PlanReviewStage) {
  const view = review.stages.find((entry) => entry.stage === stage);
  if (view === undefined) throw new Error(`缺少阶段：${stage}`);
  return view;
}

function allActions(review: PlanReview) {
  return review.stages.flatMap((stage) => stage.actions);
}

/**
 * 演示版本：
 * - 一条 2500 字的来源原文 → 2 块，且没有任何论证引用；
 * - 一条对齐子句没有目标 → promise-proof 的 clause_unmapped；
 * - 一条已应用提案记录了失败检查 → outcome-ledger 里同一引用连续未关闭。
 */
function demoState(): { state: ProjectState; versionId: string; itemId: string; criterionId: string } {
  const svc = makeService('计划体检项目');
  const versionId = addVersion(svc, 'V1.0', '交付登录闭环');
  svc.dispatch({ type: 'change_status', nodeId: versionId, to: 'in_progress' });
  svc.dispatch({ type: 'record_source', title: '登录 PRD', text: '甲'.repeat(2500) });

  const itemId = addNode(svc, versionId, '实现登录', { status: 'in_progress' });
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '登录可用', required: true });
  const criterionId = svc.state.items[itemId]!.criteria.at(-1)!.id;
  recordAlignment(svc, versionId, [{ key: 'c1', text: '登录必须可用', goalIds: [] }]);

  // 两条已应用提案：同一失败检查记录两次，让台账出现连续未关闭的回执。
  let state = svc.state;
  for (const [index, proposalId] of ['proposal-check-1', 'proposal-check-2'].entries()) {
    state = execute(
      state,
      {
        type: 'record_proposal',
        proposalId,
        planId: `plan-check-${index + 1}`,
        baselineRevision: state.project.revision,
        reason: '记录失败检查',
        commands: [
          { type: 'record_check', nodeId: itemId, criterionId, command: 'pnpm test', exitCode: 1 },
        ],
        check: { blocking: 0, warning: 0, findings: [] },
        diff: { added: 0, updated: 0, removed: 0 },
      },
      contextAfter(state),
    ).state;
    state = execute(
      state,
      { type: 'resolve_proposal', proposalId, decision: 'approve' },
      contextAfter(state),
    ).state;
    const proposal = findProposal(state, proposalId);
    if (proposal === null) throw new Error('提案不存在');
    const simulation = simulatePlan(
      state,
      proposal.commands,
      contextAfter(state, { id: proposal.planId, reason: proposal.reason }),
    );
    if (!simulation.ok) throw new Error(`应用失败：${simulation.failure!.message}`);
    state = simulation.state;
  }
  return { state, versionId, itemId, criterionId };
}

/** 一个没有计划体检信号的版本：来源已映射、承诺已证明、体验无缺口、交付无条目。 */
function cleanState(): { state: ProjectState; versionId: string } {
  const svc = makeService('干净项目');
  const versionId = addVersion(svc, 'V1.0', '交付完成');
  svc.dispatch({ type: 'change_status', nodeId: versionId, to: 'in_progress' });
  svc.dispatch({
    type: 'set_version_expectation',
    versionId,
    expectation: '全部事项通过验收',
    reason: '定义版本预期',
  });
  const itemId = addNode(svc, versionId, '已完成事项', { status: 'in_progress' });
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '测试通过', required: true });
  const criterionId = svc.state.items[itemId]!.criteria.at(-1)!.id;
  svc.dispatch({
    type: 'submit_evidence',
    nodeId: itemId,
    uri: `file:///${criterionId}`,
    criterionIds: [criterionId],
  });
  svc.dispatch({ type: 'set_criterion_status', nodeId: itemId, criterionId, status: 'met' });
  svc.dispatch({
    type: 'record_check',
    nodeId: itemId,
    criterionId,
    command: 'true',
    exitCode: 0,
  });
  svc.withActor({ id: 'reviewer', type: 'user' });
  svc.dispatch({ type: 'record_review', itemId, verdict: 'approve', reason: '独立审查通过' });
  svc.withActor({ id: 'tester', type: 'user' });
  submitForReview(svc, itemId);
  svc.dispatch({ type: 'complete_node', nodeId: itemId });
  const goalId = addGoal(svc, versionId, '完成目标', [itemId]);
  svc.dispatch({ type: 'update_goal', goalId, patch: { status: 'completed', progress: 1 } });
  recordAlignment(svc, versionId, [{ key: 'c1', text: '交付完成', goalIds: [goalId] }]);

  svc.dispatch({ type: 'record_source', title: '需求原文', text: '一段已经映射的需求原文' });
  const source = projectSources(svc.state)[0]!;
  svc.dispatch({
    type: 'record_requirement',
    versionId,
    kind: 'problem',
    text: '需要交付登录闭环',
    refs: [source.chunks[0]!.ref],
  });
  return { state: svc.state, versionId };
}

describe('plan-review/v1', () => {
  it('协议固定：阶段顺序、来源投影与边界声明', () => {
    expect(PLAN_REVIEW_SCHEMA_VERSION).toBe('plan-review/v1');
    expect(PLAN_REVIEW_STAGES).toEqual(['source', 'promise', 'outcome', 'experience', 'delivery']);
    expect(PLAN_REVIEW_STAGE_PROJECTIONS).toEqual({
      source: 'source-coverage/v1',
      promise: 'promise-proof/v1',
      outcome: 'outcome-ledger/v1',
      experience: 'experience-cover/v1',
      delivery: 'delivery/v1',
    });
    expect(PLAN_REVIEW_BOUNDARY_STATEMENT).toContain('不是门禁');
    expect(PLAN_REVIEW_BOUNDARY_STATEMENT).toContain('ready / complete / work close / ship');
  });

  it('演示：2 块未映射来源 + 1 条无人服务的承诺子句 + 1 条连续未关闭回执 → 三类信号带引用与下一步', () => {
    const { state, versionId, itemId, criterionId } = demoState();
    const review = buildPlanReview(state, versionId, { generatedAt: GENERATED_AT });

    expect(review.schemaVersion).toBe(PLAN_REVIEW_SCHEMA_VERSION);
    expect(review.stages.map((stage) => stage.stage)).toEqual([...PLAN_REVIEW_STAGES]);
    expect(review.empty).toBe(false);
    expect(review.boundary).toBe(PLAN_REVIEW_BOUNDARY_STATEMENT);
    expect(review.version).toMatchObject({ id: versionId, name: 'V1.0' });

    const source = stageOf(review, 'source').actions.find(
      (action) => action.code === 'unmapped_chunk',
    );
    expect(source).toBeDefined();
    expect(source!.refs).toHaveLength(2);
    expect(source!.next.length).toBeGreaterThan(0);

    const promise = stageOf(review, 'promise').actions.find(
      (action) => action.code === 'clause_unmapped',
    );
    expect(promise).toBeDefined();
    expect(promise!.refId).toBe('c1');

    const outcome = stageOf(review, 'outcome').actions.find(
      (action) => action.refId === `check:${itemId}:${criterionId}`,
    );
    expect(outcome).toBeDefined();
    expect(outcome!.code).toBe('outcome_repeated');
    expect(outcome!.refs).toContain(`check:${itemId}:${criterionId}`);

    for (const action of allActions(review)) {
      expect(action.stage).toBeDefined();
      expect(action.code.length).toBeGreaterThan(0);
      expect(action.refId.length).toBeGreaterThan(0);
      expect(action.why.length).toBeGreaterThan(0);
      expect(action.next.length).toBeGreaterThan(0);
      expect(action.command === null || action.todo === null).toBe(true);
      expect(action.command !== null || action.todo !== null).toBe(true);
    }
  });

  it('只读且确定：不改 state、不产生事件、不改 revision，同一输入输出一致', () => {
    const { state, versionId } = demoState();
    const before = JSON.stringify(state);
    const revision = state.project.revision;
    const first = buildPlanReview(state, versionId, { generatedAt: GENERATED_AT });
    const second = buildPlanReview(state, versionId, { generatedAt: GENERATED_AT });
    expect(second).toEqual(first);
    expect(JSON.stringify(state)).toBe(before);
    expect(state.project.revision).toBe(revision);
  });

  it('每阶段独立上限：total / kept / truncated 显式，counts 按全量', () => {
    const { state, versionId } = demoState();
    const full = buildPlanReview(state, versionId, { generatedAt: GENERATED_AT });
    const limited = buildPlanReview(state, versionId, { generatedAt: GENERATED_AT, limit: 1 });

    for (let index = 0; index < full.stages.length; index += 1) {
      const fullStage = full.stages[index]!;
      const limitedStage = limited.stages[index]!;
      expect(limitedStage.total).toBe(fullStage.total);
      expect(limitedStage.kept).toBe(Math.min(1, fullStage.total));
      expect(limitedStage.truncated).toBe(fullStage.total > 1);
    }
    expect(limited.counts).toEqual(full.counts);
    expect(limited.keptCounts.total).toBeLessThanOrEqual(PLAN_REVIEW_STAGES.length);

    expect(() =>
      buildPlanReview(state, versionId, { generatedAt: GENERATED_AT, limit: 0 }),
    ).toThrowError();
    expect(() =>
      buildPlanReview(state, versionId, {
        generatedAt: GENERATED_AT,
        limit: PLAN_REVIEW_STAGE_LIMIT_MAX + 1,
      }),
    ).toThrowError();
    expect(() =>
      buildPlanReview(state, versionId, { generatedAt: GENERATED_AT, limit: 1.5 }),
    ).toThrowError();
  });

  it('未知版本明确报错；空版本与无信号有固定空态', () => {
    const { state, versionId } = cleanState();
    const error = catchDomainError(() =>
      buildPlanReview(state, 'missing-version', { generatedAt: GENERATED_AT }),
    );
    expect(error.code).toBe('NODE_NOT_FOUND');

    const review = buildPlanReview(state, versionId, { generatedAt: GENERATED_AT });
    expect(review.empty).toBe(true);
    expect(review.counts).toEqual({ blocking: 0, warning: 0, info: 0, total: 0 });
    expect(review.unknowns).toEqual([]);
    expect(review.stages).toHaveLength(PLAN_REVIEW_STAGES.length);
    for (const stage of review.stages) {
      expect(stage.actions).toEqual([]);
      expect(stage.total).toBe(0);
      expect(stage.truncated).toBe(false);
    }
  });

  it('未知显式进入 unknowns，不按 0 / 通过处理', () => {
    const svc = makeService('未知项目');
    const versionId = addVersion(svc, 'V1.0', '交付未知');
    const review = buildPlanReview(svc.state, versionId, { generatedAt: GENERATED_AT });
    const promiseUnknowns = review.unknowns.filter((unknown) => unknown.stage === 'promise');
    expect(promiseUnknowns.length).toBeGreaterThan(0);
    for (const unknown of promiseUnknowns) {
      expect(unknown.count).toBeGreaterThan(0);
      expect(unknown.message.length).toBeGreaterThan(0);
    }
  });

  it('generatedAt 必须注入：不读时钟', () => {
    const { state, versionId } = demoState();
    expect(() => buildPlanReview(state, versionId, { generatedAt: '   ' })).toThrowError();
  });
});
