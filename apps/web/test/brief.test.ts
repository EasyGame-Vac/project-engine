import { describe, expect, it } from 'vitest';
import {
  BRIEF_SCHEMA_VERSION,
  type VersionBrief,
  type WorkBrief,
} from '@project-engine/core';
import { briefSections, renderBriefMarkdown } from '../src/pages/Brief';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function workBrief(overrides: Partial<WorkBrief> = {}): WorkBrief {
  return {
    schemaVersion: BRIEF_SCHEMA_VERSION,
    generatedAt: GENERATED_AT,
    projectId: 'proj_1',
    revision: 7,
    target: {
      id: 'item_1',
      name: '登录',
      type: 'task',
      status: 'in_progress',
      goal: '',
      owner: null,
      parentId: null,
      isLeaf: true,
      progress: {
        value: null,
        accepted: false,
        strategyVersion: 'manual/v1',
        unknownChildren: [],
        source: 'status',
      },
    },
    criteria: [],
    evidence: [],
    acceptance: {
      accepted: false,
      unmetRequiredCriteria: [],
      incompleteChildren: [],
      reasons: [],
    },
    dependencies: {
      prerequisites: [],
      dependents: [],
      rootCauses: [],
      blocked: false,
    },
    ready: false,
    next: { primary: null, allowed: [], forbidden: [] },
    ...overrides,
  };
}

function versionBrief(overrides: Partial<VersionBrief> = {}): VersionBrief {
  return {
    schemaVersion: BRIEF_SCHEMA_VERSION,
    targetKind: 'version',
    generatedAt: GENERATED_AT,
    projectId: 'proj_1',
    revision: 8,
    target: { id: 'ver_1', name: 'v1', status: 'in_progress', description: '' },
    progress: {
      value: null,
      accepted: false,
      strategyVersion: 'version-goals/v1',
      unknownChildren: [],
      source: 'strategy',
    },
    expectation: null,
    goals: [],
    estimatedProgress: null,
    progressComplete: false,
    notes: [],
    readyItems: [],
    blockedItems: [],
    risks: [],
    nextAdvances: [],
    ...overrides,
  };
}

/** 只取 Markdown 的二级标题，用来锁定分节顺序。 */
function sectionTitles(markdown: string): string[] {
  return markdown
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3));
}

describe('开工包 Markdown 渲染', () => {
  it('事项开工包按固定分节顺序输出', () => {
    const markdown = renderBriefMarkdown(workBrief());
    expect(sectionTitles(markdown)).toEqual(['目标', '验收', '依赖与阻塞', '下一步']);
    expect(markdown.startsWith('# 开工包：登录\n')).toBe(true);
    expect(markdown).toContain('- revision：7');
  });

  it('版本开工包按固定分节顺序输出', () => {
    const markdown = renderBriefMarkdown(versionBrief());
    expect(sectionTitles(markdown)).toEqual([
      '版本',
      '版本预期',
      '版本目标',
      '可开工事项',
      '被阻塞事项',
      '开放风险',
      '评估备注',
      '下一步建议',
    ]);
    expect(markdown).toContain('- revision：8');
  });

  it('null 一律显示为未知，不按 0 或空串兜底', () => {
    const work = renderBriefMarkdown(workBrief());
    expect(work).toContain('- 进度：未知');
    expect(work).toContain('- 负责人：未知');
    expect(work).toContain('- 父容器：未知');
    expect(work).toContain('- 主要：未知');

    const version = renderBriefMarkdown(versionBrief());
    expect(version).toContain('- 交付进度：未知');
    expect(version).toContain('- 估算进度：未知');
    expect(version).toContain('- 当前：未知');
    expect(version).toContain('- 修订历史：未知');
  });

  it('空集合给出明确占位，而不是留空', () => {
    const work = renderBriefMarkdown(workBrief());
    expect(work).toContain('（无验收条件）');
    expect(work).toContain('（无证据）');
    expect(work).toContain('- 前置：（无）');
    expect(work).toContain('- 后续：（无）');
    expect(work).toContain('- 阻塞根因：（无）');
    expect(work).toContain('- 允许的动作：（无）');
    expect(work).toContain('- 禁止的动作：（无）');

    const version = renderBriefMarkdown(versionBrief());
    expect(version).toContain('（无版本目标）');
    expect(version).toContain('- 可开工事项：0 个\n（无）');
    expect(version).toContain('- 被阻塞事项：0 个\n（无）');
    expect(version).toContain('- 开放风险：0 条\n（无）');
    expect(version).toContain('- 评估备注：0 条\n（无）');
    expect(version).toContain('- 下一步建议：0 条\n（无）');
  });

  it('同一 brief 重复渲染结果完全稳定', () => {
    const brief = workBrief();
    expect(renderBriefMarkdown(brief)).toBe(renderBriefMarkdown(brief));
    const version = versionBrief();
    expect(renderBriefMarkdown(version)).toBe(renderBriefMarkdown(version));
  });

  it('分节数据与 Markdown 标题同源', () => {
    const brief = versionBrief();
    expect(briefSections(brief).map((section) => section.title)).toEqual(
      sectionTitles(renderBriefMarkdown(brief)),
    );
  });
});
