import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { canWrite, type AuthenticatedActor } from '../auth/types.js';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { PRISMA_CLIENT } from '../tokens.js';
import type { CreateVersionQaInput, UpdateVersionQaInput } from './schemas.js';

export interface VersionQaRow {
  id: string;
  projectId: string;
  versionId: string;
  question: string;
  answer: string;
  relatedRef: string;
  confirmed: boolean;
  sortOrder: number;
  createdBy: string;
  updatedBy: string;
  confirmedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 版本 Q&A 存储：落 version_qa 表，按项目 + 版本隔离。 */
@Injectable()
export class VersionQaService {
  constructor(@Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient) {}

  async list(projectId: string, versionId?: string): Promise<VersionQaRow[]> {
    const rows = await this.prisma.versionQa.findMany({
      where: { projectId, ...(versionId ? { versionId } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows as unknown as VersionQaRow[];
  }

  async create(
    projectId: string,
    input: CreateVersionQaInput,
    actor: AuthenticatedActor,
  ): Promise<VersionQaRow> {
    this.requireWrite(actor);
    const now = new Date().toISOString();
    const record: VersionQaRow = {
      id: randomUUID(),
      projectId,
      versionId: input.versionId,
      question: input.question,
      answer: input.answer ?? '',
      relatedRef: input.relatedRef ?? '',
      confirmed: input.confirmed ?? false,
      sortOrder: (await this.list(projectId, input.versionId)).length,
      createdBy: actor.id,
      updatedBy: actor.id,
      confirmedBy: input.confirmed ? actor.id : null,
      createdAt: now,
      updatedAt: now,
    };
    await this.prisma.versionQa.create({ data: toData(record) });
    return record;
  }

  async update(
    projectId: string,
    id: string,
    input: UpdateVersionQaInput,
    actor: AuthenticatedActor,
  ): Promise<VersionQaRow> {
    this.requireWrite(actor);
    const existing = await this.requireEntry(projectId, id);
    const confirmed = input.confirmed ?? existing.confirmed;
    const next: VersionQaRow = {
      ...existing,
      ...(input.versionId === undefined ? {} : { versionId: input.versionId }),
      ...(input.question === undefined ? {} : { question: input.question }),
      ...(input.answer === undefined ? {} : { answer: input.answer }),
      ...(input.relatedRef === undefined ? {} : { relatedRef: input.relatedRef }),
      confirmed,
      // 从未确认变成已确认时记录确认人；取消确认则清空。
      confirmedBy:
        confirmed === existing.confirmed
          ? existing.confirmedBy
          : confirmed
            ? actor.id
            : null,
      updatedBy: actor.id,
      updatedAt: new Date().toISOString(),
    };
    await this.prisma.versionQa.update({ where: { id }, data: toData(next) });
    return next;
  }

  async remove(projectId: string, id: string, actor: AuthenticatedActor): Promise<void> {
    this.requireWrite(actor);
    await this.requireEntry(projectId, id);
    await this.prisma.versionQa.delete({ where: { id } });
  }

  private async requireEntry(projectId: string, id: string): Promise<VersionQaRow> {
    const row = (await this.list(projectId)).find((item) => item.id === id);
    if (!row) {
      throw new NotFoundException({
        code: 'VERSION_QA_NOT_FOUND',
        message: `版本 Q&A 不存在：${id}`,
      });
    }
    return row;
  }

  private requireWrite(actor: AuthenticatedActor): void {
    if (!canWrite(actor.role)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '只读成员不能维护版本 Q&A' });
    }
  }
}

function toData(record: VersionQaRow): Prisma.VersionQaUncheckedCreateInput {
  return {
    id: record.id,
    projectId: record.projectId,
    versionId: record.versionId,
    question: record.question,
    answer: record.answer,
    relatedRef: record.relatedRef,
    confirmed: record.confirmed,
    sortOrder: record.sortOrder,
    createdBy: record.createdBy,
    updatedBy: record.updatedBy,
    confirmedBy: record.confirmedBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
