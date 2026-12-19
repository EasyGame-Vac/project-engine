import { describe, expect, it } from 'vitest';
import {
  DECLARED_PATHS_LIMIT,
  REALITY_DRIFT_CLOSE_HINTS,
  REALITY_DRIFT_CODES,
  REALITY_DRIFT_MESSAGES,
  REALITY_DRIFT_SEVERITIES,
  REALITY_REASON_MAX_LENGTH,
  REALITY_SCHEMA_VERSION,
  type RealityHint,
  type RealityItemEntry,
  type RealityProjection,
} from '@project-engine/core';
import {
  EMPTY_REALITY_DECLARATION_FORM,
  REALITY_CODE_LABEL,
  REALITY_HEURISTIC_TEXT,
  REALITY_NO_REFS_TEXT,
  declaredPathsText,
  groupRealityHints,
  parseDeclaredPathsText,
  realityCodeCounts,
  realityDeclarationCommand,
  realityDeclarationFormError,
  realityEmptyState,
  realityEntryViews,
} from '../src/pages/reality';

function entry(overrides: Partial<RealityItemEntry> = {}): RealityItemEntry {
  return {
    itemId: 'item_1',
    itemName: '事项 1',
    status: 'in_progress',
    declared: false,
    declaredPaths: [],
    declaredReason: null,
    declaredRevision: null,
    declaredAt: null,
    latestChangeRevision: null,
    latestEvidenceRevision: null,
    latestCheckRevision: null,
    latestReviewRevision: null,
    completionRevision: null,
    changes: 0,
    changesAfterDeclaration: 0,
    coveredChanges: 0,
    outsidePathChanges: 0,
    outsidePathFiles: 0,
    changesAfterCompletion: 0,
    changesAfterEvidence: 0,
    truncatedChanges: 0,
    drifts: [],
    ...overrides,
  };
}

function hint(overrides: Partial<RealityHint> = {}): RealityHint {
  return {
    code: 'change_outside_paths',
    severity: 'warning',
    heuristic: true,
    itemId: 'item_1',
    itemName: '事项 1',
    count: 1,
    latestRevision: 5,
    refs: ['src/a.ts'],
    message: REALITY_DRIFT_MESSAGES.change_outside_paths,
    closeHint: REALITY_DRIFT_CLOSE_HINTS.change_outside_paths,
    ...overrides,
  };
}

function projection(overrides: Partial<RealityProjection> = {}): RealityProjection {
  const entries = overrides.entries ?? [];
  const hints = overrides.hints ?? [];
  const byCode = Object.fromEntries(
    REALITY_DRIFT_CODES.map((code) => [
      code,
      hints.filter((candidate) => candidate.code === code).length,
    ]),
  ) as RealityProjection['counts']['byCode'];
  return {
    schemaVersion: REALITY_SCHEMA_VERSION,
    projectId: 'proj_1',
    revision: 9,
    version: { id: 'ver_1', name: 'v1' },
    counts: {
      items: entries.length,
      declared: entries.filter((candidate) => candidate.declared).length,
      undeclared: entries.filter((candidate) => !candidate.declared).length,
      changes: 0,
      coveredChanges: 0,
      outsidePathChanges: 0,
      outsidePathFiles: 0,
      hints: hints.length,
      byCode,
    },
    entries,
    hints,
    boundary: {
      readOnly: true,
      writes: [],
      heuristic: true,
      gate: 'none',
      facts: 'facts',
      hints: 'hints',
    },
    ...overrides,
  };
}

describe('工程现实计数与分组', () => {
  it('按 core 固定 code 顺序给出计数，0 也保留，并带固定文案', () => {
    const views = realityCodeCounts(projection({ hints: [hint()] }));
    expect(views.map((view) => view.code)).toEqual([...REALITY_DRIFT_CODES]);
    expect(views.map((view) => view.count)).toEqual([1, 0, 0]);
    expect(views.map((view) => view.severity)).toEqual(
      REALITY_DRIFT_CODES.map((code) => REALITY_DRIFT_SEVERITIES[code]),
    );
    expect(views[0]?.label).toBe(REALITY_CODE_LABEL.change_outside_paths);
    expect(views[0]?.closeHint).toBe(REALITY_DRIFT_CLOSE_HINTS.change_outside_paths);
  });

  it('提示按固定 code 顺序分组，空组保留，组内顺序沿用投影', () => {
    const groups = groupRealityHints(
      projection({
        hints: [
          hint({ code: 'evidence_before_change', severity: 'info', itemId: 'item_b', refs: [] }),
          hint({ code: 'change_outside_paths', itemId: 'item_a' }),
          hint({ code: 'change_outside_paths', itemId: 'item_c' }),
        ],
      }),
    );
    expect(groups.map((group) => group.code)).toEqual([...REALITY_DRIFT_CODES]);
    expect(groups.map((group) => group.total)).toEqual([2, 0, 1]);
    expect(groups[0]?.hints.map((view) => view.hint.itemId)).toEqual(['item_a', 'item_c']);
    expect(groups[0]?.hints.map((view) => view.key)).toEqual([
      'change_outside_paths:item_a',
      'change_outside_paths:item_c',
    ]);
    expect(groups[2]?.hints[0]?.severityLabel).toBe('信息');
    expect(groups[2]?.hints[0]?.refsText).toBe(REALITY_NO_REFS_TEXT);
  });

  it('每条提示都带 heuristic 文案', () => {
    const groups = groupRealityHints(projection({ hints: [hint()] }));
    for (const group of groups) {
      for (const view of group.hints) {
        expect(view.hint.heuristic).toBe(true);
        expect(view.heuristicText).toBe(REALITY_HEURISTIC_TEXT);
      }
    }
    expect(REALITY_HEURISTIC_TEXT).toContain('启发式');
  });
});

describe('工程现实每事项明细', () => {
  it('保留 core 条目顺序，声明 / 未声明与路径显式展示', () => {
    const views = realityEntryViews(
      projection({
        entries: [
          entry({
            itemId: 'item_b',
            itemName: 'B',
            declared: true,
            declaredPaths: ['src/a.ts', 'src/b.ts'],
            declaredReason: '拥有模块',
          }),
          entry({ itemId: 'item_a', itemName: 'A' }),
        ],
      }),
    );
    expect(views.map((view) => view.entry.itemId)).toEqual(['item_b', 'item_a']);
    expect(views[0]?.declaredLabel).toBe('已声明');
    expect(views[0]?.pathsText).toBe('src/a.ts、src/b.ts');
    expect(views[0]?.reasonText).toBe('拥有模块');
    expect(views[1]?.declaredLabel).toBe('未声明');
    expect(views[1]?.pathsText).toBe('（没有声明路径）');
    expect(views[1]?.reasonText).toBe('（未记录理由）');
  });

  it('条目内漂移沿用 core 顺序并带固定文案与启发式标签', () => {
    const views = realityEntryViews(
      projection({
        entries: [
          entry({
            declared: true,
            drifts: [
              {
                code: 'change_outside_paths',
                severity: 'warning',
                heuristic: true,
                count: 2,
                latestRevision: 7,
                refs: ['src/x.ts'],
              },
              {
                code: 'evidence_before_change',
                severity: 'info',
                heuristic: true,
                count: 1,
                latestRevision: 8,
                refs: [],
              },
            ],
          }),
        ],
      }),
    );
    expect(views[0]?.drifts.map((drift) => drift.code)).toEqual([
      'change_outside_paths',
      'evidence_before_change',
    ]);
    expect(views[0]?.drifts[0]?.count).toBe(2);
    expect(views[0]?.drifts[0]?.message).toBe(REALITY_DRIFT_MESSAGES.change_outside_paths);
    expect(views[0]?.drifts.every((drift) => drift.heuristicText === REALITY_HEURISTIC_TEXT)).toBe(
      true,
    );
  });
});

describe('工程现实空态', () => {
  it('没有事项时明确说明没有可对账内容', () => {
    const empty = realityEmptyState(projection());
    expect(empty?.reason).toBe('no_items');
    expect(empty?.title).toContain('没有事项');
  });

  it('有事项但没有提示时给出明确空态；未声明事项单独点名', () => {
    const empty = realityEmptyState(projection({ entries: [entry({ declared: false })] }));
    expect(empty?.reason).toBe('no_hints');
    expect(empty?.detail).toContain('1 个事项未声明路径');
    const declared = realityEmptyState(projection({ entries: [entry({ declared: true })] }));
    expect(declared?.detail).toContain('启发式');
  });

  it('有提示时不显示空态，不吞掉事实', () => {
    expect(realityEmptyState(projection({ entries: [entry()], hints: [hint()] }))).toBeNull();
  });
});

describe('路径声明表单', () => {
  it('路径输入支持换行 / 逗号 / 分号并去空白，不去重', () => {
    expect(parseDeclaredPathsText(' src/a.ts,\n src/b.ts；src/c.ts ,, ')).toEqual([
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
    ]);
    expect(parseDeclaredPathsText('src/a.ts\nsrc/a.ts')).toEqual(['src/a.ts', 'src/a.ts']);
    expect(declaredPathsText(['src/a.ts', 'src/b.ts'])).toBe('src/a.ts\nsrc/b.ts');
  });

  it('空事项、绝对路径、..、重复与超限都提前报错', () => {
    expect(realityDeclarationFormError({ ...EMPTY_REALITY_DECLARATION_FORM, reason: 'x' })).toContain(
      '请选择',
    );
    expect(
      realityDeclarationFormError({ itemId: 'item_1', pathsText: '/abs/a.ts', reason: 'x' }),
    ).toContain('INVALID_ARGUMENT');
    expect(
      realityDeclarationFormError({ itemId: 'item_1', pathsText: '../a.ts', reason: 'x' }),
    ).toContain('INVALID_ARGUMENT');
    expect(
      realityDeclarationFormError({ itemId: 'item_1', pathsText: 'src/a.ts\nsrc/a.ts', reason: 'x' }),
    ).toContain('DUPLICATE');
    const tooMany = Array.from(
      { length: DECLARED_PATHS_LIMIT + 1 },
      (_, index) => `src/${index}.ts`,
    ).join('\n');
    expect(realityDeclarationFormError({ itemId: 'item_1', pathsText: tooMany, reason: 'x' })).toContain(
      '最多',
    );
  });

  it('传入投影时拒绝不在当前版本子树的事项', () => {
    const view = projection({ entries: [entry({ itemId: 'item_1' })] });
    expect(
      realityDeclarationFormError({ itemId: 'item_x', pathsText: '', reason: 'x' }, view),
    ).toContain('不在当前版本子树');
    expect(
      realityDeclarationFormError({ itemId: 'item_1', pathsText: '', reason: 'x' }, view),
    ).toBeNull();
  });

  it('理由必填且不超过上限', () => {
    expect(
      realityDeclarationFormError({ itemId: 'item_1', pathsText: '', reason: '  ' }),
    ).toContain('理由必填');
    expect(
      realityDeclarationFormError({
        itemId: 'item_1',
        pathsText: '',
        reason: 'a'.repeat(REALITY_REASON_MAX_LENGTH + 1),
      }),
    ).toContain('不能超过');
  });

  it('生成 declare_item_paths：路径规范化排序，理由去空白', () => {
    expect(
      realityDeclarationCommand({
        itemId: ' item_1 ',
        pathsText: 'src/b.ts, src/a.ts',
        reason: ' 拥有模块 ',
      }),
    ).toEqual({
      type: 'declare_item_paths',
      itemId: 'item_1',
      paths: ['src/a.ts', 'src/b.ts'],
      reason: '拥有模块',
    });
  });

  it('非法表单直接抛错，不构造命令', () => {
    expect(() =>
      realityDeclarationCommand({ ...EMPTY_REALITY_DECLARATION_FORM, reason: 'x' }),
    ).toThrow('请选择');
    expect(() =>
      realityDeclarationCommand({ itemId: 'item_1', pathsText: '', reason: '' }),
    ).toThrow('理由必填');
  });

  it('0 条路径允许：声明「不拥有任何路径」', () => {
    expect(
      realityDeclarationCommand({ itemId: 'item_1', pathsText: '', reason: '不拥有路径' }),
    ).toEqual({
      type: 'declare_item_paths',
      itemId: 'item_1',
      paths: [],
      reason: '不拥有路径',
    });
  });
});
