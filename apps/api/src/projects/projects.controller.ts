import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { DomainError } from '@project-engine/core';
import type { ServerResponse } from 'node:http';

/** FastifyReply 的最小形状：避免为类型直接依赖 fastify 包。 */
interface StreamReply {
  hijack(): void;
  raw: ServerResponse;
}
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createProjectSchema,
  commandBatchRequestSchema,
  commandRequestSchema,
  deleteProjectSchema,
  updateProjectSchema,
} from '@project-engine/schema';
import type { DeleteProjectInput, UpdateProjectInput } from '@project-engine/schema';
import { ZodBodyPipe } from '../common/zod.pipe.js';
import { CurrentActor, type ApiRequest } from '../common/actor.js';
import { ProjectsService, type CommandBatchInput, type CommandRequestInput, type CreateProjectInput } from './projects.service.js';
import type { AuthenticatedActor } from '../auth/types.js';

@ApiTags('projects')
@Controller('v1/projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  @ApiOperation({ summary: '项目列表' })
  async list() {
    return { projects: await this.projects.list() };
  }

  @Post()
  @ApiOperation({ summary: '创建项目（空项目，从根节点开始拆解）' })
  async create(@Body(new ZodBodyPipe(createProjectSchema)) body: CreateProjectInput, @CurrentActor() actor: AuthenticatedActor) {
    return this.projects.create(body, actor);
  }

  @Get(':id')
  @ApiOperation({ summary: '读模型：树、摘要与计算口径' })
  async view(@Param('id') id: string) {
    return this.projects.view(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: '修改项目名称/目标（多项目管理）' })
  async update(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(updateProjectSchema)) body: UpdateProjectInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return this.projects.updateProject(id, body, actor);
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: '删除项目（需提供项目名确认，不可撤销）' })
  async remove(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(deleteProjectSchema)) body: DeleteProjectInput,
    @CurrentActor() actor: AuthenticatedActor,
  ) {
    return this.projects.deleteProject(id, body, actor);
  }

  @Get(':id/nodes/:nodeId')
  @ApiOperation({ summary: '单个节点子树' })
  async subtree(@Param('id') id: string, @Param('nodeId') nodeId: string) {
    return this.projects.subtree(id, nodeId);
  }

  @Get(':id/state')
  @ApiOperation({ summary: '完整事实状态（供客户端本地渲染）' })
  async state(@Param('id') id: string) {
    return this.projects.state(id);
  }

  @Get(':id/stream')
  @ApiOperation({ summary: '项目变更推送（SSE）：写入成功后推送 revision，网页据此重读' })
  async stream(@Param('id') id: string, @Res() reply: StreamReply) {
    // 先读一次：项目不存在时交给 Nest 正常返回 404，不进入 hijack 分支。
    const state = await this.projects.state(id);
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const send = (revision: number) => {
      raw.write(`event: revision\ndata: ${JSON.stringify({ revision })}\n\n`);
    };
    // 建连即送当前 revision：断线重连后可据此判断期间是否漏了变更。
    send(state.project.revision);
    const unsubscribe = this.projects.subscribe(id, send);
    const heartbeat = setInterval(() => raw.write(': ping\n\n'), 25_000);
    raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  }

  @Get(':id/events')
  @ApiOperation({ summary: '事件流' })
  async events(
    @Param('id') id: string,
    @Query('limit') limit?: string,
    @Query('sinceRevision') sinceRevision?: string,
  ) {
    return this.projects.events(id, Number(limit ?? 200) || 200, Number(sinceRevision ?? 0) || 0);
  }

  @Post(':id/commands/batch')
  @HttpCode(200)
  @ApiOperation({ summary: '批量命令（预演或原子应用；revision 按命令条数递增）' })
  async commandBatch(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(commandBatchRequestSchema)) body: CommandBatchInput,
    @CurrentActor() actor: AuthenticatedActor,
    @Req() request: ApiRequest,
  ) {
    try {
      return await this.projects.commandBatch(id, body, actor, request.id);
    } catch (error) {
      // 领域门禁映射为 403：客户端据 code 定位提案与缺失命令，不再落到通用 400。
      if (error instanceof DomainError && error.code === 'APPROVAL_REQUIRED') {
        throw new ForbiddenException({
          code: error.code,
          message: error.message,
          details: error.details,
        });
      }
      throw error;
    }
  }

  @Post(':id/commands')
  @HttpCode(200)
  @ApiOperation({ summary: '执行命令（唯一写入口）' })
  async command(
    @Param('id') id: string,
    @Body(new ZodBodyPipe(commandRequestSchema)) body: CommandRequestInput,
    @CurrentActor() actor: AuthenticatedActor,
    @Req() request: ApiRequest,
  ) {
    return this.projects.command(id, body, actor, request.id);
  }

  @Get(':id/export')
  @ApiOperation({ summary: '导出 project-engine/v1 JSON' })
  async exportProject(@Param('id') id: string) {
    return this.projects.exportProject(id);
  }

  @Post(':id/import')
  @HttpCode(200)
  @ApiOperation({ summary: '整体导入（校验结构后替换）' })
  async importProject(@Param('id') id: string, @Body() body: unknown) {
    return this.projects.importProject(id, body);
  }
}
