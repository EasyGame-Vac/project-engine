import { describe, expect, it } from 'vitest';
import {
  LIFECYCLE_STATUSES,
  RETRO_SCHEMA_VERSION,
  type LifecycleStatus,
  type RetroDebt,
  type RetroRisk,
  type VersionRetro,
} from '@project-engine/core';
import {
  RETRO_DEBT_ENTRY_LIMIT,
  RETRO_RISK_GROUP_ORDER,
  RETRO_TEXT_LIMIT,
  groupRetroDebts,
  groupRetroRisks,
  retroDebtEntryView,
  retroEmptyState,
  retroItemsText,
  retroRiskText,
  summarizeRetro,
  truncateRetroText,
} from '../src/pages/retro';

function statusCounts(): Record<LifecycleStatus, number> {
  return Object.fromEntries(
    LIFECYCLE_STATUSES.map((status) => [status, 0]),
  ) as Record<LifecycleStatus, number>;
}

function retro(overrides: Partial<VersionRetro> = {}): VersionRetro {
  return {
    schemaVersion: RETRO_SCHEMA_VERSION,
    generatedAt: '2026-12-01T00:00:00.000Z',
    projectId: 'proj_1',
    revision: 7,
    target: {
      id: 'ver_1',
      name: 'v1',
      status: 'in_progress',
      description: '',
      expectation: '预期',
      expectationRevisions: 2,
      progress: {
        value: null,
        accepted: false,
        strategyVersion: 'weighted/v1',
        unknownChildren: [],
        source: 'weighted',
      },
    },
    delivery: {
      state: 'missing',
      decision: null,
      reason: null,
      deliveryId: null,
      reviewedRevision: null,
      projectRevision: null,
      recordedAt: null,
      eventId: null,
      blocking: null,
      warning: null,
    },
    goals: [],
    items: {
      total: 0,
      byStatus: statusCounts(),
      reopenedCount: 0,
      reopenTotal: 0,
      unknownProgressCount: 0,
      reopened: [],
      unknownProgress: [],
    },
    risks: [],
    riskSummary: { accepted: 0, expired: 0 },
    checks: {
      total: 0,
      byOutcome: { pass: 0, fail: 0, stale: 0, none: 0 },
      entries: [],
    },
    debts: [],
    ...overrides,
  };
}

function risk(overrides: Partial<RetroRisk> = {}): RetroRisk {
  return {
    id: 'risk_1',
    name: '风险',
    goal: '',
    status: 'in_progress',
    severity: 'high',
    owner: null,
    open: true,
    mitigation: null,
    relatedItemIds: [],
    relatedGoalIds: [],
    evidenceCount: 0,
    parentId: null,
    ignoredMetadataKeys: [],
    disposition: {
      decision: null,
      reason: null,
      reviewAt: null,
      status: 'none',
    },
    ...overrides,
  };
}

function debt(overrides: Partial<RetroDebt> = {}): RetroDebt {
  return {
    code: 'expectation_missing',
    severity: 'blocking',
    message: '版本未定义预期',
    entityId: 'ver_1',
    closeHint: 'rdhub expect v1 <预期> --reason <原因>',
    ...overrides,
  };
}

describe('版本复盘摘要', () => {
  it('空态显式：没有目标 / 事项 / 风险 / 检查时给出可辨空态', () => {
    const empty = retroEmptyState(retro());
    expect(empty.empty).toBe(true);
    expect(empty.title).toBe('空版本');
    expect(empty.detail).toBe('没有目标、事项、风险、验收检查或债务。');

    const withDebt = retroEmptyState(retro({ debts: [debt()] }));
    expect(withDebt.empty).toBe(true);
    expect(withDebt.detail).toContain('1 条债务');

    const summary = summarizeRetro(retro());
    expect(summary.firstDebt).toBeNull();
    expect(summary.groups.map((group) => group.severity)).toEqual(['blocking', 'warning']);
    expect(summary.groups.every((group) => group.total === 0)).toBe(true);
    expect(summary.riskText).toBe('风险处置：已接受 0 条 · 已过期 0 条');
    expect(summary.riskGroups.map((group) => group.status)).toEqual([
      'expired',
      'current',
      'none',
    ]);
    expect(summary.riskGroups.every((group) => group.total === 0)).toBe(true);
    expect(summary.expectation).toBe('预期');
    expect(summary.expectationRevisions).toBe(2);
  });

  it('空计数文案不伪造百分比', () => {
    expect(retroItemsText(retro().items)).toBe(
      '共 0 个事项；重开 0 个（0 次）；未知进度 0 个',
    );
    const items = retro().items;
    items.total = 2;
    items.byStatus.in_progress = 1;
    items.byStatus.completed = 1;
    items.unknownProgressCount = 1;
    expect(retroItemsText(items)).toContain('共 2 个事项：进行中 1 · 已完成 1');
    expect(retroItemsText(items)).toContain('未知进度 1 个');
    expect(retroItemsText(items)).not.toContain('%');
  });

  it('固定按阻塞、提醒分组，保留原顺序与空组', () => {
    const blockingA = debt({ entityId: 'a', message: '阻塞 A' });
    const blockingB = debt({ entityId: 'b', message: '阻塞 B' });
    const warning = debt({ severity: 'warning', entityId: 'c', message: '提醒 C' });
    const riskDebt = debt({
      code: 'risk_disposition_expired',
      entityId: 'risk_1',
      message: '风险处置过期',
    });

    const groups = groupRetroDebts([blockingA, warning, blockingB, riskDebt]);
    expect(groups.map((group) => group.severity)).toEqual(['blocking', 'warning']);
    expect(groups.map((group) => group.entries.map((view) => view.debt.entityId))).toEqual([
      ['a', 'b', 'risk_1'],
      ['c'],
    ]);
    expect(groups.map((group) => group.label)).toEqual(['阻塞', '提醒']);
    expect(groups[1]?.total).toBe(1);
    // 分组不重排：风险债务留在输入顺序的位置，只补一个可读标签。
    expect(groups[0]?.entries[2]?.codeLabel).toBe('风险处置已过期');
    expect(groups[0]?.entries[0]?.codeLabel).toBe('expectation_missing');
  });

  it('风险按处置状态固定分组：已过期 → 当前有效 → 未处置，摘要只转述核心计数', () => {
    const expired = risk({
      id: 'r_expired',
      name: '过期风险',
      disposition: {
        decision: 'watch',
        reason: '到期复核',
        reviewAt: '2026-12-01',
        status: 'expired',
      },
    });
    // 已关闭的接受风险仍保留在风险分节里。
    const accepted = risk({
      id: 'r_accepted',
      name: '已接受风险',
      open: false,
      status: 'completed',
      disposition: {
        decision: 'accept',
        reason: '影响可控',
        reviewAt: '2026-12-20',
        status: 'current',
      },
    });
    const none = risk({ id: 'r_none', name: '未处置风险' });

    const groups = groupRetroRisks([none, accepted, expired]);
    expect(groups.map((group) => group.status)).toEqual(RETRO_RISK_GROUP_ORDER);
    expect(groups.map((group) => group.entries.map((entry) => entry.risk.id))).toEqual([
      ['r_expired'],
      ['r_accepted'],
      ['r_none'],
    ]);

    const expiredView = groups[0]!.entries[0]!;
    expect(expiredView.decisionLabel).toBe('观察');
    expect(expiredView.statusLabel).toBe('已过期');
    expect(expiredView.reviewText).toBe('复核 2026-12-01（已过期）');
    expect(groups[1]!.entries[0]!.risk.open).toBe(false);
    expect(groups[1]!.entries[0]!.reviewText).toBe('复核 2026-12-20');
    expect(groups[2]!.entries[0]!.reason).toBe('（未记录原因）');
    expect(groups[2]!.entries[0]!.reviewText).toBe('未设复核点');

    expect(retroRiskText({ accepted: 1, expired: 1 })).toBe(
      '风险处置：已接受 1 条 · 已过期 1 条',
    );
  });

  it('长列表截断显示，但完整值保留在视图里', () => {
    const longMessage = '很长的说明：'.repeat(20);
    const longHint = '很长的关闭提示：'.repeat(20);
    const debts = Array.from({ length: RETRO_DEBT_ENTRY_LIMIT + 2 }, (_, index) =>
      debt({
        severity: 'warning',
        entityId: `warn_${index}`,
        message: `${longMessage}${index}`,
        closeHint: `${longHint}${index}`,
      }),
    );

    const groups = groupRetroDebts(debts);
    const warning = groups.find((group) => group.severity === 'warning')!;
    expect(warning.entries).toHaveLength(RETRO_DEBT_ENTRY_LIMIT);
    expect(warning.total).toBe(debts.length);
    expect(warning.hidden).toBe(2);

    const source = debts[0]!;
    const view = retroDebtEntryView(source);
    expect(view.message.length).toBeLessThanOrEqual(RETRO_TEXT_LIMIT + 1);
    expect(view.message.endsWith('…')).toBe(true);
    expect(view.messageFull).toBe(source.message);
    expect(view.closeHint.endsWith('…')).toBe(true);
    expect(view.closeHintFull).toBe(source.closeHint);

    expect(truncateRetroText('短文本')).toBe('短文本');
    expect(truncateRetroText('abcdef', 3)).toBe('abc…');
    expect(truncateRetroText('abcdef', 0)).toBe('');
  });
});
