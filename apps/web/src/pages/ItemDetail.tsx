import { useMemo, useState } from 'react';
import {
  changesForItem,
  getItemWorkflowState,
  getRequirementWorkflowType,
  isItemActive,
  listGoals,
  listProgressRecords,
  type GoalRecord,
  type ItemReadModel,
} from '@project-engine/core';
import { DetailBar } from '../components/DetailBar';
import { MarkdownView } from '../components/MarkdownView';
import { NodeDialog } from '../components/NodeDialog';
import { Tag } from '../components/Pills';
import { createGoalProgressResolver } from '../lib/goal-progress';
import {
  CHANGE_EMPTY_TEXT,
  changeErrorText,
  changeFileText,
  changeFormError,
  changeStatsText,
  recordChangeCommand,
  shortCommit,
  type ChangeForm,
} from './changes';
import { canWrite, type PageProps } from './shared';

function flatten(node: ItemReadModel): ItemReadModel[] {
  return [node, ...node.children.flatMap(flatten)];
}

function stamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function percent(value: number | null): string {
  return value === null ? '未估算' : `${Math.round(value * 100)}%`;
}

/** 事项详情：事项概览 / 挂载目标 / 推进记录三个页签。 */
export function ItemDetailPage({
  workspace,
  me,
  onCommand,
  onRunCommands,
  onNavigate,
  onBack,
  onUpdateNode,
  selectedNodeId,
}: PageProps) {
  const state = workspace.service.state;
  const resolveGoalProgress = useMemo(() => createGoalProgressResolver(state), [state]);
  const all = useMemo(() => flatten(workspace.service.itemTree()), [workspace]);
  const node = all.find((item) => item.id === selectedNodeId);
  const systems = Object.values(state.systems).filter((item) => item.deletedAt === null && item.status !== 'cancelled');
  const versions = Object.values(state.versions).filter((item) => item.deletedAt === null);
  const systemName = (id: string) => systems.find((item) => item.id === id)?.name ?? id;
  const versionName = (id: string | null) => (id ? versions.find((item) => item.id === id)?.name ?? null : null);
  const writable = canWrite(me.role);
  const [editingItem, setEditingItem] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);
  const [itemSaving, setItemSaving] = useState(false);
  const [prerequisite, setPrerequisite] = useState('');
  const [editingWorkflowDetail, setEditingWorkflowDetail] = useState(false);
  const [workflowDetailDraft, setWorkflowDetailDraft] = useState('');
  const [workflowDetailError, setWorkflowDetailError] = useState<string | null>(null);
  const [workflowDetailSaving, setWorkflowDetailSaving] = useState(false);

  const goals = useMemo(
    () => listGoals(state).filter((goal) => goal.status !== 'cancelled' && goal.itemIds.includes(selectedNodeId ?? '')),
    [state, selectedNodeId],
  );
  const records = useMemo(
    () => listProgressRecords(state).filter((record) => record.nodeId === selectedNodeId),
    [state, selectedNodeId],
  );
  // 改动事实来自 core 的事件投影（与 CLI `rdhub changes --item` 同一函数），不在页面重算。
  const changes = useMemo(
    () => (selectedNodeId ? changesForItem(state, selectedNodeId) : []),
    [state, selectedNodeId],
  );
  const active = selectedNodeId ? isItemActive(state, selectedNodeId) : false;
  const overrides = selectedNodeId
    ? state.itemActivities.filter((item) => item.nodeId === selectedNodeId && item.systemId !== null)
    : [];

  const [tab, setTab] = useState<'all' | 'goals' | 'history' | 'changes'>('all');
  const [recordingChange, setRecordingChange] = useState(false);
  const [changeCommit, setChangeCommit] = useState('');
  const [changeSummary, setChangeSummary] = useState('');
  const [changeFiles, setChangeFiles] = useState('');
  const [changeError, setChangeError] = useState<string | null>(null);
  const [changeNotice, setChangeNotice] = useState<string | null>(null);
  const [changeSaving, setChangeSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newScope, setNewScope] = useState<'version' | 'longterm'>('longterm');
  const [newVersion, setNewVersion] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordText, setRecordText] = useState('');
  const [recordKind, setRecordKind] = useState<'implementation' | 'exploration'>('implementation');
  const [recordCognition, setRecordCognition] = useState('');
  const [recordDecision, setRecordDecision] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [splittingId, setSplittingId] = useState<string | null>(null);
  const [splitName, setSplitName] = useState('');

  if (!node) {
    return (
      <div className="page-body item-detail-page">
        <DetailBar onBack={onBack} kind="事项" />
        <div className="panel">事项不存在或已被删除。</div>
      </div>
    );
  }

  const itemRecord = state.items[node.id];
  const parentItemRecord = node.parentId ? state.items[node.parentId] : undefined;
  const requirementWorkflow = parentItemRecord ? getRequirementWorkflowType(parentItemRecord) : null;
  const itemWorkflowState = itemRecord && requirementWorkflow
    ? getItemWorkflowState(itemRecord, requirementWorkflow)
    : null;
  const workflowDetail = itemWorkflowState?.detail ?? '';
  const workflowStageLabel = requirementWorkflow && itemWorkflowState
    ? requirementWorkflow.stages.find((stage) => stage.id === itemWorkflowState.stage)?.label ?? itemWorkflowState.stage
    : null;
  const canEditWorkflowDetail = writable && Boolean(itemRecord && requirementWorkflow);

  const submitWorkflowDetail = async () => {
    if (!itemRecord || !requirementWorkflow) return;
    setWorkflowDetailSaving(true);
    setWorkflowDetailError(null);
    try {
      await onRunCommands([
        {
          type: 'set_workflow_item_detail',
          nodeId: node.id,
          detail: workflowDetailDraft,
        },
      ]);
      setEditingWorkflowDetail(false);
    } catch (caught) {
      setWorkflowDetailError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setWorkflowDetailSaving(false);
    }
  };

  const docLinks: { url: string; title?: string }[] = Array.isArray(node.metadata['docLinks'])
    ? (node.metadata['docLinks'] as { url: string; title?: string }[]).filter(
        (doc) => typeof doc?.url === 'string' && doc.url,
      )
    : [];
  const docKind = (url: string): string | null => {
    if (url.startsWith('repo://')) return '仓库文件';
    if (/feishu\.cn\/(docx|docs|wiki)\//.test(url)) return '飞书文档';
    if (/feishu\.cn\/(sheets|base)\//.test(url)) return '飞书表格';
    return null;
  };
  /** 顶部面包屑的上下文：优先版本名，其次父事项名。 */
  const parentName = node.parentId
    ? versions.find((item) => item.id === node.parentId)?.name
      ?? all.find((item) => item.id === node.parentId)?.name
      ?? null
    : null;
  const systemOptions = systems.map((item) => ({ value: item.id, label: item.name }));
  const candidates = all.filter(
    (candidate) =>
      candidate.id !== node.id &&
      !node.blockedBy.some((reason) => reason.prerequisiteId === candidate.id) &&
      candidate.status !== 'cancelled',
  );
  interface ProgressNote {
    text: string;
    createdAt: string;
  }
  const progressNotes: ProgressNote[] = Array.isArray(node.metadata['progressNotes'])
    ? (node.metadata['progressNotes'] as ProgressNote[]).filter(
        (note) => typeof note?.text === 'string' && note.text,
      )
    : [];

  const submitGoal = () => {
    if (!newName.trim()) return;
    const scope = newScope;
    onCommand({
      type: 'create_goal',
      parentGoalId: scope === 'version' && newVersion ? newVersion : null,
      name: newName.trim(),
      content: newName.trim(),
      scope,
      versionId: scope === 'version' ? newVersion || null : null,
      systemId: node.systemIds[0] ?? null,
      kind: 'implementation',
      itemIds: [node.id],
    });
    setNewName('');
    setCreating(false);
  };

  const submitRecord = () => {
    if (!recordText.trim()) return;
    onCommand({
      type: 'add_progress_record',
      nodeId: node.id,
      kind: recordKind,
      content: recordText.trim(),
      cognition: recordCognition.trim() || undefined,
      decisions: recordDecision.trim() || undefined,
    });
    setRecordText('');
    setRecordCognition('');
    setRecordDecision('');
    setRecording(false);
  };

  /**
   * 记录改动：只构造 record_change 命令并交给服务端。
   * 成功与否以服务端结果为准：不做乐观更新，时间线由工作区刷新后重新投影。
   */
  const submitChange = () => {
    const form: ChangeForm = {
      commit: changeCommit,
      summary: changeSummary,
      files: changeFiles,
    };
    const invalid = changeFormError(form);
    if (invalid !== null) {
      setChangeError(invalid);
      setChangeNotice(null);
      return;
    }
    setChangeSaving(true);
    setChangeError(null);
    setChangeNotice(null);
    void (async () => {
      try {
        await onRunCommands([recordChangeCommand(node.id, form)]);
        setChangeCommit('');
        setChangeSummary('');
        setChangeFiles('');
        setRecordingChange(false);
        setChangeNotice('已记录改动；时间线以服务端刷新后的结果为准。');
      } catch (caught) {
        setChangeError(changeErrorText(caught));
      } finally {
        setChangeSaving(false);
      }
    })();
  };

  const goalCard = (goal: GoalRecord) => {
    const info = resolveGoalProgress(goal.id);
    const value = Math.round(info.progress * 100);
    return (
      <div className="panel item-goal-card" key={goal.id}>
        <div className="between">
          <strong>{value === 100 ? '✓ ' : ''}{goal.name}</strong>
          <strong className="item-goal-percent">{value}%</strong>
        </div>
        <div className="track">
          <div className={`fill${value === 100 ? ' done' : ''}`} style={{ width: `${value}%` }} />
        </div>
        <div className="item-goal-meta">
          <Tag tone={goal.scope === 'version' ? 'accent' : 'neutral'}>
            {goal.scope === 'version' ? `${versionName(goal.versionId) ?? '版本'} 版本目标` : '长线目标'}
          </Tag>
          <Tag tone={goal.kind === 'exploration' ? 'warn' : 'neutral'}>
            {goal.kind === 'exploration' ? '探索性' : '实现性'}
          </Tag>
          <span className="item-goal-linked">↗ {node.name}</span>
        {writable ? (
          <>
            <button type="button" onClick={() => {
              setEditingId(goal.id);
              setEditName(goal.name);
            }}>编辑</button>
            <button type="button" onClick={() => { setSplittingId(goal.id); setSplitName(''); }}>拆分</button>
            <button type="button" onClick={() => {
              if (window.confirm(`移除目标「${goal.name}」？历史记录会保留。`)) {
                onCommand({ type: 'delete_goal', goalId: goal.id, reason: '事项内移除', removalKind: 'redirected' });
              }
            }}>移除</button>
            <button type="button" onClick={() => onCommand({ type: 'unlink_goal_item', goalId: goal.id, nodeId: node.id })}>解除挂载</button>
          </>
        ) : null}
      </div>
      {editingId === goal.id ? (
        <div className="form-row">
          <label>目标名称<input value={editName} onChange={(event) => setEditName(event.target.value)} /></label>
          <button type="button" onClick={() => {
            if (!editName.trim()) return;
            onCommand({
              type: 'update_goal',
              goalId: goal.id,
              patch: { name: editName.trim() },
              reason: '事项详情内调整',
            });
            setEditingId(null);
          }}>保存</button>
          <button type="button" onClick={() => setEditingId(null)}>取消</button>
        </div>
      ) : null}
      {splittingId === goal.id ? (
        <div className="form-row">
          <label>子目标名称<input value={splitName} onChange={(event) => setSplitName(event.target.value)} /></label>
          <button type="button" onClick={() => {
            if (!splitName.trim()) return;
            onCommand({
              type: 'create_goal',
              parentGoalId: goal.id,
              name: splitName.trim(),
              content: splitName.trim(),
              scope: goal.scope,
              versionId: goal.versionId,
              systemId: goal.systemId,
              kind: goal.kind,
              itemIds: [node.id],
            });
            setSplitName('');
            setSplittingId(null);
          }}>创建子目标</button>
          <button type="button" onClick={() => setSplittingId(null)}>取消</button>
        </div>
      ) : null}
    </div>
    );
  };

  const timeline = (
    <div className="panel">
      <h2>推进时间线</h2>
      <div className="timeline">
        {records.map((record) => (
          <div className="timeline-event" key={record.id}>
            <div className="timeline-head">
              <small>{stamp(record.createdAt)}</small>
              <Tag tone={record.kind === 'exploration' ? 'warn' : 'neutral'}>
                {record.kind === 'exploration' ? '探索性推进' : '实现性推进'}
              </Tag>
            </div>
            <strong>{record.content}</strong>
            {record.cognition ? <p>认知：{record.cognition}</p> : null}
            {record.decisions ? <p>决策：{record.decisions}</p> : null}
            {record.goalDeltas.map((delta) => (
              <span className="impact" key={delta.goalId}>
                {delta.goalName || delta.goalId} · {percent(delta.before)} → {percent(delta.after)}
              </span>
            ))}
          </div>
        ))}
        {records.length === 0 ? <p className="muted small">暂无推进记录。</p> : null}
      </div>
    </div>
  );

  const changeTimeline = (
    <div className="panel">
      <div className="between">
        <h2>改动时间线 ({changes.length})</h2>
        {writable ? (
          <button
            type="button"
            onClick={() => {
              setRecordingChange((value) => !value);
              setChangeError(null);
              setChangeNotice(null);
            }}
          >
            ＋ 记录改动
          </button>
        ) : null}
      </div>
      {recordingChange && writable ? (
        <div className="evo-form">
          <div className="form-row">
            <label>
              commit
              <input
                value={changeCommit}
                disabled={changeSaving}
                placeholder="7–64 位十六进制"
                onChange={(event) => {
                  setChangeCommit(event.target.value);
                  setChangeError(null);
                  setChangeNotice(null);
                }}
              />
            </label>
            <label>
              说明
              <input
                value={changeSummary}
                disabled={changeSaving}
                placeholder="这次改了什么"
                onChange={(event) => {
                  setChangeSummary(event.target.value);
                  setChangeError(null);
                  setChangeNotice(null);
                }}
              />
            </label>
          </div>
          <label>
            文件（每行一个相对路径）
            <textarea
              rows={4}
              value={changeFiles}
              disabled={changeSaving}
              placeholder={'src/a.ts\nsrc/b.ts'}
              onChange={(event) => {
                setChangeFiles(event.target.value);
                setChangeError(null);
                setChangeNotice(null);
              }}
            />
          </label>
          <div className="form-row">
            <button type="button" disabled={changeSaving} onClick={submitChange}>
              {changeSaving ? '提交中…' : '保存改动'}
            </button>
            <button
              type="button"
              disabled={changeSaving}
              onClick={() => setRecordingChange(false)}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}
      {changeError === null ? null : <p className="notice notice-warn">{changeError}</p>}
      {changeNotice === null ? null : <p className="notice notice-ok">{changeNotice}</p>}
      <div className="timeline">
        {changes.map((change) => (
          <div className="timeline-event" key={change.changeId}>
            <div className="timeline-head">
              <small>{stamp(change.recordedAt)}</small>
              <Tag tone="neutral">revision {change.recordedRevision}</Tag>
              <code>{shortCommit(change.commit)}</code>
              {change.filesTruncated ? <Tag tone="warn">文件已截断</Tag> : null}
            </div>
            <strong>{change.summary.length === 0 ? '（未填写摘要）' : change.summary}</strong>
            <p className="muted small">{changeStatsText(change.stats)}</p>
            {change.files.length === 0 ? (
              <p className="muted small">（没有文件记录）</p>
            ) : (
              <ul className="change-files">
                {change.files.map((file) => (
                  <li key={file.path}>{changeFileText(file)}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {changes.length === 0 ? <p className="muted small">{CHANGE_EMPTY_TEXT}</p> : null}
      </div>
    </div>
  );

  const goalPanel = (
    <div className="panel">
      <div className="between">
        <h2>挂载目标 ({goals.length})</h2>
        {writable ? <button type="button" onClick={() => setCreating((value) => !value)}>＋ 挂载目标</button> : null}
      </div>
      {creating && writable ? (
        <div className="form-row item-create-goal">
          <label>目标名称<input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="例如：完成首版配置" /></label>
          <label>范围
            <select value={newScope} onChange={(event) => setNewScope(event.target.value as 'version' | 'longterm')}>
              <option value="longterm">长线目标</option>
              <option value="version">版本目标</option>
            </select>
          </label>
          {newScope === 'version' ? (
            <label>所属版本
              <select value={newVersion} onChange={(event) => setNewVersion(event.target.value)}>
                <option value="">选择版本</option>
                {versions.map((version) => <option key={version.id} value={version.id}>{version.name}</option>)}
              </select>
            </label>
          ) : null}
          <button type="button" disabled={!newName.trim()} onClick={submitGoal}>创建并挂载</button>
        </div>
      ) : null}
      <div className="evo-list">
        {goals.map(goalCard)}
        {goals.length === 0 ? <p className="muted small">暂无挂载目标，可先创建目标。</p> : null}
      </div>
    </div>
  );

  return (
    <div className="page-body item-detail-page">
      <DetailBar
        onBack={onBack}
        kind="事项"
        context={parentName}
        actions={
          <>
            {writable ? (
              <button
                type="button"
                className="ghost"
                onClick={() => { setItemError(null); setEditingItem(true); }}
              >
                编辑事项
              </button>
            ) : null}
            {writable ? (
              <button type="button" className="primary" onClick={() => setRecording((value) => !value)}>
                ＋ 推进记录
              </button>
            ) : null}
          </>
        }
      />
      <div className="item-detail-hero">
        <div className="eyebrow">ITEM / 事项详情</div>
        <h1>{node.name}</h1>
        <p>{node.goal || '（未填写目标）'}</p>
      </div>

        {requirementWorkflow && itemWorkflowState ? (
          <div className="panel item-workflow-detail-panel">
            <div className="between">
              <div>
                <div className="detail-card-title">任务详细描述</div>
                <p className="muted small">
                  {requirementWorkflow.name} · {requirementWorkflow.viewLabel}
                  {workflowStageLabel ? ` · ${workflowStageLabel}` : ''}
                </p>
              </div>
              {canEditWorkflowDetail && !editingWorkflowDetail ? (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setWorkflowDetailDraft(workflowDetail);
                    setWorkflowDetailError(null);
                    setEditingWorkflowDetail(true);
                  }}
                >
                  编辑详细描述
                </button>
              ) : null}
            </div>
            {itemWorkflowState.note ? (
              <div className="sheet-drawer-note">当前备注：{itemWorkflowState.note}</div>
            ) : null}
            {editingWorkflowDetail ? (
              <>
                <textarea
                  className="sheet-detail-textarea item-workflow-detail-textarea"
                  value={workflowDetailDraft}
                  disabled={workflowDetailSaving}
                  onChange={(event) => {
                    setWorkflowDetailDraft(event.target.value);
                    setWorkflowDetailError(null);
                  }}
                  placeholder="支持 Markdown：## 标题、- 列表、**重点**、`代码`"
                />
                {workflowDetailError ? <p className="notice notice-error">{workflowDetailError}</p> : null}
                <div className="row">
                  <button
                    type="button"
                    className="primary"
                    disabled={workflowDetailSaving}
                    onClick={() => void submitWorkflowDetail()}
                  >
                    {workflowDetailSaving ? '保存中…' : '保存详情'}
                  </button>
                  <button
                    type="button"
                    disabled={workflowDetailSaving}
                    onClick={() => {
                      setEditingWorkflowDetail(false);
                      setWorkflowDetailError(null);
                    }}
                  >
                    取消
                  </button>
                </div>
              </>
            ) : workflowDetail ? (
              <MarkdownView text={workflowDetail} />
            ) : (
              <p className="muted small">暂无详细描述</p>
            )}
          </div>
        ) : null}

        <div className="panel item-active-panel">
          <div className="between">
            <div>
              <strong>事项活跃状态</strong>
              <p className="muted small">仅代表关注范围，不代表事项完成度</p>
            </div>
            {writable ? (
              <button
                type="button"
                className={`item-switch${active ? ' on' : ''}`}
                onClick={() => onCommand({ type: 'set_item_active', nodeId: node.id, active: !active })}
              >
                {active ? '● 活跃' : '○ 不活跃'}
              </button>
            ) : (
              <Tag tone={active ? 'ok' : 'neutral'}>{active ? '活跃' : '不活跃'}</Tag>
            )}
          </div>
          <div className="item-chips">
            {node.systemIds.map((id) => <Tag key={id} tone="neutral">◇ {systemName(id)}</Tag>)}
            {overrides.map((item) => (
              <span className="muted small" key={item.id}>
                {systemName(item.systemId ?? '')}：{item.active ? '活跃' : '不活跃'}
              </span>
            ))}
          </div>
        </div>

        <div className="panel">
          <div className="detail-card-title">关联文档</div>
          {docLinks.length > 0 ? (
            <ul className="doc-links">
              {docLinks.map((doc) => (
                <li key={doc.url}>
                  {docKind(doc.url) ? <Tag tone="neutral">{docKind(doc.url)}</Tag> : null}
                  {doc.url.startsWith('repo://') ? (
                    <span className="mono" title="在仓库主机执行 rdhub local resolve 解析">
                      {doc.title || doc.url}
                    </span>
                  ) : (
                    <a href={doc.url} target="_blank" rel="noreferrer">
                      {doc.title || doc.url}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">还没有关联文档</p>
          )}
          <p className="muted small">添加或移除请在「编辑事项」中操作。</p>
        </div>

        <div className="panel">
          <div className="between">
            <div>
              <strong>前置依赖</strong>
              <p className="muted small">只有前置事项完成后，这个事项才可开工。</p>
            </div>
          </div>
          {node.blockedBy.length === 0 ? (
            <p className="muted small">没有阻塞。</p>
          ) : (
            <ul className="dep-list">
              {node.blockedBy.map((reason) => (
                <li key={`${reason.prerequisiteId}-${reason.type}`}>
                  <Tag tone="danger">阻塞</Tag>
                  <span className="dep-name">
                    {all.find((item) => item.id === reason.prerequisiteId)?.name ?? reason.prerequisiteId}
                  </span>
                  <span className="muted small">
                    {reason.type === 'prerequisite_incomplete'
                      ? '未完成'
                      : reason.type === 'prerequisite_cancelled'
                        ? '已取消'
                        : '不存在'}
                    {reason.rootCauseId && reason.rootCauseId !== reason.prerequisiteId
                      ? `（根因：${all.find((item) => item.id === reason.rootCauseId)?.name ?? reason.rootCauseId}）`
                      : ''}
                  </span>
                  {writable ? (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onCommand({
                        type: 'remove_dependency',
                        prerequisiteId: reason.prerequisiteId,
                        dependentId: node.id,
                      })}
                    >
                      移除
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {writable ? (
            <div className="row">
              <select value={prerequisite} onChange={(event) => setPrerequisite(event.target.value)}>
                <option value="">选择前置事项…</option>
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={prerequisite === ''}
                onClick={() => {
                  if (!prerequisite) return;
                  onCommand({ type: 'add_dependency', prerequisiteId: prerequisite, dependentId: node.id });
                  setPrerequisite('');
                }}
              >
                添加依赖
              </button>
            </div>
          ) : null}
        </div>

        {progressNotes.length > 0 ? (
          <div className="panel">
            <div className="detail-card-title">历史备注</div>
            <ul className="note-list">
              {progressNotes.map((note, index) => (
                <li key={`${note.createdAt}-${index}`}>
                  <span className="note-text">{note.text}</span>
                  <span className="muted small">{stamp(note.createdAt)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {recording && writable ? (
          <div className="panel evo-form">
            <h2>新增推进记录</h2>
            <div className="form-row">
              <label>推进类型
                <select value={recordKind} onChange={(event) => setRecordKind(event.target.value as 'implementation' | 'exploration')}>
                  <option value="implementation">实现性推进</option>
                  <option value="exploration">探索性推进</option>
                </select>
              </label>
              <label>推进内容<input value={recordText} onChange={(event) => setRecordText(event.target.value)} /></label>
            </div>
            <div className="form-row">
              <label>认知<input value={recordCognition} onChange={(event) => setRecordCognition(event.target.value)} /></label>
              <label>决策<input value={recordDecision} onChange={(event) => setRecordDecision(event.target.value)} /></label>
            </div>
            <div className="form-row">
              <button type="button" disabled={!recordText.trim()} onClick={submitRecord}>保存记录</button>
              <button type="button" onClick={() => setRecording(false)}>取消</button>
            </div>
          </div>
        ) : null}

        <div className="tab-strip">
          <button type="button" className={tab === 'all' ? 'tab active' : 'tab'} onClick={() => setTab('all')}>事项概览</button>
          <button type="button" className={tab === 'goals' ? 'tab active' : 'tab'} onClick={() => setTab('goals')}>挂载目标</button>
          <button type="button" className={tab === 'history' ? 'tab active' : 'tab'} onClick={() => setTab('history')}>推进记录</button>
          <button type="button" className={tab === 'changes' ? 'tab active' : 'tab'} onClick={() => setTab('changes')}>改动记录</button>
        </div>

        {tab !== 'history' && tab !== 'changes' ? goalPanel : null}
        {tab !== 'goals' && tab !== 'changes' ? timeline : null}
        {tab !== 'goals' && tab !== 'history' ? changeTimeline : null}

        {editingItem ? (
          <NodeDialog
            title="编辑事项"
            fields={[
              { key: 'name', label: '事项名称', initial: node.name, required: true },
              {
                key: 'goal',
                label: '目标',
                type: 'textarea',
                initial: node.goal,
                placeholder: '这个节点要交付什么',
              },
              {
                key: 'weight',
                label: '权重',
                type: 'number' as const,
                placeholder: `当前 ${node.weight}`,
                hint: '相对父容器的权重，必须大于 0；留空保持当前权重。',
              },
              {
                key: 'systems',
                label: '从属系统',
                type: 'multi' as const,
                options: systemOptions,
                initial: node.systemIds.join(','),
                hint: '勾选该事项归属的系统；系统不是父节点。',
              },
              {
                key: 'docLinks',
                label: '关联文档',
                type: 'textarea',
                initial: docLinks
                  .map((doc) => (doc.title ? `${doc.title}|${doc.url}` : doc.url))
                  .join('\n'),
                placeholder: '每行一条：标题|链接',
                hint: '每行一条，标题可省略；保存后更新事项的关联文档列表。',
              },
            ]}
            submitLabel="保存修改"
            busy={itemSaving}
            error={itemError}
            onClose={() => { setEditingItem(false); setItemError(null); }}
            onSubmit={(values) => {
              const weightText = (values['weight'] ?? '').trim();
              const weight = weightText === '' ? undefined : Number(weightText);
              if (weight !== undefined && (!Number.isFinite(weight) || weight <= 0)) {
                setItemError('权重必须是大于 0 的有限数');
                return;
              }
              const weightChanged = weight !== undefined && weight !== node.weight;
              setItemSaving(true);
              setItemError(null);
              const parsedDocs = (values['docLinks'] ?? '')
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean)
                .map((line) => {
                  const parts = line.split('|');
                  const title = (parts[0] ?? '').trim();
                  const url = parts.slice(1).join('|').trim();
                  return url ? { url, title } : { url: line };
                });
              const desired = new Set(
                (values['systems'] ?? '').split(',').map((id) => id.trim()).filter(Boolean),
              );
              const current = new Set(node.systemIds);
              void (async () => {
                await onUpdateNode(node.id, {
                  name: values['name']?.trim() ?? node.name,
                  goal: values['goal']?.trim() ?? '',
                  metadata: { ...node.metadata, docLinks: parsedDocs },
                  ...(weightChanged && weight !== undefined ? { weight } : {}),
                });
                for (const id of current) {
                  if (!desired.has(id)) {
                    onCommand({ type: 'unlink_system', nodeId: node.id, systemId: id });
                  }
                }
                for (const id of desired) {
                  if (!current.has(id)) {
                    onCommand({ type: 'link_system', nodeId: node.id, systemId: id });
                  }
                }
                setEditingItem(false);
              })()
                .catch((caught: unknown) => {
                  const message = caught instanceof Error ? caught.message : String(caught);
                  // App 先发 update_node 再发 set_weight：后者失败时基础字段可能已经保存。
                  setItemError(
                    weightChanged
                      ? `${message}（基础信息可能已保存，但权重未确认；请重新打开编辑核对权重）`
                      : message,
                  );
                })
                .finally(() => setItemSaving(false));
            }}
          />
        ) : null}
    </div>
  );
}
