const SITES = [
  { key: 'bilibili', title: 'Bilibili (bstation)', subtitle: 'bilibili.tv' },
  { key: 'crunchyroll', title: 'Crunchyroll', subtitle: 'crunchyroll.com' },
  { key: 'youtube', title: 'YouTube (Muse / Ani-One)', subtitle: 'youtube.com' },
];

const DEFAULT_PORT = 47392;

function normalizeHost(input) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '')
    .replace(/^www\./, '');
}

function isValidHost(host) {
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host);
}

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
  chrome.runtime.sendMessage({ type: 'CHECK_HEALTH' }, (response) => {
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

  const keys = [
    ...SITES.map((s) => `enable_${s.key}`),
    'desktop_port',
    'custom_sites',
    'enable_iframe_players',
  ];

  let currentSites = [];

  function showError(msg) {
    if (!msg) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    } else {
      errorEl.hidden = false;
      errorEl.textContent = msg;
    }
  }

  chrome.storage.local.get(keys, (result) => {
    renderBuiltInSites(result);
    currentSites = Array.isArray(result.custom_sites) ? result.custom_sites : [];
    renderCustomSites(currentSites);
    iframeToggle.checked = Boolean(result.enable_iframe_players);
    portInput.value = String(result.desktop_port || DEFAULT_PORT);
    refreshDesktopStatus();
  });

  addBtn.addEventListener('click', () => {
    const host = normalizeHost(hostInput.value);
    showError('');
    if (!isValidHost(host)) {
      showError('Enter a valid domain like animepahe.pw');
      return;
    }
    if (currentSites.some((s) => s.host === host)) {
      showError(`${host} is already in your list.`);
      return;
    }

    chrome.permissions.request(
      { origins: [`*://${host}/*`, `*://*.${host}/*`] },
      (granted) => {
        if (!granted) {
          showError('Permission was denied for this domain.');
          return;
        }
        currentSites = [...currentSites, { host, enabled: true }];
        chrome.storage.local.set({ custom_sites: currentSites }, () => {
          hostInput.value = '';
          renderCustomSites(currentSites);
          notifyBackgroundSync();
        });
      },
    );
  });

  iframeToggle.addEventListener('change', () => {
    showError('');
    if (!iframeToggle.checked) {
      chrome.storage.local.set(
        { enable_iframe_players: false },
        notifyBackgroundSync,
      );
      return;
    }

    chrome.permissions.request(
      { origins: ['https://*/*', 'http://*/*'] },
      (granted) => {
        if (!granted) {
          iframeToggle.checked = false;
          showError('Iframe player permission was denied.');
          return;
        }
        chrome.storage.local.set(
          { enable_iframe_players: true },
          notifyBackgroundSync,
        );
      },
    );
  });

  portInput.addEventListener('change', () => {
    const port = Number(portInput.value);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      chrome.storage.local.set({ desktop_port: port }, refreshDesktopStatus);
    } else {
      portInput.value = String(DEFAULT_PORT);
    }
  });
});
