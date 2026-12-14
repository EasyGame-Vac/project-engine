import { useState } from 'react';
import { DataTable, type Column } from './DataTable';
import { Avatar, Tag } from './Pills';
import { api, ApiError, type UserListItem } from '../lib/api';
import { colorFor, registerMember } from '../lib/members';
import { matches, type PageProps } from '../pages/shared';

const ROLE_LABEL: Record<UserListItem['role'], string> = {
  owner: 'owner · 全部权限',
  editor: 'editor · 可编辑',
  viewer: 'viewer · 只读',
};

/** 设置页「成员管理」分区：表格与新增成员表单。 */
export function MembersPanel({
  me,
  members,
  query,
  onReload,
}: Pick<PageProps, 'me' | 'members' | 'query' | 'onReload'>) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserListItem['role']>('editor');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const rows = members.filter((user) => matches(query, user.displayName, user.username, user.role));

  const columns: Column<UserListItem>[] = [
    {
      key: 'name',
      title: '成员',
      render: (user) => (
        <span className="person">
          <Avatar
            member={{ id: user.id, name: user.displayName, color: colorFor(user.displayName), role: user.role }}
            size={24}
          />
          <span className="member-name">{user.displayName}</span>
          {user.id === me.id ? <Tag tone="accent">本人</Tag> : null}
        </span>
      ),
    },
    {
      key: 'username',
      title: '登录名',
      width: '180px',
      render: (user) => <span className="mono muted">{user.username}</span>,
    },
    {
      key: 'role',
      title: '角色',
      width: '190px',
      render: (user) => <Tag tone={user.role === 'owner' ? 'accent' : 'neutral'}>{ROLE_LABEL[user.role]}</Tag>,
    },
  ];

  const submit = () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    void (async () => {
      try {
        const created = await api.createUser({
          username: username.trim(),
          displayName: displayName.trim() || undefined,
          password,
          role,
        });
        registerMember({
          id: created.id,
          name: created.displayName,
          color: colorFor(created.displayName),
          role: created.role,
        });
        setNotice(`已创建成员 ${created.displayName}（${created.username}）`);
        setUsername('');
        setDisplayName('');
        setPassword('');
        setRole('editor');
        await onReload();
      } catch (caught) {
        setError(caught instanceof ApiError ? `${caught.code}：${caught.message}` : String(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <>
      {me.role !== 'owner' ? (
        <p className="notice notice-warn">
          只有 owner 可以创建账号和维护角色；成员列表所有登录成员都可查看。当前角色：{me.role}。
        </p>
      ) : null}
      <div className="members-grid">
        <section className="panel members-table">
          <div className="panel-head">
            <h2>成员</h2>
            <span className="muted small">owner 可管理成员；editor 可写项目；viewer 只读</span>
          </div>
          <DataTable columns={columns} rows={rows} rowKey={(user) => user.id} />
        </section>

        {me.role === 'owner' ? (
          <section className="panel member-form">
            <div className="panel-head">
              <h2>新增成员</h2>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <label className="field">
                <span>登录名</span>
                <input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="3-32 位小写字母/数字/._-"
                  required
                />
              </label>
              <label className="field">
                <span>显示名称</span>
                <input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="留空则用登录名"
                />
              </label>
              <label className="field">
                <span>初始密码</span>
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="至少 10 位"
                  required
                  minLength={10}
                />
              </label>
              <label className="field">
                <span>角色</span>
                <select value={role} onChange={(event) => setRole(event.target.value as UserListItem['role'])}>
                  <option value="editor">editor · 可编辑项目</option>
                  <option value="viewer">viewer · 只读</option>
                  <option value="owner">owner · 可管理成员</option>
                </select>
              </label>
              {error ? <p className="notice notice-warn">{error}</p> : null}
              {notice ? <p className="notice notice-ok">{notice}</p> : null}
              <button
                type="submit"
                className="primary"
                disabled={busy || username.trim().length < 3 || password.length < 10}
              >
                {busy ? '创建中…' : '创建成员'}
              </button>
            </form>
          </section>
        ) : null}
      </div>
    </>
  );
}
