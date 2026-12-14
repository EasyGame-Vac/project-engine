import type { ReactNode } from 'react';
import { pageMeta, type PageKey } from '../pages';
import { Icon } from './Icon';

export function PageHeader({
  page,
  query,
  onQuery,
  searchPlaceholder,
  searchable = true,
  actions,
  note,
  title,
  subtitle,
  leading,
}: {
  page: PageKey;
  query: string;
  onQuery: (value: string) => void;
  searchPlaceholder?: string;
  /** 设置等没有列表可筛的页面不显示搜索框 */
  searchable?: boolean;
  actions?: ReactNode;
  note?: string;
  /** 局部视图（如某个系统详情）可覆盖页面标题 */
  title?: string;
  /** 传 null 表示不显示副标题 */
  subtitle?: string | null;
  /** 标题上方的左侧区域，放返回按钮等 */
  leading?: ReactNode;
}) {
  const meta = pageMeta(page);
  return (
    <header className="page-header">
      <div className={`page-title${leading ? ' page-title-with-leading' : ''}`}>
        {leading ? <div className="page-leading">{leading}</div> : null}
        <span className="page-icon" style={{ background: `${meta.tint}14`, color: meta.tint }}>
          <Icon name={meta.icon} size={20} />
        </span>
        <div>
          <h1>{title ?? meta.title}</h1>
          {subtitle === null ? null : <p>{subtitle ?? meta.subtitle}</p>}
        </div>
      </div>

      <div className="page-tools">
        {searchable ? (
          <label className="search">
            <Icon name="search" size={15} />
            <input
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              placeholder={searchPlaceholder ?? '搜索标题、编号或负责人'}
            />
          </label>
        ) : null}
        {actions}
        {note ? <span className="muted small">{note}</span> : null}
      </div>
    </header>
  );
}
