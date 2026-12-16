import {
  RISK_ITEM_TYPE,
  RISK_SEVERITIES,
  evaluateVersion,
  type CheckOutcome,
  type Command,
  type CriterionCheck,
  type ItemReadModel,
  type RiskSeverity,
} from '@project-engine/core';
import type { PageKey } from '../pages';
import type { Workspace } from '../data/workspace';
import type { UserListItem } from '../lib/api';

export interface CreateNodeSpec {
  type: string;
  name: string;
  parentId: string;
  goal?: string;
  weight?: number;
  owner?: string;
  due?: string;
  start?: string;
  status?: 'draft' | 'not_started' | 'in_progress';
  /** 需求事项绑定的工作流类型；拆分子需求时必须填写。 */
  workflowType?: string;
  metadata?: Record<string, unknown>;
  /** 新建时一并关联的系统 id（事项 ↔ 系统是多对多，不是父子） */
  systemIds?: string[];
}

export interface NodePatch {
  name?: string;
  goal?: string;
  type?: string;
  owner?: string | null;
  weight?: number;
  plannedStart?: string | null;
  plannedEnd?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ProjectInfoInput {
  name: string;
  gitUrl: string;
  intro: string;
  links: string[];
}

export interface PageProps {
  workspace: Workspace;
  /** 当前操作者（登录用户），用于权限判断与「我的待办」等按人筛选 */
  me: { id: string; name: string; role: 'owner' | 'editor' | 'viewer' };
  /** 成员列表：owner 可见；其它角色为空数组 */
  members: readonly UserListItem[];
  query: string;
  onQuery: (value: string) => void;
  onOpen: (nodeId: string) => void;
  onNavigate: (page: PageKey, nodeId?: string) => void;
  /** 详情页统一返回：回到进入详情前的页面，而不是各页写死的列表页。 */
  onBack: () => void;
  onCommand: (command: Command) => void;
  /**
   * 顺序执行一组命令，任一步失败即停止并抛错（错误上带 applied 表示已成功步数）。
   * 关闭风险这类需要「先 review 再 complete」的页面用它保证顺序与失败提示。
   */
  onRunCommands: (commands: readonly Command[]) => Promise<void>;
  /** 当前页面 URL query 参数（不含 system/node），用于刷新/分享/后退恢复视图。 */
  routeParams: Readonly<Record<string, string>>;
  /** 更新当前页面 URL query 参数；值为 null 或空字符串时删除该参数。 */
  onUpdateRouteParams: (updates: Record<string, string | null>) => void;
  /** 当前用户跟进的目标 id；个人视图状态，不写入项目共享状态。 */
  followedGoalIds: readonly string[];
  onToggleGoalFollow: (goalId: string, followed: boolean) => Promise<void>;
  onImport?: (text: string) => void;
  /** 新建节点（返回新节点 id），创建后已自动刷新工作区 */
  onCreateNode: (spec: CreateNodeSpec) => Promise<string>;
  onUpdateNode: (nodeId: string, patch: NodePatch) => Promise<void>;
  onAddCriterion: (nodeId: string, description: string) => Promise<void>;
  onSaveProjectInfo: (info: ProjectInfoInput) => Promise<void>;
  /** 物理删除当前项目；实现方负责二次确认、刷新项目列表并切换项目 */
  onDeleteProject: (projectId: string, name: string) => Promise<void>;
  /** 从概览等页面直接打开某个系统的独立界面；传 null 表示返回总览 */
  onOpenSystem: (id: string | null) => void;
  devSystemId: string | null;
  /** 事项详情页从 URL 的 node 参数携带当前事项 id */
  selectedNodeId?: string | null;
  onReload: () => Promise<void>;
}

export function canWrite(role: PageProps['me']['role']): boolean {
  return role === 'owner' || role === 'editor';
}

/**
 * 缺陷是独立域，不参与「事项」的列表、计数和进度。
 * 目标的挂载列表、版本实现事项、目标进度推算都应先过滤掉它。
 */
export function isDefectEntity(node: { type?: string } | null | undefined): boolean {
  return node?.type === 'defect' || node?.type === 'defect_group';
}

/**
 * 版本不是事项：这里只合成供页面展示的 UI 便利节点，不写回、不入库。
 * 进度取版本目标估算值；children 只含版本直接拥有的事项，系统通过 SystemLink 单独关联。
 */
export function versionView(workspace: Workspace, versionId?: string): ItemReadModel {
  const service = workspace.service;
  const id = versionId ?? workspace.ids.version;
  const candidate = service.state.versions[id];
  // 新项目还没有版本：resolveIds 把锚点回退到项目根，这里不能拿根 id 去查版本读模型。
  // 用根事项树合成一个显式标注「未分版本」的占位视图，页面可正常展示并继续创建系统/事项。
  // 显式传入的 versionId 无效时仍走原校验抛错，不吞掉调用方的契约错误。
  if (versionId === undefined && (!candidate || candidate.deletedAt !== null)) {
    const root = service.itemTree();
    return {
      ...root,
      id: service.rootId,
      name: '项目整体（未分版本）',
      goal: '',
      type: 'version',
      plannedStart: '',
      plannedEnd: '',
      completedAt: null,
      parentId: null,
    };
  }
  const version = service.versionReadModel(id);
  const estimate = evaluateVersion(service.state, version.id).estimatedProgress;
  return {
    id: version.id,
    projectId: version.projectId,
    name: version.name,
    goal: version.description,
    type: 'version',
    status: version.status,
    weight: 1,
    sortOrder: version.sortOrder,
    criteria: [],
    evidence: [],
    constraints: [],
    evaluation: { type: 'manual', config: {} },
    metadata: { ...version.metadata },
    measuredProgress: null,
    owner: version.owner,
    plannedStart: version.plannedStart,
    plannedEnd: version.plannedEnd,
    version: version.version,
    reopenedCount: 0,
    completedAt: version.completedAt,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
    deletedAt: version.deletedAt,
    parentId: null,
    progress: {
      value: estimate,
      accepted: version.readiness === 'ready',
      strategyVersion: 'version-goals/v1',
      unknownChildren: [],
      source: 'strategy',
    },
    acceptance: {
      accepted: version.readiness === 'ready',
      unmetRequiredCriteria: [],
      incompleteChildren: version.readiness === 'incomplete' ? version.itemIds : [],
      reasons: [],
    },
    blockedBy: [],
    ready: version.readiness === 'ready',
    systemIds: [],
    children: version.itemIds.map((id) => service.subtree(id)),
  };
}

/** 列出所有未删除版本，转成与 versionView 一致的展示节点（版本已是独立集合，不在事项树里）。 */
export function allVersionViews(workspace: Workspace): ItemReadModel[] {
  return Object.values(workspace.service.state.versions)
    .filter((version) => version.deletedAt === null && version.status !== 'cancelled')
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .map((version) => versionView(workspace, version.id));
}

/**
 * 按 id 取实体名称：事项 / 系统 / 版本已拆成独立集合，不能再只查 items。
 * 事件、目标绑定、依赖关系里都可能出现系统或版本 id。
 */
export function entityName(state: import('@project-engine/core').ProjectState, id: string): string {
  return (
    state.items[id]?.name ??
    state.systems[id]?.name ??
    state.versions[id]?.name ??
    id
  );
}

export function defectNodes(workspace: Workspace): ItemReadModel[] {
  return workspace.service.subtree(workspace.ids.defects).children;
}

export function matches(query: string, ...fields: Array<string | null | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  return fields.some((field) => (field ?? '').toLowerCase().includes(needle));
}

export interface NodeOption {
  id: string;
  /** 完整路径，用于同名节点区分 */
  label: string;
  node: ItemReadModel;
}

/** 把树拍平成「路径 + 节点」，供父节点/关联节点下拉框使用。 */
export function nodeOptions(root: ItemReadModel, filter?: (node: ItemReadModel) => boolean): NodeOption[] {
  const options: NodeOption[] = [];
  const walk = (node: ItemReadModel, prefix: string) => {
    const label = prefix.length === 0 ? node.name : `${prefix}/${node.name}`;
    if (!filter || filter(node)) options.push({ id: node.id, label, node });
    node.children.forEach((child) => walk(child, label));
  };
  walk(root, '');
  return options;
}

// ---------------------------------------------------------------------------
// 验收检查：只做展示格式化与复制，绝不执行命令、也不重判 pass / fail / stale
// ---------------------------------------------------------------------------

export const CHECK_OUTCOME_LABEL: Record<CheckOutcome, string> = {
  pass: '通过',
  fail: '未通过',
  stale: '已过期',
  none: '未检查',
};

/** 输出摘要默认上限：页面只给一行摘要，完整输出仍保留在事件事实里。 */
export const CHECK_OUTPUT_SUMMARY_LIMIT = 160;

/**
 * 检查输出摘要：压缩空白后取最后一条非空行，超长截断。
 *
 * 只做展示，不解释输出含义；null / 空输出返回 null，由调用方给明确占位。
 */
export function checkOutputSummary(
  output: string | null,
  limit = CHECK_OUTPUT_SUMMARY_LIMIT,
): string | null {
  if (output === null) return null;
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1);
  if (last === undefined) return null;
  const max = Math.max(1, limit);
  return last.length <= max ? last : `${last.slice(0, max - 1)}…`;
}

/** 检查的技术细节（不含时间）：退出码、超时、耗时、revision。 */
export function checkDetails(check: CriterionCheck): string {
  return [
    `退出码 ${check.exitCode ?? '未知'}`,
    ...(check.timedOut ? ['超时'] : []),
    ...(check.durationMs === null ? [] : [`耗时 ${check.durationMs}ms`]),
    ...(check.revision === null ? [] : [`revision ${check.revision}`]),
  ].join('，');
}

const SHELL_UNSAFE = /[\s'"\\$`!*?()[\]{};&|<>#~]/;

/** 只在必要时加引号；单引号内部按 POSIX shell 规则转义。 */
function shellArg(value: string): string {
  if (!SHELL_UNSAFE.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * 可复制的重跑命令：与 CLI 同一形状，只生成文本。
 *
 * 目标名 / 条件 id 含空格等字符时按 shell 规则引用；检查命令本身保持原样。
 */
export function rerunCheckCommand(target: string, criterionId: string, command: string): string {
  return `rdhub check ${shellArg(target)} --criterion ${shellArg(criterionId)} -- ${command}`;
}

/** 开工包条件旁的最新检查摘要；没有检查时返回 null，保持原有渲染不变。 */
export function checkBriefSummary(check: CriterionCheck | undefined): string | null {
  if (check === undefined || check.outcome === 'none') return null;
  const parts = [CHECK_OUTCOME_LABEL[check.outcome]];
  if (check.exitCode !== null) parts.push(`退出码 ${check.exitCode}`);
  if (check.timedOut) parts.push('超时');
  if (check.occurredAt !== null) parts.push(check.occurredAt);
  return parts.join('，');
}

/** 复制文本到剪贴板；页面只复制，不执行任何命令。 */
export function copyText(text: string): void {
  if (typeof navigator === 'undefined') return;
  void navigator.clipboard?.writeText(text);
}

// ---------------------------------------------------------------------------
// 风险登记 / 关联 / 关闭：表单与命令都是纯函数，方便在页面外校验与测试
// ---------------------------------------------------------------------------

export interface RiskForm {
  name: string;
  description: string;
  severity: string;
  mitigation: string;
  owner: string;
  relatedItemIds: string[];
  relatedGoalIds: string[];
}

function splitIds(raw: string | undefined): string[] {
  return [
    ...new Set(
      (raw ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];
}

function isRiskSeverity(value: string): value is RiskSeverity {
  return RISK_SEVERITIES.includes(value as RiskSeverity);
}

/** NodeDialog 的字符串表单 → 结构化风险表单。 */
export function riskFormFromValues(values: Record<string, string>): RiskForm {
  return {
    name: values['name']?.trim() ?? '',
    description: values['description']?.trim() ?? '',
    severity: values['severity']?.trim() ?? '',
    mitigation: values['mitigation']?.trim() ?? '',
    owner: values['owner']?.trim() ?? '',
    relatedItemIds: splitIds(values['relatedItemIds']),
    relatedGoalIds: splitIds(values['relatedGoalIds']),
  };
}

/**
 * 表单校验。severity 超出约定值时直接拒绝，不把非法值写进 metadata 再让 RiskView 忽略。
 */
export function riskFormError(form: RiskForm): string | null {
  if (form.name.length === 0) return '风险名称不能为空';
  if (form.severity.length > 0 && !isRiskSeverity(form.severity)) {
    return `未知风险等级：${form.severity}`;
  }
  return null;
}

/** 只写 RiskView 认识且合法的 metadata 键；空值不写入，避免制造无意义字段。 */
export function riskMetadata(form: RiskForm): Record<string, unknown> {
  const invalid = riskFormError(form);
  if (invalid) throw new Error(invalid);
  const metadata: Record<string, unknown> = {};
  if (form.severity.length > 0) metadata['severity'] = form.severity;
  if (form.mitigation.length > 0) metadata['mitigation'] = form.mitigation;
  if (form.relatedItemIds.length > 0) metadata['relatedItemIds'] = [...form.relatedItemIds];
  return metadata;
}

/** 风险以普通事项为载体，登记时只构造 create_node 的输入。 */
export function buildRiskCreateSpec(form: RiskForm, parentId: string): CreateNodeSpec {
  return {
    type: RISK_ITEM_TYPE,
    name: form.name,
    parentId,
    ...(form.description.length > 0 ? { goal: form.description } : {}),
    ...(form.owner.length > 0 ? { owner: form.owner } : {}),
    metadata: riskMetadata(form),
  };
}

/**
 * 关联目标：GoalRecord.itemIds 是 RiskView.relatedGoalIds 的唯一来源。
 * 已经关联的目标跳过；未知目标直接抛错，不静默丢关联。
 */
export function riskGoalLinkCommands(
  riskId: string,
  goalIds: readonly string[],
  goals: Readonly<Record<string, { itemIds: readonly string[] }>>,
): Command[] {
  const commands: Command[] = [];
  for (const goalId of [...new Set(goalIds)]) {
    const goal = goals[goalId];
    if (!goal) throw new Error(`目标不存在：${goalId}`);
    if (goal.itemIds.includes(riskId)) continue;
    commands.push({
      type: 'update_goal',
      goalId,
      patch: { itemIds: [...goal.itemIds, riskId] },
      reason: '关联风险',
    });
  }
  return commands;
}

/** 没有证据时必须给出明确结论；有证据时结论可留空。 */
export function riskCloseError(evidenceCount: number, conclusion: string): string | null {
  if (evidenceCount === 0 && conclusion.trim().length === 0) {
    return '当前没有证据，必须填写关闭结论';
  }
  return null;
}

/** 关闭风险固定为两条命令：先提交验收（review），再 complete_node 关闭。 */
export function riskCloseCommands(riskId: string, conclusion: string): Command[] {
  const reason = conclusion.trim();
  return [
    { type: 'change_status', nodeId: riskId, to: 'review', reason: '关闭风险：提交验收' },
    { type: 'complete_node', nodeId: riskId, ...(reason.length > 0 ? { reason } : {}) },
  ];
}
