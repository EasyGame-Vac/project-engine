import { z } from 'zod';
import {
  CHALLENGE_ATTEMPT_MAX_LENGTH,
  CHALLENGE_EVIDENCE_LIMIT,
  CHALLENGE_METHODS,
  CHALLENGE_OUTCOMES,
  CHALLENGE_REASON_MAX_LENGTH,
  COMPLETION_POLICY_REASON_MAX_LENGTH,
  COMPLETION_POLICY_REQUIREMENT_LIMIT,
  COMPLETION_REQUIREMENT_CODES,
  DELEGATION_GRANT_CODES,
  DELEGATION_GRANT_LIMIT,
  DELEGATION_MAX_APPROVALS_LIMIT,
  DELEGATION_MAX_COMMANDS_LIMIT,
  DELEGATION_POLICY_REASON_MAX_LENGTH,
  REPORT_LABEL_MAX_LENGTH,
  REPORT_REASON_MAX_LENGTH,
  ROUND_INTENT_MAX_LENGTH,
  ROUND_REASON_MAX_LENGTH,
  ROUND_SUMMARY_MAX_LENGTH,
  SOURCE_REASON_MAX_LENGTH,
  SOURCE_TEXT_MAX_LENGTH,
  SOURCE_TITLE_MAX_LENGTH,
  SOURCE_URI_MAX_LENGTH,
  VERIFICATION_ATTEMPT_MAX_LENGTH,
  VERIFICATION_EVIDENCE_LIMIT,
  VERIFICATION_METHODS,
  VERIFICATION_OUTCOMES,
  VERIFICATION_REASON_MAX_LENGTH,
  WITNESS_COMMAND_MAX_LENGTH,
  WITNESS_EXPECTED_EXIT_MAX,
  WITNESS_EXPECTED_EXIT_MIN,
  WITNESS_TIMEOUT_MAX_MS,
  WITNESS_TIMEOUT_MIN_MS,
  WORK_LEASE_REASON_MAX_LENGTH,
  WORK_LEASE_SESSION_MAX_LENGTH,
  WORK_LEASE_TTL_MAX_MINUTES,
  WORK_LEASE_TTL_MIN_MINUTES,
  WORK_RECONCILE_CODES,
  type Command,
} from '@project-engine/core';

/**
 * 命令协议：与 @project-engine/core 的 Command 一一对应。
 * 服务端只接受这里校验过的命令，客户端不能提交派生字段。
 */

const nodeStatusInput = z.enum(['draft', 'not_started', 'in_progress']);
const evaluationSchema = z.object({
  type: z.enum(['manual', 'metric', 'milestone', 'checklist', 'evidence', 'weighted']),
  config: z.record(z.string(), z.unknown()),
});

/** 与 core 的 isRiskReviewDate 同口径：YYYY-MM-DD 且必须是真实日历日期。 */
function isRealReviewDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const newNodeSchema = z.object({
  name: z.string().min(1).max(200),
  goal: z.string().optional(),
  type: z.string().min(1).max(40).optional(),
  status: nodeStatusInput.optional(),
  weight: z.number().positive().optional(),
  owner: z.string().max(64).nullable().optional(),
  plannedStart: z.string().max(32).nullable().optional(),
  plannedEnd: z.string().max(32).nullable().optional(),
  criteria: z
    .array(z.object({ description: z.string().min(1).max(500), required: z.boolean().optional() }))
    .optional(),
  constraints: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  evaluation: evaluationSchema.optional(),
  measuredProgress: z.number().min(0).max(1).nullable().optional(),
  systemIds: z.array(z.string().min(1)).optional(),
});

const nodePatchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    goal: z.string().optional(),
    type: z.string().min(1).max(40).optional(),
    owner: z.string().max(64).nullable().optional(),
    plannedStart: z.string().max(32).nullable().optional(),
    plannedEnd: z.string().max(32).nullable().optional(),
    constraints: z.array(z.string()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    evaluation: evaluationSchema.optional(),
    sortOrder: z.number().int().optional(),
  })
  .strict();

const baseCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('create_node'), parentId: z.string().min(1), input: newNodeSchema }),
  z.object({
    type: z.literal('update_node'),
    nodeId: z.string().min(1),
    patch: nodePatchSchema,
    expectedVersion: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal('move_node'),
    nodeId: z.string().min(1),
    newParentId: z.string().min(1),
    sortOrder: z.number().int().optional(),
  }),
  z.object({
    type: z.literal('decompose_node'),
    nodeId: z.string().min(1),
    children: z.array(newNodeSchema).min(1),
  }),
  z.object({
    type: z.literal('change_status'),
    nodeId: z.string().min(1),
    to: z.enum([
      'draft',
      'not_started',
      'in_progress',
      'review',
      'completed',
      'paused',
      'cancelled',
    ]),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('complete_node'),
    nodeId: z.string().min(1),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('reopen_node'),
    nodeId: z.string().min(1),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('cancel_node'),
    nodeId: z.string().min(1),
    reason: z.string().min(1).max(500),
    cascade: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('delete_node'),
    nodeId: z.string().min(1),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('set_progress'),
    nodeId: z.string().min(1),
    value: z.number().min(0).max(1).nullable(),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('set_weight'),
    nodeId: z.string().min(1),
    weight: z.number().positive(),
  }),
  z.object({
    type: z.literal('change_goal'),
    nodeId: z.string().min(1),
    goal: z.string().min(1),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('add_dependency'),
    prerequisiteId: z.string().min(1),
    dependentId: z.string().min(1),
  }),
  z.object({
    type: z.literal('remove_dependency'),
    prerequisiteId: z.string().min(1),
    dependentId: z.string().min(1),
  }),
  z.object({
    type: z.literal('link_system'),
    nodeId: z.string().min(1),
    systemId: z.string().min(1),
  }),
  z.object({
    type: z.literal('unlink_system'),
    nodeId: z.string().min(1),
    systemId: z.string().min(1),
  }),
  z.object({
    type: z.literal('link_system_relation'),
    fromSystemId: z.string().min(1),
    toSystemId: z.string().min(1),
    kind: z.string().min(1).max(40),
    note: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('unlink_system_relation'),
    fromSystemId: z.string().min(1),
    toSystemId: z.string().min(1),
    kind: z.string().min(1).max(40),
  }),
  z.object({
    type: z.literal('submit_evidence'),
    nodeId: z.string().min(1),
    uri: z.string().min(1).max(1000),
    description: z.string().max(2000).optional(),
    criterionIds: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    type: z.literal('set_criterion_status'),
    nodeId: z.string().min(1),
    criterionId: z.string().min(1),
    status: z.enum(['unknown', 'unmet', 'met']),
  }),
  z.object({
    type: z.literal('add_criterion'),
    nodeId: z.string().min(1),
    description: z.string().min(1).max(500),
    required: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('update_criterion'),
    nodeId: z.string().min(1),
    criterionId: z.string().min(1),
    description: z.string().min(1).max(500).optional(),
    required: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('record_check'),
    nodeId: z.string().min(1),
    criterionId: z.string().min(1),
    command: z.string().min(1).max(4000),
    exitCode: z.number().int(),
    // 与 core 的 CHECK_OUTPUT_LIMIT 一致：只接受截断后的尾部，超限由命令层拒绝。
    output: z.string().max(2000).optional(),
    timedOut: z.boolean().optional(),
    durationMs: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal('set_criterion_witness'),
    nodeId: z.string().min(1),
    criterionId: z.string().min(1),
    // 省略或 null 表示清除；空白命令由 core 命令层拒绝。
    command: z.string().min(1).max(WITNESS_COMMAND_MAX_LENGTH).nullable().optional(),
    expectedExitCode: z
      .number()
      .int()
      .min(WITNESS_EXPECTED_EXIT_MIN)
      .max(WITNESS_EXPECTED_EXIT_MAX)
      .optional(),
    timeoutMs: z.number().int().min(WITNESS_TIMEOUT_MIN_MS).max(WITNESS_TIMEOUT_MAX_MS).optional(),
  }),
  // 演化式项目管理
  z.object({
    type: z.literal('create_goal'),
    parentGoalId: z.string().nullable().optional(),
    name: z.string().min(1).max(200),
    content: z.string().min(1).max(2000),
    scope: z.enum(['version', 'longterm']),
    versionId: z.string().min(1).nullable().optional(),
    systemId: z.string().min(1).nullable().optional(),
    kind: z.enum(['implementation', 'exploration']).optional(),
    itemIds: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    type: z.literal('update_goal'),
    goalId: z.string().min(1),
    patch: z
      .object({
        name: z.string().min(1).max(200).optional(),
        content: z.string().min(1).max(2000).optional(),
        scope: z.enum(['version', 'longterm']).optional(),
        versionId: z.string().min(1).nullable().optional(),
        systemId: z.string().min(1).nullable().optional(),
        kind: z.enum(['implementation', 'exploration']).optional(),
        itemIds: z.array(z.string().min(1)).optional(),
        progress: z.number().min(0).max(1).nullable().optional(),
        status: z.enum([
          'draft',
          'not_started',
          'in_progress',
          'review',
          'completed',
          'paused',
          'cancelled',
        ]).optional(),
      })
      .strict(),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('delete_goal'),
    goalId: z.string().min(1),
    reason: z.string().min(1).max(500),
    removalKind: z.enum(['achieved', 'redirected']),
  }),
  z.object({ type: z.literal('link_goal_item'), goalId: z.string().min(1), nodeId: z.string().min(1) }),
  z.object({ type: z.literal('unlink_goal_item'), goalId: z.string().min(1), nodeId: z.string().min(1) }),
  z.object({
    type: z.literal('set_item_active'),
    nodeId: z.string().min(1),
    active: z.boolean(),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('set_item_active_in_system'),
    nodeId: z.string().min(1),
    systemId: z.string().min(1),
    active: z.boolean().nullable(),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('set_project_direction'),
    expectation: z.string().min(1).max(4000),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('add_progress_record'),
    nodeId: z.string().min(1),
    kind: z.enum(['implementation', 'exploration']),
    content: z.string().min(1).max(4000),
    outcome: z.string().max(4000).optional(),
    cognition: z.string().max(4000).optional(),
    decisions: z.string().max(4000).optional(),
    goalDeltas: z
      .array(
        z.object({
          goalId: z.string().min(1),
          goalName: z.string().max(200).default(''),
          goalContent: z.string().max(2000).default(''),
          before: z.number().min(0).max(1).nullable(),
          after: z.number().min(0).max(1).nullable(),
        }),
      )
      .optional(),
  }),
  z.object({
    type: z.literal('set_version_expectation'),
    versionId: z.string().min(1),
    expectation: z.string().min(1).max(4000),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal('record_conclusion'),
    kind: z.enum(['decision', 'note', 'assumption']),
    text: z.string().trim().min(1).max(2000),
    scope: z.enum(['project', 'version', 'goal', 'item', 'system']),
    scopeId: z.string().min(1).optional(),
    supersedes: z.array(z.string().min(1)).optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal('retract_conclusion'),
    conclusionId: z.string().min(1),
    reason: z.string().trim().min(1),
  }),
  z.object({
    type: z.literal('record_assumption_review'),
    conclusionId: z.string().min(1),
    status: z.enum(['confirmed', 'refuted']),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
    // 可选证据 uri：提供时与 core 同口径，去空白后 1–1000 字。
    evidence: z.string().trim().min(1).max(1000).optional(),
  }),
  z.object({
    type: z.literal('record_delivery'),
    versionId: z.string().min(1),
    decision: z.enum(['ship', 'hold']),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal('record_risk_disposition'),
    riskId: z.string().min(1),
    decision: z.enum(['accept', 'mitigate', 'watch']),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
    // 可选复核日期：必须是真实日历日期，命令层会再次校验。
    reviewAt: z
      .string()
      .refine(isRealReviewDate, '复核日期必须是 YYYY-MM-DD 的真实日期')
      .optional(),
  }),
  z.object({
    type: z.literal('record_review'),
    itemId: z.string().min(1),
    verdict: z.enum(['approve', 'reject']),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
    // 条件存在性 / 重复 / approve 不得带 fail|blocked / kind 与目标 id 由命令层校验。
    findings: z
      .array(
        z.object({
          criterionId: z.string().min(1),
          status: z.enum(['pass', 'fail', 'blocked', 'concern']),
          // 与 core 同口径：kind 固定五种，缺省 other。
          kind: z.enum(['evidence', 'check', 'counterexample', 'drift', 'other']).optional(),
          // 目标只允许现有 id：证据必须属于该条件，改动必须属于该事项（命令层校验）。
          evidenceId: z.string().trim().min(1).optional(),
          changeId: z.string().trim().min(1).optional(),
          note: z.string().max(2000).optional().default(''),
        }),
      )
      .optional(),
  }),
  z.object({
    type: z.literal('resolve_finding'),
    findingId: z.string().trim().min(1),
    resolution: z.enum(['fixed', 'accepted', 'deferred', 'invalid']),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
    // 可选目标引用：必须属于条件 / 事项，由命令层校验。
    evidenceId: z.string().trim().min(1).optional(),
    changeId: z.string().trim().min(1).optional(),
    // 可选复核日期：仅 deferred 可用，必须是真实日历日期。
    reviewAt: z
      .string()
      .refine(isRealReviewDate, '复核日期必须是 YYYY-MM-DD 的真实日期')
      .optional(),
  }),
  z.object({
    type: z.literal('record_change'),
    itemId: z.string().min(1),
    // 与 core 同口径：去空白后 7–64 位十六进制，命令层统一转小写。
    commit: z.string().trim().regex(/^[0-9a-fA-F]{7,64}$/, 'commit 必须是 7–64 位十六进制'),
    // 与 core 同口径：去空白后 1–2000 字。
    summary: z.string().trim().min(1).max(2000),
    // 与 core 的 CHANGE_FILE_LIMIT 一致；路径规范化 / 唯一性由命令层校验。
    files: z
      .array(
        z.object({
          path: z.string().min(1),
          status: z.enum(['added', 'modified', 'deleted', 'renamed']).optional(),
          additions: z.number().int().min(0).nullable().optional(),
          deletions: z.number().int().min(0).nullable().optional(),
        }),
      )
      .min(1)
      .max(200),
    // 可选总计；totals.files 不得小于 files.length 由命令层校验。
    totals: z
      .object({
        files: z.number().int().min(0).optional(),
        additions: z.number().int().min(0).optional(),
        deletions: z.number().int().min(0).optional(),
      })
      .optional(),
  }),
  z.object({
    type: z.literal('declare_item_paths'),
    itemId: z.string().min(1),
    // 与 core 同口径：0–20 条；规范化（相对路径、拒绝绝对路径与 ..）/ 去重由命令层校验。
    paths: z.array(z.string().min(1)).max(20),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal('record_inquiry'),
    scope: z.enum(['project', 'version', 'goal', 'item', 'system']),
    scopeId: z.string().trim().min(1).optional(),
    // 与 core 同口径：去空白后 1–2000 字。
    question: z.string().trim().min(1).max(2000),
    // 与 core 同口径：1–5 条，标签唯一 / 长度由命令层再次校验。
    options: z
      .array(
        z.object({
          label: z.string().trim().min(1).max(200),
          tradeoff: z.string().trim().min(1).max(500).optional(),
        }),
      )
      .min(1)
      .max(5),
    // 0 基建议下标；范围由命令层按实际选项数校验。
    recommendationIndex: z.number().int().min(0).optional(),
    blocking: z.boolean(),
  }),
  z.object({
    type: z.literal('answer_inquiry'),
    inquiryId: z.string().trim().min(1),
    // 与 text 至少提供一个，由 superRefine 与命令层校验。
    optionIndex: z.number().int().min(0).optional(),
    // 与 core 同口径：去空白后 1–2000 字。
    text: z.string().trim().min(1).max(2000).optional(),
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal('record_alignment'),
    versionId: z.string().min(1),
    // 与 core 同口径：去空白后必须等于当前版本交付，由命令层比较。
    promise: z.string(),
    // 与 core 同口径：1–12 条；key 唯一 / 目标归属 / 跨子句重复由命令层校验。
    clauses: z
      .array(
        z.object({
          key: z
            .string()
            .trim()
            .min(1)
            .max(64)
            .regex(/^[A-Za-z0-9._-]+$/, 'key 只能包含字母、数字、点、下划线、连字符'),
          text: z.string().trim().min(1).max(500),
          goalIds: z.array(z.string().trim().min(1)).max(20),
          note: z.string().optional(),
        }),
      )
      .min(1)
      .max(12),
    // 可选支撑目标；与子句重复 / 目标归属由命令层校验。
    supportGoals: z
      .array(
        z.object({
          goalId: z.string().trim().min(1),
          reason: z.string().trim().min(1).max(500),
        }),
      )
      .optional(),
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal('record_scope_change'),
    versionId: z.string().min(1),
    // 与 core 同口径：clause | goal；目标存在性 / 快照 / 跨版本归属由命令层校验。
    targetKind: z.enum(['clause', 'goal']),
    targetId: z.string().trim().min(1),
    targetSnapshot: z.string().trim().min(1),
    // 与 core 同口径：keep | drop | add | defer | replan。
    resolution: z.enum(['keep', 'drop', 'add', 'defer', 'replan']),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal('record_work_contract'),
    itemId: z.string().min(1),
    // 与 core 同口径：1–20 条；去重 / 条件归属由命令层校验。
    criteriaIds: z.array(z.string().trim().min(1)).min(1).max(20),
    // 与 core 同口径：去空白后 1–500 字。
    intent: z.string().trim().min(1).max(500),
    // 与 core 同口径：1–5 条，每条去空白后 1–200 字。
    stopConditions: z.array(z.string().trim().min(1).max(200)).min(1).max(5),
    // 可选 0–5 条假设，每条去空白后 1–200 字。
    assumptions: z.array(z.string().trim().min(1).max(200)).max(5).optional(),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal('acknowledge_work_deviation'),
    itemId: z.string().min(1),
    code: z.enum(WORK_RECONCILE_CODES),
    entityId: z.string().trim().min(1),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal('claim_work'),
    nodeId: z.string().min(1),
    // 与 core 同口径：5–1440 分钟；缺省由命令层取默认 60。
    ttlMinutes: z
      .number()
      .int()
      .min(WORK_LEASE_TTL_MIN_MINUTES)
      .max(WORK_LEASE_TTL_MAX_MINUTES)
      .optional(),
    // 与 core 同口径：去空白后 1–64 字；缺省取操作者 id。
    session: z.string().trim().min(1).max(WORK_LEASE_SESSION_MAX_LENGTH).optional(),
    // 与 core 同口径：去空白后 1–500 字。
    reason: z.string().trim().min(1).max(WORK_LEASE_REASON_MAX_LENGTH),
  }),
  z.object({
    type: z.literal('release_work'),
    nodeId: z.string().min(1),
    // 归属 / 强制规则由命令层按操作者身份校验。
    force: z.boolean().optional(),
    // 与 core 同口径：去空白后 1–500 字。
    reason: z.string().trim().min(1).max(WORK_LEASE_REASON_MAX_LENGTH),
  }),
  z.object({
    type: z.literal('record_experience'),
    versionId: z.string().min(1),
    // 与 core 同口径：去空白后 1–64 位字母、数字、点、下划线或连字符。
    scenarioKey: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9._-]+$/, 'scenarioKey 只能包含字母、数字、点、下划线、连字符'),
    // 与 core 同口径：去空白后 1–200 字。
    title: z.string().trim().min(1).max(200),
    // 与 core 同口径：去空白后 1–2000 字。
    expectation: z.string().trim().min(1).max(2000),
    // 与 core 同口径：去空白后 1–2000 字。
    description: z.string().trim().min(1).max(2000),
    // outcome 固定三种；命令层再次校验。
    outcome: z.enum(['pass', 'fail', 'unknown']),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000),
  }),
  z.object({
    type: z.literal('record_challenge'),
    itemId: z.string().min(1),
    criterionId: z.string().trim().min(1),
    // 与 core 同口径：固定四种方法。
    method: z.enum(CHALLENGE_METHODS),
    // 与 core 同口径：固定三种结论；unknown 不算通过。
    outcome: z.enum(CHALLENGE_OUTCOMES),
    // 与 core 同口径：去空白后 1–2000 字。
    attempt: z.string().trim().min(1).max(CHALLENGE_ATTEMPT_MAX_LENGTH),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(CHALLENGE_REASON_MAX_LENGTH),
    // 可选证据 id：最多 20 条；非空 / 去重 / 归属由命令层校验。
    evidenceIds: z.array(z.string().trim().min(1)).max(CHALLENGE_EVIDENCE_LIMIT).optional(),
  }),
  z.object({
    type: z.literal('open_round'),
    itemId: z.string().min(1),
    // 与 core 同口径：去空白后 1–2000 字。
    intent: z.string().trim().min(1).max(ROUND_INTENT_MAX_LENGTH),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(ROUND_REASON_MAX_LENGTH),
  }),
  z.object({
    type: z.literal('close_round'),
    itemId: z.string().min(1),
    // 与 core 同口径：去空白后 1–2000 字。
    summary: z.string().trim().min(1).max(ROUND_SUMMARY_MAX_LENGTH),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(ROUND_REASON_MAX_LENGTH),
  }),
  z.object({
    type: z.literal('record_verification'),
    itemId: z.string().min(1),
    criterionId: z.string().trim().min(1),
    // 与 core 同口径：固定四种方法。
    method: z.enum(VERIFICATION_METHODS),
    // 与 core 同口径：固定三种结论；unknown 不算通过。
    outcome: z.enum(VERIFICATION_OUTCOMES),
    // 与 core 同口径：去空白后 1–2000 字。
    attempt: z.string().trim().min(1).max(VERIFICATION_ATTEMPT_MAX_LENGTH),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(VERIFICATION_REASON_MAX_LENGTH),
    // 可选证据 id：最多 20 条；非空 / 去重 / 归属由命令层校验。
    evidenceIds: z.array(z.string().trim().min(1)).max(VERIFICATION_EVIDENCE_LIMIT).optional(),
  }),
  z.object({
    type: z.literal('record_source'),
    // 与 core 同口径：去空白后 1–200 字。
    title: z.string().trim().min(1).max(SOURCE_TITLE_MAX_LENGTH),
    // 与 core 同口径：去空白后 1–20000 字。
    text: z.string().trim().min(1).max(SOURCE_TEXT_MAX_LENGTH),
    // 可选来源地址：去空白后 1–1000 字。
    uri: z.string().trim().min(1).max(SOURCE_URI_MAX_LENGTH).optional(),
    // 可选记录原因：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(SOURCE_REASON_MAX_LENGTH).optional(),
  }),
  z.object({
    type: z.literal('record_requirement'),
    versionId: z.string().min(1),
    // 与 core 同口径：固定五种。
    kind: z.enum(['problem', 'evidence', 'boundary', 'alternative', 'assumption']),
    // 与 core 同口径：去空白后 1–2000 字。
    text: z.string().trim().min(1).max(2000),
    // 来源事实引用：最多 20 条，每条去空白后 1–200 字；唯一性由命令层校验。
    refs: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    // assumption 必填，由 superRefine 与命令层校验；去空白后 1–2000 字。
    falsify: z.string().trim().min(1).max(2000).optional(),
    // 被取代的旧论证：最多 10 条；唯一性、同版本活动性与成环由命令层校验。
    supersedes: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(2000).optional(),
  }),
  z.object({
    type: z.literal('record_completion_policy'),
    versionId: z.string().min(1),
    // 与 core 同口径：固定要求码枚举 + 每版本要求上限；去重与固定顺序由命令层收口。
    requirements: z
      .array(z.enum(COMPLETION_REQUIREMENT_CODES))
      .min(1)
      .max(COMPLETION_POLICY_REQUIREMENT_LIMIT),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(COMPLETION_POLICY_REASON_MAX_LENGTH),
  }),
  z.object({
    type: z.literal('record_delegation_policy'),
    // 与 core 同口径：固定授权码，0–3 条；空数组表示撤销，重复由命令层去重。
    grants: z.array(z.enum(DELEGATION_GRANT_CODES)).max(DELEGATION_GRANT_LIMIT),
    // 与 core 同口径：1–20 条命令 / 1–100 次批准。
    maxCommands: z.number().int().min(1).max(DELEGATION_MAX_COMMANDS_LIMIT),
    maxApprovals: z.number().int().min(1).max(DELEGATION_MAX_APPROVALS_LIMIT),
    // 与 core 同口径：去空白后 1–2000 字。
    reason: z.string().trim().min(1).max(DELEGATION_POLICY_REASON_MAX_LENGTH),
  }),
  z
    .object({
      type: z.literal('record_report'),
      // 与 core 同口径：去空白后 1–80 字。
      label: z.string().trim().min(1).max(REPORT_LABEL_MAX_LENGTH),
      // 可选版本范围；省略表示项目级。
      versionId: z.string().min(1).optional(),
      // 与 core 同口径：去空白后 1–2000 字。
      reason: z.string().trim().min(1).max(REPORT_REASON_MAX_LENGTH),
    })
    // 快照只能由命令层生成：客户端提交 snapshot / generatedAt 等字段直接拒绝。
    .strict(),
]);

const proposalCheckFindingSchema = z.object({
  code: z.string().min(1).max(64),
  severity: z.enum(['blocking', 'warning']),
  message: z.string().min(1).max(2000),
  commandIndex: z.number().int().min(0).nullable(),
  entityId: z.string().min(1).nullable(),
});

const proposalCheckSchema = z.object({
  blocking: z.number().int().min(0),
  warning: z.number().int().min(0),
  findings: z.array(proposalCheckFindingSchema),
});

const proposalDiffSchema = z.object({
  added: z.number().int().min(0),
  updated: z.number().int().min(0),
  removed: z.number().int().min(0),
});

/**
 * 提案内嵌的是同一套命令协议：用 z.lazy 延迟引用 baseCommandSchema，
 * 不再手写第二套命令结构。上限 49 与 core 的 PROPOSAL_COMMAND_LIMIT 一致。
 */
const proposalCommandSchema = z.object({
  type: z.literal('record_proposal'),
  proposalId: z.string().min(1).max(128),
  planId: z.string().min(1).max(128),
  baselineRevision: z.number().int().min(0),
  reason: z.string().min(1).max(500),
  /** 可选意图：去空白后 1–2000 字；与 core 的 requireIntent 同口径。 */
  intent: z.string().trim().min(1).max(2000).optional(),
  commands: z.array(z.lazy(() => baseCommandSchema)).min(1).max(49),
  check: proposalCheckSchema,
  diff: proposalDiffSchema,
});

const resolveProposalSchema = z.object({
  type: z.literal('resolve_proposal'),
  proposalId: z.string().min(1).max(128),
  decision: z.enum(['approve', 'reject']),
  reason: z.string().max(500).optional(),
});

const decisionIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/, '决策 id 只能包含字母、数字、点、下划线、冒号和连字符');

const decisionOptionKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/, '选项 key 只能包含字母、数字、点、下划线和连字符');

/**
 * 选项内嵌命令复用同一套基础命令协议；通过 z.lazy 延迟引用 baseCommandSchema，
 * 不把 record_decision / resolve_decision 放进基础集合，避免递归放大事件。
 * 每个选项最多 20 条、整份最多 49 条的校验在 superRefine 与 core 命令层同口径收口。
 */
const decisionOptionSchema = z.object({
  key: decisionOptionKeySchema,
  label: z.string().trim().min(1).max(200),
  tradeoff: z.string().trim().min(1).max(500).optional(),
  commands: z.array(z.lazy(() => baseCommandSchema)).max(20).optional(),
});

const recordDecisionSchema = z.object({
  type: z.literal('record_decision'),
  decisionId: decisionIdSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  question: z.string().trim().min(1).max(2000).optional(),
  baseRevision: z.number().int().min(0).optional(),
  reason: z.string().trim().min(1).max(500),
  options: z.array(decisionOptionSchema).min(1).max(5),
  recommendation: decisionOptionKeySchema.optional(),
  refs: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  supersedes: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  revisitWhen: z.string().trim().min(1).max(500).optional(),
});

const resolveDecisionSchema = z.object({
  type: z.literal('resolve_decision'),
  decisionId: decisionIdSchema,
  optionKey: decisionOptionKeySchema,
  reason: z.string().trim().min(1).max(500),
});

const revisitDecisionSchema = z.object({
  type: z.literal('revisit_decision'),
  decisionId: decisionIdSchema,
  reason: z.string().trim().min(1).max(500),
});

function addDuplicateIssues(
  values: readonly string[] | undefined,
  path: string,
  ctx: z.RefinementCtx,
): void {
  if (values === undefined) return;
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value)) {
      ctx.addIssue({
        code: 'custom',
        path: [path, index],
        message: `${path} 重复：${value}`,
      });
    }
    seen.add(value);
  });
}

export const commandSchema = z
  .discriminatedUnion('type', [
    ...baseCommandSchema.options,
    proposalCommandSchema,
    resolveProposalSchema,
    recordDecisionSchema,
    resolveDecisionSchema,
    revisitDecisionSchema,
  ])
  .superRefine((value, ctx) => {
    if (
      value.type === 'resolve_proposal' &&
      value.decision === 'reject' &&
      (value.reason === undefined || value.reason.trim().length === 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: '驳回提案必须给出原因（reason）',
      });
    }
    if (
      value.type === 'resolve_finding' &&
      value.reviewAt !== undefined &&
      value.resolution !== 'deferred'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['reviewAt'],
        message: '只有 deferred 处置可以设置复核日期（reviewAt）',
      });
    }
    if (value.type === 'record_conclusion' || value.type === 'record_inquiry') {
      if (value.scope === 'project' && value.scopeId !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['scopeId'],
          message: 'project 范围不接受 scopeId',
        });
      }
      if (value.scope !== 'project' && value.scopeId === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['scopeId'],
          message: `${value.scope} 范围必须指定 scopeId`,
        });
      }
    }
    if (
      value.type === 'record_requirement' &&
      value.kind === 'assumption' &&
      value.falsify === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['falsify'],
        message: 'assumption 必须给出可证伪条件（falsify）',
      });
    }
    if (value.type === 'record_completion_policy') {
      addDuplicateIssues(value.requirements, 'requirements', ctx);
    }
    if (
      value.type === 'answer_inquiry' &&
      value.optionIndex === undefined &&
      value.text === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['optionIndex'],
        message: 'optionIndex 与 text 至少提供一个',
      });
    }
    if (value.type === 'record_decision') {
      if (value.title === undefined && value.question === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['title'],
          message: 'title 与 question 至少提供一个',
        });
      }
      const keys = new Set<string>();
      const labels = new Set<string>();
      let commandCount = 0;
      value.options.forEach((option, index) => {
        if (keys.has(option.key)) {
          ctx.addIssue({
            code: 'custom',
            path: ['options', index, 'key'],
            message: `选项 key 重复：${option.key}`,
          });
        }
        keys.add(option.key);
        if (labels.has(option.label)) {
          ctx.addIssue({
            code: 'custom',
            path: ['options', index, 'label'],
            message: `选项 label 重复：${option.label}`,
          });
        }
        labels.add(option.label);
        commandCount += option.commands?.length ?? 0;
      });
      if (commandCount > 49) {
        ctx.addIssue({
          code: 'custom',
          path: ['options'],
          message: `选项命令总数不能超过 49 条：${commandCount}`,
        });
      }
      if (value.recommendation !== undefined && !keys.has(value.recommendation)) {
        ctx.addIssue({
          code: 'custom',
          path: ['recommendation'],
          message: `recommendation 必须命中选项 key：${value.recommendation}`,
        });
      }
      addDuplicateIssues(value.refs, 'refs', ctx);
      addDuplicateIssues(value.supersedes, 'supersedes', ctx);
    }
  });

/** 编译期保证协议与核心命令类型一致；新加命令会在这里报错。 */
export type ParsedCommand = z.infer<typeof commandSchema>;
const _assertParsedIsCommand: ParsedCommand extends Command ? true : never = true;
void _assertParsedIsCommand;

export const createProjectSchema = z
  .object({
    name: z.string().min(1).max(200),
    status: nodeStatusInput.optional(),
  })
  .strict();

export const commandRequestSchema = z
  .object({
    command: commandSchema,
    expectedRevision: z.number().int().min(0).optional(),
  })
  .strict();

/** 变更集 id 会进入 correlationId（`plan:<id>`）与事件 payload，限制长度与字符。 */
export const planIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/, 'planId 只能包含字母、数字、点、下划线、冒号和连字符');

/** 变更集原因与单命令 reason 保持同样的长度上限。 */
export const planReasonSchema = z.string().min(1).max(500);

/** 批量命令：一次提交 1–50 条，可预演；真实执行要么全部成功，要么不落库。 */
export const commandBatchRequestSchema = z
  .object({
    commands: z.array(commandSchema).min(1).max(50),
    expectedRevision: z.number().int().min(0).optional(),
    dryRun: z.boolean().optional(),
    /** 变更集 id：携带时事件 payload 写保留键 plan，correlationId 改为 plan:<id>。 */
    planId: planIdSchema.optional(),
    /** 变更集原因：必须与 planId 一起使用。 */
    reason: planReasonSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.reason !== undefined && value.planId === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'reason 需要与 planId 一起使用',
      });
    }
    // 裁决与应用分开提交：提案最多 49 条，再加 1 条裁决就会超过批量上限 50。
    if (
      value.commands.length > 1 &&
      value.commands.some((command) => command.type === 'resolve_proposal')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['commands'],
        message: 'resolve_proposal 必须单独提交，不能与其它命令同批（裁决与应用分开）',
      });
    }
  });

export type CommandBatchRequest = z.infer<typeof commandBatchRequestSchema>;

export const updateProjectSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
  })
  .strict();

export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

/** 删除项目必须显式传项目名称，防止误删。 */
export const deleteProjectSchema = z
  .object({
    name: z.string().min(1).max(200),
  })
  .strict();

export type DeleteProjectInput = z.infer<typeof deleteProjectSchema>;
