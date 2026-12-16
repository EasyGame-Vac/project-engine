import type { ReactNode } from 'react';
import { Icon } from './Icon';

export interface FilterOption {
  value: string;
  label: string;
  count?: number;
}

export interface FilterSelectOption {
  value: string;
  label: string;
}

/** 统一列表搜索框：带图标、清除按钮，可放在 PageHeader 或 FilterToolbar 内。 */
export function FilterSearch({
  value,
  onChange,
  placeholder = '搜索',
  className = '',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <label className={`filter-search${className ? ` ${className}` : ''}`}>
      <Icon name="search" size={14} />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
      />
      {value ? (
        <button
          type="button"
          className="filter-search-clear"
          onClick={() => onChange('')}
          aria-label="清空搜索"
        >
          <Icon name="close" size={11} />
        </button>
      ) : null}
    </label>
  );
}

interface FilterChipsBaseProps {
  options: readonly FilterOption[];
  ariaLabel?: string;
}

type FilterChipsSingleProps = FilterChipsBaseProps & {
  value: string;
  onChange: (value: string) => void;
  multiple?: false;
};

type FilterChipsMultipleProps = FilterChipsBaseProps & {
  values: readonly string[];
  onChange: (values: string[]) => void;
  multiple: true;
  /** 多选模式下是否显示「全部」胶囊；不传或传 null 则不显示。 */
  allLabel?: string | null;
};

type FilterChipsProps = FilterChipsSingleProps | FilterChipsMultipleProps;

/** 统一筛选胶囊：单选用于状态/标签切换，多选用于缺陷类型等可组合条件。 */
export function FilterChips(props: FilterChipsProps) {
  const { options, ariaLabel = '筛选' } = props;
  const button = (option: FilterOption, active: boolean, onClick: () => void) => (
    <button
      key={option.value}
      type="button"
      className={`filter-chip${active ? ' active' : ''}`}
      onClick={onClick}
      aria-pressed={active}
    >
      {option.label}
      {option.count !== undefined ? <b>{option.count}</b> : null}
    </button>
  );

  if (props.multiple) {
    const { values, onChange, allLabel = '全部' } = props;
    const toggle = (value: string) =>
      onChange(
        values.includes(value) ? values.filter((item) => item !== value) : [...values, value],
      );
    return (
      <div className="filter-chip-group" role="group" aria-label={ariaLabel}>
        {allLabel !== null
          ? button({ value: '__all__', label: allLabel }, values.length === 0, () => onChange([]))
          : null}
        {options.map((option) => button(option, values.includes(option.value), () => toggle(option.value)))}
      </div>
    );
  }

  return (
    <div className="filter-chip-group" role="group" aria-label={ariaLabel}>
      {options.map((option) => button(option, props.value === option.value, () => props.onChange(option.value)))}
    </div>
  );
}

/** 统一下拉筛选（版本 / 状态 / 类型 / 优先级等）。 */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
  disabled = false,
  ariaLabel,
}: {
  label?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  options: readonly FilterSelectOption[];
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <label className="filter-select">
      {label ? <span className="filter-select-label">{label}</span> : null}
      <select
        value={value}
        disabled={disabled}
        aria-label={ariaLabel ?? (typeof label === 'string' ? label : '筛选')}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** 把「已选筛选」统一成可移除标签，避免各页面各画一套。 */
export function FilterSummary({
  label = '当前筛选',
  children,
}: {
  label?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="filter-summary">
      <span className="filter-summary-label">{label}</span>
      {children}
    </div>
  );
}

export function FilterSummaryChip({
  children,
  onRemove,
  removeLabel = '移除筛选',
}: {
  children: ReactNode;
  onRemove: () => void;
  removeLabel?: string;
}) {
  return (
    <span className="filter-summary-chip">
      {children}
      <button type="button" onClick={onRemove} aria-label={removeLabel}>
        ×
      </button>
    </span>
  );
}

/**
 * 统一筛选工具栏。
 * - flush：直接贴在页面标题栏下方，横跨整页（白色底 + 底边线）
 * - panel：作为独立卡片条放在内容区
 * - embedded：嵌入已有面板内部，不额外加边框
 */
export function FilterToolbar({
  children,
  leading,
  actions,
  active = false,
  onReset,
  resetLabel = '清空筛选',
  variant = 'panel',
  className = '',
  summary,
}: {
  children?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  active?: boolean;
  onReset?: () => void;
  resetLabel?: string;
  variant?: 'flush' | 'panel' | 'embedded';
  className?: string;
  summary?: ReactNode;
}) {
  return (
    <div className={`filter-toolbar filter-toolbar-${variant}${className ? ` ${className}` : ''}`}>
      <div className="filter-toolbar-row">
        <div className="filter-toolbar-main">
          {leading ? <div className="filter-toolbar-leading">{leading}</div> : null}
          {children}
          {active && onReset ? (
            <button type="button" className="filter-reset-button" onClick={onReset}>
              {resetLabel}
            </button>
          ) : null}
        </div>
        {actions ? <div className="filter-toolbar-actions">{actions}</div> : null}
      </div>
      {summary ? <div className="filter-toolbar-summary">{summary}</div> : null}
    </div>
  );
}
