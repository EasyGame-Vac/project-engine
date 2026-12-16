import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import {
  buildRequirementBoard,
  buildRequirementTree,
  findWorkflowType,
  getRequirementWorkflowType,
  getRequirementWorkflowTypeId,
  listWorkflowTypes,
  type RequirementView,
  type WorkflowBoard,
  type WorkflowItemView,
  type WorkflowStageDef,
  type WorkflowStageTone,
  type WorkflowTypeDef,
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

function inlineNodes(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((part) => part.length > 0);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }
    return <span key={index}>{part}</span>;
  });
}

/** 轻量 Markdown 展示：标题、段落、无序/有序列表、粗体与行内代码。 */
function MarkdownView({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.trim().length === 0) {
      index += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const content = inlineNodes(heading[2]!);
      if (level <= 2) blocks.push(<h3 key={index}>{content}</h3>);
      else if (level === 3) blocks.push(<h4 key={index}>{content}</h4>);
      else blocks.push(<h5 key={index}>{content}</h5>);
      index += 1;
      continue;
    }
    if (/^-\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^-\s+/.test(lines[index]!)) {
        items.push(lines[index]!.replace(/^-\s+/, ''));
        index += 1;
      }
      blocks.push(
        <ul key={index}>
          {items.map((item, i) => (
            <li key={i}>{inlineNodes(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index]!)) {
        items.push(lines[index]!.replace(/^\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push(
        <ol key={index}>
          {items.map((item, i) => (
            <li key={i}>{inlineNodes(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index]!.trim().length > 0 &&
      !/^(#{1,6})\s+/.test(lines[index]!) &&
      !/^-\s+/.test(lines[index]!) &&
      !/^\d+\.\s+/.test(lines[index]!)
    ) {
      paragraph.push(lines[index]!);
      index += 1;
    }
    blocks.push(<p key={index}>{inlineNodes(paragraph.join(' '))}</p>);
  }
  if (blocks.length === 0) return <p className="muted">（暂无详细描述）</p>;
  return <div className="requirement-markdown">{blocks}</div>;
}

function requirementBadgeLabel(node: RequirementView): string {
  if (!node.workflowType) return '需求容器';
  const workflow = findWorkflowType(node.workflowType);
  return workflow ? `${workflow.name} · ${workflow.viewLabel}` : node.workflowType;
}

function plainGoalSummary(goal: string): string {
  const text = goal
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' · ');
  return text.length > 150 ? `${text.slice(0, 150)}…` : text;
}

function findTreeNode(nodes: readonly RequirementView[], id: string): RequirementView | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findTreeNode(node.children, id);
    if (found) return found;
  }
  return null;
}

function RequirementTree({
  nodes,
  selectedId,
  onSelect,
  depth = 0,
}: {
  nodes: readonly RequirementView[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  depth?: number;
}) {
  return (
    <ul className="requirement-tree-list" style={depth > 0 ? { paddingLeft: 16 } : undefined}>
      {nodes.map((node) => (
        <li key={node.id}>
          <button
            type="button"
            className={`requirement-tree-node${selectedId === node.id ? ' active' : ''}`}
            onClick={() => onSelect(node.id)}
          >
            <span className="requirement-tree-name">{node.name}</span>
            <span className={`requirement-tree-badge${node.workflowType ? '' : ' container'}`}>
              {requirementBadgeLabel(node)}
            </span>
          </button>
          {node.children.length > 0 ? (
            <RequirementTree
              nodes={node.children}
              selectedId={selectedId}
              onSelect={onSelect}
              depth={depth + 1}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function WorkflowItemRow({
  item,
  workflow,
  writable,
  meName,
  isNext,
  selectedDetailId,
  onSelectDetail,
  onCommand,
}: {
  item: WorkflowItemView;
  workflow: WorkflowTypeDef;
  writable: boolean;
  meName: string;
  isNext: boolean;
  selectedDetailId: string | null;
  onSelectDetail: (itemId: string) => void;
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
            <button
              type="button"
              className={`workflow-item-link${selectedDetailId === item.itemId ? ' active' : ''}`}
              onClick={() => onSelectDetail(item.itemId)}
              title="查看/编辑详细描述"
            >
              {item.name}
            </button>
          </div>
          {item.goal ? <div className="muted small">{item.goal}</div> : null}
          <div className="workflow-detail-hint">
            {item.detail ? `已填写详细描述（${item.detail.length} 字）` : '暂无详细描述'}
          </div>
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
          <div className="workflow-row-actions">
            <button
              type="button"
              className="ghost small"
              onClick={() => onSelectDetail(item.itemId)}
            >
              {item.detail ? '查看详情' : '填写详情'}
            </button>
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
          </div>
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

function ListTableWorkflowView({
  board,
  writable,
  busy,
  meName,
  onCommand,
  onAddRow,
  onSaveDetail,
}: {
  board: WorkflowBoard;
  writable: boolean;
  busy: boolean;
  meName: string;
  onCommand: PageProps['onCommand'];
  onAddRow: (input: { name: string; goal: string; detail: string }) => Promise<void>;
  onSaveDetail: (itemId: string, detail: string) => Promise<void>;
}) {
  const workflow = board.workflow!;
  const [newRowName, setNewRowName] = useState('');
  const [newRowGoal, setNewRowGoal] = useState('');
  const [selectedDetailId, setSelectedDetailId] = useState<string | null>(null);
  const [editingDetail, setEditingDetail] = useState(false);
  const [detailDraft, setDetailDraft] = useState('');

  const selectedRow = board.items.find((item) => item.itemId === selectedDetailId) ?? null;
  useEffect(() => {
    if (selectedDetailId && !board.items.some((item) => item.itemId === selectedDetailId)) {
      setSelectedDetailId(null);
      setEditingDetail(false);
    }
  }, [board.items, selectedDetailId]);
  useEffect(() => {
    if (!selectedRow) return;
    setDetailDraft(selectedRow.detail);
    setEditingDetail(false);
  }, [selectedRow?.itemId, selectedRow?.detail]);

  const selectDetail = (itemId: string) => {
    if (selectedDetailId === itemId) {
      setSelectedDetailId(null);
      setEditingDetail(false);
      return;
    }
    setSelectedDetailId(itemId);
    setEditingDetail(false);
  };

  const submitRow = (event: FormEvent) => {
    event.preventDefault();
    const name = newRowName.trim();
    if (!name) return;
    void onAddRow({ name, goal: newRowGoal.trim(), detail: '' }).then(() => {
      setNewRowName('');
      setNewRowGoal('');
    });
  };

  const saveDetail = () => {
    if (!selectedRow) return;
    void onSaveDetail(selectedRow.itemId, detailDraft).then(() => {
      setEditingDetail(false);
    });
  };

  return (
    <div className="workflow-list-panel panel">
      <div className="workflow-add">
        <div className="workflow-add-title">添加表格任务</div>
        {writable ? (
          <form className="workflow-add-fields" onSubmit={submitRow}>
            <label className="field">
              <span>任务名称（例如：26：生命值替代费用）</span>
              <input
                value={newRowName}
                onChange={(event) => setNewRowName(event.target.value)}
                placeholder="例如：58：手牌可交易 + 入阵护盾"
              />
            </label>
            <label className="field field-wide">
              <span>简短说明（可选）</span>
              <input
                value={newRowGoal}
                onChange={(event) => setNewRowGoal(event.target.value)}
                placeholder="这个任务要完成什么"
              />
            </label>
            <button type="submit" className="primary" disabled={busy || !newRowName.trim()}>
              添加
            </button>
          </form>
        ) : (
          <p className="muted small">只读账号不能添加任务。</p>
        )}
      </div>

      <div className={`workflow-split${selectedRow ? ' has-detail' : ''}`}>
        <div className="workflow-table-wrap">
          {board.items.length === 0 ? (
            <div className="workflow-empty">表格还是空的。把需要逐个实现的任务添加进来，然后逐项推进并记录验收。</div>
          ) : (
            <table className="data-table workflow-table">
              <thead>
                <tr>
                  <th>任务</th>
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
                    workflow={workflow}
                    writable={writable}
                    meName={meName}
                    isNext={board.summary.nextItemId === item.itemId}
                    selectedDetailId={selectedDetailId}
                    onSelectDetail={selectDetail}
                    onCommand={onCommand}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>

        {selectedRow ? (
          <aside className="workflow-detail-panel">
            <div className="workflow-detail-head">
              <div>
                <div className="muted small">任务详情</div>
                <h3>{selectedRow.name}</h3>
              </div>
              <button type="button" className="ghost small" onClick={() => selectDetail(selectedRow.itemId)}>
                关闭
              </button>
            </div>
            {selectedRow.goal ? <p className="workflow-detail-goal">{selectedRow.goal}</p> : null}
            <div className="workflow-detail-meta">
              <StagePill
                stage={workflow.stages.find((stage) => stage.id === selectedRow.stage) ?? workflow.stages[0]!}
              />
              <span className="muted small">详细描述</span>
            </div>
            {editingDetail ? (
              <>
                <textarea
                  className="workflow-detail-textarea"
                  value={detailDraft}
                  onChange={(event) => setDetailDraft(event.target.value)}
                  placeholder="支持 Markdown：## 标题、- 列表、**重点**、`代码`"
                  rows={18}
                />
                <div className="workflow-detail-actions">
                  <button type="button" className="primary" disabled={busy} onClick={saveDetail}>
                    保存详情
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setDetailDraft(selectedRow.detail);
                      setEditingDetail(false);
                    }}
                  >
                    取消
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="workflow-detail-body">
                  <MarkdownView text={selectedRow.detail} />
                </div>
                <div className="workflow-detail-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={!writable}
                    onClick={() => {
                      setDetailDraft(selectedRow.detail);
                      setEditingDetail(true);
                    }}
                  >
                    编辑详细描述
                  </button>
                </div>
              </>
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}

export function RequirementsPage({
  workspace,
  me,
  selectedNodeId,
  onCommand,
  onCreateNode,
  onReload,
}: PageProps) {
  const state = workspace.service.state;
  const writable = canWrite(me.role);
  const workflowTypes = listWorkflowTypes();

  const versions = useMemo(
    () =>
      Object.values(state.versions)
        .filter((version) => version.deletedAt === null && version.status !== 'cancelled')
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [state.versions],
  );

  const initialVersionId = () => {
    if (selectedNodeId && state.versions[selectedNodeId]?.deletedAt === null) return selectedNodeId;
    const withRequirements = versions.find((version) => buildRequirementTree(state, version.id).length > 0);
    if (withRequirements) return withRequirements.id;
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

  const selectedVersion = versions.find((version) => version.id === versionId) ?? versions[0] ?? null;
  const tree = useMemo(
    () => (selectedVersion ? buildRequirementTree(state, selectedVersion.id) : []),
    [state, selectedVersion],
  );

  const selectedNodeIsRequirement =
    selectedNodeId !== undefined &&
    selectedNodeId !== null &&
    state.items[selectedNodeId]?.type === 'requirement' &&
    state.items[selectedNodeId]?.deletedAt === null;

  const [selectedRequirementId, setSelectedRequirementId] = useState<string | null>(null);
  useEffect(() => {
    if (selectedNodeIsRequirement) setSelectedRequirementId(selectedNodeId ?? null);
  }, [selectedNodeIsRequirement, selectedNodeId]);
  useEffect(() => {
    if (selectedRequirementId && findTreeNode(tree, selectedRequirementId)) return;
    setSelectedRequirementId(tree[0]?.id ?? null);
  }, [tree, selectedRequirementId]);

  const selectedRequirement = selectedRequirementId ? state.items[selectedRequirementId] ?? null : null;
  const selectedTreeNode = selectedRequirementId ? findTreeNode(tree, selectedRequirementId) : null;
  const workflow = selectedRequirement ? getRequirementWorkflowType(selectedRequirement) : null;
  const board = useMemo(
    () =>
      selectedRequirement && selectedRequirement.type === 'requirement' && selectedRequirement.deletedAt === null
        ? buildRequirementBoard(state, selectedRequirement.id)
        : null,
    [state, selectedRequirement],
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAddRoot, setShowAddRoot] = useState(false);
  const [showAddSub, setShowAddSub] = useState(false);
  const [newRootName, setNewRootName] = useState('');
  const [newRootGoal, setNewRootGoal] = useState('');
  const [newRootWorkflow, setNewRootWorkflow] = useState('');
  const [newSubName, setNewSubName] = useState('');
  const [newSubGoal, setNewSubGoal] = useState('');
  const [newSubWorkflow, setNewSubWorkflow] = useState(workflowTypes[0]?.id ?? '');

  useEffect(() => {
    setShowAddSub(false);
  }, [selectedRequirementId]);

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

  const addRootRequirement = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedVersion) return;
    const name = newRootName.trim();
    if (!name) return;
    void run(async () => {
      const id = await onCreateNode({
        type: 'requirement',
        name,
        parentId: selectedVersion.id,
        ...(newRootGoal.trim() ? { goal: newRootGoal.trim() } : {}),
        ...(newRootWorkflow ? { workflowType: newRootWorkflow } : {}),
      });
      setSelectedRequirementId(id);
      setNewRootName('');
      setNewRootGoal('');
      setNewRootWorkflow('');
      setShowAddRoot(false);
    });
  };

  const addSubRequirement = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedRequirement) return;
    const name = newSubName.trim();
    if (!name) return;
    if (!newSubWorkflow) {
      setError('拆分子需求时必须绑定一个工作流类型');
      return;
    }
    void run(async () => {
      const id = await onCreateNode({
        type: 'requirement',
        name,
        parentId: selectedRequirement.id,
        ...(newSubGoal.trim() ? { goal: newSubGoal.trim() } : {}),
        workflowType: newSubWorkflow,
      });
      setSelectedRequirementId(id);
      setNewSubName('');
      setNewSubGoal('');
      setShowAddSub(false);
    });
  };

  const changeWorkflowType = (next: string) => {
    if (!selectedRequirement || !selectedRequirementId) return;
    if (!next) return;
    void run(async () => {
      await api.sendCommand(state.project.id, {
        type: 'set_requirement_workflow',
        nodeId: selectedRequirementId,
        workflowType: next,
      });
    });
  };

  const addRow = async (input: { name: string; goal: string; detail: string }) => {
    if (!selectedRequirement) return;
    await run(async () => {
      const id = await onCreateNode({
        type: 'skill',
        name: input.name,
        parentId: selectedRequirement.id,
        ...(input.goal ? { goal: input.goal } : {}),
      });
      if (input.detail.trim()) {
        await api.sendCommand(state.project.id, {
          type: 'set_workflow_item_detail',
          nodeId: id,
          detail: input.detail,
        });
      }
    });
  };

  const saveDetail = async (itemId: string, detail: string) => {
    await run(async () => {
      await api.sendCommand(state.project.id, {
        type: 'set_workflow_item_detail',
        nodeId: itemId,
        detail,
      });
    });
  };

  const childRequirements = selectedTreeNode?.children ?? [];

  return (
    <div className="workflow-page requirement-page">
      <PageHeader
        page="requirements"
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
                    {buildRequirementTree(state, version.id).length > 0 ? ' · 有需求' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null
        }
      />

      {error ? <div className="notice notice-error">{error}</div> : null}

      {!selectedVersion ? (
        <div className="panel workflow-empty">当前项目还没有版本，先在「版本」页创建版本。</div>
      ) : (
        <div className="requirement-layout">
          <aside className="panel requirement-tree-panel">
            <div className="requirement-tree-head">
              <div>
                <h3>需求树</h3>
                <p className="muted small">需求由子需求组成，每个子需求绑定一个工作流类型</p>
              </div>
              {writable ? (
                <button type="button" className="ghost small" onClick={() => setShowAddRoot((value) => !value)}>
                  {showAddRoot ? '收起' : '新建需求'}
                </button>
              ) : null}
            </div>

            {showAddRoot && writable ? (
              <form className="requirement-add-form" onSubmit={addRootRequirement}>
                <label className="field">
                  <span>需求名称</span>
                  <input
                    value={newRootName}
                    onChange={(event) => setNewRootName(event.target.value)}
                    placeholder="例如：牌店挑战2.0"
                  />
                </label>
                <label className="field">
                  <span>目标说明（可选）</span>
                  <input
                    value={newRootGoal}
                    onChange={(event) => setNewRootGoal(event.target.value)}
                    placeholder="这个需求要完成什么"
                  />
                </label>
                <label className="field">
                  <span>工作流类型（仅作为容器可不绑定）</span>
                  <select value={newRootWorkflow} onChange={(event) => setNewRootWorkflow(event.target.value)}>
                    <option value="">仅作为需求容器</option>
                    {workflowTypes.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name} · {entry.viewLabel}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="submit" className="primary" disabled={busy || !newRootName.trim()}>
                  创建需求
                </button>
              </form>
            ) : null}

            {tree.length === 0 ? (
              <div className="requirement-tree-empty muted">
                当前版本还没有需求。点击「新建需求」创建顶层需求，例如「牌店挑战2.0」。
              </div>
            ) : (
              <RequirementTree
                nodes={tree}
                selectedId={selectedRequirementId}
                onSelect={(id) => setSelectedRequirementId(id)}
              />
            )}
          </aside>

          <main className="requirement-main">
            {!selectedRequirement || !board ? (
              <div className="panel workflow-empty">
                从左侧选择或创建一个需求。
              </div>
            ) : (
              <>
                <section className="panel requirement-header">
                  <div className="requirement-header-main">
                    <div className="requirement-title-row">
                      <h2>{selectedRequirement.name}</h2>
                      {workflow ? (
                        <span className="workflow-pill workflow-pill-active">
                          {workflow.name} · {workflow.viewLabel}
                        </span>
                      ) : (
                        <span className="workflow-pill workflow-pill-neutral">需求容器</span>
                      )}
                    </div>
                    {selectedRequirement.goal ? (
                      <div className="requirement-goal">
                        <MarkdownView text={selectedRequirement.goal} />
                      </div>
                    ) : (
                      <p className="muted small">暂无目标说明</p>
                    )}
                    {workflow && writable ? (
                      <label className="requirement-workflow-picker">
                        <span className="muted small">工作流类型</span>
                        <select
                          value={getRequirementWorkflowTypeId(selectedRequirement) ?? ''}
                          onChange={(event) => changeWorkflowType(event.target.value)}
                          disabled={busy}
                        >
                          {workflowTypes.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                              {entry.name} · {entry.viewLabel}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  <div className="requirement-header-actions">
                    {writable ? (
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => setShowAddSub((value) => !value)}
                      >
                        {showAddSub ? '收起' : '拆分子需求'}
                      </button>
                    ) : null}
                  </div>
                </section>

                {showAddSub && writable ? (
                  <section className="panel requirement-add-sub">
                    <div className="workflow-add-title">拆分子需求</div>
                    <p className="muted small">
                      每个子需求必须且只能绑定一个工作流类型，决定它点开后的界面样式和完成方式。
                    </p>
                    <form className="requirement-add-form horizontal" onSubmit={addSubRequirement}>
                      <label className="field">
                        <span>子需求名称</span>
                        <input
                          value={newSubName}
                          onChange={(event) => setNewSubName(event.target.value)}
                          placeholder="例如：新技能开发"
                        />
                      </label>
                      <label className="field field-wide">
                        <span>目标说明（可选）</span>
                        <input
                          value={newSubGoal}
                          onChange={(event) => setNewSubGoal(event.target.value)}
                          placeholder="这个子需求要完成什么"
                        />
                      </label>
                      <label className="field">
                        <span>工作流类型（必选）</span>
                        <select
                          value={newSubWorkflow}
                          onChange={(event) => setNewSubWorkflow(event.target.value)}
                        >
                          {workflowTypes.map((entry) => (
                            <option key={entry.id} value={entry.id}>
                              {entry.name} · {entry.viewLabel}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="submit"
                        className="primary"
                        disabled={busy || !newSubName.trim() || !newSubWorkflow}
                      >
                        创建子需求
                      </button>
                    </form>
                  </section>
                ) : null}

                {workflow && board ? (
                  <>
                    <section className="panel workflow-summary">
                      <div className="workflow-summary-head">
                        <div>
                          <h2>{board.requirementName} · {workflow.name}</h2>
                          <p className="muted">{workflow.advancement.description}</p>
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
                        <span>总任务 <b>{board.summary.total}</b></span>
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
                        <div><strong>单项验收：</strong>{workflow.acceptance.itemRule}</div>
                        <div><strong>最终完成：</strong>{workflow.acceptance.finalRule}</div>
                      </div>
                      <div className="workflow-legend">
                        {workflow.stages.map((stage) => (
                          <StagePill key={stage.id} stage={stage} />
                        ))}
                      </div>
                    </section>

                    <ListTableWorkflowView
                      board={board}
                      writable={writable}
                      busy={busy}
                      meName={me.name}
                      onCommand={onCommand}
                      onAddRow={addRow}
                      onSaveDetail={saveDetail}
                    />
                  </>
                ) : (
                  <section className="panel requirement-container">
                    <div className="workflow-add-title">子需求</div>
                    {childRequirements.length === 0 ? (
                      <div className="workflow-empty">
                        这个需求还没有子需求。点击「拆分子需求」，为子需求选择工作流类型后创建。
                      </div>
                    ) : (
                      <div className="requirement-sub-grid">
                        {childRequirements.map((child) => {
                          const childItem = state.items[child.id];
                          const childWorkflow = childItem ? getRequirementWorkflowType(childItem) : null;
                          const childBoard = childItem ? buildRequirementBoard(state, child.id) : null;
                          return (
                            <button
                              key={child.id}
                              type="button"
                              className="requirement-sub-card"
                              onClick={() => setSelectedRequirementId(child.id)}
                            >
                              <div className="requirement-sub-card-head">
                                <strong>{child.name}</strong>
                                {childWorkflow ? (
                                  <span className="workflow-pill workflow-pill-active">
                                    {childWorkflow.name} · {childWorkflow.viewLabel}
                                  </span>
                                ) : (
                                  <span className="workflow-pill workflow-pill-warning">未绑定工作流</span>
                                )}
                              </div>
                              {child.goal ? <p className="muted small">{plainGoalSummary(child.goal)}</p> : null}
                              {childBoard?.workflow ? (
                                <div className="muted small">
                                  进度 {childBoard.summary.passed}/{childBoard.summary.total}（{childBoard.summary.percent}%）
                                  {childBoard.summary.finalReady ? ' · 已完成' : ''}
                                </div>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}

                {workflow && childRequirements.length > 0 ? (
                  <section className="panel requirement-container">
                    <div className="workflow-add-title">下级子需求</div>
                    <div className="requirement-sub-grid">
                      {childRequirements.map((child) => (
                        <button
                          key={child.id}
                          type="button"
                          className="requirement-sub-card"
                          onClick={() => setSelectedRequirementId(child.id)}
                        >
                          <div className="requirement-sub-card-head">
                            <strong>{child.name}</strong>
                            <span className="workflow-pill workflow-pill-active">
                              {requirementBadgeLabel(child)}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}
              </>
            )}
          </main>
        </div>
      )}
    </div>
  );
}
