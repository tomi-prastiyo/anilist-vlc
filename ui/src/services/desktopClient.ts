import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AppMetadata,
  AppSettings,
  AppSettingsPatch,
  AppSnapshot,
  AuthProfile,
  MediaInfo,
  SyncProgressResult,
  TitleMappingRule,
  UpdateLibraryEntryInput,
  UserLibraryResponse,
  UserMediaListEntry,
  VlcSettings,
  VlcTestResult,
} from '../shared';

export function isDesktopRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'Unexpected desktop IPC error.';
}

async function invokeChecked<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw new Error(toErrorMessage(err));
  }
}

export const desktopClient = {
  getAppMetadata: () => invokeChecked<AppMetadata>('get_app_metadata'),
  getConfig: () => invokeChecked<AppSettings>('get_config'),
  updateConfig: (patch: AppSettingsPatch) =>
    invokeChecked<AppSettings>('update_config', { patch }),
  startLogin: () => invokeChecked<string>('start_login'),
  completeTokenLogin: (token: string) =>
    invokeChecked<AuthProfile>('complete_token_login', { token }),
  logout: () => invokeChecked<void>('logout'),
  getSnapshot: () => invokeChecked<AppSnapshot>('get_snapshot'),
  onStateUpdate: (callback: (snapshot: AppSnapshot) => void): (() => void) => {
    let active = true;
    let unlistenFn: (() => void) | undefined;

    void listen<AppSnapshot>('state:updated', (event) => {
      if (active) {
        callback(event.payload);
      }
    }).then((unlisten) => {
      if (active) {
        unlistenFn = unlisten;
      } else {
        unlisten();
      }
    });

    return () => {
      active = false;
      unlistenFn?.();
    };
  },
  manualSync: () => invokeChecked<SyncProgressResult | null>('manual_sync'),
  searchAniListMedia: (query: string) =>
    invokeChecked<MediaInfo[]>('search_anilist_media', { query }),
  overrideCurrentMedia: (
    mediaId: number,
    episodeOffset: number,
    rememberMapping: boolean,
  ) =>
    invokeChecked<AppSnapshot>('override_current_media', {
      mediaId,
      episodeOffset,
      rememberMapping,
    }),
  undoSync: (historyId: string) =>
    invokeChecked<SyncProgressResult>('undo_sync', { historyId }),
  setAutoSyncPaused: (paused: boolean) =>
    invokeChecked<AppSettings>('set_auto_sync_paused', { paused }),
  listTitleMappings: () =>
    invokeChecked<TitleMappingRule[]>('list_title_mappings'),
  deleteTitleMapping: (key: string) =>
    invokeChecked<TitleMappingRule[]>('delete_title_mapping', { key }),
  openExternalUrl: (url: string) =>
    invokeChecked<void>('open_external_url', { url }),
  getUserLibrary: (forceRefresh = false) =>
    invokeChecked<UserLibraryResponse>('get_user_library', { forceRefresh }),
  updateLibraryEntry: (input: UpdateLibraryEntryInput) =>
    invokeChecked<UserMediaListEntry>('update_library_entry', { input }),
  getAutostartEnabled: () =>
    invokeChecked<boolean>('get_autostart_enabled'),
  setAutostartEnabled: (enabled: boolean) =>
    invokeChecked<boolean>('set_autostart_enabled', { enabled }),
  testVlcConnection: (vlc: VlcSettings) =>
    invokeChecked<VlcTestResult>('test_vlc_connection', { vlc }),
  restartServices: () => invokeChecked<void>('restart_services'),
  quitApp: () => {
    if (isDesktopRuntime()) {
      void invoke('quit_app');
    }
  },
};
