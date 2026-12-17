import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  buildAuditContext,
  capAuditDiff,
  createSequentialIds,
  createSteppingClock,
  type AuditContextCriterion,
  type CriterionStatus,
  type ReviewFalsificationHintCode,
} from '@project-engine/core';
import {
  AUDIT_CRITERION_STATUS_LABEL,
  AUDIT_HINT_LABEL,
  auditArtifactSummary,
  auditDraftPreviewText,
  groupAuditCriteria,
  groupAuditHints,
  parseAuditDraftText,
  truncateAuditText,
} from '../src/pages/audit';

/**
 * 纯展示函数测试：分组 / 摘要 / 解析 / 截断。
 * 末尾一条用真实 core 投影验证「字段来自 core 输出」，页面不重算规则。
 */

function criterion(
  id: string,
  status: CriterionStatus,
  overrides: Partial<AuditContextCriterion> = {},
): AuditContextCriterion {
  return {
    id,
    description: `条件 ${id}`,
    required: true,
    status,
    evidenceIds: [],
    evidence: [],
    check: {
      criterionId: id,
      outcome: 'none',
      command: null,
      exitCode: null,
      output: null,
      timedOut: false,
      durationMs: null,
      revision: null,
      occurredAt: null,
    },
    findings: [],
    falsification: null,
    changeIds: [],
    ...overrides,
  };
}

function falsification(criterionId: string, hints: ReviewFalsificationHintCode[]) {
  return {
    criterionId,
    claim: `条件 ${criterionId}`,
    evidence: { count: 0, summary: null },
    check: 'none' as const,
    latestChangeRevision: null,
    latestReviewRevision: null,
    hints,
  };
}

describe('条件评估分组', () => {
  it('按固定顺序分组，组内保持 core 顺序，空组不输出', () => {
    const criteria = [
      criterion('c-met', 'met'),
      criterion('c-unknown', 'unknown'),
      criterion('c-unmet-1', 'unmet'),
      criterion('c-unmet-2', 'unmet'),
    ];
    const groups = groupAuditCriteria(criteria);

    expect(groups.map((group) => group.status)).toEqual(['unmet', 'unknown', 'met']);
    expect(groups[0]!.criteria.map((entry) => entry.id)).toEqual(['c-unmet-1', 'c-unmet-2']);
    expect(groups[0]!.label).toBe(AUDIT_CRITERION_STATUS_LABEL.unmet);
    expect(groups[2]!.criteria.map((entry) => entry.id)).toEqual(['c-met']);
    expect(groupAuditCriteria([])).toEqual([]);
  });
});

describe('提示分组', () => {
  it('按 core 固定提示顺序分组，只列触发该提示的条件', () => {
    const criteria = [
      criterion('c-change', 'unknown', {
        falsification: falsification('c-change', [
          'no_review_with_change',
          'change_after_review',
        ]),
      }),
      criterion('c-no-check', 'unknown', {
        falsification: falsification('c-no-check', ['no_check']),
      }),
    ];
    const groups = groupAuditHints(criteria);

    expect(groups.map((group) => group.hint)).toEqual([
      'no_check',
      'change_after_review',
      'no_review_with_change',
    ]);
    expect(groups[0]!.criteria).toEqual([{ id: 'c-no-check', description: '条件 c-no-check' }]);
    expect(groups[0]!.label).toBe(AUDIT_HINT_LABEL.no_check);
    expect(groupAuditHints([])).toEqual([]);
  });
});

describe('工件摘要', () => {
  it('只搬运 core 计数并给出固定文案', () => {
    expect(
      auditArtifactSummary({ total: 0, available: 0, unavailable: 0, truncated: 0 }),
    ).toMatchObject({ empty: true, label: '没有改动，也就没有 diff 工件。' });

    const view = auditArtifactSummary({
      total: 3,
      available: 1,
      unavailable: 2,
      truncated: 1,
    });
    expect(view).toMatchObject({
      empty: false,
      total: 3,
      available: 1,
      unavailable: 2,
      truncated: 1,
    });
    expect(view.label).toBe('改动 3 条 · 工件可用 1 / 不可用 2 · 截断 1');
  });
});

describe('草案文本解析', () => {
  it('空文本与非法 JSON 显式失败，合法 JSON 原样返回', () => {
    expect(parseAuditDraftText('   ')).toMatchObject({ ok: false, kind: 'empty', length: 3 });

    const invalid = parseAuditDraftText('{');
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(invalid.kind).toBe('json');
    expect(invalid.message).toContain('JSON 解析失败');

    expect(parseAuditDraftText('{"item":"x"}')).toEqual({
      ok: true,
      draft: { item: 'x' },
      length: 12,
    });
  });
});

describe('文本截断', () => {
  it('超过上限保留开头并显式标记，原长不丢', () => {
    expect(truncateAuditText('abcdef', 4)).toEqual({
      text: 'abcd',
      truncated: true,
      originalLength: 6,
    });
    expect(truncateAuditText('abc', 3)).toEqual({
      text: 'abc',
      truncated: false,
      originalLength: 3,
    });
  });

  it('非法上限直接拒绝', () => {
    expect(() => truncateAuditText('abc', 0)).toThrow('正整数');
    expect(() => truncateAuditText('abc', 1.5)).toThrow('正整数');
  });

  it('草案单行预览：压缩空白、空占位、超长加省略号', () => {
    expect(auditDraftPreviewText('  {\n  "item": "x"\n}  ')).toBe('{ "item": "x" }');
    expect(auditDraftPreviewText('   ')).toBe('（未粘贴草案）');
    expect(auditDraftPreviewText('abcdef', 4)).toBe('abcd…');
  });
});

const FIXED_START = '2026-12-01T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T2 证据核对', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

describe('与 core audit-context/v1 同源', () => {
  it('分组 / 提示 / 工件摘要直接反映 core 输出，不重算', () => {
    const svc = makeService();
    const created = svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name: '登录', status: 'in_progress' },
    });
    const itemId = created.find((event) => event.type === 'item.created')?.nodeId;
    if (!itemId) throw new Error('缺少 item.created 事件');

    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '可以登录', required: true });
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '边界校验', required: true });
    const [metCriterion, uncheckedCriterion] = svc.state.items[itemId]!.criteria;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'file:///login.test',
      description: '登录测试',
      criterionIds: [metCriterion!.id],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId: metCriterion!.id,
      command: 'pnpm test login',
      exitCode: 0,
      output: 'ok: 3 passed',
    });
    svc.dispatch({
      type: 'set_criterion_status',
      nodeId: itemId,
      criterionId: metCriterion!.id,
      status: 'met',
    });
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'abcdef1',
      summary: '实现登录',
      files: [{ path: 'src/login.ts', status: 'modified' }],
    });
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'abcdef2',
      summary: '补充样式',
      files: [{ path: 'src/login.css', status: 'added' }],
    });

    const context = buildAuditContext(svc.state, itemId, {
      generatedAt: svc.state.project.updatedAt,
      artifacts: { abcdef1: capAuditDiff('diff --git a/src/login.ts\n+ok\n', 100) },
    });

    // 只投影必要条件；分组字段全部来自 core 的条件状态。
    expect(context.criteria).toHaveLength(2);
    const groups = groupAuditCriteria(context.criteria);
    expect(groups.map((group) => group.status)).toEqual(['unknown', 'met']);
    expect(groups.find((group) => group.status === 'met')!.criteria[0]!.evidence).toHaveLength(1);

    // 未检查的条件必然带 no_check；页面只按 core 的 hints 聚合。
    const noCheck = groupAuditHints(context.criteria).find((group) => group.hint === 'no_check');
    expect(noCheck?.criteria.map((entry) => entry.id)).toEqual([uncheckedCriterion!.id]);

    // 一条注入可用、一条未注入：摘要与 core 的 artifacts 计数一致。
    expect(context.artifacts).toEqual({ total: 2, available: 1, unavailable: 1, truncated: 0 });
    expect(auditArtifactSummary(context.artifacts)).toMatchObject({
      total: 2,
      available: 1,
      unavailable: 1,
      empty: false,
    });
  });
});
