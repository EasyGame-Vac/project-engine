import { describe, expect, it } from 'vitest';
import {
  AGENDA_BUNDLE_LIMIT,
  AGENDA_ENTRY_LIMIT,
  AGENDA_OPTION_LIMIT,
  AGENDA_SCHEMA_VERSION,
  INBOX_QA_AGE_DAYS,
  agendaBundleId,
  buildAgenda,
  buildInbox,
  createSequentialIds,
  createSystemContext,
  execute,
  isIrreversibleAgendaCommand,
  simulatePlan,
  type Agenda,
  type BuildAgendaOptions,
  type Command,
  type InboxTargetKind,
  type ProjectState,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function daysBefore(days: number): string {
  return new Date(Date.parse(GENERATED_AT) - days * 86_400_000).toISOString();
}

type Service = ReturnType<typeof makeService>;

function addVersion(svc: Service, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function agenda(state: ProjectState, options: Partial<BuildAgendaOptions> = {}): Agenda {
  return buildAgenda(state, { generatedAt: GENERATED_AT, ...options });
}

function bundleOf(result: Agenda, kind: InboxTargetKind, id: string) {
  return result.bundles.find(
    (bundle) => bundle.target.kind === kind && bundle.target.id === id,
  );
}

function addCriterion(svc: Service, itemId: string, description = '测试通过'): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required: true });
  const criteria = svc.state.items[itemId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

/** 把事项挂进版本目标：避免 active_item_without_goal 干扰其它条目。 */
function mount(svc: Service, version: string, itemIds: string[]): string {
  svc.dispatch({
    type: 'create_goal',
    name: `目标 ${version}`,
    content: '目标内容',
    scope: 'version',
    versionId: version,
    itemIds,
  });
  const goal = Object.values(svc.state.goals).find((entry) => entry.versionId === version);
  if (!goal) throw new Error('目标未创建');
  return goal.id;
}

/** 记录一条提案：baselineRevision 默认取记录前的当前 revision。 */
function recordProposal(svc: Service, overrides: Partial<Record<string, unknown>> = {}): string {
  const proposalId = (overrides['proposalId'] as string | undefined) ?? 'proposal-1';
  svc.dispatch({
    type: 'record_proposal',
    proposalId,
    planId: 'plan-1',
    baselineRevision: svc.state.project.revision,
    reason: '推进事项',
    commands: [{ type: 'set_project_direction', expectation: '方向' }],
    check: { blocking: 0, warning: 0, findings: [] },
    diff: { added: 1, updated: 0, removed: 0 },
    ...overrides,
  } as Parameters<Service['dispatch']>[0]);
  return proposalId;
}

/** 记录一条问询并返回稳定 id（来自 inquiry.recorded 事件）。 */
function askInquiry(
  svc: Service,
  input: {
    scope: 'project' | 'version' | 'goal' | 'item' | 'system';
    scopeId?: string;
    question: string;
    options?: Array<{ label: string; tradeoff?: string }>;
    blocking?: boolean;
  },
): string {
  const events = svc.dispatch({
    type: 'record_inquiry',
    question: input.question,
    scope: input.scope,
    ...(input.scopeId === undefined ? {} : { scopeId: input.scopeId }),
    options: input.options ?? [],
    blocking: input.blocking ?? false,
  });
  const recorded = events.find((event) => event.type === 'inquiry.recorded');
  if (recorded === undefined) throw new Error('问询未记录');
  return recorded.payload['inquiryId'] as string;
}

function qa(id: string, versionId: string) {
  return {
    id,
    versionId,
    question: '待确认问题',
    answer: '讨论中的答案',
    confirmed: false,
    updatedAt: daysBefore(INBOX_QA_AGE_DAYS + 1),
  };
}

/** 一个有审查、有发现、有提案、有问询、有风险、有 Q&A 的版本。 */
function richProject() {
  const svc = makeService();
  const version = addVersion(svc, 'V0.1');
  svc.dispatch({ type: 'set_version_expectation', versionId: version, expectation: '预期' });
  const item = addNode(svc, version, '审查事项', { status: 'in_progress' });
  mount(svc, version, [item]);
  const criterion = addCriterion(svc, item);
  submitForReview(svc, item);
  svc.dispatch({
    type: 'record_review',
    itemId: item,
    verdict: 'reject',
    reason: '证据不足',
    findings: [{ criterionId: criterion, status: 'fail', note: '没有测试报告' }],
  });
  addNode(svc, version, '高风险', { type: 'risk', metadata: { severity: 'high' } });
  const lowRisk = addNode(svc, version, '低风险', {
    type: 'risk',
    metadata: { severity: 'low' },
  });
  recordProposal(svc, {
    proposalId: 'proposal-rich',
    commands: [{ type: 'change_status', nodeId: item, to: 'in_progress' }],
  });
  const inquiry = askInquiry(svc, {
    scope: 'item',
    scopeId: item,
    question: '要不要继续？',
    options: [{ label: '继续' }, { label: '暂停' }],
    blocking: true,
  });
  return { svc, version, item, inquiry, lowRisk, versionQa: [qa('qa-rich', version)] };
}

describe('判断议程 agenda/v1', () => {
  it('空态显式：没有待判断事实时不伪造 bundle，也不把未知当成 0', () => {
    const svc = makeService();
    const result = agenda(svc.state);

    expect(result.schemaVersion).toBe(AGENDA_SCHEMA_VERSION);
    expect(result.status).toBe('empty');
    expect(result.note).toBe('没有需要判断的事实');
    expect(result.bundles).toEqual([]);
    expect(result.overflow).toEqual([]);
    expect(result.counts).toEqual({ bundled: 0, overflow: 0, total: 0 });
    expect(result.bundleTotal).toBe(0);
    expect(result.bundleTruncated).toBe(false);
  });

  it('同一 revision + 同一参数输出完全一致；只读，不产生事件、不改 revision', () => {
    const { svc, versionQa } = richProject();
    const before = JSON.stringify(svc.state);
    const eventsBefore = svc.state.events.length;
    const revisionBefore = svc.state.project.revision;

    const first = agenda(svc.state, { versionQa });
    const second = agenda(svc.state, { versionQa });

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.revision).toBe(revisionBefore);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.events.length).toBe(eventsBefore);
    expect(svc.state.project.revision).toBe(revisionBefore);
  });

  it('每条 inbox 条目恰好进入一个 bundle 或显式 overflow：不丢、不重', () => {
    const { svc, versionQa } = richProject();
    const inbox = buildInbox(svc.state, {
      generatedAt: GENERATED_AT,
      versionQa,
      limit: Number.MAX_SAFE_INTEGER,
    });
    const result = agenda(svc.state, { versionQa });

    const ids = [
      ...result.bundles.flatMap((bundle) => bundle.entries.map((entry) => entry.entityId)),
      ...result.overflow.map((entry) => entry.entityId),
    ];
    expect(ids.slice().sort()).toEqual(inbox.entries.map((entry) => entry.entityId).sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.counts).toEqual({
      bundled: result.bundles.reduce((sum, bundle) => sum + bundle.entries.length, 0),
      overflow: result.overflow.length,
      total: inbox.entries.length,
    });
    expect(result.inboxTotal).toBe(inbox.total);

    // 每个 bundle 内条目 target 一致；bundleId 只由 target 决定。
    for (const bundle of result.bundles) {
      for (const entry of bundle.entries) expect(entry.target).toEqual(bundle.target);
      expect(bundle.bundleId).toBe(agendaBundleId(bundle.target));
    }
    const bundleIds = result.bundles.map((bundle) => bundle.bundleId);
    expect(new Set(bundleIds).size).toBe(bundleIds.length);
  });

  it('bundle 主类型按严重度 → 固定类型顺序；标题是目标名 + 主类型，不复制消息', () => {
    const { svc, item } = richProject();
    const result = agenda(svc.state);
    const bundle = bundleOf(result, 'item', item)!;

    // 同一事项同时有 blocking 的 review 与 review_finding：固定类型顺序前者是 review_finding。
    expect(bundle.severity).toBe('blocking');
    expect(bundle.type).toBe('review_finding');
    expect(bundle.title).toBe('审查事项 · 审查发现');
    expect(bundle.entries.length).toBeGreaterThan(1);
    for (const entry of bundle.entries) {
      expect(bundle.title).not.toContain(entry.message);
    }
  });

  it('bundleId 与条目顺序 / 条目数量无关：同一 target 增加条目后 id 不变', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    const criterion = addCriterion(svc, item);
    submitForReview(svc, item);

    const before = agenda(svc.state);
    const beforeBundle = bundleOf(before, 'item', item)!;
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '证据不足',
      findings: [{ criterionId: criterion, status: 'fail', note: '没有测试报告' }],
    });
    const after = agenda(svc.state);
    const afterBundle = bundleOf(after, 'item', item)!;

    expect(afterBundle.bundleId).toBe(beforeBundle.bundleId);
    expect(afterBundle.entryTotal).toBeGreaterThan(beforeBundle.entryTotal);
  });

  it('提案：批准是可执行选项，驳回缺原因；唯一可执行时给出推荐', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    mount(svc, version, [item]);
    const proposalId = recordProposal(svc, {
      proposalId: 'proposal-options',
      commands: [{ type: 'change_status', nodeId: item, to: 'in_progress' }],
    });

    const bundle = bundleOf(agenda(svc.state), 'proposal', proposalId)!;
    expect(bundle.options.map((option) => option.label)).toEqual(['批准提案', '驳回提案']);
    expect(bundle.options[0]).toMatchObject({
      command: `rdhub plan approve ${proposalId}`,
      irreversible: false,
    });
    expect(bundle.options[1]).toMatchObject({ command: null });
    expect(bundle.options[1]?.note).toContain(`rdhub plan reject ${proposalId}`);
    expect(bundle.recommended).toEqual({
      entityId: proposalId,
      label: '批准提案',
      command: `rdhub plan approve ${proposalId}`,
    });
  });

  it('Q&A：唯一可执行选项是 qa confirm，因此被推荐', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const result = agenda(svc.state, { versionQa: [qa('qa-options', version)] });

    const bundle = bundleOf(result, 'qa', 'qa-options')!;
    expect(bundle.options).toHaveLength(1);
    expect(bundle.options[0]).toMatchObject({
      command: 'rdhub qa confirm qa-options',
      irreversible: false,
    });
    expect(bundle.recommended?.command).toBe('rdhub qa confirm qa-options');
  });

  it('问询 / 风险 / 回合：没有完整命令时 command 为 null 并说明缺参数或判断包', () => {
    const { svc, inquiry, lowRisk } = richProject();
    const result = agenda(svc.state);

    const inquiryBundle = bundleOf(result, 'inquiry', inquiry)!;
    expect(inquiryBundle.options.every((option) => option.command === null)).toBe(true);
    expect(inquiryBundle.options.some((option) => option.note?.includes('rdhub inquiry answer'))).toBe(
      true,
    );
    expect(inquiryBundle.recommended).toBeNull();
    expect(inquiryBundle.recommendationReason).toContain('缺参数');

    const riskBundle = bundleOf(result, 'risk', lowRisk)!;
    expect(riskBundle.options.every((option) => option.command === null)).toBe(true);
    expect(riskBundle.options.some((option) => option.note?.includes('rdhub risk dispose'))).toBe(
      true,
    );

    const roundBundle = result.bundles.find((bundle) => bundle.target.kind === 'round');
    if (roundBundle !== undefined) {
      expect(roundBundle.options.some((option) => option.note?.includes('rdhub work'))).toBe(true);
    }
  });

  it('审查：judge 是可执行选项，complete / accept 不可逆且永不推荐', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '待裁决', { status: 'in_progress' });
    mount(svc, version, [item]);
    submitForReview(svc, item);

    const bundle = bundleOf(agenda(svc.state), 'item', item)!;
    const complete = bundle.options.find((option) => option.command === `rdhub complete ${item}`);
    expect(complete?.irreversible).toBe(true);
    expect(bundle.recommended?.command).toBe(`rdhub judge ${item}`);
    expect(isIrreversibleAgendaCommand(bundle.recommended!.command)).toBe(false);
    for (const option of bundle.options) {
      if (option.irreversible) expect(bundle.recommended?.command).not.toBe(option.command);
    }
  });

  it('上限：bundle 默认 10，bundle / 条目 / 选项截断都显式给出 kept/total', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const items: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const item = addNode(svc, version, `事项 ${index}`, { status: 'in_progress' });
      items.push(item);
      submitForReview(svc, item);
    }
    // 让第一个事项同时有验收审查与审查发现两条，才能验证每 bundle 条目上限。
    const criterion = addCriterion(svc, items[0]!);
    svc.dispatch({
      type: 'record_review',
      itemId: items[0]!,
      verdict: 'reject',
      reason: '证据不足',
      findings: [{ criterionId: criterion, status: 'fail', note: '没有测试报告' }],
    });
    const proposalId = recordProposal(svc, { proposalId: 'proposal-limit' });

    const bundleLimited = agenda(svc.state);
    expect(bundleLimited.bundles.length).toBe(AGENDA_BUNDLE_LIMIT);
    expect(bundleLimited.bundleTruncated).toBe(true);
    expect(bundleLimited.bundleTotal).toBeGreaterThan(AGENDA_BUNDLE_LIMIT);
    expect(bundleLimited.overflow.some((entry) => entry.reason === 'bundle_limit')).toBe(true);

    const entryLimited = agenda(svc.state, { entryLimit: 1 });
    const multi = entryLimited.bundles.find((bundle) => bundle.entryTotal > 1);
    expect(multi).toBeDefined();
    expect(multi!.entries).toHaveLength(1);
    expect(multi!.entryTruncated).toBe(true);
    expect(entryLimited.overflow.some((entry) => entry.reason === 'entry_limit')).toBe(true);

    const optionLimited = agenda(svc.state, { optionLimit: 1, limit: 100 });
    const proposal = bundleOf(optionLimited, 'proposal', proposalId)!;
    expect(proposal.optionTotal).toBeGreaterThan(proposal.options.length);
    expect(proposal.options).toHaveLength(1);
    expect(proposal.optionTruncated).toBe(true);
    expect(AGENDA_ENTRY_LIMIT).toBeGreaterThan(1);
    expect(AGENDA_OPTION_LIMIT).toBeGreaterThan(1);
  });

  it('非法上限 Fail Fast：正整数校验，不静默取默认值', () => {
    const svc = makeService();
    for (const options of [{ limit: 0 }, { entryLimit: -1 }, { optionLimit: 1.5 }]) {
      const error = catchDomainError(() => agenda(svc.state, options));
      expect(error.code).toBe('INVALID_ARGUMENT');
    }
  });

  it('版本无法解析时与 inbox 同口径报错：未知不是 0', () => {
    const svc = makeService();
    addVersion(svc, 'V0.1');
    const inboxError = catchDomainError(() =>
      buildInbox(svc.state, { generatedAt: GENERATED_AT, version: '不存在的版本' }),
    );
    const agendaError = catchDomainError(() => agenda(svc.state, { version: '不存在的版本' }));
    expect(agendaError.code).toBe(inboxError.code);
    expect(agendaError.message).toBe(inboxError.message);
  });

  it('决定：bundle target decision:<id>，原生选项为打开简报与不可逆裁决，裁决永不推荐', () => {
    const svc = makeService();
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:agenda',
      title: '选择路径',
      reason: '需要裁决',
      options: [
        { key: 'a', label: '路径 A', commands: [] },
        { key: 'b', label: '路径 B', commands: [] },
      ],
    });

    const result = agenda(svc.state);
    const bundle = bundleOf(result, 'decision', 'decision:agenda')!;
    expect(bundle).toMatchObject({
      bundleId: 'agenda:decision:decision:agenda',
      target: { kind: 'decision', id: 'decision:agenda' },
      targetName: '选择路径',
      title: '选择路径 · 决定',
      type: 'decision',
      severity: 'info',
    });
    expect(bundle.entries).toHaveLength(1);
    expect(bundle.entries[0]).toMatchObject({
      entityId: 'decision:agenda',
      type: 'decision',
      severity: 'info',
    });
    expect(bundle.options.map((option) => option.label)).toEqual(['打开简报', '裁决决定']);
    expect(bundle.options[0]).toMatchObject({
      command: 'rdhub decide context --target decision:decision:agenda',
      irreversible: false,
    });
    expect(bundle.options[1]).toMatchObject({ command: null, irreversible: true });
    expect(bundle.options[1]?.note).toContain(
      'rdhub decide resolve decision:agenda --option <key> --reason <原因>',
    );
    expect(bundle.recommended).toEqual({
      entityId: 'decision:agenda',
      label: '打开简报',
      command: 'rdhub decide context --target decision:decision:agenda',
    });
    expect(isIrreversibleAgendaCommand(bundle.recommended!.command)).toBe(false);
    for (const option of bundle.options) {
      if (option.irreversible) expect(bundle.recommended?.command).not.toBe(option.command);
    }

    // 裁决后决定条目消失：不再出现在任何 bundle 或 overflow。
    svc.dispatch({
      type: 'resolve_decision',
      decisionId: 'decision:agenda',
      optionKey: 'a',
      reason: '选择路径 A',
    });
    const after = agenda(svc.state);
    expect(bundleOf(after, 'decision', 'decision:agenda')).toBeUndefined();
    expect(
      [...after.bundles.flatMap((entry) => entry.entries), ...after.overflow].some(
        (entry) => entry.entityId === 'decision:agenda',
      ),
    ).toBe(false);
  });

  it('today 默认取 generatedAt 的日期：复核点当天有效，次日过期', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V0.1');
    const risk = addNode(svc, version, '低风险', {
      type: 'risk',
      metadata: { severity: 'low' },
    });
    svc.dispatch({
      type: 'record_risk_disposition',
      riskId: risk,
      decision: 'watch',
      reason: '稍后复核',
      reviewAt: '2026-12-01',
    });

    const sameDay = agenda(svc.state, { generatedAt: '2026-12-01T23:00:00.000Z' });
    expect(bundleOf(sameDay, 'risk', risk)?.severity).toBe('info');

    const nextDay = agenda(svc.state, { generatedAt: '2026-12-02T00:00:00.000Z' });
    expect(bundleOf(nextDay, 'risk', risk)?.severity).toBe('blocking');
  });
});

describe('判断议程 outcome_repeated', () => {
  let agendaSeq = 0;
  let clockMs = Date.parse(FIXED_START);

  /** 单调时钟：检查之后的改动必须严格更新，时效锚点才能生效。 */
  function tick(): string {
    clockMs += 60_000;
    return new Date(clockMs).toISOString();
  }

  function agendaContext(state: ProjectState, plan?: { id: string; reason: string }) {
    agendaSeq += 1;
    return createSystemContext({
      ids: createSequentialIds(agendaSeq * 10_000),
      clock: tick,
      actor: { id: 'tester', type: 'user' },
      ...(plan === undefined ? {} : { plan }),
    });
  }

  function runAgenda(
    state: ProjectState,
    command: Command,
    plan?: { id: string; reason: string },
  ): ProjectState {
    return execute(state, command, agendaContext(state, plan)).state;
  }

  function applyAgendaProposal(
    state: ProjectState,
    commands: Command[],
    seq: number,
  ): ProjectState {
    const proposalId = `proposal-agenda-${seq}`;
    const planId = `plan-agenda-${seq}`;
    let next = runAgenda(state, {
      type: 'record_proposal',
      proposalId,
      planId,
      baselineRevision: state.project.revision,
      reason: '重复推进',
      commands,
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: commands.length, updated: 0, removed: 0 },
    });
    next = runAgenda(next, {
      type: 'resolve_proposal',
      proposalId,
      decision: 'approve',
      reason: '同意',
    });
    const simulation = simulatePlan(
      next,
      commands,
      agendaContext(next, { id: planId, reason: '重复推进' }),
    );
    if (!simulation.ok) {
      const failure = simulation.failure!;
      throw new Error(`应用失败：${failure.type}（${failure.code}）${failure.message}`);
    }
    return simulation.state;
  }

  it('重复推进：target 为版本，TYPE_LABEL 固定，原生选项打开可逆台账并被推荐', () => {
    const svc = makeService('议程重复');
    const version = addVersion(svc, 'V0.1');
    const item = addNode(svc, version, '事项', { status: 'in_progress' });
    svc.dispatch({ type: 'set_progress', nodeId: item, value: 0 });
    mount(svc, version, [item]);
    const criterion = addCriterion(svc, item);
    const command: Command = {
      type: 'record_check',
      nodeId: item,
      criterionId: criterion,
      command: 'pnpm test',
      exitCode: 0,
    };
    let state = applyAgendaProposal(svc.state, [command], 1);
    state = applyAgendaProposal(state, [command], 2);
    state = runAgenda(state, {
      type: 'update_criterion',
      nodeId: item,
      criterionId: criterion,
      description: '测试通过（新）',
    });
    const ref = `check:${item}:${criterion}`;

    // 最后才定义预期：避免「预期之后仍有变更」的 finding 抢走版本 bundle 的主类型。
    state = runAgenda(state, {
      type: 'set_version_expectation',
      versionId: version,
      expectation: '预期',
    });

    const result = agenda(state);
    const bundle = bundleOf(result, 'version', version)!;
    expect(bundle.type).toBe('outcome_repeated');
    expect(bundle.severity).toBe('warning');
    expect(bundle.title).toBe('V0.1 · 推进回执重复');

    const option = bundle.options.find((candidate) => candidate.label === '打开推进回执')!;
    expect(option).toMatchObject({
      type: 'outcome_repeated',
      command: `rdhub outcome --version ${version} --ref ${ref}`,
      irreversible: false,
      note: null,
    });
    expect(isIrreversibleAgendaCommand(option.command!)).toBe(false);
    expect(bundle.recommended).toEqual({
      entityId: option.entityId,
      label: '打开推进回执',
      command: `rdhub outcome --version ${version} --ref ${ref}`,
    });
  });
});
