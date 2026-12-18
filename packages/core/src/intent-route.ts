/**
 * 意图路由 intent-route/v1：一句话 → 推荐流程与下一步（只读建议）。
 *
 * 边界：
 * - 实体命中直接复用 intake/v1，不重新实现匹配；
 * - 流程来自固定注册表，关键词按长度加权，同分按注册表顺序；
 * - 永远给出全部排序候选与理由；无法唯一确定时 recommended = null，
 *   并给出 2–4 个选项的问题，每个选项映射一条流程；
 * - 只建议下一步，不执行任何命令、不写 state、不产生事件；
 * - 不读系统时钟：generatedAt 由调用方注入，同一 revision 与同一输入输出完全一致。
 */
import { CAPTURE_DRAFT_SCHEMA_VERSION } from './capture.js';
import { VERSION_DRAFT_SCHEMA_VERSION } from './draft.js';
import { EXPERIENCE_DRAFT_SCHEMA_VERSION } from './experience.js';
import {
  buildIntakeContext,
  type IntakeContext,
  type IntakeEntityMatch,
} from './intake.js';
import { MEMORY_DRAFT_SCHEMA_VERSION } from './memory-review.js';
import { PROMISE_DRAFT_SCHEMA_VERSION } from './promise-review.js';
import type { ProjectState } from './types.js';

/** 路由协议版本；字段一旦发布就向后兼容，只能新增。 */
export const INTENT_ROUTE_SCHEMA_VERSION = 'intent-route/v1' as const;

/** 首批流程；数组顺序就是同分时的固定顺序。 */
export const INTENT_WORKFLOWS = [
  'capture',
  'experience',
  'judge-item',
  'judge-delivery',
  'memory',
  'inquiry',
  'promise',
  'draft',
] as const;

export type IntentWorkflowId = (typeof INTENT_WORKFLOWS)[number];

/** 路由命令需要补齐的实体类型；占位符见 INTENT_PLACEHOLDERS。 */
export type IntentRequiredEntityKind = 'item' | 'version';

/** 命令模板里的占位符：缺输入时原样保留，绝不猜。 */
export const INTENT_PLACEHOLDERS: Readonly<Record<IntentRequiredEntityKind, string>> = {
  item: '<事项>',
  version: '<版本>',
};

/** 歧义问题最多几个选项：2–4，超出按固定顺序截断。 */
export const INTENT_ROUTE_OPTION_LIMIT = 4;

export interface IntentWorkflowDefinition {
  id: IntentWorkflowId;
  label: string;
  purpose: string;
  /** 触发词；命中一次加 keyword.length 分，同一关键词不重复计分。 */
  keywords: readonly string[];
  /** 只读上下文命令模板。 */
  contextCommand: string;
  /** 草案协议；没有草案阶段的流程为 null。 */
  draft: string | null;
  /** 生成提案 / 校验草案的命令模板。 */
  proposeCommand: string;
  /** 提案批准（或草案校验）后的应用命令；没有为 null。 */
  applyCommand: string | null;
  /** 人的决定点：一句话说明人只需要做什么。 */
  decision: string;
  /** 必需的实体输入；缺失时命令保留占位符。 */
  requires: readonly IntentRequiredEntityKind[];
}

const PROPOSAL_DECISION =
  '人只需批准 / 驳回提案：rdhub plan approve <提案> 或 rdhub plan reject <提案> --reason <原因>；批准不等于应用。';

/**
 * 固定流程注册表。
 *
 * 描述、命令与草案协议都是常量：不读 state、不读时钟。
 * 草案协议与各模块导出的版本常量保持一致。
 */
export const INTENT_WORKFLOW_REGISTRY: readonly IntentWorkflowDefinition[] = [
  {
    id: 'capture',
    label: '收工捕获',
    purpose: '把本回合已经发生的事实整理成收工草案。',
    keywords: [
      '收工',
      '收个工',
      '收尾',
      '归档',
      '完工',
      '做完',
      '完成',
      '搞定',
      '结束',
      '进度',
      '推进记录',
      '记录一下',
      'capture',
    ],
    contextCommand: 'rdhub capture <事项>',
    draft: CAPTURE_DRAFT_SCHEMA_VERSION,
    proposeCommand: 'rdhub capture propose --from <capture-draft.json>',
    applyCommand: 'rdhub plan apply <提案>',
    decision: PROPOSAL_DECISION,
    requires: ['item'],
  },
  {
    id: 'experience',
    label: '体验观察',
    purpose: '按版本场景记录体验观察与结论。',
    keywords: ['体验', '场景', '试用', '观察', '感受', 'experience'],
    contextCommand: 'rdhub experience <版本>',
    draft: EXPERIENCE_DRAFT_SCHEMA_VERSION,
    proposeCommand: 'rdhub experience propose --from <experience-draft.json>',
    applyCommand: 'rdhub plan apply <提案>',
    decision: PROPOSAL_DECISION,
    requires: ['version'],
  },
  {
    id: 'judge-item',
    label: '事项判断',
    purpose: '逐条必要条件给出证据、检查与发现，形成审查草案。',
    keywords: ['审查', '评审', '预审', '判断', '验收', '检查', '证据', 'review', 'judge'],
    contextCommand: 'rdhub judge <事项>',
    draft: 'review-draft',
    proposeCommand: 'rdhub judge propose <事项> --from <review-draft.json>',
    applyCommand: 'rdhub plan apply <提案>',
    decision: PROPOSAL_DECISION,
    requires: ['item'],
  },
  {
    id: 'judge-delivery',
    label: '交付判断',
    purpose: '组合交付审查、对账、范围与记忆，形成 ship / hold 裁决草案。',
    keywords: ['交付', '发布', '上线', 'ship', 'hold', 'delivery'],
    contextCommand: 'rdhub judge delivery <版本>',
    draft: 'delivery-draft',
    proposeCommand: 'rdhub judge delivery propose <版本> --from <delivery-draft.json>',
    applyCommand: 'rdhub plan apply <提案>',
    decision: PROPOSAL_DECISION,
    requires: ['version'],
  },
  {
    id: 'memory',
    label: '项目记忆',
    purpose: '复核有效结论、假设与提案，整理成记忆草案。',
    keywords: ['记忆', '记住', '记得', '结论', '假设', '撤回', 'memory'],
    contextCommand: 'rdhub memory',
    draft: MEMORY_DRAFT_SCHEMA_VERSION,
    proposeCommand: 'rdhub memory propose --from <memory-draft.json>',
    applyCommand: 'rdhub plan apply <提案>',
    decision: PROPOSAL_DECISION,
    requires: [],
  },
  {
    id: 'inquiry',
    label: '问询澄清',
    purpose: '把待决问题变成带选项的问询，等待人回答。',
    keywords: ['问询', '疑问', '提问', '问题', '选项', '回答', '澄清', 'inquiry'],
    contextCommand: 'rdhub inquiries',
    draft: null,
    proposeCommand: 'rdhub inquiry ask "<问题>" --option "<标签>" [--option "<标签>"] [--recommend N]',
    applyCommand: null,
    decision:
      '人只需选择选项或回答问询：rdhub inquiry answer <id> --option N --reason <原因>；问询不是提案。',
    requires: [],
  },
  {
    id: 'promise',
    label: '承诺答辩',
    purpose: '把版本承诺、预期与对账子句整理成问询草案。',
    keywords: ['承诺', '预期', '答辩', 'promise'],
    contextCommand: 'rdhub promise review <版本>',
    draft: PROMISE_DRAFT_SCHEMA_VERSION,
    proposeCommand: 'rdhub promise propose --from <promise-draft.json>',
    applyCommand: 'rdhub plan apply <提案>',
    decision: PROPOSAL_DECISION,
    requires: ['version'],
  },
  {
    id: 'draft',
    label: '版本草案',
    purpose: '把版本要怎么长出来写成结构 / 接线草案。',
    keywords: ['草案', '拆解', '规划', '建树', 'draft'],
    contextCommand: 'rdhub draft context <版本>',
    draft: VERSION_DRAFT_SCHEMA_VERSION,
    proposeCommand: 'rdhub draft check <version-draft.json>',
    applyCommand: 'rdhub draft apply <version-draft.json>',
    decision:
      '人只需确认草案并落地：先 rdhub draft check <文件>，再 rdhub draft apply <文件>；草案不是提案。',
    requires: ['version'],
  },
];

export interface IntentRouteCandidate {
  workflow: IntentWorkflowId;
  label: string;
  purpose: string;
  /** 关键词加权分；同分按注册表顺序。 */
  score: number;
  /** 可解释的命中理由；没有命中时是固定的「无关键词命中」。 */
  reasons: string[];
  contextCommand: string;
  draft: string | null;
  proposeCommand: string;
  applyCommand: string | null;
  decision: string;
  /** 该流程还缺的输入；命令里对应占位符保持原样。 */
  missingInputs: string[];
}

export interface IntentRouteOption {
  workflow: IntentWorkflowId;
  label: string;
  contextCommand: string;
}

/** 无法唯一确定时的问题：2–4 个选项，每个选项映射一条流程。 */
export interface IntentRouteQuestion {
  question: string;
  options: IntentRouteOption[];
}

export interface IntentRoute {
  schemaVersion: typeof INTENT_ROUTE_SCHEMA_VERSION;
  /** 调用方注入；同一 revision 相同输入输出完全一致。 */
  generatedAt: string;
  projectId: string;
  revision: number;
  /** 规范化后的意图文本（已 trim）。 */
  intent: string;
  /** 与 intake/v1 完全相同的实体命中。 */
  entities: IntakeEntityMatch[];
  matched: boolean;
  /** 显式 --version 或唯一命中的版本；否则 null。 */
  versionId: string | null;
  /** 唯一最高分时给出；同分或没有关键词时为 null，不猜。 */
  recommended: IntentWorkflowId | null;
  /** 推荐流程的上下文命令；recommended 为 null 时也是 null。 */
  contextCommand: string | null;
  /** 推荐流程的草案协议。 */
  draft: string | null;
  /** 推荐流程的提案 / 校验命令。 */
  proposeCommand: string | null;
  /** 推荐流程的应用命令。 */
  applyCommand: string | null;
  /** 人的决定点。 */
  decision: string | null;
  /** 推荐流程缺失的输入。 */
  missingInputs: string[];
  /** 全部流程的固定排序候选；永远非空。 */
  candidates: IntentRouteCandidate[];
  /** 歧义时的问题；有推荐时为 null。 */
  question: IntentRouteQuestion | null;
  /** 一句路由说明：为什么这样推荐，或为什么无法推荐。 */
  explanation: string;
}

export interface BuildIntentRouteOptions {
  /** 必须显式注入，保证纯函数不读系统时钟、同 revision 可复现。 */
  generatedAt: string;
  /** 显式限定版本范围（id 或唯一名称），与 intake/v1 同口径。 */
  version?: string;
}

interface ScoredWorkflow {
  definition: IntentWorkflowDefinition;
  rank: number;
  score: number;
  keywords: string[];
}

/** 关键词匹配：统一小写后做子串匹配；中文不受影响。 */
function scoreWorkflow(
  definition: IntentWorkflowDefinition,
  rank: number,
  normalizedIntent: string,
): ScoredWorkflow {
  let score = 0;
  const keywords: string[] = [];
  for (const keyword of definition.keywords) {
    const needle = keyword.toLowerCase();
    if (needle.length === 0 || !normalizedIntent.includes(needle)) continue;
    score += needle.length;
    keywords.push(keyword);
  }
  return { definition, rank, score, keywords };
}

/** 固定排序：分数倒序 → 注册表顺序。 */
function compareScored(a: ScoredWorkflow, b: ScoredWorkflow): number {
  return b.score - a.score || a.rank - b.rank;
}

interface ResolvedReferences {
  item: string | null;
  version: string | null;
  itemMatches: number;
  versionMatches: number;
}

/** 实体引用：唯一命中才补齐命令；多个命中不猜，保留占位符。 */
function resolveReferences(intake: IntakeContext): ResolvedReferences {
  const items = intake.entities.filter((entity) => entity.kind === 'item');
  const versions = intake.entities.filter((entity) => entity.kind === 'version');
  return {
    item: items.length === 1 ? items[0]!.id : null,
    version: intake.versionId ?? (versions.length === 1 ? versions[0]!.id : null),
    itemMatches: items.length,
    versionMatches: versions.length,
  };
}

function fillTemplate(template: string, references: ResolvedReferences): string {
  let command = template;
  if (references.item !== null) {
    command = command.replaceAll(INTENT_PLACEHOLDERS.item, references.item);
  }
  if (references.version !== null) {
    command = command.replaceAll(INTENT_PLACEHOLDERS.version, references.version);
  }
  return command;
}

function missingInputsFor(
  definition: IntentWorkflowDefinition,
  references: ResolvedReferences,
): string[] {
  const missing: string[] = [];
  if (definition.requires.includes('item') && references.item === null) {
    missing.push(references.itemMatches > 1 ? '事项（命中多个，请指定）' : '事项');
  }
  if (definition.requires.includes('version') && references.version === null) {
    missing.push(references.versionMatches > 1 ? '版本（命中多个，请指定）' : '版本');
  }
  return missing;
}

function candidateOf(
  scored: ScoredWorkflow,
  references: ResolvedReferences,
): IntentRouteCandidate {
  const definition = scored.definition;
  return {
    workflow: definition.id,
    label: definition.label,
    purpose: definition.purpose,
    score: scored.score,
    reasons:
      scored.keywords.length === 0
        ? ['无关键词命中']
        : scored.keywords.map((keyword) => `关键词：${keyword}`),
    contextCommand: fillTemplate(definition.contextCommand, references),
    draft: definition.draft,
    proposeCommand: fillTemplate(definition.proposeCommand, references),
    applyCommand:
      definition.applyCommand === null
        ? null
        : fillTemplate(definition.applyCommand, references),
    decision: definition.decision,
    missingInputs: missingInputsFor(definition, references),
  };
}

/**
 * 没有任何关键词时只影响「问题选项」的先后：
 * 需要当前已命中实体的流程优先，其次是不需要实体输入的流程，最后按注册表顺序。
 */
function entityAffinity(
  definition: IntentWorkflowDefinition,
  entities: readonly IntakeEntityMatch[],
): number {
  let affinity = definition.requires.length === 0 ? 1 : 0;
  for (const kind of definition.requires) {
    if (entities.some((entity) => entity.kind === kind)) affinity += 2;
  }
  return affinity;
}

function buildQuestion(
  ranked: readonly ScoredWorkflow[],
  entities: readonly IntakeEntityMatch[],
  references: ResolvedReferences,
): IntentRouteQuestion {
  const best = ranked[0]!.score;
  const pool =
    best > 0
      ? ranked.filter((entry) => entry.score === best).slice(0, INTENT_ROUTE_OPTION_LIMIT)
      : [...ranked]
          .sort(
            (a, b) =>
              entityAffinity(b.definition, entities) -
                entityAffinity(a.definition, entities) || a.rank - b.rank,
          )
          .slice(0, INTENT_ROUTE_OPTION_LIMIT);
  const labels = pool.map((entry) => `「${entry.definition.label}」`).join('、');
  return {
    question:
      best > 0
        ? `关键词同时命中 ${labels}，无法唯一确定流程；请选择一条：`
        : '没有识别到明确的流程关键词；请选择一条流程：',
    options: pool.map((entry) => ({
      workflow: entry.definition.id,
      label: entry.definition.label,
      contextCommand: fillTemplate(entry.definition.contextCommand, references),
    })),
  };
}

function buildExplanation(
  recommended: IntentRouteCandidate | null,
  tied: readonly ScoredWorkflow[],
  entityCount: number,
): string {
  const entityNote = entityCount === 0 ? '' : `实体命中 ${entityCount} 个，仅用于补齐命令参数。`;
  if (recommended !== null) {
    const keywords = recommended.reasons
      .filter((reason) => reason.startsWith('关键词：'))
      .map((reason) => reason.slice('关键词：'.length));
    return `命中关键词：${keywords.join('、')}；推荐「${recommended.label}」。只给建议，不会自动执行。${entityNote}`;
  }
  if (tied.length > 1) {
    return `关键词同时命中：${tied
      .map((entry) => entry.definition.label)
      .join('、')}；无法唯一确定流程，请从问题中选择。${entityNote}`;
  }
  return `没有识别到流程关键词，请从问题中选择一条流程。${entityNote}`;
}

/**
 * 构建意图路由：只读、纯函数、可解释。
 *
 * 同一 state（同一 revision）与同一 intent / options 连续调用输出完全一致；
 * 不写回 state、不产生事件、不改 revision。
 */
export function buildIntentRoute(
  state: ProjectState,
  intent: string,
  options: BuildIntentRouteOptions,
): IntentRoute {
  const intake = buildIntakeContext(state, intent, {
    generatedAt: options.generatedAt,
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  const normalized = intake.intent.toLowerCase();
  const ranked = INTENT_WORKFLOW_REGISTRY.map((definition, rank) =>
    scoreWorkflow(definition, rank, normalized),
  ).sort(compareScored);

  const best = ranked[0]!.score;
  const tied = best > 0 ? ranked.filter((entry) => entry.score === best) : [];
  const recommended = tied.length === 1 ? tied[0]!.definition.id : null;

  const references = resolveReferences(intake);
  const candidates = ranked.map((entry) => candidateOf(entry, references));
  const recommendedCandidate =
    recommended === null
      ? null
      : candidates.find((candidate) => candidate.workflow === recommended)!;

  return {
    schemaVersion: INTENT_ROUTE_SCHEMA_VERSION,
    generatedAt: options.generatedAt,
    projectId: state.project.id,
    revision: state.project.revision,
    intent: intake.intent,
    entities: intake.entities,
    matched: intake.matched,
    versionId: intake.versionId,
    recommended,
    contextCommand: recommendedCandidate?.contextCommand ?? null,
    draft: recommendedCandidate?.draft ?? null,
    proposeCommand: recommendedCandidate?.proposeCommand ?? null,
    applyCommand: recommendedCandidate?.applyCommand ?? null,
    decision: recommendedCandidate?.decision ?? null,
    missingInputs: recommendedCandidate?.missingInputs ?? [],
    candidates,
    question: recommended === null ? buildQuestion(ranked, intake.entities, references) : null,
    explanation: buildExplanation(recommendedCandidate, tied, intake.entities.length),
  };
}
