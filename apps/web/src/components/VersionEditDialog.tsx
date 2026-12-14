import { useState } from 'react';
import type { NodeStatus } from '@project-engine/core';
import { STATUS_LABEL } from '../lib/format';

/** 版本自身可写字段：名称、状态和一句话版本交付。 */
export interface VersionEditValues {
  name: string;
  status: NodeStatus;
  delivery: string;
}

const STATUS_OPTIONS: NodeStatus[] = ['draft', 'not_started', 'in_progress', 'review', 'paused'];

/**
 * 编辑版本：名称、状态与一句话版本交付。
 * 版本交付只是一句对版本交付内容的描述，不关联目标/事项，也不单独跟踪完成度。
 */
export function VersionEditDialog({
  name, status, delivery, busy, error, onSubmit, onClose,
}: {
  name: string;
  status: NodeStatus;
  delivery: string;
  busy: boolean;
  error: string | null;
  onSubmit: (values: VersionEditValues) => void;
  onClose: () => void;
}) {
  const [editName, setEditName] = useState(name);
  const [editStatus, setEditStatus] = useState<NodeStatus>(status);
  const [editDelivery, setEditDelivery] = useState(delivery);

  const invalid = !editName.trim() || !editDelivery.trim();
  const statusOptions = STATUS_OPTIONS.includes(status)
    ? STATUS_OPTIONS
    : [status, ...STATUS_OPTIONS];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card modal-card-wide version-edit-modal"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (invalid) return;
          onSubmit({
            name: editName.trim(),
            status: editStatus,
            delivery: editDelivery.trim(),
          });
        }}
      >
        <div className="modal-head">
          <h2>编辑版本</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <p className="muted small">修改版本名称、状态与版本交付；状态变更会单独记入事件。</p>

        <div className="form-grid version-edit-grid">
          <label className="field">
            <span>版本名称</span>
            <input value={editName} onChange={(event) => setEditName(event.target.value)} />
          </label>
          <label className="field">
            <span>状态</span>
            <select value={editStatus} onChange={(event) => setEditStatus(event.target.value as NodeStatus)}>
              {statusOptions.map((option) => (
                <option key={option} value={option}>{STATUS_LABEL[option]}</option>
              ))}
            </select>
            {status === 'completed' ? (
              <span className="muted small">已完成状态请通过「完成」流程变更，这里只调整执行中状态。</span>
            ) : null}
          </label>
          <label className="field field-wide">
            <span>版本交付（一句话）</span>
            <input
              value={editDelivery}
              onChange={(event) => setEditDelivery(event.target.value)}
              placeholder="完成这一版，玩家能……"
            />
            <span className="muted small">一句话描述这一版交付什么；不关联目标或事项，也不单独跟踪完成度。</span>
          </label>
        </div>

        {error ? <p className="notice notice-warn">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={busy || invalid}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}
