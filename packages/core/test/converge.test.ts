import { describe, expect, it } from 'vitest';
import {
  CONVERGE_DRAFT_COMMAND_TYPES,
  CONVERGE_DRAFT_SCHEMA_VERSION,
  CONVERGE_SCHEMA_VERSION,
  CONVERGE_STAGES,
  PROMISE_PROOF_REF_LIMIT,
  PROPOSAL_COMMAND_LIMIT,
  buildConverge,
  buildConvergeDraft,
  checkConvergeDraft,
  compileConvergeDraft,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  projectProposals,
  type Command,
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
