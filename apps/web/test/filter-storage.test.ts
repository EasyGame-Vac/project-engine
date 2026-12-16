import { describe, expect, it } from 'vitest';
import {
  applyFilterOptions,
  filterStorageKey,
  mergeStoredFilterState,
} from '../src/lib/filterStorage';

describe('页面筛选持久化', () => {
  it('按用户、项目和页面作用域隔离存储 key', () => {
    expect(filterStorageKey('user_a', 'project_1', 'requirements:list:v1')).toBe(
      'hub:filters:v1:user_a:project_1:requirements:list:v1',
    );
    expect(filterStorageKey('', '', 'search:items')).toBe(
      'hub:filters:v1:anon:none:search:items',
    );
  });

  it('读取时只保留默认字段并过滤类型不符的脏数据', () => {
    const defaults = {
      status: 'all',
      query: '',
      activeViewId: null as string | null,
      statuses: [] as string[],
      rangeDays: 7,
    };
    const merged = mergeStoredFilterState(defaults, {
      status: 'done',
      query: 42,
      activeViewId: 'view_1',
      statuses: ['completed'],
      rangeDays: '7',
      unknown: 'ignored',
    });
    expect(merged).toEqual({
      status: 'done',
      query: '',
      activeViewId: 'view_1',
      statuses: ['completed'],
      rangeDays: 7,
    });
  });

  it('选项失效时单值回退默认，多选只保留仍合法的选项', () => {
    const defaults = { status: 'all', statuses: [] as string[], rangeDays: 7 };
    const cleaned = applyFilterOptions(
      { status: 'removed_status', statuses: ['new', 'removed'], rangeDays: 30 },
      defaults,
      {
        status: ['all', 'new'],
        statuses: ['new'],
        rangeDays: [1, 7, 30],
      },
    );
    expect(cleaned).toEqual({ status: 'all', statuses: ['new'], rangeDays: 30 });
  });
});
