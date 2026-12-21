import { PassThrough, type Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  ANSWER_DRAFT_SCHEMA_VERSION,
  ASK_FACT_SECTION_IDS,
  CAPTURE_DRAFT_SCHEMA_VERSION,
  CASE_NARRATIVE_SCHEMA_VERSION,
  CHALLENGE_CONTEXT_SCHEMA_VERSION,
  CHALLENGE_DRAFT_OPERATION_LIMIT,
  CHALLENGE_DRAFT_SCHEMA_VERSION,
  CONVERGE_DRAFT_COMMAND_TYPES,
  CONVERGE_DRAFT_FORBIDDEN_COMMAND_TYPES,
  CONVERGE_DRAFT_SCHEMA_VERSION,
  CONVERGE_STAGES,
  CONVERGE_STAGE_LIMIT,
  CONVERGE_STAGE_LIMIT_MAX,
  COVER_DRAFT_SCHEMA_VERSION,
  DECISION_DRAFT_SCHEMA_VERSION,
  DELEGATION_FORBIDDEN_COMMANDS,
  DELEGATION_GRANT_CODES,
  DomainError,
  EXPERIENCE_DRAFT_SCHEMA_VERSION,
  INCEPTION_CONTEXT_SCHEMA_VERSION,
  INCEPTION_DRAFT_SCHEMA_VERSION,
  MEMORY_DRAFT_SCHEMA_VERSION,
  PARALLEL_DRAFT_SCHEMA_VERSION,
  PLAN_REVIEW_SCHEMA_VERSION,
  PROMISE_DRAFT_SCHEMA_VERSION,
  PROMISE_PROOF_LIMIT,
  PROMISE_PROOF_LIMIT_MAX,
  PROPOSAL_COMMAND_LIMIT,
  REALITY_CONTEXT_SCHEMA_VERSION,
  REALITY_DRAFT_SCHEMA_VERSION,
  REPLAN_DRAFT_SCHEMA_VERSION,
  ProjectService,
  REQUIREMENT_DRAFT_SCHEMA_VERSION,
  SOURCE_CONTEXT_SCHEMA_VERSION,
  SOURCE_DRAFT_SCHEMA_VERSION,
  SUBMISSION_SCHEMA_VERSION,
  VERIFICATION_DRAFT_SCHEMA_VERSION,
  askFactIds,
  buildAskContext,
  buildAuditContext,
  buildCaptureContext,
  buildCase,
  buildConverge,
  buildCoverContext,
  buildDeliveryJudgment,
  buildDecisionContext,
  buildExperienceContext,
  buildInceptionContext,
  buildJudgment,
  buildMemoryReview,
  buildParallelContext,
  buildPlanReview,
  buildPromiseProof,
  buildPromiseReview,
  buildRealityContext,
  buildRequirementContext,
  buildRound,
  buildScope,
  buildSourceContext,
  buildVerificationContext,
  buildWorkAssignment,
  caseFactIds,
  createSequentialIds,
  createSteppingClock,
  findProposal,
  latestDelegationPolicy,
  nextCase,
  openRoundOf,
  projectDecisions,
  projectProposals,
  replanSignalRef,
  roundStart,
  type AgentToolBackend,
  type AgentToolDispatchResult,
  type Case,
  type Command,
  type ExperienceScenarioInput,
  type PlanReviewAction,
  type ProjectState,
} from '@project-engine/core';
import { commandRequestSchema } from '@project-engine/schema';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HubClient } from '../src/client.js';
import {
  ASK_CONTEXT_DEFAULT_LIMIT,
  JSON_RPC_ERROR_CODES,
  MCP_LATEST_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  PROMISE_PROOF_DEFAULT_LIMIT,
  REQUIREMENT_CONTEXT_DEFAULT_LIMIT,
  createHubAgentBackend,
  createMcpSession,
  runMcpServer,
  type JsonRpcResponse,
} from '../src/mcp.js';

const FIXED_NOW = '2026-12-01T00:00:00.000Z';

function makeProject() {
  const svc = ProjectService.create(
    { name: '示例项目', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock('2026-11-24T09:00:00.000Z'),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
  const events = svc.dispatch({
    type: 'create_node',
    parentId: svc.rootId,
    input: { name: '实现登录', type: 'task', status: 'in_progress' },
  });
  const itemId = events.find((event) => event.type === 'item.created')?.nodeId;
  if (!itemId) throw new Error('测试事项创建失败');
  const dispatch = vi.fn(
    async (command: Command, expectedRevision?: number): Promise<AgentToolDispatchResult> => {
      if (expectedRevision !== undefined && expectedRevision !== svc.revision) {
        throw new DomainError('VERSION_CONFLICT', '修订号冲突', {
          expected: expectedRevision,
          actual: svc.revision,
        });
      }
      const committed = svc.dispatch(command);
      return { revision: svc.revision, events: committed };
    },
  );
  const backend: AgentToolBackend = {
    getState: async () => svc.state,
    dispatch,
    now: () => FIXED_NOW,
  };
  return { svc, itemId, backend, dispatch };
}

/** 在默认项目上开启一个回合；返回回合 id 与同一个内存后端。 */
function makeRoundProject() {
  const project = makeProject();
  const opened = project.svc.dispatch({
    type: 'open_round',
    itemId: project.itemId,
    intent: '修复登录',
    reason: '开始一轮',
  });
  const roundId = opened[0]!.payload['roundId'] as string;
  return { ...project, roundId };
}

/** 最小 submission/v1：一条实现进度记录。 */
function makeSubmission(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 'submission/v1',
    reason: '提交结果',
    operations: [{ type: 'add_progress_record', kind: 'implementation', content: '修复登录' }],
    ...overrides,
  };
}

function makeScopeProject() {
  const project = makeProject();
  const { svc } = project;
  const versionId = svc.rootId;
  svc.dispatch({
    type: 'update_node',
    nodeId: versionId,
    patch: { goal: '这一版交付范围' },
  });
  const goalId = svc.dispatch({
    type: 'create_goal',
    name: '目标 A',
    content: '目标 A 的内容',
    scope: 'version',
    versionId,
  })[0]!.nodeId!;
  svc.dispatch({
    type: 'record_alignment',
    versionId,
    promise: '这一版交付范围',
    clauses: [
      { key: 'c1', text: '已覆盖子句', goalIds: [goalId] },
      { key: 'c2', text: '未覆盖子句', goalIds: [] },
    ],
    supportGoals: [],
    reason: '核对版本交付与目标映射',
  });
  return { ...project, versionId, goalId };
}

async function callToolFrame(
  session: ReturnType<typeof createMcpSession>,
  name: string,
  args: Record<string, unknown>,
  id: number | string = 1,
): Promise<JsonRpcResponse> {
  const response = await session.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (response === null) throw new Error(`工具 ${name} 没有响应`);
  return response;
}

async function runChunks(
  backend: AgentToolBackend,
  chunks: string[],
): Promise<{ frames: JsonRpcResponse[]; text: string }> {
  const input = new PassThrough();
  const written: string[] = [];
  const output = {
    write(chunk: string | Uint8Array) {
      written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    },
  } as unknown as Writable;
  const done = runMcpServer({ backend, input, output });
  for (const chunk of chunks) input.write(chunk);
  input.end();
  await done;
  const text = written.join('');
  const frames = text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as JsonRpcResponse);
  return { frames, text };
}

function toolPayload(frame: JsonRpcResponse): {
  text: string;
  isError: boolean;
  parsed: Record<string, unknown>;
} {
  if (!('result' in frame)) throw new Error(`期望 result 帧：${JSON.stringify(frame)}`);
  const result = frame.result as {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  const text = result.content[0]?.text ?? '';
  return {
    text,
    isError: result.isError === true,
    parsed: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('MCP stdio 协议帧', () => {
  it('initialize 协商版本、返回 tools 能力与 serverInfo；通知不响应；ping 空结果', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    for (const version of MCP_PROTOCOL_VERSIONS) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: version,
        method: 'initialize',
        params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 't', version: '1' } },
      });
      expect(response).not.toBeNull();
      const result = (response as { result: Record<string, unknown> }).result;
      expect(result['protocolVersion']).toBe(version);
      expect(result['capabilities']).toMatchObject({ tools: {} });
      expect(result['serverInfo']).toMatchObject({ name: 'rdhub', version: '0.1.0' });
    }

    const negotiated = await session.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'initialize',
      params: { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    });
    expect((negotiated as { result: { protocolVersion: string } }).result.protocolVersion).toBe(
      MCP_LATEST_PROTOCOL_VERSION,
    );

    expect(
      await session.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    ).toBeNull();
    expect(await session.handleMessage({ jsonrpc: '2.0', method: 'notifications/unknown' })).toBeNull();
    expect(
      await session.handleMessage({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
        params: {},
      }),
    ).toBeNull();

    const ping = await session.handleMessage({ jsonrpc: '2.0', id: 10, method: 'ping' });
    expect(ping).toEqual({ jsonrpc: '2.0', id: 10, result: {} });
  });

  it('协议错误：未知方法 -32601、坏 JSON -32700、缺参数 -32602', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    const unknownMethod = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'resources/list',
    });
    expect(unknownMethod).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      error: { code: JSON_RPC_ERROR_CODES.methodNotFound },
    });

    expect(
      await session.handleMessage({ jsonrpc: '2.0', method: 'resources/list' }),
    ).toBeNull();

    const badJson = await session.handleLine('{"jsonrpc": "2.0", ');
    expect(badJson).not.toBeNull();
    expect(JSON.parse(badJson as string)).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: JSON_RPC_ERROR_CODES.parseError },
    });

    const missingInitializeParams = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
    });
    expect(missingInitializeParams).toMatchObject({
      id: 2,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const missingVersion = await session.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'initialize',
      params: {},
    });
    expect(missingVersion).toMatchObject({
      id: 3,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const missingCallParams = await session.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
    });
    expect(missingCallParams).toMatchObject({
      id: 4,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const missingToolName = await session.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { arguments: {} },
    });
    expect(missingToolName).toMatchObject({
      id: 5,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const missingRequiredArgs = await session.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'record_progress', arguments: { item: '实现登录' } },
    });
    expect(missingRequiredArgs).toMatchObject({
      id: 6,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const extraArgs = await session.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'get_project_context', arguments: { project: 'p1' } },
    });
    expect(extraArgs).toMatchObject({
      id: 7,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });

  it('tools/list 返回固定六十三个工具，schema 明确 additionalProperties:false', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);
    const response = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    });
    if (!response || !('result' in response)) throw new Error('期望 tools/list result');
    const tools = (response.result as { tools: Array<Record<string, unknown>> }).tools;
    expect(tools.map((tool) => tool['name'])).toEqual([
      'get_project_context',
      'next_work',
      'item_brief',
      'record_progress',
      'record_evidence',
      'declare_contract',
      'ask_inquiry',
      'record_change',
      'check_plan',
      'propose_plan',
      'memory_review',
      'propose_memory',
      'challenge_context',
      'propose_challenge',
      'verification_context',
      'propose_verification',
      'cover_context',
      'propose_cover',
      'parallel_context',
      'propose_parallel',
      'shift_context',
      'propose_shift',
      'shift_report',
      'source_context',
      'propose_source',
      'plan_review',
      'propose_replan',
      'inception_context',
      'propose_inception',
      'get_scope_context',
      'record_scope_decision',
      'review_draft',
      'judge_item',
      'judge_delivery',
      'propose_review',
      'audit_context',
      'propose_audit',
      'promise_review',
      'promise_proof',
      'propose_promise',
      'capture_context',
      'propose_capture',
      'experience_context',
      'propose_experience',
      'ask_context',
      'propose_answer',
      'converge_context',
      'propose_convergence',
      'requirement_context',
      'propose_requirement',
      'reality_context',
      'propose_reality',
      'work_assignment',
      'propose_submission',
      'delegation_context',
      'decision_context',
      'propose_decision',
      'round_context',
      'round_start',
      'propose_round_close',
      'propose_round_finish',
      'next_case',
      'case_narrative',
    ]);
    // 只有读取 / 提案入口：不暴露完成、批准、应用、裁决或删除工具。
    expect(
      tools
        .map((tool) => String(tool['name']))
        .filter((name) => /complete|approve|apply|resolve|delete/.test(name)),
    ).toEqual([]);
    for (const tool of tools) {
      expect(typeof tool['description']).toBe('string');
      const schema = tool['inputSchema'] as Record<string, unknown>;
      expect(schema['additionalProperties']).toBe(false);
      expect(schema['type']).toBe('object');
    }
    const reviewDraft = tools.find((tool) => tool['name'] === 'review_draft')!;
    expect(reviewDraft['description']).toContain('只读');
    expect(reviewDraft['description']).toContain('不应用');
    expect(reviewDraft['description']).toContain('不改变项目');
    const promiseProof = tools.find((tool) => tool['name'] === 'promise_proof')!;
    expect(promiseProof['description']).toContain('事实与投影');
    expect(promiseProof['description']).toContain('不是审查结论或验收通过');
    for (const name of ['converge_context', 'propose_convergence']) {
      const converge = tools.find((tool) => tool['name'] === name)!;
      expect(converge['description']).toContain('不是验收、不是裁决、不是自动执行');
    }
    const requirementContext = tools.find((tool) => tool['name'] === 'requirement_context')!;
    expect(requirementContext['description']).toContain('只读');
    expect(requirementContext['description']).toContain('不写库');
    const proposeRequirement = tools.find((tool) => tool['name'] === 'propose_requirement')!;
    expect(proposeRequirement['description']).toContain('不批准');
    expect(proposeRequirement['description']).toContain('不应用');
    const realityContext = tools.find((tool) => tool['name'] === 'reality_context')!;
    expect(realityContext['description']).toContain('只读');
    expect(realityContext['description']).toContain('不接受 git 参数');
    expect(
      Object.keys((realityContext['inputSchema'] as { properties: object }).properties),
    ).toEqual(['version', 'limit']);
    const proposeReality = tools.find((tool) => tool['name'] === 'propose_reality')!;
    expect(proposeReality['description']).toContain('不批准');
    expect(proposeReality['description']).toContain('不应用');
    const workAssignment = tools.find((tool) => tool['name'] === 'work_assignment')!;
    expect(workAssignment['description']).toContain('只读');
    expect(workAssignment['description']).toContain('不写库');
    expect(
      Object.keys((workAssignment['inputSchema'] as { properties: object }).properties),
    ).toEqual(['item', 'limit']);
    const proposeSubmission = tools.find((tool) => tool['name'] === 'propose_submission')!;
    expect(proposeSubmission['description']).toContain('不批准');
    expect(proposeSubmission['description']).toContain('不应用');
    expect(proposeSubmission['description']).toContain('record_proposal');
    const delegationContext = tools.find((tool) => tool['name'] === 'delegation_context')!;
    expect(delegationContext['description']).toContain('只读');
    expect(delegationContext['description']).toContain('不写库');
    expect(delegationContext['description']).toContain('不记录 / 撤销授权');
    expect(
      Object.keys((delegationContext['inputSchema'] as { properties: object }).properties),
    ).toEqual([]);
    // 只注册读入口：没有任何记录 / 撤销授权、批准、应用或裁决工具。
    expect(
      tools.map((tool) => String(tool['name'])).filter((name) => name.includes('delegation')),
    ).toEqual(['delegation_context']);
    expect(tools.map((tool) => String(tool['name']))).not.toContain('record_delegation_policy');
    expect(tools.map((tool) => String(tool['name']))).not.toContain('revoke_delegation_policy');
    const decisionContext = tools.find((tool) => tool['name'] === 'decision_context')!;
    expect(decisionContext['description']).toContain('只读');
    expect(decisionContext['description']).toContain('不写库');
    expect(
      Object.keys((decisionContext['inputSchema'] as { properties: object }).properties),
    ).toEqual(['target', 'version', 'limit']);
    const proposeDecision = tools.find((tool) => tool['name'] === 'propose_decision')!;
    expect(proposeDecision['description']).toContain('record_proposal');
    expect(proposeDecision['description']).toContain('不批准');
    expect(proposeDecision['description']).toContain('不应用');
    expect(
      Object.keys((proposeDecision['inputSchema'] as { properties: object }).properties),
    ).toEqual(['draft', 'dryRun']);
    const roundContext = tools.find((tool) => tool['name'] === 'round_context')!;
    expect(roundContext['description']).toContain('只读');
    expect(roundContext['description']).toContain('不写库');
    expect(
      Object.keys((roundContext['inputSchema'] as { properties: object }).properties),
    ).toEqual(['item', 'limit']);
    const proposeRoundClose = tools.find((tool) => tool['name'] === 'propose_round_close')!;
    expect(proposeRoundClose['description']).toContain('record_proposal');
    expect(proposeRoundClose['description']).toContain('不批准');
    expect(proposeRoundClose['description']).toContain('不应用');
    expect(proposeRoundClose['description']).toContain('round.closed');
    expect(
      Object.keys((proposeRoundClose['inputSchema'] as { properties: object }).properties),
    ).toEqual([
      'item',
      'summary',
      'reason',
      'proposalId',
      'planId',
      'intent',
      'expectedRevision',
      'dryRun',
    ]);
    const roundStartTool = tools.find((tool) => tool['name'] === 'round_start')!;
    expect(roundStartTool['description']).toContain('open_round');
    expect(roundStartTool['description']).toContain('intentMismatch');
    expect(
      Object.keys((roundStartTool['inputSchema'] as { properties: object }).properties),
    ).toEqual(['item', 'intent', 'reason', 'limit']);
    const proposeRoundFinish = tools.find((tool) => tool['name'] === 'propose_round_finish')!;
    expect(proposeRoundFinish['description']).toContain('record_proposal');
    expect(proposeRoundFinish['description']).toContain('不批准');
    expect(proposeRoundFinish['description']).toContain('不应用');
    expect(proposeRoundFinish['description']).toContain('round.closed');
    expect(
      Object.keys((proposeRoundFinish['inputSchema'] as { properties: object }).properties),
    ).toEqual([
      'item',
      'submission',
      'summary',
      'reason',
      'proposalId',
      'planId',
      'intent',
      'expectedRevision',
      'dryRun',
    ]);
    const nextCaseTool = tools.find((tool) => tool['name'] === 'next_case')!;
    expect(nextCaseTool['description']).toContain('只读');
    expect(nextCaseTool['description']).toContain('不批准');
    expect(nextCaseTool['description']).toContain('不驳回');
    expect(nextCaseTool['description']).toContain('不应用');
    expect(nextCaseTool['description']).toContain('不接受叙事注入');
    expect(
      Object.keys((nextCaseTool['inputSchema'] as { properties: object }).properties),
    ).toEqual(['target', 'version']);
    const caseNarrativeTool = tools.find((tool) => tool['name'] === 'case_narrative')!;
    expect(caseNarrativeTool['description']).toContain('只读');
    expect(caseNarrativeTool['description']).toContain('不保存叙事');
    expect(caseNarrativeTool['description']).toContain('不批准');
    expect(caseNarrativeTool['description']).toContain('不驳回');
    expect(caseNarrativeTool['description']).toContain('不应用');
    expect(caseNarrativeTool['description']).toContain('不裁决');
    expect(
      Object.keys((caseNarrativeTool['inputSchema'] as { properties: object }).properties),
    ).toEqual(['target', 'version', 'narrative']);
    // 只注册读 / 校验入口：没有批准 / 驳回 / 应用案件的工具。
    expect(
      tools
        .map((tool) => String(tool['name']))
        .filter((name) => /^(approve|reject|apply)_case$/.test(name)),
    ).toEqual([]);
    const challengeContext = tools.find((tool) => tool['name'] === 'challenge_context')!;
    expect(challengeContext['description']).toContain('只读');
    expect(challengeContext['description']).toContain('不写库');
    expect(challengeContext['description']).toContain('不作为门禁');
    const proposeChallenge = tools.find((tool) => tool['name'] === 'propose_challenge')!;
    expect(proposeChallenge['description']).toContain('不批准');
    expect(proposeChallenge['description']).toContain('不应用');
    expect(proposeChallenge['description']).toContain('裁决');
    expect(
      tools.map((tool) => String(tool['name'])).filter((name) => name.includes('challenge')),
    ).toEqual(['challenge_context', 'propose_challenge']);
    const verificationContext = tools.find((tool) => tool['name'] === 'verification_context')!;
    expect(verificationContext['description']).toContain('只读');
    expect(verificationContext['description']).toContain('不写库');
    expect(verificationContext['description']).toContain('不作为门禁');
    expect(
      Object.keys((verificationContext['inputSchema'] as { properties: object }).properties),
    ).toEqual(['item', 'limit']);
    const proposeVerification = tools.find((tool) => tool['name'] === 'propose_verification')!;
    expect(proposeVerification['description']).toContain('不批准');
    expect(proposeVerification['description']).toContain('不应用');
    expect(proposeVerification['description']).toContain('record_verification');
    expect(
      tools.map((tool) => String(tool['name'])).filter((name) => name.includes('verification')),
    ).toEqual(['verification_context', 'propose_verification']);
    const coverContext = tools.find((tool) => tool['name'] === 'cover_context')!;
    expect(coverContext['description']).toContain('只读');
    expect(coverContext['description']).toContain('不写库');
    expect(coverContext['description']).toContain('场景不可用时显式报错');
    expect(
      Object.keys((coverContext['inputSchema'] as { properties: object }).properties),
    ).toEqual(['version', 'limit']);
    const proposeCover = tools.find((tool) => tool['name'] === 'propose_cover')!;
    expect(proposeCover['description']).toContain('record_proposal');
    expect(proposeCover['description']).toContain('不批准');
    expect(proposeCover['description']).toContain('不应用');
    expect(proposeCover['description']).toContain('场景不可用时显式报错');
    expect(
      Object.keys((proposeCover['inputSchema'] as { properties: object }).properties),
    ).toEqual(['draft', 'dryRun']);
    // 只注册读 / 提案入口：没有批准、应用、场景写入、完成或裁决工具。
    expect(
      tools
        .map((tool) => String(tool['name']))
        .filter((name) => /^(approve|apply|complete|resolve|record)_cover$|^cover_(write|approve|apply)$/.test(name)),
    ).toEqual([]);
    const parallelContext = tools.find((tool) => tool['name'] === 'parallel_context')!;
    expect(parallelContext['description']).toContain('只读');
    expect(parallelContext['description']).toContain('不写库');
    expect(parallelContext['description']).toContain('认领仍由人执行 CLI');
    expect(
      Object.keys((parallelContext['inputSchema'] as { properties: object }).properties),
    ).toEqual(['version', 'limit']);
    const proposeParallel = tools.find((tool) => tool['name'] === 'propose_parallel')!;
    expect(proposeParallel['description']).toContain('record_proposal');
    expect(proposeParallel['description']).toContain('只成案');
    expect(proposeParallel['description']).toContain('不批准');
    expect(proposeParallel['description']).toContain('不应用');
    expect(
      Object.keys((proposeParallel['inputSchema'] as { properties: object }).properties),
    ).toEqual(['draft', 'dryRun']);
    // 只注册读 / 提案入口：没有认领、交还、批准、应用、完成或裁决工具。
    expect(
      tools.map((tool) => String(tool['name'])).filter((name) => name.includes('parallel')),
    ).toEqual(['parallel_context', 'propose_parallel']);
    const sourceContext = tools.find((tool) => tool['name'] === 'source_context')!;
    expect(sourceContext['description']).toContain('只读');
    expect(sourceContext['description']).toContain('不写库');
    expect(sourceContext['description']).toContain('buildSourceContext');
    expect(
      Object.keys((sourceContext['inputSchema'] as { properties: object }).properties),
    ).toEqual(['version', 'limit']);
    const proposeSource = tools.find((tool) => tool['name'] === 'propose_source')!;
    expect(proposeSource['description']).toContain('record_proposal');
    expect(proposeSource['description']).toContain('只成案');
    expect(proposeSource['description']).toContain('不批准');
    expect(proposeSource['description']).toContain('不应用');
    expect(
      Object.keys((proposeSource['inputSchema'] as { properties: object }).properties),
    ).toEqual(['draft', 'dryRun']);
    // 只注册读 / 提案入口：没有批准、应用、完成 / 取消 / 删除入口。
    expect(
      tools.map((tool) => String(tool['name'])).filter((name) => name.includes('source')),
    ).toEqual(['source_context', 'propose_source']);
    const inceptionContext = tools.find((tool) => tool['name'] === 'inception_context')!;
    expect(inceptionContext['description']).toContain('只读');
    expect(inceptionContext['description']).toContain('不写库');
    expect(inceptionContext['description']).toContain('buildInceptionContext');
    expect(
      Object.keys((inceptionContext['inputSchema'] as { properties: object }).properties),
    ).toEqual(['version', 'source', 'limit']);
    const proposeInception = tools.find((tool) => tool['name'] === 'propose_inception')!;
    expect(proposeInception['description']).toContain('record_proposal');
    expect(proposeInception['description']).toContain('只成案');
    expect(proposeInception['description']).toContain('不批准');
    expect(proposeInception['description']).toContain('不应用');
    expect(
      Object.keys((proposeInception['inputSchema'] as { properties: object }).properties),
    ).toEqual(['draft', 'dryRun']);
    // 只注册读 / 提案入口：没有批准、应用、完成 / 取消 / 删除 / 改状态入口。
    expect(
      tools.map((tool) => String(tool['name'])).filter((name) => name.includes('inception')),
    ).toEqual(['inception_context', 'propose_inception']);
  });

  it('judge_item 与 core buildJudgment 同源：非 review 明确 null，review 给出请求且只读', async () => {
    const { svc, itemId, backend } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const notReview = toolPayload(await callToolFrame(session, 'judge_item', { item: itemId }));
    expect(notReview.isError).toBe(false);
    expect(notReview.parsed['decision']).toBeNull();
    expect(notReview.parsed['reason']).toContain('in_progress');
    expect(notReview.parsed['sources']).toEqual({
      brief: 'brief/v1',
      review: 'review/v1',
      findings: 'finding/v1',
    });

    svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'review' });
    const reviewRevision = svc.revision;
    const reviewEvents = svc.state.events.length;
    const frame = toolPayload(await callToolFrame(session, 'judge_item', { item: itemId }));
    expect(frame.isError).toBe(false);
    expect(frame.parsed['decision']).not.toBeNull();
    expect(frame.parsed).toEqual(
      JSON.parse(
        JSON.stringify(buildJudgment(svc.state, itemId, { generatedAt: FIXED_NOW })),
      ) as Record<string, unknown>,
    );

    // 只读：工具调用不产生事件、不推进 revision。
    expect(svc.state.events.length).toBe(reviewEvents);
    expect(svc.revision).toBe(reviewRevision);
    expect(svc.revision).toBeGreaterThan(revision);
    expect(svc.state.events.length).toBeGreaterThan(eventCount);
  });

  it('judge_delivery 与 core buildDeliveryJudgment 同源：只读，hold 不自动解除', async () => {
    const { svc, backend } = makeProject();
    const session = createMcpSession(backend);
    const versionId = svc.rootId;
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const frame = toolPayload(await callToolFrame(session, 'judge_delivery', { version: versionId }));
    expect(frame.isError).toBe(false);
    expect(frame.parsed).toEqual(
      JSON.parse(
        JSON.stringify(buildDeliveryJudgment(svc.state, versionId, { generatedAt: FIXED_NOW })),
      ) as Record<string, unknown>,
    );
    expect(frame.parsed['targetKind']).toBe('version');
    expect(frame.parsed['ship']).toMatchObject({ state: 'missing', current: false });

    // 记录 hold 后工具原样返回 hold，不自动解除。
    svc.dispatch({
      type: 'record_delivery',
      versionId,
      decision: 'hold',
      reason: '暂缓',
    });
    const held = toolPayload(
      await callToolFrame(session, 'judge_delivery', { version: versionId }, 2),
    );
    expect((held.parsed['ship'] as Record<string, unknown>)['state']).toBe('hold');

    // 只读：工具调用不产生额外事件、不推进 revision。
    expect(svc.state.events.length).toBe(eventCount + 1);
    expect(svc.revision).toBe(revision + 1);
  });

  it('tools/call 领域错误与未知工具返回 isError:true 的 text 内容，不是 JSON-RPC error', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    const duplicate = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'record_progress', arguments: { item: '不存在', value: 0.5, reason: 'x' } },
    });
    expect(duplicate).not.toBeNull();
    expect('result' in (duplicate as JsonRpcResponse)).toBe(true);
    const missing = toolPayload(duplicate as JsonRpcResponse);
    expect(missing.isError).toBe(true);
    expect(missing.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof missing.parsed['message']).toBe('string');
    expect(missing.parsed['details']).toBeTruthy();

    const outOfRange = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'record_progress', arguments: { item: '实现登录', value: 1.5, reason: 'x' } },
    });
    const rangeError = toolPayload(outOfRange as JsonRpcResponse);
    expect(rangeError.isError).toBe(true);
    expect(rangeError.parsed['code']).toBe('INVALID_ARGUMENT');

    const unknownTool = await session.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'unknown_tool', arguments: {} },
    });
    const unknown = toolPayload(unknownTool as JsonRpcResponse);
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('INVALID_ARGUMENT');
    expect(unknown.parsed['details']).toMatchObject({ tool: 'unknown_tool' });
  });

  it('同一输入稳定输出', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);
    const line = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_project_context', arguments: {} },
    });
    const first = await session.handleLine(line);
    const second = await session.handleLine(line);
    expect(second).toBe(first);

    const listLine = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(await session.handleLine(listLine)).toBe(await session.handleLine(listLine));
  });

  it('分块输入：跨 chunk 拼接帧，EOF 余量也处理，stdout 全为 JSON-RPC 帧', async () => {
    const { backend } = makeProject();
    const { frames, text } = await runChunks(backend, [
      '{"jsonrpc":"2.0","id":1,"meth',
      'od":"ping"}\n{"jsonrpc":"2.0",',
      '"method":"notifications/initialized"}\n',
      '{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n',
      '{"jsonrpc":"2.0","id":3,"method":"ping"}',
    ]);
    expect(frames.map((frame) => frame.id)).toEqual([1, 2, 3]);
    expect(frames[0]).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    for (const line of text.split('\n').filter((entry) => entry.length > 0)) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  it('坏 JSON 帧：返回 -32700 且不中断后续帧', async () => {
    const { backend } = makeProject();
    const { frames } = await runChunks(backend, [
      'not-json\n',
      '{"jsonrpc":"2.0","id":2,"method":"ping"}\n',
    ]);
    expect(frames).toHaveLength(2);
    expect(frames[0]).toMatchObject({
      jsonrpc: '2.0',
      id: null,
      error: { code: JSON_RPC_ERROR_CODES.parseError },
    });
    expect(frames[1]).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  });

  it('固定会话 Demo：initialize → tools/list → get_project_context → next_work → item_brief → record_evidence → get_project_context', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const initialRevision = svc.revision;
    const requests = [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: MCP_LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'demo', version: '1' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_project_context', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'next_work', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'item_brief', arguments: { item: '实现登录' } },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'record_evidence',
          arguments: {
            item: '实现登录',
            uri: '  repo://docs/login-report  ',
            description: '登录测试报告',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'get_project_context', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'item_brief', arguments: { item: '实现登录' } },
      },
    ];
    const input = `${requests.map((request) => JSON.stringify(request)).join('\n')}\n`;
    const { frames, text } = await runChunks(backend, [input]);

    expect(frames).toHaveLength(8);
    expect(text.endsWith('\n')).toBe(true);
    expect(frames[0]).toMatchObject({
      id: 1,
      result: { protocolVersion: MCP_LATEST_PROTOCOL_VERSION, capabilities: { tools: {} } },
    });

    const before = toolPayload(frames[2] as JsonRpcResponse);
    expect(before.isError).toBe(false);
    expect(before.parsed['projectName']).toBe('示例项目');
    expect(before.parsed['revision']).toBe(initialRevision);
    const beforeHandoff = before.parsed['handoff'] as {
      schemaVersion: string;
      revision: number;
      next: { readyItems: Array<{ id: string; progress: number | null }> };
    };
    expect(beforeHandoff.schemaVersion).toBe('handoff/v1');
    expect(beforeHandoff.revision).toBe(initialRevision);
    const beforeItem = beforeHandoff.next.readyItems.find((entry) => entry.id === itemId);
    expect(beforeItem?.progress).toBeNull();

    const work = toolPayload(frames[3] as JsonRpcResponse);
    expect(work.isError).toBe(false);
    expect(work.parsed['revision']).toBe(initialRevision);
    const workItems = work.parsed['items'] as Array<{ id: string }>;
    expect(workItems.map((entry) => entry.id)).toEqual([itemId]);

    const briefBefore = toolPayload(frames[4] as JsonRpcResponse);
    expect(briefBefore.isError).toBe(false);
    const briefBeforeData = briefBefore.parsed['brief'] as {
      target: { id: string };
      evidence: Array<{ uri: string }>;
    };
    expect(briefBeforeData.target.id).toBe(itemId);
    expect(briefBeforeData.evidence).toEqual([]);

    const written = toolPayload(frames[5] as JsonRpcResponse);
    expect(written.isError).toBe(false);
    expect(written.parsed['revision']).toBe(initialRevision + 1);
    expect(written.parsed['itemId']).toBe(itemId);
    expect(Array.isArray(written.parsed['eventIds'])).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'repo://docs/login-report',
      description: '登录测试报告',
    });

    const after = toolPayload(frames[6] as JsonRpcResponse);
    expect(after.isError).toBe(false);
    expect(after.parsed['revision']).toBe(initialRevision + 1);
    const afterHandoff = after.parsed['handoff'] as typeof beforeHandoff;
    expect(afterHandoff.revision).toBe(initialRevision + 1);
    const afterItem = afterHandoff.next.readyItems.find((entry) => entry.id === itemId);
    expect(afterItem?.progress).toBeNull();

    const briefAfter = toolPayload(frames[7] as JsonRpcResponse);
    expect(briefAfter.isError).toBe(false);
    const briefAfterData = briefAfter.parsed['brief'] as {
      evidence: Array<{ uri: string; description: string }>;
    };
    expect(briefAfterData.evidence).toContainEqual(
      expect.objectContaining({ uri: 'repo://docs/login-report', description: '登录测试报告' }),
    );
  });
});

describe('MCP 范围工具', () => {
  it('get_scope_context 与 buildScope 同源，版本按 id / 唯一名称解析且只读', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const expected = buildScope(svc.state, versionId, {
      generatedAt: svc.state.project.updatedAt,
    });

    const byId = toolPayload(
      await callToolFrame(session, 'get_scope_context', { version: versionId }, 1),
    );
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);

    const versionName = svc.state.versions[versionId]!.name;
    const byName = toolPayload(
      await callToolFrame(session, 'get_scope_context', { version: versionName }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('get_scope_context 参数校验：缺版本 / limit 非正整数是协议错误，未知版本是工具错误', async () => {
    const { backend, versionId } = makeScopeProject();
    const session = createMcpSession(backend);

    const missingVersion = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'get_scope_context', arguments: {} },
    });
    expect(missingVersion).toMatchObject({
      id: 1,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    for (const limit of [0, -1, 1.5, '2']) {
      const badLimit = await session.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_scope_context', arguments: { version: versionId, limit } },
      });
      expect(badLimit).toMatchObject({
        id: 2,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const unknownVersion = toolPayload(
      await callToolFrame(session, 'get_scope_context', { version: '不存在' }, 3),
    );
    expect(unknownVersion.isError).toBe(true);
    expect(unknownVersion.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(unknownVersion.parsed['details']).toMatchObject({ target: '不存在' });
  });

  it('get_scope_context 的 limit 只截断决定历史，不改变事实与计数', async () => {
    const { svc, backend, versionId } = makeScopeProject();
    for (const [targetId, targetSnapshot] of [
      ['c1', '已覆盖子句'],
      ['c2', '未覆盖子句'],
    ] as const) {
      svc.dispatch({
        type: 'record_scope_change',
        versionId,
        targetKind: 'clause',
        targetId,
        targetSnapshot,
        resolution: 'keep',
        reason: `解释 ${targetId}`,
      });
    }
    const session = createMcpSession(backend);

    const limited = toolPayload(
      await callToolFrame(session, 'get_scope_context', { version: versionId, limit: 1 }, 1),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed['decisions']).toHaveLength(1);
    expect(limited.parsed['invalidDecisions']).toHaveLength(0);
    expect((limited.parsed['counts'] as { decisions: number }).decisions).toBe(2);
    expect((limited.parsed['clauses'] as unknown[])).toHaveLength(2);
    expect((limited.parsed['goals'] as unknown[])).toHaveLength(1);

    const full = toolPayload(
      await callToolFrame(session, 'get_scope_context', { version: versionId }, 2),
    );
    expect(full.parsed['decisions']).toHaveLength(2);
  });

  it('record_scope_decision 只构造 record_scope_change：快照来自投影，expectedRevision 原样传递', async () => {
    const { svc, backend, dispatch, versionId, goalId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const beforeVersion = JSON.parse(JSON.stringify(svc.state.versions[versionId])) as unknown;
    const beforeGoal = JSON.parse(JSON.stringify(svc.state.goals[goalId])) as unknown;
    const beforeExpectations = JSON.parse(JSON.stringify(svc.state.expectations)) as unknown;

    const clause = toolPayload(
      await callToolFrame(
        session,
        'record_scope_decision',
        {
          version: versionId,
          targetKind: 'clause',
          target: 'c2',
          resolution: 'defer',
          reason: '  本轮先延后  ',
          expectedRevision: revision,
        },
        1,
      ),
    );
    expect(clause.isError).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'record_scope_change',
      versionId,
      targetKind: 'clause',
      targetId: 'c2',
      targetSnapshot: '未覆盖子句',
      resolution: 'defer',
      reason: '  本轮先延后  ',
    });
    expect(dispatch.mock.calls[0]?.[1]).toBe(revision);
    expect(clause.parsed).toMatchObject({
      revision: revision + 1,
      versionId,
      targetKind: 'clause',
      targetId: 'c2',
      targetSnapshot: '未覆盖子句',
      resolution: 'defer',
    });

    const goal = toolPayload(
      await callToolFrame(
        session,
        'record_scope_decision',
        {
          version: versionId,
          targetKind: 'goal',
          target: goalId,
          resolution: 'keep',
          reason: '目标仍在范围内',
        },
        2,
      ),
    );
    expect(goal.isError).toBe(false);
    expect(dispatch.mock.calls[1]?.[0]).toMatchObject({
      type: 'record_scope_change',
      targetKind: 'goal',
      targetId: goalId,
      targetSnapshot: '目标 A',
    });

    expect(svc.state.versions[versionId]).toEqual(beforeVersion);
    expect(svc.state.goals[goalId]).toEqual(beforeGoal);
    expect(svc.state.expectations).toEqual(beforeExpectations);
    expect(svc.revision).toBe(revision + 2);
  });

  it('record_scope_decision 的业务拒绝以 isError:true 文本 JSON 返回且不落库', async () => {
    const { svc, backend, versionId, goalId } = makeScopeProject();
    const session = createMcpSession(backend);
    const otherVersionId = svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name: '另一个版本', type: 'version' },
    }).find((event) => event.type === 'version.created')!.nodeId!;
    const otherGoalId = svc.dispatch({
      type: 'create_goal',
      name: '别的版本目标',
      content: '不属于当前版本',
      scope: 'version',
      versionId: otherVersionId,
    })[0]!.nodeId!;
    const revision = svc.revision;

    const cases: Array<{ label: string; args: Record<string, unknown>; code: string }> = [
      {
        label: '未知版本',
        args: { version: '不存在', targetKind: 'clause', target: 'c1', resolution: 'keep', reason: 'x' },
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '失效快照',
        args: {
          version: versionId,
          targetKind: 'clause',
          target: 'c1',
          targetSnapshot: '旧文本',
          resolution: 'keep',
          reason: 'x',
        },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '跨版本目标',
        args: {
          version: versionId,
          targetKind: 'goal',
          target: otherGoalId,
          targetSnapshot: '别的版本目标',
          resolution: 'keep',
          reason: 'x',
        },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '未知目标类型',
        args: { version: versionId, targetKind: 'item', target: goalId, resolution: 'keep', reason: 'x' },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '未知结论',
        args: { version: versionId, targetKind: 'goal', target: goalId, resolution: 'approve', reason: 'x' },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '修订号冲突',
        args: {
          version: versionId,
          targetKind: 'goal',
          target: goalId,
          resolution: 'keep',
          reason: 'x',
          expectedRevision: revision - 1,
        },
        code: 'VERSION_CONFLICT',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'record_scope_decision', entry.args, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
  });

  it('record_scope_decision 缺必填参数是协议错误', async () => {
    const { backend, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const response = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'record_scope_decision',
        arguments: { version: versionId, targetKind: 'clause' },
      },
    });
    expect(response).toMatchObject({
      id: 1,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 草案审查工具', () => {
  it('review_draft 合法草案：ok true、阶段统计、diff 只给计数与 key，且 revision 不变', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const draft = {
      draftId: 'review-ok',
      version: versionId,
      goals: [
        { key: 'g1', name: '审查目标', content: '审查目标内容', items: ['i1'], serves: ['c1'] },
      ],
      systems: [{ key: 's1', name: '审查系统' }],
      items: [
        {
          key: 'i1',
          name: '审查事项',
          goal: '事项交付',
          parent: null,
          system: 's1',
          criteria: [{ description: '验收通过', required: true }],
          dependsOn: [],
        },
      ],
    };

    const payload = toolPayload(await callToolFrame(session, 'review_draft', { draft }, 1));
    expect(payload.isError).toBe(false);
    expect(payload.parsed['readOnly']).toBe(true);
    expect(payload.parsed['ok']).toBe(true);
    expect(payload.parsed['blocking']).toBe(0);
    expect(payload.parsed['warning']).toBeGreaterThan(0);
    const gaps = payload.parsed['gaps'] as Array<Record<string, unknown>>;
    expect(gaps.every((gap) => gap['severity'] === 'warning')).toBe(true);
    expect(payload.parsed['diff']).toEqual({
      added: { count: 3, keys: ['goal:g1', 'system:s1', 'item:i1'] },
      drifted: { count: 0, keys: [] },
      missing: { count: 0, keys: [] },
    });
    const phases = payload.parsed['phases'] as {
      structure: { commands: number | null; deferred: boolean };
      wiring: { commands: number | null; deferred: boolean; reason: string | null };
    };
    expect(phases.structure).toMatchObject({ commands: 3, deferred: false });
    expect(phases.wiring.deferred).toBe(true);
    expect(phases.wiring.commands).toBeNull();
    expect(typeof phases.wiring.reason).toBe('string');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('review_draft blocking 草案：ok false、gaps 全量，仍是正常工具结果', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const draft = {
      draftId: 'review-blocked',
      version: versionId,
      goals: [{ key: 'g1', name: '坏目标', content: 'x', items: ['missing-item'] }],
      items: [
        {
          key: 'i1',
          name: '坏事项',
          parent: 'missing-parent',
          criteria: [],
          dependsOn: ['missing-dep'],
        },
      ],
    };

    const payload = toolPayload(await callToolFrame(session, 'review_draft', { draft }, 1));
    expect(payload.isError).toBe(false);
    expect(payload.parsed['ok']).toBe(false);
    const blocking = payload.parsed['blocking'] as number;
    expect(blocking).toBeGreaterThan(0);
    const gaps = payload.parsed['gaps'] as Array<{
      code: string;
      severity: string;
      message: string;
      entityKey: string | null;
    }>;
    expect(gaps).toHaveLength(blocking + (payload.parsed['warning'] as number));
    expect(
      gaps.some((gap) => gap.code === 'dependency_unknown' && gap.severity === 'blocking'),
    ).toBe(true);
    for (const gap of gaps) {
      expect(typeof gap.code).toBe('string');
      expect(typeof gap.message).toBe('string');
      expect(gap).toHaveProperty('entityKey');
    }
    expect(payload.parsed['diff']).toMatchObject({
      added: { count: 2, keys: ['goal:g1', 'item:i1'] },
      drifted: { count: 0, keys: [] },
      missing: { count: 0, keys: [] },
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('review_draft 未知版本：unknown_version 作为 gap，diff / 阶段标注 deferred', async () => {
    const { svc, backend, dispatch } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const draft = {
      draftId: 'review-unknown-version',
      version: '不存在的版本',
      goals: [],
      systems: [],
      items: [],
    };
    const payload = toolPayload(await callToolFrame(session, 'review_draft', { draft }, 1));
    expect(payload.isError).toBe(false);
    expect(payload.parsed['ok']).toBe(false);
    const gaps = payload.parsed['gaps'] as Array<{ code: string; severity: string }>;
    expect(gaps).toContainEqual(
      expect.objectContaining({ code: 'unknown_version', severity: 'blocking' }),
    );
    expect(payload.parsed['diff']).toMatchObject({
      added: null,
      drifted: null,
      missing: null,
      deferred: { reason: expect.any(String) },
    });
    const phases = payload.parsed['phases'] as {
      structure: { commands: null; deferred: boolean };
      wiring: { commands: null; deferred: boolean };
    };
    expect(phases.structure).toMatchObject({ commands: null, deferred: true });
    expect(phases.wiring).toMatchObject({ commands: null, deferred: true });

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('review_draft 非法草案结构：工具错误 INVALID_ARGUMENT，参数不是对象时是协议错误', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const invalidDrafts: Array<Record<string, unknown>> = [
      { draftId: 'bad draft id', version: versionId },
      { draftId: 'missing-version' },
      { draftId: 'bad-goals', version: versionId, goals: 'not-array' },
    ];
    for (const [index, draft] of invalidDrafts.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'review_draft', { draft }, index + 1),
      );
      expect(payload.isError).toBe(true);
      expect(payload.parsed['code']).toBe('INVALID_ARGUMENT');
    }

    for (const [id, args] of [
      [10, {}],
      [11, { draft: '{"draftId":' }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'review_draft', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });
});

describe('MCP 预审提案工具', () => {
  it('propose_review 只写一条 record_proposal（内含 record_review），事项事实零变化', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '测试通过', required: true });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    const session = createMcpSession(backend);
    const beforeItem = svc.state.items[itemId]!;
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(session, 'propose_review', {
        item: itemId,
        draft: {
          verdict: 'reject',
          reason: '证据不足',
          findings: [
            { criterionId, status: 'fail', kind: 'evidence', note: '缺少边界用例' },
          ],
          proposalId: 'proposal:mcp-1',
        },
      }),
    );

    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-1',
      planId: 'proposal:mcp-1',
      baselineRevision: revision,
      blocking: 0,
      warning: 0,
      diff: { added: 0, updated: 0, removed: 0 },
      revision: revision + 1,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands).toHaveLength(1);
    expect(sent.commands[0]!.type).toBe('record_review');
    // 提案不是执行：事项对象与发现投影都不变。
    expect(svc.state.items[itemId]).toBe(beforeItem);
    expect(svc.state.events.filter((event) => event.type === 'review.recorded')).toHaveLength(0);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_review dryRun 只校验不落库；非法草案返回工具错误且不写库', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const dry = toolPayload(
      await callToolFrame(session, 'propose_review', {
        item: itemId,
        draft: { verdict: 'approve', reason: '通过', proposalId: 'proposal:dry' },
        dryRun: true,
      }),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:dry',
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);

    const invalid = toolPayload(
      await callToolFrame(session, 'propose_review', {
        item: itemId,
        draft: { verdict: 'reject', reason: '   ', proposalId: 'proposal:bad' },
      }),
    );
    expect(invalid.isError).toBe(true);
    expect(invalid.parsed['code']).toBe('INVALID_ARGUMENT');
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });
});

describe('MCP 核对工具', () => {
  function makeAuditProject() {
    const project = makeProject();
    project.svc.dispatch({
      type: 'add_criterion',
      nodeId: project.itemId,
      description: '测试通过',
      required: true,
    });
    const criterionId = project.svc.state.items[project.itemId]!.criteria[0]!.id;
    return { ...project, criterionId };
  }

  function auditDraft(itemId: string, criterionId: string, proposalId: string) {
    return {
      item: itemId,
      reason: '核对测试通过',
      verdict: 'approve',
      assessments: [{ criterionId, verdict: 'supported', note: '证据充分' }],
      proposalId,
    };
  }

  it('audit_context 与 buildAuditContext 同源：只读，不产生事件、不推进 revision', async () => {
    const { svc, itemId, backend, dispatch } = makeAuditProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildAuditContext(svc.state, itemId, { generatedAt: svc.state.project.updatedAt }),
      ),
    ) as Record<string, unknown>;

    const byId = toolPayload(await callToolFrame(session, 'audit_context', { item: itemId }, 1));
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe('audit-context/v1');
    expect(byId.parsed['boundary']).toMatchObject({ readOnly: true, writes: [] });

    const byName = toolPayload(
      await callToolFrame(session, 'audit_context', { item: '实现登录' }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('audit_context 未知事项是工具错误，缺参数是协议错误', async () => {
    const { svc, backend } = makeAuditProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const unknown = toolPayload(
      await callToolFrame(session, 'audit_context', { item: '不存在' }, 1),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof unknown.parsed['message']).toBe('string');
    expect(unknown.parsed['details']).toBeTruthy();

    const missing = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'audit_context', arguments: {} },
    });
    expect(missing).toMatchObject({
      id: 2,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
    expect(svc.revision).toBe(revision);
  });

  it('propose_audit dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, itemId, backend, dispatch, criterionId } = makeAuditProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_audit',
        { draft: auditDraft(itemId, criterionId, 'proposal:mcp-audit-dry'), dryRun: true },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:mcp-audit-dry',
      planId: 'proposal:mcp-audit-dry',
      baselineRevision: revision,
      itemId,
      blocking: 0,
      warning: 0,
      diff: { added: 0, updated: 0, removed: 0 },
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_audit 只写一条 record_proposal（内含 record_review），不执行审查命令', async () => {
    const { svc, itemId, backend, dispatch, criterionId } = makeAuditProject();
    const session = createMcpSession(backend);
    const beforeItem = svc.state.items[itemId]!;
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_audit',
        { draft: auditDraft(itemId, criterionId, 'proposal:mcp-audit') },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-audit',
      planId: 'proposal:mcp-audit',
      baselineRevision: revision,
      itemId,
      revision: revision + 1,
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands).toHaveLength(1);
    expect(sent.commands[0]!.type).toBe('record_review');

    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(svc.state.events.filter((event) => event.type === 'review.recorded')).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-audit', status: 'proposed' },
    ]);
    // 提案不是执行：事项对象不变。
    expect(svc.state.items[itemId]).toBe(beforeItem);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_audit 业务拒绝以 isError:true 的 { code, message, details } 返回且不写库', async () => {
    const { svc, itemId, backend, dispatch, criterionId } = makeAuditProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '未知条件',
        draft: {
          ...auditDraft(itemId, criterionId, 'proposal:mcp-audit-missing'),
          assessments: [{ criterionId: 'criterion_missing', verdict: 'supported', note: 'x' }],
        },
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '基线过期',
        draft: {
          ...auditDraft(itemId, criterionId, 'proposal:mcp-audit-stale'),
          baselineRevision: revision - 1,
        },
        code: 'VERSION_CONFLICT',
      },
      {
        label: '空评估',
        draft: {
          item: itemId,
          reason: '空评估',
          verdict: 'approve',
          assessments: [],
          proposalId: 'proposal:mcp-audit-empty',
        },
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_audit', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'propose_audit', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 10,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 承诺答辩工具', () => {
  function promiseDraft(versionId: string, proposalId: string, overrides: Record<string, unknown> = {}) {
    return {
      schemaVersion: PROMISE_DRAFT_SCHEMA_VERSION,
      versionId,
      reason: '从反面复核版本承诺',
      intent: '把承诺疑问落成可回答的问题',
      proposalId,
      issues: [
        {
          kind: 'promise',
          claim: '承诺里的「闭环」可能指两种范围',
          question: '这一版的闭环是否包含所有问询回答？',
          options: [
            { label: '包含', tradeoff: '范围更大' },
            { label: '不包含', tradeoff: '范围更小' },
          ],
          recommendationIndex: 1,
          blocking: true,
          note: '需要人回答',
        },
      ],
      ...overrides,
    };
  }

  it('promise_review 与 buildPromiseReview 同源：只读，不产生事件、不推进 revision', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildPromiseReview(svc.state, versionId, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const byId = toolPayload(
      await callToolFrame(session, 'promise_review', { version: versionId }, 1),
    );
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe('promise-review/v1');
    expect(byId.parsed['boundary']).toMatchObject({ readOnly: true, writes: [] });

    const versionName = svc.state.versions[versionId]!.name;
    const byName = toolPayload(
      await callToolFrame(session, 'promise_review', { version: versionName }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);

    const unknown = toolPayload(
      await callToolFrame(session, 'promise_review', { version: '不存在' }, 3),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof unknown.parsed['message']).toBe('string');
    expect(unknown.parsed['details']).toBeTruthy();

    const missing = await session.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'promise_review', arguments: {} },
    });
    expect(missing).toMatchObject({
      id: 4,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });

  it('promise_proof 与 buildPromiseProof 同源：默认较小 limit，只读不写库', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    expect(PROMISE_PROOF_DEFAULT_LIMIT).toBeLessThan(PROMISE_PROOF_LIMIT);

    const expected = JSON.parse(
      JSON.stringify(
        buildPromiseProof(svc.state, versionId, {
          generatedAt: svc.state.project.updatedAt,
          limit: PROMISE_PROOF_DEFAULT_LIMIT,
        }),
      ),
    ) as Record<string, unknown>;
    const byId = toolPayload(
      await callToolFrame(session, 'promise_proof', { version: versionId }, 1),
    );
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe('promise-proof/v1');

    const versionName = svc.state.versions[versionId]!.name;
    const byName = toolPayload(
      await callToolFrame(session, 'promise_proof', { version: versionName }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    const limited = toolPayload(
      await callToolFrame(session, 'promise_proof', { version: versionId, limit: 1 }, 3),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed).toEqual(
      JSON.parse(
        JSON.stringify(
          buildPromiseProof(svc.state, versionId, {
            generatedAt: svc.state.project.updatedAt,
            limit: 1,
          }),
        ),
      ) as Record<string, unknown>,
    );
    expect(limited.parsed['clauses']).toHaveLength(1);
    expect(limited.parsed['truncated']).toBe(true);
    expect((limited.parsed['counts'] as { clauses: number }).clauses).toBe(2);

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('promise_proof 参数校验：缺 / 空 version、非法 limit、超上限与未知参数都是协议错误', async () => {
    const { svc, backend, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const cases: Array<Record<string, unknown>> = [
      {},
      { version: '' },
      { version: 1 },
      { version: versionId, limit: 0 },
      { version: versionId, limit: -1 },
      { version: versionId, limit: 1.5 },
      { version: versionId, limit: '2' },
      { version: versionId, limit: PROMISE_PROOF_LIMIT_MAX + 1 },
      { version: versionId, extra: true },
    ];
    for (const [index, args] of cases.entries()) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: index + 1,
        method: 'tools/call',
        params: { name: 'promise_proof', arguments: args },
      });
      expect(response, JSON.stringify(args)).toMatchObject({
        id: index + 1,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(svc.revision).toBe(revision);
  });

  it('promise_proof 未知 / 重名版本：isError:true 的 { code, message, details } 且不写库', async () => {
    const { svc, backend, dispatch } = makeScopeProject();
    const session = createMcpSession(backend);
    for (let index = 0; index < 2; index += 1) {
      svc.dispatch({
        type: 'create_node',
        parentId: svc.rootId,
        input: { name: '重名版本', type: 'version' },
      });
    }
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const unknown = toolPayload(
      await callToolFrame(session, 'promise_proof', { version: '不存在' }, 1),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed).toMatchObject({
      code: 'NODE_NOT_FOUND',
      details: { target: '不存在' },
    });
    expect(typeof unknown.parsed['message']).toBe('string');

    const duplicate = toolPayload(
      await callToolFrame(session, 'promise_proof', { version: '重名版本' }, 2),
    );
    expect(duplicate.isError).toBe(true);
    expect(duplicate.parsed['code']).toBe('DUPLICATE');
    expect(typeof duplicate.parsed['message']).toBe('string');
    expect(duplicate.parsed['details']).toMatchObject({ target: '重名版本' });
    expect((duplicate.parsed['details'] as { candidates: unknown[] }).candidates).toHaveLength(2);
    expect(Object.keys(duplicate.parsed).sort()).toEqual(['code', 'details', 'message']);
    expect(JSON.parse(duplicate.text)).toEqual(duplicate.parsed);

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('propose_promise dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_promise',
        { draft: promiseDraft(versionId, 'proposal:mcp-promise-dry'), dryRun: true },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:mcp-promise-dry',
      planId: 'proposal:mcp-promise-dry',
      baselineRevision: revision,
      versionId,
      issueCount: 1,
      blocking: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_promise 只写一条 record_proposal（内含 record_inquiry），不执行内嵌命令', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const beforeVersion = JSON.stringify(svc.state.versions[versionId]);
    const beforeGoals = JSON.stringify(svc.state.goals);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_promise',
        { draft: promiseDraft(versionId, 'proposal:mcp-promise') },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-promise',
      planId: 'proposal:mcp-promise',
      baselineRevision: revision,
      versionId,
      issueCount: 1,
      revision: revision + 1,
    });
    expect(payload.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands).toHaveLength(1);
    expect(sent.commands[0]!.type).toBe('record_inquiry');
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(svc.state.events.filter((event) => event.type === 'inquiry.recorded')).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-promise', status: 'proposed' },
    ]);
    // 提案不是执行：版本与目标不变。
    expect(JSON.stringify(svc.state.versions[versionId])).toBe(beforeVersion);
    expect(JSON.stringify(svc.state.goals)).toBe(beforeGoals);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_promise 业务拒绝以 isError:true 的 { code, message, details } 返回且不写库', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '未知版本',
        draft: promiseDraft('missing_version', 'proposal:mcp-promise-missing-version'),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '未知子句',
        draft: promiseDraft(versionId, 'proposal:mcp-promise-missing-clause', {
          issues: [
            {
              ...promiseDraft(versionId, 'proposal:mcp-promise-missing-clause').issues[0],
              kind: 'clause',
              clauseKey: 'missing-clause',
            },
          ],
        }),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '基线过期',
        draft: promiseDraft(versionId, 'proposal:mcp-promise-stale', {
          baselineRevision: revision - 1,
        }),
        code: 'VERSION_CONFLICT',
      },
      {
        label: '空问题列表',
        draft: promiseDraft(versionId, 'proposal:mcp-promise-empty', { issues: [] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空原因',
        draft: promiseDraft(versionId, 'proposal:mcp-promise-bad', { reason: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_promise', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'propose_promise', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 10,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 记忆维护工具', () => {
  it('memory_review 与 buildMemoryReview 同源：只读，不产生事件、不推进 revision', async () => {
    const { svc, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const payload = toolPayload(
      await callToolFrame(session, 'memory_review', { since: 0, limit: 2 }, 1),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(
      JSON.parse(
        JSON.stringify(
          buildMemoryReview(svc.state, { generatedAt: FIXED_NOW, since: 0, limit: 2 }),
        ),
      ) as Record<string, unknown>,
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('propose_memory 只写一条 record_proposal：提案待批准，草案命令未执行', async () => {
    const { svc, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const evidence = svc.state.events[0]!.eventId;
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(session, 'propose_memory', {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          proposalId: 'proposal:mcp-memory',
          reason: '整理记忆',
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: 'MCP 提案结论',
              scope: 'project',
              reason: '原因',
              evidence: [evidence],
            },
          ],
        },
      }),
    );

    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      revision: revision + 1,
      proposalId: 'proposal:mcp-memory',
      planId: 'proposal:mcp-memory',
      baselineRevision: revision,
      blocking: 0,
      warning: 0,
      commands: 1,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    const proposals = projectProposals(svc.state);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ proposalId: 'proposal:mcp-memory', status: 'proposed' });
    expect(svc.state.events.filter((event) => event.type === 'conclusion.recorded')).toHaveLength(
      0,
    );
  });

  it('propose_memory 非法草案以 isError:true 的 { code, message, details } 文本返回且不写库', async () => {
    const { svc, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const invalid = toolPayload(
      await callToolFrame(session, 'propose_memory', {
        draft: { schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION, reason: '  ', operations: [] },
      }),
    );
    expect(invalid.isError).toBe(true);
    expect(invalid.parsed['code']).toBe('INVALID_ARGUMENT');
    expect(typeof invalid.parsed['message']).toBe('string');
    expect(invalid.parsed['details']).toBeTruthy();

    const blocked = toolPayload(
      await callToolFrame(session, 'propose_memory', {
        draft: {
          schemaVersion: MEMORY_DRAFT_SCHEMA_VERSION,
          proposalId: 'proposal:mcp-blocked',
          reason: '整理记忆',
          operations: [
            {
              type: 'record_conclusion',
              kind: 'note',
              text: '笔记',
              scope: 'version',
              scopeId: 'version:missing',
              reason: '原因',
              evidence: [svc.state.events[0]!.eventId],
            },
          ],
        },
      }),
    );
    expect(blocked.isError).toBe(true);
    expect(blocked.parsed['code']).toBe('PLAN_CHECK_BLOCKED');
    expect(blocked.parsed['details']).toMatchObject({ proposalId: 'proposal:mcp-blocked' });

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'propose_memory', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 9,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });
});

describe('MCP 收工工具', () => {
  function captureDraft(item: string, overrides: Record<string, unknown> = {}) {
    return {
      schemaVersion: CAPTURE_DRAFT_SCHEMA_VERSION,
      item,
      reason: '收工整理本回合事实',
      progress: { value: 0.5, reason: '完成一半' },
      ...overrides,
    };
  }

  it('capture_context 与 buildCaptureContext 同源：只读，不产生事件、不推进 revision', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildCaptureContext(svc.state, itemId, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const byId = toolPayload(await callToolFrame(session, 'capture_context', { item: itemId }, 1));
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe('capture-context/v1');
    expect(byId.parsed['baseRevision']).toBe(revision);

    const byName = toolPayload(
      await callToolFrame(session, 'capture_context', { item: '实现登录' }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    const unknown = toolPayload(
      await callToolFrame(session, 'capture_context', { item: '不存在' }, 3),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof unknown.parsed['message']).toBe('string');
    expect(unknown.parsed['details']).toBeTruthy();

    const badSince = toolPayload(
      await callToolFrame(session, 'capture_context', { item: itemId, since: revision + 1 }, 4),
    );
    expect(badSince.isError).toBe(true);
    expect(badSince.parsed['code']).toBe('INVALID_ARGUMENT');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);

    const missing = await session.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'capture_context', arguments: {} },
    });
    expect(missing).toMatchObject({
      id: 5,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });

  it('propose_capture dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_capture',
        { draft: captureDraft(itemId, { proposalId: 'proposal:mcp-capture-dry' }), dryRun: true },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:mcp-capture-dry',
      planId: 'proposal:mcp-capture-dry',
      baselineRevision: revision,
      item: itemId,
      commands: 1,
      blocking: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_capture 只写一条 record_proposal，不执行内嵌命令', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const beforeItem = JSON.stringify(svc.state.items[itemId]);

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_capture',
        {
          draft: captureDraft(itemId, {
            proposalId: 'proposal:mcp-capture',
            record: { kind: 'implementation', content: '实现登录' },
            conclusions: [{ kind: 'note', text: '登录沿用会话' }],
          }),
        },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-capture',
      planId: 'proposal:mcp-capture',
      baselineRevision: revision,
      item: itemId,
      commands: 3,
      revision: revision + 1,
    });
    expect(payload.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual([
      'set_progress',
      'add_progress_record',
      'record_conclusion',
    ]);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(
      svc.state.events.filter((event) =>
        ['item.progress_changed', 'progress_record.added', 'conclusion.recorded'].includes(
          event.type,
        ),
      ),
    ).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-capture', status: 'proposed' },
    ]);
    expect(JSON.stringify(svc.state.items[itemId])).toBe(beforeItem);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_capture 业务拒绝以 isError:true 的 { code, message, details } 返回且不写库', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '未知事项',
        draft: captureDraft('missing_item', { proposalId: 'proposal:mcp-capture-missing-item' }),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '基线过期',
        draft: captureDraft(itemId, {
          proposalId: 'proposal:mcp-capture-stale',
          baselineRevision: revision - 1,
        }),
        code: 'VERSION_CONFLICT',
      },
      {
        label: '空原因',
        draft: captureDraft(itemId, { proposalId: 'proposal:mcp-capture-bad', reason: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '五节全空',
        draft: captureDraft(itemId, {
          proposalId: 'proposal:mcp-capture-empty',
          progress: undefined,
        }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_capture', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'propose_capture', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 9,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 体验工具', () => {
  function experienceDraft(
    version: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      schemaVersion: EXPERIENCE_DRAFT_SCHEMA_VERSION,
      version,
      reason: '记录本轮体验观察',
      observations: [
        {
          scenarioKey: 'login',
          title: '登录',
          expectation: '能登录',
          description: '登录成功',
          outcome: 'pass',
        },
      ],
      ...overrides,
    };
  }

  it('experience_context 与 buildExperienceContext 同源：只读，不产生事件、不推进 revision', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildExperienceContext(svc.state, versionId, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const byId = toolPayload(
      await callToolFrame(session, 'experience_context', { version: versionId }, 1),
    );
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe('experience-context/v1');
    expect(byId.parsed['boundary']).toMatchObject({ readOnly: true, writes: [] });

    const versionName = svc.state.versions[versionId]!.name;
    const byName = toolPayload(
      await callToolFrame(session, 'experience_context', { version: versionName }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    const unknown = toolPayload(
      await callToolFrame(session, 'experience_context', { version: '不存在' }, 3),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof unknown.parsed['message']).toBe('string');
    expect(unknown.parsed['details']).toBeTruthy();

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);

    const missing = await session.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'experience_context', arguments: {} },
    });
    expect(missing).toMatchObject({
      id: 4,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });

  it('propose_experience dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_experience',
        {
          draft: experienceDraft(versionId, { proposalId: 'proposal:mcp-experience-dry' }),
          dryRun: true,
        },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:mcp-experience-dry',
      planId: 'proposal:mcp-experience-dry',
      baselineRevision: revision,
      versionId,
      observationCount: 1,
      commands: 1,
      blocking: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_experience 只写一条 record_proposal（内含 record_experience），不执行内嵌命令', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const beforeVersion = JSON.stringify(svc.state.versions[versionId]);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_experience',
        { draft: experienceDraft(versionId, { proposalId: 'proposal:mcp-experience' }) },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-experience',
      planId: 'proposal:mcp-experience',
      baselineRevision: revision,
      versionId,
      observationCount: 1,
      commands: 1,
      revision: revision + 1,
    });
    expect(payload.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands).toHaveLength(1);
    expect(sent.commands[0]!.type).toBe('record_experience');
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(svc.state.events.filter((event) => event.type === 'experience.recorded')).toHaveLength(
      0,
    );
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-experience', status: 'proposed' },
    ]);
    // 提案不是执行：版本不变。
    expect(JSON.stringify(svc.state.versions[versionId])).toBe(beforeVersion);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_experience 业务拒绝以 isError:true 的 { code, message, details } 返回且不写库', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '未知版本',
        draft: experienceDraft('missing_version', {
          proposalId: 'proposal:mcp-experience-missing-version',
        }),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '基线过期',
        draft: experienceDraft(versionId, {
          proposalId: 'proposal:mcp-experience-stale',
          baselineRevision: revision - 1,
        }),
        code: 'VERSION_CONFLICT',
      },
      {
        label: '空观察',
        draft: experienceDraft(versionId, {
          proposalId: 'proposal:mcp-experience-empty',
          observations: [],
        }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空原因',
        draft: experienceDraft(versionId, {
          proposalId: 'proposal:mcp-experience-bad',
          reason: '   ',
        }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '重复场景键',
        draft: experienceDraft(versionId, {
          proposalId: 'proposal:mcp-experience-duplicate',
          observations: [
            {
              scenarioKey: 'login',
              title: '登录',
              expectation: '能登录',
              description: '登录成功',
              outcome: 'pass',
            },
            {
              scenarioKey: 'login',
              title: '再次登录',
              expectation: '能再次登录',
              description: '再次登录成功',
              outcome: 'pass',
            },
          ],
        }),
        code: 'DUPLICATE',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_experience', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'propose_experience', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 10,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 覆盖工具', () => {
  /** 在默认项目上准备一个场景，并给后端接上 experience-scenarios 来源。 */
  function makeCoverProject() {
    const project = makeScopeProject();
    const { svc, versionId, goalId, itemId } = project;
    svc.dispatch({ type: 'link_goal_item', goalId, nodeId: itemId });
    const scenarios: ExperienceScenarioInput[] = [
      { id: 'sc-login', versionId, title: '登录', goalIds: [goalId] },
    ];
    const backend: AgentToolBackend = {
      ...project.backend,
      listExperienceScenarios: async () => scenarios,
    };
    return { ...project, backend, scenarios };
  }

  function coverDraft(
    version: string,
    baseRevision: number,
    operations: unknown[],
  ): Record<string, unknown> {
    return {
      schemaVersion: COVER_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision,
      reason: '补齐体验覆盖缺口',
      operations,
    };
  }

  function experienceOp(): Record<string, unknown> {
    return {
      type: 'record_experience',
      scenarioKey: 'sc-login',
      title: '登录',
      expectation: '能登录',
      description: '实际登录成功',
      outcome: 'pass',
    };
  }

  it('cover_context 与 buildCoverContext 同源：只读，不产生事件、不推进 revision', async () => {
    const { svc, backend, dispatch, versionId, scenarios } = makeCoverProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildCoverContext(svc.state, versionId, scenarios, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const payload = toolPayload(
      await callToolFrame(session, 'cover_context', { version: versionId }, 1),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(expected);
    expect(payload.parsed['schemaVersion']).toBe('cover-context/v1');
    expect(payload.parsed['eventSourced']).toBe(false);
    expect(payload.parsed['boundary']).toMatchObject({ readOnly: true, writes: [] });
    expect(payload.parsed['draft']).toMatchObject({ schemaVersion: COVER_DRAFT_SCHEMA_VERSION });

    // 同一输入按名称解析也稳定；limit 只截断，不改计数。
    const versionName = svc.state.versions[versionId]!.name;
    const limited = toolPayload(
      await callToolFrame(session, 'cover_context', { version: versionName, limit: 1 }, 2),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed['counts']).toEqual(expected['counts']);

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);

    const missing = await session.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'cover_context', arguments: {} },
    });
    expect(missing).toMatchObject({
      id: 3,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const unknownArg = await session.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'cover_context', arguments: { version: versionId, extra: true } },
    });
    expect(unknownArg).toMatchObject({
      id: 4,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });

  it('场景不可用时显式报错，不静默返回空覆盖', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    for (const [id, name, args] of [
      [1, 'cover_context', { version: '任意版本' }],
      [2, 'propose_cover', { draft: coverDraft('任意版本', 0, [experienceOp()]) }],
    ] as const) {
      const payload = toolPayload(await callToolFrame(session, name, args, id));
      expect(payload.isError, name).toBe(true);
      expect(payload.parsed['code'], name).toBe('INVALID_CONFIG');
      expect(String(payload.parsed['message']), name).toContain('场景');
      expect(payload.parsed['details'], name).toMatchObject({
        capability: 'experience_scenarios',
      });
    }
  });

  it('propose_cover dryRun 只校验不落库；写入时只有一条 record_proposal', async () => {
    const { svc, backend, dispatch, versionId } = makeCoverProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const dry = toolPayload(
      await callToolFrame(
        session,
        'propose_cover',
        {
          draft: coverDraft(versionId, revision, [experienceOp()]),
          dryRun: true,
        },
        1,
      ),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: true,
      baselineRevision: revision,
      versionId,
      operations: 1,
      blocking: 0,
      warning: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(
      await callToolFrame(
        session,
        'propose_cover',
        { draft: coverDraft(versionId, revision, [experienceOp()]) },
        2,
      ),
    );
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: false,
      baselineRevision: revision,
      versionId,
      operations: 1,
      blocking: 0,
      warning: 0,
      revision: revision + 1,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual(['record_experience']);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只成案：内嵌命令不执行，不产生领域事件。
    expect(svc.state.events.filter((event) => event.type === 'experience.recorded')).toHaveLength(
      0,
    );
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: written.parsed['proposalId'], status: 'proposed' },
    ]);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_cover blocking 草案整份拒绝且不写库；未知参数是协议错误', async () => {
    const { svc, backend, dispatch, versionId } = makeCoverProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const stale = toolPayload(
      await callToolFrame(
        session,
        'propose_cover',
        { draft: coverDraft(versionId, revision - 1, [experienceOp()]) },
        1,
      ),
    );
    expect(stale.isError).toBe(true);
    expect(stale.parsed['code']).toBe('PLAN_CHECK_BLOCKED');
    expect((stale.parsed['details'] as { findings: unknown[] }).findings).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);
    expect(svc.revision).toBe(revision);

    const unknownArg = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'propose_cover',
        arguments: { draft: coverDraft(versionId, revision, [experienceOp()]), apply: true },
      },
    });
    expect(unknownArg).toMatchObject({
      id: 2,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('MCP 并行工具', () => {
  /** 默认项目：两个叶子事项 + 重叠的路径声明，产生一条并行冲突。 */
  function makeParallelProject() {
    const project = makeProject();
    const { svc, itemId } = project;
    const versionId = svc.rootId;
    const secondId = svc.dispatch({
      type: 'create_node',
      parentId: versionId,
      input: { name: '并行事项', type: 'task', status: 'in_progress' },
    }).find((event) => event.type === 'item.created')!.nodeId!;
    svc.dispatch({
      type: 'declare_item_paths',
      itemId,
      paths: ['packages/core/src'],
      reason: '声明核心路径',
    });
    svc.dispatch({
      type: 'declare_item_paths',
      itemId: secondId,
      paths: ['packages/core/src/parallel.ts'],
      reason: '声明并行路径',
    });
    return { ...project, versionId, secondId };
  }

  function parallelDraft(
    version: string,
    baseRevision: number,
    operations: unknown[],
  ): Record<string, unknown> {
    return {
      schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision,
      reason: '补齐并行足迹',
      operations,
    };
  }

  function declareOp(item: string, refs?: string[]): Record<string, unknown> {
    return {
      type: 'declare_item_paths',
      item,
      paths: ['packages/core/src/agent.ts'],
      reason: '拥有 Agent 模块',
      ...(refs === undefined ? {} : { refs }),
    };
  }

  it('parallel_context 与 buildParallelContext 同源：只读，不产生事件、不推进 revision', async () => {
    const { svc, backend, dispatch, versionId } = makeParallelProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildParallelContext(svc.state, versionId, {
          generatedAt: svc.state.project.updatedAt,
          now: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const payload = toolPayload(
      await callToolFrame(session, 'parallel_context', { version: versionId }, 1),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(expected);
    expect(payload.parsed['schemaVersion']).toBe('parallel-context/v1');
    expect(payload.parsed['baseRevision']).toBe(revision);
    expect(payload.parsed['boundary']).toMatchObject({
      advisory: true,
      lock: false,
      gate: false,
      readOnly: true,
      writes: [],
    });
    expect(payload.parsed['draft']).toMatchObject({
      schemaVersion: PARALLEL_DRAFT_SCHEMA_VERSION,
      operations: ['declare_item_paths', 'record_inquiry'],
    });
    expect(payload.parsed['conflicts']).toMatchObject({ total: 1 });

    // 按名称解析同样稳定；limit 只截断，不改全量计数。
    const versionName = svc.state.versions[versionId]!.name;
    const limited = toolPayload(
      await callToolFrame(session, 'parallel_context', { version: versionName, limit: 1 }, 2),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed['version']).toEqual(expected['version']);
    expect(limited.parsed['limit']).toBe(1);
    expect(limited.parsed['counts']).toEqual(expected['counts']);
    expect(
      (limited.parsed['factCounts'] as { byKind: { item: unknown } }).byKind.item,
    ).toEqual({ total: 2, kept: 1 });
    expect((limited.parsed['factTruncation'] as { truncated: boolean }).truncated).toBe(true);

    // 未知 / 越界参数是 JSON-RPC 协议错误：没有认领、交还等额外入口。
    for (const [id, args] of [
      [3, {}],
      [4, { version: versionId, wave: 1 }],
      [5, { version: versionId, claim: true }],
      [6, { version: versionId, limit: 0 }],
      [7, { version: versionId, limit: 101 }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'parallel_context', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const missing = toolPayload(
      await callToolFrame(session, 'parallel_context', { version: '不存在' }, 8),
    );
    expect(missing.isError).toBe(true);
    expect(missing.parsed['code']).toBe('NODE_NOT_FOUND');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('propose_parallel dryRun 只校验不落库；写入时只有一条 record_proposal', async () => {
    const { svc, backend, dispatch, versionId, itemId } = makeParallelProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const draft = parallelDraft(versionId, revision, [
      declareOp(itemId, [`item:${itemId}`]),
    ]);

    const dry = toolPayload(
      await callToolFrame(session, 'propose_parallel', { draft, dryRun: true }, 1),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: true,
      baselineRevision: revision,
      versionId,
      operations: 1,
      blocking: 0,
      warning: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(
      await callToolFrame(session, 'propose_parallel', { draft }, 2),
    );
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: false,
      baselineRevision: revision,
      versionId,
      operations: 1,
      blocking: 0,
      warning: 0,
      revision: revision + 1,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual(['declare_item_paths']);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只成案：内嵌命令未执行，只追加 plan.proposed。
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events.length).toBe(eventCount + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
    expect(svc.state.events.filter((event) => event.type === 'plan.approved')).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: written.parsed['proposalId'], status: 'proposed' },
    ]);
  });

  it('propose_parallel blocking 草案整份拒绝且不写库；未知参数是协议错误', async () => {
    const { svc, backend, dispatch, versionId, itemId } = makeParallelProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const stale = toolPayload(
      await callToolFrame(
        session,
        'propose_parallel',
        { draft: parallelDraft(versionId, revision - 1, [declareOp(itemId)]) },
        1,
      ),
    );
    expect(stale.isError).toBe(true);
    expect(stale.parsed['code']).toBe('PLAN_CHECK_BLOCKED');
    expect(
      (stale.parsed['details'] as { findings: Array<{ code: string }> }).findings.map(
        (finding) => finding.code,
      ),
    ).toContain('stale_base');
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);
    expect(svc.revision).toBe(revision);

    const unknownRef = toolPayload(
      await callToolFrame(
        session,
        'propose_parallel',
        { draft: parallelDraft(versionId, revision, [declareOp(itemId, ['item:missing'])]) },
        2,
      ),
    );
    expect(unknownRef.isError).toBe(true);
    expect(unknownRef.parsed['code']).toBe('PLAN_CHECK_BLOCKED');
    expect(
      (unknownRef.parsed['details'] as { findings: Array<{ code: string }> }).findings.map(
        (finding) => finding.code,
      ),
    ).toContain('unknown_ref');

    // 草案白名单：认领 / 交还 / 完成 / 裁决操作在 core 解析阶段就被拒绝。
    for (const [index, type] of [
      'claim_work',
      'release_work',
      'complete_node',
      'resolve_proposal',
    ].entries()) {
      const payload = toolPayload(
        await callToolFrame(
          session,
          'propose_parallel',
          { draft: parallelDraft(versionId, revision, [{ type, item: itemId }]) },
          10 + index,
        ),
      );
      expect(payload.isError, type).toBe(true);
      expect(payload.parsed['code'], type).toBe('INVALID_ARGUMENT');
    }

    for (const [id, args] of [
      [20, {}],
      [21, { draft: parallelDraft(versionId, revision, [declareOp(itemId)]), dryRun: 'yes' }],
      [22, { draft: parallelDraft(versionId, revision, [declareOp(itemId)]), apply: true }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'propose_parallel', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });
});

describe('MCP 问答工具', () => {
  function makeAskProject() {
    const project = makeProject();
    const itemIds = [project.itemId];
    for (let index = 0; index < 6; index += 1) {
      const events = project.svc.dispatch({
        type: 'create_node',
        parentId: project.svc.rootId,
        input: { name: `登录 ${index + 2}`, type: 'task', status: 'in_progress' },
      });
      const id = events.find((event) => event.type === 'item.created')?.nodeId;
      if (typeof id === 'string') itemIds.push(id);
    }
    return { ...project, itemIds };
  }

  function askNodeCitation(state: ProjectState, question: string): string {
    const context = buildAskContext(state, question, { generatedAt: state.project.updatedAt });
    const id = [...askFactIds(context)].find((entry) => entry.startsWith('node:'));
    if (id === undefined) throw new Error('事实包里没有 node: 事实');
    return id;
  }

  function answerDraft(question: string, citation: string, itemId: string) {
    return {
      schemaVersion: ANSWER_DRAFT_SCHEMA_VERSION,
      question,
      claims: [{ text: '回答', citations: [citation] }],
      action: {
        reason: '把回答里的动作记录成提案',
        commands: [
          {
            type: 'add_progress_record',
            nodeId: itemId,
            kind: 'implementation',
            content: '问答提案',
          },
        ],
      },
    };
  }

  it('ask_context 与 buildAskContext 同源：默认分节预算较小且截断显式标注，只读', async () => {
    const { svc, backend, dispatch } = makeAskProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const payload = toolPayload(
      await callToolFrame(session, 'ask_context', { question: '登录', version: svc.rootId }),
    );
    expect(payload.isError).toBe(false);
    const expected = buildAskContext(svc.state, '登录', {
      generatedAt: svc.state.project.updatedAt,
      version: svc.rootId,
    });
    expect(payload.parsed['schemaVersion']).toBe(expected.schemaVersion);
    expect(payload.parsed['projectId']).toBe(expected.projectId);
    expect(payload.parsed['revision']).toBe(revision);
    expect(payload.parsed['question']).toBe(expected.question);
    expect(payload.parsed['category']).toBe(expected.category);
    expect(payload.parsed['focusVersionId']).toBe(svc.rootId);
    expect(payload.parsed['answer']).toEqual(expected.answer);
    expect(payload.parsed['route']).toEqual(expected.route);
    expect(payload.parsed['unknown']).toEqual(expected.unknown);
    expect(payload.parsed['hints']).toEqual(expected.hints);

    // 默认 limit 小于 core 的固定分节上限：实体节确实被截断并显式标注。
    expect(expected.entities.total).toBeGreaterThan(ASK_CONTEXT_DEFAULT_LIMIT);
    const entities = payload.parsed['entities'] as {
      total: number;
      kept: number;
      limit: number;
      truncated: boolean;
      facts: Array<{ id: string }>;
    };
    expect(entities.total).toBe(expected.entities.total);
    expect(entities.limit).toBe(Math.min(ASK_CONTEXT_DEFAULT_LIMIT, expected.entities.limit));
    expect(entities.kept).toBe(ASK_CONTEXT_DEFAULT_LIMIT);
    expect(entities.facts).toHaveLength(ASK_CONTEXT_DEFAULT_LIMIT);
    expect(entities.truncated).toBe(true);

    for (const id of ASK_FACT_SECTION_IDS) {
      const section = payload.parsed[id] as {
        total: number;
        kept: number;
        limit: number;
        truncated: boolean;
        facts: unknown[];
      };
      const source = expected[id];
      expect(section.total).toBe(source.total);
      expect(section.limit).toBe(Math.min(ASK_CONTEXT_DEFAULT_LIMIT, source.limit));
      expect(section.kept).toBe(section.facts.length);
      expect(section.truncated).toBe(section.total > section.kept);
    }

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
  });

  it('ask_context 的 limit 只缩小小节预算；参数校验与未知版本', async () => {
    const { backend } = makeAskProject();
    const session = createMcpSession(backend);

    const tight = toolPayload(
      await callToolFrame(session, 'ask_context', { question: '登录', limit: 2 }, 1),
    );
    const loose = toolPayload(
      await callToolFrame(session, 'ask_context', { question: '登录', limit: 1000 }, 2),
    );
    expect(tight.isError).toBe(false);
    expect(loose.isError).toBe(false);
    for (const id of ASK_FACT_SECTION_IDS) {
      const small = tight.parsed[id] as {
        total: number;
        kept: number;
        limit: number;
        truncated: boolean;
        facts: unknown[];
      };
      const large = loose.parsed[id] as {
        total: number;
        kept: number;
        limit: number;
        truncated: boolean;
        facts: unknown[];
      };
      expect(small.limit).toBeLessThanOrEqual(2);
      expect(small.facts.length).toBeLessThanOrEqual(2);
      expect(small.total).toBe(large.total);
      expect(large.facts.length).toBeGreaterThanOrEqual(small.facts.length);
      expect(small.truncated).toBe(small.total > small.kept);
      expect(large.truncated).toBe(large.total > large.kept);
    }
    // 非事实字段不受 limit 影响。
    for (const key of [
      'schemaVersion',
      'projectId',
      'revision',
      'question',
      'category',
      'focusVersionId',
      'unknown',
      'hints',
      'answer',
      'route',
    ]) {
      expect(tight.parsed[key]).toEqual(loose.parsed[key]);
    }

    const missing = await callToolFrame(session, 'ask_context', {}, 3);
    expect(missing).toMatchObject({ error: { code: JSON_RPC_ERROR_CODES.invalidParams } });

    const blank = toolPayload(await callToolFrame(session, 'ask_context', { question: '   ' }, 4));
    expect(blank.isError).toBe(true);
    expect(blank.parsed['code']).toBe('INVALID_ARGUMENT');

    for (const limit of [0, -1, 1.5, '2']) {
      const bad = await callToolFrame(session, 'ask_context', { question: '登录', limit }, 5);
      expect(bad).toMatchObject({ error: { code: JSON_RPC_ERROR_CODES.invalidParams } });
    }

    const unknownVersion = toolPayload(
      await callToolFrame(session, 'ask_context', { question: '登录', version: '不存在' }, 6),
    );
    expect(unknownVersion.isError).toBe(true);
    expect(unknownVersion.parsed['code']).toBe('NODE_NOT_FOUND');
  });

  it('propose_answer 只写一条 record_proposal：返回提案 id，不执行内嵌命令、不批准不应用', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const citation = askNodeCitation(svc.state, '实现登录');

    const payload = toolPayload(
      await callToolFrame(session, 'propose_answer', {
        draft: answerDraft('实现登录', citation, itemId),
      }),
    );

    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      question: '实现登录',
      baselineRevision: revision,
      revision: revision + 1,
      claims: 1,
      citations: 1,
      commands: 1,
      blocking: 0,
      warning: 0,
    });
    const proposalId = payload.parsed['proposalId'];
    expect(typeof proposalId).toBe('string');
    expect(payload.parsed['planId']).toBe(proposalId);
    expect(payload.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.proposalId).toBe(proposalId);
    expect(sent.commands).toHaveLength(1);
    expect(sent.commands[0]!.type).toBe('add_progress_record');

    // 只记录提案：内嵌命令未执行，也没有批准 / 应用事件。
    expect(svc.state.progressRecords).toHaveLength(0);
    expect(
      svc.state.events.filter(
        (event) => event.type === 'plan.approved' || event.type === 'plan.rejected',
      ),
    ).toHaveLength(0);
    expect(
      projectProposals(svc.state).find((entry) => entry.proposalId === proposalId)?.status,
    ).toBe('proposed');
  });

  it('propose_answer 悬空引用：业务拒绝以 isError:true 文本 JSON 返回且不写库', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(session, 'propose_answer', {
        draft: answerDraft('实现登录', 'node:missing', itemId),
      }),
    );

    expect(payload.isError).toBe(true);
    expect(payload.parsed['code']).toBe('PLAN_CHECK_BLOCKED');
    expect(typeof payload.parsed['message']).toBe('string');
    const details = payload.parsed['details'] as {
      findings: Array<{ code: string; citation: string | null }>;
    };
    expect(details.findings.map((entry) => entry.code)).toContain('unknown_fact');
    expect(details.findings.find((entry) => entry.code === 'unknown_fact')?.citation).toBe(
      'node:missing',
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toHaveLength(0);
  });

  it('propose_answer 参数校验：缺草案是协议错误，非法草案是工具错误', async () => {
    const { backend, dispatch } = makeProject();
    const session = createMcpSession(backend);

    const missing = await callToolFrame(session, 'propose_answer', {}, 1);
    expect(missing).toMatchObject({ error: { code: JSON_RPC_ERROR_CODES.invalidParams } });

    const invalidDraft = toolPayload(
      await callToolFrame(session, 'propose_answer', { draft: { schemaVersion: 'wrong' } }, 2),
    );
    expect(invalidDraft.isError).toBe(true);
    expect(invalidDraft.parsed['code']).toBe('INVALID_ARGUMENT');
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('MCP 收敛工具', () => {
  /** 在范围项目上追加未覆盖子句：保证 promise 阶段有多个动作，能验证 limit 截断。 */
  function makeConvergeProject() {
    const project = makeScopeProject();
    const { svc, versionId, goalId } = project;
    svc.dispatch({
      type: 'record_alignment',
      versionId,
      promise: '这一版交付范围',
      clauses: [
        { key: 'c1', text: '已覆盖子句', goalIds: [goalId] },
        { key: 'c2', text: '未覆盖子句', goalIds: [] },
        { key: 'c3', text: '未覆盖子句 3', goalIds: [] },
        { key: 'c4', text: '未覆盖子句 4', goalIds: [] },
      ],
      supportGoals: [],
      reason: '扩大未覆盖子句',
    });
    return project;
  }

  function scopeCommand(versionId: string): Command {
    return {
      type: 'record_scope_change',
      versionId,
      targetKind: 'clause',
      targetId: 'c2',
      targetSnapshot: '未覆盖子句',
      resolution: 'keep',
      reason: '确认保留未覆盖子句',
    };
  }

  function convergenceDraft(
    baseRevision: number,
    versionId: string,
    command: Command | null,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      schemaVersion: CONVERGE_DRAFT_SCHEMA_VERSION,
      baseRevision,
      version: versionId,
      proposalId: 'proposal:mcp-convergence',
      entries: [
        {
          stage: 'promise',
          code: 'clause_goal_missing',
          refId: 'c2',
          severity: 'blocking',
          command,
          todo: command === null ? '需要人补全命令' : null,
          refs: ['c2'],
        },
      ],
      ...overrides,
    };
  }

  it('converge_context 与 buildConverge 同源：版本 + limit，只读并返回草案合同', async () => {
    const { svc, backend, dispatch, versionId } = makeConvergeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const expected = JSON.parse(
      JSON.stringify(
        buildConverge(svc.state, versionId, { generatedAt: svc.state.project.updatedAt }),
      ),
    ) as Record<string, unknown>;
    const byId = toolPayload(
      await callToolFrame(session, 'converge_context', { version: versionId }, 1),
    );
    expect(byId.isError).toBe(false);
    expect(byId.parsed['plan']).toEqual(expected);
    expect((byId.parsed['plan'] as { schemaVersion: string }).schemaVersion).toBe('converge/v1');

    const versionName = svc.state.versions[versionId]!.name;
    const byName = toolPayload(
      await callToolFrame(session, 'converge_context', { version: versionName }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(byId.parsed);

    const limited = toolPayload(
      await callToolFrame(session, 'converge_context', { version: versionId, limit: 1 }, 3),
    );
    expect(limited.isError).toBe(false);
    const limitedPlan = limited.parsed['plan'] as {
      stages: Array<{ limit: number; actions: unknown[]; total: number; truncated: boolean }>;
      truncated: boolean;
    };
    expect(limitedPlan).toEqual(
      JSON.parse(
        JSON.stringify(
          buildConverge(svc.state, versionId, {
            generatedAt: svc.state.project.updatedAt,
            stageLimit: 1,
          }),
        ),
      ) as Record<string, unknown>,
    );
    expect(limitedPlan.stages.some((stage) => stage.total > 1)).toBe(true);
    for (const stage of limitedPlan.stages) {
      expect(stage.limit).toBe(1);
      expect(stage.actions.length).toBeLessThanOrEqual(1);
    }
    expect(limitedPlan.stages.some((stage) => stage.truncated)).toBe(true);
    expect(limitedPlan.truncated).toBe(true);

    // 草案合同：数值与白名单全部来自 core 常量，不是 MCP 自造规则。
    const contract = byId.parsed['draft'] as Record<string, unknown>;
    expect(contract['schemaVersion']).toBe(CONVERGE_DRAFT_SCHEMA_VERSION);
    expect(contract['stages']).toEqual([...CONVERGE_STAGES]);
    expect(contract['commandTypes']).toEqual([...CONVERGE_DRAFT_COMMAND_TYPES]);
    expect(contract['forbiddenCommandTypes']).toEqual([
      ...CONVERGE_DRAFT_FORBIDDEN_COMMAND_TYPES,
    ]);
    expect(contract['limits']).toEqual({
      stageLimit: CONVERGE_STAGE_LIMIT,
      stageLimitMax: CONVERGE_STAGE_LIMIT_MAX,
      proposalCommands: PROPOSAL_COMMAND_LIMIT,
    });
    expect(contract['commandTypes']).not.toContain('complete_node');
    expect(contract['commandTypes']).not.toContain('delete_node');
    expect(contract['commandTypes']).not.toContain('change_status');
    expect(contract['forbiddenCommandTypes']).toEqual(
      expect.arrayContaining(['complete_node', 'cancel_node', 'delete_node', 'change_status']),
    );
    for (const step of ['check', 'propose', 'approve', 'apply', 'readBack']) {
      expect(typeof contract[step], step).toBe('string');
    }

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('converge_context 参数校验：缺 / 空版本、非法 limit 与未知参数是协议错误；未知版本是工具错误', async () => {
    const { backend, versionId } = makeConvergeProject();
    const session = createMcpSession(backend);
    const cases: Array<Record<string, unknown>> = [
      {},
      { version: '' },
      { version: 1 },
      { version: versionId, limit: 0 },
      { version: versionId, limit: -1 },
      { version: versionId, limit: 1.5 },
      { version: versionId, limit: '2' },
      { version: versionId, limit: CONVERGE_STAGE_LIMIT_MAX + 1 },
      { version: versionId, extra: true },
    ];
    for (const [index, args] of cases.entries()) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: index + 1,
        method: 'tools/call',
        params: { name: 'converge_context', arguments: args },
      });
      expect(response, JSON.stringify(args)).toMatchObject({
        id: index + 1,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const unknown = toolPayload(
      await callToolFrame(session, 'converge_context', { version: '不存在' }, 99),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof unknown.parsed['message']).toBe('string');
    expect(unknown.parsed['details']).toBeTruthy();
  });

  it('propose_convergence dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_convergence',
        { draft: convergenceDraft(revision, versionId, scopeCommand(versionId)), dryRun: true },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:mcp-convergence',
      planId: 'proposal:mcp-convergence',
      baselineRevision: revision,
      version: { id: versionId },
      included: 1,
      blocking: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_convergence 只写一条 record_proposal：不批准、不应用、不执行内嵌命令', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const beforeVersion = JSON.stringify(svc.state.versions[versionId]);

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_convergence',
        { draft: convergenceDraft(revision, versionId, scopeCommand(versionId)) },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-convergence',
      planId: 'proposal:mcp-convergence',
      baselineRevision: revision,
      version: { id: versionId, name: svc.state.versions[versionId]!.name },
      included: 1,
      blocking: 0,
      revision: revision + 1,
    });
    expect(payload.parsed['eventIds']).toHaveLength(1);
    expect(payload.parsed['reason']).toContain('草案不是裁决');

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual(['record_scope_change']);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只记录提案：内嵌命令未执行，也没有批准 / 应用事件。
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(svc.state.events.filter((event) => event.type === 'scope.changed')).toHaveLength(0);
    expect(
      svc.state.events.filter(
        (event) => event.type === 'plan.approved' || event.type === 'plan.rejected',
      ),
    ).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-convergence', status: 'proposed' },
    ]);
    expect(JSON.stringify(svc.state.versions[versionId])).toBe(beforeVersion);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_convergence 业务拒绝以 isError:true 的 { code, message, details } 返回且不写库', async () => {
    const { svc, itemId, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '非法结构',
        draft: convergenceDraft(revision, versionId, scopeCommand(versionId), {
          schemaVersion: 'converge-draft/v2',
        }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '基线过期',
        draft: convergenceDraft(revision - 1, versionId, scopeCommand(versionId)),
        code: 'VERSION_CONFLICT',
      },
      {
        label: '未知版本',
        draft: convergenceDraft(revision, 'missing_version', scopeCommand('missing_version')),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '完成入口',
        draft: convergenceDraft(revision, versionId, { type: 'complete_node', nodeId: itemId }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '删除入口',
        draft: convergenceDraft(revision, versionId, { type: 'delete_node', nodeId: itemId }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '状态流转入口',
        draft: convergenceDraft(revision, versionId, {
          type: 'change_status',
          nodeId: itemId,
          to: 'completed',
        }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '提案裁决入口',
        draft: convergenceDraft(revision, versionId, {
          type: 'resolve_proposal',
          proposalId: 'proposal:x',
          decision: 'approve',
        }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '没有可执行命令',
        draft: convergenceDraft(revision, versionId, null),
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_convergence', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'propose_convergence', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 10,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 论证工具', () => {
  function requirementDraft(
    version: string,
    baseRevision: number,
    requirements: unknown[],
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      schemaVersion: REQUIREMENT_DRAFT_SCHEMA_VERSION,
      version,
      baseRevision,
      reason: '补齐本版需求论证',
      requirements,
      ...overrides,
    };
  }

  function makeRequirementProject() {
    const project = makeScopeProject();
    for (let index = 0; index < 6; index += 1) {
      project.svc.dispatch({
        type: 'create_node',
        parentId: project.versionId,
        input: { name: `论证事项 ${index + 1}`, type: 'task' },
      });
    }
    return project;
  }

  it('requirement_context 与 buildRequirementContext 同源：默认限量、只读且不产生事件', async () => {
    const { svc, backend, dispatch, versionId } = makeRequirementProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const expected = JSON.parse(
      JSON.stringify(
        buildRequirementContext(svc.state, versionId, {
          generatedAt: svc.state.project.updatedAt,
          limit: REQUIREMENT_CONTEXT_DEFAULT_LIMIT,
        }),
      ),
    ) as Record<string, unknown>;

    const byId = toolPayload(
      await callToolFrame(session, 'requirement_context', { version: versionId }, 1),
    );
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe('requirement-context/v1');
    expect(byId.parsed['baseRevision']).toBe(revision);
    expect(byId.parsed['boundary']).toMatchObject({ readOnly: true, writes: [] });
    expect(byId.parsed['truncation']).toMatchObject({
      items: {
        // makeScopeProject 自带 1 个事项，这里再追加 6 个。
        total: 7,
        kept: REQUIREMENT_CONTEXT_DEFAULT_LIMIT,
        limit: REQUIREMENT_CONTEXT_DEFAULT_LIMIT,
        truncated: true,
      },
    });
    expect(
      (byId.parsed['counts'] as { facts: { byKind: { item: number } } }).facts.byKind.item,
    ).toBe(REQUIREMENT_CONTEXT_DEFAULT_LIMIT);

    const versionName = svc.state.versions[versionId]!.name;
    const byName = toolPayload(
      await callToolFrame(session, 'requirement_context', { version: versionName }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    const tight = toolPayload(
      await callToolFrame(session, 'requirement_context', { version: versionId, limit: 1 }, 3),
    );
    expect(tight.isError).toBe(false);
    expect(tight.parsed['truncation']).toMatchObject({
      items: { total: 7, kept: 1, limit: 1, truncated: true },
    });
    expect(
      (tight.parsed['counts'] as { requirements: { total: number } }).requirements.total,
    ).toBe(0);

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('requirement_context 参数校验：缺 / 空版本与非法 limit 是协议错误；未知版本是工具错误', async () => {
    const { svc, backend, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const cases: Array<Record<string, unknown>> = [
      {},
      { version: '' },
      { version: 1 },
      { version: versionId, limit: 0 },
      { version: versionId, limit: -1 },
      { version: versionId, limit: 1.5 },
      { version: versionId, limit: '2' },
      { version: versionId, extra: true },
    ];
    for (const [index, args] of cases.entries()) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: index + 1,
        method: 'tools/call',
        params: { name: 'requirement_context', arguments: args },
      });
      expect(response, JSON.stringify(args)).toMatchObject({
        id: index + 1,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const unknown = toolPayload(
      await callToolFrame(session, 'requirement_context', { version: '不存在' }, 99),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof unknown.parsed['message']).toBe('string');
    expect(unknown.parsed['details']).toBeTruthy();
    expect(svc.revision).toBe(revision);
  });

  it('propose_requirement dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_requirement',
        {
          draft: requirementDraft(
            versionId,
            revision,
            [{ kind: 'problem', text: '玩家不知道怎么开始', refs: [`version:${versionId}`] }],
            { proposalId: 'proposal:mcp-requirement-dry' },
          ),
          dryRun: true,
        },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:mcp-requirement-dry',
      planId: 'proposal:mcp-requirement-dry',
      baselineRevision: revision,
      versionId,
      requirementCount: 1,
      commands: 1,
      blocking: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_requirement 只写一条 record_proposal（内含 record_requirement），不执行内嵌命令', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const beforeVersion = JSON.stringify(svc.state.versions[versionId]);

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_requirement',
        {
          draft: requirementDraft(
            versionId,
            revision,
            [
              { kind: 'problem', text: '玩家不知道怎么开始', refs: [`version:${versionId}`] },
              { kind: 'assumption', text: '玩家会回来', falsify: '次日留存低于 10%' },
            ],
            { proposalId: 'proposal:mcp-requirement' },
          ),
        },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-requirement',
      planId: 'proposal:mcp-requirement',
      baselineRevision: revision,
      versionId,
      requirementCount: 2,
      commands: 2,
      blocking: 0,
      warning: 0,
      diff: { added: 0, updated: 0, removed: 0 },
      revision: revision + 1,
    });
    expect(payload.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual([
      'record_requirement',
      'record_requirement',
    ]);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(svc.state.events.filter((event) => event.type === 'requirement.recorded')).toHaveLength(
      0,
    );
    expect(
      svc.state.events.filter(
        (event) => event.type === 'plan.approved' || event.type === 'plan.rejected',
      ),
    ).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-requirement', status: 'proposed' },
    ]);
    expect(JSON.stringify(svc.state.versions[versionId])).toBe(beforeVersion);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_requirement 业务拒绝以 isError:true 的 { code, message, details } 返回且不写库', async () => {
    const { svc, backend, dispatch, versionId } = makeScopeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '未知版本',
        draft: requirementDraft('missing_version', revision, [{ kind: 'problem', text: '问题' }], {
          proposalId: 'proposal:mcp-requirement-missing-version',
        }),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '基线过期',
        draft: requirementDraft(versionId, revision - 1, [{ kind: 'problem', text: '问题' }], {
          proposalId: 'proposal:mcp-requirement-stale',
        }),
        code: 'PLAN_CHECK_BLOCKED',
      },
      {
        label: '未知引用',
        draft: requirementDraft(
          versionId,
          revision,
          [{ kind: 'problem', text: '问题', refs: ['memory:missing'] }],
          { proposalId: 'proposal:mcp-requirement-bad-ref' },
        ),
        code: 'PLAN_CHECK_BLOCKED',
      },
      {
        label: 'assumption 缺可证伪条件',
        draft: requirementDraft(
          versionId,
          revision,
          [{ kind: 'assumption', text: '假设' }],
          { proposalId: 'proposal:mcp-requirement-no-falsify' },
        ),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空论证列表',
        draft: requirementDraft(versionId, revision, [], {
          proposalId: 'proposal:mcp-requirement-empty',
        }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空原因',
        draft: requirementDraft(versionId, revision, [{ kind: 'problem', text: '问题' }], {
          proposalId: 'proposal:mcp-requirement-bad-reason',
          reason: '   ',
        }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_requirement', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    // 内嵌命令预演失败：返回 PLAN_CHECK_BLOCKED，也不写库。
    const cancelledVersionId = svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name: '已取消版本', type: 'version' },
    }).find((event) => event.type === 'version.created')!.nodeId!;
    svc.dispatch({ type: 'cancel_node', nodeId: cancelledVersionId, reason: '这一版不做了' });
    const cancelledRevision = svc.revision;
    const blocked = toolPayload(
      await callToolFrame(
        session,
        'propose_requirement',
        {
          draft: requirementDraft(
            cancelledVersionId,
            cancelledRevision,
            [{ kind: 'problem', text: '取消后的版本' }],
            { proposalId: 'proposal:mcp-requirement-blocked' },
          ),
        },
        20,
      ),
    );
    expect(blocked.isError).toBe(true);
    expect(blocked.parsed['code']).toBe('PLAN_CHECK_BLOCKED');
    expect(blocked.parsed['details']).toMatchObject({
      proposalId: 'proposal:mcp-requirement-blocked',
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'propose_requirement', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 10,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const badDryRun = await session.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'propose_requirement',
        arguments: {
          draft: requirementDraft(cancelledVersionId, cancelledRevision, [
            { kind: 'problem', text: 'x' },
          ]),
          dryRun: 'yes',
        },
      },
    });
    expect(badDryRun).toMatchObject({
      id: 11,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 反证工具', () => {
  function makeChallengeProject() {
    const project = makeProject();
    const { svc, itemId } = project;
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '登录失败有提示' });
    const criterionA = svc.state.items[itemId]!.criteria.at(-1)!.id;
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '登录成功跳转' });
    const criterionB = svc.state.items[itemId]!.criteria.at(-1)!.id;
    return { ...project, criterionA, criterionB };
  }

  function challengeDraft(
    item: string,
    operations: unknown[],
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      schemaVersion: CHALLENGE_DRAFT_SCHEMA_VERSION,
      item,
      reason: '补充反证',
      operations,
      ...overrides,
    };
  }

  function challengeOperation(
    criterionId: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      type: 'record_challenge',
      criterionId,
      method: 'counterexample',
      outcome: 'refuted',
      attempt: '复现失败路径',
      reason: '存在反例',
      ...overrides,
    };
  }

  it('challenge_context 只读：返回条件覆盖、最近挑战、hints 与草案合同，不产生事件', async () => {
    const { svc, itemId, criterionA, backend } = makeChallengeProject();
    const session = createMcpSession(backend);
    svc.dispatch({
      type: 'record_challenge',
      itemId,
      criterionId: criterionA,
      method: 'test',
      outcome: 'survived',
      attempt: '回归通过',
      reason: '未复现反例',
    });
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const payload = toolPayload(
      await callToolFrame(session, 'challenge_context', { item: itemId, limit: 1 }),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      schemaVersion: CHALLENGE_CONTEXT_SCHEMA_VERSION,
      generatedAt: FIXED_NOW,
      revision,
      item: { id: itemId, name: '实现登录' },
      draft: {
        schemaVersion: CHALLENGE_DRAFT_SCHEMA_VERSION,
        operations: ['record_challenge'],
        limits: { operations: CHALLENGE_DRAFT_OPERATION_LIMIT },
      },
      boundary: { readOnly: true, writes: [] },
    });
    expect(payload.parsed['recent']).toHaveLength(1);
    expect(payload.parsed['criteria']).toHaveLength(2);
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);

    const unknown = toolPayload(
      await callToolFrame(session, 'challenge_context', { item: '不存在' }, 2),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof unknown.parsed['message']).toBe('string');
    expect(unknown.parsed['details']).toBeTruthy();

    const badLimit = await session.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'challenge_context', arguments: { item: itemId, limit: 0 } },
    });
    expect(badLimit).toMatchObject({ id: 3, error: { code: JSON_RPC_ERROR_CODES.invalidParams } });
  });

  it('propose_challenge dryRun 只校验；写入只落一条 record_proposal（内嵌 record_challenge），不批准不应用', async () => {
    const { svc, itemId, criterionA, criterionB, backend, dispatch } = makeChallengeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const draft = challengeDraft(
      itemId,
      [
        challengeOperation(criterionA, { attempt: '反例 A', reason: 'A 不成立' }),
        challengeOperation(criterionB, {
          method: 'test',
          outcome: 'survived',
          attempt: '回归 B',
          reason: 'B 通过',
        }),
      ],
      { baselineRevision: revision },
    );

    const dry = toolPayload(
      await callToolFrame(session, 'propose_challenge', { draft, dryRun: true }),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      revision: null,
      baselineRevision: revision,
      itemId,
      blocking: 0,
      commands: 2,
      eventIds: [],
    });
    expect(String(dry.parsed['proposalId'])).toMatch(/^proposal_/);
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(await callToolFrame(session, 'propose_challenge', { draft }, 2));
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      revision: revision + 1,
      baselineRevision: revision,
      itemId,
      blocking: 0,
      commands: 2,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual([
      'record_challenge',
      'record_challenge',
    ]);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只记录提案：内嵌命令未执行，也没有批准 / 应用事件。
    expect(svc.state.events.filter((event) => event.type === 'challenge.recorded')).toHaveLength(0);
    expect(
      svc.state.events.filter(
        (event) => event.type === 'plan.approved' || event.type === 'plan.rejected',
      ),
    ).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([{ status: 'proposed' }]);
  });

  it('propose_challenge 业务拒绝以 isError:true 的 { code, message, details } 返回且不写库', async () => {
    const { svc, itemId, criterionA, backend, dispatch } = makeChallengeProject();
    const session = createMcpSession(backend);
    const otherId = svc.dispatch({
      type: 'create_node',
      parentId: svc.rootId,
      input: { name: '其它事项' },
    }).find((event) => event.type === 'item.created')!.nodeId!;
    svc.dispatch({ type: 'add_criterion', nodeId: otherId, description: '其它条件' });
    const foreignCriterion = svc.state.items[otherId]!.criteria.at(-1)!.id;
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '协议版本',
        draft: challengeDraft(itemId, [challengeOperation(criterionA)], {
          schemaVersion: 'challenge-draft/v2',
        }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '超过操作上限',
        draft: challengeDraft(
          itemId,
          Array.from({ length: CHALLENGE_DRAFT_OPERATION_LIMIT + 1 }, () =>
            challengeOperation(criterionA),
          ),
        ),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '条件不属于该事项',
        draft: challengeDraft(itemId, [challengeOperation(foreignCriterion)]),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '基线过期',
        draft: challengeDraft(itemId, [challengeOperation(criterionA)], {
          baselineRevision: revision - 1,
        }),
        code: 'VERSION_CONFLICT',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_challenge', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'propose_challenge', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 10,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const badDryRun = await session.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'propose_challenge',
        arguments: { draft: challengeDraft(itemId, [challengeOperation(criterionA)]), dryRun: 'yes' },
      },
    });
    expect(badDryRun).toMatchObject({
      id: 11,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 验证工具', () => {
  function makeVerificationProject() {
    const project = makeProject();
    const { svc, itemId } = project;
    svc.dispatch({
      type: 'add_criterion',
      nodeId: itemId,
      description: '测试通过',
      required: true,
    });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    const evidenceId = svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'repo://login-report',
      criterionIds: [criterionId],
    })[0]!.payload['evidenceId'] as string;
    svc.dispatch({ type: 'change_status', nodeId: itemId, to: 'review' });
    return { ...project, criterionId, evidenceId };
  }

  function verificationDraft(
    itemId: string,
    criterionId: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      schemaVersion: VERIFICATION_DRAFT_SCHEMA_VERSION,
      item: itemId,
      reason: '补充验证',
      operations: [
        {
          type: 'record_verification',
          criterionId,
          method: 'test',
          outcome: 'survived',
          attempt: '回归通过',
          reason: '证据支持',
        },
      ],
      ...overrides,
    };
  }

  it('verification_context 与 buildVerificationContext 同源：只读，不接受写入参数', async () => {
    const { svc, itemId, backend, dispatch, criterionId } = makeVerificationProject();
    svc.dispatch({
      type: 'record_verification',
      itemId,
      criterionId,
      method: 'test',
      outcome: 'survived',
      attempt: '回归通过',
      reason: '证据支持',
    });
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildVerificationContext(svc.state, itemId, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const byId = toolPayload(
      await callToolFrame(session, 'verification_context', { item: itemId }, 1),
    );
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe('verification-context/v1');
    expect(byId.parsed['boundary']).toMatchObject({ readOnly: true, writes: [] });

    const byName = toolPayload(
      await callToolFrame(session, 'verification_context', { item: '实现登录' }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    const limited = toolPayload(
      await callToolFrame(session, 'verification_context', { item: itemId, limit: 1 }, 3),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed['limits']).toMatchObject({ recent: 1 });

    // 只读工具不接受写入参数（项目在启动时绑定）。
    for (const extra of [
      { reason: '写入原因' },
      { operations: [] },
      { command: { type: 'record_verification' } },
      { project: 'p1' },
    ]) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'verification_context', arguments: { item: itemId, ...extra } },
      });
      expect(response).toMatchObject({
        id: 4,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const unknown = toolPayload(
      await callToolFrame(session, 'verification_context', { item: '不存在' }, 5),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('propose_verification dryRun 只校验；写入只落一条 record_proposal，不执行内嵌命令', async () => {
    const { svc, itemId, backend, dispatch, criterionId } = makeVerificationProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const draft = verificationDraft(itemId, criterionId, {
      proposalId: 'proposal:mcp-verify',
      baseRevision: revision,
    });

    const dry = toolPayload(
      await callToolFrame(session, 'propose_verification', { draft, dryRun: true }, 1),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      revision: null,
      proposalId: 'proposal:mcp-verify',
      planId: 'proposal:mcp-verify',
      baselineRevision: revision,
      itemId,
      blocking: 0,
      warning: 0,
      commands: 1,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(
      await callToolFrame(session, 'propose_verification', { draft }, 2),
    );
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      revision: revision + 1,
      proposalId: 'proposal:mcp-verify',
      planId: 'proposal:mcp-verify',
      baselineRevision: revision,
      itemId,
      blocking: 0,
      warning: 0,
      commands: 1,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual(['record_verification']);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只记录提案：内嵌命令未执行，也没有批准 / 应用事件。
    expect(
      svc.state.events.filter((event) => event.type === 'verification.recorded'),
    ).toHaveLength(0);
    expect(svc.state.events.filter((event) => event.type === 'plan.approved')).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-verify', status: 'proposed' },
    ]);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_verification 业务拒绝以 isError:true 返回且不写库；缺参 / 坏 dryRun 是协议错误', async () => {
    const { svc, itemId, backend, dispatch, criterionId } = makeVerificationProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '过期基线',
        draft: verificationDraft(itemId, criterionId, { baseRevision: revision - 1 }),
        code: 'VERSION_CONFLICT',
      },
      {
        label: '未知条件',
        draft: verificationDraft(itemId, 'criterion_missing'),
        code: 'NODE_NOT_FOUND',
      },
    ];
    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_verification', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }

    // 非 review 事项：结构与引用通过，命令层预演拒绝。
    const other = makeProject();
    other.svc.dispatch({
      type: 'add_criterion',
      nodeId: other.itemId,
      description: '条件',
      required: true,
    });
    const otherCriterion = other.svc.state.items[other.itemId]!.criteria[0]!.id;
    const otherSession = createMcpSession(other.backend);
    const notReview = toolPayload(
      await callToolFrame(otherSession, 'propose_verification', {
        draft: verificationDraft(other.itemId, otherCriterion),
      }),
    );
    expect(notReview.isError).toBe(true);
    expect(notReview.parsed['code']).toBe('PLAN_CHECK_BLOCKED');
    expect(other.dispatch).not.toHaveBeenCalled();
    expect(
      other.svc.state.events.filter((event) => event.type === 'verification.recorded'),
    ).toHaveLength(0);
    expect(projectProposals(other.svc.state)).toEqual([]);

    for (const [id, args] of [
      [10, {}],
      [11, { draft: verificationDraft(itemId, criterionId), dryRun: 'yes' }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'propose_verification', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('项目只绑定一次：验证工具复用 createHubAgentBackend 启动时绑定的项目 id', async () => {
    const { svc, itemId, criterionId } = makeVerificationProject();
    const state = svc.state;
    const getState = vi.fn(async () => state);
    const command = vi.fn(
      async (projectId: string, _command: Command, _expectedRevision?: number) => ({
        revision: svc.revision + 1,
        events: [{ eventId: 'event-verification-proposal' }],
      }),
    );
    const client = { getState, command } as unknown as HubClient;
    const backend = createHubAgentBackend(client, 'p1', () => FIXED_NOW);
    const session = createMcpSession(backend);

    const context = toolPayload(
      await callToolFrame(session, 'verification_context', { item: itemId }, 1),
    );
    expect(context.isError).toBe(false);
    expect(getState).toHaveBeenCalledTimes(1);
    expect(getState).toHaveBeenCalledWith('p1');

    const revision = svc.revision;
    const written = toolPayload(
      await callToolFrame(
        session,
        'propose_verification',
        {
          draft: verificationDraft(itemId, criterionId, {
            proposalId: 'proposal:bound-once',
            baseRevision: revision,
          }),
        },
        2,
      ),
    );
    expect(written.isError).toBe(false);
    expect(getState).toHaveBeenCalledTimes(2);
    expect(getState).toHaveBeenLastCalledWith('p1');
    expect(command).toHaveBeenCalledTimes(1);
    expect(command.mock.calls[0]![0]).toBe('p1');
    expect((command.mock.calls[0]![1] as Command).type).toBe('record_proposal');
    expect(command.mock.calls[0]![2]).toBe(revision);
  });
});

describe('MCP 工程现实工具', () => {
  const COMMIT_A = 'a'.repeat(40);
  const COMMIT_B = 'b'.repeat(40);
  const COMMIT_C = 'c'.repeat(40);

  function makeRealityProject() {
    const project = makeProject();
    const { svc, itemId } = project;
    const versionId = svc.rootId;
    svc.dispatch({ type: 'set_version_expectation', versionId, expectation: '上线可用' });
    svc.dispatch({
      type: 'record_alignment',
      versionId,
      promise: svc.state.versions[versionId]!.description,
      clauses: [{ key: 'c1', text: '登录可用', goalIds: [] }],
      supportGoals: [],
      reason: '核对版本交付',
    });
    svc.dispatch({
      type: 'add_criterion',
      nodeId: itemId,
      description: '可登录',
      required: true,
    });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    svc.dispatch({
      type: 'declare_item_paths',
      itemId,
      paths: ['packages/core/src'],
      reason: '拥有路径',
    });
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: COMMIT_A,
      summary: '登录改动',
      files: [{ path: 'packages/core/src/login.ts' }],
    });
    svc.dispatch({
      type: 'record_change',
      itemId,
      commit: COMMIT_B,
      summary: '文档改动',
      files: [{ path: 'docs/readme.md' }],
    });
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'repo://e1',
      criterionIds: [criterionId],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: itemId,
      criterionId,
      command: 'pnpm test',
      exitCode: 0,
    });
    svc.dispatch({
      type: 'record_review',
      itemId,
      verdict: 'approve',
      reason: '独立审查通过',
    });
    return { ...project, versionId, criterionId };
  }

  it('reality_context 与 buildRealityContext 同源：只读，不接受 git / project 参数', async () => {
    const { svc, backend, dispatch, versionId } = makeRealityProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildRealityContext(svc.state, versionId, { generatedAt: svc.state.project.updatedAt }),
      ),
    ) as Record<string, unknown>;

    const byId = toolPayload(
      await callToolFrame(session, 'reality_context', { version: versionId }, 1),
    );
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe(REALITY_CONTEXT_SCHEMA_VERSION);
    expect(byId.parsed['boundary']).toMatchObject({ readOnly: true, writes: [] });

    const versionName = svc.state.versions[versionId]!.name;
    const byName = toolPayload(
      await callToolFrame(session, 'reality_context', { version: versionName }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    const limited = toolPayload(
      await callToolFrame(session, 'reality_context', { version: versionId, limit: 1 }, 3),
    );
    expect(limited.isError).toBe(false);
    expect((limited.parsed['recent'] as { changes: unknown[] }).changes).toHaveLength(1);
    expect(limited.parsed['truncation']).toMatchObject({
      changes: { total: 2, kept: 1, limit: 1, truncated: true },
    });
    expect(limited.parsed['counts']).toEqual(expected['counts']);

    // 只读工具不运行 git，也不接受 git / 项目参数（项目在启动时绑定）。
    for (const extra of [{ from: 'HEAD' }, { gitFrom: 'HEAD' }, { project: 'p1' }]) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'reality_context', arguments: { version: versionId, ...extra } },
      });
      expect(response).toMatchObject({
        id: 4,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const unknown = toolPayload(
      await callToolFrame(session, 'reality_context', { version: '不存在' }, 5),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('propose_reality dryRun 只校验；写入只落一条 record_proposal，不批准不应用', async () => {
    const { svc, itemId, backend, dispatch, versionId } = makeRealityProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const pathsEventsBefore = svc.state.events.filter(
      (event) => event.type === 'item.paths_declared',
    ).length;
    const draft = {
      schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
      version: versionId,
      reason: '补齐路径与改动',
      proposalId: 'proposal:mcp-reality',
      baselineRevision: revision,
      operations: [
        {
          type: 'declare_item_paths',
          item: itemId,
          paths: ['packages/core/src/login'],
          reason: '声明新路径',
        },
        {
          type: 'record_change',
          item: itemId,
          commit: COMMIT_C,
          summary: '补充登录改动',
          files: [{ path: 'packages/core/src/login.ts', status: 'modified' }],
        },
      ],
    };

    const dry = toolPayload(
      await callToolFrame(session, 'propose_reality', { draft, dryRun: true }, 1),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:mcp-reality',
      planId: 'proposal:mcp-reality',
      baselineRevision: revision,
      versionId,
      commands: 2,
      blocking: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(await callToolFrame(session, 'propose_reality', { draft }, 2));
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-reality',
      planId: 'proposal:mcp-reality',
      baselineRevision: revision,
      versionId,
      commands: 2,
      blocking: 0,
      revision: revision + 1,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual([
      'declare_item_paths',
      'record_change',
    ]);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只记录提案：内嵌命令未执行，也没有批准 / 应用事件。
    expect(
      svc.state.events.filter((event) => event.type === 'item.paths_declared'),
    ).toHaveLength(pathsEventsBefore);
    expect(
      svc.state.events.filter(
        (event) =>
          event.type === 'change.recorded' &&
          (event as { commit?: string }).commit === COMMIT_C,
      ),
    ).toHaveLength(0);
    expect(
      svc.state.events.filter(
        (event) => event.type === 'plan.approved' || event.type === 'plan.rejected',
      ),
    ).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-reality', status: 'proposed' },
    ]);
  });

  it('propose_reality 业务拒绝以 isError:true 返回且不写库；缺参数 / 非法 dryRun 是协议错误', async () => {
    const { svc, itemId, backend, dispatch, versionId } = makeRealityProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const base = {
      schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
      version: versionId,
      reason: '现实草案',
      operations: [
        {
          type: 'declare_item_paths',
          item: itemId,
          paths: ['packages/core/src'],
          reason: '重复声明',
        },
      ],
    };

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '协议版本',
        draft: { ...base, schemaVersion: 'reality-draft/v2' },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '未知事项',
        draft: {
          ...base,
          operations: [
            { type: 'declare_item_paths', item: '不存在', paths: ['a'], reason: 'x' },
          ],
        },
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '基线过期',
        draft: { ...base, baselineRevision: revision - 1 },
        code: 'VERSION_CONFLICT',
      },
      { label: '空操作', draft: { ...base, operations: [] }, code: 'INVALID_ARGUMENT' },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_reality', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'propose_reality', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 10,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    const badDryRun = await session.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'propose_reality', arguments: { draft: base, dryRun: 'yes' } },
    });
    expect(badDryRun).toMatchObject({
      id: 11,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 作业工具', () => {
  function makeWorkProject() {
    const project = makeProject();
    const { svc, itemId } = project;
    for (let index = 0; index < 3; index += 1) {
      svc.dispatch({
        type: 'add_criterion',
        nodeId: itemId,
        description: `条件 ${index + 1}`,
        required: index === 0,
      });
    }
    const criterionIds = svc.state.items[itemId]!.criteria.map((criterion) => criterion.id);
    return { ...project, criterionIds };
  }

  function submission(
    itemId: string,
    criterionIds: string[],
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      schemaVersion: SUBMISSION_SCHEMA_VERSION,
      item: itemId,
      reason: '回收本轮作业结果',
      operations: [
        { type: 'set_progress', value: 0.5, reason: '完成一半' },
        {
          type: 'submit_evidence',
          uri: 'artifact://mcp-submission',
          criterionIds: [criterionIds[0]],
        },
      ],
      ...overrides,
    };
  }

  it('work_assignment 与 buildWorkAssignment 同源：id / 名称解析、limit 截断且只读', async () => {
    const { svc, itemId, backend, dispatch } = makeWorkProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildWorkAssignment(svc.state, itemId, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const byId = toolPayload(await callToolFrame(session, 'work_assignment', { item: itemId }, 1));
    expect(byId.isError).toBe(false);
    expect(byId.parsed).toEqual(expected);
    expect(byId.parsed['schemaVersion']).toBe('assignment/v1');
    expect(byId.parsed['revision']).toBe(revision);
    expect(byId.parsed['target']).toMatchObject({ id: itemId, name: '实现登录' });
    expect(byId.parsed['submission']).toMatchObject({
      schemaVersion: SUBMISSION_SCHEMA_VERSION,
      item: itemId,
      baseRevision: revision,
    });

    const byName = toolPayload(
      await callToolFrame(session, 'work_assignment', { item: '实现登录' }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed).toEqual(expected);

    const limited = toolPayload(
      await callToolFrame(session, 'work_assignment', { item: itemId, limit: 1 }, 3),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed['brief']).toMatchObject({
      criteria: { total: 3, truncated: true },
    });
    expect(
      ((limited.parsed['brief'] as { criteria: { entries: unknown[] } }).criteria.entries),
    ).toHaveLength(1);

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('work_assignment 参数校验：缺 item / 非法 limit 是协议错误；未知事项是工具错误', async () => {
    const { svc, itemId, backend } = makeWorkProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    for (const [index, args] of ([
      {},
      { item: '' },
      { item: 1 },
      { item: itemId, limit: 0 },
      { item: itemId, limit: 1.5 },
      { item: itemId, limit: '2' },
      { item: itemId, extra: true },
    ] as Array<Record<string, unknown>>).entries()) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: index + 1,
        method: 'tools/call',
        params: { name: 'work_assignment', arguments: args },
      });
      expect(response, JSON.stringify(args)).toMatchObject({
        id: index + 1,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const unknown = toolPayload(
      await callToolFrame(session, 'work_assignment', { item: '不存在' }, 99),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof unknown.parsed['message']).toBe('string');
    expect(unknown.parsed['details']).toBeTruthy();
    expect(svc.revision).toBe(revision);
  });

  it('propose_submission dryRun 只校验不落库；写入只落一条 record_proposal，不执行内嵌命令', async () => {
    const { svc, itemId, criterionIds, backend, dispatch } = makeWorkProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const beforeItem = JSON.stringify(svc.state.items[itemId]);
    const draft = submission(itemId, criterionIds, {
      baseRevision: revision,
      proposalId: 'proposal:mcp-submission',
    });

    const dry = toolPayload(
      await callToolFrame(
        session,
        'propose_submission',
        {
          item: itemId,
          submission: { ...draft, proposalId: 'proposal:mcp-submission-dry' },
          dryRun: true,
        },
        1,
      ),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:mcp-submission-dry',
      planId: 'proposal:mcp-submission-dry',
      baselineRevision: revision,
      itemId,
      commands: 2,
      blocking: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(
      await callToolFrame(session, 'propose_submission', { item: itemId, submission: draft }, 2),
    );
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:mcp-submission',
      planId: 'proposal:mcp-submission',
      baselineRevision: revision,
      itemId,
      commands: 2,
      blocking: 0,
      revision: revision + 1,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual([
      'set_progress',
      'submit_evidence',
    ]);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只记录提案：内嵌命令未执行，也没有批准 / 应用事件。
    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(
      svc.state.events.filter(
        (event) => event.type === 'plan.approved' || event.type === 'plan.rejected',
      ),
    ).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:mcp-submission', status: 'proposed' },
    ]);
    expect(JSON.stringify(svc.state.items[itemId])).toBe(beforeItem);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_submission 业务拒绝以 isError:true 返回且不写库；缺参 / 非法 dryRun 是协议错误', async () => {
    const { svc, itemId, criterionIds, backend, dispatch } = makeWorkProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const base = submission(itemId, criterionIds, { baseRevision: revision });

    const cases: Array<{ label: string; submission: Record<string, unknown>; code: string }> = [
      {
        label: '未知条件',
        submission: {
          ...base,
          operations: [
            { type: 'record_check', criterionId: 'missing', command: 'pnpm test', exitCode: 0 },
          ],
        },
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '基线过期',
        submission: { ...base, baseRevision: revision - 1 },
        code: 'VERSION_CONFLICT',
      },
      {
        label: '空操作',
        submission: { ...base, operations: [] },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '事项不一致',
        submission: { ...base, item: svc.rootId },
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(
          session,
          'propose_submission',
          { item: itemId, submission: entry.submission },
          index + 1,
        ),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    for (const [id, args] of [
      [10, { item: itemId }],
      [11, { item: itemId, submission: base, dryRun: 'yes' }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'propose_submission', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });
});

describe('MCP 授权工具', () => {
  function makeDelegationProject(
    grants: Array<'delegate_memory' | 'delegate_inquiry' | 'delegate_capture'> = ['delegate_memory'],
  ) {
    const project = makeProject();
    project.svc.dispatch({
      type: 'record_delegation_policy',
      grants,
      maxCommands: 5,
      maxApprovals: 20,
      reason: '授权测试',
    });
    return project;
  }

  it('delegation_context 与 delegation/v1 台账同源：授权码 / 上限 / 预算 / 不可代批命令，只读不改 revision', async () => {
    const { svc, backend, dispatch } = makeDelegationProject([
      'delegate_memory',
      'delegate_capture',
    ]);
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const policy = latestDelegationPolicy(svc.state)!;

    const payload = toolPayload(await callToolFrame(session, 'delegation_context', {}, 1));
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      schemaVersion: 'agent-tools/v1',
      revision,
      policyId: policy.policyId,
      revoked: false,
      grants: ['delegate_memory', 'delegate_capture'],
      limits: { maxCommands: 5, maxApprovals: 20 },
      budget: { used: 0, max: 20, remaining: 20, exhausted: false },
      approvals: [],
      approvalsTotal: 0,
      approvalsTruncated: false,
    });
    expect(String(payload.parsed['summary'])).toContain('delegate_memory');

    const grantViews = payload.parsed['grantViews'] as Array<Record<string, unknown>>;
    expect(grantViews.map((view) => view['code'])).toEqual([...DELEGATION_GRANT_CODES]);
    expect(grantViews.find((view) => view['code'] === 'delegate_memory')).toMatchObject({
      granted: true,
      commands: ['record_conclusion', 'retract_conclusion', 'record_assumption_review'],
    });
    expect(grantViews.find((view) => view['code'] === 'delegate_inquiry')).toMatchObject({
      granted: false,
    });

    const nonDelegable = payload.parsed['nonDelegableCommands'] as string[];
    for (const forbidden of DELEGATION_FORBIDDEN_COMMANDS) {
      expect(nonDelegable).toContain(forbidden);
    }
    expect(nonDelegable).toContain('record_delegation_policy');
    expect(nonDelegable).not.toContain('record_conclusion');
    expect(nonDelegable).not.toContain('set_progress');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);

    // 无参数工具：带任何参数都是协议错误。
    const withArgs = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'delegation_context', arguments: { limit: 1 } },
    });
    expect(withArgs).toMatchObject({
      id: 2,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });

  it('没有策略：无授权、预算与上限为 null，仍列出不可代批命令', async () => {
    const { svc, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(await callToolFrame(session, 'delegation_context', {}, 1));
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      revision,
      policyId: null,
      revoked: false,
      grants: [],
      limits: null,
      budget: null,
      approvals: [],
      approvalsTotal: 0,
      summary: '无授权（历史策略 0 条，代批 0 次）',
    });
    expect((payload.parsed['nonDelegableCommands'] as string[]).length).toBeGreaterThan(0);
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('最近代批来自台账：Agent 记录提案时代批自动批准，只读返回摘要并消耗预算', async () => {
    const { svc, backend, dispatch } = makeDelegationProject(['delegate_memory']);
    svc.withActor({ id: 'agent-1', type: 'agent' });
    svc.dispatch({
      type: 'record_proposal',
      proposalId: 'proposal-delegated',
      planId: 'proposal-delegated',
      baselineRevision: svc.state.project.revision,
      reason: '代批测试',
      commands: [
        { type: 'record_conclusion', kind: 'note', text: '代批记忆', scope: 'project' },
      ],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 0, removed: 0 },
    });
    svc.withActor({ id: 'tester', type: 'user' });
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(await callToolFrame(session, 'delegation_context', {}, 1));
    expect(payload.isError).toBe(false);
    expect(payload.parsed['budget']).toMatchObject({ used: 1, max: 20, remaining: 19 });
    expect(payload.parsed['approvals']).toMatchObject([
      {
        proposalId: 'proposal-delegated',
        planId: 'proposal-delegated',
        grantCodes: ['delegate_memory'],
        commandCount: 1,
        commandSummary: 'record_conclusion×1',
        applied: false,
      },
    ]);
    expect(payload.parsed['approvalsTotal']).toBe(1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('record_delegation_policy 不是 MCP 工具：调用被拒且不写库', async () => {
    const { svc, backend, dispatch } = makeDelegationProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'record_delegation_policy',
        { grants: [], maxCommands: 1, maxApprovals: 1, reason: 'Agent 自授权' },
        1,
      ),
    );
    expect(payload.isError).toBe(true);
    expect(payload.parsed['code']).toBe('INVALID_ARGUMENT');
    expect(String(payload.parsed['message'])).toContain('未知工具');
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });
});

describe('MCP 决策工具', () => {
  function makeDecisionProject() {
    const project = makeProject();
    const { svc, itemId } = project;
    svc.dispatch({
      type: 'record_decision',
      decisionId: 'decision:ctx',
      title: '选择路径',
      reason: '需要裁决',
      options: [
        { key: 'a', label: '路径 A', commands: [] },
        { key: 'b', label: '路径 B', commands: [] },
      ],
      refs: [`node:${itemId}`],
    });
    return { ...project, existingDecisionId: 'decision:ctx' };
  }

  function decisionDraft(
    itemId: string,
    baseRevision: number,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      schemaVersion: DECISION_DRAFT_SCHEMA_VERSION,
      decisionId: 'decision:mcp',
      title: '选择路径',
      question: '走哪条？',
      baseRevision,
      reason: '记录待批决策',
      options: [
        { key: 'a', label: '路径 A', commands: [] },
        { key: 'b', label: '路径 B', commands: [] },
      ],
      recommendation: 'a',
      refs: [`node:${itemId}`],
      ...overrides,
    };
  }

  it('decision_context 与 buildDecisionContext 同源：target / version / limit 生效且只读', async () => {
    const { svc, backend, dispatch } = makeDecisionProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildDecisionContext(svc.state, {
          generatedAt: svc.state.project.updatedAt,
          target: 'decision:decision:ctx',
        }),
      ),
    ) as Record<string, unknown>;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'decision_context',
        { target: 'decision:decision:ctx' },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(expected);
    expect(payload.parsed['schemaVersion']).toBe('decision-context/v1');
    expect(payload.parsed['status']).toBe('ready');
    expect(payload.parsed['target']).toMatchObject({
      kind: 'decision',
      id: 'decision:ctx',
    });

    const limited = toolPayload(
      await callToolFrame(
        session,
        'decision_context',
        { target: 'decision:decision:ctx', limit: 1 },
        2,
      ),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed['options']).toHaveLength(1);
    expect(limited.parsed['counts']).toMatchObject({ options: 1 });
    expect(limited.parsed['truncation']).toMatchObject({
      options: { kept: 1, total: 2, truncated: true },
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('decision_context 参数校验：未知目标 / 非法 target 是工具错误，非法 limit 与缺参数是协议错误', async () => {
    const { svc, backend, dispatch } = makeDecisionProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const unknown = toolPayload(
      await callToolFrame(session, 'decision_context', { target: 'decision:missing' }, 1),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');

    const malformed = toolPayload(
      await callToolFrame(session, 'decision_context', { target: 'item' }, 2),
    );
    expect(malformed.isError).toBe(true);
    expect(malformed.parsed['code']).toBe('INVALID_ARGUMENT');

    for (const [index, args] of [
      { limit: 0 },
      { limit: 1.5 },
      { target: '' },
      { target: 'decision:decision:ctx', unknown: true },
    ].entries()) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: 10 + index,
        method: 'tools/call',
        params: { name: 'decision_context', arguments: args },
      });
      expect(response, JSON.stringify(args)).toMatchObject({
        id: 10 + index,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('propose_decision dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, itemId, backend, dispatch } = makeDecisionProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_decision',
        { draft: decisionDraft(itemId, revision), dryRun: true },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: 'proposal:decision:mcp',
      planId: 'proposal:decision:mcp',
      decisionId: 'decision:mcp',
      baselineRevision: revision,
      commands: 1,
      blocking: 0,
      warning: 0,
      diff: { added: 0, updated: 0, removed: 0 },
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_decision 只写一条 record_proposal（内含 record_decision）：不裁决、不应用', async () => {
    const { svc, itemId, backend, dispatch } = makeDecisionProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const beforeDecisions = projectDecisions(svc.state);

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_decision',
        { draft: decisionDraft(itemId, revision) },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:decision:mcp',
      planId: 'proposal:decision:mcp',
      decisionId: 'decision:mcp',
      baselineRevision: revision,
      commands: 1,
      blocking: 0,
      warning: 0,
      revision: revision + 1,
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands).toHaveLength(1);
    expect(sent.commands[0]).toMatchObject({
      type: 'record_decision',
      decisionId: 'decision:mcp',
    });

    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(svc.state.events.filter((event) => event.type === 'decision.recorded')).toHaveLength(1);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:decision:mcp', status: 'proposed' },
    ]);
    // 提案只是待批：rdhub decide 投影里还没有新决策，只有原有用例决策。
    expect(projectDecisions(svc.state)).toEqual(beforeDecisions);
    expect(projectDecisions(svc.state).map((entry) => entry.decisionId)).toEqual([
      'decision:ctx',
    ]);
    expect(svc.revision).toBe(revision + 1);
  });

  it('propose_decision 业务拒绝以 isError:true 文本 JSON 返回且不写库', async () => {
    const { svc, itemId, backend, dispatch } = makeDecisionProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const cases: Array<{ label: string; draft: Record<string, unknown>; code: string }> = [
      {
        label: '结构非法',
        draft: { decisionId: 'decision:bad' },
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '基线过期',
        draft: decisionDraft(itemId, revision, {
          decisionId: 'decision:stale',
          baseRevision: revision - 1,
        }),
        code: 'VERSION_CONFLICT',
      },
      {
        label: 'TODO 占位',
        draft: decisionDraft(itemId, revision, {
          decisionId: 'decision:todo',
          options: [{ key: 'a', label: 'TODO: 补齐选项', commands: [] }],
          recommendation: 'a',
        }),
        code: 'PLAN_CHECK_BLOCKED',
      },
    ];

    for (const [index, entry] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_decision', { draft: entry.draft }, index + 1),
      );
      expect(payload.isError, entry.label).toBe(true);
      expect(payload.parsed['code'], entry.label).toBe(entry.code);
      expect(typeof payload.parsed['message'], entry.label).toBe('string');
      expect(payload.parsed['details'], entry.label).toBeTruthy();
      expect(svc.revision, entry.label).toBe(revision);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const missingDraft = await session.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'propose_decision', arguments: {} },
    });
    expect(missingDraft).toMatchObject({
      id: 10,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('MCP 回合工具', () => {
  it('round_context 与 buildRound 同源：item / limit 生效且只读', async () => {
    const { svc, itemId, roundId, backend, dispatch } = makeRoundProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(buildRound(svc.state, itemId, { now: FIXED_NOW })),
    ) as Record<string, unknown>;

    const payload = toolPayload(await callToolFrame(session, 'round_context', { item: itemId }, 1));
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(expected);
    expect(payload.parsed['schemaVersion']).toBe('round/v1');
    expect(payload.parsed['open']).toMatchObject({ roundId, itemId });
    expect(payload.parsed['closedCount']).toBe(0);

    const byName = toolPayload(
      await callToolFrame(session, 'round_context', { item: '实现登录', limit: 1 }, 2),
    );
    expect(byName.isError).toBe(false);
    expect(byName.parsed['limit']).toBe(1);
    expect(byName.parsed['itemId']).toBe(itemId);

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('round_context 参数校验：未知事项是工具错误，非法 limit / 缺参数是协议错误', async () => {
    const { svc, backend, dispatch } = makeRoundProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const unknown = toolPayload(
      await callToolFrame(session, 'round_context', { item: '不存在的事项' }, 1),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');

    for (const [index, args] of [
      { item: '' },
      { item: '实现登录', limit: 0 },
      { item: '实现登录', limit: 1.5 },
      { item: '实现登录', unknown: true },
    ].entries()) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: 10 + index,
        method: 'tools/call',
        params: { name: 'round_context', arguments: args },
      });
      expect(response, JSON.stringify(args)).toMatchObject({
        id: 10 + index,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('round_start 无开放回合时要求 intent / reason 并写入 open_round；已有开放回合时只读返回', async () => {
    const { svc, itemId, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    for (const [index, args] of [
      { item: itemId },
      { item: itemId, intent: '修复登录' },
      { item: itemId, reason: '开始一轮' },
      { item: itemId, intent: '   ', reason: '开始一轮' },
    ].entries()) {
      const payload = toolPayload(await callToolFrame(session, 'round_start', args, index + 1));
      expect(payload.isError, JSON.stringify(args)).toBe(true);
      expect(payload.parsed['code'], JSON.stringify(args)).toBe('INVALID_ARGUMENT');
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);

    const started = toolPayload(
      await callToolFrame(
        session,
        'round_start',
        { item: itemId, intent: ' 修复登录 ', reason: ' 开始一轮 ' },
        10,
      ),
    );
    expect(started.isError).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toEqual({
      type: 'open_round',
      itemId,
      intent: '修复登录',
      reason: '开始一轮',
    });
    expect(dispatch.mock.calls[0]?.[1]).toBe(revision);
    // 输出与 CLI 同源：落库后重新调用 core 的 roundStart。
    expect(started.parsed).toEqual(
      JSON.parse(
        JSON.stringify(
          roundStart(svc.state, {
            item: itemId,
            intent: '修复登录',
            reason: '开始一轮',
            now: FIXED_NOW,
          }),
        ),
      ) as Record<string, unknown>,
    );
    expect(started.parsed['alreadyOpen']).toBe(true);
    expect(typeof started.parsed['roundId']).toBe('string');
    expect(svc.state.events.filter((event) => event.type === 'round.opened')).toHaveLength(1);

    const again = toolPayload(
      await callToolFrame(session, 'round_start', { item: '实现登录', intent: '别的意图' }, 11),
    );
    expect(again.isError).toBe(false);
    expect(again.parsed['alreadyOpen']).toBe(true);
    expect(again.parsed['intentMismatch']).toBe(true);
    expect(again.parsed['commands']).toEqual([]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(svc.revision).toBe(revision + 1);
  });

  it('round_start 参数错误是 JSON-RPC error，未知事项是工具错误', async () => {
    const { svc, backend, dispatch } = makeProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    for (const [index, args] of [
      {},
      { item: '' },
      { item: '实现登录', limit: 0 },
      { item: '实现登录', limit: 1.5 },
      { item: '实现登录', unknown: true },
    ].entries()) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id: index + 1,
        method: 'tools/call',
        params: { name: 'round_start', arguments: args },
      });
      expect(response, JSON.stringify(args)).toMatchObject({
        id: index + 1,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const unknown = toolPayload(
      await callToolFrame(
        session,
        'round_start',
        { item: '不存在的事项', intent: '意图', reason: '原因' },
        20,
      ),
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('propose_round_finish dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, itemId, roundId, backend, dispatch } = makeRoundProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_round_finish',
        { item: itemId, submission: makeSubmission(), summary: '收口摘要', dryRun: true },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: `proposal:round-finish:${roundId}`,
      planId: `proposal:round-finish:${roundId}`,
      itemId,
      roundId,
      baselineRevision: revision,
      commands: 2,
      blocking: 0,
      warning: 0,
      diff: { added: 0, updated: 0, removed: 0 },
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_round_finish 只写一条 record_proposal（提交命令 + close_round）：不批准、不应用', async () => {
    const { svc, itemId, roundId, backend, dispatch } = makeRoundProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_round_finish',
        {
          item: itemId,
          submission: makeSubmission({
            proposalId: 'proposal:finish:mcp',
            planId: 'plan:finish:mcp',
          }),
          summary: '收口摘要',
          reason: '收口原因',
        },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:finish:mcp',
      planId: 'plan:finish:mcp',
      itemId,
      roundId,
      baselineRevision: revision,
      commands: 2,
      blocking: 0,
      warning: 0,
      revision: revision + 1,
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual([
      'add_progress_record',
      'close_round',
    ]);
    expect(sent.commands.at(-1)).toMatchObject({
      type: 'close_round',
      itemId,
      summary: '收口摘要',
      reason: '收口原因',
    });

    expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
    expect(svc.state.events.filter((event) => event.type === 'progress_record.added')).toHaveLength(
      0,
    );
    expect(openRoundOf(svc.state, itemId)).not.toBeNull();
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:finish:mcp', status: 'proposed' },
    ]);

    // 批准与应用都不在 MCP 工具里；只有应用内嵌命令后才出现提交事实与 round.closed。
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:finish:mcp',
      decision: 'approve',
      reason: '同意收口',
    });
    expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
    for (const command of sent.commands) svc.dispatch(command);
    const closed = svc.state.events.filter((event) => event.type === 'round.closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]!.payload['roundId']).toBe(roundId);
    expect(openRoundOf(svc.state, itemId)).toBeNull();
  });

  it('propose_round_finish 业务拒绝以 isError:true 文本 JSON 返回且不写库', async () => {
    const { svc, itemId, backend, dispatch } = makeRoundProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const stale = toolPayload(
      await callToolFrame(
        session,
        'propose_round_finish',
        {
          item: itemId,
          submission: makeSubmission({ baseRevision: revision - 1 }),
          summary: '收口',
        },
        1,
      ),
    );
    expect(stale.isError).toBe(true);
    expect(stale.parsed['code']).toBe('VERSION_CONFLICT');

    const invalid = toolPayload(
      await callToolFrame(
        session,
        'propose_round_finish',
        { item: itemId, submission: { reason: '缺结构' }, summary: '收口' },
        2,
      ),
    );
    expect(invalid.isError).toBe(true);
    expect(invalid.parsed['code']).toBe('INVALID_ARGUMENT');

    // dryRun 类型由工具 schema 先拒绝，属于协议错误。
    const badDryRun = await session.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'propose_round_finish',
        arguments: {
          item: itemId,
          submission: makeSubmission(),
          summary: '收口',
          dryRun: 'yes',
        },
      },
    });
    expect(badDryRun).toMatchObject({
      id: 3,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);

    const noOpen = makeProject();
    const noOpenSession = createMcpSession(noOpen.backend);
    const rejected = toolPayload(
      await callToolFrame(
        noOpenSession,
        'propose_round_finish',
        { item: noOpen.itemId, submission: makeSubmission(), summary: '收口' },
        4,
      ),
    );
    expect(rejected.isError).toBe(true);
    expect(rejected.parsed['code']).toBe('INVALID_TRANSITION');
    expect(noOpen.dispatch).not.toHaveBeenCalled();
  });

  it('propose_round_close dryRun 只校验不落库，返回提案摘要', async () => {
    const { svc, itemId, roundId, backend, dispatch } = makeRoundProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_round_close',
        { item: itemId, summary: '收口摘要', reason: '收口原因', dryRun: true },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: true,
      proposalId: `proposal:round:${roundId}`,
      planId: `proposal:round:${roundId}`,
      itemId,
      roundId,
      baselineRevision: revision,
      commands: 1,
      blocking: 0,
      warning: 0,
      diff: { added: 0, updated: 0, removed: 0 },
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });

  it('propose_round_close 只写一条 record_proposal（内含 close_round）：不批准、不应用', async () => {
    const { svc, itemId, roundId, backend, dispatch } = makeRoundProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const payload = toolPayload(
      await callToolFrame(
        session,
        'propose_round_close',
        {
          item: itemId,
          summary: '收口摘要',
          reason: '收口原因',
          proposalId: 'proposal:round:mcp',
          intent: '把收口结论交给人',
        },
        1,
      ),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toMatchObject({
      ok: true,
      dryRun: false,
      proposalId: 'proposal:round:mcp',
      planId: 'proposal:round:mcp',
      itemId,
      roundId,
      baselineRevision: revision,
      commands: 1,
      blocking: 0,
      warning: 0,
      revision: revision + 1,
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.intent).toBe('把收口结论交给人');
    expect(sent.commands).toHaveLength(1);
    expect(sent.commands[0]).toMatchObject({
      type: 'close_round',
      itemId,
      summary: '收口摘要',
      reason: '收口原因',
    });

    expect(svc.state.events.filter((event) => event.type === 'plan.proposed')).toHaveLength(1);
    expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
    expect(openRoundOf(svc.state, itemId)).not.toBeNull();
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: 'proposal:round:mcp', status: 'proposed' },
    ]);

    // 批准与应用都不在 MCP 工具里：人批准后仍没有 round.closed，执行内嵌命令后才出现。
    svc.dispatch({
      type: 'resolve_proposal',
      proposalId: 'proposal:round:mcp',
      decision: 'approve',
      reason: '同意收口',
    });
    expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
    svc.dispatch(sent.commands[0]!);
    const closed = svc.state.events.filter((event) => event.type === 'round.closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]!.payload['roundId']).toBe(roundId);
    expect(openRoundOf(svc.state, itemId)).toBeNull();
  });

  it('propose_round_close 业务拒绝以 isError:true 文本 JSON 返回且不写库', async () => {
    const { svc, itemId, backend, dispatch } = makeRoundProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;

    const stale = toolPayload(
      await callToolFrame(
        session,
        'propose_round_close',
        { item: itemId, summary: '收口', reason: '原因', expectedRevision: revision - 1 },
        1,
      ),
    );
    expect(stale.isError).toBe(true);
    expect(stale.parsed['code']).toBe('VERSION_CONFLICT');

    // dryRun 类型由工具 schema 先拒绝，属于协议错误。
    const badDryRun = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'propose_round_close',
        arguments: { item: itemId, summary: '收口', reason: '原因', dryRun: 'yes' },
      },
    });
    expect(badDryRun).toMatchObject({
      id: 2,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });

    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
    // stale 只在预演里失败，也没有派发。
    expect(dispatch).not.toHaveBeenCalled();

    const noOpen = makeProject();
    const noOpenSession = createMcpSession(noOpen.backend);
    const rejected = toolPayload(
      await callToolFrame(
        noOpenSession,
        'propose_round_close',
        { item: noOpen.itemId, summary: '收口', reason: '原因' },
        3,
      ),
    );
    expect(rejected.isError).toBe(true);
    expect(rejected.parsed['code']).toBe('INVALID_TRANSITION');
    expect(noOpen.dispatch).not.toHaveBeenCalled();
  });
});

describe('MCP 回合工具（真实 HTTP 写入路径）', () => {
  function respondJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  async function readJson(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
    const text = Buffer.concat(chunks).toString('utf8');
    return text.length === 0 ? null : (JSON.parse(text) as unknown);
  }

  it('propose_round_close 经 HubClient / node:http 写入：只有提案，批准并应用后才出现 round.closed', async () => {
    const { svc, itemId, roundId } = makeRoundProject();
    const projectId = svc.state.project.id;

    const server = createServer((req, res) => {
      void (async () => {
        const url = req.url ?? '';
        if (req.method === 'GET' && url === `/v1/projects/${projectId}/state`) {
          respondJson(res, 200, svc.state);
          return;
        }
        if (req.method === 'POST' && url === `/v1/projects/${projectId}/commands`) {
          let body: unknown;
          try {
            body = await readJson(req);
          } catch {
            respondJson(res, 400, {
              error: { code: 'BAD_REQUEST', message: '请求体不是 JSON' },
            });
            return;
          }
          // 与真实 API 同一边界：命令必须通过 schema 校验（含 record_proposal 的内嵌命令）。
          const parsed = commandRequestSchema.safeParse(body);
          if (!parsed.success) {
            respondJson(res, 400, {
              error: { code: 'INVALID_ARGUMENT', message: parsed.error.message },
            });
            return;
          }
          if (
            parsed.data.expectedRevision !== undefined &&
            parsed.data.expectedRevision !== svc.revision
          ) {
            respondJson(res, 409, {
              error: { code: 'VERSION_CONFLICT', message: '修订号冲突' },
            });
            return;
          }
          try {
            const events = svc.dispatch(parsed.data.command);
            respondJson(res, 200, { revision: svc.revision, events });
          } catch (error) {
            respondJson(res, 400, {
              error: {
                code: error instanceof DomainError ? error.code : 'INTERNAL',
                message: error instanceof Error ? error.message : String(error),
              },
            });
          }
          return;
        }
        respondJson(res, 404, { error: { code: 'NOT_FOUND', message: url } });
      })();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const client = new HubClient({ apiUrl: `http://127.0.0.1:${port}` });
    const backend = createHubAgentBackend(client, projectId, () => FIXED_NOW);
    const session = createMcpSession(backend);

    try {
      const proposed = toolPayload(
        await callToolFrame(
          session,
          'propose_round_close',
          {
            item: itemId,
            summary: 'HTTP 收口',
            reason: 'HTTP 收口原因',
            proposalId: 'proposal:round:http',
          },
          1,
        ),
      );
      expect(proposed.isError).toBe(false);
      expect(proposed.parsed).toMatchObject({
        ok: true,
        dryRun: false,
        proposalId: 'proposal:round:http',
        planId: 'proposal:round:http',
        itemId,
        roundId,
        commands: 1,
        blocking: 0,
      });
      expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
      expect(openRoundOf(svc.state, itemId)).not.toBeNull();
      const proposal = findProposal(svc.state, 'proposal:round:http');
      expect(proposal.status).toBe('proposed');

      // 批准与应用：MCP 不提供入口，人通过同一 HTTP 客户端完成。
      await client.command(projectId, {
        type: 'resolve_proposal',
        proposalId: proposal.proposalId,
        decision: 'approve',
        reason: '同意收口',
      });
      expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
      for (const command of proposal.commands) {
        await client.command(projectId, command);
      }
      const closed = svc.state.events.filter((event) => event.type === 'round.closed');
      expect(closed).toHaveLength(1);
      expect(closed[0]!.payload['roundId']).toBe(roundId);
      expect(openRoundOf(svc.state, itemId)).toBeNull();
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('round_start / propose_round_finish 经 HubClient / node:http 写入：提案 → 批准 → 应用 → round.closed', async () => {
    const { svc, itemId } = makeProject();
    const projectId = svc.state.project.id;

    const server = createServer((req, res) => {
      void (async () => {
        const url = req.url ?? '';
        if (req.method === 'GET' && url === `/v1/projects/${projectId}/state`) {
          respondJson(res, 200, svc.state);
          return;
        }
        if (req.method === 'POST' && url === `/v1/projects/${projectId}/commands`) {
          let body: unknown;
          try {
            body = await readJson(req);
          } catch {
            respondJson(res, 400, {
              error: { code: 'BAD_REQUEST', message: '请求体不是 JSON' },
            });
            return;
          }
          const parsed = commandRequestSchema.safeParse(body);
          if (!parsed.success) {
            respondJson(res, 400, {
              error: { code: 'INVALID_ARGUMENT', message: parsed.error.message },
            });
            return;
          }
          if (
            parsed.data.expectedRevision !== undefined &&
            parsed.data.expectedRevision !== svc.revision
          ) {
            respondJson(res, 409, {
              error: { code: 'VERSION_CONFLICT', message: '修订号冲突' },
            });
            return;
          }
          try {
            const events = svc.dispatch(parsed.data.command);
            respondJson(res, 200, { revision: svc.revision, events });
          } catch (error) {
            respondJson(res, 400, {
              error: {
                code: error instanceof DomainError ? error.code : 'INTERNAL',
                message: error instanceof Error ? error.message : String(error),
              },
            });
          }
          return;
        }
        respondJson(res, 404, { error: { code: 'NOT_FOUND', message: url } });
      })();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const client = new HubClient({ apiUrl: `http://127.0.0.1:${port}` });
    const backend = createHubAgentBackend(client, projectId, () => FIXED_NOW);
    const session = createMcpSession(backend);

    try {
      const started = toolPayload(
        await callToolFrame(
          session,
          'round_start',
          { item: itemId, intent: '修复登录', reason: '开始一轮' },
          1,
        ),
      );
      expect(started.isError).toBe(false);
      expect(started.parsed['alreadyOpen']).toBe(true);
      const roundId = started.parsed['roundId'];
      expect(typeof roundId).toBe('string');
      expect(svc.state.events.filter((event) => event.type === 'round.opened')).toHaveLength(1);
      expect(openRoundOf(svc.state, itemId)?.roundId).toBe(roundId);

      const proposed = toolPayload(
        await callToolFrame(
          session,
          'propose_round_finish',
          { item: itemId, submission: makeSubmission(), summary: 'HTTP 收口' },
          2,
        ),
      );
      expect(proposed.isError).toBe(false);
      expect(proposed.parsed).toMatchObject({
        ok: true,
        dryRun: false,
        itemId,
        roundId,
        commands: 2,
        blocking: 0,
      });
      expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
      expect(svc.state.events.filter((event) => event.type === 'progress_record.added')).toHaveLength(
        0,
      );
      expect(openRoundOf(svc.state, itemId)).not.toBeNull();

      const proposal = findProposal(svc.state, proposed.parsed['proposalId'] as string);
      expect(proposal.status).toBe('proposed');

      // 批准与应用：MCP 不提供入口，人通过同一 HTTP 客户端完成。
      await client.command(projectId, {
        type: 'resolve_proposal',
        proposalId: proposal.proposalId,
        decision: 'approve',
        reason: '同意收口',
      });
      expect(svc.state.events.filter((event) => event.type === 'round.closed')).toHaveLength(0);
      for (const command of proposal.commands) {
        await client.command(projectId, command);
      }
      const closed = svc.state.events.filter((event) => event.type === 'round.closed');
      expect(closed).toHaveLength(1);
      expect(closed[0]!.payload['roundId']).toBe(roundId);
      expect(openRoundOf(svc.state, itemId)).toBeNull();
      const progressIndex = svc.state.events.findIndex(
        (event) => event.type === 'progress_record.added',
      );
      const closedIndex = svc.state.events.findIndex((event) => event.type === 'round.closed');
      expect(progressIndex).toBeGreaterThan(-1);
      expect(closedIndex).toBeGreaterThan(progressIndex);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

describe('HubClient 到 AgentToolBackend 适配', () => {
  it('getState / listExperienceScenarios / dispatch / now 绑定项目 id 并保留 eventId', async () => {
    const state = { project: { id: 'p1' } };
    const getState = vi.fn(async () => state);
    const listExperienceScenarios = vi.fn(async () => [
      { id: 'sc-1', versionId: 'v1', title: '登录' },
    ]);
    const command = vi.fn(async () => ({
      revision: 7,
      events: [{ eventId: 'event-1' }, { eventId: 'event-2' }],
    }));
    const client = { getState, listExperienceScenarios, command } as unknown as HubClient;
    const backend = createHubAgentBackend(client, 'p1', () => FIXED_NOW);

    expect(await backend.getState()).toBe(state);
    expect(getState).toHaveBeenCalledWith('p1');
    const result = await backend.dispatch(
      { type: 'set_progress', nodeId: 'item-1', value: 0.5, reason: '适配测试' },
      6,
    );
    expect(result).toEqual({
      revision: 7,
      events: [{ eventId: 'event-1' }, { eventId: 'event-2' }],
    });
    expect(command).toHaveBeenCalledWith(
      'p1',
      { type: 'set_progress', nodeId: 'item-1', value: 0.5, reason: '适配测试' },
      6,
    );
    expect(await backend.listExperienceScenarios?.()).toEqual([
      { id: 'sc-1', versionId: 'v1', title: '登录' },
    ]);
    expect(listExperienceScenarios).toHaveBeenCalledWith('p1');
    expect(backend.now()).toBe(FIXED_NOW);
  });

  it('命令响应缺少 eventId 时 fail fast', async () => {
    const client = {
      getState: vi.fn(),
      command: vi.fn(async () => ({ revision: 2, events: [{}] })),
    } as unknown as HubClient;
    const backend = createHubAgentBackend(client, 'p1');
    await expect(
      backend.dispatch({ type: 'set_progress', nodeId: 'item-1', value: 0.5, reason: '坏响应' }),
    ).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });
});

describe('next_case（只读判断案件）', () => {
  /** 空项目：没有任何事项 / 提案 / 问询，用来锁定显式空态。 */
  function makeEmptyProject() {
    const svc = ProjectService.create(
      { name: '空项目', status: 'in_progress' },
      {
        context: {
          ids: createSequentialIds(),
          clock: createSteppingClock('2026-11-24T09:00:00.000Z'),
          actor: { id: 'tester', type: 'user' },
        },
      },
    );
    const dispatch = vi.fn(
      async (): Promise<AgentToolDispatchResult> => {
        throw new Error('只读工具不应写入');
      },
    );
    const backend: AgentToolBackend = {
      getState: async () => svc.state,
      dispatch,
      now: () => FIXED_NOW,
    };
    return { svc, backend, dispatch };
  }

  /** 记录一条待批提案；返回提案 id。 */
  function recordPendingProposal(svc: ProjectService): string {
    const proposalId = 'proposal:mcp-case';
    svc.dispatch({
      type: 'record_proposal',
      proposalId,
      planId: proposalId,
      baselineRevision: svc.state.project.revision,
      reason: '等待人判断',
      commands: [
        { type: 'record_conclusion', kind: 'note', text: '案件材料', scope: 'project' },
      ],
      check: { blocking: 0, warning: 0, findings: [] },
      diff: { added: 0, updated: 0, removed: 0 },
    } as Parameters<ProjectService['dispatch']>[0]);
    return proposalId;
  }

  it('无待判断事实时显式空态：status=empty、target=null，只读且不调用 dispatch', async () => {
    const { svc, backend, dispatch } = makeEmptyProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const payload = toolPayload(await callToolFrame(session, 'next_case', {}, 1));
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(
      JSON.parse(
        JSON.stringify(
          nextCase(svc.state, { generatedAt: svc.state.project.updatedAt }),
        ),
      ) as Record<string, unknown>,
    );
    expect(payload.parsed['schemaVersion']).toBe('case/v1');
    expect(payload.parsed['status']).toBe('empty');
    expect(payload.parsed['target']).toBeNull();
    expect(String(payload.parsed['note'])).toContain('没有待判断事实');
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('不带 target 取下一案，带 target 与 core buildCase 同源，version 只影响下一条选择', async () => {
    const { svc, backend, dispatch } = makeProject();
    const proposalId = recordPendingProposal(svc);
    const session = createMcpSession(backend);
    const generatedAt = svc.state.project.updatedAt;
    const revision = svc.revision;

    const nextPayload = toolPayload(await callToolFrame(session, 'next_case', {}, 1));
    expect(nextPayload.isError).toBe(false);
    expect(nextPayload.parsed).toEqual(
      JSON.parse(
        JSON.stringify(nextCase(svc.state, { generatedAt })),
      ) as Record<string, unknown>,
    );
    expect(nextPayload.parsed['target']).toEqual({ kind: 'proposal', id: proposalId });

    const targetPayload = toolPayload(
      await callToolFrame(session, 'next_case', { target: proposalId }, 2),
    );
    expect(targetPayload.isError).toBe(false);
    expect(targetPayload.parsed).toEqual(
      JSON.parse(
        JSON.stringify(buildCase(svc.state, proposalId, { generatedAt })),
      ) as Record<string, unknown>,
    );
    expect(targetPayload.parsed['target']).toEqual({ kind: 'proposal', id: proposalId });

    const versionPayload = toolPayload(
      await callToolFrame(session, 'next_case', { version: svc.rootId }, 3),
    );
    expect(versionPayload.isError).toBe(false);
    expect(versionPayload.parsed).toEqual(
      JSON.parse(
        JSON.stringify(nextCase(svc.state, { generatedAt, version: svc.rootId })),
      ) as Record<string, unknown>,
    );

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
  });

  it('未知版本 / 目标返回工具错误，不伪造案件', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    const unknownVersion = toolPayload(
      await callToolFrame(session, 'next_case', { version: '不存在' }, 1),
    );
    expect(unknownVersion.isError).toBe(true);
    expect(unknownVersion.parsed['code']).toBe('NODE_NOT_FOUND');

    const unknownTarget = toolPayload(
      await callToolFrame(session, 'next_case', { target: '不存在' }, 2),
    );
    expect(unknownTarget.isError).toBe(true);
    expect(unknownTarget.parsed['code']).toBe('NODE_NOT_FOUND');
  });

  it('不接受叙事注入：narrative 等未知参数是协议错误', async () => {
    const { backend } = makeProject();
    const session = createMcpSession(backend);

    const frame = await session.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'next_case',
        arguments: { narrative: { schemaVersion: 'case-narrative/v1', claims: [] } },
      },
    });
    expect(frame).toMatchObject({
      id: 1,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
  });
});

describe('case_narrative（只读叙事校验）', () => {
  /** 记录一条待答问询；返回问询 id。 */
  function recordInquiry(svc: ReturnType<typeof makeProject>['svc']): string {
    const event = svc.dispatch({
      type: 'record_inquiry',
      scope: 'project',
      question: '叙事校验用哪个方案？',
      options: [{ label: '方案 A' }, { label: '方案 B' }],
      blocking: false,
    })[0]!;
    return String(event.payload['inquiryId']);
  }

  it('Demo：next_case → 坏引用整份拒绝 → 修正后通过；案件侧 revision 不变', async () => {
    const { svc, backend, dispatch } = makeProject();
    const inquiryId = recordInquiry(svc);
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const casePayload = toolPayload(
      await callToolFrame(session, 'next_case', { target: inquiryId }, 1),
    );
    expect(casePayload.isError).toBe(false);
    const factIds = caseFactIds(casePayload.parsed as unknown as Case);
    expect(factIds.length).toBeGreaterThan(0);

    const rejected = toolPayload(
      await callToolFrame(
        session,
        'case_narrative',
        {
          target: inquiryId,
          narrative: {
            schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
            claims: [{ text: '引用不存在', cites: ['command:9:missing', 'agenda:nope'] }],
          },
        },
        2,
      ),
    );
    expect(rejected.isError).toBe(true);
    expect(rejected.parsed['code']).toBe('INVALID_ARGUMENT');
    const details = rejected.parsed['details'] as Record<string, unknown>;
    expect(details['reason']).toBe('unknown_cite');
    expect(details['path']).toBe('$.claims[0].cites[0]');
    expect(details['rejected']).toEqual([
      { path: '$.claims[0].cites[0]', cite: 'command:9:missing' },
      { path: '$.claims[0].cites[1]', cite: 'agenda:nope' },
    ]);

    const passed = toolPayload(
      await callToolFrame(
        session,
        'case_narrative',
        {
          target: inquiryId,
          narrative: {
            schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
            claims: [{ text: '引用本案事实', cites: [factIds[0]!] }],
          },
        },
        3,
      ),
    );
    expect(passed.isError).toBe(false);
    expect(passed.parsed['schemaVersion']).toBe(CASE_NARRATIVE_SCHEMA_VERSION);
    expect(passed.parsed['notice']).toBe('论证是材料，不是裁决');
    expect(passed.parsed['claims']).toEqual([
      { index: 0, text: '引用本案事实', cites: [factIds[0]!] },
    ]);
    expect(passed.parsed['warning']).toBeNull();
    expect(passed.parsed['rejectedCites']).toEqual([]);
    expect(passed.parsed['revision']).toBe(revision);
    expect(passed.parsed['case']).toMatchObject({
      target: { kind: 'inquiry', id: inquiryId },
      status: 'ready',
    });

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('未知 target 返回 NODE_NOT_FOUND；缺少 narrative 是协议错误', async () => {
    const { backend, dispatch } = makeProject();
    const session = createMcpSession(backend);

    const unknownTarget = toolPayload(
      await callToolFrame(
        session,
        'case_narrative',
        {
          target: '不存在',
          narrative: {
            schemaVersion: CASE_NARRATIVE_SCHEMA_VERSION,
            claims: [{ text: '引用', cites: ['proposal:missing'] }],
          },
        },
        1,
      ),
    );
    expect(unknownTarget.isError).toBe(true);
    expect(unknownTarget.parsed['code']).toBe('NODE_NOT_FOUND');

    const missingNarrative = await session.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'case_narrative', arguments: {} },
    });
    expect(missingNarrative).toMatchObject({
      id: 2,
      error: { code: JSON_RPC_ERROR_CODES.invalidParams },
    });
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('MCP 来源工具', () => {
  function recordSource(svc: ProjectService, title: string) {
    const events = svc.dispatch({
      type: 'record_source',
      title,
      text: [
        `第一段：${'甲'.repeat(1200)}`,
        `第二段：${'乙'.repeat(1200)}`,
        `第三段：${'丙'.repeat(1200)}`,
      ].join('\n\n'),
    });
    const sourceId = String(
      events.find((event) => event.type === 'source.recorded')!.payload['sourceId'],
    );
    return {
      sourceId,
      refs: [1, 2, 3].map((index) => `source:${sourceId}:c${index}`),
    };
  }

  it('source_context 与 buildSourceContext 同源：只读，limit 截断保留全量计数，错误码同源', async () => {
    const { svc, backend, dispatch } = makeProject();
    const versionId = svc.rootId;
    recordSource(svc, '登录 PRD');
    recordSource(svc, '登录 PRD 2');
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildSourceContext(svc.state, versionId, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const payload = toolPayload(
      await callToolFrame(session, 'source_context', { version: versionId }, 1),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(expected);
    expect(payload.parsed['schemaVersion']).toBe(SOURCE_CONTEXT_SCHEMA_VERSION);
    expect(payload.parsed['baseRevision']).toBe(revision);
    expect(payload.parsed['sources']).toHaveLength(2);
    expect(payload.parsed['facts']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'source' }),
        expect.objectContaining({ kind: 'clause' }),
      ]),
    );
    expect((payload.parsed['draft'] as { schemaVersion: string }).schemaVersion).toBe(
      SOURCE_DRAFT_SCHEMA_VERSION,
    );

    const limited = toolPayload(
      await callToolFrame(session, 'source_context', { version: versionId, limit: 1 }, 2),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed['sources']).toHaveLength(1);
    expect(limited.parsed['counts']).toMatchObject({ sources: { total: 2, kept: 1 } });
    expect(limited.parsed['truncation']).toMatchObject({
      sources: { total: 2, kept: 1, limit: 1, truncated: true },
    });
    expect(limited.parsed['draft']).toEqual(payload.parsed['draft']);

    for (const [id, args] of [
      [3, {}],
      [4, { version: versionId, limit: 0 }],
      [5, { version: versionId, approve: true }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'source_context', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const missing = toolPayload(
      await callToolFrame(session, 'source_context', { version: '不存在' }, 6),
    );
    expect(missing.isError).toBe(true);
    expect(missing.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof missing.parsed['message']).toBe('string');
    expect(typeof missing.parsed['details']).toBe('object');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('Demo：MCP source_context → propose_source 只落一条待批提案，plan 侧可见且未应用', async () => {
    const { svc, backend, dispatch } = makeProject();
    const versionId = svc.rootId;
    const { sourceId, refs } = recordSource(svc, '登录 PRD');
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const context = toolPayload(
      await callToolFrame(session, 'source_context', { version: versionId }, 1),
    );
    expect(context.isError).toBe(false);
    expect(
      (context.parsed['sources'] as Array<{ chunks: Array<{ ref: string }> }>)[0]!.chunks.map(
        (chunk) => chunk.ref,
      ),
    ).toEqual(refs);
    expect((context.parsed['facts'] as Array<{ ref: string }>).map((fact) => fact.ref)).toEqual(
      expect.arrayContaining([`source:${sourceId}`, 'clause:delivery']),
    );

    const draft = {
      schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
      version: versionId,
      baseRevision: context.parsed['baseRevision'],
      reason: '从来源提取问题与边界',
      operations: [
        {
          type: 'record_requirement',
          kind: 'problem',
          text: '玩家不知道怎么开始登录',
          sourceRefs: [refs[0]!],
        },
        {
          type: 'record_requirement',
          kind: 'boundary',
          text: '本版不做第三方登录',
          sourceRefs: [refs[2]!],
          refs: ['clause:delivery'],
        },
      ],
    };

    const dry = toolPayload(
      await callToolFrame(session, 'propose_source', { draft, dryRun: true }, 2),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: true,
      baselineRevision: revision,
      versionId,
      operations: 2,
      blocking: 0,
      warning: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(
      await callToolFrame(session, 'propose_source', { draft }, 3),
    );
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: false,
      baselineRevision: revision,
      versionId,
      operations: 2,
      blocking: 0,
      warning: 0,
      revision: revision + 1,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual([
      'record_requirement',
      'record_requirement',
    ]);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只成案：内嵌命令未执行，只追加 plan.proposed；plan 侧可见待批提案。
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events.length).toBe(eventCount + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
    expect(svc.state.events.filter((event) => event.type === 'requirement.recorded')).toHaveLength(
      0,
    );
    expect(svc.state.events.filter((event) => event.type === 'plan.approved')).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: written.parsed['proposalId'], planId: written.parsed['planId'], status: 'proposed' },
    ]);
  });

  it('propose_source：基线过期 / 未知引用 / 非白名单 / blocking 返回 code+message+details，且不写库', async () => {
    const { svc, backend, dispatch } = makeProject();
    const versionId = svc.rootId;
    const { refs } = recordSource(svc, '登录 PRD');
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const baseDraft = (operations: unknown[], overrides: Record<string, unknown> = {}) => ({
      schemaVersion: SOURCE_DRAFT_SCHEMA_VERSION,
      version: versionId,
      baseRevision: revision,
      reason: '校验来源草案',
      operations,
      ...overrides,
    });
    const problemOp = (overrides: Record<string, unknown> = {}) => ({
      type: 'record_requirement',
      kind: 'problem',
      text: '问题',
      sourceRefs: [refs[0]!],
      ...overrides,
    });

    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['stale', baseDraft([problemOp()], { baseRevision: revision - 1 }), 'VERSION_CONFLICT'],
      [
        'unknown-chunk',
        baseDraft([problemOp({ sourceRefs: ['source:missing:c1'] })]),
        'INVALID_ARGUMENT',
      ],
      ['unknown-fact', baseDraft([problemOp({ refs: ['goal:missing'] })]), 'INVALID_ARGUMENT'],
      [
        'non-whitelist',
        baseDraft([{ type: 'record_goal', kind: 'problem', text: '非白名单', sourceRefs: [refs[0]!] }]),
        'INVALID_ARGUMENT',
      ],
      ['unknown-field', baseDraft([problemOp({ extra: true })]), 'INVALID_ARGUMENT'],
      [
        'blocking',
        baseDraft([problemOp({ supersedes: ['requirement:missing'] })]),
        'PLAN_CHECK_BLOCKED',
      ],
    ];
    for (const [index, [label, draft, code]] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_source', { draft }, 10 + index),
      );
      expect(payload.isError, label).toBe(true);
      expect(payload.parsed['code'], label).toBe(code);
      expect(typeof payload.parsed['message'], label).toBe('string');
      expect(typeof payload.parsed['details'], label).toBe('object');
    }
    const blocked = toolPayload(
      await callToolFrame(
        session,
        'propose_source',
        { draft: baseDraft([problemOp({ supersedes: ['requirement:missing'] })]) },
        30,
      ),
    );
    expect(
      (blocked.parsed['details'] as { findings: Array<{ code: string }> }).findings.map(
        (finding) => finding.code,
      ),
    ).toContain('simulation_failed');

    for (const [id, args] of [
      [31, {}],
      [32, { draft: baseDraft([problemOp()]), dryRun: 'yes' }],
      [33, { draft: baseDraft([problemOp()]), apply: true }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'propose_source', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });
});

describe('MCP 计划体检 / 修订工具', () => {
  /** 演示版本：来源未映射 + 承诺子句没有目标，两条信号都带稳定 ref。 */
  function makePlanReviewProject() {
    const project = makeProject();
    const { svc } = project;
    const versionId = svc.rootId;
    svc.dispatch({ type: 'update_node', nodeId: versionId, patch: { goal: '交付登录闭环' } });
    svc.dispatch({
      type: 'record_source',
      title: '登录 PRD',
      text: '第一段：登录必须可用。\n\n第二段：登录失败要可恢复。',
    });
    svc.dispatch({
      type: 'record_alignment',
      versionId,
      promise: svc.state.versions[versionId]!.description,
      clauses: [{ key: 'c1', text: '登录必须可用', goalIds: [] }],
      reason: '记录映射',
    });
    return { ...project, versionId };
  }

  type ReviewAction = PlanReviewAction;

  function sampleReplanDraft(
    review: { revision: number; stages: Array<{ actions: ReviewAction[] }> },
    versionId: string,
  ) {
    const actions = review.stages.flatMap((stage) => stage.actions);
    const source = actions.find((action) => action.stage === 'source')!;
    const promise = actions.find((action) => action.stage === 'promise')!;
    return {
      schemaVersion: REPLAN_DRAFT_SCHEMA_VERSION,
      baseRevision: review.revision,
      reason: '补登录目标与事项，回应来源未映射与承诺无目标',
      addresses: [replanSignalRef(source), replanSignalRef(promise)],
      draft: {
        schemaVersion: 'version-draft/v1',
        draftId: 'replan-demo',
        version: versionId,
        baseRevision: review.revision,
        delivery: null,
        expectation: null,
        goals: [
          {
            key: 'g-login',
            name: '登录目标',
            content: '完成登录闭环',
            kind: 'implementation',
            items: ['i-login'],
            serves: ['c1'],
          },
        ],
        systems: [],
        items: [
          {
            key: 'i-login',
            name: '登录事项',
            goal: 'g-login',
            type: null,
            parent: null,
            system: null,
            criteria: [{ description: '登录可用', required: true }],
            dependsOn: [],
          },
        ],
      },
    };
  }

  it('plan_review 与 buildPlanReview 同源：只读，limit 截断保留全量计数，错误码同源', async () => {
    const { svc, backend, dispatch, versionId } = makePlanReviewProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildPlanReview(svc.state, versionId, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const payload = toolPayload(
      await callToolFrame(session, 'plan_review', { version: versionId }, 1),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(expected);
    expect(payload.parsed['schemaVersion']).toBe(PLAN_REVIEW_SCHEMA_VERSION);
    expect(payload.parsed['revision']).toBe(revision);
    expect(
      (payload.parsed['stages'] as Array<{ stage: string }>).map((stage) => stage.stage),
    ).toEqual(['source', 'promise', 'outcome', 'experience', 'delivery']);
    expect(
      (payload.parsed['stages'] as Array<{ actions: unknown[] }>).flatMap(
        (stage) => stage.actions,
      ).length,
    ).toBeGreaterThan(0);
    expect(payload.parsed['boundary']).toContain('不是门禁');

    const limited = toolPayload(
      await callToolFrame(session, 'plan_review', { version: versionId, limit: 1 }, 2),
    );
    expect(limited.isError).toBe(false);
    const fullStages = payload.parsed['stages'] as Array<{ total: number }>;
    const limitedStages = limited.parsed['stages'] as Array<{
      total: number;
      kept: number;
      truncated: boolean;
    }>;
    for (const [index, stage] of limitedStages.entries()) {
      expect(stage.total).toBe(fullStages[index]!.total);
      expect(stage.kept).toBe(Math.min(1, fullStages[index]!.total));
      expect(stage.truncated).toBe(fullStages[index]!.total > 1);
    }
    expect(limited.parsed['counts']).toEqual(payload.parsed['counts']);

    for (const [id, args] of [
      [3, {}],
      [4, { version: versionId, limit: 0 }],
      [5, { version: versionId, approve: true }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'plan_review', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    const missing = toolPayload(
      await callToolFrame(session, 'plan_review', { version: '不存在' }, 6),
    );
    expect(missing.isError).toBe(true);
    expect(missing.parsed['code']).toBe('NODE_NOT_FOUND');
    expect(typeof missing.parsed['message']).toBe('string');
    expect(typeof missing.parsed['details']).toBe('object');

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('Demo：MCP plan_review → propose_replan 只落一条待批提案，plan 侧可见且未应用', async () => {
    const { svc, backend, dispatch, versionId } = makePlanReviewProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const context = toolPayload(
      await callToolFrame(session, 'plan_review', { version: versionId }, 1),
    );
    expect(context.isError).toBe(false);
    const draft = sampleReplanDraft(
      {
        revision: context.parsed['revision'] as number,
        stages: context.parsed['stages'] as Array<{ actions: ReviewAction[] }>,
      },
      versionId,
    );

    const dry = toolPayload(
      await callToolFrame(session, 'propose_replan', { draft, dryRun: true }, 2),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: true,
      baselineRevision: revision,
      versionId,
      addresses: draft.addresses,
      blocking: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(
      await callToolFrame(session, 'propose_replan', { draft }, 3),
    );
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: false,
      baselineRevision: revision,
      versionId,
      addresses: draft.addresses,
      blocking: 0,
      revision: revision + 1,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.length).toBe(written.parsed['commands']);
    expect(sent.commands.every((command) => command.type !== 'resolve_proposal')).toBe(true);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只成案：内嵌命令未执行，只追加 plan.proposed；plan 侧可见待批提案。
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events.length).toBe(eventCount + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
    expect(svc.state.events.filter((event) => event.type === 'plan.approved')).toHaveLength(0);
    expect(Object.values(svc.state.items).some((item) => item.name === '登录事项')).toBe(false);
    expect(projectProposals(svc.state)).toMatchObject([
      { proposalId: written.parsed['proposalId'], planId: written.parsed['planId'], status: 'proposed' },
    ]);
  });

  it('propose_replan：基线过期 / 未知 address / 非白名单 / blocking 返回 code+message+details，且不写库', async () => {
    const { svc, backend, dispatch, versionId } = makePlanReviewProject();
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const context = toolPayload(
      await callToolFrame(session, 'plan_review', { version: versionId }, 1),
    );
    const sample = sampleReplanDraft(
      {
        revision: context.parsed['revision'] as number,
        stages: context.parsed['stages'] as Array<{ actions: ReviewAction[] }>,
      },
      versionId,
    );
    const item = sample.draft.items[0]!;

    const cases: Array<[string, Record<string, unknown>, string]> = [
      [
        'stale',
        { ...sample, baseRevision: revision - 1 },
        'VERSION_CONFLICT',
      ],
      [
        'unknown-address',
        { ...sample, addresses: ['signal:source:unmapped_chunk:missing'] },
        'INVALID_ARGUMENT',
      ],
      [
        'duplicate-address',
        { ...sample, addresses: [sample.addresses[0], sample.addresses[0]] },
        'DUPLICATE',
      ],
      [
        'unknown-field',
        { ...sample, draft: { ...sample.draft, extra: true } },
        'INVALID_ARGUMENT',
      ],
      [
        'blocking',
        { ...sample, draft: { ...sample.draft, items: [{ ...item, parent: 'i-login' }] } },
        'PLAN_CHECK_BLOCKED',
      ],
    ];
    for (const [index, [label, draft, code]] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_replan', { draft }, 10 + index),
      );
      expect(payload.isError, label).toBe(true);
      expect(payload.parsed['code'], label).toBe(code);
      expect(typeof payload.parsed['message'], label).toBe('string');
      expect(typeof payload.parsed['details'], label).toBe('object');
    }
    const blocked = toolPayload(
      await callToolFrame(
        session,
        'propose_replan',
        {
          draft: { ...sample, draft: { ...sample.draft, items: [{ ...item, parent: 'i-login' }] } },
        },
        30,
      ),
    );
    expect(
      (blocked.parsed['details'] as { findings: Array<{ code: string }> }).findings.map(
        (finding) => finding.code,
      ),
    ).toContain('parent_cycle');

    for (const [id, args] of [
      [31, {}],
      [32, { draft: sample, dryRun: 'yes' }],
      [33, { draft: sample, apply: true }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'propose_replan', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });
});

describe('MCP 起始工具', () => {
  function recordSource(svc: ProjectService, title: string) {
    return svc.dispatch({
      type: 'record_source',
      title,
      text: [
        `第一段：${'甲'.repeat(1200)}`,
        `第二段：${'乙'.repeat(1200)}`,
        `第三段：${'丙'.repeat(1200)}`,
      ].join('\n\n'),
    });
  }

  it('inception_context 与 buildInceptionContext 同源：只读，source / limit 同口径，错误码同源', async () => {
    const { svc, backend, dispatch } = makeProject();
    const versionId = svc.rootId;
    recordSource(svc, '登录 PRD');
    recordSource(svc, '支付 PRD');
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const expected = JSON.parse(
      JSON.stringify(
        buildInceptionContext(svc.state, versionId, {
          generatedAt: svc.state.project.updatedAt,
        }),
      ),
    ) as Record<string, unknown>;

    const payload = toolPayload(
      await callToolFrame(session, 'inception_context', { version: versionId }, 1),
    );
    expect(payload.isError).toBe(false);
    expect(payload.parsed).toEqual(expected);
    expect(payload.parsed['schemaVersion']).toBe(INCEPTION_CONTEXT_SCHEMA_VERSION);
    expect(payload.parsed['baseRevision']).toBe(revision);
    expect(payload.parsed['sources']).toHaveLength(2);
    expect((payload.parsed['skeleton'] as { schemaVersion: string }).schemaVersion).toBe(
      INCEPTION_DRAFT_SCHEMA_VERSION,
    );

    const limited = toolPayload(
      await callToolFrame(session, 'inception_context', { version: versionId, limit: 1 }, 2),
    );
    expect(limited.isError).toBe(false);
    expect(limited.parsed['sources']).toHaveLength(1);
    expect(limited.parsed['counts']).toMatchObject({ sources: { total: 2, kept: 1 } });
    expect(limited.parsed['truncation']).toMatchObject({
      sources: { total: 2, kept: 1, limit: 1, truncated: true },
    });
    expect(limited.parsed['draftContract']).toEqual(payload.parsed['draftContract']);

    const firstSource = (limited.parsed['sources'] as Array<{ sourceId: string }>)[0]!;
    const filtered = toolPayload(
      await callToolFrame(
        session,
        'inception_context',
        { version: versionId, source: firstSource.sourceId },
        3,
      ),
    );
    expect(filtered.isError).toBe(false);
    expect(
      (filtered.parsed['sources'] as Array<{ sourceId: string }>).map((entry) => entry.sourceId),
    ).toEqual([firstSource.sourceId]);

    for (const [id, args] of [
      [4, {}],
      [5, { version: versionId, limit: 0 }],
      [6, { version: versionId, approve: true }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'inception_context', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }

    for (const [id, args, code] of [
      [7, { version: '不存在' }, 'NODE_NOT_FOUND'],
      [8, { version: versionId, source: '不存在的来源' }, 'NODE_NOT_FOUND'],
    ] as const) {
      const failed = toolPayload(await callToolFrame(session, 'inception_context', args, id));
      expect(failed.isError).toBe(true);
      expect(failed.parsed['code']).toBe(code);
      expect(typeof failed.parsed['message']).toBe('string');
      expect(typeof failed.parsed['details']).toBe('object');
    }

    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(svc.state.events.length).toBe(eventCount);
  });

  it('Demo：MCP inception_context → propose_inception 只落一条待批提案，plan 侧可见且未应用', async () => {
    const { svc, backend, dispatch } = makeProject();
    const versionId = svc.rootId;
    const events = recordSource(svc, '登录 PRD');
    const sourceId = String(
      events.find((event) => event.type === 'source.recorded')!.payload['sourceId'],
    );
    const chunkRef = `source:${sourceId}:c1`;
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const context = toolPayload(
      await callToolFrame(session, 'inception_context', { version: versionId }, 1),
    );
    expect(context.isError).toBe(false);
    const skeleton = context.parsed['skeleton'] as Record<string, unknown>;
    expect(skeleton['version']).toBe(versionId);
    expect(skeleton['baseRevision']).toBe(revision);
    const draft = {
      ...skeleton,
      reason: '从来源定义这一版',
      delivery: '用户可以登录',
      requirements: [
        { kind: 'problem', text: '登录失败没有提示', sourceRefs: [chunkRef] },
      ],
    };

    const dry = toolPayload(
      await callToolFrame(session, 'propose_inception', { draft, dryRun: true }, 2),
    );
    expect(dry.isError).toBe(false);
    expect(dry.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: true,
      baselineRevision: revision,
      versionId,
      commandCount: 2,
      blocking: 0,
      warning: 0,
      revision: null,
      eventIds: [],
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(projectProposals(svc.state)).toEqual([]);

    const written = toolPayload(
      await callToolFrame(session, 'propose_inception', { draft }, 3),
    );
    expect(written.isError).toBe(false);
    expect(written.parsed).toMatchObject({
      proposalOnly: true,
      dryRun: false,
      baselineRevision: revision,
      versionId,
      commandCount: 2,
      blocking: 0,
      warning: 0,
      revision: revision + 1,
    });
    expect(written.parsed['eventIds']).toHaveLength(1);

    expect(dispatch).toHaveBeenCalledTimes(1);
    const sent = dispatch.mock.calls[0]![0] as Command;
    expect(sent.type).toBe('record_proposal');
    if (sent.type !== 'record_proposal') throw new Error('期望 record_proposal');
    expect(sent.commands.map((command) => command.type)).toEqual([
      'update_node',
      'record_requirement',
    ]);
    expect(dispatch.mock.calls[0]![1]).toBe(revision);

    // 只成案：内嵌命令未执行，只追加 plan.proposed；plan 侧可见待批提案。
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events.length).toBe(eventCount + 1);
    expect(svc.state.events.at(-1)!.type).toBe('plan.proposed');
    expect(svc.state.events.filter((event) => event.type === 'requirement.recorded')).toHaveLength(
      0,
    );
    expect(svc.state.events.filter((event) => event.type === 'plan.approved')).toHaveLength(0);
    expect(projectProposals(svc.state)).toMatchObject([
      {
        proposalId: written.parsed['proposalId'],
        planId: written.parsed['planId'],
        status: 'proposed',
      },
    ]);
  });

  it('propose_inception：基线过期 / 未知引用 / blocking 返回 code+message+details，且不写库', async () => {
    const { svc, backend, dispatch } = makeProject();
    const versionId = svc.rootId;
    const events = recordSource(svc, '登录 PRD');
    const sourceId = String(
      events.find((event) => event.type === 'source.recorded')!.payload['sourceId'],
    );
    const chunkRef = `source:${sourceId}:c1`;
    const session = createMcpSession(backend);
    const revision = svc.revision;
    const baseDraft = (overrides: Record<string, unknown> = {}) => ({
      schemaVersion: INCEPTION_DRAFT_SCHEMA_VERSION,
      version: versionId,
      baseRevision: revision,
      reason: '校验起始草案',
      requirements: [{ kind: 'problem', text: '问题', sourceRefs: [chunkRef] }],
      inquiries: [],
      ...overrides,
    });

    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['stale', baseDraft({ baseRevision: revision - 1 }), 'VERSION_CONFLICT'],
      ['unknown-version', baseDraft({ version: '不存在' }), 'NODE_NOT_FOUND'],
      [
        'unknown-chunk',
        baseDraft({
          requirements: [
            { kind: 'problem', text: '未知来源', sourceRefs: ['source:missing:c1'] },
          ],
        }),
        'INVALID_ARGUMENT',
      ],
      [
        'unknown-fact',
        baseDraft({
          requirements: [{ kind: 'evidence', text: '未知事实', refs: ['goal:missing'] }],
        }),
        'INVALID_ARGUMENT',
      ],
      ['unknown-field', baseDraft({ extra: true }), 'INVALID_ARGUMENT'],
      ['empty', baseDraft({ requirements: [] }), 'PLAN_CHECK_BLOCKED'],
      [
        'blocking',
        baseDraft({
          requirements: [
            {
              kind: 'problem',
              text: '替代不存在的论证',
              supersedes: ['requirement:missing'],
            },
          ],
        }),
        'PLAN_CHECK_BLOCKED',
      ],
    ];
    for (const [index, [label, draft, code]] of cases.entries()) {
      const payload = toolPayload(
        await callToolFrame(session, 'propose_inception', { draft }, 10 + index),
      );
      expect(payload.isError, label).toBe(true);
      expect(payload.parsed['code'], label).toBe(code);
      expect(typeof payload.parsed['message'], label).toBe('string');
      expect(typeof payload.parsed['details'], label).toBe('object');
    }

    const empty = toolPayload(
      await callToolFrame(session, 'propose_inception', { draft: baseDraft({ requirements: [] }) }, 20),
    );
    expect(
      (empty.parsed['details'] as { findings: Array<{ code: string }> }).findings.map(
        (finding) => finding.code,
      ),
    ).toContain('empty_plan');
    const blocked = toolPayload(
      await callToolFrame(
        session,
        'propose_inception',
        {
          draft: baseDraft({
            requirements: [
              {
                kind: 'problem',
                text: '替代不存在的论证',
                supersedes: ['requirement:missing'],
              },
            ],
          }),
        },
        21,
      ),
    );
    expect(
      (blocked.parsed['details'] as { findings: Array<{ code: string }> }).findings.map(
        (finding) => finding.code,
      ),
    ).toContain('simulation_failed');

    for (const [id, args] of [
      [31, {}],
      [32, { draft: baseDraft(), dryRun: 'yes' }],
      [33, { draft: baseDraft(), apply: true }],
    ] as const) {
      const response = await session.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'propose_inception', arguments: args },
      });
      expect(response).toMatchObject({
        id,
        error: { code: JSON_RPC_ERROR_CODES.invalidParams },
      });
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(svc.revision).toBe(revision);
    expect(projectProposals(svc.state)).toEqual([]);
  });
});
