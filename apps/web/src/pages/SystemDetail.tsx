import { useMemo, useState } from 'react';
import { listGoals } from '@project-engine/core';
import { EntityLink } from '../components/EntityLink';
import { DetailBar } from '../components/DetailBar';
import { NodeDialog, type DialogField } from '../components/NodeDialog';
import { StatusPill, Tag } from '../components/Pills';
import { canWrite, type PageProps } from './shared';

const pct = (value: number | null) => (value === null ? null : Math.round(value * 100));

/** 系统详情：一个系统的说明、关联事项、系统关系与进度。 */
export function SystemDetailPage({
  workspace,
  me,
  onCommand,
  onNavigate,
  onBack,
  onOpenSystem,
  selectedNodeId,
}: PageProps) {
  const state = workspace.service.state;
  // readModel().systems 会过滤 cancelled；详情要能查看已取消但仍在库里的系统，
  // 因此从原始 state 取实体，再用 systemReadModel 拿派生数据。
  const system = useMemo(() => {
    const raw = selectedNodeId ? state.systems[selectedNodeId] : undefined;
    if (!raw || raw.deletedAt !== null) return null;
    try {
      return workspace.service.systemReadModel(raw.id);
    } catch {
      return null;
    }
  }, [workspace, state, selectedNodeId]);
  const writable = canWrite(me.role);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const items = (system?.itemIds ?? [])
    .map((id) => state.items[id])
    .filter((item): item is NonNullable<typeof item> => !!item && item.deletedAt === null);
  const goals = useMemo(
    () => listGoals(state).filter((goal) => goal.systemId === selectedNodeId && goal.status !== 'cancelled'),
    [state, selectedNodeId],
  );

  const editFields: DialogField[] = system
    ? [
        { key: 'name', label: '系统名称', required: true, initial: system.name },
        { key: 'goal', label: '系统说明', type: 'textarea', initial: system.description },
      ]
    : [];

  const submitEdit = (values: Record<string, string>) => {
    if (!system) return;
    setBusy(true);
    setError(null);
    try {
      onCommand({
        type: 'update_node',
        nodeId: system.id,
        patch: {
          name: values['name']?.trim() || system.name,
          goal: values['goal']?.trim() || system.description,
        },
      });
      setEditing(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  if (!system) {
    return (
      <div className="page-body">
        <DetailBar onBack={onBack} kind="系统" />
        <div className="panel">系统不存在或已被移除。</div>
      </div>
    );
  }

  const linkProps = { state, onNavigate, onOpenSystem };
  const value = pct(system.progress.value);

  return (
    <>
      <div className="page-body">
        <DetailBar onBack={onBack} kind="系统" />
        <div className="panel goal-detail-head">
          <div className="goal-detail-title">
            <div>
              <h2>{system.name}</h2>
              <p>{system.description || '（未填写系统说明）'}</p>
            </div>
            <div className="goal-detail-tags">
              <Tag tone="neutral">系统 / 模块</Tag>
              <StatusPill status={system.status} />
            </div>
          </div>
          <div className="goal-detail-meta">
            <span>进度：<b>{value === null ? '未知' : `${value}%`}</b></span>
            <span>关联事项：<b>{items.length}</b></span>
            <span>关联目标：<b>{goals.length}</b></span>
            <span>系统关系：<b>{system.relations.length}</b></span>
            <span>创建时间：{system.createdAt}</span>
          </div>
          <div className="bar bar-lg">
            <div className="bar-fill" style={{ width: `${value ?? 0}%` }} />
          </div>
          {error ? <p className="text-danger small">{error}</p> : null}
          {writable ? (
            <div className="goal-detail-actions">
              <button type="button" onClick={() => { setError(null); setEditing(true); }}>编辑系统</button>
            </div>
          ) : null}
        </div>

        <div className="panel">
          <div className="evo-card-head"><b>关联事项</b><span className="muted small">{items.length} 个</span></div>
          {items.length > 0 ? (
            <table className="data-table">
              <thead><tr><th>事项</th><th>状态</th><th>优先级</th></tr></thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td><EntityLink {...linkProps} id={item.id} label={item.name} /></td>
                    <td><StatusPill status={item.status} /></td>
                    <td>{typeof item.metadata['priority'] === 'string' ? item.metadata['priority'] : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted small">该系统暂无关联事项。</p>
          )}
        </div>

        <div className="panel">
          <div className="evo-card-head"><b>关联目标</b><span className="muted small">{goals.length} 个</span></div>
          {goals.length > 0 ? (
            <div className="doc-links">
              {goals.map((goal) => (
                <span key={goal.id}><EntityLink {...linkProps} id={goal.id} label={goal.name} /></span>
              ))}
            </div>
          ) : (
            <p className="muted small">该系统暂无关联目标。</p>
          )}
        </div>

        <div className="panel">
          <div className="evo-card-head"><b>系统关系</b><span className="muted small">{system.relations.length} 条</span></div>
          {system.relations.length > 0 ? (
            <div className="doc-links">
              {system.relations.map((relation, index) => {
                const otherId = relation.fromSystemId === system.id ? relation.toSystemId : relation.fromSystemId;
                return (
                  <span key={`${otherId}-${index}`}>
                    <EntityLink {...linkProps} id={otherId} />
                  </span>
                );
              })}
            </div>
          ) : (
            <p className="muted small">该系统暂无平级关系。</p>
          )}
        </div>
      </div>

      {editing && system ? (
        <NodeDialog
          title="编辑系统"
          description="系统说明只描述组织维度，不写业务规则。"
          fields={editFields}
          submitLabel="保存"
          busy={busy}
          error={error}
          onSubmit={submitEdit}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}
