/**
 * Universal extractor for user-configured Custom Sites.
 * Supports both direct <video> pages and cross-origin iframe players via Tab Coordinator.
 */
(() => {
  if (window.top !== window.self || window.__aniListCustomSiteLoaded) return;
  window.__aniListCustomSiteLoaded = true;

  const hostUtils = globalThis.AniListHostUtils;
  const syncClient = window.AniListWebSync;
  const normalizeHost =
    hostUtils?.normalizeHost ||
    ((h) => String(h || '').trim().toLowerCase().replace(/^www\./, ''));
  const isBuiltInHost = hostUtils?.isBuiltInHost || (() => false);
  const parseEpisodeMetadata =
    hostUtils?.parseEpisodeMetadata ||
    ((titleText) => {
      const title = String(titleText || '').trim();
      return title ? { title, episode: '' } : null;
    });
  const extractSeasonAndEpisode =
    hostUtils?.extractSeasonAndEpisode || (() => null);
  const extractFromMediaSession =
    hostUtils?.extractFromMediaSession || (() => null);

  const currentHost = normalizeHost(window.location.hostname);
  if (isBuiltInHost(currentHost)) return;

  const HEARTBEAT_MS = 2000;
  const MEDIA_SESSION_POLL_MS = 10000;
  const PLAYER_TITLE_SELECTORS = hostUtils?.PLAYER_TITLE_SELECTORS || [
    '.title-field',
    '[data-testid="video-title"]',
  ];
  const PLAYER_SUBTITLE_SELECTORS = hostUtils?.PLAYER_SUBTITLE_SELECTORS || [
    '.subtitle-field',
    '[data-testid="video-subtitle"]',
  ];

  let siteEnabled = false;
  let sourceSlug = 'web';
  let cachedMeta = { url: '', title: '', episode: '' };
  let mediaSessionMeta = null;
  let lastMediaSessionFetchAt = 0;

  function deriveSourceSlug(host) {
    const clean = normalizeHost(host);
    const firstLabel = clean.split('.')[0] || 'web';
    return firstLabel.replace(/[^a-z0-9_-]/g, '') || 'web';
  }

  function matchCustomSite(sites) {
    if (!Array.isArray(sites)) return null;
    return (
      sites.find((site) => {
        if (!site || !site.host) return false;
        const h = normalizeHost(site.host);
        return currentHost === h || currentHost.endsWith(`.${h}`);
      }) || null
    );
  }

  function syncSettings(sites) {
    const matched = matchCustomSite(sites);
    siteEnabled = Boolean(matched && matched.enabled !== false);
    sourceSlug = deriveSourceSlug(matched?.host || currentHost);
  }

  try {
    chrome.storage?.local.get(['custom_sites'], (result) => {
      syncSettings(result?.custom_sites);
      if (siteEnabled) tick();
    });

    chrome.storage?.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && 'custom_sites' in changes) {
        syncSettings(changes.custom_sites.newValue);
      }
    });
  } catch {
    siteEnabled = false;
  }

  function findActiveVideo(root = document) {
    return syncClient?.findActiveVideo ? syncClient.findActiveVideo(root) : null;
  }

  function firstDeepText(selectors) {
    return syncClient?.firstDeepText ? syncClient.firstDeepText(selectors, document) : '';
  }

  function getVideoDuration(video) {
    return syncClient?.getVideoDuration
      ? syncClient.getVideoDuration(video)
      : Math.floor(video?.duration || 0);
  }

  function sendMessage(type, data) {
    if (syncClient?.sendMessage) {
      syncClient.sendMessage(type, data);
    }
  }

  function resetUrlCacheIfNeeded() {
    const href = window.location.href;
    if (cachedMeta.url !== href) {
      cachedMeta = { url: href, title: '', episode: '' };
      mediaSessionMeta = null;
      lastMediaSessionFetchAt = 0;
    }
  }

  function extractFromDom() {
    const playerTitle = firstDeepText(PLAYER_TITLE_SELECTORS);
    const playerSubtitle = firstDeepText(PLAYER_SUBTITLE_SELECTORS);
    if (playerTitle) {
      const parsed = parseEpisodeMetadata(playerTitle, playerSubtitle, sourceSlug);
      if (parsed) return parsed;
    }

    const h1Text = firstDeepText(['h1']);
    const h2Text = firstDeepText(['h2']);
    const h1HasEp = Boolean(h1Text && extractSeasonAndEpisode(h1Text));
    const ogTitle = document
      .querySelector('meta[property="og:title"]')
      ?.getAttribute('content')
      ?.trim();

    const candidates = [
      { title: h1Text, subtitle: h1HasEp ? '' : h2Text },
      { title: ogTitle || '', subtitle: '' },
      { title: document.title || '', subtitle: '' },
    ];

    for (const candidate of candidates) {
      if (!candidate.title) continue;
      const parsed = parseEpisodeMetadata(
        candidate.title,
        candidate.subtitle,
        sourceSlug,
      );
      if (parsed) return parsed;
    }

    return null;
  }

  function extractMetadata() {
    resetUrlCacheIfNeeded();

    const domMeta = extractFromDom();
    const sessionMeta = extractFromMediaSession(mediaSessionMeta, sourceSlug);

    let chosen = null;
    if (domMeta && domMeta.episode) {
      chosen = domMeta;
    } else if (sessionMeta && sessionMeta.episode) {
      chosen = sessionMeta;
    } else {
      chosen = domMeta || sessionMeta;
    }

    if (chosen) {
      cachedMeta = {
        url: window.location.href,
        title: chosen.title,
        episode: chosen.episode || '',
      };
      return chosen;
    }

    if (cachedMeta.url === window.location.href && cachedMeta.title) {
      return { title: cachedMeta.title, episode: cachedMeta.episode };
    }

    return null;
  }

  function requestMediaSession(onUpdated) {
    const now = Date.now();
    if (mediaSessionMeta !== null && now - lastMediaSessionFetchAt < MEDIA_SESSION_POLL_MS) {
      return;
    }
    lastMediaSessionFetchAt = now;

    try {
      chrome.runtime.sendMessage({ type: 'GET_MEDIA_SESSION' }, (response) => {
        if (chrome.runtime.lastError) return;
        const metadata = response?.metadata || null;
        if (!metadata) return;

        const changed =
          metadata.title !== mediaSessionMeta?.title ||
          metadata.artist !== mediaSessionMeta?.artist ||
          metadata.album !== mediaSessionMeta?.album;

        mediaSessionMeta = metadata;
        if (changed && typeof onUpdated === 'function') {
          onUpdated();
        }
      });
    } catch {
      // Ignore context invalidation
    }
  }

  function emitFromDirectVideo(video) {
    const timing = syncClient?.resolveVideoTiming
      ? syncClient.resolveVideoTiming(video, document)
      : {
          length: getVideoDuration(video),
          time: Math.floor(video.currentTime || 0),
          playbackRate: Number(video.playbackRate || 1),
        };
    if (timing.length <= 0) return;
    const extracted = extractMetadata();
    if (!extracted) return;

    sendMessage('SYNC_DATA', {
      source: sourceSlug,
      title: extracted.title,
      episode: extracted.episode,
      length: timing.length,
      time: timing.time,
      playbackRate: timing.playbackRate,
      state: video.paused ? 'paused' : 'playing',
    });
  }

  function tick() {
    if (!siteEnabled) return;

    const video = findActiveVideo(document);
    if (video) {
      if (syncClient?.bindVideoEvents) {
        syncClient.bindVideoEvents(video, () => siteEnabled, emitFromDirectVideo);
      }

      const meta = extractMetadata();
      if (meta) {
        emitFromDirectVideo(video);
      }
      if (!meta || !meta.episode || Date.now() - lastMediaSessionFetchAt >= MEDIA_SESSION_POLL_MS) {
        requestMediaSession(() => {
          if (siteEnabled) emitFromDirectVideo(video);
        });
      }
      return;
    }

    // No direct <video> on top page -> publish tab metadata for iframe coordinator
    const extracted = extractMetadata();
    if (extracted) {
      sendMessage('TAB_META', {
        source: sourceSlug,
        title: extracted.title,
        episode: extracted.episode,
        url: window.location.href,
        hasIframe: Boolean(document.querySelector('iframe')),
      });
    }
  }

  setInterval(tick, HEARTBEAT_MS);
  setTimeout(tick, 1000);
})();
