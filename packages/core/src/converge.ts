/**
 * 收敛计划 converge/v1：把版本已有的诊断投影合成一张固定阶段的只读行动计划。
 *
 * 只搬运来源已经给出的 code / 引用 / 严重度 / 说明与关闭提示，不在 converge 里重新判定规则：
 * - delivery：buildDeliveryReview（任务台发现 + 交付级固定规则，已含 closeHint）；
 * - promise：buildPromiseProof（逐子句 gap，严重度与关闭提示复用来源常量）；
 * - finding：projectFindings（仍需处置的发现，按事项归属到版本子树）；
 * - inquiry：buildInquiries（未回答问询，按判断队列同一归属口径过滤到版本）。
 *
 * 不新增存储、不写回任何派生值、不产生事件；generatedAt 由调用方注入，
 * 同一 revision 输出完全一致。未知保持 null / 显式 unknown 条目，截断显式标记，
 * 绝不用空串或 0 冒充缺失事实。
 *
 * 守卫不变量（只断言与来源一致 / 不越权，不新增业务规则）：
 * - 每个阶段记录搬运前检查过的来源条目数 sourceConsidered 与搬入数 sourceTotal，
 *   并与来源投影自己的计数核对；不一致只记 source_count_mismatch，不补齐、不猜测；
 * - 同一 (stage, code, refId) 的重复动作按固定规则合并：说明取首次出现，严重度取最严重，
 *   refs 按出现顺序去重合并，occurrences 累加；
 * - 阶段动作数、阶段数固定，每条动作的 refs 另有固定上限；截断时 total / sourceTotal /
 *   fullCounts 保留全量计数，不静默丢弃；
 * - 草案基线过期是 blocking；草案条目来源过期只是显式 warning，不静默套用旧判断；
 * - 坏 / 旧事件只被来源投影忽略或记成 unknown，这里不重放、不修复、不猜测 payload。
 */
import type { BriefVersionQa } from './brief.js';
import type { Command } from './commands.js';
import { buildDeliveryReview } from './delivery-review.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { isOpenFindingActionable, projectFindings } from './findings.js';
import { descendantItemIds } from './graph.js';
import { buildInquiries, type InquiryEntry } from './inquiry.js';
import { simulatePlan, type PlanCheckFinding } from './plan.js';
import {
  PROMISE_PROOF_GAP_CLOSE_HINTS,
  PROMISE_PROOF_LIMIT_MAX,
  buildPromiseProof,
} from './promise-proof.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import type {
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
  VersionRecord,
} from './types.js';

/** 收敛计划协议版本；字段一旦发布就向后兼容，只能新增。 */
export const CONVERGE_SCHEMA_VERSION = 'converge/v1' as const;

/**
 * 固定阶段；顺序即输出顺序。
 *
 * 每个阶段只消费一个既有投影，避免在 converge 里混合重判：
 * delivery → promise → finding → inquiry。
 */
export type ConvergeStage = 'delivery' | 'promise' | 'finding' | 'inquiry';

export const CONVERGE_STAGES: readonly ConvergeStage[] = [
  'delivery',
  'promise',
  'finding',
  'inquiry',
];

export type ConvergeSeverity = 'blocking' | 'warning';

/** 每个阶段默认最多保留多少个动作；超出时显式截断。 */
export const CONVERGE_STAGE_LIMIT = 100;

/** stageLimit 的上限；超过即拒绝，避免一次投影无界膨胀。 */
export const CONVERGE_STAGE_LIMIT_MAX = 500;

/**
 * 每条动作最多保留多少个去重引用。
 *
 * 合并同一动作的重复来源后，refs 保留首次出现顺序的前 N 个；
 * refsTotal 保存截断前的全量去重数，refsTruncated 显式标记，绝不静默丢弃。
 */
export const CONVERGE_REF_LIMIT = 10;

/**
 * 一条收敛动作。
 *
 * 全部字段来自来源投影或由来源文本机械派生：
 * - code / refId / severity / why 原样对应来源的规则 code、实体 id、严重度与说明；
 * - next 是来源给出的关闭提示（可能包含多条命令或人工操作）；
 * - command 只在 next 第一段以 `rdhub ` 开头时填写，否则为 null；
 * - todo 只在没有 command 时填写：说明需要人做什么，或来源没有给出关闭方式。
 */
export interface ConvergeAction {
  stage: ConvergeStage;
  /** 来源已有 code（交付规则 / 承诺 gap / review_finding / inquiry）。 */
  code: string;
  /** 来源引用 id（实体、子句 key、findingId、inquiryId）。 */
  refId: string;
  severity: ConvergeSeverity;
  /** 为什么需要收敛：来源说明原样搬运。 */
  why: string;
  /** 来源关闭提示原样搬运；不在这里改写命令。 */
  next: string;
  /** 可执行命令：next 第一段以 rdhub 开头时为该段，否则 null。 */
  command: string | null;
  /** 没有可执行命令时的 TODO 原因；有命令时为 null。 */
  todo: string | null;
  /** 来源给出的补充引用，按来源顺序去重，再按固定上限截断。 */
  refs: string[];
  /** refs 被来源或固定上限截断（只标记，不补造）。 */
  refsTruncated: boolean;
  /** refs 的固定上限。 */
  refLimit: number;
  /** 截断前的去重引用数；截断时仍保留全量计数。 */
  refsTotal: number;
  /** 同一 (stage, code, refId) 被合并的来源条目数；未合并为 1。 */
  occurrences: number;
}

/** 一个固定阶段的投影结果；total 是截断前的完整数量。 */
export interface ConvergeStageView {
  stage: ConvergeStage;
  actions: ConvergeAction[];
  limit: number;
  /** 合并后、截断前的全量动作数。 */
  total: number;
  kept: number;
  /** 本阶段动作被 limit 截断。 */
  truncated: boolean;
  /** 来源自身已截断（例如承诺证明只返回前 N 条子句）。 */
  sourceTruncated: boolean;
  /** 搬运前检查过的来源条目数（合并前、版本归属过滤前）；用于与来源投影核对。 */
  sourceConsidered: number;
  /** 搬入本阶段的来源条目数（合并前、版本归属过滤后）。 */
  sourceTotal: number;
}

/** 来源明确报告的未知；不猜测，也不当作通过。 */
export interface ConvergeUnknown {
  stage: ConvergeStage;
  code: string;
  message: string;
  count: number;
  refs: string[];
}

export interface ConvergeCounts {
  blocking: number;
  warning: number;
  total: number;
}

/** 被收敛版本的关键事实；未知进度保持 null，绝不按 0 兜底。 */
export interface ConvergeVersion {
  id: string;
  name: string;
  status: LifecycleStatus;
  expectation: string | null;
  progress: number | null;
}

/** converge/v1 固定输出。 */
export interface ConvergePlan {
  schemaVersion: typeof CONVERGE_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: ConvergeVersion;
  /** 所有阶段都没有来源条目时为 true；stages 仍固定存在且 actions 为空。 */
  empty: boolean;
  /** 固定阶段顺序：delivery → promise → finding → inquiry。 */
  stages: ConvergeStageView[];
  /** 保留动作（截断后）的严重度统计。 */
  counts: ConvergeCounts;
  /** 合并后、截断前的全量严重度统计；截断时与 counts 对照，不丢计数。 */
  fullCounts: ConvergeCounts;
  unknowns: ConvergeUnknown[];
  /** 任一阶段被截断、来源被截断或动作引用被截断。 */
  truncated: boolean;
}

export interface BuildConvergeOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 风险处置复核点比较用的当天；缺省取 generatedAt 的日期部分。 */
  today?: string;
  /** 与 ProjectCalculator 相同的派生策略。 */
  derived?: DerivedOptions;
  /** 调用方读取并注入的版本 Q&A；交付审查会按版本过滤已确认条目。 */
  versionQa?: readonly BriefVersionQa[];
  /** 每个阶段最多保留的动作数；必须是 1..CONVERGE_STAGE_LIMIT_MAX 的整数。 */
  stageLimit?: number;
}

const SEVERITY_RANK: Record<ConvergeSeverity, number> = {
  blocking: 0,
  warning: 1,
};

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function stageLimitOf(value: number | undefined): number {
  const limit = value ?? CONVERGE_STAGE_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > CONVERGE_STAGE_LIMIT_MAX) {
    throw invalid(`stageLimit 必须是 1..${CONVERGE_STAGE_LIMIT_MAX} 的整数：${String(limit)}`, {
      field: 'stageLimit',
      limit,
      max: CONVERGE_STAGE_LIMIT_MAX,
    });
  }
  return limit;
}

/**
 * 从来源关闭提示里取第一段命令。
 *
 * 只有整段提示以 `rdhub ` 开头才算命令；多段提示按中文分号切开，只取第一段。
 * 不猜测、不补全占位符：来源写的是命令模板，就原样保留模板。
 */
function commandOf(next: string): string | null {
  if (!next.startsWith('rdhub ')) return null;
  const first = next.split('；')[0]?.trim() ?? '';
  return first.length === 0 ? null : first;
}

interface ActionInput {
  stage: ConvergeStage;
  code: string;
  refId: string;
  severity: ConvergeSeverity;
  why: string;
  next: string;
  refs?: readonly string[];
  refsTruncated?: boolean;
}

/** 唯一的动作构造点：保证 command / todo 恰好一个非空。 */
function actionOf(input: ActionInput): ConvergeAction {
  const next = input.next.trim();
  const command = commandOf(next);
  const refs = [...new Set((input.refs ?? []).filter((ref) => ref.length > 0))];
  return {
    stage: input.stage,
    code: input.code,
    refId: input.refId,
    severity: input.severity,
    why: input.why,
    next,
    command,
    todo: command !== null ? null : next.length > 0 ? next : '来源没有给出关闭方式',
    refs,
    refsTruncated: input.refsTruncated ?? false,
    refLimit: CONVERGE_REF_LIMIT,
    refsTotal: refs.length,
    occurrences: 1,
  };
}

/** 动作身份：阶段 + code + 引用 id；合并与来源核对都按这个键。 */
function actionKey(action: Pick<ConvergeAction, 'stage' | 'code' | 'refId'>): string {
  return `${action.stage}\u0000${action.code}\u0000${action.refId}`;
}

/** 引用是最后一道固定上限：保留首次出现顺序的前 N 个，并保留截断前全量数。 */
function capActionRefs(action: ConvergeAction): ConvergeAction {
  const refsTotal = action.refs.length;
  const refs = action.refs.slice(0, CONVERGE_REF_LIMIT);
  return {
    ...action,
    refs,
    refLimit: CONVERGE_REF_LIMIT,
    refsTotal,
    refsTruncated: action.refsTruncated || refsTotal > refs.length,
  };
}

/**
 * 合并同一 (stage, code, refId) 的重复动作，再按固定上限截断引用。
 *
 * 固定规则（顺序确定，因此结果稳定）：
 * - 说明 / 关闭提示 / 命令沿用首次出现的条目，不因合并改写文本；
 * - 严重度取最严重（blocking > warning），不把 warning 降成 blocking 的反面；
 * - refs 按首次出现顺序去重合并，refsTruncated 取或；
 * - occurrences 累加，合并后仍能知道来源重复了几次。
 */
export function mergeConvergeActions(actions: readonly ConvergeAction[]): ConvergeAction[] {
  const merged = new Map<string, ConvergeAction>();
  for (const action of actions) {
    const key = actionKey(action);
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, { ...action, refs: [...action.refs] });
      continue;
    }
    const refs = [...existing.refs];
    for (const ref of action.refs) {
      if (!refs.includes(ref)) refs.push(ref);
    }
    merged.set(key, {
      ...existing,
      severity:
        SEVERITY_RANK[action.severity] < SEVERITY_RANK[existing.severity]
          ? action.severity
          : existing.severity,
      refs,
      refsTruncated: existing.refsTruncated || action.refsTruncated,
      occurrences: existing.occurrences + action.occurrences,
    });
  }
  return [...merged.values()].map(capActionRefs);
}

function compareActions(a: ConvergeAction, b: ConvergeAction): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    a.code.localeCompare(b.code) ||
    a.refId.localeCompare(b.refId) ||
    a.why.localeCompare(b.why)
  );
}

/**
 * 问询是否属于该版本：与判断队列的归属口径一致，只按实体归属确定，不猜版本。
 *
 * 项目级与系统级是跨版本事实，保留；版本、事项与版本目标沿现有归属解析；
 * 其它版本的问询不进入本版本的收敛计划；范围实体已失效时归属未知，保留并显式标注。
 */
function inquiryInVersion(
  state: ProjectState,
  inquiry: InquiryEntry,
  versionId: string,
  subtree: ReadonlySet<string>,
): boolean {
  // 范围实体已失效时无法归属：保留并显式标注 unknown，不静默丢弃。
  if (inquiry.staleScope) return true;
  switch (inquiry.scope) {
    case 'project':
    case 'system':
      return true;
    case 'version':
      return inquiry.scopeId === versionId;
    case 'item':
      return inquiry.scopeId !== null && subtree.has(inquiry.scopeId);
    case 'goal': {
      const goal = inquiry.scopeId === null ? undefined : state.goals?.[inquiry.scopeId];
      return goal !== undefined && goal.scope === 'version' && goal.versionId === versionId;
    }
  }
}

function inquiryScopeText(state: ProjectState, inquiry: InquiryEntry): string {
  if (inquiry.scope === 'project') return state.project.name;
  if (inquiry.scopeName !== null) return inquiry.scopeName;
  if (inquiry.scopeId !== null) return `未知范围实体（${inquiry.scopeId}）`;
  return '未知范围（来源没有 id）';
}

/**
 * 构建 converge/v1。
 *
 * 纯函数、只读：
 * - 版本按 id / 唯一名称解析，错误口径与 mission / delivery 完全一致；
 * - delivery 条目原样消费 delivery/v1 的 code / severity / message / entity / closeHint；
 * - promise 逐子句 gap 原样消费 promise-proof/v1 的 code / severity / refs / 关闭提示；
 * - finding 只取仍需处置的发现（finding/v1 的 open + fail / blocked / concern），
 *   按事项归属到版本子树；无法归属的发现保留并在 why 里写明未知事项；
 * - inquiry 只取未回答问询（inquiry/v1），按上面的版本归属过滤；
 * - 同一 (stage, code, refId) 先按固定规则合并，再按严重度 / code / 引用稳定排序，
 *   最后按 stageLimit 截断；total / sourceTotal / fullCounts 始终保留全量计数；
 * - 不修改 state、不产生事件、不改 revision，也不改变任何门禁。
 */
export function buildConverge(
  state: ProjectState,
  target: string,
  options: BuildConvergeOptions,
): ConvergePlan {
  const limit = stageLimitOf(options.stageLimit);
  const review = buildDeliveryReview(state, target, {
    generatedAt: options.generatedAt,
    ...(options.today === undefined ? {} : { today: options.today }),
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });
  const versionId = review.target.id;
  const proof = buildPromiseProof(state, versionId, {
    generatedAt: options.generatedAt,
    limit: PROMISE_PROOF_LIMIT_MAX,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
  });
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  const inquiries = buildInquiries(state, {
    status: 'open',
    generatedAt: options.generatedAt,
    // 每条问询至少一个事件；+1 保证拿到全部未回答问询，而不是默认上限。
    limit: eventCount + 1,
  });
  const subtree = new Set(descendantItemIds(state, versionId));

  const collected: Record<ConvergeStage, ConvergeAction[]> = {
    delivery: [],
    promise: [],
    finding: [],
    inquiry: [],
  };
  // 合并前检查过的来源条目数：finding / inquiry 在版本归属过滤前计数。
  const considered: Record<ConvergeStage, number> = {
    delivery: 0,
    promise: 0,
    finding: 0,
    inquiry: 0,
  };
  const unknowns: ConvergeUnknown[] = [];

  // 交付审查：blocking / warning 已由来源固定排序，这里只搬运。
  for (const entry of [...review.blocking, ...review.warning]) {
    considered.delivery += 1;
    collected.delivery.push(
      actionOf({
        stage: 'delivery',
        code: entry.code,
        refId: entry.entityId,
        severity: entry.severity,
        why: entry.message,
        next: entry.closeHint,
      }),
    );
  }
  if (review.target.progress === null) {
    unknowns.push({
      stage: 'delivery',
      code: 'progress_unknown',
      message: '版本交付进度未知：不按 0 计，也不当作已完成',
      count: 1,
      refs: [versionId],
    });
  }

  // 承诺证明：逐子句 gap 原样搬运；关闭提示复用 promise-proof 的固定常量。
  for (const clause of proof.clauses) {
    const clauseText =
      clause.text.trim().length > 0 ? clause.text : `子句文本未知（${clause.key}）`;
    for (const gap of clause.gaps) {
      considered.promise += 1;
      collected.promise.push(
        actionOf({
          stage: 'promise',
          code: gap.code,
          refId: clause.key,
          severity: gap.severity,
          why: `${clauseText}：${gap.message}`,
          next: PROMISE_PROOF_GAP_CLOSE_HINTS[gap.code],
          refs: gap.refs,
          refsTruncated: gap.truncated,
        }),
      );
    }
  }
  for (const unknown of proof.unknowns) {
    unknowns.push({
      stage: 'promise',
      code: unknown.code,
      message: unknown.message,
      count: unknown.count,
      refs: unknown.refs,
    });
  }

  // 发现：只取仍需处置的未决发现；事项不在版本子树时不属于本版本。
  for (const finding of projectFindings(state)) {
    if (!isOpenFindingActionable(finding)) continue;
    considered.finding += 1;
    if (finding.itemId !== null && !subtree.has(finding.itemId)) continue;
    const item = finding.itemId === null ? undefined : state.items[finding.itemId];
    const itemName =
      item?.name ??
      (finding.itemId === null ? '未知事项（发现未关联事项）' : `未知事项（${finding.itemId}）`);
    const criterion = item?.criteria.find((entry) => entry.id === finding.criterionId);
    const criterionText = criterion?.description ?? `未知条件（${finding.criterionId}）`;
    const reviewRef = finding.reviewId ?? finding.reviewEventId;
    const note = finding.note.length === 0 ? '' : ` · ${finding.note}`;
    collected.finding.push(
      actionOf({
        stage: 'finding',
        code: 'review_finding',
        refId: finding.findingId,
        severity: finding.findingStatus === 'concern' ? 'warning' : 'blocking',
        why:
          `事项「${itemName}」的审查发现（${finding.findingStatus} · ${finding.kind}` +
          ` · 来源审查 ${reviewRef} · revision ${finding.recordedRevision}）：${criterionText}${note}`,
        next: `rdhub finding resolve ${finding.findingId} --resolution <fixed|accepted|deferred|invalid> --reason <原因>`,
        refs: [
          reviewRef,
          finding.criterionId,
          ...(finding.itemId === null ? [] : [finding.itemId]),
        ],
      }),
    );
    if (finding.itemId !== null && item === undefined) {
      unknowns.push({
        stage: 'finding',
        code: 'item_missing',
        message: '发现引用的事项已不存在：保留 findingId，不伪造事项名',
        count: 1,
        refs: [finding.itemId],
      });
    }
  }

  // 问询：未回答，且归属于该版本或属于跨版本范围。
  for (const inquiry of inquiries.entries) {
    considered.inquiry += 1;
    if (!inquiryInVersion(state, inquiry, versionId, subtree)) continue;
    collected.inquiry.push(
      actionOf({
        stage: 'inquiry',
        code: 'inquiry',
        refId: inquiry.id,
        severity: inquiry.blocking ? 'blocking' : 'warning',
        why:
          `问询「${inquiry.question}」范围 ${inquiry.scope}「${inquiryScopeText(state, inquiry)}」` +
          `${inquiry.blocking ? '（阻塞）' : ''}`,
        next: `rdhub inquiry answer ${inquiry.id} --option <n>|--text <回答> --reason <原因>`,
        refs: inquiry.scopeId === null ? [] : [inquiry.scopeId],
      }),
    );
    if (inquiry.staleScope) {
      unknowns.push({
        stage: 'inquiry',
        code: 'scope_stale',
        message: '问询范围实体已删除或不存在：保留原 scopeId，不伪造名称',
        count: 1,
        refs: [inquiry.scopeId ?? inquiry.id],
      });
    }
  }

  // 来源一致：只核对来源投影自己报告的计数；不一致显式记 unknown，不补齐、不猜测。
  const expectSource = (
    stage: ConvergeStage,
    source: string,
    expected: number,
    actual: number,
  ): void => {
    if (expected === actual) return;
    unknowns.push({
      stage,
      code: 'source_count_mismatch',
      message: `${source} 报告 ${expected} 条，实际搬运 ${actual} 条：不补齐、不猜测`,
      count: Math.abs(expected - actual),
      refs: [],
    });
  };
  expectSource('delivery', 'delivery/v1', review.counts.total, considered.delivery);
  expectSource('promise', 'promise-proof/v1', proof.counts.gaps, considered.promise);
  expectSource('inquiry', 'inquiry/v1', inquiries.entries.length, considered.inquiry);

  // 先合并重复来源（保留最严重级别、合并 refs），再截断引用，最后按固定顺序排序。
  const mergedByStage = {} as Record<ConvergeStage, ConvergeAction[]>;
  for (const stage of CONVERGE_STAGES) {
    mergedByStage[stage] = mergeConvergeActions(collected[stage]).sort(compareActions);
  }

  const stages: ConvergeStageView[] = CONVERGE_STAGES.map((stage) => {
    const all = mergedByStage[stage];
    const kept = all.slice(0, limit);
    return {
      stage,
      actions: kept,
      limit,
      total: all.length,
      kept: kept.length,
      truncated: all.length > kept.length,
      sourceTruncated:
        stage === 'promise' ? proof.truncated : stage === 'inquiry' ? inquiries.truncated : false,
      sourceConsidered: considered[stage],
      sourceTotal: collected[stage].length,
    };
  });

  // 全量统计取截断前：counts 只统计保留动作，fullCounts 保留合并后的全量。
  const fullCounts: ConvergeCounts = { blocking: 0, warning: 0, total: 0 };
  for (const stage of CONVERGE_STAGES) {
    for (const action of mergedByStage[stage]) {
      fullCounts.total += 1;
      if (action.severity === 'blocking') fullCounts.blocking += 1;
      else fullCounts.warning += 1;
    }
  }

  const actions = stages.flatMap((stage) => stage.actions);
  const counts: ConvergeCounts = { blocking: 0, warning: 0, total: actions.length };
  for (const action of actions) {
    if (action.severity === 'blocking') counts.blocking += 1;
    else counts.warning += 1;
  }

  return {
    schemaVersion: CONVERGE_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    version: {
      id: versionId,
      name: review.target.name,
      status: review.target.status,
      expectation: review.target.expectation,
      progress: review.target.progress,
    },
    empty: stages.every((stage) => stage.total === 0),
    stages,
    counts,
    fullCounts,
    unknowns,
    truncated:
      stages.some((stage) => stage.truncated || stage.sourceTruncated) ||
      actions.some((action) => action.refsTruncated),
  };
}

// ---------------------------------------------------------------------------
// converge-draft/v1：可填写草案 → 固定白名单校验 → 一条 record_proposal
// ---------------------------------------------------------------------------

/** 收敛草案协议版本；字段一旦发布就向后兼容，只能新增。 */
export const CONVERGE_DRAFT_SCHEMA_VERSION = 'converge-draft/v1' as const;

/**
 * 草案允许携带的命令类型：固定白名单。
 *
 * 只收录 converge 各阶段关闭提示里出现过的非破坏性写入：
 * 处置发现、回答问询、记录对账 / 范围决定、记录审查 / 体验 / 风险处置。
 * 永不包含 complete_node / cancel_node / delete_node / change_status（状态流转）、
 * record_delivery（交付裁决）或任何提案裁决 / 应用命令。
 */
export const CONVERGE_DRAFT_COMMAND_TYPES = [
  'resolve_finding',
  'answer_inquiry',
  'record_alignment',
  'record_scope_change',
  'record_review',
  'record_experience',
  'record_risk_disposition',
] as const;

export type ConvergeDraftCommandType = (typeof CONVERGE_DRAFT_COMMAND_TYPES)[number];

const CONVERGE_DRAFT_COMMAND_TYPE_SET: ReadonlySet<string> = new Set(
  CONVERGE_DRAFT_COMMAND_TYPES,
);

/** 草案明确禁止的命令类型；即使以后扩展白名单也不能加入。 */
export const CONVERGE_DRAFT_FORBIDDEN_COMMAND_TYPES = [
  'complete_node',
  'cancel_node',
  'delete_node',
  'change_status',
  'record_delivery',
  'record_proposal',
  'resolve_proposal',
] as const;

/**
 * 草案里的一条动作。
 *
 * 字段固定为七个：
 * - stage / code / refId / severity / refs 原样来自 converge/v1 的来源条目；
 * - command 是结构化命令，必须属于固定白名单；占位符模板永不进入这里；
 * - todo 是没有 command 时的原因 / 待办（有 command 时应为 null）。
 */
export interface ConvergeDraftEntry {
  stage: ConvergeStage;
  code: string;
  refId: string;
  severity: ConvergeSeverity;
  command: Command | null;
  todo: string | null;
  refs: string[];
}

/** 每个阶段的来源计数；由 entries 计算，不信任手写值。 */
export interface ConvergeDraftStageCount {
  stage: ConvergeStage;
  total: number;
  withCommand: number;
  todo: number;
}

/**
 * 可填写草案 converge-draft/v1。
 *
 * baseRevision 是生成时的项目 revision：propose 时必须与当前 revision 一致，
 * 否则报 stale_draft 阻断。version 是版本引用（id 或唯一名称）。
 */
export interface ConvergeDraft {
  schemaVersion: typeof CONVERGE_DRAFT_SCHEMA_VERSION;
  generatedAt: string | null;
  projectId: string | null;
  baseRevision: number;
  version: string;
  entries: ConvergeDraftEntry[];
  proposalId?: string;
  planId?: string;
}

const CONVERGE_DRAFT_FIELDS = [
  'schemaVersion',
  'generatedAt',
  'projectId',
  'baseRevision',
  'version',
  'entries',
  'proposalId',
  'planId',
] as const;

const CONVERGE_DRAFT_ENTRY_FIELDS = [
  'stage',
  'code',
  'refId',
  'severity',
  'command',
  'todo',
  'refs',
] as const;

/** 固定文本上限：来源 code / 引用 id 都很短，超长即视为手写错误。 */
const CONVERGE_DRAFT_REF_LIMIT = 500;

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

function requiredDraftText(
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

function optionalDraftText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined || record[key] === null) return undefined;
  return requiredDraftText(record, key, field, limit);
}

function parseDraftStage(value: unknown, field: string): ConvergeStage {
  if (typeof value !== 'string' || !CONVERGE_STAGES.includes(value as ConvergeStage)) {
    throw invalid(`${field} 必须是 ${CONVERGE_STAGES.join(' / ')}：${String(value)}`, {
      field,
      stage: value,
    });
  }
  return value as ConvergeStage;
}

function parseDraftSeverity(value: unknown, field: string): ConvergeSeverity {
  if (value !== 'blocking' && value !== 'warning') {
    throw invalid(`${field} 必须是 blocking / warning：${String(value)}`, {
      field,
      severity: value,
    });
  }
  return value;
}

/** 命令必须是带 type 的对象；类型是否在白名单由 check 报告，结构错误在这里 Fail Fast。 */
function parseDraftCommand(value: unknown, field: string): Command | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    throw invalid(
      value.includes('<') && value.includes('>')
        ? `${field} 不能是占位符模板：${value}`
        : `${field} 必须是结构化命令对象，不能是字符串：${value}`,
      { field },
    );
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是命令对象或 null`, { field });
  }
  const record = value as Record<string, unknown>;
  if (typeof record['type'] !== 'string' || record['type'].trim().length === 0) {
    throw invalid(`${field}.type 必须是字符串`, { field });
  }
  return value as Command;
}

function parseDraftRefs(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalid(`${field} 必须是数组`, { field });
  }
  const refs: string[] = [];
  for (const [index, raw] of value.entries()) {
    if (typeof raw !== 'string') {
      throw invalid(`${field}[${index}] 必须是字符串`, { field, index });
    }
    const text = raw.trim();
    if (text.length === 0) {
      throw invalid(`${field}[${index}] 不能为空`, { field, index });
    }
    if (text.length > CONVERGE_DRAFT_REF_LIMIT) {
      throw invalid(`${field}[${index}] 不能超过 ${CONVERGE_DRAFT_REF_LIMIT} 字`, {
        field,
        index,
        length: text.length,
      });
    }
    if (!refs.includes(text)) refs.push(text);
  }
  return refs;
}

function parseConvergeDraftEntry(value: unknown, index: number): ConvergeDraftEntry {
  const field = `entries[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, CONVERGE_DRAFT_ENTRY_FIELDS, field);
  const stage = parseDraftStage(record['stage'], `${field}.stage`);
  const code = requiredDraftText(record, 'code', `${field}.code`, CONVERGE_DRAFT_REF_LIMIT);
  const refId = requiredDraftText(record, 'refId', `${field}.refId`, CONVERGE_DRAFT_REF_LIMIT);
  const severity = parseDraftSeverity(record['severity'], `${field}.severity`);
  const command = parseDraftCommand(record['command'], `${field}.command`);
  const todo = optionalDraftText(record, 'todo', `${field}.todo`, 2000) ?? null;
  if (command === null && todo === null) {
    throw invalid(`${field} 必须给出 command 或 todo（至少一个）`, { field });
  }
  const refs = parseDraftRefs(record['refs'], `${field}.refs`);
  return { stage, code, refId, severity, command, todo, refs };
}

/**
 * 解析 converge-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度校验；baseRevision、版本身份、命令白名单与预演
 * 由 checkConvergeDraft / compileConvergeDraft 负责。
 */
export function parseConvergeDraft(value: unknown): ConvergeDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, CONVERGE_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== CONVERGE_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${CONVERGE_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const baseRevision = record['baseRevision'];
  if (
    typeof baseRevision !== 'number' ||
    !Number.isInteger(baseRevision) ||
    baseRevision < 0
  ) {
    throw invalid('baseRevision 必须是非负整数', { field: 'baseRevision', value: baseRevision });
  }
  const version = requiredDraftText(record, 'version', 'version', 200);
  const entriesRaw = record['entries'];
  if (!Array.isArray(entriesRaw)) {
    throw invalid('entries 必须是数组', { field: 'entries' });
  }
  const entries = entriesRaw.map(parseConvergeDraftEntry);

  const generatedAt = optionalDraftText(record, 'generatedAt', 'generatedAt', 100);
  const projectId = optionalDraftText(record, 'projectId', 'projectId', 200);
  const proposalId = optionalDraftText(record, 'proposalId', 'proposalId', 128);
  const planId = optionalDraftText(record, 'planId', 'planId', 128);

  return {
    schemaVersion: CONVERGE_DRAFT_SCHEMA_VERSION,
    generatedAt: generatedAt ?? null,
    projectId: projectId ?? null,
    baseRevision,
    version,
    entries,
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
  };
}

/** 按阶段统计来源条目；顺序固定为 CONVERGE_STAGES。 */
export function convergeDraftStageCounts(
  entries: readonly ConvergeDraftEntry[],
): ConvergeDraftStageCount[] {
  return CONVERGE_STAGES.map((stage) => {
    const own = entries.filter((entry) => entry.stage === stage);
    const withCommand = own.filter((entry) => entry.command !== null).length;
    return {
      stage,
      total: own.length,
      withCommand,
      todo: own.length - withCommand,
    };
  });
}

/**
 * 构建 converge-draft/v1：把 converge/v1 的每条动作原样搬进草案。
 *
 * converge/v1 的 command 是给人读的 CLI 模板字符串，不是结构化命令；
 * 因此模板一律不进入 command，而是保留在 todo 里等人补全。
 * 纯函数：同一 revision / generatedAt 输出完全一致，不写 state、不产生事件。
 */
export function buildConvergeDraft(
  state: ProjectState,
  target: string,
  options: BuildConvergeOptions,
): ConvergeDraft {
  const plan = buildConverge(state, target, options);
  const entries: ConvergeDraftEntry[] = [];
  for (const stage of plan.stages) {
    for (const action of stage.actions) {
      entries.push({
        stage: action.stage,
        code: action.code,
        refId: action.refId,
        severity: action.severity,
        command: null,
        todo:
          action.command === null
            ? action.todo ?? '来源没有给出关闭方式'
            : `待补全参数后填写 command（模板不直接执行）：${action.command}`,
        refs: [...action.refs],
      });
    }
  }
  return {
    schemaVersion: CONVERGE_DRAFT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: plan.revision,
    version: plan.version.id,
    entries,
  };
}

/**
 * 草案校验发现；stale_draft 永远是 blocking。
 *
 * stale_source 只表示条目来源已过期（不再是当前计划里的来源或严重度已变），
 * 固定为 warning：只提醒复核，不新增门禁。
 */
export type ConvergeDraftFindingCode =
  | 'invalid_draft'
  | 'stale_draft'
  | 'stale_source'
  | 'project_mismatch'
  | 'unknown_version'
  | 'command_not_allowed'
  | 'placeholder_command'
  | 'todo_ignored'
  | 'too_many_commands'
  | 'no_commands';

export interface ConvergeDraftFinding {
  code: ConvergeDraftFindingCode;
  severity: 'blocking' | 'warning';
  message: string;
  entryIndex: number | null;
}

export interface ConvergeDraftCheck {
  /** 没有 blocking 时为 true；warning 不阻止。 */
  ok: boolean;
  blocking: number;
  warning: number;
  findings: ConvergeDraftFinding[];
  /** 结构合法时的解析结果；结构非法时为 null。 */
  draft: ConvergeDraft | null;
  /** 按阶段重算的来源计数。 */
  stageCounts: ConvergeDraftStageCount[];
  /** 草案里带命令的条目数（未预演）。 */
  commandCount: number;
}

/** 版本引用：id 优先；否则按未删除版本里的唯一名称。 */
function resolveConvergeDraftVersion(state: ProjectState, ref: string): VersionRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw invalid('版本引用不能为空', {});
  }
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, {
      versionId: target,
      deleted: true,
    });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
  }
  return matches[0]!;
}

/** 深度优先找第一处占位符（`<...>`）；只报告，不改命令。 */
function placeholderPath(value: unknown, path: string): string | null {
  if (typeof value === 'string') {
    return /<[^<>]+>/.test(value) ? path || '(字符串)' : null;
  }
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      const found = placeholderPath(entry, `${path}[${index}]`);
      if (found !== null) return found;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const found = placeholderPath(entry, path.length === 0 ? key : `${path}.${key}`);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * 校验 converge-draft/v1：结构、baseRevision、版本引用与命令白名单。
 *
 * - 结构错误收口为一条 blocking invalid_draft（不抛出半截结果）；
 * - baseRevision 与当前 revision 不一致：blocking stale_draft；
 * - 基线仍是当前 revision 时，逐条核对来源是否还在当前收敛计划：
 *   来源消失或严重度已变只记 warning stale_source，不静默套用旧判断，也不阻断；
 *   投影被截断时无法证明来源缺失，保守跳过核对；
 * - 命令类型必须在固定白名单内；占位符模板永远不是可执行命令；
 * - 只读：不修改 state、不产生事件、不改 revision。
 */
export function checkConvergeDraft(state: ProjectState, value: unknown): ConvergeDraftCheck {
  let draft: ConvergeDraft;
  try {
    draft = parseConvergeDraft(value);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    return {
      ok: false,
      blocking: 1,
      warning: 0,
      findings: [
        {
          code: 'invalid_draft',
          severity: 'blocking',
          message: error.message,
          entryIndex: null,
        },
      ],
      draft: null,
      stageCounts: convergeDraftStageCounts([]),
      commandCount: 0,
    };
  }

  const findings: ConvergeDraftFinding[] = [];
  const push = (
    code: ConvergeDraftFindingCode,
    severity: 'blocking' | 'warning',
    message: string,
    entryIndex: number | null = null,
  ): void => {
    findings.push({ code, severity, message, entryIndex });
  };

  if (draft.baseRevision !== state.project.revision) {
    push(
      'stale_draft',
      'blocking',
      `草案基于 revision ${draft.baseRevision}，当前 revision ${state.project.revision}：` +
        '草案已过期，请重新运行 rdhub converge draft <版本>',
    );
  }
  if (draft.projectId !== null && draft.projectId !== state.project.id) {
    push(
      'project_mismatch',
      'blocking',
      `草案属于项目 ${draft.projectId}，当前项目是 ${state.project.id}：不能跨项目提案`,
    );
  }
  let resolvedVersion: VersionRecord | null = null;
  try {
    resolvedVersion = resolveConvergeDraftVersion(state, draft.version);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    push('unknown_version', 'blocking', `目标版本无法解析：${draft.version}（${error.message}）`);
  }

  // 来源时效：基线过期已经是 blocking，不再重复来源比对；
  // 只有基线、项目都一致时才比较，避免把跨项目 / 旧草案的条目全部误报。
  if (
    resolvedVersion !== null &&
    draft.baseRevision === state.project.revision &&
    (draft.projectId === null || draft.projectId === state.project.id)
  ) {
    const plan = buildConverge(state, resolvedVersion.id, {
      generatedAt: state.project.updatedAt,
      stageLimit: CONVERGE_STAGE_LIMIT_MAX,
    });
    // 阶段被截断时无法证明来源缺失：保守跳过，不误报 stale_source。
    const complete = plan.stages.every((stage) => !stage.truncated && !stage.sourceTruncated);
    if (complete) {
      const current = new Map<string, ConvergeAction>();
      for (const stage of plan.stages) {
        for (const action of stage.actions) current.set(actionKey(action), action);
      }
      const reported = new Set<string>();
      for (const [index, entry] of draft.entries.entries()) {
        const key = `${entry.stage}\u0000${entry.code}\u0000${entry.refId}`;
        if (reported.has(key)) continue;
        const source = current.get(key);
        if (source !== undefined && source.severity === entry.severity) continue;
        reported.add(key);
        push(
          'stale_source',
          'warning',
          source === undefined
            ? `第 ${index + 1} 条来源已不在当前收敛计划（revision ${state.project.revision}）：` +
              `${entry.stage}/${entry.code}/${entry.refId}；不静默套用旧判断，请重新生成草案或确认后删除`
            : `第 ${index + 1} 条来源严重度已变化：${entry.severity} → ${source.severity}；` +
              '不静默套用旧判断，请重新生成草案',
          index,
        );
      }
    }
  }

  let commandCount = 0;
  for (const [index, entry] of draft.entries.entries()) {
    if (entry.command === null) continue;
    commandCount += 1;
    const type = entry.command.type;
    if (!CONVERGE_DRAFT_COMMAND_TYPE_SET.has(type)) {
      push(
        'command_not_allowed',
        'blocking',
        `第 ${index + 1} 条命令类型不在收敛草案白名单：${type}（可用：${CONVERGE_DRAFT_COMMAND_TYPES.join(' / ')}）`,
        index,
      );
    } else {
      const placeholder = placeholderPath(entry.command, 'command');
      if (placeholder !== null) {
        push(
          'placeholder_command',
          'blocking',
          `第 ${index + 1} 条命令仍含占位符：${placeholder}（先补全再提案）`,
          index,
        );
      }
    }
    if (entry.todo !== null) {
      push(
        'todo_ignored',
        'warning',
        `第 ${index + 1} 条同时有 command 与 todo：以 command 为准，todo 不进入提案`,
        index,
      );
    }
  }
  if (commandCount > PROPOSAL_COMMAND_LIMIT) {
    push(
      'too_many_commands',
      'blocking',
      `草案带 ${commandCount} 条命令，超过提案上限 ${PROPOSAL_COMMAND_LIMIT} 条：请拆分或删减`,
    );
  }
  if (commandCount === 0) {
    push('no_commands', 'warning', '草案没有可执行命令：全部条目都是 TODO，不会写提案');
  }

  const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
  const warning = findings.length - blocking;
  return {
    ok: blocking === 0,
    blocking,
    warning,
    findings,
    draft,
    stageCounts: convergeDraftStageCounts(draft.entries),
    commandCount,
  };
}

/** 一条没有进入提案的草案条目；原因永远显式保留。 */
export interface ConvergeSkippedEntry {
  entryIndex: number;
  stage: ConvergeStage;
  code: string;
  refId: string;
  reasonCode: 'todo' | 'simulate_failed' | 'command_limit';
  reason: string;
}

export interface CompileConvergeDraftOptions {
  /** 草案没有 proposalId 时使用；都没有时用确定性 id。 */
  proposalId?: string;
}

export interface CompileConvergeDraftSuccess {
  ok: true;
  proposalId: string;
  planId: string;
  baselineRevision: number;
  version: { id: string; name: string };
  /** 纳入提案的命令条数（≤ PROPOSAL_COMMAND_LIMIT）。 */
  included: number;
  /** 没有进入提案的条目，按草案顺序。 */
  skipped: ConvergeSkippedEntry[];
  /** 草案来源按阶段的计数。 */
  stageCounts: ConvergeDraftStageCount[];
  /** 固定格式的提案 reason。 */
  reason: string;
  /** 唯一要落库的命令：record_proposal。 */
  command: Extract<Command, { type: 'record_proposal' }>;
  /** command 内嵌的命令，顺序与草案一致。 */
  commands: Command[];
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
  diff: ProposalDiffSummary;
}

export interface CompileConvergeDraftFailure {
  ok: false;
  code: 'blocked' | 'no_executable_commands' | 'plan_blocked';
  message: string;
  proposalId: string | null;
  planId: string | null;
  baselineRevision: number | null;
  version: { id: string; name: string } | null;
  included: 0;
  skipped: ConvergeSkippedEntry[];
  stageCounts: ConvergeDraftStageCount[];
  findings: ConvergeDraftFinding[];
  planFindings: PlanCheckFinding[];
  blocking: number;
  warning: number;
}

export type CompileConvergeDraftResult =
  | CompileConvergeDraftSuccess
  | CompileConvergeDraftFailure;

/** 提案 reason：版本、纳入 / 跳过条数、各阶段来源计数，并固定写明草案不是裁决。 */
function convergeProposalReason(
  version: VersionRecord,
  included: number,
  skipped: number,
  stageCounts: readonly ConvergeDraftStageCount[],
): string {
  const name = version.name.length > 120 ? `${version.name.slice(0, 120)}…` : version.name;
  const stages = stageCounts.map((count) => `${count.stage} ${count.total}`).join(' / ');
  return (
    `草案不是裁决：版本 ${name}（${version.id}）；纳入 ${included} / 跳过 ${skipped}；` +
    `来源 ${stages}。批准与应用仍由人完成。`
  );
}

/**
 * 把 converge-draft/v1 编译成一条 record_proposal。
 *
 * 顺序：
 * 1. checkConvergeDraft：结构与 baseRevision（过期即 stale_draft 阻断）；
 * 2. 逐条命令 simulatePlan：失败条目降级为 TODO 并记录原因，不静默丢弃；
 * 3. 至少一条可执行命令才继续；超过 PROPOSAL_COMMAND_LIMIT 的条目显式跳过；
 * 4. buildRecordProposalCommand：只构造 record_proposal，不批准、不应用。
 *
 * 纯函数：预演都在副本上完成，不修改 state、不写事件、不改 revision。
 */
export function compileConvergeDraft(
  state: ProjectState,
  value: unknown,
  context: CommandContext,
  options: CompileConvergeDraftOptions = {},
): CompileConvergeDraftResult {
  const check = checkConvergeDraft(state, value);
  const draft = check.draft;
  if (draft === null || !check.ok) {
    return {
      ok: false,
      code: 'blocked',
      message:
        draft === null
          ? '草案结构非法：未生成提案'
          : `草案校验未通过：${check.blocking} 个 blocking / ${check.warning} 个 warning`,
      proposalId: null,
      planId: null,
      baselineRevision: draft?.baseRevision ?? null,
      version: null,
      included: 0,
      skipped: [],
      stageCounts: check.stageCounts,
      findings: check.findings,
      planFindings: [],
      blocking: check.blocking,
      warning: check.warning,
    };
  }

  const version = resolveConvergeDraftVersion(state, draft.version);
  const proposalId = (
    draft.proposalId ??
    options.proposalId ??
    `converge:${version.id}:${draft.baseRevision}`
  ).trim();
  const planId = draft.planId ?? proposalId;
  const stageCounts = check.stageCounts;

  const kept: Command[] = [];
  const skipped: ConvergeSkippedEntry[] = [];
  let simulatedState = state;
  for (const [index, entry] of draft.entries.entries()) {
    if (entry.command === null) {
      skipped.push({
        entryIndex: index,
        stage: entry.stage,
        code: entry.code,
        refId: entry.refId,
        reasonCode: 'todo',
        reason: entry.todo ?? '草案没有给出命令',
      });
      continue;
    }
    if (kept.length >= PROPOSAL_COMMAND_LIMIT) {
      skipped.push({
        entryIndex: index,
        stage: entry.stage,
        code: entry.code,
        refId: entry.refId,
        reasonCode: 'command_limit',
        reason: `超出提案命令上限 ${PROPOSAL_COMMAND_LIMIT} 条：未纳入`,
      });
      continue;
    }
    // 逐条预演：不携带 plan，避免第一条模拟事件被当成「计划已应用」。
    const simulation = simulatePlan(simulatedState, [entry.command], {
      ...context,
      plan: null,
    });
    if (!simulation.ok) {
      const failure = simulation.failure!;
      skipped.push({
        entryIndex: index,
        stage: entry.stage,
        code: entry.code,
        refId: entry.refId,
        reasonCode: 'simulate_failed',
        reason: `${failure.code}：${failure.message}`,
      });
      continue;
    }
    simulatedState = simulation.state;
    kept.push(entry.command);
  }

  if (kept.length === 0) {
    return {
      ok: false,
      code: 'no_executable_commands',
      message: `没有可执行命令：${skipped.length} 条全部为 TODO 或预演失败，不写提案`,
      proposalId,
      planId,
      baselineRevision: draft.baseRevision,
      version: { id: version.id, name: version.name },
      included: 0,
      skipped,
      stageCounts,
      findings: check.findings,
      planFindings: [],
      blocking: 0,
      warning: check.warning,
    };
  }

  const reason = convergeProposalReason(version, kept.length, skipped.length, stageCounts);
  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason,
      commands: kept,
      expectedRevision: draft.baseRevision,
    },
    context,
  );
  if (!built.ok) {
    return {
      ok: false,
      code: 'plan_blocked',
      message: `提案预检未通过：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      version: { id: version.id, name: version.name },
      included: 0,
      skipped,
      stageCounts,
      findings: check.findings,
      planFindings: built.findings,
      blocking: built.blocking,
      warning: built.warning,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    version: { id: version.id, name: version.name },
    included: kept.length,
    skipped,
    stageCounts,
    reason,
    command: built.command,
    commands: kept,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    diff: built.diff,
  };
}
