import { Body, Controller, ForbiddenException, Get, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentActor } from '../common/actor.js';
import { ZodBodyPipe } from '../common/zod.pipe.js';
import { AuthService } from './auth.service.js';
import { createUserSchema, type CreateUserInput } from './schemas.js';
import type { AuthenticatedActor } from './types.js';

@ApiTags('users')
@Controller('v1/users')
export class UsersController {
  constructor(private readonly auth: AuthService) {}

  @Get()
  @ApiOperation({ summary: '成员列表（所有登录成员可读，用于负责人选择）' })
  async list() {
    return { users: await this.auth.listUsers() };
  }

  @Post()
  @ApiOperation({ summary: '创建成员（仅 owner）' })
  async create(
    @CurrentActor() actor: AuthenticatedActor,
    @Body(new ZodBodyPipe(createUserSchema)) body: CreateUserInput,
  ) {
    this.requireOwner(actor);
    return this.auth.createUser(body);
  }

  private requireOwner(actor: AuthenticatedActor): void {
    if (actor.role !== 'owner') {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '只有 owner 可以管理成员' });
    }
  }
}
