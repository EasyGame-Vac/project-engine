import type { ReactNode } from 'react';
import type { ProjectState } from '@project-engine/core';
import type { PageProps } from '../pages/shared';

type Navigate = PageProps['onNavigate'];
type OpenSystem = PageProps['onOpenSystem'];

interface EntityHandlers {
  onNavigate: Navigate;
  onOpenSystem: OpenSystem;
}

interface EntityLinkProps extends EntityHandlers {
  state: ProjectState;
  id: string;
  label?: string;
  className?: string;
  children?: ReactNode;
}

/** 统一的实体详情跳转逻辑，供按钮、表格行等各自 UI 复用。 */
export function openEntity(
  state: ProjectState,
  id: string,
  { onNavigate, onOpenSystem }: EntityHandlers,
): void {
  if (state.goals?.[id]) onNavigate('goalDetail', id);
  else if (state.items?.[id]) onNavigate('itemDetail', id);
  else if (state.systems?.[id]) onNavigate('systemDetail', id);
  else if (state.versions?.[id]) onNavigate('versions', id);
}

/**
 * 统一的实体详情入口：按 id 自动识别目标 / 事项 / 系统 / 版本，
 * 并调用对应的导航方式。未知 id 只展示文本，不伪装成可点击链接。
 */
export function EntityLink({
  state,
  id,
  onNavigate,
  onOpenSystem,
  label,
  className = 'link-button',
  children,
}: EntityLinkProps) {
  const goal = state.goals?.[id];
  const item = state.items?.[id];
  const system = state.systems?.[id];
  const version = state.versions?.[id];
  const text = children ?? label ?? goal?.name ?? item?.name ?? system?.name ?? version?.name ?? id;

  if (!goal && !item && !system && !version) {
    return <span className="muted">{text}</span>;
  }
  return (
    <button type="button" className={className} onClick={() => openEntity(state, id, { onNavigate, onOpenSystem })}>
      {text}
    </button>
  );
}

interface EntityLinksProps extends Omit<EntityLinkProps, 'id' | 'children'> {
  ids: string[];
  empty?: string;
  separator?: string;
}

/** 多个实体链接的统一渲染：用分隔符连接，空列表显示兜底文本。 */
export function EntityLinks({ ids, empty = '—', separator = '、', ...rest }: EntityLinksProps) {
  if (ids.length === 0) return <>{empty}</>;
  return (
    <>
      {ids.map((id, index) => (
        <span key={id}>
          {index > 0 ? separator : ''}
          <EntityLink {...rest} id={id} />
        </span>
      ))}
    </>
  );
}
