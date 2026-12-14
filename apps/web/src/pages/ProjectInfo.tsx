import { useEffect, useState } from 'react';
import { findExpectation } from '@project-engine/core';
import { PageHeader } from '../components/PageHeader';
import { ProgressCell, Tag } from '../components/Pills';
import { formatDateTime } from '../lib/format';
import { localInfo } from '../lib/api';
import { versionView, type PageProps } from './shared';

/** 项目自身的信息页；mode=settings 时作为侧栏「项目设置」页，并提供危险操作。 */
export function ProjectInfoPage({
  workspace,
  me,
  query,
  onQuery,
  onNavigate,
  onSaveProjectInfo,
  onDeleteProject,
  onCommand,
  mode = 'info',
}: PageProps & { mode?: 'info' | 'settings' }) {
  const { service } = workspace;
  const project = service.state.project;
  const root = service.itemTree();
  const meta = root.metadata;
  const str = (key: string) => (typeof meta[key] === 'string' ? (meta[key] as string) : '');
  const linkList = (value: unknown): string[] =>
    Array.isArray(value)
      ? (value as unknown[]).filter((item): item is string => typeof item === 'string')
      : [];
  const savedLinks = linkList(meta['links']);

  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const [gitUrl, setGitUrl] = useState(str('gitUrl'));
  const [intro, setIntro] = useState(str('intro'));
  const [links, setLinks] = useState(savedLinks.join('\n'));
  const [machinePath, setMachinePath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [directionText, setDirectionText] = useState('');
  const [directionReason, setDirectionReason] = useState('');
  const direction = findExpectation(service.state, 'project', project.id);

  const submitDirection = () => {
    if (!directionText.trim()) return;
    onCommand({
      type: 'set_project_direction',
      expectation: directionText.trim(),
      reason: directionReason.trim() || undefined,
    });
    setDirectionText('');
    setDirectionReason('');
  };

  const syncForm = () => {
    setName(project.name);
    setGitUrl(str('gitUrl'));
    setIntro(str('intro'));
    setLinks(linkList(meta['links']).join('\n'));
  };

  useEffect(() => {
    syncForm();
    setEditing(false);
    setNotice(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, project.revision]);

  useEffect(() => {
    let active = true;
    void localInfo(project.id).then((info) => {
      if (active) setMachinePath(info.localPath);
    });
    return () => { active = false; };
  }, [project.id]);

  const startEdit = () => {
    syncForm();
    setError(null);
    setNotice(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    syncForm();
    setError(null);
    setNotice(null);
    setEditing(false);
  };

  const summary = service.summary();
  const version = versionView(workspace);
  const statuses = Object.entries(summary.statusCounts).filter(([, count]) => count > 0);

  return (
    <>
      <PageHeader
        page={mode === 'settings' ? 'projectSettings' : 'project'}
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索页面"
        leading={
          <button type="button" className="ghost" onClick={() => onNavigate('overview')}>
            ← 返回
          </button>
        }
        actions={
          editing ? (
            <button type="button" className="ghost" onClick={cancelEdit}>
              退出编辑
            </button>
          ) : (
            <button type="button" className="primary" onClick={startEdit}>
              编辑项目信息
            </button>
          )
        }
      />
      <div className="page-body">
        <section className="panel info-hero">
          <div className="info-hero-title">
            <h2>{project.name}</h2>
            <Tag tone="accent">rev.{project.revision}</Tag>
            {editing ? <Tag tone="warn">编辑中</Tag> : null}
          </div>
          {intro && !editing ? <p className="muted">{intro}</p> : null}
        </section>

        {notice && !editing ? <p className="notice notice-ok">{notice}</p> : null}

        {editing ? (
          <section className="panel">
            <div className="panel-head"><h2>编辑项目信息</h2></div>
            <form
              className="info-form"
              onSubmit={(event) => {
                event.preventDefault();
                setSaving(true);
                setError(null);
                void (async () => {
                  try {
                    await onSaveProjectInfo({
                      name: name.trim(),
                      gitUrl: gitUrl.trim(),
                      intro: intro.trim(),
                      links: links.split('\n').map((line) => line.trim()).filter(Boolean),
                    });
                    setNotice('项目信息已保存');
                    setEditing(false);
                  } catch (caught) {
                    setError(caught instanceof Error ? caught.message : String(caught));
                  } finally {
                    setSaving(false);
                  }
                })();
              }}
            >
              <div className="form-grid">
                <label className="field">
                  <span>项目名称</span>
                  <input value={name} onChange={(event) => setName(event.target.value)} required />
                </label>
                <label className="field">
                  <span>Git 地址</span>
                  <input
                    value={gitUrl}
                    onChange={(event) => setGitUrl(event.target.value)}
                    placeholder="https://..."
                  />
                </label>
              </div>
              <label className="field">
                <span>项目介绍</span>
                <textarea
                  rows={3}
                  value={intro}
                  onChange={(event) => setIntro(event.target.value)}
                  placeholder="这个项目是干什么的"
                />
              </label>
              <label className="field">
                <span>相关链接（每行一个）</span>
                <textarea rows={3} value={links} onChange={(event) => setLinks(event.target.value)} />
              </label>
              {error ? <p className="notice notice-warn">{error}</p> : null}
              <div className="row">
                <button type="submit" className="primary" disabled={saving}>
                  {saving ? '保存中…' : '保存'}
                </button>
                <button type="button" onClick={cancelEdit} disabled={saving}>
                  取消
                </button>
              </div>
            </form>
          </section>
        ) : (
          <>
            <div className="stat-grid">
              <div className="stat-card stat-neutral">
                <span className="stat-label">节点总数</span>
                <span className="stat-value">{summary.nodeCount}</span>
                <span className="stat-hint">其中叶子 {summary.leafCount}</span>
              </div>
              <div className="stat-card stat-accent">
                <span className="stat-label">当前版本</span>
                <span className="stat-value stat-value-text">{version.name}</span>
                <span className="stat-hint"><ProgressCell progress={version.progress} /></span>
              </div>
              <div className="stat-card stat-ok">
                <span className="stat-label">已完成节点</span>
                <span className="stat-value">{summary.statusCounts.completed}</span>
                <span className="stat-hint">进行中 {summary.statusCounts.in_progress}</span>
              </div>
              <div className="stat-card stat-warn">
                <span className="stat-label">未开始节点</span>
                <span className="stat-value">{summary.statusCounts.not_started}</span>
                <span className="stat-hint">未知进度 {summary.unknownLeafCount}</span>
              </div>
            </div>

            <div className="info-grid">
              <section className="panel">
                <div className="panel-head"><h2>基本信息</h2></div>
                <dl className="kv">
                  <div>
                    <dt>Git 地址</dt>
                    <dd>
                      {gitUrl ? (
                        <a href={gitUrl} target="_blank" rel="noreferrer" className="link-button">
                          {gitUrl}
                        </a>
                      ) : (
                        <span className="muted">未填写</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>本地路径（本机记录）</dt>
                    <dd>
                      {machinePath ? (
                        <code>{machinePath}</code>
                      ) : (
                        <span className="muted">未设置 · 用 rdhub local path 设置</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>根节点 ID</dt>
                    <dd><code>{project.rootId}</code></dd>
                  </div>
                  <div>
                    <dt>创建时间</dt>
                    <dd>{formatDateTime(project.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>最后更新</dt>
                    <dd>{formatDateTime(project.updatedAt)}</dd>
                  </div>
                </dl>
              </section>

              <section className="panel">
                <div className="panel-head"><h2>状态分布</h2></div>
                <ul className="info-status">
                  {statuses.length === 0 ? (
                    <li className="muted small">无节点</li>
                  ) : (
                    statuses.map(([status, count]) => (
                      <li key={status}>
                        <Tag tone="neutral">{status}</Tag>
                        <span className="muted small">{count} 个节点</span>
                      </li>
                    ))
                  )}
                </ul>
                <div className="panel-head"><h2>相关链接</h2></div>
                {savedLinks.length === 0 ? (
                  <p className="muted small">还没有登记相关链接</p>
                ) : (
                  <ul className="info-links">
                    {savedLinks.map((link) => (
                      <li key={link}>
                        {/^https?:\/\//.test(link) ? (
                          <a href={link} target="_blank" rel="noreferrer" className="link-button">{link}</a>
                        ) : (
                          <code>{link}</code>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </>
        )}

        <section className="panel">
          <div className="panel-head">
            <h2>项目方向</h2>
            <Tag tone={direction ? 'accent' : 'neutral'}>{direction ? '已定义' : '待定义'}</Tag>
          </div>
          <p className="version-expectation">{direction?.current ?? '（尚未定义项目方向）'}</p>
          {direction?.history.length ? (
            <details className="version-expect-history">
              <summary>历史修订 {direction.history.length} 条</summary>
              {direction.history.map((entry, index) => (
                <p key={index} className="muted small">
                  {formatDateTime(entry.changedAt)} · {entry.text}
                  {entry.reason ? ` · 依据：${entry.reason}` : ''}
                </p>
              ))}
            </details>
          ) : null}
          {mode === 'settings' ? (
            <details className="version-expect-editor">
              <summary>修订方向</summary>
              <label className="field">
                <span>新的方向</span>
                <textarea rows={3} value={directionText} onChange={(event) => setDirectionText(event.target.value)} />
              </label>
              <label className="field">
                <span>修订原因</span>
                <input value={directionReason} onChange={(event) => setDirectionReason(event.target.value)} />
              </label>
              <button type="button" disabled={!directionText.trim()} onClick={submitDirection}>保存方向</button>
            </details>
          ) : null}
        </section>

        {mode === 'settings' ? (
          <section className="panel danger-zone">
            <div className="panel-head"><h2>危险操作</h2></div>
            <p className="muted small">
              删除项目会连同全部节点、目标、推进记录、预期与事件一起物理删除，无法撤销。
              请输入项目名 <code>{project.name}</code> 以确认。
            </p>
            {me.role !== 'owner' ? (
              <p className="notice notice-warn">只有 owner 可以删除项目。</p>
            ) : (
              <>
                <input
                  className="danger-input"
                  value={deleteConfirm}
                  onChange={(event) => setDeleteConfirm(event.target.value)}
                  placeholder="输入项目名确认"
                  aria-label="输入项目名确认删除"
                />
                {deleteError ? <p className="notice notice-warn">{deleteError}</p> : null}
                <button
                  type="button"
                  className="danger-button"
                  disabled={deleting || deleteConfirm.trim() !== project.name}
                  onClick={() => {
                    setDeleting(true);
                    setDeleteError(null);
                    void onDeleteProject(project.id, project.name)
                      .catch((caught) => {
                        setDeleteError(caught instanceof Error ? caught.message : String(caught));
                      })
                      .finally(() => setDeleting(false));
                  }}
                >
                  {deleting ? '删除中…' : '删除项目'}
                </button>
              </>
            )}
          </section>
        ) : null}
      </div>
    </>
  );
}
