import { ProjectService } from '@project-engine/core';
import { createSequentialIds, createSteppingClock } from '@project-engine/core';

/** 协议测试夹具：3 个节点 + 1 条依赖 + 若干事件。 */
export function createProtocolFixture(): ProjectService {
  const svc = ProjectService.create(
    { name: '协议夹具', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock('2026-11-24T09:00:00.000Z'),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );

  const rootId = svc.rootId;
  const create = (name: string): string => {
    const events = svc.dispatch({
      type: 'create_node',
      parentId: rootId,
      input: { name, status: 'in_progress' },
    });
    const created = events.find((event) => event.type === 'item.created');
    if (!created?.nodeId) throw new Error('create_node 未产生事件');
    return created.nodeId;
  };

  const first = create('前置事项');
  const second = create('后续事项');
  svc.dispatch({ type: 'set_progress', nodeId: first, value: 1 });
  svc.dispatch({ type: 'set_progress', nodeId: second, value: 0.4 });
  svc.dispatch({ type: 'add_dependency', prerequisiteId: first, dependentId: second });
  return svc;
}
