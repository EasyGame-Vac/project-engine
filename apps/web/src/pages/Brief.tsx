import { useMemo, useState } from 'react';
import {
  buildBrief,
  projectChecks,
  type Brief,
  type BriefDependent,
  type BriefEvidence,
  type BriefPrerequisite,
  type CriterionCheck,
  type VersionBrief,
  type WorkBrief,
} from '@project-engine/core';
import { marked } from 'marked';
import { PageHeader } from '../components/PageHeader';
import { formatDateTime } from '../lib/format';
import { checkBriefSummary, copyText, type PageProps } from './shared';

/**
 * 开工包审阅页。
 *
 * 数据全部来自 packages/core 的 buildBrief（与 CLI 同一函数）：页面只负责选择目标、
 * 分节展示与复制 Markdown，不在这里重算进度、验收、阻塞或下一步动作。
 * 开工包全文只在内存里渲染，不写入 localStorage。
 */

const UNKNOWN = '未知';
const NONE = '（无）';
const NOT_FILLED = '（未填写）';

/** 单节超过这么多行时默认折叠，避免长列表把页面撑爆。 */
const LONG_SECTION_LINES = 24;

export interface BriefSection {
  id: string;
  title: string;
  /** 不含标题的 Markdown 正文；空集合也必须给出明确占位。 */
  lines: string[];
}

function percent(value: number | null): string {
  return value === null ? UNKNOWN : `${Math.round(value * 100)}%`;
}

function yesNo(value: boolean): string {
  return value ? '是' : '否';
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function textOr(value: string, fallback: string): string {
  return value.length === 0 ? fallback : oneLine(value);
}

/** 固定标签 + 子项；没有子项时写明确占位，而不是留空。 */
function labeledList(label: string, entries: readonly string[]): string[] {
  if (entries.length === 0) return [`- ${label}：${NONE}`];
  return [`- ${label}：`, ...entries.map((entry) => `  - ${entry}`)];
}

function criterionMark(status: 'unknown' | 'unmet' | 'met'): string {
  if (status === 'met') return '✓';
  if (status === 'unmet') return '✗';
  return '?';
}

function evidenceLine(evidence: BriefEvidence): string {
  const description = evidence.description ? ` · ${oneLine(evidence.description)}` : '';
  return `${oneLine(evidence.uri)}${description}（id=${evidence.id}）`;
}

function prerequisiteLine(prerequisite: BriefPrerequisite): string {
  const name = prerequisite.name ?? UNKNOWN;
  const status = prerequisite.status ?? UNKNOWN;
  const block = prerequisite.blocked
    ? `  阻塞：${prerequisite.blockType ?? UNKNOWN}${prerequisite.rootCauseName ? `，根因：${prerequisite.rootCauseName}` : ''}`
    : '  未阻塞';
  return `← ${name}（${prerequisite.id}）[${status}]${block}`;
}

function dependentLine(dependent: BriefDependent): string {
  return `→ ${dependent.name ?? UNKNOWN}（${dependent.id}）[${dependent.status ?? UNKNOWN}]`;
}

function workBriefSections(
  brief: WorkBrief,
  checks: readonly CriterionCheck[],
): BriefSection[] {
  const target = brief.target;
  const checkById = new Map(checks.map((check) => [check.criterionId, check]));
  const targetLines: string[] = [
    `- id：${target.id}`,
    `- 名称：${oneLine(target.name)}`,
    `- 类型：${target.type}`,
    `- 状态：${target.status}`,
    `- 进度：${percent(target.progress.value)}（来源 ${target.progress.source}，策略 ${target.progress.strategyVersion}）`,
    `- 验收：${target.progress.accepted ? '已满足' : '未满足'}`,
    `- ready：${yesNo(brief.ready)}`,
    `- 叶子：${yesNo(target.isLeaf)}`,
    `- 负责人：${target.owner ?? UNKNOWN}`,
    `- 父容器：${target.parentId ?? UNKNOWN}`,
    `- 目标说明：${textOr(target.goal, NOT_FILLED)}`,
    `- 进度未知的子事项：${target.progress.unknownChildren.length === 0 ? NONE : target.progress.unknownChildren.join('、')}`,
  ];

  const acceptanceLines: string[] = [
    `- 验收结果：${brief.acceptance.accepted ? '通过' : '未通过'}`,
    ...labeledList(
      `未满足的必要条件（${brief.acceptance.unmetRequiredCriteria.length}）`,
      brief.acceptance.unmetRequiredCriteria,
    ),
    ...labeledList(
      `未完成子事项（${brief.acceptance.incompleteChildren.length}）`,
      brief.acceptance.incompleteChildren,
    ),
    ...labeledList('原因', brief.acceptance.reasons.map(oneLine)),
    '',
    `### 验收条件（${brief.criteria.length}）`,
    ...(brief.criteria.length === 0
      ? ['（无验收条件）']
      : brief.criteria.flatMap((criterion) => {
          const check = checkBriefSummary(checkById.get(criterion.id));
          return [
            `- ${criterionMark(criterion.status)} ${oneLine(criterion.description)}（${criterion.required ? '必要' : '可选'}） id=${criterion.id}${check === null ? '' : ` · 检查：${check}`}`,
            ...(criterion.evidence.length === 0
              ? criterion.evidenceIds.length === 0
                ? []
                : ['  - 证据：（引用的证据不存在）']
              : criterion.evidence.map((evidence) => `  - 证据：${evidenceLine(evidence)}`)),
          ];
        })),
    '',
    `### 证据（${brief.evidence.length}）`,
    ...(brief.evidence.length === 0
      ? ['（无证据）']
      : brief.evidence.map((evidence) => `- ${evidenceLine(evidence)}`)),
  ];

  const dependencyLines: string[] = [
    `- 阻塞：${yesNo(brief.dependencies.blocked)}`,
    ...labeledList('前置', brief.dependencies.prerequisites.map(prerequisiteLine)),
    ...labeledList('后续', brief.dependencies.dependents.map(dependentLine)),
    ...labeledList(
      '阻塞根因',
      brief.dependencies.rootCauses.map(
        (rootCause) => `${rootCause.id} · ${rootCause.name ?? UNKNOWN}`,
      ),
    ),
  ];

  const nextLines: string[] = [
    `- 主要：${brief.next.primary ?? UNKNOWN}`,
    ...labeledList(
      '允许的动作',
      brief.next.allowed.map((action) => `+ ${action.id}：${oneLine(action.reason)}`),
    ),
    ...labeledList(
      '禁止的动作',
      brief.next.forbidden.map((action) => `- ${action.id}：${oneLine(action.reason)}`),
    ),
  ];

  return [
    { id: 'target', title: '目标', lines: targetLines },
    { id: 'acceptance', title: '验收', lines: acceptanceLines },
    { id: 'dependencies', title: '依赖与阻塞', lines: dependencyLines },
    { id: 'next', title: '下一步', lines: nextLines },
  ];
}

function versionBriefSections(brief: VersionBrief): BriefSection[] {
  const target = brief.target;
  const targetLines: string[] = [
    `- id：${target.id}`,
    `- 名称：${oneLine(target.name)}`,
    `- 状态：${target.status}`,
    `- 交付进度：${percent(brief.progress.value)}（来源 ${brief.progress.source}，策略 ${brief.progress.strategyVersion}）`,
    `- 验收：${brief.progress.accepted ? '已满足' : '未满足'}`,
    `- 交付说明：${textOr(target.description, NOT_FILLED)}`,
    `- 进度未知的子事项：${brief.progress.unknownChildren.length === 0 ? NONE : brief.progress.unknownChildren.join('、')}`,
  ];

  const expectationLines: string[] =
    brief.expectation === null
      ? [`- 当前：${UNKNOWN}`, `- 修订历史：${UNKNOWN}`]
      : [
          `- 当前：${oneLine(brief.expectation.current)}`,
          ...labeledList(
            '修订历史',
            brief.expectation.history.map(
              (entry) =>
                `${oneLine(entry.text)}（${entry.changedAt}）${entry.reason ? `原因：${oneLine(entry.reason)}` : ''}`,
            ),
          ),
        ];

  const goalLines: string[] = [
    `- 版本目标：${brief.goals.length} 个`,
    `- 估算进度：${percent(brief.estimatedProgress)}`,
    `- 数字门槛：${brief.progressComplete ? '已达终点（仅表示可进入语义评估，不代表版本完成）' : '未达终点'}`,
    ...(brief.goals.length === 0
      ? ['（无版本目标）']
      : brief.goals.flatMap((goal) => [
          `- ${oneLine(goal.name)}（${goal.id}）[${goal.status}] 进度：${percent(goal.progress)} · 活跃事项：${goal.activeItemCount}/${goal.itemIds.length}`,
          ...(goal.itemIds.length === 0
            ? [`  - 事项：${NONE}`]
            : [`  - 事项：${goal.itemIds.join('、')}`]),
        ])),
  ];

  const readyLines: string[] = [
    `- 可开工事项：${brief.readyItems.length} 个`,
    ...(brief.readyItems.length === 0
      ? [NONE]
      : brief.readyItems.map(
          (item) =>
            `- + ${oneLine(item.name)}（${item.id}）[${item.status}] 进度：${percent(item.progress)}`,
        )),
  ];

  const blockedLines: string[] = [
    `- 被阻塞事项：${brief.blockedItems.length} 个`,
    ...(brief.blockedItems.length === 0
      ? [NONE]
      : brief.blockedItems.flatMap((item) => [
          `- ${oneLine(item.name)}（${item.id}）[${item.status}] 进度：${percent(item.progress)}`,
          ...(item.blockedBy.length === 0
            ? [`  - 阻塞原因：${NONE}`]
            : item.blockedBy.map(
                (reason) =>
                  `  - 阻塞：${reason.prerequisiteId}（${reason.type}）${reason.rootCauseName ? `→根因 ${reason.rootCauseName}` : `→根因 ${UNKNOWN}`}`,
              )),
        ])),
  ];

  const riskLines: string[] = [
    `- 开放风险：${brief.risks.length} 条`,
    ...(brief.risks.length === 0
      ? [NONE]
      : brief.risks.flatMap((risk) => [
          `- ! ${oneLine(risk.name)}（${risk.id}）[${risk.status}] 严重度：${risk.severity ?? '未分级'}${risk.mitigation ? ` · 应对：${oneLine(risk.mitigation)}` : ''}`,
          ...(risk.relatedItemIds.length === 0
            ? []
            : [`  - 关联事项：${risk.relatedItemIds.join('、')}`]),
          ...(risk.relatedGoalIds.length === 0
            ? []
            : [`  - 关联目标：${risk.relatedGoalIds.join('、')}`]),
        ])),
  ];

  const noteLines: string[] = [
    `- 评估备注：${brief.notes.length} 条`,
    ...(brief.notes.length === 0 ? [NONE] : brief.notes.map((note) => `- ${oneLine(note)}`)),
  ];

  const advanceLines: string[] = [
    `- 下一步建议：${brief.nextAdvances.length} 条`,
    ...(brief.nextAdvances.length === 0
      ? [NONE]
      : brief.nextAdvances.map(
          (suggestion) =>
            `- [${suggestion.kind}] ${oneLine(suggestion.reason)}${suggestion.nodeId ? ` → ${suggestion.nodeId}` : ''}`,
        )),
  ];

  return [
    { id: 'target', title: '版本', lines: targetLines },
    { id: 'expectation', title: '版本预期', lines: expectationLines },
    { id: 'goals', title: '版本目标', lines: goalLines },
    { id: 'ready', title: '可开工事项', lines: readyLines },
    { id: 'blocked', title: '被阻塞事项', lines: blockedLines },
    { id: 'risks', title: '开放风险', lines: riskLines },
    { id: 'notes', title: '评估备注', lines: noteLines },
    { id: 'advances', title: '下一步建议', lines: advanceLines },
  ];
}

/**
 * 事项 / 版本共用同一分节入口；顺序固定，便于复制与测试。
 *
 * checks 只来自 core 的检查投影：版本没有验收条件，传空数组即可；
 * 不传时渲染与原来完全一致。
 */
export function briefSections(
  brief: Brief,
  checks: readonly CriterionCheck[] = [],
): BriefSection[] {
  return 'targetKind' in brief
    ? versionBriefSections(brief)
    : workBriefSections(brief, checks);
}

/** 复制用的稳定 Markdown：同一 brief + checks 永远得到同一份文本，不读时钟。 */
export function renderBriefMarkdown(
  brief: Brief,
  checks: readonly CriterionCheck[] = [],
): string {
  const lines: string[] = [
    `# 开工包：${oneLine(brief.target.name)}`,
    '',
    `- 目标类型：${'targetKind' in brief ? '版本' : '事项'}`,
    `- 目标 id：${brief.target.id}`,
    `- revision：${brief.revision}`,
    `- 生成时间：${brief.generatedAt}`,
    `- 协议：${brief.schemaVersion}`,
    '',
  ];
  for (const section of briefSections(brief, checks)) {
    lines.push(`## ${section.title}`);
    lines.push('');
    lines.push(...section.lines);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** 展示前转义原始 HTML，避免项目里的名称 / 说明注入脚本。 */
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderMarkdown(text: string): string {
  return marked.parse(escapeHtml(text), { async: false }) as string;
}

function SectionBody({ section }: { section: BriefSection }) {
  const body = (
    <div
      className="markdown-body"
      dangerouslySetInnerHTML={{ __html: renderMarkdown(section.lines.join('\n')) }}
    />
  );
  if (section.lines.length <= LONG_SECTION_LINES) return body;
  return (
    <details className="brief-collapse">
      <summary>展开全部（{section.lines.length} 行）</summary>
      {body}
    </details>
  );
}

type BriefResult =
  | { kind: 'empty' }
  | { kind: 'ready'; brief: Brief; checks: CriterionCheck[] }
  | { kind: 'error'; message: string };

export function BriefPage({ workspace, query, onQuery, selectedNodeId, onNavigate }: PageProps) {
  const state = workspace.service.state;
  const [copied, setCopied] = useState(false);

  const options = useMemo(() => {
    const items = Object.values(state.items)
      .filter((item) => item.deletedAt === null)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const versions = Object.values(state.versions)
      .filter((version) => version.deletedAt === null)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    return { items, versions };
  }, [state]);

  const result = useMemo<BriefResult>(() => {
    if (!selectedNodeId) return { kind: 'empty' };
    try {
      const brief = buildBrief(state, selectedNodeId, { generatedAt: state.project.updatedAt });
      // 版本没有验收条件；事项的检查直接复用 core 投影，页面不重判 pass / fail / stale。
      const checks =
        'targetKind' in brief || state.items[brief.target.id] === undefined
          ? []
          : projectChecks(state, brief.target.id);
      return { kind: 'ready', brief, checks };
    } catch (caught) {
      return {
        kind: 'error',
        message: caught instanceof Error ? caught.message : String(caught),
      };
    }
  }, [state, selectedNodeId]);

  const brief = result.kind === 'ready' ? result.brief : null;
  const checks = result.kind === 'ready' ? result.checks : [];
  const markdown = useMemo(
    () => (brief ? renderBriefMarkdown(brief, checks) : ''),
    [brief, checks],
  );

  const onSelectTarget = (value: string) => {
    setCopied(false);
    onNavigate('brief', value.length === 0 ? undefined : value);
  };

  const onCopy = () => {
    if (markdown.length === 0) return;
    copyText(markdown);
    setCopied(true);
  };

  return (
    <>
      <PageHeader
        page="brief"
        query={query}
        onQuery={onQuery}
        searchable={false}
        actions={
          <div className="brief-actions">
            <label className="brief-picker">
              <span>目标</span>
              <select
                value={selectedNodeId ?? ''}
                onChange={(event) => onSelectTarget(event.target.value)}
              >
                <option value="">选择事项或版本</option>
                <optgroup label="事项">
                  {options.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="版本">
                  {options.versions.map((version) => (
                    <option key={version.id} value={version.id}>
                      {version.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
            {brief ? (
              <button type="button" className="ghost" onClick={onCopy}>
                {copied ? '已复制 Markdown' : '复制为 Markdown'}
              </button>
            ) : null}
          </div>
        }
        note={brief ? `revision ${brief.revision}` : undefined}
      />

      <div className="page-body">
        {brief ? (
          <>
            <div className="brief-meta">
              <span>目标：{brief.target.name}</span>
              <span>类型：{'targetKind' in brief ? '版本' : '事项'}</span>
              <span>revision：{brief.revision}</span>
              <span>生成于：{formatDateTime(brief.generatedAt)}</span>
              <span>协议：{brief.schemaVersion}</span>
            </div>
            {briefSections(brief, checks).map((section) => (
              <section key={section.id} className="brief-section">
                <h2>{section.title}</h2>
                <SectionBody section={section} />
              </section>
            ))}
          </>
        ) : (
          <div className="brief-empty">
            <h2>{result.kind === 'error' ? '无法生成开工包' : '还没有选择目标'}</h2>
            <p className="muted">
              {result.kind === 'error'
                ? result.message
                : '从上方选择事项或版本，查看与 CLI 同源的开工包内容。'}
            </p>
          </div>
        )}
      </div>
    </>
  );
}
