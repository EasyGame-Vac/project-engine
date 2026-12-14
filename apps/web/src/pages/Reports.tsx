import { useState } from 'react';
import type { ItemReadModel } from '@project-engine/core';
import { PageHeader } from '../components/PageHeader';
import { ProgressCell, StatusPill, Tag } from '../components/Pills';
import { formatDate, percent } from '../lib/format';
import { matches, versionView, type PageProps } from './shared';

export function ReportsPage({ workspace, query, onQuery, onOpen }: PageProps) {
  const [copied, setCopied] = useState(false);
  const { service } = workspace;
  const root = service.itemTree();
  const flat: ItemReadModel[] = [];
  const walk = (node: ItemReadModel) => {
    flat.push(node);
    node.children.forEach(walk);
  };
  walk(root);

  const version = versionView(workspace);
  const leaves = flat.filter((node) => node.children.length === 0);
  // 缺陷是独立域，不进入「本期完成 / 进行中 / 下期」的事项列表。
  const workLeaves = leaves.filter((node) => node.type !== 'defect' && node.type !== 'defect_group');

  const done = workLeaves
    .filter((node) => node.status === 'completed')
    .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))
    .slice(0, 8);
  const doing = workLeaves
    .filter((node) => node.status === 'in_progress')
    .sort((a, b) => b.weight - a.weight);
  const risks = workLeaves.filter((node) => node.blockedBy.length > 0);
  const severe = leaves.filter(
    (node) => node.type === 'defect' && node.metadata['severity'] === '严重' && node.status !== 'completed',
  );
  const next = workLeaves.filter((node) => node.status === 'not_started');
  const unknown = workLeaves.filter((node) => node.progress.value === null && node.status !== 'cancelled');

  const text = [
    `# ${version.name} 汇报`,
    `完成度 ${percent(version.progress)}（口径 ${version.progress.strategyVersion}）`,
    '',
    `## 本期完成（${done.length}）`,
    ...done.map((node) => `- ${node.name}`),
    '',
    `## 进行中（${doing.length}）`,
    ...doing.map((node) => `- ${node.name} · ${percent(node.progress)}`),
    '',
    `## 风险（${risks.length + severe.length}）`,
    ...risks.map((node) => `- 阻塞：${node.name}`),
    ...severe.map((node) => `- 严重缺陷：${node.name}`),
    '',
    `## 质量门禁`,
    severe.length === 0 ? '- 通过：无未关闭严重缺陷' : `- 未通过：${severe.length} 个严重缺陷未关闭`,
    '',
    `## 下期（${next.length} 项未开始）`,
    ...next.slice(0, 6).map((node) => `- ${node.name}`),
  ].join('\n');

  return (
    <>
      <PageHeader
        page="reports"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索节点"
        actions={
          <button
            type="button"
            className="ghost"
            onClick={() => {
              void navigator.clipboard?.writeText(text);
              setCopied(true);
            }}
          >
            {copied ? '已复制' : '复制汇报文本'}
          </button>
        }
        note={`生成于 ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`}
      />
      <div className="page-body">
        <div className="report-grid">
          <section className="panel report-card">
            <div className="report-head">
              <div>
                <h2>{version.name} · 本期汇报</h2>
                <p className="muted small">
                  由事实与事件生成
                </p>
              </div>
              <div className="report-score">
                <span className="big-percent">{percent(version.progress)}</span>
                <ProgressCell progress={version.progress} />
              </div>
            </div>

            <div className="report-section">
              <h3>本期完成（{done.length}）</h3>
              {done.length === 0 ? (
                <p className="muted small">本期还没有完成的事项</p>
              ) : (
                <ul className="plain-list">
                  {done.map((node) => (
                    <li key={node.id}>
                      <button type="button" className="link-button" onClick={() => onOpen(node.id)}>
                        {node.name}
                      </button>
                      <span className="muted small">
                        {' '}
                        {node.type === 'defect' ? '缺陷关闭' : '完成'} · {formatDate(node.completedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="report-section">
              <h3>进行中（{doing.length}）</h3>
              <ul className="plain-list">
                {doing.map((node) => (
                  <li key={node.id}>
                    <button type="button" className="link-button" onClick={() => onOpen(node.id)}>
                      {node.name}
                    </button>
                    <span className="muted small"> · {percent(node.progress)}</span>
                    {node.blockedBy.length > 0 ? <Tag tone="danger">阻塞</Tag> : null}
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section className="panel report-card">
            <div className="report-section">
              <h3>风险（{risks.length + severe.length}）</h3>
              {risks.length === 0 && severe.length === 0 ? (
                <p className="muted small">没有阻塞和严重缺陷</p>
              ) : (
                <ul className="plain-list">
                  {risks.map((node) => (
                    <li key={node.id}>
                      <Tag tone="danger">阻塞</Tag>
                      <button type="button" className="link-button" onClick={() => onOpen(node.id)}>
                        {node.name}
                      </button>
                      <span className="muted small">
                        {' '}
                        等 {node.blockedBy.length} 个前置
                      </span>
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
              {severe.length === 0 ? (
                <p className="notice notice-ok">通过：没有未关闭的严重缺陷</p>
              ) : (
                <p className="notice notice-warn">
                  未通过：{severe.length} 个严重缺陷未关闭，提测前必须处理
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
                  {unknown.length} 个叶子节点进度未知（{unknown.map((node) => node.name).join('、')}），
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
                  <span
                    className={matches(query, node.name) ? 'report-node' : 'report-node muted'}
                  >
                    {node.name}
                  </span>
                  <span className="muted small">{node.plannedEnd ?? '未排期'}</span>
                </div>
              ))}
              {next.length === 0 ? <p className="muted small">无</p> : null}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
