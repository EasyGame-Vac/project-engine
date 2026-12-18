import { describe, expect, it } from 'vitest';
import {
  CONVERGE_DRAFT_COMMAND_TYPES,
  CONVERGE_DRAFT_FORBIDDEN_COMMAND_TYPES,
  CONVERGE_DRAFT_SCHEMA_VERSION,
  CONVERGE_REF_LIMIT,
  CONVERGE_SCHEMA_VERSION,
  CONVERGE_STAGES,
  CONVERGE_STAGE_LIMIT_MAX,
  PROMISE_PROOF_LIMIT_MAX,
  PROMISE_PROOF_REF_LIMIT,
  PROPOSAL_COMMAND_LIMIT,
  ProjectCalculator,
  buildConverge,
  buildConvergeDraft,
  buildDeliveryReview,
  buildInquiries,
  buildPromiseProof,
  checkConvergeDraft,
  compileConvergeDraft,
  convergeDraftStageCounts,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  descendantItemIds,
  isOpenFindingActionable,
  mergeConvergeActions,
  projectFindings,
  projectProposals,
  type Command,
  type ConvergeAction,
  type ConvergeDraft,
  type ConvergePlan,
  type ConvergeStage,
  type DomainEvent,
  type ProjectService,
} from '../src/index.js';
import { FIXED_START, addNode, makeService, submitForReview } from './helpers.js';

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
    expect(() => converge(svc, versionId, { stageLimit: CONVERGE_STAGE_LIMIT_MAX + 1 })).toThrowError();
    expect(() => converge(svc, versionId, { stageLimit: 1.5 })).toThrowError();
    expect(converge(svc, versionId, { stageLimit: CONVERGE_STAGE_LIMIT_MAX }).truncated).toBe(false);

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

// ---------------------------------------------------------------------------
// converge-draft/v1
// ---------------------------------------------------------------------------

/** 确定性命令上下文：同一输入重复编译得到同一提案。 */
function draftContext() {
  return createSystemContext({
    ids: createSequentialIds(9000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'converge-propose', type: 'agent' },
  });
}

function draftFor(svc: ProjectService, versionId: string): ConvergeDraft {
  return buildConvergeDraft(svc.state, versionId, { generatedAt: GENERATED_AT });
}

/** 深拷贝草案；只用 JSON 数据，避免依赖运行环境的 structuredClone。 */
function cloneDraft(draft: ConvergeDraft): ConvergeDraft {
  return JSON.parse(JSON.stringify(draft)) as ConvergeDraft;
}

/** 深拷贝草案并给指定阶段的第一条空命令条目填入命令。 */
function fillCommand(
  draft: ConvergeDraft,
  stage: ConvergeStage,
  command: Command,
): ConvergeDraft {
  const copy = cloneDraft(draft);
  const entry = copy.entries.find(
    (candidate) => candidate.stage === stage && candidate.command === null,
  );
  if (entry === undefined) throw new Error(`缺少阶段条目：${stage}`);
  entry.command = command;
  entry.todo = null;
  return copy;
}

describe('converge-draft/v1 草案', () => {
  it('每条 entry 固定七个字段，带 baseRevision 与版本引用；同一 revision 输出稳定', () => {
    const { svc, versionId } = populatedService();
    const before = JSON.stringify(svc.state);
    const revision = svc.state.project.revision;
    const plan = converge(svc, versionId);
    const draft = draftFor(svc, versionId);

    expect(draft.schemaVersion).toBe(CONVERGE_DRAFT_SCHEMA_VERSION);
    expect(draft.baseRevision).toBe(revision);
    expect(draft.version).toBe(versionId);
    expect(draft.projectId).toBe(svc.state.project.id);
    expect(draft.entries).toHaveLength(allActions(plan).length);
    // 来源一致：草案按阶段计数与计划各阶段实际保留的动作数一一对应。
    const stageCounts = convergeDraftStageCounts(draft.entries);
    for (const stage of CONVERGE_STAGES) {
      const count = stageCounts.find((entry) => entry.stage === stage);
      expect(count?.total).toBe(stageOf(plan, stage).kept);
      expect(count?.withCommand).toBe(0);
      expect(count?.todo).toBe(stageOf(plan, stage).kept);
    }

    for (const entry of draft.entries) {
      expect(Object.keys(entry).sort()).toEqual(
        ['stage', 'code', 'refId', 'severity', 'command', 'todo', 'refs'].sort(),
      );
      expect(CONVERGE_STAGES).toContain(entry.stage);
      expect(['blocking', 'warning']).toContain(entry.severity);
      expect(entry.code.length).toBeGreaterThan(0);
      expect(entry.refId.length).toBeGreaterThan(0);
      expect(Array.isArray(entry.refs)).toBe(true);
      // 当前 converge/v1 只给 CLI 模板字符串：一律不进入 command，只保留 todo。
      expect(entry.command).toBeNull();
      expect(entry.todo).not.toBeNull();
      expect(CONVERGE_DRAFT_COMMAND_TYPES).not.toContain('complete_node');
    }

    expect(draftFor(svc, versionId)).toEqual(draft);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.project.revision).toBe(revision);
  });

  it('baseRevision 过期报 stale_draft 阻断；结构错误收口为 invalid_draft', () => {
    const { svc, versionId } = populatedService();
    const draft = draftFor(svc, versionId);
    addNode(svc, versionId, '推进 revision 的新事项');
    expect(svc.state.project.revision).toBeGreaterThan(draft.baseRevision);

    const stale = checkConvergeDraft(svc.state, draft);
    expect(stale.ok).toBe(false);
    expect(stale.findings).toContainEqual(
      expect.objectContaining({ code: 'stale_draft', severity: 'blocking' }),
    );
    const blocked = compileConvergeDraft(svc.state, draft, draftContext(), {
      proposalId: 'proposal:stale',
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('blocked');

    const invalid = checkConvergeDraft(svc.state, {
      ...draft,
      schemaVersion: 'converge-draft/v2',
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.findings).toContainEqual(
      expect.objectContaining({ code: 'invalid_draft', severity: 'blocking' }),
    );
  });

  it('命令白名单：complete_node / 状态流转 / 交付裁决 / 提案裁决都被阻断，占位符也不放行', () => {
    const { svc, versionId, itemId } = populatedService();
    const base = draftFor(svc, versionId);

    const forbidden: Command[] = [
      { type: 'complete_node', nodeId: itemId },
      { type: 'change_status', nodeId: itemId, to: 'completed' },
      { type: 'record_delivery', versionId, decision: 'ship', reason: '放行' },
      { type: 'resolve_proposal', proposalId: 'proposal:x', decision: 'approve' },
      { type: 'delete_node', nodeId: itemId },
    ];
    for (const command of forbidden) {
      const draft = fillCommand(base, 'finding', command);
      const check = checkConvergeDraft(svc.state, draft);
      expect(check.ok).toBe(false);
      expect(check.findings).toContainEqual(
        expect.objectContaining({ code: 'command_not_allowed', severity: 'blocking' }),
      );
      expect(compileConvergeDraft(svc.state, draft, draftContext()).ok).toBe(false);
    }

    const placeholder = fillCommand(base, 'finding', {
      type: 'resolve_finding',
      findingId: '<findingId>',
      resolution: 'fixed',
      reason: '已修复',
    });
    const check = checkConvergeDraft(svc.state, placeholder);
    expect(check.ok).toBe(false);
    expect(check.findings).toContainEqual(
      expect.objectContaining({ code: 'placeholder_command', severity: 'blocking' }),
    );
  });

  it('编译成功：只构造一条 record_proposal，reason 固定，绝不批准或应用', () => {
    const { svc, versionId, itemId, criterionId, reviewId, inquiryId } = populatedService();
    const findingId = `${reviewId}:${criterionId}`;
    const base = draftFor(svc, versionId);
    const draft = fillCommand(
      fillCommand(base, 'finding', {
        type: 'resolve_finding',
        findingId,
        resolution: 'fixed',
        reason: '已修复并复核',
      }),
      'inquiry',
      { type: 'answer_inquiry', inquiryId, optionIndex: 0, reason: '选择密码登录' },
    );

    const before = JSON.stringify(svc.state);
    const revision = svc.state.project.revision;
    const built = compileConvergeDraft(svc.state, draft, draftContext(), {
      proposalId: 'proposal:converge-test',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toHaveLength(2);
    expect(built.command.commands.map((command) => command.type)).toEqual([
      'resolve_finding',
      'answer_inquiry',
    ]);
    expect(built.included).toBe(2);
    expect(built.skipped.length).toBe(draft.entries.length - 2);
    expect(built.commands).not.toContainEqual(expect.objectContaining({ type: 'resolve_proposal' }));
    expect(built.reason.length).toBeLessThanOrEqual(500);
    expect(built.reason).toContain('草案不是裁决');
    expect(built.reason).toContain('V1.0');
    expect(built.reason).toContain('纳入 2');
    expect(built.reason).toContain('跳过');
    for (const stage of CONVERGE_STAGES) {
      expect(built.reason).toContain(`${stage} `);
    }
    expect(built.stageCounts.reduce((sum, stage) => sum + stage.total, 0)).toBe(
      draft.entries.length,
    );

    // 纯函数：编译只预演，不改 state、不改 revision。
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.project.revision).toBe(revision);

    // 落库只写一条提案事件：未批准、未应用，也不执行内嵌命令。
    const itemBefore = JSON.parse(JSON.stringify(svc.state.items[itemId]));
    const eventCount = svc.state.events.length;
    svc.dispatch(built.command);
    expect(svc.state.project.revision).toBe(revision + 1);
    expect(svc.state.events).toHaveLength(eventCount + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
    const proposal = projectProposals(svc.state).find(
      (entry) => entry.proposalId === built.proposalId,
    );
    expect(proposal).toMatchObject({ status: 'proposed', resolution: null, appliedRevision: null });
    expect(svc.state.events.slice(eventCount).map((event) => event.type)).toEqual([
      'plan.proposed',
    ]);
    expect(svc.state.items[itemId]).toEqual(itemBefore);
  });

  it('预演失败条目降级为 TODO 并保留原因；没有可执行命令时不写提案', () => {
    const { svc, versionId, inquiryId } = populatedService();
    const base = draftFor(svc, versionId);
    const withValid = fillCommand(base, 'inquiry', {
      type: 'answer_inquiry',
      inquiryId,
      optionIndex: 0,
      reason: '选择密码登录',
    });
    const mixed = fillCommand(withValid, 'finding', {
      type: 'resolve_finding',
      findingId: 'missing:finding',
      resolution: 'fixed',
      reason: '不存在',
    });
    const built = compileConvergeDraft(svc.state, mixed, draftContext(), {
      proposalId: 'proposal:mixed',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.included).toBe(1);
    expect(built.skipped).toContainEqual(
      expect.objectContaining({
        reasonCode: 'simulate_failed',
        stage: 'finding',
        reason: expect.stringContaining('NODE_NOT_FOUND'),
      }),
    );

    const onlyFailed = fillCommand(base, 'finding', {
      type: 'resolve_finding',
      findingId: 'missing:finding',
      resolution: 'fixed',
      reason: '不存在',
    });
    const none = compileConvergeDraft(svc.state, onlyFailed, draftContext(), {
      proposalId: 'proposal:none',
    });
    expect(none.ok).toBe(false);
    if (none.ok) return;
    expect(none.code).toBe('no_executable_commands');
    expect(none.skipped.some((entry) => entry.reasonCode === 'simulate_failed')).toBe(true);
    expect(none.skipped.length).toBe(onlyFailed.entries.length);
  });

  it('命令数超过提案上限 49 条时阻断，而不是静默截断', () => {
    const { svc, versionId, inquiryId } = populatedService();
    const draft = draftFor(svc, versionId);
    draft.entries = Array.from({ length: PROPOSAL_COMMAND_LIMIT + 1 }, (_, index) => ({
      stage: 'inquiry' as const,
      code: 'inquiry',
      refId: `inquiry-${index}`,
      severity: 'warning' as const,
      command: {
        type: 'answer_inquiry' as const,
        inquiryId,
        optionIndex: 0,
        reason: '回答',
      },
      todo: null,
      refs: [],
    }));
    const check = checkConvergeDraft(svc.state, draft);
    expect(check.ok).toBe(false);
    expect(check.findings).toContainEqual(
      expect.objectContaining({ code: 'too_many_commands', severity: 'blocking' }),
    );
  });
});

// ---------------------------------------------------------------------------
// T4 守卫：来源一致、去重、上限、陈旧与只读不变量
// ---------------------------------------------------------------------------

/** 手工构造一条动作，用于直接验证合并规则。 */
function syntheticAction(overrides: Partial<ConvergeAction> = {}): ConvergeAction {
  return {
    stage: 'promise',
    code: 'item_unfinished',
    refId: 'c1',
    severity: 'warning',
    why: '来源说明',
    next: 'rdhub work <事项>',
    command: null,
    todo: 'rdhub work <事项>',
    refs: [],
    refsTruncated: false,
    refLimit: CONVERGE_REF_LIMIT,
    refsTotal: 0,
    occurrences: 1,
    ...overrides,
  };
}

/** 在事件流末尾追加一条坏 / 旧事件；不改项目 revision。 */
function badEvent(
  template: DomainEvent,
  eventId: string,
  type: DomainEvent['type'],
  payload: Record<string, unknown>,
  revision: number,
): DomainEvent {
  return {
    ...template,
    eventId,
    type,
    projectRevision: revision,
    payload,
    correlationId: null,
    reason: null,
  };
}

function cloneState(state: ProjectService['state']): ProjectService['state'] {
  return JSON.parse(JSON.stringify(state)) as ProjectService['state'];
}

describe('converge/v1 守卫：来源一致与去重', () => {
  it('每个阶段的来源计数与对应投影一致，合并前后计数守恒', () => {
    const { svc, versionId, itemId } = populatedService();
    const plan = converge(svc, versionId);
    const review = buildDeliveryReview(svc.state, versionId, { generatedAt: GENERATED_AT });
    const proof = buildPromiseProof(svc.state, versionId, {
      generatedAt: GENERATED_AT,
      limit: PROMISE_PROOF_LIMIT_MAX,
    });
    const inquiries = buildInquiries(svc.state, {
      status: 'open',
      generatedAt: GENERATED_AT,
      limit: svc.state.events.length + 1,
    });

    expect(stageOf(plan, 'delivery').sourceConsidered).toBe(review.counts.total);
    expect(stageOf(plan, 'delivery').sourceTotal).toBe(review.counts.total);
    expect(stageOf(plan, 'promise').sourceConsidered).toBe(proof.counts.gaps);
    expect(stageOf(plan, 'promise').sourceTotal).toBe(proof.counts.gaps);
    expect(stageOf(plan, 'inquiry').sourceConsidered).toBe(inquiries.entries.length);
    expect(stageOf(plan, 'finding').sourceConsidered).toBe(
      projectFindings(svc.state).filter(isOpenFindingActionable).length,
    );
    const subtree = new Set(descendantItemIds(svc.state, versionId));
    expect(stageOf(plan, 'finding').sourceTotal).toBe(
      projectFindings(svc.state)
        .filter(isOpenFindingActionable)
        .filter((finding) => finding.itemId === null || subtree.has(finding.itemId)).length,
    );
    // 来源计数核对不一致时只会显式记 unknown；正常状态不应出现。
    expect(plan.unknowns.some((unknown) => unknown.code === 'source_count_mismatch')).toBe(false);

    for (const stage of plan.stages) {
      expect(stage.total).toBeLessThanOrEqual(stage.sourceTotal);
      expect(stage.sourceTotal).toBeLessThanOrEqual(stage.sourceConsidered);
      expect(stage.kept).toBe(stage.actions.length);
      expect(stage.truncated).toBe(stage.total > stage.kept);
    }
    expect(plan.fullCounts.total).toBe(
      plan.stages.reduce((sum, stage) => sum + stage.total, 0),
    );
    expect(plan.counts.total).toBe(allActions(plan).length);
    expect(plan.counts.blocking + plan.counts.warning).toBe(plan.counts.total);
    expect(plan.fullCounts.blocking + plan.fullCounts.warning).toBe(plan.fullCounts.total);
    expect(plan.fullCounts.total).toBeGreaterThanOrEqual(plan.counts.total);

    // 只读：投影不改变事项 / 条件 / 证据 / 进度 / ready / 交付裁决。
    expect(svc.state.items[itemId]!.status).toBe('in_progress');
    expect(svc.state.project.revision).toBe(plan.revision);
  });

  it('同一 (stage, code, refId) 合并：保留最严重级别、合并 refs、累加 occurrences', () => {
    const merged = mergeConvergeActions([
      syntheticAction({ severity: 'warning', refs: ['a', 'b'], why: '第一次说明' }),
      syntheticAction({
        severity: 'blocking',
        refs: ['b', 'c'],
        why: '第二次说明',
        refsTruncated: true,
      }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      severity: 'blocking',
      why: '第一次说明',
      refs: ['a', 'b', 'c'],
      refsTotal: 3,
      refsTruncated: true,
      occurrences: 2,
    });
  });

  it('引用按固定上限截断：保留前 N 个，refsTotal / refsTruncated 显式保留全量', () => {
    const manyRefs = Array.from({ length: CONVERGE_REF_LIMIT + 2 }, (_, index) => `ref-${index}`);
    const [capped] = mergeConvergeActions([syntheticAction({ refs: manyRefs })]);
    expect(capped).toMatchObject({
      refLimit: CONVERGE_REF_LIMIT,
      refsTotal: manyRefs.length,
      refsTruncated: true,
    });
    expect(capped!.refs).toEqual(manyRefs.slice(0, CONVERGE_REF_LIMIT));

    const [exact] = mergeConvergeActions([syntheticAction({ refs: ['a', 'b'] })]);
    expect(exact).toMatchObject({ refsTotal: 2, refsTruncated: false, occurrences: 1 });
  });

  it('旧事件的重复子句被合并而不是重放：不重复出动作，引用合并后仍受上限约束', () => {
    const svc = makeService('去重项目');
    const versionId = addVersion(svc, 'V1.0', '交付去重');
    const itemsA = Array.from({ length: PROMISE_PROOF_REF_LIMIT }, (_, index) =>
      addNode(svc, versionId, `A${index}`, { status: 'in_progress' }),
    );
    const itemsB = Array.from({ length: PROMISE_PROOF_REF_LIMIT }, (_, index) =>
      addNode(svc, versionId, `B${index}`, { status: 'in_progress' }),
    );
    const goalA = addGoal(svc, versionId, '目标A', itemsA);
    const goalB = addGoal(svc, versionId, '目标B', itemsB);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '原始子句', goalIds: [goalA] }]);

    // 旧 / 坏事件可以带重复子句 key；命令层会拒绝，但历史事件仍可能被投影读到。
    const template = [...svc.state.events]
      .reverse()
      .find((event) => event.type === 'alignment.recorded')!;
    const clauses = template.payload['clauses'] as Array<Record<string, unknown>>;
    const duplicate: DomainEvent = {
      ...template,
      eventId: 'legacy-duplicate-alignment',
      projectRevision: svc.state.project.revision + 1,
      payload: {
        ...template.payload,
        alignmentId: 'legacy-duplicate-alignment',
        clauses: [
          { ...clauses[0]!, text: '先出现的子句', goalIds: [goalA] },
          { ...clauses[0]!, text: '后出现的子句', goalIds: [goalB] },
        ],
      },
    };
    const state = { ...cloneState(svc.state), events: [...svc.state.events, duplicate] };

    const before = JSON.stringify(state);
    const plan = buildConverge(state, versionId, { generatedAt: GENERATED_AT });
    expect(JSON.stringify(state)).toBe(before);

    const keys = allActions(plan).map((action) => `${action.stage}/${action.code}/${action.refId}`);
    expect(new Set(keys).size).toBe(keys.length);
    const unfinished = stageOf(plan, 'promise').actions.find(
      (action) => action.code === 'item_unfinished' && action.refId === 'c1',
    );
    expect(unfinished).toBeDefined();
    expect(unfinished!.occurrences).toBe(2);
    expect(unfinished!.why).toContain('先出现的子句');
    expect(unfinished!.refsTotal).toBe(PROMISE_PROOF_REF_LIMIT * 2);
    expect(unfinished!.refs).toHaveLength(CONVERGE_REF_LIMIT);
    expect(unfinished!.refsTruncated).toBe(true);
    expect(plan.truncated).toBe(true);
  });
});

describe('converge-draft/v1 守卫：陈旧、坏事件与只读', () => {
  it('草案基线过期 blocking；来源过期只是 warning，不新增门禁', () => {
    const { svc, versionId } = populatedService();
    const draft = draftFor(svc, versionId);
    const fresh = checkConvergeDraft(svc.state, draft);
    expect(fresh.ok).toBe(true);
    expect(fresh.findings.some((finding) => finding.code === 'stale_source')).toBe(false);

    // 来源过期：基线仍是当前 revision，但条目引用的来源已不在当前计划。
    const edited = cloneDraft(draft);
    edited.entries[0]!.refId = 'missing-source';
    const staleSource = checkConvergeDraft(svc.state, edited);
    expect(staleSource.ok).toBe(true);
    expect(staleSource.blocking).toBe(0);
    expect(staleSource.findings).toContainEqual(
      expect.objectContaining({ code: 'stale_source', severity: 'warning' }),
    );

    // 来源严重度变化：同样只 warning。
    const flipped = cloneDraft(draft);
    flipped.entries[0]!.severity =
      flipped.entries[0]!.severity === 'blocking' ? 'warning' : 'blocking';
    const staleSeverity = checkConvergeDraft(svc.state, flipped);
    expect(staleSeverity.ok).toBe(true);
    expect(staleSeverity.findings).toContainEqual(
      expect.objectContaining({ code: 'stale_source', severity: 'warning' }),
    );

    // 基线过期：blocking，且不再重复来源比对。
    const staleBase = cloneDraft(draft);
    staleBase.baseRevision = draft.baseRevision - 1;
    staleBase.entries[0]!.refId = 'missing-source';
    const stale = checkConvergeDraft(svc.state, staleBase);
    expect(stale.ok).toBe(false);
    expect(stale.findings).toContainEqual(
      expect.objectContaining({ code: 'stale_draft', severity: 'blocking' }),
    );
    expect(stale.findings.some((finding) => finding.code === 'stale_source')).toBe(false);
  });

  it('坏 / 旧事件只忽略或记 unknown：不重放、不猜测、不抛错', () => {
    const { svc, versionId } = populatedService();
    const template = svc.state.events[0]!;
    const revision = svc.state.project.revision;
    const state = {
      ...cloneState(svc.state),
      events: [
        ...svc.state.events,
        badEvent(template, 'bad-review', 'review.recorded', {}, revision + 1),
        badEvent(
          template,
          'bad-inquiry',
          'inquiry.recorded',
          { inquiryId: 'bad-inquiry', scope: 'nonsense', question: '坏问询' },
          revision + 2,
        ),
        badEvent(
          template,
          'bad-alignment',
          'alignment.recorded',
          { versionId, clauses: 'not-an-array' },
          revision + 3,
        ),
        { ...template, eventId: 'foreign-event', projectId: 'other-project' },
      ],
    };

    const before = JSON.stringify(state);
    const plan = buildConverge(state, versionId, { generatedAt: GENERATED_AT });
    expect(JSON.stringify(state)).toBe(before);
    const badIds = ['bad-review', 'bad-inquiry', 'bad-alignment', 'foreign-event'];
    for (const action of allActions(plan)) {
      expect(badIds).not.toContain(action.refId);
      for (const ref of action.refs) expect(badIds).not.toContain(ref);
    }
    expect(plan.revision).toBe(state.project.revision);
  });

  it('全流程只读：不改事项状态、条件、证据、进度、ready、交付裁决或命令合法性', () => {
    const { svc, versionId, itemId, inquiryId } = populatedService();
    const snapshot = () =>
      JSON.parse(
        JSON.stringify({
          state: svc.state,
          review: buildDeliveryReview(svc.state, versionId, { generatedAt: GENERATED_AT }),
          progress: new ProjectCalculator(svc.state).progress(itemId).value,
        }),
      ) as unknown;
    const before = snapshot();
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    converge(svc, versionId);
    const draft = draftFor(svc, versionId);
    checkConvergeDraft(svc.state, draft);
    const filled = fillCommand(draft, 'inquiry', {
      type: 'answer_inquiry',
      inquiryId,
      optionIndex: 0,
      reason: '只读预演',
    });
    const compiled = compileConvergeDraft(svc.state, filled, draftContext(), {
      proposalId: 'proposal:readonly',
    });
    expect(compiled.ok).toBe(true);

    expect(snapshot()).toEqual(before);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    // 命令合法性不变：白名单与禁止集合互斥，收敛流程不新增任何门禁。
    expect(
      CONVERGE_DRAFT_COMMAND_TYPES.filter((type) =>
        (CONVERGE_DRAFT_FORBIDDEN_COMMAND_TYPES as readonly string[]).includes(type),
      ),
    ).toEqual([]);
  });
});
