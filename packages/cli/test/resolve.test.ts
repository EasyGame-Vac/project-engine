import { describe, expect, it } from 'vitest';
import type { ItemReadModel } from '@project-engine/core';
import { buildPaths, collect, resolveNode, resolveProject } from '../src/resolve.js';
import { HubError } from '../src/client.js';
import { renderTree } from '../src/render.js';

function node(partial: Partial<ItemReadModel> & { id: string; name: string }): ItemReadModel {
  return {
    projectId: 'p1',
    parentId: null,
    goal: '',
    type: 'task',
    status: 'not_started',
    weight: 1,
    sortOrder: 0,
    criteria: [],
    evidence: [],
    constraints: [],
    evaluation: { type: 'manual', config: {} },
    metadata: {},
    measuredProgress: null,
    owner: null,
    plannedStart: null,
    plannedEnd: null,
    version: 1,
    reopenedCount: 0,
    completedAt: null,
    createdAt: '2026-11-24T09:00:00.000Z',
    updatedAt: '2026-11-24T09:00:00.000Z',
    progress: {
      value: null,
      accepted: false,
      strategyVersion: 'weighted/v1',
      unknownChildren: [],
      source: 'weighted',
    },
    acceptance: { accepted: false, unmetRequiredCriteria: [], incompleteChildren: [], reasons: [] },
    blockedBy: [],
    ready: true,
    children: [],
    ...partial,
  } as ItemReadModel;
}

const leafA = node({ id: 'n2', name: '创建订单' });
const leafB = node({ id: 'n4', name: '创建订单' });
const version = node({
  id: 'n1',
  name: 'v1.0',
  type: 'version',
  status: 'review',
  children: [
    node({ id: 'n3', name: '订单模块', parentId: 'n1', children: [leafA] }),
    node({ id: 'n5', name: '天罡剑阵', parentId: 'n1', children: [leafB] }),
  ],
});
const root = node({ id: 'n0', name: '研发中台', children: [version] });

describe('节点解析', () => {
  it('按 id、完整路径、唯一名称解析', () => {
    expect(resolveNode(root, 'n2').id).toBe('n2');
    expect(resolveNode(root, 'v1.0/订单模块/创建订单').id).toBe('n2');
    expect(resolveNode(root, '天罡剑阵').id).toBe('n5');
  });

  it('重名时要求用路径，并给出候选', () => {
    try {
      resolveNode(root, '创建订单');
      throw new Error('应当抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(HubError);
      const hub = error as HubError;
      expect(hub.code).toBe('AMBIGUOUS_NODE');
      expect(JSON.stringify(hub.details)).toContain('v1.0/订单模块/创建订单');
    }
  });

  it('找不到时报 NODE_NOT_FOUND', () => {
    try {
      resolveNode(root, '不存在的节点');
    } catch (error) {
      expect((error as HubError).code).toBe('NODE_NOT_FOUND');
    }
  });

  it('路径映射包含每一层', () => {
    const paths = buildPaths(root);
    expect(paths.get('n2')).toBe('研发中台/v1.0/订单模块/创建订单');
    expect(collect(root)).toHaveLength(6);
  });
});

describe('项目解析', () => {
  const projects = [
    { id: 'p1', name: '示例项目', goal: '', revision: 1, updatedAt: '', nodeCount: 3 },
    { id: 'p2', name: '研发中台', goal: '', revision: 1, updatedAt: '', nodeCount: 1 },
  ];

  it('按 id 或名称解析', () => {
    expect(resolveProject(projects, 'p2').name).toBe('研发中台');
    expect(resolveProject(projects, '示例项目').id).toBe('p1');
  });

  it('名称不存在时列出可用项目', () => {
    try {
      resolveProject(projects, '不存在');
    } catch (error) {
      expect((error as HubError).code).toBe('PROJECT_NOT_FOUND');
      expect((error as HubError).message).toContain('示例项目');
    }
  });
});

describe('树渲染', () => {
  it('带缩进、状态与进度', () => {
    const text = renderTree(root, 1);
    const lines = text.split('\n');
    expect(lines[0]).toContain('研发中台');
    expect(lines[1]).toContain('◆ v1.0');
    expect(lines).toHaveLength(2);
  });
});
