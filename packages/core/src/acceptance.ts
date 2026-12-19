/**
 * 验收上下文与验收草案：Agent 设计验收时的只读输入与唯一写入路径。
 *
 * acceptance-context/v1 是只读投影：
 * - 事项事实、记忆、问询、版本承诺直接复用 brief/v1（buildWorkBrief）；
 * - 现有条件 / 证据 / 检查 / 未处置发现复用 review/v1（buildReviewPacket）；
 * - 版本对账子句与漂移复用 alignment/v1（buildAlignment）；
 * - 启发式提示只是把既有投影里的提示原样汇总并标注 heuristic: true，不新增验收规则；
 * - generatedAt 由调用方注入，不读系统时钟，同一 revision 输出稳定。
 *
 * acceptance-draft/v1 只做结构与引用校验：
 * - 草案只映射为 add_criterion / update_criterion / set_criterion_witness；
 * - 领域语义（事项是否存在 / 是否活跃、条件是否存在、描述是否为空、基线是否过期…）
 *   全部交给命令层的 execute / simulatePlan，不复制第二套验收规则。
 */
import {
  buildWorkBrief,
  type BriefContextExpectation,
  type BriefContextGoal,
  type BriefCriterionWitness,
  type BriefInquiries,
  type BriefMemory,
  type BriefTarget,
  type WorkBrief,
} from './brief.js';
import {
  buildReviewPacket,
  type ReviewPacketCheck,
  type ReviewPacketCriterion,
  type ReviewPacketEvidence,
  type ReviewPacketOpenFinding,
} from './review.js';
import {
  buildAlignment,
  type AlignmentClauseView,
  type AlignmentCounts,
  type AlignmentRecord,
  type AlignmentStaleReason,
  type AlignmentStatus,
  type AlignmentSupportGoalView,
  type AlignmentUnmappedGoal,
} from './alignment.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import type { PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import type { AcceptanceResult, ProjectState, ProposalDiffSummary } from './types.js';

/** 验收上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const ACCEPTANCE_CONTEXT_SCHEMA_VERSION = 'acceptance-context/v1' as const;

/** 验收草案协议版本。 */
export const ACCEPTANCE_DRAFT_SCHEMA_VERSION = 'acceptance-draft/v1' as const;

/** 一份草案最多多少个操作：与 record_proposal 内嵌命令上限一致。 */
export const ACCEPTANCE_DRAFT_OPERATION_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 条件描述上限；草案级约束，命令层仍会拒绝空描述。 */
export const ACCEPTANCE_CRITERION_DESCRIPTION_LIMIT = 2000;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const ACCEPTANCE_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const ACCEPTANCE_DRAFT_INTENT_LIMIT = 2000;

const ACCEPTANCE_DRAFT_OPERATION_TYPES: readonly AcceptanceDraftOperationType[] = [
  'add_criterion',
  'update_criterion',
  'set_criterion_witness',
];

// ---------------------------------------------------------------------------
// acceptance-context/v1：只读投影
// ---------------------------------------------------------------------------

/** 事项事实：目标摘要 + 是否可开工 + 验收结论，全部来自 brief/v1。 */
export interface AcceptanceContextItem {
  target: BriefTarget;
  ready: boolean;
  acceptance: AcceptanceResult;
}

/**
 * 版本上下文：承诺与对账子句。
 *
 * commitment 来自 brief/v1（当前预期 + 修订历史）；
 * status / staleReasons / clauses / counts / latest 原样来自 alignment/v1。
 */
export interface AcceptanceVersionContext {
  id: string;
  name: string;
  delivery: string;
  expectation: string | null;
  commitment: BriefContextExpectation | null;
  status: AlignmentStatus;
  staleReasons: AlignmentStaleReason[];
  clauses: AlignmentClauseView[];
  counts: AlignmentCounts;
  latest: AlignmentRecord | null;
}

/** 目标上下文：关联目标来自 brief/v1，未映射 / 支撑目标来自 alignment/v1。 */
export interface AcceptanceGoalContext {
  related: BriefContextGoal[];
  unmapped: AlignmentUnmappedGoal[];
  support: AlignmentSupportGoalView[];
}

/** 未处置发现：原样复用 review/v1 的 open 投影与截断信息。 */
export interface AcceptanceFindingsContext {
  open: ReviewPacketOpenFinding[];
  total: number;
  truncated: boolean;
}

/**
 * 验收上下文里的单条件视图：review/v1 原字段 + brief/v1 的见证摘要。
 *
 * witness 与 brief/v1 同源（同一 checks.ts 投影）；未绑定见证时为 null。
 */
export interface AcceptanceContextCriterion extends ReviewPacketCriterion {
  witness: BriefCriterionWitness | null;
}

/** 启发式提示的来源：只汇总既有投影，不新增判定。 */
export type AcceptanceHintSource =
  | 'brief_gap'
  | 'witness'
  | 'review_open_question'
  | 'review_falsification';

export type AcceptanceHintSeverity = 'blocking' | 'warning' | 'info';

/**
 * 一条启发式提示。
 *
 * heuristic 恒为 true：这是既有投影里的注意力提示，不是验收结论；
 * 不改变任何条件 / 证据 / 状态，也不进入任何门禁或提案校验。
 */
export interface AcceptanceContextHint {
  source: AcceptanceHintSource;
  heuristic: true;
  code: string;
  severity: AcceptanceHintSeverity;
  message: string;
  /** 相关稳定 id（实体 / 条件），去重后保持来源顺序。 */
  refs: string[];
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface AcceptanceDraftContract {
  schemaVersion: typeof ACCEPTANCE_DRAFT_SCHEMA_VERSION;
  operations: readonly AcceptanceDraftOperationType[];
  limits: {
    operations: number;
    description: number;
    reason: number;
    intent: number;
  };
  item: string;
  addCriterion: string;
  updateCriterion: string;
  setCriterionWitness: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 边界声明：上下文只读，草案只做结构与引用校验。 */
export interface AcceptanceContextBoundary {
  readOnly: true;
  /** 上下文本身不写任何东西。 */
  writes: readonly [];
  clock: string;
  facts: string;
  hints: string;
  draft: string;
  apply: string;
}

/** acceptance-context/v1 固定输出。 */
export interface AcceptanceContext {
  schemaVersion: typeof ACCEPTANCE_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  item: AcceptanceContextItem;
  version: AcceptanceVersionContext | null;
  goals: AcceptanceGoalContext;
  criteria: AcceptanceContextCriterion[];
  evidence: ReviewPacketEvidence[];
  checks: ReviewPacketCheck[];
  findings: AcceptanceFindingsContext;
  memory: BriefMemory;
  inquiries: BriefInquiries;
  hints: AcceptanceContextHint[];
  draft: AcceptanceDraftContract;
  boundary: AcceptanceContextBoundary;
}

export interface BuildAcceptanceContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function draftContractOf(): AcceptanceDraftContract {
  return {
    schemaVersion: ACCEPTANCE_DRAFT_SCHEMA_VERSION,
    operations: ACCEPTANCE_DRAFT_OPERATION_TYPES,
    limits: {
      operations: ACCEPTANCE_DRAFT_OPERATION_LIMIT,
      description: ACCEPTANCE_CRITERION_DESCRIPTION_LIMIT,
      reason: ACCEPTANCE_PROPOSAL_REASON_LIMIT,
      intent: ACCEPTANCE_DRAFT_INTENT_LIMIT,
    },
    item: 'item：事项 id 或唯一名称；本草案只改事项（系统条件仍用 criterion 命令）。',
    addCriterion: 'add_criterion：description 必填，required 可选（缺省由命令层取 true）。',
    updateCriterion:
      'update_criterion：criterionId 必填，description / required 至少给一个；改描述会把条件状态退回 unknown。',
    setCriterionWitness:
      'set_criterion_witness：criterionId 与 command 必填，expectedExitCode / timeoutMs 可选；只绑定见证，不执行命令，范围与默认值由命令层校验。',
    check: 'rdhub acceptance propose --from <文件> --dry-run：解析草案、校验引用并预演；不落库。',
    propose: 'rdhub acceptance propose --from <文件>：只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
    readBack: 'rdhub brief <事项> 或 rdhub witness <事项>：应用后读回条件、见证与验收结论。',
  };
}

function boundaryOf(): AcceptanceContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '事项 / 记忆 / 问询 / 版本承诺来自 brief/v1，条件 / 证据 / 检查 / 发现来自 review/v1，对账子句来自 alignment/v1；本包不重算规则。',
    hints: '提示原样汇总既有投影并固定标注 heuristic: true；不是验收结论，不改变任何状态。',
    draft: '草案只校验结构与引用存在性；领域语义由命令层 execute / simulatePlan 校验。',
    apply: 'acceptance propose 只写提案；批准与应用是独立步骤，应用前事项 / 条件 / 其余实体不变。',
  };
}

/** 单条件见证提示：只搬运 brief 的 witness 摘要，不新增门禁判定。 */
function witnessHintOf(criterion: WorkBrief['criteria'][number]): AcceptanceContextHint | null {
  const witness = criterion.witness;
  if (witness === null) return null;
  const latest = witness.latest;
  let code: string;
  let severity: AcceptanceHintSeverity;
  let detail: string;
  if (latest === null) {
    code = 'witness_not_run';
    severity = 'warning';
    detail = '尚未运行';
  } else if (witness.staleReason !== null) {
    code = 'witness_stale';
    severity = 'warning';
    detail = `最近结果已过期（${witness.staleReason}）`;
  } else if (!latest.matched) {
    code = 'witness_exit_mismatch';
    severity = 'warning';
    detail = `最近退出码 ${latest.exitCode}，期望 ${witness.expectedExitCode ?? 0}`;
  } else {
    code = 'witness_passed';
    severity = 'info';
    detail = `最近通过（退出码 ${latest.exitCode}）`;
  }
  return {
    source: 'witness',
    heuristic: true,
    code,
    severity,
    message: `条件「${criterion.description}」见证 ${witness.command}：${detail}。下一步：${witness.closeCommand}`,
    refs: [criterion.id],
  };
}

/** 汇总既有投影里的启发式提示；顺序由来源顺序固定，不做二次判定。 */
function buildAcceptanceHints(
  brief: WorkBrief,
  hints: {
    openQuestions: readonly { code: string; criterionId: string | null; message: string }[];
    falsification: readonly {
      criterionId: string;
      claim: string;
      hints: readonly string[];
    }[];
  },
): AcceptanceContextHint[] {
  const out: AcceptanceContextHint[] = [];
  for (const gap of brief.gaps) {
    out.push({
      source: 'brief_gap',
      heuristic: true,
      code: gap.code,
      severity: gap.severity,
      message: gap.message,
      refs: [gap.entityId],
    });
  }
  for (const criterion of brief.criteria) {
    const hint = witnessHintOf(criterion);
    if (hint !== null) out.push(hint);
  }
  for (const question of hints.openQuestions) {
    out.push({
      source: 'review_open_question',
      heuristic: true,
      code: question.code,
      severity: 'info',
      message: question.message,
      refs: question.criterionId === null ? [] : [question.criterionId],
    });
  }
  for (const entry of hints.falsification) {
    for (const code of entry.hints) {
      out.push({
        source: 'review_falsification',
        heuristic: true,
        code,
        severity: 'info',
        message: entry.claim,
        refs: [entry.criterionId],
      });
    }
  }
  return out;
}

/**
 * 构建 acceptance-context/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致。
 * 事项解析失败（不存在、已删除、重名）由 brief/v1 直接抛 DomainError，不猜目标。
 */
export function buildAcceptanceContext(
  state: ProjectState,
  target: string,
  options: BuildAcceptanceContextOptions,
): AcceptanceContext {
  const brief = buildWorkBrief(state, target, { generatedAt: options.generatedAt });
  const review = buildReviewPacket(state, brief.target.id, {
    generatedAt: options.generatedAt,
  });
  const versionId = brief.context.versionId;
  const alignment =
    versionId === null
      ? null
      : buildAlignment(state, versionId, { generatedAt: options.generatedAt });

  const version: AcceptanceVersionContext | null =
    alignment === null
      ? null
      : {
          id: alignment.version.id,
          name: alignment.version.name,
          delivery: alignment.version.delivery,
          expectation: alignment.version.expectation,
          commitment: brief.context.expectation,
          status: alignment.status,
          staleReasons: [...alignment.staleReasons],
          clauses: alignment.clauses,
          counts: alignment.counts,
          latest: alignment.latest,
        };

  const witnessById = new Map(
    brief.criteria.map((criterion) => [criterion.id, criterion.witness]),
  );

  return {
    schemaVersion: ACCEPTANCE_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    item: {
      target: brief.target,
      ready: brief.ready,
      acceptance: brief.acceptance,
    },
    version,
    goals: {
      related: brief.context.goals,
      unmapped: alignment?.unmappedGoals ?? [],
      support: alignment?.supportGoals ?? [],
    },
    criteria: review.criteria.map((criterion) => ({
      ...criterion,
      witness: witnessById.get(criterion.id) ?? null,
    })),
    evidence: review.evidence,
    checks: review.checks,
    findings: {
      open: review.openFindings,
      total: review.openFindingsTotal,
      truncated: review.openFindingsTruncated,
    },
    memory: brief.memory,
    inquiries: brief.inquiries,
    hints: buildAcceptanceHints(brief, {
      openQuestions: review.openQuestions,
      falsification: review.falsification,
    }),
    draft: draftContractOf(),
    boundary: boundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// acceptance-draft/v1：结构校验 + 条件引用 + 命令映射
// ---------------------------------------------------------------------------

export type AcceptanceDraftOperationType =
  | 'add_criterion'
  | 'update_criterion'
  | 'set_criterion_witness';

export interface AcceptanceDraftAddCriterion {
  type: 'add_criterion';
  description: string;
  required?: boolean;
}

export interface AcceptanceDraftUpdateCriterion {
  type: 'update_criterion';
  criterionId: string;
  description?: string;
  required?: boolean;
}

/**
 * 绑定条件见证：只描述要写入的字段，范围 / 默认值 / 清除语义都由命令层校验。
 */
export interface AcceptanceDraftSetCriterionWitness {
  type: 'set_criterion_witness';
  criterionId: string;
  command: string;
  expectedExitCode?: number;
  timeoutMs?: number;
}

export type AcceptanceDraftOperation =
  | AcceptanceDraftAddCriterion
  | AcceptanceDraftUpdateCriterion
  | AcceptanceDraftSetCriterionWitness;

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface AcceptanceDraft {
  schemaVersion: typeof ACCEPTANCE_DRAFT_SCHEMA_VERSION;
  item: string;
  reason: string;
  intent?: string;
  baselineRevision?: number;
  proposalId?: string;
  planId?: string;
  operations: AcceptanceDraftOperation[];
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'item',
  'reason',
  'intent',
  'baselineRevision',
  'proposalId',
  'planId',
  'operations',
] as const;

const ADD_CRITERION_FIELDS = ['type', 'description', 'required'] as const;
const UPDATE_CRITERION_FIELDS = ['type', 'criterionId', 'description', 'required'] as const;
const SET_CRITERION_WITNESS_FIELDS = [
  'type',
  'criterionId',
  'command',
  'expectedExitCode',
  'timeoutMs',
] as const;

function draftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertDraftFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw invalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function requiredText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw invalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw invalid(`${field} 不能为空`, { field });
  }
  if (limit !== undefined && text.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

function optionalText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredText(record, key, field, limit);
}

function optionalBoolean(
  record: Record<string, unknown>,
  key: string,
  field: string,
): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw invalid(`${field} 必须是布尔值`, { field });
  }
  return value;
}

/** 只校验整数类型；范围（退出码 / 超时）属于领域语义，交给命令层。 */
function optionalInteger(
  record: Record<string, unknown>,
  key: string,
  field: string,
): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw invalid(`${field} 必须是整数`, { field, value });
  }
  return value;
}

function optionalRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('baselineRevision 必须是非负整数', { field: 'baselineRevision', value });
  }
  return value;
}

function parseAcceptanceOperation(value: unknown, index: number): AcceptanceDraftOperation {
  const field = `operations[${index}]`;
  const record = draftRecord(value, field);
  const type = record['type'];
  if (
    type !== 'add_criterion' &&
    type !== 'update_criterion' &&
    type !== 'set_criterion_witness'
  ) {
    throw invalid(
      `${field}.type 非法：${String(type)}（可选 add_criterion / update_criterion / set_criterion_witness）`,
      { field, type },
    );
  }

  if (type === 'add_criterion') {
    assertDraftFields(record, ADD_CRITERION_FIELDS, field);
    const description = requiredText(
      record,
      'description',
      `${field}.description`,
      ACCEPTANCE_CRITERION_DESCRIPTION_LIMIT,
    );
    const required = optionalBoolean(record, 'required', `${field}.required`);
    return {
      type,
      description,
      ...(required === undefined ? {} : { required }),
    };
  }

  if (type === 'set_criterion_witness') {
    assertDraftFields(record, SET_CRITERION_WITNESS_FIELDS, field);
    const criterionId = requiredText(record, 'criterionId', `${field}.criterionId`);
    const witnessCommand = requiredText(record, 'command', `${field}.command`);
    const expectedExitCode = optionalInteger(
      record,
      'expectedExitCode',
      `${field}.expectedExitCode`,
    );
    const timeoutMs = optionalInteger(record, 'timeoutMs', `${field}.timeoutMs`);
    return {
      type,
      criterionId,
      command: witnessCommand,
      ...(expectedExitCode === undefined ? {} : { expectedExitCode }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    };
  }

  assertDraftFields(record, UPDATE_CRITERION_FIELDS, field);
  const criterionId = requiredText(record, 'criterionId', `${field}.criterionId`);
  const description = optionalText(
    record,
    'description',
    `${field}.description`,
    ACCEPTANCE_CRITERION_DESCRIPTION_LIMIT,
  );
  const required = optionalBoolean(record, 'required', `${field}.required`);
  if (description === undefined && required === undefined) {
    throw invalid(`${field} 没有可更新字段：至少给出 description 或 required`, { field });
  }
  return {
    type,
    criterionId,
    ...(description === undefined ? {} : { description }),
    ...(required === undefined ? {} : { required }),
  };
}

/**
 * 解析 acceptance-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限校验；条件是否存在需要 state，见
 * assertAcceptanceDraftReferences；事项状态等语义交给命令层。
 */
export function parseAcceptanceDraft(value: unknown): AcceptanceDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== ACCEPTANCE_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${ACCEPTANCE_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const item = requiredText(record, 'item', 'item');
  const reason = requiredText(record, 'reason', 'reason', ACCEPTANCE_PROPOSAL_REASON_LIMIT);
  const intent = optionalText(record, 'intent', 'intent', ACCEPTANCE_DRAFT_INTENT_LIMIT);
  const baselineRevision = optionalRevision(record);
  const proposalId = optionalText(record, 'proposalId', 'proposalId');
  const planId = optionalText(record, 'planId', 'planId');

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw invalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw invalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > ACCEPTANCE_DRAFT_OPERATION_LIMIT) {
    throw invalid(
      `operations 不能超过 ${ACCEPTANCE_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      {
        field: 'operations',
        count: rawOperations.length,
        limit: ACCEPTANCE_DRAFT_OPERATION_LIMIT,
      },
    );
  }
  const operations = rawOperations.map(parseAcceptanceOperation);

  return {
    schemaVersion: ACCEPTANCE_DRAFT_SCHEMA_VERSION,
    item,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    operations,
  };
}

/**
 * 校验草案的条件引用：update_criterion / set_criterion_witness 的 criterionId
 * 必须是目标事项当前已有条件。
 *
 * 只检查存在性，不判断条件状态或描述语义；不修改 state。
 */
export function assertAcceptanceDraftReferences(
  brief: Pick<WorkBrief, 'target' | 'criteria'>,
  draft: AcceptanceDraft,
): void {
  const known = new Set(brief.criteria.map((criterion) => criterion.id));
  draft.operations.forEach((operation, index) => {
    if (operation.type === 'add_criterion') return;
    if (!known.has(operation.criterionId)) {
      throw new DomainError(
        'NODE_NOT_FOUND',
        `验收条件不存在：${operation.criterionId}（事项 ${brief.target.id}）`,
        {
          itemId: brief.target.id,
          criterionId: operation.criterionId,
          operationIndex: index,
        },
      );
    }
  });
}

/**
 * 草案 → 命令。
 *
 * 只做字段搬运；不执行命令，也不检查事项 / 条件是否存在。
 */
export function acceptanceDraftCommands(
  itemId: string,
  draft: AcceptanceDraft,
): Command[] {
  return draft.operations.map((operation) => {
    if (operation.type === 'add_criterion') {
      return {
        type: 'add_criterion',
        nodeId: itemId,
        description: operation.description,
        ...(operation.required === undefined ? {} : { required: operation.required }),
      };
    }
    if (operation.type === 'set_criterion_witness') {
      return {
        type: 'set_criterion_witness',
        nodeId: itemId,
        criterionId: operation.criterionId,
        command: operation.command,
        ...(operation.expectedExitCode === undefined
          ? {}
          : { expectedExitCode: operation.expectedExitCode }),
        ...(operation.timeoutMs === undefined ? {} : { timeoutMs: operation.timeoutMs }),
      };
    }
    return {
      type: 'update_criterion',
      nodeId: itemId,
      criterionId: operation.criterionId,
      ...(operation.description === undefined ? {} : { description: operation.description }),
      ...(operation.required === undefined ? {} : { required: operation.required }),
    };
  });
}

export interface BuildAcceptanceProposalInput {
  /** 草案 JSON；结构见 AcceptanceDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface AcceptanceProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标事项。 */
  itemId: string;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildAcceptanceProposalResult =
  | (AcceptanceProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (AcceptanceProposalSummary & { ok: false });

/**
 * 把 acceptance-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构由 parseAcceptanceDraft 校验；
 * - 事项与条件引用由 assertAcceptanceDraftReferences 校验；
 * - 事项活跃、描述为空、基线等领域规则由 buildRecordProposalCommand 里的
 *   checkPlan + simulatePlan 复用命令层校验；
 * - baselineRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildAcceptanceProposalCommand(
  state: ProjectState,
  input: BuildAcceptanceProposalInput,
  context: CommandContext,
): BuildAcceptanceProposalResult {
  const draft = parseAcceptanceDraft(input.draft);
  // 复用 brief/v1 的事项解析：id 优先、唯一名称次之；不存在 / 已删除 / 重名都显式失败。
  const brief = buildWorkBrief(state, draft.item, { generatedAt: state.project.updatedAt });
  assertAcceptanceDraftReferences(brief, draft);
  const commands = acceptanceDraftCommands(brief.target.id, draft);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  const baselineRevision = draft.baselineRevision ?? state.project.revision;

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: baselineRevision,
    },
    context,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId: brief.target.id,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    itemId: brief.target.id,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
