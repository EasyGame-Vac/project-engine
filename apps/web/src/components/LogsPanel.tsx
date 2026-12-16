import type { DomainEvent } from '@project-engine/core';
import { DataTable, type Column } from './DataTable';
import { FilterChips, FilterToolbar } from './FilterControls';
import { Person, Tag } from './Pills';
import { usePageFilters } from '../hooks/usePageFilters';
import { actorName, eventLabel, eventSummary } from '../lib/events';
import { formatDateTime } from '../lib/format';
import { entityName, matches, type PageProps } from '../pages/shared';

const TYPE_OPTIONS = [
  { value: 'item.created', label: '创建节点' },
  { value: 'item.status_changed', label: '状态变更' },
  { value: 'item.progress_changed', label: '进度上报' },
  { value: 'item.completed', label: '验收通过' },
  { value: 'item.cancelled', label: '取消' },
  { value: 'dependency.added', label: '添加依赖' },
  { value: 'evidence.submitted', label: '提交证据' },
];

/** 设置页「日志中心」分区：只追加的操作历史。 */
export function LogsPanel({
  workspace,
  me,
  query,
  onQuery,
  onOpen,
}: Pick<PageProps, 'workspace' | 'me' | 'query' | 'onQuery' | 'onOpen'>) {
  const { service } = workspace;
  const filters = usePageFilters({
    scope: 'logs',
    projectId: service.state.project.id,
    userId: me.id,
    defaults: { types: [] as string[] },
    options: { types: TYPE_OPTIONS.map((option) => option.value) },
  });
  const selected = filters.filters.types;
  const setSelected = (values: string[]) => filters.setFilter('types', values);

  const searched = [...service.state.events]
    .reverse()
    .filter((event) => {
      const nodeName = event.nodeId ? entityName(service.state, event.nodeId) : '';
      return matches(query, nodeName, event.type, actorName(event), event.reason ?? '');
    });
  const typeCounts = new Map<string, number>();
  for (const event of searched) typeCounts.set(event.type, (typeCounts.get(event.type) ?? 0) + 1);
  const rows = searched.filter((event) => selected.length === 0 || selected.includes(event.type));

  const columns: Column<DomainEvent>[] = [
    {
      key: 'at',
      title: '时间',
      width: '146px',
      render: (event) => <span className="mono muted">{formatDateTime(event.occurredAt)}</span>,
    },
    {
      key: 'actor',
      title: '操作者',
      width: '120px',
      render: (event) => <Person id={event.actorId} />,
    },
    {
      key: 'type',
      title: '类型',
      width: '120px',
      render: (event) => <Tag tone={event.type === 'item.cancelled' ? 'danger' : 'neutral'}>{eventLabel(event.type)}</Tag>,
    },
    {
      key: 'node',
      title: '对象',
      render: (event) =>
        event.nodeId ? (
          <button
            type="button"
            className="link-button"
            onClick={(clickEvent) => {
              clickEvent.stopPropagation();
              onOpen(event.nodeId!);
            }}
          >
            {entityName(service.state, event.nodeId)}
          </button>
        ) : (
          <span className="muted">项目</span>
        ),
    },
    {
      key: 'summary',
      title: '说明',
      width: '260px',
      render: (event) => (
        <span className="muted">
          {eventSummary(event)}
          {event.reason ? ` · ${event.reason}` : ''}
        </span>
      ),
    },
    {
      key: 'revision',
      title: '修订',
      width: '80px',
      render: (event) => <span className="mono muted">#{event.projectRevision}</span>,
    },
  ];

  return (
    <>
      <FilterToolbar
        variant="panel"
        active={selected.length > 0 || query.trim().length > 0}
        onReset={() => {
          filters.resetFilters();
          onQuery('');
        }}
        actions={<span className="muted small">当前条件下共 {rows.length} 条操作记录</span>}
      >
        <FilterChips
          multiple
          values={selected}
          onChange={setSelected}
          allLabel="全部"
          options={TYPE_OPTIONS.map((option) => ({
            ...option,
            count: typeCounts.get(option.value) ?? 0,
          }))}
          ariaLabel="日志类型筛选"
        />
      </FilterToolbar>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(row) => row.eventId}
        onRowClick={(row) => {
          if (row.nodeId) onOpen(row.nodeId);
        }}
      />
    </>
  );
}
