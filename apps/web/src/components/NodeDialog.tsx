import { useState } from 'react';

export interface DialogField {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'date' | 'select' | 'textarea' | 'tags' | 'multi';
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  required?: boolean;
  initial?: string;
  hint?: string;
}

/**
 * 通用的节点表单弹窗。
 * 页面只声明字段，提交时拿到 `Record<string,string>`；校验与命令构造留在页面/App。
 */
export function NodeDialog({
  title,
  description,
  fields,
  submitLabel,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  title: string;
  description?: string;
  fields: readonly DialogField[];
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (values: Record<string, string>) => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const field of fields) initial[field.key] = field.initial ?? '';
    return initial;
  });

  const set = (key: string, value: string) =>
    setValues((current) => ({ ...current, [key]: value }));

  const selected = (key: string): string[] =>
    (values[key] ?? '').split(',').filter((item) => item.length > 0);

  const toggle = (key: string, value: string) => {
    const current = selected(key);
    const next = current.includes(value)
      ? current.filter((item) => item !== value)
      : [...current, value];
    set(key, next.join(','));
  };

  const missing = fields.some(
    (field) => field.required === true && (values[field.key] ?? '').trim().length === 0,
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card modal-card-wide"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          if (missing) return;
          onSubmit(values);
        }}
      >
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        {description ? <p className="muted small">{description}</p> : null}

        <div className="form-grid">
          {fields.map((field) => (
            <label
              key={field.key}
              className={`field ${field.type === 'textarea' ? 'field-wide' : ''}`}
            >
              <span>
                {field.label}
                {field.required ? <em className="required">必填</em> : null}
              </span>
              {field.type === 'multi' ? (
                <div className="multi-options">
                  {field.options?.map((option) => {
                    const checked = selected(field.key).includes(option.value);
                    return (
                      <label key={option.value} className="multi-option">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggle(field.key, option.value)}
                        />
                        <span>{option.label}</span>
                      </label>
                    );
                  })}
                  {!field.options?.length ? <span className="muted small">暂无可选项</span> : null}
                </div>
              ) : field.type === 'select' ? (
                <select
                  value={values[field.key] ?? ''}
                  onChange={(event) => set(field.key, event.target.value)}
                >
                  <option value="">请选择…</option>
                  {field.options?.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : field.type === 'textarea' ? (
                <textarea
                  rows={3}
                  value={values[field.key] ?? ''}
                  placeholder={field.placeholder}
                  onChange={(event) => set(field.key, event.target.value)}
                />
              ) : field.type === 'tags' ? (
                <>
                  <input
                    type="text"
                    list={`tags-${field.key}`}
                    value={values[field.key] ?? ''}
                    placeholder={field.placeholder}
                    onChange={(event) => set(field.key, event.target.value)}
                  />
                  <datalist id={`tags-${field.key}`}>
                    {field.options?.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </datalist>
                </>
              ) : (
                <input
                  type={field.type ?? 'text'}
                  value={values[field.key] ?? ''}
                  placeholder={field.placeholder}
                  onChange={(event) => set(field.key, event.target.value)}
                />
              )}
              {field.hint ? <span className="field-hint">{field.hint}</span> : null}
            </label>
          ))}
        </div>

        {error ? <p className="notice notice-warn">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy || missing}>
            {busy ? '提交中…' : submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
