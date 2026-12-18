import { describe, expect, it } from 'vitest';
import {
  DomainError,
  ProjectService,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseRequirementDraft,
  type RequirementContextHint,
  type RequirementEntry,
} from '@project-engine/core';
import {
  REQUIREMENT_HINT_LABEL,
  REQUIREMENT_KIND_LABEL,
  groupRequirementEntries,
  parseRequirementDraftText,
  proposeRequirementDraft,
  readRequirementContext,
  requirementDraftContractLines,
  requirementDraftSkeleton,
  requirementDraftSummaryLines,
  requirementEmptyText,
  requirementErrorSummary,
  requirementExpectationText,
  requirementHintEmptyText,
  requirementHintViews,
  requirementProposalNotice,
  requirementProposalSummaryLines,
  requirementPromiseText,
  requirementTruncationLines,
} from '../src/pages/requirement';

/**
 * 纯展示 / 请求函数测试：分组、骨架、解析、错误映射、空态与截断。
 * 末尾用真实 core requirement-context/v1 与 buildRequirementProposalCommand 验证：
 * 页面不复制规则、不修改 state，预演失败时保留 blocking。
 */

const FIXED_START = '2026-12-01T09:00:00.000Z';
const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T2 需求论证', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function createdId(events: ReturnType<ProjectService['dispatch']>): string {
  const event = events.find((entry) => entry.nodeId !== null);
  if (!event?.nodeId) throw new Error('缺少创建事件');
  return event.nodeId;
}

function addVersion(svc: ProjectService, name = 'V1.0', delivery = '玩家可以完成一局'): string {
  const id = createdId(
    svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name, type: 'version' },
    }),
  );
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function recordRequirement(
  svc: ProjectService,
  versionId: string,
  kind: RequirementEntry['kind'],
  text: string,
  extra: Record<string, unknown> = {},
): string {
  return svc.dispatch({
    type: 'record_requirement',
    versionId,
    kind,
    text,
    ...extra,
  })[0]!.payload['requirementId'] as string;
}

function entry(
  kind: RequirementEntry['kind'],
  overrides: Partial<RequirementEntry> = {},
): RequirementEntry {
  return {
    requirementId: `req-${kind}`,
    versionId: 'ver_1',
    kind,
    text: `${kind} 文本`,
    refs: [],
    falsify: null,
    supersedes: [],
    reason: null,
    status: 'active',
    supersededBy: null,
    projectId: 'proj_1',
    eventId: `event-${kind}`,
    projectRevision: 1,
    recordedAt: FIXED_START,
    actorId: 'tester',
    actorType: 'user',
    ...overrides,
  };
}

function hint(
  code: RequirementContextHint['code'],
  overrides: Partial<RequirementContextHint> = {},
): RequirementContextHint {
  return {
    code,
    severity: 'warning',
    heuristic: true,
    message: `${code} 说明`,
    closeHint: `${code} 关闭方式`,
    refs: [],
    ...overrides,
  };
}

describe('活动论证与提示：只分组、不重排', () => {
  it('按 core 固定 kind 顺序分组，组内保持原顺序，空组不输出', () => {
    const groups = groupRequirementEntries([
      entry('evidence', { requirementId: 'e1' }),
      entry('problem', { requirementId: 'p1' }),
      entry('evidence', { requirementId: 'e2' }),
    ]);

    expect(groups.map((group) => group.kind)).toEqual(['problem', 'evidence']);
    expect(groups[1]!.entries.map((item) => item.requirementId)).toEqual(['e1', 'e2']);
    expect(groups[0]!.label).toBe(REQUIREMENT_KIND_LABEL.problem);
    expect(groupRequirementEntries([])).toEqual([]);
  });

  it('提示只补标签，code / severity / message / refs 原样搬运', () => {
    const views = requirementHintViews([
      hint('no_requirement', { refs: ['version:v1'] }),
      hint('stale_requirement', { severity: 'warning', refs: ['r1', 'r2'] }),
    ]);

    expect(views.map((view) => view.code)).toEqual(['no_requirement', 'stale_requirement']);
    expect(views[0]).toMatchObject({
      label: REQUIREMENT_HINT_LABEL.no_requirement,
      severityLabel: '提醒',
      heuristic: true,
      refs: ['version:v1'],
      refsText: 'version:v1',
    });
    expect(views[1]!.refsText).toBe('r1、r2');
    expect(requirementHintViews([hint('open_inquiry', { severity: 'info' })])[0]!.severityLabel)
      .toBe('信息');
  });
});

describe('空态与截断：显式说明，不按 0 或通过兜底', () => {
  it('区分从未记录与全部被取代', () => {
    const counts = (
      total: number,
      active: number,
      superseded: number,
    ): Parameters<typeof requirementEmptyText>[0]['counts'] => ({
      requirements: {
        total,
        active,
        superseded,
        byKind: { problem: active, evidence: 0, boundary: 0, alternative: 0, assumption: 0 },
      },
      facts: {
        total: 0,
        byKind: {
          version: 0,
          clause: 0,
          goal: 0,
          item: 0,
          qa: 0,
          memory: 0,
          inquiry: 0,
          finding: 0,
          scope: 0,
        },
      },
    });

    expect(requirementEmptyText({ requirements: [], counts: counts(0, 0, 0) }))
      .toContain('还没有需求论证');

    const superseded = requirementEmptyText({ requirements: [], counts: counts(2, 0, 2) });
    expect(superseded).toContain('2 条已被取代');
    expect(requirementEmptyText({ requirements: [entry('problem')], counts: counts(1, 1, 0) }))
      .toBeNull();
  });

  it('提示空态明确「不是结论」；有提示时返回 null', () => {
    expect(requirementHintEmptyText({ hints: [] })).toContain('不是验收结论');
    expect(requirementHintEmptyText({ hints: [hint('no_requirement')] })).toBeNull();
  });

  it('截断行只读 core 的 kept / total / limit 与 sourceCapped', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    recordRequirement(svc, versionId, 'problem', '问题 1');
    recordRequirement(svc, versionId, 'evidence', '证据 2');
    const context = readRequirementContext(svc.state, versionId, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });

    const lines = requirementTruncationLines(context);
    expect(lines.some((line) => line.includes('活动论证 1/2（上限 1）'))).toBe(true);
    expect(requirementTruncationLines({ truncation: context.truncation })).toEqual(lines);

    const capped = requirementTruncationLines({
      truncation: {
        ...context.truncation,
        clauses: { total: 3, kept: 1, limit: 1, truncated: true, sourceCapped: true },
      },
    });
    expect(capped.some((line) => line.includes('上游投影已达上限'))).toBe(true);
  });
});

describe('上下文展示：承诺 / 预期 / 骨架', () => {
  it('承诺与预期为空时给显式占位', () => {
    expect(
      requirementPromiseText({
        version: { id: 'v1', name: 'V1', status: 'planned', promise: '  ', expectation: null },
      }),
    ).toBe('（尚未填写版本交付承诺）');
    expect(
      requirementExpectationText({
        version: { id: 'v1', name: 'V1', status: 'planned', promise: 'p', expectation: '  ' },
      }),
    ).toBe('（尚未定义版本预期）');
  });

  it('从上下文生成合法骨架：版本、基线、kind、引用与 assumption 的 falsify 都齐备', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const revision = svc.revision;
    const context = readRequirementContext(svc.state, versionId, { generatedAt: GENERATED_AT });

    const skeletonText = requirementDraftSkeleton(context);
    const draft = parseRequirementDraft(JSON.parse(skeletonText));

    expect(draft.schemaVersion).toBe(context.draft.schemaVersion);
    expect(draft.version).toBe(versionId);
    expect(draft.baseRevision).toBe(context.baseRevision);
    expect(draft.requirements.map((item) => item.kind)).toEqual([...context.draft.kinds]);
    const assumption = draft.requirements.find((item) => item.kind === 'assumption');
    expect(assumption?.falsify).toBeTruthy();
    const knownRefs = new Set(context.facts.map((fact) => fact.ref));
    for (const item of draft.requirements) {
      for (const ref of item.refs ?? []) expect(knownRefs.has(ref)).toBe(true);
    }
    // 生成骨架只读：不推进 revision，也不改 state。
    expect(svc.revision).toBe(revision);
  });

  it('草案合同直接展示 core 的上限与命令顺序', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const context = readRequirementContext(svc.state, versionId, { generatedAt: GENERATED_AT });
    const lines = requirementDraftContractLines(context.draft);

    expect(lines[0]).toContain(context.draft.schemaVersion);
    expect(lines[0]).toContain(context.draft.kinds.join(' / '));
    expect(lines.some((line) => line.includes(`论证 ${context.draft.limits.requirements} 条`)))
      .toBe(true);
    expect(lines.some((line) => line.startsWith('批准：'))).toBe(true);
    expect(lines.some((line) => line.startsWith('应用：'))).toBe(true);
  });
});

describe('草案文本与错误映射', () => {
  it('空文本 / 非法 JSON / 结构非法分别给出显式错误', () => {
    expect(parseRequirementDraftText('   ')).toMatchObject({ ok: false, kind: 'empty', code: null });
    expect(parseRequirementDraftText('{')).toMatchObject({ ok: false, kind: 'json', code: null });
    const shape = parseRequirementDraftText('{"schemaVersion":"requirement-draft/v1"}');
    expect(shape.ok).toBe(false);
    if (shape.ok) throw new Error('期望结构错误');
    expect(shape.kind).toBe('shape');
    expect(shape.code).toBe('INVALID_ARGUMENT');
  });

  it('DomainError 与带 code 的 Error 保留 code，其它错误只取 message', () => {
    expect(requirementErrorSummary(new DomainError('VERSION_CONFLICT', '基线过期', {})))
      .toBe('VERSION_CONFLICT：基线过期');
    expect(
      requirementErrorSummary(Object.assign(new Error('写入失败'), { code: 'API_ERROR' })),
    ).toBe('API_ERROR：写入失败');
    expect(requirementErrorSummary(new Error('网络失败'))).toBe('网络失败');
    expect(requirementErrorSummary('原始文本')).toBe('原始文本');
  });

  it('草案摘要只统计 core 已解析的 kind', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const context = readRequirementContext(svc.state, versionId, { generatedAt: GENERATED_AT });
    const parsed = parseRequirementDraftText(requirementDraftSkeleton(context));
    if (!parsed.ok) throw new Error(parsed.message);

    const lines = requirementDraftSummaryLines(parsed.draft);
    expect(lines[0]).toContain(`基线 r${context.baseRevision}`);
    expect(lines[0]).toContain(`论证 ${context.draft.kinds.length} 条`);
    expect(lines[1]).toContain('问题 1');
    expect(lines[1]).toContain('假设 1');
  });
});

describe('propose 请求：只预演，不落库', () => {
  function context() {
    return createSystemContext({
      ids: createSequentialIds(1000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'requirement-web', type: 'user' },
    });
  }

  it('合法骨架预演为 record_proposal；提交后只有 plan.proposed，没有 requirement.recorded', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const revision = svc.revision;
    const read = readRequirementContext(svc.state, versionId, { generatedAt: GENERATED_AT });

    const outcome = proposeRequirementDraft(svc.state, {
      text: requirementDraftSkeleton(read),
      proposalId: 'proposal:web-1',
      context: context(),
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.result.ok).toBe(true);
    if (!outcome.result.ok) throw new Error('期望可记录');
    expect(outcome.result.command.type).toBe('record_proposal');
    expect(outcome.result.command.commands.every((command) => command.type === 'record_requirement'))
      .toBe(true);
    // 预演是纯函数。
    expect(svc.revision).toBe(revision);

    const events = svc.dispatch(outcome.result.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.state.events.some((event) => event.type === 'requirement.recorded')).toBe(false);

    const summary = requirementProposalSummaryLines(outcome.result);
    expect(summary[0]).toContain('可记录');
    expect(summary.some((line) => line.includes('blocking 0 / warning 0'))).toBe(true);
  });

  it('未知引用与过期基线由 core 给出 blocking findings', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    const read = readRequirementContext(svc.state, versionId, { generatedAt: GENERATED_AT });
    const skeleton = JSON.parse(requirementDraftSkeleton(read)) as {
      baseRevision: number;
      requirements: Array<{ refs?: string[] }>;
    };

    const unknownRef = proposeRequirementDraft(svc.state, {
      text: JSON.stringify({
        ...skeleton,
        requirements: [{ kind: 'problem', text: '问题', refs: ['memory:does-not-exist'] }],
      }),
      proposalId: 'proposal:web-2',
      context: context(),
    });
    expect(unknownRef.ok).toBe(true);
    if (!unknownRef.ok) throw new Error(unknownRef.message);
    expect(unknownRef.result.ok).toBe(false);
    expect(
      unknownRef.result.findings.some(
        (finding) => finding.code === 'unknown_fact' && finding.severity === 'blocking',
      ),
    ).toBe(true);

    const stale = proposeRequirementDraft(svc.state, {
      text: JSON.stringify({ ...skeleton, baseRevision: skeleton.baseRevision - 1 }),
      proposalId: 'proposal:web-3',
      context: context(),
    });
    expect(stale.ok).toBe(true);
    if (!stale.ok) throw new Error(stale.message);
    expect(stale.result.ok).toBe(false);
    expect(
      stale.result.findings.some(
        (finding) => finding.code === 'stale_base' && finding.severity === 'blocking',
      ),
    ).toBe(true);
  });

  it('命令层预演失败时返回 blocking，而不是成功或半成品提案', () => {
    const svc = makeService();
    const versionId = addVersion(svc);
    svc.dispatch({ type: 'cancel_node', nodeId: versionId, reason: '这一版不做了' });
    const read = readRequirementContext(svc.state, versionId, { generatedAt: GENERATED_AT });
    const revision = svc.revision;

    const outcome = proposeRequirementDraft(svc.state, {
      text: requirementDraftSkeleton(read),
      proposalId: 'proposal:web-4',
      context: context(),
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.result.ok).toBe(false);
    expect(outcome.result.blocking).toBeGreaterThan(0);
    expect(requirementProposalSummaryLines(outcome.result).some((line) => line.includes('blocking')))
      .toBe(true);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.some((event) => event.type === 'plan.proposed')).toBe(false);
  });
});

describe('成案提示：只报提案 id 与待批状态', () => {
  it('不把提案显示为已生效', () => {
    const text = requirementProposalNotice('proposal:web-1');
    expect(text).toContain('proposal:web-1');
    expect(text).toContain('待批准');
    expect(text).not.toContain('已生效');
    expect(text).not.toContain('已应用');
    expect(text).not.toContain('已批准');
    expect(() => requirementProposalNotice('  ')).toThrow('提案 id 不能为空');
  });
});
