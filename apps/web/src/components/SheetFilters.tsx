export interface SheetFilterOption {
  value: string;
  label: string;
  count?: number;
}

/** 通用筛选胶囊：所有列表共用同一套样式和交互。 */
export function SheetFilterChips({
  options,
  value,
  onChange,
}: {
  options: readonly SheetFilterOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="sheet-filter-chips" role="group" aria-label="筛选">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={`sheet-chip${value === option.value ? ' active' : ''}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {option.count !== undefined ? (
            <>
              {' '}
              <b>{option.count}</b>
            </>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** 通用列表搜索框，与筛选胶囊配套使用。 */
export function SheetSearch({
  value,
  onChange,
  placeholder = '搜索',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <input
      className="sheet-search-input"
      type="search"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
    />
  );
}
