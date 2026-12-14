import { DomainError } from './errors.js';
import { getItem, itemParentId, tryGetItem } from './graph.js';
import type { DependencyEdge, ProjectState } from './types.js';

/** 邻接表：from → to。依赖语义是 prerequisite → dependent。 */
type Adjacency = Map<string, string[]>;

function buildAdjacency(edges: readonly DependencyEdge[]): Adjacency {
  const adjacency: Adjacency = new Map();
  for (const edge of edges) {
    const list = adjacency.get(edge.prerequisiteId) ?? [];
    list.push(edge.dependentId);
    adjacency.set(edge.prerequisiteId, list);
  }
  return adjacency;
}

/**
 * 在 from → to 图中查找环。
 * cycle=true 时返回环上的节点序列，便于报错定位。
 */
export function findCycle(
  edges: ReadonlyArray<{ from: string; to: string }>,
): string[] | null {
  const adjacency: Adjacency = new Map();
  for (const edge of edges) {
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge.to);
    adjacency.set(edge.from, list);
  }

  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  const stack: string[] = [];

  const visit = (node: string): string[] | null => {
    color.set(node, GRAY);
    stack.push(node);
    for (const next of adjacency.get(node) ?? []) {
      const state = color.get(next) ?? WHITE;
      if (state === GRAY) {
        const start = stack.indexOf(next);
        return [...stack.slice(start), next];
      }
      if (state === WHITE) {
        const found = visit(next);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(node, BLACK);
    return null;
  };

  for (const node of adjacency.keys()) {
    if ((color.get(node) ?? WHITE) === WHITE) {
      const found = visit(node);
      if (found) return found;
    }
  }
  return null;
}

/**
 * 结构死锁检查：把「子节点必须先完成」也当成一条边（child → parent），
 * 与依赖边合并后若无环，则不存在「父等子、子等父」这类隐性等待。
 *
 * 这是架构文档 §4.1 要求的联合校验。只检查依赖图是不够的：
 * 依赖 A→B 本身无环，但若 A 是 B 的祖先，B 永远等不到 A 完成。
 */
export function findStructuralDeadlock(state: ProjectState): string[] | null {
  const edges: { from: string; to: string }[] = [];
  for (const item of Object.values(state.items)) {
    if (item.deletedAt !== null) continue;
    const parentId = itemParentId(state, item.id);
    if (parentId !== null) {
      edges.push({ from: item.id, to: parentId });
    }
  }
  for (const edge of state.dependencies) {
    edges.push({ from: edge.prerequisiteId, to: edge.dependentId });
  }
  return findCycle(edges);
}

export function assertNoDependencyCycle(state: ProjectState, edge: DependencyEdge): void {
  const existing = state.dependencies.filter(
    (e) => e.prerequisiteId === edge.prerequisiteId && e.dependentId === edge.dependentId,
  );
  if (existing.length > 0) {
    throw new DomainError('DUPLICATE', '依赖边已存在', edge);
  }
  const cycle = findCycle([
    ...state.dependencies.map((e) => ({ from: e.prerequisiteId, to: e.dependentId })),
    { from: edge.prerequisiteId, to: edge.dependentId },
  ]);
  if (cycle) {
    throw new DomainError('CYCLE_DETECTED', `依赖形成环路：${cycle.join(' → ')}`, { cycle });
  }
  const deadlock = findStructuralDeadlock({
    ...state,
    dependencies: [...state.dependencies, edge],
  });
  if (deadlock) {
    throw new DomainError(
      'DEADLOCK_DETECTED',
      `依赖与父子完成条件形成死锁：${deadlock.join(' → ')}`,
      { cycle: deadlock, edge },
    );
  }
}

/** 拓扑序（仅依赖边）。有环时抛错。 */
export function topologicalOrder(state: ProjectState): string[] {
  const ids = Object.values(state.items)
    .filter((item) => item.deletedAt === null)
    .map((item) => item.id);
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const adjacency = buildAdjacency(state.dependencies);

  for (const [, targets] of adjacency) {
    for (const target of targets) {
      indegree.set(target, (indegree.get(target) ?? 0) + 1);
    }
  }

  const queue = ids.filter((id) => (indegree.get(id) ?? 0) === 0);
  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    order.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const remaining = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }

  if (order.length !== ids.length) {
    throw new DomainError('CYCLE_DETECTED', '依赖图存在环，无法拓扑排序', {});
  }
  return order;
}

/** 校验一条待添加依赖的两端都有效。 */
export function assertDependencyEndpoints(state: ProjectState, edge: DependencyEdge): void {
  if (edge.prerequisiteId === edge.dependentId) {
    throw new DomainError('INVALID_ARGUMENT', '节点不能依赖自身', edge);
  }
  const prerequisite = tryGetItem(state, edge.prerequisiteId);
  if (!prerequisite || prerequisite.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `前置事项不存在：${edge.prerequisiteId}`, edge);
  }
  const dependent = getItem(state, edge.dependentId);
  if (dependent.deletedAt !== null) {
    throw new DomainError('NODE_NOT_FOUND', `被依赖节点已删除：${edge.dependentId}`, edge);
  }
}
