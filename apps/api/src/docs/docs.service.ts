import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { canWrite, type AuthenticatedActor } from '../auth/types.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { PRISMA_CLIENT } from '../tokens.js';
import type { CreateDevDocInput, UpdateDevDocInput } from './schemas.js';

export interface DevDocRecord {
  id: string;
  projectId: string;
  title: string;
  kind: string;
  content: string;
  url: string;
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScannedDoc {
  /** 相对仓库根的路径，只记路径，不读正文 */
  path: string;
  title: string;
}

export interface ImportFolderResult {
  imported: number;
  skipped: number;
  docs: DevDocRecord[];
}

const MAX_SCAN_FILES = 500;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.zcode', '.lubanctl']);

/** 开发文档存储：落 dev_docs 表（仅 MySQL 模式）。 */
@Injectable()
export class DocsService {
  constructor(@Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient) {}

  async list(projectId: string): Promise<DevDocRecord[]> {
    const rows = await this.prisma.devDoc.findMany({
      where: { projectId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map(toRecord);
  }

  /** 读取本地 md 正文；仅允许读取仓库内路径，防止路径穿越读取任意文件。 */
  async content(projectId: string, id: string): Promise<{ content: string }> {
    const doc = await this.requireDoc(projectId, id);
    if (doc.kind !== 'local') return { content: doc.content };
    const root = findRepoRoot();
    const target = resolve(root, doc.url);
    if (!doc.url || !withinRepo(root, target)) {
      throw new BadRequestException({
        code: 'INVALID_ARGUMENT',
        message: '文档路径必须位于仓库内',
      });
    }
    try {
      return { content: await readFile(target, 'utf8') };
    } catch {
      throw new NotFoundException({ code: 'DOC_FILE_NOT_FOUND', message: `无法读取文档文件：${doc.url}` });
    }
  }

  /** 扫描仓库内文件夹下的 md 路径，不读正文、不写库。 */
  async scan(folder: string): Promise<ScannedDoc[]> {
    const root = findRepoRoot();
    const target = resolve(root, folder);
    if (!withinRepo(root, target)) {
      throw new BadRequestException({
        code: 'INVALID_ARGUMENT',
        message: '文件夹必须位于仓库内，不能指向外部路径',
      });
    }
    const files: ScannedDoc[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        throw new BadRequestException({
          code: 'FOLDER_NOT_FOUND',
          message: `无法读取文件夹：${folder}`,
        });
      }
      for (const entry of entries) {
        if (SKIP_DIRS.has(entry.name)) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          files.push({
            path: relative(root, full).split(sep).join('/'),
            title: entry.name.replace(/\.md$/i, ''),
          });
          if (files.length >= MAX_SCAN_FILES) return;
        }
      }
    };
    await walk(target);
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** 扫描并批量导入；按来源路径去重，重复导入只补新增文件。 */
  async importFolder(
    projectId: string,
    folder: string,
    actor: AuthenticatedActor,
  ): Promise<ImportFolderResult> {
    this.requireWrite(actor);
    const files = await this.scan(folder);
    const seen = new Set((await this.list(projectId)).map((doc) => doc.url));
    const created: DevDocRecord[] = [];
    let skipped = 0;
    for (const file of files) {
      if (seen.has(file.path)) {
        skipped += 1;
        continue;
      }
      created.push(
        await this.create(
          projectId,
          { title: file.title, kind: 'local', url: file.path },
          actor,
        ),
      );
      seen.add(file.path);
    }
    return { imported: created.length, skipped, docs: created };
  }

  async create(
    projectId: string,
    input: CreateDevDocInput,
    actor: AuthenticatedActor,
  ): Promise<DevDocRecord> {
    this.requireWrite(actor);
    const now = new Date().toISOString();
    const record: DevDocRecord = {
      id: randomUUID(),
      projectId,
      title: input.title,
      kind: input.kind,
      content: input.kind === 'remote' ? (input.content ?? '') : '',
      url: (input.url ?? '').trim(),
      sortOrder: (await this.list(projectId)).length,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    };
    await this.prisma.devDoc.create({ data: record });
    return record;
  }

  async update(
    projectId: string,
    id: string,
    input: UpdateDevDocInput,
    actor: AuthenticatedActor,
  ): Promise<DevDocRecord> {
    this.requireWrite(actor);
    const existing = await this.requireDoc(projectId, id);
    const next: DevDocRecord = {
      ...existing,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.kind === undefined ? {} : { kind: input.kind }),
      ...(input.content === undefined ? {} : { content: input.content }),
      ...(input.url === undefined ? {} : { url: input.url }),
      updatedAt: new Date().toISOString(),
    };
    if (next.kind === 'remote' && next.content.trim() === '') {
      throw new BadRequestException({ code: 'INVALID_ARGUMENT', message: '远端文档的正文不能为空' });
    }
    if (next.kind === 'local' && next.url.trim() === '') {
      throw new BadRequestException({ code: 'INVALID_ARGUMENT', message: '本地文档需要填写路径' });
    }
    await this.prisma.devDoc.update({
      where: { id },
      data: {
        title: next.title,
        kind: next.kind,
        content: next.content,
        url: next.url,
        updatedAt: next.updatedAt,
      },
    });
    return next;
  }

  async remove(projectId: string, id: string, actor: AuthenticatedActor): Promise<void> {
    this.requireWrite(actor);
    await this.requireDoc(projectId, id);
    await this.prisma.devDoc.delete({ where: { id } });
  }

  private async requireDoc(projectId: string, id: string): Promise<DevDocRecord> {
    const doc = (await this.list(projectId)).find((row) => row.id === id);
    if (!doc) {
      throw new NotFoundException({ code: 'DOC_NOT_FOUND', message: `开发文档不存在：${id}` });
    }
    return doc;
  }

  private requireWrite(actor: AuthenticatedActor): void {
    if (!canWrite(actor.role)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '只读成员不能维护开发文档' });
    }
  }
}

interface DevDocRow {
  id: string;
  projectId: string;
  title: string;
  kind: string;
  content: string;
  url: string;
  sortOrder: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

function toRecord(row: DevDocRow): DevDocRecord {
  return { ...row };
}

/** 以仓库根为基准解析文件夹；允许用 PROJECT_ENGINE_DOCS_ROOT 显式指定根。 */
function findRepoRoot(): string {
  const start = resolve(process.env['PROJECT_ENGINE_DOCS_ROOT'] ?? process.cwd());
  let current = start;
  for (;;) {
    if (existsSync(join(current, '.git')) || existsSync(join(current, 'AGENTS.md'))) return current;
    const parent = resolve(current, '..');
    if (parent === current) return start;
    current = parent;
  }
}

function withinRepo(root: string, target: string): boolean {
  return target === root || target.startsWith(root + sep);
}
