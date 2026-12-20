import { describe, expect, it } from 'vitest';
import {
  EXPERIENCE_COVER_GAP_CODES,
  EXPERIENCE_COVER_SCENARIO_LIMIT,
  EXPERIENCE_COVER_SCHEMA_VERSION,
  buildExperienceCoverage,
  type ExperienceCover,
  type ExperienceScenarioInput,
} from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Svc = ReturnType<typeof makeService>;

function addVersion(svc: Svc, name = 'V0.1'): string {
  const id = addNode(svc, svc.state.project.rootId, name, { type: 'version' });
  svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: '交付一版' } });
  return id;
}

function addItem(svc: Svc, parentId: string, name: string): string {
  return addNode(svc, parentId, name, { type: 'task' });
}

function addGoal(svc: Svc, versionId: string, name: string, itemIds: string[] = []): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
    itemIds,
  })[0]!.nodeId!;
}

function addCriterion(
  svc: Svc,
  itemId: string,
  description = '测试通过',
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

function recordObservation(
  svc: Svc,
  versionId: string,
  scenarioKey: string,
  outcome: 'pass' | 'fail' | 'unknown' = 'pass',
): void {
  svc.dispatch({
    type: 'record_experience',
    versionId,
    scenarioKey,
    title: `场景 ${scenarioKey}`,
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

function cover(svc: Svc, versionRef: string, scenarios: ExperienceScenarioInput[]): ExperienceCover {
  return buildExperienceCoverage(svc.state, versionRef, scenarios, { generatedAt: GENERATED_AT });
}

function scenarioOf(result: ExperienceCover, id: string) {
  const found = result.scenarios.find((entry) => entry.scenarioId === id);
  if (found === undefined) throw new Error(`场景不在覆盖里：${id}`);
  return found;
}

describe('体验覆盖 experience-cover/v1', () => {
  it('版本不存在 / 不唯一：固定错误码，不静默选一个', () => {
    const svc = makeService('覆盖项目');
    addVersion(svc, 'V0.1');

    const missing = catchDomainError(() => cover(svc, 'V9.9', []));
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addVersion(svc, 'V0.1');
    const duplicate = catchDomainError(() => cover(svc, 'V0.1', []));
    expect(duplicate.code).toBe('DUPLICATE');
  });

  it('没有场景：显式空数组与说明，不伪造覆盖', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const result = cover(svc, version, []);

    expect(result.schemaVersion).toBe(EXPERIENCE_COVER_SCHEMA_VERSION);
    expect(result.eventSourced).toBe(false);
    expect(result.scenarios).toEqual([]);
    expect(result.counts.scenarios).toBe(0);
    expect(result.counts.completeScenarios).toBe(0);
    expect(result.notes.some((note) => note.includes('没有体验场景'))).toBe(true);
    expect(result.boundary.gate).toContain('门禁');
  });

  it('全绿场景：目标 → 完成事项 → 必要条件 met → 观察 pass；只读且同 revision 稳定', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const item = addItem(svc, version, '登录页');
    const criterion = addCriterion(svc, item);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      criterionIds: [criterion],
      uri: 'test://login',
    });
    completeLeaf(svc, item);
    const goal = addGoal(svc, version, '登录目标', [item]);
    recordObservation(svc, version, 'sc-login', 'pass');

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const input = [scenario(version, { id: 'sc-login', title: '登录', goalIds: [goal] })];
    const first = cover(svc, version, input);
    const second = cover(svc, 'V0.1', input);

    expect(second).toEqual(first);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
    expect(first.baseRevision).toBe(revision);
    expect(first.generatedAt).toBe(GENERATED_AT);

    const entry = scenarioOf(first, 'sc-login');
    expect(entry.gaps).toEqual([]);
    expect(entry.coverage).toMatchObject({ complete: true, outcome: 'pass', experienced: true });
    expect(entry.latestObservation?.outcome).toBe('pass');
    expect(entry.items.map((view) => view.id)).toEqual([item]);
    expect(entry.items[0]?.unmetCriteria).toEqual([]);
    expect(first.counts.completeScenarios).toBe(1);
    expect(first.counts.byGap).toEqual(
      Object.fromEntries(EXPERIENCE_COVER_GAP_CODES.map((code) => [code, 0])),
    );
  });

  it('无目标且从未体验：gap 按固定顺序输出', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const entry = scenarioOf(
      cover(svc, version, [scenario(version, { id: 'sc-empty', title: '空场景' })]),
      'sc-empty',
    );
    expect(entry.gaps).toEqual(['scenario_no_goal', 'never_experienced']);
    expect(entry.coverage.complete).toBe(false);
  });

  it('目标缺失 / 目标无事项 / 事项未完成 / 条件未 met / 观察 fail / unknown 各自产出固定 code', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);

    const doneItem = addItem(svc, version, '已完成事项');
    const doneCriterion = addCriterion(svc, doneItem);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: doneItem,
      criterionIds: [doneCriterion],
      uri: 'test://done',
    });
    completeLeaf(svc, doneItem);

    const openItem = addItem(svc, version, '未完成事项');
    addCriterion(svc, openItem, '必要条件');

    const goalDone = addGoal(svc, version, '完成目标', [doneItem]);
    const goalOpen = addGoal(svc, version, '进行中目标', [openItem]);
    const goalEmpty = addGoal(svc, version, '空目标');

    recordObservation(svc, version, 'sc-missing-goal', 'pass');
    recordObservation(svc, version, 'sc-goal-empty', 'pass');
    recordObservation(svc, version, 'sc-item-open', 'pass');
    recordObservation(svc, version, 'sc-fail', 'fail');
    recordObservation(svc, version, 'sc-unknown', 'unknown');

    const result = cover(svc, version, [
      scenario(version, { id: 'sc-missing-goal', goalIds: ['goal-missing'] }),
      scenario(version, { id: 'sc-goal-empty', goalIds: [goalEmpty] }),
      scenario(version, { id: 'sc-item-open', goalIds: [goalOpen] }),
      scenario(version, { id: 'sc-fail', goalIds: [goalDone] }),
      scenario(version, { id: 'sc-unknown', goalIds: [goalDone] }),
      scenario(version, { id: 'sc-never', goalIds: [goalDone] }),
    ]);

    expect(scenarioOf(result, 'sc-missing-goal').gaps).toEqual(['scenario_goal_missing']);
    expect(scenarioOf(result, 'sc-goal-empty').gaps).toEqual(['goal_no_item']);
    expect(scenarioOf(result, 'sc-item-open').gaps).toEqual([
      'item_unfinished',
      'criterion_unmet',
    ]);
    expect(scenarioOf(result, 'sc-fail').gaps).toEqual(['failed_experience']);
    expect(scenarioOf(result, 'sc-unknown').gaps).toEqual(['unknown_experience']);
    expect(scenarioOf(result, 'sc-never').gaps).toEqual(['never_experienced']);
    expect(result.counts.byGap['scenario_goal_missing']).toBe(1);
    expect(result.counts.byGap['goal_no_item']).toBe(1);
    expect(result.counts.byGap['item_unfinished']).toBe(1);
    expect(result.counts.byGap['criterion_unmet']).toBe(1);
    expect(result.counts.byGap['failed_experience']).toBe(1);
    expect(result.counts.byGap['unknown_experience']).toBe(1);
    expect(result.counts.byGap['never_experienced']).toBe(1);
  });

  it('观察只按 scenarioKey === scenario.id 绑定；标题 / 前缀命中的观察单独列出', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const goal = addGoal(svc, version, '登录目标');
    recordObservation(svc, version, 'sc-login', 'pass');
    recordObservation(svc, version, 'login-page', 'fail');
    recordObservation(svc, version, 'sc-log', 'unknown');

    const result = cover(svc, version, [
      scenario(version, { id: 'sc-login', title: 'login-page', goalIds: [goal] }),
    ]);

    expect(scenarioOf(result, 'sc-login').latestObservation?.scenarioKey).toBe('sc-login');
    expect(result.unboundObservations.map((entry) => entry.scenarioKey)).toEqual([
      'login-page',
      'sc-log',
    ]);
    expect(result.counts.boundObservations).toBe(1);
    expect(result.counts.unboundObservations).toBe(2);
    expect(result.notes.some((note) => note.includes('不按标题或前缀猜测'))).toBe(true);
  });

  it('其他版本的场景被显式忽略，不混进当前版本', () => {
    const svc = makeService('覆盖项目');
    const v1 = addVersion(svc, 'V0.1');
    const v2 = addVersion(svc, 'V0.2');
    const result = cover(svc, v1, [scenario(v2, { id: 'sc-other' })]);

    expect(result.scenarios).toEqual([]);
    expect(result.counts.ignoredScenarios).toBe(1);
    expect(result.notes.some((note) => note.includes('其他版本'))).toBe(true);
  });

  it('超过上限时显式截断：计数按完整数据，详情按上限', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const many = Array.from({ length: EXPERIENCE_COVER_SCENARIO_LIMIT + 1 }, (_, index) =>
      scenario(version, {
        id: `sc-${String(index).padStart(3, '0')}`,
        title: `场景 ${index}`,
      }),
    );

    const result = cover(svc, version, many);

    expect(result.scenarios).toHaveLength(EXPERIENCE_COVER_SCENARIO_LIMIT);
    expect(result.counts.scenarios).toBe(EXPERIENCE_COVER_SCENARIO_LIMIT + 1);
    expect(result.truncation.truncated).toBe(true);
    expect(result.truncation.sections.find((section) => section.section === 'scenarios')).toMatchObject(
      { total: EXPERIENCE_COVER_SCENARIO_LIMIT + 1, kept: EXPERIENCE_COVER_SCENARIO_LIMIT, truncated: true },
    );
    expect(result.notes.some((note) => note.includes('截断'))).toBe(true);
  });

  it('坏场景与重复 id 显式拒绝，不静默跳过', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);

    const duplicate = catchDomainError(() =>
      cover(svc, version, [
        scenario(version, { id: 'sc-1' }),
        scenario(version, { id: 'sc-1' }),
      ]),
    );
    expect(duplicate.code).toBe('DUPLICATE');

    const invalid = catchDomainError(() =>
      cover(svc, version, [scenario(version, { id: ' ' })]),
    );
    expect(invalid.code).toBe('INVALID_ARGUMENT');
  });
});
