import { useEffect, useState } from 'react';
import type { ItemReadModel } from '@project-engine/core';
import { openEntity } from '../components/EntityLink';
import { FilterDialog } from '../components/FilterDialog';
import {
  FilterSelect,
  FilterSummary,
  FilterSummaryChip,
  FilterToolbar,
} from '../components/FilterControls';
import { Icon } from '../components/Icon';
import { ItemTable } from '../components/ItemTable';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { usePageFilters } from '../hooks/usePageFilters';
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
import { addView, listViews, removeView, type SavedView } from '../lib/views';

function flatten(node: ItemReadModel): ItemReadModel[] {
  return [node, ...node.children.flatMap(flatten)];
}

function isConditionShape(value: unknown): value is FilterCondition {
  return typeof value === 'object' && value !== null && 'field' in value && 'op' in value;
}

/** 开发事项：跨系统看全部事项，系统只是事项的归属维度，不再是父节点。 */
export function ItemsPage({
  workspace,
  me,
  members,
  onNavigate,
  onOpenSystem,
  onCommand,
}: PageProps) {
  const state = workspace.service.state;
  const projectId = state.project.id;
  const filters = usePageFilters({
    scope: 'items',
    projectId,
    userId: me.id,
    defaults: {
      conditions: [] as FilterCondition[],
      logic: 'and' as FilterLogic,
      query: '',
      activeViewId: null as string | null,
    },
    options: { logic: ['and', 'or'] },
    normalize: (state) => ({
      ...state,
      conditions: normalizeConditions(
        (Array.isArray(state.conditions) ? state.conditions : []).filter(isConditionShape),
      ),
      logic: state.logic === 'or' ? ('or' as FilterLogic) : ('and' as FilterLogic),
      query: typeof state.query === 'string' ? state.query : '',
      activeViewId: typeof state.activeViewId === 'string' && state.activeViewId ? state.activeViewId : null,
    }),
  });
  const { conditions, logic, query, activeViewId } = filters.filters;
  const setQuery = (value: string) => filters.setFilter('query', value);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [views, setViews] = useState<SavedView[]>([]);
  const root = workspace.service.itemTree();
  const all = flatten(root);
  const systems = Object.values(workspace.service.state.systems).filter((node) => node.deletedAt === null && node.status !== 'cancelled');
  const systemNames = new Map(systems.map((node) => [node.id, node.name]));
  const editable = canWrite(me.role);
  const activeConditions = conditions.filter(isUsable);

  useEffect(() => {
    const list = listViews(projectId);
    setViews(list);
    if (activeViewId && !list.some((view) => view.id === activeViewId)) {
      filters.setFilter('activeViewId', null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const applyView = (view: SavedView) => {
    filters.setFilters({
      activeViewId: view.id,
      conditions: view.conditions ? normalizeConditions(view.conditions) : conditionsFromLegacy(view),
      logic: view.logic ?? 'and',
      query: view.query,
    });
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
    filters.setFilter('activeViewId', view.id);
  };

  const clearFilters = () => {
    filters.resetFilters();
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
        onQuery={setQuery}
        searchPlaceholder="搜索事项或所属系统"
        actions={
          <span className="muted small">
            共 {rows.length} / {items.length} 项
          </span>
        }
      />
      <FilterToolbar
        variant="flush"
        active={activeConditions.length > 0 || query.trim().length > 0}
        onReset={clearFilters}
        leading={
          <>
            <FilterSelect
              label="视图"
              value={activeViewId ?? ''}
              onChange={(value) => {
                if (!value) {
                  filters.resetFilters();
                  return;
                }
                const view = views.find((item) => item.id === value);
                if (view) applyView(view);
              }}
              options={[
                { value: '', label: '默认视图' },
                ...views.map((view) => ({ value: view.id, label: view.name })),
              ]}
            />
            <button type="button" className="link-button" onClick={saveCurrentView}>保存为视图</button>
            {activeViewId ? (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setViews(removeView(projectId, activeViewId));
                  filters.setFilter('activeViewId', null);
                }}
              >
                删除视图
              </button>
            ) : null}
          </>
        }
        summary={
          activeConditions.length > 0 || query.trim() ? (
            <FilterSummary label={`当前筛选${logic === 'or' ? '（任一）' : ''}`}>
              {activeConditions.map((condition) => (
                <FilterSummaryChip
                  key={condition.id}
                  removeLabel="移除筛选条件"
                  onRemove={() =>
                    filters.setFilters({
                      conditions: conditions.filter((item) => item.id !== condition.id),
                      activeViewId: null,
                    })
                  }
                >
                  {conditionLabel(condition, filterOptions)}
                </FilterSummaryChip>
              ))}
              {query.trim() ? (
                <FilterSummaryChip
                  removeLabel="移除搜索筛选"
                  onRemove={() => filters.setFilters({ query: '', activeViewId: null })}
                >
                  搜索：{query}
                </FilterSummaryChip>
              ) : null}
            </FilterSummary>
          ) : null
        }
      >
        <button type="button" className="filter-trigger-button" onClick={() => setDialogOpen(true)}>
          <Icon name="filter" size={13} />
          高级筛选
          {activeConditions.length > 0 ? <span className="filter-count">{activeConditions.length}</span> : null}
        </button>
        <span className="filter-hint-text">
          支持系统、状态、优先级、标签、负责人、数值区间、日期与派生状态组合
        </span>
      </FilterToolbar>
      <div className="page-body">
        <section className="panel">
          <div className="panel-head">
            <h2>全部事项</h2>
          </div>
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
            filters.setFilters({ conditions: next, logic: nextLogic, activeViewId: null });
            setDialogOpen(false);
          }}
          onClose={() => setDialogOpen(false)}
        />
      ) : null}
    </>
  );
}
