import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import {
  buildRequirementBoard,
  buildRequirementTree,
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
import { MarkdownView } from '../components/MarkdownView';
import { SheetFilterChips, SheetSearch, type SheetFilterOption } from '../components/SheetFilters';
import { SheetTable, type SheetColumn } from '../components/SheetTable';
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

function findTreeNode(nodes: readonly RequirementView[], id: string): RequirementView | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findTreeNode(node.children, id);
    if (found) return found;
  }
  return null;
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

interface WorkflowRow {
  item: WorkflowItemView;
  index: number;
}

function ListTableWorkflowView({
  board,
  writable,
  busy,
  meName,
  onCommand,
  onAddRow,
  onSaveDetail,
  subTabs,
  addTaskSignal = 0,
}: {
  board: WorkflowBoard;
  writable: boolean;
  busy: boolean;
  meName: string;
  onCommand: PageProps['onCommand'];
  onAddRow: (input: { name: string; goal: string; detail: string }) => Promise<boolean>;
  onSaveDetail: (itemId: string, detail: string) => Promise<boolean>;
  subTabs?: ReactNode;
  addTaskSignal?: number;
}) {
  const workflow = board.workflow!;
  const [filterStage, setFilterStage] = useState<string>('all');
  const [taskQuery, setTaskQuery] = useState('');
  const [addingRow, setAddingRow] = useState(false);
  const [newRowName, setNewRowName] = useState('');
  const [newRowGoal, setNewRowGoal] = useState('');
  const [qaOpenItemId, setQaOpenItemId] = useState<string | null>(null);
  const [qaResult, setQaResult] = useState<'passed' | 'failed'>('passed');
  const [qaBy, setQaBy] = useState(meName);
  const [qaNote, setQaNote] = useState('');
  const [qaEvidence, setQaEvidence] = useState('');
  const [detailItemId, setDetailItemId] = useState<string | null>(null);
  const [editingDetail, setEditingDetail] = useState(false);
  const [detailDraft, setDetailDraft] = useState('');

  const detailItem = detailItemId ? board.items.find((item) => item.itemId === detailItemId) ?? null : null;
  useEffect(() => {
    if (qaOpenItemId && !board.items.some((item) => item.itemId === qaOpenItemId)) {
      setQaOpenItemId(null);
    }
  }, [board.items, qaOpenItemId]);
  useEffect(() => {
    if (detailItemId && !board.items.some((item) => item.itemId === detailItemId)) {
      setDetailItemId(null);
      setEditingDetail(false);
    }
  }, [board.items, detailItemId]);
  useEffect(() => {
    if (!detailItem) return;
    setDetailDraft(detailItem.detail);
    setEditingDetail(false);
  }, [detailItem?.itemId, detailItem?.detail]);
  useEffect(() => {
    if (addTaskSignal > 0) setAddingRow(true);
  }, [addTaskSignal]);
  useEffect(() => {
    if (!detailItemId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDetailItemId(null);
        setEditingDetail(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [detailItemId]);

  const allRows: WorkflowRow[] = board.items.map((item, index) => ({ item, index }));
  const taskQueryText = taskQuery.trim().toLowerCase();
  const filteredRows = allRows.filter((row) => {
    if (filterStage !== 'all' && row.item.stage !== filterStage) return false;
    if (!taskQueryText) return true;
    return (
      row.item.name.toLowerCase().includes(taskQueryText) ||
      row.item.goal.toLowerCase().includes(taskQueryText) ||
      row.item.detail.toLowerCase().includes(taskQueryText)
    );
  });
  const counts = new Map<string, number>();
  for (const item of board.items) counts.set(item.stage, (counts.get(item.stage) ?? 0) + 1);
  const filterStages = workflow.stages.filter((stage) => (counts.get(stage.id) ?? 0) > 0);
  const taskFilterOptions: SheetFilterOption[] = [
    { value: 'all', label: '全部', count: board.items.length },
    ...filterStages.map((stage) => ({
      value: stage.id,
      label: stage.label,
      count: counts.get(stage.id) ?? 0,
    })),
  ];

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

  const closeDetail = () => {
    setDetailItemId(null);
    setEditingDetail(false);
  };

  const openDetail = (itemId: string) => {
    setDetailItemId(itemId);
    setEditingDetail(false);
  };

  const saveDetail = async () => {
    if (!detailItem) return;
    const ok = await onSaveDetail(detailItem.itemId, detailDraft);
    if (ok) setEditingDetail(false);
  };

  const changeStage = (item: WorkflowItemView, nextStage: string) => {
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

  const openQa = (itemId: string) => {
    if (qaOpenItemId === itemId) {
      setQaOpenItemId(null);
      return;
    }
    setQaOpenItemId(itemId);
    setQaBy(meName);
    setQaResult('passed');
    setQaNote('');
    setQaEvidence('');
  };

  const submitQa = (item: WorkflowItemView) => {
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
    setQaOpenItemId(null);
    setQaNote('');
    setQaEvidence('');
  };

  const blockerText = (item: WorkflowItemView): string | null => {
    if (item.blockedBy.length > 0) return `阻塞于：${item.blockedBy.map((entry) => entry.name).join('、')}`;
    if (item.stage === 'blocked') return item.blockedReason || '—';
    return null;
  };

  const columns: SheetColumn<WorkflowRow>[] = [
    {
      key: 'code',
      title: '编号',
      width: 62,
      cellClassName: 'sheet-cell-code',
      render: (row) => splitTaskName(row.item.name, row.index).code,
    },
    {
      key: 'task',
      title: '任务',
      width: 270,
      render: (row) => {
        const { title } = splitTaskName(row.item.name, row.index);
        const isNext = board.summary.nextItemId === row.item.itemId;
        return (
          <>
            <div className="sheet-task-title">
              {isNext ? <span className="sheet-next-dot" title="下一项">▶</span> : null}
              <span>{title}</span>
            </div>
            {row.item.detail ? (
              <button type="button" className="sheet-detail-link" onClick={() => openDetail(row.item.itemId)}>
                详细描述 · {row.item.detail.length} 字
              </button>
            ) : (
              <button type="button" className="sheet-detail-link muted" onClick={() => openDetail(row.item.itemId)}>
                填写详细描述
              </button>
            )}
          </>
        );
      },
    },
    {
      key: 'effect',
      title: '效果 / 目标',
      cellClassName: 'sheet-cell-effect',
      render: (row) => row.item.goal || <span className="sheet-muted">—</span>,
    },
    {
      key: 'status',
      title: '状态',
      width: 132,
      render: (row) => {
        const item = row.item;
        const currentStage = workflow.stages.find((stage) => stage.id === item.stage) ?? workflow.stages[0]!;
        const selectableStages = workflow.stages.filter(
          (stage) => !stage.acceptanceControlled || stage.id === item.stage,
        );
        return writable && !currentStage.acceptanceControlled ? (
          <select
            className={TONE_SELECT_CLASS[currentStage.tone]}
            value={item.stage}
            onChange={(event) => changeStage(item, event.target.value)}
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
        );
      },
    },
    {
      key: 'blocker',
      title: '阻塞 / 依赖',
      width: 210,
      render: (row) => {
        const text = blockerText(row.item);
        return text ? <span className="sheet-blocker">{text}</span> : <span className="sheet-muted">—</span>;
      },
    },
    {
      key: 'acceptance',
      title: '验收记录',
      width: 210,
      render: (row) => {
        const item = row.item;
        return item.acceptance ? (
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
        );
      },
    },
    {
      key: 'actions',
      title: '操作',
      width: 132,
      cellClassName: 'sheet-cell-actions',
      render: (row) => (
        <>
          <button
            type="button"
            className="sheet-link-btn"
            disabled={!writable}
            onClick={() => openQa(row.item.itemId)}
          >
            记录验收
          </button>
          <button type="button" className="sheet-link-btn" onClick={() => openDetail(row.item.itemId)}>
            查看详情
          </button>
        </>
      ),
    },
  ];

  const insertRow = addingRow ? (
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
  ) : null;

  const renderExpandedRow = (row: WorkflowRow) => {
    if (qaOpenItemId !== row.item.itemId) return null;
    return (
      <div className="sheet-qa-form">
        <div className="sheet-qa-title">记录「{row.item.name}」验收结果</div>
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
          <button type="button" className="sheet-primary small" onClick={() => submitQa(row.item)}>
            提交验收结果
          </button>
          <button type="button" className="sheet-ghost small" onClick={() => setQaOpenItemId(null)}>
            取消
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="sheet-work-area">
      <div className="sheet-toolbar">
        <div className="sheet-toolbar-left">
          {subTabs ? <div className="sheet-toolbar-tabs">{subTabs}</div> : null}
          {subTabs ? <span className="sheet-toolbar-sep" /> : null}
          <SheetFilterChips
            options={taskFilterOptions}
            value={filterStage}
            onChange={setFilterStage}
          />
          <SheetSearch value={taskQuery} onChange={setTaskQuery} placeholder="搜索任务" />
        </div>
        <div className="sheet-toolbar-right">
          {board.summary.nextAction ? (
            <span className="sheet-next-action" title={board.summary.nextAction}>
              下一项：{board.summary.nextAction}
            </span>
          ) : null}
        </div>
      </div>

      <SheetTable<WorkflowRow>
        columns={columns}
        rows={filteredRows}
        rowKey={(row) => row.item.itemId}
        onRowClick={(row) => openDetail(row.item.itemId)}
        rowClassName={(row) =>
          board.summary.nextItemId === row.item.itemId ? 'is-next' : undefined
        }
        renderInsertRow={insertRow}
        renderExpandedRow={renderExpandedRow}
        emptyText={
          filterStage !== 'all' || taskQuery.trim()
            ? '没有符合筛选条件的任务。'
            : '还没有任务，点击右上角「＋ 新建任务」创建第一行。'
        }
      />

      {detailItem ? (
        <div className="sheet-modal-backdrop task-detail-backdrop" onClick={closeDetail}>
          <div
            className="task-detail-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`任务详情：${detailItem.name}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="task-detail-modal-head">
              <div className="task-detail-modal-title">
                <div className="sheet-drawer-kicker">任务详情</div>
                <h3>{detailItem.name}</h3>
                <div className="task-detail-modal-meta">
                  <StagePill
                    stage={workflow.stages.find((stage) => stage.id === detailItem.stage) ?? workflow.stages[0]!}
                  />
                  {detailItem.goal ? <span>{detailItem.goal}</span> : null}
                </div>
              </div>
              <button type="button" className="sheet-icon-btn" onClick={closeDetail} aria-label="关闭详情">
                ✕
              </button>
            </div>
            {detailItem.note ? (
              <div className="sheet-drawer-note">当前备注：{detailItem.note}</div>
            ) : null}
            <div className="task-detail-modal-body">
              <div className="sheet-drawer-section-title">详细描述</div>
              {editingDetail ? (
                <>
                  <textarea
                    className="sheet-detail-textarea task-detail-textarea"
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
                        setDetailDraft(detailItem.detail);
                        setEditingDetail(false);
                      }}
                    >
                      取消
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="task-detail-markdown">
                    <MarkdownView text={detailItem.detail} />
                  </div>
                  <div className="sheet-drawer-actions">
                    <button
                      type="button"
                      className="sheet-primary"
                      disabled={!writable}
                      onClick={() => {
                        setDetailDraft(detailItem.detail);
                        setEditingDetail(true);
                      }}
                    >
                      编辑详细描述
                    </button>
                    <button type="button" className="sheet-ghost" onClick={closeDetail}>
                      关闭
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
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

  const [activeRequirementId, setActiveRequirementId] = useState<string | null>(null);
  const [activeSubRequirementId, setActiveSubRequirementId] = useState<string | null>(null);
  const activeRequirement = activeRequirementId ? state.items[activeRequirementId] ?? null : null;
  const activeTreeNode = activeRequirementId ? findTreeNode(tree, activeRequirementId) : null;

  useEffect(() => {
    setActiveRequirementId(null);
    setActiveSubRequirementId(null);
  }, [selectedVersion?.id]);
  useEffect(() => {
    if (activeRequirementId && !findTreeNode(tree, activeRequirementId)) {
      setActiveRequirementId(null);
      setActiveSubRequirementId(null);
    }
  }, [tree, activeRequirementId]);
  useEffect(() => {
    if (activeSubRequirementId && !state.items[activeSubRequirementId]) {
      setActiveSubRequirementId(null);
    }
  }, [state.items, activeSubRequirementId]);

  const activeSubRequirement = activeSubRequirementId ? state.items[activeSubRequirementId] ?? null : null;
  const activeWorkflow = activeSubRequirement ? getRequirementWorkflowType(activeSubRequirement) : null;
  const board = useMemo(
    () =>
      activeSubRequirement && activeWorkflow
        ? buildRequirementBoard(state, activeSubRequirement.id)
        : null,
    [state, activeSubRequirement, activeWorkflow],
  );

  type RequirementStatusKey =
    | 'no_workflow'
    | 'not_started'
    | 'progress'
    | 'blocked'
    | 'failed'
    | 'done';

  interface RequirementListRow {
    node: RequirementView;
    workflowTypes: WorkflowTypeDef[];
    total: number;
    passed: number;
    failed: number;
    blocked: number;
    percent: number;
    finalReady: boolean;
    statusKey: RequirementStatusKey;
  }

  /** 汇总一个需求节点的进度；includeSelf=false 时忽略节点自身的 workflow（用于大需求）。 */
  const summarizeRequirementNode = (rootNode: RequirementView, includeSelf: boolean): RequirementListRow => {
    const seen = new Set<string>();
    const usedWorkflows: WorkflowTypeDef[] = [];
    let total = 0;
    let passed = 0;
    let failed = 0;
    let blocked = 0;
    const walk = (entry: RequirementView, isRoot: boolean) => {
      if (isRoot && !includeSelf) {
        for (const child of entry.children) walk(child, false);
        return;
      }
      if (entry.workflowType) {
        const item = state.items[entry.id];
        const workflowType = item ? getRequirementWorkflowType(item) : null;
        if (item && workflowType) {
          if (!seen.has(workflowType.id)) {
            seen.add(workflowType.id);
            usedWorkflows.push(workflowType);
          }
          const childBoard = buildRequirementBoard(state, entry.id);
          total += childBoard.summary.total;
          passed += childBoard.summary.passed;
          failed += childBoard.summary.failed;
          blocked += childBoard.summary.blocked;
        }
        return;
      }
      for (const child of entry.children) walk(child, false);
    };
    walk(rootNode, true);
    const finalReady = total > 0 && passed === total;
    const statusKey: RequirementStatusKey =
      usedWorkflows.length === 0
        ? 'no_workflow'
        : total === 0
          ? 'not_started'
          : finalReady
            ? 'done'
            : blocked > 0
              ? 'blocked'
              : failed > 0
                ? 'failed'
                : 'progress';
    return {
      node: rootNode,
      workflowTypes: usedWorkflows,
      total,
      passed,
      failed,
      blocked,
      percent: total === 0 ? 0 : Math.round((passed / total) * 100),
      finalReady,
      statusKey,
    };
  };

  const requirementRows = useMemo(
    () => tree.map((node) => summarizeRequirementNode(node, false)),
    [state, tree],
  );
  const subRequirementRows = useMemo(
    () =>
      activeTreeNode
        ? activeTreeNode.children.map((child) => summarizeRequirementNode(child, true))
        : [],
    [state, activeTreeNode],
  );
  const activeRequirementSummary = activeRequirementId
    ? requirementRows.find((row) => row.node.id === activeRequirementId) ?? null
    : null;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listStatusFilter, setListStatusFilter] = useState('all');
  const [listQuery, setListQuery] = useState('');
  const [subStatusFilter, setSubStatusFilter] = useState('all');
  const [subQuery, setSubQuery] = useState('');
  const [addTaskSignal, setAddTaskSignal] = useState(0);
  const [showInfo, setShowInfo] = useState(false);
  const [showAddRoot, setShowAddRoot] = useState(false);
  const [showAddSub, setShowAddSub] = useState(false);
  const [newRootName, setNewRootName] = useState('');
  const [newRootGoal, setNewRootGoal] = useState('');
  const [newSubName, setNewSubName] = useState('');
  const [newSubGoal, setNewSubGoal] = useState('');
  const [newSubWorkflow, setNewSubWorkflow] = useState(workflowTypes[0]?.id ?? '');
  const [editingTarget, setEditingTarget] = useState<{
    nodeId: string;
    kind: 'requirement' | 'subrequirement';
  } | null>(null);
  const [editName, setEditName] = useState('');
  const [editGoal, setEditGoal] = useState('');
  const [editWorkflowType, setEditWorkflowType] = useState('');

  const statusLabelMap: Record<RequirementStatusKey, string> = {
    no_workflow: '未配置工作流',
    not_started: '未开始',
    progress: '推进中',
    blocked: '阻塞',
    failed: '不通过',
    done: '全部通过',
  };
  const statusOrder: RequirementStatusKey[] = [
    'progress',
    'blocked',
    'failed',
    'done',
    'not_started',
    'no_workflow',
  ];

  const makeFilterOptions = (rows: RequirementListRow[]): SheetFilterOption[] => {
    const counts = new Map<RequirementStatusKey, number>();
    for (const row of rows) counts.set(row.statusKey, (counts.get(row.statusKey) ?? 0) + 1);
    return [
      { value: 'all', label: '全部', count: rows.length },
      ...statusOrder
        .filter((key) => (counts.get(key) ?? 0) > 0)
        .map((key) => ({ value: key, label: statusLabelMap[key], count: counts.get(key) ?? 0 })),
    ];
  };
  const listFilterOptions = makeFilterOptions(requirementRows);
  const subFilterOptions = makeFilterOptions(subRequirementRows);

  const listQueryText = listQuery.trim().toLowerCase();
  const filteredRequirementRows = requirementRows.filter((row) => {
    if (listStatusFilter !== 'all' && row.statusKey !== listStatusFilter) return false;
    if (!listQueryText) return true;
    return (
      row.node.name.toLowerCase().includes(listQueryText) ||
      row.node.goal.toLowerCase().includes(listQueryText)
    );
  });
  const subQueryText = subQuery.trim().toLowerCase();
  const filteredSubRequirementRows = subRequirementRows.filter((row) => {
    if (subStatusFilter !== 'all' && row.statusKey !== subStatusFilter) return false;
    if (!subQueryText) return true;
    return (
      row.node.name.toLowerCase().includes(subQueryText) ||
      row.node.goal.toLowerCase().includes(subQueryText)
    );
  });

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

  const enterRequirement = (requirementId: string) => {
    setShowInfo(false);
    setActiveSubRequirementId(null);
    setActiveRequirementId(requirementId);
    setSubStatusFilter('all');
    setSubQuery('');
  };

  const enterSubRequirement = (subRequirementId: string) => {
    setShowInfo(false);
    setActiveSubRequirementId(subRequirementId);
  };

  const backToList = () => {
    setShowInfo(false);
    setActiveRequirementId(null);
    setActiveSubRequirementId(null);
  };

  const backToSubRequirements = () => {
    setShowInfo(false);
    setActiveSubRequirementId(null);
  };

  const openAddSub = () => {
    setNewSubWorkflow(workflowTypes[0]?.id ?? '');
    setShowAddSub(true);
  };

  const openEditRequirement = (nodeId: string, kind: 'requirement' | 'subrequirement') => {
    const item = state.items[nodeId];
    if (!item) return;
    setError(null);
    setEditingTarget({ nodeId, kind });
    setEditName(item.name);
    setEditGoal(item.goal);
    setEditWorkflowType(
      kind === 'subrequirement'
        ? getRequirementWorkflowTypeId(item) ?? workflowTypes[0]?.id ?? ''
        : '',
    );
  };

  const submitEditRequirement = async (event: FormEvent) => {
    event.preventDefault();
    if (!editingTarget) return;
    const item = state.items[editingTarget.nodeId];
    if (!item) return;
    const name = editName.trim();
    if (!name) return;
    const ok = await run(async () => {
      await api.sendCommand(state.project.id, {
        type: 'update_node',
        nodeId: item.id,
        patch: { name, goal: editGoal.trim() },
      });
      if (editingTarget.kind === 'subrequirement') {
        const nextWorkflowType = editWorkflowType.trim();
        if (nextWorkflowType && nextWorkflowType !== getRequirementWorkflowTypeId(item)) {
          await api.sendCommand(state.project.id, {
            type: 'set_requirement_workflow',
            nodeId: item.id,
            workflowType: nextWorkflowType,
          });
        }
      }
    });
    if (ok) setEditingTarget(null);
  };

  const submitAddRoot = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedVersion) return;
    const name = newRootName.trim();
    if (!name) return;
    const ok = await run(async () => {
      await onCreateNode({
        type: 'requirement',
        name,
        parentId: selectedVersion.id,
        ...(newRootGoal.trim() ? { goal: newRootGoal.trim() } : {}),
      });
    });
    if (ok) {
      setNewRootName('');
      setNewRootGoal('');
      setShowAddRoot(false);
    }
  };

  const submitAddSub = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeRequirement) return;
    const name = newSubName.trim();
    if (!name) return;
    if (!newSubWorkflow) {
      setError('子需求必须绑定一个工作流类型');
      return;
    }
    const ok = await run(async () => {
      await onCreateNode({
        type: 'requirement',
        name,
        parentId: activeRequirement.id,
        ...(newSubGoal.trim() ? { goal: newSubGoal.trim() } : {}),
        workflowType: newSubWorkflow,
      });
    });
    if (ok) {
      setNewSubName('');
      setNewSubGoal('');
      setShowAddSub(false);
    }
  };

  const changeWorkflowType = (next: string) => {
    if (!activeSubRequirement || !next) return;
    void run(async () => {
      await api.sendCommand(state.project.id, {
        type: 'set_requirement_workflow',
        nodeId: activeSubRequirement.id,
        workflowType: next,
      });
    });
  };

  const addRow = async (input: { name: string; goal: string; detail: string }): Promise<boolean> => {
    if (!activeSubRequirement) return false;
    return run(async () => {
      const id = await onCreateNode({
        type: 'skill',
        name: input.name,
        parentId: activeSubRequirement.id,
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

  const makeSummaryColumns = (
    firstTitle: string,
    actionLabel: string,
    onOpen: (nodeId: string) => void,
    onEdit: (nodeId: string) => void,
    includeVersion: boolean,
  ): SheetColumn<RequirementListRow>[] => {
    const columns: SheetColumn<RequirementListRow>[] = [
    {
      key: 'name',
      title: firstTitle,
      width: 260,
      render: (row) => (
        <>
          <div className="sheet-task-title">
            <span>{row.node.name}</span>
          </div>
          <div className="sheet-muted small">
            {row.node.children.length > 0
              ? `${row.node.children.length} 个子需求`
              : row.workflowTypes.length > 0
                ? '已绑定工作流'
                : '暂无子需求'}
          </div>
        </>
      ),
    },
    ...(includeVersion
      ? [
          {
            key: 'version',
            title: '所属版本',
            width: 160,
            render: () => <span>{selectedVersion?.name ?? '—'}</span>,
          },
        ]
      : []),
    {
      key: 'goal',
      title: '目标 / 说明',
      cellClassName: 'sheet-cell-effect',
      render: (row) =>
        row.node.goal ? plainGoalSummary(row.node.goal) : <span className="sheet-muted">—</span>,
    },
    {
      key: 'workflow',
      title: '工作流类型',
      width: 220,
      render: (row) =>
        row.workflowTypes.length > 0 ? (
          <div className="sheet-pill-row">
            {row.workflowTypes.map((workflow) => (
              <span key={workflow.id} className="workflow-pill workflow-pill-active">
                {workflow.name} · {workflow.viewLabel}
              </span>
            ))}
          </div>
        ) : (
          <span className="sheet-muted">—</span>
        ),
    },
    {
      key: 'progress',
      title: '进度',
      width: 190,
      render: (row) =>
        row.total > 0 ? (
          <div className="requirement-list-progress">
            <div className="sheet-progress-bar">
              <span style={{ width: `${row.percent}%` }} />
            </div>
            <span>
              {row.passed}/{row.total}（{row.percent}%）
            </span>
          </div>
        ) : (
          <span className="sheet-muted">—</span>
        ),
    },
    {
      key: 'status',
      title: '当前状态',
      width: 140,
      render: (row) => {
        if (row.statusKey === 'no_workflow' || row.statusKey === 'not_started') {
          return <span className="workflow-pill workflow-pill-neutral">{statusLabelMap[row.statusKey]}</span>;
        }
        if (row.statusKey === 'done') {
          return <span className="workflow-pill workflow-pill-success">{statusLabelMap.done}</span>;
        }
        if (row.statusKey === 'blocked') {
          return <span className="workflow-pill workflow-pill-danger">阻塞 {row.blocked}</span>;
        }
        if (row.statusKey === 'failed') {
          return <span className="workflow-pill workflow-pill-danger">不通过 {row.failed}</span>;
        }
        return <span className="workflow-pill workflow-pill-warning">{statusLabelMap.progress}</span>;
      },
    },
    {
      key: 'actions',
      title: '操作',
      width: 120,
      cellClassName: 'sheet-cell-actions',
      render: (row) => (
        <>
          <button type="button" className="sheet-link-btn" onClick={() => onOpen(row.node.id)}>
            {actionLabel}
          </button>
          <button type="button" className="sheet-link-btn" onClick={() => onEdit(row.node.id)}>
            编辑
          </button>
        </>
      ),
    },
    ];
    return columns;
  };

  const requirementColumns = makeSummaryColumns(
    '需求',
    '查看子需求',
    enterRequirement,
    (nodeId) => openEditRequirement(nodeId, 'requirement'),
    true,
  );
  const subRequirementColumns = makeSummaryColumns(
    '子需求',
    '查看任务',
    enterSubRequirement,
    (nodeId) => openEditRequirement(nodeId, 'subrequirement'),
    false,
  );

  const versionPicker =
    versions.length > 0 ? (
      <label className="sheet-version-picker">
        <span className="sheet-version-label">版本</span>
        <select value={selectedVersion?.id ?? ''} onChange={(event) => setVersionId(event.target.value)}>
          {versions.map((version) => (
            <option key={version.id} value={version.id}>
              {version.name}
            </option>
          ))}
        </select>
      </label>
    ) : null;

  const progressBlock = (summary: RequirementListRow | null) =>
    summary && summary.total > 0 ? (
      <div className="sheet-progress">
        <span className="sheet-progress-text">
          已完成 {summary.passed}/{summary.total}
        </span>
        <div className="sheet-progress-bar">
          <span style={{ width: `${summary.percent}%` }} />
        </div>
        <b>{summary.percent}%</b>
      </div>
    ) : null;

  return (
    <div className="sheet-page">
      <div className="sheet-topbars">
        {!activeRequirement ? (
          <div className="sheet-titlebar">
            <div className="sheet-title-left">
              <span className="sheet-page-heading">需求</span>
              <span className="sheet-muted small">{tree.length} 个需求</span>
            </div>
            <div className="sheet-title-right">
              {writable ? (
                <button
                  type="button"
                  className="sheet-primary"
                  disabled={!selectedVersion || busy}
                  onClick={() => setShowAddRoot(true)}
                >
                  ＋ 新建需求
                </button>
              ) : null}
            </div>
          </div>
        ) : !activeSubRequirement ? (
          <div className="sheet-titlebar">
            <div className="sheet-title-left">
              <button type="button" className="sheet-back-link" onClick={backToList}>
                ← 需求列表
              </button>
              <span className="sheet-title-sep" />
              <span className="sheet-detail-title">{activeRequirement.name}</span>
              {selectedVersion ? (
                <span className="sheet-version-badge">版本：{selectedVersion.name}</span>
              ) : null}
            </div>
            <div className="sheet-title-right">
              {progressBlock(activeRequirementSummary)}
              {writable ? (
                <button
                  type="button"
                  className="sheet-header-btn"
                  disabled={busy}
                  onClick={() => openEditRequirement(activeRequirement.id, 'requirement')}
                >
                  编辑
                </button>
              ) : null}
              <button type="button" className="sheet-header-btn" onClick={() => setShowInfo(true)}>
                需求说明
              </button>
              {writable ? (
                <button type="button" className="sheet-primary" disabled={busy} onClick={openAddSub}>
                  ＋ 新建子需求
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="sheet-titlebar">
            <div className="sheet-title-left">
              <button type="button" className="sheet-back-link" onClick={backToSubRequirements}>
                ← 子需求列表
              </button>
              <span className="sheet-title-sep" />
              <span className="sheet-detail-title">{activeSubRequirement.name}</span>
              {activeWorkflow ? (
                <span className="workflow-pill workflow-pill-active sheet-workflow-pill">
                  {activeWorkflow.name} · {activeWorkflow.viewLabel}
                </span>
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
              ) : null}
              {writable ? (
                <button
                  type="button"
                  className="sheet-header-btn"
                  disabled={busy}
                  onClick={() => openEditRequirement(activeSubRequirement.id, 'subrequirement')}
                >
                  编辑
                </button>
              ) : null}
              <button type="button" className="sheet-header-btn" onClick={() => setShowInfo(true)}>
                需求说明
              </button>
              {writable && board?.workflow ? (
                <button
                  type="button"
                  className="sheet-primary"
                  disabled={busy}
                  onClick={() => setAddTaskSignal((value) => value + 1)}
                >
                  ＋ 新建任务
                </button>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {error ? <div className="sheet-notice notice notice-error">{error}</div> : null}

      {!selectedVersion ? (
        <div className="sheet-empty-page">当前项目还没有版本，先在「版本」页创建版本。</div>
      ) : !activeRequirement ? (
        <div className="sheet-work-area">
          <div className="sheet-toolbar">
            <div className="sheet-toolbar-left">
              {versionPicker}
              <span className="sheet-toolbar-sep" />
              <SheetFilterChips
                options={listFilterOptions}
                value={listStatusFilter}
                onChange={setListStatusFilter}
              />
            </div>
            <div className="sheet-toolbar-right">
              <SheetSearch value={listQuery} onChange={setListQuery} placeholder="搜索需求" />
            </div>
          </div>
          <SheetTable<RequirementListRow>
            columns={requirementColumns}
            rows={filteredRequirementRows}
            rowKey={(row) => row.node.id}
            onRowClick={(row) => enterRequirement(row.node.id)}
            tableClassName="requirement-list-table"
            emptyText={
              listStatusFilter !== 'all' || listQuery.trim()
                ? '没有符合筛选条件的需求。'
                : '当前版本还没有需求，点击右上角「＋ 新建需求」创建，例如「牌店挑战2.0」。'
            }
          />
        </div>
      ) : !activeSubRequirement ? (
        <div className="sheet-work-area">
          <div className="sheet-toolbar">
            <div className="sheet-toolbar-left">
              <SheetFilterChips
                options={subFilterOptions}
                value={subStatusFilter}
                onChange={setSubStatusFilter}
              />
            </div>
            <div className="sheet-toolbar-right">
              <SheetSearch value={subQuery} onChange={setSubQuery} placeholder="搜索子需求" />
            </div>
          </div>
          <SheetTable<RequirementListRow>
            columns={subRequirementColumns}
            rows={filteredSubRequirementRows}
            rowKey={(row) => row.node.id}
            onRowClick={(row) => enterSubRequirement(row.node.id)}
            tableClassName="requirement-list-table"
            emptyText={
              subStatusFilter !== 'all' || subQuery.trim()
                ? '没有符合筛选条件的子需求。'
                : '这个大需求下还没有子需求，点击右上角「＋ 新建子需求」创建并绑定工作流类型。'
            }
          />
        </div>
      ) : board && activeWorkflow ? (
        <ListTableWorkflowView
          board={board}
          writable={writable}
          busy={busy}
          meName={me.name}
          onCommand={onCommand}
          onAddRow={addRow}
          onSaveDetail={saveDetail}
          addTaskSignal={addTaskSignal}
        />
      ) : (
        <div className="sheet-work-area">
          <div className="sheet-empty-page">该子需求尚未绑定工作流类型，请在需求说明中重新选择工作流类型。</div>
        </div>
      )}

      {showInfo && activeRequirement ? (
        <div className="sheet-drawer-backdrop" onClick={() => setShowInfo(false)}>
          <aside className="sheet-drawer" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-drawer-head">
              <div>
                <div className="sheet-drawer-kicker">需求说明与流程</div>
                <h3>{activeRequirement.name}</h3>
                {activeSubRequirement ? (
                  <div className="sheet-muted small">当前子需求：{activeSubRequirement.name}</div>
                ) : null}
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
            {activeSubRequirement ? (
              <>
                <div className="sheet-drawer-section-title">子需求目标 / 说明</div>
                <div className="sheet-drawer-body">
                  {activeSubRequirement.goal ? (
                    <MarkdownView text={activeSubRequirement.goal} />
                  ) : (
                    <p className="sheet-muted">暂无目标说明</p>
                  )}
                </div>
                {activeWorkflow ? (
                  <>
                    <div className="sheet-drawer-section-title">当前工作流</div>
                    <div className="sheet-info-block">
                      <div className="sheet-info-row">
                        <span className="sheet-info-label">工作流类型</span>
                        {writable ? (
                          <select
                            className="sheet-select"
                            value={getRequirementWorkflowTypeId(activeSubRequirement) ?? ''}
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
                          <span>
                            {activeWorkflow.name} · {activeWorkflow.viewLabel}
                          </span>
                        )}
                      </div>
                      <p>{activeWorkflow.description}</p>
                      <div className="sheet-info-row">
                        <span className="sheet-info-label">推进方式</span>
                        <span>{activeWorkflow.advancement.description}</span>
                      </div>
                      <div className="sheet-info-row">
                        <span className="sheet-info-label">单项验收</span>
                        <span>{activeWorkflow.acceptance.itemRule}</span>
                      </div>
                      <div className="sheet-info-row">
                        <span className="sheet-info-label">最终完成</span>
                        <span>{activeWorkflow.acceptance.finalRule}</span>
                      </div>
                      <div className="sheet-legend">
                        {activeWorkflow.stages.map((stage) => (
                          <StagePill key={stage.id} stage={stage} />
                        ))}
                      </div>
                    </div>
                  </>
                ) : null}
              </>
            ) : (
              <>
                <div className="sheet-drawer-section-title">大需求目标 / 说明</div>
                <div className="sheet-drawer-body">
                  {activeRequirement.goal ? (
                    <MarkdownView text={activeRequirement.goal} />
                  ) : (
                    <p className="sheet-muted">暂无目标说明</p>
                  )}
                </div>
                <p className="sheet-muted sheet-info-container-tip">
                  大需求本身不绑定工作流，只负责组织子需求；每个子需求必须绑定一个工作流类型。
                </p>
              </>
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
            <p className="sheet-modal-tip">大需求本身不绑定工作流，创建后再拆分为绑定工作流的子需求。</p>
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

      {editingTarget ? (
        <div className="sheet-modal-backdrop" onClick={() => setEditingTarget(null)}>
          <div className="sheet-modal" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-modal-head">
              <h3>{editingTarget.kind === 'requirement' ? '编辑大需求' : '编辑子需求'}</h3>
              <button
                type="button"
                className="sheet-icon-btn"
                onClick={() => setEditingTarget(null)}
                aria-label="关闭"
              >
                ✕
              </button>
            </div>
            <form className="sheet-modal-form" onSubmit={(event) => void submitEditRequirement(event)}>
              <label className="sheet-form-field">
                <span>名称</span>
                <input
                  className="sheet-input"
                  value={editName}
                  onChange={(event) => setEditName(event.target.value)}
                  autoFocus
                />
              </label>
              <label className="sheet-form-field">
                <span>目标说明</span>
                <textarea
                  className="sheet-textarea"
                  rows={5}
                  value={editGoal}
                  onChange={(event) => setEditGoal(event.target.value)}
                  placeholder="这个需求要完成什么"
                />
              </label>
              {editingTarget.kind === 'subrequirement' ? (
                <label className="sheet-form-field">
                  <span>工作流类型（必选）</span>
                  <select
                    className="sheet-select"
                    value={editWorkflowType}
                    onChange={(event) => setEditWorkflowType(event.target.value)}
                  >
                    {workflowTypes.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name} · {entry.viewLabel}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <div className="sheet-modal-actions">
                <button type="submit" className="sheet-primary" disabled={busy || !editName.trim()}>
                  保存
                </button>
                <button type="button" className="sheet-ghost" onClick={() => setEditingTarget(null)}>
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
              <h3>新建子需求</h3>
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
