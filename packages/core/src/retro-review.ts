import type { BuildWorkBriefOptions } from './brief.js';
import { projectChecks, type CheckOutcome } from './checks.js';
import { deliveryShipStatus, type DeliveryShipState } from './delivery.js';
import { ProjectCalculator } from './derived.js';
import { isItemActive } from './evolution.js';
import { descendantItemIds } from './graph.js';
import { buildMissionBoard, type MissionFindingCode } from './mission.js';
import {
  projectRiskDispositions,
  riskDispositionStatus,
  riskToday,
  type RiskDispositionStatus,
} from './risk.js';
import {
  LIFECYCLE_STATUSES,
  RISK_ITEM_TYPE,
  type DeliveryDecision,
  type GoalKind,
  type GoalRemovalKind,
  type ItemRecord,
  type LifecycleStatus,
  type ProgressResult,
  type ProjectState,
  type RiskDispositionDecision,
  type RiskDispositionRecord,
  type RiskView,
} from './types.js';

/**
 * 版本复盘协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件，同一 revision 输出稳定。
 *
 * 复盘只回答三段问题，不做自由文本生成：
 * - 承诺：版本预期是什么、修订了几次；
 * - 事实：交付裁决、目标、事项、风险与验收检查；
 * - 未清债务：按固定 code 顺序、可解释、可关闭的结构化清单。
 */
export const RETRO_SCHEMA_VERSION = 'retro/v1' as const;

/** 版本承诺：预期当前值 + 修订数；未知进度保持 null，不按 0 兜底。 */
export interface RetroTarget {
  id: string;
  name: string;
  status: LifecycleStatus;
  description: string;
  /** 当前版本预期；未定义时为 null。 */
  expectation: string | null;
  /**
   * 预期修订数：没有预期为 0；有预期时为历史条数 + 1
   * （历史从 1 开始编号，当前值是最新一次修订，与 memory 口径一致）。
   */
  expectationRevisions: number;
  progress: {
    value: number | null;
    accepted: boolean;
    strategyVersion: string;
    unknownChildren: string[];
    source: ProgressResult['source'];
  };
}

/** 交付裁决事实：直接来自 deliveryShipStatus / 最新 delivery.recorded 事件。 */
export interface RetroDelivery {
  /** missing：未裁决；hold：明确暂缓；stale：ship 已不对应当前 revision；current：当前有效。 */
  state: DeliveryShipState;
  decision: DeliveryDecision | null;
  reason: string | null;
  deliveryId: string | null;
  reviewedRevision: number | null;
  /** 裁决事件自身的 projectRevision；没有裁决时为 null。 */
  projectRevision: number | null;
  recordedAt: string | null;
  eventId: string | null;
  blocking: number | null;
  warning: number | null;
}

/** 版本目标：非取消目标复用任务台进度；取消目标保留移除方式与原因。 */
export interface RetroGoal {
  id: string;
  name: string;
  status: LifecycleStatus;
  kind: GoalKind;
  /** 目标进度；未知保持 null，绝不按 0 兜底。 */
  progress: number | null;
  itemIds: string[];
  activeItemIds: string[];
  /** 只在已取消目标上出现；其它目标为 null。 */
  removalKind: GoalRemovalKind | null;
  removalReason: string | null;
}

/** 普通事项汇总；风险是独立分节，永远不进入这些计数。 */
export interface RetroItems {
  total: number;
  /** 固定生命周期顺序，全部状态显式给出（没有就是 0）。 */
  byStatus: Record<LifecycleStatus, number>;
  /** 重开过的事项数（reopenedCount > 0）。 */
  reopenedCount: number;
  /** 重开次数合计。 */
  reopenTotal: number;
  /** 未知进度的事项数（progress.value === null，未知不等于 0）。 */
  unknownProgressCount: number;
  /** 重开过的事项 id，按 id 排序。 */
  reopened: string[];
  /** 未知进度的事项 id，按 id 排序。 */
  unknownProgress: string[];
}

/** 一条验收条件的检查事实；只列有检查事件的条件（pass / fail / stale）。 */
export interface RetroCheck {
  itemId: string;
  itemName: string;
  criterionId: string;
  description: string;
  required: boolean;
  outcome: CheckOutcome;
  command: string | null;
  exitCode: number | null;
  revision: number | null;
  occurredAt: string | null;
}

/** 验收检查汇总：计数覆盖全部条件（含 none），entries 只列有检查事实的条件。 */
export interface RetroChecks {
  total: number;
  byOutcome: Record<CheckOutcome, number>;
  entries: RetroCheck[];
}

/**
 * 风险分节里的最新处置摘要：只保留复盘要回答的四个字段。
 *
 * 没有处置时四个字段显式为 null / none，不伪造默认决策；
 * 完整处置历史仍在 risk/v1 投影（rdhub risk dispositions）里。
 */
export interface RetroRiskDisposition {
  decision: RiskDispositionDecision | null;
  reason: string | null;
  /** 复核日期 YYYY-MM-DD；未设置时为 null（accept 未设复核点不会自动过期）。 */
  reviewAt: string | null;
  /** 相对注入日期（today）的状态：none / current / expired。 */
  status: RiskDispositionStatus;
}

/**
 * 风险分节条目：RiskView + 最新处置摘要。
 *
 * 开放风险全部保留；已关闭风险只要有过处置也保留，保证接受决定的历史可见。
 */
export interface RetroRisk extends RiskView {
  disposition: RetroRiskDisposition;
}

/** 风险摘要计数：已接受（最新决策 accept）与已过期（复核点早于 today）。 */
export interface RetroRiskSummary {
  /** 最新处置为 accept 的风险数，含已关闭风险；与 expired 可以重叠。 */
  accepted: number;
  /** 复核点已过期的风险数；债务另按任务台规则只列开放风险。 */
  expired: number;
}

/**
 * 复盘债务的固定 code 顺序。
 *
 * 前 17 个与任务台发现一一对应（直接消费，不重写规则）；
 * 后 3 个只描述交付裁决状态。排序永远按这个数组，再按实体 id。
 */
export const RETRO_DEBT_CODES = [
  'expectation_missing',
  'expectation_stale',
  'goal_without_active_item',
  'active_item_without_goal',
  'completed_without_required_evidence',
  'unmitigated_high_risk',
  'risk_disposition_expired',
  'risk_accepted_without_review',
  'no_ready_item',
  'unknown_progress',
  'unconfirmed_qa',
  'criterion_check_failed',
  'criterion_check_stale',
  'promise_alignment_missing',
  'promise_alignment_stale',
  'promise_clause_uncovered',
  'goal_outside_promise',
  'delivery_decision_missing',
  'delivery_decision_hold',
  'delivery_decision_stale',
] as const;

export type RetroDebtCode =
  | MissionFindingCode
  | 'delivery_decision_missing'
  | 'delivery_decision_hold'
  | 'delivery_decision_stale';

export type RetroDebtSeverity = 'blocking' | 'warning';

/** 一条未清债务：结构化、可解释、带可执行的关闭提示。 */
export interface RetroDebt {
  code: RetroDebtCode;
  severity: RetroDebtSeverity;
  message: string;
  entityId: string;
  closeHint: string;
}

/**
 * 版本复盘：承诺 / 事实 / 未清债务的统一只读出口。
 *
 * 所有列表都是显式数组（空就是 []），所有计数都显式给出（空就是 0）；
 * 未知进度保持 null，风险单列，不混入普通事项计数。
 */
export interface VersionRetro {
  schemaVersion: typeof RETRO_SCHEMA_VERSION;
  /** 由调用方注入；CLI 注入 state.project.updatedAt，同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  target: RetroTarget;
  delivery: RetroDelivery;
  /** 版本范围内的全部目标，含已取消；按状态再按 id 固定排序。 */
  goals: RetroGoal[];
  items: RetroItems;
  /** 版本范围内的风险（开放风险 + 有处置历史的已关闭风险）；与普通事项分开。 */
  risks: RetroRisk[];
  /** 风险处置计数：已接受 / 已过期；空版本显式为 0。 */
  riskSummary: RetroRiskSummary;
  checks: RetroChecks;
  /** 未清债务：固定 code 顺序，每条都有 closeHint。 */
  debts: RetroDebt[];
}

const DEBT_CODE_RANK: Record<RetroDebtCode, number> = Object.fromEntries(
  RETRO_DEBT_CODES.map((code, index) => [code, index]),
) as Record<RetroDebtCode, number>;

const DEBT_SEVERITY_RANK: Record<RetroDebtSeverity, number> = {
  blocking: 0,
  warning: 1,
};

/** 固定排序：code 顺序 → 严重度 → 实体 id → 说明，保证同一 revision 完全一致。 */
function compareDebts(a: RetroDebt, b: RetroDebt): number {
  return (
    DEBT_CODE_RANK[a.code] - DEBT_CODE_RANK[b.code] ||
    DEBT_SEVERITY_RANK[a.severity] - DEBT_SEVERITY_RANK[b.severity] ||
    a.entityId.localeCompare(b.entityId) ||
    a.message.localeCompare(b.message)
  );
}

const GOAL_STATUS_RANK: Record<LifecycleStatus, number> = {
  draft: 0,
  not_started: 1,
  in_progress: 2,
  review: 3,
  paused: 4,
  completed: 5,
  cancelled: 6,
};

/** 目标固定排序：未取消在前按状态，再按 id；取消目标总在最后。 */
function compareGoals(a: RetroGoal, b: RetroGoal): number {
  return (
    GOAL_STATUS_RANK[a.status] - GOAL_STATUS_RANK[b.status] ||
    a.id.localeCompare(b.id)
  );
}

function emptyStatusCounts(): Record<LifecycleStatus, number> {
  return Object.fromEntries(
    LIFECYCLE_STATUSES.map((status) => [status, 0]),
  ) as Record<LifecycleStatus, number>;
}

function emptyCheckCounts(): Record<CheckOutcome, number> {
  return { pass: 0, fail: 0, stale: 0, none: 0 };
}

function deliveryOf(state: ProjectState, versionId: string): RetroDelivery {
  const ship = deliveryShipStatus(state, versionId);
  const latest = ship.latest;
  return {
    state: ship.state,
    decision: latest?.decision ?? null,
    reason: latest?.reason ?? null,
    deliveryId: latest?.deliveryId ?? null,
    reviewedRevision: latest?.reviewedRevision ?? null,
    projectRevision: latest?.projectRevision ?? null,
    recordedAt: latest?.recordedAt ?? null,
    eventId: latest?.eventId ?? null,
    blocking: latest?.blocking ?? null,
    warning: latest?.warning ?? null,
  };
}

function goalProgress(
  briefProgress: number | null | undefined,
  goalProgressValue: number | null,
): number | null {
  // 0 是合法进度：只有 undefined（目标不在任务台合同里）才退回目标自身字段。
  return briefProgress === undefined ? goalProgressValue : briefProgress;
}

/** 复盘选项：沿用版本开工包选项，另加复核点比较用的 today（与任务台同一口径）。 */
export interface BuildRetroOptions extends BuildWorkBriefOptions {
  /** 复核点比较日期 YYYY-MM-DD；缺省取 generatedAt 的日期部分，绝不读系统时钟。 */
  today?: string;
}

interface RiskScope {
  itemIds: ReadonlySet<string>;
  goalIds: ReadonlySet<string>;
}

/**
 * 版本风险范围：版本自身 + 子树事项 + 未取消版本目标。
 * 与任务台 / 版本开工包的风险范围同一口径，只是不要求风险仍开放。
 */
function versionRiskScope(state: ProjectState, versionId: string): RiskScope {
  return {
    itemIds: new Set([versionId, ...descendantItemIds(state, versionId)]),
    goalIds: new Set(
      Object.values(state.goals ?? {})
        .filter(
          (goal) =>
            goal.status !== 'cancelled' &&
            goal.scope === 'version' &&
            goal.versionId === versionId,
        )
        .map((goal) => goal.id),
    ),
  };
}

/** 风险自身、关联事项或关联目标命中版本范围。 */
function riskInScope(risk: RiskView, scope: RiskScope): boolean {
  return (
    scope.itemIds.has(risk.id) ||
    risk.relatedItemIds.some((id) => scope.itemIds.has(id)) ||
    risk.relatedGoalIds.some((id) => scope.goalIds.has(id))
  );
}

/** 最新处置摘要：只取一条，状态完全由 risk/v1 的 riskDispositionStatus 决定。 */
function retroDisposition(
  record: RiskDispositionRecord | null,
  today: string,
): RetroRiskDisposition {
  return {
    decision: record?.decision ?? null,
    reason: record?.reason ?? null,
    reviewAt: record?.reviewAt ?? null,
    status: riskDispositionStatus(record, today),
  };
}

/**
 * 生成版本复盘。
 *
 * 纯函数、只读：
 * - 版本按 id / 唯一名称解析，错误口径与任务台完全一致（复用 buildMissionBoard）；
 * - 目标与开放风险范围直接取任务台合同，不另写一套过滤规则；
 * - 事项进度复用 ProjectCalculator，验收检查复用 projectChecks，交付状态复用 deliveryShipStatus；
 * - 未知进度保持 null，风险不进入普通事项计数；
 * - generatedAt / today 由调用方注入，所有列表固定排序；不写回 state、不产生事件。
 */
export function buildVersionRetro(
  state: ProjectState,
  target: string,
  options: BuildRetroOptions,
): VersionRetro {
  const board = buildMissionBoard(state, target, options);
  const contract = board.contract;
  const version = contract.target;
  const calculator = new ProjectCalculator(state, options.derived);
  const delivery = deliveryOf(state, version.id);
  const today = riskToday(options.today, board.generatedAt);

  // 承诺：当前预期 + 修订数（历史条数 + 1）；没有预期时显式为 0。
  const expectation = contract.expectation?.current ?? null;
  const expectationRevisions =
    contract.expectation === null ? 0 : contract.expectation.history.length + 1;

  // 目标：任务台合同只含非取消目标；这里补齐已取消目标并保留移除信息。
  const briefGoals = new Map(contract.goals.map((goal) => [goal.id, goal]));
  const goals: RetroGoal[] = Object.values(state.goals ?? {})
    .filter((goal) => goal.scope === 'version' && goal.versionId === version.id)
    .map((goal) => {
      const brief = briefGoals.get(goal.id);
      const itemIds = [...goal.itemIds].sort();
      const activeItemIds = itemIds.filter((id) => {
        const item = state.items[id];
        return item !== undefined && item.deletedAt === null && isItemActive(state, id);
      });
      return {
        id: goal.id,
        name: goal.name,
        status: goal.status,
        kind: goal.kind,
        progress: goalProgress(brief?.progress, goal.progress),
        itemIds,
        activeItemIds,
        removalKind: goal.removalKind,
        removalReason: goal.removalReason,
      };
    })
    .sort(compareGoals);

  // 事项：只取版本子树内未删除的普通事项；风险单列，不混入。
  const scopedItems: ItemRecord[] = descendantItemIds(state, version.id)
    .map((id) => state.items[id])
    .filter(
      (item): item is ItemRecord =>
        item !== undefined && item.deletedAt === null && item.type !== RISK_ITEM_TYPE,
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const byStatus = emptyStatusCounts();
  const reopened: string[] = [];
  const unknownProgress: string[] = [];
  let reopenTotal = 0;
  for (const item of scopedItems) {
    byStatus[item.status] += 1;
    if (item.reopenedCount > 0) {
      reopened.push(item.id);
      reopenTotal += item.reopenedCount;
    }
    if (calculator.progress(item.id).value === null) unknownProgress.push(item.id);
  }
  const items: RetroItems = {
    total: scopedItems.length,
    byStatus,
    reopenedCount: reopened.length,
    reopenTotal,
    unknownProgressCount: unknownProgress.length,
    reopened,
    unknownProgress,
  };

  // 风险：开放风险沿用任务台合同范围；已关闭风险只在有处置历史时补回，
  // 保证「接受」决定即使风险关闭也可见。处置摘要只取最新一条，不重复风险清单。
  // 事件流只投影一次：每个风险取最新记录，状态仍由 risk/v1 统一判断。
  const latestDispositions = new Map<string, RiskDispositionRecord>();
  for (const record of projectRiskDispositions(state)) {
    if (record.riskId !== null && !latestDispositions.has(record.riskId)) {
      latestDispositions.set(record.riskId, record);
    }
  }
  const scope = versionRiskScope(state, version.id);
  const contractRiskIds = new Set(contract.risks.map((risk) => risk.id));
  const closedWithDisposition = calculator
    .risks()
    .filter(
      (risk) =>
        !risk.open &&
        !contractRiskIds.has(risk.id) &&
        riskInScope(risk, scope) &&
        latestDispositions.has(risk.id),
    );
  const risks: RetroRisk[] = [...contract.risks, ...closedWithDisposition].map((risk) => ({
    ...risk,
    relatedItemIds: [...risk.relatedItemIds],
    relatedGoalIds: [...risk.relatedGoalIds],
    ignoredMetadataKeys: [...risk.ignoredMetadataKeys],
    disposition: retroDisposition(latestDispositions.get(risk.id) ?? null, today),
  }));
  const riskSummary: RetroRiskSummary = {
    accepted: risks.filter((risk) => risk.disposition.decision === 'accept').length,
    expired: risks.filter((risk) => risk.disposition.status === 'expired').length,
  };

  // 验收检查：覆盖版本子树内全部普通事项的验收条件；计数含 none，条目只列事实。
  const byOutcome = emptyCheckCounts();
  const checkEntries: RetroCheck[] = [];
  let checkTotal = 0;
  for (const item of scopedItems) {
    const criteria = new Map(item.criteria.map((criterion) => [criterion.id, criterion]));
    for (const check of projectChecks(state, item.id)) {
      checkTotal += 1;
      byOutcome[check.outcome] += 1;
      if (check.outcome === 'none') continue;
      const criterion = criteria.get(check.criterionId);
      checkEntries.push({
        itemId: item.id,
        itemName: item.name,
        criterionId: check.criterionId,
        description: criterion?.description ?? '',
        required: criterion?.required ?? false,
        outcome: check.outcome,
        command: check.command,
        exitCode: check.exitCode,
        revision: check.revision,
        occurredAt: check.occurredAt,
      });
    }
  }
  const checks: RetroChecks = { total: checkTotal, byOutcome, entries: checkEntries };

  // 未清债务：任务台发现原样消费，再补交付裁决状态；最后统一按 code 排序。
  const debts: RetroDebt[] = board.findings.map((finding) => ({
    code: finding.code,
    severity: finding.severity,
    message: finding.message,
    entityId: finding.entityId,
    closeHint: finding.closeHint,
  }));
  const recordCommand = `rdhub delivery record ${version.name} ship --reason <原因>`;
  if (delivery.state === 'missing') {
    debts.push({
      code: 'delivery_decision_missing',
      severity: 'warning',
      message: `版本「${version.name}」尚未记录交付裁决：无法确认是否交付`,
      entityId: version.id,
      closeHint: recordCommand,
    });
  } else if (delivery.state === 'hold') {
    debts.push({
      code: 'delivery_decision_hold',
      severity: 'warning',
      message: `版本「${version.name}」交付被 hold 暂缓${
        delivery.reason === null ? '' : `：${delivery.reason}`
      }`,
      entityId: version.id,
      closeHint: `确认交付后重新裁决：${recordCommand}`,
    });
  } else if (delivery.state === 'stale') {
    debts.push({
      code: 'delivery_decision_stale',
      severity: 'warning',
      message: `版本「${version.name}」的 ship 裁决记录于 revision ${
        delivery.projectRevision ?? '未知'
      }，当前 ${state.project.revision}：裁决已过期，只能作为历史事实参考`,
      entityId: version.id,
      closeHint: `针对当前 revision 重新裁决：${recordCommand}`,
    });
  }
  debts.sort(compareDebts);

  return {
    schemaVersion: RETRO_SCHEMA_VERSION,
    generatedAt: board.generatedAt,
    projectId: board.projectId,
    revision: board.revision,
    target: {
      id: version.id,
      name: version.name,
      status: version.status,
      description: version.description,
      expectation,
      expectationRevisions,
      progress: {
        value: contract.progress.value,
        accepted: contract.progress.accepted,
        strategyVersion: contract.progress.strategyVersion,
        unknownChildren: [...contract.progress.unknownChildren],
        source: contract.progress.source,
      },
    },
    delivery,
    goals,
    items,
    risks,
    riskSummary,
    checks,
    debts,
  };
}
