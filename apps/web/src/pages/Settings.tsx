import { useState } from 'react';
import { Icon, type IconName } from '../components/Icon';
import { LogsPanel } from '../components/LogsPanel';
import { ManualPanel } from '../components/ManualPanel';
import { MembersPanel } from '../components/MembersPanel';
import { PageHeader } from '../components/PageHeader';
import { useTheme, type Theme } from '../lib/theme';
import type { PageProps } from './shared';

export type SettingsSection = 'theme' | 'members' | 'logs' | 'manual';

const SECTIONS: Array<{ key: SettingsSection; label: string; icon: IconName }> = [
  { key: 'theme', label: '界面主题', icon: 'sun' },
  { key: 'members', label: '成员管理', icon: 'user' },
  { key: 'logs', label: '日志中心', icon: 'log' },
  { key: 'manual', label: '使用手册', icon: 'manual' },
];

const THEMES: Array<{ value: Theme; label: string; description: string; icon: 'sun' | 'moon' }> = [
  { value: 'light', label: '浅色', description: '白色系界面，适合明亮环境', icon: 'sun' },
  { value: 'dark', label: '深色', description: '暗色系界面，适合夜间使用', icon: 'moon' },
];

/** 设置页：界面偏好、成员、日志与手册集中在这里，侧栏只留一个设置入口。 */
export function SettingsPage({
  initialSection = 'theme',
  ...props
}: PageProps & { initialSection?: SettingsSection }) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const { theme, setTheme } = useTheme();
  const { workspace, me, members, query, onQuery, onOpen, onImport, onReload } = props;

  const searchable = section === 'members' || section === 'logs';
  const searchPlaceholder =
    section === 'members' ? '搜索成员或登录名' : section === 'logs' ? '搜索节点、操作者或说明' : undefined;

  return (
    <>
      <PageHeader
        page="settings"
        query={query}
        onQuery={onQuery}
        searchable={searchable}
        searchPlaceholder={searchPlaceholder}
        actions={
          section === 'members' ? (
            <span className="muted small">共 {members.length} 人</span>
          ) : section === 'logs' ? (
            <span className="muted small">只追加 · 共 {workspace.service.state.events.length} 条</span>
          ) : undefined
        }
      />
      <div className="page-body">
        <div className={`settings-layout ${section === 'logs' ? 'settings-layout-wide' : ''}`}>
          <nav className="settings-nav" aria-label="设置分类">
            {SECTIONS.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`settings-nav-item ${section === item.key ? 'settings-nav-active' : ''}`}
                onClick={() => setSection(item.key)}
                aria-current={section === item.key ? 'page' : undefined}
              >
                <Icon name={item.icon} size={16} />
                <span>{item.label}</span>
                {item.key === 'members' ? <span className="settings-nav-count">{members.length}</span> : null}
              </button>
            ))}
          </nav>

          <div className="settings-content">
            {section === 'theme' ? (
              <section className="panel settings-card">
                <h2>界面主题</h2>
                <p className="muted small">选择你偏好的界面配色，设置保存在本机，刷新后仍然生效。</p>
                <div className="theme-picker" role="group" aria-label="界面主题">
                  {THEMES.map((option) => {
                    const active = theme === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        className={`theme-card ${active ? 'theme-card-active' : ''}`}
                        onClick={() => setTheme(option.value)}
                        aria-pressed={active}
                      >
                        <span className="theme-card-icon"><Icon name={option.icon} size={18} /></span>
                        <span className="theme-card-body">
                          <b>{option.label}</b>
                          <small>{option.description}</small>
                        </span>
                        {active ? (
                          <span className="theme-card-check"><Icon name="check" size={16} /></span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : section === 'members' ? (
              <MembersPanel me={me} members={members} query={query} onReload={onReload} />
            ) : section === 'logs' ? (
              <LogsPanel workspace={workspace} me={me} query={query} onQuery={onQuery} onOpen={onOpen} />
            ) : (
              <ManualPanel workspace={workspace} onImport={onImport} />
            )}
          </div>
        </div>
      </div>
    </>
  );
}
