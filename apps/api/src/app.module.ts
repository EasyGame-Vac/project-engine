import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { UsersController } from './auth/users.controller.js';
import { AuthGuard } from './common/auth.guard.js';
import { DomainExceptionFilter } from './common/exception.filter.js';
import type { ApiConfig } from './config/env.js';
import { DataStructuresController } from './data-structures/data-structures.controller.js';
import { DataStructuresService } from './data-structures/data-structures.service.js';
import { DocsController } from './docs/docs.controller.js';
import { DocsService } from './docs/docs.service.js';
import { ExperienceScenariosController } from './experience-scenarios/experience-scenarios.controller.js';
import { ExperienceScenariosService } from './experience-scenarios/experience-scenarios.service.js';
import { GoalFollowsController } from './goal-follows/goal-follows.controller.js';
import { GoalFollowsService } from './goal-follows/goal-follows.service.js';
import { HealthController } from './health.controller.js';
import { InfrastructureModule } from './infra.module.js';
import { ProjectsController } from './projects/projects.controller.js';
import { ProjectsService } from './projects/projects.service.js';
import { VersionQaController } from './version-qa/version-qa.controller.js';
import { VersionQaService } from './version-qa/version-qa.service.js';

@Module({})
export class AppModule {
  static forRoot(config: ApiConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [InfrastructureModule.forRoot(config)],
      controllers: [
        HealthController,
        AuthController,
        UsersController,
        ProjectsController,
        DocsController,
        DataStructuresController,
        ExperienceScenariosController,
        VersionQaController,
        GoalFollowsController,
      ],
      providers: [
        ProjectsService,
        DocsService,
        DataStructuresService,
        ExperienceScenariosService,
        VersionQaService,
        GoalFollowsService,
        AuthService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: DomainExceptionFilter },
      ],
    };
  }
}
