import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  FilterCondition,
  FilterField,
  FilterKind,
  FilterLogic,
  FilterOp,
  FilterOption,
  ValueMode,
} from '../lib/filters';
import {
  FILTER_FIELDS,
  FILTER_OPS,
  defaultOp,
  fieldDef,
  isUsable,
  newCondition,
  normalizeCondition,
  valuesOf,
  valueMode,
} from '../lib/filters';
import { Icon } from './Icon';

const KIND_GROUPS: ReadonlyArray<{ kind: FilterKind; label: string }> = [
  { kind: 'enum', label: '枚举（多选）' },
  { kind: 'text', label: '文本' },
  { kind: 'number', label: '数值' },
  { kind: 'date', label: '日期' },
  { kind: 'bool', label: '派生状态' },
];

/**
 * 多选下拉：参考 Ant Design / Mantine 的常见模式——可删除的已选标签、下拉内搜索、
 * 勾选高亮、限高滚动、全选/清空、空间不足向上弹出，点外部或 Esc 关闭。
 */
function MultiValuePicker({
  options,
  selected,
  onChange,
}: {
  options: readonly FilterOption[];
  selected: readonly string[];
  onChange: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [position, setPosition] = useState<{
    left: number;
    width: number;
    top?: number;
    bottom?: number;
  } | null>(null);

  const labels = selected.map((value) => options.find((option) => option.value === value)?.label ?? value);
  const needle = search.trim().toLowerCase();
  const visible = needle
    ? options.filter((option) =>
        option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
      )
    : options;

  const toggle = (value: string) =>
    onChange(
      selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value],
    );

  // 面板是 portal，首次渲染时 position 才就绪，拿到 ref 后再聚焦搜索框。
  useEffect(() => {
    if (open && position) searchRef.current?.focus();
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    // 下方空间不足时翻到上方，和主流组件库的 flip 行为一致。
    const spaceBelow = window.innerHeight - rect.bottom;
    const flip = spaceBelow < 220 && rect.top > spaceBelow;
    setPosition({
      left: rect.left,
      width: rect.width,
      ...(flip
        ? { bottom: window.innerHeight - rect.top + 4 }
        : { top: rect.bottom + 4 }),
    });

    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!trigger.contains(target) && !panelRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onScroll = (event: Event) => {
      if (!panelRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const moveFocus = (button: HTMLButtonElement, delta: number) => {
    const list = button.parentElement?.querySelectorAll<HTMLButtonElement>('.multi-picker-option');
    if (!list || list.length === 0) return;
    const index = Array.from(list).indexOf(button);
    list.item((index + delta + list.length) % list.length)?.focus();
  };

  return (
    <div className="multi-picker">
      <button
        type="button"
        ref={triggerRef}
        className="multi-picker-trigger"
        onClick={() => setOpen((current) => !current)}
      >
        {labels.length === 0 ? (
          <span className="muted">请选择…</span>
        ) : (
          <span className="multi-picker-values">
            {labels.slice(0, 2).map((label) => (
              <span className="picker-pill" key={label}>{label}</span>
            ))}
            {labels.length > 2 ? <span className="picker-more">+{labels.length - 2}</span> : null}
          </span>
        )}
        <Icon name="chevron-down" size={12} />
      </button>
      {selected.length > 0 ? (
        <button
          type="button"
          className="multi-picker-clear"
          aria-label="清空所选"
          title="清空所选"
          onClick={() => onChange([])}
        >
          <Icon name="close" size={11} />
        </button>
      ) : null}
      {open && position
        ? createPortal(
            <div
              ref={panelRef}
              className="multi-picker-panel"
              style={{
                left: position.left,
                minWidth: Math.max(position.width, 260),
                ...(position.top !== undefined ? { top: position.top } : { bottom: position.bottom }),
              }}
            >
              <div className="multi-picker-search">
                <Icon name="search" size={13} />
                <input
                  ref={searchRef}
                  aria-label="搜索选项"
                  value={search}
                  placeholder="搜索选项"
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      panelRef.current?.querySelector<HTMLButtonElement>('.multi-picker-option')?.focus();
                    }
                  }}
                />
              </div>
              <div className="multi-picker-options">
                {visible.length === 0 ? (
                  <p className="muted small multi-picker-empty">无匹配项</p>
                ) : (
                  visible.map((option) => {
                    const checked = selected.includes(option.value);
                    return (
                      <button
                        type="button"
                        key={option.value}
                        className={`multi-picker-option${checked ? ' is-selected' : ''}`}
                        onClick={() => toggle(option.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                            event.preventDefault();
                            moveFocus(event.currentTarget, event.key === 'ArrowDown' ? 1 : -1);
                          }
                        }}
                      >
                        <span className="picker-check">{checked ? <Icon name="check" size={12} /> : null}</span>
                        <span className="picker-label">{option.label}</span>
                      </button>
                    );
                  })
                )}
              </div>
              <div className="multi-picker-footer">
                <span className="muted small">已选 {selected.length} / {options.length}</span>
                <span className="multi-picker-footer-actions">
                  <button type="button" className="link-button" onClick={() => onChange(visible.map((option) => option.value))}>
                    全选
                  </button>
                  <button type="button" className="link-button" onClick={() => onChange([])}>
                    清空
                  </button>
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/**
 * 高级筛选弹窗：先编辑草稿，点「应用」才回写页面。
 * 每行 = 字段 + 运算符 + 值；顶部可切换「满足全部 / 满足任一」。
 */
export function FilterDialog({
  conditions,
  options,
  logic,
  onApply,
  onClose,
}: {
  conditions: readonly FilterCondition[];
  options: Record<FilterField, readonly FilterOption[]>;
  logic: FilterLogic;
  onApply: (conditions: FilterCondition[], logic: FilterLogic) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<FilterCondition[]>(() =>
    conditions.map((item) => normalizeCondition(item)),
  );
  const [draftLogic, setDraftLogic] = useState<FilterLogic>(logic);

  const update = (id: string, patch: Partial<FilterCondition>) =>
    setDraft((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));

  const remove = (id: string) => setDraft((current) => current.filter((item) => item.id !== id));

  const changeField = (id: string, field: FilterField) =>
    update(id, {
      field,
      op: defaultOp(field),
      value: fieldDef(field).kind === 'enum' ? [] : '',
      upper: undefined,
    });

  const changeOp = (id: string, op: FilterOp) =>
    setDraft((current) =>
      current.map((item) => {
        if (item.id !== id) return item;
        const mode: ValueMode = valueMode(op);
        return {
          ...item,
          op,
          value: mode === 'multi' ? valuesOf(item) : typeof item.value === 'string' ? item.value : valuesOf(item)[0] ?? '',
          upper: mode === 'range' ? item.upper ?? '' : undefined,
        };
      }),
    );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card modal-card-wide filter-dialog"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <h2>筛选条件</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="filter-logic-bar">
          <span className="muted small">满足</span>
          <select
            aria-label="条件逻辑"
            value={draftLogic}
            onChange={(event) => setDraftLogic(event.target.value as FilterLogic)}
          >
            <option value="and">全部条件</option>
            <option value="or">任一条件</option>
          </select>
          <span className="muted small">（未填写值的条件会被忽略；与顶部搜索框叠加生效）</span>
        </div>

        <div className="filter-condition-list">
          {draft.length === 0 ? (
            <p className="muted small filter-condition-empty">暂无条件，点击下方「＋ 添加条件」开始。</p>
          ) : null}
          {draft.map((condition) => {
            const def = fieldDef(condition.field);
            const mode: ValueMode = valueMode(condition.op);
            const values = valuesOf(condition);
            return (
              <div className="filter-condition" key={condition.id}>
                <select
                  aria-label="筛选字段"
                  value={condition.field}
                  onChange={(event) => changeField(condition.id, event.target.value as FilterField)}
                >
                  {KIND_GROUPS.map((group) => (
                    <optgroup key={group.kind} label={group.label}>
                      {FILTER_FIELDS.filter((field) => field.kind === group.kind).map((field) => (
                        <option key={field.value} value={field.value}>{field.label}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <select
                  aria-label="筛选方式"
                  value={condition.op}
                  onChange={(event) => changeOp(condition.id, event.target.value as FilterOp)}
                >
                  {FILTER_OPS[def.kind].map((op) => (
                    <option key={op.value} value={op.value}>{op.label}</option>
                  ))}
                </select>

                {mode === 'none' ? (
                  <span className="muted small filter-no-value">无需取值</span>
                ) : mode === 'multi' ? (
                  <MultiValuePicker
                    options={options[condition.field] ?? []}
                    selected={values}
                    onChange={(next) => update(condition.id, { value: next })}
                  />
                ) : mode === 'range' ? (
                  <div className="filter-range">
                    <input
                      aria-label="下界"
                      type={def.kind === 'date' ? 'date' : 'number'}
                      step="any"
                      value={values[0] ?? ''}
                      onChange={(event) => update(condition.id, { value: event.target.value })}
                    />
                    <span className="muted small">~</span>
                    <input
                      aria-label="上界"
                      type={def.kind === 'date' ? 'date' : 'number'}
                      step="any"
                      value={condition.upper ?? ''}
                      onChange={(event) => update(condition.id, { upper: event.target.value })}
                    />
                  </div>
                ) : (
                  <input
                    aria-label="筛选值"
                    type={def.kind === 'date' ? 'date' : def.kind === 'number' ? 'number' : 'text'}
                    step="any"
                    value={typeof condition.value === 'string' ? condition.value : values[0] ?? ''}
                    placeholder={def.kind === 'text' ? `输入${def.label}` : ''}
                    onChange={(event) => update(condition.id, { value: event.target.value })}
                  />
                )}

                <button
                  type="button"
                  className="icon-button"
                  onClick={() => remove(condition.id)}
                  aria-label="删除条件"
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="filter-dialog-footer">
          <button
            type="button"
            className="link-button filter-add"
            onClick={() => setDraft((current) => [...current, newCondition()])}
          >
            <Icon name="plus" size={13} /> 添加条件
          </button>
          <div className="modal-actions">
            <button type="button" onClick={() => setDraft([])}>清空全部</button>
            <button type="button" onClick={onClose}>取消</button>
            <button
              type="button"
              className="primary"
              onClick={() => onApply(draft.filter(isUsable), draftLogic)}
            >
              应用筛选
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
