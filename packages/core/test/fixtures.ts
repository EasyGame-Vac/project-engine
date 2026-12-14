import { ProjectService } from '../src/service.js';
import { createSequentialIds, createSteppingClock } from '../src/runtime.js';
import type { DomainEvent } from '../src/types.js';

/**
 * 测试专用夹具（不随包导出、不进入产品）。
 * 结构对齐设计文档 §7 的示例：4 个一级目标，等权聚合，根进度 36.67%。
 */
export function createSampleProject(): ProjectService {
  const svc = ProjectService.create(
    { name: '示例项目', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock('2026-11-24T09:00:00.000Z'),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );

  const rootId = svc.rootId;
  const add = (parentId: string, name: string, type = 'task'): string => {
    const events: DomainEvent[] = svc.dispatch({
      type: 'create_node',
      parentId,
      input: { name, type, status: 'in_progress' },
    });
    const created = events.find((event) => event.type === 'item.created' || event.type === 'version.created');
    if (!created?.nodeId) throw new Error('create_node 未产生事件');
    return created.nodeId;
  };

  const done = (nodeId: string): void => {
    svc.dispatch({ type: 'set_progress', nodeId, value: 1 });
    svc.dispatch({ type: 'change_status', nodeId, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId });
  };

  const design = add(rootId, '产品设计', 'goal');
  const requirement = add(design, '需求分析');
  const ui = add(design, 'UI 设计');
  done(requirement);
  done(ui);

  const development = add(rootId, '技术开发', 'goal');
  const frontend = add(development, '前端开发');
  const backend = add(development, '后端开发');
  const ai = add(development, 'AI 能力集成');
  svc.dispatch({ type: 'set_progress', nodeId: frontend, value: 0.8 });
  svc.dispatch({ type: 'set_progress', nodeId: backend, value: 0.6 });
  svc.dispatch({ type: 'set_progress', nodeId: ai, value: 0 });
  svc.dispatch({ type: 'add_dependency', prerequisiteId: backend, dependentId: ai });

  const testing = add(rootId, '测试验收', 'goal');
  const functional = add(testing, '功能测试');
  const ux = add(testing, '体验测试');
  svc.dispatch({ type: 'set_progress', nodeId: functional, value: 0 });
  svc.dispatch({ type: 'set_progress', nodeId: ux, value: 0 });
  svc.dispatch({ type: 'add_dependency', prerequisiteId: frontend, dependentId: functional });
  svc.dispatch({ type: 'add_dependency', prerequisiteId: backend, dependentId: functional });
  svc.dispatch({ type: 'add_dependency', prerequisiteId: ai, dependentId: functional });

  const release = add(rootId, '部署上线', 'milestone');
  svc.dispatch({ type: 'set_progress', nodeId: release, value: 0 });
  svc.dispatch({ type: 'add_dependency', prerequisiteId: testing, dependentId: release });

  return svc;
}
