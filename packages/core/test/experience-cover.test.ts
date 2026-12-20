import { describe, expect, it } from 'vitest';
import {
  EXPERIENCE_COVER_GAP_CODES,
  EXPERIENCE_COVER_GAP_HINTS,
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

function recordCheck(
  svc: Svc,
  itemId: string,
  criterionId: string,
  exitCode = 0,
  command = 'pnpm test',
): void {
  svc.dispatch({
    type: 'record_check',
    nodeId: itemId,
    criterionId,
    command,
    exitCode,
  });
}

function recordAlignment(
  svc: Svc,
  versionId: string,
  clauses: { key: string; text: string; goalIds: string[] }[],
): void {
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses,
    supportGoals: [],
    reason: '对账测试',
  });
}

function recordInquiry(svc: Svc, versionId: string, question: string): string {
  const event = svc.dispatch({
    type: 'record_inquiry',
    scope: 'version',
    scopeId: versionId,
    question,
    options: [{ label: '是' }, { label: '否' }],
    blocking: false,
  })[0]!;
  return event.payload['inquiryId'] as string;
}

function scenario(
  versionId: string,
  overrides: Partial<ExperienceScenarioInput> = {},
): ExperienceScenarioInput {
  return { id: 'sc-1', versionId, title: '登录', ...overrides };
}

function cover(
  svc: Svc,
  versionRef: string,
  scenarios: ExperienceScenarioInput[],
  options: { limit?: number } = {},
): ExperienceCover {
  return buildExperienceCoverage(svc.state, versionRef, scenarios, {
    generatedAt: GENERATED_AT,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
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
      'evidence_missing',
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
    expect(result.counts.byGap['evidence_missing']).toBe(1);
  });

  it('观察只按 scenarioKey === scenario.id 确定绑定；唯一标题只列为启发式候选，前缀不绑定', () => {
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
    expect(result.unboundObservations.map((entry) => entry.scenarioKey)).toEqual(['sc-log']);
    expect(
      scenarioOf(result, 'sc-login').titleCandidates.map((candidate) => [
        candidate.observation.scenarioKey,
        candidate.binding,
        candidate.heuristic,
      ]),
    ).toEqual([['login-page', 'unique_title', true]]);
    expect(result.counts.boundObservations).toBe(1);
    expect(result.counts.titleCandidates).toBe(1);
    expect(result.counts.unboundObservations).toBe(1);
    expect(result.notes.some((note) => note.includes('不按前缀或相似度猜测'))).toBe(true);
  });

  it('同版本标题不唯一：不列为候选，也不按前缀猜测', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    recordObservation(svc, version, 'login', 'pass');

    const result = cover(svc, version, [
      scenario(version, { id: 'sc-a', title: 'login' }),
      scenario(version, { id: 'sc-b', title: 'login' }),
    ]);

    expect(result.counts.titleCandidates).toBe(0);
    expect(result.unboundObservations.map((entry) => entry.scenarioKey)).toEqual(['login']);
    expect(scenarioOf(result, 'sc-a').titleCandidates).toEqual([]);
    expect(scenarioOf(result, 'sc-b').titleCandidates).toEqual([]);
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

  it('条件与检查：无证据保持缺失、无检查保持 unknown；fail / stale 来自 projectChecks', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const item = addItem(svc, version, '登录页');
    const criterion = addCriterion(svc, item);
    const goal = addGoal(svc, version, '登录目标', [item]);
    recordObservation(svc, version, 'sc-login', 'pass');
    const input = [scenario(version, { id: 'sc-login', goalIds: [goal] })];

    const noCheck = scenarioOf(cover(svc, version, input), 'sc-login');
    expect(noCheck.gaps).toEqual(['item_unfinished', 'criterion_unmet', 'evidence_missing']);
    expect(noCheck.checks).toHaveLength(1);
    expect(noCheck.checks[0]).toMatchObject({
      criterionId: criterion,
      outcome: 'none',
      evidenceCount: 0,
    });
    // 没有检查就是未知，绝不按通过。
    expect(noCheck.checks[0]!.outcome).not.toBe('pass');

    recordCheck(svc, item, criterion, 1, 'false');
    const failed = scenarioOf(cover(svc, version, input), 'sc-login');
    expect(failed.gaps).toEqual([
      'item_unfinished',
      'criterion_unmet',
      'evidence_missing',
      'check_failed',
    ]);
    expect(failed.checks[0]).toMatchObject({
      outcome: 'fail',
      exitCode: 1,
      command: 'false',
    });

    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId: criterion,
      description: '新口径',
    });
    const stale = scenarioOf(cover(svc, version, input), 'sc-login');
    expect(stale.gaps).toEqual([
      'item_unfinished',
      'criterion_unmet',
      'evidence_missing',
      'check_stale',
    ]);
    expect(stale.checks[0]?.outcome).toBe('stale');

    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      criterionIds: [criterion],
      uri: 'test://login',
    });
    const evidenced = scenarioOf(cover(svc, version, input), 'sc-login');
    expect(evidenced.gaps).not.toContain('evidence_missing');
  });

  it('每条缺口都带 heuristic: true 与 closeHint，并按固定 code 顺序', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const entry = scenarioOf(
      cover(svc, version, [scenario(version, { id: 'sc-empty', title: '空场景' })]),
      'sc-empty',
    );

    expect(entry.gaps).toEqual(['scenario_no_goal', 'never_experienced']);
    expect(entry.gapDetails.map((detail) => detail.code)).toEqual(entry.gaps);
    for (const detail of entry.gapDetails) {
      expect(detail.heuristic).toBe(true);
      expect(detail.closeHint.length).toBeGreaterThan(0);
    }
    for (const code of EXPERIENCE_COVER_GAP_CODES) {
      expect(EXPERIENCE_COVER_GAP_HINTS[code].length).toBeGreaterThan(0);
    }
  });

  it('版本交付 / 预期变化后旧观察标 stale，复用 experience 的同一判定', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    recordObservation(svc, version, 'sc-login', 'pass');
    const input = [scenario(version, { id: 'sc-login', title: '登录' })];

    const fresh = scenarioOf(cover(svc, version, input), 'sc-login');
    expect(fresh.latestObservationStale).toBe(false);
    expect(fresh.gaps).not.toContain('stale_experience');

    svc.dispatch({ type: 'update_node', nodeId: version, patch: { goal: '新交付' } });
    const stale = scenarioOf(cover(svc, version, input), 'sc-login');
    expect(stale.latestObservationStale).toBe(true);
    expect(stale.gaps).toContain('stale_experience');
    expect(stale.gapDetails.find((detail) => detail.code === 'stale_experience')).toMatchObject({
      heuristic: true,
    });
    expect(stale.coverage.complete).toBe(false);
  });

  it('承诺子句未服务与未答问询：复用 alignment / inquiries 投影，各带 closeHint', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const goal = addGoal(svc, version, '目标 A');
    recordAlignment(svc, version, [
      { key: 'c-served', text: '已有目标服务的子句', goalIds: [goal] },
      { key: 'c-unserved', text: '没有目标服务的子句', goalIds: [] },
    ]);
    const inquiryId = recordInquiry(svc, version, '要不要发布？');

    const result = cover(svc, version, []);

    expect(result.clausesTotal).toBe(2);
    expect(result.clauses.find((clause) => clause.key === 'c-served')).toMatchObject({
      covered: true,
      unserved: false,
    });
    expect(result.clauses.find((clause) => clause.key === 'c-unserved')).toMatchObject({
      covered: false,
      explained: false,
      unserved: true,
      heuristic: true,
    });
    expect(result.inquiries.map((inquiry) => inquiry.id)).toEqual([inquiryId]);
    expect(result.inquiries[0]?.heuristic).toBe(true);
    expect(result.inquiries[0]?.closeHint.length).toBeGreaterThan(0);
    expect(result.counts.byGap['clause_unserved']).toBe(1);
    expect(result.counts.byGap['open_inquiry']).toBe(1);
  });

  it('--limit 对每节独立生效：显式 total / kept / truncated，不静默丢', () => {
    const svc = makeService('覆盖项目');
    const version = addVersion(svc);
    const itemA = addItem(svc, version, '事项 A');
    const itemB = addItem(svc, version, '事项 B');
    const criterionA = addCriterion(svc, itemA, '条件 A');
    const criterionB = addCriterion(svc, itemB, '条件 B');
    recordCheck(svc, itemA, criterionA);
    recordCheck(svc, itemB, criterionB);
    const goal = addGoal(svc, version, '目标', [itemA, itemB]);
    recordAlignment(svc, version, [
      { key: 'c1', text: '子句一', goalIds: [goal] },
      { key: 'c2', text: '子句二', goalIds: [] },
    ]);
    recordInquiry(svc, version, '问题一？');
    recordInquiry(svc, version, '问题二？');
    recordObservation(svc, version, 'orphan-1', 'pass');
    recordObservation(svc, version, 'orphan-2', 'pass');

    const input = [
      scenario(version, { id: 'sc-1', title: '场景一', goalIds: [goal] }),
      scenario(version, { id: 'sc-2', title: '场景二', goalIds: [goal] }),
    ];
    const result = cover(svc, version, input, { limit: 1 });

    expect(result.scenarios).toHaveLength(1);
    expect(result.counts.scenarios).toBe(2);
    expect(result.clauses).toHaveLength(1);
    expect(result.clausesTotal).toBe(2);
    expect(result.clausesTruncated).toBe(true);
    expect(result.inquiries).toHaveLength(1);
    expect(result.inquiriesTotal).toBe(2);
    expect(result.inquiriesTruncated).toBe(true);
    expect(result.unboundObservations).toHaveLength(1);
    expect(result.counts.unboundObservations).toBe(2);

    for (const name of [
      'scenarios',
      'items',
      'unbound_observations',
      'checks',
      'clauses',
      'inquiries',
    ] as const) {
      const section = result.truncation.sections.find((entry) => entry.section === name)!;
      expect(section.limit).toBe(1);
      expect(section.truncated).toBe(true);
      expect(section.total).toBeGreaterThan(section.kept);
    }
    expect(result.truncation.truncated).toBe(true);

    expect(catchDomainError(() => cover(svc, version, input, { limit: 0 })).code).toBe(
      'INVALID_ARGUMENT',
    );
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
