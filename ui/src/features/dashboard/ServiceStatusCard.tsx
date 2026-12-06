import type { ReactNode } from 'react';
import type { ConnectionStatus } from '../../shared';
import { StatusBadge } from '../../components/ui/StatusBadge';

interface ServiceStatusCardProps {
  title: string;
  description: string;
  status: ConnectionStatus;
  badgeLabel: string;
  icon: ReactNode;
  avatarUrl?: string;
  action?: ReactNode;
}

export function ServiceStatusCard({
  title,
  description,
  status,
  badgeLabel,
  icon,
  avatarUrl,
  action,
}: ServiceStatusCardProps) {
  return (
    <div className="service-row">
      <div className="service-row-left">
        {avatarUrl ? (
          <img src={avatarUrl} alt={title} className="service-row-avatar" />
        ) : (
          <div className="service-row-icon">{icon}</div>
        )}
        <div className="service-row-text">
          <h4>{title}</h4>
          <p title={description}>{description}</p>
        </div>
      </div>

      <div className="row-actions">
        <StatusBadge status={status} label={badgeLabel} />
        {action}
      </div>
    </div>
  );
}
