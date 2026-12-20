import { describe, expect, it } from 'vitest';
import {
  DomainError,
  ProjectService,
  SHIFT_DRAFT_SCHEMA_VERSION,
  SHIFT_REPORT_BOUNDARY_STATEMENT,
  WORK_SHIFT_BOUNDARY_STATEMENT,
  buildShiftPlan,
  buildShiftReport,
  buildShiftStartProposal,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseShiftDraft,
  type NewNodeInput,
  type ShiftReportItem,
} from '@project-engine/core';
import {
  SHIFT_DECISION_LABEL,
  SHIFT_READ_ONLY_NOTE,
  SHIFT_REPORT_STATUS_LABEL,
  SHIFT_STOP_LABEL,
  shiftCodeLabel,
  shiftReportItemView,
  shiftReportView,
  shiftView,
} from '../src/pages/shift';

/**
 * 班次视图测试：前半段用真实 core 投影验证「页面只转发」，
 * 后半段锁定空态 / 错误态 / 截断 / 未知值 / 只读。
 */

const FIXED_START = '2026-12-01T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T5 班次', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function addNode(
  svc: ProjectService,
  parentId: string,
  name: string,
  input: Partial<NewNodeInput> = {},
): string {
  const events = svc.dispatch({
    type: 'create_node',
    parentId,
    input: { name, ...input },
  });
  const created = events.find(
    (event) =>
      event.type === 'item.created' ||
      event.type === 'version.created' ||
      event.type === 'system.created',
  );
  if (!created || created.nodeId === null) throw new Error(`缺少创建事件：${name}`);
  return created.nodeId;
}

function setup(name = 'V0.1') {
  const svc = makeService();
  const version = addNode(svc, svc.rootId, name, { type: 'version' });
  return { svc, version };
}

function declare(svc: ProjectService, itemId: string, paths: string[]): void {
  svc.dispatch({ type: 'declare_item_paths', itemId, paths, reason: '路径声明' });
}

describe('班次视图：只转发 work-shift/v1 与 shift-report/v1', () => {
  it('空版本：班次与回执都显式空态，不伪造成员', () => {
    const { svc, version } = setup();
    const view = shiftView(svc.state, version, { generatedAt: FIXED_START });

    expect(view.plan.status).toBe('empty');
    expect(view.plan.empty).toMatchObject({ kind: 'empty', title: '没有可开工波次' });
    expect(view.plan.empty?.detail).toContain('没有可开工波次');
    expect(view.plan.members.entries).toEqual([]);
    expect(view.plan.members.total).toBe(0);
    expect(view.plan.waveOptions).toEqual([]);
    expect(view.plan.wave).toBeNull();
    expect(view.plan.shiftIdText).toContain('无');
    expect(view.plan.boundaryStatement).toBe(WORK_SHIFT_BOUNDARY_STATEMENT);
    expect(view.plan.countsSummary).toContain('班次成员 0');

    expect(view.report.status).toBe('empty');
    expect(view.report.empty?.kind).toBe('empty');
    expect(view.report.note).toContain('没有班次提案');
    expect(view.report.items.entries).toEqual([]);
    expect(view.report.counts.items).toBe(0);
    expect(view.report.boundaryStatement).toBe(SHIFT_REPORT_BOUNDARY_STATEMENT);
  });

  it('Demo：波次 1 有 3 个成员、1 个冲突解释、1 个已租事项与一条边界声明', () => {
    const { svc, version } = setup('V0.4');
    const sharedA = addNode(svc, version, '共享 A');
    const sharedB = addNode(svc, version, '共享 B');
    const plainC = addNode(svc, version, '普通 C');
    const plainD = addNode(svc, version, '普通 D');
    const leased = addNode(svc, version, '已租 E');
    declare(svc, sharedA, ['apps/web']);
    declare(svc, sharedB, ['apps/web/src']);
    svc.dispatch({ type: 'claim_work', nodeId: leased, session: '会话-1', reason: '开始' });

    // 页面注入项目更新时间：generatedAt 与租约判断时间都来自 state，不读浏览器时钟。
    const generatedAt = svc.state.project.updatedAt;
    const view = shiftView(svc.state, version, { generatedAt, wave: 1 });

    expect(view.plan.status).toBe('ready');
    expect(view.plan.wave).toBe(1);
    expect(view.plan.members.total).toBe(3);
    expect(view.plan.members.entries.map((member) => member.itemId)).toEqual([
      sharedA,
      plainC,
      plainD,
    ]);
    // 冲突会把共享路径的一方推到更晚波次，但冲突解释仍是整版投影的一条。
    expect(view.plan.waveOptions.map((option) => option.wave)).toEqual([1, 2]);

    expect(view.plan.conflicts.total).toBe(1);
    const conflict = view.plan.conflicts.entries[0]!;
    expect(conflict.kind).toBe('path_overlap');
    expect(conflict.pathsText).toBe('apps/web');

    expect(view.plan.occupied.total).toBe(1);
    const occupied = view.plan.occupied.entries[0]!;
    expect(occupied.itemId).toBe(leased);
    expect(occupied.leaseText).toContain('会话-1');

    expect(view.plan.boundaryStatement).toBe(
      '班次是建议，不是锁；提案不是执行；报告不是裁决。',
    );
    expect(view.plan.generatedAt).toBe(generatedAt);
    expect(view.plan.now).toBe(generatedAt);
    expect(view.report.wave).toBe(1);
  });

  it('回执：只有提案未应用时显式 not_started，不伪造成员', () => {
    const { svc, version } = setup('V0.5');
    const first = addNode(svc, version, 'A');
    const draft = parseShiftDraft({
      schemaVersion: SHIFT_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision: svc.revision,
      wave: 1,
      operations: [
        { type: 'claim_work', item: first, session: '班次-1', ttlMinutes: 1440, reason: '开工' },
      ],
    });
    const built = buildShiftStartProposal(
      svc.state,
      { draft },
      createSystemContext({
        ids: createSequentialIds(10_000),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'shift-test', type: 'agent' },
      }),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    svc.dispatch(built.command);

    const view = shiftView(svc.state, version, { generatedAt: FIXED_START, wave: 1 });
    expect(view.plan.members.total).toBe(1);
    expect(view.report.status).toBe('not_started');
    expect(view.report.shiftId).toBe(built.proposalId);
    expect(view.report.proposal?.status).toBe('proposed');
    expect(view.report.items.entries).toEqual([]);
    expect(view.report.counts.items).toBe(0);
    expect(view.report.empty?.kind).toBe('not_started');
    expect(view.report.note).toContain('尚未应用');
  });

  it('显式截断：limit 只截断展示，counts / total 仍是全量', () => {
    const { svc, version } = setup('V0.6');
    for (const name of ['A', 'B', 'C']) addNode(svc, version, name);

    const view = shiftView(svc.state, version, { generatedAt: FIXED_START, limit: 1 });
    expect(view.plan.limit).toBe(1);
    expect(view.plan.counts.members).toBe(3);
    expect(view.plan.members).toMatchObject({ total: 3, kept: 1, truncated: true });
    expect(view.plan.members.truncationText).toContain('1/3');
    expect(view.plan.truncations.map((entry) => entry.key)).toContain('shift');
    expect(view.plan.waveOptions[0]).toMatchObject({
      wave: 1,
      total: 3,
      kept: 1,
      truncated: true,
    });
  });

  it('错误态：波次不存在时 Fail Fast，由调用方展示错误', () => {
    const { svc, version } = setup('V0.7');
    addNode(svc, version, 'A');
    expect(() => shiftView(svc.state, version, { generatedAt: FIXED_START, wave: 99 })).toThrow(
      DomainError,
    );
    try {
      shiftView(svc.state, version, { generatedAt: FIXED_START, wave: 99 });
    } catch (caught) {
      expect(caught).toBeInstanceOf(DomainError);
      expect((caught as DomainError).code).toBe('INVALID_ARGUMENT');
    }
  });

  it('只转发投影：成员、门禁、计数、冲突、占用、原因、判断与停止条件与 core 一致', () => {
    const { svc, version } = setup('V0.8');
    const left = addNode(svc, version, '共享 A');
    const right = addNode(svc, version, '共享 B');
    const leased = addNode(svc, version, '已租 C');
    declare(svc, left, ['packages/core']);
    declare(svc, right, ['packages/core/src']);
    svc.dispatch({ type: 'claim_work', nodeId: leased, session: '会话-1', reason: '开始' });

    const plan = buildShiftPlan(svc.state, version, { generatedAt: FIXED_START, wave: 1 });
    const view = shiftView(svc.state, version, { generatedAt: FIXED_START, wave: 1 });

    expect(view.plan.schemaVersion).toBe(plan.schemaVersion);
    expect(view.plan.counts).toEqual(plan.counts);
    expect(view.plan.members.entries.map((member) => [member.itemId, member.gate])).toEqual(
      plan.shift.entries.map((item) => [item.itemId, item.gate]),
    );
    expect(view.plan.members.total).toBe(plan.shift.total);
    expect(
      view.plan.waveOptions.map((option) => [
        option.wave,
        option.total,
        option.kept,
        option.truncated,
      ]),
    ).toEqual(
      plan.waves.map((wave) => [wave.wave, wave.total, wave.items.length, wave.truncated]),
    );
    expect(view.plan.members.entries.map((member) => member.leaseText)).toEqual(
      plan.shift.entries.map((item) =>
        item.lease === null
          ? null
          : `租约 ${item.lease.leaseId} · 持有人 ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt}`,
      ),
    );
    expect(view.plan.conflicts.entries.map((conflict) => conflict.itemIds)).toEqual(
      plan.conflicts.entries.map((conflict) => conflict.itemIds),
    );
    expect(view.plan.occupied.entries.map((entry) => entry.itemId)).toEqual(
      plan.occupied.entries.map((entry) => entry.itemId),
    );
    expect(view.plan.reasons.entries.map((entry) => entry.code)).toEqual(
      plan.reasons.entries.map((entry) => entry.code),
    );
    expect(view.plan.decisions.entries.map((entry) => entry.code)).toEqual(
      plan.decisions.entries.map((entry) => entry.code),
    );
    expect(view.plan.stops.entries.map((entry) => entry.code)).toEqual(
      plan.stops.entries.map((entry) => entry.code),
    );
    expect(view.plan.stops.entries.map((entry) => entry.message)).toEqual(
      plan.stops.entries.map((entry) => entry.message),
    );

    const report = buildShiftReport(svc.state, {
      version,
      wave: 1,
      generatedAt: FIXED_START,
    });
    const reportView = shiftReportView(report);
    expect(reportView.status).toBe(report.status);
    expect(reportView.counts).toEqual(report.counts);
    expect(reportView.items.total).toBe(report.items.total);
    expect(reportView.pending.total).toBe(report.pending.total);
    expect(reportView.deviations.total).toBe(report.deviations.total);
    expect(reportView.findings.total).toBe(report.findings.total);
    expect(reportView.inquiries.total).toBe(report.inquiries.total);
    expect(reportView.leases.total).toBe(report.leases.total);
    expect(reportView.after.total).toBe(report.after.total);
    expect(reportView.closeout.total).toBe(report.closeout.total);
    expect(reportView.generatedAt).toBe(report.generatedAt);
    expect(reportView.now).toBe(report.now);
  });

  it('未知值显示未知：未知 code 与 null 字段都不猜一个最像的', () => {
    expect(shiftCodeLabel(SHIFT_DECISION_LABEL, 'future_decision')).toBe(
      '未知（future_decision）',
    );
    expect(shiftCodeLabel(SHIFT_DECISION_LABEL, null)).toBe('未知');
    expect(shiftCodeLabel(SHIFT_REPORT_STATUS_LABEL, 'future_status')).toBe(
      '未知（future_status）',
    );
    expect(shiftCodeLabel(SHIFT_STOP_LABEL, undefined)).toBe('未知');

    const unreadable: ShiftReportItem = {
      itemId: 'item:missing',
      itemName: null,
      status: null,
      sources: { claimed: 0, roundsOpened: 0 },
      rounds: { opened: 0, closed: 0, open: 0, facts: 0, entries: [] },
      pending: null,
      deviations: null,
      acceptance: null,
      lease: null,
      findings: 0,
      inquiries: 0,
      proposalsAfter: 0,
    };
    const item = shiftReportItemView(unreadable);
    expect(item.nameText).toContain('未知');
    expect(item.statusText).toBe('未知');
    expect(item.pendingText).toBe('未知');
    expect(item.deviationsText).toBe('未知');
    expect(item.acceptanceText).toBe('未知');
    expect(item.leaseText).toBe('无有效租约');
  });

  it('只读：视图不携带命令，也不提供认领 / 启动 / 批准 / 关闭入口', () => {
    const { svc, version } = setup('V0.9');
    addNode(svc, version, 'A');
    const view = shiftView(svc.state, version, { generatedAt: FIXED_START });

    expect(SHIFT_READ_ONLY_NOTE).toContain('只读');
    expect(SHIFT_READ_ONLY_NOTE).toContain('不是锁');
    const member = view.plan.members.entries[0]!;
    expect(member).not.toHaveProperty('command');
    expect(member).not.toHaveProperty('apply');
    expect(view.report).not.toHaveProperty('command');
    expect(JSON.stringify(view)).not.toMatch(
      /"(type|command)":"(claim_work|open_round|resolve_proposal|apply_)"/,
    );
  });
});
