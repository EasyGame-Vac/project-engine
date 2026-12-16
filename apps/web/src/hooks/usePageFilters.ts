import { useRef, useState } from 'react';
import {
  applyFilterOptions,
  clearStoredFilterState,
  filterStorageKey,
  mergeStoredFilterState,
  readStoredFilterState,
  writeStoredFilterState,
  type FilterState,
} from '../lib/filterStorage';

export interface UsePageFiltersOptions<T extends FilterState> {
  /** 页面作用域，例如 requirements:list / development / items。 */
  scope: string;
  projectId: string;
  userId?: string;
  defaults: T;
  /** 某些字段的合法选项；失效值在读取和更新时自动回退到默认值。 */
  options?: Partial<{ [K in keyof T]: readonly unknown[] }>;
  /** 复杂字段的额外归一化，例如事项页的高级筛选条件。 */
  normalize?: (values: T) => T;
}

export interface PageFiltersHandle<T extends FilterState> {
  filters: T;
  setFilter: <K extends keyof T>(key: K, value: T[K]) => void;
  setFilters: (patch: Partial<T>) => void;
  resetFilters: () => void;
}

function sanitize<T extends FilterState>(
  values: T,
  defaults: T,
  options?: Partial<{ [K in keyof T]: readonly unknown[] }>,
  normalize?: (values: T) => T,
): T {
  const withOptions = applyFilterOptions(values, defaults, options);
  return normalize ? normalize(withOptions) : withOptions;
}

/**
 * 统一页面筛选状态 Hook：读写 localStorage、按用户/项目/作用域隔离、
 * 类型与选项校验、清空筛选。刷新、切换页面或重新进入页面后自动恢复。
 */
export function usePageFilters<T extends FilterState>({
  scope,
  projectId,
  userId,
  defaults,
  options,
  normalize,
}: UsePageFiltersOptions<T>): PageFiltersHandle<T> {
  const storageKey = filterStorageKey(userId ?? '', projectId, scope);
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const normalizeRef = useRef(normalize);
  normalizeRef.current = normalize;

  const load = (key: string): T => {
    const stored = readStoredFilterState(key);
    const merged = mergeStoredFilterState(defaultsRef.current, stored);
    return sanitize(merged, defaultsRef.current, optionsRef.current, normalizeRef.current);
  };

  const [state, setState] = useState<{ key: string; values: T }>(() => ({
    key: storageKey,
    values: load(storageKey),
  }));

  // 项目/用户/作用域变化时在渲染阶段切换状态，避免先展示旧页面的筛选条件。
  let current = state;
  if (state.key !== storageKey) {
    current = { key: storageKey, values: load(storageKey) };
    setState(current);
  }

  const values = sanitize(current.values, defaults, options, normalize);

  const commit = (next: T) => {
    const clean = sanitize(next, defaults, options, normalize);
    writeStoredFilterState(storageKey, clean);
    setState({ key: storageKey, values: clean });
  };

  return {
    filters: values,
    setFilter: (key, value) => commit({ ...values, [key]: value }),
    setFilters: (patch) => commit({ ...values, ...patch }),
    resetFilters: () => {
      clearStoredFilterState(storageKey);
      setState({ key: storageKey, values: defaults });
    },
  };
}
