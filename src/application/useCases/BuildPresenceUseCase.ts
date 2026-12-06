import { DiscordActivity } from '../../domain';
import { ANILIST_ENDPOINTS, DISCORD_LIMITS } from '../../shared/constants';
import {
  AuthProfile,
  MediaInfo,
  ParsedTitle,
  PlaybackStatus,
} from '../../shared/types';

export interface BuildPresenceInput {
  playback: PlaybackStatus;
  parsed: ParsedTitle;
  media?: MediaInfo;
  profile?: AuthProfile | null;
}

/**
 * Pure builder for Discord Rich Presence activity payloads.
 */
export class BuildPresenceUseCase {
  build(input: BuildPresenceInput): DiscordActivity {
    const { playback, parsed, media, profile } = input;
    const isPlaying = playback.state === 'playing';
    const stateIcon = isPlaying ? '▶' : '⏸';
    const title = media?.title || parsed.title || playback.rawTitle;

    let episodeInfo: string;
    if (parsed.episode !== null) {
      const total = media?.episodes ?? '?';
      episodeInfo = `${stateIcon} Episode ${parsed.episode}/${total}`;
      if (media?.episodes) {
        const pct = Math.min(
          100,
          Math.round((parsed.episode / media.episodes) * 100),
        );
        episodeInfo += ` (${pct}%)`;
      }
      if (!isPlaying) {
        episodeInfo += ' · Paused';
      }
    } else {
      episodeInfo = `${stateIcon} ${isPlaying ? 'Watching' : 'Paused'}`;
    }

    const stateParts = [episodeInfo];
    if (media?.averageScore) {
      stateParts.push(`★ ${media.averageScore}/100`);
    }

    const tooltipParts = [
      title,
      media?.season && media?.year ? `${media.season} ${media.year}` : null,
      media?.genres?.slice(0, 2).join(', ') || null,
    ].filter((part): part is string => Boolean(part));

    const profileUrl = profile?.username
      ? `${ANILIST_ENDPOINTS.USER_BASE_URL}/${encodeURIComponent(profile.username)}`
      : undefined;

    const activity: DiscordActivity = {
      details: this.truncate(title, DISCORD_LIMITS.MAX_TEXT_LENGTH),
      detailsUrl: media?.siteUrl,
      state: this.truncate(stateParts.join('  '), DISCORD_LIMITS.MAX_TEXT_LENGTH),
      instance: true,
      largeImageKey: media?.coverImage || DISCORD_LIMITS.FALLBACK_IMAGE_KEY,
      largeImageUrl: media?.siteUrl || media?.coverImage,
      largeImageText: this.truncate(
        tooltipParts.join(' · ') || DISCORD_LIMITS.FALLBACK_TEXT,
        DISCORD_LIMITS.MAX_TEXT_LENGTH,
      ),
      smallImageKey: profile?.avatarUrl || DISCORD_LIMITS.FALLBACK_IMAGE_KEY,
      smallImageUrl: profileUrl,
      smallImageText: this.truncate(
        profile?.username
          ? `AniList: ${profile.username}`
          : DISCORD_LIMITS.FALLBACK_TEXT,
        DISCORD_LIMITS.MAX_TEXT_LENGTH,
      ),
      type: DISCORD_LIMITS.ACTIVITY_TYPE_WATCHING,
    };

    if (isPlaying && playback.length > 0) {
      const nowSec = Math.round(Date.now() / 1000);
      activity.startTimestamp = Math.round(nowSec - playback.time);
      activity.endTimestamp = Math.round(
        nowSec + Math.max(0, playback.length - playback.time),
      );
    }

    const buttons: Array<{ label: string; url: string }> = [];
    if (media?.siteUrl) {
      buttons.push({ label: 'View Anime', url: media.siteUrl });
    }
    if (profileUrl) {
      buttons.push({ label: 'AniList Profile', url: profileUrl });
    }
    if (buttons.length > 0) {
      activity.buttons = buttons;
    }

    return activity;
  }

  private truncate(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return `${text.slice(0, maxLength - 3)}...`;
  }
}
