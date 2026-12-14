import { shell } from 'electron';
import {
  BuildPresenceUseCase,
  MediaResolverService,
  SyncProgressUseCase,
  TitleTranslatorService,
} from '../application';
import {
  AniListAuthService,
  AniListClient,
  AnimeTitleParser,
  ConfigStore,
  DiscordPresenceAdapter,
  MultiMediaPlayerAdapter,
  VlcPlayerAdapter,
  WebMediaPlayerAdapter,
  configStore,
  logger,
  rateLimitManager,
} from '../infrastructure';
import {
  AppSettings,
  AppSettingsPatch,
  AppSnapshot,
  AuthProfile,
  ServiceHealth,
  SyncProgressResult,
  VlcSettings,
  VlcTestResult,
} from '../shared/types';
import { SyncOrchestrator } from '../presentation/controllers/SyncOrchestrator';

type SnapshotListener = (snapshot: AppSnapshot) => void;

/**
 * Coordinates lifecycle, dependency wiring, and IPC actions for all backend services.
 */
export class ServiceManager {
  private readonly aniListClient: AniListClient;
  private readonly authService: AniListAuthService;
  private readonly mediaResolver: MediaResolverService;
  private readonly syncProgress: SyncProgressUseCase;
  private readonly buildPresence: BuildPresenceUseCase;
  private readonly titleParser: AnimeTitleParser;

  private vlcAdapter: VlcPlayerAdapter | null = null;
  private webAdapter: WebMediaPlayerAdapter | null = null;
  private discordAdapter: DiscordPresenceAdapter | null = null;
  private orchestrator: SyncOrchestrator | null = null;
  private unsubscribeRateLimit: (() => void) | null = null;
  private readonly snapshotListeners = new Set<SnapshotListener>();

  constructor(private readonly store: ConfigStore = configStore) {
    const settings = this.store.getSettings();
    this.aniListClient = new AniListClient(
      settings.anilist.accessToken,
      rateLimitManager,
    );
    this.mediaResolver = new MediaResolverService(
      this.aniListClient,
      new TitleTranslatorService(),
    );
    this.authService = new AniListAuthService(
      this.store,
      this.aniListClient,
      (url) => shell.openExternal(url),
      () => this.mediaResolver.clearCaches(),
    );
    this.syncProgress = new SyncProgressUseCase(
      this.aniListClient,
      this.mediaResolver,
    );
    this.buildPresence = new BuildPresenceUseCase();
    this.titleParser = new AnimeTitleParser();
  }

  onSnapshotChange(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  async start(): Promise<void> {
    const settings = this.store.getSettings();
    logger.info('[ServiceManager] Starting backend services...');

    this.aniListClient.setAccessToken(settings.anilist.accessToken);
    if (
      settings.anilist.accessToken &&
      (!settings.anilist.username ||
        !settings.anilist.userId ||
        !settings.anilist.avatarUrl)
    ) {
      void this.authService.verifySession().then((profile) => {
        if (profile) {
          this.orchestrator?.notifyHealthChanged();
        }
      });
    }

    const latestSettings = this.store.getSettings();

    this.vlcAdapter = new VlcPlayerAdapter(latestSettings.vlc);
    this.webAdapter = new WebMediaPlayerAdapter(latestSettings.sync.webPort, () => {
      this.orchestrator?.triggerImmediatePoll();
    });
    await this.webAdapter.start();

    const mediaPlayer = new MultiMediaPlayerAdapter([
      this.vlcAdapter,
      this.webAdapter,
    ]);

    this.discordAdapter = new DiscordPresenceAdapter(
      latestSettings.discord.clientId,
      latestSettings.discord.enabled,
      () => this.orchestrator?.notifyHealthChanged(),
    );

    this.orchestrator = new SyncOrchestrator({
      mediaPlayer,
      presenceService: this.discordAdapter,
      titleParser: this.titleParser,
      mediaResolver: this.mediaResolver,
      syncProgress: this.syncProgress,
      buildPresence: this.buildPresence,
      getSettings: () => this.store.getSettings(),
      getHealth: () => this.buildHealth(),
      getRateLimit: () => rateLimitManager.getInfo(),
      onSnapshotChange: (snapshot) => this.emitSnapshot(snapshot),
    });

    this.unsubscribeRateLimit?.();
    this.unsubscribeRateLimit = rateLimitManager.subscribe(() => {
      this.orchestrator?.notifyHealthChanged();
    });

    await this.orchestrator.start(latestSettings.sync.pollIntervalMs);
  }

  async stop(): Promise<void> {
    logger.info('[ServiceManager] Stopping backend services...');
    this.unsubscribeRateLimit?.();
    this.unsubscribeRateLimit = null;

    if (this.orchestrator) {
      this.orchestrator.stop();
      this.orchestrator = null;
    }

    if (this.webAdapter) {
      await this.webAdapter.stop();
      this.webAdapter = null;
    }

    if (this.discordAdapter) {
      await this.discordAdapter.disconnect();
      this.discordAdapter = null;
    }

    this.vlcAdapter = null;
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  getSettings(): AppSettings {
    return this.store.getSettings();
  }

  async updateSettings(patch: AppSettingsPatch): Promise<AppSettings> {
    const prev = this.store.getSettings();
    const updated = this.store.updateSettings(patch);
    const needsRestart =
      JSON.stringify(prev.vlc) !== JSON.stringify(updated.vlc) ||
      JSON.stringify(prev.discord) !== JSON.stringify(updated.discord) ||
      JSON.stringify(prev.sync) !== JSON.stringify(updated.sync);

    if (needsRestart) {
      await this.restart();
    } else {
      this.aniListClient.setAccessToken(updated.anilist.accessToken);
      this.orchestrator?.notifyHealthChanged();
    }
    return updated;
  }

  async startLogin(): Promise<string> {
    return this.authService.startLogin();
  }

  async exchangeCode(code: string): Promise<AuthProfile> {
    const profile = await this.authService.exchangeCode(code);
    this.orchestrator?.notifyHealthChanged();
    this.orchestrator?.triggerImmediatePoll();
    return profile;
  }

  async logout(): Promise<void> {
    this.authService.logout();
    this.orchestrator?.notifyHealthChanged();
  }

  async manualSync(): Promise<SyncProgressResult | null> {
    if (!this.orchestrator) return null;
    return this.orchestrator.manualSync();
  }

  async testVlcConnection(vlc: VlcSettings): Promise<VlcTestResult> {
    return VlcPlayerAdapter.testConnection(vlc);
  }

  getSnapshot(): AppSnapshot {
    if (this.orchestrator) {
      return this.orchestrator.getSnapshot();
    }

    return {
      health: this.buildHealth(),
      nowPlaying: null,
      rateLimit: rateLimitManager.getInfo(),
      syncHistory: [],
    };
  }

  private buildHealth(): ServiceHealth {
    const settings = this.store.getSettings();
    const vlcHealth = this.vlcAdapter?.getHealthStatus() ?? {
      status: 'offline',
      message: 'VLC monitor inactive',
    };
    const webHealth = this.webAdapter?.getHealthStatus() ?? {
      status: 'offline',
      message: 'Web server offline',
    };
    const discordHealth = this.discordAdapter?.getHealthStatus() ?? {
      status: settings.discord.enabled ? 'offline' : 'unconfigured',
      message: settings.discord.enabled ? 'Disconnected' : 'Disabled in settings',
      enabled: settings.discord.enabled,
    };

    const authenticated = Boolean(settings.anilist.accessToken);
    const profile: AuthProfile | undefined =
      authenticated && settings.anilist.username
        ? {
            userId: settings.anilist.userId ?? 0,
            username: settings.anilist.username,
            avatarUrl: settings.anilist.avatarUrl,
          }
        : undefined;

    return {
      vlc: {
        status: vlcHealth.status,
        message: vlcHealth.message,
        host: settings.vlc.host,
        port: settings.vlc.port,
      },
      web: {
        status: webHealth.status,
        message: webHealth.message,
        port: settings.sync.webPort,
        activeSource: this.webAdapter?.getActiveSource(),
      },
      discord: discordHealth,
      anilist: {
        status: authenticated ? 'online' : 'unconfigured',
        authenticated,
        profile,
      },
    };
  }

  private emitSnapshot(snapshot: AppSnapshot): void {
    for (const listener of this.snapshotListeners) {
      listener(snapshot);
    }
  }
}

export const serviceManager = new ServiceManager();
