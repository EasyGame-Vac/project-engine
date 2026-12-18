import { describe, expect, it } from 'vitest';
import {
  CAPTURE_CONTEXT_SCHEMA_VERSION,
  CAPTURE_DRAFT_SCHEMA_VERSION,
  CAPTURE_HINT_CODES,
  CAPTURE_RULES,
  CAPTURE_SECTION_COMMANDS,
  ProjectService,
  assertProposalApplicable,
  buildCaptureContext,
  buildCaptureProposalCommand,
  buildInquiries,
  buildProjectMemory,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  findProposal,
  parseCaptureDraft,
  projectChanges,
  projectProposals,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function addVersion(svc: ProjectService, name = 'V0.1', delivery = '这一版交付登录'): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
  svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  return id;
}

function addItem(svc: ProjectService, versionId: string, name = '登录'): string {
  return addNode(svc, versionId, name, { goal: '完成登录', status: 'in_progress' });
}

function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'capture-propose', type: 'agent' },
  });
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

function minimalDraft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: CAPTURE_DRAFT_SCHEMA_VERSION,
    item: 'item-1',
    reason: '收工整理',
    progress: { value: 0.5 },
    ...overrides,
  };
}

describe('收工上下文 capture-context/v1', () => {
  it('只读：同一 revision 输出完全一致、不产生事件、不改 revision', () => {
    const svc = makeService('收工项目');
    const version = addVersion(svc);
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '玩家能完成一次登录',
    });
    const item = addItem(svc, version);
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '开始实现登录',
      decisions: '沿用会话',
    });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: '登录复用现有会话',
      scope: 'project',
    });
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: item,
      question: '会话多久过期？',
      options: [{ label: '30 分钟' }, { label: '7 天' }],
      blocking: false,
    });
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'abcdef1',
      summary: '实现登录入口',
      files: [{ path: 'src/login.ts' }],
    });

    const before = JSON.stringify(svc.state);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const first = buildCaptureContext(svc.state, item, { generatedAt: GENERATED_AT });
    const second = buildCaptureContext(svc.state, '登录', { generatedAt: GENERATED_AT });

    expect(second).toEqual(first);
    expect(first.schemaVersion).toBe(CAPTURE_CONTEXT_SCHEMA_VERSION);
    expect(first.baseRevision).toBe(revision);
    expect(first.item).toMatchObject({ id: item, name: '登录', status: 'in_progress' });
    expect(first.progress.value).toBeNull();
    expect(first.acceptance).toMatchObject({ accepted: true, criteria: [] });
    expect(first.version).toMatchObject({
      id: version,
      promise: '这一版交付登录',
      expectation: '玩家能完成一次登录',
    });
    expect(first.window).toMatchObject({
      sinceRevision: 0,
      currentRevision: revision,
      changes: { total: 1, truncated: false },
      turns: { total: 0, truncated: false },
    });
    expect(first.window.changes.entries.map((entry) => entry.commit)).toEqual(['abcdef1']);
    expect(first.records.map((record) => record.content)).toContain('开始实现登录');
    expect(first.memory.entries.some((entry) => entry.text === '登录复用现有会话')).toBe(true);
    expect(first.inquiries.entries.map((entry) => entry.question)).toEqual(['会话多久过期？']);
    expect(first.rules).toEqual(CAPTURE_RULES);
    expect(first.outputContract.sections).toEqual([
      'progress',
      'record',
      'changes',
      'conclusions',
      'inquiries',
    ]);
    expect(first.outputContract.commands).toEqual(CAPTURE_SECTION_COMMANDS);

    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('零事件事项：窗口为空、记录为空、不伪造进度或验收', () => {
    const svc = makeService('空事项项目');
    const version = addVersion(svc);
    const item = addItem(svc, version);

    const context = buildCaptureContext(svc.state, item, { generatedAt: GENERATED_AT });

    expect(context.progress.value).toBeNull();
    expect(context.acceptance.criteria).toEqual([]);
    expect(context.window.changes).toEqual({ entries: [], total: 0, truncated: false });
    expect(context.window.turns).toEqual({ entries: [], total: 0, truncated: false });
    expect(context.records).toEqual([]);
    expect(context.inquiries.entries).toEqual([]);
  });

  it('since 窗口按 revision 过滤改动与回合，并显式标注截断', () => {
    const svc = makeService('窗口项目');
    const version = addVersion(svc);
    const item = addItem(svc, version);
    const roundStart = svc.revision;
    const planned = new ProjectService(svc.state, {
      context: {
        ids: createSequentialIds(9000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'agent', type: 'agent' },
        plan: { id: `work:${item}:${roundStart}`, reason: '本回合' },
      },
    });
    planned.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '回合内推进',
    });
    planned.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'abcdef1',
      summary: '第一次改动',
      files: [{ path: 'a.ts' }],
    });
    planned.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'abcdef2',
      summary: '第二次改动',
      files: [{ path: 'b.ts' }],
    });

    const inWindow = buildCaptureContext(planned.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: roundStart,
      limit: 1,
    });
    expect(inWindow.window.sinceRevision).toBe(roundStart);
    expect(inWindow.window.turns.total).toBe(1);
    expect(inWindow.window.turns.entries[0]).toMatchObject({
      revision: roundStart,
      workPlanId: `work:${item}:${roundStart}`,
      handoff: 'pending',
    });
    expect(inWindow.window.changes.total).toBe(2);
    expect(inWindow.window.changes.entries).toHaveLength(1);
    expect(inWindow.window.changes.truncated).toBe(true);
    expect(inWindow.window.changes.entries[0]!.commit).toBe('abcdef2');

    const afterWindow = buildCaptureContext(planned.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: planned.state.project.revision,
    });
    expect(afterWindow.window.changes).toEqual({ entries: [], total: 0, truncated: false });
    expect(afterWindow.window.turns).toEqual({ entries: [], total: 0, truncated: false });
  });

  it('非法的 limit / since 直接拒绝', () => {
    const svc = makeService('参数项目');
    const item = addItem(svc, addVersion(svc));
    for (const options of [{ limit: 0 }, { limit: 1.5 }]) {
      const error = catchDomainError(() =>
        buildCaptureContext(svc.state, item, { generatedAt: GENERATED_AT, ...options }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
    }
    const error = catchDomainError(() =>
      buildCaptureContext(svc.state, item, {
        generatedAt: GENERATED_AT,
        sinceRevision: svc.revision + 1,
      }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
  });
});

describe('收工草案 capture-draft/v1', () => {
  it('结构校验并补默认值：五节可省略、数组默认空、scope 默认 item', () => {
    const parsed = parseCaptureDraft(
      minimalDraft({
        conclusions: [{ kind: 'note', text: '一条说明' }],
        inquiries: [{ question: '做不做？', options: ['做', '不做'], blocking: false }],
      }),
    );

    expect(parsed.schemaVersion).toBe(CAPTURE_DRAFT_SCHEMA_VERSION);
    expect(parsed.item).toBe('item-1');
    expect(parsed.changes).toEqual([]);
    expect(parsed.conclusions[0]).toMatchObject({ scope: 'item', text: '一条说明' });
    expect(parsed.inquiries[0]).toMatchObject({
      scope: 'item',
      options: [{ label: '做' }, { label: '不做' }],
    });
  });

  it('未知字段、非法值、空草案稳定拒绝', () => {
    const cases: Array<[string, unknown]> = [
      ['未知顶层字段', minimalDraft({ extra: true })],
      ['未知节内字段', minimalDraft({ progress: { value: 0.5, extra: true } })],
      ['错误协议', minimalDraft({ schemaVersion: 'capture-draft/v2' })],
      ['缺少事项', minimalDraft({ item: undefined })],
      ['非法记录类型', minimalDraft({ record: { kind: 'other', content: 'x' } })],
      ['五节全空', minimalDraft({ progress: undefined })],
      ['project 范围不接受 scopeId', minimalDraft({ conclusions: [{ kind: 'note', text: 'x', scope: 'project', scopeId: 'item-1' }] })],
      ['问询缺少 blocking', minimalDraft({ inquiries: [{ question: 'q', options: ['a'] }] })],
    ];
    for (const [label, value] of cases) {
      const error = catchDomainError(() => parseCaptureDraft(value));
      expect(error.code, label).toBe('INVALID_ARGUMENT');
    }
  });

  it('不存在的事项稳定拒绝：不猜测目标', () => {
    const svc = makeService('引用项目');
    const draft = minimalDraft();

    const missing = catchDomainError(() =>
      buildCaptureProposalCommand(svc.state, { draft, proposalId: 'proposal-1' }, context()),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    const versionError = catchDomainError(() =>
      buildCaptureContext(svc.state, '不存在的版本', { generatedAt: GENERATED_AT }),
    );
    expect(versionError.code).toBe('NODE_NOT_FOUND');
  });
});

describe('capture propose 端到端', () => {
  it('合法草案只写一条 plan.proposed；批准并应用后才出现五类命令事件', () => {
    const svc = makeService('提案项目');
    const version = addVersion(svc);
    const item = addItem(svc, version);
    const draft = {
      schemaVersion: CAPTURE_DRAFT_SCHEMA_VERSION,
      item,
      reason: '收工整理本回合事实',
      intent: '把登录这一回合记下来',
      progress: { value: 0.5, reason: '完成一半' },
      record: {
        kind: 'implementation',
        content: '实现登录',
        outcome: '单测通过',
        decisions: '沿用会话',
      },
      changes: [
        {
          commit: 'ABCDEF1',
          summary: '实现登录',
          files: ['src/login.ts', { path: 'src/session.ts', status: 'added', additions: 10 }],
        },
      ],
      conclusions: [{ kind: 'decision', text: '登录沿用会话', reason: '已有基础设施' }],
      inquiries: [
        {
          question: '会话多久过期？',
          options: [{ label: '30 分钟' }, { label: '7 天', tradeoff: '更安全' }],
          recommendationIndex: 0,
          blocking: true,
        },
      ],
    };

    const before = JSON.stringify(svc.state);
    const built = buildCaptureProposalCommand(
      svc.state,
      { draft, proposalId: 'proposal-capture-1' },
      context(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案构建成功');

    expect(built.command.type).toBe('record_proposal');
    expect(built.commands.map((command) => command.type)).toEqual([
      'set_progress',
      'add_progress_record',
      'record_change',
      'record_conclusion',
      'record_inquiry',
    ]);
    // 构建提案本身不落库。
    expect(JSON.stringify(svc.state)).toBe(before);

    const revision = svc.revision;
    const events = svc.dispatch(built.command);
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('plan.proposed');
    expect(svc.revision).toBe(revision + 1);

    const proposal = findProposal(svc.state, 'proposal-capture-1');
    expect(proposal.status).toBe('proposed');
    expect(proposal.commands.map((command) => command.type)).toEqual([
      'set_progress',
      'add_progress_record',
      'record_change',
      'record_conclusion',
      'record_inquiry',
    ]);

    // 未批准不能应用。
    const refused = catchDomainError(() =>
      assertProposalApplicable(svc.state, proposal.proposalId),
    );
    expect(refused.code).toBe('INVALID_TRANSITION');

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: proposal.proposalId,
      decision: 'approve',
    });
    expect(projectProposals(svc.state)[0]!.status).toBe('approved');

    const eventCount = svc.state.events.length;
    const applied = applyProposal(svc, proposal.proposalId);
    const appliedTypes = applied.state.events
      .slice(eventCount)
      .map((event) => event.type);

    expect(appliedTypes).toEqual(
      expect.arrayContaining([
        'item.progress_changed',
        'progress_record.added',
        'change.recorded',
        'conclusion.recorded',
        'inquiry.recorded',
      ]),
    );
    expect(projectProposals(applied.state)[0]!.status).toBe('applied');

    // 读回：show / memory / inquiries 对应的事实。
    expect(applied.state.items[item]!.measuredProgress).toBe(0.5);
    expect(applied.state.progressRecords.some((record) => record.content === '实现登录')).toBe(
      true,
    );
    expect(projectChanges(applied.state).map((change) => change.commit)).toEqual(['abcdef1']);
    expect(
      buildProjectMemory(applied.state, { generatedAt: GENERATED_AT }).entries.some(
        (entry) => entry.text === '登录沿用会话',
      ),
    ).toBe(true);
    expect(
      buildInquiries(applied.state, { status: 'open', generatedAt: GENERATED_AT }).entries.some(
        (entry) => entry.question === '会话多久过期？',
      ),
    ).toBe(true);
  });

  it('baselineRevision 过期抛 VERSION_CONFLICT，不记录半成品提案', () => {
    const svc = makeService('基线项目');
    const item = addItem(svc, addVersion(svc));
    const revision = svc.revision;

    const error = catchDomainError(() =>
      buildCaptureProposalCommand(
        svc.state,
        { draft: minimalDraft({ item, baselineRevision: 0 }), proposalId: 'proposal-stale' },
        context(),
      ),
    );
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });
});

describe('收工守卫：上限、重复、归属与提示', () => {
  it('分节上限：changes / conclusions / inquiries 各最多 10 条', () => {
    const changes = Array.from({ length: 11 }, (_, index) => ({
      commit: `abcdef${index.toString(16)}`,
      summary: `改动 ${index}`,
      files: ['a.ts'],
    }));
    const conclusions = Array.from({ length: 11 }, (_, index) => ({
      kind: 'note',
      text: `结论 ${index}`,
    }));
    const inquiries = Array.from({ length: 11 }, (_, index) => ({
      question: `问题 ${index}？`,
      options: ['是'],
      blocking: false,
    }));
    const cases: Array<[string, unknown]> = [
      ['changes', minimalDraft({ changes })],
      ['conclusions', minimalDraft({ conclusions })],
      ['inquiries', minimalDraft({ inquiries })],
    ];
    for (const [label, draft] of cases) {
      const error = catchDomainError(() => parseCaptureDraft(draft));
      expect(error.code, label).toBe('INVALID_ARGUMENT');
    }
  });

  it('重复操作稳定拒绝：同一 commit / 同一结论 / 同一问询', () => {
    const svc = makeService('重复项目');
    const item = addItem(svc, addVersion(svc));
    const cases: Array<[string, unknown]> = [
      [
        '重复 commit',
        minimalDraft({
          item,
          progress: undefined,
          changes: [
            { commit: 'abcdef1', summary: '第一次', files: ['a.ts'] },
            { commit: 'ABCDEF1', summary: '第二次', files: ['b.ts'] },
          ],
        }),
      ],
      [
        '重复结论',
        minimalDraft({
          item,
          progress: undefined,
          conclusions: [
            { kind: 'note', text: '同一结论' },
            { kind: 'note', text: '同一结论' },
          ],
        }),
      ],
      [
        '重复问询',
        minimalDraft({
          item,
          progress: undefined,
          inquiries: [
            { question: '做不做？', options: ['做'], blocking: false },
            { question: '做不做？', options: ['不做'], blocking: false },
          ],
        }),
      ],
    ];
    for (const [label, draft] of cases) {
      const error = catchDomainError(() =>
        buildCaptureProposalCommand(
          svc.state,
          { draft, proposalId: `proposal-${label}` },
          context(),
        ),
      );
      expect(error.code, label).toBe('DUPLICATE');
    }
  });

  it('progress 只对叶子，结构层拦住 0–100 之外的值', () => {
    const svc = makeService('进度守卫项目');
    const version = addVersion(svc);
    const parent = addItem(svc, version, '父事项');
    const leaf = addNode(svc, parent, '子事项', { goal: '子目标' });

    const container = catchDomainError(() =>
      buildCaptureProposalCommand(
        svc.state,
        { draft: minimalDraft({ item: parent }), proposalId: 'proposal-container' },
        context(),
      ),
    );
    expect(container.code).toBe('INVARIANT_VIOLATION');

    for (const value of [-1, 101]) {
      const error = catchDomainError(() =>
        parseCaptureDraft(minimalDraft({ progress: { value } })),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
    }

    // 2 在结构层是 0–100 合法值；set_progress 的 0~1 范围由命令层给出 blocking finding。
    const outOfDomain = buildCaptureProposalCommand(
      svc.state,
      { draft: minimalDraft({ item: leaf, progress: { value: 2 } }), proposalId: 'proposal-range' },
      context(),
    );
    expect(outOfDomain.ok).toBe(false);
  });

  it('结论 / 问询的 scopeId 必须属于该事项或其版本', () => {
    const svc = makeService('归属守卫项目');
    const version = addVersion(svc);
    const item = addItem(svc, version);
    const otherVersion = addVersion(svc, 'V0.2');
    const otherItem = addItem(svc, otherVersion, '支付');

    const unrelatedItem = catchDomainError(() =>
      buildCaptureProposalCommand(
        svc.state,
        {
          draft: minimalDraft({
            item,
            progress: undefined,
            conclusions: [
              { kind: 'note', text: '越界结论', scope: 'item', scopeId: otherItem },
            ],
          }),
          proposalId: 'proposal-own-1',
        },
        context(),
      ),
    );
    expect(unrelatedItem.code).toBe('INVALID_ARGUMENT');

    const wrongVersion = catchDomainError(() =>
      buildCaptureProposalCommand(
        svc.state,
        {
          draft: minimalDraft({
            item,
            progress: undefined,
            inquiries: [
              {
                scope: 'version',
                scopeId: otherVersion,
                question: '越界问询？',
                options: ['是'],
                blocking: false,
              },
            ],
          }),
          proposalId: 'proposal-own-2',
        },
        context(),
      ),
    );
    expect(wrongVersion.code).toBe('INVALID_ARGUMENT');

    const owned = buildCaptureProposalCommand(
      svc.state,
      {
        draft: minimalDraft({
          item,
          progress: undefined,
          conclusions: [
            { kind: 'note', text: '版本内结论', scope: 'version', scopeId: version },
          ],
        }),
        proposalId: 'proposal-own-3',
      },
      context(),
    );
    expect(owned.ok).toBe(true);
  });

  it('supersedes 只能引用有效结论', () => {
    const svc = makeService('取代守卫项目');
    const item = addItem(svc, addVersion(svc));
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: '旧结论',
      scope: 'item',
      scopeId: item,
    });
    const oldId = buildProjectMemory(svc.state, { generatedAt: GENERATED_AT }).entries.find(
      (entry) => entry.text === '旧结论',
    )!.id;

    const missing = catchDomainError(() =>
      buildCaptureProposalCommand(
        svc.state,
        {
          draft: minimalDraft({
            item,
            progress: undefined,
            conclusions: [
              { kind: 'note', text: '新结论', supersedes: ['conclusion-missing'] },
            ],
          }),
          proposalId: 'proposal-sup-1',
        },
        context(),
      ),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: '替代结论',
      scope: 'item',
      scopeId: item,
      supersedes: [oldId],
    });
    const stale = catchDomainError(() =>
      buildCaptureProposalCommand(
        svc.state,
        {
          draft: minimalDraft({
            item,
            progress: undefined,
            conclusions: [{ kind: 'note', text: '再取代', supersedes: [oldId] }],
          }),
          proposalId: 'proposal-sup-2',
        },
        context(),
      ),
    );
    expect(stale.code).toBe('INVALID_ARGUMENT');
  });

  it('hints 固定 code 顺序，每条 heuristic: true 且带 closeHint；只提示不阻断', () => {
    const svc = makeService('提示守卫项目');
    const version = addVersion(svc);
    const item = addItem(svc, version);
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '登录可用',
      required: true,
    });
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: item,
      question: '会话多久过期？',
      options: [{ label: '30 分钟' }],
      blocking: true,
    });
    const roundStart = svc.revision;
    const planned = new ProjectService(svc.state, {
      context: {
        ids: createSequentialIds(9100),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'agent', type: 'agent' },
        plan: { id: `work:${item}:${roundStart}`, reason: '没有归档的回合' },
      },
    });
    planned.dispatch({
      type: 'update_node',
      nodeId: item,
      patch: { goal: '回合内只改说明' },
    });

    const capture = buildCaptureContext(planned.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: roundStart,
    });
    expect(capture.hints.map((hint) => hint.code)).toEqual([...CAPTURE_HINT_CODES]);
    for (const hint of capture.hints) {
      expect(hint.heuristic).toBe(true);
      expect(hint.closeHint.length).toBeGreaterThan(0);
    }
    expect(
      capture.hints.find((hint) => hint.code === 'progress_not_reported')!.refs,
    ).toEqual([item]);
    expect(capture.hints.find((hint) => hint.code === 'open_inquiry')!.refs.length).toBe(1);
    expect(
      capture.hints.find((hint) => hint.code === 'round_without_capture')!.refs,
    ).toEqual([`work:${item}:${roundStart}`]);

    // 提示不阻断：同一事项的合法草案仍然能构造提案。
    const built = buildCaptureProposalCommand(
      planned.state,
      {
        draft: minimalDraft({
          item,
          progress: { value: 0.5 },
          changes: [{ commit: 'abcdef1', summary: '改动', files: ['a.ts'] }],
        }),
        proposalId: 'proposal-with-hints',
      },
      context(),
    );
    expect(built.ok).toBe(true);
  });

  it('有改动、进度与归档命令时 hints 为空', () => {
    const svc = makeService('干净收工项目');
    const item = addItem(svc, addVersion(svc));
    const roundStart = svc.revision;
    const planned = new ProjectService(svc.state, {
      context: {
        ids: createSequentialIds(9200),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'agent', type: 'agent' },
        plan: { id: `work:${item}:${roundStart}`, reason: '有归档的回合' },
      },
    });
    planned.dispatch({ type: 'set_progress', nodeId: item, value: 0.4 });
    planned.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '完成一半',
    });
    planned.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'abcdef1',
      summary: '实现',
      files: [{ path: 'a.ts' }],
    });

    const capture = buildCaptureContext(planned.state, item, {
      generatedAt: GENERATED_AT,
      sinceRevision: roundStart,
    });
    expect(capture.hints).toEqual([]);
  });
});
