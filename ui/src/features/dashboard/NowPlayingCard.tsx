import { Film, RefreshCw } from 'lucide-react';
import type { NowPlayingState } from '../../shared';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { StatusBadge } from '../../components/ui/StatusBadge';

interface NowPlayingCardProps {
  nowPlaying: NowPlayingState | null;
  authenticated: boolean;
  syncing: boolean;
  onManualSync: () => void;
}

function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

const SYNC_BADGE_MAP = {
  idle: { status: 'unconfigured' as const, label: 'Idle' },
  pending: { status: 'warning' as const, label: 'Pending Sync' },
  synced: { status: 'online' as const, label: 'Synced' },
  skipped: { status: 'online' as const, label: 'Up to Date' },
  error: { status: 'offline' as const, label: 'Sync Error' },
};

export function NowPlayingCard({
  nowPlaying,
  authenticated,
  syncing,
  onManualSync,
}: NowPlayingCardProps) {
  if (!nowPlaying) {
    return (
      <Card
        title="Now Playing"
        subtitle="Waiting for VLC or supported browser playback"
        icon={<Film size={18} />}
      >
        <p className="ui-card-subtitle">
          Play an anime episode in VLC Media Player or on Crunchyroll, Bilibili,
          or YouTube (Muse / Ani-One) to start tracking.
        </p>
      </Card>
    );
  }

  const badge = SYNC_BADGE_MAP[nowPlaying.syncStatus];
  const totalEpisodes = nowPlaying.media?.episodes;
  const title = nowPlaying.media?.title || nowPlaying.parsedTitle;

  return (
    <Card
      title="Now Playing"
      icon={<Film size={18} />}
      action={<StatusBadge status={badge.status} label={badge.label} />}
    >
      <div className="now-playing-body">
        {nowPlaying.media?.coverImage ? (
          <img
            src={nowPlaying.media.coverImage}
            alt={title}
            className="now-playing-cover"
          />
        ) : (
          <div className="now-playing-cover now-playing-placeholder">
            <Film size={24} />
          </div>
        )}

        <div className="now-playing-info">
          <div className="now-playing-title" title={title}>
            {title}
          </div>

          <div className="now-playing-meta">
            <span className="source-chip">{nowPlaying.source}</span>
            <span>
              {nowPlaying.episode !== null
                ? `Episode ${nowPlaying.episode}${totalEpisodes ? ` / ${totalEpisodes}` : ''}`
                : 'Episode unknown'}
            </span>
            <span>·</span>
            <span>
              {nowPlaying.state === 'playing' ? 'Playing' : 'Paused'}
            </span>
          </div>

          <ProgressBar
            value={nowPlaying.time}
            max={nowPlaying.length || 1}
            tone={nowPlaying.syncStatus === 'synced' ? 'success' : 'accent'}
            label={formatDuration(nowPlaying.time)}
            rightLabel={formatDuration(nowPlaying.length)}
          />

          <div className="row-between">
            <span className="ui-card-subtitle">
              {nowPlaying.syncMessage || 'Auto-syncs near the end of the episode'}
            </span>
            {authenticated && nowPlaying.episode !== null && (
              <Button
                variant="secondary"
                size="sm"
                loading={syncing}
                icon={<RefreshCw size={13} />}
                onClick={onManualSync}
              >
                Sync Now
              </Button>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
