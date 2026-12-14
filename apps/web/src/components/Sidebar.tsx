import { useEffect, useRef, useState } from 'react';
import type { LifecycleStatus } from '@project-engine/core';
import { PAGES, type PageKey } from '../pages';
import { colorFor, textColorFor } from '../lib/members';
import type { ProjectListItem } from '../lib/api';
import { Avatar } from './Pills';
import { Icon } from './Icon';

export interface FollowedGoalItem {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 0~1，null 表示未估算。 */
  progress: number | null;
}

const GROUPS = [
  { key: 'work', label: '项目' },
  { key: 'execute', label: '执行' },
  { key: 'reference', label: '资料' },
] as const;

/** 隐藏页仍从侧栏入口进入时，用父入口保持选中态，避免「哪都不高亮」。 */
const NAV_ALIAS: Partial<Record<PageKey, PageKey>> = {
  evolution: 'overview',
  development: 'systems',
  datastruct: 'devdocs',
  logs: 'settings',
  manual: 'settings',
};

export function Sidebar({
  active,
  onSelect,
  badges,
  projects,
  currentProjectId,
  currentRevision,
  followedGoals,
  activeGoalId,
  onOpenGoal,
  menuOpen,
  onToggleMenu,
  onSelectProject,
  onCreateProject,
  onOpenProjectInfo,
  onOpenProjectSettings,
  onOpenSettings,
  user,
  onLogout,
}: {
  active: PageKey;
  onSelect: (key: PageKey) => void;
  badges?: Partial<Record<PageKey, number>>;
  projects: ProjectListItem[];
  currentProjectId: string;
  currentRevision: number;
  followedGoals: readonly FollowedGoalItem[];
  activeGoalId: string | null;
  onOpenGoal: (goalId: string) => void;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onSelectProject: (projectId: string) => void;
  onCreateProject: () => void;
  onOpenProjectInfo: () => void;
  onOpenProjectSettings: () => void;
  onOpenSettings: () => void;
  user: { name: string; role: string };
  onLogout?: () => void;
}) {
  const projectHeadRef = useRef<HTMLDivElement>(null);
  const [followsOpen, setFollowsOpen] = useState(true);
  const navActive = NAV_ALIAS[active] ?? active;
  const current = projects.find((project) => project.id === currentProjectId);
  const projectName = current?.name ?? '选择项目';
  const projectColor = colorFor(projectName);
  const member = { id: 'current', name: user.name, color: colorFor(user.name), role: user.role };

  // 点击项目菜单以外的区域时收起下拉；菜单内部的点击仍由各自的按钮处理。
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !projectHeadRef.current?.contains(event.target)) {
        onToggleMenu();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpen, onToggleMenu]);

  return (
    <nav className="sidebar">
      <div className="project-head" ref={projectHeadRef}>
        <div className="project-head-row">
          <button
            type="button"
            className="project-icon"
            style={{ background: projectColor, color: textColorFor(projectColor) }}
            onClick={onToggleMenu}
            title="切换项目"
            aria-expanded={menuOpen}
          >
            {projectName.slice(0, 1)}
          </button>
          <button type="button" className="project-identity" onClick={onToggleMenu}>
            <span className="project-name">{projectName}</span>
            <span className="project-sub">研发中台 · #{currentRevision}</span>
          </button>
          <Icon name="chevron-down" size={13} className="project-caret" />
        </div>

        {menuOpen ? (
          <div className="project-menu">
            <div className="project-menu-title">项目（{projects.length}）</div>
            <div className="project-menu-list">
              {projects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  className={`project-item ${project.id === currentProjectId ? 'project-item-active' : ''}`}
                  onClick={() => onSelectProject(project.id)}
                >
                  <span
                    className="project-item-icon"
                    style={{
                      background: colorFor(project.name),
                      color: textColorFor(colorFor(project.name)),
                    }}
                  >
                    {project.name.slice(0, 1)}
                  </span>
                  <span className="project-item-name">{project.name}</span>
                  <span className="project-item-meta">{project.nodeCount} 节点</span>
                </button>
              ))}
            </div>
            <div className="project-menu-actions">
              <button type="button" onClick={onOpenProjectInfo}>
                项目信息
              </button>
              <button type="button" onClick={onOpenProjectSettings}>
                项目设置
              </button>
            </div>
            <div className="project-menu-actions">
              <button type="button" onClick={onCreateProject}>
                + 新建项目
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="sidebar-nav">
        {GROUPS.map((group) => {
          const pages = PAGES.filter((page) => !page.hidden && page.group === group.key);
          if (pages.length === 0) return null;
          return (
            <div className="sidebar-group" key={group.key}>
              <div className="sidebar-group-label">{group.label}</div>
              {pages.map((page) => (
                <button
                  key={page.key}
                  type="button"
                  className={`nav-item ${navActive === page.key ? 'nav-item-active' : ''}`}
                  onClick={() => onSelect(page.key)}
                >
                  <span className="nav-icon">
                    <Icon name={page.icon} size={16} />
                  </span>
                  <span className="nav-label">{page.label}</span>
                  {badges?.[page.key] ? (
                    <span className={`nav-badge${page.key === 'defects' ? ' is-warn' : ''}`}>{badges[page.key]}</span>
                  ) : null}
                </button>
              ))}
            </div>
          );
        })}

        {followedGoals.length > 0 ? (
          <div className="sidebar-follows">
            <button
              type="button"
              className="sidebar-follows-head"
              onClick={() => setFollowsOpen((open) => !open)}
              aria-expanded={followsOpen}
            >
              <span>跟进目标</span>
              <span className="sidebar-follows-count">{followedGoals.length}</span>
              <Icon name={followsOpen ? 'chevron-down' : 'chevron-right'} size={12} />
            </button>
            {followsOpen ? (
              <div className="sidebar-follows-list">
                {followedGoals.map((goal) => (
                  <button
                    key={goal.id}
                    type="button"
                    className={`follow-item ${activeGoalId === goal.id ? 'follow-item-active' : ''}`}
                    onClick={() => onOpenGoal(goal.id)}
                    title={goal.name}
                    aria-current={activeGoalId === goal.id ? 'page' : undefined}
                  >
                    <i className="follow-dot" data-status={goal.status} />
                    <span className="follow-name">{goal.name}</span>
                    <span className="follow-pct">
                      {goal.progress === null ? '—' : `${Math.round(goal.progress * 100)}%`}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="sidebar-bottom">
        <button
          type="button"
          className={`settings-button ${navActive === 'settings' ? 'settings-button-active' : ''}`}
          onClick={onOpenSettings}
          title="设置"
          aria-current={navActive === 'settings' ? 'page' : undefined}
        >
          <Icon name="settings" size={16} />
          <span className="settings-label">设置</span>
          <Icon name="chevron-right" size={13} className="settings-caret" />
        </button>
        <div className="user-box">
          <Avatar member={member} size={28} />
          <span className="user-text">
            <span className="user-name">{user.name}</span>
            <span className="user-mail">{user.role}</span>
          </span>
          {onLogout ? (
            <button type="button" className="logout-button" onClick={onLogout} title="退出登录">
              退出
            </button>
          ) : null}
        </div>
      </div>
    </nav>
  );
}
