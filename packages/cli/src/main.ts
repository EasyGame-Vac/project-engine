import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  ALIGNMENT_MAP_SCHEMA_VERSION,
  ASSUMPTION_SCHEMA_VERSION,
  AUDIT_DIFF_LIMIT,
  CHANGE_FILE_LIMIT,
  CHANGE_SUMMARY_LIMIT,
  CHALLENGE_METHODS,
  CHALLENGE_OUTCOMES,
  VERIFICATION_METHODS,
  VERIFICATION_OUTCOMES,
  CHECK_OUTPUT_LIMIT,
  WITNESS_DEFAULT_TIMEOUT_MS,
  FINDING_RESOLUTIONS,
  FINDING_SCHEMA_VERSION,
  DomainError,
  EXPERIENCE_HINT_CODES,
  EXPERIENCE_COVER_GAP_CODES,
  EXPERIENCE_COVER_SCHEMA_VERSION,
  COVER_FACT_KINDS,
  INBOX_SEVERITIES,
  INQUIRY_ANSWER_TEXT_MAX_LENGTH,
  INQUIRY_OPTION_LABEL_MAX_LENGTH,
  INQUIRY_OPTION_LIMIT,
  INQUIRY_QUESTION_MAX_LENGTH,
  INQUIRY_REASON_MAX_LENGTH,
  INQUIRY_SCOPES,
  INTAKE_ENTITY_KINDS,
  OUTCOME_STATUSES,
  PROPOSAL_COMMAND_LIMIT,
  PROMISE_PROOF_LIMIT_MAX,
  REALITY_REASON_MAX_LENGTH,
  REPORT_LABEL_MAX_LENGTH,
  REPORT_REASON_MAX_LENGTH,
  REVIEW_FINDING_KINDS,
  REVIEW_FINDING_STATUSES,
  SCOPE_CHANGE_SCHEMA_VERSION,
  SCOPE_RESOLUTIONS,
  SCOPE_TARGET_KINDS,
  SOURCE_CHUNKING_VERSION,
  SOURCE_REASON_MAX_LENGTH,
  SOURCE_TEXT_MAX_LENGTH,
  SOURCE_TITLE_MAX_LENGTH,
  SOURCE_URI_MAX_LENGTH,
  WORK_RECONCILE_CODES,
  activeWorkLease,
  ProjectCalculator,
  assertDecisionResolution,
  assertDecisionRevisit,
  assertProposalApplicable,
  buildAcceptanceContext,
  buildAcceptanceProposalCommand,
  buildAlignment,
  buildAlignmentPacket,
  buildAskContext,
  buildAskProposalCommand,
  parseAnswerDraft,
  buildAuditContext,
  buildAuditProposalCommand,
  buildBrief,
  buildCaptureContext,
  buildCaptureProposalCommand,
  buildChallenge,
  buildChallengeContext,
  buildChallengePlan,
  buildChallengeProposalCommand,
  buildRound,
  roundStart,
  roundFinishProposalCommand,
  buildCompletionPolicy,
  assertVerificationDraft,
  buildVerification,
  buildVerificationContext,
  buildVerificationDraft,
  parseVerificationDraft,
  verificationDraftCommands,
  buildConverge,
  buildConvergeDraft,
  buildPlanReview,
  buildReplanContext,
  buildReplanProposalCommand,
  REPLAN_DRAFT_SCHEMA_VERSION,
  buildDecisions,
  buildDelegationLedger,
  buildDelegationPolicy,
  buildDecisionContext,
  buildDecisionDraft,
  decisionProposalCommand,
  buildDeliveryReview,
  buildDeliveryJudgment,
  buildDeliveryProposalCommand,
  buildDraftContext,
  buildExperienceContext,
  buildExperienceCoverage,
  buildCoverContext,
  buildCoverProposalCommand,
  buildExperienceProposalCommand,
  buildRequirementContext,
  buildRequirementProposalCommand,
  buildSourceContext,
  buildSourceCoverage,
  buildSourceProposalCommand,
  buildHandoff,
  buildInbox,
  buildAgenda,
  buildCase,
  buildCaseNarrative,
  caseActionPlan,
  nextCase,
  buildCatchup,
  renderCatchupMarkdown,
  validateCatchupNarrative,
  CATCHUP_SECTIONS,
  parseCaseNarrativeText,
  buildInquiries,
  buildInceptionContext,
  buildIntakeContext,
  buildJudgment,
  buildLearnContext,
  buildLearnProposalCommand,
  buildMemoryProposalCommand,
  buildMemoryReview,
  buildRiskProposalCommand,
  buildRiskReview,
  buildMissionBoard,
  buildParallelContext,
  buildParallelProposalCommand,
  buildPlanOutcome,
  buildOutcomeLedger,
  buildProjectMemory,
  buildPromiseProof,
  buildPromiseProposalCommand,
  buildPromiseReview,
  buildRecordProposalCommand,
  buildReality,
  buildRealityContext,
  buildRealityProposalCommand,
  buildChangeAttribution,
  buildReviewPacket,
  buildReviewProposalCommand,
  buildScope,
  buildVersionRetro,
  buildWorkContract,
  buildWaveClaimCommands,
  buildWaveReleaseCommands,
  buildWorkAssignment,
  buildWorkEpisode,
  buildWorkParallel,
  buildShiftContext,
  buildShiftPlan,
  buildShiftReport,
  buildShiftStartProposal,
  parseShiftDraft,
  assertShiftDraftReferences,
  shiftDraftCommands,
  type ShiftReport,
  buildWorkThread,
  changesForItem,
  checkInceptionDraft,
  checkPlan,
  checkVersionDraft,
  compileConvergeDraft,
  compileInceptionProposal,
  compileWorkSubmission,
  compileVersionDraftIncremental,
  compileVersionDraftProposal,
  compileVersionDraftStructure,
  compileVersionDraftWiring,
  containingVersionId,
  createSystemContext,
  diffReportSnapshots,
  diffVersionDraft,
  draftAlignmentRepair,
  draftMissionHandoff,
  draftMissionPlan,
  draftPlanFor,
  draftWorkVerdictPlan,
  exportInceptionDraft,
  exportVersionDraft,
  listGoals,
  listProgressRecords,
  estimateGoalProgress,
  evaluateDelegation,
  evaluateVersion,
  findExpectation,
  findInquiry,
  findProposal,
  isChallengeMethod,
  isChallengeOutcome,
  isVerificationMethod,
  isVerificationOutcome,
  isFindingReviewDate,
  hasVersionDraftEntities,
  isItemActive,
  isRiskReviewDate,
  latestReportCheckpoint,
  nextAdvances,
  normalizeChangeCommit,
  normalizeCompletionRequirements,
  normalizeDelegationGrants,
  normalizeDeclaredPaths,
  normalizeRecordedChange,
  parseDecisionDraft,
  parsePromiseDraft,
  parseRequirementDraft,
  parseSourceDraft,
  parseVersionDraft,
  planMetaOfEvent,
  previewDelegation,
  chunkSourceText,
  projectAssumptions,
  projectChanges,
  projectFindings,
  projectProposals,
  projectReportCheckpoints,
  projectRiskDispositions,
  projectSources,
  projectWitnesses,
  projectWorkLeases,
  riskDispositionStatus,
  sourceOf,
  simulatePlan,
  versionDraftClauseCoverage,
  versionDraftPlanId,
  versionDraftUpdatePlanId,
  type AcceptanceContext,
  type Alignment,
  type AlignmentMap,
  type AlignmentMapClauseInput,
  type AlignmentMapSupportGoalInput,
  type AlignmentPacket,
  type AuditArtifactInput,
  type AuditContext,
  type Scope,
  type ScopeChangeFile,
  type Command,
  type CompletionPolicyProjection,
  type CriterionWitness,
  type DecisionProjection,
  type DelegationEvaluation,
  type DelegationLedgerProjection,
  type DelegationPreview,
  type CaptureContext,
  type DraftContext,
  type ExperienceContext,
  type ExperienceCover,
  type CoverContext,
  type RequirementContext,
  type SourceEntry,
  type SourceContext,
  type SourceCoverage,
  type NodeStatus,
  type PlanCheckFinding,
  type ProjectState,
  type AssumptionEntry,
  type AssumptionStatus,
  type ItemReadModel,
  type PlanOutcome,
  type OutcomeLedger,
  type ProposalRecord,
  type VersionDraft,
  type VersionDraftGap,
  type BriefChanges,
  type BriefContext,
  type BriefGap,
  type BriefInquiries,
  type BriefMemory,
  type BriefVersionQa,
  type ChallengeProjection,
  type ChallengeContext,
  type ChallengePlan,
  type RoundProjection,
  type RoundRecord,
  type RoundStart,
  type VerificationContext,
  type VerificationDraft,
  type VerificationProjection,
  type ConvergePlan,
  type PlanReview,
  type ReplanContext,
  type ReplanDraft,
  type DeliveryReview,
  type Handoff,
  type Agenda,
  type AgendaOverflowReason,
  type Case,
  type CaseActionPlan,
  type CaseNarrativeDraft,
  type CaseNarrativeReport,
  type CaseOptionKey,
  type Catchup,
  type CatchupSection,
  type DecisionContext,
  type DecisionDraft,
  type Inbox,
  type InboxResolvedKind,
  type InquiryBoard,
  type InquiryScope,
  type InquiryStatusFilter,
  type InceptionContext,
  type InceptionDraft,
  type IntakeContext,
  type IntakeEntityKind,
  type IntentRoute,
  type AskContext,
  type AskSection,
  type MemoryEntry,
  type MemoryReview,
  type PromiseProof,
  type PromiseReview,
  type RealityProjection,
  type RealityContext,
  type ReportCheckpoint,
  type ReportDiff,
  type ParallelContext,
  type ChangeAttributionProjection,
  type MissionBoard,
  type MissionFinding,
  type ProjectMemory,
  type ReviewFinding,
  type ReviewFindingKind,
  type ReviewFindingStatus,
  type ReviewPacket,
  type ReviewRecord,
  type FindingRecord,
  type FindingResolution,
  type LearnContext,
  type RiskDispositionDecision,
  type RiskReview,
  type VersionBrief,
  type VersionRetro,
  type WorkBrief,
  type WorkAssignment,
  type WorkContract,
  type WorkEpisode,
  type WorkLeaseProjection,
  type WorkParallelProjection,
  type ShiftContext,
  type WorkShiftProjection,
  type WorkReconcile,
  type WorkReconcileCode,
  type WorkThread,
} from '@project-engine/core';
import type { ExperienceScenarioInput, VersionQaInput } from '@project-engine/schema';
import { flagBool, flagList, flagNumber, flagString, parseArgv, type ParsedArgs } from './args.js';
import { HubClient, HubError, type ProjectListItem } from './client.js';
import { configPath, loadConfig, readConfigFile, saveConfig, type CliConfig } from './config.js';
import { addLocalDoc, addLocalDocs, getLocalProject, localFilePath, readGitChange, readGitChanges, readGitDiff, removeLocalDoc, resolveRepoUri, scanMarkdown, setLocalPath } from './local.js';
import { createHubAgentBackend, runMcpServer } from './mcp.js';
import { renderJudgment, renderDeliveryJudgment, renderPlanDiff, renderTree } from './render.js';
import { registerAuxNodes, resolveNode, resolveProject } from './resolve.js';

const HELP = `研发中台 CLI（rdhub）

用法：rdhub <命令> [参数...] [--project <id|名称>]

身份
  login --username <u> --password <p>   登录并保存会话（人类）
  logout                                退出并清除本地会话
  whoami                                当前身份

项目
  projects                              列出项目
  use <id|名称>                         设为当前项目（后续命令可省略 --project）
  project create <名称> [--goal <目标>] 新建空项目
  project rename <新名称>               重命名当前项目

读取
  tree [--depth N] [--json]             目标树（默认文本，--json 输出读模型）
  next [--version <版本>] [--limit N] [--json] 下一步：活跃事项（按优先级/截止日）
  show <节点>                           节点详情（JSON）
  brief <节点> [--json] [--check] [--since <revision>]
                                       开工包：事项给目标/验收/依赖阻塞/下一步，版本给交付/预期/目标/风险（只读）；
                                       --check 只列开工前缺口，有 blocking 缺口时退出码 1；
                                       --since 按变更集对照该 revision 以来的相关事件
  handoff [--version <版本>] [--since <revision>] [--limit N] [--json]
                                       接手包：焦点 + 有效记忆 + 待判断 + 下一步 + 变更摘要（只读，每节限量）
  catchup [--since <revision>] [--version <版本>] [--limit N] [--json]
                                       增量包 catchup/v1：窗口内的完成 / 重开 / 取消 / 进度回退、判断、验收、风险、
                                       Agent 活动、交付与承诺事实（只读；--since 省略时取同范围最近汇报快照的 revision，没有则 0）
  catchup brief [--since <revision>] [--version <版本>] [--limit N] [--out <文件>]
                                       人读简报（Markdown）：窗口、各分节（空节写「无」）、下一步、未知与截断说明、
                                       可引用事实 id；默认 stdout，--out 只写本地文件
  catchup narrative check --from <文件> [--since <revision>] [--json]
                                       校验叙事合同 catchup-narrative/v1：claim 只能引用包内 event:<id> / entry:<id>；
                                       不保存、不写库、不改 revision；坏引用整份拒绝并逐条列出（拒绝时退出码 1）
  report record [<版本>] --label <标签> --reason <原因> [--json]
                                       记录汇报快照 report/v1：命令层生成并冻结快照，只追加 report.recorded（人执行）
  report list [--json]                 列出汇报快照（只读，最新在前）
  report show <id> [--compare <id>] [--json]
                                       查看汇报快照；--compare 与另一份快照对比计数与集合差异（只读）
  mission <版本> [--json] [--check]     版本任务台：焦点 + 固定分节（交付/预期/目标/进度/工作/风险/下一步，只读）；
                                       --check 只列对齐发现，有 blocking 时退出码 1
  mission plan <版本> [--out <文件>] [--dry-run] [--json]
                                       把对齐发现转成可审查的变更集骨架（带基线 revision；TODO 需先补全）
  delivery <版本> [--json]              交付审查：任务台发现 + 交付级规则，给出 ready / blocking / warning 与结论（只读）
  delivery record <版本> ship|hold --reason <原因> [--json]
                                       记录交付裁决：只追加 delivery.recorded 事件并快照当时审查
  align <版本> [--json]                对账上下文包 + alignment/v1 当前对账（只读）
  align record <文件> [--dry-run] [--json]
                                       记录对账映射：只追加 alignment.recorded；--dry-run 只预演不落库
  align repair <版本> [--out <文件>] [--dry-run] [--json]
                                       对账修复骨架：uncovered 子句 / unmapped 目标 → 可审查命令（先预演）；
                                       骨架不是业务决策，TODO 必须由人补全后再 apply
  scope [<版本>] [--json]              范围投影 scope/v1：子句 / 目标现状、未解释漂移、
                                       每个目标的最新决定、失效决定与影响计数（只读）
  scope record <版本> --from <文件> [--dry-run] [--json]
                                       记录范围决定：只追加 scope.changed；--dry-run 只预演不落库
  decide [--json]                       决策投影 decision/v1：最近决策、选项、推荐、裁决与实际 revision（只读）
  decide record --from <文件> [--dry-run] [--json]
                                       记录决策（decision.recorded）：选项内嵌可逆命令；--dry-run 只预演不落库
  decide resolve <决策> --option <key> --reason <原因> [--dry-run] [--json]
                                       裁决并同批执行所选选项的可逆命令（整批原子）；
                                       含不可逆命令的选项只能转提案；--dry-run 先展示将执行的命令
  decide revisit <决策> --reason <原因> [--json]
                                       回访已裁决决定：只追加 decision.revisited，不重开 / 不裁决 / 不取代
  decide context [--target <kind:id>] [--version <版本>] [--limit N] [--json]
                                       决定简报 decision-context/v1：目标 / 问题 / 事实（稳定引用）/
                                       可逆与不可逆选项 / 推荐 / 既有决定 / 开放问询与提案 /
                                       草案合同 / 截断（只读，不写事件）
  decide draft --target <kind:id> [--version <版本>] [--out <文件>] [--json]
                                       决策草案 decision-draft/v1 骨架：title / question / refs 来自简报，
                                       基线为当前 revision；选项为 TODO 占位且不带命令（只读）
  decide propose --from <文件> [--dry-run] [--json]
                                       把 decision-draft/v1 落成一条 record_proposal（内嵌 record_decision）：
                                       复用 assertDecisionDraft 与命令层预演，只成案，不批准、不应用；
                                       proposalId / planId 稳定可重试；--dry-run 不落库
  risk dispose <风险> accept|mitigate|watch --reason <原因> [--review-at YYYY-MM-DD] [--json]
                                       记录风险处置（接受/缓解/观察）：只追加 risk.disposition_recorded；处置 ≠ 关闭
  risk dispositions [--risk <风险>] [--json]
                                       风险处置投影（最新在前，只读；处置 ≠ 关闭，风险状态不变）
  risk review [<版本>] [--limit N] [--today YYYY-MM-DD] [--json]
                                       风险复核 risk-review/v1：风险 / 最新处置 / 处置后计数 / 固定信号，
                                       以及 memory 假设与需求论证 assumption 的只读交叉引用
  risk propose --from <文件> [--dry-run] [--json]
                                       把 risk-draft/v1 草案落成一条 record_proposal：先逐条预演，
                                       只记录提案，不批准、不应用；--dry-run 不落库
  review <事项> [--json]               审查包：契约 / 条件与证据 / 检查 / 可证伪性 / 未决问题 / 未处置发现 / 最新结论与历史（只读）
  judge <事项> [--json]                判断请求：review 事项逐条必要条件给出证据 / 最新检查（含 fail / stale）/
                                       最近改动 / 历史发现 / 可证伪提示；非 review 返回 decision:null 与原因（只读，不产生事件）
  judge propose <事项> --from <文件> [--dry-run] [--json]
                                        把结构化预审草案落成提案：校验草案并生成一条 record_proposal
                                        （内含一条 record_review），复用 plan 检查与事实 diff；
                                        --dry-run 只校验与预演，不落库；批准与应用仍由人完成
  judge delivery <版本> [--json]      版本交付判断包：组合 delivery/v1、对账、范围、记忆与未答问询，
                                      给出 blocking / warning 与关闭提示、当前 ship 裁决与允许的 ship/hold（只读）
  judge delivery propose <版本> --from <文件> [--dry-run] [--json]
                                      把交付裁决草案落成提案：校验草案并生成一条 record_proposal
                                      （内含一条 record_delivery）；--dry-run 只校验与预演，不落库
  review record <事项> --verdict approve|reject --reason <原因>
         [--finding <条件 id|描述>:<pass|fail|blocked|concern>[:<kind>:<说明>]]...
                                       记录审查结论：只追加 review.recorded 并快照当时条件状态；
                                       kind 可选 evidence|check|counterexample|drift|other，缺省 other
  acceptance context <事项> [--json]
                                       验收上下文包：事项事实 / 版本承诺与对账子句 / 关联目标 /
                                       现有条件·证据·检查·发现 / 记忆与问询 / 启发式提示 / 草案合同（只读）
  acceptance propose --from <文件> [--dry-run] [--json]
                                       把 acceptance-draft/v1 草案落成一条 record_proposal；
                                       只允许 add_criterion / update_criterion；--dry-run 只校验与预演，不落库
  promise review <版本> [--json]        承诺答辩上下文包：承诺 / 预期修订 / 目标与事项 / 对账子句与范围决定 /
                                       已确认与未确认 Q&A / 有效记忆 / 未答问询 / 发现与启发式提示 / 草案合同（只读）
  promise propose --from <文件> [--dry-run] [--json]
                                       把 promise-draft/v1 草案编译成 N 条 record_inquiry 并落成一条 record_proposal；
                                       --dry-run 只校验与预演，不落库；批准与应用仍由人完成
  proof <版本> [--limit N] [--json]    承诺证明投影 promise-proof/v1：子句 → 目标 → 事项 → 条件 / 检查 / 审查，
                                        按固定 gap code 聚合计数并给出启发式提示（只读，不写事件）
  converge <版本> [--json]            收敛计划 converge/v1：把交付审查、承诺证明、未决发现与未答问询
                                        合成固定阶段行动清单（来源 code / 引用 / 严重度 / 命令或 TODO；只读）
  converge draft <版本> [--out <文件>]
                                       把收敛计划导出成可填写草案 converge-draft/v1（默认 stdout；只读）
  converge propose --from <文件> [--dry-run] [--json]
                                       校验草案并逐条预演命令：至少一条可执行才落一条 record_proposal；
                                       失败条目降级为 TODO 并列出原因，草案不是裁决；--dry-run 不落库
  audit context <事项> [--json]
                                       核对上下文包：事项与版本承诺、必要条件的证据 / 检查（含输出尾部）/
                                       改动 / 发现 / 可证伪提示、本地 diff 工件（可用或不可用原因；只读）
  audit propose --from <文件> [--dry-run] [--json]
                                       把 audit-draft/v1 草案编译成一条 record_review 并落成一条 record_proposal；
                                       --dry-run 只校验与预演，不落库；批准与应用仍由人完成
  findings [--item <事项>] [--status open|resolved] [--json]
                                       审查发现投影：列出 finding/v1 发现与最新处置（只读；处置 ≠ 关闭事项）
  finding resolve <findingId> --resolution fixed|accepted|deferred|invalid --reason <原因>
         [--evidence <证据 id>] [--change <改动 id>] [--review-at YYYY-MM-DD] [--json]
                                       记录发现处置：只追加 finding.resolved，不改事项状态/条件/证据/进度
  inquiries [--status open|answered|all] [--json]
                                       问询投影：inquiry/v1 问询与回答（只读；默认全部，open 在前）
  inquiry ask "<问题>" --option "<标签>" [--option ...] [--recommend N] [--blocking]
         [--scope project|version|goal|item|system] [--id <实体>] [--json]
                                       记录问询：只追加 inquiry.recorded；--recommend 为 0 基下标
  inquiry answer <id> [--option N] [--text "<回答>"] --reason "<原因>" [--json]
                                       回答问询：只追加 inquiry.answered；同一问询只能回答一次
  changes [--item <节点>] [--json]
                                       改动记录：按 revision 倒序读回 change.recorded（只读；--item 只看指定事项）
  change record <事项> --commit <sha> --summary <说明> --file <路径>... [--json]
  change record <事项> --from-git [rev] --summary <说明> [--json]
                                       记录一次改动：commit 去空白后 7–64 位十六进制，summary 1–2000 字；
                                       文件路径唯一，超过 200 个时按路径截断、总数保留；
                                       --from-git 从本机仓库采集（默认 HEAD），与 --commit / --file 互斥；
                                       只追加 change.recorded，不改事项字段
  reality <版本> [--json]            工程现实对账 reality/v1：每事项最新路径声明、最新改动 / 证据 / 检查 /
                                        审查 / 完成 revision、覆盖计数与固定顺序的启发式漂移（只读）
  reality declare <事项> [--path <路径>]... --reason <原因> [--dry-run] [--json]
                                        声明事项拥有的路径：只追加 item.paths_declared；
                                        0–20 条相对路径（拒绝绝对路径与 ..），不改事项状态 / 进度 / 验收 / 证据
  reality git <版本> [--from <rev>] [--limit N] [--out <文件>]
                                        按路径声明把本地 git 提交归属到事项：唯一命中生成 record_change 草案，
                                        多命中记为 ambiguous 只列候选，无命中记为 unassigned；
                                        匹配规则为「文件等于声明路径或以声明路径为目录前缀」；
                                        --out 只写本地文件，不写项目；git 只在本地执行
  reality context <版本> [--limit N] [--json]
                                        工程现实上下文 reality-context/v1：版本承诺与子句、事项路径与漂移、
                                        最近改动 / 证据 / 检查 / 审查、命令白名单、草案合同与截断（只读）
  reality propose --from <文件> [--dry-run] [--json]
                                        把 reality-draft/v1 草案落成一条 record_proposal（内嵌
                                        record_change / declare_item_paths / add_progress_record /
                                        record_inquiry / reopen_node）；校验引用并逐条预演，
                                        不批准、不应用；reopen_node 不可逆且永不推荐
  retro <版本> [--json]                版本复盘：承诺（预期/修订数）、事实（交付/目标/事项/风险/检查）、
                                       未清债务（固定 code 顺序，每条带关闭提示；只读）
  inbox [--version <版本>] [--limit N] [--json]
                                       判断队列：跨版本聚合待判断事实（只读；默认只看未取消版本）
  agenda [--version <版本>] [--limit N] [--json]
                                       判断议程：把判断队列按目标合并成决定 bundle，固定优先级、
                                       原生选项、推荐与理由、上限与截断（只读）
  parallel <版本> [--limit N] [--json]
                                       并行建议 work-parallel/v1：依赖分层后按声明路径冲突与未知足迹串行；
                                       review 单列待判断，租约 / 开放回合单列 occupied
                                       （只读；并行是建议不是锁，路径声明是意图不是覆盖证明，租约不是门禁）
  parallel claim <版本> --wave <n> --session <标签> [--ttl <分钟>] [--reason <原因>] [--dry-run] [--json]
                                       整批认领一个波次：只生成既有 claim_work，同批原子；
                                       已由本会话持有时只报告不重复写事件；任一事项被别人持有则整批拒绝
                                       （租约是事实不是门禁；并行只是建议）
  parallel release <版本> --wave <n> [--reason <原因>] [--dry-run] [--json]
                                       整批交还一个波次的租约：只生成既有 release_work，同批原子；
                                       归属仍由 release_work 判断（Agent 只能交还自己的租约）
  parallel context <版本> [--json]
                                       并行上下文 parallel-context/v1：版本、事项、波次、已声明路径、冲突、
                                       稳定事实 ref、计数与截断、parallel-draft/v1 合同
                                       （只读；不自动生成草案、不调用 LLM；路径是意图不是覆盖证明）
  parallel propose --from <文件> [--dry-run] [--json]
                                       把 parallel-draft/v1 草案落成一条 record_proposal（内嵌
                                       declare_item_paths / record_inquiry）；baseRevision 必须等于
                                       当前 revision，refs 必须命中上下文事实；不批准、不应用
  shift <版本> [--wave N] [--limit N] [--json]
                                       班次建议 work-shift/v1：这一班要做什么；版本按 id 或唯一名称解析，
                                       波次 / 冲突 / occupied / review / blocked / excluded 复用并行建议；
                                       --wave 指定波次（默认第一波），逐事项给验收门禁摘要、开放回合、
                                       租约、契约状态与预期的人判断（只读；班次是建议，不是锁）
  shift context <版本> [--wave N] [--json]
                                       班次上下文 shift-context/v1：在 work-shift/v1 之上追加基线 revision、
                                       稳定事实索引（版本 / 波次 / 事项 / 条件 / 冲突 / 路径 / 租约 / 回合 / 问询）、
                                       计数与截断、shift-draft/v1 合同（只读；不自动生成草案、不调用 LLM）
  shift check --from <文件> [--json]
                                       校验并预演 shift-draft/v1：只解析、校验、编译成既有命令并 simulatePlan，
                                       不落库；有 blocking 预演结论时退出码非 0 并显示原因
  shift start --from <文件> [--dry-run] [--json]
                                       把 shift-draft/v1 落成一条 record_proposal（提案 id 与变更集 id 都是班次 id，
                                       基线为当前 revision）；--dry-run 只预演不写库；不批准、不应用、不执行内嵌命令
  shift report <版本> [--wave N] [--id <shiftId>] [--limit N] [--json]
                                       班次回执 shift-report/v1：这一班留下了什么；按班次 id 或版本 + 波次的
                                       最新已应用班次提案定位，成员只来自该 planId 下的 work.claimed / round.opened；
                                       逐事项汇总回合窗口、未决、契约偏差、验收、开放发现 / 问询、租约与后续提案，
                                       给固定 closeout（只提示既有可逆命令）（只读；报告是投影不是裁决，
                                       关闭回合不是完成事项）
  case [<提案>] [--version <版本>] [--narrative <文件>] [--json]
                                       判断案件：下一条待判断提案（或指定提案）的最小充分案件：
                                       提案事实、按序命令与不可逆标记、检查、diff、判断台严重度与
                                       关闭方式、选项与后果、未知项、保守建议（只读）；
                                       --narrative 附 case-narrative/v1 论证（材料，不是裁决）
  case apply [<目标>] --option <key> [--reason <原因>] [--answer-text <回答>]
             [--review-at <YYYY-MM-DD>] [--round-summary <摘要>] [--work-goal <目标>]
             [--yes] [--dry-run] [--json]
                                       执行案件的显式选项（提案 / 问询 / 发现 / 决定 / 回合同一路径）：
                                       approve / reject 只写 plan.approved / plan.rejected；apply 只提交
                                       已批准提案的命令与 plan 元信息（与 plan apply 同形）；
                                       人专属选项（决定裁决、最终受理裁决）必须加 --yes 显式确认；
                                       --dry-run 只做服务端预演，不落库
  intake <文本> [--version <版本>] [--json]
                                       意图上下文：命中事项/系统/版本/目标/风险与版本上下文（只读）
  ask <文本> [--version <版本>] [--json]
                                       问答上下文 ask-context/v1：问题 → 固定分节事实包 + 回答合同 + 路由
                                       （只读；不声称理解语义，歧义时只给固定关键词分类）
  ask propose --from <文件> [--version <版本>] [--dry-run] [--json]
                                       把 answer-draft/v1 落成一条 record_proposal：必须带 baseRevision，
                                       每条 claim 至少一个引用，引用必须存在于同一 revision 重算的事实包；
                                       baseRevision 过期、引用已变化 / 不存在分别给 stale_answer /
                                       stale_fact / unknown_fact；校验通过后只记录提案，
                                       不批准、不应用，也没有其它写入路径
  memory [--version <版本>] [--query <文本>] [--status active|superseded|retracted|all] [--limit N] [--json]
                                       项目记忆：方向/预期/推进/提案/裁决/目标移除/显式结论的只读结论账本
  memory add <文本> --kind decision|note|assumption --scope project|version|goal|item|system
             [--id <实体>] [--supersedes <id,...>] [--reason <原因>]
                                       记录一条显式结论（走命令层，留下事件）
  memory retract <结论 id> --reason <原因>  撤回一条有效结论（必须给出原因）
  memory review [--since <revision>] [--version <版本>] [--limit N] [--json]
                                       记忆复核：窗口事件 + 有效结论 + 开放假设 + 草案输出合同（只读）
  memory propose --from <文件> [--dry-run] [--json]
                                       把 memory-draft/v1 草案落成一条 record_proposal；
                                       evidence 必须是 eventId；--dry-run 只校验与预演，不落库
  assumptions [--status open|confirmed|refuted] [--json]
                                       假设审查视图：假设结论 + 最新审查与历史（只读）
  assumption review <假设 id> --status confirmed|refuted --reason <原因> [--evidence <uri>]
                                       记录假设审查：确认或推翻，只追加 assumption.reviewed
  work <事项> [--since <revision>] [--json]
                                       工作回合：契约摘要 + 区间变更集 + 推进记录/证据 + 验收与裁决（只读，T1 只支持事项）
  work contract <事项> --criterion <id>... --intent <文本> --stop <文本>... [--assumption <文本>...] --reason <原因> [--dry-run] [--json]
                                       记录回合契约：只追加 work.contract_recorded，不改事项 / 条件 / 状态；
                                       条件 id 可直接从 work <事项> 的验收条件里复制；--dry-run 只预演不落库
  work ack <事项> --code <code> --entity <id> --reason <原因> [--json]
                                       确认一条当前契约偏差：只追加 work.deviation_acknowledged，
                                       不改事项 / 条件 / 证据 / 状态；旧确认在新契约下不再适用
  work claim <事项> [--ttl <分钟>] [--session <标签>] --reason <原因> [--json]
                                       认领事项租约：只追加 work.claimed；TTL 默认 60 分钟（5–1440），
                                       已有有效租约时返回 WORK_LEASED 并列出持有人
  work release <事项> [--force] --reason <原因> [--json]
                                       交还租约：只追加 work.lease_released；Agent 只能交还自己的，
                                       人可以 --force 强制交还
  work leases [--item <事项>] [--json]
                                       租约台账 work-lease/v1：状态、持有人、会话、过期时间与基线（只读）
  work assign <事项> [--limit N] [--json]
                                       作业单 assignment/v1：brief / work / verify / capture 定长切片 +
                                       submission/v1 合同（白名单操作、上限、模板、后续步骤）；只读
  work submit <事项> --from <文件> [--dry-run] [--json]
                                       把 submission/v1 结果编译成一条 record_proposal（内嵌既有命令）；
                                       --dry-run 只校验与预演，不落库；批准与应用仍由 plan 完成
  challenge <事项> [--json]            反证投影 challenge/v1：每条验收条件的覆盖状态、计数与固定排序
                                       （只读；unknown 不算通过，本轮不作为门禁）
  challenge context <事项> [--limit N] [--json]
                                       反证上下文 challenge-context/v1：条件与现有覆盖、最近挑战、
                                       hints 与 challenge-draft/v1 草案合同（只读，不产生事件）
  challenge plan <事项> [--limit N] [--json]
                                       红队探针计划 challenge-plan/v1：按必要验收条件给出下一步该怀疑
                                       什么、可选见证命令与截断（只读；计划不是尝试，更不是通过；
                                       context 是事实，plan 是建议）
  challenge propose --from <文件> [--dry-run] [--json]
                                       把 challenge-draft/v1 草案落成一条 record_proposal（内嵌
                                       record_challenge）；校验结构与引用并逐条预演，不批准、不应用
  challenge record <事项> --criterion <条件> --method <方法> --outcome <结论>
         --attempt "..." --reason "..." [--evidence <证据>]... [--dry-run] [--json]
                                       记录反证尝试：只追加 challenge.recorded，不改事项 / 条件 / 证据 / 进度；
                                       method 为 counterexample|test|inspection|question，
                                       outcome 为 refuted|survived|unknown；--dry-run 只预演不落库
  verify <事项> [--json]              验证台账 verification/v1：每个条件的主张基线（最新证据 / 检查 /
                                       改动 / 审查）、历次尝试（独立性 / 陈旧）、状态、固定 hints、
                                       计数与截断（只读；unknown 不算通过，本轮不作为门禁）
  verify context <事项> [--limit N] [--json]
                                       验证上下文 verification-context/v1：事项、主张基线、条件与已有尝试、
                                       可引用事实 ref、上限与截断、hints 与草案合同（只读，不产生事件）
  verify draft <事项> [--out <文件>]   导出可填写的 verification-draft/v1 草案骨架（每个条件一条占位操作；
                                       默认 stdout；只读，不产生事件）
  verify propose --from <文件> [--dry-run] [--json]
                                       把 verification-draft/v1 草案落成一条 record_proposal（内嵌
                                       record_verification）；校验结构 / 引用 / baseRevision 并逐条预演，
                                       不批准、不应用
  verify record <事项> --criterion <条件> --method <方法> --outcome <结论>
         --attempt "..." --reason "..." [--evidence <证据>]... [--dry-run] [--json]
                                       记录验证尝试：只追加 verification.recorded，不改事项 / 条件 / 证据 / 进度；
                                       事项必须处于 review；method 为 counterexample|test|inspection|question，
                                       outcome 为 refuted|survived|unknown；--dry-run 只预演不落库
  work close <事项> --verdict accept|rework|redirect --reason <原因> [--goal <新目标>] [--handoff] [--dry-run] [--json]
                                       回合裁决：接受完成 / 打回返工 / 改向；--dry-run 只预演不落库；
                                       accept 前检查最新审查：当前有效的 reject 会拒绝（REVIEW_REJECTED），
                                       重审（review record ... --verdict approve）或改判 rework|redirect 即可；
                                       无审查或审查已过期不阻断；这是回合裁决规则，不改变 complete 的验收门禁；
                                       --handoff 额外生成并应用可逆的版本意图回流建议（独立变更集）
  thread <事项> [--json]               工作线程：全部回合（裁决/回流/命令/产出）+ 未决清单（只读）
  round start <事项> --intent <文本> --reason <原因> [--criterion <条件 id>...] [--stop <文本>...] [--assumption <文本>...] [--json]
                                       回合开局：无开放回合时追加 round.opened 并输出回合包
                                       （回合 id / 契约 / 裁决 / 阻断 / 提交操作数 / 下一步）；
                                       --criterion / --stop / --assumption 同批原子追加一条
                                       record_work_contract（契约是事项级最新事实，不属于本回合）；
                                       已有开放回合时不写事件，意图不同只提示、不覆盖
  round open <事项> --intent <文本> --reason <原因> [--json]
                                       开启一轮显式工作会话：只追加 round.opened；
                                       同一事项已有开放回合时明确拒绝（DUPLICATE）
  round close <事项> --summary <文本> --reason <原因> [--json]
                                       结束当前回合：只追加 round.closed；没有开放回合时拒绝
  round finish <事项> --from <文件> --summary <文本> [--reason <原因>] [--dry-run] [--json]
                                       回合收口：把 submission/v1 结果与 close_round 合成一条
                                       record_proposal（末尾追加关闭当前回合）；--dry-run 只校验与预演，
                                       不落库；批准并应用后同时出现提交事实与 round.closed
  round show <事项> [--json]          回合上下文 round/v1：当前开放回合、最近关闭回合与窗口计数，
                                       外加租约 / 契约 / 作业单摘要 / 收尾上下文 / 旧项目历史回填
                                       （每节定长并标注截断；只读，不改事项状态 / 条件 / 证据 / 进度）
  capture <事项> [--since <revision>] [--json]
                                       收工上下文：事项身份 / 状态 / 进度 / 验收摘要、所属版本承诺与预期、
                                       since 窗口内的改动与回合、最近推进记录、有效记忆与未答问询、固定提示（只读）
  capture propose --from <文件> [--dry-run] [--json]
                                       把 capture-draft/v1 草案编译成一条 record_proposal：progress / record /
                                       changes / conclusions / inquiries 五节全部映射到既有命令；
                                       --dry-run 只校验与预演，不落库；批准与应用仍由人完成
  state                                 完整事实状态（JSON）
  events [--limit N]                    事件流（JSON）
  export [--out <文件>]                 导出 project-engine/v1

项目数据结构与体验场景
  ds import <JSON文件>                   批量导入数据结构（同名跳过）
  scenario list [--version <版本id>]     列出版本体验场景
  scenario import <JSON文件>             批量导入体验场景
  scenario update <id> <JSON文件>        更新一条体验场景（局部字段）
  scenario rm <id>                       删除一条体验场景
  experience <版本> [--json]            体验上下文：版本交付 / 预期、每个场景的最新观察、
                                        未答问询与固定提示（只读，不产生事件）
  experience propose --from <文件> [--dry-run] [--json]
                                        把 experience-draft/v1 草案落成一条 record_proposal
                                        （只含 record_experience）；--dry-run 只校验与预演，不落库
  cover <版本> [--limit N] [--json]    体验覆盖：场景 → 目标 → 事项 → 条件 / 检查 → 观察的只读链路，
                                        每个场景给出缺口、关闭提示与检查；版本级列出承诺子句与未答问询
                                        （每节独立上限并显式截断；场景是外部描述性数据，
                                        eventSourced=false；覆盖不是事实、不是门禁）
  cover context <版本> [--limit N] [--json]
                                        cover-context/v1：在覆盖之上给出稳定事实索引（草案 refs
                                        只能引用 facts[].ref）与 cover-draft/v1 草案合同；
                                        不自动生成草案，也不调用 LLM（只读）
  cover propose --from <文件> [--dry-run] [--json]
                                        把 cover-draft/v1 落成一条 record_proposal：只允许
                                        record_inquiry / record_experience / record_requirement；
                                        基线过期 / 未知 ref 阻断，未绑定 scenarioKey 只警告；
                                        --dry-run 只校验与预演，不落库；批准与应用仍由人完成
  requirement <版本> [--json] [--limit N]
                                        需求论证上下文：版本承诺 / 预期、对账子句、现有活动论证、
                                        来源事实索引、草案合同与固定提示（只读）
  requirement propose --from <文件> [--dry-run] [--json]
                                        把 requirement-draft/v1 草案编译成一条 record_proposal
                                        （只含 record_requirement）；基线过期 / 引用不存在阻断，
                                        事实自基线后变化只警告；--dry-run 只校验与预演，不落库
  source [--json]                     来源列表：id / 标题 / 块数（只读，只从事件派生）
  source add --from <文件>|--text <文本> --title <标题> [--uri <地址>] [--reason <原因>] [--json]
                                       记录来源原文：只追加一条 source.recorded；--from 只在本地读文件，
                                       文本不随命令上传为路径；来源只读，不提供编辑 / 删除
  source show <来源> [--json]         查看来源原文与块引用 source:<sourceId>:c1..cn；未知来源明确报错
  source context <版本> [--limit N] [--json]
                                        source-context/v1：来源与分块、版本承诺 / 对账子句 / 目标与事项、
                                        现有论证、未答问询、稳定 facts[]、固定提示与 source-draft/v1 合同（只读）
  source coverage <版本> [--limit N] [--json]
                                        source-coverage/v1：按来源块列出 mapped / superseded_only /
                                        unmapped / unknown 覆盖状态、引用论证与提示（只读，不是门禁）
  source propose --from <文件> [--dry-run] [--json]
                                        把 source-draft/v1 落成一条 record_proposal：只允许 record_requirement；
                                        sourceRefs 1–5 条命中来源块、refs 命中 facts[].ref；基线过期报
                                        VERSION_CONFLICT；--dry-run 只预演不落库；批准与应用仍由人完成
  learn [<版本>] [--to <版本>] [--limit N] [--json]
                                        交付学习上下文 learn-context/v1：来源版本摘要、目标候选、
                                        九节固定事实（delivery / debts / promise / experience / findings /
                                        inquiries / requirements / memory / checks）与草案合同（只读）
  learn propose --from <文件> [--dry-run] [--json]
                                        把 learn-draft/v1 草案落成一条 record_proposal：先校验基线与 refs、
                                        再逐条命令预演；只记录提案，不批准、不应用；--dry-run 不落库

 版本 Q&A（沉淀疑问与结论）
   qa list [--version <版本id>]           列出版本 Q&A（未确认的标记为讨论中）
   qa add <问题> --answer <答案> [--version <版本id>] [--ref <关联>] [--confirmed]
   qa confirm <id> [--undo]               标记已确认 / 取消确认
   qa rm <id>                             删除一条 Q&A

写入（节点可用 id、名称或路径）
  add <名称> [--parent <节点>] [--type <类型>] [--weight <w>] [--owner <人>] [--due YYYY-MM-DD] [--goal <目标>] [--system <系统>]
  update <节点> [--goal <目标>] [--due YYYY-MM-DD] [--priority P0|P1|P2|P3|off]
                [--owner <人>] [--name <名称>] [--sort <n>] [--doc-link <链接>] [--doc-link-rm <链接>] [--doc-title <标题>]
  apply <文件> [--dry-run] [--json] [--verbose] [--id <id>] [--reason <原因>]
                                        批量命令：预演或原子应用（文件内 commands 1–50 条）
  draft diff <文件> [--json]           对比草案与现状：新增 / 漂移 / 缺失（只读；缺失只报告不删除）
  draft check <文件> [--json]           校验版本草案（结构 / 引用 / 命令上限），有 blocking 时退出码 1
  draft export <版本> [--out <文件>]    把现有版本导出成可编辑草案（默认 stdout，只读）
  draft context <版本> [--json] [--out <文件>]
                                        AI 拆解上下文：版本 / 子句 / 预期 / 已确认 Q&A / 记忆 / 问询 /
                                        现有树 / 骨架 / 规则与输出合同（只读，不产生事件）
  draft apply <文件> [--dry-run] [--json]
                                       首次两阶段落地：结构 draft:<id>:structure → 接线 draft:<id>:wiring；
                                       已有 draftKey 时走增量 draft:<id>:update:<revision>，只补差异
  draft propose <文件> [--phase structure|wiring] [--id <提案>] [--reason <原因>] [--intent <文本>] [--dry-run] [--json]
                                       把版本草案按阶段落成一条可审查提案（只成案，不批准、不应用）：
                                       新草案默认只允许 --phase structure；结构未应用时拒绝 --phase wiring；
                                       已有 draftKey 时走增量一条提案；提案 planId 与落地 planId 分离；
                                       命令不超过提案上限 49 条；--dry-run 只预演不落库
  inception context <版本> [--source <来源>] [--limit N] [--json] [--out <文件>]
                                        inception-context/v1：来源与分块、承诺子句、目标与事项、现有论证、
                                        未答问询、facts、显式截断 + 规则 / 空骨架 / 草案合同（只读，不生成草案）
  inception draft <版本> [--source <来源>] [--out <文件>]
                                        inception-draft/v1 骨架：基线、版本、空数组与来源块占位（只读；
                                        --out 只写本地文件，不改项目；输出可直接交给 inception check）
  inception check --from <文件> [--json]
                                        校验并预演 inception-draft/v1：结构 / 引用 / 基线 / 内嵌版本草案 /
                                        逐条命令；有 blocking 时退出码 1（只读，不落库）
  inception propose --from <文件> [--id <提案>] [--reason <原因>] [--intent <文本>] [--expected-revision <n>] [--dry-run] [--json]
                                       把 inception-draft/v1 合成一条提案：固定顺序编译版本交付 / 预期 /
                                       论证 / 问询 / 内嵌版本草案的结构阶段；sourceRefs 命中来源块、
                                       refs 命中事实索引；命令 1–49 条；--dry-run 只预演不落库，
                                       不批准、不应用、不执行内嵌命令
  plan init <节点|版本> [--out <文件>] [--dry-run]
                                        从当前状态生成可预演的变更集骨架（默认 stdout）
  plan check <文件> [--target <节点>] [--intent <文本>] [--json] [--id <id>] [--reason <原因>]
                                        审查变更集：预演、基线、范围、意图覆盖、TODO、不可逆命令、planId（只读，不落库）
  plan propose <文件> [--id <id>] [--reason <原因>] [--intent <文本>] [--json]
                                        本地 checkPlan 预演后把计划记录成提案（1–49 条命令，落库一次）
  plan approve <提案> [--reason <原因>] [--json]
                                       批准提案（仅裁决，不执行；批准不等于已应用）
  plan reject <提案> --reason <原因> [--json]
                                       驳回提案（必须给原因，留下驳回事实）
  plan apply <提案> [--dry-run] [--json]
                                       应用已批准且未应用的提案（整批原子；--dry-run 只预演）
  plan proposals [--json]               列出提案状态（只读投影，最新在前）
  plan log [--limit N]                  按变更集 id 聚合事件流（只读审计，不支持回滚）
  plan review <版本> [--limit N] [--json]
                                       计划体检 plan-review/v1：把来源覆盖、承诺证明、推进回执、
                                       体验覆盖与交付审查合成固定阶段信号（只读；注意力不是门禁）
  replan context <版本> [--limit N] [--json] [--out <文件>]
                                       replan-context/v1：计划体检信号（带稳定 ref）+ 草案上下文摘要 +
                                       来源块 / 活动论证 / 未答问询 / facts[] + 计数 / 截断 + 草案合同（只读）
  replan draft <版本> [--out <文件>]    replan-draft/v1 占位骨架：基线、全部信号 addresses 与空版本草案
                                       （只读，不写项目；--out 只写本地文件）
  replan propose --from <文件> [--dry-run] [--json]
                                       把 replan-draft/v1 编译成一条 record_proposal：addresses 必须命中
                                       信号 ref，草案复用 version-draft 校验；基线过期报 VERSION_CONFLICT；
                                       --dry-run 只预演不落库；不批准、不应用、不执行内嵌命令
  outcome <提案> [--json]              提案回执 plan-outcome/v1：已应用提案写下的引用现状
                                        （closed / open / unknown、closedBy、依据 revision）与
                                        不可复核命令计数（只读，不写库）
  outcome --version <版本> [--ref <引用>] [--limit N] [--json]
                                        推进回执台账 outcome-ledger/v1：按引用聚合已应用提案的
                                        尝试次数 / 连续未关闭 / 最新状态（只读，默认 limit 50）
  move <节点> <新父节点>                移动节点到新父节点（保留历史与验收条件）
  progress <节点> <0-100>               人工进度（仅叶节点）
  status <节点> <状态>                  状态：not_started/in_progress/review/paused
  complete <节点> [--reason <原因>]     通过验收（需处于 review 且验收条件满足）
  reopen <节点> [--reason <原因>]       重新打开
  cancel <节点> --reason <原因>         取消（级联后代）
  dep add <前置> <后续>                 添加依赖
  dep rm <前置> <后续>                  移除依赖
  link <事项> <系统>                    事项从属于系统（可多次关联不同系统）
  unlink <事项> <系统>                  移除事项与系统的归属
  migrate system-links [--yes]          把旧版「系统子节点」转成系统归属并移到版本下（默认预览）
  evidence <节点> --uri <链接> [--criterion <id>] [--description <说明>]
  criterion add <节点> <描述> [--optional]  添加验收条件（默认必要）
  criterion update <节点> <条件 id> <描述> [--optional|--required]  修改验收条件；改描述会退回未判定
  criterion met <节点> <条件 id>            标记条件已满足
  criterion unset <节点> <条件 id>          把条件恢复为未判定（静态证据不等于验收）
  check <节点> --criterion <id|描述> [--timeout ms] [--no-output] [--json] -- <命令...>
                                        本地执行检查并记录退出码与输出尾部；失败也记录，退出码 0/1
  witness <节点> [--json]               见证读回：每条件最新绑定与最近同命令检查（只读）
  witness bind <节点> --criterion <id> [--expect <n>] [--timeout <ms>] -- <命令...>
                                        绑定见证命令：只追加 criterion.witness_set，不自动执行
  witness run <节点> [--criterion <id>] [--dry-run] [--json]
                                        显式执行已绑定命令：逐条打印后执行，经 record_check 记录
                                        退出码 / 输出尾部 / 耗时；--dry-run 只打印不执行
  policy <版本|事项> [--json]            完成策略 completion-policy/v1：来源 / 要求 / 逐条现状与关闭提示（只读）
  policy record <版本> --require <code> --reason <原因> [--dry-run] [--json]
                                        记录完成策略：只追加 completion.policy_recorded（人执行）；
                                        --dry-run 先看会影响多少必要条件，不落库
  authority [--json]                    委派监督台账 delegation/v1：当前授权 / 已用与剩余 / 策略与代批历史 / 提示（只读）
  authority preview --grant <code>... --max-commands <n> --max-approvals <n> [--json]
                                        只读预览：若采用该策略，历史提案中多少份会被代批（不落库）
  authority record --grant <code>... --max-commands <n> --max-approvals <n> --reason <原因>
                [--revoke] [--dry-run] [--json]
                                        记录委派授权：只追加 delegation.policy_recorded（人执行）；
                                        --revoke 记录空授权（撤销）；--dry-run 不落库
  authority check <提案> [--json]       只读评估提案能否代批：命中授权码 / 逐条原因 / 预算
  note <节点> <内容>                        追加一条旧式推进笔记（metadata.progressNotes）
  record <节点> <内容> [--kind implementation|exploration]   结构化推进记录
         [--outcome <结果>] [--cognition <认知>] [--decision <决策>] [--delta <目标>=<0-100>]
  evolve next [--version <版本>] [--json]    下一步建议：预期定义/推进/探索/重估（含回退）
  evolve ready <版本> [--json]               版本就绪评估：预期、版本目标、活跃缺口
  goals [--json]                            目标清单（范围/进度/挂载事项）
  goal add <名称> [--content <内容>] [--parent <节点>] [--scope version|longterm]
         [--version <版本>] [--system <系统>] [--kind implementation|exploration] [--items <事项,事项>]
  goal update <目标> [--name] [--content] [--scope] [--version] [--system] [--kind]
         [--progress <0-100>] [--status draft|not_started|in_progress|review|completed|paused] [--items <事项,事项>]
  goal estimate <目标>                      按子目标权重估算父目标进度（不写回）
  goal rm <目标> --reason <原因> --removal-kind achieved|redirected
  goal link <目标> <事项> / goal unlink <目标> <事项>
  active <事项> on|off [--reason <原因>]     事项活跃开关（与状态无关）
  active system <事项> <系统> on|off|clear    系统内活跃（clear 表示回落到事项级）
  direction [预期] [--reason <原因>]         查看/修订项目整体方向（保留历史）
  records [--node <节点>] [--json]           推进记录清单
  expect <版本> [预期] [--reason <原因>]    查看/修订版本预期（保留历史）

本地信息（只存本机 ~/.rdhub/local.json，不写数据库）
  local                                 查看当前项目的本地信息
  local path [路径]                      查看或设置本地路径
  local docs                            列出本地文档
  local docs add <路径> [--title <标题>] 登记本地文档
  local docs rm <路径>                   移除本地文档
  local docs scan <目录>                 预览目录下的 md（只读）
  local docs import <目录>               扫描并批量登记（按路径去重）
  local resolve <repo://路径>            用本机 localPath 解析仓库相对证据地址
  local clear-remote                     清除数据库里遗留的 metadata.localPath

Agent / MCP
  mcp [--project <id|名称>]              启动 MCP stdio 服务（按行分隔 JSON-RPC 2.0，stdout 只输出协议帧）
                                       项目启动时解析一次：--project / RDHUB_PROJECT / 本机 currentProject

环境变量
  RDHUB_API_URL   后端地址（默认 http://127.0.0.1:8091）
  RDHUB_TOKEN     API_TOKEN（AI/脚本首选，无需登录）
  RDHUB_COOKIE    会话 Cookie（一般由 login 自动保存）
  RDHUB_PROJECT   MCP 默认绑定的项目（--project 优先）

退出码：0 成功 / 1 业务错误 / 2 用法错误 / 3 未认证`;

interface Ctx {
  client: HubClient;
  config: CliConfig;
}

function fail(message: string): never {
  throw new HubError('USAGE', message);
}

/** 核心领域拒绝保留原错误码，CLI 不再包装成 INTERNAL。 */
function failDomain(error: unknown): never {
  if (error instanceof DomainError) {
    throw new HubError(error.code, error.message, 0, error.details);
  }
  throw error;
}

/** CLI 侧参数错误也使用固定 INVALID_ARGUMENT，与领域命令校验同码。 */
function failInvalidArgument(message: string, details?: Record<string, unknown>): never {
  throw new HubError('INVALID_ARGUMENT', message, 0, details);
}

/** Agent 门禁错误：服务端 message 已含提案 / 缺失命令 / 下一步，这里补齐结构化字段。 */
function renderApprovalRequired(error: HubError): string {
  const details = (error.details ?? {}) as Record<string, unknown>;
  const lines = [`Agent 写入门禁：${error.message}`];
  const proposalId = typeof details['proposalId'] === 'string' ? details['proposalId'] : null;
  if (proposalId !== null && !error.message.includes(proposalId)) {
    lines.push(`  提案：${proposalId}`);
  }
  const missing = Array.isArray(details['missingCommands']) ? details['missingCommands'] : [];
  if (missing.length > 0 && !error.message.includes('缺失命令')) {
    const labels = missing.map((entry) => {
      if (entry !== null && typeof entry === 'object') {
        const record = entry as Record<string, unknown>;
        if (typeof record['label'] === 'string') return record['label'];
        const index = typeof record['index'] === 'number' ? `第 ${record['index'] + 1} 条 ` : '';
        return `${index}${typeof record['type'] === 'string' ? record['type'] : '未知命令'}`;
      }
      return String(entry);
    });
    lines.push(`  缺失命令：${labels.join('；')}`);
  }
  const nextCommand = typeof details['nextCommand'] === 'string' ? details['nextCommand'] : null;
  if (nextCommand !== null && !error.message.includes(nextCommand)) {
    lines.push(`  下一步：${nextCommand}`);
  }
  return lines.join('\n');
}

const PROPOSAL_STATUS_LABEL: Record<ProposalRecord['status'], string> = {
  proposed: '待批准',
  approved: '已批准（未应用）',
  rejected: '已驳回',
  applied: '已应用',
};

/** 列表里的意图摘要：只截显示，完整意图仍在 --json 与事件 payload 中。 */
function intentSummary(intent: string | null | undefined, limit = 80): string | null {
  const text = intent?.trim() ?? '';
  if (text.length === 0) return null;
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function requireProposal(state: ProjectState, ref: string): ProposalRecord {
  try {
    return findProposal(state, ref);
  } catch (error) {
    return failDomain(error);
  }
}

function requireApplicableProposal(state: ProjectState, ref: string): ProposalRecord {
  try {
    return assertProposalApplicable(state, findProposal(state, ref));
  } catch (error) {
    return failDomain(error);
  }
}

/** brief / work 共用 --since 解析：必须是 0~当前 revision 的整数，与核心同一口径。 */
function parseSinceRevision(state: ProjectState, args: ParsedArgs): number | undefined {
  const sinceRaw = flagString(args.flags, 'since');
  if (args.flags['since'] !== undefined && sinceRaw === undefined) {
    fail('--since 需要 revision');
  }
  if (sinceRaw === undefined) return undefined;
  const sinceRevision = Number(sinceRaw);
  if (
    !Number.isInteger(sinceRevision) ||
    sinceRevision < 0 ||
    sinceRevision > state.project.revision
  ) {
    throw new HubError(
      'INVALID_ARGUMENT',
      `sinceRevision 必须是 0~${state.project.revision} 之间的整数：${sinceRaw}`,
      0,
      { sinceRevision: sinceRaw, revision: state.project.revision },
    );
  }
  return sinceRevision;
}

/** catchup 窗口锚点来源：显式 --since / 汇报快照 / 无快照的 revision 0。 */
type CatchupAnchorSource = 'explicit' | 'report' | 'zero';

interface CatchupAnchor {
  sinceRevision: number;
  source: CatchupAnchorSource;
  checkpoint: ReportCheckpoint | null;
}

/** --version 可能是 id 或唯一名称；无法确定时返回 undefined，交给 buildCatchup 报同样的错。 */
function catchupVersionId(state: ProjectState, version: string | undefined): string | undefined {
  if (version === undefined) return undefined;
  if (state.versions[version] !== undefined) return version;
  const matches = Object.values(state.versions).filter(
    (entry) => entry.deletedAt === null && entry.name === version,
  );
  return matches.length === 1 ? matches[0]!.id : undefined;
}

/**
 * catchup 的默认锚点：--since 显式给出时优先；否则取同范围最近一次汇报快照的
 * revision（version 给定时只看该版本，否则只看项目级）；没有快照时为 0。
 * 不同范围不混用锚点。
 */
function resolveCatchupAnchor(
  state: ProjectState,
  args: ParsedArgs,
  version?: string,
): CatchupAnchor {
  const explicit = parseSinceRevision(state, args);
  if (explicit !== undefined) {
    return { sinceRevision: explicit, source: 'explicit', checkpoint: null };
  }
  const checkpoint = latestReportCheckpoint(state, catchupVersionId(state, version));
  if (checkpoint !== null) {
    return { sinceRevision: checkpoint.snapshot.revision, source: 'report', checkpoint };
  }
  return { sinceRevision: 0, source: 'zero', checkpoint: null };
}

/** 锚点来源的人读说明；显式 --since 不需要额外解释。 */
function catchupAnchorNote(anchor: CatchupAnchor): string {
  if (anchor.source === 'report') {
    return (
      `--since 省略，锚点来自汇报快照 ${anchor.checkpoint!.reportId}` +
      `「${anchor.checkpoint!.label}」（revision ${anchor.sinceRevision}）`
    );
  }
  if (anchor.source === 'zero') {
    return '--since 省略，没有同范围汇报快照，从 revision 0 开始';
  }
  return '--since 显式指定';
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** 决策命令的可读摘要：始终保留完整类型与参数，便于 --dry-run 先看到将执行的命令。 */
function decisionCommandLabel(command: Command): string {
  return `${command.type} ${JSON.stringify(command)}`;
}

/** 决策变更集 id：常规情况下稳定可读；超长时退回随机 id，避免超过 planId 协议上限。 */
function decisionPlanId(kind: 'record' | 'resolve' | 'revisit', decisionId: string): string {
  const candidate = `decide:${decisionId}:${kind}`;
  return candidate.length <= 128 ? candidate : `decide:${kind}:${randomUUID()}`;
}

/** 决策投影的人读输出：状态 / 选项 / 裁决者 / 实际 revision 与执行计数都来自 core。 */
function renderDecisionProjection(projection: DecisionProjection): string {
  const lines: string[] = [
    `决策：${projection.counts.total} 条（open ${projection.counts.open} / resolved ${projection.counts.resolved} / superseded ${projection.counts.superseded}）  ${projection.schemaVersion} · revision ${projection.revision}`,
  ];
  if (projection.decisions.length === 0) {
    lines.push('  （无决策；可用 rdhub decide record --from <文件> 记录）');
    return lines.join('\n');
  }
  for (const decision of projection.decisions) {
    const heading = decision.title ?? decision.question ?? decision.decisionId;
    lines.push(`- [${decision.status}] ${heading}  (id=${decision.decisionId})`);
    if (decision.title !== null && decision.question !== null) {
      lines.push(`  问题：${decision.question}`);
    }
    lines.push(
      `  记录：r${decision.projectRevision} · ${decision.actorId}（${decision.actorType}）· ${decision.recordedAt} · 基准 r${decision.baseRevision}`,
    );
    lines.push(`  原因：${decision.reason}`);
    lines.push('  选项：');
    for (const option of decision.options) {
      const recommended = decision.recommendation === option.key ? '（推荐）' : '';
      const tradeoff = option.tradeoff === null ? '' : ` · 权衡：${option.tradeoff}`;
      lines.push(
        `    - ${option.key}: ${option.label}${recommended}${tradeoff} · 命令 ${option.commands.length} 条`,
      );
    }
    if (decision.recommendation !== null) {
      lines.push(`  推荐：${decision.recommendation}`);
    }
    if (decision.refs.length > 0) lines.push(`  引用：${decision.refs.join('、')}`);
    if (decision.supersedes.length > 0) {
      lines.push(`  取代：${decision.supersedes.join('、')}`);
    }
    if (decision.revisitWhen !== null) lines.push(`  回访条件：${decision.revisitWhen}`);

    const resolution = decision.resolution;
    if (resolution !== null) {
      lines.push(
        `  裁决：${resolution.optionKey}（${resolution.optionLabel}）· 理由：${resolution.reason}`,
      );
      lines.push(
        `  裁决者：${resolution.actorId}（${resolution.actorType}）· r${resolution.projectRevision} · ${resolution.resolvedAt}`,
      );
      lines.push(
        `  实际 revision：${resolution.projectRevision}${resolution.planId === null ? '' : ` · 变更集 ${resolution.planId}`}`,
      );
      const match =
        resolution.commandCountMatches === null
          ? '未知（无 planId）'
          : resolution.commandCountMatches
            ? '匹配'
            : '不一致';
      lines.push(
        `  执行命令：实际 ${resolution.executedCommandCount ?? '未知'} 条 / 声明 ${resolution.commandCount} 条（${match}）`,
      );
      const selected = decision.options.find((option) => option.key === resolution.optionKey);
      if (selected !== undefined && selected.commands.length > 0) {
        lines.push('  选项命令：');
        selected.commands.forEach((command, index) => {
          lines.push(`    ${index + 1}. ${decisionCommandLabel(command)}`);
        });
      } else {
        lines.push('  选项命令：无（仅记录裁决）');
      }
    }
    if (decision.lastRevisit !== null) {
      lines.push(
        `  最近回访：r${decision.lastRevisit.projectRevision} · ${decision.lastRevisit.actorId}（${decision.lastRevisit.actorType}）· ${decision.lastRevisit.revisitedAt} · 原因：${decision.lastRevisit.reason}`,
      );
    }
    if (decision.revisitCandidate !== null) {
      lines.push(
        `  回访候选：条件「${decision.revisitCandidate.revisitWhen}」· 其后 ${decision.revisitCandidate.eventCount} 条事件`,
      );
    }
    if (decision.supersededBy !== null) {
      lines.push(`  被取代：${decision.supersededBy}`);
    }
  }
  return lines.join('\n');
}

/** 开工包的人读分节；--json 时才输出完整协议。 */
function renderWorkBrief(brief: WorkBrief): string {
  const lines: string[] = [];
  const target = brief.target;
  const progress =
    target.progress.value === null ? '未知' : `${Math.round(target.progress.value * 100)}%`;

  lines.push(`目标：${target.name}  (id=${target.id})`);
  lines.push(
    `  类型：${target.type}  状态：${target.status}  进度：${progress}  ready：${brief.ready ? '是' : '否'}`,
  );
  if (target.goal) lines.push(`  目标说明：${target.goal}`);
  lines.push(`  父容器：${target.parentId ?? '（无）'}  叶子：${target.isLeaf ? '是' : '否'}`);
  lines.push('');

  lines.push(`验收：条件 ${brief.criteria.length} 条，证据 ${brief.evidence.length} 条`);
  if (brief.criteria.length === 0) lines.push('  （无验收条件）');
  for (const criterion of brief.criteria) {
    const mark = criterion.status === 'met' ? '✓' : criterion.status === 'unmet' ? '✗' : '?';
    lines.push(
      `  ${mark} ${criterion.description}${criterion.required ? '（必要）' : '（可选）'}  id=${criterion.id}`,
    );
    for (const evidence of criterion.evidence) {
      lines.push(
        `      证据：${evidence.uri}${evidence.description ? ` · ${evidence.description}` : ''}`,
      );
    }
  }
  const linked = new Set(brief.criteria.flatMap((criterion) => criterion.evidenceIds));
  for (const evidence of brief.evidence) {
    if (!linked.has(evidence.id)) lines.push(`  · 未关联证据：${evidence.uri}`);
  }
  lines.push(`  验收结果：${brief.acceptance.accepted ? '通过' : '未通过'}`);
  for (const reason of brief.acceptance.reasons) lines.push(`    - ${reason}`);
  lines.push('');

  lines.push('依赖与阻塞：');
  if (brief.dependencies.prerequisites.length === 0) {
    lines.push('  前置：（无）');
  } else {
    lines.push('  前置：');
    for (const prerequisite of brief.dependencies.prerequisites) {
      const status = prerequisite.status ?? '缺失';
      const block = prerequisite.blocked
        ? `  阻塞${prerequisite.rootCauseName ? `，根因：${prerequisite.rootCauseName}` : ''}`
        : '  已完成';
      lines.push(
        `    ← ${prerequisite.name ?? prerequisite.id} (${prerequisite.id}) [${status}]${block}`,
      );
    }
  }
  if (brief.dependencies.dependents.length > 0) {
    lines.push('  后续：');
    for (const dependent of brief.dependencies.dependents) {
      lines.push(
        `    → ${dependent.name ?? dependent.id} (${dependent.id}) [${dependent.status ?? '缺失'}]`,
      );
    }
  }
  lines.push(`  阻塞：${brief.dependencies.blocked ? '是' : '否'}`);
  lines.push('');

  lines.push(...renderBriefContext(brief.context));
  lines.push(...renderBriefMemory(brief.memory));
  lines.push(...renderBriefInquiries(brief.inquiries));
  if (brief.changes) lines.push(...renderBriefChanges(brief.changes));

  lines.push('下一步：');
  lines.push(`  主要：${brief.next.primary ?? '（无）'}`);
  lines.push('  允许：');
  if (brief.next.allowed.length === 0) lines.push('    （无）');
  for (const action of brief.next.allowed) lines.push(`    + ${action.id}：${action.reason}`);
  lines.push('  禁止：');
  if (brief.next.forbidden.length === 0) lines.push('    （无）');
  for (const action of brief.next.forbidden) lines.push(`    - ${action.id}：${action.reason}`);
  lines.push('');
  lines.push(`revision：${brief.revision}（生成于 ${brief.generatedAt}）`);
  return lines.join('\n');
}

/** 收工上下文的人读分节；--json 时才输出完整协议。 */
function renderCaptureContext(context: CaptureContext): string {
  const lines: string[] = [];
  lines.push(`收工上下文：${context.item.name}  (id=${context.item.id})`);
  lines.push(
    `  类型：${context.item.type}  状态：${context.item.status}  进度：${formatPercent(context.progress.value)}  验收：${context.acceptance.accepted ? '通过' : '未通过'}  叶子：${context.item.isLeaf ? '是' : '否'}`,
  );
  if (context.item.goal) lines.push(`  目标说明：${context.item.goal}`);
  lines.push(
    `  所属版本：${context.version === null ? '（无）' : `${context.version.name} (${context.version.id})`}`,
  );
  if (context.version !== null) {
    lines.push(`    承诺：${context.version.promise || '（空）'}`);
    lines.push(`    预期：${context.version.expectation ?? '（未设置）'}`);
  }
  lines.push('');

  lines.push(`验收条件：${context.acceptance.criteria.length} 条`);
  if (context.acceptance.criteria.length === 0) lines.push('  （无）');
  for (const criterion of context.acceptance.criteria) {
    const mark = criterion.status === 'met' ? '✓' : criterion.status === 'unmet' ? '✗' : '?';
    lines.push(
      `  ${mark} ${criterion.description}${criterion.required ? '（必要）' : '（可选）'}  id=${criterion.id}`,
    );
  }
  for (const reason of context.acceptance.reasons) lines.push(`  - ${reason}`);
  lines.push('');

  lines.push(
    `窗口：revision ${context.window.sinceRevision} 之后（当前 ${context.window.currentRevision}）`,
  );
  lines.push(
    `  改动：${context.window.changes.entries.length}/${context.window.changes.total}${context.window.changes.truncated ? '（已截断）' : ''}`,
  );
  for (const change of context.window.changes.entries) {
    lines.push(`    · ${change.commit} ${change.summary}`);
  }
  lines.push(
    `  回合：${context.window.turns.entries.length}/${context.window.turns.total}${context.window.turns.truncated ? '（已截断）' : ''}`,
  );
  for (const turn of context.window.turns.entries) {
    lines.push(
      `    · r${turn.revision} ${turn.workPlanId}  裁决 ${turn.verdict}  回流 ${turn.handoff}`,
    );
  }

  lines.push(`最近推进记录：${context.records.length} 条`);
  for (const record of context.records) lines.push(`  · [${record.kind}] ${record.content}`);
  lines.push(
    `有效记忆：${context.memory.entries.length}/${context.memory.total}${context.memory.truncated ? '（已截断）' : ''}`,
  );
  for (const entry of context.memory.entries) lines.push(`  · [${entry.kind}] ${entry.text}`);
  lines.push(
    `未答问询：${context.inquiries.entries.length}/${context.inquiries.total}${context.inquiries.truncated ? '（已截断）' : ''}`,
  );
  for (const inquiry of context.inquiries.entries) {
    lines.push(`  ? ${inquiry.question}${inquiry.blocking ? '（阻塞）' : ''}  id=${inquiry.id}`);
  }
  lines.push('');

  lines.push(
    `启发式提示（${context.hints.length}，启发式、不是结论、不阻断提案）：`,
  );
  if (context.hints.length === 0) lines.push('  （无）');
  for (const hint of context.hints) {
    lines.push(`  - [启发式/${hint.severity}] ${hint.code}：${hint.message}`);
    if (hint.refs.length > 0) lines.push(`      refs：${hint.refs.join(', ')}`);
    lines.push(`      关闭：${hint.closeHint}`);
  }
  lines.push('');
  lines.push('草案约定：');
  for (const rule of context.rules) lines.push(`  - ${rule}`);
  lines.push('');
  lines.push(`revision：${context.baseRevision}（生成于 ${context.generatedAt}）`);
  return lines.join('\n');
}

function formatPercent(value: number | null): string {
  return value === null ? '未知' : `${Math.round(value * 100)}%`;
}

/** 决策上下文分节：关联目标 / 版本预期修订 / 最近推进记录 / 已确认 Q&A。 */
function renderBriefContext(context: BriefContext): string[] {
  const lines: string[] = ['上下文：'];
  lines.push(`  所属版本：${context.versionId ?? '（无）'}`);

  lines.push(`  关联目标：${context.goals.length} 个`);
  if (context.goals.length === 0) lines.push('    （无）');
  for (const goal of context.goals) {
    lines.push(
      `    · ${goal.name} (${goal.id}) [${goal.status}] 估算：${formatPercent(goal.estimatedProgress)}`,
    );
    if (goal.content) lines.push(`      内容：${goal.content}`);
  }

  lines.push('  版本预期修订：');
  if (context.expectation === null) {
    lines.push('    （无）');
  } else {
    lines.push(`    当前：${context.expectation.current}`);
    if (context.expectation.history.length === 0) lines.push('    历史：（无）');
    for (const entry of context.expectation.history) {
      lines.push(
        `    - ${entry.text}  (${entry.changedAt})${entry.reason ? `  原因：${entry.reason}` : ''}`,
      );
    }
  }

  lines.push(`  最近推进记录：${context.recentRecords.length} 条`);
  if (context.recentRecords.length === 0) lines.push('    （无）');
  for (const record of context.recentRecords) {
    lines.push(`    - [${record.kind}] ${record.content}  (${record.createdAt})`);
    if (record.outcome) lines.push(`      结果：${record.outcome}`);
    if (record.cognition) lines.push(`      认知：${record.cognition}`);
    if (record.decisions) lines.push(`      决策：${record.decisions}`);
  }

  lines.push(`  已确认 Q&A：${context.confirmedQa.length} 条`);
  if (context.confirmedQa.length === 0) lines.push('    （无）');
  for (const entry of context.confirmedQa) {
    lines.push(`    - Q：${entry.question}`);
    lines.push(`      A：${entry.answer}`);
    if (entry.relatedRef) lines.push(`      关联：${entry.relatedRef}`);
  }

  const thread = context.thread;
  lines.push('  线程：');
  if (thread.previousRound === null) {
    lines.push('    上一回合：（无）');
  } else {
    const round = thread.previousRound;
    lines.push(
      `    上一回合：revision ${round.revision} · 裁决 ${round.verdict} · 回流 ${round.handoff === 'applied' ? '已处理' : '待处理'}`,
    );
    lines.push(`      变更集：${round.workPlanId}`);
    lines.push(`      回流：${round.handoffPlanId}`);
  }
  lines.push(
    `    待处理回流：${thread.pendingHandoffs.length === 0 ? '（无）' : thread.pendingHandoffs.join('、')}`,
  );
  lines.push(
    `    未决：${thread.pending.count} 条${
      thread.pending.count === 0 ? '' : `（${thread.pending.ids.join('、')}）`
    }`,
  );

  lines.push('');
  return lines;
}

/** 开工包记忆分节：只列有效结论，带来源与状态；空态显式说明。 */
function renderBriefMemory(memory: BriefMemory): string[] {
  const lines: string[] = [
    `有效记忆：${memory.entries.length} 条（范围 ${memory.versionId ?? '全部'}，共 ${memory.total} 条${
      memory.truncated ? '，已截断' : ''
    }）`,
  ];
  if (memory.entries.length === 0) {
    lines.push('  （无）');
  }
  for (const entry of memory.entries) {
    lines.push(`  - [${MEMORY_KIND_LABEL[entry.kind]}] ${entry.text}`);
    lines.push(
      `      来源：${entry.source.type} ${entry.source.id} · revision ${entry.source.revision}` +
        (entry.source.time === null ? '' : ` · ${entry.source.time}`),
    );
    lines.push(
      `      状态：${entry.status} · 范围：${entry.scope ?? '（未知）'}` +
        (entry.scopeId === null ? '' : `/${entry.scopeId}`),
    );
  }
  lines.push('');
  return lines;
}

/** 未答问询分节：只列 open，blocking 在前；空态显式说明。 */
function renderBriefInquiries(inquiries: BriefInquiries): string[] {
  const lines: string[] = [
    `未答问询：${inquiries.entries.length} 条（共 ${inquiries.total} 条${
      inquiries.truncated ? '，已截断' : ''
    }）`,
  ];
  if (inquiries.entries.length === 0) {
    lines.push('  （无）');
  }
  for (const entry of inquiries.entries) {
    const marks = [
      entry.blocking ? 'blocking' : null,
      entry.staleScope ? '范围已失效' : null,
    ].filter((mark): mark is string => mark !== null);
    const scope =
      entry.scope === 'project'
        ? `项目 ${entry.scopeName ?? '（无法解析）'}`
        : `${entry.scope} ${entry.scopeName ?? '（无法解析）'}（${entry.scopeId ?? '?'}）`;
    lines.push(
      `  - ${entry.id}${marks.length === 0 ? '' : ` [${marks.join(' · ')}]`} ${entry.question}`,
    );
    lines.push(
      `      范围：${scope} · 提出：${entry.askedBy} · revision ${entry.askedRevision} · ${entry.askedAt}`,
    );
    if (entry.options.length > 0) {
      lines.push(
        `      选项：${entry.options
          .map(
            (option, index) =>
              `${index}) ${option.label}${entry.recommendationIndex === index ? '（建议）' : ''}`,
          )
          .join('；')}`,
      );
    }
  }
  lines.push('');
  return lines;
}

/** 变更对照分节：按 planId 聚合，没有相关事件时明确写「无变更」。 */
function renderBriefChanges(changes: BriefChanges): string[] {
  const lines: string[] = [];
  const range =
    changes.startRevision === null
      ? '（无事件）'
      : `${changes.startRevision}–${changes.endRevision}`;
  lines.push(
    `变更对照（自 revision ${changes.sinceRevision} 起，不含起点；当前 ${changes.currentRevision}）：`,
  );
  if (changes.plans.length === 0) {
    lines.push('  无变更');
    lines.push('');
    return lines;
  }
  lines.push(`  事件 ${changes.events} 个  revision ${range}`);
  lines.push(`  类型：${changes.types.join(', ')}`);
  for (const plan of changes.plans) {
    lines.push(
      `  - ${plan.planId}${plan.reason ? `（${plan.reason}）` : ''}：事件 ${plan.events}，revision ${plan.startRevision}–${plan.endRevision}`,
    );
    lines.push(`      类型：${plan.types.join(', ')}`);
  }
  lines.push('');
  return lines;
}

/** 回合契约分节：最新记录 + 条件现状 + 契约之后的改动；只读，不判断是否遵守。 */
function renderWorkContract(contract: WorkContract): string[] {
  const lines: string[] = [];
  if (contract.latest === null) {
    lines.push('回合契约：未记录');
    lines.push(
      '  记录：rdhub work contract <事项> --criterion <id> --intent <文本> --stop <文本> --reason <原因>',
    );
    return lines;
  }
  const latest = contract.latest;
  lines.push(`回合契约：${latest.contractId} · revision ${latest.revision}（${latest.recordedAt}）`);
  lines.push(`  意图：${latest.intent}`);
  lines.push(`  停止条件：${latest.stopConditions.length} 条`);
  for (const stop of latest.stopConditions) lines.push(`    - ${stop}`);
  if (latest.assumptions.length === 0) {
    lines.push('  假设：（无）');
  } else {
    lines.push(`  假设：${latest.assumptions.length} 条`);
    for (const assumption of latest.assumptions) lines.push(`    - ${assumption}`);
  }
  lines.push(`  原因：${latest.reason}`);
  lines.push(`  条件现状：${contract.criteria.length} 条`);
  if (contract.criteria.length === 0) lines.push('    （无）');
  for (const criterion of contract.criteria) {
    const mark = criterion.status === 'met' ? '✓' : criterion.status === 'unmet' ? '✗' : '?';
    const check =
      criterion.latestCheck === null
        ? '无检查'
        : criterion.latestCheck === 'pass'
          ? '检查通过'
          : criterion.latestCheck === 'fail'
            ? '检查未通过'
            : '检查过期';
    lines.push(
      `    ${mark} ${criterion.description}（${criterion.required ? '必要' : '可选'}）  id=${criterion.id}  证据 ${criterion.evidenceCount}  ${check}`,
    );
  }
  lines.push(`  自契约以来改动：${contract.changesSince.count} 条`);
  for (const change of contract.changesSince.recent) {
    lines.push(
      `    - revision ${change.revision} · ${change.commit.slice(0, 7)} · ${change.summary}`,
    );
  }
  return lines;
}

/** 租约台账分节：固定状态排序与计数；只读，不把租约当成门禁。 */
function renderWorkLeases(leases: WorkLeaseProjection, state: ProjectState): string[] {
  const lines: string[] = [];
  lines.push(
    `租约台账（${leases.schemaVersion}）· revision ${leases.revision} · now ${leases.now}`,
  );
  const counts = leases.counts;
  lines.push(
    `  合计 ${counts.total} 条：active ${counts.active} / expired ${counts.expired} / released ${counts.released} / superseded ${counts.superseded} / item_closed ${counts.item_closed}`,
  );
  if (leases.truncated) lines.push(`  已截断：只显示前 ${leases.limit} 条`);
  if (leases.leases.length === 0) {
    lines.push('  （无租约）');
    return lines;
  }
  for (const lease of leases.leases) {
    const name = state.items[lease.nodeId]?.name ?? '（事项不存在）';
    lines.push(`  - [${lease.status}] ${lease.leaseId} · ${name}（${lease.nodeId}）`);
    lines.push(`      持有人：${lease.actorId}（${lease.actorType}） · 会话：${lease.session}`);
    lines.push(
      `      过期：${lease.expiresAt} · 基线：revision ${lease.baseRevision} · 认领于 revision ${lease.projectRevision}（${lease.claimedAt}）`,
    );
    if (lease.fromLeaseId !== null) lines.push(`      接替：${lease.fromLeaseId}`);
    if (lease.reason !== null) lines.push(`      原因：${lease.reason}`);
    if (lease.release !== null) {
      lines.push(
        `      交还：${lease.release.reason}${lease.release.forced ? '（强制）' : ''} · ${lease.release.actorId}（${lease.release.actorType}） · revision ${lease.release.projectRevision}（${lease.release.releasedAt}）`,
      );
    }
  }
  return lines;
}

/** 回合对账分节：固定 code 顺序、来源实体与关闭提示；只读，不重判规则。 */
function renderWorkReconcile(reconcile: WorkReconcile): string[] {
  const lines: string[] = [];
  lines.push(
    `回合对账（${reconcile.schemaVersion}）：blocking ${reconcile.counts.blocking} · warning ${reconcile.counts.warning} · info ${reconcile.counts.info} · ready ${
      reconcile.ready ? '是' : '否'
    }`,
  );
  if (reconcile.deviations.length === 0) {
    lines.push('  （无偏差）');
    return lines;
  }
  for (const deviation of reconcile.deviations) {
    lines.push(
      `  - [${deviation.severity}${deviation.acknowledged ? ' · 已确认' : ''}] ${deviation.code} · entity=${deviation.entityId} · ${deviation.message}`,
    );
    if (deviation.acknowledged) {
      lines.push(`      已确认：${deviation.ackReason ?? '（无理由）'}`);
      lines.push(
        `      确认信息：操作者 ${deviation.ackActorId ?? '（未知）'} · ${deviation.ackRecordedAt ?? '（未知时间）'} · revision ${deviation.ackRevision ?? '未知'}`,
      );
    }
    lines.push(`      关闭：${deviation.closeHint}`);
  }
  return lines;
}

/** 工作回合的人读分节；--json 时才输出完整协议。 */
function renderWorkEpisode(episode: WorkEpisode, workContract: WorkContract): string {
  const lines: string[] = [];
  const contract = episode.contract;
  const required = contract.criteria.filter((criterion) => criterion.required).length;

  lines.push(`工作：${episode.target.name}  (id=${episode.target.id})`);
  lines.push(
    `  类型：${episode.target.type}  状态：${episode.outcome.status}  ready：${episode.outcome.ready ? '是' : '否'}`,
  );
  lines.push(
    `  进度：${formatPercent(episode.outcome.progress)}  所属版本：${episode.outcome.versionId ?? '（无）'}`,
  );
  lines.push('');

  lines.push('契约摘要：');
  lines.push(
    `  验收条件 ${contract.criteria.length} 条（必要 ${required}）  证据 ${contract.evidence.length} 条  缺口 ${contract.gaps.length} 条`,
  );
  lines.push(`  验收结果：${contract.acceptance.accepted ? '通过' : '未通过'}`);
  for (const reason of contract.acceptance.reasons) lines.push(`    - ${reason}`);
  lines.push(`  依赖阻塞：${contract.dependencies.blocked ? '是' : '否'}`);
  lines.push(`  下一步：${contract.next.primary ?? '（无）'}`);
  lines.push('');

  if (episode.changes === null) {
    lines.push('变更对照：（未提供 --since）');
    lines.push('');
  } else {
    lines.push(...renderBriefChanges(episode.changes));
  }

  lines.push(`推进记录（区间内 ${episode.records.length} 条）：`);
  if (episode.records.length === 0) lines.push('  （无）');
  for (const record of episode.records) {
    lines.push(`  - [${record.kind}] ${record.content}  (${record.createdAt})`);
    if (record.outcome) lines.push(`      结果：${record.outcome}`);
    if (record.cognition) lines.push(`      认知：${record.cognition}`);
    if (record.decisions) lines.push(`      决策：${record.decisions}`);
  }
  lines.push('');

  lines.push(`证据（区间内 ${episode.evidence.length} 条）：`);
  if (episode.evidence.length === 0) lines.push('  （无）');
  for (const evidence of episode.evidence) {
    lines.push(
      `  · ${evidence.uri}${evidence.description ? ` · ${evidence.description}` : ''}  (${evidence.createdAt})`,
    );
  }
  lines.push('');

  lines.push('当前结论：');
  lines.push(
    `  状态：${episode.outcome.status}  验收：${episode.outcome.acceptance.accepted ? '通过' : '未通过'}  进度：${formatPercent(episode.outcome.progress)}`,
  );
  lines.push(`  裁决：${episode.verdict.id} · ${episode.verdict.reason}`);
  lines.push('');

  const thread = episode.thread;
  lines.push('线程摘要：');
  if (thread.previousRound === null) {
    lines.push('  上一回合：（无）');
  } else {
    const round = thread.previousRound;
    lines.push(
      `  上一回合：revision ${round.revision} · 裁决 ${round.verdict} · 回流 ${round.handoff === 'applied' ? '已处理' : '待处理'}`,
    );
    lines.push(`    变更集：${round.workPlanId}`);
    lines.push(`    回流：${round.handoffPlanId}`);
  }
  lines.push(
    `  待处理回流：${thread.pendingHandoffs.length === 0 ? '（无）' : thread.pendingHandoffs.join('、')}`,
  );
  lines.push(
    `  未决：${thread.pending.count} 条${
      thread.pending.count === 0 ? '' : `（${thread.pending.ids.join('、')}）`
    }`,
  );
  lines.push('');

  const review = episode.outcome.review;
  const stale = new Set(review.stale);
  const missing = new Set(review.missingEvidence);
  const checkFailed = new Set(review.checkFailed);
  const checkStale = new Set(review.checkStale);
  const checkById = new Map(review.checks.map((check) => [check.criterionId, check]));
  lines.push('验收审查：');
  lines.push(`  现在可完成：${review.readyToComplete ? '是' : '否'}`);
  if (review.blockingReasons.length === 0) lines.push('  阻塞原因：（无）');
  for (const reason of review.blockingReasons) lines.push(`  - ${reason}`);
  lines.push(`  证据过期的条件：${review.stale.length === 0 ? '（无）' : review.stale.join(', ')}`);
  lines.push(
    `  缺少证据的必要条件：${review.missingEvidence.length === 0 ? '（无）' : review.missingEvidence.join(', ')}`,
  );
  const checked = review.checks.filter((check) => check.outcome !== 'none');
  if (checked.length > 0) {
    const count = (outcome: (typeof checked)[number]['outcome']): number =>
      checked.filter((check) => check.outcome === outcome).length;
    lines.push(
      `  检查结论：通过 ${count('pass')}  未通过 ${count('fail')}  过期 ${count('stale')}`,
    );
  }
  if (review.checkFailed.length > 0) {
    lines.push(`  检查未通过的条件：${review.checkFailed.join(', ')}`);
  }
  if (review.checkStale.length > 0) {
    lines.push(`  检查过期的条件：${review.checkStale.join(', ')}`);
  }
  if (review.criteria.length === 0) lines.push('  （无验收条件）');
  for (const criterion of review.criteria) {
    const mark = criterion.status === 'met' ? '✓' : criterion.status === 'unmet' ? '✗' : '?';
    const check = checkById.get(criterion.id);
    const flags = [
      criterion.required ? '必要' : '可选',
      ...(stale.has(criterion.id) ? ['证据过期'] : []),
      ...(missing.has(criterion.id) ? ['缺证据'] : []),
      ...(checkFailed.has(criterion.id) ? ['检查未通过'] : []),
      ...(checkStale.has(criterion.id) ? ['检查过期'] : []),
    ];
    lines.push(
      `  ${mark} ${criterion.description}（${flags.join(' / ')}）  id=${criterion.id}`,
    );
    for (const evidence of criterion.evidence) {
      const expired = stale.has(criterion.id) ? '  [早于时效锚点]' : '';
      lines.push(
        `      证据：${evidence.uri}${evidence.description ? ` · ${evidence.description}` : ''}  (${evidence.createdAt})${expired}`,
      );
    }
    if (check !== undefined && check.outcome !== 'none') {
      const conclusion =
        check.outcome === 'pass' ? '通过' : check.outcome === 'fail' ? '未通过' : '已过期';
      const details = [
        `退出码 ${check.exitCode}`,
        ...(check.timedOut ? ['超时'] : []),
        ...(check.durationMs === null ? [] : [`耗时 ${check.durationMs}ms`]),
        ...(check.revision === null ? [] : [`revision ${check.revision}`]),
        ...(check.occurredAt === null ? [] : [check.occurredAt]),
      ].join('，');
      lines.push(`      检查：${conclusion}（${details}）`);
      if (check.command !== null) {
        lines.push(
          `      重跑：rdhub check ${episode.target.name} --criterion ${criterion.id} -- ${check.command}`,
        );
      }
    }
  }
  lines.push('');

  lines.push(...renderWorkContract(workContract));
  lines.push('');

  lines.push(...renderWorkReconcile(episode.reconcile));
  lines.push('');

  lines.push(`待决问题：${episode.openQuestions.length} 条`);
  if (episode.openQuestions.length === 0) lines.push('  （无）');
  for (const entry of episode.openQuestions) {
    lines.push(`  ? [${entry.source}] ${entry.question}  (entity=${entry.entityId})`);
  }
  lines.push('');
  lines.push(`revision：${episode.revision}（生成于 ${episode.generatedAt}）`);
  return lines.join('\n');
}

/**
 * 作业单的人读分节：只做摘要与合同提示；--json 时才输出完整 assignment/v1。
 * 不在这里重判验收或验证状态，全部来自核心投影。
 */
function renderWorkAssignment(assignment: WorkAssignment): string {
  const lines: string[] = [];
  lines.push(`作业单：${assignment.target.name}  (id=${assignment.target.id})`);
  lines.push(
    `  类型：${assignment.target.type}  状态：${assignment.target.status}  进度：${formatPercent(
      assignment.target.progress,
    )}  所属版本：${assignment.target.versionId ?? '（无）'}`,
  );
  if (assignment.target.goal) lines.push(`  目标说明：${assignment.target.goal}`);
  lines.push('');

  // 回合分节：只展示 round/v1 切片；没有回合数据时整节省略。
  if (assignment.round !== undefined) {
    const round = assignment.round;
    lines.push(
      `回合：当前 ${
        round.open === null ? '（无）' : `${round.open.roundId} · 意图：${round.open.intent}`
      } · 上一回合 ${round.previous === null ? '（无）' : round.previous.roundId} · 已关闭 ${round.closedTotal} 个`,
    );
    if (round.previous !== null && round.previous.close !== null) {
      lines.push(
        `  上一回合摘要：${round.previous.close.summary}（r${round.previous.close.closedRevision} · ${round.previous.close.closedAt}）`,
      );
      lines.push(`  关闭原因：${round.previous.close.reason}`);
    }
    lines.push(
      `  遗留未决问题：${round.unresolved.openQuestions.entries.length}/${round.unresolved.openQuestions.total}${
        round.unresolved.openQuestions.truncated ? '（已截断）' : ''
      }  未确认 blocking 偏差：${round.unresolved.blocking.entries.length}/${round.unresolved.blocking.total}${
        round.unresolved.blocking.truncated ? '（已截断）' : ''
      }`,
    );
    for (const question of round.unresolved.openQuestions.entries) {
      lines.push(`    ? [${question.source}] ${question.question}（entity=${question.entityId}）`);
    }
    for (const deviation of round.unresolved.blocking.entries) {
      lines.push(`    ! [${deviation.code}] ${deviation.message}（entity=${deviation.entityId}）`);
    }
    lines.push('');
  }

  const brief = assignment.brief;
  lines.push(`验收：${brief.acceptance.accepted ? '通过' : '未通过'}`);
  for (const reason of brief.acceptance.reasons) lines.push(`  - ${reason}`);
  lines.push(
    `  条件：${brief.criteria.entries.length}/${brief.criteria.total}${
      brief.criteria.truncated ? '（已截断）' : ''
    }`,
  );
  for (const criterion of brief.criteria.entries) {
    const mark = criterion.status === 'met' ? '✓' : criterion.status === 'unmet' ? '✗' : '?';
    lines.push(
      `    ${mark} ${criterion.description}${criterion.required ? '（必要）' : '（可选）'}  id=${criterion.id}`,
    );
  }
  lines.push(
    `  缺口：${brief.gaps.entries.length}/${brief.gaps.total}${
      brief.gaps.truncated ? '（已截断）' : ''
    }`,
  );
  for (const gap of brief.gaps.entries) {
    lines.push(`    - [${gap.severity}] ${gap.code}：${gap.message}`);
  }
  lines.push(
    `  依赖阻塞：${brief.dependencies.blocked ? '是' : '否'}  下一步：${brief.next.primary ?? '（无）'}`,
  );
  lines.push('');

  const work = assignment.work;
  lines.push(`裁决：${work.verdict} · ${work.verdictReason}`);
  lines.push(`  现在可完成：${work.readyToComplete ? '是' : '否'}`);
  for (const reason of work.blockingReasons.entries) lines.push(`    阻断：${reason}`);
  for (const warning of work.reviewWarnings) {
    lines.push(`    提醒 [${warning.code}]：${warning.message}`);
  }
  const checks = work.checks.entries.filter((check) => check.outcome !== 'none');
  if (checks.length > 0) {
    lines.push('  检查：');
    for (const check of checks) {
      lines.push(
        `    - ${check.criterionId}：${check.outcome}${
          check.exitCode === null ? '' : `（退出码 ${check.exitCode}）`
        }`,
      );
    }
  }
  lines.push(`  待决问题：${work.openQuestions.entries.length}/${work.openQuestions.total}`);
  for (const question of work.openQuestions.entries) {
    lines.push(`    ? [${question.source}] ${question.question}`);
  }
  lines.push(
    `  推进记录：${work.records.entries.length}/${work.records.total}  证据：${work.evidence.entries.length}/${work.evidence.total}`,
  );
  lines.push('');

  const verification = assignment.verification;
  lines.push(
    `验证台账：${verification.criteria.entries.length}/${verification.criteria.total}${
      verification.criteria.truncated ? '（已截断）' : ''
    }`,
  );
  if (verification.criteria.entries.length === 0) lines.push('  （无验收条件）');
  for (const criterion of verification.criteria.entries) {
    lines.push(
      `  - ${criterion.description ?? criterion.criterionId}（${criterion.criterionId}）：${criterion.status}`,
    );
    if (criterion.latest !== null) {
      lines.push(
        `      最新：${criterion.latest.method}/${criterion.latest.outcome}${
          criterion.latest.stale ? '（已过期）' : ''
        } · ${criterion.latest.recordedAt}`,
      );
    }
  }
  if (verification.hints.entries.length > 0) {
    lines.push('  提示：');
    for (const hint of verification.hints.entries) {
      lines.push(`    - ${hint.code}：${hint.message}`);
    }
  }
  lines.push('');

  if (assignment.capture.hints.entries.length > 0) {
    lines.push('收工提示：');
    for (const hint of assignment.capture.hints.entries) {
      lines.push(`  - [${hint.severity}] ${hint.code}：${hint.message}`);
    }
    lines.push('');
  }

  // 授权分节：只展示 delegation-policy/v1 投影的切片，不在这里重算预算。
  const delegation = assignment.delegation;
  lines.push(
    `授权：${delegation.grants.length > 0 ? delegation.grants.join('、') : '无'}${
      delegation.revoked ? '（已撤销）' : ''
    }  预算：${
      delegation.budget === null
        ? '（无策略）'
        : `${delegation.budget.used}/${delegation.budget.max}（剩余 ${delegation.budget.remaining}）`
    }`,
  );
  lines.push(`  ${delegation.summary}`);
  for (const view of delegation.grantViews.entries) {
    lines.push(
      `  - ${view.code}${view.granted ? '' : '（未授权）'}：${view.commands.join('、')}`,
    );
  }
  if (delegation.grantViews.truncated) {
    lines.push(
      `  … 其余 ${delegation.grantViews.total - delegation.grantViews.entries.length} 项已截断`,
    );
  }
  lines.push('');

  const submission = assignment.submission;
  lines.push(
    `提交合同 ${submission.schemaVersion}（事项 ${submission.item}，基线 revision ${submission.baseRevision}）：`,
  );
  lines.push(
    `  上限：操作 ${submission.limits.operations} 条  文本 ${submission.limits.text} 字  证据 ${submission.limits.evidence} 条`,
  );
  for (const operation of submission.operations) {
    lines.push(
      `  - ${operation.type} → ${operation.command}  必填：${operation.required.join(
        ', ',
      )}${operation.optional.length === 0 ? '' : `  可选：${operation.optional.join(', ')}`}`,
    );
  }
  lines.push('  模板（result.json）：');
  for (const line of JSON.stringify(submission.template, null, 2).split('\n')) {
    lines.push(`    ${line}`);
  }
  lines.push('  步骤：');
  submission.steps.forEach((step, index) => lines.push(`    ${index + 1}. ${step}`));
  lines.push('');
  lines.push(`revision：${assignment.revision}（生成于 ${assignment.generatedAt}）`);
  return lines.join('\n');
}

function formatThreadValue(value: unknown): string {
  if (value === null || value === undefined) return '（无）';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * 工作线程的审查分节：最新结论、过期状态、逐条条件发现与历史。
 * 不在这里重判过期或重排历史，全部来自核心 thread/v1。
 */
function renderThreadReview(review: WorkThread['review']): string[] {
  const lines: string[] = [];
  const latest = review.latest;
  if (latest === null) {
    lines.push('审查：尚无结论');
    return lines;
  }
  lines.push(
    `审查：最新 ${latest.verdict ?? '未知'} · revision ${latest.projectRevision}（审查于 ${
      latest.reviewedRevision ?? '未知'
    }） · ${latest.recordedAt}`,
  );
  lines.push(`  原因：${latest.reason ?? '（无原因）'}`);
  lines.push(
    `  状态：${review.expired ? '已过期（审查后契约变更，请重新审查）' : '有效'}${
      latest.expiredBy === null
        ? ''
        : ` · 过期于 ${latest.expiredBy.type} revision ${latest.expiredBy.revision}`
    }`,
  );
  if (latest.roundRevision !== null) {
    lines.push(`  归属回合：revision ${latest.roundRevision}`);
  }
  if (review.findings.length === 0) {
    lines.push('  条件发现：（无）');
  } else {
    lines.push('  条件发现：');
    for (const finding of review.findings) {
      const label =
        finding.description === null
          ? `未知条件（${finding.criterionId}）`
          : `${finding.description}（${finding.criterionId}）`;
      lines.push(
        `    - ${finding.status} · ${label}${finding.note.length === 0 ? '' : ` · ${finding.note}`}`,
      );
    }
  }
  lines.push(`  历史：${review.history.length} 条（最新在前）`);
  for (const entry of review.history) {
    lines.push(
      `    - ${entry.verdict ?? '未知'} · revision ${entry.projectRevision} · ${
        entry.expired ? '已过期' : '有效'
      }${entry.roundRevision === null ? '' : ` · 回合 ${entry.roundRevision}`}`,
    );
  }
  return lines;
}

/**
 * 工作线程的人读分节：历史回合 + 当前未决。
 * 不在这里重算裁决或回流状态，全部来自核心 thread/v1。
 */
function renderThread(thread: WorkThread): string {
  const lines: string[] = [];
  lines.push(`线程：${thread.target.name}  (id=${thread.target.id})`);
  lines.push(
    `  类型：${thread.target.type}  状态：${thread.target.status}  进度：${formatPercent(thread.progress)}`,
  );
  lines.push('');
  lines.push(...renderThreadReview(thread.review));
  lines.push('');

  lines.push(`回合：${thread.rounds.length} 个（revision 倒序）`);
  if (thread.rounds.length === 0) {
    lines.push('  （无回合：还没有 work:<事项>:<revision> 变更集）');
  }
  for (const round of thread.rounds) {
    lines.push(
      `  - revision ${round.revision} · 裁决 ${round.verdict} · 回流 ${
        round.handoff === 'applied' ? '已应用' : '待处理'
      }`,
    );
    lines.push(`      变更集：${round.workPlanId}`);
    lines.push(`      回流：${round.handoffPlanId}`);
    lines.push(
      `      命令：${round.commandTypes.length === 0 ? '（无）' : round.commandTypes.join('、')}`,
    );
    const outputs = round.outputs;
    lines.push(
      `      产出：记录 ${outputs.recordIds.length} 条、证据 ${outputs.evidenceIds.length} 条、目标变更 ${outputs.goalChanges.length} 处、新建风险 ${outputs.newRiskIds.length} 个`,
    );
    for (const recordId of outputs.recordIds) lines.push(`      · 记录 ${recordId}`);
    for (const evidenceId of outputs.evidenceIds) lines.push(`      · 证据 ${evidenceId}`);
    for (const change of outputs.goalChanges) {
      lines.push(
        `      · 目标 ${change.goalId} ${change.field}：${formatThreadValue(change.before)} → ${formatThreadValue(change.after)}`,
      );
    }
    for (const riskId of outputs.newRiskIds) lines.push(`      · 风险 ${riskId}`);
  }
  lines.push('');

  lines.push(`未决：${thread.pending.length} 条`);
  if (thread.pending.length === 0) {
    lines.push('  （无未决：没有未满足条件、缺证据、开放风险、待处理回流或依赖阻塞）');
  }
  for (const entry of thread.pending) {
    lines.push(`  [${entry.source}] ${entry.message}  (entity=${entry.entityId})`);
  }
  lines.push('');
  lines.push(`revision：${thread.revision}（生成于 ${thread.generatedAt}）`);
  return lines.join('\n');
}

/**
 * 回合投影的人读分节：当前开放回合、最近关闭回合、窗口内固定事实计数，
 * 以及租约 / 契约 / 作业单摘要 / 收尾上下文 / 旧项目回填。
 * 不在这里重算事实，全部来自核心 round/v1；每节定长并标注截断。
 */
function renderRound(projection: RoundProjection): string {
  const lines: string[] = [
    `回合：${projection.itemName}（${projection.itemId}）  ${projection.schemaVersion} · revision ${projection.revision}`,
  ];

  const renderOne = (label: string, round: RoundRecord): void => {
    lines.push(
      `${label}：${round.roundId}  自 r${round.openedRevision}（${round.openedAt}）`,
    );
    lines.push(`  意图：${round.intent}`);
    lines.push(`  开启原因：${round.reason}`);
    if (round.close === null) {
      lines.push('  状态：开放中');
    } else {
      lines.push(`  关闭：r${round.close.closedRevision}（${round.close.closedAt}）`);
      lines.push(`  摘要：${round.close.summary}`);
      lines.push(`  关闭原因：${round.close.reason}`);
    }
    lines.push(
      `  窗口：r${round.window.fromRevision} → r${round.window.toRevision}${
        round.window.closed ? '' : '（未固定）'
      }  固定事实 ${round.window.total} 条`,
    );
    for (const fact of round.window.facts) lines.push(`    ${fact.type} ×${fact.count}`);
  };

  const renderSection = <T>(
    label: string,
    section: { entries: T[]; total: number; truncated: boolean },
    line: (entry: T) => string,
  ): void => {
    lines.push(`  ${label}（最多 ${projection.limit} 条）：`);
    if (section.entries.length === 0) {
      lines.push('    无');
    } else {
      for (const entry of section.entries) lines.push(`    ${line(entry)}`);
    }
    if (section.truncated) {
      lines.push(`    （已截断：显示 ${section.entries.length} / 共 ${section.total} 条）`);
    }
  };

  if (projection.open === null) lines.push('当前开放：无');
  else renderOne('当前开放', projection.open);
  if (projection.latestClosed === null) lines.push('最近关闭：无');
  else renderOne('最近关闭', projection.latestClosed);
  lines.push(`已关闭回合：${projection.closedCount}`);

  // 租约：谁在占用、到什么时候。
  lines.push('');
  lines.push('租约（work-lease/v1）：');
  const activeLease = projection.leases.active;
  lines.push(
    activeLease === null
      ? '  有效：无'
      : `  有效：${activeLease.actorId}（${activeLease.actorType}） · 会话 ${activeLease.session} · 过期 ${activeLease.expiresAt}`,
  );
  if (projection.leases.entries.length === 0) {
    lines.push('  台账：无');
  } else {
    lines.push(`  台账（判断时间 ${projection.leases.now}，最多 ${projection.limit} 条）：`);
    for (const lease of projection.leases.entries) {
      lines.push(
        `    - ${lease.leaseId} [${lease.status}] ${lease.actorId}（${lease.actorType}） · 会话 ${lease.session} · 过期 ${lease.expiresAt}`,
      );
    }
    if (projection.leases.truncated) {
      lines.push(
        `    （已截断：显示 ${projection.leases.entries.length} / 共 ${projection.leases.total} 条）`,
      );
    }
  }
  const leaseCounts = projection.leases.counts;
  lines.push(
    `  计数：active ${leaseCounts.active} · expired ${leaseCounts.expired} · released ${leaseCounts.released} · superseded ${leaseCounts.superseded} · item_closed ${leaseCounts.item_closed} · 共 ${leaseCounts.total}`,
  );

  // 契约：意图 + blocking 偏差。
  lines.push('');
  lines.push('契约（work-contract/v1）：');
  const contract = projection.contract;
  if (contract.status === 'none' || contract.intent === null) {
    lines.push('  意图：无（尚未记录回合契约）');
  } else {
    lines.push(`  意图：${contract.intent}`);
    lines.push(
      `  契约：${contract.contractId ?? '（未知）'} · revision ${contract.revision ?? '?'}${
        contract.recordedAt === null ? '' : `（${contract.recordedAt}）`
      }`,
    );
    lines.push(
      `  停止条件：${contract.stopConditions.length === 0 ? '无' : contract.stopConditions.join('、')}`,
    );
    lines.push(
      `  假设：${contract.assumptions.length === 0 ? '无' : contract.assumptions.join('、')}`,
    );
  }
  lines.push(
    `  blocking 偏差（最多 ${projection.limit} 条）：${
      contract.blocking.total === 0
        ? '无'
        : `${contract.blocking.total} 条（${contract.ready ? '均已确认' : '存在未确认'}）`
    }`,
  );
  if (contract.blocking.entries.length > 0) {
    for (const deviation of contract.blocking.entries) {
      lines.push(
        `    - [${deviation.code}] ${deviation.message}${
          deviation.acknowledged ? `（已确认：${deviation.ackReason ?? '无理由'}）` : '（未确认）'
        }`,
      );
    }
    if (contract.blocking.truncated) {
      lines.push(
        `    （已截断：显示 ${contract.blocking.entries.length} / 共 ${contract.blocking.total} 条）`,
      );
    }
  }

  // 作业单摘要 + 未决问题。
  lines.push('');
  const assignment = projection.assignment;
  lines.push(`作业单摘要（assignment/v1 · 裁决 ${assignment.verdict}）：`);
  lines.push(`  理由：${assignment.verdictReason}`);
  lines.push(
    `  可完成：${assignment.readyToComplete ? '是' : '否'} · 条件 ${assignment.criteria} · 缺口 ${assignment.gaps} · 检查 ${assignment.checks} · 提交操作 ${assignment.submissionOperations}`,
  );
  renderSection('阻断原因', assignment.blockingReasons, (reason) => reason);
  renderSection(
    '未决问题',
    assignment.openQuestions,
    (question) => `[${question.source}] ${question.question}（entity=${question.entityId}）`,
  );

  // 收尾上下文：提示与未答问询。
  lines.push('');
  lines.push('收尾上下文（capture-context/v1）：');
  renderSection(
    '提示',
    projection.capture.hints,
    (hint) => `[${hint.severity}] ${hint.code}：${hint.message}`,
  );
  renderSection(
    '未答问询',
    projection.capture.inquiries,
    (entry) => `${entry.blocking ? '[blocking] ' : ''}${entry.question}（${entry.id}）`,
  );

  // 旧项目回填：只在没有 round/v1 回合时出现。
  lines.push('');
  if (!projection.legacy.backfilled) {
    lines.push('历史回填（thread/v1）：无（已有 round/v1 回合或没有历史回合）');
  } else {
    lines.push('历史回填（thread/v1 · 旧项目没有 round/v1 回合）：');
    renderSection(
      '历史回合',
      projection.legacy.rounds,
      (round) =>
        `revision ${round.revision} · 裁决 ${round.verdict} · 回流 ${
          round.handoff === 'applied' ? '已处理' : '待处理'
        } · ${round.workPlanId}`,
    );
  }

  return lines.join('\n');
}

/**
 * 回合开局包的人读分节：回合 id、契约状态、作业单裁决、阻断原因、提交操作数与下一步。
 * 不在这里重算事实，全部来自核心 round-start/v1；每节定长并标注截断。
 */
function renderRoundStart(start: RoundStart): string {
  const lines: string[] = [
    `回合开局：${start.itemName}（${start.itemId}） · revision ${start.revision}`,
  ];
  lines.push(
    `  回合：${start.roundId ?? '（尚未开启）'}${
      start.alreadyOpen ? '（已开放，未写事件）' : '（本次开启）'
    }`,
  );
  if (start.intentMismatch) {
    lines.push('  提示：开放回合的意图与你给的不同；不拒绝、不覆盖，继续沿用原回合。');
  }
  lines.push(
    `  契约（事项级最新，不属于本回合）：${start.contractStatus} · ${
      start.contractId ?? '无'
    }${start.contractReady ? ' · 无未确认 blocking' : ' · 存在未确认 blocking'}`,
  );
  lines.push(`  作业单裁决：${start.verdict} · ${start.verdictReason}`);
  lines.push(
    `  可完成：${start.readyToComplete ? '是' : '否'} · 提交操作 ${start.submissionOperations}`,
  );
  lines.push(`  阻断原因（最多 ${start.limit} 条）：`);
  if (start.blockingReasons.entries.length === 0) {
    lines.push('    无');
  } else {
    for (const reason of start.blockingReasons.entries) lines.push(`    - ${reason}`);
  }
  if (start.blockingReasons.truncated) {
    lines.push(
      `    （已截断：显示 ${start.blockingReasons.entries.length} / 共 ${start.blockingReasons.total} 条）`,
    );
  }
  lines.push('  下一步：');
  for (const command of start.next) lines.push(`    ${command}`);
  return lines.join('\n');
}

/**
 * 版本开工包的人读分节。
 * 100% 只写「数字门槛已达终点」，并显式说明不代表版本完成。
 */
function renderVersionBrief(brief: VersionBrief): string {
  const lines: string[] = [];
  const target = brief.target;

  lines.push(`版本：${target.name}  (id=${target.id})`);
  lines.push(
    `  状态：${target.status}  交付进度：${formatPercent(brief.progress.value)}  验收：${brief.progress.accepted ? '已满足' : '未满足'}`,
  );
  lines.push(`  交付：${target.description || '（未填写）'}`);
  lines.push('');

  lines.push('版本预期：');
  if (brief.expectation === null) {
    lines.push('  （未定义）');
  } else {
    lines.push(`  当前：${brief.expectation.current}`);
    if (brief.expectation.history.length === 0) {
      lines.push('  修订历史：（无）');
    } else {
      lines.push('  修订历史：');
      for (const entry of brief.expectation.history) {
        lines.push(
          `    - ${entry.text}  (${entry.changedAt})${entry.reason ? `  原因：${entry.reason}` : ''}`,
        );
      }
    }
  }
  lines.push('');

  lines.push(
    `版本目标：${brief.goals.length} 个  估算进度：${formatPercent(brief.estimatedProgress)}`,
  );
  lines.push(
    `  数字门槛：${brief.progressComplete ? '已达终点（仅表示可进入语义评估，不代表版本完成）' : '未达终点'}`,
  );
  if (brief.goals.length === 0) lines.push('  （无版本目标）');
  for (const goal of brief.goals) {
    lines.push(
      `  - ${goal.name} (${goal.id}) [${goal.status}] 进度：${formatPercent(goal.progress)}  活跃事项：${goal.activeItemCount}/${goal.itemIds.length}`,
    );
    if (goal.itemIds.length > 0) lines.push(`      事项：${goal.itemIds.join(', ')}`);
  }
  lines.push('');

  lines.push(`可开工事项：${brief.readyItems.length} 个`);
  if (brief.readyItems.length === 0) lines.push('  （无）');
  for (const item of brief.readyItems) {
    lines.push(
      `  + ${item.name} (${item.id}) [${item.status}] 进度：${formatPercent(item.progress)}`,
    );
  }
  lines.push(`被阻塞事项：${brief.blockedItems.length} 个`);
  if (brief.blockedItems.length === 0) lines.push('  （无）');
  for (const item of brief.blockedItems) {
    const blockers = item.blockedBy
      .map(
        (reason) =>
          `${reason.prerequisiteId}${reason.rootCauseName ? `→根因 ${reason.rootCauseName}` : ''}`,
      )
      .join('、');
    lines.push(
      `  - ${item.name} (${item.id}) [${item.status}] 进度：${formatPercent(item.progress)}  阻塞：${blockers}`,
    );
  }
  lines.push('');

  lines.push(`开放风险：${brief.risks.length} 条`);
  if (brief.risks.length === 0) lines.push('  （无）');
  for (const risk of brief.risks) {
    lines.push(
      `  ! ${risk.name} (${risk.id}) [${risk.status}] 严重度：${risk.severity ?? '未分级'}${risk.mitigation ? `  应对：${risk.mitigation}` : ''}`,
    );
    if (risk.relatedItemIds.length > 0) lines.push(`      关联事项：${risk.relatedItemIds.join(', ')}`);
    if (risk.relatedGoalIds.length > 0) lines.push(`      关联目标：${risk.relatedGoalIds.join(', ')}`);
  }
  lines.push('');

  lines.push('评估 notes：');
  if (brief.notes.length === 0) lines.push('  （无）');
  for (const note of brief.notes) lines.push(`  · ${note}`);
  lines.push('');

  lines.push(...renderBriefContext(brief.context));
  lines.push(...renderBriefMemory(brief.memory));
  lines.push(...renderBriefInquiries(brief.inquiries));
  if (brief.changes) lines.push(...renderBriefChanges(brief.changes));

  lines.push('下一步建议：');
  if (brief.nextAdvances.length === 0) lines.push('  （无）');
  for (const suggestion of brief.nextAdvances) {
    lines.push(
      `  [${suggestion.kind}] ${suggestion.reason}${suggestion.nodeId ? ` → ${suggestion.nodeId}` : ''}`,
    );
  }
  lines.push('');
  lines.push(`revision：${brief.revision}（生成于 ${brief.generatedAt}）`);
  return lines.join('\n');
}

/**
 * 版本任务台的人读分节：先给焦点与挂载点，合同分节直接复用版本开工包。
 * 不在这里重算进度、目标或风险，避免任务台变成第二套开工包。
 */
function renderMission(board: MissionBoard): string {
  const lines: string[] = [];
  const focusEntity = board.focus.entityId ? ` · ${board.focus.entityId}` : '';
  lines.push(`任务台：${board.contract.target.name}  (${board.schemaVersion})`);
  lines.push(`  焦点：${board.focus.section}${focusEntity}`);
  lines.push(`  理由：${board.focus.reason}`);
  lines.push(`后续挂载点：${board.mounts.length} 个`);
  if (board.mounts.length === 0) lines.push('  （无）');
  for (const mount of board.mounts) lines.push(`  - ${mount.kind}`);
  lines.push(`最近回合：${board.rounds.length} 个`);
  if (board.rounds.length === 0) lines.push('  （无）');
  for (const round of board.rounds) {
    lines.push(
      `  - ${round.itemName} (${round.itemId}) · revision ${round.revision} · 裁决 ${round.verdict} · 回流 ${round.handoff === 'applied' ? '已应用' : '待处理'}`,
    );
  }
  lines.push('');
  lines.push(renderVersionBrief(board.contract));
  return lines.join('\n');
}

/**
 * 交付审查的人读分节：先给结论与计数，再按固定顺序列出 blocking / warning。
 * 不在这里重算规则：条目全部来自 core 的 delivery/v1 投影。
 */
function renderDelivery(review: DeliveryReview): string {
  const lines: string[] = [];
  lines.push(`交付审查：${review.target.name}  (${review.schemaVersion})`);
  lines.push(
    `  结论：${review.ready ? '可交付' : '不可交付'}  blocking ${review.blocking.length} / warning ${review.warning.length}`,
  );
  lines.push(
    `  状态：${review.target.status}  预期：${review.target.expectation ?? '（未定义）'}  交付进度：${formatPercent(review.target.progress)}`,
  );

  const entries = [...review.blocking, ...review.warning];
  if (entries.length === 0) {
    lines.push('  （空态：没有可审查的交付条目）');
  } else {
    for (const entry of review.blocking) {
      lines.push(`  [blocking] ${entry.code}  ${entry.message}  (entity=${entry.entityId})`);
      lines.push(`      关闭：${entry.closeHint}`);
    }
    for (const entry of review.warning) {
      lines.push(`  [warning] ${entry.code}  ${entry.message}  (entity=${entry.entityId})`);
      lines.push(`      关闭：${entry.closeHint}`);
    }
  }

  lines.push('完成说明：');
  if (review.completion.reasons.length === 0) lines.push('  （无阻塞原因）');
  for (const reason of review.completion.reasons) lines.push(`  - ${reason}`);
  lines.push('');
  lines.push(`revision：${review.revision}（生成于 ${review.generatedAt}）`);
  return lines.join('\n');
}

/** 审查发现的条件名：悬空 id 显示为未知，不抛错。 */
function reviewCriterionLabel(
  criterionId: string,
  descriptionOf: ReadonlyMap<string, string>,
): string {
  const description = descriptionOf.get(criterionId);
  return description === undefined
    ? `未知条件（${criterionId}）`
    : `${description}（${criterionId}）`;
}

/** 发现目标的读时解析表：找不到的 id 显示未知，不伪造。 */
interface ReviewFindingTargets {
  evidenceOf: ReadonlyMap<string, string>;
  changeOf: ReadonlyMap<string, string>;
}

function reviewFindingTargetLines(
  finding: ReviewFinding,
  targets: ReviewFindingTargets | undefined,
): string[] {
  const parts: string[] = [];
  if (finding.evidenceId !== undefined) {
    const uri = targets?.evidenceOf.get(finding.evidenceId);
    parts.push(
      uri === undefined
        ? `未知证据（${finding.evidenceId}）`
        : `证据 ${uri}（${finding.evidenceId}）`,
    );
  }
  if (finding.changeId !== undefined) {
    const commit = targets?.changeOf.get(finding.changeId);
    parts.push(
      commit === undefined
        ? `未知改动（${finding.changeId}）`
        : `改动 ${commit.slice(0, 12)}（${finding.changeId}）`,
    );
  }
  return parts;
}

function renderReviewRecord(
  record: ReviewRecord,
  label: string,
  descriptionOf: ReadonlyMap<string, string>,
  targets?: ReviewFindingTargets,
): string[] {
  const lines: string[] = [];
  lines.push(
    `  ${label}：${record.verdict ?? '未知结论'} · revision ${record.projectRevision}（审查于 ${
      record.reviewedRevision ?? '未知'
    }） · ${record.recordedAt}`,
  );
  lines.push(`    原因：${record.reason ?? '（无原因）'}`);
  for (const finding of record.findings) {
    const details = [
      finding.status,
      ...(finding.kind === undefined || finding.kind === 'other' ? [] : [finding.kind]),
      reviewCriterionLabel(finding.criterionId, descriptionOf),
      ...reviewFindingTargetLines(finding, targets),
      ...(finding.note.length === 0 ? [] : [finding.note]),
    ];
    lines.push(`    - ${details.join(' · ')}`);
  }
  if (record.criteria.length > 0) {
    lines.push(
      `    条件快照：${record.criteria
        .map((entry) => `${reviewCriterionLabel(entry.criterionId, descriptionOf)}=${entry.status}`)
        .join('、')}`,
    );
  }
  return lines;
}

/**
 * 审查包的人读分节：契约 → 条件与证据 → 检查 → 可证伪性 → 未决问题 → 最新结论与历史。
 * 不在这里重算规则：全部来自 core 的 review/v1 投影。
 */
function renderReview(packet: ReviewPacket, state: ProjectState): string {
  const lines: string[] = [];
  const descriptionOf = new Map(
    packet.criteria.map((criterion) => [criterion.id, criterion.description]),
  );
  // 目标读时解析：证据来自完整审查包，改动来自该事项全部改动（不受分节截断影响）。
  const targets: ReviewFindingTargets = {
    evidenceOf: new Map(packet.evidence.map((evidence) => [evidence.id, evidence.uri])),
    changeOf: new Map(
      changesForItem(state, packet.item.id).map((change) => [change.changeId, change.commit]),
    ),
  };

  lines.push(`审查包：${packet.item.name}（${packet.item.id}）  ${packet.schemaVersion}`);
  lines.push(
    `  状态：${packet.item.status}  进度：${formatPercent(
      packet.contract.progress.value,
    )}  可执行：${packet.contract.ready ? '是' : '否'}`,
  );
  lines.push(`  目标：${packet.item.goal || '（未填写）'}`);
  lines.push(`  验收：${packet.contract.acceptance.accepted ? '通过' : '未通过'}`);
  for (const reason of packet.contract.acceptance.reasons) lines.push(`    - ${reason}`);

  lines.push(
    `  验收条件：${packet.criteria.length} 条（必要 ${
      packet.criteria.filter((criterion) => criterion.required).length
    }）`,
  );
  if (packet.criteria.length === 0) lines.push('    （无）');
  for (const criterion of packet.criteria) {
    lines.push(
      `    - [${criterion.status}] ${criterion.description}（${criterion.id}） 证据 ${
        criterion.evidenceIds.length
      } · 检查 ${criterion.check}${criterion.required ? '' : ' · 可选'}`,
    );
  }

  lines.push(`  证据：${packet.evidence.length} 条`);
  for (const evidence of packet.evidence) {
    lines.push(
      `    - ${evidence.uri}（${evidence.id}）${evidence.description ? ` ${evidence.description}` : ''}`,
    );
  }

  const checked = packet.checks.filter((check) => check.outcome !== 'none');
  lines.push(`  检查结论：${checked.length} 条`);
  for (const check of checked) {
    lines.push(
      `    - ${reviewCriterionLabel(check.criterionId, descriptionOf)}：${check.outcome}${
        check.exitCode === null ? '' : `（exit ${check.exitCode}）`
      }${check.command === null ? '' : ` · ${check.command}`}`,
    );
  }

  lines.push('  可证伪性（启发式提示，不是审查结论）：');
  if (packet.falsification.length === 0) lines.push('    （无必要条件）');
  for (const entry of packet.falsification) {
    const evidence =
      entry.evidence.count === 0
        ? '证据 0'
        : `证据 ${entry.evidence.count}${
            entry.evidence.summary === null ? '' : ` · ${entry.evidence.summary}`
          }`;
    const change = entry.latestChangeRevision === null ? '（无）' : `r${entry.latestChangeRevision}`;
    const review =
      entry.latestReviewRevision === null ? '（无）' : `r${entry.latestReviewRevision}`;
    const hints = entry.hints.length === 0 ? '（无）' : `[${entry.hints.join(', ')}]`;
    lines.push(
      `    - ${entry.claim}（${entry.criterionId}） · ${evidence} · 检查 ${entry.check} · 改动 ${change} · 审查 ${review} · 提示 ${hints}`,
    );
  }

  lines.push('  未决问题：');
  if (packet.openQuestions.length === 0) lines.push('    （无）');
  for (const question of packet.openQuestions) {
    lines.push(`    - [${question.code}] ${question.message}`);
  }

  lines.push('  未处置发现（启发式，不是审查结论）：');
  if (packet.openFindings.length === 0) {
    lines.push('    （无）');
  } else {
    lines.push(
      `    共 ${packet.openFindingsTotal} 条${
        packet.openFindingsTruncated ? `，仅显示前 ${packet.openFindings.length} 条` : ''
      }`,
    );
    for (const finding of packet.openFindings) {
      const criterion =
        finding.criterionDescription === null
          ? `未知条件（${finding.criterionId}）`
          : `${finding.criterionDescription}（${finding.criterionId}）`;
      const source = `${finding.reviewId ?? finding.reviewEventId} · r${finding.reviewRevision}`;
      const change =
        finding.latestChangeRevision === null
          ? '发现后改动 0'
          : `发现后改动 ${finding.changesSinceFinding} · 最近 r${finding.latestChangeRevision}`;
      lines.push(
        `    - [${finding.status}${finding.kind === 'other' ? '' : `/${finding.kind}`}] ${criterion} · 来源 ${source} · 年龄 ${finding.ageRevisions} · ${change} · 提示 [${finding.hints.join(', ')}]`,
      );
      if (finding.note.length > 0) lines.push(`        说明：${finding.note}`);
      const targets = [
        ...(finding.evidence === null
          ? []
          : [
              finding.evidence.label === null
                ? `未知证据（${finding.evidence.id}）`
                : `证据 ${finding.evidence.label}（${finding.evidence.id}）`,
            ]),
        ...(finding.change === null
          ? []
          : [
              finding.change.label === null
                ? `未知改动（${finding.change.id}）`
                : `改动 ${finding.change.label.slice(0, 12)}（${finding.change.id}）`,
            ]),
      ];
      if (targets.length > 0) lines.push(`        目标：${targets.join(' · ')}`);
      lines.push(`        findingId：${finding.findingId}`);
    }
  }

  lines.push('');
  if (packet.latest === null) {
    lines.push('最新结论：（未审查）');
  } else {
    lines.push(...renderReviewRecord(packet.latest, '最新结论', descriptionOf, targets));
  }

  const older = packet.history.filter((record) => record.eventId !== packet.latest?.eventId);
  lines.push(
    `历史：${older.length} 条${packet.sinceRevision === undefined ? '' : `（since ${packet.sinceRevision}）`}`,
  );
  for (const record of older) {
    lines.push(...renderReviewRecord(record, '历史', descriptionOf, targets));
  }

  lines.push('');
  lines.push(`revision：${packet.revision}（生成于 ${packet.generatedAt}）`);
  return lines.join('\n');
}

/**
 * 解析 --finding <条件 id|描述>:<pass|fail|blocked|concern>[:<kind>:<说明>]。
 *
 * - 旧格式 <条件>:<status>[:说明] 继续可用，kind 记为 other；
 * - 新格式在 status 之后先给 kind（固定五种），再给说明；
 * - 描述或说明本身可以含冒号：以第一个合法状态段为界切分；status 之后只有一段时
 *   永远是说明（即使恰好是 kind 词），保证旧格式不被误读。
 */
function parseReviewFinding(value: string): {
  ref: string;
  status: ReviewFindingStatus;
  kind: ReviewFindingKind;
  note: string;
} {
  const parts = value.split(':');
  const statusIndex = parts.findIndex(
    (part, index) =>
      index > 0 && (REVIEW_FINDING_STATUSES as readonly string[]).includes(part),
  );
  if (statusIndex < 0) {
    fail(
      `--finding 格式：<条件 id|描述>:<pass|fail|blocked|concern>[:<kind>:<说明>]：${value}`,
    );
  }
  const ref = parts.slice(0, statusIndex).join(':').trim();
  if (ref.length === 0) fail(`--finding 缺少验收条件：${value}`);
  const status = parts[statusIndex] as ReviewFindingStatus;
  const rest = parts.slice(statusIndex + 1);
  const kind =
    rest.length >= 2 && (REVIEW_FINDING_KINDS as readonly string[]).includes(rest[0]!)
      ? (rest[0] as ReviewFindingKind)
      : 'other';
  const note = (kind === 'other' ? rest : rest.slice(1)).join(':').trim();
  return { ref, status, kind, note };
}

/** 条件引用按 id 优先，其次唯一描述；重名时不猜。 */
function resolveCriterionRef(
  criteria: readonly { id: string; description: string }[],
  ref: string,
): string {
  const byId = criteria.find((criterion) => criterion.id === ref);
  if (byId !== undefined) return byId.id;
  const matches = criteria.filter((criterion) => criterion.description === ref);
  if (matches.length === 1) return matches[0]!.id;
  if (matches.length > 1) {
    fail(`有 ${matches.length} 个验收条件描述为「${ref}」，请用条件 id 指定`);
  }
  fail(`验收条件不存在：${ref}`);
}

/** 节点当前验收条件：事项与系统都支持；版本 / 未知节点返回空。 */
function criteriaOfNode(state: ProjectState, nodeId: string) {
  return state.items[nodeId]?.criteria ?? state.systems[nodeId]?.criteria ?? [];
}

/** 见证投影的领域错误转成 CLI 错误，保留错误码。 */
function projectWitnessesOrFail(state: ProjectState, nodeId: string): CriterionWitness[] {
  try {
    return projectWitnesses(state, nodeId);
  } catch (error) {
    return failDomain(error);
  }
}

/** 把 argv 还原成可读的 shell 命令：安全字符原样保留，其余用单引号转义。 */
function shellQuotePart(part: string): string {
  if (part.length > 0 && /^[A-Za-z0-9_@%+=:,./-]+$/.test(part)) return part;
  return `'${part.replace(/'/g, `'\\''`)}'`;
}

/** 交付裁决状态的中文标签；与 core 的 DeliveryShipState 一一对应。 */
const RISK_DISPOSITION_LABEL: Record<RiskDispositionDecision, string> = {
  accept: '接受',
  mitigate: '缓解',
  watch: '观察',
};

const RETRO_DELIVERY_STATE_LABEL: Record<VersionRetro['delivery']['state'], string> = {
  missing: '未裁决',
  hold: '暂缓（hold）',
  stale: '裁决已过期',
  current: '有效（ship）',
};

/**
 * 版本复盘的人读分节：承诺 / 事实 / 未清债务。
 * 不在这里重算规则：目标、事项、风险、检查与债务全部来自 core 的 retro/v1 投影。
 */
function renderRetro(retro: VersionRetro): string {
  const lines: string[] = [];
  lines.push(`版本复盘：${retro.target.name}  (${retro.schemaVersion})`);
  lines.push(
    `  承诺：${retro.target.expectation ?? '（未定义）'}  修订 ${retro.target.expectationRevisions} 次  交付进度：${formatPercent(retro.target.progress.value)}`,
  );

  const delivery = retro.delivery;
  const decision = delivery.decision === null ? '' : `  裁决：${delivery.decision}`;
  const reason = delivery.reason === null ? '' : `  原因：${delivery.reason}`;
  lines.push(`  交付：${RETRO_DELIVERY_STATE_LABEL[delivery.state]}${decision}${reason}`);

  lines.push(`目标：${retro.goals.length} 个`);
  if (retro.goals.length === 0) lines.push('  （无）');
  for (const goal of retro.goals) {
    const removal =
      goal.removalKind === null
        ? ''
        : `  移除：${goal.removalKind}${goal.removalReason === null ? '' : `（${goal.removalReason}）`}`;
    lines.push(
      `  - ${goal.name} (${goal.status})  进度 ${formatPercent(goal.progress)}  挂载 ${goal.itemIds.length}  活跃 ${goal.activeItemIds.length}${removal}`,
    );
  }

  const byStatus = Object.entries(retro.items.byStatus)
    .filter(([, count]) => count > 0)
    .map(([status, count]) => `${status} ${count}`)
    .join(' / ');
  lines.push(
    `事项：${retro.items.total} 个${byStatus === '' ? '' : `（${byStatus}）`}  重开 ${retro.items.reopenedCount} 个 / ${retro.items.reopenTotal} 次  未知进度 ${retro.items.unknownProgressCount} 个`,
  );
  if (retro.items.unknownProgress.length > 0) {
    lines.push(`  未知进度：${retro.items.unknownProgress.join('、')}（未知不等于 0）`);
  }

  lines.push(`风险：${retro.risks.length} 条（单列，不进入事项计数）`);
  if (retro.risks.length === 0) lines.push('  （无）');
  for (const risk of retro.risks) {
    lines.push(
      `  - ${risk.name} (${risk.status})  严重度 ${risk.severity ?? '未知'}${risk.mitigation === null ? '' : `  应对：${risk.mitigation}`}`,
    );
  }

  const outcomes = Object.entries(retro.checks.byOutcome)
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => `${outcome} ${count}`)
    .join(' / ');
  lines.push(
    `验收检查：${retro.checks.total} 条条件${outcomes === '' ? '' : `（${outcomes}）`}`,
  );

  lines.push(`未清债务：${retro.debts.length} 条`);
  if (retro.debts.length === 0) lines.push('  （无）');
  for (const debt of retro.debts) {
    lines.push(
      `  [${debt.severity}] ${debt.code}  ${debt.message}  (entity=${debt.entityId})`,
    );
    lines.push(`      关闭：${debt.closeHint}`);
  }

  lines.push('');
  lines.push(`revision：${retro.revision}（生成于 ${retro.generatedAt}）`);
  return lines.join('\n');
}

function revisionText(value: number | null): string {
  return value === null ? '无' : String(value);
}

/** 工程现实对账的人读摘要；--json 时才输出完整协议。 */
function renderReality(reality: RealityProjection): string[] {
  const lines: string[] = [];
  lines.push(
    `工程现实对账：${reality.version === null ? '全项目' : `${reality.version.name}（${reality.version.id}）`}  (${reality.schemaVersion})`,
  );
  const counts = reality.counts;
  lines.push(
    `  revision：${reality.revision}  事项：${counts.items}（已声明 ${counts.declared} / 未声明 ${counts.undeclared}）  改动：${counts.changes}`,
  );
  const codeSummary = [...new Set(reality.hints.map((hint) => hint.code))]
    .map((code) => `${code} ${counts.byCode[code]}`)
    .join(' · ');
  lines.push(
    `  提示：${counts.hints} 条${codeSummary === '' ? '' : `（${codeSummary}）`}  heuristic: true，不阻断命令、不改变门禁`,
  );

  const visible = reality.entries.filter(
    (entry) => entry.declared || entry.drifts.length > 0 || entry.latestChangeRevision !== null,
  );
  if (visible.length === 0) lines.push('  （没有声明、改动或提示）');
  for (const entry of visible) {
    lines.push(`  - ${entry.itemName}（${entry.itemId}） · ${entry.status}`);
    lines.push(
      entry.declared
        ? `      声明：${entry.declaredPaths.length} 条 · revision ${revisionText(entry.declaredRevision)}${entry.declaredReason === null ? '' : ` · ${entry.declaredReason}`}`
        : '      声明：（未声明）',
    );
    lines.push(
      `      最新：改动 ${revisionText(entry.latestChangeRevision)} · 证据 ${revisionText(entry.latestEvidenceRevision)} · 检查 ${revisionText(entry.latestCheckRevision)} · 审查 ${revisionText(entry.latestReviewRevision)} · 完成 ${revisionText(entry.completionRevision)}`,
    );
    if (entry.declared) {
      lines.push(
        `      覆盖：covered ${entry.coveredChanges} / outside ${entry.outsidePathChanges} 次（文件 ${entry.outsidePathFiles}）${entry.truncatedChanges === 0 ? '' : ` · 截断改动 ${entry.truncatedChanges}`}`,
      );
    }
    for (const drift of entry.drifts) {
      const refs = drift.refs.length === 0 ? '' : `  refs=${drift.refs.join('、')}`;
      lines.push(`      漂移：${drift.code} ×${drift.count}（${drift.severity}）${refs}`);
    }
  }
  if (visible.length < reality.entries.length) {
    lines.push(
      `  （另有 ${reality.entries.length - visible.length} 个事项无声明、无改动、无提示，未展开）`,
    );
  }

  if (reality.hints.length > 0) {
    lines.push('  提示详情：');
    for (const hint of reality.hints) {
      lines.push(
        `    [${hint.severity}] ${hint.code} ×${hint.count}  ${hint.itemName}（${hint.itemId}）  ${hint.message}`,
      );
      lines.push(`        关闭：${hint.closeHint}`);
    }
  }

  lines.push('');
  lines.push(
    `边界：只读（writes ${reality.boundary.writes.length}） · heuristic ${reality.boundary.heuristic ? 'true' : 'false'} · gate ${reality.boundary.gate}`,
  );
  lines.push(`  ${reality.boundary.hints}`);
  return lines;
}

/** 工程现实上下文的人读摘要；--json 时才输出完整协议。 */
function renderRealityContext(context: RealityContext): string {
  const lines: string[] = [];
  lines.push(
    `工程现实上下文：${context.version.name}（${context.version.id}）  (${context.schemaVersion})`,
  );
  lines.push(`  revision：${context.revision}  生成：${context.generatedAt}`);
  lines.push(
    `  承诺：${context.version.promise.length === 0 ? '（交付为空）' : context.version.promise}`,
  );
  lines.push(`  预期：${context.version.expectation ?? '（未定义）'}`);

  lines.push(`  子句：${context.clauses.length} 条`);
  for (const clause of context.clauses) {
    const status = clause.covered
      ? 'covered'
      : clause.explained
        ? 'explained'
        : 'uncovered';
    lines.push(
      `    - ${clause.key} [${clause.source}] ${clause.text} · ${status}${clause.decision === null ? '' : ` · 决定 ${clause.decision}`}`,
    );
  }

  const itemsTruncation = context.truncation.items;
  lines.push(
    `  事项：${itemsTruncation.kept}/${itemsTruncation.total}${itemsTruncation.truncated ? '（已截断）' : ''}`,
  );
  for (const item of context.items) {
    lines.push(
      `    - ${item.itemName}（${item.itemId}） · ${item.status} · 声明 ${item.declaredPaths.length} 条 · revision ${revisionText(item.declaredRevision)}`,
    );
    for (const drift of item.drifts) {
      const refs = drift.refs.length === 0 ? '' : `  refs=${drift.refs.join('、')}`;
      lines.push(
        `        漂移：${drift.code} ×${drift.count}（${drift.severity}）heuristic true${refs}`,
      );
    }
  }

  const sections: Array<[string, RealityContext['recent']['changes'], number, number]> = [
    ['改动', context.recent.changes, context.truncation.changes.kept, context.truncation.changes.total],
    ['证据', context.recent.evidence, context.truncation.evidence.kept, context.truncation.evidence.total],
    ['检查', context.recent.checks, context.truncation.checks.kept, context.truncation.checks.total],
    ['审查', context.recent.reviews, context.truncation.reviews.kept, context.truncation.reviews.total],
  ];
  for (const [label, facts, kept, total] of sections) {
    lines.push(`  最近${label}：${kept}/${total}`);
    for (const fact of facts) {
      lines.push(
        `    - r${fact.revision} ${fact.itemName}（${fact.itemId}） ${fact.summary}`,
      );
    }
  }

  lines.push(`  提示：${context.hints.length} 条（全部 heuristic: true，不阻断命令）`);
  for (const hint of context.hints) {
    lines.push(
      `    [${hint.severity}] ${hint.code} ×${hint.count}  ${hint.itemName}（${hint.itemId}）  ${hint.message}`,
    );
  }

  lines.push('  可用命令（草案白名单）：');
  for (const command of context.commands) {
    const marks = [
      command.irreversible ? '不可逆' : '',
      command.recommended ? '可推荐' : '不推荐',
    ].filter(Boolean);
    lines.push(`    - ${command.type}（${marks.join(' / ')}）  ${command.purpose}`);
  }

  lines.push(`  草案合同：${context.draft.schemaVersion}`);
  lines.push(
    `    操作上限 ${context.draft.limits.operations} · 改动文件 ${context.draft.limits.changes} · 路径 ${context.draft.limits.paths} · reason ${context.draft.limits.reason} · 提案 reason ${context.draft.limits.proposalReason} · intent ${context.draft.limits.intent}`,
  );
  lines.push(`    引用来源：${context.draft.referenceSource}`);
  lines.push(`    校验：${context.draft.check}`);
  lines.push(`    提案：${context.draft.propose}`);
  lines.push(`    批准：${context.draft.approve}`);
  lines.push(`    应用：${context.draft.apply}`);
  lines.push(`    读回：${context.draft.readBack}`);

  lines.push('');
  lines.push(`边界：只读（writes ${context.boundary.writes.length}）`);
  lines.push(`  ${context.boundary.facts}`);
  lines.push(`  ${context.boundary.hints}`);
  lines.push(`  ${context.boundary.draft}`);
  lines.push(`  ${context.boundary.apply}`);
  return lines.join('\n');
}

/** 改动归属的人读摘要；匹配规则与逐条结论都在这里说明。 */
function renderChangeAttribution(attribution: ChangeAttributionProjection): string[] {
  const counts = attribution.counts;
  const lines = [
    `改动归属：${attribution.version === null ? '全项目' : `${attribution.version.name}（${attribution.version.id}）`}  (${attribution.schemaVersion})`,
    `  提交：${counts.commits}（assigned ${counts.assigned} / ambiguous ${counts.ambiguous} / unassigned ${counts.unassigned}）  文件：${counts.files}（assigned ${counts.assignedFiles} / ambiguous ${counts.ambiguousFiles} / unassigned ${counts.unassignedFiles}）`,
    `  草案：${attribution.commands.length} 条 record_change`,
    '  规则：',
    ...attribution.rules.map((rule) => `    - ${rule}`),
  ];
  if (attribution.commits.length === 0) lines.push('  （没有提交）');
  for (const commit of attribution.commits) {
    lines.push(`  - ${commit.commit.slice(0, 12)} ${commit.outcome}  ${commit.title}`);
    if (commit.outcome === 'ambiguous') {
      lines.push(
        `      候选：${commit.candidates.map((candidate) => `${candidate.name}（${candidate.id}）`).join('、')}`,
      );
    } else if (commit.outcome === 'assigned') {
      const candidate = commit.candidates[0];
      lines.push(
        `      归属：${candidate === undefined ? commit.itemIds[0] : `${candidate.name}（${candidate.id}）`}`,
      );
    }
    for (const file of commit.files) {
      if (file.outcome === 'unassigned') continue;
      lines.push(`      ${file.outcome} ${file.path} → ${file.itemIds.join('、')}`);
    }
    if (commit.filesTruncated) lines.push('      文件清单已截断：只按可见文件归属');
  }
  return lines;
}

/** 缺口清单：--check 的唯一输出；blocking 在前、warning 在后（核心已固定排序）。 */
function renderGaps(gaps: readonly BriefGap[]): string {
  const blocking = gaps.filter((gap) => gap.severity === 'blocking').length;
  const warning = gaps.length - blocking;
  const lines = [`缺口：${gaps.length} 条（blocking ${blocking} / warning ${warning}）`];
  if (gaps.length === 0) lines.push('  （无）');
  for (const gap of gaps) {
    lines.push(`  [${gap.severity}] ${gap.code}  ${gap.message}  (entity=${gap.entityId})`);
  }
  return lines.join('\n');
}

/** 草案缺口清单：按严重度分组，blocking 在前（核心已固定排序），并给出关闭提示。 */
function renderDraftGaps(gaps: readonly VersionDraftGap[]): string {
  const blocking = gaps.filter((gap) => gap.severity === 'blocking');
  const warning = gaps.filter((gap) => gap.severity === 'warning');
  const lines = [
    `草案缺口：${gaps.length} 条（blocking ${blocking.length} / warning ${warning.length}）`,
  ];
  if (gaps.length === 0) lines.push('  （无）');
  for (const [label, entries] of [
    ['blocking', blocking],
    ['warning', warning],
  ] as const) {
    if (entries.length === 0) continue;
    lines.push(`  ${label}：`);
    for (const gap of entries) {
      const where = gap.entityKey === null ? '' : `  (${gap.entityKey})`;
      lines.push(`    ${gap.code}${where}  ${gap.message}`);
    }
  }
  lines.push(
    blocking.length > 0
      ? '  存在 blocking：draft apply 会被拒绝；修复后重跑 draft check。'
      : '  没有 blocking：draft apply 可以继续；warning 不阻止落地，可按需处理。',
  );
  if (gaps.some((gap) => gap.code === 'stale_base')) {
    lines.push(
      '  基线已过期：重新拉 draft context，或先跑 draft diff 确认差异；apply 仍按 expectedRevision 防止并发覆盖。',
    );
  }
  return lines.join('\n');
}

/** 草案上下文摘要：各节计数、截断与规则；完整内容在 --json / --out。 */
function renderDraftContext(context: DraftContext): string {
  const firstClause = context.clauses[0];
  const source =
    firstClause !== undefined && 'source' in firstClause ? '交付描述' : '对账子句';
  const lines: string[] = [
    `草案上下文：${context.version.name}（${context.version.id}）· revision ${context.baseRevision}`,
    `  子句：${context.clauses.length} 条（来源：${source}）`,
  ];
  for (const clause of context.clauses) {
    const clauseState = clause.covered ? 'covered' : clause.explained ? 'explained' : 'open';
    lines.push(`    · ${clause.key} [${clauseState}] ${clause.text}`);
  }
  lines.push(`  预期：${context.expectation ?? '（无）'}`);
  lines.push(`  已确认 Q&A：${context.versionQa.length} 条`);
  for (const entry of context.versionQa) {
    lines.push(`    · Q：${entry.question}`);
    lines.push(`      A：${entry.answer}`);
  }
  lines.push(`  记忆：${context.memory.length} 条`);
  lines.push(`  未答问询：${context.inquiries.length} 条`);
  lines.push(`  事项：${context.items.length} 个`);
  lines.push(
    `  现有树：目标 ${context.tree.goals.length} / 系统 ${context.tree.systems.length} / 事项 ${context.tree.items.length}`,
  );
  lines.push(
    `  骨架：draftId=${context.skeleton.draftId} · baseRevision=${context.skeleton.baseRevision ?? context.baseRevision}（goals / systems / items 均为空数组）`,
  );
  const truncations = Object.entries(context.truncation)
    .filter(([, entry]) => entry.truncated || entry.sourceCapped === true)
    .map(([name, entry]) => {
      const suffix = entry.sourceCapped === true ? '，上游已封顶' : '';
      return `${name} ${entry.kept}/${entry.total}${suffix}`;
    });
  lines.push(`  截断：${truncations.length === 0 ? '（无）' : truncations.join('、')}`);
  lines.push('  规则：');
  for (const rule of context.rules) lines.push(`    - ${rule}`);
  lines.push(
    `  输出合同：${context.outputContract.schemaVersion} · 顺序 ${context.outputContract.order.join(' → ')}`,
  );
  return lines.join('\n');
}

/** 起始上下文的人读摘要；--json 时才输出完整协议。 */
function renderInceptionContext(context: InceptionContext): string {
  const lines: string[] = [
    `起始上下文：${context.version.name}（${context.version.id}）· ${context.schemaVersion} · revision ${context.baseRevision}`,
    `  承诺：${context.version.promise.length > 0 ? context.version.promise : '（空）'}`,
    `  预期：${context.version.expectation ?? '（未定义）'}`,
    `  来源：${context.truncation.sources.total} 个（保留 ${context.sources.length}，块 ${context.counts.sources.chunks}）`,
    `  承诺子句：${context.truncation.clauses.total} 条（保留 ${context.clauses.length}）`,
    `  目标 / 事项：${context.truncation.goals.total} / ${context.truncation.items.total}`,
    `  现有论证：${context.counts.requirements.total} 条（active ${context.counts.requirements.active}，保留 ${context.requirements.length}）`,
    `  未答问询：${context.counts.inquiries.total} 条（阻塞 ${context.counts.inquiries.blocking}）`,
    `  facts：${context.counts.facts.total} 条 · 提示：${context.hints.length} 条`,
  ];
  const truncated = Object.entries(context.truncation)
    .filter(([, entry]) => entry.truncated)
    .map(([name, entry]) => `${name} ${entry.kept}/${entry.total}`);
  lines.push(`  截断：${truncated.length === 0 ? '（无）' : truncated.join('、')}`);
  lines.push(
    `  骨架：${context.skeleton.schemaVersion} · version=${context.skeleton.version} · baseRevision=${context.skeleton.baseRevision}（requirements / inquiries 为空数组）`,
  );
  lines.push('  规则：');
  for (const rule of context.rules) lines.push(`    - ${rule}`);
  lines.push(
    `  草案合同：${context.draftContract.schemaVersion} · 命令 ${context.draftContract.commands.join(' / ')}`,
  );
  lines.push(`  边界：${context.boundary.statement}`);
  return lines.join('\n');
}

/** 体验上下文的人读分节；--json 时才输出完整协议。 */
function renderExperienceContext(context: ExperienceContext): string {
  const lines: string[] = [
    `体验上下文：${context.version.name}（${context.version.id}）· revision ${context.baseRevision}`,
    `  状态：${context.version.status}`,
    `  交付：${context.version.delivery || '（空）'}`,
    `  预期：${context.version.expectation ?? '（未设置）'}`,
    `  最新观察：${context.observations.length} 个场景（pass ${context.counts.pass} / fail ${context.counts.fail} / unknown ${context.counts.unknown}）`,
  ];
  if (context.observations.length === 0) lines.push('    （无）');
  for (const observation of context.observations) {
    lines.push(`    · [${observation.outcome}] ${observation.scenarioKey} · ${observation.title}`);
    lines.push(`      预期：${observation.expectation}`);
    lines.push(`      说明：${observation.description}`);
    lines.push(
      `      r${observation.projectRevision} ${observation.recordedAt} by ${observation.actorId}`,
    );
  }
  lines.push(`  未答问询：${context.inquiries.length} 条`);
  for (const inquiry of context.inquiries) {
    lines.push(`    ? ${inquiry.question}${inquiry.blocking ? '（阻塞）' : ''}  id=${inquiry.id}`);
  }
  // 固定 code 顺序渲染：未知 code 保持 core 给出的相对顺序追加在末尾。
  const hintOrder = new Map<string, number>(
    EXPERIENCE_HINT_CODES.map((code, index) => [code, index]),
  );
  const hints = [...context.hints].sort(
    (left, right) =>
      (hintOrder.get(left.code) ?? EXPERIENCE_HINT_CODES.length) -
      (hintOrder.get(right.code) ?? EXPERIENCE_HINT_CODES.length),
  );
  lines.push(`  启发式提示（${hints.length}，启发式、不是结论、不阻断提案）：`);
  if (hints.length === 0) lines.push('    （无）');
  for (const hint of hints) {
    lines.push(`    - [${hint.severity}] ${hint.code}：${hint.message}`);
    if (hint.refs.length > 0) lines.push(`        refs：${hint.refs.join(', ')}`);
    lines.push(`        关闭：${hint.closeHint}`);
  }
  lines.push(`  草案合同：${context.draft.schemaVersion} · 命令 ${context.draft.command}`);
  lines.push(`    校验：${context.draft.check}`);
  lines.push(`    提案：${context.draft.propose}`);
  lines.push(`    批准：${context.draft.approve}`);
  lines.push(`    应用：${context.draft.apply}`);
  lines.push(`    读回：${context.draft.readBack}`);
  return lines.join('\n');
}

/** 体验覆盖的人读输出：缺口按 core 固定顺序，每条缺口都带关闭提示。 */
function renderExperienceCover(cover: ExperienceCover): string {
  const gaps = EXPERIENCE_COVER_GAP_CODES.filter((code) => cover.counts.byGap[code] > 0);
  const lines: string[] = [
    `体验覆盖：${cover.version.name}（${cover.version.id}）· revision ${cover.baseRevision} · ${cover.schemaVersion}`,
    `  来源：experience-scenarios 描述性数据（eventSourced=${cover.eventSourced}）；不是事件账本，可能比事件旧。`,
    `  计数：场景 ${cover.counts.scenarios}（完整 ${cover.counts.completeScenarios} / 忽略 ${cover.counts.ignoredScenarios}）· 目标 ${cover.counts.goals}（缺失 ${cover.counts.missingGoals}）· 事项 ${cover.counts.items}（完成 ${cover.counts.finishedItems}）· 未满足必要条件 ${cover.counts.unmetCriteria}`,
    `  观察：pass ${cover.counts.observations.pass} / fail ${cover.counts.observations.fail} / unknown ${cover.counts.observations.unknown}（已绑定 ${cover.counts.boundObservations} / 标题候选 ${cover.counts.titleCandidates} / 未绑定 ${cover.counts.unboundObservations} / stale ${cover.counts.staleObservations}）`,
    `  缺口：${
      gaps.length === 0
        ? '（无）'
        : gaps.map((code) => `${code} ${cover.counts.byGap[code]}`).join(' · ')
    }`,
  ];

  if (cover.scenarios.length === 0) lines.push('  场景：（无）');
  for (const scenario of cover.scenarios) {
    lines.push('');
    lines.push(
      `  [${scenario.coverage.complete ? '✓' : '✗'}] ${scenario.title}（${scenario.scenarioId}）`,
    );
    lines.push(
      `      目标：${scenario.goalIds.length === 0 ? '（无）' : scenario.goalIds.join(', ')}`,
    );
    lines.push(
      `      事项：${
        scenario.itemIds.length === 0
          ? '（无）'
          : `${scenario.itemIds.length} 个（完成 ${scenario.coverage.finishedItems}）${
              scenario.itemsTruncated ? '（列表已截断）' : ''
            }`
      }`,
    );
    const observation = scenario.latestObservation;
    lines.push(
      `      观察：${
        observation === null
          ? '（无确定绑定）'
          : `[${observation.outcome}${scenario.latestObservationStale ? ' · stale' : ''}] ${observation.scenarioKey} · ${observation.title} · r${observation.projectRevision}`
      }`,
    );
    if (scenario.titleCandidates.length > 0) {
      lines.push(
        `      标题候选（启发式，不是绑定）：${scenario.titleCandidates
          .map(
            (candidate) =>
              `${candidate.observation.scenarioKey}[${candidate.observation.outcome}${candidate.stale ? ' · stale' : ''}]`,
          )
          .join(' · ')}`,
      );
    }
    for (const item of scenario.items) {
      if (item.unmetCriteria.length === 0) continue;
      lines.push(
        `      · 未满足：${item.name}（${item.id}）→ ${item.unmetCriteria
          .map((criterion) => criterion.description)
          .join('；')}`,
      );
    }
    if (scenario.checksTotal > 0) {
      lines.push(
        `      检查：${scenario.checksTotal} 条${
          scenario.checksTruncated ? `（仅显示 ${scenario.checks.length}）` : ''
        }`,
      );
      for (const check of scenario.checks) {
        const outcome = check.outcome === 'none' ? 'unknown' : check.outcome;
        lines.push(
          `        · [${outcome}] ${check.itemName} / ${check.criterionDescription}${
            check.revision === null ? '' : ` · r${check.revision}`
          }`,
        );
      }
    }
    lines.push(
      `      缺口：${scenario.gaps.length === 0 ? '（无）' : scenario.gaps.join(' / ')}`,
    );
    for (const detail of scenario.gapDetails) {
      lines.push(`        - ${detail.code}：${detail.closeHint}`);
    }
  }

  if (cover.clausesTotal > 0) {
    lines.push('');
    lines.push(
      `  承诺子句：${cover.clausesTotal} 条（未服务 ${cover.counts.byGap['clause_unserved']}${
        cover.clausesTruncated ? '；已截断' : ''
      }）`,
    );
    for (const clause of cover.clauses) {
      const mark = clause.covered ? '✓' : clause.explained ? '≈' : '✗';
      const status = clause.covered
        ? 'covered'
        : clause.explained
          ? 'uncovered/explained'
          : 'unserved';
      lines.push(`    ${mark} ${clause.key} [${status}] ${clause.text}`);
      if (clause.goalIds.length > 0) lines.push(`      目标：${clause.goalIds.join(', ')}`);
      if (clause.unserved) lines.push(`      关闭：${clause.closeHint}`);
    }
  }

  if (cover.inquiriesTotal > 0) {
    lines.push('');
    lines.push(
      `  未答问询：${cover.inquiriesTotal} 条（显示 ${cover.inquiries.length}）`,
    );
    for (const inquiry of cover.inquiries) {
      lines.push(
        `    · ${inquiry.blocking ? '[阻塞] ' : ''}${inquiry.id} ${inquiry.question}`,
      );
      lines.push(`      关闭：${inquiry.closeHint}`);
    }
  }

  if (cover.unboundObservations.length > 0) {
    lines.push('');
    lines.push(
      `  未绑定观察：${cover.counts.unboundObservations} 条（只按 scenarioKey === scenario.id 确定绑定，不按前缀 / 相似度猜测）`,
    );
    for (const observation of cover.unboundObservations) {
      lines.push(
        `    · [${observation.outcome}] ${observation.scenarioKey} · ${observation.title} · r${observation.projectRevision}`,
      );
    }
  }

  const truncated = cover.truncation.sections.filter((section) => section.truncated);
  if (truncated.length > 0) {
    lines.push(
      `  截断：${truncated
        .map((section) => `${section.section} ${section.kept}/${section.total}（上限 ${section.limit}）`)
        .join(' · ')}`,
    );
  }
  for (const note of cover.notes) lines.push(`  说明：${note}`);
  lines.push(
    '  边界：只读投影，不写 state、不产生事件；缺口只是启发式提示，覆盖不是事实，也不是门禁。',
  );
  return lines.join('\n');
}

/** 覆盖上下文的人读输出：先复用覆盖投影，再列事实索引与草案合同。 */
function renderCoverContext(context: CoverContext): string {
  const lines = [
    renderExperienceCover({ ...context, schemaVersion: EXPERIENCE_COVER_SCHEMA_VERSION }),
    '',
    `  事实索引：${context.factCounts.kept}/${context.factCounts.total} 条（每种上限 ${context.factTruncation.limit}；refs 只能引用这里）`,
  ];
  for (const kind of COVER_FACT_KINDS) {
    const count = context.factCounts.byKind[kind];
    if (count.kept === 0 && count.total === 0) continue;
    lines.push(`    ${kind}：${count.kept}/${count.total}`);
    for (const fact of context.facts.filter((entry) => entry.kind === kind)) {
      lines.push(
        `      · ${fact.ref}  ${fact.label}${fact.detail === null ? '' : `  ${fact.detail}`}`,
      );
    }
  }
  const truncatedFacts = context.factTruncation.sections.filter((section) => section.truncated);
  if (truncatedFacts.length > 0) {
    lines.push(
      `  事实截断：${truncatedFacts
        .map((section) => `${section.kind} ${section.kept}/${section.total}（上限 ${section.limit}）`)
        .join(' · ')}`,
    );
  }
  lines.push('');
  lines.push(
    `  草案合同：${context.draft.schemaVersion} · 只允许 ${context.draft.operations.join(' / ')}`,
  );
  lines.push(`    信封：${context.draft.envelope}`);
  lines.push(`    引用：${context.draft.reference}`);
  lines.push(`    场景键：${context.draft.scenario}`);
  lines.push(`    校验：${context.draft.check}`);
  lines.push(`    提案：${context.draft.propose}`);
  lines.push(`    批准：${context.draft.approve}`);
  lines.push(`    应用：${context.draft.apply}`);
  lines.push(`    读回：${context.draft.readBack}`);
  lines.push('  边界：上下文不自动生成草案，也不调用 LLM；草案由人或 Agent 编写。');
  return lines.join('\n');
}

/** 读文件 + 结构校验；非法草案在这里就结束，绝不发出任何命令。 */
function readVersionDraft(file: string): VersionDraft {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`无法读取草案文件：${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return parseVersionDraft(parsed);
  } catch (error) {
    if (error instanceof DomainError) failDomain(error);
    throw error;
  }
}

interface DraftPhaseSummary {
  phase: 'structure' | 'wiring';
  planId: string;
  commands: number;
  startRevision: number;
  revision: number;
  diff?: { added: number; updated: number; removed: number };
}

/** 两阶段不是原子的：失败时把已落地 / 未落地阶段写进错误消息与 details。 */
function draftApplyFailure(
  draftId: string,
  landed: readonly string[],
  pending: readonly string[],
  cause: unknown,
): HubError {
  const code =
    cause instanceof HubError
      ? cause.code
      : cause instanceof DomainError
        ? cause.code
        : 'INTERNAL';
  const status = cause instanceof HubError ? cause.status : 0;
  const reason = cause instanceof Error ? cause.message : String(cause);
  const causeDetails =
    cause instanceof HubError
      ? cause.details
      : cause instanceof DomainError
        ? cause.details
        : undefined;
  const report =
    `草案应用未完成：${draftId}；` +
    `已落地阶段：${landed.length === 0 ? '（无）' : landed.join('、')}；` +
    `未落地阶段：${pending.length === 0 ? '（无）' : pending.join('、')}；` +
    `原因：${reason}`;
  return new HubError(code, report, status, {
    draftId,
    landedPhases: [...landed],
    pendingPhases: [...pending],
    ...(causeDetails === undefined ? {} : { cause: causeDetails }),
  });
}

/** 对齐发现清单：mission --check 的唯一输出；blocking 在前（核心已固定排序）。 */
function renderFindings(findings: readonly MissionFinding[]): string {
  const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
  const warning = findings.length - blocking;
  const lines = [`发现：${findings.length} 条（blocking ${blocking} / warning ${warning}）`];
  if (findings.length === 0) lines.push('  （无）');
  for (const finding of findings) {
    lines.push(
      `  [${finding.severity}] ${finding.code}  ${finding.message}  (entity=${finding.entityId})`,
    );
    lines.push(`      关闭：${finding.closeHint}`);
  }
  return lines.join('\n');
}

const FINDING_RESOLUTION_LABEL: Record<FindingResolution, string> = {
  fixed: '已修复',
  accepted: '已接受',
  deferred: '延后',
  invalid: '无效',
};

/** 审查发现投影的人读输出：状态计数 + 稳定 findingId + 最新处置；只读，不改事项。 */
function renderFindingList(records: readonly FindingRecord[], state: ProjectState): string {
  const open = records.filter((record) => record.status === 'open').length;
  const resolved = records.length - open;
  const lines = [
    `审查发现（finding/v1）：${records.length} 条（open ${open} / resolved ${resolved}）`,
  ];
  if (records.length === 0) {
    lines.push('  （无）');
    return lines.join('\n');
  }
  for (const record of records) {
    const itemName =
      record.itemId === null
        ? '未知事项'
        : (state.items[record.itemId]?.name ?? record.itemId);
    const criterionDescription =
      record.itemId === null
        ? undefined
        : state.items[record.itemId]?.criteria.find(
            (criterion) => criterion.id === record.criterionId,
          )?.description;
    const criterionLabel =
      criterionDescription === undefined
        ? `未知条件（${record.criterionId}）`
        : `${criterionDescription}（${record.criterionId}）`;
    const kind = record.kind === 'other' ? '' : ` · ${record.kind}`;
    lines.push(
      `  - [${record.status}] ${record.findingId} · ${itemName} · ${record.findingStatus}${kind} · ${criterionLabel}`,
    );
    if (record.note.length > 0) lines.push(`      说明：${record.note}`);
    const latest = record.latestResolution;
    if (latest !== null && latest.resolution !== null) {
      const reviewAt = latest.reviewAt === null ? '' : ` · 复核 ${latest.reviewAt}`;
      lines.push(
        `      最新处置：${FINDING_RESOLUTION_LABEL[latest.resolution]}（${latest.resolution}） · ${latest.reason ?? '（无原因）'}${reviewAt} · revision ${latest.projectRevision}`,
      );
    }
  }
  return lines.join('\n');
}

/** 问询投影的人读输出：排序与派生字段都由核心给出，这里只排版。 */
function renderInquiryList(board: InquiryBoard): string {
  const lines = [
    `问询（${board.schemaVersion}）：${board.entries.length} 条（open ${board.counts.open} / blocking ${board.counts.blocking} / answered ${board.counts.answered}）${
      board.truncated ? ' · 已截断' : ''
    }`,
  ];
  if (board.entries.length === 0) {
    lines.push('  （无）');
    return lines.join('\n');
  }
  for (const entry of board.entries) {
    const marks = [
      entry.status,
      entry.blocking ? 'blocking' : null,
      entry.staleScope ? '范围已失效' : null,
    ]
      .filter((mark): mark is string => mark !== null)
      .join(' · ');
    const scope =
      entry.scope === 'project'
        ? `项目 ${entry.scopeName ?? '（无法解析）'}`
        : `${entry.scope} ${entry.scopeName ?? '（无法解析）'}（${entry.scopeId ?? '?'}）`;
    const age = entry.age === null ? '' : ` · ${entry.age} 天`;
    lines.push(`  - ${entry.id} [${marks}] ${entry.question}`);
    lines.push(
      `      范围：${scope} · 提出：${entry.askedBy} · revision ${entry.askedRevision} · ${entry.askedAt}${age}`,
    );
    if (entry.options.length > 0) {
      const options = entry.options.map((option, index) => {
        const recommended = entry.recommendationIndex === index ? '（建议）' : '';
        const tradeoff = option.tradeoff === null ? '' : `｜取舍：${option.tradeoff}`;
        return `${index}) ${option.label}${recommended}${tradeoff}`;
      });
      lines.push(`      选项：${options.join('；')}`);
    }
    if (entry.answer !== null) {
      const picked =
        entry.answer.optionIndex === null
          ? ''
          : `[${entry.answer.optionIndex}] ${entry.answer.optionLabel ?? '未知选项'}`;
      const text = entry.answer.text ?? '';
      lines.push(
        `      回答：${[picked, text].filter((part) => part.length > 0).join(' / ') || '（无内容）'}`,
      );
      lines.push(
        `      原因：${entry.answer.reason} · ${entry.answer.answeredBy} · revision ${entry.answer.answeredRevision} · ${entry.answer.answeredAt}`,
      );
    }
  }
  return lines.join('\n');
}

/** 对账上下文包的人读输出：字段与排序都由核心给出，这里只排版。 */
function renderAlignmentPacket(packet: AlignmentPacket): string {
  const lines = [
    `对账上下文包（${packet.schemaVersion}）：${packet.version.name}（${packet.version.id}） · revision ${packet.revision}`,
    `交付：${packet.version.delivery || '（未填写）'}`,
    `预期：${packet.version.expectation ?? '（未设置）'}`,
  ];
  lines.push(`目标（${packet.goals.length}，未取消）：`);
  if (packet.goals.length === 0) lines.push('  （无）');
  for (const goal of packet.goals) {
    lines.push(
      `  - ${goal.id} ${goal.name} [${goal.kind}/${goal.status}] 事项 ${goal.itemIds.length}`,
    );
  }
  lines.push(`事项（${packet.items.length}，版本子树内未取消，上限 200）：`);
  if (packet.items.length === 0) lines.push('  （无）');
  for (const item of packet.items) {
    const systems = item.systemIds.length === 0 ? '' : ` · 系统 ${item.systemIds.join('、')}`;
    lines.push(`  - ${item.id} ${item.name} [${item.status}]${systems}`);
  }
  lines.push(`记忆（${packet.memory.length}，版本 / 项目范围，上限 20）：`);
  if (packet.memory.length === 0) lines.push('  （无）');
  for (const entry of packet.memory) {
    lines.push(`  - ${entry.id} [${entry.kind}/${entry.status}] ${entry.text}`);
  }
  lines.push(`未回答问询（${packet.inquiries.length}，上限 20）：`);
  if (packet.inquiries.length === 0) lines.push('  （无）');
  for (const inquiry of packet.inquiries) {
    const options = inquiry.options.map((option, index) => `${index}) ${option.label}`);
    lines.push(
      `  - ${inquiry.id}${inquiry.blocking ? ' [blocking]' : ''} ${inquiry.question}` +
        (options.length === 0 ? '' : `\n      选项：${options.join('；')}`),
    );
  }
  const contract = packet.outputContract;
  lines.push(
    `写出规范（${contract.schemaVersion}）：子句 ${contract.clauses.min}–${contract.clauses.max} 条 · ` +
      `key ${contract.key.minLength}–${contract.key.maxLength}（${contract.key.pattern}） · ` +
      `引用来自 ${contract.referenceSource}`,
  );
  return lines.join('\n');
}

/** 对账投影的人读输出：covered 只是提醒，不代表语义正确。 */
function renderAlignment(alignment: Alignment): string {
  const marks =
    alignment.status === 'stale'
      ? ` · ${alignment.staleReasons.join(' / ')}`
      : '';
  const lines = [
    `对账（${alignment.schemaVersion}）：${alignment.status}${marks} · revision ${alignment.revision}`,
    `计数：子句 ${alignment.counts.clauses}（covered ${alignment.counts.covered} / uncovered ${alignment.counts.uncovered}） · ` +
      `目标 mapped ${alignment.counts.mappedGoals} / unmapped ${alignment.counts.unmappedGoals} · ` +
      `support ${alignment.counts.supportGoals}`,
  ];
  if (alignment.latest === null) {
    lines.push('  （尚无对账记录，可运行 rdhub align record <文件>）');
    return lines.join('\n');
  }
  lines.push(
    `最新：${alignment.latest.alignmentId} · revision ${alignment.latest.projectRevision} · ${alignment.latest.recordedAt} · ${alignment.latest.actorId}`,
  );
  if (alignment.latest.promise !== null) {
    lines.push(`记录时承诺：${alignment.latest.promise}`);
  }
  for (const clause of alignment.clauses) {
    lines.push(
      `  - ${clause.key} [${clause.covered ? 'covered' : 'uncovered'}] ${clause.text}`,
    );
    if (clause.goalIds.length > 0) {
      const goals = clause.goals.map((goal) => {
        const state =
          goal.status === null ? '不存在' : goal.cancelled ? '已取消' : goal.status;
        return `${goal.id} ${goal.name ?? '（未知）'}（${state}）`;
      });
      lines.push(`      目标：${goals.join('；')}`);
    }
  }
  if (alignment.unmappedGoals.length > 0) {
    lines.push(
      `未映射目标：${alignment.unmappedGoals
        .map((goal) => `${goal.id} ${goal.name}（${goal.status}）`)
        .join('；')}`,
    );
  }
  if (alignment.supportGoals.length > 0) {
    lines.push(
      `支撑目标：${alignment.supportGoals
        .map(
          (support) =>
            `${support.goalId}（${support.status ?? '不存在'}）：${support.reason}`,
        )
        .join('；')}`,
    );
  }
  lines.push('提示：covered 只表示有目标引用，不证明映射真的服务于承诺；请人工复核。');
  return lines.join('\n');
}

function decisionLine(view: Scope['decisions'][number]): string {
  const snapshot = view.targetSnapshot ?? '（未知快照）';
  const resolution = view.resolution ?? '（未知结论）';
  const reason = view.reason ?? '（无理由）';
  const invalid = view.valid ? '' : ` · 失效：${view.invalidReason}`;
  return (
    `  - ${view.targetKind}:${view.targetId} → ${resolution}${invalid}\n` +
    `      快照：${snapshot}\n` +
    `      理由：${reason} · ${view.actorId}/${view.actorType} · revision ${view.projectRevision} · ${view.recordedAt}`
  );
}

/** 范围投影的人读输出：事实仍如实展示，决定只标记「已解释」，失效决定单独列出。 */
function renderScope(scope: Scope): string {
  const lines: string[] = [];
  lines.push(
    `范围（${scope.schemaVersion}）：${scope.version.name}（${scope.version.id}）[${scope.version.status}] · revision ${scope.revision} · 生成于 ${scope.generatedAt}`,
  );
  lines.push(`交付：${scope.version.delivery || '（未填写）'}`);
  lines.push(`预期：${scope.version.expectation ?? '（未设置）'}`);
  lines.push(
    `对账：${scope.alignment.status}` +
      (scope.alignment.staleReasons.length === 0
        ? ''
        : `（${scope.alignment.staleReasons.join(' / ')}）`) +
      (scope.alignment.alignmentId === null
        ? ' · 尚无对账记录'
        : ` · ${scope.alignment.alignmentId} · ${scope.alignment.recordedAt} · ${scope.alignment.actorId}`),
  );
  lines.push(
    `计数：子句 ${scope.counts.clauses}（覆盖 ${scope.counts.covered} / 未覆盖 ${scope.counts.uncovered}；已解释 ${scope.counts.explainedClauses} / 未解释 ${scope.counts.unexplainedClauses}） · ` +
      `目标 ${scope.counts.goals}（已映射 ${scope.counts.mappedGoals} / 未映射 ${scope.counts.unmappedGoals}；已解释 ${scope.counts.explainedGoals} / 未解释 ${scope.counts.unexplainedGoals}） · ` +
      `决定 ${scope.counts.decisions}（失效 ${scope.counts.invalidDecisions}） · 漂移 ${scope.counts.drift}`,
  );
  lines.push(
    `决定分布：keep ${scope.counts.byResolution.keep} / drop ${scope.counts.byResolution.drop} / add ${scope.counts.byResolution.add} / defer ${scope.counts.byResolution.defer} / replan ${scope.counts.byResolution.replan}`,
  );

  lines.push(`子句（${scope.clauses.length}）：`);
  if (scope.clauses.length === 0) lines.push('  （无：先运行 rdhub align record <文件>）');
  for (const clause of scope.clauses) {
    const marks = [clause.covered ? 'covered' : 'uncovered'];
    if (clause.decision !== null) marks.push(`已解释 ${clause.decision.resolution}`);
    if (clause.invalidDecision !== null) {
      marks.push(`失效决定 ${clause.invalidDecision.invalidReason}`);
    }
    lines.push(`  - ${clause.key} [${marks.join(' · ')}] ${clause.text}`);
    if (clause.decision !== null) {
      lines.push(
        `      决定：${clause.decision.resolution} · 理由：${clause.decision.reason} · ${clause.decision.actorId}/${clause.decision.actorType} · revision ${clause.decision.projectRevision}`,
      );
    }
    if (clause.invalidDecision !== null) {
      lines.push(
        `      失效：${clause.invalidDecision.invalidReason} · ${clause.invalidDecision.resolution} · 快照「${clause.invalidDecision.targetSnapshot ?? '（未知）'}」 · 理由：${clause.invalidDecision.reason}`,
      );
    }
  }

  lines.push(`目标（${scope.goals.length}）：`);
  if (scope.goals.length === 0) lines.push('  （无）');
  for (const goal of scope.goals) {
    const marks = [goal.mapped ? 'mapped' : 'unmapped'];
    if (goal.decision !== null) marks.push(`已解释 ${goal.decision.resolution}`);
    if (goal.invalidDecision !== null) {
      marks.push(`失效决定 ${goal.invalidDecision.invalidReason}`);
    }
    lines.push(
      `  - ${goal.id} ${goal.name} [${goal.kind}/${goal.status} · ${marks.join(' · ')}]`,
    );
    if (goal.decision !== null) {
      lines.push(
        `      决定：${goal.decision.resolution} · 理由：${goal.decision.reason} · ${goal.decision.actorId}/${goal.decision.actorType} · revision ${goal.decision.projectRevision}`,
      );
    }
    if (goal.invalidDecision !== null) {
      lines.push(
        `      失效：${goal.invalidDecision.invalidReason} · ${goal.invalidDecision.resolution} · 快照「${goal.invalidDecision.targetSnapshot ?? '（未知）'}」 · 理由：${goal.invalidDecision.reason}`,
      );
    }
  }

  lines.push(`未解释漂移（${scope.drift.length}）：`);
  if (scope.drift.length === 0) lines.push('  （无）');
  for (const entry of scope.drift) {
    lines.push(`  - [${entry.kind}] ${entry.targetKind}:${entry.targetId} ${entry.snapshot}`);
  }

  lines.push(`有效决定（${scope.decisions.length}，每个目标只取最新一条）：`);
  if (scope.decisions.length === 0) lines.push('  （无）');
  for (const view of scope.decisions) lines.push(decisionLine(view));

  lines.push(`失效决定（${scope.invalidDecisions.length}，目标消失或快照变化，不静默套用）：`);
  if (scope.invalidDecisions.length === 0) lines.push('  （无）');
  for (const view of scope.invalidDecisions) lines.push(decisionLine(view));

  return lines.join('\n');
}

/** 解析范围决定文件的结构；目标存在性 / 快照 / 重复等语义由命令层校验。 */
function parseScopeChangeFile(file: string): ScopeChangeFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    fail(`无法读取范围决定文件 ${file}：${String(error)}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('范围决定文件必须是 JSON 对象');
  }
  const record = parsed as Record<string, unknown>;
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== undefined && schemaVersion !== SCOPE_CHANGE_SCHEMA_VERSION) {
    fail(
      `范围决定文件 schemaVersion 必须是 ${SCOPE_CHANGE_SCHEMA_VERSION}：${String(schemaVersion)}`,
    );
  }
  const versionId = record['versionId'];
  if (versionId !== undefined && typeof versionId !== 'string') {
    fail('范围决定文件 versionId 必须是字符串');
  }
  const targetKind = record['targetKind'];
  if (
    typeof targetKind !== 'string' ||
    !(SCOPE_TARGET_KINDS as readonly string[]).includes(targetKind)
  ) {
    fail(`范围决定文件 targetKind 必须是 ${SCOPE_TARGET_KINDS.join(' | ')}`);
  }
  const targetId = typeof record['targetId'] === 'string' ? record['targetId'].trim() : '';
  if (targetId.length === 0) fail('范围决定文件必须包含非空 targetId');
  const targetSnapshot =
    typeof record['targetSnapshot'] === 'string' ? record['targetSnapshot'].trim() : '';
  if (targetSnapshot.length === 0) fail('范围决定文件必须包含非空 targetSnapshot');
  const resolution = record['resolution'];
  if (
    typeof resolution !== 'string' ||
    !(SCOPE_RESOLUTIONS as readonly string[]).includes(resolution)
  ) {
    fail(`范围决定文件 resolution 必须是 ${SCOPE_RESOLUTIONS.join(' | ')}`);
  }
  const reason = record['reason'];
  if (typeof reason !== 'string') fail('范围决定文件必须包含 reason 字符串');
  return {
    ...(schemaVersion === undefined ? {} : { schemaVersion: SCOPE_CHANGE_SCHEMA_VERSION }),
    ...(versionId === undefined ? {} : { versionId }),
    targetKind: targetKind as ScopeChangeFile['targetKind'],
    targetId,
    targetSnapshot,
    resolution: resolution as ScopeChangeFile['resolution'],
    reason,
  };
}

/** 解析映射文件的结构；长度 / 唯一性 / 目标归属等语义由命令层校验。 */
function parseAlignmentMapFile(file: string): AlignmentMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch (error) {
    fail(`无法读取映射文件 ${file}：${String(error)}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('映射文件必须是 JSON 对象');
  }
  const record = parsed as Record<string, unknown>;
  const schemaVersion = record['schemaVersion'];
  if (schemaVersion !== undefined && schemaVersion !== ALIGNMENT_MAP_SCHEMA_VERSION) {
    fail(`映射文件 schemaVersion 必须是 ${ALIGNMENT_MAP_SCHEMA_VERSION}：${String(schemaVersion)}`);
  }
  const versionId = typeof record['versionId'] === 'string' ? record['versionId'].trim() : '';
  if (versionId.length === 0) fail('映射文件必须包含非空 versionId');
  const promise = record['promise'];
  if (typeof promise !== 'string') fail('映射文件必须包含 promise 字符串');
  const clauses = record['clauses'];
  if (!Array.isArray(clauses)) fail('映射文件 clauses 必须是数组');
  const supportGoalsRaw = record['supportGoals'];
  if (supportGoalsRaw !== undefined && !Array.isArray(supportGoalsRaw)) {
    fail('映射文件 supportGoals 必须是数组');
  }
  const reason = record['reason'];
  if (typeof reason !== 'string') fail('映射文件必须包含 reason 字符串');
  return {
    ...(schemaVersion === undefined ? {} : { schemaVersion: ALIGNMENT_MAP_SCHEMA_VERSION }),
    versionId,
    promise,
    clauses: clauses as AlignmentMapClauseInput[],
    ...(supportGoalsRaw === undefined
      ? {}
      : { supportGoals: supportGoalsRaw as AlignmentMapSupportGoalInput[] }),
    reason,
  };
}

const INBOX_SEVERITY_LABEL: Record<(typeof INBOX_SEVERITIES)[number], string> = {
  blocking: '阻塞（blocking）',
  warning: '警告（warning）',
  info: '提示（info）',
};

const INBOX_RESOLVED_LABEL: Record<InboxResolvedKind, string> = {
  verdict: '裁决',
  handoff: '回流',
  completed: '完成',
  reopened: '重开',
};

/** 最近处理分节：只展示核心已归类、已限量的事实，不在 CLI 里重推。 */
function renderResolved(resolved: Inbox['resolved']): string[] {
  const lines = ['', `最近处理：${resolved.length} 条（revision 倒序）`];
  if (resolved.length === 0) {
    lines.push('  （无：事件流里还没有裁决 / 回流 / 完成 / 重开事实）');
    return lines;
  }
  for (const entry of resolved) {
    const verdict = entry.verdict === null ? '' : ` · ${entry.verdict}`;
    lines.push(
      `  - [${INBOX_RESOLVED_LABEL[entry.kind]}${verdict}] revision ${entry.revision} · ${entry.message}`,
    );
    const meta = [
      entry.planId === null ? null : `变更集=${entry.planId}`,
      entry.entityId === null ? null : `实体=${entry.entityId}`,
      entry.occurredAt,
    ].filter((part): part is string => part !== null);
    lines.push(`      ${meta.join('  ')}`);
  }
  return lines;
}

/** 判断队列的人读分节：按固定严重度顺序，条目的类型顺序由核心固定。 */
function renderInbox(inbox: Inbox): string {
  const lines: string[] = [];
  lines.push(
    `判断队列：${inbox.schemaVersion} · revision ${inbox.revision} · 生成于 ${inbox.generatedAt}`,
  );
  lines.push(`版本：${inbox.versionId === null ? '全部未取消版本' : inbox.versionId}`);
  lines.push(
    `条目：${inbox.counts.total} 条（blocking ${inbox.counts.bySeverity.blocking} / warning ${inbox.counts.bySeverity.warning} / info ${inbox.counts.bySeverity.info}）`,
  );
  if (inbox.truncated) {
    lines.push(`已截断：去重后共 ${inbox.total} 条，只显示前 ${inbox.entries.length} 条（--limit 调整）`);
  }
  if (inbox.entries.length === 0) {
    lines.push('');
    lines.push('（队列为空：没有需要判断的事实）');
  } else {
    for (const severity of INBOX_SEVERITIES) {
      const group = inbox.entries.filter((entry) => entry.severity === severity);
      if (group.length === 0) continue;
      lines.push('');
      lines.push(`${INBOX_SEVERITY_LABEL[severity]}：${group.length} 条`);
      for (const entry of group) {
        const age = entry.ageDays === null ? '年龄未知' : `${entry.ageDays} 天`;
        lines.push(`  - [${entry.type}] ${entry.versionName} · ${entry.message}`);
        lines.push(`      entity=${entry.entityId}  年龄=${age}`);
        lines.push(`      关闭：${entry.closeHint}`);
      }
    }
  }
  lines.push(...renderResolved(inbox.resolved));
  return lines.join('\n');
}

const CATCHUP_SECTION_LABEL: Record<CatchupSection, string> = {
  work: '工作',
  judgment: '判断',
  acceptance: '验收',
  risk: '风险',
  agent: 'Agent 活动',
  delivery: '交付',
  promise: '承诺',
};

/** 增量包文本：只排版 catchup/v1，不重算 code、严重度或排序。 */
function renderCatchup(catchup: Catchup, anchor: CatchupAnchor): string {
  const lines: string[] = [];
  lines.push(
    `增量包：${catchup.schemaVersion} · revision ${catchup.revision} · 生成于 ${catchup.generatedAt}`,
  );
  lines.push(
    `窗口：(${catchup.window.sinceRevision}, ${catchup.window.currentRevision}] · 事件 ${catchup.window.eventCount} 条` +
      (anchor.source === 'explicit' ? '' : ` · ${catchupAnchorNote(anchor)}`),
  );
  lines.push(`版本：${catchup.versionId ?? '全部'}`);
  lines.push(
    `未归类：${catchup.unknown.unclassifiedEvents} 条` +
      (catchup.unknown.unclassifiedTypes.length === 0
        ? ''
        : `（${catchup.unknown.unclassifiedTypes.join('、')}）`),
  );
  for (const section of CATCHUP_SECTIONS) {
    const result = catchup.sections[section];
    lines.push('');
    lines.push(
      `【${CATCHUP_SECTION_LABEL[section]}】${result.entries.length}/${result.total} 条` +
        (result.truncated ? '（已截断，--limit 调整）' : ''),
    );
    if (result.entries.length === 0) {
      lines.push('  （无）');
      continue;
    }
    for (const entry of result.entries) {
      lines.push(`  - [${entry.severity}] ${entry.code} · ${entry.message}`);
      lines.push(
        `      entity=${entry.entityId}` +
          (entry.entityName === null ? '' : `（${entry.entityName}）`) +
          `  revision ${entry.firstRevision}..${entry.lastRevision}  事件 ${entry.eventIds.length}`,
      );
      lines.push(`      下一步：${entry.nextStep}`);
    }
  }
  lines.push('');
  lines.push(`下一步（前 ${catchup.next.length} 条）：`);
  if (catchup.next.length === 0) {
    lines.push('  （无）');
  } else {
    catchup.next.forEach((entry, index) => {
      lines.push(
        `  ${index + 1}. [${entry.severity}] ${entry.section}/${entry.code} · ${entry.message}`,
      );
      lines.push(`     ${entry.command ?? entry.todo ?? entry.nextStep}`);
    });
  }
  return lines.join('\n');
}

function reportScopeLabel(checkpoint: ReportCheckpoint): string {
  return checkpoint.versionId === null ? '项目级' : `版本 ${checkpoint.versionId}`;
}

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

/** 汇报列表：只读历史快照，最新在前；不重算任何计数。 */
function renderReportList(checkpoints: readonly ReportCheckpoint[]): string {
  const lines: string[] = [`汇报快照：${checkpoints.length} 条（最新在前）`];
  if (checkpoints.length === 0) {
    lines.push('  （无）先记录：rdhub report record --label <标签> --reason <原因>');
    return lines.join('\n');
  }
  for (const checkpoint of [...checkpoints].reverse()) {
    const counts = checkpoint.snapshot.counts;
    lines.push(
      `  - ${checkpoint.reportId}  r${checkpoint.snapshot.revision}  ${checkpoint.label}  [${reportScopeLabel(checkpoint)}]`,
    );
    lines.push(
      `      完成 ${counts.completed} · 进行中 ${counts.inProgress} · 阻塞 ${counts.blocked} · 未知 ${counts.unknown} · 开放风险 ${counts.openRisks} · 严重缺陷 ${counts.severeDefects}`,
    );
  }
  return lines.join('\n');
}

/** 单份汇报：快照原文 + 记录元信息；不按当前项目重算。 */
function renderReportSnapshot(checkpoint: ReportCheckpoint): string {
  const snapshot = checkpoint.snapshot;
  const counts = snapshot.counts;
  return [
    `汇报快照：${checkpoint.label}（${checkpoint.reportId}）`,
    `  范围：${reportScopeLabel(checkpoint)} · 协议 ${snapshot.schemaVersion}`,
    `  revision：${snapshot.revision} · 周期 (${snapshot.period.fromRevision}, ${snapshot.period.toRevision}] · 生成于 ${snapshot.generatedAt}`,
    `  记录：r${checkpoint.projectRevision} · ${checkpoint.actorId}（${checkpoint.actorType}）· ${checkpoint.recordedAt}`,
    `  原因：${checkpoint.reason ?? '（无）'}`,
    `  进度：${formatPercent(snapshot.progress.value)} · 策略 ${snapshot.progress.strategyVersion}`,
    `  计数：完成 ${counts.completed} · 进行中 ${counts.inProgress} · 阻塞 ${counts.blocked} · 未知 ${counts.unknown} · 开放风险 ${counts.openRisks} · 严重缺陷 ${counts.severeDefects}`,
    `  质量门：${
      snapshot.qualityGate.passed
        ? '通过'
        : `未通过（严重缺陷 ${snapshot.qualityGate.openSevereDefectCount}）`
    }`,
  ].join('\n');
}

const REPORT_COUNT_LABELS: ReadonlyArray<[keyof ReportDiff['counts']['delta'], string]> = [
  ['completed', '完成'],
  ['inProgress', '进行中'],
  ['blocked', '阻塞'],
  ['unknown', '未知'],
  ['openRisks', '开放风险'],
  ['severeDefects', '严重缺陷'],
];

/** 两份汇报的差异：直接排版 diffReportSnapshots，不在 CLI 重算。 */
function renderReportDiff(diff: ReportDiff): string {
  const lines: string[] = [
    `汇报对比：r${diff.period.fromRevision} → r${diff.period.toRevision} · 范围 ${
      diff.scope.versionId ?? '项目级'
    } · ${diff.changed ? '有变化' : '无变化'}`,
  ];
  lines.push(
    `  进度：${formatPercent(diff.progress.before)} → ${formatPercent(diff.progress.after)}（${
      diff.progress.delta === null
        ? '未知'
        : `${formatSigned(Math.round(diff.progress.delta * 10000) / 100)}%`
    }）`,
  );
  for (const [key, label] of REPORT_COUNT_LABELS) {
    lines.push(
      `  ${label}：${diff.counts.before[key]} → ${diff.counts.after[key]}（${formatSigned(
        diff.counts.delta[key],
      )}）`,
    );
  }
  lines.push(
    `  集合差异：完成 +${diff.completed.added.length}/-${diff.completed.removed.length}` +
      ` · 进行中 +${diff.inProgress.added.length}/-${diff.inProgress.removed.length}` +
      ` · 阻塞 +${diff.blocked.added.length}/-${diff.blocked.removed.length}` +
      ` · 未知 +${diff.unknown.added.length}/-${diff.unknown.removed.length}`,
  );
  lines.push(
    `  风险 +${diff.openRisks.added.length}/-${diff.openRisks.removed.length}` +
      ` · 严重缺陷 +${diff.severeDefects.added.length}/-${diff.severeDefects.removed.length}`,
  );
  lines.push(
    `  质量门：${diff.qualityGate.before ? '通过' : '未通过'} → ${
      diff.qualityGate.after ? '通过' : '未通过'
    }${diff.qualityGate.changed ? '（变化）' : ''}`,
  );
  return lines.join('\n');
}

/** 从命令返回的事件里取 reportId；旧服务端不返回 payload 时显式为 null。 */
function reportIdOfCommandEvents(events: readonly unknown[]): string | null {
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue;
    const payload = (event as { payload?: unknown }).payload;
    if (payload === null || typeof payload !== 'object') continue;
    const reportId = (payload as { reportId?: unknown }).reportId;
    if (typeof reportId === 'string' && reportId.length > 0) return reportId;
  }
  return null;
}

const AGENDA_OVERFLOW_LABEL: Record<AgendaOverflowReason, string> = {
  bundle_limit: 'bundle 上限',
  entry_limit: '每 bundle 条目上限',
};

/** 判断议程的人读分节：bundle 顺序、主类型与选项都由核心固定，这里只排版。 */
function renderAgenda(agenda: Agenda): string {
  const lines: string[] = [];
  lines.push(
    `判断议程：${agenda.schemaVersion} · revision ${agenda.revision} · 生成于 ${agenda.generatedAt}`,
  );
  lines.push(`版本：${agenda.versionId === null ? '全部未取消版本' : agenda.versionId}`);
  lines.push(
    `决定：${agenda.bundles.length}/${agenda.bundleTotal} 个 bundle（条目 ${agenda.counts.bundled} / overflow ${agenda.counts.overflow} / 合计 ${agenda.counts.total}）`,
  );
  if (agenda.bundleTruncated) {
    lines.push(`bundle 已截断：${agenda.bundles.length}/${agenda.bundleTotal}（--limit 调整）`);
  }
  if (agenda.status === 'empty') {
    lines.push('');
    lines.push(`（空：${agenda.note ?? '没有需要判断的事实'}）`);
    return lines.join('\n');
  }
  for (const bundle of agenda.bundles) {
    lines.push('');
    lines.push(`【${bundle.severity}】${bundle.title}`);
    lines.push(
      `  bundle=${bundle.bundleId}  target=${bundle.target.kind}:${bundle.target.id}  版本=${bundle.versionName}`,
    );
    lines.push(
      `  主类型=${bundle.type}  条目=${bundle.entries.length}/${bundle.entryTotal}${
        bundle.entryTruncated ? '（已截断）' : ''
      }`,
    );
    if (bundle.otherVersions.length > 0) {
      lines.push(
        `  其它版本：${bundle.otherVersions
          .map((entry) => `${entry.versionName}（${entry.entryCount}）`)
          .join('、')}`,
      );
    }
    for (const entry of bundle.entries) {
      lines.push(`  - [${entry.type}·${entry.severity}] ${entry.message}`);
      lines.push(`      关闭：${entry.closeHint}`);
    }
    if (bundle.options.length > 0) {
      lines.push(
        `  选项：${bundle.options.length}/${bundle.optionTotal}${
          bundle.optionTruncated ? '（已截断）' : ''
        }`,
      );
      bundle.options.forEach((option, index) => {
        const text = option.command ?? option.note ?? '（无说明）';
        lines.push(
          `    ${index}. ${option.label}：${text}${option.irreversible ? '（不可逆）' : ''}`,
        );
      });
    }
    lines.push(
      `  推荐：${
        bundle.recommended === null
          ? `无（${bundle.recommendationReason}）`
          : `${bundle.recommended.label} → ${bundle.recommended.command}`
      }`,
    );
  }
  if (agenda.overflow.length > 0) {
    lines.push('');
    lines.push(`显式 overflow：${agenda.overflow.length} 条（没有丢弃）`);
    for (const entry of agenda.overflow) {
      lines.push(
        `  - [${AGENDA_OVERFLOW_LABEL[entry.reason]}] ${entry.target.kind}:${entry.target.id} · ${entry.type} · ${entry.versionName}`,
      );
    }
  }
  return lines.join('\n');
}

/** 并行建议的人读分节：波次与各分节的顺序都来自 core，这里只排版。 */
function renderParallel(projection: WorkParallelProjection): string {
  const lines: string[] = [];
  lines.push(
    `并行建议：${projection.schemaVersion} · 版本 ${projection.version.name}（${projection.version.id}） · revision ${projection.revision} · 生成于 ${projection.generatedAt}`,
  );
  lines.push(`租约判断时间：${projection.now}`);
  lines.push(
    `边界：${projection.boundary.statement}（advisory=${projection.boundary.advisory} · lock=${projection.boundary.lock} · gate=${projection.boundary.gate}）`,
  );
  const counts = projection.counts;
  lines.push(
    `计数：叶子 ${counts.leaves} · 排除 ${counts.excluded}（完成 ${counts.completed} / 取消 ${counts.cancelled}） · review ${counts.review} · occupied ${counts.occupied} · blocked ${counts.blocked} · 可开工 ${counts.assignable} · 有冲突 ${counts.conflicted} · 未声明路径 ${counts.undeclared} · 波次 ${counts.waves}`,
  );

  if (projection.waves.length === 0) {
    lines.push('');
    lines.push('波次：无（没有可开工事项）');
  }
  for (const wave of projection.waves) {
    lines.push('');
    lines.push(
      `波次 ${wave.wave}（${wave.items.length}/${wave.total}${wave.truncated ? '，已截断' : ''}）`,
    );
    for (const item of wave.items) {
      const paths = item.pathsDeclared
        ? item.paths.length === 0
          ? '已声明但为空'
          : item.paths.join(', ')
        : '未声明';
      lines.push(`  - ${item.itemName}（${item.itemId}） · ${item.status} · 路径：${paths}`);
      if (item.dependsOn.length > 0) lines.push(`      依赖：${item.dependsOn.join(', ')}`);
      if (item.conflicts.length > 0) lines.push(`      冲突：${item.conflicts.join(', ')}`);
      for (const reason of item.reasons) {
        if (
          reason.code === 'path_conflict' ||
          reason.code === 'unknown_footprint' ||
          reason.code === 'unknown_footprint_cross_system' ||
          reason.code === 'empty_paths'
        ) {
          lines.push(`      说明：${reason.message}`);
        }
      }
    }
  }

  function pushSection<T>(
    title: string,
    section: { entries: T[]; total: number; truncated: boolean },
    render: (entry: T) => string[],
  ): void {
    if (section.total === 0) return;
    lines.push('');
    lines.push(
      `${title}（${section.entries.length}/${section.total}${section.truncated ? '，已截断' : ''}）`,
    );
    for (const entry of section.entries) lines.push(...render(entry));
  }

  pushSection('冲突', projection.conflicts, (conflict) => {
    const shared = conflict.paths.length > 0 ? ` · 共享路径：${conflict.paths.join(', ')}` : '';
    const systems =
      conflict.systemIds.length > 0 ? ` · 系统：${conflict.systemIds.join(', ')}` : '';
    return [
      `  - [${conflict.kind}] ${conflict.itemIds[0]} ↔ ${conflict.itemIds[1]}${shared}${systems}`,
    ];
  });
  pushSection('occupied', projection.occupied, (item) => {
    const facts: string[] = [];
    if (item.lease !== null) {
      facts.push(
        `租约 ${item.lease.leaseId} · 持有人 ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt}`,
      );
    }
    if (item.openRound !== null) {
      facts.push(`回合 ${item.openRound.roundId} · ${item.openRound.intent}`);
    }
    return [
      `  - ${item.itemName}（${item.itemId}） · ${item.status}`,
      `      ${facts.join('；')}`,
    ];
  });
  pushSection('review 待判断', projection.review, (item) => [
    `  - ${item.itemName}（${item.itemId}）`,
  ]);
  pushSection('blocked', projection.blocked, (item) => [
    `  - ${item.itemName}（${item.itemId}）`,
    ...item.reasons.map((reason) => `      ${reason.message}`),
  ]);
  pushSection('excluded', projection.excluded, (item) => [
    `  - ${item.itemName}（${item.itemId}） · ${item.status}`,
  ]);
  pushSection('warnings', projection.warnings, (warning) => [
    `  - [${warning.code}] ${warning.message}`,
  ]);
  return lines.join('\n');
}

/** 班次建议的人读分节：班次头、事项、冲突 / 占用 / 待审查分组；顺序都来自 core。 */
function renderShift(plan: WorkShiftProjection): string {
  const lines: string[] = [];
  lines.push(
    `班次建议：${plan.schemaVersion} · 版本 ${plan.version.name}（${plan.version.id}） · revision ${plan.revision} · 生成于 ${plan.generatedAt}`,
  );
  lines.push(`班次 id：${plan.shiftId ?? '无（empty）'} · 波次：${plan.wave ?? '无'} · 状态：${plan.status}`);
  lines.push(`租约判断时间：${plan.now}`);
  lines.push(
    `边界：${plan.boundary.statement}（advisory=${plan.boundary.advisory} · lock=${plan.boundary.lock} · gate=${plan.boundary.gate}）`,
  );
  const counts = plan.counts;
  lines.push(
    `计数：叶子 ${counts.leaves} · 排除 ${counts.excluded}（完成 ${counts.completed} / 取消 ${counts.cancelled}） · review ${counts.review} · occupied ${counts.occupied} · blocked ${counts.blocked} · 可开工 ${counts.assignable} · 波次 ${counts.waves}`,
  );
  lines.push(
    `班次计数：成员 ${counts.members} · 有冲突 ${counts.memberConflicted} · 租约 ${counts.leased} · 开放回合 ${counts.roundOpen} · 契约 ${counts.contracted} · 验收通过 ${counts.accepted} · 需人判断 ${counts.decisions} · 停止条件 ${counts.stops}`,
  );

  if (plan.status === 'empty') {
    lines.push('');
    lines.push('班次：empty（没有可开工波次，不伪造空班次）');
    for (const stop of plan.stops.entries) {
      if (stop.code === 'empty') lines.push(`  - ${stop.message}`);
    }
  } else {
    lines.push('');
    lines.push(
      `事项（${plan.shift.entries.length}/${plan.shift.total}${plan.shift.truncated ? '，已截断' : ''}）`,
    );
    for (const item of plan.shift.entries) {
      const paths = item.pathsDeclared
        ? item.paths.length === 0
          ? '已声明但为空'
          : item.paths.join(', ')
        : '未声明';
      lines.push(
        `  - ${item.itemName}（${item.itemId}） · ${item.status} · 波次 ${item.wave} · 路径：${paths}`,
      );
      if (item.dependsOn.length > 0) lines.push(`      依赖：${item.dependsOn.join(', ')}`);
      if (item.conflicts.length > 0) lines.push(`      冲突：${item.conflicts.join(', ')}`);
      const gate = item.gate;
      lines.push(
        `      验收门禁：${gate.accepted ? '通过' : '未通过'} · 条件 ${gate.met}/${gate.criteria} met（必要 ${gate.required} · 未满足 ${gate.unmet} · 未知 ${gate.unknown}） · 证据 ${gate.evidence}`,
      );
      if (gate.unmetRequired.length > 0) {
        lines.push(`      未满足必要条件：${gate.unmetRequired.join(', ')}`);
      }
      for (const reason of gate.reasons) lines.push(`      验收说明：${reason}`);
      lines.push(
        `      租约：${
          item.lease === null
            ? '无'
            : `${item.lease.leaseId} · 持有人 ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt}`
        }`,
      );
      lines.push(
        `      开放回合：${
          item.openRound === null
            ? '无'
            : `${item.openRound.roundId} · ${item.openRound.intent} · 开启于 ${item.openRound.openedAt}`
        }`,
      );
      lines.push(
        `      契约：${item.contract === 'none' ? 'none' : `open（${item.contractId}）`}`,
      );
      lines.push(`      预期人判断：[${item.decision}]`);
      lines.push(`      原因：${item.reasons.join(', ')}`);
      if (item.stops.length > 0) lines.push(`      停止：${item.stops.join(', ')}`);
    }
  }

  function pushSection<T>(
    title: string,
    section: { entries: T[]; total: number; truncated: boolean },
    render: (entry: T) => string[],
  ): void {
    if (section.total === 0) return;
    lines.push('');
    lines.push(
      `${title}（${section.entries.length}/${section.total}${section.truncated ? '，已截断' : ''}）`,
    );
    for (const entry of section.entries) lines.push(...render(entry));
  }

  pushSection('预期人判断', plan.decisions, (decision) => [
    `  - [${decision.code}] ${decision.message} · ${decision.itemIds.join(', ')}`,
  ]);
  pushSection('原因', plan.reasons, (reason) => [
    `  - [${reason.code}] ${reason.message} · ${reason.itemIds.join(', ')}`,
  ]);
  pushSection('停止条件', plan.stops, (stop) => [`  - [${stop.code}] ${stop.message}`]);
  pushSection('冲突', plan.conflicts, (conflict) => {
    const shared = conflict.paths.length > 0 ? ` · 共享路径：${conflict.paths.join(', ')}` : '';
    const systems =
      conflict.systemIds.length > 0 ? ` · 系统：${conflict.systemIds.join(', ')}` : '';
    return [
      `  - [${conflict.kind}] ${conflict.itemIds[0]} ↔ ${conflict.itemIds[1]}${shared}${systems}`,
    ];
  });
  pushSection('occupied', plan.occupied, (item) => {
    const facts: string[] = [];
    if (item.lease !== null) {
      facts.push(
        `租约 ${item.lease.leaseId} · 持有人 ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt}`,
      );
    }
    if (item.openRound !== null) {
      facts.push(`回合 ${item.openRound.roundId} · ${item.openRound.intent}`);
    }
    return [
      `  - ${item.itemName}（${item.itemId}） · ${item.status}`,
      `      ${facts.join('；')}`,
    ];
  });
  pushSection('review 待判断', plan.review, (item) => [
    `  - ${item.itemName}（${item.itemId}）`,
  ]);
  pushSection('blocked', plan.blocked, (item) => [
    `  - ${item.itemName}（${item.itemId}）`,
    ...item.reasons.map((reason) => `      ${reason.message}`),
  ]);
  pushSection('excluded', plan.excluded, (item) => [
    `  - ${item.itemName}（${item.itemId}） · ${item.status}`,
  ]);
  pushSection('warnings', plan.warnings, (warning) => [
    `  - [${warning.code}] ${warning.message}`,
  ]);
  return lines.join('\n');
}

/** 班次回执的人读摘要；--json 时才输出完整协议。 */
function renderShiftReport(report: ShiftReport): string {
  const lines: string[] = [];
  const version =
    report.version === null ? '无版本' : `${report.version.name}（${report.version.id}）`;
  lines.push(
    `班次回执：${report.schemaVersion} · ${version} · revision ${report.revision} · 生成于 ${report.generatedAt}`,
  );
  lines.push(
    `状态：${report.status} · 班次：${report.shiftId ?? '无'} · 波次：${report.wave ?? '无'}`,
  );
  lines.push(`边界：${report.boundary.statement}`);
  if (report.note !== null) lines.push(`说明：${report.note}`);
  if (report.proposal !== null) {
    const p = report.proposal;
    lines.push(
      `提案：${p.proposalId} · ${p.status} · 基线 ${p.baselineRevision} · 提出于 ${p.projectRevision} · 应用：${p.appliedRevision ?? '未应用'} · 命令 ${p.commandCount}`,
    );
  }
  if (report.status !== 'applied') return lines.join('\n');

  const counts = report.counts;
  lines.push(
    `计数：成员 ${counts.items} · 已认领 ${counts.claimed} · 回合 开 ${counts.roundsOpened} / 关 ${counts.roundsClosed} / 仍开 ${counts.roundsOpen} · 未决 ${counts.pending} · 偏差 ${counts.deviations}（blocking ${counts.deviationsBlocking} · 未确认 ${counts.deviationsUnacknowledged}） · 验收通过 ${counts.accepted} · 发现 ${counts.findings} · 问询 ${counts.inquiries}（blocking ${counts.inquiriesBlocking}） · 租约 ${counts.leases} · 后续提案 ${counts.proposalsAfter} · closeout ${counts.closeout}`,
  );

  const pushSection = <T>(
    title: string,
    section: { entries: T[]; total: number; truncated: boolean },
    render: (entry: T) => string[],
  ): void => {
    if (section.total === 0) return;
    lines.push('');
    lines.push(
      `${title}（${section.entries.length}/${section.total}${section.truncated ? '，已截断' : ''}）`,
    );
    for (const entry of section.entries) lines.push(...render(entry));
  };

  pushSection('成员', report.items, (item) => {
    const rounds = item.rounds;
    const deviations =
      item.deviations === null
        ? '未知'
        : `${item.deviations.total}（blocking ${item.deviations.blocking} · 未确认 ${item.deviations.unacknowledged}）`;
    const acceptance =
      item.acceptance === null
        ? '未知'
        : item.acceptance.accepted
          ? '可完成'
          : `未通过（未满足必要 ${item.acceptance.unmetRequired.length}）`;
    return [
      `  - ${item.itemName ?? '（不可读）'}（${item.itemId}） · ${item.status ?? '未知'} · 来源 认领 ${item.sources.claimed} / 开回合 ${item.sources.roundsOpened}`,
      `      回合：开 ${rounds.opened} · 关 ${rounds.closed} · 仍开 ${rounds.open} · 窗口事实 ${rounds.facts}`,
      `      未决：${item.pending ?? '未知'} · 偏差：${deviations} · 验收：${acceptance}`,
      `      租约：${
        item.lease === null
          ? '无'
          : `${item.lease.leaseId} · ${item.lease.holder}（${item.lease.holderType}） · 会话 ${item.lease.session} · 到期 ${item.lease.expiresAt}`
      } · 发现 ${item.findings} · 问询 ${item.inquiries} · 后续提案 ${item.proposalsAfter}`,
    ];
  });
  pushSection('未决问题', report.pending, (entry) => [
    `  - [${entry.source}] ${entry.question}（事项 ${entry.itemId} · ${entry.id}）`,
  ]);
  pushSection('未确认契约偏差', report.deviations, (entry) => [
    `  - [${entry.severity}] ${entry.code} · 事项 ${entry.itemId} · ${entry.entityId}`,
    `      ${entry.message}`,
    `      关闭：${entry.closeHint}`,
  ]);
  pushSection('开放发现', report.findings, (entry) => [
    `  - ${entry.findingId} · 事项 ${entry.itemId} · 条件 ${entry.criterionId} · ${entry.findingStatus}`,
    `      ${entry.note}`,
  ]);
  pushSection('开放问询', report.inquiries, (entry) => [
    `  - ${entry.inquiryId} · ${entry.scope}${
      entry.scopeId === null ? '' : ` ${entry.scopeId}`
    } · ${entry.blocking ? 'blocking' : '非 blocking'}`,
    `      ${entry.question}`,
  ]);
  pushSection('有效租约', report.leases, (entry) => [
    `  - ${entry.itemId} · ${entry.leaseId} · ${entry.holder}（${entry.holderType}） · 会话 ${entry.session} · 到期 ${entry.expiresAt}`,
  ]);
  pushSection('班次之后的提案', report.after, (entry) => [
    `  - ${entry.proposalId} · ${entry.status} · 变更集 ${entry.planId} · 基线 ${entry.baselineRevision} · 提出于 ${entry.projectRevision} · 应用：${entry.appliedRevision ?? '未应用'}`,
  ]);
  pushSection('closeout（只提示可逆命令）', report.closeout, (entry) => [
    `  - [${entry.code}] ${entry.message} · ${entry.itemIds.join(', ')}`,
    ...entry.commands.map((command) => `      ${command}`),
  ]);
  return lines.join('\n');
}

/** 班次上下文的人读摘要；--json 时才输出完整协议。 */
function renderShiftContext(context: ShiftContext): string {
  const lines: string[] = [];
  lines.push(
    `班次上下文：${context.version.name}（${context.version.id}）  (${context.schemaVersion})`,
  );
  lines.push(
    `  revision：${context.revision}（草案基线必须是 ${context.baseRevision}）  生成：${context.generatedAt}`,
  );
  lines.push(
    `  班次：${context.shiftId ?? '无（empty）'} · 波次 ${context.wave ?? '无'} · 状态 ${context.status}`,
  );
  lines.push(`  边界：${context.boundary.statement}`);
  lines.push(`  只读：${context.boundary.readOnly} · 写入 ${context.boundary.writes.length}`);
  const counts = context.counts;
  lines.push(
    `  计数：成员 ${counts.members} · 有冲突 ${counts.memberConflicted} · 租约 ${counts.leased} · 开放回合 ${counts.roundOpen} · 契约 ${counts.contracted} · 需人判断 ${counts.decisions}`,
  );
  lines.push(
    `  事实 ref：${context.factCounts.kept}/${context.factCounts.total}${
      context.factTruncation.truncated ? '（已截断）' : ''
    }`,
  );
  for (const section of context.factTruncation.sections) {
    if (!section.truncated && section.sourceCapped !== true) continue;
    lines.push(
      `    ${section.kind}：${section.kept}/${section.total}（上限 ${section.limit}${
        section.sourceCapped === true ? ' · 上游已封顶' : ''
      }）`,
    );
  }
  for (const fact of context.facts) {
    lines.push(
      `    - ${fact.ref}  ${fact.label}${fact.detail === null ? '' : ` · ${fact.detail}`}`,
    );
  }
  lines.push(
    `  草案合同：${context.draft.schemaVersion} · 只允许 ${context.draft.operations.join(' / ')}`,
  );
  lines.push(`  禁止：${context.draft.forbidden.join(' / ')}`);
  lines.push(`  顺序：${context.draft.ordering}`);
  lines.push(`  预演：${context.draft.check}`);
  return lines.join('\n');
}

/** 并行上下文的人读摘要；--json 时才输出完整协议。 */
function renderParallelContext(context: ParallelContext): string {
  const lines: string[] = [];
  lines.push(
    `并行上下文：${context.version.name}（${context.version.id}）  (${context.schemaVersion})`,
  );
  lines.push(
    `  revision：${context.revision}（草案基线必须是 ${context.baseRevision}）  生成：${context.generatedAt}`,
  );
  lines.push(
    `  交付：${context.version.description.length === 0 ? '（为空）' : context.version.description}`,
  );
  lines.push(`  边界：${context.boundary.statement}`);
  lines.push(`  路径：${context.boundary.pathIntent}`);
  const counts = context.counts;
  lines.push(
    `  计数：叶子 ${counts.leaves} · 排除 ${counts.excluded} · review ${counts.review} · occupied ${counts.occupied} · blocked ${counts.blocked} · 可开工 ${counts.assignable} · 冲突事项 ${counts.conflicted} · 未声明路径 ${counts.undeclared} · 波次 ${counts.waves}`,
  );
  for (const wave of context.waves) {
    lines.push(
      `  波次 ${wave.wave}（${wave.items.length}/${wave.total}${wave.truncated ? '，已截断' : ''}）`,
    );
    for (const item of wave.items) {
      const paths = item.pathsDeclared
        ? item.paths.length === 0
          ? '已声明但为空'
          : item.paths.join(', ')
        : '未声明';
      lines.push(`    - ${item.itemName}（${item.itemId}） · 路径：${paths}`);
    }
  }
  if (context.conflicts.total > 0) {
    lines.push(
      `  冲突（${context.conflicts.entries.length}/${context.conflicts.total}${context.conflicts.truncated ? '，已截断' : ''}）：`,
    );
    for (const conflict of context.conflicts.entries) {
      lines.push(
        `    - [${conflict.kind}] ${conflict.itemIds[0]} ↔ ${conflict.itemIds[1]}${
          conflict.paths.length === 0 ? '' : ` · ${conflict.paths.join(', ')}`
        }`,
      );
    }
  }
  lines.push(
    `  事实 ref：${context.factCounts.kept}/${context.factCounts.total}${context.factTruncation.truncated ? '（已截断）' : ''}`,
  );
  for (const fact of context.facts) {
    lines.push(
      `    - ${fact.ref}  ${fact.label}${fact.detail === null ? '' : ` · ${fact.detail}`}`,
    );
  }
  lines.push(
    `  草案合同：${context.draft.schemaVersion} · 只允许 ${context.draft.operations.join(' / ')}`,
  );
  lines.push(`  禁止：${context.draft.forbidden.join(' / ')}`);
  lines.push(`  预演：${context.draft.check}`);
  lines.push(`  成案：${context.draft.propose}`);
  return lines.join('\n');
}

/** 判断案件的人读分节：固定分节、单目标；规则与排序都来自 core。 */
function renderCase(judgment: Case): string {
  const lines: string[] = [];
  lines.push(
    `判断案件：${judgment.schemaVersion} · revision ${judgment.revision} · 生成于 ${judgment.generatedAt}`,
  );
  lines.push(`项目：${judgment.projectId}`);
  if (judgment.status === 'empty') {
    lines.push('');
    lines.push(`（${judgment.note ?? '没有待判断事实'}）`);
    return lines.join('\n');
  }

  const proposal = judgment.proposal;
  if (proposal !== null) {
  lines.push('');
  lines.push(`【提案】${proposal.factId}`);
  lines.push(`  原因：${proposal.reason}`);
  lines.push(`  意图：${proposal.intent ?? '（未记录）'}`);
  lines.push(
    `  状态：${proposal.status}${proposal.approvedNotApplied ? '（已批准未应用）' : ''}${
      proposal.expired ? ' · 基线已过期' : ''
    }`,
  );
  lines.push(
    `  基线：revision ${proposal.baselineRevision} · 记录于 revision ${proposal.proposedRevision} · 当前 revision ${proposal.currentRevision}`,
  );
  lines.push(`  记录时间：${proposal.proposedAt}`);

  lines.push('');
  lines.push(
    `【命令】${proposal.commands.length}/${proposal.commandTotal}${
      proposal.commandTruncated ? '（已截断）' : ''
    }`,
  );
  if (proposal.commands.length === 0) {
    lines.push('  （无）');
  } else {
    for (const command of proposal.commands) {
      lines.push(
        `  ${command.index + 1}. [${command.type}]${
          command.irreversible ? ' 不可逆' : ''
        } ${command.summary}${command.summaryTruncated ? '（摘要已截断）' : ''}`,
      );
    }
  }

  const checks = proposal.checks;
  lines.push('');
  lines.push(
    `【检查】blocking ${checks.blocking} / warning ${checks.warning} · 明细 ${checks.kept}/${checks.total}${
      checks.truncated ? '（已截断）' : ''
    }`,
  );
  if (checks.findings.length === 0) {
    lines.push('  （无）');
  } else {
    for (const finding of checks.findings) {
      const where = [
        finding.commandIndex === null ? null : `命令 ${finding.commandIndex + 1}`,
        finding.entityId === null ? null : finding.entityId,
      ].filter((part): part is string => part !== null);
      lines.push(
        `  - [${finding.severity}] ${finding.factId}：${finding.message}${
          finding.messageTruncated ? '（已截断）' : ''
        }${where.length === 0 ? '' : `（${where.join(' · ')}）`}`,
      );
    }
  }

  const diff = proposal.diff;
  lines.push('');
  lines.push(
    `【diff】+${diff.added} ~${diff.updated} -${diff.removed} · ${diff.facts
      .map((fact) => fact.factId)
      .join(' / ')}`,
  );
  }

  if (judgment.risk !== null) {
    const risk = judgment.risk;
    lines.push('');
    lines.push(`【风险】${risk.factId} · ${risk.name}`);
    lines.push(
      `  状态：${risk.status}${risk.open ? '' : '（已关闭）'} · 严重度：${risk.severity ?? '未知'}`,
    );
    lines.push(`  负责人：${risk.owner ?? '（无）'} · 应对：${risk.mitigation ?? '（无）'}`);
    lines.push(`  处置：${risk.dispositionTotal} 条 · 状态：${risk.dispositionStatus}`);
    if (risk.disposition !== null) {
      lines.push(
        `  最新：${risk.disposition.decision ?? '未知'}${
          risk.disposition.reason === null ? '' : `：${risk.disposition.reason}`
        }${
          risk.disposition.reviewAt === null
            ? ''
            : `（复核点 ${risk.disposition.reviewAt}）`
        } · r${risk.disposition.projectRevision}`,
      );
    }
    lines.push('  处置 ≠ 关闭：不改变风险状态、验收、依赖或 ready；不提供完成 / 取消。');
  }

  if (judgment.delivery !== null) {
    const delivery = judgment.delivery;
    lines.push('');
    lines.push(
      `【交付】${delivery.factId} · ${delivery.versionName}（${delivery.versionStatus}）`,
    );
    lines.push(`  ship：${delivery.shipState}${delivery.shipCurrent ? '（当前有效）' : ''}`);
    lines.push(
      `  完成策略：${
        delivery.policy.empty
          ? '未定义'
          : delivery.policy.satisfied
            ? '已满足'
            : `未满足 ${delivery.policy.unmetTotal}`
      }`,
    );
    if (delivery.latest !== null) {
      lines.push(
        `  最新裁决：${delivery.latest.decision ?? '未知'}${
          delivery.latest.reason === null ? '' : `：${delivery.latest.reason}`
        } · r${delivery.latest.projectRevision}`,
      );
    }
    lines.push('  交付裁决只记录 delivery.recorded：不自动完成版本，版本完成仍走原门禁。');
  }

  lines.push('');
  if (judgment.agenda === null) {
    lines.push('【判断台】不在判断台：没有可复用的严重度与关闭方式');
  } else {
    const agenda = judgment.agenda;
    lines.push(`【判断台】${agenda.factId} · ${agenda.severity} · ${agenda.type}`);
    lines.push(`  标题：${agenda.title}`);
    lines.push(
      `  条目：${agenda.kept}/${agenda.entryTotal}${agenda.truncated ? '（已截断）' : ''}`,
    );
    for (const entry of agenda.entries) {
      lines.push(`  - [${entry.type}·${entry.severity}] ${entry.message}`);
      lines.push(`      关闭：${entry.closeHint}`);
    }
    lines.push(
      `  判断台推荐：${
        agenda.recommended === null
          ? `无（${agenda.recommendationReason}）`
          : `${agenda.recommended.label} → ${agenda.recommended.command}`
      }`,
    );
  }

  lines.push('');
  lines.push('【选项与后果】');
  for (const option of judgment.options) {
    lines.push(
      `  ${option.label}：${option.command ?? '（无命令）'}${
        option.irreversible ? '（不可逆）' : ''
      }`,
    );
    lines.push(`     后果：${option.consequence}`);
  }

  lines.push('');
  lines.push(`【未知】${judgment.unknowns.length} 项`);
  if (judgment.unknowns.length === 0) {
    lines.push('  （无）');
  } else {
    for (const unknown of judgment.unknowns) {
      lines.push(
        `  - ${unknown.code}：${unknown.message}${
          unknown.factIds.length === 0 ? '' : `（依据：${unknown.factIds.join(', ')}）`
        }`,
      );
    }
  }

  lines.push('');
  if (judgment.recommendation === null) {
    lines.push('【保守建议】无');
  } else {
    const recommendation = judgment.recommendation;
    lines.push(
      `【保守建议】${recommendation.label}${
        recommendation.command === null ? '（无命令）' : ` → ${recommendation.command}`
      }`,
    );
    lines.push(`  理由：${recommendation.reason}`);
    lines.push(`  依据：${recommendation.factIds.join(', ')}`);
  }
  return lines.join('\n');
}

/** 案件叙事的人读分节：固定标注「材料，不是裁决」，每条论证都带引用。 */
function renderCaseNarrative(narrative: CaseNarrativeReport): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(`【论证】${narrative.notice}（${narrative.schemaVersion}）`);
  narrative.claims.forEach((claim, index) => {
    lines.push(`  ${index + 1}. ${claim.text}`);
    lines.push(`      引用：${claim.cites.join(', ')}`);
  });
  if (narrative.warning !== null) {
    lines.push(`  叙事推荐：不采纳 ${narrative.warning.optionKey}（${narrative.warning.optionLabel}）`);
    lines.push(`  警告：${narrative.warning.message}`);
    lines.push(
      `  核心建议保持不变：${narrative.warning.coreRecommendation ?? '无'}`,
    );
  } else {
    lines.push(
      `  叙事推荐：${narrative.recommendedOptionKey ?? '无'}（不替代核心建议）`,
    );
  }
  if (narrative.unknowns.length > 0) {
    lines.push(`  叙事未知：${narrative.unknowns.length} 项`);
    for (const unknown of narrative.unknowns) lines.push(`    - ${unknown}`);
  }
  return lines.join('\n');
}

/** 决定简报的人读输出：只排版核心字段，规则与引用都来自 decision-context/v1。 */
function renderDecisionContext(context: DecisionContext): string {
  const lines: string[] = [];
  const truncationText = (section: keyof DecisionContext['truncation']): string => {
    const meta = context.truncation[section];
    return `${meta.kept}/${meta.total}${meta.truncated ? '（已截断）' : ''}`;
  };

  lines.push(
    `决定简报：${context.schemaVersion} · revision ${context.revision} · 生成于 ${context.generatedAt}`,
  );
  lines.push(
    `目标：${
      context.target === null
        ? '（无）'
        : `${context.target.ref} · ${context.target.name}（${context.target.kind}）`
    }`,
  );
  lines.push(`版本：${context.versionId ?? '全部未取消版本'}`);
  if (context.question !== null) lines.push(`问题：${context.question}`);

  lines.push(`事实：${truncationText('facts')}`);
  if (context.facts.length === 0) lines.push('  （无）');
  for (const fact of context.facts) {
    lines.push(`  - ${fact.ref} [${fact.type}·${fact.severity}] ${fact.message}`);
    lines.push(`      关闭：${fact.closeHint}`);
  }

  lines.push(`选项：${truncationText('options')}（可逆 ${context.counts.reversibleOptions} / 不可逆 ${context.counts.irreversibleOptions} / 缺参数 ${context.counts.optionsWithoutCommand}）`);
  if (context.options.length === 0) lines.push('  （无）');
  context.options.forEach((option, index) => {
    const text = option.command ?? option.note ?? '（无说明）';
    lines.push(
      `  ${index}. ${option.label}${option.irreversible ? '（不可逆）' : ''}：${text}`,
    );
  });
  lines.push(
    `推荐：${
      context.recommendation === null
        ? `无（${context.recommendationReason ?? '没有可推荐的选项'}）`
        : `${context.recommendation.label} → ${context.recommendation.command}（${context.recommendationReason ?? ''}）`
    }`,
  );

  lines.push(`既有决定：${truncationText('priorDecisions')}`);
  if (context.priorDecisions.length === 0) lines.push('  （无）');
  for (const decision of context.priorDecisions) {
    lines.push(
      `  - [${decision.status}] ${decision.ref} ${decision.title ?? decision.question ?? ''} · 选项 ${decision.optionCount} 条 · r${decision.projectRevision}`,
    );
    if (decision.resolution !== null) {
      lines.push(
        `      裁决：${decision.resolution.optionKey}（${decision.resolution.optionLabel}）· 理由：${decision.resolution.reason}`,
      );
    }
  }

  lines.push(`开放问询：${truncationText('openInquiries')}`);
  if (context.openInquiries.length === 0) lines.push('  （无）');
  for (const inquiry of context.openInquiries) {
    lines.push(
      `  - ${inquiry.ref}${inquiry.blocking ? '（阻塞）' : ''} ${inquiry.question} · 选项 ${inquiry.options.length} 条`,
    );
  }

  lines.push(`开放提案：${truncationText('openProposals')}`);
  if (context.openProposals.length === 0) lines.push('  （无）');
  for (const proposal of context.openProposals) {
    lines.push(
      `  - ${proposal.ref} ${proposal.reason} · 命令 ${proposal.commandCount} 条 · 基线 r${proposal.baselineRevision}`,
    );
  }

  lines.push(`草案合同：${context.draftContract.schemaVersion} · 基线 r${context.draftContract.baseRevision}`);
  lines.push(`  必填：${context.draftContract.required.join(' / ')}；title 或 question 至少一个`);
  lines.push(
    `  上限：选项 ${context.draftContract.limits.options} · 单选项命令 ${context.draftContract.limits.optionCommands} · 总命令 ${context.draftContract.limits.totalCommands}`,
  );
  lines.push(`  引用：${context.draftContract.references.join('、') || '（无）'}`);
  lines.push(`  说明：${context.draftContract.note}`);

  lines.push(`提示（全部启发式）：${truncationText('hints')}`);
  for (const hint of context.hints) {
    lines.push(`  - [heuristic] ${hint.code}：${hint.message}`);
  }
  return lines.join('\n');
}

/** 意图上下文的固定分组标签。 */
const INTAKE_KIND_LABEL: Record<IntakeEntityKind, string> = {
  item: '事项',
  system: '系统',
  version: '版本',
  goal: '目标',
  risk: '风险',
};

/** 意图上下文的人读分节：命中分组 + 版本上下文，空态显式说明。 */
function renderIntake(context: IntakeContext): string {
  const lines: string[] = [];
  lines.push(
    `意图上下文：${context.schemaVersion} · revision ${context.revision} · 生成于 ${context.generatedAt}`,
  );
  lines.push(`意图：${context.intent.length === 0 ? '（空）' : context.intent}`);

  if (!context.matched) {
    lines.push('');
    lines.push('未匹配任何实体：只做名称 / 词元 / 标签匹配，不推断语义。');
    lines.push('可补充实体全名，或用 --version <版本> 手动限定版本范围。');
  } else {
    for (const kind of INTAKE_ENTITY_KINDS) {
      const group = context.entities.filter((entry) => entry.kind === kind);
      if (group.length === 0) continue;
      lines.push('');
      lines.push(`${INTAKE_KIND_LABEL[kind]}：${group.length} 个`);
      for (const entry of group) {
        lines.push(`  - ${entry.name}（${entry.id}） 状态=${entry.status}`);
        lines.push(
          `      命中：${entry.matchedTerms.join('、')}（来源 ${entry.matchedBy.join(' / ')}）`,
        );
      }
    }
  }

  lines.push('');
  if (context.version === null) {
    lines.push('版本上下文：（未确定：未命中版本或命中多个版本；可用 --version 手动限定）');
  } else {
    const version = context.version;
    lines.push(`版本上下文：${version.versionName}（${version.versionId}）`);
    lines.push(`  版本预期：${version.expectation ?? '（未设置）'}`);
    lines.push(`  版本目标：${version.goals.length} 个`);
    for (const goal of version.goals) {
      lines.push(`    - ${goal.name}（${goal.id}） 状态=${goal.status}`);
    }
    lines.push(`  开放风险：${version.openRisks.length} 条`);
    for (const risk of version.openRisks) {
      const severity = risk.severity ?? '未知';
      lines.push(
        `    - ${risk.name}（${risk.id}） 严重度=${severity} 应对=${
          risk.mitigation ?? '（未设置）'
        }`,
      );
    }
    lines.push(`  未确认问题：${version.unconfirmedQa.length} 条`);
    for (const qa of version.unconfirmedQa) {
      const related = qa.relatedRef.length === 0 ? '' : `（关联：${qa.relatedRef}）`;
      lines.push(`    - ${qa.question}${related}`);
    }
  }

  return lines.join('\n');
}

/** 意图路由的人读分节；--json 时才输出完整协议。 */
function renderIntentRoute(route: IntentRoute): string {
  const lines: string[] = [];
  lines.push(
    `意图路由：${route.schemaVersion} · revision ${route.revision} · 生成于 ${route.generatedAt}`,
  );
  lines.push(`意图：${route.intent.length === 0 ? '（空）' : route.intent}`);

  if (route.entities.length === 0) {
    lines.push('实体命中：（无）');
  } else {
    lines.push(`实体命中：${route.entities.length} 个`);
    for (const entity of route.entities) {
      lines.push(`  - ${entity.name}（${entity.id}） 类型=${entity.kind} 状态=${entity.status}`);
    }
  }

  lines.push('');
  if (route.recommended === null) {
    lines.push('推荐流程：（无法唯一确定）');
  } else {
    lines.push(`推荐流程：${route.recommended}`);
    lines.push(`  上下文：${route.contextCommand ?? '（无）'}`);
    lines.push(`  草案：${route.draft ?? '（无草案）'}`);
    lines.push(`  提案：${route.proposeCommand ?? '（无）'}`);
    if (route.applyCommand !== null) lines.push(`  应用：${route.applyCommand}`);
    lines.push(`  决定：${route.decision ?? '（无）'}`);
  }
  if (route.missingInputs.length > 0) {
    lines.push(`缺失输入：${route.missingInputs.join('、')}（命令中的 <...> 是占位符）`);
  }

  if (route.question !== null) {
    lines.push('');
    lines.push(`问题：${route.question.question}`);
    route.question.options.forEach((option, index) => {
      lines.push(`  ${index + 1}) ${option.label} → ${option.contextCommand}`);
    });
  }

  lines.push('');
  lines.push('候选流程（固定排序）：');
  route.candidates.forEach((candidate, index) => {
    lines.push(`  ${index + 1}. ${candidate.label}（${candidate.workflow}） 分数=${candidate.score}`);
    for (const reason of candidate.reasons) lines.push(`       ${reason}`);
  });

  lines.push('');
  lines.push(`说明：${route.explanation}`);
  return lines.join('\n');
}

const ASK_SECTION_TITLES: Record<string, string> = {
  entities: '实体',
  focus: '焦点',
  blocking: '阻塞',
  pending: '待决事项',
  evidence: '证据与检查',
  changes: '最近改动',
  events: '相关事件',
  memory: '记忆',
};

function renderAskSection(title: string, section: AskSection): string[] {
  const lines: string[] = [];
  lines.push(
    `${title}：${section.originalLength} 条${
      section.truncated
        ? `（已截断：truncated=${section.truncated} originalLength=${section.originalLength} keptLength=${section.keptLength} limit=${section.limit}）`
        : ''
    }`,
  );
  if (section.facts.length === 0) {
    lines.push('  （无）');
    return lines;
  }
  for (const entry of section.facts) {
    lines.push(
      `  - ${entry.id}  ${entry.label}${entry.status === null ? '' : `  状态=${entry.status}`}`,
    );
    if (entry.detail !== null) lines.push(`      ${entry.detail}`);
  }
  return lines;
}

/** 问答上下文的人读分节；--json 时才输出完整协议。 */
function renderAskContext(context: AskContext): string {
  const lines: string[] = [];
  lines.push(
    `问答上下文：${context.schemaVersion} · revision ${context.revision} · 生成于 ${context.generatedAt}`,
  );
  lines.push(`问题：${context.question.length === 0 ? '（空）' : context.question}`);
  lines.push(
    `类别：${context.category}（${context.categoryReasons.join('、')}） · 焦点版本：${
      context.focusVersionId ?? '（未确定）'
    }`,
  );
  lines.push(
    `预算：keptLength ${context.budget.keptLength}/${context.budget.limit}${
      context.budget.truncated
        ? `（truncated=true originalLength=${context.budget.originalLength}）`
        : ''
    }`,
  );
  for (const id of [
    'entities',
    'focus',
    'blocking',
    'pending',
    'evidence',
    'changes',
    'events',
    'memory',
  ] as const) {
    lines.push('');
    lines.push(...renderAskSection(ASK_SECTION_TITLES[id] ?? id, context[id]));
  }
  lines.push('');
  lines.push(`未知：${context.unknown.length} 条`);
  if (context.unknown.length === 0) lines.push('  （无）');
  for (const entry of context.unknown) lines.push(`  - ${entry.code}  ${entry.message}`);
  lines.push('');
  lines.push(`提示：${context.hints.length} 条`);
  for (const hint of context.hints) {
    lines.push(`  - [${hint.severity}] ${hint.code}  ${hint.message}`);
  }
  lines.push('');
  lines.push(`回答合同：${context.answer.schemaVersion}`);
  lines.push(`  ${context.answer.baseRevision}`);
  lines.push(`  ${context.answer.claims}`);
  lines.push(`  ${context.answer.citations}`);
  lines.push(`  ${context.answer.unknowns}`);
  lines.push(`  ${context.answer.budget}`);
  lines.push(`  ${context.answer.action}`);
  lines.push(`  ${context.answer.findings}`);
  lines.push(`  ${context.answer.check}`);
  lines.push(`  ${context.answer.propose}`);
  lines.push('');
  lines.push(renderIntentRoute(context.route));
  return lines.join('\n');
}

const MEMORY_KIND_LABEL: Record<MemoryEntry['kind'], string> = {
  project_direction: '项目方向',
  version_expectation: '版本预期',
  work_verdict: '回合裁决',
  progress_decision: '推进决策',
  progress_cognition: '推进认知',
  proposal_intent: '提案意图',
  proposal_rejection: '提案驳回',
  goal_removal: '目标移除',
  inquiry_answer: '问询回答',
  decision_record: '决策记录',
  conclusion: '显式结论',
};

/** 项目记忆的人读分节：结论 + 来源 + 状态，空态显式说明。 */
function renderMemory(memory: ProjectMemory): string {
  const lines: string[] = [];
  lines.push(
    `项目记忆：${memory.schemaVersion} · revision ${memory.revision} · 生成于 ${memory.generatedAt}`,
  );
  lines.push(
    `过滤：版本=${memory.filter.versionId ?? '全部'} · 状态=${memory.filter.status} · ` +
      `查询=${memory.filter.query ?? '（无）'} · 上限=${memory.filter.limit ?? '不限'}`,
  );
  lines.push(
    `结论：${memory.counts.total} 条（有效 ${memory.counts.active} / 已被取代 ${memory.counts.superseded} / 已撤回 ${memory.counts.retracted}）`,
  );
  if (memory.truncated) {
    lines.push(`已截断：只显示前 ${memory.entries.length} 条（--limit 调整）`);
  }
  if (memory.entries.length === 0) {
    lines.push('');
    lines.push('（空：还没有可整理的结论。写下项目方向、版本预期、推进记录或提案后会自动出现。）');
    return lines.join('\n');
  }
  for (const entry of memory.entries) {
    lines.push('');
    const kindLabel =
      entry.kind === 'conclusion' && entry.conclusionKind !== null
        ? `${MEMORY_KIND_LABEL[entry.kind]}/${entry.conclusionKind}`
        : MEMORY_KIND_LABEL[entry.kind];
    lines.push(`  - [${kindLabel}] ${entry.text}`);
    lines.push(
      `      来源：${entry.source.type} ${entry.source.id} · revision ${entry.source.revision}` +
        (entry.source.time === null ? '' : ` · ${entry.source.time}`),
    );
    lines.push(
      `      状态：${entry.status}` +
        (entry.supersededBy === null ? '' : `（被 ${entry.supersededBy} 取代）`) +
        ` · 范围：${entry.scope ?? '（未知）'}` +
        (entry.scopeId === null ? '' : `/${entry.scopeId}`),
    );
    if (entry.supersedes !== null && entry.supersedes.length > 0) {
      lines.push(`      取代：${entry.supersedes.join(', ')}`);
    }
    if (entry.reason !== null) lines.push(`      原因：${entry.reason}`);
    if (entry.retractedReason !== null) lines.push(`      撤回原因：${entry.retractedReason}`);
  }
  return lines.join('\n');
}

const MEMORY_REVIEW_ASSUMPTION_LABEL: Record<'open' | 'confirmed' | 'refuted' | 'retracted', string> = {
  open: '待审查',
  confirmed: '已确认',
  refuted: '已推翻',
  retracted: '已撤回',
};

/** 记忆复核的人读输出：窗口 / 计数 / 有效结论 / 开放假设 / 事件摘要 / 草案合同。 */
function renderMemoryReview(review: MemoryReview): string {
  const lines: string[] = [];
  lines.push(
    `记忆复核：${review.schemaVersion} · revision ${review.revision} · 生成于 ${review.generatedAt}`,
  );
  lines.push(
    `过滤：版本=${review.filter.versionId ?? '全部'} · since=${review.filter.sinceRevision ?? '全部'} · 上限=${review.filter.limit}`,
  );
  const events = review.truncation.events;
  lines.push(
    `窗口：revision ${review.window.fromRevision ?? '（无事件）'}..${review.window.toRevision} · 事件 ${review.counts.events} 条` +
      (events.truncated ? `（只显示最近 ${events.kept} 条）` : ''),
  );
  const conclusions = review.counts.conclusions;
  lines.push(
    `结论：${conclusions.total} 条（有效 ${conclusions.active} / 已被取代 ${conclusions.superseded} / 已撤回 ${conclusions.retracted}）` +
      (review.truncation.conclusions.truncated
        ? ` · 有效只显示前 ${review.conclusions.length} 条`
        : ''),
  );
  const assumptions = review.counts.assumptions;
  lines.push(
    `假设：${assumptions.total} 条（待审查 ${assumptions.open} / 已确认 ${assumptions.confirmed} / 已推翻 ${assumptions.refuted} / 已撤回 ${assumptions.retracted}）` +
      (review.truncation.assumptions.truncated
        ? ` · 开放只显示前 ${review.assumptions.length} 条`
        : ''),
  );

  lines.push('');
  lines.push(`有效结论（${review.conclusions.length}）：`);
  if (review.conclusions.length === 0) lines.push('  （无）');
  for (const entry of review.conclusions) {
    const kindLabel =
      entry.kind === 'conclusion' && entry.conclusionKind !== null
        ? `${MEMORY_KIND_LABEL[entry.kind]}/${entry.conclusionKind}`
        : MEMORY_KIND_LABEL[entry.kind];
    lines.push(`  - [${kindLabel}] ${entry.text}`);
    lines.push(
      `      id：${entry.id} · 范围：${entry.scope ?? '（未知）'}` +
        (entry.scopeId === null ? '' : `/${entry.scopeId}`),
    );
  }

  lines.push('');
  lines.push(`开放假设（${review.assumptions.length}）：`);
  if (review.assumptions.length === 0) lines.push('  （无）');
  for (const entry of review.assumptions) {
    lines.push(`  - [${MEMORY_REVIEW_ASSUMPTION_LABEL.open}] ${entry.text}`);
    lines.push(
      `      id：${entry.conclusionId} · 范围：${entry.scope ?? '（未知）'}` +
        (entry.scopeId === null ? '' : `/${entry.scopeId}`),
    );
  }

  lines.push('');
  lines.push(`最新审查（${review.assumptionReviews.length}）：`);
  if (review.assumptionReviews.length === 0) lines.push('  （无）');
  for (const entry of review.assumptionReviews) {
    const latest = entry.latestReview;
    lines.push(`  - [${MEMORY_REVIEW_ASSUMPTION_LABEL[entry.status]}] ${entry.text}`);
    lines.push(
      `      id：${entry.conclusionId} · 范围：${entry.scope ?? '（未知）'}` +
        (entry.scopeId === null ? '' : `/${entry.scopeId}`) +
        (latest === null
          ? ''
          : ` · r${latest.projectRevision}${latest.reason === null ? '' : ` · ${latest.reason}`}`),
    );
  }

  lines.push('');
  lines.push(`启发式提示（${review.hints.length}，不是审查结论）：`);
  if (review.hints.length === 0) lines.push('  （无）');
  for (const hint of review.hints) {
    lines.push(`  - [${hint.severity}] ${hint.code}：${hint.message}`);
    if (hint.refs.length > 0) lines.push(`      refs：${hint.refs.join(', ')}`);
    lines.push(`      关闭：${hint.closeHint}`);
  }

  lines.push('');
  lines.push('事件摘要：');
  if (review.eventCounts.length === 0) lines.push('  （无）');
  for (const entry of review.eventCounts) {
    lines.push(`  - ${entry.type} × ${entry.count}`);
  }

  lines.push('');
  lines.push(`最近事件（${review.events.length}，最近在前）：`);
  if (review.events.length === 0) lines.push('  （无）');
  for (const event of review.events) {
    lines.push(
      `  - r${event.projectRevision} ${event.type} · ${event.eventId} · ${event.occurredAt}` +
        (event.entityId === null ? '' : ` · ${event.entityId}`),
    );
    if (event.reason !== null) lines.push(`      reason：${event.reason}`);
  }

  lines.push('');
  lines.push('草案合同：');
  lines.push(
    `  协议：${review.outputContract.schemaVersion} · 操作：${review.outputContract.operations.join(' / ')}`,
  );
  lines.push(
    `  上限：操作 ${review.outputContract.limits.operations} / 每操作 evidence ${review.outputContract.limits.evidence} / reason ${review.outputContract.limits.reason}`,
  );
  lines.push(`  evidence：${review.outputContract.evidence}`);
  lines.push(`  后缀：${review.outputContract.reasonSuffix}`);
  lines.push(`  校验：${review.outputContract.check}`);
  lines.push(`  提案：${review.outputContract.propose}`);
  lines.push(`  批准：${review.outputContract.approve}`);
  lines.push(`  应用：${review.outputContract.apply}`);

  lines.push('');
  lines.push('边界：');
  lines.push(`  只读：${review.boundary.readOnly ? '是' : '否'} · 写入：${review.boundary.writes.length === 0 ? '无' : review.boundary.writes.join(', ')}`);
  lines.push(`  窗口：${review.boundary.window}`);
  lines.push(`  版本：${review.boundary.version}`);
  lines.push(`  草案：${review.boundary.draft}`);
  return lines.join('\n');
}

/** 计数：unknown 显式显示，绝不显示成 0。 */
function renderRiskCount(value: number | 'unknown'): string {
  return value === 'unknown' ? 'unknown' : String(value);
}

/** 风险复核的人读分节；--json 时才输出完整协议。 */
function renderRiskReview(review: RiskReview): string {
  const lines: string[] = [];
  lines.push(
    `风险复核：${review.schemaVersion} · revision ${review.projectRevision} · 今天 ${review.today} · 生成于 ${review.generatedAt}`,
  );
  lines.push(
    `范围：${
      review.scope.versionId === null
        ? '全部版本'
        : `${review.scope.versionName ?? '（未命名）'}（${review.scope.versionId}）`
    }`,
  );
  const risks = review.counts.risks;
  lines.push(
    `风险：${risks.total} 条（开放 ${risks.open} / 关闭 ${risks.closed}） · 严重度 低 ${risks.severity.low} / 中 ${risks.severity.medium} / 高 ${risks.severity.high} / 严重 ${risks.severity.critical} / 未知 ${risks.severity.unknown}`,
  );
  const dispositions = review.counts.dispositions;
  lines.push(
    `处置：当前 ${dispositions.current} / 已过期 ${dispositions.expired} / 未处置 ${dispositions.none}`,
  );
  const memory = review.counts.assumptions.memory;
  const requirement = review.counts.assumptions.requirement;
  lines.push(
    `假设：memory ${memory.total}（待审查 ${memory.open} / 确认 ${memory.confirmed} / 推翻 ${memory.refuted} / 撤回 ${memory.retracted}） · 论证 ${requirement.total}（有效 ${requirement.active} / 被取代 ${requirement.superseded}）`,
  );
  const truncation = review.truncation;
  lines.push(
    `截断：风险 ${truncation.risks.kept}/${truncation.risks.total}${truncation.risks.truncated ? '（已截断）' : ''} · 假设 ${truncation.assumptions.kept}/${truncation.assumptions.total}${truncation.assumptions.truncated ? '（已截断）' : ''}`,
  );

  lines.push('');
  lines.push(`风险（${review.risks.length}，开放 / 信号优先）：`);
  if (review.risks.length === 0) lines.push('  （无）');
  for (const risk of review.risks) {
    const disposition = risk.disposition;
    lines.push(
      `  - ${risk.name}（${risk.riskId}） [${risk.status}] 严重度=${risk.severity ?? '未知'}${
        risk.mitigation === null ? '' : ` 应对=${risk.mitigation}`
      }`,
    );
    lines.push(
      `      关联事项：${risk.relatedItemIds.length === 0 ? '（无）' : risk.relatedItemIds.join(', ')} · 关联目标：${
        risk.relatedGoalIds.length === 0 ? '（无）' : risk.relatedGoalIds.join(', ')
      }`,
    );
    lines.push(
      `      最新处置：${disposition.decision ?? '未知决策'} · 状态 ${disposition.status} · 复核 ${
        disposition.reviewAt ?? '未设置'
      } · revision ${disposition.revision ?? '（无）'}`,
    );
    if (disposition.reason !== null) lines.push(`      reason：${disposition.reason}`);
    lines.push(
      `      处置后（since ${risk.counts.sinceRevision ?? '（无可比较处置）'}）：evidence ${renderRiskCount(
        risk.counts.evidence,
      )} / check ${renderRiskCount(risk.counts.check)} / change ${renderRiskCount(
        risk.counts.change,
      )} / finding ${renderRiskCount(risk.counts.finding)} / inquiry ${renderRiskCount(
        risk.counts.inquiry,
      )}`,
    );
    lines.push(
      `      信号：${
        risk.signals.length === 0
          ? '（无）'
          : risk.signals
              .map(
                (signal) =>
                  `[${signal.severity}${signal.unknown ? '/unknown' : ''}] ${signal.code}`,
              )
              .join(' ')
      }`,
    );
    lines.push(`      关闭：${risk.closeHint}`);
  }

  lines.push('');
  lines.push(`假设（${review.assumptions.length}，memory 在前）：`);
  if (review.assumptions.length === 0) lines.push('  （无）');
  for (const assumption of review.assumptions) {
    lines.push(
      `  - [${assumption.source}/${assumption.status}] ${assumption.text}（${assumption.id}）`,
    );
    lines.push(
      `      范围：${assumption.scope ?? '（未知）'}${
        assumption.scopeId === null ? '' : `/${assumption.scopeId}`
      } · 版本 ${assumption.versionId ?? '（未定）'}${
        assumption.falsify === null ? '' : ` · 可证伪：${assumption.falsify}`
      }`,
    );
    const latest = assumption.latestReview;
    if (latest !== null) {
      lines.push(
        `      最新审查：${latest.status} · revision ${latest.revision ?? '（未知）'} · ${latest.reviewedAt}${
          latest.reason === null ? '' : ` · ${latest.reason}`
        }`,
      );
    }
    lines.push(
      `      信号：${
        assumption.signals.length === 0
          ? '（无）'
          : assumption.signals.map((signal) => `${signal.code}（${signal.severity}）`).join(' ')
      }`,
    );
    lines.push(`      关闭：${assumption.closeHint}`);
  }

  lines.push('');
  lines.push(`启发式提示（${review.hints.length}，不是审查结论）：`);
  if (review.hints.length === 0) lines.push('  （无）');
  for (const hint of review.hints) {
    lines.push(`  - [${hint.severity}] ${hint.code} × ${hint.count}：${hint.message}`);
    if (hint.refs.length > 0) lines.push(`      refs：${hint.refs.join(', ')}`);
    lines.push(`      关闭：${hint.closeHint}`);
  }

  lines.push('');
  lines.push('信号计数：');
  for (const entry of review.counts.signals) {
    lines.push(`  - ${entry.code} [${entry.severity}] × ${entry.count}`);
  }

  lines.push('');
  lines.push('草案合同：');
  lines.push(
    `  协议：${review.contract.schemaVersion} · 操作：${review.contract.operations.join(' / ')}`,
  );
  lines.push(
    `  上限：操作 ${review.contract.limits.operations} / 每操作 evidence ${review.contract.limits.evidence} / reason ${review.contract.limits.reason}`,
  );
  lines.push(`  evidence：${review.contract.evidence}`);
  lines.push(`  后缀：${review.contract.reasonSuffix}`);
  lines.push(`  校验：${review.contract.check}`);
  lines.push(`  提案：${review.contract.propose}`);
  lines.push(`  批准：${review.contract.approve}`);
  lines.push(`  应用：${review.contract.apply}`);
  return lines.join('\n');
}

/** 承诺答辩上下文的人读分节；--json 时才输出完整协议。 */
function renderPromiseReview(context: PromiseReview): string {
  const lines: string[] = [];
  const version = context.version;
  lines.push(`承诺答辩上下文：${version.name}  (id=${version.id})`);
  lines.push(
    `  ${context.schemaVersion} · revision ${context.revision} · 生成于 ${context.generatedAt}`,
  );
  lines.push(`  版本状态：${version.versionStatus}  对账：${version.status}`);
  lines.push(`  交付承诺：${version.delivery}`);
  lines.push(`  最近对账承诺：${version.promise ?? '（无对账记录）'}`);
  lines.push(`  预期：${version.expectation ?? '（无预期）'}`);
  lines.push(`  预期修订历史：${version.expectationRevisions.length} 条`);
  for (const entry of version.expectationRevisions) {
    lines.push(`    - ${entry.text}${entry.reason ? `（${entry.reason}）` : ''}`);
  }
  lines.push('');

  lines.push(
    `对账子句：${version.clauses.length} 条（覆盖 ${version.counts.covered} / 未覆盖 ${version.counts.uncovered} / 未解释漂移 ${version.counts.drift}）`,
  );
  if (version.clauses.length === 0) lines.push('  （无）');
  for (const clause of version.clauses) {
    const mark = clause.covered ? '✓' : clause.explained ? '≈' : '?';
    lines.push(`  - [${mark}] ${clause.key}：${clause.text}  目标 ${clause.goalIds.length}`);
    if (clause.decision !== null) {
      lines.push(`      决定：${clause.decision.resolution} · ${clause.decision.reason}`);
    }
  }
  lines.push(
    `范围决定：有效 ${version.decisions.length} 条 · 失效 ${version.invalidDecisions.length} 条`,
  );
  for (const decision of version.decisions) {
    lines.push(
      `  - ${decision.targetKind}/${decision.targetId} → ${decision.resolution}：${decision.reason}`,
    );
  }
  for (const decision of version.invalidDecisions) {
    lines.push(
      `  - [失效 ${decision.invalidReason ?? 'unknown'}] ${decision.targetKind}/${decision.targetId} → ${decision.resolution}`,
    );
  }
  lines.push('');

  lines.push(`目标：${context.goals.length} 个`);
  if (context.goals.length === 0) lines.push('  （无）');
  for (const goal of context.goals) {
    lines.push(
      `  · ${goal.name} (${goal.id}) [${goal.status}] 映射=${goal.mapped ? '是' : '否'} 解释=${goal.explained ? '是' : '否'} 进度=${formatPercent(goal.progress)}`,
    );
  }
  lines.push(`事项：${context.items.length} 个`);
  if (context.items.length === 0) lines.push('  （无）');
  for (const item of context.items) {
    lines.push(
      `  - ${item.name} (${item.id}) [${item.status}] 活跃=${item.active ? '是' : '否'} 进度=${formatPercent(item.progress)}`,
    );
  }
  lines.push('');

  lines.push(`已确认 Q&A：${context.confirmedQa.length} 条`);
  for (const entry of context.confirmedQa) {
    lines.push(`  - ${entry.question} → ${entry.answer}`);
  }
  lines.push(`未确认 Q&A：${context.unconfirmedQa.length} 条（讨论中，不是结论）`);
  for (const entry of context.unconfirmedQa) {
    lines.push(`  - ${entry.question} → ${entry.answer}`);
  }
  lines.push(
    `有效记忆：${context.memory.entries.length} 条（共 ${context.memory.total} 条${context.memory.truncated ? '，已截断' : ''}）`,
  );
  for (const entry of context.memory.entries) lines.push(`  - ${entry.text}`);
  lines.push(
    `未答问询：${context.inquiries.entries.length} 条（共 ${context.inquiries.total} 条${context.inquiries.truncated ? '，已截断' : ''}）`,
  );
  for (const entry of context.inquiries.entries) lines.push(`  - ${entry.question}`);
  lines.push('');

  lines.push(`当前发现：${context.findings.length} 条`);
  if (context.findings.length === 0) lines.push('  （无）');
  for (const finding of context.findings) {
    lines.push(`  - [${finding.severity}] ${finding.code}：${finding.message}`);
  }
  lines.push('');
  lines.push(`启发式提示（${context.hints.length}，启发式、不是结论）：`);
  if (context.hints.length === 0) lines.push('  （无）');
  for (const hint of context.hints) {
    lines.push(`  - [启发式/${hint.severity}] ${hint.code}：${hint.message}`);
    if (hint.refs.length > 0) lines.push(`      refs：${hint.refs.join(', ')}`);
    lines.push(`      关闭：${hint.closeHint}`);
  }
  lines.push('');

  lines.push('草案合同：');
  lines.push(
    `  协议：${context.draft.schemaVersion} · issue kind：${context.draft.issueKinds.join(' / ')}`,
  );
  lines.push(
    `  上限：issues ${context.draft.limits.issues} / blocking ${context.draft.limits.blocking} / reason ${context.draft.limits.reason} / text ${context.draft.limits.text} / options ${context.draft.limits.options} / proposal reason ${context.draft.limits.proposalReason}`,
  );
  lines.push(`  版本：${context.draft.versionId}`);
  lines.push(`  issue：${context.draft.issue}`);
  lines.push(`  校验：${context.draft.check}`);
  lines.push(`  提案：${context.draft.propose}`);
  lines.push(`  批准：${context.draft.approve}`);
  lines.push(`  应用：${context.draft.apply}`);
  lines.push(`  读回：${context.draft.readBack}`);

  lines.push('');
  lines.push('边界：');
  lines.push(
    `  只读：${context.boundary.readOnly ? '是' : '否'} · 写入：${context.boundary.writes.length === 0 ? '无' : context.boundary.writes.join(', ')}`,
  );
  lines.push(`  时钟：${context.boundary.clock}`);
  lines.push(`  事实：${context.boundary.facts}`);
  lines.push(`  提示：${context.boundary.hints}`);
  lines.push(`  草案：${context.boundary.draft}`);
  lines.push(`  应用：${context.boundary.apply}`);
  lines.push(`  声明：${context.boundary.statement}`);
  return lines.join('\n');
}

/** 验收上下文的人读分节；--json 时才输出完整协议。 */
function renderAcceptanceContext(context: AcceptanceContext): string {
  const lines: string[] = [];
  const item = context.item;
  lines.push(`验收上下文：${item.target.name}  (id=${item.target.id})`);
  lines.push(
    `  ${context.schemaVersion} · revision ${context.revision} · 生成于 ${context.generatedAt}`,
  );
  lines.push(
    `  类型：${item.target.type}  状态：${item.target.status}  可开工：${item.ready ? '是' : '否'}`,
  );
  lines.push(`  验收：${item.acceptance.accepted ? '通过' : '未通过'}`);
  for (const reason of item.acceptance.reasons) lines.push(`    - ${reason}`);
  lines.push('');

  if (context.version === null) {
    lines.push('版本：不在版本内（无承诺与对账子句）');
  } else {
    const version = context.version;
    lines.push(`版本：${version.name} (${version.id}) · 对账 ${version.status}`);
    lines.push(`  交付：${version.delivery}`);
    lines.push(`  预期：${version.expectation ?? '（无）'}`);
    if (version.commitment !== null) {
      lines.push(`  当前承诺：${version.commitment.current}`);
      lines.push(`  修订历史：${version.commitment.history.length} 条`);
    }
    lines.push(
      `  子句：${version.clauses.length} 条（覆盖 ${version.counts.covered} / 未覆盖 ${version.counts.uncovered} / 未解释漂移 ${version.counts.drift}）`,
    );
    for (const clause of version.clauses) {
      const mark = clause.covered ? '✓' : clause.explained ? '≈' : '?';
      lines.push(
        `    - [${mark}] ${clause.key}：${clause.text}  目标 ${clause.goalIds.length}`,
      );
    }
  }
  lines.push('');

  lines.push(
    `关联目标：${context.goals.related.length} 个 · 未映射 ${context.goals.unmapped.length} · 支撑 ${context.goals.support.length}`,
  );
  for (const goal of context.goals.related) {
    lines.push(
      `  · ${goal.name} (${goal.id}) [${goal.status}] 估算 ${formatPercent(goal.estimatedProgress)}`,
    );
  }
  for (const goal of context.goals.unmapped) {
    lines.push(`  ? 未映射：${goal.name} (${goal.id}) [${goal.status}]`);
  }
  lines.push('');

  lines.push(`现有条件：${context.criteria.length} 条`);
  if (context.criteria.length === 0) lines.push('  （无）');
  for (const criterion of context.criteria) {
    lines.push(
      `  - ${criterion.description}（${criterion.required ? '必要' : '可选'}） id=${criterion.id} 状态=${criterion.status} 检查=${criterion.check} 证据=${criterion.evidenceIds.length}`,
    );
  }
  lines.push(
    `证据：${context.evidence.length} 条 · 检查：${context.checks.length} 条 · 未处置发现：${context.findings.open.length}/${context.findings.total}${context.findings.truncated ? '（已截断）' : ''}`,
  );
  for (const finding of context.findings.open) {
    lines.push(
      `  - [${finding.status}] ${finding.criterionDescription ?? finding.criterionId}：${finding.note}`,
    );
  }
  lines.push('');

  lines.push(
    `有效记忆：${context.memory.entries.length} 条（共 ${context.memory.total} 条${context.memory.truncated ? '，已截断' : ''}）`,
  );
  for (const entry of context.memory.entries) lines.push(`  - ${entry.text}`);
  lines.push(
    `未答问询：${context.inquiries.entries.length} 条（共 ${context.inquiries.total} 条${context.inquiries.truncated ? '，已截断' : ''}）`,
  );
  for (const entry of context.inquiries.entries) lines.push(`  - ${entry.question}`);
  lines.push('');

  lines.push(`启发式提示（${context.hints.length}，不是验收结论）：`);
  if (context.hints.length === 0) lines.push('  （无）');
  for (const hint of context.hints) {
    lines.push(`  - [${hint.severity}] ${hint.source}/${hint.code}：${hint.message}`);
    if (hint.refs.length > 0) lines.push(`      refs：${hint.refs.join(', ')}`);
  }
  lines.push('');

  lines.push('草案合同：');
  lines.push(
    `  协议：${context.draft.schemaVersion} · 操作：${context.draft.operations.join(' / ')}`,
  );
  lines.push(
    `  上限：操作 ${context.draft.limits.operations} / 描述 ${context.draft.limits.description} / reason ${context.draft.limits.reason} / intent ${context.draft.limits.intent}`,
  );
  lines.push(`  事项：${context.draft.item}`);
  lines.push(`  新增：${context.draft.addCriterion}`);
  lines.push(`  更新：${context.draft.updateCriterion}`);
  lines.push(`  校验：${context.draft.check}`);
  lines.push(`  提案：${context.draft.propose}`);
  lines.push(`  批准：${context.draft.approve}`);
  lines.push(`  应用：${context.draft.apply}`);
  lines.push(`  读回：${context.draft.readBack}`);

  lines.push('');
  lines.push('边界：');
  lines.push(
    `  只读：${context.boundary.readOnly ? '是' : '否'} · 写入：${context.boundary.writes.length === 0 ? '无' : context.boundary.writes.join(', ')}`,
  );
  lines.push(`  事实：${context.boundary.facts}`);
  lines.push(`  提示：${context.boundary.hints}`);
  lines.push(`  草案：${context.boundary.draft}`);
  return lines.join('\n');
}

/** 核对上下文的人读分节；--json 时才输出完整协议。 */
function renderAuditContext(context: AuditContext): string {
  const lines: string[] = [];
  const item = context.item;
  lines.push(`核对上下文：${item.target.name}  (id=${item.target.id})`);
  lines.push(
    `  ${context.schemaVersion} · revision ${context.revision} · 生成于 ${context.generatedAt}`,
  );
  lines.push(
    `  类型：${item.target.type}  状态：${item.target.status}  可开工：${item.ready ? '是' : '否'}`,
  );
  lines.push(`  验收：${item.acceptance.accepted ? '通过' : '未通过'}`);
  for (const reason of item.acceptance.reasons) lines.push(`    - ${reason}`);
  lines.push('');

  if (context.version === null) {
    lines.push('版本：不在版本内（无承诺与对账子句）');
  } else {
    const version = context.version;
    lines.push(`版本：${version.name} (${version.id}) · 对账 ${version.status}`);
    lines.push(`  交付：${version.delivery}`);
    lines.push(`  预期：${version.expectation ?? '（无）'}`);
    if (version.commitment !== null) {
      lines.push(`  当前承诺：${version.commitment.current}`);
      lines.push(`  修订历史：${version.commitment.history.length} 条`);
    }
    lines.push(
      `  子句：${version.clauses.length} 条（覆盖 ${version.counts.covered} / 未覆盖 ${version.counts.uncovered} / 未解释漂移 ${version.counts.drift}）`,
    );
    for (const clause of version.clauses) {
      const mark = clause.covered ? '✓' : clause.explained ? '≈' : '?';
      lines.push(`    - [${mark}] ${clause.key}：${clause.text}`);
    }
  }
  lines.push('');

  lines.push(`必要条件：${context.criteria.length} 条`);
  if (context.criteria.length === 0) lines.push('  （无）');
  for (const criterion of context.criteria) {
    lines.push(`  - ${criterion.description}  id=${criterion.id} 状态=${criterion.status}`);
    lines.push(
      `      证据：${criterion.evidence.length} 条${
        criterion.evidence.length === 0
          ? ''
          : `（${criterion.evidence.map((entry) => entry.uri).join('、')}）`
      }`,
    );
    const check = criterion.check;
    lines.push(
      `      检查：${check.outcome}${
        check.revision === null ? '' : ` · revision ${check.revision}`
      }${check.command === null ? '' : ` · ${check.command}`}`,
    );
    if (check.output !== null && check.output.length > 0) {
      lines.push('      输出尾部：');
      for (const line of check.output.split('\n')) lines.push(`        ${line}`);
    }
    lines.push(`      发现：${criterion.findings.length} 条`);
    for (const finding of criterion.findings.slice(0, 5)) {
      lines.push(`        - [${finding.status}/${finding.findingStatus}] ${finding.note}`);
    }
    if (criterion.findings.length > 5) {
      lines.push(`        … 其余 ${criterion.findings.length - 5} 条见 --json`);
    }
    const hints = criterion.falsification?.hints ?? [];
    lines.push(`      可证伪提示：${hints.length === 0 ? '无' : hints.join(' / ')}`);
  }
  lines.push('');

  const artifacts = context.artifacts;
  lines.push(
    `改动与 diff 工件：${artifacts.total} 条 · 可用 ${artifacts.available} / 不可用 ${artifacts.unavailable}${
      artifacts.truncated > 0 ? ` · 截断 ${artifacts.truncated}` : ''
    }`,
  );
  if (context.changes.length === 0) lines.push('  （无）');
  for (const change of context.changes) {
    lines.push(`  - ${change.commit.slice(0, 12)}  ${change.summary}`);
    lines.push(
      `      id=${change.changeId} · revision ${change.recordedRevision} · 文件 ${change.stats.files ?? '未知'}`,
    );
    lines.push(
      'unavailable' in change.artifact
        ? `      工件：不可用（${change.artifact.unavailable}）`
        : `      工件：可用 · ${change.artifact.text.length} 字${
            change.artifact.truncated
              ? `（已截断，原 ${change.artifact.originalLength} 字）`
              : ''
          }`,
    );
  }
  lines.push('');

  lines.push('草案合同：');
  lines.push(
    `  协议：${context.draft.schemaVersion} · 结论：${context.draft.verdicts.join(' / ')} · 评估：${context.draft.assessmentVerdicts.join(' / ')}`,
  );
  lines.push(
    `  映射：${context.draft.assessmentVerdicts
      .map((verdict) => `${verdict}→${context.draft.mapping[verdict]}`)
      .join(' / ')}`,
  );
  lines.push(
    `  上限：评估 ${context.draft.limits.assessments} / reason ${context.draft.limits.reason} / note ${context.draft.limits.note} / intent ${context.draft.limits.intent} / 提案 reason ${context.draft.limits.proposalReason}`,
  );
  lines.push(`  字段：${context.draft.fields}`);
  lines.push(`  评估字段：${context.draft.assessmentFields}`);
  lines.push(`  校验：${context.draft.propose}`);
  lines.push(`  提案：${context.draft.proposeWrite}`);
  lines.push(`  批准：${context.draft.approve}`);
  lines.push(`  应用：${context.draft.apply}`);
  lines.push(`  读回：${context.draft.readBack}`);

  lines.push('');
  lines.push('边界：');
  lines.push(
    `  只读：${context.boundary.readOnly ? '是' : '否'} · 写入：${context.boundary.writes.length === 0 ? '无' : context.boundary.writes.join(', ')}`,
  );
  lines.push(`  事实：${context.boundary.facts}`);
  lines.push(`  工件：${context.boundary.artifacts}`);
  lines.push(`  提示：${context.boundary.hints}`);
  lines.push(`  草案：${context.boundary.draft}`);
  lines.push(`  结论：${context.boundary.conclusion}`);
  return lines.join('\n');
}

/** 反证投影的人读输出：每条条件的覆盖状态、最新尝试与历史计数；unknown 显式标出不算通过。 */
function renderChallenge(projection: ChallengeProjection, itemName?: string): string {
  const lines: string[] = [];
  const title =
    itemName === undefined ? projection.itemId : `${itemName}（${projection.itemId}）`;
  lines.push(`挑战投影：${title}  (${projection.schemaVersion})`);
  lines.push(
    `  revision：${projection.revision}  条件：${projection.counts.criteria} 条  挑战：${projection.counts.total} 条`,
  );
  lines.push(
    `  挑战计数：refuted ${projection.counts.refuted} / survived ${projection.counts.survived} / unknown ${projection.counts.unknown}  未覆盖 ${projection.counts.unrecorded}`,
  );
  lines.push(
    `  方法计数：${CHALLENGE_METHODS.map(
      (method) => `${method} ${projection.counts.byMethod[method]}`,
    ).join(' · ')}`,
  );
  if (projection.criteria.length === 0) {
    lines.push('  （该事项没有验收条件）');
    return lines.join('\n');
  }
  for (const entry of projection.criteria) {
    const description = entry.description ?? '（条件已不存在）';
    lines.push(`  [${entry.status}] ${entry.criterionId}  ${description}`);
    lines.push(
      `      计数：refuted ${entry.counts.refuted} / survived ${entry.counts.survived} / unknown ${entry.counts.unknown}（共 ${entry.history.length} 次）`,
    );
    const latest = entry.latest;
    if (latest === null) {
      lines.push('      最新：（无挑战记录）');
      continue;
    }
    lines.push(
      `      最新：${latest.challengeId} · ${latest.method} → ${latest.outcome} · r${latest.projectRevision} · ${latest.recordedAt}`,
    );
    lines.push(`      尝试：${latest.attempt}`);
    lines.push(`      理由：${latest.reason}`);
    if (latest.evidenceIds.length > 0) {
      lines.push(`      证据：${latest.evidenceIds.join('、')}`);
    }
  }
  lines.push(
    '  说明：挑战只记录反证尝试，不是门禁；unknown 不算通过，本轮不据挑战阻断或推进事项。',
  );
  return lines.join('\n');
}

/** 验证台账的人读输出：主张基线、尝试、状态与 hints；unknown 显式标出不算通过。 */
function renderVerification(projection: VerificationProjection, itemName?: string): string {
  const lines: string[] = [];
  const title = itemName === undefined ? projection.itemId : `${itemName}（${projection.itemId}）`;
  lines.push(`验证台账：${title}  (${projection.schemaVersion})`);
  lines.push(
    `  revision：${projection.revision}  事项状态：${projection.itemStatus}  事项版本：${projection.itemVersion}  条件：${projection.counts.criteria} 条  尝试：${projection.counts.total} 条`,
  );
  lines.push(
    `  状态计数：未尝试 ${projection.counts.unattempted} / 自证 ${projection.counts.selfSurvived} / 独立 ${projection.counts.independentlySurvived} / 未知操作者 ${projection.counts.survivedUnknownActor} / 未解决反证 ${projection.counts.refutedUnresolved} / 陈旧 ${projection.counts.stale}${projection.truncated ? '  （存在截断）' : ''}`,
  );
  lines.push(
    `  结论计数：refuted ${projection.counts.refuted} / survived ${projection.counts.survived} / unknown ${projection.counts.unknown}`,
  );
  lines.push(
    `  方法计数：${VERIFICATION_METHODS.map(
      (method) => `${method} ${projection.counts.byMethod[method]}`,
    ).join(' · ')}`,
  );
  if (projection.unresolved.length > 0) {
    lines.push('  未解决的反证（单列）：');
    for (const entry of projection.unresolved) {
      lines.push(
        `    ! ${entry.criterionId} · ${entry.verificationId} · r${entry.projectRevision} · ${entry.attempt}`,
      );
    }
  }
  if (projection.criteria.length === 0) {
    lines.push('  （该事项没有验收条件）');
    return lines.join('\n');
  }
  for (const entry of projection.criteria) {
    const description = entry.description ?? '（条件已不存在）';
    const unknownNote = entry.status === 'unknown_outcome' ? '  · unknown 不算通过' : '';
    lines.push(`  [${entry.status}]${unknownNote} ${entry.criterionId}  ${description}`);
    const baseline = entry.baseline;
    const claims = [
      baseline.evidence === null ? null : `evidence@r${baseline.evidence.revision}`,
      baseline.check === null ? null : `check@r${baseline.check.revision}`,
      baseline.change === null ? null : `change@r${baseline.change.revision}`,
      baseline.review === null ? null : `review@r${baseline.review.revision}`,
    ].filter((value): value is string => value !== null);
    lines.push(
      `      主张基线：${
        baseline.revision === null
          ? '（无主张事件）'
          : `r${baseline.revision} · ${claims.join(' / ')}`
      }`,
    );
    lines.push(
      `      尝试：refuted ${entry.counts.refuted} / survived ${entry.counts.survived} / unknown ${entry.counts.unknown}（共 ${entry.truncation.total} 次${
        entry.truncation.truncated ? `，只显示最近 ${entry.truncation.kept}` : ''
      }）`,
    );
    lines.push(
      `      hints：${entry.hints.length === 0 ? '（无）' : entry.hints.join(', ')}（启发式）`,
    );
    for (const attempt of entry.attempts) {
      lines.push(
        `      - r${attempt.projectRevision} ${attempt.actorId} · ${attempt.method} → ${attempt.outcome} · basis ${
          attempt.basisRevision === null ? '未知' : `r${attempt.basisRevision}`
        } · 独立性 ${attempt.independence}${attempt.stale ? ' · 已陈旧' : ''}`,
      );
      lines.push(`        尝试：${attempt.attempt}`);
    }
  }
  lines.push(
    '  说明：验证只记录对主张的尝试，不是门禁；unknown 不算通过，stale 只提示尝试早于最新主张。',
  );
  return lines.join('\n');
}

/** 验证上下文的人读输出：事项 / 主张基线 / 条件与尝试 / 事实 ref / 上限与截断 / hints / 草案合同。 */
function renderVerificationContext(context: VerificationContext): string {
  const lines: string[] = [];
  lines.push(
    `验证上下文：${context.item.name}（${context.item.id}）  (${context.schemaVersion})`,
  );
  lines.push(
    `  revision：${context.revision}  事项版本：${context.item.version}  状态：${context.item.status}  条件：${context.criteria.length} 条`,
  );
  lines.push('主张基线：');
  lines.push(
    `  当前 revision：${context.baseline.revision} · 事项版本：${context.baseline.itemVersion}`,
  );
  lines.push(
    `  最新主张：${
      context.baseline.claimRevision === null
        ? '（无主张事件）'
        : `r${context.baseline.claimRevision} · ${context.baseline.claimEventId}`
    }`,
  );
  if (context.baseline.claims.length === 0) lines.push('  （无条件级主张事件）');
  for (const claim of context.baseline.claims) {
    lines.push(
      `  - ${claim.criterionId} · ${claim.kind} · r${claim.revision} · ${claim.eventId}`,
    );
  }
  lines.push('条件与已有尝试：');
  if (context.criteria.length === 0) lines.push('  （无验收条件）');
  for (const criterion of context.criteria) {
    const description = criterion.description ?? '（条件已不存在）';
    lines.push(`  [${criterion.status}] ${criterion.criterionId}  ${description}`);
    lines.push(
      `      尝试：refuted ${criterion.counts.refuted} / survived ${criterion.counts.survived} / unknown ${criterion.counts.unknown}（共 ${criterion.truncation.total} 次${
        criterion.truncation.truncated ? `，只显示最近 ${criterion.truncation.kept}` : ''
      }）`,
    );
    lines.push(
      `      hints：${criterion.hints.length === 0 ? '（无）' : criterion.hints.join(', ')}（启发式）`,
    );
  }
  lines.push(
    `可引用事实 ref（${context.facts.length}）：${
      context.facts.length === 0 ? '（无）' : context.facts.map((fact) => fact.ref).join('、')
    }`,
  );
  lines.push(
    `上限：最近 ${context.limits.recent} / 历史 ${context.limits.history} / attempt ${context.limits.attempt} / reason ${context.limits.reason} / evidence ${context.limits.evidence} / operations ${context.limits.operations} / 提案 reason ${context.limits.proposalReason} / intent ${context.limits.intent}`,
  );
  lines.push(
    `截断：最近尝试 ${context.truncation.recent.kept}/${context.truncation.recent.total}${
      context.truncation.recent.truncated ? '（已截断）' : ''
    } · 历史被截断条件 ${context.truncation.criteria} 条`,
  );
  lines.push(`hints（${context.hints.length}，启发式、不是结论、不阻断提案）：`);
  if (context.hints.length === 0) lines.push('  （无）');
  for (const hint of context.hints) {
    lines.push(`  - [${hint.code}] ${hint.criterionId}：${hint.message}`);
  }
  lines.push('草案合同：');
  lines.push(
    `  协议：${context.draftContract.schemaVersion} · 操作：${context.draftContract.operations.join(' / ')}`,
  );
  lines.push(
    `  上限：operations ${context.draftContract.limits.operations} / attempt ${context.draftContract.limits.attempt} / reason ${context.draftContract.limits.reason} / evidence ${context.draftContract.limits.evidence} / 提案 reason ${context.draftContract.limits.proposalReason} / intent ${context.draftContract.limits.intent}`,
  );
  lines.push(`  事项：${context.draftContract.item}`);
  lines.push(`  操作：${context.draftContract.operation}`);
  lines.push(`  基线：${context.draftContract.baseRevision}`);
  lines.push(`  校验：${context.draftContract.check}`);
  lines.push(`  提案：${context.draftContract.propose}`);
  lines.push(`  批准：${context.draftContract.approve}`);
  lines.push(`  应用：${context.draftContract.apply}`);
  lines.push(`  读回：${context.draftContract.readBack}`);
  lines.push('边界：');
  lines.push(
    `  只读：${context.boundary.readOnly ? '是' : '否'} · 写入：${context.boundary.writes.length === 0 ? '无' : context.boundary.writes.join(', ')}`,
  );
  lines.push(`  事实：${context.boundary.facts}`);
  lines.push(`  提示：${context.boundary.hints}`);
  lines.push(`  草案：${context.boundary.draft}`);
  lines.push(`  应用：${context.boundary.apply}`);
  return lines.join('\n');
}

/** 反证上下文的人读输出：条件 / 覆盖 / 最近挑战 / hints / 草案合同。 */
function renderChallengeContext(context: ChallengeContext): string {
  const lines: string[] = [];
  lines.push(
    `反证上下文：${context.item.name}（${context.item.id}）  (${context.schemaVersion})`,
  );
  lines.push(
    `  revision：${context.revision}  状态：${context.item.status}  条件：${context.criteria.length} 条  最近挑战：${context.recent.length} 条`,
  );
  lines.push('条件与现有覆盖：');
  if (context.criteria.length === 0) lines.push('  （无验收条件）');
  for (const summary of context.criteria) {
    const description = summary.description ?? '（条件已不存在）';
    lines.push(
      `  [${summary.status}] ${summary.criterionId}  ${description}（refuted ${summary.counts.refuted} / survived ${summary.counts.survived} / unknown ${summary.counts.unknown}）`,
    );
    if (summary.hints.length > 0) lines.push(`      hints：${summary.hints.join(', ')}`);
  }
  lines.push('最近挑战（最新在前）：');
  if (context.recent.length === 0) lines.push('  （无）');
  for (const entry of context.recent) {
    lines.push(
      `  ${entry.challengeId} · ${entry.criterionId} · ${entry.method} → ${entry.outcome} · r${entry.projectRevision}`,
    );
    lines.push(`    尝试：${entry.attempt}`);
  }
  lines.push(`hints（${context.hints.length}，启发式、不是结论、不阻断提案）：`);
  if (context.hints.length === 0) lines.push('  （无）');
  for (const hint of context.hints) {
    lines.push(`  - [${hint.code}] ${hint.criterionId}：${hint.message}`);
  }
  lines.push('草案合同：');
  lines.push(
    `  协议：${context.draft.schemaVersion} · 操作：${context.draft.operations.join(' / ')}`,
  );
  lines.push(
    `  上限：operations ${context.draft.limits.operations} / attempt ${context.draft.limits.attempt} / reason ${context.draft.limits.reason} / evidence ${context.draft.limits.evidence} / 提案 reason ${context.draft.limits.proposalReason} / intent ${context.draft.limits.intent}`,
  );
  lines.push(`  事项：${context.draft.item}`);
  lines.push(`  操作：${context.draft.operation}`);
  lines.push(`  校验：${context.draft.check}`);
  lines.push(`  提案：${context.draft.propose}`);
  lines.push(`  批准：${context.draft.approve}`);
  lines.push(`  应用：${context.draft.apply}`);
  lines.push(`  读回：${context.draft.readBack}`);
  lines.push('边界：');
  lines.push(
    `  只读：${context.boundary.readOnly ? '是' : '否'} · 写入：${context.boundary.writes.length === 0 ? '无' : context.boundary.writes.join(', ')}`,
  );
  lines.push(`  事实：${context.boundary.facts}`);
  lines.push(`  提示：${context.boundary.hints}`);
  lines.push(`  草案：${context.boundary.draft}`);
  lines.push(`  应用：${context.boundary.apply}`);
  return lines.join('\n');
}

/** 反证探针计划的人读输出：每条必要条件的下一步建议；明确不是尝试、不是通过。 */
function renderChallengePlan(plan: ChallengePlan, itemName?: string): string {
  const lines: string[] = [];
  const title = itemName === undefined ? plan.itemId : `${itemName}（${plan.itemId}）`;
  lines.push(`反证探针计划：${title}  (${plan.schemaVersion})`);
  lines.push(
    `  revision：${plan.revision}  条件：${plan.counts.criteria} 条（必要 ${plan.counts.required} / 可选 ${plan.counts.optional}）  探针：${plan.counts.probes}/${plan.counts.totalProbes}${
      plan.truncated ? `（截断 ${plan.counts.truncated} 条，limit ${plan.limit}）` : ''
    }`,
  );
  lines.push(
    `  方法计数：${CHALLENGE_METHODS.map(
      (method) => `${method} ${plan.counts.byMethod[method]}`,
    ).join(' · ')}  带命令 ${plan.counts.withCommand} / 无命令 ${plan.counts.withoutCommand}`,
  );
  if (plan.probes.length === 0) {
    lines.push('  （没有必要的验收条件，或没有可生成的探针）');
  }
  for (const probe of plan.probes) {
    lines.push(`  - ${probe.criterionId} · ${probe.method}`);
    lines.push(`      问题：${probe.question}`);
    lines.push(
      probe.command === null
        ? `      命令：（无）${probe.commandReason === null ? '' : ` · ${probe.commandReason}`}`
        : `      命令：${probe.command}`,
    );
  }
  lines.push('边界：');
  lines.push(
    `  只读：${plan.boundary.readOnly ? '是' : '否'} · 类型：${plan.boundary.kind}（建议，不是事实）`,
  );
  lines.push(`  事实：${plan.boundary.facts}`);
  lines.push(`  启发式：${plan.boundary.heuristic}`);
  lines.push(`  与 context 的差异：${plan.boundary.context}`);
  lines.push(`  执行：${plan.boundary.apply}`);
  return lines.join('\n');
}

const ASSUMPTION_STATUS_LABEL: Record<AssumptionStatus, string> = {
  open: '待审查',
  confirmed: '已确认',
  refuted: '已推翻',
};

/** 假设视图的人读输出：状态 + 来源 + 最新审查 + 历史，空态显式说明。 */
function renderAssumptions(entries: readonly AssumptionEntry[], revision: number): string {
  const lines: string[] = [];
  lines.push(`假设：${ASSUMPTION_SCHEMA_VERSION} · revision ${revision} · ${entries.length} 条`);
  if (entries.length === 0) {
    lines.push('');
    lines.push('（空：用 memory add "<假设>" --kind assumption 记录一条假设。）');
    return lines.join('\n');
  }
  for (const entry of entries) {
    const retracted = entry.retracted ? ' · 已撤回' : '';
    lines.push('');
    lines.push(`  - [${ASSUMPTION_STATUS_LABEL[entry.status]}]${retracted} ${entry.text}`);
    lines.push(
      `      id：${entry.conclusionId} · 范围：${entry.scope ?? '（未知）'}` +
        (entry.scopeId === null ? '' : `/${entry.scopeId}`),
    );
    if (entry.latestReview === null) {
      lines.push('      审查：（未审查）');
    } else {
      const review = entry.latestReview;
      lines.push(
        `      最新审查：${review.status} · revision ${review.projectRevision}` +
          (review.reviewedRevision === null
            ? ''
            : `（审查时 revision ${review.reviewedRevision}）`) +
          ` · ${review.reviewedAt}`,
      );
      if (review.reason !== null) lines.push(`      原因：${review.reason}`);
      if (review.evidence !== null) lines.push(`      证据：${review.evidence}`);
    }
    if (entry.reviews.length > 1) {
      lines.push(`      历史：${entry.reviews.map((review) => review.status).join(' → ')}`);
    }
    if (entry.retractedReason !== null) lines.push(`      撤回原因：${entry.retractedReason}`);
  }
  return lines.join('\n');
}

/**
 * 接手包的人读分节：固定顺序 焦点 → 有效记忆 → 待判断 → 下一步 → 变更摘要。
 * 不在这里重算任何规则，全部来自 core 的 handoff/v1 投影。
 */
function renderHandoff(handoff: Handoff): string {
  const lines: string[] = [];
  lines.push(
    `接手包：${handoff.schemaVersion} · revision ${handoff.revision} · 生成于 ${handoff.generatedAt}`,
  );
  lines.push('');

  const focus = handoff.focus;
  lines.push('焦点：');
  lines.push(`  版本：${focus.versionName} (${focus.versionId}) [${focus.versionStatus}]`);
  lines.push(
    `  预期：${focus.expectation ?? '（未定义）'}  是否过期：${
      focus.expectationStale ? '是（预期最后修订后仍有相关变更）' : '否'
    }`,
  );
  if (focus.firstBlocking === null) {
    lines.push('  首条阻断判断：（无）');
  } else {
    const blocking = focus.firstBlocking;
    lines.push(
      `  首条阻断判断：[${blocking.source}/${blocking.code}] ${blocking.message}  (entity=${blocking.entityId})`,
    );
    if (blocking.closeHint !== null) lines.push(`      关闭：${blocking.closeHint}`);
  }
  lines.push(
    `  首个可开工事项：${
      focus.firstReady === null
        ? '（无）'
        : `${focus.firstReady.name} (${focus.firstReady.id}) [${focus.firstReady.status}] 进度：${formatPercent(focus.firstReady.progress)}`
    }`,
  );
  lines.push('');

  // 回合分节：只展示 round/v1 切片；没有回合数据时整节省略，保持旧输出。
  if (handoff.round !== undefined) {
    const round = handoff.round;
    lines.push(
      `回合：开放 ${round.open.total} 个${round.open.truncated ? '（已截断）' : ''} · 已关闭 ${round.closedTotal} 个`,
    );
    if (round.open.entries.length === 0) lines.push('  当前开放：（无）');
    for (const entry of round.open.entries) {
      lines.push(
        `  当前开放：${entry.roundId} · 事项 ${entry.itemId} · 自 r${entry.openedRevision}（${entry.openedAt}）`,
      );
      lines.push(`    意图：${entry.intent}`);
      lines.push(`    开启原因：${entry.reason}`);
      lines.push(
        `    窗口：r${entry.window.fromRevision} → r${entry.window.toRevision}${
          entry.window.closed ? '' : '（未固定）'
        }  固定事实 ${entry.window.total} 条`,
      );
    }
    if (round.open.truncated) {
      lines.push(`    （已截断：显示 ${round.open.entries.length} / 共 ${round.open.total} 个）`);
    }
    if (round.latestClosed === null) {
      lines.push('  最近关闭：（无）');
    } else {
      const closed = round.latestClosed;
      lines.push(`  最近关闭：${closed.roundId} · 事项 ${closed.itemId}`);
      lines.push(`    意图：${closed.intent}`);
      if (closed.close !== null) {
        lines.push(
          `    关闭：r${closed.close.closedRevision}（${closed.close.closedAt}） · 摘要：${closed.close.summary}`,
        );
        lines.push(`    关闭原因：${closed.close.reason}`);
      }
      lines.push(`    窗口固定事实：${closed.window.total} 条`);
    }
    const unresolved = round.unresolved;
    lines.push(
      `  未决问题：${unresolved.openQuestions.entries.length}/${unresolved.openQuestions.total}${
        unresolved.openQuestions.truncated ? '（已截断）' : ''
      }`,
    );
    if (unresolved.openQuestions.entries.length === 0) lines.push('    （无）');
    for (const question of unresolved.openQuestions.entries) {
      lines.push(`    ? [${question.source}] ${question.question}（entity=${question.entityId}）`);
    }
    lines.push(
      `  未确认 blocking 偏差：${unresolved.blocking.entries.length}/${unresolved.blocking.total}${
        unresolved.blocking.truncated ? '（已截断）' : ''
      }`,
    );
    if (unresolved.blocking.entries.length === 0) lines.push('    （无）');
    for (const deviation of unresolved.blocking.entries) {
      lines.push(`    ! [${deviation.code}] ${deviation.message}（entity=${deviation.entityId}）`);
    }
    lines.push('');
  }

  lines.push(
    `有效记忆：${handoff.memory.entries.length} 条（范围 ${handoff.memory.versionId ?? '全部'}，共 ${handoff.memory.total} 条${
      handoff.memory.truncated ? '，已截断' : ''
    }）`,
  );
  if (handoff.memory.entries.length === 0) lines.push('  （无）');
  for (const entry of handoff.memory.entries) {
    lines.push(`  - [${MEMORY_KIND_LABEL[entry.kind]}] ${entry.text}`);
    lines.push(
      `      来源：${entry.source.type} ${entry.source.id} · revision ${entry.source.revision}` +
        (entry.source.time === null ? '' : ` · ${entry.source.time}`),
    );
    lines.push(
      `      状态：${entry.status} · 范围：${entry.scope ?? '（未知）'}` +
        (entry.scopeId === null ? '' : `/${entry.scopeId}`),
    );
  }
  lines.push('');

  lines.push(
    `待判断：${handoff.pending.total} 条${handoff.pending.truncated ? '（已截断）' : ''}`,
  );
  if (handoff.pending.groups.length === 0) lines.push('  （无）');
  for (const group of handoff.pending.groups) {
    lines.push(`  ${INBOX_SEVERITY_LABEL[group.severity]}：${group.entries.length} 条`);
    for (const entry of group.entries) {
      lines.push(`    - [${entry.type}] ${entry.message}`);
      lines.push(`        entity=${entry.entityId}  版本=${entry.versionName}`);
      lines.push(`        关闭：${entry.closeHint}`);
    }
  }
  lines.push('');

  lines.push('下一步：');
  lines.push(`  可开工事项：${handoff.next.totalReady} 个`);
  if (handoff.next.readyItems.length === 0) lines.push('    （无）');
  for (const item of handoff.next.readyItems) {
    lines.push(
      `    + ${item.name} (${item.id}) [${item.status}] 进度：${formatPercent(item.progress)}`,
    );
  }
  lines.push(`  建议：${handoff.next.totalAdvances} 条`);
  if (handoff.next.advances.length === 0) lines.push('    （无）');
  for (const suggestion of handoff.next.advances) {
    lines.push(
      `    [${suggestion.kind}] ${suggestion.reason}${suggestion.nodeId ? ` → ${suggestion.nodeId}` : ''}`,
    );
  }
  lines.push('');

  if (handoff.changes === null) {
    lines.push('变更摘要：（未提供 --since）');
  } else {
    lines.push(...renderBriefChanges(handoff.changes));
  }
  return lines.join('\n');
}

/** 目标已独立成表，不能再用节点树解析。 */
function resolveGoal(state: ProjectState, ref: string) {
  const goal = listGoals(state).find((item) => item.id === ref || item.name === ref);
  if (!goal) fail(`找不到目标「${ref}」`);
  return goal;
}

function projectFlag(args: ParsedArgs): string | undefined {
  return flagString(args.flags, 'project');
}

/** 只把「本地设置」写盘：环境变量里的 token / cookie 绝不落盘。 */
function persist(patch: Partial<CliConfig>): void {
  const file = readConfigFile();
  saveConfig({
    apiUrl: file.apiUrl ?? 'http://127.0.0.1:8091',
    cookie: file.cookie,
    currentProject: file.currentProject,
    ...patch,
  });
}

async function resolveProjectRef(ctx: Ctx, args: ParsedArgs): Promise<ProjectListItem> {
  const projects = await ctx.client.listProjects();
  const ref = projectFlag(args) ?? ctx.config.currentProject;
  if (!ref) fail('请指定 --project <id|名称>，或先运行 rdhub use <项目>');
  return resolveProject(projects, ref);
}

/** 纯本机命令不需要服务端：只用 --project 或本地 currentProject，不调用 API。 */
function resolveLocalProjectId(ctx: Ctx, args: ParsedArgs): string {
  const ref = projectFlag(args) ?? ctx.config.currentProject;
  if (!ref) fail('请指定 --project <项目 id>，或先运行 rdhub use <项目 id>');
  return ref;
}

async function loadModel(ctx: Ctx, args: ParsedArgs) {
  const project = await resolveProjectRef(ctx, args);
  const state = await ctx.client.getState(project.id);
  // 兼容仍在运行旧版（实体拆表前）的 API：旧状态只有一个 nodes 表，节点带 parentId/type；
  // 本地 core 已按 items / systems / versions / itemParents 拆表，读取前先做内存转换（不写回服务器）。
  const legacy = state as typeof state & {
    nodes?: Record<
      string,
      Record<string, unknown> & { type?: string; parentId?: string | null; deletedAt?: string | null }
    >;
  };
  if (!legacy.items && legacy.nodes && typeof legacy.nodes === 'object') {
    const items: Record<string, unknown> = {};
    const systems: Record<string, unknown> = {};
    const versions: Record<string, unknown> = {};
    const itemParents: { itemId: string; parentId: string }[] = [];
    for (const [id, node] of Object.entries(legacy.nodes)) {
      const copy = { ...node, id };
      if (node.type === 'version') versions[id] = copy;
      else if (node.type === 'system') systems[id] = copy;
      else {
        items[id] = copy;
        if (node.parentId) itemParents.push({ itemId: id, parentId: node.parentId });
      }
    }
    Object.assign(state, { items, systems, versions, itemParents });
  }
  // 服务器 API 可能仍是旧版本、未返回 systemLinks；本地 core 已把它当必需字段。
  // 补空数组以跨版本兼容，避免所有读取命令直接崩溃。
  if (!Array.isArray(state.systemLinks)) Object.assign(state, { systemLinks: [] });
  if (!state.goals || typeof state.goals !== 'object') Object.assign(state, { goals: {} });
  if (!Array.isArray(state.progressRecords)) Object.assign(state, { progressRecords: [] });
  if (!Array.isArray(state.expectations)) Object.assign(state, { expectations: [] });
  if (!Array.isArray(state.itemActivities)) Object.assign(state, { itemActivities: [] });
  if (!Array.isArray(state.systemRelations)) Object.assign(state, { systemRelations: [] });
  // 让 --system / --version / expect 等命令能按名称引用系统、版本（它们不在事项树里）。
  registerAuxNodes([
    ...Object.values(state.systems ?? {}),
    ...Object.values(state.versions ?? {}),
  ]);
  const model = new ProjectCalculator(state).itemTree();
  return { project, state, model };
}

async function sendCommand(
  ctx: Ctx,
  projectId: string,
  command: Command,
): Promise<{ revision: number; events: unknown[] }> {
  const state = await ctx.client.getState(projectId);
  return ctx.client.command(projectId, command, state.project.revision);
}

/** 收敛计划的人读输出；不在这里重算规则，全部字段来自 converge/v1。 */
function renderConverge(plan: ConvergePlan): string {
  const lines: string[] = [];
  lines.push(`收敛计划：${plan.version.name}  (${plan.schemaVersion})`);
  lines.push(
    `  revision：${plan.revision}  状态：${plan.version.status}  预期：${
      plan.version.expectation ?? '（未定义）'
    }  交付进度：${formatPercent(plan.version.progress)}`,
  );
  lines.push(
    `  动作：${plan.counts.total} 条（blocking ${plan.counts.blocking} / warning ${
      plan.counts.warning
    }）${plan.truncated ? '  （存在截断）' : ''}`,
  );
  if (plan.empty) lines.push('  （空态：没有需要收敛的来源条目）');

  for (const stage of plan.stages) {
    lines.push('');
    lines.push(
      `[${stage.stage}] ${stage.kept}/${stage.total} 条${stage.sourceTruncated ? '（来源已截断）' : ''}`,
    );
    if (stage.total === 0) {
      lines.push('  （无）');
      continue;
    }
    if (stage.truncated) {
      lines.push(`  已截断：只显示前 ${stage.limit} 条，完整 ${stage.total} 条`);
    }
    for (const action of stage.actions) {
      lines.push(`  [${action.severity}] ${action.code}  ref=${action.refId}`);
      lines.push(`      为什么：${action.why}`);
      if (action.command !== null) lines.push(`      命令：${action.command}`);
      else lines.push(`      TODO：${action.todo ?? '来源没有给出关闭方式'}`);
      if (action.refs.length > 0) {
        lines.push(
          `      引用：${action.refs.join('、')}${action.refsTruncated ? '（已截断）' : ''}`,
        );
      }
    }
  }

  lines.push('');
  if (plan.unknowns.length === 0) {
    lines.push('未知：（无）');
  } else {
    lines.push(`未知：${plan.unknowns.length} 类`);
    for (const unknown of plan.unknowns) {
      lines.push(`  - [${unknown.stage}] ${unknown.code} ×${unknown.count}：${unknown.message}`);
      if (unknown.refs.length > 0) lines.push(`      refs：${unknown.refs.join('、')}`);
    }
  }
  lines.push(`revision：${plan.revision}（生成于 ${plan.generatedAt}）`);
  return lines.join('\n');
}

/** 计划体检的人读输出；不在这里重算规则，全部字段来自 plan-review/v1。 */
function renderPlanReview(review: PlanReview): string {
  const lines: string[] = [];
  lines.push(`计划体检：${review.version.name}  (${review.schemaVersion})`);
  lines.push(`  revision：${review.revision}  状态：${review.version.status}`);
  lines.push(
    `  信号：${review.counts.total} 条（blocking ${review.counts.blocking} / warning ${
      review.counts.warning
    } / info ${review.counts.info}）${review.truncated ? '  （存在截断）' : ''}`,
  );
  if (review.empty) lines.push('  （空态：没有会导致计划修订的信号）');

  for (const stage of review.stages) {
    lines.push('');
    lines.push(
      `[${stage.stage}] ${stage.kept}/${stage.total} 条 · ${stage.projection}${
        stage.sourceTruncated ? '（来源已截断）' : ''
      }`,
    );
    if (stage.total === 0) {
      lines.push('  （无）');
      continue;
    }
    if (stage.truncated) {
      lines.push(`  已截断：只显示前 ${stage.limit} 条，完整 ${stage.total} 条`);
    }
    for (const action of stage.actions) {
      lines.push(`  [${action.severity}] ${action.code}  ref=${action.refId}`);
      lines.push(`      为什么：${action.why}`);
      if (action.command !== null) lines.push(`      命令：${action.command}`);
      else lines.push(`      TODO：${action.todo ?? '来源没有给出关闭方式'}`);
      if (action.refs.length > 0) lines.push(`      引用：${action.refs.join('、')}`);
    }
  }

  lines.push('');
  if (review.unknowns.length === 0) {
    lines.push('未知：（无）');
  } else {
    lines.push(`未知：${review.unknowns.length} 类`);
    for (const unknown of review.unknowns) {
      lines.push(`  - [${unknown.stage}] ${unknown.code} ×${unknown.count}：${unknown.message}`);
      if (unknown.refs.length > 0) lines.push(`      refs：${unknown.refs.join('、')}`);
    }
  }
  lines.push(`边界：${review.boundary}`);
  lines.push(`revision：${review.revision}（生成于 ${review.generatedAt}）`);
  return lines.join('\n');
}

/** 计划修订上下文的人读输出；不在这里重算规则，全部字段来自 replan-context/v1。 */
function renderReplanContext(context: ReplanContext): string {
  const lines: string[] = [];
  lines.push(`计划修订上下文：${context.version.name}  (${context.schemaVersion})`);
  lines.push(
    `  revision：${context.baseRevision}  状态：${context.version.status}  承诺：${
      context.version.promise.length > 0 ? context.version.promise : '（空）'
    }`,
  );
  lines.push(`  预期：${context.version.expectation ?? '（未设置）'}`);
  lines.push(
    `  信号：${context.counts.signals.total} 条（blocking ${context.counts.signals.blocking} / warning ${
      context.counts.signals.warning
    } / info ${context.counts.signals.info}）${
      context.truncation.signals.truncated ? '  （存在截断）' : ''
    }`,
  );
  if (context.signals.length === 0) lines.push('  （没有计划体检信号）');
  for (const signal of context.signals) {
    lines.push(`  [${signal.severity}] ${signal.stage}:${signal.code}  ref=${signal.refId}`);
    lines.push(`      ref：${signal.ref}`);
    lines.push(`      为什么：${signal.why}`);
    if (signal.command !== null) lines.push(`      命令：${signal.command}`);
    else lines.push(`      TODO：${signal.todo ?? '来源没有给出关闭方式'}`);
    if (signal.refs.length > 0) lines.push(`      引用：${signal.refs.join('、')}`);
  }
  lines.push(
    `  草案上下文：子句 ${context.draftContext.clauses.length} · 已确认 Q&A ${context.draftContext.versionQa.length} · 现有树 目标 ${context.draftContext.tree.goals.length} / 系统 ${context.draftContext.tree.systems.length} / 事项 ${context.draftContext.tree.items.length}`,
  );
  lines.push(
    `  来源块：${context.counts.sourceBlocks.kept}/${context.counts.sourceBlocks.total}  活动论证：${context.counts.requirements.active}  未答问询：${context.counts.inquiries.kept}/${context.counts.inquiries.total}  事实：${context.counts.facts.total}`,
  );
  const truncations: string[] = [];
  if (context.truncation.signals.truncated) {
    truncations.push(
      `signals ${context.truncation.signals.kept}/${context.truncation.signals.total}`,
    );
  }
  if (context.truncation.sourceBlocks.truncated) {
    truncations.push(
      `sourceBlocks ${context.truncation.sourceBlocks.kept}/${context.truncation.sourceBlocks.total}`,
    );
  }
  for (const [name, entry] of Object.entries(context.truncation.draftContext)) {
    if (entry.truncated || entry.sourceCapped === true) {
      truncations.push(`${name} ${entry.kept}/${entry.total}`);
    }
  }
  lines.push(`  截断：${truncations.length === 0 ? '（无）' : truncations.join('、')}`);
  for (const hint of context.hints) {
    lines.push(`  提示 [${hint.severity}] ${hint.code}（heuristic）：${hint.message}`);
    lines.push(`      关闭：${hint.closeHint}`);
  }
  lines.push(`  草案合同：${context.draft.schemaVersion} · addresses 命中 ${context.draft.addressSource}`);
  lines.push(`    校验：${context.draft.check}`);
  lines.push(`    提案：${context.draft.propose}`);
  return lines.join('\n');
}

/** 来源列表的人读输出；--json 时输出投影数组。 */
function renderSourceList(sources: readonly SourceEntry[]): string {
  if (sources.length === 0) return '没有来源记录';
  const lines = [`来源（${sources.length} 个）`];
  for (const source of sources) {
    const uri = source.uri === null ? '' : ` · ${source.uri}`;
    lines.push(
      `  - ${source.sourceId} · ${source.title}${uri} · ${source.chunkCount} 块（${source.chunking}）· revision ${source.projectRevision}`,
    );
  }
  return lines.join('\n');
}

/** 单条来源的人读输出：明确列出每个块引用 source:<sourceId>:cN。 */
function renderSource(source: SourceEntry): string {
  const lines = [
    `来源：${source.title}（${source.sourceId}）  (${source.schemaVersion})`,
    `  URI：${source.uri ?? '（无）'}`,
    `  revision：${source.projectRevision}  记录于：${source.recordedAt}  操作者：${source.actorId}`,
    `  分块规则：${source.chunking}  块数：${source.chunkCount}`,
  ];
  if (source.reason !== null) lines.push(`  原因：${source.reason}`);
  lines.push('  块引用：');
  if (source.chunks.length === 0) {
    lines.push(
      source.chunking === 'unknown'
        ? '    （未知分块规则，不按新规则重切）'
        : '    （无）',
    );
  } else {
    for (const chunk of source.chunks) {
      lines.push(`    ${chunk.ref}  ${chunk.text}`);
    }
  }
  lines.push('  原文：', source.text);
  return lines.join('\n');
}

/** 来源上下文的人读输出；--json 时才输出完整协议。 */
function renderSourceContext(context: SourceContext): string {
  const lines: string[] = [];
  lines.push(`来源上下文：${context.version.name}  (${context.schemaVersion})`);
  lines.push(
    `  revision：${context.baseRevision}  状态：${context.version.status}  承诺：${
      context.version.promise.length > 0 ? context.version.promise : '（空）'
    }`,
  );
  lines.push(`  预期：${context.version.expectation ?? '（未定义）'}`);
  lines.push('');

  const sourceTrunc = context.truncation.sources;
  lines.push(
    `来源：${sourceTrunc.total} 个${sourceTrunc.truncated ? `（已截断，只显示 ${sourceTrunc.kept}/${sourceTrunc.total}）` : ''}`,
  );
  for (const source of context.sources) {
    lines.push(`  - ${source.sourceId} · ${source.title} · ${source.chunkCount} 块（${source.chunking}）`);
    for (const chunk of source.chunks) {
      lines.push(`      ${chunk.ref}  ${chunk.text}`);
    }
  }

  const clauseTrunc = context.truncation.clauses;
  lines.push(
    `对账子句：${clauseTrunc.total} 条${clauseTrunc.truncated ? `（已截断，只显示 ${clauseTrunc.kept}/${clauseTrunc.total}）` : ''}`,
  );
  for (const clause of context.clauses) {
    const mark =
      clause.source === 'delivery'
        ? 'delivery'
        : clause.covered
          ? 'covered'
          : clause.explained
            ? 'explained'
            : 'uncovered';
    lines.push(`  - ${clause.ref} [${mark}] ${clause.text}`);
  }

  lines.push(
    `目标：${context.counts.goals.total} 个${context.truncation.goals.truncated ? `（只显示 ${context.goals.length}）` : ''}  事项：${context.counts.items.total} 个${context.truncation.items.truncated ? `（只显示 ${context.items.length}）` : ''}`,
  );
  lines.push(
    `现有论证：${context.counts.requirements.total} 条（active ${context.counts.requirements.active} / superseded ${context.counts.requirements.superseded}）${context.truncation.requirements.truncated ? `（只显示 ${context.requirements.length}）` : ''}`,
  );
  for (const entry of context.requirements) {
    lines.push(`  - ${entry.requirementId} [${entry.kind}/${entry.status}] ${entry.text}`);
  }
  lines.push(
    `未答问询：${context.counts.inquiries.total} 条${context.counts.inquiries.blocking > 0 ? `（阻塞 ${context.counts.inquiries.blocking}）` : ''}`,
  );
  for (const inquiry of context.inquiries) {
    lines.push(`  - ${inquiry.id} ${inquiry.question}${inquiry.blocking ? '（阻塞）' : ''}`);
  }
  lines.push(`事实索引：${context.facts.length} 条（草案 refs 只能引用 facts[].ref）`);
  lines.push(`提示：${context.hints.length} 条（启发式，只是注意力不是结论）`);
  for (const hint of context.hints) {
    lines.push(`  - [${hint.severity}] ${hint.code}  ${hint.message}`);
  }
  lines.push(`草案合同：${context.draft.schemaVersion} · 命令 ${context.draft.command}`);
  lines.push(`  ${context.draft.check}`);
  return lines.join('\n');
}

/** 来源覆盖的人读输出；--json 时才输出完整协议。 */
function renderSourceCoverage(coverage: SourceCoverage): string {
  const lines: string[] = [];
  lines.push(`来源覆盖：${coverage.version.name}  (${coverage.schemaVersion})`);
  lines.push(
    `  revision：${coverage.baseRevision}  状态：${coverage.version.status}  版本：${coverage.version.id}`,
  );
  lines.push(`  边界：${coverage.boundary.statement}`);
  const counts = coverage.counts;
  lines.push(
    `  计数：来源 ${counts.sources} 个 · 块 ${counts.chunks} 块 · mapped ${counts.mapped} / superseded_only ${counts.supersededOnly} / unmapped ${counts.unmapped} / unknown ${counts.unknown}`,
  );
  lines.push(
    `  论证：${counts.requirements.total} 条（active ${counts.requirements.active} / superseded ${counts.requirements.superseded}）`,
  );

  const sourceTrunc = coverage.truncation.sources;
  lines.push(
    `来源（${coverage.sources.length}/${sourceTrunc.total}${sourceTrunc.truncated ? '，已截断' : ''}）：`,
  );
  if (coverage.sources.length === 0) lines.push('  （无来源）');
  for (const source of coverage.sources) {
    lines.push(
      `  - ${source.sourceId} · ${source.title} · ${source.chunking} · ${source.chunkCount} 块 [${source.status}]`,
    );
  }

  const chunkTrunc = coverage.truncation.chunks;
  lines.push(
    `块覆盖（${coverage.chunks.length}/${chunkTrunc.total}${chunkTrunc.truncated ? '，已截断' : ''}）：`,
  );
  if (coverage.chunks.length === 0) lines.push('  （无来源块）');
  for (const chunk of coverage.chunks) {
    const label = chunk.ref === null ? `source:${chunk.sourceId}（unknown chunking）` : chunk.ref;
    lines.push(`  - ${label} [${chunk.status}]`);
    if (chunk.activeRequirementIds.length > 0) {
      lines.push(
        `      有效论证（${chunk.activeCount}）：${chunk.activeRequirementIds.join('、')}${
          chunk.truncation.active.truncated
            ? ` 等（已列 ${chunk.truncation.active.kept}/${chunk.truncation.active.total}）`
            : ''
        }`,
      );
    }
    if (chunk.supersededRequirementIds.length > 0) {
      lines.push(
        `      被取代论证（${chunk.supersededCount}）：${chunk.supersededRequirementIds.join('、')}${
          chunk.truncation.superseded.truncated
            ? ` 等（已列 ${chunk.truncation.superseded.kept}/${chunk.truncation.superseded.total}）`
            : ''
        }`,
      );
    }
  }

  lines.push(`提示：${coverage.hints.length} 条（启发式，只是注意力不是结论）`);
  for (const hint of coverage.hints) {
    lines.push(`  - [${hint.severity}] ${hint.code}  ${hint.message}`);
    lines.push(`      ${hint.closeHint}`);
  }
  return lines.join('\n');
}

/** 需求论证上下文的人读输出；--json 时才输出完整协议。 */
function renderRequirementContext(context: RequirementContext): string {
  const lines: string[] = [];
  lines.push(`需求论证：${context.version.name}  (${context.schemaVersion})`);
  lines.push(
    `  revision：${context.baseRevision}  状态：${context.version.status}  承诺：${
      context.version.promise.length > 0 ? context.version.promise : '（空）'
    }`,
  );
  lines.push(`  预期：${context.version.expectation ?? '（未定义）'}`);

  const clauses = context.truncation.clauses;
  lines.push('');
  lines.push(
    `对账子句：${clauses.total} 条${
      clauses.truncated ? `（已截断，只显示 ${clauses.kept}/${clauses.total}）` : ''
    }`,
  );
  for (const clause of context.clauses) {
    const mark =
      clause.source === 'delivery'
        ? 'delivery'
        : clause.covered
          ? 'covered'
          : clause.explained
            ? 'explained'
            : 'uncovered';
    lines.push(`  - ${clause.ref} [${mark}] ${clause.text}`);
  }

  const requirements = context.truncation.requirements;
  lines.push('');
  lines.push(
    `现有论证：${context.counts.requirements.active} 条活动 / ${context.counts.requirements.total} 条${
      requirements.truncated
        ? `（已截断，只显示 ${requirements.kept}/${requirements.total}）`
        : ''
    }`,
  );
  if (context.requirements.length === 0) lines.push('  （无）');
  for (const entry of context.requirements) {
    lines.push(`  - [${entry.kind}] ${entry.text}`);
    if (entry.refs.length > 0) lines.push(`      引用：${entry.refs.join('、')}`);
    if (entry.falsify !== null) lines.push(`      可证伪：${entry.falsify}`);
  }

  lines.push('');
  lines.push(`来源事实：${context.counts.facts.total} 条`);
  for (const fact of context.facts) {
    lines.push(`  ${fact.ref}  ${fact.label}${fact.detail === null ? '' : `  (${fact.detail})`}`);
  }

  const truncated = (
    Object.entries(context.truncation) as Array<
      [string, RequirementContext['truncation'][keyof RequirementContext['truncation']]]
    >
  ).filter(([, entry]) => entry.truncated);
  if (truncated.length > 0) {
    lines.push('');
    lines.push('截断：');
    for (const [name, entry] of truncated) {
      lines.push(`  ${name}：${entry.kept}/${entry.total}（limit ${entry.limit}）`);
    }
  }

  lines.push('');
  lines.push('提示（启发式，不是结论）：');
  if (context.hints.length === 0) lines.push('  （无）');
  for (const hint of context.hints) {
    lines.push(`  - ${hint.code} [${hint.severity}] ${hint.message}`);
    lines.push(`      ${hint.closeHint}`);
  }

  lines.push('');
  lines.push(
    `草案合同：${context.draft.schemaVersion}（${context.draft.command}，${context.draft.kinds.join(' / ')}）`,
  );
  lines.push(`  校验：${context.draft.check}`);
  lines.push(`  提案：${context.draft.propose}`);
  lines.push(`  读回：${context.draft.readBack}`);
  return lines.join('\n');
}

/** 完成策略的人读输出；--json 时才输出完整协议。 */
function renderCompletionPolicy(policy: CompletionPolicyProjection): string {
  const lines: string[] = [];
  lines.push(
    `完成策略：${policy.target.name}（${policy.target.kind} ${policy.target.id}）  (${policy.schemaVersion})`,
  );
  lines.push(`  revision：${policy.revision}`);
  if (policy.source === null) {
    lines.push('  来源：（未声明）');
    lines.push('  结论：没有完成策略，默认不额外约束。');
    return lines.join('\n');
  }
  lines.push(
    `  来源：版本 ${policy.source.versionId} · r${policy.source.projectRevision} · ${policy.source.recordedAt}`,
  );
  lines.push(`  记录者：${policy.source.actorId}（${policy.source.actorType}）`);
  lines.push(`  原因：${policy.source.reason}`);
  lines.push('');
  lines.push('要求：');
  for (const entry of policy.requirements) {
    const mark = entry.satisfied ? '已满足' : '未满足';
    lines.push(
      `  [${entry.code}] ${mark}  检查必要验收条件 ${entry.checked} 条`,
    );
    if (entry.satisfied) continue;
    lines.push(`      关闭：${entry.closeHint}`);
    for (const unmet of entry.unmet) {
      lines.push(
        `      - ${unmet.itemName}（${unmet.itemId}） · ${unmet.criterionDescription}（${unmet.criterionId}） · ${unmet.outcome}`,
      );
      lines.push(`        关闭：${unmet.closeHint}`);
    }
    if (entry.omitted > 0) lines.push(`      … 另有 ${entry.omitted} 条未显示`);
  }
  lines.push('');
  lines.push(
    `结论：${policy.satisfied ? '已满足' : `未满足（${policy.unmetTotal} 条必要条件）`}`,
  );
  return lines.join('\n');
}

/** 委派监督台账的人读输出；--json 时才输出完整协议。 */
function renderDelegationLedger(ledger: DelegationLedgerProjection): string {
  const lines: string[] = [];
  lines.push(`委派监督台账：${ledger.summary}  (${ledger.schemaVersion})`);
  lines.push(`  revision：${ledger.revision}`);
  lines.push(
    `  当前授权：${
      ledger.policy === null
        ? '无授权'
        : ledger.revoked
          ? '无授权（已撤销）'
          : ledger.grants.join('、')
    }`,
  );
  if (ledger.budget === null) {
    lines.push('  预算：（无策略）');
  } else {
    lines.push(
      `  预算：已用 ${ledger.budget.used}/${ledger.budget.max} · 剩余 ${ledger.budget.remaining}` +
        ` · 每份提案最多 ${ledger.budget.maxCommands} 条命令` +
        (ledger.budget.active ? '' : '（授权已撤销，预算不再生效）'),
    );
  }

  lines.push(
    `  策略历史（共 ${ledger.policyHistoryTotal} 条，显示 ${ledger.policyHistory.length} 条，最新在前）：`,
  );
  if (ledger.policyHistory.length === 0) lines.push('    （无）');
  for (const entry of ledger.policyHistory) {
    lines.push(
      `    ${entry.current ? '*' : '-'} ${entry.policyId}  r${entry.projectRevision}  ${entry.recordedAt}`,
    );
    lines.push(
      `        ${entry.revoked ? '已撤销' : entry.grants.join('、')}` +
        ` · 上限 ${entry.maxCommands} 条命令 / ${entry.maxApprovals} 次批准 · ${entry.reason}`,
    );
  }
  if (ledger.policyHistoryTruncated) {
    lines.push(
      `    … 另有 ${ledger.policyHistoryTotal - ledger.policyHistory.length} 条未显示（截断）`,
    );
  }

  lines.push(
    `  代批历史（共 ${ledger.approvalsTotal} 次，显示 ${ledger.approvals.length} 次，最新在前）：`,
  );
  if (ledger.approvals.length === 0) lines.push('    （无）');
  for (const entry of ledger.approvals) {
    lines.push(
      `    - ${entry.proposalId}（变更集 ${entry.planId}） ${entry.status}` +
        ` · 批准 r${entry.approvalRevision}` +
        ` · 应用 ${entry.appliedRevision === null ? '未应用' : `r${entry.appliedRevision}`}`,
    );
    lines.push(
      `        命令 ${entry.commandCount}：${entry.commandSummary || '（无）'}` +
        ` · 来源策略 ${entry.policyId}（${entry.grantCodes.join('、')}）`,
    );
  }
  if (ledger.approvalsTruncated) {
    lines.push(
      `    … 另有 ${ledger.approvalsTotal - ledger.approvals.length} 次未显示（截断）`,
    );
  }

  lines.push('  提示（heuristic，不作为门禁结论）：');
  if (ledger.hints.length === 0) lines.push('    （无）');
  for (const hint of ledger.hints) {
    const refs =
      hint.refs.length === 0
        ? ''
        : ` · ${hint.refs.join('、')}${hint.refsTruncated ? `…（全量 ${hint.count}）` : ''}`;
    lines.push(`    [${hint.code}] ${hint.message}${refs}`);
  }
  return lines.join('\n');
}

/** 影响预览的人读输出：只读重放，不改变任何提案状态。 */
function renderDelegationPreview(preview: DelegationPreview): string {
  const lines: string[] = [];
  lines.push(`委派影响预览（只读，不落库）：${preview.summary}`);
  lines.push(`  revision：${preview.revision}`);
  lines.push(
    `  假设策略：${preview.policy.grants.length === 0 ? '（无授权）' : preview.policy.grants.join('、')}` +
      ` · 每份提案最多 ${preview.policy.maxCommands} 条命令` +
      ` · 累计 ${preview.policy.maxApprovals} 次批准`,
  );
  lines.push(
    `  重放预算：已用 ${preview.budget.used}/${preview.budget.max} · 剩余 ${preview.budget.remaining}` +
      (preview.budget.exhausted ? '（已用尽）' : ''),
  );
  lines.push(`  命中提案（${preview.matched}）：`);
  if (preview.matches.length === 0) lines.push('    （无）');
  for (const match of preview.matches) {
    lines.push(
      `    - ${match.proposalId}（变更集 ${match.planId}） 命令 ${match.commandCount}` +
        ` · ${match.grantCodes.join('、')} · 剩余 ${match.remainingAfter} · ${match.status}`,
    );
  }
  if (preview.matchesTruncated) {
    lines.push(
      `    … 另有 ${preview.matched - preview.matches.length} 份未显示（截断；全量 ${preview.matched} 份）`,
    );
  }
  return lines.join('\n');
}

/** 提案委派评估的人读输出：文本只给结论，逐条原因在 --json 里。 */
function renderDelegationEvaluation(evaluation: DelegationEvaluation): string {
  return evaluation.summary;
}

/** 学习上下文的人读分节；--json 时才输出完整协议。 */
function renderLearnContext(context: LearnContext): string {
  const lines: string[] = [];
  lines.push(
    `交付学习：${context.schemaVersion} · revision ${context.projectRevision} · 生成于 ${context.generatedAt}`,
  );
  const source = context.source;
  lines.push(
    `来源：${source.name}（${source.versionId}） 状态 ${source.status} · 交付 ${
      source.delivery.decision ?? 'unknown'
    }（${source.delivery.state}） · revision ${
      source.delivery.revision === null ? 'unknown' : source.delivery.revision
    }`,
  );
  lines.push(
    `  交付原因：${source.delivery.reason ?? '（无）'} · 预期：${
      source.expectation ?? '（未设置）'
    }（修订 ${source.expectationRevisions}）`,
  );
  lines.push(
    `目标：${
      context.target === null
        ? '（未指定，不猜）'
        : `${context.target.name}（${context.target.versionId}） 状态 ${context.target.status} · 预期 ${
            context.target.expectation ?? '（未设置）'
          }（修订 ${context.target.expectationRevisions}）`
    }`,
  );
  lines.push(
    `候选版本（${context.candidates.length}）：${
      context.candidates.length === 0
        ? '（无）'
        : context.candidates.map((candidate) => `${candidate.name}（${candidate.versionId}）`).join(' / ')
    }`,
  );

  lines.push('');
  lines.push(`分节（固定顺序，共 ${context.facts.length} 条事实）：`);
  for (const section of context.sections) {
    const truncation = context.truncation[section.key];
    lines.push(
      `  - ${section.key}：${section.keptLength}/${section.originalLength}${
        section.truncated ? `（已截断，limit ${section.limit}）` : ''
      }${section.unknown === 0 ? '' : ` · unknown ${section.unknown}`}${
        truncation.sourceCapped ? ' · 上游已封顶' : ''
      }`,
    );
  }

  lines.push('');
  lines.push('事实：');
  if (context.facts.length === 0) lines.push('  （无）');
  for (const fact of context.facts) {
    lines.push(
      `  - [${fact.section}] ${fact.ref}${fact.unknown ? ' [unknown]' : ''}  ${fact.label}`,
    );
    if (fact.detail.length > 0) lines.push(`      ${fact.detail}`);
  }

  lines.push('');
  lines.push('提示（启发式，不是结论）：');
  if (context.hints.length === 0) lines.push('  （无）');
  for (const hint of context.hints) {
    lines.push(`  - ${hint.code} [${hint.severity}] ${hint.message}`);
    lines.push(`      ${hint.closeHint}`);
  }

  lines.push('');
  lines.push(
    `草案合同：${context.contract.schemaVersion}（${context.contract.operations.join(' / ')}）`,
  );
  lines.push(
    `  上限：操作 ${context.contract.limits.operations} / refs ${context.contract.limits.refs} / reason ${context.contract.limits.reason} / intent ${context.contract.limits.intent}`,
  );
  lines.push(`  信封：${context.contract.envelope}`);
  lines.push(`  引用：${context.contract.reference}`);
  lines.push(`  校验：${context.contract.check}`);
  lines.push(`  提案：${context.contract.propose}`);
  lines.push(`  批准：${context.contract.approve}`);
  lines.push(`  应用：${context.contract.apply}`);
  lines.push(`  读回：${context.contract.readBack}`);
  return lines.join('\n');
}

/** 承诺证明的人读输出；--json 时才输出完整协议。 */
function renderPromiseProof(proof: PromiseProof): string {
  const lines: string[] = [];
  lines.push(`承诺证明：${proof.version.name}  (id=${proof.version.id})`);
  lines.push(
    `  revision：${proof.revision}  对账：${proof.version.alignment}  交付：${
      proof.version.delivery.length > 0 ? proof.version.delivery : '（空）'
    }`,
  );
  if (proof.version.expectation !== null) lines.push(`  预期：${proof.version.expectation}`);
  if (proof.version.staleReasons.length > 0) {
    lines.push(`  对账过期：${proof.version.staleReasons.join(' / ')}`);
  }
  const counts = proof.counts;
  lines.push(
    `  子句 ${counts.clauses} 条 · supported ${counts.supportedClauses} / unproven ${counts.unprovenClauses}` +
      ` · gaps ${counts.gaps}（blocking ${counts.blocking} / warning ${counts.warning}）`,
  );
  lines.push(
    `  目标 ${counts.goals}（已取消 ${counts.cancelledGoals} / 缺失 ${counts.missingGoals}）` +
      ` · 事项 ${counts.items}（完成 ${counts.completedItems} / 未完成 ${counts.unfinishedItems}` +
      ` / 已取消 ${counts.cancelledItems} / 不活跃 ${counts.inactiveItems}）`,
  );
  if (proof.truncated) {
    lines.push(`  （只显示前 ${proof.clauses.length} 条子句；计数与提示覆盖完整投影）`);
  }
  for (const clause of proof.clauses) {
    const progress =
      clause.items.progress === null
        ? '未知'
        : `${Math.round(clause.items.progress * 100)}%`;
    const text = clause.text.trim().length > 0 ? clause.text : '未知';
    lines.push('');
    lines.push(
      `[${clause.status}] ${clause.key} · ${text}  (source=${clause.source}, supported=${
        clause.supported ? '是' : '否'
      })`,
    );
    lines.push(
      `  目标 ${clause.goals.length} · 事项 ${clause.items.total}（完成 ${clause.items.completed}` +
        ` / 未完成 ${clause.items.unfinished} / 已取消 ${clause.items.cancelled}` +
        ` / 不活跃 ${clause.items.inactive}）· 进度 ${progress}`,
    );
    const unnamedGoals = clause.goals.filter((goal) => goal.name === null);
    if (unnamedGoals.length > 0) {
      lines.push(`  目标名未知：${unnamedGoals.map((goal) => goal.id).join(', ')}`);
    }
    if (clause.items.truncated) {
      lines.push(
        `  事项列表已截断：${clause.items.keptCount}/${clause.items.originalCount}（limit ${clause.items.limit}）`,
      );
    }
    const unnamedItems = clause.items.entries.filter((item) => item.name === null);
    if (unnamedItems.length > 0) {
      lines.push(`  事项名未知：${unnamedItems.map((item) => item.id).join(', ')}`);
    }
    for (const gap of clause.gaps) {
      lines.push(`  - ${gap.code} ×${gap.count} [${gap.severity}] ${gap.message}`);
      if (gap.refs.length > 0) lines.push(`      refs: ${gap.refs.join(', ')}`);
      if (gap.truncated) {
        lines.push(
          `      refs 已截断：${gap.keptCount}/${gap.originalCount}（limit ${gap.refLimit}）`,
        );
      }
    }
  }
  if (proof.hints.length > 0) {
    lines.push('');
    lines.push('提示（启发式，不是结论）：');
    for (const hint of proof.hints) {
      lines.push(`  - ${hint.code} ×${hint.count} [${hint.severity}] ${hint.closeHint}`);
      if (hint.truncated) {
        lines.push(
          `      refs 已截断：${hint.keptCount}/${hint.originalCount}（limit ${hint.refLimit}）`,
        );
      }
    }
  }
  lines.push('');
  lines.push('未知：');
  if (proof.unknowns.length === 0) {
    lines.push('  - 无');
  } else {
    for (const unknown of proof.unknowns) {
      lines.push(`  - ${unknown.code} ×${unknown.count} ${unknown.message}`);
      if (unknown.refs.length > 0) lines.push(`      refs: ${unknown.refs.join(', ')}`);
    }
  }
  return lines.join('\n');
}

type Handler = (ctx: Ctx, args: ParsedArgs) => Promise<void>;

/** 提案回执的人读输出：提案头 → 状态分组 → 计数 → 固定边界声明。 */
function renderPlanOutcome(outcome: PlanOutcome): string {
  const { proposal } = outcome;
  const lines: string[] = [
    `提案回执 ${outcome.schemaVersion}：${proposal.proposalId}（变更集 ${proposal.planId}）`,
    `  状态：${PROPOSAL_STATUS_LABEL[proposal.status]}  revision ${outcome.revision}  基线 ${proposal.baselineRevision}` +
      (proposal.appliedRevision === null ? '' : `  应用 revision ${proposal.appliedRevision}`),
    `  原因：${proposal.reason}`,
    `  命令：${proposal.commandCount} 条`,
  ];
  if (outcome.state === 'not_applied') {
    lines.push(`  未应用：${outcome.notAppliedReason ?? '提案未应用'}；不构建回执。`);
    lines.push(`  边界：${outcome.boundary}`);
    return lines.join('\n');
  }
  for (const status of OUTCOME_STATUSES) {
    const targets = outcome.targets.filter((target) => target.status === status);
    lines.push(`[${status}] ${targets.length}`);
    for (const target of targets) {
      lines.push(`  ${target.ref}  ${target.label}`);
      lines.push(
        `    ${target.status}${target.closedBy === null ? '' : `/${target.closedBy}`}` +
          `  revision ${target.basisRevision ?? '-'}  ${target.detail}`,
      );
    }
  }
  lines.push(
    `  计数：targets ${outcome.counts.targets} / closed ${outcome.counts.closed} / open ${outcome.counts.open}` +
      ` / unknown ${outcome.counts.unknown} / 不可复核命令 ${outcome.unobservableCommands}`,
  );
  lines.push(`  边界：${outcome.boundary}`);
  return lines.join('\n');
}

/** 推进回执台账的人读输出：版本头 → 每引用聚合 → 全量计数 → 显式截断说明。 */
function renderOutcomeLedger(ledger: OutcomeLedger): string {
  const lines: string[] = [
    `推进回执台账 ${ledger.schemaVersion}：${ledger.versionName}（${ledger.versionId}）`,
    `  revision ${ledger.revision}  引用：${ledger.ref ?? '全部'}  条目：${ledger.total}${
      ledger.truncated ? `（显示 ${ledger.entries.length}，limit ${ledger.limit}）` : ''
    }`,
  ];
  if (ledger.entries.length === 0) {
    lines.push('  - 没有已应用的推进尝试');
  }
  for (const entry of ledger.entries) {
    lines.push(
      `  ${entry.repeated ? '[重复]' : '[历史]'} ${entry.ref}  ${entry.label}`,
      `    尝试 ${entry.attemptCount} 次  连续未关闭 ${entry.consecutiveOpen} 次` +
        `  最新 ${entry.lastStatus}${entry.lastClosedBy === null ? '' : `/${entry.lastClosedBy}`}` +
        `  变更集 ${entry.lastPlanId}  revision ${entry.lastRevision}`,
    );
  }
  lines.push(
    `  计数：refs ${ledger.counts.refs} / attempts ${ledger.counts.attempts} / repeated ${ledger.counts.repeated}` +
      ` / closed ${ledger.counts.closed} / open ${ledger.counts.open} / unknown ${ledger.counts.unknown}`,
  );
  if (ledger.truncated) {
    lines.push(
      `  已截断：仅显示 ${ledger.entries.length}/${ledger.total} 条（limit ${ledger.limit}）；计数为截断前全量。`,
    );
  }
  return lines.join('\n');
}

/**
 * `case apply`：把案件的显式选项编译成既有命令并提交。
 *
 * - 目标省略时用 nextCase；
 * - 批准 / 驳回 / 应用全部经 commandBatch；
 * - 应用请求与 plan apply 同形：提案命令 + planId + reason + expectedRevision；
 * - --dry-run 只做服务端预演，不改 revision，失败不落库。
 */
async function runCaseApply(ctx: Ctx, args: ParsedArgs, target?: string): Promise<void> {
  const usage =
    '用法：rdhub case apply [<目标>] --option <key> [--reason <原因>] [--answer-text <回答>]' +
    ' [--review-at <YYYY-MM-DD>] [--round-summary <摘要>] [--work-goal <目标>] [--yes] [--dry-run] [--json]';
  const optionRaw = flagString(args.flags, 'option');
  if (optionRaw === undefined) fail(usage);
  if (args.flags['reason'] !== undefined && flagString(args.flags, 'reason') === undefined) {
    fail('--reason 需要原因');
  }
  for (const name of ['answer-text', 'review-at', 'round-summary', 'work-goal'] as const) {
    if (args.flags[name] !== undefined && flagString(args.flags, name) === undefined) {
      fail(`--${name} 需要值`);
    }
  }
  const reason = flagString(args.flags, 'reason')?.trim();
  const answerText = flagString(args.flags, 'answer-text');
  const reviewAt = flagString(args.flags, 'review-at');
  const roundSummary = flagString(args.flags, 'round-summary');
  const workGoal = flagString(args.flags, 'work-goal');
  const dryRun = flagBool(args.flags, 'dry-run');
  const { project, state } = await loadModel(ctx, args);

  let judgement: Case;
  try {
    judgement =
      target === undefined
        ? nextCase(state, { generatedAt: state.project.updatedAt })
        : buildCase(state, target, { generatedAt: state.project.updatedAt });
  } catch (error) {
    return failDomain(error);
  }

  let plan: CaseActionPlan;
  try {
    plan = caseActionPlan(state, judgement, optionRaw as CaseOptionKey, {
      reason: reason ?? null,
      answerText: answerText ?? null,
      reviewAt: reviewAt ?? null,
      roundSummary: roundSummary ?? null,
      workGoal: workGoal ?? null,
    });
  } catch (error) {
    return failDomain(error);
  }
  if (!dryRun && plan.requiresConfirmation && !flagBool(args.flags, 'yes')) {
    fail(`选项 ${plan.optionKey} 只能由人执行：请加 --yes 显式确认`);
  }

  const request = {
    commands: plan.commands,
    expectedRevision: state.project.revision,
    ...(dryRun ? { dryRun: true } : {}),
    ...(plan.planId === null ? {} : { planId: plan.planId }),
    ...(plan.reason === null ? {} : { reason: plan.reason }),
  };
  const result = await ctx.client.commandBatch(project.id, request);

  const proposal = judgement.proposal;
  if (flagBool(args.flags, 'json')) {
    print({
      ...result,
      case: {
        target: judgement.target,
        option: plan.optionKey,
        mode: plan.mode,
        proposalId: proposal?.proposalId ?? null,
        planId: plan.planId,
      },
    });
    return;
  }

  const lines = [
    dryRun
      ? `预演：${result.commands.length} 条命令（未落库）`
      : plan.mode === 'apply'
        ? `已应用：${result.commands.length} 条命令`
        : plan.optionKey === 'approve'
          ? `已批准（尚未应用）：${proposal?.proposalId ?? ''}`
          : plan.optionKey === 'reject'
            ? `已驳回：${proposal?.proposalId ?? ''}`
            : `已执行：${plan.optionKey}`,
    `  目标：${judgement.target?.kind ?? 'empty'}:${judgement.target?.id ?? ''}`,
    `  选项：${plan.optionKey}（${plan.mode}）`,
  ];
  if (plan.planId !== null) {
    lines.push(
      `  变更集：${plan.planId}${plan.reason === null ? '' : `（${plan.reason}）`}`,
    );
  }
  for (const step of result.commands) {
    const events = step.events.map((event) => event.type).join('、') || '无事件';
    lines.push(`  ${step.index + 1}. ${step.type} → revision ${step.revision}，${events}`);
  }
  if (result.diff) {
    lines.push(...renderPlanDiff(result.diff, flagBool(args.flags, 'verbose')));
  }
  if (plan.mode === 'command' && plan.optionKey === 'approve' && proposal !== null) {
    lines.push(`  应用：rdhub case apply ${proposal.proposalId} --option apply`);
  }
  if (plan.mode === 'command' && plan.optionKey === 'reject') {
    lines.push('  驳回不等于应用；如需继续请重新提案。');
  }
  lines.push(
    dryRun
      ? `  当前 revision 保持 ${result.startRevision}（预演不改事实）`
      : `  revision：${result.startRevision} → ${result.revision}`,
  );
  process.stdout.write(`${lines.join('\n')}\n`);
}

const handlers: Record<string, Handler> = {
  async login(ctx, args) {
    const username = flagString(args.flags, 'username') ?? args.positionals[0];
    const password = flagString(args.flags, 'password') ?? args.positionals[1];
    if (!username || !password) fail('用法：rdhub login --username <u> --password <p>');
    const result = await ctx.client.login(username, password);
    if (!result.setCookie) fail('登录成功但后端没有返回会话 Cookie');
    saveConfig({
      apiUrl: readConfigFile().apiUrl ?? 'http://127.0.0.1:8091',
      cookie: result.setCookie.split(';')[0],
      currentProject: readConfigFile().currentProject,
    });
    print({ user: result.user, config: configPath() });  },

  async logout(ctx) {
    try {
      await ctx.client.logout();
    } catch {
      /* 会话可能已失效 */
    }
    persist({ cookie: undefined });
    print({ ok: true });
  },

  async whoami(ctx) {
    print(await ctx.client.me());
  },

  async projects(ctx) {
    const projects = await ctx.client.listProjects();
    print({
      current: ctx.config.currentProject,
      projects: projects.map((project) => ({
        id: project.id,
        name: project.name,
        revision: project.revision,
        nodeCount: project.nodeCount,
        updatedAt: project.updatedAt,
      })),
    });
  },

  async use(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub use <id|名称>');
    const project = resolveProject(await ctx.client.listProjects(), ref);
    persist({ currentProject: project.id });
    print({ current: { id: project.id, name: project.name } });
  },

  async 'project create'(ctx, args) {
    const name = args.positionals[0];
    if (!name) fail('用法：rdhub project create <名称>');
    const created = await ctx.client.createProject(name);
    persist({ currentProject: created.id });
    print(created);
  },

  async 'project rename'(ctx, args) {
    const name = args.positionals[0];
    if (!name) fail('用法：rdhub project rename <新名称>');
    const project = await resolveProjectRef(ctx, args);
    print(await ctx.client.renameProject(project.id, { name }));
  },

  async tree(ctx, args) {
    const { model } = await loadModel(ctx, args);
    if (flagBool(args.flags, 'json')) {
      print(model);
      return;
    }
    const depth = flagNumber(args.flags, 'depth') ?? Number.POSITIVE_INFINITY;
    process.stdout.write(`${renderTree(model, depth)}\n`);
  },

  async show(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub show <节点>');
    const { model } = await loadModel(ctx, args);
    print(resolveNode(model, ref));
  },

  /**
   * 开工包：一条只读命令给出事实、约束与行动空间。
   * 事项与版本自动识别；generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致。
   * --check 只输出缺口：存在 blocking 缺口时按业务错误退出 1，否则 0（warning 不影响退出码）。
   */
  async brief(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub brief <节点> [--json] [--check] [--since <revision>]');
    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    const check = flagBool(args.flags, 'check');
    const sinceRevision = parseSinceRevision(state, args);
    // Q&A 是版本维度的事实：事项取所属版本，版本取自身；不在版本下就不注入。
    const versionId =
      state.versions[target.id] !== undefined
        ? target.id
        : containingVersionId(state, target.id);
    // --check 只输出缺口，不读取 Q&A，避免多余的网络依赖。
    const versionQa =
      check || versionId === null
        ? []
        : await ctx.client.listVersionQa(project.id, versionId);
    const brief = buildBrief(state, target.id, {
      generatedAt: state.project.updatedAt,
      versionQa,
      ...(sinceRevision === undefined ? {} : { sinceRevision }),
    });
    if (check) {
      if (flagBool(args.flags, 'json')) {
        print(brief.gaps);
      } else {
        process.stdout.write(`${renderGaps(brief.gaps)}\n`);
      }
      if (brief.gaps.some((gap) => gap.severity === 'blocking')) process.exitCode = 1;
      return;
    }
    if (flagBool(args.flags, 'json')) {
      print(brief);
      return;
    }
    process.stdout.write(
      `${'targetKind' in brief ? renderVersionBrief(brief) : renderWorkBrief(brief)}\n`,
    );
  },

  /**
   * 增量包：自 --since（省略为 0）以来的工作与判断事实。
   * `catchup brief` 只排版同一个包（Markdown），`catchup narrative check` 只校验叙事合同。
   * generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致。
   */
  async catchup(ctx, args) {
    const sub = args.positionals[0];

    if (sub === 'brief') {
      const limitRaw = flagString(args.flags, 'limit');
      if (args.flags['limit'] !== undefined && limitRaw === undefined) {
        fail('--limit 需要正整数');
      }
      const limit = limitRaw === undefined ? undefined : Number(limitRaw);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
        fail(`--limit 必须是正整数：${limitRaw}`);
      }
      const version = flagString(args.flags, 'version');
      if (args.flags['version'] !== undefined && version === undefined) {
        fail('--version 需要版本 id 或名称');
      }
      const out = flagString(args.flags, 'out');
      if (args.flags['out'] !== undefined && out === undefined) {
        fail('--out 需要文件路径');
      }

      const { state } = await loadModel(ctx, args);
      let anchor: CatchupAnchor;
      try {
        anchor = resolveCatchupAnchor(state, args, version);
      } catch (error) {
        return failDomain(error);
      }
      let packet: Catchup;
      try {
        packet = buildCatchup(state, {
          sinceRevision: anchor.sinceRevision,
          generatedAt: state.project.updatedAt,
          ...(version === undefined ? {} : { versionId: version }),
          ...(limit === undefined ? {} : { limit }),
        });
      } catch (error) {
        return failDomain(error);
      }
      const anchorNote =
        anchor.source === 'explicit' ? '' : `> 锚点：${catchupAnchorNote(anchor)}\n\n`;
      const markdown = `${anchorNote}${renderCatchupMarkdown(packet)}`;
      if (out !== undefined) {
        writeFileSync(out, `${markdown}\n`, 'utf8');
        process.stdout.write(
          `已写入人读简报：${out}\nrevision：${packet.revision} · 窗口 (${packet.window.sinceRevision}, ${packet.window.currentRevision}]${
            anchor.source === 'explicit' ? '' : ` · ${catchupAnchorNote(anchor)}`
          }\n`,
        );
        return;
      }
      process.stdout.write(`${markdown}\n`);
      return;
    }

    if (sub === 'narrative') {
      if (args.positionals[1] !== 'check') {
        fail('用法：rdhub catchup narrative check --from <文件> [--since <revision>] [--json]');
      }
      const from = flagString(args.flags, 'from');
      if (args.flags['from'] !== undefined && from === undefined) {
        fail('--from 需要文件路径');
      }
      if (from === undefined) {
        fail('用法：rdhub catchup narrative check --from <文件> [--since <revision>] [--json]');
      }

      const { state } = await loadModel(ctx, args);
      let anchor: CatchupAnchor;
      try {
        anchor = resolveCatchupAnchor(state, args);
      } catch (error) {
        return failDomain(error);
      }
      let packet: Catchup;
      try {
        packet = buildCatchup(state, {
          sinceRevision: anchor.sinceRevision,
          generatedAt: state.project.updatedAt,
        });
      } catch (error) {
        return failDomain(error);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(from, 'utf8')) as unknown;
      } catch (error) {
        fail(`无法读取叙事文件 ${from}：${String(error)}`);
      }
      const result = validateCatchupNarrative(packet, parsed);
      if (flagBool(args.flags, 'json')) {
        print(result);
      } else {
        const lines: string[] = [];
        lines.push(
          `叙事校验：catchup-narrative/v1 · ${result.accepted ? '通过' : '拒绝'} · revision ${packet.revision} · 窗口 (${packet.window.sinceRevision}, ${packet.window.currentRevision}]`,
        );
        if (result.accepted) {
          result.claims.forEach((claim, index) => {
            lines.push(`  ${index + 1}. ${claim.text}`);
            lines.push(`     cite：${claim.cites.join('、')}`);
          });
        }
        if (result.rejectedCites.length > 0) {
          lines.push(`拒绝引用（${result.rejectedCites.length} 条）：`);
          for (const cite of result.rejectedCites) lines.push(`  - ${cite}`);
        }
        if (result.warnings.length > 0) {
          lines.push(`原因（${result.warnings.length} 条）：`);
          for (const warning of result.warnings) lines.push(`  - ${warning}`);
        }
        lines.push(`锚点：${catchupAnchorNote(anchor)}`);
        lines.push('叙事不是简报内容：校验不写库、不改 revision、不并入包。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      if (!result.accepted) process.exitCode = 1;
      return;
    }

    if (sub !== undefined) {
      fail(
        '用法：rdhub catchup [--since <revision>] [--version <版本>] [--limit N] [--json]；' +
          '或 catchup brief / catchup narrative check',
      );
    }

    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }

    const { state } = await loadModel(ctx, args);
    let anchor: CatchupAnchor;
    try {
      anchor = resolveCatchupAnchor(state, args, version);
    } catch (error) {
      return failDomain(error);
    }
    let catchup: Catchup;
    try {
      catchup = buildCatchup(state, {
        sinceRevision: anchor.sinceRevision,
        generatedAt: state.project.updatedAt,
        ...(version === undefined ? {} : { versionId: version }),
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(catchup);
      return;
    }
    process.stdout.write(`${renderCatchup(catchup, anchor)}\n`);
  },

  /**
   * 记录汇报快照：只追加 report.recorded（人执行）。
   * 快照由命令层按 report/v1 生成并冻结，CLI 只提交 label / versionId / reason。
   */
  async 'report record'(ctx, args) {
    const ref = args.positionals[0];
    const label = flagString(args.flags, 'label')?.trim();
    if (!label) {
      fail('用法：rdhub report record [<版本>] --label <标签> --reason <原因> [--json]');
    }
    if (label.length > REPORT_LABEL_MAX_LENGTH) {
      fail(
        `--label 去空白后必须是 1–${REPORT_LABEL_MAX_LENGTH} 字：${label.length}`,
      );
    }
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason) {
      fail('用法：rdhub report record [<版本>] --label <标签> --reason <原因> [--json]');
    }
    if (reason.length > REPORT_REASON_MAX_LENGTH) {
      fail(`--reason 去空白后必须是 1–${REPORT_REASON_MAX_LENGTH} 字：${reason.length}`);
    }
    const { project, state, model } = await loadModel(ctx, args);
    let versionId: string | undefined;
    if (ref !== undefined) {
      const version = resolveNode(model, ref);
      if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
      versionId = version.id;
    }
    const command: Command = {
      type: 'record_report',
      label,
      reason,
      ...(versionId === undefined ? {} : { versionId }),
    };
    const result = await sendCommand(ctx, project.id, command);
    const reportId = reportIdOfCommandEvents(result.events);
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        reportId,
        versionId: versionId ?? null,
        label,
        reason,
        revision: result.revision,
      });
      return;
    }
    process.stdout.write(
      `已记录汇报快照${reportId === null ? '' : `：${reportId}`}` +
        `${versionId === undefined ? '（项目级）' : `（版本 ${versionId}）`}\n` +
        `  标签：${label}\n` +
        `  原因：${reason}\n` +
        `  读回：rdhub report list / rdhub report show <id>\n` +
        `  revision：${result.revision}\n`,
    );
  },

  /** 汇报列表：只读 report.recorded 历史，最新在前。 */
  async 'report list'(ctx, args) {
    const { state } = await loadModel(ctx, args);
    let checkpoints: ReportCheckpoint[];
    try {
      checkpoints = projectReportCheckpoints(state);
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(checkpoints);
      return;
    }
    process.stdout.write(`${renderReportList(checkpoints)}\n`);
  },

  /** 单份汇报：默认显示冻结快照；--compare 与另一份快照对比（复用 report/v1 差异）。 */
  async 'report show'(ctx, args) {
    const reportId = args.positionals[0];
    if (!reportId) fail('用法：rdhub report show <id> [--compare <id>] [--json]');
    const compareId = flagString(args.flags, 'compare');
    if (args.flags['compare'] !== undefined && compareId === undefined) {
      fail('--compare 需要汇报 id');
    }
    const { state } = await loadModel(ctx, args);
    let checkpoints: ReportCheckpoint[];
    try {
      checkpoints = projectReportCheckpoints(state);
    } catch (error) {
      return failDomain(error);
    }
    const target = checkpoints.find((checkpoint) => checkpoint.reportId === reportId);
    if (target === undefined) fail(`找不到汇报快照：${reportId}`);
    if (compareId === undefined) {
      if (flagBool(args.flags, 'json')) {
        print(target);
        return;
      }
      process.stdout.write(`${renderReportSnapshot(target)}\n`);
      return;
    }
    const baseline = checkpoints.find((checkpoint) => checkpoint.reportId === compareId);
    if (baseline === undefined) fail(`找不到汇报快照：${compareId}`);
    let diff: ReportDiff;
    try {
      diff = diffReportSnapshots(baseline.snapshot, target.snapshot);
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(diff);
      return;
    }
    process.stdout.write(`${renderReportDiff(diff)}\n`);
  },

  /**
   * 接手包：新会话的一条只读入口。
   * 焦点 / 下一步复用版本开工包，待判断复用判断队列，有效记忆复用项目记忆；
   * 每节限量，--version 聚焦，--since 追加变更对照。
   */
  async handoff(ctx, args) {
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }

    const { project, state } = await loadModel(ctx, args);
    const sinceRevision = parseSinceRevision(state, args);
    // Q&A 是版本维度的事实：一次取全量，由核心按焦点版本过滤。
    const versionQa = await ctx.client.listVersionQa(project.id);
    let handoff: Handoff;
    try {
      handoff = buildHandoff(state, {
        generatedAt: state.project.updatedAt,
        versionQa,
        ...(version === undefined ? {} : { version }),
        ...(sinceRevision === undefined ? {} : { sinceRevision }),
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(handoff);
      return;
    }
    process.stdout.write(`${renderHandoff(handoff)}\n`);
  },

  /**
   * 版本任务台：固定分节的只读投影。
   * 合同分节复用版本开工包；焦点、对齐发现与后续挂载点是任务台新增的协议位。
   * generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致。
   * --check 只输出对齐发现：存在 blocking 时退出码 1，但不阻止任何命令。
   */
  async mission(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub mission <版本> [--json] [--check]');
    const { project, state } = await loadModel(ctx, args);
    const generatedAt = state.project.updatedAt;
    const base = buildMissionBoard(state, ref, { generatedAt });
    const versionQa = await ctx.client.listVersionQa(project.id, base.contract.target.id);
    const board =
      versionQa.length === 0
        ? base
        : buildMissionBoard(state, ref, { generatedAt, versionQa });
    if (flagBool(args.flags, 'check')) {
      if (flagBool(args.flags, 'json')) {
        print(board.findings);
      } else {
        process.stdout.write(`${renderFindings(board.findings)}\n`);
      }
      if (board.findings.some((finding) => finding.severity === 'blocking')) {
        process.exitCode = 1;
      }
      return;
    }
    if (flagBool(args.flags, 'json')) {
      print(board);
      return;
    }
    process.stdout.write(`${renderMission(board)}\n`);
  },

  /**
   * 任务台变更集：把对齐发现转成可审查、可应用的变更集骨架。
   * 只生成可逆命令；唯一安全动作自动填充，需要业务判断的字段保留 TODO。
   * 计划文件带 expectedRevision 基线；默认 stdout，--out 写文件，--dry-run 只输出不落盘。
   */
  async 'mission plan'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub mission plan <版本> [--out <文件>] [--dry-run] [--json]');
    const { state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.versions[target.id] === undefined) fail(`mission plan 只支持版本：${target.name}`);

    let commands: Command[];
    try {
      commands = draftMissionPlan(state, target.id);
    } catch (error) {
      if (error instanceof DomainError) fail(error.message);
      throw error;
    }

    const plan = { expectedRevision: state.project.revision, commands };
    const out = flagString(args.flags, 'out');
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');

    if (out && !dryRun) {
      writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
      if (json) {
        print({
          ok: true,
          out,
          target: { id: target.id, name: target.name },
          expectedRevision: plan.expectedRevision,
          commands: commands.length,
        });
      } else {
        process.stdout.write(
          `已写入任务台变更集：${out}\n版本：${target.name}（${target.id}）\n基线 revision：${plan.expectedRevision}\n命令：${commands.length} 条\n`,
        );
      }
      return;
    }

    if (json) {
      print(plan);
      return;
    }

    const lines = [
      `任务台变更集：${target.name}（${target.id}）${dryRun ? '（预演，不落盘）' : ''}`,
      `基线 revision：${plan.expectedRevision}`,
      `命令：${commands.length} 条`,
    ];
    for (let index = 0; index < commands.length; index += 1) {
      lines.push(`  ${index + 1}. ${commands[index]!.type}`);
    }
    lines.push('提示：含 TODO: 的命令需先补全，再运行 rdhub plan check <文件>');
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 交付审查：任务台发现 + 交付级固定规则的只读投影。
   * generatedAt 注入 project.updatedAt，同一 revision 连续执行输出完全一致。
   */
  async delivery(ctx, args) {
    if (args.positionals[0] === 'record') {
      const ref = args.positionals[1];
      const decision = args.positionals[2];
      if (!ref || (decision !== 'ship' && decision !== 'hold')) {
        fail('用法：rdhub delivery record <版本> ship|hold --reason <原因> [--json]');
      }
      const reason = flagString(args.flags, 'reason')?.trim();
      if (!reason || reason.length > 2000) {
        fail('--reason 必须是去空白后 1–2000 字');
      }
      const { project, model } = await loadModel(ctx, args);
      const version = resolveNode(model, ref);
      const result = await sendCommand(ctx, project.id, {
        type: 'record_delivery',
        versionId: version.id,
        decision,
        reason,
      });
      const event = (
        result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
      ).find((entry) => entry.type === 'delivery.recorded');
      const delivery = event?.payload ?? {};
      if (flagBool(args.flags, 'json')) {
        print({ ok: true, revision: result.revision, delivery });
        return;
      }
      const decisionText = decision === 'ship' ? '交付' : '暂缓';
      process.stdout.write(
        `已记录交付裁决：${version.name} · ${decisionText}（${decision}）\n` +
          `原因：${reason}\n` +
          `revision：${result.revision}\n`,
      );
      return;
    }

    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub delivery <版本> [--json]');
    const { project, state } = await loadModel(ctx, args);
    const generatedAt = state.project.updatedAt;
    const base = buildDeliveryReview(state, ref, { generatedAt });
    const versionQa = await ctx.client.listVersionQa(project.id, base.target.id);
    const review =
      versionQa.length === 0
        ? base
        : buildDeliveryReview(state, ref, { generatedAt, versionQa });
    if (flagBool(args.flags, 'json')) {
      print(review);
      return;
    }
    process.stdout.write(`${renderDelivery(review)}\n`);
  },

  /**
   * 对账：只读上下文包 + alignment/v1 当前投影。
   * generatedAt 注入 project.updatedAt，同一 revision 连续执行输出一致。
   */
  async align(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub align <版本> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    const generatedAt = state.project.updatedAt;
    const packet = buildAlignmentPacket(state, version.id, { generatedAt });
    const alignment = buildAlignment(state, version.id, { generatedAt });
    if (flagBool(args.flags, 'json')) {
      print({ packet, alignment });
      return;
    }
    process.stdout.write(
      `${renderAlignmentPacket(packet)}\n\n${renderAlignment(alignment)}\n`,
    );
  },

  /**
   * 记录对账映射：只追加一条 alignment.recorded。
   * --dry-run 在本地走同一命令层校验，只输出预演结果，不落库。
   */
  async 'align record'(ctx, args) {
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub align record <文件> [--dry-run] [--json]');
    const map = parseAlignmentMapFile(file);
    const { project, state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, map.versionId);
    const command: Command = {
      type: 'record_alignment',
      versionId: version.id,
      promise: map.promise,
      clauses: map.clauses,
      ...(map.supportGoals === undefined ? {} : { supportGoals: map.supportGoals }),
      reason: map.reason,
    };
    if (flagBool(args.flags, 'dry-run')) {
      const simulation = simulatePlan(
        state,
        [command],
        createSystemContext({ actor: { id: 'align-record', type: 'agent' } }),
      );
      if (!simulation.ok) {
        const failure = simulation.failure!;
        fail(`对账预演失败：${failure.code} ${failure.message}`);
      }
      const event = [...simulation.state.events]
        .reverse()
        .find((entry) => entry.type === 'alignment.recorded');
      const alignment = event?.payload ?? {};
      if (flagBool(args.flags, 'json')) {
        print({ ok: true, dryRun: true, revision: simulation.finalRevision, alignment });
        return;
      }
      process.stdout.write(
        `对账预演通过（不落库）：${version.name}（${version.id}）\n` +
          `子句：${map.clauses.length} 条 · 支撑目标：${map.supportGoals?.length ?? 0} 条\n` +
          `revision：${simulation.finalRevision}（未写入）\n`,
      );
      return;
    }
    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'alignment.recorded');
    const alignment = event?.payload ?? {};
    if (flagBool(args.flags, 'json')) {
      print({ ok: true, revision: result.revision, alignment });
      return;
    }
    process.stdout.write(
      `已记录对账：${version.name}（${version.id}） · revision ${result.revision}\n` +
        `子句：${map.clauses.length} 条 · 支撑目标：${map.supportGoals?.length ?? 0} 条\n` +
        '提示：covered 只表示有目标引用，不证明映射服务于承诺；请人工复核。\n',
    );
  },

  /**
   * 对账修复骨架：把 uncovered 子句 / unmapped 目标转成可审查命令。
   * 只生成可逆命令并先预演；默认 stdout，--out 写文件，--dry-run 只输出不落盘。
   */
  async 'align repair'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub align repair <版本> [--out <文件>] [--dry-run] [--json]');
    const { state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) {
      fail(`align repair 只支持版本：${version.name}`);
    }
    const alignment = buildAlignment(state, version.id, {
      generatedAt: state.project.updatedAt,
    });

    let commands: Command[];
    try {
      commands = draftAlignmentRepair(state, version.id);
    } catch (error) {
      if (error instanceof DomainError) failDomain(error);
      throw error;
    }

    const plan = { expectedRevision: state.project.revision, commands };
    const out = flagString(args.flags, 'out');
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');

    if (out && !dryRun) {
      writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
      if (json) {
        print({
          ok: true,
          out,
          target: { id: version.id, name: version.name },
          expectedRevision: plan.expectedRevision,
          commands: commands.length,
        });
      } else {
        process.stdout.write(
          `已写入对账修复骨架：${out}\n版本：${version.name}（${version.id}）\n基线 revision：${plan.expectedRevision}\n命令：${commands.length} 条\n`,
        );
      }
      return;
    }

    if (json) {
      print(plan);
      return;
    }

    const lines = [
      `对账修复骨架：${version.name}（${version.id}）${dryRun ? '（预演，不落盘）' : ''}`,
      `对账状态：${alignment.status}`,
      `基线 revision：${plan.expectedRevision}`,
      `命令：${commands.length} 条`,
    ];
    if (alignment.status === 'stale') {
      lines.push(
        `对账已过期（${alignment.staleReasons.join(' / ')}）：请先重新对账（rdhub align record <文件>），本次不生成命令。`,
      );
    } else if (commands.length === 0) {
      lines.push('（没有需要修复的缺口）');
    }
    for (let index = 0; index < commands.length; index += 1) {
      lines.push(`  ${index + 1}. ${commands[index]!.type}`);
    }
    if (commands.length > 0) {
      lines.push(
        '提示：骨架不是业务决策；含 TODO: 的命令需由人补全，再运行 rdhub apply --dry-run <文件> 预演。',
      );
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 决策投影：只读 decision/v1；任何选项 / 裁决 / 实际 revision 都由 core 投影计算。
   */
  async decide(ctx, args) {
    void args;
    const { state } = await loadModel(ctx, args);
    let projection: DecisionProjection;
    try {
      projection = buildDecisions(state, { generatedAt: state.project.updatedAt });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(projection);
      return;
    }
    process.stdout.write(`${renderDecisionProjection(projection)}\n`);
  },

  /**
   * 记录决策：decision-draft/v1 -> 一条 record_decision（只追加 decision.recorded）。
   * --dry-run 在本地走同一命令层预演并展示将执行的命令，不落库。
   */
  async 'decide record'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub decide record --from <文件> [--dry-run] [--json]');
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取决策草案：${error instanceof Error ? error.message : String(error)}`);
    }
    let draft: ReturnType<typeof parseDecisionDraft>;
    try {
      draft = parseDecisionDraft(draftValue);
    } catch (error) {
      return failDomain(error);
    }
    const { project, state } = await loadModel(ctx, args);
    const decisionId = draft.decisionId ?? `decision:${randomUUID()}`;
    const options = draft.options.map((option) => ({
      key: option.key,
      label: option.label,
      ...(option.tradeoff === null ? {} : { tradeoff: option.tradeoff }),
      commands: option.commands,
    }));
    const command: Command = {
      type: 'record_decision',
      decisionId,
      ...(draft.title === undefined ? {} : { title: draft.title }),
      ...(draft.question === undefined ? {} : { question: draft.question }),
      baseRevision: draft.baseRevision ?? state.project.revision,
      reason: draft.reason,
      options,
      ...(draft.recommendation === undefined ? {} : { recommendation: draft.recommendation }),
      ...(draft.refs === undefined ? {} : { refs: draft.refs }),
      ...(draft.supersedes === undefined ? {} : { supersedes: draft.supersedes }),
      ...(draft.revisitWhen === undefined ? {} : { revisitWhen: draft.revisitWhen }),
    };
    const planId = decisionPlanId('record', decisionId);
    const dryRun = flagBool(args.flags, 'dry-run');
    const commandCount = draft.options.reduce((total, option) => total + option.commands.length, 0);
    let simulation: ReturnType<typeof simulatePlan>;
    try {
      simulation = simulatePlan(
        state,
        [command],
        createSystemContext({
          actor: { id: 'decide-record', type: 'user' },
          plan: { id: planId, reason: draft.reason },
        }),
      );
    } catch (error) {
      return failDomain(error);
    }
    if (!simulation.ok) {
      const failure = simulation.failure!;
      return failDomain(
        new DomainError(
          failure.code,
          `决策记录预演失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`,
          { ...failure.details, index: failure.index, commandType: failure.type },
        ),
      );
    }
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          dryRun: true,
          decisionId,
          planId,
          baseRevision: command.baseRevision,
          revision: simulation.finalRevision,
          plannedCommands: [command],
          steps: simulation.steps,
        });
        return;
      }
      const lines = [
        `决策记录预演通过（不落库）：${decisionId}`,
        `  选项：${options.length} 条 · 内嵌命令：${commandCount} 条 · 推荐：${
          draft.recommendation ?? '无'
        }`,
        `  基准 revision：${command.baseRevision}（当前 ${state.project.revision}）→ 预演 revision ${simulation.finalRevision}`,
        '  将执行的命令：',
        `    1. ${decisionCommandLabel(command)}`,
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }
    const request = {
      commands: [command],
      expectedRevision: state.project.revision,
      planId,
      reason: draft.reason,
    };
    const result = await ctx.client.commandBatch(project.id, request);
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        dryRun: false,
        decisionId,
        planId,
        baseRevision: command.baseRevision,
        startRevision: result.startRevision,
        revision: result.revision,
        commands: result.commands,
      });
      return;
    }
    const lines = [
      `已记录决策：${decisionId}`,
      `  选项：${options.length} 条 · 内嵌命令：${commandCount} 条 · 推荐：${
        draft.recommendation ?? '无'
      }`,
      `  基准 revision：${command.baseRevision}（当前 ${state.project.revision}）→ ${result.revision}`,
      `  变更集：${planId}`,
      `  裁决：rdhub decide resolve ${decisionId} --option <key> --reason <原因>`,
      `  读回：rdhub decide`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 裁决决策：先本地校验 open / 选项 / 可逆约束，再把 resolve_decision 与选项命令
   * 作为同一原子批次提交；--dry-run 先展示将执行的命令，不落库。
   */
  async 'decide resolve'(ctx, args) {
    const ref = args.positionals[0];
    const optionKey = flagString(args.flags, 'option');
    const reason = flagString(args.flags, 'reason');
    if (!ref || optionKey === undefined || reason === undefined) {
      fail(
        '用法：rdhub decide resolve <决策> --option <key> --reason <原因> [--dry-run] [--json]',
      );
    }
    const { project, state } = await loadModel(ctx, args);
    let resolution: ReturnType<typeof assertDecisionResolution>;
    try {
      resolution = assertDecisionResolution(
        state,
        { decisionId: ref, optionKey, reason },
        'user',
      );
    } catch (error) {
      return failDomain(error);
    }
    const resolveCommand: Command = {
      type: 'resolve_decision',
      decisionId: resolution.payload.decisionId,
      optionKey: resolution.payload.optionKey,
      reason: resolution.payload.reason,
    };
    const commands: Command[] = [resolveCommand, ...resolution.commands];
    const planId = decisionPlanId('resolve', resolution.payload.decisionId);
    const planReason = resolution.payload.reason;
    const dryRun = flagBool(args.flags, 'dry-run');
    let simulation: ReturnType<typeof simulatePlan>;
    try {
      simulation = simulatePlan(
        state,
        commands,
        createSystemContext({
          actor: { id: 'decide-resolve', type: 'user' },
          plan: { id: planId, reason: planReason },
        }),
      );
    } catch (error) {
      return failDomain(error);
    }
    if (!simulation.ok) {
      const failure = simulation.failure!;
      return failDomain(
        new DomainError(
          failure.code,
          `决策裁决预演失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`,
          { ...failure.details, index: failure.index, commandType: failure.type },
        ),
      );
    }
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          dryRun: true,
          decisionId: resolution.payload.decisionId,
          planId,
          optionKey: resolution.payload.optionKey,
          optionLabel: resolution.payload.optionLabel,
          reason: planReason,
          startRevision: state.project.revision,
          revision: simulation.finalRevision,
          plannedCommands: commands,
          steps: simulation.steps,
        });
        return;
      }
      const lines = [
        `裁决预演通过（不落库）：${resolution.payload.decisionId} → ${resolution.payload.optionKey}（${resolution.payload.optionLabel}）`,
        `  理由：${planReason}`,
        '  将执行命令（同批原子；任一失败整批回滚）：',
      ];
      commands.forEach((command, index) => {
        lines.push(`    ${index + 1}. ${decisionCommandLabel(command)}`);
      });
      lines.push(
        `  revision：${state.project.revision} → ${simulation.finalRevision}（未写入）`,
      );
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }
    const request = {
      commands,
      expectedRevision: state.project.revision,
      planId,
      reason: planReason,
    };
    const result = await ctx.client.commandBatch(project.id, request);
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        dryRun: false,
        decisionId: resolution.payload.decisionId,
        planId,
        optionKey: resolution.payload.optionKey,
        optionLabel: resolution.payload.optionLabel,
        reason: planReason,
        startRevision: result.startRevision,
        revision: result.revision,
        commands: result.commands,
      });
      return;
    }
    const lines = [
      `已裁决决策：${resolution.payload.decisionId}`,
      `  所选选项：${resolution.payload.optionKey}（${resolution.payload.optionLabel}）`,
      `  理由：${planReason}`,
      `  revision：${result.startRevision} → ${result.revision}`,
      `  执行命令：${commands.length} 条（同批原子）`,
    ];
    for (const step of result.commands) {
      const events = step.events.map((event) => event.type).join('、') || '无事件';
      lines.push(
        `    ${step.index + 1}. ${step.type} → revision ${step.revision}，${events}`,
      );
    }
    lines.push(`  变更集：${planId}`, '  读回：rdhub decide');
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 回访决策：本地校验存在 / 未被取代 / 原因必填后，只追加一条 decision.revisited。
   * 不重开、不重新裁决、不取代任何决定；回访候选由 core 投影按事件先后派生。
   */
  async 'decide revisit'(ctx, args) {
    const ref = args.positionals[0];
    const reason = flagString(args.flags, 'reason');
    if (!ref || reason === undefined) {
      fail('用法：rdhub decide revisit <决策> --reason <原因> [--json]');
    }
    const { project, state } = await loadModel(ctx, args);
    let revisited: ReturnType<typeof assertDecisionRevisit>;
    try {
      revisited = assertDecisionRevisit(state, { decisionId: ref, reason });
    } catch (error) {
      return failDomain(error);
    }
    const command: Command = {
      type: 'revisit_decision',
      decisionId: revisited.payload.decisionId,
      reason: revisited.payload.reason,
    };
    const planId = decisionPlanId('revisit', revisited.payload.decisionId);
    const request = {
      commands: [command],
      expectedRevision: state.project.revision,
      planId,
      reason: revisited.payload.reason,
    };
    const result = await ctx.client.commandBatch(project.id, request);
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        decisionId: revisited.payload.decisionId,
        reason: revisited.payload.reason,
        planId,
        startRevision: result.startRevision,
        revision: result.revision,
        commands: result.commands,
      });
      return;
    }
    const lines = [
      `已记录回访：${revisited.payload.decisionId}`,
      `  原因：${revisited.payload.reason}`,
      `  revision：${result.startRevision} → ${result.revision}`,
      `  变更集：${planId}`,
      '  读回：rdhub decide',
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 决定简报：只读 decision-context/v1。
   * 目标、版本与上限都交给 core；generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'decide context'(ctx, args) {
    const target = flagString(args.flags, 'target');
    if (args.flags['target'] !== undefined && target === undefined) {
      fail('--target 需要 <kind:id>');
    }
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }

    const { project, state } = await loadModel(ctx, args);
    const versionQa = await ctx.client.listVersionQa(project.id);
    let context: DecisionContext;
    try {
      context = buildDecisionContext(state, {
        generatedAt: state.project.updatedAt,
        versionQa,
        ...(target === undefined ? {} : { target }),
        ...(version === undefined ? {} : { version }),
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }

    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderDecisionContext(context)}\n`);
  },

  /**
   * 决策草案：从决定简报导出可填写的 decision-draft/v1 骨架。
   * 只搬运简报已有事实与引用；默认 stdout，--out 写本地文件，不写项目。
   */
  async 'decide draft'(ctx, args) {
    const target = flagString(args.flags, 'target');
    if (args.flags['target'] !== undefined && target === undefined) {
      fail('--target 需要 <kind:id>');
    }
    if (target === undefined) {
      fail('用法：rdhub decide draft --target <kind:id> [--version <版本>] [--out <文件>] [--json]');
    }
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }
    const out = flagString(args.flags, 'out');
    if (args.flags['out'] !== undefined && out === undefined) {
      fail('--out 需要文件路径');
    }
    const { project, state } = await loadModel(ctx, args);
    const versionQa = await ctx.client.listVersionQa(project.id);
    let draft: DecisionDraft;
    try {
      draft = buildDecisionDraft(state, {
        target,
        versionQa,
        ...(version === undefined ? {} : { version }),
      });
    } catch (error) {
      return failDomain(error);
    }
    const text = `${JSON.stringify(draft, null, 2)}\n`;
    if (out !== undefined) {
      writeFileSync(out, text, 'utf8');
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          out,
          target,
          baseRevision: draft.baseRevision,
          options: draft.options.length,
        });
      } else {
        process.stdout.write(
          `决策草案已导出：${out}（目标 ${target}，基线 revision ${draft.baseRevision}，占位选项 ${draft.options.length} 条）\n`,
        );
      }
      return;
    }
    if (flagBool(args.flags, 'json')) {
      print(draft);
      return;
    }
    process.stdout.write(text);
  },

  /**
   * 决策提案：decision-draft/v1 → 一条 record_proposal（内嵌 record_decision）。
   * proposalId / planId 由 core 按草案内容稳定派生；只成案，不批准、不应用。
   */
  async 'decide propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (args.flags['from'] !== undefined && file === undefined) {
      fail('--from 需要文件路径');
    }
    if (file === undefined) {
      fail('用法：rdhub decide propose --from <文件> [--dry-run] [--json]');
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取决策草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof decisionProposalCommand>;
    try {
      built = decisionProposalCommand(
        state,
        { draft: draftValue },
        createSystemContext({ actor: { id: 'decide-propose', type: 'agent' } }),
      );
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          decisionId: built.decisionId,
          baselineRevision: built.baselineRevision,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `决策提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 decide propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      decisionId: built.decisionId,
      baselineRevision: built.baselineRevision,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '决策草案可落成提案（未写入）：',
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  决策：${built.decisionId}`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  变更集：${built.planId}`,
      `  决策：${built.decisionId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub decide`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 范围：只读 scope/v1 投影，或记录一条范围决定（只追加 scope.changed）。
   * generatedAt 注入 project.updatedAt，同一 revision 连续执行输出一致。
   */
  async scope(ctx, args) {
    if (args.positionals[0] === 'record') {
      const ref = args.positionals[1];
      if (!ref) {
        fail('用法：rdhub scope record <版本> --from <文件> [--dry-run] [--json]');
      }
      const file = flagString(args.flags, 'from');
      if (!file) fail('缺少 --from <文件>');
      const change = parseScopeChangeFile(file);
      const { project, state, model } = await loadModel(ctx, args);
      const version = resolveNode(model, ref);
      if (state.versions[version.id] === undefined) fail(`scope record 只支持版本：${ref}`);
      if (change.versionId !== undefined) {
        const fileVersion = resolveNode(model, change.versionId);
        if (fileVersion.id !== version.id) {
          fail(`--from 文件里的 versionId 与命令版本不一致：${change.versionId} ≠ ${ref}`);
        }
      }
      const command: Command = {
        type: 'record_scope_change',
        versionId: version.id,
        targetKind: change.targetKind,
        targetId: change.targetId,
        targetSnapshot: change.targetSnapshot,
        resolution: change.resolution,
        reason: change.reason,
      };
      if (flagBool(args.flags, 'dry-run')) {
        const simulation = simulatePlan(
          state,
          [command],
          createSystemContext({ actor: { id: 'scope-record', type: 'agent' } }),
        );
        if (!simulation.ok) {
          const failure = simulation.failure!;
          fail(`范围决定预演失败：${failure.code} ${failure.message}`);
        }
        const event = [...simulation.state.events]
          .reverse()
          .find((entry) => entry.type === 'scope.changed');
        const scopeChange = event?.payload ?? {};
        if (flagBool(args.flags, 'json')) {
          print({ ok: true, dryRun: true, revision: simulation.finalRevision, scopeChange });
          return;
        }
        process.stdout.write(
          `范围决定预演通过（不落库）：${version.name}（${version.id}）\n` +
            `${change.targetKind}:${change.targetId} → ${change.resolution}\n` +
            `理由：${change.reason}\n` +
            `revision：${simulation.finalRevision}（未写入）\n`,
        );
        return;
      }
      const result = await sendCommand(ctx, project.id, command);
      const event = (
        result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
      ).find((entry) => entry.type === 'scope.changed');
      const scopeChange = event?.payload ?? {};
      if (flagBool(args.flags, 'json')) {
        print({ ok: true, revision: result.revision, scopeChange });
        return;
      }
      process.stdout.write(
        `已记录范围决定：${version.name}（${version.id}） · revision ${result.revision}\n` +
          `${change.targetKind}:${change.targetId} → ${change.resolution}\n` +
          `理由：${change.reason}\n` +
          '提示：决定只解释漂移，不删除任何对账事实；rdhub scope 可读回。\n',
      );
      return;
    }

    const ref = args.positionals[0] ?? flagString(args.flags, 'version');
    const { state, model } = await loadModel(ctx, args);
    let versionId: string;
    if (ref !== undefined) {
      versionId = resolveNode(model, ref).id;
    } else {
      const versions = Object.values(state.versions ?? {}).filter(
        (entry) => entry.deletedAt === null,
      );
      if (versions.length !== 1) {
        fail('请指定版本：rdhub scope <版本> [--json]（或用 --version）');
      }
      versionId = versions[0]!.id;
    }
    if (state.versions[versionId] === undefined) fail(`不是版本：${ref ?? versionId}`);
    const scope = buildScope(state, versionId, { generatedAt: state.project.updatedAt });
    if (flagBool(args.flags, 'json')) {
      print(scope);
      return;
    }
    process.stdout.write(`${renderScope(scope)}\n`);
  },

  /**
   * 风险处置：写入一条审计事实，或只读列出处置投影。
   * 处置 ≠ 关闭：命令层与投影都不修改风险的状态、字段、进度或归属。
   */
  async risk(ctx, args) {
    const sub = args.positionals[0];

    if (sub === 'dispose') {
      const ref = args.positionals[1];
      const decision = args.positionals[2];
      if (
        !ref ||
        (decision !== 'accept' && decision !== 'mitigate' && decision !== 'watch')
      ) {
        fail(
          '用法：rdhub risk dispose <风险> accept|mitigate|watch --reason <原因> [--review-at YYYY-MM-DD] [--json]',
        );
      }
      const reason = flagString(args.flags, 'reason')?.trim();
      if (!reason || reason.length > 2000) {
        fail('--reason 必须是去空白后 1–2000 字');
      }
      const reviewAtRaw = flagString(args.flags, 'review-at');
      if (args.flags['review-at'] !== undefined && reviewAtRaw === undefined) {
        fail('--review-at 需要 YYYY-MM-DD');
      }
      const reviewAt = reviewAtRaw?.trim();
      if (reviewAt !== undefined && !isRiskReviewDate(reviewAt)) {
        fail('--review-at 必须是 YYYY-MM-DD 的真实日期');
      }
      const { project, model } = await loadModel(ctx, args);
      const risk = resolveNode(model, ref);
      const result = await sendCommand(ctx, project.id, {
        type: 'record_risk_disposition',
        riskId: risk.id,
        decision,
        reason,
        ...(reviewAt === undefined ? {} : { reviewAt }),
      });
      const event = (
        result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
      ).find((entry) => entry.type === 'risk.disposition_recorded');
      const disposition = event?.payload ?? {};
      if (flagBool(args.flags, 'json')) {
        print({ ok: true, revision: result.revision, disposition });
        return;
      }
      process.stdout.write(
        `已记录风险处置：${risk.name} · ${RISK_DISPOSITION_LABEL[decision]}（${decision}）\n` +
          `原因：${reason}\n` +
          `复核：${reviewAt ?? '未设置'}\n` +
          `revision：${result.revision}\n` +
          '处置 ≠ 关闭：风险仍保持开放\n',
      );
      return;
    }

    if (sub === 'dispositions') {
      const { state, model } = await loadModel(ctx, args);
      const riskRef = flagString(args.flags, 'risk');
      let filterId: string | null = null;
      if (riskRef !== undefined) {
        const resolved = resolveNode(model, riskRef);
        const item = state.items[resolved.id];
        if (item === undefined || item.type !== 'risk') {
          fail(`不是风险事项：${riskRef}`);
        }
        filterId = resolved.id;
      }
      const records = projectRiskDispositions(state).filter(
        (record) => filterId === null || record.riskId === filterId,
      );
      if (flagBool(args.flags, 'json')) {
        print(records);
        return;
      }
      const today = new Date().toISOString().slice(0, 10);
      const lines = [`风险处置：${records.length} 条（最新在前；处置 ≠ 关闭）`];
      if (records.length === 0) lines.push('  （无）');
      for (const record of records) {
        const name =
          record.riskId === null
            ? '未知风险'
            : (state.items[record.riskId]?.name ?? record.riskId);
        const status = riskDispositionStatus(record, today);
        const review =
          record.reviewAt === null
            ? '未设复核点'
            : `复核 ${record.reviewAt}${status === 'expired' ? '（已过期）' : ''}`;
        const label =
          record.decision === null ? '未知决策' : RISK_DISPOSITION_LABEL[record.decision];
        lines.push(
          `  - ${name}（${record.riskId ?? '?'}） ${label} · ${record.reason ?? '（无原因）'} · ${review} · revision ${record.projectRevision}`,
        );
      }
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    if (sub === 'review') {
      const versionRef = args.positionals[1];
      const limitRaw = flagString(args.flags, 'limit');
      if (args.flags['limit'] !== undefined && limitRaw === undefined) {
        fail('--limit 需要正整数');
      }
      const limit = limitRaw === undefined ? undefined : Number(limitRaw);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
        fail(`--limit 必须是正整数：${limitRaw}`);
      }
      const today = flagString(args.flags, 'today');
      if (args.flags['today'] !== undefined && today === undefined) {
        fail('--today 需要 YYYY-MM-DD');
      }
      if (today !== undefined && !isRiskReviewDate(today)) {
        fail('--today 必须是 YYYY-MM-DD 的真实日期');
      }
      const { state } = await loadModel(ctx, args);
      let review: RiskReview;
      try {
        review = buildRiskReview(state, {
          generatedAt: state.project.updatedAt,
          ...(versionRef === undefined ? {} : { version: versionRef }),
          ...(limit === undefined ? {} : { limit }),
          ...(today === undefined ? {} : { today }),
        });
      } catch (error) {
        return failDomain(error);
      }
      if (flagBool(args.flags, 'json')) {
        print(review);
        return;
      }
      process.stdout.write(`${renderRiskReview(review)}\n`);
      return;
    }

    if (sub === 'propose') {
      const file = flagString(args.flags, 'from');
      if (file === undefined) {
        fail('用法：rdhub risk propose --from <文件> [--dry-run] [--json]');
      }
      let draft: unknown;
      try {
        draft = JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        fail(`无法读取风险草案：${error instanceof Error ? error.message : String(error)}`);
      }
      const { project, state } = await loadModel(ctx, args);
      const dryRun = flagBool(args.flags, 'dry-run');
      let built: ReturnType<typeof buildRiskProposalCommand>;
      try {
        built = buildRiskProposalCommand(
          state,
          { draft, proposalId: `proposal:${randomUUID()}` },
          createSystemContext({ actor: { id: 'risk-propose', type: 'agent' } }),
        );
      } catch (error) {
        failDomain(error);
      }

      if (!built.ok) {
        if (flagBool(args.flags, 'json')) {
          print({
            ok: false,
            dryRun,
            proposalId: built.proposalId,
            planId: built.planId,
            baselineRevision: built.baselineRevision,
            blocking: built.blocking,
            warning: built.warning,
            findings: built.findings,
          });
        } else {
          const lines = [
            `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
          ];
          for (const finding of built.findings) {
            const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
            lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
          }
          lines.push('修正后重新运行 risk propose；不会记录半成品提案。');
          process.stdout.write(`${lines.join('\n')}\n`);
        }
        process.exitCode = 1;
        return;
      }

      const summary = {
        ok: true,
        dryRun,
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        commands: built.commands.length,
        check: { blocking: built.blocking, warning: built.warning },
        diff: built.diff,
      };
      if (dryRun) {
        if (flagBool(args.flags, 'json')) {
          print({ ...summary, revision: null });
          return;
        }
        const lines = [
          '风险草案可落成提案（未写入）：',
          `  提案：${built.proposalId}（变更集 ${built.planId}）`,
          `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
          `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
          `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
          '  去掉 --dry-run 即写入提案。',
        ];
        process.stdout.write(`${lines.join('\n')}\n`);
        return;
      }

      const result = await ctx.client.commandBatch(project.id, {
        commands: [built.command],
        expectedRevision: state.project.revision,
      });
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, startRevision: result.startRevision, revision: result.revision });
        return;
      }
      const lines = [
        `提案已记录：${built.proposalId}`,
        `  变更集：${built.planId}`,
        `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
        `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        `  批准：rdhub plan approve ${built.proposalId}`,
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    fail('用法：rdhub risk dispose <风险> accept|mitigate|watch --reason <原因> | rdhub risk dispositions [--risk <风险>] [--json] | rdhub risk review [<版本>] [--limit N] [--today YYYY-MM-DD] [--json] | rdhub risk propose --from <文件> [--dry-run] [--json]');
  },

  /**
   * 审查：读取审查包，或记录一条审查结论。
   * 结论只追加 review.recorded，不改事项状态或字段；条件描述等读时解析。
   */
  async review(ctx, args) {
    if (args.positionals[0] === 'record') {
      const ref = args.positionals[1];
      if (!ref) {
        fail(
          '用法：rdhub review record <事项> --verdict approve|reject --reason <原因> [--finding <条件 id|描述>:<pass|fail|blocked|concern>[:<kind>:<说明>]]...',
        );
      }
      const verdict = flagString(args.flags, 'verdict');
      if (verdict !== 'approve' && verdict !== 'reject') {
        fail('--verdict 必须是 approve 或 reject');
      }
      const reason = flagString(args.flags, 'reason')?.trim();
      if (!reason || reason.length > 2000) {
        fail('--reason 必须是去空白后 1–2000 字');
      }
      const { project, state, model } = await loadModel(ctx, args);
      const node = resolveNode(model, ref);
      const item = state.items[node.id];
      if (item === undefined) fail(`不是事项：${ref}`);
      const findings: ReviewFinding[] = [];
      for (const raw of flagList(args.lists, 'finding')) {
        const parsed = parseReviewFinding(raw);
        const criterionId = resolveCriterionRef(item.criteria, parsed.ref);
        if (findings.some((finding) => finding.criterionId === criterionId)) {
          fail(`同一验收条件重复发现：${parsed.ref}`);
        }
        findings.push({
          criterionId,
          status: parsed.status,
          kind: parsed.kind,
          note: parsed.note,
        });
      }
      const result = await sendCommand(ctx, project.id, {
        type: 'record_review',
        itemId: item.id,
        verdict,
        reason,
        ...(findings.length === 0 ? {} : { findings }),
      });
      const event = (
        result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
      ).find((entry) => entry.type === 'review.recorded');
      const review = event?.payload ?? {};
      if (flagBool(args.flags, 'json')) {
        print({ ok: true, revision: result.revision, review });
        return;
      }
      process.stdout.write(
        `已记录审查结论：${item.name} · ${verdict === 'approve' ? '通过' : '驳回'}（${verdict}）\n` +
          `原因：${reason}\n` +
          `发现：${findings.length} 条\n` +
          `revision：${result.revision}\n`,
      );
      return;
    }

    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub review <事项> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const item = resolveNode(model, ref);
    try {
      const packet = buildReviewPacket(state, item.id, {
        generatedAt: state.project.updatedAt,
      });
      if (flagBool(args.flags, 'json')) {
        print(packet);
        return;
      }
      process.stdout.write(`${renderReview(packet, state)}\n`);
    } catch (error) {
      failDomain(error);
    }
  },

  /**
   * 判断请求：只读信封，组合开工包 / 审查 / 发现投影。
   * 不记录结论、不产生事件、不改 revision；非 review 事项明确返回 decision:null。
   */
  async judge(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub judge <事项> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const item = resolveNode(model, ref);
    try {
      const request = buildJudgment(state, item.id, {
        generatedAt: state.project.updatedAt,
      });
      if (flagBool(args.flags, 'json')) {
        print(request);
        return;
      }
      process.stdout.write(`${renderJudgment(request).join('\n')}\n`);
    } catch (error) {
      failDomain(error);
    }
  },

  /**
   * 预审提案：把结构化草案落成一条 record_proposal（内含一条 record_review）。
   * 校验与 plan 检查全部复用 core；--dry-run 只预演不落库。
   */
  async 'judge propose'(ctx, args) {
    const ref = args.positionals[0];
    const file = flagString(args.flags, 'from');
    if (!ref || file === undefined) {
      fail('用法：rdhub judge propose <事项> --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取预审草案：${error instanceof Error ? error.message : String(error)}`);
    }

    const { project, state, model } = await loadModel(ctx, args);
    const item = resolveNode(model, ref);
    const dryRun = flagBool(args.flags, 'dry-run');

    let built: ReturnType<typeof buildReviewProposalCommand>;
    try {
      built = buildReviewProposalCommand(
        state,
        { item: item.id, draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'judge-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 judge propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      item: { id: item.id, name: item.name },
      review: {
        verdict: built.reviewCommand.verdict,
        findings: built.reviewCommand.findings?.length ?? 0,
      },
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };

    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '预审草案可落成提案（未写入）：',
        `  事项：${item.name}（${item.id}）`,
        `  审查：${built.reviewCommand.verdict} · 发现 ${built.reviewCommand.findings?.length ?? 0} 条`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：1 条（record_review）  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  事项：${item.name}（${item.id}）`,
      `  审查：${built.reviewCommand.verdict} · 发现 ${built.reviewCommand.findings?.length ?? 0} 条`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：1 条（record_review）  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      '  批准：rdhub plan approve ' + built.proposalId,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 版本交付判断：只读判断包；propose 子命令把交付裁决草案落成提案。
   * 裁决仍由人在任务台表单（或 delivery record）独立做出。
   */
  async 'judge delivery'(ctx, args) {
    if (args.positionals[0] === 'propose') {
      const ref = args.positionals[1];
      const file = flagString(args.flags, 'from');
      if (!ref || file === undefined) {
        fail('用法：rdhub judge delivery propose <版本> --from <文件> [--dry-run] [--json]');
      }
      let draft: unknown;
      try {
        draft = JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        fail(`无法读取交付裁决草案：${error instanceof Error ? error.message : String(error)}`);
      }

      const { project, state, model } = await loadModel(ctx, args);
      const version = resolveNode(model, ref);
      const dryRun = flagBool(args.flags, 'dry-run');

      let built: ReturnType<typeof buildDeliveryProposalCommand>;
      try {
        built = buildDeliveryProposalCommand(
          state,
          { version: version.id, draft, proposalId: `proposal:${randomUUID()}` },
          createSystemContext({ actor: { id: 'judge-delivery-propose', type: 'agent' } }),
        );
      } catch (error) {
        failDomain(error);
      }

      if (!built.ok) {
        if (flagBool(args.flags, 'json')) {
          print({
            ok: false,
            dryRun,
            proposalId: built.proposalId,
            planId: built.planId,
            baselineRevision: built.baselineRevision,
            blocking: built.blocking,
            warning: built.warning,
            findings: built.findings,
          });
        } else {
          const lines = [
            `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
          ];
          for (const finding of built.findings) {
            const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
            lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
          }
          lines.push('修正后重新运行 judge delivery propose；不会记录半成品提案。');
          process.stdout.write(`${lines.join('\n')}\n`);
        }
        process.exitCode = 1;
        return;
      }

      const summary = {
        ok: true,
        dryRun,
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        version: { id: version.id, name: version.name },
        delivery: {
          decision: built.deliveryCommand.decision,
          reason: built.deliveryCommand.reason,
        },
        check: { blocking: built.blocking, warning: built.warning },
        diff: built.diff,
      };

      if (dryRun) {
        if (flagBool(args.flags, 'json')) {
          print({ ...summary, revision: null });
          return;
        }
        const lines = [
          '交付裁决草案可落成提案（未写入）：',
          `  版本：${version.name}（${version.id}）`,
          `  裁决：${built.deliveryCommand.decision} · ${built.deliveryCommand.reason}`,
          `  提案：${built.proposalId}（变更集 ${built.planId}）`,
          `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
          `  命令：1 条（record_delivery）  blocking ${built.blocking} / warning ${built.warning}`,
          `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
          '  去掉 --dry-run 即写入提案；批准与应用仍由人完成。',
        ];
        process.stdout.write(`${lines.join('\n')}\n`);
        return;
      }

      const result = await ctx.client.commandBatch(project.id, {
        commands: [built.command],
        expectedRevision: state.project.revision,
      });
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, startRevision: result.startRevision, revision: result.revision });
        return;
      }
      const lines = [
        `提案已记录：${built.proposalId}`,
        `  版本：${version.name}（${version.id}）`,
        `  裁决：${built.deliveryCommand.decision} · ${built.deliveryCommand.reason}`,
        `  变更集：${built.planId}`,
        `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
        `  命令：1 条（record_delivery）  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  批准：rdhub plan approve ' + built.proposalId,
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub judge delivery <版本> [--json]');
    const { project, state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    const generatedAt = state.project.updatedAt;
    const base = buildDeliveryJudgment(state, version.id, { generatedAt });
    const versionQa = await ctx.client.listVersionQa(project.id, base.version.id);
    const judgment =
      versionQa.length === 0
        ? base
        : buildDeliveryJudgment(state, version.id, { generatedAt, versionQa });
    if (flagBool(args.flags, 'json')) {
      print(judgment);
      return;
    }
    process.stdout.write(`${renderDeliveryJudgment(judgment).join('\n')}\n`);
  },

  /**
   * 改动记录：只读投影，或记录一条改动事实。
   * 记录只追加 change.recorded，不改事项状态、进度、验收条件或证据。
   */
  async changes(ctx, args) {
    const { state, model } = await loadModel(ctx, args);
    const itemRef = flagString(args.flags, 'item');
    if (args.flags['item'] !== undefined && itemRef === undefined) {
      fail('--item 需要事项 id、名称或路径');
    }
    let records = projectChanges(state);
    if (itemRef !== undefined) {
      const item = resolveNode(model, itemRef);
      if (state.items[item.id] === undefined) fail(`不是事项：${itemRef}`);
      records = changesForItem(state, item.id);
    }

    if (flagBool(args.flags, 'json')) {
      print(records);
      return;
    }
    if (records.length === 0) {
      process.stdout.write('没有改动记录\n');
      return;
    }
    const lines = [`改动记录（${records.length} 条，最新在前）`];
    for (const record of records) {
      const name = record.itemName ?? record.itemId;
      const files = record.stats.files ?? record.files.length;
      const additions = record.stats.additions === null ? '?' : `+${record.stats.additions}`;
      const deletions = record.stats.deletions === null ? '?' : `-${record.stats.deletions}`;
      lines.push(
        `  - ${record.recordedAt} · ${name}（${record.itemId}） · ${record.commit.slice(0, 12)} · ${record.summary}`,
        `    文件 ${files}${record.filesTruncated ? '+' : ''} · ${additions} ${deletions} · revision ${record.recordedRevision}`,
      );
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 工程现实对账：只读投影，按版本子树。
   * 所有漂移提示都是启发式的，不阻断命令，也不改变任何门禁。
   */
  async reality(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub reality <版本> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    const projection = buildReality(state, { versionId: version.id });
    if (flagBool(args.flags, 'json')) {
      print(projection);
      return;
    }
    process.stdout.write(`${renderReality(projection).join('\n')}\n`);
  },

  /**
   * 路径声明：只追加 item.paths_declared，不改事项状态、条件、证据或进度。
   */
  async 'reality declare'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub reality declare <事项> [--path <路径>]... --reason <原因> [--dry-run] [--json]',
      );
    }
    const pathFlags = args.lists['path'] ?? [];
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason || reason.length > REALITY_REASON_MAX_LENGTH) {
      fail(`--reason 必须是去空白后 1–${REALITY_REASON_MAX_LENGTH} 字`);
    }
    const dryRun = flagBool(args.flags, 'dry-run');
    const { project, state, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    if (state.items[node.id] === undefined) fail(`不是事项：${ref}`);
    let paths: string[];
    try {
      paths = normalizeDeclaredPaths(pathFlags);
    } catch (error) {
      return failDomain(error);
    }

    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          dryRun: true,
          item: { id: node.id, name: node.name },
          paths,
          reason,
          revision: null,
        });
        return;
      }
      const lines = [
        '路径声明草案可写入（未写入）：',
        `  事项：${node.name}（${node.id}）`,
        `  路径：${paths.length} 条${paths.length === 0 ? '（显式声明无路径）' : ''}`,
        ...paths.map((path) => `    - ${path}`),
        `  原因：${reason}`,
        `  当前 revision：${state.project.revision}`,
        '  去掉 --dry-run 即写入；只追加 item.paths_declared。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await sendCommand(ctx, project.id, {
      type: 'declare_item_paths',
      itemId: node.id,
      paths,
      reason,
    });
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        dryRun: false,
        revision: result.revision,
        item: { id: node.id, name: node.name },
        paths,
        reason,
      });
      return;
    }
    process.stdout.write(
      `已声明路径：${node.name}（${node.id}）\n` +
        `路径：${paths.length} 条${paths.length === 0 ? '（显式声明无路径）' : ''}\n` +
        paths.map((path) => `  - ${path}\n`).join('') +
        `原因：${reason}\n` +
        `revision：${result.revision}\n`,
    );
  },

  /**
   * 改动归属草案：读取本地 git 提交，按各事项最新路径声明做确定性归属。
   * 只读项目；--out 只写本地文件。无歧义提交生成 record_change 草案，
   * 跨事项提交记为 ambiguous 并列出候选，不自动归属。
   */
  async 'reality git'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub reality git <版本> [--from <rev>] [--limit N] [--out <文件>]');
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    const from = flagString(args.flags, 'from');
    if (args.flags['from'] !== undefined && (from === undefined || from.trim().length === 0)) {
      fail('--from 需要 revision');
    }
    let limit: number | undefined;
    if (args.flags['limit'] !== undefined) {
      const raw = flagString(args.flags, 'limit');
      const parsed = raw === undefined ? Number.NaN : Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) fail(`--limit 必须是正整数：${String(raw)}`);
      limit = parsed;
    }
    const out = flagString(args.flags, 'out');
    if (args.flags['out'] !== undefined && (out === undefined || out.trim().length === 0)) {
      fail('--out 需要文件路径');
    }

    const { project, state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);

    // 本地仓库根：优先项目的 localPath，否则当前目录；git 只在 CLI 本地执行。
    const root = getLocalProject(project.id).localPath ?? process.cwd();
    const commits = readGitChanges(root, {
      ...(from === undefined ? {} : { from }),
      ...(limit === undefined ? {} : { limit }),
    });
    const attribution = buildChangeAttribution(state, commits, { versionId: version.id });

    const lines = renderChangeAttribution(attribution);
    if (out !== undefined) {
      writeFileSync(out, `${JSON.stringify({ commands: attribution.commands }, null, 2)}\n`, 'utf8');
      lines.push('', `草案已写入本地文件：${out}（未写入项目）`, `审查：rdhub plan check ${out}`);
    } else {
      lines.push('', '草案（可直接保存为文件）：');
      lines.push(JSON.stringify({ commands: attribution.commands }, null, 2));
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 工程现实上下文：只读 reality-context/v1，不产生事件。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'reality context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub reality context <版本> [--limit N] [--json]');
    const rawLimit = flagString(args.flags, 'limit');
    let limit: number | undefined;
    if (rawLimit !== undefined) {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1) fail('--limit 必须是正整数');
      limit = parsed;
    }
    const { state } = await loadModel(ctx, args);
    let context: RealityContext;
    try {
      context = buildRealityContext(state, ref, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderRealityContext(context)}\n`);
  },

  /**
   * 工程现实提案：reality-draft/v1 → 一条 record_proposal（内嵌白名单命令）。
   * 结构 / 引用由 core 校验；领域规则复用命令层逐条预演；--dry-run 不落库。
   */
  async 'reality propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub reality propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取工程现实草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildRealityProposalCommand>;
    try {
      built = buildRealityProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'reality-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 reality propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '工程现实草案可落成提案（未写入）：',
        `  版本：${built.versionId ?? '（未声明）'}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      for (const [index, command] of built.commands.entries()) {
        lines.push(`    ${index + 1}. ${command.type}`);
      }
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId ?? '（未声明）'}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub reality context <版本>`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 发现投影：只读列出 finding/v1 发现，支持按事项与 open/resolved 过滤。
   * 处置是决定事实，不等于关闭事项。
   */
  async findings(ctx, args) {
    const { state, model } = await loadModel(ctx, args);
    const itemRef = flagString(args.flags, 'item');
    if (args.flags['item'] !== undefined && itemRef === undefined) {
      fail('--item 需要事项 id、名称或路径');
    }
    const status = flagString(args.flags, 'status');
    if (args.flags['status'] !== undefined && status === undefined) {
      fail('--status 需要 open|resolved');
    }
    if (status !== undefined && status !== 'open' && status !== 'resolved') {
      fail(`--status 必须是 open|resolved：${status}`);
    }
    let records = projectFindings(state);
    if (itemRef !== undefined) {
      const item = resolveNode(model, itemRef);
      if (state.items[item.id] === undefined) fail(`不是事项：${itemRef}`);
      records = records.filter((record) => record.itemId === item.id);
    }
    if (status !== undefined) {
      records = records.filter((record) => record.status === status);
    }
    if (flagBool(args.flags, 'json')) {
      const open = records.filter((record) => record.status === 'open').length;
      print({
        schemaVersion: FINDING_SCHEMA_VERSION,
        projectId: state.project.id,
        revision: state.project.revision,
        counts: { total: records.length, open, resolved: records.length - open },
        findings: records,
      });
      return;
    }
    process.stdout.write(`${renderFindingList(records, state)}\n`);
  },

  /**
   * 发现处置：写入一条 finding.resolved 事实，不改事项状态、条件、证据或进度。
   */
  async 'finding resolve'(ctx, args) {
    const findingId = args.positionals[0]?.trim();
    const resolution = flagString(args.flags, 'resolution');
    if (!findingId || resolution === undefined) {
      fail(
        '用法：rdhub finding resolve <findingId> --resolution fixed|accepted|deferred|invalid --reason <原因> [--evidence <证据 id>] [--change <改动 id>] [--review-at YYYY-MM-DD] [--json]',
      );
    }
    if (!(FINDING_RESOLUTIONS as readonly string[]).includes(resolution)) {
      fail('--resolution 必须是 fixed|accepted|deferred|invalid');
    }
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason || reason.length > 2000) {
      fail('--reason 必须是去空白后 1–2000 字');
    }
    const evidenceRaw = flagString(args.flags, 'evidence-id') ?? flagString(args.flags, 'evidence');
    if (
      (args.flags['evidence-id'] !== undefined && flagString(args.flags, 'evidence-id') === undefined) ||
      (args.flags['evidence'] !== undefined && flagString(args.flags, 'evidence') === undefined)
    ) {
      fail('--evidence 需要证据 id');
    }
    const changeRaw = flagString(args.flags, 'change-id') ?? flagString(args.flags, 'change');
    if (
      (args.flags['change-id'] !== undefined && flagString(args.flags, 'change-id') === undefined) ||
      (args.flags['change'] !== undefined && flagString(args.flags, 'change') === undefined)
    ) {
      fail('--change 需要改动 id');
    }
    const reviewAtRaw = flagString(args.flags, 'review-at');
    if (args.flags['review-at'] !== undefined && reviewAtRaw === undefined) {
      fail('--review-at 需要 YYYY-MM-DD');
    }
    const reviewAt = reviewAtRaw?.trim();
    if (reviewAt !== undefined && !isFindingReviewDate(reviewAt)) {
      fail('--review-at 必须是 YYYY-MM-DD 的真实日期');
    }
    if (reviewAt !== undefined && resolution !== 'deferred') {
      fail('只有 deferred 处置可以设置 --review-at');
    }
    const evidenceId = evidenceRaw?.trim();
    const changeId = changeRaw?.trim();
    if (evidenceRaw !== undefined && !evidenceId) fail('--evidence 不能为空');
    if (changeRaw !== undefined && !changeId) fail('--change 不能为空');
    const { project } = await loadModel(ctx, args);
    const result = await sendCommand(ctx, project.id, {
      type: 'resolve_finding',
      findingId,
      resolution: resolution as FindingResolution,
      reason,
      ...(evidenceId === undefined ? {} : { evidenceId }),
      ...(changeId === undefined ? {} : { changeId }),
      ...(reviewAt === undefined ? {} : { reviewAt }),
    });
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'finding.resolved');
    const findingResolution = event?.payload ?? {};
    if (flagBool(args.flags, 'json')) {
      print({ ok: true, revision: result.revision, resolution: findingResolution });
      return;
    }
    process.stdout.write(
      `已记录发现处置：${findingId} · ${FINDING_RESOLUTION_LABEL[resolution as FindingResolution]}（${resolution}）\n` +
        `原因：${reason}\n` +
        `复核：${reviewAt ?? '未设置'}\n` +
        `revision：${result.revision}\n` +
        '处置 ≠ 关闭事项：事项状态、验收条件、证据与进度保持不变\n',
    );
  },

  /**
   * 问询投影：只读列出 inquiry/v1 问询与回答，可按 open / answered 过滤。
   * 问询不是门禁，回答也不等于事项完成。
   */
  async inquiries(ctx, args) {
    const status = flagString(args.flags, 'status');
    if (args.flags['status'] !== undefined && status === undefined) {
      fail('--status 需要 open|answered|all');
    }
    if (status !== undefined && status !== 'open' && status !== 'answered' && status !== 'all') {
      fail(`--status 必须是 open|answered|all：${status}`);
    }
    const { state } = await loadModel(ctx, args);
    const board = buildInquiries(state, {
      generatedAt: state.project.updatedAt,
      ...(status === undefined ? {} : { status: status as InquiryStatusFilter }),
    });
    if (flagBool(args.flags, 'json')) {
      print(board);
      return;
    }
    process.stdout.write(`${renderInquiryList(board)}\n`);
  },

  /**
   * 记录问询：写入一条 inquiry.recorded，不改任何实体或进度。
   * 范围解析与结论同一口径：project 不接受 --id，其它范围必须是未删除实体。
   */
  async 'inquiry ask'(ctx, args) {
    const question = args.positionals.join(' ').trim();
    if (!question) {
      fail(
        '用法：rdhub inquiry ask "<问题>" --option "<标签>" [--option ...] [--recommend N] [--blocking] [--scope project|version|goal|item|system] [--id <实体>] [--json]',
      );
    }
    if (question.length > INQUIRY_QUESTION_MAX_LENGTH) {
      fail(`问题去空白后必须是 1–${INQUIRY_QUESTION_MAX_LENGTH} 字`);
    }
    const optionInputs = flagList(args.lists, 'option');
    if (optionInputs.length === 0 || optionInputs.length > INQUIRY_OPTION_LIMIT) {
      fail(`--option 必须是 1–${INQUIRY_OPTION_LIMIT} 条`);
    }
    const options = optionInputs.map((raw, index) => {
      const label = raw.trim();
      if (label.length === 0 || label.length > INQUIRY_OPTION_LABEL_MAX_LENGTH) {
        fail(`第 ${index} 条 --option 去空白后必须是 1–${INQUIRY_OPTION_LABEL_MAX_LENGTH} 字`);
      }
      return { label };
    });

    const scopeRaw = flagString(args.flags, 'scope') ?? 'project';
    if (args.flags['scope'] !== undefined && flagString(args.flags, 'scope') === undefined) {
      fail('--scope 需要 project|version|goal|item|system');
    }
    if (!(INQUIRY_SCOPES as readonly string[]).includes(scopeRaw)) {
      fail('--scope 必须是 project|version|goal|item|system');
    }
    const scope = scopeRaw as InquiryScope;
    const scopeIdRaw = flagString(args.flags, 'id');
    if (args.flags['id'] !== undefined && scopeIdRaw === undefined) {
      fail('--id 需要实体 id 或名称');
    }
    if (scope === 'project' && scopeIdRaw !== undefined) fail('project 范围不接受 --id');
    if (scope !== 'project' && scopeIdRaw === undefined) {
      fail(`${scope} 范围必须指定 --id <实体>`);
    }

    const recommendRaw = flagString(args.flags, 'recommend');
    if (args.flags['recommend'] !== undefined && recommendRaw === undefined) {
      fail('--recommend 需要 0 基下标');
    }
    if (recommendRaw !== undefined && !/^\d+$/.test(recommendRaw.trim())) {
      fail(`--recommend 必须是 0 基非负整数下标：${recommendRaw}`);
    }
    const recommend = recommendRaw === undefined ? undefined : Number(recommendRaw.trim());

    const { project, state, model } = await loadModel(ctx, args);
    let scopeId = scopeIdRaw;
    if (scopeIdRaw !== undefined && scope !== 'project') {
      if (scope === 'goal') {
        const goal = listGoals(state).find(
          (entry) => entry.id === scopeIdRaw || entry.name === scopeIdRaw,
        );
        if (!goal) fail(`找不到目标「${scopeIdRaw}」`);
        scopeId = goal.id;
      } else {
        scopeId = resolveNode(model, scopeIdRaw).id;
      }
    }

    const result = await sendCommand(ctx, project.id, {
      type: 'record_inquiry',
      scope,
      ...(scopeId === undefined ? {} : { scopeId }),
      question,
      options,
      ...(recommend === undefined ? {} : { recommendationIndex: recommend }),
      blocking: flagBool(args.flags, 'blocking'),
    });
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'inquiry.recorded');
    const inquiry = event?.payload ?? {};
    if (flagBool(args.flags, 'json')) {
      print({ ok: true, revision: result.revision, inquiry });
      return;
    }
    const inquiryId = typeof inquiry['inquiryId'] === 'string' ? inquiry['inquiryId'] : '?';
    process.stdout.write(
      `已记录问询：${inquiryId} · revision ${result.revision}\n` +
        `问题：${question}\n` +
        `范围：${scope === 'project' ? '项目' : `${scope} ${scopeId ?? ''}`}\n` +
        `选项：${options.map((option, index) => `${index}) ${option.label}`).join('；')}\n` +
        `建议：${recommend === undefined ? '未设置' : `${recommend}) ${options[recommend]?.label ?? '?'}`}\n` +
        `blocking：${flagBool(args.flags, 'blocking') ? '是' : '否'}\n` +
        `回答：rdhub inquiry answer ${inquiryId} --option 0 --reason "<原因>"\n`,
    );
  },

  /**
   * 回答问询：写入一条 inquiry.answered；同一问询只能回答一次。
   * 回答不等于事项完成，也不改变任何完成规则。
   */
  async 'inquiry answer'(ctx, args) {
    const inquiryId = args.positionals[0]?.trim();
    if (!inquiryId) {
      fail(
        '用法：rdhub inquiry answer <id> [--option N] [--text "<回答>"] --reason "<原因>" [--json]',
      );
    }
    const optionRaw = flagString(args.flags, 'option');
    if (args.flags['option'] !== undefined && optionRaw === undefined) {
      fail('--option 需要 0 基下标');
    }
    if (optionRaw !== undefined && !/^\d+$/.test(optionRaw.trim())) {
      fail(`--option 必须是 0 基非负整数下标：${optionRaw}`);
    }
    const optionIndex = optionRaw === undefined ? undefined : Number(optionRaw.trim());

    const textRaw = flagString(args.flags, 'text');
    if (args.flags['text'] !== undefined && textRaw === undefined) {
      fail('--text 需要回答文本');
    }
    const text = textRaw?.trim();
    if (
      text !== undefined &&
      (text.length === 0 || text.length > INQUIRY_ANSWER_TEXT_MAX_LENGTH)
    ) {
      fail(`--text 去空白后必须是 1–${INQUIRY_ANSWER_TEXT_MAX_LENGTH} 字`);
    }
    if (optionIndex === undefined && text === undefined) {
      fail('--option 与 --text 至少提供一个');
    }
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason || reason.length > INQUIRY_REASON_MAX_LENGTH) {
      fail(`--reason 必须是去空白后 1–${INQUIRY_REASON_MAX_LENGTH} 字`);
    }

    const { project, state } = await loadModel(ctx, args);
    const current = findInquiry(state, inquiryId);
    const optionLabel =
      optionIndex === undefined ? null : (current?.options[optionIndex]?.label ?? null);
    const result = await sendCommand(ctx, project.id, {
      type: 'answer_inquiry',
      inquiryId,
      ...(optionIndex === undefined ? {} : { optionIndex }),
      ...(text === undefined ? {} : { text }),
      reason,
    });
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'inquiry.answered');
    const answer = event?.payload ?? {};
    if (flagBool(args.flags, 'json')) {
      print({ ok: true, revision: result.revision, answer });
      return;
    }
    process.stdout.write(
      `已记录回答：${inquiryId} · revision ${result.revision}\n` +
        `选择：${
          optionIndex === undefined
            ? '未选择'
            : `${optionIndex}) ${optionLabel ?? '未知选项'}`
        }` +
        `${text === undefined ? '' : `\n文本：${text}`}\n` +
        `原因：${reason}\n` +
        '回答 ≠ 事项完成：不改变状态、验收条件、依赖或进度\n',
    );
  },

  async 'change record'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub change record <事项> (--commit <sha> --file <路径>... | --from-git [rev]) --summary <说明> [--json]',
      );
    }
    const summary = flagString(args.flags, 'summary')?.trim();
    if (!summary || summary.length > CHANGE_SUMMARY_LIMIT) {
      fail(`--summary 必须是去空白后 1–${CHANGE_SUMMARY_LIMIT} 字`);
    }

    const fromGitRaw = args.flags['from-git'];
    const fromGit = fromGitRaw !== undefined;
    const fileFlags = args.lists['file'] ?? [];
    if (fromGit) {
      if (args.flags['commit'] !== undefined || args.flags['file'] !== undefined) {
        fail('--from-git 不能与 --commit / --file 同时使用');
      }
      if (args.positionals.length > 1) {
        fail(`多余参数：${args.positionals.slice(1).join(' ')}（revision 写在 --from-git 后）`);
      }
      if (typeof fromGitRaw === 'string' && fromGitRaw.trim().length === 0) {
        fail('--from-git 的 revision 不能为空');
      }
    } else {
      const commit = flagString(args.flags, 'commit')?.trim();
      if (!commit || normalizeChangeCommit(commit) === null) {
        fail('--commit 必须是 7–64 位十六进制 sha（或改用 --from-git）');
      }
      if (fileFlags.length === 0) fail('至少提供一个 --file <路径>（或改用 --from-git）');
      if (fileFlags.length > CHANGE_FILE_LIMIT) fail(`--file 最多 ${CHANGE_FILE_LIMIT} 个`);
    }

    const { project, state, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    if (state.items[node.id] === undefined) fail(`不是事项：${ref}`);

    let commit: string;
    let files: Array<{
      path: string;
      status?: 'added' | 'modified' | 'deleted' | 'renamed';
      additions?: number | null;
      deletions?: number | null;
    }>;
    let totals: { files?: number; additions?: number; deletions?: number } | undefined;

    if (fromGit) {
      // 本地仓库根：优先项目的 localPath，否则当前目录；git 只在 CLI 本地执行。
      const root = getLocalProject(project.id).localPath ?? process.cwd();
      const collected = readGitChange(
        root,
        typeof fromGitRaw === 'string' ? fromGitRaw : undefined,
      );
      commit = collected.commit;
      // 复用 core 的规范化：按路径排序截断，统计覆盖全量文件。
      const normalized = normalizeRecordedChange({
        commit,
        summary,
        files: collected.files,
        totals: {
          files: collected.stats.files,
          ...(collected.stats.additions === null
            ? {}
            : { additions: collected.stats.additions }),
          ...(collected.stats.deletions === null
            ? {}
            : { deletions: collected.stats.deletions }),
        },
      });
      files = normalized.files.map((file) => ({
        path: file.path,
        status: file.status ?? 'modified',
        additions: file.additions,
        deletions: file.deletions,
      }));
      totals = {
        files: normalized.stats.files ?? normalized.files.length,
        ...(normalized.stats.additions === null
          ? {}
          : { additions: normalized.stats.additions }),
        ...(normalized.stats.deletions === null
          ? {}
          : { deletions: normalized.stats.deletions }),
      };
    } else {
      commit = flagString(args.flags, 'commit')!.trim();
      files = fileFlags.map((path) => ({ path }));
    }

    const result = await sendCommand(ctx, project.id, {
      type: 'record_change',
      itemId: node.id,
      commit,
      summary,
      files,
      ...(totals === undefined ? {} : { totals }),
    });
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'change.recorded');
    const change = event?.payload ?? {};
    if (flagBool(args.flags, 'json')) {
      print({ ok: true, revision: result.revision, change });
      return;
    }
    const totalFiles = totals?.files;
    const truncated = totalFiles !== undefined && totalFiles > files.length;
    process.stdout.write(
      `已记录改动：${node.name} · ${commit.slice(0, 12)}\n` +
        `说明：${summary}\n` +
        `文件：${files.length} 个${truncated ? `（共 ${totalFiles} 个，列表已截断）` : ''}\n` +
        `revision：${result.revision}\n`,
    );
  },

  /**
   * 版本复盘：承诺 / 事实 / 未清债务的只读投影。
   * 版本解析与 mission / delivery 同一口径；generatedAt 注入 project.updatedAt，
   * 保证同一 revision 连续执行输出完全一致。
   */
  async retro(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub retro <版本> [--json]');
    const { project, state } = await loadModel(ctx, args);
    const generatedAt = state.project.updatedAt;
    let base: VersionRetro;
    try {
      base = buildVersionRetro(state, ref, { generatedAt });
    } catch (error) {
      return failDomain(error);
    }
    const versionQa = await ctx.client.listVersionQa(project.id, base.target.id);
    const retro =
      versionQa.length === 0
        ? base
        : buildVersionRetro(state, ref, { generatedAt, versionQa });
    if (flagBool(args.flags, 'json')) {
      print(retro);
      return;
    }
    process.stdout.write(`${renderRetro(retro)}\n`);
  },

  /**
   * 判断队列：跨版本聚合待判断事实的只读投影。
   * 默认只看未取消版本；--version 与 mission 同口径解析；--limit 截断输出。
   * generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致。
   */
  async inbox(ctx, args) {
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }

    const { project, state } = await loadModel(ctx, args);
    // Q&A 一次取全量，由核心按版本过滤：与 mission 的 unconfirmed_qa 发现同口径。
    const versionQa = await ctx.client.listVersionQa(project.id);
    const inbox = buildInbox(state, {
      generatedAt: state.project.updatedAt,
      versionQa,
      ...(version === undefined ? {} : { version }),
      ...(limit === undefined ? {} : { limit }),
    });

    if (flagBool(args.flags, 'json')) {
      print(inbox);
      return;
    }
    process.stdout.write(`${renderInbox(inbox)}\n`);
  },

  /**
   * 判断议程：把判断队列按 target 合并成少量决定 bundle。
   * --limit 是 bundle 上限；--version 与 inbox / mission 同口径解析。
   * generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致。
   */
  async agenda(ctx, args) {
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }

    const { project, state } = await loadModel(ctx, args);
    const versionQa = await ctx.client.listVersionQa(project.id);
    const agenda = buildAgenda(state, {
      generatedAt: state.project.updatedAt,
      versionQa,
      ...(version === undefined ? {} : { version }),
      ...(limit === undefined ? {} : { limit }),
    });

    if (flagBool(args.flags, 'json')) {
      print(agenda);
      return;
    }
    process.stdout.write(`${renderAgenda(agenda)}\n`);
  },

  /**
   * 并行建议：只读 work-parallel/v1。
   * generatedAt 注入 project.updatedAt；租约过期判断用当前时间（只影响 occupied 归类）。
   * 不写事件、不改 revision，也不是锁或门禁。
   */
  async parallel(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub parallel <版本> [--limit N] [--json]');
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    let limit: number | undefined;
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1) fail(`--limit 必须是正整数：${limitRaw}`);
      limit = parsed;
    }

    const { state } = await loadModel(ctx, args);
    let projection: WorkParallelProjection;
    try {
      projection = buildWorkParallel(state, ref, {
        generatedAt: state.project.updatedAt,
        now: new Date().toISOString(),
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(projection);
      return;
    }
    process.stdout.write(`${renderParallel(projection)}\n`);
  },

  /**
   * 班次建议：只读 work-shift/v1。
   * generatedAt 注入 project.updatedAt；租约过期判断用当前时间（只影响 occupied 归类）。
   * 不写事件、不改 revision，也不是锁或门禁。
   */
  async shift(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub shift <版本> [--wave N] [--limit N] [--json]');
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    let limit: number | undefined;
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1) fail(`--limit 必须是正整数：${limitRaw}`);
      limit = parsed;
    }
    const waveRaw = flagString(args.flags, 'wave');
    if (args.flags['wave'] !== undefined && waveRaw === undefined) {
      fail('--wave 需要正整数');
    }
    let wave: number | undefined;
    if (waveRaw !== undefined) {
      const parsed = Number(waveRaw);
      if (!Number.isInteger(parsed) || parsed < 1) fail(`--wave 必须是正整数：${waveRaw}`);
      wave = parsed;
    }

    const { state } = await loadModel(ctx, args);
    let plan: WorkShiftProjection;
    try {
      plan = buildShiftPlan(state, ref, {
        generatedAt: state.project.updatedAt,
        now: new Date().toISOString(),
        ...(limit === undefined ? {} : { limit }),
        ...(wave === undefined ? {} : { wave }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(plan);
      return;
    }
    process.stdout.write(`${renderShift(plan)}\n`);
  },

  /**
   * 班次上下文：只读 shift-context/v1，不产生事件。
   * generatedAt / now 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'shift context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub shift context <版本> [--wave N] [--json]');
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    const waveRaw = flagString(args.flags, 'wave');
    if (args.flags['wave'] !== undefined && waveRaw === undefined) {
      fail('--wave 需要正整数');
    }
    let wave: number | undefined;
    if (waveRaw !== undefined) {
      const parsed = Number(waveRaw);
      if (!Number.isInteger(parsed) || parsed < 1) fail(`--wave 必须是正整数：${waveRaw}`);
      wave = parsed;
    }
    const { state } = await loadModel(ctx, args);
    let context: ShiftContext;
    try {
      context = buildShiftContext(state, ref, {
        generatedAt: state.project.updatedAt,
        now: state.project.updatedAt,
        ...(wave === undefined ? {} : { wave }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderShiftContext(context)}\n`);
  },

  /**
   * 班次草案检查：解析 → 引用校验 → 编译既有命令 → simulatePlan。
   * 只预演、不落库；有 blocking 预演结论时退出码 1 并显示原因。
   */
  async 'shift check'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub shift check --from <文件> [--json]');
    }
    if (args.positionals.length > 0) {
      fail(`多余参数：${args.positionals.join(' ')}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取班次草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { state } = await loadModel(ctx, args);
    const checked = (() => {
      try {
        const draft = parseShiftDraft(raw);
        const context = assertShiftDraftReferences(state, draft);
        const commands = shiftDraftCommands(state, draft);
        const simulation = simulatePlan(
          state,
          commands,
          createSystemContext({ actor: { id: 'shift-check', type: 'agent' } }),
        );
        return { draft, context, commands, simulation };
      } catch (error) {
        return failDomain(error);
      }
    })();
    const { draft, context, commands, simulation } = checked;

    if (flagBool(args.flags, 'json')) {
      print({
        ok: simulation.ok,
        schemaVersion: draft.schemaVersion,
        versionId: context.version.id,
        wave: context.wave,
        baseRevision: draft.baseRevision,
        currentRevision: state.project.revision,
        operations: draft.operations.length,
        commands: commands.map((command, index) => ({ index, type: command.type })),
        simulation: {
          ok: simulation.ok,
          startRevision: simulation.startRevision,
          finalRevision: simulation.finalRevision,
          failure: simulation.failure,
        },
      });
    } else {
      const lines = [
        `班次草案检查：${draft.schemaVersion} · 版本 ${context.version.name}（${context.version.id}） · 波次 ${context.wave}`,
        `  基线 revision：${draft.baseRevision}（当前 ${state.project.revision}）`,
        `  操作：${draft.operations.length} 个 → 命令 ${commands.length} 条`,
      ];
      for (const [index, command] of commands.entries()) {
        lines.push(`    ${index + 1}. ${command.type}`);
      }
      if (simulation.ok) {
        lines.push(
          `  预演：通过（revision ${simulation.startRevision} → ${simulation.finalRevision}，未落库）`,
        );
      } else {
        const failure = simulation.failure!;
        lines.push(
          `  预演：blocking · 第 ${failure.index + 1} 条命令 ${failure.type} · ${failure.code}`,
        );
        lines.push(`    ${failure.message}`);
      }
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    if (!simulation.ok) process.exitCode = 1;
  },

  /**
   * 班次成案：已校验草案 → 一条 record_proposal。
   * --dry-run 只预演；非 dry-run 只记录提案，不批准、不应用内嵌命令。
   */
  async 'shift start'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub shift start --from <文件> [--dry-run] [--json]');
    }
    if (args.positionals.length > 0) {
      fail(`多余参数：${args.positionals.join(' ')}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取班次草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');
    const { project, state } = await loadModel(ctx, args);
    let built: ReturnType<typeof buildShiftStartProposal>;
    try {
      built = buildShiftStartProposal(
        state,
        { draft: raw },
        createSystemContext({ actor: { id: 'shift-start', type: 'agent' } }),
      );
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (json) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          wave: built.wave,
          operationCount: built.operationCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where =
            finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 shift start；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      wave: built.wave,
      commands: built.commands.length,
      commandTypes: built.commands.map((command) => command.type),
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (json) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '班次草案可落成提案（未写入）：',
        `  版本：${built.versionId} · 波次 ${built.wave}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
      ];
      built.commands.forEach((command, index) => {
        lines.push(`    ${index + 1}. ${command.type}`);
      });
      lines.push(
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案；批准与应用仍需人操作。',
      );
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (json) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId} · 波次 ${built.wave}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commands.length} 条（未批准、未应用、未执行）`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub shift context ${built.versionId} --wave ${built.wave}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 班次回执：只读 shift-report/v1。
   *
   * 成员只来自班次 planId 下的 work.claimed / round.opened；不写事件、不改 revision，
   * 也不关回合、不完成事项。时间注入 project.updatedAt，同一 state 重复读取稳定。
   */
  async 'shift report'(ctx, args) {
    const ref = args.positionals[0];
    const id = flagString(args.flags, 'id');
    if (args.flags['id'] !== undefined && id === undefined) {
      fail('--id 需要班次 id');
    }
    if (!ref && id === undefined) {
      fail('用法：rdhub shift report <版本> [--wave N] [--id <shiftId>] [--limit N] [--json]');
    }
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    let limit: number | undefined;
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1) fail(`--limit 必须是正整数：${limitRaw}`);
      limit = parsed;
    }
    const waveRaw = flagString(args.flags, 'wave');
    if (args.flags['wave'] !== undefined && waveRaw === undefined) {
      fail('--wave 需要正整数');
    }
    let wave: number | undefined;
    if (waveRaw !== undefined) {
      const parsed = Number(waveRaw);
      if (!Number.isInteger(parsed) || parsed < 1) fail(`--wave 必须是正整数：${waveRaw}`);
      wave = parsed;
    }

    const { state } = await loadModel(ctx, args);
    let report: ShiftReport;
    try {
      report = buildShiftReport(state, {
        ...(ref === undefined ? {} : { version: ref }),
        ...(wave === undefined ? {} : { wave }),
        ...(id === undefined ? {} : { id }),
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(report);
      return;
    }
    process.stdout.write(`${renderShiftReport(report)}\n`);
  },

  /**
   * 整批认领一个波次：只生成既有 claim_work，整批走 commandBatch。
   * --dry-run 走同一条批量命令预演，不落库；租约是事实不是门禁，并行只是建议。
   */
  async 'parallel claim'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub parallel claim <版本> --wave <n> --session <标签> [--ttl <分钟>] [--reason <原因>] [--dry-run] [--json]',
      );
    }
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    const waveRaw = flagString(args.flags, 'wave');
    if (waveRaw === undefined) fail('必须给出 --wave <n>');
    const wave = Number(waveRaw);
    if (!Number.isInteger(wave) || wave < 1) fail(`--wave 必须是正整数：${waveRaw}`);
    const session = flagString(args.flags, 'session');
    if (session === undefined || session.trim().length === 0) {
      fail('必须给出 --session <标签>');
    }
    const rawTtl = flagString(args.flags, 'ttl');
    if (args.flags['ttl'] !== undefined && rawTtl === undefined) fail('--ttl 需要分钟数');
    let ttlMinutes: number | undefined;
    if (rawTtl !== undefined) {
      const parsed = Number(rawTtl);
      if (!Number.isInteger(parsed)) fail('--ttl 必须是 5–1440 分钟的整数');
      ttlMinutes = parsed;
    }
    const rawReason = flagString(args.flags, 'reason');
    if (args.flags['reason'] !== undefined && rawReason === undefined) {
      fail('--reason 需要原因文本');
    }
    const reason = rawReason?.trim() || `并行认领波次 ${wave}`;
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');
    const now = new Date().toISOString();

    const { project, state } = await loadModel(ctx, args);
    let plan: ReturnType<typeof buildWaveClaimCommands>;
    try {
      plan = buildWaveClaimCommands(state, ref, wave, {
        session,
        reason,
        now,
        ...(ttlMinutes === undefined ? {} : { ttlMinutes }),
      });
    } catch (error) {
      return failDomain(error);
    }

    // 全部已由本会话持有：只给明确状态，不重复写事件，也不调用批量命令。
    if (plan.commands.length === 0) {
      if (json) {
        print({
          ok: true,
          dryRun,
          noop: true,
          version: plan.version,
          wave: plan.wave,
          session: session.trim(),
          reason,
          revision: state.project.revision,
          commands: [],
          items: plan.items,
          boundary: plan.boundary,
        });
        return;
      }
      const lines = [
        `并行认领：波次 ${plan.wave} · 版本 ${plan.version.name}（${plan.version.id}） · revision ${state.project.revision}`,
        `  无需写入：该波次 ${plan.items.length} 个事项都已由会话 ${session.trim()} 持有`,
        ...plan.items.map(
          (item) =>
            `    - ${item.itemName}（${item.itemId}） · ${item.leaseId ?? '（未知）'} · 过期 ${
              item.expiresAt ?? '（未知）'
            }`,
        ),
        '租约是事实不是门禁；并行只是建议。读回：rdhub work leases',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const planId = `parallel-claim:${randomUUID()}`;
    const request = {
      commands: plan.commands,
      expectedRevision: state.project.revision,
      dryRun,
      planId,
      reason,
    };
    const result = await ctx.client.commandBatch(project.id, request);

    // 真实执行后读回租约事实：leaseId / expiresAt 由命令层生成，不能凭空预测。
    let items = plan.items;
    if (!dryRun) {
      const fresh = await ctx.client.getState(project.id);
      const nowAfter = new Date().toISOString();
      items = plan.items.map((item) => {
        const lease = activeWorkLease(fresh, item.itemId, nowAfter);
        return lease === null
          ? item
          : {
              ...item,
              leaseId: lease.leaseId,
              expiresAt: lease.expiresAt,
              session: lease.session,
            };
      });
    }

    if (json) {
      print({
        ok: true,
        dryRun,
        version: plan.version,
        wave: plan.wave,
        session: session.trim(),
        reason,
        planId,
        startRevision: result.startRevision,
        revision: result.revision,
        commands: result.commands,
        items,
        boundary: plan.boundary,
      });
      return;
    }

    const lines = [
      `并行认领${dryRun ? '预演（不落库）' : ''}：波次 ${plan.wave} · 版本 ${plan.version.name}（${plan.version.id}）`,
      `  会话：${session.trim()} · 原因：${reason}`,
      `  命令：${plan.commands.length} 条（同批原子；任一失败整批回滚）`,
      `  revision：${result.startRevision} → ${result.revision}${dryRun ? '（未写入）' : ''}`,
      '  事项：',
    ];
    for (const item of items) {
      const status =
        item.status === 'already_claimed' ? '已由本会话持有' : dryRun ? '将认领' : '已认领';
      lines.push(
        `    - ${item.itemName}（${item.itemId}） · ${status}` +
          (item.leaseId === null
            ? ''
            : ` · ${item.leaseId} · 过期 ${item.expiresAt ?? '（未知）'}`),
      );
    }
    lines.push('  执行：');
    for (const step of result.commands) {
      const events = step.events.map((event) => event.type).join('、') || '无事件';
      lines.push(`    ${step.index + 1}. ${step.type} → revision ${step.revision}，${events}`);
    }
    lines.push('租约是事实不是门禁；并行只是建议。读回：rdhub work leases');
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 整批交还一个波次的租约：只生成既有 release_work，整批走 commandBatch。
   * 归属与 --force 仍由 release_work 命令层判断；--dry-run 走同一条批量命令预演。
   */
  async 'parallel release'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub parallel release <版本> --wave <n> [--reason <原因>] [--dry-run] [--json]',
      );
    }
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    const waveRaw = flagString(args.flags, 'wave');
    if (waveRaw === undefined) fail('必须给出 --wave <n>');
    const wave = Number(waveRaw);
    if (!Number.isInteger(wave) || wave < 1) fail(`--wave 必须是正整数：${waveRaw}`);
    const rawReason = flagString(args.flags, 'reason');
    if (args.flags['reason'] !== undefined && rawReason === undefined) {
      fail('--reason 需要原因文本');
    }
    const reason = rawReason?.trim() || `并行交还波次 ${wave}`;
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');
    const now = new Date().toISOString();

    const { project, state } = await loadModel(ctx, args);
    let plan: ReturnType<typeof buildWaveReleaseCommands>;
    try {
      plan = buildWaveReleaseCommands(state, ref, wave, { reason, now });
    } catch (error) {
      return failDomain(error);
    }

    const planId = `parallel-release:${randomUUID()}`;
    const request = {
      commands: plan.commands,
      expectedRevision: state.project.revision,
      dryRun,
      planId,
      reason,
    };
    const result = await ctx.client.commandBatch(project.id, request);

    if (json) {
      print({
        ok: true,
        dryRun,
        version: plan.version,
        wave: plan.wave,
        reason,
        planId,
        startRevision: result.startRevision,
        revision: result.revision,
        commands: result.commands,
        items: plan.items,
        boundary: plan.boundary,
      });
      return;
    }

    const lines = [
      `并行交还${dryRun ? '预演（不落库）' : ''}：波次 ${plan.wave} · 版本 ${plan.version.name}（${plan.version.id}）`,
      `  原因：${reason}`,
      `  命令：${plan.commands.length} 条（同批原子；任一失败整批回滚）`,
      `  revision：${result.startRevision} → ${result.revision}${dryRun ? '（未写入）' : ''}`,
      '  事项：',
    ];
    for (const item of plan.items) {
      lines.push(
        `    - ${item.itemName}（${item.itemId}） · ${item.leaseId ?? '（未知）'} · 过期 ${
          item.expiresAt ?? '（未知）'
        }`,
      );
    }
    lines.push('  执行：');
    for (const step of result.commands) {
      const events = step.events.map((event) => event.type).join('、') || '无事件';
      lines.push(`    ${step.index + 1}. ${step.type} → revision ${step.revision}，${events}`);
    }
    lines.push('租约是事实不是门禁；并行只是建议。读回：rdhub work leases');
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 并行上下文：只读 parallel-context/v1，不产生事件。
   * generatedAt / now 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'parallel context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub parallel context <版本> [--json]');
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    const { state } = await loadModel(ctx, args);
    let context: ParallelContext;
    try {
      context = buildParallelContext(state, ref, {
        generatedAt: state.project.updatedAt,
        now: state.project.updatedAt,
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderParallelContext(context)}\n`);
  },

  /**
   * 并行提案：parallel-draft/v1 → 一条 record_proposal（内嵌
   * declare_item_paths / record_inquiry）。结构 / 基线 / refs 由 core 校验；
   * 领域规则复用命令层逐条预演；--dry-run 不落库，非 dry-run 只写提案。
   */
  async 'parallel propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub parallel propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取并行草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildParallelProposalCommand>;
    try {
      built = buildParallelProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'parallel-propose', type: 'agent' } }),
      );
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          operationCount: built.operationCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where =
            finding.operationIndex === null ? '' : `  第 ${finding.operationIndex + 1} 个操作`;
          const ref = finding.ref === null ? '' : `  ${finding.ref}`;
          const command =
            finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条命令`;
          lines.push(
            `  [${finding.severity}] ${finding.code}${where}${ref}${command}  ${finding.message}`,
          );
        }
        lines.push('修正后重新运行 parallel propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      operationCount: built.operationCount,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '并行草案可落成提案（未写入）：',
        `  版本：${built.versionId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  操作：${built.operationCount} 个  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      for (const [index, command] of built.commands.entries()) {
        lines.push(`    ${index + 1}. ${command.type}`);
      }
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  操作：${built.operationCount} 个  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub parallel context <版本>`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 判断案件：下一条待判断提案（或指定提案）的最小充分案件。
   * --version 只在不带目标时参与下一条选择；generatedAt 注入 project.updatedAt。
   * 只读：不写事件、不改 revision。
   */
  async case(ctx, args) {
    // 兼容 `case <目标> apply ...`：与 `case apply [<目标>] ...` 同一处理器。
    if (args.positionals[1] === 'apply') {
      if (args.positionals.length > 2) {
        fail(`多余参数：${args.positionals.slice(2).join(' ')}`);
      }
      await runCaseApply(ctx, args, args.positionals[0]);
      return;
    }
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }
    const narrativeFile = flagString(args.flags, 'narrative');
    if (args.flags['narrative'] !== undefined && narrativeFile === undefined) {
      fail('--narrative 需要文件路径');
    }
    if (args.positionals.length > 1) {
      fail('用法：rdhub case [<提案>] [--version <版本>] [--narrative <文件>] [--json]');
    }
    let narrativeDraft: CaseNarrativeDraft | null = null;
    if (narrativeFile !== undefined) {
      let text: string;
      try {
        text = readFileSync(narrativeFile, 'utf8');
      } catch (error) {
        fail(`无法读取叙事文件：${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        narrativeDraft = parseCaseNarrativeText(text);
      } catch (error) {
        return failDomain(error);
      }
    }
    const ref = args.positionals[0];
    const { state } = await loadModel(ctx, args);
    let result: Case;
    try {
      result =
        ref === undefined
          ? nextCase(state, {
              generatedAt: state.project.updatedAt,
              ...(version === undefined ? {} : { version }),
            })
          : buildCase(state, ref, { generatedAt: state.project.updatedAt });
    } catch (error) {
      return failDomain(error);
    }
    // 叙事是附加材料：坏叙事整份拒绝，绝不半信半疑地渲染。
    let narrative: CaseNarrativeReport | null = null;
    if (narrativeDraft !== null) {
      try {
        narrative = buildCaseNarrative(result, narrativeDraft);
      } catch (error) {
        return failDomain(error);
      }
    }
    if (flagBool(args.flags, 'json')) {
      print(narrative === null ? result : { ...result, narrative });
      return;
    }
    process.stdout.write(`${renderCase(result)}\n`);
    if (narrative !== null) {
      process.stdout.write(`${renderCaseNarrative(narrative)}\n`);
    }
  },

  /**
   * 案件动作：批准 / 驳回 / 应用。
   * 省略目标时取下一条案件；应用只提交提案自己的命令与 plan 元信息。
   */
  async 'case apply'(ctx, args) {
    if (args.positionals.length > 1) {
      fail(`多余参数：${args.positionals.slice(1).join(' ')}`);
    }
    await runCaseApply(ctx, args, args.positionals[0]);
  },

  /**
   * 意图上下文：只读、可解释的名称 / 词元 / 标签匹配。
   * generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致；
   * --version 手动限定版本范围，未命中多版本时不猜。
   */
  async intake(ctx, args) {
    const intent = args.positionals.join(' ').trim();
    if (!intent) fail('用法：rdhub intake <文本> [--version <版本>] [--json]');
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }

    const { project, state } = await loadModel(ctx, args);
    const build = (versionQa: readonly BriefVersionQa[] | undefined) => {
      try {
        return buildIntakeContext(state, intent, {
          generatedAt: state.project.updatedAt,
          ...(version === undefined ? {} : { version }),
          ...(versionQa === undefined ? {} : { versionQa }),
        });
      } catch (error) {
        return failDomain(error);
      }
    };

    let context = build(undefined);
    // Q&A 是版本维度的事实：版本确定后再读取并注入，未确定版本时不发请求。
    if (context.versionId !== null) {
      const versionQa = await ctx.client.listVersionQa(project.id, context.versionId);
      context = build(versionQa);
    }

    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderIntake(context)}\n`);
  },

  /**
   * 问答上下文：问题 → 固定分节事实包 + 回答合同 + 路由（只读）。
   * 复用 intake/v1 的实体命中与 intent-route/v1 的路由；generatedAt 注入 project.updatedAt，
   * 同一 revision 与同一问题输出完全一致。
   */
  async ask(ctx, args) {
    const intent = args.positionals.join(' ').trim();
    if (!intent) fail('用法：rdhub ask <文本> [--version <版本>] [--json]');
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }

    const { state } = await loadModel(ctx, args);
    let context: AskContext;
    try {
      context = buildAskContext(state, intent, {
        generatedAt: state.project.updatedAt,
        ...(version === undefined ? {} : { version }),
      });
    } catch (error) {
      return failDomain(error);
    }

    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderAskContext(context)}\n`);
  },

  /**
   * 回答提案：answer-draft/v1 → 一条 record_proposal。
   * claim 引用在同一 revision 重算的事实包里校验；action 只编译成提案，不批准、不应用。
   */
  async 'ask propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub ask propose --from <文件> [--version <版本>] [--dry-run] [--json]');
    }
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取回答草案：${error instanceof Error ? error.message : String(error)}`);
    }
    // 用户可见入口严格要求 baseRevision；core 只为旧 MCP 调用者保留缺省兼容。
    try {
      parseAnswerDraft(draft);
    } catch (error) {
      failDomain(error);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildAskProposalCommand>;
    try {
      built = buildAskProposalCommand(
        state,
        {
          draft,
          proposalId: `proposal:${randomUUID()}`,
          generatedAt: state.project.updatedAt,
          ...(version === undefined ? {} : { version }),
        },
        createSystemContext({ actor: { id: 'ask-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          question: built.question,
          revision: built.revision,
          baseRevision: built.baseRevision,
          factCount: built.factCount,
          claims: built.claims,
          citations: built.citations,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where =
            finding.claimIndex === null ? '' : `  claim ${finding.claimIndex + 1}`;
          const citation = finding.citation === null ? '' : `  引用 ${finding.citation}`;
          const command =
            finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条命令`;
          lines.push(
            `  [${finding.severity}] ${finding.code}${where}${citation}${command}  ${finding.message}`,
          );
        }
        lines.push('修正后重新运行 ask propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      question: built.question,
      baseRevision: built.baseRevision,
      baselineRevision: built.baselineRevision,
      factCount: built.factCount,
      claims: built.claims,
      citations: built.citations,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '回答草案可落成提案（未写入）：',
        `  问题：${built.question}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  引用：${built.citations} 个事实 · 命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  问题：${built.question}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  引用：${built.citations} 个事实 · 命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 假设审查视图：只读投影，不做门禁。
   * --status 只过滤 open|confirmed|refuted；固定排序由 core 保证。
   */
  async assumptions(ctx, args) {
    const status = flagString(args.flags, 'status');
    if (args.flags['status'] !== undefined && status === undefined) {
      fail('--status 需要 open|confirmed|refuted');
    }
    if (status !== undefined && status !== 'open' && status !== 'confirmed' && status !== 'refuted') {
      fail(`--status 必须是 open|confirmed|refuted：${status}`);
    }
    const { state } = await loadModel(ctx, args);
    const all = projectAssumptions(state);
    const entries = status === undefined ? all : all.filter((entry) => entry.status === status);
    if (flagBool(args.flags, 'json')) {
      print({
        schemaVersion: ASSUMPTION_SCHEMA_VERSION,
        projectId: state.project.id,
        revision: state.project.revision,
        entries,
      });
      return;
    }
    process.stdout.write(`${renderAssumptions(entries, state.project.revision)}\n`);
  },

  /**
   * 项目记忆：把已有事实整理成带来源与状态的只读结论账本。
   * generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致。
   */
  async memory(ctx, args) {
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }
    const query = flagString(args.flags, 'query');
    if (args.flags['query'] !== undefined && query === undefined) {
      fail('--query 需要文本');
    }
    const status = flagString(args.flags, 'status');
    if (args.flags['status'] !== undefined && status === undefined) {
      fail('--status 需要 active|superseded|retracted|all');
    }
    if (
      status !== undefined &&
      status !== 'active' &&
      status !== 'superseded' &&
      status !== 'retracted' &&
      status !== 'all'
    ) {
      fail(`--status 必须是 active|superseded|retracted|all：${status}`);
    }
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }

    const { state } = await loadModel(ctx, args);
    let memory: ProjectMemory;
    try {
      memory = buildProjectMemory(state, {
        generatedAt: state.project.updatedAt,
        ...(version === undefined ? {} : { version }),
        ...(query === undefined ? {} : { query }),
        ...(status === undefined ? {} : { status }),
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }

    if (flagBool(args.flags, 'json')) {
      print(memory);
      return;
    }
    process.stdout.write(`${renderMemory(memory)}\n`);
  },

  /**
   * 显式结论：走核心命令层写入 conclusion.recorded 事件。
   * project 范围不接受 --id；其它范围由命令层校验实体是否存在于同一项目。
   */
  async 'memory add'(ctx, args) {
    const text = args.positionals.join(' ').trim();
    if (!text) {
      fail(
        '用法：rdhub memory add <文本> --kind decision|note|assumption --scope project|version|goal|item|system [--id <实体>] [--supersedes <id,...>] [--reason <原因>]',
      );
    }
    const kind = flagString(args.flags, 'kind');
    if (kind !== 'decision' && kind !== 'note' && kind !== 'assumption') {
      fail('--kind 必须是 decision|note|assumption');
    }
    const scope = flagString(args.flags, 'scope');
    if (
      scope !== 'project' &&
      scope !== 'version' &&
      scope !== 'goal' &&
      scope !== 'item' &&
      scope !== 'system'
    ) {
      fail('--scope 必须是 project|version|goal|item|system');
    }
    const scopeId = flagString(args.flags, 'id');
    if (scope === 'project' && scopeId !== undefined) fail('project 范围不接受 --id');
    if (scope !== 'project' && scopeId === undefined) fail(`${scope} 范围必须指定 --id <实体>`);
    const supersedesRaw = flagString(args.flags, 'supersedes');
    const supersedes =
      supersedesRaw === undefined
        ? undefined
        : supersedesRaw
            .split(',')
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0);
    const { project, state, model } = await loadModel(ctx, args);
    let resolvedScopeId = scopeId;
    if (scopeId !== undefined && scope !== 'project') {
      if (scope === 'goal') {
        const goal = listGoals(state).find(
          (item) => item.id === scopeId || item.name === scopeId,
        );
        if (!goal) fail(`找不到目标「${scopeId}」`);
        resolvedScopeId = goal.id;
      } else {
        resolvedScopeId = resolveNode(model, scopeId).id;
      }
    }
    const result = await sendCommand(ctx, project.id, {
      type: 'record_conclusion',
      kind,
      text,
      scope,
      ...(resolvedScopeId === undefined ? {} : { scopeId: resolvedScopeId }),
      ...(supersedes === undefined ? {} : { supersedes }),
      ...(flagString(args.flags, 'reason') === undefined
        ? {}
        : { reason: flagString(args.flags, 'reason') }),
    });
    const event = (result.events as Array<{ type?: string; payload?: Record<string, unknown> }>).find(
      (entry) => entry.type === 'conclusion.recorded',
    );
    const conclusionId =
      typeof event?.payload?.['conclusionId'] === 'string' ? event.payload['conclusionId'] : null;
    print({ ok: true, conclusionId, revision: result.revision });
  },

  /** 撤回有效结论：原因必填，命令层拒绝取代 / 已撤回的结论。 */
  async 'memory retract'(ctx, args) {
    const conclusionId = args.positionals[0]?.trim();
    if (!conclusionId) fail('用法：rdhub memory retract <结论 id> --reason <原因>');
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason) fail('撤回结论必须给出 --reason <原因>');
    const { project } = await loadModel(ctx, args);
    const result = await sendCommand(ctx, project.id, {
      type: 'retract_conclusion',
      conclusionId,
      reason,
    });
    print({ ok: true, conclusionId, revision: result.revision });
  },

  /**
   * 记忆复核：只读投影，窗口 / 截断 / 计数 / 有效结论 / 开放假设 / 事件摘要。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'memory review'(ctx, args) {
    const version = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && version === undefined) {
      fail('--version 需要版本 id 或名称');
    }
    const sinceRaw = flagString(args.flags, 'since');
    if (args.flags['since'] !== undefined && sinceRaw === undefined) {
      fail('--since 需要 revision');
    }
    const since = sinceRaw === undefined ? undefined : Number(sinceRaw);
    if (since !== undefined && (!Number.isInteger(since) || since < 0)) {
      fail(`--since 必须是非负整数：${sinceRaw}`);
    }
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }

    const { state } = await loadModel(ctx, args);
    let review: MemoryReview;
    try {
      review = buildMemoryReview(state, {
        generatedAt: state.project.updatedAt,
        ...(version === undefined ? {} : { version }),
        ...(since === undefined ? {} : { since }),
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(review);
      return;
    }
    process.stdout.write(`${renderMemoryReview(review)}\n`);
  },

  /**
   * 记忆提案：memory-draft/v1 → 一条 record_proposal。
   * 结构 / eventId 引用由 core 校验；领域规则复用命令层预演；--dry-run 不落库。
   */
  async 'memory propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub memory propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取记忆草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildMemoryProposalCommand>;
    try {
      built = buildMemoryProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'memory-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 memory propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '记忆草案可落成提案（未写入）：',
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 验收上下文：只读投影，事项事实 / 版本承诺与对账子句 / 条件证据检查发现 /
   * 记忆问询 / 启发式提示 / 草案合同。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'acceptance context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub acceptance context <事项> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    let context: AcceptanceContext;
    try {
      context = buildAcceptanceContext(state, target.id, {
        generatedAt: state.project.updatedAt,
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderAcceptanceContext(context)}\n`);
  },

  /**
   * 验收提案：acceptance-draft/v1 → 一条 record_proposal。
   * 结构 / 事项与条件引用由 core 校验；领域规则复用命令层预演；--dry-run 不落库。
   */
  async 'acceptance propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub acceptance propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取验收草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildAcceptanceProposalCommand>;
    try {
      built = buildAcceptanceProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'acceptance-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          itemId: built.itemId,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 acceptance propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId: built.itemId,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '验收草案可落成提案（未写入）：',
        `  事项：${built.itemId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  事项：${built.itemId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub brief ${built.itemId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 承诺答辩上下文：只读投影。
   * 版本承诺 / 预期修订 / 目标与事项 / 对账子句与范围决定 / Q&A / 记忆 / 未答问询 /
   * 发现与启发式提示 / 草案合同；generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'promise review'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub promise review <版本> [--json]');
    const { project, state } = await loadModel(ctx, args);
    const generatedAt = state.project.updatedAt;
    let review: PromiseReview;
    try {
      const base = buildPromiseReview(state, ref, { generatedAt });
      const versionQa = await ctx.client.listVersionQa(project.id, base.versionId);
      review =
        versionQa.length === 0
          ? base
          : buildPromiseReview(state, ref, { generatedAt, versionQa });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(review);
      return;
    }
    process.stdout.write(`${renderPromiseReview(review)}\n`);
  },

  /**
   * 承诺提案：promise-draft/v1 → N 条 record_inquiry → 一条 record_proposal。
   * 结构 / 引用由 core 校验；领域规则复用命令层预演；--dry-run 不落库。
   */
  async 'promise propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub promise propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取承诺草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildPromiseProposalCommand>;
    try {
      const parsed = parsePromiseDraft(draft);
      const base = buildPromiseReview(state, parsed.versionId, {
        generatedAt: state.project.updatedAt,
      });
      const versionQa = await ctx.client.listVersionQa(project.id, base.versionId);
      built = buildPromiseProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}`, versionQa },
        createSystemContext({ actor: { id: 'promise-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 promise propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      issueCount: built.issueCount,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '承诺草案可落成提案（未写入）：',
        `  版本：${built.versionId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  问题：${built.issueCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  问题：${built.issueCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      '  读回：rdhub inquiries --status open',
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 承诺证明：只读投影 promise-proof/v1。
   * 子句复用对账 / 有效范围，事项复用版本子树与目标归属，条件 / 检查 / 审查复用既有投影；
   * generatedAt 注入 project.updatedAt，不产生事件、revision 不变。
   */
  async proof(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub proof <版本> [--limit N] [--json]');
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    let limit: number | undefined;
    if (limitRaw !== undefined) {
      limit = Number(limitRaw);
      if (!Number.isInteger(limit) || limit < 1 || limit > PROMISE_PROOF_LIMIT_MAX) {
        fail(`--limit 必须是 1..${PROMISE_PROOF_LIMIT_MAX} 的整数：${limitRaw}`);
      }
    }
    const { state } = await loadModel(ctx, args);
    let proof: PromiseProof;
    try {
      proof = buildPromiseProof(state, ref, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(proof);
      return;
    }
    process.stdout.write(`${renderPromiseProof(proof)}\n`);
  },

  /**
   * 收敛计划：把版本已有的诊断投影合成固定阶段的只读行动计划。
   * 只搬运来源 code / 引用 / 严重度 / 说明与关闭提示，不重判规则；
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定，不产生事件。
   */
  async converge(ctx, args) {
    if (args.positionals[0] === 'draft') {
      const ref = args.positionals[1];
      if (!ref) fail('用法：rdhub converge draft <版本> [--out <文件>]');
      const { project, state } = await loadModel(ctx, args);
      const versionQa = await ctx.client.listVersionQa(project.id);
      let draft: ReturnType<typeof buildConvergeDraft>;
      try {
        draft = buildConvergeDraft(state, ref, {
          generatedAt: state.project.updatedAt,
          ...(versionQa.length === 0 ? {} : { versionQa }),
        });
      } catch (error) {
        return failDomain(error);
      }
      const out = flagString(args.flags, 'out');
      if (args.flags['out'] !== undefined && out === undefined) {
        fail('--out 需要文件路径');
      }
      if (out !== undefined) {
        writeFileSync(out, `${JSON.stringify(draft, null, 2)}\n`, 'utf8');
        print({
          ok: true,
          out,
          schemaVersion: draft.schemaVersion,
          baseRevision: draft.baseRevision,
          version: draft.version,
          entries: draft.entries.length,
        });
        return;
      }
      print(draft);
      return;
    }

    if (args.positionals[0] === 'propose') {
      const file = flagString(args.flags, 'from');
      if (file === undefined) {
        fail('用法：rdhub converge propose --from <文件> [--dry-run] [--json]');
      }
      let draft: unknown;
      try {
        draft = JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        fail(`无法读取收敛草案：${error instanceof Error ? error.message : String(error)}`);
      }
      const { project, state } = await loadModel(ctx, args);
      const dryRun = flagBool(args.flags, 'dry-run');
      let built: ReturnType<typeof compileConvergeDraft>;
      try {
        built = compileConvergeDraft(
          state,
          draft,
          createSystemContext({ actor: { id: 'converge-propose', type: 'agent' } }),
          { proposalId: `proposal:${randomUUID()}` },
        );
      } catch (error) {
        return failDomain(error);
      }
      const wantsJson = flagBool(args.flags, 'json');

      if (!built.ok) {
        if (wantsJson) {
          print({ ...built, dryRun });
        } else {
          const lines = [`提案未记录：${built.message}`];
          for (const finding of built.findings) {
            const where = finding.entryIndex === null ? '' : `  第 ${finding.entryIndex + 1} 条`;
            lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
          }
          for (const finding of built.planFindings) {
            const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
            lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
          }
          for (const skipped of built.skipped) {
            lines.push(
              `  跳过第 ${skipped.entryIndex + 1} 条 ${skipped.stage}/${skipped.code} ref=${skipped.refId}：` +
                `${skipped.reasonCode} · ${skipped.reason}`,
            );
          }
          lines.push('修正草案后重新运行 converge propose；不会记录半成品提案。');
          process.stdout.write(`${lines.join('\n')}\n`);
        }
        process.exitCode = 1;
        return;
      }

      const summary = {
        ok: true,
        dryRun,
        proposalId: built.proposalId,
        planId: built.planId,
        baselineRevision: built.baselineRevision,
        version: built.version,
        included: built.included,
        skipped: built.skipped,
        skippedCount: built.skipped.length,
        stageCounts: built.stageCounts,
        reason: built.reason,
        check: { blocking: built.blocking, warning: built.warning },
        diff: built.diff,
      };
      if (dryRun) {
        if (wantsJson) {
          print({ ...summary, revision: null });
          return;
        }
        const lines = [
          '收敛草案可落成提案（未写入）：',
          `  版本：${built.version.name}（${built.version.id}）`,
          `  提案：${built.proposalId}（变更集 ${built.planId}）`,
          `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
          `  命令：纳入 ${built.included} / 跳过 ${built.skipped.length} 条`,
          `  来源：${built.stageCounts.map((entry) => `${entry.stage} ${entry.total}`).join(' / ')}`,
          `  reason：${built.reason}`,
          ...built.skipped.map(
            (entry) =>
              `  跳过第 ${entry.entryIndex + 1} 条 ${entry.stage}/${entry.code}：${entry.reasonCode} · ${entry.reason}`,
          ),
          '  去掉 --dry-run 即写入提案；草案不是裁决，批准与应用仍由人完成。',
        ];
        process.stdout.write(`${lines.join('\n')}\n`);
        return;
      }

      const result = await ctx.client.commandBatch(project.id, {
        commands: [built.command],
        expectedRevision: state.project.revision,
      });
      if (wantsJson) {
        print({ ...summary, startRevision: result.startRevision, revision: result.revision });
        return;
      }
      const lines = [
        `提案已记录：${built.proposalId}`,
        `  版本：${built.version.name}（${built.version.id}）`,
        `  变更集：${built.planId}`,
        `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
        `  命令：纳入 ${built.included} / 跳过 ${built.skipped.length} 条`,
        `  来源：${built.stageCounts.map((entry) => `${entry.stage} ${entry.total}`).join(' / ')}`,
        `  reason：${built.reason}`,
        `  批准：rdhub plan approve ${built.proposalId}`,
        `  应用：rdhub plan apply ${built.proposalId}`,
        '  草案不是裁决：批准与应用仍由人完成。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub converge <版本> [--json]');
    const { project, state } = await loadModel(ctx, args);
    const versionQa = await ctx.client.listVersionQa(project.id);
    let plan: ConvergePlan;
    try {
      plan = buildConverge(state, ref, {
        generatedAt: state.project.updatedAt,
        ...(versionQa.length === 0 ? {} : { versionQa }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(plan);
      return;
    }
    process.stdout.write(`${renderConverge(plan)}\n`);
  },

  /**
   * 核对上下文：只读投影。
   * 事项与版本承诺来自 brief，逐条件的证据 / 检查 / 改动 / 发现 / 可证伪提示来自既有投影；
   * diff 工件由本地 git 读取后注入，读不到时显式不可用而不是让上下文失败。
   */
  async 'audit context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub audit context <事项> [--json]');
    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    const root = getLocalProject(project.id).localPath ?? process.cwd();
    const artifacts: Record<string, AuditArtifactInput> = {};
    for (const change of changesForItem(state, target.id)) {
      artifacts[change.commit] = readGitDiff(root, change.commit, AUDIT_DIFF_LIMIT);
    }
    let context: AuditContext;
    try {
      context = buildAuditContext(state, target.id, {
        generatedAt: state.project.updatedAt,
        artifacts,
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderAuditContext(context)}\n`);
  },

  /**
   * 核对提案：audit-draft/v1 → 一条 record_review → 一条 record_proposal。
   * 结构 / 引用由 core 校验；领域规则复用命令层预演；--dry-run 不落库。
   */
  async 'audit propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub audit propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取核对草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildAuditProposalCommand>;
    try {
      built = buildAuditProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'audit-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          itemId: built.itemId,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 audit propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId: built.itemId,
      commands: 1,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '核对草案可落成提案（未写入）：',
        `  事项：${built.itemId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：1 条 record_review  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  事项：${built.itemId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：1 条 record_review  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub findings --status open`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 反证上下文：只读 challenge-context/v1，不产生事件。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'challenge context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub challenge context <事项> [--limit N] [--json]');
    const rawLimit = flagString(args.flags, 'limit');
    let limit: number | undefined;
    if (rawLimit !== undefined) {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1) fail('--limit 必须是正整数');
      limit = parsed;
    }
    const { state } = await loadModel(ctx, args);
    let context: ChallengeContext;
    try {
      context = buildChallengeContext(state, ref, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderChallengeContext(context)}\n`);
  },

  /**
   * 反证探针计划：只读 challenge-plan/v1，不产生事件。
   * 同一 revision 输出完全一致；计划只是建议，不是尝试，更不是通过。
   */
  async 'challenge plan'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub challenge plan <事项> [--limit N] [--json]');
    const rawLimit = flagString(args.flags, 'limit');
    let limit: number | undefined;
    if (rawLimit !== undefined) {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1) fail('--limit 必须是正整数');
      limit = parsed;
    }
    const { state } = await loadModel(ctx, args);
    let plan: ChallengePlan;
    try {
      plan = buildChallengePlan(state, ref, limit === undefined ? {} : { limit });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(plan);
      return;
    }
    process.stdout.write(`${renderChallengePlan(plan, state.items[plan.itemId]?.name)}\n`);
  },

  /**
   * 反证提案：challenge-draft/v1 → 一条 record_proposal（内嵌 record_challenge）。
   * 结构 / 引用由 core 校验；领域规则复用命令层逐条预演；--dry-run 不落库。
   */
  async 'challenge propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub challenge propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取反证草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildChallengeProposalCommand>;
    try {
      built = buildChallengeProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'challenge-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          itemId: built.itemId,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 challenge propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId: built.itemId,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '反证草案可落成提案（未写入）：',
        `  事项：${built.itemId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  事项：${built.itemId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub challenge ${built.itemId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 反证投影：只读 challenge/v1，不产生事件。
   * 条件覆盖状态、计数与固定排序由 core 保证。
   */
  async challenge(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub challenge <事项> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`challenge 只支持事项：${target.name}`);
    let projection: ChallengeProjection;
    try {
      projection = buildChallenge(state, target.id);
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(projection);
      return;
    }
    process.stdout.write(`${renderChallenge(projection, target.name)}\n`);
  },

  /**
   * 记录反证尝试：只追加 challenge.recorded，不改事项 / 条件 / 证据 / 进度。
   * 存在性、条件归属、枚举、attempt / reason 与证据归属都由命令层校验；
   * --dry-run 在本地走同一命令层预演，不落库。
   */
  async 'challenge record'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub challenge record <事项> --criterion <条件> --method <方法> --outcome <结论> --attempt "..." --reason "..." [--evidence <证据>]... [--dry-run] [--json]',
      );
    }
    const criterionId = flagString(args.flags, 'criterion')?.trim();
    if (!criterionId) fail('必须给出 --criterion <验收条件 id>');
    const method = flagString(args.flags, 'method');
    if (method === undefined || !isChallengeMethod(method)) {
      fail(`--method 必须是 ${CHALLENGE_METHODS.join('|')}`);
    }
    const outcome = flagString(args.flags, 'outcome');
    if (outcome === undefined || !isChallengeOutcome(outcome)) {
      fail(`--outcome 必须是 ${CHALLENGE_OUTCOMES.join('|')}`);
    }
    const attempt = flagString(args.flags, 'attempt');
    if (attempt === undefined || attempt.trim().length === 0) {
      fail('必须给出 --attempt <尝试内容>');
    }
    const reason = flagString(args.flags, 'reason');
    if (reason === undefined || reason.trim().length === 0) fail('必须给出 --reason <原因>');
    const evidenceIds = flagList(args.lists, 'evidence');
    if (args.flags['evidence'] !== undefined && evidenceIds.length === 0) {
      fail('--evidence 需要证据 id');
    }

    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) {
      fail(`challenge record 只支持事项：${target.name}`);
    }

    const command: Command = {
      type: 'record_challenge',
      itemId: target.id,
      criterionId,
      method,
      outcome,
      attempt,
      reason,
      ...(evidenceIds.length === 0 ? {} : { evidenceIds }),
    };

    if (flagBool(args.flags, 'dry-run')) {
      const simulation = simulatePlan(
        state,
        [command],
        createSystemContext({ actor: { id: 'challenge-record', type: 'agent' } }),
      );
      if (!simulation.ok) {
        const failure = simulation.failure!;
        failDomain(new DomainError(failure.code, failure.message, failure.details));
      }
      const projection = buildChallenge(simulation.state, target.id);
      if (flagBool(args.flags, 'json')) {
        print({ ok: true, dryRun: true, revision: simulation.finalRevision, projection });
        return;
      }
      process.stdout.write(
        `反证尝试预演通过（不落库）：${target.name}（${target.id}）\n` +
          `${renderChallenge(projection, target.name)}\n` +
          `revision：${simulation.finalRevision}（未写入）\n`,
      );
      return;
    }

    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{
        type?: string;
        eventId?: string;
        payload?: Record<string, unknown>;
      }>
    ).find((entry) => entry.type === 'challenge.recorded');
    const challengeId = typeof event?.eventId === 'string' ? event.eventId : null;
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        revision: result.revision,
        challengeId,
        itemId: target.id,
        criterionId,
        method,
        outcome,
        attempt: attempt.trim(),
        reason: reason.trim(),
        evidenceIds,
      });
      return;
    }
    process.stdout.write(
      `已记录反证尝试：${criterionId} → ${outcome} · ${target.name}（${target.id}） · revision ${result.revision}\n` +
        `挑战：${challengeId ?? '（未知）'} · 方法：${method}\n` +
        `尝试：${attempt.trim()}\n` +
        `理由：${reason.trim()}\n` +
        `提示：只追加事件，不改变事项 / 条件 / 证据 / 进度，也不作为门禁；用 rdhub challenge ${ref} 读回。\n`,
    );
  },

  /**
   * 验证台账：只读 verification/v1，不产生事件。
   * 主张基线、尝试绑定、状态与固定 hints 由 core 保证。
   */
  async verify(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub verify <事项> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`verify 只支持事项：${target.name}`);
    let projection: VerificationProjection;
    try {
      projection = buildVerification(state, target.id);
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(projection);
      return;
    }
    process.stdout.write(`${renderVerification(projection, target.name)}\n`);
  },

  /**
   * 记录验证尝试：只追加 verification.recorded，不改事项 / 条件 / 证据 / 进度。
   * 存在性、review 状态、条件归属、枚举、attempt / reason 与证据归属都由命令层校验；
   * --dry-run 在本地走同一命令层预演，不落库。
   */
  async 'verify record'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub verify record <事项> --criterion <条件> --method <方法> --outcome <结论> --attempt "..." --reason "..." [--evidence <证据>]... [--dry-run] [--json]',
      );
    }
    const criterionId = flagString(args.flags, 'criterion')?.trim();
    if (!criterionId) fail('必须给出 --criterion <验收条件 id>');
    const method = flagString(args.flags, 'method');
    if (method === undefined || !isVerificationMethod(method)) {
      fail(`--method 必须是 ${VERIFICATION_METHODS.join('|')}`);
    }
    const outcome = flagString(args.flags, 'outcome');
    if (outcome === undefined || !isVerificationOutcome(outcome)) {
      fail(`--outcome 必须是 ${VERIFICATION_OUTCOMES.join('|')}`);
    }
    const attempt = flagString(args.flags, 'attempt');
    if (attempt === undefined || attempt.trim().length === 0) {
      fail('必须给出 --attempt <尝试内容>');
    }
    const reason = flagString(args.flags, 'reason');
    if (reason === undefined || reason.trim().length === 0) fail('必须给出 --reason <原因>');
    const evidenceIds = flagList(args.lists, 'evidence');
    if (args.flags['evidence'] !== undefined && evidenceIds.length === 0) {
      fail('--evidence 需要证据 id');
    }

    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) {
      fail(`verify record 只支持事项：${target.name}`);
    }

    const command: Command = {
      type: 'record_verification',
      itemId: target.id,
      criterionId,
      method,
      outcome,
      attempt,
      reason,
      ...(evidenceIds.length === 0 ? {} : { evidenceIds }),
    };

    if (flagBool(args.flags, 'dry-run')) {
      const simulation = simulatePlan(
        state,
        [command],
        createSystemContext({ actor: { id: 'verify-record', type: 'agent' } }),
      );
      if (!simulation.ok) {
        const failure = simulation.failure!;
        failDomain(new DomainError(failure.code, failure.message, failure.details));
      }
      const projection = buildVerification(simulation.state, target.id);
      if (flagBool(args.flags, 'json')) {
        print({ ok: true, dryRun: true, revision: simulation.finalRevision, projection });
        return;
      }
      process.stdout.write(
        `验证尝试预演通过（不落库）：${target.name}（${target.id}）\n` +
          `${renderVerification(projection, target.name)}\n` +
          `revision：${simulation.finalRevision}（未写入）\n`,
      );
      return;
    }

    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; eventId?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'verification.recorded');
    const verificationId = typeof event?.eventId === 'string' ? event.eventId : null;
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        revision: result.revision,
        verificationId,
        itemId: target.id,
        criterionId,
        method,
        outcome,
        attempt: attempt.trim(),
        reason: reason.trim(),
        evidenceIds,
      });
      return;
    }
    process.stdout.write(
      `已记录验证尝试：${criterionId} → ${outcome} · ${target.name}（${target.id}） · revision ${result.revision}\n` +
        `验证：${verificationId ?? '（未知）'} · 方法：${method}\n` +
        `尝试：${attempt.trim()}\n` +
        `理由：${reason.trim()}\n` +
        `提示：只追加事件，不改变事项 / 条件 / 证据 / 进度，也不作为门禁；用 rdhub verify ${ref} 读回。\n`,
    );
  },

  /**
   * 验证上下文：只读 verification-context/v1，不产生事件。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async 'verify context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub verify context <事项> [--limit N] [--json]');
    const rawLimit = flagString(args.flags, 'limit');
    let limit: number | undefined;
    if (rawLimit !== undefined) {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1) fail('--limit 必须是正整数');
      limit = parsed;
    }
    const { state } = await loadModel(ctx, args);
    let context: VerificationContext;
    try {
      context = buildVerificationContext(state, ref, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderVerificationContext(context)}\n`);
  },

  /**
   * 导出可填写的验证草案骨架：只读，默认 stdout，--out 写文件。
   * 每个条件一条占位操作；空事项得到空 operations，需先补条件。
   */
  async 'verify draft'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub verify draft <事项> [--out <文件>]');
    const { state } = await loadModel(ctx, args);
    let draft: VerificationDraft;
    try {
      const context = buildVerificationContext(state, ref, {
        generatedAt: state.project.updatedAt,
      });
      draft = buildVerificationDraft(context);
    } catch (error) {
      return failDomain(error);
    }
    const text = `${JSON.stringify(draft, null, 2)}\n`;
    const out = flagString(args.flags, 'out');
    if (out !== undefined) {
      writeFileSync(out, text, 'utf8');
      process.stdout.write(
        `验证草案已导出：${out}（事项 ${draft.item}，操作 ${draft.operations.length} 条）\n`,
      );
      return;
    }
    process.stdout.write(text);
  },

  /**
   * 验证提案：verification-draft/v1 → 一条 record_proposal（内嵌 record_verification）。
   * 先结构 / 引用校验，再逐条命令层预演；--dry-run 不落库，绝不批准或应用。
   */
  async 'verify propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub verify propose --from <文件> [--dry-run] [--json]');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取验证草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');

    let draft: VerificationDraft;
    let itemId: string;
    try {
      draft = parseVerificationDraft(parsed);
      itemId = assertVerificationDraft(state, draft);
    } catch (error) {
      return failDomain(error);
    }

    const commands = verificationDraftCommands(itemId, draft);
    const context = createSystemContext({ actor: { id: 'verify-propose', type: 'agent' } });
    // 逐条预演：任何一条失败都在写提案前结束，不落半成品。
    let previewState = state;
    for (let index = 0; index < commands.length; index += 1) {
      const command = commands[index]!;
      const simulation = simulatePlan(previewState, [command], context);
      if (!simulation.ok) {
        const failure = simulation.failure!;
        return failDomain(
          new DomainError(
            failure.code,
            `第 ${index + 1} 条 ${failure.type} 预演失败：${failure.message}`,
            failure.details,
          ),
        );
      }
      previewState = simulation.state;
    }

    const proposalId = (draft.proposalId ?? `proposal:${randomUUID()}`).trim();
    const planId = draft.planId ?? proposalId;
    const baselineRevision = draft.baseRevision ?? state.project.revision;
    let built: ReturnType<typeof buildRecordProposalCommand>;
    try {
      built = buildRecordProposalCommand(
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
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          itemId,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 verify propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      itemId,
      commands: commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '验证草案可落成提案（未写入）：',
        `  事项：${itemId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${commands.length} 条 record_verification  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案；批准与应用仍由人完成。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  事项：${itemId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${commands.length} 条 record_verification  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub verify ${itemId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 假设审查：只追加 assumption.reviewed，不改假设文本或任何实体字段。
   * 假设存在性 / 未撤回 / kind / status / 理由长度都由命令层校验。
   */
  async 'assumption review'(ctx, args) {
    const conclusionId = args.positionals[0]?.trim();
    if (!conclusionId) {
      fail(
        '用法：rdhub assumption review <假设 id> --status confirmed|refuted --reason <原因> [--evidence <uri>]',
      );
    }
    const status = flagString(args.flags, 'status');
    if (status !== 'confirmed' && status !== 'refuted') {
      fail('--status 必须是 confirmed|refuted');
    }
    const reason = flagString(args.flags, 'reason');
    if (reason === undefined) fail('必须给出 --reason <原因>');
    const evidence = flagString(args.flags, 'evidence');
    if (args.flags['evidence'] !== undefined && evidence === undefined) {
      fail('--evidence 需要证据地址');
    }
    const { project } = await loadModel(ctx, args);
    const result = await sendCommand(ctx, project.id, {
      type: 'record_assumption_review',
      conclusionId,
      status,
      reason,
      ...(evidence === undefined ? {} : { evidence }),
    });
    print({ ok: true, conclusionId, status, revision: result.revision });
  },

  /**
   * 工作回合：把「一次工作」从现有事实里拼出来。
   * 只读投影：契约复用 brief，--since 复用同一事件范围 / 聚合规则；
   * generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致。
   */
  async work(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub work <事项> [--since <revision>] [--json]');
    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    const sinceRevision = parseSinceRevision(state, args);
    // Q&A 是版本维度的事实；T1 只支持事项，版本目标交给核心显式拒绝。
    const versionId =
      state.items[target.id] === undefined ? null : containingVersionId(state, target.id);
    const versionQa =
      versionId === null ? [] : await ctx.client.listVersionQa(project.id, versionId);
    const episode = buildWorkEpisode(state, target.id, {
      generatedAt: state.project.updatedAt,
      versionQa,
      ...(sinceRevision === undefined ? {} : { sinceRevision }),
    });
    // 回合契约是同一事件流上的只读投影：与 episode 一起输出，不另存一份。
    const workContract = buildWorkContract(state, target.id);
    if (flagBool(args.flags, 'json')) {
      print({ ...episode, workContract });
      return;
    }
    process.stdout.write(`${renderWorkEpisode(episode, workContract)}\n`);
  },

  /**
   * 记录回合契约：只追加一条 work.contract_recorded，不改事项 / 条件 / 状态。
   * --dry-run 在本地走同一命令层校验并展示预演后的契约，不落库。
   */
  async 'work contract'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub work contract <事项> --criterion <id>... --intent <文本> --stop <文本>... [--assumption <文本>...] --reason <原因> [--dry-run] [--json]',
      );
    }
    const criteriaIds = flagList(args.lists, 'criterion');
    if (args.flags['criterion'] !== undefined && criteriaIds.length === 0) {
      fail('--criterion 需要验收条件 id');
    }
    if (criteriaIds.length === 0) {
      fail('至少给出一个 --criterion <验收条件 id>（可从 work <事项> 的条件里复制）');
    }
    const intent = flagString(args.flags, 'intent');
    if (intent === undefined || intent.trim().length === 0) fail('必须给出 --intent <文本>');
    const stopConditions = flagList(args.lists, 'stop');
    if (args.flags['stop'] !== undefined && stopConditions.length === 0) {
      fail('--stop 需要停止条件文本');
    }
    if (stopConditions.length === 0) fail('至少给出一个 --stop <停止条件>');
    const assumptions = flagList(args.lists, 'assumption');
    if (args.flags['assumption'] !== undefined && assumptions.length === 0) {
      fail('--assumption 需要假设文本');
    }
    const reason = flagString(args.flags, 'reason');
    if (reason === undefined || reason.trim().length === 0) fail('必须给出 --reason <原因>');

    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`work contract 只支持事项：${target.name}`);

    const command: Command = {
      type: 'record_work_contract',
      itemId: target.id,
      criteriaIds,
      intent,
      stopConditions,
      ...(assumptions.length === 0 ? {} : { assumptions }),
      reason,
    };

    if (flagBool(args.flags, 'dry-run')) {
      const simulation = simulatePlan(
        state,
        [command],
        createSystemContext({ actor: { id: 'work-contract', type: 'agent' } }),
      );
      if (!simulation.ok) {
        const failure = simulation.failure!;
        fail(`回合契约预演失败：${failure.code} ${failure.message}`);
      }
      const contract = buildWorkContract(simulation.state, target.id);
      if (flagBool(args.flags, 'json')) {
        print({ ok: true, dryRun: true, revision: simulation.finalRevision, contract });
        return;
      }
      process.stdout.write(
        `回合契约预演通过（不落库）：${target.name}（${target.id}）\n` +
          `${renderWorkContract(contract).join('\n')}\n` +
          `revision：${simulation.finalRevision}（未写入）\n`,
      );
      return;
    }

    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'work.contract_recorded');
    const contractId =
      typeof event?.payload?.['contractId'] === 'string' ? event.payload['contractId'] : null;
    if (flagBool(args.flags, 'json')) {
      print({ ok: true, revision: result.revision, contractId });
      return;
    }
    process.stdout.write(
      `已记录回合契约：${target.name}（${target.id}） · revision ${result.revision}\n` +
        `契约：${contractId ?? '（未知）'} · 条件 ${criteriaIds.length} 条 · 停止条件 ${stopConditions.length} 条 · 假设 ${assumptions.length} 条\n` +
        `提示：契约只是记录，不阻断流程；用 rdhub work ${target.name} 读回。\n`,
    );
  },

  /**
   * 确认当前契约偏差：只追加一条 work.deviation_acknowledged，不改事项或状态。
   * 命令层负责校验契约、code + entity 命中与原因长度；同一偏差重复确认保留历史，最新生效。
   */
  async 'work ack'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub work ack <事项> --code <code> --entity <id> --reason <原因> [--json]',
      );
    }
    const code = flagString(args.flags, 'code');
    if (code === undefined || !(WORK_RECONCILE_CODES as readonly string[]).includes(code)) {
      fail(`--code 必须是当前契约偏差 code：${WORK_RECONCILE_CODES.join('|')}`);
    }
    const entityId = flagString(args.flags, 'entity');
    if (entityId === undefined || entityId.trim().length === 0) {
      fail('必须给出 --entity <偏差来源实体 id>');
    }
    const reason = flagString(args.flags, 'reason');
    if (reason === undefined || reason.trim().length === 0) fail('必须给出 --reason <原因>');

    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`work ack 只支持事项：${target.name}`);

    const command: Command = {
      type: 'acknowledge_work_deviation',
      itemId: target.id,
      code: code as WorkReconcileCode,
      entityId,
      reason,
    };
    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'work.deviation_acknowledged');
    const payload = event?.payload ?? {};
    const ackId = typeof payload['ackId'] === 'string' ? payload['ackId'] : null;
    const contractId =
      typeof payload['contractId'] === 'string' ? payload['contractId'] : null;
    const storedEntityId =
      typeof payload['entityId'] === 'string' ? payload['entityId'] : entityId.trim();
    const storedReason = typeof payload['reason'] === 'string' ? payload['reason'] : reason.trim();

    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        revision: result.revision,
        ackId,
        contractId,
        code,
        entityId: storedEntityId,
        itemId: target.id,
      });
      return;
    }
    process.stdout.write(
      `已确认偏差：${code}@${storedEntityId} · ${target.name}（${target.id}） · revision ${result.revision}\n` +
        `确认：${ackId ?? '（未知）'} · 契约：${contractId ?? '（未知）'}\n` +
        `理由：${storedReason}\n` +
        `提示：确认只记录决定事实，不改变事项 / 条件 / 证据 / 状态；用 rdhub work ${target.name} 读回。\n`,
    );
  },

  /**
   * 认领租约：只追加 work.claimed，不改事项字段或状态。
   * 已有有效租约时由命令层返回 WORK_LEASED，并列出持有人 / 会话 / 过期时间。
   */
  async 'work claim'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub work claim <事项> [--ttl <分钟>] [--session <标签>] --reason <原因> [--json]',
      );
    }
    const rawTtl = flagString(args.flags, 'ttl');
    let ttlMinutes: number | undefined;
    if (rawTtl !== undefined) {
      const parsed = Number(rawTtl);
      if (!Number.isInteger(parsed)) fail('--ttl 必须是 5–1440 分钟的整数');
      ttlMinutes = parsed;
    }
    const session = flagString(args.flags, 'session');
    const reason = flagString(args.flags, 'reason');
    if (reason === undefined || reason.trim().length === 0) fail('必须给出 --reason <原因>');

    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`work claim 只支持事项：${target.name}`);

    const command: Command = {
      type: 'claim_work',
      nodeId: target.id,
      ...(ttlMinutes === undefined ? {} : { ttlMinutes }),
      ...(session === undefined ? {} : { session }),
      reason,
    };
    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'work.claimed');
    const payload = event?.payload ?? {};
    const leaseId = typeof payload['leaseId'] === 'string' ? payload['leaseId'] : null;
    const storedSession =
      typeof payload['session'] === 'string' ? payload['session'] : (session ?? null);
    const expiresAt =
      typeof payload['expiresAt'] === 'string' ? payload['expiresAt'] : null;
    const baseRevision =
      typeof payload['baseRevision'] === 'number' ? payload['baseRevision'] : null;

    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        revision: result.revision,
        leaseId,
        nodeId: target.id,
        session: storedSession,
        expiresAt,
        baseRevision,
      });
      return;
    }
    process.stdout.write(
      `已认领租约：${target.name}（${target.id}） · revision ${result.revision}\n` +
        `租约：${leaseId ?? '（未知）'} · 会话：${storedSession ?? '（未知）'} · 过期：${expiresAt ?? '（未知）'} · 基线：revision ${baseRevision ?? '未知'}\n` +
        `提示：租约只是事实，不阻断流程；用 rdhub work leases 读回。\n`,
    );
  },

  /**
   * 交还租约：只追加 work.lease_released，不改事项或任何实体字段。
   * Agent 只能交还自己的租约；人可以 --force 强制交还。
   */
  async 'work release'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail('用法：rdhub work release <事项> [--force] --reason <原因> [--json]');
    }
    const reason = flagString(args.flags, 'reason');
    if (reason === undefined || reason.trim().length === 0) fail('必须给出 --reason <原因>');

    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`work release 只支持事项：${target.name}`);

    const command: Command = {
      type: 'release_work',
      nodeId: target.id,
      ...(flagBool(args.flags, 'force') ? { force: true } : {}),
      reason,
    };
    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'work.lease_released');
    const payload = event?.payload ?? {};
    const leaseId = typeof payload['leaseId'] === 'string' ? payload['leaseId'] : null;
    const forced = payload['forced'] === true;

    if (flagBool(args.flags, 'json')) {
      print({ ok: true, revision: result.revision, leaseId, nodeId: target.id, forced });
      return;
    }
    process.stdout.write(
      `已交还租约：${target.name}（${target.id}） · revision ${result.revision}\n` +
        `租约：${leaseId ?? '（未知）'}${forced ? '（人强制交还）' : ''}\n` +
        `提示：交还只追加事实；用 rdhub work leases 读回。\n`,
    );
  },

  /**
   * 租约台账：只读投影 work-lease/v1，按注入的当前时间判断过期。
   * 不清理、不续租、不阻断任何命令。
   */
  async 'work leases'(ctx, args) {
    const itemRef = flagString(args.flags, 'item');
    const { state, model } = await loadModel(ctx, args);
    let itemId: string | undefined;
    if (itemRef !== undefined) {
      const target = resolveNode(model, itemRef);
      if (state.items[target.id] === undefined) {
        fail(`work leases --item 只支持事项：${target.name}`);
      }
      itemId = target.id;
    }

    let projection: WorkLeaseProjection;
    try {
      projection = projectWorkLeases(
        state,
        new Date().toISOString(),
        itemId === undefined ? {} : { itemId },
      );
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(projection);
      return;
    }
    process.stdout.write(`${renderWorkLeases(projection, state).join('\n')}\n`);
  },

  /**
   * 作业单：只读投影 assignment/v1，复用 brief / work / verify / capture。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定；不产生事件。
   */
  async 'work assign'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub work assign <事项> [--limit N] [--json]');
    const rawLimit = flagString(args.flags, 'limit');
    let limit: number | undefined;
    if (rawLimit !== undefined) {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1) fail('--limit 必须是正整数');
      limit = parsed;
    }
    const { state } = await loadModel(ctx, args);
    let assignment: WorkAssignment;
    try {
      assignment = buildWorkAssignment(state, ref, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(assignment);
      return;
    }
    process.stdout.write(`${renderWorkAssignment(assignment)}\n`);
  },

  /**
   * 提交作业结果：submission/v1 → 一条 record_proposal（内嵌既有命令）。
   * 先结构 / 引用校验，再由 buildRecordProposalCommand 逐条预演；
   * --dry-run 不落库，绝不批准或应用。
   */
  async 'work submit'(ctx, args) {
    const ref = args.positionals[0];
    const file = flagString(args.flags, 'from');
    if (!ref || file === undefined) {
      fail('用法：rdhub work submit <事项> --from <文件> [--dry-run] [--json]');
    }
    let submission: unknown;
    try {
      submission = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取提交文件：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let compiled: ReturnType<typeof compileWorkSubmission>;
    try {
      // 同一 state 上重建作业单并随提交校验：槽位 / 基线 / 上限都按作业单口径。
      const assignment = buildWorkAssignment(state, ref, {
        generatedAt: state.project.updatedAt,
      });
      compiled = compileWorkSubmission(
        state,
        { submission, item: ref, proposalId: `proposal:${randomUUID()}`, assignment },
        createSystemContext({ actor: { id: 'work-submit', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!compiled.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: compiled.proposalId,
          planId: compiled.planId,
          baselineRevision: compiled.baselineRevision,
          blocking: compiled.blocking,
          warning: compiled.warning,
          findings: compiled.findings,
        });
      } else {
        const lines = [
          `提交未记录：${compiled.blocking} 个 blocking / ${compiled.warning} 个 warning`,
        ];
        for (const finding of compiled.findings) {
          const where =
            finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 work submit；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: compiled.proposalId,
      planId: compiled.planId,
      baselineRevision: compiled.baselineRevision,
      commands: compiled.commands.length,
      check: { blocking: compiled.blocking, warning: compiled.warning },
      diff: compiled.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '提交可落成提案（未写入）：',
        `  提案：${compiled.proposalId}（变更集 ${compiled.planId}）`,
        `  基线 revision：${compiled.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${compiled.commands.length} 条  blocking ${compiled.blocking} / warning ${compiled.warning}`,
        `  diff：+${compiled.diff.added} ~${compiled.diff.updated} -${compiled.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [compiled.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${compiled.proposalId}`,
      `  变更集：${compiled.planId}`,
      `  基线 revision：${compiled.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${compiled.commands.length} 条  blocking ${compiled.blocking} / warning ${compiled.warning}`,
      `  diff：+${compiled.diff.added} ~${compiled.diff.updated} -${compiled.diff.removed}`,
      `  批准：rdhub plan approve ${compiled.proposalId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 工作线程：一个事项的全部回合 + 当前未决，复用核心 thread/v1。
   * generatedAt 注入 project.updatedAt，保证同一 revision 连续执行输出完全一致。
   */
  async thread(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub thread <事项> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    let thread: WorkThread;
    try {
      thread = buildWorkThread(state, target.id, {
        generatedAt: state.project.updatedAt,
      });
    } catch (error) {
      if (error instanceof DomainError) {
        throw new HubError(error.code, error.message, 1, error.details);
      }
      throw error;
    }
    if (flagBool(args.flags, 'json')) {
      print(thread);
      return;
    }
    process.stdout.write(`${renderThread(thread)}\n`);
  },

  /**
   * 回合开局：一条命令进入一轮，可同时记录契约。
   *
   * 无开放回合时落 round.opened；带 --criterion / --stop / --assumption 时
   * 同批原子追加一条 record_work_contract（先开回合，再记契约），然后重新读取并输出回合包。
   * 已有开放回合时不写事件，直接输出同一个包（意图不同只提示）。
   * 契约是事项级最新事实，不属于某个回合：已有开放回合时再带契约参数由 core 明确拒绝。
   * 领域判断全部在 core 的 roundStart，CLI 只做参数校验与接线。
   */
  async 'round start'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub round start <事项> --intent <文本> --reason <原因> [--criterion <条件 id>...] [--stop <文本>...] [--assumption <文本>...] [--json]',
      );
    }
    const intent = flagString(args.flags, 'intent')?.trim();
    const reason = flagString(args.flags, 'reason')?.trim();
    const criteriaIds = flagList(args.lists, 'criterion');
    if (args.flags['criterion'] !== undefined && criteriaIds.length === 0) {
      fail('--criterion 需要验收条件 id');
    }
    const stopConditions = flagList(args.lists, 'stop');
    if (args.flags['stop'] !== undefined && stopConditions.length === 0) {
      fail('--stop 需要停止条件文本');
    }
    const assumptions = flagList(args.lists, 'assumption');
    if (args.flags['assumption'] !== undefined && assumptions.length === 0) {
      fail('--assumption 需要假设文本');
    }
    const contractRequested =
      args.flags['criterion'] !== undefined ||
      args.flags['stop'] !== undefined ||
      args.flags['assumption'] !== undefined;
    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`round start 只支持事项：${target.name}`);

    const now = new Date().toISOString();
    const startInput = {
      item: target.id,
      intent,
      reason,
      now,
      ...(contractRequested ? { criteriaIds, stopConditions, assumptions } : {}),
    };
    let started: RoundStart;
    try {
      started = roundStart(state, startInput);
    } catch (error) {
      return failDomain(error);
    }

    // 有命令时才落库：单条走单命令端点（与 T1 一致），带契约时两条同批原子写入。
    if (started.commands.length > 0) {
      if (started.commands.length === 1) {
        await sendCommand(ctx, project.id, started.commands[0]!);
      } else {
        await ctx.client.commandBatch(project.id, {
          commands: started.commands,
          expectedRevision: state.project.revision,
        });
      }
      const reread = await loadModel(ctx, args);
      try {
        // 回合 id 由命令层生成，落库后重新读取；契约已写入，这里不再重复提交参数。
        started = roundStart(reread.state, { item: target.id, intent, reason, now });
      } catch (error) {
        return failDomain(error);
      }
    }

    if (flagBool(args.flags, 'json')) {
      print(started);
      return;
    }
    process.stdout.write(`${renderRoundStart(started)}\n`);
  },

  /**
   * 回合上下文：只读 round/v1，不产生事件。
   * 回合、租约、契约、作业单与收尾上下文全部由 core 组合，CLI 只注入当前时间用于租约过期判断。
   */
  async 'round show'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub round show <事项> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`round 只支持事项：${target.name}`);
    let projection: RoundProjection;
    try {
      projection = buildRound(state, target.id, { now: new Date().toISOString() });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(projection);
      return;
    }
    process.stdout.write(`${renderRound(projection)}\n`);
  },

  /**
   * 开启回合：只追加 round.opened，不改事项状态 / 条件 / 证据 / 进度。
   * 重复 open 由命令层明确拒绝（DUPLICATE）。
   */
  async 'round open'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail('用法：rdhub round open <事项> --intent <文本> --reason <原因> [--json]');
    }
    const intent = flagString(args.flags, 'intent')?.trim();
    if (!intent) fail('必须给出 --intent <文本>');
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason) fail('必须给出 --reason <原因>');
    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`round open 只支持事项：${target.name}`);
    const command: Command = { type: 'open_round', itemId: target.id, intent, reason };
    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'round.opened');
    const roundId =
      typeof event?.payload?.['roundId'] === 'string' ? event.payload['roundId'] : null;
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        revision: result.revision,
        roundId,
        itemId: target.id,
        intent,
        reason,
      });
      return;
    }
    process.stdout.write(
      `已开启回合：${roundId ?? '（未知）'} · ${target.name}（${target.id}） · revision ${result.revision}\n` +
        `意图：${intent}\n` +
        `原因：${reason}\n` +
        `提示：只追加 round.opened，不改变事项状态 / 条件 / 证据 / 进度；用 rdhub round show ${ref} 读回。\n`,
    );
  },

  /**
   * 结束回合：只追加 round.closed，窗口由 roundId 配对固定。
   * 没有开放回合时由命令层拒绝（INVALID_TRANSITION）。
   */
  async 'round close'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail('用法：rdhub round close <事项> --summary <文本> --reason <原因> [--json]');
    }
    const summary = flagString(args.flags, 'summary')?.trim();
    if (!summary) fail('必须给出 --summary <文本>');
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason) fail('必须给出 --reason <原因>');
    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`round close 只支持事项：${target.name}`);
    const command: Command = { type: 'close_round', itemId: target.id, summary, reason };
    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'round.closed');
    const roundId =
      typeof event?.payload?.['roundId'] === 'string' ? event.payload['roundId'] : null;
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        revision: result.revision,
        roundId,
        itemId: target.id,
        summary,
        reason,
      });
      return;
    }
    process.stdout.write(
      `已结束回合：${roundId ?? '（未知）'} · ${target.name}（${target.id}） · revision ${result.revision}\n` +
        `摘要：${summary}\n` +
        `原因：${reason}\n` +
        `提示：只追加 round.closed，不改变事项状态 / 条件 / 证据 / 进度；用 rdhub round show ${ref} 读回。\n`,
    );
  },

  /**
   * 回合收口：submission/v1 + close_round → 一条 record_proposal。
   *
   * 提交解析 / 槽位 / 基线 / 归属与提交命令编译全部在 core 的
   * roundFinishProposalCommand；CLI 只读文件、接线与展示。
   * --dry-run 不落库，绝不批准或应用；批准并应用后提交事实与 round.closed 同时出现。
   */
  async 'round finish'(ctx, args) {
    const ref = args.positionals[0];
    const file = flagString(args.flags, 'from');
    if (!ref || file === undefined) {
      fail(
        '用法：rdhub round finish <事项> --from <文件> --summary <文本> [--reason <原因>] [--dry-run] [--json]',
      );
    }
    const summary = flagString(args.flags, 'summary')?.trim();
    if (!summary) fail('必须给出 --summary <文本>');
    const reason = flagString(args.flags, 'reason')?.trim();
    let submission: unknown;
    try {
      submission = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取提交文件：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof roundFinishProposalCommand>;
    try {
      built = roundFinishProposalCommand(
        state,
        {
          item: ref,
          submission,
          summary,
          ...(reason === undefined ? {} : { reason }),
        },
        createSystemContext({ actor: { id: 'round-finish', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `回合收口未成案：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 round finish；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const resultSummary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      roundId: built.roundId,
      baselineRevision: built.baselineRevision,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...resultSummary, revision: null });
        return;
      }
      const lines = [
        '回合收口可落成提案（未写入）：',
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  回合：${built.roundId}`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commands.length} 条（含末尾 close_round）  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案；批准并应用后才关闭回合。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...resultSummary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `回合收口提案已记录：${built.proposalId}`,
      `  变更集：${built.planId}`,
      `  回合：${built.roundId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commands.length} 条（含末尾 close_round）  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}（应用后提交事实与 round.closed 同时出现）`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 收工上下文：只读投影，复用 core capture-context/v1。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定；不产生事件。
   */
  async capture(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub capture <事项> [--since <revision>] [--json]');
    const { state } = await loadModel(ctx, args);
    const sinceRevision = parseSinceRevision(state, args);
    let context: CaptureContext;
    try {
      context = buildCaptureContext(state, ref, {
        generatedAt: state.project.updatedAt,
        ...(sinceRevision === undefined ? {} : { sinceRevision }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderCaptureContext(context)}\n`);
  },

  /**
   * 收工提案：capture-draft/v1 → 一条 record_proposal。
   * 五节只编译白名单命令；--dry-run 不落库，批准与应用仍由 plan 完成。
   */
  async 'capture propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub capture propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取收工草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildCaptureProposalCommand>;
    try {
      built = buildCaptureProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'capture-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 capture propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '收工草案可落成提案（未写入）：',
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commands.length} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 回合裁决：把「接受 / 打回 / 改向」组合成已有命令。
   * 先在本地 simulatePlan 校验门禁与 planId，再走批量接口（dry-run 不落库）。
   * planId 固定为 work:<itemId>:<revision>：同一回合重复应用会被拒绝。
   */
  async 'work close'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub work close <事项> --verdict accept|rework|redirect --reason <原因> [--goal <新目标>] [--handoff] [--dry-run] [--json]',
      );
    }
    const verdict = flagString(args.flags, 'verdict');
    if (verdict !== 'accept' && verdict !== 'rework' && verdict !== 'redirect') {
      fail('--verdict 必须是 accept|rework|redirect');
    }
    const reason = flagString(args.flags, 'reason');
    if (reason === undefined || reason.trim().length === 0) fail('--reason 不能为空');
    const goal = flagString(args.flags, 'goal');
    if (verdict === 'redirect' && (goal === undefined || goal.trim().length === 0)) {
      fail('--verdict redirect 需要 --goal <新目标>');
    }

    const { project, state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    if (state.items[target.id] === undefined) fail(`work close 只支持事项：${target.name}`);

    let commands: Command[];
    try {
      commands = draftWorkVerdictPlan(state, target.id, {
        verdict,
        reason,
        ...(goal === undefined ? {} : { goal }),
      });
    } catch (error) {
      if (error instanceof DomainError) {
        // 契约偏差是 accept 门禁：保留原错误码与结构化偏差，CLI 错误里直接指向 work 对账。
        if (error.code === 'WORK_CONTRACT_DEVIATION') failDomain(error);
        fail(error.message);
      }
      throw error;
    }

    const roundRevision = state.project.revision;
    const planId = `work:${target.id}:${roundRevision}`;
    const verdictContext = () =>
      createSystemContext({
        actor: { id: 'work-close', type: 'agent' },
        plan: { id: planId, reason },
      });

    let simulation: ReturnType<typeof simulatePlan>;
    try {
      simulation = simulatePlan(state, commands, verdictContext());
    } catch (error) {
      if (error instanceof DomainError) fail(error.message);
      throw error;
    }
    if (!simulation.ok) {
      const failure = simulation.failure!;
      fail(
        `裁决预演失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`,
      );
    }

    // 回流建议基于裁决后的状态生成；planId 仍用回合起始 revision，与 work 变更集配对。
    const withHandoff = flagBool(args.flags, 'handoff');
    let handoff: ReturnType<typeof draftMissionHandoff> | null = null;
    if (withHandoff) {
      try {
        handoff = draftMissionHandoff(
          simulation.state,
          target.id,
          { verdict, reason, ...(goal === undefined ? {} : { goal }) },
          { revision: roundRevision },
        );
      } catch (error) {
        if (error instanceof DomainError) fail(error.message);
        throw error;
      }

      if (handoff.commands.length > 0) {
        const handoffContext = () =>
          createSystemContext({
            actor: { id: 'work-handoff', type: 'agent' },
            plan: { id: handoff!.planId, reason: `回流：${reason}` },
          });
        const findings = checkPlan(simulation.state, handoff.commands, handoffContext(), {
          target: target.id,
          expectedRevision: simulation.state.project.revision,
        });
        const blocking = findings.filter((finding) => finding.severity === 'blocking');
        if (blocking.length > 0) {
          fail(
            `回流建议未通过 plan check：${blocking
              .map((finding) => `${finding.code} ${finding.message}`)
              .join('；')}`,
          );
        }
      }
    }

    const dryRun = flagBool(args.flags, 'dry-run');
    const request = {
      commands,
      expectedRevision: state.project.revision,
      dryRun,
      planId,
      reason,
    };
    const result = await ctx.client.commandBatch(project.id, request);

    // 回流是独立变更集：只有显式 --handoff 且非 dry-run 才应用，重复 planId 由批量接口拒绝。
    let handoffResult: Awaited<ReturnType<typeof ctx.client.commandBatch>> | null = null;
    if (handoff !== null && handoff.commands.length > 0 && !dryRun) {
      const handoffRequest = {
        commands: handoff.commands,
        expectedRevision: result.revision,
        dryRun: false,
        planId: handoff.planId,
        reason: `回流：${reason}`,
      };
      handoffResult = await ctx.client.commandBatch(project.id, handoffRequest);
    }

    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        dryRun: result.dryRun,
        verdict,
        item: { id: target.id, name: target.name },
        plan: { id: planId, reason },
        commands: result.commands,
        startRevision: result.startRevision,
        revision: result.revision,
        revisionDelta: result.revisionDelta,
        ...(result.diff === undefined ? {} : { diff: result.diff }),
        ...(handoff === null
          ? {}
          : {
              handoff: {
                planId: handoff.planId,
                revision: handoff.revision,
                empty: handoff.commands.length === 0,
                applied: handoffResult !== null,
                commands: handoff.commands,
                ...(handoffResult === null
                  ? {}
                  : {
                      result: {
                        startRevision: handoffResult.startRevision,
                        revision: handoffResult.revision,
                        revisionDelta: handoffResult.revisionDelta,
                        commands: handoffResult.commands,
                      },
                    }),
              },
            }),
      });
      return;
    }

    const lines = [
      result.dryRun
        ? `预演：work close ${verdict}（${commands.length} 条命令，未落库）`
        : `已裁决：work close ${verdict}（${commands.length} 条命令）`,
      `事项：${target.name}（${target.id}）`,
      `变更集：${planId}（${reason}）`,
    ];
    for (const step of result.commands) {
      const events = step.events.map((event) => event.type).join('、') || '无事件';
      lines.push(`  ${step.index + 1}. ${step.type} → revision ${step.revision}，${events}`);
    }
    if (result.dryRun && result.diff) {
      lines.push(...renderPlanDiff(result.diff, false));
    }
    if (handoff !== null) {
      if (handoff.commands.length === 0) {
        lines.push('回流建议：无（空）');
      } else {
        lines.push(
          `${handoffResult === null ? '回流建议（未应用）' : '回流建议（已应用）'}：${handoff.planId}`,
        );
        for (let index = 0; index < handoff.commands.length; index += 1) {
          lines.push(`  ${index + 1}. ${handoff.commands[index]!.type}`);
        }
        for (const step of handoffResult?.commands ?? []) {
          const events = step.events.map((event) => event.type).join('、') || '无事件';
          lines.push(`  ${step.index + 1}. ${step.type} → revision ${step.revision}，${events}`);
        }
      }
    }
    const finalRevision = handoffResult?.revision ?? result.revision;
    lines.push(
      `最终 revision：${finalRevision}（起始 ${result.startRevision}，+${finalRevision - result.startRevision}）`,
    );
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * AI 的「下一步」入口：直接给出可执行事项与被阻塞事项，不让 AI 自己从树里猜。
   * ready 由领域层计算（已排除系统、容器、草稿、暂停、终态和阻塞节点）。
   */
  async next(ctx, args) {
    const { project, model, state } = await loadModel(ctx, args);
    const versionRef = flagString(args.flags, 'version');
    const versionId = versionRef ? resolveNode(model, versionRef).id : null;
    if (versionId && !state.versions[versionId]) fail('--version 必须指向版本');
    const limit = flagNumber(args.flags, 'limit') ?? 10;
    type Flat = ItemReadModel & { path: string; priority: number };
    const flat: Flat[] = [];
    const walk = (node: ItemReadModel, parent: string) => {
      const path = parent ? `${parent}/${node.name}` : node.name;
      const raw = String(node.metadata['priority'] ?? '');
      const priority = /^P[0-3]$/.test(raw) ? Number(raw[1]) : 9;
      flat.push({ ...node, path, priority });
      node.children.forEach((child) => walk(child, path));
    };
    walk(model, '');
    const names = new Map(flat.map((node) => [node.id, node.name]));

    const active = flat.filter(
      (node) =>
        !['completed', 'cancelled', 'draft', 'paused'].includes(node.status) &&
        node.type !== 'defect_group' &&
        isItemActive(state, node.id) &&
        (!versionId || state.itemParents.some((link) => link.itemId === node.id && link.parentId === versionId)),
    );
    const order = (a: Flat, b: Flat) =>
      a.priority - b.priority ||
      (a.plannedEnd ?? '9999').localeCompare(b.plannedEnd ?? '9999') ||
      a.name.localeCompare(b.name);
    const ready = active.filter((node) => node.ready).sort(order);
    const blocked = active
      .filter((node) => !node.ready && node.blockedBy.length > 0)
      .sort(order);

    const brief = (node: Flat) => ({
      id: node.id,
      name: node.name,
      path: node.path,
      status: node.status,
      priority: String(node.metadata['priority'] ?? ''),
      due: node.plannedEnd,
      goal: node.goal,
      systems: node.systemIds,
      ...(node.blockedBy.length > 0
        ? {
            blockedBy: node.blockedBy.map(
              (reason) => names.get(reason.prerequisiteId) ?? reason.prerequisiteId,
            ),
          }
        : {}),
    });

    if (flagBool(args.flags, 'json')) {
      print({
        project: project.name,
        ready: ready.slice(0, limit).map(brief),
        blocked: blocked.slice(0, limit).map(brief),
        total: { ready: ready.length, blocked: blocked.length },
      });
      return;
    }

    const lines = [`项目：${project.name}`, '', `可开工（${ready.length}）：`];
    for (const node of ready.slice(0, limit)) {
      const p = node.priority <= 3 ? `P${node.priority}` : '—';
      lines.push(`  [${p}] ${node.name} · ${node.path} · id=${node.id}`);
    }
    if (ready.length > limit) lines.push(`  ...还有 ${ready.length - limit} 个（--limit N 查看更多）`);
    lines.push('', `被阻塞（${blocked.length}）：`);
    for (const node of blocked.slice(0, limit)) {
      const reason = node.blockedBy
        .map((r) => names.get(r.prerequisiteId) ?? r.prerequisiteId)
        .join('、');
      lines.push(`  ${node.name} ← 等 ${reason} · id=${node.id}`);
    }
    if (blocked.length > limit) lines.push(`  ...还有 ${blocked.length - limit} 个`);
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  async state(ctx, args) {
    const { state } = await loadModel(ctx, args);
    print(state);
  },

  async add(ctx, args) {
    const name = args.positionals[0];
    if (!name) fail('用法：rdhub add <名称> [--parent <节点>] ...');
    const { project, model } = await loadModel(ctx, args);
    const parentRef = flagString(args.flags, 'parent');
    const parent = parentRef ? resolveNode(model, parentRef) : model;
    const due = flagString(args.flags, 'due');
    const result = await sendCommand(ctx, project.id, {
      type: 'create_node',
      parentId: parent.id,
      input: {
        name,
        ...(flagString(args.flags, 'goal') ? { goal: flagString(args.flags, 'goal') } : {}),
        ...(flagString(args.flags, 'type') ? { type: flagString(args.flags, 'type') } : {}),
        ...(flagNumber(args.flags, 'weight') ? { weight: flagNumber(args.flags, 'weight') } : {}),
        ...(flagString(args.flags, 'owner') ? { owner: flagString(args.flags, 'owner') } : {}),
        ...(due ? { plannedEnd: due } : {}),
      },
    });
    const systemRef = flagString(args.flags, 'system');
    let linked: string | null = null;
    if (systemRef) {
      const system = resolveNode(model, systemRef);
      const created = result.events.find(
        (event) => (event as { type?: string }).type === 'item.created',
      ) as { nodeId?: string } | undefined;
      if (!created?.nodeId) fail('节点已创建，但后端没有返回新节点 id，无法关联系统');
      await sendCommand(ctx, project.id, {
        type: 'link_system',
        nodeId: created.nodeId,
        systemId: system.id,
      });
      linked = system.name;
    }
    print({ ok: true, parent: parent.name, ...(linked ? { linked } : {}), revision: result.revision });
  },

  async link(ctx, args) {
    const [itemRef, systemRef] = args.positionals;
    if (!itemRef || !systemRef) fail('用法：rdhub link <事项> <系统>');
    const { project, model } = await loadModel(ctx, args);
    const item = resolveNode(model, itemRef);
    const system = resolveNode(model, systemRef);
    const result = await sendCommand(ctx, project.id, {
      type: 'link_system',
      nodeId: item.id,
      systemId: system.id,
    });
    print({ ok: true, item: item.name, system: system.name, revision: result.revision });
  },

  async unlink(ctx, args) {
    const [itemRef, systemRef] = args.positionals;
    if (!itemRef || !systemRef) fail('用法：rdhub unlink <事项> <系统>');
    const { project, model } = await loadModel(ctx, args);
    const item = resolveNode(model, itemRef);
    const system = resolveNode(model, systemRef);
    const result = await sendCommand(ctx, project.id, {
      type: 'unlink_system',
      nodeId: item.id,
      systemId: system.id,
    });
    print({ ok: true, item: item.name, system: system.name, revision: result.revision });
  },

  /**
   * 旧模型里事项是系统的子节点；新模型要求系统和事项都挂在版本下，
   * 事项通过 systemLinks 从属于系统。本命令把旧结构一次性转成新结构，
   * 默认只预览，--yes 才逐条发命令写入（全部走 API 命令层）。
   */
  async 'migrate system-links'(ctx, args) {
    const apply = flagBool(args.flags, 'yes');
    const { project, state } = await loadModel(ctx, args);
    const active = Object.values(state.items).filter((node) => node.deletedAt === null);
    const parentOf = (itemId: string) =>
      state.itemParents.find((link) => link.itemId === itemId)?.parentId ?? null;
    const childrenOf = (parentId: string) =>
      active
        .filter((node) => parentOf(node.id) === parentId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));

    const versions = active.filter((node) => node.type === 'version');
    const containers =
      versions.length > 0 ? versions : active.filter((node) => node.id === state.project.rootId);
    const containerIds = new Set(containers.map((node) => node.id));
    const linked = new Set(state.systemLinks.map((link) => `${link.itemId} ${link.systemId}`));

    // 先识别全部系统候选：容器（版本/根）本身不算；有子节点或已是系统的节点才算。
    const systemIds = new Set(
      active
        .filter(
          (node) =>
            !containerIds.has(node.id) &&
            node.type !== 'defect_group' &&
            (node.type === 'system' ||
              state.systemLinks.some((link) => link.systemId === node.id) ||
              childrenOf(node.id).length > 0),
        )
        .map((node) => node.id),
    );

    // 找每个系统的容器祖先（版本或项目根）
    const containerOf = (id: string) => {
      let cursor = active.find((node) => node.id === id);
      while (cursor) {
        if (containerIds.has(cursor.id)) return cursor;
        const nextParentId = parentOf(cursor.id);
        cursor = nextParentId === null ? undefined : active.find((node) => node.id === nextParentId);
      }
      return undefined;
    };

    const actions: Command[] = [];
    const moves = new Set<string>();
    const addMove = (nodeId: string, parentId: string) => {
      const key = `${nodeId} ${parentId}`;
      if (moves.has(key)) return;
      moves.add(key);
      actions.push({ type: 'move_node', nodeId, newParentId: parentId });
    };

    for (const system of active.filter((node) => systemIds.has(node.id))) {
      const container = containerOf(system.id);
      if (!container) continue;
      if (system.type !== 'system') {
        actions.push({ type: 'update_node', nodeId: system.id, patch: { type: 'system' } });
      }
      if (parentOf(system.id) !== container.id) addMove(system.id, container.id);
      for (const kid of childrenOf(system.id)) {
        // 嵌套系统也是系统，不能当成事项关联回去；但都要平铺到版本下。
        if (!systemIds.has(kid.id) && !linked.has(`${kid.id} ${system.id}`)) {
          actions.push({ type: 'link_system', nodeId: kid.id, systemId: system.id });
        }
        if (parentOf(kid.id) === system.id && parentOf(kid.id) !== container.id) {
          addMove(kid.id, container.id);
        }
      }
    }

    const counts: Record<string, number> = {};
    for (const action of actions) counts[action.type] = (counts[action.type] ?? 0) + 1;
    if (!apply) {
      print({ dryRun: true, project: project.name, planned: counts, total: actions.length });
      return;
    }

    let done = 0;
    const failures: Array<{ command: string; error: string }> = [];
    for (const action of actions) {
      try {
        await sendCommand(ctx, project.id, action);
        done += 1;
      } catch (error) {
        failures.push({ command: action.type, error: error instanceof Error ? error.message : String(error) });
      }
    }
    print({ applied: true, project: project.name, planned: counts, done, failures });
    if (failures.length > 0) fail(`迁移未完成：${failures.length} 条命令失败`);
  },

  async update(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub update <节点> [--goal] [--due] [--priority] [--doc-link <链接>] [--doc-title <标题>] [--doc-link-rm <链接>]');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const patch: Record<string, unknown> = {};
    const name = flagString(args.flags, 'name');
    const goal = flagString(args.flags, 'goal');
    const due = flagString(args.flags, 'due');
    const owner = flagString(args.flags, 'owner');
    const priority = flagString(args.flags, 'priority');
    const sortOrder = flagNumber(args.flags, 'sort');
    const docLink = flagString(args.flags, 'doc-link');
    const docLinkRm = flagString(args.flags, 'doc-link-rm');
    const docTitle = flagString(args.flags, 'doc-title');
    if (name) patch['name'] = name;
    if (goal) patch['goal'] = goal;
    if (due) patch['plannedEnd'] = due;
    if (owner) patch['owner'] = owner;
    if (sortOrder !== undefined) patch['sortOrder'] = sortOrder;
    let metadata: Record<string, unknown> | null = null;
    const meta = (): Record<string, unknown> => (metadata ??= { ...(node.metadata ?? {}) });
    if (priority !== undefined) {
      if (priority === 'off' || priority === '') delete meta()['priority'];
      else if (!['P0', 'P1', 'P2', 'P3'].includes(priority)) fail(`非法优先级：${priority}（应为 P0/P1/P2/P3/off）`);
      else meta()['priority'] = priority;
    }
    if (docLink || docLinkRm) {
      let links = Array.isArray(node.metadata['docLinks']) ? [...(node.metadata['docLinks'] as { url: string }[])] : [];
      if (docLinkRm) links = links.filter((item) => item.url !== docLinkRm);
      if (docLink) links.push({ url: docLink, ...(docTitle ? { title: docTitle } : {}) });
      meta()['docLinks'] = links;
    }
    if (metadata) patch['metadata'] = metadata;
    if (Object.keys(patch).length === 0) fail('用法：rdhub update <节点> 需要至少一个要修改的字段');
    const result = await sendCommand(ctx, project.id, {
      type: 'update_node',
      nodeId: node.id,
      patch,
    });
    print({ ok: true, node: node.name, changed: Object.keys(patch), revision: result.revision });
  },

  async apply(ctx, args) {
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub apply <文件> [--dry-run] [--json] [--id <id>] [--reason <原因>]');
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取计划文件：${error instanceof Error ? error.message : String(error)}`);
    }
    // 兼容两种写法：{ "commands": [...] } 或直接是命令数组。
    const candidate = Array.isArray(parsed) ? { commands: parsed } : parsed;
    if (
      candidate === null ||
      typeof candidate !== 'object' ||
      !Array.isArray((candidate as { commands?: unknown }).commands)
    ) {
      fail('计划文件必须是 { "commands": [...] }，可选 expectedRevision / dryRun');
    }
    const plan = candidate as {
      commands: Command[];
      expectedRevision?: number;
      dryRun?: boolean;
    };
    const { project, state } = await loadModel(ctx, args);
    const planId = flagString(args.flags, 'id');
    const planReason = flagString(args.flags, 'reason');
    if (planReason !== undefined && planId === undefined) {
      fail('--reason 需要与 --id 一起使用');
    }
    const result = await ctx.client.commandBatch(project.id, {
      commands: plan.commands,
      // 文件未声明基线时用刚读到的 revision，保证预演基于当前状态；并发变化由服务端乐观锁兜底。
      expectedRevision: plan.expectedRevision ?? state.project.revision,
      dryRun: flagBool(args.flags, 'dry-run') || plan.dryRun === true,
      ...(planId ? { planId } : {}),
      ...(planReason ? { reason: planReason } : {}),
    });
    if (flagBool(args.flags, 'json')) {
      print(
        planId
          ? { ...result, plan: { id: planId, reason: planReason ?? null } }
          : result,
      );
      return;
    }
    const lines = [
      result.dryRun
        ? `预演：${result.commands.length} 条命令（未落库）`
        : `已应用：${result.commands.length} 条命令`,
    ];
    if (planId) {
      lines.push(`变更集：${planId}${planReason ? `（${planReason}）` : ''}`);
    }
    for (const step of result.commands) {
      const events = step.events.map((event) => event.type).join('、') || '无事件';
      lines.push(`  ${step.index + 1}. ${step.type} → revision ${step.revision}，${events}`);
    }
    // 只有预演才展开变更集：真实执行已经落库，diff 仅供 --json 审计。
    if (result.dryRun && result.diff) {
      lines.push(...renderPlanDiff(result.diff, flagBool(args.flags, 'verbose')));
    }
    lines.push(
      `最终 revision：${result.revision}（起始 ${result.startRevision}，+${result.revisionDelta}）`,
    );
    lines.push(
      `注意：批量内每条命令各自提交，revision 增加命令条数（+${result.revisionDelta}），不是 +1。`,
    );
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /** 草案差异：只读当前状态，列出新增 / 漂移 / 缺失；缺失只报告不删除。 */
  async 'draft diff'(ctx, args) {
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub draft diff <文件> [--json]');
    const draft = readVersionDraft(file);
    const { state } = await loadModel(ctx, args);
    let diff;
    try {
      diff = diffVersionDraft(state, draft);
    } catch (error) {
      return failDomain(error);
    }

    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        draftId: draft.draftId,
        version: draft.version,
        counts: {
          added: diff.added.length,
          drifted: diff.drifted.length,
          missing: diff.missing.length,
        },
        added: diff.added,
        drifted: diff.drifted,
        missing: diff.missing,
      });
      return;
    }

    const renderEntries = (entries: typeof diff.added, empty: string): string[] =>
      entries.length === 0
        ? [`    ${empty}`]
        : entries.map((entry) => {
            const changes =
              entry.changes.length === 0 ? '' : `（${entry.changes.join('、')}）`;
            return `    ${entry.kind} ${entry.key}  ${entry.name}${changes}`;
          });
    const lines = [
      `草案差异：${draft.draftId}（目标版本 ${draft.version}）`,
      `  新增：${diff.added.length}`,
      ...renderEntries(diff.added, '（无）'),
      `  漂移：${diff.drifted.length}`,
      ...renderEntries(diff.drifted, '（无）'),
      `  缺失：${diff.missing.length}（只报告，不删除）`,
      ...renderEntries(diff.missing, '（无）'),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /** 版本导出成草案：只读状态，默认 stdout，--out 写文件。 */
  async 'draft export'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub draft export <版本> [--out <文件>]');
    const { state } = await loadModel(ctx, args);
    let draft: VersionDraft;
    try {
      draft = exportVersionDraft(state, ref);
    } catch (error) {
      return failDomain(error);
    }
    const text = `${JSON.stringify(draft, null, 2)}\n`;
    const out = flagString(args.flags, 'out');
    if (out) {
      writeFileSync(out, text, 'utf8');
      process.stdout.write(
        `草案已导出：${out}（版本 ${draft.version}，目标 ${draft.goals.length} / 系统 ${draft.systems.length} / 事项 ${draft.items.length}）\n`,
      );
      return;
    }
    process.stdout.write(text);
  },

  /**
   * AI 拆解上下文：只读投影，不产生事件。
   * 版本 Q&A 只能由 API 获取：CLI 读出后注入，core 不读数据库也不发请求。
   */
  async 'draft context'(ctx, args) {
    const ref = args.positionals[0];
    const { project, state, model } = await loadModel(ctx, args);
    let versionId: string;
    if (ref !== undefined) {
      versionId = resolveNode(model, ref).id;
    } else {
      const versions = Object.values(state.versions ?? {}).filter(
        (entry) => entry.deletedAt === null,
      );
      if (versions.length !== 1) {
        fail('请指定版本：rdhub draft context <版本> [--json] [--out <文件>]');
      }
      versionId = versions[0]!.id;
    }
    if (state.versions[versionId] === undefined) fail(`不是版本：${ref ?? versionId}`);

    const versionQa = await ctx.client.listVersionQa(project.id, versionId);
    let context: DraftContext;
    try {
      context = buildDraftContext(state, versionId, {
        generatedAt: state.project.updatedAt,
        versionQa,
      });
    } catch (error) {
      return failDomain(error);
    }

    const out = flagString(args.flags, 'out');
    if (out !== undefined) {
      writeFileSync(out, `${JSON.stringify(context, null, 2)}\n`, 'utf8');
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          out,
          schemaVersion: context.schemaVersion,
          baseRevision: context.baseRevision,
        });
      } else {
        process.stdout.write(
          `草案上下文已写入：${out}（版本 ${context.version.name}，revision ${context.baseRevision}）\n`,
        );
      }
      return;
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderDraftContext(context)}\n`);
  },

  /**
   * 体验上下文：只读投影，不产生事件。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async experience(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub experience <版本> [--json]');
    const { state } = await loadModel(ctx, args);
    let context: ExperienceContext;
    try {
      context = buildExperienceContext(state, ref, {
        generatedAt: state.project.updatedAt,
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderExperienceContext(context)}\n`);
  },

  /**
   * 体验覆盖：场景（外部描述性数据）→ 目标 → 事项 → 条件 → 观察的只读投影。
   * 场景读取失败直接报错；绝不把不可用当成空场景。
   * generatedAt 注入 project.updatedAt，同一 revision 输出稳定。
   */
  async cover(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub cover <版本> [--limit N] [--json]');
    const { project, state } = await loadModel(ctx, args);
    let limit: number | undefined;
    if (args.flags['limit'] !== undefined) {
      const parsed = flagNumber(args.flags, 'limit');
      if (parsed === undefined || !Number.isInteger(parsed) || parsed < 1) {
        fail('--limit 必须是正整数');
      }
      limit = parsed;
    }
    const scenarios = await ctx.client.listExperienceScenarios(project.id);
    if (!Array.isArray(scenarios)) {
      fail('体验场景响应不是数组：拒绝当作空场景');
    }
    let cover: ExperienceCover;
    try {
      cover = buildExperienceCoverage(state, ref, scenarios, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(cover);
      return;
    }
    process.stdout.write(`${renderExperienceCover(cover)}\n`);
  },

  /**
   * 覆盖上下文：experience-cover/v1 + 稳定事实索引 + cover-draft/v1 合同（只读）。
   * 不自动生成草案，也不调用 LLM；同一 revision 输出稳定。
   */
  async 'cover context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub cover context <版本> [--limit N] [--json]');
    const { project, state } = await loadModel(ctx, args);
    let limit: number | undefined;
    if (args.flags['limit'] !== undefined) {
      const parsed = flagNumber(args.flags, 'limit');
      if (parsed === undefined || !Number.isInteger(parsed) || parsed < 1) {
        fail('--limit 必须是正整数');
      }
      limit = parsed;
    }
    const scenarios = await ctx.client.listExperienceScenarios(project.id);
    if (!Array.isArray(scenarios)) {
      fail('体验场景响应不是数组：拒绝当作空场景');
    }
    let context: CoverContext;
    try {
      context = buildCoverContext(state, ref, scenarios, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderCoverContext(context)}\n`);
  },

  /**
   * 覆盖提案：cover-draft/v1 → 一条 record_proposal。
   * 白名单只有 record_inquiry / record_experience / record_requirement；
   * 基线过期 / 未知 ref 阻断，未绑定 scenarioKey 只警告；--dry-run 不落库。
   */
  async 'cover propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub cover propose --from <文件> [--dry-run] [--json]');
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取覆盖草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const scenarios = await ctx.client.listExperienceScenarios(project.id);
    if (!Array.isArray(scenarios)) {
      fail('体验场景响应不是数组：拒绝当作空场景');
    }
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildCoverProposalCommand>;
    try {
      built = buildCoverProposalCommand(
        state,
        {
          draft: draftValue,
          proposalId: `proposal:${randomUUID()}`,
          scenarios,
        },
        createSystemContext({ actor: { id: 'cover-propose', type: 'agent' } }),
      );
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          operationCount: built.operationCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where =
            finding.operationIndex === null ? '' : `  第 ${finding.operationIndex + 1} 个操作`;
          const ref = finding.ref === null ? '' : `  ${finding.ref}`;
          const command = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条命令`;
          lines.push(
            `  [${finding.severity}] ${finding.code}${where}${ref}${command}  ${finding.message}`,
          );
        }
        lines.push('修正后重新运行 cover propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      operationCount: built.operationCount,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '覆盖草案可落成提案（未写入）：',
        `  版本：${built.versionId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  操作：${built.operationCount} 个  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  操作：${built.operationCount} 个  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub cover ${built.versionId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 体验提案：experience-draft/v1 → 一条 record_proposal（只含 record_experience）。
   * 结构 / 长度由 core 校验；版本存在性与状态复用命令层预演；--dry-run 不落库。
   */
  async 'experience propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub experience propose --from <文件> [--dry-run] [--json]');
    }
    let draft: unknown;
    try {
      draft = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取体验草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildExperienceProposalCommand>;
    try {
      built = buildExperienceProposalCommand(
        state,
        { draft, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'experience-propose', type: 'agent' } }),
      );
    } catch (error) {
      failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          observationCount: built.observationCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 experience propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      observationCount: built.observationCount,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '体验草案可落成提案（未写入）：',
        `  版本：${built.versionId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  观察：${built.observationCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  观察：${built.observationCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub experience ${built.versionId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 需求论证上下文：只读投影，不产生事件。
   * 版本 Q&A 只能由 API 获取：CLI 读出后注入，core 不读数据库也不发请求。
   */
  async requirement(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub requirement <版本> [--json] [--limit N]');
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }
    const { project, state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    const versionQa = await ctx.client.listVersionQa(project.id, version.id);
    let context: RequirementContext;
    try {
      context = buildRequirementContext(state, version.id, {
        generatedAt: state.project.updatedAt,
        versionQa,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderRequirementContext(context)}\n`);
  },

  /**
   * 需求论证提案：requirement-draft/v1 → 一条 record_proposal（只含 record_requirement）。
   * 先校验 / 预演；--dry-run 不落库；批准与应用仍由人完成。
   */
  async 'requirement propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub requirement propose --from <文件> [--dry-run] [--json]');
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取需求草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state, model } = await loadModel(ctx, args);
    let draftVersion: string;
    try {
      draftVersion = parseRequirementDraft(draftValue).version;
    } catch (error) {
      return failDomain(error);
    }
    const version = resolveNode(model, draftVersion);
    if (state.versions[version.id] === undefined) fail(`不是版本：${draftVersion}`);
    const versionQa = await ctx.client.listVersionQa(project.id, version.id);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildRequirementProposalCommand>;
    try {
      built = buildRequirementProposalCommand(
        state,
        { draft: draftValue, proposalId: `proposal:${randomUUID()}`, versionQa },
        createSystemContext({ actor: { id: 'requirement-propose', type: 'agent' } }),
      );
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          requirementCount: built.requirementCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 requirement propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      requirementCount: built.requirementCount,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '需求草案可落成提案（未写入）：',
        `  版本：${built.versionId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  论证：${built.requirementCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  论证：${built.requirementCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub requirement ${built.versionId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 来源列表：只读投影，只从事件派生，不存储副本也不改 revision。
   */
  async source(ctx, args) {
    const { state } = await loadModel(ctx, args);
    const sources = projectSources(state);
    if (flagBool(args.flags, 'json')) {
      print(sources);
      return;
    }
    process.stdout.write(`${renderSourceList(sources)}\n`);
  },

  /**
   * 记录来源原文：只追加一条 source.recorded，不改任何实体。
   * --from 只在 CLI 本地读文件；上传给命令层的只有文本，不是路径。
   */
  async 'source add'(ctx, args) {
    const hasFrom = args.flags['from'] !== undefined;
    const hasText = args.flags['text'] !== undefined;
    if (hasFrom && hasText) {
      failInvalidArgument('--from 与 --text 只能提供一个', { field: 'from|text' });
    }
    if (!hasFrom && !hasText) {
      failInvalidArgument('缺少来源文本：请提供 --from <文件> 或 --text <文本>', {
        field: 'text',
      });
    }
    const from = flagString(args.flags, 'from');
    const inlineText = flagString(args.flags, 'text');
    if (hasFrom && from === undefined) {
      failInvalidArgument('--from 需要文件路径', { field: 'from' });
    }
    if (hasText && inlineText === undefined) {
      failInvalidArgument('--text 需要文本', { field: 'text' });
    }
    if (args.flags['title'] === undefined) {
      failInvalidArgument('缺少 --title <标题>', { field: 'title' });
    }
    const title = flagString(args.flags, 'title');
    if (title === undefined) {
      failInvalidArgument('--title 需要标题文本', { field: 'title' });
    }
    const trimmedTitle = title.trim();
    if (trimmedTitle.length === 0 || trimmedTitle.length > SOURCE_TITLE_MAX_LENGTH) {
      failInvalidArgument(
        `--title 去空白后必须是 1–${SOURCE_TITLE_MAX_LENGTH} 字：${trimmedTitle.length}`,
        { field: 'title', length: trimmedTitle.length, limit: SOURCE_TITLE_MAX_LENGTH },
      );
    }

    let rawText: string;
    if (from !== undefined) {
      try {
        rawText = readFileSync(from, 'utf8');
      } catch (error) {
        failInvalidArgument(
          `无法读取来源文件：${from}（${error instanceof Error ? error.message : String(error)}）`,
          { field: 'from', path: from },
        );
      }
    } else {
      rawText = inlineText ?? '';
    }
    const text = rawText.trim();
    if (text.length === 0 || text.length > SOURCE_TEXT_MAX_LENGTH) {
      failInvalidArgument(
        `来源文本去空白后必须是 1–${SOURCE_TEXT_MAX_LENGTH} 字：${text.length}`,
        { field: 'text', length: text.length, limit: SOURCE_TEXT_MAX_LENGTH },
      );
    }

    let uri: string | undefined;
    if (args.flags['uri'] !== undefined) {
      const rawUri = flagString(args.flags, 'uri');
      if (rawUri === undefined) {
        failInvalidArgument('--uri 需要地址', { field: 'uri' });
      }
      uri = rawUri.trim();
      if (uri.length === 0 || uri.length > SOURCE_URI_MAX_LENGTH) {
        failInvalidArgument(
          `来源地址 uri 去空白后必须是 1–${SOURCE_URI_MAX_LENGTH} 字：${uri.length}`,
          { field: 'uri', length: uri.length, limit: SOURCE_URI_MAX_LENGTH },
        );
      }
    }

    let reason: string | undefined;
    if (args.flags['reason'] !== undefined) {
      const rawReason = flagString(args.flags, 'reason');
      if (rawReason === undefined) {
        failInvalidArgument('--reason 需要原因文本', { field: 'reason' });
      }
      reason = rawReason.trim();
      if (reason.length === 0 || reason.length > SOURCE_REASON_MAX_LENGTH) {
        failInvalidArgument(
          `来源原因 reason 去空白后必须是 1–${SOURCE_REASON_MAX_LENGTH} 字：${reason.length}`,
          { field: 'reason', length: reason.length, limit: SOURCE_REASON_MAX_LENGTH },
        );
      }
    }

    const { project } = await loadModel(ctx, args);
    const command: Command = {
      type: 'record_source',
      title: trimmedTitle,
      text,
      ...(uri === undefined ? {} : { uri }),
      ...(reason === undefined ? {} : { reason }),
    };
    const result = await sendCommand(ctx, project.id, command);
    const event = (
      result.events as Array<{ type?: string; payload?: Record<string, unknown> }>
    ).find((entry) => entry.type === 'source.recorded');
    const payload = event?.payload;
    const sourceId =
      payload !== undefined && typeof payload['sourceId'] === 'string'
        ? payload['sourceId']
        : null;
    if (sourceId === null || payload === undefined) {
      return failDomain(
        new DomainError('INVARIANT_VIOLATION', '后端未返回 source.recorded 事件', {}),
      );
    }
    const storedTitle = typeof payload['title'] === 'string' ? payload['title'] : trimmedTitle;
    const storedText = typeof payload['text'] === 'string' ? payload['text'] : text;
    const storedUri = typeof payload['uri'] === 'string' ? payload['uri'] : (uri ?? null);
    const storedChunking =
      payload['chunking'] === SOURCE_CHUNKING_VERSION ? SOURCE_CHUNKING_VERSION : 'unknown';
    const chunkCount =
      storedChunking === SOURCE_CHUNKING_VERSION ? chunkSourceText(storedText).length : 0;

    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        sourceId,
        title: storedTitle,
        uri: storedUri,
        chunking: storedChunking,
        chunkCount,
        revision: result.revision,
      });
      return;
    }
    const lines = [
      `来源已记录：${sourceId}`,
      `  标题：${storedTitle}`,
      `  分块：${storedChunking} · ${chunkCount} 块`,
      `  revision：${result.revision}`,
      `  查看：rdhub source show ${sourceId}`,
    ];
    if (storedUri !== null) lines.splice(3, 0, `  URI：${storedUri}`);
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 来源详情：只读投影，列出原文与块引用；未知来源保留 NODE_NOT_FOUND 与 sourceId 详情。
   */
  async 'source show'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub source show <来源> [--json]');
    const { state } = await loadModel(ctx, args);
    let source: SourceEntry;
    try {
      source = sourceOf(state, ref);
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(source);
      return;
    }
    process.stdout.write(`${renderSource(source)}\n`);
  },

  /**
   * 来源上下文：source-context/v1，只读投影，不写 state、不产生事件、不改 revision。
   * 稳定 facts[] 与 source-draft/v1 合同；提示只是注意力，不是结论。
   */
  async 'source context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub source context <版本> [--limit N] [--json]');
    const { state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    let limit: number | undefined;
    if (args.flags['limit'] !== undefined) {
      const parsed = flagNumber(args.flags, 'limit');
      if (parsed === undefined || !Number.isInteger(parsed) || parsed < 1) {
        fail('--limit 必须是正整数');
      }
      limit = parsed;
    }
    let context: SourceContext;
    try {
      context = buildSourceContext(state, version.id, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderSourceContext(context)}\n`);
  },

  /**
   * 来源覆盖：source-coverage/v1，只读投影，不写 state、不产生事件、不改 revision。
   * 状态只由论证 refs 精确命中来源块决定；覆盖不是验证结论，不进入任何门禁。
   */
  async 'source coverage'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub source coverage <版本> [--limit N] [--json]');
    const { state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    let limit: number | undefined;
    if (args.flags['limit'] !== undefined) {
      const parsed = flagNumber(args.flags, 'limit');
      if (parsed === undefined || !Number.isInteger(parsed) || parsed < 1) {
        fail('--limit 必须是正整数');
      }
      limit = parsed;
    }
    let coverage: SourceCoverage;
    try {
      coverage = buildSourceCoverage(state, version.id, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(coverage);
      return;
    }
    process.stdout.write(`${renderSourceCoverage(coverage)}\n`);
  },

  /**
   * 来源提案：source-draft/v1 → 一条 record_proposal（只含 record_requirement）。
   * 先校验基线 / 引用并逐条命令预演；--dry-run 不落库；不批准、不应用、不执行内嵌命令。
   */
  async 'source propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub source propose --from <文件> [--dry-run] [--json]');
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取来源草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildSourceProposalCommand>;
    try {
      built = buildSourceProposalCommand(
        state,
        { draft: draftValue, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'source-propose', type: 'agent' } }),
      );
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          operationCount: built.operationCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 source propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      operationCount: built.operationCount,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '来源草案可落成提案（未写入）：',
        `  版本：${built.versionId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  操作：${built.operationCount} 个  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  操作：${built.operationCount} 个  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub requirement ${built.versionId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 交付学习上下文：只读投影，不产生事件。
   * 来源版本缺省由 core 决定；目标版本只在显式 --to 时解析，永远不猜。
   */
  async learn(ctx, args) {
    const versionRef = args.positionals[0];
    const to = flagString(args.flags, 'to');
    if (args.flags['to'] !== undefined && to === undefined) {
      fail('--to 需要版本');
    }
    const limitRaw = flagString(args.flags, 'limit');
    if (args.flags['limit'] !== undefined && limitRaw === undefined) {
      fail('--limit 需要正整数');
    }
    const limit = limitRaw === undefined ? undefined : Number(limitRaw);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      fail(`--limit 必须是正整数：${limitRaw}`);
    }
    const { state } = await loadModel(ctx, args);
    let learn: LearnContext;
    try {
      learn = buildLearnContext(state, {
        generatedAt: state.project.updatedAt,
        ...(versionRef === undefined ? {} : { version: versionRef }),
        ...(to === undefined ? {} : { to }),
        ...(limit === undefined ? {} : { limit }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(learn);
      return;
    }
    process.stdout.write(`${renderLearnContext(learn)}\n`);
  },

  /**
   * 学习提案：learn-draft/v1 → 一条 record_proposal。
   * 先校验基线与 refs、再逐条命令预演；--dry-run 不落库；批准与应用仍由人完成。
   */
  async 'learn propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub learn propose --from <文件> [--dry-run] [--json]');
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取学习草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    let built: ReturnType<typeof buildLearnProposalCommand>;
    try {
      built = buildLearnProposalCommand(
        state,
        { draft: draftValue, proposalId: `proposal:${randomUUID()}` },
        createSystemContext({ actor: { id: 'learn-propose', type: 'agent' } }),
      );
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          fromVersionId: built.fromVersionId,
          toVersionId: built.toVersionId,
          operationCount: built.operationCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 learn propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      dryRun,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      fromVersionId: built.fromVersionId,
      toVersionId: built.toVersionId,
      operationCount: built.operationCount,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
    };
    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, revision: null });
        return;
      }
      const lines = [
        '学习草案可落成提案（未写入）：',
        `  来源：${built.fromVersionId}  →  目标：${built.toVersionId}`,
        `  提案：${built.proposalId}（变更集 ${built.planId}）`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  操作：${built.operationCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入提案。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({ ...summary, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  来源：${built.fromVersionId}  →  目标：${built.toVersionId}`,
      `  变更集：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  操作：${built.operationCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  读回：rdhub learn ${built.fromVersionId} --to ${built.toVersionId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 版本草案成案：按阶段编译命令并落成一条 record_proposal。
   * 只成案，不批准、不应用；非 dry-run 只提交这一条提案命令。
   */
  async 'draft propose'(ctx, args) {
    const file = args.positionals[0];
    if (!file) {
      fail(
        '用法：rdhub draft propose <文件> [--phase structure|wiring] [--id <提案>] [--reason <原因>] [--intent <文本>] [--dry-run] [--json]',
      );
    }
    const phaseFlag = flagString(args.flags, 'phase');
    if (args.flags['phase'] !== undefined && phaseFlag === undefined) {
      fail('--phase 只能是 structure 或 wiring');
    }
    const phase = phaseFlag ?? 'structure';
    if (phase !== 'structure' && phase !== 'wiring') {
      fail('--phase 只能是 structure 或 wiring');
    }
    const idFlag = flagString(args.flags, 'id');
    if (args.flags['id'] !== undefined && idFlag === undefined) {
      fail('--id 需要提案 id');
    }
    const proposalId = idFlag?.trim() || `proposal:${randomUUID()}`;
    const reasonFlag = flagString(args.flags, 'reason');
    if (args.flags['reason'] !== undefined && reasonFlag === undefined) {
      fail('--reason 需要原因文本');
    }
    const reason = reasonFlag?.trim();
    if (args.flags['reason'] !== undefined && !reason) {
      fail('--reason 需要非空原因');
    }
    const intentFlag = flagString(args.flags, 'intent');
    if (args.flags['intent'] !== undefined && intentFlag === undefined) {
      fail('--intent 需要文本');
    }
    const intent = intentFlag?.trim();
    if (args.flags['intent'] !== undefined && !intent) {
      fail('--intent 需要非空文本');
    }
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');

    const draft = readVersionDraft(file);
    const { project, state } = await loadModel(ctx, args);
    let built: ReturnType<typeof compileVersionDraftProposal>;
    try {
      built = compileVersionDraftProposal(state, draft, {
        phase,
        proposalId,
        ...(reason === undefined ? {} : { reason }),
        ...(intent === undefined ? {} : { intent }),
        context: createSystemContext({
          actor: { id: 'draft-propose', type: 'agent' },
        }),
      });
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (json) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          draftId: built.draftId,
          versionId: built.versionId,
          phase: built.phase,
          mode: built.mode,
          landingPlanId: built.landingPlanId,
          commandCount: built.commandCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning` +
            `（草案 ${built.draftId} · 阶段 ${built.phase} · 模式 ${built.mode}）`,
        ];
        for (const finding of built.findings) {
          const where =
            finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(
            `  [${finding.severity}] ${finding.code}${where}  ${finding.message}`,
          );
        }
        lines.push(
          '修正后重新运行 rdhub draft propose；不会记录半成品提案。',
        );
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      draftId: built.draftId,
      versionId: built.versionId,
      phase: built.phase,
      mode: built.mode,
      landingPlanId: built.landingPlanId,
      commandCount: built.commandCount,
      commands: built.commandCount,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
      findings: built.findings,
    };

    if (dryRun) {
      if (json) {
        print({ ...summary, dryRun: true, revision: null });
        return;
      }
      const lines = [
        '版本草案提案预演（未写入）：',
        `  草案：${built.draftId} · 阶段：${built.phase} · 模式：${built.mode}`,
        `  提案：${built.proposalId}（提案 planId ${built.planId}）`,
        `  落地 planId：${built.landingPlanId ?? '（无）'}`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commandCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入这一条提案（不批准、不应用）。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    if (built.command.type !== 'record_proposal') {
      fail('内部错误：草案提案只允许写一条 record_proposal');
    }
    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (json) {
      print({ ...summary, dryRun: false, startRevision: result.startRevision, revision: result.revision });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  草案：${built.draftId} · 阶段：${built.phase} · 模式：${built.mode}`,
      `  提案 planId：${built.planId}`,
      `  落地 planId：${built.landingPlanId ?? '（无）'}（与提案 planId 分离）`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commandCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      '  只成案：未批准、未应用；应用前事项 / 验收条件 / 进度 / 版本字段不变。',
      `  查看：rdhub plan proposals`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
    ];
    if (built.mode === 'structure') {
      lines.push(
        `  下一阶段（结构应用后）：rdhub draft propose ${file} --phase wiring`,
      );
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /** 草案校验：只读当前状态并跑核心缺口规则，不发出任何命令。 */
  async 'draft check'(ctx, args) {
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub draft check <文件> [--json]');
    const draft = readVersionDraft(file);
    const { state } = await loadModel(ctx, args);
    const gaps = checkVersionDraft(state, draft);
    const blocking = gaps.filter((entry) => entry.severity === 'blocking').length;
    const warning = gaps.length - blocking;

    if (flagBool(args.flags, 'json')) {
      print({
        ok: blocking === 0,
        draftId: draft.draftId,
        version: draft.version,
        baseRevision: draft.baseRevision ?? null,
        currentRevision: state.project.revision,
        blocking,
        warning,
        gaps,
      });
    } else {
      const coverage = versionDraftClauseCoverage(state, draft);
      const coverageLine =
        `  子句覆盖：已服务 ${coverage.served.length}/${coverage.clauses.length}` +
        (coverage.unserved.length === 0
          ? ''
          : `；未服务：${coverage.unserved.join('、')}`) +
        '（声明是待复核映射，不是覆盖证明）';
      const base =
        draft.baseRevision === undefined
          ? '未声明（旧草案）'
          : draft.baseRevision === state.project.revision
            ? `r${draft.baseRevision}（与当前一致）`
            : `r${draft.baseRevision}（已过期，当前 r${state.project.revision}）`;
      const lines = [
        `草案检查：${draft.draftId}（目标版本 ${draft.version}）`,
        `  基线：${base}`,
        `  目标：${draft.goals.length} 个  系统：${draft.systems.length} 个  事项：${draft.items.length} 个`,
        coverageLine,
        renderDraftGaps(gaps),
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    if (blocking > 0) process.exitCode = 1;
  },

  /**
   * 草案两阶段落地：先检查 blocking，再按固定 planId 调两次现有批量接口。
   * 每批都使用当前最新 revision；不做跨阶段回滚，失败时明确报告阶段状态。
   */
  async 'draft apply'(ctx, args) {
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub draft apply <文件> [--dry-run] [--json]');
    const draft = readVersionDraft(file);
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');
    const { project, state } = await loadModel(ctx, args);

    const gaps = checkVersionDraft(state, draft);
    const blockingGaps = gaps.filter((entry) => entry.severity === 'blocking');
    if (blockingGaps.length > 0) {
      if (json) {
        print({
          ok: false,
          draftId: draft.draftId,
          version: draft.version,
          blocking: blockingGaps.length,
          warning: gaps.length - blockingGaps.length,
          gaps,
        });
      } else {
        process.stdout.write(`${renderDraftGaps(gaps)}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const structurePlanId = versionDraftPlanId(draft, 'structure');
    const wiringPlanId = versionDraftPlanId(draft, 'wiring');
    const phaseApplied = (planId: string): boolean =>
      state.events.some((event) => planMetaOfEvent(event)?.id === planId);
    const hasStructure = phaseApplied(structurePlanId);
    const hasWiring = phaseApplied(wiringPlanId);

    // 已有 draftKey（或草案应用过）时不再新建树：按差异增量落地，0 条命令即已是最新。
    if (hasStructure || hasWiring || hasVersionDraftEntities(state, draft.draftId)) {
      const updatePlanId = versionDraftUpdatePlanId(draft, state.project.revision);
      let commands: Command[];
      try {
        commands = compileVersionDraftIncremental(state, draft);
      } catch (error) {
        return failDomain(error);
      }

      if (dryRun) {
        let startRevision = state.project.revision;
        let revision = startRevision;
        let summary: { added: number; updated: number; removed: number } | undefined;
        if (commands.length > 0) {
          const simulation = simulatePlan(
            state,
            commands,
            createSystemContext({
              actor: { id: 'draft-apply', type: 'agent' },
              plan: { id: updatePlanId, reason: `草案 ${draft.draftId} 增量预演` },
            }),
          );
          if (!simulation.ok) {
            fail(
              `增量预演失败：第 ${simulation.failure!.index + 1} 条 ${simulation.failure!.type}（${simulation.failure!.code}）${simulation.failure!.message}`,
            );
          }
          startRevision = simulation.startRevision;
          revision = simulation.finalRevision;
          summary = simulation.diff.summary;
        }
        if (json) {
          print({
            ok: true,
            dryRun: true,
            mode: 'update',
            draftId: draft.draftId,
            version: draft.version,
            planId: updatePlanId,
            commands: commands.length,
            startRevision,
            revision,
            ...(summary === undefined ? {} : { diff: summary }),
          });
          return;
        }
        process.stdout.write(
          `草案增量预演：${draft.draftId}（未落库）\n  ${commands.length} 条命令` +
            (commands.length === 0 ? '\n' : `，revision ${startRevision} → ${revision}\n`),
        );
        return;
      }

      if (commands.length === 0) {
        if (json) {
          print({
            ok: true,
            mode: 'update',
            draftId: draft.draftId,
            version: draft.version,
            planId: updatePlanId,
            commands: 0,
          });
          return;
        }
        process.stdout.write(`草案已是最新：${draft.draftId}（0 条命令）\n`);
        return;
      }

      let result;
      try {
        const request = {
          commands,
          expectedRevision: state.project.revision,
          planId: updatePlanId,
          reason: `草案 ${draft.draftId} 增量落地`,
        };
        result = await ctx.client.commandBatch(project.id, request);
      } catch (error) {
        throw draftApplyFailure(draft.draftId, [], ['update'], error);
      }
      if (json) {
        print({
          ok: true,
          mode: 'update',
          draftId: draft.draftId,
          version: draft.version,
          planId: updatePlanId,
          commands: commands.length,
          startRevision: result.startRevision,
          revision: result.revision,
        });
        return;
      }
      process.stdout.write(
        `草案已增量应用：${draft.draftId}（${commands.length} 条命令，revision ${result.startRevision} → ${result.revision}）\n`,
      );
      return;
    }

    const phases: DraftPhaseSummary[] = [];
    const landed: string[] = [];
    let current = state;

    if (dryRun) {
      if (hasStructure) {
        landed.push('structure');
      } else {
        let commands: Command[];
        try {
          commands = compileVersionDraftStructure(current, draft);
        } catch (error) {
          return failDomain(error);
        }
        if (commands.length > 0) {
          const simulation = simulatePlan(
            current,
            commands,
            createSystemContext({
              actor: { id: 'draft-apply', type: 'agent' },
              plan: { id: structurePlanId, reason: `草案 ${draft.draftId} 结构预演` },
            }),
          );
          if (!simulation.ok) {
            fail(
              `结构阶段预演失败：第 ${simulation.failure!.index + 1} 条 ${simulation.failure!.type}（${simulation.failure!.code}）${simulation.failure!.message}`,
            );
          }
          current = simulation.state;
          phases.push({
            phase: 'structure',
            planId: structurePlanId,
            commands: commands.length,
            startRevision: simulation.startRevision,
            revision: simulation.finalRevision,
            diff: simulation.diff.summary,
          });
          landed.push('structure');
        }
      }

      let wiringCommands: Command[];
      try {
        wiringCommands = compileVersionDraftWiring(current, draft);
      } catch (error) {
        return failDomain(error);
      }
      if (wiringCommands.length > 0) {
        const simulation = simulatePlan(
          current,
          wiringCommands,
          createSystemContext({
            actor: { id: 'draft-apply', type: 'agent' },
            plan: { id: wiringPlanId, reason: `草案 ${draft.draftId} 接线预演` },
          }),
        );
        if (!simulation.ok) {
          fail(
            `接线阶段预演失败：第 ${simulation.failure!.index + 1} 条 ${simulation.failure!.type}（${simulation.failure!.code}）${simulation.failure!.message}`,
          );
        }
        phases.push({
          phase: 'wiring',
          planId: wiringPlanId,
          commands: wiringCommands.length,
          startRevision: simulation.startRevision,
          revision: simulation.finalRevision,
          diff: simulation.diff.summary,
        });
        landed.push('wiring');
      }

      if (json) {
        print({
          ok: true,
          dryRun: true,
          draftId: draft.draftId,
          version: draft.version,
          planIds: { structure: structurePlanId, wiring: wiringPlanId },
          landed,
          phases,
        });
        return;
      }
      const lines = [`草案预演：${draft.draftId}（未落库）`];
      if (phases.length === 0) lines.push('  （没有待落地命令）');
      for (const phase of phases) {
        lines.push(
          `  ${phase.phase}：${phase.commands} 条命令，revision ${phase.startRevision} → ${phase.revision}`,
        );
      }
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    if (hasStructure) {
      landed.push('structure');
    } else {
      let commands: Command[];
      try {
        commands = compileVersionDraftStructure(current, draft);
      } catch (error) {
        return failDomain(error);
      }
      if (commands.length > 0) {
        let result;
        try {
          const request = {
            commands,
            expectedRevision: current.project.revision,
            planId: structurePlanId,
            reason: `草案 ${draft.draftId} 结构落地`,
          };
          result = await ctx.client.commandBatch(project.id, request);
        } catch (error) {
          throw draftApplyFailure(draft.draftId, landed, ['structure', 'wiring'], error);
        }
        phases.push({
          phase: 'structure',
          planId: structurePlanId,
          commands: commands.length,
          startRevision: result.startRevision,
          revision: result.revision,
        });
        landed.push('structure');
      }
      // 下一阶段必须基于结构落地后的最新事实与 revision。
      try {
        current = await ctx.client.getState(project.id);
      } catch (error) {
        throw draftApplyFailure(draft.draftId, landed, ['wiring'], error);
      }
    }

    let wiringCommands: Command[];
    try {
      wiringCommands = compileVersionDraftWiring(current, draft);
    } catch (error) {
      throw draftApplyFailure(draft.draftId, landed, ['wiring'], error);
    }
    if (wiringCommands.length > 0) {
      let result;
      try {
        const request = {
          commands: wiringCommands,
          expectedRevision: current.project.revision,
          planId: wiringPlanId,
          reason: `草案 ${draft.draftId} 接线落地`,
        };
        result = await ctx.client.commandBatch(project.id, request);
      } catch (error) {
        throw draftApplyFailure(draft.draftId, landed, ['wiring'], error);
      }
      phases.push({
        phase: 'wiring',
        planId: wiringPlanId,
        commands: wiringCommands.length,
        startRevision: result.startRevision,
        revision: result.revision,
      });
      landed.push('wiring');
    }

    if (json) {
      print({
        ok: true,
        draftId: draft.draftId,
        version: draft.version,
        planIds: { structure: structurePlanId, wiring: wiringPlanId },
        landed,
        phases,
      });
      return;
    }
    const lines = [`草案已应用：${draft.draftId}（目标版本 ${draft.version}）`];
    if (phases.length === 0) lines.push('  （没有待落地命令）');
    for (const phase of phases) {
      lines.push(
        `  ${phase.phase}：${phase.commands} 条命令，revision ${phase.startRevision} → ${phase.revision}`,
      );
    }
    lines.push(`  已落地阶段：${landed.length === 0 ? '（无）' : landed.join('、')}`);
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 起始上下文：inception-context/v1，只读投影，不写 state、不产生事件、不改 revision。
   * 来源 / 承诺子句 / 目标与事项 / 论证 / 问询 / facts / 截断直接嵌入 source-context/v1；
   * --source 只收紧来源，--limit 沿用上游每节上限。
   */
  async 'inception context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub inception context <版本> [--source <来源>] [--limit N] [--json] [--out <文件>]',
      );
    }
    const { state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    let limit: number | undefined;
    if (args.flags['limit'] !== undefined) {
      const parsed = flagNumber(args.flags, 'limit');
      if (parsed === undefined || !Number.isInteger(parsed) || parsed < 1) {
        fail('--limit 必须是正整数');
      }
      limit = parsed;
    }
    const source = flagString(args.flags, 'source');
    if (args.flags['source'] !== undefined && source === undefined) {
      fail('--source 需要来源 id / source:<id> / 唯一标题');
    }
    const out = flagString(args.flags, 'out');
    if (args.flags['out'] !== undefined && out === undefined) {
      fail('--out 需要文件路径');
    }
    let context: InceptionContext;
    try {
      context = buildInceptionContext(state, version.id, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
        ...(source === undefined ? {} : { source }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (out !== undefined) {
      writeFileSync(out, `${JSON.stringify(context, null, 2)}\n`, 'utf8');
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          out,
          schemaVersion: context.schemaVersion,
          baseRevision: context.baseRevision,
        });
      } else {
        process.stdout.write(
          `起始上下文已写入：${out}（版本 ${context.version.name}，revision ${context.baseRevision}）\n`,
        );
      }
      return;
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderInceptionContext(context)}\n`);
  },

  /**
   * 起始草案骨架：inception-draft/v1 信封 + 空数组，可选来源块占位。
   * 只读：不写 state、不产生事件、不改 revision；--out 只写本地文件。
   */
  async 'inception draft'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub inception draft <版本> [--source <来源>] [--out <文件>]');
    const { state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    const source = flagString(args.flags, 'source');
    if (args.flags['source'] !== undefined && source === undefined) {
      fail('--source 需要来源 id / source:<id> / 唯一标题');
    }
    const out = flagString(args.flags, 'out');
    if (args.flags['out'] !== undefined && out === undefined) fail('--out 需要文件路径');
    let skeleton: InceptionDraft;
    try {
      skeleton = exportInceptionDraft(state, version.id, {
        ...(source === undefined ? {} : { source }),
      });
    } catch (error) {
      return failDomain(error);
    }
    const text = `${JSON.stringify(skeleton, null, 2)}\n`;
    if (out !== undefined) {
      writeFileSync(out, text, 'utf8');
      process.stdout.write(
        `起始草案骨架已写入：${out}（版本 ${version.name}，revision ${skeleton.baseRevision}）\n`,
      );
      return;
    }
    process.stdout.write(text);
  },

  /**
   * 起始草案检查：结构 / 引用 / 基线 / 内嵌草案 / 逐条命令预演，全部复用提案编译入口。
   * 只读：不落库；有 blocking 时退出码 1。
   */
  async 'inception check'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub inception check --from <文件> [--json]');
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取起始草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { state } = await loadModel(ctx, args);
    const checked = checkInceptionDraft(state, draftValue);
    if (flagBool(args.flags, 'json')) {
      print({
        ok: checked.ok,
        versionId: checked.versionId,
        baselineRevision: checked.baselineRevision,
        currentRevision: checked.currentRevision,
        commandCount: checked.commandCount,
        commandLimit: checked.commandLimit,
        remaining: checked.remaining,
        blocking: checked.blocking,
        warning: checked.warning,
        findings: checked.findings,
        wiringDeferred: checked.wiringDeferred,
        nextSteps: checked.nextSteps,
      });
    } else {
      const lines = [
        `起始草案检查：${checked.versionId ?? '版本未解析'}`,
        `  基线：${checked.baselineRevision === null ? '未知' : `r${checked.baselineRevision}`}（当前 r${checked.currentRevision}）`,
        `  命令：${checked.commandCount} 条；提案上限 ${checked.commandLimit} 条，余量 ${checked.remaining} 条`,
        `  结果：${checked.blocking} 个 blocking / ${checked.warning} 个 warning`,
      ];
      for (const finding of checked.findings) {
        const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
        lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
      }
      for (const step of checked.nextSteps) lines.push(`  ${step}`);
      lines.push(
        checked.blocking === 0
          ? '  无 blocking：可运行 rdhub inception propose --from <文件> --dry-run 复核后成案。'
          : '  修正后重新运行 rdhub inception check；不会记录任何提案。',
      );
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    if (!checked.ok) process.exitCode = 1;
  },

  /**
   * 起始提案：inception-draft/v1 → 一条 record_proposal。
   * 固定顺序编译版本交付 / 预期 / 论证 / 问询 / 内嵌 draft 结构阶段；
   * --dry-run 复用 inception check 的同一份 findings，不落库；不批准、不应用、不执行内嵌命令。
   */
  async 'inception propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail(
        '用法：rdhub inception propose --from <文件> [--id <提案>] [--reason <原因>] [--intent <文本>] [--expected-revision <n>] [--dry-run] [--json]',
      );
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取起始草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const idFlag = flagString(args.flags, 'id');
    if (args.flags['id'] !== undefined && idFlag === undefined) {
      fail('--id 需要提案 id');
    }
    const proposalId = idFlag?.trim() || `proposal:${randomUUID()}`;
    const reasonFlag = flagString(args.flags, 'reason');
    if (args.flags['reason'] !== undefined && reasonFlag === undefined) {
      fail('--reason 需要原因文本');
    }
    const reason = reasonFlag?.trim();
    if (args.flags['reason'] !== undefined && !reason) {
      fail('--reason 需要非空原因');
    }
    const intentFlag = flagString(args.flags, 'intent');
    if (args.flags['intent'] !== undefined && intentFlag === undefined) {
      fail('--intent 需要文本');
    }
    const intent = intentFlag?.trim();
    if (args.flags['intent'] !== undefined && !intent) {
      fail('--intent 需要非空文本');
    }
    const expectedRaw = flagString(args.flags, 'expected-revision');
    if (args.flags['expected-revision'] !== undefined && expectedRaw === undefined) {
      fail('--expected-revision 需要非负整数');
    }
    let expectedRevision: number | undefined;
    if (expectedRaw !== undefined) {
      expectedRevision = Number(expectedRaw);
      if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
        fail(`--expected-revision 必须是非负整数：${expectedRaw}`);
      }
    }
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');

    const { project, state } = await loadModel(ctx, args);

    if (dryRun) {
      // 与 inception check 同一函数：结构 / 引用 / 基线 / 内嵌草案 / 逐条命令 findings 不复制规则。
      const checked = checkInceptionDraft(state, draftValue, {
        proposalId,
        ...(reason === undefined ? {} : { reason }),
        ...(intent === undefined ? {} : { intent }),
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        context: createSystemContext({
          actor: { id: 'inception-propose', type: 'agent' },
        }),
      });
      if (json) {
        print({
          ok: checked.ok,
          dryRun: true,
          proposalId: checked.proposalId,
          planId: checked.planId,
          baselineRevision: checked.baselineRevision,
          versionId: checked.versionId,
          commandCount: checked.commandCount,
          commandLimit: checked.commandLimit,
          remaining: checked.remaining,
          check: { blocking: checked.blocking, warning: checked.warning },
          diff: checked.diff ?? null,
          findings: checked.findings,
          wiringDeferred: checked.wiringDeferred,
          nextSteps: checked.nextSteps,
          revision: null,
        });
      } else {
        const lines = [
          '起始草案提案预演（未写入）：',
          `  版本：${checked.versionId ?? '未解析'}`,
          `  提案：${checked.proposalId}（提案 planId ${checked.planId}）`,
          `  基线 revision：${checked.baselineRevision ?? '未知'}（当前 ${checked.currentRevision}）`,
          `  命令：${checked.commandCount} 条；提案上限 ${checked.commandLimit} 条，余量 ${checked.remaining} 条`,
          `  检查：blocking ${checked.blocking} / warning ${checked.warning}`,
          ...(checked.diff === undefined
            ? []
            : [`  diff：+${checked.diff.added} ~${checked.diff.updated} -${checked.diff.removed}`]),
          ...checked.findings.map((finding) => {
            const where =
              finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
            return `  [${finding.severity}] ${finding.code}${where}  ${finding.message}`;
          }),
          ...checked.nextSteps.map((step) => `  ${step}`),
          checked.ok
            ? '  去掉 --dry-run 即写入这一条提案（不批准、不应用）。'
            : '  修正后重新运行 rdhub inception propose；不会记录半成品提案。',
        ];
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      if (!checked.ok) process.exitCode = 1;
      return;
    }

    let built: ReturnType<typeof compileInceptionProposal>;
    try {
      built = compileInceptionProposal(state, draftValue, {
        proposalId,
        ...(reason === undefined ? {} : { reason }),
        ...(intent === undefined ? {} : { intent }),
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
        context: createSystemContext({
          actor: { id: 'inception-propose', type: 'agent' },
        }),
      });
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (json) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          commandCount: built.commandCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
          wiringDeferred: built.wiringDeferred,
          nextSteps: built.nextSteps,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning`,
        ];
        for (const finding of built.findings) {
          const where =
            finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        for (const step of built.nextSteps) lines.push(`  ${step}`);
        lines.push('修正后重新运行 rdhub inception propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      commandCount: built.commandCount,
      commands: built.commandCount,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
      findings: built.findings,
      wiringDeferred: built.wiringDeferred,
      nextSteps: built.nextSteps,
    };

    if (built.command.type !== 'record_proposal') {
      fail('内部错误：起始提案只允许写一条 record_proposal');
    }
    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (json) {
      print({
        ...summary,
        dryRun: false,
        startRevision: result.startRevision,
        revision: result.revision,
      });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId}`,
      `  提案 planId：${built.planId}`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commandCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      ...built.nextSteps.map((step) => `  ${step}`),
      '  只成案：未批准、未应用；应用前版本 / 目标 / 事项 / 验收条件 / 进度不变。',
      `  查看：rdhub plan proposals`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 从现状生成变更集骨架：默认 stdout，--out 写文件，--dry-run 只输出不落盘。
   * 生成后先在本地预演一遍，保证输出一定可应用（失败 fail fast，不输出半成品）。
   */
  async 'plan init'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub plan init <节点|版本> [--out <文件>] [--dry-run]');
    const { state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    const commands = draftPlanFor(state, target.id);
    const simulation = simulatePlan(
      state,
      commands,
      createSystemContext({ actor: { id: 'plan-init', type: 'agent' } }),
    );
    if (!simulation.ok) {
      fail(
        `骨架预演失败：第 ${simulation.failure!.index + 1} 条 ${simulation.failure!.type} ` +
          `${simulation.failure!.message}`,
      );
    }

    const out = flagString(args.flags, 'out');
    const dryRun = flagBool(args.flags, 'dry-run');
    const plan = { commands };
    if (out && !dryRun) {
      writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
      print({ ok: true, out, target: target.name, commands: commands.length });
      return;
    }
    print(plan);
  },

  /**
   * 变更集审查：只读取当前状态并在本地预演，不发送命令、不落库。
   * 有 blocking finding 时退出码 1，否则 0；warning 不影响退出码。
   */
  async 'plan check'(ctx, args) {
    const file = args.positionals[0];
    if (!file) {
      fail('用法：rdhub plan check <文件> [--target <节点>] [--intent <文本>] [--json]');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取计划文件：${error instanceof Error ? error.message : String(error)}`);
    }
    // 与 apply 一致：{ commands: [...] } 或裸命令数组。
    const candidate = Array.isArray(parsed) ? { commands: parsed } : parsed;
    if (
      candidate === null ||
      typeof candidate !== 'object' ||
      !Array.isArray((candidate as { commands?: unknown }).commands)
    ) {
      fail('计划文件必须是 { "commands": [...] }，可选 expectedRevision / planId / reason');
    }
    const plan = candidate as {
      commands: Command[];
      expectedRevision?: number;
      planId?: string;
      reason?: string;
    };
    if (plan.expectedRevision !== undefined && !Number.isInteger(plan.expectedRevision)) {
      fail('expectedRevision 必须是整数');
    }

    const { state, model } = await loadModel(ctx, args);
    const targetRef = flagString(args.flags, 'target');
    const target = targetRef ? resolveNode(model, targetRef) : null;
    const intentText = flagString(args.flags, 'intent');
    if (args.flags['intent'] !== undefined && (intentText ?? '').trim().length === 0) {
      fail('--intent 需要非空文本');
    }
    const intent =
      intentText === undefined
        ? undefined
        : buildIntakeContext(state, intentText, {
            generatedAt: state.project.updatedAt,
          });
    const planId = flagString(args.flags, 'id') ?? plan.planId;
    const reason = flagString(args.flags, 'reason') ?? plan.reason;
    if (reason !== undefined && planId === undefined) fail('--reason 需要与 --id 一起使用');

    const context = createSystemContext({
      actor: { id: 'plan-check', type: 'agent' },
      ...(planId === undefined ? {} : { plan: { id: planId, reason: reason ?? null } }),
    });

    let findings: PlanCheckFinding[];
    try {
      findings = checkPlan(state, plan.commands, context, {
        ...(target ? { target: target.id } : {}),
        ...(intent === undefined ? {} : { intent }),
        ...(plan.expectedRevision === undefined
          ? {}
          : { expectedRevision: plan.expectedRevision }),
      });
    } catch (error) {
      if (error instanceof DomainError) fail(`目标无效：${error.message}`);
      throw error;
    }

    const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
    const warning = findings.length - blocking;
    if (flagBool(args.flags, 'json')) {
      print({
        ok: blocking === 0,
        target: target ? { id: target.id, name: target.name } : null,
        commands: plan.commands.length,
        blocking,
        warning,
        findings,
      });
    } else {
      const lines = [
        `计划审查：${plan.commands.length} 条命令${target ? `，目标 ${target.name} (${target.id})` : ''}  blocking ${blocking} / warning ${warning}`,
      ];
      if (findings.length === 0) lines.push('  （无 finding）');
      for (const finding of findings) {
        const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
        lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
      }
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    if (blocking > 0) process.exitCode = 1;
  },

  /**
   * 记录提案：先本地 checkPlan 预演（blocking 时拒绝），再把完整计划写进 plan.proposed 事件。
   * proposalId 默认随机生成，重复显式 --id 会被命令层拒绝。
   */
  async 'plan propose'(ctx, args) {
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub plan propose <文件> [--id <id>] [--reason <原因>] [--intent <文本>] [--json]');
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取计划文件：${error instanceof Error ? error.message : String(error)}`);
    }
    // 与 apply / plan check 一致：{ commands: [...] } 或裸命令数组。
    const candidate = Array.isArray(parsed) ? { commands: parsed } : parsed;
    if (
      candidate === null ||
      typeof candidate !== 'object' ||
      !Array.isArray((candidate as { commands?: unknown }).commands)
    ) {
      fail('计划文件必须是 { "commands": [...] }，可选 expectedRevision / planId / reason');
    }
    const plan = candidate as {
      commands: Command[];
      expectedRevision?: number;
      planId?: string;
      reason?: string;
    };
    if (
      plan.expectedRevision !== undefined &&
      (!Number.isInteger(plan.expectedRevision) || plan.expectedRevision < 0)
    ) {
      fail('expectedRevision 必须是非负整数');
    }
    if (plan.commands.length === 0) fail('提案必须包含至少 1 条命令');
    if (plan.commands.length > PROPOSAL_COMMAND_LIMIT) {
      fail(
        `提案最多 ${PROPOSAL_COMMAND_LIMIT} 条命令：当前 ${plan.commands.length} 条（批量命令上限是 50）`,
      );
    }

    const { project, state } = await loadModel(ctx, args);
    const idFlag = flagString(args.flags, 'id');
    const proposalId = idFlag?.trim() || `proposal:${randomUUID()}`;
    const baselineRevision = plan.expectedRevision ?? state.project.revision;
    const filePlanId = typeof plan.planId === 'string' ? plan.planId.trim() : '';
    const planId = filePlanId || proposalId;
    const fileReason = typeof plan.reason === 'string' ? plan.reason : '';
    const reason = (flagString(args.flags, 'reason') ?? fileReason).trim();
    if (!reason) fail('提案必须给出原因：--reason 或计划文件的 reason');
    const intentFlag = flagString(args.flags, 'intent');
    const intent = intentFlag?.trim();
    if (intentFlag !== undefined && !intent) fail('--intent 需要非空文本');

    const context = createSystemContext({
      actor: { id: 'plan-propose', type: 'agent' },
      plan: { id: planId, reason },
    });
    const findings: PlanCheckFinding[] = checkPlan(state, plan.commands, context, {
      expectedRevision: baselineRevision,
    });
    const blocking = findings.filter((finding) => finding.severity === 'blocking').length;
    const warning = findings.length - blocking;
    if (blocking > 0) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          proposalId,
          planId,
          baselineRevision,
          commands: plan.commands.length,
          blocking,
          warning,
          findings,
        });
      } else {
        const lines = [
          `提案未记录：${plan.commands.length} 条命令，blocking ${blocking} / warning ${warning}`,
        ];
        for (const finding of findings) {
          const where = finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 plan propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    // checkPlan 只返回 findings；diff 摘要单独用同一份预演取得，避免只存计数不一致。
    const simulation = simulatePlan(
      state,
      plan.commands,
      createSystemContext({
        actor: { id: 'plan-propose', type: 'agent' },
        plan: { id: planId, reason },
      }),
    );
    if (!simulation.ok) {
      fail(
        `提案预演失败：第 ${simulation.failure!.index + 1} 条 ${simulation.failure!.type} ` +
          simulation.failure!.message,
      );
    }
    const command: Command = {
      type: 'record_proposal',
      proposalId,
      planId,
      baselineRevision,
      reason,
      ...(intent === undefined ? {} : { intent }),
      commands: plan.commands,
      check: { blocking, warning, findings },
      diff: simulation.diff.summary,
    };
    const result = await ctx.client.commandBatch(project.id, {
      commands: [command],
      expectedRevision: state.project.revision,
    });

    const summary = {
      ok: true,
      proposalId,
      planId,
      baselineRevision,
      reason,
      intent: intent ?? null,
      commands: plan.commands.length,
      check: { blocking, warning },
      diff: simulation.diff.summary,
      startRevision: result.startRevision,
      revision: result.revision,
    };
    if (flagBool(args.flags, 'json')) {
      print(summary);
      return;
    }
    const lines = [
      `提案已记录：${proposalId}`,
      `  变更集：${planId}（${reason}）`,
      ...(intent === undefined ? [] : [`  意图：${intent}`]),
      `  基线 revision：${baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${plan.commands.length} 条  blocking ${blocking} / warning ${warning}`,
      `  diff：+${simulation.diff.summary.added} ~${simulation.diff.summary.updated} -${simulation.diff.summary.removed}`,
      '  查看：rdhub plan proposals',
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 批准提案：只写 plan.approved，不执行提案命令。
   * 批准与应用分开提交，界面必须把「已批准（未应用）」和「已应用」分开显示。
   */
  async 'plan approve'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub plan approve <提案> [--reason <原因>] [--json]');
    const { project, state } = await loadModel(ctx, args);
    const proposal = requireProposal(state, ref);
    const reason = flagString(args.flags, 'reason')?.trim();
    const result = await ctx.client.commandBatch(project.id, {
      commands: [
        {
          type: 'resolve_proposal',
          proposalId: proposal.proposalId,
          decision: 'approve',
          ...(reason ? { reason } : {}),
        },
      ],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({
        ...result,
        proposal: {
          proposalId: proposal.proposalId,
          planId: proposal.planId,
          decision: 'approve',
          status: 'approved',
          applied: false,
        },
      });
      return;
    }
    const lines = [
      `已批准（尚未应用）：${proposal.proposalId}`,
      `  变更集：${proposal.planId}`,
      `  命令：${proposal.commands.length} 条（裁决只写 plan.approved，未执行）`,
      `  应用：rdhub plan apply ${proposal.proposalId}`,
      `  revision：${result.startRevision} → ${result.revision}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /** 驳回提案：必须给出原因；驳回同样留痕，避免同一提案反复出现。 */
  async 'plan reject'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub plan reject <提案> --reason <原因> [--json]');
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason) fail('驳回提案必须给出原因：--reason <原因>');
    const { project, state } = await loadModel(ctx, args);
    const proposal = requireProposal(state, ref);
    const result = await ctx.client.commandBatch(project.id, {
      commands: [
        {
          type: 'resolve_proposal',
          proposalId: proposal.proposalId,
          decision: 'reject',
          reason,
        },
      ],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({
        ...result,
        proposal: {
          proposalId: proposal.proposalId,
          planId: proposal.planId,
          decision: 'reject',
          reason,
          status: 'rejected',
          applied: false,
        },
      });
      return;
    }
    const lines = [
      `已驳回：${proposal.proposalId}`,
      `  变更集：${proposal.planId}`,
      `  原因：${reason}`,
      `  驳回不等于应用；如需继续请重新提案。`,
      `  revision：${result.startRevision} → ${result.revision}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 应用提案：只接受已批准且未应用的提案；整批一次保存，任一命令失败全部回滚。
   * --dry-run 只做服务端预演，输出命令数与 diff，不改变 revision。
   */
  async 'plan apply'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub plan apply <提案> [--dry-run] [--json]');
    const { project, state } = await loadModel(ctx, args);
    const proposal = requireApplicableProposal(state, ref);
    const dryRun = flagBool(args.flags, 'dry-run');
    // planId 复用提案 id：应用事实通过既有 plan 元信息判断，不新增存储字段。
    const request = {
      commands: proposal.commands,
      expectedRevision: state.project.revision,
      dryRun,
      planId: proposal.planId,
      reason: proposal.reason,
    };
    const result = await ctx.client.commandBatch(project.id, request);
    if (flagBool(args.flags, 'json')) {
      print({
        ...result,
        proposal: {
          proposalId: proposal.proposalId,
          planId: proposal.planId,
          status: dryRun ? 'approved' : 'applied',
          applied: !dryRun,
          appliedRevision: dryRun ? null : result.revision,
        },
      });
      return;
    }
    const lines = dryRun
      ? [`预演：${result.commands.length} 条命令（未落库）`]
      : [`已应用：${result.commands.length} 条命令`];
    lines.push(
      `  提案：${proposal.proposalId}（${dryRun ? '已批准，未应用' : '已应用'}）`,
      `  变更集：${proposal.planId}（${proposal.reason}）`,
    );
    for (const step of result.commands) {
      const events = step.events.map((event) => event.type).join('、') || '无事件';
      lines.push(`  ${step.index + 1}. ${step.type} → revision ${step.revision}，${events}`);
    }
    if (result.diff) {
      lines.push(...renderPlanDiff(result.diff, flagBool(args.flags, 'verbose')));
    }
    lines.push(
      dryRun
        ? `  当前 revision 保持 ${result.startRevision}（预演不改事实）`
        : `  revision：${result.startRevision} → ${result.revision}`,
    );
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /** 列出提案：状态与是否已应用都由 core 投影计算，避免两端各写一套。 */
  async 'plan proposals'(ctx, args) {
    const { state } = await loadModel(ctx, args);
    const proposals = projectProposals(state);
    if (flagBool(args.flags, 'json')) {
      print(proposals);
      return;
    }
    const lines = [`提案：${proposals.length} 条`];
    if (proposals.length === 0) {
      lines.push('  （无）');
    }
    for (const proposal of proposals) {
      lines.push(
        `  ${proposal.proposalId}  ${PROPOSAL_STATUS_LABEL[proposal.status]}  ` +
          `baseline ${proposal.baselineRevision}  命令 ${proposal.commands.length}  ` +
          `blocking ${proposal.check.blocking} / warning ${proposal.check.warning}  ` +
          `diff +${proposal.diff.added} ~${proposal.diff.updated} -${proposal.diff.removed}`,
      );
      lines.push(`      变更集：${proposal.planId}  原因：${proposal.reason}`);
      const intent = intentSummary(proposal.intent);
      if (intent !== null) lines.push(`      意图：${intent}`);
      if (proposal.appliedRevision !== null) {
        lines.push(`      已应用于 revision ${proposal.appliedRevision}`);
      }
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 按变更集 id 聚合事件流：只读审计，不重放、不回滚。
   * 只统计 payload 保留键 plan 存在的事件；不带 plan 元信息的单命令事件不进入聚合。
   */
  async 'plan log'(ctx, args) {
    const { project } = await loadModel(ctx, args);
    const limit = flagNumber(args.flags, 'limit') ?? 200;
    const events = (await ctx.client.events(project.id, limit)) as Array<{
      type?: string;
      projectRevision?: number;
      occurredAt?: string;
      payload?: Record<string, unknown>;
    }>;
    const groups = new Map<
      string,
      {
        planId: string;
        reason: string | null;
        events: number;
        startRevision: number;
        endRevision: number;
        firstAt: string | null;
        lastAt: string | null;
        types: Set<string>;
      }
    >();

    for (const event of events) {
      const meta = planMetaOfEvent({ payload: event.payload ?? {} });
      if (!meta) continue;
      const revision = typeof event.projectRevision === 'number' ? event.projectRevision : 0;
      const occurredAt = typeof event.occurredAt === 'string' ? event.occurredAt : null;
      let group = groups.get(meta.id);
      if (!group) {
        group = {
          planId: meta.id,
          reason: meta.reason,
          events: 0,
          startRevision: revision,
          endRevision: revision,
          firstAt: occurredAt,
          lastAt: occurredAt,
          types: new Set(),
        };
        groups.set(meta.id, group);
      }
      group.events += 1;
      group.startRevision = Math.min(group.startRevision, revision);
      group.endRevision = Math.max(group.endRevision, revision);
      if (occurredAt !== null) {
        group.firstAt =
          group.firstAt === null || occurredAt < group.firstAt ? occurredAt : group.firstAt;
        group.lastAt =
          group.lastAt === null || occurredAt > group.lastAt ? occurredAt : group.lastAt;
      }
      if (typeof event.type === 'string') group.types.add(event.type);
      if (group.reason === null && meta.reason !== null) group.reason = meta.reason;
    }

    const output = [...groups.values()]
      .map(({ types, ...group }) => ({ ...group, types: [...types].sort() }))
      .sort((a, b) => b.endRevision - a.endRevision);
    print(output);
  },

  /**
   * 计划体检：plan-review/v1，只读投影。
   *
   * 每阶段只消费一个既有投影；不写 state、不产生事件、不改 revision，
   * 也不改变 ready / complete / work close / ship。
   */
  async 'plan review'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub plan review <版本> [--limit N] [--json]');
    const { project, state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    let limit: number | undefined;
    if (args.flags['limit'] !== undefined) {
      const parsed = flagNumber(args.flags, 'limit');
      if (parsed === undefined || !Number.isInteger(parsed) || parsed < 1) {
        fail('--limit 必须是正整数');
      }
      limit = parsed;
    }
    const scenarios = await ctx.client.listExperienceScenarios(project.id);
    if (!Array.isArray(scenarios)) fail('体验场景响应不是数组：拒绝当作空场景');
    const versionQa = await ctx.client.listVersionQa(project.id);
    let review: PlanReview;
    try {
      review = buildPlanReview(state, version.id, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
        scenarios,
        ...(versionQa.length === 0 ? {} : { versionQa }),
      });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(review);
      return;
    }
    process.stdout.write(`${renderPlanReview(review)}\n`);
  },

  /**
   * 计划修订上下文：replan-context/v1，只读投影。
   *
   * 信号沿用 plan-review/v1（带稳定 ref），草案摘要沿用 draft-context/v1；
   * 不写 state、不产生事件、不改 revision。
   */
  async 'replan context'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub replan context <版本> [--limit N] [--json] [--out <文件>]');
    const { project, state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    let limit: number | undefined;
    if (args.flags['limit'] !== undefined) {
      const parsed = flagNumber(args.flags, 'limit');
      if (parsed === undefined || !Number.isInteger(parsed) || parsed < 1) {
        fail('--limit 必须是正整数');
      }
      limit = parsed;
    }
    const scenarios = await ctx.client.listExperienceScenarios(project.id);
    if (!Array.isArray(scenarios)) fail('体验场景响应不是数组：拒绝当作空场景');
    const versionQa = await ctx.client.listVersionQa(project.id);
    let context: ReplanContext;
    try {
      context = buildReplanContext(state, version.id, {
        generatedAt: state.project.updatedAt,
        ...(limit === undefined ? {} : { limit }),
        scenarios,
        ...(versionQa.length === 0 ? {} : { versionQa }),
      });
    } catch (error) {
      return failDomain(error);
    }
    const out = flagString(args.flags, 'out');
    if (args.flags['out'] !== undefined && out === undefined) fail('--out 需要文件路径');
    if (out !== undefined) {
      writeFileSync(out, `${JSON.stringify(context, null, 2)}\n`, 'utf8');
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          out,
          schemaVersion: context.schemaVersion,
          baseRevision: context.baseRevision,
        });
      } else {
        process.stdout.write(
          `计划修订上下文已写入：${out}（版本 ${context.version.name}，revision ${context.baseRevision}）\n`,
        );
      }
      return;
    }
    if (flagBool(args.flags, 'json')) {
      print(context);
      return;
    }
    process.stdout.write(`${renderReplanContext(context)}\n`);
  },

  /**
   * 修订草案骨架：replan-draft/v1 占位骨架，只读。
   *
   * addresses 取当前保留的全部信号 ref；draft 是 draft-context 的合法空骨架。
   * 不写 state、不产生事件、不改 revision；--out 只写本地文件。
   */
  async 'replan draft'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub replan draft <版本> [--out <文件>]');
    const { project, state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    const scenarios = await ctx.client.listExperienceScenarios(project.id);
    if (!Array.isArray(scenarios)) fail('体验场景响应不是数组：拒绝当作空场景');
    const versionQa = await ctx.client.listVersionQa(project.id);
    let context: ReplanContext;
    try {
      context = buildReplanContext(state, version.id, {
        generatedAt: state.project.updatedAt,
        scenarios,
        ...(versionQa.length === 0 ? {} : { versionQa }),
      });
    } catch (error) {
      return failDomain(error);
    }
    const skeleton: ReplanDraft = {
      schemaVersion: REPLAN_DRAFT_SCHEMA_VERSION,
      baseRevision: context.baseRevision,
      reason: '回应计划体检信号并修订版本结构',
      addresses: context.signals
        .slice(0, context.draft.limits.addresses)
        .map((signal) => signal.ref),
      draft: context.draftContext.skeleton,
    };
    const text = `${JSON.stringify(skeleton, null, 2)}\n`;
    const out = flagString(args.flags, 'out');
    if (args.flags['out'] !== undefined && out === undefined) fail('--out 需要文件路径');
    if (out !== undefined) {
      writeFileSync(out, text, 'utf8');
      process.stdout.write(
        `修订草案骨架已写入：${out}（版本 ${context.version.name}，信号 ${skeleton.addresses.length} 条）\n`,
      );
      return;
    }
    process.stdout.write(text);
  },

  /**
   * 修订草案成案：replan-draft/v1 → 一条 record_proposal。
   * 先校验基线 / addresses / 版本草案并预演；--dry-run 不落库；
   * 不批准、不应用、不执行内嵌命令。
   */
  async 'replan propose'(ctx, args) {
    const file = flagString(args.flags, 'from');
    if (file === undefined) {
      fail('用法：rdhub replan propose --from <文件> [--dry-run] [--json]');
    }
    let draftValue: unknown;
    try {
      draftValue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`无法读取修订草案：${error instanceof Error ? error.message : String(error)}`);
    }
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    const scenarios = await ctx.client.listExperienceScenarios(project.id);
    if (!Array.isArray(scenarios)) fail('体验场景响应不是数组：拒绝当作空场景');
    const versionQa = await ctx.client.listVersionQa(project.id);
    let built: ReturnType<typeof buildReplanProposalCommand>;
    try {
      built = buildReplanProposalCommand(
        state,
        {
          draft: draftValue,
          proposalId: `proposal:${randomUUID()}`,
          scenarios,
          ...(versionQa.length === 0 ? {} : { versionQa }),
        },
        createSystemContext({ actor: { id: 'replan-propose', type: 'agent' } }),
      );
    } catch (error) {
      return failDomain(error);
    }

    if (!built.ok) {
      if (flagBool(args.flags, 'json')) {
        print({
          ok: false,
          dryRun,
          proposalId: built.proposalId,
          planId: built.planId,
          baselineRevision: built.baselineRevision,
          versionId: built.versionId,
          addresses: built.addresses,
          draftId: built.draftId,
          phase: built.phase,
          mode: built.mode,
          landingPlanId: built.landingPlanId,
          commandCount: built.commandCount,
          blocking: built.blocking,
          warning: built.warning,
          findings: built.findings,
        });
      } else {
        const lines = [
          `提案未记录：${built.blocking} 个 blocking / ${built.warning} 个 warning` +
            `（修订草案 ${built.draftId} · 阶段 ${built.phase} · 模式 ${built.mode}）`,
        ];
        for (const finding of built.findings) {
          const where =
            finding.commandIndex === null ? '' : `  第 ${finding.commandIndex + 1} 条`;
          lines.push(`  [${finding.severity}] ${finding.code}${where}  ${finding.message}`);
        }
        lines.push('修正后重新运行 rdhub replan propose；不会记录半成品提案。');
        process.stdout.write(`${lines.join('\n')}\n`);
      }
      process.exitCode = 1;
      return;
    }

    const summary = {
      ok: true,
      proposalId: built.proposalId,
      planId: built.planId,
      baselineRevision: built.baselineRevision,
      versionId: built.versionId,
      addresses: built.addresses,
      draftId: built.draftId,
      phase: built.phase,
      mode: built.mode,
      landingPlanId: built.landingPlanId,
      commandCount: built.commandCount,
      commands: built.commands.length,
      check: { blocking: built.blocking, warning: built.warning },
      diff: built.diff,
      findings: built.findings,
    };

    if (dryRun) {
      if (flagBool(args.flags, 'json')) {
        print({ ...summary, dryRun: true, revision: null });
        return;
      }
      const lines = [
        '修订草案提案预演（未写入）：',
        `  版本：${built.versionId} · 草案：${built.draftId} · 阶段：${built.phase} · 模式：${built.mode}`,
        `  回应信号：${built.addresses.length} 条`,
        `  提案：${built.proposalId}（提案 planId ${built.planId}）`,
        `  落地 planId：${built.landingPlanId ?? '（无）'}`,
        `  基线 revision：${built.baselineRevision}（当前 ${state.project.revision}）`,
        `  命令：${built.commandCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
        `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
        '  去掉 --dry-run 即写入这一条提案（不批准、不应用）。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    if (built.command.type !== 'record_proposal') {
      fail('内部错误：修订草案提案只允许写一条 record_proposal');
    }
    const result = await ctx.client.commandBatch(project.id, {
      commands: [built.command],
      expectedRevision: state.project.revision,
    });
    if (flagBool(args.flags, 'json')) {
      print({
        ...summary,
        dryRun: false,
        startRevision: result.startRevision,
        revision: result.revision,
      });
      return;
    }
    const lines = [
      `提案已记录：${built.proposalId}`,
      `  版本：${built.versionId} · 草案：${built.draftId} · 阶段：${built.phase} · 模式：${built.mode}`,
      `  回应信号：${built.addresses.length} 条`,
      `  提案 planId：${built.planId}`,
      `  落地 planId：${built.landingPlanId ?? '（无）'}（与提案 planId 分离）`,
      `  基线 revision：${built.baselineRevision}  →  记录后 ${result.revision}`,
      `  命令：${built.commandCount} 条  blocking ${built.blocking} / warning ${built.warning}`,
      `  diff：+${built.diff.added} ~${built.diff.updated} -${built.diff.removed}`,
      '  只成案：未批准、未应用；应用前事项 / 验收条件 / 进度 / 版本字段不变。',
      `  查看：rdhub plan proposals`,
      `  批准：rdhub plan approve ${built.proposalId}`,
      `  应用：rdhub plan apply ${built.proposalId}`,
      `  复核：rdhub plan review ${built.versionId}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /**
   * 提案回执 / 推进回执台账：只读投影。
   *
   * - `outcome <提案>`：plan-outcome/v1，回答「这份提案写下的引用现在是什么状态」；
   * - `outcome --version <版本> [--ref <引用>] [--limit N]`：outcome-ledger/v1，
   *   按 ref 聚合已应用提案的尝试，不做失败判决。
   * generatedAt 注入 project.updatedAt，today 由其日期部分派生，保证同一 revision 输出稳定。
   */
  async outcome(ctx, args) {
    const { state } = await loadModel(ctx, args);
    const versionRef = flagString(args.flags, 'version');
    if (args.flags['version'] !== undefined && versionRef === undefined) {
      fail('用法：rdhub outcome --version <版本> [--ref <引用>] [--limit N] [--json]');
    }
    if (versionRef !== undefined) {
      const ref = flagString(args.flags, 'ref');
      if (args.flags['ref'] !== undefined && ref === undefined) {
        fail('--ref 需要一个引用值');
      }
      const limit = flagNumber(args.flags, 'limit');
      if (args.flags['limit'] !== undefined && limit === undefined) {
        fail('--limit 必须是正整数');
      }
      let ledger: OutcomeLedger;
      try {
        ledger = buildOutcomeLedger(state, versionRef, {
          generatedAt: state.project.updatedAt,
          ...(ref === undefined ? {} : { ref }),
          ...(limit === undefined ? {} : { limit }),
        });
      } catch (error) {
        return failDomain(error);
      }
      if (flagBool(args.flags, 'json')) {
        print(ledger);
        return;
      }
      process.stdout.write(`${renderOutcomeLedger(ledger)}\n`);
      return;
    }

    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub outcome <提案> [--json] 或 rdhub outcome --version <版本> [--ref <引用>] [--limit N] [--json]');
    let outcome: PlanOutcome;
    try {
      outcome = buildPlanOutcome(state, ref, { generatedAt: state.project.updatedAt });
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(outcome);
      return;
    }
    process.stdout.write(`${renderPlanOutcome(outcome)}\n`);
  },

  async move(ctx, args) {
    const [nodeRef, parentRef] = args.positionals;
    if (!nodeRef || !parentRef) fail('用法：rdhub move <节点> <新父节点>');
    const { project, model, state } = await loadModel(ctx, args);
    const node = resolveNode(model, nodeRef);
    const parent = resolveNode(model, parentRef);
    if (node.id === parent.id) fail('不能把节点移动到自身下面');
    // 防止把父节点移动到自己的后代下面，造成树环。
    let cursor: string | undefined = parent.id;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      if (cursor === node.id) fail('不能把节点移动到自己的后代下面');
      seen.add(cursor);
      cursor = state.itemParents.find((link) => link.itemId === cursor)?.parentId;
    }
    const result = await sendCommand(ctx, project.id, {
      type: 'move_node',
      nodeId: node.id,
      newParentId: parent.id,
    });
    print({ ok: true, node: node.name, parent: parent.name, revision: result.revision });
  },

  async progress(ctx, args) {
    const ref = args.positionals[0];
    const percent = Number(args.positionals[1]);
    if (!ref || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      fail('用法：rdhub progress <节点> <0-100>');
    }
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const result = await sendCommand(ctx, project.id, {
      type: 'set_progress',
      nodeId: node.id,
      value: percent / 100,
    });
    print({ ok: true, node: node.name, percent, revision: result.revision });
  },

  async status(ctx, args) {
    const ref = args.positionals[0];
    const to = args.positionals[1] as NodeStatus | undefined;
    const allowed: NodeStatus[] = ['draft', 'not_started', 'in_progress', 'review', 'paused'];
    if (!ref || !to || !allowed.includes(to)) {
      fail(`用法：rdhub status <节点> <${allowed.join('|')}>`);
    }
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const result = await sendCommand(ctx, project.id, {
      type: 'change_status',
      nodeId: node.id,
      to,
      ...(flagString(args.flags, 'reason') ? { reason: flagString(args.flags, 'reason') } : {}),
    });
    print({ ok: true, node: node.name, status: to, revision: result.revision });
  },

  /**
   * 完成策略读回：策略记录在版本上，事项沿父链继承所属版本的最新策略。
   * 只读：不写事件、不改 revision。
   */
  async policy(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub policy <版本|事项> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const target = resolveNode(model, ref);
    let policy: CompletionPolicyProjection;
    try {
      policy = buildCompletionPolicy(state, target.id);
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(policy);
      return;
    }
    process.stdout.write(`${renderCompletionPolicy(policy)}\n`);
  },

  /**
   * 记录完成策略：只追加 completion.policy_recorded（人执行）。
   * --dry-run 在本地走同一命令层预演，并展示策略落地后会卡住多少必要条件，不落库。
   */
  async 'policy record'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail(
        '用法：rdhub policy record <版本> --require <code> --reason <原因> [--dry-run] [--json]',
      );
    }
    const rawRequirements = flagList(args.lists, 'require')
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (rawRequirements.length === 0) fail('至少给出一个 --require <code>');
    let requirements: ReturnType<typeof normalizeCompletionRequirements>;
    try {
      requirements = normalizeCompletionRequirements(rawRequirements);
    } catch (error) {
      return failDomain(error);
    }
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason) fail('必须给出 --reason <原因>');
    const { project, state, model } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (state.versions[version.id] === undefined) fail(`不是版本：${ref}`);
    const command: Command = {
      type: 'record_completion_policy',
      versionId: version.id,
      requirements,
      reason,
    };
    const dryRun = flagBool(args.flags, 'dry-run');
    if (dryRun) {
      const planId = `completion-policy:${version.id}`;
      let simulation: ReturnType<typeof simulatePlan>;
      try {
        simulation = simulatePlan(
          state,
          [command],
          createSystemContext({
            actor: { id: 'policy-record', type: 'user' },
            plan: { id: planId, reason },
          }),
        );
      } catch (error) {
        return failDomain(error);
      }
      if (!simulation.ok) {
        const failure = simulation.failure!;
        return failDomain(
          new DomainError(
            failure.code,
            `完成策略预演失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`,
            { ...failure.details, index: failure.index, commandType: failure.type },
          ),
        );
      }
      const impact = buildCompletionPolicy(simulation.state, version.id);
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          dryRun: true,
          versionId: version.id,
          requirements,
          reason,
          revision: simulation.finalRevision,
          impact,
        });
        return;
      }
      const lines = [
        `完成策略预演通过（不落库）：${version.name}（${version.id}）`,
        `  要求：${requirements.join(' / ')}  原因：${reason}`,
        `  基准 revision：${state.project.revision} → 预演 revision ${simulation.finalRevision}`,
        `  影响：${
          impact.satisfied
            ? '当前没有未满足的必要条件'
            : `${impact.unmetTotal} 条必要条件会被卡住`
        }`,
      ];
      for (const entry of impact.requirements) {
        if (entry.satisfied) continue;
        for (const unmet of entry.unmet.slice(0, 5)) {
          lines.push(
            `    - ${unmet.itemName} · ${unmet.criterionDescription}：${unmet.closeHint}`,
          );
        }
      }
      lines.push('  去掉 --dry-run 即写入策略。');
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }
    const result = await sendCommand(ctx, project.id, command);
    if (flagBool(args.flags, 'json')) {
      print({ ok: true, versionId: version.id, requirements, reason, revision: result.revision });
      return;
    }
    process.stdout.write(
      `已记录完成策略：${version.name}（${version.id}）\n` +
        `  要求：${requirements.join(' / ')}\n` +
        `  原因：${reason}\n` +
        `  读回：rdhub policy ${version.id}\n` +
        `  revision：${result.revision}\n`,
    );
  },

  /**
   * 委派监督台账：项目级策略只来自 delegation.policy_recorded 事件。
   * 只读：不写事件、不改 revision。
   */
  async authority(ctx, args) {
    const { state } = await loadModel(ctx, args);
    const ledger = buildDelegationLedger(state, projectProposals(state));
    if (flagBool(args.flags, 'json')) {
      print(ledger);
      return;
    }
    process.stdout.write(`${renderDelegationLedger(ledger)}\n`);
  },

  /**
   * 只读预览假设策略对历史提案的影响：不记录策略、不裁决、不应用。
   * 同一事件流与同一参数输出稳定。
   */
  async 'authority preview'(ctx, args) {
    const rawGrants = flagList(args.lists, 'grant')
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (rawGrants.length === 0) fail('至少给出一个 --grant <code>');
    const maxCommands = flagNumber(args.flags, 'max-commands');
    const maxApprovals = flagNumber(args.flags, 'max-approvals');
    if (maxCommands === undefined || maxApprovals === undefined) {
      fail('必须给出 --max-commands <n> 与 --max-approvals <n>');
    }
    const { state } = await loadModel(ctx, args);
    let preview: DelegationPreview;
    try {
      preview = previewDelegation(
        state,
        { grants: rawGrants, maxCommands, maxApprovals },
        projectProposals(state),
      );
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print(preview);
      return;
    }
    process.stdout.write(`${renderDelegationPreview(preview)}\n`);
  },

  /**
   * 记录委派授权：只追加 delegation.policy_recorded（人执行）。
   * --revoke 记录空授权；--dry-run 在本地走同一命令层预演，不落库。
   */
  async 'authority record'(ctx, args) {
    const revoke = flagBool(args.flags, 'revoke');
    const rawGrants = flagList(args.lists, 'grant')
      .flatMap((value) => value.split(','))
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    let grants: ReturnType<typeof normalizeDelegationGrants>;
    try {
      grants = normalizeDelegationGrants(revoke ? [] : rawGrants);
    } catch (error) {
      return failDomain(error);
    }
    if (!revoke && grants.length === 0) {
      fail('至少给出一个 --grant <code>（或用 --revoke 撤销）');
    }
    const maxCommandsFlag = flagNumber(args.flags, 'max-commands');
    const maxApprovalsFlag = flagNumber(args.flags, 'max-approvals');
    if (
      !revoke &&
      (maxCommandsFlag === undefined || maxApprovalsFlag === undefined)
    ) {
      fail('必须给出 --max-commands <n> 与 --max-approvals <n>');
    }
    // 撤销时预算不再生效，缺省 1/1 只是为了满足事件 payload 的固定形状。
    const maxCommands = maxCommandsFlag ?? 1;
    const maxApprovals = maxApprovalsFlag ?? 1;
    const reason = flagString(args.flags, 'reason')?.trim();
    if (!reason) fail('必须给出 --reason <原因>');
    const command: Command = {
      type: 'record_delegation_policy',
      grants,
      maxCommands,
      maxApprovals,
      reason,
    };
    const { project, state } = await loadModel(ctx, args);
    const dryRun = flagBool(args.flags, 'dry-run');
    if (dryRun) {
      const planId = `delegation-policy:${project.id}`;
      let simulation: ReturnType<typeof simulatePlan>;
      try {
        simulation = simulatePlan(
          state,
          [command],
          createSystemContext({
            actor: { id: 'authority-record', type: 'user' },
            plan: { id: planId, reason },
          }),
        );
      } catch (error) {
        return failDomain(error);
      }
      if (!simulation.ok) {
        const failure = simulation.failure!;
        return failDomain(
          new DomainError(
            failure.code,
            `委派授权预演失败：第 ${failure.index + 1} 条 ${failure.type}（${failure.code}）${failure.message}`,
            { ...failure.details, index: failure.index, commandType: failure.type },
          ),
        );
      }
      const impact = buildDelegationPolicy(simulation.state);
      if (flagBool(args.flags, 'json')) {
        print({
          ok: true,
          dryRun: true,
          grants,
          maxCommands,
          maxApprovals,
          reason,
          revoke,
          revision: simulation.finalRevision,
          impact,
        });
        return;
      }
      const lines = [
        `委派授权预演通过（不落库）：${revoke ? '撤销' : grants.join('、')}`,
        `  上限：每份提案 ${maxCommands} 条命令 · 累计 ${maxApprovals} 次批准`,
        `  原因：${reason}`,
        `  基准 revision：${state.project.revision} → 预演 revision ${simulation.finalRevision}`,
        `  预演读回：${impact.summary}`,
        '  去掉 --dry-run 即写入。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }
    const result = await sendCommand(ctx, project.id, command);
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        grants,
        maxCommands,
        maxApprovals,
        reason,
        revoke,
        revision: result.revision,
      });
      return;
    }
    process.stdout.write(
      `${revoke ? '已撤销委派授权（记录空授权）' : `已记录委派授权：${grants.join('、')}`}\n` +
        `  上限：每份提案 ${maxCommands} 条命令 · 累计 ${maxApprovals} 次批准\n` +
        `  原因：${reason}\n` +
        `  读回：rdhub authority\n` +
        `  revision：${result.revision}\n`,
    );
  },

  /**
   * 只读评估现有提案能否代批：命中授权码、逐条命令原因与预算。
   * 不批准、不应用、不写任何状态。
   */
  async 'authority check'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub authority check <提案> [--json]');
    const { state } = await loadModel(ctx, args);
    const proposal = requireProposal(state, ref);
    let evaluation: DelegationEvaluation;
    try {
      evaluation = evaluateDelegation(state, proposal);
    } catch (error) {
      return failDomain(error);
    }
    if (flagBool(args.flags, 'json')) {
      print({
        ...evaluation,
        proposalId: proposal.proposalId,
        planId: proposal.planId,
        proposalStatus: proposal.status,
      });
      return;
    }
    process.stdout.write(`${renderDelegationEvaluation(evaluation)}\n`);
  },

  async complete(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub complete <节点> [--reason <原因>]');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const result = await sendCommand(ctx, project.id, {
      type: 'complete_node',
      nodeId: node.id,
      ...(flagString(args.flags, 'reason') ? { reason: flagString(args.flags, 'reason') } : {}),
    });
    print({ ok: true, node: node.name, status: 'completed', revision: result.revision });
  },

  async reopen(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub reopen <节点> [--reason <原因>]');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const result = await sendCommand(ctx, project.id, {
      type: 'reopen_node',
      nodeId: node.id,
      ...(flagString(args.flags, 'reason') ? { reason: flagString(args.flags, 'reason') } : {}),
    });
    print({ ok: true, node: node.name, status: 'in_progress', revision: result.revision });
  },

  async cancel(ctx, args) {
    const ref = args.positionals[0];
    const reason = flagString(args.flags, 'reason');
    if (!ref || !reason) fail('用法：rdhub cancel <节点> --reason <原因>');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const result = await sendCommand(ctx, project.id, {
      type: 'cancel_node',
      nodeId: node.id,
      reason,
    });
    print({ ok: true, node: node.name, status: 'cancelled', revision: result.revision });
  },

  async 'dep add'(ctx, args) {
    const [fromRef, toRef] = args.positionals;
    if (!fromRef || !toRef) fail('用法：rdhub dep add <前置> <后续>');
    const { project, model } = await loadModel(ctx, args);
    const from = resolveNode(model, fromRef);
    const to = resolveNode(model, toRef);
    const result = await sendCommand(ctx, project.id, {
      type: 'add_dependency',
      prerequisiteId: from.id,
      dependentId: to.id,
    });
    print({ ok: true, prerequisite: from.name, dependent: to.name, revision: result.revision });
  },

  async 'dep rm'(ctx, args) {
    const [fromRef, toRef] = args.positionals;
    if (!fromRef || !toRef) fail('用法：rdhub dep rm <前置> <后续>');
    const { project, model } = await loadModel(ctx, args);
    const from = resolveNode(model, fromRef);
    const to = resolveNode(model, toRef);
    const result = await sendCommand(ctx, project.id, {
      type: 'remove_dependency',
      prerequisiteId: from.id,
      dependentId: to.id,
    });
    print({ ok: true, prerequisite: from.name, dependent: to.name, revision: result.revision });
  },

  async evidence(ctx, args) {
    const ref = args.positionals[0];
    const uri = flagString(args.flags, 'uri');
    if (!ref || !uri) fail('用法：rdhub evidence <节点> --uri <链接> [--criterion <id>]');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const criterion = flagString(args.flags, 'criterion');
    const result = await sendCommand(ctx, project.id, {
      type: 'submit_evidence',
      nodeId: node.id,
      uri,
      ...(criterion ? { criterionIds: criterion.split(',') } : {}),
      ...(flagString(args.flags, 'description')
        ? { description: flagString(args.flags, 'description') }
        : {}),
    });
    print({ ok: true, node: node.name, uri, revision: result.revision });
  },

  async 'criterion add'(ctx, args) {
    const [ref, ...parts] = args.positionals;
    const description = parts.join(' ').trim();
    if (!ref || !description) fail('用法：rdhub criterion add <节点> <描述> [--optional]');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const required = !flagBool(args.flags, 'optional');
    const result = await sendCommand(ctx, project.id, {
      type: 'add_criterion',
      nodeId: node.id,
      description,
      required,
    });
    print({ ok: true, node: node.name, description, required, revision: result.revision });
  },

  async 'criterion update'(ctx, args) {
    const [ref, criterionId, ...parts] = args.positionals;
    const description = parts.join(' ').trim();
    if (!ref || !criterionId || !description) {
      fail('用法：rdhub criterion update <节点> <条件 id> <描述> [--optional|--required]');
    }
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const required = flagBool(args.flags, 'optional')
      ? false
      : flagBool(args.flags, 'required')
        ? true
        : undefined;
    const result = await sendCommand(ctx, project.id, {
      type: 'update_criterion',
      nodeId: node.id,
      criterionId,
      description,
      ...(required === undefined ? {} : { required }),
    });
    print({ ok: true, node: node.name, criterionId, description, revision: result.revision });
  },

  async 'criterion met'(ctx, args) {
    const [ref, criterionId] = args.positionals;
    if (!ref || !criterionId) fail('用法：rdhub criterion met <节点> <条件 id>');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const result = await sendCommand(ctx, project.id, {
      type: 'set_criterion_status',
      nodeId: node.id,
      criterionId,
      status: 'met',
    });
    print({ ok: true, node: node.name, criterionId, revision: result.revision });
  },

  async 'criterion unset'(ctx, args) {
    const [ref, criterionId] = args.positionals;
    if (!ref || !criterionId) fail('用法：rdhub criterion unset <节点> <条件 id>');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const result = await sendCommand(ctx, project.id, {
      type: 'set_criterion_status',
      nodeId: node.id,
      criterionId,
      status: 'unknown',
    });
    print({ ok: true, node: node.name, criterionId, status: 'unknown', revision: result.revision });
  },

  /**
   * 本地执行检查命令，把「命令 + 退出码 + 输出尾部」作为事实记录到验收条件。
   *
   * 检查失败也记录（不吞事实），退出码 0/1 只表示检查是否通过；
   * 输出默认只存尾部 CHECK_OUTPUT_LIMIT 字符，--no-output 完全不写输出。
   */
  async check(ctx, args) {
    const ref = args.positionals[0];
    const commandParts = args.positionals.slice(1);
    if (!ref || commandParts.length === 0) {
      fail(
        '用法：rdhub check <节点> --criterion <id|描述> [--timeout ms] [--no-output] [--json] -- <命令...>',
      );
    }
    const criterionRef = flagString(args.flags, 'criterion');
    if (!criterionRef) fail('rdhub check 需要 --criterion <id|描述>');
    const timeoutRaw = flagString(args.flags, 'timeout');
    if (args.flags['timeout'] !== undefined && timeoutRaw === undefined) {
      fail('--timeout 需要毫秒数');
    }
    const timeout = timeoutRaw === undefined ? undefined : Number(timeoutRaw);
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 1)) {
      fail(`--timeout 必须是正整数毫秒：${timeoutRaw}`);
    }
    const recordOutput = !flagBool(args.flags, 'no-output');

    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const criteria = node.criteria ?? [];
    const byId = criteria.find((criterion) => criterion.id === criterionRef);
    const byDescription = criteria.filter((criterion) => criterion.description === criterionRef);
    if (byId === undefined && byDescription.length > 1) {
      fail(
        `验收条件描述不唯一「${criterionRef}」，请用 id：${byDescription
          .map((criterion) => criterion.id)
          .join(', ')}`,
      );
    }
    const criterion = byId ?? byDescription[0];
    if (criterion === undefined) {
      fail(`节点「${node.name}」没有验收条件「${criterionRef}」`);
    }

    const [executable, ...execArgs] = commandParts;
    const started = Date.now();
    const result = spawnSync(executable!, execArgs, {
      encoding: 'utf8',
      ...(timeout === undefined ? {} : { timeout }),
      maxBuffer: 10 * 1024 * 1024,
    });
    const durationMs = Date.now() - started;

    const timedOut =
      (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ||
      result.signal === 'SIGTERM';
    const stdout = result.stdout ?? '';
    const stderr = result.stderr ?? '';
    const rawOutput = [stdout, stderr]
      .filter((part) => part.length > 0)
      .join(stdout.length > 0 && stderr.length > 0 ? '\n' : '');
    const errorText =
      result.error !== undefined && !timedOut ? `${result.error.message}\n` : '';
    const fullOutput = `${errorText}${rawOutput}`;
    const exitCode =
      typeof result.status === 'number' ? result.status : timedOut ? 124 : 1;
    const truncated = fullOutput.length > CHECK_OUTPUT_LIMIT;
    const tail = truncated ? fullOutput.slice(-CHECK_OUTPUT_LIMIT) : fullOutput;
    const output = recordOutput && tail.length > 0 ? tail : undefined;
    const commandText = commandParts.join(' ');

    const recorded = await sendCommand(ctx, project.id, {
      type: 'record_check',
      nodeId: node.id,
      criterionId: criterion.id,
      command: commandText,
      exitCode,
      ...(output === undefined ? {} : { output }),
      timedOut,
      durationMs,
    });

    const passed = exitCode === 0;
    if (flagBool(args.flags, 'json')) {
      print({
        ok: true,
        passed,
        node: { id: node.id, name: node.name },
        criterion: { id: criterion.id, description: criterion.description },
        command: commandText,
        exitCode,
        timedOut,
        durationMs,
        truncated,
        output: output ?? null,
        revision: recorded.revision,
      });
    } else {
      const lines = [
        `检查：${criterion.description}（${criterion.id}）`,
        `节点：${node.name}（${node.id}）`,
        `命令：${commandText}`,
        `退出码：${exitCode}（${passed ? '通过' : timedOut ? '超时' : '未通过'}）  耗时：${durationMs}ms`,
      ];
      if (output === undefined) {
        lines.push('输出：（未记录）');
      } else {
        lines.push(
          truncated ? `输出（只保留尾部 ${CHECK_OUTPUT_LIMIT} 字符）：` : '输出：',
        );
        lines.push(output);
      }
      lines.push(`revision：${recorded.revision}`);
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    if (!passed) process.exitCode = 1;
  },

  /** 见证读回：只投影事件，不执行任何命令。 */
  async witness(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub witness <节点> [--json]');
    const { state, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const witnesses = projectWitnessesOrFail(state, node.id);
    if (flagBool(args.flags, 'json')) {
      print({
        node: { id: node.id, name: node.name },
        revision: state.project.revision,
        witnesses,
      });
      return;
    }
    const descriptions = new Map(
      criteriaOfNode(state, node.id).map((criterion) => [criterion.id, criterion.description]),
    );
    const lines = [`见证：${node.name}（${node.id}）  revision：${state.project.revision}`];
    const bound = witnesses.filter((entry) => entry.command !== null);
    if (bound.length === 0) {
      lines.push('（空态：没有见证绑定）');
      lines.push(`绑定：rdhub witness bind ${node.name} --criterion <条件 id> -- <命令...>`);
    } else {
      for (const entry of witnesses) {
        const description = descriptions.get(entry.criterionId) ?? '（条件已不存在）';
        if (entry.command === null) {
          lines.push(`  - [未绑定] ${description}（${entry.criterionId}）`);
          continue;
        }
        lines.push(`  - [已绑定] ${description}（${entry.criterionId}）`);
        lines.push(`      命令：${entry.command}`);
        lines.push(`      期望退出码：${entry.expectedExitCode}  超时：${entry.timeoutMs}ms`);
        lines.push(
          entry.check === null
            ? '      最近同命令检查：（无）'
            : `      最近同命令检查：${entry.check.matched ? '符合期望' : '不符合期望'}` +
                `（exit=${entry.check.exitCode}）  revision=${entry.check.revision}  at ${entry.check.occurredAt}`,
        );
      }
    }
    process.stdout.write(`${lines.join('\n')}\n`);
  },

  /** 绑定见证命令：只写 criterion.witness_set，不执行。 */
  async 'witness bind'(ctx, args) {
    const ref = args.positionals[0];
    const commandParts = args.positionals.slice(1);
    if (!ref || commandParts.length === 0) {
      fail(
        '用法：rdhub witness bind <节点> --criterion <条件 id> [--expect <n>] [--timeout <ms>] -- <命令...>',
      );
    }
    const criterionRef = flagString(args.flags, 'criterion');
    if (!criterionRef) fail('rdhub witness bind 需要 --criterion <条件 id>');
    const expectRaw = flagString(args.flags, 'expect');
    if (args.flags['expect'] !== undefined && expectRaw === undefined) {
      fail('--expect 需要退出码');
    }
    const expectedExitCode = expectRaw === undefined ? undefined : Number(expectRaw);
    if (
      expectedExitCode !== undefined &&
      (!Number.isInteger(expectedExitCode) || expectedExitCode < 0 || expectedExitCode > 255)
    ) {
      fail(`--expect 必须是 0–255 的整数：${expectRaw}`);
    }
    const timeoutRaw = flagString(args.flags, 'timeout');
    if (args.flags['timeout'] !== undefined && timeoutRaw === undefined) {
      fail('--timeout 需要毫秒数');
    }
    const timeoutMs = timeoutRaw === undefined ? undefined : Number(timeoutRaw);
    if (
      timeoutMs !== undefined &&
      (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000)
    ) {
      fail(`--timeout 必须是 1000–600000 的整数毫秒：${timeoutRaw}`);
    }

    const { project, state, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const criterionId = resolveCriterionRef(criteriaOfNode(state, node.id), criterionRef);
    const commandText = commandParts.map(shellQuotePart).join(' ');
    const result = await sendCommand(ctx, project.id, {
      type: 'set_criterion_witness',
      nodeId: node.id,
      criterionId,
      command: commandText,
      ...(expectedExitCode === undefined ? {} : { expectedExitCode }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    print({
      ok: true,
      node: node.name,
      criterionId,
      command: commandText,
      expectedExitCode: expectedExitCode ?? 0,
      timeoutMs: timeoutMs ?? WITNESS_DEFAULT_TIMEOUT_MS,
      revision: result.revision,
    });
  },

  /**
   * 显式执行已绑定的见证命令。
   *
   * 安全约束：只在用户明确调用 witness run 时执行，绝不自动触发；
   * 执行前逐条打印命令与期望；输出只保留尾部，超时由绑定决定。
   */
  async 'witness run'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) {
      fail('用法：rdhub witness run <节点> [--criterion <id>] [--dry-run] [--json]');
    }
    const dryRun = flagBool(args.flags, 'dry-run');
    const json = flagBool(args.flags, 'json');
    const { project, state, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const criteria = criteriaOfNode(state, node.id);
    const descriptions = new Map(
      criteria.map((criterion) => [criterion.id, criterion.description]),
    );
    const criterionRef = flagString(args.flags, 'criterion');
    const selectedCriterion =
      criterionRef === undefined ? undefined : resolveCriterionRef(criteria, criterionRef);
    const witnesses = projectWitnessesOrFail(state, node.id);
    const bound = witnesses.filter((entry) => entry.command !== null);
    const selected =
      selectedCriterion === undefined
        ? bound
        : bound.filter((entry) => entry.criterionId === selectedCriterion);

    if (selected.length === 0) {
      const reason =
        selectedCriterion === undefined
          ? '没有见证绑定'
          : `条件「${criterionRef}」没有见证绑定`;
      if (json) {
        print({
          ok: true,
          node: { id: node.id, name: node.name },
          dryRun,
          revision: state.project.revision,
          results: [],
          empty: reason,
        });
      } else {
        process.stdout.write(`（空态：${reason}）\n`);
        process.stdout.write(
          `绑定：rdhub witness bind ${node.name} --criterion <条件 id> -- <命令...>\n`,
        );
      }
      return;
    }

    const results: Array<Record<string, unknown>> = [];
    let lastRevision = state.project.revision;
    let unmatched = false;
    for (const entry of selected) {
      const description = descriptions.get(entry.criterionId) ?? '（条件已不存在）';
      const command = entry.command!;
      const expectedExitCode = entry.expectedExitCode ?? 0;
      const timeoutMs = entry.timeoutMs ?? WITNESS_DEFAULT_TIMEOUT_MS;
      if (json) {
        // JSON 模式下 stdout 只输出最终对象；执行前的逐条披露走 stderr。
        process.stderr.write(`见证：${description}（${entry.criterionId}）  命令：${command}\n`);
      } else {
        process.stdout.write(`见证：${description}（${entry.criterionId}）\n`);
        process.stdout.write(`  命令：${command}\n`);
        process.stdout.write(`  期望退出码：${expectedExitCode}  超时：${timeoutMs}ms\n`);
      }

      if (dryRun) {
        if (!json) process.stdout.write('  [dry-run] 不执行\n');
        results.push({
          criterionId: entry.criterionId,
          criterion: description,
          command,
          expectedExitCode,
          timeoutMs,
          executed: false,
          exitCode: null,
          matched: null,
          timedOut: false,
          durationMs: null,
          output: null,
          outputTruncated: false,
          revision: null,
        });
        continue;
      }

      const started = Date.now();
      const result = spawnSync(command, {
        shell: true,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      });
      const durationMs = Date.now() - started;
      const timedOut =
        (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ||
        result.signal === 'SIGTERM';
      const stdout = result.stdout ?? '';
      const stderr = result.stderr ?? '';
      const rawOutput = [stdout, stderr]
        .filter((part) => part.length > 0)
        .join(stdout.length > 0 && stderr.length > 0 ? '\n' : '');
      const errorText = result.error !== undefined && !timedOut ? `${result.error.message}\n` : '';
      const fullOutput = `${errorText}${rawOutput}`;
      const truncated = fullOutput.length > CHECK_OUTPUT_LIMIT;
      const output = truncated ? fullOutput.slice(-CHECK_OUTPUT_LIMIT) : fullOutput;
      const exitCode = typeof result.status === 'number' ? result.status : timedOut ? 124 : 1;
      const matched = exitCode === expectedExitCode;
      if (!matched) unmatched = true;

      const recorded = await sendCommand(ctx, project.id, {
        type: 'record_check',
        nodeId: node.id,
        criterionId: entry.criterionId,
        command,
        exitCode,
        ...(output.length === 0 ? {} : { output }),
        timedOut,
        durationMs,
      });
      lastRevision = recorded.revision;
      results.push({
        criterionId: entry.criterionId,
        criterion: description,
        command,
        expectedExitCode,
        timeoutMs,
        executed: true,
        exitCode,
        matched,
        timedOut,
        durationMs,
        output: output.length === 0 ? null : output,
        outputTruncated: truncated,
        revision: recorded.revision,
      });
      if (!json) {
        process.stdout.write(
          `  退出码：${exitCode}（${matched ? '符合期望' : timedOut ? '超时' : '不符合期望'}）` +
            `  耗时：${durationMs}ms  revision：${recorded.revision}\n`,
        );
        if (output.length > 0) {
          process.stdout.write(
            truncated ? `  输出（只保留尾部 ${CHECK_OUTPUT_LIMIT} 字符）：\n` : '  输出：\n',
          );
          process.stdout.write(`${output}\n`);
        }
      }
    }
    if (json) {
      print({
        ok: true,
        node: { id: node.id, name: node.name },
        dryRun,
        revision: lastRevision,
        results,
      });
    }
    if (unmatched) process.exitCode = 1;
  },

  async note(ctx, args) {
    const ref = args.positionals[0];
    const text = args.positionals.slice(1).join(' ').trim();
    if (!ref || !text) fail('用法：rdhub note <节点> <推进记录内容>');
    const { project, model } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const existing = Array.isArray(node.metadata['progressNotes'])
      ? (node.metadata['progressNotes'] as unknown[])
      : [];
    const result = await sendCommand(ctx, project.id, {
      type: 'update_node',
      nodeId: node.id,
      patch: {
        metadata: {
          ...node.metadata,
          progressNotes: [
            ...existing,
            { text, createdAt: new Date().toISOString() },
          ],
        },
      },
    });
    print({ ok: true, node: node.name, notes: existing.length + 1, revision: result.revision });
  },

  async 'evolve next'(ctx, args) {
    const { project, model, state } = await loadModel(ctx, args);
    const versionRef = flagString(args.flags, 'version');
    const versionId = versionRef ? resolveNode(model, versionRef).id : undefined;
    const suggestions = nextAdvances(state, versionId);
    if (flagBool(args.flags, 'json')) {
      print(suggestions);
      return;
    }
    if (suggestions.length === 0) {
      process.stdout.write('（暂无建议）\n');
      return;
    }
    for (const item of suggestions) {
      const target = item.nodeId ? state.items[item.nodeId]?.name ?? item.nodeId : '';
      process.stdout.write(`[${item.kind}] ${item.reason}${target ? ` → ${target}` : ''}\n`);
    }
    process.stdout.write(`项目：${project.name}\n`);
  },

  async 'evolve ready'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub evolve ready <版本> [--json]');
    const { model, state } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    const readiness = evaluateVersion(state, version.id);
    if (flagBool(args.flags, 'json')) {
      print(readiness);
      return;
    }
    process.stdout.write(`版本：${version.name}\n`);
    process.stdout.write(`预期：${readiness.expectation ?? '（未定义）'}\n`);
    process.stdout.write(
      `目标进度估算：${readiness.estimatedProgress === null ? '未知' : `${Math.round(readiness.estimatedProgress * 100)}%`}\n`,
    );
    process.stdout.write(`数字门槛：${readiness.progressComplete ? '已达终点' : '未达终点'}\n`);
    for (const note of readiness.notes) process.stdout.write(`  · ${note}\n`);
  },

  async goals(ctx, args) {
    const { state } = await loadModel(ctx, args);
    const goals = listGoals(state);
    if (flagBool(args.flags, 'json')) {
      print(goals);
      return;
    }
    if (goals.length === 0) {
      process.stdout.write('（暂无目标）\n');
      return;
    }
    for (const goal of goals) {
      const progress = goal.progress === null ? '?' : `${Math.round(goal.progress * 100)}%`;
      const scope = goal.scope === 'version' ? `版本 ${goal.versionId ?? ''}` : '长线';
      const kind = goal.kind === 'exploration' ? '探索' : '实现';
      const system = goal.systemId ? ` 系统=${goal.systemId}` : '';
      const items = goal.itemIds.length > 0 ? ` 事项=${goal.itemIds.join(',')}` : '';
      process.stdout.write(`${goal.id}  ${goal.name}  [${scope}/${kind}] ${progress}${system}${items}\n`);
      if (goal.content) process.stdout.write(`    ${goal.content}\n`);
    }
  },

  async 'goal add'(ctx, args) {
    const name = args.positionals[0];
    if (!name) fail('用法：rdhub goal add <名称> [--content <内容>] [--parent <目标>] [--scope version|longterm] [--version <版本>] [--items <事项,事项>]');
    const { project, model, state } = await loadModel(ctx, args);
    const scope = flagString(args.flags, 'scope') ?? 'longterm';
    if (scope !== 'version' && scope !== 'longterm') fail('--scope 只能是 version 或 longterm');
    const parentRef = flagString(args.flags, 'parent');
    const parentGoalId = parentRef ? resolveGoal(state, parentRef).id : null;
    const versionRef = flagString(args.flags, 'version');
    const versionId = versionRef ? resolveNode(model, versionRef).id : null;
    const systemRef = flagString(args.flags, 'system');
    const systemId = systemRef ? resolveNode(model, systemRef).id : null;
    const kind = flagString(args.flags, 'kind') ?? 'implementation';
    if (kind !== 'implementation' && kind !== 'exploration') fail('--kind 只能是 implementation 或 exploration');
    const items = (flagString(args.flags, 'items') ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .map((ref) => resolveNode(model, ref).id);
    const result = await sendCommand(ctx, project.id, {
      type: 'create_goal',
      parentGoalId,
      name,
      content: flagString(args.flags, 'content') ?? name,
      scope,
      versionId,
      systemId,
      kind,
      itemIds: items,
    });
    print({ ok: true, revision: result.revision });
  },

  async 'goal update'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub goal update <目标> [--name] [--content] [--scope] [--version] [--progress <0-100>] [--status <状态>] [--items <事项,事项>]');
    const { project, model, state } = await loadModel(ctx, args);
    const goal = resolveGoal(state, ref);
    const patch: Record<string, unknown> = {};
    const name = flagString(args.flags, 'name');
    const content = flagString(args.flags, 'content');
    const scope = flagString(args.flags, 'scope');
    if (name !== undefined) patch.name = name;
    if (content !== undefined) patch.content = content;
    if (scope !== undefined) {
      if (scope !== 'version' && scope !== 'longterm') fail('--scope 只能是 version 或 longterm');
      patch.scope = scope;
    }
    if (args.flags.version !== undefined) {
      const versionRef = flagString(args.flags, 'version');
      patch.versionId = versionRef ? resolveNode(model, versionRef).id : null;
    }
    if (args.flags.system !== undefined) {
      const systemRef = flagString(args.flags, 'system');
      patch.systemId = systemRef ? resolveNode(model, systemRef).id : null;
    }
    const kind = flagString(args.flags, 'kind');
    if (kind !== undefined) {
      if (kind !== 'implementation' && kind !== 'exploration') fail('--kind 只能是 implementation 或 exploration');
      patch.kind = kind;
    }
    const progress = flagString(args.flags, 'progress');
    if (progress !== undefined) {
      const value = Number(progress);
      if (!Number.isFinite(value) || value < 0 || value > 100) fail('--progress 应在 0~100');
      patch.progress = value / 100;
    }
    const status = flagString(args.flags, 'status');
    if (status !== undefined) {
      const allowed = ['draft', 'not_started', 'in_progress', 'review', 'completed', 'paused', 'cancelled'];
      if (!allowed.includes(status)) fail(`--status 只能是 ${allowed.join(' / ')}`);
      patch.status = status;
    }
    if (args.flags.items !== undefined) {
      patch.itemIds = (flagString(args.flags, 'items') ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((itemRef) => resolveNode(model, itemRef).id);
    }
    if (Object.keys(patch).length === 0) fail('未提供任何要更新的字段');
    const result = await sendCommand(ctx, project.id, {
      type: 'update_goal',
      goalId: goal.id,
      patch: patch as Extract<Command, { type: 'update_goal' }>['patch'],
    });
    print({ ok: true, goal: goal.name, revision: result.revision });
  },

  async 'goal rm'(ctx, args) {
    const ref = args.positionals[0];
    const reason = flagString(args.flags, 'reason');
    const removalKind = flagString(args.flags, 'removal-kind') ?? 'redirected';
    if (!ref || !reason) fail('用法：rdhub goal rm <目标> --reason <原因> [--removal-kind achieved|redirected]');
    if (removalKind !== 'achieved' && removalKind !== 'redirected') {
      fail('--removal-kind 只能是 achieved 或 redirected');
    }
    const { project, state } = await loadModel(ctx, args);
    const goal = resolveGoal(state, ref);
    const result = await sendCommand(ctx, project.id, {
      type: 'delete_goal',
      goalId: goal.id,
      reason,
      removalKind,
    });
    print({ ok: true, goal: goal.name, removalKind, revision: result.revision });
  },

  async 'goal estimate'(ctx, args) {
    const ref = args.positionals[0];
    if (!ref) fail('用法：rdhub goal estimate <目标>');
    const { state } = await loadModel(ctx, args);
    const goal = resolveGoal(state, ref);
    print(estimateGoalProgress(state, goal.id));
  },

  async 'goal link'(ctx, args) {
    const [goalRef, itemRef] = args.positionals;
    if (!goalRef || !itemRef) fail('用法：rdhub goal link <目标> <事项>');
    const { project, model, state } = await loadModel(ctx, args);
    const result = await sendCommand(ctx, project.id, {
      type: 'link_goal_item',
      goalId: resolveGoal(state, goalRef).id,
      nodeId: resolveNode(model, itemRef).id,
    });
    print({ ok: true, revision: result.revision });
  },

  async 'goal unlink'(ctx, args) {
    const [goalRef, itemRef] = args.positionals;
    if (!goalRef || !itemRef) fail('用法：rdhub goal unlink <目标> <事项>');
    const { project, model, state } = await loadModel(ctx, args);
    const result = await sendCommand(ctx, project.id, {
      type: 'unlink_goal_item',
      goalId: resolveGoal(state, goalRef).id,
      nodeId: resolveNode(model, itemRef).id,
    });
    print({ ok: true, revision: result.revision });
  },

  async active(ctx, args) {
    const [first, second, third] = args.positionals;
    const { project, model, state } = await loadModel(ctx, args);
    if (first === 'system') {
      if (!second || !third || !['on', 'off', 'clear'].includes(third)) {
        fail('用法：rdhub active system <事项> <系统> on|off|clear');
      }
      const node = resolveNode(model, second);
      const systemRef = third === 'clear' ? flagString(args.flags, 'system') : third;
      if (!systemRef) fail('clear 需要用 --system <系统> 指定要清除的系统');
      const system = resolveNode(model, systemRef);
      const active = third === 'clear' ? null : third === 'on';
      const result = await sendCommand(ctx, project.id, {
        type: 'set_item_active_in_system',
        nodeId: node.id,
        systemId: system.id,
        active,
        reason: flagString(args.flags, 'reason'),
      });
      const effective = isItemActive(state, node.id, active === null ? null : system.id);
      print({ ok: true, node: node.name, system: system.name, active, effective, revision: result.revision });
      return;
    }
    if (!first || (second !== 'on' && second !== 'off')) fail('用法：rdhub active <事项> on|off [--reason <原因>]');
    const node = resolveNode(model, first);
    const result = await sendCommand(ctx, project.id, {
      type: 'set_item_active',
      nodeId: node.id,
      active: second === 'on',
      reason: flagString(args.flags, 'reason'),
    });
    print({ ok: true, node: node.name, active: second === 'on', revision: result.revision });
  },

  async direction(ctx, args) {
    const text = args.positionals.join(' ').trim();
    const { project, state } = await loadModel(ctx, args);
    if (!text) {
      print(findExpectation(state, 'project', state.project.id) ?? { current: null, history: [] });
      return;
    }
    const result = await sendCommand(ctx, project.id, {
      type: 'set_project_direction',
      expectation: text,
      reason: flagString(args.flags, 'reason'),
    });
    print({ ok: true, revision: result.revision });
  },

  async record(ctx, args) {
    const ref = args.positionals[0];
    const text = args.positionals.slice(1).join(' ').trim();
    if (!ref || !text) fail('用法：rdhub record <节点> <内容> [--kind implementation|exploration] [--outcome] [--cognition] [--decision] [--delta <目标>=<0-100>]');
    const { project, model, state } = await loadModel(ctx, args);
    const node = resolveNode(model, ref);
    const kind = flagString(args.flags, 'kind') ?? 'implementation';
    if (kind !== 'implementation' && kind !== 'exploration') fail('--kind 只能是 implementation 或 exploration');
    const deltas = (flagString(args.flags, 'delta') ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const eq = entry.indexOf('=');
        if (eq < 1) fail('--delta 格式应为 <目标>=<0-100>');
        const goalRef = entry.slice(0, eq);
        const value = Number(entry.slice(eq + 1));
        if (!Number.isFinite(value) || value < 0 || value > 100) fail('--delta 百分比应在 0~100');
        const goal = listGoals(state).find((item) => item.id === goalRef || item.name === goalRef);
        if (!goal) fail(`找不到目标「${goalRef}」`);
        return {
          goalId: goal.id,
          goalName: goal.name,
          goalContent: goal.content,
          before: goal.progress,
          after: value / 100,
        };
      });
    const result = await sendCommand(ctx, project.id, {
      type: 'add_progress_record',
      nodeId: node.id,
      kind,
      content: text,
      outcome: flagString(args.flags, 'outcome'),
      cognition: flagString(args.flags, 'cognition'),
      decisions: flagString(args.flags, 'decision'),
      goalDeltas: deltas,
    });
    print({ ok: true, node: node.name, records: listProgressRecords(state).length + 1, revision: result.revision });
  },

  async records(ctx, args) {
    const { state } = await loadModel(ctx, args);
    let records = listProgressRecords(state);
    const nodeRef = flagString(args.flags, 'node');
    if (nodeRef) {
      const { model } = await loadModel(ctx, args);
      const node = resolveNode(model, nodeRef);
      records = records.filter((record) => record.nodeId === node.id);
    }
    if (flagBool(args.flags, 'json')) {
      print(records);
      return;
    }
    for (const record of records) {
      process.stdout.write(`${record.createdAt}  [${record.kind}]  ${record.content}\n`);
      if (record.cognition) process.stdout.write(`    认知：${record.cognition}\n`);
      if (record.decisions) process.stdout.write(`    决策：${record.decisions}\n`);
    }
  },

  async expect(ctx, args) {
    const ref = args.positionals[0];
    const text = args.positionals.slice(1).join(' ').trim();
    if (!ref) fail('用法：rdhub expect <版本> [预期] [--reason <原因>]');
    const { project, model, state } = await loadModel(ctx, args);
    const version = resolveNode(model, ref);
    if (!text) {
      const expectation = findExpectation(state, 'version', version.id);
      print(expectation ?? { versionId: version.id, current: null, history: [] });
      return;
    }
    const result = await sendCommand(ctx, project.id, {
      type: 'set_version_expectation',
      versionId: version.id,
      expectation: text,
      reason: flagString(args.flags, 'reason'),
    });
    print({ ok: true, version: version.name, revision: result.revision });
  },

  async local(ctx, args) {
    const projectId = resolveLocalProjectId(ctx, args);
    print({ projectId, file: localFilePath(), ...getLocalProject(projectId) });
  },

  async 'local path'(ctx, args) {
    const projectId = resolveLocalProjectId(ctx, args);
    const value = flagString(args.flags, 'path') ?? args.positionals[0];
    if (!value) {
      print({ projectId, localPath: getLocalProject(projectId).localPath ?? null });
      return;
    }
    print({ ok: true, projectId, localPath: setLocalPath(projectId, value) });
  },

  async 'local docs'(ctx, args) {
    const projectId = resolveLocalProjectId(ctx, args);
    print({ projectId, docs: getLocalProject(projectId).localDocs });
  },

  async 'local docs add'(ctx, args) {
    const projectId = resolveLocalProjectId(ctx, args);
    const path = args.positionals[0];
    if (!path) fail('用法：rdhub local docs add <路径> [--title <标题>]');
    print({ ok: true, doc: addLocalDoc(projectId, path, flagString(args.flags, 'title')) });
  },

  async 'local docs rm'(ctx, args) {
    const projectId = resolveLocalProjectId(ctx, args);
    const path = args.positionals[0];
    if (!path) fail('用法：rdhub local docs rm <路径>');
    print({ ok: true, removed: removeLocalDoc(projectId, path) });
  },

  async 'local docs scan'(ctx, args) {
    const dir = args.positionals[0];
    if (!dir) fail('用法：rdhub local docs scan <目录>');
    print({ directory: dir, files: scanMarkdown(dir) });
  },

  async 'local docs import'(ctx, args) {
    const projectId = resolveLocalProjectId(ctx, args);
    const dir = args.positionals[0];
    if (!dir) fail('用法：rdhub local docs import <目录>');
    print({ ok: true, projectId, added: addLocalDocs(projectId, scanMarkdown(dir)) });
  },

  async 'local resolve'(ctx, args) {
    const projectId = resolveLocalProjectId(ctx, args);
    const uri = args.positionals[0];
    if (!uri) fail('用法：rdhub local resolve <repo://相对路径>');
    print(resolveRepoUri(projectId, uri));
  },

  async 'local clear-remote'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    const state = await ctx.client.getState(project.id);
    const root = state.items[state.project.rootId];
    const metadata = { ...(root?.metadata ?? {}) };
    if (!('localPath' in metadata)) {
      print({ ok: true, changed: false, reason: '远端没有 metadata.localPath' });
      return;
    }
    delete metadata.localPath;
    const result = await sendCommand(ctx, project.id, {
      type: 'update_node',
      nodeId: state.project.rootId,
      patch: { metadata },
    });
    print({ ok: true, changed: true, revision: result.revision });
  },

  async 'ds import'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub ds import <JSON文件>');
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) fail('导入文件必须是数据结构数组');
    const seen = new Set((await ctx.client.listDataStructures(project.id)).map((item) => item.name));
    let imported = 0;
    let skipped = 0;
    for (const row of parsed) {
      const value = row as { name?: string };
      if (!value?.name || seen.has(value.name)) {
        skipped += 1;
        continue;
      }
      await ctx.client.createDataStructure(project.id, value as never);
      seen.add(value.name);
      imported += 1;
    }
    print({ ok: true, imported, skipped });
  },

  async 'scenario list'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    print(await ctx.client.listExperienceScenarios(project.id, flagString(args.flags, 'version')));
  },

  async 'scenario import'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub scenario import <JSON文件>');
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) fail('导入文件必须是体验场景数组');
    const existing = await ctx.client.listExperienceScenarios(project.id);
    const seen = new Set(existing.map((item) => `${item.versionId}|${item.title}`));
    let imported = 0;
    let skipped = 0;
    for (const row of parsed) {
      const value = row as ExperienceScenarioInput;
      const key = `${value.versionId}|${value.title}`;
      if (!value?.title || !value?.versionId || seen.has(key)) {
        skipped += 1;
        continue;
      }
      await ctx.client.createExperienceScenario(project.id, value);
      seen.add(key);
      imported += 1;
    }
    print({ ok: true, imported, skipped });
  },

  async 'scenario rm'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    const id = args.positionals[0];
    if (!id) fail('用法：rdhub scenario rm <id>');
    await ctx.client.deleteExperienceScenario(project.id, id);
    print({ ok: true, removed: id });
  },

  async 'scenario update'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    const id = args.positionals[0];
    const file = args.positionals[1];
    if (!id || !file) fail('用法：rdhub scenario update <id> <JSON文件>');
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail('更新文件必须是体验场景对象');
    }
    print(await ctx.client.updateExperienceScenario(project.id, id, parsed as Partial<ExperienceScenarioInput>));
  },

  async 'qa list'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    print(await ctx.client.listVersionQa(project.id, flagString(args.flags, 'version')));
  },

  async 'qa add'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    const question = args.positionals[0];
    if (!question) fail('用法：rdhub qa add <问题> --answer <答案> [--version <版本id>] [--ref <关联>] [--confirmed]');
    const versionId = flagString(args.flags, 'version');
    if (!versionId) fail('请用 --version 指定版本 id（可先用 rdhub versions 查看）');
    const input: VersionQaInput = {
      versionId,
      question,
      answer: flagString(args.flags, 'answer') ?? '',
      relatedRef: flagString(args.flags, 'ref') ?? '',
      confirmed: flagBool(args.flags, 'confirmed'),
    };
    print(await ctx.client.createVersionQa(project.id, input));
  },

  async 'qa confirm'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    const id = args.positionals[0];
    if (!id) fail('用法：rdhub qa confirm <id> [--undo]');
    const confirmed = !flagBool(args.flags, 'undo');
    print(await ctx.client.updateVersionQa(project.id, id, { confirmed }));
  },

  async 'qa rm'(ctx, args) {
    const project = await resolveProjectRef(ctx, args);
    const id = args.positionals[0];
    if (!id) fail('用法：rdhub qa rm <id>');
    await ctx.client.deleteVersionQa(project.id, id);
    print({ ok: true, id });
  },

  async events(ctx, args) {
    const { project } = await loadModel(ctx, args);
    print(await ctx.client.events(project.id, flagNumber(args.flags, 'limit') ?? 50));
  },

  async export(ctx, args) {
    const { project } = await loadModel(ctx, args);
    const data = await ctx.client.exportProject(project.id);
    const out = flagString(args.flags, 'out');
    if (out) {
      writeFileSync(out, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      print({ ok: true, out });
      return;
    }
    print(data);
  },

  async import(ctx, args) {
    const file = args.positionals[0];
    if (!file) fail('用法：rdhub import <文件>');
    const { project } = await loadModel(ctx, args);
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    print(await ctx.client.importProject(project.id, data));
  },

  async mcp(ctx, args) {
    const ref =
      flagString(args.flags, 'project') ??
      process.env['RDHUB_PROJECT'] ??
      ctx.config.currentProject;
    if (!ref) {
      fail('mcp 需要项目：--project <id|名称>、RDHUB_PROJECT 或先运行 rdhub use <项目>');
    }
    const projects = await ctx.client.listProjects();
    const project = resolveProject(projects, ref);
    process.stderr.write(`rdhub mcp：已绑定项目 ${project.name}（${project.id}）\n`);
    await runMcpServer({ backend: createHubAgentBackend(ctx.client, project.id) });
  },
};

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(`${HELP}\n`);
    return;
  }

  const args = parseArgv(argv);
  const [first, second, third] = args.positionals;

  // 多段命令：project create / dep add / local docs add
  let key = first ?? '';
  const twoWordPrefixes = new Set(['project', 'dep', 'local', 'migrate', 'criterion', 'goal', 'evolve', 'ds', 'scenario', 'qa', 'plan', 'draft', 'replan', 'assumption', 'change', 'inquiry', 'align', 'scope', 'acceptance', 'promise', 'audit']);
  if (twoWordPrefixes.has(first ?? '') && second) {
    key = `${first} ${second}`;
  }
  // decide 默认是单段只读命令；decide record / resolve / context / draft / propose 才是子命令。
  if (
    first === 'decide' &&
    (second === 'record' ||
      second === 'resolve' ||
      second === 'context' ||
      second === 'draft' ||
      second === 'propose')
  ) {
    key = `decide ${second}`;
  }
  // align 默认是单段命令（align <版本>）；只有 align record / align repair 才是两段子命令。
  if (
    first === 'align' &&
    second !== undefined &&
    second !== 'record' &&
    second !== 'repair'
  ) {
    key = 'align';
  }
  // scope 默认是单段命令（scope [<版本>]）；只有 scope record 才是子命令。
  if (first === 'scope' && second !== undefined && second !== 'record') {
    key = 'scope';
  }
  // work 默认是单段命令（work <事项>）；只有 work close / work contract / work ack 才是子命令。
  if (first === 'work' && (second === 'close' || second === 'contract' || second === 'ack')) {
    key = `work ${second}`;
  }
  // work assign / work submit 同样是子命令；单独判断，保持既有分支不变。
  if (first === 'work' && (second === 'assign' || second === 'submit')) {
    key = `work ${second}`;
  }
  // work claim / release / leases 是租约子命令；默认 work <事项> 保持不变。
  if (
    first === 'work' &&
    (second === 'claim' || second === 'release' || second === 'leases')
  ) {
    key = `work ${second}`;
  }
  // parallel 默认是只读波次视图（parallel <版本>）；claim / release 是整批租约子命令。
  if (first === 'parallel' && (second === 'claim' || second === 'release')) {
    key = `parallel ${second}`;
  }
  // parallel context 只读，parallel propose 只记录提案；都不直接改领域状态。
  if (first === 'parallel' && (second === 'context' || second === 'propose')) {
    key = `parallel ${second}`;
  }
  // shift context / report 只读，shift check 只预演，shift start 只成案；都不直接执行内嵌命令。
  if (
    first === 'shift' &&
    (second === 'context' ||
      second === 'report' ||
      second === 'check' ||
      second === 'start')
  ) {
    key = `shift ${second}`;
  }
  // capture 默认是单段只读命令（capture <事项>）；只有 capture propose 才是写入子命令。
  if (first === 'capture' && second === 'propose') key = 'capture propose';
  // ask 默认是单段只读命令（ask <文本>）；只有 ask propose 才是写入子命令。
  if (first === 'ask' && second === 'propose') key = 'ask propose';
  // experience 默认是单段只读命令（experience <版本>）；只有 experience propose 才是写入子命令。
  if (first === 'experience' && second === 'propose') key = 'experience propose';
  // cover 默认是单段只读命令（cover <版本>）；cover context / cover propose 才是子命令。
  if (first === 'cover' && (second === 'context' || second === 'propose')) {
    key = `cover ${second}`;
  }
  // requirement 默认是单段只读命令（requirement <版本>）；只有 requirement propose 才是写入子命令。
  if (first === 'requirement' && second === 'propose') key = 'requirement propose';
  // source 默认是单段只读命令（source [--json]）；add / show / context / coverage / propose 才是子命令。
  if (
    first === 'source' &&
    (second === 'add' ||
      second === 'show' ||
      second === 'context' ||
      second === 'coverage' ||
      second === 'propose')
  ) {
    key = `source ${second}`;
  }
  // policy 默认是单段只读命令（policy <版本|事项>）；只有 policy record 才是写入子命令。
  if (first === 'policy' && second === 'record') key = 'policy record';
  // report 没有单段命令：record 写入，list / show 只读历史。
  if (first === 'report' && (second === 'record' || second === 'list' || second === 'show')) {
    key = `report ${second}`;
  }
  // authority 默认是单段只读命令（authority [--json]）；record / check / preview 才是子命令。
  if (
    first === 'authority' &&
    (second === 'record' || second === 'check' || second === 'preview')
  ) {
    key = `authority ${second}`;
  }
  // round start / open / show / close / finish 是子命令；没有单段 round 命令。
  if (
    first === 'round' &&
    (second === 'start' ||
      second === 'open' ||
      second === 'show' ||
      second === 'close' ||
      second === 'finish')
  ) {
    key = `round ${second}`;
  }
  // challenge 默认是单段只读命令（challenge <事项>）；challenge record / context / plan / propose 才是子命令。
  if (
    first === 'challenge' &&
    (second === 'record' || second === 'context' || second === 'plan' || second === 'propose')
  ) {
    key = `challenge ${second}`;
  }
  // verify 默认是单段只读命令（verify <事项>）；record / context / draft / propose 才是子命令。
  if (
    first === 'verify' &&
    (second === 'record' || second === 'context' || second === 'draft' || second === 'propose')
  ) {
    key = `verify ${second}`;
  }
  // reality 默认是单段只读命令（reality <版本>）；declare 写入，git 归属是本地只读子命令，
  // context 只读，propose 只记录提案。
  if (first === 'reality' && second === 'declare') key = 'reality declare';
  if (first === 'reality' && second === 'git') key = 'reality git';
  if (first === 'reality' && second === 'context') key = 'reality context';
  if (first === 'reality' && second === 'propose') key = 'reality propose';
  // learn 默认是单段只读命令（learn [<版本>]）；只有 learn propose 才是写入子命令。
  if (first === 'learn' && second === 'propose') key = 'learn propose';
  // memory 默认是单段只读命令；memory add / memory retract / review / propose 才是写入 / 子命令。
  if (
    first === 'memory' &&
    (second === 'add' ||
      second === 'retract' ||
      second === 'review' ||
      second === 'propose')
  ) {
    key = `memory ${second}`;
  }
  // finding 默认是单段只读命令；只有 finding resolve 才是处置子命令。
  if (first === 'finding' && second === 'resolve') key = 'finding resolve';
  // judge 默认是单段只读命令；只有 judge propose 才是写入子命令。
  if (first === 'judge' && second === 'propose') key = 'judge propose';
  // judge delivery 是版本判断；其后的 propose 由处理器自己分派。
  if (first === 'judge' && second === 'delivery') key = 'judge delivery';
  // mission 默认是单段命令（mission <版本>）；只有 mission plan 才是变更集子命令。
  if (first === 'mission' && second === 'plan') key = 'mission plan';
  // witness 默认是单段只读命令（witness <节点>）；bind / run 才是子命令。
  if (first === 'witness' && (second === 'bind' || second === 'run')) key = `witness ${second}`;
  // active <事项> on|off 的第二个参数是事项名，只有 active system 才是双段命令。
  if (first === 'active' && second === 'system') key = 'active system';
  if (first === 'local' && second === 'docs' && ['add', 'rm', 'scan', 'import'].includes(third ?? '')) {
    key = `local docs ${third}`;
  }
  // case 默认是单段只读案件；case apply 才是一次显式裁决。
  if (first === 'case' && second === 'apply') key = 'case apply';
  // inception context / draft / check 是只读投影，inception propose 是组合写路径；inception 没有单段命令。
  if (first === 'inception' && second === 'context') key = 'inception context';
  if (first === 'inception' && second === 'draft') key = 'inception draft';
  if (first === 'inception' && second === 'check') key = 'inception check';
  if (first === 'inception' && second === 'propose') key = 'inception propose';
  const handler = handlers[key];
  if (!handler || !key) fail(`未知命令：${argv.join(' ')}\n${HELP}`);

  args.positionals = args.positionals.slice(key.split(' ').length);

  const config = loadConfig();
  const client = new HubClient({
    apiUrl: config.apiUrl,
    token: config.token,
    cookie: config.cookie,
  });
  await handler({ client, config }, args);
}

main().catch((error: unknown) => {
  if (error instanceof HubError) {
    const wantsJson = process.argv.some((arg) => arg === '--json' || arg.startsWith('--json='));
    process.stderr.write(
      error.code === 'APPROVAL_REQUIRED' && !wantsJson
        ? `${renderApprovalRequired(error)}\n`
        : `${JSON.stringify({ ok: false, error: { code: error.code, message: error.message, details: error.details } }, null, 2)}\n`,
    );
    const exit = error.code === 'USAGE' ? 2 : error.status === 401 ? 3 : 1;
    process.exitCode = exit;
    return;
  }
  process.stderr.write(`${JSON.stringify({ ok: false, error: { code: 'INTERNAL', message: String(error) } }, null, 2)}\n`);
  process.exitCode = 1;
});
