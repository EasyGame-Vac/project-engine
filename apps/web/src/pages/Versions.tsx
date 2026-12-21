import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  COMPLETION_POLICY_REASON_MAX_LENGTH,
  COMPLETION_REQUIREMENT_CODES,
  DECLARED_PATHS_LIMIT,
  DomainError,
  REALITY_REASON_MAX_LENGTH,
  SCOPE_REASON_MAX_LENGTH,
  buildCompletionPolicy,
  buildConverge,
  buildConvergeDraft,
  buildDeliveryJudgment,
  buildDraftContext,
  buildExperienceContext,
  buildExperienceProposalCommand,
  buildPromiseProof,
  buildPromiseProposalCommand,
  buildPromiseReview,
  buildReality,
  buildScope,
  buildVersionRetro,
  createSystemContext,
  evaluateVersion,
  findExpectation,
  listGoals,
  listProgressRecords,
  parseExperienceDraft,
  parsePromiseDraft,
  type BuildExperienceProposalResult,
  type BuildPromiseProposalResult,
  type BuildRequirementProposalResult,
  type ConvergeDraft,
  type ConvergePlan,
  type ExperienceContext,
  type ExperienceDraft,
  type PromiseDraft,
  type PromiseReview,
  type RealityProjection,
  type RequirementContext,
  type ScopeDecisionView,
  type VersionDraftPhase,
} from '@project-engine/core';
import { EntityLink, EntityLinks, openEntity } from '../components/EntityLink';
import { NodeDialog, type DialogField } from '../components/NodeDialog';
import { VersionEditDialog, type VersionEditValues } from '../components/VersionEditDialog';
import { PageHeader } from '../components/PageHeader';
import { ProgressCell, StatusPill, Tag } from '../components/Pills';
import {
  api,
  ApiError,
  type ExperienceScenario,
  type VersionQa,
} from '../lib/api';
import { formatDate, formatDateTime } from '../lib/format';
import { createGoalProgressResolver } from '../lib/goal-progress';
import { flattenItems } from '../data/workspace';
import { allVersionViews, canWrite, copyText, entityName, isDefectEntity, matches, nodeOptions, type PageProps } from './shared';
import { summarizeRetro } from './retro';
import {
  readRiskReviewContext,
  riskCountText,
  riskDispositionStatusLabel,
  riskSignalLabel,
  riskSignalTone,
} from './riskReview';
import { learnHintTone, learnSectionLabel, readLearnContext } from './learn';
import { deliveryJudgmentView } from './delivery';
import { parallelView, type ParallelView } from './parallel';
import { shiftView, type ShiftView } from './shift';
import {
  SOURCE_DRAFT_COMMAND,
  SOURCE_DRAFT_COMMAND_NOTE,
  SOURCE_READ_ONLY_NOTE,
  groupSourceViews,
  readSourceProjection,
  sourceChunkViews,
  sourceCoverageCountViews,
  sourceCoverageSummaryText,
  sourceEmptyText,
  sourceErrorText,
  sourceTruncationLines,
  unmappedChunkEmptyText,
  unmappedChunkViews,
  type SourceProjectionView,
} from './source';
import {
  INCEPTION_READ_ONLY_NOTE,
  inceptionErrorText,
  inceptionView,
  readInceptionContext,
} from './inception';
import {
  EMPTY_REALITY_DECLARATION_FORM,
  REALITY_HEURISTIC_LABEL,
  REALITY_HEURISTIC_TEXT,
  groupRealityHints,
  realityCodeCounts,
  realityDeclarationCommand,
  realityDeclarationFormError,
  realityEmptyState,
  realityEntryViews,
  type RealityDeclarationForm,
} from './reality';
import {
  ALIGNMENT_STATUS_LABEL,
  ALIGNMENT_STALE_REASON_LABEL,
  alignmentStatusTone,
} from './alignment';
import {
  SCOPE_TARGET_KIND_LABEL,
  scopeDecisionCommand,
  scopeDecisionDisplay,
  scopeDecisionFormError,
  scopeExplainedDrift,
  scopePanelEmpty,
  scopeResolutionOptions,
  scopeTargetKindOptions,
  scopeTargetOptions,
  type ScopeDecisionForm,
} from './scope';
import {
  COMPLETION_REQUIREMENT_TEXT,
  EMPTY_COMPLETION_POLICY_FORM,
  completionCloseCommands,
  completionOutcomeLabel,
  completionOutcomeTone,
  completionPolicyCommand,
  completionPolicyCommandText,
  completionPolicyFormError,
  completionPolicyHistory,
  completionPolicyPreview,
  completionPolicyRecordText,
  completionPolicySourceText,
  completionPolicySummaryText,
  completionRequirementSummaryText,
  toggleCompletionRequirement,
  type CompletionPolicyForm,
  type CompletionPolicyPreview,
} from './completion';
import {
  convergeCommandHints,
  convergeDraftView,
  convergePlanView,
} from './converge';
import {
  PLAN_REVIEW_READ_ONLY_NOTE,
  planReviewErrorText,
  planReviewView,
  readPlanReview,
  type PlanReviewView,
} from './planReview';
import {
  DRAFT_PHASE_LABEL,
  compileDraftPhase,
  draftApplyBlockedReason,
  draftBatchRequest,
  draftContextSkeletonText,
  draftContextText,
  draftContextView,
  draftFailureView,
  draftPhaseApplied,
  parseDraftText,
  previewDraftPhases,
  summarizeDraft,
  type DraftFailureView,
} from './draft';
import {
  promiseProofView,
  type PromiseProofView,
} from './proof';
import {
  groupPromiseFindings,
  groupPromiseHints,
  groupPromiseIssues,
  parsePromiseDraftText,
  promiseDraftContractLines,
  promiseDraftPreviewText,
  promiseFindingEmptyText,
  promiseHintEmptyText,
  promiseInactiveVersionText,
  promiseInquiryEmptyText,
  promiseIssueView,
  promiseMemoryEmptyText,
  promiseNoAlignmentText,
  promiseProposalSummaryLines,
  promiseQaAnswerText,
  promiseQaEmptyText,
  promiseQaStatusLabel,
  promiseVersionActive,
} from './promise';
import {
  experienceCountsSummary,
  experienceDeliveryText,
  experienceDraftContractLines,
  experienceDraftPreviewText,
  experienceDraftSummaryLines,
  experienceErrorSummary,
  experienceExpectationText,
  experienceInquiryEmptyText,
  experienceObservationEmptyText,
  experienceObservationViews,
  experienceProposalSummaryLines,
  groupExperienceHints,
  parseExperienceDraftText,
} from './experience';
import { experienceCoverView, type ExperienceCoverView } from './experience-cover';
import {
  groupRequirementEntries,
  parseRequirementDraftText,
  proposeRequirementDraft,
  readRequirementContext,
  requirementDraftContractLines,
  requirementDraftSkeleton,
  requirementDraftSummaryLines,
  requirementEmptyText,
  requirementErrorSummary,
  requirementExpectationText,
  requirementHintEmptyText,
  requirementHintViews,
  requirementProposalNotice,
  requirementProposalSummaryLines,
  requirementPromiseText,
  requirementTruncationLines,
} from './requirement';

type Tab = 'overview' | 'scenarios' | 'goals' | 'items' | 'records' | 'qa' | 'scope' | 'promise' | 'proof' | 'experience' | 'converge' | 'requirement' | 'source' | 'inception' | 'reality' | 'parallel' | 'shift' | 'completion' | 'plan-review' | 'draft';
type DialogKind = 'create-version' | 'add-goal' | 'edit-goal' | 'split-goal' | 'remove-goal' | null;
type Goal = ReturnType<typeof listGoals>[number];

interface ScenarioForm {
  editing: string | null;
  title: string;
  description: string;
  steps: string;
  goalRef: string;
  goalIds: string[];
  systemIds: string[];
}

interface QaForm {
  editing: string | null;
  question: string;
  answer: string;
  relatedRef: string;
  confirmed: boolean;
}

interface DraftOutcome {
  draftId: string;
  phases: Array<{
    phase: VersionDraftPhase;
    commands: number;
    startRevision: number;
    revision: number;
  }>;
  landed: VersionDraftPhase[];
}
const pct = (value: number | null) => (value === null ? null : Math.round(value * 100));
/** 目标名里的 v0.1 等版本前缀只是命名习惯，展示时去掉，不改数据。 */
const goalLabel = (name: string) => name.replace(/^v\d+(?:\.\d+)*\s*/i, '');

/** 版本管理：单个版本为目标 / 推进记录 / 实现事项 / 预期的聚合视图。 */
export function VersionsPage({
  workspace, me, query, onQuery, onCreateNode, onUpdateNode, onCommand, onRunCommands,
  onNavigate, onOpenSystem, followedGoalIds, onToggleGoalFollow, selectedNodeId, onReload,
}: PageProps) {
  const state = workspace.service.state;
  const versions = useMemo(() => allVersionViews(workspace), [workspace]);
  // 记住上次所在页签与版本：从详情返回时恢复到离开前的位置。
  const restore = (): { tab: Tab; versionId: string } => {
    try {
      const raw = sessionStorage.getItem('versions-view-state-v2');
      if (raw) {
        const parsed = JSON.parse(raw) as { tab?: Tab; versionId?: string };
        return { tab: parsed.tab ?? 'overview', versionId: parsed.versionId ?? '' };
      }
    } catch { /* 忽略损坏的缓存 */ }
    return { tab: 'overview', versionId: '' };
  };
  const [restored] = useState(restore);
  const [versionId, setVersionId] = useState(() => {
    // 从其他页面点版本过来时，URL 里的 node 就是这个版本；优先于上次停留位置。
    if (selectedNodeId && versions.some((version) => version.id === selectedNodeId)) return selectedNodeId;
    return restored.versionId;
  });
  const [tab, setTab] = useState<Tab>(restored.tab);
  useEffect(() => {
    if (selectedNodeId && versions.some((version) => version.id === selectedNodeId)) {
      setVersionId(selectedNodeId);
    }
  }, [selectedNodeId, versions]);
  useEffect(() => {
    try { sessionStorage.setItem('versions-view-state-v2', JSON.stringify({ tab, versionId })); } catch { /* 忽略 */ }
  }, [tab, versionId]);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [editingGoal, setEditingGoal] = useState<Goal | null>(null);
  const [scenarioForm, setScenarioForm] = useState<ScenarioForm | null>(null);
  const [qaForm, setQaForm] = useState<QaForm | null>(null);
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [relatedBusy, setRelatedBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [draftFileName, setDraftFileName] = useState<string | null>(null);
  const [draftFileError, setDraftFileError] = useState<string | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftFailure, setDraftFailure] = useState<DraftFailureView | null>(null);
  const [draftOutcome, setDraftOutcome] = useState<DraftOutcome | null>(null);
  const [scopeForm, setScopeForm] = useState<ScopeDecisionForm>({
    targetKind: 'clause',
    targetId: '',
    resolution: 'keep',
    reason: '',
  });
  const [scopeBusy, setScopeBusy] = useState(false);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [promiseDraftText, setPromiseDraftText] = useState('');
  const [promiseDraftError, setPromiseDraftError] = useState<string | null>(null);
  const [promisePreview, setPromisePreview] = useState<{
    revision: number;
    result: BuildPromiseProposalResult;
  } | null>(null);
  const [promiseNotice, setPromiseNotice] = useState<string | null>(null);
  const [experienceDraftText, setExperienceDraftText] = useState('');
  const [experienceDraftError, setExperienceDraftError] = useState<string | null>(null);
  const [experiencePreview, setExperiencePreview] = useState<{
    revision: number;
    result: BuildExperienceProposalResult;
  } | null>(null);
  const [experienceNotice, setExperienceNotice] = useState<string | null>(null);
  const [requirementDraftText, setRequirementDraftText] = useState('');
  const [requirementDraftError, setRequirementDraftError] = useState<string | null>(null);
  const [requirementPreview, setRequirementPreview] = useState<{
    revision: number;
    result: BuildRequirementProposalResult;
  } | null>(null);
  const [requirementNotice, setRequirementNotice] = useState<string | null>(null);
  const [declarationForm, setDeclarationForm] = useState<RealityDeclarationForm>(
    EMPTY_REALITY_DECLARATION_FORM,
  );
  const [declarationBusy, setDeclarationBusy] = useState(false);
  const [declarationError, setDeclarationError] = useState<string | null>(null);
  const [declarationNotice, setDeclarationNotice] = useState<string | null>(null);
  const [completionForm, setCompletionForm] = useState<CompletionPolicyForm>(
    EMPTY_COMPLETION_POLICY_FORM,
  );
  const [completionPreview, setCompletionPreview] = useState<CompletionPolicyPreview | null>(null);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const [completionNotice, setCompletionNotice] = useState<string | null>(null);
  const [completionBusy, setCompletionBusy] = useState(false);
  // 班次页签的波次选择：null 表示交给 core 选第一个可开工波次；切换版本时重置。
  const [shiftWave, setShiftWave] = useState<number | null>(null);
  const writable = canWrite(me.role);

  const selected = versions.find((v) => v.id === versionId) ?? versions[0] ?? null;
  // 未决复查：只读 risk-review/v1；generatedAt 注入项目时间，不读系统时钟。
  const riskReview = useMemo(
    () =>
      selected === null
        ? null
        : readRiskReviewContext(state, {
            generatedAt: state.project.updatedAt,
            version: selected.id,
          }),
    [state, selected?.id],
  );
  // 交付学习：只读 learn-context/v1；generatedAt 注入项目时间，limit 收紧页面展示。
  const learn = useMemo(
    () =>
      selected === null
        ? null
        : readLearnContext(state, {
            generatedAt: state.project.updatedAt,
            version: selected.id,
            limit: 5,
          }),
    [state, selected?.id],
  );
  const learnContext = learn?.context ?? null;
  const versionGoals = useMemo(
    () =>
      listGoals(state).filter(
        (g) => g.status !== 'cancelled' && g.scope === 'version' && g.versionId === selected?.id,
      ),
    [state, selected?.id],
  );
  const goals = useMemo(
    () => versionGoals.filter((g) => matches(query, g.name, g.content)),
    [versionGoals, query],
  );
  const allGoals = useMemo(() => listGoals(state), [state]);
  const goalIds = useMemo(() => new Set(versionGoals.map((g) => g.id)), [versionGoals]);
  const goalItemIds = useMemo(
    // 缺陷是独立域，目标即使历史上挂过缺陷，也不计入「实现事项」和进度。
    () => new Set(
      versionGoals.flatMap((g) => g.itemIds.filter((id) => !isDefectEntity(state.items[id]))),
    ),
    [versionGoals, state.items],
  );
  const versionItemIds = useMemo(
    () => new Set(
      (selected?.children ?? [])
        .filter((node) => !isDefectEntity(node))
        .map((node) => node.id),
    ),
    [selected],
  );
  // 目标可以挂任意事项。若某个事项属于其他版本，它不能被这版的目标「借」进来，
  // 否则实现事项会串版本、分母虚高；这里显式排除并单独提示。
  const parentOfItem = useMemo(
    () => new Map(state.itemParents.map((link) => [link.itemId, link.parentId])),
    [state.itemParents],
  );
  /**
   * 事项实际归属的版本：沿父链向上找到版本或项目根。
   * 只看直接父节点会把「版本 A 下的子事项」误算进版本 B 的目标范围。
   */
  const versionOwnerOf = useCallback((itemId: string): string | null => {
    let current = itemId;
    const seen = new Set<string>();
    while (current.length > 0 && !seen.has(current)) {
      seen.add(current);
      const parent = parentOfItem.get(current);
      if (!parent) return null;
      if (state.versions[parent]) return parent;
      current = parent;
    }
    return null;
  }, [parentOfItem, state.versions]);
  const crossVersionItemIds = useMemo(
    () => [...goalItemIds].filter((id) => {
      const owner = versionOwnerOf(id);
      return owner !== null && owner !== selected?.id;
    }),
    [goalItemIds, versionOwnerOf, selected?.id],
  );
  const crossVersionItems = useMemo(() => {
    const names = new Map(Object.values(state.versions).map((version) => [version.id, version.name]));
    return crossVersionItemIds.map((id) => ({
      id,
      name: entityName(state, id),
      versionName: names.get(versionOwnerOf(id) ?? '') ?? '其他版本',
    }));
  }, [crossVersionItemIds, state, versionOwnerOf]);
  const scopedGoalItemIds = useMemo(
    () => new Set([...goalItemIds].filter((id) => !crossVersionItemIds.includes(id))),
    [goalItemIds, crossVersionItemIds],
  );
  /** 每个事项的来源：版本直接拥有，或由哪些目标挂载。 */
  const itemSource = useMemo(() => {
    const map = new Map<string, string[]>();
    versionGoals.forEach((goal) => {
      goal.itemIds.forEach((id) => {
        const list = map.get(id) ?? [];
        list.push(goal.name);
        map.set(id, list);
      });
    });
    return map;
  }, [versionGoals]);
  // 实现事项 = 版本直接拥有的事项 + 版本目标挂载的事项（排除其他版本直接拥有的事项）。
  const versionItems = useMemo(() => {
    const index = new Map(
      flattenItems([workspace.service.itemTree()]).map((node) => [node.id, node]),
    );
    const ids = new Set<string>([...versionItemIds, ...scopedGoalItemIds]);
    return [...ids]
      .flatMap((id) => {
        const node = index.get(id);
        return node ? [node] : [];
      })
      .sort((a, b) => Number(a.status === 'completed') - Number(b.status === 'completed'));
  }, [workspace, versionItemIds, scopedGoalItemIds]);
  const records = useMemo(
    () =>
      listProgressRecords(state).filter(
        (r) =>
          r.goalDeltas.some((d) => goalIds.has(d.goalId)) ||
          versionItemIds.has(r.nodeId) ||
          scopedGoalItemIds.has(r.nodeId),
      ),
    [state, goalIds, versionItemIds, scopedGoalItemIds],
  );
  const visibleRecords = useMemo(
    () =>
      records.filter((record) =>
        matches(query, record.content, record.cognition, record.decisions, entityName(state, record.nodeId)),
      ),
    [records, query, state],
  );
  const expectation = selected ? findExpectation(state, 'version', selected.id) : undefined;
  const readiness = selected ? evaluateVersion(state, selected.id) : null;
  // 版本复盘与 CLI 同源：直接调用 core 的 retro/v1 投影，页面只做摘要展示。
  const retroSummary = useMemo(
    () =>
      selected
        ? summarizeRetro(
            buildVersionRetro(state, selected.id, { generatedAt: state.project.updatedAt }),
          )
        : null,
    [state, selected?.id],
  );
  // 交付判断包直接消费 core judgment/v1（版本）：页面只做只读摘要，不重算 blocking / 裁决状态。
  const deliveryJudgment = useMemo(
    () =>
      selected
        ? buildDeliveryJudgment(state, selected.id, { generatedAt: state.project.updatedAt })
        : null,
    [state, selected?.id],
  );
  const deliveryJudgmentCard = useMemo(
    () => (deliveryJudgment === null ? null : deliveryJudgmentView(deliveryJudgment)),
    [deliveryJudgment],
  );
  // 范围面板与 CLI 同源：只读 core 的 scope/v1 投影，页面不重算漂移或失效。
  const scope = useMemo(
    () =>
      selected
        ? buildScope(state, selected.id, { generatedAt: state.project.updatedAt })
        : null,
    [state, selected?.id],
  );
  // 完成契约与 CLI `rdhub policy` 同源：只在该页签打开时消费 completion-policy/v1 投影。
  const completionPolicy = useMemo(
    () =>
      selected && tab === 'completion' ? buildCompletionPolicy(state, selected.id) : null,
    [state, selected?.id, tab],
  );
  const completionHistory = useMemo(
    () =>
      selected && tab === 'completion'
        ? completionPolicyHistory(state.events, selected.id)
        : [],
    [state.events, selected?.id, tab],
  );
  // 并行开工与 CLI `rdhub parallel` 同源：只读 core 的 work-parallel/v1，
  // 页面只按波次分组展示，不重算波次、冲突或计数；只在当前页签构建。
  const parallelState = useMemo((): { view: ParallelView | null; error: string | null } => {
    if (!selected || tab !== 'parallel') return { view: null, error: null };
    try {
      return {
        view: parallelView(state, selected.id, {
          generatedAt: state.project.updatedAt,
          now: new Date().toISOString(),
        }),
        error: null,
      };
    } catch (caught) {
      return { view: null, error: describePromiseError(caught) };
    }
  }, [tab, state, selected?.id]);
  const parallel = parallelState.view;
  // 班次与 CLI `rdhub shift` / `rdhub shift report` 同源：只读 work-shift/v1 与 shift-report/v1，
  // 页面只做标签、分组与文案；generatedAt 注入项目更新时间，不读浏览器时钟；只在当前页签构建。
  const shiftState = useMemo((): { view: ShiftView | null; error: string | null } => {
    if (!selected || tab !== 'shift') return { view: null, error: null };
    try {
      return {
        view: shiftView(state, selected.id, {
          generatedAt: state.project.updatedAt,
          ...(shiftWave === null ? {} : { wave: shiftWave }),
        }),
        error: null,
      };
    } catch (caught) {
      return { view: null, error: describePromiseError(caught) };
    }
  }, [tab, state, selected?.id, shiftWave]);
  const shift = shiftState.view;
  const completionFormError = completionPolicyFormError(completionForm);
  useEffect(() => {
    if (!scope) return;
    const kind = scope.clauses.length > 0 ? 'clause' : 'goal';
    const first = scopeTargetOptions(scope, kind)[0] ?? null;
    setScopeForm({
      targetKind: kind,
      targetId: first?.targetId ?? '',
      resolution: 'keep',
      reason: '',
    });
    setScopeError(null);
    // 只跟版本切换重置；revision 变化（提交后刷新）时保留正在编辑的理由。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope?.version.id]);

  // 版本维度独立数据：体验场景与 Q&A
  const projectId = state.project.id;
  const [scenarios, setScenarios] = useState<ExperienceScenario[]>([]);
  const [qaEntries, setQaEntries] = useState<VersionQa[]>([]);
  const [relatedError, setRelatedError] = useState<string | null>(null);
  /** loading / error 必须和「确实没有数据」区分开，否则 0 条会被读成事实。 */
  const [relatedState, setRelatedState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');

  // 计划体检与 CLI `rdhub plan review` 同源：只读 core 的 plan-review/v1，
  // 页面只做标签、分组与文案；不重排、不重算信号，也不发写请求；只在当前页签构建。
  const planReviewState = useMemo((): {
    view: PlanReviewView | null;
    error: string | null;
  } => {
    if (!selected || tab !== 'plan-review') return { view: null, error: null };
    try {
      return {
        view: planReviewView(
          readPlanReview(state, selected.id, {
            generatedAt: state.project.updatedAt,
            scenarios,
            ...(qaEntries.length === 0 ? {} : { versionQa: qaEntries }),
          }),
        ),
        error: null,
      };
    } catch (caught) {
      return { view: null, error: planReviewErrorText(caught) };
    }
  }, [tab, state, selected?.id, scenarios, qaEntries]);
  const planReview = planReviewState.view;

  // 草案面板：解析、缺口与两阶段命令数都是纯函数结果；应用时只提交命令，不改 state。
  const draftParsed = useMemo(
    () => (draftText.trim().length === 0 ? null : parseDraftText(draftText)),
    [draftText],
  );
  const draft = draftParsed !== null && draftParsed.ok ? draftParsed.draft : null;
  const draftPreview = useMemo(
    () =>
      draft === null
        ? null
        : { gaps: summarizeDraft(state, draft), phases: previewDraftPhases(state, draft) },
    [draft, state],
  );
  const draftGate =
    draftPreview === null
      ? null
      : {
          writable,
          busy: draftBusy,
          blocking: draftPreview.gaps.blocking,
          structureCommands: draftPreview.phases.structure.commands,
          wiringCommands: draftPreview.phases.wiring.commands,
          structureApplied: draftPreview.phases.structure.applied,
          wiringApplied: draftPreview.phases.wiring.applied,
        };
  const draftBlockedReason = draftGate === null ? null : draftApplyBlockedReason(draftGate);

  // AI 拆解上下文：与 CLI 同一个核心函数；Q&A 来自本页已加载的版本数据。
  const draftContext = useMemo(
    () =>
      tab !== 'draft' || selected === null
        ? null
        : buildDraftContext(state, selected.id, {
            generatedAt: state.project.updatedAt,
            versionQa: qaEntries,
          }),
    [tab, state, selected?.id, qaEntries],
  );
  const draftContextCard = draftContext === null ? null : draftContextView(draftContext);
  // state 更新是异步的：ref 保证同一帧内的重复点击也只提交一次。
  const draftBusyRef = useRef(false);

  const onDraftFile = (file: File | undefined) => {
    if (!file) return;
    setDraftFileName(file.name);
    setDraftFileError(null);
    setDraftFailure(null);
    setDraftOutcome(null);
    void file
      .text()
      .then((content) => setDraftText(content))
      .catch((caught: unknown) =>
        setDraftFileError(
          `读取文件失败：${caught instanceof Error ? caught.message : String(caught)}`,
        ),
      );
  };

  /**
   * 两阶段依次提交：结构成功后重新拉取服务端状态，再按最新 revision 接线。
   * 失败时保留已落地阶段并展示服务端 code / 原因，绝不显示成功。
   */
  const applyDraft = () => {
    if (
      draft === null ||
      draftPreview === null ||
      draftBlockedReason !== null ||
      draftBusyRef.current
    ) {
      return;
    }
    draftBusyRef.current = true;
    setDraftBusy(true);
    setDraftFailure(null);
    setDraftOutcome(null);
    void (async () => {
      const landed: VersionDraftPhase[] = [];
      const phases: DraftOutcome['phases'] = [];
      let current = state;
      let phase: VersionDraftPhase = 'structure';
      try {
        const applied = draftPhaseApplied(current, draft);
        if (applied.structure) {
          landed.push('structure');
        } else {
          const commands = compileDraftPhase(current, draft, 'structure');
          if (commands.length > 0) {
            const result = await api.commandBatch(
              projectId,
              draftBatchRequest(draft, 'structure', commands, current.project.revision),
            );
            phases.push({
              phase: 'structure',
              commands: commands.length,
              startRevision: result.startRevision,
              revision: result.revision,
            });
            landed.push('structure');
            phase = 'wiring';
            current = await api.loadState(projectId);
          }
        }
        phase = 'wiring';
        if (draftPhaseApplied(current, draft).wiring) {
          landed.push('wiring');
        } else {
          const commands = compileDraftPhase(current, draft, 'wiring');
          if (commands.length > 0) {
            const result = await api.commandBatch(
              projectId,
              draftBatchRequest(draft, 'wiring', commands, current.project.revision),
            );
            phases.push({
              phase: 'wiring',
              commands: commands.length,
              startRevision: result.startRevision,
              revision: result.revision,
            });
            landed.push('wiring');
          }
        }
        setDraftOutcome({ draftId: draft.draftId, phases, landed });
        await onReload();
      } catch (caught) {
        setDraftFailure(draftFailureView(caught, phase, landed));
        if (landed.length > 0) {
          try {
            await onReload();
          } catch {
            // 重载失败不应覆盖服务端返回的主要失败原因。
          }
        }
      } finally {
        draftBusyRef.current = false;
        setDraftBusy(false);
      }
    })();
  };

  const loadRelated = useCallback(async () => {
    if (!selected) {
      setScenarios([]);
      setQaEntries([]);
      setRelatedState('ready');
      return;
    }
    setRelatedState('loading');
    try {
      const [scenarioRows, qaRows] = await Promise.all([
        api.listExperienceScenarios(projectId, selected.id),
        api.listVersionQa(projectId, selected.id),
      ]);
      setScenarios(scenarioRows);
      setQaEntries(qaRows);
      setRelatedError(null);
      setRelatedState('ready');
    } catch (caught) {
      setRelatedError(describeError(caught));
      setRelatedState('error');
    }
  }, [projectId, selected?.id]);

  useEffect(() => {
    void loadRelated();
  }, [loadRelated]);

  useEffect(() => {
    // 切换版本后旧草案与预演结果不再属于当前版本；只清展示，不改服务端事实。
    setPromiseDraftText('');
    setPromiseDraftError(null);
    setPromisePreview(null);
    setPromiseNotice(null);
  }, [selected?.id]);

  useEffect(() => {
    // 切换版本后旧草案与预演结果不再属于当前版本；只清展示，不改服务端事实。
    setExperienceDraftText('');
    setExperienceDraftError(null);
    setExperiencePreview(null);
    setExperienceNotice(null);
  }, [selected?.id]);

  useEffect(() => {
    // 切换版本后旧草案与预演结果不再属于当前版本；只清展示，不改服务端事实。
    setRequirementDraftText('');
    setRequirementDraftError(null);
    setRequirementPreview(null);
    setRequirementNotice(null);
  }, [selected?.id]);

  useEffect(() => {
    // 路径声明表单跟随版本切换清空；目标事项在渲染时回退到当前投影的第一条。
    setDeclarationForm(EMPTY_REALITY_DECLARATION_FORM);
    setDeclarationError(null);
    setDeclarationNotice(null);
  }, [selected?.id]);

  useEffect(() => {
    // 完成契约表单与预演结果属于当前版本；切换版本只清展示，不改服务端事实。
    setCompletionForm(EMPTY_COMPLETION_POLICY_FORM);
    setCompletionPreview(null);
    setCompletionError(null);
    setCompletionNotice(null);
  }, [selected?.id]);

  useEffect(() => {
    // 班次波次编号属于当前版本的投影；切换版本只清选择，不改服务端事实。
    setShiftWave(null);
  }, [selected?.id]);

  // 承诺答辩只读上下文直接消费 core promise-review/v1；Q&A 来自本页已加载的版本数据。
  // 非活跃版本显式空态：不构建上下文，也不提供记录提案入口。
  const promiseReviewState = useMemo((): {
    review: PromiseReview | null;
    error: string | null;
    inactive: string | null;
  } => {
    if (!selected) return { review: null, error: null, inactive: null };
    if (!promiseVersionActive(selected.status)) {
      return {
        review: null,
        error: null,
        inactive: promiseInactiveVersionText(selected.status),
      };
    }
    if (tab !== 'promise') return { review: null, error: null, inactive: null };
    try {
      return {
        review: buildPromiseReview(state, selected.id, {
          generatedAt: state.project.updatedAt,
          versionQa: qaEntries,
        }),
        error: null,
        inactive: null,
      };
    } catch (caught) {
      return { review: null, error: describePromiseError(caught), inactive: null };
    }
  }, [tab, state, selected?.id, selected?.status, qaEntries]);
  const promiseReview = promiseReviewState.review;

  // 草案框：JSON 语法由本页纯函数解析，结构与引用规则仍交给 core 的 parsePromiseDraft /
  // buildPromiseProposalCommand；这里只用于即时展示 draft issue 分组。
  const promiseDraftParsed = useMemo(
    () => parsePromiseDraftText(promiseDraftText),
    [promiseDraftText],
  );
  const promiseDraftCore = useMemo((): { draft: PromiseDraft | null; error: string | null } => {
    if (promiseDraftText.trim().length === 0) return { draft: null, error: null };
    if (!promiseDraftParsed.ok) return { draft: null, error: promiseDraftParsed.message };
    try {
      return { draft: parsePromiseDraft(promiseDraftParsed.draft), error: null };
    } catch (caught) {
      return { draft: null, error: describePromiseError(caught) };
    }
  }, [promiseDraftText, promiseDraftParsed]);
  const promiseDraftIssueGroups = useMemo(
    () => (promiseDraftCore.draft === null ? [] : groupPromiseIssues(promiseDraftCore.draft.issues)),
    [promiseDraftCore.draft],
  );
  const promiseFindingGroups = useMemo(
    () => (promiseReview === null ? [] : groupPromiseFindings(promiseReview.findings)),
    [promiseReview],
  );
  const promiseHintGroups = useMemo(
    () => (promiseReview === null ? [] : groupPromiseHints(promiseReview.hints)),
    [promiseReview],
  );

  // 承诺证明与 CLI `rdhub proof` 同源：直接消费 core promise-proof/v1，
  // 页面不重算 gap、严重度、上限或版本归属；只在当前页签构建，避免无谓开销。
  const proofState = useMemo((): { proof: PromiseProofView | null; error: string | null } => {
    if (!selected || tab !== 'proof') return { proof: null, error: null };
    try {
      return {
        proof: promiseProofView(
          buildPromiseProof(state, selected.id, { generatedAt: state.project.updatedAt }),
        ),
        error: null,
      };
    } catch (caught) {
      return { proof: null, error: describePromiseError(caught) };
    }
  }, [tab, state, selected?.id]);
  const proof = proofState.proof;

  // 收敛路径与 CLI `rdhub converge` 同源：直接消费 core converge/v1 与 converge-draft/v1，
  // 页面只分组展示，不重算阶段、严重度、上限或截断；只在当前页签构建。
  const convergeState = useMemo((): {
    plan: ConvergePlan | null;
    draft: ConvergeDraft | null;
    error: string | null;
  } => {
    if (!selected || tab !== 'converge') return { plan: null, draft: null, error: null };
    try {
      const options = {
        generatedAt: state.project.updatedAt,
        ...(qaEntries.length === 0 ? {} : { versionQa: qaEntries }),
      };
      return {
        plan: buildConverge(state, selected.id, options),
        draft: buildConvergeDraft(state, selected.id, options),
        error: null,
      };
    } catch (caught) {
      return { plan: null, draft: null, error: describePromiseError(caught) };
    }
  }, [tab, state, selected?.id, qaEntries]);
  const converge = useMemo(
    () => (convergeState.plan === null ? null : convergePlanView(convergeState.plan)),
    [convergeState.plan],
  );
  const convergeDraftSummary = useMemo(
    () => (convergeState.draft === null ? null : convergeDraftView(convergeState.draft)),
    [convergeState.draft],
  );
  const convergeCommands = useMemo(
    () => (selected ? convergeCommandHints(selected.id) : []),
    [selected?.id],
  );

  // 体验验收只读上下文直接消费 core experience-context/v1；页面不重算 outcome、上限或版本归属。
  const experienceContextState = useMemo((): {
    context: ExperienceContext | null;
    error: string | null;
  } => {
    if (!selected || tab !== 'experience') return { context: null, error: null };
    try {
      return {
        context: buildExperienceContext(state, selected.id, {
          generatedAt: state.project.updatedAt,
        }),
        error: null,
      };
    } catch (caught) {
      return { context: null, error: experienceErrorSummary(caught) };
    }
  }, [tab, state, selected?.id]);
  const experienceContext = experienceContextState.context;
  const experienceObservationRows = useMemo(
    () => (experienceContext === null ? [] : experienceObservationViews(experienceContext.observations)),
    [experienceContext],
  );
  const experienceHintGroups = useMemo(
    () => (experienceContext === null ? [] : groupExperienceHints(experienceContext.hints)),
    [experienceContext],
  );

  // 体验覆盖与 CLI `rdhub cover` 同源：直接调用 core 的 buildExperienceCoverage。
  // 页面只按场景分组展示，不重算 gap、严重度或进度；场景未加载完不计算，避免把加载中当成空场景。
  const experienceCoverState = useMemo((): {
    view: ExperienceCoverView | null;
    error: string | null;
  } => {
    if (!selected || tab !== 'experience' || relatedState !== 'ready') {
      return { view: null, error: null };
    }
    try {
      return {
        view: experienceCoverView(state, selected.id, scenarios, {
          generatedAt: state.project.updatedAt,
        }),
        error: null,
      };
    } catch (caught) {
      return { view: null, error: experienceErrorSummary(caught) };
    }
  }, [tab, state, selected?.id, scenarios, relatedState]);
  const experienceCover = experienceCoverState.view;

  // 需求论证只读上下文直接消费 core requirement-context/v1；页面不重算提示、上限或版本归属。
  const requirementState = useMemo((): {
    context: RequirementContext | null;
    error: string | null;
  } => {
    if (!selected || tab !== 'requirement') return { context: null, error: null };
    try {
      return {
        context: readRequirementContext(state, selected.id, {
          generatedAt: state.project.updatedAt,
          ...(qaEntries.length === 0 ? {} : { versionQa: qaEntries }),
        }),
        error: null,
      };
    } catch (caught) {
      return { context: null, error: requirementErrorSummary(caught) };
    }
  }, [tab, state, selected?.id, qaEntries]);
  const requirementContext = requirementState.context;
  const requirementGroups = useMemo(
    () => (requirementContext === null ? [] : groupRequirementEntries(requirementContext.requirements)),
    [requirementContext],
  );
  const requirementHints = useMemo(
    () => (requirementContext === null ? [] : requirementHintViews(requirementContext.hints)),
    [requirementContext],
  );
  const requirementTruncations = useMemo(
    () => (requirementContext === null ? [] : requirementTruncationLines(requirementContext)),
    [requirementContext],
  );
  const requirementEmpty = requirementContext === null ? null : requirementEmptyText(requirementContext);
  const requirementHintEmpty =
    requirementContext === null ? null : requirementHintEmptyText(requirementContext);
  const requirementDraftParsed = useMemo(
    () => parseRequirementDraftText(requirementDraftText),
    [requirementDraftText],
  );

  // 需求源头只读分节：同一投影 = source/v1 + source-coverage/v1；不重切、不重算覆盖。
  const sourceState = useMemo((): {
    view: SourceProjectionView | null;
    error: string | null;
  } => {
    if (!selected || tab !== 'source') return { view: null, error: null };
    try {
      return {
        view: readSourceProjection(state, selected.id, {
          generatedAt: state.project.updatedAt,
        }),
        error: null,
      };
    } catch (caught) {
      return { view: null, error: sourceErrorText(caught) };
    }
  }, [tab, state, selected?.id]);
  const sourceView = sourceState.view;
  const sourceGroups = useMemo(
    () => (sourceView === null ? [] : groupSourceViews(sourceView.sources, sourceView.coverage)),
    [sourceView],
  );
  const sourceCounts = useMemo(
    () => (sourceView === null ? [] : sourceCoverageCountViews(sourceView.coverage)),
    [sourceView],
  );
  const sourceChunks = useMemo(
    () => (sourceView === null ? [] : sourceChunkViews(sourceView.coverage)),
    [sourceView],
  );
  const sourceUnmapped = useMemo(
    () => (sourceView === null ? [] : unmappedChunkViews(sourceView.coverage)),
    [sourceView],
  );
  const sourceTruncations = useMemo(
    () => (sourceView === null ? [] : sourceTruncationLines(sourceView.coverage)),
    [sourceView],
  );
  const sourceEmpty = sourceView === null ? null : sourceEmptyText(sourceView.coverage);
  const sourceUnmappedEmpty =
    sourceView === null ? null : unmappedChunkEmptyText(sourceView.coverage);

  // 开题只读分节：同一投影 = inception-context/v1；不重排、不重算截断或提示。
  const inceptionState = useMemo((): {
    view: ReturnType<typeof inceptionView> | null;
    error: string | null;
  } => {
    if (!selected || tab !== 'inception') return { view: null, error: null };
    try {
      return {
        view: inceptionView(
          readInceptionContext(state, selected.id, { generatedAt: state.project.updatedAt }),
        ),
        error: null,
      };
    } catch (caught) {
      return { view: null, error: inceptionErrorText(caught) };
    }
  }, [tab, state, selected?.id]);
  const inception = inceptionState.view;

  // 工程现实与 CLI 同源：只读 core 的 reality/v1，按版本子树对账路径声明与既有事实。
  // 页面只分组展示，所有提示都是启发式的，不进入门禁；只在当前页签构建。
  const realityState = useMemo((): {
    reality: RealityProjection | null;
    error: string | null;
  } => {
    if (!selected || tab !== 'reality') return { reality: null, error: null };
    try {
      return { reality: buildReality(state, { versionId: selected.id }), error: null };
    } catch (caught) {
      return { reality: null, error: describePromiseError(caught) };
    }
  }, [tab, state, selected?.id]);
  const reality = realityState.reality;
  const realityCodeCountViews = useMemo(
    () => (reality === null ? [] : realityCodeCounts(reality)),
    [reality],
  );
  const realityHintGroups = useMemo(
    () => (reality === null ? [] : groupRealityHints(reality)),
    [reality],
  );
  const realityEntries = useMemo(
    () => (reality === null ? [] : realityEntryViews(reality)),
    [reality],
  );
  const realityEmpty = reality === null ? null : realityEmptyState(reality);

  // 草案框：JSON 语法由本页纯函数解析，结构与引用规则仍交给 core 的
  // parseExperienceDraft / buildExperienceProposalCommand；这里只用于即时展示摘要。
  const experienceDraftParsed = useMemo(
    () => parseExperienceDraftText(experienceDraftText),
    [experienceDraftText],
  );
  const experienceDraftCore = useMemo((): {
    draft: ExperienceDraft | null;
    error: string | null;
  } => {
    if (experienceDraftText.trim().length === 0) return { draft: null, error: null };
    if (!experienceDraftParsed.ok) return { draft: null, error: experienceDraftParsed.message };
    try {
      return { draft: parseExperienceDraft(experienceDraftParsed.draft), error: null };
    } catch (caught) {
      return { draft: null, error: experienceErrorSummary(caught) };
    }
  }, [experienceDraftText, experienceDraftParsed]);

  /**
   * 预演草案：与 CLI `experience propose --dry-run` 同源，直接调用
   * core 的 buildExperienceProposalCommand；只读，不修改 state / 不写事件。
   */
  const previewExperienceProposal = () => {
    if (!selected) return;
    const parsed = parseExperienceDraftText(experienceDraftText);
    if (!parsed.ok) {
      setExperiencePreview(null);
      setExperienceDraftError(parsed.message);
      setExperienceNotice(null);
      return;
    }
    try {
      const result = buildExperienceProposalCommand(
        state,
        { draft: parsed.draft, proposalId: newExperienceProposalId() },
        createSystemContext({ actor: { id: me.id, type: 'user' } }),
      );
      setExperiencePreview({ revision: state.project.revision, result });
      setExperienceDraftError(null);
      setExperienceNotice(null);
    } catch (caught) {
      setExperiencePreview(null);
      setExperienceDraftError(experienceErrorSummary(caught));
      setExperienceNotice(null);
    }
  };

  /** 记录提案：只提交预演得到的既有 record_proposal 命令，走页面统一的 onCommand。 */
  const recordExperienceProposal = () => {
    if (!selected) return;
    if (experiencePreview === null || !experiencePreview.result.ok || !writable) return;
    if (experiencePreview.revision !== state.project.revision) {
      setExperienceDraftError(
        `revision 已从 ${experiencePreview.revision} 前进到 ${state.project.revision}，请重新预演`,
      );
      return;
    }
    onCommand(experiencePreview.result.command);
    setExperienceNotice(
      `已提交提案 ${experiencePreview.result.proposalId}；批准与应用在「预审提案」中进行。`,
    );
    setExperiencePreview(null);
    setExperienceDraftError(null);
  };

  /**
   * 预演需求草案：与 CLI `requirement propose --dry-run` 同源，
   * 直接调用 core 的 buildRequirementProposalCommand；只读，不修改 state / 不写事件。
   */
  const previewRequirementProposal = () => {
    if (!selected) return;
    const outcome = proposeRequirementDraft(state, {
      text: requirementDraftText,
      proposalId: newRequirementProposalId(),
      context: createSystemContext({ actor: { id: me.id, type: 'user' } }),
      ...(qaEntries.length === 0 ? {} : { versionQa: qaEntries }),
    });
    if (!outcome.ok) {
      setRequirementPreview(null);
      setRequirementDraftError(
        outcome.code === null ? outcome.message : `${outcome.code}：${outcome.message}`,
      );
      setRequirementNotice(null);
      return;
    }
    setRequirementPreview({ revision: state.project.revision, result: outcome.result });
    setRequirementDraftError(null);
    setRequirementNotice(null);
  };

  /**
   * 记录提案：只提交预演得到的既有 record_proposal 命令。
   * 成功后才显示提案 id 与待批状态；失败保留服务端原因，绝不显示为已成案。
   */
  const recordRequirementProposal = () => {
    if (!selected) return;
    if (requirementPreview === null || !requirementPreview.result.ok || !writable) return;
    if (requirementPreview.revision !== state.project.revision) {
      setRequirementDraftError(
        `revision 已从 ${requirementPreview.revision} 前进到 ${state.project.revision}，请重新预演`,
      );
      return;
    }
    const { command, proposalId } = requirementPreview.result;
    setRequirementPreview(null);
    setRequirementDraftError(null);
    setRequirementNotice(null);
    void onRunCommands([command])
      .then(() => setRequirementNotice(requirementProposalNotice(proposalId)))
      .catch((caught: unknown) => setRequirementDraftError(requirementErrorSummary(caught)));
  };

  /**
   * 预演草案：与 CLI `promise propose --dry-run` 同源，直接调用
   * core 的 buildPromiseProposalCommand；只读，不修改 state / 不写事件。
   */
  const previewPromiseProposal = () => {
    if (!selected || !promiseVersionActive(selected.status)) return;
    const parsed = parsePromiseDraftText(promiseDraftText);
    if (!parsed.ok) {
      setPromisePreview(null);
      setPromiseDraftError(parsed.message);
      setPromiseNotice(null);
      return;
    }
    try {
      const result = buildPromiseProposalCommand(
        state,
        { draft: parsed.draft, proposalId: newPromiseProposalId(), versionQa: qaEntries },
        createSystemContext({ actor: { id: me.id, type: 'user' } }),
      );
      setPromisePreview({ revision: state.project.revision, result });
      setPromiseDraftError(null);
      setPromiseNotice(null);
    } catch (caught) {
      setPromisePreview(null);
      setPromiseDraftError(describePromiseError(caught));
      setPromiseNotice(null);
    }
  };

  /** 记录提案：只提交预演得到的既有 record_proposal 命令，走页面统一的 onCommand。 */
  const recordPromiseProposal = () => {
    if (!selected || !promiseVersionActive(selected.status)) return;
    if (promisePreview === null || !promisePreview.result.ok || !writable) return;
    if (promisePreview.revision !== state.project.revision) {
      setPromiseDraftError(
        `revision 已从 ${promisePreview.revision} 前进到 ${state.project.revision}，请重新预演`,
      );
      return;
    }
    onCommand(promisePreview.result.command);
    setPromiseNotice(
      `已提交提案 ${promisePreview.result.proposalId}；批准与应用在「预审提案」中进行。`,
    );
    setPromisePreview(null);
    setPromiseDraftError(null);
  };

  const openGoalDialog = (kind: DialogKind, goal?: Goal) => {
    setError(null);
    setEditingGoal(goal ?? null);
    setDialog(kind);
  };

  const openScenarioForm = (item?: ExperienceScenario) => {
    setScenarioForm({
      editing: item?.id ?? null,
      title: item?.title ?? '',
      description: item?.description ?? '',
      steps: item?.steps.join('\n') ?? '',
      goalRef: item?.goalRef ?? '',
      goalIds: item ? scenarioGoalIds(item) : [],
      systemIds: item ? scenarioSystemIds(item) : [],
    });
    setRelatedError(null);
  };

  const saveScenario = () => {
    if (!selected || !scenarioForm || !scenarioForm.title.trim()) {
      setRelatedError('请填写场景标题');
      return;
    }
    setRelatedBusy(true);
    void (async () => {
      try {
        const input = {
          versionId: selected.id,
          title: scenarioForm.title.trim(),
          description: scenarioForm.description.trim(),
          steps: scenarioForm.steps.split('\n').map((step) => step.trim()).filter(Boolean),
          goalRef: scenarioForm.goalRef.trim(),
          goalIds: scenarioForm.goalIds,
          systemIds: scenarioForm.systemIds,
        };
        if (scenarioForm.editing) {
          await api.updateExperienceScenario(projectId, scenarioForm.editing, input);
        } else {
          await api.createExperienceScenario(projectId, input);
        }
        await loadRelated();
        setScenarioForm(null);
      } catch (caught) {
        setRelatedError(describeError(caught));
      } finally {
        setRelatedBusy(false);
      }
    })();
  };

  const removeScenario = (item: ExperienceScenario) => {
    if (!window.confirm(`删除体验场景「${item.title}」？`)) return;
    setRelatedBusy(true);
    void (async () => {
      try {
        await api.deleteExperienceScenario(projectId, item.id);
        await loadRelated();
      } catch (caught) {
        setRelatedError(describeError(caught));
      } finally {
        setRelatedBusy(false);
      }
    })();
  };

  const openQaForm = (entry?: VersionQa) => {
    setQaForm({
      editing: entry?.id ?? null,
      question: entry?.question ?? '',
      answer: entry?.answer ?? '',
      relatedRef: entry?.relatedRef ?? '',
      confirmed: entry?.confirmed ?? false,
    });
    setRelatedError(null);
  };

  const saveQa = () => {
    if (!selected || !qaForm || !qaForm.question.trim()) {
      setRelatedError('请填写问题');
      return;
    }
    setRelatedBusy(true);
    void (async () => {
      try {
        const input = {
          versionId: selected.id,
          question: qaForm.question.trim(),
          answer: qaForm.answer.trim(),
          relatedRef: qaForm.relatedRef.trim(),
          confirmed: qaForm.confirmed,
        };
        if (qaForm.editing) {
          await api.updateVersionQa(projectId, qaForm.editing, input);
        } else {
          await api.createVersionQa(projectId, input);
        }
        await loadRelated();
        setQaForm(null);
      } catch (caught) {
        setRelatedError(describeError(caught));
      } finally {
        setRelatedBusy(false);
      }
    })();
  };

  const toggleQaConfirm = (entry: VersionQa) => {
    if (!writable) return;
    setRelatedBusy(true);
    void (async () => {
      try {
        await api.updateVersionQa(projectId, entry.id, { confirmed: !entry.confirmed });
        await loadRelated();
      } catch (caught) {
        setRelatedError(describeError(caught));
      } finally {
        setRelatedBusy(false);
      }
    })();
  };

  const removeQa = (entry: VersionQa) => {
    if (!writable || !window.confirm(`删除这条 Q&A？\n${entry.question}`)) return;
    setRelatedBusy(true);
    void (async () => {
      try {
        await api.deleteVersionQa(projectId, entry.id);
        await loadRelated();
      } catch (caught) {
        setRelatedError(describeError(caught));
      } finally {
        setRelatedBusy(false);
      }
    })();
  };

  const [expectText, setExpectText] = useState('');
  const [expectReason, setExpectReason] = useState('');

  // 版本交付是一句话描述（存 versions.description），不关联目标/事项，也不跟踪完成度。
  const deliveryText = selected?.goal?.trim() ?? '';

  // 首屏摘要 / 页签计数：全部来自事实，不额外维护数字。
  const estimatePct = pct(readiness?.estimatedProgress ?? null);
  const readinessNotes = readiness?.notes ?? [];
  const itemDone = versionItems.filter((node) => node.status === 'completed').length;
  const itemDoing = versionItems.filter((node) =>
    ['in_progress', 'review', 'paused'].includes(node.status),
  ).length;
  const itemTodo = versionItems.filter((node) =>
    ['not_started', 'draft'].includes(node.status),
  ).length;
  const resolveGoalProgress = useMemo(() => createGoalProgressResolver(state), [state]);
  // 目标没有全部估算时，版本进度用「事项完成度」兜底，保证首屏永远有可解释的数字。
  const versionItemTotal = versionItems.filter((node) => node.status !== 'cancelled').length;
  const itemCompletionPct = versionItemTotal > 0
    ? Math.round((itemDone / versionItemTotal) * 100)
    : null;
  const heroPct = estimatePct ?? itemCompletionPct;
  const heroUsesItems = estimatePct === null && itemCompletionPct !== null;
  const readyLabel = selected
    ? !expectation
      ? '未评估'
      : selected.ready
        ? '已就绪'
        : '未就绪'
    : '—';
  // 版本验收先看「有多少目标真正走到终点」，而不是所有目标进度的平均值。
  const goalsAtEnd = readiness?.goals.filter((goal) => (goal.progress ?? 0) >= 1).length ?? 0;
  /** 场景/Q&A 是异步数据：加载中或失败时不能把 0 当成事实。 */
  const relatedReady = relatedState === 'ready';
  const qaOpen = relatedReady ? qaEntries.filter((entry) => !entry.confirmed).length : null;
  const visibleScenarios = useMemo(
    () => scenarios.filter((item) => matches(query, item.title, item.description, ...item.steps)),
    [scenarios, query],
  );
  const visibleItems = useMemo(
    () => versionItems.filter((node) => matches(query, node.name, node.goal)),
    [versionItems, query],
  );
  const visibleQa = useMemo(
    () => qaEntries.filter((entry) => matches(query, entry.question, entry.answer, entry.relatedRef)),
    [qaEntries, query],
  );
  const requestedScenario =
    scenarios.find((item) => item.id === activeScenarioId) ?? scenarios[0] ?? null;
  const activeScenario =
    visibleScenarios.find((item) => item.id === requestedScenario?.id) ??
    visibleScenarios[0] ??
    null;

  const goalsOfScenario = (item: ExperienceScenario) => {
    const ids: string[] = item.goalIds?.length
      ? item.goalIds
      : item.goalId
        ? [item.goalId]
        : [];
    return ids
      .map((id) => allGoals.find((goal) => goal.id === id))
      .filter((goal): goal is Goal => goal !== undefined);
  };
  /**
   * 场景完成进度 = 关联目标进度的加权平均（按目标挂载事项数加权，避免小目标拉平整体）。
   * 没有关联目标时返回 null，界面必须显示「无法计算」，不能伪装成 0%。
   */
  const scenarioProgress = (item: ExperienceScenario): {
    pct: number | null;
    done: number;
    total: number;
  } => {
    const linked = goalsOfScenario(item);
    if (linked.length === 0) return { pct: null, done: 0, total: 0 };
    let sum = 0;
    let weight = 0;
    let done = 0;
    for (const goal of linked) {
      const info = resolveGoalProgress(goal.id);
      const goalWeight = Math.max(
        1,
        goal.itemIds.filter((id) => !isDefectEntity(state.items[id])).length,
      );
      sum += info.progress * goalWeight;
      weight += goalWeight;
      if (goal.status === 'completed' || info.progress >= 1) done += 1;
    }
    return {
      pct: weight > 0 ? Math.round((sum / weight) * 100) : null,
      done,
      total: linked.length,
    };
  };
  const systemsOfScenario = (item: ExperienceScenario) => {
    const itemIds = new Set(goalsOfScenario(item).flatMap((goal) => goal.itemIds));
    return [
      ...new Set(
        state.systemLinks
          .filter((link) => link.itemId && itemIds.has(link.itemId))
          .map((link) => link.systemId),
      ),
    ];
  };
  const scenarioGoalIds = (item: ExperienceScenario): string[] =>
    item.goalIds?.length ? item.goalIds : item.goalId ? [item.goalId] : [];
  /** systemIdsExplicit=false 时继续用目标推导；一旦显式维护，空列表也表示「没有系统」。 */
  const scenarioSystemIds = (item: ExperienceScenario): string[] =>
    item.systemIdsExplicit
      ? item.systemIds
      : [...new Set([...item.systemIds, ...systemsOfScenario(item)])];
  const patchScenario = (
    item: ExperienceScenario,
    patch: { goalIds?: string[]; systemIds?: string[] },
  ) => {
    setRelatedBusy(true);
    void (async () => {
      try {
        await api.updateExperienceScenario(projectId, item.id, patch);
        await loadRelated();
      } catch (caught) {
        setRelatedError(describeError(caught));
      } finally {
        setRelatedBusy(false);
      }
    })();
  };
  const activeGoalIds = activeScenario ? scenarioGoalIds(activeScenario) : [];
  const activeSystemIds = activeScenario ? scenarioSystemIds(activeScenario) : [];
  const activeProgress = activeScenario ? scenarioProgress(activeScenario) : null;
  const addGoalToScenario = (goalId: string) => {
    if (!activeScenario) return;
    patchScenario(activeScenario, { goalIds: [...new Set([...activeGoalIds, goalId])] });
  };
  const removeGoalFromScenario = (goalId: string) => {
    if (!activeScenario) return;
    patchScenario(activeScenario, { goalIds: activeGoalIds.filter((id) => id !== goalId) });
  };
  const addSystemToScenario = (systemId: string) => {
    if (!activeScenario) return;
    patchScenario(activeScenario, { systemIds: [...new Set([...activeSystemIds, systemId])] });
  };
  const removeSystemFromScenario = (systemId: string) => {
    if (!activeScenario) return;
    patchScenario(activeScenario, { systemIds: activeSystemIds.filter((id) => id !== systemId) });
  };
  const goalAddOptions = versionGoals
    .filter((goal) => !activeGoalIds.includes(goal.id))
    .map((goal) => ({ id: goal.id, label: goalLabel(goal.name) }));
  const systemAddOptions = Object.values(state.systems)
    .filter((system) =>
      system.deletedAt === null &&
      system.status !== 'cancelled' &&
      !activeSystemIds.includes(system.id),
    )
    .map((system) => ({ id: system.id, label: system.name }));

  // 编辑弹窗：目标/系统用 chip 选择器，不用原生多选框。
  const formGoalIds = scenarioForm?.goalIds ?? [];
  const formSystemIds = scenarioForm?.systemIds ?? [];
  const goalNameById = new Map(versionGoals.map((goal) => [goal.id, goalLabel(goal.name)]));
  const formGoalSelected = formGoalIds.map((id) => ({ id, label: goalNameById.get(id) ?? id }));
  const formGoalOptions = versionGoals
    .filter((goal) => !formGoalIds.includes(goal.id))
    .map((goal) => ({ id: goal.id, label: goalLabel(goal.name) }));
  const formSystemOptions = Object.values(state.systems)
    .filter((system) =>
      (system.deletedAt === null && system.status !== 'cancelled') ||
      formSystemIds.includes(system.id),
    )
    .map((system) => ({ id: system.id, label: system.name }));
  const formSystemSelected = formSystemIds.map((id) => {
    const system = state.systems[id];
    return { id, label: system?.name ?? id };
  });
  const formSystemAddOptions = formSystemOptions.filter((option) => !formSystemIds.includes(option.id));

  // 场景-目标覆盖：验收时要能回答「每个体验是否都有目标承载」。
  const coveredGoalIds = new Set(
    scenarios.flatMap((item) => goalsOfScenario(item).map((goal) => goal.id)),
  );
  const uncoveredGoals = versionGoals.filter((goal) => !coveredGoalIds.has(goal.id));
  const scenariosWithoutGoal = scenarios.filter((item) => goalsOfScenario(item).length === 0);
  const scenarioCountOfGoal = (goalId: string) => scenarios.filter(
    (item) => goalsOfScenario(item).some((goal) => goal.id === goalId),
  ).length;

  const openDialog = (kind: DialogKind) => { setError(null); setEditingGoal(null); setDialog(kind); };
  const [editing, setEditing] = useState(false);
  const openEditVersion = () => { setError(null); setEditing(true); };

  const createFields: DialogField[] = [
    { key: 'name', label: '版本名称', required: true, placeholder: '如 v0.5 公测' },
    { key: 'delivery', label: '版本交付（一句话）', placeholder: '完成这一版，玩家能……' },
  ];
  // 目标只能挂本版可解释的事项：其他版本拥有的事项不出现在备选里（编辑旧数据时保留）。
  const itemOptions = nodeOptions(
    workspace.service.itemTree(),
    (node) => node.type !== 'version' && node.type !== 'system' && node.type !== 'defect_group' && node.type !== 'defect',
  )
    .filter((option) => {
      const owner = versionOwnerOf(option.id);
      return owner === null || owner === selected?.id;
    })
    .map((option) => ({ value: option.id, label: option.label }));
  const goalFields = (goal?: Goal): DialogField[] => {
    const keepIds = new Set(goal?.itemIds ?? []);
    const options = [
      ...itemOptions,
      ...nodeOptions(
        workspace.service.itemTree(),
        (node) => {
          if (!keepIds.has(node.id)) return false;
          const owner = versionOwnerOf(node.id);
          return owner !== null && owner !== selected?.id;
        },
      ).map((option) => ({ value: option.id, label: `${option.label}（其他版本）` })),
      // 历史目标可能挂过缺陷：保留选项，避免保存时静默丢关联；它不会计入事项。
      ...nodeOptions(
        workspace.service.itemTree(),
        (node) => keepIds.has(node.id) && node.type === 'defect',
      ).map((option) => ({ value: option.id, label: `${option.label}（缺陷，不计入事项）` })),
    ];
    return [
      { key: 'name', label: '目标名称', required: true, initial: goal?.name ?? '', placeholder: '如 首章节奏与防卡死回归' },
      { key: 'content', label: '目标内容', type: 'textarea', initial: goal?.content ?? '' },
      {
        key: 'itemIds', label: '关联事项', type: 'multi', options,
        initial: goal?.itemIds.join(',') ?? '', hint: '目标可挂在多个事项上；聚合目标可以不挂事项。',
      },
      {
        key: 'kind', label: '类型', type: 'select', initial: goal?.kind ?? 'implementation',
        options: [
          { value: 'implementation', label: '实现性' },
          { value: 'exploration', label: '探索性' },
        ],
      },
    ];
  };
  const dialogConfig = ((): { title: string; submitLabel: string; fields: DialogField[] } | null => {
    if (!dialog) return null;
    if (dialog === 'create-version') {
      return { title: '新建版本', submitLabel: '创建版本', fields: createFields };
    }
    if (dialog === 'add-goal') {
      return { title: '新增版本目标', submitLabel: '创建目标', fields: goalFields() };
    }
    if (dialog === 'edit-goal') {
      return {
        title: '编辑目标', submitLabel: '保存修改',
        fields: [
          ...goalFields(editingGoal ?? undefined),
          { key: 'reason', label: '调整原因', type: 'textarea' },
        ],
      };
    }
    if (dialog === 'split-goal') {
      return {
        title: `拆分子目标 · ${editingGoal?.name ?? ''}`, submitLabel: '创建子目标',
        fields: goalFields(),
      };
    }
    return {
      title: '移除目标', submitLabel: '确认移除',
      fields: [
        { key: 'removalKind', label: '移除原因', type: 'select', initial: 'redirected', options: [
          { value: 'redirected', label: '方向调整，不再追求' },
          { value: 'achieved', label: '目标已达成' },
        ] },
        { key: 'reason', label: '补充说明', type: 'textarea', required: true },
      ],
    };
  })();

  const submit = (values: Record<string, string>) => {
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const itemIds = (values['itemIds'] ?? '').split(',').map((id) => id.trim()).filter(Boolean);
        const kind = values['kind'] === 'exploration' ? 'exploration' : 'implementation';
        if (dialog === 'create-version') {
          await onCreateNode({
            type: 'version',
            name: values['name']?.trim() ?? '',
            parentId: workspace.service.rootId,
            goal: values['delivery']?.trim() || undefined,
          });
        } else if (dialog === 'add-goal' && selected) {
          onCommand({
            type: 'create_goal',
            name: values['name']?.trim() ?? '',
            content: values['content']?.trim() || values['name']?.trim() || '',
            scope: 'version',
            versionId: selected.id,
            kind,
            itemIds,
          });
        } else if ((dialog === 'edit-goal' || dialog === 'split-goal') && editingGoal) {
          if (!values['name']?.trim() || !values['content']?.trim()) return;
          if (dialog === 'edit-goal') {
            onCommand({
              type: 'update_goal',
              goalId: editingGoal.id,
              patch: {
                name: values['name'].trim(),
                content: values['content'].trim(),
                itemIds,
                kind,
              },
              reason: values['reason']?.trim() || undefined,
            });
          } else {
            onCommand({
              type: 'create_goal',
              parentGoalId: editingGoal.id,
              name: values['name'].trim(),
              content: values['content'].trim(),
              scope: editingGoal.scope,
              versionId: editingGoal.versionId,
              kind,
              itemIds,
            });
          }
        } else if (dialog === 'remove-goal' && editingGoal && values['reason']?.trim()) {
          onCommand({
            type: 'delete_goal',
            goalId: editingGoal.id,
            reason: values['reason'].trim(),
            removalKind: values['removalKind'] === 'achieved' ? 'achieved' : 'redirected',
          });
        }
        setDialog(null);
        setEditingGoal(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  const submitExpectation = () => {
    if (!selected || !expectText.trim()) return;
    onCommand({
      type: 'set_version_expectation',
      versionId: selected.id,
      expectation: expectText.trim(),
      reason: expectReason.trim() || undefined,
    });
    setExpectText('');
    setExpectReason('');
  };

  const submitEditVersion = async (values: VersionEditValues) => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      // 版本说明就是一句话版本交付，写回 versions.description（领域层映射为 goal）。
      await onUpdateNode(selected.id, {
        name: values.name,
        goal: values.delivery,
      });
      if (values.status !== selected.status) {
        onCommand({ type: 'change_status', nodeId: selected.id, to: values.status });
      }
      setEditing(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  // 表单选项与快照全部来自 scope/v1 投影；select 的当前值也要在投影里存在。
  const scopeClauseOptions = scope ? scopeTargetOptions(scope, 'clause') : [];
  const scopeGoalOptions = scope ? scopeTargetOptions(scope, 'goal') : [];
  const scopeTargets = scopeForm.targetKind === 'clause' ? scopeClauseOptions : scopeGoalOptions;
  const scopeTargetId = scopeTargets.some((option) => option.targetId === scopeForm.targetId)
    ? scopeForm.targetId
    : (scopeTargets[0]?.targetId ?? '');
  const scopeDraft: ScopeDecisionForm = { ...scopeForm, targetId: scopeTargetId };
  const scopeExplained = scope ? scopeExplainedDrift(scope) : [];
  const scopeEmpty = scope ? scopePanelEmpty(scope) : null;
  const scopeKindChoices = scopeTargetKindOptions();
  const scopeResolutionChoices = scopeResolutionOptions();
  // 表单里的目标事项可能已不在投影里（版本切换 / 事项删除）：回退到第一条，绝不提交幽灵 id。
  const declarationItemId =
    reality !== null && reality.entries.some((entry) => entry.itemId === declarationForm.itemId)
      ? declarationForm.itemId
      : (reality?.entries[0]?.itemId ?? '');
  const declarationDraft: RealityDeclarationForm = {
    ...declarationForm,
    itemId: declarationItemId,
  };

  const submitScopeDecision = () => {
    if (!scope) return;
    const invalid = scopeDecisionFormError(scope, scopeDraft);
    if (invalid !== null) {
      setScopeError(invalid);
      return;
    }
    setScopeBusy(true);
    setScopeError(null);
    void onRunCommands([scopeDecisionCommand(scope, scopeDraft)])
      .then(() => {
        setScopeForm((current) => ({ ...current, reason: '' }));
      })
      .catch((caught: unknown) => {
        setScopeError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        setScopeBusy(false);
      });
  };

  /**
   * 声明路径：只提交一条 declare_item_paths，经 commandBatch 落库。
   * 成功后清空路径与理由、保留事项；失败保留服务端原因，绝不显示为已声明。
   */
  const submitPathDeclaration = () => {
    if (!reality || !writable) return;
    const invalid = realityDeclarationFormError(declarationDraft, reality);
    if (invalid !== null) {
      setDeclarationError(invalid);
      setDeclarationNotice(null);
      return;
    }
    setDeclarationBusy(true);
    setDeclarationError(null);
    setDeclarationNotice(null);
    void (async () => {
      try {
        const command = realityDeclarationCommand(declarationDraft);
        const result = await api.commandBatch(projectId, { commands: [command] });
        setDeclarationNotice(
          `已声明 ${declarationDraft.itemId} 的路径：revision ${result.startRevision} → ${result.revision}；事实以刷新后的对账为准。`,
        );
        setDeclarationForm({
          itemId: declarationDraft.itemId,
          pathsText: '',
          reason: '',
        });
      } catch (caught) {
        setDeclarationError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setDeclarationBusy(false);
      }
      // 成功读回对账；失败也刷新一次，纠正可能落后的本地状态；不自动重试。
      await onReload().catch((caught: unknown) => {
        setDeclarationError(caught instanceof Error ? caught.message : String(caught));
      });
    })();
  };

  /** 本地预演完成契约：走 core 命令层，不发请求、不落库。 */
  const previewCompletionPolicy = () => {
    if (!selected) return;
    const preview = completionPolicyPreview(state, selected.id, completionForm, me.id);
    setCompletionPreview(preview);
    setCompletionError(preview.ok ? null : preview.error);
    setCompletionNotice(null);
  };

  /**
   * 记录完成契约：先本地校验；非法输入绝不发请求。
   * 预演存在时必须仍是同一 revision，避免用过期影响误导。
   */
  const recordCompletionPolicy = () => {
    if (!selected || !writable || completionBusy) return;
    const invalid = completionPolicyFormError(completionForm);
    if (invalid !== null) {
      setCompletionError(invalid);
      setCompletionNotice(null);
      return;
    }
    if (completionPreview !== null && completionPreview.revision !== state.project.revision) {
      setCompletionError(
        `revision 已从 ${completionPreview.revision} 前进到 ${state.project.revision}，请重新预演`,
      );
      setCompletionNotice(null);
      return;
    }
    let command: ReturnType<typeof completionPolicyCommand>;
    try {
      command = completionPolicyCommand(selected.id, completionForm);
    } catch (caught) {
      setCompletionError(caught instanceof Error ? caught.message : String(caught));
      setCompletionNotice(null);
      return;
    }
    setCompletionBusy(true);
    setCompletionError(null);
    setCompletionNotice(null);
    void onRunCommands([command])
      .then(() => {
        setCompletionNotice('已记录完成契约（最新一条完全替换旧策略）；以刷新后的投影为准。');
        setCompletionForm(EMPTY_COMPLETION_POLICY_FORM);
        setCompletionPreview(null);
      })
      .catch((caught: unknown) => {
        setCompletionError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        setCompletionBusy(false);
      });
  };

  const nameOf = (id: string | null) => (id ? entityName(state, id) : '—');
  const promiseNoAlignment = promiseReview ? promiseNoAlignmentText(promiseReview) : null;
  const promiseQaEmpty = promiseReview ? promiseQaEmptyText(promiseReview) : null;
  const promiseMemoryEmpty = promiseReview ? promiseMemoryEmptyText(promiseReview) : null;
  const promiseInquiryEmpty = promiseReview ? promiseInquiryEmptyText(promiseReview) : null;
  const promiseFindingEmpty = promiseReview ? promiseFindingEmptyText(promiseReview) : null;
  const promiseHintEmpty = promiseReview ? promiseHintEmptyText(promiseReview) : null;
  const promiseDraftErrorText =
    promiseDraftError ??
    (promiseDraftText.trim().length === 0 ? null : promiseDraftCore.error);

  /** 搜索时给出「匹配 / 总数」，避免页签计数和筛选结果看起来互相矛盾。 */
  const filterSummary = ((): { label: string; matched: number; total: number } | null => {
    if (
      !query.trim() ||
      tab === 'overview' ||
      tab === 'scope' ||
      tab === 'promise' ||
      tab === 'proof' ||
      tab === 'experience' ||
      tab === 'converge' ||
      tab === 'requirement' ||
      tab === 'source' ||
      tab === 'inception' ||
      tab === 'reality' ||
      tab === 'parallel' ||
      tab === 'shift' ||
      tab === 'completion' ||
      tab === 'draft'
    ) {
      return null;
    }
    if (tab === 'scenarios') return { label: '个体验场景', matched: visibleScenarios.length, total: scenarios.length };
    if (tab === 'goals') return { label: '个目标', matched: goals.length, total: versionGoals.length };
    if (tab === 'items') return { label: '个实现事项', matched: visibleItems.length, total: versionItems.length };
    if (tab === 'records') return { label: '条推进记录', matched: visibleRecords.length, total: records.length };
    return { label: '条 Q&A', matched: visibleQa.length, total: qaEntries.length };
  })();

  return (
    <>
      <PageHeader
        page="versions"
        query={query}
        onQuery={onQuery}
        searchable={
          tab !== 'overview' &&
          tab !== 'scope' &&
          tab !== 'promise' &&
          tab !== 'proof' &&
          tab !== 'experience' &&
          tab !== 'converge' &&
          tab !== 'requirement' &&
          tab !== 'source' &&
          tab !== 'inception' &&
          tab !== 'reality' &&
          tab !== 'parallel' &&
          tab !== 'shift' &&
          tab !== 'completion' &&
          tab !== 'draft'
        }
        searchPlaceholder={
          tab === 'goals'
            ? '搜索版本目标'
            : tab === 'records'
              ? '搜索推进记录'
              : tab === 'scenarios'
                ? '搜索体验场景'
                : tab === 'items'
                  ? '搜索实现事项'
                  : '搜索 Q&A'
        }
        actions={
          <>
            <label className="version-switch">
              版本
              <select value={selected?.id ?? ''} onChange={(event) => setVersionId(event.target.value)}>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </select>
            </label>
            {writable ? <button type="button" className="ghost" onClick={() => openDialog('create-version')}>新建版本</button> : null}
            {!writable ? <Tag tone="neutral">只读</Tag> : null}
          </>
        }
      />
      <div className="page-body version-page">
        {versions.length > 1 ? (
          <nav className="version-rail" aria-label="版本列表">
            {versions.map((version) => {
              const scopedGoals = listGoals(state).filter(
                (goal) =>
                  goal.scope === 'version' &&
                  goal.versionId === version.id &&
                  goal.status !== 'cancelled',
              );
              const railEstimate = scopedGoals.length > 0
                ? Math.round(
                    (scopedGoals.reduce((sum, goal) => sum + resolveGoalProgress(goal.id).progress, 0) /
                      scopedGoals.length) *
                      100,
                  )
                : 0;
              const active = version.id === selected?.id;
              return (
                <button
                  key={version.id}
                  type="button"
                  className={`version-rail-item${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    if (active) return;
                    setVersionId(version.id);
                    setActiveScenarioId(null);
                  }}
                >
                  <StatusPill status={version.status} />
                  <span className="version-rail-name">{version.name}</span>
                  <span className="version-rail-metric">{railEstimate}%</span>
                </button>
              );
            })}
          </nav>
        ) : null}

        {!selected ? (
          <section className="version-empty">
            <h2>还没有版本</h2>
            <p className="muted">新建一个版本后，目标、体验场景、推进记录和事项都可以挂到它下面。</p>
            {writable ? (
              <button type="button" className="primary" onClick={() => openDialog('create-version')}>
                新建版本
              </button>
            ) : null}
          </section>
        ) : (
          <>
            <div className="tab-strip version-tabs">
              <button type="button" className={tab === 'overview' ? 'tab active' : 'tab'} onClick={() => setTab('overview')}>概览</button>
              <button type="button" className={tab === 'scenarios' ? 'tab active' : 'tab'} onClick={() => setTab('scenarios')}>
                体验场景 <span className="tab-count">{relatedReady ? scenarios.length : '—'}</span>
              </button>
              <button type="button" className={tab === 'goals' ? 'tab active' : 'tab'} onClick={() => setTab('goals')}>
                目标 <span className="tab-count">{versionGoals.length}</span>
              </button>
              <button type="button" className={tab === 'items' ? 'tab active' : 'tab'} onClick={() => setTab('items')}>
                实现事项 <span className="tab-count">{versionItems.length}</span>
              </button>
              <button type="button" className={tab === 'records' ? 'tab active' : 'tab'} onClick={() => setTab('records')}>
                推进记录 <span className="tab-count">{records.length}</span>
              </button>
              <button type="button" className={tab === 'qa' ? 'tab active' : 'tab'} onClick={() => setTab('qa')}>
                版本 Q&amp;A <span className="tab-count">{relatedReady ? qaEntries.length : '—'}</span>
                {relatedReady && (qaOpen ?? 0) > 0 ? (
                  <span className="tab-count is-warn">{qaOpen} 待确认</span>
                ) : null}
              </button>
              <button type="button" className={tab === 'scope' ? 'tab active' : 'tab'} onClick={() => setTab('scope')}>
                范围 <span className={`tab-count${(scope?.counts.drift ?? 0) > 0 ? ' is-warn' : ''}`}>{scope ? scope.counts.drift : '—'}</span>
              </button>
              <button type="button" className={tab === 'promise' ? 'tab active' : 'tab'} onClick={() => setTab('promise')}>
                承诺答辩{' '}
                <span className={`tab-count${(promiseReview?.hints.length ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {promiseReview ? promiseReview.hints.length : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'proof' ? 'tab active' : 'tab'} onClick={() => setTab('proof')}>
                承诺证明{' '}
                <span className={`tab-count${(proof?.counts.unprovenClauses ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {proof ? proof.counts.unprovenClauses : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'experience' ? 'tab active' : 'tab'} onClick={() => setTab('experience')}>
                体验验收{' '}
                <span className={`tab-count${(experienceContext?.counts.fail ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {experienceContext ? experienceContext.observations.length : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'converge' ? 'tab active' : 'tab'} onClick={() => setTab('converge')}>
                收敛路径{' '}
                <span className={`tab-count${(converge?.counts.blocking ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {converge ? converge.counts.total : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'requirement' ? 'tab active' : 'tab'} onClick={() => setTab('requirement')}>
                需求论证{' '}
                <span className={`tab-count${(requirementContext?.hints.length ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {requirementContext ? requirementContext.counts.requirements.active : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'source' ? 'tab active' : 'tab'} onClick={() => setTab('source')}>
                需求源头{' '}
                <span className={`tab-count${(sourceView?.coverage.counts.unmapped ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {sourceView ? sourceView.coverage.counts.sources : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'inception' ? 'tab active' : 'tab'} onClick={() => setTab('inception')}>
                开题{' '}
                <span className={`tab-count${(inception?.hints.length ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {inception ? inception.hints.length : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'reality' ? 'tab active' : 'tab'} onClick={() => setTab('reality')}>
                工程现实{' '}
                <span className={`tab-count${(reality?.counts.hints ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {reality ? reality.counts.hints : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'parallel' ? 'tab active' : 'tab'} onClick={() => setTab('parallel')}>
                并行开工{' '}
                <span className={`tab-count${(parallel?.counts.conflicted ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {parallel ? parallel.counts.assignable : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'shift' ? 'tab active' : 'tab'} onClick={() => setTab('shift')}>
                班次{' '}
                <span className={`tab-count${(shift?.plan.counts.memberConflicted ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {shift ? shift.plan.counts.members : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'completion' ? 'tab active' : 'tab'} onClick={() => setTab('completion')}>
                完成契约{' '}
                <span className={`tab-count${(completionPolicy?.unmetTotal ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {completionPolicy ? completionPolicy.unmetTotal : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'plan-review' ? 'tab active' : 'tab'} onClick={() => setTab('plan-review')}>
                计划体检{' '}
                <span className={`tab-count${(planReview?.counts.blocking ?? 0) > 0 ? ' is-warn' : ''}`}>
                  {planReview ? planReview.counts.total : '—'}
                </span>
              </button>
              <button type="button" className={tab === 'draft' ? 'tab active' : 'tab'} onClick={() => setTab('draft')}>
                草案
              </button>
            </div>

            {tab === 'overview' ? (
              <section className="version-hero">
              <div className="version-hero-main">
                <div className="version-hero-eyebrow">
                  <StatusPill status={selected.status} />
                  <span>{readyLabel}</span>
                </div>
                <h2 className="version-hero-name">{selected.name}</h2>
                <p className="version-hero-delivery-text">
                  <span className="version-hero-delivery-label">版本交付</span>
                  {deliveryText || '（尚未填写版本交付）'}
                </p>

                <div className="version-goal-summary">
                  <div className="version-goal-summary-head">
                    <b>版本目标</b>
                    <span>{versionGoals.length} 个 · 按挂载事项自动计算</span>
                  </div>
                  <div className="version-goal-summary-grid">
                    {readiness?.goals.map((goal) => {
                      const value = Math.round((goal.progress ?? 0) * 100);
                      const total = goal.itemIds.length;
                      const active = goal.activeItems.length;
                      return (
                        <div className="version-goal-summary-item" key={goal.id}>
                          <div className="version-goal-summary-top">
                            <EntityLink
                              state={state}
                              id={goal.id}
                              label={goalLabel(goal.name)}
                              className="link-button strong-link version-goal-summary-title"
                              onNavigate={onNavigate}
                              onOpenSystem={onOpenSystem}
                            />
                            <b>{value}%</b>
                          </div>
                          <div className="version-goal-bar">
                            <span style={{ width: `${value}%` }} />
                          </div>
                          <div className="version-goal-summary-meta">
                            <span className={total === 0 || (active === 0 && goal.status !== 'completed') ? 'is-warn-text' : undefined}>
                              {total === 0
                                ? '未挂事项'
                                : `${total} 事项${active === 0 && goal.status !== 'completed' ? ' · 0 活跃' : ''}`}
                            </span>
                            {relatedReady ? (
                              <span className={scenarioCountOfGoal(goal.id) === 0 ? 'is-warn-text' : undefined}>
                                场景 {scenarioCountOfGoal(goal.id)}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                    {readiness?.goals.length === 0 ? (
                      <p className="muted small">还没有版本目标，交付清单没有目标承载。</p>
                    ) : null}
                  </div>
                </div>

                <div className="version-hero-facts">
                  <span>事项 <b>{itemDone}</b>/{versionItemTotal} 完成 · {itemDoing} 进行中 · {itemTodo} 未开始</span>
                  <span>体验场景 <b>{relatedReady ? scenarios.length : '—'}</b></span>
                  <span>推进记录 <b>{records.length}</b></span>
                </div>
              </div>

              <div className="version-hero-side">
                <div className="version-hero-side-head">
                  <span>版本验收</span>
                </div>

                <div className="version-accept-expect">
                  <span>版本预期</span>
                  <p
                    className={expectation ? undefined : 'is-warn-text'}
                    title={expectation?.current ?? undefined}
                  >
                    {expectation?.current || '（尚未定义，无法判断是否符合预期）'}
                  </p>
                  {expectation?.history.length ? (
                    <details className="version-expect-history">
                      <summary>历史修订 {expectation.history.length} 条</summary>
                      {expectation.history.map((entry, index) => (
                        <p key={index} className="muted small">
                          {formatDateTime(entry.changedAt)} · {entry.text}
                          {entry.reason ? ` · 依据：${entry.reason}` : ''}
                        </p>
                      ))}
                    </details>
                  ) : null}
                  {writable ? (
                    <details className="version-expect-editor">
                      <summary>修订预期</summary>
                      <label className="field">
                        <span>新的预期形态</span>
                        <textarea value={expectText} onChange={(event) => setExpectText(event.target.value)} rows={3} />
                      </label>
                      <label className="field">
                        <span>修订原因</span>
                        <input value={expectReason} onChange={(event) => setExpectReason(event.target.value)} />
                      </label>
                      <button type="button" disabled={!expectText.trim()} onClick={submitExpectation}>保存修订</button>
                    </details>
                  ) : null}
                </div>

                <div className="version-accept-list">
                  <div>
                    <span>目标到 100%</span>
                    <b className={goalsAtEnd < versionGoals.length ? 'is-warn-text' : undefined}>
                      {goalsAtEnd}/{versionGoals.length}
                    </b>
                  </div>
                  <div>
                    <span>场景覆盖</span>
                    <b className={relatedReady && uncoveredGoals.length > 0 ? 'is-warn-text' : undefined}>
                      {relatedReady ? `${versionGoals.length - uncoveredGoals.length}/${versionGoals.length}` : '—'}
                    </b>
                  </div>
                  <div>
                    <span>Q&amp;A 待确认</span>
                    <b className={(qaOpen ?? 0) > 0 ? 'is-warn-text' : undefined}>
                      {relatedReady ? `${qaOpen}/${qaEntries.length}` : '—'}
                    </b>
                  </div>
                </div>

                <div className="version-accept-expect version-review-warnings">
                  <span>
                    交付判断
                    {deliveryJudgmentCard
                      ? ` · blocking ${deliveryJudgmentCard.blocking} / warning ${deliveryJudgmentCard.warning}`
                      : ''}
                  </span>
                  {deliveryJudgmentCard === null || deliveryJudgment === null ? (
                    <p className="muted small">（没有选中版本）</p>
                  ) : (
                    <>
                      <p className="muted small">
                        ship 裁决：{deliveryJudgmentCard.shipLabel}
                        {deliveryJudgmentCard.shipCurrent ? ' · 当前 revision 有效' : ''} ·{' '}
                        {deliveryJudgmentCard.shipDetail}
                      </p>
                      <p className="muted small">
                        允许：
                        {deliveryJudgmentCard.options.map((option) => (
                          <span key={option.decision}>
                            {option.decision} {option.allowed ? '是' : '否'}
                            {option.reasons.length > 0
                              ? `（${option.reasons.join('；')}）`
                              : ''}{' '}
                          </span>
                        ))}
                      </p>
                      <p className="muted small">
                        对账 {deliveryJudgment.alignment.status} · 未解释漂移{' '}
                        {deliveryJudgment.scope.drift.length} · 记忆 {deliveryJudgment.memory.total} ·
                        未答问询 {deliveryJudgment.inquiries.total}
                      </p>
                      {deliveryJudgmentCard.entries.length === 0 ? (
                        <p className="muted small">（没有交付审查条目）</p>
                      ) : (
                        <ul className="mission-list">
                          {deliveryJudgmentCard.entries.map((entry) => (
                            <li
                              key={`${entry.entry.code}-${entry.entry.entityId}-${entry.entry.message}`}
                            >
                              <Tag tone={entry.entry.severity === 'blocking' ? 'danger' : 'warn'}>
                                {entry.entry.severity === 'blocking' ? '阻塞' : '提醒'}
                              </Tag>
                              <code>{entry.entry.code}</code>
                              <span title={entry.messageFull}>{entry.message}</span>
                              <span className="muted small" title={entry.closeHintFull}>
                                关闭：{entry.closeHint}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="muted small">
                        裁决仍由人在任务台的交付裁决表单独立提交；这里只读，hold 不会自动解除。
                      </p>
                    </>
                  )}
                </div>

                {retroSummary ? (
                  <div className="version-accept-expect">
                    <span>版本复盘</span>
                    <p
                      className={retroSummary.expectation ? undefined : 'is-warn-text'}
                      title={retroSummary.expectation ?? undefined}
                    >
                      {retroSummary.expectation ?? '（尚未定义预期）'} · 修订 {retroSummary.expectationRevisions} 次
                    </p>
                    <p className="muted small">{retroSummary.itemsText}</p>
                    <p className="muted small">
                      交付裁决：{retroSummary.deliveryLabel} · {retroSummary.deliveryDetail}
                    </p>
                    <p className="muted small">
                      债务：阻塞 {retroSummary.groups[0]?.total ?? 0} · 提醒 {retroSummary.groups[1]?.total ?? 0}
                    </p>
                    {retroSummary.emptyState.empty ? (
                      <p className="muted small">
                        <b>{retroSummary.emptyState.title}</b>：{retroSummary.emptyState.detail}
                      </p>
                    ) : null}
                    {retroSummary.firstDebt ? (
                      <div className="version-accept-gaps">
                        <span>首条债务 · {retroSummary.firstDebt.debt.code}</span>
                        <p className="muted small" title={retroSummary.firstDebt.messageFull}>
                          {retroSummary.firstDebt.message}
                        </p>
                        <p className="muted small" title={retroSummary.firstDebt.closeHintFull}>
                          关闭：{retroSummary.firstDebt.closeHint}
                        </p>
                      </div>
                    ) : (
                      <p className="muted small">没有待清债务。</p>
                    )}
                  </div>
                ) : null}

                {relatedReady && uncoveredGoals.length > 0 ? (
                  <div className="version-accept-gaps">
                    <span>未被体验场景覆盖</span>
                    {uncoveredGoals.slice(0, 4).map((goal) => (
                      <EntityLink
                        key={goal.id}
                        state={state}
                        id={goal.id}
                        label={goalLabel(goal.name)}
                        onNavigate={onNavigate}
                        onOpenSystem={onOpenSystem}
                        className="entity-chip entity-chip-goal"
                      />
                    ))}
                    {uncoveredGoals.length > 4 ? (
                      <span className="muted small">等 {uncoveredGoals.length} 个</span>
                    ) : null}
                  </div>
                ) : null}
                {relatedReady && scenariosWithoutGoal.length > 0 ? (
                  <p className="muted small">另有 {scenariosWithoutGoal.length} 个体验场景没有关联目标。</p>
                ) : null}

                {readinessNotes.length > 0 ? (
                  <ul className="version-ready-notes version-hero-notes">
                    {readinessNotes.map((note, index) => <li key={index}>{note}</li>)}
                  </ul>
                ) : (
                  <p className="muted small">没有发现阻塞项。</p>
                )}

                <div className="version-hero-side-progress">
                  <div className="version-hero-side-head">
                    <span>目标估算</span>
                    <strong className={heroPct === null ? 'is-unknown' : ''}>
                      {heroPct === null ? '—' : `${heroPct}%`}
                    </strong>
                  </div>
                  <div className={`version-hero-bar${heroPct === null ? ' is-unknown' : ''}`}>
                    <span style={{ width: `${heroPct ?? 0}%` }} />
                  </div>
                  <p className="version-hero-hint">
                    {heroUsesItems
                      ? `还没有版本目标，暂按事项完成度 ${itemDone}/${versionItemTotal} 显示`
                      : `按 ${versionGoals.length} 个版本目标等权平均；不是验收结论`}
                  </p>
                </div>

                {writable ? (
                  <button type="button" className="ghost version-hero-edit" onClick={openEditVersion}>
                    编辑版本
                  </button>
                ) : null}
              </div>
              </section>
            ) : null}

            {tab === 'overview' && riskReview !== null ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>未决复查</h2>
                    <p className="muted small">
                      风险处置与假设的只读交叉引用（risk-review/v1）；不写任何状态，unknown 不按 0 显示。
                    </p>
                  </div>
                  <span className="muted small">{riskReview.ready ? '只读' : '读取失败'}</span>
                </div>
                {!riskReview.ready ? (
                  <p className="version-inline-warn">风险复核读取失败：{riskReview.error}</p>
                ) : riskReview.review === null || riskReview.empty ? (
                  <p className="muted small">该版本没有风险或假设。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      {riskReview.summaryLines.map((line, index) => (
                        <div key={index}><span>{line}</span></div>
                      ))}
                    </div>
                    {riskReview.truncationLines.map((line, index) => (
                      <p key={index} className="muted small is-warn-text">{line}</p>
                    ))}
                    <h3 className="scenario-section-title">风险（{riskReview.review.risks.length}）</h3>
                    {riskReview.review.risks.length === 0 ? (
                      <p className="muted small">（无）</p>
                    ) : (
                      <ul className="mission-list">
                        {riskReview.review.risks.map((risk) => (
                          <li key={risk.riskId}>
                            <b>{risk.name}</b>
                            <span className="muted small">[{risk.status}]</span>
                            <Tag tone={risk.severity === null ? 'neutral' : 'warn'}>
                              严重度 {risk.severity ?? '未知'}
                            </Tag>
                            <Tag
                              tone={
                                risk.disposition.status === 'expired'
                                  ? 'danger'
                                  : risk.disposition.status === 'none'
                                    ? 'warn'
                                    : 'ok'
                              }
                            >
                              {riskDispositionStatusLabel(risk.disposition.status)}
                              {risk.disposition.reviewAt === null ? '' : ` · ${risk.disposition.reviewAt}`}
                            </Tag>
                            <span className="muted small">
                              处置后 evidence {riskCountText(risk.counts.evidence)} / check {riskCountText(risk.counts.check)} / change {riskCountText(risk.counts.change)} / finding {riskCountText(risk.counts.finding)} / inquiry {riskCountText(risk.counts.inquiry)}
                            </span>
                            {risk.signals.map((signal) => (
                              <Tag key={signal.code} tone={riskSignalTone(signal.severity)} title={signal.message}>
                                {riskSignalLabel(signal.code)}{signal.unknown ? ' · unknown' : ''}
                              </Tag>
                            ))}
                            <span className="muted small" title={risk.closeHint}>关闭：{risk.closeHint}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <h3 className="scenario-section-title">假设（{riskReview.review.assumptions.length}）</h3>
                    {riskReview.review.assumptions.length === 0 ? (
                      <p className="muted small">（无）</p>
                    ) : (
                      <ul className="mission-list">
                        {riskReview.review.assumptions.map((assumption) => (
                          <li key={`${assumption.source}:${assumption.id}`}>
                            <b>{assumption.text}</b>
                            <Tag tone={assumption.source === 'memory' ? 'accent' : 'neutral'}>
                              {assumption.source}/{assumption.status}
                            </Tag>
                            {assumption.falsify === null ? null : (
                              <span className="muted small">可证伪：{assumption.falsify}</span>
                            )}
                            {assumption.signals.map((signal) => (
                              <Tag key={signal.code} tone={riskSignalTone(signal.severity)} title={signal.message}>
                                {riskSignalLabel(signal.code)}
                              </Tag>
                            ))}
                          </li>
                        ))}
                      </ul>
                    )}
                    {riskReview.review.hints.length > 0 ? (
                      <>
                        <h3 className="scenario-section-title">提示（启发式，不是结论）</h3>
                        <ul className="mission-list">
                          {riskReview.review.hints.map((hint) => (
                            <li key={hint.code}>
                              <Tag tone={riskSignalTone(hint.severity)}>{riskSignalLabel(hint.code)}</Tag>
                              <span>{hint.count} 个条目</span>
                              <span className="muted small">关闭：{hint.closeHint}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'overview' && learn !== null ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>交付学习</h2>
                    <p className="muted small">
                      交付证据 → 下一版输入的只读投影（learn-context/v1）；每节独立上限，unknown 不按 0 显示。
                    </p>
                  </div>
                  <span className="muted small">{learn.ready ? '只读' : '读取失败'}</span>
                </div>
                {!learn.ready ? (
                  <p className="version-inline-warn">交付学习读取失败：{learn.error}</p>
                ) : learnContext === null || learn.empty ? (
                  <p className="muted small">该版本没有可学习的交付证据。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      {learn.summaryLines.map((line, index) => (
                        <div key={index}><span>{line}</span></div>
                      ))}
                    </div>
                    {learn.truncationLines.map((line, index) => (
                      <p key={index} className="muted small is-warn-text">{line}</p>
                    ))}
                    {learnContext.sections.map((section) => {
                      const facts = learnContext.facts.filter((fact) => fact.section === section.key);
                      return (
                        <details key={section.key}>
                          <summary>
                            {learnSectionLabel(section.key)}（{section.keptLength}/{section.originalLength}）
                            {section.unknown > 0 ? ` · unknown ${section.unknown}` : ''}
                          </summary>
                          {facts.length === 0 ? (
                            <p className="muted small">（无）</p>
                          ) : (
                            <ul className="mission-list">
                              {facts.map((fact) => (
                                <li key={fact.ref}>
                                  <b>{fact.label}</b>
                                  <Tag tone={fact.unknown ? 'warn' : 'neutral'}>
                                    {fact.unknown ? 'unknown' : fact.ref}
                                  </Tag>
                                  <span className="muted small">{fact.detail}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </details>
                      );
                    })}
                    {learnContext.hints.length > 0 ? (
                      <>
                        <h3 className="scenario-section-title">提示（启发式，不是结论）</h3>
                        <ul className="mission-list">
                          {learnContext.hints.map((hint) => (
                            <li key={hint.code}>
                              <Tag tone={learnHintTone(hint.severity)}>{hint.code}</Tag>
                              <span>{hint.message}</span>
                              <span className="muted small">关闭：{hint.closeHint}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            {relatedState === 'error' && relatedError ? (
              <div className="notice notice-warn version-related-error">
                <span>体验场景 / Q&amp;A 加载失败：{relatedError}</span>
                <button type="button" className="link-button" onClick={() => void loadRelated()}>重试</button>
              </div>
            ) : null}

            {filterSummary ? (
              <div className="version-filter-bar">
                <span>
                  搜索「{query.trim()}」：{filterSummary.matched}/{filterSummary.total} {filterSummary.label}
                </span>
                <button type="button" className="link-button" onClick={() => onQuery('')}>清除筛选</button>
              </div>
            ) : null}

            {tab === 'scenarios' ? (
              <div className="scenario-workspace">
                <aside className="scenario-list">
                  <div className="scenario-list-head">
                    <div>
                      <b>体验场景</b>
                      <span className="muted small">
                        {relatedReady
                          ? `${scenarios.length} 个 · 覆盖 ${versionGoals.length - uncoveredGoals.length}/${versionGoals.length} 个目标`
                          : '—'}
                      </span>
                    </div>
                    {writable ? (
                      <button type="button" className="link-button" disabled={relatedBusy} onClick={() => openScenarioForm()}>＋ 新增</button>
                    ) : null}
                  </div>
                  {visibleScenarios.map((item) => {
                    const linked = goalsOfScenario(item);
                    const progress = scenarioProgress(item);
                    const index = scenarios.indexOf(item);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`scenario-list-item${activeScenario?.id === item.id ? ' is-active' : ''}`}
                        onClick={() => setActiveScenarioId(item.id)}
                      >
                        <span className="scenario-list-index">{String(index + 1).padStart(2, '0')}</span>
                        <span className="scenario-list-main">
                          <span className="scenario-list-title">{item.title}</span>
                          <span className="scenario-list-meta">
                            {item.steps.length} 步 · {linked.length} 个目标
                            {progress.pct !== null ? ` · ${progress.done}/${progress.total} 达成` : ''}
                          </span>
                          {progress.pct !== null ? (
                            <span className="scenario-list-bar" aria-hidden="true">
                              <span style={{ width: `${progress.pct}%` }} />
                            </span>
                          ) : null}
                        </span>
                        <span className={`scenario-list-pct${progress.pct === null ? ' is-unknown' : ''}`}>
                          {progress.pct === null ? '—' : `${progress.pct}%`}
                        </span>
                      </button>
                    );
                  })}
                  {visibleScenarios.length === 0 ? (
                    <p className="muted small scenario-list-empty">
                      {relatedState === 'error'
                        ? '加载失败，点上方「重试」。'
                        : relatedState === 'loading'
                          ? '加载中…'
                          : scenarios.length === 0
                            ? '该版本暂无体验场景。'
                            : '没有匹配的场景。'}
                    </p>
                  ) : null}
                </aside>

                <section className="scenario-detail">
                  {activeScenario ? (
                    <>
                      <header className="scenario-detail-head">
                        <div>
                          <span className="scenario-detail-eyebrow">
                            场景 {String(scenarios.indexOf(activeScenario) + 1).padStart(2, '0')}
                          </span>
                          <h2>{activeScenario.title}</h2>
                        </div>
                        <div className="row-actions">
                          <Tag tone="neutral">{activeScenario.steps.length} 步</Tag>
                          <Tag tone={activeProgress?.pct === 100 ? 'ok' : 'neutral'}>
                            {activeProgress === null || activeProgress.pct === null
                              ? '未关联目标'
                              : `${activeProgress.pct}%`}
                          </Tag>
                          {writable ? (
                            <>
                              <button type="button" className="link-button" onClick={() => openScenarioForm(activeScenario)}>编辑</button>
                              <button type="button" className="link-button" disabled={relatedBusy} onClick={() => removeScenario(activeScenario)}>删除</button>
                            </>
                          ) : null}
                        </div>
                      </header>
                      {activeScenario.description ? (
                        <p className="scenario-detail-desc">{activeScenario.description}</p>
                      ) : null}
                      {activeProgress ? (
                        activeProgress.pct === null ? (
                          <p className="scenario-progress-empty muted small">
                            该场景还没有关联目标，无法计算完成进度。
                          </p>
                        ) : (
                          <div className="scenario-detail-progress">
                            <span className="scenario-progress-bar" aria-hidden="true">
                              <span style={{ width: `${activeProgress.pct}%` }} />
                            </span>
                            <span className="muted small">
                              {activeProgress.done}/{activeProgress.total} 个目标达成 · 按目标进度加权
                            </span>
                          </div>
                        )
                      ) : null}
                      <h3 className="scenario-section-title">玩家路径</h3>
                      <ol className="scenario-step-list">
                        {activeScenario.steps.map((step, stepIndex) => (
                          <li key={`${step}-${stepIndex}`} className="scenario-step">
                            <span className="scenario-step-num">{stepIndex + 1}</span>
                            <span className="scenario-step-text">{step}</span>
                          </li>
                        ))}
                        {activeScenario.steps.length === 0 ? <li className="muted small">还没有步骤。</li> : null}
                      </ol>
                      <div className="scenario-links">
                        <div className="scenario-link-row">
                          <span className="scenario-link-label">目标</span>
                          <div className="scenario-link-values">
                            {activeGoalIds.map((goalId) => {
                              const goal = allGoals.find((item) => item.id === goalId);
                              return (
                                <RemovableEntityChip
                                  key={goalId}
                                  state={state}
                                  id={goalId}
                                  label={goal ? goalLabel(goal.name) : goalId}
                                  kind="goal"
                                  onNavigate={onNavigate}
                                  onOpenSystem={onOpenSystem}
                                  onRemove={() => removeGoalFromScenario(goalId)}
                                />
                              );
                            })}
                            {activeGoalIds.length === 0 && !writable ? <span className="muted small">—</span> : null}
                            {writable ? <ChipAdd options={goalAddOptions} onAdd={addGoalToScenario} /> : null}
                          </div>
                        </div>
                        <div className="scenario-link-row">
                          <span className="scenario-link-label">系统</span>
                          <div className="scenario-link-values">
                            {activeSystemIds.map((systemId) => (
                              <RemovableEntityChip
                                key={systemId}
                                state={state}
                                id={systemId}
                                kind="system"
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                                onRemove={() => removeSystemFromScenario(systemId)}
                              />
                            ))}
                            {activeSystemIds.length === 0 && !writable ? <span className="muted small">—</span> : null}
                            {writable ? <ChipAdd options={systemAddOptions} onAdd={addSystemToScenario} /> : null}
                          </div>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="scenario-detail-empty">
                      <p>
                        {relatedState === 'error'
                          ? '体验场景加载失败，点上方「重试」。'
                          : relatedState === 'loading'
                            ? '加载中…'
                            : scenarios.length === 0
                              ? '该版本暂无体验场景。'
                              : '没有匹配的场景。'}
                      </p>
                      {writable && relatedReady && scenarios.length === 0 ? (
                        <button type="button" className="primary" onClick={() => openScenarioForm()}>新增场景</button>
                      ) : null}
                    </div>
                  )}
                </section>
              </div>
            ) : null}

            {tab === 'goals' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>版本目标</h2>
                    <p className="muted small">
                      目标进度按挂载事项自动计算；挂载事项决定推进范围，体验场景决定验收覆盖面。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">{goals.length} 个</span>
                    {writable ? <button type="button" className="ghost" onClick={() => openDialog('add-goal')}>新增目标</button> : null}
                  </div>
                </div>
                <div className="version-goal-list">
                  {goals.map((goal) => {
                    const info = resolveGoalProgress(goal.id);
                    const value = Math.round(info.progress * 100);
                    return (
                      <article key={goal.id} className="version-goal">
                        <div className="version-goal-head">
                          <div className="version-goal-titlewrap">
                            <EntityLink
                              state={state}
                              id={goal.id}
                              label={goal.name}
                              className="link-button strong-link version-goal-title"
                              onNavigate={onNavigate}
                              onOpenSystem={onOpenSystem}
                            />
                            <Tag tone={goal.kind === 'exploration' ? 'warn' : 'neutral'}>
                              {goal.kind === 'exploration' ? '探索性' : '实现性'}
                            </Tag>
                          </div>
                          <div className="row-actions">
                            <span className="version-goal-pct">
                              {value}%
                            </span>
                            <button
                              type="button"
                              className={`link-button goal-follow-link ${followedGoalIds.includes(goal.id) ? 'is-followed' : ''}`}
                              onClick={() => {
                                void onToggleGoalFollow(goal.id, !followedGoalIds.includes(goal.id)).catch(() => undefined);
                              }}
                              aria-pressed={followedGoalIds.includes(goal.id)}
                            >
                              {followedGoalIds.includes(goal.id) ? '★ 已跟进' : '☆ 跟进'}
                            </button>
                            {writable ? (
                              <>
                                <button type="button" className="link-button" onClick={() => openGoalDialog('edit-goal', goal)}>编辑</button>
                                <button type="button" className="link-button" onClick={() => openGoalDialog('split-goal', goal)}>拆分</button>
                                <button type="button" className="link-button" onClick={() => openGoalDialog('remove-goal', goal)}>移除</button>
                              </>
                            ) : null}
                          </div>
                        </div>
                        <p className="version-goal-content">{goal.content}</p>
                        <div className="version-goal-bar">
                          <span style={{ width: `${value}%` }} />
                        </div>
                        <div className="version-goal-meta">
                          <span>挂载事项 {goal.itemIds.filter((id) => !isDefectEntity(state.items[id])).length}</span>
                          {goal.itemIds.some((id) => state.items[id]?.type === 'defect') ? (
                            <span className="is-warn-text">
                              相关缺陷 {goal.itemIds.filter((id) => state.items[id]?.type === 'defect').length}
                            </span>
                          ) : null}
                          <span>{goal.systemId ? `系统：${nameOf(goal.systemId)}` : '未绑定系统'}</span>
                          {relatedReady ? (
                            <span className={scenarioCountOfGoal(goal.id) === 0 ? 'is-warn-text' : undefined}>
                              场景 {scenarioCountOfGoal(goal.id)}
                            </span>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                  {goals.length === 0 ? <p className="muted small">该版本暂无目标。</p> : null}
                </div>
              </section>
            ) : null}

            {tab === 'items' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>实现事项</h2>
                    <p className="muted small">
                      版本直接拥有的事项，以及本版目标挂载的事项；其他版本直接拥有的事项不会计入。
                    </p>
                  </div>
                  <div className="version-item-stats">
                    <span><b>{itemDone}</b> 已完成</span>
                    <span><b>{itemDoing}</b> 进行中</span>
                    <span><b>{itemTodo}</b> 未开始</span>
                  </div>
                </div>
                {crossVersionItems.length > 0 ? (
                  <p className="version-inline-warn">
                    有 {crossVersionItems.length} 个目标引用的事项属于其他版本，已从本版统计中排除：
                    {crossVersionItems.map((item) => `${item.name}（${item.versionName}）`).join('、')}
                  </p>
                ) : null}
                <div className="table-wrap">
                  <table className="data-table">
                    <thead><tr><th>事项</th><th>状态</th><th>进度</th><th>来源</th><th>系统</th></tr></thead>
                    <tbody>
                      {visibleItems.map((node) => {
                        const direct = versionItemIds.has(node.id);
                        const source = direct
                          ? '版本直接'
                          : itemSource.get(node.id)?.join('、') || '—';
                        return (
                          <tr key={node.id} className="row-clickable" onClick={() => openEntity(state, node.id, { onNavigate, onOpenSystem })}>
                            <td>{node.name}</td>
                            <td><StatusPill status={node.status} /></td>
                            <td><ProgressCell progress={node.progress} /></td>
                            <td className="muted small">{source}</td>
                            <td>{node.systemIds.map(nameOf).join('、') || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {versionItems.length === 0 ? (
                  <p className="muted small">该版本暂无事项。</p>
                ) : visibleItems.length === 0 ? (
                  <p className="muted small">没有匹配的事项。</p>
                ) : null}
              </section>
            ) : null}

            {tab === 'records' ? (
              <>
                <div className="version-record-list">
                  {visibleRecords.map((record) => (
                    <article key={record.id} className="version-record">
                      <span className={`version-record-dot${record.kind === 'exploration' ? ' is-exploration' : ''}`} />
                      <div className="version-record-body">
                        <div className="version-record-head">
                          <b>{record.content}</b>
                          <Tag tone={record.kind === 'exploration' ? 'warn' : 'accent'}>
                            {record.kind === 'exploration' ? '探索性' : '实现性'}
                          </Tag>
                        </div>
                        <p className="muted small">{formatDateTime(record.createdAt)} · {entityName(state, record.nodeId)}</p>
                        {record.cognition ? <p className="version-record-note">认知：{record.cognition}</p> : null}
                        {record.decisions ? <p className="version-record-note">决策：{record.decisions}</p> : null}
                      </div>
                    </article>
                  ))}
                  {visibleRecords.length === 0 ? (
                    <p className="muted small">{records.length === 0 ? '该版本还没有推进记录。' : '没有匹配的推进记录。'}</p>
                  ) : null}
                </div>
              </>
            ) : null}

            {tab === 'qa' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>版本 Q&amp;A</h2>
                    <p className="muted small">沉淀版本范围内的疑问、结论与依据；未确认的会一直保留在待办里。</p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {relatedReady ? `${qaEntries.length} 条 · 待确认 ${qaOpen ?? 0}` : '—'}
                    </span>
                    {writable ? (
                      <button type="button" className="ghost" disabled={relatedBusy} onClick={() => openQaForm()}>
                        新增 Q&amp;A
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="version-qa-list">
                  {visibleQa.map((entry) => (
                    <article key={entry.id} className={`version-qa${entry.confirmed ? ' is-confirmed' : ''}`}>
                      <div className="version-qa-head">
                        <h3>{entry.question}</h3>
                        <Tag tone={entry.confirmed ? 'accent' : 'warn'}>{entry.confirmed ? '已确认' : '讨论中'}</Tag>
                      </div>
                      <p className="version-qa-answer">{entry.answer || <span className="muted">（暂未填写结论）</span>}</p>
                      {entry.relatedRef ? <p className="muted small">关联：{entry.relatedRef}</p> : null}
                      {writable ? (
                        <div className="version-qa-actions">
                          <button type="button" className="link-button" disabled={relatedBusy} onClick={() => toggleQaConfirm(entry)}>
                            {entry.confirmed ? '取消确认' : '标记已确认'}
                          </button>
                          <button type="button" className="link-button" onClick={() => openQaForm(entry)}>编辑</button>
                          <button type="button" className="link-button" disabled={relatedBusy} onClick={() => removeQa(entry)}>删除</button>
                        </div>
                      ) : null}
                    </article>
                  ))}
                  {visibleQa.length === 0 ? (
                    <p className="muted small">
                      {relatedState === 'error'
                        ? 'Q&A 加载失败，点上方「重试」。'
                        : relatedState === 'loading'
                          ? '加载中…'
                          : qaEntries.length === 0
                            ? '该版本暂无 Q&A；重大取舍建议在这里留下结论与依据。'
                            : '没有匹配的 Q&A。'}
                    </p>
                  ) : null}
                </div>
                {qaForm ? (
                  <div className="qa-form version-qa-form">
                    <h2>{qaForm.editing ? '编辑 Q&A' : '新增 Q&A'}</h2>
                    <label className="field field-wide">
                      <span>问题</span>
                      <input
                        value={qaForm.question}
                        onChange={(event) => setQaForm({ ...qaForm, question: event.target.value })}
                        placeholder="例如：为什么这个版本不做人工客服？"
                      />
                    </label>
                    <label className="field field-wide">
                      <span>答案 / 结论依据</span>
                      <textarea
                        rows={5}
                        value={qaForm.answer}
                        onChange={(event) => setQaForm({ ...qaForm, answer: event.target.value })}
                        placeholder="记录结论、依据与待决事项"
                      />
                    </label>
                    <div className="form-grid">
                      <label className="field">
                        <span>关联目标或事项</span>
                        <input
                          value={qaForm.relatedRef}
                          onChange={(event) => setQaForm({ ...qaForm, relatedRef: event.target.value })}
                          placeholder="例如：G1 或事项名称"
                        />
                      </label>
                      <label className="field">
                        <span>状态</span>
                        <select
                          value={qaForm.confirmed ? 'confirmed' : 'open'}
                          onChange={(event) => setQaForm({ ...qaForm, confirmed: event.target.value === 'confirmed' })}
                        >
                          <option value="open">讨论中（未确认）</option>
                          <option value="confirmed">已确认</option>
                        </select>
                      </label>
                    </div>
                    <div className="modal-actions">
                      <button type="button" className="ghost" onClick={() => setQaForm(null)}>取消</button>
                      <button type="button" className="primary" disabled={relatedBusy} onClick={saveQa}>
                        {relatedBusy ? '保存中…' : '保存'}
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>
            ) : null}

            {tab === 'scope' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>范围</h2>
                    <p className="muted small">
                      范围决定只记录事实，不删除对账内容；这里直接消费 core 的 scope/v1 投影，不重算匹配或严重度。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {scope ? `${scope.schemaVersion} · revision ${scope.revision}` : '—'}
                    </span>
                    {!writable ? <Tag tone="neutral">只读</Tag> : null}
                  </div>
                </div>

                {scope === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      <div>
                        <span>交付承诺</span>
                        <b title={scope.version.delivery}>{scope.version.delivery || '（未填写版本交付）'}</b>
                      </div>
                      <div>
                        <span>对账承诺</span>
                        <b title={scope.alignment.promise ?? undefined}>
                          {scope.alignment.promise ?? '（尚无对账）'}
                        </b>
                      </div>
                      <div>
                        <span>对账状态</span>
                        <b>
                          <Tag tone={alignmentStatusTone(scope.alignment.status)}>
                            {ALIGNMENT_STATUS_LABEL[scope.alignment.status]}
                          </Tag>
                          {scope.alignment.staleReasons.length > 0 ? (
                            <span className="muted small">
                              {' '}
                              {scope.alignment.staleReasons
                                .map((reason) => ALIGNMENT_STALE_REASON_LABEL[reason])
                                .join('、')}
                            </span>
                          ) : null}
                        </b>
                      </div>
                      <div>
                        <span>未解释漂移</span>
                        <b className={scope.drift.length > 0 ? 'is-warn-text' : undefined}>
                          {scope.drift.length}
                        </b>
                      </div>
                      <div>
                        <span>已解释漂移</span>
                        <b>{scopeExplained.length}</b>
                      </div>
                      <div>
                        <span>有效决定</span>
                        <b>{scope.decisions.length}</b>
                      </div>
                      <div>
                        <span>失效决定</span>
                        <b className={scope.invalidDecisions.length > 0 ? 'is-warn-text' : undefined}>
                          {scope.invalidDecisions.length}
                        </b>
                      </div>
                    </div>

                    {scopeEmpty ? (
                      <div className="version-accept-gaps">
                        <span>{scopeEmpty.title}</span>
                        <p className="muted small">{scopeEmpty.detail}</p>
                      </div>
                    ) : null}

                    <h3 className="scenario-section-title">未解释漂移（{scope.drift.length}）</h3>
                    {scope.drift.length === 0 ? (
                      <p className="muted small">（没有未解释漂移）</p>
                    ) : (
                      <ul className="mission-list">
                        {scope.drift.map((entry) => (
                          <li key={`${entry.targetKind}:${entry.targetId}`}>
                            <Tag tone="warn">{SCOPE_TARGET_KIND_LABEL[entry.targetKind]}</Tag>
                            <code>{entry.targetId}</code>
                            <span>{entry.snapshot}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">已解释漂移（{scopeExplained.length}）</h3>
                    {scopeExplained.length === 0 ? (
                      <p className="muted small">（没有已解释漂移）</p>
                    ) : (
                      <ul className="mission-list">
                        {scopeExplained.map((entry) => {
                          const display = scopeDecisionDisplay(entry.decision);
                          return (
                            <li key={`${entry.targetKind}:${entry.targetId}`}>
                              <Tag tone="ok">已解释</Tag>
                              <span>{SCOPE_TARGET_KIND_LABEL[entry.targetKind]}</span>
                              <code>{entry.targetId}</code>
                              <span>{entry.snapshot}</span>
                              <span className="muted small">
                                {display.resolutionLabel} · {display.reason} · {display.actorId} ·{' '}
                                {formatDateTime(display.recordedAt)}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">决定历史（{scope.decisions.length}）</h3>
                    <ScopeDecisionTable views={scope.decisions} />

                    <h3 className="scenario-section-title">失效决定（{scope.invalidDecisions.length}）</h3>
                    {scope.invalidDecisions.length === 0 ? (
                      <p className="muted small">（没有失效决定）</p>
                    ) : (
                      <ScopeDecisionTable views={scope.invalidDecisions} />
                    )}

                    {writable ? (
                      <div className="qa-form version-qa-form">
                        <h2>记录范围决定</h2>
                        <div className="form-grid">
                          <label className="field">
                            <span>目标类型</span>
                            <select
                              value={scopeDraft.targetKind}
                              onChange={(event) => {
                                const targetKind = event.target.value as ScopeDecisionForm['targetKind'];
                                const first = scopeTargetOptions(scope, targetKind)[0] ?? null;
                                setScopeForm({ ...scopeForm, targetKind, targetId: first?.targetId ?? '' });
                              }}
                            >
                              {scopeKindChoices.map((option) => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                              ))}
                            </select>
                          </label>
                          <label className="field">
                            <span>目标</span>
                            <select
                              value={scopeTargetId}
                              disabled={scopeTargets.length === 0}
                              onChange={(event) => setScopeForm({ ...scopeForm, targetId: event.target.value })}
                            >
                              {scopeTargets.length === 0 ? (
                                <option value="">（当前没有可决定的目标）</option>
                              ) : null}
                              {scopeTargets.map((option) => (
                                <option key={option.targetId} value={option.targetId}>
                                  {option.label}（{option.stateLabel}）
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="field">
                            <span>结论</span>
                            <select
                              value={scopeDraft.resolution}
                              onChange={(event) => setScopeForm({
                                ...scopeForm,
                                resolution: event.target.value as ScopeDecisionForm['resolution'],
                              })}
                            >
                              {scopeResolutionChoices.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}（{option.value}）
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="field field-wide">
                            <span>理由（必填，去空白后 1–{SCOPE_REASON_MAX_LENGTH} 字）</span>
                            <textarea
                              rows={3}
                              value={scopeForm.reason}
                              onChange={(event) => setScopeForm({ ...scopeForm, reason: event.target.value })}
                              placeholder="为什么保留 / 放弃 / 新增 / 推迟 / 重规划这个范围"
                            />
                          </label>
                        </div>
                        <p className="muted small">
                          提交只构造一条 record_scope_change：目标快照取自当前 scope/v1 投影，页面不重算匹配，也不提供批量操作。
                        </p>
                        {scopeError ? <p className="notice notice-warn">{scopeError}</p> : null}
                        <div className="modal-actions">
                          <button
                            type="button"
                            className="primary"
                            disabled={scopeBusy || scopeTargets.length === 0}
                            onClick={submitScopeDecision}
                          >
                            {scopeBusy ? '提交中…' : '记录决定'}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'promise' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>承诺答辩</h2>
                    <p className="muted small">
                      只读消费 core 的 promise-review/v1，草案预演与提案命令直接调用
                      buildPromiseProposalCommand；页面只分组、格式化与截断，不重算规则。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {promiseReview
                        ? `${promiseReview.schemaVersion} · revision ${promiseReview.revision}`
                        : '—'}
                    </span>
                    {promiseReviewState.inactive === null && !writable ? (
                      <Tag tone="neutral">只读</Tag>
                    ) : null}
                  </div>
                </div>

                {promiseReviewState.inactive !== null ? (
                  <div className="notice notice-warn">
                    <b>非活跃版本</b>
                    <p>{promiseReviewState.inactive}</p>
                  </div>
                ) : promiseReviewState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建承诺答辩上下文</b>
                    <p>{promiseReviewState.error}</p>
                  </div>
                ) : promiseReview === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <h3 className="scenario-section-title">承诺</h3>
                    <div className="version-accept-list">
                      <div>
                        <span>版本交付承诺</span>
                        <b title={promiseReview.version.delivery}>
                          {promiseReview.version.delivery || '（未填写版本交付）'}
                        </b>
                      </div>
                      <div>
                        <span>最近对账承诺</span>
                        <b title={promiseReview.version.promise ?? undefined}>
                          {promiseReview.version.promise ?? '（无对账记录）'}
                        </b>
                      </div>
                      <div>
                        <span>对账状态</span>
                        <b>
                          <Tag tone={alignmentStatusTone(promiseReview.version.status)}>
                            {ALIGNMENT_STATUS_LABEL[promiseReview.version.status]}
                          </Tag>
                          {promiseReview.version.staleReasons.length > 0 ? (
                            <span className="muted small">
                              {' '}
                              {promiseReview.version.staleReasons
                                .map((reason) => ALIGNMENT_STALE_REASON_LABEL[reason])
                                .join('、')}
                            </span>
                          ) : null}
                        </b>
                      </div>
                      <div>
                        <span>生成时间</span>
                        <b className="muted small">{formatDateTime(promiseReview.generatedAt)}</b>
                      </div>
                    </div>
                    <p className="muted small">{promiseReview.boundary.statement}</p>

                    <h3 className="scenario-section-title">预期</h3>
                    <p
                      className={promiseReview.version.expectation ? undefined : 'is-warn-text'}
                      title={promiseReview.version.expectation ?? undefined}
                    >
                      {promiseReview.version.expectation ?? '（尚未定义预期）'}
                    </p>
                    {promiseReview.version.expectationRevisions.length === 0 ? (
                      <p className="muted small">（暂无预期修订历史）</p>
                    ) : (
                      <details className="version-expect-history">
                        <summary>
                          预期修订历史 {promiseReview.version.expectationRevisions.length} 条
                        </summary>
                        {promiseReview.version.expectationRevisions.map((entry, index) => (
                          <p key={index} className="muted small">
                            {formatDateTime(entry.changedAt)} · {entry.text}
                            {entry.reason ? ` · 依据：${entry.reason}` : ''}
                          </p>
                        ))}
                      </details>
                    )}

                    <h3 className="scenario-section-title">子句</h3>
                    {promiseNoAlignment ? (
                      <p className="muted small">{promiseNoAlignment}</p>
                    ) : null}
                    <div className="version-accept-list">
                      <div>
                        <span>子句</span>
                        <b>{promiseReview.version.counts.clauses}</b>
                      </div>
                      <div>
                        <span>已覆盖</span>
                        <b>{promiseReview.version.counts.covered}</b>
                      </div>
                      <div>
                        <span>未覆盖</span>
                        <b
                          className={
                            promiseReview.version.counts.uncovered > 0 ? 'is-warn-text' : undefined
                          }
                        >
                          {promiseReview.version.counts.uncovered}
                        </b>
                      </div>
                      <div>
                        <span>未映射目标</span>
                        <b
                          className={
                            promiseReview.version.counts.unmappedGoals > 0
                              ? 'is-warn-text'
                              : undefined
                          }
                        >
                          {promiseReview.version.counts.unmappedGoals}
                        </b>
                      </div>
                      <div>
                        <span>有效范围决定</span>
                        <b>{promiseReview.version.counts.decisions}</b>
                      </div>
                      <div>
                        <span>失效范围决定</span>
                        <b
                          className={
                            promiseReview.version.counts.invalidDecisions > 0
                              ? 'is-warn-text'
                              : undefined
                          }
                        >
                          {promiseReview.version.counts.invalidDecisions}
                        </b>
                      </div>
                    </div>

                    <h4>对账子句（{promiseReview.version.clauses.length}）</h4>
                    {promiseReview.version.clauses.length === 0 ? (
                      <p className="muted small">
                        {promiseNoAlignment ?? '（没有对账子句）'}
                      </p>
                    ) : (
                      <ul className="mission-list">
                        {promiseReview.version.clauses.map((clause) => (
                          <li key={clause.key}>
                            <Tag
                              tone={
                                clause.explained
                                  ? 'ok'
                                  : clause.covered
                                    ? 'accent'
                                    : 'warn'
                              }
                            >
                              {clause.explained ? '已解释' : clause.covered ? '已覆盖' : '未覆盖'}
                            </Tag>
                            <code>{clause.key}</code>
                            <span>{clause.text}</span>
                            {clause.goalIds.length > 0 ? (
                              <span className="muted small">
                                目标：{clause.goalIds.join('、')}
                              </span>
                            ) : null}
                            {clause.decision ? (
                              <span className="muted small">
                                决定：{clause.decision.resolution} · {clause.decision.reason}
                              </span>
                            ) : null}
                            {clause.note ? (
                              <span className="muted small">备注：{clause.note}</span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h4>未映射目标（{promiseReview.version.unmappedGoals.length}）</h4>
                    {promiseReview.version.unmappedGoals.length === 0 ? (
                      <p className="muted small">（没有未映射目标）</p>
                    ) : (
                      <ul className="mission-list">
                        {promiseReview.version.unmappedGoals.map((goal) => (
                          <li key={goal.id}>
                            <Tag tone={goal.explained ? 'ok' : 'warn'}>
                              {goal.explained ? '已解释' : '未映射'}
                            </Tag>
                            <code>{goal.id}</code>
                            <span>{goal.name}</span>
                            <span className="muted small">状态 {goal.status}</span>
                            {goal.decision ? (
                              <span className="muted small">
                                决定：{goal.decision.resolution} · {goal.decision.reason}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">问题清单</h3>

                    <h4>任务台发现（{promiseReview.findings.length}）</h4>
                    {promiseFindingEmpty ? (
                      <p className="muted small">{promiseFindingEmpty}</p>
                    ) : (
                      promiseFindingGroups.map((group) => (
                        <div key={group.severity}>
                          <b>
                            {group.label}（{group.findings.length}）
                          </b>
                          <ul className="finding-list">
                            {group.findings.map((finding, index) => (
                              <li key={`${finding.code}-${finding.entityId}-${index}`}>
                                <div className="finding-head">
                                  <Tag tone={finding.severity === 'blocking' ? 'danger' : 'warn'}>
                                    {group.label}
                                  </Tag>
                                  <code>{finding.code}</code>
                                  <span className="muted small">{finding.entityId}</span>
                                </div>
                                <p>{finding.message}</p>
                                <p className="muted small">关闭：{finding.closeHint}</p>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))
                    )}

                    <h4>启发式提示（{promiseReview.hints.length}）</h4>
                    {promiseHintEmpty ? (
                      <p className="muted small">{promiseHintEmpty}</p>
                    ) : (
                      promiseHintGroups.map((group) => (
                        <div key={group.code}>
                          <div className="finding-head">
                            <Tag
                              tone={
                                group.severity === 'blocking'
                                  ? 'danger'
                                  : group.severity === 'warning'
                                    ? 'warn'
                                    : 'neutral'
                              }
                            >
                              {group.severityLabel}
                            </Tag>
                            <b>{group.label}</b>
                            <code>{group.code}</code>
                            <span className="muted small">
                              启发式 · {group.hints.length} 条
                            </span>
                          </div>
                          <ul className="version-ready-notes">
                            {group.messages.map((message, index) => (
                              <li key={`${group.code}-${index}`}>{message}</li>
                            ))}
                          </ul>
                          {group.refs.length > 0 ? (
                            <p className="muted small">相关：{group.refs.join('、')}</p>
                          ) : null}
                          {group.closeHints.map((hint, index) => (
                            <p key={`${group.code}-close-${index}`} className="muted small">
                              关闭：{hint}
                            </p>
                          ))}
                        </div>
                      ))
                    )}

                    <h4>
                      未答问询（{promiseReview.inquiries.entries.length}/
                      {promiseReview.inquiries.total}
                      {promiseReview.inquiries.truncated ? '，已截断' : ''}）
                    </h4>
                    {promiseInquiryEmpty ? (
                      <p className="muted small">{promiseInquiryEmpty}</p>
                    ) : (
                      <ul className="mission-list">
                        {promiseReview.inquiries.entries.map((entry) => (
                          <li key={entry.id}>
                            <Tag tone={entry.blocking ? 'danger' : 'neutral'}>
                              {entry.blocking ? '阻塞' : '非阻塞'}
                            </Tag>
                            <code>{entry.id}</code>
                            <span>{entry.question}</span>
                            <span className="muted small">
                              范围：{entry.scope}
                              {entry.scopeName
                                ? ` · ${entry.scopeName}`
                                : entry.scopeId
                                  ? ` · ${entry.scopeId}`
                                  : ''}
                              {entry.age === null ? '' : ` · ${entry.age} 天`}
                            </span>
                            {entry.options.length > 0 ? (
                              <span className="muted small">
                                选项：{entry.options.map((option) => option.label).join(' / ')}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h4>版本 Q&amp;A</h4>
                    {relatedState === 'loading' ? (
                      <p className="muted small">版本 Q&amp;A 加载中…</p>
                    ) : relatedState === 'error' ? (
                      <p className="muted small">
                        版本 Q&amp;A 加载失败，点上方「重试」；当前上下文可能不含最新 Q&amp;A。
                      </p>
                    ) : promiseQaEmpty ? (
                      <p className="muted small">{promiseQaEmpty}</p>
                    ) : (
                      <div className="version-qa-list">
                        {[...promiseReview.unconfirmedQa, ...promiseReview.confirmedQa].map(
                          (entry) => (
                            <article
                              key={entry.id}
                              className={`version-qa${entry.confirmed ? ' is-confirmed' : ''}`}
                            >
                              <div className="version-qa-head">
                                <h3>{entry.question}</h3>
                                <Tag tone={entry.confirmed ? 'accent' : 'warn'}>
                                  {promiseQaStatusLabel(entry.confirmed)}
                                </Tag>
                              </div>
                              <p className="version-qa-answer">{promiseQaAnswerText(entry)}</p>
                              <p className="muted small">
                                <code>{entry.id}</code>
                                {entry.relatedRef ? ` · 关联：${entry.relatedRef}` : ''}
                              </p>
                            </article>
                          ),
                        )}
                      </div>
                    )}

                    <h4>
                      有效记忆（{promiseReview.memory.entries.length}/
                      {promiseReview.memory.total}
                      {promiseReview.memory.truncated ? '，已截断' : ''}）
                    </h4>
                    {promiseMemoryEmpty ? (
                      <p className="muted small">{promiseMemoryEmpty}</p>
                    ) : (
                      <ul className="mission-list">
                        {promiseReview.memory.entries.map((entry) => (
                          <li key={entry.id}>
                            <Tag tone="neutral">{entry.kind}</Tag>
                            <code>{entry.id}</code>
                            <span>{entry.text}</span>
                            {entry.reason ? (
                              <span className="muted small">原因：{entry.reason}</span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">草案框</h3>
                    <p className="muted small">
                      结构与引用由 core 校验（{promiseReview.draft.schemaVersion}）：先预演，
                      再记录提案；每条 issue 会落成该版本的一条未答问询。
                    </p>
                    <label className="field field-wide">
                      <span>承诺草案 JSON（{promiseReview.draft.schemaVersion}）</span>
                      <textarea
                        rows={10}
                        value={promiseDraftText}
                        placeholder={`{\n  "schemaVersion": "promise-draft/v1",\n  "versionId": "${promiseReview.versionId}",\n  "reason": "承诺答辩发现的问题",\n  "issues": [\n    {\n      "kind": "goal",\n      "claim": "当前事实",\n      "question": "需要回答的问题",\n      "options": [{ "label": "选项 A" }, { "label": "选项 B" }]\n    }\n  ]\n}`}
                        onChange={(event) => {
                          setPromiseDraftText(event.target.value);
                          setPromiseDraftError(null);
                          setPromiseNotice(null);
                          setPromisePreview(null);
                        }}
                      />
                    </label>
                    <p className="muted small">
                      预览：{promiseDraftPreviewText(promiseDraftText)}
                    </p>
                    <details className="version-expect-history">
                      <summary>草案合同与上限</summary>
                      {promiseDraftContractLines(promiseReview.draft).map((line, index) => (
                        <p key={index} className="muted small">
                          {line}
                        </p>
                      ))}
                    </details>
                    {promiseDraftErrorText ? (
                      <p className="notice notice-warn">{promiseDraftErrorText}</p>
                    ) : null}
                    {promiseDraftCore.draft !== null ? (
                      <div className="version-accept-gaps">
                        <span>
                          草案版本 <code>{promiseDraftCore.draft.versionId}</code> · issue{' '}
                          {promiseDraftCore.draft.issues.length} 条 · 基线{' '}
                          {promiseDraftCore.draft.baselineRevision ?? '当前 revision'}
                        </span>
                        {promiseDraftIssueGroups.map((group) => (
                          <div key={group.kind}>
                            <b>
                              {group.label}（{group.issues.length}）
                            </b>
                            <ul className="mission-list">
                              {group.issues.map((issue, index) => {
                                const view = promiseIssueView(issue, index);
                                return (
                                  <li key={`${group.kind}-${index}`}>
                                    <Tag tone={view.blocking ? 'danger' : 'neutral'}>
                                      {view.blockingLabel}
                                    </Tag>
                                    <code>{view.kind}</code>
                                    <b>{view.claim}</b>
                                    <p>{view.question}</p>
                                    <p className="muted small">{view.refsText}</p>
                                    {view.options.length > 0 ? (
                                      <ul>
                                        {view.options.map((option) => (
                                          <li key={option.index}>
                                            {option.recommended ? '★ ' : ''}
                                            {option.index + 1}. {option.label}
                                            {option.tradeoff ? `（${option.tradeoff}）` : ''}
                                          </li>
                                        ))}
                                      </ul>
                                    ) : null}
                                    {view.recommendationLabel ? (
                                      <p className="muted small">{view.recommendationLabel}</p>
                                    ) : null}
                                    {view.note ? (
                                      <p className="muted small">备注：{view.note}</p>
                                    ) : null}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    <div className="proposal-actions">
                      <button
                        type="button"
                        disabled={promiseDraftText.trim().length === 0}
                        onClick={previewPromiseProposal}
                      >
                        预演
                      </button>
                    </div>

                    {promisePreview === null ? null : (
                      <section className="plan-result">
                        <div className="panel-head">
                          <h3>预演结果：{promisePreview.result.proposalId}</h3>
                          <span
                            className={`plan-badge${
                              promisePreview.result.ok ? ' is-applied' : ''
                            }`}
                          >
                            {promisePreview.result.ok ? '可记录' : '未通过'}
                          </span>
                        </div>
                        {promiseProposalSummaryLines(promisePreview.result).map(
                          (line, index) => (
                            <p key={index} className="muted small">
                              {line}
                            </p>
                          ),
                        )}
                        {promisePreview.revision === state.project.revision ? null : (
                          <p className="notice notice-warn">
                            revision 已从 {promisePreview.revision} 变化为{' '}
                            {state.project.revision}：请重新预演后再记录。
                          </p>
                        )}
                        {promisePreview.result.findings.length === 0 ? (
                          <p className="muted small">没有检查发现。</p>
                        ) : (
                          <ul className="proposal-findings">
                            {promisePreview.result.findings.map((finding, index) => (
                              <li
                                key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                                className={`proposal-finding is-${
                                  finding.severity === 'blocking' ? 'blocking' : 'warning'
                                }`}
                              >
                                <Tag
                                  tone={finding.severity === 'blocking' ? 'danger' : 'warn'}
                                >
                                  {finding.severity}
                                </Tag>
                                <span>{finding.code}</span>
                                {finding.commandIndex === null ? null : (
                                  <span className="muted small">
                                    第 {finding.commandIndex + 1} 条
                                  </span>
                                )}
                                <span>{finding.message}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                    )}

                    <div className="proposal-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={
                          !writable ||
                          promisePreview === null ||
                          !promisePreview.result.ok ||
                          promisePreview.revision !== state.project.revision
                        }
                        onClick={recordPromiseProposal}
                      >
                        记录提案
                      </button>
                      {writable ? null : (
                        <span className="muted small">只读成员可以预演，但不能记录提案。</span>
                      )}
                    </div>
                    {promiseNotice === null ? null : (
                      <p className="notice notice-ok">{promiseNotice}</p>
                    )}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'proof' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>承诺证明</h2>
                    <p className="muted small">
                      只读消费 core 的 promise-proof/v1：直接调用 buildPromiseProof，页面只做布局与状态切换，
                      不重算 gap、严重度、上限或版本归属。关闭方式都是命令，可复制后到 CLI 执行。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {proof ? `${proof.schemaVersion} · revision ${proof.revision}` : '—'}
                    </span>
                    <Tag tone="neutral">只读</Tag>
                  </div>
                </div>

                {proofState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建承诺证明</b>
                    <p>{proofState.error}</p>
                  </div>
                ) : proof === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      <div>
                        <span>版本</span>
                        <b>
                          <StatusPill status={proof.version.status} /> {proof.version.name}
                        </b>
                      </div>
                      <div>
                        <span>版本交付</span>
                        <b title={proof.version.delivery}>{proof.version.deliveryText}</b>
                      </div>
                      <div>
                        <span>预期</span>
                        <b title={proof.version.expectation ?? undefined}>
                          {proof.version.expectationText}
                        </b>
                      </div>
                      <div>
                        <span>对账</span>
                        <b>
                          <Tag tone={proof.version.alignmentTone}>
                            {proof.version.alignmentLabel}
                          </Tag>
                          {proof.version.staleReasonsText ? (
                            <span className="muted small"> {proof.version.staleReasonsText}</span>
                          ) : null}
                        </b>
                      </div>
                      <div>
                        <span>生成时间</span>
                        <b className="muted small">{formatDateTime(proof.generatedAt)}</b>
                      </div>
                    </div>
                    <p className="muted small">{proof.boundaryText}</p>

                    {proof.emptyStates.map((empty) => (
                      <div
                        key={empty.kind}
                        className={`notice${
                          empty.tone === 'ok'
                            ? ' notice-ok'
                            : empty.tone === 'warn' || empty.tone === 'danger'
                              ? ' notice-warn'
                              : ''
                        }`}
                      >
                        <b>{empty.title}</b>
                        <p>{empty.detail}</p>
                      </div>
                    ))}

                    <h3 className="scenario-section-title">计数</h3>
                    <div className="version-accept-list">
                      {proof.countRows.map((row) => (
                        <div key={row.key}>
                          <span>{row.label}</span>
                          <b
                            className={
                              row.tone === 'danger'
                                ? 'text-danger'
                                : row.tone === 'warn'
                                  ? 'is-warn-text'
                                  : undefined
                            }
                          >
                            {row.value}
                            {row.detail ? (
                              <span className="muted small"> · {row.detail}</span>
                            ) : null}
                          </b>
                        </div>
                      ))}
                    </div>
                    {proof.gapCodeRows.length === 0 ? null : (
                      <details className="version-expect-history">
                        <summary>按 gap code 计数（{proof.gapCodeRows.length} 类）</summary>
                        {proof.gapCodeRows.map((row) => (
                          <p key={row.key} className="muted small">
                            <code>{row.key}</code> {row.label} · {row.value}
                          </p>
                        ))}
                      </details>
                    )}

                    <h3 className="scenario-section-title">
                      子句（{proof.clauseKept}/{proof.clauseTotal}）
                    </h3>
                    {proof.clauseTruncationText ? (
                      <p className="notice notice-warn">{proof.clauseTruncationText}</p>
                    ) : null}
                    {proof.clauses.length === 0 ? (
                      <p className="muted small">没有可展示的子句。</p>
                    ) : (
                      <ul className="mission-list">
                        {proof.clauses.map((clause) => (
                          <li key={clause.key}>
                            <div className="finding-head">
                              <Tag tone={clause.statusTone}>{clause.statusLabel}</Tag>
                              <code>{clause.key}</code>
                              <span className="muted small">{clause.sourceLabel}</span>
                              <Tag tone={clause.supported ? 'ok' : 'warn'}>
                                {clause.supported ? 'supported' : '未证明'}
                              </Tag>
                            </div>
                            <p title={clause.textFull}>{clause.text}</p>
                            {clause.textTruncated ? (
                              <p className="muted small">
                                文本已截断，全文 {clause.textOriginalLength} 字。
                              </p>
                            ) : null}
                            <p className="muted small">{clause.goalsText}</p>
                            <p className="muted small">{clause.items.summaryText}</p>
                            {clause.items.truncationText ? (
                              <p className="muted small">{clause.items.truncationText}</p>
                            ) : null}
                            {clause.items.entries.length === 0 ? null : (
                              <ul className="version-ready-notes">
                                {clause.items.entries.map((item) => (
                                  <li key={item.id}>
                                    <code>{item.id}</code> {item.name} · {item.status} ·{' '}
                                    {item.progressText}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {clause.gaps.length === 0 ? (
                              <p className="muted small">（本子句没有 gap）</p>
                            ) : (
                              <ul className="version-ready-notes">
                                {clause.gaps.map((gap) => (
                                  <li key={gap.code}>
                                    <Tag
                                      tone={gap.severity === 'blocking' ? 'danger' : 'warn'}
                                    >
                                      {gap.severityLabel}
                                    </Tag>
                                    <code>{gap.code}</code> {gap.message} · {gap.count} 处
                                    {gap.truncationText ? (
                                      <span className="muted small">
                                        {' '}
                                        · {gap.truncationText}
                                      </span>
                                    ) : null}
                                    <div className="muted small">
                                      关闭命令：<code>{gap.closeHint}</code>{' '}
                                      <button
                                        type="button"
                                        className="link-button"
                                        onClick={() => copyText(gap.closeHint)}
                                      >
                                        复制
                                      </button>
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">关闭提示（{proof.hints.length}）</h3>
                    {proof.hints.length === 0 ? (
                      <p className="muted small">没有 gap，因此没有关闭提示。</p>
                    ) : (
                      <ul className="mission-list">
                        {proof.hints.map((hint) => (
                          <li key={hint.code}>
                            <div className="finding-head">
                              <Tag
                                tone={hint.severity === 'blocking' ? 'danger' : 'warn'}
                              >
                                {hint.severityLabel}
                              </Tag>
                              <code>{hint.code}</code>
                              <b>{hint.label}</b>
                              <span className="muted small">
                                {hint.count} 处 · {hint.heuristicText}
                              </span>
                            </div>
                            <p>{hint.message}</p>
                            <p className="muted small">引用：{hint.refsText}</p>
                            {hint.truncationText ? (
                              <p className="muted small">{hint.truncationText}</p>
                            ) : null}
                            <p className="muted small">
                              关闭命令：<code>{hint.closeHint}</code>{' '}
                              <button
                                type="button"
                                className="link-button"
                                onClick={() => copyText(hint.closeHint)}
                              >
                                复制
                              </button>
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">未知（{proof.unknowns.length}）</h3>
                    {proof.unknowns.length === 0 ? (
                      <p className="muted small">没有未知项。</p>
                    ) : (
                      <ul className="mission-list">
                        {proof.unknowns.map((unknown) => (
                          <li key={unknown.code}>
                            <Tag tone="warn">{unknown.label}</Tag>
                            <code>{unknown.code}</code>
                            <span className="muted small">{unknown.count} 处</span>
                            <p>{unknown.message}</p>
                            {unknown.refs.length === 0 ? null : (
                              <p className="muted small">引用：{unknown.refsText}</p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'experience' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>体验验收</h2>
                    <p className="muted small">
                      只读消费 core 的 experience-context/v1；草案预演与提案命令直接调用
                      buildExperienceProposalCommand。页面只分组、格式化与截断，不重算
                      outcome、上限或版本归属。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {experienceContext
                        ? `${experienceContext.schemaVersion} · revision ${experienceContext.baseRevision}`
                        : '—'}
                    </span>
                    {!writable ? <Tag tone="neutral">只读</Tag> : null}
                  </div>
                </div>

                {experienceContextState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建体验上下文</b>
                    <p>{experienceContextState.error}</p>
                  </div>
                ) : experienceContext === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <h3 className="scenario-section-title">版本体验</h3>
                    <div className="version-accept-list">
                      <div>
                        <span>版本交付承诺</span>
                        <b title={experienceContext.version.delivery || undefined}>
                          {experienceDeliveryText(experienceContext)}
                        </b>
                      </div>
                      <div>
                        <span>版本预期</span>
                        <b title={experienceContext.version.expectation ?? undefined}>
                          {experienceExpectationText(experienceContext)}
                        </b>
                      </div>
                      <div>
                        <span>覆盖计数</span>
                        <b>{experienceCountsSummary(experienceContext)}</b>
                      </div>
                      <div>
                        <span>版本状态</span>
                        <b>
                          <StatusPill status={experienceContext.version.status} />
                        </b>
                      </div>
                    </div>
                    <p className="muted small">
                      生成于 {formatDateTime(experienceContext.generatedAt)} · 观察只来自
                      experience.recorded 事件，每个场景只显示最新一条。
                    </p>

                    <h3 className="scenario-section-title">
                      最新观察（{experienceContext.observations.length}）
                    </h3>
                    {experienceObservationEmptyText(experienceContext) ? (
                      <p className="muted small">
                        {experienceObservationEmptyText(experienceContext)}
                      </p>
                    ) : (
                      <ul className="mission-list">
                        {experienceObservationRows.map((row) => (
                          <li key={row.scenarioKey}>
                            <Tag tone={row.outcomeTone}>{row.outcomeLabel}</Tag>
                            <code>{row.scenarioKey}</code>
                            <span title={row.titleFull}>{row.title}</span>
                            <span className="muted small" title={row.expectationFull}>
                              预期：{row.expectation}
                            </span>
                            <span className="muted small" title={row.descriptionFull}>
                              实际：{row.description}
                            </span>
                            {row.reason ? (
                              <span className="muted small">依据：{row.reason}</span>
                            ) : null}
                            <span className="muted small">
                              revision {row.projectRevision} · {formatDateTime(row.recordedAt)} ·{' '}
                              {row.actorType}:{row.actorId}
                              {row.experienceId ? ` · ${row.experienceId}` : ''}
                              {row.truncated ? ' · 长文本已截断' : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}

                    <h4>未答问询（{experienceContext.inquiries.length}）</h4>
                    {experienceInquiryEmptyText(experienceContext) ? (
                      <p className="muted small">{experienceInquiryEmptyText(experienceContext)}</p>
                    ) : (
                      <ul className="mission-list">
                        {experienceContext.inquiries.map((entry) => (
                          <li key={entry.id}>
                            <Tag tone={entry.blocking ? 'danger' : 'neutral'}>
                              {entry.blocking ? '阻塞' : '非阻塞'}
                            </Tag>
                            <code>{entry.id}</code>
                            <span>{entry.question}</span>
                            {entry.options.length > 0 ? (
                              <span className="muted small">
                                选项：
                                {entry.options
                                  .map((option) =>
                                    option.tradeoff
                                      ? `${option.label}（${option.tradeoff}）`
                                      : option.label,
                                  )
                                  .join(' / ')}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h4>启发式提示（{experienceContext.hints.length}）</h4>
                    {experienceHintGroups.length === 0 ? (
                      <p className="muted small">没有启发式提示。</p>
                    ) : (
                      experienceHintGroups.map((group) => (
                        <div key={group.code}>
                          <div className="finding-head">
                            <Tag tone={group.severity === 'warning' ? 'warn' : 'neutral'}>
                              {group.severityLabel}
                            </Tag>
                            <b>{group.label}</b>
                            <code>{group.code}</code>
                            <span className="muted small">
                              启发式 · {group.hints.length} 条
                            </span>
                          </div>
                          <ul className="version-ready-notes">
                            {group.messages.map((message, index) => (
                              <li key={`${group.code}-${index}`}>{message}</li>
                            ))}
                          </ul>
                        </div>
                      ))
                    )}

                    <h3 className="scenario-section-title">体验覆盖</h3>
                    <p className="muted small">
                      只读消费 core 的 experience-cover/v1（与 CLI <code>rdhub cover</code>{' '}
                      同源）：按场景分组缺口、观察与未绑定观察，不重算 gap、严重度或进度。
                      这里不提供记录、批准或应用按钮。
                    </p>
                    {experienceCoverState.error !== null ? (
                      <div className="notice notice-warn">
                        <b>无法构建体验覆盖</b>
                        <p>{experienceCoverState.error}</p>
                      </div>
                    ) : !relatedReady ? (
                      <p className="muted small">
                        {relatedState === 'error'
                          ? `体验场景加载失败：${relatedError ?? '未知错误'}`
                          : '体验场景加载中：覆盖要等场景就绪后再计算，不把加载中当成空场景。'}
                      </p>
                    ) : experienceCover === null ? (
                      <p className="muted small">还没有选中版本。</p>
                    ) : (
                      <>
                        {experienceCover.summaryLines.map((line, index) => (
                          <p key={index} className={index === 0 ? 'small' : 'muted small'}>
                            {line}
                          </p>
                        ))}
                        <div className="proposal-actions">
                          <button type="button" onClick={() => setTab('scenarios')}>
                            打开体验场景
                          </button>
                          <button type="button" onClick={() => onNavigate('inbox')}>
                            打开判断台（问询）
                          </button>
                          <span className="muted small">
                            未答问询 {experienceCover.counts.byGap.open_inquiry} 条
                          </span>
                        </div>

                        {experienceCover.empty.scenarios === null ? null : (
                          <p className="muted small">{experienceCover.empty.scenarios}</p>
                        )}
                        {experienceCover.empty.observations === null ? null : (
                          <p className="muted small">{experienceCover.empty.observations}</p>
                        )}
                        {experienceCover.counts.observations.fail > 0 ? (
                          <p className="notice notice-warn">
                            {experienceCover.empty.failedObservations}
                          </p>
                        ) : (
                          <p className="muted small">{experienceCover.empty.failedObservations}</p>
                        )}
                        {experienceCover.empty.gaps === null ? null : (
                          <p className="muted small">{experienceCover.empty.gaps}</p>
                        )}

                        {experienceCover.scenarios.length === 0 ? null : (
                          <ul className="mission-list">
                            {experienceCover.scenarios.map((scenario) => (
                              <li key={scenario.scenarioId}>
                                <Tag tone={scenario.complete ? 'ok' : 'warn'}>
                                  {scenario.complete ? '无缺口' : '有缺口'}
                                </Tag>
                                <b>{scenario.title}</b>
                                <code>{scenario.scenarioId}</code>
                                <span className="muted small">{scenario.coverageLine}</span>
                                {scenario.itemsTruncated || scenario.checksTruncated ? (
                                  <span className="muted small">详情已按上限截断</span>
                                ) : null}
                                {scenario.observation === null ? (
                                  <span className="muted small">
                                    {scenario.observationEmptyText}
                                  </span>
                                ) : (
                                  <span>
                                    <Tag tone={scenario.observation.outcomeTone}>
                                      {scenario.observation.outcomeLabel}
                                    </Tag>
                                    <code>{scenario.observation.scenarioKey}</code>
                                    <span>{scenario.observation.title}</span>
                                    {scenario.observationStale ? (
                                      <Tag tone="warn">可能过期</Tag>
                                    ) : null}
                                    <span className="muted small">
                                      revision {scenario.observation.projectRevision} ·{' '}
                                      {formatDateTime(scenario.observation.recordedAt)}
                                    </span>
                                  </span>
                                )}
                                {scenario.gaps.length === 0 ? (
                                  <span className="muted small">{scenario.gapEmptyText}</span>
                                ) : (
                                  <ul className="version-ready-notes">
                                    {scenario.gaps.map((gap) => (
                                      <li key={gap.code}>
                                        <b>{gap.label}</b> <code>{gap.code}</code>{' '}
                                        <span className="muted small">
                                          引用：{gap.refsText}
                                        </span>
                                        <p className="muted small">{gap.closeHint}</p>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                                {scenario.titleCandidates.length === 0 ? null : (
                                  <div>
                                    <span className="muted small">
                                      标题候选（启发式，不是绑定）
                                    </span>
                                    <ul className="version-ready-notes">
                                      {scenario.titleCandidates.map((candidate) => (
                                        <li key={candidate.observation.eventId}>
                                          <Tag tone={candidate.observation.outcomeTone}>
                                            {candidate.observation.outcomeLabel}
                                          </Tag>
                                          <code>{candidate.observation.scenarioKey}</code>
                                          <span>{candidate.observation.title}</span>
                                          {candidate.stale ? (
                                            <Tag tone="warn">可能过期</Tag>
                                          ) : null}
                                          <span className="muted small">
                                            {candidate.bindingLabel}
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}

                        <h4>
                          未绑定观察（{experienceCover.counts.unboundObservations}）
                        </h4>
                        {experienceCover.empty.unboundObservations === null ? (
                          <ul className="mission-list">
                            {experienceCover.unboundObservations.map((observation) => (
                              <li key={observation.eventId}>
                                <Tag tone={observation.outcomeTone}>
                                  {observation.outcomeLabel}
                                </Tag>
                                <code>{observation.scenarioKey}</code>
                                <span>{observation.title}</span>
                                <span className="muted small">
                                  revision {observation.projectRevision} ·{' '}
                                  {formatDateTime(observation.recordedAt)}
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="muted small">
                            {experienceCover.empty.unboundObservations}
                          </p>
                        )}

                        <h4>失败观察（{experienceCover.counts.observations.fail}）</h4>
                        {experienceCover.failedObservations.length === 0 ? (
                          <p className="muted small">{experienceCover.empty.failedObservations}</p>
                        ) : (
                          <ul className="mission-list">
                            {experienceCover.failedObservations.map((failed) => (
                              <li key={failed.observation.eventId}>
                                <Tag tone="danger">{failed.observation.outcomeLabel}</Tag>
                                <Tag tone="neutral">{failed.source}</Tag>
                                <code>{failed.observation.scenarioKey}</code>
                                <span>{failed.observation.title}</span>
                              </li>
                            ))}
                          </ul>
                        )}

                        <h4>承诺子句（{experienceCover.clauses.length}）</h4>
                        {experienceCover.empty.clauses !== null ? (
                          <p className="muted small">{experienceCover.empty.clauses}</p>
                        ) : (
                          <ul className="mission-list">
                            {experienceCover.clauses.map((clause) => (
                              <li key={clause.key}>
                                <Tag
                                  tone={
                                    clause.status === 'covered'
                                      ? 'ok'
                                      : clause.status === 'explained'
                                        ? 'neutral'
                                        : 'warn'
                                  }
                                >
                                  {clause.statusLabel}
                                </Tag>
                                <code>{clause.key}</code>
                                <span>{clause.text}</span>
                                {clause.goalIds.length === 0 ? null : (
                                  <span className="muted small">
                                    目标：{clause.goalIds.join('、')}
                                  </span>
                                )}
                                {clause.closeHint === null ? null : (
                                  <p className="muted small">{clause.closeHint}</p>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}

                        <h4>未答问询（{experienceCover.inquiries.length}）</h4>
                        {experienceCover.empty.inquiries !== null ? (
                          <p className="muted small">{experienceCover.empty.inquiries}</p>
                        ) : (
                          <ul className="mission-list">
                            {experienceCover.inquiries.map((inquiry) => (
                              <li key={inquiry.id}>
                                <Tag tone={inquiry.blocking ? 'danger' : 'neutral'}>
                                  {inquiry.blockingLabel}
                                </Tag>
                                <code>{inquiry.id}</code>
                                <span>{inquiry.question}</span>
                                <span className="muted small">
                                  选项：{inquiry.optionsText}
                                </span>
                                <p className="muted small">{inquiry.closeHint}</p>
                              </li>
                            ))}
                          </ul>
                        )}

                        {experienceCover.truncationLines.map((line, index) => (
                          <p key={index} className="muted small">
                            截断：{line}
                          </p>
                        ))}
                        <details className="version-expect-history">
                          <summary>边界与说明</summary>
                          {experienceCover.notes.map((note, index) => (
                            <p key={index} className="muted small">
                              {note}
                            </p>
                          ))}
                          <p className="muted small">{experienceCover.gateText}</p>
                          <p className="muted small">{experienceCover.coverageBoundaryText}</p>
                        </details>
                      </>
                    )}

                    <h3 className="scenario-section-title">草案框</h3>
                    <p className="muted small">
                      结构与引用由 core 校验（{experienceContext.draft.schemaVersion}）：先预演，
                      再记录提案；草案只编译 record_experience。
                    </p>
                    <label className="field field-wide">
                      <span>体验草案 JSON（{experienceContext.draft.schemaVersion}）</span>
                      <textarea
                        rows={10}
                        value={experienceDraftText}
                        placeholder={`{\n  "schemaVersion": "${experienceContext.draft.schemaVersion}",\n  "version": "${experienceContext.version.id}",\n  "reason": "本轮体验验收",\n  "observations": [\n    {\n      "scenarioKey": "login",\n      "title": "登录",\n      "expectation": "能登录",\n      "description": "登录成功",\n      "outcome": "pass"\n    }\n  ]\n}`}
                        onChange={(event) => {
                          setExperienceDraftText(event.target.value);
                          setExperienceDraftError(null);
                          setExperienceNotice(null);
                          setExperiencePreview(null);
                        }}
                      />
                    </label>
                    <p className="muted small">
                      预览：{experienceDraftPreviewText(experienceDraftText)}
                    </p>
                    <details className="version-expect-history">
                      <summary>草案合同与上限</summary>
                      {experienceDraftContractLines(experienceContext.draft).map((line, index) => (
                        <p key={index} className="muted small">
                          {line}
                        </p>
                      ))}
                    </details>
                    {experienceDraftError !== null || experienceDraftCore.error !== null ? (
                      <p className="notice notice-warn">
                        {experienceDraftError ?? experienceDraftCore.error}
                      </p>
                    ) : null}
                    {experienceDraftCore.draft !== null ? (
                      <div className="version-accept-gaps">
                        {experienceDraftSummaryLines(experienceDraftCore.draft).map(
                          (line, index) => (
                            <span key={index} className="muted small">
                              {line}
                            </span>
                          ),
                        )}
                      </div>
                    ) : null}
                    <div className="proposal-actions">
                      <button
                        type="button"
                        disabled={experienceDraftText.trim().length === 0}
                        onClick={previewExperienceProposal}
                      >
                        预演
                      </button>
                    </div>

                    {experiencePreview === null ? null : (
                      <section className="plan-result">
                        <div className="panel-head">
                          <h3>预演结果：{experiencePreview.result.proposalId}</h3>
                          <span
                            className={`plan-badge${
                              experiencePreview.result.ok ? ' is-applied' : ''
                            }`}
                          >
                            {experiencePreview.result.ok ? '可记录' : '未通过'}
                          </span>
                        </div>
                        {experienceProposalSummaryLines(experiencePreview.result).map(
                          (line, index) => (
                            <p key={index} className="muted small">
                              {line}
                            </p>
                          ),
                        )}
                        {experiencePreview.revision === state.project.revision ? null : (
                          <p className="notice notice-warn">
                            revision 已从 {experiencePreview.revision} 变化为{' '}
                            {state.project.revision}：请重新预演后再记录。
                          </p>
                        )}
                        {experiencePreview.result.findings.length === 0 ? (
                          <p className="muted small">没有检查发现。</p>
                        ) : (
                          <ul className="proposal-findings">
                            {experiencePreview.result.findings.map((finding, index) => (
                              <li
                                key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                                className={`proposal-finding is-${
                                  finding.severity === 'blocking' ? 'blocking' : 'warning'
                                }`}
                              >
                                <Tag
                                  tone={finding.severity === 'blocking' ? 'danger' : 'warn'}
                                >
                                  {finding.severity}
                                </Tag>
                                <span>{finding.code}</span>
                                {finding.commandIndex === null ? null : (
                                  <span className="muted small">
                                    第 {finding.commandIndex + 1} 条
                                  </span>
                                )}
                                <span>{finding.message}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                    )}

                    <div className="proposal-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={
                          !writable ||
                          experiencePreview === null ||
                          !experiencePreview.result.ok ||
                          experiencePreview.revision !== state.project.revision
                        }
                        onClick={recordExperienceProposal}
                      >
                        记录提案
                      </button>
                      {writable ? null : (
                        <span className="muted small">只读成员可以预演，但不能记录提案。</span>
                      )}
                    </div>
                    {experienceNotice === null ? null : (
                      <p className="notice notice-ok">{experienceNotice}</p>
                    )}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'converge' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>收敛路径</h2>
                    <p className="muted small">
                      只读消费 core 的 converge/v1 与 converge-draft/v1：直接调用 buildConverge /
                      buildConvergeDraft，页面只按阶段分组与格式化，不重算动作、严重度、上限或截断。
                      这里只提供可复制的 CLI 命令，不自动应用、不写库。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {converge ? `${converge.schemaVersion} · revision ${converge.revision}` : '—'}
                    </span>
                    <Tag tone="neutral">只读</Tag>
                  </div>
                </div>

                {convergeState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建收敛计划</b>
                    <p>{convergeState.error}</p>
                  </div>
                ) : converge === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      <div>
                        <span>版本</span>
                        <b>
                          <StatusPill status={converge.version.status} /> {converge.version.name}
                        </b>
                      </div>
                      <div>
                        <span>预期</span>
                        <b
                          className={
                            converge.version.expectationText.startsWith('（')
                              ? 'is-warn-text'
                              : undefined
                          }
                        >
                          {converge.version.expectationText}
                        </b>
                      </div>
                      <div>
                        <span>交付进度</span>
                        <b
                          className={
                            converge.version.progressText.includes('未知')
                              ? 'is-unknown'
                              : undefined
                          }
                        >
                          {converge.version.progressText}
                        </b>
                      </div>
                      <div>
                        <span>动作</span>
                        <b>{converge.counts.summaryText}</b>
                      </div>
                      <div>
                        <span>生成时间</span>
                        <b className="muted small">{formatDateTime(converge.generatedAt)}</b>
                      </div>
                    </div>

                    {converge.emptyState ? (
                      <div className="notice">
                        <b>{converge.emptyState.title}</b>
                        <p className="muted small">{converge.emptyState.detail}</p>
                      </div>
                    ) : null}

                    {converge.truncationText ? (
                      <p className="notice notice-warn">{converge.truncationText}</p>
                    ) : null}

                    <h3 className="scenario-section-title">
                      未知（{converge.unknowns.length}）
                    </h3>
                    <p className="muted small">{converge.unknownState.detail}</p>
                    {converge.unknowns.length === 0 ? (
                      <p className="muted small">没有未知项。</p>
                    ) : (
                      <ul className="mission-list">
                        {converge.unknowns.map((unknown) => (
                          <li key={unknown.key}>
                            <div className="finding-head">
                              <Tag tone="warn">{unknown.stageLabel}</Tag>
                              <code>{unknown.code}</code>
                              <span className="muted small">{unknown.count} 处</span>
                            </div>
                            <p>{unknown.message}</p>
                            <p className="muted small">引用：{unknown.refsText}</p>
                          </li>
                        ))}
                      </ul>
                    )}

                    {converge.stages.map((group) => (
                      <div key={group.stage}>
                        <h3 className="scenario-section-title">
                          {group.label}（{group.kept}/{group.total}）
                        </h3>
                        <p className="muted small">{group.sourceText}</p>
                        {group.truncationText ? (
                          <p className="notice notice-warn">{group.truncationText}</p>
                        ) : null}
                        {group.actions.length === 0 ? (
                          <p className="muted small">本阶段没有动作。</p>
                        ) : (
                          <ul className="mission-list">
                            {group.actions.map((action) => (
                              <li key={action.key}>
                                <div className="finding-head">
                                  <Tag tone={action.tone}>{action.severityLabel}</Tag>
                                  <Tag tone="neutral">{action.stageLabel}</Tag>
                                  <code>{action.code}</code>
                                  <span className="muted small">{action.refId}</span>
                                </div>
                                <p>{action.why}</p>
                                {action.command !== null ? (
                                  <p className="muted small">
                                    命令：<code>{action.command}</code>{' '}
                                    <button
                                      type="button"
                                      className="link-button"
                                      onClick={() => {
                                        if (action.command !== null) copyText(action.command);
                                      }}
                                    >
                                      复制
                                    </button>
                                  </p>
                                ) : (
                                  <p className="muted small">
                                    TODO：{action.todo ?? '来源没有给出关闭方式'}
                                  </p>
                                )}
                                {action.next !== action.command ? (
                                  <p className="muted small">关闭提示：{action.next}</p>
                                ) : null}
                                <p className="muted small">
                                  引用：{action.refsText}
                                  {action.refsTruncated ? ' · 已截断' : ''}
                                </p>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}

                    <h3 className="scenario-section-title">草案与提案命令</h3>
                    <p className="muted small">
                      草案由 core 的 buildConvergeDraft 生成；命令只供复制到 CLI 执行，
                      网页不会运行、不会自动应用，也不会写库。
                    </p>
                    {convergeDraftSummary ? (
                      <div className="version-accept-list">
                        <div>
                          <span>草案</span>
                          <b>
                            <code>{convergeDraftSummary.schemaVersion}</code> · 版本{' '}
                            {convergeDraftSummary.version}
                          </b>
                        </div>
                        <div>
                          <span>基线 revision</span>
                          <b>{convergeDraftSummary.baseRevision}</b>
                        </div>
                        <div>
                          <span>条目</span>
                          <b>
                            {convergeDraftSummary.entryCount} 条 · 带命令{' '}
                            {convergeDraftSummary.commandCount} · TODO{' '}
                            {convergeDraftSummary.todoCount}
                          </b>
                        </div>
                        {convergeDraftSummary.stages.map((stage) => (
                          <div key={stage.stage}>
                            <span>{stage.label}</span>
                            <b>
                              {stage.total} 条 · 带命令 {stage.withCommand} · TODO {stage.todo}
                            </b>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    <ul className="mission-list">
                      {convergeCommands.map((hint) => (
                        <li key={hint.key}>
                          <div className="finding-head">
                            <Tag tone="neutral">{hint.label}</Tag>
                            <code>{hint.command}</code>
                            <button
                              type="button"
                              className="link-button"
                              onClick={() => copyText(hint.command)}
                            >
                              复制
                            </button>
                          </div>
                          <p className="muted small">{hint.detail}</p>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            ) : null}

            {tab === 'requirement' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>需求论证</h2>
                    <p className="muted small">
                      只读消费 core 的 requirement-context/v1；草案结构与引用直接交给
                      parseRequirementDraft / buildRequirementProposalCommand。
                      页面只分组、格式化与预演，不重算规则，也不判定验收。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {requirementContext
                        ? `${requirementContext.schemaVersion} · revision ${requirementContext.baseRevision}`
                        : '—'}
                    </span>
                    {!writable ? <Tag tone="neutral">只读</Tag> : null}
                  </div>
                </div>

                {requirementState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建需求论证上下文</b>
                    <p>{requirementState.error}</p>
                  </div>
                ) : requirementContext === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <h3 className="scenario-section-title">承诺与预期</h3>
                    <div className="version-accept-list">
                      <div>
                        <span>版本交付承诺</span>
                        <b title={requirementContext.version.promise || undefined}>
                          {requirementPromiseText(requirementContext)}
                        </b>
                      </div>
                      <div>
                        <span>版本预期</span>
                        <b title={requirementContext.version.expectation ?? undefined}>
                          {requirementExpectationText(requirementContext)}
                        </b>
                      </div>
                      <div>
                        <span>论证计数</span>
                        <b>
                          活动 {requirementContext.counts.requirements.active} · 全部{' '}
                          {requirementContext.counts.requirements.total} · 已取代{' '}
                          {requirementContext.counts.requirements.superseded}
                        </b>
                      </div>
                      <div>
                        <span>来源事实</span>
                        <b>{requirementContext.counts.facts.total} 条</b>
                      </div>
                      <div>
                        <span>生成时间</span>
                        <b className="muted small">{formatDateTime(requirementContext.generatedAt)}</b>
                      </div>
                    </div>
                    <p className="muted small">{requirementContext.boundary.apply}</p>

                    {requirementTruncations.length === 0 ? null : (
                      <div className="notice notice-warn">
                        <b>上下文已截断</b>
                        {requirementTruncations.map((line, index) => (
                          <p key={index} className="muted small">{line}</p>
                        ))}
                      </div>
                    )}

                    <h3 className="scenario-section-title">
                      活动论证（{requirementContext.requirements.length}）
                    </h3>
                    {requirementEmpty !== null ? (
                      <p className="muted small">{requirementEmpty}</p>
                    ) : (
                      requirementGroups.map((group) => (
                        <div key={group.kind}>
                          <h4>{group.label}（{group.entries.length}）</h4>
                          <ul className="mission-list">
                            {group.entries.map((entry) => (
                              <li key={entry.requirementId}>
                                <div className="finding-head">
                                  <Tag tone="neutral">{group.label}</Tag>
                                  <code>{entry.requirementId}</code>
                                  <span className="muted small">
                                    r{entry.projectRevision} · {formatDateTime(entry.recordedAt)} ·{' '}
                                    {entry.actorType}:{entry.actorId}
                                  </span>
                                </div>
                                <p>{entry.text}</p>
                                {entry.refs.length === 0 ? null : (
                                  <p className="muted small">引用：{entry.refs.join('、')}</p>
                                )}
                                {entry.falsify === null ? null : (
                                  <p className="muted small">可证伪：{entry.falsify}</p>
                                )}
                                {entry.reason === null ? null : (
                                  <p className="muted small">原因：{entry.reason}</p>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))
                    )}

                    <h3 className="scenario-section-title">提示（启发式，不是结论）</h3>
                    {requirementHintEmpty !== null ? (
                      <p className="muted small">{requirementHintEmpty}</p>
                    ) : (
                      <ul className="mission-list">
                        {requirementHints.map((hint) => (
                          <li key={hint.code}>
                            <div className="finding-head">
                              <Tag tone={hint.severity === 'warning' ? 'warn' : 'neutral'}>
                                {hint.severityLabel}
                              </Tag>
                              <b>{hint.label}</b>
                              <code>{hint.code}</code>
                              <span className="muted small">启发式</span>
                            </div>
                            <p>{hint.message}</p>
                            <p className="muted small">关闭：{hint.closeHint}</p>
                            <p className="muted small">相关：{hint.refsText}</p>
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">草案</h3>
                    <p className="muted small">
                      结构与引用由 core 校验（{requirementContext.draft.schemaVersion}）：先预演，
                      再记录提案；记录后仍需在「预审提案」批准并应用，论证不会立即生效。
                    </p>
                    <div className="row-actions">
                      <button
                        type="button"
                        onClick={() => {
                          setRequirementDraftText(requirementDraftSkeleton(requirementContext));
                          setRequirementDraftError(null);
                          setRequirementPreview(null);
                          setRequirementNotice(null);
                        }}
                      >
                        填入骨架
                      </button>
                      <span className="muted small">骨架只引用当前上下文里的事实，仍需人工改写。</span>
                    </div>
                    <label className="field field-wide">
                      <span>需求草案 JSON（{requirementContext.draft.schemaVersion}）</span>
                      <textarea
                        rows={12}
                        value={requirementDraftText}
                        placeholder={`{\n  "schemaVersion": "${requirementContext.draft.schemaVersion}",\n  "version": "${requirementContext.version.id}",\n  "baseRevision": ${requirementContext.baseRevision},\n  "reason": "补齐需求论证",\n  "requirements": [\n    { "kind": "problem", "text": "……", "refs": ["version:${requirementContext.version.id}"] }\n  ]\n}`}
                        onChange={(event) => {
                          setRequirementDraftText(event.target.value);
                          setRequirementDraftError(null);
                          setRequirementNotice(null);
                          setRequirementPreview(null);
                        }}
                      />
                    </label>
                    <details className="version-expect-history">
                      <summary>草案合同与上限</summary>
                      {requirementDraftContractLines(requirementContext.draft).map((line, index) => (
                        <p key={index} className="muted small">{line}</p>
                      ))}
                    </details>
                    {requirementDraftError === null ? null : (
                      <p className="notice notice-warn">{requirementDraftError}</p>
                    )}
                    {requirementDraftText.trim().length === 0 || requirementDraftParsed.ok ? null : (
                      <p className="notice notice-warn">
                        {requirementDraftParsed.code === null ? null : (
                          <code>[{requirementDraftParsed.code}]</code>
                        )}{' '}
                        {requirementDraftParsed.message}
                      </p>
                    )}
                    {requirementDraftParsed.ok ? (
                      <div className="version-accept-gaps">
                        {requirementDraftSummaryLines(requirementDraftParsed.draft).map((line, index) => (
                          <span key={index} className="muted small">{line}</span>
                        ))}
                      </div>
                    ) : null}
                    <div className="proposal-actions">
                      <button
                        type="button"
                        disabled={requirementDraftText.trim().length === 0}
                        onClick={previewRequirementProposal}
                      >
                        预演
                      </button>
                    </div>

                    {requirementPreview === null ? null : (
                      <section className="plan-result">
                        <div className="panel-head">
                          <h3>预演结果：{requirementPreview.result.proposalId}</h3>
                          <span
                            className={`plan-badge${requirementPreview.result.ok ? ' is-applied' : ''}`}
                          >
                            {requirementPreview.result.ok ? '可记录' : '未通过'}
                          </span>
                        </div>
                        {requirementProposalSummaryLines(requirementPreview.result).map((line, index) => (
                          <p key={index} className="muted small">{line}</p>
                        ))}
                        {requirementPreview.revision === state.project.revision ? null : (
                          <p className="notice notice-warn">
                            revision 已从 {requirementPreview.revision} 变化为{' '}
                            {state.project.revision}：请重新预演后再记录。
                          </p>
                        )}
                        {requirementPreview.result.findings.length === 0 ? (
                          <p className="muted small">没有检查发现。</p>
                        ) : (
                          <ul className="proposal-findings">
                            {requirementPreview.result.findings.map((finding, index) => (
                              <li
                                key={`${finding.code}-${finding.commandIndex ?? 'plan'}-${index}`}
                                className={`proposal-finding is-${
                                  finding.severity === 'blocking' ? 'blocking' : 'warning'
                                }`}
                              >
                                <Tag
                                  tone={finding.severity === 'blocking' ? 'danger' : 'warn'}
                                >
                                  {finding.severity}
                                </Tag>
                                <span>{finding.code}</span>
                                {finding.commandIndex === null ? null : (
                                  <span className="muted small">
                                    第 {finding.commandIndex + 1} 条
                                  </span>
                                )}
                                <span>{finding.message}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                    )}

                    <div className="proposal-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={
                          !writable ||
                          requirementPreview === null ||
                          !requirementPreview.result.ok ||
                          requirementPreview.revision !== state.project.revision
                        }
                        onClick={recordRequirementProposal}
                      >
                        记录提案
                      </button>
                      {writable ? null : (
                        <span className="muted small">只读成员可以预演，但不能记录提案。</span>
                      )}
                    </div>
                    {requirementNotice === null ? null : (
                      <p className="notice notice-ok">{requirementNotice}</p>
                    )}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'source' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>需求源头</h2>
                    <p className="muted small">
                      只读消费 core 的 source/v1 与 source-coverage/v1：来源原文、块覆盖状态与未映射块
                      来自同一投影；页面只分组与格式化，不重切来源、不重算覆盖，也不发写请求。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {sourceView
                        ? `${sourceView.coverage.schemaVersion} · revision ${sourceView.coverage.baseRevision}`
                        : '—'}
                    </span>
                    <Tag tone="neutral">只读</Tag>
                  </div>
                </div>

                {sourceState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建需求源头</b>
                    <p>{sourceState.error}</p>
                  </div>
                ) : sourceView === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      <div>
                        <span>来源</span>
                        <b>{sourceView.coverage.counts.sources} 个</b>
                      </div>
                      <div>
                        <span>来源块</span>
                        <b>{sourceView.coverage.counts.chunks} 块</b>
                      </div>
                      {sourceCounts.map((count) => (
                        <div key={count.status}>
                          <span>{count.label}</span>
                          <b>{count.count}</b>
                        </div>
                      ))}
                      <div>
                        <span>论证</span>
                        <b>
                          活动 {sourceView.coverage.counts.requirements.active} · 已取代{' '}
                          {sourceView.coverage.counts.requirements.superseded}
                        </b>
                      </div>
                    </div>
                    <p className="muted small">{sourceCoverageSummaryText(sourceView.coverage)}</p>
                    <p className="muted small">{sourceView.coverage.boundary.statement}</p>
                    <p className="muted small">{SOURCE_READ_ONLY_NOTE}</p>

                    {sourceTruncations.length === 0 ? null : (
                      <div className="notice notice-warn">
                        <b>覆盖已截断（显式）</b>
                        {sourceTruncations.map((line, index) => (
                          <p key={index} className="muted small">{line}</p>
                        ))}
                      </div>
                    )}

                    <h3 className="scenario-section-title">
                      来源分组（{sourceView.coverage.sources.length}/
                      {sourceView.coverage.counts.sources}）
                    </h3>
                    {sourceEmpty !== null ? (
                      <p className="muted small">{sourceEmpty}</p>
                    ) : (
                      sourceGroups.map((group) => (
                        <div key={group.status}>
                          <h4>
                            <Tag tone={group.tone}>{group.label}</Tag>（{group.sources.length}）
                          </h4>
                          <ul className="mission-list">
                            {group.sources.map(({ source, text, uri }) => (
                              <li key={source.sourceId}>
                                <div className="finding-head">
                                  <code>{source.sourceId}</code>
                                  <b>{source.title}</b>
                                  <span className="muted small">
                                    {source.chunking} · {source.chunkCount} 块
                                  </span>
                                  {uri === null ? null : (
                                    <span className="muted small">{uri}</span>
                                  )}
                                </div>
                                <p className="muted small">
                                  块 {source.counts.chunks} · 已引用 {source.counts.mapped} / 仅被取代{' '}
                                  {source.counts.supersededOnly} / 未映射 {source.counts.unmapped} /
                                  分块未知 {source.counts.unknown}
                                </p>
                                <details>
                                  <summary>来源原文</summary>
                                  <pre>{text}</pre>
                                </details>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))
                    )}

                    <h3 className="scenario-section-title">
                      未映射块（{sourceView.coverage.counts.unmapped}）
                    </h3>
                    {sourceUnmappedEmpty !== null ? (
                      <p className="muted small">{sourceUnmappedEmpty}</p>
                    ) : (
                      <ul className="mission-list">
                        {sourceUnmapped.map((view) => (
                          <li key={view.label}>
                            <div className="finding-head">
                              <Tag tone={view.tone}>{view.statusLabel}</Tag>
                              <code>{view.label}</code>
                              <span className="muted small">{view.chunk.sourceTitle}</span>
                            </div>
                            <p className="muted small">{view.activeText}</p>
                            <p className="muted small">{view.supersededText}</p>
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">
                      块覆盖明细（{sourceChunks.length}/{sourceView.coverage.counts.chunks}）
                    </h3>
                    {sourceChunks.length === 0 ? (
                      <p className="muted small">还没有来源块。</p>
                    ) : (
                      <ul className="mission-list">
                        {sourceChunks.map((view) => (
                          <li key={view.label}>
                            <div className="finding-head">
                              <Tag tone={view.tone}>{view.statusLabel}</Tag>
                              <code>{view.label}</code>
                              <span className="muted small">{view.chunk.sourceTitle}</span>
                            </div>
                            <p className="muted small">{view.activeText}</p>
                            <p className="muted small">{view.supersededText}</p>
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">
                      草案命令（复制到终端；页面不执行）
                    </h3>
                    <div className="version-accept-gaps">
                      <code>{SOURCE_DRAFT_COMMAND}</code>
                      <div className="row-actions">
                        <button type="button" onClick={() => copyText(SOURCE_DRAFT_COMMAND)}>
                          复制命令
                        </button>
                      </div>
                      <p className="muted small">{SOURCE_DRAFT_COMMAND_NOTE}</p>
                    </div>
                  </>
                )}
              </section>
            ) : null}

            {tab === 'inception' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>开题</h2>
                    <p className="muted small">
                      只读消费 core 的 inception-context/v1：来源块与覆盖、现有论证、待答问询、规则与截断
                      来自同一投影；页面只展示，不重排、不重算截断或提示，也不发写请求。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {inception
                        ? `${inception.schemaVersion} · revision ${inception.baseRevision}`
                        : '—'}
                    </span>
                    <Tag tone="neutral">只读</Tag>
                  </div>
                </div>

                {inceptionState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建开题上下文</b>
                    <p>{inceptionState.error}</p>
                  </div>
                ) : inception === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      <div>
                        <span>版本</span>
                        <b>{inception.versionName}</b>
                      </div>
                      <div>
                        <span>交付承诺</span>
                        <b>{inception.promiseText}</b>
                      </div>
                      <div>
                        <span>版本预期</span>
                        <b>{inception.expectationText}</b>
                      </div>
                    </div>
                    {inception.countLines.map((line) => (
                      <p key={line} className="muted small">{line}</p>
                    ))}
                    <p className="muted small">{INCEPTION_READ_ONLY_NOTE}</p>

                    {inception.truncationLines.length === 0 ? null : (
                      <div className="notice notice-warn">
                        <b>上下文已截断（显式）</b>
                        {inception.truncationLines.map((line) => (
                          <p key={line} className="muted small">{line}</p>
                        ))}
                      </div>
                    )}

                    <h3 className="scenario-section-title">
                      来源块与覆盖（{inception.sources.length}）
                    </h3>
                    {inception.sourceEmptyText !== null ? (
                      <p className="muted small">{inception.sourceEmptyText}</p>
                    ) : (
                      <ul className="mission-list">
                        {inception.sources.map((source) => (
                          <li key={source.sourceId}>
                            <div className="finding-head">
                              <code>{source.sourceId}</code>
                              <b>{source.title}</b>
                              <span className="muted small">{source.chunkingText}</span>
                              <span className="muted small">{source.chunkCount} 块</span>
                              {source.uri === null ? null : (
                                <span className="muted small">{source.uri}</span>
                              )}
                            </div>
                            <p className="muted small">块引用：{source.chunkRefsText}</p>
                            {source.chunkMismatchText === null ? null : (
                              <p className="muted small is-warn-text">{source.chunkMismatchText}</p>
                            )}
                            {source.chunks.map((chunk) => (
                              <details key={chunk.ref}>
                                <summary>
                                  {chunk.ref}（第 {chunk.index} 块）
                                </summary>
                                <pre>{chunk.text}</pre>
                              </details>
                            ))}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">
                      现有论证（{inception.requirements.length}）
                    </h3>
                    {inception.requirementEmptyText !== null ? (
                      <p className="muted small">{inception.requirementEmptyText}</p>
                    ) : (
                      <ul className="mission-list">
                        {inception.requirements.map((view) => (
                          <li key={view.entry.requirementId}>
                            <div className="finding-head">
                              <Tag tone={view.entry.status === 'active' ? 'ok' : 'neutral'}>
                                {view.statusLabel}
                              </Tag>
                              <b>{view.kindLabel}</b>
                              <code>{view.entry.requirementId}</code>
                            </div>
                            <p>{view.entry.text}</p>
                            <p className="muted small">引用：{view.refsText}</p>
                            {view.falsifyText === null ? null : (
                              <p className="muted small">{view.falsifyText}</p>
                            )}
                            {view.supersedesText === null ? null : (
                              <p className="muted small">{view.supersedesText}</p>
                            )}
                            {view.supersededByText === null ? null : (
                              <p className="muted small">{view.supersededByText}</p>
                            )}
                            {view.reasonText === null ? null : (
                              <p className="muted small">{view.reasonText}</p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">
                      待答问询（{inception.inquiries.length}）
                    </h3>
                    {inception.inquiryEmptyText !== null ? (
                      <p className="muted small">{inception.inquiryEmptyText}</p>
                    ) : (
                      <ul className="mission-list">
                        {inception.inquiries.map((view) => (
                          <li key={view.entry.id}>
                            <div className="finding-head">
                              <Tag tone={view.entry.blocking ? 'warn' : 'neutral'}>
                                {view.blockingText}
                              </Tag>
                              <b>{view.entry.question}</b>
                              <code>{view.entry.id}</code>
                            </div>
                            <p className="muted small">
                              {view.scopeText} · {view.ageText}
                            </p>
                            <p className="muted small">选项：{view.optionsText}</p>
                            {view.recommendationText === null ? null : (
                              <p className="muted small">{view.recommendationText}</p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">提示（启发式）</h3>
                    {inception.hintEmptyText !== null ? (
                      <p className="muted small">{inception.hintEmptyText}</p>
                    ) : (
                      <ul className="mission-list">
                        {inception.hints.map((view) => (
                          <li key={view.hint.code}>
                            <div className="finding-head">
                              <Tag tone={view.hint.severity === 'warning' ? 'warn' : 'neutral'}>
                                {view.severityLabel}
                              </Tag>
                              <b>{view.label}</b>
                              <code>{view.hint.code}</code>
                            </div>
                            <p>{view.hint.message}</p>
                            <p className="muted small">{view.hint.closeHint}</p>
                            <p className="muted small">引用：{view.refsText}</p>
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">规则与截断</h3>
                    <ul className="mission-list">
                      {inception.rules.map((rule) => (
                        <li key={rule}>{rule}</li>
                      ))}
                    </ul>
                    <ul className="mission-list">
                      {inception.truncations.map((view) => (
                        <li key={view.key}>
                          <span className={view.truncated ? 'is-warn-text' : 'muted small'}>
                            {view.text}
                          </span>
                        </li>
                      ))}
                    </ul>

                    <h3 className="scenario-section-title">
                      下一步命令（复制到终端；页面不执行）
                    </h3>
                    {inception.commands.map((hint) => (
                      <div className="version-accept-gaps" key={hint.key}>
                        <code>{hint.command}</code>
                        <div className="row-actions">
                          <button type="button" onClick={() => copyText(hint.command)}>
                            复制命令
                          </button>
                        </div>
                        <p className="muted small">{hint.note}</p>
                      </div>
                    ))}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'reality' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>工程现实</h2>
                    <p className="muted small">
                      只读消费 core 的 reality/v1：把每事项最新路径声明与改动 / 证据 / 完成事实对在一起。
                      页面只按固定 code 顺序分组与格式化，不重算漂移、严重度或覆盖；提示全部是启发式的，不进入门禁。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {reality ? `${reality.schemaVersion} · revision ${reality.revision}` : '—'}
                    </span>
                    <Tag tone="neutral">只读</Tag>
                  </div>
                </div>

                {realityState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建工程现实</b>
                    <p>{realityState.error}</p>
                  </div>
                ) : reality === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      <div>
                        <span>版本</span>
                        <b>{reality.version === null ? '（全项目）' : reality.version.name}</b>
                      </div>
                      <div>
                        <span>事项</span>
                        <b>{reality.counts.items}</b>
                      </div>
                      <div>
                        <span>已声明 / 未声明</span>
                        <b className={reality.counts.undeclared > 0 ? 'is-warn-text' : undefined}>
                          {reality.counts.declared} / {reality.counts.undeclared}
                        </b>
                      </div>
                      <div>
                        <span>改动（已覆盖）</span>
                        <b>
                          {reality.counts.changes}（{reality.counts.coveredChanges}）
                        </b>
                      </div>
                      <div>
                        <span>声明外改动</span>
                        <b
                          className={
                            reality.counts.outsidePathChanges > 0 ? 'is-warn-text' : undefined
                          }
                        >
                          {reality.counts.outsidePathChanges} 条 · {reality.counts.outsidePathFiles}{' '}
                          个文件
                        </b>
                      </div>
                      <div>
                        <span>提示</span>
                        <b>{reality.counts.hints}</b>
                      </div>
                    </div>

                    <h3 className="scenario-section-title">按 code 计数（固定顺序）</h3>
                    <div className="version-accept-list">
                      {realityCodeCountViews.map((view) => (
                        <div key={view.code}>
                          <span>
                            <code>{view.code}</code> · {view.label}（{view.severityLabel}）
                          </span>
                          <b className={view.count > 0 ? 'is-warn-text' : undefined}>
                            {view.count}
                          </b>
                        </div>
                      ))}
                    </div>

                    {realityEmpty === null ? null : (
                      <div className="notice">
                        <b>{realityEmpty.title}</b>
                        <p className="muted small">{realityEmpty.detail}</p>
                      </div>
                    )}

                    <h3 className="scenario-section-title">提示（启发式，不是结论）</h3>
                    <p className="muted small">{REALITY_HEURISTIC_TEXT}</p>
                    {realityHintGroups.filter((group) => group.total > 0).length === 0 ? (
                      <p className="muted small">（没有提示）</p>
                    ) : (
                      realityHintGroups
                        .filter((group) => group.total > 0)
                        .map((group) => (
                          <div key={group.code}>
                            <h4 className="scenario-section-title">
                              {group.label}（{group.total}）
                            </h4>
                            <p className="muted small">
                              {group.message} · 关闭方式：{group.closeHint}
                            </p>
                            <ul className="mission-list">
                              {group.hints.map((view) => (
                                <li key={view.key}>
                                  <div className="finding-head">
                                    <Tag tone={view.tone}>{view.severityLabel}</Tag>
                                    <Tag tone="neutral">{REALITY_HEURISTIC_LABEL}</Tag>
                                    <code>{view.hint.code}</code>
                                    <span>{view.hint.itemName}</span>
                                    <span className="muted small">{view.hint.count} 处</span>
                                    {view.hint.latestRevision === null ? null : (
                                      <span className="muted small">
                                        revision {view.hint.latestRevision}
                                      </span>
                                    )}
                                  </div>
                                  <p>{view.hint.message}</p>
                                  <p className="muted small">关闭提示：{view.hint.closeHint}</p>
                                  <p className="muted small">引用：{view.refsText}</p>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))
                    )}

                    <h3 className="scenario-section-title">
                      每事项明细（{realityEntries.length}）
                    </h3>
                    {realityEntries.length === 0 ? (
                      <p className="muted small">（该版本子树没有事项）</p>
                    ) : (
                      <ul className="mission-list">
                        {realityEntries.map((view) => (
                          <li key={view.entry.itemId}>
                            <div className="finding-head">
                              <StatusPill status={view.entry.status} />
                              <b>{view.entry.itemName}</b>
                              <code>{view.entry.itemId}</code>
                              <Tag tone={view.entry.declared ? 'ok' : 'warn'}>
                                {view.declaredLabel}
                              </Tag>
                            </div>
                            <p className="muted small">
                              声明路径：{view.pathsText}
                              {view.entry.declaredRevision === null
                                ? ''
                                : ` · revision ${view.entry.declaredRevision}`}
                              {view.entry.declaredAt === null
                                ? ''
                                : ` · ${formatDateTime(view.entry.declaredAt)}`}
                            </p>
                            {view.entry.declared ? (
                              <p className="muted small">理由：{view.reasonText}</p>
                            ) : null}
                            <p className="muted small">
                              改动 {view.entry.changes} · 声明后{' '}
                              {view.entry.changesAfterDeclaration} · 已覆盖{' '}
                              {view.entry.coveredChanges} · 声明外{' '}
                              {view.entry.outsidePathChanges} 条 / {view.entry.outsidePathFiles}{' '}
                              个文件
                              {view.entry.truncatedChanges > 0
                                ? ` · ${view.entry.truncatedChanges} 条改动文件清单被截断`
                                : ''}
                            </p>
                            {view.drifts.length === 0 ? (
                              <p className="muted small">（没有漂移提示）</p>
                            ) : (
                              <ul className="mission-list">
                                {view.drifts.map((drift) => (
                                  <li key={drift.code}>
                                    <div className="finding-head">
                                      <Tag tone={drift.tone}>{drift.severityLabel}</Tag>
                                      <Tag tone="neutral">{REALITY_HEURISTIC_LABEL}</Tag>
                                      <code>{drift.code}</code>
                                      <span>{drift.label}</span>
                                      <span className="muted small">{drift.count} 处</span>
                                      {drift.latestRevision === null ? null : (
                                        <span className="muted small">
                                          revision {drift.latestRevision}
                                        </span>
                                      )}
                                    </div>
                                    <p>{drift.message}</p>
                                    <p className="muted small">关闭提示：{drift.closeHint}</p>
                                    <p className="muted small">引用：{drift.refsText}</p>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}

                    {writable ? (
                      <div className="qa-form version-qa-form">
                        <h2>声明事项路径</h2>
                        <p className="muted small">
                          只提交一条 declare_item_paths（经 commandBatch）：路径按改动路径规则规范化，
                          命令层最终校验。声明只追加事实，不改变完成 / 交付门禁。
                        </p>
                        <div className="form-grid">
                          <label className="field">
                            <span>事项</span>
                            <select
                              value={declarationItemId}
                              disabled={reality.entries.length === 0}
                              onChange={(event) =>
                                setDeclarationForm({
                                  ...declarationForm,
                                  itemId: event.target.value,
                                })
                              }
                            >
                              {reality.entries.length === 0 ? (
                                <option value="">（该版本没有事项）</option>
                              ) : null}
                              {realityEntries.map((view) => (
                                <option key={view.entry.itemId} value={view.entry.itemId}>
                                  {view.entry.itemName}（{view.entry.itemId}）
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="field field-wide">
                            <span>
                              路径（每行一条或用逗号分隔，最多 {DECLARED_PATHS_LIMIT} 条；
                              留空表示不拥有任何路径）
                            </span>
                            <textarea
                              rows={3}
                              value={declarationForm.pathsText}
                              onChange={(event) =>
                                setDeclarationForm({
                                  ...declarationForm,
                                  pathsText: event.target.value,
                                })
                              }
                              placeholder="apps/web/src/pages/Versions.tsx"
                            />
                          </label>
                          <label className="field field-wide">
                            <span>
                              理由（必填，去空白后 1–{REALITY_REASON_MAX_LENGTH} 字）
                            </span>
                            <textarea
                              rows={2}
                              value={declarationForm.reason}
                              onChange={(event) =>
                                setDeclarationForm({
                                  ...declarationForm,
                                  reason: event.target.value,
                                })
                              }
                              placeholder="为什么这些路径属于该事项"
                            />
                          </label>
                        </div>
                        {declarationError === null ? null : (
                          <p className="notice notice-warn">{declarationError}</p>
                        )}
                        {declarationNotice === null ? null : (
                          <p className="notice notice-ok">{declarationNotice}</p>
                        )}
                        <div className="modal-actions">
                          <button
                            type="button"
                            className="primary"
                            disabled={declarationBusy || reality.entries.length === 0}
                            onClick={submitPathDeclaration}
                          >
                            {declarationBusy ? '提交中…' : '声明路径'}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'completion' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>完成契约</h2>
                    <p className="muted small">
                      只读消费 core 的 completion-policy/v1：策略声明在版本上，事项沿父链继承当前有效策略。
                      页面只展示来源、逐条要求与未满足项，不重算通过与否；关闭命令原样来自投影。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {completionPolicy
                        ? `${completionPolicy.schemaVersion} · revision ${completionPolicy.revision}`
                        : '—'}
                    </span>
                    <Tag tone="neutral">只读投影</Tag>
                  </div>
                </div>

                {completionPolicy === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    {completionPolicy.empty ? (
                      <div className="notice">
                        <b>该版本还没有完成契约</b>
                        <p className="muted small">
                          没有策略事件时默认不额外约束；在下方记录一条策略即可开始。
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="version-accept-list">
                          <div>
                            <span>来源</span>
                            <b>{completionPolicySourceText(completionPolicy)}</b>
                          </div>
                          <div>
                            <span>原因</span>
                            <b>{completionPolicy.source?.reason ?? '—'}</b>
                          </div>
                          <div>
                            <span>结论</span>
                            <b className={completionPolicy.satisfied ? undefined : 'is-warn-text'}>
                              {completionPolicySummaryText(completionPolicy)}
                            </b>
                          </div>
                        </div>

                        {completionPolicy.requirements.map((entry) => (
                          <div key={entry.code} className="completion-requirement">
                            <div className="finding-head">
                              <Tag tone={entry.satisfied ? 'ok' : 'warn'}>
                                {entry.satisfied ? '已满足' : '未满足'}
                              </Tag>
                              <b>{COMPLETION_REQUIREMENT_TEXT[entry.code].label}</b>
                              <code>{entry.code}</code>
                              <span className="muted small">
                                {completionRequirementSummaryText(entry)}
                              </span>
                            </div>
                            <p className="muted small">
                              {COMPLETION_REQUIREMENT_TEXT[entry.code].detail}
                            </p>
                            {entry.unmet.length === 0 ? null : (
                              <ul className="mission-list">
                                {entry.unmet.map((unmetEntry, index) => (
                                  <li
                                    key={`${unmetEntry.itemId}:${unmetEntry.criterionId}:${
                                      unmetEntry.factId ?? index
                                    }`}
                                  >
                                    <div className="finding-head">
                                      <Tag
                                        tone={completionOutcomeTone(
                                          unmetEntry.source,
                                          unmetEntry.outcome,
                                        )}
                                      >
                                        {completionOutcomeLabel(
                                          unmetEntry.source,
                                          unmetEntry.outcome,
                                        )}
                                      </Tag>
                                      <span>{unmetEntry.itemName}</span>
                                      <code>{unmetEntry.itemId}</code>
                                      {unmetEntry.criterionId.length === 0 ? (
                                        <span className="muted small">
                                          {unmetEntry.criterionDescription}
                                        </span>
                                      ) : (
                                        <span className="muted small">
                                          {unmetEntry.criterionDescription}（
                                          {unmetEntry.criterionId}）
                                        </span>
                                      )}
                                    </div>
                                    {unmetEntry.command === null ? null : (
                                      <p className="muted small">
                                        最近检查命令：<code>{unmetEntry.command}</code>
                                      </p>
                                    )}
                                    <div className="completion-command">
                                      <code>{unmetEntry.closeHint}</code>
                                      <button
                                        type="button"
                                        className="ghost"
                                        onClick={() => copyText(unmetEntry.closeHint)}
                                      >
                                        复制关闭命令
                                      </button>
                                    </div>
                                  </li>
                                ))}
                              </ul>
                            )}
                            {entry.omitted > 0 ? (
                              <p className="muted small">… 另有 {entry.omitted} 条未显示</p>
                            ) : null}
                          </div>
                        ))}

                        {completionCloseCommands(completionPolicy).length === 0 ? null : (
                          <div className="modal-actions">
                            <button
                              type="button"
                              className="ghost"
                              onClick={() =>
                                copyText(
                                  completionCloseCommands(completionPolicy).join('\n'),
                                )
                              }
                            >
                              复制全部关闭命令（
                              {completionCloseCommands(completionPolicy).length}）
                            </button>
                          </div>
                        )}
                      </>
                    )}

                    <h3 className="scenario-section-title">
                      策略历史（{completionHistory.length}）
                    </h3>
                    {completionHistory.length === 0 ? (
                      <p className="muted small">（还没有策略记录）</p>
                    ) : (
                      <ul className="mission-list">
                        {completionHistory.map((record) => (
                          <li key={record.eventId}>
                            <div className="finding-head">
                              <Tag
                                tone={
                                  record.eventId === completionPolicy.source?.eventId
                                    ? 'ok'
                                    : 'neutral'
                                }
                              >
                                {record.eventId === completionPolicy.source?.eventId
                                  ? '当前有效'
                                  : '历史'}
                              </Tag>
                              <span className="muted small">
                                {completionPolicyRecordText(record)}
                              </span>
                            </div>
                            <p>{record.reason}</p>
                          </li>
                        ))}
                      </ul>
                    )}

                    {writable ? (
                      <div className="qa-form version-qa-form">
                        <h2>记录完成契约</h2>
                        <p className="muted small">
                          只能由人记录；最新一条完全替换旧策略。要求 1–
                          {COMPLETION_REQUIREMENT_CODES.length} 条，原因去空白后 1–
                          {COMPLETION_POLICY_REASON_MAX_LENGTH} 字。
                        </p>
                        <div className="completion-checks">
                          {COMPLETION_REQUIREMENT_CODES.map((code) => (
                            <label key={code} className="completion-check">
                              <input
                                type="checkbox"
                                checked={completionForm.requirements.includes(code)}
                                onChange={() => {
                                  setCompletionForm((current) =>
                                    toggleCompletionRequirement(current, code),
                                  );
                                  setCompletionPreview(null);
                                  setCompletionError(null);
                                }}
                              />
                              <span>
                                <b>{COMPLETION_REQUIREMENT_TEXT[code].label}</b>{' '}
                                <code>{code}</code>
                                <br />
                                <span className="muted small">
                                  {COMPLETION_REQUIREMENT_TEXT[code].detail}
                                </span>
                              </span>
                            </label>
                          ))}
                        </div>
                        <label className="field field-wide">
                          <span>
                            原因（必填，去空白后 1–{COMPLETION_POLICY_REASON_MAX_LENGTH} 字）
                          </span>
                          <textarea
                            rows={2}
                            value={completionForm.reason}
                            onChange={(event) => {
                              setCompletionForm((current) => ({
                                ...current,
                                reason: event.target.value,
                              }));
                              setCompletionPreview(null);
                              setCompletionError(null);
                            }}
                            placeholder="为什么这些要求是完成的前提"
                          />
                        </label>
                        {completionFormError !== null &&
                        (completionForm.requirements.length > 0 ||
                          completionForm.reason.trim().length > 0) ? (
                          <p className="notice notice-warn">
                            本地校验：{completionFormError}
                          </p>
                        ) : null}
                        {completionPreview === null ? null : completionPreview.ok ? (
                          <div className="notice notice-ok">
                            <b>预演通过（未落库）</b>
                            <p className="muted small">
                              基准 revision {completionPreview.revision} → 预演 revision{' '}
                              {completionPreview.nextRevision}；影响：
                              {completionPreview.policy?.satisfied
                                ? '当前没有未满足的必要条件'
                                : `${completionPreview.policy?.unmetTotal ?? 0} 条必要条件会被卡住`}
                            </p>
                          </div>
                        ) : (
                          <p className="notice notice-warn">
                            预演失败：{completionPreview.error}
                          </p>
                        )}
                        {completionError === null ? null : (
                          <p className="notice notice-warn">{completionError}</p>
                        )}
                        {completionNotice === null ? null : (
                          <p className="notice notice-ok">{completionNotice}</p>
                        )}
                        <div className="modal-actions">
                          <button
                            type="button"
                            disabled={completionBusy}
                            onClick={previewCompletionPolicy}
                          >
                            预演（不发请求）
                          </button>
                          {completionFormError === null ? (
                            <button
                              type="button"
                              className="ghost"
                              onClick={() =>
                                copyText(
                                  completionPolicyCommandText(
                                    selected.id,
                                    completionForm,
                                  ),
                                )
                              }
                            >
                              复制 CLI 命令
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="primary"
                            disabled={completionBusy}
                            onClick={recordCompletionPolicy}
                          >
                            {completionBusy ? '提交中…' : '记录策略'}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'parallel' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>并行开工</h2>
                    <p className="muted small">
                      与 CLI `rdhub parallel` 同源：只读 work-parallel/v1，按波次分组展示事项、
                      依赖、冲突、未知足迹与已租 / 回合；页面不重算波次、冲突或计数。
                    </p>
                  </div>
                  <div className="row-actions">
                    <Tag tone="neutral">只读</Tag>
                    {parallel ? (
                      <span className="muted small">
                        revision {parallel.revision} · limit {parallel.limit}
                      </span>
                    ) : null}
                  </div>
                </div>

                {parallelState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>并行投影不可用</b>
                    <p className="muted small">{parallelState.error}</p>
                  </div>
                ) : parallel === null ? (
                  <p className="muted small">正在读取并行投影…</p>
                ) : (
                  <>
                    <p className="muted small">{parallel.countsSummary}</p>
                    <p className="muted small">边界：{parallel.boundaryStatement}</p>
                    <p className="muted small">
                      生成于 {formatDateTime(parallel.generatedAt)} · 租约判断时间{' '}
                      {formatDateTime(parallel.now)} · {parallel.readOnlyNote}
                    </p>

                    {parallel.empty !== null ? (
                      <div className="notice">
                        <b>{parallel.empty.title}</b>
                        <p className="muted small">{parallel.empty.detail}</p>
                      </div>
                    ) : null}

                    {parallel.waves.map((wave) => (
                      <div className="version-accept-gaps" key={`wave-${wave.wave}`}>
                        <span>
                          波次 {wave.wave} · {wave.kept}/{wave.total}
                          {wave.truncated ? ' · 已截断' : ''}
                        </span>
                        {wave.truncationText ? (
                          <p className="muted small">{wave.truncationText}</p>
                        ) : null}
                        <ul className="mission-list">
                          {wave.items.map((item) => (
                            <li key={item.itemId}>
                              <EntityLink
                                state={state}
                                id={item.itemId}
                                label={item.itemName}
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                              />
                              <StatusPill status={item.status} />
                              <span className="muted small">路径：{item.pathsText}</span>
                              {item.dependsOn.length > 0 ? (
                                <span className="muted small">
                                  依赖：
                                  <EntityLinks
                                    state={state}
                                    ids={item.dependsOn}
                                    onNavigate={onNavigate}
                                    onOpenSystem={onOpenSystem}
                                  />
                                </span>
                              ) : null}
                              {item.conflicts.length > 0 ? (
                                <span className="muted small">
                                  冲突：
                                  <EntityLinks
                                    state={state}
                                    ids={item.conflicts}
                                    onNavigate={onNavigate}
                                    onOpenSystem={onOpenSystem}
                                  />
                                </span>
                              ) : null}
                              {item.reasons.map((reason) => (
                                <span className="muted small" key={reason.code}>
                                  说明：{reason.label} · {reason.message}
                                </span>
                              ))}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}

                    <div className="version-accept-gaps">
                      <span>未知足迹</span>
                      <p className="muted small">{parallel.unknownFootprint.text}</p>
                      {parallel.unknownFootprint.undeclared.length > 0 ? (
                        <p className="muted small">
                          未声明路径：
                          <EntityLinks
                            state={state}
                            ids={parallel.unknownFootprint.undeclared.map((item) => item.itemId)}
                            onNavigate={onNavigate}
                            onOpenSystem={onOpenSystem}
                          />
                        </p>
                      ) : null}
                      {parallel.unknownFootprint.emptyDeclared.length > 0 ? (
                        <p className="muted small">
                          已声明但为空：
                          <EntityLinks
                            state={state}
                            ids={parallel.unknownFootprint.emptyDeclared.map((item) => item.itemId)}
                            onNavigate={onNavigate}
                            onOpenSystem={onOpenSystem}
                          />
                        </p>
                      ) : null}
                      {parallel.unknownFootprint.crossSystem.map((warning) => (
                        <p className="muted small" key={warning.key}>
                          <Tag tone="warn">{warning.label}</Tag> {warning.message}
                        </p>
                      ))}
                    </div>

                    <div className="version-accept-gaps">
                      <span>
                        已租 / 回合 · {parallel.occupied.kept}/{parallel.occupied.total}
                      </span>
                      {parallel.occupied.entries.length === 0 ? (
                        <p className="muted small">（没有已租或开放回合的事项）</p>
                      ) : (
                        <ul className="mission-list">
                          {parallel.occupied.entries.map((item) => (
                            <li key={item.itemId}>
                              <EntityLink
                                state={state}
                                id={item.itemId}
                                label={item.itemName}
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                              />
                              {item.leaseText ? (
                                <span className="muted small">{item.leaseText}</span>
                              ) : null}
                              {item.roundText ? (
                                <span className="muted small">{item.roundText}</span>
                              ) : null}
                              <EntityLink
                                state={state}
                                id={item.itemId}
                                label="在事项详情查看租约 / 回合"
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                              />
                            </li>
                          ))}
                        </ul>
                      )}
                      {parallel.occupied.truncationText ? (
                        <p className="muted small">{parallel.occupied.truncationText}</p>
                      ) : null}
                    </div>

                    <div className="version-accept-gaps">
                      <span>
                        冲突 · {parallel.conflicts.kept}/{parallel.conflicts.total}
                      </span>
                      {parallel.conflicts.entries.length === 0 ? (
                        <p className="muted small">（波次内没有路径重叠或同系统未知足迹冲突）</p>
                      ) : (
                        <ul className="mission-list">
                          {parallel.conflicts.entries.map((conflict) => (
                            <li key={conflict.key}>
                              <Tag tone={conflict.kind === 'path_overlap' ? 'warn' : 'neutral'}>
                                {conflict.kindLabel}
                              </Tag>
                              <EntityLinks
                                state={state}
                                ids={conflict.itemIds}
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                              />
                              {conflict.paths.length > 0 ? (
                                <span className="muted small">共享路径：{conflict.pathsText}</span>
                              ) : null}
                              {conflict.systemIds.length > 0 ? (
                                <span className="muted small">系统：{conflict.systemsText}</span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                      {parallel.conflicts.truncationText ? (
                        <p className="muted small">{parallel.conflicts.truncationText}</p>
                      ) : null}
                    </div>

                    {parallel.warnings.total > 0 ? (
                      <div className="version-accept-gaps">
                        <span>
                          足迹提示 · {parallel.warnings.kept}/{parallel.warnings.total}
                        </span>
                        <ul className="mission-list">
                          {parallel.warnings.entries.map((warning) => (
                            <li key={warning.key}>
                              <Tag tone="warn">{warning.label}</Tag>
                              <span className="muted small">{warning.message}</span>
                            </li>
                          ))}
                        </ul>
                        {parallel.warnings.truncationText ? (
                          <p className="muted small">{parallel.warnings.truncationText}</p>
                        ) : null}
                      </div>
                    ) : null}

                    {parallel.truncations.length > 0 ? (
                      <div className="notice notice-warn">
                        <b>已截断（显式）</b>
                        <ul>
                          {parallel.truncations.map((entry) => (
                            <li key={entry.key}>{entry.text}</li>
                          ))}
                        </ul>
                        <p className="muted small">
                          截断只影响展示；计数来自全量投影。需要更大范围时在 CLI 用
                          `rdhub parallel {selected.name} --limit 100` 重新查看。
                        </p>
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'shift' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>班次</h2>
                    <p className="muted small">
                      与 CLI `rdhub shift` / `rdhub shift report` 同源：只读 work-shift/v1 与
                      shift-report/v1；页面只做标签、分组与文案，不重算波次、门禁或 closeout。
                    </p>
                  </div>
                  <div className="row-actions">
                    <Tag tone="neutral">只读</Tag>
                    {shift ? (
                      <span className="muted small">
                        revision {shift.plan.revision} · limit {shift.plan.limit}
                      </span>
                    ) : null}
                  </div>
                </div>

                {shiftState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>班次投影不可用</b>
                    <p className="muted small">{shiftState.error}</p>
                    {shiftWave !== null ? (
                      <button type="button" className="ghost" onClick={() => setShiftWave(null)}>
                        重置波次选择
                      </button>
                    ) : null}
                  </div>
                ) : shift === null ? (
                  <p className="muted small">正在读取班次投影…</p>
                ) : (
                  <>
                    <div className="version-accept-gaps">
                      <span>波次选择</span>
                      <label className="version-switch">
                        波次
                        <select
                          value={shift.plan.wave ?? ''}
                          onChange={(event) => setShiftWave(Number(event.target.value))}
                          disabled={shift.plan.waveOptions.length === 0}
                        >
                          {shift.plan.waveOptions.length === 0 ? (
                            <option value="">没有可开工波次</option>
                          ) : (
                            shift.plan.waveOptions.map((option) => (
                              <option key={option.wave} value={option.wave}>
                                {option.label}
                              </option>
                            ))
                          )}
                        </select>
                      </label>
                      <p className="muted small">
                        生成于 {formatDateTime(shift.plan.generatedAt)} · 租约判断时间{' '}
                        {formatDateTime(shift.plan.now)}（注入项目更新时间，不读浏览器时钟）
                      </p>
                    </div>

                    <div className="version-accept-gaps">
                      <div className="version-goal-summary-head">
                        <b>班次头</b>
                        <span>
                          {shift.plan.statusLabel} · {shift.plan.waveText}
                        </span>
                      </div>
                      <p className="muted small">班次：{shift.plan.shiftIdText}</p>
                      <p className="muted small">{shift.plan.countsSummary}</p>
                      <p className="muted small">边界：{shift.plan.boundaryStatement}</p>
                      <p className="muted small">{shift.plan.readOnlyNote}</p>
                    </div>

                    {shift.plan.empty !== null ? (
                      <div className="notice">
                        <b>{shift.plan.empty.title}</b>
                        <p className="muted small">{shift.plan.empty.detail}</p>
                      </div>
                    ) : null}

                    <ShiftSection
                      title="成员"
                      kept={shift.plan.members.kept}
                      total={shift.plan.members.total}
                      truncationText={shift.plan.members.truncationText}
                    >
                      {shift.plan.members.entries.length === 0 ? (
                        <p className="muted small">（没有班次成员）</p>
                      ) : (
                        <ul className="mission-list">
                          {shift.plan.members.entries.map((member) => (
                            <li key={member.itemId}>
                              <EntityLink
                                state={state}
                                id={member.itemId}
                                label={member.itemName}
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                              />
                              <StatusPill status={member.status} />
                              <span className="muted small">
                                波次 {member.wave} · 路径：{member.pathsText}
                              </span>
                              <span className="muted small">
                                门禁：{member.gateText} · {member.acceptanceText}
                              </span>
                              {member.leaseText !== null ? (
                                <span className="muted small">{member.leaseText}</span>
                              ) : null}
                              {member.roundText !== null ? (
                                <span className="muted small">{member.roundText}</span>
                              ) : null}
                              <span className="muted small">
                                契约：{member.contractText} · 人判断：{member.decisionLabel}
                              </span>
                              <span className="muted small">
                                原因：
                                {member.reasonLabels.length === 0
                                  ? '未知'
                                  : member.reasonLabels.join('、')}
                              </span>
                              {member.stopLabels.length > 0 ? (
                                <span className="muted small">
                                  停止：{member.stopLabels.join('、')}
                                </span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </ShiftSection>

                    <ShiftSection
                      title="预期人判断"
                      kept={shift.plan.decisions.kept}
                      total={shift.plan.decisions.total}
                      truncationText={shift.plan.decisions.truncationText}
                    >
                      {shift.plan.decisions.entries.length === 0 ? (
                        <p className="muted small">（没有需要人判断的条目）</p>
                      ) : (
                        <ul className="mission-list">
                          {shift.plan.decisions.entries.map((decision) => (
                            <li key={decision.code}>
                              <Tag tone="neutral">{decision.label}</Tag>
                              <span className="muted small">{decision.message}</span>
                              {decision.itemIds.length > 0 ? (
                                <EntityLinks
                                  state={state}
                                  ids={decision.itemIds}
                                  onNavigate={onNavigate}
                                  onOpenSystem={onOpenSystem}
                                />
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </ShiftSection>

                    <ShiftSection
                      title="原因"
                      kept={shift.plan.reasons.kept}
                      total={shift.plan.reasons.total}
                      truncationText={shift.plan.reasons.truncationText}
                    >
                      {shift.plan.reasons.entries.length === 0 ? (
                        <p className="muted small">（没有原因）</p>
                      ) : (
                        <ul className="mission-list">
                          {shift.plan.reasons.entries.map((reason) => (
                            <li key={reason.code}>
                              <Tag tone="neutral">{reason.label}</Tag>
                              <span className="muted small">{reason.message}</span>
                              {reason.itemIds.length > 0 ? (
                                <EntityLinks
                                  state={state}
                                  ids={reason.itemIds}
                                  onNavigate={onNavigate}
                                  onOpenSystem={onOpenSystem}
                                />
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </ShiftSection>

                    <ShiftSection
                      title="停止条件"
                      kept={shift.plan.stops.kept}
                      total={shift.plan.stops.total}
                      truncationText={shift.plan.stops.truncationText}
                    >
                      {shift.plan.stops.entries.length === 0 ? (
                        <p className="muted small">（没有停止条件）</p>
                      ) : (
                        <ul className="mission-list">
                          {shift.plan.stops.entries.map((stop) => (
                            <li key={stop.code}>
                              <Tag tone="warn">{stop.label}</Tag>
                              <span className="muted small">{stop.message}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </ShiftSection>

                    <ShiftSection
                      title="冲突"
                      kept={shift.plan.conflicts.kept}
                      total={shift.plan.conflicts.total}
                      truncationText={shift.plan.conflicts.truncationText}
                    >
                      {shift.plan.conflicts.entries.length === 0 ? (
                        <p className="muted small">（没有路径重叠或未知足迹冲突）</p>
                      ) : (
                        <ul className="mission-list">
                          {shift.plan.conflicts.entries.map((conflict) => (
                            <li key={conflict.key}>
                              <Tag tone={conflict.kind === 'path_overlap' ? 'warn' : 'neutral'}>
                                {conflict.kindLabel}
                              </Tag>
                              <EntityLinks
                                state={state}
                                ids={conflict.itemIds}
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                              />
                              {conflict.paths.length > 0 ? (
                                <span className="muted small">共享路径：{conflict.pathsText}</span>
                              ) : null}
                              {conflict.systemIds.length > 0 ? (
                                <span className="muted small">系统：{conflict.systemsText}</span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </ShiftSection>

                    <ShiftSection
                      title="已租 / 回合"
                      kept={shift.plan.occupied.kept}
                      total={shift.plan.occupied.total}
                      truncationText={shift.plan.occupied.truncationText}
                    >
                      {shift.plan.occupied.entries.length === 0 ? (
                        <p className="muted small">（没有已租或开放回合的事项）</p>
                      ) : (
                        <ul className="mission-list">
                          {shift.plan.occupied.entries.map((item) => (
                            <li key={item.itemId}>
                              <EntityLink
                                state={state}
                                id={item.itemId}
                                label={item.itemName}
                                onNavigate={onNavigate}
                                onOpenSystem={onOpenSystem}
                              />
                              <StatusPill status={item.status} />
                              {item.leaseText !== null ? (
                                <span className="muted small">{item.leaseText}</span>
                              ) : null}
                              {item.roundText !== null ? (
                                <span className="muted small">{item.roundText}</span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </ShiftSection>

                    {shift.plan.truncations.length > 0 ? (
                      <div className="notice notice-warn">
                        <b>班次已截断（显式）</b>
                        <ul>
                          {shift.plan.truncations.map((entry) => (
                            <li key={entry.key}>{entry.text}</li>
                          ))}
                        </ul>
                        <p className="muted small">截断只影响展示；计数来自全量投影。</p>
                      </div>
                    ) : null}

                    <div className="version-accept-gaps">
                      <div className="version-goal-summary-head">
                        <b>班次回执</b>
                        <span>
                          {shift.report.statusLabel} · {shift.report.versionText} ·{' '}
                          {shift.report.waveText}
                        </span>
                      </div>
                      <p className="muted small">
                        班次：{shift.report.shiftIdText} · {shift.report.appliedRevisionText}
                      </p>
                      <p className="muted small">边界：{shift.report.boundaryStatement}</p>
                      <p className="muted small">{shift.report.readOnlyNote}</p>
                      {shift.report.note !== null ? (
                        <p className="muted small">说明：{shift.report.note}</p>
                      ) : null}
                      {shift.report.proposal !== null ? (
                        <>
                          <p className="muted small">提案：{shift.report.proposal.text}</p>
                          <p className="muted small">
                            原因：{shift.report.proposal.reason} · 意图：
                            {shift.report.proposal.intent}
                          </p>
                        </>
                      ) : null}
                      {shift.report.status === 'applied' ? (
                        <p className="muted small">{shift.report.countsSummary}</p>
                      ) : null}
                    </div>

                    {shift.report.empty !== null ? (
                      <div className="notice">
                        <b>{shift.report.empty.title}</b>
                        <p className="muted small">{shift.report.empty.detail}</p>
                      </div>
                    ) : null}

                    {shift.report.status === 'applied' ? (
                      <>
                        <ShiftSection
                          title="回执成员"
                          kept={shift.report.items.kept}
                          total={shift.report.items.total}
                          truncationText={shift.report.items.truncationText}
                        >
                          {shift.report.items.entries.length === 0 ? (
                            <p className="muted small">（没有回执成员）</p>
                          ) : (
                            <ul className="mission-list">
                              {shift.report.items.entries.map((item) => (
                                <li key={item.itemId}>
                                  <EntityLink
                                    state={state}
                                    id={item.itemId}
                                    label={item.nameText}
                                    onNavigate={onNavigate}
                                    onOpenSystem={onOpenSystem}
                                  />
                                  <span className="muted small">
                                    {item.statusText} · 来源 {item.sourcesText}
                                  </span>
                                  <span className="muted small">回合：{item.roundsText}</span>
                                  <span className="muted small">
                                    未决：{item.pendingText} · 偏差：{item.deviationsText} · 验收：
                                    {item.acceptanceText}
                                  </span>
                                  <span className="muted small">
                                    租约：{item.leaseText} · 发现 {item.findings} · 问询{' '}
                                    {item.inquiries} · 后续提案 {item.proposalsAfter}
                                  </span>
                                  {item.roundEntries.length > 0 ? (
                                    <ul className="mission-list">
                                      {item.roundEntries.map((round) => (
                                        <li key={round.roundId}>
                                          <span className="muted small">
                                            回合 {round.roundId} · {round.stateText} ·{' '}
                                            {round.revisionText} · 窗口事实 {round.facts}
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          )}
                        </ShiftSection>

                        {shift.report.pending.total > 0 ? (
                          <ShiftSection
                            title="未决问题"
                            kept={shift.report.pending.kept}
                            total={shift.report.pending.total}
                            truncationText={shift.report.pending.truncationText}
                          >
                            {shift.report.pending.entries.map((entry) => (
                              <p
                                className="muted small"
                                key={`${entry.itemId}:${entry.source}:${entry.id}`}
                              >
                                [{entry.sourceLabel}] {entry.question}（事项 {entry.itemId} ·{' '}
                                {entry.id}）
                              </p>
                            ))}
                          </ShiftSection>
                        ) : null}

                        {shift.report.deviations.total > 0 ? (
                          <ShiftSection
                            title="未确认契约偏差"
                            kept={shift.report.deviations.kept}
                            total={shift.report.deviations.total}
                            truncationText={shift.report.deviations.truncationText}
                          >
                            {shift.report.deviations.entries.map((entry) => (
                              <div key={`${entry.itemId}:${entry.code}:${entry.entityId}`}>
                                <p className="muted small">
                                  <Tag tone={entry.severity === 'blocking' ? 'warn' : 'neutral'}>
                                    {entry.severityLabel}
                                  </Tag>
                                  {entry.code} · 事项 {entry.itemId} · {entry.entityId}
                                </p>
                                <p className="muted small">{entry.message}</p>
                                <p className="muted small">关闭：{entry.closeHint}</p>
                              </div>
                            ))}
                          </ShiftSection>
                        ) : null}

                        {shift.report.findings.total > 0 ? (
                          <ShiftSection
                            title="开放发现"
                            kept={shift.report.findings.kept}
                            total={shift.report.findings.total}
                            truncationText={shift.report.findings.truncationText}
                          >
                            {shift.report.findings.entries.map((entry) => (
                              <p
                                className="muted small"
                                key={`${entry.itemId}:${entry.findingId}`}
                              >
                                {entry.findingId} · 事项 {entry.itemId} · 条件{' '}
                                {entry.criterionId} · {entry.findingStatus}
                                <br />
                                {entry.note}
                              </p>
                            ))}
                          </ShiftSection>
                        ) : null}

                        {shift.report.inquiries.total > 0 ? (
                          <ShiftSection
                            title="开放问询"
                            kept={shift.report.inquiries.kept}
                            total={shift.report.inquiries.total}
                            truncationText={shift.report.inquiries.truncationText}
                          >
                            {shift.report.inquiries.entries.map((entry) => (
                              <p className="muted small" key={entry.inquiryId}>
                                {entry.inquiryId} · {entry.scopeLabel} {entry.scopeIdText} ·{' '}
                                {entry.blockingText}
                                <br />
                                {entry.question}
                              </p>
                            ))}
                          </ShiftSection>
                        ) : null}

                        {shift.report.leases.total > 0 ? (
                          <ShiftSection
                            title="有效租约"
                            kept={shift.report.leases.kept}
                            total={shift.report.leases.total}
                            truncationText={shift.report.leases.truncationText}
                          >
                            {shift.report.leases.entries.map((entry) => (
                              <p className="muted small" key={`${entry.itemId}:${entry.leaseId}`}>
                                {entry.itemId} · {entry.text}
                              </p>
                            ))}
                          </ShiftSection>
                        ) : null}

                        {shift.report.after.total > 0 ? (
                          <ShiftSection
                            title="班次之后的提案"
                            kept={shift.report.after.kept}
                            total={shift.report.after.total}
                            truncationText={shift.report.after.truncationText}
                          >
                            {shift.report.after.entries.map((entry) => (
                              <p className="muted small" key={entry.proposalId}>
                                {entry.proposalId} · {entry.status} · 变更集 {entry.planId} · 基线{' '}
                                {entry.baselineRevision} · 提出于 {entry.projectRevision} ·{' '}
                                {entry.appliedRevisionText}
                              </p>
                            ))}
                          </ShiftSection>
                        ) : null}

                        <ShiftSection
                          title="closeout（只提示可逆命令）"
                          kept={shift.report.closeout.kept}
                          total={shift.report.closeout.total}
                          truncationText={shift.report.closeout.truncationText}
                        >
                          {shift.report.closeout.entries.length === 0 ? (
                            <p className="muted small">（没有 closeout 提示）</p>
                          ) : (
                            shift.report.closeout.entries.map((entry) => (
                              <div key={entry.code}>
                                <p className="muted small">
                                  <Tag tone="neutral">{entry.codeLabel}</Tag>
                                  {entry.message}
                                </p>
                                {entry.commands.length > 0 ? (
                                  <ul>
                                    {entry.commands.map((command) => (
                                      <li key={command}>
                                        <code>{command}</code>
                                      </li>
                                    ))}
                                  </ul>
                                ) : null}
                                <p className="muted small">{entry.commandNote}</p>
                              </div>
                            ))
                          )}
                        </ShiftSection>

                        {shift.report.truncations.length > 0 ? (
                          <div className="notice notice-warn">
                            <b>回执已截断（显式）</b>
                            <ul>
                              {shift.report.truncations.map((entry) => (
                                <li key={entry.key}>{entry.text}</li>
                              ))}
                            </ul>
                            <p className="muted small">截断只影响展示；计数来自全量投影。</p>
                          </div>
                        ) : null}
                      </>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}

            {tab === 'plan-review' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>计划体检</h2>
                    <p className="muted small">
                      只读消费 core 的 plan-review/v1：五个固定阶段（来源 → 承诺 → 回执 → 体验 →
                      交付）只搬运既有投影信号；页面只分组与格式化，不重排、不重算信号，也不发写请求。
                    </p>
                  </div>
                  <div className="row-actions">
                    <span className="muted small">
                      {planReview
                        ? `${planReview.schemaVersion} · revision ${planReview.revision}`
                        : '—'}
                    </span>
                    <Tag tone="neutral">只读</Tag>
                  </div>
                </div>

                {planReviewState.error !== null ? (
                  <div className="notice notice-warn">
                    <b>无法构建计划体检</b>
                    <p>{planReviewState.error}</p>
                  </div>
                ) : planReview === null ? (
                  <p className="muted small">还没有选中版本。</p>
                ) : (
                  <>
                    <div className="version-accept-list">
                      <div>
                        <span>阻塞</span>
                        <b>{planReview.counts.blocking}</b>
                      </div>
                      <div>
                        <span>提醒</span>
                        <b>{planReview.counts.warning}</b>
                      </div>
                      <div>
                        <span>信息</span>
                        <b>{planReview.counts.info}</b>
                      </div>
                      <div>
                        <span>合计</span>
                        <b>{planReview.counts.total}</b>
                      </div>
                      <div>
                        <span>实际展示</span>
                        <b>{planReview.counts.keptTotal}</b>
                      </div>
                    </div>
                    <p className="muted small">{planReview.counts.summaryText}</p>
                    <p className="muted small">{planReview.boundary}</p>
                    <p className="muted small">{PLAN_REVIEW_READ_ONLY_NOTE}</p>

                    {planReview.truncationText === null ? null : (
                      <div className="notice notice-warn">
                        <b>已截断（显式）</b>
                        <p className="muted small">{planReview.truncationText}</p>
                      </div>
                    )}

                    {planReview.emptyState === null ? null : (
                      <div className="notice">
                        <b>{planReview.emptyState.title}</b>
                        <p className="muted small">{planReview.emptyState.detail}</p>
                      </div>
                    )}

                    {planReview.stages.map((stage) => (
                      <div key={stage.stage}>
                        <h3 className="scenario-section-title">
                          {stage.label}（{stage.kept}/{stage.total}）· <code>{stage.projection}</code>
                        </h3>
                        {stage.truncationText === null ? null : (
                          <p className="notice notice-warn">{stage.truncationText}</p>
                        )}
                        {stage.emptyText === null ? null : (
                          <p className="muted small">{stage.emptyText}</p>
                        )}
                        {stage.actions.length === 0 ? null : (
                          <ul className="mission-list">
                            {stage.actions.map((action) => (
                              <li key={action.key}>
                                <div className="finding-head">
                                  <Tag tone={action.tone}>{action.severityLabel}</Tag>
                                  <code>{action.code}</code>
                                  <span className="muted small">
                                    {action.stageLabel} · ref {action.refId}
                                  </span>
                                </div>
                                <p>
                                  <b>为什么：</b>
                                  {action.why}
                                </p>
                                <p>
                                  <b>下一步：</b>
                                  {action.next}
                                </p>
                                {action.command !== null ? (
                                  <p className="muted small">
                                    命令：<code>{action.command}</code>
                                  </p>
                                ) : (
                                  <p className="muted small">
                                    TODO：{action.todo ?? '来源没有给出关闭方式'}
                                  </p>
                                )}
                                {action.refs.length === 0 ? null : (
                                  <p className="muted small">引用：{action.refsText}</p>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}

                    <h3 className="scenario-section-title">
                      未知（{planReview.unknowns.length} 类）
                    </h3>
                    <p className="muted small">{planReview.unknownState.detail}</p>
                    {planReview.unknowns.length === 0 ? (
                      <p className="muted small">{planReview.unknownState.title}。</p>
                    ) : (
                      <ul className="mission-list">
                        {planReview.unknowns.map((unknown) => (
                          <li key={unknown.key}>
                            <div className="finding-head">
                              <code>{unknown.code}</code>
                              <span className="muted small">
                                {unknown.stageLabel} · ×{unknown.count}
                              </span>
                            </div>
                            <p className="muted small">{unknown.message}</p>
                            {unknown.refs.length === 0 ? null : (
                              <p className="muted small">refs：{unknown.refsText}</p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}

                    <h3 className="scenario-section-title">
                      下一步命令（复制到终端；页面不执行）
                    </h3>
                    <div className="version-accept-gaps">
                      <code>{planReview.commandHint.command}</code>
                      <div className="row-actions">
                        <button
                          type="button"
                          onClick={() => copyText(planReview.commandHint.command)}
                        >
                          复制命令
                        </button>
                      </div>
                      <p className="muted small">{planReview.commandHint.detail}</p>
                    </div>
                  </>
                )}
              </section>
            ) : null}

            {tab === 'draft' ? (
              <section className="version-panel">
                <div className="version-panel-head">
                  <div>
                    <h2>版本草案</h2>
                    <p className="muted small">
                      粘贴或上传 version-draft JSON；这里只解析、预览并提交命令，不直接改本地 state。
                      完整命令审阅仍在「变更审阅」里做。
                    </p>
                  </div>
                  <div className="row-actions">
                    {!writable ? <Tag tone="neutral">只读</Tag> : null}
                  </div>
                </div>

                {draftContext !== null && draftContextCard !== null ? (
                  <div className="notice">
                    <div className="version-goal-summary-top">
                      <b>AI 拆解上下文</b>
                      <Tag tone="neutral">
                        {draftContextCard.clauseSource === 'alignment' ? '对账子句' : '交付子句'}
                      </Tag>
                    </div>
                    <div className="version-goal-summary-meta">
                      <span>子句 {draftContextCard.clauseCount}</span>
                      <span>事项 {draftContextCard.itemCount}</span>
                      <span>记忆 {draftContextCard.memoryCount}</span>
                      <span>问询 {draftContextCard.inquiryCount}</span>
                      <span>已确认 Q&A {draftContextCard.qaCount}</span>
                      <span>revision {draftContextCard.baseRevision}</span>
                    </div>
                    <p className="muted small">
                      现有树：目标 {draftContextCard.tree.goals} / 系统 {draftContextCard.tree.systems} / 事项{' '}
                      {draftContextCard.tree.items}
                      {draftContextCard.expectation ? ` · 预期：${draftContextCard.expectation}` : ''}
                    </p>
                    {draftContextCard.truncationLabels.length > 0 ? (
                      <p className="muted small">
                        已截断：{draftContextCard.truncationLabels.join('、')}
                      </p>
                    ) : null}
                    <div className="row-actions">
                      <button
                        type="button"
                        onClick={() => copyText(draftContextText(draftContext))}
                      >
                        复制上下文
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDraftText(draftContextSkeletonText(draftContext));
                          setDraftFileName(null);
                          setDraftFileError(null);
                          setDraftFailure(null);
                          setDraftOutcome(null);
                        }}
                      >
                        填入骨架
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="form-grid">
                  <label className="field field-wide">
                    <span>草案 JSON</span>
                    <textarea
                      rows={12}
                      value={draftText}
                      onChange={(event) => {
                        setDraftText(event.target.value);
                        setDraftFailure(null);
                        setDraftOutcome(null);
                      }}
                      placeholder={'{\n  "draftId": "demo-1",\n  "version": "版本 id 或名称",\n  "goals": [],\n  "systems": [],\n  "items": []\n}'}
                    />
                  </label>
                  <label className="field">
                    <span>上传草案文件</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={(event) => onDraftFile(event.target.files?.[0])}
                    />
                  </label>
                </div>
                {draftFileName ? <p className="muted small">已读取文件：{draftFileName}</p> : null}
                {draftFileError ? <div className="notice notice-warn">{draftFileError}</div> : null}

                {draftParsed !== null && !draftParsed.ok ? (
                  <div className="notice notice-warn">
                    <b>
                      {draftParsed.error.kind === 'empty'
                        ? '草案为空'
                        : draftParsed.error.kind === 'json'
                          ? '草案不是合法 JSON'
                          : '草案结构不合法'}
                    </b>
                    {draftParsed.error.code ? <code> [{draftParsed.error.code}]</code> : null}
                    <p className="muted small">{draftParsed.error.message}</p>
                  </div>
                ) : null}

                {draft !== null && draftPreview !== null ? (
                  <>
                    <div className="version-goal-summary-grid">
                      <div className="version-goal-summary-item">
                        <div className="version-goal-summary-top">
                          <b>草案</b>
                          <code>{draft.draftId}</code>
                        </div>
                        <div className="version-goal-summary-meta">
                          <span>版本 {draft.version}</span>
                          <span>目标 {draft.goals.length}</span>
                          <span>系统 {draft.systems.length}</span>
                          <span>事项 {draft.items.length}</span>
                        </div>
                      </div>
                    </div>

                    <div className="version-accept-gaps">
                      <span>
                        子句覆盖：{draftPreview.gaps.coverage.label}
                        {draftPreview.gaps.coverage.unserved.length > 0
                          ? ` · 未服务：${draftPreview.gaps.coverage.unserved.join('、')}`
                          : ''}
                      </span>
                      <span className="muted small">
                        声明是待复核映射，不是覆盖证明；覆盖缺口只是 warning，不阻止应用。
                      </span>
                      <span>
                        缺口 {draftPreview.gaps.total} 条 · blocking {draftPreview.gaps.blocking} / warning {draftPreview.gaps.warning}
                      </span>
                      {draftPreview.gaps.groups.map((group) =>
                        group.gaps.length === 0 ? null : (
                          <div key={group.severity}>
                            <b>{group.label}</b>
                            <ul>
                              {group.gaps.map((gap) => (
                                <li key={`${gap.code}:${gap.entityKey ?? ''}:${gap.message}`}>
                                  <code>{gap.code}</code>
                                  {gap.entityKey ? <span className="muted small">（{gap.entityKey}）</span> : null}
                                  {' '}{gap.message}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ),
                      )}
                    </div>

                    <div className="version-accept-list">
                      {[draftPreview.phases.structure, draftPreview.phases.wiring].map((view) => (
                        <div key={view.phase}>
                          <span>
                            {DRAFT_PHASE_LABEL[view.phase]} · <code>{view.planId}</code>
                          </span>
                          <b className={view.error ? 'is-warn-text' : undefined}>
                            {view.error ?? `${view.commands} 条命令`}
                          </b>
                          {view.applied ? <Tag tone="ok">已落地</Tag> : null}
                        </div>
                      ))}
                    </div>

                    <div className="row-actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={draftBlockedReason !== null}
                        onClick={applyDraft}
                      >
                        {draftBusy ? '应用中…' : '应用草案（结构 → 接线）'}
                      </button>
                      {draftPreview.phases.total !== null ? (
                        <span className="muted small">两阶段共 {draftPreview.phases.total} 条命令</span>
                      ) : null}
                      {draftBlockedReason ? <span className="muted small">{draftBlockedReason}</span> : null}
                    </div>
                  </>
                ) : null}

                {draftFailure ? (
                  <div className="notice notice-warn">
                    <b>{draftFailure.title}</b>
                    <p>
                      <code>{draftFailure.code}</code> {draftFailure.reason}
                    </p>
                    {draftFailure.commandIndex !== null ? (
                      <p className="muted small">
                        第 {draftFailure.commandIndex + 1} 条命令
                        {draftFailure.commandType ? `（${draftFailure.commandType}）` : ''}执行失败
                      </p>
                    ) : null}
                    <p className="muted small">{draftFailure.landedNote}</p>
                  </div>
                ) : null}

                {draftOutcome ? (
                  <div className="notice">
                    <b>草案已应用：{draftOutcome.draftId}</b>
                    {draftOutcome.phases.length === 0 ? (
                      <p className="muted small">没有待落地命令。</p>
                    ) : (
                      draftOutcome.phases.map((entry) => (
                        <p key={entry.phase} className="muted small">
                          {DRAFT_PHASE_LABEL[entry.phase]}：{entry.commands} 条命令，revision {entry.startRevision} → {entry.revision}
                        </p>
                      ))
                    )}
                    <p className="muted small">
                      已落地阶段：
                      {draftOutcome.landed.length === 0
                        ? '（无）'
                        : draftOutcome.landed.map((entry) => DRAFT_PHASE_LABEL[entry]).join('、')}
                    </p>
                  </div>
                ) : null}
              </section>
            ) : null}
          </>
        )}
      </div>

      {scenarioForm ? (
        <div className="modal-backdrop" onClick={() => setScenarioForm(null)}>
          <div
            className="modal-card scenario-modal"
            role="dialog"
            aria-modal="true"
            aria-label={scenarioForm.editing ? '编辑体验场景' : '新增体验场景'}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-head scenario-modal-head">
              <div>
                <h2>{scenarioForm.editing ? '编辑体验场景' : '新增体验场景'}</h2>
                <p className="muted small">描述玩家从哪进入、按什么路径走完，以及由哪些目标和系统承载。</p>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setScenarioForm(null)}
                aria-label="关闭"
              >
                ×
              </button>
            </div>

            <div className="scenario-modal-body">
              <div className="form-grid">
                <label className="field field-wide">
                  <span>场景标题</span>
                  <input
                    value={scenarioForm.title}
                    onChange={(event) => setScenarioForm({ ...scenarioForm, title: event.target.value })}
                    placeholder="例如：客户进入客服系统"
                    autoFocus
                  />
                </label>
                <label className="field field-wide">
                  <span>一句话说明</span>
                  <input
                    value={scenarioForm.description}
                    onChange={(event) => setScenarioForm({ ...scenarioForm, description: event.target.value })}
                    placeholder="用户能够进入系统并开始使用客服服务"
                  />
                </label>
              </div>

              <div className="scenario-picker-grid">
                <section className="scenario-picker">
                  <div className="scenario-picker-head">
                    <div>
                      <b>关联目标</b>
                      <span className="muted small">场景由哪些目标承载</span>
                    </div>
                    <span className="scenario-picker-count">{formGoalSelected.length}</span>
                  </div>
                  <div className="scenario-picker-chips">
                    {formGoalSelected.length > 0 ? (
                      formGoalSelected.map((item) => (
                        <span className="scenario-picker-chip" key={item.id}>
                          {item.label}
                          <button
                            type="button"
                            aria-label="移除目标"
                            onClick={() => setScenarioForm({
                              ...scenarioForm,
                              goalIds: scenarioForm.goalIds.filter((id) => id !== item.id),
                            })}
                          >
                            ×
                          </button>
                        </span>
                      ))
                    ) : (
                      <span className="muted small">还没有关联目标</span>
                    )}
                  </div>
                  {formGoalOptions.length > 0 ? (
                    <ChipAdd
                      options={formGoalOptions}
                      summaryLabel="添加目标"
                      onAdd={(id) => setScenarioForm({
                        ...scenarioForm,
                        goalIds: [...new Set([...scenarioForm.goalIds, id])],
                      })}
                    />
                  ) : null}
                </section>

                <section className="scenario-picker">
                  <div className="scenario-picker-head">
                    <div>
                      <b>关联系统</b>
                      <span className="muted small">场景会触及哪些系统</span>
                    </div>
                    <span className="scenario-picker-count">{formSystemSelected.length}</span>
                  </div>
                  <div className="scenario-picker-chips">
                    {formSystemSelected.length > 0 ? (
                      formSystemSelected.map((item) => (
                        <span className="scenario-picker-chip" key={item.id}>
                          {item.label}
                          <button
                            type="button"
                            aria-label="移除系统"
                            onClick={() => setScenarioForm({
                              ...scenarioForm,
                              systemIds: scenarioForm.systemIds.filter((id) => id !== item.id),
                            })}
                          >
                            ×
                          </button>
                        </span>
                      ))
                    ) : (
                      <span className="muted small">还没有关联系统</span>
                    )}
                  </div>
                  {formSystemAddOptions.length > 0 ? (
                    <ChipAdd
                      options={formSystemAddOptions}
                      summaryLabel="添加系统"
                      onAdd={(id) => setScenarioForm({
                        ...scenarioForm,
                        systemIds: [...new Set([...scenarioForm.systemIds, id])],
                      })}
                    />
                  ) : null}
                </section>
              </div>

              <label className="field">
                <span>玩家路径（每行一步）</span>
                <textarea
                  className="scenario-steps-input"
                  rows={7}
                  value={scenarioForm.steps}
                  onChange={(event) => setScenarioForm({ ...scenarioForm, steps: event.target.value })}
                  placeholder={'打开客服网站\n注册账号\n登录系统\n进入聊天页面'}
                />
              </label>
              <p className="muted small scenario-step-hint">
                共 {scenarioForm.steps.split('\n').map((step) => step.trim()).filter(Boolean).length} 步
              </p>
            </div>

            {relatedError ? <p className="notice notice-warn">{relatedError}</p> : null}

            <div className="modal-actions scenario-modal-footer">
              <button type="button" className="ghost" onClick={() => setScenarioForm(null)}>取消</button>
              <button type="button" className="primary" disabled={relatedBusy} onClick={saveScenario}>
                {relatedBusy ? '保存中…' : '保存场景'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {dialog && dialogConfig ? (
        <NodeDialog
          key={dialog}
          title={dialogConfig.title}
          description={dialog === 'create-version' ? '版本挂在项目根节点下。' : dialog === 'add-goal' ? `目标将挂到版本「${selected?.name ?? ''}」下。` : dialog === 'split-goal' ? `父目标：${editingGoal?.name ?? ''}` : undefined}
          fields={dialogConfig.fields}
          submitLabel={dialogConfig.submitLabel}
          busy={busy}
          error={error}
          onSubmit={submit}
          onClose={() => { setDialog(null); setEditingGoal(null); }}
        />
      ) : null}
      {editing && selected ? (
        <VersionEditDialog
          name={selected.name}
          status={selected.status}
          delivery={deliveryText}
          busy={busy}
          error={error}
          onSubmit={(values) => { void submitEditVersion(values); }}
          onClose={() => { setEditing(false); setError(null); }}
        />
      ) : null}
    </>
  );
}

/** 班次分节的统一外壳：只显示 core 给出的 kept / total 与截断说明。 */
function ShiftSection({
  title,
  kept,
  total,
  truncationText,
  children,
}: {
  title: string;
  kept: number;
  total: number;
  truncationText: string | null;
  children: ReactNode;
}) {
  return (
    <div className="version-accept-gaps">
      <span>
        {title} · {kept}/{total}
      </span>
      {children}
      {truncationText ? <p className="muted small">{truncationText}</p> : null}
    </div>
  );
}

function describeError(caught: unknown): string {
  return caught instanceof ApiError ? `${caught.code}：${caught.message}` : String(caught);
}

function describePromiseError(caught: unknown): string {
  if (caught instanceof DomainError) return `${caught.code}：${caught.message}`;
  return caught instanceof Error ? caught.message : String(caught);
}

function newPromiseProposalId(): string {
  return `proposal:web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function newExperienceProposalId(): string {
  return `proposal:web-exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function newRequirementProposalId(): string {
  return `proposal:web-req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 场景目标/系统 chips：长按删除，右侧「＋」直接添加。 */
function RemovableEntityChip({
  state,
  id,
  label,
  kind,
  onNavigate,
  onOpenSystem,
  onRemove,
}: {
  state: PageProps['workspace']['service']['state'];
  id: string;
  label?: string;
  kind: 'goal' | 'system';
  onNavigate: PageProps['onNavigate'];
  onOpenSystem: PageProps['onOpenSystem'];
  onRemove: () => void;
}) {
  const timer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const clearTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  useEffect(() => clearTimer, []);
  const start = () => {
    clearTimer();
    longPressed.current = false;
    timer.current = window.setTimeout(() => {
      longPressed.current = true;
      onRemove();
    }, 650);
  };
  return (
    <span
      className="scenario-chip"
      onPointerDown={start}
      onPointerUp={clearTimer}
      onPointerLeave={clearTimer}
      onPointerCancel={clearTimer}
      onClickCapture={(event) => {
        if (longPressed.current) {
          event.preventDefault();
          event.stopPropagation();
          longPressed.current = false;
        }
      }}
      onContextMenu={(event) => event.preventDefault()}
      title="点击打开，长按删除"
    >
      <EntityLink
        state={state}
        id={id}
        label={label}
        onNavigate={onNavigate}
        onOpenSystem={onOpenSystem}
        className={`entity-chip entity-chip-${kind}`}
      />
    </span>
  );
}

function ChipAdd({
  options,
  onAdd,
  summaryLabel = '＋',
}: {
  options: Array<{ id: string; label: string }>;
  onAdd: (id: string) => void;
  summaryLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        (triggerRef.current?.contains(target) || menuRef.current?.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onViewportChange = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [open]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 240;
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const openUp = below < 200 && above > below;
    const maxHeight = Math.max(120, Math.min(280, openUp ? above : below));
    const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
    setMenuStyle({
      position: 'fixed',
      left,
      right: 'auto',
      width,
      maxHeight,
      ...(openUp
        ? { top: 'auto', bottom: window.innerHeight - rect.top + 6 }
        : { top: rect.bottom + 6, bottom: 'auto' }),
    });
    setOpen(true);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`chip-add-trigger${summaryLabel === '＋' ? '' : ' is-labeled'}`}
        title="添加"
        aria-label="添加"
        aria-expanded={open}
        onClick={toggle}
      >
        {summaryLabel}
      </button>
      {open
        ? createPortal(
            <div ref={menuRef} className="chip-add-menu is-portal" style={menuStyle}>
              {options.length === 0 ? (
                <span className="muted small chip-add-empty">已全部添加</span>
              ) : (
                options.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      onAdd(option.id);
                      setOpen(false);
                    }}
                  >
                    {option.label}
                  </button>
                ))
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/** 范围决定表：有效 / 失效共用同一列定义，是否失效只读投影字段。 */
function ScopeDecisionTable({ views }: { views: ScopeDecisionView[] }) {
  if (views.length === 0) return <p className="muted small">（无）</p>;
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>目标类型</th>
            <th>目标</th>
            <th>结论</th>
            <th>理由</th>
            <th>操作者</th>
            <th>时间</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          {views.map((view) => {
            const display = scopeDecisionDisplay(view);
            return (
              <tr key={view.eventId}>
                <td>{display.targetKindLabel}</td>
                <td>
                  <code>{display.targetId}</code>
                  <span className="muted small"> {display.targetSnapshot}</span>
                </td>
                <td>
                  {display.resolutionLabel}
                  {view.resolution === null ? '' : `（${view.resolution}）`}
                </td>
                <td>{display.reason}</td>
                <td>{display.actorId}</td>
                <td>{formatDateTime(display.recordedAt)}</td>
                <td>
                  {display.invalid ? (
                    <Tag tone="warn">失效 · {display.invalidReasonLabel ?? '原因未知'}</Tag>
                  ) : (
                    <Tag tone="ok">有效</Tag>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
