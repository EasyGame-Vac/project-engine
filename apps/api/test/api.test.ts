import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemReadModel } from '@project-engine/core';
import { AppModule } from '../src/app.module.js';
import type { ApiConfig } from '../src/config/env.js';
import { PRISMA_CLIENT, PROJECT_REPOSITORY, USER_REPOSITORY } from '../src/tokens.js';
import { MemoryProjectRepository } from './fixtures/memory.repository.js';
import { MemoryUserRepository } from './fixtures/memory-user.repository.js';

const TOKEN = 'test-token-0123456789abcdef';

const config: ApiConfig = {
  host: '127.0.0.1',
  port: 0,
  databaseUrl: 'mysql://unused@127.0.0.1:3306/unused',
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

let app: NestFastifyApplication;
let projectId: string;
let rootId: string;
let leafId: string;

function inject(options: {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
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

async function loginAs(username: string, password: string): Promise<InjectResult> {
  return inject({ method: 'POST', url: '/v1/auth/login', payload: { username, password } });
}

function sessionCookieOf(response: InjectResult): string {
  const raw = response.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const match = /hub_session=([^;]+)/.exec(String(value ?? ''));
  if (!match) throw new Error('登录响应里没有会话 cookie');
  return `hub_session=${match[1]}`;
}

function findLeaf(node: ItemReadModel): ItemReadModel {
  if (node.children.length === 0) return node;
  return findLeaf(node.children[0] as ItemReadModel);
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.forRoot(config)],
  })
    .overrideProvider(PRISMA_CLIENT)
    .useValue(null)
    .overrideProvider(PROJECT_REPOSITORY)
    .useValue(new MemoryProjectRepository())
    .overrideProvider(USER_REPOSITORY)
    .useValue(new MemoryUserRepository())
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const created = await inject({
    method: 'POST',
    url: '/v1/projects',
    headers: auth,
    payload: { name: '测试项目' },
  });
  projectId = (JSON.parse(created.body) as { id: string }).id;

  const state = await inject({
    method: 'GET',
    url: `/v1/projects/${projectId}/state`,
    headers: auth,
  });
  rootId = (JSON.parse(state.body) as { project: { rootId: string } }).project.rootId;

  for (const name of ['需求 A', '需求 B', '需求 C']) {
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/commands`,
      headers: auth,
      payload: {
        command: { type: 'create_node', parentId: rootId, input: { name, status: 'in_progress' } },
      },
    });
    expect(response.statusCode).toBe(200);
  }

  const withNodes = await inject({
    method: 'GET',
    url: `/v1/projects/${projectId}/state`,
    headers: auth,
  });
  const nodes = (JSON.parse(withNodes.body) as { items: Record<string, { id: string; name: string }> })
    .items;
  const byName = (name: string) => Object.values(nodes).find((node) => node.name === name)?.id as string;
  const first = byName('需求 A');
  const second = byName('需求 B');
  const third = byName('需求 C');
  leafId = first;

  await inject({
    method: 'POST',
    url: `/v1/projects/${projectId}/commands`,
    headers: auth,
    payload: { command: { type: 'set_progress', nodeId: first, value: 0.5 } },
  });
  await inject({
    method: 'POST',
    url: `/v1/projects/${projectId}/commands`,
    headers: auth,
    payload: { command: { type: 'set_progress', nodeId: second, value: 0 } },
  });
  await inject({
    method: 'POST',
    url: `/v1/projects/${projectId}/commands`,
    headers: auth,
    payload: { command: { type: 'set_progress', nodeId: third, value: 0 } },
  });
  await inject({
    method: 'POST',
    url: `/v1/projects/${projectId}/commands`,
    headers: auth,
    payload: { command: { type: 'add_dependency', prerequisiteId: first, dependentId: second } },
  });
});

afterAll(async () => {
  await app.close();
});

describe('health 与鉴权', () => {
  it('health 不需要登录', async () => {
    const response = await inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ ok: true });
  });

  it('业务接口缺少登录返回 401', async () => {
    const response = await inject({ method: 'GET', url: '/v1/projects' });
    expect(response.statusCode).toBe(401);
    expect(JSON.parse(response.body).error.code).toBe('UNAUTHORIZED');
  });

  it('token 错误返回 401', async () => {
    const response = await inject({
      method: 'GET',
      url: '/v1/projects',
      headers: { authorization: 'Bearer wrong-token-wrong-token' },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('登录与会话', () => {
  it('密码错误返回 401', async () => {
    const response = await loginAs('admin', 'wrong-password');
    expect(response.statusCode).toBe(401);
    expect(JSON.parse(response.body).error.code).toBe('INVALID_CREDENTIALS');
  });

  it('登录成功写入 HttpOnly 会话 Cookie，/me 返回当前用户', async () => {
    const login = await loginAs('admin', 'test-password-123');
    expect(login.statusCode).toBe(200);
    const setCookie = String(login.headers['set-cookie']);
    expect(setCookie).toContain('hub_session=');
    expect(setCookie.toLowerCase()).toContain('httponly');

    const me = await inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: { cookie: sessionCookieOf(login) },
    });
    expect(me.statusCode).toBe(200);
    const body = JSON.parse(me.body) as { user: { username: string; role: string } };
    expect(body.user).toMatchObject({ username: 'admin', role: 'owner' });
  });

  it('viewer 可以读，但不能写', async () => {
    const created = await inject({
      method: 'POST',
      url: '/v1/users',
      headers: auth,
      payload: { username: 'guest', password: 'guest-password-123', role: 'viewer' },
    });
    expect(created.statusCode).toBe(201);

    const cookie = sessionCookieOf(await loginAs('guest', 'guest-password-123'));

    const list = await inject({ method: 'GET', url: '/v1/projects', headers: { cookie } });
    expect(list.statusCode).toBe(200);

    const members = await inject({ method: 'GET', url: '/v1/users', headers: { cookie } });
    expect(members.statusCode).toBe(200);
    expect(
      (JSON.parse(members.body) as { users: { username: string }[] }).users.map((user) => user.username),
    ).toContain('guest');

    const createUser = await inject({
      method: 'POST',
      url: '/v1/users',
      headers: { cookie },
      payload: { username: 'nope', password: 'nope-password-123' },
    });
    expect(createUser.statusCode).toBe(403);

    const write = await inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/commands`,
      headers: { cookie },
      payload: { command: { type: 'set_progress', nodeId: leafId, value: 0.6 } },
    });
    expect(write.statusCode).toBe(403);
    expect(JSON.parse(write.body).error.code).toBe('FORBIDDEN');
  });

  it('重复用户名返回 409', async () => {
    const response = await inject({
      method: 'POST',
      url: '/v1/users',
      headers: auth,
      payload: { username: 'guest', password: 'another-password-123' },
    });
    expect(response.statusCode).toBe(409);
  });

  it('登录用户写入时，事件记录真实用户而不是共享 token', async () => {
    const cookie = sessionCookieOf(await loginAs('admin', 'test-password-123'));
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/commands`,
      headers: { cookie },
      payload: { command: { type: 'set_progress', nodeId: leafId, value: 0.3 } },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as { events: { actorId: string; actorType: string }[] };
    expect(body.events.at(-1)).toMatchObject({ actorType: 'user' });
    expect(body.events.at(-1)?.actorId).toMatch(/^user_/);
  });

  it('退出登录后会话立即失效', async () => {
    const cookie = sessionCookieOf(await loginAs('guest', 'guest-password-123'));
    const out = await inject({ method: 'POST', url: '/v1/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(200);

    const me = await inject({ method: 'GET', url: '/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });
});

describe('项目读写', () => {
  it('读模型包含根节点与派生进度', async () => {
    const detail = await inject({ method: 'GET', url: `/v1/projects/${projectId}`, headers: auth });
    expect(detail.statusCode).toBe(200);
    const view = JSON.parse(detail.body) as {
      readModel: { project: { name: string }; items: ItemReadModel[]; systems: unknown[]; versions: unknown[] };
      revision: number;
      strategyVersion: string;
      summary: { nodeCount: number };
    };
    expect(view.readModel.project.name).toBe('测试项目');
    expect(view.summary.nodeCount).toBeGreaterThanOrEqual(3);
    expect(view.readModel.items.length).toBeGreaterThan(0);
    expect(view.strategyVersion).toContain('cancelled=exclude');
  });

  it('命令写入后修订号递增，Bearer 记为 automation', async () => {
    const before = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/state`,
      headers: auth,
    });
    const beforeRevision = (JSON.parse(before.body) as { project: { revision: number } }).project
      .revision;

    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/commands`,
      headers: { ...auth, 'x-actor-id': 'forged-user' },
      payload: { command: { type: 'set_progress', nodeId: leafId, value: 0.55 } },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as {
      revision: number;
      events: { type: string; actorId: string; actorType: string }[];
    };
    expect(body.revision).toBe(beforeRevision + 1);
    expect(body.events.at(-1)).toMatchObject({
      type: 'item.progress_changed',
      actorId: 'automation',
      actorType: 'agent',
    });
  });

  it('非法状态流转返回 400 与领域错误码', async () => {
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/commands`,
      headers: auth,
      payload: { command: { type: 'complete_node', nodeId: leafId } },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code).toBe('INVALID_TRANSITION');
  });

  it('修订号不一致返回 409', async () => {
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/commands`,
      headers: auth,
      payload: {
        expectedRevision: 1,
        command: { type: 'set_progress', nodeId: leafId, value: 0.1 },
      },
    });
    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).error.code).toBe('VERSION_CONFLICT');
  });

  it('请求体不合法返回 400 并带字段路径', async () => {
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/commands`,
      headers: auth,
      payload: { command: { type: 'set_progress', nodeId: leafId, value: 5 } },
    });
    expect(response.statusCode).toBe(400);
    const body = JSON.parse(response.body) as { error: { code: string; details?: unknown } };
    expect(body.error.code).toBe('INVALID_ARGUMENT');
    expect(JSON.stringify(body.error.details)).toContain('issues');
  });

  it('不存在的项目返回 404', async () => {
    const response = await inject({ method: 'GET', url: '/v1/projects/nope', headers: auth });
    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body).error.code).toBe('PROJECT_NOT_FOUND');
  });

  it('GET /state 返回完整事实', async () => {
    const response = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/state`,
      headers: auth,
    });
    expect(response.statusCode).toBe(200);
    const state = JSON.parse(response.body) as {
      items: Record<string, { id: string; name: string }>;
      dependencies: unknown[];
      events: unknown[];
    };
    expect(Object.keys(state.items).length).toBeGreaterThanOrEqual(3);
    expect(state.dependencies).toHaveLength(1);
    expect(state.events.length).toBeGreaterThan(0);
  });

  it('导出后可原样导入', async () => {
    const exported = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/export`,
      headers: auth,
    });
    expect(exported.statusCode).toBe(200);
    const payload = JSON.parse(exported.body) as { schemaVersion: string };
    expect(payload.schemaVersion).toBe('project-engine/v2');

    const imported = await inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/import`,
      headers: auth,
      payload,
    });
    expect(imported.statusCode).toBe(200);

    const detail = await inject({ method: 'GET', url: `/v1/projects/${projectId}`, headers: auth });
    expect(detail.statusCode).toBe(200);
  });
});

describe('Agent 写入门禁', () => {
  let gateProjectId: string;
  let gateRootId: string;
  let completeNodeId: string;
  let otherNodeId: string;
  const proposalId = 'proposal-gate-1';
  const planId = 'plan-gate-1';

  async function createNode(name: string): Promise<string> {
    const created = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands`,
      headers: auth,
      payload: {
        command: { type: 'create_node', parentId: gateRootId, input: { name } },
      },
    });
    expect(created.statusCode).toBe(200);
    const state = await inject({
      method: 'GET',
      url: `/v1/projects/${gateProjectId}/state`,
      headers: auth,
    });
    const items = (JSON.parse(state.body) as { items: Record<string, { id: string; name: string }> })
      .items;
    const node = Object.values(items).find((item) => item.name === name);
    if (!node) throw new Error(`节点未创建：${name}`);
    return node.id;
  }

  async function changeStatus(nodeId: string, to: string): Promise<void> {
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands`,
      headers: auth,
      payload: { command: { type: 'change_status', nodeId, to } },
    });
    expect(response.statusCode).toBe(200);
  }

  async function currentRevision(): Promise<number> {
    const state = await inject({
      method: 'GET',
      url: `/v1/projects/${gateProjectId}/state`,
      headers: auth,
    });
    return (JSON.parse(state.body) as { project: { revision: number } }).project.revision;
  }

  beforeAll(async () => {
    const created = await inject({
      method: 'POST',
      url: '/v1/projects',
      headers: auth,
      payload: { name: '门禁项目' },
    });
    expect(created.statusCode).toBe(201);
    gateProjectId = (JSON.parse(created.body) as { id: string }).id;

    const state = await inject({
      method: 'GET',
      url: `/v1/projects/${gateProjectId}/state`,
      headers: auth,
    });
    gateRootId = (JSON.parse(state.body) as { project: { rootId: string } }).project.rootId;
    completeNodeId = await createNode('门禁完成事项');
    otherNodeId = await createNode('人类完成事项');
  });

  it('Agent 批次含 complete_node 但未引用提案时返回 APPROVAL_REQUIRED', async () => {
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: auth,
      payload: { commands: [{ type: 'complete_node', nodeId: completeNodeId }] },
    });

    expect(response.statusCode).toBe(403);
    const body = JSON.parse(response.body) as {
      error: {
        code: string;
        message: string;
        details?: {
          missingCommands?: Array<{ index: number; type: string; nodeId: string | null }>;
          nextCommand?: string;
        };
      };
    };
    expect(body.error.code).toBe('APPROVAL_REQUIRED');
    expect(body.error.message).toContain('complete_node');
    expect(body.error.message).toContain(completeNodeId);
    expect(body.error.message).toContain('缺失命令');
    expect(body.error.message).toContain('下一步');
    expect(body.error.details?.missingCommands?.[0]).toMatchObject({
      index: 0,
      type: 'complete_node',
      nodeId: completeNodeId,
    });
    expect(body.error.details?.nextCommand).toContain('plan propose');
  });

  it('人类 actor 的批次不受门禁影响', async () => {
    await changeStatus(otherNodeId, 'review');
    const cookie = sessionCookieOf(await loginAs('admin', 'test-password-123'));
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: { cookie },
      payload: { commands: [{ type: 'complete_node', nodeId: otherNodeId }] },
    });

    expect(response.statusCode).toBe(200);
    const state = await inject({
      method: 'GET',
      url: `/v1/projects/${gateProjectId}/state`,
      headers: auth,
    });
    const item = (JSON.parse(state.body) as { items: Record<string, { status: string }> }).items[
      otherNodeId
    ];
    expect(item?.status).toBe('completed');
  });

  it('提案未批准时拒绝，批准后仍需通过 complete_node 原有校验', async () => {
    const baselineRevision = await currentRevision();
    const recorded = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: auth,
      payload: {
        commands: [
          {
            type: 'record_proposal',
            proposalId,
            planId,
            baselineRevision,
            reason: '完成门禁事项',
            commands: [{ type: 'complete_node', nodeId: completeNodeId }],
            check: { blocking: 0, warning: 0, findings: [] },
            diff: { added: 0, updated: 0, removed: 0 },
          },
        ],
      },
    });
    expect(recorded.statusCode).toBe(200);

    const beforeApprove = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: auth,
      payload: {
        commands: [{ type: 'complete_node', nodeId: completeNodeId }],
        planId,
        reason: '完成门禁事项',
      },
    });
    expect(beforeApprove.statusCode).toBe(403);
    expect(JSON.parse(beforeApprove.body).error.code).toBe('APPROVAL_REQUIRED');
    expect(JSON.parse(beforeApprove.body).error.message).toContain('尚未批准');

    const cookie = sessionCookieOf(await loginAs('admin', 'test-password-123'));
    const approved = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: { cookie },
      payload: {
        commands: [{ type: 'resolve_proposal', proposalId, decision: 'approve' }],
      },
    });
    expect(approved.statusCode).toBe(200);

    // 提案已批准，但事项还没进入 review：门禁放行后仍由 complete_node 原校验拒绝。
    const notInReview = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: auth,
      payload: {
        commands: [{ type: 'complete_node', nodeId: completeNodeId }],
        planId,
        reason: '完成门禁事项',
      },
    });
    expect(notInReview.statusCode).toBe(400);
    expect(JSON.parse(notInReview.body).error.code).toBe('INVALID_TRANSITION');
  });

  it('已批准提案命令不匹配时拒绝，并定位两条命令', async () => {
    const response = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: auth,
      payload: {
        commands: [{ type: 'complete_node', nodeId: gateRootId }],
        planId,
        reason: '完成门禁事项',
      },
    });

    expect(response.statusCode).toBe(403);
    const body = JSON.parse(response.body) as {
      error: {
        code: string;
        message: string;
        details?: {
          missingCommands?: Array<{ nodeId: string | null }>;
          unsubmittedCommands?: Array<{ nodeId: string | null }>;
        };
      };
    };
    expect(body.error.code).toBe('APPROVAL_REQUIRED');
    expect(body.error.message).toContain('不一致');
    expect(body.error.message).toContain(gateRootId);
    expect(body.error.message).toContain(completeNodeId);
    expect(body.error.details?.missingCommands?.[0]?.nodeId).toBe(gateRootId);
    expect(body.error.details?.unsubmittedCommands?.[0]?.nodeId).toBe(completeNodeId);
  });

  it('已批准且命令匹配时应用成功，同一提案不能再次使用', async () => {
    await changeStatus(completeNodeId, 'review');
    const applied = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: auth,
      payload: {
        commands: [{ type: 'complete_node', nodeId: completeNodeId }],
        planId,
        reason: '完成门禁事项',
      },
    });
    expect(applied.statusCode).toBe(200);
    const appliedBody = JSON.parse(applied.body) as {
      commands: Array<{ type: string; events: Array<{ type: string; nodeId: string | null }> }>;
    };
    expect(appliedBody.commands[0]?.type).toBe('complete_node');
    expect(appliedBody.commands[0]?.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'item.completed', nodeId: completeNodeId }),
      ]),
    );

    const reused = await inject({
      method: 'POST',
      url: `/v1/projects/${gateProjectId}/commands/batch`,
      headers: auth,
      payload: {
        commands: [{ type: 'complete_node', nodeId: completeNodeId }],
        planId,
        reason: '完成门禁事项',
      },
    });
    expect(reused.statusCode).toBe(403);
    const body = JSON.parse(reused.body) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('APPROVAL_REQUIRED');
    expect(body.error.message).toContain('已应用');
    expect(body.error.message).toContain(proposalId);
  });
});

describe('多项目', () => {
  it('可以创建第二个项目并同时列出', async () => {
    const created = await inject({
      method: 'POST',
      url: '/v1/projects',
      headers: auth,
      payload: { name: '第二个项目' },
    });
    expect(created.statusCode).toBe(201);

    const list = await inject({ method: 'GET', url: '/v1/projects', headers: auth });
    const projects = (JSON.parse(list.body) as { projects: { id: string; name: string }[] })
      .projects;
    expect(projects.map((project) => project.name)).toEqual(
      expect.arrayContaining(['测试项目', '第二个项目']),
    );
  });

  it('可以重命名项目，且写入 project.updated 事件', async () => {
    const response = await inject({
      method: 'PATCH',
      url: `/v1/projects/${projectId}`,
      headers: auth,
      payload: { name: '测试项目（改名）' },
    });
    expect(response.statusCode).toBe(200);
    const view = JSON.parse(response.body) as {
      project: { name: string };
      events: { type: string }[];
    };
    expect(view.project.name).toBe('测试项目（改名）');
    const eventTypes = view.events.map((event) => event.type);
    expect(eventTypes).toContain('project.updated');
    expect(eventTypes).toContain('version.updated');

    const detail = await inject({
      method: 'GET',
      url: `/v1/projects/${projectId}`,
      headers: auth,
    });
    const renamedView = JSON.parse(detail.body) as { readModel: { project: { name: string } } };
    expect(renamedView.readModel.project.name).toBe('测试项目（改名）');

    const list = await inject({ method: 'GET', url: '/v1/projects', headers: auth });
    const names = (JSON.parse(list.body) as { projects: { name: string }[] }).projects.map(
      (project) => project.name,
    );
    expect(names).toContain('测试项目（改名）');
  });

  it('viewer 不能重命名项目', async () => {
    const cookie = sessionCookieOf(await loginAs('guest', 'guest-password-123'));
    const response = await inject({
      method: 'PATCH',
      url: `/v1/projects/${projectId}`,
      headers: { cookie },
      payload: { name: '不该生效' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('删除项目必须提供准确项目名，且删除后从列表消失', async () => {
    const created = await inject({
      method: 'POST',
      url: '/v1/projects',
      headers: auth,
      payload: { name: '待删除项目' },
    });
    const target = (JSON.parse(created.body) as { id: string }).id;

    const wrong = await inject({
      method: 'DELETE',
      url: `/v1/projects/${target}`,
      headers: auth,
      payload: { name: '错误名称' },
    });
    expect(wrong.statusCode).toBe(400);

    const deleted = await inject({
      method: 'DELETE',
      url: `/v1/projects/${target}`,
      headers: auth,
      payload: { name: '待删除项目' },
    });
    expect(deleted.statusCode).toBe(200);
    expect(JSON.parse(deleted.body)).toMatchObject({ id: target, name: '待删除项目' });

    const list = await inject({ method: 'GET', url: '/v1/projects', headers: auth });
    const names = (JSON.parse(list.body) as { projects: { name: string }[] }).projects.map(
      (project) => project.name,
    );
    expect(names).not.toContain('待删除项目');

    const gone = await inject({ method: 'GET', url: `/v1/projects/${target}/state`, headers: auth });
    expect(gone.statusCode).toBe(404);
  });

  it('非 owner 不能删除项目', async () => {
    const created = await inject({
      method: 'POST',
      url: '/v1/users',
      headers: auth,
      payload: { username: 'editor', password: 'editor-password-123', role: 'editor' },
    });
    expect(created.statusCode).toBe(201);
    const editorCookie = sessionCookieOf(await loginAs('editor', 'editor-password-123'));
    const response = await inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}`,
      headers: { cookie: editorCookie },
      payload: { name: '测试项目（改名）' },
    });
    expect(response.statusCode).toBe(403);
  });
});
