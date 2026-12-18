/**
 * 收工捕获 capture-context/v1 + capture-draft/v1。
 *
 * 两条边界：
 * - 上下文是只读投影：不修改 state、不产生事件、不改 revision、不读系统时钟或网络；
 *   事项 / 验收 / 版本承诺 / 记忆 / 问询全部复用 brief/v1 的现有投影，
 *   since 窗口只是对既有改动事实与回合做 revision 过滤，不重写聚合规则。
 * - 草案只是「要记什么」的结构：五节全部映射到既有命令
 *   （progress → set_progress、record → add_progress_record、changes → record_change、
 *   conclusions → record_conclusion、inquiries → record_inquiry），
 *   不做状态流转、完成、审查、交付裁决、删除或取消；
 *   最终落库必须经过 record_proposal → plan approve → plan apply。
 */
import {
  buildWorkBrief,
  containingVersionId,
  type BriefContextRecord,
  type BriefInquiries,
  type BriefMemory,
} from './brief.js';
import {
  CHANGE_FILE_STATUSES,
  CHANGE_SUMMARY_LIMIT,
  changesForItem,
  type ChangeFileInput,
  type ChangeFileStatus,
  type ChangeRecord,
  type ChangeTotals,
} from './changes.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { findExpectation } from './evolution.js';
import { childItemIds, descendantItemIds } from './graph.js';
import { projectMemoryEntries } from './memory.js';
import { resolvePlanTarget, type PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import { buildThreadRounds } from './thread.js';
import type {
  ConclusionKind,
  ConclusionScope,
  CriterionStatus,
  InquiryScope,
  LifecycleStatus,
  ProgressKind,
  ProgressResult,
  ProjectState,
  ProposalDiffSummary,
} from './types.js';

export const CAPTURE_CONTEXT_SCHEMA_VERSION = 'capture-context/v1' as const;
export const CAPTURE_DRAFT_SCHEMA_VERSION = 'capture-draft/v1' as const;

/** 上下文每类列表的默认上限：窗口再长也只保留最近的条目。 */
export const CAPTURE_ENTRY_LIMIT = 10;

/** 草案每节最多多少条操作：单值节天然为 1，数组节硬上限。 */
export const CAPTURE_SECTION_LIMITS: Readonly<Record<CaptureSection, number>> = {
  progress: 1,
  record: 1,
  changes: 10,
  conclusions: 10,
  inquiries: 10,
};

/** 一份草案最多多少条命令：与 record_proposal 内嵌命令上限一致。 */
export const CAPTURE_COMMAND_TOTAL_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 固定提示：给 Agent 的同一份约定，不随项目变化。 */
export const CAPTURE_RULES: readonly string[] = [
  '只整理本回合已经发生的事实：不要发明进度、改动、结论或问询。',
  '草案只描述要记什么：progress → set_progress；record → add_progress_record；changes → record_change；conclusions → record_conclusion；inquiries → record_inquiry。',
  '草案不会直接改库：capture propose 只写一条 plan.proposed；必须再 plan approve，最后 plan apply。',
  '草案不能做状态流转、完成、审查、交付裁决、删除或取消：这些命令不在白名单里。',
  'progress.value 是 0~1 或 null（清除）；changes 的 commit 是 7–64 位十六进制；文件路径必须是仓库相对路径。',
  '五节都可省略，但至少写一节；scope 省略时默认 item，scopeId 省略时默认当前事项。',
  '每节上限：progress 1、record 1、changes 10、conclusions 10、inquiries 10；同一操作不能重复。',
  'hints 是启发式提示，不是结论，也不阻断提案；按固定 code 顺序输出，每条都带 closeHint。',
];

/** 草案五节；固定顺序就是编译成命令的顺序。 */
export const CAPTURE_SECTIONS = [
  'progress',
  'record',
  'changes',
  'conclusions',
  'inquiries',
] as const;
export type CaptureSection = (typeof CAPTURE_SECTIONS)[number];

/** 每节唯一映射到的既有命令类型。 */
export const CAPTURE_SECTION_COMMANDS: Readonly<Record<CaptureSection, Command['type']>> = {
  progress: 'set_progress',
  record: 'add_progress_record',
  changes: 'record_change',
  conclusions: 'record_conclusion',
  inquiries: 'record_inquiry',
};

/**
 * 提示 code 的固定顺序；hints 数组按这个顺序输出。
 *
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 */
export const CAPTURE_HINT_CODES = [
  'no_changes_since_baseline',
  'progress_not_reported',
  'open_inquiry',
  'evidence_missing',
  'round_without_capture',
] as const;

export type CaptureHintCode = (typeof CAPTURE_HINT_CODES)[number];

/** 提示严重度只是注意力排序，不参与任何门禁。 */
export type CaptureHintSeverity = 'warning' | 'info';

/** 每个 code 固定的关闭方式；不在提示里生成自由文本，保证可复现。 */
export const CAPTURE_HINT_CLOSE_HINTS: Readonly<Record<CaptureHintCode, string>> = {
  no_changes_since_baseline: '确认窗口内确实没有改动，或在草案 changes 节记录改动后再归档。',
  progress_not_reported: '在草案 progress 节上报进度（0~1），或说明为何本回合不更新进度。',
  open_inquiry: '先回答未决问题：rdhub inquiry answer <id>；新问题写进草案 inquiries 节。',
  evidence_missing: '为必要验收条件补充证据（rdhub evidence add …）或先运行检查，再归档。',
  round_without_capture: '为没有归档命令的回合补一份收工草案：progress / record / changes / conclusions / inquiries 至少一节。',
};

/**
 * 一条启发式提示：heuristic 恒为 true。
 *
 * 这是确定性的注意力信号，不是结论；hints 不改变任何状态，也不进入任何门禁或提案校验。
 */
export interface CaptureContextHint {
  code: CaptureHintCode;
  severity: CaptureHintSeverity;
  heuristic: true;
  /** 人读说明：命中了什么。 */
  message: string;
  /** 关闭方式：建议动作，不是自动执行。 */
  closeHint: string;
  /** 相关稳定 id，去重后固定排序。 */
  refs: string[];
}

export interface CaptureOutputContract {
  schemaVersion: typeof CAPTURE_DRAFT_SCHEMA_VERSION;
  sections: readonly CaptureSection[];
  commands: Readonly<Record<CaptureSection, Command['type']>>;
  /** 固定顺序：先提案，再批准，最后应用。 */
  order: readonly ['capture propose', 'plan approve', 'plan apply'];
  propose: string;
  approve: string;
  apply: string;
}

function outputContractOf(): CaptureOutputContract {
  return {
    schemaVersion: CAPTURE_DRAFT_SCHEMA_VERSION,
    sections: [...CAPTURE_SECTIONS],
    commands: { ...CAPTURE_SECTION_COMMANDS },
    order: ['capture propose', 'plan approve', 'plan apply'],
    propose: 'rdhub capture propose --from <文件> [--dry-run] [--json]',
    approve: 'rdhub plan approve <提案>',
    apply: 'rdhub plan apply <提案>',
  };
}

// ---------------------------------------------------------------------------
// capture-context/v1：只读投影
// ---------------------------------------------------------------------------

export interface CaptureItemContext {
  id: string;
  name: string;
  type: string;
  status: LifecycleStatus;
  goal: string;
  owner: string | null;
  parentId: string | null;
  /** 没有子事项即叶子；只有叶子能上报人工进度。 */
  isLeaf: boolean;
}

export interface CaptureProgressContext {
  /** 派生进度；未知保持 null，绝不按 0 兜底。 */
  value: number | null;
  accepted: boolean;
  strategyVersion: string;
  source: ProgressResult['source'];
  unknownChildren: string[];
}

/** 单条验收条件：只投影事实，不重新判定。 */
export interface CaptureCriterion {
  id: string;
  description: string;
  required: boolean;
  status: CriterionStatus;
  evidenceIds: string[];
}

export interface CaptureAcceptanceContext {
  accepted: boolean;
  criteria: CaptureCriterion[];
  unmetRequiredCriteria: string[];
  incompleteChildren: string[];
  reasons: string[];
}

/** 事项所属版本的承诺与预期；不在版本下时为 null。 */
export interface CaptureVersionContext {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 版本承诺：版本交付一句话。 */
  promise: string;
  /** 版本预期当前值；没有记录时为 null。 */
  expectation: string | null;
}

/** 一个工作回合的压缩投影；只读，不重算裁决。 */
export interface CaptureTurn {
  /** 回合起始 revision（来自 planId）。 */
  revision: number;
  workPlanId: string;
  handoffPlanId: string;
  verdict: string;
  handoff: 'applied' | 'pending';
  commandTypes: string[];
}

export interface CaptureList<T> {
  entries: T[];
  /** 截断前的总数。 */
  total: number;
  truncated: boolean;
}

export interface CaptureWindow {
  /** 窗口起点；0 表示从项目开始。改动按「不含起点」过滤，回合按起始 revision ≥ 起点过滤。 */
  sinceRevision: number;
  currentRevision: number;
  /** 该事项在窗口内的改动事实，最新在前。 */
  changes: CaptureList<ChangeRecord>;
  /** 该事项在窗口内的回合，最新在前。 */
  turns: CaptureList<CaptureTurn>;
}

export interface CaptureContext {
  schemaVersion: typeof CAPTURE_CONTEXT_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  /** 生成上下文时的项目 revision；上下文本身不推进它。 */
  baseRevision: number;
  item: CaptureItemContext;
  progress: CaptureProgressContext;
  acceptance: CaptureAcceptanceContext;
  version: CaptureVersionContext | null;
  window: CaptureWindow;
  /** 最近推进记录（brief/v1 同口径，固定排序、限量）。 */
  records: BriefContextRecord[];
  /** 当前范围内的有效记忆。 */
  memory: BriefMemory;
  /** 当前范围内的未回答问询。 */
  inquiries: BriefInquiries;
  /** 启发式提示：固定 code 顺序，每条 heuristic: true；不是结论，不阻断提案。 */
  hints: CaptureContextHint[];
  rules: readonly string[];
  outputContract: CaptureOutputContract;
}

export interface BuildCaptureContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 窗口起点（不含）；缺省为 0（全部历史）。必须是 0~当前 revision 的整数。 */
  sinceRevision?: number;
  /** changes / turns 上限；必须是正整数，默认 CAPTURE_ENTRY_LIMIT。 */
  limit?: number;
  /** 记忆上限；透传 brief/v1，必须是正整数。 */
  memoryLimit?: number;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function listOf<T>(entries: readonly T[], limit: number): CaptureList<T> {
  const kept = entries.slice(0, limit);
  return { entries: kept, total: entries.length, truncated: entries.length > kept.length };
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hintOf(
  code: CaptureHintCode,
  severity: CaptureHintSeverity,
  message: string,
  refs: readonly string[],
): CaptureContextHint {
  return {
    code,
    severity,
    heuristic: true,
    message,
    closeHint: CAPTURE_HINT_CLOSE_HINTS[code],
    refs: [...new Set(refs)].sort(compareText),
  };
}

/** 五节对应的命令类型；用于识别「回合里有没有收工归档」。 */
const CAPTURE_COMMAND_TYPES: ReadonlySet<string> = new Set(
  CAPTURE_SECTIONS.map((section) => CAPTURE_SECTION_COMMANDS[section]),
);

interface BuildCaptureHintsInput {
  itemId: string;
  isLeaf: boolean;
  progress: number | null;
  criteria: readonly Pick<CaptureCriterion, 'id' | 'required' | 'status' | 'evidenceIds'>[];
  window: CaptureWindow;
  inquiries: Pick<BriefInquiries, 'entries' | 'total'>;
}

/**
 * 汇总既有投影为固定 code 顺序的启发式提示，不新增判定。
 *
 * 每条都 heuristic: true 并带 closeHint；不改变任何状态，也不进入门禁或提案校验。
 */
function buildCaptureHints(input: BuildCaptureHintsInput): CaptureContextHint[] {
  const hints = new Map<CaptureHintCode, CaptureContextHint>();
  const push = (hint: CaptureContextHint): void => {
    hints.set(hint.code, hint);
  };

  if (input.window.changes.total === 0) {
    push(
      hintOf(
        'no_changes_since_baseline',
        'info',
        `自 revision ${input.window.sinceRevision} 之后窗口内没有改动。`,
        [],
      ),
    );
  }

  if (input.isLeaf && input.progress === null) {
    push(
      hintOf(
        'progress_not_reported',
        'info',
        '叶子事项还没有人工进度。',
        [input.itemId],
      ),
    );
  }

  if (input.inquiries.total > 0) {
    const blocking = input.inquiries.entries.some((entry) => entry.blocking);
    push(
      hintOf(
        'open_inquiry',
        blocking ? 'warning' : 'info',
        `还有 ${input.inquiries.total} 条未回答问询${blocking ? '（含阻塞问询）' : ''}。`,
        input.inquiries.entries.map((entry) => entry.id),
      ),
    );
  }

  const missingEvidence = input.criteria.filter(
    (criterion) =>
      criterion.required && criterion.status !== 'met' && criterion.evidenceIds.length === 0,
  );
  if (missingEvidence.length > 0) {
    push(
      hintOf(
        'evidence_missing',
        'warning',
        `${missingEvidence.length} 条必要验收条件还没有证据。`,
        missingEvidence.map((criterion) => criterion.id),
      ),
    );
  }

  const uncaptured = input.window.turns.entries.filter(
    (turn) => !turn.commandTypes.some((type) => CAPTURE_COMMAND_TYPES.has(type)),
  );
  if (uncaptured.length > 0) {
    push(
      hintOf(
        'round_without_capture',
        'info',
        `${uncaptured.length} 个回合没有任何收工归档命令。`,
        uncaptured.map((turn) => turn.workPlanId),
      ),
    );
  }

  return CAPTURE_HINT_CODES.flatMap((code) => {
    const hint = hints.get(code);
    return hint === undefined ? [] : [hint];
  });
}

/**
 * 构建 capture-context/v1。
 *
 * 纯函数、只读：同一 state / generatedAt / sinceRevision / limit 输出完全一致。
 * 事项解析失败（不存在、已删除、重名）直接抛 DomainError，不猜目标。
 */
export function buildCaptureContext(
  state: ProjectState,
  itemRef: string,
  options: BuildCaptureContextOptions,
): CaptureContext {
  const limit = options.limit ?? CAPTURE_ENTRY_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    throw invalid(`limit 必须是正整数：${limit}`, { limit });
  }

  // brief 负责事项解析、验收 / 进度 / 记忆 / 问询投影与 sinceRevision 范围校验。
  const brief = buildWorkBrief(state, itemRef, {
    generatedAt: options.generatedAt,
    ...(options.sinceRevision === undefined ? {} : { sinceRevision: options.sinceRevision }),
    ...(options.memoryLimit === undefined ? {} : { memoryLimit: options.memoryLimit }),
  });

  const versionId = containingVersionId(state, brief.target.id);
  const versionRecord = versionId === null ? undefined : state.versions[versionId];
  const version: CaptureVersionContext | null =
    versionRecord === undefined
      ? null
      : {
          id: versionRecord.id,
          name: versionRecord.name,
          status: versionRecord.status,
          promise: versionRecord.description,
          expectation: findExpectation(state, 'version', versionRecord.id)?.current ?? null,
        };

  const sinceRevision = options.sinceRevision ?? 0;
  const windowChanges = changesForItem(state, brief.target.id).filter(
    (record) => record.recordedRevision > sinceRevision,
  );
  const rounds =
    buildThreadRounds(state, new Set([brief.target.id])).get(brief.target.id) ?? [];
  // 回合的 revision 是起点：起点等于 since 时该回合仍属于窗口（与事件的「不含起点」不同）。
  const windowTurns: CaptureTurn[] = rounds
    .filter((round) => round.revision >= sinceRevision)
    .map((round) => ({
      revision: round.revision,
      workPlanId: round.workPlanId,
      handoffPlanId: round.handoffPlanId,
      verdict: round.verdict,
      handoff: round.handoff,
      commandTypes: [...round.commandTypes],
    }));

  const window: CaptureWindow = {
    sinceRevision,
    currentRevision: state.project.revision,
    changes: listOf(windowChanges, limit),
    turns: listOf(windowTurns, limit),
  };

  return {
    schemaVersion: CAPTURE_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: state.project.revision,
    item: {
      id: brief.target.id,
      name: brief.target.name,
      type: brief.target.type,
      status: brief.target.status,
      goal: brief.target.goal,
      owner: brief.target.owner,
      parentId: brief.target.parentId,
      isLeaf: brief.target.isLeaf,
    },
    progress: {
      value: brief.target.progress.value,
      accepted: brief.target.progress.accepted,
      strategyVersion: brief.target.progress.strategyVersion,
      source: brief.target.progress.source,
      unknownChildren: [...brief.target.progress.unknownChildren],
    },
    acceptance: {
      accepted: brief.acceptance.accepted,
      criteria: brief.criteria.map((criterion) => ({
        id: criterion.id,
        description: criterion.description,
        required: criterion.required,
        status: criterion.status,
        evidenceIds: [...criterion.evidenceIds],
      })),
      unmetRequiredCriteria: [...brief.acceptance.unmetRequiredCriteria],
      incompleteChildren: [...brief.acceptance.incompleteChildren],
      reasons: [...brief.acceptance.reasons],
    },
    version,
    window,
    records: brief.context.recentRecords.map((record) => ({ ...record })),
    memory: {
      versionId: brief.memory.versionId,
      entries: brief.memory.entries.map((entry) => ({ ...entry })),
      total: brief.memory.total,
      truncated: brief.memory.truncated,
    },
    inquiries: {
      entries: brief.inquiries.entries.map((entry) => ({ ...entry })),
      total: brief.inquiries.total,
      truncated: brief.inquiries.truncated,
    },
    hints: buildCaptureHints({
      itemId: brief.target.id,
      isLeaf: brief.target.isLeaf,
      progress: brief.target.progress.value,
      criteria: brief.criteria,
      window,
      inquiries: brief.inquiries,
    }),
    rules: [...CAPTURE_RULES],
    outputContract: outputContractOf(),
  };
}

// ---------------------------------------------------------------------------
// capture-draft/v1：结构校验
// ---------------------------------------------------------------------------

export interface CaptureDraftProgress {
  /** 0~1；null 表示清除人工进度。 */
  value: number | null;
  reason?: string;
}

export interface CaptureDraftRecord {
  kind: ProgressKind;
  content: string;
  outcome?: string;
  cognition?: string;
  decisions?: string;
}

export interface CaptureDraftChange {
  commit: string;
  summary: string;
  files: ChangeFileInput[];
  totals?: ChangeTotals;
}

export interface CaptureDraftConclusion {
  kind: ConclusionKind;
  text: string;
  scope: ConclusionScope;
  scopeId?: string;
  supersedes?: string[];
  reason?: string;
}

export interface CaptureDraftInquiryOption {
  label: string;
  tradeoff?: string;
}

export interface CaptureDraftInquiry {
  scope: InquiryScope;
  scopeId?: string;
  question: string;
  options: CaptureDraftInquiryOption[];
  recommendationIndex?: number;
  blocking: boolean;
}

export interface CaptureDraft {
  schemaVersion: typeof CAPTURE_DRAFT_SCHEMA_VERSION;
  /** 事项 id 或唯一名称。 */
  item: string;
  /** 提案原因，去空白后 1–500 字。 */
  reason: string;
  /** 可选提案意图，去空白后 1–2000 字。 */
  intent?: string;
  proposalId?: string;
  planId?: string;
  baselineRevision?: number;
  progress?: CaptureDraftProgress;
  record?: CaptureDraftRecord;
  changes: CaptureDraftChange[];
  conclusions: CaptureDraftConclusion[];
  inquiries: CaptureDraftInquiry[];
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'item',
  'reason',
  'intent',
  'proposalId',
  'planId',
  'baselineRevision',
  'progress',
  'record',
  'changes',
  'conclusions',
  'inquiries',
] as const;
const PROGRESS_FIELDS = ['value', 'reason'] as const;
const RECORD_FIELDS = ['kind', 'content', 'outcome', 'cognition', 'decisions'] as const;
const CHANGE_FIELDS = ['commit', 'summary', 'files', 'totals'] as const;
const CHANGE_FILE_FIELDS = ['path', 'status', 'additions', 'deletions'] as const;
const CHANGE_TOTALS_FIELDS = ['files', 'additions', 'deletions'] as const;
const CONCLUSION_FIELDS = [
  'kind',
  'text',
  'scope',
  'scopeId',
  'supersedes',
  'reason',
] as const;
const INQUIRY_FIELDS = [
  'scope',
  'scopeId',
  'question',
  'options',
  'recommendationIndex',
  'blocking',
] as const;
const INQUIRY_OPTION_FIELDS = ['label', 'tradeoff'] as const;

const CONCLUSION_KINDS: readonly ConclusionKind[] = ['decision', 'note', 'assumption'];
const CONCLUSION_SCOPES: readonly ConclusionScope[] = [
  'project',
  'version',
  'goal',
  'item',
  'system',
];
const INQUIRY_SCOPES: readonly InquiryScope[] = CONCLUSION_SCOPES;

const DRAFT_ID_LIMIT = 128;
const INTENT_LIMIT = 2000;
const REASON_LIMIT = 500;
const TEXT_LIMIT = 2000;
const OPTION_LIMIT = 5;
const SUPERSEDES_LIMIT = 49;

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
  if (text.length === 0) throw invalid(`${field} 不能为空`, { field });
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

function optionalRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('baselineRevision 必须是非负整数', { field: 'baselineRevision', value });
  }
  return value;
}

function optionalIndex(record: Record<string, unknown>, key: string, field: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid(`${field} 必须是非负整数`, { field, value });
  }
  return value;
}

function optionalCount(
  record: Record<string, unknown>,
  key: string,
  field: string,
): number | null | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid(`${field} 必须是非负整数或 null`, { field, value });
  }
  return value;
}

/** 去重字符串数组；空 id 直接拒绝。 */
function stringArray(value: unknown, field: string, limit: number): string[] {
  if (!Array.isArray(value)) throw invalid(`${field} 必须是数组`, { field });
  if (value.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 项：${value.length}`, {
      field,
      count: value.length,
      limit,
    });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw invalid(`${field} 只能包含字符串`, { field });
    const text = raw.trim();
    if (text.length === 0) throw invalid(`${field} 不能包含空 id`, { field });
    if (seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function parseProgress(value: unknown): CaptureDraftProgress {
  const record = draftRecord(value, 'progress');
  assertDraftFields(record, PROGRESS_FIELDS, 'progress');
  const raw = record['value'];
  if (raw === undefined) {
    throw invalid('progress.value 必须是 0~100 的数字或 null', { field: 'progress.value' });
  }
  if (raw !== null && (typeof raw !== 'number' || !Number.isFinite(raw))) {
    throw invalid('progress.value 必须是 0~100 的数字或 null', {
      field: 'progress.value',
      value: raw,
    });
  }
  // 结构层按 0–100（百分比口径）拦住越界值；set_progress 的 0~1 领域范围由命令层校验。
  if (raw !== null && (raw < 0 || raw > 100)) {
    throw invalid(`progress.value 必须在 0~100 之间：${raw}`, {
      field: 'progress.value',
      value: raw,
    });
  }
  const reason = optionalText(record, 'reason', 'progress.reason', TEXT_LIMIT);
  return { value: raw, ...(reason === undefined ? {} : { reason }) };
}

function parseRecord(value: unknown): CaptureDraftRecord {
  const record = draftRecord(value, 'record');
  assertDraftFields(record, RECORD_FIELDS, 'record');
  const kind = record['kind'];
  if (kind !== 'implementation' && kind !== 'exploration') {
    throw invalid(`record.kind 非法：${String(kind)}（可选 implementation / exploration）`, {
      field: 'record.kind',
      kind,
    });
  }
  const content = requiredText(record, 'content', 'record.content', TEXT_LIMIT);
  const outcome = optionalText(record, 'outcome', 'record.outcome', TEXT_LIMIT);
  const cognition = optionalText(record, 'cognition', 'record.cognition', TEXT_LIMIT);
  const decisions = optionalText(record, 'decisions', 'record.decisions', TEXT_LIMIT);
  return {
    kind,
    content,
    ...(outcome === undefined ? {} : { outcome }),
    ...(cognition === undefined ? {} : { cognition }),
    ...(decisions === undefined ? {} : { decisions }),
  };
}

function parseChangeFile(value: unknown, field: string): ChangeFileInput {
  if (typeof value === 'string') {
    const path = value.trim();
    if (path.length === 0) throw invalid(`${field} 不能为空`, { field });
    return { path };
  }
  const record = draftRecord(value, field);
  assertDraftFields(record, CHANGE_FILE_FIELDS, field);
  const path = requiredText(record, 'path', `${field}.path`);
  let status: ChangeFileStatus | undefined;
  if (record['status'] !== undefined) {
    const raw = record['status'];
    if (
      typeof raw !== 'string' ||
      !(CHANGE_FILE_STATUSES as readonly string[]).includes(raw)
    ) {
      throw invalid(
        `${field}.status 非法：${String(raw)}（可选 ${CHANGE_FILE_STATUSES.join(' / ')}）`,
        { field: `${field}.status`, status: raw },
      );
    }
    status = raw as ChangeFileStatus;
  }
  const additions = optionalCount(record, 'additions', `${field}.additions`);
  const deletions = optionalCount(record, 'deletions', `${field}.deletions`);
  return {
    path,
    ...(status === undefined ? {} : { status }),
    ...(additions === undefined ? {} : { additions }),
    ...(deletions === undefined ? {} : { deletions }),
  };
}

function parseChangeTotals(value: unknown): ChangeTotals {
  const record = draftRecord(value, 'changes[].totals');
  assertDraftFields(record, CHANGE_TOTALS_FIELDS, 'changes[].totals');
  const totals: ChangeTotals = {};
  for (const key of CHANGE_TOTALS_FIELDS) {
    const raw = record[key];
    if (raw === undefined) continue;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
      throw invalid(`changes[].totals.${key} 必须是非负整数`, {
        field: `changes[].totals.${key}`,
        value: raw,
      });
    }
    totals[key] = raw;
  }
  return totals;
}

function parseChange(value: unknown, index: number): CaptureDraftChange {
  const field = `changes[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, CHANGE_FIELDS, field);
  const commit = requiredText(record, 'commit', `${field}.commit`);
  const summary = requiredText(record, 'summary', `${field}.summary`, CHANGE_SUMMARY_LIMIT);
  const rawFiles = record['files'];
  if (!Array.isArray(rawFiles)) {
    throw invalid(`${field}.files 必须是数组`, { field: `${field}.files` });
  }
  if (rawFiles.length === 0) {
    throw invalid(`${field}.files 不能为空：至少 1 个文件`, { field: `${field}.files` });
  }
  const files = rawFiles.map((entry, fileIndex) =>
    parseChangeFile(entry, `${field}.files[${fileIndex}]`),
  );
  const totals =
    record['totals'] === undefined ? undefined : parseChangeTotals(record['totals']);
  return { commit, summary, files, ...(totals === undefined ? {} : { totals }) };
}

function parseConclusion(value: unknown, index: number): CaptureDraftConclusion {
  const field = `conclusions[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, CONCLUSION_FIELDS, field);
  const kind = record['kind'];
  if (!CONCLUSION_KINDS.includes(kind as ConclusionKind)) {
    throw invalid(
      `${field}.kind 非法：${String(kind)}（可选 ${CONCLUSION_KINDS.join(' / ')}）`,
      { field: `${field}.kind`, kind },
    );
  }
  const text = requiredText(record, 'text', `${field}.text`, TEXT_LIMIT);
  const rawScope = record['scope'];
  const scope = rawScope === undefined ? 'item' : rawScope;
  if (!CONCLUSION_SCOPES.includes(scope as ConclusionScope)) {
    throw invalid(
      `${field}.scope 非法：${String(scope)}（可选 ${CONCLUSION_SCOPES.join(' / ')}）`,
      { field: `${field}.scope`, scope },
    );
  }
  const scopeId = optionalText(record, 'scopeId', `${field}.scopeId`);
  if (scope === 'project' && scopeId !== undefined) {
    throw invalid(`${field}：project 范围不接受 scopeId`, { field, scopeId });
  }
  const supersedes =
    record['supersedes'] === undefined
      ? undefined
      : stringArray(record['supersedes'], `${field}.supersedes`, SUPERSEDES_LIMIT);
  const reason = optionalText(record, 'reason', `${field}.reason`, TEXT_LIMIT);
  return {
    kind: kind as ConclusionKind,
    text,
    scope: scope as ConclusionScope,
    ...(scopeId === undefined ? {} : { scopeId }),
    ...(supersedes === undefined ? {} : { supersedes }),
    ...(reason === undefined ? {} : { reason }),
  };
}

function parseInquiryOption(value: unknown, field: string): CaptureDraftInquiryOption {
  if (typeof value === 'string') {
    const label = value.trim();
    if (label.length === 0) throw invalid(`${field} 不能为空`, { field });
    return { label };
  }
  const record = draftRecord(value, field);
  assertDraftFields(record, INQUIRY_OPTION_FIELDS, field);
  const label = requiredText(record, 'label', `${field}.label`);
  const tradeoff = optionalText(record, 'tradeoff', `${field}.tradeoff`);
  return { label, ...(tradeoff === undefined ? {} : { tradeoff }) };
}

function parseInquiry(value: unknown, index: number): CaptureDraftInquiry {
  const field = `inquiries[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, INQUIRY_FIELDS, field);
  const rawScope = record['scope'];
  const scope = rawScope === undefined ? 'item' : rawScope;
  if (!INQUIRY_SCOPES.includes(scope as InquiryScope)) {
    throw invalid(
      `${field}.scope 非法：${String(scope)}（可选 ${INQUIRY_SCOPES.join(' / ')}）`,
      { field: `${field}.scope`, scope },
    );
  }
  const scopeId = optionalText(record, 'scopeId', `${field}.scopeId`);
  if (scope === 'project' && scopeId !== undefined) {
    throw invalid(`${field}：project 范围不接受 scopeId`, { field, scopeId });
  }
  const question = requiredText(record, 'question', `${field}.question`, TEXT_LIMIT);
  const rawOptions = record['options'];
  if (!Array.isArray(rawOptions)) {
    throw invalid(`${field}.options 必须是数组`, { field: `${field}.options` });
  }
  if (rawOptions.length === 0 || rawOptions.length > OPTION_LIMIT) {
    throw invalid(`${field}.options 必须是 1–${OPTION_LIMIT} 条：${rawOptions.length}`, {
      field: `${field}.options`,
      count: rawOptions.length,
      limit: OPTION_LIMIT,
    });
  }
  const options = rawOptions.map((entry, optionIndex) =>
    parseInquiryOption(entry, `${field}.options[${optionIndex}]`),
  );
  const recommendationIndex = optionalIndex(
    record,
    'recommendationIndex',
    `${field}.recommendationIndex`,
  );
  const blocking = record['blocking'];
  if (typeof blocking !== 'boolean') {
    throw invalid(`${field}.blocking 必须是布尔值`, { field: `${field}.blocking` });
  }
  return {
    scope: scope as InquiryScope,
    ...(scopeId === undefined ? {} : { scopeId }),
    question,
    options,
    ...(recommendationIndex === undefined ? {} : { recommendationIndex }),
    blocking,
  };
}

/**
 * 解析 capture-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限校验，不解析项目引用：
 * 事项是否存在由 buildCaptureProposalCommand 解析；
 * 各命令的领域规则（进度范围、依赖、取代关系等）由命令层在提案预演中校验。
 */
export function parseCaptureDraft(value: unknown): CaptureDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== CAPTURE_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${CAPTURE_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion', value: schemaVersion },
    );
  }
  const item = requiredText(record, 'item', 'item');
  const reason = requiredText(record, 'reason', 'reason', REASON_LIMIT);
  const intent = optionalText(record, 'intent', 'intent', INTENT_LIMIT);
  const proposalId = optionalText(record, 'proposalId', 'proposalId', DRAFT_ID_LIMIT);
  const planId = optionalText(record, 'planId', 'planId', DRAFT_ID_LIMIT);
  const baselineRevision = optionalRevision(record);

  const progress =
    record['progress'] === undefined || record['progress'] === null
      ? undefined
      : parseProgress(record['progress']);
  const progressRecord =
    record['record'] === undefined || record['record'] === null
      ? undefined
      : parseRecord(record['record']);

  const arraySection = (key: 'changes' | 'conclusions' | 'inquiries'): unknown[] => {
    const raw = record[key];
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw invalid(`${key} 必须是数组`, { field: key });
    const limit = CAPTURE_SECTION_LIMITS[key];
    if (raw.length > limit) {
      throw invalid(`${key} 不能超过 ${limit} 条：${raw.length}`, {
        field: key,
        count: raw.length,
        limit,
      });
    }
    return raw;
  };
  const changes = arraySection('changes').map(parseChange);
  const conclusions = arraySection('conclusions').map(parseConclusion);
  const inquiries = arraySection('inquiries').map(parseInquiry);

  const total =
    (progress === undefined ? 0 : 1) +
    (progressRecord === undefined ? 0 : 1) +
    changes.length +
    conclusions.length +
    inquiries.length;
  if (total > CAPTURE_COMMAND_TOTAL_LIMIT) {
    throw invalid(`草案命令不能超过 ${CAPTURE_COMMAND_TOTAL_LIMIT} 条：${total}`, {
      field: '草案',
      count: total,
      limit: CAPTURE_COMMAND_TOTAL_LIMIT,
    });
  }

  if (
    progress === undefined &&
    progressRecord === undefined &&
    changes.length === 0 &&
    conclusions.length === 0 &&
    inquiries.length === 0
  ) {
    throw invalid('草案为空：progress / record / changes / conclusions / inquiries 至少写一节');
  }

  return {
    schemaVersion: CAPTURE_DRAFT_SCHEMA_VERSION,
    item,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    ...(progress === undefined ? {} : { progress }),
    ...(progressRecord === undefined ? {} : { record: progressRecord }),
    changes,
    conclusions,
    inquiries,
  };
}

// ---------------------------------------------------------------------------
// capture-draft/v1 → 既有命令
// ---------------------------------------------------------------------------

export interface CaptureDraftCommands {
  progress: Extract<Command, { type: 'set_progress' }> | null;
  record: Extract<Command, { type: 'add_progress_record' }> | null;
  changes: Array<Extract<Command, { type: 'record_change' }>>;
  conclusions: Array<Extract<Command, { type: 'record_conclusion' }>>;
  inquiries: Array<Extract<Command, { type: 'record_inquiry' }>>;
}

/** 非 project 范围必须能落到一个实体：item 范围缺省用当前事项，其余必须显式写。 */
function scopeIdOf(
  scope: ConclusionScope | InquiryScope,
  scopeId: string | undefined,
  itemId: string,
  field: string,
): string | undefined {
  if (scope === 'project') return undefined;
  if (scopeId !== undefined) return scopeId;
  if (scope === 'item') return itemId;
  throw invalid(`${field}：${scope} 范围必须指定 scopeId`, { field, scope });
}

/**
 * 同一草案里重复的数组操作稳定拒绝。
 *
 * 用已解析、已补默认 scopeId 的命令做键：同一 commit、同一结论、同一问询只允许出现一次。
 */
function assertUniqueCaptureCommands(input: {
  changes: CaptureDraftCommands['changes'];
  conclusions: CaptureDraftCommands['conclusions'];
  inquiries: CaptureDraftCommands['inquiries'];
}): void {
  const seen = new Map<string, { section: CaptureSection; index: number }>();
  const check = (section: CaptureSection, index: number, key: string, label: string): void => {
    const full = `${section}\u0000${key}`;
    const first = seen.get(full);
    if (first !== undefined) {
      throw new DomainError(
        'DUPLICATE',
        `${section} 重复操作：${label}（第 ${first.index + 1} 条与第 ${index + 1} 条）`,
        { section, index, firstIndex: first.index, key: label },
      );
    }
    seen.set(full, { section, index });
  };
  input.changes.forEach((change, index) => {
    check('changes', index, change.commit.trim().toLowerCase(), `commit ${change.commit}`);
  });
  input.conclusions.forEach((conclusion, index) => {
    check(
      'conclusions',
      index,
      `${conclusion.kind}\u0000${conclusion.scope}\u0000${conclusion.scopeId ?? ''}\u0000${conclusion.text}`,
      `${conclusion.kind} / ${conclusion.scope}：${conclusion.text}`,
    );
  });
  input.inquiries.forEach((inquiry, index) => {
    check(
      'inquiries',
      index,
      `${inquiry.scope}\u0000${inquiry.scopeId ?? ''}\u0000${inquiry.question}`,
      `${inquiry.scope}：${inquiry.question}`,
    );
  });
}

/**
 * 草案 → 命令（固定顺序：progress / record / changes / conclusions / inquiries）。
 *
 * 只生成白名单里的五类命令；不做状态流转、完成、审查、交付裁决、删除或取消。
 * 不执行命令：引用与领域规则由 buildCaptureProposalCommand 的提案预演校验。
 */
export function captureDraftCommands(itemId: string, draft: CaptureDraft): CaptureDraftCommands {
  const progress: CaptureDraftCommands['progress'] =
    draft.progress === undefined
      ? null
      : {
          type: 'set_progress',
          nodeId: itemId,
          value: draft.progress.value,
          ...(draft.progress.reason === undefined ? {} : { reason: draft.progress.reason }),
        };

  const record: CaptureDraftCommands['record'] =
    draft.record === undefined
      ? null
      : {
          type: 'add_progress_record',
          nodeId: itemId,
          kind: draft.record.kind,
          content: draft.record.content,
          ...(draft.record.outcome === undefined ? {} : { outcome: draft.record.outcome }),
          ...(draft.record.cognition === undefined ? {} : { cognition: draft.record.cognition }),
          ...(draft.record.decisions === undefined ? {} : { decisions: draft.record.decisions }),
        };

  const changes: CaptureDraftCommands['changes'] = draft.changes.map((change) => ({
    type: 'record_change',
    itemId,
    commit: change.commit,
    summary: change.summary,
    files: change.files.map((file) => ({ ...file })),
    ...(change.totals === undefined ? {} : { totals: { ...change.totals } }),
  }));

  const conclusions: CaptureDraftCommands['conclusions'] = draft.conclusions.map(
    (conclusion) => {
      const scopeId = scopeIdOf(
        conclusion.scope,
        conclusion.scopeId,
        itemId,
        'conclusions[].scopeId',
      );
      return {
        type: 'record_conclusion',
        kind: conclusion.kind,
        text: conclusion.text,
        scope: conclusion.scope,
        ...(scopeId === undefined ? {} : { scopeId }),
        ...(conclusion.supersedes === undefined
          ? {}
          : { supersedes: [...conclusion.supersedes] }),
        ...(conclusion.reason === undefined ? {} : { reason: conclusion.reason }),
      };
    },
  );

  const inquiries: CaptureDraftCommands['inquiries'] = draft.inquiries.map((inquiry) => {
    const scopeId = scopeIdOf(inquiry.scope, inquiry.scopeId, itemId, 'inquiries[].scopeId');
    return {
      type: 'record_inquiry',
      scope: inquiry.scope,
      ...(scopeId === undefined ? {} : { scopeId }),
      question: inquiry.question,
      options: inquiry.options.map((option) => ({
        label: option.label,
        ...(option.tradeoff === undefined ? {} : { tradeoff: option.tradeoff }),
      })),
      ...(inquiry.recommendationIndex === undefined
        ? {}
        : { recommendationIndex: inquiry.recommendationIndex }),
      blocking: inquiry.blocking,
    };
  });

  assertUniqueCaptureCommands({ changes, conclusions, inquiries });
  return { progress, record, changes, conclusions, inquiries };
}

/** 按固定节顺序展开成提案内嵌的命令列表。 */
export function captureCommandList(commands: CaptureDraftCommands): Command[] {
  return [
    ...(commands.progress === null ? [] : [commands.progress]),
    ...(commands.record === null ? [] : [commands.record]),
    ...commands.changes,
    ...commands.conclusions,
    ...commands.inquiries,
  ];
}

// ---------------------------------------------------------------------------
// 草案引用归属
// ---------------------------------------------------------------------------

interface CaptureScopeOwnership {
  /** 事项自身与全部后代。 */
  itemIds: Set<string>;
  versionId: string | null;
  /** 属于该版本或挂载到事项子树的目标。 */
  goalIds: Set<string>;
  /** 关联到事项子树的系统。 */
  systemIds: Set<string>;
}

function captureScopeOwnership(state: ProjectState, itemId: string): CaptureScopeOwnership {
  const itemIds = new Set([itemId, ...descendantItemIds(state, itemId)]);
  const versionId = containingVersionId(state, itemId);
  const goalIds = new Set<string>();
  for (const goal of Object.values(state.goals ?? {})) {
    if (versionId !== null && goal.versionId === versionId) {
      goalIds.add(goal.id);
    } else if (goal.itemIds.some((id) => itemIds.has(id))) {
      goalIds.add(goal.id);
    }
  }
  const systemIds = new Set<string>();
  for (const link of state.systemLinks) {
    if (itemIds.has(link.itemId)) systemIds.add(link.systemId);
  }
  return { itemIds, versionId, goalIds, systemIds };
}

function assertScopeOwned(
  scope: ConclusionScope | InquiryScope,
  scopeId: string,
  itemId: string,
  ownership: CaptureScopeOwnership,
  field: string,
): void {
  const owned =
    scope === 'item'
      ? ownership.itemIds.has(scopeId)
      : scope === 'version'
        ? ownership.versionId === scopeId
        : scope === 'goal'
          ? ownership.goalIds.has(scopeId)
          : scope === 'system'
            ? ownership.systemIds.has(scopeId)
            : true;
  if (!owned) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `${field}：${scope} 范围不属于该事项或其版本：${scopeId}`,
      { field, scope, scopeId, itemId },
    );
  }
}

/**
 * 校验草案里需要 state 的引用：
 * - progress 只允许叶子事项（容器进度由子事项聚合）；
 * - 结论 / 问询的 scopeId 必须属于该事项（自身 / 后代）或其所属版本
 *   （版本、目标、系统按同一归属面解析）；project 范围没有 scopeId；
 * - supersedes 只能引用当前项目的有效结论。
 *
 * 只检查归属与时效，不判断条件语义；不修改 state。
 */
export function assertCaptureDraftReferences(
  state: ProjectState,
  itemId: string,
  draft: CaptureDraft,
): void {
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${itemId}`, { itemId });
  }
  if (draft.progress !== undefined && childItemIds(state, itemId).length > 0) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `容器事项的进度由子事项聚合，不允许在收工草案中上报：${itemId}`,
      { itemId },
    );
  }

  const ownership = captureScopeOwnership(state, itemId);
  draft.conclusions.forEach((conclusion, index) => {
    if (conclusion.scope === 'project') return;
    const scopeId =
      conclusion.scopeId ?? (conclusion.scope === 'item' ? itemId : undefined);
    if (scopeId !== undefined) {
      assertScopeOwned(
        conclusion.scope,
        scopeId,
        itemId,
        ownership,
        `conclusions[${index}].scopeId`,
      );
    }
  });
  draft.inquiries.forEach((inquiry, index) => {
    if (inquiry.scope === 'project') return;
    const scopeId = inquiry.scopeId ?? (inquiry.scope === 'item' ? itemId : undefined);
    if (scopeId !== undefined) {
      assertScopeOwned(inquiry.scope, scopeId, itemId, ownership, `inquiries[${index}].scopeId`);
    }
  });

  const memory = new Map(projectMemoryEntries(state).map((entry) => [entry.id, entry]));
  draft.conclusions.forEach((conclusion, index) => {
    for (const id of conclusion.supersedes ?? []) {
      const entry = memory.get(id);
      if (entry === undefined) {
        throw new DomainError(
          'NODE_NOT_FOUND',
          `结论不存在：${id}（只能引用当前项目的有效结论）`,
          { conclusionId: id, index },
        );
      }
      if (entry.status !== 'active') {
        throw new DomainError(
          'INVALID_ARGUMENT',
          `只能取代有效结论：${id}（当前 ${entry.status}）`,
          { conclusionId: id, status: entry.status, index },
        );
      }
    }
  });
}

// ---------------------------------------------------------------------------
// 提案：复用 buildRecordProposalCommand
// ---------------------------------------------------------------------------

export interface BuildCaptureProposalInput {
  /** 草案 JSON；结构见 CaptureDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface CaptureProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildCaptureProposalResult =
  | (CaptureProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的命令，固定节顺序。 */
      commands: Command[];
      draft: CaptureDraft;
      diff: ProposalDiffSummary;
    })
  | (CaptureProposalSummary & {
      ok: false;
      commands: Command[];
      draft: CaptureDraft;
    });

/**
 * 把 capture-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构由 parseCaptureDraft 校验；
 * - 事项按 id / 唯一名称解析，必须是存在、未删除的事项；
 * - progress 叶子、scopeId 归属与 supersedes 时效由 assertCaptureDraftReferences 校验；
 * - 五节命令由 captureDraftCommands 生成，只含白名单类型，并拒绝同一草案内的重复操作；
 * - 其余领域规则由 buildRecordProposalCommand 里的 checkPlan + simulatePlan 复用命令层校验；
 * - baselineRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；批准与应用仍由人完成。
 */
export function buildCaptureProposalCommand(
  state: ProjectState,
  input: BuildCaptureProposalInput,
  context: CommandContext,
): BuildCaptureProposalResult {
  const draft = parseCaptureDraft(input.draft);
  const target = resolvePlanTarget(state, draft.item);
  if (target.kind !== 'item') {
    throw new DomainError('NODE_NOT_FOUND', `不是事项：${target.id}`, {
      item: draft.item,
      kind: target.kind,
    });
  }

  assertCaptureDraftReferences(state, target.id, draft);
  const commandSet = captureDraftCommands(target.id, draft);
  const commands = captureCommandList(commandSet);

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
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
      commands,
      draft,
    };
  }

  return {
    ok: true,
    command: built.command,
    commands,
    draft,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    diff: built.diff,
  };
}
