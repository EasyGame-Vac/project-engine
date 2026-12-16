import {
  ALIGNMENT_MAP_SCHEMA_VERSION,
  type Alignment,
  type AlignmentMap,
  type AlignmentStaleReason,
  type AlignmentStatus,
  type Command,
} from '@project-engine/core';

/**
 * 承诺对账面板的纯函数：展示标签、映射 JSON 形状解析与 record_alignment 命令构造。
 *
 * 不重新判定对账状态、覆盖或过期：这些只来自 core 的 buildAlignment 投影。
 * 映射解析只检查 JSON 与顶层字段形状；长度、唯一性、目标归属、承诺一致性
 * 一律交给命令层（record_alignment）返回，页面不重复业务校验。
 */

/** 对账状态标签：未记录 / 当前 / 过期。 */
export const ALIGNMENT_STATUS_LABEL: Record<AlignmentStatus, string> = {
  missing: '未记录',
  current: '当前',
  stale: '过期',
};

/** 状态标签语气；只做展示映射，不参与状态判定。 */
export function alignmentStatusTone(status: AlignmentStatus): 'neutral' | 'ok' | 'warn' {
  if (status === 'current') return 'ok';
  if (status === 'stale') return 'warn';
  return 'neutral';
}

/** 过期原因标签；与 core 的 AlignmentStaleReason 一一对应。 */
export const ALIGNMENT_STALE_REASON_LABEL: Record<AlignmentStaleReason, string> = {
  promise_changed: '承诺已变更',
  goal_added: '有目标未映射',
  goal_removed: '引用的目标已不在版本内',
};

/** 过期原因的一行摘要；非过期返回 null。顺序沿用 core 的 staleReasons。 */
export function alignmentStaleSummary(alignment: Alignment): string | null {
  if (alignment.status !== 'stale') return null;
  if (alignment.staleReasons.length === 0) return '原因未知';
  return alignment.staleReasons
    .map((reason) => ALIGNMENT_STALE_REASON_LABEL[reason])
    .join('、');
}

/** 面板暂时无法对账的原因：没有交付文本或没有版本目标。 */
export type AlignmentBlockedReason = 'no_delivery' | 'no_goals' | 'no_delivery_no_goals';

export const ALIGNMENT_BLOCKED_TITLE: Record<AlignmentBlockedReason, string> = {
  no_delivery: '版本还没有交付文本',
  no_goals: '版本还没有目标',
  no_delivery_no_goals: '版本还没有交付文本与目标',
};

export const ALIGNMENT_BLOCKED_NEXT_STEP: Record<AlignmentBlockedReason, string> = {
  no_delivery: '下一步：在版本详情里补充交付文本（一句话）；对账承诺必须与它完全一致。',
  no_goals: '下一步：先在版本目标里添加目标，再复制上下文包。',
  no_delivery_no_goals: '下一步：先补充版本交付文本并添加版本目标，再复制上下文包。',
};

/**
 * 只读 alignment 投影判断空态：
 * delivery 来自 alignment.version，目标数来自 counts（mappedGoals + unmappedGoals），
 * 页面不重查 state，也不重新计算映射。
 */
export function alignmentBlockedReason(alignment: Alignment): AlignmentBlockedReason | null {
  const noDelivery = alignment.version.delivery.trim().length === 0;
  const noGoals = alignment.counts.mappedGoals + alignment.counts.unmappedGoals === 0;
  if (noDelivery && noGoals) return 'no_delivery_no_goals';
  if (noDelivery) return 'no_delivery';
  if (noGoals) return 'no_goals';
  return null;
}

export interface AlignmentMapParseResult {
  /** 形状通过时为完整映射；否则为 null，绝不拿半成品提交。 */
  map: AlignmentMap | null;
  /** 形状问题（JSON 语法 / 顶层字段类型）；非空时 map 为 null。 */
  issues: string[];
  /** 形状通过后的非阻塞提示，例如 versionId 与当前版本不一致。 */
  hints: string[];
}

/**
 * 解析粘贴的 alignment-map/v1。
 *
 * 与 CLI 的 parseAlignmentMapFile 同口径，只做 JSON 与顶层形状检查：
 * - schemaVersion 可省略，出现则必须是 alignment-map/v1；
 * - versionId 非空字符串、promise / reason 字符串、clauses 数组；
 * - supportGoals 可省略，出现必须是数组。
 * 子句元素、长度、唯一性、目标归属等语义仍由 record_alignment 命令层校验。
 */
export function parseAlignmentMapInput(
  text: string,
  currentVersionId?: string,
): AlignmentMapParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (caught) {
    return {
      map: null,
      issues: [`JSON 解析失败：${caught instanceof Error ? caught.message : String(caught)}`],
      hints: [],
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { map: null, issues: ['映射必须是 JSON 对象'], hints: [] };
  }

  const record = parsed as Record<string, unknown>;
  const issues: string[] = [];

  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== undefined && schemaVersion !== ALIGNMENT_MAP_SCHEMA_VERSION) {
    issues.push(`schemaVersion 必须是 ${ALIGNMENT_MAP_SCHEMA_VERSION}：${String(schemaVersion)}`);
  }
  const versionId = typeof record['versionId'] === 'string' ? record['versionId'].trim() : '';
  if (versionId.length === 0) issues.push('versionId 必须是非空字符串');
  const promise = record['promise'];
  if (typeof promise !== 'string') issues.push('promise 必须是字符串');
  const clauses = record['clauses'];
  if (!Array.isArray(clauses)) issues.push('clauses 必须是数组');
  const supportGoals = record['supportGoals'];
  if (supportGoals !== undefined && !Array.isArray(supportGoals)) {
    issues.push('supportGoals 出现时必须是数组');
  }
  const reason = record['reason'];
  if (typeof reason !== 'string') issues.push('reason 必须是字符串');

  if (issues.length > 0) return { map: null, issues, hints: [] };

  const hints: string[] = [];
  if (currentVersionId !== undefined && versionId !== currentVersionId) {
    hints.push(
      `versionId 与当前版本不一致（${versionId} ≠ ${currentVersionId}）：提交将记录到当前版本，命令层会校验承诺与目标归属。`,
    );
  }

  return {
    map: {
      ...(schemaVersion === undefined ? {} : { schemaVersion: ALIGNMENT_MAP_SCHEMA_VERSION }),
      versionId,
      promise: promise as string,
      clauses: clauses as AlignmentMap['clauses'],
      ...(supportGoals === undefined
        ? {}
        : { supportGoals: supportGoals as NonNullable<AlignmentMap['supportGoals']> }),
      reason: reason as string,
    },
    issues: [],
    hints,
  };
}

/**
 * 构造 record_alignment 命令。
 *
 * versionId 由页面显式传入当前版本：面板永远属于选中的版本，避免粘贴的映射
 * 悄悄写到另一个版本；承诺 / 目标归属等仍由命令层校验。
 */
export function alignmentRecordCommand(map: AlignmentMap, versionId: string): Command {
  return {
    type: 'record_alignment',
    versionId,
    promise: map.promise,
    clauses: map.clauses,
    ...(map.supportGoals === undefined ? {} : { supportGoals: map.supportGoals }),
    reason: map.reason,
  };
}
