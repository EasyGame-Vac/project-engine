import type {
  DeliveryJudgment,
  DeliveryJudgmentOption,
  ItemReadModel,
  Judgment,
  JudgmentCriterion,
  NodeStatus,
  PlanDiff,
  PlanDiffCollection,
  PlanDiffEntry,
} from '@project-engine/core';

const STATUS_LABEL: Record<NodeStatus, string> = {
  draft: '草稿',
  not_started: '未开始',
  in_progress: '进行中',
  review: '待验收',
  completed: '已完成',
  paused: '已暂停',
  cancelled: '已取消',
};

function percent(progress: ItemReadModel['progress']): string {
  return progress.value === null ? '未知' : `${Math.round(progress.value * 100)}%`;
}

function marker(node: ItemReadModel): string {
  if (node.status === 'completed') return '✓';
  if (node.status === 'cancelled') return '×';
  if (node.status === 'review') return '◆';
  if (node.blockedBy.length > 0) return '⛔';
  if (node.status === 'in_progress') return '▶';
  return '·';
}

/** 给人和 AI 都能读的树：缩进 + 状态 + 进度。 */
export function renderTree(node: ItemReadModel, depth = Number.POSITIVE_INFINITY): string {
  const lines: string[] = [];
  const walk = (current: ItemReadModel, level: number) => {
    if (level > depth) return;
    const indent = '  '.repeat(level);
    const weight = current.weight === 1 ? '' : ` w=${current.weight}`;
    lines.push(
      `${indent}${marker(current)} ${current.name}  ${percent(current.progress)}  ${STATUS_LABEL[current.status]}${weight}`,
    );
    current.children.forEach((child) => walk(child, level + 1));
  };
  walk(node, 0);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 判断请求：review 事项的判断材料信封（judgment/v1）
// ---------------------------------------------------------------------------

/** 判断请求里每条条件最多展开的发现行数；其余只给计数，完整内容用 --json。 */
const JUDGMENT_FINDING_PREVIEW = 5;

function judgmentCriterionLines(criterion: JudgmentCriterion): string[] {
  const lines: string[] = [
    `    - [${criterion.status}] ${criterion.description}（${criterion.criterionId}）`,
  ];
  lines.push(
    criterion.evidence.length === 0
      ? '      证据：无'
      : `      证据：${criterion.evidence.map((entry) => entry.uri).join('、')}`,
  );

  const check = criterion.check;
  const exit = check.exitCode === null ? '' : `（exit ${check.exitCode}）`;
  const command = check.command === null ? '' : ` · ${check.command}`;
  const revision = check.revision === null ? ' · revision 未知' : ` · r${check.revision}`;
  lines.push(`      检查：${check.outcome}${exit}${command}${revision}`);
  lines.push(
    `      最近改动：${
      criterion.latestChangeRevision === null ? '未知' : `r${criterion.latestChangeRevision}`
    }`,
  );

  const open = criterion.findings.filter((finding) => finding.status === 'open').length;
  lines.push(`      历史发现：${criterion.findings.length} 条（未处置 ${open}）`);
  for (const finding of criterion.findings.slice(0, JUDGMENT_FINDING_PREVIEW)) {
    const resolution =
      finding.latestResolution === null ? '' : ` · 处置 ${finding.latestResolution.resolution}`;
    lines.push(
      `        - ${finding.findingStatus} · ${finding.kind} · ${
        finding.note.trim().length === 0 ? '（无说明）' : finding.note
      }${resolution}`,
    );
  }
  if (criterion.findings.length > JUDGMENT_FINDING_PREVIEW) {
    lines.push(
      `        … 其余 ${criterion.findings.length - JUDGMENT_FINDING_PREVIEW} 条见 --json`,
    );
  }

  lines.push(
    `      可证伪提示：${
      criterion.falsification.hints.length === 0
        ? '无'
        : criterion.falsification.hints.join(', ')
    }`,
  );
  return lines;
}

/**
 * 稳定文本渲染：字段全部来自 core 的 judgment/v1 信封（与 MCP / Web 同源）。
 * 未知保持「未知」，不显示成 0；非 review 事项只显示原因，不伪造条件清单。
 */
export function renderJudgment(judgment: Judgment): string[] {
  const lines: string[] = [
    `判断请求：${judgment.item.name}（${judgment.item.id}）  ${judgment.schemaVersion} · ${judgment.item.status} · revision ${judgment.revision}`,
    `  原因：${judgment.reason}`,
    `  来源：brief ${judgment.sources.brief} · review ${judgment.sources.review} · findings ${judgment.sources.findings}`,
  ];
  const decision = judgment.decision;
  if (decision === null) return lines;

  lines.push(`  必要条件：${decision.criteria.length} 条`);
  if (decision.criteria.length === 0) lines.push('    （无必要条件）');
  for (const criterion of decision.criteria) lines.push(...judgmentCriterionLines(criterion));

  lines.push(
    `  契约：验收 ${decision.contract.acceptance.accepted ? '通过' : '未通过'} · 进度 ${
      decision.contract.progress.value === null
        ? '未知'
        : `${Math.round(decision.contract.progress.value * 100)}%`
    } · ready ${decision.contract.ready ? '是' : '否'}`,
  );
  for (const reason of decision.contract.acceptance.reasons) lines.push(`    - ${reason}`);

  const stats = decision.changes.stats;
  lines.push(
    `  最近改动：${decision.changes.count} 条${decision.changes.truncated ? '（已截断）' : ''} · 合计 文件 ${
      stats.files ?? '未知'
    } · +${stats.additions ?? '未知'} -${stats.deletions ?? '未知'}`,
  );
  lines.push(
    `  未处置发现：${decision.openFindingsTotal} 条${decision.openFindingsTruncated ? '（已截断）' : ''}`,
  );
  lines.push(`  未决问题：${decision.openQuestions.length} 条`);
  lines.push(
    `  问询：${decision.inquiries.total} 条未答${decision.inquiries.truncated ? '（已截断）' : ''}`,
  );
  lines.push(
    `  契约偏差：${decision.contractDeviations.total} 条${decision.contractDeviations.truncated ? '（已截断）' : ''}`,
  );
  lines.push(`  开工缺口：${decision.gaps.length} 条`);
  lines.push(
    decision.latestReview === null
      ? '  最新审查：未审查'
      : `  最新审查：${decision.latestReview.verdict ?? '未知结论'} · r${
          decision.latestReview.projectRevision
        } · 审查于 ${decision.latestReview.reviewedRevision ?? '未知'}`,
  );
  lines.push(`  审查历史：${decision.history.length} 条`);
  return lines;
}

// ---------------------------------------------------------------------------
// 版本交付判断：同一判断模式的第二个类型（judgment/v1，targetKind=version）
// ---------------------------------------------------------------------------

function deliveryOptionLine(label: 'ship' | 'hold', option: DeliveryJudgmentOption): string {
  const head = `  ${label}：${option.allowed ? '允许' : '不允许'}`;
  return option.reasons.length === 0 ? head : `${head}（${option.reasons.join('；')}）`;
}

/**
 * 稳定文本渲染：字段全部来自 core 的版本判断包（与 MCP / Web 同源）。
 * blocking / warning 逐条带关闭提示；ship 状态与 allowed 原样展示，不重新判定。
 */
export function renderDeliveryJudgment(judgment: DeliveryJudgment): string[] {
  const { delivery } = judgment;
  const lines: string[] = [
    `交付判断：${judgment.version.name}（${judgment.version.id}）  ${judgment.schemaVersion} · ${judgment.version.status} · revision ${judgment.revision}`,
    `  原因：${judgment.reason}`,
    `  来源：delivery ${judgment.sources.delivery} · brief ${judgment.sources.brief} · scope ${judgment.sources.scope}`,
    `  ship 裁决：${judgment.ship.state}${judgment.ship.current ? '（当前 revision 有效）' : ''} · ${judgment.ship.message}`,
    deliveryOptionLine('ship', judgment.allowed.ship),
    deliveryOptionLine('hold', judgment.allowed.hold),
    `  审查：${delivery.ready ? 'ready' : 'not ready'} · blocking ${delivery.counts.blocking} / warning ${delivery.counts.warning}`,
  ];
  const entries = [...delivery.blocking, ...delivery.warning];
  if (entries.length === 0) lines.push('    （没有交付审查条目）');
  for (const entry of entries) {
    lines.push(`    [${entry.severity}] ${entry.code} ${entry.message}`);
    lines.push(`      关闭：${entry.closeHint}`);
  }
  const alignment = judgment.alignment;
  lines.push(
    `  对账：${alignment.status} · 子句 ${alignment.counts.clauses}（covered ${alignment.counts.covered}）· 未映射目标 ${alignment.counts.unmappedGoals}${alignment.truncated ? '（已截断）' : ''}`,
  );
  lines.push(
    `  范围：未解释漂移 ${judgment.scope.drift.length} · 有效决定 ${judgment.scope.decisions.length} · 失效决定 ${judgment.scope.invalidDecisions.length}`,
  );
  lines.push(
    `  记忆：${judgment.memory.total} 条${judgment.memory.truncated ? '（已截断）' : ''}`,
  );
  lines.push(
    `  未答问询：${judgment.inquiries.total} 条${judgment.inquiries.truncated ? '（已截断）' : ''}`,
  );
  return lines;
}

// ---------------------------------------------------------------------------
// 批量命令预演：按实体分组渲染变更集
// ---------------------------------------------------------------------------

/** 默认摘要展示的关键字段；--verbose 才展开全部变化字段与值。 */
const DIFF_KEY_FIELDS: Record<PlanDiffCollection, ReadonlySet<string>> = {
  items: new Set([
    'name',
    'type',
    'status',
    'goal',
    'weight',
    'owner',
    'plannedEnd',
    'criteria',
    'evidence',
    'reopenedCount',
    'completedAt',
    'deletedAt',
  ]),
  systems: new Set(['name', 'status', 'criteria', 'completedAt', 'deletedAt']),
  versions: new Set(['name', 'description', 'status', 'completedAt', 'deletedAt']),
  goals: new Set([
    'name',
    'content',
    'status',
    'scope',
    'versionId',
    'systemId',
    'kind',
    'itemIds',
    'removalKind',
    'removalReason',
  ]),
  dependencies: new Set(['prerequisiteId', 'dependentId']),
  systemLinks: new Set(['itemId', 'systemId']),
};

/** added / removed 行内展示的事实字段（值直接打印）。 */
const DIFF_INLINE_FIELDS = new Set([
  'type',
  'status',
  'scope',
  'kind',
  'weight',
  'owner',
  'plannedEnd',
  'deletedAt',
  'itemIds',
  'versionId',
  'systemId',
]);

function formatDiffValue(value: unknown): string {
  if (value === undefined) return '（无）';
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

function inlineDiffFacts(entry: PlanDiffEntry): string {
  const parts = entry.fields
    .filter((change) => DIFF_INLINE_FIELDS.has(change.field))
    .map((change) => {
      const value = entry.kind === 'removed' ? change.before : change.after;
      return `${change.field}=${formatDiffValue(value)}`;
    });
  return parts.length === 0 ? '' : `（${parts.join('，')}）`;
}

/**
 * 稳定文本渲染：集合按 diff 的固定顺序，条目已按 id 排序。
 * 默认只显示关键字段名；--verbose 展开 updated 的全部字段与 before/after。
 */
export function renderPlanDiff(diff: PlanDiff, verbose: boolean): string[] {
  const lines: string[] = ['变更集：'];
  for (const group of diff.groups) {
    lines.push(`  ${group.collection}`);
    for (const entry of group.added) {
      lines.push(`    + ${entry.id} ${entry.label}${inlineDiffFacts(entry)}`);
    }
    for (const entry of group.updated) {
      const keyFields = DIFF_KEY_FIELDS[entry.collection];
      const visible = entry.fields.filter((change) => keyFields.has(change.field));
      const hidden = entry.fields.length - visible.length;
      const names = (verbose ? entry.fields : visible).map((change) => change.field);
      let line = `    ~ ${entry.id} ${entry.label}`;
      if (names.length > 0) line += ` [${names.join(', ')}]`;
      if (!verbose && visible.length === 0) line += '（仅非关键字段变化）';
      else if (!verbose && hidden > 0) line += `（另有 ${hidden} 个字段）`;
      if (!verbose && hidden > 0) line += '，--verbose 展开';
      lines.push(line);
      if (verbose) {
        for (const change of entry.fields) {
          lines.push(
            `        ${change.field}: ${formatDiffValue(change.before)} → ${formatDiffValue(change.after)}`,
          );
        }
      }
    }
    for (const entry of group.removed) {
      lines.push(`    - ${entry.id} ${entry.label}${inlineDiffFacts(entry)}`);
    }
  }
  lines.push(`  合计：+${diff.summary.added} ~${diff.summary.updated} -${diff.summary.removed}`);
  return lines;
}
