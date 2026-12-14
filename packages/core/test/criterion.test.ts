import { describe, expect, it } from 'vitest';
import { addNode, catchDomainError, makeService } from './helpers.js';

describe('验收条件编辑', () => {
  it('修改描述会退回未判定，并可同时调整是否必要', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    svc.dispatch({ type: 'add_criterion', nodeId: itemId, description: '原条件', required: true });
    const criterionId = svc.state.items[itemId]!.criteria[0]!.id;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: itemId,
      uri: 'file:///test',
      criterionIds: [criterionId],
    });
    svc.dispatch({ type: 'set_criterion_status', nodeId: itemId, criterionId, status: 'met' });

    svc.dispatch({
      type: 'update_criterion',
      nodeId: itemId,
      criterionId,
      description: '新条件',
      required: false,
    });

    const updated = svc.state.items[itemId]!.criteria[0]!;
    expect(updated.description).toBe('新条件');
    expect(updated.required).toBe(false);
    expect(updated.status).toBe('unknown');
  });

  it('不存在的验收条件显式失败', () => {
    const svc = makeService();
    const itemId = addNode(svc, svc.state.project.rootId, '事项');
    const error = catchDomainError(() => svc.dispatch({
      type: 'update_criterion',
      nodeId: itemId,
      criterionId: 'criterion_missing',
      description: '新条件',
    }));
    expect(error.code).toBe('NODE_NOT_FOUND');
  });
});
