import { useMemo, useState } from 'react';
import {
  ASK_FACT_SECTION_IDS,
  buildAskContext,
  buildAskProposalCommand,
  createSystemContext,
  parseAnswerDraft,
  type AnswerDraft,
  type AskContext,
  type AskFact,
  type AskFactSectionId,
  type AskSection,
  type BuildAskProposalResult,
  type ProjectState,
} from '@project-engine/core';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime } from '../lib/format';
import { copyText, type PageProps } from './shared';

/**
 * 问项目页。
 *
 * 事实包、引用校验、提案命令全部来自 packages/core：
 * - buildAskContext 生成与 CLI 相同的 ask-context/v1；
 * - parseAnswerDraft / buildAskProposalCommand 解析并校验 answer-draft/v1；
 * - 唯一写入路径是页面提交 core 生成的 record_proposal，经 onRunCommands 落库。
 * 页面只负责输入、分节展示与调用，不在这里重算事实、分类、引用或命令规则。
 */

export const ASK_SECTION_TITLES: Readonly<Record<AskFactSectionId, string>> = {
  entities: '实体',
  focus: '焦点',
  blocking: '阻塞',
  pending: '待决事项',
  evidence: '证据与检查',
  changes: '最近改动',
  events: '相关事件',
  memory: '记忆',
};

export interface AskSectionView {
  id: AskFactSectionId;
  title: string;
  section: AskSection;
  empty: boolean;
  /** 截断时的显式提示；未截断为 null。 */
  truncation: string | null;
}

/** 固定分节顺序：数组顺序就是 ASK_FACT_SECTION_IDS 的顺序。 */
export function askSectionViews(context: AskContext): AskSectionView[] {
  return ASK_FACT_SECTION_IDS.map((id) => {
    const section = context[id];
    return {
      id,
      title: ASK_SECTION_TITLES[id],
      section,
      empty: section.facts.length === 0,
      truncation: section.truncated
        ? `已截断：truncated=${section.truncated} originalLength=${section.originalLength} keptLength=${section.keptLength}（每节上限 ${section.limit}）`
        : null,
    };
  });
}

export interface AskPackSummary {
  factCount: number;
  empty: boolean;
  truncated: AskFactSectionId[];
  unknownCodes: string[];
}

/** 只汇总 core 已经给出的分节计数与未知项，不重新判断匹配。 */
export function askPackSummary(context: AskContext): AskPackSummary {
  const views = askSectionViews(context);
  const factCount = views.reduce((sum, view) => sum + view.section.facts.length, 0);
  return {
    factCount,
    empty: factCount === 0,
    truncated: views.filter((view) => view.section.truncated).map((view) => view.id),
    unknownCodes: context.unknown.map((entry) => entry.code),
  };
}

/** 事实包里的全部事实，按固定分节顺序；只用于把 claim 引用对应回事实。 */
export function askFacts(context: AskContext): AskFact[] {
  const facts: AskFact[] = [];
  for (const id of ASK_FACT_SECTION_IDS) facts.push(...context[id].facts);
  return facts;
}

/** 可复制的问答上下文：与 CLI 的人读分节一致，同一 context 永远得到同一文本。 */
export function renderAskContextText(context: AskContext): string {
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
  for (const view of askSectionViews(context)) {
    lines.push('');
    lines.push(
      `${view.title}：${view.section.originalLength} 条${
        view.section.truncated
          ? `（已截断，keptLength ${view.section.keptLength}/${view.section.limit}）`
          : ''
      }`,
    );
    if (view.section.facts.length === 0) {
      lines.push('  （无）');
      continue;
    }
    for (const entry of view.section.facts) {
      lines.push(
        `  - ${entry.id}  ${entry.label}${entry.status === null ? '' : `  状态=${entry.status}`}`,
      );
      if (entry.detail !== null) lines.push(`      ${entry.detail}`);
    }
  }
  lines.push('');
  lines.push(`未知：${context.unknown.length} 条`);
  if (context.unknown.length === 0) lines.push('  （无）');
  for (const entry of context.unknown) lines.push(`  - ${entry.code}  ${entry.message}`);
  lines.push('');
  lines.push(`提示：${context.hints.length} 条`);
  for (const hint of context.hints) lines.push(`  - [${hint.severity}] ${hint.code}  ${hint.message}`);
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
  lines.push(
    `路由：${context.route.recommended ?? '（无建议）'} · ${context.route.explanation}`,
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 回答草案校验：解析 / 事实包 / 提案命令全部交给 core
// ---------------------------------------------------------------------------

export interface AskClaimCitationView {
  id: string;
  /** 在本次事实包里找到的事实；悬空引用为 null。 */
  fact: AskFact | null;
  /** 由 core 的 unknown_fact finding 判定，而不是页面自己比对。 */
  dangling: boolean;
  /** 由 core 的 stale_fact finding 判定：事实仍在，但回答基线已变化。 */
  stale: boolean;
}

export interface AskClaimView {
  index: number;
  text: string;
  citations: AskClaimCitationView[];
  findingCodes: string[];
}

export interface AskBaselineView {
  /** 草案声明的回答基线；缺失时 Web 入口直接报草案错误。 */
  baseRevision: number;
  /** 草案 action.expectedRevision；未声明为 null（core 按当前 revision 预演）。 */
  expectedRevision: number | null;
  currentRevision: number;
  /** 任一种基线过期（stale_answer 或 plan 的 baseline_stale）。 */
  stale: boolean;
  /** 回答基线过期：core 的 stale_answer。 */
  staleAnswer: boolean;
}

export type AskDraftCheck =
  | { kind: 'json-error'; message: string }
  | { kind: 'draft-error'; message: string }
  | { kind: 'context-error'; message: string }
  | { kind: 'build-error'; message: string }
  | {
      kind: 'checked';
      draft: AnswerDraft;
      context: AskContext;
      result: BuildAskProposalResult;
      claims: AskClaimView[];
      baseline: AskBaselineView;
      /** 所有被 core 判为 unknown_fact 的引用 id，去重保序。 */
      unknownCitations: string[];
      /** 所有被 core 判为 stale_fact 的引用 id，去重保序。 */
      staleCitations: string[];
    };

function errorMessage(caught: unknown): string {
  if (caught instanceof Error) {
    const code = (caught as { code?: unknown }).code;
    return typeof code === 'string' ? `${code}：${caught.message}` : caught.message;
  }
  return String(caught);
}

/**
 * 校验回答草案。
 *
 * 顺序与 CLI ask propose 一致：JSON → answer-draft/v1 结构 → 同一问题的事实包 →
 * record_proposal 编译。返回的 claim 视图只做 id → 事实的展示映射，
 * 悬空引用与基线过期都以 core findings 为准。
 */
export function checkAskDraft(input: {
  state: ProjectState;
  draftText: string;
  proposalId: string;
  actorId: string;
}): AskDraftCheck {
  const { state, draftText, proposalId, actorId } = input;

  let value: unknown;
  try {
    value = JSON.parse(draftText);
  } catch (caught) {
    return { kind: 'json-error', message: `回答草案不是合法 JSON：${errorMessage(caught)}` };
  }

  let draft: AnswerDraft;
  try {
    draft = parseAnswerDraft(value);
  } catch (caught) {
    return { kind: 'draft-error', message: errorMessage(caught) };
  }

  let context: AskContext;
  try {
    context = buildAskContext(state, draft.question, {
      generatedAt: state.project.updatedAt,
    });
  } catch (caught) {
    return { kind: 'context-error', message: errorMessage(caught) };
  }

  let result: BuildAskProposalResult;
  try {
    result = buildAskProposalCommand(
      state,
      { draft, proposalId, generatedAt: state.project.updatedAt },
      createSystemContext({ actor: { id: actorId, type: 'user' } }),
    );
  } catch (caught) {
    return { kind: 'build-error', message: errorMessage(caught) };
  }

  const factsById = new Map(askFacts(context).map((fact) => [fact.id, fact]));
  const danglingByClaim = new Map<number, Set<string>>();
  const staleByClaim = new Map<number, Set<string>>();
  for (const finding of result.findings) {
    if (finding.claimIndex === null || finding.citation === null) continue;
    if (finding.code === 'unknown_fact') {
      const citations = danglingByClaim.get(finding.claimIndex) ?? new Set<string>();
      citations.add(finding.citation);
      danglingByClaim.set(finding.claimIndex, citations);
    }
    if (finding.code === 'stale_fact') {
      const citations = staleByClaim.get(finding.claimIndex) ?? new Set<string>();
      citations.add(finding.citation);
      staleByClaim.set(finding.claimIndex, citations);
    }
  }

  const claims: AskClaimView[] = draft.claims.map((claim, index) => ({
    index,
    text: claim.text,
    citations: claim.citations.map((id) => ({
      id,
      fact: factsById.get(id) ?? null,
      dangling: danglingByClaim.get(index)?.has(id) ?? false,
      stale: staleByClaim.get(index)?.has(id) ?? false,
    })),
    findingCodes: result.findings
      .filter((finding) => finding.claimIndex === index)
      .map((finding) => finding.code),
  }));

  const expectedRevision = draft.action?.expectedRevision ?? null;
  const staleAnswer = result.findings.some((finding) => finding.code === 'stale_answer');
  return {
    kind: 'checked',
    draft,
    context,
    result,
    claims,
    baseline: {
      baseRevision: draft.baseRevision,
      expectedRevision,
      currentRevision: state.project.revision,
      stale: staleAnswer || result.findings.some((finding) => finding.code === 'baseline_stale'),
      staleAnswer,
    },
    unknownCitations: [
      ...new Set(
        claims.flatMap((claim) =>
          claim.citations.filter((citation) => citation.dangling).map((citation) => citation.id),
        ),
      ),
    ],
    staleCitations: [
      ...new Set(
        claims.flatMap((claim) =>
          claim.citations.filter((citation) => citation.stale).map((citation) => citation.id),
        ),
      ),
    ],
  };
}

/** 提案 id：与 CLI 一样是写入身份，不是事实 id；随机不可用时显式失败。 */
export function newAskProposalId(): string {
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') {
    throw new Error('当前环境不支持 crypto.randomUUID，无法生成提案 id');
  }
  return `proposal:${crypto.randomUUID()}`;
}

// ---------------------------------------------------------------------------
// 展示
// ---------------------------------------------------------------------------

const NONE = '（无）';

function FactList({ facts }: { facts: readonly AskFact[] }) {
  return (
    <ul className="plan-diff-list">
      {facts.map((fact) => (
        <li key={fact.id} className="plan-diff-entry">
          <div className="plan-diff-entry-body">
            <div className="plan-diff-entry-title">
              <strong>{fact.label}</strong>
              <code>{fact.id}</code>
            </div>
            <p className="muted small">
              来源：{fact.kind}
              {fact.status === null ? '' : ` · 状态：${fact.status}`}
              {fact.detail === null ? '' : ` · ${fact.detail}`}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function CheckResult({
  check,
  currentRevision,
  busy,
  onSubmit,
}: {
  check: AskDraftCheck;
  currentRevision: number;
  busy: boolean;
  onSubmit: () => void;
}) {
  if (check.kind !== 'checked') {
    return <p className="notice notice-warn">{check.message}</p>;
  }

  const { result, baseline } = check;
  const submission = result.ok
    ? {
        command: result.command,
        proposalId: result.proposalId,
        commands: result.commands.length,
        diff: result.diff,
      }
    : null;

  return (
    <div className="ask-check">
      <p className={result.ok ? 'notice notice-ok' : 'notice notice-warn'}>
        {result.ok
          ? `校验通过：可记录为提案（blocking ${result.blocking} / warning ${result.warning}）`
          : `校验未通过：blocking ${result.blocking} / warning ${result.warning}；修正后重新校验`}
      </p>
      <p className="muted small">
        基线：回答 baseRevision {baseline.baseRevision} · 提案 expectedRevision{' '}
        {baseline.expectedRevision ?? `未声明（按当前 revision ${baseline.currentRevision}）`} ·
        当前 revision {baseline.currentRevision}
        {!baseline.staleAnswer && baseline.stale
          ? ' · baseline_stale：提案基线已过期，请基于当前 revision 重新生成'
          : ''}
      </p>
      {baseline.staleAnswer ? (
        <p className="notice notice-warn">
          stale_answer：回答基线 {baseline.baseRevision} 与当前 revision{' '}
          {baseline.currentRevision} 不一致，请重新生成回答后再提交。
        </p>
      ) : null}
      {result.revision !== currentRevision ? (
        <p className="notice notice-warn">
          校验结果基于 revision {result.revision}，当前已是 {currentRevision}：请重新校验后再提交。
        </p>
      ) : null}

      <h3>claim → 引用事实</h3>
      {check.claims.length === 0 ? (
        <p className="muted small">{NONE}</p>
      ) : (
        check.claims.map((claim) => (
          <div key={claim.index} className="ask-claim">
            <p>
              <strong>claim {claim.index + 1}</strong>：{claim.text.length === 0 ? '（空）' : claim.text}
            </p>
            {claim.citations.length === 0 ? (
              <p className="muted small">（没有引用）</p>
            ) : (
              <ul className="plan-diff-list">
                {claim.citations.map((citation) => (
                  <li key={citation.id} className="plan-diff-entry">
                    <div className="plan-diff-entry-body">
                      <div className="plan-diff-entry-title">
                        <code>{citation.id}</code>
                        <strong>
                          {citation.dangling
                            ? '悬空引用'
                            : citation.stale
                              ? '事实已变化'
                              : citation.fact?.kind ?? '未知'}
                        </strong>
                      </div>
                      <p className="muted small">
                        {citation.fact === null
                          ? '不在本次事实包中'
                          : `${citation.fact.label}${citation.fact.detail === null ? '' : ` · ${citation.fact.detail}`}`}
                        {citation.stale ? ' · stale_fact：回答基线之后可能已变化' : ''}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {claim.findingCodes.length === 0 ? null : (
              <p className="muted small">问题：{claim.findingCodes.join('、')}</p>
            )}
          </div>
        ))
      )}

      {check.unknownCitations.length === 0 ? null : (
        <p className="notice notice-warn">悬空引用：{check.unknownCitations.join('、')}</p>
      )}
      {check.staleCitations.length === 0 ? null : (
        <p className="notice notice-warn">
          stale_fact（事实仍在但基线已变化）：{check.staleCitations.join('、')}
        </p>
      )}

      <h3>findings（{result.findings.length}）</h3>
      {result.findings.length === 0 ? (
        <p className="muted small">{NONE}</p>
      ) : (
        <ul className="plan-diff-list">
          {result.findings.map((finding, index) => (
            <li
              key={`${finding.code}-${finding.claimIndex ?? 'plan'}-${finding.citation ?? ''}-${finding.commandIndex ?? ''}-${index}`}
              className="plan-diff-entry"
            >
              <div className="plan-diff-entry-body">
                <div className="plan-diff-entry-title">
                  <strong>
                    [{finding.severity}] {finding.code}
                  </strong>
                  {finding.claimIndex === null ? null : <code>claim {finding.claimIndex + 1}</code>}
                  {finding.citation === null ? null : <code>{finding.citation}</code>}
                  {finding.commandIndex === null ? null : (
                    <code>命令 {finding.commandIndex + 1}</code>
                  )}
                </div>
                <p className="muted small">{finding.message}</p>
              </div>
            </li>
          ))}
        </ul>
      )}

      {submission === null ? null : (
        <>
          <p className="muted small">
            将提交：record_proposal · 提案 {submission.proposalId} · 命令 {submission.commands} 条 ·
            diff +{submission.diff.added} ~{submission.diff.updated} -{submission.diff.removed}
          </p>
          <button type="button" className="primary" onClick={onSubmit} disabled={busy}>
            {busy ? '提交中…' : '提交提案'}
          </button>
        </>
      )}
    </div>
  );
}

export function AskPage({ workspace, me, query, onQuery, onRunCommands }: PageProps) {
  const state = workspace.service.state;
  const [question, setQuestion] = useState('');
  const [draftText, setDraftText] = useState('');
  const [check, setCheck] = useState<AskDraftCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const contextResult = useMemo(() => {
    if (question.trim().length === 0) return { kind: 'empty' as const };
    try {
      return {
        kind: 'ready' as const,
        context: buildAskContext(state, question, { generatedAt: state.project.updatedAt }),
      };
    } catch (caught) {
      return { kind: 'error' as const, message: errorMessage(caught) };
    }
  }, [state, question]);

  const context = contextResult.kind === 'ready' ? contextResult.context : null;
  const summary = context === null ? null : askPackSummary(context);
  const sections = context === null ? [] : askSectionViews(context);
  const contextText = context === null ? '' : renderAskContextText(context);

  const resetOutcome = () => {
    setCheck(null);
    setNotice(null);
    setSubmitError(null);
  };

  const onValidate = () => {
    resetOutcome();
    try {
      setCheck(
        checkAskDraft({
          state,
          draftText,
          proposalId: newAskProposalId(),
          actorId: me.id,
        }),
      );
    } catch (caught) {
      setSubmitError(errorMessage(caught));
    }
  };

  const onSubmit = () => {
    if (check?.kind !== 'checked' || !check.result.ok || busy) return;
    const command = check.result.command;
    const proposalId = check.result.proposalId;
    setBusy(true);
    setNotice(null);
    setSubmitError(null);
    void (async () => {
      try {
        // 唯一写入路径：core 生成的 record_proposal 交给既有命令入口。
        await onRunCommands([command]);
        setNotice(`提案已记录：${proposalId}`);
        setCheck(null);
        setDraftText('');
      } catch (caught) {
        setSubmitError(errorMessage(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <>
      <PageHeader
        page="ask"
        query={query}
        onQuery={onQuery}
        searchable={false}
        note={context === null ? undefined : `revision ${context.revision}`}
        actions={
          context === null ? undefined : (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                copyText(contextText);
                setCopied(true);
              }}
            >
              {copied ? '已复制事实包' : '复制事实包'}
            </button>
          )
        }
      />

      <div className="page-body">
        <div className="plan-review">
          <section className="brief-section">
            <h2>问题</h2>
            <label className="field">
              <span>向项目提问（只做字面匹配与固定关键词分类，不推断语义）</span>
              <input
                value={question}
                onChange={(event) => {
                  setQuestion(event.target.value);
                  setCopied(false);
                }}
                placeholder="例如：登录为什么卡住"
              />
            </label>
          </section>

          {contextResult.kind === 'empty' ? (
            <div className="brief-empty">
              <h2>还没有问题</h2>
              <p className="muted">输入问题后生成与 CLI 相同的 ask-context/v1 事实包。</p>
            </div>
          ) : contextResult.kind === 'error' ? (
            <p className="notice notice-warn">无法生成事实包：{contextResult.message}</p>
          ) : context === null || summary === null ? null : (
            <>
              <div className="brief-meta">
                <span>协议：{context.schemaVersion}</span>
                <span>类别：{context.category}</span>
                <span>焦点版本：{context.focusVersionId ?? '未确定'}</span>
                <span>事实：{summary.factCount} 条</span>
                <span>生成于：{formatDateTime(context.generatedAt)}</span>
              </div>

              {summary.unknownCodes.includes('no_matching_entity') ? (
                <p className="notice notice-warn">
                  未匹配实体：问题没有命中任何现有实体，只做字面匹配，不推断语义。
                </p>
              ) : null}
              {summary.empty ? (
                <p className="notice notice-warn">
                  事实包为空：没有可引用的事实；回答里的任何引用都会被校验为未知项。
                </p>
              ) : null}
              {summary.truncated.length === 0 ? null : (
                <p className="notice notice-warn">
                  以下分节已截断：{summary.truncated.map((id) => ASK_SECTION_TITLES[id]).join('、')}
                </p>
              )}

              {sections.map((view) => (
                <section key={view.id} className="brief-section">
                  <h2>
                    {view.title}：{view.section.total} 条
                  </h2>
                  {view.truncation === null ? null : (
                    <p className="notice notice-warn">{view.truncation}</p>
                  )}
                  {view.empty ? (
                    <p className="muted small">（无事实）</p>
                  ) : (
                    <FactList facts={view.section.facts} />
                  )}
                </section>
              ))}

              <section className="brief-section">
                <h2>未知项（{context.unknown.length}）</h2>
                {context.unknown.length === 0 ? (
                  <p className="muted small">{NONE}</p>
                ) : (
                  <ul className="plan-diff-list">
                    {context.unknown.map((entry) => (
                      <li key={`${entry.code}-${entry.refs.join(',')}`} className="plan-diff-entry">
                        <div className="plan-diff-entry-body">
                          <div className="plan-diff-entry-title">
                            <strong>{entry.code}</strong>
                            <code>unknown</code>
                          </div>
                          <p className="muted small">
                            {entry.message}
                            {entry.refs.length === 0 ? '' : ` · 引用：${entry.refs.join('、')}`}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="brief-section">
                <h2>提示（{context.hints.length}）</h2>
                {context.hints.length === 0 ? (
                  <p className="muted small">{NONE}</p>
                ) : (
                  <ul className="plan-diff-list">
                    {context.hints.map((hint, index) => (
                      <li key={`${hint.code}-${index}`} className="plan-diff-entry">
                        <div className="plan-diff-entry-body">
                          <div className="plan-diff-entry-title">
                            <strong>{hint.code}</strong>
                            <code>{hint.severity}</code>
                            {hint.heuristic ? <code>heuristic</code> : null}
                          </div>
                          <p className="muted small">{hint.message}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="brief-section">
                <h2>回答合同：{context.answer.schemaVersion}</h2>
                <ul className="plan-diff-list">
                  {[
                    context.answer.baseRevision,
                    context.answer.claims,
                    context.answer.citations,
                    context.answer.unknowns,
                    context.answer.budget,
                    context.answer.action,
                    context.answer.findings,
                    context.answer.check,
                    context.answer.propose,
                    context.answer.approve,
                    context.answer.apply,
                  ].map((line, index) => (
                    <li key={index} className="plan-diff-entry">
                      <div className="plan-diff-entry-body">
                        <p className="small">{line}</p>
                      </div>
                    </li>
                  ))}
                </ul>
                <p className="muted small">
                  上限：claims {context.answer.limits.claims} · 每 claim 引用{' '}
                  {context.answer.limits.citationsPerClaim} · 命令 {context.answer.limits.commands} ·
                  reason {context.answer.limits.reason} · intent {context.answer.limits.intent}
                </p>
              </section>
            </>
          )}

          <section className="brief-section">
            <h2>回答草案</h2>
            <p className="muted small">
              粘贴 answer-draft/v1 JSON。解析、引用校验与提案编译全部由 core 完成，页面只展示结果。
            </p>
            <label className="field">
              <textarea
                className="plan-textarea"
                value={draftText}
                onChange={(event) => {
                  setDraftText(event.target.value);
                  resetOutcome();
                }}
                placeholder={'{\n  "schemaVersion": "answer-draft/v1",\n  "question": "…",\n  "baseRevision": 0,\n  "claims": [{ "text": "…", "citations": ["node:…"] }],\n  "action": { "reason": "…", "commands": [{ "type": "…" }] }\n}'}
              />
            </label>
            <div className="plan-input-row">
              <button
                type="button"
                className="primary"
                onClick={onValidate}
                disabled={draftText.trim().length === 0 || busy}
              >
                校验回答
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setDraftText('');
                  resetOutcome();
                }}
                disabled={draftText.length === 0 || busy}
              >
                清空
              </button>
            </div>
            {notice === null ? null : <p className="notice notice-ok">{notice}</p>}
            {submitError === null ? null : <p className="notice notice-warn">{submitError}</p>}
            {check === null ? (
              <p className="muted small">还没有校验结果。</p>
            ) : (
              <CheckResult
                check={check}
                currentRevision={state.project.revision}
                busy={busy}
                onSubmit={onSubmit}
              />
            )}
          </section>
        </div>
      </div>
    </>
  );
}
