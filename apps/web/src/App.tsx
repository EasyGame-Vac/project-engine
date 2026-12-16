import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { DomainError, listGoals, type Command } from '@project-engine/core';
import { toProjectState } from '@project-engine/schema';
import { Drawer } from './components/Drawer';
import { LoginPage } from './components/LoginPage';
import { ProjectDialog } from './components/ProjectDialog';
import { Sidebar } from './components/Sidebar';
import { toWorkspace, type Workspace } from './data/workspace';
import { usePageFilters } from './hooks/usePageFilters';
import { api, apiBaseLabel, ApiError, type ProjectListItem, type SessionUser, type UserListItem } from './lib/api';
import { collect } from './lib/format';
import { createGoalProgressResolver } from './lib/goal-progress';
import { colorFor, registerMember } from './lib/members';
import { PAGES, type PageKey } from './pages';
import { DataStructurePage } from './pages/DataStructure';
import { DefectsPage } from './pages/Defects';
import { DevDocsPage } from './pages/DevDocs';
import { DevelopmentPage } from './pages/Development';
import { EvolutionPage } from './pages/Evolution';
import { GoalDetailPage } from './pages/GoalDetail';
import { InboxPage } from './pages/Inbox';
import { ItemsPage } from './pages/Items';
import { BriefPage } from './pages/Brief';
import { MissionPage } from './pages/Mission';
import { MemoryPage } from './pages/ProjectMemory';
import { ItemDetailPage } from './pages/ItemDetail';
import { OverviewPage } from './pages/Overview';
import { PlanReviewPage } from './pages/PlanReview';
import { ProjectInfoPage } from './pages/ProjectInfo';
import { ReportsPage } from './pages/Reports';
import { SettingsPage } from './pages/Settings';
import { SystemDetailPage } from './pages/SystemDetail';
import { SystemsPage } from './pages/Systems';
import { VersionsPage } from './pages/Versions';
import { RequirementsPage } from './pages/Requirements';
import { WorkPage } from './pages/Work';
import { allVersionViews, type PageProps } from './pages/shared';
import type { CreateNodeSpec, NodePatch, ProjectInfoInput } from './pages/shared';

type AuthState = 'checking' | 'anonymous' | 'ready';

/** 侧边栏可见页签是根视图；其它页面（详情、设置、带系统的开发视图）都进导航栈。 */
const ROOT_PAGES = new Set<PageKey>(PAGES.filter((item) => !item.hidden).map((item) => item.key));
/** 这些页面自身就是实体详情，selectedId 由页面消费，不能再叠一层 Drawer。 */
const DETAIL_PAGES = new Set<PageKey>([
  'itemDetail',
  'goalDetail',
  'systemDetail',
  'versions',
  'mission',
  'planReview',
  'brief',
  'work',
]);

interface NavEntry {
  page: PageKey;
  nodeId: string | null;
  systemId: string | null;
}

/** URL hash 保存当前页签、子系统与打开的节点，刷新后不再总回到概览。 */
function readLocation(): {
  page: PageKey;
  systemId: string | null;
  nodeId: string | null;
  routeParams: Record<string, string>;
} {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, search = ''] = raw.split('?');
  const params = new URLSearchParams(search);
  const known = PAGES.some((item) => item.key === path);
  const routeParams: Record<string, string> = {};
  for (const [key, value] of params) {
    if (key === 'system' || key === 'node' || value === '') continue;
    routeParams[key] = value;
  }
  return {
    page: (known ? path : 'overview') as PageKey,
    systemId: params.get('system'),
    nodeId: params.get('node'),
    routeParams,
  };
}

function describeError(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  if (caught instanceof ApiError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}

const ROLE_LABEL: Record<SessionUser['role'], string> = {
  owner: 'owner · 可管理成员',
  editor: 'editor · 可编辑',
  viewer: 'viewer · 只读',
};

type CachedIdentity = { id: string; displayName: string; role: SessionUser['role'] };

/**
 * 只读缓存「展示用」的身份与项目名，让刷新时的骨架能显示上次是谁、在哪个项目。
 * 权限判断始终以 /v1/auth/me 为准，缓存内容不参与任何鉴权决策。
 */
function readCachedIdentity(): CachedIdentity | null {
  try {
    const raw = localStorage.getItem('hub:identity');
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<CachedIdentity>;
    if (typeof value.displayName !== 'string') return null;
    const role = value.role;
    return {
      id: typeof value.id === 'string' ? value.id : '',
      displayName: value.displayName,
      role: role === 'owner' || role === 'editor' || role === 'viewer' ? role : 'viewer',
    };
  } catch {
    return null;
  }
}

function readCachedProjectName(): string {
  try {
    return localStorage.getItem('hub:projectName') ?? '';
  } catch {
    return '';
  }
}

function Boot({ text, detail, onRetry }: { text: string; detail?: string | null; onRetry?: () => void }) {
  const identity = readCachedIdentity();
  const projectName = readCachedProjectName();
  return (
    <div className="boot-shell" aria-busy="true" aria-label="正在加载研发中台">
      <aside className="boot-side">
        <div className="boot-brand boot-bar" />
        <div className="boot-nav">
          <i className="boot-bar" /><i className="boot-bar" /><i className="boot-bar" />
          <i className="boot-bar" /><i className="boot-bar" /><i className="boot-bar" />
          <i className="boot-bar" /><i className="boot-bar" />
        </div>
      </aside>
      <main className="boot-main">
        <div className="boot-head"><span className="boot-bar" /><span className="boot-bar" /></div>
        <div className="boot-cards"><i /><i /><i /><i /></div>
        <div className="boot-panels"><i /><i /></div>
        <p className="boot-hint">{text}</p>
        {projectName ? <p className="boot-hint">上次项目：{projectName}</p> : null}
        {identity ? <p className="boot-hint">上次登录：{identity.displayName}</p> : null}
        {detail ? <p className="notice notice-warn">{detail}</p> : null}
        {onRetry ? (
          <button type="button" className="primary" onClick={onRetry}>
            重试
          </button>
        ) : null}
      </main>
    </div>
  );
}

function CreateProjectScreen({
  onCreate,
  busy,
  error,
}: {
  onCreate: (name: string) => void;
  busy: boolean;
  error: string | null;
}) {
  const [name, setName] = useState('');

  return (
    <div className="boot">
      <form
        className="boot-card login-card"
        onSubmit={(event) => {
          event.preventDefault();
          onCreate(name.trim());
        }}
      >
        <div className="brand">创建第一个项目</div>
        <p className="muted small">后端还没有项目。创建后从目标树开始拆解。</p>
        <label className="field">
          <span>项目名称</span>
          <input value={name} onChange={(event) => setName(event.target.value)} autoFocus />
        </label>
        {error ? <p className="notice notice-warn">{error}</p> : null}
        <button type="submit" className="primary" disabled={busy || name.trim().length === 0}>
          {busy ? '创建中…' : '创建项目'}
        </button>
      </form>
    </div>
  );
}

export default function App() {
  const preferredProjectId = import.meta.env['VITE_PROJECT_ID'] as string | undefined;

  const [authState, setAuthState] = useState<AuthState>('checking');
  const [session, setSession] = useState<SessionUser | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [members, setMembers] = useState<UserListItem[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  /** 当前用户在当前项目跟进的目标 id；个人视图状态，不进入项目共享状态。 */
  const [followedGoalIds, setFollowedGoalIds] = useState<string[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<'create' | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [needsProject, setNeedsProject] = useState(false);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revision, bump] = useReducer((n: number) => n + 1, 0);
  const revisionRef = useRef<number | null>(null);
  useEffect(() => {
    revisionRef.current = workspace?.service.revision ?? null;
  }, [workspace]);

  // CLI / 其它端写入后由 SSE 推送 revision；本地已更新的跳过，避免重复重读。
  useEffect(() => {
    if (!projectId) return;
    return api.subscribeProject(projectId, (nextRevision) => {
      if (revisionRef.current !== null && nextRevision <= revisionRef.current) return;
      void api.loadState(projectId).then((state) => {
        revisionRef.current = state.project.revision;
        setWorkspace(toWorkspace(state));
        bump();
      }).catch(() => undefined);
    });
  }, [projectId]);

  const [initial] = useState(readLocation);
  const [page, setPage] = useState<PageKey>(initial.page);
  const [routeParams, setRouteParams] = useState<Record<string, string>>(initial.routeParams);
  const [pageResetKey, setPageResetKey] = useState(0);
  const [devSystemId, setDevSystemId] = useState<string | null>(initial.systemId);
  const [navStack, setNavStack] = useState<NavEntry[]>([]);
  const pageSearch = usePageFilters({
    scope: `search:${page}`,
    projectId: projectId ?? '',
    userId: session?.id ?? '',
    defaults: { query: '' },
  });
  const query = pageSearch.filters.query;
  const setQuery = (value: string) => pageSearch.setFilter('query', value);
  const [selectedId, setSelectedId] = useState<string | null>(initial.nodeId);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(routeParams)) {
      if (value) params.set(key, value);
    }
    if (devSystemId) params.set('system', devSystemId);
    if (selectedId) params.set('node', selectedId);
    const search = params.toString();
    const next = `#/${page}${search ? `?${search}` : ''}`;
    if (window.location.hash !== next) window.history.replaceState(null, '', next);
  }, [page, devSystemId, selectedId, routeParams]);

  useEffect(() => {
    const onHashChange = () => {
      const loc = readLocation();
      setPage(loc.page);
      setDevSystemId(loc.systemId);
      setSelectedId(loc.nodeId);
      setRouteParams(loc.routeParams);
      setNavStack([]);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const readModel = useMemo(
    () => (workspace ? workspace.service.itemTree() : null),
    [workspace, revision],
  );
  const flat = useMemo(() => (readModel ? collect(readModel) : []), [readModel]);
  const followedGoals = useMemo(() => {
    if (!workspace) return [];
    const byId = new Map(listGoals(workspace.service.state).map((goal) => [goal.id, goal]));
    const resolveProgress = createGoalProgressResolver(workspace.service.state);
    return followedGoalIds.flatMap((id) => {
      const goal = byId.get(id);
      return goal
        ? [{ id: goal.id, name: goal.name, status: goal.status, progress: resolveProgress(goal.id).progress }]
        : [];
    });
  }, [workspace, revision, followedGoalIds]);
  const selected = useMemo(() => {
    if (!selectedId) return null;
    // 版本是独立实体，不在事项树里；点版本时用版本视图供 Drawer 展示。
    return (
      flat.find((node) => node.id === selectedId) ??
      (workspace ? allVersionViews(workspace).find((node) => node.id === selectedId) ?? null : null)
    );
  }, [selectedId, flat, workspace]);

  const adoptSession = (user: SessionUser) => {
    setSession(user);
    registerMember({ id: user.id, name: user.displayName, color: '#4f46e5', role: user.role });
    try {
      localStorage.setItem(
        'hub:identity',
        JSON.stringify({ id: user.id, displayName: user.displayName, role: user.role }),
      );
    } catch {
      /* 隐私模式下不可写，忽略 */
    }
    setAuthState('ready');
  };

  useEffect(() => {
    void (async () => {
      try {
        adoptSession(await api.me());
      } catch {
        setAuthState('anonymous');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMembers = useCallback(async () => {
    try {
      const users = await api.listUsers();
      setMembers(users);
      for (const user of users) {
        registerMember({
          id: user.id,
          name: user.displayName,
          color: colorFor(user.displayName),
          role: user.role,
        });
      }
    } catch {
      // 非 owner 不能读成员列表；界面按「无成员信息」降级，不阻塞项目操作。
      setMembers([]);
    }
  }, []);

  useEffect(() => {
    if (authState !== 'ready') return;
    void loadMembers();
  }, [authState, loadMembers]);

  const persistProject = (id: string, name: string) => {
    try {
      localStorage.setItem('hub:project', id);
      localStorage.setItem('hub:projectName', name);
    } catch {
      /* 隐私模式下不可写，忽略 */
    }
  };

  const loadRemote = useCallback(
    async (selectId?: string) => {
      setLoading(true);
      try {
        const list = await api.listProjects();
        setProjects(list);
        if (list.length === 0) {
          setNeedsProject(true);
          setWorkspace(null);
          setProjectId(null);
          setFollowedGoalIds([]);
          setError(null);
          return;
        }
        setNeedsProject(false);

        const stored = (() => {
          try {
            return localStorage.getItem('hub:project');
          } catch {
            return null;
          }
        })();
        const id =
          selectId ??
          list.find((project) => project.id === preferredProjectId)?.id ??
          list.find((project) => project.id === stored)?.id ??
          list[0]?.id;
        if (!id) throw new ApiError('NO_PROJECT', '没有可用项目', 0);

        const state = await api.loadState(id);
        setProjectId(id);
        setWorkspace(toWorkspace(state));
        persistProject(id, list.find((project) => project.id === id)?.name ?? '');
        setError(null);
        try {
          setFollowedGoalIds(await api.listGoalFollows(id));
        } catch (caught) {
          // 跟进列表是个人辅助视图；加载失败仍可使用项目，但必须把失败原因暴露出来。
          setFollowedGoalIds([]);
          setError(`跟进目标加载失败：${describeError(caught)}`);
        }
      } catch (caught) {
        if (caught instanceof ApiError && caught.status === 401) {
          setAuthState('anonymous');
        } else {
          setError(describeError(caught));
        }
      } finally {
        setLoading(false);
      }
    },
    [preferredProjectId],
  );

  useEffect(() => {
    if (authState === 'ready') void loadRemote();
  }, [authState, loadRemote]);

  const onLogin = async (username: string, password: string) => {
    setLoginError(null);
    try {
      adoptSession(await api.login(username, password));
    } catch (caught) {
      setLoginError(describeError(caught));
    }
  };

  const onLogout = () => {
    void (async () => {
      try {
        await api.logout();
      } catch {
        /* 会话可能已过期 */
      }
      setSession(null);
      setWorkspace(null);
      setProjectId(null);
      setFollowedGoalIds([]);
      setNeedsProject(false);
      setAuthState('anonymous');
      try {
        localStorage.removeItem('hub:identity');
        localStorage.removeItem('hub:projectName');
      } catch {
        /* 隐私模式下不可写，忽略 */
      }
    })();
  };

  const onCreateProject = (name: string) => {
    setCreating(true);
    setDialogError(null);
    void (async () => {
      try {
        const created = await api.createProject(name);
        setDialog(null);
        await loadRemote(created.id);
      } catch (caught) {
        setDialogError(describeError(caught));
      } finally {
        setCreating(false);
      }
    })();
  };

  const onSaveProjectInfo = async (info: ProjectInfoInput) => {
    if (!projectId || !workspace) return;
    const state = workspace.service.state;
    const rootId = state.project.rootId;
    const existing = state.items[rootId]?.metadata ?? {};
    const changed = info.name !== state.project.name;

    // 先写根节点（项目本身）的介绍信息；再同步项目级名称，最后重新拉取。项目目标不在此处修改。
    await api.sendCommand(
      projectId,
      {
        type: 'update_node',
        nodeId: rootId,
        patch: {
          metadata: {
            ...existing,
            gitUrl: info.gitUrl,
            intro: info.intro,
            links: info.links,
          },
        },
      },
    );
    if (changed) await api.updateProject(projectId, { name: info.name });
    setError(null);
    await loadRemote(projectId);
  };

  const onDeleteProject = async (id: string, name: string) => {
    await api.deleteProject(id, name);
    try {
      if (localStorage.getItem('hub:project') === id) {
        localStorage.removeItem('hub:project');
        localStorage.removeItem('hub:projectName');
      }
    } catch {
      /* 隐私模式下不可写，忽略 */
    }
    setError(null);
    setPage('overview');
    setSelectedId(null);
    setDialog(null);
    const remaining = projects.filter((project) => project.id !== id);
    await loadRemote(remaining[0]?.id);
  };

  const onCommand = (command: Command) => {
    if (!projectId || !workspace) return;
    void (async () => {
      try {
        // 不传全局 revision：它是项目级乐观锁，任何客户端写入都会让别人本地状态过期，
        // 对「改个状态/优先级」这类命令没有业务价值，只会制造 VERSION_CONFLICT。
        // 真正的校验在领域层（状态机、验收、不变量），服务端会基于当前修订号执行。
        await api.sendCommand(projectId, command);
        const state = await api.loadState(projectId);
        setWorkspace(toWorkspace(state));
        setError(null);
        bump();
      } catch (caught) {
        if (caught instanceof ApiError && caught.status === 401) {
          setAuthState('anonymous');
        } else {
          setError(describeError(caught));
          // 失败后本地状态可能已落后（别的端写入），刷新一次，避免后续命令继续冲突。
          void onReload().catch(() => undefined);
        }
        bump();
      }
    })();
  };

  const onReload = async (): Promise<void> => {
    if (!projectId) return;
    const state = await api.loadState(projectId);
    setWorkspace(toWorkspace(state));
    bump();
    await loadMembers();
  };

  /**
   * 顺序执行多条命令。前一条成功、后一条失败时，已写入的步骤不会自动撤销；
   * 错误上带 applied（已成功步数），由调用页面决定是否发补偿命令并提示。
   */
  const onRunCommands = async (commands: readonly Command[]): Promise<void> => {
    if (!projectId) throw new ApiError('NO_PROJECT', '还没有项目，无法执行命令', 0);
    let applied = 0;
    try {
      for (const command of commands) {
        await api.sendCommand(projectId, command);
        applied += 1;
      }
      const state = await api.loadState(projectId);
      setWorkspace(toWorkspace(state));
      setError(null);
      bump();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        setAuthState('anonymous');
      } else {
        setError(describeError(caught));
        await onReload().catch(() => undefined);
        bump();
      }
      const wrapped = caught instanceof Error ? caught : new Error(String(caught));
      (wrapped as Error & { applied?: number }).applied = applied;
      throw wrapped;
    }
  };

  const onToggleGoalFollow = async (goalId: string, followed: boolean): Promise<void> => {
    if (!projectId) throw new ApiError('NO_PROJECT', '还没有项目，无法设置跟进目标', 0);
    try {
      const goalIds = followed
        ? await api.followGoal(projectId, goalId)
        : await api.unfollowGoal(projectId, goalId);
      setFollowedGoalIds(goalIds);
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
      throw caught;
    }
  };

  /** 侧边栏跟进目标：进入目标详情，并把当前视图压栈，返回时回到原页面。 */
  const openFollowedGoal = (goalId: string) => {
    if (page === 'goalDetail' && selectedId === goalId) return;
    setNavStack((prev) => [...prev, { page, nodeId: selectedId, systemId: devSystemId }]);
    setPage('goalDetail');
    setRouteParams({});
    setDevSystemId(null);
    setSelectedId(goalId);
  };

  const onCreateNode = async (spec: CreateNodeSpec): Promise<string> => {
    if (!projectId) throw new ApiError('NO_PROJECT', '还没有项目，无法创建节点', 0);
    const result = await api.sendCommand(projectId, {
      type: 'create_node',
      parentId: spec.parentId,
      input: {
        name: spec.name,
        ...(spec.goal ? { goal: spec.goal } : {}),
        ...(spec.type ? { type: spec.type } : {}),
        ...(spec.weight === undefined ? {} : { weight: spec.weight }),
        ...(spec.owner ? { owner: spec.owner } : {}),
        ...(spec.start ? { plannedStart: spec.start } : {}),
        ...(spec.due ? { plannedEnd: spec.due } : {}),
        ...(spec.status ? { status: spec.status } : {}),
        ...(spec.workflowType ? { workflowType: spec.workflowType } : {}),
        ...(spec.metadata ? { metadata: spec.metadata } : {}),
        ...(spec.systemIds?.length ? { systemIds: spec.systemIds } : {}),
      },
    });
    const created = result.events.find((event) => event.type === 'item.created');
    await onReload();
    if (!created?.nodeId) {
      throw new ApiError('NO_NODE_ID', '节点已创建，但后端没有返回新节点 id', 0);
    }
    return created.nodeId;
  };

  const onUpdateNode = async (nodeId: string, patch: NodePatch): Promise<void> => {
    if (!projectId) throw new ApiError('NO_PROJECT', '还没有项目，无法修改节点', 0);
    const corePatch = {
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.goal === undefined ? {} : { goal: patch.goal }),
      ...(patch.type === undefined ? {} : { type: patch.type }),
      ...(patch.owner === undefined ? {} : { owner: patch.owner }),
      ...(patch.plannedStart === undefined ? {} : { plannedStart: patch.plannedStart }),
      ...(patch.plannedEnd === undefined ? {} : { plannedEnd: patch.plannedEnd }),
      ...(patch.metadata === undefined ? {} : { metadata: patch.metadata }),
    };
    if (Object.keys(corePatch).length > 0) {
      await api.sendCommand(projectId, { type: 'update_node', nodeId, patch: corePatch });
    }
    if (patch.weight !== undefined) {
      await api.sendCommand(projectId, { type: 'set_weight', nodeId, weight: patch.weight });
    }
    await onReload();
  };

  const onAddCriterion = async (nodeId: string, description: string): Promise<void> => {
    if (!projectId) throw new ApiError('NO_PROJECT', '还没有项目，无法添加验收条件', 0);
    await api.sendCommand(projectId, { type: 'add_criterion', nodeId, description });
    await onReload();
  };

  const onImport = (text: string) => {
    if (!projectId) {
      setError('还没有项目，无法导入');
      return;
    }
    void (async () => {
      try {
        const parsed: unknown = JSON.parse(text);
        const state = toProjectState(parsed);
        await api.importProject(projectId, parsed);
        const fresh = await api.loadState(projectId);
        setWorkspace(toWorkspace(fresh));
        setSelectedId(null);
        setPage('overview');
        setError(null);
        bump();
        void state;
      } catch (caught) {
        setError(describeError(caught));
      }
    })();
  };

  if (authState === 'checking') return <Boot text={`正在连接后端 ${apiBaseLabel} …`} />;
  if (authState === 'anonymous') {
    return <LoginPage onLogin={onLogin} error={loginError} apiBase={apiBaseLabel} />;
  }
  if (needsProject) {
    return <CreateProjectScreen onCreate={onCreateProject} busy={creating} error={error} />;
  }
  if (!workspace || !readModel || !session) {
    return (
      <Boot
        text={loading ? `正在连接后端 ${apiBaseLabel} …` : '未能加载项目'}
        detail={loading ? null : error}
        onRetry={loading ? undefined : () => void loadRemote()}
      />
    );
  }

  // 统一的详情跳转：侧边根视图清栈，其它页面把当前视图压栈，返回时原路退回。
  const navigateTo = (key: PageKey, nodeId?: string) => {
    if (ROOT_PAGES.has(key)) setNavStack([]);
    else setNavStack((prev) => [...prev, { page, nodeId: selectedId, systemId: devSystemId }]);
    setPage(key);
    setRouteParams({});
    setDevSystemId(null);
    setSelectedId(nodeId ?? null);
  };

  const updateRouteParams = (updates: Record<string, string | null>) => {
    setRouteParams((previous) => {
      const next = { ...previous };
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === '') delete next[key];
        else next[key] = value;
      }
      return next;
    });
  };

  /** 所有列表/表格的行点击都走这里，按实体类型打开对应详情页，不再一半走 Drawer、一半走页面。 */
  const openEntityById = (nodeId: string) => {
    const state = workspace.service.state;
    if (state.goals?.[nodeId]) navigateTo('goalDetail', nodeId);
    else if (state.items?.[nodeId]) navigateTo('itemDetail', nodeId);
    else if (state.systems?.[nodeId]) navigateTo('systemDetail', nodeId);
    else if (state.versions?.[nodeId]) navigateTo('versions');
  };

  const pageProps: PageProps = {
    workspace,
    me: { id: session.id, name: session.displayName, role: session.role },
    members,
    query,
    onQuery: setQuery,
    onOpen: openEntityById,
    onNavigate: navigateTo,
    routeParams,
    onUpdateRouteParams: updateRouteParams,
    onBack: () => {
      if (navStack.length === 0) {
        setPage('overview');
        setSelectedId(null);
        setDevSystemId(null);
        return;
      }
      const target = navStack[navStack.length - 1]!;
      setNavStack(navStack.slice(0, -1));
      setPage(target.page);
      setSelectedId(target.nodeId);
      setDevSystemId(target.systemId);
    },
    onCommand,
    onRunCommands,
    onImport,
    followedGoalIds,
    onToggleGoalFollow,
    onCreateNode,
    onUpdateNode,
    onAddCriterion,
    onSaveProjectInfo,
    onDeleteProject,
    onOpenSystem: (id) => {
      if (id) {
        setNavStack((prev) => [...prev, { page, nodeId: selectedId, systemId: devSystemId }]);
        setPage('development');
        setDevSystemId(id);
        setSelectedId(null);
        return;
      }
      // 关闭系统视图 = 出栈，回到打开它之前的界面。
      if (navStack.length === 0) {
        setDevSystemId(null);
        return;
      }
      const target = navStack[navStack.length - 1]!;
      setNavStack(navStack.slice(0, -1));
      setPage(target.page);
      setSelectedId(target.nodeId);
      setDevSystemId(target.systemId);
    },
    devSystemId,
    selectedNodeId: selectedId,
    onReload,
  };

  const renderPage = () => {
    switch (page) {
      case 'project':
        return <ProjectInfoPage {...pageProps} />;
      case 'projectSettings':
        return <ProjectInfoPage {...pageProps} mode="settings" />;
      case 'versions':
        return <VersionsPage {...pageProps} />;
      case 'requirements':
        return <RequirementsPage {...pageProps} />;
      case 'mission':
        return <MissionPage {...pageProps} />;
      case 'inbox':
        return <InboxPage {...pageProps} />;
      case 'memory':
        return <MemoryPage {...pageProps} />;
      case 'goalDetail':
        return <GoalDetailPage {...pageProps} />;
      case 'systemDetail':
        return <SystemDetailPage {...pageProps} />;
      case 'evolution':
        return <EvolutionPage {...pageProps} />;
      case 'overview':
        return <OverviewPage {...pageProps} />;
      case 'development':
        return <DevelopmentPage {...pageProps} />;
      case 'items':
        return <ItemsPage {...pageProps} />;
      case 'brief':
        return <BriefPage {...pageProps} />;
      case 'work':
        return <WorkPage {...pageProps} />;
      case 'planReview':
        return <PlanReviewPage {...pageProps} />;
      case 'itemDetail':
        return <ItemDetailPage {...pageProps} />;
      case 'systems':
        return <SystemsPage {...pageProps} />;
      case 'defects':
        return <DefectsPage {...pageProps} />;
      // 日志、手册、设置都落在同一个设置界面里，仅初始分区不同；key 保证切换入口时重置分区。
      case 'logs':
        return <SettingsPage key="logs" {...pageProps} initialSection="logs" />;
      case 'devdocs':
        return <DevDocsPage {...pageProps} />;
      case 'datastruct':
        return <DataStructurePage {...pageProps} />;
      case 'manual':
        return <SettingsPage key="manual" {...pageProps} initialSection="manual" />;
      case 'reports':
        return <ReportsPage {...pageProps} />;
      case 'settings':
        return <SettingsPage key="settings" {...pageProps} />;
      default: {
        const exhaustive: never = page;
        throw new Error(`未知页面：${String(exhaustive)}`);
      }
    }
  };

  const openDefects = Object.values(workspace.service.state.items).filter(
    (node) =>
      node.type === 'defect' &&
      node.deletedAt === null &&
      node.status !== 'completed' &&
      node.status !== 'cancelled',
  ).length;

  return (
    <div className="app">
      <Sidebar
        active={page}
        onSelect={(key) => {
          setPage(key);
          setRouteParams({});
          setSelectedId(null);
          setNavStack([]);
          setDevSystemId(null);
          setPageResetKey((value) => value + 1);
        }}
        badges={openDefects > 0 ? { defects: openDefects } : undefined}
        projects={projects}
        currentProjectId={projectId ?? ''}
        currentRevision={workspace.service.state.project.revision}
        followedGoals={followedGoals}
        activeGoalId={page === 'goalDetail' ? selectedId : null}
        onOpenGoal={openFollowedGoal}
        menuOpen={menuOpen}
        onToggleMenu={() => setMenuOpen((open) => !open)}
        onSelectProject={(id) => {
          setMenuOpen(false);
          setSelectedId(null);
          setRouteParams({});
          void loadRemote(id);
        }}
        onCreateProject={() => {
          setMenuOpen(false);
          setDialogError(null);
          setSelectedId(null);
          setDialog('create');
        }}
        onOpenProjectInfo={() => {
          setMenuOpen(false);
          setRouteParams({});
          setNavStack([]);
          setPage('project');
          setSelectedId(null);
          setPageResetKey((value) => value + 1);
        }}
        onOpenProjectSettings={() => {
          setMenuOpen(false);
          setRouteParams({});
          setNavStack([]);
          setPage('projectSettings');
          setSelectedId(null);
          setPageResetKey((value) => value + 1);
        }}
        onOpenSettings={() => {
          setMenuOpen(false);
          setRouteParams({});
          setNavStack([]);
          setPage('settings');
          setSelectedId(null);
          setPageResetKey((value) => value + 1);
        }}
        user={{ name: session.displayName, role: ROLE_LABEL[session.role] }}
        onLogout={onLogout}
      />

      <div className="main">
        {error ? (
          <div className="banner">
            <span>{error}</span>
            <button type="button" className="link-button" onClick={() => setError(null)}>
              关闭
            </button>
          </div>
        ) : null}

        <div className="content" key={`${page}:${pageResetKey}`}>
          {selected && !DETAIL_PAGES.has(page) ? (
            <Drawer
              key={selected.id}
              node={selected}
              isRoot={selected.id === workspace.service.rootId}
              allNodes={flat}
              systems={workspace.service.readModel().systems}
              onCommand={onCommand}
              onUpdateNode={onUpdateNode}
              onClose={() => setSelectedId(null)}
            />
          ) : (
            renderPage()
          )}
        </div>
      </div>

      {dialog ? (
        <ProjectDialog
          title="新建项目"
          description="新项目从空目标树开始，创建后自动切换过去。"
          submitLabel="创建"
          busy={creating}
          error={dialogError}
          onSubmit={(name) => onCreateProject(name)}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
