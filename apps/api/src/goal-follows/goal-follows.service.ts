import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import { PRISMA_CLIENT } from '../tokens.js';

/**
 * 目标跟进是用户的个人视图状态：不写领域事件、不推进项目 revision，
 * 因此不会因为某人关注一个目标而让其他客户端的项目状态失效。
 */
@Injectable()
export class GoalFollowsService {
  constructor(@Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient) {}

  async list(projectId: string, userId: string): Promise<string[]> {
    const rows = await this.prisma.goalFollow.findMany({
      where: { projectId, userId },
      orderBy: [{ createdAt: 'desc' }, { goalId: 'asc' }],
      select: { goalId: true },
    });
    return rows.map((row) => row.goalId);
  }

  async follow(projectId: string, goalId: string, userId: string): Promise<string[]> {
    const goal = await this.prisma.goal.findFirst({
      where: { id: goalId, projectId },
      select: { id: true },
    });
    if (!goal) {
      throw new NotFoundException({
        code: 'GOAL_NOT_FOUND',
        message: `目标不存在：${goalId}`,
      });
    }
    await this.prisma.goalFollow.upsert({
      where: { userId_goalId: { userId, goalId } },
      create: { userId, projectId, goalId, createdAt: new Date().toISOString() },
      update: {},
    });
    return this.list(projectId, userId);
  }

  async unfollow(projectId: string, goalId: string, userId: string): Promise<string[]> {
    await this.prisma.goalFollow.deleteMany({ where: { projectId, goalId, userId } });
    return this.list(projectId, userId);
  }
}
