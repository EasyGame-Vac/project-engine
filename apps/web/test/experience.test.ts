import { describe, expect, it } from 'vitest';
import {
  DomainError,
  EXPERIENCE_DRAFT_SCHEMA_VERSION,
  ProjectService,
  buildExperienceContext,
  buildExperienceProposalCommand,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  type ExperienceContextHint,
  type ExperienceDraft,
  type ExperienceObservation,
} from '@project-engine/core';
import {
  EXPERIENCE_HINT_LABEL,
  EXPERIENCE_OUTCOME_LABEL,
  experienceCountsSummary,
  experienceCountViews,
  experienceDeliveryText,
  experienceDraftContractLines,
  experienceDraftPreviewText,
  experienceDraftSummaryLines,
  experienceErrorSummary,
  experienceExpectationText,
  experienceInquiryEmptyText,
  experienceObservationEmptyText,
  experienceObservationView,
  experienceObservationViews,
  experienceProposalSummaryLines,
  groupExperienceHints,
  latestExperienceObservations,
  parseExperienceDraftText,
  truncateExperienceText,
} from '../src/pages/experience';

/**
 * 纯展示函数测试：分组 / 摘要 / 解析 / 截断 / 空态。
 * 末尾用真实 core experience-context/v1 与 buildExperienceProposalCommand 验证：
 * 所有判定字段直接来自 core 输出，页面不重算，也不修改 state。
 */

const FIXED_START = '2026-12-01T09:00:00.000Z';

function observation(
  scenarioKey: string,
  overrides: Partial<ExperienceObservation> = {},
): ExperienceObservation {
  return {
    experienceId: `exp-${scenarioKey}`,
    scenarioKey,
    title: `场景 ${scenarioKey}`,
    expectation: '预期',
    description: '说明',
    outcome: 'pass',
    reason: null,
    eventId: `event-${scenarioKey}`,
    projectRevision: 1,
    recordedAt: FIXED_START,
    actorId: 'tester',
    actorType: 'user',
    ...overrides,
  };
}

function hint(
  code: string,
  severity: ExperienceContextHint['severity'],
  message = `${code} 说明`,
): ExperienceContextHint {
  return { heuristic: true, code, severity, message };
}

describe('体验展示：截断与最新观察', () => {
  it('截断显式返回原文长度，非法上限直接拒绝', () => {
    expect(truncateExperienceText('abcdef', 3)).toEqual({
      text: 'abc',
      truncated: true,
      originalLength: 6,
    });
    expect(truncateExperienceText('ab', 3)).toEqual({
      text: 'ab',
      truncated: false,
      originalLength: 2,
    });
    expect(() => truncateExperienceText('abc', 0)).toThrow('正整数');
    expect(() => truncateExperienceText('abc', 1.5)).toThrow('正整数');
  });

  it('按场景键取最新观察：revision 大者胜，同 revision 取靠后输入，结果按 key 排序', () => {
    const rows = latestExperienceObservations([
      observation('login', { projectRevision: 2, eventId: 'old' }),
      observation('checkout', { projectRevision: 1 }),
      observation('login', { projectRevision: 3, eventId: 'new' }),
      observation('checkout', { projectRevision: 1, eventId: 'later-tie' }),
    ]);

    expect(rows.map((entry) => entry.scenarioKey)).toEqual(['checkout', 'login']);
    expect(rows.find((entry) => entry.scenarioKey === 'login')?.eventId).toBe('new');
    expect(rows.find((entry) => entry.scenarioKey === 'checkout')?.eventId).toBe('later-tie');
  });

  it('观察视图只截断文本，outcome 标签与颜色来自 core 取值', () => {
    const long = 'x'.repeat(20);
    const view = experienceObservationView(
      observation('login', { outcome: 'unknown', title: long, description: long }),
      10,
    );

    expect(view.outcome).toBe('unknown');
    expect(view.outcomeLabel).toBe(EXPERIENCE_OUTCOME_LABEL.unknown);
    expect(view.outcomeTone).toBe('warn');
    expect(view.title).toBe('xxxxxxxxxx');
    expect(view.titleFull).toBe(long);
    expect(view.truncated).toBe(true);
    expect(experienceObservationViews([observation('b'), observation('a')])[0]?.scenarioKey).toBe(
      'a',
    );
  });
});

describe('体验展示：计数、空态与提示分组', () => {
  it('覆盖计数直接读 core counts；总数用 observations 长度而不是再求和', () => {
    const counts = { pass: 2, fail: 1, unknown: 3 };
    const context = { counts, observations: [observation('a'), observation('b'), observation('c')] };

    expect(experienceCountViews(context).map((entry) => [entry.outcome, entry.count])).toEqual([
      ['pass', 2],
      ['fail', 1],
      ['unknown', 3],
    ]);
    const summary = experienceCountsSummary(context);
    expect(summary).toContain('通过 2');
    expect(summary).toContain('失败 1');
    expect(summary).toContain('未知 3');
    expect(summary).toContain('最新观察 3 条');
    expect(summary).not.toContain('最新观察 6 条');
  });

  it('无承诺 / 无观察 / 无问询都有显式空态；有数据时返回原文或 null', () => {
    const empty = {
      version: {
        id: 'version_1',
        name: 'V1',
        status: 'in_progress' as const,
        delivery: '   ',
        expectation: null,
      },
      observations: [],
      inquiries: [],
    };
    expect(experienceDeliveryText(empty)).toBe('（尚未填写版本交付承诺）');
    expect(experienceExpectationText(empty)).toBe('（尚未定义版本预期）');
    expect(experienceObservationEmptyText(empty)).toContain('暂无体验观察');
    expect(experienceInquiryEmptyText(empty)).toBe('没有未答问询。');

    const filled = {
      version: { ...empty.version, delivery: '能完成一局', expectation: '玩家可以通关' },
      observations: [observation('login')],
      inquiries: [{ id: 'inquiry_1', question: '边界？', options: [], blocking: true }],
    };
    expect(experienceDeliveryText(filled)).toBe('能完成一局');
    expect(experienceExpectationText(filled)).toBe('玩家可以通关');
    expect(experienceObservationEmptyText(filled)).toBeNull();
    expect(experienceInquiryEmptyText(filled)).toBeNull();
  });

  it('提示按 code 首次出现顺序分组，severity 取组内最强，未知 code 回落原文', () => {
    const groups = groupExperienceHints([
      hint('proposal_gate', 'info'),
      hint('custom_code', 'info', '自定义一'),
      hint('proposal_gate', 'warning', '更强的提醒'),
      hint('custom_code', 'info', '自定义二'),
    ]);

    expect(groups.map((group) => group.code)).toEqual([
      'proposal_gate',
      'custom_code',
    ]);
    expect(groups[0]?.severity).toBe('warning');
    expect(groups[0]?.label).toBe(EXPERIENCE_HINT_LABEL.proposal_gate);
    expect(groups[0]?.messages).toEqual(['proposal_gate 说明', '更强的提醒']);
    expect(groups[1]?.label).toBe('custom_code');
    expect(groups[1]?.hints).toHaveLength(2);
  });
});

describe('体验展示：草案解析、错误摘要与预览', () => {
  it('草案文本只做 JSON 解析：空文本 / 坏 JSON / 合法 JSON 分别显式返回', () => {
    expect(parseExperienceDraftText('   ')).toMatchObject({ ok: false, kind: 'empty' });
    const broken = parseExperienceDraftText('{');
    expect(broken.ok).toBe(false);
    if (broken.ok) throw new Error('期望解析失败');
    expect(broken.kind).toBe('json');
    expect(broken.message).toContain('JSON 解析失败');

    const parsed = parseExperienceDraftText('{"schemaVersion":"experience-draft/v1"}');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('期望解析成功');
    expect(parsed.draft).toEqual({ schemaVersion: 'experience-draft/v1' });
  });

  it('错误摘要保留 DomainError 的 code，其它错误只取 message', () => {
    expect(experienceErrorSummary(new DomainError('DUPLICATE', 'key 重复', {}))).toBe(
      'DUPLICATE：key 重复',
    );
    expect(experienceErrorSummary(new Error('boom'))).toBe('boom');
    expect(experienceErrorSummary('raw')).toBe('raw');
  });

  it('草案单行预览压缩空白并截断；草案摘要原样展示 core 解析结果', () => {
    expect(experienceDraftPreviewText('  {\n  "version": "V1"\n}  ')).toBe('{ "version": "V1" }');
    expect(experienceDraftPreviewText('   ')).toBe('（未粘贴草案）');
    expect(experienceDraftPreviewText('abcdef', 4)).toBe('abcd…');

    const draft: ExperienceDraft = {
      schemaVersion: EXPERIENCE_DRAFT_SCHEMA_VERSION,
      version: 'V1.0',
      reason: '记录本轮观察',
      intent: '补齐体验',
      baselineRevision: 3,
      proposalId: 'proposal:1',
      observations: [
        {
          scenarioKey: 'login',
          title: '登录',
          expectation: '能登录',
          description: '登录成功',
          outcome: 'pass',
        },
      ],
    };
    const lines = experienceDraftSummaryLines(draft);
    expect(lines[0]).toBe('版本 V1.0 · 观察 1 条');
    expect(lines.join('\n')).toContain('原因：记录本轮观察');
    expect(lines.join('\n')).toContain('意图：补齐体验 · 基线：3');
    expect(lines.join('\n')).toContain('提案：proposal:1');
    expect(lines.join('\n')).toContain('outcome：login=pass');
  });
});

function makeService(): ProjectService {
  return ProjectService.create(
    { name: 'T2 体验验收', status: 'in_progress' },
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

function context() {
  return createSystemContext({
    ids: createSequentialIds(900),
    clock: createSteppingClock(FIXED_START),
    actor: { id: 'tester', type: 'user' },
  });
}

describe('与 core experience-context/v1 / buildExperienceProposalCommand 同源', () => {
  it('空版本给出显式空态，提示与合同直接反映 core 输出', () => {
    const svc = makeService();
    const versionId = addVersion(svc, 'V0', '');
    const built = buildExperienceContext(svc.state, versionId, {
      generatedAt: svc.state.project.updatedAt,
    });

    expect(experienceDeliveryText(built)).toBe('（尚未填写版本交付承诺）');
    expect(experienceExpectationText(built)).toBe('（尚未定义版本预期）');
    expect(experienceObservationEmptyText(built)).toContain('暂无体验观察');
    expect(experienceInquiryEmptyText(built)).toBe('没有未答问询。');
    expect(built.counts).toEqual({ pass: 0, fail: 0, unknown: 0 });

    const groups = groupExperienceHints(built.hints);
    expect(groups.flatMap((group) => group.hints.map((entry) => entry.code))).toEqual(
      built.hints.map((entry) => entry.code),
    );
    const contract = experienceDraftContractLines(built.draft);
    expect(contract.join('\n')).toContain(built.draft.schemaVersion);
    expect(contract.join('\n')).toContain(`observations ${built.draft.limits.observations} 条`);
    expect(contract.join('\n')).toContain(built.draft.propose);
  });

  it('观察 / 问询 / 计数来自 core 投影，页面只映射展示', () => {
    const svc = makeService();
    const versionId = addVersion(svc, 'V1', '玩家可以完成一局');
    svc.dispatch({ type: 'set_version_expectation', versionId, expectation: '玩家能完成一局' });
    svc.dispatch({
      type: 'record_inquiry',
      scope: 'version',
      scopeId: versionId,
      question: '登录失败时提示什么？',
      options: [{ label: '错误码' }, { label: '自然语言', tradeoff: '更友好' }],
      blocking: true,
    });
    const record = (scenarioKey: string, outcome: 'pass' | 'fail' | 'unknown') =>
      svc.dispatch({
        type: 'record_experience',
        versionId,
        scenarioKey,
        title: `场景 ${scenarioKey}`,
        expectation: '预期',
        description: '说明',
        outcome,
        reason: '本轮观察',
      });
    record('login', 'fail');
    record('login', 'pass');
    record('checkout', 'unknown');

    const context = buildExperienceContext(svc.state, versionId, {
      generatedAt: svc.state.project.updatedAt,
    });

    expect(context.observations.map((entry) => [entry.scenarioKey, entry.outcome])).toEqual([
      ['checkout', 'unknown'],
      ['login', 'pass'],
    ]);
    expect(experienceObservationViews(context.observations).map((entry) => entry.scenarioKey)).toEqual(
      ['checkout', 'login'],
    );
    expect(experienceCountsSummary(context)).toBe(
      '通过 1 · 失败 0 · 未知 1 · 最新观察 2 条',
    );
    expect(experienceCountViews(context).map((entry) => entry.count)).toEqual([1, 0, 1]);
    expect(experienceInquiryEmptyText(context)).toBeNull();
    expect(context.inquiries).toHaveLength(1);
    expect(context.inquiries[0]?.options[1]).toEqual({ label: '自然语言', tradeoff: '更友好' });
  });

  it('预演直接调用 core：返回唯一 record_proposal，摘要取 core 字段且不改 state', () => {
    const svc = makeService();
    const versionId = addVersion(svc, 'V1', '玩家可以完成一局');
    const rawDraft = {
      schemaVersion: EXPERIENCE_DRAFT_SCHEMA_VERSION,
      version: versionId,
      reason: '记录本轮体验观察',
      observations: [
        {
          scenarioKey: 'login',
          title: '登录',
          expectation: '能登录',
          description: '登录成功',
          outcome: 'pass',
        },
        {
          scenarioKey: 'checkout',
          title: '结算',
          expectation: '能支付',
          description: '支付成功',
          outcome: 'unknown',
        },
      ],
    };

    const parsedText = parseExperienceDraftText(JSON.stringify(rawDraft));
    expect(parsedText.ok).toBe(true);
    if (!parsedText.ok) return;

    const before = JSON.stringify(svc.state);
    const preview = buildExperienceProposalCommand(
      svc.state,
      { draft: parsedText.draft, proposalId: 'proposal:web-test' },
      context(),
    );
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.command.type).toBe('record_proposal');
    expect(preview.commands.map((command) => command.type)).toEqual([
      'record_experience',
      'record_experience',
    ]);
    expect(preview.findings).toEqual([]);
    expect(JSON.stringify(svc.state)).toBe(before);

    const summary = experienceProposalSummaryLines(preview);
    expect(summary[0]).toContain('可记录');
    expect(summary[0]).toContain('proposal:web-test');
    expect(summary.join('\n')).toContain(
      `基线 revision ${preview.baselineRevision} · 版本 ${versionId} · 观察 2 条`,
    );
    expect(summary.join('\n')).toContain(
      `唯一写入命令 record_proposal · 内嵌 2 条 · diff +${preview.diff.added}`,
    );
  });
});
