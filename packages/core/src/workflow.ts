import type { ItemRecord, ProjectState } from './types.js';
import { childItemIds, itemParentId, versionItemIds } from './graph.js';

/**
 * 工作流类型：决定子需求点开后的界面样式和完成方式。
 * 工作流类型绑定在「子需求」事项上（item.metadata.requirement.workflowType）；
 * 列表型工作流的行是子需求直接拥有的子事项（item.metadata.workflow 保存阶段/验收状态）。
 */

export type WorkflowViewKind = 'list-table';
export type WorkflowStageTone = 'neutral' | 'active' | 'warning' | 'success' | 'danger';

export interface WorkflowStageDef {
  id: string;
  label: string;
  tone: WorkflowStageTone;
  /** 只能通过验收命令进入（测试通过/测试不通过）。 */
  acceptanceControlled?: boolean;
}

export interface WorkflowAdvancement {
  mode: 'item-by-item';
  description: string;
}

export interface WorkflowAcceptanceRule {
  itemRule: string;
  finalRule: string;
  passedStage: string;
  failedStage: string;
}

export interface WorkflowTypeDef {
  id: string;
  name: string;
  description: string;
  /** 界面样式标识，前端据此渲染对应界面。 */
  view: WorkflowViewKind;
  /** 展示方式名称（例如“在线表格”）。 */
  viewLabel: string;
  stages: WorkflowStageDef[];
  advancement: WorkflowAdvancement;
  acceptance: WorkflowAcceptanceRule;
}

export interface WorkflowAcceptanceRecord {
  result: 'passed' | 'failed';
  by: string;
  note: string;
  evidenceUri: string | null;
  recordedAt: string;
}

export interface WorkflowItemState {
  stage: string;
  note: string;
  /** 行事项的详细描述（Markdown），保存效果、口径、计划、待确认等完整说明。 */
  detail: string;
  blockedReason: string | null;
  acceptance: WorkflowAcceptanceRecord | null;
  updatedAt: string | null;
}

export interface WorkflowItemView {
  itemId: string;
  name: string;
  goal: string;
  detail: string;
  type: string;
  stage: string;
  stageLabel: string;
  tone: WorkflowStageTone;
  acceptanceControlled: boolean;
  note: string;
  blockedReason: string | null;
  acceptance: WorkflowAcceptanceRecord | null;
  blockedBy: Array<{ id: string; name: string }>;
  ready: boolean;
  passed: boolean;
  failed: boolean;
  updatedAt: string;
}

export interface WorkflowBoardSummary {
  total: number;
  passed: number;
  failed: number;
  blocked: number;
  inProgress: number;
  notStarted: number;
  percent: number;
  finalReady: boolean;
  nextItemId: string | null;
  nextAction: string | null;
}

export interface WorkflowBoard {
  requirementId: string;
  requirementName: string;
  workflow: WorkflowTypeDef | null;
  items: WorkflowItemView[];
  summary: WorkflowBoardSummary;
}

export interface RequirementView {
  id: string;
  name: string;
  goal: string;
  parentId: string | null;
  workflowType: string | null;
  children: RequirementView[];
}

/** 当前可用的工作流类型注册表；新工作流类型在这里扩展并配套前端视图。 */
export const WORKFLOW_TYPES: readonly WorkflowTypeDef[] = [
  {
    id: 'list-table',
    name: '列表型',
    description: '把子需求拆成可逐项推进的清单，每一项单独记录实现状态和验收结果。',
    view: 'list-table',
    viewLabel: '在线表格',
    stages: [
      { id: 'not_started', label: '未开始', tone: 'neutral' },
      { id: 'in_progress', label: '实现中', tone: 'active' },
      { id: 'self_test', label: '待自测', tone: 'warning' },
      { id: 'ready_for_qa', label: '待测试', tone: 'warning' },
      { id: 'qa_passed', label: '测试通过', tone: 'success', acceptanceControlled: true },
      { id: 'qa_failed', label: '测试不通过', tone: 'danger', acceptanceControlled: true },
      { id: 'blocked', label: '阻塞', tone: 'danger' },
    ],
    advancement: {
      mode: 'item-by-item',
      description: '按在线表格逐项推进：开始实现 → 完成自测 → 提交测试；阻塞时记录原因。',
    },
    acceptance: {
      itemRule: '每项由测试同学手动测试通过并记录验收人、说明和证据（可选）。',
      finalRule: '表格中所有未取消事项均处于「测试通过」状态，子需求完成。',
      passedStage: 'qa_passed',
      failedStage: 'qa_failed',
    },
  },
];

export function listWorkflowTypes(): readonly WorkflowTypeDef[] {
  return WORKFLOW_TYPES;
}

export function findWorkflowType(workflowType: string): WorkflowTypeDef | undefined {
  return WORKFLOW_TYPES.find((entry) => entry.id === workflowType);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isRequirementItem(item: ItemRecord | undefined | null): boolean {
  return Boolean(item && item.deletedAt === null && item.type === 'requirement');
}

/** 读取子需求绑定的工作流类型 id；未绑定或类型非法返回 null。 */
export function getRequirementWorkflowTypeId(item: ItemRecord): string | null {
  const requirement = isRecord(item.metadata?.requirement) ? item.metadata.requirement : null;
  const id = requirement && typeof requirement.workflowType === 'string' ? requirement.workflowType : null;
  if (!id) return null;
  return findWorkflowType(id) ? id : null;
}

export function getRequirementWorkflowType(item: ItemRecord): WorkflowTypeDef | null {
  const id = getRequirementWorkflowTypeId(item);
  return id ? (findWorkflowType(id) ?? null) : null;
}

export function defaultItemWorkflowState(workflow: WorkflowTypeDef): WorkflowItemState {
  return {
    stage: workflow.stages[0]?.id ?? 'not_started',
    note: '',
    detail: '',
    blockedReason: null,
    acceptance: null,
    updatedAt: null,
  };
}

export function getItemWorkflowState(item: ItemRecord, workflow: WorkflowTypeDef): WorkflowItemState {
  const raw = item.metadata?.workflow;
  if (!isRecord(raw)) return defaultItemWorkflowState(workflow);
  const stage = typeof raw.stage === 'string' && workflow.stages.some((s) => s.id === raw.stage)
    ? raw.stage
    : (workflow.stages[0]?.id ?? 'not_started');
  const acceptanceRaw = isRecord(raw.acceptance) ? raw.acceptance : null;
  const acceptance: WorkflowAcceptanceRecord | null =
    acceptanceRaw && (acceptanceRaw.result === 'passed' || acceptanceRaw.result === 'failed') &&
    typeof acceptanceRaw.by === 'string' && typeof acceptanceRaw.note === 'string' &&
    typeof acceptanceRaw.recordedAt === 'string'
      ? {
          result: acceptanceRaw.result,
          by: acceptanceRaw.by,
          note: acceptanceRaw.note,
          evidenceUri: typeof acceptanceRaw.evidenceUri === 'string' ? acceptanceRaw.evidenceUri : null,
          recordedAt: acceptanceRaw.recordedAt,
        }
      : null;
  return {
    stage,
    note: typeof raw.note === 'string' ? raw.note : '',
    detail: typeof raw.detail === 'string' ? raw.detail : '',
    blockedReason: typeof raw.blockedReason === 'string' ? raw.blockedReason : null,
    acceptance,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

export function workflowStage(workflow: WorkflowTypeDef, stageId: string): WorkflowStageDef | undefined {
  return workflow.stages.find((stage) => stage.id === stageId);
}

/**
 * 行事项所属的列表型子需求：行事项的直接父节点必须是绑定了列表型工作流的子需求。
 * 不满足时抛出 DomainError 由命令层暴露。
 */
export function buildRequirementBoard(state: ProjectState, requirementId: string): RequirementBoard {
  const requirement = state.items[requirementId];
  if (!isRequirementItem(requirement)) {
    throw new Error(`需求不存在或已删除：${requirementId}`);
  }
  const workflow = getRequirementWorkflowType(requirement!);
  const items: WorkflowItemView[] = [];
  if (!workflow) {
    return emptyBoard(requirementId, requirement!.name);
  }
  const firstStage = workflow.stages[0]?.id ?? 'not_started';
  const rowIds = childItemIds(state, requirementId).filter((id) => {
    const item = state.items[id];
    return (
      item &&
      item.deletedAt === null &&
      item.type !== 'requirement' &&
      item.type !== 'defect' &&
      item.type !== 'defect_group'
    );
  });
  const rowIdSet = new Set(rowIds);
  const isItemDone = (id: string): boolean => {
    const item = state.items[id];
    if (!item || item.deletedAt !== null) return false;
    if (item.status === 'completed') return true;
    const ws = getItemWorkflowState(item, workflow);
    return ws.stage === workflow.acceptance.passedStage;
  };

  for (const id of rowIds) {
    const item = state.items[id]!;
    const ws = getItemWorkflowState(item, workflow);
    const stageDef = workflowStage(workflow, ws.stage) ?? workflow.stages[0]!;
    const prerequisiteIds = state.dependencies
      .filter((edge) => edge.dependentId === id)
      .map((edge) => edge.prerequisiteId)
      .filter((pid) => rowIdSet.has(pid) || state.items[pid] !== undefined);
    const blockedBy = prerequisiteIds
      .filter((pid) => !isItemDone(pid))
      .map((pid) => ({ id: pid, name: state.items[pid]?.name ?? pid }));
    const passed = ws.stage === workflow.acceptance.passedStage;
    const failed = ws.stage === workflow.acceptance.failedStage;
    const blocked = blockedBy.length > 0 || ws.stage === 'blocked';
    items.push({
      itemId: id,
      name: item.name,
      goal: item.goal,
      detail: ws.detail,
      type: item.type,
      stage: stageDef.id,
      stageLabel: stageDef.label,
      tone: stageDef.tone,
      acceptanceControlled: Boolean(stageDef.acceptanceControlled),
      note: ws.note,
      blockedReason: ws.blockedReason,
      acceptance: ws.acceptance,
      blockedBy,
      ready: !passed && !blocked,
      passed,
      failed,
      updatedAt: item.updatedAt,
    });
  }
  return summarizeBoard(workflow, requirementId, requirement!.name, items, firstStage);
}

export type RequirementBoard = WorkflowBoard;

function emptyBoard(requirementId: string, requirementName: string): RequirementBoard {
  return {
    requirementId,
    requirementName,
    workflow: null,
    items: [],
    summary: {
      total: 0,
      passed: 0,
      failed: 0,
      blocked: 0,
      inProgress: 0,
      notStarted: 0,
      percent: 0,
      finalReady: false,
      nextItemId: null,
      nextAction: null,
    },
  };
}

function summarizeBoard(
  workflow: WorkflowTypeDef,
  requirementId: string,
  requirementName: string,
  items: WorkflowItemView[],
  firstStage: string,
): RequirementBoard {
  const passed = items.filter((item) => item.passed).length;
  const failed = items.filter((item) => item.failed).length;
  const blocked = items.filter((item) => item.stage === 'blocked' || item.blockedBy.length > 0).length;
  const notStarted = items.filter(
    (item) => item.stage === firstStage && item.stage !== 'blocked' && item.blockedBy.length === 0,
  ).length;
  const inProgress = items.length - passed - failed - blocked - notStarted;
  const total = items.length;
  const percent = total === 0 ? 0 : Math.round((passed / total) * 100);
  const finalReady = total > 0 && passed === total;
  const next = items.find((item) => item.ready);
  let nextAction: string | null = null;
  if (next) {
    if (next.failed) nextAction = `返工「${next.name}」并重新提交验收`;
    else if (next.stage === firstStage) nextAction = `开始推进「${next.name}」`;
    else nextAction = `继续推进「${next.name}」（当前：${next.stageLabel}）`;
  }
  return {
    requirementId,
    requirementName,
    workflow,
    items,
    summary: {
      total,
      passed,
      failed,
      blocked,
      inProgress: Math.max(0, inProgress),
      notStarted,
      percent,
      finalReady,
      nextItemId: next?.itemId ?? null,
      nextAction,
    },
  };
}

/** 取版本下的需求树（根需求及递归子需求）。 */
export function buildRequirementTree(state: ProjectState, versionId: string): RequirementView[] {
  const requirementChildren = (parentId: string): RequirementView[] =>
    childItemIds(state, parentId)
      .map((id) => state.items[id])
      .filter((item): item is ItemRecord => isRequirementItem(item))
      .map((item) => ({
        id: item.id,
        name: item.name,
        goal: item.goal,
        parentId: itemParentId(state, item.id),
        workflowType: getRequirementWorkflowTypeId(item),
        children: requirementChildren(item.id),
      }));
  return requirementChildren(versionId);
}

export function requirementRootVersionId(state: ProjectState, requirementId: string): string | null {
  let current: string | null = requirementId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    if (state.versions[current]) return current;
    const item = state.items[current];
    if (!item) return null;
    current = itemParentId(state, item.id);
  }
  return null;
}

void versionItemIds;
