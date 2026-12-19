import { describe, expect, it } from 'vitest';
import {
  CHANGE_ATTRIBUTION_SCHEMA_VERSION,
  DECLARED_PATHS_LIMIT,
  PATHS_DECLARED_EVENT_TYPE,
  REALITY_DRIFT_CODES,
  REALITY_DRIFT_SEVERITIES,
  REALITY_REASON_MAX_LENGTH,
  REALITY_SCHEMA_VERSION,
  buildChangeAttribution,
  buildReality,
  checkPlan,
  createSystemContext,
  normalizeDeclaredPaths,
  type ChangeAttributionInputCommit,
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

function commitInput(
  commit: string,
  files: string[],
  title = `提交 ${commit.slice(0, 6)}`,
): ChangeAttributionInputCommit {
  return { commit, title, files: files.map((path) => ({ path })) };
}

describe('改动归属 change-attribution/v1', () => {
  it('唯一命中 assigned：生成 record_change 草案；规则写明目录前缀匹配', () => {
    const svc = makeService();
    const version = addNode(svc, svc.state.project.rootId, 'V1', { type: 'version' });
    const itemA = addNode(svc, version, '事项 A');
    const itemB = addNode(svc, version, '事项 B');
    declare(svc, itemA, ['packages/core/src/login.ts', 'packages/core/test']);
    declare(svc, itemB, ['docs']);

    const attribution = buildChangeAttribution(
      svc.state,
      [
        {
          commit: COMMIT_A,
          title: '登录修复',
          files: [
            { path: 'packages/core/src/login.ts', status: 'modified', additions: 2, deletions: 1 },
            { path: 'packages/core/test/login.test.ts', status: 'added', additions: 10, deletions: 0 },
            { path: 'README.md', status: 'modified' },
          ],
          stats: { files: 3, additions: 12, deletions: 1 },
        },
      ],
      { versionId: version },
    );

    expect(attribution.schemaVersion).toBe(CHANGE_ATTRIBUTION_SCHEMA_VERSION);
    expect(attribution.version).toEqual({ id: version, name: 'V1' });
    expect(attribution.rules.join('\n')).toContain('目录前缀');
    expect(attribution.counts).toMatchObject({
      commits: 1,
      assigned: 1,
      ambiguous: 0,
      unassigned: 0,
      files: 3,
      assignedFiles: 2,
      unassignedFiles: 1,
    });
    const commit = attribution.commits[0]!;
    expect(commit).toMatchObject({ outcome: 'assigned', itemIds: [itemA], filesTruncated: false });
    expect(commit.files).toEqual([
      { path: 'README.md', itemIds: [], outcome: 'unassigned' },
      { path: 'packages/core/src/login.ts', itemIds: [itemA], outcome: 'assigned' },
      { path: 'packages/core/test/login.test.ts', itemIds: [itemA], outcome: 'assigned' },
    ]);
    expect(commit.command).toMatchObject({
      type: 'record_change',
      itemId: itemA,
      commit: COMMIT_A,
      summary: '登录修复',
      totals: { files: 3, additions: 12, deletions: 1 },
    });
    expect(attribution.commands).toEqual([commit.command]);

    // 生成的草案必须能过 plan check（没有 blocking finding）。
    const findings = checkPlan(
      svc.state,
      attribution.commands,
      createSystemContext({ actor: { id: 'attribution-test', type: 'agent' } }),
    );
    expect(findings.filter((finding) => finding.severity === 'blocking')).toEqual([]);
  });

  it('跨两个事项 ambiguous 并列出候选，不生成草案；无命中 unassigned', () => {
    const svc = makeService();
    const itemA = addNode(svc, svc.state.project.rootId, '事项 A');
    const itemB = addNode(svc, svc.state.project.rootId, '事项 B');
    declare(svc, itemA, ['src/a.ts']);
    declare(svc, itemB, ['docs']);

    const attribution = buildChangeAttribution(svc.state, [
      commitInput(COMMIT_B, ['src/a.ts', 'docs/b.md'], '跨事项'),
      commitInput(COMMIT_C, ['other/c.txt'], '无关改动'),
    ]);

    const [ambiguous, unassigned] = attribution.commits;
    expect(ambiguous!.outcome).toBe('ambiguous');
    expect(ambiguous!.itemIds).toEqual([itemA, itemB].sort());
    expect(ambiguous!.candidates).toEqual(
      [itemA, itemB]
        .sort()
        .map((id) => ({ id, name: svc.state.items[id]!.name })),
    );
    expect(ambiguous!.command).toBeNull();
    expect(unassigned!.outcome).toBe('unassigned');
    expect(unassigned!.itemIds).toEqual([]);
    expect(unassigned!.command).toBeNull();
    expect(attribution.commands).toEqual([]);
    expect(attribution.counts).toMatchObject({ commits: 2, ambiguous: 1, unassigned: 1 });
  });

  it('只匹配版本子树内的声明；未声明事项不参与；重复构建一致且不改 state', () => {
    const svc = makeService();
    const version = addNode(svc, svc.state.project.rootId, 'V1', { type: 'version' });
    const inner = addNode(svc, version, '版本内事项');
    const outer = addNode(svc, svc.state.project.rootId, '版本外事项');
    const undeclared = addNode(svc, version, '未声明事项');
    declare(svc, inner, ['src/inner.ts']);
    declare(svc, outer, ['src/outer.ts', 'src/inner.ts']);

    const input = [commitInput(COMMIT_D, ['src/inner.ts', 'src/outer.ts'])];
    const before = JSON.stringify(svc.state);
    const first = buildChangeAttribution(svc.state, input, { versionId: version });
    const second = buildChangeAttribution(svc.state, input, { versionId: version });

    // 版本外事项的声明不参与，所以只命中 inner。
    expect(first.commits[0]!.itemIds).toEqual([inner]);
    expect(first.commits[0]!.outcome).toBe('assigned');
    expect(first.commands[0]!.itemId).toBe(inner);
    expect(first).toEqual(second);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(undeclared).not.toBe(inner);
  });

  it('非法 commit、空文件与未知版本都 Fail Fast', () => {
    const svc = makeService();
    expect(() =>
      buildChangeAttribution(svc.state, [{ commit: 'xyz', files: [{ path: 'a.ts' }] }]),
    ).toThrowError(/commit/);
    expect(() =>
      buildChangeAttribution(svc.state, [{ commit: COMMIT_A, files: [] }]),
    ).toThrowError(/文件清单/);
    expect(() =>
      buildChangeAttribution(svc.state, [], { versionId: 'missing-version' }),
    ).toThrowError(/版本不存在/);
  });
});
