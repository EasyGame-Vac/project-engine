import type { CSSProperties, ReactNode } from 'react';

export interface SheetColumn<T> {
  key: string;
  title: string;
  width?: number | string;
  align?: 'left' | 'center' | 'right';
  /** 应用到该列每个单元格的额外 class。 */
  cellClassName?: string;
  /** 该列单元格内的点击不触发行点击（适合操作列）。 */
  stopRowClick?: boolean;
  render: (row: T, index: number) => ReactNode;
}

export interface SheetTableProps<T> {
  columns: readonly SheetColumn<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** 行点击回调；点击按钮、下拉框、链接、输入框时不会触发行点击。 */
  onRowClick?: (row: T) => void;
  selectedRowKey?: string | null;
  rowClassName?: (row: T) => string | undefined;
  /** 可选的“新增行”，由调用方按列结构返回一个 <tr>。 */
  renderInsertRow?: ReactNode;
  /** 行展开内容（例如验收表单），组件负责包一层占满整行的 <tr>。 */
  renderExpandedRow?: (row: T) => ReactNode;
  emptyText?: string;
  /** 表格外层容器 class，默认 sheet-table-wrap。 */
  wrapClassName?: string;
  /** table 元素额外 class。 */
  tableClassName?: string;
}

function toCssSize(value: number | string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'number' ? `${value}px` : value;
}

/**
 * 通用在线表格：只负责表头、网格、行选择、空状态、插入行与展开行。
 * 不依赖任何业务模型；调用方通过 columns + rows 填充数据即可展示。
 */
export function SheetTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  selectedRowKey = null,
  rowClassName,
  renderInsertRow,
  renderExpandedRow,
  emptyText = '暂无数据',
  wrapClassName = 'sheet-table-wrap',
  tableClassName,
}: SheetTableProps<T>) {
  const colStyles: CSSProperties[] = columns.map((column) => {
    const width = toCssSize(column.width);
    return column.align ? { width, textAlign: column.align } : { width };
  });
  const tableMinWidth = columns.reduce((sum, column) => {
    if (typeof column.width === 'number') return sum + column.width;
    if (typeof column.width === 'string' && column.width.endsWith('px')) {
      const parsed = Number.parseFloat(column.width);
      return Number.isFinite(parsed) ? sum + parsed : sum + 180;
    }
    return sum + 180;
  }, 0);

  return (
    <div className={wrapClassName}>
      <table
        className={`sheet-table${tableClassName ? ` ${tableClassName}` : ''}`}
        style={{ minWidth: tableMinWidth }}
      >
        <colgroup>
          {columns.map((column, index) => (
            <col key={column.key} style={colStyles[index]} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} style={column.align ? { textAlign: column.align } : undefined}>
                {column.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => {
            const key = rowKey(row);
            const isSelected = selectedRowKey === key;
            const extraClass = rowClassName?.(row);
            const classes = ['sheet-row', isSelected ? 'is-selected' : '', extraClass ?? '']
              .filter(Boolean)
              .join(' ');
            const expanded = renderExpandedRow?.(row);
            return (
              <FragmentRow
                key={key}
                row={row}
                rowIndex={rowIndex}
                columns={columns}
                className={classes}
                clickable={Boolean(onRowClick)}
                onRowClick={onRowClick}
                expanded={expanded}
              />
            );
          })}
          {renderInsertRow}
          {rows.length === 0 && !renderInsertRow ? (
            <tr>
              <td colSpan={columns.length} className="sheet-empty-cell">
                {emptyText}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

function FragmentRow<T>({
  row,
  rowIndex,
  columns,
  className,
  clickable,
  onRowClick,
  expanded,
}: {
  row: T;
  rowIndex: number;
  columns: readonly SheetColumn<T>[];
  className: string;
  clickable: boolean;
  onRowClick?: (row: T) => void;
  expanded: ReactNode;
}) {
  return (
    <>
      <tr
        className={`${className}${clickable ? ' is-clickable' : ''}`}
        onClick={
          clickable
            ? (event) => {
                if ((event.target as HTMLElement).closest('button,select,a,input,textarea,[data-row-click-ignore]')) return;
                onRowClick?.(row);
              }
            : undefined
        }
      >
        {columns.map((column) => (
          <td
            key={column.key}
            className={`sheet-cell${column.cellClassName ? ` ${column.cellClassName}` : ''}`}
            style={column.align ? { textAlign: column.align } : undefined}
            data-row-click-ignore={column.stopRowClick ? 'true' : undefined}
          >
            {column.render(row, rowIndex)}
          </td>
        ))}
      </tr>
      {expanded ? (
        <tr className="sheet-expanded-row">
          <td colSpan={columns.length}>{expanded}</td>
        </tr>
      ) : null}
    </>
  );
}
