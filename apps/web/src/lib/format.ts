import type { NodeStatus, ProgressResult, ItemReadModel } from '@project-engine/core';

export const STATUS_LABEL: Record<NodeStatus, string> = {
  draft: '草稿',
  not_started: '未开始',
  in_progress: '进行中',
  review: '待验收',
  completed: '已完成',
  paused: '已暂停',
  cancelled: '已取消',
};

/** 缺陷页沿用团队现有叫法。 */
export const DEFECT_STATUS_LABEL: Record<NodeStatus, string> = {
  draft: '草稿',
  not_started: '新',
  in_progress: '接受/处理',
  review: '待验证',
  completed: '已关闭',
  paused: '挂起',
  cancelled: '不修复',
};

export function statusLabel(status: NodeStatus, defect = false): string {
  return (defect ? DEFECT_STATUS_LABEL : STATUS_LABEL)[status];
}

export function percent(progress: ProgressResult): string {
  return progress.value === null ? '—' : `${Math.round(progress.value * 100)}%`;
}

export function ratio(value: number | null): number {
  return value === null ? 0 : Math.round(value * 100);
}

export function formatDateTime(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatDate(value: string | null): string {
  return value ? value.slice(0, 10) : '—';
}

/** 线程产出里的 before/after 是任意 JSON：null 显示为「无」，其它值保持原样。 */
export function formatThreadValue(value: unknown): string {
  if (value === null || value === undefined) return '（无）';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

const TYPE_LABEL: Record<string, string> = {
  goal: '目标',
  version: '版本',
  requirement: '需求',
  task: '任务',
  skill: '技能',
  skill_stage: '技能阶段',
  art: '美术',
  defect: '缺陷',
  defect_group: '缺陷库',
  module: '模块',
};

export function typeLabel(type: string): string {
  return TYPE_LABEL[type] ?? type;
}

export function collect(node: ItemReadModel): ItemReadModel[] {
  const out: ItemReadModel[] = [node];
  for (const child of node.children) out.push(...collect(child));
  return out;
}

export function findByName(nodes: readonly ItemReadModel[], name: string): ItemReadModel | undefined {
  return nodes.find((node) => node.name === name);
}

export function isOverdue(node: ItemReadModel, today = new Date().toISOString().slice(0, 10)): boolean {
  if (!node.plannedEnd) return false;
  if (node.status === 'completed' || node.status === 'cancelled') return false;
  return node.plannedEnd < today;
}

export function defectSevTone(severity: string): string {
  if (severity === '严重' || severity === '致命') return 'tone-danger';
  if (severity === '建议') return 'tone-muted';
  return 'tone-neutral';
}
