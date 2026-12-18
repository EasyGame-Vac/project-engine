import { describe, expect, it } from 'vitest';
import {
  DRAFT_CONTEXT_RULES,
  DRAFT_CONTEXT_SCHEMA_VERSION,
  DomainError,
  buildDraftContext,
  buildScope,
  parseVersionDraft,
  type Command,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type RecordScopeCommand = Extract<Command, { type: 'record_scope_change' }>;
type RecordRequirementCommand = Extract<Command, { type: 'record_requirement' }>;

function recordRequirement(
  svc: ProjectService,
  versionId: string,
  kind: RecordRequirementCommand['kind'],
  text: string,
  supersedes: string[] = [],
): string {
  return svc.dispatch({
    type: 'record_requirement',
    versionId,
    kind,
    text,
    ...(supersedes.length === 0 ? {} : { supersedes }),
    ...(kind === 'assumption' ? { falsify: `如果「${text}」不成立则推翻` } : {}),
  })[0]!.payload['requirementId'] as string;
}

function addVersion(svc: ProjectService, name: string, delivery: string): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function addGoal(svc: ProjectService, versionId: string, name: string): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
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
    promise: svc.state.versions[versionId]?.description ?? '',
    clauses,
    supportGoals: [],
    reason: '核对版本交付与目标映射',
  });
}

function recordScope(
  svc: ProjectService,
  versionId: string,
  overrides: Partial<RecordScopeCommand>,
): void {
  svc.dispatch({
    type: 'record_scope_change',
    versionId,
    targetKind: 'clause',
    targetId: 'clause-1',
    targetSnapshot: '第一条子句',
    resolution: 'keep',
    reason: '有意的范围调整',
    ...overrides,
  });
}

describe('草案上下文 draft-context/v1', () => {
  it('无对账时只有 delivery 伪子句，骨架合法且不产生事件、不改 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1', '交付可玩的一版');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '玩家能完成一局',
    });
    addNode(svc, version, '登录');
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const context = buildDraftContext(svc.state, version, { generatedAt: GENERATED_AT });

    expect(context.schemaVersion).toBe(DRAFT_CONTEXT_SCHEMA_VERSION);
    expect(context.generatedAt).toBe(GENERATED_AT);
    expect(context.baseRevision).toBe(revision);
    expect(context.version).toMatchObject({
      id: version,
      name: 'V0.1',
      delivery: '交付可玩的一版',
      expectation: '玩家能完成一局',
    });
    expect(context.expectation).toBe('玩家能完成一局');
    expect(context.clauses).toEqual([
      {
        key: 'delivery',
        text: '交付可玩的一版',
        source: 'delivery',
        goalIds: [],
        goals: [],
        covered: false,
        explained: false,
        decision: null,
        invalidDecision: null,
        note: null,
      },
    ]);
    expect(context.versionQa).toEqual([]);
    expect(context.requirements).toEqual([]);
    expect(context.truncation.clauses).toMatchObject({ total: 1, kept: 1, truncated: false });
    expect(context.truncation.requirements).toMatchObject({
      total: 0,
      kept: 0,
      truncated: false,
    });

    const skeleton = parseVersionDraft(context.skeleton);
    expect(skeleton.version).toBe(version);
    expect(skeleton.goals).toEqual([]);
    expect(skeleton.systems).toEqual([]);
    expect(skeleton.items).toEqual([]);
    expect(skeleton.delivery).toBeNull();
    expect(skeleton.expectation).toBeNull();
    expect(context.tree.version).toBe(version);
    expect(context.rules).toEqual(DRAFT_CONTEXT_RULES);
    expect(context.outputContract.schemaVersion).toBe('version-draft/v1');
    expect(context.outputContract.order).toEqual(['check', 'diff', 'apply']);

    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('有对账时子句与 scope/v1 一致，并带有效 / 失效决定结论', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.2', '这一版交付范围');
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');
    recordAlignment(svc, version, [
      { key: 'c2', text: '未覆盖子句', goalIds: [] },
      { key: 'c1', text: '覆盖子句', goalIds: [goalA] },
    ]);
    recordScope(svc, version, {
      targetId: 'c2',
      targetSnapshot: '未覆盖子句',
      resolution: 'defer',
      reason: '下版再做',
    });
    recordScope(svc, version, {
      targetId: 'c1',
      targetSnapshot: '覆盖子句',
      resolution: 'keep',
      reason: '当时有效',
    });
    // 新对账改了 c1 文本：旧决定仍展示，但只进 invalidResolution。
    recordAlignment(svc, version, [
      { key: 'c2', text: '未覆盖子句', goalIds: [] },
      { key: 'c1', text: '覆盖子句（改）', goalIds: [goalA] },
    ]);

    const context = buildDraftContext(svc.state, version, { generatedAt: GENERATED_AT });
    const scope = buildScope(svc.state, version, { generatedAt: GENERATED_AT });

    expect(context.clauses.map((clause) => ({ key: clause.key, text: clause.text }))).toEqual(
      scope.clauses.map((clause) => ({ key: clause.key, text: clause.text })),
    );
    expect(context.clauses.every((clause) => !('source' in clause))).toBe(true);
    expect(context.clauses[0]).toMatchObject({
      key: 'c1',
      covered: true,
      explained: true,
      decision: null,
      invalidDecision: { resolution: 'keep' },
    });
    expect(context.clauses[1]).toMatchObject({
      key: 'c2',
      covered: false,
      explained: true,
      decision: { resolution: 'defer' },
      invalidDecision: null,
    });
    expect(context.truncation.decisions).toMatchObject({ total: 2, kept: 2, truncated: false });
    expect(context.versionQa).toEqual([]);
    expect(goalB.length).toBeGreaterThan(0);
  });

  it('每节上限可收紧，截断显式标注且总数可解释', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.3', '上下文要能截断');
    const goalA = addGoal(svc, version, '目标 A');
    const goalB = addGoal(svc, version, '目标 B');
    addNode(svc, version, '事项 1');
    addNode(svc, version, '事项 2');
    addNode(svc, version, '事项 3');
    svc.dispatch({ type: 'record_conclusion', kind: 'note', text: '记忆 1', scope: 'project' });
    svc.dispatch({ type: 'record_conclusion', kind: 'note', text: '记忆 2', scope: 'project' });
    svc.dispatch({ type: 'record_conclusion', kind: 'note', text: '记忆 3', scope: 'project' });
    for (const question of ['问询 1', '问询 2', '问询 3']) {
      svc.dispatch({
        type: 'record_inquiry',
        scope: 'project',
        question,
        options: [{ label: '做' }, { label: '不做' }],
        blocking: false,
      });
    }
    recordAlignment(svc, version, [
      { key: 'c1', text: '第一条', goalIds: [goalA] },
      { key: 'c2', text: '第二条', goalIds: [goalB] },
      { key: 'c3', text: '第三条', goalIds: [] },
    ]);
    recordScope(svc, version, {
      targetId: 'c1',
      targetSnapshot: '第一条',
      resolution: 'keep',
      reason: '保留',
    });
    recordScope(svc, version, {
      targetId: 'c2',
      targetSnapshot: '第二条',
      resolution: 'replan',
      reason: '重排',
    });

    const context = buildDraftContext(svc.state, version, {
      generatedAt: GENERATED_AT,
      limits: { clauses: 1, items: 1, memory: 1, inquiries: 1, decisions: 1, versionQa: 1 },
    });

    expect(context.clauses).toHaveLength(1);
    expect(context.items).toHaveLength(1);
    expect(context.memory).toHaveLength(1);
    expect(context.inquiries).toHaveLength(1);
    expect(context.clauses[0]?.decision?.resolution).toBe('keep');
    expect(context.clauses.filter((clause) => clause.invalidDecision !== null)).toEqual([]);

    expect(context.truncation.clauses).toMatchObject({ total: 3, kept: 1, truncated: true });
    expect(context.truncation.items).toMatchObject({ total: 3, kept: 1, truncated: true });
    expect(context.truncation.memory).toMatchObject({ total: 3, kept: 1, truncated: true });
    expect(context.truncation.inquiries).toMatchObject({ total: 3, kept: 1, truncated: true });
    expect(context.truncation.decisions).toMatchObject({ total: 2, kept: 1, truncated: true });
  });

  it('活动论证按 problem / boundary / assumption 优先，固定上限并显式截断', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.8', '论证要进入拆解上下文');

    const oldEvidence = recordRequirement(svc, version, 'evidence', '旧证据');
    recordRequirement(svc, version, 'alternative', '备选方案');
    recordRequirement(svc, version, 'assumption', '玩家会读提示');
    recordRequirement(svc, version, 'boundary', '不处理离线');
    recordRequirement(svc, version, 'problem', '玩家不知道怎么开始');
    recordRequirement(svc, version, 'evidence', '新证据', [oldEvidence]);

    const full = buildDraftContext(svc.state, version, { generatedAt: GENERATED_AT });
    expect(full.requirements.map((entry) => entry.kind)).toEqual([
      'problem',
      'boundary',
      'assumption',
      'evidence',
      'alternative',
    ]);
    expect(full.requirements.every((entry) => entry.status === 'active')).toBe(true);
    expect(full.requirements.some((entry) => entry.text === '旧证据')).toBe(false);
    expect(full.truncation.requirements).toMatchObject({
      total: 5,
      kept: 5,
      truncated: false,
    });

    const capped = buildDraftContext(svc.state, version, {
      generatedAt: GENERATED_AT,
      limits: { requirements: 2 },
    });
    expect(capped.requirements.map((entry) => entry.kind)).toEqual(['problem', 'boundary']);
    expect(capped.truncation.requirements).toMatchObject({
      total: 5,
      kept: 2,
      limit: 2,
      truncated: true,
    });
  });

  it('同一 revision 连续输出完全一致', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.4', '稳定输出');
    addGoal(svc, version, '目标');
    addNode(svc, version, '事项');
    const revision = svc.revision;

    const first = buildDraftContext(svc.state, version, { generatedAt: GENERATED_AT });
    const second = buildDraftContext(svc.state, version, { generatedAt: GENERATED_AT });

    expect(second).toEqual(first);
    expect(svc.revision).toBe(revision);
  });

  it('版本 Q&A 只带已确认且属于当前版本的条目，缺省不伪造', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.5', 'Q&A 过滤');
    const other = addVersion(svc, 'V0.6', '另一个版本');
    const qa = [
      {
        id: 'qa-2',
        versionId: version,
        question: '后来确认',
        answer: '答案 2',
        confirmed: true,
        sortOrder: 2,
      },
      {
        id: 'qa-1',
        versionId: version,
        question: '先确认',
        answer: '答案 1',
        relatedRef: 'G1',
        confirmed: true,
        sortOrder: 1,
      },
      {
        id: 'qa-3',
        versionId: version,
        question: '讨论中',
        answer: '还不是结论',
        confirmed: false,
        sortOrder: 0,
      },
      {
        id: 'qa-4',
        versionId: other,
        question: '别的版本',
        answer: '不混入',
        confirmed: true,
        sortOrder: 0,
      },
    ];

    const context = buildDraftContext(svc.state, version, {
      generatedAt: GENERATED_AT,
      versionQa: qa,
    });
    expect(context.versionQa).toEqual([
      { id: 'qa-1', question: '先确认', answer: '答案 1', relatedRef: 'G1' },
      { id: 'qa-2', question: '后来确认', answer: '答案 2', relatedRef: '' },
    ]);
    expect(context.truncation.versionQa).toMatchObject({ total: 2, kept: 2, truncated: false });

    const withoutQa = buildDraftContext(svc.state, version, { generatedAt: GENERATED_AT });
    expect(withoutQa.versionQa).toEqual([]);
  });

  it('非法上限 fail fast', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.7', '非法上限');
    for (const limits of [{ items: 0 }, { memory: -1 }, { versionQa: 1.5 }, { requirements: 0 }]) {
      const error = catchDomainError(() =>
        buildDraftContext(svc.state, version, { generatedAt: GENERATED_AT, limits }),
      );
      expect(error).toBeInstanceOf(DomainError);
      expect(error.code).toBe('INVALID_ARGUMENT');
    }
  });
});
