/**
 * 完成契约 completion-policy/v1 的 Web 辅助：要求码文案、现状展示、关闭命令、
 * 记录表单校验与本地预演。
 *
 * 规则全部来自 core：这里不复制任何评估逻辑，只做：
 * - 固定要求码的中文文案与现状标签；
 * - 从 projection 里收集可直接执行的关闭命令；
 * - 构造 record_completion_policy 命令并做与命令层同口径的本地校验；
 * - 用 simulatePlan 在本地预演（不发请求、不落库）并读回影响。
 */
import {
  COMPLETION_POLICY_REASON_MAX_LENGTH,
  COMPLETION_REQUIREMENT_CODES,
  buildCompletionPolicy,
  completionPolicyRecordOfEvent,
  createSystemContext,
  normalizeCompletionRequirements,
  simulatePlan,
  type CheckOutcome,
  type Command,
  type CompletionPolicyProjection,
  type CompletionPolicyRecord,
  type CompletionPolicyRequirementView,
  type CompletionPolicyUnmetEntry,
  type CompletionRequirementCode,
  type CompletionRequirementSource,
  type DomainEvent,
  type ProjectState,
} from '@project-engine/core';
import { CHECK_OUTCOME_LABEL } from './shared';
import { VERIFICATION_STATUS_LABEL, type VerificationTagTone } from './verification';
import {
  CHALLENGE_STATUS_LABEL,
  REVIEW_FINDING_STATUS_LABEL,
  REVIEW_INDEPENDENCE_LABEL,
} from './review';

// ---------------------------------------------------------------------------
// 要求码文案
// ---------------------------------------------------------------------------

export interface CompletionRequirementText {
  /** 短标签，用于标题与历史摘要。 */
  label: string;
  /** 这条要求实际检查什么。 */
  detail: string;
}

/**
 * 固定要求码的中文文案；顺序与 core 的 COMPLETION_REQUIREMENT_CODES 一致。
 * 这里只解释语义，是否满足仍由 completion-policy/v1 投影回答。
 */
export const COMPLETION_REQUIREMENT_TEXT: Readonly<
  Record<CompletionRequirementCode, CompletionRequirementText>
> = {
  require_check: {
    label: '必要检查',
    detail: '每条必要验收条件都要有一次通过的新鲜检查。',
  },
  require_independent_review: {
    label: '独立审查',
    detail: '每个范围内事项的最新审查必须是不同操作者的批准。',
  },
  require_verification: {
    label: '验证',
    detail: '每条必要验收条件的最新验证必须是幸存（survived）且未陈旧。',
  },
  require_challenge: {
    label: '反证',
    detail: '每条必要验收条件的最新反证结论必须是幸存（survived）。',
  },
  require_no_open_findings: {
    label: '无未决发现',
    detail: '范围内没有需要处置的未决发现。',
  },
  require_experience_pass: {
    label: '体验通过',
    detail: '版本每个场景的最新体验观察都必须是 pass 且不陈旧（版本级要求）。',
  },
  require_no_blocking_delivery: {
    label: '交付无阻塞',
    detail: '交付审查不能有 blocking 条目（版本级要求，不替代 ship 裁决）。',
  },
  require_promise_proof_supported: {
    label: '承诺可证明',
    detail: '承诺证明的每条子句都必须 supported（版本级要求）。',
  },
};

export function completionRequirementLabel(code: string): string {
  return (
    COMPLETION_REQUIREMENT_TEXT[code as CompletionRequirementCode]?.label ??
    `未知要求（${code}）`
  );
}

export function completionRequirementDetail(code: string): string {
  return (
    COMPLETION_REQUIREMENT_TEXT[code as CompletionRequirementCode]?.detail ??
    '未知要求码：不猜测语义，按未满足处理。'
  );
}

/** 历史记录里的要求码摘要：固定顺序、中文标签。 */
export function completionRequirementListText(codes: readonly string[]): string {
  return codes.length === 0 ? '（无）' : codes.map(completionRequirementLabel).join(' / ');
}

// ---------------------------------------------------------------------------
// 现状展示
// ---------------------------------------------------------------------------

/**
 * 未满足条目的现状文案：按来源选择对应投影的既有文案，
 * 未知值原样展示，绝不折算成「通过」。
 */
export function completionOutcomeLabel(
  source: CompletionRequirementSource | string,
  outcome: string,
): string {
  switch (source) {
    case 'check':
      return CHECK_OUTCOME_LABEL[outcome as CheckOutcome] ?? `未知检查状态（${outcome}）`;
    case 'verification':
      return (
        VERIFICATION_STATUS_LABEL[outcome as keyof typeof VERIFICATION_STATUS_LABEL] ??
        `未知验证状态（${outcome}）`
      );
    case 'challenge':
      return (
        CHALLENGE_STATUS_LABEL[outcome as keyof typeof CHALLENGE_STATUS_LABEL] ??
        `未知反证状态（${outcome}）`
      );
    case 'review':
      if (outcome === 'reject') return '审查驳回（reject）';
      return (
        REVIEW_INDEPENDENCE_LABEL[outcome as keyof typeof REVIEW_INDEPENDENCE_LABEL] ??
        `未知审查状态（${outcome}）`
      );
    case 'finding':
      return (
        REVIEW_FINDING_STATUS_LABEL[outcome as keyof typeof REVIEW_FINDING_STATUS_LABEL] ??
        `未知发现状态（${outcome}）`
      );
    default:
      return outcome;
  }
}

/** 现状的视觉语义；只影响标签颜色，不改变任何判定。 */
export function completionOutcomeTone(
  source: CompletionRequirementSource | string,
  outcome: string,
): VerificationTagTone {
  if (source === 'check') {
    if (outcome === 'pass') return 'ok';
    if (outcome === 'fail') return 'danger';
    if (outcome === 'stale') return 'warn';
    return 'neutral';
  }
  if (source === 'verification') {
    if (outcome === 'independently_survived') return 'ok';
    if (outcome === 'refuted') return 'danger';
    if (
      outcome === 'self_survived' ||
      outcome === 'survived_unknown_actor' ||
      outcome === 'unknown_outcome'
    ) {
      return 'warn';
    }
    return 'neutral';
  }
  if (source === 'challenge') {
    if (outcome === 'survived') return 'ok';
    if (outcome === 'refuted') return 'danger';
    if (outcome === 'unknown') return 'warn';
    return 'neutral';
  }
  if (source === 'review') {
    if (outcome === 'independent') return 'ok';
    if (outcome === 'reject') return 'danger';
    return 'warn';
  }
  if (source === 'finding') {
    if (outcome === 'pass') return 'ok';
    if (outcome === 'fail' || outcome === 'blocked') return 'danger';
    return 'warn';
  }
  return 'neutral';
}

/** 单条未满足的标题：事项、条件与现状。 */
export function completionUnmetHeadline(entry: CompletionPolicyUnmetEntry): string {
  const criterion =
    entry.criterionId.length === 0
      ? entry.criterionDescription
      : `${entry.criterionDescription}（${entry.criterionId}）`;
  return `${entry.itemName}（${entry.itemId}） · ${criterion} · ${completionOutcomeLabel(
    entry.source,
    entry.outcome,
  )}`;
}

/** 单个要求码的只读摘要：满足与否、检查条数与截断。 */
export function completionRequirementSummaryText(
  entry: CompletionPolicyRequirementView,
): string {
  const unmet = entry.satisfied
    ? '已满足'
    : `未满足 ${entry.unmet.length}${entry.omitted > 0 ? `+${entry.omitted}` : ''} 条`;
  return `${completionRequirementLabel(entry.code)}：${unmet} · 检查 ${entry.checked} 条`;
}

/** 策略来源的一行摘要；未声明时明确说「未声明」。 */
export function completionPolicySourceText(policy: CompletionPolicyProjection): string {
  const source = policy.source;
  if (source === null) return '未声明';
  return `版本 ${source.versionId} · r${source.projectRevision} · ${source.recordedAt} · ${source.actorId}（${source.actorType}）`;
}

/** 当前策略的结论摘要。 */
export function completionPolicySummaryText(policy: CompletionPolicyProjection): string {
  if (policy.empty) return '未声明（默认不额外约束）';
  return `${policy.satisfied ? '已满足' : `未满足 ${policy.unmetTotal} 条`} · ${
    policy.requirements.length
  } 个要求`;
}

/**
 * 收集投影里全部可执行的关闭命令（去重、保持投影顺序）。
 * 只读取 core 给出的 closeHint，不在页面重新拼命令。
 */
export function completionCloseCommands(policy: CompletionPolicyProjection): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const requirement of policy.requirements) {
    for (const unmet of requirement.unmet) {
      const command = unmet.closeHint.trim();
      if (command.length === 0 || seen.has(command)) continue;
      seen.add(command);
      out.push(command);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 记录表单：本地校验、命令构造与预演
// ---------------------------------------------------------------------------

export interface CompletionPolicyForm {
  requirements: CompletionRequirementCode[];
  reason: string;
}

export const EMPTY_COMPLETION_POLICY_FORM: CompletionPolicyForm = {
  requirements: [],
  reason: '',
};

/** 勾选 / 取消一条要求；始终按固定顺序保存，不依赖点击顺序。 */
export function toggleCompletionRequirement(
  form: CompletionPolicyForm,
  code: CompletionRequirementCode,
): CompletionPolicyForm {
  const selected = new Set(form.requirements);
  if (selected.has(code)) selected.delete(code);
  else selected.add(code);
  return {
    ...form,
    requirements: COMPLETION_REQUIREMENT_CODES.filter((candidate) => selected.has(candidate)),
  };
}

/**
 * 本地校验：要求数量 / 枚举 / 去重复用 core 的 normalize，原因长度与命令层同口径。
 * 返回第一条错误；null 表示可以构造命令。
 */
export function completionPolicyFormError(form: CompletionPolicyForm): string | null {
  if (form.requirements.length === 0) return '至少选择一条要求';
  try {
    normalizeCompletionRequirements(form.requirements);
  } catch (caught) {
    return caught instanceof Error ? caught.message : String(caught);
  }
  const reason = form.reason.trim();
  if (reason.length === 0) return '原因不能为空';
  if (reason.length > COMPLETION_POLICY_REASON_MAX_LENGTH) {
    return `原因去空白后最多 ${COMPLETION_POLICY_REASON_MAX_LENGTH} 字：${reason.length}`;
  }
  return null;
}

/** 构造 record_completion_policy；非法输入直接抛错，绝不发请求。 */
export function completionPolicyCommand(
  versionId: string,
  form: CompletionPolicyForm,
): Command {
  if (versionId.trim().length === 0) throw new Error('缺少版本 id');
  const invalid = completionPolicyFormError(form);
  if (invalid !== null) throw new Error(invalid);
  return {
    type: 'record_completion_policy',
    versionId,
    requirements: normalizeCompletionRequirements(form.requirements),
    reason: form.reason.trim(),
  };
}

function quoteArgument(value: string): string {
  return /^[A-Za-z0-9_./:@-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** 同一条命令的 CLI 文本，方便复制到终端；不执行任何命令。 */
export function completionPolicyCommandText(
  versionId: string,
  form: CompletionPolicyForm,
): string {
  const command = completionPolicyCommand(versionId, form);
  if (command.type !== 'record_completion_policy') {
    throw new Error(`不是完成策略命令：${command.type}`);
  }
  const requires = command.requirements.map((code) => `--require ${code}`).join(' ');
  return `rdhub policy record ${command.versionId} ${requires} --reason ${quoteArgument(
    command.reason,
  )}`;
}

export interface CompletionPolicyPreview {
  ok: boolean;
  /** 本地校验或预演失败的第一条原因；ok 时是 null。 */
  error: string | null;
  /** 预演使用的基准 revision。 */
  revision: number;
  /** 预演后的 revision（失败时停在失败前）。 */
  nextRevision: number;
  /** 预演落地后的策略投影；只有 ok 时非空。 */
  policy: CompletionPolicyProjection | null;
}

/**
 * 本地预演：走 core 的 simulatePlan，与真正提交是同一条命令层。
 * 不调用 api、不修改传入 state；非法输入在构造命令前就被拒绝。
 */
export function completionPolicyPreview(
  state: ProjectState,
  versionId: string,
  form: CompletionPolicyForm,
  actorId = 'web-completion-policy',
): CompletionPolicyPreview {
  const base = {
    revision: state.project.revision,
    nextRevision: state.project.revision,
    policy: null,
  };
  const invalid = completionPolicyFormError(form);
  if (invalid !== null) return { ...base, ok: false, error: invalid };
  try {
    const command = completionPolicyCommand(versionId, form);
    const simulation = simulatePlan(
      state,
      [command],
      createSystemContext({ actor: { id: actorId, type: 'user' } }),
    );
    if (!simulation.ok) {
      const failure = simulation.failure;
      return {
        ok: false,
        error:
          failure === null
            ? '预演失败'
            : `${failure.code}：${failure.message}`,
        revision: state.project.revision,
        nextRevision: simulation.finalRevision,
        policy: null,
      };
    }
    return {
      ok: true,
      error: null,
      revision: state.project.revision,
      nextRevision: simulation.finalRevision,
      policy: buildCompletionPolicy(simulation.state, versionId),
    };
  } catch (caught) {
    return {
      ...base,
      ok: false,
      error: caught instanceof Error ? caught.message : String(caught),
    };
  }
}

// ---------------------------------------------------------------------------
// 历史
// ---------------------------------------------------------------------------

/**
 * 某个版本的全部策略记录，最新在前（revision 降序，再 eventId 降序）。
 * 事件损坏由 completionPolicyRecordOfEvent fail fast，不静默跳过。
 */
export function completionPolicyHistory(
  events: readonly DomainEvent[],
  versionId: string,
): CompletionPolicyRecord[] {
  const records: CompletionPolicyRecord[] = [];
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue;
    if (event.type !== 'completion.policy_recorded') continue;
    const record = completionPolicyRecordOfEvent(event);
    if (record === null || record.versionId !== versionId) continue;
    records.push(record);
  }
  return records.sort((left, right) => {
    if (left.projectRevision !== right.projectRevision) {
      return right.projectRevision - left.projectRevision;
    }
    return left.eventId < right.eventId ? 1 : left.eventId > right.eventId ? -1 : 0;
  });
}

/** 历史记录的一行只读摘要。 */
export function completionPolicyRecordText(record: CompletionPolicyRecord): string {
  return `r${record.projectRevision} · ${record.recordedAt} · ${record.actorId}（${
    record.actorType
  }） · ${completionRequirementListText(record.requirements)}`;
}
