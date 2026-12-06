import {
  AuthProfile,
  MediaInfo,
  MediaListStatus,
  UserMediaListEntry,
} from '../entities';

/**
 * Port defining AniList GraphQL API operations.
 */
export interface IAnimeClient {
  setAccessToken(token: string): void;
  getViewer(tokenOverride?: string): Promise<AuthProfile>;
  getUserAnimeList(usernameOrId: string | number): Promise<UserMediaListEntry[]>;
  searchAnime(query: string): Promise<MediaInfo[]>;
  saveProgress(
    mediaId: number,
    progress: number,
    status?: MediaListStatus,
  ): Promise<{ mediaId: number; progress: number; status: MediaListStatus }>;
}
