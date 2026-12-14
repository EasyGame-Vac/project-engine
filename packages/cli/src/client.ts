import type { Command, PlanDiff, ProjectState, ItemReadModel } from '@project-engine/core';
import type {
  DataStructure,
  DataStructureInput,
  ExperienceScenario,
  ExperienceScenarioInput,
  ProjectListItem,
  SessionUser,
  VersionQa,
  VersionQaInput,
} from '@project-engine/schema';

/** 兼容：旧调用方从 ./client.js 取这些类型，避免改动 resolve.ts / main.ts。 */
export type { ProjectListItem, SessionUser } from '@project-engine/schema';

export class HubError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HubError';
  }
}

export interface ClientOptions {
  apiUrl: string;
  token?: string;
  cookie?: string;
}

export interface CommandBatchStep {
  index: number;
  type: string;
  revision: number;
  events: Array<{ type: string; nodeId: string | null; projectRevision: number }>;
}

export interface CommandBatchResult {
  ok: boolean;
  dryRun: boolean;
  startRevision: number;
  revision: number;
  revisionDelta: number;
  commands: CommandBatchStep[];
  /** 实体级 before/after 变更集；旧版服务端可能不返回。 */
  diff?: PlanDiff;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
}

export class HubClient {
  constructor(private readonly options: ClientOptions) {}

  async request<T>(path: string, init: RequestOptions = {}): Promise<{ data: T; setCookie: string | null }> {
    // 空 body 的请求不能带 content-type，否则 Fastify 以 400 拒绝。
    const headers: Record<string, string> =
      init.method === 'POST' || init.method === 'PATCH' || init.body !== undefined
        ? { 'content-type': 'application/json' }
        : {};
    if (this.options.token) headers.authorization = `Bearer ${this.options.token}`;
    else if (this.options.cookie) headers.cookie = this.options.cookie;

    let response: Response;
    try {
      response = await fetch(`${this.options.apiUrl}${path}`, {
        method: init.method ?? 'GET',
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch (error) {
      throw new HubError('NETWORK', `无法连接 ${this.options.apiUrl}：${String(error)}`);
    }

    const text = await response.text();
    let body: unknown = null;
    if (text.length > 0) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        throw new HubError('BAD_RESPONSE', '后端返回的不是 JSON', response.status);
      }
    }

    if (!response.ok) {
      const error = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)
        ?.error;
      throw new HubError(
        error?.code ?? 'HTTP_ERROR',
        error?.message ?? `请求失败（HTTP ${response.status}）`,
        response.status,
        error?.details,
      );
    }

    const setCookie =
      typeof response.headers.getSetCookie === 'function'
        ? (response.headers.getSetCookie()[0] ?? null)
        : response.headers.get('set-cookie');
    return { data: body as T, setCookie };
  }

  async login(username: string, password: string): Promise<{ user: SessionUser; setCookie: string | null }> {
    return this.request<{ user: SessionUser }>('/v1/auth/login', {
      method: 'POST',
      body: { username, password },
    }).then((result) => ({ user: result.data.user, setCookie: result.setCookie }));
  }

  async logout(): Promise<void> {
    await this.request('/v1/auth/logout', { method: 'POST' });
  }

  async me(): Promise<SessionUser> {
    return this.request<{ user: SessionUser }>('/v1/auth/me').then((r) => r.data.user);
  }

  async listProjects(): Promise<ProjectListItem[]> {
    return this.request<{ projects: ProjectListItem[] }>('/v1/projects').then((r) => r.data.projects);
  }

  async createProject(name: string): Promise<{ id: string; revision: number; name: string }> {
    return this.request('/v1/projects', {
      method: 'POST',
      body: { name },
    }).then((r) => r.data as { id: string; revision: number; name: string });
  }

  async renameProject(id: string, patch: { name?: string }): Promise<{ name: string }> {
    return this.request(`/v1/projects/${id}`, { method: 'PATCH', body: patch }).then(
      (r) => (r.data as { project: { name: string } }).project,
    );
  }

  async getState(id: string): Promise<ProjectState> {
    return this.request<ProjectState>(`/v1/projects/${id}/state`).then((r) => r.data);
  }

  async view(id: string): Promise<{ tree: ItemReadModel; revision: number; strategyVersion: string }> {
    return this.request(`/v1/projects/${id}`).then(
      (r) => r.data as { tree: ItemReadModel; revision: number; strategyVersion: string },
    );
  }

  async events(id: string, limit = 50): Promise<unknown[]> {
    return this.request<{ events: unknown[] }>(
      `/v1/projects/${id}/events?limit=${limit}`,
    ).then((r) => r.data.events);
  }

  async command(
    id: string,
    command: Command,
    expectedRevision?: number,
  ): Promise<{ revision: number; events: unknown[] }> {
    return this.request(`/v1/projects/${id}/commands`, {
      method: 'POST',
      body: { command, ...(expectedRevision === undefined ? {} : { expectedRevision }) },
    }).then((r) => r.data as { revision: number; events: unknown[] });
  }

  async commandBatch(
    id: string,
    body: { commands: Command[]; expectedRevision?: number; dryRun?: boolean },
  ): Promise<CommandBatchResult> {
    return this.request<CommandBatchResult>(`/v1/projects/${id}/commands/batch`, {
      method: 'POST',
      body,
    }).then((r) => r.data);
  }

  async exportProject(id: string): Promise<unknown> {
    return this.request(`/v1/projects/${id}/export`).then((r) => r.data);
  }

  async importProject(id: string, body: unknown): Promise<unknown> {
    return this.request(`/v1/projects/${id}/import`, { method: 'POST', body }).then((r) => r.data);
  }

  async listDataStructures(projectId: string): Promise<DataStructure[]> {
    return this.request<{ structures: DataStructure[] }>(
      `/v1/projects/${projectId}/data-structures`,
    ).then((r) => r.data.structures);
  }

  async createDataStructure(projectId: string, input: DataStructureInput): Promise<DataStructure> {
    return this.request<{ structure: DataStructure }>(`/v1/projects/${projectId}/data-structures`, {
      method: 'POST',
      body: input,
    }).then((r) => r.data.structure);
  }

  async listExperienceScenarios(projectId: string, versionId?: string): Promise<ExperienceScenario[]> {
    const query = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
    return this.request<{ scenarios: ExperienceScenario[] }>(
      `/v1/projects/${projectId}/experience-scenarios${query}`,
    ).then((r) => r.data.scenarios);
  }

  async createExperienceScenario(
    projectId: string,
    input: ExperienceScenarioInput,
  ): Promise<ExperienceScenario> {
    return this.request<{ scenario: ExperienceScenario }>(
      `/v1/projects/${projectId}/experience-scenarios`,
      { method: 'POST', body: input },
    ).then((r) => r.data.scenario);
  }

  async updateExperienceScenario(
    projectId: string,
    id: string,
    input: Partial<ExperienceScenarioInput>,
  ): Promise<ExperienceScenario> {
    return this.request<{ scenario: ExperienceScenario }>(
      `/v1/projects/${projectId}/experience-scenarios/${id}`,
      { method: 'PATCH', body: input },
    ).then((r) => r.data.scenario);
  }

  async deleteExperienceScenario(projectId: string, id: string): Promise<void> {
    await this.request(`/v1/projects/${projectId}/experience-scenarios/${id}`, { method: 'DELETE' });
  }

  async listVersionQa(projectId: string, versionId?: string): Promise<VersionQa[]> {
    const query = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
    return this.request<{ entries: VersionQa[] }>(`/v1/projects/${projectId}/version-qa${query}`).then(
      (r) => r.data.entries,
    );
  }

  async createVersionQa(projectId: string, input: VersionQaInput): Promise<VersionQa> {
    return this.request<{ entry: VersionQa }>(`/v1/projects/${projectId}/version-qa`, {
      method: 'POST',
      body: input,
    }).then((r) => r.data.entry);
  }

  async updateVersionQa(
    projectId: string,
    id: string,
    input: Partial<VersionQaInput>,
  ): Promise<VersionQa> {
    return this.request<{ entry: VersionQa }>(`/v1/projects/${projectId}/version-qa/${id}`, {
      method: 'PATCH',
      body: input,
    }).then((r) => r.data.entry);
  }

  async deleteVersionQa(projectId: string, id: string): Promise<void> {
    await this.request(`/v1/projects/${projectId}/version-qa/${id}`, { method: 'DELETE' });
  }
}
