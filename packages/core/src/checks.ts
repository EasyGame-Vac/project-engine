import { DomainError } from './errors.js';
import { entityKind } from './graph.js';
import type { Criterion, DomainEvent, ProjectState } from './types.js';

/**
 * 检查输出上限（字符）。
 *
 * 事件里存输出可能带敏感信息或膨胀事件流，所以只保留截断后的尾部；
 * CLI 负责截断，命令层再校验一次，超限直接拒绝而不是静默写入。
 * `--no-output` 可完全关闭输出，但命令与退出码始终保留。
 */
export const CHECK_OUTPUT_LIMIT = 2000;

/**
 * 一条验收条件的检查结论。
 *
 * - pass：最新检查成功，且没有晚于它的时效锚点；
 * - fail：最新检查失败；
 * - stale：最新检查早于时效锚点（重开或条件重置），结论不再可信；
 * - none：还没有检查事件。
 */
export type CheckOutcome = 'pass' | 'fail' | 'stale' | 'none';

/** 从事件流投影出的单条条件检查；只读，不写回任何事实。 */
export interface CriterionCheck {
  criterionId: string;
  outcome: CheckOutcome;
  /** 检查命令；没有检查时为 null。 */
  command: string | null;
  /** 进程退出码；没有检查时为 null。 */
  exitCode: number | null;
  /** 截断后的输出尾部；未记录或没有检查时为 null。 */
  output: string | null;
  timedOut: boolean;
  durationMs: number | null;
  /** 检查事件的 projectRevision；没有检查时为 null。 */
  revision: number | null;
  occurredAt: string | null;
}

function timeOf(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** 事件先后：先比 revision，再比 eventId，不依赖数组顺序。 */
function isLater(candidate: DomainEvent, current: DomainEvent): boolean {
  if (candidate.projectRevision !== current.projectRevision) {
    return candidate.projectRevision > current.projectRevision;
  }
  return candidate.eventId > current.eventId;
}

/**
 * 最近一次匹配事件的时间；没有匹配事件或时间无法解析时为 null。
 * 与 work/v1 的证据时效口径一致：只看本项目、该节点的事件。
 */
function latestEventTime(
  state: ProjectState,
  nodeId: string,
  matches: (event: DomainEvent) => boolean,
): number | null {
  let latest: DomainEvent | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== nodeId) continue;
    if (!matches(event)) continue;
    if (latest === null || isLater(event, latest)) latest = event;
  }
  return latest === null ? null : timeOf(latest.occurredAt);
}

/**
 * 时效锚点：最近一次 `item.reopened` 与该条件最近一次带
 * `resetStatus` / `created` 的 `criterion.updated`，两者取更晚者。
 *
 * 没有锚点事件时返回 null：绝不把历史检查一律判过期。
 */
function anchorTime(state: ProjectState, nodeId: string, criterionId: string): number | null {
  const reopenAt = latestEventTime(state, nodeId, (event) => event.type === 'item.reopened');
  const resetAt = latestEventTime(
    state,
    nodeId,
    (event) =>
      event.type === 'criterion.updated' &&
      event.payload['criterionId'] === criterionId &&
      (event.payload['resetStatus'] === true || event.payload['created'] === true),
  );
  const anchors = [reopenAt, resetAt].filter((value): value is number => value !== null);
  return anchors.length === 0 ? null : Math.max(...anchors);
}

/** 事项或系统的验收条件；版本没有验收条件，直接拒绝。 */
function criteriaOf(state: ProjectState, nodeId: string): Criterion[] {
  const kind = entityKind(state, nodeId);
  if (kind === 'item') return state.items[nodeId]!.criteria;
  if (kind === 'system') return state.systems[nodeId]!.criteria;
  throw new DomainError('INVALID_ARGUMENT', `实体没有验收条件：${nodeId}`, { nodeId, kind });
}

function toCheck(
  criterionId: string,
  event: DomainEvent | undefined,
  anchor: number | null,
): CriterionCheck {
  if (event === undefined) {
    return {
      criterionId,
      outcome: 'none',
      command: null,
      exitCode: null,
      output: null,
      timedOut: false,
      durationMs: null,
      revision: null,
      occurredAt: null,
    };
  }
  const exitCode = event.payload['exitCode'] as number;
  const checkedAt = timeOf(event.occurredAt);
  const stale = anchor !== null && checkedAt !== null && checkedAt < anchor;
  const command = event.payload['command'];
  const output = event.payload['output'];
  const duration = event.payload['durationMs'];
  return {
    criterionId,
    outcome: stale ? 'stale' : exitCode === 0 ? 'pass' : 'fail',
    command: typeof command === 'string' ? command : null,
    exitCode,
    output: typeof output === 'string' ? output : null,
    timedOut: event.payload['timedOut'] === true,
    durationMs: typeof duration === 'number' ? duration : null,
    revision: event.projectRevision,
    occurredAt: event.occurredAt,
  };
}

/**
 * 从事件流投影每个验收条件的最新检查与时效锚点。
 *
 * 纯函数、只读：
 * - 每个条件只取最新一条合法 `criterion.checked`（缺 criterionId / 整数退出码的旧事件被忽略，
 *   不猜测结果）；
 * - 最新检查早于时效锚点时为 stale；
 * - 返回值按条件 id 排序并覆盖节点的全部条件（没有检查的为 none），
 *   因此同一 revision 连续两次投影完全一致。
 */
export function projectChecks(state: ProjectState, nodeId: string): CriterionCheck[] {
  const criteria = criteriaOf(state, nodeId);
  const latest = new Map<string, DomainEvent>();
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== nodeId) continue;
    if (event.type !== 'criterion.checked') continue;
    const criterionId = event.payload['criterionId'];
    const exitCode = event.payload['exitCode'];
    if (typeof criterionId !== 'string' || typeof exitCode !== 'number' || !Number.isInteger(exitCode)) {
      continue;
    }
    const current = latest.get(criterionId);
    if (current === undefined || isLater(event, current)) latest.set(criterionId, event);
  }
  return criteria
    .map((criterion) => toCheck(criterion.id, latest.get(criterion.id), anchorTime(state, nodeId, criterion.id)))
    .sort((a, b) => a.criterionId.localeCompare(b.criterionId));
}
