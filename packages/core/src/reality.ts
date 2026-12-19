import { effectiveScope } from './alignment.js';
import {
  CHANGE_FILE_LIMIT,
  CHANGE_FILE_STATUSES,
  CHANGE_SUMMARY_LIMIT,
  normalizeChangePath,
  normalizeRecordedChange,
  projectChanges,
  type ChangeFileInput,
  type ChangeFileStatus,
  type ChangeRecord,
  type ChangeTotals,
} from './changes.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import { childItemIds, descendantItemIds, versionItemIds } from './graph.js';
import {
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
  INQUIRY_QUESTION_MAX_LENGTH,
  INQUIRY_SCOPES,
} from './inquiry.js';
import type { PlanCheckFinding } from './plan.js';
import { buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import type {
  Actor,
  DomainEvent,
  InquiryOptionInput,
  InquiryScope,
  ItemRecord,
  LifecycleStatus,
  ProgressKind,
  ProjectState,
  ProposalDiffSummary,
  VersionRecord,
} from './types.js';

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

/* ------------------------------------------------------------------ */
/* AI 成案：reality-context/v1、reality-draft/v1 与提案                  */
/* ------------------------------------------------------------------ */

/** 工程现实上下文的协议版本。 */
export const REALITY_CONTEXT_SCHEMA_VERSION = 'reality-context/v1' as const;

/** 工程现实草案的协议版本。 */
export const REALITY_DRAFT_SCHEMA_VERSION = 'reality-draft/v1' as const;

/**
 * 一份草案最多多少个操作：与 record_proposal 的提案命令上限
 * （PROPOSAL_COMMAND_LIMIT = 49）一致；reality.test.ts 断言两者相等。
 *
 * 这里不 import proposal 的常量：commands.ts 依赖 reality.ts，
 * 模块求值期读取会形成求值环。
 */
export const REALITY_DRAFT_OPERATION_LIMIT = 49;

/** 上下文每类最近事实的默认条数。 */
export const REALITY_CONTEXT_RECENT_LIMIT = 10;

/** 上下文事项条目的默认上限。 */
export const REALITY_CONTEXT_ITEM_LIMIT = 50;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const REALITY_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const REALITY_DRAFT_INTENT_LIMIT = 2000;

/** 草案允许的操作类型；顺序即展示顺序。 */
export const REALITY_DRAFT_OPERATION_TYPES = [
  'record_change',
  'declare_item_paths',
  'add_progress_record',
  'record_inquiry',
  'reopen_node',
] as const;

export type RealityDraftOperationType = (typeof REALITY_DRAFT_OPERATION_TYPES)[number];

/** 不可逆操作：永不进入推荐，应用前必须由人批准。 */
export const REALITY_DRAFT_IRREVERSIBLE_OPERATIONS = ['reopen_node'] as const;

/** 可推荐操作：不包含任何不可逆操作。 */
export const REALITY_DRAFT_RECOMMENDED_OPERATIONS = [
  'record_change',
  'declare_item_paths',
  'add_progress_record',
  'record_inquiry',
] as const;

/** type 是否是白名单操作；命令层与解析器共用同一口径。 */
export function isRealityDraftOperation(value: unknown): value is RealityDraftOperationType {
  return (
    typeof value === 'string' &&
    (REALITY_DRAFT_OPERATION_TYPES as readonly string[]).includes(value)
  );
}

/** 一条白名单命令的固定元信息；irreversible 的操作永不 recommended。 */
export interface RealityDraftOperationSpec {
  type: RealityDraftOperationType;
  irreversible: boolean;
  recommended: boolean;
  purpose: string;
}

const REALITY_OPERATION_PURPOSES: Readonly<Record<RealityDraftOperationType, string>> = {
  record_change: '记录一次已有 commit 的改动事实：只追加 change.recorded，不改事项字段。',
  declare_item_paths: '声明事项拥有的路径：只追加 item.paths_declared。',
  add_progress_record: '追加一条推进记录，可选带目标进度增量。',
  record_inquiry: '记录一条待回答问询：不回答、不改任何实体。',
  reopen_node: '重新打开已完成事项：不可逆，改变事项状态并增加返工次数；永不作为推荐。',
};

/** 固定顺序的白名单命令；reopen_node 标为不可逆且不推荐。 */
export function realityOperationSpecs(): RealityDraftOperationSpec[] {
  return REALITY_DRAFT_OPERATION_TYPES.map((type) => ({
    type,
    irreversible: (REALITY_DRAFT_IRREVERSIBLE_OPERATIONS as readonly string[]).includes(type),
    recommended: (REALITY_DRAFT_RECOMMENDED_OPERATIONS as readonly string[]).includes(type),
    purpose: REALITY_OPERATION_PURPOSES[type],
  }));
}

/** 版本焦点：承诺与预期。 */
export interface RealityContextVersion {
  id: string;
  name: string;
  status: LifecycleStatus;
  /** 版本交付一句话（promise）。 */
  promise: string;
  expectation: string | null;
}

/** 一条对账子句；没有对账时是唯一一条 delivery 伪子句。 */
export interface RealityContextClause {
  key: string;
  text: string;
  source: 'alignment' | 'delivery';
  goalIds: string[];
  covered: boolean;
  explained: boolean;
  /** 有效范围决定的结论；没有时为 null。 */
  decision: string | null;
}

/** 一个事项的路径声明与启发式漂移摘要。 */
export interface RealityContextItem {
  itemId: string;
  itemName: string;
  status: LifecycleStatus;
  declaredPaths: string[];
  declaredRevision: number | null;
  drifts: Array<{
    code: RealityDriftCode;
    severity: RealityDriftSeverity;
    heuristic: true;
    count: number;
    latestRevision: number | null;
    refs: string[];
  }>;
}

/** 最近事实的种类：改动 / 证据 / 检查 / 审查。 */
export type RealityContextFactKind = 'change' | 'evidence' | 'check' | 'review';

/** 一条最近事实：只读摘要 + 可引用标识。 */
export interface RealityContextFact {
  kind: RealityContextFactKind;
  revision: number;
  occurredAt: string;
  itemId: string;
  itemName: string;
  summary: string;
  refs: string[];
}

/** 各节上限；--limit 同时覆盖全部节。 */
export interface RealityContextLimits {
  items: number;
  changes: number;
  evidence: number;
  checks: number;
  reviews: number;
}

/** 单节截断信息：total 是全量，kept 是保留数。 */
export interface RealityContextTruncation {
  total: number;
  kept: number;
  limit: number;
  truncated: boolean;
}

export type RealityContextTruncations = Record<
  'items' | 'changes' | 'evidence' | 'checks' | 'reviews',
  RealityContextTruncation
>;

/** 最近事实按种类分组，最新在前。 */
export interface RealityContextRecent {
  changes: RealityContextFact[];
  evidence: RealityContextFact[];
  checks: RealityContextFact[];
  reviews: RealityContextFact[];
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface RealityDraftContract {
  schemaVersion: typeof REALITY_DRAFT_SCHEMA_VERSION;
  operations: readonly RealityDraftOperationType[];
  irreversible: readonly RealityDraftOperationType[];
  recommended: readonly RealityDraftOperationType[];
  limits: {
    operations: number;
    changes: number;
    paths: number;
    reason: number;
    proposalReason: number;
    intent: number;
  };
  /** 引用来源：草案里的 id 必须来自当前项目状态。 */
  referenceSource: 'state';
  version: string;
  operation: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 边界声明：上下文只读，草案只做结构与引用校验。 */
export interface RealityContextBoundary {
  readOnly: true;
  writes: readonly [];
  clock: string;
  facts: string;
  hints: string;
  draft: string;
  apply: string;
}

/** reality-context/v1 固定输出。 */
export interface RealityContext {
  schemaVersion: typeof REALITY_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  version: RealityContextVersion;
  /** 对账子句；没有对账时是唯一一条 delivery 伪子句。 */
  clauses: RealityContextClause[];
  /** 版本子树内的事项：路径声明与漂移摘要。 */
  items: RealityContextItem[];
  /** 最近改动 / 证据 / 检查 / 审查，最新在前。 */
  recent: RealityContextRecent;
  /** 可用命令白名单：reopen_node 不可逆且不推荐。 */
  commands: RealityDraftOperationSpec[];
  /** 固定 code 顺序的启发式提示，每条 heuristic: true。 */
  hints: RealityHint[];
  limits: RealityContextLimits;
  truncation: RealityContextTruncations;
  draft: RealityDraftContract;
  boundary: RealityContextBoundary;
}

export interface BuildRealityContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 每节上限覆盖；必须是正整数。缺省用各节默认值。 */
  limit?: number;
}

function realityContextLimits(limit: number | undefined): RealityContextLimits {
  if (
    limit !== undefined &&
    (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1)
  ) {
    throw new DomainError('INVALID_ARGUMENT', 'limit 必须是正整数', { limit });
  }
  return {
    items: limit ?? REALITY_CONTEXT_ITEM_LIMIT,
    changes: limit ?? REALITY_CONTEXT_RECENT_LIMIT,
    evidence: limit ?? REALITY_CONTEXT_RECENT_LIMIT,
    checks: limit ?? REALITY_CONTEXT_RECENT_LIMIT,
    reviews: limit ?? REALITY_CONTEXT_RECENT_LIMIT,
  };
}

function realityTruncationOf(total: number, kept: number, limit: number): RealityContextTruncation {
  return { total, kept, limit, truncated: kept < total };
}

/** 按版本 id 或唯一名称解析；不存在 / 已删除 / 重名都 Fail Fast。 */
export function resolveRealityVersion(state: ProjectState, ref: string): VersionRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '版本引用不能为空', { ref });
  }
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, {
      target,
      deleted: true,
    });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((left, right) => compareText(left.id, right.id));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
}

/** 按事项 id 或唯一名称解析；不存在 / 已删除 / 重名都 Fail Fast。 */
export function resolveRealityItem(state: ProjectState, ref: string): ItemRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '事项引用不能为空', { ref });
  }
  const byId = state.items[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `事项已删除：${target}`, {
      target,
      deleted: true,
    });
  }
  const matches = Object.values(state.items)
    .filter((item) => item.deletedAt === null && item.name === target)
    .sort((left, right) => compareText(left.id, right.id));
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个事项叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((item) => ({ id: item.id, name: item.name })),
    });
  }
  throw new DomainError('NODE_NOT_FOUND', `事项不存在：${target}`, { target });
}

function realityFactKindOf(type: DomainEvent['type']): RealityContextFactKind | null {
  switch (type) {
    case 'change.recorded':
      return 'change';
    case 'evidence.submitted':
      return 'evidence';
    case 'criterion.checked':
      return 'check';
    case 'review.recorded':
      return 'review';
    default:
      return null;
  }
}

function realityFactOfEvent(
  state: ProjectState,
  event: DomainEvent,
  kind: RealityContextFactKind,
): RealityContextFact | null {
  const itemId = event.nodeId;
  if (itemId === null) return null;
  const item = state.items[itemId];
  if (item === undefined || item.deletedAt !== null) return null;
  const payload = event.payload ?? {};
  const refs: string[] = [];
  let summary = '';
  if (kind === 'change') {
    const commit = typeof payload['commit'] === 'string' ? payload['commit'] : '';
    const text = typeof payload['summary'] === 'string' ? payload['summary'] : '';
    summary = `${commit.slice(0, 12)} ${text}`.trim();
    if (commit.length > 0) refs.push(commit);
  } else if (kind === 'evidence') {
    const uri = typeof payload['uri'] === 'string' ? payload['uri'] : '';
    const evidenceId = typeof payload['evidenceId'] === 'string' ? payload['evidenceId'] : '';
    summary = uri;
    if (evidenceId.length > 0) refs.push(evidenceId);
    if (uri.length > 0) refs.push(uri);
  } else if (kind === 'check') {
    const criterionId =
      typeof payload['criterionId'] === 'string' ? payload['criterionId'] : '';
    const passed = payload['passed'] === true;
    const exitCode = typeof payload['exitCode'] === 'number' ? payload['exitCode'] : null;
    summary = `${criterionId} → ${passed ? 'passed' : 'failed'}${
      exitCode === null ? '' : ` (exit ${exitCode})`
    }`;
    if (criterionId.length > 0) refs.push(criterionId);
  } else {
    const verdict = typeof payload['verdict'] === 'string' ? payload['verdict'] : '';
    const reviewId = typeof payload['reviewId'] === 'string' ? payload['reviewId'] : '';
    summary = `review ${verdict}`.trim();
    if (reviewId.length > 0) refs.push(reviewId);
  }
  return {
    kind,
    revision: event.projectRevision,
    occurredAt: event.occurredAt,
    itemId,
    itemName: item.name,
    summary,
    refs,
  };
}

function realityDraftContractOf(): RealityDraftContract {
  return {
    schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
    operations: [...REALITY_DRAFT_OPERATION_TYPES],
    irreversible: [...REALITY_DRAFT_IRREVERSIBLE_OPERATIONS],
    recommended: [...REALITY_DRAFT_RECOMMENDED_OPERATIONS],
    limits: {
      operations: REALITY_DRAFT_OPERATION_LIMIT,
      changes: CHANGE_FILE_LIMIT,
      paths: DECLARED_PATHS_LIMIT,
      reason: REALITY_REASON_MAX_LENGTH,
      proposalReason: REALITY_PROPOSAL_REASON_LIMIT,
      intent: REALITY_DRAFT_INTENT_LIMIT,
    },
    referenceSource: 'state',
    version: 'version：可选；提供时所有事项引用必须属于该版本子树（按 id 或唯一名称）。',
    operation:
      'operations：record_change / declare_item_paths / add_progress_record / record_inquiry / reopen_node；item 支持事项 id 或唯一名称，scopeId / goalId 必须是当前项目里的实体 id。',
    check: 'rdhub reality propose --from <文件> --dry-run：解析草案、校验引用并逐条预演；不落库。',
    propose: 'rdhub reality propose --from <文件>：只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令；Agent 不能批准。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令，之后才追加内嵌事件；Agent 不能应用。',
    readBack: 'rdhub reality context <版本> 或 rdhub reality <版本>：应用后读回路径与漂移。',
  };
}

function realityContextBoundaryOf(): RealityContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '版本承诺 / 子句 / 范围决定来自 alignment/v1；事项路径与漂移来自 reality/v1；最近改动 / 证据 / 检查 / 审查原样取自事件流。',
    hints: '提示全部 heuristic: true；不是审查结论、不进入门禁。',
    draft: '草案只校验结构、类型白名单与引用归属；领域语义由命令层 execute / simulatePlan 逐条校验。',
    apply:
      'reality propose 只写提案；批准与应用是独立步骤，应用前不追加任何内嵌事件；reopen_node 仍走原状态机与权限校验。',
  };
}

/**
 * 构建 reality-context/v1。
 *
 * 纯函数、只读：同一 state / generatedAt / limit 输出完全一致。
 * 版本解析失败（不存在、已删除、重名）直接抛 DomainError，不猜版本。
 */
export function buildRealityContext(
  state: ProjectState,
  versionRef: string,
  options: BuildRealityContextOptions,
): RealityContext {
  const limits = realityContextLimits(options.limit);
  const version = resolveRealityVersion(state, versionRef);
  const scope = effectiveScope(state, version.id, { generatedAt: options.generatedAt });
  const reality = buildReality(state, { versionId: version.id });

  const clauseEntries: RealityContextClause[] =
    scope.latest === null
      ? [
          {
            key: 'delivery',
            text: version.description,
            source: 'delivery',
            goalIds: [],
            covered: false,
            explained: false,
            decision: null,
          },
        ]
      : scope.clauses.map((clause) => ({
          key: clause.key,
          text: clause.text,
          source: 'alignment' as const,
          goalIds: [...clause.goalIds],
          covered: clause.covered,
          explained: clause.explained,
          decision: clause.decision?.resolution ?? null,
        }));

  const itemEntries: RealityContextItem[] = reality.entries.map((entry) => ({
    itemId: entry.itemId,
    itemName: entry.itemName,
    status: entry.status,
    declaredPaths: [...entry.declaredPaths],
    declaredRevision: entry.declaredRevision,
    drifts: entry.drifts.map((drift) => ({
      code: drift.code,
      severity: drift.severity,
      heuristic: true as const,
      count: drift.count,
      latestRevision: drift.latestRevision,
      refs: [...drift.refs],
    })),
  }));
  const items = itemEntries.slice(0, limits.items);

  const itemIds = new Set(reality.entries.map((entry) => entry.itemId));
  const factsByKind: Record<RealityContextFactKind, RealityContextFact[]> = {
    change: [],
    evidence: [],
    check: [],
    review: [],
  };
  const indexed = state.events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => event !== null && typeof event === 'object')
    .sort(
      (left, right) =>
        left.event.projectRevision - right.event.projectRevision || left.index - right.index,
    );
  for (const { event } of indexed) {
    if (event.projectId !== state.project.id) continue;
    const kind = realityFactKindOf(event.type);
    if (kind === null) continue;
    const fact = realityFactOfEvent(state, event, kind);
    if (fact === null || !itemIds.has(fact.itemId)) continue;
    factsByKind[kind].push(fact);
  }
  for (const kind of ['change', 'evidence', 'check', 'review'] as const) {
    factsByKind[kind].reverse();
  }

  const recent: RealityContextRecent = {
    changes: factsByKind.change.slice(0, limits.changes),
    evidence: factsByKind.evidence.slice(0, limits.evidence),
    checks: factsByKind.check.slice(0, limits.checks),
    reviews: factsByKind.review.slice(0, limits.reviews),
  };

  return {
    schemaVersion: REALITY_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    version: {
      id: version.id,
      name: version.name,
      status: version.status,
      promise: scope.version.delivery,
      expectation: scope.version.expectation,
    },
    clauses: clauseEntries,
    items,
    recent,
    commands: realityOperationSpecs(),
    hints: reality.hints,
    limits,
    truncation: {
      items: realityTruncationOf(itemEntries.length, items.length, limits.items),
      changes: realityTruncationOf(factsByKind.change.length, recent.changes.length, limits.changes),
      evidence: realityTruncationOf(
        factsByKind.evidence.length,
        recent.evidence.length,
        limits.evidence,
      ),
      checks: realityTruncationOf(factsByKind.check.length, recent.checks.length, limits.checks),
      reviews: realityTruncationOf(factsByKind.review.length, recent.reviews.length, limits.reviews),
    },
    draft: realityDraftContractOf(),
    boundary: realityContextBoundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// reality-draft/v1：结构校验 + 引用校验 + 命令映射
// ---------------------------------------------------------------------------

/** 草案里的一条目标进度增量；before 省略时用目标当前进度。 */
export interface RealityDraftGoalDelta {
  goalId: string;
  before?: number | null;
  after: number | null;
}

/** 草案里的一条操作；字段与对应命令同名同义。 */
export type RealityDraftOperation =
  | {
      type: 'record_change';
      item: string;
      commit: string;
      summary: string;
      files: ChangeFileInput[];
      totals?: ChangeTotals;
    }
  | { type: 'declare_item_paths'; item: string; paths: string[]; reason: string }
  | {
      type: 'add_progress_record';
      item: string;
      kind: ProgressKind;
      content: string;
      outcome?: string;
      cognition?: string;
      decisions?: string;
      goalDeltas?: RealityDraftGoalDelta[];
    }
  | {
      type: 'record_inquiry';
      scope: InquiryScope;
      scopeId?: string;
      question: string;
      options: InquiryOptionInput[];
      recommendationIndex?: number;
      blocking: boolean;
    }
  | { type: 'reopen_node'; item: string; reason?: string };

/** 草案信封 + 操作列表；只描述要提交什么，不描述领域规则。 */
export interface RealityDraft {
  schemaVersion: typeof REALITY_DRAFT_SCHEMA_VERSION;
  version?: string;
  reason: string;
  intent?: string;
  baselineRevision?: number;
  proposalId?: string;
  planId?: string;
  operations: RealityDraftOperation[];
}

const REALITY_DRAFT_FIELDS = [
  'schemaVersion',
  'version',
  'reason',
  'intent',
  'baselineRevision',
  'proposalId',
  'planId',
  'operations',
] as const;

function realityInvalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

function realityDraftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw realityInvalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertRealityDraftFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw realityInvalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function requiredRealityText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw realityInvalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw realityInvalid(`${field} 不能为空`, { field });
  }
  if (limit !== undefined && text.length > limit) {
    throw realityInvalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

function optionalRealityText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredRealityText(record, key, field, limit);
}

function optionalRealityRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw realityInvalid('baselineRevision 必须是非负整数', {
      field: 'baselineRevision',
      value,
    });
  }
  return value;
}

/** 非负整数或 null；缺省返回 undefined。 */
function optionalRealityCount(
  record: Record<string, unknown>,
  key: string,
  field: string,
): number | null | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw realityInvalid(`${field} 必须是非负整数或 null`, { field, value });
  }
  return value;
}

function realityProgressValue(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw realityInvalid(`${field} 必须是 0–1 的数字`, { field, value });
  }
  return value;
}

function realityChangeFiles(value: unknown, field: string): ChangeFileInput[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw realityInvalid(`${field} 必须是至少 1 条的数组`, { field });
  }
  if (value.length > CHANGE_FILE_LIMIT) {
    throw realityInvalid(`${field} 不能超过 ${CHANGE_FILE_LIMIT} 条：${value.length}`, {
      field,
      count: value.length,
      limit: CHANGE_FILE_LIMIT,
    });
  }
  return value.map((raw, index) => {
    const at = `${field}[${index}]`;
    const record = realityDraftRecord(raw, at);
    assertRealityDraftFields(record, ['path', 'status', 'additions', 'deletions'], at);
    const path = requiredRealityText(record, 'path', `${at}.path`);
    let status: ChangeFileStatus | undefined;
    if (record['status'] !== undefined) {
      const rawStatus = record['status'];
      if (
        typeof rawStatus !== 'string' ||
        !(CHANGE_FILE_STATUSES as readonly string[]).includes(rawStatus)
      ) {
        throw realityInvalid(
          `${at}.status 非法：${String(rawStatus)}（可选 ${CHANGE_FILE_STATUSES.join(' / ')}）`,
          { field: at, status: rawStatus },
        );
      }
      status = rawStatus as ChangeFileStatus;
    }
    const additions = optionalRealityCount(record, 'additions', `${at}.additions`);
    const deletions = optionalRealityCount(record, 'deletions', `${at}.deletions`);
    return {
      path,
      ...(status === undefined ? {} : { status }),
      ...(additions === undefined ? {} : { additions }),
      ...(deletions === undefined ? {} : { deletions }),
    };
  });
}

function realityChangeTotals(value: unknown, field: string): ChangeTotals | undefined {
  if (value === undefined) return undefined;
  const record = realityDraftRecord(value, field);
  assertRealityDraftFields(record, ['files', 'additions', 'deletions'], field);
  const totals: ChangeTotals = {};
  for (const key of ['files', 'additions', 'deletions'] as const) {
    if (record[key] === undefined) continue;
    const parsed = record[key];
    if (typeof parsed !== 'number' || !Number.isInteger(parsed) || parsed < 0) {
      throw realityInvalid(`${field}.${key} 必须是非负整数`, {
        field: `${field}.${key}`,
        value: parsed,
      });
    }
    totals[key] = parsed;
  }
  return Object.keys(totals).length === 0 ? undefined : totals;
}

function realityGoalDeltas(
  value: unknown,
  field: string,
): RealityDraftGoalDelta[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw realityInvalid(`${field} 必须是数组`, { field });
  }
  return value.map((raw, index) => {
    const at = `${field}[${index}]`;
    const record = realityDraftRecord(raw, at);
    assertRealityDraftFields(record, ['goalId', 'before', 'after'], at);
    const goalId = requiredRealityText(record, 'goalId', `${at}.goalId`);
    const before =
      record['before'] === undefined
        ? undefined
        : record['before'] === null
          ? null
          : realityProgressValue(record['before'], `${at}.before`);
    if (record['after'] === undefined) {
      throw realityInvalid(`${at}.after 必填（可为 null）`, { field: `${at}.after` });
    }
    const after =
      record['after'] === null
        ? null
        : realityProgressValue(record['after'], `${at}.after`);
    return { goalId, ...(before === undefined ? {} : { before }), after };
  });
}

function realityInquiryOptions(value: unknown, field: string): InquiryOptionInput[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw realityInvalid(`${field} 必须是 1–${INQUIRY_OPTION_LIMIT} 条的数组`, { field });
  }
  if (value.length > INQUIRY_OPTION_LIMIT) {
    throw realityInvalid(`${field} 不能超过 ${INQUIRY_OPTION_LIMIT} 条：${value.length}`, {
      field,
      count: value.length,
      limit: INQUIRY_OPTION_LIMIT,
    });
  }
  return value.map((raw, index) => {
    const at = `${field}[${index}]`;
    const record = realityDraftRecord(raw, at);
    assertRealityDraftFields(record, ['label', 'tradeoff'], at);
    const label = requiredRealityText(
      record,
      'label',
      `${at}.label`,
      INQUIRY_OPTION_LABEL_MAX_LENGTH,
    );
    if (record['tradeoff'] === undefined) return { label };
    const tradeoff = requiredRealityText(
      record,
      'tradeoff',
      `${at}.tradeoff`,
      INQUIRY_OPTION_TRADEOFF_MAX_LENGTH,
    );
    return { label, tradeoff };
  });
}

function parseRealityOperation(value: unknown, index: number): RealityDraftOperation {
  const field = `operations[${index}]`;
  const record = realityDraftRecord(value, field);
  const type = record['type'];
  if (!isRealityDraftOperation(type)) {
    throw realityInvalid(
      `${field}.type 非法：${String(type)}（只支持 ${REALITY_DRAFT_OPERATION_TYPES.join(' / ')}）`,
      { field, type },
    );
  }

  if (type === 'record_change') {
    assertRealityDraftFields(
      record,
      ['type', 'item', 'commit', 'summary', 'files', 'totals'],
      field,
    );
    const item = requiredRealityText(record, 'item', `${field}.item`);
    const commit = requiredRealityText(record, 'commit', `${field}.commit`);
    const summary = requiredRealityText(
      record,
      'summary',
      `${field}.summary`,
      CHANGE_SUMMARY_LIMIT,
    );
    const files = realityChangeFiles(record['files'], `${field}.files`);
    const totals = realityChangeTotals(record['totals'], `${field}.totals`);
    return { type, item, commit, summary, files, ...(totals === undefined ? {} : { totals }) };
  }

  if (type === 'declare_item_paths') {
    assertRealityDraftFields(record, ['type', 'item', 'paths', 'reason'], field);
    const item = requiredRealityText(record, 'item', `${field}.item`);
    if (!Array.isArray(record['paths'])) {
      throw realityInvalid(`${field}.paths 必须是数组`, { field: `${field}.paths` });
    }
    const paths = normalizeDeclaredPaths(
      record['paths'].map((entry, pathIndex) => {
        if (typeof entry !== 'string') {
          throw realityInvalid(`${field}.paths[${pathIndex}] 必须是字符串`, {
            field: `${field}.paths[${pathIndex}]`,
          });
        }
        return entry;
      }),
    );
    const reason = requiredRealityText(
      record,
      'reason',
      `${field}.reason`,
      REALITY_REASON_MAX_LENGTH,
    );
    return { type, item, paths, reason };
  }

  if (type === 'add_progress_record') {
    assertRealityDraftFields(
      record,
      ['type', 'item', 'kind', 'content', 'outcome', 'cognition', 'decisions', 'goalDeltas'],
      field,
    );
    const item = requiredRealityText(record, 'item', `${field}.item`);
    const kind = record['kind'];
    if (kind !== 'implementation' && kind !== 'exploration') {
      throw realityInvalid(`${field}.kind 非法：${String(kind)}（可选 implementation / exploration）`, {
        field,
        kind,
      });
    }
    const content = requiredRealityText(record, 'content', `${field}.content`);
    const outcome = optionalRealityText(record, 'outcome', `${field}.outcome`);
    const cognition = optionalRealityText(record, 'cognition', `${field}.cognition`);
    const decisions = optionalRealityText(record, 'decisions', `${field}.decisions`);
    const goalDeltas = realityGoalDeltas(record['goalDeltas'], `${field}.goalDeltas`);
    return {
      type,
      item,
      kind,
      content,
      ...(outcome === undefined ? {} : { outcome }),
      ...(cognition === undefined ? {} : { cognition }),
      ...(decisions === undefined ? {} : { decisions }),
      ...(goalDeltas === undefined ? {} : { goalDeltas }),
    };
  }

  if (type === 'record_inquiry') {
    assertRealityDraftFields(
      record,
      ['type', 'scope', 'scopeId', 'question', 'options', 'recommendationIndex', 'blocking'],
      field,
    );
    const rawScope = record['scope'];
    if (
      typeof rawScope !== 'string' ||
      !(INQUIRY_SCOPES as readonly string[]).includes(rawScope)
    ) {
      throw realityInvalid(
        `${field}.scope 非法：${String(rawScope)}（可选 ${INQUIRY_SCOPES.join(' / ')}）`,
        { field, scope: rawScope },
      );
    }
    const scope = rawScope as InquiryScope;
    const scopeId = optionalRealityText(record, 'scopeId', `${field}.scopeId`);
    if (scope === 'project' && scopeId !== undefined) {
      throw realityInvalid(`${field}.scopeId：project 范围不接受 scopeId`, {
        field: `${field}.scopeId`,
      });
    }
    if (scope !== 'project' && scopeId === undefined) {
      throw realityInvalid(`${field}.scopeId：${scope} 范围必须指定 scopeId`, {
        field: `${field}.scopeId`,
        scope,
      });
    }
    const question = requiredRealityText(
      record,
      'question',
      `${field}.question`,
      INQUIRY_QUESTION_MAX_LENGTH,
    );
    const options = realityInquiryOptions(record['options'], `${field}.options`);
    let recommendationIndex: number | undefined;
    if (record['recommendationIndex'] !== undefined) {
      const raw = record['recommendationIndex'];
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
        throw realityInvalid(`${field}.recommendationIndex 必须是非负整数`, {
          field: `${field}.recommendationIndex`,
          value: raw,
        });
      }
      recommendationIndex = raw;
    }
    const blocking = record['blocking'];
    if (typeof blocking !== 'boolean') {
      throw realityInvalid(`${field}.blocking 必须是布尔值`, {
        field: `${field}.blocking`,
      });
    }
    return {
      type,
      scope,
      ...(scopeId === undefined ? {} : { scopeId }),
      question,
      options,
      ...(recommendationIndex === undefined ? {} : { recommendationIndex }),
      blocking,
    };
  }

  assertRealityDraftFields(record, ['type', 'item', 'reason'], field);
  const item = requiredRealityText(record, 'item', `${field}.item`);
  const reason = optionalRealityText(
    record,
    'reason',
    `${field}.reason`,
    REALITY_REASON_MAX_LENGTH,
  );
  return { type, item, ...(reason === undefined ? {} : { reason }) };
}

/**
 * 解析 reality-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限与操作白名单校验；引用归属需要 state，
 * 见 assertRealityDraftReferences；领域语义交给命令层。
 */
export function parseRealityDraft(value: unknown): RealityDraft {
  const record = realityDraftRecord(value, '草案');
  assertRealityDraftFields(record, REALITY_DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== REALITY_DRAFT_SCHEMA_VERSION) {
    throw realityInvalid(
      `schemaVersion 必须是 ${REALITY_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const version = optionalRealityText(record, 'version', 'version');
  const reason = requiredRealityText(
    record,
    'reason',
    'reason',
    REALITY_PROPOSAL_REASON_LIMIT,
  );
  const intent = optionalRealityText(
    record,
    'intent',
    'intent',
    REALITY_DRAFT_INTENT_LIMIT,
  );
  const baselineRevision = optionalRealityRevision(record);
  const proposalId = optionalRealityText(record, 'proposalId', 'proposalId');
  const planId = optionalRealityText(record, 'planId', 'planId');

  const rawOperations = record['operations'];
  if (!Array.isArray(rawOperations)) {
    throw realityInvalid('operations 必须是数组', { field: 'operations' });
  }
  if (rawOperations.length === 0) {
    throw realityInvalid('operations 不能为空：至少 1 个操作', { field: 'operations' });
  }
  if (rawOperations.length > REALITY_DRAFT_OPERATION_LIMIT) {
    throw realityInvalid(
      `operations 不能超过 ${REALITY_DRAFT_OPERATION_LIMIT} 个：${rawOperations.length}`,
      {
        field: 'operations',
        count: rawOperations.length,
        limit: REALITY_DRAFT_OPERATION_LIMIT,
      },
    );
  }

  return {
    schemaVersion: REALITY_DRAFT_SCHEMA_VERSION,
    ...(version === undefined ? {} : { version }),
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    operations: rawOperations.map(parseRealityOperation),
  };
}

/**
 * 校验草案的引用：事项必须存在且未删除；提供 version 时必须在版本子树内。
 * record_inquiry 的范围实体、add_progress_record 的目标增量也必须存在。
 * 只检查归属，不判断状态机或权限；不修改 state。
 */
export function assertRealityDraftReferences(
  state: ProjectState,
  draft: RealityDraft,
): void {
  const version =
    draft.version === undefined ? null : resolveRealityVersion(state, draft.version);
  const inVersion = (itemId: string): boolean =>
    version === null || descendantItemIds(state, version.id).includes(itemId);

  const assertItem = (ref: string, operationIndex: number): ItemRecord => {
    const item = resolveRealityItem(state, ref);
    if (!inVersion(item.id)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `事项不属于该版本：${item.name}（${item.id}）不在 ${version!.name}（${version!.id}）子树`,
        { itemId: item.id, versionId: version!.id, operationIndex },
      );
    }
    return item;
  };

  draft.operations.forEach((operation, index) => {
    if (operation.type === 'record_inquiry') {
      if (operation.scope === 'project') return;
      const scopeId = operation.scopeId!;
      if (operation.scope === 'version') {
        const target = state.versions[scopeId];
        if (target === undefined || target.deletedAt !== null) {
          throw new DomainError('NODE_NOT_FOUND', `版本不存在或已删除：${scopeId}`, {
            versionId: scopeId,
            operationIndex: index,
          });
        }
      } else if (operation.scope === 'goal') {
        if (state.goals[scopeId] === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `目标不存在：${scopeId}`, {
            goalId: scopeId,
            operationIndex: index,
          });
        }
      } else if (operation.scope === 'item') {
        const target = state.items[scopeId];
        if (target === undefined || target.deletedAt !== null) {
          throw new DomainError('NODE_NOT_FOUND', `事项不存在或已删除：${scopeId}`, {
            itemId: scopeId,
            operationIndex: index,
          });
        }
        if (!inVersion(target.id)) {
          throw new DomainError(
            'INVALID_ARGUMENT',
            `事项不属于该版本：${target.name}（${target.id}）不在 ${version!.name}（${version!.id}）子树`,
            { itemId: target.id, versionId: version!.id, operationIndex: index },
          );
        }
      } else {
        const target = state.systems[scopeId];
        if (target === undefined || target.deletedAt !== null) {
          throw new DomainError('NODE_NOT_FOUND', `系统不存在或已删除：${scopeId}`, {
            systemId: scopeId,
            operationIndex: index,
          });
        }
      }
      return;
    }

    assertItem(operation.item, index);
    if (operation.type === 'add_progress_record') {
      for (const delta of operation.goalDeltas ?? []) {
        if (state.goals[delta.goalId] === undefined) {
          throw new DomainError('NODE_NOT_FOUND', `目标不存在：${delta.goalId}`, {
            goalId: delta.goalId,
            operationIndex: index,
          });
        }
      }
    }
  });
}

/** 草案 → 命令；解析事项引用并补齐命令需要的字段，不执行命令。 */
export function realityDraftCommands(state: ProjectState, draft: RealityDraft): Command[] {
  return draft.operations.map((operation): Command => {
    if (operation.type === 'record_inquiry') {
      return {
        type: 'record_inquiry',
        scope: operation.scope,
        ...(operation.scopeId === undefined ? {} : { scopeId: operation.scopeId }),
        question: operation.question,
        options: operation.options.map((option) => ({
          label: option.label,
          ...(option.tradeoff === undefined ? {} : { tradeoff: option.tradeoff }),
        })),
        ...(operation.recommendationIndex === undefined
          ? {}
          : { recommendationIndex: operation.recommendationIndex }),
        blocking: operation.blocking,
      };
    }

    const item = resolveRealityItem(state, operation.item);
    if (operation.type === 'record_change') {
      return {
        type: 'record_change',
        itemId: item.id,
        commit: operation.commit,
        summary: operation.summary,
        files: operation.files,
        ...(operation.totals === undefined ? {} : { totals: operation.totals }),
      };
    }
    if (operation.type === 'declare_item_paths') {
      return {
        type: 'declare_item_paths',
        itemId: item.id,
        paths: operation.paths,
        reason: operation.reason,
      };
    }
    if (operation.type === 'add_progress_record') {
      const goalDeltas = operation.goalDeltas?.map((delta) => {
        const goal = state.goals[delta.goalId]!;
        return {
          goalId: goal.id,
          goalName: goal.name,
          goalContent: goal.content,
          before: delta.before === undefined ? goal.progress : delta.before,
          after: delta.after,
        };
      });
      return {
        type: 'add_progress_record',
        nodeId: item.id,
        kind: operation.kind,
        content: operation.content,
        ...(operation.outcome === undefined ? {} : { outcome: operation.outcome }),
        ...(operation.cognition === undefined ? {} : { cognition: operation.cognition }),
        ...(operation.decisions === undefined ? {} : { decisions: operation.decisions }),
        ...(goalDeltas === undefined ? {} : { goalDeltas }),
      };
    }
    return {
      type: 'reopen_node',
      nodeId: item.id,
      ...(operation.reason === undefined ? {} : { reason: operation.reason }),
    };
  });
}

export interface BuildRealityProposalInput {
  /** 草案 JSON；结构见 RealityDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface RealityProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案声明的版本；未声明时为 null。 */
  versionId: string | null;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildRealityProposalResult =
  | (RealityProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 operations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (RealityProposalSummary & { ok: false });

/**
 * 把 reality-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构与操作白名单由 parseRealityDraft 校验；
 * - 事项 / 版本 / 问询范围 / 目标引用由 assertRealityDraftReferences 校验；
 * - 领域语义（状态机、权限、重复 commit…）由 buildRecordProposalCommand 里的
 *   checkPlan + simulatePlan 逐条复用命令层校验；
 * - baselineRevision 过期时抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildRealityProposalCommand(
  state: ProjectState,
  input: BuildRealityProposalInput,
  context: CommandContext,
): BuildRealityProposalResult {
  const draft = parseRealityDraft(input.draft);
  const version =
    draft.version === undefined ? null : resolveRealityVersion(state, draft.version);
  assertRealityDraftReferences(state, draft);
  const commands = realityDraftCommands(state, draft);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      '缺少提案 id：草案 proposalId 或调用方生成的 proposalId',
    );
  }
  const planId = draft.planId ?? proposalId;
  const baselineRevision = draft.baselineRevision ?? state.project.revision;

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: baselineRevision,
    },
    context,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: version?.id ?? null,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: version?.id ?? null,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
