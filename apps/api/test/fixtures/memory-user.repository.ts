import type { SessionRecord, UserRecord, UserRepository } from '../../src/auth/types.js';

/** 仅供 API 测试使用的内存替身；运行时没有内存模式，不会加载本文件。 */
export class MemoryUserRepository implements UserRepository {
  readonly kind = 'memory';
  private readonly users = new Map<string, UserRecord>();
  private readonly sessions = new Map<string, SessionRecord>();

  async init(): Promise<void> {}

  async countUsers(): Promise<number> {
    return this.users.size;
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    return [...this.users.values()].find((user) => user.username === username) ?? null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.users.get(id) ?? null;
  }

  async listUsers(): Promise<UserRecord[]> {
    return [...this.users.values()].sort((a, b) => a.username.localeCompare(b.username));
  }

  async createUser(user: UserRecord): Promise<void> {
    this.users.set(user.id, { ...user });
  }

  async createSession(session: SessionRecord): Promise<void> {
    this.sessions.set(session.tokenHash, { ...session });
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    return this.sessions.get(tokenHash) ?? null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }

  async deleteExpiredSessions(nowIso: string): Promise<void> {
    for (const [hash, session] of this.sessions) {
      if (session.expiresAt <= nowIso) this.sessions.delete(hash);
    }
  }

  async close(): Promise<void> {
    this.users.clear();
    this.sessions.clear();
  }
}
