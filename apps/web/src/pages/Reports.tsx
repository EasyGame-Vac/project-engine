import { useEffect, useState } from 'react';
import {
  buildReportSnapshot,
  type ItemReadModel,
  type ProgressResult,
  type ReportCounts,
  type ReportRiskRef,
} from '@project-engine/core';
import { PageHeader } from '../components/PageHeader';
import { ProgressCell, StatusPill, Tag } from '../components/Pills';
import { formatDate, formatDateTime } from '../lib/format';
import {
  ReportArchiveError,
  compareReportWithPrevious,
  getBrowserReportStorage,
  loadReportArchive,
  reportSnapshotToMarkdown,
  saveReportSnapshot,
  type PreviousReportComparison,
  type ReportArchiveEntry,
} from '../lib/report-archive';
import { matches, versionView, type PageProps } from './shared';

const RISK_SEVERITY_LABEL: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '严重',
};

const COUNT_LABELS: ReadonlyArray<[keyof ReportCounts, string]> = [
  ['completed', '本期完成'],
  ['inProgress', '进行中'],
  ['blocked', '阻塞'],
  ['unknown', '进度未知'],
  ['openRisks', '开放风险'],
  ['severeDefects', '严重缺陷'],
];

function flattenNode(node: ItemReadModel): ItemReadModel[] {
  return [node, ...node.children.flatMap(flattenNode)];
}

function snapshotPercent(value: number | null): string {
  return value === null ? '未知' : `${Math.round(value * 100)}%`;
}

function defaultLabel(versionName: string): string {
  const base = versionName.trim() || '汇报';
  return `${base} · ${new Date().toISOString().slice(0, 10)}`.slice(0, 80);
}

function describeArchiveError(error: unknown): string {
  if (error instanceof ReportArchiveError) {
    return `${error.message}（${error.code}）`;
  }
  return error instanceof Error ? error.message : String(error);
}

function riskTone(severity: ReportRiskRef['severity']): 'danger' | 'warn' | 'neutral' | 'muted' {
  if (severity === 'critical' || severity === 'high') return 'danger';
  if (severity === 'medium') return 'warn';
  if (severity === 'low') return 'neutral';
  return 'muted';
}

function Delta({ value, suffix = '' }: { value: number | null; suffix?: string }) {
  if (value === null) return <span className="muted">无法比较</span>;
  if (value === 0) return <span className="muted">持平</span>;
  return (
    <span className={value > 0 ? 'delta-up' : 'delta-down'}>
      {value > 0 ? '+' : ''}
      {value}
      {suffix}
    </span>
  );
}

function DiffList({ title, items }: { title: string; items: readonly { id: string; name: string }[] }) {
  return (
    <div className="diff-block">
      <h4>
        {title}（{items.length}）
      </h4>
      {items.length === 0 ? (
        <p className="muted small">无</p>
      ) : (
        <ul className="plain-list">
          {items.map((item) => (
            <li key={item.id}>{item.name}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DiffPanel({ comparison }: { comparison: PreviousReportComparison }) {
  const { diff } = comparison;
  const progressDelta =
    diff.progress.delta === null ? null : Math.round(diff.progress.delta * 1000) / 10;
  return (
    <div className="report-diff">
      <p className="archive-diff-summary">
        对比 r{diff.period.fromRevision} → r{diff.period.toRevision} · 完成度{' '}
        {snapshotPercent(diff.progress.before)} → {snapshotPercent(diff.progress.after)}{' '}
        <Delta value={progressDelta} suffix=" 个百分点" />
      </p>
      <div className="diff-counts">
        {COUNT_LABELS.map(([key, label]) => (
          <span key={key} className="diff-count">
            <span className="muted">{label}</span>
            <span>
              {diff.counts.before[key]} → {diff.counts.after[key]}
            </span>
            <Delta value={diff.counts.delta[key]} />
          </span>
        ))}
      </div>
      <div className="diff-grid">
        <DiffList title="新增完成" items={diff.completed.added} />
        <DiffList title="新增阻塞" items={diff.blocked.added} />
        <DiffList title="解除阻塞" items={diff.blocked.removed} />
        <DiffList title="新增风险" items={diff.openRisks.added} />
        <DiffList title="关闭风险" items={diff.openRisks.removed} />
        <DiffList title="修复严重缺陷" items={diff.severeDefects.removed} />
      </div>
      <p className="muted small">
        质量门禁：{diff.qualityGate.before ? '通过' : '未通过'} →{' '}
        {diff.qualityGate.after ? '通过' : '未通过'}
        {diff.qualityGate.changed ? '' : '（未变化）'}
      </p>
    </div>
  );
}

export function ReportsPage({ workspace, query, onQuery, onOpen }: PageProps) {
  const [copied, setCopied] = useState(false);
  const [label, setLabel] = useState('');
  const [history, setHistory] = useState<ReportArchiveEntry[]>([]);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
  const { service } = workspace;
  const projectId = service.state.project.id;
  const version = versionView(workspace);
  const versionRecord = service.state.versions[version.id];
  const scopeVersionId = versionRecord && versionRecord.deletedAt === null ? version.id : null;
  const snapshot = buildReportSnapshot(service.state, { versionId: scopeVersionId });
  const snapshotProgress: ProgressResult = {
    value: snapshot.progress.value,
    accepted: snapshot.qualityGate.passed,
    strategyVersion: snapshot.progress.strategyVersion,
    unknownChildren: [],
    source: 'strategy',
  };

  const root = service.itemTree();
  const scopeRoot = scopeVersionId === null ? root : version;
  const scopedLeaves = flattenNode(scopeRoot).filter((node) => node.children.length === 0);
  // 缺陷是独立域，不进入「本期完成 / 进行中 / 下期」的事项列表。
  const next = scopedLeaves.filter(
    (node) =>
      node.type !== 'defect' &&
      node.type !== 'defect_group' &&
      node.status === 'not_started',
  );

  const done = snapshot.completed;
  const doing = snapshot.inProgress;
  const blocked = snapshot.blocked;
  const severe = snapshot.severeDefects;
  const openRisks = snapshot.openRisks;
  const unknown = snapshot.unknown;
  const riskTotal = openRisks.length + blocked.length + severe.length;

  let comparison: PreviousReportComparison | null = null;
  let compareError: string | null = null;
  try {
    comparison = compareReportWithPrevious(snapshot, history);
  } catch (error) {
    compareError = describeArchiveError(error);
  }
  const markdown = reportSnapshotToMarkdown(snapshot, comparison?.diff);

  const reloadArchive = () => {
    try {
      setHistory(loadReportArchive(getBrowserReportStorage(), projectId));
      setArchiveError(null);
    } catch (error) {
      setHistory([]);
      setArchiveError(describeArchiveError(error));
    }
  };

  useEffect(() => {
    setLabel(defaultLabel(version.name));
    setCopied(false);
    setArchiveNotice(null);
    reloadArchive();
    // 只随项目切换重新加载；页面内保存会直接更新 history。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const onSaveArchive = () => {
    setCopied(false);
    try {
      const current = buildReportSnapshot(service.state, { versionId: scopeVersionId });
      const result = saveReportSnapshot(getBrowserReportStorage(), current, { label });
      setHistory(result.entries);
      setArchiveError(null);
      if (result.pruned > 0) {
        setArchiveNotice(
          `已保存「${result.entry.label}」；本地存储空间不足，已清理 ${result.pruned} 条旧存档`,
        );
      } else if (result.overwritten) {
        setArchiveNotice(`已覆盖同周期存档「${result.entry.label}」`);
      } else {
        setArchiveNotice(`已保存「${result.entry.label}」`);
      }
    } catch (error) {
      setArchiveNotice(null);
      setArchiveError(describeArchiveError(error));
    }
  };

  const onCopyMarkdown = () => {
    void navigator.clipboard?.writeText(markdown);
    setCopied(true);
  };

  const onExportMarkdown = () => {
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${snapshot.projectName}-r${snapshot.revision}.md`.replace(
      /[\\/:*?"<>|]/g,
      '_',
    );
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <PageHeader
        page="reports"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索节点"
        actions={
          <div className="archive-actions">
            <input
              className="archive-label-input"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="周期标签，如 2026-W50"
              aria-label="周期标签"
            />
            <button type="button" className="ghost" onClick={onSaveArchive}>
              保存当前快照
            </button>
            <button type="button" className="ghost" onClick={onExportMarkdown}>
              导出 Markdown
            </button>
            <button type="button" className="ghost" onClick={onCopyMarkdown}>
              {copied ? '已复制 Markdown' : '复制 Markdown'}
            </button>
          </div>
        }
        note={`快照 r${snapshot.revision} · ${formatDateTime(snapshot.generatedAt)}`}
      />
      <div className="page-body">
        <div className="report-grid">
          <section className="panel report-card">
            <div className="report-head">
              <div>
                <h2>{version.name} · 本期汇报</h2>
                <p className="muted small">由事实与事件生成的 report/v1 快照</p>
              </div>
              <div className="report-score">
                <span className="big-percent">{snapshotPercent(snapshot.progress.value)}</span>
                <ProgressCell progress={snapshotProgress} />
              </div>
            </div>

            <div className="report-section">
              <h3>本期完成（{snapshot.counts.completed}）</h3>
              {done.length === 0 ? (
                <p className="muted small">本期还没有完成的事项</p>
              ) : (
                <ul className="plain-list">
                  {done.slice(0, 8).map((node) => (
                    <li key={node.id}>
                      <button type="button" className="link-button" onClick={() => onOpen(node.id)}>
                        {node.name}
                      </button>
                      <span className="muted small"> 完成 · {formatDate(node.completedAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {done.length > 8 ? <p className="muted small">仅展示最近 8 项，导出 Markdown 含全部。</p> : null}
            </div>

            <div className="report-section">
              <h3>进行中（{snapshot.counts.inProgress}）</h3>
              <ul className="plain-list">
                {doing.map((node) => (
                  <li key={node.id}>
                    <button type="button" className="link-button" onClick={() => onOpen(node.id)}>
                      {node.name}
                    </button>
                    <span className="muted small"> · {snapshotPercent(node.progress)}</span>
                    {node.blocked ? <Tag tone="danger">阻塞</Tag> : null}
                  </li>
                ))}
              </ul>
              {doing.length === 0 ? <p className="muted small">没有进行中的事项</p> : null}
            </div>
          </section>

          <section className="panel report-card">
            <div className="report-section">
              <h3>风险（{riskTotal}）</h3>
              {riskTotal === 0 ? (
                <p className="muted small">没有开放风险、阻塞和严重缺陷</p>
              ) : (
                <ul className="plain-list">
                  {openRisks.map((risk) => (
                    <li key={risk.id}>
                      <Tag tone={riskTone(risk.severity)}>
                        {RISK_SEVERITY_LABEL[risk.severity ?? ''] ?? '风险'}
                      </Tag>
                      <button type="button" className="link-button" onClick={() => onOpen(risk.id)}>
                        {risk.name}
                      </button>
                      {risk.mitigation ? <span className="muted small">应对：{risk.mitigation}</span> : null}
                    </li>
                  ))}
                  {blocked.map((node) => (
                    <li key={node.id}>
                      <Tag tone="danger">阻塞</Tag>
                      <button type="button" className="link-button" onClick={() => onOpen(node.id)}>
                        {node.name}
                      </button>
                    </li>
                  ))}
                  {severe.map((node) => (
                    <li key={node.id}>
                      <Tag tone="danger">严重缺陷</Tag>
                      <button type="button" className="link-button" onClick={() => onOpen(node.id)}>
                        {node.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="report-section">
              <h3>质量门禁</h3>
              {snapshot.qualityGate.passed ? (
                <p className="notice notice-ok">通过：没有未关闭的严重缺陷</p>
              ) : (
                <p className="notice notice-warn">
                  未通过：{snapshot.qualityGate.openSevereDefectCount} 个严重缺陷未关闭，提测前必须处理
                </p>
              )}
              <p className="muted small">门禁口径：未关闭的严重缺陷数必须为 0。</p>
            </div>

            <div className="report-section">
              <h3>下期计划（{next.length} 项未开始）</h3>
              {next.length === 0 ? (
                <p className="muted small">没有未开始的条目</p>
              ) : (
                <ul className="plain-list">
                  {next.slice(0, 6).map((node) => (
                    <li key={node.id}>
                      <button type="button" className="link-button" onClick={() => onOpen(node.id)}>
                        {node.name}
                      </button>
                      <span className="muted small"> · 权重 {node.weight}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="report-section">
              <h3>数据完整性</h3>
              {unknown.length === 0 ? (
                <p className="notice notice-ok">所有叶子节点都有可靠进度</p>
              ) : (
                <p className="notice notice-warn">
                  {snapshot.counts.unknown} 个叶子节点进度未知（{unknown.map((node) => node.name).join('、')}），
                  汇总口径已把它们标为未知而不是 0。
                </p>
              )}
            </div>
          </section>

          <section className="panel report-card report-wide">
            <h3>明细（未开始，用于对齐口径）</h3>
            <div className="report-table">
              {next.map((node) => (
                <div key={node.id} className="report-row">
                  <StatusPill status={node.status} defect={node.type === 'defect'} />
                  <span className={matches(query, node.name) ? 'report-node' : 'report-node muted'}>
                    {node.name}
                  </span>
                  <span className="muted small">{node.plannedEnd ?? '未排期'}</span>
                </div>
              ))}
              {next.length === 0 ? <p className="muted small">无</p> : null}
            </div>
          </section>

          <section className="panel report-card report-wide">
            <div className="report-section">
              <h3>历史存档（{history.length}）</h3>
              <p className="muted small">
                同一项目、同一范围、同一标签会覆盖旧存档；不同标签即使 revision 相同也各自保留。
                「上一周期」取同范围中 revision 严格小于当前快照的最大者。
              </p>
              {archiveError ? <p className="notice notice-warn">{archiveError}</p> : null}
              {archiveNotice ? <p className="notice notice-ok">{archiveNotice}</p> : null}
              {history.length === 0 ? (
                <p className="muted small">还没有存档；输入周期标签后点「保存当前快照」。</p>
              ) : (
                <div className="archive-list">
                  {history.map((entry) => (
                    <div
                      key={`${entry.snapshot.scope.versionId ?? '*'}:${entry.label}:${entry.savedAt}`}
                      className="archive-row"
                    >
                      <div className="archive-row-main">
                        <span className="archive-label">{entry.label}</span>
                        <Tag tone="muted">r{entry.snapshot.revision}</Tag>
                        <Tag tone={entry.snapshot.scope.versionId === null ? 'neutral' : 'accent'}>
                          {entry.snapshot.scope.versionId === null ? '全项目' : '版本'}
                        </Tag>
                      </div>
                      <span className="muted small">
                        {formatDateTime(entry.savedAt)} 存档 · 完成度{' '}
                        {snapshotPercent(entry.snapshot.progress.value)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="report-section">
              <h3>与上一周期对比</h3>
              {compareError ? (
                <p className="notice notice-warn">{compareError}</p>
              ) : comparison === null ? (
                <p className="muted small">
                  还没有可对比的上一周期（需要同范围且 revision 更小的存档）。
                </p>
              ) : (
                <DiffPanel comparison={comparison} />
              )}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
