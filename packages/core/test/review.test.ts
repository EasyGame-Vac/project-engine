import { describe, expect, it } from 'vitest';
import {
  CHALLENGE_HINT_CODES,
  REVIEW_CHANGE_LIMIT,
  REVIEW_INDEPENDENCE_VALUES,
  REVIEW_OPEN_FINDING_HINT_CODES,
  REVIEW_OPEN_FINDING_LIMIT,
  REVIEW_OPEN_FINDING_STATUS_SEVERITY,
  REVIEW_SCHEMA_VERSION,
  buildReviewPacket,
  latestReviewFor,
  projectFindings,
  projectReviews,
  reviewIndependenceFor,
  reviewOfEvent,
  type DomainEvent,
  type ProjectState,
  type ReviewPacket,
} from '../src/index.js';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Service = ReturnType<typeof makeService>;

function addItemWithCriteria(
  svc: Service,
  name = '待审查事项',
): { item: string; requiredId: string; optionalId: string } {
  const item = addNode(svc, svc.state.project.rootId, name, { status: 'in_progress' });
  svc.dispatch({ type: 'add_criterion', nodeId: item, description: '测试通过', required: true });
  svc.dispatch({ type: 'add_criterion', nodeId: item, description: '文档已更新', required: false });
  const criteria = svc.state.items[item]!.criteria;
  return { item, requiredId: criteria[0]!.id, optionalId: criteria[1]!.id };
}

function packet(svc: Service, itemId: string, sinceRevision?: number): ReviewPacket {
  return buildReviewPacket(svc.state, itemId, {
    generatedAt: GENERATED_AT,
    ...(sinceRevision === undefined ? {} : { sinceRevision }),
  });
}

describe('审查包 review/v1', () => {
  it('协议版本固定，同一 revision 连续构建完全一致，且不修改 state / 不产生事件', () => {
    expect(REVIEW_SCHEMA_VERSION).toBe('review/v1');

    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/test-report.md',
      criterionIds: [requiredId],
    });
    const before = svc.state;
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const first = packet(svc, item);
    const second = packet(svc, item);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(svc.state).toBe(before);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    expect(first.schemaVersion).toBe(REVIEW_SCHEMA_VERSION);
    expect(first.generatedAt).toBe(GENERATED_AT);
    expect(first.projectId).toBe(svc.state.project.id);
    expect(first.revision).toBe(revision);
    expect(first.item.id).toBe(item);
    expect(first.criteria).toHaveLength(2);
    expect(first.criteria[0]!.evidenceIds).toEqual([expect.any(String)]);
    expect(first.evidence).toHaveLength(1);
    expect(first.evidence[0]!.uri).toBe('docs/test-report.md');
    expect(first.latest).toBeNull();
    expect(first.history).toEqual([]);
  });

  it('事项不存在 / 已删除 / sinceRevision 非法都 fail fast', () => {
    const svc = makeService();
    const { item } = addItemWithCriteria(svc);

    expect(catchDomainError(() => packet(svc, 'missing-item')).code).toBe('NODE_NOT_FOUND');

    const deleted = addNode(svc, svc.state.project.rootId, '待删除事项');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    expect(catchDomainError(() => packet(svc, deleted)).code).toBe('NODE_NOT_FOUND');

    for (const since of [-1, 1.5, svc.state.project.revision + 1]) {
      expect(catchDomainError(() => packet(svc, item, since)).code).toBe('INVALID_ARGUMENT');
    }
  });

  it('改动分节：commit / 文件 / 统计可读，未知统计保持未知，超限截断但统计覆盖全部', () => {
    const svc = makeService();
    const { item } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '已知统计',
      files: [{ path: 'src/a.ts', additions: 2, deletions: 1 }],
    });
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'b'.repeat(40),
      summary: '未知统计',
      files: [{ path: 'assets/logo.png', additions: null, deletions: null }],
    });
    const eventsAfterTwo = svc.state.events.length;

    const two = packet(svc, item);
    expect(two.changes.count).toBe(2);
    expect(two.changes.truncated).toBe(false);
    expect(two.changes.records.map((record) => record.commit)).toEqual([
      'b'.repeat(40),
      'a'.repeat(40),
    ]);
    expect(two.changes.records[0]!.files).toEqual([
      { path: 'assets/logo.png', status: 'modified', additions: null, deletions: null },
    ]);
    expect(two.changes.records[1]!.stats).toEqual({ files: 1, additions: 2, deletions: 1 });
    // 任一条未知，合计就是未知；不把未知当 0。
    expect(two.changes.stats).toEqual({ files: 2, additions: null, deletions: null });

    // 继续记录到超过上限：列表截断，计数与统计仍是全部。
    for (let index = 2; index <= REVIEW_CHANGE_LIMIT; index += 1) {
      svc.dispatch({
        type: 'record_change',
        itemId: item,
        commit: index.toString(16).padStart(7, '0').repeat(2),
        summary: `批量 ${index}`,
        files: [{ path: `src/f${index}.ts`, additions: 1, deletions: 1 }],
      });
    }
    const full = packet(svc, item);
    expect(full.changes.count).toBe(REVIEW_CHANGE_LIMIT + 1);
    expect(full.changes.records).toHaveLength(REVIEW_CHANGE_LIMIT);
    expect(full.changes.truncated).toBe(true);
    expect(full.changes.records[0]!.summary).toBe(`批量 ${REVIEW_CHANGE_LIMIT}`);
    // 截断不影响合计：未知项仍让增删为 null，文件数按全部记录求和。
    expect(full.changes.stats.files).toBe(REVIEW_CHANGE_LIMIT + 1);
    expect(full.changes.stats.additions).toBeNull();
    expect(full.changes.stats.deletions).toBeNull();

    // 无改动：空数组与 0，而不是 null。
    const other = addNode(svc, svc.state.project.rootId, '无改动事项');
    const empty = packet(svc, other);
    expect(empty.changes.records).toEqual([]);
    expect(empty.changes.count).toBe(0);
    expect(empty.changes.truncated).toBe(false);
    expect(empty.changes.stats).toEqual({ files: 0, additions: 0, deletions: 0 });
    expect(empty.changes.records).not.toBeNull();

    // 只读：构建审查包不产生事件。
    expect(svc.state.events.length).toBeGreaterThan(eventsAfterTwo);
    const before = svc.state.events.length;
    packet(svc, item);
    expect(svc.state.events.length).toBe(before);
  });

  it('未决问题来自当前事实：必要条件未满足、检查失败都有条目', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: requiredId,
      command: 'pnpm test',
      exitCode: 1,
    });

    const review = packet(svc, item);
    const codes = review.openQuestions.map((question) => question.code);
    expect(codes).toContain('unmet_required_criterion');
    expect(codes).toContain('check_failed');
    expect(review.checks.find((check) => check.criterionId === requiredId)?.outcome).toBe('fail');
    expect(review.contract.acceptance.accepted).toBe(false);
  });
});

describe('可证伪性分节', () => {
  it('每条必要条件一项，提示按固定顺序，同一 revision 连续输出一致', () => {
    const svc = makeService();
    const { item, requiredId, optionalId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/report.md',
      criterionIds: [requiredId],
    });
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '改动一',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: requiredId,
      command: 'pnpm test',
      exitCode: 1,
    });
    svc.dispatch({ type: 'record_review', itemId: item, verdict: 'reject', reason: '需要再看' });
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'b'.repeat(40),
      summary: '改动二',
      files: [{ path: 'src/b.ts', additions: 1, deletions: 0 }],
    });

    const first = packet(svc, item);
    const second = packet(svc, item);
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));

    // 只有必要条件进入分节。
    expect(first.falsification.map((entry) => entry.criterionId)).toEqual([requiredId]);
    expect(first.falsification.some((entry) => entry.criterionId === optionalId)).toBe(false);

    const entry = first.falsification[0]!;
    expect(entry.claim).toBe('测试通过');
    expect(entry.evidence).toEqual({ count: 1, summary: 'docs/report.md' });
    expect(entry.check).toBe('fail');
    expect(entry.latestChangeRevision).toBe(svc.state.project.revision);
    expect(entry.latestReviewRevision).not.toBeNull();
    expect(entry.latestReviewRevision!).toBeLessThan(entry.latestChangeRevision!);
    // 固定顺序：check_failed → change_after_review → evidence_before_change。
    expect(entry.hints).toEqual([
      'check_failed',
      'change_after_review',
      'evidence_before_change',
    ]);
  });

  it('无提示时是空数组而不是省略；缺检查、有改动无审查各自给出提示', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: requiredId,
      command: 'pnpm test',
      exitCode: 0,
    });

    const clean = packet(svc, item);
    expect(clean.falsification).toHaveLength(1);
    expect(clean.falsification[0]!.hints).toEqual([]);
    expect(clean.falsification[0]).toHaveProperty('hints');
    expect(clean.falsification[0]!.latestChangeRevision).toBeNull();
    expect(clean.falsification[0]!.latestReviewRevision).toBeNull();

    // 没有检查：no_check；没有证据时摘要为 null。
    const noCheck = addItemWithCriteria(svc, '没有检查的事项');
    const unchecked = packet(svc, noCheck.item);
    expect(unchecked.falsification[0]!.hints).toEqual(['no_check']);
    expect(unchecked.falsification[0]!.evidence).toEqual({ count: 0, summary: null });

    // 有改动但没有审查：no_review_with_change。
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'c'.repeat(40),
      summary: '改动',
      files: [{ path: 'src/c.ts', additions: 1, deletions: 1 }],
    });
    expect(packet(svc, item).falsification[0]!.hints).toEqual(['no_review_with_change']);
  });

  it('挑战摘要：no_challenge → refuted → stale → survived，提示固定顺序且启发式', () => {
    expect(CHALLENGE_HINT_CODES).toEqual([
      'no_challenge',
      'challenge_refuted',
      'challenge_unknown',
      'challenge_stale',
    ]);
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);

    const initial = packet(svc, item).falsification[0]!.challenge;
    expect(initial).toMatchObject({
      criterionId: requiredId,
      status: 'unrecorded',
      latest: null,
      counts: { refuted: 0, survived: 0, unknown: 0 },
      latestChallengeRevision: null,
      latestChangeRevision: null,
      latestReviewRevision: null,
      stale: false,
      hints: ['no_challenge'],
      heuristic: true,
    });
    expect(initial.latest).toBeNull();

    // refuted：给 challenge_refuted；没有后续改动 / 审查时不陈旧。
    svc.dispatch({
      type: 'record_challenge',
      itemId: item,
      criterionId: requiredId,
      method: 'counterexample',
      outcome: 'refuted',
      attempt: '复现失败路径',
      reason: '存在反例',
    });
    const refuted = packet(svc, item).falsification[0]!.challenge;
    expect(refuted.status).toBe('refuted');
    expect(refuted.counts).toEqual({ refuted: 1, survived: 0, unknown: 0 });
    expect(refuted.stale).toBe(false);
    expect(refuted.hints).toEqual(['challenge_refuted']);
    expect(refuted.heuristic).toBe(true);
    expect(refuted.latest?.outcome).toBe('refuted');

    // 最近改动晚于最近挑战：追加 challenge_stale，固定顺序在 refuted 之后。
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '挑战后改动',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
    });
    const staleAfterChange = packet(svc, item).falsification[0]!.challenge;
    expect(staleAfterChange.stale).toBe(true);
    expect(staleAfterChange.hints).toEqual(['challenge_refuted', 'challenge_stale']);
    expect(staleAfterChange.latestChangeRevision).toBeGreaterThan(
      staleAfterChange.latestChallengeRevision!,
    );

    // 后续 survived：最新结论变为 survived，计数保留，陈旧与 refuted 提示消失。
    svc.dispatch({
      type: 'record_challenge',
      itemId: item,
      criterionId: requiredId,
      method: 'test',
      outcome: 'survived',
      attempt: '补跑回归用例',
      reason: '未复现反例',
    });
    const survived = packet(svc, item).falsification[0]!.challenge;
    expect(survived.status).toBe('survived');
    expect(survived.counts).toEqual({ refuted: 1, survived: 1, unknown: 0 });
    expect(survived.stale).toBe(false);
    expect(survived.hints).toEqual([]);

    // 最近审查晚于最近挑战：同样判定陈旧。
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '复核通过',
    });
    const staleAfterReview = packet(svc, item).falsification[0]!.challenge;
    expect(staleAfterReview.stale).toBe(true);
    expect(staleAfterReview.hints).toEqual(['challenge_stale']);
    expect(staleAfterReview.latestReviewRevision).toBeGreaterThan(
      staleAfterReview.latestChallengeRevision!,
    );

    // unknown 不等于通过：给 challenge_unknown。
    const other = addItemWithCriteria(svc, '未知挑战事项');
    svc.dispatch({
      type: 'record_challenge',
      itemId: other.item,
      criterionId: other.requiredId,
      method: 'inspection',
      outcome: 'unknown',
      attempt: '只读了接口代码',
      reason: '验证不足',
    });
    const unknown = packet(svc, other.item).falsification[0]!.challenge;
    expect(unknown.status).toBe('unknown');
    expect(unknown.hints).toEqual(['challenge_unknown']);
    expect(unknown.heuristic).toBe(true);
  });

  it('缺数据不猜：旧审查缺 reviewedRevision、时间不可解析时不给出对应提示，也不抛错', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/report.md',
      criterionIds: [requiredId],
    });
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'd'.repeat(40),
      summary: '改动',
      files: [{ path: 'src/d.ts', additions: 1, deletions: 1 }],
    });

    const base: DomainEvent = {
      eventId: 'event-legacy-review',
      projectId: svc.state.project.id,
      nodeId: item,
      actorId: 'legacy-actor',
      actorType: 'user',
      type: 'review.recorded',
      projectRevision: svc.state.project.revision + 1,
      occurredAt: 'not-a-time',
      payload: { itemId: item },
      correlationId: null,
      reason: null,
    };
    const badChange: DomainEvent = {
      ...base,
      eventId: 'event-bad-change',
      type: 'change.recorded',
      projectRevision: svc.state.project.revision + 2,
      payload: {
        itemId: item,
        commit: 'e'.repeat(40),
        summary: '时间不可解析',
        files: [{ path: 'src/e.ts' }],
      },
    };
    const state: ProjectState = {
      ...svc.state,
      events: [...svc.state.events, base, badChange],
    };

    const review = buildReviewPacket(state, item, { generatedAt: GENERATED_AT });
    const entry = review.falsification[0]!;
    expect(entry.latestReviewRevision).toBeNull();
    expect(entry.latestChangeRevision).toBe(svc.state.project.revision + 2);
    expect(entry.hints).not.toContain('change_after_review');
    expect(entry.hints).not.toContain('evidence_before_change');
    // 旧审查仍然存在，所以不报 no_review_with_change。
    expect(entry.hints).not.toContain('no_review_with_change');
  });
});

describe('未处置发现分节', () => {
  it('open 发现带来源、目标、年龄与提示；已处置不出现，构建只读且输出稳定', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/report.md',
      criterionIds: [requiredId],
    });
    const evidenceId = svc.state.items[item]!.evidence[0]!.id;
    const commit = 'a'.repeat(40);
    const changeId = svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit,
      summary: '改动',
      files: [{ path: 'src/a.ts' }],
    })[0]!.eventId;
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '缺少覆盖',
      findings: [
        {
          criterionId: requiredId,
          status: 'fail',
          kind: 'evidence',
          evidenceId,
          changeId,
          note: '报告没有覆盖边界',
        },
      ],
    });

    const first = packet(svc, item);
    expect(first.openFindingsTotal).toBe(1);
    expect(first.openFindingsTruncated).toBe(false);
    const entry = first.openFindings[0]!;
    expect(entry).toMatchObject({
      criterionId: requiredId,
      criterionDescription: '测试通过',
      status: 'fail',
      kind: 'evidence',
      note: '报告没有覆盖边界',
      changesSinceFinding: 0,
      latestChangeRevision: null,
      ageRevisions: 0,
      hints: ['no_change_since_finding', 'no_recheck'],
    });
    expect(entry.reviewId).not.toBeNull();
    expect(entry.findingId).toBe(`${entry.reviewId}:${requiredId}`);
    expect(entry.reviewEventId.length).toBeGreaterThan(0);
    expect(entry.reviewRevision).toBe(svc.state.project.revision);
    expect(entry.reviewedRevision).not.toBeNull();
    expect(entry.reviewedRevision!).toBeLessThan(entry.reviewRevision);
    expect(entry.evidence).toEqual({ id: evidenceId, label: 'docs/report.md' });
    expect(entry.change).toEqual({ id: changeId, label: commit });

    // 发现之后有改动：提示切换，改动数与最近改动 revision 一起更新。
    const revisionBeforeChange = svc.state.project.revision;
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'b'.repeat(40),
      summary: '发现后改动',
      files: [{ path: 'src/b.ts' }],
    });
    const after = packet(svc, item).openFindings[0]!;
    expect(after.changesSinceFinding).toBe(1);
    expect(after.latestChangeRevision).toBe(revisionBeforeChange + 1);
    expect(after.ageRevisions).toBe(revisionBeforeChange + 1 - entry.reviewRevision);
    expect(after.hints).toEqual(['change_since_finding', 'no_recheck']);

    // 只读：同一 revision 连续构建完全一致，不产生事件、不推进 revision。
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;
    const stableA = packet(svc, item);
    const stableB = packet(svc, item);
    expect(stableA).toEqual(stableB);
    expect(JSON.stringify(stableA)).toBe(JSON.stringify(stableB));
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    // 已处置：从分节消失，总数同步减少。
    svc.dispatch({
      type: 'resolve_finding',
      findingId: entry.findingId,
      resolution: 'fixed',
      reason: '已修复',
    });
    const resolved = packet(svc, item);
    expect(resolved.openFindings.some((finding) => finding.findingId === entry.findingId)).toBe(
      false,
    );
    expect(resolved.openFindingsTotal).toBe(0);
  });

  it('后续审查同条件 pass 不自动关闭旧发现：旧发现仍在现场并给 reverified_by_later_review', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '先驳回',
      findings: [{ criterionId: requiredId, status: 'fail', note: '缺少覆盖' }],
    });
    const before = packet(svc, item).openFindings[0]!;

    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '已复核',
      findings: [{ criterionId: requiredId, status: 'pass', note: '已覆盖' }],
    });

    const after = packet(svc, item);
    const old = after.openFindings.find((finding) => finding.findingId === before.findingId)!;
    expect(old).toBeDefined();
    expect(old.status).toBe('fail');
    expect(old.hints).toContain('reverified_by_later_review');
    expect(old.hints).not.toContain('no_recheck');
    // pass 本身是新的 open 发现；finding/v1 只认 finding.resolved，不推断处置。
    const pass = after.openFindings.find((finding) => finding.findingId !== before.findingId)!;
    expect(pass.status).toBe('pass');
    expect(pass.hints).toContain('no_recheck');
    expect(after.openFindingsTotal).toBe(2);
  });

  it('固定排序：status 严重度优先，其次来源 revision', () => {
    expect(REVIEW_OPEN_FINDING_STATUS_SEVERITY).toEqual(['fail', 'blocked', 'concern', 'pass']);

    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '排序事项', { status: 'in_progress' });
    for (const description of ['条件一', '条件二', '条件三', '条件四']) {
      svc.dispatch({ type: 'add_criterion', nodeId: item, description, required: true });
    }
    const [first, second, third, fourth] = svc.state.items[item]!.criteria.map(
      (criterion) => criterion.id,
    );
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '第一次',
      findings: [
        { criterionId: first!, status: 'fail', note: '' },
        { criterionId: second!, status: 'concern', note: '' },
      ],
    });
    const firstRevision = svc.state.project.revision;
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '第二次',
      findings: [
        { criterionId: third!, status: 'fail', note: '' },
        { criterionId: fourth!, status: 'blocked', note: '' },
      ],
    });

    const review = packet(svc, item);
    expect(review.openFindings.map((entry) => entry.status)).toEqual([
      'fail',
      'fail',
      'blocked',
      'concern',
    ]);
    expect(review.openFindings.map((entry) => entry.criterionId)).toEqual([
      first,
      third,
      fourth,
      second,
    ]);
    // 同一严重度按来源 revision 升序。
    expect(review.openFindings[0]!.reviewRevision).toBe(firstRevision);
    expect(review.openFindings[1]!.reviewRevision).toBeGreaterThan(firstRevision);
    // 提示码固定顺序。
    for (const entry of review.openFindings) {
      const indices = entry.hints.map((hint) => REVIEW_OPEN_FINDING_HINT_CODES.indexOf(hint));
      expect(indices).toEqual([...indices].sort((left, right) => left - right));
    }
  });

  it('上限：只展示前 N 条，总数与截断标记覆盖全部，顺序稳定', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '批量事项', { status: 'in_progress' });
    for (let index = 0; index <= REVIEW_OPEN_FINDING_LIMIT; index += 1) {
      svc.dispatch({
        type: 'add_criterion',
        nodeId: item,
        description: `条件 ${index}`,
        required: true,
      });
    }
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '批量发现',
      findings: svc.state.items[item]!.criteria.map((criterion) => ({
        criterionId: criterion.id,
        status: 'fail' as const,
        note: '',
      })),
    });

    const review = packet(svc, item);
    expect(review.openFindingsTotal).toBe(REVIEW_OPEN_FINDING_LIMIT + 1);
    expect(review.openFindings).toHaveLength(REVIEW_OPEN_FINDING_LIMIT);
    expect(review.openFindingsTruncated).toBe(true);
    const findingIds = review.openFindings.map((entry) => entry.findingId);
    expect(findingIds).toEqual([...findingIds].sort());
    expect(packet(svc, item).openFindings.map((entry) => entry.findingId)).toEqual(findingIds);
  });

  it('悬空条件 / 证据 / 改动读时显示未知，不抛错', () => {
    const svc = makeService();
    const { item } = addItemWithCriteria(svc);
    const legacy: DomainEvent = {
      eventId: 'event-legacy-open-finding',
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
          {
            criterionId: 'missing-criterion',
            status: 'fail',
            kind: 'drift',
            evidenceId: 'missing-evidence',
            changeId: 'missing-change',
            note: '旧发现',
          },
        ],
      },
      correlationId: null,
      reason: '旧审查',
    };
    const state: ProjectState = { ...svc.state, events: [...svc.state.events, legacy] };

    const review = buildReviewPacket(state, item, { generatedAt: GENERATED_AT });
    const entry = review.openFindings[0]!;
    expect(entry.criterionDescription).toBeNull();
    expect(entry.evidence).toEqual({ id: 'missing-evidence', label: null });
    expect(entry.change).toEqual({ id: 'missing-change', label: null });
    expect(entry.hints).toEqual(['no_change_since_finding', 'no_recheck']);
  });
});

describe('record_review 命令不变量', () => {
  it('只追加一条 review.recorded：revision +1，事项状态与字段不变', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    const before = svc.state.items[item]!;
    const revision = svc.state.project.revision;

    const events = svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '  验收通过  ',
      findings: [{ criterionId: requiredId, status: 'pass', note: '  已核对  ' }],
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('review.recorded');
    expect(svc.state.project.revision).toBe(revision + 1);
    expect(svc.state.items[item]).toEqual(before);

    const record = latestReviewFor(svc.state, item)!;
    expect(record).toMatchObject({
      itemId: item,
      verdict: 'approve',
      reason: '验收通过',
      reviewedRevision: revision,
      eventId: events[0]!.eventId,
      projectRevision: revision + 1,
    });
    expect(record.findings).toEqual([
      { criterionId: requiredId, status: 'pass', kind: 'other', note: '已核对' },
    ]);
    expect(record.criteria).toEqual(
      before.criteria.map((criterion) => ({
        criterionId: criterion.id,
        status: criterion.status,
      })),
    );
  });

  it('发现能指名 kind 与目标：证据属于条件、改动属于事项，revision 只 +1 且事项字段不变', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/report.md',
      criterionIds: [requiredId],
    });
    const evidenceId = svc.state.items[item]!.evidence[0]!.id;
    const changeId = svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '改动',
      files: [{ path: 'src/a.ts', additions: 1, deletions: 0 }],
    })[0]!.eventId;
    const before = svc.state.items[item]!;
    const revision = svc.state.project.revision;

    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '证据不足',
      findings: [
        {
          criterionId: requiredId,
          status: 'fail',
          kind: 'evidence',
          evidenceId,
          changeId,
          note: '报告没有覆盖边界',
        },
      ],
    });

    expect(svc.state.project.revision).toBe(revision + 1);
    expect(svc.state.items[item]).toEqual(before);
    expect(latestReviewFor(svc.state, item)!.findings).toEqual([
      {
        criterionId: requiredId,
        status: 'fail',
        kind: 'evidence',
        evidenceId,
        changeId,
        note: '报告没有覆盖边界',
      },
    ]);
  });

  it('非法 kind / 跨条件证据 / 跨事项改动 / 不存在的目标都拒绝且不落库', () => {
    const svc = makeService();
    const { item, requiredId, optionalId } = addItemWithCriteria(svc);
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/optional.md',
      criterionIds: [optionalId],
    });
    const optionalEvidenceId = svc.state.items[item]!.evidence[0]!.id;
    const other = addNode(svc, svc.state.project.rootId, '另一个事项');
    const otherChangeId = svc.dispatch({
      type: 'record_change',
      itemId: other,
      commit: 'b'.repeat(40),
      summary: '别处改动',
      files: [{ path: 'src/b.ts' }],
    })[0]!.eventId;
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const invalid: Array<() => unknown> = [
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '非法 kind',
          findings: [
            { criterionId: requiredId, status: 'fail', kind: 'bogus' as never, note: '' },
          ],
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '跨条件证据',
          findings: [
            {
              criterionId: requiredId,
              status: 'fail',
              kind: 'evidence',
              evidenceId: optionalEvidenceId,
              note: '',
            },
          ],
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '证据不存在',
          findings: [
            {
              criterionId: requiredId,
              status: 'fail',
              kind: 'evidence',
              evidenceId: 'missing-evidence',
              note: '',
            },
          ],
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '跨事项改动',
          findings: [
            {
              criterionId: requiredId,
              status: 'fail',
              kind: 'drift',
              changeId: otherChangeId,
              note: '',
            },
          ],
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '改动不存在',
          findings: [
            {
              criterionId: requiredId,
              status: 'fail',
              kind: 'drift',
              changeId: 'missing-change',
              note: '',
            },
          ],
        }),
    ];

    for (const run of invalid) {
      expect(catchDomainError(run)).toBeInstanceOf(Error);
      expect(svc.state.project.revision).toBe(revision);
      expect(svc.state.events).toHaveLength(eventCount);
    }
    expect(projectReviews(svc.state)).toEqual([]);
  });

  it('未知条件 / 重复条件 / approve 带失败或阻塞发现 / 空原因 / 非法 verdict 都拒绝且不落库', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const invalid: Array<() => unknown> = [
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: 'missing-item',
          verdict: 'approve',
          reason: '事项不存在',
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'maybe' as never,
          reason: '非法结论',
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '   ',
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: 'x'.repeat(2001),
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '未知条件',
          findings: [{ criterionId: 'missing-criterion', status: 'pass', note: '' }],
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '重复条件',
          findings: [
            { criterionId: requiredId, status: 'pass', note: '' },
            { criterionId: requiredId, status: 'fail', note: '' },
          ],
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'reject',
          reason: '非法发现状态',
          findings: [{ criterionId: requiredId, status: 'maybe' as never, note: '' }],
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'approve',
          reason: '带失败发现',
          findings: [{ criterionId: requiredId, status: 'fail', note: '' }],
        }),
      () =>
        svc.dispatch({
          type: 'record_review',
          itemId: item,
          verdict: 'approve',
          reason: '带阻塞发现',
          findings: [{ criterionId: requiredId, status: 'blocked', note: '' }],
        }),
    ];

    for (const run of invalid) {
      expect(catchDomainError(run)).toBeInstanceOf(Error);
      expect(svc.state.project.revision).toBe(revision);
      expect(svc.state.events).toHaveLength(eventCount);
    }
    expect(projectReviews(svc.state)).toEqual([]);
  });

  it('已完成 / 已取消 / 已删除事项拒绝审查，且不增 revision', () => {
    const svc = makeService();
    const completed = addNode(svc, svc.state.project.rootId, '已完成事项', {
      status: 'in_progress',
    });
    submitForReview(svc, completed);
    svc.dispatch({ type: 'complete_node', nodeId: completed });
    const cancelled = addNode(svc, svc.state.project.rootId, '已取消事项');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不再做' });
    const deleted = addNode(svc, svc.state.project.rootId, '已删除事项');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });

    const revision = svc.state.project.revision;
    const cases: Array<{ itemId: string; code: string }> = [
      { itemId: completed, code: 'INVALID_ARGUMENT' },
      { itemId: cancelled, code: 'INVALID_ARGUMENT' },
      { itemId: deleted, code: 'NODE_NOT_FOUND' },
    ];
    for (const entry of cases) {
      const error = catchDomainError(() =>
        svc.dispatch({
          type: 'record_review',
          itemId: entry.itemId,
          verdict: 'reject',
          reason: '终态或已删除',
        }),
      );
      expect(error.code).toBe(entry.code);
      expect(svc.state.project.revision).toBe(revision);
    }
  });

  it('连续审查：投影按 revision 倒序，审查包能读回最新结论与历史，sinceRevision 过滤历史', () => {
    const svc = makeService();
    const { item } = addItemWithCriteria(svc);

    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '第一次通过',
    });
    const firstRevision = svc.state.project.revision;
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '第二次驳回',
    });
    const secondRevision = svc.state.project.revision;
    expect(secondRevision).toBe(firstRevision + 1);

    const records = projectReviews(svc.state);
    expect(records.map((record) => record.verdict)).toEqual(['reject', 'approve']);
    expect(records.map((record) => record.projectRevision)).toEqual([
      secondRevision,
      firstRevision,
    ]);
    expect(latestReviewFor(svc.state, item)?.verdict).toBe('reject');
    expect(latestReviewFor(svc.state, 'other-item')).toBeNull();
    expect(
      svc.state.events.filter((event) => event.type === 'review.recorded'),
    ).toHaveLength(2);

    const full = packet(svc, item);
    expect(full.latest?.verdict).toBe('reject');
    expect(full.history.map((record) => record.verdict)).toEqual(['reject', 'approve']);

    const since = packet(svc, item, firstRevision);
    expect(since.sinceRevision).toBe(firstRevision);
    expect(since.latest?.verdict).toBe('reject');
    expect(since.history.map((record) => record.verdict)).toEqual(['reject']);
  });
});

describe('审查独立性', () => {
  it('同一操作者→self，不同操作者→independent，无可比较完成性事件→unknown', () => {
    expect(REVIEW_INDEPENDENCE_VALUES).toEqual(['self', 'independent', 'unknown']);

    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);

    // 没有完成性事件：unknown，不伪造依据。
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '无完成性事件',
    });
    expect(latestReviewFor(svc.state, item)).toMatchObject({
      independence: 'unknown',
      basisEventId: null,
      basisActorId: null,
    });

    // 同一操作者先提交证据再审查：self，依据是该证据事件。
    const evidence = svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/report.md',
      criterionIds: [requiredId],
    })[0]!;
    svc.dispatch({ type: 'record_review', itemId: item, verdict: 'approve', reason: '自审' });
    expect(latestReviewFor(svc.state, item)).toMatchObject({
      independence: 'self',
      basisEventId: evidence.eventId,
      basisActorId: 'tester',
    });

    // 另一个操作者留下最新完成性事件：independent，即使更早的证据是自己提交的。
    svc.withActor({ id: 'agent', type: 'agent' });
    const change = svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '代理改动',
      files: [{ path: 'src/a.ts' }],
    })[0]!;
    svc.withActor({ id: 'tester', type: 'user' });
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'approve',
      reason: '独立审查',
    });
    expect(latestReviewFor(svc.state, item)).toMatchObject({
      independence: 'independent',
      basisEventId: change.eventId,
      basisActorId: 'agent',
    });

    // 非完成性事件不参与比较：目标更新不会把依据冲成 unknown。
    svc.dispatch({ type: 'change_goal', nodeId: item, goal: '新目标' });
    expect(reviewIndependenceFor(svc.state, item, 'tester')).toMatchObject({
      independence: 'independent',
      basisEventId: change.eventId,
    });
  });
});

describe('旧 / 坏 payload 容错', () => {
  it('缺失或非法字段投影为 null / 空数组，不抛错；非审查事件返回 null', () => {
    const svc = makeService();
    const { item, requiredId } = addItemWithCriteria(svc);
    const legacy: DomainEvent = {
      eventId: 'event-legacy',
      projectId: svc.state.project.id,
      nodeId: item,
      actorId: 'legacy-actor',
      actorType: 'user',
      type: 'review.recorded',
      projectRevision: svc.state.project.revision + 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      payload: {
        verdict: 'maybe',
        reviewedRevision: -1,
        findings: [
          { criterionId: requiredId, status: 'pass', note: 'ok' },
          { criterionId: 42, status: 'pass' },
          { criterionId: 'dup', status: 'weird' },
          'not-an-object',
        ],
        criteria: [
          { criterionId: requiredId, status: 'met' },
          { criterionId: 'x', status: 'bogus' },
        ],
      },
      correlationId: null,
      reason: null,
    };
    const state: ProjectState = {
      ...svc.state,
      events: [...svc.state.events, legacy],
    };

    const record = reviewOfEvent(legacy)!;
    expect(record).toMatchObject({
      reviewId: null,
      itemId: item,
      verdict: null,
      reason: null,
      reviewedRevision: null,
      eventId: 'event-legacy',
      actorId: 'legacy-actor',
      projectRevision: svc.state.project.revision + 1,
    });
    expect(record.findings).toEqual([
      { criterionId: requiredId, status: 'pass', kind: 'other', note: 'ok' },
    ]);
    expect(record.criteria).toEqual([{ criterionId: requiredId, status: 'met' }]);
    expect(latestReviewFor(state, item)?.eventId).toBe('event-legacy');

    // 审查包不解析事件里的悬空条件 id，因此不会抛错。
    const review = buildReviewPacket(state, item, { generatedAt: GENERATED_AT });
    expect(review.latest?.eventId).toBe('event-legacy');
    expect(review.history).toHaveLength(1);

    expect(reviewOfEvent(svc.state.events[0]!)).toBeNull();
  });

  it('旧发现缺 kind 读回 other 且不丢说明；非法 kind 也降级 other，悬空目标保留 id', () => {
    const svc = makeService();
    const { item, requiredId, optionalId } = addItemWithCriteria(svc);
    const legacy: DomainEvent = {
      eventId: 'event-legacy-findings',
      projectId: svc.state.project.id,
      nodeId: item,
      actorId: 'legacy-actor',
      actorType: 'user',
      type: 'review.recorded',
      projectRevision: svc.state.project.revision + 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      payload: {
        findings: [
          { criterionId: requiredId, status: 'concern', note: '旧说明' },
          {
            criterionId: optionalId,
            status: 'fail',
            kind: 'bogus',
            evidenceId: 'missing-evidence',
            changeId: 'missing-change',
            note: '',
          },
        ],
      },
      correlationId: null,
      reason: null,
    };

    const record = reviewOfEvent(legacy)!;
    expect(record.findings).toEqual([
      { criterionId: requiredId, status: 'concern', kind: 'other', note: '旧说明' },
      {
        criterionId: optionalId,
        status: 'fail',
        kind: 'other',
        evidenceId: 'missing-evidence',
        changeId: 'missing-change',
        note: '',
      },
    ]);
  });

  it('旧审查缺独立性快照读回 unknown / null；非法独立性降级 unknown 但保留依据 id', () => {
    const svc = makeService();
    const { item } = addItemWithCriteria(svc);
    const base: DomainEvent = {
      eventId: 'event-legacy-independence',
      projectId: svc.state.project.id,
      nodeId: item,
      actorId: 'legacy-actor',
      actorType: 'user',
      type: 'review.recorded',
      projectRevision: svc.state.project.revision + 1,
      occurredAt: '2026-12-01T00:00:00.000Z',
      payload: {},
      correlationId: null,
      reason: null,
    };
    expect(reviewOfEvent(base)).toMatchObject({
      independence: 'unknown',
      basisEventId: null,
      basisActorId: null,
    });

    const invalid: DomainEvent = {
      ...base,
      payload: {
        independence: 'bogus',
        basisEventId: ' event-basis ',
        basisActorId: ' actor-basis ',
      },
    };
    expect(reviewOfEvent(invalid)).toMatchObject({
      independence: 'unknown',
      basisEventId: 'event-basis',
      basisActorId: 'actor-basis',
    });
  });
});
