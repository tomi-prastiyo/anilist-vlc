import { useCallback, useEffect, useState } from 'react';
import { desktopClient, isDesktopRuntime } from '../services/desktopClient';
import type {
  AppMetadata,
  AppSettings,
  AppSettingsPatch,
  MetadataDefaults,
  MetadataLimits,
  VlcTestResult,
} from '../shared';

export interface SettingsFormState {
  vlcHost: string;
  vlcPort: string;
  vlcPassword: string;
  mpcEnabled: boolean;
  mpcHost: string;
  mpcPort: string;
  mpvEnabled: boolean;
  mpvIpcPath: string;
  desktopPlayersEnabled: boolean;
  discordEnabled: boolean;
  discordClientId: string;
  anilistClientId: string;
  thresholdPercent: string;
  pollIntervalSeconds: string;
  webPort: string;
  notifyOnSync: boolean;
  startMinimized: boolean;
}

export type SettingsErrors = Partial<Record<keyof SettingsFormState, string>>;

function toFormState(
  settings: AppSettings | null,
  defaults: MetadataDefaults,
): SettingsFormState {
  return {
    vlcHost: settings?.vlc.host || defaults.vlcHost,
    vlcPort: String(settings?.vlc.port || defaults.vlcPort),
    vlcPassword: settings?.vlc.password || '',
    mpcEnabled: settings?.players.mpcEnabled ?? true,
    mpcHost: settings?.players.mpcHost || defaults.mpcHost,
    mpcPort: String(settings?.players.mpcPort || defaults.mpcPort),
    mpvEnabled: settings?.players.mpvEnabled ?? true,
    mpvIpcPath: settings?.players.mpvIpcPath || defaults.mpvIpcPath,
    desktopPlayersEnabled: settings?.players.desktopPlayersEnabled ?? true,
    discordEnabled: settings?.discord.enabled ?? true,
    discordClientId: settings?.discord.clientId || '',
    anilistClientId: settings?.anilist.clientId || defaults.defaultClientId,
    thresholdPercent: String(
      settings?.sync.thresholdPercent || defaults.syncThresholdPercent,
    ),
    pollIntervalSeconds: String(
      Math.round(
        (settings?.sync.pollIntervalMs || defaults.pollIntervalMs) / 1000,
      ),
    ),
    webPort: String(settings?.sync.webPort || defaults.webSyncPort),
    notifyOnSync: settings?.sync.notifyOnSync ?? true,
    startMinimized: settings?.sync.startMinimized ?? false,
  };
}

function validatePort(value: string, limits: MetadataLimits): string | undefined {
  const port = Number(value);
  if (!Number.isInteger(port) || port < limits.portMin || port > limits.portMax) {
    return `Enter a valid port between ${limits.portMin} and ${limits.portMax}.`;
  }
  return undefined;
}

export function useSettings(metadata: AppMetadata) {
  const { defaults, limits } = metadata;

  const [form, setForm] = useState<SettingsFormState>(() =>
    toFormState(null, defaults),
  );
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [saving, setSaving] = useState(false);
  const [testingVlc, setTestingVlc] = useState(false);
  const [vlcTestResult, setVlcTestResult] = useState<VlcTestResult | null>(
    null,
  );
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!isDesktopRuntime()) return;
    try {
      const cfg = await desktopClient.getConfig();
      setForm(toFormState(cfg, defaults));
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Failed to load settings.',
      );
    }
  }, [defaults]);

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
    const vlcPortErr = validatePort(form.vlcPort, limits);
    if (vlcPortErr) nextErrors.vlcPort = vlcPortErr;

    if (form.mpcEnabled) {
      const mpcPortErr = validatePort(form.mpcPort, limits);
      if (mpcPortErr) nextErrors.mpcPort = mpcPortErr;
    }

    const webPortErr = validatePort(form.webPort, limits);
    if (webPortErr) nextErrors.webPort = webPortErr;

    const threshold = Number(form.thresholdPercent);
    if (
      !Number.isFinite(threshold) ||
      threshold < limits.minSyncThresholdPercent ||
      threshold > limits.maxSyncThresholdPercent
    ) {
      nextErrors.thresholdPercent = `Enter a value between ${limits.minSyncThresholdPercent}% and ${limits.maxSyncThresholdPercent}%.`;
    }

    const pollSec = Number(form.pollIntervalSeconds);
    const minSec = limits.minPollIntervalMs / 1000;
    const maxSec = limits.maxPollIntervalMs / 1000;
    if (!Number.isFinite(pollSec) || pollSec < minSec || pollSec > maxSec) {
      nextErrors.pollIntervalSeconds = `Enter a value between ${minSec}s and ${maxSec}s.`;
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }, [form, limits]);

  const saveSettings = useCallback(async (): Promise<boolean> => {
    if (!isDesktopRuntime() || !validate()) return false;

    setSaving(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      const patch: AppSettingsPatch = {
        vlc: {
          host: form.vlcHost.trim() || defaults.vlcHost,
          port: Number(form.vlcPort),
          password: form.vlcPassword,
        },
        players: {
          mpcEnabled: form.mpcEnabled,
          mpcHost: form.mpcHost.trim() || defaults.mpcHost,
          mpcPort: Number(form.mpcPort) || defaults.mpcPort,
          mpvEnabled: form.mpvEnabled,
          mpvIpcPath: form.mpvIpcPath.trim() || defaults.mpvIpcPath,
          desktopPlayersEnabled: form.desktopPlayersEnabled,
        },
        discord: {
          enabled: form.discordEnabled,
          clientId: form.discordClientId.trim(),
        },
        anilist: {
          clientId: form.anilistClientId.trim() || defaults.defaultClientId,
        },
        sync: {
          thresholdPercent: Number(form.thresholdPercent),
          pollIntervalMs: Number(form.pollIntervalSeconds) * 1000,
          webPort: Number(form.webPort),
          notifyOnSync: form.notifyOnSync,
          startMinimized: form.startMinimized,
        },
      };

      const updated = await desktopClient.updateConfig(patch);
      setForm(toFormState(updated, defaults));
      setSaveMessage('Settings saved and updated.');
      return true;
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Failed to save settings.',
      );
      return false;
    } finally {
      setSaving(false);
    }
  }, [defaults, form, validate]);

  const testVlcConnection = useCallback(async () => {
    if (!isDesktopRuntime()) return;
    const portErr = validatePort(form.vlcPort, limits);
    if (portErr) {
      setErrors((prev) => ({ ...prev, vlcPort: portErr }));
      return;
    }

    setTestingVlc(true);
    setVlcTestResult(null);
    try {
      const result = await desktopClient.testVlcConnection({
        host: form.vlcHost.trim() || defaults.vlcHost,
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
  }, [defaults.vlcHost, form.vlcHost, form.vlcPort, form.vlcPassword, limits]);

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
