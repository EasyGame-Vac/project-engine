import { describe, expect, it } from 'vitest';
import { ProjectCalculator, createSequentialIds, createSteppingClock } from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService, submitForReview } from './helpers.js';
import { createSampleProject } from './fixtures.js';

describe('加权聚合', () => {
  it('示例项目按同级等权算到 36.7%，与设计文档 §7 一致', () => {
    const svc = createSampleProject();
    const root = svc.itemTree();

    expect(root.progress.value).toBeCloseTo(0.3667, 4);
    expect(root.progress.source).toBe('weighted');

    const byName = new Map(root.children.map((child) => [child.name, child]));
    expect(byName.get('产品设计')?.progress.value).toBeCloseTo(1);
    expect(byName.get('技术开发')?.progress.value).toBeCloseTo(0.4667, 4);
    expect(byName.get('测试验收')?.progress.value).toBeCloseTo(0);
    expect(byName.get('部署上线')?.progress.value).toBeCloseTo(0);
  });

  it('权重参与聚合，而不是按子节点个数平均', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A', { weight: 3 });
    const b = addNode(svc, svc.rootId, 'B', { weight: 1 });
    svc.dispatch({ type: 'set_progress', nodeId: a, value: 1 });
    svc.dispatch({ type: 'set_progress', nodeId: b, value: 0 });

    expect(svc.progress(svc.rootId).value).toBeCloseTo(0.75);
  });

  it('叶节点进度未知时向父节点传播，并列出未知范围', () => {
    const svc = makeService();
    const child = addNode(svc, svc.rootId, '还没有估算的任务');

    const result = svc.progress(svc.rootId);
    expect(result.value).toBeNull();
    expect(result.unknownChildren).toEqual([child]);
  });

  it('显式选择 ignore 时才把未知当作 0', () => {
    const svc = makeService();
    addNode(svc, svc.rootId, '未知');
    const calculator = new ProjectCalculator(svc.state, { unknownPolicy: 'ignore' });
    expect(calculator.progress(svc.rootId).value).toBe(0);
  });

  it('单个已完成、单个未完成的子节点按半权聚合', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');
    svc.dispatch({ type: 'set_progress', nodeId: a, value: 1 });
    svc.dispatch({ type: 'set_progress', nodeId: b, value: 0.4 });

    expect(svc.progress(svc.rootId).value).toBeCloseTo(0.7);
  });
});

describe('取消节点的范围口径', () => {
  it('默认把取消的子节点从分母中排除', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');
    svc.dispatch({ type: 'set_progress', nodeId: a, value: 1 });
    svc.dispatch({ type: 'cancel_node', nodeId: b, reason: '范围缩减' });

    expect(svc.progress(svc.rootId).value).toBe(1);
  });

  it('显式选择 include 时，取消节点按 0% 计入', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    const b = addNode(svc, svc.rootId, 'B');
    svc.dispatch({ type: 'set_progress', nodeId: a, value: 1 });
    svc.dispatch({ type: 'cancel_node', nodeId: b, reason: '范围缩减' });

    const calculator = new ProjectCalculator(svc.state, { cancelledPolicy: 'include' });
    expect(calculator.progress(svc.rootId).value).toBe(0.5);
  });

  it('全部子节点都被取消时返回未知，而不是 0% 或 100%', () => {
    const svc = makeService();
    const a = addNode(svc, svc.rootId, 'A');
    svc.dispatch({ type: 'cancel_node', nodeId: a, reason: '整个方向砍掉' });

    const result = svc.progress(svc.rootId);
    expect(result.value).toBeNull();
    expect(result.unknownChildren).toEqual([a]);
  });
});

describe('叶节点策略', () => {
  it('metric 按当前值/目标值计算并裁剪到 1', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '测试通过数', {
      evaluation: { type: 'metric', config: { current: 30, target: 100 } },
    });
    expect(svc.progress(node).value).toBeCloseTo(0.3);

    svc.dispatch({
      type: 'update_node',
      nodeId: node,
      patch: { evaluation: { type: 'metric', config: { current: 130, target: 100 } } },
    });
    expect(svc.progress(node).value).toBe(1);
  });

  it('metric 目标值非法时直接报错，不静默返回 0', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '非法指标', {
      evaluation: { type: 'metric', config: { current: 1, target: 0 } },
    });
    const error = catchDomainError(() => svc.progress(node));
    expect(error.code).toBe('INVALID_CONFIG');
  });

  it('milestone 只有达成/未达成', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '里程碑', {
      evaluation: { type: 'milestone', config: { achieved: false } },
    });
    expect(svc.progress(node).value).toBe(0);
    svc.dispatch({
      type: 'update_node',
      nodeId: node,
      patch: { evaluation: { type: 'milestone', config: { achieved: true } } },
    });
    expect(svc.progress(node).value).toBe(1);
  });

  it('checklist 按验收条件满足比例计算', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '清单', {
      evaluation: { type: 'checklist', config: {} },
      criteria: [{ description: '文档齐备' }, { description: '评审通过' }],
    });
    const [first, second] = svc.state.items[node]!.criteria;
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: node,
      uri: 'docs/spec.md',
      criterionIds: [first!.id],
    });
    expect(svc.progress(node).value).toBeCloseTo(0.5);

    svc.dispatch({
      type: 'submit_evidence',
      nodeId: node,
      uri: 'docs/review.md',
      criterionIds: [second!.id],
    });
    expect(svc.progress(node).value).toBe(1);
  });

  it('容器节点禁止人工上报进度', () => {
    const svc = makeService();
    const parent = addNode(svc, svc.rootId, '父');
    addNode(svc, parent, '子');
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'set_progress', nodeId: parent, value: 0.5 }),
    );
    expect(error.code).toBe('INVARIANT_VIOLATION');
  });

  it('把叶节点分解成子节点后，人工进度被清空', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '可分解');
    svc.dispatch({ type: 'set_progress', nodeId: node, value: 0.6 });
    expect(svc.state.items[node]!.measuredProgress).toBe(0.6);

    svc.dispatch({
      type: 'decompose_node',
      nodeId: node,
      children: [{ name: '子 1' }, { name: '子 2' }],
    });

    expect(svc.state.items[node]!.measuredProgress).toBeNull();
    expect(svc.state.items[node]!.evaluation.type).toBe('weighted');
    expect(svc.state.items[node]!.criteria).toEqual([]);
  });
});

describe('终态与进度的一致性', () => {
  it('已完成节点不接受进度上报，必须重新打开', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    completeLeaf(svc, node);

    const error = catchDomainError(() =>
      svc.dispatch({ type: 'set_progress', nodeId: node, value: 0.4 }),
    );
    expect(error.code).toBe('INVARIANT_VIOLATION');
  });

  it('完成节点的进度按状态算作 1，与残留的人工上报无关', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    svc.dispatch({ type: 'set_progress', nodeId: node, value: 0.5 });
    submitForReview(svc, node);
    svc.dispatch({ type: 'complete_node', nodeId: node });
    expect(svc.progress(node).value).toBe(1);
  });

  it('进度值超出 0~1 被拒绝', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '任务');
    const error = catchDomainError(() =>
      svc.dispatch({ type: 'set_progress', nodeId: node, value: 1.2 }),
    );
    expect(error.code).toBe('INVALID_ARGUMENT');
  });

  it('策略版本号记录了范围口径，可用于解释历史快照', () => {
    const svc = makeService();
    addNode(svc, svc.rootId, '子节点');
    expect(svc.progress(svc.rootId).strategyVersion).toBe(
      'weighted/v1|cancelled=exclude|unknown=propagate',
    );
  });

  it('摘要统计未知叶事项，而不是固定为 0', () => {
    const svc = makeService();
    addNode(svc, svc.rootId, '还没有估算的任务');

    expect(svc.summary().unknownLeafCount).toBe(1);
  });

  it('已有进度的叶事项不计入未知', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '已估算的任务');
    svc.dispatch({ type: 'set_progress', nodeId: node, value: 0.4 });

    expect(svc.summary().unknownLeafCount).toBe(0);
  });

  it('取消的叶事项不计入未知', () => {
    const svc = makeService();
    const node = addNode(svc, svc.rootId, '已取消的任务');
    svc.dispatch({ type: 'cancel_node', nodeId: node, reason: '范围缩减' });

    expect(svc.summary().unknownLeafCount).toBe(0);
  });

  it('风险不参与交付，不计入未知叶事项', () => {
    const svc = makeService();
    addNode(svc, svc.rootId, '登记的风险', { type: 'risk' });

    expect(svc.summary().unknownLeafCount).toBe(0);
  });

  it('新建项目使用注入的确定性 ID 与时钟', () => {
    const svc = makeService('确定性');
    expect(svc.rootId).toBe('version-1');
    expect(svc.state.project.createdAt).toBe('2026-11-24T09:00:00.000Z');
    // 事件时间取提交时刻，仍在注入时钟的推进序列内，可复现
    expect(svc.state.events[0]?.occurredAt.startsWith('2026-11-24T09:0')).toBe(true);
    // 时钟可注入，保证快照可复现
    expect(createSteppingClock('2026-01-01T00:00:00.000Z')()).toBe('2026-01-01T00:00:00.000Z');
    expect(createSequentialIds().next('x')).toBe('x-1');
  });
});
