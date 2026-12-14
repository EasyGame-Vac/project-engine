import type { ProjectState } from '@project-engine/core';
import { StoreError, type ProjectRepository, type ProjectSummaryRow } from '../../src/projects/repository.js';

/** 仅供 API 测试使用的内存替身；运行时没有内存模式，不会加载本文件。 */
export class MemoryProjectRepository implements ProjectRepository {
  readonly kind = 'memory';
  private readonly projects = new Map<string, ProjectState>();

  constructor(initial: ProjectState[] = []) {
    for (const state of initial) this.projects.set(state.project.id, structuredClone(state));
  }

  async init(): Promise<void> {}

  async list(): Promise<ProjectSummaryRow[]> {
    return [...this.projects.values()]
      .map((state) => ({
        id: state.project.id,
        name: state.project.name,
        revision: state.project.revision,
        updatedAt: state.project.updatedAt,
        nodeCount: Object.values(state.items).filter((node) => node.deletedAt === null).length,
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async load(projectId: string): Promise<ProjectState | null> {
    const state = this.projects.get(projectId);
    return state ? structuredClone(state) : null;
  }

  async create(state: ProjectState): Promise<void> {
    if (this.projects.has(state.project.id)) {
      throw new StoreError('DUPLICATE', `项目已存在：${state.project.id}`);
    }
    this.projects.set(state.project.id, structuredClone(state));
  }

  async save(
    _previous: ProjectState,
    next: ProjectState,
    expectedRevision: number,
  ): Promise<void> {
    const current = this.projects.get(next.project.id);
    if (!current) throw new StoreError('NOT_FOUND', `项目不存在：${next.project.id}`);
    if (current.project.revision !== expectedRevision) {
      throw new StoreError(
        'CONFLICT',
        `修订号冲突：期望 ${expectedRevision}，实际 ${current.project.revision}`,
      );
    }
    this.projects.set(next.project.id, structuredClone(next));
  }

  async replace(state: ProjectState): Promise<void> {
    this.projects.set(state.project.id, structuredClone(state));
  }

  async delete(projectId: string): Promise<void> {
    this.projects.delete(projectId);
  }

  async close(): Promise<void> {
    this.projects.clear();
  }

  /** 测试用：绕过 API 直接看当前快照。 */
  snapshot(projectId: string): ProjectState | undefined {
    const state = this.projects.get(projectId);
    return state ? structuredClone(state) : undefined;
  }
}
