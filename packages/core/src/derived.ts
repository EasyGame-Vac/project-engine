import { DomainError } from './errors.js';
import {
  childItemIds,
  entityKind,
  getItem,
  getSystem,
  itemParentId,
  linkedItemIds,
  systemIdsOf,
  tryGetItem,
  versionItemIds,
} from './graph.js';
import { findExpectation } from './evolution.js';
import { projectChecks, evaluateWitnessGates } from './checks.js';
import type {
  AcceptanceResult,
  BlockedReason,
  Criterion,
  ItemReadModel,
  ItemRecord,
  LifecycleStatus,
  ProgressResult,
  ProjectReadModel,
  ProjectState,
  ProjectSummary,
  RiskSeverity,
  RiskView,
  SystemReadModel,
  VersionReadModel,
} from './types.js';
import { LIFECYCLE_STATUSES, RISK_ITEM_TYPE, RISK_SEVERITIES } from './types.js';

/**
 * 派生计算选项。两项都必须显式、可追溯，不能让调用方「顺手兜底」。
 * - cancelledPolicy: exclude（默认，范围缩减）/ include（按 0% 计入）
 * - unknownPolicy: propagate（默认，未知向外传播）/ ignore（按 0% 计入）
 */
export interface DerivedOptions {
  cancelledPolicy?: 'exclude' | 'include';
  unknownPolicy?: 'propagate' | 'ignore';
}

const DEFAULT_OPTIONS: Required<DerivedOptions> = {
  cancelledPolicy: 'exclude',
  unknownPolicy: 'propagate',
};

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function readNumber(config: Record<string, unknown>, key: string, entityId: string): number {
  const value = config[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DomainError('INVALID_CONFIG', `实体 ${entityId} 的评估配置缺少数值字段 ${key}`, {
      entityId,
      key,
    });
  }
  return value;
}

/** 派生计算器：一次快照内所有计算共享 memo；只读，不修改 state。 */
export class ProjectCalculator {
  private readonly options: Required<DerivedOptions>;
  private readonly progressMemo = new Map<string, ProgressResult>();
  private readonly acceptanceMemo = new Map<string, AcceptanceResult>();
  private readonly blockedMemo = new Map<string, BlockedReason[]>();

  constructor(
    private readonly state: ProjectState,
    options: DerivedOptions = {},
  ) {
    this.options = {
      cancelledPolicy: options.cancelledPolicy ?? DEFAULT_OPTIONS.cancelledPolicy,
      unknownPolicy: options.unknownPolicy ?? DEFAULT_OPTIONS.unknownPolicy,
    };
  }

  get strategyVersion(): string {
    return `weighted/v1|cancelled=${this.options.cancelledPolicy}|unknown=${this.options.unknownPolicy}`;
  }

  /** 事项进度；传入系统 id 时按系统口径（关联事项聚合）计算。 */
  progress(id: string): ProgressResult {
    const cached = this.progressMemo.get(id);
    if (cached) return cached;
    const kind = entityKind(this.state, id);
    if (kind === 'system') {
      const result = this.systemProgress(id);
      this.progressMemo.set(id, result);
      return result;
    }
    if (kind === 'version') {
      const result = this.versionProgress(id);
      this.progressMemo.set(id, result);
      return result;
    }
    if (kind !== 'item') {
      throw new DomainError('NODE_NOT_FOUND', `实体没有工作进度：${id}`, { entityId: id });
    }
    const result = this.computeItemProgress(getItem(this.state, id));
    this.progressMemo.set(id, result);
    return result;
  }

  /** 版本进度：直接归属的事项按权重聚合；无事项时为未知。 */
  versionProgress(versionId: string): ProgressResult {
    const kids = versionItemIds(this.state, versionId);
    if (kids.length === 0) {
      return {
        value: null,
        accepted: false,
        strategyVersion: this.strategyVersion,
        unknownChildren: [],
        source: 'weighted',
      };
    }
    return this.aggregate(kids, this.acceptance(versionId).accepted);
  }

  /**
   * 系统进度：关联事项按权重自动聚合。
   * 事项有自身进度时用自身进度；没有单独估算时按状态兜底（完成=100%，其余=0%），
   * 避免系统因为部分事项没有 measuredProgress 而显示「未知」。
   * 缺陷、风险与已取消事项不参与。
   */
  systemProgress(systemId: string): ProgressResult {
    const system = getSystem(this.state, systemId);
    const accepted = this.acceptance(systemId).accepted;
    const kids = linkedItemIds(this.state, systemId).filter((id) => {
      const item = this.state.items[id];
      return (
        !!item &&
        item.status !== 'cancelled' &&
        item.type !== 'defect' &&
        item.type !== RISK_ITEM_TYPE
      );
    });
    if (kids.length === 0) {
      return {
        value: null,
        accepted,
        strategyVersion: this.strategyVersion,
        unknownChildren: [],
        source: 'weighted',
      };
    }
    let totalWeight = 0;
    let earned = 0;
    for (const kid of kids) {
      const item = getItem(this.state, kid);
      if (item.weight <= 0) {
        throw new DomainError('INVARIANT_VIOLATION', `事项权重必须大于 0：${kid}`, {
          itemId: kid,
          weight: item.weight,
        });
      }
      const measured = this.progress(kid).value;
      const value = measured !== null ? measured : item.status === 'completed' ? 1 : 0;
      totalWeight += item.weight;
      earned += item.weight * value;
    }
    return {
      value: totalWeight > 0 ? clamp01(earned / totalWeight) : null,
      accepted,
      strategyVersion: this.strategyVersion,
      unknownChildren: [],
      source: 'weighted',
    };
  }

  private computeItemProgress(item: ItemRecord): ProgressResult {
    const accepted = this.acceptance(item.id).accepted;
    if (item.status === 'cancelled') {
      return {
        value: null,
        accepted,
        strategyVersion: this.strategyVersion,
        unknownChildren: [],
        source: 'status',
      };
    }
    if (item.status === 'completed') {
      return {
        value: 1,
        accepted,
        strategyVersion: this.strategyVersion,
        unknownChildren: [],
        source: 'status',
      };
    }
    const kids = childItemIds(this.state, item.id);
    if (kids.length === 0) return this.leafProgress(item, accepted);
    return this.aggregate(kids, accepted);
  }

  /** 容器 / 系统 / 版本共用的加权聚合口径。 */
  private aggregate(kids: readonly string[], accepted: boolean): ProgressResult {
    let totalWeight = 0;
    let earned = 0;
    const unknownChildren: string[] = [];
    for (const kid of kids) {
      const child = getItem(this.state, kid);
      // 风险是登记项而不是交付物：不进入进度分母，与缺陷在系统进度中的处理一致。
      if (child.type === RISK_ITEM_TYPE) continue;
      if (child.weight <= 0) {
        throw new DomainError('INVARIANT_VIOLATION', `事项权重必须大于 0：${kid}`, {
          itemId: kid,
          weight: child.weight,
        });
      }
      let value: number | null;
      if (child.status === 'cancelled') {
        if (this.options.cancelledPolicy === 'exclude') continue;
        value = 0;
      } else {
        value = this.progress(kid).value;
      }
      totalWeight += child.weight;
      if (value === null) unknownChildren.push(kid);
      else earned += child.weight * value;
    }
    if (totalWeight <= 0) {
      return {
        value: null,
        accepted,
        strategyVersion: this.strategyVersion,
        // 风险不参与交付，也不应被当成「未知范围」；保留已取消事项的既有口径。
        unknownChildren: kids.filter((kid) => getItem(this.state, kid).type !== RISK_ITEM_TYPE),
        source: 'weighted',
      };
    }
    if (unknownChildren.length > 0 && this.options.unknownPolicy === 'propagate') {
      return {
        value: null,
        accepted,
        strategyVersion: this.strategyVersion,
        unknownChildren,
        source: 'weighted',
      };
    }
    return {
      value: clamp01(earned / totalWeight),
      accepted,
      strategyVersion: this.strategyVersion,
      unknownChildren,
      source: 'weighted',
    };
  }

  /** 叶事项按自身策略求值。 */
  private leafProgress(item: ItemRecord, accepted: boolean): ProgressResult {
    const strategy = item.evaluation.type;
    const base = {
      accepted,
      unknownChildren: [] as string[],
      source: 'measured' as const,
    };
    const version = `${strategy}/v1`;
    switch (strategy) {
      case 'manual': {
        const measured = item.measuredProgress;
        if (measured === null) return { ...base, value: null, strategyVersion: version };
        if (measured < 0 || measured > 1) {
          throw new DomainError('INVARIANT_VIOLATION', `人工进度必须在 0~1 之间：${item.id}`, {
            itemId: item.id,
            measured,
          });
        }
        return { ...base, value: measured, strategyVersion: version };
      }
      case 'metric': {
        const current = readNumber(item.evaluation.config, 'current', item.id);
        const target = readNumber(item.evaluation.config, 'target', item.id);
        if (target <= 0) {
          throw new DomainError('INVALID_CONFIG', `metric 目标值必须大于 0：${item.id}`, {
            itemId: item.id,
            target,
          });
        }
        return { ...base, value: clamp01(current / target), strategyVersion: version, source: 'strategy' };
      }
      case 'milestone': {
        const achieved = item.evaluation.config['achieved'];
        if (typeof achieved !== 'boolean') {
          throw new DomainError('INVALID_CONFIG', `milestone 需要布尔字段 achieved：${item.id}`, {
            itemId: item.id,
          });
        }
        return { ...base, value: achieved ? 1 : 0, strategyVersion: version, source: 'strategy' };
      }
      case 'checklist': {
        if (item.criteria.length === 0) return { ...base, value: null, strategyVersion: version };
        const met = item.criteria.filter((c) => c.status === 'met').length;
        return {
          ...base,
          value: clamp01(met / item.criteria.length),
          strategyVersion: version,
          source: 'strategy',
        };
      }
      case 'evidence': {
        const required = item.criteria.filter((c) => c.required);
        if (required.length === 0) return { ...base, value: null, strategyVersion: version };
        const backed = required.filter((c) => c.evidenceIds.length > 0).length;
        return {
          ...base,
          value: clamp01(backed / required.length),
          strategyVersion: version,
          source: 'strategy',
        };
      }
      case 'weighted':
        throw new DomainError(
          'INVALID_CONFIG',
          `叶事项不能使用 weighted 策略，请改用 manual/metric/milestone/checklist/evidence：${item.id}`,
          { itemId: item.id },
        );
      default:
        throw new DomainError('INVALID_CONFIG', `未知进度策略：${String(strategy)}`, {
          itemId: item.id,
          strategy,
        });
    }
  }

  /** 验收：自身必要条件全部满足，且必要子事项全部 completed。 */
  acceptance(entityId: string): AcceptanceResult {
    const cached = this.acceptanceMemo.get(entityId);
    if (cached) return cached;
    const kind = entityKind(this.state, entityId);
    const criteria: Criterion[] =
      kind === 'item'
        ? getItem(this.state, entityId).criteria
        : kind === 'system'
          ? getSystem(this.state, entityId).criteria
          : [];
    const unmetRequiredCriteria: string[] = [];
    const unmetDescriptions: string[] = [];
    for (const criterion of criteria) {
      if (criterion.required && criterion.status !== 'met') {
        unmetRequiredCriteria.push(criterion.id);
        unmetDescriptions.push(criterion.description);
      }
    }
    // 检查是追加事实：没有检查记录的条件完全沿用原有状态口径。
    const checked = kind === 'item' || kind === 'system' ? projectChecks(this.state, entityId) : [];
    const checkById = new Map(checked.map((entry) => [entry.criterionId, entry]));
    const failedCheckDescriptions: string[] = [];
    const staleCheckDescriptions: string[] = [];
    for (const criterion of criteria) {
      if (!criterion.required) continue;
      const check = checkById.get(criterion.id);
      if (check === undefined) continue;
      const descriptions =
        check.outcome === 'fail'
          ? failedCheckDescriptions
          : check.outcome === 'stale'
            ? staleCheckDescriptions
            : null;
      if (descriptions === null) continue;
      descriptions.push(criterion.description);
      if (!unmetRequiredCriteria.includes(criterion.id)) unmetRequiredCriteria.push(criterion.id);
    }
    // 显式绑定的见证是必要条件的追加约束：必须匹配且通过。
    // 未绑定条件不产生条目，完全沿用上面的原逻辑。
    const witnessReasons: string[] = [];
    if (kind === 'item' || kind === 'system') {
      const criterionById = new Map(criteria.map((criterion) => [criterion.id, criterion]));
      for (const gate of evaluateWitnessGates(this.state, entityId, checked)) {
        const criterion = criterionById.get(gate.criterionId);
        if (criterion === undefined || !criterion.required) continue;
        if (gate.status === 'passed') continue;
        const next = `rdhub witness run ${entityId} --criterion ${gate.criterionId}`;
        const detail =
          gate.status === 'not_run'
            ? '见证未运行'
            : gate.status === 'command_mismatch'
              ? `见证未运行（命令不一致：绑定命令 ${gate.command}，最近检查命令 ${gate.latestCommand ?? '（无）'}）`
              : `见证未通过（退出码 ${gate.matchedExitCode ?? '（无）'}，期望 ${gate.expectedExitCode}）`;
        witnessReasons.push(`必要验收条件的${detail}：${gate.description}（下一条：${next}）`);
        if (!unmetRequiredCriteria.includes(gate.criterionId)) {
          unmetRequiredCriteria.push(gate.criterionId);
        }
      }
    }
    const incompleteChildren: string[] = [];
    const incompleteNames: string[] = [];
    // 版本只统计直接归属的事项；系统关联不能重复计入，也不递归展开子事项。
    const relevantChildren =
      kind === 'system'
        ? linkedItemIds(this.state, entityId)
        : kind === 'item'
          ? childItemIds(this.state, entityId)
          : kind === 'version'
            ? versionItemIds(this.state, entityId)
            : [];
    for (const kid of relevantChildren) {
      const child = getItem(this.state, kid);
      if (child.status === 'cancelled') continue;
      if (child.status !== 'completed') {
        incompleteChildren.push(kid);
        incompleteNames.push(child.name);
      }
    }
    const reasons: string[] = [];
    if (unmetDescriptions.length > 0) {
      reasons.push(`必要验收条件未满足：${unmetDescriptions.join('、')}`);
    }
    if (incompleteNames.length > 0) {
      reasons.push(`必要子目标未完成：${incompleteNames.join('、')}`);
    }
    if (failedCheckDescriptions.length > 0) {
      reasons.push(`必要验收条件的检查未通过：${failedCheckDescriptions.join('、')}`);
    }
    if (staleCheckDescriptions.length > 0) {
      reasons.push(`必要验收条件的检查已过期：${staleCheckDescriptions.join('、')}`);
    }
    reasons.push(...witnessReasons);
    const result: AcceptanceResult = {
      accepted: reasons.length === 0,
      unmetRequiredCriteria,
      incompleteChildren,
      reasons,
    };
    this.acceptanceMemo.set(entityId, result);
    return result;
  }

  /** 阻塞：直接前置未完成，可递归追到根因。 */
  blockedBy(itemId: string): BlockedReason[] {
    const cached = this.blockedMemo.get(itemId);
    if (cached) return cached;
    const reasons: BlockedReason[] = [];
    for (const edge of this.state.dependencies) {
      if (edge.dependentId !== itemId) continue;
      const prereq = tryGetItem(this.state, edge.prerequisiteId);
      if (!prereq || prereq.deletedAt !== null) {
        reasons.push({
          prerequisiteId: edge.prerequisiteId,
          type: 'prerequisite_missing',
          rootCauseId: null,
        });
        continue;
      }
      if (prereq.status === 'cancelled') {
        reasons.push({
          prerequisiteId: prereq.id,
          type: 'prerequisite_cancelled',
          rootCauseId: null,
        });
        continue;
      }
      if (prereq.status !== 'completed') {
        reasons.push({
          prerequisiteId: prereq.id,
          type: 'prerequisite_incomplete',
          rootCauseId: this.rootBlockedCause(prereq.id, new Set([itemId])),
        });
      }
    }
    this.blockedMemo.set(itemId, reasons);
    return reasons;
  }

  private rootBlockedCause(itemId: string, seen: Set<string>): string {
    if (seen.has(itemId)) return itemId;
    seen.add(itemId);
    for (const edge of this.state.dependencies) {
      if (edge.dependentId !== itemId) continue;
      const prereq = tryGetItem(this.state, edge.prerequisiteId);
      if (!prereq || prereq.deletedAt !== null) return edge.prerequisiteId;
      if (prereq.status !== 'completed' && prereq.status !== 'cancelled') {
        return this.rootBlockedCause(prereq.id, seen);
      }
    }
    return itemId;
  }

  /** 可执行：未进入终态、非草稿/暂停、是叶子、且无未完成前置。 */
  isReady(entityId: string): boolean {
    if (entityKind(this.state, entityId) !== 'item') return false;
    const item = getItem(this.state, entityId);
    if (item.status === 'draft' || item.status === 'paused') return false;
    if (item.status === 'completed' || item.status === 'cancelled') return false;
    if (childItemIds(this.state, entityId).length > 0) return false;
    return this.blockedBy(entityId).length === 0;
  }

  /**
   * 风险视图：风险复用事项实体（type='risk'），不新增表。
   * 返回所有未删除的风险（含已关闭），开放风险在 ProjectSummary.openRiskIds 中汇总。
   * metadata 是开放字典：只有通过校验的值进入视图，非法条目记录到 ignoredMetadataKeys 后忽略。
   */
  risks(): RiskView[] {
    return Object.values(this.state.items)
      .filter((item) => item.deletedAt === null && item.type === RISK_ITEM_TYPE)
      .map((item) => this.toRiskView(item))
      .sort(compareRisks);
  }

  private toRiskView(item: ItemRecord): RiskView {
    const ignoredMetadataKeys: string[] = [];
    const severity = readRiskSeverity(item.metadata['severity'], ignoredMetadataKeys);
    const mitigation = readRiskMitigation(item.metadata['mitigation'], ignoredMetadataKeys);
    const relatedItemIds = readRiskRelatedItemIds(this.state, item, ignoredMetadataKeys);
    const relatedGoalIds = Object.values(this.state.goals ?? {})
      .filter((goal) => goal.status !== 'cancelled' && goal.itemIds.includes(item.id))
      .map((goal) => goal.id)
      .sort();
    return {
      id: item.id,
      name: item.name,
      goal: item.goal,
      status: item.status,
      severity,
      owner: item.owner,
      open: item.status !== 'completed' && item.status !== 'cancelled',
      mitigation,
      relatedItemIds,
      relatedGoalIds,
      evidenceCount: item.evidence.length,
      parentId: itemParentId(this.state, item.id),
      ignoredMetadataKeys,
    };
  }

  private toItemReadModel(item: ItemRecord): ItemReadModel {
    const parent = this.state.itemParents.find((link) => link.itemId === item.id);
    return {
      ...item,
      parentId: parent?.parentId ?? null,
      criteria: item.criteria.map((c) => ({ ...c, evidenceIds: [...c.evidenceIds] })),
      evidence: item.evidence.map((e) => ({ ...e, criterionIds: [...e.criterionIds] })),
      constraints: [...item.constraints],
      evaluation: { type: item.evaluation.type, config: { ...item.evaluation.config } },
      metadata: { ...item.metadata },
      progress: this.progress(item.id),
      acceptance: this.acceptance(item.id),
      blockedBy: this.blockedBy(item.id),
      ready: this.isReady(item.id),
      systemIds: systemIdsOf(this.state, item.id),
      children: childItemIds(this.state, item.id).map((kid) =>
        this.toItemReadModel(getItem(this.state, kid)),
      ),
    };
  }

  toSystemReadModel(systemId: string): SystemReadModel {
    const system = getSystem(this.state, systemId);
    return {
      ...system,
      criteria: system.criteria.map((c) => ({ ...c, evidenceIds: [...c.evidenceIds] })),
      evidence: system.evidence.map((e) => ({ ...e, criterionIds: [...e.criterionIds] })),
      metadata: { ...system.metadata },
      progress: this.systemProgress(systemId),
      itemIds: linkedItemIds(this.state, systemId),
      relations: (this.state.systemRelations ?? []).filter(
        (relation) =>
          relation.fromSystemId === systemId || relation.toSystemId === systemId,
      ),
    };
  }

  toVersionReadModel(versionId: string): VersionReadModel {
    const version = this.state.versions[versionId];
    if (!version || version.deletedAt !== null) {
      throw new DomainError('INVALID_ARGUMENT', `版本不存在：${versionId}`, { versionId });
    }
    const itemIds = versionItemIds(this.state, versionId);
    const expectation = findExpectation(this.state, 'version', versionId)?.current ?? null;
    const readiness: VersionReadModel['readiness'] =
      expectation === null || itemIds.length === 0
        ? 'unknown'
        : itemIds.every((id) => getItem(this.state, id).status === 'completed')
          ? 'ready'
          : 'incomplete';
    return {
      ...version,
      metadata: { ...version.metadata },
      itemIds,
      readiness,
      expectation,
    };
  }

  /** 顶层读模型：实体各自成列表，不再是一棵统一树。 */
  readModel(): ProjectReadModel {
    const roots = Object.values(this.state.versions)
      .filter((version) => version.deletedAt === null)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
      .flatMap((version) => versionItemIds(this.state, version.id));
    const seen = new Set<string>();
    const items: ItemReadModel[] = [];
    for (const id of roots) {
      if (seen.has(id)) continue;
      seen.add(id);
      items.push(this.toItemReadModel(getItem(this.state, id)));
    }
    for (const id of Object.keys(this.state.items)) {
      if (seen.has(id) || this.state.items[id]?.deletedAt !== null) continue;
      const parent = this.state.itemParents.find((link) => link.itemId === id)?.parentId;
      if (parent !== undefined && this.state.items[parent]) continue;
      seen.add(id);
      items.push(this.toItemReadModel(getItem(this.state, id)));
    }
    return {
      project: { ...this.state.project },
      items,
      systems: Object.values(this.state.systems)
        .filter((system) => system.deletedAt === null && system.status !== 'cancelled')
        .map((system) => this.toSystemReadModel(system.id)),
      versions: Object.values(this.state.versions)
        .filter((version) => version.deletedAt === null)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
        .map((version) => this.toVersionReadModel(version.id)),
      summary: this.summary(),
      strategyVersion: this.strategyVersion,
    };
  }

  /** 单个事项子树视图。 */
  subtree(itemId: string): ItemReadModel {
    return this.toItemReadModel(getItem(this.state, itemId));
  }

  /**
   * 视图便利：把拆分的事项森林拼成一棵临时的 UI 树。
   * 这不是新的读模型，也不入库；规范读模型仍是 readModel() 返回的 ProjectReadModel。
   */
  itemTree(): ItemReadModel {
    const model = this.readModel();
    // readModel 会把没有父事项的根实体也列出来；根节点本身是项目容器，不能再当自己的孩子。
    // 但它下面挂在项目根的事项要提升到合成根下，否则会整棵子树消失。
    const children: ItemReadModel[] = [];
    const seen = new Set<string>();
    for (const item of model.items) {
      const list = item.id === model.project.rootId ? item.children : [item];
      for (const child of list) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        children.push(child);
      }
    }
    return {
      id: model.project.rootId,
      projectId: model.project.id,
      name: model.project.name,
      goal: '',
      type: 'root',
      status: 'not_started',
      weight: 1,
      sortOrder: 0,
      criteria: [],
      evidence: [],
      constraints: [],
      evaluation: { type: 'weighted', config: {} },
      metadata: {},
      measuredProgress: null,
      owner: null,
      plannedStart: null,
      plannedEnd: null,
      version: 0,
      reopenedCount: 0,
      completedAt: null,
      createdAt: model.project.createdAt,
      updatedAt: model.project.updatedAt,
      deletedAt: null,
      parentId: null,
      progress: this.aggregate(
        children.map((item) => item.id),
        false,
      ),
      acceptance: {
        accepted: false,
        unmetRequiredCriteria: [],
        incompleteChildren: [],
        reasons: [],
      },
      blockedBy: [],
      ready: false,
      systemIds: [],
      children,
    };
  }

  summary(): ProjectSummary {
    const statusCounts = Object.fromEntries(
      LIFECYCLE_STATUSES.map((status) => [status, 0]),
    ) as Record<LifecycleStatus, number>;
    let itemCount = 0;
    let leafItemCount = 0;
    let unknownLeafCount = 0;
    const readyIds: string[] = [];
    const blockedIds: string[] = [];
    for (const item of Object.values(this.state.items)) {
      if (item.deletedAt !== null) continue;
      itemCount += 1;
      statusCounts[item.status] += 1;
      if (childItemIds(this.state, item.id).length === 0) {
        leafItemCount += 1;
        // 与 aggregate 一致：风险不参与交付进度，取消项不算未知；
        // 复用 progress memo，避免为统计重复递归。
        if (
          item.status !== 'cancelled' &&
          item.type !== RISK_ITEM_TYPE &&
          this.progress(item.id).value === null
        ) {
          unknownLeafCount += 1;
        }
      }
      if (this.isReady(item.id)) readyIds.push(item.id);
      if (this.blockedBy(item.id).length > 0) blockedIds.push(item.id);
    }
    return {
      projectId: this.state.project.id,
      revision: this.state.project.revision,
      itemCount,
      leafItemCount,
      systemCount: Object.values(this.state.systems).filter((s) => s.deletedAt === null).length,
      versionCount: Object.values(this.state.versions).filter((v) => v.deletedAt === null).length,
      statusCounts,
      nodeCount: itemCount,
      leafCount: leafItemCount,
      unknownLeafCount,
      readyIds,
      blockedIds,
      openRiskIds: this.risks()
        .filter((risk) => risk.open)
        .map((risk) => risk.id),
    };
  }
}

const RISK_SEVERITY_RANK: Record<RiskSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

/** 开放风险优先，其次按严重度从高到低，最后按 id 保证稳定顺序。 */
function compareRisks(a: RiskView, b: RiskView): number {
  if (a.open !== b.open) return a.open ? -1 : 1;
  const rankA = a.severity === null ? 0 : RISK_SEVERITY_RANK[a.severity];
  const rankB = b.severity === null ? 0 : RISK_SEVERITY_RANK[b.severity];
  if (rankA !== rankB) return rankB - rankA;
  return a.id.localeCompare(b.id);
}

function readRiskSeverity(raw: unknown, ignored: string[]): RiskSeverity | null {
  if (raw === undefined) return null;
  if (typeof raw === 'string' && (RISK_SEVERITIES as readonly string[]).includes(raw)) {
    return raw as RiskSeverity;
  }
  ignored.push('severity');
  return null;
}

function readRiskMitigation(raw: unknown, ignored: string[]): string | null {
  if (raw === undefined) return null;
  if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim();
  ignored.push('mitigation');
  return null;
}

/** 只保留真实存在、未删除且非自身的关联事项；其余条目显式记录后忽略。 */
function readRiskRelatedItemIds(
  state: ProjectState,
  risk: ItemRecord,
  ignored: string[],
): string[] {
  const raw = risk.metadata['relatedItemIds'];
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    ignored.push('relatedItemIds');
    return [];
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, index) => {
    if (typeof entry !== 'string') {
      ignored.push(`relatedItemIds[${index}]`);
      return;
    }
    const target = state.items[entry];
    if (entry === risk.id || !target || target.deletedAt !== null) {
      ignored.push(`relatedItemIds[${index}]`);
      return;
    }
    if (seen.has(entry)) return;
    seen.add(entry);
    ids.push(entry);
  });
  return ids;
}

export function createCalculator(state: ProjectState, options?: DerivedOptions): ProjectCalculator {
  return new ProjectCalculator(state, options);
}

/** 验收条件工具：所有必要条件是否都有证据。 */
export function requiredCriteriaBacked(criteria: readonly Criterion[]): boolean {
  return criteria.filter((c) => c.required).every((c) => c.evidenceIds.length > 0);
}
