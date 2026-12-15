import { Inject, Injectable, Logger, NotFoundException, ConflictException, BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  DomainError,
  ProjectCalculator,
  assertAgentBatchApproved,
  commit,
  createProject,
  createSystemContext,
  draftEvent,
  execute,
  exportProject,
  simulatePlan,
  type ItemReadModel,
  type PlanDiff,
  type PlanStep,
  type ProjectReadModel,
  type ProjectState,
} from '@project-engine/core';
import {
  commandBatchRequestSchema,
  commandRequestSchema,
  createProjectSchema,
  parseProjectExport,
  toProjectState,
  type DeleteProjectInput,
  type ParsedCommand,
  type UpdateProjectInput,
} from '@project-engine/schema';
import type { z } from 'zod';
import { PROJECT_REPOSITORY } from '../tokens.js';
import type { ProjectRepository, ProjectSummaryRow } from './repository.js';
import { canWrite, type AuthenticatedActor } from '../auth/types.js';

export interface ProjectView {
  project: ProjectState['project'];
  revision: number;
  strategyVersion: string;
  /** v2 读模型：按事项 / 系统 / 版本分别输出，不再是一棵统一树。 */
  readModel: ProjectReadModel;
  summary: ReturnType<ProjectCalculator['summary']>;
}

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type CommandRequestInput = z.infer<typeof commandRequestSchema>;
export type CommandBatchInput = z.infer<typeof commandBatchRequestSchema>;

export interface CommandBatchResult {
  ok: true;
  dryRun: boolean;
  startRevision: number;
  /** 批量内每条命令各自 commit，因此通常为 startRevision + 命令条数。 */
  revision: number;
  revisionDelta: number;
  commands: PlanStep[];
  /** 实体级 before/after 变更集；dry-run 时供 CLI 审阅，真实执行也返回便于审计。 */
  diff: PlanDiff;
}

type RevisionListener = (revision: number) => void;

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);
  private readonly revisionListeners = new Map<string, Set<RevisionListener>>();

  constructor(@Inject(PROJECT_REPOSITORY) private readonly repository: ProjectRepository) {}

  /** SSE 订阅；返回取消订阅函数，连接关闭时调用。 */
  subscribe(projectId: string, listener: RevisionListener): () => void {
    let listeners = this.revisionListeners.get(projectId);
    if (!listeners) {
      listeners = new Set();
      this.revisionListeners.set(projectId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.revisionListeners.delete(projectId);
    };
  }

  /** 写入成功后通知订阅者；单个连接失败不影响命令返回或其它订阅者。 */
  private notify(projectId: string, revision: number): void {
    const listeners = this.revisionListeners.get(projectId);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try {
        listener(revision);
      } catch (error) {
        this.logger.error(`SSE 推送失败（project=${projectId}）：${String(error)}`);
        listeners.delete(listener);
      }
    }
  }

  async list(): Promise<ProjectSummaryRow[]> {
    return this.repository.list();
  }

  async create(input: CreateProjectInput, actor: AuthenticatedActor): Promise<{ id: string; revision: number; name: string }> {
    this.requireWrite(actor);
    const ctx = createSystemContext({ actor });
    const { state } = createProject({ name: input.name, status: input.status }, ctx);
    await this.repository.create(state);
    return { id: state.project.id, revision: state.project.revision, name: state.project.name };
  }

  async view(projectId: string): Promise<ProjectView> {
    const state = await this.requireProject(projectId);
    return this.toView(state);
  }

  /** 多项目管理：改名，写入 project.updated 事件。 */
  async updateProject(
    projectId: string,
    input: UpdateProjectInput,
    actor: AuthenticatedActor,
  ): Promise<ProjectView & { events: ReturnType<typeof commit>['events'] }> {
    this.requireWrite(actor);
    const state = await this.requireProject(projectId);
    const name = input.name?.trim() ?? state.project.name;
    if (name === state.project.name) {
      throw new BadRequestException({ code: 'INVALID_ARGUMENT', message: '没有需要更新的字段' });
    }

    const ctx = createSystemContext({ actor });
    const now = ctx.clock();
    const anchor = state.versions[state.project.rootId];
    if (!anchor) {
      throw new NotFoundException({ code: 'NODE_NOT_FOUND', message: '项目锚点版本缺失' });
    }
    const renamed = name !== state.project.name;
    const versions = renamed
      ? {
          ...state.versions,
          [anchor.id]: { ...anchor, name, version: anchor.version + 1, updatedAt: now },
        }
      : state.versions;
    const base: ProjectState = { ...state, versions, project: { ...state.project, name } };
    const drafts = [
      draftEvent('project.updated', null, {
        from: { name: state.project.name },
        to: { name },
      }),
    ];
    if (renamed) {
      drafts.push(
        draftEvent('version.updated', anchor.id, {
          nameFrom: anchor.name,
          nameTo: name,
          viaProjectRename: true,
        }),
      );
    }
    const result = commit(base, drafts, ctx);
    await this.repository.save(state, result.state, state.project.revision);
    this.notify(projectId, result.state.project.revision);
    return { ...this.toView(result.state), events: result.events };
  }

  /** 物理删除项目。必须提供与当前项目完全一致的名称，防止误删。 */
  async deleteProject(
    projectId: string,
    input: DeleteProjectInput,
    actor: AuthenticatedActor,
  ): Promise<{ id: string; name: string }> {
    this.requireWrite(actor);
    if (actor.role !== 'owner') {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '只有 owner 可以删除项目' });
    }
    const state = await this.requireProject(projectId);
    if (input.name.trim() !== state.project.name) {
      throw new BadRequestException({
        code: 'NAME_MISMATCH',
        message: `项目名称不匹配：期望「${state.project.name}」`,
      });
    }
    await this.repository.delete(projectId);
    return { id: projectId, name: state.project.name };
  }

  /** 完整事实状态：前端接 API 后用它构建本地 ProjectService（读模型仍由前端派生）。 */
  async state(projectId: string): Promise<ProjectState> {
    return this.requireProject(projectId);
  }

  async subtree(
    projectId: string,
    itemId: string,
  ): Promise<{ project: ProjectState['project']; item: ItemReadModel; strategyVersion: string }> {
    const state = await this.requireProject(projectId);
    if (!state.items[itemId] || state.items[itemId]?.deletedAt !== null) {
      throw new NotFoundException({ code: 'NODE_NOT_FOUND', message: `事项不存在：${itemId}` });
    }
    const calculator = new ProjectCalculator(state);
    return {
      project: state.project,
      item: calculator.subtree(itemId),
      strategyVersion: calculator.strategyVersion,
    };
  }

  async events(projectId: string, limit: number, sinceRevision: number) {
    const state = await this.requireProject(projectId);
    const events = state.events
      .filter((event) => event.projectRevision > sinceRevision)
      .slice(-Math.min(Math.max(limit, 1), 1000));
    return { revision: state.project.revision, events };
  }

  async command(
    projectId: string,
    input: CommandRequestInput,
    actor: AuthenticatedActor,
    correlationId: string | null,
  ): Promise<ProjectView & { events: ReturnType<typeof execute>['events'] }> {
    this.requireWrite(actor);
    const state = await this.requireProject(projectId);
    const expected = input.expectedRevision ?? state.project.revision;
    if (expected !== state.project.revision) {
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: `修订号冲突：期望 ${expected}，实际 ${state.project.revision}`,
        details: { expected, actual: state.project.revision },
      });
    }

    const ctx = createSystemContext({ actor, correlationId });
    const result = execute(state, input.command as ParsedCommand, ctx);
    try {
      await this.repository.save(state, result.state, expected);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw error;
    }
    this.notify(projectId, result.state.project.revision);
    return { ...this.toView(result.state), events: result.events };
  }

  /**
   * 批量命令：一次 load，内存顺序执行；dryRun 不落库、不通知 SSE。
   * 真实执行只有一次 repository.save，由它的乐观锁兜底并发写入；
   * expectedRevision 只在开始时校验，避免把过期状态当作预演基线。
   * 批量内每条命令各自 commit，所以成功 N 条时 revision 增加 N，而不是 +1。
   */
  async commandBatch(
    projectId: string,
    input: CommandBatchInput,
    actor: AuthenticatedActor,
    correlationId: string | null,
  ): Promise<CommandBatchResult> {
    this.requireWrite(actor);
    const state = await this.requireProject(projectId);
    const expected = input.expectedRevision ?? state.project.revision;
    if (expected !== state.project.revision) {
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: `修订号冲突：期望 ${expected}，实际 ${state.project.revision}`,
        details: { expected, actual: state.project.revision },
      });
    }

    // Agent 写入门禁：含不可逆命令的批次必须引用已批准、未应用且命令完全匹配的提案。
    // 人类 actor 不受影响；无不可逆命令的 Agent 批次保持原行为。
    if (actor.type === 'agent') {
      assertAgentBatchApproved(state, {
        planRef: input.planId ?? null,
        commands: input.commands,
      });
    }

    // 变更集元信息只影响事件审计字段；单命令端点不传 plan，行为保持不变。
    const plan = input.planId
      ? { id: input.planId, reason: input.reason ?? null }
      : undefined;
    const ctx = createSystemContext({
      actor,
      correlationId,
      ...(plan ? { plan } : {}),
    });
    const simulation = simulatePlan(state, input.commands, ctx);
    if (!simulation.ok && simulation.failure) {
      const failure = simulation.failure;
      throw new DomainError(
        failure.code,
        `批量命令第 ${failure.index + 1} 条（${failure.type}）执行失败：${failure.message}`,
        {
          ...failure.details,
          commandIndex: failure.index,
          commandType: failure.type,
        },
      );
    }

    const dryRun = input.dryRun === true;
    if (!dryRun) {
      // 只保存一次：模拟成功后的最终状态整体落库；失败时上面已经抛出，不会留下半成品。
      await this.repository.save(state, simulation.state, expected);
      this.notify(projectId, simulation.state.project.revision);
    }

    return {
      ok: true,
      dryRun,
      startRevision: simulation.startRevision,
      revision: simulation.finalRevision,
      revisionDelta: simulation.finalRevision - simulation.startRevision,
      commands: simulation.steps,
      diff: simulation.diff,
    };
  }

  async exportProject(projectId: string) {
    const state = await this.requireProject(projectId);
    return exportProject(state, { computedAt: new Date().toISOString() });
  }

  async importProject(projectId: string, body: unknown) {
    const parsed = parseProjectExport(body);
    if (parsed.project.id !== projectId) {
      throw new BadRequestException({
        code: 'PROJECT_MISMATCH',
        message: '导入文件的项目 ID 与路径不一致',
        details: { expected: projectId, actual: parsed.project.id },
      });
    }
    const state = toProjectState(parsed);
    await this.repository.replace(state);
    this.notify(projectId, state.project.revision);
    return { id: state.project.id, revision: state.project.revision };
  }

  private requireWrite(actor: AuthenticatedActor): void {
    if (!canWrite(actor.role)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '只读成员不能修改项目' });
    }
  }

  private toView(state: ProjectState): ProjectView {
    const calculator = new ProjectCalculator(state);
    return {
      project: state.project,
      revision: state.project.revision,
      strategyVersion: calculator.strategyVersion,
      readModel: calculator.readModel(),
      summary: calculator.summary(),
    };
  }

  private async requireProject(projectId: string): Promise<ProjectState> {
    const state = await this.repository.load(projectId);
    if (!state) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: `项目不存在：${projectId}`,
      });
    }
    return state;
  }
}
