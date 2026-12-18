import { describe, expect, it } from 'vitest';
import {
  LEARN_CONTEXT_SCHEMA_VERSION,
  LEARN_DRAFT_OPERATION_LIMIT,
  LEARN_DRAFT_SCHEMA_VERSION,
  LEARN_SECTION_KEYS,
  ProjectService,
  buildInquiries,
  buildLearnContext,
  buildLearnProposalCommand,
  buildProjectMemory,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  findExpectation,
  learnDraftCommands,
  parseLearnDraft,
  requirementEntriesOfVersion,
  type Command,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function context() {
  return createSystemContext({
    ids: createSequentialIds(1000),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'learn-propose', type: 'agent' },
  });
}

function addVersion(svc: ProjectService, name: string, delivery = ''): string {
  const id = addNode(svc, svc.rootId, name, { type: 'version' });
  if (delivery.length > 0) {
    svc.dispatch({ type: 'update_node', nodeId: id, patch: { goal: delivery } });
  }
  return id;
}

function addItem(svc: ProjectService, parentId: string, name: string): string {
  return addNode(svc, parentId, name);
}

/** 取出提案内嵌命令并按 plan 上下文应用，模拟人 plan approve + plan apply。 */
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

function draft(
  fromVersion: string,
  toVersion: string,
  baseRevision: number,
  operations: unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: LEARN_DRAFT_SCHEMA_VERSION,
    fromVersion,
    toVersion,
    baseRevision,
    reason: '把交付证据变成下一版输入',
    operations,
    ...overrides,
  };
}

describe('学习上下文 learn-context/v1', () => {
  it('固定字段、九节固定顺序、目标未指定时为 null 且只列候选', () => {
    const svc = makeService('学习项目');
    const v1 = addVersion(svc, 'V1.0', '玩家可以完成一局');
    const v2 = addVersion(svc, 'V2.0', '玩家可以重开一局');

    const learn = buildLearnContext(svc.state, { generatedAt: GENERATED_AT, version: v1 });

    expect(learn.schemaVersion).toBe(LEARN_CONTEXT_SCHEMA_VERSION);
    expect(Object.keys(learn).sort()).toEqual(
      [
        'candidates',
        'contract',
        'counts',
        'facts',
        'generatedAt',
        'hints',
        'projectRevision',
        'schemaVersion',
        'sections',
        'source',
        'target',
        'truncation',
      ].sort(),
    );
    expect(learn.projectRevision).toBe(svc.revision);
    expect(learn.source.versionId).toBe(v1);
    expect(learn.source.name).toBe('V1.0');
    expect(learn.source.delivery.decision).toBeNull();
    expect(learn.source.delivery.revision).toBeNull();
    expect(learn.target).toBeNull();
    const candidateIds = learn.candidates.map((entry) => entry.versionId);
    expect(candidateIds).toContain(v2);
    expect(candidateIds).not.toContain(v1);
    expect(learn.sections.map((section) => section.key)).toEqual([...LEARN_SECTION_KEYS]);
    expect(learn.sections.map((section) => section.key)).toEqual([
      'delivery',
      'debts',
      'promise',
      'experience',
      'findings',
      'inquiries',
      'requirements',
      'memory',
      'checks',
    ]);
    expect(learn.contract.schemaVersion).toBe(LEARN_DRAFT_SCHEMA_VERSION);
    expect(learn.hints.every((entry) => entry.heuristic === true)).toBe(true);
  });

  it('source 给出交付裁决 / 版本预期与修订数；指定 --to 时才有 target', () => {
    const svc = makeService('学习摘要');
    const v1 = addVersion(svc, 'V1.0', '玩家可以完成一局');
    const v2 = addVersion(svc, 'V2.0', '玩家可以重开一局');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: v1,
      expectation: '一局可以完整走通',
      reason: '初版承诺',
    });
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: v1,
      expectation: '一局可以完整走通且可重开',
      reason: '补充重开',
    });
    svc.dispatch({
      type: 'record_delivery',
      versionId: v1,
      decision: 'ship',
      reason: '人工确认交付',
    });

    const learn = buildLearnContext(svc.state, {
      generatedAt: GENERATED_AT,
      version: v1,
      to: 'V2.0',
    });

    expect(learn.source.delivery.decision).toBe('ship');
    expect(learn.source.delivery.reason).toBe('人工确认交付');
    expect(learn.source.delivery.revision).toBe(svc.revision);
    expect(learn.source.expectation).toBe('一局可以完整走通且可重开');
    expect(learn.source.expectationRevisions).toBe(2);
    expect(learn.target).toEqual({
      versionId: v2,
      name: 'V2.0',
      status: svc.state.versions[v2]!.status,
      expectation: null,
      expectationRevisions: 0,
    });
    const candidateIds = learn.candidates.map((entry) => entry.versionId);
    expect(candidateIds).toContain(v2);
    expect(candidateIds).not.toContain(v1);
  });

  it('每节独立上限，显式给出 truncated / originalLength / keptLength 与 unknown', () => {
    const svc = makeService('截断项目');
    const version = addVersion(svc, 'V1.0', '玩家可以完成一局');
    const item = addItem(svc, version, '登录');
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '可以登录', required: true });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '可以登出', required: false });
    const criteria = svc.state.items[item]!.criteria;
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: criteria[0]!.id,
      command: 'pnpm test login',
      exitCode: 1,
    });

    const learn = buildLearnContext(svc.state, {
      generatedAt: GENERATED_AT,
      version,
      limits: { checks: 1 },
    });

    const checks = learn.sections.find((section) => section.key === 'checks')!;
    expect(checks.limit).toBe(1);
    expect(checks.originalLength).toBe(2);
    expect(checks.keptLength).toBe(1);
    expect(checks.truncated).toBe(true);
    expect(checks.unknown).toBe(1);
    expect(learn.truncation.checks).toMatchObject({
      limit: 1,
      originalLength: 2,
      keptLength: 1,
      truncated: true,
      unknown: 1,
    });
    expect(learn.counts.checks).toEqual({ total: 2, kept: 1, unknown: 1 });
    expect(learn.facts.filter((fact) => fact.section === 'checks')).toHaveLength(1);

    // 未裁决的交付是 unknown，不是 0。
    const delivery = learn.sections.find((section) => section.key === 'delivery')!;
    expect(delivery.unknown).toBe(1);
    expect(
      learn.facts.find((fact) => fact.ref === `delivery:${version}:decision`)!.unknown,
    ).toBe(true);
    expect(
      learn.facts.find((fact) => fact.ref === `delivery:${version}:decision`)!.label,
    ).toBe('unknown');
  });

  it('facts[].ref 是稳定事实 id，覆盖既有投影', () => {
    const svc = makeService('事实项目');
    const version = addVersion(svc, 'V1.0', '玩家可以完成一局');
    const item = addItem(svc, version, '登录');
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '可以登录', required: true });
    const criterion = svc.state.items[item]!.criteria[0]!;
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: criterion.id,
      command: 'pnpm test login',
      exitCode: 0,
    });
    const requirementId = svc.dispatch({
      type: 'record_requirement',
      versionId: version,
      kind: 'problem',
      text: '登录不可用',
      reason: '体验发现',
    })[0]!.payload['requirementId'] as string;
    const conclusionId = svc.dispatch({
      type: 'record_conclusion',
      kind: 'decision',
      text: '先修登录',
      scope: 'version',
      scopeId: version,
      reason: '结论',
    })[0]!.payload['conclusionId'] as string;
    const inquiryId = svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: version,
      question: '登录窗口多长？',
      options: [{ label: '一分钟' }, { label: '五分钟', tradeoff: '更宽容' }],
      blocking: true,
    })[0]!.payload['inquiryId'] as string;
    svc.dispatch({
      type: 'record_experience',
      versionId: version,
      scenarioKey: 'login-ok',
      title: '正常登录',
      expectation: '可以登录',
      description: '输入正确密码',
      outcome: 'pass',
      reason: '实测通过',
    });

    const learn = buildLearnContext(svc.state, { generatedAt: GENERATED_AT, version });
    const refs = new Set(learn.facts.map((fact) => fact.ref));

    expect(refs.has(`delivery:${version}:decision`)).toBe(true);
    expect(refs.has(`delivery:${version}:expectation`)).toBe(true);
    expect(refs.has(`promise:delivery`)).toBe(true);
    expect(refs.has('experience:login-ok')).toBe(true);
    expect(refs.has(`requirement:${requirementId}`)).toBe(true);
    expect(refs.has(`memory:${conclusionId}`)).toBe(true);
    expect(refs.has(`inquiry:${inquiryId}`)).toBe(true);
    expect(refs.has(`check:${item}:${criterion.id}`)).toBe(true);
    expect(new Set(learn.facts.map((fact) => fact.ref)).size).toBe(learn.facts.length);
  });

  it('只读：同一输入重复构建完全一致，不推进 revision', () => {
    const svc = makeService('只读项目');
    const version = addVersion(svc, 'V1.0', '玩家可以完成一局');
    const revision = svc.revision;
    const first = buildLearnContext(svc.state, { generatedAt: GENERATED_AT, version });
    const second = buildLearnContext(svc.state, { generatedAt: GENERATED_AT, version });
    expect(second).toEqual(first);
    expect(svc.revision).toBe(revision);
  });
});

describe('学习草案 learn-draft/v1', () => {
  it('四类操作解析成既有命令字段，目标版本由 toVersion 提供', () => {
    const parsed = parseLearnDraft({
      schemaVersion: LEARN_DRAFT_SCHEMA_VERSION,
      fromVersion: 'v1',
      toVersion: 'v2',
      baseRevision: 7,
      reason: '下一版输入',
      operations: [
        { type: 'set_version_expectation', expectation: '可回滚' },
        {
          type: 'record_requirement',
          kind: 'assumption',
          text: '回滚脚本可用',
          falsify: '回滚失败',
          refs: ['delivery:v1:decision'],
        },
        {
          type: 'record_conclusion',
          kind: 'decision',
          text: '先做回滚',
          scope: 'version',
          scopeId: 'v2',
        },
        {
          type: 'record_inquiry',
          scope: 'project',
          question: '回滚窗口多长？',
          options: [{ label: '一小时' }],
          blocking: false,
        },
      ],
    });

    expect(parsed.operations.map((operation) => operation.type)).toEqual([
      'set_version_expectation',
      'record_requirement',
      'record_conclusion',
      'record_inquiry',
    ]);
    const commands = learnDraftCommands(parsed, 'v2');
    expect(commands[0]).toEqual({
      type: 'set_version_expectation',
      versionId: 'v2',
      expectation: '可回滚',
    });
    expect(commands[1]).toMatchObject({
      type: 'record_requirement',
      versionId: 'v2',
      kind: 'assumption',
      refs: ['delivery:v1:decision'],
    });
    expect(commands[2]).toMatchObject({ type: 'record_conclusion', scope: 'version', scopeId: 'v2' });
    expect(commands[3]).toMatchObject({ type: 'record_inquiry', scope: 'project', blocking: false });
  });

  it('空操作、未知操作、超上限都直接拒绝', () => {
    expect(() =>
      parseLearnDraft(draft('v1', 'v2', 0, [])),
    ).toThrowError(/operations 不能为空/);
    expect(() =>
      parseLearnDraft(draft('v1', 'v2', 0, [{ type: 'delete_everything' }])),
    ).toThrowError(/type 非法/);
    const tooMany = Array.from({ length: LEARN_DRAFT_OPERATION_LIMIT + 1 }, () => ({
      type: 'set_version_expectation',
      expectation: '可回滚',
    }));
    expect(() => parseLearnDraft(draft('v1', 'v2', 0, tooMany))).toThrowError(/不能超过/);
    expect(() =>
      parseLearnDraft({ schemaVersion: 'learn-draft/v2', fromVersion: 'v1', toVersion: 'v2' }),
    ).toThrowError(/schemaVersion/);
  });

  it('未知目标版本直接拒绝，不落库', () => {
    const svc = makeService('未知目标');
    const v1 = addVersion(svc, 'V1.0', '交付');
    const before = svc.state.events.length;
    const error = catchDomainError(() =>
      buildLearnProposalCommand(
        svc.state,
        {
          draft: draft(v1, '不存在', svc.revision, [
            { type: 'set_version_expectation', expectation: '新预期' },
          ]),
          proposalId: 'proposal:unknown-target',
        },
        context(),
      ),
    );
    expect(error.code).toBe('NODE_NOT_FOUND');
    expect(svc.state.events).toHaveLength(before);
  });

  it('过期基线与未知 ref 都是 blocking，且不记录提案', () => {
    const svc = makeService('拒绝项目');
    const v1 = addVersion(svc, 'V1.0', '交付');
    const v2 = addVersion(svc, 'V2.0', '下一版');

    const stale = buildLearnProposalCommand(
      svc.state,
      {
        draft: draft(v1, v2, svc.revision + 1, [
          { type: 'set_version_expectation', expectation: '新预期' },
        ]),
        proposalId: 'proposal:stale',
      },
      context(),
    );
    expect(stale.ok).toBe(false);
    expect(stale.findings.map((finding) => finding.code)).toContain('stale_base');

    const unknownRef = buildLearnProposalCommand(
      svc.state,
      {
        draft: draft(v1, v2, svc.revision, [
          {
            type: 'record_requirement',
            kind: 'problem',
            text: '问题',
            refs: ['debt:not-a-real-debt:nope'],
          },
        ]),
        proposalId: 'proposal:unknown-ref',
      },
      context(),
    );
    expect(unknownRef.ok).toBe(false);
    expect(unknownRef.findings.map((finding) => finding.code)).toContain('unknown_ref');
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(0);
  });

  it('通过后只记录一条 record_proposal；批准并应用后四处可读回，事项事实不变', () => {
    const svc = makeService('端到端项目');
    const v1 = addVersion(svc, 'V1.0', '玩家可以完成一局');
    const v2 = addVersion(svc, 'V2.0', '玩家可以重开一局');
    const item = addItem(svc, v2, '重开按钮');
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '可以重开', required: true });
    const itemsBefore = JSON.stringify(
      Object.values(svc.state.items).sort((left, right) => left.id.localeCompare(right.id)),
    );

    const learn = buildLearnContext(svc.state, {
      generatedAt: GENERATED_AT,
      version: v1,
      to: v2,
    });
    const built = buildLearnProposalCommand(
      svc.state,
      {
        draft: draft(
          v1,
          v2,
          learn.projectRevision,
          [
            { type: 'set_version_expectation', expectation: '下一版必须可重开', reason: '学习结论' },
            {
              type: 'record_requirement',
              kind: 'problem',
              text: '上一版不能重开',
              refs: [`delivery:${v1}:expectation`],
              reason: '来自交付证据',
            },
            {
              type: 'record_requirement',
              kind: 'assumption',
              text: '重开按钮可以复用现有弹窗',
              falsify: '按钮无法复用',
              reason: '待验证',
            },
            {
              type: 'record_conclusion',
              kind: 'decision',
              text: '下一版先做重开',
              scope: 'version',
              scopeId: v2,
              reason: '学习结论',
            },
            {
              type: 'record_inquiry',
              scope: 'version',
              scopeId: v2,
              question: '重开保留进度吗？',
              options: [{ label: '保留' }, { label: '清空', tradeoff: '更简单' }],
              recommendationIndex: 0,
              blocking: true,
            },
          ],
          { proposalId: 'proposal:learn-e2e', intent: '把交付证据变成下一版约束' },
        ),
        proposalId: 'proposal:learn-e2e',
      },
      context(),
    );

    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案可落库');
    expect(built.commands).toHaveLength(5);
    expect(built.command.type).toBe('record_proposal');

    svc.dispatch(built.command);
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    // 只记录提案：草案命令没有执行。
    expect(findExpectation(svc.state, 'version', v2)).toBeUndefined();
    expect(requirementEntriesOfVersion(svc.state, v2)).toHaveLength(0);

    svc.dispatch({ type: 'resolve_proposal', proposalId: 'proposal:learn-e2e', decision: 'approve' });
    const applied = applyProposal(svc, 'proposal:learn-e2e');

    expect(findExpectation(applied.state, 'version', v2)?.current).toBe('下一版必须可重开');
    const requirements = requirementEntriesOfVersion(applied.state, v2);
    expect(requirements.map((entry) => entry.kind).sort()).toEqual(['assumption', 'problem']);
    expect(requirements.map((entry) => entry.text)).toContain('上一版不能重开');
    const memory = buildProjectMemory(applied.state, {
      generatedAt: GENERATED_AT,
      version: v2,
      status: 'all',
    });
    expect(memory.entries.map((entry) => entry.text)).toContain('下一版先做重开');
    const inquiries = buildInquiries(applied.state, { generatedAt: GENERATED_AT });
    expect(inquiries.entries.map((entry) => entry.question)).toContain('重开保留进度吗？');

    const itemsAfter = JSON.stringify(
      Object.values(applied.state.items).sort((left, right) => left.id.localeCompare(right.id)),
    );
    expect(itemsAfter).toBe(itemsBefore);
  });
});
