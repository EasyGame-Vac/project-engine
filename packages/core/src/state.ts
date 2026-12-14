import { DomainError } from './errors.js';
import type { NodeStatus } from './types.js';

/**
 * 生命周期转换表。活跃状态（draft / not_started / in_progress / review / paused）
 * 之间可自由切换，不做流程顺序限制——状态是人工维护的事实，不是流程闸门。
 *
 * completed / cancelled 仍不纳入自由转换：
 * - completed 只能通过 completeNode（带验收校验）进入；
 * - cancelled 只能通过 cancelNode（带级联与原因）进入。
 * change_status 里还有这两项的显式拒绝，确保验收与级联规则不被绕过，
 * 并留下完整事件供 AI / 后续流程审计。
 */
const LIVE_STATUSES: readonly NodeStatus[] = [
  'draft',
  'not_started',
  'in_progress',
  'review',
  'paused',
];

const TRANSITIONS: Record<NodeStatus, readonly NodeStatus[]> = {
  draft: LIVE_STATUSES,
  not_started: LIVE_STATUSES,
  in_progress: LIVE_STATUSES,
  review: LIVE_STATUSES,
  paused: LIVE_STATUSES,
  completed: ['in_progress'],
  cancelled: [],
};

export function allowedTransitions(from: NodeStatus): readonly NodeStatus[] {
  return TRANSITIONS[from];
}

export function canTransition(from: NodeStatus, to: NodeStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: NodeStatus, to: NodeStatus, nodeId: string): void {
  if (!canTransition(from, to)) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `节点 ${nodeId} 不允许从 ${from} 转到 ${to}`,
      { nodeId, from, to, allowed: TRANSITIONS[from] },
    );
  }
}
