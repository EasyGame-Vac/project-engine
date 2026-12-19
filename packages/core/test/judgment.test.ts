import { describe, expect, it } from 'vitest';
import {
  DELIVERY_SCHEMA_VERSION,
  JUDGMENT_SCHEMA_VERSION,
  SCOPE_SCHEMA_VERSION,
  assertProposalApplicable,
  buildDeliveryJudgment,
  buildDeliveryProposalCommand,
  buildJudgment,
  buildReviewProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  deliveryShipStatus,
  parseDeliveryDraft,
  parseReviewDraft,
  projectChanges,
  projectFindings,
  simulatePlan,
  type Judgment,
} from '../src/index.js';
import {
  FIXED_START,
  addNode,
  catchDomainError,
  makeService,
  submitForReview,
} from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Service = ReturnType<typeof makeService>;

function judgment(svc: Service, target: string): Judgment {
  return buildJudgment(svc.state, target, { generatedAt: GENERATED_AT });
}

/** 与命令层无关的稳定上下文：顺序 id + 步进时钟，便于重复构建。 */
function proposalContext() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'reviewer', type: 'user' },
  });
}

/** 一个带必要 / 可选条件的事项，事件与 revision 都由命令层产生。 */
function makeReviewTarget(svc: Service, name = '待审查事项') {
  const itemId = addNode(svc, svc.state.project.rootId, name, { status: 'in_progress' });
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '测试通过', required: true });
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '文档更新', required: false });
  const [required, optional] = svc.state.items[itemId]!.criteria;
  return { itemId, required: required!, optional: optional! };
}

function buildProposal(svc: Service, itemId: string, draft: unknown) {
  return buildReviewProposalCommand(
    svc.state,
    { item: itemId, draft },
    proposalContext(),
  );
}

describe('判断请求 judgment/v1', () => {
  it('非 review 事项返回 decision:null 与原因，不伪造请求；只读且输出稳定', () => {
    expect(JUDGMENT_SCHEMA_VERSION).toBe('judgment/v1');

    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '进行中的事项', {
      status: 'in_progress',
    });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '测试通过', required: true });

    const before = svc.state;
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const first = judgment(svc, item);
    const second = judgment(svc, item);

    expect(first.schemaVersion).toBe(JUDGMENT_SCHEMA_VERSION);
    expect(first.decision).toBeNull();
    expect(first.reason).toContain('in_progress');
    expect(first.reason).toContain('review');
    expect(first.item).toEqual({ id: item, name: '进行中的事项', status: 'in_progress' });
    expect(first.sources).toEqual({
      brief: 'brief/v1',
      review: 'review/v1',
      findings: 'finding/v1',
    });
    // 同一状态输出确定。
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    // 只读：不产生事件、不推进 revision。
    expect(svc.state).toBe(before);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('信封带完成策略现状与未满足项：无策略为空，有策略引用同一投影；只读且稳定', () => {
    const svc = makeService();
    const version = addNode(svc, svc.state.project.rootId, '策略版本', { type: 'version' });
    const itemId = addNode(svc, version, '策略事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: itemId,
      description: '测试通过',
      required: true,
    });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    submitForReview(svc, itemId);

    const empty = judgment(svc, itemId);
    expect(empty.decision).not.toBeNull();
    expect(empty.policy.empty).toBe(true);
    expect(empty.policy.source).toBeNull();
    expect(empty.policy.requirements).toEqual([]);
    expect(empty.policy.hints).toEqual([]);
    expect(empty.policy.satisfied).toBe(true);

    svc.dispatch({
      type: 'record_completion_policy',
      versionId: version,
      requirements: ['require_check'],
      reason: '本版必须有新鲜检查',
    });
    const before = JSON.stringify(svc.state);

    const first = judgment(svc, itemId);
    const second = judgment(svc, itemId);
    expect(first.policy.empty).toBe(false);
    expect(first.policy.source?.versionId).toBe(version);
    expect(first.policy.satisfied).toBe(false);
    expect(first.policy.unmetTotal).toBe(1);
    expect(first.policy.requirements.map((entry) => entry.code)).toEqual(['require_check']);
    expect(first.policy.requirements[0]!.unmet[0]!.criterionId).toBe(criterionId);
    expect(first.policy.requirements[0]!.closeHint).toContain('rdhub check');
    expect(first.policy.hints.map((hint) => hint.code)).toEqual(['require_check']);

    // 同一 revision 与 generatedAt 输出稳定；只读，不产生事件。
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('review 事项逐条必要条件给出证据、最新检查（含 fail / stale）、最近改动、历史发现与可证伪提示', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '待验收事项', {
      status: 'in_progress',
    });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '测试通过', required: true });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '文档已更新', required: false });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '没有检查', required: true });
    const [required, optional] = svc.state.items[item]!.criteria;

    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/test-report.md',
      criterionIds: [required!.id],
    });
    const evidenceId = svc.state.items[item]!.evidence[0]!.id;
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: required!.id,
      command: 'pnpm test',
      exitCode: 1,
    });
    const changeRevision = svc.state.project.revision + 1;
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '实现改动',
      files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
    });
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '证据不足',
      findings: [
        {
          criterionId: required!.id,
          status: 'fail',
          kind: 'evidence',
          evidenceId,
          note: '报告没有覆盖边界',
        },
      ],
    });
    const finding = projectFindings(svc.state)[0]!;
    svc.dispatch({
      type: 'resolve_finding',
      findingId: finding.findingId,
      resolution: 'fixed',
      reason: '已补充边界说明',
    });
    // 改描述会重置条件状态并产生时效锚点：之前的检查因此过期。
    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId: required!.id,
      description: '测试通过（口径更新）',
    });
    submitForReview(svc, item);

    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;
    const first = judgment(svc, item);
    const second = judgment(svc, item);

    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    expect(first.item.status).toBe('review');
    expect(first.reason).toBe('事项处于 review：等待审查结论');
    const decision = first.decision;
    expect(decision).not.toBeNull();
    if (decision === null) throw new Error('review 事项必须有判断请求');

    // 只列必要条件，可选条件不进入判断请求。
    expect(decision.criteria.map((entry) => entry.criterionId)).toEqual(
      svc.state.items[item]!.criteria
        .filter((criterion) => criterion.required)
        .map((criterion) => criterion.id),
    );
    expect(decision.criteria.some((entry) => entry.criterionId === optional!.id)).toBe(false);
    expect(decision.criteria.every((entry) => entry.required)).toBe(true);

    const checked = decision.criteria.find((entry) => entry.criterionId === required!.id)!;
    expect(checked.description).toBe('测试通过（口径更新）');
    expect(checked.evidence.map((entry) => entry.uri)).toEqual(['docs/test-report.md']);
    expect(checked.check).toMatchObject({
      criterionId: required!.id,
      outcome: 'stale',
      command: 'pnpm test',
      exitCode: 1,
      revision: expect.any(Number),
      occurredAt: expect.any(String),
    });
    expect(checked.latestChangeRevision).toBe(changeRevision);
    expect(checked.findings).toHaveLength(1);
    expect(checked.findings[0]).toMatchObject({
      findingId: finding.findingId,
      criterionId: required!.id,
      findingStatus: 'fail',
      kind: 'evidence',
      note: '报告没有覆盖边界',
      // 已处置的发现仍作为历史出现，并带处置结果。
      status: 'resolved',
    });
    expect(checked.findings[0]!.latestResolution?.resolution).toBe('fixed');
    expect(checked.falsification.hints).toContain('check_stale');

    // 没有检查：显式 none + null，而不是 0；没有发现为空数组。
    const unchecked = decision.criteria.find((entry) => entry.description === '没有检查')!;
    expect(unchecked.check).toMatchObject({
      outcome: 'none',
      command: null,
      exitCode: null,
      revision: null,
      occurredAt: null,
      timedOut: false,
      durationMs: null,
    });
    expect(unchecked.evidence).toEqual([]);
    expect(unchecked.findings).toEqual([]);
    expect(unchecked.falsification.hints).toContain('no_check');

    // 最近改动与审查历史直接来自 review/v1 投影。
    expect(decision.changes.count).toBe(1);
    expect(decision.changes.records[0]!.commit).toBe('a'.repeat(40));
    expect(decision.changes.stats).toEqual({ files: 1, additions: 3, deletions: 1 });
    expect(decision.latestReview?.verdict).toBe('reject');
    expect(decision.history).toHaveLength(1);
    expect(decision.openFindings).toEqual([]);
    expect(decision.openFindingsTotal).toBe(0);
    expect(decision.contract.progress.strategyVersion).toBeTruthy();
    expect(Array.isArray(decision.openQuestions)).toBe(true);
    expect(Array.isArray(decision.gaps)).toBe(true);
    expect(decision.inquiries.entries).toEqual([]);
    expect(decision.contractDeviations.contractId).toBeNull();
  });

  it('没有检查 / 改动 / 发现时保持未知（null / none），不把未知写成 0', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '空白待验收事项');
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '待验证', required: true });
    submitForReview(svc, item);

    const request = judgment(svc, item);
    const decision = request.decision;
    if (decision === null) throw new Error('review 事项必须有判断请求');
    const criterion = decision.criteria[0]!;
    expect(criterion.check.outcome).toBe('none');
    expect(criterion.check.exitCode).toBeNull();
    expect(criterion.check.durationMs).toBeNull();
    expect(criterion.latestChangeRevision).toBeNull();
    expect(criterion.falsification.latestReviewRevision).toBeNull();
    expect(decision.latestReview).toBeNull();
    expect(decision.history).toEqual([]);
    // 空集合的计数是已知的 0，而不是未知。
    expect(decision.changes.count).toBe(0);
    expect(decision.changes.stats).toEqual({ files: 0, additions: 0, deletions: 0 });
  });

  it('事项不存在 / 已删除 / 非事项都 fail fast', () => {
    const svc = makeService();
    expect(catchDomainError(() => judgment(svc, 'missing-item')).code).toBe('NODE_NOT_FOUND');

    const deleted = addNode(svc, svc.state.project.rootId, '待删除事项');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    expect(catchDomainError(() => judgment(svc, deleted)).code).toBe('NODE_NOT_FOUND');

    // 版本不是事项：开工包只解析事项表，直接拒绝而不是伪造空请求。
    expect(catchDomainError(() => judgment(svc, svc.state.project.rootId)).code).toBe(
      'NODE_NOT_FOUND',
    );
  });
});

describe('结构化预审草案 → 提案', () => {
  it('合法草案只生成一条 record_proposal（内含一条 record_review），落库后事项 / 证据 / 条件 / 发现零变化', () => {
    const svc = makeService();
    const { itemId, required } = makeReviewTarget(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'docs/report.md',
      criterionIds: [required.id],
    });
    const evidenceId = svc.state.items[itemId]!.evidence[0]!.id;
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'a'.repeat(40),
      summary: '实现改动',
      files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
    });
    const changeId = projectChanges(svc.state)[0]!.changeId;
    submitForReview(svc, itemId);
    // 先有一条历史审查与发现，验证提案不会改动发现投影。
    svc.dispatch({
      type: 'record_review',
      itemId,
      verdict: 'reject',
      reason: '旧结论',
      findings: [{ criterionId: required.id, status: 'concern', note: '旧发现' }],
    });

    const draft = {
      verdict: 'reject',
      reason: '证据未覆盖边界',
      findings: [
        {
          criterionId: required.id,
          status: 'fail',
          kind: 'evidence',
          evidenceId,
          changeId,
          note: '缺少边界用例',
        },
      ],
      proposalId: 'proposal:review-1',
      intent: '记录一次预审',
    };
    const built = buildProposal(svc, itemId, draft);
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('合法草案必须生成提案');

    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toHaveLength(1);
    expect(built.command.commands[0]!.type).toBe('record_review');
    expect(built.reviewCommand).toMatchObject({
      type: 'record_review',
      itemId,
      verdict: 'reject',
      reason: '证据未覆盖边界',
    });
    expect(built.reviewCommand.findings).toEqual([
      {
        criterionId: required.id,
        status: 'fail',
        kind: 'evidence',
        evidenceId,
        changeId,
        note: '缺少边界用例',
      },
    ]);
    // 内嵌命令只记录审查事实：预演 diff 必须为零。
    expect(built.diff).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(built.blocking).toBe(0);

    const beforeItem = svc.state.items[itemId]!;
    const beforeFindings = projectFindings(svc.state);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    svc.dispatch(built.command);

    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events).toHaveLength(eventCount + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
    // 提案不是执行：事项、证据、条件与发现投影都必须是原对象 / 原值。
    expect(svc.state.items[itemId]).toBe(beforeItem);
    expect(projectFindings(svc.state)).toEqual(beforeFindings);
    expect(svc.state.events.filter((event) => event.type === 'review.recorded')).toHaveLength(
      1,
    );
  });

  it('引用或字段非法时返回稳定错误码：条件 / 状态 / 类型 / 证据 / 改动 / 理由', () => {
    const svc = makeService();
    const { itemId, required, optional } = makeReviewTarget(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'docs/report.md',
      criterionIds: [required.id],
    });
    const evidenceId = svc.state.items[itemId]!.evidence[0]!.id;
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'b'.repeat(40),
      summary: '本事项改动',
      files: [{ path: 'src/b.ts' }],
    });
    const otherItem = addNode(svc, svc.state.project.rootId, '别的事项', {
      status: 'in_progress',
    });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: otherItem,
      description: '别的条件',
      required: true,
    });
    const otherCriterion = svc.state.items[otherItem]!.criteria[0]!.id;
    svc.dispatch({
      type: 'record_change',
      itemId: otherItem,
      commit: 'c'.repeat(40),
      summary: '别的事项改动',
      files: [{ path: 'src/c.ts' }],
    });
    const otherChangeId = projectChanges(svc.state).find(
      (change) => change.itemId === otherItem,
    )!.changeId;

    const error = (draft: unknown) =>
      catchDomainError(() => buildProposal(svc, itemId, draft));

    const foreignCriterion = error({
      verdict: 'reject',
      reason: '条件不属于该事项',
      findings: [{ criterionId: otherCriterion, status: 'fail' }],
    });
    expect(foreignCriterion.code).toBe('NODE_NOT_FOUND');
    expect(foreignCriterion.message).toContain(otherCriterion);

    const badStatus = error({
      verdict: 'reject',
      reason: '状态非法',
      findings: [{ criterionId: required.id, status: 'maybe' }],
    });
    expect(badStatus.code).toBe('INVALID_ARGUMENT');
    expect(badStatus.message).toContain('status');

    const badKind = error({
      verdict: 'reject',
      reason: '类型非法',
      findings: [{ criterionId: required.id, status: 'fail', kind: 'guess' }],
    });
    expect(badKind.code).toBe('INVALID_ARGUMENT');
    expect(badKind.message).toContain('kind');

    const foreignEvidence = error({
      verdict: 'reject',
      reason: '证据不属于该条件',
      findings: [{ criterionId: optional.id, status: 'fail', evidenceId }],
    });
    expect(foreignEvidence.code).toBe('INVALID_ARGUMENT');
    expect(foreignEvidence.message).toContain('不属于该条件');

    const foreignChange = error({
      verdict: 'reject',
      reason: '改动不属于该事项',
      findings: [{ criterionId: required.id, status: 'fail', changeId: otherChangeId }],
    });
    expect(foreignChange.code).toBe('INVALID_ARGUMENT');
    expect(foreignChange.message).toContain('不属于该事项');

    const emptyReason = error({ verdict: 'reject', reason: '   ' });
    expect(emptyReason.code).toBe('INVALID_ARGUMENT');
    expect(emptyReason.message).toContain('reason');
  });

  it('基线过期返回 VERSION_CONFLICT，草案不落库', () => {
    const svc = makeService();
    const { itemId } = makeReviewTarget(svc);
    submitForReview(svc, itemId);
    const revision = svc.revision;

    const stale = catchDomainError(() =>
      buildProposal(svc, itemId, {
        verdict: 'approve',
        reason: '通过',
        proposalId: 'proposal:stale',
        baselineRevision: revision - 1,
      }),
    );

    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.message).toContain('已过期');
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(0);
  });

  it('重复 proposalId 由 record_proposal 命令层拒绝', () => {
    const svc = makeService();
    const { itemId } = makeReviewTarget(svc);
    const draft = { verdict: 'approve', reason: '通过', proposalId: 'proposal:dup' };

    const first = buildProposal(svc, itemId, draft);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('首次草案必须生成提案');
    svc.dispatch(first.command);

    const second = buildProposal(svc, itemId, draft);
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error('重复 id 在构建阶段不拦截，交给命令层');
    const revision = svc.revision;
    const duplicate = catchDomainError(() => svc.dispatch(second.command));

    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.message).toContain('proposal:dup');
    expect(svc.revision).toBe(revision);
  });

  it('草案结构未知字段 / 缺少提案 id / 事项不存在 fail fast；parseReviewDraft 归一化省略字段', () => {
    const svc = makeService();
    const { itemId } = makeReviewTarget(svc);

    const unknown = catchDomainError(() =>
      buildProposal(svc, itemId, { verdict: 'approve', reason: '通过', extra: true }),
    );
    expect(unknown.code).toBe('INVALID_ARGUMENT');
    expect(unknown.message).toContain('extra');

    const missingProposalId = catchDomainError(() =>
      buildProposal(svc, itemId, { verdict: 'approve', reason: '通过' }),
    );
    expect(missingProposalId.code).toBe('INVALID_ARGUMENT');
    expect(missingProposalId.message).toContain('提案 id');

    const missingItem = catchDomainError(() =>
      buildProposal(svc, 'missing-item', {
        verdict: 'approve',
        reason: '通过',
        proposalId: 'proposal:missing-item',
      }),
    );
    expect(missingItem.code).toBe('NODE_NOT_FOUND');

    expect(
      parseReviewDraft({
        verdict: 'approve',
        reason: '  通过  ',
        findings: [{ criterionId: ' c1 ', status: 'pass' }],
      }),
    ).toEqual({
      verdict: 'approve',
      reason: '通过',
      findings: [{ criterionId: 'c1', status: 'pass' }],
    });
  });
});

// ---------------------------------------------------------------------------
// 版本交付判断：同一模式的第二个判断类型
// ---------------------------------------------------------------------------

function addVersion(svc: Service, name = 'V0.1'): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

/** 应用提案的上下文：与 CLI plan apply 同口径，带 plan 元信息。 */
function applyContext(proposal: { planId: string; reason: string }) {
  return createSystemContext({
    ids: createSequentialIds(20_000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'applier', type: 'user' },
    plan: { id: proposal.planId, reason: proposal.reason },
  });
}

describe('版本交付判断包 judgment/v1（targetKind=version）', () => {
  it('组合 delivery/v1、对账、范围、记忆与未答问询；只读且输出稳定', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'update_node',
      nodeId: version,
      patch: { goal: '这一版交付范围' },
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '这一版可以交付',
    });
    const goalId = svc.dispatch({
      type: 'create_goal',
      name: '目标 A',
      content: '目标 A 的内容',
      scope: 'version',
      versionId: version,
    })[0]!.nodeId!;
    svc.dispatch({
      type: 'record_alignment',
      versionId: version,
      promise: '这一版交付范围',
      clauses: [
        { key: 'c1', text: '已覆盖子句', goalIds: [goalId] },
        { key: 'c2', text: '未覆盖子句', goalIds: [] },
      ],
      supportGoals: [],
      reason: '核对版本交付与目标映射',
    });
    addNode(svc, version, '版本内事项', { status: 'in_progress' });

    const before = svc.state;
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const first = buildDeliveryJudgment(svc.state, version, { generatedAt: GENERATED_AT });
    const second = buildDeliveryJudgment(svc.state, 'V0.1', { generatedAt: GENERATED_AT });

    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    // 只读：不产生事件、不推进 revision、不替换 state。
    expect(svc.state).toBe(before);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    expect(first.schemaVersion).toBe(JUDGMENT_SCHEMA_VERSION);
    expect(first.targetKind).toBe('version');
    expect(first.sources).toEqual({
      delivery: 'delivery/v1',
      brief: 'brief/v1',
      scope: 'scope/v1',
    });
    expect(first.delivery.schemaVersion).toBe(DELIVERY_SCHEMA_VERSION);
    expect(first.scope.schemaVersion).toBe(SCOPE_SCHEMA_VERSION);

    // blocking / warning 带关闭提示；未完成事项来自 delivery/v1 固定规则。
    const blocking = first.delivery.blocking.find((entry) => entry.code === 'unfinished_items');
    expect(blocking).toBeDefined();
    expect(blocking!.closeHint.length).toBeGreaterThan(0);
    expect(
      [...first.delivery.blocking, ...first.delivery.warning].every(
        (entry) => entry.closeHint.length > 0,
      ),
    ).toBe(true);

    // 对账、范围、记忆与问询直接来自各自投影。
    expect(first.alignment.counts.clauses).toBe(2);
    expect(first.alignment.counts.covered).toBe(1);
    expect(first.scope.version.id).toBe(version);
    expect(first.scope.alignment.alignmentId).not.toBeNull();
    expect(first.memory.versionId).toBe(version);
    expect(first.memory.entries.map((entry) => entry.kind)).toContain('version_expectation');
    expect(first.inquiries.entries).toEqual([]);

    // 当前 revision 没有 ship 裁决；两种裁决都允许由人记录。
    expect(first.ship).toMatchObject({ state: 'missing', current: false, latest: null });
    expect(first.ship.message).toContain('没有 ship 裁决');
    expect(first.allowed.ship.allowed).toBe(true);
    expect(first.allowed.hold.allowed).toBe(true);
    // blocking 只作为 ship 的注意事项，不改变命令层合法性。
    expect(first.allowed.ship.reasons.join(' ')).toContain('blocking');
    expect(first.reason).toContain('ship');
    expect(first.reason).toContain('hold');
  });

  it('hold 记录后判断包明确 hold，并且后续写入不会自动解除', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'record_delivery',
      versionId: version,
      decision: 'hold',
      reason: '阻塞未清',
    });

    const held = buildDeliveryJudgment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(held.ship.state).toBe('hold');
    expect(held.ship.current).toBe(false);
    expect(held.ship.latest?.decision).toBe('hold');
    expect(held.ship.message).toContain('不会自动解除');
    expect(held.allowed.ship.allowed).toBe(true);
    expect(held.allowed.ship.reasons.join(' ')).toContain('不会自动解除');

    // 其它写入推进 revision：hold 仍是 hold，只有人能重新裁决。
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '补充预期',
    });
    const after = buildDeliveryJudgment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(after.ship.state).toBe('hold');
    expect(after.ship.latest?.eventId).toBe(held.ship.latest?.eventId);
  });

  it('已取消 / 已完成版本不允许记录裁决；非版本目标 fail fast', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'cancel_node', nodeId: version, reason: '不再交付' });
    const cancelled = buildDeliveryJudgment(svc.state, version, { generatedAt: GENERATED_AT });
    expect(cancelled.allowed.ship.allowed).toBe(false);
    expect(cancelled.allowed.hold.allowed).toBe(false);
    expect(cancelled.allowed.ship.reasons.join(' ')).toContain('已取消');
    expect(cancelled.reason).toContain('不能记录交付裁决');

    const item = addNode(svc, svc.state.project.rootId, '普通事项');
    expect(
      catchDomainError(() =>
        buildDeliveryJudgment(svc.state, item, { generatedAt: GENERATED_AT }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
    expect(
      catchDomainError(() =>
        buildDeliveryJudgment(svc.state, '不存在的版本', { generatedAt: GENERATED_AT }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
  });
});

describe('交付裁决草案 → record_delivery 提案', () => {
  it('合法草案只生成一条 record_proposal（内含 record_delivery）；应用后只追加 delivery.recorded，不改版本状态或目标', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({ type: 'change_status', nodeId: version, to: 'in_progress' });
    svc.dispatch({
      type: 'create_goal',
      name: '目标 A',
      content: '目标 A 的内容',
      scope: 'version',
      versionId: version,
    });
    const beforeVersion = svc.state.versions[version]!;
    const beforeGoals = svc.state.goals;

    const built = buildDeliveryProposalCommand(
      svc.state,
      {
        version,
        draft: {
          decision: 'hold',
          reason: '阻塞未清',
          proposalId: 'proposal:delivery-1',
          intent: '先暂缓交付',
        },
      },
      proposalContext(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('合法草案必须生成提案');

    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toEqual([built.deliveryCommand]);
    expect(built.deliveryCommand).toMatchObject({
      type: 'record_delivery',
      versionId: version,
      decision: 'hold',
      reason: '阻塞未清',
    });
    // 内嵌命令只记录裁决事实：预演 diff 必须为零。
    expect(built.diff).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(built.blocking).toBe(0);

    const eventCount = svc.state.events.length;
    svc.dispatch(built.command);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');

    // 人批准后应用：只执行内嵌的 record_delivery。
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: built.proposalId,
      decision: 'approve',
    });
    const proposal = assertProposalApplicable(svc.state, built.proposalId);
    const applied = simulatePlan(svc.state, proposal.commands, applyContext(proposal));
    expect(applied.ok).toBe(true);

    const appended = applied.state.events.slice(eventCount).map((event) => event.type);
    expect(appended).toEqual(['plan.proposed', 'plan.approved', 'delivery.recorded']);
    // 版本状态与目标零变化：裁决只追加事件。
    expect(applied.state.versions[version]).toEqual(beforeVersion);
    expect(applied.state.goals).toEqual(beforeGoals);

    const status = deliveryShipStatus(applied.state, version);
    expect(status.state).toBe('hold');
    expect(status.latest?.decision).toBe('hold');
    expect(status.latest?.reason).toBe('阻塞未清');
  });

  it('草案校验：decision / reason / 未知字段 / 提案 id / 基线 / 目标种类都 fail fast', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, svc.state.project.rootId, '普通事项');
    const error = (draft: unknown, versionRef = version) =>
      catchDomainError(() =>
        buildDeliveryProposalCommand(svc.state, { version: versionRef, draft }, proposalContext()),
      );

    const badDecision = error({ decision: 'maybe', reason: '原因' });
    expect(badDecision.code).toBe('INVALID_ARGUMENT');
    expect(badDecision.message).toContain('decision');

    const emptyReason = error({ decision: 'ship', reason: '   ' });
    expect(emptyReason.code).toBe('INVALID_ARGUMENT');
    expect(emptyReason.message).toContain('reason');

    const unknown = error({ decision: 'ship', reason: '原因', extra: true });
    expect(unknown.code).toBe('INVALID_ARGUMENT');
    expect(unknown.message).toContain('extra');

    const missingProposalId = error({ decision: 'ship', reason: '原因' });
    expect(missingProposalId.code).toBe('INVALID_ARGUMENT');
    expect(missingProposalId.message).toContain('提案 id');

    const stale = error({
      decision: 'ship',
      reason: '原因',
      proposalId: 'proposal:stale',
      baselineRevision: svc.revision - 1,
    });
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(0);

    const notVersion = error({ decision: 'ship', reason: '原因', proposalId: 'p' }, item);
    expect(notVersion.code).toBe('NODE_NOT_FOUND');

    // 结构解析只去空白，不改 decision。
    expect(parseDeliveryDraft({ decision: 'ship', reason: '  通过  ' })).toEqual({
      decision: 'ship',
      reason: '通过',
    });
  });
});
