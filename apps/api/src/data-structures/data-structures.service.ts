import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DataStructureField } from '@project-engine/schema';
import { canWrite, type AuthenticatedActor } from '../auth/types.js';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { PRISMA_CLIENT } from '../tokens.js';
import type { CreateDataStructureInput, UpdateDataStructureInput } from './schemas.js';

export interface DataStructureRecord {
  id: string;
  projectId: string;
  category: string;
  name: string;
  location: string;
  description: string;
  fields: DataStructureField[];
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface DataStructureRow {
  id: string;
  projectId: string;
  category: string;
  name: string;
  location: string;
  description: string;
  fields: unknown;
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** 项目数据结构存储：落 data_structures 表，按项目隔离。 */
@Injectable()
export class DataStructuresService {
  constructor(@Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient) {}

  async list(projectId: string): Promise<DataStructureRecord[]> {
    const rows = await this.prisma.dataStructure.findMany({
      where: { projectId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((row) => toRecord(row as unknown as DataStructureRow));
  }

  async create(
    projectId: string,
    input: CreateDataStructureInput,
    actor: AuthenticatedActor,
  ): Promise<DataStructureRecord> {
    this.requireWrite(actor);
    const now = new Date().toISOString();
    const record: DataStructureRecord = {
      id: randomUUID(),
      projectId,
      category: input.category,
      name: input.name,
      location: input.location ?? '',
      description: input.description ?? '',
      fields: input.fields ?? [],
      sortOrder: (await this.list(projectId)).length,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    };
    await this.prisma.dataStructure.create({ data: toData(record) });
    return record;
  }

  async update(
    projectId: string,
    id: string,
    input: UpdateDataStructureInput,
    actor: AuthenticatedActor,
  ): Promise<DataStructureRecord> {
    this.requireWrite(actor);
    const existing = await this.requireStructure(projectId, id);
    const next: DataStructureRecord = {
      ...existing,
      ...(input.category === undefined ? {} : { category: input.category }),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.location === undefined ? {} : { location: input.location }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.fields === undefined ? {} : { fields: input.fields }),
      updatedAt: new Date().toISOString(),
    };
    await this.prisma.dataStructure.update({ where: { id }, data: toData(next) });
    return next;
  }

  async remove(projectId: string, id: string, actor: AuthenticatedActor): Promise<void> {
    this.requireWrite(actor);
    await this.requireStructure(projectId, id);
    await this.prisma.dataStructure.delete({ where: { id } });
  }

  private async requireStructure(projectId: string, id: string): Promise<DataStructureRecord> {
    const row = (await this.list(projectId)).find((item) => item.id === id);
    if (!row) {
      throw new NotFoundException({ code: 'DATA_STRUCTURE_NOT_FOUND', message: `数据结构不存在：${id}` });
    }
    return row;
  }

  private requireWrite(actor: AuthenticatedActor): void {
    if (!canWrite(actor.role)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '只读成员不能维护数据结构' });
    }
  }
}

function toRecord(row: DataStructureRow): DataStructureRecord {
  return {
    ...row,
    fields: Array.isArray(row.fields) ? (row.fields as DataStructureField[]) : [],
  };
}

function toData(record: DataStructureRecord): Prisma.DataStructureUncheckedCreateInput {
  return { ...record, fields: record.fields as unknown as object };
}
