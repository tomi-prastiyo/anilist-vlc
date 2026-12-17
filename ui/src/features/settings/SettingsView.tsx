import {
  Check,
  Globe,
  Image as ImageIcon,
  MessageSquare,
  MonitorPlay,
  PlugZap,
} from 'lucide-react';
import { useSettings } from '../../hooks/useSettings';
import type { AppMetadata } from '../../shared';
import {
  HIYORI_ASSETS,
  HIYORI_BACKDROPS,
  type HiyoriBackdropId,
} from '../../shared/hiyoriTheme';
import { AniListCredentialsFields } from '../../components/forms/AniListCredentialsFields';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { AniListIcon } from '../../components/ui/AniListIcon';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { FormField } from '../../components/ui/FormField';

interface SettingsViewProps {
  metadata: AppMetadata;
  backdropId: HiyoriBackdropId;
  onSelectBackdrop: (id: HiyoriBackdropId) => void;
}

export function SettingsView({
  metadata,
  backdropId,
  onSelectBackdrop,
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

  const { defaults, limits } = metadata;

  return (
    <div className="stack-md">
      <section className="hiyori-settings-banner" aria-label="Hiyori Shiina Theme">
        <img
          src={HIYORI_ASSETS.sunset}
          alt=""
          className="hiyori-settings-banner-art"
          aria-hidden="true"
        />
        <div className="hiyori-settings-banner-scrim" aria-hidden="true" />
        <div className="hiyori-settings-banner-body">
          <span className="theme-tag">Hiyori Shiina Theme</span>
          <h2>Library &amp; Sync Settings</h2>
          <p>Customize your Hiyori Shiina backdrop and sync preferences</p>
        </div>
      </section>

      {saveMessage && <AlertBanner tone="success" message={saveMessage} />}
      {saveError && <AlertBanner tone="error" message={saveError} />}

      <Card
        title="Hiyori Theme Backdrop"
        subtitle="Choose which official Hiyori Shiina illustration decorates the background"
        icon={<ImageIcon size={18} />}
      >
        <div
          className="hiyori-gallery-grid"
          role="radiogroup"
          aria-label="Hiyori Theme Backdrop"
        >
          {HIYORI_BACKDROPS.map((opt) => {
            const active = opt.id === backdropId;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`hiyori-gallery-option ${active ? 'active' : ''}`}
                onClick={() => onSelectBackdrop(opt.id)}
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
