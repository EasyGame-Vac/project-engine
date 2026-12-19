import {
  DECISION_IRREVERSIBLE_COMMANDS,
  type AgendaOption,
  type Command,
  type DecisionContext,
  type DecisionOptionRecord,
  type DecisionRecord,
  type DecisionStatus,
} from '@project-engine/core';

/**
 * Web 侧决定卡只做格式化与选项分组：
 * - 可逆 / 不可逆 / 无命令的分组直接读 core 已给出的字段与固定命令集合；
 * - 不重新推导 agenda、decision 或 decision-context 的规则；
 * - 最终校验与写入仍由服务端命令层把关。
 */

export const DECISION_STATUS_LABEL: Record<DecisionStatus, string> = {
  open: '未裁决',
  resolved: '已裁决',
  superseded: '已取代',
};

export type DecisionContextSection = keyof DecisionContext['truncation'];

export const DECISION_CONTEXT_SECTION_LABEL: Record<DecisionContextSection, string> = {
  facts: '事实',
  options: '选项',
  priorDecisions: '既有决定',
  openInquiries: '开放问询',
  openProposals: '开放提案',
  hints: '提示',
};

export type OptionTone = 'reversible' | 'irreversible' | 'empty';

/** 选项命令的语气：无命令只记录；含不可逆命令只能转提案；其余可逆。 */
export function optionTone(commands: readonly Command[]): OptionTone {
  if (commands.length === 0) return 'empty';
  return commands.some((command) => DECISION_IRREVERSIBLE_COMMANDS.has(command.type))
    ? 'irreversible'
    : 'reversible';
}

export interface DecisionOptionGroup {
  tone: OptionTone;
  label: string;
  options: DecisionOptionRecord[];
}

const DECISION_OPTION_GROUP_LABEL: Record<OptionTone, string> = {
  reversible: '可直接裁决（可逆）',
  empty: '仅记录选择（无命令）',
  irreversible: '不可逆：只能转提案',
};

/** 已记录决定的选项分组；空组不渲染。 */
export function groupDecisionOptions(decision: DecisionRecord): DecisionOptionGroup[] {
  const groups: DecisionOptionGroup[] = [
    { tone: 'reversible', label: DECISION_OPTION_GROUP_LABEL.reversible, options: [] },
    { tone: 'empty', label: DECISION_OPTION_GROUP_LABEL.empty, options: [] },
    { tone: 'irreversible', label: DECISION_OPTION_GROUP_LABEL.irreversible, options: [] },
  ];
  for (const option of decision.options) {
    groups.find((group) => group.tone === optionTone(option.commands))!.options.push(option);
  }
  return groups.filter((group) => group.options.length > 0);
}

export interface AgendaOptionGroup<
  T extends { command: string | null; irreversible: boolean } = AgendaOption,
> {
  tone: 'reversible' | 'irreversible' | 'needs-input';
  label: string;
  options: T[];
}

/** 议程原生选项分组：只读 command / irreversible，不重新判定。 */
export function groupAgendaOptions<
  T extends { command: string | null; irreversible: boolean },
>(options: readonly T[]): AgendaOptionGroup<T>[] {
  const groups: AgendaOptionGroup<T>[] = [
    { tone: 'reversible', label: '可逆：可直接执行', options: [] },
    { tone: 'irreversible', label: '不可逆：只能转提案', options: [] },
    { tone: 'needs-input', label: '缺参数：先补齐或打开判断包', options: [] },
  ];
  for (const option of options) {
    const tone =
      option.command === null ? 'needs-input' : option.irreversible ? 'irreversible' : 'reversible';
    groups.find((group) => group.tone === tone)!.options.push(option);
  }
  return groups.filter((group) => group.options.length > 0);
}

/** 单条命令的短标签：完整参数仍在 title / JSON 里，不丢信息。 */
export function commandLabel(command: Command): string {
  const record = command as unknown as Record<string, unknown>;
  const anchor =
    (typeof record['nodeId'] === 'string' && record['nodeId']) ||
    (typeof record['decisionId'] === 'string' && record['decisionId']) ||
    (typeof record['proposalId'] === 'string' && record['proposalId']) ||
    (typeof record['itemId'] === 'string' && record['itemId']) ||
    null;
  return anchor === null ? command.type : `${command.type} ${anchor}`;
}

export function commandListLabel(commands: readonly Command[]): string {
  return commands.length === 0 ? '无命令（只记录选择）' : commands.map(commandLabel).join('、');
}

/** 分节截断摘要：kept/total 全部来自 core 的 truncation。 */
export function contextTruncationSummary(context: DecisionContext): string {
  return (Object.keys(context.truncation) as DecisionContextSection[])
    .map((section) => {
      const meta = context.truncation[section];
      return `${DECISION_CONTEXT_SECTION_LABEL[section]} ${meta.kept}/${meta.total}${
        meta.truncated ? '（已截断）' : ''
      }`;
    })
    .join(' · ');
}

/** 决定卡里稳定标识一个选项的 key（仅用于 React key / 表单状态）。 */
export function decisionOptionKey(decisionId: string, optionKey: string): string {
  return `${decisionId}\u0000${optionKey}`;
}
