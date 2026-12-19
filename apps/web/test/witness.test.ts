import { describe, expect, it } from 'vitest';
import {
  ProjectService,
  WITNESS_COMMAND_MAX_LENGTH,
  WITNESS_DEFAULT_TIMEOUT_MS,
  WITNESS_TIMEOUT_MAX_MS,
  WITNESS_TIMEOUT_MIN_MS,
  createSequentialIds,
  createSteppingClock,
  type NewNodeInput,
} from '@project-engine/core';
import {
  EMPTY_WITNESS_FORM,
  WITNESS_EMPTY_TEXT,
  WITNESS_FORM_LIMITS_TEXT,
  witnessBindCommand,
  witnessBindingText,
  witnessClearCommand,
  witnessCriterionViews,
  witnessEmptyText,
  witnessFormError,
  witnessFormFromView,
  witnessLatestText,
  witnessRunCommand,
  witnessStaleReasonText,
  witnessStatus,
  witnessStatusLabel,
  witnessStatusTone,
} from '../src/pages/witness';

const FIXED_START = '2026-11-24T09:00:00.000Z';

function makeService(): ProjectService {
  return ProjectService.create(
    { name: '见证测试', status: 'in_progress' },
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

function addItem(svc: ProjectService): string {
  const version = addNode(svc, svc.rootId, '版本一', { type: 'version' });
  return addNode(svc, version, '事项一');
}

function addCriterion(svc: ProjectService, nodeId: string, description = '测试通过'): string {
  svc.dispatch({ type: 'add_criterion', nodeId, description, required: true });
  const criteria = svc.state.items[nodeId]!.criteria;
  return criteria[criteria.length - 1]!.id;
}

function bind(
  svc: ProjectService,
  nodeId: string,
  criterionId: string,
  command = 'pnpm test',
  expectedExitCode?: number,
  timeoutMs?: number,
): void {
  svc.dispatch({
    type: 'set_criterion_witness',
    nodeId,
    criterionId,
    command,
    ...(expectedExitCode === undefined ? {} : { expectedExitCode }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function check(
  svc: ProjectService,
  nodeId: string,
  criterionId: string,
  exitCode: number,
  command = 'pnpm test',
): void {
  svc.dispatch({ type: 'record_check', nodeId, criterionId, command, exitCode });
}

let changeSequence = 0;

function recordChange(svc: ProjectService, itemId: string): void {
  changeSequence += 1;
  svc.dispatch({
    type: 'record_change',
    itemId,
    commit: changeSequence.toString(16).padStart(40, '0'),
    summary: '修改实现',
    files: [{ path: 'src/order.ts' }],
  });
}

describe('见证展示模型', () => {
  it('没有绑定时是显式空态，绑定后展示命令与最近退出码', () => {
    const svc = makeService();
    const item = addItem(svc);
    const criterion = addCriterion(svc, item);

    const empty = witnessCriterionViews(svc.state, item);
    expect(empty).toHaveLength(1);
    expect(empty[0]).toMatchObject({
      criterionId: criterion,
      description: '测试通过',
      command: null,
      expectedExitCode: null,
      timeoutMs: null,
      latestExitCode: null,
      matched: null,
      staleReason: null,
      staleText: null,
      runCommand: null,
    });
    expect(witnessEmptyText(empty)).toBe(WITNESS_EMPTY_TEXT);
    expect(witnessStatus(empty[0]!)).toBe('unbound');
    expect(witnessStatusLabel('unbound')).toBe('未绑定');

    bind(svc, item, criterion, 'pnpm test', 0, 5000);
    const bound = witnessCriterionViews(svc.state, item)[0]!;
    expect(bound).toMatchObject({
      command: 'pnpm test',
      expectedExitCode: 0,
      timeoutMs: 5000,
      latestExitCode: null,
      matched: null,
      runCommand: `rdhub witness run ${item} --criterion ${criterion}`,
    });
    expect(witnessEmptyText([bound])).toBeNull();
    expect(witnessBindingText(bound)).toBe('期望退出码 0 · 超时 5000ms');
    expect(witnessStatus(bound)).toBe('not_run');
    expect(witnessLatestText(bound)).toContain('还没有结果');

    check(svc, item, criterion, 1);
    const failed = witnessCriterionViews(svc.state, item)[0]!;
    expect(failed.latestExitCode).toBe(1);
    expect(failed.matched).toBe(false);
    expect(witnessStatus(failed)).toBe('mismatch');
    expect(witnessStatusLabel('mismatch')).toBe('不符合期望');
    expect(witnessStatusTone('mismatch')).toBe('danger');
    expect(witnessLatestText(failed)).toContain('退出码 1');

    bind(svc, item, criterion, 'pnpm test', 1);
    const matched = witnessCriterionViews(svc.state, item)[0]!;
    expect(matched.matched).toBe(true);
    expect(witnessStatus(matched)).toBe('matched');
    expect(witnessStatusTone('matched')).toBe('ok');
  });

  it('检查之后有改动时显示过期原因，重新检查后恢复', () => {
    const svc = makeService();
    const item = addItem(svc);
    const criterion = addCriterion(svc, item);
    bind(svc, item, criterion);
    check(svc, item, criterion, 0);
    expect(witnessCriterionViews(svc.state, item)[0]!.staleReason).toBeNull();

    recordChange(svc, item);
    const stale = witnessCriterionViews(svc.state, item)[0]!;
    expect(stale.staleReason).toBe('changed_after_check');
    expect(stale.staleText).toBe(witnessStaleReasonText('changed_after_check'));
    expect(stale.staleText).toContain('不再证明');
    expect(stale.latestExitCode).toBe(0);
    expect(witnessStatus(stale)).toBe('stale');
    expect(witnessStatusTone('stale')).toBe('warn');

    check(svc, item, criterion, 0);
    expect(witnessCriterionViews(svc.state, item)[0]!.staleReason).toBeNull();
  });

  it('过期原因文案对未知值不猜测；没有条件时不显示空态', () => {
    expect(witnessStaleReasonText(null)).toBeNull();
    expect(witnessStaleReasonText('changed_after_check')).toContain('改动');
    expect(witnessEmptyText([])).toBeNull();
  });
});

describe('见证表单本地校验', () => {
  it('空命令、超长命令、非整数与越界都返回错误', () => {
    expect(witnessFormError(EMPTY_WITNESS_FORM)).toContain('不能为空');
    expect(witnessFormError({ ...EMPTY_WITNESS_FORM, command: '   ' })).toContain('不能为空');
    expect(
      witnessFormError({
        ...EMPTY_WITNESS_FORM,
        command: 'x'.repeat(WITNESS_COMMAND_MAX_LENGTH + 1),
      }),
    ).toContain(String(WITNESS_COMMAND_MAX_LENGTH));
    expect(
      witnessFormError({ ...EMPTY_WITNESS_FORM, command: 'pnpm test', expectedExitCode: 'abc' }),
    ).toContain('期望退出码');
    expect(
      witnessFormError({ ...EMPTY_WITNESS_FORM, command: 'pnpm test', expectedExitCode: '-1' }),
    ).toContain('0–255');
    expect(
      witnessFormError({ ...EMPTY_WITNESS_FORM, command: 'pnpm test', expectedExitCode: '256' }),
    ).toContain('0–255');
    expect(
      witnessFormError({ ...EMPTY_WITNESS_FORM, command: 'pnpm test', timeoutMs: '999' }),
    ).toContain(String(WITNESS_TIMEOUT_MIN_MS));
    expect(
      witnessFormError({
        ...EMPTY_WITNESS_FORM,
        command: 'pnpm test',
        timeoutMs: String(WITNESS_TIMEOUT_MAX_MS + 1),
      }),
    ).toContain(String(WITNESS_TIMEOUT_MAX_MS));
    expect(
      witnessFormError({ ...EMPTY_WITNESS_FORM, command: 'pnpm test', timeoutMs: '1.5' }),
    ).toContain('整数');
  });

  it('合法输入（含默认值）通过校验', () => {
    expect(witnessFormError({ ...EMPTY_WITNESS_FORM, command: 'pnpm test' })).toBeNull();
    expect(
      witnessFormError({
        command: '  pnpm test  ',
        expectedExitCode: '2',
        timeoutMs: '1000',
      }),
    ).toBeNull();
    expect(WITNESS_FORM_LIMITS_TEXT).toContain(String(WITNESS_COMMAND_MAX_LENGTH));
  });
});

describe('见证命令构造', () => {
  it('绑定命令去空白并填默认值；非法输入直接抛错', () => {
    expect(
      witnessBindCommand('item_1', 'crit_1', { ...EMPTY_WITNESS_FORM, command: '  pnpm test  ' }),
    ).toEqual({
      type: 'set_criterion_witness',
      nodeId: 'item_1',
      criterionId: 'crit_1',
      command: 'pnpm test',
      expectedExitCode: 0,
      timeoutMs: WITNESS_DEFAULT_TIMEOUT_MS,
    });
    expect(
      witnessBindCommand('item_1', 'crit_1', {
        command: 'pnpm lint',
        expectedExitCode: '2',
        timeoutMs: '5000',
      }),
    ).toMatchObject({ command: 'pnpm lint', expectedExitCode: 2, timeoutMs: 5000 });
    expect(() =>
      witnessBindCommand('item_1', 'crit_1', { ...EMPTY_WITNESS_FORM, command: ' ' }),
    ).toThrow('不能为空');
    expect(() => witnessBindCommand('', 'crit_1', { ...EMPTY_WITNESS_FORM, command: 'x' })).toThrow(
      '缺少事项 id',
    );
  });

  it('清除命令只传 command:null；运行命令只是可复制文本', () => {
    expect(witnessClearCommand('item_1', 'crit_1')).toEqual({
      type: 'set_criterion_witness',
      nodeId: 'item_1',
      criterionId: 'crit_1',
      command: null,
    });
    expect(witnessRunCommand('item_1', 'crit_1')).toBe(
      'rdhub witness run item_1 --criterion crit_1',
    );
    expect(() => witnessRunCommand(' ', 'crit_1')).toThrow('缺少事项 id');
  });

  it('重新绑定时用现有绑定预填表单', () => {
    const svc = makeService();
    const item = addItem(svc);
    const criterion = addCriterion(svc, item);
    bind(svc, item, criterion, 'pnpm test', 3, 9000);
    const view = witnessCriterionViews(svc.state, item)[0]!;
    expect(witnessFormFromView(view)).toEqual({
      command: 'pnpm test',
      expectedExitCode: '3',
      timeoutMs: '9000',
    });
  });
});
