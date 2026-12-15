import { ITitleParser } from '../../domain';
import { ParsedTitle } from '../../shared/types';

const VIDEO_EXT_REGEX = /\.(mkv|mp4|avi|webm|mov|flv|m4v)$/i;

/**
 * Rule-based anime filename and stream title parser.
 * Preserves numeric titles (e.g., "86", "Mob Psycho 100", "Steins;Gate 0")
 * while cleanly extracting season and episode numbers.
 */
export class AnimeTitleParser implements ITitleParser {
  parse(rawTitle: string, episodeHint?: string): ParsedTitle {
    const year = this.extractYear(rawTitle);
    const cleaned = this.sanitize(rawTitle);
    const season = this.extractSeason(cleaned);

    if (episodeHint !== undefined && episodeHint !== '') {
      const hintNum = parseInt(episodeHint, 10);
      if (Number.isFinite(hintNum) && hintNum > 0) {
        return {
          title: this.finalCleanup(cleaned),
          episode: hintNum,
          season,
          ...(year !== null ? { year } : {}),
        };
      }
    }

    const { title, episode, detectedSeason } = this.extractEpisode(cleaned);
    return {
      title: this.finalCleanup(title),
      episode,
      season: season ?? detectedSeason,
      ...(year !== null ? { year } : {}),
    };
  }

  private extractYear(raw: string): number | null {
    const parenMatch = raw.match(/\((19\d{2}|20\d{2})\)/);
    if (parenMatch) {
      return parseInt(parenMatch[1], 10);
    }
    const inlineMatch = raw.match(
      /\s+\b(19\d{2}|20\d{2})\b(?=\s+-|\s+(?:Episode|Ep\.?|E)\s*\d|\s*$)/i,
    );
    if (inlineMatch) {
      return parseInt(inlineMatch[1], 10);
    }
    return null;
  }

  private sanitize(raw: string): string {
    let result = raw.trim();

    result = result
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');

    result = result.replace(VIDEO_EXT_REGEX, '');
    result = result.replace(/[\s_.]*\[[^\]]*\][\s_.]*/g, ' ');
    result = result.replace(/[\s_.]*【[^】]*】[\s_.]*/g, ' ');
    result = result.replace(/\s*\([^)]*\)\s*/g, ' ');

    if (!result.includes(' ')) {
      result = result.replace(/[._]/g, ' ');
    }

    result = result
      .replace(/\b(1080p|720p|480p|2160p|4K|HEVC|x264|x265|10bit|WEB-DL|BluRay|BD|Subbed|Dubbed|END)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return result;
  }

  private extractSeason(text: string): number | null {
    const seasonMatch =
      text.match(/\b(?:Season|Musim)\s*(\d{1,2})\b/i) ??
      text.match(/\b[SM](\d{1,2})\s*[:.\-\s]*E\d{1,4}\b/i) ??
      text.match(/\bS(\d{1,2})\b/i) ??
      text.match(/\b(\d{1,2})x\d{1,4}\b/i);

    if (!seasonMatch) return null;
    const num = parseInt(seasonMatch[1], 10);
    return Number.isFinite(num) && num > 0 ? num : null;
  }

  private extractEpisode(text: string): {
    title: string;
    episode: number | null;
    detectedSeason: number | null;
  } {
    if (/\bEpisode\s+Movie\b/i.test(text)) {
      return {
        title: text.replace(/\bEpisode\s+Movie\b/i, ''),
        episode: 1,
        detectedSeason: null,
      };
    }

    if (/\bEpisode\s+OVA\b/i.test(text)) {
      return {
        title: text.replace(/\bEpisode\s+OVA\b/i, ''),
        episode: null,
        detectedSeason: null,
      };
    }

    // 1. Season x Episode (e.g., "Attack on Titan 2x05")
    const sxeMatch = text.match(/\b(\d{1,2})x(\d{1,4})\b/i);
    if (sxeMatch) {
      const seasonNum = parseInt(sxeMatch[1], 10);
      const epNum = parseInt(sxeMatch[2], 10);
      if (epNum > 0) {
        return {
          title: text.slice(0, sxeMatch.index).trim(),
          episode: epNum,
          detectedSeason: seasonNum > 0 ? seasonNum : null,
        };
      }
    }

    // 1b. Compact Season+Episode format (e.g., "S1:E5", "S02E04", "M1 E12")
    const seMatch = text.match(
      /(?:\s*[-|]\s*)?\b[SM](\d{1,2})\s*[:.\-\s]*E(\d{1,4})\b/i,
    );
    if (seMatch && seMatch.index !== undefined) {
      const seasonNum = parseInt(seMatch[1], 10);
      const epNum = parseInt(seMatch[2], 10);
      if (epNum > 0) {
        return {
          title: text.slice(0, seMatch.index).trim(),
          episode: epNum,
          detectedSeason: seasonNum > 0 ? seasonNum : null,
        };
      }
    }

    // 2. Explicit episode keyword ("Episode 12", "Ep. 04", "E12")
    const explicitMatch = text.match(
      /(?:\s*[-|]\s*)?\b(?:episode|ep\.?|e)\s*[:.]?\s*(\d{1,4})\b/i,
    );
    if (explicitMatch && explicitMatch.index !== undefined) {
      const epNum = parseInt(explicitMatch[1], 10);
      if (epNum > 0) {
        return {
          title: text.slice(0, explicitMatch.index).trim(),
          episode: epNum,
          detectedSeason: null,
        };
      }
    }

    // 3. Dash-separated episode ("86 - Eighty Six - 01" or "Mob Psycho 100 - 05")
    const dashMatch = text.match(/\s+-\s+(\d{1,4})(?:v\d+)?(?:\s*$|\s+-\s+.*$)/i);
    if (dashMatch && dashMatch.index !== undefined) {
      const epNum = parseInt(dashMatch[1], 10);
      if (epNum > 0) {
        return {
          title: text.slice(0, dashMatch.index).trim(),
          episode: epNum,
          detectedSeason: null,
        };
      }
    }

    // 4. Versioned episode ("Some Anime Name 08v2")
    const versionMatch = text.match(/\s(\d{1,4})v\d+\b/i);
    if (versionMatch && versionMatch.index !== undefined) {
      const epNum = parseInt(versionMatch[1], 10);
      if (epNum > 0) {
        return {
          title: text.slice(0, versionMatch.index).trim(),
          episode: epNum,
          detectedSeason: null,
        };
      }
    }

    // 5. Trailing standalone positive number not part of Season/Part/Cour
    const trailingMatch = text.match(/\s(\d{1,4})$/);
    if (trailingMatch && trailingMatch.index !== undefined) {
      const prefix = text.slice(0, trailingMatch.index);
      const isSeasonOrPart = /\b(?:Season|Part|Cour|Musim|Vol\.?)$/i.test(
        prefix.trim(),
      );
      const epNum = parseInt(trailingMatch[1], 10);
      if (!isSeasonOrPart && epNum > 0) {
        return {
          title: prefix.trim(),
          episode: epNum,
          detectedSeason: null,
        };
      }
    }

    return {
      title: text,
      episode: null,
      detectedSeason: null,
    };
  }

  private finalCleanup(title: string): string {
    return title
      .replace(/[\s\-|:.]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
