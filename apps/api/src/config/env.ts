export interface ApiConfig {
  host: string;
  port: number;
  databaseUrl: string;
  apiToken: string;
  corsOrigins: string[] | true;
  logLevel: string;
  sessionTtlDays: number;
  cookieSecure: boolean;
  adminUsername: string | null;
  adminPassword: string | null;
}

/** 启动即校验环境变量，不做「缺一半也能跑起来」的妥协。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const databaseUrl = env['DATABASE_URL']?.trim();
  if (!databaseUrl) {
    throw new Error('必须提供 DATABASE_URL（项目仅支持 MySQL 模式）');
  }

  // 自动化凭据（脚本 / Agent）；人类用户走登录会话
  const apiToken = env['API_TOKEN']?.trim();
  if (!apiToken || apiToken.length < 16) {
    throw new Error('API_TOKEN 必须存在且至少 16 个字符');
  }

  const corsRaw = env['CORS_ORIGIN']?.trim() || 'http://localhost:5173,http://127.0.0.1:5173';
  const corsOrigins =
    corsRaw === '*' ? true : corsRaw.split(',').map((item) => item.trim()).filter(Boolean);

  const port = Number(env['API_PORT'] ?? 8091);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`API_PORT 不合法：${env['API_PORT']}`);
  }

  const sessionTtlDays = Number(env['SESSION_TTL_DAYS'] ?? 7);
  if (!Number.isFinite(sessionTtlDays) || sessionTtlDays <= 0) {
    throw new Error(`SESSION_TTL_DAYS 不合法：${env['SESSION_TTL_DAYS']}`);
  }

  return {
    host: env['API_HOST']?.trim() || '127.0.0.1',
    port,
    databaseUrl,
    apiToken,
    corsOrigins,
    logLevel: env['LOG_LEVEL']?.trim() || 'info',
    sessionTtlDays,
    cookieSecure: (env['COOKIE_SECURE'] ?? 'false').toLowerCase() === 'true',
    adminUsername: env['ADMIN_USERNAME']?.trim() || null,
    adminPassword: env['ADMIN_PASSWORD']?.trim() || null,
  };
}
