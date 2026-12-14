import type { PlanMeta } from './plan.js';
import type { Actor } from './types.js';

/** 时间与 ID 都通过注入获得，保证核心逻辑可测试、可重放。 */
export interface IdFactory {
  next(prefix: string): string;
}

export type Clock = () => string;

export interface CommandContext {
  ids: IdFactory;
  clock: Clock;
  actor: Actor;
  correlationId: string | null;
  /**
   * 变更集元信息：批量命令携带时，事件 payload 写入保留键 `plan`，
   * correlationId 改为 `plan:<id>`；单命令不设置，保持原行为。
   */
  plan?: PlanMeta | null;
}

/** 确定性自增 ID：node-1、event-1 …（每个前缀独立计数），测试和演示都用它。 */
export function createSequentialIds(start = 0): IdFactory {
  const counters = new Map<string, number>();
  return {
    next(prefix: string) {
      const current = (counters.get(prefix) ?? start) + 1;
      counters.set(prefix, current);
      return `${prefix}-${current}`;
    },
  };
}

/** 生产环境默认用 UUID，避免多端生成冲突。 */
export function createUuidIds(): IdFactory {
  const host = globalThis as { crypto?: { randomUUID?: () => string } };
  return {
    next(prefix: string) {
      const uuid =
        typeof host.crypto?.randomUUID === 'function'
          ? host.crypto.randomUUID()
          : Math.random().toString(36).slice(2) + Date.now().toString(36);
      return `${prefix}_${uuid}`;
    },
  };
}

/** 每次读取时间前进固定步长的时钟：演示与测试里事件时间才不会全挤在一起。 */
export function createSteppingClock(startIso = '2026-11-24T09:00:00.000Z', stepMs = 60_000): Clock {
  let current = new Date(startIso).getTime();
  return () => {
    const iso = new Date(current).toISOString();
    current += stepMs;
    return iso;
  };
}

export function createSystemContext(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    ids: overrides.ids ?? createUuidIds(),
    clock: overrides.clock ?? (() => new Date().toISOString()),
    actor: overrides.actor ?? { id: 'system', type: 'system' },
    correlationId: overrides.correlationId ?? null,
    ...(overrides.plan ? { plan: overrides.plan } : {}),
  };
}
