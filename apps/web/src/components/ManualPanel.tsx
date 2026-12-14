import { useState } from 'react';
import { Tag } from './Pills';
import { type PageProps } from '../pages/shared';

/** 设置页「使用手册」分区：数据口径、状态机与导入导出说明。 */
export function ManualPanel({ workspace, onImport }: Pick<PageProps, 'workspace' | 'onImport'>) {
  const [copyState, setCopyState] = useState<'idle' | 'done'>('idle');
  const exported = JSON.stringify(workspace.service.export(new Date().toISOString()), null, 2);

  return (
    <div className="manual-grid">
      <section className="panel manual-card">
        <h2>进度是怎么算出来的</h2>
        <ul className="bullet">
          <li>
            节点只存事实：目标、状态、权重、验收条件、证据、人工进度（仅叶子）。
            <b>没有任何地方存“进度百分比”字段。</b>
          </li>
          <li>
            容器进度 = <code>Σ(weight × 子进度) / Σweight</code>；未知会向上传播，
            父节点同样显示“未知”，并列出缺口，绝不按 0 计算。
          </li>
          <li>
            取消节点的口径可选：默认从分母排除（范围缩减）；需要“按 0% 计入”时必须显式选择，
            该口径写进 <code>strategyVersion</code>。
          </li>
          <li>
            验收与进度独立：<code>accepted</code> 要求必要验收条件全部有证据，且必要子目标全部完成。
            100% 工作量不等于通过验收。
          </li>
        </ul>
        <p className="muted small">当前口径：<code>{workspace.service.readModel().strategyVersion}</code></p>
      </section>

      <section className="panel manual-card">
        <h2>状态机</h2>
        <ul className="bullet">
          <li><Tag tone="neutral">草稿</Tag> → 未开始 → 进行中 → 待验收 → 已完成</li>
          <li>进行中 ⇄ 暂停；待验收 → 打回（回到进行中）</li>
          <li>已完成 → 重新打开（累加返工次数，必须写原因）</li>
          <li>任何非终态都可以取消（级联到后代，必须写原因）</li>
        </ul>
        <p className="muted small">
          「阻塞」不是状态：它由前置依赖算出来，前置完成后自动消失，不会覆盖原来的生命周期状态。
        </p>
      </section>

      <section className="panel manual-card">
        <h2>数据边界</h2>
        <ul className="bullet">
          <li>写入只能走命令：每个命令校验不变量、生成事件、递增项目修订号。</li>
          <li>事件只追加，不修改历史；当前状态由节点表维护。</li>
          <li>导出协议 <code>project-engine/v1</code>，导入时校验结构（根唯一、引用完整、无环、无死锁）。</li>
          <li>依赖图与父子完成条件联合校验，禁止“父等子、子等父”的隐性死锁。</li>
        </ul>
      </section>

      <section className="panel manual-card manual-import">
        <h2>导入</h2>
        <p className="muted small">
          粘贴导出的 JSON，校验通过后替换当前项目。结构或引用不合法会直接拒绝，不做“尽量修复”。
        </p>
        <ImportBox onImport={onImport} />
      </section>

      <section className="panel manual-card manual-wide">
        <h2>版本化导出（project-engine/v1）</h2>
        <pre className="export-pre">{exported}</pre>
      </section>
    </div>
  );
}

function ImportBox({ onImport }: { onImport?: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <>
      <textarea
        className="import-box"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="粘贴 project-engine/v1 导出 JSON…"
      />
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={text.trim() === ''}
          onClick={() => {
            onImport?.(text);
            setText('');
          }}
        >
          校验并导入
        </button>
      </div>
    </>
  );
}
