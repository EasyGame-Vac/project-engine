import type { Command, PlanDiff, PlanStep, ProjectState } from '@project-engine/core';
import type {
  CommandEvent,
  CommandResult,
  DataStructure,
  DataStructureInput,
  DevDoc,
  DevDocInput,
  ExperienceScenario,
  ExperienceScenarioInput,
  ImportFolderResult,
  ProjectListItem,
  ScannedDoc,
  SessionUser,
  UserListItem,
  VersionQa,
  VersionQaInput,
} from '@project-engine/schema';

/** 兼容：页面原来从本模块取这些类型，继续从此处导出。 */
export type {
  CommandEvent,
  CommandResult,
  DataStructure,
  DataStructureField,
  DataStructureInput,
  DevDoc,
  DevDocInput,
  ImportFolderResult,
  ProjectListItem,
  ScannedDoc,
  SessionUser,
  UserListItem,
  ExperienceScenario,
  VersionQa,
  VersionQaInput,
} from '@project-engine/schema';

const base = ((import.meta.env['VITE_API_URL'] as string | undefined) ?? '').replace(/\/$/, '');

export const apiBaseLabel = base || '同源';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    /** 后端错误里的结构化细节，例如批量命令失败的 commandIndex / commandType。 */
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      ...init,
      credentials: 'include',
      headers: {
        // 无 body 的请求（GET/DELETE）不能带 content-type，否则 Fastify 会以 400 拒绝空 body。
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError('NETWORK', `无法连接后端：${apiBaseLabel}`, 0);
  }

  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      throw new ApiError('BAD_RESPONSE', '后端返回的不是 JSON', response.status);
    }
  }

  if (!response.ok) {
    const error = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)
      ?.error;
    throw new ApiError(
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? `请求失败（HTTP ${response.status}）`,
      response.status,
      error?.details,
    );
  }
  return body as T;
}

/** 本机记录由 Vite 开发服务器从 ~/.rdhub/local.json 读取，不经过数据库。 */
export interface LocalProjectInfo {
  localPath: string | null;
  localDocs: { path: string; title: string }[];
}

export async function localInfo(projectId: string): Promise<LocalProjectInfo> {
  try {
    const response = await fetch(`/local-info.json?project=${encodeURIComponent(projectId)}`, {
      cache: 'no-store',
    });
    if (!response.ok) return { localPath: null, localDocs: [] };
    const data = (await response.json()) as Partial<LocalProjectInfo>;
    return {
      localPath: typeof data.localPath === 'string' && data.localPath ? data.localPath : null,
      localDocs: Array.isArray(data.localDocs) ? data.localDocs : [],
    };
  } catch {
    return { localPath: null, localDocs: [] };
  }
}

/** 本地文档正文也从本机文件读取，不经过数据库。 */
export async function localDocContent(projectId: string, path: string): Promise<string> {
  const query = new URLSearchParams({ project: projectId, path });
  try {
    const response = await fetch(`/local-doc-content.json?${query.toString()}`, { cache: 'no-store' });
    if (!response.ok) return '';
    const data = (await response.json()) as { content?: unknown };
    return typeof data.content === 'string' ? data.content : '';
  } catch {
    return '';
  }
}

/** 本地文档的写操作由开发服务器调用 CLI 完成，不写数据库。 */
export interface LocalScanFile {
  path: string;
  title: string;
}

async function localDocAction(body: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch('/local-doc-action.json', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as { ok?: boolean; error?: string; result?: Record<string, unknown> };
  if (!response.ok || data.ok !== true) throw new ApiError('LOCAL', data.error ?? '本机操作失败', response.status);
  return data.result ?? {};
}

export function addLocalDoc(projectId: string, path: string, title: string): Promise<Record<string, unknown>> {
  return localDocAction({ action: 'add', project: projectId, path, title });
}

export function removeLocalDoc(projectId: string, path: string): Promise<Record<string, unknown>> {
  return localDocAction({ action: 'rm', project: projectId, path });
}

export function importLocalDocs(projectId: string, dir: string): Promise<number> {
  return localDocAction({ action: 'import', project: projectId, dir }).then((result) => Number(result.added ?? 0));
}

export function scanLocalDocs(dir: string): Promise<LocalScanFile[]> {
  return localDocAction({ action: 'scan', dir }).then((result) => (result.files as LocalScanFile[]) ?? []);
}

/** 批量命令的响应：与 CLI `rdhub apply --json` 是同一份服务端结果。 */
export interface CommandBatchResult {
  ok: boolean;
  dryRun: boolean;
  startRevision: number;
  revision: number;
  revisionDelta: number;
  commands: PlanStep[];
  /** 实体级 before/after 变更集；旧版服务端可能不返回。 */
  diff?: PlanDiff;
}

export const api = {
  me(): Promise<SessionUser> {
    return request<{ user: SessionUser }>('/v1/auth/me').then((result) => result.user);
  },

  login(username: string, password: string): Promise<SessionUser> {
    return request<{ user: SessionUser }>('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }).then((result) => result.user);
  },

  logout(): Promise<unknown> {
    return request('/v1/auth/logout', { method: 'POST' });
  },

  listProjects(): Promise<ProjectListItem[]> {
    return request<{ projects: ProjectListItem[] }>('/v1/projects').then((result) => result.projects);
  },

  createProject(name: string): Promise<{ id: string }> {
    return request<{ id: string }>('/v1/projects', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },

  /** 物理删除项目；name 必须与当前项目名一致，服务端二次校验。 */
  deleteProject(projectId: string, name: string): Promise<{ id: string; name: string }> {
    return request(`/v1/projects/${projectId}`, {
      method: 'DELETE',
      body: JSON.stringify({ name }),
    });
  },

  loadState(projectId: string): Promise<ProjectState> {
    return request<ProjectState>(`/v1/projects/${projectId}/state`);
  },

  /** 当前登录用户在本项目跟进的目标 id；顺序为最近跟进优先。 */
  listGoalFollows(projectId: string): Promise<string[]> {
    return request<{ goalIds: string[] }>(`/v1/projects/${projectId}/goal-follows`).then(
      (result) => result.goalIds,
    );
  },

  followGoal(projectId: string, goalId: string): Promise<string[]> {
    return request<{ goalIds: string[] }>(
      `/v1/projects/${projectId}/goal-follows/${encodeURIComponent(goalId)}`,
      { method: 'PUT' },
    ).then((result) => result.goalIds);
  },

  unfollowGoal(projectId: string, goalId: string): Promise<string[]> {
    return request<{ goalIds: string[] }>(
      `/v1/projects/${projectId}/goal-follows/${encodeURIComponent(goalId)}`,
      { method: 'DELETE' },
    ).then((result) => result.goalIds);
  },

  /**
   * expectedRevision 是给脚本等需要强一致性的调用方用的；Web UI 不要传，
   * 否则别的端写入一次就会让本地状态过期，触发无意义的 VERSION_CONFLICT。
   */
  sendCommand(projectId: string, command: Command, expectedRevision?: number): Promise<CommandResult> {
    return request<CommandResult>(`/v1/projects/${projectId}/commands`, {
      method: 'POST',
      body: JSON.stringify({ command, ...(expectedRevision === undefined ? {} : { expectedRevision }) }),
    });
  },

  /**
   * 批量命令：dryRun 只做服务端预览，不落库。
   * 应用时必须传与预览相同的 expectedRevision，由服务端乐观锁兜住预览后的并发写入。
   */
  commandBatch(
    projectId: string,
    body: { commands: Command[]; expectedRevision?: number; dryRun?: boolean },
  ): Promise<CommandBatchResult> {
    return request<CommandBatchResult>(`/v1/projects/${projectId}/commands/batch`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  /** SSE：订阅项目变更。同源 EventSource 自动带会话 Cookie；返回关闭函数。 */
  subscribeProject(projectId: string, onRevision: (revision: number) => void): () => void {
    const source = new EventSource(`${base}/v1/projects/${projectId}/stream`);
    source.addEventListener('revision', (event) => {
      const data = JSON.parse((event as MessageEvent<string>).data) as { revision: number };
      onRevision(data.revision);
    });
    return () => source.close();
  },

  importProject(projectId: string, body: unknown): Promise<unknown> {
    return request(`/v1/projects/${projectId}/import`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateProject(projectId: string, patch: { name?: string }): Promise<unknown> {
    return request(`/v1/projects/${projectId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  listUsers(): Promise<UserListItem[]> {
    return request<{ users: UserListItem[] }>('/v1/users').then((result) => result.users);
  },

  createUser(input: {
    username: string;
    password: string;
    displayName?: string;
    role?: 'owner' | 'editor' | 'viewer';
  }): Promise<UserListItem> {
    return request<UserListItem>('/v1/users', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listDataStructures(projectId: string): Promise<DataStructure[]> {
    return request<{ structures: DataStructure[] }>(`/v1/projects/${projectId}/data-structures`).then(
      (result) => result.structures,
    );
  },

  createDataStructure(projectId: string, input: DataStructureInput): Promise<DataStructure> {
    return request<{ structure: DataStructure }>(`/v1/projects/${projectId}/data-structures`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((result) => result.structure);
  },

  updateDataStructure(
    projectId: string,
    id: string,
    input: Partial<DataStructureInput>,
  ): Promise<DataStructure> {
    return request<{ structure: DataStructure }>(`/v1/projects/${projectId}/data-structures/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }).then((result) => result.structure);
  },

  deleteDataStructure(projectId: string, id: string): Promise<void> {
    return request<void>(`/v1/projects/${projectId}/data-structures/${id}`, { method: 'DELETE' });
  },

  listExperienceScenarios(projectId: string, versionId: string): Promise<ExperienceScenario[]> {
    const query = new URLSearchParams({ versionId });
    return request<{ scenarios: ExperienceScenario[] }>(
      `/v1/projects/${projectId}/experience-scenarios?${query.toString()}`,
    ).then((result) => result.scenarios);
  },

  createExperienceScenario(
    projectId: string,
    input: ExperienceScenarioInput,
  ): Promise<ExperienceScenario> {
    return request<{ scenario: ExperienceScenario }>(
      `/v1/projects/${projectId}/experience-scenarios`,
      { method: 'POST', body: JSON.stringify(input) },
    ).then((result) => result.scenario);
  },

  updateExperienceScenario(
    projectId: string,
    id: string,
    input: Partial<ExperienceScenarioInput>,
  ): Promise<ExperienceScenario> {
    return request<{ scenario: ExperienceScenario }>(
      `/v1/projects/${projectId}/experience-scenarios/${id}`,
      { method: 'PATCH', body: JSON.stringify(input) },
    ).then((result) => result.scenario);
  },

  deleteExperienceScenario(projectId: string, id: string): Promise<void> {
    return request<void>(`/v1/projects/${projectId}/experience-scenarios/${id}`, {
      method: 'DELETE',
    });
  },

  listVersionQa(projectId: string, versionId?: string): Promise<VersionQa[]> {
    const query = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
    return request<{ entries: VersionQa[] }>(`/v1/projects/${projectId}/version-qa${query}`).then(
      (result) => result.entries,
    );
  },

  createVersionQa(projectId: string, input: VersionQaInput): Promise<VersionQa> {
    return request<{ entry: VersionQa }>(`/v1/projects/${projectId}/version-qa`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((result) => result.entry);
  },

  updateVersionQa(
    projectId: string,
    id: string,
    input: Partial<VersionQaInput>,
  ): Promise<VersionQa> {
    return request<{ entry: VersionQa }>(`/v1/projects/${projectId}/version-qa/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }).then((result) => result.entry);
  },

  deleteVersionQa(projectId: string, id: string): Promise<void> {
    return request<void>(`/v1/projects/${projectId}/version-qa/${id}`, { method: 'DELETE' });
  },

  listDocs(projectId: string): Promise<DevDoc[]> {
    return request<{ docs: DevDoc[] }>(`/v1/projects/${projectId}/docs`).then((result) => result.docs);
  },

  docContent(projectId: string, id: string): Promise<string> {
    return request<{ content: string }>(`/v1/projects/${projectId}/docs/${id}/content`).then(
      (result) => result.content,
    );
  },

  createDoc(projectId: string, input: DevDocInput): Promise<DevDoc> {
    return request<{ doc: DevDoc }>(`/v1/projects/${projectId}/docs`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((result) => result.doc);
  },

  updateDoc(projectId: string, id: string, input: Partial<DevDocInput>): Promise<DevDoc> {
    return request<{ doc: DevDoc }>(`/v1/projects/${projectId}/docs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }).then((result) => result.doc);
  },

  deleteDoc(projectId: string, id: string): Promise<unknown> {
    return request(`/v1/projects/${projectId}/docs/${id}`, { method: 'DELETE' });
  },

  scanDocs(projectId: string, folder: string): Promise<ScannedDoc[]> {
    return request<{ files: ScannedDoc[] }>(`/v1/projects/${projectId}/docs/scan`, {
      method: 'POST',
      body: JSON.stringify({ folder }),
    }).then((result) => result.files);
  },

  importFolderDocs(projectId: string, folder: string): Promise<ImportFolderResult> {
    return request<ImportFolderResult>(`/v1/projects/${projectId}/docs/import-folder`, {
      method: 'POST',
      body: JSON.stringify({ folder }),
    });
  },
};
