import { createParamDecorator, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { Actor } from '@project-engine/core';
import type { AuthenticatedActor } from '../auth/types.js';

export interface ApiRequest {
  id: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  /** 由 AuthGuard 写入：会话用户或自动化身份 */
  actor?: AuthenticatedActor;
}

/** 已鉴权的操作者；守卫保证一定存在，这里缺失即视为未登录。 */
export const CurrentActor = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedActor => {
    const request = context.switchToHttp().getRequest<ApiRequest>();
    if (!request.actor) {
      throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: '请先登录' });
    }
    return request.actor;
  },
);

export function actorOf(request: ApiRequest, fallback: Actor = { id: 'api-user', type: 'user' }): Actor {
  return request.actor ?? fallback;
}
