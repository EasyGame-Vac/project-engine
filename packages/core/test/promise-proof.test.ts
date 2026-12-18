import { describe, expect, it } from 'vitest';
import {
  PROMISE_PROOF_ITEM_LIMIT,
  PROMISE_PROOF_LIMIT_MAX,
  PROMISE_PROOF_REF_LIMIT,
  PROMISE_PROOF_SCHEMA_VERSION,
  buildPromiseProof,
  type DomainEvent,
  type ProjectService,
  type ProjectState,
  type PromiseProof,
  type PromiseProofClause,
  type PromiseProofGapCode,
} from '../src/index.js';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

function addVersion(svc: ProjectService, name: string, delivery: string): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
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

function addCriterion(
  svc: ProjectService,
  itemId: string,
  description = '测试通过',
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

function readyCriterion(svc: ProjectService, itemId: string, criterionId: string): void {
  svc.dispatch({
    type: 'submit_evidence',
    nodeId: itemId,
    uri: `file:///${criterionId}`,
    criterionIds: [criterionId],
  });
  svc.dispatch({
    type: 'set_criterion_status',
    nodeId: itemId,
    criterionId,
    status: 'met',
  });
}

/** 添加一条必要条件并备齐证据 / 检查 / 满足状态；用于让事项能通过完成门禁。 */
function completeReadyItem(svc: ProjectService, versionId: string, name: string): string {
  const itemId = addNode(svc, versionId, name, { status: 'in_progress' });
  const criterionId = addCriterion(svc, itemId);
  readyCriterion(svc, itemId, criterionId);
  svc.dispatch({
    type: 'record_check',
    nodeId: itemId,
    criterionId,
    command: 'true',
    exitCode: 0,
  });
  svc.dispatch({ type: 'record_review', itemId, verdict: 'approve', reason: '审查通过' });
  submitForReview(svc, itemId);
  svc.dispatch({ type: 'complete_node', nodeId: itemId });
  return itemId;
}

function proofOf(svc: ProjectService, versionId: string, limit?: number): PromiseProof {
  return buildPromiseProof(svc.state, versionId, {
    generatedAt: svc.state.project.updatedAt,
    ...(limit === undefined ? {} : { limit }),
  });
}

function gapCodes(clause: PromiseProofClause): PromiseProofGapCode[] {
  return clause.gaps.map((gap) => gap.code);
}

function gapOf(clause: PromiseProofClause, code: PromiseProofGapCode) {
  return clause.gaps.find((gap) => gap.code === code);
}

describe('promise-proof/v1 子句来源', () => {
  it('没有对账时回退为单一 delivery 子句，文本取版本交付、目标取全部未取消目标', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付登录闭环');
    const itemId = addNode(svc, versionId, '实现登录', { status: 'in_progress' });
    const goalId = addGoal(svc, versionId, '登录目标', [itemId]);

    const proof = proofOf(svc, versionId);
    expect(proof.schemaVersion).toBe(PROMISE_PROOF_SCHEMA_VERSION);
    expect(proof.version).toMatchObject({
      id: versionId,
      name: 'V1.0',
      delivery: '交付登录闭环',
      alignment: 'missing',
    });
    expect(proof.clauses).toHaveLength(1);
    expect(proof.clauses[0]).toMatchObject({
      key: 'delivery',
      source: 'delivery',
      text: '交付登录闭环',
    });
    expect(proof.clauses[0]!.goals.map((goal) => goal.id)).toEqual([goalId]);
    expect(gapCodes(proof.clauses[0]!)).toContain('item_unfinished');
    expect(proof.unknowns.map((unknown) => unknown.code)).toContain('alignment_missing');
  });

  it('版本交付为空时 delivery 子句文本取版本名称，没有目标时报 clause_unmapped', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V2.0', '');

    const proof = proofOf(svc, versionId);
    expect(proof.clauses[0]!.text).toBe('V2.0');
    expect(gapCodes(proof.clauses[0]!)).toEqual(['clause_unmapped']);
    expect(proof.clauses[0]!.status).toBe('warning');
  });

  it('有对账时保持对账记录里的子句顺序，而不是 key 排序', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付两条子句');
    const itemId = addNode(svc, versionId, '事项', { status: 'in_progress' });
    const goalB = addGoal(svc, versionId, '目标 B', [itemId]);
    const goalA = addGoal(svc, versionId, '目标 A');
    recordAlignment(svc, versionId, [
      { key: 'c-b', text: 'B 子句', goalIds: [goalB] },
      { key: 'c-a', text: 'A 子句', goalIds: [goalA] },
    ]);

    const proof = proofOf(svc, versionId);
    expect(proof.clauses.map((clause) => clause.key)).toEqual(['c-b', 'c-a']);
    expect(proof.clauses.every((clause) => clause.source === 'alignment')).toBe(true);
  });
});

describe('promise-proof/v1 gap code', () => {
  it('未覆盖子句报 clause_unmapped；keep 不解释，drop 标为 explained', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付可解释范围');
    recordAlignment(svc, versionId, [{ key: 'c1', text: '第一子句', goalIds: [] }]);

    expect(gapCodes(proofOf(svc, versionId).clauses[0]!)).toEqual(['clause_unmapped']);

    svc.dispatch({
      type: 'record_scope_change',
      versionId,
      targetKind: 'clause',
      targetId: 'c1',
      targetSnapshot: '第一子句',
      resolution: 'keep',
      reason: '先保留',
    });
    const kept = proofOf(svc, versionId);
    expect(gapCodes(kept.clauses[0]!)).toEqual(['clause_unmapped']);
    expect(kept.counts.explainedClauses).toBe(0);

    svc.dispatch({
      type: 'record_scope_change',
      versionId,
      targetKind: 'clause',
      targetId: 'c1',
      targetSnapshot: '第一子句',
      resolution: 'drop',
      reason: '本版不做',
    });
    const dropped = proofOf(svc, versionId);
    expect(dropped.clauses[0]!.gaps).toEqual([]);
    expect(dropped.clauses[0]!.supported).toBe(true);
    expect(dropped.clauses[0]!.status).toBe('explained');
    expect(dropped.counts.explainedClauses).toBe(1);
  });

  it('目标没有活跃事项报 goal_without_active_item，不活跃事项只计数不展开', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付目标承载');
    const itemId = addNode(svc, versionId, '暂停的事项', { status: 'in_progress' });
    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);
    svc.dispatch({ type: 'set_item_active', nodeId: itemId, active: false, reason: '暂停' });

    const proof = proofOf(svc, versionId);
    const clause = proof.clauses[0]!;
    expect(gapCodes(clause)).toEqual(['goal_without_active_item']);
    expect(gapOf(clause, 'goal_without_active_item')!.refs).toContain(goalId);
    expect(clause.items.total).toBe(0);
    expect(clause.items.inactive).toBe(1);
    expect(proof.counts.inactiveItems).toBe(1);
  });

  it('未完成事项只报一条 blocking item_unfinished，不展开条件 / 检查 / 审查', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付未完成事项');
    const itemId = addNode(svc, versionId, '进行中事项', { status: 'in_progress' });
    addCriterion(svc, itemId, '还没检查的条件');
    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);

    const proof = proofOf(svc, versionId);
    const clause = proof.clauses[0]!;
    expect(gapCodes(clause)).toEqual(['item_unfinished']);
    expect(gapOf(clause, 'item_unfinished')).toMatchObject({ severity: 'blocking', count: 1 });
    expect(clause.status).toBe('blocking');
    expect(clause.supported).toBe(false);
    expect(proof.counts.unfinishedItems).toBe(1);
  });

  it('已完成事项的必要条件未满足报 criterion_unmet', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付条件证明');
    const itemId = completeReadyItem(svc, versionId, '已完成事项');
    const criterionId = addCriterion(svc, itemId, '新增必要条件');
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'file:///new',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'true',
      exitCode: 0,
    });
    // 证据会让条件自动满足；显式退回 unmet，单独检验 criterion_unmet。
    svc.dispatch({
      type: 'set_criterion_status',
      nodeId: itemId,
      criterionId,
      status: 'unmet',
    });
    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);

    const clause = proofOf(svc, versionId).clauses[0]!;
    expect(gapCodes(clause)).toEqual(['criterion_unmet']);
    expect(gapOf(clause, 'criterion_unmet')!.refs).toEqual(
      expect.arrayContaining([itemId, criterionId]),
    );
  });

  it('必要条件没有可解析证据时报 evidence_missing', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付证据证明');
    const itemId = completeReadyItem(svc, versionId, '已完成事项');
    const criterionId = addCriterion(svc, itemId, '悬空证据条件');
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'true',
      exitCode: 0,
    });
    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);

    const item = svc.state.items[itemId]!;
    const state = {
      ...svc.state,
      items: {
        ...svc.state.items,
        [itemId]: {
          ...item,
          criteria: item.criteria.map((criterion) =>
            criterion.id === criterionId
              ? { ...criterion, status: 'met' as const, evidenceIds: ['missing-evidence'] }
              : criterion,
          ),
        },
      },
    };

    const proof = buildPromiseProof(state, versionId, {
      generatedAt: svc.state.project.updatedAt,
    });
    const clause = proof.clauses[0]!;
    expect(gapCodes(clause)).toEqual(['evidence_missing']);
    expect(gapOf(clause, 'evidence_missing')!.refs).toEqual(
      expect.arrayContaining([itemId, criterionId]),
    );
  });

  it('已完成事项的检查失败 / 过期 / 缺失分别报 check_failed / check_stale / check_missing', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付检查证明');
    const itemId = completeReadyItem(svc, versionId, '已完成事项');

    const failed = addCriterion(svc, itemId, '失败检查');
    readyCriterion(svc, itemId, failed);
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId: failed,
      command: 'false',
      exitCode: 1,
    });

    const stale = addCriterion(svc, itemId, '过期检查');
    readyCriterion(svc, itemId, stale);
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId: stale,
      command: 'true',
      exitCode: 0,
    });
    svc.dispatch({
      type: 'update_criterion',
      nodeId: itemId,
      criterionId: stale,
      description: '新口径',
    });
    svc.dispatch({
      type: 'set_criterion_status',
      nodeId: itemId,
      criterionId: stale,
      status: 'met',
    });

    const missing = addCriterion(svc, itemId, '没有检查');
    readyCriterion(svc, itemId, missing);

    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);

    const clause = proofOf(svc, versionId).clauses[0]!;
    expect(gapCodes(clause)).toEqual(['check_failed', 'check_stale', 'check_missing']);
    expect(gapOf(clause, 'check_failed')!.severity).toBe('blocking');
    expect(gapOf(clause, 'check_stale')!.severity).toBe('warning');
    expect(gapOf(clause, 'check_missing')!.severity).toBe('warning');
    expect(gapOf(clause, 'check_failed')!.refs).toContain(failed);
    expect(gapOf(clause, 'check_stale')!.refs).toContain(stale);
    expect(gapOf(clause, 'check_missing')!.refs).toContain(missing);
  });

  it('已完成事项缺审查报 review_missing，最新审查驳回报 review_rejected', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付审查证明');
    const missingReview = addNode(svc, versionId, '没有审查', { status: 'in_progress' });
    submitForReview(svc, missingReview);
    svc.dispatch({ type: 'complete_node', nodeId: missingReview });

    const rejected = addNode(svc, versionId, '审查驳回', { status: 'in_progress' });
    svc.dispatch({
      type: 'record_review',
      itemId: rejected,
      verdict: 'reject',
      reason: '证据不足',
    });
    submitForReview(svc, rejected);
    svc.dispatch({ type: 'complete_node', nodeId: rejected });

    const approved = addNode(svc, versionId, '审查通过', { status: 'in_progress' });
    svc.dispatch({
      type: 'record_review',
      itemId: approved,
      verdict: 'approve',
      reason: '通过',
    });
    submitForReview(svc, approved);
    svc.dispatch({ type: 'complete_node', nodeId: approved });

    const goalId = addGoal(svc, versionId, '目标', [missingReview, rejected, approved]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);

    const clause = proofOf(svc, versionId).clauses[0]!;
    expect(gapCodes(clause)).toEqual(['review_missing', 'review_rejected']);
    expect(gapOf(clause, 'review_missing')!.refs).toEqual([missingReview]);
    expect(gapOf(clause, 'review_rejected')!.refs).toContain(rejected);
    expect(gapOf(clause, 'review_rejected')!.refs).not.toContain(approved);
    expect(gapOf(clause, 'review_rejected')!.severity).toBe('blocking');
  });

  it('已取消目标和事项排除在链条外，但计数保留', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付取消口径');
    const activeItem = addNode(svc, versionId, '活跃事项', { status: 'in_progress' });
    const cancelledItem = addNode(svc, versionId, '取消事项', { status: 'in_progress' });
    const goalA = addGoal(svc, versionId, '目标 A', [activeItem, cancelledItem]);
    const goalBItem = addNode(svc, versionId, '目标 B 事项', { status: 'in_progress' });
    const goalB = addGoal(svc, versionId, '目标 B', [goalBItem]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalA, goalB] }]);

    svc.dispatch({ type: 'cancel_node', nodeId: cancelledItem, reason: '不再需要' });
    svc.dispatch({
      type: 'update_goal',
      goalId: goalB,
      patch: { status: 'cancelled' },
      reason: '方向调整',
    });

    const proof = proofOf(svc, versionId);
    const clause = proof.clauses[0]!;
    expect(clause.goals.find((goal) => goal.id === goalB)!.cancelled).toBe(true);
    expect(clause.items.total).toBe(1);
    expect(clause.items.cancelled).toBe(1);
    expect(proof.counts.items).toBe(1);
    expect(proof.counts.cancelledGoals).toBe(1);
    expect(proof.counts.cancelledItems).toBe(1);
  });
});

describe('promise-proof/v1 确定性与截断', () => {
  it('同一 revision、同一参数输出完全一致，且不产生事件、不改 revision', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付确定性');
    const itemId = addNode(svc, versionId, '事项', { status: 'in_progress' });
    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const first = proofOf(svc, versionId);
    const second = proofOf(svc, versionId);
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('--limit 截断子句但计数与提示覆盖完整投影；limit 必须是正整数', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付截断');
    const goalA = addGoal(svc, versionId, '目标 A');
    const goalB = addGoal(svc, versionId, '目标 B');
    recordAlignment(svc, versionId, [
      { key: 'c1', text: '第一子句', goalIds: [goalA] },
      { key: 'c2', text: '第二子句', goalIds: [goalB] },
    ]);

    const proof = proofOf(svc, versionId, 1);
    expect(proof.clauses).toHaveLength(1);
    expect(proof.clauses[0]!.key).toBe('c1');
    expect(proof.truncated).toBe(true);
    expect(proof.counts.clauses).toBe(2);
    expect(proof.counts.goals).toBe(2);
    expect(proof.hints.length).toBeGreaterThan(0);
    expect(proof.hints.every((hint) => hint.heuristic === true)).toBe(true);
    expect(proofOf(svc, versionId, 2).truncated).toBe(false);

    expect(catchDomainError(() => proofOf(svc, versionId, 0)).code).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() => proofOf(svc, versionId, PROMISE_PROOF_LIMIT_MAX + 1)).code,
    ).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => proofOf(svc, versionId, 1.5)).code).toBe('INVALID_ARGUMENT');
    expect(proofOf(svc, versionId, PROMISE_PROOF_LIMIT_MAX).truncated).toBe(false);
  });
});

function proofOfState(state: ProjectState, versionId: string): PromiseProof {
  return buildPromiseProof(state, versionId, { generatedAt: state.project.updatedAt });
}

function cloneState(state: ProjectState): ProjectState {
  return JSON.parse(JSON.stringify(state)) as ProjectState;
}

function badEventOf(
  template: DomainEvent,
  offset: number,
  type: DomainEvent['type'],
  nodeId: string,
  payload: Record<string, unknown>,
  revision: number,
): DomainEvent {
  return {
    ...template,
    eventId: `bad-${String(offset).padStart(3, '0')}`,
    nodeId,
    type,
    projectRevision: revision,
    payload,
    correlationId: null,
    reason: null,
  };
}

describe('promise-proof/v1 守卫：未知与旧事件', () => {
  it('空文本 / 缺名 / 缺检查命令 / 缺审查结论都记为 unknown，且 unknowns 非空时不 supported', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付未知守卫');
    const itemId = completeReadyItem(svc, versionId, '已完成事项');
    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;

    const base = cloneState(svc.state);
    const events = base.events.map((event) => {
      if (event.type !== 'alignment.recorded') return event;
      const clauses = Array.isArray(event.payload['clauses'])
        ? (event.payload['clauses'] as Array<Record<string, unknown>>)
        : [];
      return {
        ...event,
        payload: { ...event.payload, clauses: clauses.map((clause) => ({ ...clause, text: '' })) },
      };
    });
    const template = base.events[0]!;
    const revision = base.project.revision;
    events.push(
      badEventOf(template, 1, 'criterion.checked', itemId, { criterionId, exitCode: 0 }, revision + 1),
      badEventOf(template, 2, 'criterion.checked', itemId, {}, revision + 2),
      badEventOf(template, 3, 'review.recorded', itemId, { reviewId: 'bad-review', itemId }, revision + 3),
    );
    const state: ProjectState = {
      ...base,
      events,
      goals: { ...base.goals, [goalId]: { ...base.goals[goalId]!, name: '' } },
      items: { ...base.items, [itemId]: { ...base.items[itemId]!, name: '' } },
    };

    const proof = proofOfState(state, versionId);
    expect(proof.unknowns.map((unknown) => unknown.code)).toEqual([
      'clause_text_missing',
      'goal_name_missing',
      'item_name_missing',
      'check_command_missing',
      'review_verdict_missing',
      'event_payload_missing',
    ]);
    expect(proof.clauses[0]!.text).toBe('');
    expect(proof.clauses[0]!.goals[0]!.name).toBeNull();
    expect(proof.clauses[0]!.items.entries[0]!.name).toBeNull();
    expect(proof.clauses.every((clause) => !clause.supported)).toBe(true);
    expect(proof.counts.supportedClauses).toBe(0);
  });

  it('悬空 goal / item / criterion id 与缺 payload 不抛错，记为 unknown 后继续', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付旧事件');
    const itemId = addNode(svc, versionId, '事项', { status: 'in_progress' });
    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    const droppedGoalId = addGoal(svc, versionId, '将被删除的目标');
    recordAlignment(svc, versionId, [
      { key: 'c1', text: '子句', goalIds: [goalId, droppedGoalId] },
    ]);

    const base = cloneState(svc.state);
    const goals = { ...base.goals, [goalId]: { ...base.goals[goalId]!, itemIds: [...base.goals[goalId]!.itemIds, 'ghost-item'] } };
    delete goals[droppedGoalId];
    const template = base.events[0]!;
    const revision = base.project.revision;
    const state: ProjectState = {
      ...base,
      goals,
      events: [
        ...base.events,
        badEventOf(template, 1, 'criterion.checked', itemId, { criterionId: 'ghost-criterion', exitCode: 0 }, revision + 1),
        badEventOf(template, 2, 'criterion.checked', itemId, { exitCode: 0 }, revision + 2),
      ],
    };

    let proof: PromiseProof | undefined;
    expect(() => {
      proof = proofOfState(state, versionId);
    }).not.toThrow();
    const codes = proof!.unknowns.map((unknown) => unknown.code);
    expect(codes).toEqual(
      expect.arrayContaining(['goal_missing', 'item_missing', 'criterion_missing', 'event_payload_missing']),
    );
  });
});

describe('promise-proof/v1 守卫：截断与只读', () => {
  it('事项列表与每类 gap 引用按固定上限截断，原始计数保持全量', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付截断守卫');
    const itemIds = Array.from({ length: PROMISE_PROOF_ITEM_LIMIT + 1 }, (_, index) =>
      addNode(svc, versionId, `事项 ${index}`, { status: 'in_progress' }),
    );
    const goalId = addGoal(svc, versionId, '目标', itemIds);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);

    const proof = proofOf(svc, versionId);
    const clause = proof.clauses[0]!;
    const compareText = (left: string, right: string): number =>
      left < right ? -1 : left > right ? 1 : 0;
    const sortedIds = [...itemIds].sort(compareText);

    expect(clause.items.total).toBe(itemIds.length);
    expect(clause.items.entries.map((entry) => entry.id)).toEqual(
      sortedIds.slice(0, PROMISE_PROOF_ITEM_LIMIT),
    );
    expect(clause.items).toMatchObject({
      truncated: true,
      originalCount: itemIds.length,
      keptCount: PROMISE_PROOF_ITEM_LIMIT,
      limit: PROMISE_PROOF_ITEM_LIMIT,
    });

    const gap = gapOf(clause, 'item_unfinished')!;
    expect(gap.count).toBe(itemIds.length);
    expect(gap.refs).toEqual(sortedIds.slice(0, PROMISE_PROOF_REF_LIMIT));
    expect(gap).toMatchObject({
      truncated: true,
      originalCount: itemIds.length,
      keptCount: PROMISE_PROOF_REF_LIMIT,
      refLimit: PROMISE_PROOF_REF_LIMIT,
    });
    expect(proof.counts.unfinishedItems).toBe(itemIds.length);
    expect(proof.counts.byCode.item_unfinished).toBe(itemIds.length);
    expect(proof.counts.gaps).toBe(itemIds.length);
    const hint = proof.hints.find((entry) => entry.code === 'item_unfinished')!;
    expect(hint.count).toBe(itemIds.length);
    expect(hint.truncated).toBe(true);
    expect(hint.originalCount).toBe(itemIds.length);
    expect(hint.keptCount).toBe(PROMISE_PROOF_REF_LIMIT);
  });

  it('无 gap 的子句可以 supported，但投影不写回 state，revision 前后相同', () => {
    const svc = makeService('证明项目');
    const versionId = addVersion(svc, 'V1.0', '交付只读');
    const itemId = completeReadyItem(svc, versionId, '已完成事项');
    const goalId = addGoal(svc, versionId, '目标', [itemId]);
    recordAlignment(svc, versionId, [{ key: 'c1', text: '子句', goalIds: [goalId] }]);

    const before = cloneState(svc.state);
    const revision = svc.state.project.revision;
    const proof = proofOf(svc, versionId);
    expect(proof.clauses[0]!.gaps).toEqual([]);
    expect(proof.clauses[0]!.supported).toBe(true);
    expect(proof.counts.supportedClauses).toBe(1);
    expect(svc.state).toEqual(before);
    expect(svc.state.project.revision).toBe(revision);
  });
});
