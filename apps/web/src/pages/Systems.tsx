import { useState } from 'react';
import type { ItemReadModel, NodeStatus } from '@project-engine/core';
import { openEntity } from '../components/EntityLink';
import { FilterChips, FilterToolbar } from '../components/FilterControls';
import { PRIORITIES } from '../components/ItemTable';
import { NodeDialog } from '../components/NodeDialog';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { usePageFilters } from '../hooks/usePageFilters';
import { canWrite, matches, versionView, type PageProps } from './shared';

type StatusFilter = 'all' | 'doing' | 'todo' | 'done';

const STATUS_TABS: ReadonlyArray<{ key: StatusFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'doing', label: '推进中' },
  { key: 'todo', label: '未开始' },
  { key: 'done', label: '已完成' },
];

const STATUS_LABEL: Record<NodeStatus, string> = {
  draft: '草稿',
  not_started: '未开始',
  in_progress: '进行中',
  review: '待验收',
  paused: '暂停',
  completed: '已完成',
  cancelled: '已取消',
};
const STATUS_TONE: Record<NodeStatus, 'neutral' | 'accent' | 'warn' | 'danger'> = {
  draft: 'neutral',
  not_started: 'neutral',
  in_progress: 'accent',
  review: 'warn',
  paused: 'warn',
  completed: 'accent',
  cancelled: 'danger',
};

function flatten(node: ItemReadModel): ItemReadModel[] {
  return [node, ...node.children.flatMap(flatten)];
}

function tagsOf(node: { metadata: Record<string, unknown> }): string[] {
  const raw = node.metadata['tags'];
  if (Array.isArray(raw)) return raw.filter((tag): tag is string => typeof tag === 'string');
  if (typeof raw === 'string') {
    return raw.split(',').map((tag) => tag.trim()).filter(Boolean);
  }
  return [];
}

function systemPriority(system: { metadata: Record<string, unknown> }): string {
  const raw = system.metadata['priority'];
  return typeof raw === 'string' ? raw : '';
}

function inStatus(node: { status: NodeStatus }, filter: StatusFilter): boolean {
  switch (filter) {
    case 'done':
      return node.status === 'completed';
    case 'doing':
      return ['in_progress', 'review', 'paused'].includes(node.status);
    case 'todo':
      return ['not_started', 'draft'].includes(node.status);
    default:
      return true;
  }
}

function progressPercent(system: {
  progress: { value: number | null };
}): number | null {
  const value = system.progress.value;
  return value === null ? null : Math.round(value * 100);
}

/** 开发系统：卡片网格展示所有系统 / 模块，点击卡片进入系统详情。 */
export function SystemsPage({
  workspace,
  me,
  query,
  onQuery,
  onCommand,
  onCreateNode,
  onNavigate,
  onOpenSystem,
}: PageProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { service } = workspace;
  const state = service.state;
  const root = service.itemTree();
  const version = versionView(workspace);
  const all = flatten(root);
  // 系统是独立实体，通过 SystemLink 关联事项，不再从版本/事项树里找。
  const systems = service.readModel().systems;
  const editable = canWrite(me.role);
  const filters = usePageFilters({
    scope: 'systems',
    projectId: state.project.id,
    userId: me.id,
    defaults: { status: 'all' as StatusFilter },
    options: { status: ['all', 'doing', 'todo', 'done'] },
  });
  const status = filters.filters.status;
  const setStatus = (value: StatusFilter) => filters.setFilter('status', value);

  const itemCounts = new Map(
    systems.map((system) => [
      system.id,
      all.filter((node) => node.systemIds.includes(system.id) && node.status !== 'cancelled'),
    ]),
  );
  const counts = {
    all: systems.length,
    doing: systems.filter((node) => inStatus(node, 'doing')).length,
    todo: systems.filter((node) => inStatus(node, 'todo')).length,
    done: systems.filter((node) => inStatus(node, 'done')).length,
  };
  const rows = systems.filter(
    (node) => inStatus(node, status) && matches(query, node.name, node.description, ...tagsOf(node)),
  );

  const setPriority = (nodeId: string, metadata: Record<string, unknown>, value: string) => {
    const next = { ...metadata };
    if (value) next['priority'] = value;
    else delete next['priority'];
    onCommand({ type: 'update_node', nodeId, patch: { metadata: next } });
  };

  const submit = (values: Record<string, string>) => {
    const name = values['name']?.trim() ?? '';
    if (!name) return;
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        await onCreateNode({
          name,
          type: 'system',
          parentId: version.id,
          goal: values['goal']?.trim(),
          metadata: {
            tags: (values['tags'] ?? '').split(',').map((tag) => tag.trim()).filter(Boolean),
            ...(values['priority'] ? { priority: values['priority'] } : {}),
          },
        });
        setDialogOpen(false);
        filters.resetFilters();
        onQuery('');
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <>
      <PageHeader
        page="systems"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索系统、描述或标签"
        actions={
          <>
            <button type="button" className="ghost" onClick={() => onNavigate('development')}>
              表格视图
            </button>
            {editable ? (
              <button type="button" className="primary" onClick={() => setDialogOpen(true)}>
                新建系统
              </button>
            ) : (
              <Tag tone="neutral">只读</Tag>
            )}
          </>
        }
      />
      <FilterToolbar
        variant="flush"
        active={status !== 'all' || query.trim().length > 0}
        onReset={() => {
          filters.resetFilters();
          onQuery('');
        }}
      >
        <FilterChips
          options={STATUS_TABS.map((tab) => ({
            value: tab.key,
            label: tab.label,
            count: counts[tab.key],
          }))}
          value={status}
          onChange={(value) => setStatus(value as StatusFilter)}
          ariaLabel="系统状态筛选"
        />
      </FilterToolbar>
      <div className="page-body">
        <section className="panel">
          <div className="panel-head">
            <h2>系统</h2>
          </div>
          <div className="system-grid">
            {rows.map((node) => {
              const items = itemCounts.get(node.id) ?? [];
              const done = items.filter((item) => item.status === 'completed').length;
              const priority = systemPriority(node);
              const pct = progressPercent(node);
              return (
                <div key={node.id} className="system-card" onClick={() => openEntity(state, node.id, { onNavigate, onOpenSystem })}>
                  <div className="system-card-head">
                    <b className="system-card-name">{node.name}</b>
                    <Tag tone={STATUS_TONE[node.status]}>{STATUS_LABEL[node.status]}</Tag>
                  </div>
                  <p className="system-card-desc">{node.description || '（未填写描述）'}</p>
                  {tagsOf(node).length > 0 ? (
                    <div className="system-card-tags">
                      {tagsOf(node).map((tag) => <Tag key={tag} tone="accent">{tag}</Tag>)}
                    </div>
                  ) : null}
                  <div className={`system-card-bar${pct === null ? ' is-unknown' : ''}`}>
                    <div className="system-card-bar-fill" style={{ width: `${pct ?? 0}%` }} />
                  </div>
                  <div className="system-card-meta">
                    <span className={pct === null ? 'muted' : undefined}>
                      {pct === null ? '进度 未知' : `进度 ${pct}%`}
                    </span>
                    <span>事项 {done}/{items.length}</span>
                    {editable ? (
                      <select
                        className={`dev-priority dev-priority-${priority || 'none'}`}
                        value={priority}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => setPriority(node.id, node.metadata, event.target.value)}
                      >
                        <option value="">—</option>
                        {PRIORITIES.map((item) => <option key={item} value={item}>{item}</option>)}
                      </select>
                    ) : priority ? (
                      <Tag tone="accent">{priority}</Tag>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {rows.length === 0 ? (
              <p className="muted small system-grid-empty">没有匹配的系统或模块。</p>
            ) : null}
          </div>
          <p className="muted small system-list-hint">
            点击卡片进入系统详情。系统只是组织维度，事项通过从属关系关联，不是系统的子节点。
          </p>
        </section>
      </div>
      {dialogOpen ? (
        <NodeDialog
          title="新建系统"
          description="系统挂在版本下，之后再把事项关联到它。"
          fields={[
            { key: 'name', label: '系统 / 模块名称', required: true, placeholder: '如 订单系统' },
            { key: 'goal', label: '目标说明', type: 'textarea' },
            { key: 'tags', label: '归属标签', type: 'tags', placeholder: '如 养成, 角色' },
            { key: 'priority', label: '优先级', type: 'select', options: PRIORITIES.map((item) => ({ value: item, label: item })) },
          ]}
          submitLabel="创建系统"
          busy={busy}
          error={error}
          onSubmit={submit}
          onClose={() => setDialogOpen(false)}
        />
      ) : null}
    </>
  );
}
