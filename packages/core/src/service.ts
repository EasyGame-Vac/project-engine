import { execute, type Command } from './commands.js';
import { ProjectCalculator, type DerivedOptions } from './derived.js';
import { exportProject, type ProjectExport } from './export.js';
import { createProject, type NewProjectInput } from './project.js';
import { createSystemContext, type CommandContext } from './runtime.js';
import type {
  AcceptanceResult,
  Actor,
  BlockedReason,
  DomainEvent,
  ItemReadModel,
  ProgressResult,
  ProjectReadModel,
  ProjectState,
  ProjectSummary,
  SystemReadModel,
  VersionReadModel,
} from './types.js';

export interface ProjectServiceOptions extends DerivedOptions {
  context?: Partial<CommandContext>;
}

/**
 * 有状态的便捷封装：内部持有最新 ProjectState，对外只暴露「发命令 / 读派生」。
 * 纯函数版本（execute）仍然可用，便于测试与将来的服务端事务。
 */
export class ProjectService {
  private current: ProjectState;
  private ctx: CommandContext;
  readonly derivedOptions: DerivedOptions;

  constructor(state: ProjectState, options: ProjectServiceOptions = {}) {
    this.current = state;
    this.ctx = createSystemContext(options.context);
    this.derivedOptions = {
      cancelledPolicy: options.cancelledPolicy,
      unknownPolicy: options.unknownPolicy,
    };
  }

  static create(input: NewProjectInput, options: ProjectServiceOptions = {}): ProjectService {
    const ctx = createSystemContext(options.context);
    const { state } = createProject(input, ctx);
    return new ProjectService(state, { ...options, context: ctx });
  }

  get state(): ProjectState {
    return this.current;
  }

  get revision(): number {
    return this.current.project.revision;
  }

  get rootId(): string {
    return this.current.project.rootId;
  }

  /** 切换操作者身份（Agent / 用户），后续事件的 actor 会记录为该身份。 */
  withActor(actor: Actor): void {
    this.ctx = { ...this.ctx, actor };
  }

  /** 执行命令；失败时抛 DomainError 且状态不变。 */
  dispatch(command: Command): DomainEvent[] {
    const result = execute(this.current, command, this.ctx);
    this.current = result.state;
    return result.events;
  }

  calculator(): ProjectCalculator {
    return new ProjectCalculator(this.current, this.derivedOptions);
  }

  progress(nodeId: string): ProgressResult {
    return this.calculator().progress(nodeId);
  }

  acceptanceOf(nodeId: string): AcceptanceResult {
    return this.calculator().acceptance(nodeId);
  }

  blockedReasons(nodeId: string): BlockedReason[] {
    return this.calculator().blockedBy(nodeId);
  }

  isReady(nodeId: string): boolean {
    return this.calculator().isReady(nodeId);
  }

  /** v2 读模型：事项 / 系统 / 版本分别输出，不再是一棵统一树。 */
  readModel(): ProjectReadModel {
    return this.calculator().readModel();
  }

  subtree(itemId: string): ItemReadModel {
    return this.calculator().subtree(itemId);
  }

  /** 视图便利：从拆分的事项森林拼一棵临时 UI 树，供树形页面渲染。 */
  itemTree(): ItemReadModel {
    return this.calculator().itemTree();
  }

  systemReadModel(systemId: string): SystemReadModel {
    return this.calculator().toSystemReadModel(systemId);
  }

  versionReadModel(versionId: string): VersionReadModel {
    return this.calculator().toVersionReadModel(versionId);
  }

  /** 系统之间的平级关系（不参与进度聚合）。 */
  systemRelations(): ProjectState['systemRelations'] {
    return this.current.systemRelations;
  }

  summary(): ProjectSummary {
    return this.calculator().summary();
  }

  export(exportedAt = new Date().toISOString()): ProjectExport {
    return exportProject(this.current, { ...this.derivedOptions, computedAt: exportedAt });
  }

  /** 从导出数据恢复（不重放事件，直接用事实重建）。 */
  static fromExport(exported: ProjectState, options: ProjectServiceOptions = {}): ProjectService {
    return new ProjectService(exported, options);
  }
}
