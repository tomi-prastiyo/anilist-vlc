import { useEffect, useState } from 'react';
import { Check, Star } from 'lucide-react';
import { desktopClient, isDesktopRuntime } from '../../services/desktopClient';
import type { ScoreFormat, UserMediaListEntry } from '../../shared';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';

interface QuickRatingModalProps {
  open: boolean;
  mediaId: number | null;
  title: string;
  initialScoreRaw?: number;
  scoreFormat: ScoreFormat;
  onClose: () => void;
  onSaved: (entry: UserMediaListEntry) => void;
}

const TEN_OPTIONS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
const FIVE_OPTIONS = [
  { label: '5 ★', raw: 100 },
  { label: '4 ★', raw: 80 },
  { label: '3 ★', raw: 60 },
  { label: '2 ★', raw: 40 },
  { label: '1 ★', raw: 20 },
];
const THREE_OPTIONS = [
  { label: 'Great', raw: 85 },
  { label: 'Okay', raw: 60 },
  { label: 'Poor', raw: 35 },
];

export function QuickRatingModal({
  open,
  mediaId,
  title,
  initialScoreRaw,
  scoreFormat,
  onClose,
  onSaved,
}: QuickRatingModalProps) {
  const [scoreRaw, setScoreRaw] = useState<number>(initialScoreRaw ?? 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setScoreRaw(initialScoreRaw ?? 0);
    setError(null);
  }, [open, initialScoreRaw, mediaId]);

  if (mediaId === null) return null;

  const handleSave = async (nextRaw: number) => {
    if (!isDesktopRuntime()) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await desktopClient.updateLibraryEntry({
        mediaId,
        scoreRaw: nextRaw,
      });
      onSaved(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save rating.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Rate Anime"
      subtitle={title}
      maxWidth={440}
    >
      <div className="stack-md">
        {error && <AlertBanner tone="error" message={error} />}

        {scoreFormat === 'POINT_100' && (
          <div className="ui-field">
            <div className="row-between">
              <label htmlFor="rating-100-range" className="ui-field-label">
                Score (0–100)
              </label>
              <span className="rating-value-badge">
                <Star size={13} />
                {scoreRaw > 0 ? scoreRaw : 'Unrated'}
              </span>
            </div>
            <input
              id="rating-100-range"
              type="range"
              className="hiyori-range"
              min={0}
              max={100}
              step={1}
              value={scoreRaw}
              onChange={(e) => setScoreRaw(Number(e.currentTarget.value))}
            />
          </div>
        )}

        {scoreFormat === 'POINT_10_DECIMAL' && (
          <div className="ui-field">
            <div className="row-between">
              <label htmlFor="rating-dec-range" className="ui-field-label">
                Score (0.0–10.0)
              </label>
              <span className="rating-value-badge">
                <Star size={13} />
                {scoreRaw > 0 ? (scoreRaw / 10).toFixed(1) : 'Unrated'}
              </span>
            </div>
            <input
              id="rating-dec-range"
              type="range"
              className="hiyori-range"
              min={0}
              max={100}
              step={1}
              value={scoreRaw}
              onChange={(e) => setScoreRaw(Number(e.currentTarget.value))}
            />
          </div>
        )}

        {(scoreFormat === 'POINT_10' || scoreFormat === 'UNKNOWN') && (
          <div className="rating-grid rating-grid--5">
            {TEN_OPTIONS.map((num) => {
              const raw = num * 10;
              const active = Math.round(scoreRaw / 10) === num;
              return (
                <button
                  key={num}
                  type="button"
                  className={`rating-pill ${active ? 'active' : ''}`}
                  onClick={() => setScoreRaw(raw)}
                >
                  {num}
                </button>
              );
            })}
          </div>
        )}

        {scoreFormat === 'POINT_5' && (
          <div className="rating-grid rating-grid--5">
            {FIVE_OPTIONS.map((opt) => {
              const active =
                scoreRaw > 0 && Math.abs(scoreRaw - opt.raw) <= 10;
              return (
                <button
                  key={opt.raw}
                  type="button"
                  className={`rating-pill ${active ? 'active' : ''}`}
                  onClick={() => setScoreRaw(opt.raw)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}

        {scoreFormat === 'POINT_3' && (
          <div className="rating-grid rating-grid--3">
            {THREE_OPTIONS.map((opt) => {
              const active =
                scoreRaw > 0 && Math.abs(scoreRaw - opt.raw) <= 15;
              return (
                <button
                  key={opt.raw}
                  type="button"
                  className={`rating-pill ${active ? 'active' : ''}`}
                  onClick={() => setScoreRaw(opt.raw)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}

        <div className="row-between">
          <Button
            variant="ghost"
            size="sm"
            disabled={saving || scoreRaw === 0}
            onClick={() => void handleSave(0)}
          >
            Clear Rating
          </Button>
          <div className="row-actions">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              icon={<Check size={14} />}
              onClick={() => void handleSave(scoreRaw)}
            >
              Save Score
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
