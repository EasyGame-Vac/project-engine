import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  createSequentialIds,
  createSteppingClock,
  type DelegationGrantCode,
  type ProposalRecord,
  type ProposalResolution,
} from '@project-engine/core';
import {
  DELEGATION_GRANT_LABEL,
  delegationBudgetText,
  delegationGrantText,
  delegationGrantTypeText,
  delegationPolicyCommand,
  normalizeDelegationPolicyForm,
  normalizeDelegationPreviewForm,
  proposalDelegationBadge,
  revokeDelegationPolicyForm,
} from '../src/pages/proposal';

const FIXED_START = '2026-12-01T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T4 授权与监督', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function recordPolicy(
  svc: ProjectService,
  grants: DelegationGrantCode[],
  maxCommands = 5,
  maxApprovals = 10,
): void {
  svc.dispatch({
    type: 'record_delegation_policy',
    grants,
    maxCommands,
    maxApprovals,
    reason: 'T4 测试授权',
  });
}

function memoryCommand() {
  return { type: 'record_conclusion', kind: 'note', text: '一条记忆', scope: 'project' } as const;
}

function proposal(overrides: Partial<ProposalRecord> = {}): ProposalRecord {
  return {
    proposalId: 'proposal:1',
    planId: 'plan:1',
    baselineRevision: 3,
    reason: '维护记忆',
    intent: null,
    commands: [memoryCommand()],
    check: { blocking: 0, warning: 0, findings: [] },
    diff: { added: 0, updated: 0, removed: 0 },
    projectId: 'project:1',
    eventId: 'event:1',
    projectRevision: 4,
    proposedAt: '2026-01-01T00:00:00.000Z',
    actorId: 'agent',
    actorType: 'agent',
    status: 'proposed',
    resolution: null,
    appliedRevision: null,
    ...overrides,
  };
}

function resolution(overrides: Partial<ProposalResolution> = {}): ProposalResolution {
  return {
    decision: 'approve',
    reason: '代批：delegate_memory（策略 policy:1）',
    eventId: 'event:approved',
    projectRevision: 5,
    resolvedAt: '2026-01-01T00:01:00.000Z',
    actorId: 'agent',
    actorType: 'agent',
    delegatedBy: {
      policyId: 'policy:1',
      grantCodes: ['delegate_memory'],
      policyEventId: 'event:policy',
    },
    ...overrides,
  };
}

describe('授权码展示', () => {
  it('固定授权码都有中文名称与覆盖命令；空授权显示撤销而不是 0', () => {
    expect(DELEGATION_GRANT_LABEL).toEqual({
      delegate_memory: '记忆整理',
      delegate_inquiry: '问询',
      delegate_capture: '收工捕获',
    });
    expect(delegationGrantText([])).toBe('无授权（撤销）');
    expect(delegationGrantText(['delegate_memory', 'delegate_inquiry'])).toBe(
      '记忆整理、问询',
    );
    expect(delegationGrantTypeText('delegate_memory')).toContain('record_conclusion');
  });

  it('没有策略时预算显示无策略，不伪造 0/0', () => {
    expect(delegationBudgetText(null)).toBe('（无策略）');
    expect(
      delegationBudgetText({ used: 2, max: 5, remaining: 3, exhausted: false }),
    ).toBe('2/5（剩余 3）');
    expect(
      delegationBudgetText({ used: 5, max: 5, remaining: 0, exhausted: true }),
    ).toBe('5/5（剩余 0，已用尽）');
  });
});

describe('提案代批徽标', () => {
  it('已代批提案展示来源策略与授权码；人工批准不伪造', () => {
    const state = makeService().state;
    const badge = proposalDelegationBadge(
      state,
      proposal({ status: 'approved', resolution: resolution() }),
    );
    expect(badge).toMatchObject({
      kind: 'delegated',
      label: '代批',
      policyId: 'policy:1',
      grantCodes: ['delegate_memory'],
    });
    expect(badge!.title).toContain('policy:1');

    expect(
      proposalDelegationBadge(
        state,
        proposal({
          status: 'approved',
          resolution: resolution({ delegatedBy: null }),
        }),
      ),
    ).toBeNull();
  });

  it('待批提案在当前策略确实可代批时提示；撤销或预算不足后消失', () => {
    const svc = makeService();
    expect(proposalDelegationBadge(svc.state, proposal())).toBeNull();

    recordPolicy(svc, ['delegate_memory'], 5, 10);
    const badge = proposalDelegationBadge(svc.state, proposal());
    expect(badge).toMatchObject({ kind: 'delegatable', label: '可代批' });
    expect(badge!.policyId).toBe(
      (svc.state.events.find((event) => event.type === 'delegation.policy_recorded')!.payload[
        'policyId'
      ] as string),
    );

    // 授权码不覆盖这份提案的命令。
    expect(
      proposalDelegationBadge(
        svc.state,
        proposal({
          commands: [{ type: 'change_status', nodeId: 'item_1', to: 'in_progress' }],
        }),
      ),
    ).toBeNull();

    // 命令数超出单份提案预算。
    expect(
      proposalDelegationBadge(
        svc.state,
        proposal({ commands: [memoryCommand(), memoryCommand()] }),
      ),
    ).not.toBeNull();
    recordPolicy(svc, ['delegate_memory'], 1, 10);
    expect(
      proposalDelegationBadge(
        svc.state,
        proposal({ commands: [memoryCommand(), memoryCommand()] }),
      ),
    ).toBeNull();

    // 撤销：最新策略为空授权。
    recordPolicy(svc, []);
    expect(proposalDelegationBadge(svc.state, proposal())).toBeNull();
  });

  it('非待批提案没有裁决来源时不提示可代批', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory']);
    expect(proposalDelegationBadge(svc.state, proposal({ status: 'rejected' }))).toBeNull();
  });
});

describe('授权表单：本地校验与既有命令构造', () => {
  it('合法输入按固定顺序去重，并生成 record_delegation_policy', () => {
    const result = normalizeDelegationPolicyForm({
      grants: ['delegate_capture', 'delegate_memory', 'delegate_memory'],
      maxCommands: '5',
      maxApprovals: '10',
      reason: '  记忆整理  ',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.grants).toEqual(['delegate_memory', 'delegate_capture']);
    expect(result.value.reason).toBe('记忆整理');
    expect(delegationPolicyCommand(result.value)).toEqual({
      type: 'record_delegation_policy',
      grants: ['delegate_memory', 'delegate_capture'],
      maxCommands: 5,
      maxApprovals: 10,
      reason: '记忆整理',
    });
  });

  it.each([
    ['空原因', { reason: '   ' }, '原因'],
    ['非整数预算', { maxCommands: 'abc' }, 'maxCommands'],
    ['空预算', { maxApprovals: '' }, 'maxApprovals'],
    ['预算下界', { maxCommands: '0' }, 'maxCommands'],
    ['预算上界', { maxCommands: '21' }, 'maxCommands'],
    ['批准上界', { maxApprovals: '101' }, 'maxApprovals'],
  ])('非法输入本地失败且不产生命令：%s', (_label, overrides, message) => {
    const result = normalizeDelegationPolicyForm({
      grants: ['delegate_memory'],
      maxCommands: '5',
      maxApprovals: '10',
      reason: '原因',
      ...overrides,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(message);
  });

  it('未知授权码与超过 3 条都由 core 拒绝', () => {
    const unknown = normalizeDelegationPolicyForm({
      grants: ['delegate_unknown' as DelegationGrantCode],
      maxCommands: '5',
      maxApprovals: '10',
      reason: '原因',
    });
    expect(unknown.ok).toBe(false);

    const tooMany = normalizeDelegationPolicyForm({
      grants: [
        'delegate_memory',
        'delegate_inquiry',
        'delegate_capture',
        'delegate_memory',
      ],
      maxCommands: '5',
      maxApprovals: '10',
      reason: '原因',
    });
    expect(tooMany.ok).toBe(false);
  });

  it('预览不要求原因，但同样拒绝非法预算', () => {
    expect(
      normalizeDelegationPreviewForm({
        grants: ['delegate_memory'],
        maxCommands: '5',
        maxApprovals: '10',
      }).ok,
    ).toBe(true);
    expect(
      normalizeDelegationPreviewForm({
        grants: ['delegate_memory'],
        maxCommands: '0',
        maxApprovals: '10',
      }).ok,
    ).toBe(false);
  });

  it('撤销记录空授权，沿用当前预算且原因仍必填', () => {
    const result = revokeDelegationPolicyForm('撤销授权', {
      maxCommands: 7,
      maxApprovals: 9,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(delegationPolicyCommand(result.value)).toEqual({
      type: 'record_delegation_policy',
      grants: [],
      maxCommands: 7,
      maxApprovals: 9,
      reason: '撤销授权',
    });

    expect(revokeDelegationPolicyForm('  ').ok).toBe(false);
  });
});
