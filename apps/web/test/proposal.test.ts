import { describe, expect, it } from 'vitest';
import {
  DomainError,
  ProjectService,
  buildReviewProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  projectFindings,
  projectProposals,
  projectReviews,
  simulatePlan,
  type ProposalRecord,
} from '@project-engine/core';
import {
  acceptProposal,
  itemPreReviewProposals,
  previewProposalApply,
  proposalApplyRequest,
  proposalCurrentFacts,
  proposalResolutionCommand,
  proposalReviewCommands,
  proposalReviewViews,
  reviewsAppliedSince,
  type ProposalBatchRequest,
} from '../src/pages/proposal';

const FIXED_START = '2026-12-01T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T3 裁决面', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function addItem(svc: ProjectService, name: string): string {
  const events = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name, status: 'in_progress' },
  });
  const created = events.find((event) => event.type === 'item.created');
  if (!created?.nodeId) throw new Error('缺少 item.created 事件');
  return created.nodeId;
}

/** 与命令层无关的稳定上下文：顺序 id + 步进时钟。 */
function proposalContext() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock('2026-12-01T10:00:00.000Z'),
    actor: { id: 'agent-1', type: 'agent' },
  });
}

interface Fixture {
  svc: ProjectService;
  itemId: string;
  criterionId: string;
  proposal: ProposalRecord;
}

/** 一条真实的预审提案：record_proposal 内含 record_review，全部走命令层。 */
function makeProposalFixture(proposalId = 'proposal:pre-1'): Fixture {
  const svc = makeService();
  const itemId = addItem(svc, '待预审事项');
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '测试通过', required: true });
  svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'review' });
  const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
  const built = buildReviewProposalCommand(
    svc.state,
    {
      item: itemId,
      draft: {
        verdict: 'reject',
        reason: '证据不足，请补充',
        findings: [{ criterionId, status: 'fail', kind: 'evidence', note: '缺少边界用例' }],
        proposalId,
        intent: '验收预审',
      },
    },
    proposalContext(),
  );
  if (!built.ok) {
    throw new Error(`提案构建失败：${built.findings.map((finding) => finding.message).join('；')}`);
  }
  svc.dispatch(built.command);
  const proposal = projectProposals(svc.state).find((entry) => entry.proposalId === proposalId);
  if (!proposal) throw new Error('提案未记录');
  return { svc, itemId, criterionId, proposal };
}

/** 接受第二步在测试里的落库替身：与页面发送同一请求形状，再走 core 预演。 */
function applyProposal(svc: ProjectService, proposal: ProposalRecord, expectedRevision: number) {
  const request = proposalApplyRequest(proposal, expectedRevision);
  return simulatePlan(
    svc.state,
    request.commands,
    createSystemContext({
      ids: createSequentialIds(20_000),
      clock: createSteppingClock('2026-12-01T11:00:00.000Z'),
      actor: { id: 'reviewer', type: 'user' },
      plan: { id: request.planId, reason: request.reason },
    }),
  );
}

describe('事项预审提案列表', () => {
  it('只显示指向该事项且未终结的提案', () => {
    const { svc, itemId, proposal } = makeProposalFixture();
    const other = addItem(svc, '另一个事项');

    expect(itemPreReviewProposals(svc.state, itemId).map((entry) => entry.proposalId)).toEqual([
      proposal.proposalId,
    ]);
    expect(itemPreReviewProposals(svc.state, other)).toEqual([]);
    expect(itemPreReviewProposals(svc.state, 'missing-item')).toEqual([]);
  });

  it('已批准但未应用的仍待处理；已驳回的不再显示', () => {
    const approvedFixture = makeProposalFixture('proposal:approved');
    approvedFixture.svc.dispatch({
      type: 'resolve_proposal',
      proposalId: approvedFixture.proposal.proposalId,
      decision: 'approve',
    });
    expect(
      itemPreReviewProposals(approvedFixture.svc.state, approvedFixture.itemId).map(
        (entry) => entry.status,
      ),
    ).toEqual(['approved']);

    const rejectedFixture = makeProposalFixture('proposal:rejected');
    rejectedFixture.svc.dispatch({
      type: 'resolve_proposal',
      proposalId: rejectedFixture.proposal.proposalId,
      decision: 'reject',
      reason: '风险过高',
    });
    expect(
      itemPreReviewProposals(rejectedFixture.svc.state, rejectedFixture.itemId),
    ).toEqual([]);
  });
});

describe('预审裁决与发现视图', () => {
  it('给出裁决、理由与发现，并对当前条件解析', () => {
    const { svc, itemId, criterionId } = makeProposalFixture();
    const [proposal] = itemPreReviewProposals(svc.state, itemId);
    const views = proposalReviewViews(svc.state, proposal!);

    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      itemId,
      verdict: 'reject',
      reason: '证据不足，请补充',
    });
    expect(views[0]!.verdictLabel).toContain('驳回');
    expect(views[0]!.findings[0]).toMatchObject({
      criterionId,
      description: '测试通过',
      criterionExists: true,
      status: 'fail',
      kind: 'evidence',
      note: '缺少边界用例',
      evidenceKnown: null,
      changeKnown: null,
    });
    expect(views[0]!.findings[0]!.currentStatus).not.toBeNull();
  });

  it('悬空条件与目标显式未知，不伪造描述', () => {
    const { svc, itemId } = makeProposalFixture();
    const [proposal] = itemPreReviewProposals(svc.state, itemId);
    const [reviewCommand] = proposalReviewCommands(proposal!);
    const altered: ProposalRecord = {
      ...proposal!,
      commands: [
        {
          ...reviewCommand!,
          findings: [
            {
              criterionId: 'missing-criterion',
              status: 'concern',
              evidenceId: 'missing-evidence',
              changeId: 'missing-change',
              note: '',
            },
          ],
        },
      ],
    };

    const [view] = proposalReviewViews(svc.state, altered);
    expect(view!.findings[0]).toMatchObject({
      criterionId: 'missing-criterion',
      description: null,
      criterionExists: false,
      currentStatus: null,
      evidenceKnown: false,
      changeKnown: false,
    });
  });
});

describe('与当前事实的差异', () => {
  it('按当前事实预演成功：审查提案没有实体变更，且与记录摘要一致', () => {
    const { svc, proposal } = makeProposalFixture();
    const result = previewProposalApply(svc.state, proposal, proposalContext());

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.steps).toBe(1);
    expect(result.diff.summary).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(result.diffMatchesRecorded).toBe(true);
  });

  it('事项被取消后预演失败，错误定位到唯一命令', () => {
    const { svc, itemId, proposal } = makeProposalFixture();
    svc.dispatch({ type: 'cancel_node', nodeId: itemId, reason: '不再需要' });

    const result = previewProposalApply(svc.state, proposal, proposalContext());
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.failure.index).toBe(0);
    expect(result.failure.type).toBe('record_review');
    expect(result.failure.code).toBe('INVALID_ARGUMENT');
  });

  it('基线过期只做展示，不自行放行；预演仍按当前事实计算', () => {
    const { svc, proposal } = makeProposalFixture();
    addItem(svc, '提案后新增');

    const facts = proposalCurrentFacts(svc.state, proposal, proposalContext());
    expect(facts.baselineExpired).toBe(true);
    expect(facts.revisionDrift).toBeGreaterThan(0);
    expect(facts.currentRevision).toBe(svc.state.project.revision);
    expect(facts.recordedRevision).toBe(proposal.projectRevision);
    // 页面不因为基线过期就假装命令已非法：是否批准由服务端命令层判断。
    expect(facts.preview.kind).toBe('ok');
  });
});

describe('应用请求', () => {
  it('只带提案自己的命令与 plan 元信息，不追加完成命令', () => {
    const { proposal } = makeProposalFixture();
    const request = proposalApplyRequest(proposal, 12);

    expect(request).toEqual({
      commands: proposal.commands,
      expectedRevision: 12,
      planId: proposal.planId,
      reason: proposal.reason,
    });
    expect(request.commands.map((command) => command.type)).toEqual(['record_review']);
  });

  it('非法 revision 与空命令直接拒绝', () => {
    const { proposal } = makeProposalFixture();
    expect(() => proposalApplyRequest(proposal, -1)).toThrow('expectedRevision');
    expect(() => proposalApplyRequest(proposal, 1.5)).toThrow('expectedRevision');
    expect(() => proposalApplyRequest({ ...proposal, commands: [] }, 3)).toThrow('没有可应用');
  });
});

describe('接受编排', () => {
  it('未批准：先批准，再用批准后的 revision 应用；已批准：只应用', async () => {
    const { proposal } = makeProposalFixture();
    const calls: ProposalBatchRequest[] = [];
    const client = {
      commandBatch: async (body: ProposalBatchRequest) => {
        calls.push(body);
        return { startRevision: body.expectedRevision, revision: body.expectedRevision + 1 };
      },
    };

    const outcome = await acceptProposal(client, proposal, 7);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      commands: [
        { type: 'resolve_proposal', proposalId: proposal.proposalId, decision: 'approve' },
      ],
      expectedRevision: 7,
    });
    expect(calls[1]).toMatchObject({
      commands: proposal.commands,
      expectedRevision: 8,
      planId: proposal.planId,
      reason: proposal.reason,
    });
    expect(outcome).toEqual({
      approval: { startRevision: 7, revision: 8 },
      applied: { startRevision: 8, revision: 9 },
    });

    calls.length = 0;
    const approved: ProposalRecord = {
      ...proposal,
      status: 'approved',
      resolution: {
        decision: 'approve',
        reason: null,
        eventId: 'event-approved',
        projectRevision: 8,
        resolvedAt: '2026-12-01T12:00:00.000Z',
        actorId: 'tester',
        actorType: 'user',
      },
    };
    const second = await acceptProposal(client, approved, 9);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ expectedRevision: 9, planId: proposal.planId });
    expect(second.approval).toBeNull();
  });

  it('终结提案不能被接受', async () => {
    const { proposal } = makeProposalFixture();
    const client = { commandBatch: async () => ({ startRevision: 0, revision: 1 }) };
    await expect(
      acceptProposal(client, { ...proposal, status: 'rejected' }, 1),
    ).rejects.toThrow('不可接受');
    await expect(
      acceptProposal(client, { ...proposal, status: 'applied' }, 1),
    ).rejects.toThrow('不可接受');
  });
});

describe('Demo 闭环', () => {
  it('提案 → 接受 → review.recorded 且发现进入判断台；事项状态不变', () => {
    const { svc, itemId, criterionId, proposal } = makeProposalFixture();
    const beforeStatus = svc.state.items[itemId]!.status;
    expect(projectReviews(svc.state)).toHaveLength(0);
    expect(projectFindings(svc.state)).toHaveLength(0);

    // 接受第一步：既有 plan approve。
    svc.dispatch({ type: 'resolve_proposal', proposalId: proposal.proposalId, decision: 'approve' });
    // 接受第二步：既有 plan apply（与页面同一请求形状）。
    const applied = applyProposal(svc, proposal, svc.revision);
    expect(applied.ok).toBe(true);

    expect(projectReviews(applied.state)).toHaveLength(1);
    const review = projectReviews(applied.state)[0]!;
    expect(review.verdict).toBe('reject');
    expect(review.findings.map((finding) => finding.criterionId)).toEqual([criterionId]);
    expect(projectFindings(applied.state)).toHaveLength(1);
    expect(projectFindings(applied.state)[0]!.itemId).toBe(itemId);
    expect(
      projectProposals(applied.state).find(
        (entry) => entry.proposalId === proposal.proposalId,
      )!.status,
    ).toBe('applied');
    // 审查不替代验收：事项状态没有被审查命令改写。
    expect(applied.state.items[itemId]!.status).toBe(beforeStatus);

    // 应用后从状态读回生成的审查与发现。
    const views = reviewsAppliedSince(applied.state, itemId, svc.revision);
    expect(views).toHaveLength(1);
    expect(views[0]!.verdict).toBe('reject');
    expect(views[0]!.findings[0]!.description).toBe('测试通过');
  });

  it('驳回：没有审查，提案状态为 rejected', () => {
    const { svc, proposal } = makeProposalFixture();
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: proposal.proposalId,
      decision: 'reject',
      reason: '风险过高',
    });

    expect(projectReviews(svc.state)).toHaveLength(0);
    const rejected = projectProposals(svc.state).find(
      (entry) => entry.proposalId === proposal.proposalId,
    )!;
    expect(rejected.status).toBe('rejected');
    expect(rejected.resolution?.reason).toBe('风险过高');
  });

  it('空理由被拒绝：本地构造与命令层都拒绝', () => {
    expect(() => proposalResolutionCommand('proposal:pre-1', 'reject', '   ')).toThrow(
      '驳回提案必须说明原因',
    );

    const { svc, proposal } = makeProposalFixture();
    const revision = svc.revision;
    expect(() =>
      svc.dispatch({
        type: 'resolve_proposal',
        proposalId: proposal.proposalId,
        decision: 'reject',
      }),
    ).toThrow();
    expect(() =>
      svc.dispatch({
        type: 'resolve_proposal',
        proposalId: proposal.proposalId,
        decision: 'reject',
        reason: '  ',
      }),
    ).toThrow();
    expect(svc.revision).toBe(revision);
  });

  it('基线过期时批准返回既有 VERSION_CONFLICT，提案保持待批', () => {
    const { svc, proposal } = makeProposalFixture();
    addItem(svc, '提案后新增');

    let caught: unknown = null;
    try {
      svc.dispatch({
        type: 'resolve_proposal',
        proposalId: proposal.proposalId,
        decision: 'approve',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainError);
    const error = caught as DomainError;
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.message).toContain('已过期');
    expect(error.message).toContain('重新提案');
    expect(
      projectProposals(svc.state).find((entry) => entry.proposalId === proposal.proposalId)!
        .status,
    ).toBe('proposed');
  });
});
