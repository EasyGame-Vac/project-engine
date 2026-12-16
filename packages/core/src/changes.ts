import { DomainError } from './errors.js';
import type { Actor, DomainEvent, ProjectState } from './types.js';

/**
 * 改动记录协议：把「某事项在某次提交里改了什么」记录成可审计的事实。
 *
 * T1 只打通「事项 → 改动事实 → 事件 → 读回」：
 * 本模块只做协议、解析与只读投影，不修改事项字段，也不做任何门禁。
 * 改动记录 ≠ 进度 / 验收 / 证据，事项的状态、进度、验收条件与证据都保持不变。
 */

/** 改动记录投影的协议版本。 */
export const CHANGE_SCHEMA_VERSION = 'change/v1' as const;

/** change.recorded 事件类型；与 DomainEventType 保持一致。 */
export const CHANGE_EVENT_TYPE = 'change.recorded' as const;

/** 单条改动记录最多保存的文件数；命令层与 schema 校验共用同一口径。 */
export const CHANGE_FILE_LIMIT = 200;

/** 改动说明长度上限；命令层与 schema 校验共用同一口径。 */
export const CHANGE_SUMMARY_LIMIT = 2000;

/** 文件改动状态；未知状态在旧事件里显式为 null，不猜测。 */
export type ChangeFileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export const CHANGE_FILE_STATUSES: readonly ChangeFileStatus[] = [
  'added',
  'modified',
  'deleted',
  'renamed',
];

/** 一条文件改动事实：数字未知时为 null，不伪造 0。 */
export interface ChangeFile {
  path: string;
  status: ChangeFileStatus | null;
  additions: number | null;
  deletions: number | null;
}

/** 改动合计：任一项未知时为 null，不伪造 0。 */
export interface ChangeStats {
  files: number | null;
  additions: number | null;
  deletions: number | null;
}

/**
 * 一条改动记录：事件 payload + 事件元信息。
 * changeId 就是事件 id；recordedRevision 是事件所在的 revision（记录后 = 记录前 + 1）。
 */
export interface ChangeRecord {
  changeId: string;
  itemId: string;
  itemName: string | null;
  commit: string;
  summary: string;
  files: ChangeFile[];
  stats: ChangeStats;
  /** 保存的文件清单是否被截断；旧事件文件数超过上限时为 true。 */
  filesTruncated: boolean;
  recordedAt: string;
  recordedRevision: number;
  actor: Actor;
}

/** record_change 的文件输入：status 缺省为 modified，数字缺省为未知。 */
export interface ChangeFileInput {
  path: string;
  status?: ChangeFileStatus;
  additions?: number | null;
  deletions?: number | null;
}

/** record_change 的可选总计；files 不得小于实际文件条数。 */
export interface ChangeTotals {
  files?: number;
  additions?: number;
  deletions?: number;
}

export interface RecordedChangeInput {
  commit: string;
  summary: string;
  files: readonly ChangeFileInput[];
  totals?: ChangeTotals;
}

/** 规范化后的改动事实；命令层直接写入事件 payload。 */
export interface RecordedChange {
  commit: string;
  summary: string;
  files: ChangeFile[];
  stats: ChangeStats;
  filesTruncated: boolean;
}

const COMMIT_PATTERN = /^[0-9a-f]{7,64}$/;

/** commit 规范化：去空白并转小写；非法返回 null（命令层据此 fail fast）。 */
export function normalizeChangeCommit(value: string): string | null {
  const commit = value.trim().toLowerCase();
  return COMMIT_PATTERN.test(commit) ? commit : null;
}

/**
 * 路径规范化：统一分隔符、去掉 `.` 与空段。
 * 绝对路径（`/`、盘符）与包含 `..` 的路径返回 null。
 */
export function normalizeChangePath(value: string): string | null {
  const raw = value.trim().replace(/\\/g, '/');
  if (raw.length === 0) return null;
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  const segments: string[] = [];
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return null;
    segments.push(segment);
  }
  return segments.length === 0 ? null : segments.join('/');
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function integerOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function statusOf(value: unknown): ChangeFileStatus | null {
  return typeof value === 'string' && (CHANGE_FILE_STATUSES as readonly string[]).includes(value)
    ? (value as ChangeFileStatus)
    : null;
}

/** 旧事件的坏文件条目逐条跳过；没有路径的条目不进入投影。 */
function filesOf(value: unknown): ChangeFile[] {
  if (!Array.isArray(value)) return [];
  const files: ChangeFile[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    const path = textOf(raw['path'])?.trim();
    if (path === undefined || path.length === 0) continue;
    files.push({
      path,
      status: statusOf(raw['status']),
      additions: integerOf(raw['additions']),
      deletions: integerOf(raw['deletions']),
    });
  }
  return files;
}

function statsOf(value: unknown): ChangeStats {
  const raw = value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
  return {
    files: integerOf(raw['files']),
    additions: integerOf(raw['additions']),
    deletions: integerOf(raw['deletions']),
  };
}

/**
 * 解析单条 change.recorded 事件；不是该类型返回 null。
 * 缺 itemId / commit 的坏 payload 直接跳过（返回 null），字段级错误降级为 null。
 */
export function changeOfEvent(event: DomainEvent): ChangeRecord | null {
  if (event.type !== CHANGE_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  const itemId = textOf(payload['itemId'])?.trim() || event.nodeId || '';
  const commit = textOf(payload['commit'])?.trim().toLowerCase() ?? '';
  if (itemId.length === 0 || !COMMIT_PATTERN.test(commit)) return null;
  const allFiles = filesOf(payload['files']);
  return {
    changeId: event.eventId,
    itemId,
    itemName: textOf(payload['itemName']),
    commit,
    summary: textOf(payload['summary'])?.trim() ?? '',
    files: allFiles.slice(0, CHANGE_FILE_LIMIT),
    stats: statsOf(payload['stats']),
    filesTruncated: payload['filesTruncated'] === true || allFiles.length > CHANGE_FILE_LIMIT,
    recordedAt: event.occurredAt,
    recordedRevision: event.projectRevision,
    actor: { id: event.actorId, type: event.actorType },
  };
}

/**
 * 全部改动记录投影：按 revision 倒序，最新的在前。
 * 同一 revision 保持事件流倒序，排序稳定且不依赖 locale；坏 payload 被跳过。
 */
export function projectChanges(state: ProjectState): ChangeRecord[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const records: Array<{ record: ChangeRecord; index: number }> = [];
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const record = changeOfEvent(event);
    if (record !== null) records.push({ record, index });
  });
  records.sort(
    (a, b) => b.record.recordedRevision - a.record.recordedRevision || b.index - a.index,
  );
  return records.map((entry) => entry.record);
}

/** 指定事项的全部改动记录；顺序与 projectChanges 一致（最新在前）。 */
export function changesForItem(state: ProjectState, itemId: string): ChangeRecord[] {
  return projectChanges(state).filter((record) => record.itemId === itemId);
}

function countOf(value: unknown, label: string, path: string | null): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new DomainError('INVALID_ARGUMENT', `${label} 必须是非负整数：${String(value)}`, {
      path,
      value,
    });
  }
  return value;
}

function sumOf(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

/** 路径排序：按 UTF-16 码元比较，不依赖 locale，保证同一输入重复采集结果一致。 */
function compareChangePaths(left: ChangeFile, right: ChangeFile): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

/**
 * 校验并规范化 record_change 的输入；任何非法都 fail fast（抛 DomainError）。
 * 文件按路径稳定排序后截断到 CHANGE_FILE_LIMIT；总计始终覆盖全量文件
 * （有未知项则为 null，不伪装 0）；totals.files 可以更大，表示清单被截断。
 */
export function normalizeRecordedChange(input: RecordedChangeInput): RecordedChange {
  const commit = normalizeChangeCommit(input.commit);
  if (commit === null) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `commit 去空白后必须是 7–64 位十六进制：${input.commit}`,
      { commit: input.commit },
    );
  }

  const summary = input.summary.trim();
  if (summary.length === 0 || summary.length > CHANGE_SUMMARY_LIMIT) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `改动说明去空白后必须是 1–${CHANGE_SUMMARY_LIMIT} 字：${summary.length}`,
      { length: summary.length, limit: CHANGE_SUMMARY_LIMIT },
    );
  }

  const rawFiles = input.files;
  if (rawFiles.length === 0) {
    throw new DomainError('INVALID_ARGUMENT', '文件清单至少 1 条', {
      count: rawFiles.length,
      limit: CHANGE_FILE_LIMIT,
    });
  }

  const validated: ChangeFile[] = [];
  const seen = new Set<string>();
  for (const raw of rawFiles) {
    if (raw === null || typeof raw !== 'object') {
      throw new DomainError('INVALID_ARGUMENT', '文件条目必须是对象', { entry: raw });
    }
    const path = normalizeChangePath(typeof raw.path === 'string' ? raw.path : '');
    if (path === null) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `文件路径必须是相对路径且不能包含 ..：${String(raw.path)}`,
        { path: raw.path },
      );
    }
    if (seen.has(path)) {
      throw new DomainError('DUPLICATE', `文件路径重复：${path}`, { path });
    }
    seen.add(path);
    const status = raw.status ?? 'modified';
    if (!CHANGE_FILE_STATUSES.includes(status)) {
      throw new DomainError(
        'INVALID_ARGUMENT',
        `文件状态非法：${String(status)}（可选 added / modified / deleted / renamed）`,
        { path, status },
      );
    }
    validated.push({
      path,
      status,
      additions: countOf(raw.additions, `文件 ${path} 的 additions`, path),
      deletions: countOf(raw.deletions, `文件 ${path} 的 deletions`, path),
    });
  }

  const totals = input.totals ?? {};
  const totalsFiles = countOf(totals.files, 'totals.files', null);
  const totalsAdditions = countOf(totals.additions, 'totals.additions', null);
  const totalsDeletions = countOf(totals.deletions, 'totals.deletions', null);
  if (totalsFiles !== null && totalsFiles < validated.length) {
    throw new DomainError(
      'INVALID_ARGUMENT',
      `totals.files 不能小于文件条数：${totalsFiles} < ${validated.length}`,
      { totalsFiles, count: validated.length },
    );
  }

  // 先在全量文件上聚合，再截断清单；总数可解释，不因截断丢失。
  const files = [...validated].sort(compareChangePaths).slice(0, CHANGE_FILE_LIMIT);
  return {
    commit,
    summary,
    files,
    stats: {
      files: totalsFiles ?? validated.length,
      additions: totalsAdditions ?? sumOf(validated.map((file) => file.additions)),
      deletions: totalsDeletions ?? sumOf(validated.map((file) => file.deletions)),
    },
    filesTruncated:
      validated.length > CHANGE_FILE_LIMIT ||
      (totalsFiles !== null && totalsFiles > files.length),
  };
}
