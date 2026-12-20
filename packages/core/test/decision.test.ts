import { describe, expect, it } from 'vitest';
import {
  DECISION_DRAFT_SCHEMA_VERSION,
  DECISION_OPTION_COMMAND_LIMIT,
  DECISION_SCHEMA_VERSION,
  assertDecisionResolution,
  assertDecisionRevisit,
  buildDecisions,
  createSystemContext,
  findDecision,
  parseDecisionDraft,
  projectDecisions,
  simulatePlan,
  type Command,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

describe('decision/v1 与 record_decision / resolve_decision', () => {
  it('记录带两个选项的决策，并可读回状态、选项与推荐', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待推进事项');
    const start = svc.revision;

    const events = svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:1',
      title: '  选择推进方式  ',
      question: '  这个版本先做哪条路径？ ',
      reason: '  需要人裁决  ',
      options: [
        {
          key: 'start',
          label: '  直接开始  ',
          tradeoff: '  快速但需要后续验证  ',
          commands: [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
        },
        { key: 'wait', label: ' 暂缓 ', commands: [] },
      ],
      recommendation: 'start',
      refs: [`item:${itemId}`],
      revisitWhen: ' 一周后复核 ',
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('decision.recorded');
    expect(events[0]!.projectRevision).toBe(start + 1);
    expect(events[0]!.reason).toBe('需要人裁决');
    expect(svc.revision).toBe(start + 1);

    const decisions = projectDecisions(svc.state);
    expect(decisions).toHaveLength(1);
    const decision = decisions[0]!;
    expect(decision.decisionId).toBe('decision:1');
    expect(decision.title).toBe('选择推进方式');
    expect(decision.question).toBe('这个版本先做哪条路径？');
    expect(decision.baseRevision).toBe(start);
    expect(decision.recommendation).toBe('start');
    expect(decision.options.map((option) => option.key)).toEqual(['start', 'wait']);
    expect(decision.options[0]!.label).toBe('直接开始');
    expect(decision.options[0]!.tradeoff).toBe('快速但需要后续验证');
    expect(decision.options[0]!.commands).toEqual([
      { type: 'change_status', nodeId: itemId, to: 'in_progress' },
    ]);
    expect(decision.status).toBe('open');
    expect(decision.resolution).toBeNull();
    expect(decision.supersededBy).toBeNull();

    const projection = buildDecisions(svc.state);
    expect(projection.schemaVersion).toBe(DECISION_SCHEMA_VERSION);
    expect(projection.revision).toBe(start + 1);
    expect(projection.counts).toEqual({ total: 1, open: 1, resolved: 0, superseded: 0 });
    expect(findDecision(svc.state, 'decision:1').eventId).toBe(events[0]!.eventId);
  });

  it('校验选项 key / label 去重、推荐命中与命令上限，并解析 decision-draft/v1', () => {
    const svc = makeService();
    const base = {
      type: 'record_decision' as const,
      decisionId: 'decision:invalid',
      title: '非法决策',
      reason: '验证校验',
      options: [
        { key: 'a', label: '选项 A', commands: [] },
        { key: 'b', label: '选项 B', commands: [] },
      ],
    };

    const duplicateKey = catchDomainError(() =>
      svc.dispatch({
        ...base,
        options: [
          { key: 'a', label: '选项 A', commands: [] },
          { key: 'a', label: '选项 A2', commands: [] },
        ],
      }),
    );
    expect(duplicateKey.code).toBe('DUPLICATE');

    const duplicateLabel = catchDomainError(() =>
      svc.dispatch({
        ...base,
        options: [
          { key: 'a', label: '同一个', commands: [] },
          { key: 'b', label: '同一个', commands: [] },
        ],
      }),
    );
    expect(duplicateLabel.code).toBe('DUPLICATE');

    const missingRecommendation = catchDomainError(() =>
      svc.dispatch({ ...base, recommendation: 'missing' }),
    );
    expect(missingRecommendation.code).toBe('INVALID_ARGUMENT');
    expect(missingRecommendation.message).toContain('recommendation');

    const tooManyCommands = catchDomainError(() =>
      svc.dispatch({
        ...base,
        options: [
          {
            key: 'a',
            label: '选项 A',
            commands: Array.from(
              { length: DECISION_OPTION_COMMAND_LIMIT + 1 },
              () => ({ type: 'change_status', nodeId: 'x', to: 'in_progress' }) as Command,
            ),
          },
        ],
      }),
    );
    expect(tooManyCommands.code).toBe('INVALID_ARGUMENT');
    expect(tooManyCommands.message).toContain(String(DECISION_OPTION_COMMAND_LIMIT));

    expect(projectDecisions(svc.state)).toEqual([]);

    const draft = parseDecisionDraft({
      schemaVersion: DECISION_DRAFT_SCHEMA_VERSION,
      title: '草案决策',
      reason: '草案原因',
      options: [
        { key: 'yes', label: '是', commands: [] },
        { key: 'no', label: '否' },
      ],
      recommendation: 'yes',
    });
    expect(draft.options[1]!.commands).toEqual([]);
    expect(draft.recommendation).toBe('yes');

    const unknownField = catchDomainError(() =>
      parseDecisionDraft({
        schemaVersion: DECISION_DRAFT_SCHEMA_VERSION,
        title: '草案',
        reason: '原因',
        options: [{ key: 'a', label: 'A' }],
        extra: true,
      }),
    );
    expect(unknownField.code).toBe('INVALID_ARGUMENT');
  });

  it('同批原子执行 resolve_decision 与选项命令，事件共享 plan 且投影核验实际执行数', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待推进事项');
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:atomic',
      title: '是否开始',
      reason: '需要裁决',
      options: [
        {
          key: 'start',
          label: '开始',
          commands: [
            { type: 'change_status', nodeId: itemId, to: 'in_progress' },
            { type: 'set_weight', nodeId: itemId, weight: 2 },
          ],
        },
        { key: 'wait', label: '暂缓', commands: [] },
      ],
      recommendation: 'start',
    });
    const startRevision = svc.revision;
    const eventsBefore = svc.state.events.length;
    const decision = findDecision(svc.state, 'decision:atomic');
    const option = decision.options.find((entry) => entry.key === 'start')!;
    const planId = `plan:${decision.decisionId}`;
    const commands: Command[] = [
      {
        type: 'resolve_decision',
        decisionId: decision.decisionId,
        optionKey: 'start',
        reason: '选择先推进',
      },
      ...option.commands,
    ];

    const simulation = simulatePlan(
      svc.state,
      commands,
      createSystemContext({
        actor: { id: 'human-1', type: 'user' },
        plan: { id: planId, reason: '选择先推进' },
      }),
    );

    expect(simulation.ok).toBe(true);
    expect(simulation.startRevision).toBe(startRevision);
    expect(simulation.finalRevision).toBe(startRevision + 1 + option.commands.length);
    expect(simulation.steps.map((step) => step.type)).toEqual([
      'resolve_decision',
      'change_status',
      'set_weight',
    ]);

    const batchEvents = simulation.state.events.slice(eventsBefore);
    expect(batchEvents.map((event) => event.type)).toEqual([
      'decision.resolved',
      'item.status_changed',
      'item.weight_changed',
    ]);
    for (const event of batchEvents) {
      expect(event.correlationId).toBe(`plan:${planId}`);
      expect((event.payload['plan'] as Record<string, unknown>)['id']).toBe(planId);
    }

    const projected = buildDecisions(simulation.state);
    expect(projected.counts).toEqual({ total: 1, open: 0, resolved: 1, superseded: 0 });
    const resolved = projected.decisions[0]!;
    expect(resolved.status).toBe('resolved');
    expect(resolved.resolution).not.toBeNull();
    expect(resolved.resolution!.optionKey).toBe('start');
    expect(resolved.resolution!.optionLabel).toBe('开始');
    expect(resolved.resolution!.reason).toBe('选择先推进');
    expect(resolved.resolution!.projectRevision).toBe(startRevision + 1);
    expect(resolved.resolution!.planId).toBe(planId);
    expect(resolved.resolution!.commandCount).toBe(2);
    expect(resolved.resolution!.executedCommandCount).toBe(2);
    expect(resolved.resolution!.commandCountMatches).toBe(true);

    // simulatePlan 是纯预演：原 state / revision 不被修改。
    expect(svc.revision).toBe(startRevision);
    expect(findDecision(svc.state, 'decision:atomic').status).toBe('open');
  });

  it('选项命令失败时整批预演失败，原 revision 与事件流保持不变', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待推进事项');
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:rollback',
      title: '失败回滚',
      reason: '需要裁决',
      options: [
        {
          key: 'go',
          label: '推进会失败',
          commands: [
            { type: 'change_status', nodeId: itemId, to: 'in_progress' },
            { type: 'change_status', nodeId: 'missing-node', to: 'in_progress' },
          ],
        },
      ],
      recommendation: 'go',
    });
    const revisionBefore = svc.revision;
    const eventCountBefore = svc.state.events.length;
    const decision = findDecision(svc.state, 'decision:rollback');
    const option = decision.options[0]!;
    const commands: Command[] = [
      {
        type: 'resolve_decision',
        decisionId: decision.decisionId,
        optionKey: option.key,
        reason: '尝试执行',
      },
      ...option.commands,
    ];

    const simulation = simulatePlan(
      svc.state,
      commands,
      createSystemContext({
        actor: { id: 'human-1', type: 'user' },
        plan: { id: 'plan:rollback', reason: '尝试执行' },
      }),
    );

    expect(simulation.ok).toBe(false);
    expect(simulation.failure).toMatchObject({
      index: 2,
      type: 'change_status',
      code: 'NODE_NOT_FOUND',
    });
    // 失败预演不得落库：原 state、revision、事件数保持完全不变。
    expect(svc.revision).toBe(revisionBefore);
    expect(svc.state.events).toHaveLength(eventCountBefore);
    const current = findDecision(svc.state, 'decision:rollback');
    expect(current.status).toBe('open');
    expect(current.resolution).toBeNull();
  });

  it('Agent 调用 resolve_decision 在命令层被拒绝，状态与 revision 不变', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待推进事项');
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:agent',
      title: 'Agent 不能裁决',
      reason: '仅记录',
      options: [
        {
          key: 'go',
          label: '推进',
          commands: [{ type: 'change_status', nodeId: itemId, to: 'in_progress' }],
        },
      ],
    });
    const revisionBefore = svc.revision;
    svc.withActor({ id: 'agent-1', type: 'agent' });

    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'resolve_decision',
        decisionId: 'decision:agent',
        optionKey: 'go',
        reason: 'Agent 试图裁决',
      }),
    );

    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('Agent');
    expect(svc.revision).toBe(revisionBefore);
    expect(findDecision(svc.state, 'decision:agent').status).toBe('open');

    const agentContext = createSystemContext({
      actor: { id: 'agent-1', type: 'agent' },
    });
    expect(
      catchDomainError(() =>
        assertDecisionResolution(
          svc.state,
          { decisionId: 'decision:agent', optionKey: 'go', reason: 'Agent 试图裁决' },
          agentContext.actor.type,
        ),
      ).code,
    ).toBe('APPROVAL_REQUIRED');
  });

  it('含不可逆命令的选项可以记录，但 resolve 被拒绝并提示转提案', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待删除事项');
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:irreversible',
      title: '是否删除',
      reason: '需要人确认',
      options: [
        {
          key: 'delete',
          label: '删除',
          commands: [{ type: 'delete_node', nodeId: itemId }],
        },
      ],
    });

    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'resolve_decision',
        decisionId: 'decision:irreversible',
        optionKey: 'delete',
        reason: '确认删除',
      }),
    );

    expect(error.code).toBe('APPROVAL_REQUIRED');
    expect(error.message).toContain('提案');
    expect(findDecision(svc.state, 'decision:irreversible').status).toBe('open');
    expect(svc.state.items[itemId]!.deletedAt).toBeNull();
  });

  it('回访只追加 decision.revisited：候选按已记录事件先后派生，回访后消失、后续再有事件才重新出现', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.rootId, '待推进事项');
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:revisit',
      title: '是否继续推进',
      reason: '需要裁决',
      revisitWhen: '一周后复核',
      options: [
        { key: 'go', label: '继续推进', commands: [] },
        { key: 'stop', label: '停止', commands: [] },
      ],
      recommendation: 'go',
    });
    svc.dispatch({
      type: 'resolve_decision',
      decisionId: 'decision:revisit',
      optionKey: 'go',
      reason: '先继续推进',
    });
    const resolvedRevision = findDecision(svc.state, 'decision:revisit').resolution!.projectRevision;

    // 裁决后尚无后续项目事件：不是回访候选。
    expect(findDecision(svc.state, 'decision:revisit').revisitCandidate).toBeNull();

    svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'in_progress' });
    const afterWrite = findDecision(svc.state, 'decision:revisit');
    expect(afterWrite.revisits).toEqual([]);
    expect(afterWrite.lastRevisit).toBeNull();
    expect(afterWrite.revisitCandidate).toEqual({
      revisitWhen: '一周后复核',
      sinceRevision: resolvedRevision,
      eventCount: 1,
    });

    const events = svc.dispatch({
      type: 'revisit_decision',
      decisionId: 'decision:revisit',
      reason: '复核仍有效',
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('decision.revisited');
    expect(events[0]!.payload).toEqual({
      decisionId: 'decision:revisit',
      reason: '复核仍有效',
    });

    const afterRevisit = findDecision(svc.state, 'decision:revisit');
    expect(afterRevisit.status).toBe('resolved');
    expect(afterRevisit.revisits).toHaveLength(1);
    expect(afterRevisit.lastRevisit).toMatchObject({
      reason: '复核仍有效',
      projectRevision: events[0]!.projectRevision,
      eventId: events[0]!.eventId,
    });
    expect(afterRevisit.revisitCandidate).toBeNull();

    // 回访之后又有写入：重新成为回访候选，起点是最近一次回访。
    svc.dispatch({ type: 'set_weight', nodeId: itemId, weight: 2 });
    expect(findDecision(svc.state, 'decision:revisit').revisitCandidate).toEqual({
      revisitWhen: '一周后复核',
      sinceRevision: events[0]!.projectRevision,
      eventCount: 1,
    });

    // 新决定取代旧决定后，旧决定不再进入回访候选，也不能再回访。
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:replacement',
      title: '改为停止',
      reason: '情况变化',
      options: [{ key: 'stop', label: '停止', commands: [] }],
      supersedes: ['decision:revisit'],
    });
    const superseded = findDecision(svc.state, 'decision:revisit');
    expect(superseded.status).toBe('superseded');
    expect(superseded.supersededBy).toBe('decision:replacement');
    expect(superseded.revisitCandidate).toBeNull();
    expect(
      catchDomainError(() =>
        svc.dispatch({
          type: 'revisit_decision',
          decisionId: 'decision:revisit',
          reason: '不应允许',
        }),
      ).code,
    ).toBe('INVALID_TRANSITION');
  });

  it('revisit_decision 校验决定存在与原因必填，非法输入不追加事件', () => {
    const svc = makeService();
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:check',
      title: '校验回访',
      reason: '需要裁决',
      options: [{ key: 'a', label: '选项 A', commands: [] }],
    });
    const revisionBefore = svc.revision;
    const eventCountBefore = svc.state.events.length;

    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'revisit_decision', decisionId: 'decision:missing', reason: '原因' }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'revisit_decision', decisionId: 'decision:check', reason: '   ' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(
      catchDomainError(() =>
        assertDecisionRevisit(svc.state, { decisionId: 'decision:check', reason: '' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');
    expect(svc.revision).toBe(revisionBefore);
    expect(svc.state.events).toHaveLength(eventCountBefore);
  });
});
