import { useState } from 'react';
import {
  RISK_SEVERITIES,
  buildProjectMemory,
  evaluateVersion,
  findExpectation,
  type ItemReadModel,
  type RiskView,
} from '@project-engine/core';
import { openEntity } from '../components/EntityLink';
import { FilterChips, FilterToolbar } from '../components/FilterControls';
import { NodeDialog } from '../components/NodeDialog';
import { PageHeader } from '../components/PageHeader';
import { Person, StatusPill, Tag } from '../components/Pills';
import { usePageFilters } from '../hooks/usePageFilters';
import { eventLabel, actorName, eventNodeName } from '../lib/events';
import { formatDateTime, percent } from '../lib/format';
import {
  buildRiskCreateSpec,
  canWrite,
  entityName,
  isDefectEntity,
  matches,
  nodeOptions,
  riskCloseCommands,
  riskCloseError,
  riskFormError,
  riskFormFromValues,
  riskGoalLinkCommands,
  type PageProps,
} from './shared';

const RISK_SEVERITY_LABEL: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '严重',
};

function severityTone(severity: RiskView['severity']): 'danger' | 'warn' | 'neutral' | 'muted' {
  if (severity === 'critical' || severity === 'high') return 'danger';
  if (severity === 'medium') return 'warn';
  if (severity === 'low') return 'neutral';
  return 'muted';
}

function flatten(node: ItemReadModel): ItemReadModel[] {
  return [node, ...node.children.flatMap(flatten)];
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

function Bar({ groups }: { groups: ReturnType<typeof leafGroups> }) {
  const total = Math.max(1, groups.leaves.length);
  const width = (count: number) => `${(count / total) * 100}%`;
  return (
    <span className="dev-bar">
      <span className="dev-seg dev-seg-done" style={{ width: width(groups.done.length) }} />
      <span className="dev-seg dev-seg-doing" style={{ width: width(groups.doing.length) }} />
      <span className="dev-seg dev-seg-todo" style={{ width: width(groups.todo.length) }} />
    </span>
  );
}

export function OverviewPage({
  workspace,
  me,
  query,
  onQuery,
  onOpen,
  onNavigate,
  onOpenSystem,
  onCreateNode,
  onRunCommands,
}: PageProps) {
  const [tab, setTab] = useState<'global' | 'time'>('global');
  const [riskDialog, setRiskDialog] = useState<
    { kind: 'create' } | { kind: 'close'; risk: RiskView } | null
  >(null);
  const [riskBusy, setRiskBusy] = useState(false);
  const [riskError, setRiskError] = useState<string | null>(null);
  const { service } = workspace;
  const state = service.state;
  // 新项目或「我的第一个项目」这类还没有版本的工程，不能按当前版本读模型渲染。
  const version = state.versions[workspace.ids.version]
    ? service.versionReadModel(workspace.ids.version)
    : null;
  const versionProgress = version ? evaluateVersion(service.state, version.id).estimatedProgress : null;
  // 项目记忆：只读结论账本；当前版本存在时只看该版本范围，卡片只展示前几条有效结论。
  const memory = buildProjectMemory(state, {
    generatedAt: state.project.updatedAt,
    ...(version && version.deletedAt === null ? { version: version.id } : {}),
    status: 'active',
    limit: 4,
  });
  const root = service.itemTree();
  const all = flatten(root);

  // 项目名片：方向、版本预期和关键计数都从事实里读，不额外存字段。
  const direction = findExpectation(state, 'project', state.project.id)?.current ?? null;
  const allSystems = Object.values(state.systems).filter(
    (system) => system.deletedAt === null && system.status !== 'cancelled',
  );
  const overviewFilters = usePageFilters({
    scope: 'overview',
    projectId: state.project.id,
    userId: me.id,
    defaults: { rangeDays: 7, selectedSystem: 'all' },
    options: {
      rangeDays: [1, 7, 30],
      selectedSystem: ['all', ...allSystems.map((system) => system.id)],
    },
  });
  const rangeDays = overviewFilters.filters.rangeDays;
  const setRangeDays = (value: number) => overviewFilters.setFilter('rangeDays', value);
  const selectedSystem = overviewFilters.filters.selectedSystem;
  const setSelectedSystem = (value: string) => overviewFilters.setFilter('selectedSystem', value);
  const deliverableLeaves = all.filter(
    (node) =>
      node.children.length === 0 &&
      node.type !== 'system' &&
      node.type !== 'defect_group' &&
      node.status !== 'cancelled',
  );
  const deliverableDone = deliverableLeaves.filter((node) => node.status === 'completed').length;
  const versionRows = Object.values(state.versions)
    .filter((entry) => entry.deletedAt === null && entry.status !== 'cancelled' && entry.id !== state.project.rootId)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((entry) => {
      const model = service.versionReadModel(entry.id);
      const estimate = evaluateVersion(state, entry.id).estimatedProgress;
      const items = model.itemIds
        .map((id) => state.items[id])
        .filter((node): node is ItemReadModel => !!node && node.status !== 'cancelled');
      return {
        id: entry.id,
        name: entry.name,
        status: entry.status,
        expectation: model.expectation,
        progress: estimate,
        done: items.filter((node) => node.status === 'completed').length,
        total: items.length,
      };
    });
  const capabilityChips = all
    .filter(
      (node) =>
        node.status === 'completed' &&
        node.type !== 'system' &&
        node.type !== 'defect_group' &&
        node.type !== 'version',
    )
    .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))
    .slice(0, 8)
    .map((node) => node.name);

  // 版本目标没有全部估算时，概览卡片同样按事项完成度兜底，避免只显示「—」。
  const versionGoalItemIds = new Set(
    version
      ? Object.values(state.goals)
          .filter((goal) => goal.versionId === version.id && goal.status !== 'cancelled')
          .flatMap((goal) => goal.itemIds)
          .filter((id) => !isDefectEntity(state.items[id]))
      : [],
  );
  const versionScopedItemIds = new Set([
    ...(version?.itemIds ?? []),
    ...versionGoalItemIds,
  ]);
  const versionItems = all.filter(
    (node) => node.status !== 'cancelled' && versionScopedItemIds.has(node.id),
  );
  const versionItemDone = versionItems.filter((node) => node.status === 'completed').length;
  const versionFallbackPct = versionItems.length > 0
    ? Math.round((versionItemDone / versionItems.length) * 100)
    : null;
  const versionDisplayPct = versionProgress === null
    ? versionFallbackPct
    : Math.round(versionProgress * 100);
  const versionUsesItems = versionProgress === null && versionFallbackPct !== null;

  // 系统是独立实体，通过 SystemLink 与事项多对多关联，不再是版本/事项的子树。
  const systems = Object.values(service.state.systems)
    .filter((system) => system.deletedAt === null && system.status !== 'cancelled')
    .filter((system) => matches(query, system.name, system.description))
    .map((system) => ({ id: system.id, name: system.name, description: system.description }));
  const rows = systems.map((system) => ({
    system,
    ...leafGroups(all.filter((node) => node.systemIds.includes(system.id))),
  }));
  const doneRows = rows
    .filter((row) => row.done.length > 0)
    .sort((a, b) => b.done.length - a.done.length);
  const gapRows = rows
    .filter((row) => row.doing.length + row.todo.length > 0)
    .sort((a, b) => b.doing.length + b.todo.length - (a.doing.length + a.todo.length));
  const activeRows = rows
    .filter((row) => row.doing.length > 0)
    .sort((a, b) => b.doing.length - a.doing.length);

  const open = all.filter(
    (node) =>
      node.children.length === 0 &&
      node.type !== 'system' &&
      !isDefectEntity(node) &&
      node.status !== 'completed' &&
      node.status !== 'cancelled' &&
      node.status !== 'draft',
  );
  const myTodo = open
    .filter((node) => node.owner === me.id && matches(query, node.name, node.goal))
    .sort((a, b) => (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999'));
  // 风险是独立的事项类型（type='risk'），不再把「阻塞」当作风险列表。
  // 阻塞派生仍保留在「阻塞根因」面板，二者口径不同、互不替代。
  const riskViews = service.calculator().risks();
  const openRisks = riskViews.filter((risk) => risk.open);
  const closedRisks = riskViews.filter((risk) => !risk.open);
  const editable = canWrite(me.role);
  const riskItemOptions = nodeOptions(
    root,
    (node) =>
      node.id !== service.rootId &&
      node.type !== 'system' &&
      node.type !== 'risk' &&
      !isDefectEntity(node) &&
      node.status !== 'cancelled',
  ).map((option) => ({ value: option.id, label: option.label }));
  const riskGoalOptions = Object.values(state.goals ?? {})
    .filter((goal) => goal.status !== 'cancelled')
    .map((goal) => ({ value: goal.id, label: goal.name }));
  const recent = [...service.state.events].slice(-7).reverse();

  const rank = (node: ItemReadModel) => {
    const raw = String(node.metadata['priority'] ?? '');
    return /^P[0-3]$/.test(raw) ? Number(raw[1]) : 9;
  };
  const byPriority = (a: ItemReadModel, b: ItemReadModel) =>
    rank(a) - rank(b) ||
    (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999') ||
    a.name.localeCompare(b.name);

  // 全局面板：动作导向的事实
  const readyItems = all
    .filter((node) => node.ready && node.type !== 'system' && node.type !== 'defect_group')
    .sort(byPriority);
  const reviewItems = all
    .filter((node) => node.status === 'review' && node.type !== 'system')
    .sort(byPriority);
  const unknownItems = all.filter(
    (node) => node.progress.value === null && node.type !== 'system' && node.children.length === 0,
  );
  const blockedItems = all
    .filter(
      (node) =>
        node.blockedBy.some((reason) => reason.rootCauseId) &&
        node.status !== 'completed' &&
        node.status !== 'cancelled',
    )
    .slice(0, 8);

  // 时间面板：完成用 completedAt；推进只看事件，updatedAt 会被普通编辑污染
  const fromDate = new Date(Date.now() - (rangeDays - 1) * 86_400_000).toISOString().slice(0, 10);
  const completedItems = all
    .filter(
      (node) =>
        node.status === 'completed' &&
        !!node.completedAt &&
        node.completedAt.slice(0, 10) >= fromDate,
    )
    .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));

  const inSystem = (node: ItemReadModel) =>
    selectedSystem === 'all' || node.systemIds.includes(selectedSystem);
  const scopedCompleted = completedItems.filter(inSystem);
  const allItems = all.filter(
    (node) =>
      node.type !== 'system' &&
      node.type !== 'defect_group' &&
      node.children.length === 0 &&
      node.status !== 'cancelled',
  );
  const scopedAll = allItems.filter(inSystem);
  const scopedDone = scopedAll.filter((node) => node.status === 'completed');
  const selectedSystemName =
    selectedSystem === 'all'
      ? '全部系统'
      : service.state.systems[selectedSystem]?.name ?? selectedSystem;

  const openRiskDialog = (next: { kind: 'create' } | { kind: 'close'; risk: RiskView }) => {
    setRiskError(null);
    setRiskDialog(next);
  };

  const submitRisk = (values: Record<string, string>) => {
    const form = riskFormFromValues(values);
    const invalid = riskFormError(form);
    if (invalid) {
      setRiskError(invalid);
      return;
    }
    setRiskBusy(true);
    setRiskError(null);
    void (async () => {
      try {
        const riskId = await onCreateNode(buildRiskCreateSpec(form, service.rootId));
        if (form.relatedGoalIds.length > 0) {
          await onRunCommands(
            riskGoalLinkCommands(riskId, form.relatedGoalIds, state.goals ?? {}),
          );
        }
        setRiskDialog(null);
      } catch (caught) {
        setRiskError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setRiskBusy(false);
      }
    })();
  };

  const submitRiskClose = (risk: RiskView, values: Record<string, string>) => {
    const conclusion = values['conclusion']?.trim() ?? '';
    const invalid = riskCloseError(risk.evidenceCount, conclusion);
    if (invalid) {
      setRiskError(invalid);
      return;
    }
    const previous = risk.status;
    setRiskBusy(true);
    setRiskError(null);
    void (async () => {
      try {
        await onRunCommands(riskCloseCommands(risk.id, conclusion));
        setRiskDialog(null);
      } catch (caught) {
        let message = caught instanceof Error ? caught.message : String(caught);
        const applied = (caught as { applied?: number }).applied ?? 0;
        // 第一步（review）已写入时，尽量把状态回滚到关闭前，避免风险卡在待验收。
        if (applied > 0 && previous !== 'review') {
          try {
            await onRunCommands([
              {
                type: 'change_status',
                nodeId: risk.id,
                to: previous,
                reason: '风险关闭失败，回滚状态',
              },
            ]);
            message = `关闭失败，已回滚到「${previous}」：${message}`;
          } catch (rollback) {
            message = `关闭失败且回滚失败：${message}；回滚错误：${
              rollback instanceof Error ? rollback.message : String(rollback)
            }`;
          }
        }
        setRiskError(message);
      } finally {
        setRiskBusy(false);
      }
    })();
  };

  const closingRisk = riskDialog?.kind === 'close' ? riskDialog.risk : null;

  return (
    <>
      <PageHeader
        page="overview"
        query={query}
        onQuery={onQuery}
        subtitle={null}
        searchPlaceholder="搜索系统 / 模块 / 待办"
        actions={
          <>
            <button type="button" className="ghost" onClick={() => onNavigate('project')}>
              详细信息 →
            </button>
            <button type="button" className="primary" onClick={() => onNavigate('reports')}>
              生成本期汇报
            </button>
          </>
        }
      />

      <div className="page-body">
        <section className="panel panel-wide project-card">
          <div className="project-card-head">
            <div className="project-card-title">
              <h2>{state.project.name}</h2>
              <p className={direction ? 'project-direction' : 'project-direction muted'}>
                {direction ?? '还没有项目方向：在「演化」里写下一句话定位。'}
              </p>
            </div>
            <span className="muted small">revision {state.project.revision}</span>
          </div>
          <div className="project-stats">
            <div>
              <strong>{versionRows.length}</strong>
              <span>版本</span>
            </div>
            <div>
              <strong>{allSystems.length}</strong>
              <span>系统</span>
            </div>
            <div>
              <strong>
                {deliverableDone}/{deliverableLeaves.length}
              </strong>
              <span>事项完成</span>
            </div>
            <div>
              <strong>{openRisks.length}</strong>
              <span>开放风险</span>
            </div>
            <div>
              <strong>{blockedItems.length}</strong>
              <span>被阻塞</span>
            </div>
          </div>
          {capabilityChips.length > 0 ? (
            <div className="project-capabilities">
              <span className="muted small">已具备能力</span>
              {capabilityChips.map((name) => (
                <Tag key={name} tone="neutral">
                  {name}
                </Tag>
              ))}
            </div>
          ) : null}
        </section>

        <div className="overview-tabs" role="tablist">
          <button
            type="button"
            className={`overview-tab ${tab === 'global' ? 'overview-tab-active' : ''}`}
            onClick={() => setTab('global')}
          >
            全局面板
          </button>
          <button
            type="button"
            className={`overview-tab ${tab === 'time' ? 'overview-tab-active' : ''}`}
            onClick={() => setTab('time')}
          >
            时间面板
          </button>
        </div>
        {tab === 'global' ? (
          <>
        <section className="panel panel-wide">
          <div className="panel-head">
            <h2>交付地图</h2>
            <div className="row-actions">
              <span className="muted small">每个版本交付什么 · 点一行进入版本管理</span>
              <button type="button" className="link-button" onClick={() => onNavigate('versions')}>
                版本管理 →
              </button>
            </div>
          </div>
          {versionRows.length === 0 ? (
            <p className="muted small">还没有版本。先创建一个版本，目标、事项和汇报都会挂到版本上。</p>
          ) : (
            <div className="deliver-map">
              {versionRows.map((row) => {
                const pct = row.progress === null ? null : Math.round(row.progress * 100);
                return (
                  <button
                    type="button"
                    className="deliver-row"
                    key={row.id}
                    onClick={() => onNavigate('versions')}
                  >
                    <span className="deliver-main">
                      <span className="deliver-name">
                        {row.name}
                        <StatusPill status={row.status} />
                      </span>
                      <span className="muted small">
                        {row.expectation ?? '未定义版本预期'}
                      </span>
                    </span>
                    <span className="deliver-progress">
                      <div className="bar">
                        <div className="bar-fill" style={{ width: `${pct ?? 0}%` }} />
                      </div>
                      <span className="muted small">{pct === null ? '—' : `${pct}%`}</span>
                    </span>
                    <span className="muted small deliver-count">
                      {row.done}/{row.total}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="panel panel-wide">
          <div className="panel-head">
            <h2>现在该做什么</h2>
            <div className="row-actions">
              <span className="muted small">与 rdhub next 同源 · 按优先级 / 截止日排序</span>
              <button type="button" className="link-button" onClick={() => onNavigate('evolution')}>
                推进建议 →
              </button>
            </div>
          </div>
          <div className={`action-grid ${reviewItems.length === 0 ? 'action-grid-single' : ''}`}>
            <div className="action-col">
              <h3>可开工（{readyItems.length}）</h3>
              {readyItems.length === 0 ? (
                <p className="muted small">没有可执行事项</p>
              ) : (
                <ul className="action-list">
                  {readyItems.slice(0, 8).map((node) => (
                    <li key={node.id}>
                      <button type="button" className="action-row" onClick={() => onOpen(node.id)}>
                        <span className="action-priority">
                          {node.metadata['priority'] ? String(node.metadata['priority']) : '—'}
                        </span>
                        <span className="action-main">
                          <span>{node.name}</span>
                          <span className="muted small">
                            {node.plannedEnd ? `截止 ${node.plannedEnd}` : '未排期'}
                            {node.systemIds.length > 0
                              ? ` · ${node.systemIds.map((id) => service.state.systems[id]?.name ?? id).join('、')}`
                              : ''}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {reviewItems.length > 0 ? (
              <div className="action-col">
                <h3>待验收（{reviewItems.length}）</h3>
                <ul className="action-list">
                  {reviewItems.slice(0, 8).map((node) => (
                    <li key={node.id}>
                      <button type="button" className="action-row" onClick={() => onOpen(node.id)}>
                        <StatusPill status={node.status} defect={node.type === 'defect'} />
                        <span className="action-main">
                          <span>{node.name}</span>
                          <span className="muted small">
                            {node.acceptance.unmetRequiredCriteria.length > 0
                              ? `未满足 ${node.acceptance.unmetRequiredCriteria.length} 项验收条件`
                              : '验收条件已满足'}
                            {' · '}
                            {node.criteria.reduce((sum, c) => sum + c.evidenceIds.length, 0)} 份证据
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>

        {(unknownItems.length > 0 || blockedItems.length > 0) ? (
          <div className="action-grid">
            <section className="panel">
              <div className="panel-head"><h2>未知范围（{unknownItems.length}）</h2></div>
              {unknownItems.length === 0 ? (
                <p className="muted small">没有未知进度</p>
              ) : (
                <ul className="action-list">
                  {unknownItems.slice(0, 6).map((node) => (
                    <li key={node.id}>
                      <button type="button" className="action-row" onClick={() => onOpen(node.id)}>
                        <Tag tone="warn">?</Tag>
                        <span className="action-main"><span>{node.name}</span></span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="panel">
              <div className="panel-head"><h2>阻塞根因（{blockedItems.length}）</h2></div>
              {blockedItems.length === 0 ? (
                <p className="muted small">没有阻塞</p>
              ) : (
                <ul className="action-list">
                  {blockedItems.map((node) => {
                    const root = node.blockedBy.find((reason) => reason.rootCauseId);
                    const rootName = root?.rootCauseId
                      ? service.state.items[root.rootCauseId]?.name ?? root.rootCauseId
                      : node.blockedBy.map((r) => service.state.items[r.prerequisiteId]?.name ?? '未知').join('、');
                    return (
                      <li key={node.id}>
                        <button type="button" className="action-row" onClick={() => onOpen(node.id)}>
                          <Tag tone="danger">阻塞</Tag>
                          <span className="action-main">
                            <span>{node.name}</span>
                            <span className="muted small">根因：{rootName}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        ) : null}

        <section className="panel panel-wide">
          <div className="panel-head">
            <h2>当前正在推进的系统</h2>
            <button type="button" className="link-button" onClick={() => onNavigate('systems')}>
              开发系统 →
            </button>
          </div>
          {activeRows.length === 0 ? (
            <p className="muted small">当前版本没有正在推进的系统。</p>
          ) : (
            <div className="dev-table">
              <div className="dev-table-head">
                <span>系统 / 模块</span>
                <span>正在推进的事项</span>
                <span>进行中</span>
              </div>
              {activeRows.map((row) => (
                <button
                  type="button"
                  className="dev-row"
                  key={row.system.id}
                  onClick={() => openEntity(state, row.system.id, { onNavigate, onOpenSystem })}
                >
                  <span className="dev-row-main">
                    <span className="dev-row-name">{row.system.name}</span>
                    <span className="dev-row-goal muted small">
                      {row.system.description || '（未填写描述）'}
                    </span>
                  </span>
                  <span className="active-system-items">
                    {row.doing.slice(0, 4).map((node) => (
                      <Tag key={node.id} tone="neutral">{node.name}</Tag>
                    ))}
                    {row.doing.length > 4 ? (
                      <span className="muted small">+{row.doing.length - 4}</span>
                    ) : null}
                  </span>
                  <span className="dev-row-pct">
                    <strong>{row.doing.length}</strong>
                    <span className="muted small">进行中</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        <div className="overview-grid">
          <section className={`panel ${myTodo.length === 0 ? 'panel-wide' : ''}`}>
            <div className="panel-head">
              <h2>版本推进</h2>
              <button type="button" className="link-button" onClick={() => onNavigate('versions')}>
                版本管理 →
              </button>
            </div>
            {version ? (
              <button type="button" className="version-card" onClick={() => onNavigate('versions')}>
                <div className="version-card-top">
                  <div>
                    <div className="version-name">{version.name}</div>
                  </div>
                  <StatusPill status={version.status} />
                </div>
                <div className="version-progress">
                  <span className="big-percent">
                    {versionDisplayPct === null ? '—' : `${versionDisplayPct}%`}
                  </span>
                  <span className="muted small">
                    {versionUsesItems
                      ? `事项完成度 ${versionItemDone}/${versionItems.length}`
                      : '按版本目标估算'}
                  </span>
                </div>
                <div className="bar bar-lg">
                  <div className="bar-fill" style={{ width: `${versionDisplayPct ?? 0}%` }} />
                </div>
                {versionUsesItems ? (
                  <p className="muted small">目标未全部估算，暂按事项完成度显示</p>
                ) : null}
                <div className="version-gates">
                  <Tag tone="neutral">功能冻结 {String(version.metadata['freeze'] ?? '—')}</Tag>
                  <Tag tone="neutral">提测 {String(version.metadata['qa'] ?? '—')}</Tag>
                  <Tag tone="neutral">分支 {String(version.metadata['branch'] ?? '—')}</Tag>
                </div>
              </button>
            ) : (
              <div className="version-empty">
                <h2>还没有版本</h2>
                <p className="muted">先创建一个版本，目标、事项和汇报都会挂到版本上。</p>
                <button type="button" className="ghost" onClick={() => onNavigate('versions')}>
                  去创建版本
                </button>
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>项目记忆</h2>
              <div className="row-actions">
                <span className="muted small">只读结论账本 · 带来源与状态</span>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => onNavigate('memory')}
                >
                  全部记忆 →
                </button>
              </div>
            </div>
            {memory.entries.length === 0 ? (
              <p className="muted small">
                还没有可整理的结论：写下项目方向、版本预期、推进记录或提案后会自动出现。
              </p>
            ) : (
              <>
                <ul className="action-list">
                  {memory.entries.map((entry) => (
                    <li key={entry.id}>
                      <div className="action-row">
                        <Tag tone={entry.status === 'active' ? 'ok' : 'muted'}>
                          {entry.status === 'active' ? '有效' : '已被取代'}
                        </Tag>
                        <span className="action-main">
                          <span title={entry.text}>{entry.text}</span>
                          <span className="muted small">
                            来源 {entry.source.type} {entry.source.id}
                            {entry.source.time
                              ? ` · ${formatDateTime(entry.source.time)}`
                              : ''}
                          </span>
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
                {memory.truncated ? (
                  <p className="muted small">只显示前 {memory.entries.length} 条结论。</p>
                ) : null}
              </>
            )}
          </section>

          {myTodo.length > 0 ? (
            <section className="panel">
              <div className="panel-head">
                <h2>我的待办（{myTodo.length}）</h2>
                <Person id={me.id} />
              </div>
              <ul className="todo-list">
                {myTodo.map((node) => (
                  <li key={node.id}>
                    <button type="button" className="todo-row" onClick={() => onOpen(node.id)}>
                      <span className={`todo-dot ${node.blockedBy.length > 0 ? 'todo-dot-blocked' : ''}`} />
                      <span className="todo-main">
                        <span className="todo-name">{node.name}</span>
                        <span className="muted small">
                          {node.plannedEnd ? `截止 ${node.plannedEnd}` : '未排期'} · 权重 {node.weight}
                        </span>
                      </span>
                      <span className="todo-side">
                        <StatusPill status={node.status} defect={node.type === 'defect'} />
                        <span className="muted small">{percent(node.progress)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="panel panel-wide">
            <div className="panel-head">
              <h2>已经做了什么</h2>
              <span className="muted small">按系统 / 模块聚合，点一行进入系统界面</span>
            </div>
            {doneRows.length === 0 ? (
              <p className="muted small">还没有已完成的事项。</p>
            ) : (
              <div className="dev-table">
                <div className="dev-table-head">
                  <span>系统 / 模块</span>
                  <span>进度分布</span>
                  <span>完成度</span>
                </div>
                {doneRows.map((row) => {
                  const total = row.leaves.length;
                  const pct = total > 0 ? Math.round((row.done.length / total) * 100) : 0;
                  return (
                    <button
                      type="button"
                      className="dev-row"
                      key={row.system.id}
                      onClick={() => openEntity(state, row.system.id, { onNavigate, onOpenSystem })}
                    >
                        <span className="dev-row-main">
                          <span className="dev-row-name">{row.system.name}</span>
                          <span className="dev-row-goal muted small">
                            {row.system.description || '（未填写描述）'}
                          </span>
                        </span>
                        <span className="dev-row-bar">
                          <Bar groups={row} />
                          <span className="dev-bar-legend">
                            <span className="dev-legend dev-legend-done">{row.done.length}</span>
                            <span className="dev-legend dev-legend-doing">{row.doing.length}</span>
                            <span className="dev-legend dev-legend-todo">{row.todo.length}</span>
                          </span>
                        </span>
                        <span className="dev-row-pct">
                          <strong>{pct}%</strong>
                          <span className="muted small">
                            {row.done.length}/{total}
                          </span>
                        </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel panel-wide">
            <div className="panel-head">
              <h2>还差什么</h2>
              <button type="button" className="link-button" onClick={() => onNavigate('systems')}>
                开发系统 →
              </button>
            </div>
            {gapRows.length === 0 ? (
              <p className="muted small">当前版本没有未完成事项。</p>
            ) : (
              <div className="dev-table">
                <div className="dev-table-head">
                  <span>系统 / 模块</span>
                  <span>进度分布</span>
                  <span>待完成</span>
                </div>
                {gapRows.map((row) => {
                  const pending = [...row.doing, ...row.todo].sort(
                    (a, b) => (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999'),
                  );
                  const total = row.leaves.length;
                  const pct = total > 0 ? Math.round((row.done.length / total) * 100) : 0;
                  return (
                    <button
                      type="button"
                      className="dev-row"
                      key={row.system.id}
                      onClick={() => openEntity(state, row.system.id, { onNavigate, onOpenSystem })}
                    >
                        <span className="dev-row-main">
                          <span className="dev-row-name">{row.system.name}</span>
                          <span className="dev-row-goal muted small">
                            {row.system.description || '（未填写描述）'}
                          </span>
                        </span>
                        <span className="dev-row-bar">
                          <Bar groups={row} />
                          <span className="dev-bar-legend">
                            <span className="dev-legend dev-legend-done">{row.done.length}</span>
                            <span className="dev-legend dev-legend-doing">{row.doing.length}</span>
                            <span className="dev-legend dev-legend-todo">{row.todo.length}</span>
                          </span>
                        </span>
                        <span className="dev-row-pct">
                          <strong>{pending.length}</strong>
                          <span className="muted small">已完成 {pct}%</span>
                        </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>
                风险（{openRisks.length} 开放 / {riskViews.length} 总计）
              </h2>
              {editable ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => openRiskDialog({ kind: 'create' })}
                >
                  登记风险
                </button>
              ) : (
                <Tag tone="neutral">只读</Tag>
              )}
            </div>
            {riskError ? <p className="notice notice-warn">{riskError}</p> : null}
            {riskViews.length === 0 ? (
              <p className="muted small">还没有登记风险</p>
            ) : (
              <ul className="risk-list">
                {[...openRisks, ...closedRisks].map((risk) => (
                  <li key={risk.id} className={risk.open ? undefined : 'risk-item-closed'}>
                    <div className="risk-row">
                      <Tag tone={risk.open ? severityTone(risk.severity) : 'muted'}>
                        {risk.open
                          ? risk.severity
                            ? RISK_SEVERITY_LABEL[risk.severity] ?? risk.severity
                            : '未分级'
                          : '已关闭'}
                      </Tag>
                      <div className="risk-main">
                        <button
                          type="button"
                          className="risk-name"
                          onClick={() => onOpen(risk.id)}
                        >
                          {risk.name}
                        </button>
                        <span className="muted small">
                          {risk.goal || '未填写风险描述'}
                          {risk.relatedItemIds.length > 0
                            ? ` · 关联事项：${risk.relatedItemIds
                                .map((id) => entityName(state, id))
                                .join('、')}`
                            : ''}
                          {risk.relatedGoalIds.length > 0
                            ? ` · 关联目标 ${risk.relatedGoalIds.length} 个`
                            : ''}
                          {risk.evidenceCount > 0 ? ` · 证据 ${risk.evidenceCount}` : ''}
                          {risk.mitigation ? ` · 应对：${risk.mitigation}` : ''}
                        </span>
                      </div>
                      <div className="risk-actions">
                        {risk.relatedGoalIds.map((goalId) => (
                          <button
                            key={goalId}
                            type="button"
                            className="link-button"
                            onClick={() => onNavigate('goalDetail', goalId)}
                          >
                            {state.goals?.[goalId]?.name ?? goalId}
                          </button>
                        ))}
                        {risk.open && editable ? (
                          <button
                            type="button"
                            className="ghost small"
                            onClick={() => openRiskDialog({ kind: 'close', risk })}
                          >
                            关闭
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>最近动态</h2>
              <button type="button" className="link-button" onClick={() => onNavigate('logs')}>
                日志中心 →
              </button>
            </div>
            <ul className="event-list">
              {recent.map((event) => (
                <li key={event.eventId}>
                  <span className="event-time">{formatDateTime(event.occurredAt).slice(11)}</span>
                  <span className="event-actor">{actorName(event)}</span>
                  <span className="event-type">{eventLabel(event.type)}</span>
                  <span className="event-node">{eventNodeName(event, service)}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
          </>
        ) : (
          <div className="time-panel">
            <FilterToolbar
              variant="panel"
              active={rangeDays !== 7 || selectedSystem !== 'all'}
              onReset={() => overviewFilters.resetFilters()}
            >
              <div className="filter-group">
                <span className="filter-group-label">时间范围</span>
                <FilterChips
                  options={[
                    { value: '1', label: '今日' },
                    { value: '7', label: '近 7 天' },
                    { value: '30', label: '近 30 天' },
                  ]}
                  value={String(rangeDays)}
                  onChange={(value) => setRangeDays(Number(value))}
                  ariaLabel="时间范围筛选"
                />
              </div>
              <div className="filter-group">
                <span className="filter-group-label">系统</span>
                <FilterChips
                  options={[
                    { value: 'all', label: '全部系统' },
                    ...systems.map((system) => ({ value: system.id, label: system.name })),
                  ]}
                  value={selectedSystem}
                  onChange={setSelectedSystem}
                  ariaLabel="系统筛选"
                />
              </div>
            </FilterToolbar>
            <div className="time-summary">
              <strong>{selectedSystemName}</strong>
              <span className="muted small">完成 {scopedDone.length} / 全部 {scopedAll.length}</span>
            </div>
            <div className="time-grid">
              <section className="panel panel-wide">
                <div className="panel-head"><h2>时段完成（{scopedCompleted.length}）</h2></div>
                {scopedCompleted.length === 0 ? (
                  <p className="muted small">这段时间没有完成事项</p>
                ) : (
                  <ul className="action-list">
                    {scopedCompleted.slice(0, 10).map((node) => (
                      <li key={node.id}>
                        <button type="button" className="action-row" onClick={() => onOpen(node.id)}>
                          <Tag tone="ok">{node.completedAt?.slice(5, 10)}</Tag>
                          <span className="action-main">
                            <span>{node.name}</span>
                            {node.systemIds.length > 0 ? (
                              <span className="muted small">
                                系统：{node.systemIds.map((id) => service.state.systems[id]?.name ?? id).join('、')}
                              </span>
                            ) : null}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

            </div>
          </div>
        )}
      </div>

      {riskDialog?.kind === 'create' ? (
        <NodeDialog
          title="登记风险"
          description="风险挂在项目根下；关联事项写入 metadata，关联目标写入 GoalRecord.itemIds。"
          submitLabel="登记"
          busy={riskBusy}
          error={riskError}
          onClose={() => setRiskDialog(null)}
          onSubmit={submitRisk}
          fields={[
            {
              key: 'name',
              label: '风险名称',
              required: true,
              placeholder: '例如：第三方依赖不可用',
            },
            {
              key: 'description',
              label: '风险描述',
              type: 'textarea',
              placeholder: '触发条件、影响范围、可能后果…',
            },
            {
              key: 'severity',
              label: '严重度',
              type: 'select',
              options: RISK_SEVERITIES.map((severity) => ({
                value: severity,
                label: RISK_SEVERITY_LABEL[severity] ?? severity,
              })),
            },
            {
              key: 'mitigation',
              label: '应对措施',
              type: 'textarea',
              placeholder: '准备降级方案 / 负责人 / 观察指标…',
            },
            { key: 'owner', label: '负责人', placeholder: '成员 id（可选）' },
            {
              key: 'relatedItemIds',
              label: '关联事项',
              type: 'multi',
              options: riskItemOptions,
            },
            {
              key: 'relatedGoalIds',
              label: '关联目标',
              type: 'multi',
              options: riskGoalOptions,
            },
          ]}
        />
      ) : null}

      {closingRisk ? (
        <NodeDialog
          title={`关闭风险：${closingRisk.name}`}
          description="先提交验收（review），再以结论完成；任一步失败会提示并尽量回滚状态。"
          submitLabel="关闭风险"
          busy={riskBusy}
          error={riskError}
          onClose={() => setRiskDialog(null)}
          onSubmit={(values) => submitRiskClose(closingRisk, values)}
          fields={[
            {
              key: 'conclusion',
              label: '关闭结论',
              type: 'textarea',
              required: closingRisk.evidenceCount === 0,
              placeholder: '例如：评估后接受风险，影响可控',
              hint:
                closingRisk.evidenceCount > 0
                  ? `已有 ${closingRisk.evidenceCount} 份证据，结论可留空`
                  : '当前没有证据，必须填写明确结论',
            },
          ]}
        />
      ) : null}
    </>
  );
}
