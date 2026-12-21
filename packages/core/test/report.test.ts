import { describe, expect, it } from 'vitest';
import {
  REPORT_RECORDED_EVENT_TYPE,
  REPORT_SCHEMA_VERSION,
  buildReportSnapshot,
  diffReportSnapshots,
  latestReportCheckpoint,
  projectReportCheckpoints,
  type ReportSnapshot,
} from '../src/index.js';
import {
  addNode,
  catchDomainError,
  completeLeaf,
  makeService,
  submitForReview,
} from './helpers.js';
import { createSampleProject } from './fixtures.js';

const SNAPSHOT_TIME = '2026-12-01T00:00:00.000Z';

describe('汇报快照 report/v1', () => {
  it('按固定时钟生成确定性快照，周期使用 revision 区间', () => {
    const svc = createSampleProject();
    const first = buildReportSnapshot(svc.state, {
      generatedAt: SNAPSHOT_TIME,
      fromRevision: 0,
    });
    const again = buildReportSnapshot(svc.state, {
      generatedAt: SNAPSHOT_TIME,
      fromRevision: 0,
    });

    expect(first).toEqual(again);
    expect(first.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(first.schemaVersion).toBe('report/v1');
    expect(first.projectId).toBe(svc.state.project.id);
    expect(first.revision).toBe(svc.revision);
    expect(first.period).toEqual({ fromRevision: 0, toRevision: svc.revision });
    expect(first.generatedAt).toBe(SNAPSHOT_TIME);
    expect(first.progress.value).toBeCloseTo(0.3667, 4);
    expect(first.progress.strategyVersion).toBe(svc.calculator().strategyVersion);
  });

  it('完成 / 进行中 / 阻塞 / 未知与 ProjectCalculator 同一口径', () => {
    const svc = makeService();
    const done = addNode(svc, svc.rootId, '已完成', { status: 'in_progress' });
    const doing = addNode(svc, svc.rootId, '进行中', {
      status: 'in_progress',
      measuredProgress: 0.4,
    });
    const unknown = addNode(svc, svc.rootId, '未知进度');
    const prerequisite = addNode(svc, svc.rootId, '未完成前置', { measuredProgress: 0 });
    const blocked = addNode(svc, svc.rootId, '被阻塞', { measuredProgress: 0 });
    completeLeaf(svc, done);
    svc.dispatch({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: blocked });

    const snapshot = buildReportSnapshot(svc.state, { generatedAt: SNAPSHOT_TIME });
    const calculator = svc.calculator();

    expect(snapshot.counts.completed).toBe(1);
    expect(snapshot.counts.inProgress).toBe(1);
    expect(snapshot.counts.blocked).toBe(1);
    expect(snapshot.counts.unknown).toBe(1);
    expect(snapshot.completed.map((item) => item.id)).toEqual([done]);
    expect(snapshot.inProgress.map((item) => item.id)).toEqual([doing]);
    expect(snapshot.blocked.map((item) => item.id)).toEqual([blocked]);
    expect(snapshot.unknown.map((item) => item.id)).toEqual([unknown]);
    expect(snapshot.unknown[0]!.progress).toBeNull();
    expect(snapshot.blocked[0]!.progress).toBe(0);
    expect(snapshot.blocked[0]!.blocked).toBe(calculator.blockedBy(blocked).length > 0);
  });

  it('开放风险与未关闭严重缺陷独立统计，取消 / 关闭后移出', () => {
    const svc = makeService();
    const openRisk = addNode(svc, svc.rootId, '开放风险', {
      type: 'risk',
      metadata: { severity: 'high', mitigation: '准备降级方案' },
    });
    const cancelledRisk = addNode(svc, svc.rootId, '已取消风险', { type: 'risk' });
    const closedRisk = addNode(svc, svc.rootId, '已关闭风险', { type: 'risk' });
    svc.dispatch({ type: 'cancel_node', nodeId: cancelledRisk, reason: '不再适用' });
    svc.dispatch({ type: 'set_progress', nodeId: closedRisk, value: 1 });
    submitForReview(svc, closedRisk);
    svc.dispatch({ type: 'complete_node', nodeId: closedRisk, reason: '风险已接受' });

    const severe = addNode(svc, svc.rootId, '严重缺陷', {
      type: 'defect',
      status: 'in_progress',
      metadata: { severity: '严重' },
    });
    addNode(svc, svc.rootId, '一般缺陷', {
      type: 'defect',
      status: 'in_progress',
      metadata: { severity: '一般' },
    });
    const fixed = addNode(svc, svc.rootId, '已修复严重缺陷', {
      type: 'defect',
      status: 'in_progress',
      metadata: { severity: '严重' },
    });
    const cancelledDefect = addNode(svc, svc.rootId, '已取消严重缺陷', {
      type: 'defect',
      status: 'in_progress',
      metadata: { severity: '严重' },
    });
    completeLeaf(svc, fixed);
    svc.dispatch({ type: 'cancel_node', nodeId: cancelledDefect, reason: '重复缺陷' });

    const snapshot = buildReportSnapshot(svc.state, { generatedAt: SNAPSHOT_TIME });

    expect(snapshot.openRisks.map((risk) => risk.id)).toEqual([openRisk]);
    expect(snapshot.openRisks[0]!.severity).toBe('high');
    expect(snapshot.openRisks[0]!.mitigation).toBe('准备降级方案');
    expect(snapshot.counts.openRisks).toBe(1);
    expect(snapshot.severeDefects.map((defect) => defect.id)).toEqual([severe]);
    expect(snapshot.counts.severeDefects).toBe(1);
    expect(snapshot.qualityGate).toEqual({ passed: false, openSevereDefectCount: 1 });
  });

  it('周期对比用 revision 区间，列出新增完成、关闭风险与修复缺陷', () => {
    const svc = makeService();
    const task = addNode(svc, svc.rootId, '待完成任务', { status: 'in_progress' });
    const risk = addNode(svc, svc.rootId, '待关闭风险', { type: 'risk' });
    const defect = addNode(svc, svc.rootId, '待修复严重缺陷', {
      type: 'defect',
      status: 'in_progress',
      metadata: { severity: '严重' },
    });

    const before = buildReportSnapshot(svc.state, {
      generatedAt: SNAPSHOT_TIME,
      fromRevision: 0,
    });
    expect(before.counts.completed).toBe(0);
    expect(before.counts.openRisks).toBe(1);
    expect(before.counts.severeDefects).toBe(1);

    completeLeaf(svc, task);
    svc.dispatch({ type: 'cancel_node', nodeId: risk, reason: '风险已接受' });
    completeLeaf(svc, defect);

    const after = buildReportSnapshot(svc.state, {
      generatedAt: '2026-12-08T00:00:00.000Z',
      fromRevision: before.revision,
    });
    const diff = diffReportSnapshots(before, after);

    expect(diff.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(diff.period).toEqual({ fromRevision: before.revision, toRevision: after.revision });
    expect(diff.completed.added.map((item) => item.id)).toEqual([task]);
    expect(diff.openRisks.removed.map((item) => item.id)).toEqual([risk]);
    expect(diff.severeDefects.removed.map((item) => item.id)).toEqual([defect]);
    expect(diff.counts.delta).toEqual({
      completed: 1,
      inProgress: -1,
      blocked: 0,
      unknown: -1,
      openRisks: -1,
      severeDefects: -1,
    });
    expect(diff.qualityGate).toEqual({ before: false, after: true, changed: true });
    expect(diff.changed).toBe(true);
  });

  it('快照协议、项目、范围与 revision 顺序不合法时 Fail Fast', () => {
    const svc = makeService();
    const before = buildReportSnapshot(svc.state, { generatedAt: SNAPSHOT_TIME });
    addNode(svc, svc.rootId, '让 revision 前进');
    const after = buildReportSnapshot(svc.state, { generatedAt: SNAPSHOT_TIME });

    expect(catchDomainError(() => diffReportSnapshots(after, before)).code).toBe('INVALID_ARGUMENT');

    const legacy = { ...before, schemaVersion: 'report/v0' } as unknown as ReportSnapshot;
    expect(catchDomainError(() => diffReportSnapshots(legacy, after)).code).toBe('INVALID_ARGUMENT');

    const otherProject = { ...before, projectId: 'other-project' } as ReportSnapshot;
    expect(catchDomainError(() => diffReportSnapshots(before, otherProject)).code).toBe(
      'PROJECT_MISMATCH',
    );

    expect(
      catchDomainError(() =>
        buildReportSnapshot(svc.state, { fromRevision: svc.revision + 1 }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });
});

describe('汇报快照成为项目事实 report.recorded', () => {
  it('record_report 走命令层：只追加 report.recorded，payload 形状固定，revision +1', () => {
    const svc = makeService();
    addNode(svc, svc.rootId, '待汇报事项', { status: 'in_progress' });
    const before = svc.revision;
    const events = svc.dispatch({ type: 'record_report', label: '  周一  ', reason: ' 周会 ' });

    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.type).toBe(REPORT_RECORDED_EVENT_TYPE);
    expect(event.projectRevision).toBe(before + 1);
    expect(event.reason).toBe('周会');
    expect(event.payload['reportId']).toMatch(/^report-/);
    expect(event.payload['label']).toBe('周一');
    expect(event.payload['versionId']).toBeNull();
    // 快照字段只能由命令层生成：payload 恰好是这四个键。
    expect(Object.keys(event.payload).sort()).toEqual([
      'label',
      'reportId',
      'snapshot',
      'versionId',
    ]);
    const snapshot = event.payload['snapshot'] as ReportSnapshot;
    expect(snapshot.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(snapshot.revision).toBe(before);
    expect(snapshot.period).toEqual({ fromRevision: 0, toRevision: before });
    expect(snapshot.generatedAt.length).toBeGreaterThan(0);
    expect(svc.revision).toBe(before + 1);

    const checkpoints = projectReportCheckpoints(svc.state);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]!.reportId).toBe(event.payload['reportId']);
    expect(latestReportCheckpoint(svc.state)).toEqual(checkpoints[0]);
  });

  it('快照记录时冻结：项目推进不改变旧快照，下一份快照从上一份 revision 起算', () => {
    const svc = makeService();
    svc.dispatch({ type: 'record_report', label: '周一', reason: '开始' });
    const first = latestReportCheckpoint(svc.state)!;
    const frozen = JSON.parse(JSON.stringify(first.snapshot)) as ReportSnapshot;

    const task = addNode(svc, svc.rootId, '推进一项', { status: 'in_progress' });
    completeLeaf(svc, task);

    // 读回的是历史原文：不按当前项目重算。
    expect(latestReportCheckpoint(svc.state)).toEqual(first);
    expect(latestReportCheckpoint(svc.state)!.snapshot).toEqual(frozen);

    svc.dispatch({ type: 'record_report', label: '周二', reason: '继续' });
    const second = latestReportCheckpoint(svc.state)!;
    expect(second.reportId).not.toBe(first.reportId);
    expect(second.snapshot.period.fromRevision).toBe(frozen.revision);
    expect(second.snapshot.period.toRevision).toBe(second.snapshot.revision);
    expect(second.snapshot.counts.completed).toBeGreaterThan(frozen.counts.completed);
  });

  it('Agent 一律 APPROVAL_REQUIRED，且 revision 与事件流不变', () => {
    const svc = makeService();
    svc.withActor({ id: 'agent-1', type: 'agent' });
    const before = svc.revision;
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'record_report', label: '周报', reason: '自动记录' }),
    );
    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(svc.revision).toBe(before);
    expect(projectReportCheckpoints(svc.state)).toHaveLength(0);
  });

  it('范围隔离：同版本 / 项目级各自取最新，不混用；空项目进度显式 null', () => {
    const svc = makeService();
    const v1 = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const v2 = addNode(svc, svc.rootId, 'V2', { type: 'version' });

    svc.dispatch({ type: 'record_report', label: '项目', reason: '项目级' });
    const projectCheckpoint = latestReportCheckpoint(svc.state)!;
    expect(projectCheckpoint.versionId).toBeNull();
    expect(projectCheckpoint.snapshot.progress.value).toBeNull();

    svc.dispatch({ type: 'record_report', label: 'V1', versionId: v1, reason: '版本' });
    expect(latestReportCheckpoint(svc.state, v1)!.label).toBe('V1');
    expect(latestReportCheckpoint(svc.state, v1)!.snapshot.scope).toEqual({ versionId: v1 });
    // 没有 V2 快照：不回退到项目级或 V1。
    expect(latestReportCheckpoint(svc.state, v2)).toBeNull();
    // 项目级仍是最初那份。
    expect(latestReportCheckpoint(svc.state)!.reportId).toBe(projectCheckpoint.reportId);
  });

  it('record_report 参数与范围校验 Fail Fast', () => {
    const svc = makeService();
    expect(
      catchDomainError(() => svc.dispatch({ type: 'record_report', label: '   ', reason: 'x' }))
        .code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() => svc.dispatch({ type: 'record_report', label: 'x', reason: '   ' }))
        .code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'record_report', label: 'x'.repeat(81), reason: 'x' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'record_report', label: 'x', versionId: 'missing', reason: 'x' }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
    expect(projectReportCheckpoints(svc.state)).toHaveLength(0);
  });
});
