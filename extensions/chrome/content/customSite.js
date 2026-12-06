/**
 * Universal extractor for user-configured Custom Sites.
 * Supports both direct <video> pages and cross-origin iframe players via Tab Coordinator.
 */
(() => {
  if (window.top !== window.self || window.__aniListCustomSiteLoaded) return;
  window.__aniListCustomSiteLoaded = true;

  const HEARTBEAT_MS = 5000;
  const currentHost = window.location.hostname.toLowerCase().replace(/^www\./, '');
  let siteEnabled = false;
  let sourceSlug = 'web';

  function deriveSourceSlug(host) {
    const clean = host.replace(/^www\./, '').toLowerCase();
    const firstLabel = clean.split('.')[0] || 'web';
    return firstLabel.replace(/[^a-z0-9_-]/g, '') || 'web';
  }

  function matchCustomSite(sites) {
    if (!Array.isArray(sites)) return null;
    return (
      sites.find((site) => {
        if (!site || !site.host) return false;
        const h = String(site.host).toLowerCase().replace(/^www\./, '');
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
    });

    chrome.storage?.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && 'custom_sites' in changes) {
        syncSettings(changes.custom_sites.newValue);
      }
    });
  } catch {
    siteEnabled = false;
  }

  function extractTitleAndEpisode() {
    const rawCandidates = [
      document.title,
      document.querySelector('meta[property="og:title"]')?.getAttribute('content'),
      document.querySelector('h1')?.textContent,
    ].filter((s) => typeof s === 'string' && s.trim().length > 0);

    if (rawCandidates.length === 0) return null;

    let raw = rawCandidates[0].trim();
    raw = raw.replace(
      /^(?:Watch|Tonton|Nonton|Stream)\s+/i,
      '',
    );

    // Strip trailing site suffix like " - animepahe" or " | HiAnime"
    const hostEscaped = sourceSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    raw = raw
      .replace(new RegExp(`\\s*[-|]\\s*${hostEscaped}[^-|]*$`, 'i'), '')
      .replace(/\s*\b(?:Online|Free|Subbed|Dubbed|English\s+Sub)\b.*$/i, '')
      .trim();

    let title = raw;
    let episode = '';

    const epMatch = raw.match(/\b(?:Episode|Eps?\.?|E)\s*[:.]?\s*(\d{1,4})\b/i);
    if (epMatch) {
      episode = epMatch[1];
      title = raw.slice(0, epMatch.index).trim();
    } else {
      const dashMatch = raw.match(/\s+-\s+(\d{1,4})(?:\s|$)/);
      if (dashMatch) {
        episode = dashMatch[1];
        title = raw.slice(0, dashMatch.index).trim();
      }
    }

    title = title
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .replace(/\s*\[[^\]]*\]\s*/g, ' ')
      .replace(/[-|:\s]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!title) return null;
    return { title, episode };
  }

  function sendMessage(type, data) {
    try {
      chrome.runtime.sendMessage({ type, data }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Ignore context invalidation
    }
  }

  function emitFromDirectVideo(video) {
    const length = Math.floor(video.duration || 0);
    if (length <= 0) return;
    const extracted = extractTitleAndEpisode();
    if (!extracted) return;

    sendMessage('SYNC_DATA', {
      source: sourceSlug,
      title: extracted.title,
      episode: extracted.episode,
      length,
      time: Math.floor(video.currentTime || 0),
      state: video.paused ? 'paused' : 'playing',
    });
  }

  function tick() {
    if (!siteEnabled) return;

    const video = document.querySelector('video');
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      if (!video.__aniListCustomBound) {
        video.__aniListCustomBound = true;
        const onEvent = () => {
          if (siteEnabled) emitFromDirectVideo(video);
        };
        video.addEventListener('play', onEvent);
        video.addEventListener('pause', onEvent);
        video.addEventListener('seeked', onEvent);
      }
      emitFromDirectVideo(video);
      return;
    }

    // No direct <video> on top page -> publish tab metadata for iframe coordinator
    const extracted = extractTitleAndEpisode();
    if (extracted) {
      sendMessage('TAB_META', {
        source: sourceSlug,
        title: extracted.title,
        episode: extracted.episode,
        url: window.location.href,
      });
    }
  }

  setInterval(tick, HEARTBEAT_MS);
  setTimeout(tick, 1000);
})();
