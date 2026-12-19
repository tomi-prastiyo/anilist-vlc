import type { ScoreFormat } from './types';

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

/**
 * Formats a normalized AniList POINT_100 raw score according to the user's preferred ScoreFormat.
 */
export function formatScoreDisplay(
  scoreRaw: number | undefined,
  format: ScoreFormat,
): string {
  if (!scoreRaw || scoreRaw <= 0) return 'Rate';
  switch (format) {
    case 'POINT_100':
      return `${Math.round(scoreRaw)} / 100`;
    case 'POINT_10_DECIMAL':
      return `${(scoreRaw / 10).toFixed(1)} / 10`;
    case 'POINT_5': {
      const stars = Math.max(1, Math.min(5, Math.round(scoreRaw / 20)));
      return `${stars} / 5`;
    }
    case 'POINT_3':
      return scoreRaw >= 75 ? 'Good' : scoreRaw >= 45 ? 'Okay' : 'Bad';
    case 'POINT_10':
    default:
      return `${Math.max(1, Math.min(10, Math.round(scoreRaw / 10)))} / 10`;
  }
}
