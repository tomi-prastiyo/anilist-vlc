import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Globe,
  Image as ImageIcon,
  Laptop,
  Link2,
  MessageSquare,
  Monitor,
  MonitorPlay,
  Moon,
  PlugZap,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { useSettings } from '../../hooks/useSettings';
import { desktopClient, isDesktopRuntime } from '../../services/desktopClient';
import {
  compressBackdropImage,
  HIYORI_ASSETS,
  HIYORI_BACKDROPS,
} from '../../shared';
import type {
  AppMetadata,
  HiyoriThemeMode,
  HiyoriVisualPrefs,
  TitleMappingRule,
} from '../../shared';
import { AniListCredentialsFields } from '../../components/forms/AniListCredentialsFields';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { AniListIcon } from '../../components/ui/AniListIcon';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { FormField } from '../../components/ui/FormField';

interface SettingsViewProps {
  metadata: AppMetadata;
  visualPrefs: HiyoriVisualPrefs;
  onUpdateVisualPrefs: (patch: Partial<HiyoriVisualPrefs>) => void;
}

const THEME_MODES: readonly {
  id: HiyoriThemeMode;
  label: string;
  icon: typeof Sun;
}[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
];

export function SettingsView({
  metadata,
  visualPrefs,
  onUpdateVisualPrefs,
}: SettingsViewProps) {
  const {
    form,
    errors,
    saving,
    testingVlc,
    vlcTestResult,
    saveMessage,
    saveError,
    setField,
    saveSettings,
    testVlcConnection,
  } = useSettings(metadata);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [mappings, setMappings] = useState<TitleMappingRule[]>([]);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [autostartEnabled, setAutostartEnabled] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [autostartError, setAutostartError] = useState<string | null>(null);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    void desktopClient
      .listTitleMappings()
      .then((rules) => setMappings(rules))
      .catch(() => {});
    void desktopClient
      .getAutostartEnabled()
      .then((enabled) => setAutostartEnabled(enabled))
      .catch(() => {});
  }, []);

  const handleToggleAutostart = async (next: boolean) => {
    if (!isDesktopRuntime()) return;
    setAutostartBusy(true);
    setAutostartError(null);
    try {
      const updated = await desktopClient.setAutostartEnabled(next);
      setAutostartEnabled(updated);
    } catch (err) {
      setAutostartError(
        err instanceof Error
          ? err.message
          : 'Failed to update Windows startup preference.',
      );
    } finally {
      setAutostartBusy(false);
    }
  };

  const handleUploadBackdrop = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    try {
      const dataUrl = await compressBackdropImage(file);
      onUpdateVisualPrefs({
        customBackdropDataUrl: dataUrl,
        backdropId: 'custom',
      });
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Failed to load custom backdrop.',
      );
    }
  };

  const handleRemoveCustomBackdrop = () => {
    onUpdateVisualPrefs({
      customBackdropDataUrl: null,
      backdropId:
        visualPrefs.backdropId === 'custom'
          ? 'ln-stand'
          : visualPrefs.backdropId,
    });
  };

  const handleDeleteMapping = async (key: string) => {
    if (!isDesktopRuntime()) return;
    setDeletingKey(key);
    try {
      const next = await desktopClient.deleteTitleMapping(key);
      setMappings(next);
    } finally {
      setDeletingKey(null);
    }
  };

  const { defaults, limits } = metadata;

  return (
    <div className="stack-md">
      {visualPrefs.hiyoriThemeEnabled && (
        <section className="hiyori-settings-banner" aria-label="Hiyori Shiina Theme">
          <img
            src={HIYORI_ASSETS.sunset}
            alt=""
            className="hiyori-settings-banner-art"
            aria-hidden="true"
          />
          <div className="hiyori-settings-banner-scrim" aria-hidden="true" />
          <div className="hiyori-settings-banner-body">
            <h2>Library &amp; Sync Settings</h2>
            <p>Appearance, backdrop artwork, and playback preferences</p>
          </div>
        </section>
      )}

      {saveMessage && <AlertBanner tone="success" message={saveMessage} />}
      {saveError && <AlertBanner tone="error" message={saveError} />}

      <Card
        title="Appearance"
        subtitle="Color mode, backdrop artwork, and subtle visual preferences"
        icon={<ImageIcon size={18} />}
      >
        <div className="stack-md">
          {uploadError && (
            <AlertBanner
              tone="error"
              message={uploadError}
              onDismiss={() => setUploadError(null)}
            />
          )}

          <div className="ui-field">
            <span className="ui-field-label">Color Mode</span>
            <div
              className="theme-segmented"
              role="radiogroup"
              aria-label="Color Mode"
            >
              {THEME_MODES.map((mode) => {
                const Icon = mode.icon;
                const active = visualPrefs.themeMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`theme-segment-btn ${active ? 'active' : ''}`}
                    onClick={() => onUpdateVisualPrefs({ themeMode: mode.id })}
                  >
                    <Icon size={14} />
                    <span>{mode.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <label className="toggle-row">
            <span>
              Enable Hiyori Shiina Theme (backdrops, artwork &amp; petals)
            </span>
            <input
              type="checkbox"
              checked={visualPrefs.hiyoriThemeEnabled}
              onChange={(e) =>
                onUpdateVisualPrefs({
                  hiyoriThemeEnabled: e.currentTarget.checked,
                })
              }
            />
          </label>

          {visualPrefs.hiyoriThemeEnabled && (
            <>
              <div
                className="hiyori-gallery-grid"
                role="radiogroup"
                aria-label="Hiyori Theme Backdrop"
              >
            {HIYORI_BACKDROPS.map((opt) => {
              const active = visualPrefs.backdropId === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`hiyori-gallery-option ${active ? 'active' : ''}`}
                  onClick={() => onUpdateVisualPrefs({ backdropId: opt.id })}
                >
                  <div className="hiyori-gallery-thumb-wrap">
                    <img
                      src={opt.src}
                      alt={opt.label}
                      style={{ objectPosition: opt.thumbPosition }}
                      className={`hiyori-gallery-thumb hiyori-gallery-thumb--${opt.variant}`}
                    />
                    {active && (
                      <span className="hiyori-gallery-check" aria-hidden="true">
                        <Check size={12} />
                      </span>
                    )}
                  </div>
                  <div className="hiyori-gallery-meta">
                    <span className="hiyori-gallery-label">{opt.label}</span>
                    <span className="hiyori-gallery-sub">{opt.subtitle}</span>
                  </div>
                </button>
              );
            })}

            <div
              className={`hiyori-gallery-option hiyori-custom-tile ${visualPrefs.backdropId === 'custom' ? 'active' : ''}`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  void handleUploadBackdrop(file);
                }}
              />
              {visualPrefs.customBackdropDataUrl ? (
                <button
                  type="button"
                  className="hiyori-custom-select-btn"
                  onClick={() => onUpdateVisualPrefs({ backdropId: 'custom' })}
                >
                  <div className="hiyori-gallery-thumb-wrap">
                    <img
                      src={visualPrefs.customBackdropDataUrl}
                      alt="Custom Backdrop"
                      className="hiyori-gallery-thumb"
                    />
                    {visualPrefs.backdropId === 'custom' && (
                      <span className="hiyori-gallery-check" aria-hidden="true">
                        <Check size={12} />
                      </span>
                    )}
                  </div>
                </button>
              ) : (
                <button
                  type="button"
                  className="hiyori-custom-upload-area"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={18} />
                  <span>Upload</span>
                </button>
              )}
              <div className="hiyori-custom-meta">
                <div className="hiyori-gallery-meta">
                  <span className="hiyori-gallery-label">Custom Image</span>
                  <span className="hiyori-gallery-sub">Local artwork</span>
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    className="mini-icon-btn"
                    title="Choose custom image"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={12} />
                  </button>
                  {visualPrefs.customBackdropDataUrl && (
                    <button
                      type="button"
                      className="mini-icon-btn mini-icon-btn--danger"
                      title="Remove custom image"
                      onClick={handleRemoveCustomBackdrop}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="grid-2">
            <div className="ui-field">
              <div className="row-between">
                <label htmlFor="backdrop-opacity-range" className="ui-field-label">
                  Backdrop Opacity
                </label>
                <span className="ui-field-hint">
                  {Math.round(visualPrefs.backdropOpacity * 100)}%
                </span>
              </div>
              <input
                id="backdrop-opacity-range"
                type="range"
                className="hiyori-range"
                min={0.1}
                max={0.6}
                step={0.02}
                value={visualPrefs.backdropOpacity}
                onChange={(e) =>
                  onUpdateVisualPrefs({
                    backdropOpacity: Number(e.currentTarget.value),
                  })
                }
              />
            </div>

            <label className="toggle-row">
              <span>Drifting Sakura Petals</span>
              <input
                type="checkbox"
                checked={visualPrefs.sakuraPetalsEnabled}
                onChange={(e) =>
                  onUpdateVisualPrefs({
                    sakuraPetalsEnabled: e.target.checked,
                  })
                }
              />
            </label>
          </div>
            </>
          )}
        </div>
      </Card>

      <Card
        title="Custom Title Mappings"
        subtitle="Saved manual anime overrides and episode offsets"
        icon={<Link2 size={18} />}
      >
        {mappings.length === 0 ? (
          <p className="ui-card-subtitle">
            No custom mappings yet. Use &ldquo;Fix Match&rdquo; on the Now
            Playing card to override a title or set an Episode Offset.
          </p>
        ) : (
          <div className="stack-sm">
            {mappings.map((rule) => (
              <div key={rule.key} className="mapping-row">
                <div className="history-row-left">
                  {rule.coverImage && (
                    <img
                      src={rule.coverImage}
                      alt=""
                      className="history-row-thumb"
                    />
                  )}
                  <div className="history-row-copy">
                    <span className="history-row-title">
                      {rule.displayTitle} → {rule.mediaTitle}
                    </span>
                    <span className="history-row-meta">
                      AniList ID {rule.mediaId}
                      {rule.episodeOffset !== 0
                        ? ` · Offset ${rule.episodeOffset > 0 ? `+${rule.episodeOffset}` : rule.episodeOffset}`
                        : ''}
                    </span>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  loading={deletingKey === rule.key}
                  icon={<Trash2 size={13} />}
                  onClick={() => void handleDeleteMapping(rule.key)}
                >
                  Delete
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title="Desktop &amp; Startup"
        subtitle="Windows launch behavior and sync notifications"
        icon={<Laptop size={18} />}
      >
        <div className="stack-sm">
          {autostartError && (
            <AlertBanner
              tone="error"
              message={autostartError}
              onDismiss={() => setAutostartError(null)}
            />
          )}
          <label className="toggle-row">
            <span>Launch on Windows startup (minimized to tray)</span>
            <input
              type="checkbox"
              disabled={autostartBusy}
              checked={autostartEnabled}
              onChange={(e) => void handleToggleAutostart(e.currentTarget.checked)}
            />
          </label>
          <label className="toggle-row">
            <span>Start minimized to system tray</span>
            <input
              type="checkbox"
              checked={form.startMinimized}
              onChange={(e) => setField('startMinimized', e.currentTarget.checked)}
            />
          </label>
          <label className="toggle-row">
            <span>Show Windows notification when episode syncs</span>
            <input
              type="checkbox"
              checked={form.notifyOnSync}
              onChange={(e) => setField('notifyOnSync', e.currentTarget.checked)}
            />
          </label>
        </div>
      </Card>

      <Card
        title="VLC Media Player"
        subtitle="Configure VLC HTTP Web Interface credentials"
        icon={<MonitorPlay size={18} />}
        action={
          <Button
            variant="secondary"
            size="sm"
            loading={testingVlc}
            icon={<PlugZap size={14} />}
            onClick={testVlcConnection}
          >
            Test Connection
          </Button>
        }
      >
        <div className="stack-sm">
          {vlcTestResult && (
            <AlertBanner
              tone={vlcTestResult.ok ? 'success' : 'warning'}
              message={vlcTestResult.message}
            />
          )}
          <div className="grid-2">
            <FormField
              label="Host"
              value={form.vlcHost}
              onChange={(v) => setField('vlcHost', v)}
              placeholder={defaults.vlcHost}
            />
            <FormField
              label="HTTP Port"
              type="number"
              min={limits.portMin}
              max={limits.portMax}
              value={form.vlcPort}
              onChange={(v) => setField('vlcPort', v)}
              error={errors.vlcPort}
              placeholder={String(defaults.vlcPort)}
            />
          </div>
          <FormField
            label="HTTP Password"
            type="password"
            value={form.vlcPassword}
            onChange={(v) => setField('vlcPassword', v)}
            placeholder="VLC Lua HTTP password"
          />
        </div>
      </Card>

      <Card
        title="Other Video Players"
        subtitle="MPC-HC / MPC-BE, mpv, PotPlayer, Windows Media Player, and more"
        icon={<MonitorPlay size={18} />}
      >
        <div className="stack-sm">
          <label className="toggle-row">
            <span>
              Windows Native Players (PotPlayer, Media Player, Movies &amp; TV,
              KMPlayer, GOM)
            </span>
            <input
              type="checkbox"
              checked={form.desktopPlayersEnabled}
              onChange={(e) =>
                setField('desktopPlayersEnabled', e.currentTarget.checked)
              }
            />
          </label>

          <label className="toggle-row">
            <span>MPC-HC / MPC-BE Web Interface</span>
            <input
              type="checkbox"
              checked={form.mpcEnabled}
              onChange={(e) => setField('mpcEnabled', e.currentTarget.checked)}
            />
          </label>
          {form.mpcEnabled && (
            <div className="grid-2">
              <FormField
                label="MPC Host"
                value={form.mpcHost}
                onChange={(v) => setField('mpcHost', v)}
                placeholder={defaults.mpcHost}
              />
              <FormField
                label="MPC Web UI Port"
                type="number"
                min={limits.portMin}
                max={limits.portMax}
                value={form.mpcPort}
                onChange={(v) => setField('mpcPort', v)}
                error={errors.mpcPort}
                placeholder={String(defaults.mpcPort)}
                hint="Enable Web Interface in MPC Options → Player → Web Interface."
              />
            </div>
          )}

          <label className="toggle-row">
            <span>mpv / mpv.net JSON IPC</span>
            <input
              type="checkbox"
              checked={form.mpvEnabled}
              onChange={(e) => setField('mpvEnabled', e.currentTarget.checked)}
            />
          </label>
          {form.mpvEnabled && (
            <FormField
              label="IPC Pipe / Socket Path"
              value={form.mpvIpcPath}
              onChange={(v) => setField('mpvIpcPath', v)}
              placeholder={defaults.mpvIpcPath}
              hint="Add input-ipc-server=\\.\pipe\mpvsocket to mpv.conf for exact auto-sync."
            />
          )}
        </div>
      </Card>

      <Card
        title="Sync & Extension Preferences"
        subtitle="Control auto-sync threshold and local extension port"
        icon={<Globe size={18} />}
      >
        <div className="grid-2">
          <FormField
            label="Auto-Sync Threshold (%)"
            type="number"
            min={limits.minSyncThresholdPercent}
            max={limits.maxSyncThresholdPercent}
            value={form.thresholdPercent}
            onChange={(v) => setField('thresholdPercent', v)}
            error={errors.thresholdPercent}
            hint="Episode marks as watched once playback passes this percentage."
          />
          <FormField
            label="Polling Interval (seconds)"
            type="number"
            min={limits.minPollIntervalMs / 1000}
            max={limits.maxPollIntervalMs / 1000}
            value={form.pollIntervalSeconds}
            onChange={(v) => setField('pollIntervalSeconds', v)}
            error={errors.pollIntervalSeconds}
            hint="How often VLC playback is checked."
          />
        </div>
        <div style={{ marginTop: 10 }}>
          <FormField
            label="Web Extension Server Port"
            type="number"
            min={limits.portMin}
            max={limits.portMax}
            value={form.webPort}
            onChange={(v) => setField('webPort', v)}
            error={errors.webPort}
            hint="Must match the port configured in the Chrome Extension popup."
          />
        </div>
      </Card>

      <Card
        title="Discord Rich Presence"
        subtitle="Display currently watching anime on your Discord profile"
        icon={<MessageSquare size={18} />}
      >
        <div className="stack-sm">
          <label className="toggle-row">
            <span>Enable Discord Rich Presence</span>
            <input
              type="checkbox"
              checked={form.discordEnabled}
              onChange={(e) => setField('discordEnabled', e.target.checked)}
            />
          </label>
          <FormField
            label="Discord Application Client ID"
            value={form.discordClientId}
            onChange={(v) => setField('discordClientId', v)}
            placeholder="Discord App Client ID"
            hint="Optional if configured via environment variables."
          />
        </div>
      </Card>

      <Card
        title="AniList OAuth App"
        subtitle="Public Client ID and localhost callback URL for Implicit Grant sign in"
        icon={<AniListIcon size={18} />}
      >
        <AniListCredentialsFields
          clientId={form.anilistClientId}
          defaultClientId={defaults.defaultClientId}
          webPort={Number(form.webPort) || defaults.webSyncPort}
          authCallbackPath={defaults.authCallbackPath}
          onClientIdChange={(v) => setField('anilistClientId', v)}
        />
      </Card>

      <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
        <Button
          variant="primary"
          loading={saving}
          icon={<Check size={16} />}
          onClick={saveSettings}
        >
          Save Changes
        </Button>
      </div>
    </div>
  );
}
