import fs from 'fs';
import os from 'os';
import path from 'path';
import { config as loadDotenv } from 'dotenv';
import {
  ANILIST_ENDPOINTS,
  APP_INFO,
  DEFAULTS,
} from '../../shared/constants';
import { AppSettings, AppSettingsPatch } from '../../shared/types';

loadDotenv();

type RawConfig = Partial<{
  vlc: Partial<AppSettings['vlc']>;
  anilist: Partial<AppSettings['anilist']>;
  discord: Partial<AppSettings['discord']>;
  sync: Partial<AppSettings['sync']>;
}>;

function clampInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function cleanString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

/**
 * Centralized persistent configuration store backed by ~/.anilist-vlc/config.json
 * with optional .env fallback for development.
 */
export class ConfigStore {
  private readonly configPath: string;

  constructor(customConfigPath?: string) {
    if (customConfigPath) {
      const dir = path.dirname(customConfigPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.configPath = customConfigPath;
    } else {
      const configDir = path.join(os.homedir(), APP_INFO.CONFIG_DIR);
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
      }
      this.configPath = path.join(configDir, APP_INFO.CONFIG_FILE);
    }

    if (!fs.existsSync(this.configPath)) {
      this.writeRaw({});
    }
  }

  get path(): string {
    return this.configPath;
  }

  getSettings(): AppSettings {
    const raw = this.readRaw();
    return this.normalize(raw);
  }

  updateSettings(patch: AppSettingsPatch): AppSettings {
    const current = this.getSettings();
    const merged: AppSettings = this.normalize({
      vlc: { ...current.vlc, ...patch.vlc },
      anilist: { ...current.anilist, ...patch.anilist },
      discord: { ...current.discord, ...patch.discord },
      sync: { ...current.sync, ...patch.sync },
    });

    this.writeRaw(merged);
    return merged;
  }

  private normalize(raw: RawConfig): AppSettings {
    return {
      vlc: {
        host:
          cleanString(raw.vlc?.host) ||
          cleanString(process.env.VLC_HOST) ||
          DEFAULTS.VLC_HOST,
        port: clampInt(
          raw.vlc?.port ?? process.env.VLC_PORT,
          DEFAULTS.VLC_PORT,
          1,
          65535,
        ),
        password:
          typeof raw.vlc?.password === 'string'
            ? raw.vlc.password
            : cleanString(process.env.VLC_PW),
      },
      anilist: {
        clientId:
          cleanString(raw.anilist?.clientId) ||
          cleanString(process.env.ANILIST_CLIENT_ID),
        clientSecret:
          cleanString(raw.anilist?.clientSecret) ||
          cleanString(process.env.ANILIST_CLIENT_SECRET),
        redirectUri:
          cleanString(raw.anilist?.redirectUri) ||
          cleanString(process.env.ANILIST_REDIRECT) ||
          ANILIST_ENDPOINTS.DEFAULT_REDIRECT_URI,
        accessToken:
          cleanString(raw.anilist?.accessToken) ||
          cleanString(process.env.ANILIST_JWT),
        userId:
          typeof raw.anilist?.userId === 'number' &&
          Number.isFinite(raw.anilist.userId)
            ? raw.anilist.userId
            : undefined,
        username:
          cleanString(raw.anilist?.username) ||
          cleanString(process.env.ANILIST_USERNAME),
        avatarUrl: cleanString(raw.anilist?.avatarUrl) || undefined,
      },
      discord: {
        enabled: raw.discord?.enabled !== false,
        clientId:
          cleanString(raw.discord?.clientId) ||
          cleanString(process.env.DISCORD_CLIENT),
      },
      sync: {
        thresholdPercent: clampInt(
          raw.sync?.thresholdPercent,
          DEFAULTS.SYNC_THRESHOLD_PERCENT,
          DEFAULTS.MIN_SYNC_THRESHOLD_PERCENT,
          DEFAULTS.MAX_SYNC_THRESHOLD_PERCENT,
        ),
        pollIntervalMs: clampInt(
          raw.sync?.pollIntervalMs,
          DEFAULTS.POLL_INTERVAL_MS,
          DEFAULTS.MIN_POLL_INTERVAL_MS,
          DEFAULTS.MAX_POLL_INTERVAL_MS,
        ),
        webPort: clampInt(
          raw.sync?.webPort,
          DEFAULTS.WEB_SYNC_PORT,
          1,
          65535,
        ),
      },
    };
  }

  private readRaw(): RawConfig {
    try {
      const content = fs.readFileSync(this.configPath, 'utf8');
      const parsed = JSON.parse(content);
      return parsed && typeof parsed === 'object' ? (parsed as RawConfig) : {};
    } catch {
      return {};
    }
  }

  private writeRaw(data: RawConfig): void {
    const tmpPath = `${this.configPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.configPath);
  }
}

export const configStore = new ConfigStore();
