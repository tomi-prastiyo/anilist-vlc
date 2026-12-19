importScripts('shared/hostUtils.js');

const {
  DEFAULT_PORT,
  PENDING_TTL_MS,
  IFRAME_ORIGINS,
  SLIDER_SELECTOR,
  CLOCK_SELECTOR,
  VOLUME_NOISE_RE,
  normalizeHost,
  isBuiltInHost,
  buildHostOrigins,
  matchesHostOrigins,
  hasAllIframeOrigins,
  parseEpisodeMetadata,
} = globalThis.AniListHostUtils;

const META_TTL_MS = 30000;
const LAST_SYNC_TTL_MS = 20000;
const FRAME_PRIORITY_TTL_MS = 12000;
const CUSTOM_SITE_SCRIPT_ID = 'custom-sites-tracker';
const IFRAME_PLAYER_SCRIPT_ID = 'custom-iframe-player';

const tabMetadata = new Map();
const activeFrameByTab = new Map();
let lastSyncInfo = null;
let syncScriptsQueue = Promise.resolve();

async function getDesktopBaseUrl() {
  const result = await chrome.storage.local.get(['desktop_port']);
  const port = Number(result?.desktop_port);
  const resolvedPort =
    Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
  return `http://127.0.0.1:${resolvedPort}`;
}

async function postSyncPayload(payload) {
  if (payload?.title) {
    lastSyncInfo = {
      source: String(payload.source || 'web'),
      title: String(payload.title),
      episode: String(payload.episode || ''),
      state: String(payload.state || 'playing'),
      at: Date.now(),
    };
  }
  const baseUrl = await getDesktopBaseUrl();
  const res = await fetch(`${baseUrl}/api/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

function syncCustomSiteScripts() {
  syncScriptsQueue = syncScriptsQueue
    .catch(() => {})
    .then(() => syncCustomSiteScriptsInternal());
  return syncScriptsQueue;
}

async function syncCustomSiteScriptsInternal() {
  if (!chrome.scripting?.registerContentScripts) return;

  const { custom_sites: sites, enable_iframe_players: iframeEnabled } =
    await chrome.storage.local.get(['custom_sites', 'enable_iframe_players']);

  const enabledHosts = Array.isArray(sites)
    ? sites
        .filter(
          (s) =>
            s &&
            s.enabled !== false &&
            normalizeHost(s.host) &&
            !isBuiltInHost(s.host),
        )
        .map((s) => normalizeHost(s.host))
    : [];

  let idsToUnregister = [CUSTOM_SITE_SCRIPT_ID, IFRAME_PLAYER_SCRIPT_ID];
  if (chrome.scripting.getRegisteredContentScripts) {
    try {
      const registered = await chrome.scripting.getRegisteredContentScripts({
        ids: [CUSTOM_SITE_SCRIPT_ID, IFRAME_PLAYER_SCRIPT_ID],
      });
      idsToUnregister = registered.map((entry) => entry.id);
    } catch {
      idsToUnregister = [CUSTOM_SITE_SCRIPT_ID, IFRAME_PLAYER_SCRIPT_ID];
    }
  }

  for (const id of idsToUnregister) {
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    } catch {
      // Ignore missing IDs so unregistering one never blocks the other
    }
  }

  if (enabledHosts.length === 0) {
    return;
  }

  const matches = [];
  for (const host of enabledHosts) {
    matches.push(...buildHostOrigins(host));
  }

  try {
    await chrome.scripting.registerContentScripts([
      {
        id: CUSTOM_SITE_SCRIPT_ID,
        matches,
        js: ['shared/hostUtils.js', 'shared/syncClient.js', 'content/customSite.js'],
        runAt: 'document_end',
        allFrames: false,
      },
    ]);
  } catch (err) {
    console.warn('[AniList Web Sync] Failed to register custom site script:', err);
  }

  const iframeMatches = [];
  if (iframeEnabled && chrome.permissions?.contains) {
    for (const origin of IFRAME_ORIGINS) {
      const granted = await chrome.permissions
        .contains({ origins: [origin] })
        .catch(() => false);
      if (granted) {
        iframeMatches.push(origin);
      }
    }
  }

  if (iframeMatches.length > 0) {
    try {
      await chrome.scripting.registerContentScripts([
        {
          id: IFRAME_PLAYER_SCRIPT_ID,
          matches: iframeMatches,
          js: ['shared/hostUtils.js', 'shared/syncClient.js', 'content/iframePlayer.js'],
          runAt: 'document_end',
          allFrames: true,
          matchOriginAsFallback: true,
        },
      ]);
    } catch (err) {
      console.warn('[AniList Web Sync] Failed to register iframe player script:', err);
    }
  }

  if (chrome.tabs?.query && chrome.scripting?.executeScript) {
    try {
      const tabs = await chrome.tabs.query({ url: matches });
      for (const tab of tabs) {
        if (typeof tab.id !== 'number') continue;
        chrome.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['shared/hostUtils.js', 'shared/syncClient.js', 'content/customSite.js'],
          })
          .catch(() => {});

        if (iframeMatches.length > 0) {
          chrome.scripting
            .executeScript({
              target: { tabId: tab.id, allFrames: true },
              files: ['shared/hostUtils.js', 'shared/syncClient.js', 'content/iframePlayer.js'],
            })
            .catch(() => {});
        }
      }
    } catch {
      // Ignore tabs query errors
    }
  }
}

async function resolveTabMetaFallback(tab) {
  if (!tab || typeof tab.id !== 'number' || !tab.url) return null;

  let host = '';
  try {
    host = normalizeHost(new URL(tab.url).hostname);
  } catch {
    return null;
  }
  if (!host || isBuiltInHost(host)) return null;

  const { custom_sites: sites } = await chrome.storage.local.get(['custom_sites']);
  const matched = Array.isArray(sites)
    ? sites.find((site) => {
        if (!site || site.enabled === false || !site.host) return false;
        const h = normalizeHost(site.host);
        return h && (host === h || host.endsWith(`.${h}`));
      })
    : null;
  if (!matched) return null;

  const matchedHost = normalizeHost(matched.host || host);
  const sourceSlug =
    (matchedHost.split('.')[0] || 'web').replace(/[^a-z0-9_-]/g, '') || 'web';
  const parsed = parseEpisodeMetadata(tab.title || '', '', sourceSlug);
  if (!parsed || !parsed.title) return null;

  const meta = {
    source: sourceSlug,
    title: parsed.title,
    episode: parsed.episode || '',
    url: tab.url,
    hasIframe: true,
    updatedAt: Date.now(),
  };
  tabMetadata.set(tab.id, meta);
  return meta;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMetadata.delete(tabId);
  activeFrameByTab.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    const existing = tabMetadata.get(tabId);
    if (existing && existing.url !== changeInfo.url) {
      tabMetadata.delete(tabId);
    }
    activeFrameByTab.delete(tabId);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void syncCustomSiteScripts();
});

chrome.runtime.onStartup.addListener(() => {
  void syncCustomSiteScripts();
});

if (chrome.permissions?.onAdded) {
  chrome.permissions.onAdded.addListener(async (permissions) => {
    const addedOrigins = Array.isArray(permissions?.origins)
      ? permissions.origins
      : [];
    if (addedOrigins.length === 0) return;

    const { custom_sites, pending_custom_host, pending_iframe_players } =
      await chrome.storage.local.get([
        'custom_sites',
        'pending_custom_host',
        'pending_iframe_players',
      ]);

    const now = Date.now();
    const updates = {};
    const keysToRemove = [];
    let shouldSync = false;

    if (pending_custom_host?.host) {
      const isFresh =
        now - Number(pending_custom_host.requestedAt || 0) <= PENDING_TTL_MS;
      if (!isFresh) {
        keysToRemove.push('pending_custom_host');
      } else if (matchesHostOrigins(addedOrigins, pending_custom_host.host)) {
        const normalized = normalizeHost(pending_custom_host.host);
        const existing = Array.isArray(custom_sites) ? custom_sites : [];
        if (
          normalized &&
          !existing.some((s) => normalizeHost(s?.host) === normalized)
        ) {
          updates.custom_sites = [...existing, { host: normalized, enabled: true }];
        }
        keysToRemove.push('pending_custom_host');
        shouldSync = true;
      }
    }

    if (pending_iframe_players) {
      const isFresh =
        now - Number(pending_iframe_players.requestedAt || 0) <= PENDING_TTL_MS;
      if (!isFresh) {
        keysToRemove.push('pending_iframe_players');
      } else if (hasAllIframeOrigins(addedOrigins)) {
        updates.enable_iframe_players = true;
        keysToRemove.push('pending_iframe_players');
        shouldSync = true;
      }
    }

    if (Object.keys(updates).length > 0) {
      await chrome.storage.local.set(updates);
    }
    if (keysToRemove.length > 0) {
      await chrome.storage.local.remove(keysToRemove);
    }
    if (shouldSync) {
      await syncCustomSiteScripts();
    }
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'SYNC_DATA') {
    postSyncPayload(request.data)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) =>
        sendResponse({ success: false, error: err?.message || String(err) }),
      );
    return true;
  }

  if (request.type === 'TAB_META') {
    const tabId = sender?.tab?.id;
    if (typeof tabId === 'number' && request.data?.title) {
      tabMetadata.set(tabId, {
        source: request.data.source || 'web',
        title: request.data.title,
        episode: request.data.episode || '',
        url: request.data.url || sender.tab.url || '',
        hasIframe: Boolean(request.data.hasIframe),
        updatedAt: Date.now(),
      });
    }
    sendResponse({ success: true });
    return false;
  }

  if (request.type === 'FRAME_PLAYBACK') {
    const tabId = sender?.tab?.id;
    const frameId = typeof sender?.frameId === 'number' ? sender.frameId : -1;
    const state = request.data?.state || 'playing';
    const length = Number(request.data?.length || 0);

    (async () => {
      let meta = typeof tabId === 'number' ? tabMetadata.get(tabId) : null;
      if (!meta || Date.now() - meta.updatedAt > META_TTL_MS) {
        meta = await resolveTabMetaFallback(sender?.tab);
      }
      if (!meta) {
        sendResponse({ success: false, ignored: true });
        return;
      }

      if (typeof tabId === 'number') {
        const prevFrame = activeFrameByTab.get(tabId);
        if (
          prevFrame &&
          prevFrame.frameId !== frameId &&
          Date.now() - prevFrame.updatedAt <= FRAME_PRIORITY_TTL_MS &&
          prevFrame.state === 'playing' &&
          prevFrame.length >= 60 &&
          (state !== 'playing' || length < 60)
        ) {
          sendResponse({ success: false, ignored: true });
          return;
        }
        activeFrameByTab.set(tabId, {
          frameId,
          state,
          length,
          updatedAt: Date.now(),
        });
      }

      const data = await postSyncPayload({
        source: meta.source,
        title: meta.title,
        episode: meta.episode,
        length,
        time: request.data?.time || 0,
        playbackRate: request.data?.playbackRate,
        state,
      });
      sendResponse({ success: true, data });
    })().catch((err) =>
      sendResponse({ success: false, error: err?.message || String(err) }),
    );
    return true;
  }

  if (request.type === 'SYNC_CUSTOM_SITES') {
    syncCustomSiteScripts()
      .then(() => sendResponse({ success: true }))
      .catch((err) =>
        sendResponse({ success: false, error: err?.message || String(err) }),
      );
    return true;
  }

  if (request.type === 'GET_MEDIA_SESSION') {
    const tabId = sender?.tab?.id;
    if (typeof tabId !== 'number' || !chrome.scripting?.executeScript) {
      sendResponse({ metadata: null, playerTiming: null });
      return false;
    }

    chrome.scripting
      .executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [
          SLIDER_SELECTOR,
          CLOCK_SELECTOR,
          VOLUME_NOISE_RE.source,
          VOLUME_NOISE_RE.flags,
        ],
        func: (sliderSelector, clockSelector, volumeSource, volumeFlags) => {
          let metadata = null;
          try {
            const md = navigator.mediaSession?.metadata;
            if (md) {
              metadata = {
                title: md.title || '',
                artist: md.artist || '',
                album: md.album || '',
              };
            }
          } catch {
            metadata = null;
          }

          const sliders = [];
          const clocks = [];
          let hostProps = null;

          try {
            const seen = new Set();
            const volumeNoiseRe = new RegExp(volumeSource, volumeFlags);
            const clockRe = /^[+\-−]?\d{1,2}:\d{2}(?::\d{2})?$/;

            const toFinite = (v) => {
              const n = Number(v);
              return Number.isFinite(n) ? n : null;
            };

            const visit = (root) => {
              if (!root || seen.has(root) || !root.querySelectorAll) return;
              seen.add(root);

              for (const el of root.querySelectorAll(sliderSelector)) {
                const label = `${el.getAttribute?.('aria-label') || ''} ${el.className?.baseVal || el.className || ''} ${el.getAttribute?.('data-testid') || ''}`;
                if (volumeNoiseRe.test(label)) continue;
                sliders.push({
                  ariaValueNow: el.getAttribute?.('aria-valuenow') ?? null,
                  ariaValueMax: el.getAttribute?.('aria-valuemax') ?? null,
                  ariaValueText: el.getAttribute?.('aria-valuetext') ?? null,
                  propDuration: toFinite(el.duration),
                  propCurrentTime: toFinite(el.currentTime),
                  propRemainingTime: toFinite(el.remainingTime),
                  propMax: toFinite(el.max),
                  propValue: toFinite(el.value),
                });
              }

              for (const el of root.querySelectorAll(clockSelector)) {
                const text = String(el.textContent || '').trim();
                if (!clockRe.test(text)) continue;
                const metaLabel = `${el.tagName || ''} ${el.className?.baseVal || el.className || ''}`;
                clocks.push({
                  text,
                  isRemainingHint:
                    /remaining|left/i.test(metaLabel) ||
                    text.startsWith('-') ||
                    text.startsWith('−'),
                });
              }

              for (const el of root.querySelectorAll('*')) {
                if (el.shadowRoot && !seen.has(el.shadowRoot)) {
                  visit(el.shadowRoot);
                }
              }
            };

            visit(document);

            const playerHost = document.querySelector('disney-web-player');
            if (playerHost) {
              const d = toFinite(playerHost.duration);
              const c = toFinite(playerHost.currentTime);
              const r = toFinite(playerHost.remainingTime);
              if (d !== null || c !== null || r !== null) {
                hostProps = { duration: d, currentTime: c, remainingTime: r };
              }
            }
          } catch {
            // Ignore Shadow DOM inspection errors
          }

          return {
            metadata,
            playerTiming: { sliders, clocks, hostProps },
          };
        },
      })
      .then((results) => {
        const res = results?.[0]?.result;
        sendResponse({
          metadata: res?.metadata || null,
          playerTiming: res?.playerTiming || null,
        });
      })
      .catch(() => sendResponse({ metadata: null, playerTiming: null }));
    return true;
  }

  if (request.type === 'CHECK_HEALTH') {
    const activeLastSync =
      lastSyncInfo && Date.now() - lastSyncInfo.at <= LAST_SYNC_TTL_MS
        ? lastSyncInfo
        : null;

    (async () => {
      let iframeNotice = null;
      const { enable_iframe_players: iframeEnabled } =
        await chrome.storage.local.get(['enable_iframe_players']);
      const hasAllHttps = chrome.permissions?.contains
        ? await chrome.permissions
            .contains({ origins: ['https://*/*'] })
            .catch(() => false)
        : false;
      const iframeActive = Boolean(iframeEnabled && hasAllHttps);

      if (!iframeActive) {
        const now = Date.now();
        let freshest = null;
        for (const meta of tabMetadata.values()) {
          if (meta?.hasIframe && now - meta.updatedAt <= META_TTL_MS) {
            if (!freshest || meta.updatedAt > freshest.updatedAt) {
              freshest = meta;
            }
          }
        }
        if (freshest?.title) {
          iframeNotice = {
            source: freshest.source || 'web',
            title: freshest.title,
            episode: freshest.episode || '',
          };
        }
      }

      try {
        const baseUrl = await getDesktopBaseUrl();
        const res = await fetch(`${baseUrl}/api/health`);
        const data = await res.json();
        sendResponse({
          online: Boolean(data?.ok),
          data,
          lastSync: activeLastSync,
          iframeNotice,
        });
      } catch {
        sendResponse({
          online: false,
          lastSync: activeLastSync,
          iframeNotice,
        });
      }
    })();
    return true;
  }

  return false;
});
