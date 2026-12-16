/** 开发事项的保存视图：只存本机 localStorage，按项目隔离，不写项目数据。 */

import type { FilterCondition, FilterLogic } from './filters';

export type StatusFilter = 'all' | 'done' | 'doing' | 'todo';

export interface SavedView {
  id: string;
  name: string;
  projectId: string;
  systemId: string | null;
  status: StatusFilter;
  priority: string;
  tag: string | null;
  query: string;
  /** 高级筛选弹窗里的条件行；旧视图没有该字段，读取时从单值字段还原。 */
  conditions?: FilterCondition[];
  /** 多条件的组合方式，默认「全部」。 */
  logic?: FilterLogic;
  savedAt: string;
}

const STORAGE_KEY = 'rdhub-dev-views';

function readAll(): SavedView[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedView[]) : [];
  } catch {
    return [];
  }
}

function writeAll(views: SavedView[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(views));
}

export function listViews(projectId: string): SavedView[] {
  return readAll()
    .filter((view) => view.projectId === projectId)
    .sort((a, b) => a.savedAt.localeCompare(b.savedAt));
}

export function addView(view: SavedView): SavedView[] {
  const all = readAll().filter(
    (item) => !(item.projectId === view.projectId && item.name === view.name),
  );
  writeAll([...all, view]);
  return listViews(view.projectId);
}

export function removeView(projectId: string, id: string): SavedView[] {
  writeAll(readAll().filter((view) => !(view.projectId === projectId && view.id === id)));
  return listViews(projectId);
}
