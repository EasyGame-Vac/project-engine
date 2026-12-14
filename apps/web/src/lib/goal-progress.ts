import { autoGoalProgress, type ProjectState } from '@project-engine/core';

export interface GoalProgressInfo {
  /** 0~1，始终有值；按挂载事项或子目标自动计算。 */
  progress: number;
  /** 兼容字段：进度始终自动计算，不再来自人工估算。 */
  manual: boolean;
  source: 'items' | 'children' | 'completed' | 'empty';
}

/**
 * 目标进度统一解析：直接复用领域层的 autoGoalProgress。
 * 目标进度不再支持人工填写，缺陷不参与计算。
 */
export function createGoalProgressResolver(state: ProjectState) {
  return (goalId: string): GoalProgressInfo => {
    const result = autoGoalProgress(state, goalId);
    return { progress: result.progress, manual: false, source: result.source };
  };
}
