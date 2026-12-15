/**
 * Shared type definitions across Main process, Core logic, and Renderer UI.
 * Note: Uses erasable TypeScript syntax only (no enums or parameter properties)
 * so Vite/TypeScript in `ui/` can import types directly.
 */

export type MediaListStatus =
  | 'CURRENT'
  | 'PLANNING'
  | 'COMPLETED'
  | 'DROPPED'
  | 'PAUSED'
  | 'REPEATING';

export type MediaFormat =
  | 'TV'
  | 'TV_SHORT'
  | 'MOVIE'
  | 'SPECIAL'
  | 'OVA'
  | 'ONA'
  | 'MUSIC';

export type AnimeReleaseStatus =
  | 'RELEASING'
  | 'FINISHED'
  | 'NOT_YET_RELEASED'
  | 'CANCELLED'
  | 'HIATUS';

export type PlaybackState = 'playing' | 'paused' | 'stopped';

export type PlaybackSource =
  | 'vlc'
  | 'bilibili'
  | 'crunchyroll'
  | 'youtube'
  | 'disneyplus'
  | 'web'
  | (string & {});

export type ConnectionStatus = 'online' | 'offline' | 'warning' | 'unconfigured';

export type SyncStatus = 'idle' | 'pending' | 'synced' | 'skipped' | 'error';

export interface ParsedTitle {
  title: string;
  episode: number | null;
  season: number | null;
  year?: number;
}

export interface PlaybackStatus {
  source: PlaybackSource;
  rawTitle: string;
  episodeHint?: string;
  length: number;
  time: number;
  state: PlaybackState;
}

export interface MediaInfo {
  id: number;
  title: string;
  englishTitle?: string;
  synonyms?: string[];
  coverImage?: string;
  episodes?: number;
  duration?: number;
  format?: MediaFormat;
  genres?: string[];
  averageScore?: number;
  season?: string;
  year?: number;
  status?: AnimeReleaseStatus;
  siteUrl: string;
}

export interface FuzzyDate {
  year?: number | null;
  month?: number | null;
  day?: number | null;
}

export interface SaveProgressDates {
  startedAt?: FuzzyDate;
  completedAt?: FuzzyDate;
}

export interface UserMediaListEntry {
  mediaId: number;
  progress: number;
  status: MediaListStatus;
  startedAt?: FuzzyDate;
  completedAt?: FuzzyDate;
  media: MediaInfo;
}

export interface AuthProfile {
  userId: number;
  username: string;
  avatarUrl?: string;
}

export interface VlcSettings {
  host: string;
  port: number;
  password: string;
}

export interface AniListSettings {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  accessToken: string;
  userId?: number;
  username: string;
  avatarUrl?: string;
}

export interface DiscordSettings {
  enabled: boolean;
  clientId: string;
}

export interface SyncPreferences {
  thresholdPercent: number;
  pollIntervalMs: number;
  webPort: number;
}

export interface AppSettings {
  vlc: VlcSettings;
  anilist: AniListSettings;
  discord: DiscordSettings;
  sync: SyncPreferences;
}

export interface AppSettingsPatch {
  vlc?: Partial<VlcSettings>;
  anilist?: Partial<AniListSettings>;
  discord?: Partial<DiscordSettings>;
  sync?: Partial<SyncPreferences>;
}

export interface VlcTestResult {
  ok: boolean;
  status: ConnectionStatus;
  message: string;
}

export interface RateLimitInfo {
  remaining: number;
  limit: number;
  resetAt: number;
  isWarning: boolean;
  isCritical: boolean;
}

export interface ServiceHealth {
  vlc: {
    status: ConnectionStatus;
    message: string;
    host: string;
    port: number;
  };
  web: {
    status: ConnectionStatus;
    message: string;
    port: number;
    activeSource?: PlaybackSource;
  };
  discord: {
    status: ConnectionStatus;
    message: string;
    username?: string;
    enabled: boolean;
  };
  anilist: {
    status: ConnectionStatus;
    authenticated: boolean;
    profile?: AuthProfile;
  };
}

export interface NowPlayingState {
  source: PlaybackSource;
  rawTitle: string;
  parsedTitle: string;
  episode: number | null;
  time: number;
  length: number;
  state: PlaybackState;
  media?: MediaInfo;
  syncStatus: SyncStatus;
  syncMessage?: string;
}

export interface SyncHistoryItem {
  id: string;
  mediaId: number;
  title: string;
  episode: number;
  status: MediaListStatus;
  source: PlaybackSource;
  syncedAt: number;
  coverImage?: string;
}

export interface SyncProgressResult {
  synced: boolean;
  skipped: boolean;
  reason?: string;
  mediaId: number;
  title: string;
  episode: number;
  status: MediaListStatus;
}

export interface AppSnapshot {
  health: ServiceHealth;
  nowPlaying: NowPlayingState | null;
  rateLimit: RateLimitInfo;
  syncHistory: SyncHistoryItem[];
}

export interface ElectronApi {
  getConfig: () => Promise<AppSettings>;
  updateConfig: (patch: AppSettingsPatch) => Promise<AppSettings>;
  startLogin: () => Promise<string>;
  exchangeCode: (code: string) => Promise<AuthProfile>;
  logout: () => Promise<void>;
  getSnapshot: () => Promise<AppSnapshot>;
  onStateUpdate: (callback: (snapshot: AppSnapshot) => void) => () => void;
  manualSync: () => Promise<SyncProgressResult | null>;
  testVlcConnection: (vlc: VlcSettings) => Promise<VlcTestResult>;
  restartServices: () => Promise<void>;
  quitApp: () => void;
}
