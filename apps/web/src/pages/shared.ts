import { evaluateVersion, type Command, type ItemReadModel } from '@project-engine/core';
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
