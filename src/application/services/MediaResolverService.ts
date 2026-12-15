import { IAnimeClient } from '../../domain';
import { TtlCache } from '../../infrastructure/cache/TtlCache';
import { CACHE_TTL_MS, DEFAULTS } from '../../shared/constants';
import {
  FuzzyDate,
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

const TIER1_STATUSES = new Set<MediaListStatus>([
  'CURRENT',
  'REPEATING',
  'PLANNING',
]);

const TIER2_STATUSES = new Set<MediaListStatus>(['COMPLETED', 'PAUSED']);
const TV_FORMATS = new Set<MediaFormat>(['TV', 'ONA', 'TV_SHORT']);
const EXTRA_FORMATS = new Set<MediaFormat>(['OVA', 'SPECIAL', 'MUSIC']);

/**
 * Unified, cache-backed service for resolving anime titles to AniList media metadata
 * using 3-tier priority (Active List -> Completed/Paused List -> Global Search),
 * release year matching, query expansion, and duration-aware candidate scoring.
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

  stripYearSuffix(title: string): string {
    return title
      .replace(/\s*\((?:19|20)\d{2}\)\s*/g, ' ')
      .replace(/\s+(?:19|20)\d{2}$/, '')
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
    startedAt?: FuzzyDate,
    completedAt?: FuzzyDate,
  ): void {
    if (!usernameOrId) return;
    const cacheKey = String(usernameOrId);
    const current = this.userListCache.get(cacheKey);
    if (!current) return;

    const index = current.findIndex((entry) => entry.mediaId === media.id);
    if (index !== -1) {
      current[index] = {
        ...current[index],
        progress,
        status,
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
      };
    } else {
      current.unshift({
        mediaId: media.id,
        progress,
        status,
        ...(startedAt ? { startedAt } : {}),
        ...(completedAt ? { completedAt } : {}),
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
    playbackLengthSeconds?: number,
    year?: number | null,
  ): Promise<ResolvedMediaResult | null> {
    const expandedTitle = this.expandSeasonShorthand(rawTitle);
    const normalized = this.normalizeTitle(expandedTitle);
    if (!normalized) return null;

    const cacheKey = `${normalized}::${episode ?? 'any'}::${this.getDurationBucket(episode, playbackLengthSeconds)}::${year ?? 'any'}`;
    const userList = usernameOrId
      ? await this.getUserList(usernameOrId).catch(
          () => [] as UserMediaListEntry[],
        )
      : [];
    const userMediaMap = new Map(userList.map((e) => [e.mediaId, e]));

    // 0. Check resolved title cache (0 API calls)
    const cachedMedia = this.resolvedMediaCache.get(cacheKey);
    if (cachedMedia && this.isCompatible(cachedMedia, episode, year)) {
      return {
        media: cachedMedia,
        listEntry: userMediaMap.get(cachedMedia.id),
      };
    }

    const tier1List = userList.filter((e) => TIER1_STATUSES.has(e.status));
    const tier2List = userList.filter((e) => TIER2_STATUSES.has(e.status));

    // Tier 1: Active list (CURRENT / REPEATING / PLANNING) — 0 search API calls
    const tier1Match = this.findExactListMatch(
      expandedTitle,
      tier1List,
      episode,
      playbackLengthSeconds,
      year,
    );
    if (tier1Match) {
      this.resolvedMediaCache.set(cacheKey, tier1Match.media);
      return {
        media: tier1Match.media,
        listEntry: tier1Match,
      };
    }

    // Tier 2: Inactive list (COMPLETED / PAUSED) — 0 search API calls
    const tier2Match = this.findExactListMatch(
      expandedTitle,
      tier2List,
      episode,
      playbackLengthSeconds,
      year,
    );
    if (tier2Match) {
      this.resolvedMediaCache.set(cacheKey, tier2Match.media);
      return {
        media: tier2Match.media,
        listEntry: tier2Match,
      };
    }

    // Tier 3: Global AniList search
    const candidates = new Map<number, MediaInfo>();
    const addCandidates = (items: MediaInfo[]) => {
      for (const item of items) {
        if (!candidates.has(item.id)) {
          candidates.set(item.id, item);
        }
      }
    };

    const primaryQuery = year ? `${expandedTitle} (${year})` : expandedTitle;
    addCandidates(await this.aniListClient.searchAnime(primaryQuery));

    if (year && candidates.size === 0) {
      addCandidates(await this.aniListClient.searchAnime(expandedTitle));
    }

    const bestInitial = this.pickBestCandidate(
      Array.from(candidates.values()),
      expandedTitle,
      episode,
      userMediaMap,
      playbackLengthSeconds,
      year,
    );

    const needsFallback =
      !bestInitial ||
      !this.isCompatible(bestInitial.media, episode, year) ||
      bestInitial.score < 25;

    if (needsFallback) {
      const fallbackQueries = this.buildFallbackQueries(expandedTitle);
      for (const query of fallbackQueries.slice(0, 2)) {
        addCandidates(await this.aniListClient.searchAnime(query));
      }
    }

    // Translation fallback when search returns empty
    if (candidates.size === 0) {
      const translated = await this.translator.toEnglish(expandedTitle);
      const fuzzyTier1 = this.findFuzzyListMatch(
        translated,
        tier1List,
        episode,
        playbackLengthSeconds,
        year,
      );
      const fuzzyMatch =
        fuzzyTier1 ??
        this.findFuzzyListMatch(
          translated,
          tier2List,
          episode,
          playbackLengthSeconds,
          year,
        );

      if (fuzzyMatch) {
        this.resolvedMediaCache.set(cacheKey, fuzzyMatch.media);
        return {
          media: fuzzyMatch.media,
          listEntry: fuzzyMatch,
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
      playbackLengthSeconds,
      year,
    );

    if (!best) return null;

    this.resolvedMediaCache.set(cacheKey, best.media);
    return {
      media: best.media,
      listEntry: userMediaMap.get(best.media.id),
    };
  }

  private getDurationBucket(
    episode?: number | null,
    playbackLengthSeconds?: number,
  ): string {
    if (!this.isLongSingleVideo(episode, playbackLengthSeconds)) {
      return 'std';
    }
    return `long-${Math.round((playbackLengthSeconds ?? 0) / 900)}`;
  }

  private isLongSingleVideo(
    episode?: number | null,
    playbackLengthSeconds?: number,
  ): boolean {
    if (
      !playbackLengthSeconds ||
      playbackLengthSeconds < DEFAULTS.MOVIE_DURATION_THRESHOLD_SECONDS
    ) {
      return false;
    }
    return !episode || episode === 1;
  }

  private isMovieDurationMatch(
    media: MediaInfo,
    playbackLengthSeconds?: number,
  ): boolean {
    if (
      !playbackLengthSeconds ||
      !media.duration ||
      media.duration < DEFAULTS.MIN_MOVIE_DURATION_MINUTES
    ) {
      return false;
    }
    const playbackMinutes = playbackLengthSeconds / 60;
    return (
      Math.abs(playbackMinutes - media.duration) <=
      DEFAULTS.MOVIE_DURATION_TOLERANCE_MINUTES
    );
  }

  private isEpisodeCompatible(
    media: MediaInfo,
    episode?: number | null,
  ): boolean {
    if (!episode || !media.episodes) return true;
    return episode <= media.episodes;
  }

  private isYearCompatible(media: MediaInfo, year?: number | null): boolean {
    if (!year || !media.year) return true;
    return media.year === year;
  }

  private isCompatible(
    media: MediaInfo,
    episode?: number | null,
    year?: number | null,
  ): boolean {
    return (
      this.isEpisodeCompatible(media, episode) &&
      this.isYearCompatible(media, year)
    );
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
    playbackLengthSeconds?: number,
    year?: number | null,
  ): { media: MediaInfo; score: number } | null {
    let best: { media: MediaInfo; score: number } | null = null;

    for (const media of candidates) {
      const score = this.scoreCandidate(
        media,
        queryTitle,
        episode,
        userMediaMap.get(media.id),
        playbackLengthSeconds,
        year,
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
    playbackLengthSeconds?: number,
    year?: number | null,
  ): number {
    let score = 0;
    const epCompatible = this.isEpisodeCompatible(media, episode);
    const yearCompatible = this.isYearCompatible(media, year);
    const longVideo = this.isLongSingleVideo(episode, playbackLengthSeconds);

    // 1. Hard guard against impossible episode count (no penalty when episodes is null for ongoing anime)
    if (!epCompatible) {
      score -= 100;
    }

    // 2. Explicit release year alignment
    if (year && media.year) {
      score += yearCompatible ? 60 : -60;
    }

    // 3. Format & runtime preference vs explicit keywords in query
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
          if (episode && episode > 1) {
            score -= 30;
          } else if (
            longVideo &&
            this.isMovieDurationMatch(media, playbackLengthSeconds)
          ) {
            score += 55;
          } else if (
            playbackLengthSeconds &&
            playbackLengthSeconds < DEFAULTS.SHORT_VIDEO_MAX_SECONDS &&
            media.duration &&
            media.duration >= DEFAULTS.MIN_MOVIE_DURATION_MINUTES
          ) {
            score -= 35;
          } else if (!longVideo) {
            score -= 10;
          }
        }
      }
    }

    // Soft runtime alignment for non-Movie entries
    if (
      media.format !== 'MOVIE' &&
      playbackLengthSeconds &&
      playbackLengthSeconds >= DEFAULTS.MIN_SYNC_DURATION_SECONDS &&
      media.duration
    ) {
      const playbackMinutes = playbackLengthSeconds / 60;
      if (
        Math.abs(playbackMinutes - media.duration) <=
        DEFAULTS.EPISODE_DURATION_TOLERANCE_MINUTES
      ) {
        score += 10;
      }
    }

    // 4. Title similarity (including year-stripped match for remakes like "Magic Knight Rayearth (2026)")
    const normQuery = this.normalizeTitle(queryTitle);
    const subNorms = this.extractSubTitles(queryTitle).map((s) =>
      this.normalizeTitle(s),
    );
    const candidateTitles = this.getCandidateTitles(media).map((t) =>
      this.normalizeTitle(t),
    );
    const strippedCandidateTitles = this.getCandidateTitles(media).map((t) =>
      this.normalizeTitle(this.stripYearSuffix(t)),
    );

    if (candidateTitles.includes(normQuery)) {
      score += 40;
    } else if (
      yearCompatible &&
      strippedCandidateTitles.includes(normQuery)
    ) {
      score += 35;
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

    // 5. Season & Part alignment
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

    // 6. Currently airing boost when no specific old year was requested
    if (!year && media.status === 'RELEASING') {
      score += 10;
    }

    // 7. User list priority (only when episode & year are compatible)
    if (userEntry && epCompatible && yearCompatible) {
      score += TIER1_STATUSES.has(userEntry.status) ? 45 : 15;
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
    playbackLengthSeconds?: number,
    year?: number | null,
  ): UserMediaListEntry | undefined {
    const targets = [
      this.normalizeTitle(expandedTitle),
      ...this.extractSubTitles(expandedTitle).map((s) =>
        this.normalizeTitle(s),
      ),
    ].filter(Boolean);

    const longVideo = this.isLongSingleVideo(episode, playbackLengthSeconds);
    const queryWords = this.extractSignificantWords(expandedTitle);
    const matches: UserMediaListEntry[] = [];

    for (const entry of userList) {
      if (!this.isCompatible(entry.media, episode, year)) continue;

      const candidateTitles = this.getCandidateTitles(entry.media);
      const candidateNorms = candidateTitles.map((t) => this.normalizeTitle(t));
      const strippedNorms = candidateTitles.map((t) =>
        this.normalizeTitle(this.stripYearSuffix(t)),
      );

      const isExact = targets.some(
        (target) =>
          candidateNorms.includes(target) || strippedNorms.includes(target),
      );

      let isFranchiseMovieMatch = false;
      if (
        !isExact &&
        longVideo &&
        entry.media.format === 'MOVIE' &&
        TIER1_STATUSES.has(entry.status) &&
        this.isMovieDurationMatch(entry.media, playbackLengthSeconds) &&
        queryWords.length > 0
      ) {
        isFranchiseMovieMatch = candidateTitles.some((t) => {
          const cWords = new Set(this.extractSignificantWords(t));
          const overlap = queryWords.filter((w) => cWords.has(w)).length;
          return overlap >= Math.min(2, queryWords.length);
        });
      }

      if (isExact || isFranchiseMovieMatch) {
        matches.push(entry);
      }
    }

    if (matches.length === 0) return undefined;

    matches.sort(
      (a, b) =>
        this.scoreCandidate(
          b.media,
          expandedTitle,
          episode,
          b,
          playbackLengthSeconds,
          year,
        ) -
        this.scoreCandidate(
          a.media,
          expandedTitle,
          episode,
          a,
          playbackLengthSeconds,
          year,
        ),
    );
    return matches[0];
  }

  private findFuzzyListMatch(
    query: string,
    userList: UserMediaListEntry[],
    episode?: number | null,
    playbackLengthSeconds?: number,
    year?: number | null,
  ): UserMediaListEntry | undefined {
    const queryWords = this.extractSignificantWords(query);
    if (queryWords.length === 0) return undefined;

    const candidates: Array<{ entry: UserMediaListEntry; overlap: number }> = [];

    for (const entry of userList) {
      if (!this.isCompatible(entry.media, episode, year)) continue;

      let maxEntryOverlap = 0;
      for (const candidate of this.getCandidateTitles(entry.media)) {
        const candidateWords = new Set(this.extractSignificantWords(candidate));
        const overlap = queryWords.filter((w) => candidateWords.has(w)).length;
        if (overlap > maxEntryOverlap) {
          maxEntryOverlap = overlap;
        }
      }

      if (maxEntryOverlap >= 1) {
        candidates.push({ entry, overlap: maxEntryOverlap });
      }
    }

    if (candidates.length === 0) return undefined;

    candidates.sort((a, b) => {
      const scoreDiff =
        this.scoreCandidate(
          b.entry.media,
          query,
          episode,
          b.entry,
          playbackLengthSeconds,
          year,
        ) -
        this.scoreCandidate(
          a.entry.media,
          query,
          episode,
          a.entry,
          playbackLengthSeconds,
          year,
        );
      if (scoreDiff !== 0) return scoreDiff;
      return b.overlap - a.overlap;
    });

    return candidates[0].entry;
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
