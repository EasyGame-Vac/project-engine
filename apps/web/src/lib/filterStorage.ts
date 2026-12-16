/**
 * 页面筛选条件的本机持久化：按「用户 / 项目 / 页面作用域」隔离，
 * 只保存界面偏好，不写入项目共享状态。
 */

export type FilterState = Record<string, unknown>;

const STORAGE_PREFIX = 'hub:filters:v1';

export function filterStorageKey(userId: string, projectId: string, scope: string): string {
  return `${STORAGE_PREFIX}:${userId || 'anon'}:${projectId || 'none'}:${scope}`;
}

export function readStoredFilterState(key: string): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function writeStoredFilterState(key: string, state: FilterState): void {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // 隐私模式或配额不足时不可写；筛选仍在当前页面生效。
  }
}

export function clearStoredFilterState(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // 隐私模式下不可写，忽略。
  }
}

function matchesKind(defaultValue: unknown, value: unknown): boolean {
  if (Array.isArray(defaultValue)) return Array.isArray(value);
  // 默认值为 null 表示可空字段（例如当前保存视图 id），允许存字符串或 null。
  if (defaultValue === null) {
    return value === null || typeof value === 'string';
  }
  return typeof value === typeof defaultValue;
}

/** 读取旧数据后只保留默认值里存在的字段，并按默认值类型过滤脏数据。 */
export function mergeStoredFilterState<T extends FilterState>(
  defaults: T,
  stored: Record<string, unknown> | null | undefined,
): T {
  if (!stored) return { ...defaults };
  const merged: Record<string, unknown> = { ...defaults };
  for (const key of Object.keys(defaults) as Array<keyof T>) {
    const name = String(key);
    if (Object.prototype.hasOwnProperty.call(stored, name) && matchesKind(defaults[key], stored[name])) {
      merged[name] = stored[name];
    }
  }
  return merged as T;
}

/**
 * 选项失效时回退到默认值：例如版本已删除、状态枚举改名后，
 * 不把旧的无效选项继续留在筛选栏里。
 */
export function applyFilterOptions<T extends FilterState>(
  values: T,
  defaults: T,
  options?: Partial<{ [K in keyof T]: readonly unknown[] }>,
): T {
  if (!options) return values;
  const next = { ...values };
  for (const key of Object.keys(options) as Array<keyof T>) {
    const allowed = options[key];
    if (!allowed) continue;
    const current = values[key];
    if (Array.isArray(current)) {
      const filtered = current.filter((item) => allowed.includes(item));
      if (filtered.length !== current.length) {
        next[key] = filtered as T[keyof T];
      }
    } else if (!allowed.includes(current)) {
      next[key] = defaults[key];
    }
  }
  return next;
}
