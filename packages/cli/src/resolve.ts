import type { ItemReadModel } from '@project-engine/core';
import type { ProjectListItem } from './client.js';
import { HubError } from './client.js';

/**
 * 系统与版本不是事项，不在 itemTree 里；但 goal add --version/--system、expect 等
 * 命令要用名称或 id 引用它们。loadModel 每次读取后把这类“辅助节点”登记进来。
 */
const auxNodes = new Map<string, ItemReadModel>();

export function registerAuxNodes(
  records: Iterable<{ id: string; name: string; type?: string }>,
): void {
  auxNodes.clear();
  for (const record of records) {
    auxNodes.set(record.id, {
      id: record.id,
      name: record.name,
      type: (record.type ?? 'system') as ItemReadModel['type'],
    } as ItemReadModel);
  }
}

export function collect(node: ItemReadModel): ItemReadModel[] {
  const out: ItemReadModel[] = [node];
  for (const child of node.children) out.push(...collect(child));
  return out;
}

/** id → 路径（如「v0.4 内测/战斗/技能逻辑」），用于报错与展示。 */
export function buildPaths(root: ItemReadModel): Map<string, string> {
  const paths = new Map<string, string>();
  const walk = (node: ItemReadModel, prefix: string) => {
    const path = prefix.length === 0 ? node.name : `${prefix}/${node.name}`;
    paths.set(node.id, path);
    node.children.forEach((child) => walk(child, path));
  };
  walk(root, '');
  return paths;
}

export function resolveProject(projects: readonly ProjectListItem[], ref: string): ProjectListItem {
  const byId = projects.find((project) => project.id === ref);
  if (byId) return byId;
  const byName = projects.filter((project) => project.name === ref);
  if (byName.length === 1) return byName[0] as ProjectListItem;
  if (byName.length > 1) {
    throw new HubError(
      'AMBIGUOUS_PROJECT',
      `有 ${byName.length} 个项目叫「${ref}」，请用 --project <id>`,
      undefined,
      byName.map((project) => project.id),
    );
  }
  throw new HubError(
    'PROJECT_NOT_FOUND',
    `找不到项目「${ref}」；可用：${projects.map((project) => project.name).join('、') || '（空）'}`,
  );
}

/**
 * 节点引用支持三种写法：
 * - 节点 id
 * - 完整路径 `v0.4 内测/战斗/技能逻辑`
 * - 唯一名称 `技能逻辑`
 */
export function resolveNode(root: ItemReadModel, ref: string): ItemReadModel {
  const flat = collect(root);
  const direct = flat.find((node) => node.id === ref);
  if (direct) return direct;
  const auxById = auxNodes.get(ref);
  if (auxById) return auxById;

  const paths = buildPaths(root);
  const exact = flat.filter((node) => node.name === ref);
  if (exact.length === 1) return exact[0] as ItemReadModel;
  if (exact.length > 1) {
    throw new HubError(
      'AMBIGUOUS_NODE',
      `有 ${exact.length} 个节点叫「${ref}」，请用路径或 id`,
      undefined,
      exact.map((node) => ({ id: node.id, path: paths.get(node.id) })),
    );
  }
  const auxByName = [...auxNodes.values()].filter((node) => node.name === ref);
  if (auxByName.length === 1) return auxByName[0] as ItemReadModel;
  if (auxByName.length > 1) {
    throw new HubError(
      'AMBIGUOUS_NODE',
      `有 ${auxByName.length} 个系统/版本叫「${ref}」，请用 id 引用`,
      undefined,
      auxByName.map((node) => ({ id: node.id, name: node.name })),
    );
  }

  // 名称精确匹配优先于路径解析：节点名本身可能含「/」（如「品质 / 次品与稀缺性」）。
  if (ref.includes('/')) {
    const wanted = ref.replace(/^\/+/, '');
    const match = flat.find((node) => {
      const path = paths.get(node.id);
      return path === wanted || path === `${root.name}/${wanted}`;
    });
    if (match) return match;
    throw new HubError('NODE_NOT_FOUND', `找不到路径「${ref}」`);
  }

  const loose = flat.filter((node) => node.name.toLowerCase() === ref.toLowerCase());
  if (loose.length === 1) return loose[0] as ItemReadModel;
  throw new HubError('NODE_NOT_FOUND', `找不到节点「${ref}」`);
}
