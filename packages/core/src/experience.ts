/**
 * 体验协议 experience/v1：版本体验观察的只读上下文、草案与唯一写入路径。
 *
 * 原则：
 * - 观察只来自 experience.recorded 事件，不复制到实体表，也不改版本字段或状态；
 * - experience-context/v1 是只读投影：版本交付 / 预期复用 alignment-packet/v1，
 *   已有观察按 scenarioKey 取最新一条，未答问询复用同一投影，提示按固定 code 顺序派生；
 * - experience-draft/v1 只做结构校验，并只编译白名单命令 record_experience；
 * - 草案全部包进既有提案门禁（buildRecordProposalCommand），批准并应用后才落事实；
 * - generatedAt 由调用方注入，不读系统时钟，同一 revision 输出稳定。
 */
import {
  buildAlignmentPacket,
  type AlignmentPacketInquiry,
} from './alignment.js';
import type { Command } from './commands.js';
import { DomainError } from './errors.js';
import type { PlanCheckFinding } from './plan.js';
import { PROPOSAL_COMMAND_LIMIT, buildRecordProposalCommand } from './proposal.js';
import type { CommandContext } from './runtime.js';
import type {
  ActorType,
  DomainEvent,
  ExperienceOutcome,
  LifecycleStatus,
  ProjectState,
  ProposalDiffSummary,
  VersionRecord,
} from './types.js';

/** 体验上下文协议版本；字段一旦发布就向后兼容，只能新增。 */
export const EXPERIENCE_CONTEXT_SCHEMA_VERSION = 'experience-context/v1' as const;

/** 体验草案协议版本。 */
export const EXPERIENCE_DRAFT_SCHEMA_VERSION = 'experience-draft/v1' as const;

/** experience.recorded 事件类型；与 DomainEventType 保持一致。 */
export const EXPERIENCE_RECORDED_EVENT_TYPE = 'experience.recorded' as const;

/** 合法 outcome；顺序即展示顺序。 */
export const EXPERIENCE_OUTCOMES: readonly ExperienceOutcome[] = ['pass', 'fail', 'unknown'];

/** 单份草案最多多少条观察：与 record_proposal 内嵌命令上限一致。 */
export const EXPERIENCE_OBSERVATION_LIMIT = PROPOSAL_COMMAND_LIMIT;

/** 场景键去空白后的长度上限。 */
export const EXPERIENCE_SCENARIO_KEY_MAX_LENGTH = 64;

/** 场景键允许的字符：字母、数字、点、下划线、连字符。 */
export const EXPERIENCE_SCENARIO_KEY_PATTERN = /^[A-Za-z0-9._-]+$/;

/** 标题去空白后的长度上限。 */
export const EXPERIENCE_TITLE_MAX_LENGTH = 200;

/** 版本引用（id 或名称）去空白后的长度上限；与实体名称上限一致。 */
export const EXPERIENCE_VERSION_REF_MAX_LENGTH = 200;

/** 预期去空白后的长度上限。 */
export const EXPERIENCE_EXPECTATION_MAX_LENGTH = 2000;

/** 说明去空白后的长度上限。 */
export const EXPERIENCE_DESCRIPTION_MAX_LENGTH = 2000;

/** 观察原因去空白后的长度上限；与 record_experience 的 reason 校验一致。 */
export const EXPERIENCE_REASON_MAX_LENGTH = 2000;

/** 提案 reason 上限；与 record_proposal 的 reason 校验一致。 */
export const EXPERIENCE_PROPOSAL_REASON_LIMIT = 500;

/** 提案 intent 上限；与 record_proposal 的 intent 校验一致。 */
export const EXPERIENCE_INTENT_MAX_LENGTH = 2000;

/** proposalId / planId 长度上限；与 proposal.ts 同口径。 */
export const EXPERIENCE_PROPOSAL_ID_LIMIT = 128;

/** 场景键是否合法：去空白后 1–64 且只含字母、数字、`.`、`_`、`-`。 */
export function isExperienceScenarioKey(value: string): boolean {
  const key = value.trim();
  return (
    key.length > 0 &&
    key.length <= EXPERIENCE_SCENARIO_KEY_MAX_LENGTH &&
    EXPERIENCE_SCENARIO_KEY_PATTERN.test(key)
  );
}

/** outcome 是否是枚举值；用于命令层与投影统一收口。 */
export function isExperienceOutcome(value: unknown): value is ExperienceOutcome {
  return EXPERIENCE_OUTCOMES.includes(value as ExperienceOutcome);
}

/** 固定排序：按 UTF-16 码元比较，不受运行环境 locale 影响。 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function invalid(message: string, details: Record<string, unknown> = {}): DomainError {
  return new DomainError('INVALID_ARGUMENT', message, details);
}

// ---------------------------------------------------------------------------
// experience-context/v1：只读投影
// ---------------------------------------------------------------------------

/** 版本上下文：交付与预期来自 alignment-packet/v1，状态来自当前版本记录。 */
export interface ExperienceContextVersion {
  id: string;
  name: string;
  status: LifecycleStatus;
  delivery: string;
  expectation: string | null;
}

/**
 * 一个场景的最新观察：来自最近一条 experience.recorded。
 * 同一 scenarioKey 的历史观察不在这里重复，事件流仍是唯一事实来源。
 */
export interface ExperienceObservation {
  experienceId: string | null;
  scenarioKey: string;
  title: string;
  expectation: string;
  description: string;
  outcome: ExperienceOutcome;
  reason: string | null;
  eventId: string;
  projectRevision: number;
  recordedAt: string;
  actorId: string;
  actorType: ActorType;
}

/** 最新观察按 outcome 的计数。 */
export interface ExperienceOutcomeCounts {
  pass: number;
  fail: number;
  unknown: number;
}

/**
 * 提示 code 的固定顺序；hints 数组按这个顺序输出。
 *
 * 五个 code 全部来自当前版本的事实（最新观察 / 未答问询 / 版本变更）。
 * 新增 code 只能追加到末尾，保证同一 revision 的既有顺序不变。
 */
export const EXPERIENCE_HINT_CODES = [
  'never_experienced',
  'failed_experience',
  'unknown_experience',
  'stale_experience',
  'open_inquiry',
] as const;

export type ExperienceHintCode = (typeof EXPERIENCE_HINT_CODES)[number];

/** 提示严重度只是注意力排序，不参与任何门禁。 */
export type ExperienceHintSeverity = 'warning' | 'info';

/** 每个 code 固定的关闭方式；不在提示里生成自由文本，保证可复现。 */
export const EXPERIENCE_HINT_CLOSE_HINTS: Readonly<Record<ExperienceHintCode, string>> = {
  never_experienced:
    '至少记录一次真实体验：rdhub experience propose --from <文件>；没有验证就写 unknown，不要假设通过。',
  failed_experience: '复现失败场景并修复；修复后用同一 scenarioKey 重新记录观察。',
  unknown_experience: '补做验证或缩小场景，直到能给出 pass / fail；不要用 pass 代替 unknown。',
  stale_experience: '版本交付或预期已变化：按当前版本重新体验并记录；旧观察只代表过去。',
  open_inquiry: '先回答未决问题：rdhub inquiry answer <id>；新问题写进草案或问询记录。',
};

/**
 * 一条启发式提示：heuristic 恒为 true。
 *
 * 这是确定性的注意力信号，不是体验结论；不改变任何状态，也不进入任何门禁或提案校验。
 */
export interface ExperienceContextHint {
  code: ExperienceHintCode;
  severity: ExperienceHintSeverity;
  heuristic: true;
  /** 人读说明：命中了什么。 */
  message: string;
  /** 关闭方式：建议动作，不是自动执行。 */
  closeHint: string;
  /** 相关稳定 id，去重后固定排序。 */
  refs: string[];
}

function hintOf(
  code: ExperienceHintCode,
  severity: ExperienceHintSeverity,
  message: string,
  refs: readonly string[] = [],
): ExperienceContextHint {
  return {
    code,
    severity,
    heuristic: true,
    message,
    closeHint: EXPERIENCE_HINT_CLOSE_HINTS[code],
    refs: [...new Set(refs)].sort(compareText),
  };
}

/** 草案输出合同：给 Agent 的固定协议说明与命令顺序。 */
export interface ExperienceDraftContract {
  schemaVersion: typeof EXPERIENCE_DRAFT_SCHEMA_VERSION;
  command: 'record_experience';
  outcomes: readonly ExperienceOutcome[];
  limits: {
    observations: number;
    scenarioKey: number;
    title: number;
    expectation: number;
    description: number;
    reason: number;
    intent: number;
  };
  version: string;
  observation: string;
  check: string;
  propose: string;
  approve: string;
  apply: string;
  readBack: string;
}

/** 边界声明：上下文只读，草案只编译白名单命令。 */
export interface ExperienceContextBoundary {
  readOnly: true;
  /** 上下文本身不写任何东西。 */
  writes: readonly [];
  clock: string;
  facts: string;
  hints: string;
  draft: string;
  apply: string;
}

/** experience-context/v1 固定输出。 */
export interface ExperienceContext {
  schemaVersion: typeof EXPERIENCE_CONTEXT_SCHEMA_VERSION;
  generatedAt: string;
  projectId: string;
  /** 生成上下文时的项目 revision；上下文本身不推进它。 */
  baseRevision: number;
  version: ExperienceContextVersion;
  /** 每个 scenarioKey 只保留最新一条观察，按 scenarioKey 升序。 */
  observations: ExperienceObservation[];
  counts: ExperienceOutcomeCounts;
  inquiries: AlignmentPacketInquiry[];
  /** 启发式提示：固定 code 顺序，每条 heuristic: true；不是体验结论，不阻断提案。 */
  hints: ExperienceContextHint[];
  draft: ExperienceDraftContract;
  boundary: ExperienceContextBoundary;
}

export interface BuildExperienceContextOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
}

function draftContractOf(): ExperienceDraftContract {
  return {
    schemaVersion: EXPERIENCE_DRAFT_SCHEMA_VERSION,
    command: 'record_experience',
    outcomes: [...EXPERIENCE_OUTCOMES],
    limits: {
      observations: EXPERIENCE_OBSERVATION_LIMIT,
      scenarioKey: EXPERIENCE_SCENARIO_KEY_MAX_LENGTH,
      title: EXPERIENCE_TITLE_MAX_LENGTH,
      expectation: EXPERIENCE_EXPECTATION_MAX_LENGTH,
      description: EXPERIENCE_DESCRIPTION_MAX_LENGTH,
      reason: EXPERIENCE_PROPOSAL_REASON_LIMIT,
      intent: EXPERIENCE_INTENT_MAX_LENGTH,
    },
    version: 'version：版本 id 或唯一名称。',
    observation:
      'observations[]：scenarioKey 唯一，outcome 为 pass / fail / unknown，字段去空白后不得超过上限。',
    check: 'rdhub experience propose --from <文件> --dry-run：解析草案、校验引用并预演；不落库。',
    propose: 'rdhub experience propose --from <文件>：只记录一条 record_proposal（plan.proposed）。',
    approve: 'rdhub plan approve <提案 id>：只写 plan.approved，不执行草案命令。',
    apply: 'rdhub plan apply <提案 id>：整批原子应用草案命令。',
    readBack: 'rdhub experience <版本>：应用后读回每个场景的最新观察。',
  };
}

function boundaryOf(): ExperienceContextBoundary {
  return {
    readOnly: true,
    writes: [],
    clock: 'generatedAt 由调用方注入；不读系统时钟、不发网络请求。',
    facts:
      '版本交付 / 预期与未答问询来自 alignment-packet/v1，观察只来自 experience.recorded 事件；本包不重算规则。',
    hints:
      '启发式提示：从最新观察 / 未答问询 / 版本变更派生；不是体验结论，不进入门禁，也不改变任何状态。',
    draft:
      '草案只校验结构与长度，并只编译 record_experience；版本存在性 / 状态由命令层预演校验。',
    apply:
      'experience propose 只写提案；批准与应用是独立步骤，应用前不出现任何 experience.recorded。',
  };
}

function nonEmptyText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length === 0 ? null : text;
}

interface ParsedObservation {
  observation: ExperienceObservation;
  index: number;
}

/**
 * 解析单条 experience.recorded。
 * 关键字段缺失或非法时返回 null，整条跳过，不伪造默认值。
 */
function observationOfEvent(event: DomainEvent, versionId: string): ExperienceObservation | null {
  if (event.type !== EXPERIENCE_RECORDED_EVENT_TYPE) return null;
  const payload = event.payload ?? {};
  if (nonEmptyText(payload['versionId']) !== versionId) return null;
  const scenarioKey = nonEmptyText(payload['scenarioKey']);
  const title = nonEmptyText(payload['title']);
  const expectation = nonEmptyText(payload['expectation']);
  const description = nonEmptyText(payload['description']);
  const outcome = payload['outcome'];
  if (
    scenarioKey === null ||
    title === null ||
    expectation === null ||
    description === null ||
    !isExperienceOutcome(outcome)
  ) {
    return null;
  }
  return {
    experienceId: nonEmptyText(payload['experienceId']),
    scenarioKey,
    title,
    expectation,
    description,
    outcome,
    reason: nonEmptyText(payload['reason']),
    eventId: event.eventId,
    projectRevision: event.projectRevision,
    recordedAt: event.occurredAt,
    actorId: event.actorId,
    actorType: event.actorType,
  };
}

/**
 * 每个 scenarioKey 的最新观察：按 revision 取最大，同 revision 取事件流里靠后的。
 * 只读事件流，固定按 scenarioKey 升序输出。
 */
function latestObservations(state: ProjectState, versionId: string): ExperienceObservation[] {
  const events = Array.isArray(state.events) ? state.events : [];
  const latest = new Map<string, ParsedObservation>();
  events.forEach((event, index) => {
    if (event.projectId !== state.project.id) return;
    const observation = observationOfEvent(event, versionId);
    if (observation === null) return;
    const current = latest.get(observation.scenarioKey);
    if (
      current === undefined ||
      observation.projectRevision > current.observation.projectRevision ||
      (observation.projectRevision === current.observation.projectRevision && index > current.index)
    ) {
      latest.set(observation.scenarioKey, { observation, index });
    }
  });
  return [...latest.values()]
    .map((entry) => entry.observation)
    .sort((left, right) => compareText(left.scenarioKey, right.scenarioKey));
}

function countsOf(observations: readonly ExperienceObservation[]): ExperienceOutcomeCounts {
  const counts: ExperienceOutcomeCounts = { pass: 0, fail: 0, unknown: 0 };
  for (const observation of observations) counts[observation.outcome] += 1;
  return counts;
}

/**
 * 版本交付 / 预期的最近变更 revision；没有变更时返回 null。
 *
 * 只读事件流：交付文本（version.updated）与预期（version.expectation_changed）
 * 都是版本意图的事实来源；早于该 revision 的观察可能已不再对应当前意图。
 */
function versionAnchorRevision(state: ProjectState, versionId: string): number | null {
  let anchor: number | null = null;
  for (const event of state.events) {
    if (event.projectId !== state.project.id || event.nodeId !== versionId) continue;
    if (event.type !== 'version.updated' && event.type !== 'version.expectation_changed') continue;
    if (anchor === null || event.projectRevision > anchor) anchor = event.projectRevision;
  }
  return anchor;
}

interface BuildExperienceHintsInput {
  state: ProjectState;
  versionId: string;
  observations: readonly ExperienceObservation[];
  inquiries: readonly AlignmentPacketInquiry[];
}

/**
 * 汇总当前版本的事实为固定 code 顺序的启发式提示，不新增判定。
 *
 * 每条都 heuristic: true 并带 closeHint；不改变任何状态，也不进入门禁或提案校验。
 */
function buildExperienceHints(input: BuildExperienceHintsInput): ExperienceContextHint[] {
  const hints = new Map<ExperienceHintCode, ExperienceContextHint>();
  const push = (hint: ExperienceContextHint): void => {
    hints.set(hint.code, hint);
  };

  if (input.observations.length === 0) {
    push(
      hintOf('never_experienced', 'info', '版本还没有任何体验观察。', [input.versionId]),
    );
  }

  const failed = input.observations.filter((observation) => observation.outcome === 'fail');
  if (failed.length > 0) {
    push(
      hintOf(
        'failed_experience',
        'warning',
        failed.length === 1
          ? `场景 ${failed[0]!.scenarioKey} 的最新观察是 fail。`
          : `${failed.length} 个场景的最新观察是 fail，例如 ${failed[0]!.scenarioKey}。`,
        failed.map((observation) => observation.scenarioKey),
      ),
    );
  }

  const unknown = input.observations.filter((observation) => observation.outcome === 'unknown');
  if (unknown.length > 0) {
    push(
      hintOf(
        'unknown_experience',
        'info',
        unknown.length === 1
          ? `场景 ${unknown[0]!.scenarioKey} 的最新观察是 unknown，不能当作通过。`
          : `${unknown.length} 个场景的最新观察是 unknown，不能当作通过。`,
        unknown.map((observation) => observation.scenarioKey),
      ),
    );
  }

  const anchor = versionAnchorRevision(input.state, input.versionId);
  if (anchor !== null) {
    const stale = input.observations.filter(
      (observation) => observation.projectRevision < anchor,
    );
    if (stale.length > 0) {
      push(
        hintOf(
          'stale_experience',
          'warning',
          `${stale.length} 条最新观察早于版本最近一次交付 / 预期变更（r${anchor}），可能已过期。`,
          stale.map((observation) => observation.scenarioKey),
        ),
      );
    }
  }

  if (input.inquiries.length > 0) {
    const blocking = input.inquiries.some((inquiry) => inquiry.blocking);
    push(
      hintOf(
        'open_inquiry',
        blocking ? 'warning' : 'info',
        `还有 ${input.inquiries.length} 条未回答问询${blocking ? '（含阻塞问询）' : ''}。`,
        input.inquiries.map((inquiry) => inquiry.id),
      ),
    );
  }

  return EXPERIENCE_HINT_CODES.flatMap((code) => {
    const hint = hints.get(code);
    return hint === undefined ? [] : [hint];
  });
}

/**
 * 构建 experience-context/v1。
 *
 * 纯函数、只读：同一 state / generatedAt 输出完全一致。
 * 版本解析失败（不存在、已删除、重名）由 alignment-packet/v1 直接抛 DomainError，不猜版本。
 */
export function buildExperienceContext(
  state: ProjectState,
  versionRef: string,
  options: BuildExperienceContextOptions,
): ExperienceContext {
  const packet = buildAlignmentPacket(state, versionRef, { generatedAt: options.generatedAt });
  const version = state.versions[packet.version.id];
  if (version === undefined) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${packet.version.id}`, {
      versionId: packet.version.id,
    });
  }
  const observations = latestObservations(state, version.id);
  return {
    schemaVersion: EXPERIENCE_CONTEXT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    baseRevision: state.project.revision,
    version: {
      id: version.id,
      name: version.name,
      status: version.status,
      delivery: packet.version.delivery,
      expectation: packet.version.expectation,
    },
    observations,
    counts: countsOf(observations),
    inquiries: packet.inquiries.map((inquiry) => ({
      ...inquiry,
      options: inquiry.options.map((option) => ({ ...option })),
    })),
    hints: buildExperienceHints({
      state,
      versionId: version.id,
      observations,
      inquiries: packet.inquiries,
    }),
    draft: draftContractOf(),
    boundary: boundaryOf(),
  };
}

// ---------------------------------------------------------------------------
// experience-draft/v1：结构校验 + 命令映射
// ---------------------------------------------------------------------------

/** 草案里的一条观察：字段与 record_experience 同名同义。 */
export interface ExperienceObservationDraft {
  scenarioKey: string;
  title: string;
  expectation: string;
  description: string;
  outcome: ExperienceOutcome;
}

/** 草案信封 + 观察列表；只描述要提交什么，不描述领域规则。 */
export interface ExperienceDraft {
  schemaVersion: typeof EXPERIENCE_DRAFT_SCHEMA_VERSION;
  version: string;
  reason: string;
  intent?: string;
  baselineRevision?: number;
  proposalId?: string;
  planId?: string;
  observations: ExperienceObservationDraft[];
}

const DRAFT_FIELDS = [
  'schemaVersion',
  'version',
  'versionId',
  'reason',
  'intent',
  'baselineRevision',
  'proposalId',
  'planId',
  'observations',
] as const;

const OBSERVATION_FIELDS = [
  'scenarioKey',
  'title',
  'expectation',
  'description',
  'outcome',
] as const;

function draftRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(`${field} 必须是对象`, { field });
  }
  return value as Record<string, unknown>;
}

function assertDraftFields(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const known = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) {
      throw invalid(`${field} 含未知字段：${key}（可用：${allowed.join(' / ')}）`, {
        field,
        key,
      });
    }
  }
}

function requiredText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw invalid(`${field} 必须是字符串`, { field });
  }
  const text = value.trim();
  if (text.length === 0) {
    throw invalid(`${field} 不能为空`, { field });
  }
  if (limit !== undefined && text.length > limit) {
    throw invalid(`${field} 不能超过 ${limit} 字：${text.length}`, {
      field,
      length: text.length,
      limit,
    });
  }
  return text;
}

function optionalText(
  record: Record<string, unknown>,
  key: string,
  field: string,
  limit?: number,
): string | undefined {
  if (record[key] === undefined) return undefined;
  return requiredText(record, key, field, limit);
}

function optionalRevision(record: Record<string, unknown>): number | undefined {
  const value = record['baselineRevision'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw invalid('baselineRevision 必须是非负整数', { field: 'baselineRevision', value });
  }
  return value;
}

function parseObservation(value: unknown, index: number): ExperienceObservationDraft {
  const field = `observations[${index}]`;
  const record = draftRecord(value, field);
  assertDraftFields(record, OBSERVATION_FIELDS, field);
  const scenarioKey = requiredText(
    record,
    'scenarioKey',
    `${field}.scenarioKey`,
    EXPERIENCE_SCENARIO_KEY_MAX_LENGTH,
  );
  if (!EXPERIENCE_SCENARIO_KEY_PATTERN.test(scenarioKey)) {
    throw invalid(
      `${field}.scenarioKey 只能包含字母、数字、点、下划线、连字符：${scenarioKey}`,
      { field: `${field}.scenarioKey`, scenarioKey },
    );
  }
  const title = requiredText(record, 'title', `${field}.title`, EXPERIENCE_TITLE_MAX_LENGTH);
  const expectation = requiredText(
    record,
    'expectation',
    `${field}.expectation`,
    EXPERIENCE_EXPECTATION_MAX_LENGTH,
  );
  const description = requiredText(
    record,
    'description',
    `${field}.description`,
    EXPERIENCE_DESCRIPTION_MAX_LENGTH,
  );
  const outcome = record['outcome'];
  if (!isExperienceOutcome(outcome)) {
    throw invalid(
      `${field}.outcome 非法：${String(outcome)}（可选 ${EXPERIENCE_OUTCOMES.join(' / ')}）`,
      { field: `${field}.outcome`, outcome },
    );
  }
  return { scenarioKey, title, expectation, description, outcome };
}

/**
 * 解析 experience-draft/v1 的结构。
 *
 * 只做形状 / 类型 / 长度 / 数组上限 / 草案内唯一性校验；
 * 版本存在性与状态等语义交给命令层预演。
 */
export function parseExperienceDraft(value: unknown): ExperienceDraft {
  const record = draftRecord(value, '草案');
  assertDraftFields(record, DRAFT_FIELDS, '草案');
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== EXPERIENCE_DRAFT_SCHEMA_VERSION) {
    throw invalid(
      `schemaVersion 必须是 ${EXPERIENCE_DRAFT_SCHEMA_VERSION}：${String(schemaVersion)}`,
      { field: 'schemaVersion' },
    );
  }
  const versionKey =
    record['version'] !== undefined
      ? 'version'
      : record['versionId'] !== undefined
        ? 'versionId'
        : 'version';
  if (record['version'] !== undefined && record['versionId'] !== undefined) {
    throw invalid('version 与 versionId 只能提供一个', { field: 'version' });
  }
  const version = requiredText(
    record,
    versionKey,
    'version',
    EXPERIENCE_VERSION_REF_MAX_LENGTH,
  );
  const reason = requiredText(record, 'reason', 'reason', EXPERIENCE_PROPOSAL_REASON_LIMIT);
  const intent = optionalText(record, 'intent', 'intent', EXPERIENCE_INTENT_MAX_LENGTH);
  const baselineRevision = optionalRevision(record);
  const proposalId = optionalText(record, 'proposalId', 'proposalId', EXPERIENCE_PROPOSAL_ID_LIMIT);
  const planId = optionalText(record, 'planId', 'planId', EXPERIENCE_PROPOSAL_ID_LIMIT);

  const rawObservations = record['observations'];
  if (!Array.isArray(rawObservations)) {
    throw invalid('observations 必须是数组', { field: 'observations' });
  }
  if (rawObservations.length === 0) {
    throw invalid('observations 不能为空：至少 1 条观察', { field: 'observations' });
  }
  if (rawObservations.length > EXPERIENCE_OBSERVATION_LIMIT) {
    throw invalid(
      `observations 不能超过 ${EXPERIENCE_OBSERVATION_LIMIT} 条：${rawObservations.length}`,
      {
        field: 'observations',
        count: rawObservations.length,
        limit: EXPERIENCE_OBSERVATION_LIMIT,
      },
    );
  }
  const observations = rawObservations.map(parseObservation);
  const seen = new Set<string>();
  for (const [index, observation] of observations.entries()) {
    if (seen.has(observation.scenarioKey)) {
      throw new DomainError('DUPLICATE', `scenarioKey 在草案内重复：${observation.scenarioKey}`, {
        index,
        scenarioKey: observation.scenarioKey,
      });
    }
    seen.add(observation.scenarioKey);
  }

  return {
    schemaVersion: EXPERIENCE_DRAFT_SCHEMA_VERSION,
    version,
    reason,
    ...(intent === undefined ? {} : { intent }),
    ...(baselineRevision === undefined ? {} : { baselineRevision }),
    ...(proposalId === undefined ? {} : { proposalId }),
    ...(planId === undefined ? {} : { planId }),
    observations,
  };
}

/**
 * 草案 → 命令。
 *
 * 只编译白名单命令 record_experience；不执行命令，也不检查版本是否存在。
 */
export function experienceDraftCommands(
  versionId: string,
  draft: ExperienceDraft,
): Command[] {
  return draft.observations.map((observation) => ({
    type: 'record_experience',
    versionId,
    scenarioKey: observation.scenarioKey,
    title: observation.title,
    expectation: observation.expectation,
    description: observation.description,
    outcome: observation.outcome,
    reason: draft.reason,
  }));
}

/** 版本引用：id 优先；否则按未删除版本里的唯一名称。 */
function resolveExperienceVersion(state: ProjectState, ref: string): VersionRecord {
  const target = ref.trim();
  if (target.length === 0) {
    throw invalid('版本引用不能为空', {});
  }
  const byId = state.versions[target];
  if (byId !== undefined) {
    if (byId.deletedAt === null) return byId;
    throw new DomainError('NODE_NOT_FOUND', `版本已删除：${target}`, {
      versionId: target,
      deleted: true,
    });
  }
  const matches = Object.values(state.versions)
    .filter((version) => version.deletedAt === null && version.name === target)
    .sort((left, right) => compareText(left.id, right.id));
  if (matches.length > 1) {
    throw new DomainError('DUPLICATE', `有 ${matches.length} 个版本叫「${target}」，请用 id 指定`, {
      target,
      candidates: matches.map((version) => ({ id: version.id, name: version.name })),
    });
  }
  if (matches.length === 0) {
    throw new DomainError('NODE_NOT_FOUND', `版本不存在：${target}`, { target });
  }
  return matches[0]!;
}

export interface BuildExperienceProposalInput {
  /** 草案 JSON；结构见 ExperienceDraft。 */
  draft: unknown;
  /** 草案没有 proposalId 时使用；两者都没有则拒绝。 */
  proposalId?: string;
}

export interface ExperienceProposalSummary {
  proposalId: string;
  planId: string;
  baselineRevision: number;
  /** 草案解析出的目标版本。 */
  versionId: string;
  /** 内嵌的 record_experience 条数。 */
  observationCount: number;
  blocking: number;
  warning: number;
  findings: PlanCheckFinding[];
}

export type BuildExperienceProposalResult =
  | (ExperienceProposalSummary & {
      ok: true;
      /** 唯一要落库的命令：record_proposal。 */
      command: Extract<Command, { type: 'record_proposal' }>;
      /** command 内嵌的草案命令，顺序与 observations 一致。 */
      commands: Command[];
      diff: ProposalDiffSummary;
    })
  | (ExperienceProposalSummary & { ok: false });

/**
 * 把 experience-draft/v1 落成一条 record_proposal。
 *
 * 分工：
 * - 结构 / 长度 / 草案内 key 唯一由 parseExperienceDraft 校验；
 * - 版本存在性、未删除、未取消、字段长度由命令层预演校验；
 * - 基线过期抛 VERSION_CONFLICT（与其它提案一致）。
 *
 * 纯函数：不修改 state、不写事件；最终落库仍由 record_proposal 命令层把关。
 */
export function buildExperienceProposalCommand(
  state: ProjectState,
  input: BuildExperienceProposalInput,
  context: CommandContext,
): BuildExperienceProposalResult {
  const draft = parseExperienceDraft(input.draft);
  const version = resolveExperienceVersion(state, draft.version);
  const commands = experienceDraftCommands(version.id, draft);

  const proposalId = (draft.proposalId ?? input.proposalId ?? '').trim();
  if (proposalId.length === 0) {
    throw invalid('缺少提案 id：草案 proposalId 或调用方生成的 proposalId');
  }
  const planId = draft.planId ?? proposalId;
  const baselineRevision = draft.baselineRevision ?? state.project.revision;

  const built = buildRecordProposalCommand(
    state,
    {
      proposalId,
      planId,
      reason: draft.reason,
      ...(draft.intent === undefined ? {} : { intent: draft.intent }),
      commands,
      expectedRevision: baselineRevision,
    },
    context,
  );

  if (!built.ok) {
    const stale = built.findings.find((finding) => finding.code === 'baseline_stale');
    if (stale !== undefined) {
      throw new DomainError('VERSION_CONFLICT', stale.message, {
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        currentRevision: state.project.revision,
      });
    }
    return {
      ok: false,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: version.id,
      observationCount: commands.length,
      blocking: built.blocking,
      warning: built.warning,
      findings: built.findings,
    };
  }

  return {
    ok: true,
    proposalId: built.proposalId,
    planId: built.planId,
    baselineRevision: built.baselineRevision,
    versionId: version.id,
    observationCount: commands.length,
    blocking: built.blocking,
    warning: built.warning,
    findings: built.findings,
    command: built.command,
    commands,
    diff: built.diff,
  };
}
