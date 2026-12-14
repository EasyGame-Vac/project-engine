// Prisma 7 的配置入口（CLI 使用）。运行时连接由 src/prisma/prisma.client.ts 负责。
import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    // 生成 client 不需要真实连接；给一个占位符，避免没有 .env 时 generate 直接失败
    url: process.env['DATABASE_URL'] ?? 'mysql://placeholder:placeholder@127.0.0.1:3306/placeholder',
  },
});
