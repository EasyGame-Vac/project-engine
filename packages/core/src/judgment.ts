import {
  BRIEF_SCHEMA_VERSION,
  buildWorkBrief,
  type BriefContractDeviations,
  type BriefEvidence,
  type BriefGap,
  type BriefInquiries,
  type BriefVersionQa,
  type WorkBrief,
} from './brief.js';
import type { DerivedOptions } from './derived.js';
import { DomainError } from './errors.js';
import { FINDING_SCHEMA_VERSION, projectFindings, type FindingRecord } from './findings.js';
import {
  REVIEW_SCHEMA_VERSION,
  buildReviewPacket,
  type ReviewOpenQuestion,
  type ReviewPacket,
  type ReviewPacketChanges,
  type ReviewPacketCheck,
  type ReviewPacketContract,
  type ReviewPacketFalsification,
  type ReviewPacketOpenFinding,
  type ReviewRecord,
} from './review.js';
import type { CriterionStatus, LifecycleStatus, ProjectState } from './types.js';

/**
 * 判断请求协议。
 *
 * 这是「现在要我判断什么」的只读信封：不新增表或事件，只组合既有投影
 * （开工包 brief/v1、审查包 review/v1、发现 finding/v1），不复制任何规则。
 * 同一 revision 与同一 generatedAt 输出完全一致；不产生事件、不推进 revision。
 */
export const JUDGMENT_SCHEMA_VERSION = 'judgment/v1' as const;

/**
 * 判断请求的来源投影版本。
 *
 * 每个分节的来源在字段注释里单独标明；这里集中声明版本，便于调用方核对口径。
 */
export interface JudgmentSources {
  /** 事项 / 条件 / 证据 / 问询 / 契约偏差 / 缺口：brief/v1。 */
  brief: typeof BRIEF_SCHEMA_VERSION;
  /** 契约 / 检查 / 改动 / 可证伪 / 未决问题 / 未处置发现 / 审查历史：review/v1。 */
  review: typeof REVIEW_SCHEMA_VERSION;
  /** 历史发现与处置：finding/v1。 */
  findings: typeof FINDING_SCHEMA_VERSION;
}

/**
 * 一条必要验收条件的判断材料。
 *
 * 只挑选既有投影字段，不重新判定条件是否满足；证据、检查、改动、发现、提示
 * 各自保留原投影的未知表达（null / none / 空数组），不把未知写成 0。
 */
export interface JudgmentCriterion {
  criterionId: string;
  /** brief/v1：条件描述。 */
  description: string;
  /** brief/v1：是否必要；判断请求只列必要条件。 */
  required: boolean;
  /** brief/v1：当前条件状态（unknown / unmet / met）。 */
  status: CriterionStatus;
  /** brief/v1：条件关联的证据；悬空 id 读时被忽略，不猜测内容。 */
  evidence: BriefEvidence[];
  /**
   * review/v1 checks：该条件最新检查。
   * 没有检查时 outcome 为 none，命令 / 退出码 / revision 等全部为 null。
   */
  check: ReviewPacketCheck;
  /** review/v1 changes：该事项最近一次改动的 revision；没有改动为 null。 */
  latestChangeRevision: number | null;
  /** finding/v1：该条件的历史发现（最新在前，含已处置与 pass）。 */
  findings: FindingRecord[];
  /** review/v1 falsification：该条件的可证伪提示；不是审查结论。 */
  falsification: ReviewPacketFalsification;
}

/**
 * 待判断请求：只在事项处于 review 时出现。
 *
 * 每个字段都直接来自既有 builder（见 sources 与字段注释），本模块不新增判断规则。
 */
export interface JudgmentDecision {
  /** 为什么需要判断：事项处于 review，等待审查结论。 */
  reason: string;
  /** 必要验收条件，逐条给出证据 / 检查 / 最近改动 / 历史发现 / 可证伪提示。 */
  criteria: JudgmentCriterion[];
  /** review/v1：契约（验收 / 进度 / ready / 阻塞）。 */
  contract: ReviewPacketContract;
  /** review/v1：最近改动分节（记录、计数、截断标记、合计）。 */
  changes: ReviewPacketChanges;
  /** review/v1：未处置发现（启发式复核线索，不是审查结论）。 */
  openFindings: ReviewPacketOpenFinding[];
  /** review/v1：截断前的未处置发现总数。 */
  openFindingsTotal: number;
  /** review/v1：openFindings 是否因上限被截断。 */
  openFindingsTruncated: boolean;
  /** review/v1：未决问题。 */
  openQuestions: ReviewOpenQuestion[];
  /** review/v1：最新审查结论；从未审查为 null。 */
  latestReview: ReviewRecord | null;
  /** review/v1：审查历史（最新在前，包含 latestReview）。 */
  history: ReviewRecord[];
  /** brief/v1：当前范围未回答问询（限量）。 */
  inquiries: BriefInquiries;
  /** brief/v1：契约偏差（限量，复用 reconcile/v1）。 */
  contractDeviations: BriefContractDeviations;
  /** brief/v1：开工前事实缺口；只是提示，不是门禁。 */
  gaps: BriefGap[];
}

export interface Judgment {
  schemaVersion: typeof JUDGMENT_SCHEMA_VERSION;
  /** 由调用方注入；同一 revision 与同一 generatedAt 输出稳定。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  item: {
    id: string;
    name: string;
    status: LifecycleStatus;
  };
  /**
   * 待判断请求；只有 review 事项才有。
   * 其它状态一律为 null，并在 reason 说明原因，不伪造请求。
   */
  decision: JudgmentDecision | null;
  /** decision 的原因：有请求时说明请求，没有时说明为什么没有。 */
  reason: string;
  /** 来源投影版本；所有字段都来自这些既有投影。 */
  sources: JudgmentSources;
}

export interface BuildJudgmentOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 与 ProjectCalculator 相同的派生策略，保证与树 / 汇报口径一致。 */
  derived?: DerivedOptions;
  /** 调用方读取并注入的版本 Q&A；只影响开工包上下文，不影响判断条件。 */
  versionQa?: readonly BriefVersionQa[];
}

const SOURCES: JudgmentSources = {
  brief: BRIEF_SCHEMA_VERSION,
  review: REVIEW_SCHEMA_VERSION,
  findings: FINDING_SCHEMA_VERSION,
};

/**
 * 逐条必要条件：复用开工包的条件与证据、审查包的检查与可证伪提示、
 * finding/v1 的历史发现；不新增任何判定。
 */
function buildCriterionRequests(
  state: ProjectState,
  itemId: string,
  briefCriteria: WorkBrief['criteria'],
  packet: ReviewPacket,
): JudgmentCriterion[] {
  const checkById = new Map(packet.checks.map((check) => [check.criterionId, check]));
  const falsificationById = new Map(
    packet.falsification.map((entry) => [entry.criterionId, entry]),
  );

  const findingsByCriterion = new Map<string, FindingRecord[]>();
  for (const finding of projectFindings(state)) {
    if (finding.itemId !== itemId) continue;
    const list = findingsByCriterion.get(finding.criterionId) ?? [];
    list.push(finding);
    findingsByCriterion.set(finding.criterionId, list);
  }

  return briefCriteria
    .filter((criterion) => criterion.required)
    .map((criterion) => {
      const check = checkById.get(criterion.id);
      const falsification = falsificationById.get(criterion.id);
      // 两个投影都由同一事项条件集派生：缺条目说明内部不一致，直接失败而不是补默认值。
      if (check === undefined || falsification === undefined) {
        throw new DomainError(
          'INVARIANT_VIOLATION',
          `判断请求缺少必要条件投影：${criterion.id}`,
          {
            itemId,
            criterionId: criterion.id,
            hasCheck: check !== undefined,
            hasFalsification: falsification !== undefined,
          },
        );
      }
      return {
        criterionId: criterion.id,
        description: criterion.description,
        required: criterion.required,
        status: criterion.status,
        evidence: criterion.evidence.map((evidence) => ({
          ...evidence,
          criterionIds: [...evidence.criterionIds],
        })),
        check,
        latestChangeRevision: falsification.latestChangeRevision,
        findings: findingsByCriterion.get(criterion.id) ?? [],
        falsification,
      };
    });
}

/**
 * 生成判断请求信封。
 *
 * 纯函数、只读：
 * - 事项按 id / 唯一名称解析（复用开工包），不存在 / 已删除直接抛错；
 * - 只有处于 review 的事项才有 decision；其它状态返回 decision: null 与原因；
 * - decision 内的字段全部来自 brief/v1、review/v1 与 finding/v1，不复制规则；
 * - generatedAt 由调用方注入，所有列表沿用原投影的固定排序。
 */
export function buildJudgment(
  state: ProjectState,
  target: string,
  options: BuildJudgmentOptions,
): Judgment {
  const brief = buildWorkBrief(state, target, {
    generatedAt: options.generatedAt,
    ...(options.derived === undefined ? {} : { derived: options.derived }),
    ...(options.versionQa === undefined ? {} : { versionQa: options.versionQa }),
  });
  const item = state.items[brief.target.id];
  if (item === undefined) {
    throw new DomainError(
      'INVARIANT_VIOLATION',
      `开工包指向不存在的事项：${brief.target.id}`,
      { itemId: brief.target.id },
    );
  }

  const base: Omit<Judgment, 'decision' | 'reason'> = {
    schemaVersion: JUDGMENT_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    item: {
      id: item.id,
      name: item.name,
      status: item.status,
    },
    sources: { ...SOURCES },
  };

  if (item.status !== 'review') {
    return {
      ...base,
      decision: null,
      reason: `事项状态为 ${item.status}，不在 review：没有待判断请求`,
    };
  }

  const packet = buildReviewPacket(state, item.id, { generatedAt: options.generatedAt });
  const decision: JudgmentDecision = {
    reason: '事项处于 review：等待审查结论',
    criteria: buildCriterionRequests(state, item.id, brief.criteria, packet),
    contract: packet.contract,
    changes: packet.changes,
    openFindings: packet.openFindings,
    openFindingsTotal: packet.openFindingsTotal,
    openFindingsTruncated: packet.openFindingsTruncated,
    openQuestions: packet.openQuestions,
    latestReview: packet.latest,
    history: packet.history,
    inquiries: brief.inquiries,
    contractDeviations: brief.contractDeviations,
    gaps: brief.gaps,
  };
  return { ...base, decision, reason: decision.reason };
}
