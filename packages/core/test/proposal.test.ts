import { describe, expect, it } from 'vitest';
import {
  PROPOSAL_COMMAND_LIMIT,
  projectProposals,
  type Command,
  type ProposalCheckFindingSummary,
  type ProposalCheckSummary,
  type ProposalDiffSummary,
  type ProposalRecord,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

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
});
