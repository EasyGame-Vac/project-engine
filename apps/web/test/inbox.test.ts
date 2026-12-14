import { describe, expect, it } from 'vitest';
import { DomainError, type InboxEntry } from '@project-engine/core';
import {
  groupInboxEntries,
  inboxErrorText,
  inboxRoundItemId,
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
