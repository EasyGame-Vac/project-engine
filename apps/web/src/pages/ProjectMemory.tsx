import { useMemo, useState } from 'react';
import {
  buildProjectMemory,
  type MemoryEntry,
  type MemoryKind,
  type MemoryStatus,
  type ProjectState,
} from '@project-engine/core';
import { EntityLink } from '../components/EntityLink';
import { FilterSelect, FilterToolbar } from '../components/FilterControls';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { usePageFilters } from '../hooks/usePageFilters';
import { formatDateTime } from '../lib/format';
import {
  DEFAULT_MEMORY_FILTER,
  MEMORY_KIND_LABEL,
  MEMORY_KIND_ORDER,
  MEMORY_STATUS_LABEL,
  MEMORY_STATUS_ORDER,
  filterMemoryEntries,
  groupMemoryEntries,
  memoryDetailLinks,
  memoryEmptyText,
  memoryKindLabel,
  memorySourceText,
  memorySupersedeChain,
  memoryTextPreview,
  type MemoryDetailLinks,
  type MemoryFilterState,
  type MemoryLink,
} from './memory';
import type { PageProps } from './shared';

function statusTone(status: MemoryStatus): 'ok' | 'warn' | 'muted' {
  if (status === 'active') return 'ok';
  if (status === 'superseded') return 'warn';
  return 'muted';
}

function MemoryLinkText({ link }: { link: MemoryLink }) {
  if (link.entry === null) {
    return (
      <span className="muted small">
        <code>{link.id}</code>（当前账本中找不到）
      </span>
    );
  }
  const preview = memoryTextPreview(link.entry.text, 60);
  return (
    <span className="muted small">
      <code>{link.id}</code> · {MEMORY_STATUS_LABEL[link.entry.status]} ·{' '}
      <span title={preview.full}>{preview.summary}</span>
    </span>
  );
}

function MemoryDetail({
  entry,
  links,
  chain,
  state,
  onNavigate,
  onOpenSystem,
}: {
  entry: MemoryEntry;
  links: MemoryDetailLinks;
  chain: MemoryLink[];
  state: ProjectState;
  onNavigate: PageProps['onNavigate'];
  onOpenSystem: PageProps['onOpenSystem'];
}) {
  return (
    <>
      <p>{entry.text}</p>
      <dl className="proposal-meta">
        <div>
          <dt>类型</dt>
          <dd>{memoryKindLabel(entry)}</dd>
        </div>
        <div>
          <dt>状态</dt>
          <dd>
            <Tag tone={statusTone(entry.status)}>{MEMORY_STATUS_LABEL[entry.status]}</Tag>
          </dd>
        </div>
        <div>
          <dt>来源</dt>
          <dd>
            <code>{entry.source.type}</code> {entry.source.id}
          </dd>
        </div>
        <div>
          <dt>来源 revision</dt>
          <dd>{entry.source.revision}</dd>
        </div>
        <div>
          <dt>事实时间</dt>
          <dd>{entry.source.time === null ? '（未知）' : formatDateTime(entry.source.time)}</dd>
        </div>
        <div>
          <dt>范围</dt>
          <dd>
            {entry.scope ?? '（未知）'}
            {entry.scopeId === null ? null : (
              <>
                {' · '}
                <EntityLink
                  state={state}
                  id={entry.scopeId}
                  onNavigate={onNavigate}
                  onOpenSystem={onOpenSystem}
                />
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>被谁取代</dt>
          <dd>
            {links.supersededBy === null ? (
              <span className="muted small">无</span>
            ) : (
              <MemoryLinkText link={links.supersededBy} />
            )}
          </dd>
        </div>
        <div>
          <dt>取代了谁</dt>
          <dd>
            {links.supersedes === null ? (
              <span className="muted small">（旧数据未记录）</span>
            ) : links.supersedes.length === 0 ? (
              <span className="muted small">无</span>
            ) : (
              links.supersedes.map((link) => <MemoryLinkText key={link.id} link={link} />)
            )}
          </dd>
        </div>
        {entry.reason === null ? null : (
          <div>
            <dt>原因</dt>
            <dd>{entry.reason}</dd>
          </div>
        )}
        {entry.retractedReason === null ? null : (
          <div>
            <dt>撤回原因</dt>
            <dd>{entry.retractedReason}</dd>
          </div>
        )}
      </dl>
      <section>
        <h3>取代链（后续）</h3>
        {chain.length === 0 ? (
          <p className="muted small">没有后续取代条目。</p>
        ) : (
          <ol className="plain-list">
            {chain.map((link, index) => (
              <li key={`${link.id}-${index}`}>
                <MemoryLinkText link={link} />
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

/**
 * 项目记忆：只读结论账本。
 *
 * 数据来自 core 的 buildProjectMemory（与 CLI memory 同一函数）：
 * 版本 / 状态 / 字面查询交给 core，类型过滤与状态分组只是展示层；
 * 页面不判断门禁、不发任何写命令，详情里的取代链只读事件投影。
 */
export function MemoryPage({
  workspace,
  me,
  query,
  onQuery,
  onNavigate,
  onOpenSystem,
}: PageProps) {
  const state = workspace.service.state;
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 与判断台一致：项目根锚点只是历史容器，不作为可选交付版本。
  const versions = useMemo(
    () =>
      Object.values(state.versions)
        .filter((version) => version.deletedAt === null && version.id !== state.project.rootId)
        .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id)),
    [state.versions, state.project.rootId],
  );

  const memoryFilters = usePageFilters({
    scope: 'memory',
    projectId: state.project.id,
    userId: me.id,
    defaults: {
      versionId: '',
      status: DEFAULT_MEMORY_FILTER.status,
      kind: DEFAULT_MEMORY_FILTER.kind,
      query: '',
    },
    options: {
      versionId: ['', ...versions.map((version) => version.id)],
      status: ['all', ...MEMORY_STATUS_ORDER],
      kind: ['all', ...MEMORY_KIND_ORDER],
    },
    normalize: (values) => ({
      ...values,
      query: typeof values.query === 'string' ? values.query : '',
    }),
  });
  const filter = memoryFilters.filters;

  const filterState: MemoryFilterState = { ...filter, query };

  const result = useMemo(() => {
    try {
      const all = buildProjectMemory(state, {
        generatedAt: state.project.updatedAt,
        status: 'all',
      });
      const memory = buildProjectMemory(state, {
        generatedAt: state.project.updatedAt,
        ...(filter.versionId.length === 0 ? {} : { version: filter.versionId }),
        status: filter.status,
        ...(query.trim().length === 0 ? {} : { query }),
      });
      return { kind: 'ready' as const, all, memory };
    } catch (caught) {
      return {
        kind: 'error' as const,
        message: caught instanceof Error ? caught.message : String(caught),
      };
    }
  }, [state, filter.versionId, filter.status, query]);

  return (
    <>
      <PageHeader
        page="memory"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索结论文本、类型或来源"
        note={result.kind === 'ready' ? `revision ${result.memory.revision}` : undefined}
      />
      <FilterToolbar
        variant="flush"
        active={
          filter.versionId !== ''
          || filter.status !== DEFAULT_MEMORY_FILTER.status
          || filter.kind !== DEFAULT_MEMORY_FILTER.kind
          || query.trim().length > 0
        }
        onReset={() => {
          memoryFilters.resetFilters();
          onQuery('');
        }}
      >
        <FilterSelect
          label="版本"
          value={filter.versionId}
          onChange={(value) => memoryFilters.setFilter('versionId', value)}
          options={[
            { value: '', label: '全部版本' },
            ...versions.map((version) => ({ value: version.id, label: version.name })),
          ]}
        />
        <FilterSelect
          label="状态"
          value={filter.status}
          onChange={(value) => memoryFilters.setFilter('status', value as MemoryStatus | 'all')}
          options={[
            { value: 'all', label: '全部' },
            ...MEMORY_STATUS_ORDER.map((status) => ({
              value: status,
              label: MEMORY_STATUS_LABEL[status],
            })),
          ]}
        />
        <FilterSelect
          label="类型"
          value={filter.kind}
          onChange={(value) => memoryFilters.setFilter('kind', value as MemoryKind | 'all')}
          options={[
            { value: 'all', label: '全部' },
            ...MEMORY_KIND_ORDER.map((kind) => ({
              value: kind,
              label: MEMORY_KIND_LABEL[kind],
            })),
          ]}
        />
      </FilterToolbar>

      <div className="page-body">
        {result.kind === 'error' ? (
          <p className="notice notice-warn">{result.message}</p>
        ) : (
          (() => {
            const { memory, all } = result;
            const byId = new Map(all.entries.map((entry) => [entry.id, entry]));
            const displayed = filterMemoryEntries(memory.entries, filter.kind);
            const groups = groupMemoryEntries(displayed);
            const selected =
              displayed.find((entry) => entry.id === selectedId) ?? displayed[0] ?? null;
            const links =
              selected === null ? null : memoryDetailLinks(selected, byId);
            const chain =
              selected === null ? [] : memorySupersedeChain(selected.id, byId);
            const emptyText = memoryEmptyText(filterState, {
              filteredTotal: memory.counts.total,
              allTotal: all.counts.total,
            });

            return (
              <>
                <div className="brief-meta">
                  <span>协议 {memory.schemaVersion}</span>
                  <span>revision {memory.revision}</span>
                  <span>生成于 {formatDateTime(memory.generatedAt)}</span>
                  <span>
                    结论 {memory.counts.total} 条（有效 {memory.counts.active} / 已被取代{' '}
                    {memory.counts.superseded} / 已撤回 {memory.counts.retracted}）
                  </span>
                  <span>当前显示 {displayed.length} 条</span>
                  <span>版本：{memory.filter.versionId ?? '全部'}</span>
                  <span>状态：{memory.filter.status}</span>
                </div>

                <div className="overview-grid">
                  <section className="panel">
                    <div className="panel-head">
                      <h2>结论</h2>
                      <span className="muted small">按状态分组 · 组内保持 memory/v1 顺序</span>
                    </div>
                    {displayed.length === 0 ? (
                      <p className="muted small">{emptyText}</p>
                    ) : (
                      groups.map((group) =>
                        group.entries.length === 0 ? null : (
                          <div key={group.status}>
                            <h3 className="muted small">
                              {MEMORY_STATUS_LABEL[group.status]}（{group.entries.length}）
                            </h3>
                            <ul className="action-list">
                              {group.entries.map((entry) => {
                                const preview = memoryTextPreview(entry.text);
                                return (
                                  <li key={entry.id}>
                                    <button
                                      type="button"
                                      className="action-row"
                                      aria-pressed={selected?.id === entry.id}
                                      onClick={() => setSelectedId(entry.id)}
                                    >
                                      <Tag tone={statusTone(entry.status)}>
                                        {MEMORY_STATUS_LABEL[entry.status]}
                                      </Tag>
                                      <span className="action-main">
                                        <span title={preview.full}>{preview.summary}</span>
                                        <span className="muted small">
                                          {memoryKindLabel(entry)} · {memorySourceText(entry)}
                                        </span>
                                      </span>
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ),
                      )
                    )}
                  </section>

                  <section className="panel">
                    <div className="panel-head">
                      <h2>结论详情</h2>
                      {selected === null ? null : (
                        <code className="muted small">{selected.id}</code>
                      )}
                    </div>
                    {selected === null || links === null ? (
                      <p className="muted small">左侧没有可选的结论。</p>
                    ) : (
                      <MemoryDetail
                        entry={selected}
                        links={links}
                        chain={chain}
                        state={state}
                        onNavigate={onNavigate}
                        onOpenSystem={onOpenSystem}
                      />
                    )}
                  </section>
                </div>
              </>
            );
          })()
        )}
      </div>
    </>
  );
}
