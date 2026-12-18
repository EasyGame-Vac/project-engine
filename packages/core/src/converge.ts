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
 */
import type { BriefVersionQa } from './brief.js';
import { buildDeliveryReview } from './delivery-review.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { isOpenFindingActionable, projectFindings } from './findings.js';
import { descendantItemIds } from './graph.js';
import { buildInquiries, type InquiryEntry } from './inquiry.js';
import {
  PROMISE_PROOF_GAP_CLOSE_HINTS,
  PROMISE_PROOF_LIMIT_MAX,
  buildPromiseProof,
} from './promise-proof.js';
import type { LifecycleStatus, ProjectState } from './types.js';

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
  /** 来源给出的补充引用，按来源顺序去重。 */
  refs: string[];
  /** refs 是否被来源截断（只标记，不补造）。 */
  refsTruncated: boolean;
}

/** 一个固定阶段的投影结果；total 是截断前的完整数量。 */
export interface ConvergeStageView {
  stage: ConvergeStage;
  actions: ConvergeAction[];
  limit: number;
  total: number;
  kept: number;
  /** 本阶段动作被 limit 截断。 */
  truncated: boolean;
  /** 来源自身已截断（例如承诺证明只返回前 N 条子句）。 */
  sourceTruncated: boolean;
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
  return {
    stage: input.stage,
    code: input.code,
    refId: input.refId,
    severity: input.severity,
    why: input.why,
    next,
    command,
    todo: command !== null ? null : next.length > 0 ? next : '来源没有给出关闭方式',
    refs: [...new Set((input.refs ?? []).filter((ref) => ref.length > 0))],
    refsTruncated: input.refsTruncated ?? false,
  };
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
 * - 每阶段固定顺序后再按严重度 / code / 引用稳定排序，最后按 stageLimit 截断；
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
  const unknowns: ConvergeUnknown[] = [];

  // 交付审查：blocking / warning 已由来源固定排序，这里只搬运。
  for (const entry of [...review.blocking, ...review.warning]) {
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

  const stages: ConvergeStageView[] = CONVERGE_STAGES.map((stage) => {
    const all = collected[stage].sort(compareActions);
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
    };
  });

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
    unknowns,
    truncated:
      stages.some((stage) => stage.truncated || stage.sourceTruncated) ||
      actions.some((action) => action.refsTruncated),
  };
}
