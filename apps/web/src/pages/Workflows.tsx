import { useEffect, useMemo, useState } from 'react';
import {
  buildWorkflowBoard,
  getVersionWorkflow,
  listWorkflowTemplates,
  type WorkflowBoard,
  type WorkflowItemView,
  type WorkflowStageDef,
  type WorkflowStageTone,
  type WorkflowTemplate,
} from '@project-engine/core';
import { PageHeader } from '../components/PageHeader';
import { api } from '../lib/api';
import { canWrite, type PageProps } from './shared';

const TONE_CLASS: Record<WorkflowStageTone, string> = {
  neutral: 'workflow-pill workflow-pill-neutral',
  active: 'workflow-pill workflow-pill-active',
  warning: 'workflow-pill workflow-pill-warning',
  success: 'workflow-pill workflow-pill-success',
  danger: 'workflow-pill workflow-pill-danger',
};

function StagePill({ stage }: { stage: WorkflowStageDef }) {
  return <span className={TONE_CLASS[stage.tone]}>{stage.label}</span>;
}

function TemplateCard({
  template,
  writable,
  onEnable,
}: {
  template: WorkflowTemplate;
  writable: boolean;
  onEnable: () => void;
}) {
  return (
    <article className="workflow-template-card">
      <div className="workflow-template-head">
        <div>
          <h3>{template.name}</h3>
          <p>{template.description}</p>
        </div>
        <span className="muted small">{template.view}</span>
      </div>
      <div className="workflow-template-stages">
        {template.stages.map((stage, index) => (
          <span key={stage.id} className="workflow-stage-chip">
            <span className={TONE_CLASS[stage.tone]}>{stage.label}</span>
            {index < template.stages.length - 1 ? <span className="muted">→</span> : null}
          </span>
        ))}
      </div>
      <dl className="workflow-template-meta">
        <div>
          <dt>推进方式</dt>
          <dd>{template.advancement.description}</dd>
        </div>
        <div>
          <dt>单项验收</dt>
          <dd>{template.acceptance.itemRule}</dd>
        </div>
        <div>
          <dt>最终完成</dt>
          <dd>{template.acceptance.finalRule}</dd>
        </div>
      </dl>
      <button type="button" className="primary" disabled={!writable} onClick={onEnable}>
        启用这个工作流
      </button>
    </article>
  );
}

function WorkflowItemRow({
  item,
  workflow,
  writable,
  meName,
  isNext,
  onCommand,
}: {
  item: WorkflowItemView;
  workflow: NonNullable<WorkflowBoard['workflow']>;
  writable: boolean;
  meName: string;
  isNext: boolean;
  onCommand: PageProps['onCommand'];
}) {
  const [qaOpen, setQaOpen] = useState(false);
  const [qaResult, setQaResult] = useState<'passed' | 'failed'>('passed');
  const [qaBy, setQaBy] = useState(meName);
  const [qaNote, setQaNote] = useState('');
  const [qaEvidence, setQaEvidence] = useState('');

  const currentStage = workflow.stages.find((stage) => stage.id === item.stage) ?? workflow.stages[0]!;
  const selectableStages = workflow.stages.filter(
    (stage) => !stage.acceptanceControlled || stage.id === item.stage,
  );

  const changeStage = (nextStage: string) => {
    if (nextStage === item.stage) return;
    if (nextStage === 'blocked') {
      const reason = window.prompt('请填写阻塞原因', item.blockedReason ?? item.note ?? '')?.trim();
      if (!reason) return;
      onCommand({ type: 'set_workflow_item_stage', nodeId: item.itemId, stage: nextStage, note: reason });
      return;
    }
    onCommand({
      type: 'set_workflow_item_stage',
      nodeId: item.itemId,
      stage: nextStage,
      ...(item.note ? { note: item.note } : {}),
    });
  };

  const submitQa = () => {
    const by = qaBy.trim();
    const note = qaNote.trim();
    if (!by) {
      window.alert('请填写验收人');
      return;
    }
    if (!note) {
      window.alert('请填写验收说明');
      return;
    }
    onCommand({
      type: 'record_workflow_acceptance',
      nodeId: item.itemId,
      result: qaResult,
      by,
      note,
      ...(qaEvidence.trim() ? { evidenceUri: qaEvidence.trim() } : {}),
    });
    setQaOpen(false);
    setQaNote('');
    setQaEvidence('');
  };

  return (
    <>
      <tr className={isNext ? 'workflow-row-next' : undefined}>
        <td>
          <div className="workflow-item-name">
            {isNext ? <span className="workflow-next-dot" title="下一项">▶</span> : null}
            <strong>{item.name}</strong>
          </div>
          {item.goal ? <div className="muted small">{item.goal}</div> : null}
        </td>
        <td>
          {writable && !currentStage.acceptanceControlled ? (
            <select
              className="workflow-stage-select"
              value={item.stage}
              onChange={(event) => changeStage(event.target.value)}
              aria-label={`${item.name} 阶段`}
            >
              {selectableStages.map((stage) => (
                <option key={stage.id} value={stage.id}>
                  {stage.label}
                </option>
              ))}
            </select>
          ) : (
            <StagePill stage={currentStage} />
          )}
          {item.stage === 'blocked' && item.blockedReason ? (
            <div className="workflow-blocked-reason">阻塞：{item.blockedReason}</div>
          ) : null}
          {item.note && item.stage !== 'blocked' ? (
            <div className="muted small workflow-note">{item.note}</div>
          ) : null}
        </td>
        <td>
          {item.blockedBy.length > 0 ? (
            <div className="workflow-blocked-reason">
              阻塞于：{item.blockedBy.map((entry) => entry.name).join('、')}
            </div>
          ) : (
            <span className="muted small">—</span>
          )}
        </td>
        <td>
          {item.acceptance ? (
            <div className="workflow-acceptance">
              <span className={item.acceptance.result === 'passed' ? 'workflow-pill workflow-pill-success' : 'workflow-pill workflow-pill-danger'}>
                {item.acceptance.result === 'passed' ? '通过' : '不通过'}
              </span>
              <div className="small">
                {item.acceptance.by}：{item.acceptance.note}
              </div>
              {item.acceptance.evidenceUri ? (
                <a href={item.acceptance.evidenceUri} target="_blank" rel="noreferrer" className="small">
                  查看证据
                </a>
              ) : null}
              <div className="muted small">{item.acceptance.recordedAt.replace('T', ' ').slice(0, 16)}</div>
            </div>
          ) : (
            <span className="muted small">尚未验收</span>
          )}
        </td>
        <td>
          <button
            type="button"
            className="ghost small"
            disabled={!writable}
            onClick={() => {
              setQaBy(meName);
              setQaResult('passed');
              setQaOpen((value) => !value);
            }}
          >
            记录手动验收
          </button>
        </td>
      </tr>
      {qaOpen ? (
        <tr className="workflow-qa-row">
          <td colSpan={5}>
            <div className="workflow-qa-form">
              <div className="workflow-qa-title">记录「{item.name}」验收结果</div>
              <div className="workflow-qa-fields">
                <label className="field">
                  <span>结果</span>
                  <select
                    value={qaResult}
                    onChange={(event) => setQaResult(event.target.value as 'passed' | 'failed')}
                  >
                    <option value="passed">通过</option>
                    <option value="failed">不通过</option>
                  </select>
                </label>
                <label className="field">
                  <span>验收人</span>
                  <input value={qaBy} onChange={(event) => setQaBy(event.target.value)} placeholder="测试同学" />
                </label>
                <label className="field field-wide">
                  <span>验收说明</span>
                  <input
                    value={qaNote}
                    onChange={(event) => setQaNote(event.target.value)}
                    placeholder="例如：技能效果、数值、异常分支人工测试通过"
                  />
                </label>
                <label className="field field-wide">
                  <span>证据链接（可选）</span>
                  <input
                    value={qaEvidence}
                    onChange={(event) => setQaEvidence(event.target.value)}
                    placeholder="测试报告 / 截图 / 记录链接"
                  />
                </label>
              </div>
              <div className="workflow-qa-actions">
                <button type="button" className="primary" onClick={submitQa}>
                  提交验收结果
                </button>
                <button type="button" className="ghost" onClick={() => setQaOpen(false)}>
                  取消
                </button>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function WorkflowsPage({
  workspace,
  me,
  selectedNodeId,
  onCommand,
  onCreateNode,
  onReload,
}: PageProps) {
  const state = workspace.service.state;
  const writable = canWrite(me.role);

  const versions = useMemo(
    () =>
      Object.values(state.versions)
        .filter((version) => version.deletedAt === null && version.status !== 'cancelled')
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [state.versions],
  );

  const initialVersionId = () => {
    if (selectedNodeId && state.versions[selectedNodeId]?.deletedAt === null) return selectedNodeId;
    const withWorkflow = versions.find((version) => getVersionWorkflow(version) !== null);
    if (withWorkflow) return withWorkflow.id;
    const nonRoot = versions.find((version) => version.id !== state.project.rootId);
    return nonRoot?.id ?? versions[0]?.id ?? '';
  };
  const [versionId, setVersionId] = useState(initialVersionId);

  useEffect(() => {
    if (selectedNodeId && state.versions[selectedNodeId]?.deletedAt === null) {
      setVersionId(selectedNodeId);
    }
  }, [selectedNodeId, state.versions]);

  useEffect(() => {
    if (versionId && versions.some((version) => version.id === versionId)) return;
    setVersionId(initialVersionId());
  }, [versions]);

  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillGoal, setNewSkillGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedVersion = versions.find((version) => version.id === versionId) ?? versions[0] ?? null;
  const board = useMemo(
    () => (selectedVersion ? buildWorkflowBoard(state, selectedVersion.id) : null),
    [state, selectedVersion],
  );
  const templates = listWorkflowTemplates();

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onReload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const enableWorkflow = (templateId: string) => {
    if (!selectedVersion) return;
    void run(async () => {
      await api.sendCommand(state.project.id, {
        type: 'configure_workflow',
        versionId: selectedVersion.id,
        templateId,
      });
    });
  };

  const addSkill = () => {
    if (!selectedVersion) return;
    const name = newSkillName.trim();
    if (!name) return;
    void run(async () => {
      await onCreateNode({ type: 'skill', name, parentId: selectedVersion.id, ...(newSkillGoal.trim() ? { goal: newSkillGoal.trim() } : {}) });
      setNewSkillName('');
      setNewSkillGoal('');
    });
  };

  return (
    <div className="workflow-page">
      <PageHeader
        page="workflow"
        query=""
        onQuery={() => {}}
        searchable={false}
        note={selectedVersion ? `当前版本：${selectedVersion.name}` : undefined}
        actions={
          versions.length > 0 ? (
            <label className="workflow-version-picker">
              <span className="muted small">版本</span>
              <select
                value={selectedVersion?.id ?? ''}
                onChange={(event) => setVersionId(event.target.value)}
              >
                {versions.map((version) => (
                  <option key={version.id} value={version.id}>
                    {version.name}
                    {getVersionWorkflow(version) ? ' · 已配工作流' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null
        }
      />

      {error ? <div className="notice notice-error">{error}</div> : null}

      {!selectedVersion || !board ? (
        <div className="panel workflow-empty">当前项目还没有版本，先在「版本」页创建版本。</div>
      ) : !board.workflow ? (
        <div className="workflow-templates">
          <div className="panel workflow-intro">
            <h2>选择一种工作流</h2>
            <p className="muted">
              不同任务适合不同的展示方式、推进方式和验收标准。为版本「{selectedVersion.name}」启用工作流后，版本下的每个事项会作为清单中的一行。
            </p>
          </div>
          <div className="workflow-template-grid">
            {templates.map((template) => (
              <TemplateCard
                key={template.id}
                template={template}
                writable={writable && !busy}
                onEnable={() => enableWorkflow(template.id)}
              />
            ))}
          </div>
        </div>
      ) : (
        <>
          <section className="panel workflow-summary">
            <div className="workflow-summary-head">
              <div>
                <h2>{board.workflow.name}</h2>
                <p className="muted">{board.workflow.advancement.description}</p>
              </div>
              <div className="workflow-summary-actions">
                <span className={board.summary.finalReady ? 'workflow-pill workflow-pill-success' : 'workflow-pill workflow-pill-neutral'}>
                  {board.summary.finalReady ? '全部通过 · 可交付' : `已完成 ${board.summary.passed}/${board.summary.total}`}
                </span>
              </div>
            </div>
            <div className="workflow-progress">
              <div className="workflow-progress-bar">
                <span style={{ width: `${board.summary.percent}%` }} />
              </div>
              <strong>{board.summary.percent}%</strong>
            </div>
            <div className="workflow-stats">
              <span>总事项 <b>{board.summary.total}</b></span>
              <span>已通过 <b>{board.summary.passed}</b></span>
              <span>不通过 <b>{board.summary.failed}</b></span>
              <span>阻塞 <b>{board.summary.blocked}</b></span>
              <span>进行中 <b>{board.summary.inProgress}</b></span>
              <span>未开始 <b>{board.summary.notStarted}</b></span>
            </div>
            <div className="workflow-next">
              <strong>下一项：</strong>
              {board.summary.nextAction ?? '没有可推进的事项'}
            </div>
            <div className="workflow-rules">
              <div><strong>单项验收：</strong>{board.workflow.acceptance.itemRule}</div>
              <div><strong>最终完成：</strong>{board.workflow.acceptance.finalRule}</div>
            </div>
            <div className="workflow-legend">
              {board.workflow.stages.map((stage) => (
                <StagePill key={stage.id} stage={stage} />
              ))}
            </div>
          </section>

          <section className="panel workflow-list-panel">
            {writable ? (
              <div className="workflow-add">
                <div className="workflow-add-title">添加事项</div>
                <div className="workflow-add-fields">
                  <label className="field">
                    <span>名称（例如一个技能）</span>
                    <input
                      value={newSkillName}
                      onChange={(event) => setNewSkillName(event.target.value)}
                      placeholder="例如：技能 A：机制客户端实现"
                    />
                  </label>
                  <label className="field field-wide">
                    <span>目标说明（可选）</span>
                    <input
                      value={newSkillGoal}
                      onChange={(event) => setNewSkillGoal(event.target.value)}
                      placeholder="这个事项要完成什么"
                    />
                  </label>
                  <button type="button" className="primary" disabled={busy || !newSkillName.trim()} onClick={addSkill}>
                    添加
                  </button>
                </div>
              </div>
            ) : null}

            {board.items.length === 0 ? (
              <div className="workflow-empty">清单还是空的。把需要逐个实现的技能/事项添加进来，然后逐项推进并记录验收。</div>
            ) : (
              <div className="workflow-table-wrap">
                <table className="data-table workflow-table">
                  <thead>
                    <tr>
                      <th>事项</th>
                      <th>状态</th>
                      <th>依赖 / 阻塞</th>
                      <th>验收记录</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {board.items.map((item) => (
                      <WorkflowItemRow
                        key={item.itemId}
                        item={item}
                        workflow={board.workflow!}
                        writable={writable}
                        meName={me.name}
                        isNext={board.summary.nextItemId === item.itemId}
                        onCommand={onCommand}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
