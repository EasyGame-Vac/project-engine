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
import { api } from '../lib/api';
import { canWrite, type PageProps } from './shared';

const TONE_CLASS: Record<WorkflowStageTone, string> = {
  neutral: 'workflow-pill workflow-pill-neutral',
  active: 'workflow-pill workflow-pill-active',
  warning: 'workflow-pill workflow-pill-warning',
  success: 'workflow-pill workflow-pill-success',
  danger: 'workflow-pill workflow-pill-danger',
};

const TONE_SELECT_CLASS: Record<WorkflowStageTone, string> = {
  neutral: 'sheet-status-select tone-neutral',
  active: 'sheet-status-select tone-active',
  warning: 'sheet-status-select tone-warning',
  success: 'sheet-status-select tone-success',
  danger: 'sheet-status-select tone-danger',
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

function findTreeNode(nodes: readonly RequirementView[], id: string): RequirementView | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findTreeNode(node.children, id);
    if (found) return found;
  }
  return null;
}

function findRequirementPath(nodes: readonly RequirementView[], id: string): RequirementView[] {
  for (const node of nodes) {
    if (node.id === id) return [node];
    const childPath = findRequirementPath(node.children, id);
    if (childPath.length > 0) return [node, ...childPath];
  }
  return [];
}

/** 默认打开第一个绑定了工作流的子需求，直接进入在线表格界面。 */
function findInitialRequirementId(nodes: readonly RequirementView[]): string | null {
  for (const node of nodes) {
    if (node.workflowType) return node.id;
    const child = findInitialRequirementId(node.children);
    if (child) return child;
  }
  return nodes[0]?.id ?? null;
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

function splitTaskName(name: string, fallbackIndex: number): { code: string; title: string } {
  const match = /^(\d+)[：:]\s*(.+)$/.exec(name);
  if (match) return { code: match[1]!, title: match[2]! };
  return { code: String(fallbackIndex + 1).padStart(2, '0'), title: name };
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
    <ul className="sheet-tree-list" style={depth > 0 ? { paddingLeft: 16 } : undefined}>
      {nodes.map((node) => (
        <li key={node.id}>
          <button
            type="button"
            className={`sheet-tree-node${selectedId === node.id ? ' active' : ''}`}
            onClick={() => onSelect(node.id)}
          >
            <span className="sheet-tree-node-name">{node.name}</span>
            <span className={`sheet-tree-node-badge${node.workflowType ? '' : ' container'}`}>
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

function SheetItemRow({
  item,
  index,
  workflow,
  writable,
  meName,
  isNext,
  selectedDetailId,
  onSelectDetail,
  onCommand,
}: {
  item: WorkflowItemView;
  index: number;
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

  const { code, title } = splitTaskName(item.name, index);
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

  const blockerText = item.blockedBy.length > 0
    ? `阻塞于：${item.blockedBy.map((entry) => entry.name).join('、')}`
    : item.stage === 'blocked'
      ? item.blockedReason || '—'
      : null;

  return (
    <>
      <tr
        className={`sheet-row${isNext ? ' is-next' : ''}${selectedDetailId === item.itemId ? ' is-selected' : ''}`}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('button,select,a,input,textarea')) return;
          onSelectDetail(item.itemId);
        }}
      >
        <td className="sheet-cell sheet-cell-code">{code}</td>
        <td className="sheet-cell">
          <div className="sheet-task-title">
            {isNext ? <span className="sheet-next-dot" title="下一项">▶</span> : null}
            <span>{title}</span>
          </div>
          {item.detail ? (
            <button type="button" className="sheet-detail-link" onClick={() => onSelectDetail(item.itemId)}>
              详细描述 · {item.detail.length} 字
            </button>
          ) : (
            <button type="button" className="sheet-detail-link muted" onClick={() => onSelectDetail(item.itemId)}>
              填写详细描述
            </button>
          )}
        </td>
        <td className="sheet-cell sheet-cell-effect">{item.goal || <span className="sheet-muted">—</span>}</td>
        <td className="sheet-cell">
          {writable && !currentStage.acceptanceControlled ? (
            <select
              className={TONE_SELECT_CLASS[currentStage.tone]}
              value={item.stage}
              onChange={(event) => changeStage(event.target.value)}
              aria-label={`${item.name} 阶段`}
              title={item.note || currentStage.label}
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
        </td>
        <td className="sheet-cell">
          {blockerText ? <span className="sheet-blocker">{blockerText}</span> : <span className="sheet-muted">—</span>}
        </td>
        <td className="sheet-cell">
          {item.acceptance ? (
            <div className="sheet-acceptance">
              <span className={item.acceptance.result === 'passed' ? 'workflow-pill workflow-pill-success' : 'workflow-pill workflow-pill-danger'}>
                {item.acceptance.result === 'passed' ? '通过' : '不通过'}
              </span>
              <span className="sheet-acceptance-note">{item.acceptance.by}：{item.acceptance.note}</span>
              {item.acceptance.evidenceUri ? (
                <a href={item.acceptance.evidenceUri} target="_blank" rel="noreferrer" className="sheet-detail-link">
                  查看证据
                </a>
              ) : null}
            </div>
          ) : (
            <span className="sheet-muted">尚未验收</span>
          )}
        </td>
        <td className="sheet-cell sheet-cell-actions">
          <button
            type="button"
            className="sheet-link-btn"
            disabled={!writable}
            onClick={() => {
              setQaBy(meName);
              setQaResult('passed');
              setQaOpen((value) => !value);
            }}
          >
            记录验收
          </button>
          <button type="button" className="sheet-link-btn" onClick={() => onSelectDetail(item.itemId)}>
            查看详情
          </button>
        </td>
      </tr>
      {qaOpen ? (
        <tr className="sheet-qa-row">
          <td colSpan={7}>
            <div className="sheet-qa-form">
              <div className="sheet-qa-title">记录「{item.name}」验收结果</div>
              <div className="sheet-qa-fields">
                <label className="sheet-field">
                  <span>结果</span>
                  <select
                    value={qaResult}
                    onChange={(event) => setQaResult(event.target.value as 'passed' | 'failed')}
                  >
                    <option value="passed">通过</option>
                    <option value="failed">不通过</option>
                  </select>
                </label>
                <label className="sheet-field">
                  <span>验收人</span>
                  <input value={qaBy} onChange={(event) => setQaBy(event.target.value)} placeholder="测试同学" />
                </label>
                <label className="sheet-field sheet-field-wide">
                  <span>验收说明</span>
                  <input
                    value={qaNote}
                    onChange={(event) => setQaNote(event.target.value)}
                    placeholder="例如：技能效果、数值、异常分支人工测试通过"
                  />
                </label>
                <label className="sheet-field sheet-field-wide">
                  <span>证据链接（可选）</span>
                  <input
                    value={qaEvidence}
                    onChange={(event) => setQaEvidence(event.target.value)}
                    placeholder="测试报告 / 截图 / 记录链接"
                  />
                </label>
              </div>
              <div className="sheet-qa-actions">
                <button type="button" className="sheet-primary small" onClick={submitQa}>
                  提交验收结果
                </button>
                <button type="button" className="sheet-ghost small" onClick={() => setQaOpen(false)}>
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
  onOpenAddSub,
  onOpenInfo,
}: {
  board: WorkflowBoard;
  writable: boolean;
  busy: boolean;
  meName: string;
  onCommand: PageProps['onCommand'];
  onAddRow: (input: { name: string; goal: string; detail: string }) => Promise<boolean>;
  onSaveDetail: (itemId: string, detail: string) => Promise<boolean>;
  onOpenAddSub: () => void;
  onOpenInfo: () => void;
}) {
  const workflow = board.workflow!;
  const [filterStage, setFilterStage] = useState<string | null>(null);
  const [addingRow, setAddingRow] = useState(false);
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

  const filteredItems = filterStage
    ? board.items.filter((item) => item.stage === filterStage)
    : board.items;
  const counts = new Map<string, number>();
  for (const item of board.items) counts.set(item.stage, (counts.get(item.stage) ?? 0) + 1);
  const filterStages = workflow.stages.filter((stage) => (counts.get(stage.id) ?? 0) > 0);

  const closeDetail = () => {
    setSelectedDetailId(null);
    setEditingDetail(false);
  };

  const submitAddRow = async () => {
    const name = newRowName.trim();
    if (!name) return;
    const ok = await onAddRow({ name, goal: newRowGoal.trim(), detail: '' });
    if (ok) {
      setNewRowName('');
      setNewRowGoal('');
      setAddingRow(false);
    }
  };

  const saveDetail = async () => {
    if (!selectedRow) return;
    const ok = await onSaveDetail(selectedRow.itemId, detailDraft);
    if (ok) setEditingDetail(false);
  };

  const detailStage = selectedRow
    ? workflow.stages.find((stage) => stage.id === selectedRow.stage) ?? workflow.stages[0]!
    : null;

  return (
    <div className="sheet-work-area">
      <div className="sheet-toolbar">
        <div className="sheet-toolbar-left">
          {writable ? (
            <>
              <button
                type="button"
                className="sheet-primary"
                disabled={busy}
                onClick={() => setAddingRow(true)}
              >
                ＋ 添加任务
              </button>
              <button type="button" className="sheet-ghost" disabled={busy} onClick={onOpenAddSub}>
                拆分子需求
              </button>
            </>
          ) : null}
          <button type="button" className="sheet-ghost" onClick={onOpenInfo}>
            需求说明
          </button>
          <span className="sheet-toolbar-sep" />
          <div className="sheet-filter-chips">
            <button
              type="button"
              className={`sheet-chip${filterStage === null ? ' active' : ''}`}
              onClick={() => setFilterStage(null)}
            >
              全部 <b>{board.items.length}</b>
            </button>
            {filterStages.map((stage) => (
              <button
                key={stage.id}
                type="button"
                className={`sheet-chip${filterStage === stage.id ? ' active' : ''}`}
                onClick={() => setFilterStage(stage.id)}
              >
                {stage.label} <b>{counts.get(stage.id) ?? 0}</b>
              </button>
            ))}
          </div>
        </div>
        <div className="sheet-toolbar-right">
          {board.summary.nextAction ? (
            <span className="sheet-next-action" title={board.summary.nextAction}>
              下一项：{board.summary.nextAction}
            </span>
          ) : null}
        </div>
      </div>

      <div className="sheet-table-wrap">
        <table className="sheet-table">
          <colgroup>
            <col style={{ width: 62 }} />
            <col style={{ width: 270 }} />
            <col />
            <col style={{ width: 132 }} />
            <col style={{ width: 210 }} />
            <col style={{ width: 210 }} />
            <col style={{ width: 132 }} />
          </colgroup>
          <thead>
            <tr>
              <th>编号</th>
              <th>任务</th>
              <th>效果 / 目标</th>
              <th>状态</th>
              <th>阻塞 / 依赖</th>
              <th>验收记录</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {filteredItems.map((item, index) => (
              <SheetItemRow
                key={item.itemId}
                item={item}
                index={index}
                workflow={workflow}
                writable={writable}
                meName={meName}
                isNext={board.summary.nextItemId === item.itemId}
                selectedDetailId={selectedDetailId}
                onSelectDetail={(id) => {
                  if (selectedDetailId === id) closeDetail();
                  else setSelectedDetailId(id);
                }}
                onCommand={onCommand}
              />
            ))}
            {addingRow ? (
              <tr className="sheet-row sheet-add-row">
                <td className="sheet-cell sheet-cell-code">—</td>
                <td className="sheet-cell">
                  <input
                    className="sheet-input"
                    value={newRowName}
                    onChange={(event) => setNewRowName(event.target.value)}
                    placeholder="例如：58：手牌【可交易】+ 入阵护盾"
                    autoFocus
                  />
                </td>
                <td className="sheet-cell">
                  <input
                    className="sheet-input"
                    value={newRowGoal}
                    onChange={(event) => setNewRowGoal(event.target.value)}
                    placeholder="效果 / 目标（可选）"
                  />
                </td>
                <td className="sheet-cell">
                  <span className="workflow-pill workflow-pill-neutral">未开始</span>
                </td>
                <td className="sheet-cell sheet-muted">—</td>
                <td className="sheet-cell sheet-muted">尚未验收</td>
                <td className="sheet-cell sheet-cell-actions">
                  <button
                    type="button"
                    className="sheet-primary small"
                    disabled={busy || !newRowName.trim()}
                    onClick={() => void submitAddRow()}
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    className="sheet-link-btn"
                    onClick={() => {
                      setAddingRow(false);
                      setNewRowName('');
                      setNewRowGoal('');
                    }}
                  >
                    取消
                  </button>
                </td>
              </tr>
            ) : null}
            {filteredItems.length === 0 && !addingRow ? (
              <tr>
                <td colSpan={7} className="sheet-empty-cell">
                  {filterStage ? '这个状态下暂时没有任务。' : '还没有任务，点击「＋ 添加任务」创建第一行。'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {selectedRow && detailStage ? (
        <div className="sheet-drawer-backdrop" onClick={closeDetail}>
          <aside className="sheet-drawer" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-drawer-head">
              <div>
                <div className="sheet-drawer-kicker">任务详情</div>
                <h3>{selectedRow.name}</h3>
              </div>
              <button type="button" className="sheet-icon-btn" onClick={closeDetail} aria-label="关闭详情">
                ✕
              </button>
            </div>
            <div className="sheet-drawer-meta">
              <StagePill stage={detailStage} />
              {selectedRow.goal ? <span className="sheet-drawer-goal">{selectedRow.goal}</span> : null}
            </div>
            {selectedRow.note ? (
              <div className="sheet-drawer-note">当前备注：{selectedRow.note}</div>
            ) : null}
            <div className="sheet-drawer-section-title">详细描述</div>
            {editingDetail ? (
              <>
                <textarea
                  className="sheet-detail-textarea"
                  value={detailDraft}
                  onChange={(event) => setDetailDraft(event.target.value)}
                  placeholder="支持 Markdown：## 标题、- 列表、**重点**、`代码`"
                />
                <div className="sheet-drawer-actions">
                  <button
                    type="button"
                    className="sheet-primary"
                    disabled={busy}
                    onClick={() => void saveDetail()}
                  >
                    保存详情
                  </button>
                  <button
                    type="button"
                    className="sheet-ghost"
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
                <div className="sheet-drawer-body">
                  <MarkdownView text={selectedRow.detail} />
                </div>
                <div className="sheet-drawer-actions">
                  <button
                    type="button"
                    className="sheet-primary"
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
        </div>
      ) : null}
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
    setSelectedRequirementId(findInitialRequirementId(tree));
  }, [tree, selectedRequirementId]);

  const selectedRequirement = selectedRequirementId ? state.items[selectedRequirementId] ?? null : null;
  const selectedTreeNode = selectedRequirementId ? findTreeNode(tree, selectedRequirementId) : null;
  const requirementPath = selectedRequirementId ? findRequirementPath(tree, selectedRequirementId) : [];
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
  const [showTree, setShowTree] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [showAddRoot, setShowAddRoot] = useState(false);
  const [showAddSub, setShowAddSub] = useState(false);
  const [newRootName, setNewRootName] = useState('');
  const [newRootGoal, setNewRootGoal] = useState('');
  const [newRootWorkflow, setNewRootWorkflow] = useState('');
  const [newSubName, setNewSubName] = useState('');
  const [newSubGoal, setNewSubGoal] = useState('');
  const [newSubWorkflow, setNewSubWorkflow] = useState(workflowTypes[0]?.id ?? '');

  useEffect(() => {
    setShowInfo(false);
  }, [selectedRequirementId]);

  const run = async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await onReload();
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openAddSub = () => {
    setNewSubWorkflow(workflowTypes[0]?.id ?? '');
    setShowAddSub(true);
  };

  const submitAddRoot = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedVersion) return;
    const name = newRootName.trim();
    if (!name) return;
    let createdId: string | null = null;
    const ok = await run(async () => {
      createdId = await onCreateNode({
        type: 'requirement',
        name,
        parentId: selectedVersion.id,
        ...(newRootGoal.trim() ? { goal: newRootGoal.trim() } : {}),
        ...(newRootWorkflow ? { workflowType: newRootWorkflow } : {}),
      });
    });
    if (ok) {
      if (createdId) setSelectedRequirementId(createdId);
      setNewRootName('');
      setNewRootGoal('');
      setNewRootWorkflow('');
      setShowAddRoot(false);
    }
  };

  const submitAddSub = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedRequirement) return;
    const name = newSubName.trim();
    if (!name) return;
    if (!newSubWorkflow) {
      setError('拆分子需求时必须绑定一个工作流类型');
      return;
    }
    let createdId: string | null = null;
    const ok = await run(async () => {
      createdId = await onCreateNode({
        type: 'requirement',
        name,
        parentId: selectedRequirement.id,
        ...(newSubGoal.trim() ? { goal: newSubGoal.trim() } : {}),
        workflowType: newSubWorkflow,
      });
    });
    if (ok) {
      if (createdId) setSelectedRequirementId(createdId);
      setNewSubName('');
      setNewSubGoal('');
      setShowAddSub(false);
    }
  };

  const changeWorkflowType = (next: string) => {
    if (!selectedRequirement || !selectedRequirementId || !next) return;
    void run(async () => {
      await api.sendCommand(state.project.id, {
        type: 'set_requirement_workflow',
        nodeId: selectedRequirementId,
        workflowType: next,
      });
    });
  };

  const addRow = async (input: { name: string; goal: string; detail: string }): Promise<boolean> => {
    if (!selectedRequirement) return false;
    return run(async () => {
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

  const saveDetail = async (itemId: string, detail: string): Promise<boolean> => {
    return run(async () => {
      await api.sendCommand(state.project.id, {
        type: 'set_workflow_item_detail',
        nodeId: itemId,
        detail,
      });
    });
  };

  const childRequirements = selectedTreeNode?.children ?? [];

  return (
    <div className="sheet-page">
      <div className="sheet-topbars">
        <div className="sheet-titlebar">
          <div className="sheet-title-left">
            {versions.length > 0 ? (
              <label className="sheet-version-picker">
                <span className="sheet-version-label">版本</span>
                <select value={selectedVersion?.id ?? ''} onChange={(event) => setVersionId(event.target.value)}>
                  {versions.map((version) => (
                    <option key={version.id} value={version.id}>
                      {version.name}
                      {buildRequirementTree(state, version.id).length > 0 ? ' · 有需求' : ''}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <span className="sheet-title-sep" />
            <button
              type="button"
              className="sheet-crumb-btn"
              onClick={() => setShowTree((value) => !value)}
            >
              需求树 <span className="sheet-caret">▾</span>
            </button>
            {requirementPath.length > 0 ? (
              <>
                <span className="sheet-title-sep" />
                <div className="sheet-breadcrumb">
                  {requirementPath.map((node, index) => (
                    <span key={node.id} className="sheet-breadcrumb-part">
                      {index > 0 ? <span className="sheet-crumb-sep">›</span> : null}
                      <button
                        type="button"
                        className={node.id === selectedRequirementId ? 'current' : ''}
                        onClick={() => setSelectedRequirementId(node.id)}
                      >
                        {node.name}
                      </button>
                    </span>
                  ))}
                </div>
              </>
            ) : null}
            {workflow ? (
              <span className="workflow-pill workflow-pill-active sheet-workflow-pill">
                {workflow.name} · {workflow.viewLabel}
              </span>
            ) : selectedRequirement ? (
              <span className="workflow-pill workflow-pill-neutral sheet-workflow-pill">需求容器</span>
            ) : null}
          </div>
          <div className="sheet-title-right">
            {board?.workflow ? (
              <div className="sheet-progress">
                <span className="sheet-progress-text">
                  已完成 {board.summary.passed}/{board.summary.total}
                </span>
                <div className="sheet-progress-bar">
                  <span style={{ width: `${board.summary.percent}%` }} />
                </div>
                <b>{board.summary.percent}%</b>
              </div>
            ) : (
              <button
                type="button"
                className="sheet-ghost small"
                disabled={!writable || busy}
                onClick={() => {
                  setShowTree(false);
                  setShowAddRoot(true);
                }}
              >
                ＋ 新建需求
              </button>
            )}
          </div>
        </div>

        {showTree ? (
          <>
            <div className="sheet-popover-backdrop" onClick={() => setShowTree(false)} />
            <div className="sheet-tree-popover">
              <div className="sheet-tree-popover-head">
                <div>
                  <strong>需求树</strong>
                  <div className="sheet-muted small">需求由子需求组成，每个子需求绑定一个工作流类型</div>
                </div>
                {writable ? (
                  <button
                    type="button"
                    className="sheet-primary small"
                    onClick={() => {
                      setShowTree(false);
                      setShowAddRoot(true);
                    }}
                  >
                    ＋ 新建需求
                  </button>
                ) : null}
              </div>
              {tree.length === 0 ? (
                <div className="sheet-tree-empty sheet-muted">
                  当前版本还没有需求，点击「新建需求」创建，例如「牌店挑战2.0」。
                </div>
              ) : (
                <RequirementTree
                  nodes={tree}
                  selectedId={selectedRequirementId}
                  onSelect={(id) => {
                    setSelectedRequirementId(id);
                    setShowTree(false);
                  }}
                />
              )}
            </div>
          </>
        ) : null}
      </div>

      {error ? <div className="sheet-notice notice notice-error">{error}</div> : null}

      {!selectedVersion ? (
        <div className="sheet-empty-page">当前项目还没有版本，先在「版本」页创建版本。</div>
      ) : !selectedRequirement || !board ? (
        <div className="sheet-empty-page">从「需求树」选择或创建一个需求。</div>
      ) : workflow && board ? (
        <ListTableWorkflowView
          board={board}
          writable={writable}
          busy={busy}
          meName={me.name}
          onCommand={onCommand}
          onAddRow={addRow}
          onSaveDetail={saveDetail}
          onOpenAddSub={openAddSub}
          onOpenInfo={() => setShowInfo(true)}
        />
      ) : (
        <div className="sheet-work-area">
          <div className="sheet-toolbar">
            <div className="sheet-toolbar-left">
              {writable ? (
                <button type="button" className="sheet-primary" disabled={busy} onClick={openAddSub}>
                  ＋ 拆分子需求
                </button>
              ) : null}
              <button type="button" className="sheet-ghost" onClick={() => setShowInfo(true)}>
                需求说明
              </button>
            </div>
          </div>
          <div className="sheet-table-wrap">
            <table className="sheet-table sheet-sub-table">
              <colgroup>
                <col style={{ width: 230 }} />
                <col style={{ width: 200 }} />
                <col />
                <col style={{ width: 130 }} />
                <col style={{ width: 100 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>子需求</th>
                  <th>工作流类型</th>
                  <th>目标 / 说明</th>
                  <th>进度</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {childRequirements.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="sheet-empty-cell">
                      这个需求还没有子需求。点击「＋ 拆分子需求」，为子需求选择工作流类型后创建。
                    </td>
                  </tr>
                ) : (
                  childRequirements.map((child) => {
                    const childItem = state.items[child.id];
                    const childWorkflow = childItem ? getRequirementWorkflowType(childItem) : null;
                    const childBoard = childItem ? buildRequirementBoard(state, child.id) : null;
                    return (
                      <tr
                        key={child.id}
                        className="sheet-row is-clickable"
                        onClick={() => setSelectedRequirementId(child.id)}
                      >
                        <td className="sheet-cell sheet-task-title">{child.name}</td>
                        <td className="sheet-cell">
                          {childWorkflow ? (
                            <span className="workflow-pill workflow-pill-active">
                              {childWorkflow.name} · {childWorkflow.viewLabel}
                            </span>
                          ) : (
                            <span className="workflow-pill workflow-pill-warning">未绑定工作流</span>
                          )}
                        </td>
                        <td className="sheet-cell sheet-cell-effect">
                          {child.goal ? plainGoalSummary(child.goal) : <span className="sheet-muted">—</span>}
                        </td>
                        <td className="sheet-cell">
                          {childBoard?.workflow
                            ? `${childBoard.summary.passed}/${childBoard.summary.total}（${childBoard.summary.percent}%）`
                            : '—'}
                        </td>
                        <td className="sheet-cell sheet-cell-actions">
                          <button
                            type="button"
                            className="sheet-link-btn"
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelectedRequirementId(child.id);
                            }}
                          >
                            打开
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showInfo && selectedRequirement ? (
        <div className="sheet-drawer-backdrop" onClick={() => setShowInfo(false)}>
          <aside className="sheet-drawer" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-drawer-head">
              <div>
                <div className="sheet-drawer-kicker">需求说明与流程</div>
                <h3>{selectedRequirement.name}</h3>
              </div>
              <button
                type="button"
                className="sheet-icon-btn"
                onClick={() => setShowInfo(false)}
                aria-label="关闭需求说明"
              >
                ✕
              </button>
            </div>
            <div className="sheet-drawer-section-title">需求目标 / 说明</div>
            <div className="sheet-drawer-body">
              {selectedRequirement.goal ? (
                <MarkdownView text={selectedRequirement.goal} />
              ) : (
                <p className="sheet-muted">暂无目标说明</p>
              )}
            </div>
            {workflow ? (
              <>
                <div className="sheet-drawer-section-title">当前工作流</div>
                <div className="sheet-info-block">
                  <div className="sheet-info-row">
                    <span className="sheet-info-label">工作流类型</span>
                    {writable ? (
                      <select
                        className="sheet-select"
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
                    ) : (
                      <span>{workflow.name} · {workflow.viewLabel}</span>
                    )}
                  </div>
                  <p>{workflow.description}</p>
                  <div className="sheet-info-row">
                    <span className="sheet-info-label">推进方式</span>
                    <span>{workflow.advancement.description}</span>
                  </div>
                  <div className="sheet-info-row">
                    <span className="sheet-info-label">单项验收</span>
                    <span>{workflow.acceptance.itemRule}</span>
                  </div>
                  <div className="sheet-info-row">
                    <span className="sheet-info-label">最终完成</span>
                    <span>{workflow.acceptance.finalRule}</span>
                  </div>
                  <div className="sheet-legend">
                    {workflow.stages.map((stage) => (
                      <StagePill key={stage.id} stage={stage} />
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <p className="sheet-muted sheet-info-container-tip">
                这是一个需求容器，本身不绑定工作流类型；拆分子需求时必须为每个子需求选择且只选择一个工作流类型。
              </p>
            )}
          </aside>
        </div>
      ) : null}

      {showAddRoot ? (
        <div className="sheet-modal-backdrop" onClick={() => setShowAddRoot(false)}>
          <div className="sheet-modal" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-modal-head">
              <h3>新建需求</h3>
              <button type="button" className="sheet-icon-btn" onClick={() => setShowAddRoot(false)} aria-label="关闭">
                ✕
              </button>
            </div>
            <form className="sheet-modal-form" onSubmit={(event) => void submitAddRoot(event)}>
              <label className="sheet-form-field">
                <span>需求名称</span>
                <input
                  className="sheet-input"
                  value={newRootName}
                  onChange={(event) => setNewRootName(event.target.value)}
                  placeholder="例如：牌店挑战2.0"
                  autoFocus
                />
              </label>
              <label className="sheet-form-field">
                <span>目标说明（可选）</span>
                <input
                  className="sheet-input"
                  value={newRootGoal}
                  onChange={(event) => setNewRootGoal(event.target.value)}
                  placeholder="这个需求要完成什么"
                />
              </label>
              <label className="sheet-form-field">
                <span>工作流类型（仅作为容器可不绑定）</span>
                <select
                  className="sheet-select"
                  value={newRootWorkflow}
                  onChange={(event) => setNewRootWorkflow(event.target.value)}
                >
                  <option value="">仅作为需求容器</option>
                  {workflowTypes.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name} · {entry.viewLabel}
                    </option>
                  ))}
                </select>
              </label>
              <div className="sheet-modal-actions">
                <button type="submit" className="sheet-primary" disabled={busy || !newRootName.trim()}>
                  创建需求
                </button>
                <button type="button" className="sheet-ghost" onClick={() => setShowAddRoot(false)}>
                  取消
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {showAddSub ? (
        <div className="sheet-modal-backdrop" onClick={() => setShowAddSub(false)}>
          <div className="sheet-modal" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-modal-head">
              <h3>拆分子需求</h3>
              <button type="button" className="sheet-icon-btn" onClick={() => setShowAddSub(false)} aria-label="关闭">
                ✕
              </button>
            </div>
            <p className="sheet-modal-tip">
              每个子需求必须且只能绑定一个工作流类型，决定它点开后的界面样式和完成方式。
            </p>
            <form className="sheet-modal-form" onSubmit={(event) => void submitAddSub(event)}>
              <label className="sheet-form-field">
                <span>子需求名称</span>
                <input
                  className="sheet-input"
                  value={newSubName}
                  onChange={(event) => setNewSubName(event.target.value)}
                  placeholder="例如：新技能开发"
                  autoFocus
                />
              </label>
              <label className="sheet-form-field">
                <span>目标说明（可选）</span>
                <input
                  className="sheet-input"
                  value={newSubGoal}
                  onChange={(event) => setNewSubGoal(event.target.value)}
                  placeholder="这个子需求要完成什么"
                />
              </label>
              <label className="sheet-form-field">
                <span>工作流类型（必选）</span>
                <select
                  className="sheet-select"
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
              <div className="sheet-modal-actions">
                <button
                  type="submit"
                  className="sheet-primary"
                  disabled={busy || !newSubName.trim() || !newSubWorkflow}
                >
                  创建子需求
                </button>
                <button type="button" className="sheet-ghost" onClick={() => setShowAddSub(false)}>
                  取消
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
