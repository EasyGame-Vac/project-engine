import { Inject, Injectable, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import type { UserRepository } from './auth/types.js';
import { PrismaUserRepository } from './auth/prisma-user.repository.js';
import type { ApiConfig } from './config/env.js';
import { createPrismaClient } from './prisma/prisma.client.js';
import { PrismaProjectRepository } from './projects/prisma.repository.js';
import type { ProjectRepository } from './projects/repository.js';
import { API_CONFIG, PRISMA_CLIENT, PROJECT_REPOSITORY, USER_REPOSITORY } from './tokens.js';
import type { PrismaClient } from './generated/prisma/client.js';

@Injectable()
export class InfrastructureLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(PROJECT_REPOSITORY) private readonly projects: ProjectRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.users.close();
    await this.projects.close();
  }
}

/**
 * 基础设施装配：仅 MySQL / Prisma 一种实现，不存在内存模式。
 * 项目仓储与用户仓储共享同一个 PrismaClient（一个连接池）。
 */
@Module({})
export class InfrastructureModule {
  static forRoot(config: ApiConfig): DynamicModule {
    return {
      module: InfrastructureModule,
      providers: [
        { provide: API_CONFIG, useValue: config },
        {
          provide: PRISMA_CLIENT,
          useFactory: (): PrismaClient => createPrismaClient(config.databaseUrl),
        },
        {
          provide: PROJECT_REPOSITORY,
          inject: [PRISMA_CLIENT],
          useFactory: async (prisma: PrismaClient): Promise<ProjectRepository> => {
            const repository = new PrismaProjectRepository(prisma);
            await repository.init();
            return repository;
          },
        },
        {
          provide: USER_REPOSITORY,
          inject: [PRISMA_CLIENT],
          useFactory: async (prisma: PrismaClient): Promise<UserRepository> => {
            const repository = new PrismaUserRepository(prisma);
            await repository.init();
            return repository;
          },
        },
        InfrastructureLifecycle,
      ],
      exports: [API_CONFIG, PRISMA_CLIENT, PROJECT_REPOSITORY, USER_REPOSITORY],
    };
  }
}
