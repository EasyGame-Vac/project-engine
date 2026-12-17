import { describe, expect, it } from 'vitest';
import {
  JUDGMENT_SCHEMA_VERSION,
  buildJudgment,
  projectFindings,
  type Judgment,
} from '../src/index.js';
import { addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Service = ReturnType<typeof makeService>;

function judgment(svc: Service, target: string): Judgment {
  return buildJudgment(svc.state, target, { generatedAt: GENERATED_AT });
}

describe('判断请求 judgment/v1', () => {
  it('非 review 事项返回 decision:null 与原因，不伪造请求；只读且输出稳定', () => {
    expect(JUDGMENT_SCHEMA_VERSION).toBe('judgment/v1');

    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '进行中的事项', {
      status: 'in_progress',
    });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '测试通过', required: true });

    const before = svc.state;
    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;

    const first = judgment(svc, item);
    const second = judgment(svc, item);

    expect(first.schemaVersion).toBe(JUDGMENT_SCHEMA_VERSION);
    expect(first.decision).toBeNull();
    expect(first.reason).toContain('in_progress');
    expect(first.reason).toContain('review');
    expect(first.item).toEqual({ id: item, name: '进行中的事项', status: 'in_progress' });
    expect(first.sources).toEqual({
      brief: 'brief/v1',
      review: 'review/v1',
      findings: 'finding/v1',
    });
    // 同一状态输出确定。
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    // 只读：不产生事件、不推进 revision。
    expect(svc.state).toBe(before);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('review 事项逐条必要条件给出证据、最新检查（含 fail / stale）、最近改动、历史发现与可证伪提示', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '待验收事项', {
      status: 'in_progress',
    });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '测试通过', required: true });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '文档已更新', required: false });
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '没有检查', required: true });
    const [required, optional] = svc.state.items[item]!.criteria;

    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'docs/test-report.md',
      criterionIds: [required!.id],
    });
    const evidenceId = svc.state.items[item]!.evidence[0]!.id;
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: required!.id,
      command: 'pnpm test',
      exitCode: 1,
    });
    const changeRevision = svc.state.project.revision + 1;
    svc.dispatch({
      type: 'record_change',
      itemId: item,
      commit: 'a'.repeat(40),
      summary: '实现改动',
      files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
    });
    svc.dispatch({
      type: 'record_review',
      itemId: item,
      verdict: 'reject',
      reason: '证据不足',
      findings: [
        {
          criterionId: required!.id,
          status: 'fail',
          kind: 'evidence',
          evidenceId,
          note: '报告没有覆盖边界',
        },
      ],
    });
    const finding = projectFindings(svc.state)[0]!;
    svc.dispatch({
      type: 'resolve_finding',
      findingId: finding.findingId,
      resolution: 'fixed',
      reason: '已补充边界说明',
    });
    // 改描述会重置条件状态并产生时效锚点：之前的检查因此过期。
    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId: required!.id,
      description: '测试通过（口径更新）',
    });
    submitForReview(svc, item);

    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;
    const first = judgment(svc, item);
    const second = judgment(svc, item);

    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);

    expect(first.item.status).toBe('review');
    expect(first.reason).toBe('事项处于 review：等待审查结论');
    const decision = first.decision;
    expect(decision).not.toBeNull();
    if (decision === null) throw new Error('review 事项必须有判断请求');

    // 只列必要条件，可选条件不进入判断请求。
    expect(decision.criteria.map((entry) => entry.criterionId)).toEqual(
      svc.state.items[item]!.criteria
        .filter((criterion) => criterion.required)
        .map((criterion) => criterion.id),
    );
    expect(decision.criteria.some((entry) => entry.criterionId === optional!.id)).toBe(false);
    expect(decision.criteria.every((entry) => entry.required)).toBe(true);

    const checked = decision.criteria.find((entry) => entry.criterionId === required!.id)!;
    expect(checked.description).toBe('测试通过（口径更新）');
    expect(checked.evidence.map((entry) => entry.uri)).toEqual(['docs/test-report.md']);
    expect(checked.check).toMatchObject({
      criterionId: required!.id,
      outcome: 'stale',
      command: 'pnpm test',
      exitCode: 1,
      revision: expect.any(Number),
      occurredAt: expect.any(String),
    });
    expect(checked.latestChangeRevision).toBe(changeRevision);
    expect(checked.findings).toHaveLength(1);
    expect(checked.findings[0]).toMatchObject({
      findingId: finding.findingId,
      criterionId: required!.id,
      findingStatus: 'fail',
      kind: 'evidence',
      note: '报告没有覆盖边界',
      // 已处置的发现仍作为历史出现，并带处置结果。
      status: 'resolved',
    });
    expect(checked.findings[0]!.latestResolution?.resolution).toBe('fixed');
    expect(checked.falsification.hints).toContain('check_stale');

    // 没有检查：显式 none + null，而不是 0；没有发现为空数组。
    const unchecked = decision.criteria.find((entry) => entry.description === '没有检查')!;
    expect(unchecked.check).toMatchObject({
      outcome: 'none',
      command: null,
      exitCode: null,
      revision: null,
      occurredAt: null,
      timedOut: false,
      durationMs: null,
    });
    expect(unchecked.evidence).toEqual([]);
    expect(unchecked.findings).toEqual([]);
    expect(unchecked.falsification.hints).toContain('no_check');

    // 最近改动与审查历史直接来自 review/v1 投影。
    expect(decision.changes.count).toBe(1);
    expect(decision.changes.records[0]!.commit).toBe('a'.repeat(40));
    expect(decision.changes.stats).toEqual({ files: 1, additions: 3, deletions: 1 });
    expect(decision.latestReview?.verdict).toBe('reject');
    expect(decision.history).toHaveLength(1);
    expect(decision.openFindings).toEqual([]);
    expect(decision.openFindingsTotal).toBe(0);
    expect(decision.contract.progress.strategyVersion).toBeTruthy();
    expect(Array.isArray(decision.openQuestions)).toBe(true);
    expect(Array.isArray(decision.gaps)).toBe(true);
    expect(decision.inquiries.entries).toEqual([]);
    expect(decision.contractDeviations.contractId).toBeNull();
  });

  it('没有检查 / 改动 / 发现时保持未知（null / none），不把未知写成 0', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '空白待验收事项');
    svc.dispatch({ type: 'add_criterion', nodeId: item, description: '待验证', required: true });
    submitForReview(svc, item);

    const request = judgment(svc, item);
    const decision = request.decision;
    if (decision === null) throw new Error('review 事项必须有判断请求');
    const criterion = decision.criteria[0]!;
    expect(criterion.check.outcome).toBe('none');
    expect(criterion.check.exitCode).toBeNull();
    expect(criterion.check.durationMs).toBeNull();
    expect(criterion.latestChangeRevision).toBeNull();
    expect(criterion.falsification.latestReviewRevision).toBeNull();
    expect(decision.latestReview).toBeNull();
    expect(decision.history).toEqual([]);
    // 空集合的计数是已知的 0，而不是未知。
    expect(decision.changes.count).toBe(0);
    expect(decision.changes.stats).toEqual({ files: 0, additions: 0, deletions: 0 });
  });

  it('事项不存在 / 已删除 / 非事项都 fail fast', () => {
    const svc = makeService();
    expect(catchDomainError(() => judgment(svc, 'missing-item')).code).toBe('NODE_NOT_FOUND');

    const deleted = addNode(svc, svc.state.project.rootId, '待删除事项');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    expect(catchDomainError(() => judgment(svc, deleted)).code).toBe('NODE_NOT_FOUND');

    // 版本不是事项：开工包只解析事项表，直接拒绝而不是伪造空请求。
    expect(catchDomainError(() => judgment(svc, svc.state.project.rootId)).code).toBe(
      'NODE_NOT_FOUND',
    );
  });
});
