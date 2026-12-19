import { describe, expect, it } from 'vitest';
import {
  CHANGE_ATTRIBUTION_SCHEMA_VERSION,
  DECLARED_PATHS_LIMIT,
  PATHS_DECLARED_EVENT_TYPE,
  PROPOSAL_COMMAND_LIMIT,
  REALITY_CONTEXT_SCHEMA_VERSION,
  REALITY_DRIFT_CODES,
  REALITY_DRIFT_SEVERITIES,
  REALITY_DRAFT_IRREVERSIBLE_OPERATIONS,
  REALITY_DRAFT_OPERATION_LIMIT,
  REALITY_DRAFT_OPERATION_TYPES,
  REALITY_DRAFT_RECOMMENDED_OPERATIONS,
  REALITY_DRAFT_SCHEMA_VERSION,
  REALITY_REASON_MAX_LENGTH,
  REALITY_SCHEMA_VERSION,
  assertRealityDraftReferences,
  buildChangeAttribution,
  buildReality,
  buildRealityContext,
  buildRealityProposalCommand,
  checkPlan,
  createSystemContext,
  normalizeDeclaredPaths,
  parseRealityDraft,
  projectProposals,
  realityDraftCommands,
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

function realityContextFixture() {
  const svc = makeService();
  const version = addNode(svc, svc.state.project.rootId, 'V1', { type: 'version' });
  const item = addNode(svc, version, '事项 A');
  svc.dispatch({
    type: 'set_version_expectation',
    versionId: version,
    expectation: '上线可用',
  });
  svc.dispatch({
    type: 'record_alignment',
    versionId: version,
    promise: svc.state.versions[version]!.description,
    clauses: [{ key: 'c1', text: '登录可用', goalIds: [] }],
    supportGoals: [],
    reason: '核对版本交付',
  });
  svc.dispatch({
    type: 'add_criterion',
    nodeId: item,
    description: '可登录',
    required: true,
  });
  const criterionId = svc.state.items[item]!.criteria[0]!.id;
  declare(svc, item, ['packages/core/src']);
  recordChange(svc, item, COMMIT_A, ['packages/core/src/login.ts']);
  recordChange(svc, item, COMMIT_B, ['docs/readme.md']);
  svc.dispatch({
    type: 'submit_evidence',
    nodeId: item,
    uri: 'repo://e1',
    criterionIds: [criterionId],
  });
  svc.dispatch({
    type: 'record_check',
    nodeId: item,
    criterionId,
    command: 'pnpm test',
    exitCode: 0,
  });
  svc.dispatch({
    type: 'record_review',
    itemId: item,
    verdict: 'approve',
    reason: '独立审查通过',
  });
  return { svc, version, item, criterionId };
}

describe('工程现实上下文 reality-context/v1', () => {
  it('只读给出承诺 / 子句 / 事项路径与漂移 / 最近四类事实 / 命令白名单 / 合同 / 截断', () => {
    const { svc, version, item } = realityContextFixture();
    const before = JSON.stringify(svc.state);
    const options = { generatedAt: svc.state.project.updatedAt };
    const context = buildRealityContext(svc.state, version, options);

    expect(context.schemaVersion).toBe(REALITY_CONTEXT_SCHEMA_VERSION);
    expect(context.version).toMatchObject({
      id: version,
      name: 'V1',
      promise: svc.state.versions[version]!.description,
      expectation: '上线可用',
    });
    expect(context.clauses).toEqual([
      {
        key: 'c1',
        text: '登录可用',
        source: 'alignment',
        goalIds: [],
        covered: false,
        explained: false,
        decision: null,
      },
    ]);
    const entry = context.items.find((candidate) => candidate.itemId === item)!;
    expect(entry.declaredPaths).toEqual(['packages/core/src']);
    expect(entry.drifts.map((drift) => drift.code)).toEqual(['change_outside_paths']);
    expect(entry.drifts[0]).toMatchObject({ heuristic: true, count: 1, refs: ['docs/readme.md'] });

    expect(context.recent.changes.map((fact) => fact.revision)).toEqual(
      [...context.recent.changes.map((fact) => fact.revision)].sort((a, b) => b - a),
    );
    expect(context.recent.changes).toHaveLength(2);
    expect(context.recent.evidence).toHaveLength(1);
    expect(context.recent.checks).toHaveLength(1);
    expect(context.recent.reviews).toHaveLength(1);
    expect(context.recent.reviews[0]).toMatchObject({ kind: 'review', itemId: item });

    expect(context.commands.map((command) => command.type)).toEqual([
      ...REALITY_DRAFT_OPERATION_TYPES,
    ]);
    const reopen = context.commands.find((command) => command.type === 'reopen_node')!;
    expect(reopen).toMatchObject({ irreversible: true, recommended: false });
    expect(
      context.commands
        .filter((command) => command.type !== 'reopen_node')
        .every((command) => command.recommended && !command.irreversible),
    ).toBe(true);

    expect(context.draft.schemaVersion).toBe(REALITY_DRAFT_SCHEMA_VERSION);
    expect(context.draft.operations).toEqual([...REALITY_DRAFT_OPERATION_TYPES]);
    expect(context.draft.irreversible).toEqual(['reopen_node']);
    expect(context.draft.recommended).not.toContain('reopen_node');

    expect(context.hints.length).toBeGreaterThan(0);
    expect(context.hints.every((hint) => hint.heuristic === true)).toBe(true);
    expect(context.truncation.changes).toEqual({
      total: 2,
      kept: 2,
      limit: 10,
      truncated: false,
    });

    // 只读：不修改 state，重复构建完全一致。
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(buildRealityContext(svc.state, 'V1', options)).toEqual(context);
  });

  it('--limit 同时截断各节并保留全量计数；没有对账时给 delivery 伪子句', () => {
    const { svc, version } = realityContextFixture();
    const limited = buildRealityContext(svc.state, version, {
      generatedAt: svc.state.project.updatedAt,
      limit: 1,
    });
    expect(limited.truncation.changes).toEqual({
      total: 2,
      kept: 1,
      limit: 1,
      truncated: true,
    });
    expect(limited.recent.changes).toHaveLength(1);
    expect(limited.recent.evidence).toHaveLength(1);

    const other = addNode(svc, svc.state.project.rootId, 'V2', { type: 'version' });
    const empty = buildRealityContext(svc.state, other, {
      generatedAt: svc.state.project.updatedAt,
    });
    expect(empty.clauses).toEqual([
      {
        key: 'delivery',
        text: svc.state.versions[other]!.description,
        source: 'delivery',
        goalIds: [],
        covered: false,
        explained: false,
        decision: null,
      },
    ]);
    expect(empty.version.expectation).toBeNull();
  });

  it('版本不存在 / 已删除 / 重名与非法 limit 都 Fail Fast', () => {
    const svc = makeService();
    const missing = catchDomainError(() =>
      buildRealityContext(svc.state, '不存在', { generatedAt: svc.state.project.updatedAt }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');

    const first = addNode(svc, svc.state.project.rootId, '同名', { type: 'version' });
    addNode(svc, svc.state.project.rootId, '同名', { type: 'version' });
    const duplicate = catchDomainError(() =>
      buildRealityContext(svc.state, '同名', { generatedAt: svc.state.project.updatedAt }),
    );
    expect(duplicate.code).toBe('DUPLICATE');

    svc.dispatch({ type: 'delete_node', nodeId: first });
    const deleted = catchDomainError(() =>
      buildRealityContext(svc.state, first, { generatedAt: svc.state.project.updatedAt }),
    );
    expect(deleted.code).toBe('NODE_NOT_FOUND');

    const invalidLimit = catchDomainError(() =>
      buildRealityContext(svc.state, svc.state.project.rootId, {
        generatedAt: svc.state.project.updatedAt,
        limit: 0,
      }),
    );
    expect(invalidLimit.code).toBe('INVALID_ARGUMENT');
  });
});

describe('工程现实草案 reality-draft/v1', () => {
  it('白名单与上限固定：reopen_node 不可逆、永不推荐；上限与提案命令上限一致', () => {
    expect(REALITY_DRAFT_OPERATION_TYPES).toEqual([
      'record_change',
      'declare_item_paths',
      'add_progress_record',
      'record_inquiry',
      'reopen_node',
    ]);
    expect(REALITY_DRAFT_IRREVERSIBLE_OPERATIONS).toEqual(['reopen_node']);
    expect(REALITY_DRAFT_RECOMMENDED_OPERATIONS).not.toContain('reopen_node');
    expect(REALITY_DRAFT_OPERATION_LIMIT).toBe(PROPOSAL_COMMAND_LIMIT);
  });

  it('解析五类操作：字段去空白、路径规范化、上限与未知字段 fail fast', () => {
    const svc = makeService();
    const version = addNode(svc, svc.state.project.rootId, 'V1', { type: 'version' });
    const item = addNode(svc, version, '事项 A');
    const goal = svc.dispatch({
      type: 'create_goal',
      name: '目标 A',
      content: '内容 A',
      scope: 'version',
      versionId: version,
    });
    const goalId = goal[0]!.nodeId!;

    const draft = parseRealityDraft({
      schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
      version: ` ${version} `,
      reason: '  补路径与改动  ',
      intent: ' 收敛现实 ',
      baselineRevision: 3,
      proposalId: ' proposal:r1 ',
      planId: ' plan:r1 ',
      operations: [
        {
          type: 'record_change',
          item: ` ${item} `,
          commit: COMMIT_A,
          summary: ' 登录修复 ',
          files: [{ path: ' src/a.ts ', status: 'modified', additions: 1 }],
        },
        { type: 'declare_item_paths', item, paths: ['./src//a.ts'], reason: '拥有路径' },
        {
          type: 'add_progress_record',
          item,
          kind: 'implementation',
          content: ' 完成登录 ',
          goalDeltas: [{ goalId, before: null, after: 0.5 }],
        },
        {
          type: 'record_inquiry',
          scope: 'item',
          scopeId: item,
          question: '会话多久过期？',
          options: [{ label: '24h', tradeoff: '短' }],
          recommendationIndex: 0,
          blocking: true,
        },
        { type: 'reopen_node', item, reason: '返工' },
      ],
    });
    expect(draft).toMatchObject({
      schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
      version,
      reason: '补路径与改动',
      intent: '收敛现实',
      baselineRevision: 3,
      proposalId: 'proposal:r1',
      planId: 'plan:r1',
    });
    expect(draft.operations).toHaveLength(5);
    expect(draft.operations[0]).toMatchObject({ type: 'record_change', item, summary: '登录修复' });
    expect(draft.operations[1]).toMatchObject({
      type: 'declare_item_paths',
      paths: ['src/a.ts'],
    });
    expect(draft.operations[4]).toEqual({ type: 'reopen_node', item, reason: '返工' });

    const operation = {
      type: 'record_change',
      item,
      commit: COMMIT_A,
      summary: '说明',
      files: [{ path: 'a.ts' }],
    };
    const base = {
      schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
      reason: '原因',
      operations: [operation],
    };
    expect(() => parseRealityDraft({ ...base, schemaVersion: 'reality-draft/v2' })).toThrowError(
      /schemaVersion/,
    );
    expect(() =>
      parseRealityDraft({ ...base, operations: [{ ...operation, type: 'delete_node' }] }),
    ).toThrowError(/type 非法/);
    expect(() =>
      parseRealityDraft({ ...base, operations: [{ ...operation, extra: 1 }] }),
    ).toThrowError(/未知字段/);
    expect(() =>
      parseRealityDraft({
        ...base,
        operations: Array.from({ length: REALITY_DRAFT_OPERATION_LIMIT + 1 }, () => operation),
      }),
    ).toThrowError(/不能超过 49/);
    expect(() =>
      parseRealityDraft({
        ...base,
        operations: [
          {
            type: 'record_inquiry',
            scope: 'project',
            scopeId: item,
            question: '问题',
            options: [{ label: 'a' }],
            blocking: true,
          },
        ],
      }),
    ).toThrowError(/不接受 scopeId/);
    expect(() =>
      parseRealityDraft({
        ...base,
        operations: [
          {
            type: 'record_inquiry',
            scope: 'item',
            question: '问题',
            options: [{ label: 'a' }],
            blocking: true,
          },
        ],
      }),
    ).toThrowError(/必须指定 scopeId/);
  });

  it('引用必须存在且归属：事项 / 版本子树 / 问询范围 / 目标增量', () => {
    const svc = makeService();
    const version = addNode(svc, svc.state.project.rootId, 'V1', { type: 'version' });
    const inner = addNode(svc, version, '版本内');
    const outer = addNode(svc, svc.state.project.rootId, '版本外');
    const goal = svc.dispatch({
      type: 'create_goal',
      name: '目标 A',
      content: '内容 A',
      scope: 'version',
      versionId: version,
    });
    const goalId = goal[0]!.nodeId!;

    const draftOf = (operations: unknown[]) =>
      parseRealityDraft({
        schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
        version,
        reason: '校验引用',
        operations,
      });

    expect(() =>
      assertRealityDraftReferences(
        svc.state,
        draftOf([{ type: 'declare_item_paths', item: outer, paths: [], reason: 'x' }]),
      ),
    ).toThrowError(/不属于该版本/);
    expect(() =>
      assertRealityDraftReferences(
        svc.state,
        draftOf([{ type: 'declare_item_paths', item: 'missing', paths: [], reason: 'x' }]),
      ),
    ).toThrowError(/事项不存在/);
    expect(() =>
      assertRealityDraftReferences(
        svc.state,
        draftOf([
          {
            type: 'record_inquiry',
            scope: 'item',
            scopeId: 'missing',
            question: '问题',
            options: [{ label: 'a' }],
            blocking: false,
          },
        ]),
      ),
    ).toThrowError(/事项不存在/);
    expect(() =>
      assertRealityDraftReferences(
        svc.state,
        draftOf([
          {
            type: 'add_progress_record',
            item: inner,
            kind: 'implementation',
            content: '推进',
            goalDeltas: [{ goalId: 'missing-goal', after: 0.5 }],
          },
        ]),
      ),
    ).toThrowError(/目标不存在/);

    const commands = realityDraftCommands(
      svc.state,
      draftOf([
        {
          type: 'add_progress_record',
          item: inner,
          kind: 'implementation',
          content: '推进',
          goalDeltas: [{ goalId, after: 0.5 }],
        },
        { type: 'reopen_node', item: inner, reason: '返工' },
      ]),
    );
    expect(commands[0]).toMatchObject({
      type: 'add_progress_record',
      nodeId: inner,
      goalDeltas: [
        {
          goalId,
          goalName: '目标 A',
          goalContent: '内容 A',
          before: svc.state.goals[goalId]!.progress,
          after: 0.5,
        },
      ],
    });
    expect(commands[1]).toEqual({ type: 'reopen_node', nodeId: inner, reason: '返工' });
  });

  it('reality propose：只记录一条 record_proposal；应用前不出现内嵌事件', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项');
    const context = createSystemContext({ actor: { id: 'reality-test', type: 'agent' } });
    const draft = {
      schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
      reason: '声明路径',
      operations: [
        { type: 'declare_item_paths', item, paths: ['src'], reason: '拥有路径' },
        {
          type: 'record_inquiry',
          scope: 'item',
          scopeId: item,
          question: '先做哪个？',
          options: [{ label: 'A' }, { label: 'B' }],
          blocking: false,
        },
      ],
    };
    const before = svc.revision;
    const built = buildRealityProposalCommand(
      svc.state,
      { draft, proposalId: 'proposal:r1' },
      context,
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.command.type).toBe('record_proposal');
    expect(built.command.commands.map((command) => command.type)).toEqual([
      'declare_item_paths',
      'record_inquiry',
    ]);
    expect(built.versionId).toBeNull();

    const events = svc.dispatch(built.command);
    expect(events.map((event) => event.type)).toEqual(['plan.proposed']);
    expect(svc.revision).toBe(before + 1);
    expect(svc.state.events.some((event) => event.type === 'item.paths_declared')).toBe(false);
    expect(svc.state.events.some((event) => event.type === 'inquiry.recorded')).toBe(false);
    expect(projectProposals(svc.state).map((proposal) => proposal.proposalId)).toEqual([
      'proposal:r1',
    ]);
  });

  it('基线过期给 VERSION_CONFLICT；reopen 非完成事项由命令层状态机拒绝', () => {
    const svc = makeService();
    const item = addNode(svc, svc.state.project.rootId, '事项');
    const context = createSystemContext({ actor: { id: 'reality-test', type: 'agent' } });
    const draft = {
      schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
      reason: '声明路径',
      operations: [
        { type: 'declare_item_paths', item, paths: ['src'], reason: '拥有路径' },
      ],
    };

    const stale = catchDomainError(() =>
      buildRealityProposalCommand(
        svc.state,
        { draft: { ...draft, baselineRevision: 0 }, proposalId: 'proposal:stale' },
        context,
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');

    const reopen = buildRealityProposalCommand(
      svc.state,
      {
        draft: { ...draft, operations: [{ type: 'reopen_node', item }] },
        proposalId: 'proposal:reopen',
      },
      context,
    );
    expect(reopen.ok).toBe(false);
    if (reopen.ok) return;
    expect(reopen.findings.map((finding) => finding.code)).toContain('simulation_failed');
  });
});
