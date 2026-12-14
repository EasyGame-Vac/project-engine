import { useState } from 'react';
import type { DomainEvent } from '@project-engine/core';
import { DataTable, type Column } from './DataTable';
import { FilterBar } from './FilterBar';
import { Person, Tag } from './Pills';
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
export function LogsPanel({ workspace, query, onOpen }: Pick<PageProps, 'workspace' | 'query' | 'onOpen'>) {
  const [selected, setSelected] = useState<string[]>([]);
  const { service } = workspace;

  const rows = [...service.state.events]
    .reverse()
    .filter((event) => selected.length === 0 || selected.includes(event.type))
    .filter((event) => {
      const nodeName = event.nodeId ? entityName(service.state, event.nodeId) : '';
      return matches(query, nodeName, event.type, actorName(event), event.reason ?? '');
    });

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
      <FilterBar
        total={rows.length}
        pageSize={200}
        description={`当前条件下共 ${rows.length} 条操作记录`}
        filterOptions={TYPE_OPTIONS}
        selected={selected}
        onToggle={(value) =>
          setSelected((current) =>
            current.includes(value) ? current.filter((item) => item !== value) : [...current, value],
          )
        }
        onClear={() => setSelected([])}
      />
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
