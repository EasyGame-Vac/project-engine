import { useMemo, useState } from 'react';
import {
  evaluateVersion,
  findExpectation,
  isItemActive,
  nextAdvances,
  listGoals,
  listProgressRecords,
  type ItemRecord,
  type SystemRecord,
  type ProgressKind,
} from '@project-engine/core';
import { PageHeader } from '../components/PageHeader';
import { Tag } from '../components/Pills';
import { canWrite, entityName, matches, type PageProps } from './shared';
import { createGoalProgressResolver } from '../lib/goal-progress';

function SystemActiveForm({
  items,
  systems,
  onCommand,
}: {
  items: ItemRecord[];
  systems: SystemRecord[];
  onCommand: PageProps['onCommand'];
}) {
  const [itemId, setItemId] = useState('');
  const [systemId, setSystemId] = useState('');
  const [value, setValue] = useState<'on' | 'off' | 'clear'>('on');
  return (
    <div className="evo-form">
      <div className="form-row">
        <label>事项
          <select value={itemId} onChange={(event) => setItemId(event.target.value)}>
            <option value="">选择事项</option>
            {items.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
          </select>
        </label>
        <label>系统
          <select value={systemId} onChange={(event) => setSystemId(event.target.value)}>
            <option value="">选择系统</option>
            {systems.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
          </select>
        </label>
        <label>活跃
          <select value={value} onChange={(event) => setValue(event.target.value as 'on' | 'off' | 'clear')}>
            <option value="on">活跃</option>
            <option value="off">不活跃</option>
            <option value="clear">清除覆盖</option>
          </select>
        </label>
        <button
          type="button"
          disabled={!itemId || !systemId}
          onClick={() => onCommand({
            type: 'set_item_active_in_system',
            nodeId: itemId,
            systemId,
            active: value === 'clear' ? null : value === 'on',
          })}
        >
          设置系统内活跃
        </button>
      </div>
    </div>
  );
}

/** 演化式项目管理：目标 / 活跃 / 结构化推进记录 / 版本预期。 */
export function EvolutionPage(props: PageProps) {
  const { workspace, me, query, onQuery, onCommand, followedGoalIds, onToggleGoalFollow } = props;
  const state = workspace.service.state;
  const goals = useMemo(() => listGoals(state), [state]);
  const records = useMemo(() => listProgressRecords(state), [state]);
  const nodes = useMemo(
    () => Object.values(state.items).filter((node) => node.deletedAt === null),
    [state],
  );
  const versions = useMemo(
    () => Object.values(state.versions).filter((version) => version.deletedAt === null && version.status !== 'cancelled'),
    [state],
  );
  const systems = useMemo(
    () => Object.values(state.systems).filter((system) => system.deletedAt === null && system.status !== 'cancelled'),
    [state],
  );
  const items = useMemo(
    () => nodes.filter((node) => node.id !== state.project.rootId && node.type !== 'goal' && node.type !== 'version' && node.type !== 'system'),
    [nodes, state.project.rootId],
  );

  const [tab, setTab] = useState<'advice' | 'goals' | 'active' | 'records' | 'expectation'>('advice');
  const writable = canWrite(me.role);
  const [goalName, setGoalName] = useState('');
  const [goalContent, setGoalContent] = useState('');
  const [goalScope, setGoalScope] = useState<'version' | 'longterm'>('longterm');
  const [goalVersion, setGoalVersion] = useState('');
  const [goalParent, setGoalParent] = useState('');
  const [goalSystem, setGoalSystem] = useState('');
  const [goalKind, setGoalKind] = useState<'implementation' | 'exploration'>('implementation');
  const [directionText, setDirectionText] = useState('');
  const [directionReason, setDirectionReason] = useState('');
  const [versionId, setVersionId] = useState(versions[0]?.id ?? '');
  const [expectation, setExpectation] = useState('');
  const [expectReason, setExpectReason] = useState('');
  const [recordNode, setRecordNode] = useState('');
  const [recordText, setRecordText] = useState('');
  const [recordKind, setRecordKind] = useState<ProgressKind>('implementation');
  const [recordCognition, setRecordCognition] = useState('');
  const [recordDecision, setRecordDecision] = useState('');

  const filteredGoals = goals.filter((goal) => matches(query, goal.name, goal.content, goal.id));
  const resolveGoalProgress = useMemo(() => createGoalProgressResolver(state), [state]);
  const selectedVersion = versions.find((node) => node.id === versionId) ?? versions[0];
  const selectedExpectation = selectedVersion
    ? findExpectation(state, 'version', selectedVersion.id) ?? null
    : null;
  const direction = findExpectation(state, 'project', state.project.id) ?? null;

  const submitGoal = () => {
    if (!goalName.trim()) return;
    onCommand({
      type: 'create_goal',
      parentGoalId: goalParent || null,
      name: goalName.trim(),
      content: goalContent.trim() || goalName.trim(),
      scope: goalScope,
      versionId: goalScope === 'version' ? goalVersion || null : null,
      systemId: goalSystem || null,
      kind: goalKind,
    });
    setGoalName('');
    setGoalContent('');
  };

  const submitExpectation = () => {
    if (!selectedVersion || !expectation.trim()) return;
    onCommand({
      type: 'set_version_expectation',
      versionId: selectedVersion.id,
      expectation: expectation.trim(),
      reason: expectReason.trim() || undefined,
    });
    setExpectation('');
    setExpectReason('');
  };

  const submitRecord = () => {
    if (!recordNode || !recordText.trim()) return;
    onCommand({
      type: 'add_progress_record',
      nodeId: recordNode,
      kind: recordKind,
      content: recordText.trim(),
      cognition: recordCognition.trim() || undefined,
      decisions: recordDecision.trim() || undefined,
    });
    setRecordText('');
    setRecordCognition('');
    setRecordDecision('');
  };

  return (
    <>
      <PageHeader
        page="evolution"
        query={query}
        onQuery={onQuery}
        searchPlaceholder="搜索目标"
      />
      <div className="page-body">
        <div className="tab-strip">
          <button type="button" className={tab === 'advice' ? 'tab active' : 'tab'} onClick={() => setTab('advice')}>推进建议</button>
          <button type="button" className={tab === 'goals' ? 'tab active' : 'tab'} onClick={() => setTab('goals')}>目标</button>
          <button type="button" className={tab === 'active' ? 'tab active' : 'tab'} onClick={() => setTab('active')}>活跃事项</button>
          <button type="button" className={tab === 'records' ? 'tab active' : 'tab'} onClick={() => setTab('records')}>推进记录</button>
          <button type="button" className={tab === 'expectation' ? 'tab active' : 'tab'} onClick={() => setTab('expectation')}>版本预期</button>
        </div>

        {tab === 'advice' ? (
          <>
            <div className="panel">
              <p className="muted small">建议来自预期、目标、活跃事项、依赖与推进记录；只给判断依据，方向变更仍由人决定。</p>
              <div className="evo-list">
                {nextAdvances(state).map((item, index) => (
                  <div key={`${item.kind}-${item.goalId ?? ''}-${item.nodeId ?? ''}-${index}`} className="panel evo-card">
                    <div className="evo-card-head">
                      <b>{item.reason}</b>
                      <Tag tone={item.kind === 'reevaluate' ? 'warn' : item.kind === 'risk' ? 'danger' : 'accent'}>
                        {item.kind === 'define_expectation' ? '定义预期' : item.kind === 'advance' ? '推进' : item.kind === 'explore' ? '探索' : item.kind === 'risk' ? '风险' : '重估'}
                      </Tag>
                    </div>
                    {item.nodeId ? <p className="muted small">事项：{state.items[item.nodeId]?.name ?? item.nodeId}</p> : null}
                  </div>
                ))}
                {nextAdvances(state).length === 0 ? <p className="muted small">暂无建议。</p> : null}
              </div>
            </div>
            <div className="panel">
              <b>版本就绪评估</b>
              <label>版本
                <select value={versionId} onChange={(event) => setVersionId(event.target.value)}>
                  {versions.map((version) => <option key={version.id} value={version.id}>{version.name}</option>)}
                </select>
              </label>
              {(() => {
                if (!selectedVersion) return null;
                const readiness = evaluateVersion(state, selectedVersion.id);
                const scopedGoals = goals.filter(
                  (goal) =>
                    goal.scope === 'version' &&
                    goal.versionId === selectedVersion.id &&
                    goal.status !== 'cancelled',
                );
                const effectiveProgress = scopedGoals.length > 0
                  ? Math.round(
                      (scopedGoals.reduce((sum, goal) => sum + resolveGoalProgress(goal.id).progress, 0) /
                        scopedGoals.length) *
                        100,
                    )
                  : 0;
                return (
                  <>
                    <p>预期：{readiness.expectation ?? '（未定义）'}</p>
                    <p className="muted small">
                      目标进度：{effectiveProgress}%（自动计算）
                      {' · '}数字门槛：{readiness.progressComplete ? '已达终点' : '未达终点'}
                    </p>
                    {readiness.notes.map((note, index) => <p key={index} className="muted small">· {note}</p>)}
                  </>
                );
              })()}
            </div>
          </>
        ) : null}

        {tab === 'goals' ? (
          <>
            {writable ? (
              <div className="panel evo-form">
                <div className="form-row">
                  <label>名称<input value={goalName} onChange={(event) => setGoalName(event.target.value)} placeholder="例如：建立首版道具体验" /></label>
                  <label>内容<input value={goalContent} onChange={(event) => setGoalContent(event.target.value)} placeholder="期望实现的结果" /></label>
                </div>
                <div className="form-row">
                  <label>范围
                    <select value={goalScope} onChange={(event) => setGoalScope(event.target.value as 'version' | 'longterm')}>
                      <option value="longterm">长线目标</option>
                      <option value="version">版本目标</option>
                    </select>
                  </label>
                  {goalScope === 'version' ? (
                    <label>所属版本
                      <select value={goalVersion} onChange={(event) => setGoalVersion(event.target.value)}>
                        <option value="">选择版本</option>
                        {versions.map((version) => <option key={version.id} value={version.id}>{version.name}</option>)}
                      </select>
                    </label>
                  ) : null}
                  <label>父目标（可选）
                    <select value={goalParent} onChange={(event) => setGoalParent(event.target.value)}>
                      <option value="">项目根</option>
                      {goals.map((goal) => <option key={goal.id} value={goal.id}>{goal.name}</option>)}
                    </select>
                  </label>
                  <label>服务系统
                    <select value={goalSystem} onChange={(event) => setGoalSystem(event.target.value)}>
                      <option value="">不绑定</option>
                      {systems.map((system) => <option key={system.id} value={system.id}>{system.name}</option>)}
                    </select>
                  </label>
                  <label>目标类型
                    <select value={goalKind} onChange={(event) => setGoalKind(event.target.value as 'implementation' | 'exploration')}>
                      <option value="implementation">实现性目标</option>
                      <option value="exploration">探索性目标</option>
                    </select>
                  </label>
                  <button type="button" onClick={submitGoal}>新建目标</button>
                </div>
              </div>
            ) : null}

            <div className="evo-list">
              {filteredGoals.map((goal) => {
                const progressInfo = resolveGoalProgress(goal.id);
                const progressValue = Math.round(progressInfo.progress * 100);
                return (
                  <div key={goal.id} className="panel evo-card">
                    <div className="evo-card-head">
                      <div>
                        <b>{goal.name}</b>{' '}
                        <Tag tone={goal.scope === 'version' ? 'accent' : 'neutral'}>
                          {goal.scope === 'version' ? '版本目标' : '长线目标'}
                        </Tag>{' '}
                        <Tag tone={goal.kind === 'exploration' ? 'warn' : 'neutral'}>
                          {goal.kind === 'exploration' ? '探索性' : '实现性'}
                        </Tag>
                      </div>
                      <div className="row-actions">
                        <button
                          type="button"
                          className={`link-button goal-follow-link ${followedGoalIds.includes(goal.id) ? 'is-followed' : ''}`}
                          onClick={() => {
                            void onToggleGoalFollow(goal.id, !followedGoalIds.includes(goal.id)).catch(() => undefined);
                          }}
                          aria-pressed={followedGoalIds.includes(goal.id)}
                        >
                          {followedGoalIds.includes(goal.id) ? '★ 已跟进' : '☆ 跟进'}
                        </button>
                        <span className="muted small">{goal.status}</span>
                      </div>
                    </div>
                    <p>{goal.content}</p>
                    <div className="bar bar-lg">
                      <div className="bar-fill" style={{ width: `${progressValue}%` }} />
                    </div>
                    <div className="evo-card-meta">
                      <span>进度：{progressValue}%</span>
                      <span>挂载事项：{goal.itemIds.length}</span>
                      <span>{goal.systemId ? `系统：${entityName(state, goal.systemId)}` : '未绑定系统'}</span>
                      <span className="muted small">{goal.id}</span>
                    </div>
                    {writable ? (
                      <div className="form-row">
                        <button type="button" onClick={() => onCommand({ type: 'delete_goal', goalId: goal.id, reason: '目标达成', removalKind: 'achieved' })}>达成移除</button>
                        <button type="button" onClick={() => onCommand({ type: 'delete_goal', goalId: goal.id, reason: '方向调整', removalKind: 'redirected' })}>方向调整移除</button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
              {filteredGoals.length === 0 ? <p className="muted small">还没有目标。先定义一个版本预期，再拆出目标。</p> : null}
            </div>
          </>
        ) : null}

        {tab === 'active' ? (
          <div className="panel">
            <p className="muted small">活跃决定事项是否进入当前关注范围，与状态无关；不活跃事项的历史不会被清除。系统内活跃未设置时回落到事项级。</p>
            {writable && systems.length > 0 ? (
              <SystemActiveForm items={items} systems={systems} onCommand={onCommand} />
            ) : null}
            <table className="data-table">
              <thead><tr><th>事项</th><th>状态</th><th>活跃</th><th>系统内活跃</th><th>操作</th></tr></thead>
              <tbody>
                {items.map((node) => {
                  const active = isItemActive(state, node.id);
                  const overrides = state.itemActivities
                    .filter((item) => item.nodeId === node.id && item.systemId !== null)
                    .map((item) => [item.systemId as string, item.active] as const);
                  return (
                    <tr key={node.id}>
                      <td>{node.name}</td>
                      <td>{node.status}</td>
                      <td>{active ? '是' : '否'}</td>
                      <td>
                        {overrides.length === 0 ? '—' : overrides.map(([systemId, value]) => (
                          <span key={systemId} className="muted small">
                            {entityName(state, systemId)}：{value ? '是' : '否'}
                            {writable ? (
                              <button
                                type="button"
                                onClick={() => onCommand({ type: 'set_item_active_in_system', nodeId: node.id, systemId, active: null })}
                              >
                                清除
                              </button>
                            ) : null}
                          </span>
                        ))}
                      </td>
                      <td>
                        {writable ? (
                          <button
                            type="button"
                            onClick={() => onCommand({ type: 'set_item_active', nodeId: node.id, active: !active })}
                          >
                            {active ? '设为不活跃' : '重新激活'}
                          </button>
                        ) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        {tab === 'records' ? (
          <>
            {writable ? (
              <div className="panel evo-form">
                <div className="form-row">
                  <label>事项
                    <select value={recordNode} onChange={(event) => setRecordNode(event.target.value)}>
                      <option value="">选择事项</option>
                      {items.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
                    </select>
                  </label>
                  <label>类型
                    <select value={recordKind} onChange={(event) => setRecordKind(event.target.value as ProgressKind)}>
                      <option value="implementation">实现性推进</option>
                      <option value="exploration">探索性推进</option>
                    </select>
                  </label>
                </div>
                <label>推进内容<input value={recordText} onChange={(event) => setRecordText(event.target.value)} placeholder="做了什么 / 尝试了什么" /></label>
                <div className="form-row">
                  <label>认知<input value={recordCognition} onChange={(event) => setRecordCognition(event.target.value)} /></label>
                  <label>决策<input value={recordDecision} onChange={(event) => setRecordDecision(event.target.value)} /></label>
                </div>
                <div className="form-row">
                  <button type="button" onClick={submitRecord}>添加推进记录</button>
                </div>
              </div>
            ) : null}
            <div className="evo-list">
              {records.map((record) => (
                <div key={record.id} className="panel evo-card">
                  <div className="evo-card-head">
                    <b>{record.content}</b>
                    <Tag tone={record.kind === 'exploration' ? 'warn' : 'accent'}>
                      {record.kind === 'exploration' ? '探索性' : '实现性'}
                    </Tag>
                  </div>
                  <p className="muted small">{record.createdAt} · 事项 {record.nodeId}</p>
                  {record.cognition ? <p>认知：{record.cognition}</p> : null}
                  {record.decisions ? <p>决策：{record.decisions}</p> : null}
                  {record.goalDeltas.map((delta) => (
                    <div key={delta.goalId} className="muted small">
                      目标 {delta.goalName || delta.goalId}：{delta.before === null ? '?' : `${Math.round(delta.before * 100)}%`} → {delta.after === null ? '?' : `${Math.round(delta.after * 100)}%`}
                    </div>
                  ))}
                </div>
              ))}
              {records.length === 0 ? <p className="muted small">还没有结构化推进记录。</p> : null}
            </div>
          </>
        ) : null}

        {tab === 'expectation' ? (
          <>
            <div className="panel evo-form">
              <b>项目整体方向</b>
              <p>{direction?.current ?? '（尚未定义项目方向）'}</p>
              {writable ? (
                <>
                  <label>新的方向<textarea value={directionText} onChange={(event) => setDirectionText(event.target.value)} rows={2} /></label>
                  <label>修订原因<input value={directionReason} onChange={(event) => setDirectionReason(event.target.value)} /></label>
                  <button
                    type="button"
                    disabled={!directionText.trim()}
                    onClick={() => {
                      onCommand({
                        type: 'set_project_direction',
                        expectation: directionText.trim(),
                        reason: directionReason.trim() || undefined,
                      });
                      setDirectionText('');
                      setDirectionReason('');
                    }}
                  >
                    修订项目方向
                  </button>
                </>
              ) : null}
              {direction?.history.length ? (
                <div>
                  <b className="muted small">历史方向</b>
                  {direction.history.map((entry, index) => (
                    <p key={`${entry.changedAt}-${index}`} className="muted small">
                      {entry.changedAt} · {entry.text}{entry.reason ? ` · 原因：${entry.reason}` : ''}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="panel evo-form">
              <label>版本
                <select value={selectedVersion?.id ?? ''} onChange={(event) => setVersionId(event.target.value)}>
                  {versions.map((version) => <option key={version.id} value={version.id}>{version.name}</option>)}
                </select>
              </label>
              <p>{selectedExpectation?.current ?? '（尚未定义版本预期）'}</p>
              {writable ? (
                <>
                  <label>新的预期形态<textarea value={expectation} onChange={(event) => setExpectation(event.target.value)} rows={3} /></label>
                  <label>修订原因<input value={expectReason} onChange={(event) => setExpectReason(event.target.value)} /></label>
                  <button type="button" onClick={submitExpectation}>修订预期</button>
                </>
              ) : null}
            </div>
            {selectedExpectation?.history.length ? (
              <div className="panel">
                <b>历史预期</b>
                {selectedExpectation.history.map((entry, index) => (
                  <p key={`${entry.changedAt}-${index}`} className="muted small">
                    {entry.changedAt} · {entry.text}{entry.reason ? ` · 原因：${entry.reason}` : ''}
                  </p>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}
