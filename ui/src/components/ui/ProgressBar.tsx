interface ProgressBarProps {
  value: number;
  max: number;
  tone?: 'accent' | 'success' | 'warning' | 'danger';
  label?: string;
  rightLabel?: string;
  markerPercent?: number;
  markerTitle?: string;
}

export function ProgressBar({
  value,
  max,
  tone = 'accent',
  label,
  rightLabel,
  markerPercent,
  markerTitle,
}: ProgressBarProps) {
  const safeMax = max > 0 ? max : 1;
  const percent = Math.min(100, Math.max(0, (value / safeMax) * 100));
  const showMarker =
    typeof markerPercent === 'number' &&
    markerPercent > 0 &&
    markerPercent <= 100;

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
        {showMarker && (
          <span
            className="ui-progress-marker"
            style={{ left: `${markerPercent}%` }}
            title={markerTitle}
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}
