import { IAnimeClient } from '../../domain';
import { DEFAULTS } from '../../shared/constants';
import {
  FuzzyDate,
  MediaInfo,
  MediaListStatus,
  SaveProgressDates,
  SyncProgressResult,
  UserMediaListEntry,
} from '../../shared/types';
import { MediaResolverService } from '../services/MediaResolverService';

export interface SyncProgressInput {
  media: MediaInfo;
  episode: number;
  usernameOrId: string | number;
  listEntry?: UserMediaListEntry;
  force?: boolean;
}

/**
 * Updates AniList episode progress with downgrade protection and automatic status transitions.
 */
export class SyncProgressUseCase {
  constructor(
    private readonly aniListClient: IAnimeClient,
    private readonly mediaResolver: MediaResolverService,
  ) {}

  static shouldAutoSync(
    timeSeconds: number,
    lengthSeconds: number,
    thresholdPercent: number,
  ): boolean {
    if (lengthSeconds < DEFAULTS.MIN_SYNC_DURATION_SECONDS) {
      return false;
    }
    const percent = (timeSeconds / lengthSeconds) * 100;
    return percent >= thresholdPercent;
  }

  async execute(input: SyncProgressInput): Promise<SyncProgressResult> {
    const { media, episode, usernameOrId, force = false } = input;

    let existing = input.listEntry;
    if (!existing) {
      const userList = await this.mediaResolver.getUserList(usernameOrId);
      existing = userList.find((entry) => entry.mediaId === media.id);
    }

    if (media.episodes && episode > media.episodes) {
      return {
        synced: false,
        skipped: true,
        reason: `Episode ${episode} exceeds total episodes (${media.episodes}) for "${media.title}".`,
        mediaId: media.id,
        title: media.title,
        episode,
        status: existing?.status ?? 'CURRENT',
      };
    }

    if (!force && existing?.status === 'COMPLETED') {
      return {
        synced: false,
        skipped: true,
        reason:
          'Already marked as Completed on AniList (set status to Repeating to re-track).',
        mediaId: media.id,
        title: media.title,
        episode,
        status: 'COMPLETED',
      };
    }

    if (
      !force &&
      existing &&
      existing.status !== 'REPEATING' &&
      episode <= existing.progress
    ) {
      return {
        synced: false,
        skipped: true,
        reason: `Episode ${episode} is already recorded on AniList (${existing.progress}).`,
        mediaId: media.id,
        title: media.title,
        episode,
        status: existing.status,
      };
    }

    let nextStatus: MediaListStatus | undefined;
    if (media.episodes && episode >= media.episodes) {
      nextStatus = 'COMPLETED';
    } else if (!existing || existing.status === 'PLANNING') {
      nextStatus = 'CURRENT';
    }

    const isRepeating = existing?.status === 'REPEATING';
    const today = this.getTodayFuzzyDate();
    const dates: SaveProgressDates = {};

    if (isRepeating) {
      if (
        episode === 1 ||
        (existing?.progress ?? 0) === 0 ||
        !this.hasFuzzyDate(existing?.startedAt)
      ) {
        dates.startedAt = today;
      }
    } else if (!this.hasFuzzyDate(existing?.startedAt)) {
      dates.startedAt = today;
    }

    if (
      nextStatus === 'COMPLETED' &&
      (isRepeating || !this.hasFuzzyDate(existing?.completedAt))
    ) {
      dates.completedAt = today;
    }

    const saved = await this.aniListClient.saveProgress(
      media.id,
      episode,
      nextStatus,
      dates.startedAt || dates.completedAt ? dates : undefined,
    );

    const updatedStartedAt =
      saved.startedAt ?? dates.startedAt ?? existing?.startedAt;
    const updatedCompletedAt =
      saved.completedAt ?? dates.completedAt ?? existing?.completedAt;

    this.mediaResolver.updateCachedProgress(
      usernameOrId,
      media,
      saved.progress,
      saved.status,
      updatedStartedAt,
      updatedCompletedAt,
    );

    return {
      synced: true,
      skipped: false,
      mediaId: media.id,
      title: media.title,
      episode: saved.progress,
      status: saved.status,
    };
  }

  private hasFuzzyDate(date?: FuzzyDate | null): boolean {
    return Boolean(date && (date.year || date.month || date.day));
  }

  private getTodayFuzzyDate(): FuzzyDate {
    const now = new Date();
    return {
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
    };
  }
}
