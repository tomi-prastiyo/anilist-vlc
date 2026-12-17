import { useState } from 'react';
import {
  Activity,
  Globe,
  History,
  KeyRound,
  LogOut,
  MessageSquare,
  MonitorPlay,
  RefreshCw,
} from 'lucide-react';
import { desktopClient, isDesktopRuntime } from '../../services/desktopClient';
import { formatSourceLabel } from '../../shared';
import type { AppMetadata, AppSnapshot } from '../../shared';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { AniListIcon } from '../../components/ui/AniListIcon';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { NowPlayingCard } from './NowPlayingCard';
import { ServiceStatusCard } from './ServiceStatusCard';

interface DashboardViewProps {
  snapshot: AppSnapshot | null;
  metadata: AppMetadata;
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
  onOpenLogin,
  onLogout,
}: DashboardViewProps) {
  const [syncing, setSyncing] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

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

  if (!snapshot) {
    return (
      <Card title="Loading Dashboard">
        <p className="ui-card-subtitle">Connecting to background services...</p>
      </Card>
    );
  }

  const { health, nowPlaying, rateLimit, syncHistory } = snapshot;

  return (
    <div className="stack-md">
      {feedback && (
        <AlertBanner
          tone={feedback.tone}
          message={feedback.message}
          onDismiss={() => setFeedback(null)}
        />
      )}

      <NowPlayingCard
        nowPlaying={nowPlaying}
        sourceLabels={metadata.sourceLabels}
        authenticated={health.anilist.authenticated}
        syncing={syncing}
        onManualSync={handleManualSync}
      />

      <Card
        title="Integrations"
        subtitle="Live health of connected players and services"
        icon={<Activity size={18} />}
        action={
          <Button
            variant="secondary"
            size="sm"
            loading={reconnecting}
            icon={<RefreshCw size={14} />}
            onClick={handleReconnect}
          >
            Reconnect
          </Button>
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

      {syncHistory.length > 0 && (
        <Card
          title="Recent Sync Activity"
          subtitle="Episodes updated in this session"
          icon={<History size={18} />}
        >
          <div className="stack-sm">
            {syncHistory.slice(0, 5).map((item) => (
              <div key={item.id} className="history-row">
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
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
