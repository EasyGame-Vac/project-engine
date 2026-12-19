import { describe, expect, it } from 'vitest';
import {
  DECLARED_PATHS_LIMIT,
  PATHS_DECLARED_EVENT_TYPE,
  REALITY_DRIFT_CODES,
  REALITY_DRIFT_SEVERITIES,
  REALITY_REASON_MAX_LENGTH,
  REALITY_SCHEMA_VERSION,
  buildReality,
  normalizeDeclaredPaths,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService } from './helpers.js';

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const COMMIT_C = 'c'.repeat(40);
const COMMIT_D = 'd'.repeat(40);

function recordChange(
  svc: ProjectService,
  itemId: string,
  commit: string,
  files: string[],
): void {
  svc.dispatch({
    type: 'record_change',
    itemId,
    commit,
    summary: `改动 ${commit.slice(0, 6)}`,
    files: files.map((path) => ({ path })),
  });
}

function declare(
  svc: ProjectService,
  itemId: string,
  paths: string[],
  reason = '路径声明',
): void {
  svc.dispatch({ type: 'declare_item_paths', itemId, paths, reason });
}

function entryFor(svc: ProjectService, itemId: string) {
  return buildReality(svc.state).entries.find((entry) => entry.itemId === itemId)!;
}

describe('工程现实对账 reality/v1', () => {
  it('协议版本、上限、漂移 code 顺序与严重度固定', () => {
    expect(REALITY_SCHEMA_VERSION).toBe('reality/v1');
    expect(PATHS_DECLARED_EVENT_TYPE).toBe('item.paths_declared');
    expect(DECLARED_PATHS_LIMIT).toBe(20);
    expect(REALITY_REASON_MAX_LENGTH).toBe(2000);
    expect(REALITY_DRIFT_CODES).toEqual([
      'change_outside_paths',
      'completed_with_later_change',
      'evidence_before_change',
    ]);
    expect(REALITY_DRIFT_CODES.map((code) => REALITY_DRIFT_SEVERITIES[code])).toEqual([
      'warning',
      'warning',
      'info',
    ]);
  });

  it('declare_item_paths 只追加一条 item.paths_declared：revision +1，事项完全不动；最新声明读回', () => {
    const svc = makeService();
    const version = addNode(svc, svc.state.project.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '事项 A');
    const beforeItem = JSON.stringify(svc.state.items[item]);
    const beforeRevision = svc.revision;
    const beforeEvents = svc.state.events.length;

    const events = svc.dispatch({
      type: 'declare_item_paths',
      itemId: item,
      paths: ['./packages//core/src/login.ts', 'packages/core/src/'],
      reason: '  登录模块  ',
    });

    expect(svc.revision).toBe(beforeRevision + 1);
    expect(svc.state.events.length).toBe(beforeEvents + 1);
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(event.type).toBe('item.paths_declared');
    expect(event.nodeId).toBe(item);
    expect(event.reason).toBe('登录模块');
    expect(event.payload).toEqual({
      itemId: item,
      paths: ['packages/core/src', 'packages/core/src/login.ts'],
      reason: '登录模块',
    });

    const reality = buildReality(svc.state, { versionId: version });
    expect(reality.version).toEqual({ id: version, name: 'V1' });
    expect(reality.counts).toMatchObject({ items: 1, declared: 1, undeclared: 0 });
    expect(reality.boundary).toMatchObject({
      readOnly: true,
      writes: [],
      heuristic: true,
      gate: 'none',
    });
    const entry = reality.entries.find((candidate) => candidate.itemId === item)!;
    expect(entry).toMatchObject({
      declared: true,
      declaredPaths: ['packages/core/src', 'packages/core/src/login.ts'],
      declaredReason: '登录模块',
      declaredRevision: beforeRevision + 1,
    });

    // 后一条声明覆盖前一条。
    declare(svc, item, ['src/a.ts'], '缩小范围');
    expect(entryFor(svc, item).declaredPaths).toEqual(['src/a.ts']);
    expect(entryFor(svc, item).declaredReason).toEqual('缩小范围');
  });

  it('非法 / 绝对路径、重复、超限与空原因都被拒绝，且都不落库；0 条路径允许', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '校验事项');

    const rejected = (paths: string[], reason = '路径声明'): string => {
      const revision = svc.revision;
      const events = svc.state.events.length;
      const error = catchDomainError(() =>
        svc.dispatch({ type: 'declare_item_paths', itemId: item, paths, reason }),
      );
      expect(svc.revision).toBe(revision);
      expect(svc.state.events.length).toBe(events);
      expect(buildReality(svc.state).entries.find((entry) => entry.itemId === item)?.declared).toBe(
        false,
      );
      return error.code;
    };

    expect(rejected(['/etc/passwd'])).toBe('INVALID_ARGUMENT');
    expect(rejected(['C:/tmp/a.ts'])).toBe('INVALID_ARGUMENT');
    expect(rejected(['a/../b.ts'])).toBe('INVALID_ARGUMENT');
    expect(rejected(['   '])).toBe('INVALID_ARGUMENT');
    expect(rejected(['a.ts', './a.ts'])).toBe('DUPLICATE');
    expect(
      rejected(Array.from({ length: DECLARED_PATHS_LIMIT + 1 }, (_, index) => `f${index}.ts`)),
    ).toBe('INVALID_ARGUMENT');
    expect(rejected(['a.ts'], '   ')).toBe('INVALID_ARGUMENT');
    expect(rejected(['a.ts'], 'x'.repeat(REALITY_REASON_MAX_LENGTH + 1))).toBe('INVALID_ARGUMENT');

    const missing = catchDomainError(() =>
      svc.dispatch({ type: 'declare_item_paths', itemId: 'missing-item', paths: [], reason: 'x' }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    // 0 条是显式声明「没有拥有路径」，仍然是一条事实。
    declare(svc, item, [], '暂无路径');
    expect(entryFor(svc, item)).toMatchObject({ declared: true, declaredPaths: [] });

    svc.dispatch({ type: 'delete_node', nodeId: item });
    const deleted = catchDomainError(() =>
      svc.dispatch({ type: 'declare_item_paths', itemId: item, paths: [], reason: 'x' }),
    );
    expect(deleted.code).toBe('NODE_NOT_FOUND');
  });

  it('路径外改动：只核对声明之后的改动，目录声明覆盖子树，固定一条 code 带计数', () => {
    const svc = makeService();
    const version = addNode(svc, svc.state.project.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '事项 A');

    // 声明之前的改动不参与覆盖判断。
    recordChange(svc, item, COMMIT_A, ['packages/core/src/other.ts']);
    declare(svc, item, ['packages/core/src/login.ts'], '登录模块');

    recordChange(svc, item, COMMIT_B, ['packages/core/src/login.ts']);
    expect(entryFor(svc, item)).toMatchObject({
      changes: 2,
      changesAfterDeclaration: 1,
      coveredChanges: 1,
      outsidePathChanges: 0,
      outsidePathFiles: 0,
      drifts: [],
    });

    recordChange(svc, item, COMMIT_C, ['packages/core/src/other.ts']);
    recordChange(svc, item, COMMIT_D, ['packages/core/src/login.ts', 'docs/readme.md']);
    const entry = entryFor(svc, item);
    expect(entry.changesAfterDeclaration).toBe(3);
    expect(entry.coveredChanges).toBe(1);
    expect(entry.outsidePathChanges).toBe(2);
    expect(entry.outsidePathFiles).toBe(2);
    expect(entry.drifts.map((drift) => drift.code)).toEqual(['change_outside_paths']);
    expect(entry.drifts[0]).toMatchObject({
      code: 'change_outside_paths',
      severity: 'warning',
      heuristic: true,
      count: 2,
    });
    expect(entry.drifts[0]!.refs).toEqual([
      'docs/readme.md',
      'packages/core/src/other.ts',
    ]);

    const reality = buildReality(svc.state, { versionId: version });
    expect(reality.hints).toHaveLength(1);
    expect(reality.hints[0]).toMatchObject({
      code: 'change_outside_paths',
      severity: 'warning',
      heuristic: true,
      itemId: item,
      count: 2,
    });
    expect(reality.counts.byCode.change_outside_paths).toBe(1);

    // 目录声明覆盖其下文件。
    declare(svc, item, ['packages/core'], '整目录');
    expect(entryFor(svc, item).outsidePathChanges).toBe(0);
  });

  it('完成之后改动：只在事项仍完成时提示，带改动次数', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '完成事项', { status: 'in_progress' });
    recordChange(svc, item, COMMIT_A, ['src/a.ts']);
    completeLeaf(svc, item);
    expect(svc.state.items[item]!.status).toBe('completed');

    recordChange(svc, item, COMMIT_B, ['src/b.ts']);
    recordChange(svc, item, COMMIT_C, ['src/c.ts']);
    const entry = entryFor(svc, item);
    expect(entry.completionRevision).not.toBeNull();
    expect(entry.changesAfterCompletion).toBe(2);
    expect(entry.drifts.map((drift) => drift.code)).toEqual(['completed_with_later_change']);
    expect(entry.drifts[0]).toMatchObject({
      code: 'completed_with_later_change',
      severity: 'warning',
      heuristic: true,
      count: 2,
    });
  });

  it('证据早于改动：改动之后提交证据，提示消失', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '证据事项');
    svc.dispatch({ type: 'submit_evidence', nodeId: item, uri: 'repo://e1' });
    recordChange(svc, item, COMMIT_A, ['src/a.ts']);

    let entry = entryFor(svc, item);
    expect(entry.latestEvidenceRevision).not.toBeNull();
    expect(entry.latestEvidenceRevision!).toBeLessThan(entry.latestChangeRevision!);
    expect(entry.drifts.map((drift) => drift.code)).toEqual(['evidence_before_change']);
    expect(entry.drifts[0]).toMatchObject({
      code: 'evidence_before_change',
      severity: 'info',
      heuristic: true,
      count: 1,
    });

    svc.dispatch({ type: 'submit_evidence', nodeId: item, uri: 'repo://e2' });
    entry = entryFor(svc, item);
    expect(entry.drifts).toEqual([]);
  });

  it('多个漂移按固定 code 顺序排列；投影只读、重复构建结果一致', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '综合事项', { status: 'in_progress' });
    declare(svc, item, ['src/owned.ts'], '拥有路径');
    svc.dispatch({ type: 'submit_evidence', nodeId: item, uri: 'repo://e1' });
    recordChange(svc, item, COMMIT_A, ['src/outside.ts']);
    completeLeaf(svc, item);
    recordChange(svc, item, COMMIT_B, ['src/after-complete.ts']);

    const entry = entryFor(svc, item);
    expect(entry.drifts.map((drift) => drift.code)).toEqual([...REALITY_DRIFT_CODES]);
    expect(entry.drifts.every((drift) => drift.heuristic)).toBe(true);

    const before = JSON.stringify(svc.state);
    const first = buildReality(svc.state);
    const second = buildReality(svc.state);
    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(svc.state)).toBe(before);
    // 同一 code 每事项最多一条。
    for (const code of REALITY_DRIFT_CODES) {
      expect(first.hints.filter((hint) => hint.code === code && hint.itemId === item)).toHaveLength(
        1,
      );
    }
  });

  it('normalizeDeclaredPaths 与命令层同口径', () => {
    expect(normalizeDeclaredPaths(['./b//c.ts', 'a.ts'])).toEqual(['a.ts', 'b/c.ts']);
    expect(() => normalizeDeclaredPaths(['/abs'])).toThrowError(/相对路径/);
    expect(() => normalizeDeclaredPaths(['a.ts', 'a.ts'])).toThrowError(/重复/);
  });
});
