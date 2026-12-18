import { describe, expect, it } from 'vitest';
import {
  PROMISE_PROOF_GAP_CLOSE_HINTS,
  PROMISE_PROOF_GAP_CODES,
  PROMISE_PROOF_SCHEMA_VERSION,
  type PromiseProof,
  type PromiseProofClause,
  type PromiseProofCounts,
  type PromiseProofGap,
  type PromiseProofHint,
  type PromiseProofItemSummary,
  type PromiseProofUnknown,
} from '@project-engine/core';
import {
  PROOF_TEXT_LIMIT,
  proofEmptyStates,
  promiseProofView,
  truncateProofText,
} from '../src/pages/proof';

const ZERO_BY_CODE = Object.fromEntries(
  PROMISE_PROOF_GAP_CODES.map((code) => [code, 0]),
) as PromiseProofCounts['byCode'];

function counts(overrides: Partial<PromiseProofCounts> = {}): PromiseProofCounts {
  return {
    clauses: 1,
    explainedClauses: 0,
    supportedClauses: 1,
    unprovenClauses: 0,
    goals: 1,
    cancelledGoals: 0,
    missingGoals: 0,
    items: 1,
    completedItems: 1,
    unfinishedItems: 0,
    cancelledItems: 0,
    inactiveItems: 0,
    gaps: 0,
    blocking: 0,
    warning: 0,
    byCode: { ...ZERO_BY_CODE },
    ...overrides,
  };
}

function items(overrides: Partial<PromiseProofItemSummary> = {}): PromiseProofItemSummary {
  return {
    total: 0,
    completed: 0,
    unfinished: 0,
    cancelled: 0,
    inactive: 0,
    progress: null,
    entries: [],
    limit: 20,
    truncated: false,
    originalCount: 0,
    keptCount: 0,
    ...overrides,
  };
}

function gap(overrides: Partial<PromiseProofGap> = {}): PromiseProofGap {
  return {
    code: 'item_unfinished',
    severity: 'blocking',
    count: 1,
    message: '事项未完成',
    refs: ['item_1'],
    refLimit: 10,
    truncated: false,
    originalCount: 1,
    keptCount: 1,
    ...overrides,
  };
}

function hint(overrides: Partial<PromiseProofHint> = {}): PromiseProofHint {
  return {
    code: 'item_unfinished',
    severity: 'blocking',
    heuristic: true,
    count: 1,
    message: '事项未完成',
    closeHint: PROMISE_PROOF_GAP_CLOSE_HINTS.item_unfinished,
    refs: ['item_1'],
    refLimit: 10,
    truncated: false,
    originalCount: 1,
    keptCount: 1,
    ...overrides,
  };
}

function unknown(overrides: Partial<PromiseProofUnknown> = {}): PromiseProofUnknown {
  return {
    code: 'item_progress_unknown',
    count: 1,
    message: '事项进度未知（仍是未知，不按 0 或 100 计）',
    refs: ['item_1'],
    ...overrides,
  };
}

function clause(overrides: Partial<PromiseProofClause> = {}): PromiseProofClause {
  return {
    key: 'clause_1',
    text: '交付一句话',
    source: 'alignment',
    goals: [],
    items: items(),
    gaps: [],
    supported: true,
    status: 'supported',
    ...overrides,
  };
}

function proof(overrides: Partial<PromiseProof> = {}): PromiseProof {
  return {
    schemaVersion: PROMISE_PROOF_SCHEMA_VERSION,
    generatedAt: '2026-12-18T00:00:00.000Z',
    projectId: 'proj_1',
    revision: 7,
    version: {
      id: 'ver_1',
      name: 'v1',
      status: 'in_progress',
      delivery: '交付一句话',
      expectation: null,
      alignment: 'current',
      staleReasons: [],
    },
    clauses: [clause()],
    counts: counts(),
    truncated: false,
    hints: [],
    unknowns: [],
    ...overrides,
  };
}

describe('承诺证明视图映射', () => {
  it('搬运 core 字段：状态、严重度与关闭命令都不改写', () => {
    const entry = gap({
      code: 'check_failed',
      // 故意与 code 的默认严重度不同：视图只能读 core 字段，不能按 code 重算。
      severity: 'warning',
      count: 2,
      message: '必要条件检查失败（2 处）',
      refs: ['item_1', 'criterion_1'],
    });
    const view = promiseProofView(
      proof({
        clauses: [
          clause({
            key: 'c1',
            status: 'blocking',
            supported: false,
            gaps: [entry],
            items: items({ total: 1, unfinished: 1 }),
          }),
        ],
        counts: counts({
          supportedClauses: 0,
          unprovenClauses: 1,
          gaps: 2,
          blocking: 2,
          byCode: { ...ZERO_BY_CODE, check_failed: 2 },
        }),
      }),
    );

    const clauseView = view.clauses[0]!;
    expect(clauseView.status).toBe('blocking');
    expect(clauseView.statusLabel).toBe('阻塞');
    expect(clauseView.supported).toBe(false);
    expect(clauseView.gaps[0]).toMatchObject({
      code: 'check_failed',
      severity: 'warning',
      severityLabel: '提醒',
      count: 2,
      closeHint: PROMISE_PROOF_GAP_CLOSE_HINTS.check_failed,
    });
    expect(clauseView.gaps[0]!.refsText).toBe('item_1、criterion_1');
    expect(clauseView.items.summaryText).toContain('未完成 1');
    expect(view.gapCodeRows.map((row) => row.key)).toEqual(['check_failed']);
    expect(view.gapCodeRows[0]!.value).toBe('2');
  });

  it('版本对账状态与过期原因使用统一标签', () => {
    const view = promiseProofView(
      proof({
        version: {
          id: 'ver_1',
          name: 'v1',
          status: 'in_progress',
          delivery: '',
          expectation: null,
          alignment: 'stale',
          staleReasons: ['promise_changed', 'goal_added'],
        },
      }),
    );
    expect(view.version.alignmentLabel).toBe('过期');
    expect(view.version.alignmentTone).toBe('warn');
    expect(view.version.staleReasonsText).toBe('承诺已变更、有目标未映射');
    expect(view.version.deliveryText).toBe('（未填写版本交付）');
    expect(view.version.expectationText).toBe('（尚未定义预期）');
  });
});

describe('承诺证明空态', () => {
  it('无对账：显式提示子句回退为版本交付', () => {
    const states = proofEmptyStates(
      proof({ unknowns: [unknown({ code: 'alignment_missing' })] }),
    );
    const state = states.find((entry) => entry.kind === 'no-alignment');
    expect(state?.tone).toBe('warn');
    expect(state?.detail).toContain('回退为版本交付');
    // 有未知时不声称全部 supported（与 core 的保守口径一致）。
    expect(states.map((entry) => entry.kind)).not.toContain('all-supported');
  });

  it('无目标：counts.goals 为 0 时显式空态', () => {
    const states = proofEmptyStates(
      proof({ counts: counts({ goals: 0, supportedClauses: 0, unprovenClauses: 1 }) }),
    );
    expect(states.map((entry) => entry.kind)).toContain('no-goals');
  });

  it('全部 supported：给正向空态，但保留「不等于已证明」的口径', () => {
    const states = proofEmptyStates(proof());
    const state = states.find((entry) => entry.kind === 'all-supported');
    expect(state?.tone).toBe('ok');
    expect(state?.detail).toContain('不表示承诺已被证明');
  });

  it('没有子句时也显式空态，不伪装成全部 supported', () => {
    const states = proofEmptyStates(
      proof({
        clauses: [],
        counts: counts({ clauses: 0, supportedClauses: 0, unprovenClauses: 0 }),
      }),
    );
    expect(states.map((entry) => entry.kind)).toContain('no-clauses');
    expect(states.map((entry) => entry.kind)).not.toContain('all-supported');
  });
});

describe('承诺证明截断', () => {
  it('文本截断保留完整值并显式标记', () => {
    const full = 'x'.repeat(PROOF_TEXT_LIMIT + 5);
    const view = truncateProofText(full);
    expect(view.truncated).toBe(true);
    expect(view.text).toHaveLength(PROOF_TEXT_LIMIT + 1);
    expect(view.text.endsWith('…')).toBe(true);
    expect(view.full).toBe(full);
    expect(view.originalLength).toBe(full.length);
  });

  it('非法上限 Fail Fast', () => {
    expect(() => truncateProofText('x', 0)).toThrow();
    expect(() => truncateProofText('x', 1.5)).toThrow();
  });

  it('子句、事项、gap 引用与提示引用截断都显示保留数 / 全量数', () => {
    const view = promiseProofView(
      proof({
        clauses: [
          clause({
            items: items({
              total: 25,
              truncated: true,
              originalCount: 25,
              keptCount: 20,
              limit: 20,
            }),
            gaps: [gap({ truncated: true, originalCount: 12, keptCount: 10, refLimit: 10 })],
          }),
        ],
        counts: counts({ clauses: 25 }),
        truncated: true,
        hints: [hint({ truncated: true, originalCount: 12, keptCount: 10 })],
      }),
    );

    expect(view.clauseTruncationText).toContain('1/25');
    expect(view.clauses[0]!.items.truncationText).toContain('20/25');
    expect(view.clauses[0]!.items.truncationText).toContain('上限 20');
    expect(view.clauses[0]!.gaps[0]!.truncationText).toContain('10/12');
    expect(view.clauses[0]!.gaps[0]!.truncationText).toContain('上限 10');
    expect(view.hints[0]!.truncationText).toContain('10/12');
    expect(view.hints[0]!.truncationText).toContain('上限 10');
  });

  it('未截断时不产生截断文案', () => {
    const view = promiseProofView(proof());
    expect(view.clauseTruncationText).toBeNull();
    expect(view.clauses[0]!.items.truncationText).toBeNull();
  });
});

describe('承诺证明未知', () => {
  it('未知 code 映射标签，core 文案与引用原样保留', () => {
    const view = promiseProofView(
      proof({
        unknowns: [
          unknown({
            code: 'goal_name_missing',
            message: '目标名缺失：显示未知，不用 id 顶替',
            refs: ['goal_1'],
          }),
          unknown({ code: 'item_progress_unknown', count: 2, refs: ['item_1', 'item_2'] }),
        ],
      }),
    );
    expect(view.unknowns.map((entry) => entry.code)).toEqual([
      'goal_name_missing',
      'item_progress_unknown',
    ]);
    expect(view.unknowns[0]!.label).toBe('目标名缺失');
    expect(view.unknowns[0]!.message).toContain('不用 id 顶替');
    expect(view.unknowns[0]!.refsText).toBe('goal_1');
    expect(view.unknowns[1]!.count).toBe(2);
    expect(view.unknowns[1]!.refsText).toBe('item_1、item_2');
  });

  it('事项名 / 状态 / 进度未知时不拿 id、状态或 0 顶替', () => {
    const view = promiseProofView(
      proof({
        clauses: [
          clause({
            items: items({
              total: 1,
              entries: [{ id: 'item_1', name: null, status: null, progress: null }],
              originalCount: 1,
              keptCount: 1,
            }),
          }),
        ],
      }),
    );
    expect(view.clauses[0]!.items.entries[0]).toMatchObject({
      id: 'item_1',
      name: '未知',
      status: '未知',
      progressText: '进度未知',
    });
  });
});
