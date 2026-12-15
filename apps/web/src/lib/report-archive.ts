/**
 * 汇报快照的本机档案（localStorage）。
 *
 * 只保存 report/v1 聚合快照，不保存事项全文 / 事件全文，避免撑爆浏览器配额。
 * 同周期规则（写清楚，避免隐式覆盖）：
 * - 存档身份 = 项目 + 汇报范围（versionId，null 表示全项目）+ 周期标签；
 * - 同一身份再次保存会覆盖旧存档，无论 revision 是否已经前进（用于周期中途刷新）；
 * - 不同标签即使 revision 相同也各自保留（显式区分不同汇报口径）；
 * - 历史按 revision 倒序展示；「上一周期」= 同范围中 revision 严格小于当前值的最大者。
 * 读失败、写失败、配额不足、数据损坏都会抛出 ReportArchiveError，由页面显式展示，绝不静默吞掉。
 */

import {
  REPORT_SCHEMA_VERSION,
  diffReportSnapshots,
  type ReportCountKey,
  type ReportDiff,
  type ReportItemRef,
  type ReportRiskRef,
  type ReportSnapshot,
} from '@project-engine/core';

export const REPORT_ARCHIVE_SCHEMA_VERSION = 'report-archive/v1' as const;
export const DEFAULT_MAX_ARCHIVE_ENTRIES = 24;
const MAX_LABEL_LENGTH = 80;

export interface ReportArchiveStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type ReportArchiveErrorCode =
  | 'STORAGE_UNAVAILABLE'
  | 'STORAGE_READ_FAILED'
  | 'STORAGE_WRITE_FAILED'
  | 'QUOTA_EXCEEDED'
  | 'CORRUPTED_ARCHIVE'
  | 'INVALID_SNAPSHOT'
  | 'INVALID_LABEL'
  | 'INVALID_ARGUMENT';

export class ReportArchiveError extends Error {
  readonly code: ReportArchiveErrorCode;

  constructor(code: ReportArchiveErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = 'ReportArchiveError';
    this.code = code;
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

export interface ReportArchiveEntry {
  archiveVersion: typeof REPORT_ARCHIVE_SCHEMA_VERSION;
  label: string;
  savedAt: string;
  snapshot: ReportSnapshot;
}

interface ReportArchiveFile {
  archiveVersion: typeof REPORT_ARCHIVE_SCHEMA_VERSION;
  projectId: string;
  entries: ReportArchiveEntry[];
}

export interface SaveReportSnapshotOptions {
  label?: string;
  /** 存档时间；测试注入固定时钟，页面传当前时间。 */
  savedAt?: string;
  /** 最多保留多少条；超出时丢弃最旧的存档。默认 24。 */
  maxEntries?: number;
}

export interface SaveReportSnapshotResult {
  entry: ReportArchiveEntry;
  entries: ReportArchiveEntry[];
  /** 是否覆盖了同项目 / 同范围 / 同标签的旧存档。 */
  overwritten: boolean;
  /** 因条数上限或配额降级而清理掉的旧存档数。 */
  pruned: number;
}

export interface PreviousReportComparison {
  previous: ReportArchiveEntry;
  diff: ReportDiff;
}

export function reportArchiveStorageKey(projectId: string): string {
  return `hub:report-archive:${projectId}`;
}

/** 浏览器存储不可用时抛出可见错误；调用方负责展示，不要在这里静默降级成空档案。 */
export function getBrowserReportStorage(): ReportArchiveStorage {
  try {
    const storage = globalThis.localStorage;
    if (!storage) {
      throw new Error('localStorage 不存在');
    }
    return storage;
  } catch (error) {
    throw new ReportArchiveError(
      'STORAGE_UNAVAILABLE',
      '浏览器本地存储不可用（可能处于隐私模式），无法保存或读取汇报档案',
      error,
    );
  }
}

export function loadReportArchive(
  storage: ReportArchiveStorage,
  projectId: string,
): ReportArchiveEntry[] {
  const key = reportArchiveStorageKey(projectId);
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch (error) {
    throw new ReportArchiveError('STORAGE_READ_FAILED', '读取汇报档案失败', error);
  }
  if (raw === null || raw.length === 0) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ReportArchiveError('CORRUPTED_ARCHIVE', '汇报档案不是合法 JSON，已停止读取', error);
  }
  return readArchiveFile(parsed, projectId);
}

export function saveReportSnapshot(
  storage: ReportArchiveStorage,
  snapshot: ReportSnapshot,
  options: SaveReportSnapshotOptions = {},
): SaveReportSnapshotResult {
  assertSnapshot(snapshot);
  const label = normalizeLabel(options.label, snapshot.revision);
  const savedAt = options.savedAt ?? new Date().toISOString();
  const maxEntries = normalizeMaxEntries(options.maxEntries);

  const existing = loadReportArchive(storage, snapshot.projectId);
  const entry: ReportArchiveEntry = {
    archiveVersion: REPORT_ARCHIVE_SCHEMA_VERSION,
    label,
    savedAt,
    snapshot,
  };
  const identity = entryIdentity(entry);
  const overwritten = existing.some((candidate) => entryIdentity(candidate) === identity);
  const merged = sortEntries([
    entry,
    ...existing.filter((candidate) => entryIdentity(candidate) !== identity),
  ]);

  let kept = merged.slice(0, maxEntries);
  let pruned = merged.length - kept.length;
  const projectId = snapshot.projectId;

  // 配额不足时按「先丢最旧」降级，仍然失败则抛错；页面会把 pruned 与错误都展示出来。
  for (;;) {
    const file: ReportArchiveFile = {
      archiveVersion: REPORT_ARCHIVE_SCHEMA_VERSION,
      projectId,
      entries: kept,
    };
    try {
      storage.setItem(reportArchiveStorageKey(projectId), JSON.stringify(file));
      break;
    } catch (error) {
      if (!isQuotaError(error)) {
        throw new ReportArchiveError('STORAGE_WRITE_FAILED', '写入汇报档案失败', error);
      }
      if (kept.length <= 1) {
        throw new ReportArchiveError(
          'QUOTA_EXCEEDED',
          '浏览器本地存储空间不足，连一条汇报快照都无法保存',
          error,
        );
      }
      const nextLength = Math.max(1, Math.ceil(kept.length / 2));
      pruned += kept.length - nextLength;
      kept = kept.slice(0, nextLength);
    }
  }

  return { entry, entries: kept, overwritten, pruned };
}

/**
 * 取「上一周期」：同一项目 / 同一汇报范围中 revision 严格小于当前快照的最大者。
 * 同 revision 的其它标签不算上一周期，避免把同一时点的不同口径当成进展。
 */
export function previousReportEntry(
  entries: readonly ReportArchiveEntry[],
  current: ReportSnapshot,
): ReportArchiveEntry | null {
  const candidates = entries.filter(
    (entry) =>
      entry.snapshot.projectId === current.projectId &&
      entry.snapshot.scope.versionId === current.scope.versionId &&
      entry.snapshot.revision < current.revision,
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((best, candidate) => {
    if (candidate.snapshot.revision > best.snapshot.revision) return candidate;
    if (candidate.snapshot.revision < best.snapshot.revision) return best;
    return candidate.savedAt.localeCompare(best.savedAt) > 0 ? candidate : best;
  });
}

export function compareReportWithPrevious(
  current: ReportSnapshot,
  entries: readonly ReportArchiveEntry[],
): PreviousReportComparison | null {
  const previous = previousReportEntry(entries, current);
  if (previous === null) return null;
  return { previous, diff: diffReportSnapshots(previous.snapshot, current) };
}

/** 生成可导出的 Markdown；传入 diff 时附上一周期对比。纯函数，不读时钟。 */
export function reportSnapshotToMarkdown(
  snapshot: ReportSnapshot,
  diff?: ReportDiff | null,
): string {
  const lines: string[] = [];
  lines.push(`# ${oneLine(snapshot.projectName)} 汇报`);
  lines.push('');
  lines.push(`- 范围：${snapshot.scope.versionId === null ? '整个项目' : `版本 ${snapshot.scope.versionId}`}`);
  lines.push(
    `- 周期：r${snapshot.period.fromRevision} → r${snapshot.period.toRevision}（左开右闭）`,
  );
  lines.push(`- 生成时间：${oneLine(snapshot.generatedAt)}`);
  lines.push(
    `- 完成度：${formatPercent(snapshot.progress.value)}（口径 ${oneLine(snapshot.progress.strategyVersion)}）`,
  );
  lines.push(
    `- 质量门禁：${snapshot.qualityGate.passed ? '通过' : `未通过（${snapshot.qualityGate.openSevereDefectCount} 个未关闭严重缺陷）`}`,
  );
  lines.push('');

  lines.push('## 概览');
  lines.push('');
  lines.push('| 指标 | 数量 |');
  lines.push('| --- | ---: |');
  for (const [key, label] of COUNT_LABELS) {
    lines.push(`| ${label} | ${snapshot.counts[key]} |`);
  }
  lines.push('');

  pushItemSection(lines, '本期完成', snapshot.completed, (item) =>
    `${oneLine(item.name)}（${item.completedAt?.slice(0, 10) ?? '完成时间未知'}）`,
  );
  pushItemSection(lines, '进行中', snapshot.inProgress, (item) =>
    `${oneLine(item.name)} · ${formatPercent(item.progress)}`,
  );
  pushItemSection(lines, '阻塞', snapshot.blocked, (item) => oneLine(item.name));
  pushItemSection(lines, '进度未知', snapshot.unknown, (item) => oneLine(item.name));

  lines.push(`## 开放风险（${snapshot.openRisks.length}）`);
  lines.push('');
  if (snapshot.openRisks.length === 0) {
    lines.push('- 无');
  } else {
    for (const risk of snapshot.openRisks) {
      lines.push(`- ${riskLine(risk)}`);
    }
  }
  lines.push('');

  pushItemSection(lines, '严重缺陷', snapshot.severeDefects, (item) => oneLine(item.name));

  if (diff) {
    pushDiff(lines, diff);
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

const COUNT_LABELS: ReadonlyArray<[ReportCountKey, string]> = [
  ['completed', '本期完成'],
  ['inProgress', '进行中'],
  ['blocked', '阻塞'],
  ['unknown', '进度未知'],
  ['openRisks', '开放风险'],
  ['severeDefects', '未关闭严重缺陷'],
];

function pushItemSection(
  lines: string[],
  title: string,
  items: readonly ReportItemRef[],
  render: (item: ReportItemRef) => string,
): void {
  lines.push(`## ${title}（${items.length}）`);
  lines.push('');
  if (items.length === 0) {
    lines.push('- 无');
  } else {
    for (const item of items) {
      lines.push(`- ${render(item)}`);
    }
  }
  lines.push('');
}

function riskLine(risk: ReportRiskRef): string {
  const parts = [`[${risk.severity ?? '未分级'}] ${oneLine(risk.name)}`];
  if (risk.mitigation) parts.push(`应对：${oneLine(risk.mitigation)}`);
  parts.push(`证据 ${risk.evidenceCount}`);
  return parts.join(' · ');
}

function pushDiff(lines: string[], diff: ReportDiff): void {
  lines.push(`## 与上一周期对比（r${diff.period.fromRevision} → r${diff.period.toRevision}）`);
  lines.push('');
  lines.push(
    `- 完成度：${formatPercent(diff.progress.before)} → ${formatPercent(diff.progress.after)}（${formatDeltaProgress(diff.progress.delta)}）`,
  );
  lines.push(
    `- 质量门禁：${diff.qualityGate.before ? '通过' : '未通过'} → ${diff.qualityGate.after ? '通过' : '未通过'}`,
  );
  lines.push('');
  lines.push('| 指标 | 上期 | 本期 | 变化 |');
  lines.push('| --- | ---: | ---: | ---: |');
  for (const [key, label] of COUNT_LABELS) {
    lines.push(
      `| ${label} | ${diff.counts.before[key]} | ${diff.counts.after[key]} | ${signed(diff.counts.delta[key])} |`,
    );
  }
  lines.push('');

  pushDiffSet(lines, '新增完成', diff.completed.added);
  pushDiffSet(lines, '新增阻塞', diff.blocked.added);
  pushDiffSet(lines, '解除阻塞', diff.blocked.removed);
  pushDiffSet(lines, '新增风险', diff.openRisks.added);
  pushDiffSet(lines, '关闭风险', diff.openRisks.removed);
  pushDiffSet(lines, '新增严重缺陷', diff.severeDefects.added);
  pushDiffSet(lines, '修复严重缺陷', diff.severeDefects.removed);
  pushDiffSet(lines, '新增进度未知', diff.unknown.added);
}

function pushDiffSet(
  lines: string[],
  title: string,
  items: readonly { id: string; name: string }[],
): void {
  lines.push(`### ${title}（${items.length}）`);
  lines.push('');
  if (items.length === 0) {
    lines.push('- 无');
  } else {
    for (const item of items) {
      lines.push(`- ${oneLine(item.name)}`);
    }
  }
  lines.push('');
}

function readArchiveFile(parsed: unknown, projectId: string): ReportArchiveEntry[] {
  if (!isRecord(parsed)) {
    throw new ReportArchiveError('CORRUPTED_ARCHIVE', '汇报档案结构非法：根节点不是对象');
  }
  if (parsed['archiveVersion'] !== REPORT_ARCHIVE_SCHEMA_VERSION) {
    throw new ReportArchiveError(
      'CORRUPTED_ARCHIVE',
      `不支持的汇报档案版本：${String(parsed['archiveVersion'])}`,
    );
  }
  if (parsed['projectId'] !== projectId) {
    throw new ReportArchiveError(
      'CORRUPTED_ARCHIVE',
      '汇报档案归属项目与当前项目不一致',
    );
  }
  const rawEntries = parsed['entries'];
  if (!Array.isArray(rawEntries)) {
    throw new ReportArchiveError('CORRUPTED_ARCHIVE', '汇报档案 entries 不是数组');
  }
  const entries = rawEntries.map((raw, index) => readEntry(raw, projectId, index));
  return sortEntries(entries);
}

function readEntry(raw: unknown, projectId: string, index: number): ReportArchiveEntry {
  if (!isRecord(raw)) {
    throw new ReportArchiveError('CORRUPTED_ARCHIVE', `汇报档案第 ${index + 1} 条不是对象`);
  }
  if (raw['archiveVersion'] !== REPORT_ARCHIVE_SCHEMA_VERSION) {
    throw new ReportArchiveError(
      'CORRUPTED_ARCHIVE',
      `汇报档案第 ${index + 1} 条协议版本非法`,
    );
  }
  const label = raw['label'];
  const savedAt = raw['savedAt'];
  const snapshot = raw['snapshot'];
  if (typeof label !== 'string' || label.length === 0) {
    throw new ReportArchiveError('CORRUPTED_ARCHIVE', `汇报档案第 ${index + 1} 条缺少标签`);
  }
  if (typeof savedAt !== 'string' || savedAt.length === 0) {
    throw new ReportArchiveError('CORRUPTED_ARCHIVE', `汇报档案第 ${index + 1} 条缺少存档时间`);
  }
  assertSnapshot(snapshot, index);
  if (snapshot.projectId !== projectId) {
    throw new ReportArchiveError(
      'CORRUPTED_ARCHIVE',
      `汇报档案第 ${index + 1} 条快照不属于项目 ${projectId}`,
    );
  }
  return { archiveVersion: REPORT_ARCHIVE_SCHEMA_VERSION, label, savedAt, snapshot };
}

function assertSnapshot(snapshot: unknown, index?: number): asserts snapshot is ReportSnapshot {
  const prefix = index === undefined ? '汇报快照' : `汇报档案第 ${index + 1} 条快照`;
  if (!isRecord(snapshot)) {
    throw new ReportArchiveError('INVALID_SNAPSHOT', `${prefix}不是对象`);
  }
  if (snapshot['schemaVersion'] !== REPORT_SCHEMA_VERSION) {
    throw new ReportArchiveError(
      'INVALID_SNAPSHOT',
      `${prefix}协议版本不受支持：${String(snapshot['schemaVersion'])}`,
    );
  }
  if (typeof snapshot['projectId'] !== 'string' || typeof snapshot['revision'] !== 'number') {
    throw new ReportArchiveError('INVALID_SNAPSHOT', `${prefix}缺少 projectId 或 revision`);
  }
  if (!isRecord(snapshot['scope']) || !isRecord(snapshot['period'])) {
    throw new ReportArchiveError('INVALID_SNAPSHOT', `${prefix}缺少 scope 或 period`);
  }
  const versionId = snapshot['scope']['versionId'];
  if (versionId !== null && typeof versionId !== 'string') {
    throw new ReportArchiveError('INVALID_SNAPSHOT', `${prefix}的 scope.versionId 非法`);
  }
  if (
    typeof snapshot['period']['fromRevision'] !== 'number' ||
    typeof snapshot['period']['toRevision'] !== 'number'
  ) {
    throw new ReportArchiveError('INVALID_SNAPSHOT', `${prefix}的 period.revision 非法`);
  }
  for (const key of ['completed', 'inProgress', 'blocked', 'unknown', 'openRisks', 'severeDefects'] as const) {
    if (!Array.isArray(snapshot[key])) {
      throw new ReportArchiveError('INVALID_SNAPSHOT', `${prefix}的 ${key} 不是数组`);
    }
  }
  if (!isRecord(snapshot['counts']) || !isRecord(snapshot['qualityGate'])) {
    throw new ReportArchiveError('INVALID_SNAPSHOT', `${prefix}缺少 counts 或 qualityGate`);
  }
}

function normalizeLabel(label: string | undefined, revision: number): string {
  const trimmed = (label ?? '').trim();
  const finalLabel = trimmed.length === 0 ? `快照 r${revision}` : trimmed;
  if (finalLabel.length > MAX_LABEL_LENGTH) {
    throw new ReportArchiveError(
      'INVALID_LABEL',
      `周期标签过长（最多 ${MAX_LABEL_LENGTH} 个字符）`,
    );
  }
  return finalLabel;
}

function normalizeMaxEntries(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_ARCHIVE_ENTRIES;
  if (!Number.isInteger(value) || value < 1) {
    throw new ReportArchiveError('INVALID_ARGUMENT', '存档上限必须是正整数');
  }
  return value;
}

function entryIdentity(entry: ReportArchiveEntry): string {
  return `${entry.snapshot.scope.versionId ?? '*'}\u0000${entry.label}`;
}

function sortEntries(entries: readonly ReportArchiveEntry[]): ReportArchiveEntry[] {
  return [...entries].sort(
    (a, b) =>
      b.snapshot.revision - a.snapshot.revision ||
      b.savedAt.localeCompare(a.savedAt) ||
      a.label.localeCompare(b.label),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQuotaError(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const name = error['name'];
  const code = error['code'];
  const message = error['message'];
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014 ||
    (typeof message === 'string' && /quota/i.test(message))
  );
}

function formatPercent(value: number | null): string {
  return value === null ? '未知' : `${Math.round(value * 100)}%`;
}

function formatDeltaProgress(value: number | null): string {
  if (value === null) return '任一端进度未知，无法计算变化';
  const rounded = Math.round(value * 1000) / 10;
  return `${rounded >= 0 ? '+' : ''}${rounded} 个百分点`;
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
