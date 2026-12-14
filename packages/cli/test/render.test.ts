import { describe, expect, it } from 'vitest';
import type { PlanDiff } from '@project-engine/core';
import { renderPlanDiff } from '../src/render.js';

const DIFF: PlanDiff = {
  groups: [
    {
      collection: 'items',
      added: [
        {
          collection: 'items',
          id: 'item-2',
          kind: 'added',
          label: '新事项',
          fields: [
            { field: 'name', before: undefined, after: '新事项' },
            { field: 'status', before: undefined, after: 'not_started' },
            { field: 'type', before: undefined, after: 'task' },
          ],
        },
      ],
      updated: [
        {
          collection: 'items',
          id: 'item-1',
          kind: 'updated',
          label: '旧事项',
          fields: [
            { field: 'metadata', before: {}, after: { priority: 'P0' } },
            { field: 'status', before: 'not_started', after: 'in_progress' },
          ],
        },
      ],
      removed: [
        {
          collection: 'items',
          id: 'item-0',
          kind: 'removed',
          label: '旧事项',
          fields: [{ field: 'status', before: 'draft', after: undefined }],
        },
      ],
    },
    {
      collection: 'dependencies',
      added: [
        {
          collection: 'dependencies',
          id: 'item-1->item-2',
          kind: 'added',
          label: 'item-1 → item-2',
          fields: [
            { field: 'prerequisiteId', before: undefined, after: 'item-1' },
            { field: 'dependentId', before: undefined, after: 'item-2' },
          ],
        },
      ],
      updated: [],
      removed: [],
    },
  ],
  summary: { added: 2, updated: 1, removed: 1 },
};

describe('renderPlanDiff', () => {
  it('按实体分组输出 + / - / ~，默认只显示关键字段', () => {
    const lines = renderPlanDiff(DIFF, false);

    expect(lines).toEqual([
      '变更集：',
      '  items',
      '    + item-2 新事项（status="not_started"，type="task"）',
      '    ~ item-1 旧事项 [status]（另有 1 个字段），--verbose 展开',
      '    - item-0 旧事项（status="draft"）',
      '  dependencies',
      '    + item-1->item-2 item-1 → item-2',
      '  合计：+2 ~1 -1',
    ]);
  });

  it('--verbose 展开 updated 的全部字段与 before/after', () => {
    const lines = renderPlanDiff(DIFF, true);

    expect(lines).toContain('    ~ item-1 旧事项 [metadata, status]');
    expect(lines).toContain('        metadata: {} → {"priority":"P0"}');
    expect(lines).toContain('        status: "not_started" → "in_progress"');
  });

  it('同一 diff 连续渲染两次完全一致', () => {
    expect(renderPlanDiff(DIFF, false)).toEqual(renderPlanDiff(DIFF, false));
    expect(renderPlanDiff(DIFF, true)).toEqual(renderPlanDiff(DIFF, true));
  });
});
