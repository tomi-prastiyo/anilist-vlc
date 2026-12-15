importScripts('shared/hostUtils.js');

const {
  DEFAULT_PORT,
  PENDING_TTL_MS,
  IFRAME_ORIGINS,
  normalizeHost,
  isBuiltInHost,
  buildHostOrigins,
  matchesHostOrigins,
  hasAllIframeOrigins,
} = globalThis.AniListHostUtils;

const META_TTL_MS = 30000;
const LAST_SYNC_TTL_MS = 20000;
const CUSTOM_SITE_SCRIPT_ID = 'custom-sites-tracker';
const IFRAME_PLAYER_SCRIPT_ID = 'custom-iframe-player';

const tabMetadata = new Map();
let lastSyncInfo = null;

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

async function syncCustomSiteScripts() {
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

  try {
    await chrome.scripting.unregisterContentScripts({
      ids: [CUSTOM_SITE_SCRIPT_ID, IFRAME_PLAYER_SCRIPT_ID],
    });
  } catch {
    // Ignore when scripts were not previously registered
  }

  if (enabledHosts.length === 0) {
    return;
  }

  const matches = [];
  for (const host of enabledHosts) {
    matches.push(...buildHostOrigins(host));
  }

  const scriptsToRegister = [
    {
      id: CUSTOM_SITE_SCRIPT_ID,
      matches,
      js: ['shared/hostUtils.js', 'shared/syncClient.js', 'content/customSite.js'],
      runAt: 'document_end',
      allFrames: false,
    },
  ];

  if (iframeEnabled) {
    const hasAllHttps = await chrome.permissions
      .contains({ origins: ['https://*/*'] })
      .catch(() => false);
    if (hasAllHttps) {
      scriptsToRegister.push({
        id: IFRAME_PLAYER_SCRIPT_ID,
        matches: IFRAME_ORIGINS,
        js: ['shared/syncClient.js', 'content/iframePlayer.js'],
        runAt: 'document_end',
        allFrames: true,
      });
    }
  }

  try {
    await chrome.scripting.registerContentScripts(scriptsToRegister);
  } catch {
    // Ignore invalid match pattern errors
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
      }
    } catch {
      // Ignore tabs query errors
    }
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMetadata.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    const existing = tabMetadata.get(tabId);
    if (existing && existing.url !== changeInfo.url) {
      tabMetadata.delete(tabId);
    }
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
        updatedAt: Date.now(),
      });
    }
    sendResponse({ success: true });
    return false;
  }

  if (request.type === 'FRAME_PLAYBACK') {
    const tabId = sender?.tab?.id;
    const meta = typeof tabId === 'number' ? tabMetadata.get(tabId) : null;
    if (!meta || Date.now() - meta.updatedAt > META_TTL_MS) {
      sendResponse({ success: false, ignored: true });
      return false;
    }

    postSyncPayload({
      source: meta.source,
      title: meta.title,
      episode: meta.episode,
      length: request.data?.length || 0,
      time: request.data?.time || 0,
      state: request.data?.state || 'playing',
    })
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) =>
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
        func: () => {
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
            const sliderSelector =
              '[role="slider"], input[type="range"], progress-bar, .progress-bar';
            const clockSelector =
              '.time-remaining-label, .time-remaining, [class*="time-remaining"], [class*="time-elapsed"], [class*="current-time"], [class*="duration"], time-remaining-label';
            const volumeNoiseRe = /volume|mute|audio|bright/i;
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
    getDesktopBaseUrl()
      .then((baseUrl) => fetch(`${baseUrl}/api/health`))
      .then((res) => res.json())
      .then((data) =>
        sendResponse({
          online: Boolean(data?.ok),
          data,
          lastSync: activeLastSync,
        }),
      )
      .catch(() =>
        sendResponse({ online: false, lastSync: activeLastSync }),
      );
    return true;
  }

  return false;
});
