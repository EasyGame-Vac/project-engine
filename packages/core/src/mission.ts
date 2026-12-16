import { buildAlignment } from './alignment.js';
import {
  buildVersionBrief,
  type BriefGapCode,
  type BriefVersionQa,
  type BuildWorkBriefOptions,
  type VersionBrief,
} from './brief.js';
import { projectChecks } from './checks.js';
import type { Command } from './commands.js';
import { ProjectCalculator } from './derived.js';
import { DomainError } from './errors.js';
import { isItemActive } from './evolution.js';
import { descendantItemIds, systemIdsOf } from './graph.js';
import { planMetaOfEvent, simulatePlan } from './plan.js';
import {
  currentRiskDisposition,
  isElevatedRiskSeverity,
  riskDispositionLabel,
  riskToday,
} from './risk.js';
import { createSequentialIds, createSystemContext } from './runtime.js';
import { buildThreadRounds } from './thread.js';
import { RISK_ITEM_TYPE, type DomainEvent, type ProjectState } from './types.js';
import type { WorkVerdictId } from './work.js';

/**
 * 版本任务台协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件。
 */
export const MISSION_SCHEMA_VERSION = 'mission/v1' as const;

/**
 * 任务台固定分节 id：与版本开工包的合同分节一一对应。
 *
 * revision 属于信封字段（MissionBoard.revision），不重复列为分节。
 */
export type MissionSectionId =
  | 'delivery'
  | 'expectation'
  | 'goals'
  | 'progress'
  | 'work'
  | 'risks'
  | 'next';

/** 固定分节顺序：版本交付、预期与修订历史、版本目标、进度与验收、可开工与被阻塞、开放风险、下一步建议。 */
export const MISSION_SECTIONS: readonly MissionSectionId[] = [
  'delivery',
  'expectation',
  'goals',
  'progress',
  'work',
  'risks',
  'next',
];

/**
 * 焦点：任务台默认展开的分节。
 *
 * 只做展示归属，不新增领域规则：优先取版本开工包已固定排序的第一条缺口，
 * 再把缺口 code 映射到对应分节；没有缺口时才看下一步建议 / 可开工事项。
 */
export interface MissionFocus {
  section: MissionSectionId;
  /** 分节里的关键实体（事项 / 风险 / 目标 / 版本）；分节级焦点为 null。 */
  entityId: string | null;
  /** 人读理由：只引用合同里已有的事实。 */
  reason: string;
}

/**
 * 后续挂载点：后续任务（发现、变更集等）在任务台上追加内容的位置。
 * mission/v1 只声明协议，不产生内容。
 */
export type MissionMountKind = 'discovery' | 'changes';

export interface MissionMount {
  kind: MissionMountKind;
  /** 挂载内容；mission/v1 还没有内容，字段保持 null。 */
  payload: null;
}

/**
 * 版本任务台：版本级事实的统一只读出口。
 *
 * 合同分节直接复用 VersionBrief（版本交付、预期与修订历史、版本目标、
 * 进度与验收、可开工与被阻塞、开放风险、下一步建议、revision）；
 * 任务台只新增「焦点 + 对齐发现 + 后续挂载点」，避免变成第二套版本开工包。
 */
export interface MissionBoard {
  schemaVersion: typeof MISSION_SCHEMA_VERSION;
  /** 由调用方注入；CLI 注入 state.project.updatedAt，同一 revision 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  /** 完整版本开工包合同：所有分节与派生规则都来自这里，不在此重算。 */
  contract: VersionBrief;
  focus: MissionFocus;
  /** 对齐发现：可解释、可关闭的清单；固定规则与固定排序。 */
  findings: MissionFinding[];
  /** 最近回合：按 work:<itemId>:<revision> 汇总裁决与 handoff 处理状态。 */
  rounds: MissionRound[];
  /** 后续挂载点；mission/v1 固定为空数组，只保留协议位。 */
  mounts: MissionMount[];
}

/** 任务台最多汇总的最近回合数。 */
export const MISSION_ROUND_LIMIT = 10;

/** 回流处理状态：只按 planId 是否出现在事件流判断，不新增存储字段。 */
export type MissionRoundHandoffStatus = 'applied' | 'pending';

/**
 * 一个工作回合的任务台摘要。
 *
 * 全部派生自事件流：work 变更集 id 自带事项与回合 revision，
 * handoff 是否处理按独立变更集 id `handoff:<itemId>:<revision>` 判断。
 */
export interface MissionRound {
  itemId: string;
  itemName: string;
  /** 回合起始 revision。 */
  revision: number;
  workPlanId: string;
  handoffPlanId: string;
  /** 从该回合事件推导的裁决；只作展示，不重新判定门禁。 */
  verdict: WorkVerdictId;
  /** applied：回流变更集已应用；pending：尚未应用。 */
  handoff: MissionRoundHandoffStatus;
}

/**
 * 对齐发现的严重度。
 *
 * 只按「会不会让人误判版本可交付」分级：
 * - blocking：不处理就可能把未对齐的版本当成可交付；
 * - warning：不会直接误判，但应知晓并复核。
 */
export type MissionFindingSeverity = 'blocking' | 'warning';

/** 固定规则；顺序即同一严重度下的输出顺序。 */
export type MissionFindingCode =
  | 'expectation_missing'
  | 'expectation_stale'
  | 'goal_without_active_item'
  | 'active_item_without_goal'
  | 'completed_without_required_evidence'
  | 'unmitigated_high_risk'
  | 'risk_disposition_expired'
  | 'risk_accepted_without_review'
  | 'no_ready_item'
  | 'unknown_progress'
  | 'unconfirmed_qa'
  | 'criterion_check_failed'
  | 'criterion_check_stale'
  | 'promise_alignment_missing'
  | 'promise_alignment_stale'
  | 'promise_clause_uncovered'
  | 'goal_outside_promise';

/**
 * 一条对齐发现。
 *
 * 这是启发式提醒，不是领域不变量：不阻止任何命令、不改变事实状态。
 * 每条都必须说明缺了什么，并给出关闭命令或操作。
 */
export interface MissionFinding {
  code: MissionFindingCode;
  severity: MissionFindingSeverity;
  /** 人读说明：哪条规则、缺了什么。 */
  message: string;
  /** 需要处理或复核的实体 id（版本、目标、事项、风险、Q&A、验收条件）。 */
  entityId: string;
  /** 关闭方式：可执行命令或明确操作。 */
  closeHint: string;
}

/**
 * 固定规则顺序：同一严重度下按此顺序输出。
 *
 * 同一风险只产生一条：处置过期 > 未缓解 > 接受无复核点
 * （blocking 优先于 warning，再按本顺序）。
 */
const FINDING_RULE_ORDER: readonly MissionFindingCode[] = [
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
];

/** 对账发现每类最多展开的明细条数；其余合并为一条摘要。 */
const ALIGNMENT_FINDING_LIMIT = 5;

const FINDING_SEVERITY_RANK: Record<MissionFindingSeverity, number> = {
  blocking: 0,
  warning: 1,
};

/** 固定排序：blocking 在前，再按规则顺序，最后按 entityId。 */
function sortFindings(findings: MissionFinding[]): MissionFinding[] {
  return findings.sort(
    (a, b) =>
      FINDING_SEVERITY_RANK[a.severity] - FINDING_SEVERITY_RANK[b.severity] ||
      FINDING_RULE_ORDER.indexOf(a.code) - FINDING_RULE_ORDER.indexOf(b.code) ||
      a.entityId.localeCompare(b.entityId),
  );
}

// ---------------------------------------------------------------------------
// 对齐发现：固定规则、固定排序；每条可解释、可关闭，不阻止任何命令。
// ---------------------------------------------------------------------------

/** 无 nodeId 的事件按 payload 中的显式引用键关联；plan 保留键不参与。 */
const EVENT_REFERENCE_KEYS = new Set([
  'prerequisiteId',
  'dependentId',
  'itemId',
  'goalId',
  'versionId',
]);

function payloadReferenceIds(payload: Record<string, unknown>): string[] {
  const out: string[] = [];
  const visit = (value: unknown, key: string | null): void => {
    if (key === 'plan') return;
    if (typeof value === 'string') {
      if (key !== null && EVENT_REFERENCE_KEYS.has(key)) out.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, key);
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [childKey, childValue] of Object.entries(value)) {
        visit(childValue, childKey);
      }
    }
  };
  visit(payload, null);
  return out;
}

/**
 * 版本对齐范围：版本自身 + 子树事项 + 该版本的未取消目标 + 关联风险。
 * 与版本开工包的风险 / 变更范围同一口径，用于判断事件是否落在版本内。
 */
function versionAlignmentScope(state: ProjectState, versionId: string): Set<string> {
  const ids = new Set<string>([versionId, ...descendantItemIds(state, versionId)]);
  for (const goal of Object.values(state.goals ?? {})) {
    if (goal.status !== 'cancelled' && goal.scope === 'version' && goal.versionId === versionId) {
      ids.add(goal.id);
    }
  }
  for (const risk of new ProjectCalculator(state).risks()) {
    if (
      ids.has(risk.id) ||
      risk.relatedItemIds.some((id) => ids.has(id)) ||
      risk.relatedGoalIds.some((id) => ids.has(id))
    ) {
      ids.add(risk.id);
    }
  }
  return ids;
}

/** 事件是否落在版本对齐范围：nodeId 命中，或无 nodeId 时显式引用命中。 */
function eventInAlignmentScope(event: DomainEvent, scopeIds: ReadonlySet<string>): boolean {
  if (event.nodeId !== null) return scopeIds.has(event.nodeId);
  return payloadReferenceIds(event.payload).some((id) => scopeIds.has(id));
}

/** 预期最后一次修订的 revision；没有事件锚点时返回 null（不据时间猜测）。 */
function latestExpectationRevision(state: ProjectState, versionId: string): number | null {
  let latest: DomainEvent | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (event.type !== 'version.expectation_changed' || event.nodeId !== versionId) continue;
    if (
      latest === null ||
      event.projectRevision > latest.projectRevision ||
      (event.projectRevision === latest.projectRevision && event.eventId > latest.eventId)
    ) {
      latest = event;
    }
  }
  return latest === null ? null : latest.projectRevision;
}

/**
 * 是否是需要回归预期的对齐事件。
 *
 * 口径：带 plan 元信息的变更集事件，以及推进记录（回合产出）；
 * 普通字段更新不单独触发，避免把每次编辑都算成预期过期。
 */
function isAlignmentChangeEvent(event: DomainEvent): boolean {
  return planMetaOfEvent(event) !== null || event.type === 'progress_record.added';
}

function missionFindings(
  state: ProjectState,
  contract: VersionBrief,
  versionQa: readonly BriefVersionQa[] | undefined,
  today: string,
): MissionFinding[] {
  const findings: MissionFinding[] = [];
  const version = contract.target;
  const calculator = new ProjectCalculator(state);
  const descendantIds = descendantItemIds(state, version.id);
  const workItems = descendantIds
    .map((id) => state.items[id])
    .filter(
      (item) =>
        item !== undefined &&
        item.deletedAt === null &&
        item.type !== RISK_ITEM_TYPE &&
        item.status !== 'completed' &&
        item.status !== 'cancelled',
    );

  const push = (
    code: MissionFindingCode,
    severity: MissionFindingSeverity,
    message: string,
    entityId: string,
    closeHint: string,
  ): void => {
    findings.push({ code, severity, message, entityId, closeHint });
  };

  if (contract.expectation === null) {
    push(
      'expectation_missing',
      'blocking',
      `版本「${version.name}」未定义预期：无法判断交付是否对齐意图`,
      version.id,
      `rdhub expect ${version.name} <预期> --reason <原因>`,
    );
  } else {
    const anchor = latestExpectationRevision(state, version.id);
    if (anchor !== null) {
      const scopeIds = versionAlignmentScope(state, version.id);
      const later = state.events.filter(
        (event) =>
          event.projectId === state.project.id &&
          event.projectRevision > anchor &&
          eventInAlignmentScope(event, scopeIds) &&
          isAlignmentChangeEvent(event),
      );
      if (later.length > 0) {
        const endRevision = Math.max(...later.map((event) => event.projectRevision));
        push(
          'expectation_stale',
          'warning',
          `版本「${version.name}」的预期最后修订于 revision ${anchor}，之后版本范围内仍有 ${later.length} 个变更集/回合事件（至 revision ${endRevision}）：预期可能已不代表当前意图`,
          version.id,
          `复核后修订：rdhub expect ${version.name} <新预期> --reason <原因>；若预期仍成立则无需改动`,
        );
      }
    }
  }

  // 对账发现：只在有交付文本 / 已有记录时提醒；全部是 warning，不改变任何门禁。
  const alignment = buildAlignment(state, version.id, {
    generatedAt: contract.generatedAt,
  });
  const alignHint = `rdhub align ${version.name}`;
  const recordHint = 'rdhub align record <文件>';

  if (
    version.description.trim().length > 0 &&
    contract.goals.length > 0 &&
    alignment.latest === null
  ) {
    push(
      'promise_alignment_missing',
      'warning',
      `版本「${version.name}」已有交付文本与 ${contract.goals.length} 个目标，但没有对账记录：承诺与目标的映射尚未核对`,
      version.id,
      alignHint,
    );
  }

  if (alignment.latest !== null && alignment.status === 'stale') {
    push(
      'promise_alignment_stale',
      'warning',
      `版本「${version.name}」的对账已过期（${alignment.staleReasons.join('、')}）：承诺或目标已变化，请重新对账`,
      version.id,
      recordHint,
    );
  }

  if (alignment.latest !== null) {
    const uncovered = alignment.clauses.filter((clause) => !clause.covered);
    // 每类最多 5 条：超过时最后一条改为合并摘要，仍只带数量，不逐条刷屏。
    const detailCount =
      uncovered.length > ALIGNMENT_FINDING_LIMIT
        ? ALIGNMENT_FINDING_LIMIT - 1
        : uncovered.length;
    for (const clause of uncovered.slice(0, detailCount)) {
      push(
        'promise_clause_uncovered',
        'warning',
        `对账子句「${clause.text}」（${clause.key}）没有覆盖任何当前有效目标：承诺的这条要求没有目标承载`,
        `${version.id}:${clause.key}`,
        recordHint,
      );
    }
    if (uncovered.length > ALIGNMENT_FINDING_LIMIT) {
      push(
        'promise_clause_uncovered',
        'warning',
        `另有 ${uncovered.length - detailCount} 条对账子句没有覆盖任何当前有效目标：已合并，请重新对账`,
        `${version.id}:uncovered`,
        recordHint,
      );
    }

    for (const goal of alignment.unmappedGoals.slice(0, ALIGNMENT_FINDING_LIMIT)) {
      push(
        'goal_outside_promise',
        'warning',
        `版本目标「${goal.name}」未被任何对账子句或支撑目标引用：在当前承诺之外`,
        goal.id,
        recordHint,
      );
    }
  }

  for (const goal of contract.goals) {
    if (goal.status === 'completed' || goal.status === 'cancelled') continue;
    if (goal.activeItemCount > 0) continue;
    push(
      'goal_without_active_item',
      'warning',
      `版本目标「${goal.name}」没有活跃事项承载推进（已挂载 ${goal.itemIds.length} 个）`,
      goal.id,
      `rdhub goal update ${goal.name} --items <事项,...>，或 rdhub active <事项> on`,
    );
  }

  const mounted = new Set<string>();
  for (const goal of Object.values(state.goals ?? {})) {
    if (goal.status === 'cancelled') continue;
    for (const itemId of goal.itemIds) mounted.add(itemId);
  }
  for (const id of descendantIds) {
    const item = state.items[id];
    if (item === undefined || item.deletedAt !== null) continue;
    if (item.type === RISK_ITEM_TYPE) continue;
    if (item.status === 'completed' || item.status === 'cancelled') continue;
    if (!isItemActive(state, id)) continue;
    if (mounted.has(id)) continue;
    push(
      'active_item_without_goal',
      'warning',
      `活跃事项「${item.name}」未挂载任何目标：推进无法归因`,
      id,
      `rdhub goal link <目标> ${item.name}，或 rdhub active ${item.name} off`,
    );
  }

  for (const id of descendantIds) {
    const item = state.items[id];
    if (item === undefined || item.deletedAt !== null) continue;
    if (item.type === RISK_ITEM_TYPE || item.status !== 'completed') continue;
    const acceptance = calculator.acceptance(id);
    const missingEvidence = item.criteria.filter(
      (criterion) => criterion.required && criterion.evidenceIds.length === 0,
    );
    const unmet = acceptance.unmetRequiredCriteria.filter(
      (criterionId) => !missingEvidence.some((criterion) => criterion.id === criterionId),
    );
    if (missingEvidence.length === 0 && unmet.length === 0 && acceptance.incompleteChildren.length === 0) {
      continue;
    }
    const parts: string[] = [];
    if (missingEvidence.length > 0) {
      parts.push(
        `${missingEvidence.length} 条必要验收条件没有证据（${missingEvidence
          .map((criterion) => criterion.description)
          .join('、')}）`,
      );
    }
    if (unmet.length > 0) parts.push(`${unmet.length} 条必要验收条件未满足`);
    if (acceptance.incompleteChildren.length > 0) {
      parts.push(`${acceptance.incompleteChildren.length} 个必要子事项未完成`);
    }
    push(
      'completed_without_required_evidence',
      'blocking',
      `事项「${item.name}」已完成但验收不成立：${parts.join('；')}`,
      id,
      `rdhub evidence ${item.name} --uri <链接> --criterion <条件 id> 补齐证据；或 rdhub reopen ${item.name} 撤回完成`,
    );
  }

  // 验收检查：只遍历版本子树内未取消事项，复用 T1 的 projectChecks 投影。
  // 一条检查事实只产生一条发现；可选条件不进入发现（检查仍保留在事实里）。
  for (const id of descendantIds) {
    const item = state.items[id];
    if (item === undefined || item.deletedAt !== null) continue;
    if (item.status === 'cancelled') continue;
    const criteriaById = new Map(item.criteria.map((criterion) => [criterion.id, criterion]));
    for (const check of projectChecks(state, id)) {
      if (check.outcome !== 'fail' && check.outcome !== 'stale') continue;
      const criterion = criteriaById.get(check.criterionId);
      if (criterion === undefined || !criterion.required) continue;
      const rerun = `rdhub check ${item.name} --criterion ${criterion.id} -- ${
        check.command ?? '<命令>'
      }`;
      if (check.outcome === 'fail') {
        push(
          'criterion_check_failed',
          'blocking',
          `事项「${item.name}」的必要验收条件「${criterion.description}」检查未通过${
            check.exitCode === null ? '' : `（退出码 ${check.exitCode}）`
          }：结论不可作为完成依据`,
          criterion.id,
          `重跑：${rerun}`,
        );
      } else {
        push(
          'criterion_check_stale',
          'warning',
          `事项「${item.name}」的必要验收条件「${criterion.description}」检查已过期：检查早于事项重开或条件重置`,
          criterion.id,
          `重跑：${rerun}`,
        );
      }
    }
  }

  for (const risk of contract.risks) {
    if (!risk.open) continue;
    const disposition = currentRiskDisposition(state, risk.id, today);
    const record = disposition.record;
    const decision = record?.decision ?? null;
    const reviewAt = record?.reviewAt ?? null;
    const elevated = isElevatedRiskSeverity(risk.severity);
    const severityText = risk.severity ?? '严重度未知';

    // 同一风险只出一条：处置过期 > 未缓解 > 接受无复核点。
    if (disposition.status === 'expired') {
      push(
        'risk_disposition_expired',
        elevated ? 'blocking' : 'warning',
        `风险「${risk.name}」（${severityText}）的处置「${riskDispositionLabel(decision)}」已过期${
          reviewAt === null ? '' : `：复核点 ${reviewAt}`
        }；需要重新处置或关闭`,
        risk.id,
        `重新处置：rdhub risk dispose ${risk.name} <accept|mitigate|watch> --reason <原因> --review-at <YYYY-MM-DD>；或 rdhub complete / cancel ${risk.name} --reason <结论>`,
      );
      continue;
    }

    if (elevated && risk.mitigation === null && disposition.status !== 'current') {
      push(
        'unmitigated_high_risk',
        'blocking',
        `高严重度开放风险「${risk.name}」(${risk.severity}) 没有应对措施，也没有有效处置`,
        risk.id,
        `rdhub complete ${risk.name} --reason <结论> 或 rdhub cancel ${risk.name} --reason <原因>；也可在 metadata.mitigation 补充应对，或 rdhub risk dispose ${risk.name} <accept|mitigate|watch> --reason <原因>`,
      );
      continue;
    }

    if (disposition.status === 'current' && decision === 'accept' && reviewAt === null) {
      push(
        'risk_accepted_without_review',
        'warning',
        `风险「${risk.name}」（${severityText}）已接受${
          record?.reason === null || record?.reason === undefined ? '' : `：${record.reason}`
        }，但没有复核点：接受不会自动过期，需明确何时复核`,
        risk.id,
        `rdhub risk dispose ${risk.name} accept --reason <原因> --review-at <YYYY-MM-DD>；或 rdhub complete / cancel ${risk.name} --reason <结论>`,
      );
    }
  }

  if (workItems.length > 0 && contract.readyItems.length === 0) {
    push(
      'no_ready_item',
      'warning',
      `版本「${version.name}」有 ${workItems.length} 个未完成事项，但没有可开工事项：全部被阻塞、暂停或缺少推进条件`,
      version.id,
      `rdhub mission ${version.name} 查看被阻塞事项；完成/取消前置或 rdhub dep rm <前置> <后续>`,
    );
  }

  if (workItems.length > 0 && contract.progress.value === null) {
    const unknown = contract.progress.unknownChildren;
    push(
      'unknown_progress',
      'warning',
      `版本交付进度未知${unknown.length > 0 ? `：无法计算的子项 ${unknown.join('、')}` : ''}（未知不等于 0）`,
      version.id,
      '为叶子事项补充进度：rdhub progress <事项> <0-100>，或配置评估策略',
    );
  }

  for (const qa of versionQa ?? []) {
    if (qa.versionId !== version.id || qa.confirmed) continue;
    push(
      'unconfirmed_qa',
      'warning',
      `版本 Q&A「${qa.question}」尚未确认：讨论中的结论不能作为交付依据`,
      qa.id,
      `rdhub qa confirm ${qa.id}，或 rdhub qa rm ${qa.id}`,
    );
  }

  return sortFindings(findings);
}

/** 缺口 → 分节：只做展示归属，不重新判定严重度或顺序（brief 已固定排序）。 */
const GAP_SECTION: Record<BriefGapCode, MissionSectionId> = {
  missing_version_expectation: 'expectation',
  missing_goal: 'goals',
  missing_required_criterion: 'work',
  missing_system: 'work',
  blocked: 'work',
  unknown_progress: 'progress',
  unmitigated_high_risk: 'risks',
};

function focusOf(contract: VersionBrief): MissionFocus {
  const gap = contract.gaps[0];
  if (gap !== undefined) {
    return {
      section: GAP_SECTION[gap.code],
      entityId: gap.entityId,
      reason: gap.message,
    };
  }

  const advance = contract.nextAdvances[0];
  if (advance !== undefined) {
    return { section: 'next', entityId: advance.nodeId, reason: advance.reason };
  }

  const ready = contract.readyItems[0];
  if (ready !== undefined) {
    return {
      section: 'work',
      entityId: ready.id,
      reason: `可开工事项：「${ready.name}」`,
    };
  }

  return {
    section: 'delivery',
    entityId: contract.target.id,
    reason: '没有待处理缺口或可开工事项：先对照版本预期确认交付',
  };
}

/**
 * 最近回合汇总：每个事项只取 revision 最大的一次 work 变更集。
 *
 * 回合聚合、planId 解析、裁决与回流状态全部复用 thread，避免两套口径。
 * 固定排序：revision 倒序，再按事项 id；最多 MISSION_ROUND_LIMIT 条。
 * 不重建历史状态，也不猜测未落库的回流建议。
 */
function missionRounds(state: ProjectState, versionId: string): MissionRound[] {
  const scope = new Set(descendantItemIds(state, versionId));
  const rounds: MissionRound[] = [];
  for (const [itemId, threadRounds] of buildThreadRounds(state, scope)) {
    const latest = threadRounds[0];
    if (latest === undefined) continue;
    rounds.push({
      itemId,
      itemName: state.items[itemId]?.name ?? itemId,
      revision: latest.revision,
      workPlanId: latest.workPlanId,
      handoffPlanId: latest.handoffPlanId,
      verdict: latest.verdict,
      handoff: latest.handoff,
    });
  }
  return rounds
    .sort((a, b) => b.revision - a.revision || a.itemId.localeCompare(b.itemId))
    .slice(0, MISSION_ROUND_LIMIT);
}

/**
 * 任务台选项：沿用版本开工包选项，另加复核点比较用的 today。
 * today 缺省取 generatedAt 的日期部分，仍不读系统时钟。
 */
export interface BuildMissionOptions extends BuildWorkBriefOptions {
  today?: string;
}

/**
 * 生成版本任务台。
 *
 * 纯函数、只读：
 * - 版本按 id / 唯一名称解析，失败即抛错（不存在 NODE_NOT_FOUND，重名 DUPLICATE 并给候选）；
 * - 合同分节直接复用 buildVersionBrief：进度、验收、目标评估、风险与下一步建议
 *   仍由 ProjectCalculator / evaluateVersion / nextAdvances 计算，不复制规则；
 * - 未知进度保持 null，不按 0 兜底；
 * - generatedAt / today 由调用方注入，所有列表固定排序。
 */
export function buildMissionBoard(
  state: ProjectState,
  target: string,
  options: BuildMissionOptions,
): MissionBoard {
  const contract = buildVersionBrief(state, target, options);
  return {
    schemaVersion: MISSION_SCHEMA_VERSION,
    generatedAt: contract.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    contract,
    focus: focusOf(contract),
    findings: missionFindings(
      state,
      contract,
      options.versionQa,
      riskToday(options.today, contract.generatedAt),
    ),
    rounds: missionRounds(state, contract.target.id),
    mounts: [],
  };
}

// ---------------------------------------------------------------------------
// 任务台变更集：发现 → 可逆命令骨架
// ---------------------------------------------------------------------------

/** 占位内容统一以 TODO 开头：plan check 会把它当成 blocking，直到人补全业务判断。 */
const TODO_PREFIX = 'TODO: ';

function todoText(value: string): string {
  return `${TODO_PREFIX}${value}`;
}

/**
 * 从任务台发现生成变更集骨架。
 *
 * 约束：
 * - 只生成可逆命令，绝不生成 complete_node / cancel_node / delete_node；
 * - 能从 state 唯一确定的字段直接填（实体 id、验收条件 id、唯一系统归属），
 *   需要业务判断的字段写 `TODO:` 占位（预期内容、目标名称、证据链接、应对措施…）；
 * - 多个候选目标或系统时不猜：宁可少一条命令，也不替人做选择；
 * - 生成后立即 simulatePlan 预演；失败时抛错，调用方拿不到半成品。
 *
 * 纯函数：不写回 state；预演只消耗本地注入的 id / 时钟。
 */
export function draftMissionPlan(state: ProjectState, versionId: string): Command[] {
  const board = buildMissionBoard(state, versionId, {
    generatedAt: state.project.updatedAt,
  });
  const version = board.contract.target;
  const commands: Command[] = [];
  const goals = Object.values(state.goals ?? {}).filter(
    (goal) =>
      goal.status !== 'cancelled' &&
      goal.status !== 'completed' &&
      goal.versionId === version.id,
  );
  const systems = Object.values(state.systems ?? {}).filter(
    (system) => system.deletedAt === null,
  );

  for (const finding of board.findings) {
    switch (finding.code) {
      case 'expectation_missing':
      case 'expectation_stale': {
        commands.push({
          type: 'set_version_expectation',
          versionId: version.id,
          expectation: todoText(`${version.name} 的版本预期`),
          reason: todoText('为什么修订预期'),
        });
        break;
      }

      case 'active_item_without_goal': {
        const item = state.items[finding.entityId];
        if (item === undefined || item.deletedAt !== null) break;

        // 目标：恰好一个候选才挂载；没有目标时建一个 TODO 目标；多个候选不猜。
        if (goals.length === 1) {
          commands.push({
            type: 'link_goal_item',
            goalId: goals[0]!.id,
            nodeId: item.id,
          });
        } else if (goals.length === 0) {
          commands.push({
            type: 'create_goal',
            scope: 'version',
            versionId: version.id,
            name: todoText('目标名称'),
            content: todoText('目标内容'),
            kind: 'implementation',
            itemIds: [item.id],
          });
        }

        // 系统：恰好一个未归属候选才关联；多个候选不猜。
        const linked = new Set(systemIdsOf(state, item.id));
        const systemCandidates = systems.filter((system) => !linked.has(system.id));
        if (systemCandidates.length === 1) {
          commands.push({
            type: 'link_system',
            nodeId: item.id,
            systemId: systemCandidates[0]!.id,
          });
        }
        break;
      }

      case 'goal_without_active_item': {
        const goal = state.goals?.[finding.entityId];
        if (goal === undefined) break;
        if (goal.itemIds.length === 1) {
          // 目标下只有一个事项：激活它是唯一候选动作，但是否该激活仍需人确认。
          commands.push({
            type: 'set_item_active',
            nodeId: goal.itemIds[0]!,
            active: true,
            reason: todoText('确认该事项应激活'),
          });
        } else if (goal.itemIds.length === 0) {
          commands.push({
            type: 'create_node',
            parentId: version.id,
            input: {
              name: todoText(`承载「${goal.name}」的事项`),
              goal: todoText('一句话目标'),
              metadata: { todo: true },
            },
          });
        }
        // 多个候选事项：不猜。
        break;
      }

      case 'completed_without_required_evidence': {
        const item = state.items[finding.entityId];
        if (item === undefined || item.deletedAt !== null) break;
        // 验收条件 id 是唯一确定的；证据链接与说明必须由人提供。
        const criterionIds = item.criteria
          .filter((criterion) => criterion.required && criterion.evidenceIds.length === 0)
          .map((criterion) => criterion.id);
        commands.push({
          type: 'submit_evidence',
          nodeId: item.id,
          uri: todoText('证据链接或路径'),
          description: todoText('证据说明'),
          ...(criterionIds.length === 0 ? {} : { criterionIds }),
        });
        break;
      }

      case 'unmitigated_high_risk': {
        const risk = state.items[finding.entityId];
        if (risk === undefined || risk.deletedAt !== null) break;
        // metadata 是整体替换：保留原字段，只把应对措施留成 TODO。
        commands.push({
          type: 'update_node',
          nodeId: risk.id,
          patch: {
            metadata: {
              ...risk.metadata,
              mitigation: todoText('应对措施'),
            },
          },
        });
        break;
      }

      // no_ready_item / unknown_progress / unconfirmed_qa 没有唯一安全且可逆的命令模板：
      // 需要人决定移除哪条依赖、填什么进度、如何确认 Q&A，交给任务台提示而不是猜。
      default:
        break;
    }
  }

  // 没有可落地命令时也给一个合法的 TODO 骨架，保证后续 plan check 不是空计划。
  if (commands.length === 0) {
    commands.push({
      type: 'create_goal',
      scope: 'version',
      versionId: version.id,
      name: todoText('目标名称'),
      content: todoText('目标内容'),
      kind: 'implementation',
    });
  }

  // 预演：失败不输出（fail fast），避免把不可应用的半成品交给 plan check / apply。
  const simulation = simulatePlan(
    state,
    commands,
    createSystemContext({
      ids: createSequentialIds(),
      clock: () => state.project.updatedAt,
      actor: { id: 'mission-plan', type: 'agent' },
    }),
  );
  if (!simulation.ok) {
    const failure = simulation.failure!;
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `任务台变更集预演失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`,
      { versionId: version.id, failure },
    );
  }
  return commands;
}
