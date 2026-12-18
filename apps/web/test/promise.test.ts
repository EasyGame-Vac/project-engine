import { describe, expect, it } from 'vitest';
import {
  PROMISE_DRAFT_SCHEMA_VERSION,
  ProjectService,
  buildPromiseProposalCommand,
  buildPromiseReview,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parsePromiseDraft,
  type BriefVersionQa,
  type MissionFinding,
  type PromiseContextHint,
  type PromiseDraftIssue,
  type PromiseIssueKind,
  type PromiseReviewHintCode,
  type PromiseReviewHintSeverity,
} from '@project-engine/core';
import {
  PROMISE_FINDING_SEVERITY_ORDER,
  PROMISE_HINT_LABEL,
  PROMISE_HINT_ORDER,
  PROMISE_ISSUE_KIND_LABEL,
  PROMISE_ISSUE_KIND_ORDER,
  groupPromiseFindings,
  groupPromiseHints,
  groupPromiseIssues,
  parsePromiseDraftText,
  promiseDraftContractLines,
  promiseDraftPreviewText,
  promiseFindingEmptyText,
  promiseHintEmptyText,
  promiseHintLines,
  promiseInactiveVersionText,
  promiseInquiryEmptyText,
  promiseIssueOptions,
  promiseIssueRefsText,
  promiseIssueView,
  promiseIssueViews,
  promiseMemoryEmptyText,
  promiseNoAlignmentText,
  promiseProposalSummaryLines,
  promiseQaAnswerText,
  promiseQaEmptyText,
  promiseQaStatusLabel,
  promiseReviewSummaryLines,
  promiseTextPreview,
  promiseVersionActive,
  truncatePromiseText,
} from '../src/pages/promise';

/**
 * 纯展示函数测试：分组 / 摘要 / 解析 / 截断 / 空态。
 * 末尾用真实 core promise-review/v1 与 buildPromiseProposalCommand 验证：
 * 所有判定字段直接来自 core 输出，页面不重算，也不修改 state。
 */

function issue(
  kind: PromiseIssueKind,
  overrides: Partial<PromiseDraftIssue> = {},
): PromiseDraftIssue {
  return {
    kind,
    claim: `${kind} 事实`,
    question: `${kind} 问题？`,
    options: [{ label: '选项 A' }, { label: '选项 B', tradeoff: '代价' }],
    ...overrides,
  };
}

function hint(
  code: PromiseReviewHintCode,
  severity: PromiseReviewHintSeverity,
  overrides: Partial<PromiseContextHint> = {},
): PromiseContextHint {
  return {
    code,
    severity,
    heuristic: true,
    message: `${code} 说明`,
    closeHint: `${code} 关闭方式`,
    refs: [],
    ...overrides,
  };
}

function finding(
  code: MissionFinding['code'],
  severity: MissionFinding['severity'],
  overrides: Partial<MissionFinding> = {},
): MissionFinding {
  return {
    code,
    severity,
    message: `${code} 说明`,
    entityId: 'entity-1',
    closeHint: `${code} 关闭方式`,
    ...overrides,
  };
}

describe('草案 issue 分组与展示', () => {
  it('按 core 固定 kind 顺序分组，组内保持草案顺序，空组不输出', () => {
    const issues = [
      issue('item', { claim: '事项 1' }),
      issue('promise', { claim: '承诺 1' }),
      issue('goal', { claim: '目标 1' }),
      issue('promise', { claim: '承诺 2' }),
    ];
    const groups = groupPromiseIssues(issues);

    expect(groups.map((group) => group.kind)).toEqual(['promise', 'goal', 'item']);
    expect(groups[0]!.issues.map((entry) => entry.claim)).toEqual(['承诺 1', '承诺 2']);
    expect(groups[0]!.label).toBe(PROMISE_ISSUE_KIND_LABEL.promise);
    expect(PROMISE_ISSUE_KIND_ORDER).toEqual([
      'promise',
      'expectation',
      'goal',
      'item',
      'clause',
      'decision',
      'qa',
      'memory',
      'inquiry',
      'finding',
      'other',
    ]);
    expect(groupPromiseIssues([])).toEqual([]);
  });

  it('引用、选项与建议下标只搬运草案字段，不重新推荐', () => {
    const draftIssue = issue('clause', {
      clauseKey: 'clause-1',
      goalId: 'goal-1',
      qaId: 'qa-1',
      memoryId: 'memory-1',
      inquiryId: 'inquiry-1',
      recommendationIndex: 1,
      blocking: true,
      note: '需要人回答',
      options: [
        { label: '保留', tradeoff: '成本低' },
        { label: '删除', tradeoff: '范围缩小' },
      ],
    });

    expect(promiseIssueRefsText(draftIssue)).toBe(
      '子句：clause-1 · 目标：goal-1 · Q&A：qa-1 · 记忆：memory-1 · 问询：inquiry-1',
    );
    expect(promiseIssueOptions(draftIssue)).toEqual([
      { index: 0, label: '保留', tradeoff: '成本低', recommended: false },
      { index: 1, label: '删除', tradeoff: '范围缩小', recommended: true },
    ]);

    const view = promiseIssueView(draftIssue, 3);
    expect(view).toMatchObject({
      index: 3,
      kind: 'clause',
      kindLabel: '子句',
      blocking: true,
      blockingLabel: '阻塞',
      recommendationLabel: '建议：删除（#2）',
      note: '需要人回答',
    });

    const bare = issue('other');
    expect(promiseIssueRefsText(bare)).toBe('无引用');
    expect(promiseIssueView(bare)).toMatchObject({
      blockingLabel: '非阻塞',
      recommendationLabel: null,
      note: null,
    });
    expect(promiseIssueViews([bare, draftIssue]).map((entry) => entry.index)).toEqual([0, 1]);
  });
});

describe('提示与发现分组', () => {
  it('按 core 固定提示顺序分组，严重度取最强，refs 去重', () => {
    const hints = [
      hint('open_assumption', 'info', { refs: ['a-2'] }),
      hint('qa_unconfirmed', 'warning', { refs: ['q-1', 'q-1'] }),
      hint('qa_unconfirmed', 'blocking', { refs: ['q-2'], message: '第二条' }),
    ];
    const groups = groupPromiseHints({ hints });

    expect(PROMISE_HINT_ORDER[0]).toBe('expectation_missing');
    expect(groups.map((group) => group.code)).toEqual(['qa_unconfirmed', 'open_assumption']);
    expect(groups[0]).toMatchObject({
      hint: 'qa_unconfirmed',
      label: PROMISE_HINT_LABEL.qa_unconfirmed,
      severity: 'blocking',
      severityLabel: '阻塞',
      messages: ['qa_unconfirmed 说明', '第二条'],
      refs: ['q-1', 'q-2'],
      closeHints: ['qa_unconfirmed 关闭方式'],
    });
    expect(groupPromiseHints(hints).map((group) => group.code)).toEqual([
      'qa_unconfirmed',
      'open_assumption',
    ]);
    expect(groupPromiseHints([])).toEqual([]);
  });

  it('提示行保留 core 给出的严重度、说明、refs 与关闭方式', () => {
    const line = promiseHintLines([
      hint('goal_unmapped', 'warning', { refs: ['goal-1', 'goal-2'], message: '目标未映射' }),
    ]);
    expect(line).toEqual([
      '[提醒] 目标未映射：目标未映射（goal-1, goal-2） · 关闭：goal_unmapped 关闭方式',
    ]);
  });

  it('发现按 blocking → warning 分组，组内保持 core 顺序', () => {
    const findings = [
      finding('active_item_without_goal', 'warning', { entityId: 'item-w' }),
      finding('expectation_missing', 'blocking', { entityId: 'v-1' }),
      finding('unconfirmed_qa', 'warning', { entityId: 'qa-w' }),
    ];
    const groups = groupPromiseFindings(findings);

    expect(PROMISE_FINDING_SEVERITY_ORDER).toEqual(['blocking', 'warning']);
    expect(groups.map((group) => group.severity)).toEqual(['blocking', 'warning']);
    expect(groups[0]!.findings.map((entry) => entry.entityId)).toEqual(['v-1']);
    expect(groups[1]!.findings.map((entry) => entry.entityId)).toEqual(['item-w', 'qa-w']);
    expect(groupPromiseFindings([])).toEqual([]);
  });
});

describe('Q&A、空态与文案', () => {
  it('Q&A 状态与空答案显式展示', () => {
    expect(promiseQaStatusLabel(true)).toBe('已确认');
    expect(promiseQaStatusLabel(false)).toBe('讨论中（未确认）');
    expect(promiseQaAnswerText({ answer: '已结论' })).toBe('已结论');
    expect(promiseQaAnswerText({ answer: '   ' })).toBe('（暂未填写答案）');
  });

  it('版本活跃口径与终态一致，非活跃版本给出显式文案', () => {
    expect(promiseVersionActive('draft')).toBe(true);
    expect(promiseVersionActive('in_progress')).toBe(true);
    expect(promiseVersionActive('review')).toBe(true);
    expect(promiseVersionActive('paused')).toBe(true);
    expect(promiseVersionActive('completed')).toBe(false);
    expect(promiseVersionActive('cancelled')).toBe(false);
    expect(promiseInactiveVersionText('completed')).toContain('非活跃版本');
    expect(promiseInactiveVersionText('completed')).toContain('completed');
  });
});

describe('草案文本解析与截断', () => {
  it('空文本与非法 JSON 显式失败，合法 JSON 原样返回', () => {
    expect(parsePromiseDraftText('   ')).toMatchObject({ ok: false, kind: 'empty', length: 3 });

    const invalid = parsePromiseDraftText('{');
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(invalid.kind).toBe('json');
    expect(invalid.message).toContain('JSON 解析失败');

    expect(parsePromiseDraftText('{"versionId":"v1"}')).toEqual({
      ok: true,
      draft: { versionId: 'v1' },
      length: 18,
    });
  });

  it('超过上限保留开头并显式标记，非法上限直接拒绝', () => {
    expect(truncatePromiseText('abcdef', 4)).toEqual({
      text: 'abcd',
      truncated: true,
      originalLength: 6,
    });
    expect(truncatePromiseText('abc', 3)).toEqual({
      text: 'abc',
      truncated: false,
      originalLength: 3,
    });
    expect(() => truncatePromiseText('abc', 0)).toThrow('正整数');
    expect(() => truncatePromiseText('abc', 1.5)).toThrow('正整数');
  });

  it('长文本摘要与草案单行预览：保留完整值、压缩空白、超长加省略号', () => {
    expect(promiseTextPreview('short', 10)).toEqual({
      summary: 'short',
      full: 'short',
      truncated: false,
    });
    expect(promiseTextPreview('abcdefghij', 6)).toEqual({
      summary: 'abcde…',
      full: 'abcdefghij',
      truncated: true,
    });
    expect(promiseDraftPreviewText('  {\n  "versionId": "v1"\n}  ')).toBe(
      '{ "versionId": "v1" }',
    );
    expect(promiseDraftPreviewText('   ')).toBe('（未粘贴草案）');
    expect(promiseDraftPreviewText('abcdef', 4)).toBe('abcd…');
  });
});

const FIXED_START = '2026-12-01T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T2 承诺答辩', status: 'in_progress' },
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

function addVersion(svc: ProjectService, name: string, delivery: string): string {
  const id = createdId(
    svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name, type: 'version' },
    }),
  );
  svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  return id;
}

describe('与 core promise-review/v1 / buildPromiseProposalCommand 同源', () => {
  it('空版本给出显式空态：无对账 / 无 Q&A / 无记忆 / 无问询', () => {
    const svc = makeService();
    const versionId = addVersion(svc, 'V0', '尚未对账的交付');
    const review = buildPromiseReview(svc.state, versionId, {
      generatedAt: svc.state.project.updatedAt,
    });

    expect(review.version.status).toBe('missing');
    expect(promiseNoAlignmentText(review)).toContain('无对账记录');
    expect(promiseQaEmptyText(review)).toContain('暂无 Q&A');
    expect(promiseMemoryEmptyText(review)).toContain('暂无记忆');
    expect(promiseInquiryEmptyText(review)).toContain('没有未答问询');
    expect(promiseFindingEmptyText(review)).toBeNull();
    expect(promiseHintEmptyText(review)).toBeNull();
  });

  it('分组 / 摘要 / 草案合同直接反映 core 输出，且预演不修改 state', () => {
    const svc = makeService();
    const versionId = addVersion(svc, 'V1', '交付承诺答辩闭环');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId,
      expectation: '第一版预期',
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId,
      expectation: '让承诺可被回答问题',
      reason: '补充答辩边界',
    });

    const itemId = createdId(
      svc.dispatch({
        type: 'create_node',
        parentId: versionId,
        input: { name: '起草问题', status: 'in_progress' },
      }),
    );
    const mappedGoalId = svc.dispatch({
      type: 'create_goal',
      name: '承载第一子句',
      content: '承载第一子句的内容',
      scope: 'version',
      versionId,
      itemIds: [itemId],
    })[0]!.nodeId!;
    const unmappedGoalId = svc.dispatch({
      type: 'create_goal',
      name: '漂移目标',
      content: '漂移目标的内容',
      scope: 'version',
      versionId,
    })[0]!.nodeId!;
    svc.dispatch({
      type: 'record_alignment',
      versionId,
      promise: svc.state.versions[versionId]!.description,
      clauses: [
        { key: 'clause-1', text: '第一子句可验证', goalIds: [mappedGoalId] },
        { key: 'clause-2', text: '第二子句暂无目标', goalIds: [] },
      ],
      supportGoals: [],
      reason: '记录承诺映射',
    });
    const conclusion = svc.dispatch({
      type: 'record_conclusion',
      kind: 'note',
      text: '答辩只产出问题',
      scope: 'version',
      scopeId: versionId,
    });
    const memoryId = conclusion.find((event) => event.type === 'conclusion.recorded')?.payload[
      'conclusionId'
    ];
    if (typeof memoryId !== 'string') throw new Error('缺少 conclusion.recorded');
    const inquiryEvents = svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: versionId,
      question: '交付边界是否包括回滚？',
      options: [{ label: '包括' }, { label: '不包括' }],
      blocking: true,
    });
    const inquiryId = inquiryEvents.find((event) => event.type === 'inquiry.recorded')?.payload[
      'inquiryId'
    ];
    if (typeof inquiryId !== 'string') throw new Error('缺少 inquiry.recorded');

    const versionQa: BriefVersionQa[] = [
      {
        id: 'qa-confirmed',
        versionId,
        question: '已确认问题',
        answer: '已确认答案',
        relatedRef: mappedGoalId,
        confirmed: true,
        sortOrder: 2,
      },
      {
        id: 'qa-unconfirmed',
        versionId,
        question: '讨论中的问题',
        answer: '待定',
        confirmed: false,
        sortOrder: 1,
      },
      {
        id: 'qa-other-version',
        versionId: 'version_other',
        question: '别的版本',
        answer: '不应出现',
        confirmed: true,
        sortOrder: 0,
      },
    ];

    const review = buildPromiseReview(svc.state, versionId, {
      generatedAt: svc.state.project.updatedAt,
      versionQa,
    });

    expect(review.schemaVersion).toBe('promise-review/v1');
    expect(review.version.promise).toBe('交付承诺答辩闭环');
    expect(review.version.expectation).toBe('让承诺可被回答问题');
    expect(review.version.expectationRevisions).toHaveLength(1);
    expect(review.version.expectationRevisions[0]!.text).toBe('第一版预期');
    expect(review.version.clauses.map((clause) => clause.key)).toEqual([
      'clause-1',
      'clause-2',
    ]);
    expect(review.version.unmappedGoals.map((goal) => goal.id)).toContain(unmappedGoalId);
    expect(review.confirmedQa.map((entry) => entry.id)).toEqual(['qa-confirmed']);
    expect(review.unconfirmedQa.map((entry) => entry.id)).toEqual(['qa-unconfirmed']);
    expect(review.memory.entries.map((entry) => entry.id)).toContain(memoryId);
    expect(review.inquiries.entries.map((entry) => entry.id)).toContain(inquiryId);

    // 空态只在确实为空时出现；有数据时返回 null。
    expect(promiseNoAlignmentText(review)).toBeNull();
    expect(promiseQaEmptyText(review)).toBeNull();
    expect(promiseMemoryEmptyText(review)).toBeNull();
    expect(promiseInquiryEmptyText(review)).toBeNull();

    // 分组只按 core 固定顺序聚合，数量与 core 一致。
    const hintGroups = groupPromiseHints(review);
    const hintCodeSequence = hintGroups.flatMap((group) => group.hints.map((entry) => entry.code));
    expect(hintCodeSequence).toEqual(review.hints.map((entry) => entry.code));
    const findingGroups = groupPromiseFindings(review.findings);
    expect(findingGroups.flatMap((group) => group.findings)).toHaveLength(
      review.findings.length,
    );

    // 摘要数字全部来自 core 投影。
    const summary = promiseReviewSummaryLines(review);
    expect(summary).toContain(
      `${review.schemaVersion} · revision ${review.revision} · 生成于 ${review.generatedAt}`,
    );
    expect(summary.join('\n')).toContain(`子句 ${review.version.clauses.length} 条`);
    expect(summary.join('\n')).toContain('Q&A 已确认 1 条 / 讨论中 1 条');

    // 草案合同文案来自 review.draft，不在页面硬编码上限。
    const contract = promiseDraftContractLines(review.draft);
    expect(contract.join('\n')).toContain(review.draft.schemaVersion);
    expect(contract.join('\n')).toContain(`issues ${review.draft.limits.issues} 条`);
    expect(contract.join('\n')).toContain(review.draft.propose);

    // 草案 JSON → JSON 解析 → core parsePromiseDraft → 纯函数分组。
    const rawDraft = {
      schemaVersion: PROMISE_DRAFT_SCHEMA_VERSION,
      versionId,
      reason: '从反面复核版本承诺',
      issues: [
        {
          kind: 'promise',
          claim: '承诺里的「闭环」可能指两种范围',
          question: '这一版的闭环是否包含所有问询回答？',
          options: [{ label: '包含' }, { label: '不包含' }],
          recommendationIndex: 1,
          blocking: true,
        },
      ],
    };
    const parsedText = parsePromiseDraftText(JSON.stringify(rawDraft));
    expect(parsedText.ok).toBe(true);
    if (!parsedText.ok) return;
    const parsedDraft = parsePromiseDraft(parsedText.draft);
    expect(parsedDraft.versionId).toBe(versionId);
    expect(groupPromiseIssues(parsedDraft.issues).map((group) => group.kind)).toEqual([
      'promise',
    ]);

    // 预演直接调用 core buildPromiseProposalCommand：返回唯一 record_proposal，且不改 state。
    const before = JSON.stringify(svc.state);
    const preview = buildPromiseProposalCommand(
      svc.state,
      { draft: parsedText.draft, proposalId: 'proposal:web-test', versionQa },
      createSystemContext({
        ids: createSequentialIds(900),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      }),
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.command.type).toBe('record_proposal');
    expect(preview.commands).toHaveLength(1);
    expect(preview.commands[0]!.type).toBe('record_inquiry');
    expect(preview.findings).toEqual([]);
    expect(JSON.stringify(svc.state)).toBe(before);

    const previewSummary = promiseProposalSummaryLines(preview);
    expect(previewSummary[0]).toContain('可记录');
    expect(previewSummary[0]).toContain('proposal:web-test');
    expect(previewSummary.join('\n')).toContain(
      `基线 revision ${preview.baselineRevision} · 版本 ${versionId} · issue 1 条`,
    );
  });
});
