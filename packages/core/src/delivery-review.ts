import { buildChallenge } from './challenge.js';
import type { BriefVersionTarget, BuildWorkBriefOptions } from './brief.js';
import { changesForItem } from './changes.js';
import { buildCompletionPolicy } from './completion-policy.js';
import { latestDeliveryDecision } from './delivery.js';
import { buildExperienceContext } from './experience.js';
import { projectFindings, type FindingRecord } from './findings.js';
import { descendantItemIds } from './graph.js';
import { buildMissionBoard, type MissionFindingCode } from './mission.js';
import { projectProposals } from './proposal.js';
import { buildPromiseProof } from './promise-proof.js';
import { requirementEntriesOfVersion } from './requirement.js';
import { projectReviews, type ReviewRecord } from './review.js';
import {
  currentRiskDisposition,
  riskDispositionLabel,
  riskToday,
} from './risk.js';
import {
  RISK_ITEM_TYPE,
  type DeliveryDecision,
  type ItemRecord,
  type LifecycleStatus,
  type ProjectState,
  type ProposalRecord,
} from './types.js';
import { buildVerification, verificationSummaryFor } from './verification.js';

// 裁决协议与交付审查同属公开交付面：index 只导出 delivery-review，这里一并转发。
export * from './delivery.js';

/**
 * 交付审查协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件，同一 revision 输出稳定。
 */
export const DELIVERY_SCHEMA_VERSION = 'delivery/v1' as const;

export type DeliverySeverity = 'blocking' | 'warning';

/**
 * 交付级固定规则。
 *
 * 顺序即同一严重度下的输出顺序；任务台发现永远排在交付级规则之前，
 * 因为前者已经由 mission 固定排序，这里只消费，不重判。
 */
export type DeliveryRuleCode =
  | 'unfinished_items'
  | 'unfinished_goals'
  | 'proposal_pending'
  | 'proposal_approved'
  | 'risk_disposed'
  | 'version_status'
  | 'completed_item_no_independent_approval'
  | 'completed_item_change_after_review'
  | 'completed_item_open_finding'
  | 'completed_item_refuted_challenge'
  | 'completed_item_verification_refuted'
  | 'completed_item_verification_self_only'
  | 'completed_item_verification_stale'
  | 'experience_missing'
  | 'experience_failed'
  | 'experience_unknown'
  | 'promise_clause_unproven'
  | 'requirement_missing'
  | 'requirement_assumption_open'
  | 'completion_policy_unmet';

export const DELIVERY_RULE_CODES: readonly DeliveryRuleCode[] = [
  'unfinished_items',
  'unfinished_goals',
  'proposal_pending',
  'proposal_approved',
  'risk_disposed',
  'completed_item_no_independent_approval',
  'completed_item_change_after_review',
  'completed_item_open_finding',
  'completed_item_refuted_challenge',
  'completed_item_verification_refuted',
  'completed_item_verification_self_only',
  'completed_item_verification_stale',
  'experience_missing',
  'experience_failed',
  'experience_unknown',
  'promise_clause_unproven',
  'requirement_missing',
  'requirement_assumption_open',
  'completion_policy_unmet',
  'version_status',
];

/** 条目编码：任务台发现沿用原 code，交付级规则使用独立命名。 */
export type DeliveryEntryCode = MissionFindingCode | DeliveryRuleCode;

/** 条目来源：mission 原样消费，delivery 由本模块的固定规则产生。 */
export type DeliveryEntrySource = 'mission' | 'delivery';

/**
 * 一条交付审查条目。
 *
 * 与任务台发现一样是可解释提醒，不是领域不变量：不阻止任何命令、不改变事实状态。
 * 每条都必须说明缺了什么，并给出关闭命令或操作。
 */
export interface DeliveryEntry {
  code: DeliveryEntryCode;
  severity: DeliverySeverity;
  source: DeliveryEntrySource;
  /** 人读说明：哪条规则、缺了什么。 */
  message: string;
  /** 需要处理或复核的实体 id（版本、目标、事项、提案、风险、Q&A、验收条件）。 */
  entityId: string;
  /** 关闭方式：可执行命令或明确操作。 */
  closeHint: string;
}

/** 被审查版本的关键事实；未知进度保持 null，绝不按 0 兜底。 */
export interface DeliveryTarget {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 当前版本预期；未定义时为 null。 */
  expectation: string | null;
  /** 版本交付进度；未知时为 null。 */
  progress: number | null;
}

/** 完成度说明：ready 时 reasons 为空数组。 */
export interface DeliveryCompletion {
  /** 为什么还不能交付：blocking 条目的说明，按固定顺序；不重复 warning。 */
  reasons: string[];
}

export interface DeliveryCounts {
  blocking: number;
  warning: number;
  total: number;
}

/**
 * 最新交付裁决摘要：只读，字段只增不改。
 *
 * current 用裁决事件自身的 revision 判断（与提案的 projectRevision 同口径）：
 * 记录裁决本身会让 revision +1，不能拿 reviewedRevision 直接和当前 revision 比较。
 */
export interface DeliveryDecisionView {
  deliveryId: string | null;
  decision: DeliveryDecision | null;
  reason: string | null;
  /** 记录时被审查的 revision。 */
  reviewedRevision: number | null;
  blocking: number | null;
  warning: number | null;
  /** 记录时的 blocking 键（findingKeys 的 blocking 前缀）。 */
  blockingKeys: string[];
  /** 是否仍对应当前 revision。 */
  current: boolean;
  /** current 的反面：true 表示裁决已过期，只能作为历史事实参考。 */
  stale: boolean;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
}

/**
 * 交付审查：版本能不能交付的统一、可解释、端到端可见的最小形态。
 *
 * blocking 全部为空才是 ready（warning 不阻断，但需要复核）。
 * 不新增存储：全部来自任务台合同、事件流与调用方注入的 Q&A。
 */
export interface DeliveryReview {
  schemaVersion: typeof DELIVERY_SCHEMA_VERSION;
  /** 由调用方注入；CLI 注入 state.project.updatedAt，同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  target: DeliveryTarget;
  ready: boolean;
  /** 阻断交付的条目，固定排序。 */
  blocking: DeliveryEntry[];
  /** 不阻断但需复核的条目，固定排序。 */
  warning: DeliveryEntry[];
  counts: DeliveryCounts;
  completion: DeliveryCompletion;
  /** 最新交付裁决；从未记录为 null。 */
  decision: DeliveryDecisionView | null;
}

interface RankedEntry {
  entry: DeliveryEntry;
  /** 任务台发现用原下标；交付级规则用 1000 + 规则下标。 */
  rank: number;
}

const SEVERITY_RANK: Record<DeliverySeverity, number> = {
  blocking: 0,
  warning: 1,
};

/** 固定排序：blocking 在前，再按来源顺序（mission 原顺序 → 交付级规则顺序），最后按实体。 */
function compareRanked(a: RankedEntry, b: RankedEntry): number {
  return (
    SEVERITY_RANK[a.entry.severity] - SEVERITY_RANK[b.entry.severity] ||
    a.rank - b.rank ||
    a.entry.entityId.localeCompare(b.entry.entityId) ||
    a.entry.message.localeCompare(b.entry.message)
  );
}

/** 未完成事项汇总里最多列出的名称数；完整清单交给 mission。 */
const UNFINISHED_ITEM_NAMES_LIMIT = 5;

/** 承诺未证明汇总里最多列出的子句 key 数；明细交给 rdhub proof。 */
const PROMISE_UNPROVEN_KEY_LIMIT = 5;

function percentText(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/**
 * 已完成事项仍需看见的未处置发现：status 为 fail / blocked，或 kind 为 counterexample。
 *
 * concern 与 pass 不进入交付提醒，避免把「有保留」当成必须处置的反例。
 */
function isCompletedItemOpenFinding(finding: FindingRecord): boolean {
  return (
    finding.status === 'open' &&
    (finding.findingStatus === 'fail' ||
      finding.findingStatus === 'blocked' ||
      finding.kind === 'counterexample')
  );
}

/** 版本状态规则：只在状态会影响交付判断时产生条目，进行中 / 验收中保持安静。 */
function versionStatusEntry(
  version: BriefVersionTarget,
  hasBlocking: boolean,
): DeliveryEntry | null {
  const base = {
    code: 'version_status' as const,
    source: 'delivery' as const,
    entityId: version.id,
  };
  switch (version.status) {
    case 'cancelled':
      return {
        ...base,
        severity: 'blocking',
        message: `版本「${version.name}」已取消：不能作为交付版本`,
        closeHint: '已取消版本不可重新打开；如仍需交付请新建版本',
      };
    case 'draft':
    case 'not_started':
      return {
        ...base,
        severity: 'blocking',
        message: `版本「${version.name}」尚未开始（${version.status}）：交付审查没有可交付的工作事实`,
        closeHint: `rdhub status ${version.name} in_progress 后继续推进；rdhub mission ${version.name} 查看缺口`,
      };
    case 'paused':
      return {
        ...base,
        severity: 'warning',
        message: `版本「${version.name}」已暂停：审查只覆盖暂停前的事实`,
        closeHint: `恢复后重新审查：rdhub status ${version.name} in_progress`,
      };
    case 'completed':
      if (!hasBlocking) return null;
      return {
        ...base,
        severity: 'blocking',
        message: `版本「${version.name}」已标记完成，但仍有阻塞条目：完成状态与实际交付不一致`,
        closeHint: `处理阻塞后重新审查；必要时 rdhub reopen ${version.name} 撤回完成`,
      };
    default:
      return null;
  }
}

/** 提案命令中引用实体 id 的结构化字段；不扫描 metadata 与任意文本。 */
const PROPOSAL_SCOPE_KEYS: ReadonlySet<string> = new Set([
  'nodeId',
  'parentId',
  'newParentId',
  'goalId',
  'parentGoalId',
  'versionId',
  'systemId',
  'fromSystemId',
  'toSystemId',
  'prerequisiteId',
  'dependentId',
  'itemId',
  'itemIds',
]);

interface ProposalScopeScan {
  ids: string[];
  /** 命令显式写成 versionId: null（改成长期目标）：明确项目级，不再按其它引用猜版本。 */
  explicitProject: boolean;
}

function scanProposalScope(value: unknown, out: ProposalScopeScan): void {
  if (Array.isArray(value)) {
    for (const entry of value) scanProposalScope(entry, out);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'metadata') continue;
    if (PROPOSAL_SCOPE_KEYS.has(key)) {
      if (typeof entry === 'string' && entry.length > 0) {
        out.ids.push(entry);
      } else if (Array.isArray(entry)) {
        for (const item of entry) {
          if (typeof item === 'string' && item.length > 0) out.ids.push(item);
        }
      } else if (key === 'versionId' && entry === null) {
        out.explicitProject = true;
      }
      continue;
    }
    if (entry !== null && typeof entry === 'object') scanProposalScope(entry, out);
  }
}

/**
 * 提案是否落在版本范围内：命令的结构化引用命中版本范围。
 *
 * 与判断队列同一保守口径：显式项目级（versionId: null）或没有任何引用时不算版本内，
 * 绝不按理由文本或 metadata 猜测归属。
 */
function proposalTouchesVersion(
  proposal: ProposalRecord,
  scopeIds: ReadonlySet<string>,
): boolean {
  const scan: ProposalScopeScan = { ids: [], explicitProject: false };
  for (const command of proposal.commands) scanProposalScope(command, scan);
  if (scan.explicitProject) return false;
  return scan.ids.some((id) => scopeIds.has(id));
}

/** 交付审查选项：沿用版本开工包选项，另加复核点比较用的 today。 */
export interface BuildDeliveryReviewOptions extends BuildWorkBriefOptions {
  today?: string;
  /**
   * 是否把版本完成策略现状作为审查条目展示；默认 true。
   *
   * 策略的 require_no_blocking_delivery 评估会以 false 构建内层审查，
   * 避免「策略未满足」把自己算成交付 blocking 的自证循环。
   */
  completionPolicy?: boolean;
}

/**
 * 已被目标覆盖但未 supported 的子句。
 *
 * 只汇总这类子句：未覆盖子句仍由任务台的 promise_clause_uncovered 负责，不重复。
 * 只产出一条合并 warning，子句明细留给 rdhub proof；不改变 ready / blocking / ship 门禁。
 */
function promiseUnprovenEntry(
  state: ProjectState,
  version: BriefVersionTarget,
  options: BuildDeliveryReviewOptions,
  generatedAt: string,
): DeliveryEntry | null {
  const proof = buildPromiseProof(state, version.id, {
    generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
  });
  const unproven = proof.clauses.filter(
    (clause) =>
      !clause.supported &&
      clause.goals.some((goal) => goal.exists && !goal.cancelled),
  );
  if (unproven.length === 0) return null;
  const keys = unproven.slice(0, PROMISE_UNPROVEN_KEY_LIMIT).map((clause) => clause.key);
  return {
    code: 'promise_clause_unproven',
    severity: 'warning',
    source: 'delivery',
    message:
      `版本「${version.name}」有 ${unproven.length} 条已被目标覆盖但未证明的子句：` +
      `${keys.join('、')}${unproven.length > keys.length ? ' 等' : ''}；` +
      `明细：rdhub proof ${version.name}`,
    entityId: version.id,
    closeHint: `rdhub proof ${version.name} 查看未证明子句明细；补齐目标下的活跃事项、验收证据、检查与审查后重新审查`,
  };
}

/**
 * 生成交付审查。
 *
 * 纯函数、只读：
 * - 版本按 id / 唯一名称解析（复用 buildMissionBoard，错误口径完全一致）；
 * - 对齐发现原样消费 MissionBoard.findings：不重写规则、不重判严重度；
 * - 交付级固定规则单独命名：未完成事项汇总、未完成版本目标、版本范围内待批 /
 *   已批准未应用提案、版本状态；未确认 Q&A / 开放高风险 / 失败或过期检查
 *   由任务台发现带入，不在这里重复判定；
 * - 体验观察只作为固定 warning 提醒（missing / failed / unknown），排在既有交付级
 *   规则之后；承诺证明只汇总「已被目标覆盖但未 supported」的子句为一条 warning，
 *   未覆盖子句仍由任务台的 promise_clause_uncovered 负责；已完成事项的验证
 *   未解决 / 只有自证 / 尝试过期同样只是固定 warning；审查是启发式的，
 *   只有 delivery.recorded 裁决事实是门禁依据；
 * - 未知进度保持 null，不按 0 兜底；
 * - generatedAt 由调用方注入，所有列表固定排序；同一 revision 输出完全一致。
 */
export function buildDeliveryReview(
  state: ProjectState,
  target: string,
  options: BuildDeliveryReviewOptions,
): DeliveryReview {
  const board = buildMissionBoard(state, target, options);
  const version = board.contract.target;
  const ranked: RankedEntry[] = [];
  const push = (entry: DeliveryEntry, rank: number): void => {
    ranked.push({ entry, rank });
  };
  const deliveryRank = (code: DeliveryRuleCode): number =>
    1000 + DELIVERY_RULE_CODES.indexOf(code);

  // 任务台发现：原样消费 code / severity / message / entity / closeHint 与既有顺序。
  board.findings.forEach((finding, index) => {
    push(
      {
        code: finding.code,
        severity: finding.severity,
        source: 'mission',
        message: finding.message,
        entityId: finding.entityId,
        closeHint: finding.closeHint,
      },
      index,
    );
  });

  // 版本范围：版本自身 + 子树事项 + 该版本目标（含已取消，便于提案定位）+ 开放风险。
  const scopeIds = new Set<string>([version.id, ...descendantItemIds(state, version.id)]);
  for (const goal of Object.values(state.goals ?? {})) {
    if (goal.scope === 'version' && goal.versionId === version.id) scopeIds.add(goal.id);
  }
  for (const risk of board.contract.risks) scopeIds.add(risk.id);

  // 交付级规则：未完成的版本事项汇总。
  const unfinishedItems = descendantItemIds(state, version.id)
    .map((id) => state.items[id])
    .filter(
      (item): item is ItemRecord =>
        item !== undefined &&
        item.deletedAt === null &&
        item.type !== RISK_ITEM_TYPE &&
        item.status !== 'completed' &&
        item.status !== 'cancelled',
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  if (unfinishedItems.length > 0) {
    const names = unfinishedItems
      .slice(0, UNFINISHED_ITEM_NAMES_LIMIT)
      .map((item) => `「${item.name}」`)
      .join('、');
    const omitted = unfinishedItems.length - UNFINISHED_ITEM_NAMES_LIMIT;
    push(
      {
        code: 'unfinished_items',
        severity: 'blocking',
        source: 'delivery',
        message: `版本「${version.name}」还有 ${unfinishedItems.length} 个未完成事项：${names}${
          omitted > 0 ? ` 等（另有 ${omitted} 个）` : ''
        }`,
        entityId: version.id,
        closeHint: `rdhub mission ${version.name} 查看未完成事项；完成或取消后重新审查`,
      },
      deliveryRank('unfinished_items'),
    );
  }

  // 交付级规则：未完成的版本目标（没有目标同样是交付缺少承载）。
  if (board.contract.goals.length === 0) {
    push(
      {
        code: 'unfinished_goals',
        severity: 'blocking',
        source: 'delivery',
        message: `版本「${version.name}」没有版本目标：交付缺少目标承载`,
        entityId: version.id,
        closeHint: `rdhub goal add <名称> --scope version --version ${version.name}`,
      },
      deliveryRank('unfinished_goals'),
    );
  }
  for (const goal of board.contract.goals) {
    if (goal.status === 'completed' && goal.progress !== null && goal.progress >= 1) continue;
    push(
      {
        code: 'unfinished_goals',
        severity: 'blocking',
        source: 'delivery',
        message: `版本目标「${goal.name}」未完成（状态 ${goal.status}，进度 ${
          goal.progress === null ? '未知' : percentText(goal.progress)
        }）`,
        entityId: goal.id,
        closeHint: `rdhub goal update ${goal.name} --status completed（确认达成后）；或继续推进挂载事项`,
      },
      deliveryRank('unfinished_goals'),
    );
  }

  // 交付级规则：版本范围内待批 / 已批准未应用的提案。
  for (const proposal of projectProposals(state)) {
    if (proposal.status !== 'proposed' && proposal.status !== 'approved') continue;
    if (!proposalTouchesVersion(proposal, scopeIds)) continue;
    if (proposal.status === 'proposed') {
      push(
        {
          code: 'proposal_pending',
          severity: 'warning',
          source: 'delivery',
          message:
            `版本范围内有待批提案「${proposal.reason}」（${proposal.proposalId}）：` +
            `命令 ${proposal.commands.length} 条，检查 blocking ${proposal.check.blocking} / warning ${proposal.check.warning}`,
          entityId: proposal.proposalId,
          closeHint: `rdhub plan approve ${proposal.proposalId} 或 rdhub plan reject ${proposal.proposalId} --reason <原因>`,
        },
        deliveryRank('proposal_pending'),
      );
    } else {
      push(
        {
          code: 'proposal_approved',
          severity: 'blocking',
          source: 'delivery',
          message: `版本范围内的提案「${proposal.reason}」（${proposal.proposalId}）已批准但未应用：交付事实可能缺一批变更`,
          entityId: proposal.proposalId,
          closeHint: `rdhub plan apply ${proposal.proposalId}；或 rdhub plan proposals 查看全部提案`,
        },
        deliveryRank('proposal_approved'),
      );
    }
  }

  // 交付级规则：有效风险处置逐条可见，带着已接受风险交付也要在裁决前看见。
  // 同一风险同一面只出一条：任务台已有该风险的发现时不再重复。
  const today = riskToday(options.today, board.generatedAt);
  const missionEntities = new Set(board.findings.map((finding) => finding.entityId));
  for (const risk of board.contract.risks) {
    const disposition = currentRiskDisposition(state, risk.id, today);
    const record = disposition.record;
    if (disposition.status !== 'current' || record === null || record.decision === null) continue;
    if (missionEntities.has(risk.id)) continue;
    push(
      {
        code: 'risk_disposed',
        severity: 'warning',
        source: 'delivery',
        message: `风险「${risk.name}」的处置仍有效：${riskDispositionLabel(record.decision)}；原因：${
          record.reason ?? '（无原因）'
        }；复核点 ${record.reviewAt ?? '未设置'}`,
        entityId: risk.id,
        closeHint: `rdhub risk dispose ${risk.name} <accept|mitigate|watch> --reason <原因> --review-at <YYYY-MM-DD> 更新处置；或 rdhub complete / cancel ${risk.name} --reason <结论>`,
      },
      deliveryRank('risk_disposed'),
    );
  }

  // 交付级提醒：已完成事项的审查独立性与审查后改动。
  // 只做提醒：severity 固定 warning，不改变 blocking 规则，也不替代交付裁决。
  const reviewsByItem = new Map<string, ReviewRecord[]>();
  for (const record of projectReviews(state)) {
    if (record.itemId === null) continue;
    const list = reviewsByItem.get(record.itemId);
    if (list === undefined) reviewsByItem.set(record.itemId, [record]);
    else list.push(record);
  }
  const completedItems = descendantItemIds(state, version.id)
    .map((id) => state.items[id])
    .filter(
      (item): item is ItemRecord =>
        item !== undefined && item.deletedAt === null && item.status === 'completed',
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const openFindingsByItem = new Map<string, FindingRecord[]>();
  for (const finding of projectFindings(state)) {
    if (finding.itemId === null || !isCompletedItemOpenFinding(finding)) continue;
    const list = openFindingsByItem.get(finding.itemId);
    if (list === undefined) openFindingsByItem.set(finding.itemId, [finding]);
    else list.push(finding);
  }
  for (const item of completedItems) {
    const reviews = reviewsByItem.get(item.id) ?? [];
    const latest = reviews[0] ?? null;
    const hasIndependentApproval = reviews.some(
      (record) => record.verdict === 'approve' && record.independence === 'independent',
    );
    if (!hasIndependentApproval) {
      push(
        {
          code: 'completed_item_no_independent_approval',
          severity: 'warning',
          source: 'delivery',
          message:
            `已完成事项「${item.name}」没有独立 approve 审查` +
            (latest === null
              ? '（无审查记录）'
              : `（最新：${latest.verdict ?? '未知结论'}，独立性 ${latest.independence}）`),
          entityId: item.id,
          closeHint: `rdhub review ${item.name} 查看审查包；由不同操作者执行 rdhub review record ${item.name} --verdict approve --reason <原因>`,
        },
        deliveryRank('completed_item_no_independent_approval'),
      );
    }
    const latestChange = changesForItem(state, item.id)[0] ?? null;
    if (
      latest !== null &&
      latestChange !== null &&
      latestChange.recordedRevision > latest.projectRevision
    ) {
      push(
        {
          code: 'completed_item_change_after_review',
          severity: 'warning',
          source: 'delivery',
          message:
            `已完成事项「${item.name}」在最新审查（revision ${latest.projectRevision}）之后仍有改动` +
            `（最新 revision ${latestChange.recordedRevision}）：审查结论可能已过期`,
          entityId: item.id,
          closeHint: `rdhub review ${item.name} 重新核对；必要时 rdhub reopen ${item.name} 后重新审查`,
        },
        deliveryRank('completed_item_change_after_review'),
      );
    }
    const openFindings = openFindingsByItem.get(item.id) ?? [];
    if (openFindings.length > 0) {
      push(
        {
          code: 'completed_item_open_finding',
          severity: 'warning',
          source: 'delivery',
          message:
            `已完成事项「${item.name}」还有 ${openFindings.length} 条未处置发现` +
            `（fail / blocked / counterexample）：` +
            openFindings.map((finding) => finding.findingId).join('、'),
          entityId: item.id,
          closeHint: `rdhub finding resolve <findingId> --resolution <fixed|accepted|deferred|invalid> --reason <原因>；或 rdhub review ${item.name} 重新审查`,
        },
        deliveryRank('completed_item_open_finding'),
      );
    }
    // 未解决 refuted 挑战：同一事项合并为一条 warning，只提醒，不改变 blocking / ready / ship。
    const refutedCriteria = buildChallenge(state, item.id).criteria.filter(
      (entry) => entry.status === 'refuted',
    );
    if (refutedCriteria.length > 0) {
      const criterionIds = refutedCriteria.slice(0, 5).map((entry) => entry.criterionId);
      push(
        {
          code: 'completed_item_refuted_challenge',
          severity: 'warning',
          source: 'delivery',
          message:
            `已完成事项「${item.name}」还有 ${refutedCriteria.length} 条未解决的 refuted 挑战：` +
            `${criterionIds.join('、')}${refutedCriteria.length > criterionIds.length ? ' 等' : ''}` +
            `；后续 survived 会关闭该提醒`,
          entityId: item.id,
          closeHint: `rdhub challenge ${item.name} 查看挑战历史；记录 survived 或补充证据后重新审查（rdhub review ${item.name}）`,
        },
        deliveryRank('completed_item_refuted_challenge'),
      );
    }
    // 验证台账：未解决反驳 / 只有自证 / 尝试过期。每个 code 同一事项合并为一条 warning，
    // 只提醒，不改变 blocking / ready / ship，也不新增事项状态。
    const verification = buildVerification(state, item.id);
    const verificationSummaries = verification.criteria.map((entry) =>
      verificationSummaryFor(verification, entry.criterionId),
    );
    const refutedVerifications = verificationSummaries.filter(
      (entry) => entry.refutedUnresolved,
    );
    if (refutedVerifications.length > 0) {
      const criterionIds = refutedVerifications.slice(0, 5).map((entry) => entry.criterionId);
      push(
        {
          code: 'completed_item_verification_refuted',
          severity: 'warning',
          source: 'delivery',
          message:
            `已完成事项「${item.name}」还有 ${refutedVerifications.length} 条未解决的验证反驳（refuted）：` +
            `${criterionIds.join('、')}${refutedVerifications.length > criterionIds.length ? ' 等' : ''}` +
            `；后续 survived 会关闭该提醒`,
          entityId: item.id,
          closeHint: `rdhub verify ${item.name} 查看验证历史；记录 survived 或补充证据后重新审查（rdhub review ${item.name}）`,
        },
        deliveryRank('completed_item_verification_refuted'),
      );
    }
    const selfOnlyVerifications = verificationSummaries.filter((entry) => entry.selfOnly);
    if (selfOnlyVerifications.length > 0) {
      const criterionIds = selfOnlyVerifications.slice(0, 5).map((entry) => entry.criterionId);
      push(
        {
          code: 'completed_item_verification_self_only',
          severity: 'warning',
          source: 'delivery',
          message:
            `已完成事项「${item.name}」有 ${selfOnlyVerifications.length} 条验证的最新结论只有自证（self）：` +
            `${criterionIds.join('、')}${selfOnlyVerifications.length > criterionIds.length ? ' 等' : ''}` +
            `；独立性不足`,
          entityId: item.id,
          closeHint: `由不同操作者复核：rdhub verify record ${item.name} --criterion <条件> --method <方法> --outcome survived --attempt "<尝试>" --reason <原因>`,
        },
        deliveryRank('completed_item_verification_self_only'),
      );
    }
    const staleVerifications = verificationSummaries.filter((entry) => entry.stale);
    if (staleVerifications.length > 0) {
      const criterionIds = staleVerifications.slice(0, 5).map((entry) => entry.criterionId);
      push(
        {
          code: 'completed_item_verification_stale',
          severity: 'warning',
          source: 'delivery',
          message:
            `已完成事项「${item.name}」有 ${staleVerifications.length} 条验证尝试早于当前主张基线：` +
            `${criterionIds.join('、')}${staleVerifications.length > criterionIds.length ? ' 等' : ''}` +
            `；结论可能已过期`,
          entityId: item.id,
          closeHint: `基于当前事实重新验证：rdhub verify record ${item.name} --criterion <条件> --method <方法> --outcome <结论> --attempt "<尝试>" --reason <原因>`,
        },
        deliveryRank('completed_item_verification_stale'),
      );
    }
  }

  // 交付级提醒：体验观察事实。
  // 只做提醒：severity 固定 warning，不进入 ship 门禁，也不改变 blocking / ready。
  // 审查是启发式的；只有 delivery.recorded 裁决事实才是门禁依据（assertDeliveryShipCurrent 不变）。
  const experience = buildExperienceContext(state, version.id, {
    generatedAt: board.generatedAt,
  });
  if (experience.observations.length === 0) {
    if (version.status === 'review') {
      push(
        {
          code: 'experience_missing',
          severity: 'warning',
          source: 'delivery',
          message: `版本「${version.name}」处于审查中，但还没有体验观察：交付前没有体验证据`,
          entityId: version.id,
          closeHint: `rdhub experience ${version.name} 查看体验上下文；rdhub experience propose --from <文件> 记录观察（没有验证就写 unknown）。审查是启发式的：只有交付裁决事实是 ship 门禁依据。`,
        },
        deliveryRank('experience_missing'),
      );
    }
  } else {
    const failed = experience.observations.filter((observation) => observation.outcome === 'fail');
    if (failed.length > 0) {
      push(
        {
          code: 'experience_failed',
          severity: 'warning',
          source: 'delivery',
          message:
            failed.length === 1
              ? `版本「${version.name}」场景 ${failed[0]!.scenarioKey} 的最新体验结果是 fail：交付前请先复现并修复`
              : `版本「${version.name}」有 ${failed.length} 个场景的最新体验结果是 fail（例如 ${failed[0]!.scenarioKey}）：交付前请先复现并修复`,
          entityId: version.id,
          closeHint: `rdhub experience ${version.name} 查看失败场景；修复后用同一 scenarioKey 重新记录观察。审查是启发式的：只有交付裁决事实是 ship 门禁依据。`,
        },
        deliveryRank('experience_failed'),
      );
    }
    const unknown = experience.observations.filter(
      (observation) => observation.outcome === 'unknown',
    );
    if (unknown.length > 0) {
      push(
        {
          code: 'experience_unknown',
          severity: 'warning',
          source: 'delivery',
          message:
            unknown.length === 1
              ? `版本「${version.name}」场景 ${unknown[0]!.scenarioKey} 的最新体验结果是 unknown：不能当作通过`
              : `版本「${version.name}」有 ${unknown.length} 个场景的最新体验结果是 unknown（例如 ${unknown[0]!.scenarioKey}）：不能当作通过`,
          entityId: version.id,
          closeHint: `rdhub experience ${version.name} 补做验证或缩小场景；不要用 pass 代替 unknown。审查是启发式的：只有交付裁决事实是 ship 门禁依据。`,
        },
        deliveryRank('experience_unknown'),
      );
    }
  }

  // 交付级提醒：承诺证明。只汇总已被目标覆盖但未 supported 的子句；
  // 未覆盖子句仍由任务台 promise_clause_uncovered 负责，不重复。
  // 排在体验规则之后、版本状态之前；只提醒，不改变 blocking / ready。
  const promiseUnproven = promiseUnprovenEntry(state, version, options, board.generatedAt);
  if (promiseUnproven !== null) {
    push(promiseUnproven, deliveryRank('promise_clause_unproven'));
  }

  // 交付级提醒：需求论证。只在版本处于 review 时提示：
  // 没有活动 problem 说明还没说清要解决的问题；活动 assumption 说明还有未验证的假设。
  // 只提醒：severity 固定 warning，不改变 blocking / ready，也不替代交付裁决。
  if (version.status === 'review') {
    const activeRequirements = requirementEntriesOfVersion(state, version.id).filter(
      (entry) => entry.status === 'active',
    );
    if (!activeRequirements.some((entry) => entry.kind === 'problem')) {
      push(
        {
          code: 'requirement_missing',
          severity: 'warning',
          source: 'delivery',
          message: `版本「${version.name}」处于审查中，但没有活动的 problem 论证：交付前没有说清要解决的问题`,
          entityId: version.id,
          closeHint: `rdhub requirement ${version.name} 查看论证；用 rdhub requirement propose --from <文件> 补一条 problem。审查是启发式的：只有交付裁决事实是 ship 门禁依据。`,
        },
        deliveryRank('requirement_missing'),
      );
    }
    const assumptions = activeRequirements.filter((entry) => entry.kind === 'assumption');
    if (assumptions.length > 0) {
      push(
        {
          code: 'requirement_assumption_open',
          severity: 'warning',
          source: 'delivery',
          message: `版本「${version.name}」有 ${assumptions.length} 条活动 assumption 论证：假设尚未验证，交付风险不可见`,
          entityId: version.id,
          closeHint: `rdhub requirement ${version.name} 查看假设与可证伪条件；补充证据或记录新论证取代它。审查是启发式的：只有交付裁决事实是 ship 门禁依据。`,
        },
        deliveryRank('requirement_assumption_open'),
      );
    }
  }

  // 交付级提醒：版本完成策略现状。只展示未满足项，不把策略变成 hold：
  // 策略是完成前置检查，ship 裁决仍由 delivery.recorded 独立表达。
  if (options.completionPolicy !== false) {
    const policy = buildCompletionPolicy(state, version.id);
    for (const requirement of policy.requirements) {
      if (requirement.satisfied) continue;
      const examples = requirement.unmet
        .slice(0, 3)
        .map((entry) => `${entry.itemName}·${entry.criterionDescription}（${entry.outcome}）`)
        .join('；');
      const first = requirement.unmet[0];
      push(
        {
          code: 'completion_policy_unmet',
          severity: 'blocking',
          source: 'delivery',
          message:
            `版本「${version.name}」完成策略未满足：${requirement.code}` +
            `（${requirement.unmet.length + requirement.omitted} 条）` +
            `${examples.length === 0 ? '' : `，例如 ${examples}`}`,
          entityId: version.id,
          closeHint:
            requirement.closeHint +
            (first === undefined ? '' : `；例：${first.closeHint}`),
        },
        deliveryRank('completion_policy_unmet'),
      );
    }
  }

  // 交付级规则：版本状态。放在最后，才能判断「已完成但仍阻塞」的不一致。
  const hasBlocking = ranked.some(({ entry }) => entry.severity === 'blocking');
  const statusEntry = versionStatusEntry(version, hasBlocking);
  if (statusEntry !== null) push(statusEntry, deliveryRank('version_status'));

  ranked.sort(compareRanked);
  const entries = ranked.map(({ entry }) => entry);
  const blocking = entries.filter((entry) => entry.severity === 'blocking');
  const warning = entries.filter((entry) => entry.severity === 'warning');

  // 最新裁决：只作为历史快照展示；revision 变化即标记过期，绝不假装裁决永远有效。
  const latest = latestDeliveryDecision(state, version.id);
  const decisionCurrent =
    latest !== null &&
    latest.decision !== null &&
    latest.reviewedRevision !== null &&
    latest.projectRevision === state.project.revision;

  return {
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    generatedAt: board.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    target: {
      id: version.id,
      name: version.name,
      status: version.status,
      expectation: board.contract.expectation?.current ?? null,
      progress: board.contract.progress.value,
    },
    ready: blocking.length === 0,
    blocking,
    warning,
    counts: {
      blocking: blocking.length,
      warning: warning.length,
      total: entries.length,
    },
    completion: { reasons: blocking.map((entry) => entry.message) },
    decision:
      latest === null
        ? null
        : {
            deliveryId: latest.deliveryId,
            decision: latest.decision,
            reason: latest.reason,
            reviewedRevision: latest.reviewedRevision,
            blocking: latest.blocking,
            warning: latest.warning,
            blockingKeys:
              latest.findingKeys === null ? [] : latest.findingKeys.slice(0, latest.blocking ?? 0),
            current: decisionCurrent,
            stale: !decisionCurrent,
            eventId: latest.eventId,
            projectRevision: latest.projectRevision,
            recordedAt: latest.recordedAt,
          },
  };
}
