import { describe, expect, it } from 'vitest';
import {
  PROPOSAL_COMMAND_LIMIT,
  assertAgentBatchApproved,
  assertProposalApplicable,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  findProposal,
  irreversibleCommandsOf,
  latestDelegationPolicy,
  projectMemoryEntries,
  projectProposals,
  simulatePlan,
  type Command,
  type ProjectState,
  type ProposalCheckFindingSummary,
  type ProposalCheckSummary,
  type ProposalDiffSummary,
  type ProposalRecord,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const EMPTY_DIFF: ProposalDiffSummary = { added: 0, updated: 0, removed: 0 };

function checkSummary(
  findings: readonly ProposalCheckFindingSummary[] = [],
): ProposalCheckSummary {
  const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
  return { blocking, warning: findings.length - blocking, findings: [...findings] };
}

function proposalCommand(overrides: Partial<Record<string, unknown>> = {}): Command {
  return {
    type: 'record_proposal',
    proposalId: 'proposal-1',
    planId: 'plan-1',
    baselineRevision: 1,
    reason: '验证提案记录',
    commands: [{ type: 'change_status', nodeId: 'item-1', to: 'in_progress' }],
    check: checkSummary(),
    diff: EMPTY_DIFF,
    ...overrides,
  } as Command;
}

function proposalRecord(record: ProposalRecord) {
  return {
    proposalId: record.proposalId,
    planId: record.planId,
    baselineRevision: record.baselineRevision,
    reason: record.reason,
    commandCount: record.commands.length,
    check: record.check,
    diff: record.diff,
  };
}

describe('record_proposal', () => {
  it('写入 plan.proposed 事件，revision +1，并进入只读投影', () => {
    const svc = makeService();
    const start = svc.revision;

    const events = svc.dispatch(proposalCommand());

    expect(svc.revision).toBe(start + 1);
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('plan.proposed');
    expect(events[0]!.projectRevision).toBe(start + 1);
    expect(events[0]!.reason).toBe('验证提案记录');
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');

    const proposals = projectProposals(svc.state);
    expect(proposals).toHaveLength(1);
    expect(proposalRecord(proposals[0]!)).toEqual({
      proposalId: 'proposal-1',
      planId: 'plan-1',
      baselineRevision: 1,
      reason: '验证提案记录',
      commandCount: 1,
      check: checkSummary(),
      diff: EMPTY_DIFF,
    });
    expect(proposals[0]!.commands).toEqual([
      { type: 'change_status', nodeId: 'item-1', to: 'in_progress' },
    ]);
    expect(proposals[0]!.projectRevision).toBe(start + 1);
    expect(proposals[0]!.projectId).toBe(svc.state.project.id);
  });

  it('重复 proposalId 明确拒绝，且不增加 revision', () => {
    const svc = makeService();
    svc.dispatch(proposalCommand());
    const revision = svc.revision;

    const error = catchDomainError(() => svc.dispatch(proposalCommand()));

    expect(error.code).toBe('DUPLICATE');
    expect(error.message).toContain('proposal-1');
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toHaveLength(1);
  });

  it('空 reason 明确拒绝', () => {
    const svc = makeService();
    const error = catchDomainError(() => svc.dispatch(proposalCommand({ reason: '   ' })));

    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('reason');
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('带 intent 时去空白写入 payload，并原样进入投影', () => {
    const svc = makeService();

    const events = svc.dispatch(proposalCommand({ intent: '  为登录功能补充状态  ' }));

    expect((events[0]!.payload as Record<string, unknown>)['intent']).toBe(
      '为登录功能补充状态',
    );
    expect(projectProposals(svc.state)[0]!.intent).toBe('为登录功能补充状态');
  });

  it('不带 intent 时投影为 null，不伪造默认值', () => {
    const svc = makeService();

    svc.dispatch(proposalCommand());

    expect(projectProposals(svc.state)[0]!.intent).toBeNull();
  });

  it('提供空 intent 明确拒绝', () => {
    const svc = makeService();
    const error = catchDomainError(() => svc.dispatch(proposalCommand({ intent: '   ' })));

    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('intent');
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('intent 超过 2000 字明确拒绝，恰好 2000 字可以记录', () => {
    const svc = makeService();

    const error = catchDomainError(() =>
      svc.dispatch(proposalCommand({ intent: 'x'.repeat(2001) })),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('2000');
    expect(projectProposals(svc.state)).toEqual([]);

    svc.dispatch(proposalCommand({ intent: 'x'.repeat(2000) }));
    expect(projectProposals(svc.state)[0]!.intent).toHaveLength(2000);
  });

  it('超过 49 条命令明确拒绝，恰好 49 条可以记录', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '目标事项');
    const command: Command = { type: 'change_status', nodeId: itemId, to: 'in_progress' };
    const tooMany = Array.from({ length: PROPOSAL_COMMAND_LIMIT + 1 }, () => command);

    const error = catchDomainError(() =>
      svc.dispatch(proposalCommand({ commands: tooMany })),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('49');
    expect(projectProposals(svc.state)).toEqual([]);

    svc.dispatch(
      proposalCommand({
        proposalId: 'proposal-49',
        commands: Array.from({ length: PROPOSAL_COMMAND_LIMIT }, () => command),
      }),
    );
    expect(projectProposals(svc.state)[0]!.commands).toHaveLength(PROPOSAL_COMMAND_LIMIT);
  });

  it('baselineRevision 为负或非整数时拒绝', () => {
    const svc = makeService();
    for (const baselineRevision of [-1, 1.5]) {
      const error = catchDomainError(() =>
        svc.dispatch(proposalCommand({ baselineRevision })),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.message).toContain('baselineRevision');
    }
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('check 摘要与 findings 不一致时拒绝，避免派生计数漂移', () => {
    const svc = makeService();
    const error = catchDomainError(() =>
      svc.dispatch(
        proposalCommand({
          check: {
            blocking: 1,
            warning: 0,
            findings: [],
          },
        }),
      ),
    );

    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('不一致');
  });
});

describe('projectProposals', () => {
  it('同一 revision 连续投影结果一致，且不修改 state', () => {
    const svc = makeService();
    svc.dispatch(proposalCommand({ proposalId: 'proposal-a' }));
    const first = projectProposals(svc.state);
    const revision = svc.revision;

    const second = projectProposals(svc.state);
    const third = projectProposals(svc.state);

    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(svc.revision).toBe(revision);
  });

  it('按 revision 倒序返回，最新提案在前', () => {
    const svc = makeService();
    svc.dispatch(proposalCommand({ proposalId: 'proposal-old' }));
    svc.dispatch(proposalCommand({ proposalId: 'proposal-new' }));

    const proposals = projectProposals(svc.state);

    expect(proposals.map((proposal) => proposal.proposalId)).toEqual([
      'proposal-new',
      'proposal-old',
    ]);
    expect(proposals[0]!.projectRevision).toBeGreaterThan(proposals[1]!.projectRevision);
  });

  it('非 plan.proposed 事件不进入投影', () => {
    const svc = makeService();
    addNode(svc, svc.rootId, '普通事项');
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('旧提案事件缺少 intent 时投影为 null', () => {
    const svc = makeService();
    svc.dispatch(proposalCommand({ intent: '新字段' }));
    const legacyState = {
      ...svc.state,
      events: svc.state.events.map((event) => {
        if (event.type !== 'plan.proposed') return event;
        const payload = { ...event.payload };
        delete payload['intent'];
        return { ...event, payload };
      }),
    };

    expect(projectProposals(legacyState)[0]!.intent).toBeNull();
  });

  it('intent 不参与唯一性：同一 planId 仍可对应多条提案', () => {
    const svc = makeService();
    svc.dispatch(
      proposalCommand({ proposalId: 'proposal-a', planId: 'shared-plan', intent: '意图 A' }),
    );
    svc.dispatch(
      proposalCommand({ proposalId: 'proposal-b', planId: 'shared-plan', intent: '意图 B' }),
    );

    const proposals = projectProposals(svc.state);
    expect(proposals).toHaveLength(2);
    expect(proposals.map((proposal) => proposal.intent)).toEqual(['意图 B', '意图 A']);

    const error = catchDomainError(() => findProposal(svc.state, 'shared-plan'));
    expect(error.code).toBe('DUPLICATE');
  });
});

function resolveCommand(
  proposalId: string,
  decision: 'approve' | 'reject',
  reason?: string,
): Command {
  return {
    type: 'resolve_proposal',
    proposalId,
    decision,
    ...(reason === undefined ? {} : { reason }),
  };
}

function applyContext(proposal: ProposalRecord) {
  return createSystemContext({
    ids: createSequentialIds(10_000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'applier', type: 'user' },
    plan: { id: proposal.planId, reason: proposal.reason },
  });
}

describe('resolve_proposal 裁决', () => {
  it('批准只写 plan.approved，状态为已批准但未应用', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待开工事项');
    const baselineRevision = svc.revision;
    svc.dispatch(
      proposalCommand({
        baselineRevision,
        commands: [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
      }),
    );
    const beforeApprove = svc.revision;

    const events = svc.dispatch(resolveCommand('proposal-1', 'approve', '同意开工'));

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('plan.approved');
    expect(events[0]!.reason).toBe('同意开工');
    expect(svc.revision).toBe(beforeApprove + 1);
    const proposal = projectProposals(svc.state)[0]!;
    expect(proposal.status).toBe('approved');
    expect(proposal.appliedRevision).toBeNull();
    expect(proposal.resolution).toMatchObject({
      decision: 'approve',
      reason: '同意开工',
      projectRevision: beforeApprove + 1,
    });
    // 批准不等于已应用：实体状态没有被裁决命令改写。
    expect(svc.state.items[itemId]!.status).not.toBe('in_progress');
  });

  it('同一提案不能批准两次', () => {
    const svc = makeService();
    svc.dispatch(proposalCommand());
    svc.dispatch(resolveCommand('proposal-1', 'approve'));
    const revision = svc.revision;

    const error = catchDomainError(() => svc.dispatch(resolveCommand('proposal-1', 'approve')));

    expect(error.code).toBe('INVALID_TRANSITION');
    expect(error.message).toContain('已批准');
    expect(svc.revision).toBe(revision);
    expect(
      svc.state.events.filter((event) => event.type === 'plan.approved'),
    ).toHaveLength(1);
  });

  it('基线过期时拒绝批准，并提示重新提案', () => {
    const svc = makeService();
    const baselineRevision = svc.revision;
    svc.dispatch(proposalCommand({ baselineRevision }));
    addNode(svc, svc.rootId, '提案后新增');
    const revision = svc.revision;

    const error = catchDomainError(() => svc.dispatch(resolveCommand('proposal-1', 'approve')));

    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.message).toContain('已过期');
    expect(error.message).toContain('重新提案');
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)[0]!.status).toBe('proposed');
  });

  it('驳回必须给原因，且驳回后不能批准', () => {
    const svc = makeService();
    svc.dispatch(proposalCommand());
    const revision = svc.revision;

    const missingReason = catchDomainError(() =>
      svc.dispatch(resolveCommand('proposal-1', 'reject')),
    );
    expect(missingReason.code).toBe('INVALID_ARGUMENT');
    expect(missingReason.message).toContain('原因');
    expect(svc.revision).toBe(revision);

    const events = svc.dispatch(resolveCommand('proposal-1', 'reject', '方案风险过高'));
    expect(events[0]!.type).toBe('plan.rejected');
    expect(events[0]!.reason).toBe('方案风险过高');
    const proposal = projectProposals(svc.state)[0]!;
    expect(proposal.status).toBe('rejected');
    expect(proposal.resolution?.reason).toBe('方案风险过高');
    expect(proposal.appliedRevision).toBeNull();

    const approveAfterReject = catchDomainError(() =>
      svc.dispatch(resolveCommand('proposal-1', 'approve')),
    );
    expect(approveAfterReject.code).toBe('INVALID_TRANSITION');
    expect(approveAfterReject.message).toContain('已驳回');
  });

  it('未知提案明确拒绝', () => {
    const svc = makeService();
    const error = catchDomainError(() => svc.dispatch(resolveCommand('missing', 'approve')));
    expect(error.code).toBe('NODE_NOT_FOUND');
  });

  it('resolve_proposal 不接受 intent，驳回仍必须给出 reason', () => {
    const svc = makeService();
    svc.dispatch(proposalCommand());
    const revision = svc.revision;

    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'resolve_proposal',
        proposalId: 'proposal-1',
        decision: 'reject',
        intent: '想用意图代替原因',
      } as Command),
    );

    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('原因');
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)[0]!.resolution).toBeNull();
  });
});

describe('提案应用门禁', () => {
  it('未批准的提案不能应用，批准后应用事实由 planId 事件投影', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待开工事项');
    const baselineRevision = svc.revision;
    svc.dispatch(
      proposalCommand({
        baselineRevision,
        commands: [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
      }),
    );
    const proposal = projectProposals(svc.state)[0]!;

    const notApproved = catchDomainError(() =>
      assertProposalApplicable(svc.state, proposal),
    );
    expect(notApproved.code).toBe('INVALID_TRANSITION');
    expect(notApproved.message).toContain('尚未批准');

    svc.dispatch(resolveCommand('proposal-1', 'approve'));
    const approved = assertProposalApplicable(svc.state, 'proposal-1');
    expect(approved.status).toBe('approved');

    const simulation = simulatePlan(svc.state, approved.commands, applyContext(approved));
    expect(simulation.ok).toBe(true);
    const appliedProposal = projectProposals(simulation.state)[0]!;
    expect(appliedProposal.status).toBe('applied');
    expect(appliedProposal.appliedRevision).toBe(simulation.finalRevision);
    expect(simulation.state.items[itemId]!.status).toBe('in_progress');

    const duplicate = catchDomainError(() =>
      assertProposalApplicable(simulation.state, 'proposal-1'),
    );
    expect(duplicate.code).toBe('DUPLICATE');
    expect(duplicate.message).toContain('已应用');
  });

  it('重复应用同一 planId 在执行任何命令前拒绝', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待开工事项');
    const baselineRevision = svc.revision;
    svc.dispatch(
      proposalCommand({
        baselineRevision,
        commands: [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
      }),
    );
    svc.dispatch(resolveCommand('proposal-1', 'approve'));
    const proposal = assertProposalApplicable(svc.state, 'proposal-1');
    const applied = simulatePlan(svc.state, proposal.commands, applyContext(proposal));
    expect(applied.ok).toBe(true);

    const error = catchDomainError(() =>
      simulatePlan(applied.state, proposal.commands, applyContext(proposal)),
    );
    expect(error.code).toBe('DUPLICATE');
    expect(error.message).toContain(proposal.planId);
  });

  it('预演失败不改变原 revision，也不产生应用事实', () => {
    const svc = makeService();
    const baselineRevision = svc.revision;
    svc.dispatch(
      proposalCommand({
        baselineRevision,
        commands: [{ type: 'set_progress', nodeId: 'missing-item', value: 0.5 }],
      }),
    );
    svc.dispatch(resolveCommand('proposal-1', 'approve'));
    const proposal = assertProposalApplicable(svc.state, 'proposal-1');
    const revision = svc.revision;

    const simulation = simulatePlan(svc.state, proposal.commands, applyContext(proposal));

    expect(simulation.ok).toBe(false);
    expect(simulation.failure?.code).toBe('NODE_NOT_FOUND');
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)[0]!.status).toBe('approved');
    expect(projectProposals(svc.state)[0]!.appliedRevision).toBeNull();
  });
});

describe('Agent 不可逆命令门禁', () => {
  it('固定清单只覆盖 complete_node / cancel_node / delete_node', () => {
    const commands = [
      { type: 'complete_node', nodeId: 'item-a' },
      { type: 'cancel_node', nodeId: 'item-b', reason: '不再需要' },
      { type: 'delete_node', nodeId: 'item-c' },
      { type: 'set_progress', nodeId: 'item-d', value: 0.5 },
    ] as Command[];

    expect(irreversibleCommandsOf(commands).map((command) => command.type)).toEqual([
      'complete_node',
      'cancel_node',
      'delete_node',
    ]);
  });

  it('未引用提案时拒绝，并给出缺失命令与下一步', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待完成事项');
    submitForReview(svc, itemId);

    const error = catchDomainError(() =>
      assertAgentBatchApproved(svc.state, {
        planRef: null,
        commands: [{ type: 'complete_node', nodeId: itemId }],
      }),
    );

    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('提案：无');
    expect(error.message).toContain('缺失命令');
    expect(error.message).toContain('complete_node');
    expect(error.message).toContain(itemId);
    expect(error.message).toContain('rdhub plan propose');
    const details = error.details as {
      missingCommands?: Array<{ index: number; type: string; nodeId: string | null; label: string }>;
      nextCommand?: string;
    };
    expect(details.missingCommands?.[0]).toMatchObject({
      index: 0,
      type: 'complete_node',
      nodeId: itemId,
    });
    expect(details.missingCommands?.[0]?.label).toContain('第 1 条');
    expect(details.nextCommand).toContain('plan propose');
  });

  it('提案尚未批准时拒绝，下一步是批准', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待完成事项');
    submitForReview(svc, itemId);
    const commands: Command[] = [{ type: 'complete_node', nodeId: itemId }];
    svc.dispatch(
      proposalCommand({
        proposalId: 'proposal-agent',
        planId: 'plan-agent',
        baselineRevision: svc.revision,
        commands,
      }),
    );

    const error = catchDomainError(() =>
      assertAgentBatchApproved(svc.state, { planRef: 'plan-agent', commands }),
    );

    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('尚未批准');
    expect(error.message).toContain('proposal-agent');
    const details = error.details as { nextCommand?: string };
    expect(details.nextCommand).toBe('rdhub plan approve proposal-agent');
  });

  it('已批准且不可逆命令完全匹配时放行，应用后同提案不能再次使用', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待完成事项');
    submitForReview(svc, itemId);
    const commands: Command[] = [{ type: 'complete_node', nodeId: itemId }];
    svc.dispatch(
      proposalCommand({
        proposalId: 'proposal-agent',
        planId: 'plan-agent',
        baselineRevision: svc.revision,
        commands,
      }),
    );
    svc.dispatch(resolveCommand('proposal-agent', 'approve'));

    const approved = assertAgentBatchApproved(svc.state, {
      planRef: 'plan-agent',
      commands,
    });
    expect(approved?.proposalId).toBe('proposal-agent');

    const simulation = simulatePlan(svc.state, approved!.commands, applyContext(approved!));
    expect(simulation.ok).toBe(true);
    expect(projectProposals(simulation.state)[0]!.status).toBe('applied');

    const reused = catchDomainError(() =>
      assertAgentBatchApproved(simulation.state, { planRef: 'plan-agent', commands }),
    );
    expect(reused.code).toBe('APPROVAL_REQUIRED');
    expect(reused.message).toContain('已应用');
    expect(reused.message).toContain('proposal-agent');
    const details = reused.details as { nextCommand?: string };
    expect(details.nextCommand).toContain('plan propose');
  });

  it('命令不匹配时拒绝，并同时定位批次缺失与提案未提交的命令', () => {
    const svc = makeService();
    const approvedItem = addNode(svc, svc.rootId, '已批准事项');
    const otherItem = addNode(svc, svc.rootId, '未批准事项');
    svc.dispatch(
      proposalCommand({
        proposalId: 'proposal-agent',
        planId: 'plan-agent',
        baselineRevision: svc.revision,
        commands: [{ type: 'complete_node', nodeId: approvedItem }],
      }),
    );
    svc.dispatch(resolveCommand('proposal-agent', 'approve'));

    const error = catchDomainError(() =>
      assertAgentBatchApproved(svc.state, {
        planRef: 'plan-agent',
        commands: [{ type: 'complete_node', nodeId: otherItem }],
      }),
    );

    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('不一致');
    expect(error.message).toContain(otherItem);
    expect(error.message).toContain(approvedItem);
    expect(error.message).toContain('缺失命令');
    expect(error.message).toContain('下一步');
    const details = error.details as {
      missingCommands?: Array<{ nodeId: string | null }>;
      unsubmittedCommands?: Array<{ nodeId: string | null }>;
    };
    expect(details.missingCommands?.[0]?.nodeId).toBe(otherItem);
    expect(details.unsubmittedCommands?.[0]?.nodeId).toBe(approvedItem);
  });

  it('批次必须使用提案 planId，不能只用 proposalId 绕过一次性使用', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待完成事项');
    submitForReview(svc, itemId);
    const commands: Command[] = [{ type: 'complete_node', nodeId: itemId }];
    svc.dispatch(
      proposalCommand({
        proposalId: 'proposal-agent',
        planId: 'plan-agent',
        baselineRevision: svc.revision,
        commands,
      }),
    );
    svc.dispatch(resolveCommand('proposal-agent', 'approve'));

    const error = catchDomainError(() =>
      assertAgentBatchApproved(svc.state, { planRef: 'proposal-agent', commands }),
    );

    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('planId');
    const details = error.details as { requiredPlanId?: string; nextCommand?: string };
    expect(details.requiredPlanId).toBe('plan-agent');
    expect(details.nextCommand).toBe('rdhub plan apply proposal-agent');
  });
});

const DELEGATION_REASON = '记忆整理可代批';
const AGENT = { id: 'agent-1', type: 'agent' } as const;

function recordMemoryPolicy(
  svc: ReturnType<typeof makeService>,
  maxCommands = 5,
  maxApprovals = 20,
): void {
  svc.dispatch({
    type: 'record_delegation_policy',
    grants: ['delegate_memory'],
    maxCommands,
    maxApprovals,
    reason: DELEGATION_REASON,
  });
}

function memoryCommand(text = '记录一条记忆'): Command {
  return { type: 'record_conclusion', kind: 'note', text, scope: 'project' };
}

function agentProposalCommand(overrides: Partial<Record<string, unknown>> = {}): Command {
  return proposalCommand({
    proposalId: 'proposal-agent',
    planId: 'plan-agent',
    commands: [memoryCommand()],
    ...overrides,
  });
}

function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 实体表快照：排除事件流与 project（revision / updatedAt 本来就应变化）。 */
function entitySnapshot(state: ProjectState): unknown {
  const { events: _events, project: _project, ...entities } = state;
  return snapshot(entities);
}

describe('record_proposal 代批守卫', () => {
  it('Agent 在授权内记录记忆提案：同一命令内追加 plan.approved，状态直接 approved 并带代批来源', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    const policy = latestDelegationPolicy(svc.state)!;
    const revisionBefore = svc.revision;
    svc.withActor(AGENT);

    const events = svc.dispatch(agentProposalCommand());

    expect(events.map((event) => event.type)).toEqual(['plan.proposed', 'plan.approved']);
    // 一个命令只加一次 revision：提案与代批共享同一个 revision。
    expect(svc.revision).toBe(revisionBefore + 1);
    expect(events.every((event) => event.projectRevision === revisionBefore + 1)).toBe(true);

    const proposal = findProposal(svc.state, 'proposal-agent');
    expect(proposal.status).toBe('approved');
    expect(proposal.resolution).toMatchObject({
      decision: 'approve',
      delegatedBy: {
        policyId: policy.policyId,
        grantCodes: ['delegate_memory'],
        policyEventId: policy.eventId,
      },
    });
    expect(proposal.resolution!.reason).toContain('代批');
    // 代批事件显式记录策略来源，而不是只写一句原因。
    const approval = svc.state.events.find((event) => event.type === 'plan.approved')!;
    expect(approval.payload['delegatedBy']).toEqual({
      policyId: policy.policyId,
      grantCodes: ['delegate_memory'],
      policyEventId: policy.eventId,
    });
  });

  it('人 actor 记录的提案不代批：只有 plan.proposed，仍为 proposed', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);

    const events = svc.dispatch(agentProposalCommand());

    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    const proposal = findProposal(svc.state, 'proposal-agent');
    expect(proposal.status).toBe('proposed');
    expect(proposal.resolution).toBeNull();
  });

  it('没有策略时 Agent 提案不代批（默认无策略）', () => {
    const svc = makeService();
    svc.withActor(AGENT);

    const events = svc.dispatch(agentProposalCommand());

    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(findProposal(svc.state, 'proposal-agent').status).toBe('proposed');
  });

  it('策略已撤销时不代批', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    svc.dispatch({
      type: 'record_delegation_policy',
      grants: [],
      maxCommands: 5,
      maxApprovals: 20,
      reason: '撤销授权',
    });
    svc.withActor(AGENT);

    svc.dispatch(agentProposalCommand());

    expect(findProposal(svc.state, 'proposal-agent').status).toBe('proposed');
  });

  it('只看最新策略：后一条策略不再授权记忆时不代批', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    svc.dispatch({
      type: 'record_delegation_policy',
      grants: ['delegate_inquiry'],
      maxCommands: 5,
      maxApprovals: 20,
      reason: '改为问询授权',
    });
    svc.withActor(AGENT);

    svc.dispatch(agentProposalCommand());

    expect(findProposal(svc.state, 'proposal-agent').status).toBe('proposed');
  });

  it('命令未被授权码覆盖（submit_evidence）时不代批，提案内容原样保留', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    svc.withActor(AGENT);
    const commands: Command[] = [
      { type: 'submit_evidence', nodeId: svc.rootId, uri: 'https://example.com/evidence' },
    ];

    svc.dispatch(agentProposalCommand({ commands }));

    const proposal = findProposal(svc.state, 'proposal-agent');
    expect(proposal.status).toBe('proposed');
    expect(proposal.commands).toEqual(commands);
    expect(svc.state.events.filter((event) => event.type === 'plan.approved')).toHaveLength(0);
  });

  it('命令数超过 maxCommands 时不代批', () => {
    const svc = makeService();
    recordMemoryPolicy(svc, 1, 20);
    svc.withActor(AGENT);

    svc.dispatch(
      agentProposalCommand({ commands: [memoryCommand('一'), memoryCommand('二')] }),
    );

    expect(findProposal(svc.state, 'proposal-agent').status).toBe('proposed');
  });

  it('代批预算用尽后不再代批：第一份自动批准，第二份仍为 proposed', () => {
    const svc = makeService();
    recordMemoryPolicy(svc, 5, 1);
    svc.withActor(AGENT);

    svc.dispatch(agentProposalCommand({ proposalId: 'proposal-first' }));
    svc.dispatch(agentProposalCommand({ proposalId: 'proposal-second' }));

    expect(findProposal(svc.state, 'proposal-first').status).toBe('approved');
    expect(findProposal(svc.state, 'proposal-second').status).toBe('proposed');
    expect(svc.state.events.filter((event) => event.type === 'plan.approved')).toHaveLength(1);
  });

  it('提案检查存在 blocking 时不代批', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    svc.withActor(AGENT);
    const finding: ProposalCheckFindingSummary = {
      code: 'simulation_failed',
      severity: 'blocking',
      message: '预演失败',
      commandIndex: 0,
      entityId: null,
    };

    svc.dispatch(agentProposalCommand({ check: checkSummary([finding]) }));

    expect(findProposal(svc.state, 'proposal-agent').status).toBe('proposed');
  });

  it('提案含人专属 / 提案类命令时不代批', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    svc.withActor(AGENT);
    const commands: Command[] = [
      {
        type: 'record_delegation_policy',
        grants: ['delegate_memory'],
        maxCommands: 5,
        maxApprovals: 20,
        reason: '自授权',
      },
    ];

    svc.dispatch(agentProposalCommand({ commands }));

    expect(findProposal(svc.state, 'proposal-agent').status).toBe('proposed');
  });

  it('代批成功前后除 revision 外实体状态等价', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    const before = entitySnapshot(svc.state);
    const revisionBefore = svc.revision;
    svc.withActor(AGENT);

    svc.dispatch(agentProposalCommand());

    expect(entitySnapshot(svc.state)).toEqual(before);
    expect(svc.revision).toBe(revisionBefore + 1);
  });

  it('代批后的提案可直接应用：记忆结论出现在投影里', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    svc.withActor(AGENT);
    svc.dispatch(agentProposalCommand({ commands: [memoryCommand('代批记忆')] }));

    const proposal = findProposal(svc.state, 'proposal-agent');
    expect(proposal.status).toBe('approved');
    const simulation = simulatePlan(svc.state, proposal.commands, applyContext(proposal));
    expect(simulation.ok).toBe(true);
    expect(
      projectMemoryEntries(simulation.state).some((entry) => entry.text === '代批记忆'),
    ).toBe(true);
  });

  it('人工批准与旧事件没有 delegatedBy：投影为 null', () => {
    const svc = makeService();
    svc.dispatch(proposalCommand());
    svc.dispatch(resolveCommand('proposal-1', 'approve'));

    expect(projectProposals(svc.state)[0]!.resolution!.delegatedBy).toBeNull();
  });

  it('delegatedBy 损坏时 fail fast（INVARIANT_VIOLATION），不静默丢弃', () => {
    const svc = makeService();
    recordMemoryPolicy(svc);
    svc.withActor(AGENT);
    svc.dispatch(agentProposalCommand());
    const tampered: ProjectState = {
      ...svc.state,
      events: svc.state.events.map((event) =>
        event.type === 'plan.approved'
          ? {
              ...event,
              payload: {
                ...event.payload,
                delegatedBy: { policyId: '', grantCodes: [], policyEventId: '' },
              },
            }
          : event,
      ),
    };

    const error = catchDomainError(() => projectProposals(tampered));

    expect(error.code).toBe('INVARIANT_VIOLATION');
    expect(error.message).toContain('delegatedBy.policyId');
  });
});

