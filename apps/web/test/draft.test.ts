import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  checkVersionDraft,
  compileVersionDraftStructure,
  compileVersionDraftWiring,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseVersionDraft,
  simulatePlan,
  versionDraftPlanId,
  type VersionDraft,
} from '@project-engine/core';
import { ApiError } from '../src/lib/api';
import {
  compileDraftPhase,
  draftApplyBlockedReason,
  draftBatchRequest,
  draftCanApply,
  draftFailureView,
  draftPhaseApplied,
  draftPlanId,
  parseDraftText,
  previewDraftPhases,
  summarizeDraftGaps,
} from '../src/pages/draft';

const FIXED_START = '2026-11-24T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: '草案测试', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function planContext(planId: string, start = 1000) {
  return createSystemContext({
    ids: createSequentialIds(start),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'tester', type: 'user' },
    plan: { id: planId, reason: '草案测试' },
  });
}

/** 1 个目标 + 1 个系统 + 2 个事项（1 条依赖、2 条系统归属、1 条目标挂载）。 */
function sampleDraft(version: string): VersionDraft {
  return parseVersionDraft({
    draftId: 'demo-1',
    version,
    goals: [{ key: 'g', name: '目标', content: '目标内容', items: ['api'] }],
    systems: [{ key: 's', name: '系统' }],
    items: [
      { key: 'api', name: '接口', system: 's', criteria: ['接口可用'] },
      { key: 'ui', name: '页面', system: 's', criteria: ['页面可点'], dependsOn: ['api'] },
    ],
  });
}

describe('草案文本解析', () => {
  it('空文本、非法 JSON、非法草案分别给出可读错误', () => {
    const empty = parseDraftText('   ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error.kind).toBe('empty');
      expect(empty.error.code).toBeNull();
    }

    const badJson = parseDraftText('{ "draftId": ');
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.error.kind).toBe('json');

    const badShape = parseDraftText(JSON.stringify({ draftId: '含 空格', version: 'v1' }));
    expect(badShape.ok).toBe(false);
    if (!badShape.ok) {
      expect(badShape.error.kind).toBe('shape');
      expect(badShape.error.code).toBe('INVALID_ARGUMENT');
    }
  });

  it('合法草案交给 core 规范化', () => {
    const parsed = parseDraftText(JSON.stringify({ draftId: ' demo-1 ', version: ' v1 ' }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.draft.draftId).toBe('demo-1');
      expect(parsed.draft.version).toBe('v1');
      expect(parsed.draft.schemaVersion).toBe('version-draft/v1');
    }
  });
});

describe('草案缺口摘要', () => {
  it('blocking 在前，组内顺序与 core / CLI 完全一致', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'gaps',
      version: 'missing-version',
      goals: [{ key: 'g', name: '目标', content: '内容' }],
      items: [
        { key: 'a', name: 'A', parent: 'b', dependsOn: ['b', 'missing'] },
        { key: 'b', name: 'B', parent: 'a', dependsOn: ['a'] },
        { key: 'c', name: 'C' },
      ],
    });
    // 与 CLI 同源：CLI 直接使用 core 的固定顺序。
    const fromCore = checkVersionDraft(svc.state, draft);
    const summary = summarizeDraftGaps(fromCore);

    expect(summary.groups.map((group) => group.severity)).toEqual(['blocking', 'warning']);
    expect(summary.groups.flatMap((group) => group.gaps)).toEqual(fromCore);
    expect(summary.total).toBe(fromCore.length);
    expect(summary.blocking).toBe(
      fromCore.filter((entry) => entry.severity === 'blocking').length,
    );
    expect(summary.warning).toBe(
      fromCore.filter((entry) => entry.severity === 'warning').length,
    );
    expect(summary.canApply).toBe(false);
    expect(summary.firstBlocking).toBe(fromCore.find((entry) => entry.severity === 'blocking'));
  });
});

describe('两阶段命令数与 planId', () => {
  it('结构 / 接线计数与 core 编译结果一致，planId 固定为 draft:<id>:<phase>', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);

    expect(draftPlanId(draft, 'structure')).toBe('draft:demo-1:structure');
    expect(draftPlanId(draft, 'wiring')).toBe('draft:demo-1:wiring');
    expect(draftPlanId(draft, 'structure')).toBe(versionDraftPlanId(draft, 'structure'));

    const preview = previewDraftPhases(svc.state, draft);
    const structureCommands = compileVersionDraftStructure(svc.state, draft);
    expect(preview.structure.commands).toBe(structureCommands.length);
    expect(preview.structure.applied).toBe(false);
    expect(preview.structure.error).toBeNull();

    const structure = simulatePlan(
      svc.state,
      structureCommands,
      planContext(versionDraftPlanId(draft, 'structure')),
    );
    expect(structure.ok).toBe(true);
    const wiringCommands = compileVersionDraftWiring(structure.state, draft);
    expect(preview.wiring.commands).toBe(wiringCommands.length);
    expect(preview.wiring.error).toBeNull();
    expect(preview.total).toBe(structureCommands.length + wiringCommands.length);

    const applied = draftPhaseApplied(structure.state, draft);
    expect(applied).toEqual({ structure: true, wiring: false });
    const afterStructure = previewDraftPhases(structure.state, draft);
    expect(afterStructure.structure.applied).toBe(true);
    expect(afterStructure.structure.commands).toBe(0);
    expect(afterStructure.wiring.commands).toBe(wiringCommands.length);

    const wiring = simulatePlan(
      structure.state,
      wiringCommands,
      planContext(versionDraftPlanId(draft, 'wiring'), 2000),
    );
    expect(wiring.ok).toBe(true);
    expect(draftPhaseApplied(wiring.state, draft)).toEqual({ structure: true, wiring: true });
    expect(previewDraftPhases(wiring.state, draft).wiring.commands).toBe(0);
  });

  it('接线无法编译时显示错误，不伪造成 0 条命令', () => {
    const svc = makeService();
    const draft = parseVersionDraft({
      draftId: 'bad-wiring',
      version: svc.rootId,
      items: [{ key: 'a', name: 'A', parent: 'missing' }],
    });
    const preview = previewDraftPhases(svc.state, draft);
    expect(preview.structure.commands).toBe(1);
    expect(preview.wiring.commands).toBeNull();
    expect(preview.wiring.error).toContain('NODE_NOT_FOUND');
    expect(preview.total).toBeNull();
  });

  it('compileDraftPhase 与 core 的对应阶段同源', () => {
    const svc = makeService();
    const draft = sampleDraft(svc.rootId);
    expect(compileDraftPhase(svc.state, draft, 'structure')).toEqual(
      compileVersionDraftStructure(svc.state, draft),
    );
    expect(() => compileDraftPhase(svc.state, draft, 'wiring')).toThrow();
  });
});

describe('批量请求与重复点击保护', () => {
  it('请求携带固定 planId、原因与 expectedRevision', () => {
    const draft = parseVersionDraft({ draftId: 'demo', version: 'v1' });
    const request = draftBatchRequest(
      draft,
      'structure',
      [{ type: 'change_status', nodeId: 'node-1', to: 'in_progress' }],
      7,
    );
    expect(request).toMatchObject({
      expectedRevision: 7,
      planId: 'draft:demo:structure',
      reason: '草案 demo 结构落地',
    });
    expect(() => draftBatchRequest(draft, 'wiring', [], 0)).toThrow('没有待提交的命令');
    expect(() =>
      draftBatchRequest(
        draft,
        'wiring',
        [{ type: 'change_status', nodeId: 'node-1', to: 'in_progress' }],
        -1,
      ),
    ).toThrow('expectedRevision');
  });

  it('busy 时按钮必须禁用；blocking / 已落地 / 无命令也拒绝', () => {
    const base = {
      writable: true,
      busy: false,
      blocking: 0,
      structureCommands: 2,
      wiringCommands: 1,
      structureApplied: false,
      wiringApplied: false,
    };
    expect(draftCanApply(base)).toBe(true);

    expect(draftApplyBlockedReason({ ...base, busy: true })).toContain('应用进行中');
    expect(draftCanApply({ ...base, busy: true })).toBe(false);
    expect(draftApplyBlockedReason({ ...base, writable: false })).toContain('只读');
    expect(draftApplyBlockedReason({ ...base, blocking: 2 })).toContain('2 条 blocking');
    expect(draftApplyBlockedReason({ ...base, wiringApplied: true })).toContain('不能重复应用');
    expect(
      draftApplyBlockedReason({
        ...base,
        structureCommands: 0,
        wiringCommands: 0,
        structureApplied: true,
      }),
    ).toContain('没有待落地命令');
  });
});

describe('失败文案', () => {
  it('第二批失败时明确结构阶段已落地，并保留服务端 code / 原因', () => {
    const failure = draftFailureView(
      new ApiError('VERSION_CONFLICT', '修订号冲突：期望 9，实际 10', 409, {
        commandIndex: 1,
        commandType: 'create_node',
      }),
      'wiring',
      ['structure'],
    );
    expect(failure.title).toBe('接线阶段失败');
    expect(failure.code).toBe('VERSION_CONFLICT');
    expect(failure.reason).toContain('修订号冲突');
    expect(failure.commandIndex).toBe(1);
    expect(failure.commandType).toBe('create_node');
    expect(failure.landed).toEqual(['structure']);
    expect(failure.pending).toEqual(['wiring']);
    expect(failure.landedNote).toContain('已落地阶段：结构');
    expect(failure.landedNote).toContain('不会回滚');
  });

  it('第一批失败时明确没有部分落地', () => {
    const failure = draftFailureView(new Error('网络中断'), 'structure', []);
    expect(failure.code).toBe('ERROR');
    expect(failure.reason).toBe('网络中断');
    expect(failure.commandIndex).toBeNull();
    expect(failure.landedNote).toContain('没有部分落地');
  });
});
