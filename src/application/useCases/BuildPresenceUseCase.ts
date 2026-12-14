import { DiscordActivity } from '../../domain';
import { ANILIST_ENDPOINTS, DISCORD_LIMITS } from '../../shared/constants';
import { formatClock, formatSourceLabel } from '../../shared/formatters';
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
    const isMovie = media?.format === 'MOVIE';
    const title = media?.title || parsed.title || playback.rawTitle;
    const scoreLabel = media?.averageScore
      ? `★ ${(media.averageScore / 10).toFixed(1)}`
      : null;
    const pauseClock =
      !isPlaying && playback.length > 0
        ? ` (${formatClock(playback.time)} / ${formatClock(playback.length)})`
        : '';

    let primaryState: string;
    if (isMovie) {
      primaryState = isPlaying
        ? ['Movie', scoreLabel].filter(Boolean).join(' · ')
        : `⏸ Movie · Paused${pauseClock}`;
    } else if (parsed.episode !== null) {
      const epLabel = media?.episodes
        ? `Ep ${parsed.episode} of ${media.episodes}`
        : `Ep ${parsed.episode}`;
      primaryState = isPlaying
        ? [epLabel, scoreLabel].filter(Boolean).join(' · ')
        : `⏸ ${epLabel} · Paused${pauseClock}`;
    } else {
      primaryState = isPlaying
        ? ['Watching', scoreLabel].filter(Boolean).join(' · ')
        : `⏸ Paused${pauseClock}`;
    }

    const tooltipParts = [
      title,
      media?.season && media?.year ? `${media.season} ${media.year}` : null,
      media?.genres?.slice(0, 2).join(', ') || null,
    ].filter((part): part is string => Boolean(part));

    const profileUrl = profile?.username
      ? `${ANILIST_ENDPOINTS.USER_BASE_URL}/${encodeURIComponent(profile.username)}`
      : undefined;

    const sourceLabel = formatSourceLabel(playback.source);
    const smallImageParts = [
      sourceLabel ? `Watching on ${sourceLabel}` : null,
      profile?.username ? `AniList: ${profile.username}` : null,
    ].filter((part): part is string => Boolean(part));

    const activity: DiscordActivity = {
      details: this.truncate(title, DISCORD_LIMITS.MAX_TEXT_LENGTH),
      detailsUrl: media?.siteUrl,
      state: this.truncate(primaryState, DISCORD_LIMITS.MAX_TEXT_LENGTH),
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
        smallImageParts.join(' · ') || DISCORD_LIMITS.FALLBACK_TEXT,
        DISCORD_LIMITS.MAX_TEXT_LENGTH,
      ),
      type: DISCORD_LIMITS.ACTIVITY_TYPE_WATCHING,
      statusDisplayType: DISCORD_LIMITS.STATUS_DISPLAY_DETAILS,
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
