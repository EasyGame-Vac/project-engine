import { describe, expect, it } from 'vitest';
import {
  RISK_DISPOSITION_DECISIONS,
  RISK_DISPOSITION_LABELS,
  RISK_REASON_MAX_LENGTH,
  type RiskDispositionRecord,
} from '@project-engine/core';
import {
  riskDecisionLabel,
  riskDisposeCommand,
  riskDispositionExpiryText,
  riskDispositionFormError,
  riskDispositionStatusLabel,
  riskHistoryView,
  sortRiskHistory,
} from '../src/pages/risk';

const TODAY = '2026-12-15';

function record(overrides: Partial<RiskDispositionRecord> = {}): RiskDispositionRecord {
  return {
    dispositionId: 'riskdisposition_1',
    riskId: 'risk_1',
    decision: 'mitigate',
    reason: '提前锁定备选供应商',
    reviewAt: null,
    eventId: 'evt_1',
    projectRevision: 1,
    recordedAt: '2026-12-01T00:00:00.000Z',
    actorId: 'tester',
    actorType: 'user',
    ...overrides,
  };
}

describe('风险处置决策标签', () => {
  it('三种决策与 core 词表一致，缺失决策显式未知', () => {
    expect(RISK_DISPOSITION_DECISIONS.map((value) => riskDecisionLabel(value))).toEqual([
      '接受',
      '缓解',
      '观察',
    ]);
    for (const value of RISK_DISPOSITION_DECISIONS) {
      expect(riskDecisionLabel(value)).toBe(RISK_DISPOSITION_LABELS[value]);
    }
    expect(riskDecisionLabel(null)).toBe('未知决策');
  });

  it('状态标签区分未处置 / 当前 / 已过期', () => {
    expect(riskDispositionStatusLabel('none')).toBe('未处置');
    expect(riskDispositionStatusLabel('current')).toBe('当前');
    expect(riskDispositionStatusLabel('expired')).toBe('已过期');
  });
});

describe('风险处置过期文案', () => {
  it('没有处置或旧事件缺 decision 时显式未处置', () => {
    expect(riskDispositionExpiryText(null, TODAY)).toBe('未处置');
    expect(riskDispositionExpiryText(record({ decision: null }), TODAY)).toBe('未处置');
  });

  it('未设复核点不过期', () => {
    expect(riskDispositionExpiryText(record({ reviewAt: null }), TODAY)).toBe('未设复核点');
    expect(riskDispositionExpiryText(record({ reviewAt: null }), '2099-01-01')).toBe(
      '未设复核点',
    );
  });

  it('复核点早于今天才标已过期，等于或晚于今天是当前', () => {
    expect(riskDispositionExpiryText(record({ reviewAt: '2026-12-14' }), TODAY)).toBe(
      '复核 2026-12-14（已过期）',
    );
    expect(riskDispositionExpiryText(record({ reviewAt: TODAY }), TODAY)).toBe(
      `复核 ${TODAY}`,
    );
    expect(riskDispositionExpiryText(record({ reviewAt: '2026-12-16' }), TODAY)).toBe(
      '复核 2026-12-16',
    );
  });
});

describe('风险处置表单校验', () => {
  it('原因去空白后必填', () => {
    const error = riskDispositionFormError({
      decision: 'accept',
      reason: '   ',
      reviewAt: '',
    });
    expect(error).toContain('INVALID_ARGUMENT');
    expect(error).toContain('必填');
  });

  it('原因边界：1 与 2000 字通过，2001 字拒绝', () => {
    expect(
      riskDispositionFormError({ decision: 'watch', reason: 'a', reviewAt: '' }),
    ).toBeNull();
    expect(
      riskDispositionFormError({
        decision: 'watch',
        reason: 'a'.repeat(RISK_REASON_MAX_LENGTH),
        reviewAt: '',
      }),
    ).toBeNull();
    // 前后空白不计入长度：trim 后仍是 2000 字。
    expect(
      riskDispositionFormError({
        decision: 'watch',
        reason: `  ${'a'.repeat(RISK_REASON_MAX_LENGTH)}  `,
        reviewAt: '',
      }),
    ).toBeNull();
    const tooLong = riskDispositionFormError({
      decision: 'watch',
      reason: 'a'.repeat(RISK_REASON_MAX_LENGTH + 1),
      reviewAt: '',
    });
    expect(tooLong).toContain('不能超过');
    expect(tooLong).toContain(String(RISK_REASON_MAX_LENGTH));
  });

  it('复核点可留空，否则必须是 YYYY-MM-DD 的真实日历日期', () => {
    const base = { decision: 'mitigate' as const, reason: '原因' };
    expect(riskDispositionFormError({ ...base, reviewAt: '' })).toBeNull();
    expect(riskDispositionFormError({ ...base, reviewAt: '   ' })).toBeNull();
    expect(riskDispositionFormError({ ...base, reviewAt: '2026-12-20' })).toBeNull();
    expect(riskDispositionFormError({ ...base, reviewAt: ' 2026-12-20 ' })).toBeNull();
    expect(riskDispositionFormError({ ...base, reviewAt: '2026-02-30' })).toContain(
      '复核日期',
    );
    expect(riskDispositionFormError({ ...base, reviewAt: '2026-2-1' })).toContain(
      '复核日期',
    );
    expect(riskDispositionFormError({ ...base, reviewAt: 'not-a-date' })).toContain(
      '复核日期',
    );
  });
});

describe('风险处置历史', () => {
  it('按 revision 倒序稳定排序，不修改输入', () => {
    const input = [
      record({ eventId: 'evt_3', projectRevision: 3 }),
      record({ eventId: 'evt_9', projectRevision: 9 }),
      record({ eventId: 'evt_5', projectRevision: 5 }),
    ];
    const before = input.map((item) => item.eventId);

    expect(sortRiskHistory(input).map((item) => item.projectRevision)).toEqual([9, 5, 3]);
    expect(input.map((item) => item.eventId)).toEqual(before);
  });

  it('同一 revision 保持 core 投影的输入顺序（事件流倒序）', () => {
    const projectionOrder = [
      record({ eventId: 'evt_later', projectRevision: 7 }),
      record({ eventId: 'evt_earlier', projectRevision: 7 }),
    ];
    expect(sortRiskHistory(projectionOrder).map((item) => item.eventId)).toEqual([
      'evt_later',
      'evt_earlier',
    ]);
  });

  it('没有处置时显式空态，不伪造结论', () => {
    const history = riskHistoryView([], TODAY);
    expect(history.empty).toBe(true);
    expect(history.total).toBe(0);
    expect(history.entries).toEqual([]);
  });

  it('历史条目带标签、原因与当前/过期标记，排序后第一条是最新', () => {
    const history = riskHistoryView(
      [
        record({
          eventId: 'evt_old',
          projectRevision: 2,
          decision: 'watch',
          reason: '先观察',
          reviewAt: '2026-12-01',
        }),
        record({
          eventId: 'evt_new',
          projectRevision: 8,
          decision: 'accept',
          reason: null,
          reviewAt: '2026-12-20',
        }),
      ],
      TODAY,
    );

    expect(history.empty).toBe(false);
    expect(history.total).toBe(2);
    expect(history.entries.map((item) => item.record.eventId)).toEqual([
      'evt_new',
      'evt_old',
    ]);
    expect(history.entries.map((item) => item.latest)).toEqual([true, false]);
    expect(history.entries[0]?.decisionLabel).toBe('接受');
    expect(history.entries[0]?.reason).toBe('（未记录原因）');
    expect(history.entries[0]?.status).toBe('current');
    expect(history.entries[1]?.status).toBe('expired');
    expect(history.entries[1]?.expiryText).toContain('已过期');
  });

  it('旧事件缺 decision 时显示未知且状态为未处置', () => {
    const history = riskHistoryView([record({ decision: null })], TODAY);
    expect(history.entries[0]?.decisionLabel).toBe('未知决策');
    expect(history.entries[0]?.status).toBe('none');
    expect(history.entries[0]?.statusLabel).toBe('未处置');
  });
});

describe('风险处置命令', () => {
  it('生成 record_risk_disposition：原因去空白，复核点留空时不传', () => {
    expect(
      riskDisposeCommand('risk_1', {
        decision: 'mitigate',
        reason: '  锁定备选供应商  ',
        reviewAt: '   ',
      }),
    ).toEqual({
      type: 'record_risk_disposition',
      riskId: 'risk_1',
      decision: 'mitigate',
      reason: '锁定备选供应商',
    });
  });

  it('有复核点时带 trim 后的日期', () => {
    expect(
      riskDisposeCommand('risk_1', {
        decision: 'watch',
        reason: '下月复核',
        reviewAt: ' 2026-12-20 ',
      }),
    ).toEqual({
      type: 'record_risk_disposition',
      riskId: 'risk_1',
      decision: 'watch',
      reason: '下月复核',
      reviewAt: '2026-12-20',
    });
  });

  it('三种决策都落在 core 协议允许的枚举里', () => {
    for (const decision of RISK_DISPOSITION_DECISIONS) {
      const command = riskDisposeCommand('risk_1', {
        decision,
        reason: '原因',
        reviewAt: '',
      });
      expect(command.type).toBe('record_risk_disposition');
      if (command.type === 'record_risk_disposition') {
        expect(command.decision).toBe(decision);
        expect(RISK_DISPOSITION_DECISIONS).toContain(command.decision);
      }
    }
  });

  it('原因上限来自 core，不是页面自造', () => {
    expect(RISK_REASON_MAX_LENGTH).toBe(2000);
  });
});
