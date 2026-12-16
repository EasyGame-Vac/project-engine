import { useState } from 'react';
import type { NodeStatus, ItemReadModel } from '@project-engine/core';
import { DataTable, type Column } from '../components/DataTable';
import { FilterChips, FilterToolbar } from '../components/FilterControls';
import { NodeDialog } from '../components/NodeDialog';
import { PageHeader } from '../components/PageHeader';
import { Person, StatusPill, Tag } from '../components/Pills';
import { usePageFilters } from '../hooks/usePageFilters';
import { formatDateTime } from '../lib/format';
import { canWrite, matches, nodeOptions, type PageProps } from './shared';

const STATUS_OPTIONS = [
  { value: 'not_started', label: '新' },
  { value: 'in_progress', label: '接受/处理' },
  { value: 'review', label: '待验证' },
  { value: 'paused', label: '挂起' },
  { value: 'completed', label: '已关闭' },
];

export function DefectsPage({
  workspace,
  me,
  members,
  query,
  onQuery,
  onOpen,
  onCreateNode,
}: PageProps) {
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const filters = usePageFilters({
    scope: 'defects',
    projectId: workspace.service.state.project.id,
    userId: me.id,
    defaults: { statuses: [] as string[] },
    options: { statuses: STATUS_OPTIONS.map((option) => option.value) },
  });
  const selected = filters.filters.statuses;
  const setSelected = (values: string[]) => filters.setFilter('statuses', values);

  const root = workspace.service.itemTree();
  // 没有缺陷库时不能拿项目根当成缺陷列表，否则所有事项都会被当成缺陷展示。
  const defectGroup = Object.values(workspace.service.state.items).find(
    (node) => node.type === 'defect_group' && node.deletedAt === null,
  );
  const group = defectGroup ? workspace.service.subtree(defectGroup.id) : null;
  const nodes = group?.children ?? [];
  const version = workspace.service.state.versions[workspace.ids.version]
    ? workspace.service.versionReadModel(workspace.ids.version)
    : null;
  const requirements = nodeOptions(root, (node) => node.type === 'requirement' || node.type === 'task');
  const defects: ItemReadModel[] = [];
  const collectDefects = (node: ItemReadModel) => {
    if (node.type === 'defect') defects.push(node);
    node.children.forEach(collectDefects);
  };
  collectDefects(root);
  const maxBugNumber = defects.reduce((max, node) => {
    const match = /BUG-(\d+)/.exec(String(node.metadata['bugId'] ?? ''));
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  const bugId = `BUG-${String(maxBugNumber + 1).padStart(3, '0')}`;

  const searched = nodes
    .filter((node) => matches(query, node.name, String(node.metadata['bugId'] ?? ''), String(node.metadata['priority'] ?? '')))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const statusCounts = new Map<string, number>();
  for (const node of searched) statusCounts.set(node.status, (statusCounts.get(node.status) ?? 0) + 1);
  const rows = searched.filter((node) => selected.length === 0 || selected.includes(node.status));

  const columns: Column<ItemReadModel>[] = [
    {
      key: 'bugId',
      title: '缺陷编号',
      width: '136px',
      render: (node) => (
        <span className="bug-cell">
          <span className="bug-dot" />
          <span className="mono">{String(node.metadata['bugId'] ?? node.id)}</span>
        </span>
      ),
    },
    {
      key: 'title',
      title: '标题 / 关联需求',
      width: '330px',
      render: (node) => (
        <div className="title-cell">
          <span className="title-text">{node.name}</span>
          <span className="title-sub">
            {String(node.metadata['requirement'] ?? '未关联需求')}
            <span className="title-sep">·</span>
            证据 {node.evidence.length}
          </span>
        </div>
      ),
    },
    {
      key: 'status',
      title: '状态',
      width: '100px',
      render: (node) => <StatusPill status={node.status as NodeStatus} defect />,
    },
    {
      key: 'feedback',
      title: '研发反馈',
      width: '86px',
      render: (node) => <span className="muted">{String(node.metadata['feedback'] ?? '—')}</span>,
    },
    {
      key: 'severity',
      title: '严重度',
      width: '82px',
      render: (node) => {
        const severity = String(node.metadata['severity'] ?? '一般');
        return <Tag tone={severity === '严重' ? 'danger' : 'neutral'}>{severity}</Tag>;
      },
    },
    {
      key: 'priority',
      title: '优先级',
      width: '72px',
      render: (node) => (
        <span className={node.metadata['priority'] === 'P0' ? 'text-danger mono' : 'mono'}>
          {String(node.metadata['priority'] ?? '—')}
        </span>
      ),
    },
    {
      key: 'version',
      title: '开发版本',
      width: '86px',
      render: (node) => <span className="tag tag-neutral">{String(node.metadata['version'] ?? '—')}</span>,
    },
    {
      key: 'branch',
      title: '问题分支',
      width: '104px',
      render: (node) => <span className="mono muted">{String(node.metadata['branch'] ?? '—')}</span>,
    },
    {
      key: 'owner',
      title: '责任人',
      width: '104px',
      render: (node) => <Person id={node.owner} />,
    },
    {
      key: 'developer',
      title: '研发人员',
      width: '104px',
      render: (node) => <Person id={String(node.metadata['developer'] ?? '')} />,
    },
    {
      key: 'tester',
      title: '测试人员',
      width: '104px',
      render: (node) => <Person id={String(node.metadata['tester'] ?? '')} />,
    },
    {
      key: 'creator',
      title: '创建人',
      width: '104px',
      render: (node) => <Person id={String(node.metadata['creator'] ?? '')} />,
    },
    {
      key: 'createdAt',
      title: '创建时间',
      width: '128px',
      render: (node) => <span className="mono muted">{formatDateTime(node.createdAt)}</span>,
    },
  ];

  const submit = (values: Record<string, string>) => {
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        let groupId = defectGroup?.id;
        if (!groupId) {
          groupId = await onCreateNode({
            type: 'defect_group',
            name: '缺陷库',
            parentId: workspace.service.rootId,
            goal: '测试发现的缺陷统一挂在这里',
          });
        }
        await onCreateNode({
          type: 'defect',
          name: values['title']?.trim() ?? '',
          parentId: groupId,
          goal: values['description']?.trim(),
          owner: values['owner']?.trim() || undefined,
          due: values['due']?.trim() || undefined,
          status: 'not_started',
          metadata: {
            bugId,
            severity: values['severity']?.trim() || '一般',
            priority: values['priority']?.trim() || 'P2',
            requirement: values['requirement']?.trim() || '未关联需求',
            developer: values['developer']?.trim() || '',
            tester: values['tester']?.trim() || me.id,
            creator: me.id,
            version: version?.name ?? '',
            branch: values['branch']?.trim() || '',
          },
        });
        setCreating(false);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setBusy(false);
      }
    })();
  };

  const memberFields = (key: string, label: string) =>
    members.length > 0
      ? [
          {
            key,
            label,
            type: 'select' as const,
            options: members.map((user) => ({
              value: user.id,
              label: `${user.displayName}（${user.role}）`,
            })),
          },
        ]
      : [{ key, label: `${label} id`, placeholder: '可留空' }];

  return (
    <>
      <PageHeader
        page="defects"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索 BUG、标题或编号"
        actions={
          canWrite(me.role) ? (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setError(null);
                setCreating(true);
              }}
            >
              新建缺陷
            </button>
          ) : (
            <Tag tone="neutral">只读</Tag>
          )
        }
        note={`下一个编号 ${bugId}`}
      />
      <FilterToolbar
        variant="flush"
        active={selected.length > 0 || query.trim().length > 0}
        onReset={() => {
          filters.resetFilters();
          onQuery('');
        }}
      >
        <FilterChips
          multiple
          values={selected}
          onChange={setSelected}
          allLabel="全部"
          options={STATUS_OPTIONS.map((option) => ({
            ...option,
            count: statusCounts.get(option.value) ?? 0,
          }))}
          ariaLabel="缺陷状态筛选"
        />
        <span className="filter-hint-text">当前条件下共 {rows.length} 条，点击记录查看详情</span>
      </FilterToolbar>
      <div className="page-body">
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          onRowClick={(row) => onOpen(row.id)}
          dense
        />
        {rows.length === 0 ? (
          <p className="muted small">还没有缺陷。新建缺陷时会自动创建「缺陷库」分组。</p>
        ) : null}
      </div>

      {creating ? (
        <NodeDialog
          title={`新建缺陷 · ${bugId}`}
          description="缺陷进入「缺陷库」，关闭前会一直计入质量门禁。"
          fields={[
            { key: 'title', label: '缺陷标题', required: true, placeholder: '一句话描述现象' },
            { key: 'description', label: '复现步骤 / 期望结果', type: 'textarea' },
            {
              key: 'severity',
              label: '严重度',
              type: 'select',
              initial: '一般',
              options: [
                { value: '严重', label: '严重' },
                { value: '一般', label: '一般' },
                { value: '建议', label: '建议' },
              ],
            },
            {
              key: 'priority',
              label: '优先级',
              type: 'select',
              initial: 'P2',
              options: [
                { value: 'P0', label: 'P0' },
                { value: 'P1', label: 'P1' },
                { value: 'P2', label: 'P2' },
                { value: 'P3', label: 'P3' },
              ],
            },
            ...(requirements.length > 0
              ? [
                  {
                    key: 'requirement',
                    label: '关联需求',
                    type: 'select' as const,
                    options: requirements.map((option) => ({ value: option.label, label: option.label })),
                  },
                ]
              : [{ key: 'requirement', label: '关联需求', placeholder: '可留空' }]),
            ...memberFields('owner', '责任人'),
            ...memberFields('developer', '研发人员'),
            ...memberFields('tester', '测试人员'),
            { key: 'branch', label: '问题分支', placeholder: '如 fix/skill-ult' },
            { key: 'due', label: '计划修复', type: 'date' },
          ]}
          submitLabel="创建缺陷"
          busy={busy}
          error={error}
          onSubmit={submit}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </>
  );
}
