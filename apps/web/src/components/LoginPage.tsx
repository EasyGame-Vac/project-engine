import { useState } from 'react';

export function LoginPage({
  onLogin,
  error,
  apiBase,
}: {
  onLogin: (username: string, password: string) => Promise<void>;
  error: string | null;
  apiBase: string;
}) {
  const [username, setUsername] = useState(
    import.meta.env.DEV ? ((import.meta.env['VITE_LOGIN_USERNAME'] as string | undefined) ?? '') : '',
  );
  const [password, setPassword] = useState(
    import.meta.env.DEV ? ((import.meta.env['VITE_LOGIN_PASSWORD'] as string | undefined) ?? '') : '',
  );
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onLogin(username.trim(), password);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="boot">
      <form
        className="boot-card login-card"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="brand">研发中台</div>
        <p className="muted small">请使用团队账号登录。账号由 owner 在中台内创建。</p>

        <label className="field">
          <span>用户名</span>
          <input
            name="username"
            id="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="username"
            autoFocus
          />
        </label>
        <label className="field">
          <span>密码</span>
          <input
            name="password"
            id="password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
          />
        </label>

        {error ? <p className="notice notice-warn">{error}</p> : null}

        <button type="submit" className="primary" disabled={submitting || !username || !password}>
          {submitting ? '登录中…' : '登录'}
        </button>
        <p className="muted small">API：{apiBase || '同源 /api'}</p>
      </form>
    </div>
  );
}
