import type { ItemReadModel } from '@project-engine/core';
import type { PageProps } from '../pages/shared';
import { StatusPill, Tag } from './Pills';

export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type Priority = (typeof PRIORITIES)[number] | '';

/** 事项上的优先级存在 metadata.priority，不是领域字段。 */
export function priorityOf(node: ItemReadModel): Priority {
  const raw = node.metadata['priority'];
  if (typeof raw === 'string' && (PRIORITIES as readonly string[]).includes(raw)) {
    return raw as Priority;
  }
  return '';
}

const STATUS_RANK: Record<string, number> = {
  in_progress: 0,
  review: 1,
  paused: 2,
  not_started: 3,
  draft: 4,
  completed: 5,
};

/** 事项表格：名称 / 优先级 / 进度 / 状态与操作。开发进度和开发事项页共用。 */
export function ItemTable({
  nodes,
  editable,
  onOpen,
  onCommand,
  systemNames,
}: {
  nodes: readonly ItemReadModel[];
  editable: boolean;
  onOpen: (id: string) => void;
  onCommand: PageProps['onCommand'];
  /** 提供时在事项名下方显示从属系统（开发事项页用） */
  systemNames?: ReadonlyMap<string, string>;
}) {
  const sorted = [...nodes].sort(
    (a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9),
  );
  return (
    <div className="dev-table dev-item-table">
      <div className="dev-table-head">
        <span>事项名称</span>
        <span>优先级</span>
        <span>进度</span>
        <span>状态</span>
      </div>
      {sorted.length === 0 ? (
        <p className="muted small dev-table-empty">没有符合条件的事项</p>
      ) : (
        sorted.map((node) => {
          const priority = priorityOf(node);
          const progress = node.progress.value === null ? '—' : `${Math.round(node.progress.value * 100)}%`;
          return (
            <div className="dev-item-row" key={node.id}>
              <div className="dev-item-title">
                <button
                  type="button"
                  className="link-button dev-item-name"
                  title={node.goal || node.name}
                  onClick={() => onOpen(node.id)}
                >
                  {node.name}
                </button>
                {node.goal ? <span className="dev-item-summary">{node.goal}</span> : null}
                {systemNames && node.systemIds.length > 0 ? (
                  <span className="dev-item-systems">
                    {node.systemIds.map((id) => (
                      <Tag key={id} tone="neutral">{systemNames.get(id) ?? id}</Tag>
                    ))}
                  </span>
                ) : null}
              </div>
              <span>
                {editable ? (
                  <select
                    className={`dev-priority dev-priority-${priority || 'none'}`}
                    value={priority}
                    onChange={(event) => {
                      const value = event.target.value;
                      const metadata = { ...node.metadata };
                      if (value) metadata['priority'] = value;
                      else delete metadata['priority'];
                      onCommand({ type: 'update_node', nodeId: node.id, patch: { metadata } });
                    }}
                  >
                    <option value="">—</option>
                    {PRIORITIES.map((item) => (
                      <option key={item} value={item}>{item}</option>
                    ))}
                  </select>
                ) : priority ? (
                  <span className={`priority-badge priority-badge-${priority}`}>{priority}</span>
                ) : (
                  <span className="muted">—</span>
                )}
              </span>
              <span className="muted small">{progress}</span>
              <span className="dev-item-status">
                {editable && node.status !== 'completed' ? (
                  <select
                    className="dev-status-select"
                    value={node.status}
                    onChange={(event) =>
                      onCommand({
                        type: 'change_status',
                        nodeId: node.id,
                        to: event.target.value as 'draft' | 'not_started' | 'in_progress' | 'review' | 'paused',
                      })
                    }
                  >
                    <option value="draft">草稿</option>
                    <option value="not_started">未开始</option>
                    <option value="in_progress">进行中</option>
                    <option value="review">待验收</option>
                    <option value="paused">已暂停</option>
                  </select>
                ) : (
                  <StatusPill status={node.status} />
                )}
              </span>
            </div>
          );
        })
      )}
    </div>
  );
}
