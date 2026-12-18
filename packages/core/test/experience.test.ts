import { describe, expect, it } from 'vitest';
import {
  EXPERIENCE_CONTEXT_SCHEMA_VERSION,
  EXPERIENCE_DRAFT_SCHEMA_VERSION,
  EXPERIENCE_HINT_CLOSE_HINTS,
  EXPERIENCE_HINT_CODES,
  EXPERIENCE_OBSERVATION_LIMIT,
  ProjectService,
  buildExperienceContext,
  buildExperienceProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  experienceDraftCommands,
  parseExperienceDraft,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

/** 确定性命令上下文：同一输入重复构建得到同一提案。 */
function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'experience-propose', type: 'agent' },
  });
}

function addVersion(
  svc: ProjectService,
  name = 'V1.0',
  delivery = '玩家可以完成一局',
): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function observation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    scenarioKey: 'login',
    title: '登录',
    expectation: '能登录',
    description: '登录成功',
    outcome: 'pass',
    ...overrides,
  };
}

function validDraft(
  version: string,
  observations: unknown[] = [observation()],
): Record<string, unknown> {
  return {
    schemaVersion: EXPERIENCE_DRAFT_SCHEMA_VERSION,
    version,
    reason: '记录本轮体验观察',
    observations,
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

describe('体验上下文 experience-context/v1', () => {
  it('只读且确定：同一 revision 连续输出一致，不产生事件、不改 revision', () => {
    const svc = makeService('体验项目');
    const version = addVersion(svc);
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '玩家能完成一局',
    });
    svc.dispatch({
      type: 'record_experience',
      versionId: version,
      scenarioKey: 'login',
      title: '登录',
      expectation: '能登录',
      description: '登录成功',
      outcome: 'pass',
      reason: '手工走了一遍',
    });
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const first = buildExperienceContext(svc.state, version, { generatedAt: GENERATED_AT });
    const second = buildExperienceContext(svc.state, 'V1.0', { generatedAt: GENERATED_AT });

    expect(second).toEqual(first);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(first.schemaVersion).toBe(EXPERIENCE_CONTEXT_SCHEMA_VERSION);
    expect(first.generatedAt).toBe(GENERATED_AT);
    expect(first.projectId).toBe(svc.state.project.id);
    expect(first.baseRevision).toBe(revision);
    expect(first.version).toMatchObject({
      id: version,
      name: 'V1.0',
      delivery: '玩家可以完成一局',
      expectation: '玩家能完成一局',
    });
    expect(first.observations).toHaveLength(1);
    expect(first.observations[0]).toMatchObject({
      scenarioKey: 'login',
      outcome: 'pass',
      projectRevision: revision,
    });
    expect(first.counts).toEqual({ pass: 1, fail: 0, unknown: 0 });
    // 全部最新观察都是 pass、无问询、版本意图未再变化：没有启发式提示。
    expect(first.hints).toEqual([]);
  });

  it('每个场景只保留最新观察，并按 scenarioKey 固定排序', () => {
    const svc = makeService('体验项目');
    const version = addVersion(svc);
    const record = (scenarioKey: string, outcome: 'pass' | 'fail' | 'unknown'): void => {
      svc.dispatch({
        type: 'record_experience',
        versionId: version,
        scenarioKey,
        title: `场景 ${scenarioKey}`,
        expectation: '预期',
        description: '说明',
        outcome,
        reason: '本轮观察',
      });
    };
    record('login', 'fail');
    record('login', 'pass');
    record('checkout', 'unknown');

    const context = buildExperienceContext(svc.state, version, { generatedAt: GENERATED_AT });

    expect(context.observations.map((entry) => [entry.scenarioKey, entry.outcome])).toEqual([
      ['checkout', 'unknown'],
      ['login', 'pass'],
    ]);
    expect(context.counts).toEqual({ pass: 1, fail: 0, unknown: 1 });
  });

  it('未答问询复用版本范围投影：已回答与范围外条目都不混入', () => {
    const svc = makeService('体验项目');
    const version = addVersion(svc);
    const other = addVersion(svc, 'V2.0', '另一个版本');

    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: version,
      question: '登录失败时提示什么？',
      options: [{ label: '错误码' }, { label: '自然语言' }],
      blocking: true,
    });
    const answered = svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: version,
      question: '已经有答案的问题',
      options: [{ label: '是' }],
      blocking: false,
    })[0]!.payload['inquiryId'] as string;
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: answered,
      optionIndex: 0,
      reason: '已经决定',
    });
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: other,
      question: '别的版本的问题',
      options: [{ label: '忽略' }],
      blocking: false,
    });

    const context = buildExperienceContext(svc.state, version, { generatedAt: GENERATED_AT });

    expect(context.inquiries.map((entry) => entry.question)).toEqual([
      '登录失败时提示什么？',
    ]);
  });

  it('hints 固定 code 顺序，每条 heuristic: true 且带 closeHint，覆盖五类事实提示', () => {
    const svc = makeService('提示项目');
    const version = addVersion(svc);

    const empty = buildExperienceContext(svc.state, version, { generatedAt: GENERATED_AT });
    expect(empty.hints.map((hint) => hint.code)).toEqual(['never_experienced']);

    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: version,
      question: '登录失败时提示什么？',
      options: [{ label: '错误码' }, { label: '自然语言' }],
      blocking: true,
    });
    svc.dispatch({
      type: 'record_experience',
      versionId: version,
      scenarioKey: 'login',
      title: '登录',
      expectation: '能登录',
      description: '登录失败',
      outcome: 'fail',
      reason: '本轮观察',
    });
    svc.dispatch({
      type: 'record_experience',
      versionId: version,
      scenarioKey: 'checkout',
      title: '结算',
      expectation: '能支付',
      description: '结果不明',
      outcome: 'unknown',
      reason: '本轮观察',
    });
    // 观察之后版本交付变更：早于该 revision 的观察可能已过期。
    svc.dispatch({ type: 'update_node', nodeId: version, patch: { goal: '新的交付' } });

    const hinted = buildExperienceContext(svc.state, version, { generatedAt: GENERATED_AT });
    expect(hinted.hints.map((hint) => hint.code)).toEqual([
      'failed_experience',
      'unknown_experience',
      'stale_experience',
      'open_inquiry',
    ]);

    const rank = new Map<string, number>(EXPERIENCE_HINT_CODES.map((code, index) => [code, index]));
    const ranks = hinted.hints.map((hint) => rank.get(hint.code)!);
    expect(ranks).toEqual([...ranks].sort((left, right) => left - right));
    for (const hint of hinted.hints) {
      expect(hint.heuristic).toBe(true);
      expect(hint.closeHint).toBe(EXPERIENCE_HINT_CLOSE_HINTS[hint.code]);
      expect(hint.closeHint.length).toBeGreaterThan(0);
    }
    expect(
      hinted.hints.find((hint) => hint.code === 'failed_experience')!.refs,
    ).toEqual(['login']);
    expect(
      hinted.hints.find((hint) => hint.code === 'unknown_experience')!.refs,
    ).toEqual(['checkout']);
    expect(
      hinted.hints.find((hint) => hint.code === 'stale_experience')!.refs,
    ).toEqual(['checkout', 'login']);
    expect(hinted.hints.find((hint) => hint.code === 'open_inquiry')!.refs).toHaveLength(1);

    // 提示不阻断提案：同一状态下的合法草案仍能构造提案。
    const built = buildExperienceProposalCommand(
      svc.state,
      { draft: validDraft(version), proposalId: 'proposal:hints' },
      context(),
    );
    expect(built.ok).toBe(true);
  });
});

describe('体验草案 experience-draft/v1', () => {
  it('合法草案去空白并规范化为白名单命令', () => {
    const draft = parseExperienceDraft({
      schemaVersion: EXPERIENCE_DRAFT_SCHEMA_VERSION,
      version: '  V1.0  ',
      reason: '  记录  ',
      intent: '  补齐体验  ',
      baselineRevision: 3,
      proposalId: ' proposal:1 ',
      observations: [
        {
          scenarioKey: ' login ',
          title: ' 登录 ',
          expectation: ' 能登录 ',
          description: ' 成功 ',
          outcome: 'pass',
        },
      ],
    });

    expect(draft).toMatchObject({
      schemaVersion: EXPERIENCE_DRAFT_SCHEMA_VERSION,
      version: 'V1.0',
      reason: '记录',
      intent: '补齐体验',
      baselineRevision: 3,
      proposalId: 'proposal:1',
    });
    expect(experienceDraftCommands('version_1', draft)).toEqual([
      {
        type: 'record_experience',
        versionId: 'version_1',
        scenarioKey: 'login',
        title: '登录',
        expectation: '能登录',
        description: '成功',
        outcome: 'pass',
        reason: '记录',
      },
    ]);
  });

  it('未知字段、重复 scenarioKey、非法 outcome、条数与长度都稳定拒绝', () => {
    const parse = (value: Record<string, unknown>) =>
      catchDomainError(() => parseExperienceDraft(value));

    expect(parse({ ...validDraft('V1.0'), extra: 1 }).message).toContain('未知字段');
    expect(
      parse({ ...validDraft('V1.0'), observations: [observation({ extra: 1 })] }).message,
    ).toContain('未知字段');
    expect(
      parse({ ...validDraft('V1.0', [observation(), observation()]) }).code,
    ).toBe('DUPLICATE');
    expect(
      parse({ ...validDraft('V1.0'), observations: [observation({ outcome: 'maybe' })] }).message,
    ).toContain('outcome');
    expect(parse({ ...validDraft('V1.0'), observations: [] }).code).toBe('INVALID_ARGUMENT');
    expect(
      parse({
        ...validDraft('V1.0'),
        observations: [observation({ scenarioKey: 'bad key' })],
      }).message,
    ).toContain('scenarioKey');
    for (const [field, value] of [
      ['title', 'x'.repeat(201)],
      ['expectation', 'x'.repeat(2001)],
      ['description', 'x'.repeat(2001)],
    ] as const) {
      expect(
        parse({ ...validDraft('V1.0'), observations: [observation({ [field]: value })] }).message,
      ).toContain('不能超过');
    }
    expect(
      parse({
        ...validDraft('V1.0'),
        observations: Array.from({ length: EXPERIENCE_OBSERVATION_LIMIT + 1 }, (_, index) =>
          observation({ scenarioKey: `s${index}` }),
        ),
      }).message,
    ).toContain('不能超过');
    expect(parse({ ...validDraft('V1.0'), schemaVersion: 'experience-draft/v2' }).code).toBe(
      'INVALID_ARGUMENT',
    );
  });

  it('观察上限恰好是 49：49 条可解析，50 条拒绝', () => {
    expect(EXPERIENCE_OBSERVATION_LIMIT).toBe(49);
    const full = parseExperienceDraft(
      validDraft(
        'V1.0',
        Array.from({ length: EXPERIENCE_OBSERVATION_LIMIT }, (_, index) =>
          observation({ scenarioKey: `s${index}` }),
        ),
      ),
    );
    expect(full.observations).toHaveLength(EXPERIENCE_OBSERVATION_LIMIT);
    expect(
      catchDomainError(() =>
        parseExperienceDraft(
          validDraft(
            'V1.0',
            Array.from({ length: EXPERIENCE_OBSERVATION_LIMIT + 1 }, (_, index) =>
              observation({ scenarioKey: `s${index}` }),
            ),
          ),
        ),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });
});

describe('体验提案 experience propose', () => {
  it('合法草案只落一条 plan.proposed：批准前不出现 experience.recorded', () => {
    const svc = makeService('体验项目');
    const version = addVersion(svc);
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;

    const built = buildExperienceProposalCommand(
      svc.state,
      { draft: validDraft(version), proposalId: 'proposal:1' },
      context(),
    );

    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案可记录');
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toHaveLength(1);
    expect(built.command.commands[0]!.type).toBe('record_experience');
    expect(built.commands.map((command) => command.type)).toEqual(['record_experience']);
    // 构建是纯函数：不改 state。
    expect(JSON.stringify(svc.state)).toBe(before);

    const events = svc.dispatch(built.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.state.events.length).toBe(eventsBefore + 1);
    expect(svc.state.events.some((event) => event.type === 'experience.recorded')).toBe(false);
  });

  it('批准并应用后才出现 experience.recorded，上下文读回观察', () => {
    const svc = makeService('体验项目');
    const version = addVersion(svc);
    const built = buildExperienceProposalCommand(
      svc.state,
      {
        draft: validDraft(version, [
          observation({ scenarioKey: 'login', outcome: 'pass' }),
          observation({
            scenarioKey: 'checkout',
            title: '结算',
            expectation: '能完成支付',
            description: '支付成功',
            outcome: 'unknown',
          }),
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
      reason: '确认观察',
    });
    const applied = applyProposal(svc, 'proposal:2');

    const recorded = applied.state.events.filter(
      (event) => event.type === 'experience.recorded',
    );
    expect(recorded).toHaveLength(2);
    const readBack = buildExperienceContext(applied.state, version, {
      generatedAt: GENERATED_AT,
    });
    expect(readBack.observations.map((entry) => [entry.scenarioKey, entry.outcome])).toEqual([
      ['checkout', 'unknown'],
      ['login', 'pass'],
    ]);
    expect(readBack.counts).toEqual({ pass: 1, fail: 0, unknown: 1 });
  });

  it('不存在 / 已取消版本稳定拒绝且 revision 不变', () => {
    const svc = makeService('体验项目');
    const version = addVersion(svc);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const missing = catchDomainError(() =>
      buildExperienceProposalCommand(
        svc.state,
        { draft: validDraft('missing-version'), proposalId: 'proposal:3' },
        context(),
      ),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);

    svc.dispatch({ type: 'cancel_node', nodeId: version, reason: '这一版不做了' });
    const cancelledRevision = svc.revision;
    const cancelled = buildExperienceProposalCommand(
      svc.state,
      { draft: validDraft(version), proposalId: 'proposal:4' },
      context(),
    );
    expect(cancelled.ok).toBe(false);
    if (cancelled.ok) throw new Error('期望取消版本被拒绝');
    expect(cancelled.blocking).toBeGreaterThan(0);
    expect(svc.revision).toBe(cancelledRevision);
    expect(svc.state.events.some((event) => event.type === 'experience.recorded')).toBe(false);
  });

  it('版本归属稳定拒绝：重名要求 id，已删除版本不解析', () => {
    const svc = makeService('体验项目');
    const first = addVersion(svc, 'V1.0');
    addVersion(svc, 'V1.0');

    const duplicated = catchDomainError(() =>
      buildExperienceProposalCommand(
        svc.state,
        { draft: validDraft('V1.0'), proposalId: 'proposal:dup' },
        context(),
      ),
    );
    expect(duplicated.code).toBe('DUPLICATE');

    svc.dispatch({ type: 'delete_node', nodeId: first, reason: '删掉重来' });
    const deleted = catchDomainError(() =>
      buildExperienceProposalCommand(
        svc.state,
        { draft: validDraft(first), proposalId: 'proposal:deleted' },
        context(),
      ),
    );
    expect(deleted.code).toBe('NODE_NOT_FOUND');
    expect(deleted.details['deleted']).toBe(true);
  });

  it('基线过期抛 VERSION_CONFLICT 且不落库', () => {
    const svc = makeService('体验项目');
    const version = addVersion(svc);
    const eventCount = svc.state.events.length;
    const staleRevision = svc.state.project.revision - 1;

    const error = catchDomainError(() =>
      buildExperienceProposalCommand(
        svc.state,
        {
          draft: { ...validDraft(version), baselineRevision: staleRevision },
          proposalId: 'proposal:5',
        },
        context(),
      ),
    );

    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.details['baselineRevision']).toBe(staleRevision);
    expect(error.details['currentRevision']).toBe(svc.state.project.revision);
    expect(svc.state.events.length).toBe(eventCount);
  });
});
