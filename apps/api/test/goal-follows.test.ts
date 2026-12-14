import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import type { ApiConfig } from '../src/config/env.js';
import { PRISMA_CLIENT, PROJECT_REPOSITORY, USER_REPOSITORY } from '../src/tokens.js';
import { MemoryProjectRepository } from './fixtures/memory.repository.js';
import { MemoryUserRepository } from './fixtures/memory-user.repository.js';

const TOKEN = 'test-token-0123456789abcdef';

const config: ApiConfig = {
  host: '127.0.0.1',
  port: 0,
  databaseUrl: 'mysql://unused@127.0.0.1:23306/unused',
  apiToken: TOKEN,
  corsOrigins: true,
  logLevel: 'silent',
  sessionTtlDays: 7,
  cookieSecure: false,
  adminUsername: 'admin',
  adminPassword: 'test-password-123',
};

const auth = { authorization: `Bearer ${TOKEN}` };

interface InjectResult {
  statusCode: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

interface FollowRow {
  userId: string;
  projectId: string;
  goalId: string;
  createdAt: string;
}

/**
 * 目标跟进使用 Prisma 持久化；接口测试用只实现 goal / goalFollow 的内存替身，
 * 目标是否存在仍以 MemoryProjectRepository 里的真实项目状态为准。
 */
class FakeGoalFollowPrisma {
  readonly follows = new Map<string, FollowRow>();
  private seq = 0;

  constructor(private readonly projects: MemoryProjectRepository) {}

  goal = {
    findFirst: async ({ where }: { where: { id: string; projectId: string } }) => {
      const state = await this.projects.load(where.projectId);
      return state?.goals[where.id] ? { id: where.id } : null;
    },
  };

  goalFollow = {
    findMany: async ({
      where,
      select,
    }: {
      where: { projectId: string; userId: string };
      select?: { goalId: true };
    }) => {
      void select;
      return [...this.follows.values()]
        .filter((row) => row.projectId === where.projectId && row.userId === where.userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.goalId.localeCompare(b.goalId))
        .map((row) => ({ goalId: row.goalId }));
    },
    upsert: async ({
      where,
      create,
    }: {
      where: { userId_goalId: { userId: string; goalId: string } };
      create: FollowRow;
      update: Record<string, never>;
    }) => {
      const key = `${where.userId_goalId.userId}:${where.userId_goalId.goalId}`;
      if (!this.follows.has(key)) {
        this.follows.set(key, {
          ...create,
          createdAt: new Date(1700000000000 + this.seq++).toISOString(),
        });
      }
      return this.follows.get(key);
    },
    deleteMany: async ({ where }: { where: { projectId: string; goalId: string; userId: string } }) => {
      let count = 0;
      for (const [key, row] of this.follows) {
        if (row.projectId === where.projectId && row.goalId === where.goalId && row.userId === where.userId) {
          this.follows.delete(key);
          count += 1;
        }
      }
      return { count };
    },
  };
}

let app: NestFastifyApplication;
let projectId: string;
let goalId: string;
let ownerCookie: string;

function inject(options: {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  payload?: unknown;
}): Promise<InjectResult> {
  const instance = app.getHttpAdapter().getInstance();
  return instance.inject({
    method: options.method,
    url: options.url,
    headers: options.headers,
    payload: options.payload as never,
  }) as unknown as Promise<InjectResult>;
}

function sessionCookieOf(response: InjectResult): string {
  const raw = response.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const match = /hub_session=([^;]+)/.exec(String(value ?? ''));
  if (!match) throw new Error('登录响应里没有会话 cookie');
  return `hub_session=${match[1]}`;
}

async function login(username: string, password: string): Promise<string> {
  const response = await inject({
    method: 'POST',
    url: '/v1/auth/login',
    payload: { username, password },
  });
  expect(response.statusCode).toBe(200);
  return sessionCookieOf(response);
}

beforeAll(async () => {
  const projects = new MemoryProjectRepository();
  const prisma = new FakeGoalFollowPrisma(projects);

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot(config)],
  })
    .overrideProvider(PRISMA_CLIENT)
    .useValue(prisma)
    .overrideProvider(PROJECT_REPOSITORY)
    .useValue(projects)
    .overrideProvider(USER_REPOSITORY)
    .useValue(new MemoryUserRepository())
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  ownerCookie = await login('admin', 'test-password-123');
  const created = await inject({
    method: 'POST',
    url: '/v1/projects',
    headers: { cookie: ownerCookie },
    payload: { name: '目标跟进测试项目' },
  });
  expect(created.statusCode).toBe(201);
  projectId = (JSON.parse(created.body) as { id: string }).id;

  const goal = await inject({
    method: 'POST',
    url: `/v1/projects/${projectId}/commands`,
    headers: { cookie: ownerCookie },
    payload: {
      command: {
        type: 'create_goal',
        name: '持续跟进目标',
        content: '用于验证个人跟进列表',
        scope: 'longterm',
      },
    },
  });
  expect(goal.statusCode).toBe(200);
  const event = (JSON.parse(goal.body) as { events: { type: string; nodeId: string | null }[] }).events
    .find((item) => item.type === 'goal.created');
  if (!event?.nodeId) throw new Error('创建目标后没有返回 goal.created 事件');
  goalId = event.nodeId;
});

afterAll(async () => {
  await app.close();
});

describe('目标跟进', () => {
  it('初始列表为空，跟进后可见且重复跟进保持幂等', async () => {
    const initial = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/goal-follows`,
      headers: { cookie: ownerCookie },
    });
    expect(initial.statusCode).toBe(200);
    expect(JSON.parse(initial.body)).toEqual({ goalIds: [] });

    const first = await inject({
      method: 'PUT',
      url: `/v1/projects/${projectId}/goal-follows/${goalId}`,
      headers: { cookie: ownerCookie },
    });
    expect(first.statusCode).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ goalIds: [goalId] });

    const second = await inject({
      method: 'PUT',
      url: `/v1/projects/${projectId}/goal-follows/${goalId}`,
      headers: { cookie: ownerCookie },
    });
    expect(second.statusCode).toBe(200);
    expect(JSON.parse(second.body)).toEqual({ goalIds: [goalId] });

    const listed = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/goal-follows`,
      headers: { cookie: ownerCookie },
    });
    expect(JSON.parse(listed.body)).toEqual({ goalIds: [goalId] });
  });

  it('跟进列表按用户隔离，只读成员也可以维护自己的列表', async () => {
    const created = await inject({
      method: 'POST',
      url: '/v1/users',
      headers: { cookie: ownerCookie },
      payload: { username: 'follow-viewer', password: 'viewer-password-123', role: 'viewer' },
    });
    expect(created.statusCode).toBe(201);
    const viewerCookie = await login('follow-viewer', 'viewer-password-123');

    const viewerInitial = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/goal-follows`,
      headers: { cookie: viewerCookie },
    });
    expect(JSON.parse(viewerInitial.body)).toEqual({ goalIds: [] });

    const follow = await inject({
      method: 'PUT',
      url: `/v1/projects/${projectId}/goal-follows/${goalId}`,
      headers: { cookie: viewerCookie },
    });
    expect(follow.statusCode).toBe(200);
    expect(JSON.parse(follow.body)).toEqual({ goalIds: [goalId] });

    const ownerList = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/goal-follows`,
      headers: { cookie: ownerCookie },
    });
    expect(JSON.parse(ownerList.body)).toEqual({ goalIds: [goalId] });

    const removed = await inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}/goal-follows/${goalId}`,
      headers: { cookie: viewerCookie },
    });
    expect(removed.statusCode).toBe(200);
    expect(JSON.parse(removed.body)).toEqual({ goalIds: [] });

    const viewerFinal = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/goal-follows`,
      headers: { cookie: viewerCookie },
    });
    expect(JSON.parse(viewerFinal.body)).toEqual({ goalIds: [] });
  });

  it('不存在的目标返回 404', async () => {
    const response = await inject({
      method: 'PUT',
      url: `/v1/projects/${projectId}/goal-follows/goal_missing`,
      headers: { cookie: ownerCookie },
    });
    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body).error.code).toBe('GOAL_NOT_FOUND');
  });

  it('自动化 token 没有个人跟进列表', async () => {
    const response = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/goal-follows`,
      headers: auth,
    });
    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body).error.code).toBe('FORBIDDEN');
  });
});
