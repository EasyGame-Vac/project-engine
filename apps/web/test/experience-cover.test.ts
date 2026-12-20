import { describe, expect, it } from 'vitest';
import {
  DomainError,
  EXPERIENCE_COVER_GAP_CODES,
  ProjectService,
  buildExperienceCoverage,
  createSequentialIds,
  createSteppingClock,
  type ExperienceScenarioInput,
} from '@project-engine/core';
import {
  EXPERIENCE_COVER_GAP_LABEL,
  experienceCoverProjectionView,
  experienceCoverView,
} from '../src/pages/experience-cover';

/**
 * 体验覆盖展示测试：空态、分组与同源性。
 * 所有判定字段都用真实 core experience-cover/v1 对照：页面只转发，不重算。
 */

const FIXED_START = '2026-12-01T09:00:00.000Z';
const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T5 体验覆盖', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function createdId(events: ReturnType<ProjectService['dispatch']>): string {
  const event = events.find((entry) => entry.nodeId !== null);
  if (!event?.nodeId) throw new Error('缺少创建事件');
  return event.nodeId;
}

function addVersion(svc: ProjectService, name = 'V0.1'): string {
  const id = createdId(
    svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name, type: 'version' },
    }),
  );
  svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: '交付一版' } });
  return id;
}

function recordObservation(
  svc: ProjectService,
  versionId: string,
  scenarioKey: string,
  outcome: 'pass' | 'fail' | 'unknown' = 'pass',
  title = `场景 ${scenarioKey}`,
): void {
  svc.dispatch({
    type: 'record_experience',
    versionId,
    scenarioKey,
    title,
    expectation: '期望',
    description: '说明',
    outcome,
    reason: '测试',
  });
}

function scenario(
  versionId: string,
  overrides: Partial<ExperienceScenarioInput> = {},
): ExperienceScenarioInput {
  return { id: 'sc-1', versionId, title: '登录', ...overrides };
}

function view(
  svc: ProjectService,
  versionId: string,
  scenarios: ExperienceScenarioInput[],
  options: { limit?: number } = {},
) {
  return experienceCoverView(svc.state, versionId, scenarios, {
    generatedAt: GENERATED_AT,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
}

describe('体验覆盖展示：空态与计数', () => {
  it('空版本：场景 / 观察 / 未绑定 / 失败 / 缺口 / 问询都有显式空态，不伪造覆盖', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const built = view(svc, versionId, []);

    expect(built.scenarios).toEqual([]);
    expect(built.unboundObservations).toEqual([]);
    expect(built.failedObservations).toEqual([]);
    expect(built.counts.scenarios).toBe(0);
    expect(built.counts.completeScenarios).toBe(0);
    expect(built.empty).toEqual({
      scenarios: expect.stringContaining('还没有体验场景'),
      observations: expect.stringContaining('还没有体验观察'),
      unboundObservations: expect.stringContaining('没有未绑定观察'),
      failedObservations: '没有失败观察。',
      gaps: '没有覆盖缺口。',
      clauses: '没有承诺子句。',
      inquiries: '没有未答问询。',
    });
    expect(built.summaryLines[0]).toContain(built.schemaVersion);
    expect(built.summaryLines[0]).toContain(`revision ${built.baseRevision}`);
    expect(built.gapCounts.map((entry) => entry.code)).toEqual([...EXPERIENCE_COVER_GAP_CODES]);
    expect(built.gapCounts.every((entry) => entry.count === 0)).toBe(true);
    expect(built.gapCounts.map((entry) => entry.label)).toEqual(
      EXPERIENCE_COVER_GAP_CODES.map((code) => EXPERIENCE_COVER_GAP_LABEL[code]),
    );

    // 只读：不写 state、不产生事件、不推进 revision。
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('没有场景但有观察：观察不丢，场景空态照常说明', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordObservation(svc, versionId, 'orphan', 'fail');

    const built = view(svc, versionId, []);

    expect(built.empty.scenarios).toContain('还没有体验场景');
    expect(built.empty.observations).toBeNull();
    expect(built.empty.unboundObservations).toBeNull();
    expect(built.unboundObservations.map((entry) => entry.scenarioKey)).toEqual(['orphan']);
    expect(built.empty.failedObservations).toContain('失败观察 1 条');
    expect(built.failedObservations.map((entry) => entry.source)).toEqual(['未绑定']);
  });
});

describe('体验覆盖展示：按场景分组', () => {
  it('无目标、无观察的场景：gap 顺序与 closeHint 来自 core，观察显式为空', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const built = view(svc, versionId, [scenario(versionId, { id: 'sc-empty', title: '空场景' })]);

    const entry = built.scenarios[0]!;
    expect(entry.complete).toBe(false);
    expect(entry.gaps.map((gap) => gap.code)).toEqual(['scenario_no_goal', 'never_experienced']);
    expect(entry.gaps.every((gap) => gap.heuristic && gap.closeHint.length > 0)).toBe(true);
    expect(entry.gaps[0]?.refsText).toContain('sc-empty');
    expect(entry.observation).toBeNull();
    expect(entry.observationEmptyText).toContain('没有确定绑定的观察');
    expect(entry.titleCandidates).toEqual([]);
    expect(entry.gapEmptyText).toBeNull();
    expect(entry.coverageLine).toContain('缺口 2');
  });

  it('观察按 scenarioKey === 场景 id 绑定；唯一标题只列为候选，未绑定单列', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordObservation(svc, versionId, 'sc-login', 'pass');
    recordObservation(svc, versionId, 'login-page', 'fail');
    recordObservation(svc, versionId, 'sc-log', 'unknown');

    const built = view(svc, versionId, [
      scenario(versionId, { id: 'sc-login', title: 'login-page' }),
    ]);

    const entry = built.scenarios[0]!;
    expect(entry.observation?.scenarioKey).toBe('sc-login');
    expect(entry.observation?.outcome).toBe('pass');
    expect(entry.titleCandidates.map((candidate) => candidate.observation.scenarioKey)).toEqual([
      'login-page',
    ]);
    expect(entry.titleCandidates[0]?.bindingLabel).toContain('不是绑定');
    expect(built.unboundObservations.map((entry) => entry.scenarioKey)).toEqual(['sc-log']);
    expect(built.counts.boundObservations).toBe(1);
    expect(built.counts.titleCandidates).toBe(1);
    expect(built.counts.unboundObservations).toBe(1);
    expect(built.failedObservations.map((entry) => [
      entry.observation.scenarioKey,
      entry.source,
    ])).toEqual([['login-page', '标题候选']]);
  });

  it('绑定的失败观察与未知观察：outcome 原样展示，不按通过处理', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordObservation(svc, versionId, 'sc-fail', 'fail');
    recordObservation(svc, versionId, 'sc-unknown', 'unknown');

    const built = view(svc, versionId, [
      scenario(versionId, { id: 'sc-fail' }),
      scenario(versionId, { id: 'sc-unknown' }),
    ]);

    const failed = built.scenarios.find((entry) => entry.scenarioId === 'sc-fail')!;
    const unknown = built.scenarios.find((entry) => entry.scenarioId === 'sc-unknown')!;
    expect(failed.observation?.outcome).toBe('fail');
    expect(failed.observation?.outcomeLabel).toBe('失败');
    expect(unknown.observation?.outcome).toBe('unknown');
    expect(unknown.observation?.outcomeLabel).toBe('未知');
    expect(failed.gaps.map((gap) => gap.code)).toContain('failed_experience');
    expect(unknown.gaps.map((gap) => gap.code)).toContain('unknown_experience');
    expect(built.failedObservations.map((entry) => entry.source)).toEqual([
      '场景绑定',
      // 标题候选 / 未绑定都没有，未知观察不算失败。
    ]);
    expect(built.empty.failedObservations).toContain('失败观察 1 条');
  });

  it('截断显式说明：limit 收紧后仍是 core 的 total / kept / limit', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordObservation(svc, versionId, 'orphan-1');
    recordObservation(svc, versionId, 'orphan-2');

    const built = view(
      svc,
      versionId,
      [
        scenario(versionId, { id: 'sc-1', title: '场景一' }),
        scenario(versionId, { id: 'sc-2', title: '场景二' }),
      ],
      { limit: 1 },
    );

    expect(built.scenarios).toHaveLength(1);
    expect(built.counts.scenarios).toBe(2);
    expect(built.unboundObservations).toHaveLength(1);
    expect(built.counts.unboundObservations).toBe(2);
    expect(built.truncationLines.length).toBeGreaterThan(0);
    expect(built.truncationLines.join('\n')).toContain('上限 1');
  });
});

describe('体验覆盖展示：同一投影，只转发不重算', () => {
  it('视图字段与直接调用 core buildExperienceCoverage 完全一致，且不改投影', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordObservation(svc, versionId, 'sc-login', 'fail');
    recordObservation(svc, versionId, 'orphan', 'unknown');
    const scenarios = [scenario(versionId, { id: 'sc-login', title: '登录' })];

    const core = buildExperienceCoverage(svc.state, versionId, scenarios, {
      generatedAt: GENERATED_AT,
    });
    const snapshot = JSON.stringify(core);
    const built = experienceCoverProjectionView(core);

    expect(JSON.stringify(core)).toBe(snapshot);
    expect(built.counts).toEqual(core.counts);
    expect(built.baseRevision).toBe(core.baseRevision);
    expect(built.schemaVersion).toBe(core.schemaVersion);
    expect(built.scenarios.map((entry) => entry.scenarioId)).toEqual(
      core.scenarios.map((entry) => entry.scenarioId),
    );
    expect(built.scenarios[0]?.gaps.map((gap) => gap.code)).toEqual(core.scenarios[0]?.gaps);
    expect(built.scenarios[0]?.complete).toBe(core.scenarios[0]?.coverage.complete);
    expect(built.unboundObservations.map((entry) => entry.scenarioKey)).toEqual(
      core.unboundObservations.map((entry) => entry.scenarioKey),
    );
    expect(built.notes).toEqual(core.notes);
    expect(built.gateText).toBe(core.boundary.gate);
  });

  it('版本不存在时 Fail Fast：抛 DomainError，不返回空覆盖', () => {
    const svc = makeService();
    addVersion(svc);

    let caught: unknown = null;
    try {
      view(svc, 'V9.9', []);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainError);
    expect((caught as DomainError).code).toBe('NODE_NOT_FOUND');
  });
});
