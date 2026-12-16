import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  createSequentialIds,
  createSteppingClock,
  type Command,
  type NewNodeInput,
} from '@project-engine/core';
import {
  answerInquiryCommand,
  inquiryAgeText,
  inquiryAnswerFormError,
  inquiryAnsweredText,
  inquiryById,
  inquiryListEmptyText,
  inquiryOptionsText,
  inquiryRecommendationText,
  inquiryScopeText,
  itemInquiries,
  openInquiries,
  projectInquiries,
} from '../src/pages/inquiry';

const FIXED_START = '2026-11-24T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: '测试项目', status: 'in_progress' },
    {
      context: {
        ids: createSequentialIds(),
        clock: createSteppingClock(FIXED_START),
        actor: { id: 'tester', type: 'user' },
      },
    },
  );
}

function addNode(
  svc: ProjectService,
  parentId: string,
  name: string,
  input: Partial<NewNodeInput> = {},
): string {
  const events = svc.dispatch({
    type: 'create_node',
    parentId,
    input: { name, ...input },
  });
  const id = events.find((event) => event.nodeId !== null)?.nodeId;
  if (id === undefined || id === null) throw new Error('期望实体创建事件');
  return id;
}

type RecordInquiryCommand = Extract<Command, { type: 'record_inquiry' }>;

function recordInquiry(svc: ProjectService, overrides: Partial<RecordInquiryCommand> = {}): string {
  const events = svc.dispatch({
    type: 'record_inquiry',
    scope: 'project',
    question: '要不要做？',
    options: [{ label: '做' }, { label: '不做' }],
    blocking: false,
    ...overrides,
  });
  const event = events[0];
  if (event === undefined) throw new Error('期望 inquiry.recorded 事件');
  return String(event.payload['inquiryId']);
}

describe('问询投影收窄', () => {
  it('itemInquiries 只收该事项、所属版本与项目范围，默认只列未答', () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, '版本一', { type: 'version' });
    const item = addNode(svc, version, '事项一');
    const other = addNode(svc, version, '事项二');
    const system = addNode(svc, svc.rootId, '系统一', { type: 'system' });

    const projectInquiry = recordInquiry(svc, { question: '项目范围' });
    const itemInquiry = recordInquiry(svc, {
      scope: 'item',
      scopeId: item,
      question: '事项范围',
    });
    const versionInquiry = recordInquiry(svc, {
      scope: 'version',
      scopeId: version,
      question: '版本范围',
    });
    recordInquiry(svc, { scope: 'item', scopeId: other, question: '别的事项' });
    recordInquiry(svc, { scope: 'system', scopeId: system, question: '系统范围' });

    const open = itemInquiries(svc.state, item, { generatedAt: svc.state.project.updatedAt });
    expect(open.map((entry) => entry.id).sort()).toEqual(
      [projectInquiry, itemInquiry, versionInquiry].sort(),
    );

    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: projectInquiry,
      optionIndex: 0,
      reason: '先做',
    });

    const openAfter = itemInquiries(svc.state, item);
    expect(openAfter.some((entry) => entry.id === projectInquiry)).toBe(false);

    const all = itemInquiries(svc.state, item, { includeAnswered: true });
    const answered = all.find((entry) => entry.id === projectInquiry);
    expect(answered?.status).toBe('answered');
    expect(answered?.answer?.optionLabel).toBe('做');
  });

  it('projectInquiries / openInquiries 只做状态过滤，计数与条目来自 core', () => {
    const svc = makeService();
    const open = recordInquiry(svc);
    const answered = recordInquiry(svc);
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: answered,
      text: '就这样',
      reason: '补充',
    });

    const board = projectInquiries(svc.state);
    expect(board.counts).toEqual({ open: 1, blocking: 0, answered: 1 });
    expect(board.entries).toHaveLength(2);
    expect(openInquiries(svc.state).map((entry) => entry.id)).toEqual([open]);
    expect(
      projectInquiries(svc.state, { status: 'answered' }).entries.map((entry) => entry.id),
    ).toEqual([answered]);
    expect(inquiryById(svc.state, open)?.status).toBe('open');
    expect(inquiryById(svc.state, 'missing')).toBeNull();
  });

  it('展示辅助只读投影字段：范围、选项、建议、年龄与已回答摘要', () => {
    const svc = makeService();
    const version = addNode(svc, svc.rootId, '版本一', { type: 'version' });
    const item = addNode(svc, version, '事项一');
    const id = recordInquiry(svc, {
      scope: 'item',
      scopeId: item,
      question: '选哪个？',
      options: [
        { label: 'A', tradeoff: '快' },
        { label: 'B' },
      ],
      recommendationIndex: 1,
      blocking: true,
    });

    const base = inquiryById(svc.state, id)!;
    const generatedAt = new Date(Date.parse(base.askedAt) + 2 * 86_400_000).toISOString();
    const entry = inquiryById(svc.state, id, generatedAt)!;
    expect(inquiryScopeText(entry)).toBe('事项「事项一」');
    expect(inquiryOptionsText(entry)).toBe('0. A（快）；1. B');
    expect(inquiryRecommendationText(entry)).toBe('建议 1：B');
    expect(inquiryAgeText(entry)).toBe('已提出 2 天');
    expect(inquiryAnsweredText(entry)).toBeNull();

    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: id,
      optionIndex: 1,
      text: '选 B',
      reason: '更快',
    });
    expect(inquiryAnsweredText(inquiryById(svc.state, id)!)).toBe(
      '选项：B · 正文：选 B · 原因：更快',
    );
  });

  it('没有问询时返回空数组与明确空态', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');

    expect(itemInquiries(svc.state, item)).toEqual([]);
    expect(inquiryListEmptyText(false)).toContain('没有待回答');
    expect(inquiryListEmptyText(true)).toContain('还没有问询');
  });
});

describe('问询回答表单', () => {
  const options = [
    { label: 'A', tradeoff: null },
    { label: 'B', tradeoff: null },
  ];

  it('选项与正文至少一个，原因必填', () => {
    expect(
      inquiryAnswerFormError({ optionIndex: null, text: '  ', reason: '说明' }, options),
    ).toContain('选项与正文至少提供一个');
    expect(
      inquiryAnswerFormError({ optionIndex: 0, text: '', reason: '  ' }, options),
    ).toContain('必须填写回答原因');
    expect(
      inquiryAnswerFormError({ optionIndex: 0, text: '', reason: '选 A' }, options),
    ).toBeNull();
    expect(
      inquiryAnswerFormError({ optionIndex: null, text: '自由回答', reason: '补充' }, options),
    ).toBeNull();
  });

  it('选项下标与正文 / 原因长度按命令层口径提前拒绝', () => {
    expect(
      inquiryAnswerFormError({ optionIndex: 2, text: '', reason: '越界' }, options),
    ).toContain('选项下标');
    expect(
      inquiryAnswerFormError({ optionIndex: null, text: 'x'.repeat(2001), reason: '长' }, options),
    ).toContain('2000');
    expect(
      inquiryAnswerFormError({ optionIndex: 0, text: '', reason: 'x'.repeat(2001) }, options),
    ).toContain('2000');
  });

  it('只构造 answer_inquiry：去空白，空选项 / 空正文不带字段', () => {
    expect(
      answerInquiryCommand('inq-1', { optionIndex: 1, text: '  ', reason: ' 选 B ' }),
    ).toEqual({
      type: 'answer_inquiry',
      inquiryId: 'inq-1',
      optionIndex: 1,
      reason: '选 B',
    });
    expect(
      answerInquiryCommand('inq-2', { optionIndex: null, text: ' 就这样 ', reason: '补充' }),
    ).toEqual({
      type: 'answer_inquiry',
      inquiryId: 'inq-2',
      text: '就这样',
      reason: '补充',
    });
  });
});
