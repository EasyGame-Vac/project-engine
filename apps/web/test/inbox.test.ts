import { describe, expect, it } from 'vitest';
import { DomainError, type InboxEntry, type ProposalRecord } from '@project-engine/core';
import { ApiError } from '../src/lib/api';
import {
  groupInboxEntries,
  inboxErrorText,
  inboxProposalId,
  inboxRoundItemId,
  proposalActionCommand,
  proposalActionError,
  proposalDetailView,
  resolvedProposalIntent,
  verdictFormError,
} from '../src/pages/Inbox';
import { riskCloseError } from '../src/pages/shared';

function entry(overrides: Partial<InboxEntry> = {}): InboxEntry {
  return {
    entityId: 'item_1',
    type: 'finding',
    severity: 'warning',
    versionId: 'ver_1',
    versionName: 'v1',
    sourceId: 'expectation_missing',
    message: '缺少版本预期',
    closeHint: 'rdhub mission v1',
    since: null,
    ageDays: null,
    ...overrides,
  };
}

describe('判断台分组', () => {
  it('固定按阻塞、提醒、提示分组，空组保留', () => {
    const groups = groupInboxEntries([
      entry({ entityId: 'a', severity: 'info' }),
      entry({ entityId: 'b', severity: 'blocking' }),
      entry({ entityId: 'c', severity: 'warning' }),
      entry({ entityId: 'd', severity: 'blocking' }),
    ]);

    expect(groups.map((group) => group.severity)).toEqual(['blocking', 'warning', 'info']);
    expect(groups.map((group) => group.entries.map((item) => item.entityId))).toEqual([
      ['b', 'd'],
      ['c'],
      ['a'],
    ]);
  });

  it('只从回合条目解析工作回合的事项 id，畸形 planId 不猜', () => {
    expect(inboxRoundItemId(entry({ type: 'round', sourceId: 'work:item_9:4' }))).toBe('item_9');
    expect(inboxRoundItemId(entry({ type: 'round', sourceId: 'work:item_9:abc' }))).toBeNull();
    expect(inboxRoundItemId(entry({ type: 'finding', sourceId: 'work:item_9:4' }))).toBeNull();
  });
});

describe('判断台裁决对话框校验', () => {
  it('原因必填', () => {
    expect(verdictFormError({ verdict: 'rework', reason: '  ', goal: '' }, true)).toBe(
      'INVALID_ARGUMENT：必须说明裁决原因',
    );
    expect(verdictFormError({ verdict: 'accept', reason: '完成', goal: '' }, true)).toBeNull();
  });

  it('改向必须填写新目标', () => {
    const noGoal = verdictFormError({ verdict: 'redirect', reason: '方向不对', goal: ' ' }, true);
    expect(noGoal).toBe('INVALID_ARGUMENT：改向必须给出新目标（goal）');
    expect(
      verdictFormError({ verdict: 'redirect', reason: '方向不对', goal: '新目标' }, true),
    ).toBeNull();
  });

  it('接受只在 readyToComplete 时可用，并列出阻断原因', () => {
    const text = verdictFormError({ verdict: 'accept', reason: '完成', goal: '' }, false, [
      '验收未通过：必要验收条件未满足',
      '必要条件缺少证据：crit_1',
    ]);
    expect(text).toContain('ACCEPTANCE_NOT_MET');
    expect(text).toContain('验收未通过：必要验收条件未满足');
    expect(text).toContain('必要条件缺少证据：crit_1');

    expect(verdictFormError({ verdict: 'accept', reason: '完成', goal: '' }, false)).toContain(
      '存在未知阻断',
    );
  });
});

describe('判断台错误文案', () => {
  it('DomainError 显示 code 与阻断原因', () => {
    const error = new DomainError('ACCEPTANCE_NOT_MET', '不能接受完成：验收未通过', {
      blockingReasons: ['必要条件缺少证据：crit_1'],
    });

    const text = inboxErrorText(error);
    expect(text).toContain('ACCEPTANCE_NOT_MET');
    expect(text).toContain('不能接受完成：验收未通过');
    expect(text).toContain('阻断原因：必要条件缺少证据：crit_1');
  });

  it('message 里已有的阻断原因不重复拼接', () => {
    const error = new DomainError('ACCEPTANCE_NOT_MET', '不能接受完成：验收未通过', {
      blockingReasons: ['验收未通过'],
    });

    expect(inboxErrorText(error)).toBe('ACCEPTANCE_NOT_MET：不能接受完成：验收未通过');
  });

  it('批量命令失败保留已执行步数', () => {
    const error = Object.assign(new Error('关闭失败'), { applied: 1 });
    expect(inboxErrorText(error)).toBe('关闭失败（已执行 1 步）');
  });

  it('普通错误原样展示，不伪造 code', () => {
    expect(inboxErrorText(new Error('网络错误'))).toBe('网络错误');
    expect(inboxErrorText('字符串错误')).toBe('字符串错误');
  });

  it('风险关闭结论校验与风险页同口径', () => {
    expect(riskCloseError(0, '  ')).toContain('必须填写关闭结论');
    expect(riskCloseError(0, '影响可控')).toBeNull();
    expect(riskCloseError(1, '')).toBeNull();
  });
});


function proposalRecord(overrides: Partial<ProposalRecord> = {}): ProposalRecord {
  return {
    proposalId: 'proposal-1',
    planId: 'plan-1',
    baselineRevision: 3,
    reason: '推进事项',
    intent: null,
    commands: [{ type: 'change_status', nodeId: 'item_1', to: 'in_progress' }],
    check: { blocking: 0, warning: 0, findings: [] },
    diff: { added: 1, updated: 0, removed: 0 },
    projectId: 'project-1',
    eventId: 'event-1',
    projectRevision: 4,
    proposedAt: '2026-11-30T00:00:00.000Z',
    actorId: 'tester',
    actorType: 'user',
    status: 'proposed',
    resolution: null,
    appliedRevision: null,
    ...overrides,
  };
}

describe('判断台提案面板纯函数', () => {
  it('提案条目只暴露 proposalId 入口，其它条目返回 null', () => {
    expect(inboxProposalId(entry({ type: 'proposal', entityId: 'proposal-1' }))).toBe('proposal-1');
    expect(inboxProposalId(entry({ type: 'finding', entityId: 'item_1' }))).toBeNull();
  });

  it('详情视图复用理由、基线、diff 与检查发现；基线过期时给出重新提案提示', () => {
    const fresh = proposalDetailView(proposalRecord(), 4);
    expect(fresh.baselineExpired).toBe(false);
    expect(fresh.reProposeHint).toBeNull();
    expect(fresh.baselineText).toContain('基线 revision 3');
    expect(fresh.baselineText).toContain('当前 revision 4');
    expect(fresh.diffSummary).toBe('+1 ~0 -0');
    expect(fresh.checkSummary).toBe('blocking 0 / warning 0');

    const withFinding = proposalDetailView(
      proposalRecord({
        reason: '补充计划',
        check: {
          blocking: 0,
          warning: 1,
          findings: [
            {
              code: 'plan_reason_missing',
              severity: 'warning',
              message: '计划缺少原因',
              commandIndex: 0,
              entityId: 'item_1',
            },
          ],
        },
      }),
      4,
    );
    expect(withFinding.findings).toHaveLength(1);
    expect(withFinding.findings[0]?.code).toBe('plan_reason_missing');

    const expired = proposalDetailView(proposalRecord(), 8);
    expect(expired.baselineExpired).toBe(true);
    expect(expired.reProposeHint).toContain('基线已过期');
    expect(expired.reProposeHint).toContain('重新提案');
    expect(expired.baselineText).toContain('当前 revision 8');

    // 已批准 / 已驳回的提案不再算待批过期。
    expect(
      proposalDetailView(proposalRecord({ status: 'approved' }), 8).baselineExpired,
    ).toBe(false);
  });

  it('意图字段：缺失显示未提供，有值时去空白；长文本截断但完整值保留', () => {
    const missing = proposalDetailView(proposalRecord({ intent: null }), 4);
    expect(missing.intentText).toBe('未提供');
    expect(missing.intentFull).toBeNull();

    const provided = proposalDetailView(proposalRecord({ intent: '  补齐登录与权限  ' }), 4);
    expect(provided.intentText).toBe('补齐登录与权限');
    expect(provided.intentFull).toBe('补齐登录与权限');

    const long = '补充登录、权限与审计日志。'.repeat(12);
    const truncated = proposalDetailView(proposalRecord({ intent: long }), 4);
    expect(truncated.intentFull).toBe(long);
    expect(truncated.intentText.endsWith('…')).toBe(true);
    expect(truncated.intentText.length).toBeLessThan(long.length);
  });

  it('最近处理只给提案裁决关联意图，其它事实不渲染', () => {
    const intents = new Map<string, string | null>([
      ['proposal-1', '补齐登录'],
      ['proposal-2', null],
    ]);
    expect(
      resolvedProposalIntent({ kind: 'verdict', verdict: null, entityId: 'proposal-1' }, intents),
    ).toBe('补齐登录');
    expect(
      resolvedProposalIntent({ kind: 'verdict', verdict: null, entityId: 'proposal-2' }, intents),
    ).toBeNull();
    expect(
      resolvedProposalIntent({ kind: 'verdict', verdict: 'accept', entityId: 'item_1' }, intents),
    ).toBeUndefined();
    expect(
      resolvedProposalIntent({ kind: 'handoff', verdict: null, entityId: 'item_1' }, intents),
    ).toBeUndefined();
  });

  it('批准原因可选、驳回原因必填且长度受限', () => {
    expect(proposalActionError('approve', '  ')).toBeNull();
    expect(proposalActionError('approve', '同意')).toBeNull();
    expect(proposalActionError('reject', '  ')).toBe(
      'INVALID_ARGUMENT：驳回提案必须说明原因',
    );
    expect(proposalActionError('reject', '风险过高')).toBeNull();
    expect(proposalActionError('approve', 'a'.repeat(501))).toContain('不能超过 500 字');
  });

  it('生成 resolve_proposal 命令：去空白，批准空原因不带 reason 字段', () => {
    expect(proposalActionCommand('proposal-1', 'approve', '  ')).toEqual({
      type: 'resolve_proposal',
      proposalId: 'proposal-1',
      decision: 'approve',
    });
    expect(proposalActionCommand('proposal-1', 'reject', '  方案风险过高  ')).toEqual({
      type: 'resolve_proposal',
      proposalId: 'proposal-1',
      decision: 'reject',
      reason: '方案风险过高',
    });
  });

  it('服务端提案失败展示 code 与服务端原因（基线过期重新提案）', () => {
    const error = new ApiError(
      'VERSION_CONFLICT',
      '提案基线 revision 3 已过期：当前 revision 8，请重新提案',
      409,
      { proposalId: 'proposal-1' },
    );
    const text = inboxErrorText(error);
    expect(text).toContain('VERSION_CONFLICT');
    expect(text).toContain('已过期');
    expect(text).toContain('重新提案');

    const transition = new ApiError('INVALID_TRANSITION', '提案已批准，不能重复批准：proposal-1', 400);
    expect(inboxErrorText(transition)).toBe(
      'INVALID_TRANSITION：提案已批准，不能重复批准：proposal-1',
    );
  });
});
