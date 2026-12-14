import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import type { ApiConfig } from '../config/env.js';
import { API_CONFIG, USER_REPOSITORY } from '../tokens.js';
import { hashPassword, verifyPassword } from './password.js';
import type { AuthUser, Role, UserRepository } from './types.js';

export interface LoginResult {
  token: string;
  expiresAt: string;
  user: AuthUser;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger('Auth');

  constructor(
    @Inject(USER_REPOSITORY) private readonly repository: UserRepository,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ensureBootstrapAdmin();
  }

  /** 首次启动且没有任何用户时，用环境变量里的管理员账号初始化（凭据只在服务器）。 */
  private async ensureBootstrapAdmin(): Promise<void> {
    if ((await this.repository.countUsers()) > 0) return;
    const username = this.config.adminUsername;
    const password = this.config.adminPassword;
    if (!username || !password) {
      this.logger.warn('没有用户且未配置 ADMIN_USERNAME / ADMIN_PASSWORD，无法登录');
      return;
    }
    await this.createUser({ username, password, displayName: username, role: 'owner' });
    this.logger.log(`已创建初始管理员：${username}`);
  }

  async login(username: string, password: string): Promise<LoginResult> {
    const normalized = username.trim().toLowerCase();
    const user = await this.repository.findUserByUsername(normalized);
    const ok = user ? await verifyPassword(password, user.passwordHash) : false;
    if (!user || !user.active || !ok) {
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: '用户名或密码不正确' });
    }

    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.sessionTtlDays * 86_400_000).toISOString();
    await this.repository.createSession({
      id: `sess_${randomBytes(12).toString('hex')}`,
      userId: user.id,
      tokenHash: sha256(token),
      createdAt: now.toISOString(),
      expiresAt,
    });
    await this.repository.deleteExpiredSessions(now.toISOString());
    return { token, expiresAt, user: toAuthUser(user) };
  }

  async logout(token: string): Promise<void> {
    await this.repository.deleteSession(sha256(token));
  }

  async resolve(token: string): Promise<AuthUser | null> {
    const tokenHash = sha256(token);
    const session = await this.repository.findSessionByTokenHash(tokenHash);
    if (!session) return null;
    if (session.expiresAt <= new Date().toISOString()) {
      await this.repository.deleteSession(tokenHash);
      return null;
    }
    const user = await this.repository.findUserById(session.userId);
    if (!user || !user.active) return null;
    return toAuthUser(user);
  }

  async listUsers(): Promise<AuthUser[]> {
    return (await this.repository.listUsers()).map(toAuthUser);
  }

  async createUser(input: {
    username: string;
    password: string;
    displayName?: string;
    role?: Role;
  }): Promise<AuthUser> {
    const username = input.username.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(username)) {
      throw new BadRequestException({
        code: 'INVALID_ARGUMENT',
        message: '用户名需 3-32 位，仅小写字母、数字、下划线、点、短横线',
      });
    }
    if (input.password.length < 10) {
      throw new BadRequestException({ code: 'INVALID_ARGUMENT', message: '密码至少 10 位' });
    }
    if (await this.repository.findUserByUsername(username)) {
      throw new ConflictException({ code: 'DUPLICATE', message: `用户名已存在：${username}` });
    }
    const now = new Date().toISOString();
    const user = {
      id: `user_${randomBytes(10).toString('hex')}`,
      username,
      passwordHash: await hashPassword(input.password),
      displayName: input.displayName?.trim() || username,
      role: input.role ?? 'editor',
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    await this.repository.createUser(user);
    return toAuthUser(user);
  }
}

function toAuthUser(user: {
  id: string;
  username: string;
  displayName: string;
  role: Role;
}): AuthUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
