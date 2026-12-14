import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { AuthService } from '../auth/auth.service.js';
import type { ApiConfig } from '../config/env.js';
import { API_CONFIG } from '../tokens.js';
import type { ApiRequest } from './actor.js';
import { parseCookies, SESSION_COOKIE } from './cookies.js';
import { IS_PUBLIC } from './public.decorator.js';

/**
 * 两种身份：
 * - Authorization: Bearer <API_TOKEN> —— 脚本/Agent，不算人类，角色 owner；
 * - hub_session Cookie —— 登录用户，角色来自 users.role。
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<ApiRequest>();
    if (request.method === 'OPTIONS') return true;

    const header = request.headers.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      if (!safeEqual(header.slice('Bearer '.length), this.config.apiToken)) {
        throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: 'token 不正确' });
      }
      request.actor = { id: 'automation', type: 'agent', role: 'owner', displayName: '自动化' };
      return true;
    }

    const cookies = parseCookies(
      typeof request.headers.cookie === 'string' ? request.headers.cookie : undefined,
    );
    const token = cookies[SESSION_COOKIE];
    if (token) {
      const user = await this.auth.resolve(token);
      if (user) {
        request.actor = {
          id: user.id,
          type: 'user',
          role: user.role,
          username: user.username,
          displayName: user.displayName,
        };
        return true;
      }
    }

    throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: '请先登录' });
  }
}

function safeEqual(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
