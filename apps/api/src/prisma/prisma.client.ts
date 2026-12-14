import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../generated/prisma/client.js';

/**
 * Prisma 7 默认走 query compiler，必须显式提供驱动适配器。
 * 连接串从 DATABASE_URL 解析，避免把 mysql:// 直接丢给 mariadb 驱动时踩协议前缀差异。
 */
export function createPrismaClient(databaseUrl: string): PrismaClient {
  const url = new URL(databaseUrl);
  const adapter = new PrismaMariaDb({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ''),
    connectionLimit: 5,
    timezone: 'Z',
    charset: 'utf8mb4',
  });
  return new PrismaClient({ adapter });
}
