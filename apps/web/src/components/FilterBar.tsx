import type { ReactNode } from 'react';
import { Icon } from './Icon';

export interface FilterOption {
  value: string;
  label: string;
}

export function FilterBar({
  total,
  pageSize = 50,
  description,
  filterOptions,
  selected = [],
  onToggle,
  onClear,
  extra,
}: {
  total: number;
  pageSize?: number;
  description: string;
  filterOptions?: FilterOption[];
  selected?: string[];
  onToggle?: (value: string) => void;
  onClear?: () => void;
  extra?: ReactNode;
}) {
  return (
    <div className="filter-bar">
      <div className="filter-row">
        <button type="button" className="view-select">
          默认视图
          <Icon name="chevron-down" size={13} />
        </button>

        {filterOptions ? (
          <div className="filter-pop">
            <input className="filter-toggle" id="filter-pop" type="checkbox" />
            <label className="filter-button" htmlFor="filter-pop">
              <Icon name="filter" size={13} />
              筛选
              {selected.length > 0 ? <span className="filter-count">{selected.length}</span> : null}
            </label>
            <div className="filter-panel">
              {filterOptions.map((option) => (
                <label key={option.value} className="filter-option">
                  <input
                    type="checkbox"
                    checked={selected.includes(option.value)}
                    onChange={() => onToggle?.(option.value)}
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </div>
        ) : null}

        <span className="filter-hint">{description}</span>

        <div className="pager">
          <span className="muted small">
            第 1 / {Math.max(1, Math.ceil(total / pageSize))} 页 · 每页 {pageSize} 条
          </span>
          <button type="button" className="icon-button" disabled>
            <Icon name="chevron-left" size={14} />
          </button>
          <button type="button" className="icon-button" disabled>
            <Icon name="chevron-right" size={14} />
          </button>
        </div>
      </div>

      {selected.length > 0 && filterOptions ? (
        <div className="filter-chips">
          <span className="muted small">组合筛选</span>
          <span className="chip-combo">
            状态 包含任一
            <b>
              {selected
                .map((value) => filterOptions.find((option) => option.value === value)?.label ?? value)
                .join('、')}
            </b>
            <button type="button" onClick={onClear} aria-label="清除筛选">
              <Icon name="close" size={12} />
            </button>
          </span>
        </div>
      ) : null}

      {selected.length > 0 ? (
        <button type="button" className="link-button filter-clear" onClick={onClear}>
          清空全部筛选
        </button>
      ) : null}

      {extra}
    </div>
  );
}
