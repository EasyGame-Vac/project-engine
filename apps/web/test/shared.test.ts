import { describe, expect, it } from 'vitest';
import {
  buildRiskCreateSpec,
  riskCloseCommands,
  riskCloseError,
  riskFormError,
  riskFormFromValues,
  riskGoalLinkCommands,
  riskMetadata,
} from '../src/pages/shared';

describe('风险登记表单', () => {
  it('把表单值转成 create_node 规格，只写入合法 metadata', () => {
    const form = riskFormFromValues({
      name: '  第三方依赖不可用 ',
      description: ' 依赖服务宕机时交付延期 ',
      severity: 'high',
      mitigation: ' 准备降级方案 ',
      owner: 'alice',
      relatedItemIds: 'item_a, item_b,item_a,, ',
      relatedGoalIds: 'goal_a,goal_b,goal_a',
    });

    expect(form).toEqual({
      name: '第三方依赖不可用',
      description: '依赖服务宕机时交付延期',
      severity: 'high',
      mitigation: '准备降级方案',
      owner: 'alice',
      relatedItemIds: ['item_a', 'item_b'],
      relatedGoalIds: ['goal_a', 'goal_b'],
    });
    expect(buildRiskCreateSpec(form, 'root')).toEqual({
      type: 'risk',
      name: '第三方依赖不可用',
      parentId: 'root',
      goal: '依赖服务宕机时交付延期',
      owner: 'alice',
      metadata: {
        severity: 'high',
        mitigation: '准备降级方案',
        relatedItemIds: ['item_a', 'item_b'],
      },
    });
  });

  it('非法 severity 在表单阶段 fail fast，不写进 metadata', () => {
    const form = riskFormFromValues({ name: '风险', severity: 'urgent' });

    expect(riskFormError(form)).toContain('未知风险等级');
    expect(() => riskMetadata(form)).toThrow('未知风险等级');
    expect(() => buildRiskCreateSpec(form, 'root')).toThrow('未知风险等级');
  });

  it('空描述 / 空严重度不产生 metadata 键', () => {
    const form = riskFormFromValues({ name: '只登记名称' });

    expect(riskFormError(form)).toBeNull();
    expect(buildRiskCreateSpec(form, 'root')).toEqual({
      type: 'risk',
      name: '只登记名称',
      parentId: 'root',
      metadata: {},
    });
  });
});

describe('风险关联目标', () => {
  it('只对尚未关联的目标追加 update_goal，并去重', () => {
    const commands = riskGoalLinkCommands('risk_1', ['goal_a', 'goal_b', 'goal_a'], {
      goal_a: { itemIds: ['item_1'] },
      goal_b: { itemIds: ['risk_1'] },
    });

    expect(commands).toEqual([
      {
        type: 'update_goal',
        goalId: 'goal_a',
        patch: { itemIds: ['item_1', 'risk_1'] },
        reason: '关联风险',
      },
    ]);
  });

  it('目标不存在时直接抛错，不静默丢弃关联', () => {
    expect(() => riskGoalLinkCommands('risk_1', ['missing'], {})).toThrow('目标不存在：missing');
  });
});

describe('风险关闭', () => {
  it('固定先 change_status → review，再 complete_node 并透传结论', () => {
    expect(riskCloseCommands('risk_1', '  评估后接受：影响可控 ')).toEqual([
      {
        type: 'change_status',
        nodeId: 'risk_1',
        to: 'review',
        reason: '关闭风险：提交验收',
      },
      { type: 'complete_node', nodeId: 'risk_1', reason: '评估后接受：影响可控' },
    ]);
  });

  it('没有证据且没有结论时拒绝关闭；有证据时结论可留空', () => {
    expect(riskCloseError(0, '   ')).toContain('必须填写关闭结论');
    expect(riskCloseError(0, '影响可接受')).toBeNull();
    expect(riskCloseError(1, '')).toBeNull();
    expect(
      riskCloseCommands('risk_1', '   ').find((command) => command.type === 'complete_node'),
    ).toEqual({ type: 'complete_node', nodeId: 'risk_1' });
  });
});
