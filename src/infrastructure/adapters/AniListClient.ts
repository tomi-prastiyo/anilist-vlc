import { IAnimeClient } from '../../domain';
import {
  ANILIST_ENDPOINTS,
  RATE_LIMIT_DEFAULTS,
} from '../../shared/constants';
import {
  AnimeReleaseStatus,
  AuthProfile,
  MediaInfo,
  MediaListStatus,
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
        query ($page: Int, $perPage: Int, $userId: Int) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { hasNextPage }
            mediaList(userId: $userId, status_in: [CURRENT, PLANNING, REPEATING], type: ANIME, sort: UPDATED_TIME_DESC) {
              mediaId
              progress
              status
              media { ${MEDIA_FIELDS} }
            }
          }
        }
      `
      : `
        query ($page: Int, $perPage: Int, $userName: String) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { hasNextPage }
            mediaList(userName: $userName, status_in: [CURRENT, PLANNING, REPEATING], type: ANIME, sort: UPDATED_TIME_DESC) {
              mediaId
              progress
              status
              media { ${MEDIA_FIELDS} }
            }
          }
        }
      `;

    const allEntries: UserMediaListEntry[] = [];
    let page = 1;
    let hasNextPage = true;

    while (hasNextPage) {
      const variables = isId
        ? { page, perPage: 50, userId: usernameOrId }
        : { page, perPage: 50, userName: usernameOrId };

      const data = await this.query<{
        Page: {
          pageInfo: { hasNextPage: boolean };
          mediaList: Array<{
            mediaId: number;
            progress: number;
            status: MediaListStatus;
            media: RawMedia;
          }>;
        };
      }>(graphql, variables);

      for (const item of data.Page.mediaList) {
        allEntries.push({
          mediaId: item.mediaId,
          progress: item.progress,
          status: item.status,
          media: mapMedia(item.media),
        });
      }

      hasNextPage = data.Page.pageInfo.hasNextPage;
      page++;
    }

    return allEntries;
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
  ): Promise<{ mediaId: number; progress: number; status: MediaListStatus }> {
    const graphql = status
      ? `
        mutation ($mediaId: Int, $progress: Int, $status: MediaListStatus) {
          SaveMediaListEntry(mediaId: $mediaId, progress: $progress, status: $status) {
            mediaId
            progress
            status
          }
        }
      `
      : `
        mutation ($mediaId: Int, $progress: Int) {
          SaveMediaListEntry(mediaId: $mediaId, progress: $progress) {
            mediaId
            progress
            status
          }
        }
      `;

    const variables: Record<string, unknown> = { mediaId, progress };
    if (status) variables.status = status;

    const data = await this.query<{
      SaveMediaListEntry: {
        mediaId: number;
        progress: number;
        status: MediaListStatus;
      };
    }>(graphql, variables, { authenticated: true });

    return data.SaveMediaListEntry;
  }
}
