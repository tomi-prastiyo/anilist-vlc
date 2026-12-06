import { IAnimeClient } from '../../domain';
import { TtlCache } from '../../infrastructure/cache/TtlCache';
import { CACHE_TTL_MS } from '../../shared/constants';
import {
  MediaInfo,
  MediaListStatus,
  UserMediaListEntry,
} from '../../shared/types';
import { TitleTranslatorService } from './TitleTranslatorService';

export interface ResolvedMediaResult {
  media: MediaInfo;
  listEntry?: UserMediaListEntry;
}

/**
 * Unified, cache-backed service for resolving anime titles to AniList media metadata.
 */
export class MediaResolverService {
  private readonly resolvedMediaCache = new TtlCache<string, MediaInfo>(
    CACHE_TTL_MS.RESOLVED_MEDIA,
  );
  private readonly userListCache = new TtlCache<string, UserMediaListEntry[]>(
    CACHE_TTL_MS.USER_LIST,
  );

  constructor(
    private readonly aniListClient: IAnimeClient,
    private readonly translator: TitleTranslatorService = new TitleTranslatorService(),
  ) {}

  normalizeTitle(title: string): string {
    return title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async getUserList(
    usernameOrId?: string | number,
    forceRefresh = false,
  ): Promise<UserMediaListEntry[]> {
    if (!usernameOrId) return [];

    const cacheKey = String(usernameOrId);
    if (!forceRefresh) {
      const cached = this.userListCache.get(cacheKey);
      if (cached) return cached;
    }

    const entries = await this.aniListClient.getUserAnimeList(usernameOrId);
    this.userListCache.set(cacheKey, entries);
    return entries;
  }

  updateCachedProgress(
    usernameOrId: string | number | undefined,
    media: MediaInfo,
    progress: number,
    status: MediaListStatus,
  ): void {
    if (!usernameOrId) return;
    const cacheKey = String(usernameOrId);
    const current = this.userListCache.get(cacheKey);
    if (!current) return;

    const index = current.findIndex((entry) => entry.mediaId === media.id);
    if (status === 'COMPLETED') {
      if (index !== -1) current.splice(index, 1);
      return;
    }

    if (index !== -1) {
      current[index] = { ...current[index], progress, status };
    } else {
      current.unshift({
        mediaId: media.id,
        progress,
        status,
        media,
      });
    }
  }

  clearCaches(): void {
    this.resolvedMediaCache.clear();
    this.userListCache.clear();
  }

  async resolve(
    rawTitle: string,
    usernameOrId?: string | number,
  ): Promise<ResolvedMediaResult | null> {
    const normalized = this.normalizeTitle(rawTitle);
    if (!normalized) return null;

    const userList = usernameOrId
      ? await this.getUserList(usernameOrId).catch(() => [] as UserMediaListEntry[])
      : [];

    // 1. Check resolved title cache (0 API calls)
    const cachedMedia = this.resolvedMediaCache.get(normalized);
    if (cachedMedia) {
      return {
        media: cachedMedia,
        listEntry: userList.find((e) => e.mediaId === cachedMedia.id),
      };
    }

    // 2. Exact normalized match against user's watching/planning list (0 search API calls)
    const exactListMatch = this.findExactListMatch(normalized, userList);
    if (exactListMatch) {
      this.resolvedMediaCache.set(normalized, exactListMatch.media);
      return {
        media: exactListMatch.media,
        listEntry: exactListMatch,
      };
    }

    // 3. Search AniList and prioritize titles present in user's list (1 API call)
    const searchResults = await this.aniListClient.searchAnime(rawTitle);
    if (searchResults.length > 0) {
      const userMediaMap = new Map(userList.map((e) => [e.mediaId, e]));
      const listPreferred = searchResults.find((m) => userMediaMap.has(m.id));
      const media = listPreferred ?? searchResults[0];
      this.resolvedMediaCache.set(normalized, media);
      return {
        media,
        listEntry: userMediaMap.get(media.id),
      };
    }

    // 4. Translation fallback + fuzzy token overlap against user's list
    const translated = await this.translator.toEnglish(rawTitle);
    const fuzzyEntry = this.findFuzzyListMatch(translated, userList);
    if (fuzzyEntry) {
      this.resolvedMediaCache.set(normalized, fuzzyEntry.media);
      return {
        media: fuzzyEntry.media,
        listEntry: fuzzyEntry,
      };
    }

    if (this.normalizeTitle(translated) !== normalized) {
      const translatedResults = await this.aniListClient.searchAnime(translated);
      if (translatedResults.length > 0) {
        const media = translatedResults[0];
        this.resolvedMediaCache.set(normalized, media);
        return {
          media,
          listEntry: userList.find((e) => e.mediaId === media.id),
        };
      }
    }

    return null;
  }

  private findExactListMatch(
    normalizedQuery: string,
    userList: UserMediaListEntry[],
  ): UserMediaListEntry | undefined {
    for (const entry of userList) {
      const candidates = [
        entry.media.title,
        entry.media.englishTitle,
        ...(entry.media.synonyms ?? []),
      ].filter((t): t is string => Boolean(t));

      for (const candidate of candidates) {
        if (this.normalizeTitle(candidate) === normalizedQuery) {
          return entry;
        }
      }
    }
    return undefined;
  }

  private findFuzzyListMatch(
    query: string,
    userList: UserMediaListEntry[],
  ): UserMediaListEntry | undefined {
    const queryWords = this.extractSignificantWords(query);
    if (queryWords.length === 0) return undefined;

    let bestEntry: UserMediaListEntry | undefined;
    let maxOverlap = 0;

    for (const entry of userList) {
      const candidates = [
        entry.media.title,
        entry.media.englishTitle,
        ...(entry.media.synonyms ?? []),
      ].filter((t): t is string => Boolean(t));

      for (const candidate of candidates) {
        const candidateWords = new Set(this.extractSignificantWords(candidate));
        const overlap = queryWords.filter((w) => candidateWords.has(w)).length;
        if (overlap > maxOverlap && overlap >= 1) {
          maxOverlap = overlap;
          bestEntry = entry;
        }
      }
    }

    return bestEntry;
  }

  private extractSignificantWords(text: string): string[] {
    return this.normalizeTitle(text)
      .split(' ')
      .filter((w) => w.length > 2);
  }
}
