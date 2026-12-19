import {
  WORK_DEVIATION_ACK_REASON_MAX_LENGTH,
  WORK_RECONCILE_CODES,
  type Command,
  type WorkReconcile,
  type WorkReconcileCode,
  type WorkReconcileDeviation,
  type WorkReconcileSeverity,
  type WorkVerdictAction,
} from '@project-engine/core';

/**
 * 工作页对账与偏差确认的纯函数。
 *
 * 数据全部来自 core 的 WorkEpisode.reconcile（与 CLI `rdhub work` 同一投影）：
 * 页面只做展示、表单选项与命令构造，不在浏览器里重算偏差或严重度。
 * 校验口径与命令层同源（code / entity 必须命中当前偏差，原因去空白后 1–2000 字），
 * 最终仍由服务端命令层把关。
 */

export const WORK_RECONCILE_SEVERITY_LABEL: Record<WorkReconcileSeverity, string> = {
  blocking: '阻断',
  warning: '提醒',
  info: '提示',
};

export const WORK_RECONCILE_CODE_LABEL: Record<WorkReconcileCode, string> = {
  criterion_unmet: '验收条件未满足',
  no_evidence: '缺少证据',
  check_failed: '检查未通过',
  check_stale: '检查已过期',
  challenge_refuted: '反证未解决',
  verification_refuted: '验证反驳未解决',
  change_after_contract: '契约后改动',
  open_finding: '未处置发现',
  unanswered_inquiry: '未回答问询',
  verification_self_only: '验证只有自证',
  verification_stale: '验证已过期',
  contract_missing: '无契约',
};

/** 偏差选项的稳定键：与 core 的确认键同形（code@entityId）。 */
export function workDeviationKey(code: WorkReconcileCode, entityId: string): string {
  return `${code}@${entityId}`;
}

export interface WorkDeviationOption {
  key: string;
  code: WorkReconcileCode;
  entityId: string;
  severity: WorkReconcileSeverity;
  message: string;
  acknowledged: boolean;
  label: string;
}

/** 只投影当前对账里的偏差，表单选项不从别处拼候选。 */
export function workDeviationOptions(reconcile: WorkReconcile): WorkDeviationOption[] {
  return reconcile.deviations.map((deviation) => ({
    key: workDeviationKey(deviation.code, deviation.entityId),
    code: deviation.code,
    entityId: deviation.entityId,
    severity: deviation.severity,
    message: deviation.message,
    acknowledged: deviation.acknowledged,
    label: `${deviation.code} · ${deviation.severity} · ${deviation.entityId}${
      deviation.acknowledged ? '（已确认）' : '（未确认）'
    }`,
  }));
}

/** 当前偏差里出现过的 code，按 core 投影顺序去重。 */
export function workDeviationCodeOptions(reconcile: WorkReconcile): WorkReconcileCode[] {
  const seen = new Set<WorkReconcileCode>();
  const codes: WorkReconcileCode[] = [];
  for (const deviation of reconcile.deviations) {
    if (seen.has(deviation.code)) continue;
    seen.add(deviation.code);
    codes.push(deviation.code);
  }
  return codes;
}

/** 某个 code 下可选的来源实体；code 为空或无匹配时返回空数组。 */
export function workDeviationEntityOptions(
  reconcile: WorkReconcile,
  code: WorkReconcileCode | '',
): WorkDeviationOption[] {
  if (code === '') return [];
  return workDeviationOptions(reconcile).filter((option) => option.code === code);
}

/** 选择某条当前偏差时回填 code / entity / 已有理由（重复确认可改理由）。 */
export function workDeviationAckForm(deviation: WorkReconcileDeviation): WorkDeviationAckForm {
  return {
    code: deviation.code,
    entityId: deviation.entityId,
    reason: deviation.ackReason ?? '',
  };
}

export interface WorkDeviationAckForm {
  code: WorkReconcileCode | '';
  entityId: string;
  reason: string;
}

export const EMPTY_WORK_DEVIATION_ACK_FORM: WorkDeviationAckForm = {
  code: '',
  entityId: '',
  reason: '',
};

function isWorkReconcileCode(value: string): value is WorkReconcileCode {
  return (WORK_RECONCILE_CODES as readonly string[]).includes(value);
}

/**
 * 偏差确认表单校验：无契约 / 非当前偏差 / 原因必填与长度。
 *
 * 返回 null 表示可提交；返回字符串时页面直接展示，不构造命令。
 */
export function workDeviationAckError(
  form: WorkDeviationAckForm,
  reconcile: WorkReconcile,
): string | null {
  if (reconcile.contractStatus === 'none' || reconcile.contractId === null) {
    return '当前事项还没有回合契约：不能确认偏差，请先记录契约';
  }
  const code = form.code;
  if (code === '') return '请选择当前偏差的 code';
  if (!isWorkReconcileCode(code)) return `未知契约偏差 code：${String(code)}`;
  const entityId = form.entityId.trim();
  if (entityId.length === 0) return '请选择当前偏差的来源实体';
  const deviation = reconcile.deviations.find(
    (entry) => entry.code === code && entry.entityId === entityId,
  );
  if (deviation === undefined) {
    return `当前契约下不存在该偏差：${code}@${entityId}`;
  }
  const reason = form.reason.trim();
  if (reason.length === 0) return '偏差确认原因必填';
  if (reason.length > WORK_DEVIATION_ACK_REASON_MAX_LENGTH) {
    return `偏差确认原因去空白后必须是 1–${WORK_DEVIATION_ACK_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }
  return null;
}

/**
 * 只构造 acknowledge_work_deviation 命令；不写 state、不执行。
 *
 * 表单非法时直接抛错（Fail Fast），命令层仍会再次校验。
 */
export function workDeviationAckCommand(
  itemId: string,
  form: WorkDeviationAckForm,
  reconcile: WorkReconcile,
): Command {
  const invalid = workDeviationAckError(form, reconcile);
  if (invalid !== null) throw new Error(invalid);
  return {
    type: 'acknowledge_work_deviation',
    itemId,
    code: form.code as WorkReconcileCode,
    entityId: form.entityId.trim(),
    reason: form.reason.trim(),
  };
}

/**
 * 回合对账分节文本：code、严重度、来源实体、关闭提示与 ack 状态 / 理由。
 *
 * 空偏差、无契约与已确认都给出明确文案；不重算偏差集合或 ready。
 */
export function workReconcileLines(reconcile: WorkReconcile): string[] {
  const header =
    `回合对账（${reconcile.schemaVersion}）：blocking ${reconcile.counts.blocking} · warning ${reconcile.counts.warning} · info ${reconcile.counts.info} · ready ${
      reconcile.ready ? '是' : '否'
    }`;
  if (reconcile.contractStatus === 'none') {
    return [
      header,
      '（无契约：该事项尚未记录回合契约，先记录契约再对账；accept 仍按验收审查判断。）',
      ...reconcile.deviations.flatMap(deviationLines),
    ];
  }
  if (reconcile.deviations.length === 0) {
    return [header, '（无偏差：契约承诺与当前事实一致。）'];
  }
  return [header, ...reconcile.deviations.flatMap(deviationLines)];
}

function deviationLines(deviation: WorkReconcileDeviation): string[] {
  const lines = [
    `- [${deviation.severity} · ${WORK_RECONCILE_SEVERITY_LABEL[deviation.severity]}] ${deviation.code}（${WORK_RECONCILE_CODE_LABEL[deviation.code]}）· entity=${deviation.entityId} · ${deviation.message}`,
    `  - 关闭：${deviation.closeHint}`,
  ];
  if (deviation.acknowledged) {
    lines.push(`  - 已确认：${deviation.ackReason ?? '（无理由）'}`);
    lines.push(
      `  - 确认信息：操作者 ${deviation.ackActorId ?? '（未知）'} · ${deviation.ackRecordedAt ?? '（未知时间）'} · revision ${deviation.ackRevision ?? '未知'}`,
    );
  } else {
    lines.push('  - 未确认');
  }
  return lines;
}

/**
 * accept 按钮的禁用原因：存在未确认的 blocking 偏差时返回说明，否则 null。
 *
 * warning / info 不阻断 accept；已确认的 blocking 也不阻断（与 core 门禁同口径）。
 */
export function workAcceptBlockedReason(reconcile: WorkReconcile): string | null {
  const blocking = reconcile.deviations.filter(
    (deviation) => deviation.severity === 'blocking' && !deviation.acknowledged,
  );
  if (blocking.length === 0) return null;
  const list = blocking
    .map((deviation) => `${deviation.code}@${deviation.entityId}`)
    .join('、');
  return `存在 ${blocking.length} 条未确认的 blocking 偏差：${list}；请先确认偏差或补齐事实后再接受。`;
}

export interface WorkVerdictForm {
  verdict: WorkVerdictAction;
  reason: string;
  goal: string;
}

export const EMPTY_WORK_VERDICT_FORM: WorkVerdictForm = {
  verdict: 'accept',
  reason: '',
  goal: '',
};

/** 裁决表单的本地校验；accept 受未确认 blocking 偏差门禁，rework / redirect 不受限。 */
export function workVerdictFormError(
  form: WorkVerdictForm,
  reconcile: WorkReconcile,
): string | null {
  if (form.reason.trim().length === 0) return 'INVALID_ARGUMENT：裁决原因必填';
  if (form.verdict === 'redirect' && form.goal.trim().length === 0) {
    return 'INVALID_ARGUMENT：改向必须给出新目标（goal）';
  }
  if (form.verdict === 'accept') {
    const blocked = workAcceptBlockedReason(reconcile);
    if (blocked !== null) return `WORK_CONTRACT_DEVIATION：${blocked}`;
  }
  return null;
}
