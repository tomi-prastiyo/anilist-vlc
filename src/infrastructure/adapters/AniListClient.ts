import { IAnimeClient } from '../../domain';
import {
  ANILIST_ENDPOINTS,
  RATE_LIMIT_DEFAULTS,
} from '../../shared/constants';
import {
  AnimeReleaseStatus,
  AuthProfile,
  FuzzyDate,
  MediaFormat,
  MediaInfo,
  MediaListStatus,
  SaveProgressDates,
  UserMediaListEntry,
} from '../../shared/types';
import { logger } from '../logger';
import { sleep } from '../utils/async';
import { RateLimitManager, rateLimitManager } from './RateLimitManager';

const MEDIA_FIELDS = `
  id
  title { romaji english }
  synonyms
  coverImage { large }
  episodes
  duration
  format
  genres
  averageScore
  status
  season
  startDate { year }
`;

interface RawMedia {
  id: number;
  title: { romaji: string; english?: string | null };
  synonyms?: string[] | null;
  coverImage?: { large?: string | null } | null;
  episodes?: number | null;
  duration?: number | null;
  format?: string | null;
  genres?: string[] | null;
  averageScore?: number | null;
  status?: string | null;
  season?: string | null;
  startDate?: { year?: number | null } | null;
}

interface GraphQLResponse<T> {
  data: T;
  errors?: Array<{ message: string; status?: number }>;
}

function mapMedia(raw: RawMedia): MediaInfo {
  return {
    id: raw.id,
    title: raw.title.romaji,
    englishTitle: raw.title.english ?? undefined,
    synonyms: raw.synonyms ?? undefined,
    coverImage: raw.coverImage?.large ?? undefined,
    episodes: raw.episodes ?? undefined,
    duration: raw.duration ?? undefined,
    format: (raw.format as MediaFormat) ?? undefined,
    genres: raw.genres ?? undefined,
    averageScore: raw.averageScore ?? undefined,
    status: (raw.status as AnimeReleaseStatus) ?? undefined,
    season: raw.season ?? undefined,
    year: raw.startDate?.year ?? undefined,
    siteUrl: `${ANILIST_ENDPOINTS.ANIME_BASE_URL}/${raw.id}`,
  };
}

/**
 * Consolidated AniList GraphQL client backed by native fetch and singleton rate limiting.
 */
export class AniListClient implements IAnimeClient {
  constructor(
    private accessToken = '',
    private readonly limiter: RateLimitManager = rateLimitManager,
  ) {}

  setAccessToken(token: string): void {
    this.accessToken = token;
  }

  private async query<T>(
    graphqlQuery: string,
    variables: Record<string, unknown>,
    options: { authenticated?: boolean; tokenOverride?: string } = {},
  ): Promise<T> {
    return this.limiter.queueRequest(async () => {
      let attempt = 0;

      while (attempt < RATE_LIMIT_DEFAULTS.MAX_RETRIES) {
        const token = options.tokenOverride ?? this.accessToken;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };

        if (options.authenticated && token) {
          headers.Authorization = `Bearer ${token}`;
        }

        const response = await fetch(ANILIST_ENDPOINTS.GRAPHQL, {
          method: 'POST',
          headers,
          body: JSON.stringify({ query: graphqlQuery, variables }),
        });

        this.limiter.updateFromHeaders(response.headers);

        if (response.status === 429) {
          attempt++;
          await this.limiter.handleRateLimitError(response.headers);
          continue;
        }

        const payload = (await response.json()) as GraphQLResponse<T>;

        if (payload.errors?.length) {
          const firstError = payload.errors[0];
          if (firstError.status === 429) {
            attempt++;
            await this.limiter.handleRateLimitError(response.headers);
            continue;
          }
          if (
            firstError.message.includes('Too Many Requests') &&
            attempt + 1 < RATE_LIMIT_DEFAULTS.MAX_RETRIES
          ) {
            attempt++;
            logger.warn(
              `[AniListClient] Retrying rate-limited request (${attempt}/${RATE_LIMIT_DEFAULTS.MAX_RETRIES})`,
            );
            await sleep(Math.pow(2, attempt) * 1000);
            continue;
          }
          throw new Error(firstError.message);
        }

        if (!response.ok) {
          throw new Error(`AniList API request failed (${response.status})`);
        }

        return payload.data;
      }

      throw new Error('Max retries exceeded for AniList API request');
    });
  }

  async getViewer(tokenOverride?: string): Promise<AuthProfile> {
    const graphql = `
      query {
        Viewer {
          id
          name
          avatar { large }
        }
      }
    `;

    const data = await this.query<{
      Viewer: {
        id: number;
        name: string;
        avatar?: { large?: string | null } | null;
      };
    }>(graphql, {}, { authenticated: true, tokenOverride });

    return {
      userId: data.Viewer.id,
      username: data.Viewer.name,
      avatarUrl: data.Viewer.avatar?.large ?? undefined,
    };
  }

  async getUserAnimeList(
    usernameOrId: string | number,
  ): Promise<UserMediaListEntry[]> {
    const isId = typeof usernameOrId === 'number';
    const graphql = isId
      ? `
        query ($userId: Int) {
          MediaListCollection(userId: $userId, type: ANIME) {
            lists {
              entries {
                mediaId
                progress
                status
                startedAt { year month day }
                completedAt { year month day }
                media { ${MEDIA_FIELDS} }
              }
            }
          }
        }
      `
      : `
        query ($userName: String) {
          MediaListCollection(userName: $userName, type: ANIME) {
            lists {
              entries {
                mediaId
                progress
                status
                startedAt { year month day }
                completedAt { year month day }
                media { ${MEDIA_FIELDS} }
              }
            }
          }
        }
      `;

    const variables = isId
      ? { userId: usernameOrId }
      : { userName: usernameOrId };

    const data = await this.query<{
      MediaListCollection: {
        lists: Array<{
          entries: Array<{
            mediaId: number;
            progress: number;
            status: MediaListStatus;
            startedAt?: FuzzyDate | null;
            completedAt?: FuzzyDate | null;
            media: RawMedia;
          }>;
        }>;
      };
    }>(graphql, variables);

    const statusPriority: Record<MediaListStatus, number> = {
      CURRENT: 6,
      REPEATING: 5,
      PLANNING: 4,
      PAUSED: 3,
      COMPLETED: 2,
      DROPPED: 1,
    };

    const byMediaId = new Map<number, UserMediaListEntry>();
    for (const list of data.MediaListCollection?.lists ?? []) {
      for (const item of list.entries ?? []) {
        const existing = byMediaId.get(item.mediaId);
        if (
          !existing ||
          statusPriority[item.status] > statusPriority[existing.status]
        ) {
          byMediaId.set(item.mediaId, {
            mediaId: item.mediaId,
            progress: item.progress,
            status: item.status,
            startedAt: item.startedAt ?? undefined,
            completedAt: item.completedAt ?? undefined,
            media: mapMedia(item.media),
          });
        }
      }
    }

    return Array.from(byMediaId.values());
  }

  async searchAnime(queryText: string): Promise<MediaInfo[]> {
    const graphql = `
      query ($search: String, $page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(search: $search, type: ANIME) {
            ${MEDIA_FIELDS}
          }
        }
      }
    `;

    const data = await this.query<{ Page: { media: RawMedia[] } }>(graphql, {
      search: queryText,
      page: 1,
      perPage: 15,
    });

    return data.Page.media.map(mapMedia);
  }

  async saveProgress(
    mediaId: number,
    progress: number,
    status?: MediaListStatus,
    dates?: SaveProgressDates,
  ): Promise<{
    mediaId: number;
    progress: number;
    status: MediaListStatus;
    startedAt?: FuzzyDate;
    completedAt?: FuzzyDate;
  }> {
    const varDefs = ['$mediaId: Int', '$progress: Int'];
    const fieldArgs = ['mediaId: $mediaId', 'progress: $progress'];
    const variables: Record<string, unknown> = { mediaId, progress };

    if (status) {
      varDefs.push('$status: MediaListStatus');
      fieldArgs.push('status: $status');
      variables.status = status;
    }
    if (dates?.startedAt) {
      varDefs.push('$startedAt: FuzzyDateInput');
      fieldArgs.push('startedAt: $startedAt');
      variables.startedAt = dates.startedAt;
    }
    if (dates?.completedAt) {
      varDefs.push('$completedAt: FuzzyDateInput');
      fieldArgs.push('completedAt: $completedAt');
      variables.completedAt = dates.completedAt;
    }

    const graphql = `
      mutation (${varDefs.join(', ')}) {
        SaveMediaListEntry(${fieldArgs.join(', ')}) {
          mediaId
          progress
          status
          startedAt { year month day }
          completedAt { year month day }
        }
      }
    `;

    const data = await this.query<{
      SaveMediaListEntry: {
        mediaId: number;
        progress: number;
        status: MediaListStatus;
        startedAt?: FuzzyDate | null;
        completedAt?: FuzzyDate | null;
      };
    }>(graphql, variables, { authenticated: true });

    const entry = data.SaveMediaListEntry;
    return {
      mediaId: entry.mediaId,
      progress: entry.progress,
      status: entry.status,
      startedAt: entry.startedAt ?? undefined,
      completedAt: entry.completedAt ?? undefined,
    };
  }
}
