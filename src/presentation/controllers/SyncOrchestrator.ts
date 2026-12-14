import {
  BuildPresenceUseCase,
  MediaResolverService,
  ResolvedMediaResult,
  SyncProgressUseCase,
} from '../../application';
import { IMediaPlayerAdapter, IPresenceService, ITitleParser } from '../../domain';
import { DEFAULTS } from '../../shared/constants';
import {
  AppSettings,
  AppSnapshot,
  AuthProfile,
  MediaInfo,
  NowPlayingState,
  PlaybackStatus,
  RateLimitInfo,
  ServiceHealth,
  SyncHistoryItem,
  SyncProgressResult,
  SyncStatus,
} from '../../shared/types';
import { logger } from '../../infrastructure/logger';

export interface OrchestratorDeps {
  mediaPlayer: IMediaPlayerAdapter;
  presenceService: IPresenceService;
  titleParser: ITitleParser;
  mediaResolver: MediaResolverService;
  syncProgress: SyncProgressUseCase;
  buildPresence: BuildPresenceUseCase;
  getSettings: () => AppSettings;
  getHealth: () => ServiceHealth;
  getRateLimit: () => RateLimitInfo;
  onSnapshotChange: (snapshot: AppSnapshot) => void;
}

/**
 * Central playback polling and event-driven sync/presence orchestrator.
 */
export class SyncOrchestrator {
  private timer: NodeJS.Timeout | null = null;
  private isPolling = false;
  private currentEpisodeKey = '';
  private currentResolved: ResolvedMediaResult | null = null;
  private currentPlayback: PlaybackStatus | null = null;
  private currentEpisodeNum: number | null = null;
  private currentParsedTitle = '';
  private currentYear: number | undefined = undefined;
  private currentSyncStatus: SyncStatus = 'idle';
  private currentSyncMessage: string | undefined;
  private autoSyncAttempted = false;
  private syncHistory: SyncHistoryItem[] = [];
  private nowPlaying: NowPlayingState | null = null;
  private lastSnapshotJson = '';

  constructor(private readonly deps: OrchestratorDeps) {}

  async start(pollIntervalMs: number): Promise<void> {
    this.stop();
    void this.deps.presenceService.connect().then(() => {
      this.emitIfChanged(false);
    });
    await this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.nowPlaying = null;
    this.currentPlayback = null;
    this.emitIfChanged(true);
  }

  triggerImmediatePoll(): void {
    void this.tick();
  }

  getSnapshot(): AppSnapshot {
    return {
      health: this.deps.getHealth(),
      nowPlaying: this.nowPlaying,
      rateLimit: this.deps.getRateLimit(),
      syncHistory: [...this.syncHistory],
    };
  }

  notifyHealthChanged(): void {
    this.emitIfChanged(false);
  }

  async manualSync(): Promise<SyncProgressResult | null> {
    if (!this.currentPlayback || !this.currentParsedTitle) {
      return null;
    }

    const settings = this.deps.getSettings();
    const profile = this.getAuthProfile(settings);
    if (!settings.anilist.accessToken || !profile) {
      throw new Error('Please sign in to AniList before syncing.');
    }

    const resolved =
      this.currentResolved ??
      (await this.deps.mediaResolver.resolve(
        this.currentParsedTitle,
        profile.userId || profile.username,
        this.currentEpisodeNum,
        this.currentPlayback.length,
        this.currentYear,
      ));

    if (!resolved) {
      throw new Error(
        `Could not find "${this.currentParsedTitle}" on AniList.`,
      );
    }

    const effectiveEpisode = this.resolveEffectiveEpisode(
      this.currentEpisodeNum,
      resolved.media,
    );
    if (effectiveEpisode === null) {
      throw new Error('Could not detect an episode number for this title.');
    }

    this.currentResolved = resolved;
    this.currentEpisodeNum = effectiveEpisode;

    const result = await this.deps.syncProgress.execute({
      media: resolved.media,
      episode: effectiveEpisode,
      usernameOrId: profile.userId || profile.username,
      listEntry: resolved.listEntry,
      force: true,
    });

    this.applySyncResult(result, this.currentPlayback.source, resolved.media.coverImage);
    this.emitIfChanged(true);
    return result;
  }

  private async tick(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;

    try {
      const playback = await this.deps.mediaPlayer.getPlaybackStatus();

      if (!playback) {
        if (this.nowPlaying !== null) {
          this.resetPlaybackTracking();
          await this.deps.presenceService.clearActivity();
        }
        this.emitIfChanged(false);
        return;
      }

      const parsed = this.deps.titleParser.parse(
        playback.rawTitle,
        playback.episodeHint,
      );
      const settings = this.deps.getSettings();
      const profile = this.getAuthProfile(settings);
      const durationBucket =
        playback.length >= DEFAULTS.MOVIE_DURATION_THRESHOLD_SECONDS
          ? `long-${Math.round(playback.length / 900)}`
          : 'std';
      const authKey = profile ? String(profile.userId || profile.username) : '';
      const episodeKey = `${parsed.title.toLowerCase()}::${parsed.episode ?? ''}::${durationBucket}::${parsed.year ?? ''}::${authKey}`;

      if (episodeKey !== this.currentEpisodeKey) {
        this.currentEpisodeKey = episodeKey;
        this.currentResolved = null;
        this.autoSyncAttempted = false;
        this.currentSyncStatus =
          parsed.episode !== null && settings.anilist.accessToken
            ? 'pending'
            : 'idle';
        this.currentSyncMessage = undefined;

        logger.info(
          `[Orchestrator] Detected (${playback.source}): "${parsed.title}"${parsed.year ? ` (${parsed.year})` : ''}${parsed.episode ? ` Ep ${parsed.episode}` : ''}`,
        );

        if (parsed.title) {
          this.currentResolved = await this.deps.mediaResolver
            .resolve(
              parsed.title,
              profile ? profile.userId || profile.username : undefined,
              parsed.episode,
              playback.length,
              parsed.year,
            )
            .catch((err) => {
              logger.warn(
                `[Orchestrator] Media resolution failed: ${err instanceof Error ? err.message : String(err)}`,
              );
              return null;
            });
        }
      }

      const effectiveEpisode = this.resolveEffectiveEpisode(
        parsed.episode,
        this.currentResolved?.media,
      );
      if (
        this.currentSyncStatus === 'idle' &&
        effectiveEpisode !== null &&
        settings.anilist.accessToken
      ) {
        this.currentSyncStatus = 'pending';
      }

      this.currentPlayback = playback;
      this.currentParsedTitle = parsed.title;
      this.currentEpisodeNum = effectiveEpisode;
      this.currentYear = parsed.year;

      // Update Discord Presence (diff-guarded inside adapter)
      const activity = this.deps.buildPresence.build({
        playback,
        parsed,
        media: this.currentResolved?.media,
        profile,
      });
      await this.deps.presenceService.setActivity(activity);

      // Auto-sync AniList when playback crosses configured threshold
      if (
        !this.autoSyncAttempted &&
        effectiveEpisode !== null &&
        this.currentResolved &&
        settings.anilist.accessToken &&
        profile &&
        SyncProgressUseCase.shouldAutoSync(
          playback.time,
          playback.length,
          settings.sync.thresholdPercent,
        )
      ) {
        this.autoSyncAttempted = true;
        try {
          const result = await this.deps.syncProgress.execute({
            media: this.currentResolved.media,
            episode: effectiveEpisode,
            usernameOrId: profile.userId || profile.username,
            listEntry: this.currentResolved.listEntry,
          });
          this.applySyncResult(
            result,
            playback.source,
            this.currentResolved.media.coverImage,
          );
        } catch (error) {
          this.currentSyncStatus = 'error';
          this.currentSyncMessage =
            error instanceof Error ? error.message : 'AniList sync failed';
          logger.error(`[Orchestrator] Sync error: ${this.currentSyncMessage}`);
        }
      }

      this.nowPlaying = {
        source: playback.source,
        rawTitle: playback.rawTitle,
        parsedTitle: parsed.title,
        episode: effectiveEpisode,
        time: playback.time,
        length: playback.length,
        state: playback.state,
        media: this.currentResolved?.media,
        syncStatus: this.currentSyncStatus,
        syncMessage: this.currentSyncMessage,
      };

      this.emitIfChanged(false);
    } catch (error) {
      logger.error(
        `[Orchestrator] Poll loop error: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.isPolling = false;
    }
  }

  private applySyncResult(
    result: SyncProgressResult,
    source: PlaybackStatus['source'],
    coverImage?: string,
  ): void {
    if (result.synced) {
      this.currentSyncStatus = 'synced';
      this.currentSyncMessage = `Synced Episode ${result.episode} (${result.status})`;
      this.syncHistory = [
        {
          id: `${result.mediaId}-${result.episode}-${Date.now()}`,
          mediaId: result.mediaId,
          title: result.title,
          episode: result.episode,
          status: result.status,
          source,
          syncedAt: Date.now(),
          coverImage,
        },
        ...this.syncHistory,
      ].slice(0, DEFAULTS.MAX_SYNC_HISTORY);
      logger.info(
        `[Orchestrator] Synced "${result.title}" Ep ${result.episode} (${result.status})`,
      );
    } else if (result.skipped) {
      this.currentSyncStatus = 'skipped';
      this.currentSyncMessage = result.reason;
      logger.info(
        `[Orchestrator] Skipped "${result.title}" Ep ${result.episode}: ${result.reason || 'Already up to date'}`,
      );
    }

    if (this.nowPlaying) {
      this.nowPlaying = {
        ...this.nowPlaying,
        syncStatus: this.currentSyncStatus,
        syncMessage: this.currentSyncMessage,
      };
    }
  }

  private resolveEffectiveEpisode(
    parsedEpisode: number | null,
    media?: MediaInfo,
  ): number | null {
    if (parsedEpisode !== null) return parsedEpisode;
    if (media?.format === 'MOVIE' || media?.episodes === 1) {
      return 1;
    }
    return null;
  }

  private resetPlaybackTracking(): void {
    this.nowPlaying = null;
    this.currentPlayback = null;
    this.currentEpisodeKey = '';
    this.currentResolved = null;
    this.currentEpisodeNum = null;
    this.currentParsedTitle = '';
    this.currentYear = undefined;
    this.currentSyncStatus = 'idle';
    this.currentSyncMessage = undefined;
    this.autoSyncAttempted = false;
  }

  private getAuthProfile(settings: AppSettings): AuthProfile | null {
    if (!settings.anilist.accessToken || !settings.anilist.username) {
      return null;
    }
    return {
      userId: settings.anilist.userId ?? 0,
      username: settings.anilist.username,
      avatarUrl: settings.anilist.avatarUrl,
    };
  }

  private emitIfChanged(force: boolean): void {
    const snapshot = this.getSnapshot();
    const serialized = JSON.stringify(snapshot);
    if (!force && serialized === this.lastSnapshotJson) {
      return;
    }
    this.lastSnapshotJson = serialized;
    this.deps.onSnapshotChange(snapshot);
  }
}
