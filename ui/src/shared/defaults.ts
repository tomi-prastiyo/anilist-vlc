import type { AppMetadata } from './types';

/**
 * Fallback metadata used strictly prior to `get_app_metadata` resolving from the Rust backend.
 */
export const FALLBACK_APP_METADATA: AppMetadata = {
  appName: 'AniList VLC Sync',
  defaults: {
    vlcHost: '127.0.0.1',
    vlcPort: 8080,
    mpcHost: '127.0.0.1',
    mpcPort: 13579,
    mpvIpcPath: '\\\\.\\pipe\\mpvsocket',
    webSyncPort: 47392,
    pollIntervalMs: 5000,
    syncThresholdPercent: 80,
    defaultClientId: '60403',
    authCallbackPath: '/auth/callback',
    defaultRedirectUri: 'https://anilist.co/api/v2/oauth/pin',
  },
  limits: {
    portMin: 1,
    portMax: 65535,
    minPollIntervalMs: 2000,
    maxPollIntervalMs: 60000,
    minSyncThresholdPercent: 10,
    maxSyncThresholdPercent: 100,
  },
  sourceLabels: {},
};
