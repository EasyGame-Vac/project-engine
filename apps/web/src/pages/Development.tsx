import { useEffect, useState } from 'react';
import type { ItemReadModel } from '@project-engine/core';
import { ItemTable, PRIORITIES, priorityOf } from '../components/ItemTable';
import { NodeDialog } from '../components/NodeDialog';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { canWrite, matches, versionView, type PageProps } from './shared';
import { addView, listViews, removeView, type SavedView } from '../lib/views';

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

/** 系统的事项来自 systemIds 关联，不再是系统的子节点。 */
function itemsOfSystem(root: ItemReadModel, systemId: string): ItemReadModel[] {
  return flatten(root).filter(
    (node) => node.systemIds.includes(systemId) && node.status !== 'cancelled',
  );
}

function leafGroups(items: readonly ItemReadModel[]) {
  const leaves = items.filter((node) => node.status !== 'cancelled');
  return {
    leaves,
    done: leaves.filter((node) => node.status === 'completed'),
    doing: leaves.filter((node) => ['in_progress', 'review', 'paused'].includes(node.status)),
    todo: leaves.filter((node) => ['not_started', 'draft'].includes(node.status)),
  };
}

/** 按系统看开发进度：总览点系统进入独立界面，界面内是单表 + 状态筛选。 */
export function DevelopmentPage({
  workspace,
  me,
  query,
  onQuery,
  onOpen,
  onCommand,
  onCreateNode,
  devSystemId,
  onOpenSystem,
  onNavigate,
}: PageProps) {
  const [selectedSystemId, setSelectedSystemId] = useState<string | null>(devSystemId ?? null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'done' | 'doing' | 'todo'>('all');
  const [viewTag, setViewTag] = useState<string | null>(null);
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [views, setViews] = useState<SavedView[]>([]);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{
    kind: 'system' | 'item';
    parentId: string;
    initialSystemId?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { service } = workspace;
  const projectId = service.state.project.id;
  const root = service.itemTree();
  const version = versionView(workspace);
  const editable = canWrite(me.role);

  // 从概览等页面点系统进入时，同步选中目标
  useEffect(() => {
    if (devSystemId) setSelectedSystemId(devSystemId);
  }, [devSystemId]);

  useEffect(() => {
    setViews(listViews(projectId));
    setActiveViewId(null);
  }, [projectId]);

  const applyView = (view: SavedView) => {
    setActiveViewId(view.id);
    setSelectedSystemId(view.systemId);
    onOpenSystem(view.systemId);
    setStatusFilter(view.status);
    setPriorityFilter(view.priority ?? 'all');
    setViewTag(view.tag);
    onQuery(view.query);
  };

  const saveCurrentView = () => {
    const name = window.prompt('视图名称');
    if (!name?.trim()) return;
    const view: SavedView = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: name.trim(),
      projectId,
      systemId: selectedSystemId,
      status: statusFilter,
      priority: priorityFilter,
      tag: viewTag,
      query,
      savedAt: new Date().toISOString(),
    };
    setViews(addView(view));
    setActiveViewId(view.id);
  };

  const clearFilters = () => {
    setSelectedSystemId(null);
    onOpenSystem(null);
    setStatusFilter('all');
    setPriorityFilter('all');
    setViewTag(null);
    onQuery('');
    setActiveViewId(null);
  };

  // 系统是独立实体，通过 SystemLink 关联事项；不再从版本/事项树里找系统。
  const candidates = service.readModel().systems;
  const versionNodes = flatten(root);
  const tagOptions = [...new Set(versionNodes.flatMap(tagsOf))].sort();
  const systems = (viewTag === null
    ? candidates
    : candidates.filter((system) => tagsOf(system).includes(viewTag))
  ).filter((system) => matches(query, system.name, system.description));
  const selected = selectedSystemId
    ? (candidates.find((system) => system.id === selectedSystemId) ?? null)
    : null;

  const openDialog = (kind: 'system' | 'item', parentId: string, initialSystemId?: string) => {
    setError(null);
    setDialog({ kind, parentId, initialSystemId });
  };

  const submit = (values: Record<string, string>) => {
    if (!dialog) return;
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const isSystem = dialog.kind === 'system';
        await onCreateNode({
          type: isSystem ? 'system' : 'task',
          name: values['name']?.trim() ?? '',
          // 事项不再是系统的子节点：系统和事项都直接挂在版本下。
          parentId: isSystem ? dialog.parentId : version.id,
          goal: values['goal']?.trim(),
          metadata: {
            tags: (values['tags'] ?? '').split(',').map((tag) => tag.trim()).filter(Boolean),
            ...(values['priority'] ? { priority: values['priority'] } : {}),
          },
          ...(isSystem
            ? {}
            : { systemIds: (values['systems'] ?? '').split(',').filter((id) => id.length > 0) }),
        });
        // 新建的事项是 draft；清掉搜索与状态筛选，确保它立刻可见。
        onQuery('');
        setStatusFilter('all');
        setDialog(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  // 弹窗必须在「系统详情」和「总览」两个分支都渲染，否则在系统详情里点新增看不到反应。
  const dialogNode = dialog ? (
    <NodeDialog
      title={dialog.kind === 'system' ? '新建系统' : '新增事项'}
      fields={[
        { key: 'name', label: dialog.kind === 'system' ? '系统 / 模块名称' : '事项名称', required: true, placeholder: dialog.kind === 'system' ? '如 修仙核心系统' : '如 御剑术·技能逻辑' },
        { key: 'goal', label: '目标说明', type: 'textarea' },
        ...(dialog.kind === 'system'
          ? [{ key: 'tags', label: '归属标签', type: 'tags' as const, options: tagOptions.map((tag) => ({ value: tag, label: tag })), placeholder: '如 养成, 角色' }]
          : [{
              key: 'systems',
              label: '从属系统',
              type: 'multi' as const,
              options: systems.map((system) => ({ value: system.id, label: system.name })),
              initial: dialog.initialSystemId ?? '',
              hint: '一个事项可同时属于多个系统',
            }]),
        { key: 'priority', label: '优先级', type: 'select', options: PRIORITIES.map((item) => ({ value: item, label: item })) },
      ]}
      submitLabel={dialog.kind === 'system' ? '创建系统' : '新增事项'}
      busy={busy}
      error={error}
      onSubmit={submit}
      onClose={() => setDialog(null)}
    />
  ) : null;

  // 系统独立界面
  if (selected) {
    const groups = leafGroups(itemsOfSystem(root, selected.id));
    const total = groups.leaves.length;
    const filterTabs: ReadonlyArray<{
      key: 'all' | 'done' | 'doing' | 'todo';
      label: string;
      count: number;
    }> = [
      { key: 'all', label: '全部', count: total },
      { key: 'done', label: '已实现', count: groups.done.length },
      { key: 'doing', label: '推进中', count: groups.doing.length },
      { key: 'todo', label: '未开始', count: groups.todo.length },
    ];
    const visible =
      statusFilter === 'done'
        ? groups.done
        : statusFilter === 'doing'
          ? groups.doing
          : statusFilter === 'todo'
            ? groups.todo
            : groups.leaves;
    const filtered = visible.filter(
      (node) =>
        matches(query, node.name, node.goal) &&
        (priorityFilter === 'all' || priorityOf(node) === priorityFilter),
    );

    return (
      <>
        <PageHeader
          page="development"
          query={query}
          onQuery={onQuery}
          title={selected.name}
          subtitle={`系统 / 模块 · ${version.name}`}
          searchPlaceholder="搜索该系统的事项"
          leading={
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setSelectedSystemId(null);
                onOpenSystem(null);
              }}
            >
              ← 返回
            </button>
          }
          actions={
            editable ? (
              <button type="button" className="primary" onClick={() => openDialog('item', version.id, selected.id)}>
                ＋ 新增事项
              </button>
            ) : (
              <Tag tone="neutral">只读</Tag>
            )
          }
        />
        <div className="page-body">
          <section className="panel">
            <div className="panel-head">
              <h2>事项明细</h2>
              <div className="dev-view-switch">
                {filterTabs.map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    className={statusFilter === tab.key ? 'dev-view-active' : ''}
                    onClick={() => setStatusFilter(tab.key)}
                  >
                    {tab.label} <span className="muted small">{tab.count}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="saved-view-bar">
              <select
                className="view-select"
                value={activeViewId ?? ''}
                onChange={(event) => {
                  const view = views.find((item) => item.id === event.target.value);
                  if (view) applyView(view);
                }}
              >
                <option value="">默认视图</option>
                {views.map((view) => (
                  <option key={view.id} value={view.id}>{view.name}</option>
                ))}
              </select>
              <select
                className="view-select"
                value={priorityFilter}
                onChange={(event) => {
                  setPriorityFilter(event.target.value);
                  setActiveViewId(null);
                }}
              >
                <option value="all">全部优先级</option>
                {PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>{priority}</option>
                ))}
              </select>
              <button type="button" className="link-button" onClick={saveCurrentView}>保存为视图</button>
              {activeViewId ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    setViews(removeView(projectId, activeViewId));
                    setActiveViewId(null);
                  }}
                >
                  删除视图
                </button>
              ) : null}
              <button type="button" className="link-button" onClick={clearFilters}>清空筛选</button>
            </div>
            {statusFilter !== 'all' || priorityFilter !== 'all' || viewTag || query ? (
              <div className="filter-chips">
                <span className="muted small">当前筛选</span>
                {statusFilter !== 'all' ? (
                  <span className="chip-combo">状态：{filterTabs.find((item) => item.key === statusFilter)?.label}
                    <button type="button" onClick={() => { setStatusFilter('all'); setActiveViewId(null); }} aria-label="移除状态筛选">×</button>
                  </span>
                ) : null}
                {priorityFilter !== 'all' ? (
                  <span className="chip-combo">优先级：{priorityFilter}
                    <button type="button" onClick={() => { setPriorityFilter('all'); setActiveViewId(null); }} aria-label="移除优先级筛选">×</button>
                  </span>
                ) : null}
                {viewTag ? (
                  <span className="chip-combo">标签：{viewTag}
                    <button type="button" onClick={() => { setViewTag(null); setActiveViewId(null); }} aria-label="移除标签筛选">×</button>
                  </span>
                ) : null}
                {query ? (
                  <span className="chip-combo">搜索：{query}
                    <button type="button" onClick={() => { onQuery(''); setActiveViewId(null); }} aria-label="移除搜索筛选">×</button>
                  </span>
                ) : null}
              </div>
            ) : null}
            <ItemTable
              nodes={filtered}
              editable={editable}
              onOpen={onOpen}
              onCommand={onCommand}
            />
          </section>
        </div>
        {dialogNode}
      </>
    );
  }

  // 总览
  return (
    <>
      <PageHeader
        page="development"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索系统或模块"
        actions={
          <>
            <button type="button" className="ghost" onClick={() => onNavigate('systems')}>
              卡片视图
            </button>
            {editable ? (
              <button type="button" className="primary" onClick={() => openDialog('system', version.id)}>
                新建系统
              </button>
            ) : (
              <Tag tone="neutral">只读</Tag>
            )}
          </>
        }
      />
      <div className="page-body">
        {systems.length === 0 ? (
          <section className="panel">
            <p className="muted small">没有匹配的系统或模块</p>
          </section>
        ) : (
          <section className="panel dev-overview">
            <div className="panel-head">
              <h2>系统进度总览</h2>
              <div className="dev-view-switch">
                <button
                  type="button"
                  className={viewTag === null ? 'dev-view-active' : ''}
                  onClick={() => setViewTag(null)}
                >
                  全部系统
                </button>
                {tagOptions.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={viewTag === tag ? 'dev-view-active' : ''}
                    onClick={() => setViewTag(tag)}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>
            <p className="dev-view-hint muted small">
              {viewTag === null
                ? '点一个系统进入它的独立界面，查看并操作该系统的事项'
                : `视角「${viewTag}」· 按系统归属聚合 ${systems.length} 项`}
            </p>
            <div className="dev-table dev-system-table">
              <div className="dev-table-head">
                <span>系统 / 模块</span>
                <span>优先级</span>
                <span>进度分布</span>
                <span>完成度</span>
              </div>
              {systems.map((system) => {
                const groups = leafGroups(itemsOfSystem(root, system.id));
                const total = groups.leaves.length;
                const pct = total > 0 ? Math.round((groups.done.length / total) * 100) : 0;
                const width = (count: number) => (total > 0 ? `${(count / total) * 100}%` : '0%');
                return (
                  <div
                    className="dev-row"
                    role="button"
                    tabIndex={0}
                    key={system.id}
                    onClick={() => {
                      setSelectedSystemId(system.id);
                      setStatusFilter('all');
                      onQuery('');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedSystemId(system.id);
                        setStatusFilter('all');
                        onQuery('');
                      }
                    }}
                  >
                    <span className="dev-row-main">
                      <span className="dev-row-name">
                        {system.name}
                        {tagsOf(system).length > 0 ? (
                          <span className="dev-row-tags">
                            {tagsOf(system).map((tag) => <Tag key={tag} tone="accent">{tag}</Tag>)}
                          </span>
                        ) : null}
                      </span>
                      <span className="dev-row-goal muted small">
                        {system.description || '（未填写描述）'}
                      </span>
                    </span>
                    <span className="dev-row-priority" onClick={(event) => event.stopPropagation()}>
                      {editable ? (
                        <select
                          className={`dev-priority dev-priority-${systemPriority(system) || 'none'}`}
                          value={systemPriority(system)}
                          onChange={(event) => {
                            const value = event.target.value;
                            const metadata = { ...system.metadata };
                            if (value) metadata['priority'] = value;
                            else delete metadata['priority'];
                            onCommand({
                              type: 'update_node',
                              nodeId: system.id,
                              patch: { metadata },
                            });
                          }}
                        >
                          <option value="">—</option>
                          {PRIORITIES.map((item) => <option key={item} value={item}>{item}</option>)}
                        </select>
                      ) : systemPriority(system) ? (
                        <span className={`priority-badge priority-badge-${systemPriority(system)}`}>
                          {systemPriority(system)}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </span>
                    <span className="dev-row-bar">
                      <span
                        className="dev-bar"
                        title={`已实现 ${groups.done.length} · 进行中 ${groups.doing.length} · 未开始 ${groups.todo.length}`}
                      >
                        <span className="dev-seg dev-seg-done" style={{ width: width(groups.done.length) }} />
                        <span className="dev-seg dev-seg-doing" style={{ width: width(groups.doing.length) }} />
                        <span className="dev-seg dev-seg-todo" style={{ width: width(groups.todo.length) }} />
                      </span>
                      <span className="dev-bar-legend">
                        <span className="dev-legend dev-legend-done">{groups.done.length}</span>
                        <span className="dev-legend dev-legend-doing">{groups.doing.length}</span>
                        <span className="dev-legend dev-legend-todo">{groups.todo.length}</span>
                      </span>
                    </span>
                    <span className="dev-row-pct">
                      <strong>{pct}%</strong>
                      <span className="muted small">{groups.done.length}/{total}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {dialogNode}
    </>
  );
}
