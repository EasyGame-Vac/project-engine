import {
  DRAFT_CONTEXT_SCHEMA_VERSION,
  DomainError,
  checkVersionDraft,
  compileVersionDraftStructure,
  compileVersionDraftWiring,
  createSystemContext,
  parseVersionDraft,
  planMetaOfEvent,
  simulatePlan,
  versionDraftClauseCoverage,
  versionDraftPlanId,
  type Command,
  type DraftContext,
  type DraftContextTruncation,
  type ProjectState,
  type VersionDraft,
  type VersionDraftGap,
  type VersionDraftPhase,
} from '@project-engine/core';
import { ApiError } from '../lib/api';

/**
 * 版本草案面板的纯函数：
 *
 * - 解析文本、摘要缺口、预览两阶段命令数、生成 planId 与批量请求、错误文案。
 * - 页面只使用这些结果渲染与提交命令，不直接改 state。
 * - 缺口与命令数全部来自 core 的既有规则，不在这里重新判定。
 */

export const DRAFT_PHASE_LABEL: Record<VersionDraftPhase, string> = {
  structure: '结构',
  wiring: '接线',
};

// ---------------------------------------------------------------------------
// 解析
// ---------------------------------------------------------------------------

export interface DraftParseError {
  kind: 'empty' | 'json' | 'shape';
  /** 领域错误码；空文本 / JSON 语法错误没有 code。 */
  code: string | null;
  message: string;
}

export type DraftParseResult =
  | { ok: true; draft: VersionDraft }
  | { ok: false; error: DraftParseError };

/**
 * 文本 → 草案：只做 JSON 解析与 core 的结构校验。
 * 非领域异常继续抛出（fail fast），不把实现缺陷伪装成用户输入错误。
 */
export function parseDraftText(text: string): DraftParseResult {
  if (text.trim().length === 0) {
    return {
      ok: false,
      error: { kind: 'empty', code: null, message: '先粘贴或上传草案 JSON。' },
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (caught) {
    return {
      ok: false,
      error: {
        kind: 'json',
        code: null,
        message: `JSON 解析失败：${caught instanceof Error ? caught.message : String(caught)}`,
      },
    };
  }
  try {
    return { ok: true, draft: parseVersionDraft(parsed) };
  } catch (caught) {
    if (caught instanceof DomainError) {
      return {
        ok: false,
        error: { kind: 'shape', code: caught.code, message: caught.message },
      };
    }
    throw caught;
  }
}

// ---------------------------------------------------------------------------
// 缺口摘要
// ---------------------------------------------------------------------------

export interface DraftGapGroup {
  severity: 'blocking' | 'warning';
  label: string;
  gaps: VersionDraftGap[];
}

export interface DraftGapSummary {
  total: number;
  blocking: number;
  warning: number;
  /** 没有 blocking 才允许应用。 */
  canApply: boolean;
  firstBlocking: VersionDraftGap | null;
  /** 固定 blocking → warning；组内保持 core 的固定顺序。 */
  groups: DraftGapGroup[];
}

const GAP_GROUP_LABEL: Record<'blocking' | 'warning', string> = {
  blocking: '阻塞',
  warning: '提醒',
};

/** 只分组计数，不重排：输入顺序就是 core 的固定顺序（与 CLI 同源）。 */
export function summarizeDraftGaps(gaps: readonly VersionDraftGap[]): DraftGapSummary {
  const blockingGaps = gaps.filter((entry) => entry.severity === 'blocking');
  const warningGaps = gaps.filter((entry) => entry.severity === 'warning');
  return {
    total: gaps.length,
    blocking: blockingGaps.length,
    warning: warningGaps.length,
    canApply: blockingGaps.length === 0,
    firstBlocking: blockingGaps[0] ?? null,
    groups: [
      { severity: 'blocking', label: GAP_GROUP_LABEL.blocking, gaps: blockingGaps },
      { severity: 'warning', label: GAP_GROUP_LABEL.warning, gaps: warningGaps },
    ],
  };
}

/** serves 覆盖摘要：只展示声明对当前子句集的映射，不把声明当成覆盖证明。 */
export interface DraftClauseCoverageView {
  /** 已服务子句数。 */
  served: number;
  /** 当前子句总数：有对账用对账子句，否则 delivery 单子句。 */
  total: number;
  /** 没有任何目标声明服务的子句 key。 */
  unserved: string[];
  /** serves 声明但不存在的子句 key。 */
  unknown: string[];
  /** 没有声明 serves 的目标 key。 */
  goalsWithoutClause: string[];
  /** 固定摘要文案：「已服务子句 x/y」。 */
  label: string;
}

export function draftClauseCoverage(
  state: ProjectState,
  draft: VersionDraft,
): DraftClauseCoverageView {
  const coverage = versionDraftClauseCoverage(state, draft);
  const served = coverage.served.length;
  const total = coverage.clauses.length;
  return {
    served,
    total,
    unserved: coverage.unserved,
    unknown: coverage.unknown,
    goalsWithoutClause: coverage.goalsWithoutClause,
    label: `已服务子句 ${served}/${total}`,
  };
}

export interface DraftSummary extends DraftGapSummary {
  coverage: DraftClauseCoverageView;
  base: DraftBaseView;
}

/**
 * 草案基线视图：只提醒草案是对着哪个 revision 写的，不是冲突检测。
 * 并发写入仍由 apply 的 expectedRevision 保证。
 */
export interface DraftBaseView {
  /** 草案声明的基线；旧草案没有该字段时为 null。 */
  draft: number | null;
  /** 当前项目 revision。 */
  current: number;
  /** 有基线且与当前不一致。 */
  stale: boolean;
  /** 固定文案：未声明 / 一致 / 已过期。 */
  label: string;
}

export function draftBaseView(state: ProjectState, draft: VersionDraft): DraftBaseView {
  const base = draft.baseRevision ?? null;
  const current = state.project.revision;
  const stale = base !== null && base !== current;
  return {
    draft: base,
    current,
    stale,
    label:
      base === null
        ? '草案未声明基线'
        : stale
          ? `基线 r${base} 已过期（当前 r${current}）`
          : `基线 r${base} 与当前一致`,
  };
}

export function summarizeDraft(state: ProjectState, draft: VersionDraft): DraftSummary {
  return {
    ...summarizeDraftGaps(checkVersionDraft(state, draft)),
    coverage: draftClauseCoverage(state, draft),
    base: draftBaseView(state, draft),
  };
}

// ---------------------------------------------------------------------------
// planId 与阶段状态
// ---------------------------------------------------------------------------

/** 固定 planId：draft:<draftId>:<phase>，与 CLI / core 完全一致。 */
export function draftPlanId(
  draft: Pick<VersionDraft, 'draftId'>,
  phase: VersionDraftPhase,
): string {
  return versionDraftPlanId(draft, phase);
}

/** 从事件里读阶段是否已落地；不写 state、不产生事件。 */
export function draftPhaseApplied(
  state: ProjectState,
  draft: Pick<VersionDraft, 'draftId'>,
): Record<VersionDraftPhase, boolean> {
  const applied = (phase: VersionDraftPhase): boolean =>
    state.events.some((event) => planMetaOfEvent(event)?.id === draftPlanId(draft, phase));
  return { structure: applied('structure'), wiring: applied('wiring') };
}

// ---------------------------------------------------------------------------
// 两阶段命令数
// ---------------------------------------------------------------------------

export interface DraftPhaseView {
  phase: VersionDraftPhase;
  planId: string;
  /** null 表示无法编译：不能把失败显示成 0 条命令。 */
  commands: number | null;
  error: string | null;
  applied: boolean;
}

export interface DraftPhasePreview {
  structure: DraftPhaseView;
  wiring: DraftPhaseView;
  /** 两阶段合计；任一阶段无法计算时为 null。 */
  total: number | null;
}

function errorText(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}

/**
 * 结构阶段按当前状态编译；接线阶段在结构预演后的状态上编译，
 * 与 CLI `draft apply --dry-run` 的口径一致。编译失败只记录 error，不猜数字。
 */
export function previewDraftPhases(state: ProjectState, draft: VersionDraft): DraftPhasePreview {
  const applied = draftPhaseApplied(state, draft);
  let structureCommands: Command[] | null = null;
  let structureError: string | null = null;
  try {
    structureCommands = compileVersionDraftStructure(state, draft);
  } catch (caught) {
    // 只有领域拒绝是可预期的草案问题；其它异常继续抛出，不掩盖实现缺陷。
    if (!(caught instanceof DomainError)) throw caught;
    structureError = errorText(caught);
  }

  let wiringState = state;
  let wiringError: string | null =
    structureError === null ? null : '结构阶段无法编译，接线命令数不可计算';
  if (structureError === null && structureCommands !== null && structureCommands.length > 0) {
    try {
      const simulation = simulatePlan(
        state,
        structureCommands,
        createSystemContext({ actor: { id: 'web-draft-preview', type: 'agent' } }),
      );
      if (simulation.ok) {
        wiringState = simulation.state;
      } else {
        const failure = simulation.failure;
        wiringError =
          failure === null
            ? '结构预演失败：没有失败详情'
            : `结构预演失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`;
      }
    } catch (caught) {
      if (!(caught instanceof DomainError)) throw caught;
      wiringError = errorText(caught);
    }
  }

  let wiringCommands: Command[] | null = null;
  if (wiringError === null) {
    try {
      wiringCommands = compileVersionDraftWiring(wiringState, draft);
    } catch (caught) {
      if (!(caught instanceof DomainError)) throw caught;
      wiringError = errorText(caught);
    }
  }

  const structure: DraftPhaseView = {
    phase: 'structure',
    planId: draftPlanId(draft, 'structure'),
    commands: structureCommands?.length ?? null,
    error: structureError,
    applied: applied.structure,
  };
  const wiring: DraftPhaseView = {
    phase: 'wiring',
    planId: draftPlanId(draft, 'wiring'),
    commands: wiringCommands?.length ?? null,
    error: wiringError,
    applied: applied.wiring,
  };
  return {
    structure,
    wiring,
    total:
      structure.commands !== null && wiring.commands !== null
        ? structure.commands + wiring.commands
        : null,
  };
}

/** 单一阶段的实际命令：结构直接编译；接线必须基于结构落地后的最新状态。 */
export function compileDraftPhase(
  state: ProjectState,
  draft: VersionDraft,
  phase: VersionDraftPhase,
): Command[] {
  return phase === 'structure'
    ? compileVersionDraftStructure(state, draft)
    : compileVersionDraftWiring(state, draft);
}

// ---------------------------------------------------------------------------
// 批量请求
// ---------------------------------------------------------------------------

/**
 * 批量请求体：与 CLI 的 commandBatch 请求同形。
 *
 * planId / reason 服务端 schema 已支持；Web 的 api.commandBatch 参数类型暂未声明，
 * 但结构类型按变量传入时允许携带额外字段，因此无需改动 API 客户端。
 */
export interface DraftBatchRequest {
  commands: Command[];
  expectedRevision: number;
  planId: string;
  reason: string;
}

export function draftBatchRequest(
  draft: Pick<VersionDraft, 'draftId'>,
  phase: VersionDraftPhase,
  commands: readonly Command[],
  expectedRevision: number,
): DraftBatchRequest {
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error(`expectedRevision 必须是非负整数：${expectedRevision}`);
  }
  if (commands.length === 0) {
    throw new Error('没有待提交的命令');
  }
  return {
    commands: [...commands],
    expectedRevision,
    planId: draftPlanId(draft, phase),
    reason: `草案 ${draft.draftId} ${DRAFT_PHASE_LABEL[phase]}落地`,
  };
}

// ---------------------------------------------------------------------------
// 应用门禁（重复点击保护）
// ---------------------------------------------------------------------------

export interface DraftApplyGate {
  writable: boolean;
  busy: boolean;
  blocking: number;
  structureCommands: number | null;
  wiringCommands: number | null;
  structureApplied: boolean;
  wiringApplied: boolean;
}

/** 返回不可应用的原因；null 表示可以应用。busy 优先，避免重复提交。 */
export function draftApplyBlockedReason(gate: DraftApplyGate): string | null {
  if (!gate.writable) return '只读：当前账号没有写入权限';
  if (gate.busy) return '应用进行中：按钮已锁定，避免重复提交';
  if (gate.blocking > 0) return `存在 ${gate.blocking} 条 blocking 缺口，修复后才能应用`;
  if (gate.wiringApplied) return '该草案已全部落地，不能重复应用';
  if (gate.structureCommands === null || gate.wiringCommands === null) {
    return '阶段命令数无法计算，先修复草案或当前状态';
  }
  if (gate.structureCommands === 0 && gate.wiringCommands === 0) {
    return gate.structureApplied ? '没有待落地命令' : '没有待落地命令：草案与当前状态一致';
  }
  return null;
}

export function draftCanApply(gate: DraftApplyGate): boolean {
  return draftApplyBlockedReason(gate) === null;
}

// ---------------------------------------------------------------------------
// 失败文案
// ---------------------------------------------------------------------------

export interface DraftFailureView {
  phase: VersionDraftPhase;
  title: string;
  /** 服务端 / 领域错误码；普通异常为 ERROR，未知值为 UNKNOWN。 */
  code: string;
  reason: string;
  commandIndex: number | null;
  commandType: string | null;
  /** 本次调用中已确认落地的阶段。 */
  landed: VersionDraftPhase[];
  pending: VersionDraftPhase[];
  /** 给用户看的一句话：第二批失败时明确第一批已落地。 */
  landedNote: string;
}

function errorParts(caught: unknown): { code: string; reason: string; details: unknown } {
  if (caught instanceof ApiError) {
    return { code: caught.code, reason: caught.message, details: caught.details };
  }
  if (caught instanceof DomainError) {
    return { code: caught.code, reason: caught.message, details: caught.details };
  }
  if (caught instanceof Error) {
    return { code: 'ERROR', reason: caught.message, details: undefined };
  }
  return { code: 'UNKNOWN', reason: String(caught), details: undefined };
}

/** 失败视图：保留服务端 code 与原因，绝不生成成功文案。 */
export function draftFailureView(
  caught: unknown,
  phase: VersionDraftPhase,
  landed: readonly VersionDraftPhase[],
): DraftFailureView {
  const parts = errorParts(caught);
  const details =
    typeof parts.details === 'object' && parts.details !== null
      ? (parts.details as Record<string, unknown>)
      : {};
  const commandIndex =
    typeof details['commandIndex'] === 'number' ? details['commandIndex'] : null;
  const commandType =
    typeof details['commandType'] === 'string' ? details['commandType'] : null;
  const landedList = [...landed];
  const pending: VersionDraftPhase[] = phase === 'structure' ? ['structure', 'wiring'] : ['wiring'];
  const landedText =
    landedList.length === 0
      ? '尚未落地任何阶段'
      : `已落地阶段：${landedList.map((entry) => DRAFT_PHASE_LABEL[entry]).join('、')}`;
  const landedNote =
    landedList.length === 0
      ? '草案没有部分落地，可修复后重新应用。'
      : phase === 'wiring'
        ? `${landedText}；接线失败不会回滚结构阶段，修复后重新应用只会补缺失部分。`
        : `${landedText}。`;
  return {
    phase,
    title: `${DRAFT_PHASE_LABEL[phase]}阶段失败`,
    code: parts.code,
    reason: parts.reason,
    commandIndex,
    commandType,
    landed: landedList,
    pending,
    landedNote,
  };
}

// ---------------------------------------------------------------------------
// AI 拆解上下文 draft-context/v1
// ---------------------------------------------------------------------------

export interface DraftContextParseError {
  kind: 'empty' | 'json' | 'shape';
  message: string;
}

export type DraftContextParseResult =
  | { ok: true; context: DraftContext }
  | { ok: false; error: DraftContextParseError };

function contextRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

/**
 * 文本 → 拆解上下文：JSON 解析 + 最小形状校验。
 * 只校验页面要读的字段；领域语义仍由 core 的 buildDraftContext 负责。
 */
export function parseDraftContextText(text: string): DraftContextParseResult {
  if (text.trim().length === 0) {
    return { ok: false, error: { kind: 'empty', message: '先粘贴 rdhub draft context 的 JSON。' } };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (caught) {
    return {
      ok: false,
      error: {
        kind: 'json',
        message: `JSON 解析失败：${caught instanceof Error ? caught.message : String(caught)}`,
      },
    };
  }
  try {
    const record = contextRecord(parsed, '上下文');
    if (record['schemaVersion'] !== DRAFT_CONTEXT_SCHEMA_VERSION) {
      throw new Error(
        `schemaVersion 必须是 ${DRAFT_CONTEXT_SCHEMA_VERSION}：${String(record['schemaVersion'])}`,
      );
    }
    const version = contextRecord(record['version'], 'version');
    if (typeof version['id'] !== 'string' || version['id'].length === 0) {
      throw new Error('version.id 必须是非空字符串');
    }
    if (typeof version['name'] !== 'string' || typeof version['delivery'] !== 'string') {
      throw new Error('version.name / version.delivery 必须是字符串');
    }
    const expectation = record['expectation'];
    if (expectation !== null && typeof expectation !== 'string') {
      throw new Error('expectation 必须是字符串或 null');
    }
    if (
      !Number.isInteger(record['baseRevision']) ||
      (record['baseRevision'] as number) < 0
    ) {
      throw new Error('baseRevision 必须是非负整数');
    }
    for (const field of ['clauses', 'versionQa', 'memory', 'inquiries', 'items', 'rules']) {
      if (!Array.isArray(record[field])) throw new Error(`${field} 必须是数组`);
    }
    for (const field of ['tree', 'skeleton', 'outputContract', 'truncation']) {
      contextRecord(record[field], field);
    }
    return { ok: true, context: parsed as DraftContext };
  } catch (caught) {
    return {
      ok: false,
      error: {
        kind: 'shape',
        message: caught instanceof Error ? caught.message : String(caught),
      },
    };
  }
}

export interface DraftContextClauseView {
  key: string;
  text: string;
  source: 'alignment' | 'delivery';
  covered: boolean;
  explained: boolean;
  resolution: string | null;
}

/** 上下文卡片的标准视图：页面只渲染这里，不自己拼装字段。 */
export interface DraftContextView {
  versionId: string;
  versionName: string;
  delivery: string;
  expectation: string | null;
  clauseSource: 'alignment' | 'delivery';
  clauseCount: number;
  clauses: DraftContextClauseView[];
  baseRevision: number;
  itemCount: number;
  memoryCount: number;
  inquiryCount: number;
  qaCount: number;
  tree: { goals: number; systems: number; items: number };
  /** 被截断或到达上游上限的节；空数组表示没有提示。 */
  truncationLabels: string[];
  rules: readonly string[];
}

const TRUNCATION_LABEL: Record<keyof DraftContext['truncation'], string> = {
  clauses: '子句',
  items: '事项',
  memory: '记忆',
  inquiries: '问询',
  decisions: '范围决定',
  versionQa: '版本 Q&A',
  requirements: '论证',
};

function truncationLabel(
  name: keyof DraftContext['truncation'],
  entry: DraftContextTruncation,
): string | null {
  const label = TRUNCATION_LABEL[name];
  if (entry.truncated) return `${label} ${entry.kept}/${entry.total}`;
  if (entry.sourceCapped) return `${label} 已达上游上限（${entry.total}）`;
  return null;
}

export function draftContextView(context: DraftContext): DraftContextView {
  const clauses: DraftContextClauseView[] = context.clauses.map((clause) => ({
    key: clause.key,
    text: clause.text,
    source: 'source' in clause ? clause.source : 'alignment',
    covered: clause.covered,
    explained: clause.explained,
    resolution: clause.decision?.resolution ?? clause.invalidDecision?.resolution ?? null,
  }));
  const truncationLabels = (
    Object.keys(TRUNCATION_LABEL) as Array<keyof DraftContext['truncation']>
  )
    .map((name) => truncationLabel(name, context.truncation[name]))
    .filter((entry): entry is string => entry !== null);
  return {
    versionId: context.version.id,
    versionName: context.version.name,
    delivery: context.version.delivery,
    expectation: context.expectation,
    clauseSource: clauses[0]?.source ?? 'delivery',
    clauseCount: clauses.length,
    clauses,
    baseRevision: context.baseRevision,
    itemCount: context.items.length,
    memoryCount: context.memory.length,
    inquiryCount: context.inquiries.length,
    qaCount: context.versionQa.length,
    tree: {
      goals: context.tree.goals.length,
      systems: context.tree.systems.length,
      items: context.tree.items.length,
    },
    truncationLabels,
    rules: context.rules,
  };
}

/** 复制用：完整上下文 JSON（与 CLI --json 同形）。 */
export function draftContextText(context: DraftContext): string {
  return `${JSON.stringify(context, null, 2)}\n`;
}

/** 填入用：合法 VersionDraft 信封 + 空数组，交给现有解析器继续编辑。 */
export function draftContextSkeletonText(context: DraftContext): string {
  return `${JSON.stringify(context.skeleton, null, 2)}\n`;
}
