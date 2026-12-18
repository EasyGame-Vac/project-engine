import { describe, expect, it } from 'vitest';
import {
  CONVERGE_SCHEMA_VERSION,
  CONVERGE_STAGES,
  PROMISE_PROOF_REF_LIMIT,
  buildConverge,
  type ConvergePlan,
  type ConvergeStage,
  type DomainEvent,
  type ProjectService,
} from '../src/index.js';
import { addNode, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function addVersion(svc: ProjectService, name: string, delivery = ''): string {
  const id = addNode(svc, svc.state.project.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function addGoal(
  svc: ProjectService,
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
  svc: ProjectService,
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

function converge(
  svc: ProjectService,
  versionId: string,
  options: { stageLimit?: number } = {},
): ConvergePlan {
  return buildConverge(svc.state, versionId, {
    generatedAt: GENERATED_AT,
    ...(options.stageLimit === undefined ? {} : { stageLimit: options.stageLimit }),
  });
}

function stageOf(plan: ConvergePlan, stage: ConvergeStage) {
  const view = plan.stages.find((entry) => entry.stage === stage);
  if (view === undefined) throw new Error(`缺少阶段：${stage}`);
  return view;
}

function allActions(plan: ConvergePlan) {
  return plan.stages.flatMap((stage) => stage.actions);
}

/** 一个同时有 blocking / warning 来源的版本：未完成事项、未完成目标、审查发现、阻塞问询。 */
function populatedService() {
  const svc = makeService('收敛项目');
  const versionId = addVersion(svc, 'V1.0', '交付登录闭环');
  svc.dispatch({ type: 'change_status', nodeId: versionId, to: 'in_progress' });
  const itemId = addNode(svc, versionId, '实现登录', { status: 'in_progress' });
  addGoal(svc, versionId, '登录目标', [itemId]);
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '登录可用', required: true });
  const criterionId = svc.state.items[itemId]!.criteria.at(-1)!.id;
  const reviewEvents = svc.dispatch({
    type: 'record_review',
    itemId,
    verdict: 'reject',
    reason: '验收不通过',
    findings: [{ criterionId, status: 'fail', kind: 'evidence', note: '缺少报告' }],
  });
  const reviewId = String(reviewEvents[0]!.payload['reviewId']);
  const inquiryEvents = svc.dispatch({
    type: 'record_inquiry',
    scope: 'version',
    scopeId: versionId,
    question: '登录方式确定了吗？',
    options: [{ label: '密码' }, { label: 'SSO' }],
    blocking: true,
  });
  const inquiryId = String(inquiryEvents[0]!.payload['inquiryId']);
  return { svc, versionId, itemId, criterionId, reviewId, inquiryId };
}

/** 一个没有来源条目的版本：预期已定义、目标已完成、事项已证明且独立通过审查。 */
function cleanService() {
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
  svc.dispatch({
    type: 'update_goal',
    goalId,
    patch: { status: 'completed', progress: 1 },
  });
  recordAlignment(svc, versionId, [{ key: 'c1', text: '交付完成', goalIds: [goalId] }]);
  return { svc, versionId, itemId, goalId };
}

describe('converge/v1 协议与来源', () => {
  it('固定阶段顺序，每条动作带来源 code / 引用 / 严重度 / why 与命令或 TODO', () => {
    const { svc, versionId, criterionId, reviewId, inquiryId } = populatedService();
    const plan = converge(svc, versionId);

    expect(plan.schemaVersion).toBe(CONVERGE_SCHEMA_VERSION);
    expect(plan.stages.map((stage) => stage.stage)).toEqual([...CONVERGE_STAGES]);
    expect(plan.empty).toBe(false);
    expect(plan.version).toMatchObject({ id: versionId, name: 'V1.0', status: 'in_progress' });
    expect(plan.counts.total).toBe(allActions(plan).length);
    expect(plan.unknowns).toContainEqual(
      expect.objectContaining({ stage: 'promise', code: 'alignment_missing' }),
    );

    const deliveryCodes = stageOf(plan, 'delivery').actions.map((action) => action.code);
    expect(deliveryCodes).toContain('unfinished_items');
    expect(deliveryCodes).toContain('unfinished_goals');

    const promiseCodes = stageOf(plan, 'promise').actions.map((action) => action.code);
    expect(promiseCodes).toContain('item_unfinished');

    const finding = stageOf(plan, 'finding').actions.find(
      (action) => action.refId === `${reviewId}:${criterionId}`,
    );
    expect(finding).toBeDefined();
    expect(finding!.command).toMatch(/^rdhub finding resolve /);
    expect(finding!.todo).toBeNull();

    const inquiry = stageOf(plan, 'inquiry').actions.find(
      (action) => action.refId === inquiryId,
    );
    expect(inquiry).toBeDefined();
    expect(inquiry!.severity).toBe('blocking');
    expect(inquiry!.command).toContain(`rdhub inquiry answer ${inquiryId}`);

    for (const action of allActions(plan)) {
      expect(action.code.length).toBeGreaterThan(0);
      expect(action.refId.length).toBeGreaterThan(0);
      expect(action.why.length).toBeGreaterThan(0);
      expect(action.command === null || action.todo === null).toBe(true);
      expect(action.command !== null || action.todo !== null).toBe(true);
    }
  });

  it('同一 revision 输出稳定，且只读：不改 state、不产生事件、不改 revision', () => {
    const { svc, versionId } = populatedService();
    const before = JSON.stringify(svc.state);
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const first = converge(svc, versionId);
    const second = converge(svc, versionId);

    expect(second).toEqual(first);
    expect(planSignature(second)).toBe(planSignature(first));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(first.revision).toBe(revision);
  });

  it('没有来源时返回空计划并明确说明，不伪造条目', () => {
    const { svc, versionId } = cleanService();
    const plan = converge(svc, versionId);

    expect(plan.empty).toBe(true);
    expect(plan.counts).toEqual({ blocking: 0, warning: 0, total: 0 });
    expect(plan.unknowns).toEqual([]);
    for (const stage of plan.stages) {
      expect(stage.actions).toEqual([]);
      expect(stage.total).toBe(0);
      expect(stage.truncated).toBe(false);
    }
  });

  it('截断与未知显式标注：阶段上限、引用截断、旧问询范围缺失', () => {
    const { svc, versionId } = populatedService();
    const limited = converge(svc, versionId, { stageLimit: 1 });
    const delivery = stageOf(limited, 'delivery');
    expect(delivery.total).toBeGreaterThan(1);
    expect(delivery.kept).toBe(1);
    expect(delivery.truncated).toBe(true);
    expect(limited.truncated).toBe(true);
    expect(() => converge(svc, versionId, { stageLimit: 0 })).toThrowError();

    // 11 个未完成事项合并到同一 gap：来源只保留前 10 个引用，并标记截断。
    const many = makeService('多事项项目');
    const manyVersion = addVersion(many, 'V2.0', '交付多事项');
    const itemIds: string[] = [];
    for (let index = 0; index < PROMISE_PROOF_REF_LIMIT + 1; index += 1) {
      itemIds.push(addNode(many, manyVersion, `事项 ${index}`, { status: 'in_progress' }));
    }
    const goalId = addGoal(many, manyVersion, '多事项目标', itemIds);
    recordAlignment(many, manyVersion, [{ key: 'c1', text: '多事项子句', goalIds: [goalId] }]);
    const manyPlan = converge(many, manyVersion);
    const unfinished = stageOf(manyPlan, 'promise').actions.find(
      (action) => action.code === 'item_unfinished',
    );
    expect(unfinished).toBeDefined();
    expect(unfinished!.refs).toHaveLength(PROMISE_PROOF_REF_LIMIT);
    expect(unfinished!.refsTruncated).toBe(true);
    expect(manyPlan.truncated).toBe(true);
    expect(manyPlan.unknowns).toContainEqual(
      expect.objectContaining({
        stage: 'promise',
        code: 'item_progress_unknown',
        refs: expect.arrayContaining(itemIds.slice(0, 2)),
      }),
    );

    // 旧事件引用不存在的事项：范围名显式未知，不输出空串。
    const legacy: DomainEvent = {
      eventId: 'legacy-inquiry-event',
      projectId: svc.state.project.id,
      nodeId: null,
      actorId: 'legacy',
      actorType: 'user',
      type: 'inquiry.recorded',
      projectRevision: svc.state.project.revision,
      occurredAt: GENERATED_AT,
      payload: {
        inquiryId: 'legacy-inquiry',
        scope: 'item',
        scopeId: 'missing-item',
        question: '旧问询',
      },
      correlationId: null,
      reason: null,
    };
    const legacyState = { ...svc.state, events: [...svc.state.events, legacy] };
    const legacyPlan = buildConverge(legacyState, versionId, { generatedAt: GENERATED_AT });
    const legacyAction = stageOf(legacyPlan, 'inquiry').actions.find(
      (action) => action.refId === 'legacy-inquiry',
    );
    expect(legacyAction).toBeDefined();
    expect(legacyAction!.why).toContain('未知范围实体（missing-item）');
    expect(legacyPlan.unknowns).toContainEqual(
      expect.objectContaining({
        stage: 'inquiry',
        code: 'scope_stale',
        refs: ['missing-item'],
      }),
    );
  });
});

/** 排序签名：阶段顺序 + 每阶段动作的 code / 引用 / 严重度。 */
function planSignature(plan: ConvergePlan): string {
  return plan.stages
    .map(
      (stage) =>
        `${stage.stage}:${stage.actions
          .map((action) => `${action.severity}/${action.code}/${action.refId}`)
          .join('|')}`,
    )
    .join('||');
}
