import { describe, expect, it } from 'vitest';
import {
  WORK_LEASE_REASON_MAX_LENGTH,
  WORK_LEASE_SCHEMA_VERSION,
  WORK_LEASE_SESSION_MAX_LENGTH,
  WORK_LEASE_TTL_DEFAULT_MINUTES,
  WORK_LEASE_TTL_MAX_MINUTES,
  WORK_LEASE_TTL_MIN_MINUTES,
  activeWorkLease,
  projectWorkLeases,
  type Command,
  type DomainEvent,
} from '../src/index.js';
import { FIXED_START, addNode, catchDomainError, completeLeaf, makeService } from './helpers.js';

/** 手动时钟：测试自己推进时间，过期只由注入的 now 决定。 */
function manualClock(start = FIXED_START) {
  let current = Date.parse(start);
  return {
    clock: () => new Date(current).toISOString(),
    now: () => new Date(current).toISOString(),
    set: (iso: string) => {
      current = Date.parse(iso);
    },
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function leaseService() {
  const clock = manualClock();
  const svc = makeService('租约项目', { context: { clock: clock.clock } });
  return { svc, clock };
}

function eventOf(events: readonly DomainEvent[], type: string): DomainEvent {
  const event = events.find((entry) => entry.type === type);
  if (event === undefined) throw new Error(`缺少事件：${type}`);
  return event;
}

function claim(
  svc: ReturnType<typeof makeService>,
  nodeId: string,
  extra: { ttlMinutes?: number; session?: string; reason?: string } = {},
): DomainEvent {
  return eventOf(
    svc.dispatch({
      type: 'claim_work',
      nodeId,
      reason: extra.reason ?? '开始工作',
      ...(extra.ttlMinutes === undefined ? {} : { ttlMinutes: extra.ttlMinutes }),
      ...(extra.session === undefined ? {} : { session: extra.session }),
    }),
    'work.claimed',
  );
}

function leaseIdOf(event: DomainEvent): string {
  const leaseId = event.payload['leaseId'];
  if (typeof leaseId !== 'string') throw new Error('认领事件缺少 leaseId');
  return leaseId;
}

function expiresAtOf(event: DomainEvent): string {
  const expiresAt = event.payload['expiresAt'];
  if (typeof expiresAt !== 'string') throw new Error('认领事件缺少 expiresAt');
  return expiresAt;
}

describe('工作租约 work-lease/v1', () => {
  it('认领只追加 work.claimed，不改事项；默认 TTL 60 分钟、默认会话为操作者 id', () => {
    const { svc, clock } = leaseService();
    const item = addNode(svc, svc.rootId, '登录校验');
    const before = svc.state.items[item]!;
    svc.withActor({ id: 'agent-a', type: 'agent' });

    const event = claim(svc, item);
    expect(event.type).toBe('work.claimed');
    expect(event.actorId).toBe('agent-a');
    expect(event.actorType).toBe('agent');
    expect(event.payload['nodeId']).toBe(item);
    expect(event.payload['session']).toBe('agent-a');
    expect(event.payload['baseRevision']).toBe(svc.revision - 1);
    expect(event.payload['fromLeaseId']).toBeNull();
    expect(Date.parse(expiresAtOf(event)) - Date.parse(FIXED_START)).toBe(
      WORK_LEASE_TTL_DEFAULT_MINUTES * 60_000,
    );

    // 只追加事件：事项字段 / 版本完全不变。
    expect(svc.state.items[item]).toEqual(before);

    const projection = projectWorkLeases(svc.state, clock.now());
    expect(projection.schemaVersion).toBe(WORK_LEASE_SCHEMA_VERSION);
    expect(projection.leases).toHaveLength(1);
    expect(projection.leases[0]!.status).toBe('active');
    expect(projection.leases[0]!.active).toBe(true);
    expect(projection.counts).toMatchObject({ active: 1, total: 1 });
    expect(activeWorkLease(svc.state, item, clock.now())?.leaseId).toBe(leaseIdOf(event));
  });

  it('已有有效租约时返回 WORK_LEASED 并带持有人；交还后他人可认领', () => {
    const { svc, clock } = leaseService();
    const item = addNode(svc, svc.rootId, '登录校验');
    svc.withActor({ id: 'agent-a', type: 'agent' });
    const first = claim(svc, item, { session: 'agent-a' });

    const blocked = catchDomainError(() =>
      svc.dispatch({ type: 'claim_work', nodeId: item, reason: '抢占' }),
    );
    expect(blocked).toBeInstanceOf(Error);
    expect(blocked.code).toBe('WORK_LEASED');
    expect(blocked.details['holder']).toBe('agent-a');
    expect(blocked.details['leaseId']).toBe(leaseIdOf(first));
    expect(blocked.details['session']).toBe('agent-a');
    expect(blocked.message).toContain('agent-a');

    const released = eventOf(
      svc.dispatch({ type: 'release_work', nodeId: item, reason: '交还' }),
      'work.lease_released',
    );
    expect(released.payload).toEqual({
      leaseId: leaseIdOf(first),
      nodeId: item,
      reason: '交还',
      forced: false,
    });
    expect(projectWorkLeases(svc.state, clock.now()).counts.released).toBe(1);

    svc.withActor({ id: 'agent-b', type: 'agent' });
    const second = claim(svc, item, { session: 'agent-b' });
    // 已交还的租约不再作为接替来源。
    expect(second.payload['fromLeaseId']).toBeNull();
    expect(second.payload['session']).toBe('agent-b');
  });

  it('Agent 不能交还他人的租约；人可以 --force 强制交还', () => {
    const { svc } = leaseService();
    const item = addNode(svc, svc.rootId, '登录校验');
    svc.withActor({ id: 'agent-a', type: 'agent' });
    const first = claim(svc, item);

    svc.withActor({ id: 'agent-b', type: 'agent' });
    const agentDenied = catchDomainError(() =>
      svc.dispatch({ type: 'release_work', nodeId: item, reason: '替人交还', force: true }),
    );
    expect(agentDenied.code).toBe('WORK_LEASE_NOT_OWNER');
    expect(agentDenied.details['holder']).toBe('agent-a');

    svc.withActor({ id: 'human', type: 'user' });
    const userDenied = catchDomainError(() =>
      svc.dispatch({ type: 'release_work', nodeId: item, reason: '人交还' }),
    );
    expect(userDenied.code).toBe('WORK_LEASE_NOT_OWNER');
    expect(userDenied.message).toContain('--force');

    const forced = eventOf(
      svc.dispatch({ type: 'release_work', nodeId: item, reason: '人强制交还', force: true }),
      'work.lease_released',
    );
    expect(forced.payload['leaseId']).toBe(leaseIdOf(first));
    expect(forced.payload['forced']).toBe(true);
    expect(forced.actorId).toBe('human');
  });

  it('过期只按注入时钟判断，不阻断再次认领；旧租约显示 expired 后被接替为 superseded', () => {
    const { svc, clock } = leaseService();
    const item = addNode(svc, svc.rootId, '登录校验');
    svc.withActor({ id: 'agent-a', type: 'agent' });
    const first = claim(svc, item, { ttlMinutes: 5 });
    const firstId = leaseIdOf(first);

    clock.set(expiresAtOf(first));
    const expired = projectWorkLeases(svc.state, clock.now());
    expect(expired.leases[0]!.status).toBe('expired');
    expect(expired.leases[0]!.active).toBe(false);
    expect(activeWorkLease(svc.state, item, clock.now())).toBeNull();

    svc.withActor({ id: 'agent-b', type: 'agent' });
    const second = claim(svc, item, { ttlMinutes: 5, session: 'agent-b' });
    expect(second.payload['fromLeaseId']).toBe(firstId);

    clock.advance(60_000);
    const projection = projectWorkLeases(svc.state, clock.now());
    const old = projection.leases.find((lease) => lease.leaseId === firstId);
    const current = projection.leases.find((lease) => lease.leaseId === leaseIdOf(second));
    expect(old?.status).toBe('superseded');
    expect(current?.status).toBe('active');
    expect(projection.counts).toMatchObject({ active: 1, superseded: 1, total: 2 });
  });

  it('TTL 边界：默认 60，允许 5 / 1440，拒绝越界与非整数', () => {
    const { svc } = leaseService();
    const defaultItem = addNode(svc, svc.rootId, '默认');
    const minItem = addNode(svc, svc.rootId, '最短');
    const maxItem = addNode(svc, svc.rootId, '最长');
    const badItem = addNode(svc, svc.rootId, '非法');

    expect(
      Date.parse(expiresAtOf(claim(svc, defaultItem))) - Date.parse(FIXED_START),
    ).toBe(WORK_LEASE_TTL_DEFAULT_MINUTES * 60_000);
    expect(Date.parse(expiresAtOf(claim(svc, minItem, { ttlMinutes: 5 }))) - Date.parse(FIXED_START)).toBe(
      WORK_LEASE_TTL_MIN_MINUTES * 60_000,
    );
    expect(
      Date.parse(expiresAtOf(claim(svc, maxItem, { ttlMinutes: 1440 }))) - Date.parse(FIXED_START),
    ).toBe(WORK_LEASE_TTL_MAX_MINUTES * 60_000);

    for (const ttl of [4, 1441, 5.5]) {
      const error = catchDomainError(() =>
        svc.dispatch({ type: 'claim_work', nodeId: badItem, ttlMinutes: ttl, reason: '非法 TTL' }),
      );
      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(error.message).toContain('租约时长');
    }
  });

  it('会话标签 ≤64 字、原因 1–500 字；空原因与超限都 fail fast', () => {
    const { svc } = leaseService();
    const item = addNode(svc, svc.rootId, '长度');

    const longSession = catchDomainError(() =>
      svc.dispatch({
        type: 'claim_work',
        nodeId: item,
        session: 'x'.repeat(WORK_LEASE_SESSION_MAX_LENGTH + 1),
        reason: '原因',
      }),
    );
    expect(longSession.code).toBe('INVALID_ARGUMENT');
    expect(longSession.message).toContain('会话标签');

    const emptySession = catchDomainError(() =>
      svc.dispatch({ type: 'claim_work', nodeId: item, session: '  ', reason: '原因' }),
    );
    expect(emptySession.code).toBe('INVALID_ARGUMENT');

    const emptyReason = catchDomainError(() =>
      svc.dispatch({ type: 'claim_work', nodeId: item, reason: '  ' }),
    );
    expect(emptyReason.code).toBe('INVALID_ARGUMENT');

    const longReason = catchDomainError(() =>
      svc.dispatch({
        type: 'claim_work',
        nodeId: item,
        reason: 'x'.repeat(WORK_LEASE_REASON_MAX_LENGTH + 1),
      }),
    );
    expect(longReason.code).toBe('INVALID_ARGUMENT');
    expect(longReason.message).toContain('认领原因');

    // 恰好 64 / 500 是合法边界。
    const ok = claim(svc, item, {
      session: 'x'.repeat(WORK_LEASE_SESSION_MAX_LENGTH),
      reason: 'y'.repeat(WORK_LEASE_REASON_MAX_LENGTH),
    });
    expect(ok.payload['session']).toBe('x'.repeat(WORK_LEASE_SESSION_MAX_LENGTH));
  });

  it('已完成 / 已取消 / 已删除事项不能认领', () => {
    const { svc } = leaseService();
    const completed = addNode(svc, svc.rootId, '完成');
    completeLeaf(svc, completed);
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'claim_work', nodeId: completed, reason: '认领完成事项' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    const cancelled = addNode(svc, svc.rootId, '取消');
    svc.dispatch({ type: 'cancel_node', nodeId: cancelled, reason: '不做' });
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'claim_work', nodeId: cancelled, reason: '认领取消事项' }),
      ).code,
    ).toBe('INVALID_ARGUMENT');

    const deleted = addNode(svc, svc.rootId, '删除');
    svc.dispatch({ type: 'delete_node', nodeId: deleted });
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'claim_work', nodeId: deleted, reason: '认领删除事项' }),
      ).code,
    ).toBe('NODE_NOT_FOUND');
  });

  it('没有有效租约时交还 fail fast；事项完成 / 取消后租约读作 item_closed', () => {
    const { svc, clock } = leaseService();
    const item = addNode(svc, svc.rootId, '登录校验');
    expect(
      catchDomainError(() =>
        svc.dispatch({ type: 'release_work', nodeId: item, reason: '没有租约' }),
      ).code,
    ).toBe('WORK_LEASE_NOT_FOUND');

    svc.withActor({ id: 'agent-a', type: 'agent' });
    claim(svc, item);
    clock.set(new Date(Date.parse(FIXED_START) + WORK_LEASE_TTL_DEFAULT_MINUTES * 60_000).toISOString());
    const expiredRelease = catchDomainError(() =>
      svc.dispatch({ type: 'release_work', nodeId: item, reason: '过期后交还' }),
    );
    expect(expiredRelease.code).toBe('WORK_LEASE_NOT_FOUND');
    expect(expiredRelease.details['latestStatus']).toBe('expired');

    clock.set(FIXED_START);
    svc.dispatch({ type: 'cancel_node', nodeId: item, reason: '不做' });
    const projection = projectWorkLeases(svc.state, clock.now());
    expect(projection.leases[0]!.status).toBe('item_closed');
    expect(projection.counts.item_closed).toBe(1);
  });

  it('固定排序、按事项过滤、计数与截断；坏 payload 整条跳过', () => {
    const { svc, clock } = leaseService();
    const first = addNode(svc, svc.rootId, '一号');
    const second = addNode(svc, svc.rootId, '二号');
    const third = addNode(svc, svc.rootId, '三号');
    svc.withActor({ id: 'agent-a', type: 'agent' });
    claim(svc, first);
    claim(svc, second);
    claim(svc, third);

    const limited = projectWorkLeases(svc.state, clock.now(), { limit: 2 });
    // 同一状态按认领 revision 倒序：最新在前。
    expect(limited.leases.map((lease) => lease.nodeId)).toEqual([third, second]);
    expect(limited.counts).toMatchObject({ active: 3, total: 3 });
    expect(limited.truncated).toBe(true);
    expect(limited.limit).toBe(2);

    const filtered = projectWorkLeases(svc.state, clock.now(), { itemId: first });
    expect(filtered.leases.map((lease) => lease.nodeId)).toEqual([first]);
    expect(filtered.counts.total).toBe(1);

    const badEvent: DomainEvent = {
      ...svc.state.events[svc.state.events.length - 1]!,
      eventId: 'event-bad-lease',
      type: 'work.claimed',
      payload: { leaseId: 'lease-bad' },
    };
    const withBad = { ...svc.state, events: [...svc.state.events, badEvent] };
    expect(projectWorkLeases(withBad, clock.now()).counts.total).toBe(3);
  });
});

describe('工作租约独占守卫', () => {
  it('他人持有有效租约时 Agent 不能完成 / 取消 / 流转 / 重开 / 删除，details 含持有人与过期时间', () => {
    const { svc } = leaseService();
    const item = addNode(svc, svc.rootId, '登录校验');
    svc.withActor({ id: 'agent-a', type: 'agent' });
    const claimed = claim(svc, item, { ttlMinutes: 5, session: 'session-a' });

    svc.withActor({ id: 'agent-b', type: 'agent' });
    const commands: Command[] = [
      { type: 'complete_node', nodeId: item },
      { type: 'cancel_node', nodeId: item, reason: '不做' },
      { type: 'change_status', nodeId: item, to: 'in_progress' },
      { type: 'reopen_node', nodeId: item },
      { type: 'delete_node', nodeId: item },
    ];
    for (const command of commands) {
      const error = catchDomainError(() => svc.dispatch(command));
      expect(error.code).toBe('WORK_LEASED');
      expect(error.details['holder']).toBe('agent-a');
      expect(error.details['session']).toBe('session-a');
      expect(error.details['expiresAt']).toBe(expiresAtOf(claimed));
      expect(String(error.details['releaseHint'])).toContain('work release');
    }
  });

  it('持有人自己可以推进；过期后他人可以推进', () => {
    const { svc, clock } = leaseService();
    const held = addNode(svc, svc.rootId, '持有人推进');
    svc.withActor({ id: 'agent-a', type: 'agent' });
    claim(svc, held, { ttlMinutes: 5 });
    completeLeaf(svc, held);
    expect(svc.state.items[held]!.status).toBe('completed');
    expect(projectWorkLeases(svc.state, clock.now()).counts.item_closed).toBe(1);

    const expiring = addNode(svc, svc.rootId, '过期后推进');
    const claimed = claim(svc, expiring, { ttlMinutes: 5 });
    clock.set(expiresAtOf(claimed));
    svc.withActor({ id: 'agent-b', type: 'agent' });
    completeLeaf(svc, expiring);
    expect(svc.state.items[expiring]!.status).toBe('completed');
  });

  it('人不受租约阻断，并可用 work release --force 收走租约', () => {
    const { svc, clock } = leaseService();
    const item = addNode(svc, svc.rootId, '人监督');
    svc.withActor({ id: 'agent-a', type: 'agent' });
    const claimed = claim(svc, item, { ttlMinutes: 5 });

    svc.withActor({ id: 'human', type: 'user' });
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'in_progress' });
    const forced = eventOf(
      svc.dispatch({ type: 'release_work', nodeId: item, reason: '人接管', force: true }),
      'work.lease_released',
    );
    expect(forced.payload['leaseId']).toBe(leaseIdOf(claimed));
    expect(forced.payload['forced']).toBe(true);
    expect(activeWorkLease(svc.state, item, clock.now())).toBeNull();

    // 收走租约后 Agent 可以继续。
    svc.withActor({ id: 'agent-b', type: 'agent' });
    svc.dispatch({ type: 'change_status', nodeId: item, to: 'review' });
  });

  it('无租约项目行为不变：Agent 直接完成', () => {
    const { svc } = leaseService();
    const item = addNode(svc, svc.rootId, '无租约');
    svc.withActor({ id: 'agent-b', type: 'agent' });
    completeLeaf(svc, item);
    expect(svc.state.items[item]!.status).toBe('completed');
  });
});
