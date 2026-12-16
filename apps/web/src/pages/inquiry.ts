/**
 * 问询面板的纯逻辑：只消费 core 的 inquiry/v1 投影。
 *
 * 页面不重算范围、严重度或排序：
 * - 范围名称、阻塞标记、选项、建议与年龄都来自 buildInquiries；
 * - 这里只做投影收窄（按状态 / 事项范围）、展示格式化、表单输入校验与命令构造；
 * - 业务规则（问询是否存在、是否已回答、下标是否合法）仍由 commands 层把关。
 */
import {
  INQUIRY_ANSWER_TEXT_MAX_LENGTH,
  INQUIRY_REASON_MAX_LENGTH,
  buildInquiries,
  containingVersionId,
  type Command,
  type InquiryBoard,
  type InquiryEntry,
  type InquiryOption,
  type InquiryScope,
  type InquiryStatusFilter,
  type ProjectState,
} from '@project-engine/core';

/** 范围显示名；顺序与 core 的 INQUIRY_SCOPES 一致。 */
export const INQUIRY_SCOPE_LABEL: Record<InquiryScope, string> = {
  project: '项目',
  version: '版本',
  goal: '目标',
  item: '事项',
  system: '系统',
};

export interface ProjectInquiryOptions {
  status?: InquiryStatusFilter;
  /** 计算年龄的参照时刻；不注入时年龄为 null（与 core 纯函数一致）。 */
  generatedAt?: string;
}

/**
 * inquiry/v1 投影的薄封装：补齐事件数上限，保证范围过滤前不因默认上限漏条目。
 * 状态过滤与计数仍由 core 完成。
 */
export function projectInquiries(
  state: ProjectState,
  options: ProjectInquiryOptions = {},
): InquiryBoard {
  const eventCount = Array.isArray(state.events) ? state.events.length : 0;
  return buildInquiries(state, {
    status: options.status ?? 'all',
    limit: eventCount + 1,
    ...(options.generatedAt === undefined ? {} : { generatedAt: options.generatedAt }),
  });
}

/** 未回答问询（core 固定排序）；判断台卡片与事项详情默认列表共用。 */
export function openInquiries(state: ProjectState, generatedAt?: string): InquiryEntry[] {
  return projectInquiries(state, {
    status: 'open',
    ...(generatedAt === undefined ? {} : { generatedAt }),
  }).entries;
}

/** 按 id 取投影条目（带年龄）；不存在返回 null，不伪造默认值。 */
export function inquiryById(
  state: ProjectState,
  inquiryId: string,
  generatedAt?: string,
): InquiryEntry | null {
  return (
    projectInquiries(state, {
      status: 'all',
      ...(generatedAt === undefined ? {} : { generatedAt }),
    }).entries.find((entry) => entry.id === inquiryId) ?? null
  );
}

export interface ItemInquiryOptions {
  /** 默认只列未答；true 时包含已回答。 */
  includeAnswered?: boolean;
  generatedAt?: string;
}

/**
 * 与事项相关的问询：该事项、所属版本与项目范围。
 *
 * 与开工包 openInquiries 同一范围口径；只按投影字段筛选，
 * 不解析实体、不重算版本归属以外的事情，也不改变条目内容。
 */
export function itemInquiries(
  state: ProjectState,
  itemId: string,
  options: ItemInquiryOptions = {},
): InquiryEntry[] {
  const versionId = containingVersionId(state, itemId);
  return projectInquiries(state, {
    status: options.includeAnswered === true ? 'all' : 'open',
    ...(options.generatedAt === undefined ? {} : { generatedAt: options.generatedAt }),
  }).entries.filter(
    (entry) =>
      entry.scope === 'project' ||
      (entry.scope === 'item' && entry.scopeId === itemId) ||
      (entry.scope === 'version' && versionId !== null && entry.scopeId === versionId),
  );
}

/** 空态文案：区分「只看未答」与「全部」。 */
export function inquiryListEmptyText(includeAnswered: boolean): string {
  return includeAnswered
    ? '该事项、所属版本与项目范围还没有问询。'
    : '该事项、所属版本与项目范围没有待回答的问询。';
}

/** 范围一句话：名称缺失时退回 id，已失效时明确标注。 */
export function inquiryScopeText(
  entry: Pick<InquiryEntry, 'scope' | 'scopeId' | 'scopeName' | 'staleScope'>,
): string {
  const label = INQUIRY_SCOPE_LABEL[entry.scope];
  const name = entry.scopeName ?? entry.scopeId ?? '未知范围';
  return entry.staleScope ? `${label}「${name}」（已失效）` : `${label}「${name}」`;
}

/** 选项摘要：与 core inbox 的展示同形，但只用于页面。 */
export function inquiryOptionsText(entry: Pick<InquiryEntry, 'options'>): string {
  if (entry.options.length === 0) return '（无选项）';
  return entry.options
    .map(
      (option, index) =>
        `${index}. ${option.label}${option.tradeoff === null ? '' : `（${option.tradeoff}）`}`,
    )
    .join('；');
}

/** 建议选项；没有建议时返回 null，不伪造第一条。 */
export function inquiryRecommendationText(
  entry: Pick<InquiryEntry, 'options' | 'recommendationIndex'>,
): string | null {
  if (entry.recommendationIndex === null) return null;
  const option = entry.options[entry.recommendationIndex];
  return option === undefined
    ? `建议 ${entry.recommendationIndex}（未知选项）`
    : `建议 ${entry.recommendationIndex}：${option.label}`;
}

/** 年龄：由 core 投影计算；null 表示提出时间未知。 */
export function inquiryAgeText(entry: Pick<InquiryEntry, 'age'>): string {
  return entry.age === null ? '提出时间未知' : `已提出 ${entry.age} 天`;
}

/** 已回答摘要：选项、正文与原因；未回答返回 null。 */
export function inquiryAnsweredText(entry: Pick<InquiryEntry, 'answer'>): string | null {
  const answer = entry.answer;
  if (answer === null) return null;
  const parts: string[] = [];
  if (answer.optionLabel !== null) parts.push(`选项：${answer.optionLabel}`);
  else if (answer.optionIndex !== null) parts.push(`选项 ${answer.optionIndex}`);
  if (answer.text !== null) parts.push(`正文：${answer.text}`);
  parts.push(`原因：${answer.reason}`);
  return parts.join(' · ');
}

/** 回答表单：选项下标与自由文本至少一个，原因必填。 */
export interface InquiryAnswerForm {
  optionIndex: number | null;
  text: string;
  reason: string;
}

export const EMPTY_INQUIRY_ANSWER_FORM: InquiryAnswerForm = {
  optionIndex: null,
  text: '',
  reason: '',
};

/**
 * 表单输入校验：只提前给出可读错误，不替代命令层。
 *
 * - 选项与正文至少提供一个（两者都给也可以，与 answer_inquiry 一致）；
 * - 选项下标必须落在现有选项内；
 * - 正文 / 原因去空白后不超过 core 的上限；原因必填。
 */
export function inquiryAnswerFormError(
  form: InquiryAnswerForm,
  options: readonly InquiryOption[],
): string | null {
  if (
    form.optionIndex !== null &&
    (!Number.isInteger(form.optionIndex) ||
      form.optionIndex < 0 ||
      form.optionIndex >= options.length)
  ) {
    return `INVALID_ARGUMENT：选项下标必须是 0–${Math.max(0, options.length - 1)} 的整数`;
  }
  const text = form.text.trim();
  if (form.optionIndex === null && text.length === 0) {
    return 'INVALID_ARGUMENT：选项与正文至少提供一个';
  }
  if (text.length > INQUIRY_ANSWER_TEXT_MAX_LENGTH) {
    return `INVALID_ARGUMENT：回答正文去空白后不能超过 ${INQUIRY_ANSWER_TEXT_MAX_LENGTH} 字（当前 ${text.length} 字）`;
  }
  const reason = form.reason.trim();
  if (reason.length === 0) return 'INVALID_ARGUMENT：必须填写回答原因';
  if (reason.length > INQUIRY_REASON_MAX_LENGTH) {
    return `INVALID_ARGUMENT：回答原因去空白后不能超过 ${INQUIRY_REASON_MAX_LENGTH} 字（当前 ${reason.length} 字）`;
  }
  return null;
}

/** 只构造 answer_inquiry：去空白，空选项 / 空正文不带字段。 */
export function answerInquiryCommand(
  inquiryId: string,
  form: InquiryAnswerForm,
): Command {
  const text = form.text.trim();
  return {
    type: 'answer_inquiry',
    inquiryId,
    ...(form.optionIndex === null ? {} : { optionIndex: form.optionIndex }),
    ...(text.length === 0 ? {} : { text }),
    reason: form.reason.trim(),
  };
}
