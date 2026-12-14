import { useMemo, useState } from 'react';
import {
  DomainError,
  INBOX_ENTRY_TYPES,
  INBOX_SEVERITIES,
  buildInbox,
  parseWorkPlanId,
  type Inbox,
  type InboxEntry,
  type InboxEntryType,
  type InboxResolved,
  type InboxResolvedKind,
  type InboxSeverity,
  type ProjectState,
} from '@project-engine/core';
import { EntityLink } from '../components/EntityLink';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { formatDateTime } from '../lib/format';
import { allVersionViews, type PageProps } from './shared';

/**
 * 判断台：跨版本待判断事实的统一只读入口。
 *
 * 数据全部来自 packages/core 的 buildInbox（与 CLI inbox 同一函数）：
 * 页面只负责版本筛选、严重度分组、计数与跳转，不在这里重算 mission / work / 依赖规则。
 * 版本筛选只是把同一函数收窄到一个版本，不改变任何条目字段。
 */

const SEVERITY_LABEL: Record<InboxSeverity, string> = {
  blocking: '阻塞',
  warning: '提醒',
  info: '提示',
};

const SEVERITY_NOTE: Record<InboxSeverity, string> = {
  blocking: '交付前应处理',
  warning: '需要判断或复核',
  info: '知晓即可',
};

const TYPE_LABEL: Record<InboxEntryType, string> = {
  finding: '对齐发现',
  round: '工作回合',
  risk: '开放风险',
  review: '验收审查',
  blocked: '依赖阻塞',
};

const RESOLVED_LABEL: Record<InboxResolvedKind, string> = {
  verdict: '裁决',
  handoff: '回流',
  completed: '完成',
  reopened: '重开',
};

export interface InboxGroup {
  severity: InboxSeverity;
  entries: InboxEntry[];
}

/** 固定严重度顺序分组；空组也保留，页面据此给出明确占位。 */
export function groupInboxEntries(entries: readonly InboxEntry[]): InboxGroup[] {
  return INBOX_SEVERITIES.map((severity) => ({
    severity,
    entries: entries.filter((entry) => entry.severity === severity),
  }));
}

/** 回合条目的实体是 work 变更集 id：只解析已验证的 planId，畸形 id 不猜事项。 */
export function inboxRoundItemId(entry: InboxEntry): string | null {
  if (entry.type !== 'round') return null;
  return parseWorkPlanId(entry.sourceId)?.itemId ?? null;
}

function inboxErrorText(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}

type InboxResult = { kind: 'ready'; inbox: Inbox } | { kind: 'error'; message: string };

function severityTone(severity: InboxSeverity): 'danger' | 'warn' | 'neutral' {
  if (severity === 'blocking') return 'danger';
  if (severity === 'warning') return 'warn';
  return 'neutral';
}

/** 单条事实：只展示 entry 已有字段，并给出实体 / 版本 / 回合跳转。 */
function InboxEntryRow({
  entry,
  state,
  onNavigate,
  onOpenSystem,
}: {
  entry: InboxEntry;
  state: ProjectState;
  onNavigate: PageProps['onNavigate'];
  onOpenSystem: PageProps['onOpenSystem'];
}) {
  const roundItemId = inboxRoundItemId(entry);
  return (
    <li className={`inbox-entry is-${entry.severity}`}>
      <div className="inbox-entry-head">
        <Tag tone={severityTone(entry.severity)}>{SEVERITY_LABEL[entry.severity]}</Tag>
        <Tag tone="muted">{TYPE_LABEL[entry.type]}</Tag>
        <button
          type="button"
          className="link-button inbox-version-link"
          title="打开该版本的任务台"
          onClick={() => onNavigate('mission', entry.versionId)}
        >
          {entry.versionName}
        </button>
        {entry.ageDays === null ? null : (
          <span className="muted small">已停留 {entry.ageDays} 天</span>
        )}
      </div>

      <p className="inbox-entry-message">{entry.message}</p>

      <div className="inbox-entry-links">
        <span className="muted small">实体：</span>
        <EntityLink
          state={state}
          id={entry.entityId}
          onNavigate={onNavigate}
          onOpenSystem={onOpenSystem}
        />
        {roundItemId === null ? null : (
          <button type="button" className="link-button" onClick={() => onNavigate('work', roundItemId)}>
            打开工作回合
          </button>
        )}
      </div>

      <p className="inbox-entry-hint">关闭：{entry.closeHint}</p>

      <div className="inbox-entry-meta muted small">
        <code>{entry.sourceId}</code>
        {entry.since === null ? <span>无时间锚点</span> : <span>起始：{formatDateTime(entry.since)}</span>}
      </div>
    </li>
  );
}

/** 一条最近处理事实：只展示核心已归类的字段与实体跳转。 */
function InboxResolvedRow({
  entry,
  state,
  onNavigate,
  onOpenSystem,
}: {
  entry: InboxResolved;
  state: ProjectState;
  onNavigate: PageProps['onNavigate'];
  onOpenSystem: PageProps['onOpenSystem'];
}) {
  return (
    <li className={`inbox-resolved-entry is-${entry.kind}`}>
      <div className="inbox-resolved-head">
        <Tag tone="muted">{RESOLVED_LABEL[entry.kind]}</Tag>
        {entry.verdict === null ? null : <Tag tone="neutral">{entry.verdict}</Tag>}
        <span className="muted small">revision {entry.revision}</span>
        <span className="muted small">{formatDateTime(entry.occurredAt)}</span>
      </div>
      <p className="inbox-resolved-message">{entry.message}</p>
      <div className="inbox-entry-links">
        {entry.entityId === null ? (
          <span className="muted small">无关联实体</span>
        ) : (
          <>
            <span className="muted small">实体：</span>
            <EntityLink
              state={state}
              id={entry.entityId}
              onNavigate={onNavigate}
              onOpenSystem={onOpenSystem}
            />
          </>
        )}
        {entry.planId === null ? null : <code>{entry.planId}</code>}
      </div>
    </li>
  );
}

export function InboxPage({ workspace, query, onQuery, onNavigate, onOpenSystem }: PageProps) {
  const state = workspace.service.state;
  // 与 buildInbox 的默认范围一致：项目锚点版本只是历史容器，不作为交付版本筛选。
  const versions = useMemo(
    () => allVersionViews(workspace).filter((version) => version.id !== state.project.rootId),
    [workspace, state.project.rootId],
  );
  const [versionId, setVersionId] = useState('');

  const result = useMemo<InboxResult>(() => {
    try {
      return {
        kind: 'ready',
        inbox: buildInbox(state, {
          // 与 CLI 一致：注入 project.updatedAt，同一 revision 输出稳定。
          generatedAt: state.project.updatedAt,
          ...(versionId.length === 0 ? {} : { version: versionId }),
        }),
      };
    } catch (caught) {
      return { kind: 'error', message: inboxErrorText(caught) };
    }
  }, [state, versionId]);

  const inbox = result.kind === 'ready' ? result.inbox : null;
  const groups = useMemo(() => (inbox ? groupInboxEntries(inbox.entries) : []), [inbox]);
  const currentVersion = versions.find((version) => version.id === versionId) ?? null;

  return (
    <>
      <PageHeader
        page="inbox"
        query={query}
        onQuery={onQuery}
        searchable={false}
        actions={
          <label className="brief-picker">
            <span>版本</span>
            <select
              value={versionId}
              disabled={versions.length === 0}
              onChange={(event) => setVersionId(event.target.value)}
            >
              <option value="">全部版本</option>
              {versions.map((version) => (
                <option key={version.id} value={version.id}>
                  {version.name}
                </option>
              ))}
            </select>
          </label>
        }
        note={inbox ? `revision ${inbox.revision}` : undefined}
      />

      <div className="page-body inbox-page">
        {versions.length === 0 ? (
          <section className="mission-empty">
            <h2>还没有版本</h2>
            <p className="muted">先在版本页新建版本；判断台只聚合现有版本的事实，不会凭空生成条目。</p>
          </section>
        ) : result.kind === 'error' ? (
          <p className="notice notice-warn">{result.message}</p>
        ) : inbox ? (
          <>
            <div className="brief-meta inbox-summary">
              <span>
                共 {inbox.total} 条
                {inbox.truncated ? `，当前显示前 ${inbox.entries.length} 条` : ''}
              </span>
              {INBOX_SEVERITIES.map((severity) => (
                <span key={severity}>
                  {SEVERITY_LABEL[severity]} {inbox.counts.bySeverity[severity]}
                </span>
              ))}
              {INBOX_ENTRY_TYPES.map((type) => (
                <span key={type}>
                  {TYPE_LABEL[type]} {inbox.counts.byType[type]}
                </span>
              ))}
              <span>范围：{currentVersion ? currentVersion.name : '全部版本'}</span>
              <span>生成于：{formatDateTime(inbox.generatedAt)}</span>
              <span>协议：{inbox.schemaVersion}</span>
            </div>

            {inbox.entries.length === 0 ? (
              <section className="mission-empty">
                <h2>没有待判断事实</h2>
                <p className="muted">
                  {currentVersion
                    ? `版本「${currentVersion.name}」当前没有需要判断的条目；切换回全部版本可查看其它版本。`
                    : '当前所有活跃版本都没有待判断条目；出现对齐发现、待裁决回合、开放风险、待验收或依赖阻塞时会自动汇总到这里。'}
                </p>
              </section>
            ) : (
              groups.map((group) => (
                <section className="inbox-group" key={group.severity}>
                  <header className="inbox-group-head">
                    <h2>{SEVERITY_LABEL[group.severity]}</h2>
                    <span className="muted small">
                      {group.entries.length} 条 · {SEVERITY_NOTE[group.severity]}
                    </span>
                  </header>
                  {group.entries.length === 0 ? (
                    <p className="mission-empty-line">（无）</p>
                  ) : (
                    <ul className="inbox-entries">
                      {group.entries.map((entry) => (
                        <InboxEntryRow
                          key={entry.entityId}
                          entry={entry}
                          state={state}
                          onNavigate={onNavigate}
                          onOpenSystem={onOpenSystem}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              ))
            )}

            <section className="inbox-group inbox-resolved">
              <header className="inbox-group-head">
                <h2>最近处理</h2>
                <span className="muted small">
                  {inbox.resolved.length} 条 · revision 倒序 · 从事件流回读
                </span>
              </header>
              {inbox.resolved.length === 0 ? (
                <p className="mission-empty-line">
                  （无：事件流里还没有裁决 / 回流 / 完成 / 重开事实）
                </p>
              ) : (
                <ul className="inbox-resolved-list">
                  {inbox.resolved.map((entry) => (
                    <InboxResolvedRow
                      key={`${entry.kind}:${entry.eventId}`}
                      entry={entry}
                      state={state}
                      onNavigate={onNavigate}
                      onOpenSystem={onOpenSystem}
                    />
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : null}
      </div>
    </>
  );
}
