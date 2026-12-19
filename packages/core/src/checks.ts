import { changeOfEvent } from './changes.js';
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

// ---------------------------------------------------------------------------
// 见证绑定：criterion.witness_set 的只读投影
// ---------------------------------------------------------------------------

/** 见证命令文本上限；与 record_check 的命令上限一致。 */
export const WITNESS_COMMAND_MAX_LENGTH = 4000;
/** 默认见证超时（毫秒）：witness run 未指定时使用，也是绑定的默认值。 */
export const WITNESS_DEFAULT_TIMEOUT_MS = 120_000;
export const WITNESS_TIMEOUT_MIN_MS = 1_000;
export const WITNESS_TIMEOUT_MAX_MS = 600_000;
export const WITNESS_EXPECTED_EXIT_MIN = 0;
export const WITNESS_EXPECTED_EXIT_MAX = 255;

/**
 * 见证检查的过期原因。
 *
 * 目前只有一种：检查之后又记录了该事项的改动、重开或条件重置，
 * 旧结论不能再证明当前代码。未知情况保持 null，不猜测。
 */
export type WitnessStaleReason = 'changed_after_check';

/** 与绑定命令相同的最新一条检查；matched 表示退出码等于绑定时的期望值。 */
export interface WitnessCheckResult {
  matched: boolean;
  exitCode: number;
  revision: number;
  occurredAt: string;
  /** 检查之后有改动 / 重开 / 条件重置时为 changed_after_check；否则 null。 */
  staleReason: WitnessStaleReason | null;
}

/** 单条验收条件的见证现状；只读，不写回任何事实。 */
export interface CriterionWitness {
  criterionId: string;
  /** 最新绑定的命令；没有绑定或已清除时为 null。 */
  command: string | null;
  expectedExitCode: number | null;
  timeoutMs: number | null;
  /** 最新一条同命令检查；没有绑定或没有检查时为 null。 */
  check: WitnessCheckResult | null;
  /** 与 check.staleReason 相同；没有检查时为 null。 */
  staleReason: WitnessStaleReason | null;
}

interface WitnessBinding {
  command: string | null;
  expectedExitCode: number;
  timeoutMs: number;
}

/** 解析一条绑定事件；字段缺失或畸形的旧事件返回 null，不猜测。 */
function readWitnessBinding(event: DomainEvent): WitnessBinding | null {
  const rawCommand = event.payload['command'];
  let command: string | null = null;
  if (rawCommand !== null) {
    if (typeof rawCommand !== 'string') return null;
    const trimmed = rawCommand.trim();
    if (trimmed.length === 0) return null;
    command = trimmed;
  }
  const expectedExitCode = event.payload['expectedExitCode'];
  const timeoutMs = event.payload['timeoutMs'];
  if (typeof expectedExitCode !== 'number' || !Number.isInteger(expectedExitCode)) return null;
  if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs)) return null;
  return { command, expectedExitCode, timeoutMs };
}

/** 每个条件的最新绑定事件（按 revision + eventId 判定先后）。 */
function latestWitnessBindings(state: ProjectState, nodeId: string): Map<string, WitnessBinding> {
  const latest = new Map<string, DomainEvent>();
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== nodeId) continue;
    if (event.type !== 'criterion.witness_set') continue;
    const criterionId = event.payload['criterionId'];
    if (typeof criterionId !== 'string' || criterionId.length === 0) continue;
    if (readWitnessBinding(event) === null) continue;
    const current = latest.get(criterionId);
    if (current === undefined || isLater(event, current)) latest.set(criterionId, event);
  }
  const bindings = new Map<string, WitnessBinding>();
  for (const [criterionId, event] of latest) {
    const binding = readWitnessBinding(event);
    if (binding !== null) bindings.set(criterionId, binding);
  }
  return bindings;
}

/** 每个「条件 + 命令」组合的最新检查事件。 */
function latestChecksByCommand(state: ProjectState, nodeId: string): Map<string, DomainEvent> {
  const latest = new Map<string, DomainEvent>();
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== nodeId) continue;
    if (event.type !== 'criterion.checked') continue;
    const criterionId = event.payload['criterionId'];
    const command = event.payload['command'];
    const exitCode = event.payload['exitCode'];
    if (typeof criterionId !== 'string' || typeof command !== 'string') continue;
    if (typeof exitCode !== 'number' || !Number.isInteger(exitCode)) continue;
    const key = `${criterionId}\u0000${command.trim()}`;
    const current = latest.get(key);
    if (current === undefined || isLater(event, current)) latest.set(key, event);
  }
  return latest;
}

/**
 * 同命令检查之后是否又发生了会让结论过期的事实。
 *
 * 只对绑定见证使用，只看已记录事件，按 revision + eventId 比较（不依赖数组顺序）：
 * - 该事项的 `change.recorded`（兼容旧事件：nodeId 缺失时用 payload.itemId）；
 * - 该节点的 `item.reopened`；
 * - 该条件的重置：`criterion.updated` 且 resetStatus / created。
 *
 * 没有检查时返回 null：未知就是未知，绝不伪造过期。
 */
function witnessStaleReason(
  state: ProjectState,
  nodeId: string,
  criterionId: string,
  checked: DomainEvent | undefined,
): WitnessStaleReason | null {
  if (checked === undefined) return null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id) continue;
    if (!isLater(event, checked)) continue;
    if (event.type === 'change.recorded') {
      if (changeOfEvent(event)?.itemId === nodeId) return 'changed_after_check';
      continue;
    }
    if (event.nodeId !== nodeId) continue;
    if (event.type === 'item.reopened') return 'changed_after_check';
    if (
      event.type === 'criterion.updated' &&
      event.payload['criterionId'] === criterionId &&
      (event.payload['resetStatus'] === true || event.payload['created'] === true)
    ) {
      return 'changed_after_check';
    }
  }
  return null;
}

/**
 * 从事件流投影每个验收条件的见证现状。
 *
 * 纯函数、只读：
 * - 只取最新一条合法 `criterion.witness_set`；command 为 null 表示已清除；
 * - 检查只匹配与当前绑定命令相同的最新一条 `criterion.checked`；
 * - 检查之后又有改动 / 重开 / 条件重置时标 staleReason，但不改写检查本身；
 * - 返回值按条件 id 排序并覆盖节点的全部条件，同一 revision 连续投影一致；
 * - 不改变 projectChecks 的口径；只有显式绑定的条件通过 evaluateWitnessGates 参与完成门禁。
 */
export function projectWitnesses(state: ProjectState, nodeId: string): CriterionWitness[] {
  const criteria = criteriaOf(state, nodeId);
  const bindings = latestWitnessBindings(state, nodeId);
  const checks = latestChecksByCommand(state, nodeId);
  return criteria
    .map((criterion): CriterionWitness => {
      const binding = bindings.get(criterion.id);
      if (binding === undefined || binding.command === null) {
        return {
          criterionId: criterion.id,
          command: null,
          expectedExitCode: null,
          timeoutMs: null,
          check: null,
          staleReason: null,
        };
      }
      const checked = checks.get(`${criterion.id}\u0000${binding.command}`);
      const staleReason = witnessStaleReason(state, nodeId, criterion.id, checked);
      let check: WitnessCheckResult | null = null;
      if (checked !== undefined) {
        const exitCode = checked.payload['exitCode'] as number;
        check = {
          matched: exitCode === binding.expectedExitCode,
          exitCode,
          revision: checked.projectRevision,
          occurredAt: checked.occurredAt,
          staleReason,
        };
      }
      return {
        criterionId: criterion.id,
        command: binding.command,
        expectedExitCode: binding.expectedExitCode,
        timeoutMs: binding.timeoutMs,
        check,
        staleReason,
      };
    })
    .sort((a, b) => a.criterionId.localeCompare(b.criterionId));
}

// ---------------------------------------------------------------------------
// 见证完成门禁：显式绑定才生效，复用上面的投影，不重算事件
// ---------------------------------------------------------------------------

/**
 * 绑定见证的门禁状态：
 * - not_run：还没有与绑定命令相同的检查；
 * - command_mismatch：有检查，但最近一条检查是别的命令（绑定命令尚未运行）；
 * - exit_mismatch：同命令检查存在，但退出码不等于期望；
 * - passed：同命令检查的退出码等于期望。
 */
export type WitnessGateStatus = 'not_run' | 'command_mismatch' | 'exit_mismatch' | 'passed';

/** 单条绑定见证的完成门禁投影；只读，不写回任何事实。 */
export interface WitnessGate {
  criterionId: string;
  description: string;
  status: WitnessGateStatus;
  /** 当前绑定的命令；未绑定的条件不会出现在结果里。 */
  command: string;
  expectedExitCode: number;
  /** 最近一条检查（不限命令）的命令；没有检查或旧事件缺命令时为 null。 */
  latestCommand: string | null;
  /** 最近一条检查（不限命令）的退出码；没有检查时为 null。 */
  latestExitCode: number | null;
  /** 与绑定命令相同的最新检查的退出码；没有同命令检查时为 null。 */
  matchedExitCode: number | null;
  /** 同命令检查的过期原因；没有检查或未过期时为 null。 */
  staleReason: WitnessStaleReason | null;
}

/**
 * 绑定见证的完成门禁投影。
 *
 * 纯函数、只读，复用既有投影而不是重新解释事件：
 * - 绑定来自 projectWitnesses；最新检查来自 projectChecks（可由调用方传入已算好的结果）；
 * - 只有 command 非 null 的条件才有条目；未绑定 / 已清除的条件完全不受影响；
 * - 不把条件标成 met，也不替代证据：它只回答「绑定的见证是否匹配且通过」。
 */
export function evaluateWitnessGates(
  state: ProjectState,
  nodeId: string,
  checks: readonly CriterionCheck[] = projectChecks(state, nodeId),
): WitnessGate[] {
  const descriptions = new Map(
    criteriaOf(state, nodeId).map((criterion) => [criterion.id, criterion.description]),
  );
  const latestChecks = new Map(checks.map((check) => [check.criterionId, check]));
  const gates: WitnessGate[] = [];
  for (const witness of projectWitnesses(state, nodeId)) {
    if (witness.command === null) continue;
    const latest = latestChecks.get(witness.criterionId);
    const latestCommand = latest?.command ?? null;
    let status: WitnessGateStatus;
    if (witness.check === null) {
      status =
        latestCommand !== null && latestCommand !== witness.command
          ? 'command_mismatch'
          : 'not_run';
    } else if (witness.staleReason !== null) {
      // 旧结论不再证明当前代码：按「未运行」处理，下一跳仍是 witness run。
      status = 'not_run';
    } else {
      status = witness.check.matched ? 'passed' : 'exit_mismatch';
    }
    gates.push({
      criterionId: witness.criterionId,
      description: descriptions.get(witness.criterionId) ?? '',
      status,
      command: witness.command,
      expectedExitCode: witness.expectedExitCode ?? 0,
      latestCommand,
      latestExitCode: latest?.exitCode ?? null,
      matchedExitCode: witness.check?.exitCode ?? null,
      staleReason: witness.staleReason,
    });
  }
  return gates;
}
