import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedActor } from '../auth/types.js';
import { CurrentActor } from '../common/actor.js';
import { ZodBodyPipe } from '../common/zod.pipe.js';
import { ExperienceScenariosService } from './experience-scenarios.service.js';
import {
  createExperienceScenarioSchema,
  updateExperienceScenarioSchema,
  type CreateExperienceScenarioInput,
  type UpdateExperienceScenarioInput,
} from './schemas.js';

@ApiTags('experience-scenarios')
@Controller('v1/projects/:projectId/experience-scenarios')
export class ExperienceScenariosController {
  constructor(private readonly scenarios: ExperienceScenariosService) {}

  @Get()
  @ApiOperation({ summary: '版本体验场景列表；传 versionId 按版本筛选' })
  async list(@Param('projectId') projectId: string, @Query('versionId') versionId?: string) {
    return { scenarios: await this.scenarios.list(projectId, versionId) };
  }

  @Post()
  @ApiOperation({ summary: '新增版本体验场景' })
  async create(
    @Param('projectId') projectId: string,
    @Body(new ZodBodyPipe(createExperienceScenarioSchema)) body: CreateExperienceScenarioInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return { scenario: await this.scenarios.create(projectId, body, actor) };
  }

  @Patch(':id')
  @ApiOperation({ summary: '修改版本体验场景' })
  async update(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateExperienceScenarioSchema)) body: UpdateExperienceScenarioInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return { scenario: await this.scenarios.update(projectId, id, body, actor) };
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: '删除版本体验场景' })
  async remove(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @CurrentActor() actor: AuthenticatedActor,
  ): Promise<void> {
    await this.scenarios.remove(projectId, id, actor);
  }
}
