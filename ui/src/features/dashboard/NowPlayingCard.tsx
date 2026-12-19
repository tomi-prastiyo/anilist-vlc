import { useEffect, useState } from 'react';
import {
  BookOpen,
  ExternalLink,
  Film,
  PauseCircle,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  formatClock,
  formatSourceLabel,
  getTimeOfDayHiyoriQuote,
  HIYORI_ASSETS,
} from '../../shared';
import type { NowPlayingState } from '../../shared';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { StatusBadge } from '../../components/ui/StatusBadge';

interface NowPlayingCardProps {
  nowPlaying: NowPlayingState | null;
  sourceLabels: Record<string, string>;
  authenticated: boolean;
  syncing: boolean;
  thresholdPercent: number;
  autoSyncPaused: boolean;
  hiyoriThemeEnabled: boolean;
  onManualSync: () => void;
  onOpenOverride: () => void;
  onOpenExternal: (url: string) => void;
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
  sourceLabels,
  authenticated,
  syncing,
  thresholdPercent,
  autoSyncPaused,
  hiyoriThemeEnabled,
  onManualSync,
  onOpenOverride,
  onOpenExternal,
}: NowPlayingCardProps) {
  const [displayTime, setDisplayTime] = useState(nowPlaying?.time ?? 0);
  const npTime = nowPlaying?.time ?? 0;
  const npLength = nowPlaying?.length ?? 0;
  const npState = nowPlaying?.state ?? 'stopped';
  const npRawTitle = nowPlaying?.rawTitle ?? '';

  useEffect(() => {
    setDisplayTime(npTime);
    if (npState !== 'playing' || npLength <= 0) {
      return;
    }
    const anchoredAt = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.max(0, (Date.now() - anchoredAt) / 1000);
      setDisplayTime(Math.min(npLength, npTime + elapsed));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [npTime, npLength, npState, npRawTitle]);

  if (!nowPlaying) {
    return (
      <Card
        title="Now Playing"
        subtitle="Waiting for local video players or browser playback"
        icon={<Film size={18} />}
        action={
          autoSyncPaused ? (
            <StatusBadge status="warning" label="Auto-Sync Paused" />
          ) : undefined
        }
      >
        <div className="hiyori-idle-layout">
          {hiyoriThemeEnabled && (
            <div className="hiyori-idle-frame">
              <img
                src={HIYORI_ASSETS.library}
                alt="Hiyori Shiina reading in the library"
                className="hiyori-idle-library-img"
              />
            </div>
          )}
          <div className="hiyori-idle-content">
            <div className="hiyori-idle-quote">
              {hiyoriThemeEnabled ? <BookOpen size={15} /> : <Film size={15} />}
              <span>
                {hiyoriThemeEnabled
                  ? getTimeOfDayHiyoriQuote()
                  : 'Nothing Playing'}
              </span>
            </div>
            <p className="ui-card-subtitle">
              Play an anime episode in VLC, MPC-HC/BE, mpv, PotPlayer, Windows
              Media Player, or on supported streaming platforms to start
              tracking automatically.
            </p>
            <div className="hiyori-source-chips">
              <span className="source-chip">VLC</span>
              <span className="source-chip">MPC-HC</span>
              <span className="source-chip">mpv</span>
              <span className="source-chip">PotPlayer</span>
              <span className="source-chip">Media Player</span>
              <span className="source-chip">Bilibili</span>
              <span className="source-chip">Crunchyroll</span>
              <span className="source-chip">Disney+</span>
              <span className="source-chip">YouTube</span>
            </div>
          </div>
        </div>
      </Card>
    );
  }

  const badge = SYNC_BADGE_MAP[nowPlaying.syncStatus];
  const totalEpisodes = nowPlaying.media?.episodes;
  const title = nowPlaying.media?.title || nowPlaying.parsedTitle;
  const isMovie = nowPlaying.media?.format === 'MOVIE';
  const sourceLabel =
    formatSourceLabel(nowPlaying.source, sourceLabels) || nowPlaying.source;
  const hasKnownDuration = nowPlaying.length > 0;
  const offset = nowPlaying.episodeOffset ?? 0;

  return (
    <div className="now-playing-card-wrap now-playing-card-wrap--active">
      {nowPlaying.media?.coverImage && (
        <img
          src={nowPlaying.media.coverImage}
          alt=""
          className="now-playing-ambient"
          aria-hidden="true"
        />
      )}
      <Card
        title="Now Playing"
        icon={<Film size={18} />}
        action={
          <div className="row-actions">
            {autoSyncPaused && (
              <StatusBadge status="warning" label="Paused" />
            )}
            <StatusBadge status={badge.status} label={badge.label} />
          </div>
        }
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
              <span className="source-chip">{sourceLabel}</span>
              {nowPlaying.isCustomMapped && (
                <span className="meta-chip">Custom Map</span>
              )}
              {offset !== 0 && (
                <span className="meta-chip">
                  Offset {offset > 0 ? `+${offset}` : offset}
                </span>
              )}
              <span>
                {isMovie
                  ? 'Movie'
                  : nowPlaying.episode !== null
                    ? `Episode ${nowPlaying.episode}${totalEpisodes ? ` / ${totalEpisodes}` : ''}`
                    : 'Episode unknown'}
              </span>
              <span>·</span>
              <span>
                {nowPlaying.state === 'playing' ? 'Playing' : 'Paused'}
              </span>
            </div>

            <ProgressBar
              value={hasKnownDuration ? displayTime : 0}
              max={hasKnownDuration ? nowPlaying.length : 1}
              tone={nowPlaying.syncStatus === 'synced' ? 'success' : 'accent'}
              label={hasKnownDuration ? formatClock(displayTime) : '--:--'}
              rightLabel={
                hasKnownDuration ? formatClock(nowPlaying.length) : '--:--'
              }
              markerPercent={hasKnownDuration ? thresholdPercent : undefined}
              markerTitle={`Auto-sync threshold (${thresholdPercent}%)`}
            />

            <div className="now-playing-footer">
              <span className="ui-card-subtitle now-playing-status-text">
                {autoSyncPaused && !nowPlaying.syncMessage ? (
                  <>
                    <PauseCircle size={13} /> Auto-sync paused
                  </>
                ) : (
                  nowPlaying.syncMessage ||
                  (hasKnownDuration
                    ? `Auto-syncs at ${thresholdPercent}% of the episode`
                    : 'Detected via window title — use Sync Now (or enable Web UI / IPC for auto-sync)')
                )}
              </span>
              <div className="row-actions now-playing-actions">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Search size={13} />}
                  onClick={onOpenOverride}
                >
                  Fix Match
                </Button>
                {nowPlaying.media?.siteUrl && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<ExternalLink size={13} />}
                    onClick={() => onOpenExternal(nowPlaying.media!.siteUrl)}
                  >
                    AniList
                  </Button>
                )}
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
        </div>
      </Card>
    </div>
  );
}
