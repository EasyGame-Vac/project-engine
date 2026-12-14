import type { ReactNode } from 'react';

/**
 * 详情页统一顶栏：返回按钮 + 类型/上下文面包屑 + 右侧动作。
 * 目标、事项、系统、版本详情都用同一套结构，避免各页各写一种返回样式。
 */
export function DetailBar({
  onBack,
  kind,
  context,
  actions,
}: {
  onBack: () => void;
  /** 实体类型，如「目标」「事项」「系统」 */
  kind: string;
  /** 所属范围，如版本名、父事项或缺陷库；没有就省略 */
  context?: string | null;
  actions?: ReactNode;
}) {
  return (
    <header className="detail-bar">
      <div className="detail-bar-left">
        <button type="button" className="ghost detail-back" onClick={onBack}>← 返回</button>
        <span className="detail-bar-sep">/</span>
        <span className="detail-bar-kind">{kind}</span>
        {context ? (
          <>
            <span className="detail-bar-sep">/</span>
            <span className="detail-bar-context" title={context}>{context}</span>
          </>
        ) : null}
      </div>
      {actions ? <div className="detail-bar-actions">{actions}</div> : null}
    </header>
  );
}
