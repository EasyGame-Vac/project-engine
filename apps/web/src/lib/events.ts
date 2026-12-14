import type { DomainEvent, ProjectService } from '@project-engine/core';
import { memberOf } from '../lib/members';

const EVENT_LABEL: Record<string, string> = {
  'project.created': '创建项目',
  'project.updated': '修改项目',
  'item.created': '创建节点',
  'item.updated': '编辑节点',
  'item.moved': '移动节点',
  'item.decomposed': '分解目标',
  'item.status_changed': '状态变更',
  'item.completed': '验收通过',
  'item.reopened': '重新打开',
  'item.cancelled': '取消',
  'item.deleted': '删除',
  'item.progress_changed': '进度上报',
  'item.weight_changed': '调整权重',
  'goal.changed': '修改目标',
  'dependency.added': '添加依赖',
  'dependency.removed': '移除依赖',
  'evidence.submitted': '提交证据',
  'criterion.updated': '更新验收条件',
};

export function eventLabel(type: string): string {
  return EVENT_LABEL[type] ?? type;
}

export function eventNodeName(event: DomainEvent, service: ProjectService): string {
  if (!event.nodeId) return '—';
  const state = service.state;
  return (
    state.items[event.nodeId]?.name ??
    state.systems[event.nodeId]?.name ??
    state.versions[event.nodeId]?.name ??
    event.nodeId
  );
}

export function eventSummary(event: DomainEvent): string {
  const payload = event.payload;
  switch (event.type) {
    case 'item.status_changed':
      return `${String(payload['from'])} → ${String(payload['to'])}`;
    case 'item.progress_changed':
      return `${formatValue(payload['from'])} → ${formatValue(payload['to'])}`;
    case 'item.created':
      return payload['parentId'] ? '新增子节点' : '创建';
    case 'dependency.added':
      return '新增前置依赖';
    case 'evidence.submitted':
      return String(payload['uri'] ?? '');
    case 'item.completed':
      return '验收条件全部满足';
    case 'item.cancelled':
      return event.reason ?? '';
    default:
      return event.reason ?? '';
  }
}

function formatValue(value: unknown): string {
  if (typeof value !== 'number') return value === null ? '未上报' : String(value ?? '—');
  return `${Math.round(value * 100)}%`;
}

export function actorName(event: DomainEvent): string {
  return memberOf(event.actorId).name;
}
