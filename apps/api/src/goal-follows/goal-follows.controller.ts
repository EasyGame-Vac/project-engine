import { Controller, Delete, ForbiddenException, Get, HttpCode, Param, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedActor } from '../auth/types.js';
import { CurrentActor } from '../common/actor.js';
import { GoalFollowsService } from './goal-follows.service.js';

@ApiTags('goal-follows')
@Controller('v1/projects/:projectId/goal-follows')
export class GoalFollowsController {
  constructor(private readonly follows: GoalFollowsService) {}

  @Get()
  @ApiOperation({ summary: '当前用户在本项目跟进的目标 id 列表' })
  async list(@Param('projectId') projectId: string, @CurrentActor() actor: AuthenticatedActor) {
    this.requireUser(actor);
    return { goalIds: await this.follows.list(projectId, actor.id) };
  }

  @Put(':goalId')
  @HttpCode(200)
  @ApiOperation({ summary: '跟进目标（幂等）' })
  async follow(
    @Param('projectId') projectId: string,
    @Param('goalId') goalId: string,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    this.requireUser(actor);
    return { goalIds: await this.follows.follow(projectId, goalId, actor.id) };
  }

  @Delete(':goalId')
  @HttpCode(200)
  @ApiOperation({ summary: '取消跟进目标（幂等）' })
  async unfollow(
    @Param('projectId') projectId: string,
    @Param('goalId') goalId: string,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    this.requireUser(actor);
    return { goalIds: await this.follows.unfollow(projectId, goalId, actor.id) };
  }

  /** 跟进是登录用户的个人视图；自动化 token 没有 users 行，不能假设它拥有个人列表。 */
  private requireUser(actor: AuthenticatedActor): void {
    if (actor.type !== 'user') {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '目标跟进只支持登录用户' });
    }
  }
}
