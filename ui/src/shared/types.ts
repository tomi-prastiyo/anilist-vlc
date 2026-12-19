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

export type ScoreFormat =
  | 'POINT_100'
  | 'POINT_10_DECIMAL'
  | 'POINT_10'
  | 'POINT_5'
  | 'POINT_3'
  | 'UNKNOWN';

export interface NextAiringEpisode {
  airingAt: number;
  episode: number;
  timeUntilAiring: number;
}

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

export interface MediaInfo {
  id: number;
  title: string;
  englishTitle?: string;
  nativeTitle?: string;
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
  nextAiringEpisode?: NextAiringEpisode;
  siteUrl: string;
}

export interface UserMediaListEntry {
  mediaId: number;
  progress: number;
  status: MediaListStatus;
  scoreRaw?: number;
  updatedAt?: number;
  startedAt?: { year?: number; month?: number; day?: number };
  completedAt?: { year?: number; month?: number; day?: number };
  media: MediaInfo;
}

export interface UserLibraryResponse {
  entries: UserMediaListEntry[];
  scoreFormat: ScoreFormat;
}

export interface UpdateLibraryEntryInput {
  mediaId: number;
  progress?: number;
  status?: MediaListStatus;
  scoreRaw?: number;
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

export interface PlayersSettings {
  mpcEnabled: boolean;
  mpcHost: string;
  mpcPort: number;
  mpvEnabled: boolean;
  mpvIpcPath: string;
  desktopPlayersEnabled: boolean;
}

export interface AniListSettings {
  clientId: string;
  clientSecret?: string;
  redirectUri?: string;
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
  autoSyncPaused?: boolean;
  notifyOnSync?: boolean;
  startMinimized?: boolean;
}

export interface AppSettings {
  vlc: VlcSettings;
  players: PlayersSettings;
  anilist: AniListSettings;
  discord: DiscordSettings;
  sync: SyncPreferences;
}

export interface AppSettingsPatch {
  vlc?: Partial<VlcSettings>;
  players?: Partial<PlayersSettings>;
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
  players: {
    status: ConnectionStatus;
    message: string;
    activePlayer?: string;
    enabledCount: number;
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
  episodeOffset?: number;
  isCustomMapped?: boolean;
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
  previousProgress?: number;
  previousStatus?: MediaListStatus;
  undone?: boolean;
}

export interface SyncProgressResult {
  synced: boolean;
  skipped: boolean;
  reason?: string;
  mediaId: number;
  title: string;
  episode: number;
  status: MediaListStatus;
  previousProgress?: number;
  previousStatus?: MediaListStatus;
}

export interface TitleMappingRule {
  key: string;
  displayTitle: string;
  mediaId: number;
  mediaTitle: string;
  coverImage?: string;
  episodeOffset: number;
  updatedAt: number;
}

export interface AppSnapshot {
  health: ServiceHealth;
  nowPlaying: NowPlayingState | null;
  rateLimit: RateLimitInfo;
  syncHistory: SyncHistoryItem[];
  autoSyncPaused?: boolean;
}

export interface MetadataDefaults {
  vlcHost: string;
  vlcPort: number;
  mpcHost: string;
  mpcPort: number;
  mpvIpcPath: string;
  webSyncPort: number;
  pollIntervalMs: number;
  syncThresholdPercent: number;
  defaultClientId: string;
  authCallbackPath: string;
  defaultRedirectUri: string;
}

export interface MetadataLimits {
  portMin: number;
  portMax: number;
  minPollIntervalMs: number;
  maxPollIntervalMs: number;
  minSyncThresholdPercent: number;
  maxSyncThresholdPercent: number;
}

export interface AppMetadata {
  appName: string;
  defaults: MetadataDefaults;
  limits: MetadataLimits;
  sourceLabels: Record<string, string>;
}
