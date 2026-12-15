import { describe, expect, it } from 'vitest';
import {
  ASSUMPTION_SCHEMA_VERSION,
  projectAssumptions,
  type DomainEvent,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

function recordAssumption(svc: ReturnType<typeof makeService>, text: string): string {
  const event = svc.dispatch({
    type: 'record_conclusion',
    kind: 'assumption',
    text,
    scope: 'project',
  })[0]!;
  return String(event.payload['conclusionId']);
}

describe('假设审查 assumption/v1', () => {
  it('投影稳定：同一假设只取最新审查，排序固定，同一 revision 连续输出一致', () => {
    const svc = makeService();
    const first = recordAssumption(svc, '缓存不会过期');
    const second = recordAssumption(svc, '接口兼容旧版本');

    svc.dispatch({
      type: 'record_assumption_review',
      conclusionId: first,
      status: 'confirmed',
      reason: '第一次确认',
    });
    svc.dispatch({
      type: 'record_assumption_review',
      conclusionId: first,
      status: 'refuted',
      reason: '后来推翻了',
      evidence: 'repo://docs/cache.md',
    });

    const before = projectAssumptions(svc.state);
    const after = projectAssumptions(svc.state);
    expect(after).toEqual(before);
    expect(before.map((entry) => entry.conclusionId)).toEqual([first, second]);

    const entry = before.find((item) => item.conclusionId === first)!;
    expect(entry.status).toBe('refuted');
    expect(entry.latestReview?.status).toBe('refuted');
    expect(entry.reason).toBe('后来推翻了');
    expect(entry.evidence).toBe('repo://docs/cache.md');
    expect(entry.reviews.map((review) => review.status)).toEqual(['confirmed', 'refuted']);

    const untouched = before.find((item) => item.conclusionId === second)!;
    expect(untouched.status).toBe('open');
    expect(untouched.latestReview).toBeNull();
    expect(untouched.reviews).toEqual([]);
    expect(ASSUMPTION_SCHEMA_VERSION).toBe('assumption/v1');
  });

  it('record_assumption_review：只追加一条事件，revision +1，事项 / 目标 / 版本字段不变', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项');
    svc.dispatch({
      type: 'create_goal',
      name: '目标',
      content: '完成',
      scope: 'longterm',
    });
    const assumption = recordAssumption(svc, '假设 A');

    const items = svc.state.items;
    const goals = svc.state.goals;
    const versions = svc.state.versions;
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const events = svc.dispatch({
      type: 'record_assumption_review',
      conclusionId: assumption,
      status: 'confirmed',
      reason: '  证据充分  ',
      evidence: '  repo://docs/a.md  ',
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('assumption.reviewed');
    expect(events[0]!.payload).toEqual({
      conclusionId: assumption,
      status: 'confirmed',
      reason: '证据充分',
      evidence: 'repo://docs/a.md',
      reviewedRevision: revision,
    });
    expect(events[0]!.reason).toBe('证据充分');
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events).toHaveLength(eventCount + 1);
    expect(svc.state.items).toEqual(items);
    expect(svc.state.goals).toEqual(goals);
    expect(svc.state.versions).toEqual(versions);
    expect(svc.state.items[item]).toBeDefined();

    const entry = projectAssumptions(svc.state).find((row) => row.conclusionId === assumption)!;
    expect(entry.reviewedRevision).toBe(revision);
    expect(entry.status).toBe('confirmed');
  });

  it('不提供证据时 payload.evidence 为 null', () => {
    const svc = makeService();
    const assumption = recordAssumption(svc, '无证据假设');
    const event = svc.dispatch({
      type: 'record_assumption_review',
      conclusionId: assumption,
      status: 'refuted',
      reason: '反例成立',
    })[0]!;
    expect(event.payload['evidence']).toBeNull();
  });

  it('未知 id / 非假设 / 已撤回 / 空理由 / 超长理由 / 非法 status / 空证据都拒绝且不落库', () => {
    const svc = makeService();
    const assumption = recordAssumption(svc, '可审查假设');
    const decision = String(
      svc.dispatch({
        type: 'record_conclusion',
        kind: 'decision',
        text: '只是一个决定',
        scope: 'project',
      })[0]!.payload['conclusionId'],
    );
    const retracted = recordAssumption(svc, '会被撤回的假设');
    svc.dispatch({ type: 'retract_conclusion', conclusionId: retracted, reason: '不再成立' });

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const cases: Array<{ run: () => unknown; code: string }> = [
      {
        run: () =>
          svc.dispatch({
            type: 'record_assumption_review',
            conclusionId: 'missing-conclusion',
            status: 'confirmed',
            reason: '未知 id',
          }),
        code: 'NODE_NOT_FOUND',
      },
      {
        run: () =>
          svc.dispatch({
            type: 'record_assumption_review',
            conclusionId: decision,
            status: 'confirmed',
            reason: '不是假设',
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        run: () =>
          svc.dispatch({
            type: 'record_assumption_review',
            conclusionId: retracted,
            status: 'confirmed',
            reason: '已撤回',
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        run: () =>
          svc.dispatch({
            type: 'record_assumption_review',
            conclusionId: assumption,
            status: 'confirmed',
            reason: '   ',
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        run: () =>
          svc.dispatch({
            type: 'record_assumption_review',
            conclusionId: assumption,
            status: 'confirmed',
            reason: 'x'.repeat(2001),
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        run: () =>
          svc.dispatch({
            type: 'record_assumption_review',
            conclusionId: assumption,
            status: 'maybe' as never,
            reason: '非法状态',
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        run: () =>
          svc.dispatch({
            type: 'record_assumption_review',
            conclusionId: assumption,
            status: 'confirmed',
            reason: '空证据',
            evidence: '   ',
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        run: () =>
          svc.dispatch({
            type: 'record_assumption_review',
            conclusionId: assumption,
            status: 'confirmed',
            reason: '超长证据',
            evidence: 'x'.repeat(1001),
          }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const entry of cases) {
      const error = catchDomainError(entry.run);
      expect(error.code).toBe(entry.code);
      expect(svc.revision).toBe(revision);
      expect(svc.state.events).toHaveLength(eventCount);
    }
    const projected = projectAssumptions(svc.state).find(
      (row) => row.conclusionId === assumption,
    )!;
    expect(projected.status).toBe('open');
    expect(projected.reviews).toEqual([]);
  });

  it('坏 payload 容错：缺失 / 非法字段被跳过或保持 null，不抛错；跨项目事件不参与', () => {
    const svc = makeService();
    const projectId = svc.state.project.id;
    const event = (
      type: DomainEvent['type'],
      payload: Record<string, unknown>,
      eventId: string,
      eventProjectId = projectId,
    ): DomainEvent => ({
      eventId,
      projectId: eventProjectId,
      nodeId: null,
      actorId: 'legacy',
      actorType: 'user',
      type,
      projectRevision: svc.revision,
      occurredAt: FIXED_START,
      payload,
      correlationId: null,
      reason: null,
    });
    const events: DomainEvent[] = [
      event('conclusion.recorded', { kind: 'assumption', text: '缺少 id' }, 'bad-1'),
      event(
        'conclusion.recorded',
        {
          conclusionId: 'legacy-assumption',
          kind: 'assumption',
          text: '旧假设',
          scope: 'project',
        },
        'legacy-record',
      ),
      event(
        'assumption.reviewed',
        { conclusionId: 'legacy-assumption', status: 'maybe', reason: '非法状态' },
        'bad-2',
      ),
      event(
        'assumption.reviewed',
        { conclusionId: 'missing', status: 'confirmed', reason: '未知假设' },
        'bad-3',
      ),
      event('assumption.reviewed', { status: 'confirmed', reason: '缺少 id' }, 'bad-4'),
      event(
        'assumption.reviewed',
        {
          conclusionId: 'legacy-assumption',
          status: 'confirmed',
          reason: 42,
          evidence: 7,
          reviewedRevision: -1,
        },
        'legacy-review',
      ),
      event(
        'conclusion.recorded',
        { conclusionId: 'other-assumption', kind: 'assumption', text: '别的项目' },
        'other-record',
        'other-project',
      ),
    ];
    const state = { ...svc.state, events: [...svc.state.events, ...events] };

    const projected = projectAssumptions(state);
    expect(projected.map((entry) => entry.conclusionId)).toEqual(['legacy-assumption']);
    const entry = projected[0]!;
    expect(entry.text).toBe('旧假设');
    expect(entry.status).toBe('confirmed');
    expect(entry.latestReview).toMatchObject({
      status: 'confirmed',
      reason: null,
      evidence: null,
      reviewedRevision: null,
    });
    expect(entry.reviews).toHaveLength(1);
  });

  it('撤回标记来自 conclusion.retracted，投影不删除条目', () => {
    const svc = makeService();
    const assumption = recordAssumption(svc, '会被撤回');
    svc.dispatch({ type: 'retract_conclusion', conclusionId: assumption, reason: '已被推翻' });

    const entry = projectAssumptions(svc.state).find((row) => row.conclusionId === assumption)!;
    expect(entry.retracted).toBe(true);
    expect(entry.retractedReason).toBe('已被推翻');
    expect(entry.status).toBe('open');
  });

  it('只读：投影不修改 state、不产生事件、不改 revision', () => {
    const svc = makeService();
    const assumption = recordAssumption(svc, '只读检查');
    svc.dispatch({
      type: 'record_assumption_review',
      conclusionId: assumption,
      status: 'confirmed',
      reason: '确认',
    });
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const snapshot = JSON.stringify(svc.state);

    projectAssumptions(svc.state);

    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(JSON.stringify(svc.state)).toBe(snapshot);
  });
});
