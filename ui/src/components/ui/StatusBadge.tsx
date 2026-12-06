import type { ConnectionStatus } from '../../shared';

interface StatusBadgeProps {
  status: ConnectionStatus;
  label: string;
}

export function StatusBadge({ status, label }: StatusBadgeProps) {
  return (
    <span className={`ui-badge ui-badge-${status}`}>
      <span className="ui-badge-dot" />
      {label}
    </span>
  );
}
