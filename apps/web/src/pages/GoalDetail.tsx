import { useEffect, useMemo, useState } from 'react';
import { listGoals, type LifecycleStatus } from '@project-engine/core';
import { EntityLink, openEntity } from '../components/EntityLink';
import { DetailBar } from '../components/DetailBar';
import { FilterChips, FilterToolbar } from '../components/FilterControls';
import { Icon } from '../components/Icon';
import { NodeDialog, type DialogField } from '../components/NodeDialog';
import { StatusPill, Tag } from '../components/Pills';
import { usePageFilters } from '../hooks/usePageFilters';
import { STATUS_LABEL, formatDate, formatDateTime, typeLabel } from '../lib/format';
import { createGoalProgressResolver } from '../lib/goal-progress';
import { canWrite, entityName, isDefectEntity, type PageProps } from './shared';

/** 事项表按「正在推进的优先」排序，完成和取消沉到最后，便于持续跟进。 */
const STATUS_ORDER: LifecycleStatus[] = [
  'review',
  'in_progress',
  'paused',
  'not_started',
  'draft',
  'completed',
  'cancelled',
];

const PRIORITY_TONE = (priority: string): 'danger' | 'warn' | 'muted' => {
  if (priority === 'P0') return 'danger';
  if (priority === 'P1') return 'warn';
  return 'muted';
};

/** 目标详情：目标内容、进度、状态统计与挂载事项，可直接编辑和调整跟进。 */
export function GoalDetailPage({
  workspace,
  me,
  onCommand,
  onNavigate,
  onBack,
  onOpenSystem,
  selectedNodeId,
  followedGoalIds,
  onToggleGoalFollow,
}: PageProps) {
  const state = workspace.service.state;
  const goals = useMemo(() => listGoals(state), [state]);
  const resolveGoalProgress = useMemo(() => createGoalProgressResolver(state), [state]);
  const goal = goals.find((item) => item.id === selectedNodeId);
  const writable = canWrite(me.role);
  const [editing, setEditing] = useState(false);
  const [detailTab, setDetailTab] = useState<'items' | 'defects'>('items');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const followed = goal ? followedGoalIds.includes(goal.id) : false;
  const goalFilters = usePageFilters({
    scope: `goal:${selectedNodeId ?? 'none'}`,
    projectId: state.project.id,
    userId: me.id,
    defaults: { status: 'all' as 'all' | LifecycleStatus },
    options: { status: ['all', ...STATUS_ORDER] },
  });
  const statusFilter = goalFilters.filters.status;
  const setStatusFilter = (value: 'all' | LifecycleStatus) => goalFilters.setFilter('status', value);

  useEffect(() => {
    setDetailTab('items');
  }, [selectedNodeId]);

  const children = goal
    ? goals.filter((item) => item.parentGoalId === goal.id && item.status !== 'cancelled')
    : [];
  const linkedNodes = (goal?.itemIds ?? [])
    .map((id) => state.items[id])
    .filter((item): item is NonNullable<typeof item> => !!item && item.deletedAt === null);
  // 缺陷不进入「挂载事项」，单独列在「相关缺陷」，也不参与进度与统计。
  const items = linkedNodes.filter((item) => !isDefectEntity(item));
  const linkedDefects = linkedNodes.filter((item) => item.type === 'defect');

  const nameOf = (id: string | null) => (id ? entityName(state, id) : '—');

  const editFields: DialogField[] = goal
    ? [
        { key: 'name', label: '目标名称', required: true, initial: goal.name },
        { key: 'content', label: '目标内容', type: 'textarea', initial: goal.content },
      ]
    : [];

  const submitEdit = (values: Record<string, string>) => {
    if (!goal) return;
    setBusy(true);
    setError(null);
    try {
      onCommand({
        type: 'update_goal',
        goalId: goal.id,
        patch: {
          name: values['name']?.trim() || goal.name,
          content: values['content']?.trim() || goal.content,
        },
      });
      setEditing(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  if (!goal) {
    return (
      <div className="page-body goal-detail-page">
        <DetailBar onBack={onBack} kind="目标" />
        <div className="panel">目标不存在或已被移除。</div>
      </div>
    );
  }

  const toggleFollow = () => {
    if (followBusy) return;
    setFollowBusy(true);
    setError(null);
    void onToggleGoalFollow(goal.id, !followed)
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => setFollowBusy(false));
  };

  const countOf = (status: LifecycleStatus) => items.filter((item) => item.status === status).length;
  const unfinishedCount = items.filter((item) => item.status !== 'completed' && item.status !== 'cancelled').length;
  const goalProgress = resolveGoalProgress(goal.id);
  const progress = Math.round(goalProgress.progress * 100);

  const orderedItems = [...items].sort((a, b) => {
    const byStatus = STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
    return byStatus || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh-CN');
  });
  const visibleItems = statusFilter === 'all'
    ? orderedItems
    : orderedItems.filter((item) => item.status === statusFilter);
  const filterOptions: Array<{ key: 'all' | LifecycleStatus; label: string; count: number }> = [
    { key: 'all', label: '全部', count: items.length },
    ...STATUS_ORDER.map((status) => ({
      key: status,
      label: STATUS_LABEL[status],
      count: countOf(status),
    })).filter((option) => option.count > 0),
  ];

  const itemSystems = new Map<string, string[]>();
  for (const link of state.systemLinks) {
    const names = itemSystems.get(link.itemId) ?? [];
    const systemName = nameOf(link.systemId);
    if (!names.includes(systemName)) names.push(systemName);
    itemSystems.set(link.itemId, names);
  }

  const linkProps = { state, onNavigate, onOpenSystem };
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="page-body goal-detail-page">
      <DetailBar
        onBack={onBack}
        kind="目标"
        context={goal.scope === 'version' && goal.versionId ? nameOf(goal.versionId) : '长线目标'}
        actions={
          <>
            <button
              type="button"
              className={`goal-follow ${followed ? 'goal-follow-on' : ''}`}
              onClick={toggleFollow}
              disabled={followBusy}
              aria-pressed={followed}
              title={followed ? '取消跟进，移出左侧列表' : '加入左侧「跟进目标」'}
            >
              <Icon name="star" size={14} />
              {followed ? '已跟进' : '跟进'}
            </button>
            {writable && goal.status !== 'completed' ? (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  if (
                    unfinishedCount > 0
                    && !window.confirm(`还有 ${unfinishedCount} 个挂载事项未完成，仍要标记目标完成？`)
                  ) return;
                  onCommand({
                    type: 'update_goal',
                    goalId: goal.id,
                    patch: { status: 'completed' },
                    reason: '标记目标完成',
                  });
                }}
              >
                完成目标
              </button>
            ) : null}
            {writable && goal.status === 'completed' ? (
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  onCommand({
                    type: 'update_goal',
                    goalId: goal.id,
                    patch: { status: 'in_progress' },
                    reason: '重新打开目标',
                  });
                }}
              >
                重新打开
              </button>
            ) : null}
            {writable ? (
              <button
                type="button"
                className={goal.status === 'completed' ? 'primary' : 'ghost'}
                onClick={() => { setError(null); setEditing(true); }}
              >
                编辑目标
              </button>
            ) : null}
          </>
        }
      />

      {error ? <p className="goal-page-error">{error}</p> : null}

      <section className="goal-detail-hero">
        <div className="goal-hero-main">
          <div className="goal-kicker">GOAL · {goal.scope === 'version' ? '版本目标' : '长线目标'}</div>
          <h1>{goal.name}</h1>
          <p className="goal-hero-description">{goal.content || '（未填写目标内容）'}</p>
          <div className="goal-hero-tags">
            <StatusPill status={goal.status} />
            <Tag tone={goal.kind === 'exploration' ? 'warn' : 'neutral'}>
              {goal.kind === 'exploration' ? '探索性' : '实现性'}
            </Tag>
            {followed ? <Tag tone="accent">已加入跟进</Tag> : null}
          </div>
        </div>

        <aside className="goal-hero-side">
          <div className="goal-progress-card">
            <div className="goal-progress-head">
              <span className="goal-progress-label">目标进度</span>
              <strong className="goal-progress-value">
                {progress}%
              </strong>
            </div>
            <div className="bar bar-lg">
              <div className="bar-fill" style={{ width: `${progress}%` }} />
            </div>
            <p className="goal-progress-hint">
              按挂载事项完成度自动计算
            </p>
          </div>

          <dl className="goal-facts">
            <div>
              <dt>所属版本</dt>
              <dd>
                {goal.versionId
                  ? <EntityLink {...linkProps} id={goal.versionId} />
                  : <span className="muted">未绑定版本</span>}
              </dd>
            </div>
            <div>
              <dt>服务系统</dt>
              <dd>
                {goal.systemId
                  ? <EntityLink {...linkProps} id={goal.systemId} />
                  : <span className="muted">未绑定系统</span>}
              </dd>
            </div>
            <div>
              <dt>挂载事项</dt>
              <dd>{items.length} 个{unfinishedCount > 0 ? ` · 未完成 ${unfinishedCount}` : ''}</dd>
            </div>
            <div>
              <dt>最近更新</dt>
              <dd>{formatDateTime(goal.updatedAt)}</dd>
            </div>
          </dl>
        </aside>
      </section>

      <div className="tab-strip goal-detail-tabs" role="tablist">
        <button type="button" className={detailTab === 'items' ? 'tab active' : 'tab'} onClick={() => setDetailTab('items')}>
          挂载事项 <span className="tab-count">{items.length}</span>
        </button>
        <button type="button" className={detailTab === 'defects' ? 'tab active' : 'tab'} onClick={() => setDetailTab('defects')}>
          相关缺陷 <span className="tab-count">{linkedDefects.length}</span>
        </button>
      </div>

      {detailTab === 'items' ? (
      <section className="panel goal-items-panel">
        <div className="goal-section-head">
          <div>
            <h2>挂载事项</h2>
            <p className="muted small">按推进状态优先展示，点击行进入事项详情</p>
          </div>
          {items.length > 0 ? (
            <FilterToolbar
              variant="embedded"
              active={statusFilter !== 'all'}
              onReset={() => setStatusFilter('all')}
              className="goal-items-filter"
            >
              <FilterChips
                options={filterOptions.map((option) => ({
                  value: option.key,
                  label: option.label,
                  count: option.count,
                }))}
                value={statusFilter}
                onChange={(value) => setStatusFilter(value as 'all' | LifecycleStatus)}
                ariaLabel="按状态筛选挂载事项"
              />
            </FilterToolbar>
          ) : null}
        </div>

        {items.length === 0 ? (
          <div className="goal-empty">
            <Icon name="requirement" size={20} />
            <b>还没有挂载事项</b>
            <span className="muted small">这个目标暂时没有关联的执行事项。</span>
          </div>
        ) : (
          <div className="goal-table-wrap">
            <table className="data-table goal-items-table">
              <thead>
                <tr><th>事项</th><th>状态</th><th>优先级</th><th>计划完成</th><th>系统</th></tr>
              </thead>
              <tbody>
                {visibleItems.length === 0 ? (
                  <tr><td colSpan={5} className="table-empty">当前状态下没有事项。</td></tr>
                ) : visibleItems.map((item) => {
                  const priority = typeof item.metadata['priority'] === 'string' ? item.metadata['priority'] : null;
                  const systemNames = itemSystems.get(item.id) ?? [];
                  const overdue = item.plannedEnd !== null
                    && item.plannedEnd < today
                    && item.status !== 'completed'
                    && item.status !== 'cancelled';
                  return (
                    <tr
                      key={item.id}
                      className="row-clickable"
                      onClick={() => openEntity(state, item.id, { onNavigate, onOpenSystem })}
                    >
                      <td>
                        <div className="title-cell">
                          <span className="title-text">{item.name}</span>
                          <span className="title-sub">{typeLabel(item.type)}</span>
                        </div>
                      </td>
                      <td><StatusPill status={item.status} /></td>
                      <td>
                        {priority
                          ? <Tag tone={PRIORITY_TONE(priority)}>{priority}</Tag>
                          : <span className="muted">—</span>}
                      </td>
                      <td>
                        {item.plannedEnd
                          ? (
                            <span className={overdue ? 'goal-plan-overdue' : undefined}>
                              {overdue ? '逾期 · ' : ''}{formatDate(item.plannedEnd)}
                            </span>
                          )
                          : <span className="muted">—</span>}
                      </td>
                      <td>
                        <div className="goal-system-chips">
                          {systemNames.length > 0
                            ? systemNames.map((systemName) => <Tag key={systemName} tone="muted">{systemName}</Tag>)
                            : <span className="muted">—</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      ) : null}

      {detailTab === 'defects' ? (
        <section className="panel goal-defect-panel">
          <div className="goal-section-head">
            <div>
              <h2>相关缺陷</h2>
              <p className="muted small">缺陷在「缺陷管理」中单独跟踪，不计入挂载事项与目标进度。</p>
            </div>
            <Tag tone="neutral">{linkedDefects.length} 个</Tag>
          </div>
          {linkedDefects.length === 0 ? (
            <div className="goal-empty">
              <Icon name="defect" size={20} />
              <b>没有相关缺陷</b>
              <span className="muted small">这个目标暂时没有关联缺陷。</span>
            </div>
          ) : (
          <div className="goal-table-wrap">
            <table className="data-table goal-items-table">
              <thead>
                <tr><th>缺陷</th><th>状态</th><th>优先级</th><th>计划修复</th></tr>
              </thead>
              <tbody>
                {linkedDefects.map((item) => {
                  const priority = typeof item.metadata['priority'] === 'string' ? item.metadata['priority'] : null;
                  const bugId = typeof item.metadata['bugId'] === 'string' ? item.metadata['bugId'] : null;
                  const overdue = item.plannedEnd !== null
                    && item.plannedEnd < today
                    && item.status !== 'completed'
                    && item.status !== 'cancelled';
                  return (
                    <tr
                      key={item.id}
                      className="row-clickable"
                      onClick={() => openEntity(state, item.id, { onNavigate, onOpenSystem })}
                    >
                      <td>
                        <div className="title-cell">
                          <span className="title-text">{item.name}</span>
                          <span className="title-sub">{bugId ?? '缺陷'}</span>
                        </div>
                      </td>
                      <td><StatusPill status={item.status} defect /></td>
                      <td>
                        {priority
                          ? <Tag tone={PRIORITY_TONE(priority)}>{priority}</Tag>
                          : <span className="muted">—</span>}
                      </td>
                      <td>
                        {item.plannedEnd
                          ? (
                            <span className={overdue ? 'goal-plan-overdue' : undefined}>
                              {overdue ? '逾期 · ' : ''}{formatDate(item.plannedEnd)}
                            </span>
                          )
                          : <span className="muted">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          )}
        </section>
      ) : null}

      {children.length > 0 ? (
        <section className="panel goal-subgoals-panel">
          <div className="goal-section-head">
            <div>
              <h2>子目标</h2>
              <p className="muted small">{children.length} 个直接子目标</p>
            </div>
          </div>
          <div className="goal-table-wrap">
            <table className="data-table goal-subgoals-table">
              <thead>
                <tr><th>目标</th><th>状态</th><th>进度</th><th>挂载事项</th></tr>
              </thead>
              <tbody>
                {children.map((child) => {
                  const childInfo = resolveGoalProgress(child.id);
                  const childProgress = Math.round(childInfo.progress * 100);
                  return (
                    <tr
                      key={child.id}
                      className="row-clickable"
                      onClick={() => openEntity(state, child.id, { onNavigate, onOpenSystem })}
                    >
                      <td>
                        <div className="title-cell">
                          <span className="title-text">{child.name}</span>
                          <span className="title-sub">{child.kind === 'exploration' ? '探索性' : '实现性'}</span>
                        </div>
                      </td>
                      <td><StatusPill status={child.status} /></td>
                      <td>
                        <span className="progress-cell">
                          <span className="mini-bar">
                            <span className="mini-bar-fill" style={{ width: `${childProgress}%` }} />
                          </span>
                          <span className="progress-text muted" title="按挂载事项完成度自动计算">
                            {childProgress}%
                          </span>
                        </span>
                      </td>
                      <td>{child.itemIds.length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {editing ? (
        <NodeDialog
          title="编辑目标"
          description="修改目标名称、内容与进度。"
          fields={editFields}
          submitLabel="保存"
          busy={busy}
          error={error}
          onSubmit={submitEdit}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </div>
  );
}
