/**
 * Bilibili.tv playback title extractor.
 * Combines localized page title, DOM original title / aliases, and English /en/play/ title.
 */
(() => {
  const hostUtils = globalThis.AniListHostUtils;
  const syncClient = window.AniListWebSync;
  const EN_FETCH_TIMEOUT_MS = 5000;
  const englishTitleCache = new Map();
  const pendingFetches = new Set();
  let bilibiliEnabled = true;

  try {
    chrome.storage?.local.get(['enable_bilibili'], (result) => {
      bilibiliEnabled = result?.enable_bilibili !== false;
    });
    chrome.storage?.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && 'enable_bilibili' in changes) {
        bilibiliEnabled = changes.enable_bilibili.newValue !== false;
      }
    });
  } catch {
    bilibiliEnabled = true;
  }

  function isOgvDomFresh(seasonId) {
    if (!seasonId) return true;
    const mediaLink = document.querySelector(
      '.bstar-meta__title a[href*="/media/"], .breadcrumb__item-link[href*="/media/"]',
    );
    const href = mediaLink?.getAttribute('href') || '';
    const match = href.match(/\/media\/(\d+)(?:[/?#]|$)/);
    if (match && match[1] && match[1] !== seasonId) {
      return false;
    }
    return true;
  }

  function readDomMetadata(seasonId) {
    if (!isOgvDomFresh(seasonId)) {
      return { metaTitle: '', originName: '', aliases: [], activeEpisodeText: '' };
    }
    const metaTitle =
      document.querySelector('.bstar-meta__title')?.textContent?.trim() || '';
    const originName =
      document
        .querySelector('.bstar-meta__origin-name-content')
        ?.textContent?.trim() || '';
    const aliases = Array.from(
      document.querySelectorAll('.bstar-meta__alias-item'),
    )
      .map((el) => el.textContent?.trim() || '')
      .filter(Boolean);
    const activeEpisodeText =
      document.querySelector('.ep-item--active')?.textContent?.trim() || '';

    return { metaTitle, originName, aliases, activeEpisodeText };
  }

  function extractEnglishTitleFromDoc(html) {
    if (!html) return '';
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const metaElTitle =
        doc.querySelector('.bstar-meta__title')?.textContent?.trim() || '';
      const cleanedMeta = hostUtils?.cleanBilibiliTitle
        ? hostUtils.cleanBilibiliTitle(metaElTitle)
        : metaElTitle;
      if (
        cleanedMeta &&
        (!hostUtils?.isGenericSiteTitle ||
          !hostUtils.isGenericSiteTitle(cleanedMeta, 'bilibili'))
      ) {
        return cleanedMeta;
      }

      const ogTitle =
        doc
          .querySelector('meta[property="og:title"]')
          ?.getAttribute('content')
          ?.trim() || '';
      const cleanedOg = hostUtils?.cleanBilibiliTitle
        ? hostUtils.cleanBilibiliTitle(ogTitle)
        : ogTitle;
      if (
        cleanedOg &&
        (!hostUtils?.isGenericSiteTitle ||
          !hostUtils.isGenericSiteTitle(cleanedOg, 'bilibili'))
      ) {
        return cleanedOg;
      }
    } catch {
      // Fall back to regex parser below
    }

    return hostUtils?.extractBilibiliTitleFromHtml
      ? hostUtils.extractBilibiliTitleFromHtml(html)
      : '';
  }

  function buildMetadata() {
    const pathname = window.location.pathname;
    const seasonId = hostUtils?.extractBilibiliSeasonId
      ? hostUtils.extractBilibiliSeasonId(pathname)
      : '';
    const locale = hostUtils?.extractBilibiliLocale
      ? hostUtils.extractBilibiliLocale(pathname)
      : '';

    if (seasonId && locale && locale !== 'en') {
      void ensureEnglishTitle(seasonId, locale);
    }

    const domMeta = readDomMetadata(seasonId);
    const englishTitle = seasonId ? englishTitleCache.get(seasonId) || '' : '';

    if (hostUtils?.parseBilibiliMetadata) {
      return hostUtils.parseBilibiliMetadata({
        documentTitle: document.title || '',
        metaTitle: domMeta.metaTitle,
        originName: domMeta.originName,
        aliases: domMeta.aliases,
        activeEpisodeText: domMeta.activeEpisodeText,
        englishTitle,
      });
    }

    const fullTitle = document.title || '';
    const stripped = hostUtils
      ? hostUtils.stripSiteBrandSuffix(fullTitle, 'bilibili')
      : fullTitle;
    const extracted = hostUtils?.extractSeasonAndEpisode(stripped);

    let title = stripped;
    let episode = '';
    if (extracted) {
      episode = String(extracted.episode);
      title = stripped.slice(0, extracted.index);
    }

    title = title.replace(/[-|:\s]+$/, '').trim();
    return { title, episode };
  }

  async function ensureEnglishTitle(seasonId, locale) {
    if (
      !seasonId ||
      !locale ||
      locale === 'en' ||
      englishTitleCache.has(seasonId) ||
      pendingFetches.has(seasonId)
    ) {
      return;
    }

    pendingFetches.add(seasonId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), EN_FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(
        `${window.location.origin}/en/play/${seasonId}`,
        { credentials: 'omit', signal: controller.signal },
      );
      if (!response.ok) {
        englishTitleCache.set(seasonId, '');
        return;
      }

      const html = await response.text();
      const enTitle = extractEnglishTitleFromDoc(html);
      englishTitleCache.set(seasonId, enTitle);

      const currentSeasonId = hostUtils?.extractBilibiliSeasonId
        ? hostUtils.extractBilibiliSeasonId(window.location.pathname)
        : '';
      if (enTitle && bilibiliEnabled && currentSeasonId === seasonId) {
        const video = syncClient?.findActiveVideo?.(document);
        const length = video ? syncClient.getVideoDuration(video) : 0;
        if (video && length > 0) {
          const extracted = buildMetadata();
          if (extracted && extracted.title) {
            const payload = {
              source: 'bilibili',
              title: extracted.title,
              episode: extracted.episode || '',
              length,
              time: Math.floor(video.currentTime || 0),
              state: video.paused ? 'paused' : 'playing',
            };
            if (Array.isArray(extracted.altTitles) && extracted.altTitles.length > 0) {
              payload.altTitles = extracted.altTitles;
            }
            syncClient.sendMessage('SYNC_DATA', payload);
          }
        }
      }
    } catch {
      englishTitleCache.set(seasonId, '');
    } finally {
      clearTimeout(timer);
      pendingFetches.delete(seasonId);
    }
  }

  const initialSeasonId = hostUtils?.extractBilibiliSeasonId
    ? hostUtils.extractBilibiliSeasonId(window.location.pathname)
    : '';
  const initialLocale = hostUtils?.extractBilibiliLocale
    ? hostUtils.extractBilibiliLocale(window.location.pathname)
    : '';
  if (initialSeasonId && initialLocale && initialLocale !== 'en') {
    try {
      if (chrome.storage?.local) {
        chrome.storage.local.get(['enable_bilibili'], (result) => {
          if (result?.enable_bilibili !== false) {
            void ensureEnglishTitle(initialSeasonId, initialLocale);
          }
        });
      } else {
        void ensureEnglishTitle(initialSeasonId, initialLocale);
      }
    } catch {
      void ensureEnglishTitle(initialSeasonId, initialLocale);
    }
  }

  syncClient.startTracker({
    siteKey: 'bilibili',
    source: 'bilibili',
    extract() {
      return buildMetadata();
    },
  });
})();
