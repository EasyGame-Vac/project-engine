import { execute, type Command } from './commands.js';
import { DomainError, type ErrorCode } from './errors.js';
import type { CommandContext } from './runtime.js';
import type { ProjectState } from './types.js';

/** 单条命令的事件摘要：只保留预览需要的字段，不复制完整 payload。 */
export interface PlanEventSummary {
  type: string;
  nodeId: string | null;
  projectRevision: number;
}

/** 单条命令的执行结果摘要。 */
export interface PlanStep {
  /** 在 commands 数组中的下标（0 开始）。 */
  index: number;
  type: Command['type'];
  /** 该命令提交后的项目 revision。 */
  revision: number;
  events: PlanEventSummary[];
}

/** 首个失败命令的定位信息；index 从 0 开始。 */
export interface PlanFailure {
  index: number;
  type: Command['type'];
  code: ErrorCode;
  message: string;
  details: Record<string, unknown>;
}

export interface PlanSimulation {
  ok: boolean;
  startRevision: number;
  /** 成功命令全部提交后的 revision；失败时是失败前已提交命令的 revision。 */
  finalRevision: number;
  steps: PlanStep[];
  failure: PlanFailure | null;
  /**
   * 成功命令执行后的最终状态；失败时是失败命令之前的中间状态。
   * 调用方只能在 ok === true 时落库，失败时的部分状态不得持久化。
   */
  state: ProjectState;
}

/**
 * 纯函数批量预演：按顺序复用 execute，遇到第一条失败命令立即停止。
 * 不做 I/O，也不修改传入的 state；revision 与事件由 execute 正常生成，
 * 因此成功 N 条命令会让 revision 增加 N（每条命令各自 commit），而不是 +1。
 */
export function simulatePlan(
  state: ProjectState,
  commands: readonly Command[],
  ctx: CommandContext,
): PlanSimulation {
  let current = state;
  const steps: PlanStep[] = [];

  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index]!;
    try {
      const result = execute(current, command, ctx);
      current = result.state;
      steps.push({
        index,
        type: command.type,
        revision: result.state.project.revision,
        events: result.events.map((event) => ({
          type: event.type,
          nodeId: event.nodeId,
          projectRevision: event.projectRevision,
        })),
      });
    } catch (error) {
      // 只有领域拒绝被当作「计划可预期地失败」；其它异常继续抛出，避免掩盖实现缺陷。
      if (!(error instanceof DomainError)) throw error;
      return {
        ok: false,
        startRevision: state.project.revision,
        finalRevision: current.project.revision,
        steps,
        failure: {
          index,
          type: command.type,
          code: error.code,
          message: error.message,
          details: error.details,
        },
        state: current,
      };
    }
  }

  return {
    ok: true,
    startRevision: state.project.revision,
    finalRevision: current.project.revision,
    steps,
    failure: null,
    state: current,
  };
}
