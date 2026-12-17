import { useMemo, useState } from 'react';
import {
  buildMemoryReview,
  buildProjectMemory,
  projectProposals,
  type MemoryEntry,
  type MemoryKind,
  type MemoryStatus,
  type ProjectState,
} from '@project-engine/core';
import { EntityLink } from '../components/EntityLink';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { formatDateTime } from '../lib/format';
import {
  DEFAULT_MEMORY_FILTER,
  MEMORY_KIND_LABEL,
  MEMORY_KIND_ORDER,
  MEMORY_STATUS_LABEL,
  MEMORY_STATUS_ORDER,
  filterMemoryEntries,
  groupMemoryEntries,
  isMemoryProposal,
  memoryAssumptionFocusLines,
  memoryDetailLinks,
  memoryEmptyText,
  memoryKindLabel,
  memoryMaintenancePermissionText,
  memoryProposalEmptyText,
  memoryReviewEmptyText,
  memoryReviewHintLines,
  memoryReviewSummaryLines,
  memoryReviewTruncationLines,
  memorySourceText,
  memorySupersedeChain,
  memoryTextPreview,
  parseMemoryReviewWindow,
  pendingMemoryProposals,
  type MemoryDetailLinks,
  type MemoryFilterState,
  type MemoryLink,
} from './memory';
import { canWrite, copyText, type PageProps } from './shared';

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
  const [filter, setFilter] = useState<MemoryFilterState>(DEFAULT_MEMORY_FILTER);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reviewSince, setReviewSince] = useState('');
  const [reviewVersionId, setReviewVersionId] = useState('');
  const [copiedReviewJson, setCopiedReviewJson] = useState<string | null>(null);
  const writable = canWrite(me.role);

  // 与判断台一致：项目根锚点只是历史容器，不作为可选交付版本。
  const versions = useMemo(
    () =>
      Object.values(state.versions)
        .filter((version) => version.deletedAt === null && version.id !== state.project.rootId)
        .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id)),
    [state.versions, state.project.rootId],
  );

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

  // 记忆维护：与 CLI memory review 同一 core 投影（generatedAt 注入 updatedAt）。
  // 页面只负责传入窗口参数并展示结果，不在这里重算窗口、计数或截断。
  const reviewResult = useMemo(() => {
    const parsed = parseMemoryReviewWindow({ since: reviewSince, versionId: reviewVersionId });
    if (!parsed.ok) return { kind: 'error' as const, message: parsed.message };
    try {
      return {
        kind: 'ready' as const,
        review: buildMemoryReview(state, {
          generatedAt: state.project.updatedAt,
          ...(parsed.since === null ? {} : { since: parsed.since }),
          ...(parsed.versionId === null ? {} : { version: parsed.versionId }),
        }),
      };
    } catch (caught) {
      return {
        kind: 'error' as const,
        message: caught instanceof Error ? caught.message : String(caught),
      };
    }
  }, [state, reviewSince, reviewVersionId]);

  const proposals = useMemo(() => projectProposals(state), [state]);
  const pendingProposals = useMemo(() => pendingMemoryProposals(proposals), [proposals]);
  const memoryProposalTotal = useMemo(
    () => proposals.filter(isMemoryProposal).length,
    [proposals],
  );

  const review = reviewResult.kind === 'ready' ? reviewResult.review : null;
  const reviewJson = review === null ? null : JSON.stringify(review, null, 2);
  const reviewCopied = reviewJson !== null && copiedReviewJson === reviewJson;
  const reviewEmpty = review === null ? null : memoryReviewEmptyText(review);
  const reviewTruncations = review === null ? [] : memoryReviewTruncationLines(review);
  const reviewHints = review === null ? [] : memoryReviewHintLines(review.hints);
  const assumptionFocus =
    review === null ? [] : memoryAssumptionFocusLines(review);
  const permissionText = memoryMaintenancePermissionText(writable);
  const proposalEmptyText = memoryProposalEmptyText({
    pending: pendingProposals.length,
    memoryTotal: memoryProposalTotal,
    writable,
  });

  const onCopyReview = () => {
    if (reviewJson === null) return;
    copyText(reviewJson);
    setCopiedReviewJson(reviewJson);
  };

  return (
    <>
      <PageHeader
        page="memory"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索结论文本、类型或来源"
        actions={
          <>
            <label className="brief-picker">
              <span>版本</span>
              <select
                value={filter.versionId}
                onChange={(event) =>
                  setFilter((prev) => ({ ...prev, versionId: event.target.value }))
                }
              >
                <option value="">全部版本</option>
                {versions.map((version) => (
                  <option key={version.id} value={version.id}>
                    {version.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="brief-picker">
              <span>状态</span>
              <select
                value={filter.status}
                onChange={(event) =>
                  setFilter((prev) => ({
                    ...prev,
                    status: event.target.value as MemoryStatus | 'all',
                  }))
                }
              >
                <option value="all">全部</option>
                {MEMORY_STATUS_ORDER.map((status) => (
                  <option key={status} value={status}>
                    {MEMORY_STATUS_LABEL[status]}
                  </option>
                ))}
              </select>
            </label>
            <label className="brief-picker">
              <span>类型</span>
              <select
                value={filter.kind}
                onChange={(event) =>
                  setFilter((prev) => ({
                    ...prev,
                    kind: event.target.value as MemoryKind | 'all',
                  }))
                }
              >
                <option value="all">全部</option>
                {MEMORY_KIND_ORDER.map((kind) => (
                  <option key={kind} value={kind}>
                    {MEMORY_KIND_LABEL[kind]}
                  </option>
                ))}
              </select>
            </label>
          </>
        }
        note={result.kind === 'ready' ? `revision ${result.memory.revision}` : undefined}
      />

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

                <section className="panel">
                  <div className="panel-head">
                    <h2>记忆维护</h2>
                    <span className="muted small">
                      memory-review/v1 · 与 CLI <code>rdhub memory review</code> 同一投影
                    </span>
                  </div>

                  <div className="work-actions">
                    <label className="work-picker">
                      <span>since</span>
                      <input
                        className="work-since"
                        type="number"
                        min={0}
                        max={state.project.revision}
                        step={1}
                        placeholder={`0~${state.project.revision}`}
                        value={reviewSince}
                        onChange={(event) => setReviewSince(event.target.value)}
                      />
                    </label>
                    <label className="work-picker">
                      <span>版本</span>
                      <select
                        value={reviewVersionId}
                        onChange={(event) => setReviewVersionId(event.target.value)}
                      >
                        <option value="">全部版本</option>
                        {versions.map((version) => (
                          <option key={version.id} value={version.id}>
                            {version.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <span className="plan-input-spacer" />
                    <button
                      type="button"
                      className="ghost"
                      onClick={onCopyReview}
                      disabled={review === null}
                    >
                      {reviewCopied ? '已复制 JSON' : '复制复核包 JSON'}
                    </button>
                  </div>

                  {reviewResult.kind === 'error' ? (
                    <p className="notice notice-warn">{reviewResult.message}</p>
                  ) : review === null ? null : (
                    <>
                      <ul className="plain-list">
                        {memoryReviewSummaryLines(review).map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                      {reviewTruncations.map((line) => (
                        <p key={line} className="notice notice-warn">
                          {line}
                        </p>
                      ))}
                      {reviewEmpty === null ? null : (
                        <p className="muted small">{reviewEmpty}</p>
                      )}
                      {review.eventCounts.length === 0 ? null : (
                        <div className="brief-meta">
                          {review.eventCounts.map((entry) => (
                            <span key={entry.type}>
                              {entry.type} × {entry.count}
                            </span>
                          ))}
                        </div>
                      )}
                      <h3>启发式提示（不是审查结论）</h3>
                      {reviewHints.length === 0 ? (
                        <p className="muted small">没有启发式提示。</p>
                      ) : (
                        <ul className="plain-list">
                          {reviewHints.map((line, index) => (
                            <li key={`${index}-${line}`}>{line}</li>
                          ))}
                        </ul>
                      )}
                      <h3>假设焦点</h3>
                      <ul className="plain-list">
                        {assumptionFocus.map((line, index) => (
                          <li key={`${index}-${line}`}>{line}</li>
                        ))}
                      </ul>
                    </>
                  )}

                  <h3>待批记忆提案</h3>
                  {permissionText === null ? null : (
                    <p className="notice notice-warn">{permissionText}</p>
                  )}
                  {pendingProposals.length === 0 ? (
                    <p className="muted small">{proposalEmptyText}</p>
                  ) : (
                    <ul className="plan-proposal-list">
                      {pendingProposals.map((proposal) => {
                        const intent = memoryTextPreview(
                          proposal.intent?.trim() || proposal.reason,
                          90,
                        );
                        return (
                          <li key={proposal.proposalId} className="plan-proposal-item">
                            <div className="proposal-detail-head">
                              <div>
                                <h3>{proposal.reason}</h3>
                                <p className="muted small">
                                  <code>{proposal.proposalId}</code> · 基线 revision{' '}
                                  {proposal.baselineRevision}（当前 {state.project.revision}）·{' '}
                                  {proposal.commands.length} 条命令
                                </p>
                                <p className="muted small" title={intent.full}>
                                  意图：{intent.summary}
                                </p>
                              </div>
                              <button
                                type="button"
                                className="ghost"
                                onClick={() => onNavigate('inbox')}
                              >
                                去判断台
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </>
            );
          })()
        )}
      </div>
    </>
  );
}
