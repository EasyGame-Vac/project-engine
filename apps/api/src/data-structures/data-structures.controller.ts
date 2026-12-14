import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedActor } from '../auth/types.js';
import { CurrentActor } from '../common/actor.js';
import { ZodBodyPipe } from '../common/zod.pipe.js';
import { DataStructuresService } from './data-structures.service.js';
import {
  createDataStructureSchema,
  updateDataStructureSchema,
  type CreateDataStructureInput,
  type UpdateDataStructureInput,
} from './schemas.js';

@ApiTags('data-structures')
@Controller('v1/projects/:projectId/data-structures')
export class DataStructuresController {
  constructor(private readonly structures: DataStructuresService) {}

  @Get()
  @ApiOperation({ summary: '项目数据结构列表（配置表/存档/运行时数据等）' })
  async list(@Param('projectId') projectId: string) {
    return { structures: await this.structures.list(projectId) };
  }

  @Post()
  @ApiOperation({ summary: '新增项目数据结构' })
  async create(
    @Param('projectId') projectId: string,
    @Body(new ZodBodyPipe(createDataStructureSchema)) body: CreateDataStructureInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return { structure: await this.structures.create(projectId, body, actor) };
  }

  @Patch(':id')
  @ApiOperation({ summary: '修改项目数据结构' })
  async update(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateDataStructureSchema)) body: UpdateDataStructureInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return { structure: await this.structures.update(projectId, id, body, actor) };
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: '删除项目数据结构' })
  async remove(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @CurrentActor() actor: AuthenticatedActor,
  ): Promise<void> {
    await this.structures.remove(projectId, id, actor);
  }
}
