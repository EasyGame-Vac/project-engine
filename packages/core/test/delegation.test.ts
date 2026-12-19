import { describe, expect, it } from 'vitest';
import {
  buildDelegationLedger,
  buildDelegationPolicy,
  checkPlan,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  DELEGATION_FORBIDDEN_COMMANDS,
  DELEGATION_GRANT_CODES,
  DELEGATION_GRANT_COMMANDS,
  DELEGATION_LEDGER_POLICY_LIMIT,
  DELEGATION_LEDGER_PREVIEW_LIMIT,
  delegatedApprovalFor,
  delegationApprovalBudget,
  delegationPolicyHistory,
  delegationPolicyRecordOfEvent,
  evaluateDelegation,
  findProposal,
  latestDelegationPolicy,
  normalizeDelegationGrants,
  normalizeDelegationPolicyInput,
  previewDelegation,
  projectProposals,
  ProjectService,
  simulatePlan,
  type Command,
  type DelegationGrantCode,
  type ProposalRecord,
} from '../src/index.js';
import { catchDomainError, makeService } from './helpers.js';

const REASON = '记忆整理可代批';

function recordPolicy(
  svc: ProjectService,
  grants: DelegationGrantCode[] = ['delegate_memory'],
  maxCommands = 5,
  maxApprovals = 20,
  reason = REASON,
) {
  return svc.dispatch({
    type: 'record_delegation_policy',
    grants,
    maxCommands,
    maxApprovals,
    reason,
  });
}

function recordProposal(
  svc: ProjectService,
  commands: Command[],
  proposalId = 'proposal-1',
): string {
  svc.dispatch({
    type: 'record_proposal',
    proposalId,
    planId: proposalId,
    baselineRevision: svc.state.project.revision,
    reason: '测试提案',
    commands,
    check: { blocking: 0, warning: 0, findings: [] },
    diff: { added: 0, updated: 0, removed: 0 },
  });
  return proposalId;
}

function proposalOf(svc: ProjectService, proposalId: string): ProposalRecord {
  return findProposal(svc.state, proposalId);
}

function conclusionCommand(text = '记录一条记忆'): Command {
  return { type: 'record_conclusion', kind: 'note', text, scope: 'project' };
}

function inquiryCommand(question = '选哪个？'): Command {
  return {
    type: 'record_inquiry',
    scope: 'project',
    question,
    options: [{ label: '甲' }, { label: '乙' }],
    blocking: false,
  };
}

function completeCommand(): Command {
  return { type: 'complete_node', nodeId: 'missing-node' };
}

function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('record_delegation_policy', () => {
  it('只追加一条 delegation.policy_recorded：授权码去重并按固定顺序，实体与预算不变', () => {
    const svc = makeService();
    const entitiesBefore = snapshot({
      items: svc.state.items,
      systems: svc.state.systems,
      versions: svc.state.versions,
      goals: svc.state.goals,
      itemParents: svc.state.itemParents,
    });
    const revisionBefore = svc.state.project.revision;

    const events = recordPolicy(
      svc,
      ['delegate_capture', 'delegate_memory', 'delegate_memory'],
      5,
      20,
    );

    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.type).toBe('delegation.policy_recorded');
    expect(event.nodeId).toBeNull();
    expect(event.actorType).toBe('user');
    expect(event.reason).toBe(REASON);
    expect(typeof event.payload['policyId']).toBe('string');
    expect((event.payload['policyId'] as string).length).toBeGreaterThan(0);
    expect(event.payload['grants']).toEqual(['delegate_memory', 'delegate_capture']);
    expect(event.payload['maxCommands']).toBe(5);
    expect(event.payload['maxApprovals']).toBe(20);
    expect(event.payload['reason']).toBe(REASON);

    // 只活在事件流：实体一张表都没变，revision 只 +1。
    expect(
      snapshot({
        items: svc.state.items,
        systems: svc.state.systems,
        versions: svc.state.versions,
        goals: svc.state.goals,
        itemParents: svc.state.itemParents,
      }),
    ).toEqual(entitiesBefore);
    expect(svc.state.project.revision).toBe(revisionBefore + 1);

    const policy = latestDelegationPolicy(svc.state);
    expect(policy).not.toBeNull();
    expect(policy!.grants).toEqual(['delegate_memory', 'delegate_capture']);
    expect(policy!.projectId).toBe(svc.state.project.id);
  });

  it('空授权是撤销：仍然落一条事件，投影标记 revoked', () => {
    const svc = makeService();
    recordPolicy(svc);
    recordPolicy(svc, []);

    const projection = buildDelegationPolicy(svc.state);
    expect(projection.revoked).toBe(true);
    expect(projection.grants).toEqual([]);
    expect(projection.summary).toBe('无授权：策略已撤销');
  });

  it('授权码必须是固定集合：未知码 fail fast，不静默丢弃', () => {
    const svc = makeService();
    const error = catchDomainError(() =>
      recordPolicy(svc, ['delegate_unknown' as DelegationGrantCode]),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('delegate_unknown');
    expect(svc.state.events.filter((event) => event.type === 'delegation.policy_recorded')).toHaveLength(0);
  });

  it('授权码超过 3 条、预算越界、原因缺失都直接拒绝', () => {
    const svc = makeService();
    expect(
      catchDomainError(() =>
        recordPolicy(svc, [
          'delegate_memory',
          'delegate_inquiry',
          'delegate_capture',
          'delegate_memory',
        ]),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => recordPolicy(svc, ['delegate_memory'], 0)).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(catchDomainError(() => recordPolicy(svc, ['delegate_memory'], 21)).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(catchDomainError(() => recordPolicy(svc, ['delegate_memory'], 5, 0)).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(catchDomainError(() => recordPolicy(svc, ['delegate_memory'], 5, 101)).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(catchDomainError(() => recordPolicy(svc, ['delegate_memory'], 5, 20, '  ')).code).toBe(
      'INVALID_ARGUMENT',
    );
    expect(svc.state.events.filter((event) => event.type === 'delegation.policy_recorded')).toHaveLength(0);
  });

  it('Agent actor 直接拒绝（与 resolve_decision 同口径），不产生事件', () => {
    const svc = makeService();
    svc.withActor({ id: 'agent-1', type: 'agent' });
    const error = catchDomainError(() => recordPolicy(svc));
    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('Agent 不能记录委派策略');
    expect(svc.state.events.filter((event) => event.type === 'delegation.policy_recorded')).toHaveLength(0);
  });

  it('--dry-run 口径：simulatePlan 预演成功且不改原 state', () => {
    const svc = makeService();
    const before = snapshot(svc.state);
    const simulation = simulatePlan(
      svc.state,
      [
        {
          type: 'record_delegation_policy',
          grants: ['delegate_memory'],
          maxCommands: 5,
          maxApprovals: 20,
          reason: REASON,
        },
      ],
      createSystemContext({
        ids: createSequentialIds(),
        clock: createSteppingClock('2026-11-24T09:00:00.000Z'),
        actor: { id: 'authority-record', type: 'user' },
        plan: { id: 'delegation-policy:dry', reason: REASON },
      }),
    );
    expect(simulation.ok).toBe(true);
    expect(buildDelegationPolicy(simulation.state).summary).toBe(
      '授权：delegate_memory，预算 0/20',
    );
    expect(snapshot(svc.state)).toEqual(before);
  });

  it('checkPlan 把 record_delegation_policy 当作人专属：blocking，与不可逆同级提示', () => {
    const svc = makeService();
    const command: Command = {
      type: 'record_delegation_policy',
      grants: ['delegate_memory'],
      maxCommands: 5,
      maxApprovals: 20,
      reason: REASON,
    };

    const findings = checkPlan(svc.state, [command], createSystemContext(), {
      expectedRevision: svc.revision,
    });
    const finding = findings.find((entry) => entry.code === 'irreversible_command');

    expect(finding).toBeDefined();
    expect(finding!.severity).toBe('blocking');
    expect(finding!.message).toContain('只能由人执行');
    expect(finding!.message).toContain('record_delegation_policy');
    expect(finding!.commandIndex).toBe(0);
  });
});

describe('delegation-policy/v1 投影', () => {
  it('没有策略时明确返回「无授权」', () => {
    const svc = makeService();
    const projection = buildDelegationPolicy(svc.state);
    expect(projection.schemaVersion).toBe('delegation-policy/v1');
    expect(projection.policy).toBeNull();
    expect(projection.revoked).toBe(false);
    expect(projection.grants).toEqual([]);
    expect(projection.budget).toBeNull();
    expect(projection.summary).toBe('无授权');
  });

  it('最新策略完全替换旧策略，不合并授权码', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory']);
    recordPolicy(svc, ['delegate_inquiry']);

    const projection = buildDelegationPolicy(svc.state);
    expect(projection.grants).toEqual(['delegate_inquiry']);
    expect(projection.summary).toBe('授权：delegate_inquiry，预算 0/20');
  });

  it('固定授权码顺序与白名单：一旦发布只能追加，且不包含状态流转 / 委派自身', () => {
    expect(DELEGATION_GRANT_CODES).toEqual([
      'delegate_memory',
      'delegate_inquiry',
      'delegate_capture',
    ]);
    for (const code of DELEGATION_GRANT_CODES) {
      const commands = DELEGATION_GRANT_COMMANDS[code];
      expect(commands.length).toBeGreaterThan(0);
      expect(commands).not.toContain('record_delegation_policy');
      expect(commands).not.toContain('complete_node');
      expect(commands).not.toContain('cancel_node');
      expect(commands).not.toContain('delete_node');
      expect(commands).not.toContain('resolve_proposal');
      expect(commands).not.toContain('resolve_decision');
    }
    expect(DELEGATION_GRANT_COMMANDS.delegate_memory).toContain('record_conclusion');
    expect(DELEGATION_GRANT_COMMANDS.delegate_inquiry).toContain('record_inquiry');
    expect(DELEGATION_GRANT_COMMANDS.delegate_capture).toContain('record_change');
  });

  it('禁止代批集合是人专属 / 不可逆 / 裁决 / 提案类的第二道防线，且与白名单不相交', () => {
    const forbidden = [
      'record_completion_policy',
      'record_delegation_policy',
      'complete_node',
      'cancel_node',
      'delete_node',
      'resolve_decision',
      'resolve_proposal',
      'record_proposal',
    ] as const;
    for (const type of forbidden) {
      expect(DELEGATION_FORBIDDEN_COMMANDS.has(type)).toBe(true);
    }
    for (const code of DELEGATION_GRANT_CODES) {
      for (const type of DELEGATION_GRANT_COMMANDS[code]) {
        expect(DELEGATION_FORBIDDEN_COMMANDS.has(type)).toBe(false);
      }
    }
  });

  it('坏事件 payload fail fast（INVARIANT_VIOLATION），不静默跳过', () => {
    const svc = makeService();
    recordPolicy(svc);
    const tampered = {
      ...svc.state,
      events: svc.state.events.map((event) =>
        event.type === 'delegation.policy_recorded'
          ? { ...event, payload: { ...event.payload, maxCommands: 0 } }
          : event,
      ),
    };
    const error = catchDomainError(() => latestDelegationPolicy(tampered));
    expect(error.code).toBe('INVARIANT_VIOLATION');
    expect(error.message).toContain('maxCommands');
  });

  it('delegationPolicyRecordOfEvent 只认委派策略事件', () => {
    const svc = makeService();
    const [conclusionEvent] = svc.dispatch(conclusionCommand());
    expect(delegationPolicyRecordOfEvent(conclusionEvent!)).toBeNull();
    const [policyEvent] = recordPolicy(svc);
    expect(delegationPolicyRecordOfEvent(policyEvent!)?.grants).toEqual(['delegate_memory']);
  });
});

describe('evaluateDelegation', () => {
  it('没有策略时不可代批，结论是「无授权」', () => {
    const svc = makeService();
    const evaluation = evaluateDelegation(svc.state, [conclusionCommand()]);
    expect(evaluation.canDelegate).toBe(false);
    expect(evaluation.authorized).toBe(false);
    expect(evaluation.summary).toBe('无授权');
    expect(evaluation.grants).toEqual([]);
    expect(evaluation.commands[0]!.reason).toBe('无授权：没有可用的委派策略');
  });

  it('只含 record_conclusion 的提案：可代批，1/5 条命令，预算 0/20', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 5, 20);
    const proposal = proposalOf(svc, recordProposal(svc, [conclusionCommand()]));

    const evaluation = evaluateDelegation(svc.state, proposal);
    expect(evaluation.canDelegate).toBe(true);
    expect(evaluation.grants).toEqual(['delegate_memory']);
    expect(evaluation.summary).toBe('可代批：delegate_memory，1/5 条命令，预算 0/20');
    expect(evaluation.commands).toHaveLength(1);
    expect(evaluation.commands[0]).toMatchObject({
      index: 0,
      type: 'record_conclusion',
      granted: true,
      grants: ['delegate_memory'],
    });
    expect(evaluation.commandBudget).toEqual({ used: 1, max: 5, exceeded: false });
    expect(evaluation.approvalBudget).toMatchObject({ used: 0, max: 20, exhausted: false });
  });

  it('含 complete_node 的提案：不可代批，命令不在授权集合内', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 5, 20);
    const proposal = proposalOf(svc, recordProposal(svc, [completeCommand()]));

    const evaluation = evaluateDelegation(svc.state, proposal);
    expect(evaluation.canDelegate).toBe(false);
    expect(evaluation.summary).toBe('不可代批：命令不在授权集合内');
    expect(evaluation.commands[0]).toMatchObject({
      type: 'complete_node',
      granted: false,
      grants: [],
      reason: '不可代批：命令不在授权集合内',
    });
  });

  it('命中多个授权码时按固定顺序输出', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_capture', 'delegate_inquiry', 'delegate_memory'], 5, 20);
    const proposal = proposalOf(
      svc,
      recordProposal(svc, [conclusionCommand(), inquiryCommand()]),
    );

    const evaluation = evaluateDelegation(svc.state, proposal);
    expect(evaluation.canDelegate).toBe(true);
    expect(evaluation.grants).toEqual(['delegate_memory', 'delegate_inquiry']);
    expect(evaluation.summary).toBe(
      '可代批：delegate_memory、delegate_inquiry，2/5 条命令，预算 0/20',
    );
  });

  it('命令数超出 maxCommands 时不可代批', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 2, 20);
    const proposal = proposalOf(
      svc,
      recordProposal(svc, [
        conclusionCommand('一'),
        conclusionCommand('二'),
        conclusionCommand('三'),
      ]),
    );

    const evaluation = evaluateDelegation(svc.state, proposal);
    expect(evaluation.canDelegate).toBe(false);
    expect(evaluation.summary).toBe('不可代批：命令数超出预算（3/2）');
    expect(evaluation.commandBudget).toEqual({ used: 3, max: 2, exceeded: true });
    // 逐条命令仍可被授权覆盖，失败只来自预算。
    expect(evaluation.commands.every((command) => command.granted)).toBe(true);
  });

  it('批准预算用尽后不可代批', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 5, 1);
    const approved = recordProposal(svc, [conclusionCommand()], 'proposal-approved');
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: approved,
      decision: 'approve',
      reason: '人批准',
    });
    const next = proposalOf(svc, recordProposal(svc, [conclusionCommand()], 'proposal-next'));

    expect(delegationApprovalBudget(svc.state, latestDelegationPolicy(svc.state))).toMatchObject({
      used: 1,
      max: 1,
      remaining: 0,
      exhausted: true,
    });
    const evaluation = evaluateDelegation(svc.state, next);
    expect(evaluation.canDelegate).toBe(false);
    expect(evaluation.summary).toBe('不可代批：批准预算已用尽（1/1）');
  });

  it('撤销后不可代批', () => {
    const svc = makeService();
    recordPolicy(svc);
    recordPolicy(svc, []);
    const evaluation = evaluateDelegation(svc.state, [conclusionCommand()]);
    expect(evaluation.canDelegate).toBe(false);
    expect(evaluation.revoked).toBe(true);
    expect(evaluation.summary).toBe('无授权：策略已撤销');
  });

  it('提案 check.blocking > 0 时不可代批', () => {
    const svc = makeService();
    recordPolicy(svc);

    const evaluation = evaluateDelegation(svc.state, {
      commands: [conclusionCommand()],
      check: { blocking: 2 },
    });

    expect(evaluation.canDelegate).toBe(false);
    expect(evaluation.blocking).toBe(2);
    expect(evaluation.summary).toBe('不可代批：提案检查存在 blocking（2）');
    expect(evaluation.reasons).toContain('不可代批：提案检查存在 blocking（2）');
  });

  it('禁止代批的命令被单独标出：即使未来白名单误加也不能代批', () => {
    const svc = makeService();
    recordPolicy(svc);
    const commands: Command[] = [
      {
        type: 'record_delegation_policy',
        grants: ['delegate_memory'],
        maxCommands: 5,
        maxApprovals: 20,
        reason: '自授权',
      },
    ];

    const evaluation = evaluateDelegation(svc.state, { commands, check: { blocking: 0 } });

    expect(evaluation.canDelegate).toBe(false);
    expect(evaluation.forbiddenCommands.map((view) => view.type)).toEqual([
      'record_delegation_policy',
    ]);
    expect(evaluation.commands[0]!.forbidden).toBe(true);
    expect(evaluation.reasons).toContain(
      '不可代批：包含禁止代批的命令（record_delegation_policy）',
    );
  });

  it('delegatedApprovalFor 只在全部守卫通过时返回策略来源', () => {
    const svc = makeService();
    recordPolicy(svc);
    const policy = latestDelegationPolicy(svc.state)!;

    const approval = delegatedApprovalFor(svc.state, {
      commands: [conclusionCommand()],
      check: { blocking: 0 },
    });
    expect(approval).not.toBeNull();
    expect(approval!.source).toEqual({
      policyId: policy.policyId,
      grantCodes: ['delegate_memory'],
      policyEventId: policy.eventId,
    });
    expect(approval!.reason).toContain('代批');

    expect(
      delegatedApprovalFor(svc.state, {
        commands: [completeCommand()],
        check: { blocking: 0 },
      }),
    ).toBeNull();
    expect(
      delegatedApprovalFor(svc.state, {
        commands: [conclusionCommand()],
        check: { blocking: 1 },
      }),
    ).toBeNull();
  });

  it('只读：评估前后 state 完全一致', () => {
    const svc = makeService();
    recordPolicy(svc);
    const proposal = proposalOf(svc, recordProposal(svc, [conclusionCommand()]));
    const before = snapshot(svc.state);
    evaluateDelegation(svc.state, proposal);
    buildDelegationPolicy(svc.state);
    expect(snapshot(svc.state)).toEqual(before);
  });
});

describe('授权码规范化', () => {
  it('去空白、去重并按固定顺序返回', () => {
    expect(
      normalizeDelegationGrants(['delegate_capture', 'delegate_memory', 'delegate_capture']),
    ).toEqual(['delegate_memory', 'delegate_capture']);
    expect(normalizeDelegationGrants([])).toEqual([]);
  });

  it('策略字段一次性归一：整数、范围与原因', () => {
    expect(
      normalizeDelegationPolicyInput({
        grants: ['delegate_inquiry'],
        maxCommands: 20,
        maxApprovals: 100,
        reason: `  ${REASON}  `,
      }),
    ).toEqual({
      grants: ['delegate_inquiry'],
      maxCommands: 20,
      maxApprovals: 100,
      reason: REASON,
    });
    expect(
      catchDomainError(() =>
        normalizeDelegationPolicyInput({
          grants: [],
          maxCommands: 1.5,
          maxApprovals: 20,
          reason: REASON,
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });
});

// ---------------------------------------------------------------------------
// delegation/v1：监督台账与影响预览
// ---------------------------------------------------------------------------

const AGENT = { id: 'agent-1', type: 'agent' } as const;

function recordAgentProposal(
  svc: ProjectService,
  commands: Command[],
  proposalId: string,
): string {
  svc.withActor(AGENT);
  try {
    return recordProposal(svc, commands, proposalId);
  } finally {
    svc.withActor({ id: 'tester', type: 'user' });
  }
}

/** 走真实应用路径（plan 元信息 + simulatePlan），返回已应用的新服务。 */
function applyProposal(svc: ProjectService, proposalId: string): ProjectService {
  const proposal = findProposal(svc.state, proposalId);
  const simulation = simulatePlan(
    svc.state,
    proposal.commands,
    createSystemContext({
      ids: createSequentialIds(10_000),
      clock: createSteppingClock('2026-11-24T09:00:00.000Z'),
      actor: { id: 'applier', type: 'user' },
      plan: { id: proposal.planId, reason: proposal.reason },
    }),
  );
  expect(simulation.ok).toBe(true);
  return new ProjectService(simulation.state);
}

describe('delegation/v1 监督台账', () => {
  it('没有策略：明确无授权，历史与预算为空', () => {
    const svc = makeService();
    const ledger = buildDelegationLedger(svc.state, projectProposals(svc.state));

    expect(ledger.schemaVersion).toBe('delegation/v1');
    expect(ledger.policy).toBeNull();
    expect(ledger.revoked).toBe(false);
    expect(ledger.budget).toBeNull();
    expect(ledger.policyHistory).toEqual([]);
    expect(ledger.policyHistoryTotal).toBe(0);
    expect(ledger.approvals).toEqual([]);
    expect(ledger.approvalsTotal).toBe(0);
    expect(ledger.hints).toEqual([]);
    expect(ledger.summary).toBe('无授权（历史策略 0 条，代批 0 次）');
  });

  it('策略历史最新在前，当前策略有唯一 current 标记', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 5, 20, '第一条');
    recordPolicy(svc, ['delegate_inquiry'], 3, 10, '第二条');
    recordPolicy(svc, [], 1, 1, '撤销');

    const history = delegationPolicyHistory(svc.state);
    expect(history.map((entry) => entry.reason)).toEqual(['撤销', '第二条', '第一条']);

    const ledger = buildDelegationLedger(svc.state, projectProposals(svc.state));
    expect(ledger.revoked).toBe(true);
    expect(ledger.policyHistory.map((entry) => entry.current)).toEqual([true, false, false]);
    expect(ledger.policyHistory[0]!.revoked).toBe(true);
    expect(ledger.summary).toContain('无授权');
    expect(ledger.summary).toContain('历史策略 3 条');
  });

  it('代批历史：提案 / 命令摘要 / 批准 revision / 未应用状态，并给出启发式提示', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 5, 20);
    const policy = latestDelegationPolicy(svc.state)!;
    recordAgentProposal(
      svc,
      [conclusionCommand('一'), conclusionCommand('二')],
      'proposal-d1',
    );

    const ledger = buildDelegationLedger(svc.state, projectProposals(svc.state));
    expect(ledger.approvalsTotal).toBe(1);
    const entry = ledger.approvals[0]!;
    expect(entry).toMatchObject({
      proposalId: 'proposal-d1',
      policyId: policy.policyId,
      policyEventId: policy.eventId,
      grantCodes: ['delegate_memory'],
      commandCount: 2,
      commandSummary: 'record_conclusion×2',
      appliedRevision: null,
      status: 'approved',
      applied: false,
    });
    expect(entry.approvalRevision).toBeGreaterThan(policy.projectRevision);

    const hint = ledger.hints.find((item) => item.code === 'delegated_not_applied');
    expect(hint).toBeDefined();
    expect(hint!.heuristic).toBe(true);
    expect(hint!.count).toBe(1);
    expect(hint!.refs).toEqual(['proposal-d1']);
  });

  it('已应用的代批记录应用 revision，且不再提示未应用', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 5, 20);
    recordAgentProposal(svc, [conclusionCommand()], 'proposal-d2');
    const applied = applyProposal(svc, 'proposal-d2');

    const ledger = buildDelegationLedger(applied.state, projectProposals(applied.state));
    const entry = ledger.approvals[0]!;
    expect(entry.status).toBe('applied');
    expect(entry.applied).toBe(true);
    expect(entry.appliedRevision).not.toBeNull();
    expect(entry.appliedRevision!).toBeGreaterThan(entry.approvalRevision);
    expect(ledger.hints.some((item) => item.code === 'delegated_not_applied')).toBe(false);
  });

  it('预算将尽 → 用尽：提示固定 heuristic 且不阻塞读取', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 5, 5);
    for (let index = 1; index <= 4; index += 1) {
      recordAgentProposal(svc, [conclusionCommand(`第 ${index} 条`)], `proposal-b${index}`);
    }

    const low = buildDelegationLedger(svc.state, projectProposals(svc.state));
    expect(low.budget).toMatchObject({ used: 4, max: 5, remaining: 1, exhausted: false, active: true });
    const lowHint = low.hints.find((item) => item.code === 'budget_low');
    expect(lowHint).toBeDefined();
    expect(lowHint!.heuristic).toBe(true);

    recordAgentProposal(svc, [conclusionCommand('第五条')], 'proposal-b5');
    const exhausted = buildDelegationLedger(svc.state, projectProposals(svc.state));
    expect(exhausted.budget).toMatchObject({ used: 5, max: 5, remaining: 0, exhausted: true });
    expect(exhausted.hints.some((item) => item.code === 'budget_exhausted')).toBe(true);
    expect(exhausted.hints.some((item) => item.code === 'budget_low')).toBe(false);
  });

  it('撤销后：无授权但历史保留，并提示未监督提案', () => {
    const svc = makeService();
    recordPolicy(svc, ['delegate_memory'], 5, 20);
    recordAgentProposal(svc, [conclusionCommand()], 'proposal-before-revoke');
    recordPolicy(svc, [], 1, 1, '撤销');

    svc.withActor(AGENT);
    recordProposal(svc, [conclusionCommand('撤销后')], 'proposal-after-revoke');
    svc.withActor({ id: 'tester', type: 'user' });

    const ledger = buildDelegationLedger(svc.state, projectProposals(svc.state));
    expect(ledger.revoked).toBe(true);
    expect(ledger.grants).toEqual([]);
    expect(ledger.summary).toContain('无授权');
    expect(ledger.policyHistoryTotal).toBe(2);
    expect(ledger.approvalsTotal).toBe(1);

    const hint = ledger.hints.find((item) => item.code === 'post_revoke_unsupervised');
    expect(hint).toBeDefined();
    expect(hint!.heuristic).toBe(true);
    expect(hint!.count).toBe(1);
    expect(hint!.refs).toEqual(['proposal-after-revoke']);
  });

  it('固定上限截断：全量计数保留，输出最多 20 条', () => {
    const svc = makeService();
    for (let index = 1; index <= DELEGATION_LEDGER_POLICY_LIMIT + 1; index += 1) {
      recordPolicy(svc, ['delegate_memory'], 5, 20, `策略 ${index}`);
    }

    const ledger = buildDelegationLedger(svc.state, projectProposals(svc.state));
    expect(ledger.policyHistoryTotal).toBe(DELEGATION_LEDGER_POLICY_LIMIT + 1);
    expect(ledger.policyHistory).toHaveLength(DELEGATION_LEDGER_POLICY_LIMIT);
    expect(ledger.policyHistoryTruncated).toBe(true);
  });

  it('只读：台账前后 state 与提案状态完全一致', () => {
    const svc = makeService();
    recordPolicy(svc);
    recordAgentProposal(svc, [conclusionCommand()], 'proposal-readonly');
    const before = snapshot(svc.state);
    const proposalsBefore = snapshot(projectProposals(svc.state));

    buildDelegationLedger(svc.state, projectProposals(svc.state));

    expect(snapshot(svc.state)).toEqual(before);
    expect(snapshot(projectProposals(svc.state))).toEqual(proposalsBefore);
  });

  it('外来项目的提案列表直接拒绝，不静默混入', () => {
    const svc = makeService();
    const other = makeService('另一个项目', {
      context: { ids: createSequentialIds(100) },
    });
    recordProposal(other, [conclusionCommand()], 'proposal-other');
    const foreign = projectProposals(other.state);

    expect(
      catchDomainError(() => buildDelegationLedger(svc.state, foreign)).code,
    ).toBe('INVALID_ARGUMENT');
  });
});

describe('previewDelegation', () => {
  function recordPreviewProposal(
    svc: ProjectService,
    proposalId: string,
    commands: Command[],
    check: ProposalRecord['check'] = { blocking: 0, warning: 0, findings: [] },
  ): void {
    svc.dispatch({
      type: 'record_proposal',
      proposalId,
      planId: proposalId,
      baselineRevision: svc.state.project.revision,
      reason: '预览测试',
      commands,
      check,
      diff: { added: 0, updated: 0, removed: 0 },
    });
  }

  function previewState(svc: ProjectService, grants: DelegationGrantCode[], maxCommands = 2, maxApprovals = 2) {
    return previewDelegation(
      svc.state,
      { grants, maxCommands, maxApprovals },
      projectProposals(svc.state),
    );
  }

  it('按时间正序重放：命令覆盖 / 禁止命令 / blocking / 命令预算 / 批准预算', () => {
    const svc = makeService();
    recordPreviewProposal(svc, 'preview-1', [conclusionCommand('一')]);
    recordPreviewProposal(svc, 'preview-2', [completeCommand()]);
    recordPreviewProposal(svc, 'preview-3', [conclusionCommand('二'), conclusionCommand('三')]);
    recordPreviewProposal(svc, 'preview-4', [conclusionCommand('四')]);
    recordPreviewProposal(svc, 'preview-5', [
      conclusionCommand('五'),
      conclusionCommand('六'),
      conclusionCommand('七'),
    ]);
    recordPreviewProposal(svc, 'preview-6', [conclusionCommand('八')], {
      blocking: 1,
      warning: 0,
      findings: [
        {
          code: 'test_blocking',
          severity: 'blocking',
          message: '测试 blocking',
          commandIndex: null,
          entityId: null,
        },
      ],
    });

    const preview = previewState(svc, ['delegate_memory'], 2, 2);

    expect(preview.schemaVersion).toBe('delegation/v1');
    expect(preview.hypothetical).toBe(true);
    expect(preview.total).toBe(6);
    expect(preview.matched).toBe(2);
    expect(preview.matches.map((match) => match.proposalId)).toEqual([
      'preview-1',
      'preview-3',
    ]);
    expect(preview.matches.map((match) => match.remainingAfter)).toEqual([1, 0]);
    expect(preview.matches[1]!.grantCodes).toEqual(['delegate_memory']);
    expect(preview.budget).toEqual({ max: 2, used: 2, remaining: 0, exhausted: true });
    expect(preview.summary).toBe('若采用该策略，历史 6 份提案中 2 份会被代批');
  });

  it('同一事件流与同一参数输出稳定，且不改变任何提案状态', () => {
    const svc = makeService();
    recordPreviewProposal(svc, 'preview-a', [conclusionCommand()]);
    recordPreviewProposal(svc, 'preview-b', [inquiryCommand()]);
    const proposalsBefore = snapshot(projectProposals(svc.state));
    const stateBefore = snapshot(svc.state);

    const first = previewState(svc, ['delegate_memory', 'delegate_inquiry'], 5, 20);
    const second = previewState(svc, ['delegate_memory', 'delegate_inquiry'], 5, 20);

    expect(second).toEqual(first);
    expect(snapshot(svc.state)).toEqual(stateBefore);
    expect(snapshot(projectProposals(svc.state))).toEqual(proposalsBefore);
  });

  it('授权码与预算非法时 fail fast，不回退默认值', () => {
    const svc = makeService();
    expect(
      catchDomainError(() =>
        previewDelegation(
          svc.state,
          { grants: ['delegate_unknown'], maxCommands: 5, maxApprovals: 20 },
          projectProposals(svc.state),
        ),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        previewDelegation(
          svc.state,
          { grants: ['delegate_memory'], maxCommands: 0, maxApprovals: 20 },
          projectProposals(svc.state),
        ),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('超限：列出固定上限内的 proposalId，同时保留全量计数与截断标记', () => {
    const svc = makeService();
    const total = DELEGATION_LEDGER_PREVIEW_LIMIT + 1;
    for (let index = 1; index <= total; index += 1) {
      recordPreviewProposal(svc, `preview-t${String(index).padStart(2, '0')}`, [
        conclusionCommand(`第 ${index} 条`),
      ]);
    }

    const preview = previewState(svc, ['delegate_memory'], 5, 100);

    expect(preview.total).toBe(total);
    expect(preview.matched).toBe(total);
    expect(preview.matches).toHaveLength(DELEGATION_LEDGER_PREVIEW_LIMIT);
    expect(preview.matchesTruncated).toBe(true);
    expect(preview.matches[0]!.proposalId).toBe('preview-t01');
    expect(preview.budget).toEqual({
      max: 100,
      used: total,
      remaining: 100 - total,
      exhausted: false,
    });
  });
});
