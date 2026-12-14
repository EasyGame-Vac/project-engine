import { useCallback, useEffect, useState } from 'react';
import { marked } from 'marked';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import {
  addLocalDoc,
  api,
  ApiError,
  importLocalDocs,
  localDocContent,
  localInfo,
  removeLocalDoc,
  scanLocalDocs,
  type DevDoc,
  type DevDocInput,
  type LocalScanFile,
} from '../lib/api';
import { formatDateTime } from '../lib/format';
import { canWrite, matches, type PageProps } from './shared';

interface DocRow extends DevDoc {
  local: boolean;
}

export function DevDocsPage({ workspace, me, query, onQuery, onNavigate }: PageProps) {
  const projectId = workspace.service.state.project.id;
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<DocRow | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedContent, setSelectedContent] = useState<string | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [localFormOpen, setLocalFormOpen] = useState(false);
  const [localPath, setLocalPath] = useState('');
  const [localTitle, setLocalTitle] = useState('');
  const [localBusy, setLocalBusy] = useState(false);
  const [folder, setFolder] = useState('');
  const [scanBusy, setScanBusy] = useState(false);
  const [scanFiles, setScanFiles] = useState<LocalScanFile[] | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  const writable = canWrite(me.role);
  const rows = docs.filter((doc) => matches(query, doc.title, doc.url));
  const selected = docs.find((doc) => doc.id === selectedId) ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [remote, local] = await Promise.all([api.listDocs(projectId), localInfo(projectId)]);
      const remoteRows: DocRow[] = remote
        .filter((doc) => doc.kind === 'remote')
        .map((doc) => ({ ...doc, local: false }));
      const localRows: DocRow[] = local.localDocs.map((doc, index) => ({
        id: `local:${doc.path}`,
        projectId,
        title: doc.title,
        kind: 'local',
        content: '',
        url: doc.path,
        sortOrder: index,
        createdBy: '本机记录',
        createdAt: '',
        updatedAt: '',
        local: true,
      }));
      setDocs([...remoteRows, ...localRows]);
      setError(null);
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDoc = (doc: DocRow) => {
    if (selectedId === doc.id) {
      setSelectedId(null);
      setSelectedContent(null);
      return;
    }
    setSelectedId(doc.id);
    setSelectedContent(null);
    setCopied(false);
    setContentLoading(true);
    void (async () => {
      try {
        const text = doc.local
          ? await localDocContent(projectId, doc.url)
          : await api.docContent(projectId, doc.id);
        setSelectedContent(doc.local && !text ? '本地文件不存在或尚未登记' : text);
      } catch (caught) {
        setSelectedContent(`无法读取文档内容：${describe(caught)}`);
      } finally {
        setContentLoading(false);
      }
    })();
  };

  const openForm = (doc?: DocRow) => {
    if (doc?.local) return;
    setEditing(doc ?? null);
    setTitle(doc?.title ?? '');
    setContent(doc?.content ?? '');
    setError(null);
    setFormOpen(true);
  };

  const submit = () => {
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const input: DevDocInput = {
          title: title.trim(),
          kind: 'remote',
          content,
        };
        if (editing) await api.updateDoc(projectId, editing.id, input);
        else await api.createDoc(projectId, input);
        setFormOpen(false);
        await load();
      } catch (caught) {
        setError(describe(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  const remove = (doc: DocRow) => {
    if (doc.local) return;
    if (!window.confirm(`删除文档「${doc.title}」？`)) return;
    setBusy(true);
    void (async () => {
      try {
        await api.deleteDoc(projectId, doc.id);
        if (selectedId === doc.id) setSelectedId(null);
        await load();
      } catch (caught) {
        setError(describe(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  const submitLocal = () => {
    setLocalBusy(true);
    setError(null);
    void (async () => {
      try {
        await addLocalDoc(projectId, localPath.trim(), localTitle.trim());
        setLocalFormOpen(false);
        setLocalPath('');
        setLocalTitle('');
        await load();
      } catch (caught) {
        setError(describe(caught));
      } finally {
        setLocalBusy(false);
      }
    })();
  };

  const removeLocal = (doc: DocRow) => {
    if (!window.confirm(`移除本地文档记录「${doc.title}」？文件本身不会被删除。`)) return;
    setLocalBusy(true);
    void (async () => {
      try {
        await removeLocalDoc(projectId, doc.url);
        if (selectedId === doc.id) setSelectedId(null);
        await load();
      } catch (caught) {
        setError(describe(caught));
      } finally {
        setLocalBusy(false);
      }
    })();
  };

  const runScan = (importAll: boolean) => {
    setScanBusy(true);
    setError(null);
    setScanNotice(null);
    void (async () => {
      try {
        if (importAll) {
          const added = await importLocalDocs(projectId, folder.trim());
          setScanNotice(`已登记 ${added} 篇`);
          setScanFiles(null);
          await load();
        } else {
          const files = await scanLocalDocs(folder.trim());
          setScanFiles(files);
          setScanNotice(`扫描到 ${files.length} 篇 md`);
        }
      } catch (caught) {
        setError(describe(caught));
      } finally {
        setScanBusy(false);
      }
    })();
  };

  return (
    <>
      <PageHeader
        page="devdocs"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索文档标题或路径"
        actions={
          <>
            <button type="button" className="ghost" onClick={() => onNavigate('datastruct')}>
              数据结构
            </button>
            <button type="button" className="ghost" onClick={() => setLocalFormOpen(true)}>
              + 登记本地文档
            </button>
            {writable ? (
              <button type="button" className="primary" onClick={() => openForm()}>
                + 新建远端文档
              </button>
            ) : (
              <Tag tone="neutral">远端只读</Tag>
            )}
          </>
        }
      />
      <div className="page-body">
        {error ? <p className="notice notice-warn">{error}</p> : null}
        {!writable ? (
          <p className="notice notice-warn">viewer 只能查看开发文档，不能新建或修改。</p>
        ) : null}

        <p className="muted small">
          本地文档只存本机 <code>~/.rdhub/local.json</code>；登记/移除由本界面的本机通道调用 <code>rdhub local docs</code> 完成，不读写数据库。远端文档仍存数据库。
        </p>

        <section className="panel doc-folder">
          <div className="panel-head">
            <h2>本地文件夹索引</h2>
            <span className="muted small">扫描本机目录的 md，只记路径，不上传正文</span>
          </div>
          <div className="row">
            <input
              className="folder-input"
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
              placeholder="C:\\path\\to\\your-project\docs"
            />
            <button type="button" className="primary" disabled={scanBusy || folder.trim() === ''} onClick={() => runScan(true)}>
              {scanBusy ? '处理中…' : '扫描并登记'}
            </button>
            <button type="button" className="ghost" disabled={scanBusy || folder.trim() === ''} onClick={() => runScan(false)}>
              仅预览
            </button>
          </div>
          {scanNotice ? <p className="muted small">{scanNotice}</p> : null}
          {scanFiles ? (
            <ul className="doc-scan-list">
              {scanFiles.map((file) => (
                <li key={file.path}><code className="mono">{file.path}</code></li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>文档清单</h2>
            <span className="muted small">
              {loading ? '加载中…' : `共 ${rows.length} 篇`} · 本地文档记路径，远端文档存正文
            </span>
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>标题</th>
                <th>类型</th>
                <th>位置 / 摘要</th>
                <th>更新时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((doc) => (
                <tr key={doc.id}>
                  <td className="doc-title">{doc.title}</td>
                  <td>
                    <Tag tone={doc.kind === 'local' ? 'neutral' : 'accent'}>
                      {doc.kind === 'local' ? '本地' : '远端'}
                    </Tag>
                  </td>
                  <td className="muted small doc-summary">
                    {doc.kind === 'remote' ? excerpt(doc.content) : doc.url}
                  </td>
                  <td className="muted small">
                    {doc.local ? '本机记录' : formatDateTime(doc.updatedAt)}
                  </td>
                  <td>
                    <span className="row">
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => openDoc(doc)}
                      >
                        {doc.id === selectedId ? '收起' : '查看'}
                      </button>
                      {doc.local ? (
                        <button
                          type="button"
                          className="link-button text-danger"
                          disabled={localBusy}
                          onClick={() => removeLocal(doc)}
                        >
                          移除记录
                        </button>
                      ) : writable ? (
                        <>
                          <button type="button" className="link-button" onClick={() => openForm(doc)}>
                            编辑
                          </button>
                          <button
                            type="button"
                            className="link-button text-danger"
                            disabled={busy}
                            onClick={() => remove(doc)}
                          >
                            删除
                          </button>
                        </>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
              {!loading && rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted small">
                    还没有开发文档，点「新建文档」开始记录项目设计与开发过程。
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </section>

        {selected ? (
          <>
            <div className="drawer-backdrop" onClick={() => { setSelectedId(null); setSelectedContent(null); }} />
            <aside className="drawer doc-preview">
              <div className="drawer-head">
                <div className="drawer-titles">
                  <div className="drawer-kicker">
                    <Tag tone={selected.kind === 'local' ? 'neutral' : 'accent'}>
                      {selected.kind === 'local' ? '本地 md' : '远端文档'}
                    </Tag>
                    <span className="muted small">
                      {selected.local ? '本机文件记录' : `更新于 ${formatDateTime(selected.updatedAt)}`}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="关闭预览"
                  onClick={() => { setSelectedId(null); setSelectedContent(null); }}
                >
                  ×
                </button>
              </div>
              {selected.url ? (
                <div className="doc-source">
                  <span className="muted small">来源：</span>
                  <code className="mono">{selected.url}</code>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      void navigator.clipboard?.writeText(selected.url);
                      setCopied(true);
                    }}
                  >
                    {copied ? '已复制' : '复制路径'}
                  </button>
                </div>
              ) : null}
              {contentLoading ? (
                <p className="muted small">读取中…</p>
              ) : selectedContent !== null ? (
                <div
                  className="doc-markdown markdown-body"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(selectedContent) }}
                />
              ) : null}
            </aside>
          </>
        ) : null}

        {formOpen && writable ? (
          <section className="panel doc-form">
            <div className="panel-head">
              <h2>{editing ? '编辑远端文档' : '新建远端文档'}</h2>
              <button type="button" className="link-button" onClick={() => setFormOpen(false)}>
                取消
              </button>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <label className="field">
                <span>标题</span>
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="例如：战斗系统技术方案 / 2026-11 开发记录"
                  required
                />
              </label>
              <label className="field">
                <span>正文（远端文档存数据库）</span>
                <textarea
                  className="import-box"
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="写下设计、决策或开发记录…"
                  required
                />
              </label>
              <div className="row">
                <button type="submit" className="primary" disabled={busy || title.trim() === ''}>
                  {busy ? '保存中…' : '保存'}
                </button>
              </div>
            </form>
          </section>
        ) : null}

        {localFormOpen ? (
          <section className="panel doc-form">
            <div className="panel-head">
              <h2>登记本地文档</h2>
              <button type="button" className="link-button" onClick={() => setLocalFormOpen(false)}>
                取消
              </button>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submitLocal();
              }}
            >
              <label className="field">
                <span>本机文件路径</span>
                <input
                  value={localPath}
                  onChange={(event) => setLocalPath(event.target.value)}
                  placeholder="C:\\path\\to\\your-project\docs\设计.md"
                  required
                />
              </label>
              <label className="field">
                <span>标题（可选）</span>
                <input
                  value={localTitle}
                  onChange={(event) => setLocalTitle(event.target.value)}
                  placeholder="留空则取文件名"
                />
              </label>
              <p className="muted small">只登记路径到本机记录，不上传正文、不写数据库。文件必须已存在。</p>
              <div className="row">
                <button type="submit" className="primary" disabled={localBusy || localPath.trim() === ''}>
                  {localBusy ? '登记中…' : '登记'}
                </button>
              </div>
            </form>
          </section>
        ) : null}
      </div>
    </>
  );
}

function describe(caught: unknown): string {
  return caught instanceof ApiError ? `${caught.code}：${caught.message}` : String(caught);
}

function excerpt(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 80 ? `${oneLine.slice(0, 80)}…` : oneLine;
}

/** marked 渲染 md；禁用原始 HTML 防止文档内容注入脚本。 */
marked.setOptions({ gfm: true, breaks: false });

function renderMarkdown(text: string): string {
  return marked.parse(text, { async: false }) as string;
}

