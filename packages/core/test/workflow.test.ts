import { describe, expect, it } from 'vitest';
import {
  DomainError,
  WORKFLOW_TYPES,
  buildRequirementBoard,
  buildRequirementTree,
  getItemWorkflowState,
  getRequirementWorkflowType,
  getRequirementWorkflowTypeId,
  listWorkflowTypes,
  workflowStage,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

function setupRequirement() {
  const svc = makeService();
  const version = svc.rootId;
  const requirement = addNode(svc, version, '牌店挑战2.0', { type: 'requirement' });
  const subRequirement = addNode(svc, requirement, '新技能开发', {
    type: 'requirement',
    workflowType: 'list-table',
    goal: '所有新技能通过测试同学手动测试',
  });
  return { svc, version, requirement, subRequirement };
}

describe('工作流类型与需求/子需求', () => {
  it('内置列表型工作流：展示方式为在线表格，有独立阶段与验收标准', () => {
    const types = listWorkflowTypes();
    expect(types.map((entry) => entry.id)).toEqual(['list-table']);
    const list = types[0]!;
    expect(list.name).toBe('列表型');
    expect(list.view).toBe('list-table');
    expect(list.viewLabel).toBe('在线表格');
    expect(list.stages.some((stage) => stage.id === list.acceptance.passedStage)).toBe(true);
    expect(list.stages.some((stage) => stage.id === list.acceptance.failedStage)).toBe(true);
    expect(workflowStage(list, 'qa_passed')?.acceptanceControlled).toBe(true);
  });

  it('拆分子需求时必须且只能绑定一个工作流类型', () => {
    const svc = makeService();
    const version = svc.rootId;
    const requirement = addNode(svc, version, '牌店挑战2.0', { type: 'requirement' });
    // 顶层需求允许不绑定工作流
    expect(getRequirementWorkflowTypeId(svc.state.items[requirement]!)).toBeNull();
    expect(buildRequirementTree(svc.state, version)).toHaveLength(1);

    // 子需求没有工作流类型必须失败
    const missing = catchDomainError(() =>
      svc.dispatch({
        type: 'create_node',
        parentId: requirement,
        input: { name: '新技能开发', type: 'requirement' },
      }),
    );
    expect(missing.code).toBe('INVALID_ARGUMENT');
    expect(missing.message).toContain('必须绑定一个工作流类型');

    // 未知工作流类型必须失败
    const invalid = catchDomainError(() =>
      svc.dispatch({
        type: 'create_node',
        parentId: requirement,
        input: { name: '新技能开发', type: 'requirement', workflowType: 'nope' },
      }),
    );
    expect(invalid.code).toBe('INVALID_ARGUMENT');
    expect(invalid.details['available']).toEqual(['list-table']);

    // 合法创建子需求，恰好绑定一个工作流类型
    const subId = addNode(svc, requirement, '新技能开发', {
      type: 'requirement',
      workflowType: 'list-table',
    });
    const sub = svc.state.items[subId]!;
    expect(getRequirementWorkflowTypeId(sub)).toBe('list-table');
    expect(getRequirementWorkflowType(sub)?.viewLabel).toBe('在线表格');

    // 已有子需求可通过命令更换工作流类型，但仍只能一个
    const setResult = svc.dispatch({
      type: 'set_requirement_workflow',
      nodeId: subId,
      workflowType: 'list-table',
      reason: '确认使用列表型',
    });
    expect(setResult.at(-1)?.type).toBe('workflow.configured');

    const tree = buildRequirementTree(svc.state, version);
    expect(tree[0]?.name).toBe('牌店挑战2.0');
    expect(tree[0]?.children[0]?.name).toBe('新技能开发');
    expect(tree[0]?.children[0]?.workflowType).toBe('list-table');
  });

  it('非需求事项不能绑定工作流类型；非列表型的行事项不能推进', () => {
    const svc = makeService();
    const task = addNode(svc, svc.rootId, '普通任务');
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'set_requirement_workflow', nodeId: task, workflowType: 'list-table' }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');

    const row = addNode(svc, task, '子任务');
    const flowError = catchDomainError(() =>
      svc.dispatch({ type: 'set_workflow_item_stage', nodeId: row, stage: 'in_progress' }),
    );
    expect(flowError.code).toBe('INVALID_ARGUMENT');
    expect(flowError.message).toContain('不属于任何需求/子需求');
  });

  it('列表型工作流：行事项逐项推进、验收通过/不通过与最终完成', () => {
    const { svc, subRequirement } = setupRequirement();
    const skillA = addNode(svc, subRequirement, '技能 A：客户端机制');
    const skillB = addNode(svc, subRequirement, '技能 B：客户端机制');

    let board = buildRequirementBoard(svc.state, subRequirement);
    expect(board.workflow?.viewLabel).toBe('在线表格');
    expect(board.items).toHaveLength(2);
    expect(board.summary.notStarted).toBe(2);
    expect(board.summary.percent).toBe(0);
    expect(board.summary.nextItemId).toBe(skillA);
    expect(board.summary.nextAction).toContain('开始推进');

    svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillA, stage: 'in_progress' });
    expect(getItemWorkflowState(svc.state.items[skillA]!, board.workflow!).stage).toBe('in_progress');
    board = buildRequirementBoard(svc.state, subRequirement);
    expect(board.summary.inProgress).toBe(1);
    expect(board.items.find((item) => item.itemId === skillA)?.stageLabel).toBe('实现中');

    const direct = catchDomainError(() =>
      svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillA, stage: 'qa_passed' }),
    );
    expect(direct.code).toBe('INVALID_ARGUMENT');
    expect(direct.message).toContain('验收命令');

    const missingBy = catchDomainError(() =>
      svc.dispatch({
        type: 'record_workflow_acceptance',
        nodeId: skillA,
        result: 'passed',
        by: '   ',
        note: '测试通过',
      }),
    );
    expect(missingBy.code).toBe('INVALID_ARGUMENT');
    const missingNote = catchDomainError(() =>
      svc.dispatch({
        type: 'record_workflow_acceptance',
        nodeId: skillA,
        result: 'passed',
        by: '测试同学',
        note: '  ',
      }),
    );
    expect(missingNote.code).toBe('INVALID_ARGUMENT');

    svc.dispatch({
      type: 'record_workflow_acceptance',
      nodeId: skillA,
      result: 'failed',
      by: '测试同学',
      note: '技能 A 数值不符',
    });
    board = buildRequirementBoard(svc.state, subRequirement);
    expect(board.items.find((item) => item.itemId === skillA)?.failed).toBe(true);
    expect(board.summary.failed).toBe(1);

    svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillA, stage: 'in_progress' });
    svc.dispatch({
      type: 'record_workflow_acceptance',
      nodeId: skillA,
      result: 'passed',
      by: '测试同学',
      note: '修正后手动测试通过',
      evidenceUri: 'https://example.com/qa/1',
    });
    board = buildRequirementBoard(svc.state, subRequirement);
    const itemA = board.items.find((item) => item.itemId === skillA)!;
    expect(itemA.passed).toBe(true);
    expect(itemA.acceptance?.by).toBe('测试同学');
    expect(itemA.acceptance?.evidenceUri).toBe('https://example.com/qa/1');
    expect(board.summary.passed).toBe(1);
    expect(board.summary.finalReady).toBe(false);
    expect(board.summary.nextItemId).toBe(skillB);

    const blockedNoReason = catchDomainError(() =>
      svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillB, stage: 'blocked' }),
    );
    expect(blockedNoReason.code).toBe('INVALID_ARGUMENT');
    svc.dispatch({
      type: 'set_workflow_item_stage',
      nodeId: skillB,
      stage: 'blocked',
      note: '等待配置表导出',
    });
    board = buildRequirementBoard(svc.state, subRequirement);
    const itemB = board.items.find((item) => item.itemId === skillB)!;
    expect(itemB.blockedBy).toEqual([]);
    expect(itemB.stage).toBe('blocked');
    expect(itemB.blockedReason).toBe('等待配置表导出');
    expect(itemB.ready).toBe(false);

    svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillB, stage: 'ready_for_qa' });
    svc.dispatch({
      type: 'record_workflow_acceptance',
      nodeId: skillB,
      result: 'passed',
      by: '测试同学',
      note: '技能 B 手动测试通过',
    });
    board = buildRequirementBoard(svc.state, subRequirement);
    expect(board.summary.passed).toBe(2);
    expect(board.summary.percent).toBe(100);
    expect(board.summary.finalReady).toBe(true);
    expect(board.summary.nextAction).toBeNull();
  });

  it('依赖会阻塞后续行事项，前置事项通过验收后自动解除', () => {
    const { svc, subRequirement } = setupRequirement();
    const first = addNode(svc, subRequirement, '技能 A');
    const second = addNode(svc, subRequirement, '技能 B');
    svc.dispatch({ type: 'add_dependency', prerequisiteId: first, dependentId: second });

    let board = buildRequirementBoard(svc.state, subRequirement);
    const bBefore = board.items.find((item) => item.itemId === second)!;
    expect(bBefore.blockedBy.map((entry) => entry.id)).toEqual([first]);
    expect(bBefore.ready).toBe(false);
    expect(board.summary.blocked).toBe(1);
    expect(board.summary.nextItemId).toBe(first);

    svc.dispatch({
      type: 'record_workflow_acceptance',
      nodeId: first,
      result: 'passed',
      by: '测试同学',
      note: '通过',
    });
    board = buildRequirementBoard(svc.state, subRequirement);
    const bAfter = board.items.find((item) => item.itemId === second)!;
    expect(bAfter.blockedBy).toEqual([]);
    expect(bAfter.ready).toBe(true);
    expect(board.summary.nextItemId).toBe(second);
  });

  it('列表型行事项可以保存详细描述，阶段变化和验收不会丢失详情', () => {
    const { svc, subRequirement } = setupRequirement();
    const row = addNode(svc, subRequirement, '26：生命值替代费用');
    const detail = '## 26：生命值替代费用\n\n**效果**：打出这张卡不消耗费用，转而消耗生命值。\n\n- 消耗基地血量';
    svc.dispatch({ type: 'set_workflow_item_detail', nodeId: row, detail });
    let board = buildRequirementBoard(svc.state, subRequirement);
    let rowView = board.items.find((item) => item.itemId === row)!;
    expect(rowView.detail).toBe(detail);
    expect(svc.state.events.at(-1)?.type).toBe('workflow.item_detail_updated');

    svc.dispatch({ type: 'set_workflow_item_stage', nodeId: row, stage: 'in_progress', note: '实现中' });
    board = buildRequirementBoard(svc.state, subRequirement);
    rowView = board.items.find((item) => item.itemId === row)!;
    expect(rowView.detail).toBe(detail);
    expect(rowView.stage).toBe('in_progress');

    svc.dispatch({
      type: 'record_workflow_acceptance',
      nodeId: row,
      result: 'passed',
      by: '测试同学',
      note: '手动测试通过',
    });
    board = buildRequirementBoard(svc.state, subRequirement);
    rowView = board.items.find((item) => item.itemId === row)!;
    expect(rowView.detail).toBe(detail);
    expect(rowView.passed).toBe(true);

    const tooLong = catchDomainError(() =>
      svc.dispatch({ type: 'set_workflow_item_detail', nodeId: row, detail: 'x'.repeat(50001) }),
    );
    expect(tooLong.code).toBe('INVALID_ARGUMENT');
  });

  it('删除最后一个子任务后，子需求恢复为 manual 评估，不会遗留非法 weighted', () => {
    const { svc, subRequirement } = setupRequirement();
    const row = addNode(svc, subRequirement, '唯一任务');
    // 长出子事项后父事项会切到 weighted
    expect(svc.state.items[subRequirement]!.evaluation.type).toBe('weighted');
    svc.dispatch({ type: 'delete_node', nodeId: row, reason: '测试删除最后一行' });
    expect(svc.state.items[row]!.deletedAt).not.toBeNull();
    expect(svc.state.items[subRequirement]!.evaluation.type).toBe('manual');
    expect(buildRequirementBoard(svc.state, subRequirement).summary.total).toBe(0);
  });

  it('decompose_node 拆子需求时同样强制绑定工作流类型', () => {
    const { svc, requirement } = setupRequirement();
    const missing = catchDomainError(() =>
      svc.dispatch({
        type: 'decompose_node',
        nodeId: requirement,
        children: [{ name: '新的子需求', type: 'requirement' }],
      }),
    );
    expect(missing.code).toBe('INVALID_ARGUMENT');
    expect(missing.message).toContain('必须绑定一个工作流类型');

    svc.dispatch({
      type: 'decompose_node',
      nodeId: requirement,
      children: [{ name: '客户端配置', type: 'requirement', workflowType: 'list-table' }],
    });
    const tree = buildRequirementTree(svc.state, svc.rootId);
    expect(tree[0]?.children.some((child) => child.name === '客户端配置' && child.workflowType === 'list-table')).toBe(true);
  });

  it('需求工作流类型注册表与命令保持一致，大需求不能绑定工作流', () => {
    expect(WORKFLOW_TYPES.length).toBeGreaterThan(0);
    const svc = makeService();
    const requirement = addNode(svc, svc.rootId, '需求', { type: 'requirement' });
    const topCreate = catchDomainError(() =>
      svc.dispatch({
        type: 'create_node',
        parentId: svc.rootId,
        input: { name: '错误的大需求', type: 'requirement', workflowType: 'list-table' },
      }),
    );
    expect(topCreate.code).toBe('INVALID_ARGUMENT');
    expect(topCreate.message).toContain('大需求不能绑定工作流类型');
    const topSet = catchDomainError(() =>
      svc.dispatch({ type: 'set_requirement_workflow', nodeId: requirement, workflowType: 'list-table' }),
    );
    expect(topSet.code).toBe('INVALID_ARGUMENT');
    expect(topSet.message).toContain('大需求不能绑定工作流类型');

    const sub = addNode(svc, requirement, '子需求', {
      type: 'requirement',
      workflowType: 'list-table',
    });
    const bad = catchDomainError(() =>
      svc.dispatch({ type: 'set_requirement_workflow', nodeId: sub, workflowType: 'missing' }),
    );
    expect(bad).toBeInstanceOf(DomainError);
    expect(bad.details['available']).toEqual(WORKFLOW_TYPES.map((entry) => entry.id));
  });
});
