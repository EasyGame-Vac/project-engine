import type { NodeStatus, ProgressResult } from '@project-engine/core';
import { memberOf, textColorFor, type Member } from '../lib/members';
import { ratio, statusLabel } from '../lib/format';

export function Avatar({
  member,
  size = 20,
  title,
}: {
  member: Member;
  size?: number;
  title?: string;
}) {
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        background: member.color,
        color: textColorFor(member.color),
        fontSize: Math.max(9, size * 0.45),
      }}
      title={title ?? `${member.name}${member.role ? ` · ${member.role}` : ''}`}
    >
      {member.name.slice(0, 1)}
    </span>
  );
}

export function Person({ id, suffix }: { id: string | null | undefined; suffix?: string }) {
  if (!id) return <span className="muted">—</span>;
  const member = memberOf(id);
  return (
    <span className="person">
      <Avatar member={member} size={18} />
      <span>{member.name}</span>
      {suffix ? <span className="muted small">{suffix}</span> : null}
    </span>
  );
}

const STATUS_TONE: Record<NodeStatus, string> = {
  draft: 'status-muted',
  not_started: 'status-new',
  in_progress: 'status-active',
  review: 'status-review',
  completed: 'status-done',
  paused: 'status-paused',
  cancelled: 'status-cancelled',
};

export function StatusPill({
  status,
  defect = false,
}: {
  status: NodeStatus;
  defect?: boolean;
}) {
  const tone = status === 'not_started' && defect ? 'status-new' : STATUS_TONE[status];
  return <span className={`pill ${tone}`}>{statusLabel(status, defect)}</span>;
}

export function Tag({
  children,
  tone = 'neutral',
  title,
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'danger' | 'warn' | 'ok' | 'muted' | 'accent';
  title?: string;
}) {
  return (
    <span className={`tag tag-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function ProgressCell({ progress }: { progress: ProgressResult }) {
  const unknown = progress.value === null;
  return (
    <span className="progress-cell" title={progress.strategyVersion}>
      <span className={`mini-bar ${unknown ? 'mini-bar-unknown' : ''}`}>
        <span
          className="mini-bar-fill"
          style={{ width: unknown ? '100%' : `${ratio(progress.value)}%` }}
        />
      </span>
      <span className={`progress-text ${unknown ? 'muted' : ''}`}>
        {unknown ? '未知' : `${ratio(progress.value)}%`}
      </span>
    </span>
  );
}
