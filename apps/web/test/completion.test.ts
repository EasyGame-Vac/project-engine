import { describe, expect, it } from 'vitest';
import {
  COMPLETION_POLICY_REASON_MAX_LENGTH,
  COMPLETION_REQUIREMENT_CODES,
  COMPLETION_REQUIREMENT_CLOSE_HINTS,
  COMPLETION_POLICY_SCHEMA_VERSION,
  type CompletionPolicyProjection,
  type CompletionPolicyUnmetEntry,
  type CompletionRequirementCode,
  type DomainEvent,
  type ProjectState,
} from '@project-engine/core';
import {
  COMPLETION_REQUIREMENT_TEXT,
  EMPTY_COMPLETION_POLICY_FORM,
  completionCloseCommands,
  completionOutcomeLabel,
  completionOutcomeTone,
  completionPolicyCommand,
  completionPolicyCommandText,
  completionPolicyFormError,
  completionPolicyHistory,
  completionPolicyPreview,
  completionPolicyRecordText,
  completionPolicySourceText,
  completionPolicySummaryText,
  completionRequirementDetail,
  completionRequirementLabel,
  completionRequirementListText,
  completionRequirementSummaryText,
  completionUnmetHeadline,
  toggleCompletionRequirement,
  type CompletionPolicyForm,
} from '../src/pages/completion';

function policyEvent(
  overrides: {
    eventId?: string;
    revision?: number;
    versionId?: string;
    requirements?: CompletionRequirementCode[];
    reason?: string;
  } = {},
): DomainEvent {
  const versionId = overrides.versionId ?? 'ver_1';
  return {
    eventId: overrides.eventId ?? 'evt_1',
    projectId: 'proj_1',
    nodeId: versionId,
    actorId: 'user_1',
    actorType: 'user',
    type: 'completion.policy_recorded',
    projectRevision: overrides.revision ?? 1,
    occurredAt: '2026-12-01T00:00:00.000Z',
    payload: {
      versionId,
      requirements: overrides.requirements ?? ['require_check'],
      reason: overrides.reason ?? '原因',
    },
    correlationId: null,
    reason: null,
  };
}

function unmet(overrides: Partial<CompletionPolicyUnmetEntry> = {}): CompletionPolicyUnmetEntry {
  return {
    itemId: 'item_1',
    itemName: '事项 1',
    criterionId: 'crit_1',
    criterionDescription: '必须通过',
    outcome: 'fail',
    command: 'pnpm test',
    closeHint: 'rdhub check item_1 --criterion crit_1 -- pnpm test',
    source: 'check',
    factId: null,
    independence: null,
    independenceBasis: null,
    ...overrides,
  };
}

function projection(
  overrides: Partial<CompletionPolicyProjection> = {},
): CompletionPolicyProjection {
  return {
    schemaVersion: COMPLETION_POLICY_SCHEMA_VERSION,
    projectId: 'proj_1',
    revision: 5,
    target: { kind: 'version', id: 'ver_1', name: 'V0.1' },
    source: {
      versionId: 'ver_1',
      eventId: 'evt_1',
      projectRevision: 4,
      recordedAt: '2026-12-01T00:00:00.000Z',
      actorId: 'user_1',
      actorType: 'user',
      reason: '先声明',
    },
    requirements: [],
    satisfied: true,
    empty: false,
    unmetTotal: 0,
    ...overrides,
  };
}

describe('完成契约文案', () => {
  it('每个固定要求码都有标签与说明，未知码不猜测语义', () => {
    for (const code of COMPLETION_REQUIREMENT_CODES) {
      expect(COMPLETION_REQUIREMENT_TEXT[code].label.length).toBeGreaterThan(0);
      expect(COMPLETION_REQUIREMENT_TEXT[code].detail.length).toBeGreaterThan(0);
      expect(completionRequirementLabel(code)).toBe(COMPLETION_REQUIREMENT_TEXT[code].label);
      expect(completionRequirementDetail(code)).toBe(COMPLETION_REQUIREMENT_TEXT[code].detail);
    }
    expect(completionRequirementLabel('require_unknown')).toContain('未知要求');
    expect(completionRequirementDetail('require_unknown')).toContain('未知要求码');
    expect(completionRequirementListText([])).toBe('（无）');
    expect(completionRequirementListText(['require_verification', 'require_check'])).toBe(
      '验证 / 必要检查',
    );
  });

  it('现状文案按来源复用既有标签，未知值原样保留', () => {
    expect(completionOutcomeLabel('check', 'fail')).toBe('未通过');
    expect(completionOutcomeLabel('verification', 'self_survived')).toContain('自证');
    expect(completionOutcomeLabel('challenge', 'survived')).toContain('幸存');
    expect(completionOutcomeLabel('review', 'reject')).toContain('驳回');
    expect(completionOutcomeLabel('review', 'self')).toContain('同一操作者');
    expect(completionOutcomeLabel('finding', 'blocked')).toContain('blocked');
    expect(completionOutcomeLabel('check', 'mystery')).toContain('mystery');
    expect(completionOutcomeTone('check', 'pass')).toBe('ok');
    expect(completionOutcomeTone('check', 'fail')).toBe('danger');
    expect(completionOutcomeTone('verification', 'independently_survived')).toBe('ok');
    expect(completionOutcomeTone('challenge', 'unknown')).toBe('warn');
    expect(completionOutcomeTone('review', 'independent')).toBe('ok');
    expect(completionOutcomeTone('finding', 'blocked')).toBe('danger');
  });

  it('未满足标题与要求摘要只读投影，不改判定', () => {
    expect(completionUnmetHeadline(unmet())).toBe('事项 1（item_1） · 必须通过（crit_1） · 未通过');
    expect(
      completionRequirementSummaryText({
        code: 'require_check',
        source: 'check',
        satisfied: false,
        closeHint: COMPLETION_REQUIREMENT_CLOSE_HINTS.require_check,
        checked: 2,
        unmet: [unmet()],
        omitted: 3,
      }),
    ).toBe('必要检查：未满足 1+3 条 · 检查 2 条');
    expect(completionPolicySourceText(projection())).toContain('版本 ver_1 · r4');
    expect(completionPolicySummaryText(projection())).toBe('已满足 · 0 个要求');
    expect(completionPolicySummaryText(projection({ empty: true }))).toContain('未声明');
    expect(completionPolicySummaryText(projection({ satisfied: false, unmetTotal: 2 }))).toBe(
      '未满足 2 条 · 0 个要求',
    );
  });

  it('关闭命令去重并保持投影顺序', () => {
    const shared = unmet({ closeHint: 'rdhub check item_1 --criterion crit_1 -- pnpm test' });
    const policy = projection({
      requirements: [
        {
          code: 'require_check',
          source: 'check',
          satisfied: false,
          closeHint: COMPLETION_REQUIREMENT_CLOSE_HINTS.require_check,
          checked: 2,
          unmet: [shared, unmet({ criterionId: 'crit_2', closeHint: '第二条' }), shared],
          omitted: 0,
        },
        {
          code: 'require_no_open_findings',
          source: 'finding',
          satisfied: false,
          closeHint: COMPLETION_REQUIREMENT_CLOSE_HINTS.require_no_open_findings,
          checked: 1,
          unmet: [unmet({ source: 'finding', closeHint: '第三条' })],
          omitted: 0,
        },
      ],
    });
    expect(completionCloseCommands(policy)).toEqual([
      'rdhub check item_1 --criterion crit_1 -- pnpm test',
      '第二条',
      '第三条',
    ]);
    expect(completionCloseCommands(projection())).toEqual([]);
  });
});

describe('完成契约记录表单', () => {
  const valid: CompletionPolicyForm = {
    requirements: ['require_verification', 'require_check'],
    reason: '  版本完成前必须核对  ',
  };

  it('勾选保持固定顺序', () => {
    let form = EMPTY_COMPLETION_POLICY_FORM;
    form = toggleCompletionRequirement(form, 'require_challenge');
    form = toggleCompletionRequirement(form, 'require_check');
    expect(form.requirements).toEqual(['require_check', 'require_challenge']);
    form = toggleCompletionRequirement(form, 'require_check');
    expect(form.requirements).toEqual(['require_challenge']);
  });

  it('本地校验：空要求、空原因、超长原因都先报错', () => {
    expect(completionPolicyFormError(EMPTY_COMPLETION_POLICY_FORM)).toBe('至少选择一条要求');
    expect(
      completionPolicyFormError({ requirements: ['require_check'], reason: '   ' }),
    ).toBe('原因不能为空');
    expect(
      completionPolicyFormError({
        requirements: ['require_check'],
        reason: 'x'.repeat(COMPLETION_POLICY_REASON_MAX_LENGTH + 1),
      }),
    ).toContain(String(COMPLETION_POLICY_REASON_MAX_LENGTH));
    expect(completionPolicyFormError(valid)).toBeNull();
  });

  it('命令按固定顺序规范化并去掉原因空白；非法输入抛错', () => {
    const command = completionPolicyCommand('ver_1', valid);
    expect(command).toEqual({
      type: 'record_completion_policy',
      versionId: 'ver_1',
      requirements: ['require_check', 'require_verification'],
      reason: '版本完成前必须核对',
    });
    expect(() => completionPolicyCommand('ver_1', EMPTY_COMPLETION_POLICY_FORM)).toThrow(
      '至少选择一条要求',
    );
    expect(() => completionPolicyCommand('   ', valid)).toThrow('缺少版本 id');
    const text = completionPolicyCommandText('ver_1', valid);
    expect(text).toContain('rdhub policy record ver_1');
    expect(text).toContain('--require require_check');
    expect(text).toContain("--reason '版本完成前必须核对'");
  });

  it('预演非法输入不发请求，只返回本地错误', () => {
    const fakeState = { project: { revision: 7 } } as unknown as ProjectState;
    const preview = completionPolicyPreview(fakeState, 'ver_1', EMPTY_COMPLETION_POLICY_FORM);
    expect(preview.ok).toBe(false);
    expect(preview.error).toBe('至少选择一条要求');
    expect(preview.policy).toBeNull();
    expect(preview.revision).toBe(7);
    expect(preview.nextRevision).toBe(7);
  });
});

describe('完成契约历史', () => {
  it('只取该版本，按 revision / eventId 最新在前', () => {
    const events = [
      policyEvent({ eventId: 'evt_a', revision: 2, requirements: ['require_check'] }),
      policyEvent({ eventId: 'evt_c', revision: 3, requirements: ['require_challenge'] }),
      policyEvent({ eventId: 'evt_b', revision: 3, requirements: ['require_verification'] }),
      policyEvent({ eventId: 'evt_other', revision: 9, versionId: 'ver_2' }),
      {
        ...policyEvent({ eventId: 'evt_other_type', revision: 10 }),
        type: 'item.created',
      } as DomainEvent,
    ];
    const history = completionPolicyHistory(events, 'ver_1');
    expect(history.map((record) => record.eventId)).toEqual(['evt_c', 'evt_b', 'evt_a']);
    expect(history[0]!.requirements).toEqual(['require_challenge']);
    expect(completionPolicyRecordText(history[0]!)).toContain('r3');
    expect(completionPolicyRecordText(history[0]!)).toContain('反证');
  });

  it('损坏的策略事件 fail fast，不静默跳过', () => {
    const broken = policyEvent();
    broken.payload = { versionId: 'ver_1', requirements: ['require_unknown'], reason: '原因' };
    expect(() => completionPolicyHistory([broken], 'ver_1')).toThrow();
  });
});
