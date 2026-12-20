import { describe, expect, it } from 'vitest';
import {
  ASSIGNMENT_SCHEMA_VERSION,
  ASSIGNMENT_SECTION_LIMIT,
  DELEGATION_GRANT_CODES,
  SUBMISSION_OPERATION_LIMIT,
  SUBMISSION_OPERATION_TYPES,
  SUBMISSION_SCHEMA_VERSION,
  VERIFICATION_EVIDENCE_LIMIT,
  buildDelegationPolicy,
  buildVerification,
  buildWorkAssignment,
  compileWorkSubmission,
  createSequentialIds,
  createSteppingClock,
  createSystemContext,
  parseWorkSubmission,
  projectChecks,
  ProjectService,
  type Command,
  type CompletionRequirementCode,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService, submitForReview } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function assignmentContext() {
  return createSystemContext({ actor: { id: 'assigner', type: 'user' } });
}

function addCriterion(
  svc: ReturnType<typeof makeService>,
  itemId: string,
  description: string,
  required = true,
): string {
  svc.dispatch({ type: 'add_criterion', nodeId: itemId, description, required });
  return svc.state.items[itemId]!.criteria.at(-1)!.id;
}

function addEvidence(
  svc: ReturnType<typeof makeService>,
  itemId: string,
  criterionId: string,
  uri = 'artifact://evidence',
): string {
  const events = svc.dispatch({
    type: 'submit_evidence',
    nodeId: itemId,
    uri,
    criterionIds: [criterionId],
  });
  return events[0]!.payload['evidenceId'] as string;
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

describe('作业单 assignment/v1', () => {
  it('复用 brief / work / verify / capture 投影，按 limit 截断，并给出 submission 合同', () => {
    const svc = makeService('作业单项目');
    const item = addNode(svc, svc.rootId, '登录事项');
    const criterionA = addCriterion(svc, item, '登录失败有提示');
    for (let index = 2; index <= 7; index += 1) {
      addCriterion(svc, item, `条件 ${index}`);
    }
    addEvidence(svc, item, criterionA, 'artifact://login-report');

    const assignment = buildWorkAssignment(svc.state, '登录事项', {
      generatedAt: GENERATED_AT,
      limit: 2,
    });

    expect(assignment.schemaVersion).toBe(ASSIGNMENT_SCHEMA_VERSION);
    expect(assignment.generatedAt).toBe(GENERATED_AT);
    expect(assignment.projectId).toBe(svc.state.project.id);
    expect(assignment.revision).toBe(svc.state.project.revision);
    expect(assignment.target.id).toBe(item);
    expect(assignment.target.name).toBe('登录事项');
    expect(assignment.target.progress === null || typeof assignment.target.progress === 'number').toBe(
      true,
    );

    // brief 切片：7 条条件只保留 2 条，总数与截断标记保留。
    expect(assignment.brief.criteria.entries).toHaveLength(2);
    expect(assignment.brief.criteria.total).toBe(7);
    expect(assignment.brief.criteria.truncated).toBe(true);
    expect(assignment.brief.acceptance.accepted).toBe(false);

    // work 切片：裁决与审查来自 work/v1；记录 / 证据受 limit 约束。
    expect(assignment.work.verdict).toBeDefined();
    expect(assignment.work.verdictReason.length).toBeGreaterThan(0);
    expect(assignment.work.records.entries.length).toBeLessThanOrEqual(2);
    expect(assignment.work.evidence.entries.length).toBeLessThanOrEqual(2);
    expect(assignment.work.openQuestions.entries.length).toBeLessThanOrEqual(2);

    // verify 切片：条件来自 verification-context/v1，同样截断。
    expect(assignment.verification.criteria.entries).toHaveLength(2);
    expect(assignment.verification.criteria.total).toBe(7);
    expect(assignment.verification.criteria.truncated).toBe(true);
    expect(assignment.verification.facts.entries.length).toBeLessThanOrEqual(2);

    // capture 切片：提示与问询来自 capture-context/v1。
    expect(assignment.capture.hints.entries.length).toBeLessThanOrEqual(2);

    // submission 合同：白名单、上限、模板与后续步骤。
    expect(assignment.submission.schemaVersion).toBe(SUBMISSION_SCHEMA_VERSION);
    expect(assignment.submission.item).toBe(item);
    expect(assignment.submission.baseRevision).toBe(svc.state.project.revision);
    expect(assignment.submission.operations.map((entry) => entry.type)).toEqual([
      ...SUBMISSION_OPERATION_TYPES,
    ]);
    expect(assignment.submission.operations.map((entry) => entry.command)).toEqual([
      'set_progress',
      'add_progress_record',
      'submit_evidence',
      'record_check',
      'record_verification',
    ]);
    expect(assignment.submission.limits.operations).toBe(SUBMISSION_OPERATION_LIMIT);
    expect(assignment.submission.template.schemaVersion).toBe(SUBMISSION_SCHEMA_VERSION);
    expect(assignment.submission.template.item).toBe(item);
    expect(assignment.submission.template.baseRevision).toBe(svc.state.project.revision);
    expect(assignment.submission.template.operations).toEqual([]);
    expect(assignment.submission.steps.length).toBeGreaterThan(0);

    // 默认 limit 复用固定分节预算。
    const defaulted = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    expect(defaulted.brief.criteria.entries).toHaveLength(ASSIGNMENT_SECTION_LIMIT);
  });

  it('policy 分节：来源版本、逐条要求、现状与关闭提示都按 limit 截断；无策略为空', () => {
    const svc = makeService('策略作业单');
    const version = addNode(svc, svc.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '登录事项');
    const criterionIds = [1, 2, 3].map((index) =>
      addCriterion(svc, item, `条件 ${index}`),
    );

    const withoutPolicy = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    expect(withoutPolicy.policy).toEqual({
      source: null,
      requirements: { entries: [], total: 0, truncated: false },
      satisfied: true,
      empty: true,
      unmetTotal: 0,
    });

    const requirements: CompletionRequirementCode[] = [
      'require_check',
      'require_verification',
    ];
    svc.dispatch({
      type: 'record_completion_policy',
      versionId: version,
      requirements,
      reason: '本版必须有新鲜检查与验证',
    });

    const assignment = buildWorkAssignment(svc.state, item, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    expect(assignment.policy.source?.versionId).toBe(version);
    expect(assignment.policy.source?.eventId.length).toBeGreaterThan(0);
    expect(assignment.policy.empty).toBe(false);
    expect(assignment.policy.satisfied).toBe(false);
    // require_check / require_verification 各 3 条必要条件。
    expect(assignment.policy.unmetTotal).toBe(6);
    expect(assignment.policy.requirements.entries).toHaveLength(1);
    expect(assignment.policy.requirements.total).toBe(2);
    expect(assignment.policy.requirements.truncated).toBe(true);

    const first = assignment.policy.requirements.entries[0]!;
    expect(first.code).toBe('require_check');
    expect(first.source).toBe('check');
    expect(first.satisfied).toBe(false);
    expect(first.checked).toBe(3);
    expect(first.closeHint).toContain('rdhub check');
    expect(first.unmet.entries).toHaveLength(1);
    expect(first.unmet.total).toBe(3);
    expect(first.unmet.truncated).toBe(true);
    expect(first.unmet.entries[0]!.criterionId).toBe(criterionIds[0]);
    expect(first.unmet.entries[0]!.closeHint).toContain(
      `rdhub check ${item} --criterion ${criterionIds[0]}`,
    );

    // 默认 limit：两条要求都放得下，不再截断。
    const defaulted = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    expect(defaulted.policy.requirements.entries).toHaveLength(2);
    expect(defaulted.policy.requirements.truncated).toBe(false);

    // 同一 revision 输出稳定。
    const repeated = buildWorkAssignment(svc.state, item, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    expect(JSON.stringify(repeated)).toBe(JSON.stringify(assignment));
  });

  it('delegation 分节：复用 delegation-policy/v1 投影，授权视图按 limit 截断，预算与摘要不重算', () => {
    const svc = makeService('授权作业单');
    const item = addNode(svc, svc.rootId, '登录事项');

    const withoutPolicy = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    expect(withoutPolicy.delegation).toMatchObject({
      policyId: null,
      revoked: false,
      grants: [],
      maxCommands: null,
      budget: null,
      summary: '无授权',
    });
    expect(withoutPolicy.delegation.grantViews.entries).toHaveLength(
      DELEGATION_GRANT_CODES.length,
    );
    expect(withoutPolicy.delegation.grantViews.entries.every((view) => !view.granted)).toBe(
      true,
    );

    const revision = svc.state.project.revision;
    const eventCount = svc.state.events.length;
    svc.dispatch({
      type: 'record_delegation_policy',
      grants: ['delegate_capture', 'delegate_memory'],
      maxCommands: 4,
      maxApprovals: 10,
      reason: '本轮允许记忆与收工命令',
    });

    const assignment = buildWorkAssignment(svc.state, item, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    const projection = buildDelegationPolicy(svc.state);
    expect(assignment.delegation.policyId).toBe(projection.policy?.policyId);
    expect(assignment.delegation.grants).toEqual(['delegate_memory', 'delegate_capture']);
    expect(assignment.delegation.maxCommands).toBe(4);
    expect(assignment.delegation.budget).toEqual({
      used: 0,
      max: 10,
      remaining: 10,
      exhausted: false,
    });
    expect(assignment.delegation.summary).toBe(projection.summary);
    expect(assignment.delegation.grantViews.entries).toHaveLength(1);
    expect(assignment.delegation.grantViews.total).toBe(DELEGATION_GRANT_CODES.length);
    expect(assignment.delegation.grantViews.truncated).toBe(true);
    expect(assignment.delegation.grantViews.entries[0]).toMatchObject({
      code: 'delegate_memory',
      granted: true,
    });

    // 同一 revision 输出稳定；生成作业单不写事件。
    const repeated = buildWorkAssignment(svc.state, item, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    expect(JSON.stringify(repeated)).toBe(JSON.stringify(assignment));
    expect(svc.state.project.revision).toBe(revision + 1);
    expect(svc.state.events.length).toBe(eventCount + 1);

    // 空授权即撤销：预算仍来自同一投影，但 grants 为空、revoked=true。
    svc.dispatch({
      type: 'record_delegation_policy',
      grants: [],
      maxCommands: 1,
      maxApprovals: 1,
      reason: '撤销授权',
    });
    const revoked = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    expect(revoked.delegation.revoked).toBe(true);
    expect(revoked.delegation.grants).toEqual([]);
    expect(revoked.delegation.budget).toMatchObject({ max: 1, remaining: 1 });
    expect(revoked.delegation.summary).toBe('无授权：策略已撤销');
  });

  it('limit 必须是正整数；版本目标明确拒绝', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    for (const limit of [0, -1, 1.5]) {
      const error = catchDomainError(() =>
        buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT, limit }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
    }

    const version = addNode(svc, svc.rootId, '版本目标', { type: 'version' });
    const error = catchDomainError(() =>
      buildWorkAssignment(svc.state, version, { generatedAt: GENERATED_AT }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('暂只支持事项');
  });
});

describe('提交 submission/v1', () => {
  it('结构校验：版本、未知字段、空操作、上限与操作字段都 Fail Fast', () => {
    const wrongVersion = catchDomainError(() =>
      parseWorkSubmission({ schemaVersion: 'submission/v0', reason: 'x', operations: [] }),
    );
    expect(wrongVersion.code).toBe('INVALID_ARGUMENT');

    const unknownEnvelope = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: [{ type: 'set_progress', value: 0.5 }],
        extra: true,
      }),
    );
    expect(unknownEnvelope.code).toBe('INVALID_ARGUMENT');

    const empty = catchDomainError(() =>
      parseWorkSubmission({ schemaVersion: SUBMISSION_SCHEMA_VERSION, reason: 'x', operations: [] }),
    );
    expect(empty.code).toBe('INVALID_ARGUMENT');

    const tooMany = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: Array.from({ length: SUBMISSION_OPERATION_LIMIT + 1 }, () => ({
          type: 'add_progress_record',
          kind: 'implementation',
          content: 'x',
        })),
      }),
    );
    expect(tooMany.code).toBe('INVALID_ARGUMENT');

    const unknownOperationField = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: [{ type: 'set_progress', value: 0.5, nodeId: 'n1' }],
      }),
    );
    expect(unknownOperationField.code).toBe('INVALID_ARGUMENT');

    const badProgress = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: [{ type: 'set_progress', value: 2 }],
      }),
    );
    expect(badProgress.code).toBe('INVALID_ARGUMENT');
  });

  it('提交 → 提案 → 批准 → 应用：进度 / 记录 / 证据 / 检查 / 验证都落成既有事实', () => {
    const svc = makeService('提交项目');
    const item = addNode(svc, svc.rootId, '登录事项');
    const criterionA = addCriterion(svc, item, '登录失败有提示');
    const criterionB = addCriterion(svc, item, '登录成功跳转');
    const evidenceId = addEvidence(svc, item, criterionA, 'artifact://before');
    submitForReview(svc, item);

    const submission = {
      schemaVersion: SUBMISSION_SCHEMA_VERSION,
      item,
      reason: '完成登录并补齐检查',
      intent: '回收一次作业结果',
      baseRevision: svc.state.project.revision,
      operations: [
        { type: 'set_progress', value: 0.5, reason: '完成一半' },
        {
          type: 'add_progress_record',
          kind: 'implementation',
          content: '实现登录',
          outcome: '通过',
        },
        { type: 'submit_evidence', uri: 'artifact://after', criterionIds: [criterionB] },
        {
          type: 'record_check',
          criterionId: criterionA,
          command: 'pnpm test',
          exitCode: 0,
          output: 'ok',
        },
        {
          type: 'record_verification',
          criterionId: criterionA,
          method: 'test',
          outcome: 'survived',
          attempt: '回归通过',
          reason: '检查通过',
          evidenceIds: [evidenceId],
        },
      ],
    };

    const before = JSON.stringify(svc.state);
    const built = compileWorkSubmission(
      svc.state,
      { submission, proposalId: 'proposal-assignment-1' },
      assignmentContext(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error('期望提案构建成功');
    expect(built.command.type).toBe('record_proposal');
    expect(built.commands.map((command) => command.type)).toEqual([
      'set_progress',
      'add_progress_record',
      'submit_evidence',
      'record_check',
      'record_verification',
    ]);
    // 构建提案本身不落库。
    expect(JSON.stringify(svc.state)).toBe(before);

    const events = svc.dispatch(built.command);
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('plan.proposed');

    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal-assignment-1',
      decision: 'approve',
    });
    const applied = applyProposal(svc, 'proposal-assignment-1');

    expect(applied.state.items[item]!.measuredProgress).toBe(0.5);
    expect(
      applied.state.progressRecords.some((record) => record.content === '实现登录'),
    ).toBe(true);
    expect(
      applied.state.items[item]!.evidence.some((evidence) => evidence.uri === 'artifact://after'),
    ).toBe(true);

    const check = projectChecks(applied.state, item).find(
      (entry) => entry.criterionId === criterionA,
    );
    expect(check?.outcome).toBe('pass');
    expect(check?.exitCode).toBe(0);

    const ledger = buildVerification(applied.state, item);
    const verification = ledger.criteria.find((entry) => entry.criterionId === criterionA);
    expect(verification?.counts.survived).toBe(1);
    expect(verification?.latest?.evidenceIds).toEqual([evidenceId]);
  });

  it('引用 / 基线 / 目标不一致 / 缺少提案 id 都 Fail Fast', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const criterion = addCriterion(svc, item, '条件');
    const other = addNode(svc, svc.rootId, '另一个事项');

    const unknownCriterion = catchDomainError(() =>
      compileWorkSubmission(
        svc.state,
        {
          item,
          proposalId: 'proposal-bad-1',
          submission: {
            schemaVersion: SUBMISSION_SCHEMA_VERSION,
            reason: 'x',
            operations: [
              { type: 'record_check', criterionId: 'missing', command: 'x', exitCode: 0 },
            ],
          },
        },
        assignmentContext(),
      ),
    );
    expect(unknownCriterion.code).toBe('NODE_NOT_FOUND');

    const unknownEvidence = catchDomainError(() =>
      compileWorkSubmission(
        svc.state,
        {
          item,
          proposalId: 'proposal-bad-2',
          submission: {
            schemaVersion: SUBMISSION_SCHEMA_VERSION,
            reason: 'x',
            operations: [
              {
                type: 'record_verification',
                criterionId: criterion,
                method: 'test',
                outcome: 'survived',
                attempt: 'x',
                reason: 'x',
                evidenceIds: ['missing-evidence'],
              },
            ],
          },
        },
        assignmentContext(),
      ),
    );
    expect(unknownEvidence.code).toBe('NODE_NOT_FOUND');

    const stale = catchDomainError(() =>
      compileWorkSubmission(
        svc.state,
        {
          item,
          proposalId: 'proposal-bad-3',
          submission: {
            schemaVersion: SUBMISSION_SCHEMA_VERSION,
            reason: 'x',
            baseRevision: svc.state.project.revision + 5,
            operations: [
              { type: 'add_progress_record', kind: 'implementation', content: 'x' },
            ],
          },
        },
        assignmentContext(),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');

    const mismatch = catchDomainError(() =>
      compileWorkSubmission(
        svc.state,
        {
          item,
          proposalId: 'proposal-bad-4',
          submission: {
            schemaVersion: SUBMISSION_SCHEMA_VERSION,
            item: other,
            reason: 'x',
            operations: [
              { type: 'add_progress_record', kind: 'implementation', content: 'x' },
            ],
          },
        },
        assignmentContext(),
      ),
    );
    expect(mismatch.code).toBe('INVALID_ARGUMENT');

    const missingProposal = catchDomainError(() =>
      compileWorkSubmission(
        svc.state,
        {
          item,
          submission: {
            schemaVersion: SUBMISSION_SCHEMA_VERSION,
            reason: 'x',
            operations: [
              { type: 'add_progress_record', kind: 'implementation', content: 'x' },
            ],
          },
        },
        assignmentContext(),
      ),
    );
    expect(missingProposal.code).toBe('INVALID_ARGUMENT');
  });

  it('槽位：白名单之外的 type 拒绝，重复槽位报 DUPLICATE，追加型事实允许多条', () => {
    const unknownType = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: [{ type: 'complete_node' }],
      }),
    );
    expect(unknownType.code).toBe('INVALID_ARGUMENT');
    expect(unknownType.message).toContain('type 非法');

    const duplicateProgress = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: [
          { type: 'set_progress', value: 0.2 },
          { type: 'set_progress', value: 0.4 },
        ],
      }),
    );
    expect(duplicateProgress.code).toBe('DUPLICATE');
    expect(duplicateProgress.details['slot']).toBe('progress');

    const duplicateCheck = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: [
          { type: 'record_check', criterionId: 'c1', command: 'pnpm test', exitCode: 0 },
          { type: 'record_check', criterionId: 'c1', command: 'pnpm lint', exitCode: 0 },
        ],
      }),
    );
    expect(duplicateCheck.code).toBe('DUPLICATE');
    expect(duplicateCheck.details['slot']).toBe('check:c1');

    const duplicateEvidence = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: [
          { type: 'submit_evidence', uri: 'artifact://same' },
          { type: 'submit_evidence', uri: 'artifact://same' },
        ],
      }),
    );
    expect(duplicateEvidence.code).toBe('DUPLICATE');

    const appended = parseWorkSubmission({
      schemaVersion: SUBMISSION_SCHEMA_VERSION,
      reason: 'x',
      operations: [
        { type: 'add_progress_record', kind: 'implementation', content: 'a' },
        { type: 'add_progress_record', kind: 'exploration', content: 'b' },
      ],
    });
    expect(appended.operations).toHaveLength(2);
  });

  it('上限：操作条数与单条证据引用都按声明上限拒绝', () => {
    const tooManyEvidence = catchDomainError(() =>
      parseWorkSubmission({
        schemaVersion: SUBMISSION_SCHEMA_VERSION,
        reason: 'x',
        operations: [
          {
            type: 'record_verification',
            criterionId: 'c1',
            method: 'test',
            outcome: 'unknown',
            attempt: 'x',
            reason: 'x',
            evidenceIds: Array.from(
              { length: VERIFICATION_EVIDENCE_LIMIT + 1 },
              (_, index) => `evidence-${index}`,
            ),
          },
        ],
      }),
    );
    expect(tooManyEvidence.code).toBe('INVALID_ARGUMENT');
    expect(tooManyEvidence.details['limit']).toBe(VERIFICATION_EVIDENCE_LIMIT);
  });

  it('按作业单校验：过期基线、未声明槽位、跨事项引用都在落库前拒绝', () => {
    const svc = makeService('作业单校验项目');
    const item = addNode(svc, svc.rootId, '登录事项');
    const criterion = addCriterion(svc, item, '登录失败有提示');
    const other = addNode(svc, svc.rootId, '支付事项');
    const otherCriterion = addCriterion(svc, other, '支付失败有提示');

    const assignment = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    const before = JSON.stringify(svc.state);

    const stale = catchDomainError(() =>
      compileWorkSubmission(
        svc.state,
        {
          item,
          proposalId: 'proposal-assignment-stale',
          assignment,
          submission: {
            schemaVersion: SUBMISSION_SCHEMA_VERSION,
            reason: 'x',
            baseRevision: assignment.revision + 1,
            operations: [
              { type: 'add_progress_record', kind: 'implementation', content: 'x' },
            ],
          },
        },
        assignmentContext(),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.details['code']).toBe('baseline_stale');
    // 预演失败不落库。
    expect(JSON.stringify(svc.state)).toBe(before);

    const trimmed = {
      ...assignment,
      submission: {
        ...assignment.submission,
        operations: assignment.submission.operations.filter(
          (entry) => entry.type !== 'submit_evidence',
        ),
      },
    };
    const undeclared = catchDomainError(() =>
      compileWorkSubmission(
        svc.state,
        {
          item,
          proposalId: 'proposal-assignment-slot',
          assignment: trimmed,
          submission: {
            schemaVersion: SUBMISSION_SCHEMA_VERSION,
            reason: 'x',
            baseRevision: assignment.revision,
            operations: [{ type: 'submit_evidence', uri: 'artifact://x' }],
          },
        },
        assignmentContext(),
      ),
    );
    expect(undeclared.code).toBe('INVALID_ARGUMENT');
    expect(undeclared.message).toContain('不在作业单槽位内');

    const foreignCriterion = catchDomainError(() =>
      compileWorkSubmission(
        svc.state,
        {
          item,
          proposalId: 'proposal-assignment-ref',
          submission: {
            schemaVersion: SUBMISSION_SCHEMA_VERSION,
            reason: 'x',
            operations: [
              { type: 'submit_evidence', uri: 'artifact://x', criterionIds: [otherCriterion] },
            ],
          },
        },
        assignmentContext(),
      ),
    );
    expect(foreignCriterion.code).toBe('NODE_NOT_FOUND');
    expect(foreignCriterion.details['criterionId']).toBe(otherCriterion);

    // 合法引用仍然通过。
    const ok = compileWorkSubmission(
      svc.state,
      {
        item,
        proposalId: 'proposal-assignment-ok',
        assignment,
        submission: {
          schemaVersion: SUBMISSION_SCHEMA_VERSION,
          reason: 'x',
          baseRevision: assignment.revision,
          operations: [
            { type: 'submit_evidence', uri: 'artifact://ok', criterionIds: [criterion] },
          ],
        },
      },
      assignmentContext(),
    );
    expect(ok.ok).toBe(true);
  });

  it('round 分节：带当前 / 上一回合与遗留项；没有回合时字段省略', () => {
    const svc = makeService('回合作业单');
    const item = addNode(svc, svc.rootId, '登录事项');
    addCriterion(svc, item, '能登录');

    const without = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    expect(without.round).toBeUndefined();
    expect(Object.keys(without)).not.toContain('round');

    svc.dispatch({ type: 'open_round', itemId: item, intent: '排查登录', reason: '开始' });
    const opened = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    expect(opened.round?.open?.intent).toBe('排查登录');
    expect(opened.round?.previous).toBeNull();
    expect(opened.round?.closedTotal).toBe(0);

    svc.dispatch({ type: 'close_round', itemId: item, summary: '登录修好', reason: '完成' });
    const closed = buildWorkAssignment(svc.state, item, { generatedAt: GENERATED_AT });
    expect(closed.round?.open).toBeNull();
    expect(closed.round?.previous?.close?.summary).toBe('登录修好');
    expect(closed.round?.previous?.window.total).toBeGreaterThanOrEqual(0);
    expect(closed.round?.closedTotal).toBe(1);
    expect(closed.round?.unresolved.openQuestions.total).toBeGreaterThan(0);

    // limit 同样约束遗留项分节。
    const limited = buildWorkAssignment(svc.state, item, {
      generatedAt: GENERATED_AT,
      limit: 1,
    });
    expect(limited.round!.unresolved.openQuestions.entries.length).toBeLessThanOrEqual(1);
  });
});
