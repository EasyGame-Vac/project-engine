import { describe, expect, it } from 'vitest';
import {
  WORK_CONTRACT_RECORDED_EVENT_TYPE,
  WORK_CONTRACT_SCHEMA_VERSION,
  buildWorkContract,
  type Command,
  type DomainEvent,
  type ProjectService,
} from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService } from './helpers.js';

type RecordWorkContractCommand = Extract<Command, { type: 'record_work_contract' }>;

function addItem(
  svc: ProjectService,
  name: string,
  criteria: string[] = [],
  parentId = svc.rootId,
): string {
  return addNode(svc, parentId, name, {
    ...(criteria.length === 0
      ? {}
      : { criteria: criteria.map((description) => ({ description })) }),
  });
}

function criterionIdsOf(svc: ProjectService, itemId: string): string[] {
  return svc.state.items[itemId]!.criteria.map((criterion) => criterion.id);
}

function recordContract(
  svc: ProjectService,
  itemId: string,
  overrides: Partial<RecordWorkContractCommand> = {},
): DomainEvent {
  const criteriaIds = (svc.state.items[itemId]?.criteria ?? [])
    .map((criterion) => criterion.id)
    .slice(0, 1);
  return svc.dispatch({
    type: 'record_work_contract',
    itemId,
    criteriaIds,
    intent: '完成这一回合',
    stopConditions: ['验收通过'],
    reason: '记录回合契约',
    ...overrides,
  })[0]!;
}

describe('回合契约 work-contract/v1', () => {
  it('协议常量固定；record_work_contract 只追加一条事件，revision +1，不改事项与验收', () => {
    expect(WORK_CONTRACT_SCHEMA_VERSION).toBe('work-contract/v1');
    expect(WORK_CONTRACT_RECORDED_EVENT_TYPE).toBe('work.contract_recorded');

    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一', '条件二']);
    const [first, second] = criterionIdsOf(svc, item);
    const beforeItem = JSON.stringify(svc.state.items[item]);
    const beforeRevision = svc.revision;
    const beforeEvents = svc.state.events.length;

    const event = recordContract(svc, item, {
      criteriaIds: [` ${first} `, second!],
      intent: '  把契约记录成事实  ',
      stopConditions: ['  验收通过  ', '遇到阻塞'],
      assumptions: ['  接口保持兼容  '],
      reason: '  本轮只记录  ',
    });

    expect(event.type).toBe('work.contract_recorded');
    expect(event.nodeId).toBe(item);
    expect(event.projectRevision).toBe(beforeRevision + 1);
    expect(typeof event.payload['contractId']).toBe('string');
    expect((event.payload['contractId'] as string).length).toBeGreaterThan(0);
    expect(event.payload).toEqual({
      contractId: event.payload['contractId'],
      itemId: item,
      criteriaIds: [first, second],
      intent: '把契约记录成事实',
      stopConditions: ['验收通过', '遇到阻塞'],
      assumptions: ['接口保持兼容'],
      reason: '本轮只记录',
    });
    expect(svc.state.events).toHaveLength(beforeEvents + 1);
    // 事项、验收条件、状态与字段都没有变化。
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);
  });

  it('buildWorkContract：none → open；条件现状、证据数、检查结论、改动与历史读回', () => {
    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一', '条件二']);
    const [first, second] = criterionIdsOf(svc, item);

    const empty = buildWorkContract(svc.state, item);
    expect(empty).toMatchObject({
      schemaVersion: WORK_CONTRACT_SCHEMA_VERSION,
      projectId: svc.state.project.id,
      itemId: item,
      revision: svc.revision,
      status: 'none',
      latest: null,
      criteria: [],
      changesSince: { count: 0, recent: [] },
    });

    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'https://example.com/report',
      description: '测试报告',
      criterionIds: [first!],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: first!,
      command: 'pnpm test',
      exitCode: 0,
    });

    recordContract(svc, item, { criteriaIds: [first!, second!] });
    const contract = buildWorkContract(svc.state, item);
    const again = buildWorkContract(svc.state, item);
    expect(contract).toEqual(again);
    expect(JSON.stringify(contract)).toBe(JSON.stringify(again));

    expect(contract.status).toBe('open');
    expect(contract.latest).toMatchObject({
      intent: '完成这一回合',
      stopConditions: ['验收通过'],
      assumptions: [],
      reason: '记录回合契约',
    });
    expect(contract.latest!.revision).toBe(svc.revision);
    expect(contract.latest!.recordedAt).not.toBe('');
    expect(contract.criteria).toEqual([
      {
        id: first,
        description: '条件一',
        required: true,
        status: 'met',
        evidenceCount: 1,
        latestCheck: 'pass',
      },
      {
        id: second,
        description: '条件二',
        required: true,
        status: 'unknown',
        evidenceCount: 0,
        latestCheck: null,
      },
    ]);

    // 契约之后的改动按 revision 统计，最新在前。
    for (let index = 0; index < 7; index += 1) {
      svc.dispatch({
        type: 'record_change',
        itemId: item,
        commit: `abcdef${index}`,
        summary: `改动 ${index}`,
        files: [{ path: `src/file-${index}.ts` }],
      });
    }
    const withChanges = buildWorkContract(svc.state, item);
    expect(withChanges.changesSince.count).toBe(7);
    expect(withChanges.changesSince.recent).toHaveLength(5);
    expect(withChanges.changesSince.recent[0]!.summary).toBe('改动 6');
    expect(withChanges.changesSince.recent[4]!.summary).toBe('改动 2');

    // 再记录一次：latest 更新，历史仍留在事件流里，改动基线随之前移。
    recordContract(svc, item, { intent: '第二轮', reason: '再记录一次' });
    const nextContract = buildWorkContract(svc.state, item);
    expect(nextContract.latest!.intent).toBe('第二轮');
    expect(nextContract.changesSince).toEqual({ count: 0, recent: [] });
    expect(
      svc.state.events.filter((event) => event.type === 'work.contract_recorded'),
    ).toHaveLength(2);
  });

  it('record_work_contract 校验：非法事项、跨事项条件、重复条件、空意图与超限全部 fail fast', () => {
    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一', '条件二']);
    const liveOther = addItem(svc, '事项 B', ['别处条件']);
    const deleted = addItem(svc, '待删除', ['删除条件']);
    const [first, second] = criterionIdsOf(svc, item);
    const foreign = criterionIdsOf(svc, liveOther)[0]!;
    const manyCriteria = addItem(
      svc,
      '事项 C',
      Array.from({ length: 21 }, (_, index) => `条件 ${index}`),
    );

    svc.dispatch({ type: 'delete_node', nodeId: deleted, reason: '不再需要' });
    const cancelled = addItem(svc, '已取消', ['条件']);
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不做' });
    const completed = addItem(svc, '已完成');
    completeLeaf(svc, completed);

    const cases: Array<{ label: string; run: () => unknown; code: string }> = [
      {
        label: '事项不存在',
        run: () => recordContract(svc, 'item-missing'),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '事项已删除',
        run: () => recordContract(svc, deleted),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '事项已取消',
        run: () => recordContract(svc, cancelled),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '事项已完成',
        run: () => recordContract(svc, completed),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '跨事项条件',
        run: () => recordContract(svc, item, { criteriaIds: [foreign] }),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '重复条件',
        run: () => recordContract(svc, item, { criteriaIds: [first!, first!] }),
        code: 'DUPLICATE',
      },
      {
        label: '没有条件',
        run: () => recordContract(svc, item, { criteriaIds: [] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '条件超过 20 条',
        run: () =>
          recordContract(svc, manyCriteria, {
            criteriaIds: criterionIdsOf(svc, manyCriteria),
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空意图',
        run: () => recordContract(svc, item, { intent: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '意图超过 500 字',
        run: () => recordContract(svc, item, { intent: 'x'.repeat(501) }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '没有停止条件',
        run: () => recordContract(svc, item, { stopConditions: [] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '停止条件超过 5 条',
        run: () =>
          recordContract(svc, item, {
            stopConditions: Array.from({ length: 6 }, (_, index) => `停止 ${index}`),
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '停止条件超过 200 字',
        run: () => recordContract(svc, item, { stopConditions: ['x'.repeat(201)] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '假设超过 5 条',
        run: () =>
          recordContract(svc, item, {
            assumptions: Array.from({ length: 6 }, (_, index) => `假设 ${index}`),
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '假设超过 200 字',
        run: () => recordContract(svc, item, { assumptions: ['x'.repeat(201)] }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '原因为空',
        run: () => recordContract(svc, item, { reason: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '原因超过 2000 字',
        run: () => recordContract(svc, item, { reason: 'x'.repeat(2001) }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    for (const entry of cases) {
      const error = catchDomainError(entry.run);
      expect(error.code, entry.label).toBe(entry.code);
    }
    // 全部失败都不落库：revision 与事件流不变。
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(buildWorkContract(svc.state, item).status).toBe('none');
    // 合法边界仍可用：重复标志之外的真实条件。
    recordContract(svc, item, { criteriaIds: [first!, second!] });
    expect(buildWorkContract(svc.state, item).status).toBe('open');
  });

  it('坏 payload 跳过：不伪造默认值，旧记录缺 assumptions 时为空数组', () => {
    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一']);
    const [first] = criterionIdsOf(svc, item);
    recordContract(svc, item, { criteriaIds: [first!] });
    const base = svc.state.events[svc.state.events.length - 1]!;

    const bad = (eventId: string, offset: number, payload: Record<string, unknown>): DomainEvent => ({
      ...base,
      eventId,
      projectRevision: base.projectRevision + offset,
      payload,
    });
    const validPayload = {
      contractId: 'contract-old',
      itemId: item,
      criteriaIds: [first!],
      intent: '旧契约',
      stopConditions: ['完成'],
      reason: '旧事件',
    };
    const events = [
      ...svc.state.events,
      // 缺 intent / stopConditions / reason：整条跳过。
      bad('event-bad-1', 1, { contractId: 'bad-1', itemId: item, criteriaIds: [first!] }),
      // 非数组条件：整条跳过。
      bad('event-bad-2', 2, { ...validPayload, contractId: 'bad-2', criteriaIds: 'nope' }),
      // 空意图：整条跳过。
      bad('event-bad-3', 3, { ...validPayload, contractId: 'bad-3', intent: '   ' }),
      // 假设不是字符串数组：整条跳过。
      bad('event-bad-4', 4, { ...validPayload, contractId: 'bad-4', assumptions: [1] }),
      // 旧事件缺 assumptions：读回空数组。
      bad('event-old', 5, validPayload),
      // 别的事项的契约：不影响本事项投影。
      bad('event-other', 6, { ...validPayload, contractId: 'other', itemId: 'item-other' }),
    ];
    const state = { ...svc.state, events };

    const contract = buildWorkContract(state, item);
    expect(contract.status).toBe('open');
    expect(contract.latest).toMatchObject({
      contractId: 'contract-old',
      intent: '旧契约',
      stopConditions: ['完成'],
      assumptions: [],
      reason: '旧事件',
    });
    expect(contract.latest!.revision).toBe(base.projectRevision + 5);
    expect(contract.criteria.map((criterion) => criterion.id)).toEqual([first]);
  });

  it('已删除事项不能读回契约；条件后来被移除时该条跳过而不是伪造', () => {
    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一', '条件二']);
    const [first] = criterionIdsOf(svc, item);
    recordContract(svc, item, { criteriaIds: [first!] });

    svc.dispatch({
      type: 'update_criterion',
      nodeId: item,
      criterionId: first!,
      description: '条件一（改名）',
    });
    const renamed = buildWorkContract(svc.state, item);
    expect(renamed.criteria[0]!.description).toBe('条件一（改名）');

    svc.dispatch({ type: 'delete_node', nodeId: item, reason: '删除' });
    const error = catchDomainError(() => buildWorkContract(svc.state, item));
    expect(error.code).toBe('NODE_NOT_FOUND');
  });
});
