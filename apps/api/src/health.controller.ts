import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from './common/public.decorator.js';
import { PROJECT_REPOSITORY } from './tokens.js';
import type { ProjectRepository } from './projects/repository.js';

@ApiTags('health')
@Controller()
export class HealthController {
  constructor(@Inject(PROJECT_REPOSITORY) private readonly repository: ProjectRepository) {}

  @Public()
  @Get('health')
  health() {
    return { ok: true, time: new Date().toISOString() };
  }
}
