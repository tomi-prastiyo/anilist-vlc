import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';

interface AlertBannerProps {
  tone: 'info' | 'success' | 'warning' | 'error';
  message: string;
  onDismiss?: () => void;
}

const ICONS = {
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  error: AlertCircle,
};

export function AlertBanner({ tone, message, onDismiss }: AlertBannerProps) {
  const Icon = ICONS[tone];

  return (
    <div className={`ui-alert ui-alert-${tone}`} role="status">
      <div className="ui-alert-content">
        <Icon size={16} />
        <span>{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          className="ui-btn ui-btn-ghost ui-btn-sm"
          onClick={onDismiss}
          aria-label="Dismiss"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
