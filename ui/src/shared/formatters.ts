/**
 * Formats seconds into MM:SS or H:MM:SS.
 */
export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Converts internal playback source slugs into display labels using backend-provided mappings.
 */
export function formatSourceLabel(
  source: string,
  sourceLabels: Record<string, string> = {},
): string {
  const clean = String(source || '').trim().toLowerCase();
  if (!clean) return '';
  if (sourceLabels[clean]) {
    return sourceLabels[clean];
  }
  return clean
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
