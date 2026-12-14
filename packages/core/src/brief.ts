import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { childItemIds, itemParentId } from './graph.js';
import type {
  AcceptanceResult,
  BlockedReasonType,
  CriterionStatus,
  Evidence,
  ItemRecord,
  LifecycleStatus,
  ProgressResult,
  ProjectState,
} from './types.js';

/**
 * 开工包协议版本。
 *
 * 只读投影：字段一旦发布就向后兼容，只能新增；破坏性变更才升级版本号。
 * 这里不写回任何派生值，也不产生事件。
 */
export const BRIEF_SCHEMA_VERSION = 'brief/v1' as const;

/** 下一步动作的固定词表；输出顺序永远按这个顺序。 */
export type BriefActionId =
  | 'start'
  | 'continue'
  | 'submit_review'
  | 'complete'
  | 'reopen'
  | 'cancel'
  | 'wait'
  | 'address_acceptance';

const ACTION_ORDER: readonly BriefActionId[] = [
  'start',
  'continue',
  'submit_review',
  'complete',
  'reopen',
  'cancel',
  'wait',
  'address_acceptance',
];

export interface BriefAction {
  id: BriefActionId;
  reason: string;
}

/** 目标与状态：事实字段 + 派生进度，未知进度显式为 null。 */
export interface BriefTarget {
  id: string;
  name: string;
  type: string;
  status: LifecycleStatus;
  goal: string;
  owner: string | null;
  parentId: string | null;
  /** 没有子事项即叶子；只有叶子能上报人工进度。 */
  isLeaf: boolean;
  progress: {
    value: number | null;
    accepted: boolean;
    strategyVersion: string;
    unknownChildren: string[];
    source: ProgressResult['source'];
  };
}

export interface BriefEvidence {
  id: string;
  uri: string;
  description: string;
  criterionIds: string[];
  createdAt: string;
}

export interface BriefCriterion {
  id: string;
  description: string;
  required: boolean;
  status: CriterionStatus;
  evidenceIds: string[];
  /** 按 evidenceIds 解析出的证据；悬空 id 被忽略而不是猜测内容。 */
  evidence: BriefEvidence[];
}

/** 前置依赖：即使已完成也列出，便于看清完整依赖面。 */
export interface BriefPrerequisite {
  id: string;
  name: string | null;
  status: LifecycleStatus | null;
  /** 是否正被这条前置阻塞（与 ProjectCalculator.blockedBy 同一口径）。 */
  blocked: boolean;
  blockType: BlockedReasonType | null;
  rootCauseId: string | null;
  rootCauseName: string | null;
}

/** 后续依赖：本事项完成后会解锁的事项。 */
export interface BriefDependent {
  id: string;
  name: string | null;
  status: LifecycleStatus | null;
}

export interface BriefDependencies {
  prerequisites: BriefPrerequisite[];
  dependents: BriefDependent[];
  /** 阻塞根因去重后按 id 排序；名字解析不到时为 null。 */
  rootCauses: Array<{ id: string; name: string | null }>;
  blocked: boolean;
}

export interface BriefNext {
  /** 当前最该做的一步；没有可用动作（如已取消）时为 null。 */
  primary: BriefActionId | null;
  allowed: BriefAction[];
  forbidden: BriefAction[];
}

export interface WorkBrief {
  schemaVersion: typeof BRIEF_SCHEMA_VERSION;
  /** 由调用方注入；为同一 revision 输出稳定，CLI 注入 project.updatedAt。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  target: BriefTarget;
  criteria: BriefCriterion[];
  evidence: BriefEvidence[];
  acceptance: AcceptanceResult;
  dependencies: BriefDependencies;
  ready: boolean;
  next: BriefNext;
}

export interface BuildWorkBriefOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略，保证与树/汇报口径一致。 */
  derived?: DerivedOptions;
}

function toBriefEvidence(evidence: Evidence): BriefEvidence {
  return {
    id: evidence.id,
    uri: evidence.uri,
    description: evidence.description,
    criterionIds: [...evidence.criterionIds],
    createdAt: evidence.createdAt,
  };
}

function lookupName(state: ProjectState, id: string): string | null {
  const item = state.items[id];
  if (item && item.deletedAt === null) return item.name;
  const system = state.systems[id];
  if (system && system.deletedAt === null) return system.name;
  const version = state.versions[id];
  if (version && version.deletedAt === null) return version.name;
  return null;
}

/**
 * 事项解析：先按 id，再按唯一名称。
 * 不存在 → NODE_NOT_FOUND；重名 → DUPLICATE 并列出候选，绝不猜一个。
 */
function resolveItem(state: ProjectState, target: string): ItemRecord {
  const byId = state.items[target];
  if (byId) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${target}`, {
      target,
      deleted: true,
    });
  }

  const matches = Object.values(state.items)
    .filter((item) => item.deletedAt === null && item.name === target)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (matches.length === 1) return matches[0] as ItemRecord;
  if (matches.length > 1) {
    throw new DomainError(
      'DUPLICATE',
      `有 ${matches.length} 个事项叫「${target}」，请用 id 指定`,
      {
        target,
        candidates: matches.map((item) => ({ id: item.id, name: item.name })),
      },
    );
  }
  throw new DomainError('NODE_NOT_FOUND', `事项不存在：${target}`, { target });
}

function pickPrimary(
  status: LifecycleStatus,
  accepted: boolean,
  blocked: boolean,
): BriefActionId | null {
  if (status === 'cancelled') return null;
  if (blocked) return 'wait';
  if (status === 'completed') return 'reopen';
  if (status === 'review') return accepted ? 'complete' : 'address_acceptance';
  if (status === 'in_progress') return 'continue';
  return 'start';
}

/**
 * 状态 → 下一步动作。
 *
 * 口径：allowed / forbidden 是对「现在该做什么」的完整划分，不是命令合法性的逐条复刻；
 * 终态、阻塞、验收结果优先于状态。所有动作按 ACTION_ORDER 输出，保证稳定。
 */
function buildNext(
  item: ItemRecord,
  accepted: boolean,
  blocked: boolean,
  prerequisites: readonly BriefPrerequisite[],
): BriefNext {
  const status = item.status;
  const blockerNames = prerequisites
    .filter((entry) => entry.blocked)
    .map((entry) => entry.name ?? entry.id)
    .join('、');
  const entries: Array<[BriefActionId, boolean, string]> = [];
  const add = (id: BriefActionId, allowed: boolean, reason: string): void => {
    entries.push([id, allowed, reason]);
  };

  if (status === 'cancelled') {
    add('start', false, '已取消，不能开始');
    add('continue', false, '已取消');
    add('submit_review', false, '已取消');
    add('complete', false, '已取消');
    add('reopen', false, '已取消不能重开；如需继续请新建事项');
    add('cancel', false, '已取消');
    add('wait', false, '已取消');
    add('address_acceptance', false, '已取消');
  } else if (status === 'completed') {
    add('start', false, '已完成；如需继续请用 reopen');
    add('continue', false, '已完成');
    add('submit_review', false, '已完成');
    add('complete', false, '已完成');
    add('reopen', true, '可重新打开（→ in_progress）');
    add('cancel', true, '可取消（需原因）');
    add('wait', false, '已完成，无需等待');
    add('address_acceptance', false, '已完成');
  } else if (blocked) {
    add('start', false, `被前置阻塞：${blockerNames}`);
    add('continue', false, `被前置阻塞：${blockerNames}`);
    add('submit_review', false, `被前置阻塞：${blockerNames}`);
    add('complete', false, `被前置阻塞：${blockerNames}`);
    add('reopen', false, '未完成，无需重开');
    add('cancel', true, '可取消（需原因）');
    add('wait', true, `等待前置完成：${blockerNames}`);
    add(
      'address_acceptance',
      !accepted,
      accepted ? '验收已满足' : '可补齐验收条件或证据',
    );
  } else {
    switch (status) {
      case 'draft':
      case 'not_started':
        add('start', true, '开始推进（→ in_progress）');
        add('continue', false, '尚未开始');
        add('submit_review', false, '尚未开始，先推进');
        add('complete', false, '需先提交验收（review）');
        break;
      case 'paused':
        add('start', true, '恢复推进（→ in_progress）');
        add('continue', false, '已暂停，先恢复');
        add('submit_review', false, '已暂停，先恢复');
        add('complete', false, '需先提交验收（review）');
        break;
      case 'in_progress':
        add('start', false, '已在推进中');
        add('continue', true, '继续推进');
        add('submit_review', true, '可提交验收（→ review）');
        add('complete', false, '需先提交验收（review）');
        break;
      case 'review':
        add('start', false, '已在验收阶段');
        add('continue', false, '已在验收阶段');
        add('submit_review', false, '已提交验收');
        add(
          'complete',
          accepted,
          accepted ? '验收已通过，可完成' : '验收未通过，先补齐条件或证据',
        );
        break;
      default:
        break;
    }
    add('reopen', false, '未完成，无需重开');
    add('cancel', true, '可取消（需原因）');
    add('wait', false, '没有未完成前置');
    add('address_acceptance', !accepted, accepted ? '验收已满足' : '可补齐验收条件或证据');
  }

  const complete = ACTION_ORDER.map((id) => {
    const entry = entries.find((candidate) => candidate[0] === id);
    if (!entry) {
      throw new DomainError('INVARIANT_VIOLATION', `下一步动作缺少映射：${id}`, {
        actionId: id,
      });
    }
    return entry;
  });
  return {
    primary: pickPrimary(status, accepted, blocked),
    allowed: complete
      .filter((entry) => entry[1])
      .map(([id, , reason]) => ({ id, reason })),
    forbidden: complete
      .filter((entry) => !entry[1])
      .map(([id, , reason]) => ({ id, reason })),
  };
}

/**
 * 生成事项级开工包：一条命令给出事实、约束与行动空间。
 *
 * 纯函数、只读：
 * - 目标按 id / 唯一名称解析，失败即抛错；
 * - 进度、验收、阻塞、ready 全部复用 ProjectCalculator，不重写派生规则；
 * - 未知进度保持 null，绝不按 0 兜底；
 * - generatedAt 由调用方注入，所有列表固定排序。
 */
export function buildWorkBrief(
  state: ProjectState,
  target: string,
  options: BuildWorkBriefOptions,
): WorkBrief {
  const item = resolveItem(state, target);
  const calculator = new ProjectCalculator(state, options.derived);
  const progress = calculator.progress(item.id);
  const acceptance = calculator.acceptance(item.id);
  const blockedBy = calculator.blockedBy(item.id);
  const ready = calculator.isReady(item.id);

  const evidenceById = new Map(item.evidence.map((evidence) => [evidence.id, evidence]));
  const criteria: BriefCriterion[] = item.criteria.map((criterion) => ({
    id: criterion.id,
    description: criterion.description,
    required: criterion.required,
    status: criterion.status,
    evidenceIds: [...criterion.evidenceIds],
    evidence: criterion.evidenceIds
      .map((id) => evidenceById.get(id))
      .filter((evidence): evidence is Evidence => evidence !== undefined)
      .map(toBriefEvidence),
  }));
  const evidence = [...item.evidence]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(toBriefEvidence);

  const blockedById = new Map(blockedBy.map((reason) => [reason.prerequisiteId, reason]));
  const prerequisites: BriefPrerequisite[] = state.dependencies
    .filter((edge) => edge.dependentId === item.id)
    .map((edge) => edge.prerequisiteId)
    .sort((a, b) => a.localeCompare(b))
    .map((prerequisiteId) => {
      const prerequisite = state.items[prerequisiteId];
      const reason = blockedById.get(prerequisiteId);
      const rootCauseId = reason?.rootCauseId ?? null;
      return {
        id: prerequisiteId,
        name:
          prerequisite && prerequisite.deletedAt === null ? prerequisite.name : null,
        status: prerequisite ? prerequisite.status : null,
        blocked: reason !== undefined,
        blockType: reason?.type ?? null,
        rootCauseId,
        rootCauseName: rootCauseId === null ? null : lookupName(state, rootCauseId),
      };
    });

  const dependents: BriefDependent[] = state.dependencies
    .filter((edge) => edge.prerequisiteId === item.id)
    .map((edge) => {
      const dependent = state.items[edge.dependentId];
      return {
        id: edge.dependentId,
        name: dependent && dependent.deletedAt === null ? dependent.name : null,
        status: dependent ? dependent.status : null,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const rootCauseIds = [
    ...new Set(
      blockedBy
        .map((reason) => reason.rootCauseId)
        .filter((id): id is string => id !== null),
    ),
  ].sort();

  const dependencies: BriefDependencies = {
    prerequisites,
    dependents,
    rootCauses: rootCauseIds.map((id) => ({ id, name: lookupName(state, id) })),
    blocked: blockedBy.length > 0,
  };

  return {
    schemaVersion: BRIEF_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    target: {
      id: item.id,
      name: item.name,
      type: item.type,
      status: item.status,
      goal: item.goal,
      owner: item.owner,
      parentId: itemParentId(state, item.id),
      isLeaf: childItemIds(state, item.id).length === 0,
      progress: {
        value: progress.value,
        accepted: progress.accepted,
        strategyVersion: progress.strategyVersion,
        unknownChildren: [...progress.unknownChildren],
        source: progress.source,
      },
    },
    criteria,
    evidence,
    acceptance: {
      accepted: acceptance.accepted,
      unmetRequiredCriteria: [...acceptance.unmetRequiredCriteria],
      incompleteChildren: [...acceptance.incompleteChildren],
      reasons: [...acceptance.reasons],
    },
    dependencies,
    ready,
    next: buildNext(item, acceptance.accepted, dependencies.blocked, prerequisites),
  };
}
