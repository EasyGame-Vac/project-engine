import { describe, expect, it } from 'vitest';
import {
  INTAKE_SCHEMA_VERSION,
  RISK_ITEM_TYPE,
  buildIntakeContext,
  listGoals,
  type IntakeContext,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

function addVersion(svc: ReturnType<typeof makeService>, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function intake(
  state: Parameters<typeof buildIntakeContext>[0],
  text: string,
  options: Partial<Parameters<typeof buildIntakeContext>[2]> = {},
): IntakeContext {
  return buildIntakeContext(state, text, { generatedAt: GENERATED_AT, ...options });
}

describe('意图上下文 intake/v1', () => {
  it('按命中长度、类型顺序、id 固定排序，连续调用完全一致', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1 登录');
    const system = addNode(svc, svc.rootId, '登录', { type: 'system' });
    const itemShort = addNode(svc, version, '登录');
    const itemLong = addNode(svc, version, '登录功能');
    svc.dispatch({
      type: 'create_goal',
      name: '登录目标',
      content: '完成登录',
      scope: 'version',
      versionId: version,
    });
    const goalId = listGoals(svc.state).find((goal) => goal.name === '登录目标')!.id;
    const risk = addNode(svc, version, '登录风险', { type: RISK_ITEM_TYPE });

    const first = intake(svc.state, '登录功能 登录');
    const second = intake(svc.state, '登录功能 登录');

    expect(first).toEqual(second);
    expect(first.schemaVersion).toBe(INTAKE_SCHEMA_VERSION);
    expect(first.entities[0]).toMatchObject({
      id: itemLong,
      kind: 'item',
      score: 4,
      matchedBy: ['name', 'token'],
      matchedTerms: ['登录功能', '登录'],
    });
    // 其余命中长度都是 2：按 item → system → version → goal → risk 排列。
    expect(first.entities.slice(1).map((entry) => entry.kind)).toEqual([
      'item',
      'system',
      'version',
      'goal',
      'risk',
    ]);
    expect(first.entities.slice(1).map((entry) => entry.id)).toEqual([
      itemShort,
      system,
      version,
      goalId,
      risk,
    ]);
  });

  it('空意图是显式空态：空数组 / null，不猜测版本上下文', () => {
    const svc = makeService();
    addVersion(svc, 'V1');

    const result = intake(svc.state, '   ');

    expect(result.intent).toBe('');
    expect(result.entities).toEqual([]);
    expect(result.matched).toBe(false);
    expect(result.versionId).toBeNull();
    expect(result.version).toBeNull();
  });

  it('重名不猜：同名实体全部保留，多版本命中时不推断版本上下文', () => {
    const svc = makeService();
    const firstVersion = addVersion(svc, '同名版本');
    const secondVersion = addVersion(svc, '同名版本');
    const firstItem = addNode(svc, firstVersion, '登录');
    const secondItem = addNode(svc, secondVersion, '登录');

    const result = intake(svc.state, '同名版本 登录');

    expect(
      result.entities.filter((entry) => entry.kind === 'version').map((entry) => entry.id),
    ).toEqual([firstVersion, secondVersion]);
    expect(
      result.entities.filter((entry) => entry.kind === 'item').map((entry) => entry.id),
    ).toEqual([firstItem, secondItem]);
    expect(result.versionId).toBeNull();
    expect(result.version).toBeNull();

    const duplicate = catchDomainError(() =>
      intake(svc.state, '同名版本', { version: '同名版本' }),
    );
    expect(duplicate.code).toBe('DUPLICATE');
  });

  it('未知保持空数组 / null；显式未知版本 fail fast', () => {
    const svc = makeService();
    addVersion(svc, 'V1');

    const result = intake(svc.state, '完全不存在的东西');

    expect(result.entities).toEqual([]);
    expect(result.matched).toBe(false);
    expect(result.version).toBeNull();

    const missing = catchDomainError(() =>
      intake(svc.state, '完全不存在的东西', { version: '不存在的版本' }),
    );
    expect(missing.code).toBe('NODE_NOT_FOUND');
  });

  it('版本上下文：预期、版本目标、开放风险、未确认 Q&A；未知保持 null / 空数组', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1 登录');
    const otherVersion = addVersion(svc, 'V2 支付');
    addNode(svc, version, '登录事项');
    const risk = addNode(svc, version, '登录风险', {
      type: RISK_ITEM_TYPE,
      metadata: { severity: 'high', mitigation: '限流' },
    });
    const closed = addNode(svc, version, '已关闭风险', { type: RISK_ITEM_TYPE });
    svc.dispatch({ type: 'change_status', nodeId: closed, to: 'in_progress' });
    svc.dispatch({ type: 'change_status', nodeId: closed, to: 'review' });
    svc.dispatch({ type: 'complete_node', nodeId: closed, reason: '已处理' });

    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '登录可用',
    });
    svc.dispatch({
      type: 'create_goal',
      name: '登录目标',
      content: '完成登录',
      scope: 'version',
      versionId: version,
    });
    const goalId = listGoals(svc.state).find((goal) => goal.name === '登录目标')!.id;

    const versionQa = [
      {
        id: 'qa_2',
        versionId: version,
        question: '是否支持扫码',
        answer: '待定',
        confirmed: false,
        sortOrder: 2,
      },
      {
        id: 'qa_1',
        versionId: version,
        question: '是否支持短信',
        answer: '待定',
        confirmed: false,
        sortOrder: 1,
      },
      {
        id: 'qa_3',
        versionId: version,
        question: '已确认问题',
        answer: '是',
        confirmed: true,
      },
      {
        id: 'qa_4',
        versionId: otherVersion,
        question: '其它版本问题',
        answer: '待定',
        confirmed: false,
      },
    ];

    const result = intake(svc.state, 'V1 登录', { versionQa });

    expect(result.versionId).toBe(version);
    expect(result.version).toEqual({
      versionId: version,
      versionName: 'V1 登录',
      expectation: '登录可用',
      goals: [
        { id: goalId, name: '登录目标', content: '完成登录', status: 'draft' },
      ],
      openRisks: [
        { id: risk, name: '登录风险', severity: 'high', mitigation: '限流' },
      ],
      unconfirmedQa: [
        { id: 'qa_1', question: '是否支持短信', answer: '待定', relatedRef: '' },
        { id: 'qa_2', question: '是否支持扫码', answer: '待定', relatedRef: '' },
      ],
    });

    const emptyVersion = addVersion(svc, '空版本');
    const empty = intake(svc.state, '空版本');
    expect(empty.version).toEqual({
      versionId: emptyVersion,
      versionName: '空版本',
      expectation: null,
      goals: [],
      openRisks: [],
      unconfirmedQa: [],
    });
  });

  it('不修改 state、不产生事件、不改 revision', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    addNode(svc, version, '登录功能');
    svc.dispatch({
      type: 'set_version_expectation',
      versionId: version,
      expectation: '登录可用',
    });

    const before = JSON.stringify(svc.state);
    const revision = svc.state.project.revision;
    const events = svc.state.events.length;

    const first = intake(svc.state, '登录 V1');
    const second = intake(svc.state, '登录 V1');

    expect(first).toEqual(second);
    expect(JSON.stringify(svc.state)).toBe(before);
    expect(svc.state.project.revision).toBe(revision);
    expect(svc.state.events.length).toBe(events);
  });
});
