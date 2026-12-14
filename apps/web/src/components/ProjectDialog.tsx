import { useState } from 'react';

/** 新建/重命名项目共用的小弹窗。 */
export function ProjectDialog({
  title,
  description,
  initialName = '',
  submitLabel,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  title: string;
  description?: string;
  initialName?: string;
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initialName);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit(name.trim());
        }}
      >
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        {description ? <p className="muted small">{description}</p> : null}
        <label className="field">
          <span>项目名称</span>
          <input value={name} onChange={(event) => setName(event.target.value)} autoFocus />
        </label>
        {error ? <p className="notice notice-warn">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy || name.trim().length === 0}>
            {busy ? '提交中…' : submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
