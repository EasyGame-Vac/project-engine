import {
  ProjectService,
  type ItemReadModel,
  type ProjectState,
} from '@project-engine/core';

export interface ProjectIds {
  /** 版本锚点：优先非草稿版本 */
  version: string;
  /** 计划中的下一个版本 */
  planning: string;
  /** 缺陷分组事项（页面用它取缺陷列表） */
  defects: string;
}

export interface Workspace {
  service: ProjectService;
  ids: ProjectIds;
}

/** 从项目状态解析页面需要的锚点，不依赖任何预置数据。 */
export function resolveIds(state: ProjectState): ProjectIds {
  const versions = Object.values(state.versions).filter((version) => version.deletedAt === null);
  const defects = Object.values(state.items).find(
    (item) => item.deletedAt === null && item.type === 'defect_group',
  );
  // 版本锚点先找进行中的版本；已取消的版本只是历史记录，不能当作「当前版本」展示。
  const preferred =
    versions.find((version) => version.status === 'in_progress') ??
    versions.find((version) => version.status !== 'draft' && version.status !== 'cancelled') ??
    versions.find((version) => version.status !== 'draft') ??
    versions[0];
  return {
    version: preferred?.id ?? state.project.rootId,
    planning: versions.find((version) => version.status === 'draft')?.id ?? state.project.rootId,
    defects: defects?.id ?? state.project.rootId,
  };
}

/** 扁平化事项森林，供列表/选择类页面使用。 */
export function flattenItems(items: readonly ItemReadModel[]): ItemReadModel[] {
  const out: ItemReadModel[] = [];
  const walk = (node: ItemReadModel) => {
    out.push(node);
    node.children.forEach(walk);
  };
  items.forEach(walk);
  return out;
}

export function toWorkspace(state: ProjectState): Workspace {
  return { service: new ProjectService(state), ids: resolveIds(state) };
}
