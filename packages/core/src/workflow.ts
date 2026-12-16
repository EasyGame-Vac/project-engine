import type { VersionRecord, ItemRecord, ProjectState } from './types.js';
import { versionItemIds } from './graph.js';

/**
 * 工作流：定义一类任务的展示方式、推进方式和验收标准。
 * 当前 MVP 使用版本 metadata.workflow + 事项 metadata.workflow 持久化，
 * 所有写入仍然走命令层并产生事件；不新增独立数据库表。
 */

export type WorkflowViewKind = 'checklist-table' | 'stage-board';
export type WorkflowStageTone = 'neutral' | 'active' | 'warning' | 'success' | 'danger';

export interface WorkflowStageDef {
  id: string;
  label: string;
  tone: WorkflowStageTone;
  /** 该阶段只能通过验收命令进入（例如测试通过/测试不通过）。 */
  acceptanceControlled?: boolean;
}

export interface WorkflowAdvancement {
  mode: 'item-by-item' | 'stage-gate';
  description: string;
}

export interface WorkflowAcceptanceRule {
  itemRule: string;
  finalRule: string;
  passedStage: string;
  failedStage: string;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  view: WorkflowViewKind;
  stages: WorkflowStageDef[];
  advancement: WorkflowAdvancement;
  acceptance: WorkflowAcceptanceRule;
}

export interface WorkflowInstance {
  templateId: string;
  name: string;
  view: WorkflowViewKind;
  stages: WorkflowStageDef[];
  advancement: WorkflowAdvancement;
  acceptance: WorkflowAcceptanceRule;
  createdAt: string;
  updatedAt: string;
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
  blockedReason: string | null;
  acceptance: WorkflowAcceptanceRecord | null;
  updatedAt: string | null;
}

export interface WorkflowItemView {
  itemId: string;
  name: string;
  goal: string;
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
  versionId: string;
  versionName: string;
  workflow: WorkflowInstance | null;
  items: WorkflowItemView[];
  summary: WorkflowBoardSummary;
}

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  {
    id: 'skill-checklist',
    name: '逐项清单工作流',
    description: '把目标拆成可逐项推进的事项清单，逐项实现并记录状态，所有事项通过人工验收后完成。',
    view: 'checklist-table',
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
      description: '按清单逐项推进：开始实现 → 完成自测 → 提交测试；阻塞时记录原因。',
    },
    acceptance: {
      itemRule: '每项由测试同学手动测试通过并记录验收人、说明和证据（可选）。',
      finalRule: '清单中所有未取消事项均处于「测试通过」状态，目标可交付。',
      passedStage: 'qa_passed',
      failedStage: 'qa_failed',
    },
  },
  {
    id: 'stage-gate',
    name: '阶段门禁工作流',
    description: '按阶段推进并逐阶段验收：需求 → 设计 → 实现 → 验证 → 交付。',
    view: 'stage-board',
    stages: [
      { id: 'requirement', label: '需求', tone: 'neutral' },
      { id: 'design', label: '设计', tone: 'active' },
      { id: 'implementation', label: '实现', tone: 'active' },
      { id: 'verification', label: '验证', tone: 'warning' },
      { id: 'delivered', label: '已交付', tone: 'success', acceptanceControlled: true },
      { id: 'rework', label: '验收不通过', tone: 'danger', acceptanceControlled: true },
    ],
    advancement: {
      mode: 'stage-gate',
      description: '阶段依次推进，验证通过后才能进入交付阶段。',
    },
    acceptance: {
      itemRule: '由验收人确认验证通过并记录说明/证据。',
      finalRule: '所有未取消事项均进入「已交付」阶段。',
      passedStage: 'delivered',
      failedStage: 'rework',
    },
  },
];

export function listWorkflowTemplates(): readonly WorkflowTemplate[] {
  return WORKFLOW_TEMPLATES;
}

export function findWorkflowTemplate(templateId: string): WorkflowTemplate | undefined {
  return WORKFLOW_TEMPLATES.find((template) => template.id === templateId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 读取版本上配置的工作流实例；无配置或结构损坏时返回 null（读模型不崩溃）。 */
export function getVersionWorkflow(version: VersionRecord): WorkflowInstance | null {
  const raw = version.metadata?.workflow;
  if (!isRecord(raw)) return null;
  if (typeof raw.templateId !== 'string' || typeof raw.name !== 'string' || !Array.isArray(raw.stages)) {
    return null;
  }
  if (raw.stages.length === 0) return null;
  if (typeof raw.view !== 'string' || typeof raw.createdAt !== 'string' || typeof raw.updatedAt !== 'string') {
    return null;
  }
  return raw as unknown as WorkflowInstance;
}

export function defaultItemWorkflowState(workflow: WorkflowInstance): WorkflowItemState {
  return {
    stage: workflow.stages[0]?.id ?? 'not_started',
    note: '',
    blockedReason: null,
    acceptance: null,
    updatedAt: null,
  };
}

export function getItemWorkflowState(item: ItemRecord, workflow: WorkflowInstance): WorkflowItemState {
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
    blockedReason: typeof raw.blockedReason === 'string' ? raw.blockedReason : null,
    acceptance,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

export function workflowStage(workflow: WorkflowInstance, stageId: string): WorkflowStageDef | undefined {
  return workflow.stages.find((stage) => stage.id === stageId);
}

export function workflowInstanceFromTemplate(
  template: WorkflowTemplate,
  existing: WorkflowInstance | null,
  now: string,
  nameOverride?: string,
): WorkflowInstance {
  return {
    templateId: template.id,
    name: nameOverride?.trim() || template.name,
    view: template.view,
    stages: template.stages.map((stage) => ({ ...stage })),
    advancement: { ...template.advancement },
    acceptance: { ...template.acceptance },
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

export function buildWorkflowBoard(state: ProjectState, versionId: string): WorkflowBoard {
  const version = state.versions[versionId];
  if (!version || version.deletedAt !== null) {
    throw new Error(`版本不存在或已删除：${versionId}`);
  }
  const workflow = getVersionWorkflow(version);
  const items: WorkflowItemView[] = [];
  if (!workflow) {
    return {
      versionId: version.id,
      versionName: version.name,
      workflow: null,
      items,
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
  const firstStage = workflow.stages[0]?.id ?? 'not_started';
  const itemIds = versionItemIds(state, versionId).filter((id) => {
    const item = state.items[id];
    return item && item.deletedAt === null && item.type !== 'defect' && item.type !== 'defect_group';
  });
  const itemIdSet = new Set(itemIds);

  // 辅助：某事项是否已完成（工作流通过 或 原生命周期 completed）
  const isItemDone = (id: string): boolean => {
    const item = state.items[id];
    if (!item || item.deletedAt !== null) return false;
    if (item.status === 'completed') return true;
    const ws = getItemWorkflowState(item, workflow);
    return ws.stage === workflow.acceptance.passedStage;
  };

  for (const id of itemIds) {
    const item = state.items[id]!;
    const ws = getItemWorkflowState(item, workflow);
    const stageDef = workflowStage(workflow, ws.stage) ?? workflow.stages[0]!;
    const prerequisiteIds = state.dependencies
      .filter((edge) => edge.dependentId === id)
      .map((edge) => edge.prerequisiteId)
      .filter((pid) => itemIdSet.has(pid) || state.items[pid] !== undefined);
    const blockedBy = prerequisiteIds
      .filter((pid) => !isItemDone(pid))
      .map((pid) => ({ id: pid, name: state.items[pid]?.name ?? pid }));
    const passed = ws.stage === workflow.acceptance.passedStage;
    const failed = ws.stage === workflow.acceptance.failedStage;
    const blocked = blockedBy.length > 0 || ws.stage === 'blocked';
    const ready = !passed && blockedBy.length === 0 && ws.stage !== 'blocked';
    items.push({
      itemId: id,
      name: item.name,
      goal: item.goal,
      type: item.type,
      stage: stageDef.id,
      stageLabel: stageDef.label,
      tone: stageDef.tone,
      acceptanceControlled: Boolean(stageDef.acceptanceControlled),
      note: ws.note,
      blockedReason: ws.blockedReason,
      acceptance: ws.acceptance,
      blockedBy,
      ready,
      passed,
      failed,
      updatedAt: item.updatedAt,
    });
  }

  const passed = items.filter((item) => item.passed).length;
  const failed = items.filter((item) => item.failed).length;
  const blocked = items.filter((item) => item.stage === 'blocked' || item.blockedBy.length > 0).length;
  const notStarted = items.filter((item) => item.stage === firstStage).length;
  const inProgress = items.length - passed - failed - blocked - notStarted;
  const total = items.length;
  const percent = total === 0 ? 0 : Math.round((passed / total) * 100);
  const finalReady = total > 0 && passed === total;
  const next = items.find((item) => item.ready);
  let nextAction: string | null = null;
  if (next) {
    if (next.failed) nextAction = `返工「${next.name}」并重新提交验收`;
    else if (next.stage === firstStage) nextAction = `开始推进「${next.name}」`;
    else if (next.stage === workflow.acceptance.passedStage) nextAction = null;
    else nextAction = `继续推进「${next.name}」（当前：${next.stageLabel}）`;
  }

  return {
    versionId: version.id,
    versionName: version.name,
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
