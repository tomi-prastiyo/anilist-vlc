/**
 * Dedicated multi-layer playback extractor for Disney+ (disneyplus.com / apps.disneyplus.com)
 * and Hotstar (hotstar.com). Prevents Up Next / Next Episode flipping via container
 * exclusions + per-URL stability lock, and resolves real episode timelines from
 * player controls + MAIN-world timing + delta-anchor (fixing decoupled MSE <video> clocks).
 */
(() => {
  if (window.top !== window.self || window.__aniListDisneyPlusLoaded) return;
  window.__aniListDisneyPlusLoaded = true;

  const hostUtils = globalThis.AniListHostUtils;
  const syncClient = window.AniListWebSync;
  if (!hostUtils || !syncClient) return;

  const {
    isGenericSiteTitle,
    parseEpisodeMetadata,
    extractFromMediaSession,
    extractTitleFromUrl,
    parseClockToSeconds,
    parseAriaTimeText,
    computeAnchoredTime,
  } = hostUtils;
  const {
    queryDeepAll,
    getVideoDuration,
    isBufferWindowVideo,
    sendMessage,
    startTracker,
  } = syncClient;

  const SOURCE = 'disneyplus';
  const MEDIA_SESSION_POLL_MS = 10000;
  const MIN_MAIN_CONTENT_SECONDS = 180;

  const PLAYER_TITLE_SELECTORS = [
    '.title-field',
    'title-field',
    '[data-testid="video-title"]',
    '[data-testid="player-title"]',
  ];
  const PLAYER_SUBTITLE_SELECTORS = [
    '.subtitle-field',
    'subtitle-field',
    '[data-testid="video-subtitle"]',
    '[data-testid="player-subtitle"]',
  ];

  const SLIDER_SELECTOR =
    '[role="slider"], input[type="range"], progress-bar, .progress-bar';
  const CLOCK_SELECTOR =
    '.time-remaining-label, .time-remaining, [class*="time-remaining"], [class*="time-elapsed"], [class*="current-time"], [class*="duration"], time-remaining-label';

  const EXCLUDED_CONTAINER_RE =
    /up-?next|next-?episode|drawer|episodes?-?list|tray|modal|recommend|suggest|extras/i;
  const VOLUME_NOISE_RE = /volume|mute|audio|bright/i;
  const EPISODE_LINE_RE =
    /^(?:[SM]\s*\d{1,2}\s*[:·•\-–\s]+\s*E\s*\d{1,4}|(?:Season|Musim)\s*\d{1,2}\s*[,:·•\-–\s]+(?:Episode|Eps?\.?|E)\s*\d{1,4}|(?:Episode|Eps?\.?)\s*\d{1,4})\b/i;
  const UI_NOISE_RE =
    /^(?:back|next\s*episode|subtitles?|audio|settings?|fullscreen|exit|play|pause|skip|intro|recap|credits|up\s*next|more\s*details?|episodes?|trailers?|watchlist|share|hd|uhd|4k|hdr|dolby(?:\s+atmos|\s+vision)?|\d+\+|live)$/i;

  let currentPageUrl = '';
  let lockedMeta = { url: '', title: '', episode: '' };
  let fallbackCache = { url: '', title: '', episode: '' };
  let timingAnchor = null;
  let mediaSessionMeta = null;
  let mainPlayerTiming = null;
  let lastMediaSessionFetchAt = 0;

  function resetCacheIfUrlChanged() {
    const href = window.location.href;
    if (currentPageUrl === href) return;
    currentPageUrl = href;
    lockedMeta = { url: href, title: '', episode: '' };
    fallbackCache = { url: href, title: '', episode: '' };
    timingAnchor = null;
    mediaSessionMeta = null;
    mainPlayerTiming = null;
    lastMediaSessionFetchAt = 0;
  }

  function isExcludedContainer(el) {
    let cursor = el;
    let steps = 0;
    while (cursor && steps < 18) {
      steps++;
      const tag = String(cursor.tagName || '');
      const cls = String(cursor.className?.baseVal ?? cursor.className ?? '');
      const id = String(cursor.id || '');
      const testId = String(cursor.getAttribute?.('data-testid') || '');

      if (
        EXCLUDED_CONTAINER_RE.test(tag) ||
        EXCLUDED_CONTAINER_RE.test(cls) ||
        EXCLUDED_CONTAINER_RE.test(id) ||
        EXCLUDED_CONTAINER_RE.test(testId)
      ) {
        return true;
      }

      if (cursor.parentElement) {
        cursor = cursor.parentElement;
      } else {
        const rootNode = cursor.getRootNode?.();
        cursor = rootNode?.host || null;
      }
    }
    return false;
  }

  function firstHeaderText(selectors) {
    for (const selector of selectors) {
      const matches = queryDeepAll(selector, document);
      for (const el of matches) {
        if (isExcludedContainer(el)) continue;
        const text = el?.textContent?.trim();
        if (text) return text;
      }
    }
    return '';
  }

  function isPlaybackPage(length) {
    return (
      /\/(?:play|watch|video)(?:\/|$|\?)/i.test(window.location.pathname) ||
      length >= MIN_MAIN_CONTENT_SECONDS
    );
  }

  function isUsefulTitleText(text) {
    if (!text) return false;
    const trimmed = text.trim();
    if (trimmed.length < 2 || trimmed.length > 120) return false;
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(trimmed)) return false;
    if (EPISODE_LINE_RE.test(trimmed)) return false;
    if (UI_NOISE_RE.test(trimmed)) return false;
    return !isGenericSiteTitle(trimmed, SOURCE);
  }

  function findNearbyTitle(epEl) {
    let cursor = epEl;
    for (let depth = 0; depth < 3 && cursor; depth++) {
      let prev = cursor.previousElementSibling;
      while (prev) {
        if (!isExcludedContainer(prev)) {
          const text = prev.textContent?.trim();
          if (isUsefulTitleText(text)) return text;
        }
        prev = prev.previousElementSibling;
      }
      cursor = cursor.parentElement;
    }

    const parent = epEl.parentElement?.parentElement;
    if (parent && !isExcludedContainer(parent)) {
      for (const heading of parent.querySelectorAll('h1, h2, h3, [class*="title"]')) {
        if (heading === epEl || isExcludedContainer(heading)) continue;
        const text = heading.textContent?.trim();
        if (isUsefulTitleText(text)) return text;
      }
    }

    return '';
  }

  function scanStructuralEpisodeAndTitle() {
    let fallbackEpisodeLine = '';
    const nodes = queryDeepAll('p, span, h1, h2, h3, div', document);

    for (const el of nodes) {
      if (isExcludedContainer(el) || el.children.length > 2) continue;
      const text = el.textContent?.trim();
      if (!text || text.length < 3 || text.length > 120) continue;
      if (!EPISODE_LINE_RE.test(text)) continue;

      if (!fallbackEpisodeLine) {
        fallbackEpisodeLine = text;
      }

      const nearbyTitle = findNearbyTitle(el);
      if (nearbyTitle) {
        const parsed = parseEpisodeMetadata(nearbyTitle, text, SOURCE);
        if (parsed) {
          return { meta: parsed, episodeLine: text };
        }
      }
    }

    return { meta: null, episodeLine: fallbackEpisodeLine };
  }

  function toFiniteNumber(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }

  function readDomTimingSnapshot() {
    const sliders = [];
    for (const el of queryDeepAll(SLIDER_SELECTOR, document)) {
      if (isExcludedContainer(el)) continue;
      const label = `${el.getAttribute?.('aria-label') || ''} ${el.className?.baseVal || el.className || ''} ${el.getAttribute?.('data-testid') || ''}`;
      if (VOLUME_NOISE_RE.test(label)) continue;

      sliders.push({
        ariaValueNow: el.getAttribute?.('aria-valuenow') ?? null,
        ariaValueMax: el.getAttribute?.('aria-valuemax') ?? null,
        ariaValueText: el.getAttribute?.('aria-valuetext') ?? null,
        propDuration: toFiniteNumber(el.duration),
        propCurrentTime: toFiniteNumber(el.currentTime),
        propRemainingTime: toFiniteNumber(el.remainingTime),
        propMax: toFiniteNumber(el.max),
        propValue: toFiniteNumber(el.value),
      });
    }

    const clocks = [];
    for (const el of queryDeepAll(CLOCK_SELECTOR, document)) {
      if (isExcludedContainer(el)) continue;
      const text = String(el.textContent || '').trim();
      if (!parseClockToSeconds(text)) continue;
      const metaLabel = `${el.tagName || ''} ${el.className?.baseVal || el.className || ''}`;
      clocks.push({
        text,
        isRemainingHint:
          /remaining|left/i.test(metaLabel) ||
          text.startsWith('-') ||
          text.startsWith('−'),
      });
    }

    let hostProps = null;
    const playerHost = queryDeepAll('disney-web-player', document)[0];
    if (playerHost) {
      const d = toFiniteNumber(playerHost.duration);
      const c = toFiniteNumber(playerHost.currentTime);
      const r = toFiniteNumber(playerHost.remainingTime);
      if (d !== null || c !== null || r !== null) {
        hostProps = { duration: d, currentTime: c, remainingTime: r };
      }
    }

    return { sliders, clocks, hostProps };
  }

  function extractTimingFromSnapshot(snapshot) {
    if (!snapshot) return null;
    const sliders = Array.isArray(snapshot.sliders) ? snapshot.sliders : [];
    const clocks = Array.isArray(snapshot.clocks) ? snapshot.clocks : [];
    const hostProps = snapshot.hostProps || null;

    const elapsedClocks = [];
    const remainingClocks = [];
    for (const entry of clocks) {
      const parsed = parseClockToSeconds(entry?.text);
      if (!parsed) continue;
      if (parsed.isRemaining || entry?.isRemainingHint) {
        remainingClocks.push(parsed.seconds);
      } else {
        elapsedClocks.push(parsed.seconds);
      }
    }

    for (const slider of sliders) {
      if (slider.ariaValueText) {
        const fromText = parseAriaTimeText(slider.ariaValueText);
        if (fromText) return fromText;
      }

      if (
        slider.propDuration !== null &&
        slider.propDuration >= 60 &&
        slider.propCurrentTime !== null &&
        slider.propCurrentTime >= 0 &&
        slider.propCurrentTime <= slider.propDuration + 5
      ) {
        return {
          time: Math.floor(slider.propCurrentTime),
          length: Math.floor(slider.propDuration),
        };
      }

      let maxVal = toFiniteNumber(slider.ariaValueMax) ?? slider.propMax;
      let nowVal = toFiniteNumber(slider.ariaValueNow) ?? slider.propValue;

      if (maxVal !== null && maxVal > 86400 && maxVal <= 36000000 && nowVal !== null) {
        maxVal = maxVal / 1000;
        nowVal = nowVal / 1000;
      }

      if (
        maxVal !== null &&
        maxVal >= 60 &&
        maxVal !== 100 &&
        nowVal !== null &&
        nowVal >= 0 &&
        nowVal <= maxVal + 5
      ) {
        return {
          time: Math.floor(nowVal),
          length: Math.floor(maxVal),
        };
      }

      if (
        maxVal === 100 &&
        nowVal !== null &&
        nowVal >= 0 &&
        nowVal < 99.5 &&
        remainingClocks.length > 0
      ) {
        const remaining = remainingClocks[0];
        const ratioRemaining = 1 - nowVal / 100;
        const estimatedLength = Math.round(remaining / ratioRemaining);
        if (estimatedLength >= 60 && estimatedLength <= 36000) {
          return {
            time: Math.max(0, estimatedLength - remaining),
            length: estimatedLength,
          };
        }
      }
    }

    if (hostProps && hostProps.duration !== null && hostProps.duration >= 60) {
      if (
        hostProps.currentTime !== null &&
        hostProps.currentTime >= 0 &&
        hostProps.currentTime <= hostProps.duration + 5
      ) {
        return {
          time: Math.floor(hostProps.currentTime),
          length: Math.floor(hostProps.duration),
        };
      }
      if (
        hostProps.remainingTime !== null &&
        hostProps.remainingTime >= 0 &&
        hostProps.remainingTime <= hostProps.duration
      ) {
        return {
          time: Math.floor(hostProps.duration - hostProps.remainingTime),
          length: Math.floor(hostProps.duration),
        };
      }
    }

    if (elapsedClocks.length > 0 && remainingClocks.length > 0) {
      const elapsed = elapsedClocks[0];
      const remaining = remainingClocks[0];
      const total = elapsed + remaining;
      if (total >= 60) {
        return { time: elapsed, length: total };
      }
    }

    if (elapsedClocks.length >= 2) {
      const maxClock = Math.max(...elapsedClocks);
      const minClock = Math.min(...elapsedClocks);
      if (maxClock >= 60 && minClock < maxClock) {
        return { time: minClock, length: maxClock };
      }
    }

    return null;
  }

  function resolveTiming(video, fallbackLength) {
    const raw =
      extractTimingFromSnapshot(readDomTimingSnapshot()) ||
      extractTimingFromSnapshot(mainPlayerTiming);

    const videoCurrentTime = Number(video.currentTime || 0);
    if (raw && raw.length >= 60) {
      timingAnchor = {
        url: window.location.href,
        playerTime: raw.time,
        playerLength: raw.length,
        videoTime: videoCurrentTime,
      };
      return { time: raw.time, length: raw.length };
    }

    if (timingAnchor && timingAnchor.url === window.location.href) {
      const anchored = computeAnchoredTime(timingAnchor, videoCurrentTime);
      if (anchored) {
        if (anchored.stale) {
          timingAnchor = {
            url: window.location.href,
            playerTime: anchored.time,
            playerLength: anchored.length,
            videoTime: videoCurrentTime,
          };
        }
        return { time: anchored.time, length: anchored.length };
      }
    }

    if (isBufferWindowVideo(video)) {
      return { time: 0, length: 0 };
    }

    return {
      time: Math.max(0, Math.floor(videoCurrentTime)),
      length: fallbackLength,
    };
  }

  function requestMediaSession(onUpdated) {
    const now = Date.now();
    if (
      mediaSessionMeta !== null &&
      timingAnchor !== null &&
      now - lastMediaSessionFetchAt < MEDIA_SESSION_POLL_MS
    ) {
      return;
    }
    if (now - lastMediaSessionFetchAt < 2500) {
      return;
    }
    lastMediaSessionFetchAt = now;

    try {
      chrome.runtime.sendMessage({ type: 'GET_MEDIA_SESSION' }, (response) => {
        if (chrome.runtime.lastError) return;
        const metadata = response?.metadata || null;
        const playerTiming = response?.playerTiming || null;

        let changed = false;
        if (metadata) {
          changed =
            metadata.title !== mediaSessionMeta?.title ||
            metadata.artist !== mediaSessionMeta?.artist ||
            metadata.album !== mediaSessionMeta?.album;
          mediaSessionMeta = metadata;
        }
        if (playerTiming) {
          mainPlayerTiming = playerTiming;
          if (!timingAnchor && extractTimingFromSnapshot(playerTiming)) {
            changed = true;
          }
        }

        if (changed && typeof onUpdated === 'function') {
          onUpdated();
        }
      });
    } catch {
      // Ignore context invalidation
    }
  }

  function resolveMetadata() {
    resetCacheIfUrlChanged();

    // 1. High-confidence active player header (.title-field + .subtitle-field)
    const playerTitle = firstHeaderText(PLAYER_TITLE_SELECTORS);
    const playerSubtitle = firstHeaderText(PLAYER_SUBTITLE_SELECTORS);
    const layer1 = playerTitle
      ? parseEpisodeMetadata(playerTitle, playerSubtitle, SOURCE)
      : null;

    // 2. High-confidence MediaSession metadata
    const layer2 = extractFromMediaSession(mediaSessionMeta, SOURCE);

    const highConf =
      (layer1?.episode ? layer1 : null) ||
      (layer2?.episode ? layer2 : null) ||
      layer1 ||
      layer2;

    if (highConf && highConf.title && highConf.episode) {
      lockedMeta = {
        url: window.location.href,
        title: highConf.title,
        episode: highConf.episode,
      };
      return highConf;
    }

    // Per-URL stability lock prevents fallback scans from overwriting verified playback episode
    if (lockedMeta.url === window.location.href && lockedMeta.title) {
      return { title: lockedMeta.title, episode: lockedMeta.episode };
    }

    // 3. Fallback: page headings & document/og title
    const h1Text = firstHeaderText(['h1']);
    const h2Text = firstHeaderText(['h2']);
    const ogTitle =
      document
        .querySelector('meta[property="og:title"]')
        ?.getAttribute('content')
        ?.trim() || '';

    const docCandidates = [
      { title: h1Text, subtitle: playerSubtitle || h2Text },
      { title: ogTitle, subtitle: playerSubtitle },
      { title: document.title || '', subtitle: playerSubtitle },
    ];
    let layer3 = null;
    for (const candidate of docCandidates) {
      if (!candidate.title) continue;
      const parsed = parseEpisodeMetadata(
        candidate.title,
        candidate.subtitle,
        SOURCE,
      );
      if (parsed) {
        layer3 = parsed;
        break;
      }
    }

    // 4. Fallback: URL slug
    const slugTitle = extractTitleFromUrl(window.location.href);
    const layer4 = slugTitle
      ? parseEpisodeMetadata(slugTitle, playerSubtitle, SOURCE)
      : null;

    // 5. Last resort: structural scan guarded by isExcludedContainer
    const structural = scanStructuralEpisodeAndTitle();
    const layer5 = structural.meta;

    const fallbacks = [highConf, layer3, layer4, layer5].filter(Boolean);
    const chosen = fallbacks.find((item) => item.episode) || fallbacks[0] || null;

    if (chosen) {
      fallbackCache = {
        url: window.location.href,
        title: chosen.title,
        episode: chosen.episode || '',
      };
      return chosen;
    }

    if (fallbackCache.url === window.location.href && fallbackCache.title) {
      return { title: fallbackCache.title, episode: fallbackCache.episode };
    }

    return null;
  }

  startTracker({
    siteKey: 'disneyplus',
    source: SOURCE,
    extract(video, fallbackLength) {
      const timing = resolveTiming(video, fallbackLength);
      const effectiveLength = timing.length || fallbackLength;
      if (!isPlaybackPage(effectiveLength)) return null;

      const resolved = resolveMetadata();
      if (
        !resolved ||
        !resolved.episode ||
        !timingAnchor ||
        Date.now() - lastMediaSessionFetchAt >= MEDIA_SESSION_POLL_MS
      ) {
        requestMediaSession(() => {
          const updated = resolveMetadata();
          const currentLen = getVideoDuration(video);
          const refreshedTiming = resolveTiming(video, currentLen);
          if (updated) {
            sendMessage('SYNC_DATA', {
              source: SOURCE,
              title: updated.title,
              episode: updated.episode || '',
              length: refreshedTiming.length,
              time: refreshedTiming.time,
              state: video.paused ? 'paused' : 'playing',
            });
          }
        });
      }

      if (!resolved) return null;
      return {
        title: resolved.title,
        episode: resolved.episode || '',
        length: timing.length,
        time: timing.time,
      };
    },
  });
})();
