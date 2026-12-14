import type { PrismaClient } from '../generated/prisma/client.js';
import type { Role } from './types.js';
import type { SessionRecord, UserRecord, UserRepository } from './types.js';

export class PrismaUserRepository implements UserRepository {
  readonly kind = 'mysql';

  constructor(private readonly prisma: PrismaClient) {}

  async init(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }

  async countUsers(): Promise<number> {
    return this.prisma.user.count();
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const row = await this.prisma.user.findUnique({ where: { username } });
    return row ? toUser(row) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const row = await this.prisma.user.findUnique({ where: { id } });
    return row ? toUser(row) : null;
  }

  async listUsers(): Promise<UserRecord[]> {
    const rows = await this.prisma.user.findMany({ orderBy: { username: 'asc' } });
    return rows.map(toUser);
  }

  async createUser(user: UserRecord): Promise<void> {
    await this.prisma.user.create({ data: user });
  }

  async createSession(session: SessionRecord): Promise<void> {
    await this.prisma.session.create({ data: session });
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const row = await this.prisma.session.findUnique({ where: { tokenHash } });
    return row ? { ...row } : null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { tokenHash } });
  }

  async deleteExpiredSessions(nowIso: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { expiresAt: { lte: nowIso } } });
  }

  async close(): Promise<void> {
    /* 连接由 PrismaClient 统一关闭 */
  }
}

function toUser(row: {
  id: string;
  username: string;
  passwordHash: string;
  displayName: string;
  role: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}): UserRecord {
  return { ...row, role: row.role as Role };
}
