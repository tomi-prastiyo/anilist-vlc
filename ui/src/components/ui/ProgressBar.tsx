interface ProgressBarProps {
  value: number;
  max: number;
  tone?: 'accent' | 'success' | 'warning' | 'danger';
  label?: string;
  rightLabel?: string;
}

export function ProgressBar({
  value,
  max,
  tone = 'accent',
  label,
  rightLabel,
}: ProgressBarProps) {
  const safeMax = max > 0 ? max : 1;
  const percent = Math.min(100, Math.max(0, (value / safeMax) * 100));

  return (
    <div className="ui-progress">
      {(label || rightLabel) && (
        <div className="ui-progress-header">
          <span>{label}</span>
          <span>{rightLabel}</span>
        </div>
      )}
      <div className="ui-progress-track">
        <div
          className={`ui-progress-fill ui-progress-${tone}`}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
