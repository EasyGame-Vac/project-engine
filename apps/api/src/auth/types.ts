import type { Actor } from '@project-engine/core';

export const ROLES = ['owner', 'editor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export interface UserRecord {
  id: string;
  username: string;
  passwordHash: string;
  displayName: string;
  role: Role;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
}

/** 通过鉴权后的操作者：多了角色，供写权限判断与审计使用。 */
export interface AuthenticatedActor extends Actor {
  role: Role;
  displayName?: string;
  username?: string;
}

export function canWrite(role: Role): boolean {
  return role === 'owner' || role === 'editor';
}

export interface UserRepository {
  readonly kind: string;
  init(): Promise<void>;
  countUsers(): Promise<number>;
  findUserByUsername(username: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  listUsers(): Promise<UserRecord[]>;
  createUser(user: UserRecord): Promise<void>;
  createSession(session: SessionRecord): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteExpiredSessions(nowIso: string): Promise<void>;
  close(): Promise<void>;
}
