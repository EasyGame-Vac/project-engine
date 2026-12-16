import { describe, expect, it } from 'vitest';
import {
  DomainError,
  WORKFLOW_TEMPLATES,
  buildWorkflowBoard,
  getItemWorkflowState,
  getVersionWorkflow,
  listWorkflowTemplates,
  workflowStage,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

describe('工作流 workflow', () => {
  it('模板目录包含逐项清单与阶段门禁两种工作流，各有展示/推进/验收定义', () => {
    const templates = listWorkflowTemplates();
    expect(templates.map((item) => item.id)).toEqual(['skill-checklist', 'stage-gate']);
    expect(new Set(templates.map((item) => item.view)).size).toBeGreaterThan(1);
    for (const template of templates) {
      expect(template.stages.length).toBeGreaterThan(1);
      expect(template.advancement.description.length).toBeGreaterThan(0);
      expect(template.acceptance.itemRule.length).toBeGreaterThan(0);
      expect(template.acceptance.finalRule.length).toBeGreaterThan(0);
      expect(template.stages.some((stage) => stage.id === template.acceptance.passedStage)).toBe(true);
      expect(template.stages.some((stage) => stage.id === template.acceptance.failedStage)).toBe(true);
    }
  });

  it('为版本启用工作流，并把版本下的事项作为清单行展示与推进', () => {
    const svc = makeService();
    const version = svc.rootId;
    const skillA = addNode(svc, version, '技能 A：客户端机制');
    const skillB = addNode(svc, version, '技能 B：客户端机制');

    // 未配置工作流时看板 workflow 为 null，set stage 必须失败
    expect(buildWorkflowBoard(svc.state, version).workflow).toBeNull();
    const notConfigured = catchDomainError(() =>
      svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillA, stage: 'in_progress' }),
    );
    expect(notConfigured.code).toBe('INVALID_ARGUMENT');
    expect(notConfigured.message).toContain('尚未配置工作流');

    svc.dispatch({ type: 'configure_workflow', versionId: version, templateId: 'skill-checklist' });
    const versionRecord = svc.state.versions[version]!;
    const workflow = getVersionWorkflow(versionRecord)!;
    expect(workflow.templateId).toBe('skill-checklist');
    expect(workflow.name).toBe('逐项清单工作流');
    expect(workflowStage(workflow, 'qa_passed')?.acceptanceControlled).toBe(true);
    expect(svc.state.events.at(-1)?.type).toBe('workflow.configured');

    let board = buildWorkflowBoard(svc.state, version);
    expect(board.items).toHaveLength(2);
    expect(board.summary.notStarted).toBe(2);
    expect(board.summary.percent).toBe(0);
    expect(board.summary.nextItemId).toBe(skillA);
    expect(board.summary.nextAction).toContain('开始推进');

    svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillA, stage: 'in_progress' });
    expect(getItemWorkflowState(svc.state.items[skillA]!, workflow).stage).toBe('in_progress');
    board = buildWorkflowBoard(svc.state, version);
    expect(board.summary.inProgress).toBe(1);
    expect(board.items.find((item) => item.itemId === skillA)?.stageLabel).toBe('实现中');

    // 直接改到验收阶段被拒绝，必须通过验收命令
    const direct = catchDomainError(() =>
      svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillA, stage: 'qa_passed' }),
    );
    expect(direct.code).toBe('INVALID_ARGUMENT');
    expect(direct.message).toContain('验收命令');

    // 验收人和说明必填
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

    // 记录不通过 → 失败阶段 → 返工后可再次验收通过
    svc.dispatch({
      type: 'record_workflow_acceptance',
      nodeId: skillA,
      result: 'failed',
      by: '测试同学',
      note: '技能 A 数值不符',
    });
    board = buildWorkflowBoard(svc.state, version);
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
    board = buildWorkflowBoard(svc.state, version);
    const itemA = board.items.find((item) => item.itemId === skillA)!;
    expect(itemA.passed).toBe(true);
    expect(itemA.acceptance?.by).toBe('测试同学');
    expect(itemA.acceptance?.evidenceUri).toBe('https://example.com/qa/1');
    expect(board.summary.passed).toBe(1);
    expect(board.summary.finalReady).toBe(false);
    expect(board.summary.nextItemId).toBe(skillB);

    // 阻塞阶段必须有说明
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
    board = buildWorkflowBoard(svc.state, version);
    const itemB = board.items.find((item) => item.itemId === skillB)!;
    expect(itemB.blockedBy).toEqual([]);
    expect(itemB.stage).toBe('blocked');
    expect(itemB.blockedReason).toBe('等待配置表导出');
    expect(itemB.ready).toBe(false);
    expect(board.summary.blocked).toBe(1);

    // 解除阻塞并验收通过 → 全部完成
    svc.dispatch({ type: 'set_workflow_item_stage', nodeId: skillB, stage: 'ready_for_qa' });
    svc.dispatch({
      type: 'record_workflow_acceptance',
      nodeId: skillB,
      result: 'passed',
      by: '测试同学',
      note: '技能 B 手动测试通过',
    });
    board = buildWorkflowBoard(svc.state, version);
    expect(board.summary.passed).toBe(2);
    expect(board.summary.percent).toBe(100);
    expect(board.summary.finalReady).toBe(true);
    expect(board.summary.nextAction).toBeNull();
    expect(board.items.every((item) => item.passed)).toBe(true);
  });

  it('依赖会阻塞后续事项，前置事项通过验收后自动解除', () => {
    const svc = makeService();
    const version = svc.rootId;
    const first = addNode(svc, version, '技能 A');
    const second = addNode(svc, version, '技能 B');
    svc.dispatch({ type: 'configure_workflow', versionId: version, templateId: 'skill-checklist' });
    svc.dispatch({ type: 'add_dependency', prerequisiteId: first, dependentId: second });

    let board = buildWorkflowBoard(svc.state, version);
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
    board = buildWorkflowBoard(svc.state, version);
    const bAfter = board.items.find((item) => item.itemId === second)!;
    expect(bAfter.blockedBy).toEqual([]);
    expect(bAfter.ready).toBe(true);
    expect(board.summary.nextItemId).toBe(second);
  });

  it('阶段门禁工作流有独立阶段与验收阶段，未知模板与非法阶段显式报错', () => {
    const svc = makeService();
    const version = svc.rootId;
    const item = addNode(svc, version, '接口开发');
    svc.dispatch({ type: 'configure_workflow', versionId: version, templateId: 'stage-gate' });
    const workflow = getVersionWorkflow(svc.state.versions[version]!)!;
    expect(workflow.view).toBe('stage-board');
    expect(workflow.stages.map((stage) => stage.id)).toContain('requirement');
    expect(workflow.acceptance.passedStage).toBe('delivered');

    svc.dispatch({ type: 'set_workflow_item_stage', nodeId: item, stage: 'implementation' });
    svc.dispatch({
      type: 'record_workflow_acceptance',
      nodeId: item,
      result: 'passed',
      by: '验收人',
      note: '验证通过',
    });
    const board = buildWorkflowBoard(svc.state, version);
    expect(board.items[0]?.stage).toBe('delivered');
    expect(board.summary.finalReady).toBe(true);

    const badTemplate = catchDomainError(() =>
      svc.dispatch({ type: 'configure_workflow', versionId: version, templateId: 'nope' }),
    );
    expect(badTemplate).toBeInstanceOf(DomainError);
    expect(badTemplate.code).toBe('INVALID_ARGUMENT');
    expect(badTemplate.details['available']).toEqual(WORKFLOW_TEMPLATES.map((entry) => entry.id));

    const badStage = catchDomainError(() =>
      svc.dispatch({ type: 'set_workflow_item_stage', nodeId: item, stage: 'missing-stage' }),
    );
    expect(badStage.code).toBe('INVALID_ARGUMENT');
  });

  it('不属于版本的事项不能使用工作流', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父事项');
    const child = addNode(svc, parent, '子事项');
    svc.dispatch({ type: 'configure_workflow', versionId: svc.rootId, templateId: 'skill-checklist' });
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'set_workflow_item_stage', nodeId: child, stage: 'in_progress' }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain('不属于任何有效版本');
  });
});
