import { IAnimeClient } from '../../domain';
import { TtlCache } from '../../infrastructure/cache/TtlCache';
import { CACHE_TTL_MS } from '../../shared/constants';
import {
  MediaFormat,
  MediaInfo,
  MediaListStatus,
  UserMediaListEntry,
} from '../../shared/types';
import { TitleTranslatorService } from './TitleTranslatorService';

export interface ResolvedMediaResult {
  media: MediaInfo;
  listEntry?: UserMediaListEntry;
}

const ACTIVE_LIST_STATUSES = new Set<MediaListStatus>([
  'CURRENT',
  'REPEATING',
  'PLANNING',
]);

const TV_FORMATS = new Set<MediaFormat>(['TV', 'ONA', 'TV_SHORT']);
const EXTRA_FORMATS = new Set<MediaFormat>(['OVA', 'SPECIAL', 'MUSIC']);

/**
 * Unified, cache-backed service for resolving anime titles to AniList media metadata
 * using query expansion, episode/format compatibility checks, and candidate scoring.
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

  expandSeasonShorthand(title: string): string {
    return title.replace(/\bS(\d{1,2})\b/gi, 'Season $1').trim();
  }

  extractSubTitles(title: string): string[] {
    const parts = title
      .split(/[!:|/]/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 3);

    const seen = new Set<string>();
    const unique: string[] = [];
    for (const part of parts) {
      const key = this.normalizeTitle(part);
      if (key && key !== this.normalizeTitle(title) && !seen.has(key)) {
        seen.add(key);
        unique.push(part);
      }
    }
    return unique;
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
    episode?: number | null,
  ): Promise<ResolvedMediaResult | null> {
    const expandedTitle = this.expandSeasonShorthand(rawTitle);
    const normalized = this.normalizeTitle(expandedTitle);
    if (!normalized) return null;

    const cacheKey = `${normalized}::${episode ?? 'any'}`;
    const userList = usernameOrId
      ? await this.getUserList(usernameOrId).catch(
          () => [] as UserMediaListEntry[],
        )
      : [];
    const userMediaMap = new Map(userList.map((e) => [e.mediaId, e]));

    // 1. Check resolved title cache (0 API calls)
    const cachedMedia = this.resolvedMediaCache.get(cacheKey);
    if (cachedMedia && this.isEpisodeCompatible(cachedMedia, episode)) {
      return {
        media: cachedMedia,
        listEntry: userMediaMap.get(cachedMedia.id),
      };
    }

    // 2. Exact match against user's anime list (full title or sub-title, 0 search API calls)
    const listMatch = this.findExactListMatch(expandedTitle, userList, episode);
    if (listMatch) {
      this.resolvedMediaCache.set(cacheKey, listMatch.media);
      return {
        media: listMatch.media,
        listEntry: listMatch,
      };
    }

    // 3. Primary AniList search using expanded title
    const candidates = new Map<number, MediaInfo>();
    const addCandidates = (items: MediaInfo[]) => {
      for (const item of items) {
        if (!candidates.has(item.id)) {
          candidates.set(item.id, item);
        }
      }
    };

    addCandidates(await this.aniListClient.searchAnime(expandedTitle));

    // 4. Fallback searches if empty, no episode-compatible match, or weak score
    const bestInitial = this.pickBestCandidate(
      Array.from(candidates.values()),
      expandedTitle,
      episode,
      userMediaMap,
    );

    const needsFallback =
      !bestInitial ||
      !this.isEpisodeCompatible(bestInitial.media, episode) ||
      bestInitial.score < 25;

    if (needsFallback) {
      const fallbackQueries = this.buildFallbackQueries(expandedTitle);
      for (const query of fallbackQueries.slice(0, 2)) {
        addCandidates(await this.aniListClient.searchAnime(query));
      }
    }

    // 5. Translation fallback when still empty
    if (candidates.size === 0) {
      const translated = await this.translator.toEnglish(expandedTitle);
      const fuzzyEntry = this.findFuzzyListMatch(translated, userList, episode);
      if (fuzzyEntry) {
        this.resolvedMediaCache.set(cacheKey, fuzzyEntry.media);
        return {
          media: fuzzyEntry.media,
          listEntry: fuzzyEntry,
        };
      }

      if (this.normalizeTitle(translated) !== normalized) {
        addCandidates(await this.aniListClient.searchAnime(translated));
      }
    }

    const best = this.pickBestCandidate(
      Array.from(candidates.values()),
      expandedTitle,
      episode,
      userMediaMap,
    );

    if (!best) return null;

    this.resolvedMediaCache.set(cacheKey, best.media);
    return {
      media: best.media,
      listEntry: userMediaMap.get(best.media.id),
    };
  }

  private isEpisodeCompatible(
    media: MediaInfo,
    episode?: number | null,
  ): boolean {
    if (!episode || !media.episodes) return true;
    return episode <= media.episodes;
  }

  private buildFallbackQueries(expandedTitle: string): string[] {
    const queries: string[] = [];
    const seen = new Set<string>([this.normalizeTitle(expandedTitle)]);

    for (const sub of this.extractSubTitles(expandedTitle)) {
      const key = this.normalizeTitle(sub);
      if (key && !seen.has(key)) {
        seen.add(key);
        queries.push(sub);
      }
    }

    if (/\bPart\s*\d+\b/i.test(expandedTitle)) {
      const withoutPart = expandedTitle
        .replace(/\bPart\s*\d+\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      const key = this.normalizeTitle(withoutPart);
      if (key && !seen.has(key)) {
        seen.add(key);
        queries.push(withoutPart);
      }
    }

    return queries;
  }

  private pickBestCandidate(
    candidates: MediaInfo[],
    queryTitle: string,
    episode: number | null | undefined,
    userMediaMap: Map<number, UserMediaListEntry>,
  ): { media: MediaInfo; score: number } | null {
    let best: { media: MediaInfo; score: number } | null = null;

    for (const media of candidates) {
      const score = this.scoreCandidate(
        media,
        queryTitle,
        episode,
        userMediaMap.get(media.id),
      );
      if (!best || score > best.score) {
        best = { media, score };
      }
    }

    return best;
  }

  private scoreCandidate(
    media: MediaInfo,
    queryTitle: string,
    episode: number | null | undefined,
    userEntry?: UserMediaListEntry,
  ): number {
    let score = 0;
    const compatible = this.isEpisodeCompatible(media, episode);

    // 1. Episode compatibility
    if (episode && media.episodes) {
      score += compatible ? 25 : -100;
    }

    // 2. Format preference vs explicit keywords in query
    const lowerQuery = queryTitle.toLowerCase();
    const wantsOva = /\b(ova|oad)\b/i.test(lowerQuery);
    const wantsSpecial = /\bspecial\b/i.test(lowerQuery);
    const wantsMovie = /\b(movie|film)\b/i.test(lowerQuery);
    const wantsMusic = /\bmusic\b/i.test(lowerQuery);

    if (media.format) {
      if (
        (wantsOva && media.format === 'OVA') ||
        (wantsSpecial && media.format === 'SPECIAL') ||
        (wantsMovie && media.format === 'MOVIE') ||
        (wantsMusic && media.format === 'MUSIC')
      ) {
        score += 40;
      } else if (!wantsOva && !wantsSpecial && !wantsMovie && !wantsMusic) {
        if (TV_FORMATS.has(media.format)) {
          score += 30;
        } else if (EXTRA_FORMATS.has(media.format)) {
          score -= 40;
        } else if (media.format === 'MOVIE') {
          score += episode && episode > 1 ? -30 : -10;
        }
      }
    }

    // 3. Title similarity
    const normQuery = this.normalizeTitle(queryTitle);
    const subNorms = this.extractSubTitles(queryTitle).map((s) =>
      this.normalizeTitle(s),
    );
    const candidateTitles = this.getCandidateTitles(media).map((t) =>
      this.normalizeTitle(t),
    );

    if (candidateTitles.includes(normQuery)) {
      score += 40;
    } else if (
      subNorms.some((sub) => sub && candidateTitles.includes(sub))
    ) {
      score += 30;
    } else {
      const queryWords = this.extractSignificantWords(queryTitle);
      let maxRatio = 0;
      for (const ct of candidateTitles) {
        const cWords = new Set(this.extractSignificantWords(ct));
        if (queryWords.length > 0 && cWords.size > 0) {
          const overlap = queryWords.filter((w) => cWords.has(w)).length;
          const ratio = overlap / Math.max(queryWords.length, cWords.size);
          if (ratio > maxRatio) maxRatio = ratio;
        }
      }
      score += Math.round(maxRatio * 25);
    }

    // 4. Season & Part alignment
    const queryMeta = this.extractSeasonPart(queryTitle);
    const mediaMeta = this.extractSeasonPart(
      `${media.title} ${media.englishTitle ?? ''}`,
    );

    if (queryMeta.season !== null) {
      if (mediaMeta.season === queryMeta.season) {
        score += 35;
      } else {
        score -= 25;
      }
    }

    if (queryMeta.part !== null) {
      if (mediaMeta.part === queryMeta.part) {
        score += 25;
      } else {
        score -= 20;
      }
    }

    // 5. User list priority (only when episode fits)
    if (userEntry && compatible) {
      score += ACTIVE_LIST_STATUSES.has(userEntry.status) ? 45 : 15;
    }

    return score;
  }

  private extractSeasonPart(text: string): {
    season: number | null;
    part: number | null;
  } {
    const seasonMatch =
      text.match(/\b(?:Season|Musim)\s*(\d{1,2})\b/i) ??
      text.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+Season\b/i) ??
      text.match(/\bS(\d{1,2})\b/i);
    const partMatch = text.match(/\b(?:Part|Cour)\s*(\d{1,2})\b/i);

    return {
      season: seasonMatch ? parseInt(seasonMatch[1], 10) : null,
      part: partMatch ? parseInt(partMatch[1], 10) : null,
    };
  }

  private findExactListMatch(
    expandedTitle: string,
    userList: UserMediaListEntry[],
    episode?: number | null,
  ): UserMediaListEntry | undefined {
    const targets = [
      this.normalizeTitle(expandedTitle),
      ...this.extractSubTitles(expandedTitle).map((s) =>
        this.normalizeTitle(s),
      ),
    ].filter(Boolean);

    const matches: UserMediaListEntry[] = [];
    for (const entry of userList) {
      if (!this.isEpisodeCompatible(entry.media, episode)) continue;

      const candidateNorms = this.getCandidateTitles(entry.media).map((t) =>
        this.normalizeTitle(t),
      );
      if (targets.some((target) => candidateNorms.includes(target))) {
        matches.push(entry);
      }
    }

    if (matches.length === 0) return undefined;

    matches.sort(
      (a, b) =>
        this.scoreCandidate(b.media, expandedTitle, episode, b) -
        this.scoreCandidate(a.media, expandedTitle, episode, a),
    );
    return matches[0];
  }

  private findFuzzyListMatch(
    query: string,
    userList: UserMediaListEntry[],
    episode?: number | null,
  ): UserMediaListEntry | undefined {
    const queryWords = this.extractSignificantWords(query);
    if (queryWords.length === 0) return undefined;

    let bestEntry: UserMediaListEntry | undefined;
    let maxOverlap = 0;

    for (const entry of userList) {
      if (!this.isEpisodeCompatible(entry.media, episode)) continue;

      for (const candidate of this.getCandidateTitles(entry.media)) {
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

  private getCandidateTitles(media: MediaInfo): string[] {
    return [media.title, media.englishTitle, ...(media.synonyms ?? [])].filter(
      (t): t is string => Boolean(t),
    );
  }

  private extractSignificantWords(text: string): string[] {
    return this.normalizeTitle(text)
      .split(' ')
      .filter((w) => w.length > 2);
  }
}
