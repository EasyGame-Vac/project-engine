import { describe, expect, it } from 'vitest';
import {
  CASE_AGENDA_ENTRY_LIMIT,
  CASE_CHECK_LIMIT,
  CASE_COMMAND_LIMIT,
  CASE_SCHEMA_VERSION,
  buildCaseForProposal,
  nextCase,
  type Case,
  type ProjectState,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Service = ReturnType<typeof makeService>;

/** 记录一条提案；check 摘要始终与 findings 一致。基线默认取记录前的当前 revision。 */
function recordProposal(
  svc: Service,
  overrides: Partial<Record<string, unknown>> = {},
): string {
  const proposalId = (overrides['proposalId'] as string | undefined) ?? 'proposal-1';
  const findings = (overrides['findings'] as
    | Array<{
        code: string;
        severity: 'blocking' | 'warning';
        message: string;
        commandIndex?: number | null;
        entityId?: string | null;
      }>
    | undefined) ?? [];
  const check =
    (overrides['check'] as Record<string, unknown> | undefined) ??
    {
      blocking: findings.filter((finding) => finding.severity === 'blocking').length,
      warning: findings.filter((finding) => finding.severity === 'warning').length,
      findings: findings.map((finding) => ({
        commandIndex: null,
        entityId: null,
        ...finding,
      })),
    };
  const { findings: _findings, check: _check, ...rest } = overrides;
  svc.dispatch({
    type: 'record_proposal',
    proposalId,
    planId: `plan-${proposalId}`,
    baselineRevision: svc.state.project.revision,
    reason: '推进事项',
    intent: '补充意图',
    commands: [{ type: 'set_project_direction', expectation: '方向' }],
    diff: { added: 1, updated: 0, removed: 0 },
    ...rest,
    check,
  } as unknown as Parameters<Service['dispatch']>[0]);
  return proposalId;
}

function caseFor(state: ProjectState, ref: string): Case {
  return buildCaseForProposal(state, ref, { generatedAt: GENERATED_AT });
}

function next(state: ProjectState, version?: string): Case {
  return nextCase(state, {
    generatedAt: GENERATED_AT,
    ...(version === undefined ? {} : { version }),
  });
}

describe('判断案件 case/v1', () => {
  it('空队列显式 empty：输出「没有待判断事实」，不伪造案件', () => {
    const svc = makeService();
    const result = next(svc.state);

    expect(result.schemaVersion).toBe(CASE_SCHEMA_VERSION);
    expect(result.status).toBe('empty');
    expect(result.note).toBe('没有待判断事实');
    expect(result.proposal).toBeNull();
    expect(result.agenda).toBeNull();
    expect(result.target).toBeNull();
    expect(result.options).toEqual([]);
    expect(result.unknowns).toEqual([]);
    expect(result.recommendation).toBeNull();
    expect(result.queueTotal).toBe(0);
    expect(result.revision).toBe(svc.state.project.revision);
  });

  it('待批提案：事实、按序命令、检查、diff、判断台、固定选项与保守建议齐全', () => {
    const svc = makeService();
    const baseline = svc.state.project.revision;
    const proposalId = recordProposal(svc, {
      proposalId: 'proposal-full',
      findings: [
        {
          code: 'plan_warning',
          severity: 'warning',
          message: '命令有提醒',
          commandIndex: 0,
          entityId: 'item-1',
        },
      ],
      diff: { added: 2, updated: 1, removed: 0 },
    });

    const result = caseFor(svc.state, proposalId);
    expect(result.status).toBe('ready');
    expect(result.target).toEqual({ kind: 'proposal', id: proposalId });

    const proposal = result.proposal!;
    expect(proposal.factId).toBe(`proposal:${proposalId}`);
    expect(proposal.reason).toBe('推进事项');
    expect(proposal.intent).toBe('补充意图');
    expect(proposal.status).toBe('proposed');
    expect(proposal.baselineRevision).toBe(baseline);
    expect(proposal.proposedRevision).toBe(baseline + 1);
    expect(proposal.currentRevision).toBe(baseline + 1);
    expect(proposal.expired).toBe(false);
    expect(proposal.approvedNotApplied).toBe(false);
    expect(proposal.revisions.map((fact) => fact.factId)).toEqual([
      `revision:baseline:${baseline}`,
      `revision:proposed:${baseline + 1}`,
      `revision:current:${baseline + 1}`,
    ]);
    expect(proposal.commands.map((command) => command.factId)).toEqual([
      'command:0:set_project_direction',
    ]);
    expect(proposal.commands[0]?.irreversible).toBe(false);
    expect(proposal.checks).toMatchObject({ blocking: 0, warning: 1, total: 1, kept: 1 });
    expect(proposal.checks.findings[0]).toMatchObject({
      factId: 'check:plan_warning',
      code: 'plan_warning',
      commandIndex: 0,
      entityId: 'item-1',
    });
    expect(proposal.diff.facts.map((fact) => fact.factId)).toEqual([
      'diff:added:2',
      'diff:updated:1',
      'diff:removed:0',
    ]);

    expect(result.agenda).not.toBeNull();
    expect(result.agenda!.factId).toBe(`agenda:proposal:${proposalId}`);
    expect(result.agenda!.severity).toBe('warning');
    expect(result.agenda!.entries.map((entry) => entry.factId)).toEqual([
      `inbox:${proposalId}`,
    ]);

    expect(result.options.map((option) => option.label)).toEqual(['批准', '驳回', '暂不处理']);
    expect(result.options[0]).toMatchObject({
      key: 'approve',
      command: `rdhub plan approve ${proposalId}`,
      irreversible: false,
    });
    expect(result.options[1]?.command).toBe(
      `rdhub plan reject ${proposalId} --reason <原因>`,
    );
    expect(result.options[2]).toMatchObject({ key: 'hold', command: null });
    expect(result.options[2]?.consequence).toContain('不写入任何事件');

    expect(result.recommendation).toMatchObject({
      option: 'approve',
      command: `rdhub plan approve ${proposalId}`,
    });
    expect(result.recommendation!.factIds).toContain(`proposal:${proposalId}`);
    expect(result.recommendation!.factIds).toContain(`agenda:proposal:${proposalId}`);

    expect(result.limits).toEqual({
      commands: CASE_COMMAND_LIMIT,
      checks: CASE_CHECK_LIMIT,
      agendaEntries: CASE_AGENDA_ENTRY_LIMIT,
    });
  });

  it('基线过期：明确标记、判断台 blocking、批准说明会被拒绝，且不推荐批准', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-stale' });
    svc.dispatch({ type: 'set_project_direction', expectation: '新方向' });

    const result = caseFor(svc.state, proposalId);
    expect(result.proposal!.expired).toBe(true);
    expect(result.proposal!.currentRevision).toBe(svc.state.project.revision);
    expect(result.agenda!.severity).toBe('blocking');
    expect(result.options[0]?.consequence).toContain('VERSION_CONFLICT');
    expect(result.unknowns.map((unknown) => unknown.code)).toContain('baseline_stale');
    expect(result.recommendation).toMatchObject({ option: 'hold', command: null });
    expect(result.recommendation!.factIds).toEqual(
      expect.arrayContaining([
        'proposal:proposal-stale',
        `revision:current:${svc.state.project.revision}`,
      ]),
    );
  });

  it('含不可逆命令：逐条标记，批准选项标记不可逆，永不进入建议', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项', { status: 'in_progress' });
    const proposalId = recordProposal(svc, {
      proposalId: 'proposal-irreversible',
      commands: [
        { type: 'change_status', nodeId: item, to: 'review' },
        { type: 'complete_node', nodeId: item },
      ],
    });

    const result = caseFor(svc.state, proposalId);
    expect(result.proposal!.commands.map((command) => command.irreversible)).toEqual([
      false,
      true,
    ]);
    expect(result.proposal!.commands[1]?.factId).toBe(`command:1:complete_node`);
    expect(result.options[0]?.irreversible).toBe(true);
    expect(result.unknowns.map((unknown) => unknown.code)).toContain(
      'irreversible_commands',
    );
    expect(result.recommendation).toMatchObject({ option: 'hold', command: null });
    expect(result.recommendation!.option).not.toBe('approve');
    expect(result.recommendation!.command).toBeNull();
    expect(result.recommendation!.factIds).toContain('command:1:complete_node');
  });

  it('已批准未应用：明确状态、离开判断台、批准命令不可用，建议暂不处理', () => {
    const svc = makeService();
    const proposalId = recordProposal(svc, { proposalId: 'proposal-approved' });
    svc.dispatch({ type: 'resolve_proposal', proposalId, decision: 'approve' });

    const result = caseFor(svc.state, proposalId);
    expect(result.proposal!.status).toBe('approved');
    expect(result.proposal!.approvedNotApplied).toBe(true);
    expect(result.agenda).toBeNull();
    expect(result.unknowns.map((unknown) => unknown.code)).toEqual(
      expect.arrayContaining(['not_in_agenda', 'approved_not_applied']),
    );
    expect(result.options[0]?.consequence).toContain('已批准未应用');
    expect(result.options[0]?.consequence).toContain(`rdhub plan apply ${proposalId}`);
    expect(result.recommendation).toMatchObject({ option: 'hold', command: null });
  });

  it('同一 revision 输出稳定；只读：不改 state、不写事件、不增 revision', () => {
    const svc = makeService();
    recordProposal(svc, { proposalId: 'proposal-stable' });
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const first = next(svc.state);
    const second = next(svc.state);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
  });

  it('下一条：待批提案取第一条；批准后自动显示下一条', () => {
    const svc = makeService();
    recordProposal(svc, { proposalId: 'proposal-1' });
    expect(next(svc.state).target).toEqual({ kind: 'proposal', id: 'proposal-1' });

    svc.dispatch({ type: 'resolve_proposal', proposalId: 'proposal-1', decision: 'approve' });
    recordProposal(svc, { proposalId: 'proposal-2' });
    expect(next(svc.state).target).toEqual({ kind: 'proposal', id: 'proposal-2' });
  });

  it('目标不存在：保留 NODE_NOT_FOUND；目标不唯一：保留 DUPLICATE', () => {
    const svc = makeService();
    const missing = catchDomainError(() => caseFor(svc.state, 'missing'));
    expect(missing.code).toBe('NODE_NOT_FOUND');

    recordProposal(svc, { proposalId: 'proposal-a', planId: 'shared-plan' });
    recordProposal(svc, { proposalId: 'proposal-b', planId: 'shared-plan' });
    const ambiguous = catchDomainError(() => caseFor(svc.state, 'shared-plan'));
    expect(ambiguous.code).toBe('DUPLICATE');
    expect((ambiguous.details['candidates'] as string[]).slice().sort()).toEqual([
      'proposal-a',
      'proposal-b',
    ]);
  });
});
