import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedActor } from '../auth/types.js';
import { CurrentActor } from '../common/actor.js';
import { ZodBodyPipe } from '../common/zod.pipe.js';
import { DocsService } from './docs.service.js';
import {
  createDevDocSchema,
  scanDocsSchema,
  updateDevDocSchema,
  type CreateDevDocInput,
  type ScanDocsInput,
  type UpdateDevDocInput,
} from './schemas.js';

@ApiTags('dev-docs')
@Controller('v1/projects/:projectId/docs')
export class DocsController {
  constructor(private readonly docs: DocsService) {}

  @Get()
  @ApiOperation({ summary: '开发文档列表（正文存库或外部/本地 md 链接）' })
  async list(@Param('projectId') projectId: string) {
    return { docs: await this.docs.list(projectId) };
  }

  @Get(':id/content')
  @ApiOperation({ summary: '读取文档正文：远端读库中 content，本地读仓库内 md 文件' })
  async content(@Param('projectId') projectId: string, @Param('id') id: string) {
    return this.docs.content(projectId, id);
  }

  @Post('scan')
  @ApiOperation({ summary: '扫描仓库内文件夹的 md 文档（只读预览）' })
  async scan(@Body(new ZodBodyPipe(scanDocsSchema)) body: ScanDocsInput) {
    return { files: await this.docs.scan(body.folder) };
  }

  @Post('import-folder')
  @HttpCode(200)
  @ApiOperation({ summary: '扫描并批量导入 md 文档（按来源路径去重）' })
  async importFolder(
    @Param('projectId') projectId: string,
    @Body(new ZodBodyPipe(scanDocsSchema)) body: ScanDocsInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return this.docs.importFolder(projectId, body.folder, actor);
  }

  @Post()
  @ApiOperation({ summary: '新建开发文档' })
  async create(
    @Param('projectId') projectId: string,
    @Body(new ZodBodyPipe(createDevDocSchema)) body: CreateDevDocInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return { doc: await this.docs.create(projectId, body, actor) };
  }

  @Patch(':id')
  @ApiOperation({ summary: '修改开发文档' })
  async update(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateDevDocSchema)) body: UpdateDevDocInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return { doc: await this.docs.update(projectId, id, body, actor) };
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: '删除开发文档' })
  async remove(
    @Param('projectId') projectId: string,
    @Param('id') id: string,
    @CurrentActor() actor: AuthenticatedActor,
  ): Promise<void> {
    await this.docs.remove(projectId, id, actor);
  }
}
