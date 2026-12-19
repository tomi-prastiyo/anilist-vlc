/**
 * Shared host normalization, permission origin matching, and brand-suffix utilities
 * used across the Chrome extension service worker, popup, content scripts, and tests.
 */
((root) => {
  const DEFAULT_PORT = 47392;
  const PENDING_TTL_MS = 5 * 60 * 1000;
  const IFRAME_ORIGINS = ['https://*/*', 'http://*/*'];
  const BUILT_IN_HOSTS = [
    'bilibili.tv',
    'crunchyroll.com',
    'youtube.com',
    'disneyplus.com',
    'hotstar.com',
  ];

  const PLAYER_TITLE_SELECTORS = [
    '.title-field',
    'title-field',
    '[data-testid="video-title"]',
    '[data-testid*="player-title"]',
    '[data-testid*="content-title"]',
    '[class*="title-field"]',
  ];
  const PLAYER_SUBTITLE_SELECTORS = [
    '.subtitle-field',
    'subtitle-field',
    '[data-testid="video-subtitle"]',
    '[data-testid*="player-subtitle"]',
    '[data-testid*="episode-title"]',
    '[class*="subtitle-field"]',
  ];
  const SLIDER_SELECTOR =
    '[role="slider"], input[type="range"], progress-bar, .progress-bar';
  const CLOCK_SELECTOR =
    '.time-remaining-label, .time-remaining, [class*="time-remaining"], [class*="time-elapsed"], [class*="current-time"], [class*="duration"], time-remaining-label';
  const VOLUME_NOISE_RE = /volume|mute|audio|bright/i;

  const LEADING_BRAND_REGEX =
    /^(?:Disney\+(?:\s+Hotstar)?|Hotstar|Netflix|Prime\s+Video|Amazon\s+Prime\s+Video|Hulu|HIDIVE)\s*[-|—–·:]\s*/i;
  const COMMON_BRAND_REGEX =
    /\s*[-|—–·]\s*(?:Disney\+(?:\s+Hotstar)?|Hotstar|Netflix|Prime\s+Video|Amazon\s+Prime\s+Video|Hulu|HIDIVE|Bstation|Bilibili|AnimePahe|HiAnime|AniWatch|9anime|Gogoanime)(?:\s[^-|—–·]*)?$/i;
  const GENERIC_TITLE_REGEX =
    /^(?:disney\+?(?:\s*hotstar)?|hotstar|video\s*player|player|watch|tonton|nonton|stream|home|beranda|browse|search|profiles?|loading\.{0,3})$/i;

  function normalizeHost(input) {
    return String(input || '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/[/?#].*$/, '')
      .replace(/:\d+$/, '')
      .replace(/^\*\./, '')
      .replace(/^www\./, '');
  }

  function isValidHost(host) {
    const clean = normalizeHost(host);
    if (!clean || clean.startsWith('.') || clean.endsWith('.') || clean.includes('..')) {
      return false;
    }
    return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(clean);
  }

  function buildHostOrigins(host) {
    const clean = normalizeHost(host);
    if (!clean) return [];
    return [
      `https://${clean}/*`,
      `https://*.${clean}/*`,
      `http://${clean}/*`,
      `http://*.${clean}/*`,
    ];
  }

  function matchesHostOrigins(origins, host) {
    if (!Array.isArray(origins)) return false;
    const clean = normalizeHost(host);
    if (!clean) return false;

    const accepted = new Set([
      '*://*/*',
      'https://*/*',
      'http://*/*',
      `*://${clean}/*`,
      `*://*.${clean}/*`,
      `https://${clean}/*`,
      `https://*.${clean}/*`,
      `http://${clean}/*`,
      `http://*.${clean}/*`,
    ]);

    return origins.some((origin) => accepted.has(origin));
  }

  function isBuiltInHost(host) {
    const clean = normalizeHost(host);
    if (!clean) return false;
    return BUILT_IN_HOSTS.some(
      (builtIn) => clean === builtIn || clean.endsWith(`.${builtIn}`),
    );
  }

  function hasAllIframeOrigins(origins) {
    if (!Array.isArray(origins)) return false;
    return origins.includes('*://*/*') || origins.includes('https://*/*');
  }

  function stripSiteBrandSuffix(rawTitle, sourceSlug) {
    let raw = String(rawTitle || '').trim();
    if (!raw) return '';

    raw = raw
      .replace(/^(?:Watch|Tonton|Nonton|Stream)\s+/i, '')
      .replace(LEADING_BRAND_REGEX, '');

    const cleanSlug = String(sourceSlug || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');

    if (cleanSlug && cleanSlug !== 'web') {
      const escapedSlug = cleanSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const slugPattern = escapedSlug.replace(/plus/g, '(?:plus|\\+)');
      raw = raw.replace(
        new RegExp(`\\s*[-|—–·]\\s*${slugPattern}[^-|—–·]*$`, 'i'),
        '',
      );
    }

    raw = raw
      .replace(/\s+(?:on|di)\s+(?:Disney\+?(?:\s+Hotstar)?|Hotstar)\b.*$/i, '')
      .replace(COMMON_BRAND_REGEX, '')
      .replace(/\s*\b(?:Online|Free|Subbed|Dubbed|English\s+Sub)\b.*$/i, '')
      .trim();

    return raw;
  }

  function isGenericSiteTitle(text, sourceSlug) {
    const cleaned = stripSiteBrandSuffix(text, sourceSlug);
    if (!cleaned) return true;
    if (GENERIC_TITLE_REGEX.test(cleaned)) return true;

    const alpha = cleaned.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    if (!alpha) return true;

    const cleanSlug = String(sourceSlug || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

    if (cleanSlug && cleanSlug !== 'web' && alpha === cleanSlug) {
      return true;
    }

    return (
      alpha === 'disneyplus' ||
      alpha === 'disneyplushotstar' ||
      alpha === 'hotstar' ||
      alpha === 'bstation'
    );
  }

  function extractSeasonAndEpisode(text, options = {}) {
    const str = String(text || '');
    if (!str) return null;

    const compactSe = str.match(
      /(?:\s*[-|]\s*)?\b([SM])(\d{1,2})\s*[:.\-\s]*E(\d{1,4})\b/i,
    );
    if (compactSe && compactSe.index !== undefined) {
      const season = parseInt(compactSe[2], 10);
      const episode = parseInt(compactSe[3], 10);
      if (episode > 0) {
        return { season: season > 0 ? season : null, episode, index: compactSe.index };
      }
    }

    const verboseSe = str.match(
      /(?:\s*[-|]\s*)?\b(?:Season|Musim)\s*(\d{1,2})\s*[,:.\-\s]*(?:Episode|Eps?\.?|E)\s*[:.]?\s*(\d{1,4})\b/i,
    );
    if (verboseSe && verboseSe.index !== undefined) {
      const season = parseInt(verboseSe[1], 10);
      const episode = parseInt(verboseSe[2], 10);
      if (episode > 0) {
        return { season: season > 0 ? season : null, episode, index: verboseSe.index };
      }
    }

    const sxe = str.match(/(?:\s*[-|]\s*)?\b(\d{1,2})x(\d{1,4})\b/i);
    if (sxe && sxe.index !== undefined) {
      const season = parseInt(sxe[1], 10);
      const episode = parseInt(sxe[2], 10);
      if (episode > 0) {
        return { season: season > 0 ? season : null, episode, index: sxe.index };
      }
    }

    const epOnly = str.match(
      /(?:\s*[-|]\s*)?\b(?:Episode|Eps?\.?|E)\s*[:.]?\s*(\d{1,4})\b/i,
    );
    if (epOnly && epOnly.index !== undefined) {
      const episode = parseInt(epOnly[1], 10);
      if (episode > 0) {
        return { season: null, episode, index: epOnly.index };
      }
    }

    if (options.allowDash !== false) {
      const dashEp = str.match(/\s+-\s+(\d{1,4})(?:\s|$)/);
      if (dashEp && dashEp.index !== undefined) {
        const episode = parseInt(dashEp[1], 10);
        if (episode > 0) {
          return { season: null, episode, index: dashEp.index };
        }
      }
    }

    return null;
  }

  function parseEpisodeMetadata(titleText, subtitleText, sourceSlug) {
    const invertedWatch = String(titleText || '').match(
      /(?:^|[-|—–·]\s*)(?:Watch|Tonton|Nonton|Stream)\s+(?:Episode|Eps?\.?)\s*(\d{1,4})\s+(?:of|dari)\s+(.+)$/i,
    );
    if (invertedWatch) {
      const epNum = parseInt(invertedWatch[1], 10);
      const showTitle = stripSiteBrandSuffix(invertedWatch[2], sourceSlug);
      if (showTitle && !isGenericSiteTitle(showTitle, sourceSlug)) {
        return {
          title: showTitle.replace(/[-|:,\s]+$/, '').replace(/\s+/g, ' ').trim(),
          episode: epNum > 0 ? String(epNum) : '',
        };
      }
    }

    let cleanedTitle = stripSiteBrandSuffix(titleText, sourceSlug);
    if (isGenericSiteTitle(cleanedTitle, sourceSlug)) {
      return null;
    }

    let extracted = subtitleText
      ? extractSeasonAndEpisode(String(subtitleText))
      : null;

    if (!extracted) {
      extracted = extractSeasonAndEpisode(cleanedTitle);
      if (extracted && typeof extracted.index === 'number') {
        cleanedTitle = cleanedTitle.slice(0, extracted.index).trim();
      }
    }

    cleanedTitle = cleanedTitle
      .replace(/\s*\((?!19\d{2}\)|20\d{2}\))[^)]*\)\s*/g, ' ')
      .replace(/\s*\[[^\]]*\]\s*/g, ' ')
      .replace(/[-|:,\s]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();

    const season = extracted?.season || null;
    const episode = extracted?.episode || null;

    if (season === 1) {
      cleanedTitle = cleanedTitle
        .replace(/\s+(?:Season\s*1|Musim\s*1|S0?1|M0?1)$/i, '')
        .trim();
    }

    if (
      season &&
      season > 1 &&
      !/\b(?:season|musim|part|cour|s\d+|2nd|3rd|\d+th)\b/i.test(cleanedTitle)
    ) {
      cleanedTitle = `${cleanedTitle} Season ${season}`;
    }

    if (!cleanedTitle || isGenericSiteTitle(cleanedTitle, sourceSlug)) {
      return null;
    }

    return {
      title: cleanedTitle,
      episode: episode ? String(episode) : '',
    };
  }

  function extractFromMediaSession(meta, sourceSlug) {
    if (!meta || typeof meta !== 'object') return null;

    const title = String(meta.title || '').trim();
    const artist = String(meta.artist || '').trim();
    const album = String(meta.album || '').trim();

    const looksLikeEpisodeLine = (s) =>
      /^(?:[SM]\d+\s*[:.\-\s]*E\d+|(?:Season|Musim)\s*\d+|(?:Episode|Eps?\.?)\s*\d+)/i.test(
        s,
      );

    if (
      artist &&
      !isGenericSiteTitle(artist, sourceSlug) &&
      (looksLikeEpisodeLine(title) ||
        (!looksLikeEpisodeLine(artist) &&
          Boolean(extractSeasonAndEpisode(title)?.episode)))
    ) {
      const reversed = parseEpisodeMetadata(artist, title, sourceSlug);
      if (reversed) return reversed;
    }

    return (
      parseEpisodeMetadata(title, artist || album, sourceSlug) ||
      parseEpisodeMetadata(artist, album, sourceSlug) ||
      parseEpisodeMetadata(album, '', sourceSlug)
    );
  }

  function extractTitleFromUrl(urlStr) {
    let pathname = '';
    try {
      pathname = new URL(String(urlStr || '')).pathname;
    } catch {
      pathname = String(urlStr || '')
        .replace(/^[a-z]+:\/\/[^/]+/i, '')
        .split(/[?#]/)[0];
    }

    const match = pathname.match(
      /\/(?:shows|series|movies|anime|tv)\/([a-z0-9][a-z0-9-]{1,120})(?:\/|$)/i,
    );
    if (!match) return '';

    const slug = match[1];
    if (
      /^\d+$/.test(slug) ||
      /^(?:watch|play|home|browse|search|detail|details)$/i.test(slug)
    ) {
      return '';
    }

    return slug
      .split('-')
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  function parseClockToSeconds(text) {
    const trimmed = String(text || '').trim();
    const match = trimmed.match(/^([+\-−])?\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
    if (!match) return null;

    const sign = match[1] || '';
    const hasHours = Boolean(match[2]);
    const hours = hasHours ? parseInt(match[2], 10) : 0;
    const minutes = parseInt(match[3], 10);
    const seconds = parseInt(match[4], 10);

    if (seconds >= 60 || (hasHours && minutes >= 60)) {
      return null;
    }

    return {
      seconds: hours * 3600 + minutes * 60 + seconds,
      isRemaining: sign === '-' || sign === '−',
    };
  }

  function parseSpokenDuration(text) {
    const str = String(text || '');
    const hourMatch = str.match(/(\d+)\s*(?:hours?|hrs?|jam)\b/i);
    const minMatch = str.match(/(\d+)\s*(?:minutes?|mins?|menit)\b/i);
    const secMatch = str.match(/(\d+)\s*(?:seconds?|secs?|detik)\b/i);

    if (!hourMatch && !minMatch && !secMatch) return null;

    const hours = hourMatch ? parseInt(hourMatch[1], 10) : 0;
    const mins = minMatch ? parseInt(minMatch[1], 10) : 0;
    const secs = secMatch ? parseInt(secMatch[1], 10) : 0;
    return hours * 3600 + mins * 60 + secs;
  }

  function parseAriaTimeText(text) {
    const str = String(text || '').trim();
    if (!str) return null;

    const clockPair = str.match(
      /(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:of|\/|dari|out\s+of)\s*(\d{1,2}:\d{2}(?::\d{2})?)/i,
    );
    if (clockPair) {
      const timeClock = parseClockToSeconds(clockPair[1]);
      const lengthClock = parseClockToSeconds(clockPair[2]);
      if (
        timeClock &&
        lengthClock &&
        lengthClock.seconds >= 60 &&
        timeClock.seconds >= 0 &&
        timeClock.seconds <= lengthClock.seconds + 5
      ) {
        return { time: timeClock.seconds, length: lengthClock.seconds };
      }
    }

    const parts = str.split(/\b(?:of|dari|out\s+of)\b/i);
    if (parts.length === 2) {
      const time = parseSpokenDuration(parts[0]);
      const length = parseSpokenDuration(parts[1]);
      if (
        time !== null &&
        length !== null &&
        length >= 60 &&
        time >= 0 &&
        time <= length + 5
      ) {
        return { time, length };
      }
    }

    return null;
  }

  function resolvePlaybackTiming({
    videoTime = 0,
    videoDuration = 0,
    seekStart = 0,
    seekEnd = 0,
    isBufferWindow = false,
    uiTiming = null,
    playbackRate = 1,
  } = {}) {
    let time = Number.isFinite(videoTime) && videoTime > 0 ? videoTime : 0;
    let length =
      Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : 0;
    const sStart = Number.isFinite(seekStart) && seekStart > 0 ? seekStart : 0;
    const sEnd = Number.isFinite(seekEnd) && seekEnd > 0 ? seekEnd : 0;

    if (sStart >= 15 && sEnd - sStart >= 60 && time >= sStart - 2) {
      time = Math.max(0, time - sStart);
      length = sEnd - sStart;
    } else if (length <= 0 && sEnd > 0) {
      length = sEnd;
    }

    if (
      uiTiming &&
      Number.isFinite(uiTiming.length) &&
      Number.isFinite(uiTiming.time) &&
      uiTiming.length >= 60 &&
      uiTiming.time >= 0 &&
      uiTiming.time <= uiTiming.length + 5
    ) {
      const shouldUseUi =
        length <= 0 ||
        Boolean(isBufferWindow) ||
        Math.abs(uiTiming.length - length) > 30 ||
        Math.abs(uiTiming.time - time) > 15;
      if (shouldUseUi) {
        time = uiTiming.time;
        length = uiTiming.length;
      }
    }

    if (length > 0 && time > length) {
      time = length;
    }

    const safeRate =
      Number.isFinite(playbackRate) && playbackRate >= 0.25 && playbackRate <= 4.0
        ? playbackRate
        : 1;

    return {
      time: Math.round(time * 10) / 10,
      length: Math.round(length * 10) / 10,
      playbackRate: safeRate,
    };
  }

  function computeAnchoredTime(anchor, currentVideoTime) {
    if (!anchor || !(anchor.playerLength > 0)) return null;

    const delta =
      Number.isFinite(currentVideoTime) && Number.isFinite(anchor.videoTime)
        ? currentVideoTime - anchor.videoTime
        : 0;

    if (delta < -3) {
      return {
        time: Math.floor(anchor.playerTime),
        length: Math.floor(anchor.playerLength),
        stale: true,
      };
    }

    return {
      time: Math.min(
        Math.floor(anchor.playerLength),
        Math.max(0, Math.floor(anchor.playerTime + delta)),
      ),
      length: Math.floor(anchor.playerLength),
      stale: false,
    };
  }

  const BILIBILI_DUB_SUB_REGEX =
    /\s*\((?:(?:indo|eng|english|thai|viet|vi|malay|ms|mandarin|tagalog|jp|japanese)\s+(?:dub|sub)|(?:dub|sub)\s+(?:indo|eng|english|thai|viet|vi|malay|ms|mandarin|tagalog|jp|japanese))\)/gi;

  function decodeHtmlEntities(str) {
    const map = {
      '&amp;': '&',
      '&#39;': "'",
      '&#x27;': "'",
      '&apos;': "'",
      '&quot;': '"',
      '&lt;': '<',
      '&gt;': '>',
    };
    return String(str || '').replace(
      /&(?:amp|#39|#x27|apos|quot|lt|gt);/gi,
      (m) => map[m.toLowerCase()] || m,
    );
  }

  function extractBilibiliSeasonId(pathname) {
    const cleanPath = String(pathname || '').split(/[?#]/)[0];
    const match = cleanPath.match(/^\/(?:[a-z]{2}\/)?play\/(\d+)(?:\/|$)/i);
    return match ? match[1] : '';
  }

  function extractBilibiliLocale(pathname) {
    const cleanPath = String(pathname || '').split(/[?#]/)[0];
    const match = cleanPath.match(/^\/([a-z]{2})\/play\/\d+/i);
    return match ? match[1].toLowerCase() : '';
  }

  function cleanBilibiliTitle(rawTitle) {
    const decoded = decodeHtmlEntities(rawTitle).trim();
    if (!decoded) return '';
    return stripSiteBrandSuffix(decoded, 'bilibili')
      .replace(/\s+HD$/i, '')
      .replace(BILIBILI_DUB_SUB_REGEX, '')
      .replace(/[-|:\s]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractBilibiliTitleFromHtml(html) {
    const source = String(html || '');
    if (!source) return '';

    const h1Match = source.match(
      /<h1[^>]*class=["'][^"']*bstar-meta__title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i,
    );
    if (h1Match) {
      const h1Clean = cleanBilibiliTitle(h1Match[1].replace(/<[^>]+>/g, ''));
      if (h1Clean && !isGenericSiteTitle(h1Clean, 'bilibili')) {
        return h1Clean;
      }
    }

    const ogMatch =
      source.match(
        /<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']/i,
      ) ||
      source.match(
        /<meta[^>]*content=["']([^"']*)["'][^>]*property=["']og:title["']/i,
      );
    if (ogMatch) {
      const ogClean = cleanBilibiliTitle(ogMatch[1]);
      if (ogClean && !isGenericSiteTitle(ogClean, 'bilibili')) {
        return ogClean;
      }
    }

    const titleMatch = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch) {
      const stripped = stripSiteBrandSuffix(
        decodeHtmlEntities(titleMatch[1]),
        'bilibili',
      );
      const extracted = extractSeasonAndEpisode(stripped);
      let base = extracted ? stripped.slice(0, extracted.index) : stripped;
      base = cleanBilibiliTitle(base);
      if (
        extracted?.season &&
        extracted.season > 1 &&
        base &&
        !/\b(?:season|musim|part|cour|s\d+|2nd|3rd|\d+th)\b/i.test(base)
      ) {
        base = `${base} Season ${extracted.season}`;
      }
      if (base && !isGenericSiteTitle(base, 'bilibili')) {
        return base;
      }
    }

    return '';
  }

  function parseBilibiliMetadata({
    documentTitle = '',
    metaTitle = '',
    originName = '',
    aliases = [],
    activeEpisodeText = '',
    englishTitle = '',
  } = {}) {
    const docStripped = stripSiteBrandSuffix(
      decodeHtmlEntities(documentTitle),
      'bilibili',
    );
    let extracted = extractSeasonAndEpisode(docStripped);
    let docSeries = extracted
      ? docStripped.slice(0, extracted.index)
      : docStripped;

    if (!extracted && activeEpisodeText) {
      extracted = extractSeasonAndEpisode(
        decodeHtmlEntities(activeEpisodeText),
      );
    }

    let title = cleanBilibiliTitle(docSeries);
    if (extracted?.season === 1) {
      title = title
        .replace(/\s+(?:Season\s*1|Musim\s*1|S0?1|M0?1)$/i, '')
        .trim();
    } else if (
      extracted?.season &&
      extracted.season > 1 &&
      title &&
      !/\b(?:season|musim|part|cour|s\d+|2nd|3rd|\d+th)\b/i.test(title)
    ) {
      title = `${title} Season ${extracted.season}`;
    }

    if (!title || isGenericSiteTitle(title, 'bilibili')) {
      title = cleanBilibiliTitle(metaTitle);
    }
    if (!title || isGenericSiteTitle(title, 'bilibili')) {
      return null;
    }

    const episode = extracted?.episode ? String(extracted.episode) : '';
    const altTitles = [];
    const seen = new Set([title.toLowerCase()]);

    const pushAlt = (candidate) => {
      if (altTitles.length >= 5) return;
      const trimmed = String(candidate || '').trim();
      if (!trimmed || isGenericSiteTitle(trimmed, 'bilibili')) return;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        altTitles.push(trimmed);
      }
    };

    pushAlt(cleanBilibiliTitle(englishTitle));
    pushAlt(decodeHtmlEntities(originName));
    if (Array.isArray(aliases)) {
      for (const alias of aliases) {
        pushAlt(decodeHtmlEntities(alias));
      }
    }
    pushAlt(cleanBilibiliTitle(metaTitle));

    return { title, episode, altTitles };
  }

  const utils = {
    DEFAULT_PORT,
    PENDING_TTL_MS,
    IFRAME_ORIGINS,
    BUILT_IN_HOSTS,
    PLAYER_TITLE_SELECTORS,
    PLAYER_SUBTITLE_SELECTORS,
    SLIDER_SELECTOR,
    CLOCK_SELECTOR,
    VOLUME_NOISE_RE,
    normalizeHost,
    isValidHost,
    isBuiltInHost,
    buildHostOrigins,
    matchesHostOrigins,
    hasAllIframeOrigins,
    stripSiteBrandSuffix,
    isGenericSiteTitle,
    extractSeasonAndEpisode,
    parseEpisodeMetadata,
    extractFromMediaSession,
    extractTitleFromUrl,
    parseClockToSeconds,
    parseAriaTimeText,
    resolvePlaybackTiming,
    computeAnchoredTime,
    decodeHtmlEntities,
    extractBilibiliSeasonId,
    extractBilibiliLocale,
    cleanBilibiliTitle,
    extractBilibiliTitleFromHtml,
    parseBilibiliMetadata,
  };

  root.AniListHostUtils = utils;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = utils;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
