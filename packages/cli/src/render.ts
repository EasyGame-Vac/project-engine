import type {
  ItemReadModel,
  NodeStatus,
  PlanDiff,
  PlanDiffCollection,
  PlanDiffEntry,
} from '@project-engine/core';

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

// ---------------------------------------------------------------------------
// 批量命令预演：按实体分组渲染变更集
// ---------------------------------------------------------------------------

/** 默认摘要展示的关键字段；--verbose 才展开全部变化字段与值。 */
const DIFF_KEY_FIELDS: Record<PlanDiffCollection, ReadonlySet<string>> = {
  items: new Set([
    'name',
    'type',
    'status',
    'goal',
    'weight',
    'owner',
    'plannedEnd',
    'criteria',
    'evidence',
    'reopenedCount',
    'completedAt',
    'deletedAt',
  ]),
  systems: new Set(['name', 'status', 'criteria', 'completedAt', 'deletedAt']),
  versions: new Set(['name', 'description', 'status', 'completedAt', 'deletedAt']),
  goals: new Set([
    'name',
    'content',
    'status',
    'scope',
    'versionId',
    'systemId',
    'kind',
    'itemIds',
    'removalKind',
    'removalReason',
  ]),
  dependencies: new Set(['prerequisiteId', 'dependentId']),
  systemLinks: new Set(['itemId', 'systemId']),
};

/** added / removed 行内展示的事实字段（值直接打印）。 */
const DIFF_INLINE_FIELDS = new Set([
  'type',
  'status',
  'scope',
  'kind',
  'weight',
  'owner',
  'plannedEnd',
  'deletedAt',
  'itemIds',
  'versionId',
  'systemId',
]);

function formatDiffValue(value: unknown): string {
  if (value === undefined) return '（无）';
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

function inlineDiffFacts(entry: PlanDiffEntry): string {
  const parts = entry.fields
    .filter((change) => DIFF_INLINE_FIELDS.has(change.field))
    .map((change) => {
      const value = entry.kind === 'removed' ? change.before : change.after;
      return `${change.field}=${formatDiffValue(value)}`;
    });
  return parts.length === 0 ? '' : `（${parts.join('，')}）`;
}

/**
 * 稳定文本渲染：集合按 diff 的固定顺序，条目已按 id 排序。
 * 默认只显示关键字段名；--verbose 展开 updated 的全部字段与 before/after。
 */
export function renderPlanDiff(diff: PlanDiff, verbose: boolean): string[] {
  const lines: string[] = ['变更集：'];
  for (const group of diff.groups) {
    lines.push(`  ${group.collection}`);
    for (const entry of group.added) {
      lines.push(`    + ${entry.id} ${entry.label}${inlineDiffFacts(entry)}`);
    }
    for (const entry of group.updated) {
      const keyFields = DIFF_KEY_FIELDS[entry.collection];
      const visible = entry.fields.filter((change) => keyFields.has(change.field));
      const hidden = entry.fields.length - visible.length;
      const names = (verbose ? entry.fields : visible).map((change) => change.field);
      let line = `    ~ ${entry.id} ${entry.label}`;
      if (names.length > 0) line += ` [${names.join(', ')}]`;
      if (!verbose && visible.length === 0) line += '（仅非关键字段变化）';
      else if (!verbose && hidden > 0) line += `（另有 ${hidden} 个字段）`;
      if (!verbose && hidden > 0) line += '，--verbose 展开';
      lines.push(line);
      if (verbose) {
        for (const change of entry.fields) {
          lines.push(
            `        ${change.field}: ${formatDiffValue(change.before)} → ${formatDiffValue(change.after)}`,
          );
        }
      }
    }
    for (const entry of group.removed) {
      lines.push(`    - ${entry.id} ${entry.label}${inlineDiffFacts(entry)}`);
    }
  }
  lines.push(`  合计：+${diff.summary.added} ~${diff.summary.updated} -${diff.summary.removed}`);
  return lines;
}
