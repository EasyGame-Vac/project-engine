import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  RISK_DRAFT_SCHEMA_VERSION,
  RISK_REVIEW_SIGNAL_CODES,
  RISK_REVIEW_SIGNAL_SEVERITY,
  RISK_REVIEW_SCHEMA_VERSION,
  buildRiskProposalCommand,
  buildRiskReview,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseRiskDraft,
  riskDraftCommands,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

function context(riskId?: string) {
  const base = createSequentialIds(1000);
  return createSystemContext({
    ids:
      riskId === undefined
        ? base
        : {
            next(prefix: string) {
              return prefix === 'riskdisposition' ? riskId : base.next(prefix);
            },
          },
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'risk-propose', type: 'agent' },
  });
}

/** 取出提案内嵌命令并按 plan 上下文应用，模拟人 plan approve + plan apply。 */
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

function addRisk(
  svc: ProjectService,
  name = '第三方依赖不可用',
  metadata: Record<string, unknown> = {},
): string {
  return addNode(svc, svc.rootId, name, {
    type: 'risk',
    goal: '依赖服务宕机时交付延期',
    metadata,
  });
}

function evidenceEventId(svc: ProjectService): string {
  return svc.state.events.at(-1)!.eventId;
}

describe('风险复核 risk-review/v1', () => {
  it('空项目：固定字段、显式空态与只读合同', () => {
    const svc = makeService();
    const review = buildRiskReview(svc.state, { generatedAt: FIXED_START });

    expect(review.schemaVersion).toBe(RISK_REVIEW_SCHEMA_VERSION);
    expect(Object.keys(review).sort()).toEqual(
      [
        'assumptions',
        'contract',
        'counts',
        'generatedAt',
        'hints',
        'projectRevision',
        'risks',
        'schemaVersion',
        'scope',
        'today',
        'truncation',
      ].sort(),
    );
    expect(review.projectRevision).toBe(svc.revision);
    expect(review.today).toBe(FIXED_START.slice(0, 10));
    expect(review.scope).toEqual({ versionId: null, versionName: null });
    expect(review.risks).toEqual([]);
    expect(review.assumptions).toEqual([]);
    expect(review.counts.risks).toEqual({
      total: 0,
      open: 0,
      closed: 0,
      severity: { low: 0, medium: 0, high: 0, critical: 0, unknown: 0 },
    });
    expect(review.counts.dispositions).toEqual({ current: 0, expired: 0, none: 0 });
    expect(review.counts.signals.map((entry) => entry.code)).toEqual([
      ...RISK_REVIEW_SIGNAL_CODES,
    ]);
    expect(review.counts.signals.every((entry) => entry.count === 0)).toBe(true);
    expect(review.truncation.risks.truncated).toBe(false);
    expect(review.truncation.assumptions.truncated).toBe(false);
    expect(review.contract.schemaVersion).toBe(RISK_DRAFT_SCHEMA_VERSION);
    expect(review.contract.readOnly).toBe(true);
  });

  it('同一 revision 输出确定，且不修改 state', () => {
    const svc = makeService('复核项目');
    const riskId = addRisk(svc, '风险 A', { severity: 'high', mitigation: '降级方案' });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId,
      decision: 'mitigate',
      reason: '已有降级',
      reviewAt: '2026-01-01',
    });
    const before = JSON.stringify(svc.state);
    const options = { generatedAt: FIXED_START, today: '2026-06-01' };
    expect(buildRiskReview(svc.state, options)).toEqual(buildRiskReview(svc.state, options));
    expect(JSON.stringify(svc.state)).toBe(before);
  });

  it('没有处置：risk_disposition_missing，处置后计数显式 unknown 而不是 0', () => {
    const svc = makeService();
    const riskId = addRisk(svc, '没有处置的风险');
    const review = buildRiskReview(svc.state, { generatedAt: FIXED_START });
    const risk = review.risks.find((entry) => entry.riskId === riskId)!;

    expect(risk.disposition.status).toBe('none');
    expect(risk.counts).toEqual({
      sinceRevision: null,
      evidence: 'unknown',
      check: 'unknown',
      change: 'unknown',
      finding: 'unknown',
      inquiry: 'unknown',
    });
    expect(risk.signals.map((signal) => signal.code)).toContain('risk_disposition_missing');
    expect(risk.signals.find((signal) => signal.code === 'risk_mitigation_unverified')).toBeUndefined();
    expect(risk.severity).toBeNull();
    expect(review.counts.risks.severity.unknown).toBe(1);
  });

  it('过期处置：状态 expired，固定信号带 attention 严重度', () => {
    const svc = makeService();
    const riskId = addRisk(svc, '过期风险', { severity: 'high', mitigation: '降级' });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId,
      decision: 'mitigate',
      reason: '先降级',
      reviewAt: '2026-01-01',
    });
    const review = buildRiskReview(svc.state, {
      generatedAt: FIXED_START,
      today: '2026-06-01',
    });
    const risk = review.risks.find((entry) => entry.riskId === riskId)!;

    expect(risk.disposition.status).toBe('expired');
    expect(risk.disposition.decision).toBe('mitigate');
    expect(risk.disposition.reviewAt).toBe('2026-01-01');
    expect(risk.counts.sinceRevision).toBe(risk.disposition.revision);
    expect(risk.counts.evidence).toBe(0);
    const expired = risk.signals.find((signal) => signal.code === 'risk_disposition_expired')!;
    expect(expired.severity).toBe('attention');
    expect(expired.unknown).toBe(false);
    expect(risk.signals.map((signal) => signal.code)).toContain('risk_mitigation_unverified');
  });

  it('处置后的证据 / 检查 / 问询计数只数 revision 之后的事件', () => {
    const svc = makeService();
    const riskId = addRisk(svc, '活动计数风险');
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId,
      decision: 'watch',
      reason: '观察',
    });
    svc.dispatch({ type: 'submit_evidence', nodeId: riskId, uri: 'file://evidence.md' });
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: riskId,
      question: '是否需要回滚？',
      options: [{ label: '需要' }, { label: '不需要' }],
      blocking: true,
    });
    const review = buildRiskReview(svc.state, { generatedAt: FIXED_START });
    const risk = review.risks.find((entry) => entry.riskId === riskId)!;

    expect(risk.counts.evidence).toBe(1);
    expect(risk.counts.inquiry).toBe(1);
    expect(risk.counts.check).toBe(0);
    expect(risk.counts.change).toBe(0);
    expect(risk.counts.finding).toBe(0);
  });

  it('检查失败与未决发现进入固定信号', () => {
    const svc = makeService();
    const riskId = addRisk(svc, '检查失败风险');
    svc.dispatch({ type: 'add_criterion', nodeId: riskId, description: '冒烟通过' });
    const criterionId = svc.state.items[riskId]!.criteria[0]!.id;
    svc.dispatch({
      type: 'record_check',
      nodeId: riskId,
      criterionId,
      command: 'pnpm test',
      exitCode: 1,
    });
    const review = buildRiskReview(svc.state, { generatedAt: FIXED_START });
    const risk = review.risks.find((entry) => entry.riskId === riskId)!;

    expect(risk.signals.map((signal) => signal.code)).toContain('risk_check_failed');
    expect(risk.signals.find((signal) => signal.code === 'risk_check_failed')!.refs).toEqual([
      criterionId,
    ]);
  });

  it('关联事项已完成 / 无关联事项都是固定 info 信号', () => {
    const svc = makeService();
    const related = addNode(svc, svc.rootId, '受影响任务');
    const riskId = addRisk(svc, '有依赖的风险', { relatedItemIds: [related] });
    submitForReview(svc, related);
    svc.dispatch({ type: 'complete_node', nodeId: related, reason: '已完成' });

    const review = buildRiskReview(svc.state, { generatedAt: FIXED_START });
    const risk = review.risks.find((entry) => entry.riskId === riskId)!;
    expect(risk.relatedItemIds).toEqual([related]);
    expect(risk.signals.map((signal) => signal.code)).toContain('risk_related_item_completed');
    expect(risk.signals.find((signal) => signal.code === 'risk_related_item_completed')!.severity).toBe(
      'info',
    );
    expect(risk.signals.map((signal) => signal.code)).not.toContain('risk_no_related_items');

    const lonely = addRisk(svc, '孤立风险');
    const second = buildRiskReview(svc.state, { generatedAt: FIXED_START });
    const lonelyEntry = second.risks.find((entry) => entry.riskId === lonely)!;
    expect(lonelyEntry.signals.map((signal) => signal.code)).toContain('risk_no_related_items');
  });

  it('假设分节：memory 假设含 assumption/v1 状态，需求论证 assumption 含 falsify', () => {
    const svc = makeService();
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'assumption',
      text: '用户会接受默认超时',
      scope: 'project',
      reason: '来自访谈',
    });
    const conclusionId = svc.state.events
      .filter((event) => event.type === 'conclusion.recorded')
      .at(-1)!.payload['conclusionId'] as string;
    svc.dispatch({
      type: 'record_assumption_review',
      conclusionId,
      status: 'refuted',
      reason: '压测推翻',
    });
    svc.dispatch({
      type: 'record_requirement',
      versionId: svc.rootId,
      kind: 'assumption',
      text: '写入量低于 1k/s',
      falsify: '压测超过 1k/s',
    });

    const review = buildRiskReview(svc.state, {
      generatedAt: FIXED_START,
      version: svc.rootId,
    });
    const memory = review.assumptions.find((entry) => entry.source === 'memory')!;
    expect(memory.id).toBe(conclusionId);
    expect(memory.status).toBe('refuted');
    expect(memory.latestReview?.status).toBe('refuted');
    expect(memory.signals.map((signal) => signal.code)).toContain(
      'assumption_refuted_still_active',
    );

    const requirement = review.assumptions.find((entry) => entry.source === 'requirement')!;
    expect(requirement.status).toBe('active');
    expect(requirement.falsify).toBe('压测超过 1k/s');
    expect(requirement.signals.map((signal) => signal.code)).toContain('assumption_untested');
    expect(review.counts.assumptions.memory.refuted).toBe(1);
    expect(review.counts.assumptions.requirement.active).toBe(1);
  });

  it('limit 逐节截断但计数与提示仍按全量', () => {
    const svc = makeService();
    for (let index = 1; index <= 3; index += 1) addRisk(svc, `风险 ${index}`);
    const review = buildRiskReview(svc.state, { generatedAt: FIXED_START, limit: 1 });

    expect(review.risks).toHaveLength(1);
    expect(review.truncation.risks).toEqual({ total: 3, kept: 1, limit: 1, truncated: true });
    expect(review.counts.risks.total).toBe(3);
    expect(review.hints.find((hint) => hint.code === 'risk_disposition_missing')?.count).toBe(3);
  });

  it('非法参数：limit / today / 版本引用都 fail fast', () => {
    const svc = makeService();
    expect(catchDomainError(() => buildRiskReview(svc.state, { generatedAt: FIXED_START, limit: 0 })).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(
      catchDomainError(() => buildRiskReview(svc.state, { generatedAt: FIXED_START, today: '2026-02-30' })).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() => buildRiskReview(svc.state, { generatedAt: FIXED_START, version: '不存在' })).code,
    ).toBe('NODE_NOT_FOUND');
  });
});

describe('风险草案 risk-draft/v1', () => {
  const validDraft = () => ({
    schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
    reason: '复核风险',
    operations: [
      {
        type: 'record_risk_disposition',
        riskId: 'item_risk',
        decision: 'mitigate',
        reason: '先降级',
        reviewAt: '2026-12-31',
        evidence: ['evt_1'],
      },
      {
        type: 'record_assumption_review',
        conclusionId: 'conclusion_1',
        status: 'confirmed',
        reason: '已验证',
        evidence: ['evt_2'],
        evidenceUri: 'file://proof.md',
      },
      {
        type: 'record_inquiry',
        scope: 'item',
        scopeId: 'item_risk',
        question: '是否需要回滚？',
        options: [{ label: '需要', tradeoff: '更快恢复' }, { label: '不需要' }],
        recommendationIndex: 1,
        blocking: false,
      },
    ],
  });

  it('解析三条白名单操作并编译为现有命令；处置 / 假设 reason 带 evidence 后缀', () => {
    const draft = parseRiskDraft(validDraft());
    expect(draft.operations).toHaveLength(3);
    const commands = riskDraftCommands(draft);
    expect(commands.map((command) => command.type)).toEqual([
      'record_risk_disposition',
      'record_assumption_review',
      'record_inquiry',
    ]);
    expect(commands[0]).toMatchObject({
      type: 'record_risk_disposition',
      riskId: 'item_risk',
      decision: 'mitigate',
      reviewAt: '2026-12-31',
      reason: '先降级 [evidence: evt_1]',
    });
    expect(commands[1]).toMatchObject({
      type: 'record_assumption_review',
      conclusionId: 'conclusion_1',
      status: 'confirmed',
      reason: '已验证 [evidence: evt_2]',
      evidence: 'file://proof.md',
    });
    expect(commands[2]).toMatchObject({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: 'item_risk',
      blocking: false,
    });
  });

  it('空草案 / 未知操作 / 未知字段 / 重复目标都拒绝', () => {
    expect(
      catchDomainError(() =>
        parseRiskDraft({ schemaVersion: RISK_DRAFT_SCHEMA_VERSION, reason: 'x', operations: [] }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        parseRiskDraft({
          schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
          reason: 'x',
          operations: [{ type: 'delete_node', nodeId: 'x' }],
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        parseRiskDraft({
          schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
          reason: 'x',
          operations: [{ type: 'record_inquiry', scope: 'project', question: 'q', options: [{ label: 'a' }], blocking: true, extra: 1 }],
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        parseRiskDraft({
          schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
          reason: 'x',
          operations: [
            { type: 'record_risk_disposition', riskId: 'r', decision: 'watch', reason: 'a', evidence: ['e1'] },
            { type: 'record_risk_disposition', riskId: 'r', decision: 'accept', reason: 'b', evidence: ['e2'] },
          ],
        }),
      ).code,
    ).toBe('DUPLICATE');
  });

  it('同一草案跨操作重复引用事件 / 引用不存在的事件都拒绝', () => {
    expect(
      catchDomainError(() =>
        parseRiskDraft({
          schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
          reason: 'x',
          operations: [
            { type: 'record_risk_disposition', riskId: 'r1', decision: 'watch', reason: 'a', evidence: ['e1'] },
            { type: 'record_assumption_review', conclusionId: 'c1', status: 'confirmed', reason: 'b', evidence: ['e1'] },
          ],
        }),
      ).code,
    ).toBe('DUPLICATE');

    const svc = makeService();
    expect(
      catchDomainError(() =>
        buildRiskProposalCommand(
          svc.state,
          {
            draft: {
              schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
              reason: 'x',
              operations: [
                { type: 'record_risk_disposition', riskId: 'r1', decision: 'watch', reason: 'a', evidence: ['event_missing'] },
              ],
            },
            proposalId: 'proposal:missing-evidence',
          },
          context(),
        ),
      ).code,
    ).toBe('NODE_NOT_FOUND');
  });

  it('未知目标、过期基线都拒绝，不产生提案事件', () => {
    const svc = makeService();
    const unknownTarget = buildRiskProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
          reason: 'x',
          operations: [
            {
              type: 'record_risk_disposition',
              riskId: 'item_missing',
              decision: 'watch',
              reason: 'a',
              evidence: [evidenceEventId(svc)],
            },
          ],
        },
        proposalId: 'proposal:unknown-target',
      },
      context(),
    );
    expect(unknownTarget.ok).toBe(false);
    expect(unknownTarget.findings.some((finding) => finding.severity === 'blocking')).toBe(true);
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toEqual([]);

    const staleRiskId = addRisk(svc);
    const staleEvidenceId = evidenceEventId(svc);
    const stale = catchDomainError(() =>
      buildRiskProposalCommand(
        svc.state,
        {
          draft: {
            schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
            baseRevision: 0,
            reason: 'x',
            operations: [
              {
                type: 'record_risk_disposition',
                riskId: staleRiskId,
                decision: 'watch',
                reason: 'a',
                evidence: [staleEvidenceId],
              },
            ],
          },
          proposalId: 'proposal:stale',
        },
        context(),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toEqual([]);
  });

  it('端到端：propose → 人 approve → apply 后处置 / 假设审查 / 问询可读回，风险事实不变', () => {
    const svc = makeService();
    const riskId = addRisk(svc, '端到端风险', { severity: 'high', mitigation: '降级' });
    svc.dispatch({
      type: 'record_conclusion',
      kind: 'assumption',
      text: '依赖会稳定返回',
      scope: 'project',
    });
    const conclusionId = svc.state.events
      .filter((event) => event.type === 'conclusion.recorded')
      .at(-1)!.payload['conclusionId'] as string;
    const evidenceId = evidenceEventId(svc);
    const secondEvidenceId = svc.state.events.at(-2)!.eventId;

    const beforeRisk = svc.state.items[riskId]!;
    const beforeProgress = svc.progress(riskId);
    const beforeAcceptance = svc.acceptanceOf(riskId);

    const built = buildRiskProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
          reason: '复核风险与假设',
          intent: '记录处置、审查假设并问询',
          operations: [
            {
              type: 'record_risk_disposition',
              riskId,
              decision: 'mitigate',
              reason: '已有降级方案',
              reviewAt: '2026-12-31',
              evidence: [evidenceId],
            },
            {
              type: 'record_assumption_review',
              conclusionId,
              status: 'confirmed',
              reason: '已有证据',
              evidence: [secondEvidenceId],
            },
            {
              type: 'record_inquiry',
              scope: 'item',
              scopeId: riskId,
              question: '降级方案是否足够？',
              options: [{ label: '足够' }, { label: '不够' }],
              blocking: true,
            },
          ],
        },
        proposalId: 'proposal:risk-e2e',
      },
      context(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    svc.dispatch(built.command);
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(svc.state.events.filter((event) => event.type === 'risk.disposition_recorded')).toEqual([]);

    svc.dispatch({ type: 'resolve_proposal', proposalId: 'proposal:risk-e2e', decision: 'approve' });
    const applied = applyProposal(svc, 'proposal:risk-e2e');

    const dispositions = applied.state.events.filter(
      (event) => event.type === 'risk.disposition_recorded',
    );
    expect(dispositions).toHaveLength(1);
    const reviews = applied.state.events.filter((event) => event.type === 'assumption.reviewed');
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.payload['conclusionId']).toBe(conclusionId);
    expect(reviews[0]!.payload['status']).toBe('confirmed');
    const inquiries = applied.state.events.filter((event) => event.type === 'inquiry.recorded');
    expect(inquiries).toHaveLength(1);
    expect(inquiries[0]!.payload['scopeId']).toBe(riskId);

    const afterRisk = applied.state.items[riskId]!;
    expect(afterRisk.status).toBe(beforeRisk.status);
    expect(afterRisk.criteria).toEqual(beforeRisk.criteria);
    expect(afterRisk.evidence).toEqual(beforeRisk.evidence);
    expect(applied.progress(riskId)).toEqual(beforeProgress);
    expect(applied.acceptanceOf(riskId)).toEqual(beforeAcceptance);
  });

  it('dry-run 语义：构建提案只读，不修改 state、不写事件', () => {
    const svc = makeService();
    const riskId = addRisk(svc);
    const before = JSON.stringify(svc.state);
    const built = buildRiskProposalCommand(
      svc.state,
      {
        draft: {
          schemaVersion: RISK_DRAFT_SCHEMA_VERSION,
          reason: '只预演',
          operations: [
            {
              type: 'record_risk_disposition',
              riskId,
              decision: 'accept',
              reason: '影响可接受',
              evidence: [evidenceEventId(svc)],
            },
          ],
        },
        proposalId: 'proposal:dry-run',
      },
      context(),
    );
    expect(built.ok).toBe(true);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toEqual([]);
  });

  it('固定信号严重度映射完整且稳定', () => {
    expect(Object.keys(RISK_REVIEW_SIGNAL_SEVERITY).sort()).toEqual(
      [...RISK_REVIEW_SIGNAL_CODES].sort(),
    );
    expect(RISK_REVIEW_SIGNAL_SEVERITY.risk_disposition_missing).toBe('attention');
    expect(RISK_REVIEW_SIGNAL_SEVERITY.assumption_untested).toBe('info');
  });
});
