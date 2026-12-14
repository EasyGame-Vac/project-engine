import {
  DomainError,
  ProjectService,
  createSequentialIds,
  createSteppingClock,
  type DomainEvent,
  type NewNodeInput,
  type ProjectServiceOptions,
} from '../src/index.js';

export const FIXED_START = '2026-11-24T09:00:00.000Z';

export function makeService(
  name = '测试项目',
  derivedOptions: ProjectServiceOptions = {},
): ProjectService {
  return ProjectService.create(
    { name, status: 'in_progress' },
    {
      ...derivedOptions,
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
        ...derivedOptions.context,
      },
    },
  );
}

export function createdId(events: readonly DomainEvent[]): string {
  const created = events.find((event) =>
    ['item.created', 'system.created', 'version.created'].includes(event.type as string),
  );
  if (!created || created.nodeId === null) {
    throw new Error('期望实体创建事件');
  }
  return created.nodeId;
}

export function addNode(
  svc: ProjectService,
  parentId: string,
  name: string,
  input: Partial<NewNodeInput> = {},
): string {
  return createdId(
    svc.dispatch({
      type: 'create_node',
      parentId,
      input: { name, ...input },
    }),
  );
}

export function catchDomainError(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainError) return error;
    throw error;
  }
  throw new Error('期望抛出 DomainError，但没有抛');
}

/** 走完 not_started → in_progress → review 的标准流程。 */
export function submitForReview(svc: ProjectService, nodeId: string): void {
  const node = svc.state.items[nodeId];
  if (!node) throw new Error(`节点不存在：${nodeId}`);
  if (node.status === 'not_started' || node.status === 'draft') {
    svc.dispatch({ type: 'change_status', nodeId, to: 'in_progress' });
  }
  svc.dispatch({ type: 'change_status', nodeId, to: 'review' });
}

export function completeLeaf(svc: ProjectService, nodeId: string): void {
  svc.dispatch({ type: 'set_progress', nodeId, value: 1 });
  submitForReview(svc, nodeId);
  svc.dispatch({ type: 'complete_node', nodeId });
}
