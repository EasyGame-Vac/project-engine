import { describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_CONTEXT_SCHEMA_VERSION,
  ACCEPTANCE_DRAFT_SCHEMA_VERSION,
  ProjectService,
  acceptanceDraftCommands,
  buildAcceptanceContext,
  buildAcceptanceProposalCommand,
  buildWorkBrief,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseAcceptanceDraft,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

/** 确定性命令上下文：同一输入重复构建得到同一提案。 */
function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'acceptance-propose', type: 'agent' },
  });
}

interface RichItem {
  svc: ProjectService;
  versionId: string;
  itemId: string;
  criterionId: string;
}

/** 带版本、承诺、对账子句、条件 / 证据 / 检查 / 发现 / 记忆 / 问询的事项。 */
function richItem(): RichItem {
  const svc = makeService('验收项目');
  const versionId = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
  svc.dispatch({ type: 'update_node', nodeId: versionId, patch: { goal: '交付验收上下文' } });
  svc.dispatch({
    type: 'set_version_expectation',
    versionId,
    expectation: '先完成验收闭环',
  });
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses: [{ key: 'clause-1', text: '第一条对账子句', goalIds: [] }],
    supportGoals: [],
    reason: '核对版本交付',
  });

  const itemId = addNode(svc, versionId, '登录');
  svc.dispatch({
    type: 'add_criterion',
    nodeId: itemId,
    description: '可以登录',
    required: true,
  });
  const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
  svc.dispatch({
    type: 'submit_evidence',
    nodeId: itemId,
    uri: 'file:///login.test',
    criterionIds: [criterionId],
  });
  svc.dispatch({
    type: 'record_check',
    nodeId: itemId,
    criterionId,
    command: 'pnpm test login',
    exitCode: 0,
  });
  svc.dispatch({
    type: 'record_review',
    itemId,
    verdict: 'reject',
    reason: '证据不足',
    findings: [
      {
        criterionId,
        status: 'fail',
        kind: 'evidence',
        note: '需要真实响应',
      },
    ],
  });
  svc.dispatch({
    type: 'record_conclusion',
    kind: 'note',
    text: '登录走会话',
    scope: 'version',
    scopeId: versionId,
  });
  svc.dispatch({
    type: 'record_inquiry',
    scope: 'item',
    scopeId: itemId,
    question: '会话多久过期？',
    options: [{ label: '24h' }, { label: '7d' }],
    blocking: true,
  });
  return { svc, versionId, itemId, criterionId };
}

function validDraft(itemId: string, operations: unknown[] = [
  { type: 'add_criterion', description: '错误提示清晰', required: true },
]) {
  return {
    schemaVersion: ACCEPTANCE_DRAFT_SCHEMA_VERSION,
    item: itemId,
    reason: '补齐验收条件',
    intent: '让验收可执行',
    operations,
  };
}

/** 取出提案内嵌命令并按 plan 上下文应用，模拟 plan approve + plan apply。 */
function applyProposal(service: ProjectService, proposalId: string): ProjectService {
  const record = service.state.events
    .filter((event) => event.type === 'plan.proposed')
    .map((event) => event.payload as Record<string, unknown>)
    .find((payload) => payload['proposalId'] === proposalId);
  if (record === undefined) throw new Error(`提案不存在：${proposalId}`);
  const commands = record['commands'] as Command[];
  const applied = new ProjectService(service.state, {
    context: {
      ids: createSequentialIds(5000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'plan-apply', type: 'agent' },
      plan: { id: String(record['planId']), reason: String(record['reason']) },
    },
  });
  for (const command of commands) applied.dispatch(command);
  return applied;
}

describe('验收上下文 acceptance-context/v1', () => {
  it('组合 brief / review / alignment：字段来自既有投影，同一 revision 输出确定且不产生事件', () => {
    const { svc, versionId, itemId, criterionId } = richItem();
    const before = JSON.stringify(svc.state);
    const options = { generatedAt: svc.state.project.updatedAt };
    const first = buildAcceptanceContext(svc.state, itemId, options);
    const second = buildAcceptanceContext(svc.state, '登录', options);

    expect(second).toEqual(first);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(first.schemaVersion).toBe(ACCEPTANCE_CONTEXT_SCHEMA_VERSION);
    expect(first.projectId).toBe(svc.state.project.id);
    expect(first.revision).toBe(svc.state.project.revision);
    expect(first.item.target.id).toBe(itemId);
    expect(first.item.target.name).toBe('登录');
    expect(first.version).not.toBeNull();
    expect(first.version!.id).toBe(versionId);
    expect(first.version!.clauses.map((clause) => clause.key)).toEqual(['clause-1']);
    expect(first.version!.commitment?.current).toBe('先完成验收闭环');
    expect(first.criteria.map((criterion) => criterion.id)).toEqual([criterionId]);
    expect(first.evidence).toHaveLength(1);
    expect(first.checks).toHaveLength(1);
    expect(first.findings.open.map((finding) => finding.criterionId)).toEqual([criterionId]);
    expect(first.findings.total).toBe(1);
    expect(first.findings.truncated).toBe(false);
    expect(first.memory.entries.length).toBeGreaterThan(0);
    expect(first.inquiries.entries.map((entry) => entry.question)).toEqual(['会话多久过期？']);
    expect(first.hints.length).toBeGreaterThan(0);
    expect(first.hints.every((hint) => hint.heuristic === true)).toBe(true);
    expect(first.draft.schemaVersion).toBe(ACCEPTANCE_DRAFT_SCHEMA_VERSION);
    expect(first.boundary.readOnly).toBe(true);
    expect(first.boundary.writes).toEqual([]);
  });

  it('条件视图带见证摘要与关闭命令，提示同源；只读投影不改变 revision', () => {
    const { svc, itemId, criterionId } = richItem();
    svc.dispatch({
      type: 'set_criterion_witness',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test login',
      expectedExitCode: 0,
      timeoutMs: 10_000,
    });
    const revision = svc.state.project.revision;
    const before = JSON.stringify(svc.state);

    const context = buildAcceptanceContext(svc.state, itemId, {
      generatedAt: svc.state.project.updatedAt,
    });

    const criterion = context.criteria.find((entry) => entry.id === criterionId)!;
    expect(criterion.witness).toMatchObject({
      command: 'pnpm test login',
      expectedExitCode: 0,
      timeoutMs: 10_000,
      staleReason: null,
      closeCommand: `rdhub witness run ${itemId} --criterion ${criterionId}`,
    });
    // richItem 已记录过同命令检查：最近结果与截断可见。
    expect(criterion.witness!.latest).toMatchObject({ matched: true, exitCode: 0 });
    expect(criterion.witness!.truncation).toMatchObject({
      total: 1,
      kept: 1,
      truncated: false,
    });
    const hint = context.hints.find((entry) => entry.source === 'witness')!;
    expect(hint.code).toBe('witness_passed');
    expect(hint.heuristic).toBe(true);
    expect(hint.refs).toEqual([criterionId]);
    expect(hint.message).toContain('pnpm test login');
    expect(hint.message).toContain(criterion.witness!.closeCommand);

    expect(svc.state.project.revision).toBe(revision);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(context.revision).toBe(revision);
  });


  it('版本没有对账记录时 status=missing、子句与目标显式为空', () => {
    const svc = makeService('无对账项目');
    const itemId = addNode(svc, svc.rootId, '孤立事项');
    const context = buildAcceptanceContext(svc.state, itemId, {
      generatedAt: svc.state.project.updatedAt,
    });
    expect(context.version).not.toBeNull();
    expect(context.version!.id).toBe(svc.rootId);
    expect(context.version!.status).toBe('missing');
    expect(context.version!.clauses).toEqual([]);
    expect(context.goals.unmapped).toEqual([]);
    expect(context.goals.support).toEqual([]);
  });

  it('事项不存在显式失败，不猜目标', () => {
    const svc = makeService();
    const error = catchDomainError(() =>
      buildAcceptanceContext(svc.state, '不存在', { generatedAt: svc.state.project.updatedAt }),
    );
    expect(error.code).toBe('NODE_NOT_FOUND');
  });
});

describe('验收草案 acceptance-draft/v1', () => {
  it('解析合法草案：字段去空白，操作映射为命令', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '事项');
    const draft = parseAcceptanceDraft({
      ...validDraft(itemId, [
        { type: 'add_criterion', description: '  条件 A  ', required: false },
        { type: 'update_criterion', criterionId: ' criterion_1 ', required: true },
      ]),
      proposalId: ' proposal:1 ',
      planId: ' plan:1 ',
      baselineRevision: 3,
    });
    expect(draft.item).toBe(itemId);
    expect(draft.proposalId).toBe('proposal:1');
    expect(draft.planId).toBe('plan:1');
    expect(draft.baselineRevision).toBe(3);
    expect(
      acceptanceDraftCommands(itemId, draft),
    ).toEqual([
      { type: 'add_criterion', nodeId: itemId, description: '条件 A', required: false },
      { type: 'update_criterion', nodeId: itemId, criterionId: 'criterion_1', required: true },
    ]);
  });

  it('set_criterion_witness：字段去空白并映射为命令，可选期望退出码 / 超时；范围留给命令层', () => {
    const itemId = 'item_1';
    const draft = parseAcceptanceDraft(
      validDraft(itemId, [
        {
          type: 'set_criterion_witness',
          criterionId: ' criterion_1 ',
          command: '  pnpm test  ',
          expectedExitCode: 1,
          timeoutMs: 5000,
        },
        { type: 'set_criterion_witness', criterionId: 'criterion_2', command: 'pnpm lint' },
      ]),
    );
    expect(draft.operations[0]).toEqual({
      type: 'set_criterion_witness',
      criterionId: 'criterion_1',
      command: 'pnpm test',
      expectedExitCode: 1,
      timeoutMs: 5000,
    });
    expect(acceptanceDraftCommands(itemId, draft)).toEqual([
      {
        type: 'set_criterion_witness',
        nodeId: itemId,
        criterionId: 'criterion_1',
        command: 'pnpm test',
        expectedExitCode: 1,
        timeoutMs: 5000,
      },
      {
        type: 'set_criterion_witness',
        nodeId: itemId,
        criterionId: 'criterion_2',
        command: 'pnpm lint',
      },
    ]);
  });

  it('未知字段 / 空操作 / 空描述 / 无更新字段 / 未知操作类型都是稳定结构错误', () => {
    const itemId = 'item_1';
    const parse = (operations: unknown[], extra: Record<string, unknown> = {}) =>
      catchDomainError(() =>
        parseAcceptanceDraft({ ...validDraft(itemId, operations), ...extra }),
      );

    expect(parse([], {}).code).toBe('INVALID_ARGUMENT');
    expect(parse([{ type: 'add_criterion', description: '   ' }]).message).toContain('不能为空');
    expect(parse([{ type: 'update_criterion', criterionId: 'c1' }]).message).toContain(
      '没有可更新字段',
    );
    expect(parse([{ type: 'remove_criterion', criterionId: 'c1' }]).message).toContain('type 非法');
    expect(parse([{ type: 'add_criterion', description: 'x', extra: 1 }]).message).toContain(
      '未知字段',
    );
    expect(
      parse([{ type: 'set_criterion_witness', command: 'pnpm test' }]).message,
    ).toContain('criterionId');
    expect(
      parse([{ type: 'set_criterion_witness', criterionId: 'c1', command: '   ' }]).message,
    ).toContain('不能为空');
    expect(
      parse([
        { type: 'set_criterion_witness', criterionId: 'c1', command: 'x', expectedExitCode: 1.5 },
      ]).message,
    ).toContain('整数');
    expect(
      parse([
        { type: 'set_criterion_witness', criterionId: 'c1', command: 'x', timeoutMs: '1000' },
      ]).message,
    ).toContain('整数');
    expect(
      parse([{ type: 'set_criterion_witness', criterionId: 'c1', command: 'x', extra: 1 }])
        .message,
    ).toContain('未知字段');
    expect(
      catchDomainError(() =>
        parseAcceptanceDraft({ ...validDraft(itemId, [{ type: 'add_criterion', description: 'x' }]), extra: 1 }),
      ).message,
    ).toContain('未知字段');
    expect(
      catchDomainError(() =>
        parseAcceptanceDraft({
          ...validDraft(itemId, [{ type: 'add_criterion', description: 'x' }]),
          schemaVersion: 'acceptance-draft/v2',
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });
});

describe('验收提案 acceptance propose', () => {
  it('合法草案只落一条 record_proposal：批准前事项 / 条件 / 其余实体零变化', () => {
    const { svc, itemId, criterionId } = richItem();
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const built = buildAcceptanceProposalCommand(
      svc.state,
      { draft: validDraft(itemId), proposalId: 'proposal:1' },
      context(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案可记录');
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toHaveLength(1);
    expect(built.itemId).toBe(itemId);
    // 构建是纯函数：不改 state。
    expect(JSON.stringify(svc.state)).toBe(before);

    const events = svc.dispatch(built.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.state.events.length).toBe(eventsBefore + 1);
    expect(svc.state.items[itemId]!.criteria.map((entry) => entry.id)).toEqual([criterionId]);
  });

  it('plan approve + plan apply 后新增条件出现', () => {
    const { svc, itemId } = richItem();
    const built = buildAcceptanceProposalCommand(
      svc.state,
      { draft: validDraft(itemId), proposalId: 'proposal:1' },
      context(),
    );
    if (!built.ok) throw new Error('期望提案可记录');
    svc.dispatch(built.command);
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:1',
      decision: 'approve',
    });
    const applied = applyProposal(svc, 'proposal:1');
    expect(
      applied.state.items[itemId]!.criteria.map((criterion) => criterion.description),
    ).toEqual(['可以登录', '错误提示清晰']);
  });

  it('更新描述按既有规则把条件状态退回 unknown', () => {
    const { svc, itemId, criterionId } = richItem();
    svc.dispatch({
      type: 'set_criterion_status',
      nodeId: itemId,
      criterionId,
      status: 'met',
    });
    expect(svc.state.items[itemId]!.criteria[0]!.status).toBe('met');

    const built = buildAcceptanceProposalCommand(
      svc.state,
      {
        draft: validDraft(itemId, [
          { type: 'update_criterion', criterionId, description: '可以安全登录' },
        ]),
        proposalId: 'proposal:2',
      },
      context(),
    );
    if (!built.ok) throw new Error('期望提案可记录');
    svc.dispatch(built.command);
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:2',
      decision: 'approve',
    });
    const applied = applyProposal(svc, 'proposal:2');
    const updated = applied.state.items[itemId]!.criteria[0]!;
    expect(updated.description).toBe('可以安全登录');
    expect(updated.status).toBe('unknown');
  });

  it('含 set_criterion_witness 的草案：批准并应用后 brief 出现绑定，应用前不变', () => {
    const { svc, itemId, criterionId } = richItem();
    const built = buildAcceptanceProposalCommand(
      svc.state,
      {
        draft: validDraft(itemId, [
          {
            type: 'set_criterion_witness',
            criterionId,
            command: 'pnpm test login',
            expectedExitCode: 0,
            timeoutMs: 10_000,
          },
        ]),
        proposalId: 'proposal:witness',
      },
      context(),
    );
    if (!built.ok) throw new Error('期望提案可记录');
    expect(built.commands).toEqual([
      {
        type: 'set_criterion_witness',
        nodeId: itemId,
        criterionId,
        command: 'pnpm test login',
        expectedExitCode: 0,
        timeoutMs: 10_000,
      },
    ]);
    svc.dispatch(built.command);
    // 只记录提案：应用前没有见证绑定。
    expect(
      buildWorkBrief(svc.state, itemId, { generatedAt: FIXED_START }).criteria[0]!.witness,
    ).toBeNull();

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:witness',
      decision: 'approve',
    });
    const applied = applyProposal(svc, 'proposal:witness');
    const witness = buildWorkBrief(applied.state, itemId, { generatedAt: FIXED_START })
      .criteria[0]!.witness!;
    expect(witness).toMatchObject({
      command: 'pnpm test login',
      expectedExitCode: 0,
      timeoutMs: 10_000,
      latest: { matched: true, exitCode: 0 },
      closeCommand: `rdhub witness run ${itemId} --criterion ${criterionId}`,
    });
  });

  it('set_criterion_witness 引用不存在条件时显式失败且不落库', () => {
    const { svc, itemId } = richItem();
    const eventsBefore = svc.state.events.length;
    const error = catchDomainError(() =>
      buildAcceptanceProposalCommand(
        svc.state,
        {
          draft: validDraft(itemId, [
            { type: 'set_criterion_witness', criterionId: 'criterion_missing', command: 'true' },
          ]),
          proposalId: 'proposal:witness-missing',
        },
        context(),
      ),
    );
    expect(error.code).toBe('NODE_NOT_FOUND');
    expect(error.details['criterionId']).toBe('criterion_missing');
    expect(svc.state.events.length).toBe(eventsBefore);
  });

  it('见证范围属于领域语义：草案只验整数，提案预演由命令层拒绝越界值', () => {
    const { svc, itemId, criterionId } = richItem();
    const built = buildAcceptanceProposalCommand(
      svc.state,
      {
        draft: validDraft(itemId, [
          {
            type: 'set_criterion_witness',
            criterionId,
            command: 'pnpm test',
            expectedExitCode: 256,
            timeoutMs: 999,
          },
        ]),
        proposalId: 'proposal:witness-range',
      },
      context(),
    );
    expect(built.ok).toBe(false);
    if (built.ok) throw new Error('期望命令层拒绝越界值');
    expect(built.findings.some((finding) => finding.code === 'simulation_failed')).toBe(true);
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(0);
  });

  it('未知条件显式失败且不落库', () => {
    const { svc, itemId } = richItem();
    const eventsBefore = svc.state.events.length;
    const error = catchDomainError(() =>
      buildAcceptanceProposalCommand(
        svc.state,
        {
          draft: validDraft(itemId, [
            { type: 'update_criterion', criterionId: 'criterion_missing', description: 'x' },
          ]),
          proposalId: 'proposal:3',
        },
        context(),
      ),
    );
    expect(error.code).toBe('NODE_NOT_FOUND');
    expect(error.details['criterionId']).toBe('criterion_missing');
    expect(svc.state.events.length).toBe(eventsBefore);
  });

  it('过期基线返回 VERSION_CONFLICT 且不落库', () => {
    const { svc, itemId } = richItem();
    const eventsBefore = svc.state.events.length;
    const staleRevision = svc.state.project.revision - 1;
    const error = catchDomainError(() =>
      buildAcceptanceProposalCommand(
        svc.state,
        {
          draft: { ...validDraft(itemId), baselineRevision: staleRevision },
          proposalId: 'proposal:4',
        },
        context(),
      ),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details['baselineRevision']).toBe(staleRevision);
    expect(error.details['currentRevision']).toBe(svc.state.project.revision);
    expect(svc.state.events.length).toBe(eventsBefore);
  });

  it('草案 proposalId 优先于调用方 id；两者都没有时拒绝', () => {
    const { svc, itemId } = richItem();
    const built = buildAcceptanceProposalCommand(
      svc.state,
      {
        draft: { ...validDraft(itemId), proposalId: 'proposal:from-draft' },
        proposalId: 'proposal:from-caller',
      },
      context(),
    );
    expect(built.proposalId).toBe('proposal:from-draft');

    const error = catchDomainError(() =>
      buildAcceptanceProposalCommand(svc.state, { draft: validDraft(itemId) }, context()),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('缺少提案 id');
  });
});
