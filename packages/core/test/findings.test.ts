import { describe, expect, it } from 'vitest';
import {
  FINDING_RESOLUTIONS,
  FINDING_SCHEMA_VERSION,
  findFinding,
  findingIdOf,
  isFindingReviewDate,
  projectFindings,
  type DomainEvent,
  type ProjectState,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

type Service = ReturnType<typeof makeService>;

function addReviewItem(svc: Service, name = '待审查事项') {
  const item = addNode(svc, svc.state.project.rootId, name, { status: 'in_progress' });
  svc.dispatch({ type: 'add_criterion', nodeId: item, description: '测试通过', required: true });
  svc.dispatch({ type: 'add_criterion', nodeId: item, description: '文档已更新', required: true });
  const criteria = svc.state.items[item]!.criteria;
  return { item, first: criteria[0]!.id, second: criteria[1]!.id };
}

function rejectWithTwoFindings(svc: Service) {
  const { item, first, second } = addReviewItem(svc);
  const events = svc.dispatch({
    type: 'record_review',
    itemId: item,
    verdict: 'reject',
    reason: '验收不通过',
    findings: [
      { criterionId: first, status: 'fail', kind: 'evidence', note: '缺少报告' },
      { criterionId: second, status: 'fail', kind: 'drift', note: '文档未更新' },
    ],
  });
  const reviewEvent = events[0]!;
  const reviewId = reviewEvent.payload['reviewId'] as string;
  return { item, first, second, reviewEvent, reviewId };
}

describe('finding/v1 投影', () => {
  it('一次 reject 审查带 2 条发现：生成稳定 findingId，初始都是 open', () => {
    expect(FINDING_SCHEMA_VERSION).toBe('finding/v1');
    const svc = makeService();
    const { item, first, second, reviewId, reviewEvent } = rejectWithTwoFindings(svc);

    const before = svc.state.events.length;
    const findings = projectFindings(svc.state);
    expect(findings).toHaveLength(2);
    expect(findings.map((finding) => finding.findingId)).toEqual([
      `${reviewId}:${first}`,
      `${reviewId}:${second}`,
    ]);
    expect(findings.every((finding) => finding.status === 'open')).toBe(true);
    expect(findings.every((finding) => finding.latestResolution === null)).toBe(true);
    expect(findings[0]).toMatchObject({
      projectId: svc.state.project.id,
      itemId: item,
      criterionId: first,
      findingStatus: 'fail',
      kind: 'evidence',
      note: '缺少报告',
      reviewId,
      reviewEventId: reviewEvent.eventId,
    });
    expect(findings[1]).toMatchObject({
      criterionId: second,
      kind: 'drift',
      note: '文档未更新',
    });

    // 连续构建完全一致，且读取不产生事件 / 不推进 revision。
    const revision = svc.state.project.revision;
    expect(JSON.stringify(projectFindings(svc.state))).toBe(JSON.stringify(findings));
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(before);
    expect(findingIdOf('r1', 'e1', 'c1')).toBe('r1:c1');
    expect(findingIdOf(null, 'e1', 'c1')).toBe('e1:c1');
  });

  it('resolve_finding 只追加 finding.resolved：事项、条件、证据、进度不变，revision +1', () => {
    const svc = makeService();
    const { item, first, second } = rejectWithTwoFindings(svc);
    const findings = projectFindings(svc.state);
    const target = findings.find((finding) => finding.criterionId === first)!;
    const beforeItem = svc.state.items[item]!;
    const beforeProgress = svc.progress(item);
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const events = svc.dispatch({
      type: 'resolve_finding',
      findingId: target.findingId,
      resolution: 'fixed',
      reason: '  已补充测试报告  ',
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('finding.resolved');
    expect(events[0]!.nodeId).toBe(item);
    expect(events[0]!.payload).toMatchObject({
      findingId: target.findingId,
      itemId: item,
      criterionId: first,
      reviewEventId: target.reviewEventId,
      resolution: 'fixed',
      reason: '已补充测试报告',
      evidenceId: null,
      changeId: null,
      reviewAt: null,
    });
    expect(svc.state.project.revision).toBe(revision + 1);
    expect(svc.state.events).toHaveLength(eventCount + 1);
    expect(svc.state.items[item]).toEqual(beforeItem);
    expect(svc.progress(item)).toEqual(beforeProgress);

    const after = projectFindings(svc.state);
    expect(after.filter((finding) => finding.status === 'open')).toHaveLength(1);
    expect(after.filter((finding) => finding.status === 'resolved')).toHaveLength(1);
    const resolved = findFinding(svc.state, target.findingId)!;
    expect(resolved.status).toBe('resolved');
    expect(resolved.latestResolution).toMatchObject({
      findingId: target.findingId,
      resolution: 'fixed',
      reason: '已补充测试报告',
      projectRevision: revision + 1,
    });
    expect(resolved.resolutions).toHaveLength(1);
    expect(findFinding(svc.state, findings.find((f) => f.criterionId === second)!.findingId)!.status).toBe('open');
  });

  it('同一发现重复处置：以最新一条为准，历史全部保留', () => {
    const svc = makeService();
    rejectWithTwoFindings(svc);
    const finding = projectFindings(svc.state)[0]!;

    svc.dispatch({
      type: 'resolve_finding',
      findingId: finding.findingId,
      resolution: 'deferred',
      reason: '先延后',
      reviewAt: '2026-12-20',
    });
    const firstRevision = svc.state.project.revision;
    svc.dispatch({
      type: 'resolve_finding',
      findingId: finding.findingId,
      resolution: 'accepted',
      reason: '风险可接受',
    });
    const secondRevision = svc.state.project.revision;

    const updated = findFinding(svc.state, finding.findingId)!;
    expect(updated.status).toBe('resolved');
    expect(updated.latestResolution).toMatchObject({
      resolution: 'accepted',
      reason: '风险可接受',
      projectRevision: secondRevision,
    });
    expect(updated.resolutions.map((record) => record.resolution)).toEqual([
      'deferred',
      'accepted',
    ]);
    expect(updated.resolutions.map((record) => record.projectRevision)).toEqual([
      firstRevision,
      secondRevision,
    ]);
    expect(updated.resolutions[0]!.reviewAt).toBe('2026-12-20');
    expect(updated.resolutions[1]!.reviewAt).toBeNull();
  });

  it('可选 evidenceId / changeId 必须属于该条件 / 事项；deferred 才可带真实 reviewAt', () => {
    const svc = makeService();
    const { item, first, second } = rejectWithTwoFindings(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/report.md',
      criterionIds: [first],
    });
    const evidenceId = svc.state.items[item]!.evidence[0]!.id;
    const changeId = svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '补充测试',
      files: [{ path: 'src/a.ts' }],
    })[0]!.eventId;
    const other = addNode(svc, svc.state.project.rootId, '另一个事项');
    const otherChangeId = svc.dispatch({
      type: 'record_change',
      itemId: other,
      commit: 'b'.repeat(40),
      summary: '别处改动',
      files: [{ path: 'src/b.ts' }],
    })[0]!.eventId;
    const finding = projectFindings(svc.state).find((entry) => entry.criterionId === first)!;
    const otherCriterionFinding = projectFindings(svc.state).find(
      (entry) => entry.criterionId === second,
    )!;

    // 合法引用。
    svc.dispatch({
      type: 'resolve_finding',
      findingId: finding.findingId,
      resolution: 'deferred',
      reason: '等待复核',
      evidenceId,
      changeId,
      reviewAt: '2026-12-31',
    });
    expect(findFinding(svc.state, finding.findingId)!.latestResolution).toMatchObject({
      evidenceId,
      changeId,
      reviewAt: '2026-12-31',
    });

    const revision = svc.state.project.revision;
    const events = svc.state.events.length;
    const invalid: Array<() => unknown> = [
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: 'missing:finding',
          resolution: 'fixed',
          reason: '不存在',
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'closed' as never,
          reason: '非法 resolution',
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'fixed',
          reason: '   ',
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'fixed',
          reason: 'x'.repeat(2001),
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: otherCriterionFinding.findingId,
          resolution: 'fixed',
          reason: '跨条件证据',
          evidenceId,
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'fixed',
          reason: '不存在的证据',
          evidenceId: 'missing-evidence',
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'fixed',
          reason: '跨事项改动',
          changeId: otherChangeId,
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'fixed',
          reason: '不存在的改动',
          changeId: 'missing-change',
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'fixed',
          reason: '非 deferred 带复核日期',
          reviewAt: '2026-12-31',
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'deferred',
          reason: '非法日期',
          reviewAt: '2026-02-30',
        }),
      () =>
        svc.dispatch({
          type: 'resolve_finding',
          findingId: finding.findingId,
          resolution: 'deferred',
          reason: '日期格式非法',
          reviewAt: '2026-2-1',
        }),
    ];
    for (const run of invalid) {
      expect(catchDomainError(run)).toBeInstanceOf(Error);
      expect(svc.state.project.revision).toBe(revision);
      expect(svc.state.events).toHaveLength(events);
    }
  });

  it('全部 resolution 取值可用，reviewAt 只接受真实日历日期', () => {
    expect(FINDING_RESOLUTIONS).toEqual(['fixed', 'accepted', 'deferred', 'invalid']);
    expect(isFindingReviewDate('2026-12-31')).toBe(true);
    expect(isFindingReviewDate('2026-02-30')).toBe(false);

    const svc = makeService();
    rejectWithTwoFindings(svc);
    const finding = projectFindings(svc.state)[0]!;
    let revision = svc.state.project.revision;
    for (const resolution of FINDING_RESOLUTIONS) {
      svc.dispatch({
        type: 'resolve_finding',
        findingId: finding.findingId,
        resolution,
        reason: `处置 ${resolution}`,
      });
      revision += 1;
      expect(svc.state.project.revision).toBe(revision);
      expect(findFinding(svc.state, finding.findingId)!.latestResolution!.resolution).toBe(
        resolution,
      );
    }
    expect(findFinding(svc.state, finding.findingId)!.resolutions).toHaveLength(4);
  });

  it('旧 payload 容错：缺 reviewId 用 eventId 回退，坏发现 / 坏处置事件被跳过不抛错', () => {
    const svc = makeService();
    const { item, first } = addReviewItem(svc);
    const legacyReview: DomainEvent = {
      eventId: 'event-legacy-review',
      projectId: svc.state.project.id,
      nodeId: item,
      actorId: 'legacy-actor',
      actorType: 'user',
      type: 'review.recorded',
      projectRevision: svc.state.project.revision + 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      payload: {
        itemId: item,
        verdict: 'reject',
        reason: '旧审查',
        findings: [
          { criterionId: first, status: 'fail', note: '旧说明' },
          { criterionId: '', status: 'fail' },
          'bad-entry',
        ],
      },
      correlationId: null,
      reason: '旧审查',
    };
    const badResolutionA: DomainEvent = {
      eventId: 'event-bad-resolution-a',
      projectId: svc.state.project.id,
      nodeId: item,
      actorId: 'legacy-actor',
      actorType: 'user',
      type: 'finding.resolved',
      projectRevision: svc.state.project.revision + 2,
      occurredAt: '2026-12-02T00:00:00.000Z',
      payload: {},
      correlationId: null,
      reason: null,
    };
    const badResolutionB: DomainEvent = {
      ...badResolutionA,
      eventId: 'event-bad-resolution-b',
      payload: { findingId: 'event-legacy-review:' + first, resolution: 'bogus' },
    };
    const otherProjectReview: DomainEvent = {
      ...legacyReview,
      eventId: 'event-other-project',
      projectId: 'other-project',
      payload: {
        reviewId: 'review-other',
        itemId: item,
        verdict: 'reject',
        findings: [{ criterionId: first, status: 'fail', note: '别的项目' }],
      },
    };
    const state: ProjectState = {
      ...svc.state,
      events: [
        ...svc.state.events,
        legacyReview,
        badResolutionA,
        badResolutionB,
        otherProjectReview,
      ],
    };

    const findings = projectFindings(state);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      findingId: `event-legacy-review:${first}`,
      reviewId: null,
      reviewEventId: 'event-legacy-review',
      criterionId: first,
      status: 'open',
      kind: 'other',
      note: '旧说明',
      latestResolution: null,
    });

    // 合法处置可以引用旧事件回退的 findingId。
    const withResolved: ProjectState = {
      ...state,
      events: [
        ...state.events,
        {
          ...badResolutionA,
          eventId: 'event-resolution-legacy',
          projectRevision: svc.state.project.revision + 3,
          payload: {
            resolutionId: 'findingresolution-legacy',
            findingId: `event-legacy-review:${first}`,
            resolution: 'invalid',
            reason: '旧发现无效',
            itemId: item,
            criterionId: first,
          },
        },
      ],
    };
    const resolved = findFinding(withResolved, `event-legacy-review:${first}`)!;
    expect(resolved.status).toBe('resolved');
    expect(resolved.latestResolution).toMatchObject({
      resolution: 'invalid',
      reason: '旧发现无效',
      reviewAt: null,
      evidenceId: null,
      changeId: null,
    });
  });

  it('后续审查同条件 pass 不自动关闭旧发现：只有 finding.resolved 才改变 status', () => {
    const svc = makeService();
    const { item, first } = addReviewItem(svc);
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '先驳回',
      findings: [{ criterionId: first, status: 'fail', note: '缺少报告' }],
    });
    const before = projectFindings(svc.state)[0]!;

    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '后通过',
      findings: [{ criterionId: first, status: 'pass', note: '已复核' }],
    });

    const after = findFinding(svc.state, before.findingId)!;
    expect(after.status).toBe('open');
    expect(after.latestResolution).toBeNull();
    expect(after.resolutions).toEqual([]);
    // 旧发现仍是原样的一条；后续 pass 是新的发现，不会改写历史。
    expect(after.findingStatus).toBe('fail');
    expect(projectFindings(svc.state).filter((entry) => entry.findingId === before.findingId)).toHaveLength(1);
  });

  it('旧审查 reviewId 不唯一时不崩溃、保持只读：同一 findingId 只认第一条', () => {
    const svc = makeService();
    const { item, first } = addReviewItem(svc);
    const makeLegacyReview = (eventId: string, note: string): DomainEvent => ({
      eventId,
      projectId: svc.state.project.id,
      nodeId: item,
      actorId: 'legacy-actor',
      actorType: 'user',
      type: 'review.recorded',
      projectRevision: svc.state.project.revision + 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      payload: {
        reviewId: 'review-duplicate',
        itemId: item,
        verdict: 'reject',
        findings: [{ criterionId: first, status: 'fail', note }],
      },
      correlationId: null,
      reason: null,
    });
    const state: ProjectState = {
      ...svc.state,
      events: [
        ...svc.state.events,
        makeLegacyReview('event-a', '第一条'),
        makeLegacyReview('event-b', '第二条'),
      ],
    };
    const findings = projectFindings(state);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      findingId: `review-duplicate:${first}`,
      note: '第一条',
      reviewEventId: 'event-a',
    });
  });
});
