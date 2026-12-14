import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { canWrite, type AuthenticatedActor } from '../auth/types.js';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { PRISMA_CLIENT } from '../tokens.js';
import type {
  CreateExperienceScenarioInput,
  UpdateExperienceScenarioInput,
} from './schemas.js';

export interface ExperienceScenarioRecord {
  id: string;
  projectId: string;
  versionId: string;
  title: string;
  description: string;
  steps: string[];
  goalRef: string;
  goalId: string | null;
  /** 场景与目标多对多：一个场景可由多个目标共同实现，一个目标可支撑多个场景。 */
  goalIds: string[];
  systemIds: string[];
  /** true 表示 systemIds 已显式维护；false 时系统仍按目标→事项推导。 */
  systemIdsExplicit: boolean;
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface ExperienceScenarioRow {
  id: string;
  projectId: string;
  versionId: string;
  title: string;
  description: string;
  steps: unknown;
  goalRef: string;
  goalId: string | null;
  goalIds: unknown;
  systemIds: unknown;
  systemIdsExplicit: boolean;
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** 版本体验场景存储：落 experience_scenarios 表，按项目 + 版本隔离。 */
@Injectable()
export class ExperienceScenariosService {
  constructor(@Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient) {}

  async list(projectId: string, versionId?: string): Promise<ExperienceScenarioRecord[]> {
    const rows = await this.prisma.experienceScenario.findMany({
      where: { projectId, ...(versionId ? { versionId } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((row) => toRecord(row as unknown as ExperienceScenarioRow));
  }

  async create(
    projectId: string,
    input: CreateExperienceScenarioInput,
    actor: AuthenticatedActor,
  ): Promise<ExperienceScenarioRecord> {
    this.requireWrite(actor);
    const now = new Date().toISOString();
    const record: ExperienceScenarioRecord = {
      id: randomUUID(),
      projectId,
      versionId: input.versionId,
      title: input.title,
      description: input.description ?? '',
      steps: input.steps ?? [],
      goalRef: input.goalRef ?? '',
      goalId: input.goalId ?? null,
      goalIds: input.goalIds ?? [],
      systemIds: input.systemIds ?? [],
      systemIdsExplicit: input.systemIds !== undefined,
      sortOrder: (await this.list(projectId, input.versionId)).length,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    };
    await this.prisma.experienceScenario.create({ data: toData(record) });
    return record;
  }

  async update(
    projectId: string,
    id: string,
    input: UpdateExperienceScenarioInput,
    actor: AuthenticatedActor,
  ): Promise<ExperienceScenarioRecord> {
    this.requireWrite(actor);
    const existing = await this.requireScenario(projectId, id);
    const next: ExperienceScenarioRecord = {
      ...existing,
      ...(input.versionId === undefined ? {} : { versionId: input.versionId }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.steps === undefined ? {} : { steps: input.steps }),
      ...(input.goalRef === undefined ? {} : { goalRef: input.goalRef }),
      ...(input.goalId === undefined ? {} : { goalId: input.goalId }),
      ...(input.goalIds === undefined ? {} : { goalIds: input.goalIds }),
      ...(input.systemIds === undefined ? {} : { systemIds: input.systemIds, systemIdsExplicit: true }),
      updatedAt: new Date().toISOString(),
    };
    await this.prisma.experienceScenario.update({ where: { id }, data: toData(next) });
    return next;
  }

  async remove(projectId: string, id: string, actor: AuthenticatedActor): Promise<void> {
    this.requireWrite(actor);
    await this.requireScenario(projectId, id);
    await this.prisma.experienceScenario.delete({ where: { id } });
  }

  private async requireScenario(projectId: string, id: string): Promise<ExperienceScenarioRecord> {
    const row = (await this.list(projectId)).find((item) => item.id === id);
    if (!row) {
      throw new NotFoundException({
        code: 'EXPERIENCE_SCENARIO_NOT_FOUND',
        message: `体验场景不存在：${id}`,
      });
    }
    return row;
  }

  private requireWrite(actor: AuthenticatedActor): void {
    if (!canWrite(actor.role)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '只读成员不能维护体验场景' });
    }
  }
}

function toRecord(row: ExperienceScenarioRow): ExperienceScenarioRecord {
  return {
    ...row,
    steps: Array.isArray(row.steps) ? (row.steps as string[]) : [],
    goalIds: Array.isArray(row.goalIds) ? (row.goalIds as string[]) : [],
    systemIds: Array.isArray(row.systemIds) ? (row.systemIds as string[]) : [],
    systemIdsExplicit: row.systemIdsExplicit === true,
  };
}

function toData(record: ExperienceScenarioRecord): Prisma.ExperienceScenarioUncheckedCreateInput {
  return {
    ...record,
    steps: record.steps as unknown as object,
    goalIds: record.goalIds as unknown as object,
    systemIds: record.systemIds as unknown as object,
  };
}
