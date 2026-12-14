import {
  buildVersionBrief,
  type BriefGapCode,
  type BuildWorkBriefOptions,
  type VersionBrief,
} from './brief.js';
import type { ProjectState } from './types.js';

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
 * 任务台只新增「焦点 + 后续挂载点」，避免变成第二套版本开工包。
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
  /** 后续挂载点；mission/v1 固定为空数组，只保留协议位。 */
  mounts: MissionMount[];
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
 * 生成版本任务台。
 *
 * 纯函数、只读：
 * - 版本按 id / 唯一名称解析，失败即抛错（不存在 NODE_NOT_FOUND，重名 DUPLICATE 并给候选）；
 * - 合同分节直接复用 buildVersionBrief：进度、验收、目标评估、风险与下一步建议
 *   仍由 ProjectCalculator / evaluateVersion / nextAdvances 计算，不复制规则；
 * - 未知进度保持 null，不按 0 兜底；
 * - generatedAt 由调用方注入，所有列表固定排序。
 */
export function buildMissionBoard(
  state: ProjectState,
  target: string,
  options: BuildWorkBriefOptions,
): MissionBoard {
  const contract = buildVersionBrief(state, target, options);
  return {
    schemaVersion: MISSION_SCHEMA_VERSION,
    generatedAt: contract.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    contract,
    focus: focusOf(contract),
    mounts: [],
  };
}
