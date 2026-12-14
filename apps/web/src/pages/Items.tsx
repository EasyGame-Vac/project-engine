import { useEffect, useMemo, useState } from 'react';
import type { ItemReadModel } from '@project-engine/core';
import { openEntity } from '../components/EntityLink';
import { FilterDialog } from '../components/FilterDialog';
import { Icon } from '../components/Icon';
import { ItemTable } from '../components/ItemTable';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { canWrite, matches, type PageProps } from './shared';
import {
  conditionLabel,
  conditionsFromLegacy,
  filterOptionLists,
  isUsable,
  legacyFromConditions,
  matchesConditions,
  normalizeConditions,
  type FilterCondition,
  type FilterLogic,
} from '../lib/filters';
import { addView, listViews, loadLastFilters, removeView, saveLastFilters, type SavedView } from '../lib/views';

function flatten(node: ItemReadModel): ItemReadModel[] {
  return [node, ...node.children.flatMap(flatten)];
}

/** 开发事项：跨系统看全部事项，系统只是事项的归属维度，不再是父节点。 */
export function ItemsPage({
  workspace,
  me,
  members,
  query,
  onQuery,
  onNavigate,
  onOpenSystem,
  onCommand,
}: PageProps) {
  const state = workspace.service.state;
  const projectId = state.project.id;
  const saved = useMemo(() => loadLastFilters(projectId), [projectId]);
  const [conditions, setConditions] = useState<FilterCondition[]>(() =>
    saved?.conditions ? normalizeConditions(saved.conditions) : conditionsFromLegacy(saved ?? {}),
  );
  const [logic, setLogic] = useState<FilterLogic>(saved?.logic ?? 'and');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [views, setViews] = useState<SavedView[]>([]);
  const [activeViewId, setActiveViewId] = useState<string | null>(saved?.activeViewId ?? null);
  const root = workspace.service.itemTree();
  const all = flatten(root);
  const systems = Object.values(workspace.service.state.systems).filter((node) => node.deletedAt === null && node.status !== 'cancelled');
  const systemNames = new Map(systems.map((node) => [node.id, node.name]));
  const editable = canWrite(me.role);
  const activeConditions = conditions.filter(isUsable);

  useEffect(() => {
    setViews(listViews(projectId));
  }, [projectId]);

  useEffect(() => {
    if (saved?.query) onQuery(saved.query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    const legacy = legacyFromConditions(conditions);
    saveLastFilters(projectId, {
      status: 'all',
      systemId: legacy.systemId ?? '',
      priority: legacy.priority,
      query,
      activeViewId,
      conditions,
      logic,
    });
  }, [projectId, conditions, logic, query, activeViewId]);

  const applyView = (view: SavedView) => {
    setActiveViewId(view.id);
    setConditions(view.conditions ? normalizeConditions(view.conditions) : conditionsFromLegacy(view));
    setLogic(view.logic ?? 'and');
    onQuery(view.query);
  };

  const saveCurrentView = () => {
    const name = window.prompt('视图名称');
    if (!name?.trim()) return;
    const legacy = legacyFromConditions(conditions);
    const view: SavedView = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: name.trim(),
      projectId,
      systemId: legacy.systemId,
      status: 'all',
      priority: legacy.priority,
      tag: legacy.tag,
      query,
      conditions,
      logic,
      savedAt: new Date().toISOString(),
    };
    setViews(addView(view));
    setActiveViewId(view.id);
  };

  const clearFilters = () => {
    setConditions([]);
    setLogic('and');
    onQuery('');
    setActiveViewId(null);
  };

  const excluded = new Set(['version', 'system', 'defect_group', 'defect']);
  const items = all.filter(
    (node) => node.id !== root.id && !excluded.has(node.type) && node.status !== 'cancelled',
  );

  const rows = items.filter((node) => {
    if (!matchesConditions(node, conditions, logic)) return false;
    const systemLabels = node.systemIds.map((id) => systemNames.get(id) ?? '');
    return matches(query, node.name, node.goal, ...systemLabels);
  });

  const filterOptions = filterOptionLists(systems, all, members);

  return (
    <>
      <PageHeader
        page="items"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索事项或所属系统"
        actions={
          <span className="muted small">
            共 {rows.length} / {items.length} 项
          </span>
        }
      />
      <div className="page-body">
        <section className="panel">
          <div className="panel-head">
            <h2>全部事项</h2>
          </div>
          <div className="items-filters">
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
              <button type="button" className="filter-button" onClick={() => setDialogOpen(true)}>
                <Icon name="filter" size={13} />
                筛选
                {activeConditions.length > 0 ? (
                  <span className="filter-count">{activeConditions.length}</span>
                ) : null}
              </button>
              <button type="button" className="link-button" onClick={clearFilters}>清空筛选</button>
            </div>
            <span className="muted small items-filter-hint">
              点击「筛选」组合多个条件；支持系统、状态、优先级、标签、负责人、数值区间、日期与派生状态。
            </span>
          </div>
          {activeConditions.length > 0 || query ? (
            <div className="filter-chips">
              <span className="muted small">当前筛选{logic === 'or' ? '（任一）' : ''}</span>
              {activeConditions.map((condition) => (
                <span className="chip-combo" key={condition.id}>
                  {conditionLabel(condition, filterOptions)}
                  <button
                    type="button"
                    onClick={() => {
                      setConditions((current) => current.filter((item) => item.id !== condition.id));
                      setActiveViewId(null);
                    }}
                    aria-label="移除筛选条件"
                  >
                    ×
                  </button>
                </span>
              ))}
              {query ? (
                <span className="chip-combo">搜索：{query}
                  <button type="button" onClick={() => { onQuery(''); setActiveViewId(null); }} aria-label="移除搜索筛选">×</button>
                </span>
              ) : null}
            </div>
          ) : null}
          <ItemTable
            nodes={rows}
            editable={editable}
            onOpen={(id) => openEntity(state, id, { onNavigate, onOpenSystem })}
            onCommand={onCommand}
            systemNames={systemNames}
          />
          {rows.length > 0 && activeConditions.length === 0 ? null : (
            <p className="muted small items-empty-hint">
              {rows.length === 0 ? (
                <>
                  没有符合条件的事项
                  {systems.length === 0 ? '；当前项目还没有系统节点' : null}
                </>
              ) : (
                <><Tag tone="neutral">筛选中</Tag> 当前只显示符合所选条件的事项</>
              )}
            </p>
          )}
        </section>
      </div>

      {dialogOpen ? (
        <FilterDialog
          conditions={conditions}
          options={filterOptions}
          logic={logic}
          onApply={(next, nextLogic) => {
            setConditions(next);
            setLogic(nextLogic);
            setActiveViewId(null);
            setDialogOpen(false);
          }}
          onClose={() => setDialogOpen(false)}
        />
      ) : null}
    </>
  );
}
