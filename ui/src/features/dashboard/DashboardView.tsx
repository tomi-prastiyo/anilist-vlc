import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Globe,
  History,
  KeyRound,
  LogOut,
  MessageSquare,
  MonitorPlay,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Star,
} from 'lucide-react';
import { desktopClient, isDesktopRuntime } from '../../services/desktopClient';
import { formatScoreDisplay, formatSourceLabel } from '../../shared';
import type {
  AppMetadata,
  AppSnapshot,
  ScoreFormat,
  SyncHistoryItem,
} from '../../shared';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { AniListIcon } from '../../components/ui/AniListIcon';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { QuickRatingModal } from '../library/QuickRatingModal';
import { AnimeOverrideModal } from './AnimeOverrideModal';
import { NowPlayingCard } from './NowPlayingCard';
import { ServiceStatusCard } from './ServiceStatusCard';

interface DashboardViewProps {
  snapshot: AppSnapshot | null;
  metadata: AppMetadata;
  thresholdPercent: number;
  hiyoriThemeEnabled: boolean;
  onSnapshotRefresh: () => Promise<void>;
  onOpenLogin: () => void;
  onLogout: () => Promise<void>;
}

const STATUS_LABEL_MAP = {
  online: 'Connected',
  offline: 'Offline',
  warning: 'Attention',
  unconfigured: 'Not Set',
};

export function DashboardView({
  snapshot,
  metadata,
  thresholdPercent,
  hiyoriThemeEnabled,
  onSnapshotRefresh,
  onOpenLogin,
  onLogout,
}: DashboardViewProps) {
  const [syncing, setSyncing] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [togglingPause, setTogglingPause] = useState(false);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [ratingPrompt, setRatingPrompt] = useState<SyncHistoryItem | null>(
    null,
  );
  const [ratingModalOpen, setRatingModalOpen] = useState(false);
  const [scoreFormat, setScoreFormat] = useState<ScoreFormat>('POINT_10');
  const seenLatestHistoryId = useRef<string | null | undefined>(undefined);
  const handleCloseOverride = useCallback(() => setOverrideOpen(false), []);
  const handleCloseRating = useCallback(() => setRatingModalOpen(false), []);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  useEffect(() => {
    const newest = snapshot?.syncHistory[0];
    if (!snapshot) return;
    if (seenLatestHistoryId.current === undefined) {
      seenLatestHistoryId.current = newest?.id ?? null;
      return;
    }
    if (newest && newest.id !== seenLatestHistoryId.current) {
      seenLatestHistoryId.current = newest.id;
      if (
        !newest.undone &&
        newest.status === 'COMPLETED' &&
        snapshot.health.anilist.authenticated
      ) {
        setRatingPrompt(newest);
      }
    }
  }, [snapshot]);

  const handleOpenCompletionRating = async () => {
    if (!ratingPrompt || !isDesktopRuntime()) return;
    try {
      const lib = await desktopClient.getUserLibrary(false);
      setScoreFormat(lib.scoreFormat);
    } catch {
      // Fallback to POINT_10 if cache/network read fails.
    }
    setRatingModalOpen(true);
  };

  const handleReconnect = async () => {
    if (!isDesktopRuntime()) return;
    setReconnecting(true);
    setFeedback(null);
    try {
      await desktopClient.restartServices();
      setFeedback({
        tone: 'success',
        message: 'Background services restarted.',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message:
          err instanceof Error ? err.message : 'Failed to restart services.',
      });
    } finally {
      setReconnecting(false);
    }
  };

  const handleManualSync = async () => {
    if (!isDesktopRuntime()) return;
    setSyncing(true);
    setFeedback(null);
    try {
      const result = await desktopClient.manualSync();
      if (!result) {
        setFeedback({ tone: 'info', message: 'Nothing is currently playing.' });
      } else if (result.synced) {
        setFeedback({
          tone: 'success',
          message: `Updated ${result.title} to Episode ${result.episode} (${result.status}).`,
        });
      } else if (result.skipped) {
        setFeedback({
          tone: 'info',
          message: result.reason || 'Episode already up to date.',
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Manual sync failed.',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleAutoSync = async (currentPaused: boolean) => {
    if (!isDesktopRuntime()) return;
    setTogglingPause(true);
    setFeedback(null);
    try {
      const nextPaused = !currentPaused;
      await desktopClient.setAutoSyncPaused(nextPaused);
      await onSnapshotRefresh();
      setFeedback({
        tone: 'info',
        message: nextPaused
          ? 'Auto-sync paused. Playback tracking & Discord RPC stay active.'
          : 'Auto-sync resumed.',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to toggle auto-sync pause.',
      });
    } finally {
      setTogglingPause(false);
    }
  };

  const handleUndo = async (historyId: string) => {
    if (!isDesktopRuntime()) return;
    setUndoingId(historyId);
    setFeedback(null);
    try {
      const result = await desktopClient.undoSync(historyId);
      await onSnapshotRefresh();
      setFeedback({
        tone: 'success',
        message: `Undid ${result.title} — restored to Episode ${result.episode} (${result.status}).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to undo sync.',
      });
    } finally {
      setUndoingId(null);
    }
  };

  const handleOpenExternal = async (url: string) => {
    if (!isDesktopRuntime()) return;
    try {
      await desktopClient.openExternalUrl(url);
    } catch (err) {
      setFeedback({
        tone: 'error',
        message:
          err instanceof Error ? err.message : 'Failed to open AniList link.',
      });
    }
  };

  if (!snapshot) {
    return (
      <Card title="Loading Dashboard">
        <p className="ui-card-subtitle">Connecting to background services...</p>
      </Card>
    );
  }

  const { health, nowPlaying, rateLimit, syncHistory } = snapshot;
  const autoSyncPaused = Boolean(snapshot.autoSyncPaused);

  return (
    <div className="stack-md">
      {feedback && (
        <AlertBanner
          tone={feedback.tone}
          message={feedback.message}
          onDismiss={() => setFeedback(null)}
        />
      )}

      {ratingPrompt && (
        <div className="completion-banner">
          <div className="ui-alert-content">
            <Star size={16} />
            <span>
              Finished <strong>{ratingPrompt.title}</strong>! Give it a score on
              AniList?
            </span>
          </div>
          <div className="row-actions">
            <Button
              variant="primary"
              size="sm"
              icon={<Star size={13} />}
              onClick={() => void handleOpenCompletionRating()}
            >
              Rate Now
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setRatingPrompt(null)}
            >
              Dismiss
            </Button>
          </div>
        </div>
      )}

      <QuickRatingModal
        open={ratingModalOpen && ratingPrompt !== null}
        mediaId={ratingPrompt?.mediaId ?? null}
        title={ratingPrompt?.title ?? ''}
        scoreFormat={scoreFormat}
        onClose={handleCloseRating}
        onSaved={(updated) => {
          setRatingPrompt(null);
          setFeedback({
            tone: 'success',
            message: `Saved score for ${updated.media.title}: ${formatScoreDisplay(updated.scoreRaw, scoreFormat)}.`,
          });
        }}
      />

      <NowPlayingCard
        nowPlaying={nowPlaying}
        sourceLabels={metadata.sourceLabels}
        authenticated={health.anilist.authenticated}
        syncing={syncing}
        thresholdPercent={thresholdPercent}
        autoSyncPaused={autoSyncPaused}
        hiyoriThemeEnabled={hiyoriThemeEnabled}
        onManualSync={handleManualSync}
        onOpenOverride={() => setOverrideOpen(true)}
        onOpenExternal={(url) => void handleOpenExternal(url)}
      />

      <AnimeOverrideModal
        open={overrideOpen}
        nowPlaying={nowPlaying}
        onClose={handleCloseOverride}
        onApplied={(_nextSnap, summary) => {
          void onSnapshotRefresh();
          setFeedback({ tone: 'success', message: summary });
        }}
      />

      <div className="dashboard-columns">
        <Card
          title="Integrations"
          subtitle="Live health of connected players and services"
          icon={<Activity size={18} />}
          action={
            <div className="row-actions">
              <Button
                variant={autoSyncPaused ? 'primary' : 'secondary'}
                size="sm"
                loading={togglingPause}
                icon={autoSyncPaused ? <Play size={14} /> : <Pause size={14} />}
                onClick={() => void handleToggleAutoSync(autoSyncPaused)}
              >
                {autoSyncPaused ? 'Resume Auto-Sync' : 'Pause Auto-Sync'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={reconnecting}
                icon={<RefreshCw size={14} />}
                onClick={handleReconnect}
              >
                Reconnect
              </Button>
            </div>
          }
        >
        <div className="stack-sm">
          <ServiceStatusCard
            title="VLC Media Player"
            description={health.vlc.message}
            status={health.vlc.status}
            badgeLabel={STATUS_LABEL_MAP[health.vlc.status]}
            icon={<MonitorPlay size={18} />}
          />

          <ServiceStatusCard
            title="Other Video Players"
            description={health.players.message}
            status={health.players.status}
            badgeLabel={
              health.players.enabledCount === 0
                ? 'Disabled'
                : health.players.activePlayer
                  ? 'Active'
                  : 'Listening'
            }
            icon={<MonitorPlay size={18} />}
          />

          <ServiceStatusCard
            title="Web Browser Extension"
            description={health.web.message}
            status={health.web.status}
            badgeLabel={health.web.status === 'online' ? 'Listening' : 'Offline'}
            icon={<Globe size={18} />}
          />

          <ServiceStatusCard
            title="Discord Rich Presence"
            description={health.discord.message}
            status={health.discord.status}
            badgeLabel={
              !health.discord.enabled
                ? 'Disabled'
                : health.discord.status === 'unconfigured'
                  ? 'Not Set'
                  : health.discord.status === 'online'
                    ? 'Active'
                    : 'Waiting'
            }
            icon={<MessageSquare size={18} />}
          />

          <ServiceStatusCard
            title="AniList Sync"
            description={
              health.anilist.authenticated && health.anilist.profile
                ? `Signed in as ${health.anilist.profile.username}`
                : 'Sign in to automatically update watch progress'
            }
            status={health.anilist.status}
            badgeLabel={health.anilist.authenticated ? 'Synced' : 'Signed Out'}
            icon={<AniListIcon size={18} />}
            avatarUrl={health.anilist.profile?.avatarUrl}
            action={
              health.anilist.authenticated ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<LogOut size={14} />}
                  onClick={onLogout}
                >
                  Logout
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<KeyRound size={14} />}
                  onClick={onOpenLogin}
                >
                  Sign In
                </Button>
              )
            }
          />

          <ProgressBar
            value={rateLimit.remaining}
            max={rateLimit.limit}
            tone={
              rateLimit.isCritical
                ? 'danger'
                : rateLimit.isWarning
                  ? 'warning'
                  : 'success'
            }
            label="AniList API Quota"
            rightLabel={`${rateLimit.remaining} / ${rateLimit.limit} remaining`}
          />
        </div>
      </Card>

        <Card
          title="Recent Sync Activity"
          subtitle="Saved locally across restarts"
          icon={<History size={18} />}
        >
          {syncHistory.length === 0 ? (
            <p className="empty-state-note">
              Episodes you finish watching will appear here.
            </p>
          ) : (
            <div className="stack-sm">
              {syncHistory.slice(0, 8).map((item) => (
                <div
                  key={item.id}
                  className={`history-row ${item.undone ? 'history-row--undone' : ''}`}
                >
                  <div className="history-row-left">
                    {item.coverImage && (
                      <img
                        src={item.coverImage}
                        alt=""
                        className="history-row-thumb"
                      />
                    )}
                    <div className="history-row-copy">
                      <span className="history-row-title">
                        {item.title} — Ep {item.episode}
                      </span>
                      <span className="history-row-meta">
                        {item.status} ·{' '}
                        {formatSourceLabel(item.source, metadata.sourceLabels) ||
                          item.source}{' '}
                        ·{' '}
                        {new Date(item.syncedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>
                  <div className="row-actions">
                    {item.undone ? (
                      <span className="meta-chip">Undone</span>
                    ) : (
                      health.anilist.authenticated && (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={undoingId === item.id}
                          icon={<RotateCcw size={13} />}
                          onClick={() => void handleUndo(item.id)}
                        >
                          Undo
                        </Button>
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
