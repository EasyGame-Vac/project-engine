import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedActor } from '../auth/types.js';
import { CurrentActor } from '../common/actor.js';
import { ZodBodyPipe } from '../common/zod.pipe.js';
import { VersionQaService } from './version-qa.service.js';
import {
  createVersionQaSchema,
  updateVersionQaSchema,
  type CreateVersionQaInput,
  type UpdateVersionQaInput,
} from './schemas.js';

@ApiTags('version-qa')
@Controller('v1/projects/:projectId/version-qa')
export class VersionQaController {
  constructor(private readonly qa: VersionQaService) {}

  @Get()
  @ApiOperation({ summary: '版本 Q&A 列表；传 versionId 按版本筛选' })
  async list(@Param('projectId') projectId: string, @Query('versionId') versionId?: string) {
    return { entries: await this.qa.list(projectId, versionId) };
  }

  @Post()
  @ApiOperation({ summary: '新增一条版本 Q&A' })
  async create(
    @Param('projectId') projectId: string,
    @Body(new ZodBodyPipe(createVersionQaSchema)) body: CreateVersionQaInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return { entry: await this.qa.create(projectId, body, actor) };
  }

  @Patch(':id')
  @ApiOperation({ summary: '修改版本 Q&A（含确认状态）' })
  async update(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateVersionQaSchema)) body: UpdateVersionQaInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return { entry: await this.qa.update(projectId, id, body, actor) };
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: '删除版本 Q&A' })
  async remove(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @CurrentActor() actor: AuthenticatedActor,
  ): Promise<void> {
    await this.qa.remove(projectId, id, actor);
  }
}
