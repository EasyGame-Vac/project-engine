import { projectDecisions } from './decision.js';
import { DomainError } from './errors.js';
import {
  INBOX_ENTRY_TYPES,
  buildInbox,
  type BuildInboxOptions,
  type InboxEntry,
  type InboxEntryType,
  type InboxSeverity,
  type InboxTarget,
} from './inbox.js';
import type { ProjectState } from './types.js';

/**
 * 判断议程协议版本。
 *
 * 只读投影：把 inbox 的每条待判断事实按 target 合并成少量决定 bundle，
 * 不重新推导严重度或来源，也不写回任何状态。
 */
export const AGENDA_SCHEMA_VERSION = 'agenda/v1' as const;

/** 默认 bundle 上限：议程只展示最需要先判断的少数决定。 */
export const AGENDA_BUNDLE_LIMIT = 10;

/** 每个 bundle 默认保留的条目上限；超出部分进入显式 overflow。 */
export const AGENDA_ENTRY_LIMIT = 20;

/** 每个 bundle 默认生成的选项上限；超出部分显式截断。 */
export const AGENDA_OPTION_LIMIT = 8;

export interface BuildAgendaOptions extends Omit<BuildInboxOptions, 'limit'> {
  /** bundle 上限；必须是正整数，默认 AGENDA_BUNDLE_LIMIT。 */
  limit?: number;
  /** 每个 bundle 的条目上限；必须是正整数，默认 AGENDA_ENTRY_LIMIT。 */
  entryLimit?: number;
  /** 每个 bundle 的选项上限；必须是正整数，默认 AGENDA_OPTION_LIMIT。 */
  optionLimit?: number;
}

/**
 * 一个原生选项。
 *
 * command 只在参数完整、可直接执行时给出；否则为 null，并在 note 里说明
 * 缺什么参数或该打开哪个判断包。irreversible 标记不可逆命令：
 * 它们可以出现在选项里，但永远不会被推荐。
 */
export interface AgendaOption {
  /** 生成该选项的 inbox 条目。 */
  entityId: string;
  type: InboxEntryType;
  label: string;
  command: string | null;
  irreversible: boolean;
  /** command 为 null 时的说明：缺参数 / 打开哪个判断包。 */
  note: string | null;
}

/** 推荐：只指向可执行且可逆的选项。 */
export interface AgendaRecommendation {
  entityId: string;
  label: string;
  command: string;
}

/** 同一 target 的其它版本：附表，显式记录而不是丢掉。 */
export interface AgendaVersionAppendix {
  versionId: string;
  versionName: string;
  entryCount: number;
}

/** 一个决定 bundle：同一 target 的全部条目合并成一处。 */
export interface AgendaBundle {
  /** 只由 target 决定：与条目顺序无关。 */
  bundleId: string;
  target: InboxTarget;
  /** 目标当前名称；实体不存在时为 id，不伪造名称。 */
  targetName: string;
  /** 「目标名 + 主类型」的合成标题，不复制整段消息。 */
  title: string;
  /** 主类型：最高优先级条目的类型。 */
  type: InboxEntryType;
  /** bundle 的最高严重度。 */
  severity: InboxSeverity;
  /** 主条目的版本；项目级为 null。 */
  versionId: string | null;
  versionName: string;
  /** 同一 target 出现在其它版本时：作为附表显式记录。 */
  otherVersions: AgendaVersionAppendix[];
  /** 该 target 的条目总数（截断前）。 */
  entryTotal: number;
  /** 保留的条目（最多 entryLimit）。 */
  entries: InboxEntry[];
  entryTruncated: boolean;
  /** 生成的全部选项数（截断前）。 */
  optionTotal: number;
  /** 保留的选项（最多 optionLimit）。 */
  options: AgendaOption[];
  optionTruncated: boolean;
  recommended: AgendaRecommendation | null;
  /** 有推荐时说明依据；没有时说明为什么需要人判断。 */
  recommendationReason: string;
}

/** overflow 原因：bundle 上限或每 bundle 条目上限。 */
export type AgendaOverflowReason = 'bundle_limit' | 'entry_limit';

/** 显式 overflow：不静默丢弃任何 inbox 条目。 */
export interface AgendaOverflow {
  reason: AgendaOverflowReason;
  target: InboxTarget;
  entityId: string;
  type: InboxEntryType;
  severity: InboxSeverity;
  versionId: string | null;
  versionName: string;
}

/** 议程状态：空态显式说明；未知版本由 buildInbox 直接报错，不当成 0。 */
export type AgendaStatus = 'ready' | 'empty';

/** 判断议程：inbox 的少量决定视图。 */
export interface Agenda {
  schemaVersion: typeof AGENDA_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  revision: number;
  /** 只处理该版本时为目标 id；跨版本聚合为 null。 */
  versionId: string | null;
  status: AgendaStatus;
  /** 空态等状态说明；正常有决定时为 null。 */
  note: string | null;
  /** 消费的 inbox 去重后条目总数。 */
  inboxTotal: number;
  /** 截断前的 bundle 总数。 */
  bundleTotal: number;
  bundleTruncated: boolean;
  bundles: AgendaBundle[];
  overflow: AgendaOverflow[];
  /** bundled + overflow 必须等于 inboxTotal：不丢、不重。 */
  counts: {
    bundled: number;
    overflow: number;
    total: number;
  };
}

const SEVERITY_RANK: Record<InboxSeverity, number> = {
  blocking: 0,
  warning: 1,
  info: 2,
};

const TYPE_LABEL: Record<InboxEntryType, string> = {
  finding: '任务台发现',
  review_finding: '审查发现',
  round: '工作回合',
  risk: '风险',
  review: '验收审查',
  delivery: '交付裁决',
  blocked: '依赖阻塞',
  proposal: '待批提案',
  inquiry: '问询',
  contract_deviation: '契约偏差',
  scope_drift: '范围漂移',
  decision: '决定',
  outcome_repeated: '推进回执重复',
};

const IRREVERSIBLE_COMMAND_WORDS: ReadonlySet<string> = new Set([
  'complete',
  'cancel',
  'delete',
  'ship',
  'accept',
]);

/**
 * 不可逆命令判定：只看命令词，不看原因文本。
 *
 * 保守：实体 id 恰好叫 accept 时也会被判为不可逆，宁可不推荐。
 */
export function isIrreversibleAgendaCommand(command: string): boolean {
  return command
    .trim()
    .split(/\s+/)
    .some((token) => IRREVERSIBLE_COMMAND_WORDS.has(token));
}

/** bundle id 只由 target 决定：同一 target 无论条目多少、顺序如何都是同一个 id。 */
export function agendaBundleId(target: InboxTarget): string {
  return `agenda:${target.kind}:${target.id}`;
}

function targetKey(target: InboxTarget): string {
  return `${target.kind}\u0000${target.id}`;
}

/** 目标名称：先查实体名，决定目标从决定投影取标题 / 问题；查不到就用 id。 */
function targetNameOf(state: ProjectState, target: InboxTarget): string {
  if (target.kind === 'decision') {
    const decision = projectDecisions(state).find((entry) => entry.decisionId === target.id);
    if (decision !== undefined) {
      return decision.title ?? decision.question ?? decision.decisionId;
    }
    return target.id;
  }
  return (
    state.items[target.id]?.name ??
    state.goals?.[target.id]?.name ??
    state.versions[target.id]?.name ??
    state.systems[target.id]?.name ??
    target.id
  );
}

/**
 * 条目优先级：严重度 → 固定类型顺序 → 稳定收尾。
 *
 * 只比较 inbox 已有的字段，不重新判定严重度或来源。
 */
function compareEntries(a: InboxEntry, b: InboxEntry): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    INBOX_ENTRY_TYPES.indexOf(a.type) - INBOX_ENTRY_TYPES.indexOf(b.type) ||
    a.entityId.localeCompare(b.entityId) ||
    a.sourceId.localeCompare(b.sourceId) ||
    a.message.localeCompare(b.message)
  );
}

function optionOf(
  entry: InboxEntry,
  label: string,
  command: string | null,
  note: string | null,
  irreversible = false,
): AgendaOption {
  return {
    entityId: entry.entityId,
    type: entry.type,
    label,
    command,
    irreversible,
    note,
  };
}

/** 没有直接命令时：该打开哪个判断包。只引用现有 CLI 命令。 */
function judgmentPackageOf(entry: InboxEntry): string {
  switch (entry.target.kind) {
    case 'version':
      return `rdhub mission ${entry.target.id}`;
    case 'item':
    case 'risk':
    case 'goal':
      return `rdhub brief ${entry.target.id}`;
    case 'qa':
      return 'rdhub qa list';
    case 'round':
      return 'rdhub work <事项>';
    case 'proposal':
      return 'rdhub plan proposals';
    case 'inquiry':
      return 'rdhub inquiries --status open';
    case 'decision':
      return `rdhub decide context --target decision:${entry.target.id}`;
    case 'unknown':
      return 'rdhub inbox';
  }
}

/**
 * 一条条目的原生选项。
 *
 * 只生成现有 CLI 命令；参数不完整时 command 为 null 并说明缺什么或打开哪个判断包。
 * 不可逆命令显式标记，交给推荐规则排除。
 */
function optionsOfEntry(entry: InboxEntry): AgendaOption[] {
  const id = entry.target.id;
  switch (entry.type) {
    case 'proposal':
      return [
        optionOf(entry, '批准提案', `rdhub plan approve ${id}`, null),
        optionOf(entry, '驳回提案', null, `缺原因：rdhub plan reject ${id} --reason <原因>`),
      ];
    case 'inquiry':
      return [
        optionOf(
          entry,
          '回答问询',
          null,
          `缺选项与原因：rdhub inquiry answer ${id} --option <n>|--text <回答> --reason <原因>`,
        ),
      ];
    case 'finding':
      if (entry.target.kind === 'qa') {
        return [optionOf(entry, '确认 Q&A', `rdhub qa confirm ${id}`, null)];
      }
      return [optionOf(entry, '打开判断包', judgmentPackageOf(entry), null)];
    case 'review_finding':
      return [
        optionOf(
          entry,
          '打开未决发现',
          entry.target.kind === 'item'
            ? `rdhub findings --item ${id}`
            : 'rdhub findings --status open',
          null,
        ),
        optionOf(
          entry,
          '处置发现',
          null,
          `缺结论与原因：rdhub finding resolve ${id} --resolution <fixed|accepted|deferred|invalid> --reason <原因>`,
        ),
      ];
    case 'round':
      return [
        optionOf(
          entry,
          '打开工作回合',
          null,
          `打开判断包：rdhub work <事项> 或 rdhub mission ${entry.versionId ?? '<版本>'}（回合 ${id}）`,
        ),
      ];
    case 'risk':
      return [
        optionOf(
          entry,
          '记录风险处置',
          null,
          `缺处置与原因：rdhub risk dispose ${id} <accept|mitigate|watch> --reason <原因> [--review-at <YYYY-MM-DD>]`,
        ),
      ];
    case 'review':
      return [
        optionOf(entry, '打开判断包', `rdhub judge ${id}`, null),
        optionOf(
          entry,
          '通过验收',
          `rdhub complete ${id}`,
          '不可逆：通过验收后事项完成',
          true,
        ),
        optionOf(
          entry,
          '回合裁决受理',
          null,
          `缺原因且不可逆：rdhub work close ${id} --verdict accept --reason <原因>`,
          true,
        ),
      ];
    case 'delivery':
      return [
        optionOf(entry, '打开交付判断包', `rdhub judge delivery ${id}`, null),
        optionOf(
          entry,
          '记录交付裁决',
          null,
          `缺原因：rdhub delivery record ${id} ship|hold --reason <原因>`,
          true,
        ),
      ];
    case 'blocked':
      return [
        optionOf(entry, '打开开工包', `rdhub brief ${id}`, null),
        optionOf(entry, '移除前置依赖', null, `缺前置参数：rdhub dep rm <前置> ${id}`),
      ];
    case 'contract_deviation':
      return [
        optionOf(entry, '打开工作回合', `rdhub work ${id}`, null),
        optionOf(
          entry,
          '确认契约偏差',
          null,
          `缺原因与来源实体：rdhub work ack ${id} --code ${entry.sourceId} --entity <来源实体> --reason <原因>`,
        ),
      ];
    case 'scope_drift':
      return [
        ...(entry.versionId === null
          ? []
          : [optionOf(entry, '打开范围投影', `rdhub scope ${entry.versionId}`, null)]),
        optionOf(
          entry,
          '记录范围决定',
          null,
          `缺文件：rdhub scope record ${entry.versionId ?? '<版本>'} --from <文件>`,
        ),
      ];
    case 'decision':
      return [
        optionOf(
          entry,
          '打开简报',
          `rdhub decide context --target decision:${id}`,
          null,
        ),
        optionOf(
          entry,
          '裁决决定',
          null,
          `缺选项与原因且不可逆：rdhub decide resolve ${id} --option <key> --reason <原因>`,
          true,
        ),
      ];
    case 'outcome_repeated':
      return [
        optionOf(
          entry,
          '打开推进回执',
          `rdhub outcome --version ${entry.versionId ?? id} --ref ${entry.sourceId}`,
          null,
        ),
      ];
  }
}

/**
 * 推荐规则：只看最高严重度条目的选项。
 *
 * - 恰好一个可执行且可逆的选项 → 推荐它；
 * - 多个可执行 → 不推荐（需要人判断）；
 * - 只有不可逆命令 → 不推荐（永不推荐不可逆命令）；
 * - 没有可执行命令 → 不推荐（缺参数）。
 */
function recommend(options: readonly AgendaOption[]): {
  recommended: AgendaRecommendation | null;
  reason: string;
} {
  const executable = options.filter((option) => option.command !== null);
  const safe = executable.filter(
    (option) => !option.irreversible && !isIrreversibleAgendaCommand(option.command!),
  );
  if (safe.length === 1) {
    const option = safe[0]!;
    return {
      recommended: {
        entityId: option.entityId,
        label: option.label,
        command: option.command!,
      },
      reason: '最高严重度条目只有一个可执行且可逆的选项',
    };
  }
  if (safe.length > 1) {
    return {
      recommended: null,
      reason: `最高严重度条目有 ${safe.length} 个可执行选项：需要人判断`,
    };
  }
  if (executable.length > 0) {
    return {
      recommended: null,
      reason: '最高严重度条目的可执行命令都不可逆：需要人判断',
    };
  }
  return {
    recommended: null,
    reason: '最高严重度条目缺参数或没有可执行命令：需要人判断',
  };
}

interface Candidate {
  target: InboxTarget;
  entries: InboxEntry[];
  primary: InboxEntry;
  severity: InboxSeverity;
  type: InboxEntryType;
  bundleId: string;
}

/** bundle 排序：严重度 → 主类型 → bundleId，完全由现有字段决定。 */
function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    INBOX_ENTRY_TYPES.indexOf(a.type) - INBOX_ENTRY_TYPES.indexOf(b.type) ||
    a.bundleId.localeCompare(b.bundleId)
  );
}

function overflowOf(reason: AgendaOverflowReason, entry: InboxEntry): AgendaOverflow {
  return {
    reason,
    target: entry.target,
    entityId: entry.entityId,
    type: entry.type,
    severity: entry.severity,
    versionId: entry.versionId,
    versionName: entry.versionName,
  };
}

function makeBundle(
  state: ProjectState,
  candidate: Candidate,
  entryLimit: number,
  optionLimit: number,
): { bundle: AgendaBundle; overflow: AgendaOverflow[] } {
  const { target, entries, primary, severity, type, bundleId } = candidate;
  const keptEntries = entries.slice(0, entryLimit);
  const overflow = entries.slice(entryLimit).map((entry) => overflowOf('entry_limit', entry));

  const otherVersions = new Map<string, AgendaVersionAppendix>();
  for (const entry of entries) {
    if (entry.versionId === null || entry.versionId === primary.versionId) continue;
    const existing = otherVersions.get(entry.versionId);
    if (existing === undefined) {
      otherVersions.set(entry.versionId, {
        versionId: entry.versionId,
        versionName: entry.versionName,
        entryCount: 1,
      });
    } else {
      existing.entryCount += 1;
    }
  }

  const allOptions: AgendaOption[] = [];
  const seenOptions = new Set<string>();
  for (const entry of entries) {
    for (const option of optionsOfEntry(entry)) {
      const key = [
        option.entityId,
        option.label,
        option.command ?? '',
        option.note ?? '',
      ].join('\u0000');
      if (seenOptions.has(key)) continue;
      seenOptions.add(key);
      allOptions.push(option);
    }
  }
  const options = allOptions.slice(0, optionLimit);
  const { recommended, reason } = recommend(
    allOptions.filter((option) => option.entityId === primary.entityId),
  );

  const targetName = targetNameOf(state, target);
  return {
    bundle: {
      bundleId,
      target,
      targetName,
      title: `${targetName} · ${TYPE_LABEL[type]}`,
      type,
      severity,
      versionId: primary.versionId,
      versionName: primary.versionName,
      otherVersions: [...otherVersions.values()].sort((a, b) =>
        a.versionId.localeCompare(b.versionId),
      ),
      entryTotal: entries.length,
      entries: keptEntries,
      entryTruncated: keptEntries.length < entries.length,
      optionTotal: allOptions.length,
      options,
      optionTruncated: options.length < allOptions.length,
      recommended,
      recommendationReason: reason,
    },
    overflow,
  };
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) {
    throw new DomainError('INVALID_ARGUMENT', `${name} 必须是正整数：${value}`, { [name]: value });
  }
  return value;
}

/**
 * 生成判断议程。
 *
 * 纯函数、只读：
 * - 唯一输入是 buildInbox 的条目；这里不重新推导严重度、来源或去重规则；
 * - 每条 inbox 条目恰好进入一个 bundle 或显式 overflow，bundleId 只由 target 决定；
 * - bundle 主类型按「严重度 → 固定类型顺序」取最高优先级条目；
 * - 选项只引用现有 CLI 命令；推荐只给唯一可执行且可逆的选项；
 * - bundle / 条目 / 选项上限都显式给出 kept/total；
 * - generatedAt 必须由调用方注入；today 缺省取它的日期，不读系统时钟；
 * - 版本无法解析时由 buildInbox 直接报错，不把未知当成 0 条。
 */
export function buildAgenda(state: ProjectState, options: BuildAgendaOptions): Agenda {
  const bundleLimit = positiveInteger(options.limit, AGENDA_BUNDLE_LIMIT, 'limit');
  const entryLimit = positiveInteger(options.entryLimit, AGENDA_ENTRY_LIMIT, 'entryLimit');
  const optionLimit = positiveInteger(options.optionLimit, AGENDA_OPTION_LIMIT, 'optionLimit');

  // 议程自己负责上限：先拿全部去重条目，才能保证每条都有归属。
  const inbox = buildInbox(state, {
    generatedAt: options.generatedAt,
    ...(options.today === undefined ? {} : { today: options.today }),
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
    ...(options.version === undefined ? {} : { version: options.version }),
    limit: Number.MAX_SAFE_INTEGER,
  });

  const groups = new Map<string, InboxEntry[]>();
  for (const entry of inbox.entries) {
    const key = targetKey(entry.target);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [entry]);
    else group.push(entry);
  }

  const candidates: Candidate[] = [];
  for (const entries of groups.values()) {
    entries.sort(compareEntries);
    const primary = entries[0]!;
    candidates.push({
      target: primary.target,
      entries,
      primary,
      severity: primary.severity,
      type: primary.type,
      bundleId: agendaBundleId(primary.target),
    });
  }
  candidates.sort(compareCandidates);

  const kept = candidates.slice(0, bundleLimit);
  const dropped = candidates.slice(bundleLimit);
  const bundles: AgendaBundle[] = [];
  const overflow: AgendaOverflow[] = [];
  for (const candidate of kept) {
    const built = makeBundle(state, candidate, entryLimit, optionLimit);
    bundles.push(built.bundle);
    overflow.push(...built.overflow);
  }
  for (const candidate of dropped) {
    for (const entry of candidate.entries) overflow.push(overflowOf('bundle_limit', entry));
  }

  const bundled = bundles.reduce((sum, bundle) => sum + bundle.entries.length, 0);
  const total = bundled + overflow.length;
  // 硬标准：不丢、不重；失败就 fail fast，不输出一个看似完整的议程。
  if (total !== inbox.entries.length || inbox.entries.length !== inbox.total) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `agenda 条目不守恒：bundled ${bundled} + overflow ${overflow.length} = ${total}，inbox ${inbox.entries.length}/${inbox.total}`,
      { bundled, overflow: overflow.length, inboxEntries: inbox.entries.length, inboxTotal: inbox.total },
    );
  }
  const seen = new Set<string>();
  for (const entry of [
    ...bundles.flatMap((bundle) => bundle.entries),
    ...overflow.map((item) => ({ entityId: item.entityId })),
  ]) {
    if (seen.has(entry.entityId)) {
      throw new DomainError('INVARIANT_VIOLATION', `agenda 条目重复：${entry.entityId}`, {
        entityId: entry.entityId,
      });
    }
    seen.add(entry.entityId);
  }

  return {
    schemaVersion: AGENDA_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    versionId: inbox.versionId,
    status: bundles.length === 0 ? 'empty' : 'ready',
    note: bundles.length === 0 ? '没有需要判断的事实' : null,
    inboxTotal: inbox.total,
    bundleTotal: candidates.length,
    bundleTruncated: bundles.length < candidates.length,
    bundles,
    overflow,
    counts: { bundled, overflow: overflow.length, total },
  };
}
