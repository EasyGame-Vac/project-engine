import { useState } from 'react';
import type { Command, ItemReadModel, SystemReadModel } from '@project-engine/core';
import type { NodePatch } from '../pages/shared';
import { formatDateTime, typeLabel } from '../lib/format';
import { DetailBar } from './DetailBar';
import { NodeDialog } from './NodeDialog';
import { Tag } from './Pills';

export function Drawer({
  node,
  isRoot,
  allNodes,
  systems,
  onCommand,
  onUpdateNode,
  onClose,
}: {
  node: ItemReadModel;
  isRoot: boolean;
  allNodes: readonly ItemReadModel[];
  systems: readonly SystemReadModel[];
  onCommand: (command: Command) => void;
  onUpdateNode: (nodeId: string, patch: NodePatch) => Promise<void>;
  onClose: () => void;
}) {
  const [prerequisite, setPrerequisite] = useState('');
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [noteText, setNoteText] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const docLinks: { url: string; title?: string }[] = Array.isArray(node.metadata['docLinks'])
    ? (node.metadata['docLinks'] as { url: string; title?: string }[]).filter(
        (doc) => typeof doc?.url === 'string' && doc.url,
      )
    : [];
  interface ProgressNote {
    text: string;
    createdAt: string;
  }
  const notes: ProgressNote[] = Array.isArray(node.metadata['progressNotes'])
    ? (node.metadata['progressNotes'] as ProgressNote[]).filter(
        (note) => typeof note?.text === 'string' && note.text,
      )
    : [];
  const linkedSystems = node.systemIds
    .map((id) => systems.find((item) => item.id === id)?.name ?? id)
    .filter((name) => name.length > 0);
  const systemOptions = systems
    .filter((item) => item.id !== node.id)
    .map((item) => ({ value: item.id, label: item.name }));
  const priority = typeof node.metadata['priority'] === 'string' ? String(node.metadata['priority']) : '';
  const owner = node.owner ?? '';
  const plans = [node.plannedStart, node.plannedEnd].filter(Boolean).join(' → ');
  const docKind = (url: string): string | null => {
    if (url.startsWith('repo://')) return '仓库文件';
    if (/feishu\.cn\/(docx|docs|wiki)\//.test(url)) return '飞书文档';
    if (/feishu\.cn\/(sheets|base)\//.test(url)) return '飞书表格';
    return null;
  };
  const isDefect = node.type === 'defect';
  const nameOf = (id: string) => allNodes.find((item) => item.id === id)?.name ?? id;
  const candidates = allNodes.filter(
    (candidate) =>
      candidate.id !== node.id &&
      !node.blockedBy.some((reason) => reason.prerequisiteId === candidate.id) &&
      candidate.status !== 'cancelled',
  );
  return (
    <section className="node-detail">
      <DetailBar
        onBack={onClose}
        kind={typeLabel(node.type)}
        context={priority || null}
        actions={
          <>
            <Tag tone="neutral">rev.{node.version}</Tag>
            <button type="button" className="primary" onClick={() => setEditDialogOpen(true)}>
              编辑事项
            </button>
          </>
        }
      />

      <div className="node-detail-body">

      <div className="node-detail-titlebar">
        <h1>{node.name}</h1>
        <p>
          {typeLabel(node.type)}
          {priority ? ` · ${priority}` : ''}
          {owner ? ` · ${owner}` : ''}
          {plans ? ` · ${plans}` : ''}
          {isDefect && typeof node.metadata['bugId'] === 'string'
            ? ` · ${String(node.metadata['bugId'])}`
            : ''}
        </p>
      </div>

      <section className="detail-top-card">
        <div className="detail-intro">
          <div className="detail-card-title">事项介绍</div>
          <p className="detail-goal">{node.goal || '（未填写目标）'}</p>
          <div className="drawer-status">
            {node.blockedBy.length > 0 ? <Tag tone="danger">被阻塞</Tag> : null}
          </div>
          <dl className="kv">
            <div>
              <dt>创建</dt>
              <dd>{formatDateTime(node.createdAt)}</dd>
            </div>
            <div>
              <dt>更新</dt>
              <dd>{formatDateTime(node.updatedAt)}</dd>
            </div>
          </dl>
        </div>

        <div className="detail-side">
          <div className="detail-block">
            <div className="detail-card-title">从属系统</div>
            {linkedSystems.length > 0 ? (
              <div className="detail-chips">
                {linkedSystems.map((name) => (
                  <Tag key={name} tone="accent">{name}</Tag>
                ))}
              </div>
            ) : (
              <p className="muted small">未关联系统</p>
            )}
            <p className="muted small">添加或移除请在「编辑事项」中操作。</p>
          </div>

          <div className="detail-block">
            <div className="detail-card-title">关联文档</div>
            {docLinks.length > 0 ? (
              <ul className="doc-links">
                {docLinks.map((doc) => (
                  <li key={doc.url}>
                    {docKind(doc.url) ? <Tag tone="neutral">{docKind(doc.url)}</Tag> : null}
                    {doc.url.startsWith('repo://') ? (
                      <span className="mono" title="在仓库主机执行 rdhub local resolve 解析">
                        {doc.title || doc.url}
                      </span>
                    ) : (
                      <a href={doc.url} target="_blank" rel="noreferrer">
                        {doc.title || doc.url}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">还没有关联文档</p>
            )}
            <p className="muted small">添加或移除请在「编辑事项」中操作。</p>
          </div>
        </div>
      </section>

      <div className="node-detail-grid">
      <section className="drawer-section section-notes">
        <h3>推进记录</h3>
        {notes.length > 0 ? (
          <ul className="note-list">
            {notes.map((note, index) => (
              <li key={`${note.createdAt}-${index}`}>
                <span className="note-text">{note.text}</span>
                <span className="muted small">{formatDateTime(note.createdAt)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">还没有推进记录。每次推进都可以记一条，方便回头看。</p>
        )}
        <form
          className="note-form"
          onSubmit={(event) => {
            event.preventDefault();
            const text = noteText.trim();
            if (!text) return;
            setNoteBusy(true);
            setNoteError(null);
            void onUpdateNode(node.id, {
              metadata: {
                ...node.metadata,
                progressNotes: [...notes, { text, createdAt: new Date().toISOString() }],
              },
            })
              .then(() => setNoteText(''))
              .catch((caught: unknown) =>
                setNoteError(caught instanceof Error ? caught.message : String(caught)),
              )
              .finally(() => setNoteBusy(false));
          }}
        >
          <textarea
            rows={2}
            value={noteText}
            onChange={(event) => setNoteText(event.target.value)}
            placeholder="记一条推进：做了什么、决定了什么、下一步是什么"
          />
          <button type="submit" className="primary" disabled={noteBusy || noteText.trim() === ''}>
            {noteBusy ? '记录中…' : '添加推进记录'}
          </button>
        </form>
        {noteError ? <p className="notice notice-warn">{noteError}</p> : null}
      </section>

      <section className="drawer-section section-deps">
        <h3>前置依赖</h3>
        {node.blockedBy.length === 0 ? (
          <p className="muted small">没有阻塞</p>
        ) : (
          <ul className="dep-list">
            {node.blockedBy.map((reason) => (
              <li key={`${reason.prerequisiteId}-${reason.type}`}>
                <Tag tone="danger">阻塞</Tag>
                <span className="dep-name">{nameOf(reason.prerequisiteId)}</span>
                <span className="muted small">
                  {reason.type === 'prerequisite_incomplete'
                    ? '未完成'
                    : reason.type === 'prerequisite_cancelled'
                      ? '已取消'
                      : '不存在'}
                  {reason.rootCauseId && reason.rootCauseId !== reason.prerequisiteId
                    ? `（根因：${nameOf(reason.rootCauseId)}）`
                    : ''}
                </span>
                <button
                  type="button"
                  className="link-button"
                  onClick={() =>
                    onCommand({
                      type: 'remove_dependency',
                      prerequisiteId: reason.prerequisiteId,
                      dependentId: node.id,
                    })
                  }
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="row">
          <select value={prerequisite} onChange={(event) => setPrerequisite(event.target.value)}>
            <option value="">选择前置节点…</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={prerequisite === ''}
            onClick={() => {
              if (!prerequisite) return;
              onCommand({
                type: 'add_dependency',
                prerequisiteId: prerequisite,
                dependentId: node.id,
              });
              setPrerequisite('');
            }}
          >
            添加依赖
          </button>
        </div>
      </section>

      </div>
      </div>

      {editDialogOpen ? (
        <NodeDialog
          title="编辑事项"
          description={isRoot ? '根节点名称与项目名同步，请在项目菜单里重命名。' : undefined}
          fields={[
            ...(isRoot
              ? []
              : [{ key: 'name', label: '事项名称', initial: node.name, required: true }]),
            {
              key: 'goal',
              label: '目标',
              type: 'textarea',
              initial: node.goal,
              placeholder: '这个节点要交付什么',
            },
            ...(isRoot || node.type === 'system' || node.type === 'version'
              ? []
              : [
                  {
                    key: 'systems',
                    label: '从属系统',
                    type: 'multi' as const,
                    options: systemOptions,
                    initial: node.systemIds.join(','),
                    hint: '勾选该事项归属的系统；系统不是父节点。',
                  },
                ]),
            {
              key: 'docLinks',
              label: '关联文档',
              type: 'textarea',
              initial: docLinks
                .map((doc) => (doc.title ? `${doc.title}|${doc.url}` : doc.url))
                .join('\n'),
              placeholder: '每行一条：标题|链接',
              hint: '每行一条，标题可省略；保存后更新事项的关联文档列表。',
            },
          ]}
          submitLabel="保存修改"
          busy={saving}
          error={editError}
          onClose={() => {
            setEditDialogOpen(false);
            setEditError(null);
          }}
          onSubmit={(values) => {
            setSaving(true);
            setEditError(null);
            const parsedDocs = (values.docLinks ?? '')
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line) => {
                const parts = line.split('|');
                const title = (parts[0] ?? '').trim();
                const url = parts.slice(1).join('|').trim();
                return url ? { url, title } : { url: line };
              });
            const canEditSystems =
              !isRoot && node.type !== 'system' && node.type !== 'version';
            const desired = new Set(
              canEditSystems
                ? (values.systems ?? '').split(',').map((id) => id.trim()).filter(Boolean)
                : node.systemIds,
            );
            const current = new Set(node.systemIds);
            void (async () => {
              await onUpdateNode(node.id, {
                ...(isRoot ? {} : { name: values.name?.trim() ?? '' }),
                goal: values.goal?.trim() ?? '',
                metadata: { ...node.metadata, docLinks: parsedDocs },
              });
              if (canEditSystems) {
                for (const id of current) {
                  if (!desired.has(id)) {
                    onCommand({ type: 'unlink_system', nodeId: node.id, systemId: id });
                  }
                }
                for (const id of desired) {
                  if (!current.has(id)) {
                    onCommand({ type: 'link_system', nodeId: node.id, systemId: id });
                  }
                }
              }
              setEditDialogOpen(false);
            })()
              .catch((caught: unknown) =>
                setEditError(caught instanceof Error ? caught.message : String(caught)),
              )
              .finally(() => setSaving(false));
          }}
        />
      ) : null}
    </section>
  );
}
