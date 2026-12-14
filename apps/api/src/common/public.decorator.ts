import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'project-engine:public';

/** 标记无需 token 的路由（健康检查等）。 */
export const Public = () => SetMetadata(IS_PUBLIC, true);
