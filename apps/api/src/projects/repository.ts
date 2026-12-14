import type { ProjectState } from '@project-engine/core';

export class StoreError extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'CONFLICT' | 'DUPLICATE',
    message: string,
  ) {
    super(message);
    this.name = 'StoreError';
  }
}

export interface ProjectSummaryRow {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
  nodeCount: number;
}

/**
 * 持久化适配器。
 * save 的 previous 用于计算 diff（只写变化行），expectedRevision 是乐观锁。
 */
export interface ProjectRepository {
  readonly kind: string;
  init(): Promise<void>;
  list(): Promise<ProjectSummaryRow[]>;
  load(projectId: string): Promise<ProjectState | null>;
  create(state: ProjectState): Promise<void>;
  save(previous: ProjectState, next: ProjectState, expectedRevision: number): Promise<void>;
  replace(state: ProjectState): Promise<void>;
  /** 物理删除项目及其全部关联数据；调用方必须先校验项目名。 */
  delete(projectId: string): Promise<void>;
  close(): Promise<void>;
}
