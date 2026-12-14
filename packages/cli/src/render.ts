import type { NodeStatus, ItemReadModel } from '@project-engine/core';

const STATUS_LABEL: Record<NodeStatus, string> = {
  draft: '草稿',
  not_started: '未开始',
  in_progress: '进行中',
  review: '待验收',
  completed: '已完成',
  paused: '已暂停',
  cancelled: '已取消',
};

function percent(progress: ItemReadModel['progress']): string {
  return progress.value === null ? '未知' : `${Math.round(progress.value * 100)}%`;
}

function marker(node: ItemReadModel): string {
  if (node.status === 'completed') return '✓';
  if (node.status === 'cancelled') return '×';
  if (node.status === 'review') return '◆';
  if (node.blockedBy.length > 0) return '⛔';
  if (node.status === 'in_progress') return '▶';
  return '·';
}

/** 给人和 AI 都能读的树：缩进 + 状态 + 进度。 */
export function renderTree(node: ItemReadModel, depth = Number.POSITIVE_INFINITY): string {
  const lines: string[] = [];
  const walk = (current: ItemReadModel, level: number) => {
    if (level > depth) return;
    const indent = '  '.repeat(level);
    const weight = current.weight === 1 ? '' : ` w=${current.weight}`;
    lines.push(
      `${indent}${marker(current)} ${current.name}  ${percent(current.progress)}  ${STATUS_LABEL[current.status]}${weight}`,
    );
    current.children.forEach((child) => walk(child, level + 1));
  };
  walk(node, 0);
  return lines.join('\n');
}
