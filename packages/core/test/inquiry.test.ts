import { describe, expect, it } from 'vitest';
import {
  INQUIRY_SCHEMA_VERSION,
  buildInquiries,
  findInquiry,
  type Command,
  type DomainEvent,
  type ProjectService,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, makeService } from './helpers.js';

type RecordInquiryCommand = Extract<Command, { type: 'record_inquiry' }>;

/** 默认一条合法问询，overrides 覆盖任意字段。 */
function recordInquiry(
  svc: ProjectService,
  overrides: Partial<RecordInquiryCommand> = {},
): string {
  const event = svc.dispatch({
    type: 'record_inquiry',
    scope: 'project',
    question: '要不要做？',
    options: [{ label: '做' }, { label: '不做' }],
    blocking: false,
    ...overrides,
  })[0]!;
  return String(event.payload['inquiryId']);
}

function createGoal(svc: ProjectService, name = '目标'): string {
  return svc.dispatch({
    type: 'create_goal',
    name,
    content: '完成',
    scope: 'longterm',
  })[0]!.nodeId!;
}

describe('问询 inquiry/v1', () => {
  it('record_inquiry 只追加 inquiry.recorded：字段规范化，实体 / 目标 / 版本 / 进度不变，revision +1', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const items = svc.state.items;
    const goals = svc.state.goals;
    const versions = svc.state.versions;
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const events = svc.dispatch({
      type: 'record_inquiry',
      scope: 'item',
      scopeId: `  ${item}  `,
      question: '  要不要做？  ',
      options: [
        { label: '  做  ', tradeoff: '  成本高  ' },
        { label: '不做' },
      ],
      recommendationIndex: 0,
      blocking: true,
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('inquiry.recorded');
    expect(events[0]!.nodeId).toBe(item);
    expect(events[0]!.payload).toEqual({
      inquiryId: expect.any(String),
      scope: 'item',
      scopeId: item,
      question: '要不要做？',
      options: [
        { label: '做', tradeoff: '成本高' },
        { label: '不做', tradeoff: null },
      ],
      recommendationIndex: 0,
      blocking: true,
    });
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events).toHaveLength(eventCount + 1);
    expect(svc.state.items).toEqual(items);
    expect(svc.state.goals).toEqual(goals);
    expect(svc.state.versions).toEqual(versions);
    expect(svc.state.items[item]).toBeDefined();
  });

  it('record_inquiry 参数校验：范围、问题、选项、建议下标、blocking 全部 fail fast 且不落库', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const deleted = addNode(svc, svc.rootId, '会被删除');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const cases: Array<{ run: () => unknown; code: string; label: string }> = [
      {
        label: '非法 scope',
        run: () => recordInquiry(svc, { scope: 'bogus' as never }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: 'project 不接受 scopeId',
        run: () => recordInquiry(svc, { scope: 'project', scopeId: item }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '非 project 缺 scopeId',
        run: () => recordInquiry(svc, { scope: 'version' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '实体不存在',
        run: () => recordInquiry(svc, { scope: 'item', scopeId: 'missing' }),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '实体已删除',
        run: () => recordInquiry(svc, { scope: 'item', scopeId: deleted }),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: 'scope 与实体种类不匹配',
        run: () => recordInquiry(svc, { scope: 'version', scopeId: item }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '问题为空',
        run: () => recordInquiry(svc, { question: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '问题超长',
        run: () => recordInquiry(svc, { question: 'x'.repeat(2001) }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '没有选项',
        run: () => recordInquiry(svc, { options: [] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '选项超过 5 条',
        run: () =>
          recordInquiry(svc, {
            options: Array.from({ length: 6 }, (_, index) => ({ label: `选项 ${index}` })),
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '选项标签为空',
        run: () => recordInquiry(svc, { options: [{ label: '   ' }] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '选项标签超长',
        run: () => recordInquiry(svc, { options: [{ label: 'x'.repeat(201) }] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '选项标签重复（去空白后）',
        run: () => recordInquiry(svc, { options: [{ label: 'A' }, { label: ' A ' }] }),
        code: 'DUPLICATE',
      },
      {
        label: '取舍为空',
        run: () => recordInquiry(svc, { options: [{ label: 'A', tradeoff: '   ' }] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '取舍超长',
        run: () =>
          recordInquiry(svc, { options: [{ label: 'A', tradeoff: 'x'.repeat(501) }] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '建议下标越界',
        run: () => recordInquiry(svc, { recommendationIndex: 2 }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '建议下标为负',
        run: () => recordInquiry(svc, { recommendationIndex: -1 }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '建议下标不是整数',
        run: () => recordInquiry(svc, { recommendationIndex: 0.5 }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: 'blocking 不是布尔',
        run: () => recordInquiry(svc, { blocking: 'yes' as never }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const entry of cases) {
      const error = catchDomainError(entry.run);
      expect(error.code, entry.label).toBe(entry.code);
      expect(svc.revision, entry.label).toBe(revision);
      expect(svc.state.events, entry.label).toHaveLength(eventCount);
    }
  });

  it('范围解析：五种 scope 都命中当前项目实体；project 的 scopeId 固定为 null', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const system = addNode(svc, svc.rootId, '系统', { type: 'system' });
    const version = addNode(svc, svc.rootId, '版本', { type: 'version' });
    const goal = createGoal(svc, '目标');

    const cases: Array<{
      scope: RecordInquiryCommand['scope'];
      scopeId: string | undefined;
      expectedId: string | null;
      expectedName: string;
    }> = [
      { scope: 'project', scopeId: undefined, expectedId: null, expectedName: '测试项目' },
      { scope: 'version', scopeId: version, expectedId: version, expectedName: '版本' },
      { scope: 'goal', scopeId: goal, expectedId: goal, expectedName: '目标' },
      { scope: 'item', scopeId: item, expectedId: item, expectedName: '事项' },
      { scope: 'system', scopeId: system, expectedId: system, expectedName: '系统' },
    ];

    for (const entry of cases) {
      const id = recordInquiry(svc, {
        scope: entry.scope,
        ...(entry.scopeId === undefined ? {} : { scopeId: entry.scopeId }),
      });
      const inquiry = findInquiry(svc.state, id)!;
      expect(inquiry.scope).toBe(entry.scope);
      expect(inquiry.scopeId).toBe(entry.expectedId);
      expect(inquiry.scopeName).toBe(entry.expectedName);
      expect(inquiry.staleScope).toBe(false);
      expect(inquiry.status).toBe('open');
    }

    // 记录后被删除：名称保留，staleScope 变为 true。
    const beforeDelete = recordInquiry(svc, { scope: 'item', scopeId: item });
    svc.dispatch({ type: 'delete_node', nodeId: item });
    const stale = findInquiry(svc.state, beforeDelete)!;
    expect(stale.staleScope).toBe(true);
    expect(stale.scopeName).toBe('事项');
  });

  it('answer_inquiry：只追加 inquiry.answered，派生选项标签；同一问询第二次回答被拒绝且 revision 不变', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const inquiryId = recordInquiry(svc, {
      scope: 'item',
      scopeId: item,
      options: [{ label: 'A' }, { label: 'B' }],
      recommendationIndex: 1,
      blocking: true,
    });
    expect(findInquiry(svc.state, inquiryId)!.recommendationIndex).toBe(1);

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const events = svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: `  ${inquiryId}  `,
      optionIndex: 1,
      reason: '  选 B  ',
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('inquiry.answered');
    expect(events[0]!.nodeId).toBe(item);
    expect(events[0]!.payload).toEqual({
      inquiryId,
      optionIndex: 1,
      text: null,
      reason: '选 B',
    });
    expect(svc.revision).toBe(revision + 1);
    expect(svc.state.events).toHaveLength(eventCount + 1);

    const answered = findInquiry(svc.state, inquiryId)!;
    expect(answered.status).toBe('answered');
    expect(answered.answer).toMatchObject({
      optionIndex: 1,
      optionLabel: 'B',
      text: null,
      reason: '选 B',
      answeredRevision: revision + 1,
    });

    const revisionAfter = svc.revision;
    const eventsAfter = svc.state.events.length;
    const error = catchDomainError(() =>
      svc.dispatch({
        type: 'answer_inquiry',
        inquiryId,
        optionIndex: 0,
        reason: '再回答一次',
      }),
    );
    expect(error.code).toBe('DUPLICATE');
    expect(svc.revision).toBe(revisionAfter);
    expect(svc.state.events).toHaveLength(eventsAfter);
    expect(findInquiry(svc.state, inquiryId)!.answer?.optionIndex).toBe(1);
  });

  it('answer_inquiry 参数校验：未知 id、缺选项 / 文本、下标越界、文本 / 原因长度全部拒绝', () => {
    const svc = makeService();
    const inquiryId = recordInquiry(svc);
    const revision = svc.revision;
    const eventCount = svc.state.events.length;

    const cases: Array<{ run: () => unknown; code: string; label: string }> = [
      {
        label: '空 id',
        run: () =>
          svc.dispatch({ type: 'answer_inquiry', inquiryId: '  ', optionIndex: 0, reason: 'x' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '未知 id',
        run: () =>
          svc.dispatch({
            type: 'answer_inquiry',
            inquiryId: 'missing',
            optionIndex: 0,
            reason: 'x',
          }),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '选项与文本都没有',
        run: () => svc.dispatch({ type: 'answer_inquiry', inquiryId, reason: 'x' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '下标越界',
        run: () =>
          svc.dispatch({ type: 'answer_inquiry', inquiryId, optionIndex: 2, reason: 'x' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '下标为负',
        run: () =>
          svc.dispatch({ type: 'answer_inquiry', inquiryId, optionIndex: -1, reason: 'x' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '下标不是整数',
        run: () =>
          svc.dispatch({ type: 'answer_inquiry', inquiryId, optionIndex: 0.5, reason: 'x' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '文本为空',
        run: () =>
          svc.dispatch({ type: 'answer_inquiry', inquiryId, text: '   ', reason: 'x' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '文本超长',
        run: () =>
          svc.dispatch({
            type: 'answer_inquiry',
            inquiryId,
            text: 'x'.repeat(2001),
            reason: 'x',
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '原因为空',
        run: () =>
          svc.dispatch({ type: 'answer_inquiry', inquiryId, optionIndex: 0, reason: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '原因超长',
        run: () =>
          svc.dispatch({
            type: 'answer_inquiry',
            inquiryId,
            optionIndex: 0,
            reason: 'x'.repeat(2001),
          }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    for (const entry of cases) {
      const error = catchDomainError(entry.run);
      expect(error.code, entry.label).toBe(entry.code);
      expect(svc.revision, entry.label).toBe(revision);
      expect(svc.state.events, entry.label).toHaveLength(eventCount);
    }
    expect(findInquiry(svc.state, inquiryId)!.status).toBe('open');
  });

  it('answer_inquiry 支持纯文本或选项 + 文本', () => {
    const svc = makeService();
    const textOnly = recordInquiry(svc);
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: textOnly,
      text: '  就这样  ',
      reason: '补充说明',
    });
    expect(findInquiry(svc.state, textOnly)!.answer).toMatchObject({
      optionIndex: null,
      optionLabel: null,
      text: '就这样',
    });

    const both = recordInquiry(svc);
    svc.dispatch({
      type: 'answer_inquiry',
      inquiryId: both,
      optionIndex: 0,
      text: '选第一个',
      reason: '理由',
    });
    expect(findInquiry(svc.state, both)!.answer).toMatchObject({
      optionIndex: 0,
      optionLabel: '做',
      text: '选第一个',
    });
  });

  it('旧 / 坏 payload 容错：跳过必要字段非法的事件，缺失字段保持 null / false，不伪造默认值', () => {
    const svc = makeService();
    const projectId = svc.state.project.id;
    const baseRevision = svc.revision;
    const event = (
      type: DomainEvent['type'],
      payload: Record<string, unknown>,
      eventId: string,
      revision: number,
      eventProjectId = projectId,
    ): DomainEvent => ({
      eventId,
      projectId: eventProjectId,
      nodeId: null,
      actorId: 'legacy',
      actorType: 'user',
      type,
      projectRevision: revision,
      occurredAt: FIXED_START,
      payload,
      correlationId: null,
      reason: null,
    });

    const legacyEvents: DomainEvent[] = [
      event('inquiry.recorded', { scope: 'project', question: '缺 id' }, 'bad-1', baseRevision + 1),
      event(
        'inquiry.recorded',
        { inquiryId: 'bad-scope', scope: 'bogus', question: '非法范围' },
        'bad-2',
        baseRevision + 2,
      ),
      event(
        'inquiry.recorded',
        { inquiryId: 'bad-question', scope: 'project' },
        'bad-3',
        baseRevision + 3,
      ),
      event(
        'inquiry.recorded',
        { inquiryId: 'legacy', scope: 'item', question: '旧问询' },
        'legacy-record',
        baseRevision + 4,
      ),
      event(
        'inquiry.recorded',
        {
          inquiryId: 'legacy-options',
          scope: 'project',
          question: '旧选项',
          options: [{ label: 'A' }, { label: '   ' }, { label: 42 }, { label: 'B', tradeoff: 7 }],
          recommendationIndex: 5,
          blocking: 'yes',
        },
        'legacy-options-record',
        baseRevision + 5,
      ),
      event(
        'inquiry.recorded',
        { inquiryId: 'legacy', scope: 'project', question: '重复 id 不覆盖第一条' },
        'legacy-duplicate',
        baseRevision + 6,
      ),
      event(
        'inquiry.answered',
        { inquiryId: 'missing', optionIndex: 0, reason: '未知问询' },
        'bad-answer-1',
        baseRevision + 7,
      ),
      event(
        'inquiry.answered',
        { inquiryId: 'legacy', optionIndex: 3, reason: '下标越界' },
        'bad-answer-2',
        baseRevision + 8,
      ),
      event(
        'inquiry.answered',
        { inquiryId: 'legacy-options', optionIndex: 0 },
        'bad-answer-3',
        baseRevision + 9,
      ),
      event(
        'inquiry.answered',
        { inquiryId: 'legacy-options', reason: '没有选项或文本' },
        'bad-answer-4',
        baseRevision + 10,
      ),
      event(
        'inquiry.answered',
        { inquiryId: 'legacy-options', text: '补充回答', reason: '第一条有效' },
        'legacy-answer-1',
        baseRevision + 11,
      ),
      event(
        'inquiry.answered',
        { inquiryId: 'legacy-options', text: '后来的回答', reason: '第二条' },
        'legacy-answer-2',
        baseRevision + 12,
      ),
      event(
        'inquiry.recorded',
        { inquiryId: 'other-project', scope: 'project', question: '别的项目' },
        'other-project-record',
        baseRevision + 13,
        'other-project',
      ),
    ];
    const state = { ...svc.state, events: [...svc.state.events, ...legacyEvents] };

    const board = buildInquiries(state);
    expect(board.entries.map((entry) => entry.id)).toEqual(['legacy', 'legacy-options']);

    const legacy = board.entries.find((entry) => entry.id === 'legacy')!;
    expect(legacy).toMatchObject({
      question: '旧问询',
      scope: 'item',
      scopeId: null,
      scopeName: null,
      staleScope: true,
      blocking: false,
      recommendationIndex: null,
      options: [],
      status: 'open',
      answer: null,
    });

    const options = board.entries.find((entry) => entry.id === 'legacy-options')!;
    expect(options.options).toEqual([
      { label: 'A', tradeoff: null },
      { label: 'B', tradeoff: null },
    ]);
    expect(options.recommendationIndex).toBeNull();
    expect(options.blocking).toBe(false);
    expect(options.status).toBe('answered');
    expect(options.answer).toMatchObject({
      optionIndex: null,
      optionLabel: null,
      text: '补充回答',
      reason: '第一条有效',
    });
  });

  it('固定排序与稳定输出：open 在前 → blocking 在前 → askedRevision 倒序 → id 升序', () => {
    const svc = makeService();
    const first = recordInquiry(svc, { question: '普通问题' });
    const second = recordInquiry(svc, { question: '阻塞问题 B', blocking: true });
    const third = recordInquiry(svc, { question: '阻塞问题 C', blocking: true });
    svc.dispatch({ type: 'answer_inquiry', inquiryId: first, optionIndex: 0, reason: '先答' });

    const board = buildInquiries(svc.state);
    expect(board.entries.map((entry) => entry.id)).toEqual([third, second, first]);
    expect(board.entries.map((entry) => entry.status)).toEqual(['open', 'open', 'answered']);
    expect(board.counts).toEqual({ open: 2, blocking: 2, answered: 1 });
    expect(board.truncated).toBe(false);
    expect(buildInquiries(svc.state)).toEqual(board);

    // 同一 revision 的 legacy 事件：askedRevision 相同按 id 升序。
    const duplicateRevision = svc.revision + 1;
    const legacy = (inquiryId: string, eventId: string): DomainEvent => ({
      eventId,
      projectId: svc.state.project.id,
      nodeId: null,
      actorId: 'legacy',
      actorType: 'user',
      type: 'inquiry.recorded',
      projectRevision: duplicateRevision,
      occurredAt: FIXED_START,
      payload: { inquiryId, scope: 'project', question: inquiryId },
      correlationId: null,
      reason: null,
    });
    const tied = buildInquiries({
      ...svc.state,
      events: [...svc.state.events, legacy('inquiry-b', 'tie-b'), legacy('inquiry-a', 'tie-a')],
    });
    const tiedIds = tied.entries
      .filter((entry) => entry.id === 'inquiry-a' || entry.id === 'inquiry-b')
      .map((entry) => entry.id);
    expect(tiedIds).toEqual(['inquiry-a', 'inquiry-b']);
  });

  it('上限、过滤与计数：counts 统计过滤后的全部条目，entries 截断并置 truncated', () => {
    const svc = makeService();
    recordInquiry(svc, { question: '一' });
    recordInquiry(svc, { question: '二', blocking: true });
    recordInquiry(svc, { question: '三' });

    const limited = buildInquiries(svc.state, { limit: 2 });
    expect(limited.entries).toHaveLength(2);
    expect(limited.truncated).toBe(true);
    expect(limited.counts).toEqual({ open: 3, blocking: 1, answered: 0 });

    const open = buildInquiries(svc.state, { status: 'open' });
    expect(open.entries).toHaveLength(3);
    expect(open.counts.answered).toBe(0);

    const answered = buildInquiries(svc.state, { status: 'answered' });
    expect(answered.entries).toEqual([]);
    expect(answered.counts).toEqual({ open: 0, blocking: 0, answered: 0 });

    expect(() => buildInquiries(svc.state, { limit: 0 })).toThrowError();
    expect(() => buildInquiries(svc.state, { status: 'bogus' as never })).toThrowError();
  });

  it('age：注入 generatedAt 时按天计算，未注入或无法解析时为 null', () => {
    const svc = makeService();
    const inquiryId = recordInquiry(svc);
    const askedAt = svc.state.events.find(
      (event) => event.type === 'inquiry.recorded' && event.payload['inquiryId'] === inquiryId,
    )!.occurredAt;

    expect(findInquiry(svc.state, inquiryId)!.age).toBeNull();
    const twoDaysLater = new Date(Date.parse(askedAt) + 2 * 86_400_000).toISOString();
    expect(
      buildInquiries(svc.state, { generatedAt: twoDaysLater }).entries[0]!.age,
    ).toBe(2);
    expect(
      buildInquiries(svc.state, { generatedAt: 'not-a-date' }).entries[0]!.age,
    ).toBeNull();
    // 生成时刻早于提出时刻：不返回负年龄。
    const earlier = new Date(Date.parse(askedAt) - 86_400_000).toISOString();
    expect(buildInquiries(svc.state, { generatedAt: earlier }).entries[0]!.age).toBe(0);
  });

  it('固定字段与只读：输出只含协议字段，投影不修改 state、不产生事件、不改 revision', () => {
    const svc = makeService();
    const item = addNode(svc, svc.rootId, '事项');
    const inquiryId = recordInquiry(svc, { scope: 'item', scopeId: item });
    svc.dispatch({ type: 'answer_inquiry', inquiryId, optionIndex: 0, reason: '回答' });

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    const snapshot = JSON.stringify(svc.state);

    const board = buildInquiries(svc.state, { generatedAt: svc.state.project.updatedAt });
    findInquiry(svc.state, inquiryId);

    expect(board.schemaVersion).toBe('inquiry/v1');
    expect(INQUIRY_SCHEMA_VERSION).toBe('inquiry/v1');
    expect(Object.keys(board).sort()).toEqual([
      'counts',
      'entries',
      'projectId',
      'revision',
      'schemaVersion',
      'truncated',
    ]);
    expect(Object.keys(board.entries[0]!).sort()).toEqual([
      'age',
      'answer',
      'askedAt',
      'askedBy',
      'askedRevision',
      'blocking',
      'id',
      'options',
      'question',
      'recommendationIndex',
      'scope',
      'scopeId',
      'scopeName',
      'staleScope',
      'status',
    ]);
    expect(Object.keys(board.entries[0]!.answer!).sort()).toEqual([
      'answeredAt',
      'answeredBy',
      'answeredRevision',
      'optionIndex',
      'optionLabel',
      'reason',
      'text',
    ]);

    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(JSON.stringify(svc.state)).toBe(snapshot);
  });
});
