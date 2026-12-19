import { describe, expect, it } from 'vitest';
import {
  WORK_CONTRACT_RECORDED_EVENT_TYPE,
  WORK_CONTRACT_SCHEMA_VERSION,
  WORK_DEVIATION_ACKNOWLEDGED_EVENT_TYPE,
  WORK_DEVIATION_ACK_REASON_MAX_LENGTH,
  WORK_RECONCILE_SCHEMA_VERSION,
  buildVerification,
  buildWorkContract,
  buildWorkReconcile,
  draftWorkVerdictPlan,
  verificationRefutedUnresolved,
  verificationSummaryFor,
  type Command,
  type DomainEvent,
  type ProjectService,
  type WorkReconcileCode,
} from '../src/index.js';
import { addNode, catchDomainError, completeLeaf, makeService, submitForReview } from './helpers.js';

type RecordWorkContractCommand = Extract<Command, { type: 'record_work_contract' }>;
type AcknowledgeWorkDeviationCommand = Extract<Command, { type: 'acknowledge_work_deviation' }>;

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

  it('确认偏差只追加一条事件；重复确认以最新为准，重新记录契约后旧确认不再适用', () => {
    expect(WORK_DEVIATION_ACKNOWLEDGED_EVENT_TYPE).toBe('work.deviation_acknowledged');
    expect(WORK_RECONCILE_SCHEMA_VERSION).toBe('reconcile/v1');

    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一']);
    const [criterionId] = criterionIdsOf(svc, item);
    recordContract(svc, item, { criteriaIds: [criterionId!] });

    const before = buildWorkReconcile(svc.state, item);
    expect(before.deviations.map((entry) => entry.code)).toEqual([
      'criterion_unmet',
      'no_evidence',
    ]);
    expect(before.deviations.every((entry) => !entry.acknowledged)).toBe(true);
    expect(before.ready).toBe(false);

    const beforeItem = JSON.stringify(svc.state.items[item]);
    const beforeRevision = svc.revision;
    const beforeEvents = svc.state.events.length;
    const ack = svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'criterion_unmet',
      entityId: `  ${criterionId!}  `,
      reason: '  已人工核对，接受该偏差  ',
    });
    expect(ack).toHaveLength(1);
    expect(ack[0]!.type).toBe('work.deviation_acknowledged');
    expect(ack[0]!.nodeId).toBe(item);
    expect(ack[0]!.projectRevision).toBe(beforeRevision + 1);
    expect(ack[0]!.reason).toBe('已人工核对，接受该偏差');
    expect(ack[0]!.payload).toMatchObject({
      itemId: item,
      code: 'criterion_unmet',
      entityId: criterionId,
      reason: '已人工核对，接受该偏差',
    });
    expect(typeof ack[0]!.payload['ackId']).toBe('string');
    const firstContractId = ack[0]!.payload['contractId'];
    expect(typeof firstContractId).toBe('string');
    expect(svc.state.events).toHaveLength(beforeEvents + 1);
    // 事项、验收条件、证据与状态都不变。
    expect(JSON.stringify(svc.state.items[item])).toBe(beforeItem);

    const after = buildWorkReconcile(svc.state, item);
    const acknowledged = after.deviations.find((entry) => entry.code === 'criterion_unmet')!;
    expect(acknowledged).toMatchObject({
      code: 'criterion_unmet',
      severity: 'blocking',
      entityId: criterionId,
      acknowledged: true,
      ackReason: '已人工核对，接受该偏差',
      ackActorId: 'tester',
      ackRevision: beforeRevision + 1,
      ackEventId: ack[0]!.eventId,
      ackRecordedAt: ack[0]!.occurredAt,
    });
    // 另一条偏差未确认，仍阻止 ready。
    expect(after.deviations.find((entry) => entry.code === 'no_evidence')!.acknowledged).toBe(
      false,
    );
    expect(after.ready).toBe(false);

    // 同一偏差重复确认：追加新事件，最新一条用于投影，历史保留。
    const repeated = svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'criterion_unmet',
      entityId: criterionId!,
      reason: '再次确认',
    });
    expect(repeated[0]!.projectRevision).toBe(beforeRevision + 2);
    const latest = buildWorkReconcile(svc.state, item).deviations.find(
      (entry) => entry.code === 'criterion_unmet',
    )!;
    expect(latest.ackReason).toBe('再次确认');
    expect(latest.ackEventId).toBe(repeated[0]!.eventId);
    expect(latest.ackRevision).toBe(beforeRevision + 2);
    expect(
      svc.state.events.filter((event) => event.type === 'work.deviation_acknowledged'),
    ).toHaveLength(2);

    // 重新记录契约后 contractId 变化：旧确认不再适用于新契约。
    recordContract(svc, item, {
      criteriaIds: [criterionId!],
      intent: '第二回合',
      reason: '重新记录契约',
    });
    const recontracted = buildWorkReconcile(svc.state, item);
    expect(recontracted.contractId).not.toBe(firstContractId);
    expect(recontracted.deviations.every((entry) => !entry.acknowledged)).toBe(true);
    expect(recontracted.deviations.every((entry) => entry.ackReason === null)).toBe(true);
    expect(recontracted.deviations.every((entry) => entry.ackEventId === null)).toBe(true);

    // 人为写入指向别的契约的确认（跨契约 ack）：不适用于当前契约。
    const base = svc.state.events[svc.state.events.length - 1]!;
    const otherContractAck: DomainEvent = {
      ...base,
      eventId: 'event-ack-other-contract',
      type: 'work.deviation_acknowledged',
      projectRevision: base.projectRevision + 1,
      payload: {
        ackId: 'ack-other-contract',
        itemId: item,
        contractId: 'contract-other',
        code: 'criterion_unmet',
        entityId: criterionId,
        reason: '跨契约确认',
      },
    };
    const crossContract = buildWorkReconcile(
      { ...svc.state, events: [...svc.state.events, otherContractAck] },
      item,
    );
    expect(crossContract.deviations.every((entry) => !entry.acknowledged)).toBe(true);
  });

  it('未解决 refuted 进入对账：blocking、ack 保留严重度与计数、survived 后消失、无契约不生效', () => {
    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一', '条件二']);
    const [first, second] = criterionIdsOf(svc, item);

    // 让契约条件的事实其余部分都满足，只剩反证这一条。
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'https://example.com/report',
      criterionIds: [first!],
    });
    svc.dispatch({
      type: 'record_check',
      nodeId: item,
      criterionId: first!,
      command: 'pnpm test',
      exitCode: 0,
    });
    recordContract(svc, item, { criteriaIds: [first!] });

    const challenge = (
      criterionId: string,
      outcome: 'refuted' | 'survived' | 'unknown',
    ): void => {
      svc.dispatch({
        type: 'record_challenge',
        itemId: item,
        criterionId,
        method: 'test',
        outcome,
        attempt: `尝试 ${outcome}`,
        reason: `结论 ${outcome}`,
      });
    };

    // 契约未引用的条件有反证也不产生偏差。
    challenge(second!, 'refuted');
    expect(buildWorkReconcile(svc.state, item).deviations.map((entry) => entry.code)).toEqual([]);

    challenge(first!, 'refuted');
    const refuted = buildWorkReconcile(svc.state, item);
    expect(
      refuted.deviations.map((entry) => [entry.code, entry.severity, entry.entityId]),
    ).toEqual([['challenge_refuted', 'blocking', first]]);
    expect(refuted.counts).toMatchObject({ blocking: 1, total: 1 });
    expect(refuted.ready).toBe(false);
    expect(refuted.deviations[0]!.acknowledged).toBe(false);

    // unknown 不解决 refuted。
    challenge(first!, 'unknown');
    expect(buildWorkReconcile(svc.state, item).deviations.map((entry) => entry.code)).toEqual([
      'challenge_refuted',
    ]);

    // ack 后不再阻断，但偏差仍保留 blocking 与计数。
    svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'challenge_refuted',
      entityId: first!,
      reason: '已复核反证，仍接受该条件',
    });
    const acked = buildWorkReconcile(svc.state, item);
    expect(acked.deviations).toHaveLength(1);
    expect(acked.deviations[0]).toMatchObject({
      code: 'challenge_refuted',
      severity: 'blocking',
      entityId: first,
      acknowledged: true,
      ackReason: '已复核反证，仍接受该条件',
    });
    expect(acked.counts).toMatchObject({ blocking: 1, total: 1 });
    expect(acked.ready).toBe(true);

    // 新的 survived 让偏差消失。
    challenge(first!, 'survived');
    const survived = buildWorkReconcile(svc.state, item);
    expect(survived.deviations).toEqual([]);
    expect(survived.ready).toBe(true);

    // 无契约：不产生 challenge_refuted，只有 contract_missing(info)。
    const noContract = addItem(svc, '无契约事项', ['条件一']);
    const [noContractCriterion] = criterionIdsOf(svc, noContract);
    svc.dispatch({
      type: 'record_challenge',
      itemId: noContract,
      criterionId: noContractCriterion!,
      method: 'inspection',
      outcome: 'refuted',
      attempt: '只读检查发现缺口',
      reason: '存在反例',
    });
    const missing = buildWorkReconcile(svc.state, noContract);
    expect(missing.deviations.map((entry) => entry.code)).toEqual(['contract_missing']);
  });

  it('验证进入回合对账：refuted 阻断 accept / complete，ack 后可继续，survived 解除，self / stale 只提醒', () => {
    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一', '条件二']);
    const [first, second] = criterionIdsOf(svc, item);
    for (const criterionId of [first!, second!]) {
      svc.dispatch({
        type: 'submit_evidence',
        nodeId: item,
        uri: `https://example.com/${criterionId}`,
        criterionIds: [criterionId],
      });
    }
    recordContract(svc, item, { criteriaIds: [first!] });
    submitForReview(svc, item);

    const verify = (
      criterionId: string,
      outcome: 'refuted' | 'survived' | 'unknown',
    ): void => {
      svc.dispatch({
        type: 'record_verification',
        itemId: item,
        criterionId,
        method: 'test',
        outcome,
        attempt: `尝试 ${outcome}`,
        reason: `结论 ${outcome}`,
      });
    };
    const accept = (): Command[] =>
      draftWorkVerdictPlan(svc.state, item, { verdict: 'accept', reason: '尝试接受' });

    // 契约未引用的条件即使被反驳，也不进入对账。
    verify(second!, 'refuted');
    expect(buildWorkReconcile(svc.state, item).deviations).toEqual([]);

    verify(first!, 'refuted');
    const refuted = buildWorkReconcile(svc.state, item);
    expect(
      refuted.deviations.map((entry) => [entry.code, entry.severity, entry.entityId]),
    ).toEqual([['verification_refuted', 'blocking', first]]);
    expect(refuted.counts).toEqual({ blocking: 1, warning: 0, info: 0, total: 1 });
    expect(refuted.ready).toBe(false);

    const projection = buildVerification(svc.state, item);
    expect(verificationRefutedUnresolved(projection, first!)).toBe(true);
    expect(verificationSummaryFor(projection, first!)).toMatchObject({
      criterionId: first,
      status: 'refuted',
      refutedUnresolved: true,
      selfOnly: false,
      stale: false,
      heuristic: true,
    });

    expect(catchDomainError(accept).code).toBe('WORK_CONTRACT_DEVIATION');
    expect(
      catchDomainError(() => svc.dispatch({ type: 'complete_node', nodeId: item })).code,
    ).toBe('WORK_CONTRACT_DEVIATION');

    // ack 后可继续：偏差保留 blocking 与计数，但 accept 不再被阻断。
    svc.dispatch({
      type: 'acknowledge_work_deviation',
      itemId: item,
      code: 'verification_refuted',
      entityId: first!,
      reason: '已复核反驳，仍接受该条件',
    });
    const acked = buildWorkReconcile(svc.state, item);
    expect(acked.deviations[0]).toMatchObject({
      code: 'verification_refuted',
      severity: 'blocking',
      acknowledged: true,
      ackReason: '已复核反驳，仍接受该条件',
    });
    expect(acked.counts).toEqual({ blocking: 1, warning: 0, info: 0, total: 1 });
    expect(acked.ready).toBe(true);
    expect(accept()).toEqual([
      { type: 'complete_node', nodeId: item, reason: '尝试接受' },
    ]);

    // 新的 survived 自动解除反驳；self 只提醒，不阻断。
    verify(first!, 'survived');
    expect(verificationRefutedUnresolved(buildVerification(svc.state, item), first!)).toBe(false);
    const survived = buildWorkReconcile(svc.state, item);
    expect(survived.deviations.map((entry) => entry.code)).toEqual([
      'verification_self_only',
    ]);
    expect(survived.counts).toEqual({ blocking: 0, warning: 1, info: 0, total: 1 });
    expect(survived.ready).toBe(true);

    // 主张基线前进后旧尝试过期：新增 stale warning，仍不阻断。
    svc.dispatch({
      type: 'submit_evidence',
      nodeId: item,
      uri: 'https://example.com/later',
      criterionIds: [first!],
    });
    const stale = buildWorkReconcile(svc.state, item);
    expect(stale.deviations.map((entry) => entry.code)).toEqual([
      'verification_self_only',
      'verification_stale',
    ]);
    expect(stale.counts).toEqual({ blocking: 0, warning: 2, info: 0, total: 2 });
    expect(stale.counts.blocking + stale.counts.warning + stale.counts.info).toBe(
      stale.counts.total,
    );
    expect(stale.ready).toBe(true);

    const completed = svc.dispatch({ type: 'complete_node', nodeId: item });
    expect(completed.map((event) => event.type)).toEqual(['item.completed']);

    // 无契约：验证不进入对账，仍只有 contract_missing(info)。
    const noContract = addItem(svc, '无契约事项', ['条件一']);
    const [noContractCriterion] = criterionIdsOf(svc, noContract);
    submitForReview(svc, noContract);
    svc.dispatch({
      type: 'record_verification',
      itemId: noContract,
      criterionId: noContractCriterion!,
      method: 'inspection',
      outcome: 'refuted',
      attempt: '只读检查发现缺口',
      reason: '存在反驳',
    });
    const missing = buildWorkReconcile(svc.state, noContract);
    expect(missing.deviations.map((entry) => entry.code)).toEqual(['contract_missing']);
    expect(missing.deviations[0]!.severity).toBe('info');
  });

  it('确认偏差校验：无契约、未知 code、非当前偏差、原因非法与终态事项全部 fail fast 且不落库', () => {
    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一']);
    const [criterionId] = criterionIdsOf(svc, item);
    recordContract(svc, item, { criteriaIds: [criterionId!] });

    const noContract = addItem(svc, '无契约事项', ['条件一']);
    const [noContractCriterion] = criterionIdsOf(svc, noContract);
    const missing = addItem(svc, '不存在的事项', ['条件一']);
    svc.dispatch({ type: 'delete_node', nodeId: missing, reason: '删除' });
    const deleted = addItem(svc, '待删除', ['条件一']);
    svc.dispatch({ type: 'delete_node', nodeId: deleted, reason: '删除' });
    const cancelled = addItem(svc, '已取消', ['条件一']);
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不做' });
    const completed = addItem(svc, '已完成');
    completeLeaf(svc, completed);

    const ack = (
      target: string,
      overrides: Partial<AcknowledgeWorkDeviationCommand> = {},
    ): DomainEvent[] =>
      svc.dispatch({
        type: 'acknowledge_work_deviation',
        itemId: target,
        code: 'criterion_unmet',
        entityId: criterionId!,
        reason: '确认偏差',
        ...overrides,
      });

    const cases: Array<{ label: string; run: () => unknown; code: string }> = [
      {
        label: '事项不存在',
        run: () => ack('item-missing'),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '事项已删除',
        run: () => ack(deleted),
        code: 'NODE_NOT_FOUND',
      },
      {
        label: '事项已取消',
        run: () => ack(cancelled),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '事项已完成',
        run: () => ack(completed),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '无契约',
        run: () =>
          ack(noContract, {
            code: 'criterion_unmet',
            entityId: noContractCriterion!,
          }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '未知 code',
        run: () => ack(item, { code: 'unknown_code' as WorkReconcileCode }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: 'code + entity 不是当前偏差',
        run: () => ack(item, { code: 'criterion_unmet', entityId: item }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '跨事项条件 id',
        run: () => ack(item, { entityId: noContractCriterion! }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空 entity',
        run: () => ack(item, { entityId: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '空原因',
        run: () => ack(item, { reason: '   ' }),
        code: 'INVALID_ARGUMENT',
      },
      {
        label: '原因超过上限',
        run: () =>
          ack(item, { reason: 'x'.repeat(WORK_DEVIATION_ACK_REASON_MAX_LENGTH + 1) }),
        code: 'INVALID_ARGUMENT',
      },
    ];

    const revision = svc.revision;
    const eventCount = svc.state.events.length;
    for (const entry of cases) {
      const error = catchDomainError(entry.run);
      expect(error.code, entry.label).toBe(entry.code);
    }
    expect(svc.revision).toBe(revision);
    expect(svc.state.events).toHaveLength(eventCount);
    expect(
      svc.state.events.filter((event) => event.type === 'work.deviation_acknowledged'),
    ).toHaveLength(0);

    // 原因上限边界仍可用；写入后的确认字段完整。
    const boundary = ack(item, {
      reason: 'x'.repeat(WORK_DEVIATION_ACK_REASON_MAX_LENGTH),
    });
    expect(boundary).toHaveLength(1);
    expect(svc.revision).toBe(revision + 1);
  });

  it('坏 payload 跳过：缺字段、未知 code 或空原因都不伪造确认', () => {
    const svc = makeService();
    const item = addItem(svc, '事项 A', ['条件一']);
    const [criterionId] = criterionIdsOf(svc, item);
    recordContract(svc, item, { criteriaIds: [criterionId!] });
    const contractId = buildWorkReconcile(svc.state, item).contractId!;
    const base = svc.state.events[svc.state.events.length - 1]!;
    const ackEvent = (
      eventId: string,
      offset: number,
      payload: Record<string, unknown>,
    ): DomainEvent => ({
      ...base,
      eventId,
      type: 'work.deviation_acknowledged',
      projectRevision: base.projectRevision + offset,
      payload,
    });
    const valid = {
      ackId: 'ack-valid',
      itemId: item,
      contractId,
      code: 'criterion_unmet',
      entityId: criterionId,
      reason: '有效确认',
    };
    const events = [
      ...svc.state.events,
      ackEvent('event-ack-bad-1', 1, { ...valid, ackId: '  ' }),
      ackEvent('event-ack-bad-2', 2, { ...valid, code: 'not_a_code' }),
      ackEvent('event-ack-bad-3', 3, { ...valid, reason: '   ' }),
      ackEvent('event-ack-bad-4', 4, { ...valid, contractId: '' }),
    ];
    const reconcile = buildWorkReconcile({ ...svc.state, events }, item);
    expect(reconcile.deviations.every((entry) => !entry.acknowledged)).toBe(true);
    expect(reconcile.ready).toBe(false);

    const validEvent = ackEvent('event-ack-valid', 5, valid);
    const withValid = buildWorkReconcile(
      { ...svc.state, events: [...events, validEvent] },
      item,
    );
    const acked = withValid.deviations.find((entry) => entry.code === 'criterion_unmet')!;
    expect(acked).toMatchObject({
      acknowledged: true,
      ackReason: '有效确认',
      ackEventId: 'event-ack-valid',
    });
  });
});
