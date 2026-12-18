import { describe, expect, it } from 'vitest';
import {
  CAPTURE_DRAFT_SCHEMA_VERSION,
  INTENT_ROUTE_SCHEMA_VERSION,
  INTENT_WORKFLOWS,
  INTENT_WORKFLOW_REGISTRY,
  buildIntentRoute,
  buildIntakeContext,
  type IntentRoute,
  type ProjectState,
} from '../src/index.js';
import { addNode, catchDomainError, makeService } from './helpers.js';

const GENERATED_AT = '2026-12-01T00:00:00.000Z';

type Service = ReturnType<typeof makeService>;

function addVersion(svc: Service, name: string): string {
  return addNode(svc, svc.state.project.rootId, name, { type: 'version' });
}

function route(
  state: ProjectState,
  text: string,
  options: Partial<Parameters<typeof buildIntentRoute>[2]> = {},
): IntentRoute {
  return buildIntentRoute(state, text, { generatedAt: GENERATED_AT, ...options });
}

describe('意图路由 intent-route/v1', () => {
  it('「登录做完了，帮我收个工」推荐 capture，并给出上下文 / 草案 / 提案 / 决定点', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1 登录');
    const item = addNode(svc, version, '登录');

    const result = route(svc.state, '登录做完了，帮我收个工');

    expect(result.schemaVersion).toBe(INTENT_ROUTE_SCHEMA_VERSION);
    expect(result.recommended).toBe('capture');
    expect(result.contextCommand).toBe(`rdhub capture ${item}`);
    expect(result.draft).toBe(CAPTURE_DRAFT_SCHEMA_VERSION);
    expect(result.draft).toBe('capture-draft/v1');
    expect(result.proposeCommand).toBe('rdhub capture propose --from <capture-draft.json>');
    expect(result.applyCommand).toBe('rdhub plan apply <提案>');
    expect(result.decision).toContain('人只需批准');
    expect(result.decision).toContain('驳回');
    expect(result.missingInputs).toEqual([]);
    expect(result.question).toBeNull();

    expect(result.candidates[0]).toMatchObject({
      workflow: 'capture',
      score: 5,
      reasons: ['关键词：收个工', '关键词：做完'],
    });
  });

  it('实体命中与 intake/v1 完全一致（复用，不重新匹配）', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1 登录');
    addNode(svc, version, '登录');
    const text = '登录 收工';

    const intake = buildIntakeContext(svc.state, text, { generatedAt: GENERATED_AT });
    const result = route(svc.state, text);

    expect(result.entities).toEqual(intake.entities);
    expect(result.matched).toBe(intake.matched);
    expect(result.versionId).toBe(intake.versionId);
  });

  it('命中不到实体时仍按关键词给出流程与缺失输入，命令保留占位符', () => {
    const svc = makeService();

    const result = route(svc.state, '帮我收个工');

    expect(result.entities).toEqual([]);
    expect(result.matched).toBe(false);
    expect(result.recommended).toBe('capture');
    expect(result.contextCommand).toBe('rdhub capture <事项>');
    expect(result.missingInputs).toEqual(['事项']);
    expect(result.question).toBeNull();
  });

  it('多个事项命中不猜：保留占位符并说明需要指定', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1');
    addNode(svc, version, '登录');
    addNode(svc, version, '登录功能');

    const result = route(svc.state, '登录 收工');

    expect(result.entities.filter((entry) => entry.kind === 'item')).toHaveLength(2);
    expect(result.contextCommand).toBe('rdhub capture <事项>');
    expect(result.missingInputs).toEqual(['事项（命中多个，请指定）']);
  });

  it('歧义输入返回 recommended:null 与 2–4 个选项的问题，每个选项映射一条流程', () => {
    const svc = makeService();

    const result = route(svc.state, '体验承诺');

    expect(result.recommended).toBeNull();
    expect(result.contextCommand).toBeNull();
    expect(result.draft).toBeNull();
    expect(result.proposeCommand).toBeNull();
    expect(result.decision).toBeNull();
    expect(result.question).not.toBeNull();

    const options = result.question!.options;
    expect(options.length).toBeGreaterThanOrEqual(2);
    expect(options.length).toBeLessThanOrEqual(4);
    expect(options.map((option) => option.workflow)).toEqual(['experience', 'promise']);
    expect(new Set(options.map((option) => option.workflow)).size).toBe(options.length);
    for (const option of options) {
      expect(option.contextCommand.startsWith('rdhub ')).toBe(true);
    }
  });

  it('没有关键词也没有实体时仍给出 4 个候选问题，全部候选按固定顺序', () => {
    const svc = makeService();

    const result = route(svc.state, '随便说点什么');

    expect(result.recommended).toBeNull();
    expect(result.question!.options.map((option) => option.workflow)).toEqual([
      'memory',
      'inquiry',
      'capture',
      'experience',
    ]);
    expect(result.candidates).toHaveLength(INTENT_WORKFLOWS.length);
    expect(result.candidates.every((candidate) => candidate.score === 0)).toBe(true);
    expect(result.candidates.every((candidate) => candidate.reasons.length === 1)).toBe(true);
    expect(result.candidates[0]!.reasons).toEqual(['无关键词命中']);
  });

  it('同分按注册表顺序固定排序，重复调用完全一致（含 JSON 键顺序）', () => {
    const svc = makeService();
    const text = '收工 记忆 问题 草案';

    const first = route(svc.state, text);
    const second = route(svc.state, text);

    expect(first.candidates.map((candidate) => candidate.workflow)).toEqual([
      'capture',
      'memory',
      'inquiry',
      'draft',
      'experience',
      'judge-item',
      'judge-delivery',
      'promise',
    ]);
    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('JSON 形状固定：顶层与候选字段顺序就是协议', () => {
    const svc = makeService();

    const result = route(svc.state, '帮我收个工');

    expect(Object.keys(result)).toEqual([
      'schemaVersion',
      'generatedAt',
      'projectId',
      'revision',
      'intent',
      'entities',
      'matched',
      'versionId',
      'recommended',
      'contextCommand',
      'draft',
      'proposeCommand',
      'applyCommand',
      'decision',
      'missingInputs',
      'candidates',
      'question',
      'explanation',
    ]);
    expect(Object.keys(result.candidates[0]!)).toEqual([
      'workflow',
      'label',
      'purpose',
      'score',
      'reasons',
      'contextCommand',
      'draft',
      'proposeCommand',
      'applyCommand',
      'decision',
      'missingInputs',
    ]);
  });

  it('注册表固定 8 条，顺序就是同分顺序', () => {
    expect(INTENT_WORKFLOWS).toEqual([
      'capture',
      'experience',
      'judge-item',
      'judge-delivery',
      'memory',
      'inquiry',
      'promise',
      'draft',
    ]);
    expect(INTENT_WORKFLOW_REGISTRY.map((definition) => definition.id)).toEqual([
      ...INTENT_WORKFLOWS,
    ]);
  });

  it('--version 补齐版本命令；未知版本 fail fast', () => {
    const svc = makeService();
    const version = addVersion(svc, 'V1 登录');

    const result = route(svc.state, '体验一下', { version });

    expect(result.versionId).toBe(version);
    expect(result.recommended).toBe('experience');
    expect(result.contextCommand).toBe(`rdhub experience ${version}`);
    expect(result.missingInputs).toEqual([]);

    const error = catchDomainError(() => route(svc.state, '体验一下', { version: '不存在' }));
    expect(error.code).toBe('NODE_NOT_FOUND');
  });

  it('generatedAt 由调用方注入，不读系统时钟', () => {
    const svc = makeService();
    const generatedAt = '2026-01-02T03:04:05.000Z';

    const result = route(svc.state, '收工', { generatedAt });

    expect(result.generatedAt).toBe(generatedAt);
  });
});
