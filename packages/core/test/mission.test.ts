import { describe, expect, it } from 'vitest';
import {
  DomainError,
  MISSION_SCHEMA_VERSION,
  MISSION_SECTIONS,
  buildMissionBoard,
  buildVersionBrief,
  type MissionBoard,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function mission(
  state: Parameters<typeof buildMissionBoard>[0],
  target: string,
): MissionBoard {
  return buildMissionBoard(state, target, { generatedAt: GENERATED_AT });
}

function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

describe('版本任务台 mission/v1', () => {
  it('固定分节顺序稳定，revision 是信封字段而不是分节', () => {
    expect(MISSION_SCHEMA_VERSION).toBe('mission/v1');
    expect(MISSION_SECTIONS).toEqual([
      'delivery',
      'expectation',
      'goals',
      'progress',
      'work',
      'risks',
      'next',
    ]);
    expect(MISSION_SECTIONS).not.toContain('revision');
  });

  it('版本按 id / 唯一名称解析；不存在、已删除与重名都 fail fast', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    expect(mission(svc.state, version).contract.target.id).toBe(version);
    expect(mission(svc.state, 'V0.1').contract.target.id).toBe(version);

    const missing = catchDomainError(() => mission(svc.state, '不存在的版本'));
    expect(missing).toBeInstanceOf(DomainError);
    expect(missing.code).toBe('NODE_NOT_FOUND');

    addVersion(svc, '重名版本');
    const second = addVersion(svc, '重名版本');
    const duplicate = catchDomainError(() => mission(svc.state, '重名版本'));
    expect(duplicate.code).toBe('DUPLICATE');
    const candidates = duplicate.details['candidates'] as Array<{
      id: string;
      name: string;
    }>;
    expect(candidates).toHaveLength(2);
    expect(candidates.map((candidate) => candidate.id)).toContain(second);
    // 用 id 仍然可以唯一定位，不受重名影响。
    expect(mission(svc.state, second).contract.target.name).toBe('重名版本');

    const deleted = addVersion(svc, '待删除版本');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    const deletedError = catchDomainError(() => mission(svc.state, deleted));
    expect(deletedError.code).toBe('NODE_NOT_FOUND');
    expect(deletedError.details['deleted']).toBe(true);
  });

  it('合同分节全部复用版本开工包，不重算规则', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第一版预期',
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '第二版预期',
      reason: '原型反馈',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '目标内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });

    const board = mission(svc.state, version);
    const brief = buildVersionBrief(svc.state, version, { generatedAt: GENERATED_AT });

    expect(board.contract).toEqual(brief);
    expect(board.schemaVersion).toBe(MISSION_SCHEMA_VERSION);
    expect(board.projectId).toBe(svc.state.project.id);
    expect(board.revision).toBe(svc.state.project.revision);
    // 固定分节都在合同里：交付 / 预期 / 目标 / 进度验收 / 工作 / 风险 / 下一步。
    expect(board.contract.target.description).toBeDefined();
    expect(board.contract.expectation?.current).toBe('第二版预期');
    expect(board.contract.expectation?.history.map((entry) => entry.text)).toEqual([
      '第一版预期',
    ]);
    expect(board.contract.goals).toHaveLength(1);
    expect(board.contract.progress.strategyVersion).toBeDefined();
    expect(Array.isArray(board.contract.readyItems)).toBe(true);
    expect(Array.isArray(board.contract.blockedItems)).toBe(true);
    expect(Array.isArray(board.contract.risks)).toBe(true);
    expect(Array.isArray(board.contract.nextAdvances)).toBe(true);
    expect(board.revision).toBe(brief.revision);
  });

  it('同一 revision 连续两次输出完全一致，只读且不产生事件 / 不改 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });

    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;
    const first = mission(svc.state, version);
    const second = mission(svc.state, version);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
  });

  it('空版本：未知进度保持 null，空分节用显式占位', () => {
    const svc = makeService();
    const version = addVersion(svc, '空版本');
    const board = mission(svc.state, version);
    const contract = board.contract;

    expect(contract.progress.value).toBeNull();
    expect(contract.progress.value).not.toBe(0);
    expect(contract.goals).toEqual([]);
    expect(contract.estimatedProgress).toBeNull();
    expect(contract.progressComplete).toBe(false);
    expect(contract.expectation).toBeNull();
    expect(contract.readyItems).toEqual([]);
    expect(contract.blockedItems).toEqual([]);
    expect(contract.risks).toEqual([]);
    expect(contract.context).toEqual({
      versionId: version,
      goals: [],
      expectation: null,
      recentRecords: [],
      confirmedQa: [],
    });
    // 焦点取开工包固定排序后的第一条缺口：版本预期未定义。
    expect(board.focus.section).toBe('expectation');
    expect(board.focus.entityId).toBe(version);
    expect(board.focus.reason).toContain('未定义预期');
    expect(board.mounts).toEqual([]);
  });

  it('无版本目标时 goals 为空、焦点指向目标缺口，而不是造一个目标', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', {
      status: 'in_progress',
      measuredProgress: 0.5,
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    const board = mission(svc.state, version);
    expect(board.contract.goals).toEqual([]);
    expect(board.contract.estimatedProgress).toBeNull();
    expect(board.contract.notes.some((note) => note.includes('没有版本目标'))).toBe(true);
    expect(board.contract.readyItems.map((entry) => entry.id)).toContain(item);
    expect(board.focus.section).toBe('goals');
    expect(board.focus.entityId).toBe(version);
  });

  it('可开工 / 被阻塞 / 风险 / 下一步与合同同口径，焦点指向第一处阻塞', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });
    const ready = addNode(svc, version, '可开工', { status: 'in_progress' });
    const prerequisite = addNode(svc, version, '未完成前置', {
      status: 'in_progress',
      measuredProgress: 0,
    });
    const blocked = addNode(svc, version, '被阻塞', { status: 'in_progress' });
    svc.dispatch({
      type: 'add_dependency',
      prerequisiteId: prerequisite,
      dependentId: blocked,
    });
    const risk = addNode(svc, version, '高风险', {
      type: 'risk',
      metadata: { severity: 'high', relatedItemIds: [blocked] },
    });
    svc.dispatch({
      type: 'create_goal',
      name: '版本目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [ready, blocked],
    });

    const board = mission(svc.state, version);
    const contract = board.contract;
    expect(contract.readyItems.map((entry) => entry.id)).toContain(ready);
    expect(contract.blockedItems.map((entry) => entry.id)).toEqual([blocked]);
    expect(contract.blockedItems[0]?.blockedBy[0]?.rootCauseId).toBe(prerequisite);
    expect(contract.risks.map((entry) => entry.id)).toEqual([risk]);
    expect(contract.nextAdvances.length).toBeGreaterThan(0);

    const blockedGap = contract.gaps.find((gap) => gap.code === 'blocked');
    expect(blockedGap?.entityId).toBe(blocked);
    expect(board.focus).toEqual({
      section: 'work',
      entityId: blocked,
      reason: blockedGap?.message,
    });
  });

  it('generatedAt 由调用方注入；CLI 口径下就是 state.project.updatedAt', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');

    const injected = buildMissionBoard(svc.state, version, {
      generatedAt: svc.state.project.updatedAt,
    });
    expect(injected.generatedAt).toBe(svc.state.project.updatedAt);
    expect(injected.contract.generatedAt).toBe(svc.state.project.updatedAt);

    const custom = mission(svc.state, version);
    expect(custom.generatedAt).toBe(GENERATED_AT);
  });

  it('调用方注入的版本 Q&A 与 sinceRevision 通过合同原样透传', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '内容',
      scope: 'version',
      versionId: version,
      itemIds: [item],
    });
    const sinceRevision = svc.state.project.revision;

    const board = buildMissionBoard(svc.state, version, {
      generatedAt: GENERATED_AT,
      sinceRevision,
      versionQa: [
        {
          id: 'qa-1',
          versionId: version,
          question: 'Q',
          answer: 'A',
          confirmed: true,
        },
      ],
    });
    expect(board.contract.context.confirmedQa.map((entry) => entry.id)).toEqual(['qa-1']);
    expect(board.contract.changes?.sinceRevision).toBe(sinceRevision);
    expect(board.contract.changes?.currentRevision).toBe(svc.state.project.revision);
  });
});
