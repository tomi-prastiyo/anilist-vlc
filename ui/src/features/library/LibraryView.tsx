import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Clock,
  ExternalLink,
  Film,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Star,
} from 'lucide-react';
import { desktopClient, isDesktopRuntime } from '../../services/desktopClient';
import { formatScoreDisplay, HIYORI_ASSETS } from '../../shared';
import type {
  MediaListStatus,
  ScoreFormat,
  UserMediaListEntry,
} from '../../shared';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { QuickRatingModal } from './QuickRatingModal';

interface LibraryViewProps {
  authenticated: boolean;
  hiyoriThemeEnabled: boolean;
  onOpenLogin: () => void;
}

type FilterTab = 'WATCHING' | 'PLANNING' | 'PAUSED' | 'COMPLETED' | 'ALL';

const FILTER_TABS: readonly { id: FilterTab; label: string }[] = [
  { id: 'WATCHING', label: 'Watching' },
  { id: 'PLANNING', label: 'Planning' },
  { id: 'PAUSED', label: 'Paused' },
  { id: 'COMPLETED', label: 'Completed' },
  { id: 'ALL', label: 'All' },
];

const STATUS_OPTIONS: readonly { value: MediaListStatus; label: string }[] = [
  { value: 'CURRENT', label: 'Watching' },
  { value: 'REPEATING', label: 'Rewatching' },
  { value: 'PLANNING', label: 'Planning' },
  { value: 'PAUSED', label: 'Paused' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'DROPPED', label: 'Dropped' },
];

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

function matchesTab(entry: UserMediaListEntry, tab: FilterTab): boolean {
  if (tab === 'ALL') return true;
  if (tab === 'WATCHING') {
    return entry.status === 'CURRENT' || entry.status === 'REPEATING';
  }
  return entry.status === tab;
}

export function LibraryView({
  authenticated,
  hiyoriThemeEnabled,
  onOpenLogin,
}: LibraryViewProps) {
  const [entries, setEntries] = useState<UserMediaListEntry[]>([]);
  const [scoreFormat, setScoreFormat] = useState<ScoreFormat>('POINT_10');
  const [activeTab, setActiveTab] = useState<FilterTab>('WATCHING');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);
  const [ratingTarget, setRatingTarget] = useState<UserMediaListEntry | null>(
    null,
  );

  const loadLibrary = useCallback(
    async (forceRefresh = false) => {
      if (!authenticated || !isDesktopRuntime()) return;
      setLoading(true);
      setFeedback(null);
      try {
        const res = await desktopClient.getUserLibrary(forceRefresh);
        setEntries(res.entries);
        setScoreFormat(res.scoreFormat);
      } catch (err) {
        setFeedback({
          tone: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Failed to load AniList library.',
        });
      } finally {
        setLoading(false);
      }
    },
    [authenticated],
  );

  useEffect(() => {
    if (authenticated) {
      void loadLibrary(false);
    }
  }, [authenticated, loadLibrary]);

  const counts = useMemo(() => {
    const out: Record<FilterTab, number> = {
      WATCHING: 0,
      PLANNING: 0,
      PAUSED: 0,
      COMPLETED: 0,
      ALL: entries.length,
    };
    for (const entry of entries) {
      if (entry.status === 'CURRENT' || entry.status === 'REPEATING') {
        out.WATCHING += 1;
      } else if (entry.status === 'PLANNING') {
        out.PLANNING += 1;
      } else if (entry.status === 'PAUSED') {
        out.PAUSED += 1;
      } else if (entry.status === 'COMPLETED') {
        out.COMPLETED += 1;
      }
    }
    return out;
  }, [entries]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (!matchesTab(entry, activeTab)) return false;
      if (!needle) return true;
      return (
        entry.media.title.toLowerCase().includes(needle) ||
        (entry.media.englishTitle?.toLowerCase().includes(needle) ?? false) ||
        (entry.media.nativeTitle?.toLowerCase().includes(needle) ?? false)
      );
    });
  }, [entries, activeTab, query]);

  const applyUpdatedEntry = (updated: UserMediaListEntry) => {
    setEntries((prev) =>
      prev.map((e) => (e.mediaId === updated.mediaId ? updated : e)),
    );
  };

  const handleIncrement = async (entry: UserMediaListEntry) => {
    if (!isDesktopRuntime()) return;
    const total = entry.media.episodes ?? 0;
    const nextEp =
      total > 0 ? Math.min(total, entry.progress + 1) : entry.progress + 1;
    if (nextEp === entry.progress) return;

    setBusyId(entry.mediaId);
    setFeedback(null);
    try {
      const updated = await desktopClient.updateLibraryEntry({
        mediaId: entry.mediaId,
        progress: nextEp,
      });
      applyUpdatedEntry(updated);
      if (
        updated.status === 'COMPLETED' &&
        entry.status !== 'COMPLETED'
      ) {
        setFeedback({
          tone: 'success',
          message: `Completed ${updated.media.title}!`,
        });
        setRatingTarget(updated);
      } else {
        setFeedback({
          tone: 'success',
          message: `Updated ${updated.media.title} to Episode ${updated.progress}.`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        message:
          err instanceof Error ? err.message : 'Failed to update episode.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusChange = async (
    entry: UserMediaListEntry,
    status: MediaListStatus,
  ) => {
    if (!isDesktopRuntime() || entry.status === status) return;
    setBusyId(entry.mediaId);
    setFeedback(null);
    try {
      const updated = await desktopClient.updateLibraryEntry({
        mediaId: entry.mediaId,
        status,
      });
      applyUpdatedEntry(updated);
      if (status === 'COMPLETED' && entry.status !== 'COMPLETED') {
        setRatingTarget(updated);
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to update status.',
      });
    } finally {
      setBusyId(null);
    }
  };

  if (!authenticated) {
    return (
      <Card
        title="My Library"
        subtitle="Your AniList reading & watching shelves"
        icon={<BookOpen size={18} />}
      >
        <div className="hiyori-idle-layout">
          {hiyoriThemeEnabled && (
            <div className="hiyori-idle-frame">
              <img
                src={HIYORI_ASSETS.library}
                alt="Hiyori Shiina in the library"
                className="hiyori-idle-library-img"
              />
            </div>
          )}
          <div className="hiyori-idle-content">
            <div className="hiyori-idle-quote">
              <BookOpen size={15} />
              <span>Sign in to browse your personal anime shelves.</span>
            </div>
            <p className="ui-card-subtitle">
              Track Watching progress, check next episode countdowns, increment
              episodes with one click, and rate finished series.
            </p>
            <div>
              <Button
                variant="primary"
                size="sm"
                icon={<KeyRound size={14} />}
                onClick={onOpenLogin}
              >
                Sign In with AniList
              </Button>
            </div>
          </div>
        </div>
      </Card>
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);

  return (
    <div className="stack-md">
      {feedback && (
        <AlertBanner
          tone={feedback.tone}
          message={feedback.message}
          onDismiss={() => setFeedback(null)}
        />
      )}

      <Card
        title="My Library"
        subtitle="Manage your AniList shelves, airing schedule, and quick ratings"
        icon={<BookOpen size={18} />}
        action={
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            icon={<RefreshCw size={14} />}
            onClick={() => void loadLibrary(true)}
          >
            Refresh
          </Button>
        }
      >
        <div className="stack-md">
          <div className="library-toolbar">
            <div className="library-filter-tabs" role="tablist">
              {FILTER_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={`library-filter-tab ${activeTab === tab.id ? 'active' : ''}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <span>{tab.label}</span>
                  <span className="library-filter-count">{counts[tab.id]}</span>
                </button>
              ))}
            </div>

            <div className="library-search-wrap">
              <Search size={14} className="library-search-icon" />
              <input
                type="text"
                className="ui-input library-search-input"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                placeholder="Filter anime..."
              />
            </div>
          </div>

          {loading && entries.length === 0 ? (
            <p className="ui-card-subtitle">Loading your AniList library...</p>
          ) : filtered.length === 0 ? (
            <p className="override-empty">
              No anime found in this shelf matching your filter.
            </p>
          ) : (
            <div className="library-grid">
              {filtered.map((entry) => {
                const total = entry.media.episodes;
                const canIncrement = !total || total <= 0 || entry.progress < total;
                const airing = entry.media.nextAiringEpisode;
                const untilSec = airing
                  ? airing.airingAt > nowSec
                    ? airing.airingAt - nowSec
                    : airing.timeUntilAiring
                  : 0;
                const isBusy = busyId === entry.mediaId;

                return (
                  <article key={entry.mediaId} className="library-card">
                    <div className="library-card-top">
                      {entry.media.coverImage ? (
                        <img
                          src={entry.media.coverImage}
                          alt={entry.media.title}
                          className="library-card-cover"
                        />
                      ) : (
                        <div className="library-card-cover override-result-placeholder">
                          <Film size={18} />
                        </div>
                      )}
                      <div className="library-card-info">
                        <button
                          type="button"
                          className="library-card-title"
                          title={entry.media.title}
                          onClick={() =>
                            void desktopClient.openExternalUrl(
                              entry.media.siteUrl,
                            )
                          }
                        >
                          <span>{entry.media.title}</span>
                          <ExternalLink size={11} />
                        </button>

                        <div className="library-card-meta">
                          {entry.media.format && (
                            <span className="meta-chip">{entry.media.format}</span>
                          )}
                          {airing && untilSec > 0 && (
                            <span className="library-airing-pill">
                              <Clock size={11} />
                              Ep {airing.episode} in {formatCountdown(untilSec)}
                            </span>
                          )}
                        </div>

                        <ProgressBar
                          value={entry.progress}
                          max={total && total > 0 ? total : Math.max(entry.progress, 12)}
                          tone={
                            entry.status === 'COMPLETED' ? 'success' : 'accent'
                          }
                          label={`Ep ${entry.progress}${total ? ` / ${total}` : ''}`}
                          rightLabel={
                            total && total > 0
                              ? `${Math.round((entry.progress / total) * 100)}%`
                              : 'Ongoing'
                          }
                        />
                      </div>
                    </div>

                    <div className="library-card-actions">
                      <select
                        aria-label={`Status for ${entry.media.title}`}
                        className="library-status-select"
                        value={entry.status}
                        disabled={isBusy}
                        onChange={(e) =>
                          void handleStatusChange(
                            entry,
                            e.currentTarget.value as MediaListStatus,
                          )
                        }
                      >
                        {STATUS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        className="library-score-btn"
                        disabled={isBusy}
                        onClick={() => setRatingTarget(entry)}
                      >
                        <Star size={12} />
                        <span>
                          {formatScoreDisplay(entry.scoreRaw, scoreFormat)}
                        </span>
                      </button>

                      {canIncrement && (
                        <Button
                          variant="primary"
                          size="sm"
                          loading={isBusy}
                          icon={<Plus size={13} />}
                          onClick={() => void handleIncrement(entry)}
                        >
                          1 Ep
                        </Button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </Card>

      <QuickRatingModal
        open={ratingTarget !== null}
        mediaId={ratingTarget?.mediaId ?? null}
        title={ratingTarget?.media.title ?? ''}
        initialScoreRaw={ratingTarget?.scoreRaw}
        scoreFormat={scoreFormat}
        onClose={() => setRatingTarget(null)}
        onSaved={(updated) => {
          applyUpdatedEntry(updated);
          setFeedback({
            tone: 'success',
            message: `Saved score for ${updated.media.title}: ${formatScoreDisplay(updated.scoreRaw, scoreFormat)}.`,
          });
        }}
      />
    </div>
  );
}
