import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Film, Search } from 'lucide-react';
import { desktopClient, isDesktopRuntime } from '../../services/desktopClient';
import type { AppSnapshot, MediaInfo, NowPlayingState } from '../../shared';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';

interface AnimeOverrideModalProps {
  open: boolean;
  nowPlaying: NowPlayingState | null;
  onClose: () => void;
  onApplied: (snapshot: AppSnapshot, summary: string) => void;
}

interface OverrideSession {
  parsedTitle: string;
  rawTitle: string;
  initialMedia: MediaInfo | null;
  rawEpisode: number | null;
}

const OFFSET_PRESETS = [0, -12, -24, 12];

export function AnimeOverrideModal({
  open,
  nowPlaying,
  onClose,
  onApplied,
}: AnimeOverrideModalProps) {
  const [session, setSession] = useState<OverrideSession | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaInfo[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [offsetText, setOffsetText] = useState('0');
  const [rememberMapping, setRememberMapping] = useState(true);
  const [searching, setSearching] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const latestNowPlayingRef = useRef<NowPlayingState | null>(nowPlaying);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    latestNowPlayingRef.current = nowPlaying;
  }, [nowPlaying]);

  const runSearch = useCallback(async (searchText: string) => {
    const seq = ++searchSeqRef.current;
    const trimmed = searchText.trim();
    if (!trimmed || !isDesktopRuntime()) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const items = await desktopClient.searchAniListMedia(trimmed);
      if (seq !== searchSeqRef.current) return;
      setResults(items);
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      setError(
        err instanceof Error ? err.message : 'Failed to search AniList.',
      );
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) {
      searchSeqRef.current += 1;
      setSession(null);
      setSearching(false);
      setApplying(false);
      setError(null);
      return;
    }
    const np = latestNowPlayingRef.current;
    if (!np) return;
    const initialQuery = np.parsedTitle || np.rawTitle;
    const rawEpisode =
      np.episode !== null ? np.episode - (np.episodeOffset ?? 0) : null;
    setSession({
      parsedTitle: np.parsedTitle,
      rawTitle: np.rawTitle,
      initialMedia: np.media ?? null,
      rawEpisode,
    });
    setQuery(initialQuery);
    setResults([]);
    setSelectedId(np.media?.id ?? null);
    setOffsetText(String(np.episodeOffset ?? 0));
    setRememberMapping(true);
    setError(null);
    void runSearch(initialQuery);
  }, [open, runSearch]);

  if (!open || !session) return null;

  const playbackStopped = nowPlaying === null;
  const activeTitle = session.parsedTitle || session.rawTitle;

  const parsedOffset = Number(offsetText);
  const validOffset = Number.isInteger(parsedOffset)
    ? Math.max(-2000, Math.min(2000, parsedOffset))
    : 0;
  const rawEpisode =
    nowPlaying &&
    nowPlaying.parsedTitle === session.parsedTitle &&
    nowPlaying.episode !== null
      ? nowPlaying.episode - (nowPlaying.episodeOffset ?? 0)
      : session.rawEpisode;
  const previewEpisode = rawEpisode !== null ? rawEpisode + validOffset : null;
  const previewInvalid = previewEpisode !== null && previewEpisode < 1;

  const selectedMedia =
    results.find((m) => m.id === selectedId) ??
    (session.initialMedia?.id === selectedId
      ? session.initialMedia
      : undefined);

  const handleApply = async () => {
    if (selectedId === null || playbackStopped || !isDesktopRuntime()) return;
    setApplying(true);
    setError(null);
    try {
      const snapshot = await desktopClient.overrideCurrentMedia(
        selectedId,
        validOffset,
        rememberMapping,
      );
      const label = selectedMedia?.title || `ID ${selectedId}`;
      onApplied(
        snapshot,
        rememberMapping
          ? `Mapped "${activeTitle}" to ${label}${validOffset ? ` (offset ${validOffset > 0 ? `+${validOffset}` : validOffset})` : ''}.`
          : `Updated active match to ${label} for this episode.`,
      );
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to apply override.',
      );
    } finally {
      setApplying(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Fix Anime Match"
      subtitle={`Detected: ${activeTitle}`}
      maxWidth={560}
    >
      <div className="stack-sm">
        {playbackStopped && (
          <AlertBanner
            tone="warning"
            message="Playback stopped. Resume playing to apply this match."
          />
        )}
        {error && <AlertBanner tone="error" message={error} />}

        <form
          className="override-search-row"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query);
          }}
        >
          <input
            type="text"
            className="ui-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search AniList title..."
          />
          <Button
            type="submit"
            variant="secondary"
            loading={searching}
            icon={<Search size={14} />}
          >
            Search
          </Button>
        </form>

        <div className="override-results" role="listbox" aria-label="AniList search results">
          {results.length === 0 && !searching ? (
            <p className="override-empty">
              No results yet. Try searching by Romaji, English, or Japanese title.
            </p>
          ) : (
            results.map((item) => {
              const isSelected = item.id === selectedId;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`override-result-row ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelectedId(item.id)}
                >
                  {item.coverImage ? (
                    <img
                      src={item.coverImage}
                      alt=""
                      className="override-result-cover"
                    />
                  ) : (
                    <div className="override-result-cover override-result-placeholder">
                      <Film size={16} />
                    </div>
                  )}
                  <div className="override-result-text">
                    <span className="override-result-title">{item.title}</span>
                    {item.englishTitle && item.englishTitle !== item.title && (
                      <span className="override-result-sub">
                        {item.englishTitle}
                      </span>
                    )}
                    <span className="override-result-meta">
                      {[
                        item.format,
                        item.year,
                        item.episodes ? `${item.episodes} eps` : undefined,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                  {isSelected && (
                    <span className="override-result-check" aria-hidden="true">
                      <Check size={14} />
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="override-offset-box">
          <div className="override-offset-row">
            <label htmlFor="episode-offset-input" className="ui-field-label">
              Episode Offset
            </label>
            <input
              id="episode-offset-input"
              type="number"
              className="ui-input override-offset-input"
              min={-2000}
              max={2000}
              value={offsetText}
              onChange={(e) => setOffsetText(e.target.value)}
            />
            <div className="override-offset-presets">
              {OFFSET_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`offset-chip ${validOffset === preset ? 'active' : ''}`}
                  onClick={() => setOffsetText(String(preset))}
                >
                  {preset > 0 ? `+${preset}` : String(preset)}
                </button>
              ))}
            </div>
          </div>
          {rawEpisode !== null && (
            <p
              className={`ui-field-hint ${previewInvalid ? 'override-preview-warn' : ''}`}
            >
              {previewInvalid
                ? `Detected Ep ${rawEpisode} with offset ${validOffset} becomes Ep ${previewEpisode} (must be at least 1).`
                : `Preview: File Ep ${rawEpisode} → AniList Ep ${previewEpisode}`}
            </p>
          )}
        </div>

        <label className="toggle-row">
          <span>Remember mapping &amp; offset for this title</span>
          <input
            type="checkbox"
            checked={rememberMapping}
            onChange={(e) => setRememberMapping(e.target.checked)}
          />
        </label>

        <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={selectedId === null || previewInvalid || playbackStopped}
            loading={applying}
            icon={<Check size={14} />}
            onClick={handleApply}
          >
            Apply Match
          </Button>
        </div>
      </div>
    </Modal>
  );
}
