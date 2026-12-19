import {
  CHANGE_SUMMARY_LIMIT,
  normalizeChangePath,
  normalizeRecordedChange,
  projectChanges,
  type ChangeFileInput,
  type ChangeFileStatus,
  type ChangeRecord,
  type ChangeTotals,
} from './changes.js';
import { DomainError } from './errors.js';
import { childItemIds, versionItemIds } from './graph.js';
import type { Actor, DomainEvent, ItemRecord, LifecycleStatus, ProjectState } from './types.js';

/**
 * 工程现实对账 reality/v1：把事项的路径声明与既有事实投影对在一起。
 *
 * 只读：不写 state、不产生事件、不改变任何门禁。
 * 所有漂移提示都是启发式的（heuristic: true），同一 code 每事项最多一条并带计数；
 * 它们不是审查结论，也不影响 ready / complete / ship。
 */

/** 工程现实对账投影的协议版本。 */
export const REALITY_SCHEMA_VERSION = 'reality/v1' as const;

/** item.paths_declared 事件类型；与 DomainEventType 保持一致。 */
export const PATHS_DECLARED_EVENT_TYPE = 'item.paths_declared' as const;

/** 单条路径声明最多保存的路径数；命令层与 schema 校验共用同一口径。 */
export const DECLARED_PATHS_LIMIT = 20;

/** 路径声明原因长度上限；命令层与 schema 校验共用同一口径。 */
export const REALITY_REASON_MAX_LENGTH = 2000;

/** 漂移 code 的固定顺序：严重度高在前；同一 code 每事项最多一条。 */
export const REALITY_DRIFT_CODES = [
  'change_outside_paths',
  'completed_with_later_change',
  'evidence_before_change',
] as const;

export type RealityDriftCode = (typeof REALITY_DRIFT_CODES)[number];

/** 提示严重度只是注意力排序，不参与任何门禁。 */
export type RealityDriftSeverity = 'warning' | 'info';

/** 每个 code 固定的严重度。 */
export const REALITY_DRIFT_SEVERITIES: Readonly<Record<RealityDriftCode, RealityDriftSeverity>> = {
  change_outside_paths: 'warning',
  completed_with_later_change: 'warning',
  evidence_before_change: 'info',
};

/** 每个 code 固定的人读说明；不生成自由文本，保证可复现。 */
export const REALITY_DRIFT_MESSAGES: Readonly<Record<RealityDriftCode, string>> = {
  change_outside_paths: '路径声明之后有改动落在声明路径之外',
  completed_with_later_change: '事项完成后又有改动记录',
  evidence_before_change: '最新证据早于最新改动',
};

/** 每个 code 固定的关闭方式。 */
export const REALITY_DRIFT_CLOSE_HINTS: Readonly<Record<RealityDriftCode, string>> = {
  change_outside_paths:
    '核对改动是否属于该事项：补充声明（rdhub reality declare ...）或把改动记到正确事项。',
  completed_with_later_change:
    '确认完成是否仍然成立：必要时重新打开事项并补充验收，而不是只看这条提示。',
  evidence_before_change:
    '针对最新改动补充证据（rdhub evidence <事项> --uri <链接>），或说明旧证据为何仍适用。',
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * 规范化声明的路径：复用改动路径规则（统一分隔符、拒绝绝对路径与 `..`）。
 * 去重后按码元稳定排序；超限、非法或重复都 fail fast。
 */
export function normalizeDeclaredPaths(rawPaths: readonly string[]): string[] {
  const values = Array.isArray(rawPaths) ? rawPaths : null;
  if (values === null) {
    throw new DomainError('INVALID_ARGUMENT', '路径声明必须是数组', { paths: rawPaths });
  }
  if (values.length > DECLARED_PATHS_LIMIT) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `路径声明最多 ${DECLARED_PATHS_LIMIT} 条：${values.length}`,
      { count: values.length, limit: DECLARED_PATHS_LIMIT },
    );
  }
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const raw of values) {
    const path = normalizeChangePath(typeof raw === 'string' ? raw : '');
    if (path === null) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `声明路径必须是相对路径且不能包含 ..：${String(raw)}`,
        { path: raw },
      );
    }
    if (seen.has(path)) {
      throw new DomainError('DUPLICATE', `声明路径重复：${path}`, { path });
    }
    seen.add(path);
    paths.push(path);
  }
  return paths.sort(compareText);
}

/** 路径是否被某条声明覆盖：相等，或位于声明路径之下（目录语义）。 */
export function pathCoveredBy(declaredPaths: readonly string[], path: string): boolean {
  return declaredPaths.some(
    (declared) => path === declared || path.startsWith(`${declared}/`),
  );
}

/** 一条路径声明：事件 payload + 事件元信息。 */
export interface PathsDeclaration {
  itemId: string;
  paths: string[];
  reason: string;
  eventId: string;
  declaredRevision: number;
  declaredAt: string;
  actor: Actor;
}

function eventItemId(event: DomainEvent): string | null {
  const payload = event.payload ?? {};
  const fromPayload = typeof payload['itemId'] === 'string' ? payload['itemId'].trim() : '';
  if (fromPayload.length > 0) return fromPayload;
  return typeof event.nodeId === 'string' && event.nodeId.length > 0 ? event.nodeId : null;
}

/**
 * 解析单条 item.paths_declared 事件；不是该类型或没有事项 id 返回 null。
 * 旧事件里的坏路径逐条跳过，超过上限截断，不猜测。
 */
export function pathsDeclarationOfEvent(event: DomainEvent): PathsDeclaration | null {
  if (event.type !== PATHS_DECLARED_EVENT_TYPE) return null;
  const itemId = eventItemId(event);
  if (itemId === null) return null;
  const payload = event.payload ?? {};
  const rawPaths = Array.isArray(payload['paths']) ? payload['paths'] : [];
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const raw of rawPaths) {
    if (typeof raw !== 'string') continue;
    const path = normalizeChangePath(raw);
    if (path === null || seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
    if (paths.length === DECLARED_PATHS_LIMIT) break;
  }
  paths.sort(compareText);
  return {
    itemId,
    paths,
    reason: typeof payload['reason'] === 'string' ? payload['reason'].trim() : '',
    eventId: event.eventId,
    declaredRevision: event.projectRevision,
    declaredAt: event.occurredAt,
    actor: { id: event.actorId, type: event.actorType },
  };
}

/** 每个事项最新一条路径声明；同一 revision 时后出现的事件生效。 */
export function latestPathsDeclarations(state: ProjectState): Map<string, PathsDeclaration> {
  const latest = new Map<string, PathsDeclaration>();
  for (const event of Array.isArray(state.events) ? state.events : []) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    const declaration = pathsDeclarationOfEvent(event);
    if (declaration === null) continue;
    const current = latest.get(declaration.itemId);
    if (current === undefined || declaration.declaredRevision >= current.declaredRevision) {
      latest.set(declaration.itemId, declaration);
    }
  }
  return latest;
}

/** 该事项最近一条指定类型事件的 revision；没有时为 null。 */
function latestRevisionForItem(
  state: ProjectState,
  itemId: string,
  type: DomainEvent['type'],
): number | null {
  let latest: number | null = null;
  for (const event of Array.isArray(state.events) ? state.events : []) {
    if (event === null || typeof event !== 'object') continue;
    if (event.projectId !== state.project.id) continue;
    if (event.type !== type) continue;
    if (eventItemId(event) !== itemId) continue;
    if (latest === null || event.projectRevision > latest) latest = event.projectRevision;
  }
  return latest;
}

/** 一条启发式漂移：heuristic 恒为 true，count 是底层事实次数。 */
export interface RealityDrift {
  code: RealityDriftCode;
  severity: RealityDriftSeverity;
  heuristic: true;
  count: number;
  latestRevision: number | null;
  /** 相关引用（如声明外路径），稳定排序并去重。 */
  refs: string[];
}

/** 单个事项对账条目：最新声明、各类最新 revision 与固定顺序漂移。 */
export interface RealityItemEntry {
  itemId: string;
  itemName: string;
  status: LifecycleStatus;
  declared: boolean;
  declaredPaths: string[];
  declaredReason: string | null;
  declaredRevision: number | null;
  declaredAt: string | null;
  latestChangeRevision: number | null;
  latestEvidenceRevision: number | null;
  latestCheckRevision: number | null;
  latestReviewRevision: number | null;
  completionRevision: number | null;
  changes: number;
  changesAfterDeclaration: number;
  coveredChanges: number;
  outsidePathChanges: number;
  outsidePathFiles: number;
  changesAfterCompletion: number;
  changesAfterEvidence: number;
  /** 文件清单被截断的改动数：只按可见文件核对，不猜测隐藏文件。 */
  truncatedChanges: number;
  drifts: RealityDrift[];
}

/** 一条对账提示：entry 漂移 + 事项上下文，heuristic 恒为 true。 */
export interface RealityHint {
  code: RealityDriftCode;
  severity: RealityDriftSeverity;
  heuristic: true;
  itemId: string;
  itemName: string;
  count: number;
  latestRevision: number | null;
  refs: string[];
  message: string;
  closeHint: string;
}

/** 固定计数：全部来自事件流与事项字段，不写入任何状态。 */
export interface RealityCounts {
  items: number;
  declared: number;
  undeclared: number;
  changes: number;
  coveredChanges: number;
  outsidePathChanges: number;
  outsidePathFiles: number;
  hints: number;
  /** 每个 code 的提示条数（同一 code 每事项最多一条）。 */
  byCode: Record<RealityDriftCode, number>;
}

/** 边界声明：投影只读，提示不阻断、不进入门禁。 */
export interface RealityBoundary {
  readOnly: true;
  writes: readonly [];
  heuristic: true;
  gate: 'none';
  facts: string;
  hints: string;
}

/** reality/v1 固定输出。 */
export interface RealityProjection {
  schemaVersion: typeof REALITY_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  version: { id: string; name: string } | null;
  counts: RealityCounts;
  entries: RealityItemEntry[];
  hints: RealityHint[];
  boundary: RealityBoundary;
}

export interface BuildRealityOptions {
  /** 只投影该版本子树（含嵌套事项）；缺省投影全项目。 */
  versionId?: string | null;
}

/** 版本子树里的未删除事项；版本不存在 / 已删除直接 Fail Fast。 */
function scopedItems(state: ProjectState, versionId: string | null): ItemRecord[] {
  const sortById = (items: ItemRecord[]): ItemRecord[] =>
    items.sort((left, right) => compareText(left.id, right.id));

  if (versionId === null) {
    return sortById(
      Object.values(state.items).filter((item) => item.deletedAt === null),
    );
  }

  const version = state.versions[versionId];
  if (version === undefined || version.deletedAt !== null) {
    throw new DomainError('INVALID_ARGUMENT', `版本不存在或已删除：${versionId}`, { versionId });
  }
  const ids = new Set<string>();
  const stack = [...versionItemIds(state, versionId)].reverse();
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) break;
    if (ids.has(next)) continue;
    const item = state.items[next];
    if (item === undefined || item.deletedAt !== null) continue;
    ids.add(next);
    stack.push(...childItemIds(state, next).reverse());
  }
  return sortById([...ids].map((id) => state.items[id]!));
}

function driftOf(
  code: RealityDriftCode,
  count: number,
  latestRevision: number | null,
  refs: readonly string[] = [],
): RealityDrift {
  return {
    code,
    severity: REALITY_DRIFT_SEVERITIES[code],
    heuristic: true,
    count,
    latestRevision,
    refs: [...new Set(refs)].sort(compareText),
  };
}

function entryOf(
  state: ProjectState,
  item: ItemRecord,
  declaration: PathsDeclaration | null,
  changes: readonly ChangeRecord[],
): RealityItemEntry {
  const afterDeclaration =
    declaration === null
      ? []
      : changes.filter((change) => change.recordedRevision > declaration.declaredRevision);

  let coveredChanges = 0;
  let outsidePathChanges = 0;
  let truncatedChanges = 0;
  let latestOutsideRevision: number | null = null;
  const outsidePaths = new Set<string>();
  for (const change of afterDeclaration) {
    if (change.filesTruncated) truncatedChanges += 1;
    const outside = change.files.filter(
      (file) => !pathCoveredBy(declaration!.paths, file.path),
    );
    if (outside.length === 0) {
      coveredChanges += 1;
      continue;
    }
    outsidePathChanges += 1;
    latestOutsideRevision =
      latestOutsideRevision === null
        ? change.recordedRevision
        : Math.max(latestOutsideRevision, change.recordedRevision);
    for (const file of outside) outsidePaths.add(file.path);
  }

  const completionRevision = latestRevisionForItem(state, item.id, 'item.completed');
  const latestEvidenceRevision = latestRevisionForItem(state, item.id, 'evidence.submitted');
  const changesAfterCompletion =
    completionRevision === null
      ? []
      : changes.filter((change) => change.recordedRevision > completionRevision);
  const changesAfterEvidence =
    latestEvidenceRevision === null
      ? []
      : changes.filter((change) => change.recordedRevision > latestEvidenceRevision);

  const drifts: RealityDrift[] = [];
  if (outsidePathChanges > 0) {
    drifts.push(
      driftOf(
        'change_outside_paths',
        outsidePaths.size,
        latestOutsideRevision,
        [...outsidePaths],
      ),
    );
  }
  if (item.status === 'completed' && changesAfterCompletion.length > 0) {
    drifts.push(
      driftOf(
        'completed_with_later_change',
        changesAfterCompletion.length,
        changesAfterCompletion[0]!.recordedRevision,
      ),
    );
  }
  if (latestEvidenceRevision !== null && changesAfterEvidence.length > 0) {
    drifts.push(
      driftOf(
        'evidence_before_change',
        changesAfterEvidence.length,
        changesAfterEvidence[0]!.recordedRevision,
      ),
    );
  }
  drifts.sort(
    (left, right) =>
      REALITY_DRIFT_CODES.indexOf(left.code) - REALITY_DRIFT_CODES.indexOf(right.code),
  );

  return {
    itemId: item.id,
    itemName: item.name,
    status: item.status,
    declared: declaration !== null,
    declaredPaths: declaration?.paths ?? [],
    declaredReason: declaration?.reason ?? null,
    declaredRevision: declaration?.declaredRevision ?? null,
    declaredAt: declaration?.declaredAt ?? null,
    latestChangeRevision: changes.length === 0 ? null : changes[0]!.recordedRevision,
    latestEvidenceRevision,
    latestCheckRevision: latestRevisionForItem(state, item.id, 'criterion.checked'),
    latestReviewRevision: latestRevisionForItem(state, item.id, 'review.recorded'),
    completionRevision,
    changes: changes.length,
    changesAfterDeclaration: afterDeclaration.length,
    coveredChanges,
    outsidePathChanges,
    outsidePathFiles: outsidePaths.size,
    changesAfterCompletion: changesAfterCompletion.length,
    changesAfterEvidence: changesAfterEvidence.length,
    truncatedChanges,
    drifts,
  };
}

function boundaryOf(): RealityBoundary {
  return {
    readOnly: true,
    writes: [],
    heuristic: true,
    gate: 'none',
    facts:
      '路径声明取每事项最新一条 item.paths_declared；改动 / 证据 / 检查 / 审查 / 完成 revision 直接取自事件流；事项范围取版本子树。',
    hints:
      '固定 code 顺序与严重度，每条 heuristic: true；不是审查结论，不阻断命令，也不改变 ready / complete / ship。',
  };
}

/**
 * 构建 reality/v1。
 *
 * 纯函数、只读：同一 state / options 输出完全一致，不修改 state。
 * versionId 不存在或已删除直接抛 DomainError，不猜范围。
 */
export function buildReality(
  state: ProjectState,
  options: BuildRealityOptions = {},
): RealityProjection {
  const versionId = options.versionId ?? null;
  const version = versionId === null ? null : state.versions[versionId];
  if (versionId !== null && (version === undefined || version === null || version.deletedAt !== null)) {
    throw new DomainError('INVALID_ARGUMENT', `版本不存在或已删除：${versionId}`, { versionId });
  }

  const items = scopedItems(state, versionId);
  const declarations = latestPathsDeclarations(state);
  const changesByItem = new Map<string, ChangeRecord[]>();
  for (const change of projectChanges(state)) {
    const list = changesByItem.get(change.itemId) ?? [];
    list.push(change);
    changesByItem.set(change.itemId, list);
  }

  const entries = items.map((item) =>
    entryOf(state, item, declarations.get(item.id) ?? null, changesByItem.get(item.id) ?? []),
  );

  const hints: RealityHint[] = [];
  for (const code of REALITY_DRIFT_CODES) {
    for (const entry of entries) {
      for (const drift of entry.drifts) {
        if (drift.code !== code) continue;
        hints.push({
          code,
          severity: drift.severity,
          heuristic: true,
          itemId: entry.itemId,
          itemName: entry.itemName,
          count: drift.count,
          latestRevision: drift.latestRevision,
          refs: drift.refs,
          message: REALITY_DRIFT_MESSAGES[code],
          closeHint: REALITY_DRIFT_CLOSE_HINTS[code],
        });
      }
    }
  }

  const byCode = Object.fromEntries(
    REALITY_DRIFT_CODES.map((code) => [code, 0]),
  ) as Record<RealityDriftCode, number>;
  for (const hint of hints) byCode[hint.code] += 1;

  return {
    schemaVersion: REALITY_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    version: version === null || version === undefined ? null : { id: version.id, name: version.name },
    counts: {
      items: entries.length,
      declared: entries.filter((entry) => entry.declared).length,
      undeclared: entries.filter((entry) => !entry.declared).length,
      changes: entries.reduce((total, entry) => total + entry.changes, 0),
      coveredChanges: entries.reduce((total, entry) => total + entry.coveredChanges, 0),
      outsidePathChanges: entries.reduce((total, entry) => total + entry.outsidePathChanges, 0),
      outsidePathFiles: entries.reduce((total, entry) => total + entry.outsidePathFiles, 0),
      hints: hints.length,
      byCode,
    },
    entries,
    hints,
    boundary: boundaryOf(),
  };
}

/* ------------------------------------------------------------------ */
/* 改动归属：从 git 提交到事项的路径映射（change-attribution/v1）        */
/* ------------------------------------------------------------------ */

/** 改动归属投影的协议版本。 */
export const CHANGE_ATTRIBUTION_SCHEMA_VERSION = 'change-attribution/v1' as const;

/**
 * 归属结论：
 * - assigned：一个 commit 的全部文件只命中一个事项，生成一条 record_change 草案；
 * - ambiguous：命中多个事项，只列候选，不自动归属；
 * - unassigned：一个事项都没命中。
 */
export type ChangeAttributionOutcome = 'assigned' | 'ambiguous' | 'unassigned';

/**
 * v1 路径匹配规则（固定文本，写入输出）。
 * 只做确定性匹配，不做 glob / 模糊 / 大小写折叠，避免规则复杂化。
 */
export const CHANGE_ATTRIBUTION_RULES: readonly string[] = [
  '路径匹配：文件路径等于声明路径，或位于声明路径之下（把声明路径当目录前缀）；不做 glob、模糊或大小写折叠。',
  '只使用每个事项最新一条 item.paths_declared；未声明（或声明 0 条）的事项不参与匹配。',
  '一个 commit 的全部文件只命中一个事项时为 assigned，生成一条 record_change 草案；命中多个事项时为 ambiguous，只列候选不归属；一个都不命中时为 unassigned。',
  '没有命中的文件不产生候选，但仍列在该 commit 的文件里；文件清单被截断时只按可见文件归属。',
  '草案只是本地输出：--out 只写文件，不写项目；确认前先用 rdhub plan check <文件> 审查。',
];

/** 一条来自本地 git 的文件事实；core 不认识 git，只接收结构化的改动。 */
export interface ChangeAttributionInputFile {
  path: string;
  status?: ChangeFileStatus;
  additions?: number | null;
  deletions?: number | null;
}

/** 一条来自本地 git 的提交事实：commit + 标题 + 文件 + 可选统计。 */
export interface ChangeAttributionInputCommit {
  commit: string;
  title?: string;
  files: readonly ChangeAttributionInputFile[];
  stats?: {
    files?: number;
    additions?: number | null;
    deletions?: number | null;
  };
}

/** 一条 record_change 草案命令；结构上就是 Command 的一条。 */
export interface ChangeAttributionCommand {
  type: 'record_change';
  itemId: string;
  commit: string;
  summary: string;
  files: ChangeFileInput[];
  totals?: ChangeTotals;
}

/** 单个文件的归属：命中的事项 id（稳定排序）与结论。 */
export interface ChangeAttributionFile {
  path: string;
  itemIds: string[];
  outcome: ChangeAttributionOutcome;
}

/** 候选事项：id + 名称，供人处理歧义。 */
export interface ChangeAttributionCandidate {
  id: string;
  name: string;
}

/** 单个 commit 的归属结果。 */
export interface ChangeAttributionCommit {
  commit: string;
  title: string;
  outcome: ChangeAttributionOutcome;
  /** 全部文件命中事项的并集（稳定排序）。 */
  itemIds: string[];
  candidates: ChangeAttributionCandidate[];
  files: ChangeAttributionFile[];
  /** 文件清单是否被截断；截断时只按可见文件归属。 */
  filesTruncated: boolean;
  /** 仅 assigned 时的一条 record_change 草案；其余为 null。 */
  command: ChangeAttributionCommand | null;
}

/** 固定计数：全部来自输入的提交与事项声明。 */
export interface ChangeAttributionCounts {
  commits: number;
  assigned: number;
  ambiguous: number;
  unassigned: number;
  files: number;
  assignedFiles: number;
  ambiguousFiles: number;
  unassignedFiles: number;
}

/** change-attribution/v1 固定输出。 */
export interface ChangeAttributionProjection {
  schemaVersion: typeof CHANGE_ATTRIBUTION_SCHEMA_VERSION;
  projectId: string;
  revision: number;
  version: { id: string; name: string } | null;
  rules: string[];
  counts: ChangeAttributionCounts;
  commits: ChangeAttributionCommit[];
  /** 只含 assigned 的 record_change 草案，顺序与 commits 一致。 */
  commands: ChangeAttributionCommand[];
}

export interface BuildChangeAttributionOptions {
  /** 只在该版本子树里匹配事项；缺省匹配全项目。 */
  versionId?: string | null;
}

function outcomeOf(itemIds: readonly string[]): ChangeAttributionOutcome {
  if (itemIds.length === 0) return 'unassigned';
  return itemIds.length === 1 ? 'assigned' : 'ambiguous';
}

function summaryOf(commit: string, title: string | undefined): string {
  const trimmed = title?.trim() ?? '';
  const fallback = `改动 ${commit.slice(0, 12)}`;
  const summary = trimmed.length === 0 ? fallback : trimmed;
  return summary.length > CHANGE_SUMMARY_LIMIT
    ? summary.slice(0, CHANGE_SUMMARY_LIMIT)
    : summary;
}

function totalsOf(input: ChangeAttributionInputCommit): ChangeTotals | undefined {
  const stats = input.stats;
  if (stats === undefined) return undefined;
  const totals: ChangeTotals = {};
  if (stats.files !== undefined) totals.files = stats.files;
  if (typeof stats.additions === 'number') totals.additions = stats.additions;
  if (typeof stats.deletions === 'number') totals.deletions = stats.deletions;
  return Object.keys(totals).length === 0 ? undefined : totals;
}

/**
 * 把一批 git 提交按路径声明归属到事项（change-attribution/v1）。
 *
 * 纯函数、只读：不写 state、不产生事件、不改变任何门禁。
 * commit 的输入已经由 CLI 本地 git 采集；core 只做确定性的路径匹配与草案生成。
 * versionId 不存在或已删除直接 Fail Fast，不猜范围。
 */
export function buildChangeAttribution(
  state: ProjectState,
  commits: readonly ChangeAttributionInputCommit[],
  options: BuildChangeAttributionOptions = {},
): ChangeAttributionProjection {
  const versionId = options.versionId ?? null;
  const version = versionId === null ? null : state.versions[versionId];
  if (
    versionId !== null &&
    (version === undefined || version === null || version.deletedAt !== null)
  ) {
    throw new DomainError('INVALID_ARGUMENT', `版本不存在或已删除：${versionId}`, { versionId });
  }

  const items = scopedItems(state, versionId);
  const declarations = latestPathsDeclarations(state);
  const owned = items
    .map((item) => ({
      item,
      paths: declarations.get(item.id)?.paths ?? [],
    }))
    .filter((entry) => entry.paths.length > 0);
  const nameById = new Map(items.map((item) => [item.id, item.name]));

  const results: ChangeAttributionCommit[] = [];
  const commands: ChangeAttributionCommand[] = [];
  const counts: ChangeAttributionCounts = {
    commits: 0,
    assigned: 0,
    ambiguous: 0,
    unassigned: 0,
    files: 0,
    assignedFiles: 0,
    ambiguousFiles: 0,
    unassignedFiles: 0,
  };

  for (const input of commits) {
    const totals = totalsOf(input);
    const normalized = normalizeRecordedChange({
      commit: input.commit,
      summary: summaryOf(input.commit, input.title),
      files: input.files,
      ...(totals === undefined ? {} : { totals }),
    });

    const files: ChangeAttributionFile[] = normalized.files.map((file) => {
      const itemIds = owned
        .filter((entry) => pathCoveredBy(entry.paths, file.path))
        .map((entry) => entry.item.id)
        .sort(compareText);
      return { path: file.path, itemIds, outcome: outcomeOf(itemIds) };
    });

    const itemIds = [...new Set(files.flatMap((file) => file.itemIds))].sort(compareText);
    const outcome = outcomeOf(itemIds);
    const candidates = itemIds.map((id) => ({ id, name: nameById.get(id) ?? id }));

    let command: ChangeAttributionCommand | null = null;
    if (outcome === 'assigned') {
      const itemId = itemIds[0]!;
      command = {
        type: 'record_change',
        itemId,
        commit: normalized.commit,
        summary: normalized.summary,
        files: normalized.files.map((file) => ({
          path: file.path,
          status: file.status ?? 'modified',
          additions: file.additions,
          deletions: file.deletions,
        })),
        totals: {
          files: normalized.stats.files ?? normalized.files.length,
          ...(normalized.stats.additions === null
            ? {}
            : { additions: normalized.stats.additions }),
          ...(normalized.stats.deletions === null
            ? {}
            : { deletions: normalized.stats.deletions }),
        },
      };
      commands.push(command);
    }

    counts.commits += 1;
    counts[outcome] += 1;
    for (const file of files) {
      counts.files += 1;
      if (file.outcome === 'assigned') counts.assignedFiles += 1;
      else if (file.outcome === 'ambiguous') counts.ambiguousFiles += 1;
      else counts.unassignedFiles += 1;
    }

    results.push({
      commit: normalized.commit,
      title: input.title?.trim() ?? '',
      outcome,
      itemIds,
      candidates,
      files,
      filesTruncated: normalized.filesTruncated,
      command,
    });
  }

  return {
    schemaVersion: CHANGE_ATTRIBUTION_SCHEMA_VERSION,
    projectId: state.project.id,
    revision: state.project.revision,
    version:
      version === null || version === undefined
        ? null
        : { id: version.id, name: version.name },
    rules: [...CHANGE_ATTRIBUTION_RULES],
    counts,
    commits: results,
    commands,
  };
}
