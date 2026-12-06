import { useCallback, useEffect, useState } from 'react';
import { ANILIST_ENDPOINTS, DEFAULTS } from '../shared';
import type { AppSettings, AppSettingsPatch, VlcTestResult } from '../shared';

export interface SettingsFormState {
  vlcHost: string;
  vlcPort: string;
  vlcPassword: string;
  discordEnabled: boolean;
  discordClientId: string;
  anilistClientId: string;
  anilistClientSecret: string;
  anilistRedirectUri: string;
  thresholdPercent: string;
  pollIntervalSeconds: string;
  webPort: string;
}

export type SettingsErrors = Partial<Record<keyof SettingsFormState, string>>;

function toFormState(settings: AppSettings): SettingsFormState {
  return {
    vlcHost: settings.vlc.host || DEFAULTS.VLC_HOST,
    vlcPort: String(settings.vlc.port || DEFAULTS.VLC_PORT),
    vlcPassword: settings.vlc.password || '',
    discordEnabled: settings.discord.enabled,
    discordClientId: settings.discord.clientId || '',
    anilistClientId: settings.anilist.clientId || '',
    anilistClientSecret: settings.anilist.clientSecret || '',
    anilistRedirectUri:
      settings.anilist.redirectUri || ANILIST_ENDPOINTS.DEFAULT_REDIRECT_URI,
    thresholdPercent: String(
      settings.sync.thresholdPercent || DEFAULTS.SYNC_THRESHOLD_PERCENT,
    ),
    pollIntervalSeconds: String(
      Math.round((settings.sync.pollIntervalMs || DEFAULTS.POLL_INTERVAL_MS) / 1000),
    ),
    webPort: String(settings.sync.webPort || DEFAULTS.WEB_SYNC_PORT),
  };
}

function validatePort(value: string): string | undefined {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return 'Enter a valid port between 1 and 65535.';
  }
  return undefined;
}

export function useSettings() {
  const [form, setForm] = useState<SettingsFormState>(() => ({
    vlcHost: DEFAULTS.VLC_HOST,
    vlcPort: String(DEFAULTS.VLC_PORT),
    vlcPassword: '',
    discordEnabled: true,
    discordClientId: '',
    anilistClientId: '',
    anilistClientSecret: '',
    anilistRedirectUri: ANILIST_ENDPOINTS.DEFAULT_REDIRECT_URI,
    thresholdPercent: String(DEFAULTS.SYNC_THRESHOLD_PERCENT),
    pollIntervalSeconds: String(DEFAULTS.POLL_INTERVAL_MS / 1000),
    webPort: String(DEFAULTS.WEB_SYNC_PORT),
  }));
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [saving, setSaving] = useState(false);
  const [testingVlc, setTestingVlc] = useState(false);
  const [vlcTestResult, setVlcTestResult] = useState<VlcTestResult | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!window.api) return;
    try {
      const cfg = await window.api.getConfig();
      setForm(toFormState(cfg));
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Failed to load settings.',
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setField = useCallback(
    <K extends keyof SettingsFormState>(key: K, value: SettingsFormState[K]) => {
      setForm((prev) => ({ ...prev, [key]: value }));
      setErrors((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setSaveMessage(null);
      setSaveError(null);
    },
    [],
  );

  const validate = useCallback((): boolean => {
    const nextErrors: SettingsErrors = {};
    const vlcPortErr = validatePort(form.vlcPort);
    if (vlcPortErr) nextErrors.vlcPort = vlcPortErr;

    const webPortErr = validatePort(form.webPort);
    if (webPortErr) nextErrors.webPort = webPortErr;

    const threshold = Number(form.thresholdPercent);
    if (
      !Number.isFinite(threshold) ||
      threshold < DEFAULTS.MIN_SYNC_THRESHOLD_PERCENT ||
      threshold > DEFAULTS.MAX_SYNC_THRESHOLD_PERCENT
    ) {
      nextErrors.thresholdPercent = `Enter a value between ${DEFAULTS.MIN_SYNC_THRESHOLD_PERCENT}% and ${DEFAULTS.MAX_SYNC_THRESHOLD_PERCENT}%.`;
    }

    const pollSec = Number(form.pollIntervalSeconds);
    const minSec = DEFAULTS.MIN_POLL_INTERVAL_MS / 1000;
    const maxSec = DEFAULTS.MAX_POLL_INTERVAL_MS / 1000;
    if (!Number.isFinite(pollSec) || pollSec < minSec || pollSec > maxSec) {
      nextErrors.pollIntervalSeconds = `Enter a value between ${minSec}s and ${maxSec}s.`;
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }, [form]);

  const saveSettings = useCallback(async (): Promise<boolean> => {
    if (!window.api || !validate()) return false;

    setSaving(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      const patch: AppSettingsPatch = {
        vlc: {
          host: form.vlcHost.trim() || DEFAULTS.VLC_HOST,
          port: Number(form.vlcPort),
          password: form.vlcPassword,
        },
        discord: {
          enabled: form.discordEnabled,
          clientId: form.discordClientId.trim(),
        },
        anilist: {
          clientId: form.anilistClientId.trim(),
          clientSecret: form.anilistClientSecret.trim(),
          redirectUri:
            form.anilistRedirectUri.trim() ||
            ANILIST_ENDPOINTS.DEFAULT_REDIRECT_URI,
        },
        sync: {
          thresholdPercent: Number(form.thresholdPercent),
          pollIntervalMs: Number(form.pollIntervalSeconds) * 1000,
          webPort: Number(form.webPort),
        },
      };

      const updated = await window.api.updateConfig(patch);
      setForm(toFormState(updated));
      setSaveMessage('Settings saved and services restarted.');
      return true;
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Failed to save settings.',
      );
      return false;
    } finally {
      setSaving(false);
    }
  }, [form, validate]);

  const testVlcConnection = useCallback(async () => {
    if (!window.api) return;
    const portErr = validatePort(form.vlcPort);
    if (portErr) {
      setErrors((prev) => ({ ...prev, vlcPort: portErr }));
      return;
    }

    setTestingVlc(true);
    setVlcTestResult(null);
    try {
      const result = await window.api.testVlcConnection({
        host: form.vlcHost.trim() || DEFAULTS.VLC_HOST,
        port: Number(form.vlcPort),
        password: form.vlcPassword,
      });
      setVlcTestResult(result);
    } catch (err) {
      setVlcTestResult({
        ok: false,
        status: 'offline',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to test VLC connection.',
      });
    } finally {
      setTestingVlc(false);
    }
  }, [form.vlcHost, form.vlcPort, form.vlcPassword]);

  return {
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
    reload: load,
  };
}
