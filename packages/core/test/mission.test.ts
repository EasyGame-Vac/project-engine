import { describe, expect, it } from 'vitest';
import {
  DomainError,
  MISSION_SCHEMA_VERSION,
  MISSION_SECTIONS,
  buildDeliveryReview,
  buildInbox,
  buildMissionBoard,
  buildVersionBrief,
  checkPlan,
  createSequentialIds,
  createSystemContext,
  draftMissionHandoff,
  draftMissionPlan,
  simulatePlan,
  type AlignmentMapClauseInput,
  type AlignmentMapSupportGoalInput,
  type Command,
  type MissionBoard,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';
const TODAY = '2026-12-15';

function mission(
  state: Parameters<typeof buildMissionBoard>[0],
  target: string,
  today?: string,
): MissionBoard {
  return buildMissionBoard(state, target, {
    generatedAt: GENERATED_AT,
    ...(today === undefined ? {} : { today }),
  });
}

function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function addCriterion(
  svc: ReturnType<typeof makeService>,
  itemId: string,
  description = '测试通过',
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

function addVersionWithDelivery(
  svc: ReturnType<typeof makeService>,
  name: string,
  delivery: string,
): string {
  const version = addVersion(svc, name);
  svc.dispatch({ type: 'update_node', nodeId: version, patch: { goal: delivery } });
  return version;
}

function addVersionGoal(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  name: string,
): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: `${name} 的内容`,
    scope: 'version',
    versionId,
  })[0]!.nodeId!;
}

function recordAlignment(
  svc: ReturnType<typeof makeService>,
  versionId: string,
  clauses: AlignmentMapClauseInput[],
  supportGoals: AlignmentMapSupportGoalInput[] = [],
): void {
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses,
    supportGoals,
    reason: '测试对账',
  });
}

describe('版本任务台 mission/v1', () => {
  it('固定分节顺序稳定，revision 是信封字段而不是分节', () => {
    expect(MISSION_SCHEMA_VERSION).toBe('mission/v1');
    expect(MISSION_SECTIONS).toEqual([
      'delivery',
      'expectation',
      'goals',
      'progress',
      'work',
      'risks',
      'next',
    ]);
    expect(MISSION_SECTIONS).not.toContain('revision');
  });

  it('版本按 id / 唯一名称解析；不存在、已删除与重名都 fail fast', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    expect(mission(svc.state, version).contract.target.id).toBe(version);
    expect(mission(svc.state, 'V0.1').contract.target.id).toBe(version);

    const missing = catchDomainError(() => mission(svc.state, '不存在的版本'));
    expect(missing).toBeInstanceOf(DomainError);
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addVersion(svc, '重名版本');
    const second = addVersion(svc, '重名版本');
    const duplicate = catchDomainError(() => mission(svc.state, '重名版本'));
    expect(duplicate.code).toBe('DUPLICATE');
    const candidates = duplicate.details['candidates'] as Array<{
      id: string;
      name: string;
    }>;
    expect(candidates).toHaveLength(2);
    expect(candidates.map((candidate) => candidate.id)).toContain(second);
    // 用 id 仍然可以唯一定位，不受重名影响。
    expect(mission(svc.state, second).contract.target.name).toBe('重名版本');

    const deleted = addVersion(svc, '待删除版本');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    const deletedError = catchDomainError(() => mission(svc.state, deleted));
    expect(deletedError.code).toBe('NODE_NOT_FOUND');
    expect(deletedError.details['deleted']).toBe(true);
  });

  it('合同分节全部复用版本开工包，不重算规则', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第一版预期',
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第二版预期',
      reason: '原型反馈',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });

    const board = mission(svc.state, version);
    const brief = buildVersionBrief(svc.state, version, { generatedAt: GENERATED_AT });

    expect(board.contract).toEqual(brief);
    expect(board.schemaVersion).toBe(MISSION_SCHEMA_VERSION);
    expect(board.projectId).toBe(svc.state.project.id);
    expect(board.revision).toBe(svc.state.project.revision);
    // 固定分节都在合同里：交付 / 预期 / 目标 / 进度验收 / 工作 / 风险 / 下一步。
    expect(board.contract.target.description).toBeDefined();
    expect(board.contract.expectation?.current).toBe('第二版预期');
    expect(board.contract.expectation?.history.map((entry) => entry.text)).toEqual([
      '第一版预期',
    ]);
    expect(board.contract.goals).toHaveLength(1);
    expect(board.contract.progress.strategyVersion).toBeDefined();
    expect(Array.isArray(board.contract.readyItems)).toBe(true);
    expect(Array.isArray(board.contract.blockedItems)).toBe(true);
    expect(Array.isArray(board.contract.risks)).toBe(true);
    expect(Array.isArray(board.contract.nextAdvances)).toBe(true);
    expect(board.revision).toBe(brief.revision);
  });

  it('同一 revision 连续两次输出完全一致，只读且不产生事件 / 不改 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });

    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;
    const first = mission(svc.state, version);
    const second = mission(svc.state, version);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
  });

  it('空版本：未知进度保持 null，空分节用显式占位', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');
    const board = mission(svc.state, version);
    const contract = board.contract;

    expect(contract.progress.value).toBeNull();
    expect(contract.progress.value).not.toBe(0);
    expect(contract.goals).toEqual([]);
    expect(contract.estimatedProgress).toBeNull();
    expect(contract.progressComplete).toBe(false);
    expect(contract.expectation).toBeNull();
    expect(contract.readyItems).toEqual([]);
    expect(contract.blockedItems).toEqual([]);
    expect(contract.risks).toEqual([]);
    expect(contract.context).toEqual({
      versionId: version,
      goals: [],
      expectation: null,
      recentRecords: [],
      confirmedQa: [],
      thread: { previousRound: null, pendingHandoffs: [], pending: { count: 0, ids: [] } },
    });
    // 焦点取开工包固定排序后的第一条缺口：版本预期未定义。
    expect(board.focus.section).toBe('expectation');
    expect(board.focus.entityId).toBe(version);
    expect(board.focus.reason).toContain('未定义预期');
    expect(board.mounts).toEqual([]);
  });

  it('无版本目标时 goals 为空、焦点指向目标缺口，而不是造一个目标', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', {
      status: 'in_progress',
      measuredProgress: 0.5,
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    const board = mission(svc.state, version);
    expect(board.contract.goals).toEqual([]);
    expect(board.contract.estimatedProgress).toBeNull();
    expect(board.contract.notes.some((note) => note.includes('没有版本目标'))).toBe(true);
    expect(board.contract.readyItems.map((entry) => entry.id)).toContain(item);
    expect(board.focus.section).toBe('goals');
    expect(board.focus.entityId).toBe(version);
  });

  it('可开工 / 被阻塞 / 风险 / 下一步与合同同口径，焦点指向第一处阻塞', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const ready = addNode(svc, version, '可开工', { status: 'in_progress' });
    const prerequisite = addNode(svc, version, '未完成前置', {
      status: 'in_progress',
      measuredProgress: 0,
    });
    const blocked = addNode(svc, version, '被阻塞', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: blocked,
    });
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high', relatedItemIds: [blocked] },
    });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [ready, blocked],
    });

    const board = mission(svc.state, version);
    const contract = board.contract;
    expect(contract.readyItems.map((entry) => entry.id)).toContain(ready);
    expect(contract.blockedItems.map((entry) => entry.id)).toEqual([blocked]);
    expect(contract.blockedItems[0]?.blockedBy[0]?.rootCauseId).toBe(prerequisite);
    expect(contract.risks.map((entry) => entry.id)).toEqual([risk]);
    expect(contract.nextAdvances.length).toBeGreaterThan(0);

    const blockedGap = contract.gaps.find((gap) => gap.code === 'blocked');
    expect(blockedGap?.entityId).toBe(blocked);
    expect(board.focus).toEqual({
      section: 'work',
      entityId: blocked,
      reason: blockedGap?.message,
    });
  });

  it('generatedAt 由调用方注入；CLI 口径下就是 state.project.updatedAt', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');

    const injected = buildMissionBoard(svc.state, version, {
      generatedAt: svc.state.project.updatedAt,
    });
    expect(injected.generatedAt).toBe(svc.state.project.updatedAt);
    expect(injected.contract.generatedAt).toBe(svc.state.project.updatedAt);

    const custom = mission(svc.state, version);
    expect(custom.generatedAt).toBe(GENERATED_AT);
  });

  it('调用方注入的版本 Q&A 与 sinceRevision 通过合同原样透传', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    const sinceRevision = svc.state.project.revision;

    const board = buildMissionBoard(svc.state, version, {
      generatedAt: GENERATED_AT,
      sinceRevision,
      versionQa: [
        {
          id: 'qa-1',
          versionId: version,
          question: 'Q',
          answer: 'A',
          confirmed: true,
        },
      ],
    });
    expect(board.contract.context.confirmedQa.map((entry) => entry.id)).toEqual(['qa-1']);
    expect(board.contract.changes?.sinceRevision).toBe(sinceRevision);
    expect(board.contract.changes?.currentRevision).toBe(svc.state.project.revision);
  });

  it('对齐发现：空版本先报预期缺失，blocking 在前且每条都可关闭', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');
    const findings = mission(svc.state, version).findings;

    expect(findings.map((finding) => finding.code)).toEqual(['expectation_missing']);
    expect(findings[0]?.severity).toBe('blocking');
    expect(findings[0]?.entityId).toBe(version);
    expect(findings[0]?.message).toContain('未定义预期');
    expect(findings[0]?.closeHint).toContain('rdhub expect');
  });

  it('expectation_stale 基于事件 revision，不依赖当前时间；再修订预期后关闭', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第一版预期',
    });
    const item = addNode(svc, version, '事项', {
      status: 'in_progress',
      measuredProgress: 0.2,
    });
    svc.dispatch({
      type: 'add_progress_record',
      nodeId: item,
      kind: 'implementation',
      content: '推进记录',
    });

    const board = mission(svc.state, version);
    const stale = board.findings.find((finding) => finding.code === 'expectation_stale');
    expect(stale).toBeDefined();
    expect(stale?.severity).toBe('warning');
    expect(stale?.entityId).toBe(version);
    expect(stale?.message).toContain('revision');

    // 同一 revision 下换一个 generatedAt，发现完全一致：不读当前时间。
    const otherTime = buildMissionBoard(svc.state, version, {
      generatedAt: '1999-01-01T00:00:00.000Z',
    });
    expect(otherTime.findings).toEqual(board.findings);

    // 复核后修订预期：锚点后移到最新 revision，不再报过期。
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第二版预期',
      reason: '复核',
    });
    expect(
      mission(svc.state, version).findings.some(
        (finding) => finding.code === 'expectation_stale',
      ),
    ).toBe(false);
  });

  it('goal_without_active_item：版本目标没有活跃事项承载', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '空目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [],
    });
    const goalId = Object.values(svc.state.goals).find((goal) => goal.name === '空目标')!.id;

    const finding = mission(svc.state, version).findings.find(
      (entry) => entry.code === 'goal_without_active_item',
    );
    expect(finding?.entityId).toBe(goalId);
    expect(finding?.severity).toBe('warning');
    expect(finding?.closeHint).toContain('goal update');
  });

  it('active_item_without_goal：活跃事项未挂载目标；挂载后关闭', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '孤立事项', { status: 'in_progress' });

    const finding = mission(svc.state, version).findings.find(
      (entry) => entry.code === 'active_item_without_goal',
    );
    expect(finding?.entityId).toBe(item);

    svc.dispatch({
      type: 'create_goal',
      name: '承载目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    expect(
      mission(svc.state, version).findings.some(
        (entry) => entry.code === 'active_item_without_goal',
      ),
    ).toBe(false);
  });

  it('completed_without_required_evidence：已完成但必要条件缺证据是 blocking', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '已完成事项', { status: 'in_progress' });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 1 });
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId: item });
    // 完成之后再补一条必要验收条件：完成状态保留，但没有证据。
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '缺少证据的条件',
      required: true,
    });

    const finding = mission(svc.state, version).findings.find(
      (entry) => entry.code === 'completed_without_required_evidence',
    );
    expect(finding?.severity).toBe('blocking');
    expect(finding?.entityId).toBe(item);
    expect(finding?.message).toContain('没有证据');
    expect(finding?.closeHint).toContain('rdhub evidence');
  });

  it('unmitigated_high_risk：高严重度开放风险无应对措施；有 mitigation 不报', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    addNode(svc, version, '已应对风险', {
      type: 'risk',
      metadata: { severity: 'critical', mitigation: '已有方案' },
    });

    const findings = mission(svc.state, version).findings.filter(
      (entry) => entry.code === 'unmitigated_high_risk',
    );
    expect(findings.map((entry) => entry.entityId)).toEqual([risk]);
    expect(findings[0]?.severity).toBe('blocking');
  });

  it('风险处置：无处置仍 unmitigated blocking；有效 accept 抑制该发现', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });

    const before = mission(svc.state, version, TODAY).findings.filter(
      (entry) => entry.entityId === risk,
    );
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ code: 'unmitigated_high_risk', severity: 'blocking' });

    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'accept',
      reason: '影响可控',
      reviewAt: '2026-12-20',
    });
    expect(mission(svc.state, version, TODAY).findings.filter((entry) => entry.entityId === risk)).toEqual(
      [],
    );
  });

  it('风险处置：复核点过期后重新 blocking，且同一风险只出一条', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'accept',
      reason: '先接受',
      reviewAt: '2026-12-15',
    });

    // 复核点当天仍有效。
    expect(mission(svc.state, version, '2026-12-15').findings.filter((entry) => entry.entityId === risk)).toEqual(
      [],
    );

    // 次日过期：即使没有 mitigation，也只报过期一条（过期优先于未缓解）。
    const expired = mission(svc.state, version, '2026-12-16').findings.filter(
      (entry) => entry.entityId === risk,
    );
    expect(expired).toHaveLength(1);
    expect(expired[0]).toMatchObject({
      code: 'risk_disposition_expired',
      severity: 'blocking',
      entityId: risk,
    });
    expect(expired[0]?.message).toContain('已过期');
    expect(expired[0]?.closeHint).toContain('risk dispose');
  });

  it('风险处置：accept 没有复核点时是 warning，并保留原因', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'accept',
      reason: '暂时接受',
    });

    const findings = mission(svc.state, version, TODAY).findings.filter(
      (entry) => entry.entityId === risk,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      code: 'risk_accepted_without_review',
      severity: 'warning',
      entityId: risk,
    });
    expect(findings[0]?.message).toContain('暂时接受');
    expect(findings[0]?.closeHint).toContain('risk dispose');
  });

  it('风险处置：中 / 低风险的过期处置是 warning，高 / 严重才是 blocking', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const medium = addNode(svc, version, '中风险', {
      type: 'risk',
      metadata: { severity: 'medium' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: medium,
      decision: 'watch',
      reason: '到期复核',
      reviewAt: '2026-12-01',
    });

    const finding = mission(svc.state, version, TODAY).findings.find(
      (entry) => entry.entityId === medium,
    );
    expect(finding).toMatchObject({ code: 'risk_disposition_expired', severity: 'warning' });
  });

  it('no_ready_item：有未完成事项但没有可开工事项', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    addNode(svc, version, '草稿事项', { status: 'draft' });

    const finding = mission(svc.state, version).findings.find(
      (entry) => entry.code === 'no_ready_item',
    );
    expect(finding?.entityId).toBe(version);
    expect(finding?.severity).toBe('warning');
  });

  it('unknown_progress：有未完成事项但版本进度未知，显式为未知而不是 0', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    addNode(svc, version, '未测进度事项', { status: 'in_progress' });

    const board = mission(svc.state, version);
    expect(board.contract.progress.value).toBeNull();
    const finding = board.findings.find((entry) => entry.code === 'unknown_progress');
    expect(finding?.entityId).toBe(version);
    expect(finding?.message).toContain('未知不等于 0');
  });

  it('unconfirmed_qa：只报未确认的版本 Q&A，已确认的不占名额', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const board = buildMissionBoard(svc.state, version, {
      generatedAt: GENERATED_AT,
      versionQa: [
        {
          id: 'qa-open',
          versionId: version,
          question: '待定问题',
          answer: '讨论中',
          confirmed: false,
        },
        {
          id: 'qa-ok',
          versionId: version,
          question: '已定问题',
          answer: '结论',
          confirmed: true,
        },
      ],
    });
    const findings = board.findings.filter((entry) => entry.code === 'unconfirmed_qa');
    expect(findings.map((entry) => entry.entityId)).toEqual(['qa-open']);
    expect(findings[0]?.closeHint).toContain('rdhub qa confirm');
  });

  it('criterion_check_failed：必要验收条件检查失败是 blocking，closeHint 给出重跑命令', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '被检查事项', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item, '单元测试通过');
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });

    const finding = mission(svc.state, version).findings.find(
      (entry) => entry.code === 'criterion_check_failed',
    );
    expect(finding?.severity).toBe('blocking');
    expect(finding?.message).toContain('单元测试通过');
    expect(finding?.message).toContain('退出码 1');
    expect(finding?.closeHint).toContain('rdhub check 被检查事项');
    expect(finding?.closeHint).toContain('pnpm test');
  });

  it('没有检查时不出现；检查通过后失败发现关闭', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item);

    const checkCodes = (code: string): boolean =>
      mission(svc.state, version).findings.some((entry) => entry.code === code);
    expect(checkCodes('criterion_check_failed')).toBe(false);
    expect(checkCodes('criterion_check_stale')).toBe(false);

    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });
    expect(checkCodes('criterion_check_failed')).toBe(true);

    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    expect(checkCodes('criterion_check_failed')).toBe(false);
  });

  it('criterion_check_stale：条件重置后检查过期是 warning', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item);
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId,
      description: '新口径',
    });

    const finding = mission(svc.state, version).findings.find(
      (entry) => entry.code === 'criterion_check_stale',
    );
    expect(finding?.severity).toBe('warning');
    expect(finding?.message).toContain('新口径');
    expect(finding?.closeHint).toContain('rdhub check');
    expect(finding?.closeHint).toContain('pnpm test');
  });

  it('只报版本子树内未取消事项的必要条件：可选、已取消、子树外都不报', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    const item = addNode(svc, version, '范围内事项', { status: 'in_progress' });
    const required = addCriterion(svc, item, '必要条件');
    const optional = addCriterion(svc, item, '可选条件', false);
    for (const criterionId of [required, optional]) {
      svc.dispatch({
        type: 'record_check',
        nodeId: item,
        criterionId,
        command: 'false',
        exitCode: 1,
      });
    }

    const cancelled = addNode(svc, version, '已取消事项', { status: 'in_progress' });
    const cancelledCriterion = addCriterion(svc, cancelled);
    svc.dispatch({
      type: 'record_check',
      nodeId: cancelled,
      criterionId: cancelledCriterion,
      command: 'false',
      exitCode: 1,
    });
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再需要' });

    const outside = addNode(svc, svc.rootId, '子树外事项', { status: 'in_progress' });
    const outsideCriterion = addCriterion(svc, outside);
    svc.dispatch({
      type: 'record_check',
      nodeId: outside,
      criterionId: outsideCriterion,
      command: 'false',
      exitCode: 1,
    });

    const findings = mission(svc.state, version).findings.filter(
      (entry) =>
        entry.code === 'criterion_check_failed' || entry.code === 'criterion_check_stale',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.code).toBe('criterion_check_failed');
    expect(findings[0]?.message).toContain('必要条件');
    expect(findings[0]?.message).not.toContain('可选条件');
  });

  it('同一检查事实只出现一次，连续两次输出完全一致', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    const criterionId = addCriterion(svc, item);
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });

    const first = mission(svc.state, version).findings.filter(
      (entry) => entry.code === 'criterion_check_failed',
    );
    const second = mission(svc.state, version).findings.filter(
      (entry) => entry.code === 'criterion_check_failed',
    );
    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it('对账缺失：只在有交付文本且有非取消目标时提醒一条 warning', () => {
    const svc = makeService();

    // 有目标但没有交付文本：不提醒。
    const noDelivery = addVersion(svc, '无交付');
    addVersionGoal(svc, noDelivery, '无交付目标');
    expect(
      mission(svc.state, noDelivery).findings.some(
        (finding) => finding.code === 'promise_alignment_missing',
      ),
    ).toBe(false);

    // 有交付文本但没有目标：不提醒。
    const noGoal = addVersionWithDelivery(svc, '无目标', '有交付但没有目标');
    expect(
      mission(svc.state, noGoal).findings.some(
        (finding) => finding.code === 'promise_alignment_missing',
      ),
    ).toBe(false);

    const version = addVersionWithDelivery(svc, 'V0.1', '这一版交付对账');
    const goal = addVersionGoal(svc, version, '目标');
    const findings = mission(svc.state, version).findings.filter(
      (finding) => finding.code === 'promise_alignment_missing',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'warning', entityId: version });
    expect(findings[0]?.closeHint).toContain('rdhub align');

    // 已有记录后不再报缺失。
    recordAlignment(svc, version, [{ key: 'c1', text: '覆盖目标', goalIds: [goal] }]);
    expect(
      mission(svc.state, version).findings.some(
        (finding) => finding.code === 'promise_alignment_missing',
      ),
    ).toBe(false);
  });

  it('对账发现：uncovered / unmapped 进入任务台，全量映射后消失，承诺变化后 stale', () => {
    const svc = makeService();
    const version = addVersionWithDelivery(svc, 'V0.1', '这一版交付对账');
    const goalA = addVersionGoal(svc, version, '目标 A');
    const goalB = addVersionGoal(svc, version, '目标 B');

    recordAlignment(svc, version, [
      { key: 'covered-a', text: '覆盖 A', goalIds: [goalA] },
      { key: 'empty', text: '没有目标承载', goalIds: [] },
    ]);
    let board = mission(svc.state, version);
    expect(
      board.findings
        .filter((finding) => finding.code === 'promise_clause_uncovered')
        .map((finding) => finding.entityId),
    ).toEqual([`${version}:empty`]);
    expect(
      board.findings
        .filter((finding) => finding.code === 'goal_outside_promise')
        .map((finding) => finding.entityId),
    ).toEqual([goalB]);
    expect(
      board.findings.some((finding) => finding.code === 'promise_alignment_stale'),
    ).toBe(true);
    expect(board.contract.alignment.status).toBe('stale');
    expect(board.contract.alignment.promise).toBe('这一版交付对账');

    // 全量映射：每个目标都被引用，每条子句都覆盖有效目标。
    recordAlignment(svc, version, [
      { key: 'covered-a', text: '覆盖 A', goalIds: [goalA] },
      { key: 'covered-b', text: '覆盖 B', goalIds: [goalB] },
    ]);
    board = mission(svc.state, version);
    expect(
      board.findings.filter((finding) =>
        ['promise_clause_uncovered', 'goal_outside_promise', 'promise_alignment_stale'].includes(
          finding.code,
        ),
      ),
    ).toEqual([]);
    expect(board.contract.alignment.status).toBe('current');

    // 修改承诺：记录过期，message 列出 staleReasons。
    svc.dispatch({
      type: 'update_node',
      nodeId: version,
      patch: { goal: '改过的交付' },
    });
    board = mission(svc.state, version);
    const stale = board.findings.find(
      (finding) => finding.code === 'promise_alignment_stale',
    );
    expect(stale).toMatchObject({ severity: 'warning', entityId: version });
    expect(stale?.message).toContain('promise_changed');
    expect(stale?.closeHint).toContain('rdhub align');
    expect(board.contract.alignment.status).toBe('stale');
  });

  it('对账发现按上限收敛：子句每类最多 5 条（超出合并），未映射目标最多 5 条', () => {
    const svc = makeService();

    const version = addVersionWithDelivery(svc, 'V0.1', '交付 A');
    const mapped = addVersionGoal(svc, version, '已映射目标');
    const clauses: AlignmentMapClauseInput[] = [
      { key: 'mapped', text: '覆盖目标', goalIds: [mapped] },
    ];
    for (let index = 0; index < 7; index += 1) {
      clauses.push({ key: `empty-${index}`, text: `空子句 ${index}`, goalIds: [] });
    }
    recordAlignment(svc, version, clauses);

    const uncovered = mission(svc.state, version).findings.filter(
      (finding) => finding.code === 'promise_clause_uncovered',
    );
    expect(uncovered).toHaveLength(5);
    expect(uncovered.filter((finding) => finding.message.includes('已合并'))).toHaveLength(1);
    expect(uncovered.find((finding) => finding.message.includes('已合并'))?.message).toContain(
      '3 条',
    );

    const versionB = addVersionWithDelivery(svc, 'V0.2', '交付 B');
    for (let index = 0; index < 7; index += 1) {
      addVersionGoal(svc, versionB, `目标 ${index}`);
    }
    recordAlignment(svc, versionB, [{ key: 'empty', text: '空子句', goalIds: [] }]);
    expect(
      mission(svc.state, versionB).findings.filter(
        (finding) => finding.code === 'goal_outside_promise',
      ),
    ).toHaveLength(5);
  });

  it('对账发现原样进入判断台 finding 与交付审查 mission 条目', () => {
    const svc = makeService();
    const version = addVersionWithDelivery(svc, 'V0.1', '这一版交付对账');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    const goal = svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    })[0]!.nodeId!;
    recordAlignment(svc, version, [{ key: 'empty', text: '空子句', goalIds: [] }]);

    const inbox = buildInbox(svc.state, { generatedAt: GENERATED_AT });
    const inboxEntries = inbox.entries.filter(
      (entry) =>
        entry.sourceId === 'promise_clause_uncovered' ||
        entry.sourceId === 'goal_outside_promise',
    );
    expect(inboxEntries).toHaveLength(2);
    expect(inboxEntries.every((entry) => entry.type === 'finding')).toBe(true);
    expect(inboxEntries.every((entry) => entry.severity === 'warning')).toBe(true);
    expect(
      inboxEntries.find((entry) => entry.sourceId === 'promise_clause_uncovered')?.entityId,
    ).toBe(`${version}:empty`);
    expect(
      inboxEntries.find((entry) => entry.sourceId === 'goal_outside_promise')?.entityId,
    ).toBe(goal);

    const review = buildDeliveryReview(svc.state, version, {
      generatedAt: GENERATED_AT,
    });
    const missionEntries = [...review.blocking, ...review.warning].filter(
      (entry) =>
        entry.source === 'mission' &&
        (entry.code === 'promise_clause_uncovered' ||
          entry.code === 'goal_outside_promise'),
    );
    expect(missionEntries.map((entry) => entry.code)).toEqual([
      'promise_clause_uncovered',
      'goal_outside_promise',
    ]);
    expect(missionEntries.every((entry) => entry.severity === 'warning')).toBe(true);
    expect(review.warning.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(['promise_clause_uncovered', 'goal_outside_promise']),
    );
  });

  it('固定排序：blocking 按规则顺序在前，warning 在后', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });
    const board = buildMissionBoard(svc.state, version, {
      generatedAt: GENERATED_AT,
      versionQa: [
        {
          id: 'qa-open',
          versionId: version,
          question: '待定问题',
          answer: '讨论中',
          confirmed: false,
        },
      ],
    });

    expect(board.findings.map((entry) => entry.code)).toEqual([
      'expectation_missing',
      'unmitigated_high_risk',
      'unconfirmed_qa',
    ]);
    expect(board.findings.map((entry) => entry.severity)).toEqual([
      'blocking',
      'blocking',
      'warning',
    ]);
  });
});

describe('任务台回合回流汇总', () => {
  function roundContext(planId: string, state: Parameters<typeof buildMissionBoard>[0]) {
    return createSystemContext({
      ids: createSequentialIds(1000),
      clock: () => state.project.updatedAt,
      actor: { id: 'tester', type: 'user' },
      plan: { id: planId, reason: '测试回合' },
    });
  }

  it('按 work:<itemId>:<revision> 汇总最近回合裁决与 handoff 状态', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });

    const roundRevision = svc.state.project.revision;
    const workPlanId = `work:${item}:${roundRevision}`;
    const worked = simulatePlan(
      svc.state,
      [
        { type: 'change_status', nodeId: item, to: 'review' },
        { type: 'complete_node', nodeId: item },
      ],
      roundContext(workPlanId, svc.state),
    );
    expect(worked.ok).toBe(true);

    const pending = mission(worked.state, version);
    expect(pending.rounds).toHaveLength(1);
    expect(pending.rounds[0]).toMatchObject({
      itemId: item,
      itemName: '事项',
      revision: roundRevision,
      workPlanId,
      handoffPlanId: `handoff:${item}:${roundRevision}`,
      verdict: 'accept',
      handoff: 'pending',
    });

    const handoff = draftMissionHandoff(
      worked.state,
      item,
      { verdict: 'accept', reason: '验收通过' },
      { revision: roundRevision },
    );
    expect(handoff.commands.length).toBeGreaterThan(0);
    const handed = simulatePlan(
      worked.state,
      handoff.commands,
      roundContext(handoff.planId, worked.state),
    );
    expect(handed.ok).toBe(true);

    const applied = mission(handed.state, version);
    expect(applied.rounds[0]?.handoff).toBe('applied');
    expect(applied.rounds[0]?.verdict).toBe('accept');
  });

  it('只汇总版本范围内的事项，固定按 revision 倒序并限量', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const inside = addNode(svc, version, '范围内', { status: 'in_progress' });
    const outside = addNode(svc, svc.rootId, '范围外', { status: 'in_progress' });

    let state = svc.state;
    for (const [index, item] of [inside, outside].entries()) {
      const planId = `work:${item}:${state.project.revision}`;
      const applied = simulatePlan(
        state,
        [{ type: 'add_progress_record', nodeId: item, kind: 'implementation', content: `记录 ${index}` }],
        roundContext(planId, state),
      );
      expect(applied.ok).toBe(true);
      // 用预演后的状态继续，保证 revision 递增。
      state = applied.state;
    }

    const board = mission(state, version);
    expect(board.rounds.map((round) => round.itemId)).toEqual([inside]);
  });

  it('没有回合事件时 rounds 为空数组', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');
    expect(mission(svc.state, version).rounds).toEqual([]);
  });
});

describe('draftMissionPlan 任务台变更集', () => {
  const forbidden = new Set(['complete_node', 'cancel_node', 'delete_node']);

  function addSystem(svc: ReturnType<typeof makeService>, name: string): string {
    svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name, type: 'system' },
    });
    const system = Object.values(svc.state.systems).find((record) => record.name === name);
    if (!system) throw new Error(`系统未创建：${name}`);
    return system.id;
  }

  /** 模拟人补全 TODO：所有以 TODO: 开头的字符串替换成可读内容。 */
  function fillTodo(value: unknown): unknown {
    if (typeof value === 'string') {
      return value.startsWith('TODO:') ? value.replace(/^TODO:.*/, '已补全') : value;
    }
    if (Array.isArray(value)) return value.map((entry) => fillTodo(entry));
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
          key,
          fillTodo(entry),
        ]),
      );
    }
    return value;
  }

  function planContext() {
    return createSystemContext({
      ids: createSequentialIds(),
      clock: () => '2026-12-01T00:00:00.000Z',
      actor: { id: 'tester', type: 'user' },
      plan: { id: 'mission:test', reason: '测试任务台变更集' },
    });
  }

  it('空版本也能产出合法骨架：含 TODO、可预演且不含不可逆命令', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');

    const commands = draftMissionPlan(svc.state, version);
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.every((command) => !forbidden.has(command.type))).toBe(true);
    expect(commands.some((command) => command.type === 'set_version_expectation')).toBe(true);
    expect(JSON.stringify(commands)).toContain('TODO:');

    // 内部已预演；这里显式再预演一次，确认返回的骨架一定可应用。
    const result = simulatePlan(svc.state, commands, planContext());
    expect(result.ok).toBe(true);
  });

  it('填完 TODO 后可被 plan check 通过；基线 revision 过期则阻塞', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');
    const commands = fillTodo(draftMissionPlan(svc.state, version)) as Command[];

    const findings = checkPlan(svc.state, commands, planContext(), {
      target: version,
      expectedRevision: svc.state.project.revision,
    });
    expect(findings.filter((finding) => finding.severity === 'blocking')).toEqual([]);

    const stale = checkPlan(svc.state, commands, planContext(), {
      target: version,
      expectedRevision: svc.state.project.revision - 1,
    });
    expect(stale.some((finding) => finding.code === 'baseline_stale')).toBe(true);
    expect(
      stale.find((finding) => finding.code === 'baseline_stale')?.severity,
    ).toBe('blocking');
  });

  it('绝不生成 complete / cancel / delete，即使有已完成缺证据与高风险', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const item = addNode(svc, version, '已完成事项', { status: 'in_progress' });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 1 });
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId: item });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: item,
      description: '必要条件',
      required: true,
    });
    addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high' },
    });

    const commands = draftMissionPlan(svc.state, version);
    expect(commands.every((command) => !forbidden.has(command.type))).toBe(true);
    expect(commands.some((command) => command.type === 'submit_evidence')).toBe(true);
    expect(commands.some((command) => command.type === 'update_node')).toBe(true);
  });

  it('唯一系统才自动关联，多个系统不猜', () => {
    const one = makeService();
    const oneVersion = addVersion(one, 'V');
    one.dispatch({
      type: 'set_version_expectation',
      versionId: oneVersion,
      expectation: '预期',
    });
    const system = addSystem(one, '唯一系统');
    addNode(one, oneVersion, '事项', { status: 'in_progress' });
    const oneCommands = draftMissionPlan(one.state, oneVersion);
    expect(
      oneCommands.some(
        (command) => command.type === 'link_system' && command.systemId === system,
      ),
    ).toBe(true);

    const many = makeService();
    const manyVersion = addVersion(many, 'V');
    many.dispatch({
      type: 'set_version_expectation',
      versionId: manyVersion,
      expectation: '预期',
    });
    addSystem(many, '系统 A');
    addSystem(many, '系统 B');
    addNode(many, manyVersion, '事项', { status: 'in_progress' });
    const manyCommands = draftMissionPlan(many.state, manyVersion);
    expect(manyCommands.some((command) => command.type === 'link_system')).toBe(false);
  });

  it('唯一目标才挂载，多个候选目标不猜', () => {
    const one = makeService();
    const oneVersion = addVersion(one, 'V');
    one.dispatch({
      type: 'set_version_expectation',
      versionId: oneVersion,
      expectation: '预期',
    });
    const item = addNode(one, oneVersion, '事项', { status: 'in_progress' });
    one.dispatch({
      type: 'create_goal',
      name: '唯一目标',
      content: '内容',
      scope: 'version',
      versionId: oneVersion,
    });
    const goal = Object.values(one.state.goals).find((record) => record.name === '唯一目标')!;
    const oneCommands = draftMissionPlan(one.state, oneVersion);
    expect(
      oneCommands.some(
        (command) =>
          command.type === 'link_goal_item' &&
          command.goalId === goal.id &&
          command.nodeId === item,
      ),
    ).toBe(true);

    const many = makeService();
    const manyVersion = addVersion(many, 'V');
    many.dispatch({
      type: 'set_version_expectation',
      versionId: manyVersion,
      expectation: '预期',
    });
    addNode(many, manyVersion, '事项', { status: 'in_progress' });
    for (const name of ['目标 A', '目标 B']) {
      many.dispatch({
        type: 'create_goal',
        name,
        content: '内容',
        scope: 'version',
        versionId: manyVersion,
      });
    }
    const manyCommands = draftMissionPlan(many.state, manyVersion);
    expect(manyCommands.some((command) => command.type === 'link_goal_item')).toBe(false);
    expect(manyCommands.some((command) => command.type === 'create_goal')).toBe(false);
  });
});
