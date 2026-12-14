import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentActor, type ApiRequest } from '../common/actor.js';
import {
  clearSessionCookie,
  parseCookies,
  serializeSessionCookie,
  SESSION_COOKIE,
} from '../common/cookies.js';
import { Public } from '../common/public.decorator.js';
import { ZodBodyPipe } from '../common/zod.pipe.js';
import type { ApiConfig } from '../config/env.js';
import { API_CONFIG } from '../tokens.js';
import { AuthService } from './auth.service.js';
import { loginSchema, type LoginInput } from './schemas.js';
import type { AuthenticatedActor } from './types.js';

interface ReplyLike {
  header(name: string, value: string): unknown;
}

@ApiTags('auth')
@Controller('v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: '登录；成功后写入 HttpOnly 会话 Cookie' })
  async login(
    @Body(new ZodBodyPipe(loginSchema)) body: LoginInput,
    @Res({ passthrough: true }) reply: ReplyLike,
  ) {
    const result = await this.auth.login(body.username, body.password);
    reply.header(
      'set-cookie',
      serializeSessionCookie(result.token, result.expiresAt, this.config.cookieSecure),
    );
    return { user: result.user, expiresAt: result.expiresAt };
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  @ApiOperation({ summary: '退出登录并清除会话' })
  async logout(@Req() request: ApiRequest, @Res({ passthrough: true }) reply: ReplyLike) {
    const cookieHeader =
      typeof request.headers.cookie === 'string' ? request.headers.cookie : undefined;
    const token = parseCookies(cookieHeader)[SESSION_COOKIE];
    if (token) await this.auth.logout(token);
    reply.header('set-cookie', clearSessionCookie(this.config.cookieSecure));
    return { ok: true };
  }

  @Get('me')
  @ApiOperation({ summary: '当前身份' })
  me(@CurrentActor() actor: AuthenticatedActor) {
    return {
      user: {
        id: actor.id,
        username: actor.username ?? actor.id,
        displayName: actor.displayName ?? actor.id,
        role: actor.role,
        type: actor.type,
      },
    };
  }
}
