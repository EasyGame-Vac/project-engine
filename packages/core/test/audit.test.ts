import { describe, expect, it } from 'vitest';
import {
  AUDIT_ASSESSMENT_LIMIT,
  AUDIT_CONTEXT_SCHEMA_VERSION,
  AUDIT_DRAFT_SCHEMA_VERSION,
  AUDIT_HINT_CODES,
  AUDIT_NOTE_LIMIT,
  ProjectService,
  buildAuditContext,
  buildAuditProposalCommand,
  capAuditDiff,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseAuditDraft,
  projectChanges,
  projectFindings,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

/** 确定性命令上下文：同一输入重复构建得到同一提案。 */
function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'audit-propose', type: 'agent' },
  });
}

interface RichItem {
  svc: ProjectService;
  versionId: string;
  itemId: string;
  criterionId: string;
  optionalCriterionId: string;
  evidenceId: string;
  changeId: string;
  commit: string;
}

/** 带版本、承诺、对账子句、必要 / 可选条件、证据、检查与改动的事项。 */
function richItem(): RichItem {
  const svc = makeService('核对项目');
  const versionId = addNode(svc, svc.rootId, 'V1.0', { type: 'version' });
  svc.dispatch({ type: 'update_node', nodeId: versionId, patch: { goal: '交付核对上下文' } });
  svc.dispatch({
    type: 'set_version_expectation',
    versionId,
    expectation: '先完成核对闭环',
  });
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: svc.state.versions[versionId]!.description,
    clauses: [{ key: 'clause-1', text: '第一条对账子句', goalIds: [] }],
    supportGoals: [],
    reason: '核对版本交付',
  });

  const itemId = addNode(svc, versionId, '登录');
  svc.dispatch({
    type: 'add_criterion',
    nodeId: itemId,
    description: '可以登录',
    required: true,
  });
  svc.dispatch({
    type: 'add_criterion',
    nodeId: itemId,
    description: '可选提示',
    required: false,
  });
  const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
  const optionalCriterionId = svc.state.items[itemId]!.criteria[1]!.id;
  const evidenceEvents = svc.dispatch({
    type: 'submit_evidence',
    nodeId: itemId,
    uri: 'file:///login.test',
    description: '登录测试',
    criterionIds: [criterionId],
  });
  const evidenceId = evidenceEvents
    .map((event) => event.payload['evidenceId'])
    .find((id): id is string => typeof id === 'string')!;
  svc.dispatch({
    type: 'record_check',
    nodeId: itemId,
    criterionId,
    command: 'pnpm test login',
    exitCode: 0,
    output: 'ok: 3 passed',
  });
  svc.dispatch({
    type: 'record_change',
    itemId,
    commit: 'abcdef1',
    summary: '实现登录',
    files: [{ path: 'src/login.ts', status: 'modified', additions: 3, deletions: 1 }],
  });
  const changeId = projectChanges(svc.state).find((change) => change.itemId === itemId)!.changeId;
  return {
    svc,
    versionId,
    itemId,
    criterionId,
    optionalCriterionId,
    evidenceId,
    changeId,
    commit: 'abcdef1',
  };
}

function validDraft(itemId: string, overrides: Record<string, unknown> = {}) {
  return {
    item: itemId,
    reason: '核对登录条件',
    verdict: 'approve',
    assessments: [{ criterionId: 'criterion_placeholder', verdict: 'supported', note: '证据充分' }],
    ...overrides,
  };
}

/** 取出提案内嵌命令并按 plan 上下文应用，模拟 plan approve + plan apply。 */
function applyProposal(service: ProjectService, proposalId: string): ProjectService {
  const record = service.state.events
    .filter((event) => event.type === 'plan.proposed')
    .map((event) => event.payload as Record<string, unknown>)
    .find((payload) => payload['proposalId'] === proposalId);
  if (record === undefined) throw new Error(`提案不存在：${proposalId}`);
  const commands = record['commands'] as Command[];
  const applied = new ProjectService(service.state, {
    context: {
      ids: createSequentialIds(5000),
      clock: createSteppingClock(FIXED_START),
      actor: { id: 'plan-apply', type: 'agent' },
      plan: { id: String(record['planId']), reason: String(record['reason']) },
    },
  });
  for (const command of commands) applied.dispatch(command);
  return applied;
}

describe('核对上下文 audit-context/v1', () => {
  it('组合 brief / review / checks / changes / findings / alignment：同一 revision 输出确定且不产生事件', () => {
    const { svc, itemId, criterionId, evidenceId, commit } = richItem();
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const options = {
      generatedAt: svc.state.project.updatedAt,
      artifacts: { [commit]: capAuditDiff('diff --git a/src/login.ts\n+ok\n', 100) },
    };
    const first = buildAuditContext(svc.state, itemId, options);
    const second = buildAuditContext(svc.state, '登录', options);

    expect(second).toEqual(first);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);

    expect(first.schemaVersion).toBe(AUDIT_CONTEXT_SCHEMA_VERSION);
    expect(first.projectId).toBe(svc.state.project.id);
    expect(first.revision).toBe(svc.state.project.revision);
    expect(first.item.target.id).toBe(itemId);
    expect(first.item.target.name).toBe('登录');
    expect(first.version).not.toBeNull();
    expect(first.version!.commitment?.current).toBe('先完成核对闭环');
    expect(first.version!.clauses.map((clause) => clause.key)).toEqual(['clause-1']);

    // 只投影必要条件；每条带证据元信息、最新检查（含输出尾部）与可证伪提示。
    expect(first.criteria.map((criterion) => criterion.id)).toEqual([criterionId]);
    const criterion = first.criteria[0]!;
    expect(criterion.evidence.map((entry) => entry.id)).toEqual([evidenceId]);
    expect(criterion.check.outcome).toBe('pass');
    expect(criterion.check.output).toBe('ok: 3 passed');
    expect(criterion.check.revision).not.toBeNull();
    expect(criterion.falsification).not.toBeNull();
    expect(criterion.changeIds).toHaveLength(1);

    expect(first.changes).toHaveLength(1);
    expect(first.changes[0]!.artifact).toMatchObject({ truncated: false });
    expect(first.artifacts).toEqual({ total: 1, available: 1, unavailable: 0, truncated: 0 });
    expect(first.draft.schemaVersion).toBe(AUDIT_DRAFT_SCHEMA_VERSION);
    expect(first.boundary.readOnly).toBe(true);
    expect(first.boundary.writes).toEqual([]);
    expect(first.boundary.conclusion).toContain('核对是输入');
  });

  it('工件注入与不可用：缺失的 commit 显式标注原因，capAuditDiff 截断可解释', () => {
    const { svc, itemId, commit } = richItem();
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'abcdef2',
      summary: '补充样式',
      files: [{ path: 'src/login.css', status: 'added' }],
    });
    const context = buildAuditContext(svc.state, itemId, {
      generatedAt: svc.state.project.updatedAt,
      artifacts: {
        [commit]: capAuditDiff('0123456789', 4),
        // abcdef2 未注入
      },
    });
    const byCommit = new Map(context.changes.map((change) => [change.commit, change.artifact]));
    expect(byCommit.get(commit)).toEqual({
      text: '0123',
      truncated: true,
      originalLength: 10,
      keptLength: 4,
    });
    const missing = byCommit.get('abcdef2');
    expect(missing).toBeDefined();
    expect('unavailable' in missing!).toBe(true);
    if ('unavailable' in missing!) expect(missing.unavailable).toContain('未注入');
    expect(context.artifacts).toEqual({ total: 2, available: 1, unavailable: 1, truncated: 1 });

    expect(capAuditDiff('abc', 3)).toEqual({
      text: 'abc',
      truncated: false,
      originalLength: 3,
      keptLength: 3,
    });
    expect(catchDomainError(() => capAuditDiff('abc', 0)).code).toBe('INVALID_ARGUMENT');
    expect(catchDomainError(() => capAuditDiff('abc', 1.5)).code).toBe('INVALID_ARGUMENT');
  });

  it('每提交与总量预算：逐个扣减，截断显式，注入时的原长不丢', () => {
    const { svc, itemId, commit } = richItem();
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'abcdef2',
      summary: '补充样式',
      files: [{ path: 'src/login.css', status: 'added' }],
    });
    const context = buildAuditContext(svc.state, itemId, {
      generatedAt: svc.state.project.updatedAt,
      artifacts: {
        [commit]: capAuditDiff('0123456789', 100),
        abcdef2: capAuditDiff('abcdefghij', 100),
      },
      diffBudget: { commitLimit: 4, totalLimit: 6 },
    });

    // 改动最新在前：abcdef2 先拿 4，余 2 再给 commit。
    expect(context.changes.map((change) => change.commit)).toEqual(['abcdef2', commit]);
    expect(context.changes[0]!.artifact).toEqual({
      text: 'abcd',
      truncated: true,
      originalLength: 10,
      keptLength: 4,
    });
    expect(context.changes[1]!.artifact).toEqual({
      text: '01',
      truncated: true,
      originalLength: 10,
      keptLength: 2,
    });
    expect(context.artifacts).toEqual({ total: 2, available: 2, unavailable: 0, truncated: 2 });

    expect(
      catchDomainError(() =>
        buildAuditContext(svc.state, itemId, {
          generatedAt: svc.state.project.updatedAt,
          diffBudget: { commitLimit: 0 },
        }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
  });

  it('hints 固定 code 顺序，每条 heuristic: true 且带 closeHint；只读不改门禁', () => {
    const { svc, itemId, criterionId } = richItem();

    // 没有证据、没有检查的条件。
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '空条件', required: true });
    const bareCriterionId = svc.state.items[itemId]!.criteria[2]!.id;

    // 检查失败的条件。
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '失败检查', required: true });
    const failedCriterionId = svc.state.items[itemId]!.criteria[3]!.id;
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId: failedCriterionId,
      command: 'pnpm test failed',
      exitCode: 1,
      output: '1 failed',
    });

    // 检查后条件口径变化：检查结论变为过期。
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '过期检查', required: true });
    const staleCriterionId = svc.state.items[itemId]!.criteria[4]!.id;
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId: staleCriterionId,
      command: 'pnpm test stale',
      exitCode: 0,
      output: 'ok',
    });
    svc.dispatch({
      type: 'update_criterion',
      nodeId: itemId,
      criterionId: staleCriterionId,
      description: '过期检查（口径已变）',
    });

    // 已落库的 pass 发现没有任何事实引用。
    svc.dispatch({
      type: 'record_review',
      itemId,
      verdict: 'approve',
      reason: '通过但没有引用',
      findings: [{ criterionId, status: 'pass', kind: 'other', note: '口头通过' }],
    });

    // 第二个改动没有注入 diff 工件。
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: 'abcdef2',
      summary: '补充样式',
      files: [{ path: 'src/login.css', status: 'added' }],
    });

    const before = JSON.stringify(svc.state);
    const context = buildAuditContext(svc.state, itemId, {
      generatedAt: svc.state.project.updatedAt,
    });
    expect(JSON.stringify(svc.state)).toBe(before);

    expect(context.hints.map((hint) => hint.code)).toEqual([...AUDIT_HINT_CODES]);
    for (const hint of context.hints) {
      expect(hint.heuristic).toBe(true);
      expect(hint.closeHint.length).toBeGreaterThan(0);
      expect(hint.refs.length).toBeGreaterThan(0);
    }
    expect(context.hints.find((hint) => hint.code === 'no_evidence')!.refs).toContain(
      bareCriterionId,
    );
    expect(context.hints.find((hint) => hint.code === 'check_failed')!.refs).toEqual([
      failedCriterionId,
    ]);
    expect(context.hints.find((hint) => hint.code === 'check_stale')!.refs).toEqual([
      staleCriterionId,
    ]);
    expect(context.hints.find((hint) => hint.code === 'diff_unavailable')!.refs).toEqual([
      'abcdef1',
      'abcdef2',
    ]);
    expect(
      context.hints.find((hint) => hint.code === 'supported_without_citation')!.refs[0],
    ).toContain(':');
  });
});

describe('核对草案 audit-draft/v1', () => {
  it('解析合法草案：字段去空白、引用去空白、可选字段保留', () => {
    const draft = parseAuditDraft({
      item: '  登录  ',
      reason: '  核对登录条件  ',
      verdict: 'reject',
      intent: '  补充证据  ',
      baselineRevision: 3,
      proposalId: ' proposal:1 ',
      planId: ' plan:1 ',
      assessments: [
        {
          criterionId: ' criterion_1 ',
          verdict: 'contradicted',
          kind: 'counterexample',
          note: '  存在反例  ',
          evidenceIds: [' evidence_1 '],
          changeIds: [' change-1 '],
          checkRevision: 2,
        },
      ],
    });
    expect(draft.item).toBe('登录');
    expect(draft.reason).toBe('核对登录条件');
    expect(draft.intent).toBe('补充证据');
    expect(draft.proposalId).toBe('proposal:1');
    expect(draft.planId).toBe('plan:1');
    expect(draft.baselineRevision).toBe(3);
    expect(draft.assessments[0]).toEqual({
      criterionId: 'criterion_1',
      verdict: 'contradicted',
      kind: 'counterexample',
      note: '存在反例',
      evidenceIds: ['evidence_1'],
      changeIds: ['change-1'],
      checkRevision: 2,
    });
  });

  it('未知字段 / 空评估 / 超上限 / note 长度 / kind 必填 / 结论一致性都是稳定错误', () => {
    const parse = (draft: unknown) => catchDomainError(() => parseAuditDraft(draft));
    const base = {
      item: 'item_1',
      reason: '核对',
      verdict: 'approve',
      assessments: [{ criterionId: 'c1', verdict: 'supported', note: 'ok' }],
    };

    expect(parse({ ...base, extra: 1 }).message).toContain('未知字段');
    expect(
      parse({ ...base, assessments: [{ ...base.assessments[0], extra: 1 }] }).message,
    ).toContain('未知字段');
    expect(parse({ ...base, assessments: [] }).message).toContain('至少 1 条');
    expect(
      parse({
        ...base,
        assessments: Array.from({ length: AUDIT_ASSESSMENT_LIMIT + 1 }, (_, index) => ({
          criterionId: `c${index}`,
          verdict: 'supported',
          note: 'ok',
        })),
      }).message,
    ).toContain(`不能超过 ${AUDIT_ASSESSMENT_LIMIT}`);
    expect(
      parse({ ...base, assessments: [{ criterionId: 'c1', verdict: 'supported', note: '  ' }] })
        .message,
    ).toContain('不能为空');
    expect(
      parse({
        ...base,
        assessments: [
          { criterionId: 'c1', verdict: 'supported', note: 'x'.repeat(AUDIT_NOTE_LIMIT + 1) },
        ],
      }).message,
    ).toContain('不能超过');
    expect(
      parse({
        ...base,
        assessments: [{ criterionId: 'c1', verdict: 'contradicted', note: '反例' }],
      }).message,
    ).toContain('必须给出 kind');
    expect(
      parse({
        ...base,
        assessments: [
          { criterionId: 'c1', verdict: 'contradicted', kind: 'other', note: '反例' },
        ],
      }).message,
    ).toContain('approve 不能携带 contradicted');
    expect(
      parse({
        ...base,
        verdict: 'reject',
        assessments: [{ criterionId: 'c1', verdict: 'supported', note: 'ok' }],
      }).message,
    ).toContain('至少要有一条非 supported');
    expect(
      parse({
        ...base,
        assessments: [
          { criterionId: 'c1', verdict: 'supported', note: 'a' },
          { criterionId: ' c1 ', verdict: 'weak', note: 'b' },
        ],
      }).code,
    ).toBe('DUPLICATE');
    expect(
      parse({
        ...base,
        assessments: [
          {
            criterionId: 'c1',
            verdict: 'supported',
            note: 'a',
            evidenceIds: ['e1', 'e2'],
          },
        ],
      }).message,
    ).toContain('最多 1 个');
    expect(
      parse({
        ...base,
        assessments: [{ criterionId: 'c1', verdict: 'supported', note: 'a', evidenceIds: [] }],
      }).message,
    ).toContain('不能为空数组');
    expect(
      parse({
        ...base,
        assessments: [
          { criterionId: 'c1', verdict: 'supported', note: 'a', checkRevision: -1 },
        ],
      }).message,
    ).toContain('非负整数');
  });
});

describe('核对提案 audit propose', () => {
  it('合法草案只落一条 record_proposal：批准前事项 / 条件 / 其余实体零变化', () => {
    const { svc, itemId, criterionId, evidenceId } = richItem();
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const built = buildAuditProposalCommand(
      svc.state,
      {
        draft: validDraft(itemId, {
          assessments: [
            { criterionId, verdict: 'supported', note: '证据充分', evidenceIds: [evidenceId] },
          ],
        }),
        proposalId: 'proposal:1',
      },
      context(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案可记录');
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands).toHaveLength(1);
    expect(built.reviewCommand.type).toBe('record_review');
    expect(built.itemId).toBe(itemId);
    // 构建是纯函数：不改 state。
    expect(JSON.stringify(svc.state)).toBe(before);

    const events = svc.dispatch(built.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.state.events.length).toBe(eventsBefore + 1);
    expect(svc.state.items[itemId]!.criteria.map((entry) => entry.id)).toEqual([
      criterionId,
      svc.state.items[itemId]!.criteria[1]!.id,
    ]);
    expect(projectFindings(svc.state)).toEqual([]);
  });

  it('plan approve + plan apply 后追加 review.recorded，非 supported 评估成为可读发现并带引用', () => {
    const { svc, itemId, criterionId, evidenceId, changeId } = richItem();
    const checkRevision = buildAuditContext(svc.state, itemId, {
      generatedAt: svc.state.project.updatedAt,
    }).criteria[0]!.check.revision!;
    const built = buildAuditProposalCommand(
      svc.state,
      {
        draft: validDraft(itemId, {
          verdict: 'reject',
          assessments: [
            {
              criterionId,
              verdict: 'weak',
              kind: 'evidence',
              note: '证据较弱',
              evidenceIds: [evidenceId],
              changeIds: [changeId],
              checkRevision,
            },
          ],
        }),
        proposalId: 'proposal:2',
      },
      context(),
    );
    if (!built.ok) throw new Error('期望提案可记录');
    svc.dispatch(built.command);
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:2',
      decision: 'approve',
    });
    const applied = applyProposal(svc, 'proposal:2');
    const reviewEvents = applied.state.events.filter((event) => event.type === 'review.recorded');
    expect(reviewEvents).toHaveLength(1);

    const findings = projectFindings(applied.state).filter(
      (finding) => finding.itemId === itemId,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]!.findingStatus).toBe('concern');
    expect(findings[0]!.criterionId).toBe(criterionId);
    expect(findings[0]!.evidenceId).toBe(evidenceId);
    expect(findings[0]!.changeId).toBe(changeId);
    expect(findings[0]!.status).toBe('open');
  });

  it('contradicted 映射为 fail，unverifiable 映射为 blocked（必要条件时 approve 拒绝）', () => {
    const { svc, itemId, criterionId } = richItem();
    const rejectDraft = validDraft(itemId, {
      verdict: 'reject',
      assessments: [
        { criterionId, verdict: 'contradicted', kind: 'counterexample', note: '有反例' },
      ],
    });
    const built = buildAuditProposalCommand(
      svc.state,
      { draft: rejectDraft, proposalId: 'proposal:3' },
      context(),
    );
    if (!built.ok) throw new Error('期望提案可记录');
    expect(built.reviewCommand.findings?.[0]?.status).toBe('fail');

    const error = catchDomainError(() =>
      buildAuditProposalCommand(
        svc.state,
        {
          draft: validDraft(itemId, {
            assessments: [{ criterionId, verdict: 'unverifiable', note: '无法判断' }],
          }),
          proposalId: 'proposal:4',
        },
        context(),
      ),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('unverifiable');
  });

  it('未知条件 / 重复条件 / 未知证据 / 证据不属该条件 / 未知改动都是稳定错误且不落库', () => {
    const { svc, itemId, criterionId, optionalCriterionId, evidenceId } = richItem();
    const eventsBefore = svc.state.events.length;
    const build = (draft: unknown, proposalId: string) =>
      catchDomainError(() =>
        buildAuditProposalCommand(svc.state, { draft, proposalId }, context()),
      );

    expect(
      build(
        validDraft(itemId, {
          assessments: [{ criterionId: 'criterion_missing', verdict: 'supported', note: 'x' }],
        }),
        'p:1',
      ).code,
    ).toBe('NODE_NOT_FOUND');
    expect(
      build(
        validDraft(itemId, {
          assessments: [
            { criterionId, verdict: 'supported', note: 'a' },
            { criterionId, verdict: 'weak', note: 'b' },
          ],
        }),
        'p:2',
      ).code,
    ).toBe('DUPLICATE');
    expect(
      build(
        validDraft(itemId, {
          assessments: [
            {
              criterionId,
              verdict: 'supported',
              note: 'a',
              evidenceIds: ['evidence_missing'],
            },
          ],
        }),
        'p:3',
      ).code,
    ).toBe('NODE_NOT_FOUND');
    expect(
      build(
        validDraft(itemId, {
          assessments: [
            {
              criterionId: optionalCriterionId,
              verdict: 'supported',
              note: 'a',
              evidenceIds: [evidenceId],
            },
          ],
        }),
        'p:4',
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      build(
        validDraft(itemId, {
          assessments: [
            { criterionId, verdict: 'supported', note: 'a', changeIds: ['change_missing'] },
          ],
        }),
        'p:5',
      ).code,
    ).toBe('NODE_NOT_FOUND');
    expect(svc.state.events.length).toBe(eventsBefore);
  });

  it('supported 在存在可引用事实时必须引用；拒绝稳定且不落库', () => {
    const { svc, itemId, criterionId, evidenceId } = richItem();
    const eventsBefore = svc.state.events.length;

    const uncited = catchDomainError(() =>
      buildAuditProposalCommand(
        svc.state,
        {
          draft: validDraft(itemId, {
            assessments: [{ criterionId, verdict: 'supported', note: '看起来没问题' }],
          }),
          proposalId: 'p:uncited',
        },
        context(),
      ),
    );
    expect(uncited.code).toBe('INVALID_ARGUMENT');
    expect(uncited.message).toContain('必须引用至少一个事实');
    expect(uncited.details['criterionId']).toBe(criterionId);
    expect(svc.state.events.length).toBe(eventsBefore);

    const cited = buildAuditProposalCommand(
      svc.state,
      {
        draft: validDraft(itemId, {
          assessments: [
            { criterionId, verdict: 'supported', note: '证据充分', evidenceIds: [evidenceId] },
          ],
        }),
        proposalId: 'p:cited',
      },
      context(),
    );
    expect(cited.ok).toBe(true);
    expect(svc.state.events.length).toBe(eventsBefore);
  });

  it('checkRevision 必须是最新检查；过期基线返回 VERSION_CONFLICT 且不落库', () => {
    const { svc, itemId, criterionId, evidenceId } = richItem();
    const eventsBefore = svc.state.events.length;
    const check = buildAuditContext(svc.state, itemId, {
      generatedAt: svc.state.project.updatedAt,
    }).criteria[0]!.check;

    const staleCheck = catchDomainError(() =>
      buildAuditProposalCommand(
        svc.state,
        {
          draft: validDraft(itemId, {
            assessments: [
              {
                criterionId,
                verdict: 'supported',
                note: 'a',
                checkRevision: check.revision! - 1,
              },
            ],
          }),
          proposalId: 'p:6',
        },
        context(),
      ),
    );
    expect(staleCheck.code).toBe('INVALID_ARGUMENT');
    expect(staleCheck.details['latestCheckRevision']).toBe(check.revision);

    const staleBaseline = catchDomainError(() =>
      buildAuditProposalCommand(
        svc.state,
        {
          draft: validDraft(itemId, {
            baselineRevision: svc.state.project.revision - 1,
            assessments: [
              { criterionId, verdict: 'supported', note: 'a', evidenceIds: [evidenceId] },
            ],
          }),
          proposalId: 'p:7',
        },
        context(),
      ),
    );
    expect(staleBaseline.code).toBe('VERSION_CONFLICT');
    expect(staleBaseline.details['baselineRevision']).toBe(svc.state.project.revision - 1);
    expect(staleBaseline.details['currentRevision']).toBe(svc.state.project.revision);
    expect(svc.state.events.length).toBe(eventsBefore);
  });

  it('草案 proposalId 优先于调用方 id；两者都没有时拒绝', () => {
    const { svc, itemId, criterionId, evidenceId } = richItem();
    const draft = validDraft(itemId, {
      assessments: [
        { criterionId, verdict: 'supported', note: 'a', evidenceIds: [evidenceId] },
      ],
    });
    const built = buildAuditProposalCommand(
      svc.state,
      { draft: { ...draft, proposalId: 'proposal:from-draft' }, proposalId: 'proposal:from-caller' },
      context(),
    );
    expect(built.proposalId).toBe('proposal:from-draft');

    const error = catchDomainError(() =>
      buildAuditProposalCommand(svc.state, { draft }, context()),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('缺少提案 id');
  });
});
