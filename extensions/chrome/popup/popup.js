const SITES = [
  { key: 'bilibili', title: 'Bilibili (bstation)', subtitle: 'bilibili.tv' },
  { key: 'crunchyroll', title: 'Crunchyroll', subtitle: 'crunchyroll.com' },
  { key: 'youtube', title: 'YouTube (Muse / Ani-One)', subtitle: 'youtube.com' },
  {
    key: 'disneyplus',
    title: 'Disney+ / Hotstar',
    subtitle: 'disneyplus.com / hotstar.com',
  },
];

const {
  DEFAULT_PORT,
  IFRAME_ORIGINS,
  normalizeHost,
  isValidHost,
  isBuiltInHost,
  buildHostOrigins,
  matchesHostOrigins,
  hasAllIframeOrigins,
} = globalThis.AniListHostUtils;

function notifyBackgroundSync() {
  chrome.runtime.sendMessage({ type: 'SYNC_CUSTOM_SITES' }, () => {
    void chrome.runtime.lastError;
  });
}

function renderBuiltInSites(storageValues) {
  const container = document.getElementById('site-list');
  container.innerHTML = '';

  for (const site of SITES) {
    const storageKey = `enable_${site.key}`;
    const checked = storageValues[storageKey] !== false;

    const row = document.createElement('div');
    row.className = 'toggle-row';
    row.innerHTML = `
      <div class="toggle-info">
        <span class="title">${site.title}</span>
        <span class="subtitle">${site.subtitle}</span>
      </div>
      <label class="switch">
        <input type="checkbox" ${checked ? 'checked' : ''}>
        <span class="slider"></span>
      </label>
    `;

    const input = row.querySelector('input');
    input.addEventListener('change', () => {
      chrome.storage.local.set({ [storageKey]: input.checked });
    });

    container.appendChild(row);
  }
}

function renderCustomSites(sites) {
  const container = document.getElementById('custom-site-list');
  container.innerHTML = '';

  if (!Array.isArray(sites) || sites.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-custom';
    empty.textContent = 'No custom sites added yet.';
    container.appendChild(empty);
    return;
  }

  for (const site of sites) {
    const row = document.createElement('div');
    row.className = 'custom-item';

    const label = document.createElement('span');
    label.className = 'custom-host';
    label.textContent = site.host;

    const actions = document.createElement('div');
    actions.className = 'custom-actions';

    const switchLabel = document.createElement('label');
    switchLabel.className = 'switch switch-sm';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = site.enabled !== false;
    const slider = document.createElement('span');
    slider.className = 'slider';
    switchLabel.append(toggle, slider);

    toggle.addEventListener('change', () => {
      const updated = sites.map((s) =>
        s.host === site.host ? { ...s, enabled: toggle.checked } : s,
      );
      chrome.storage.local.set({ custom_sites: updated }, () => {
        renderCustomSites(updated);
        notifyBackgroundSync();
      });
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'remove-btn';
    removeBtn.textContent = '×';
    removeBtn.title = `Remove ${site.host}`;
    removeBtn.addEventListener('click', () => {
      const updated = sites.filter((s) => s.host !== site.host);
      chrome.storage.local.set({ custom_sites: updated }, () => {
        renderCustomSites(updated);
        notifyBackgroundSync();
      });
    });

    actions.append(switchLabel, removeBtn);
    row.append(label, actions);
    container.appendChild(row);
  }
}

function refreshDesktopStatus() {
  const badge = document.getElementById('desktop-status');
  const footer = document.querySelector('.footer');
  const iframeNoticeEl = document.getElementById('iframe-notice');
  const iframeToggleEl = document.getElementById('toggle-iframe-players');
  chrome.runtime.sendMessage({ type: 'CHECK_HEALTH' }, (response) => {
    const syncInfo = response?.lastSync;
    if (footer) {
      if (syncInfo?.title) {
        const epText = syncInfo.episode ? ` (Ep ${syncInfo.episode})` : '';
        footer.textContent = `Syncing (${syncInfo.source}): ${syncInfo.title}${epText}`;
      } else {
        footer.textContent = 'Keep AniList VLC Sync running in the background.';
      }
    }

    if (iframeNoticeEl) {
      const notice = response?.iframeNotice;
      if (notice?.title && !iframeToggleEl?.checked) {
        const epText = notice.episode ? ` (Ep ${notice.episode})` : '';
        iframeNoticeEl.textContent = `Detected "${notice.title}"${epText} inside an embedded player. Turn on "Embedded Iframe Players" below to sync it.`;
        iframeNoticeEl.hidden = false;
      } else {
        iframeNoticeEl.hidden = true;
        iframeNoticeEl.textContent = '';
      }
    }

    if (chrome.runtime.lastError || !response?.online) {
      badge.className = 'status-pill offline';
      badge.textContent = 'Desktop Offline';
      return;
    }
    badge.className = 'status-pill online';
    badge.textContent = 'Desktop Connected';
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const portInput = document.getElementById('desktop-port');
  const hostInput = document.getElementById('custom-host-input');
  const addBtn = document.getElementById('add-custom-btn');
  const errorEl = document.getElementById('custom-error');
  const iframeToggle = document.getElementById('toggle-iframe-players');
  const hiyoriToggle = document.getElementById('toggle-hiyori-theme');

  function applyHiyoriTheme(enabled) {
    document.body.classList.toggle('no-hiyori', !enabled);
  }

  const keys = [
    ...SITES.map((s) => `enable_${s.key}`),
    'desktop_port',
    'custom_sites',
    'enable_iframe_players',
    'enable_hiyori_theme',
  ];

  let currentSites = [];
  let grantedOrigins = [];

  function refreshGrantedOrigins() {
    chrome.permissions.getAll((perms) => {
      grantedOrigins = Array.isArray(perms?.origins) ? perms.origins : [];
    });
  }

  function showError(msg) {
    if (!msg) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    } else {
      errorEl.hidden = false;
      errorEl.textContent = msg;
    }
  }

  function persistCustomHost(host) {
    chrome.storage.local.get(['custom_sites'], (res) => {
      const existing = Array.isArray(res?.custom_sites) ? res.custom_sites : [];
      const merged = existing.some((s) => normalizeHost(s?.host) === host)
        ? existing
        : [...existing, { host, enabled: true }];

      currentSites = merged;
      chrome.storage.local.set({ custom_sites: merged }, () => {
        chrome.storage.local.remove(['pending_custom_host']);
        hostInput.value = '';
        renderCustomSites(currentSites);
        notifyBackgroundSync();
      });
    });
  }

  function handleAddCustomHost() {
    const host = normalizeHost(hostInput.value);
    showError('');
    if (!isValidHost(host)) {
      showError('Enter a valid domain like animepahe.pw');
      return;
    }
    if (isBuiltInHost(host)) {
      showError(`${host} is already a built-in site above.`);
      return;
    }
    if (currentSites.some((s) => normalizeHost(s?.host) === host)) {
      showError(`${host} is already in your list.`);
      return;
    }

    if (matchesHostOrigins(grantedOrigins, host)) {
      persistCustomHost(host);
      return;
    }

    const origins = buildHostOrigins(host);
    chrome.storage.local.set({
      pending_custom_host: { host, requestedAt: Date.now() },
    });

    chrome.permissions.request({ origins }, (granted) => {
      const errMsg = chrome.runtime.lastError?.message;
      if (!granted) {
        chrome.storage.local.remove(['pending_custom_host']);
        showError(
          errMsg
            ? `Permission error: ${errMsg}`
            : 'Permission was denied for this domain.',
        );
        return;
      }

      refreshGrantedOrigins();
      persistCustomHost(host);
    });
  }

  refreshGrantedOrigins();

  chrome.storage.local.get(keys, (result) => {
    renderBuiltInSites(result);
    currentSites = Array.isArray(result.custom_sites) ? result.custom_sites : [];
    renderCustomSites(currentSites);
    iframeToggle.checked = Boolean(result.enable_iframe_players);
    if (hiyoriToggle) {
      const hiyoriEnabled = result.enable_hiyori_theme !== false;
      hiyoriToggle.checked = hiyoriEnabled;
      applyHiyoriTheme(hiyoriEnabled);
    }
    portInput.value = String(result.desktop_port || DEFAULT_PORT);
    refreshDesktopStatus();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if ('custom_sites' in changes) {
      currentSites = Array.isArray(changes.custom_sites.newValue)
        ? changes.custom_sites.newValue
        : [];
      renderCustomSites(currentSites);
    }
    if ('enable_iframe_players' in changes) {
      iframeToggle.checked = Boolean(changes.enable_iframe_players.newValue);
    }
    if ('enable_hiyori_theme' in changes && hiyoriToggle) {
      const hiyoriEnabled = changes.enable_hiyori_theme.newValue !== false;
      hiyoriToggle.checked = hiyoriEnabled;
      applyHiyoriTheme(hiyoriEnabled);
    }
  });

  addBtn.addEventListener('click', handleAddCustomHost);
  hostInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddCustomHost();
    }
  });

  iframeToggle.addEventListener('change', () => {
    showError('');
    if (!iframeToggle.checked) {
      chrome.storage.local.remove(['pending_iframe_players']);
      chrome.storage.local.set(
        { enable_iframe_players: false },
        notifyBackgroundSync,
      );
      return;
    }

    if (hasAllIframeOrigins(grantedOrigins)) {
      const noticeEl = document.getElementById('iframe-notice');
      if (noticeEl) {
        noticeEl.hidden = true;
        noticeEl.textContent = '';
      }
      chrome.storage.local.set({ enable_iframe_players: true }, () => {
        notifyBackgroundSync();
        refreshDesktopStatus();
      });
      return;
    }

    chrome.storage.local.set({
      pending_iframe_players: { requestedAt: Date.now() },
    });

    chrome.permissions.request({ origins: IFRAME_ORIGINS }, (granted) => {
      const errMsg = chrome.runtime.lastError?.message;
      if (!granted) {
        chrome.storage.local.remove(['pending_iframe_players']);
        iframeToggle.checked = false;
        showError(
          errMsg
            ? `Iframe permission error: ${errMsg}`
            : 'Iframe player permission was denied.',
        );
        return;
      }

      refreshGrantedOrigins();
      const noticeEl = document.getElementById('iframe-notice');
      if (noticeEl) {
        noticeEl.hidden = true;
        noticeEl.textContent = '';
      }
      chrome.storage.local.remove(['pending_iframe_players']);
      chrome.storage.local.set({ enable_iframe_players: true }, () => {
        notifyBackgroundSync();
        refreshDesktopStatus();
      });
    });
  });

  if (hiyoriToggle) {
    hiyoriToggle.addEventListener('change', () => {
      const enabled = hiyoriToggle.checked;
      applyHiyoriTheme(enabled);
      chrome.storage.local.set({ enable_hiyori_theme: enabled });
    });
  }

  portInput.addEventListener('change', () => {
    const port = Number(portInput.value);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      chrome.storage.local.set({ desktop_port: port }, refreshDesktopStatus);
    } else {
      portInput.value = String(DEFAULT_PORT);
    }
  });
});
