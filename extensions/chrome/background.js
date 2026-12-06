const DEFAULT_PORT = 47392;
const META_TTL_MS = 30000;
const CUSTOM_SITE_SCRIPT_ID = 'custom-sites-tracker';
const IFRAME_PLAYER_SCRIPT_ID = 'custom-iframe-player';

const tabMetadata = new Map();

async function getDesktopBaseUrl() {
  const result = await chrome.storage.local.get(['desktop_port']);
  const port = Number(result?.desktop_port);
  const resolvedPort =
    Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
  return `http://127.0.0.1:${resolvedPort}`;
}

async function postSyncPayload(payload) {
  const baseUrl = await getDesktopBaseUrl();
  const res = await fetch(`${baseUrl}/api/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

function normalizeHost(host) {
  return String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '')
    .replace(/^www\./, '');
}

async function syncCustomSiteScripts() {
  if (!chrome.scripting?.registerContentScripts) return;

  const { custom_sites: sites, enable_iframe_players: iframeEnabled } =
    await chrome.storage.local.get(['custom_sites', 'enable_iframe_players']);

  const enabledHosts = Array.isArray(sites)
    ? sites
        .filter((s) => s && s.enabled !== false && normalizeHost(s.host))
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
    matches.push(`*://${host}/*`, `*://*.${host}/*`);
  }

  const scriptsToRegister = [
    {
      id: CUSTOM_SITE_SCRIPT_ID,
      matches,
      js: ['content/customSite.js'],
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
        matches: ['https://*/*', 'http://*/*'],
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

  if (request.type === 'CHECK_HEALTH') {
    getDesktopBaseUrl()
      .then((baseUrl) => fetch(`${baseUrl}/api/health`))
      .then((res) => res.json())
      .then((data) => sendResponse({ online: Boolean(data?.ok), data }))
      .catch(() => sendResponse({ online: false }));
    return true;
  }

  return false;
});
