/**
 * Centralized application constants shared across Electron Main, Core, and UI.
 */

export const APP_INFO = {
  NAME: 'AniList VLC Sync',
  CONFIG_DIR: '.anilist-vlc',
  CONFIG_FILE: 'config.json',
  LOG_DIR: 'logs',
} as const;

export const ANILIST_ENDPOINTS = {
  GRAPHQL: 'https://graphql.anilist.co',
  OAUTH_AUTHORIZE: 'https://anilist.co/api/v2/oauth/authorize',
  OAUTH_TOKEN: 'https://anilist.co/api/v2/oauth/token',
  DEFAULT_REDIRECT_URI: 'https://anilist.co/api/v2/oauth/pin',
  ANIME_BASE_URL: 'https://anilist.co/anime',
  USER_BASE_URL: 'https://anilist.co/user',
} as const;

export const TRANSLATE_ENDPOINT =
  'https://translate.googleapis.com/translate_a/single' as const;

export const DEFAULTS = {
  VLC_HOST: '127.0.0.1',
  VLC_PORT: 8080,
  VLC_TIMEOUT_MS: 2000,
  WEB_SYNC_HOST: '127.0.0.1',
  WEB_SYNC_PORT: 47392,
  WEB_STALE_TIMEOUT_MS: 15000,
  POLL_INTERVAL_MS: 5000,
  MIN_POLL_INTERVAL_MS: 2000,
  MAX_POLL_INTERVAL_MS: 60000,
  SYNC_THRESHOLD_PERCENT: 80,
  MIN_SYNC_THRESHOLD_PERCENT: 10,
  MAX_SYNC_THRESHOLD_PERCENT: 100,
  MIN_SYNC_DURATION_SECONDS: 60,
  SHORT_VIDEO_MAX_SECONDS: 2400,
  MOVIE_DURATION_THRESHOLD_SECONDS: 3300,
  MOVIE_DURATION_TOLERANCE_MINUTES: 15,
  EPISODE_DURATION_TOLERANCE_MINUTES: 10,
  MIN_MOVIE_DURATION_MINUTES: 50,
  MAX_SYNC_HISTORY: 20,
  DEV_UI_URL: 'http://localhost:5173',
  DISCORD_SEEK_DRIFT_SECONDS: 10,
  DISCORD_RECONNECT_BASE_MS: 5000,
  DISCORD_RECONNECT_MAX_MS: 60000,
  TRANSLATE_TIMEOUT_MS: 3000,
} as const;

export const CACHE_TTL_MS = {
  VIEWER: 60 * 60 * 1000,
  USER_LIST: 10 * 60 * 1000,
  RESOLVED_MEDIA: 30 * 60 * 1000,
  MAX_ENTRIES: 200,
} as const;

export const RATE_LIMIT_DEFAULTS = {
  REQUESTS_PER_MINUTE: 90,
  WINDOW_MS: 60000,
  MIN_INTERVAL_MS: 120,
  MAX_RETRIES: 3,
  WARNING_RATIO: 0.2,
  CRITICAL_RATIO: 0.1,
} as const;

export const DISCORD_LIMITS = {
  MAX_TEXT_LENGTH: 128,
  ACTIVITY_TYPE_WATCHING: 3,
  STATUS_DISPLAY_DETAILS: 2,
  FALLBACK_IMAGE_KEY: 'anilist_default',
  FALLBACK_TEXT: 'AniList VLC Sync',
} as const;

export const SOURCE_LABELS: Record<string, string> = {
  vlc: 'VLC',
  bilibili: 'Bilibili',
  crunchyroll: 'Crunchyroll',
  youtube: 'YouTube',
  disneyplus: 'Disney+',
  animepahe: 'AnimePahe',
  web: 'Web',
};

export const IPC_CHANNELS = {
  CONFIG_GET: 'config:get',
  CONFIG_UPDATE: 'config:update',
  AUTH_START_LOGIN: 'auth:start-login',
  AUTH_EXCHANGE_CODE: 'auth:exchange-code',
  AUTH_LOGOUT: 'auth:logout',
  STATE_GET_SNAPSHOT: 'state:get-snapshot',
  STATE_UPDATED: 'state:updated',
  SYNC_MANUAL: 'sync:manual',
  VLC_TEST_CONNECTION: 'vlc:test-connection',
  SERVICE_RESTART: 'service:restart',
  APP_QUIT: 'app:quit',
} as const;
