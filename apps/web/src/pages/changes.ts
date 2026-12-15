import {
  CHANGE_FILE_LIMIT,
  CHANGE_SUMMARY_LIMIT,
  normalizeChangeCommit,
  normalizeChangePath,
  type ChangeFile,
  type ChangeFileInput,
  type ChangeFileStatus,
  type ChangeRecord,
  type ChangeStats,
  type ChangeTotals,
  type Command,
} from '@project-engine/core';

/**
 * 改动面板的纯函数：
 *
 * 分组、短标签、统计文案、空状态，以及 record_change 的命令构造与表单校验。
 * 页面只负责展示与提交；这里不读时钟、不改 state，也不提前判定服务端结果。
 * commit / 路径 / 上限全部复用 core 的同一口径（与 CLI `rdhub change record` 同源）。
 */

const UNKNOWN = '未知';

/** 空状态文案：没有改动记录时页面必须显式说明，而不是留空。 */
export const CHANGE_EMPTY_TEXT = '还没有改动记录';

/** commit 短标签长度：与 CLI 输出保持一致。 */
export const SHORT_COMMIT_LENGTH = 12;

/** commit 短标签：只截断，不改变大小写（命令层负责规范化）。 */
export function shortCommit(commit: string): string {
  const value = commit.trim();
  return value.length <= SHORT_COMMIT_LENGTH ? value : value.slice(0, SHORT_COMMIT_LENGTH);
}

/** 统计文案：任一项为 null 时显示未知，绝不按 0 兜底。 */
export function changeStatsText(stats: ChangeStats): string {
  return `文件 ${stats.files ?? UNKNOWN} · +${stats.additions ?? UNKNOWN} -${stats.deletions ?? UNKNOWN}`;
}

export const CHANGE_FILE_STATUS_LABEL: Record<ChangeFileStatus, string> = {
  added: '新增',
  modified: '修改',
  deleted: '删除',
  renamed: '重命名',
};

/** 文件状态：旧事件没有状态时为未知，不猜 modified。 */
export function changeFileStatusLabel(status: ChangeFileStatus | null): string {
  return status === null ? UNKNOWN : CHANGE_FILE_STATUS_LABEL[status];
}

/** 单文件展示：路径（状态，+增 -删）。 */
export function changeFileText(file: ChangeFile): string {
  return `${file.path}（${changeFileStatusLabel(file.status)}，+${file.additions ?? UNKNOWN} -${file.deletions ?? UNKNOWN}）`;
}

export interface ChangeItemGroup {
  itemId: string;
  itemName: string | null;
  /** 与输入同序：core 的 projectChanges 已按 revision 倒序（最新在前）。 */
  records: ChangeRecord[];
}

/**
 * 按事项分组，保持输入顺序。
 *
 * 分组只做投影，不重排也不合并记录；itemName 取该事项第一条非空名称。
 */
export function groupChangesByItem(records: readonly ChangeRecord[]): ChangeItemGroup[] {
  const groups = new Map<string, ChangeItemGroup>();
  for (const record of records) {
    const existing = groups.get(record.itemId);
    if (existing === undefined) {
      groups.set(record.itemId, {
        itemId: record.itemId,
        itemName: record.itemName,
        records: [record],
      });
      continue;
    }
    existing.records.push(record);
    if (existing.itemName === null) existing.itemName = record.itemName;
  }
  return [...groups.values()];
}

export interface ChangeListView {
  empty: boolean;
  /** 截断前的总数（调用方给的总量，缺省为已列出条数）。 */
  total: number;
  groups: ChangeItemGroup[];
  /** 有截断时的提示；没有截断为 null。 */
  truncatedNote: string | null;
}

/** 列表视图：空态、总数与截断提示都由输入决定，不读 state。 */
export function changeListView(
  records: readonly ChangeRecord[],
  total = records.length,
): ChangeListView {
  const shown = records.length;
  const safeTotal = Math.max(total, shown);
  return {
    empty: shown === 0,
    total: safeTotal,
    groups: groupChangesByItem(records),
    truncatedNote:
      safeTotal > shown ? `仅显示最新 ${shown} 条，共 ${safeTotal} 条（已截断）` : null,
  };
}

// ---------------------------------------------------------------------------
// record_change：表单 → 命令
// ---------------------------------------------------------------------------

/**
 * 表单输入：文件每行一个路径，空行忽略。
 * 总计留空表示未知 / 由文件清单求和，与命令层的可选 totals 一致。
 */
export interface ChangeForm {
  commit: string;
  summary: string;
  files: string;
  totalFiles?: string;
  totalAdditions?: string;
  totalDeletions?: string;
}

export type ParsedChangeForm =
  | {
      ok: true;
      commit: string;
      summary: string;
      files: ChangeFileInput[];
      totals?: ChangeTotals;
    }
  | { ok: false; error: string };

function fail(error: string): ParsedChangeForm {
  return { ok: false, error };
}

/** 非负整数字符串；空串表示未提供。 */
function countOfText(value: string | undefined, label: string): { value: number | null; error: string | null } {
  if (value === undefined || value.trim().length === 0) return { value: null, error: null };
  const text = value.trim();
  if (!/^\d+$/.test(text)) {
    return { value: null, error: `INVALID_ARGUMENT：${label} 必须是非负整数：${text}` };
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed)) {
    return { value: null, error: `INVALID_ARGUMENT：${label} 过大：${text}` };
  }
  return { value: parsed, error: null };
}

/**
 * 校验并解析表单；错误文案带 code，与命令层 / schema 同口径。
 *
 * 最终仍由服务端把关：这里只做能提前发现的字段错误。
 */
export function parseChangeForm(form: ChangeForm): ParsedChangeForm {
  const commit = normalizeChangeCommit(form.commit);
  if (commit === null) {
    return fail(
      `INVALID_ARGUMENT：commit 去空白后必须是 7–64 位十六进制：${form.commit.trim() || '（空）'}`,
    );
  }

  const summary = form.summary.trim();
  if (summary.length === 0 || summary.length > CHANGE_SUMMARY_LIMIT) {
    return fail(
      `INVALID_ARGUMENT：改动说明去空白后必须是 1–${CHANGE_SUMMARY_LIMIT} 字：${summary.length}`,
    );
  }

  const lines = form.files
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return fail('INVALID_ARGUMENT：文件清单至少 1 条');
  }
  if (lines.length > CHANGE_FILE_LIMIT) {
    return fail(`INVALID_ARGUMENT：文件最多 ${CHANGE_FILE_LIMIT} 个：${lines.length}`);
  }

  const files: ChangeFileInput[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const path = normalizeChangePath(line);
    if (path === null) {
      return fail(`INVALID_ARGUMENT：文件路径必须是相对路径且不能包含 ..：${line}`);
    }
    if (seen.has(path)) {
      return fail(`DUPLICATE：文件路径重复：${path}`);
    }
    seen.add(path);
    files.push({ path });
  }

  const totalFiles = countOfText(form.totalFiles, 'totals.files');
  if (totalFiles.error !== null) return fail(totalFiles.error);
  const totalAdditions = countOfText(form.totalAdditions, 'totals.additions');
  if (totalAdditions.error !== null) return fail(totalAdditions.error);
  const totalDeletions = countOfText(form.totalDeletions, 'totals.deletions');
  if (totalDeletions.error !== null) return fail(totalDeletions.error);
  if (totalFiles.value !== null && totalFiles.value < files.length) {
    return fail(
      `INVALID_ARGUMENT：totals.files 不能小于文件条数：${totalFiles.value} < ${files.length}`,
    );
  }

  const totals: ChangeTotals = {
    ...(totalFiles.value === null ? {} : { files: totalFiles.value }),
    ...(totalAdditions.value === null ? {} : { additions: totalAdditions.value }),
    ...(totalDeletions.value === null ? {} : { deletions: totalDeletions.value }),
  };

  return {
    ok: true,
    commit: form.commit.trim(),
    summary,
    files,
    ...(Object.keys(totals).length === 0 ? {} : { totals }),
  };
}

/** 表单校验：合法返回 null，否则返回带 code 的错误文案。 */
export function changeFormError(form: ChangeForm): string | null {
  const parsed = parseChangeForm(form);
  return parsed.ok ? null : parsed.error;
}

/**
 * 只构造命令：不执行、不改 state，也不做乐观成功。
 * 调用方必须先通过 changeFormError；非法表单在这里 fail fast。
 */
export function recordChangeCommand(itemId: string, form: ChangeForm): Command {
  const parsed = parseChangeForm(form);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    type: 'record_change',
    itemId,
    commit: parsed.commit,
    summary: parsed.summary,
    files: parsed.files,
    ...(parsed.totals === undefined ? {} : { totals: parsed.totals }),
  };
}

/**
 * 服务端 / 领域错误的统一文案：code 与原因都显示。
 * 批量命令失败带 applied 时追加已执行步数；不据此修改任何页面状态。
 */
export function changeErrorText(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : String(caught);
  const record = caught as { code?: unknown; applied?: unknown } | null;
  const code = record?.code;
  let text = typeof code === 'string' && code.length > 0 ? `${code}：${message}` : message;
  if (typeof record?.applied === 'number' && record.applied > 0) {
    text += `（已执行 ${record.applied} 步）`;
  }
  return text;
}
