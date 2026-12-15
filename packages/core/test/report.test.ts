import { describe, expect, it } from 'vitest';
import {
  REPORT_SCHEMA_VERSION,
  buildReportSnapshot,
  diffReportSnapshots,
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
