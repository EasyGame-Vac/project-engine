import { describe, expect, it } from 'vitest';
import {
  MEMORY_DRAFT_SCHEMA_VERSION,
  MEMORY_REVIEW_HINT_CODES,
  MEMORY_REVIEW_HINT_SEVERITY,
  MEMORY_REVIEW_SCHEMA_VERSION,
  ProjectService,
  assertMemoryDraftEvidence,
  buildMemoryProposalCommand,
  buildMemoryReview,
  buildProjectMemory,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  memoryDraftCommands,
  parseMemoryDraft,
  projectAssumptions,
  type Command,
  type DomainEvent,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

/** 确定性命令上下文：同一输入重复构建得到同一提案。 */
function context(conclusionId?: string) {
  const base = createSequentialIds(1000);
  return createSystemContext({
    ids:
      conclusionId === undefined
        ? base
        : {
            next(prefix: string) {
              return prefix === 'conclusion' ? conclusionId : base.next(prefix);
            },
          },
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'memory-propose', type: 'agent' },
  });
}

function conclusionIdOf(events: readonly DomainEvent[]): string {
  const event = events.find((entry) => entry.type === 'conclusion.recorded');
  const id = event?.payload['conclusionId'];
  if (typeof id !== 'string') throw new Error('缺少 conclusion.recorded 事件');
  return id;
}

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

describe('记忆复核 memory-review/v1', () => {
  it('空项目：固定字段、显式空态与只读边界', () => {
    const svc = makeService();
    const review = buildMemoryReview(svc.state, {
      generatedAt: svc.state.project.updatedAt,
    });

    expect(review.schemaVersion).toBe(MEMORY_REVIEW_SCHEMA_VERSION);
    expect(review.projectId).toBe(svc.state.project.id);
    expect(review.revision).toBe(svc.revision);
    expect(review.filter).toEqual({ versionId: null, sinceRevision: null, limit: 50 });
    const creationRevisions = svc.state.events
      .filter((event) => event.projectId === svc.state.project.id)
      .map((event) => event.projectRevision);
    expect(review.window).toEqual({
      sinceRevision: null,
      fromRevision: Math.min(...creationRevisions),
      toRevision: svc.revision,
    });
    expect(review.counts).toEqual({
      conclusions: { total: 0, active: 0, superseded: 0, retracted: 0 },
      assumptions: { total: 0, open: 0, confirmed: 0, refuted: 0, retracted: 0 },
      events: svc.state.events.length,
    });
    expect(review.conclusions).toEqual([]);
    expect(review.assumptions).toEqual([]);
    expect(review.assumptionReviews).toEqual([]);
    expect(review.hints).toEqual([]);
    expect(review.events.length).toBe(svc.state.events.length);
    expect(review.truncation.events.truncated).toBe(false);
    expect(review.outputContract.schemaVersion).toBe(MEMORY_DRAFT_SCHEMA_VERSION);
    expect(review.boundary.readOnly).toBe(true);
    expect(review.boundary.writes).toEqual([]);
  });

  it('同一 revision 输出确定，且不修改 state', () => {
    const svc = makeService('复核项目');
    const itemId = addNode(svc, svc.rootId, '登录');
    svc.dispatch({ type: 'set_project_direction', expectation: '先做核心循环' });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '保留会话',
      scope: 'item',
      scopeId: itemId,
      reason: '已有实现',
    });
    const before = JSON.stringify(svc.state);
    const options = { generatedAt: svc.state.project.updatedAt };
    const first = buildMemoryReview(svc.state, options);
    const second = buildMemoryReview(svc.state, options);

    expect(second).toEqual(first);
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('窗口按 since 过滤事件，limit 显式截断且摘要仍统计全量', () => {
    const svc = makeService('窗口项目');
    const itemId = addNode(svc, svc.rootId, '登录');
    for (let index = 1; index <= 4; index += 1) {
      svc.dispatch({
        type: 'add_progress_record',
        nodeId: itemId,
        kind: 'implementation',
        content: `推进 ${index}`,
      });
    }
    const events = svc.state.events;
    const since = events[2]!.projectRevision;
    const review = buildMemoryReview(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      since,
      limit: 2,
    });

    const expectedTotal = events.filter(
      (event) => event.projectId === svc.state.project.id && event.projectRevision > since,
    ).length;
    expect(review.counts.events).toBe(expectedTotal);
    expect(review.events).toHaveLength(2);
    expect(review.events.every((event) => event.projectRevision > since)).toBe(true);
    expect(review.events[0]!.projectRevision).toBeGreaterThanOrEqual(
      review.events[1]!.projectRevision,
    );
    expect(review.truncation.events).toEqual({
      total: expectedTotal,
      kept: 2,
      limit: 2,
      truncated: expectedTotal > 2,
    });
    expect(review.eventCounts.reduce((sum, entry) => sum + entry.count, 0)).toBe(expectedTotal);
    expect(review.window.sinceRevision).toBe(since);
  });

  it('--version 只过滤结论与假设：项目级始终保留，其它版本不串入', () => {
    const svc = makeService('版本项目');
    const versionA = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const versionB = addNode(svc, svc.rootId, 'V2.0', { type: 'version' });
    const itemA = addNode(svc, versionA, 'A 事项');
    const itemB = addNode(svc, versionB, 'B 事项');
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'assumption',
      text: 'A 的假设',
      scope: 'item',
      scopeId: itemA,
    });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'assumption',
      text: 'B 的假设',
      scope: 'item',
      scopeId: itemB,
    });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: '项目级笔记',
      scope: 'project',
    });

    const review = buildMemoryReview(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      version: 'V1.0',
    });

    expect(review.filter.versionId).toBe(versionA);
    expect(review.assumptions.map((entry) => entry.text)).toEqual(['A 的假设']);
    expect(review.conclusions.map((entry) => entry.text)).toContain('项目级笔记');
    expect(review.conclusions.map((entry) => entry.text)).not.toContain('B 的假设');
  });

  it('启发式提示：版本已结束 / 开放假设 / 被推翻假设 / 重复文本，顺序与严重度固定', () => {
    const svc = makeService('提示项目');
    const versionId = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const itemId = addNode(svc, versionId, '登录');
    const versionConclusion = conclusionIdOf(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'note',
        text: '版本内的有效结论',
        scope: 'item',
        scopeId: itemId,
      }),
    );
    const openAssumption = conclusionIdOf(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'assumption',
        text: '尚未审查的假设',
        scope: 'item',
        scopeId: itemId,
      }),
    );
    const refutedAssumption = conclusionIdOf(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'assumption',
        text: '已被推翻的假设',
        scope: 'item',
        scopeId: itemId,
      }),
    );
    svc.dispatch({
      type: 'record_assumption_review',
      conclusionId: refutedAssumption,
      status: 'refuted',
      reason: '反例',
    });
    const duplicateA = conclusionIdOf(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'note',
        text: '重复  文本',
        scope: 'project',
      }),
    );
    const duplicateB = conclusionIdOf(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'note',
        text: '重复 文本',
        scope: 'project',
      }),
    );
    // 版本进入终态后，挂在它下面的有效结论 / 假设仍然存在。
    svc.dispatch({ type: 'cancel_node', nodeId: versionId, reason: '版本结束' });

    const review = buildMemoryReview(svc.state, {
      generatedAt: svc.state.project.updatedAt,
    });

    expect(MEMORY_REVIEW_HINT_CODES.map((code) => MEMORY_REVIEW_HINT_SEVERITY[code])).toEqual([
      'attention',
      'info',
      'attention',
      'attention',
      'info',
    ]);
    expect(review.hints.map((hint) => hint.code)).toEqual([
      'version_terminal_entry_active',
      'assumption_open',
      'assumption_refuted_active',
      'duplicate_normalized_text',
    ]);
    for (const hint of review.hints) {
      expect(hint.heuristic).toBe(true);
      expect(hint.severity).toBe(MEMORY_REVIEW_HINT_SEVERITY[hint.code]);
      expect(hint.closeHint.length).toBeGreaterThan(0);
    }
    expect(review.hints[0]!.refs).toEqual(
      [versionId, versionConclusion, openAssumption, refutedAssumption].sort(),
    );
    expect(review.hints[1]!.refs).toEqual([openAssumption]);
    expect(review.hints[2]!.refs).toEqual([refutedAssumption]);
    expect(review.hints[3]!.refs).toEqual([duplicateA, duplicateB].sort());
  });

  it('来源 revision 早于窗口且无后续引用：给出提示；窗口覆盖来源时不提示', () => {
    const svc = makeService('窗口提示项目');
    const early = conclusionIdOf(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'note',
        text: '窗口之前的结论',
        scope: 'project',
      }),
    );
    addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const since = svc.revision;

    const review = buildMemoryReview(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      since,
    });
    const stale = review.hints.filter(
      (hint) => hint.code === 'source_before_window_unreferenced',
    );
    expect(stale.map((hint) => hint.refs)).toContainEqual([early]);

    const covered = buildMemoryReview(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      since: 0,
    });
    expect(
      covered.hints.some((hint) => hint.code === 'source_before_window_unreferenced'),
    ).toBe(false);
  });

  it('假设分节：开放假设与最新审查分开，已撤回的不进入审查列表', () => {
    const svc = makeService('假设焦点项目');
    const open = conclusionIdOf(
      svc.dispatch({ type: 'record_conclusion', kind: 'assumption', text: '开放', scope: 'project' }),
    );
    const confirmed = conclusionIdOf(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'assumption',
        text: '已确认',
        scope: 'project',
      }),
    );
    svc.dispatch({
      type: 'record_assumption_review',
      conclusionId: confirmed,
      status: 'confirmed',
      reason: '验证通过',
    });
    const retracted = conclusionIdOf(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'assumption',
        text: '已撤回',
        scope: 'project',
      }),
    );
    svc.dispatch({
      type: 'retract_conclusion',
      conclusionId: retracted,
      reason: '不再需要',
    });

    const review = buildMemoryReview(svc.state, {
      generatedAt: svc.state.project.updatedAt,
    });
    expect(review.assumptions.map((entry) => entry.conclusionId)).toEqual([open]);
    expect(review.assumptionReviews.map((entry) => entry.conclusionId)).toEqual([confirmed]);
    expect(review.assumptionReviews[0]!.latestReview?.status).toBe('confirmed');
  });

  it('提示在同一 revision 稳定，且不改变任何记忆状态', () => {
    const svc = makeService('稳定项目');
    svc.dispatch({ type: 'record_conclusion', kind: 'note', text: '重复  文本', scope: 'project' });
    svc.dispatch({ type: 'record_conclusion', kind: 'note', text: '重复 文本', scope: 'project' });
    const beforeState = JSON.stringify(svc.state);
    const beforeMemory = buildProjectMemory(svc.state, {
      generatedAt: svc.state.project.updatedAt,
      status: 'all',
    });
    const options = { generatedAt: svc.state.project.updatedAt };
    const first = buildMemoryReview(svc.state, options);
    const second = buildMemoryReview(svc.state, options);

    expect(second).toEqual(first);
    expect(first.hints.length).toBeGreaterThan(0);
    expect(JSON.stringify(svc.state)).toBe(beforeState);
    expect(
      buildProjectMemory(svc.state, {
        generatedAt: svc.state.project.updatedAt,
        status: 'all',
      }),
    ).toEqual(beforeMemory);
  });

  it('非法 since / limit / version 直接失败', () => {
    const svc = makeService();
    for (const since of [-1, 1.5, svc.revision + 1]) {
      expect(
        catchDomainError(() =>
          buildMemoryReview(svc.state, { generatedAt: svc.state.project.updatedAt, since }),
        ).code,
      ).toBe('INVALID_ARGUMENT');
    }
    expect(
      catchDomainError(() =>
        buildMemoryReview(svc.state, { generatedAt: svc.state.project.updatedAt, limit: 0 }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        buildMemoryReview(svc.state, {
          generatedAt: svc.state.project.updatedAt,
          version: '不存在',
        }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
  });
});

describe('记忆草案 memory-draft/v1', () => {
  it('合法草案：三种操作解析、映射命令并追加 evidence 后缀', () => {
    const draft = parseMemoryDraft({
      schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
      proposalId: 'proposal:1',
      baselineRevision: 3,
      reason: '维护记忆',
      intent: '取代旧结论并审查假设',
      operations: [
        {
          type: 'record_conclusion',
          kind: 'decision',
          text: '新结论',
          scope: 'project',
          supersedes: ['conclusion-1'],
          reason: '补充判断',
          evidence: ['event-1'],
        },
        {
          type: 'retract_conclusion',
          conclusionId: 'conclusion-2',
          reason: '不再成立',
          evidence: ['event-2'],
        },
        {
          type: 'record_assumption_review',
          conclusionId: 'conclusion-3',
          status: 'refuted',
          reason: '被反例推翻',
          evidenceUri: 'https://example.test/evidence',
          evidence: ['event-3'],
        },
      ],
    });

    expect(draft.operations).toHaveLength(3);
    const commands = memoryDraftCommands(draft);
    expect(commands[0]).toMatchObject({
      type: 'record_conclusion',
      text: '新结论',
      supersedes: ['conclusion-1'],
      reason: '补充判断 [evidence: event-1]',
    });
    expect(commands[1]).toMatchObject({
      type: 'retract_conclusion',
      conclusionId: 'conclusion-2',
      reason: '不再成立 [evidence: event-2]',
    });
    expect(commands[2]).toMatchObject({
      type: 'record_assumption_review',
      conclusionId: 'conclusion-3',
      status: 'refuted',
      evidence: 'https://example.test/evidence',
      reason: '被反例推翻 [evidence: event-3]',
    });
  });

  it('结构错误：版本、未知字段、空操作、超限、空 evidence、空 reason、重复 id', () => {
    const base = {
      schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
      reason: '维护记忆',
      operations: [
        {
          type: 'retract_conclusion',
          conclusionId: 'conclusion-1',
          reason: '不再成立',
          evidence: ['event-1'],
        },
      ],
    };
    const cases: Array<[string, unknown, string]> = [
      ['schemaVersion 错误', { ...base, schemaVersion: 'memory-draft/v2' }, 'INVALID_ARGUMENT'],
      ['未知字段', { ...base, extra: true }, 'INVALID_ARGUMENT'],
      ['空操作', { ...base, operations: [] }, 'INVALID_ARGUMENT'],
      [
        '操作超限',
        {
          ...base,
          operations: Array.from({ length: 50 }, () => base.operations[0]),
        },
        'INVALID_ARGUMENT',
      ],
      [
        '空 evidence',
        { ...base, operations: [{ ...base.operations[0], evidence: [] }] },
        'INVALID_ARGUMENT',
      ],
      [
        '同一操作重复 evidence',
        { ...base, operations: [{ ...base.operations[0], evidence: ['event-1', 'event-1'] }] },
        'DUPLICATE',
      ],
      [
        '空 reason',
        { ...base, operations: [{ ...base.operations[0], reason: '   ' }] },
        'INVALID_ARGUMENT',
      ],
      [
        'project 范围带 scopeId',
        {
          ...base,
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: '笔记',
              scope: 'project',
              scopeId: 'x',
              reason: '原因',
              evidence: ['event-1'],
            },
          ],
        },
        'INVALID_ARGUMENT',
      ],
      [
        '非 project 范围缺 scopeId',
        {
          ...base,
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: '笔记',
              scope: 'item',
              reason: '原因',
              evidence: ['event-1'],
            },
          ],
        },
        'INVALID_ARGUMENT',
      ],
      [
        'supersedes 重复',
        {
          ...base,
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: '笔记',
              scope: 'project',
              supersedes: ['conclusion-1', 'conclusion-1'],
              reason: '原因',
              evidence: ['event-1'],
            },
          ],
        },
        'DUPLICATE',
      ],
    ];
    for (const [label, value, code] of cases) {
      expect(catchDomainError(() => parseMemoryDraft(value)).code, label).toBe(code);
    }
  });

  it('引用存在性：未知 eventId 与跨操作重复引用分别失败', () => {
    const svc = makeService('引用项目');
    svc.dispatch({ type: 'set_project_direction', expectation: '方向' });
    const eventId = svc.state.events[0]!.eventId;
    const draft = parseMemoryDraft({
      schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
      reason: '维护记忆',
      operations: [
        {
          type: 'retract_conclusion',
          conclusionId: 'conclusion-1',
          reason: '原因',
          evidence: [eventId],
        },
      ],
    });
    assertMemoryDraftEvidence(svc.state, draft);

    const unknown = parseMemoryDraft({
      ...draft,
      operations: [{ ...draft.operations[0], evidence: ['event:missing'] }],
    });
    expect(catchDomainError(() => assertMemoryDraftEvidence(svc.state, unknown)).code).toBe(
      'NODE_NOT_FOUND',
    );

    expect(
      catchDomainError(() =>
        parseMemoryDraft({
          ...draft,
          operations: [
            { ...draft.operations[0], evidence: [eventId] },
            { ...draft.operations[0], evidence: [eventId] },
          ],
        }),
      ).code,
    ).toBe('DUPLICATE');
    // 绕过 parse 的手工草案仍由 assertMemoryDraftEvidence 兜住。
    expect(
      catchDomainError(() =>
        assertMemoryDraftEvidence(svc.state, {
          ...draft,
          operations: [draft.operations[0]!, draft.operations[0]!],
        }),
      ).code,
    ).toBe('DUPLICATE');
  });

  it('baseline 过期：返回 VERSION_CONFLICT，不构造提案', () => {
    const svc = makeService('基线项目');
    svc.dispatch({ type: 'set_project_direction', expectation: '方向' });
    const draft = {
      schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
      proposalId: 'proposal:stale',
      baselineRevision: svc.revision - 1,
      reason: '维护记忆',
      operations: [
        {
          type: 'retract_conclusion',
          conclusionId: 'conclusion-1',
          reason: '原因',
          evidence: [svc.state.events[0]!.eventId],
        },
      ],
    };
    expect(catchDomainError(() => buildMemoryProposalCommand(svc.state, { draft }, context())).code).toBe(
      'VERSION_CONFLICT',
    );
  });

  it('目标不存在或非 active：命令层预演给出 blocking finding', () => {
    const svc = makeService('目标项目');
    const versionId = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const itemId = addNode(svc, versionId, '登录');
    svc.dispatch({ type: 'cancel_node', nodeId: itemId, reason: '方向调整' });
    const evidence = svc.state.events[0]!.eventId;

    const missing = buildMemoryProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          proposalId: 'proposal:missing',
          reason: '维护记忆',
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: '笔记',
              scope: 'version',
              scopeId: 'version:missing',
              reason: '原因',
              evidence: [evidence],
            },
          ],
        },
      },
      context(),
    );
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error('期望失败');
    expect(missing.findings.some((finding) => finding.code === 'simulation_failed')).toBe(true);

    const deletedItem = addNode(svc, versionId, '待删事项');
    svc.dispatch({ type: 'delete_node', nodeId: deletedItem, reason: '清理' });
    const deleted = buildMemoryProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          proposalId: 'proposal:deleted',
          reason: '维护记忆',
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: '笔记',
              scope: 'item',
              scopeId: deletedItem,
              reason: '原因',
              evidence: [evidence],
            },
          ],
        },
      },
      context(),
    );
    expect(deleted.ok).toBe(false);

    // 被取代目标必须 active：B 已取代 A，再取代 A 会被命令层拒绝。
    const first = svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: 'A',
      scope: 'project',
    });
    const firstId = conclusionIdOf(first);
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: 'B',
      scope: 'project',
      supersedes: [firstId],
    });
    const inactive = buildMemoryProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          proposalId: 'proposal:inactive',
          reason: '维护记忆',
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: 'C',
              scope: 'project',
              supersedes: [firstId],
              reason: '原因',
              evidence: [evidence],
            },
          ],
        },
      },
      context(),
    );
    expect(inactive.ok).toBe(false);
  });

  it('自引用与环：复用命令层检查，稳定失败', () => {
    const svc = makeService('环项目');
    const first = svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: 'A',
      scope: 'project',
    });
    const firstId = conclusionIdOf(first);
    const second = svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: 'B',
      scope: 'project',
      supersedes: [firstId],
    });
    const secondId = conclusionIdOf(second);
    const evidence = svc.state.events[0]!.eventId;

    // 强制新结论 id 等于被取代目标：自引用。
    const self = buildMemoryProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          proposalId: 'proposal:self',
          reason: '维护记忆',
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: 'C',
              scope: 'project',
              supersedes: [firstId],
              reason: '原因',
              evidence: [evidence],
            },
          ],
        },
      },
      context(firstId),
    );
    expect(self.ok).toBe(false);

    // 强制新结论 id 等于 B 的前驱：B → A 已存在，新边 A → B 成环。
    const cycle = buildMemoryProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          proposalId: 'proposal:cycle',
          reason: '维护记忆',
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: 'D',
              scope: 'project',
              supersedes: [secondId],
              reason: '原因',
              evidence: [evidence],
            },
          ],
        },
      },
      context(firstId),
    );
    expect(cycle.ok).toBe(false);
  });

  it('端到端：review → 草案 → propose → approve → apply → memory 读回', () => {
    const svc = makeService('演示项目');
    const versionId = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
    const itemId = addNode(svc, versionId, '登录');

    const oldEvents = svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '旧结论：登录用会话',
      scope: 'project',
      reason: '初始判断',
    });
    const oldId = conclusionIdOf(oldEvents);
    const assumptionEvents = svc.dispatch({
      type: 'record_conclusion',
      kind: 'assumption',
      text: '会话可以复用',
      scope: 'item',
      scopeId: itemId,
      reason: '暂定',
    });
    const assumptionId = conclusionIdOf(assumptionEvents);
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: itemId,
      kind: 'implementation',
      content: '实现登录',
      decisions: '保留会话',
    });

    const review = buildMemoryReview(svc.state, {
      generatedAt: svc.state.project.updatedAt,
    });
    expect(review.conclusions.some((entry) => entry.id === oldId)).toBe(true);
    expect(review.assumptions.map((entry) => entry.conclusionId)).toContain(assumptionId);

    const draft = {
      schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
      proposalId: 'proposal:demo',
      reason: '整理登录记忆',
      intent: '用新结论取代旧结论并审查假设',
      operations: [
        {
          type: 'record_conclusion',
          kind: 'decision',
          text: '新结论：登录改用短期令牌',
          scope: 'project',
          supersedes: [oldId],
          reason: '补充过期策略',
          evidence: [oldEvents[0]!.eventId],
        },
        {
          type: 'record_assumption_review',
          conclusionId: assumptionId,
          status: 'confirmed',
          reason: '实现验证可复用',
          evidence: [assumptionEvents[0]!.eventId],
        },
      ],
    };

    const before = svc.state;
    const built = buildMemoryProposalCommand(before, { draft }, context());
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案成功');
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toHaveLength(2);
    expect(svc.state).toBe(before);

    // 提案本身会成为一条 proposal_intent 记忆；这里只断言其余记忆事实不变。
    const settledMemory = (state: typeof before) =>
      buildProjectMemory(state, {
        generatedAt: state.project.updatedAt,
        status: 'all',
      }).entries.filter(
        (entry) => entry.kind !== 'proposal_intent' && entry.kind !== 'proposal_rejection',
      );
    const memoryBefore = settledMemory(before);
    const proposalEvents = svc.dispatch(built.command);
    expect(proposalEvents.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(settledMemory(svc.state)).toEqual(memoryBefore);
    expect(svc.state.items).toEqual(before.items);
    expect(svc.state.goals).toEqual(before.goals);
    expect(svc.state.versions).toEqual(before.versions);

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:demo',
      decision: 'approve',
    });
    const applied = applyProposal(svc, 'proposal:demo');

    const memoryAfter = buildProjectMemory(applied.state, {
      generatedAt: applied.state.project.updatedAt,
      status: 'all',
    });
    const created = memoryAfter.entries.find(
      (entry) => entry.text === '新结论：登录改用短期令牌',
    );
    expect(created?.status).toBe('active');
    const old = memoryAfter.entries.find((entry) => entry.id === oldId);
    expect(old?.status).toBe('superseded');
    expect(old?.supersededBy).toBe(created?.id);
    const assumption = projectAssumptions(applied.state).find(
      (entry) => entry.conclusionId === assumptionId,
    );
    expect(assumption?.status).toBe('confirmed');
    expect(assumption?.latestReview?.reason).toBe(
      '实现验证可复用 [evidence: ' + assumptionEvents[0]!.eventId + ']',
    );
  });
});
