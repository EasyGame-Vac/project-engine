import { NODE_STATUSES, type ItemReadModel } from '@project-engine/core';
import { PRIORITIES, priorityOf } from '../components/ItemTable';
import { STATUS_LABEL, typeLabel } from './format';
import { memberOf } from './members';

/**
 * 开发事项高级筛选。
 * 条件行按字段类型提供不同运算符；多条件默认 AND，也可切换为 OR。
 * 条件数据存在本机视图/上次筛选里，读取时会把早期单值格式归一化。
 */

export type FilterField =
  | 'system'
  | 'status'
  | 'priority'
  | 'tag'
  | 'owner'
  | 'type'
  | 'name'
  | 'goal'
  | 'progress'
  | 'weight'
  | 'reopenedCount'
  | 'plannedStart'
  | 'plannedEnd'
  | 'createdAt'
  | 'updatedAt'
  | 'completedAt'
  | 'ready'
  | 'blocked';

export type FilterKind = 'enum' | 'text' | 'number' | 'date' | 'bool';

export type FilterOp =
  | 'any_of'
  | 'none_of'
  | 'all_of'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'eq'
  | 'neq'
  | 'gte'
  | 'lte'
  | 'between'
  | 'before'
  | 'after'
  | 'empty'
  | 'not_empty'
  | 'is_true'
  | 'is_false';

export type FilterLogic = 'and' | 'or';

export interface FilterCondition {
  id: string;
  field: FilterField;
  op: FilterOp;
  /** 多选字段为数组，其余为单值；早期版本存的是字符串，均兼容。 */
  value: string | string[];
  /** between 的上界 */
  upper?: string;
}

export interface FilterOption {
  value: string;
  label: string;
}

interface FieldDef extends FilterOption {
  kind: FilterKind;
  unit?: string;
}

export const FILTER_FIELDS: readonly FieldDef[] = [
  { value: 'system', label: '所属系统', kind: 'enum' },
  { value: 'status', label: '状态', kind: 'enum' },
  { value: 'priority', label: '优先级', kind: 'enum' },
  { value: 'tag', label: '标签', kind: 'enum' },
  { value: 'owner', label: '负责人', kind: 'enum' },
  { value: 'type', label: '事项类型', kind: 'enum' },
  { value: 'name', label: '事项名称', kind: 'text' },
  { value: 'goal', label: '目标说明', kind: 'text' },
  { value: 'progress', label: '进度', kind: 'number', unit: '%' },
  { value: 'weight', label: '权重', kind: 'number' },
  { value: 'reopenedCount', label: '重启次数', kind: 'number' },
  { value: 'plannedStart', label: '计划开始', kind: 'date' },
  { value: 'plannedEnd', label: '计划结束', kind: 'date' },
  { value: 'createdAt', label: '创建时间', kind: 'date' },
  { value: 'updatedAt', label: '更新时间', kind: 'date' },
  { value: 'completedAt', label: '完成时间', kind: 'date' },
  { value: 'ready', label: '可执行', kind: 'bool' },
  { value: 'blocked', label: '被阻塞', kind: 'bool' },
];

export const FILTER_OPS: Record<FilterKind, readonly FilterOption[]> = {
  enum: [
    { value: 'any_of', label: '是任一' },
    { value: 'none_of', label: '不是任一' },
    { value: 'all_of', label: '全部是' },
    { value: 'empty', label: '为空' },
    { value: 'not_empty', label: '非空' },
  ],
  text: [
    { value: 'contains', label: '包含' },
    { value: 'not_contains', label: '不包含' },
    { value: 'starts_with', label: '开头是' },
    { value: 'ends_with', label: '结尾是' },
    { value: 'eq', label: '等于' },
    { value: 'neq', label: '不等于' },
    { value: 'empty', label: '为空' },
    { value: 'not_empty', label: '非空' },
  ],
  number: [
    { value: 'eq', label: '等于' },
    { value: 'neq', label: '不等于' },
    { value: 'gte', label: '大于等于' },
    { value: 'lte', label: '小于等于' },
    { value: 'between', label: '介于' },
    { value: 'empty', label: '为空' },
    { value: 'not_empty', label: '非空' },
  ],
  date: [
    { value: 'before', label: '早于' },
    { value: 'after', label: '晚于' },
    { value: 'between', label: '介于' },
    { value: 'empty', label: '为空' },
    { value: 'not_empty', label: '非空' },
  ],
  bool: [
    { value: 'is_true', label: '是' },
    { value: 'is_false', label: '否' },
  ],
};

export function fieldDef(field: FilterField): FieldDef {
  const def = FILTER_FIELDS.find((item) => item.value === field);
  if (def) return def;
  const fallback: FieldDef = { value: 'system', label: '所属系统', kind: 'enum' };
  return fallback;
}

export function defaultOp(field: FilterField): FilterOp {
  switch (fieldDef(field).kind) {
    case 'enum': return 'any_of';
    case 'text': return 'contains';
    case 'number': return 'gte';
    case 'date': return 'after';
    case 'bool': return 'is_true';
  }
}

export type ValueMode = 'none' | 'single' | 'multi' | 'range';

export function valueMode(op: FilterOp): ValueMode {
  if (['empty', 'not_empty', 'is_true', 'is_false'].includes(op)) return 'none';
  if (op === 'between') return 'range';
  if (['any_of', 'none_of', 'all_of'].includes(op)) return 'multi';
  return 'single';
}

export function valuesOf(condition: FilterCondition): string[] {
  const raw = condition.value;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  return list.map((value) => value.trim()).filter(Boolean);
}

export function isUsable(condition: FilterCondition): boolean {
  const mode = valueMode(condition.op);
  if (mode === 'none') return true;
  if (valuesOf(condition).length === 0) return false;
  if (mode === 'range') return Boolean(condition.upper?.trim());
  return true;
}

let sequence = 0;

export function newCondition(field: FilterField = 'system'): FilterCondition {
  sequence += 1;
  return {
    id: `filter-${Date.now()}-${sequence}`,
    field,
    op: defaultOp(field),
    value: fieldDef(field).kind === 'enum' ? [] : '',
  };
}

/** 把早期 { op: 'eq'|'neq', value: string } 的条件转成当前格式。 */
export function normalizeCondition(raw: FilterCondition): FilterCondition {
  const def = fieldDef(raw.field);
  const allowed = FILTER_OPS[def.kind].map((op) => op.value);
  let op: FilterOp = raw.op;
  if (!allowed.includes(op)) {
    if (op === 'neq') op = def.kind === 'text' ? 'not_contains' : def.kind === 'enum' ? 'none_of' : 'neq';
    else if (op === 'eq') op = def.kind === 'text' ? 'contains' : def.kind === 'enum' ? 'any_of' : 'eq';
    else op = (FILTER_OPS[def.kind][0]?.value ?? 'contains') as FilterOp;
  }
  const mode = valueMode(op);
  return {
    id: raw.id || `filter-${Date.now()}-${sequence++}`,
    field: def.value as FilterField,
    op,
    value: mode === 'multi' ? valuesOf(raw) : typeof raw.value === 'string' ? raw.value : valuesOf(raw)[0] ?? '',
    ...(mode === 'range' && raw.upper ? { upper: raw.upper } : {}),
  };
}

export function normalizeConditions(list: readonly FilterCondition[] | undefined): FilterCondition[] {
  return (list ?? []).map(normalizeCondition);
}

const NONE = '__none__';

function tagsOf(node: ItemReadModel): string[] {
  const raw = node.metadata['tags'];
  if (Array.isArray(raw)) return raw.filter((tag): tag is string => typeof tag === 'string');
  if (typeof raw === 'string') {
    return raw.split(',').map((tag) => tag.trim()).filter(Boolean);
  }
  return [];
}

function actualValues(node: ItemReadModel, field: FilterField): string[] {
  switch (field) {
    case 'system': return node.systemIds.length > 0 ? node.systemIds : [NONE];
    case 'status': return [node.status];
    case 'priority': return priorityOf(node) ? [priorityOf(node)] : [];
    case 'tag': return tagsOf(node);
    case 'owner': return node.owner ? [node.owner] : [NONE];
    case 'type': return [node.type];
    default: return [];
  }
}

function wantedValues(condition: FilterCondition): string[] {
  return valuesOf(condition).map((value) =>
    value === 'none' && (condition.field === 'system' || condition.field === 'owner') ? NONE : value,
  );
}

function textValue(node: ItemReadModel, field: FilterField): string {
  return field === 'name' ? node.name : field === 'goal' ? node.goal : '';
}

function numberValue(node: ItemReadModel, field: FilterField): number | null {
  if (field === 'progress') return node.progress.value === null ? null : node.progress.value * 100;
  if (field === 'weight') return node.weight;
  if (field === 'reopenedCount') return node.reopenedCount;
  return null;
}

function dateValue(node: ItemReadModel, field: FilterField): string | null {
  switch (field) {
    case 'plannedStart': return node.plannedStart;
    case 'plannedEnd': return node.plannedEnd;
    case 'createdAt': return node.createdAt;
    case 'updatedAt': return node.updatedAt;
    case 'completedAt': return node.completedAt;
    default: return null;
  }
}

function isEmpty(node: ItemReadModel, field: FilterField): boolean {
  const kind = fieldDef(field).kind;
  if (kind === 'enum') return actualValues(node, field).filter((value) => value !== NONE).length === 0;
  if (kind === 'text') return textValue(node, field).trim().length === 0;
  if (kind === 'number') return numberValue(node, field) === null;
  if (kind === 'date') return !dateValue(node, field);
  return false;
}

function matchOne(node: ItemReadModel, raw: FilterCondition): boolean {
  const condition = normalizeCondition(raw);
  const { field, op } = condition;
  if (op === 'empty') return isEmpty(node, field);
  if (op === 'not_empty') return !isEmpty(node, field);
  if (op === 'is_true') return field === 'blocked' ? node.blockedBy.length > 0 : node.ready;
  if (op === 'is_false') return field === 'blocked' ? node.blockedBy.length === 0 : !node.ready;

  const kind = fieldDef(field).kind;
  if (kind === 'enum') {
    const actual = actualValues(node, field);
    const wanted = wantedValues(condition);
    if (op === 'any_of') return wanted.some((value) => actual.includes(value));
    if (op === 'none_of') return !wanted.some((value) => actual.includes(value));
    return wanted.every((value) => actual.includes(value)); // all_of
  }

  if (kind === 'text') {
    const text = textValue(node, field).toLowerCase();
    const needles = valuesOf(condition).map((value) => value.toLowerCase());
    if (op === 'contains') return needles.some((value) => text.includes(value));
    if (op === 'not_contains') return !needles.some((value) => text.includes(value));
    if (op === 'starts_with') return needles.some((value) => text.startsWith(value));
    if (op === 'ends_with') return needles.some((value) => text.endsWith(value));
    if (op === 'eq') return needles.some((value) => text === value);
    return !needles.some((value) => text === value); // neq
  }

  if (kind === 'number') {
    const actual = numberValue(node, field);
    if (actual === null) return false;
    const wanted = Number(valuesOf(condition)[0]);
    if (Number.isNaN(wanted)) return false;
    if (op === 'eq') return actual === wanted;
    if (op === 'neq') return actual !== wanted;
    if (op === 'gte') return actual >= wanted;
    if (op === 'lte') return actual <= wanted;
    const upper = Number(condition.upper);
    return !Number.isNaN(upper) && actual >= wanted && actual <= upper; // between
  }

  // date：统一按 YYYY-MM-DD 字典序比较
  const actual = dateValue(node, field);
  if (!actual) return false;
  const wanted = (valuesOf(condition)[0] ?? '').slice(0, 10);
  if (op === 'before') return actual.slice(0, 10) < wanted;
  if (op === 'after') return actual.slice(0, 10) > wanted;
  const upper = (condition.upper ?? '').slice(0, 10);
  return actual.slice(0, 10) >= wanted && actual.slice(0, 10) <= upper; // between
}

export function matchesConditions(
  node: ItemReadModel,
  conditions: readonly FilterCondition[],
  logic: FilterLogic = 'and',
): boolean {
  const usable = normalizeConditions(conditions).filter(isUsable);
  if (usable.length === 0) return true;
  const results = usable.map((condition) => matchOne(node, condition));
  return logic === 'or' ? results.some(Boolean) : results.every(Boolean);
}

function labelForValue(
  field: FilterField,
  value: string,
  options: Record<FilterField, readonly FilterOption[]>,
): string {
  const direct = options[field]?.find((option) => option.value === value);
  if (direct) return direct.label;
  if (value === NONE) return field === 'system' ? '未归属' : '未指派';
  if (field === 'status') return STATUS_LABEL[value as keyof typeof STATUS_LABEL] ?? value;
  if (field === 'owner') return memberOf(value).name;
  if (field === 'type') return typeLabel(value);
  return value;
}

export function conditionLabel(
  condition: FilterCondition,
  options: Record<FilterField, readonly FilterOption[]>,
): string {
  const normalized = normalizeCondition(condition);
  const def = fieldDef(normalized.field);
  const opLabel = FILTER_OPS[def.kind].find((op) => op.value === normalized.op)?.label ?? normalized.op;
  const mode = valueMode(normalized.op);
  if (mode === 'none') return `${def.label}${opLabel}`;
  if (mode === 'range') {
    return `${def.label}${opLabel} ${valuesOf(normalized)[0]}${def.unit ?? ''} ~ ${normalized.upper ?? ''}${def.unit ?? ''}`;
  }
  const values = valuesOf(normalized).map((value) => labelForValue(normalized.field, value, options));
  return `${def.label}${opLabel} ${values.join('、')}`;
}

/** 旧版保存视图/上次筛选只有单值字段，读取时转成条件行，保持向后兼容。 */
export function conditionsFromLegacy(legacy: {
  systemId?: string | null;
  priority?: string;
  tag?: string | null;
  status?: string;
}): FilterCondition[] {
  const conditions: FilterCondition[] = [];
  if (legacy.systemId) conditions.push({ ...newCondition('system'), value: [legacy.systemId] });
  if (legacy.priority) conditions.push({ ...newCondition('priority'), value: [legacy.priority] });
  if (legacy.tag) conditions.push({ ...newCondition('tag'), value: [legacy.tag] });
  if (legacy.status === 'done') {
    conditions.push({ ...newCondition('status'), value: ['completed'] });
  } else if (legacy.status === 'doing') {
    conditions.push({ ...newCondition('status'), value: ['in_progress', 'review', 'paused'] });
  } else if (legacy.status === 'todo') {
    conditions.push({ ...newCondition('status'), value: ['not_started', 'draft'] });
  }
  return conditions;
}

/** 保存时同时写出旧字段，供仍按单值读取的「开发进度」页等使用。 */
export function legacyFromConditions(conditions: readonly FilterCondition[]): {
  systemId: string | null;
  priority: string;
  tag: string | null;
} {
  const first = (field: FilterField) => {
    const match = conditions.find(
      (item) =>
        item.field === field &&
        ['any_of', 'eq', 'gte'].includes(normalizeCondition(item).op) &&
        isUsable(item),
    );
    return match ? valuesOf(match)[0] ?? null : null;
  };
  return {
    systemId: first('system'),
    priority: first('priority') ?? '',
    tag: first('tag'),
  };
}

export function filterOptionLists(
  systems: readonly { id: string; name: string }[],
  allNodes: readonly ItemReadModel[],
  members: readonly { id: string; displayName: string; username: string }[],
): Record<FilterField, FilterOption[]> {
  const structural = new Set(['version', 'system', 'defect_group', 'defect']);
  const types = [...new Set(allNodes.map((node) => node.type).filter((type) => !structural.has(type)))]
    .sort((a, b) => typeLabel(a).localeCompare(typeLabel(b)))
    .map((type) => ({ value: type, label: typeLabel(type) }));
  return {
    system: [
      { value: 'none', label: '未归属系统' },
      ...systems.map((node) => ({ value: node.id, label: node.name })),
    ],
    status: NODE_STATUSES.map((status) => ({ value: status, label: STATUS_LABEL[status] })),
    priority: PRIORITIES.map((priority) => ({ value: priority, label: priority })),
    tag: [...new Set(allNodes.flatMap(tagsOf))].sort().map((tag) => ({ value: tag, label: tag })),
    owner: [
      { value: 'none', label: '未指派' },
      ...members.map((member) => ({ value: member.id, label: member.displayName || member.username })),
    ],
    type: types,
    name: [],
    goal: [],
    progress: [],
    weight: [],
    reopenedCount: [],
    plannedStart: [],
    plannedEnd: [],
    createdAt: [],
    updatedAt: [],
    completedAt: [],
    ready: [],
    blocked: [],
  };
}
