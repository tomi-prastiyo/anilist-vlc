const SITES = [
  { key: 'bilibili', title: 'Bilibili (bstation)', subtitle: 'bilibili.tv' },
  { key: 'crunchyroll', title: 'Crunchyroll', subtitle: 'crunchyroll.com' },
  { key: 'youtube', title: 'YouTube (Muse / Ani-One)', subtitle: 'youtube.com' },
];

const DEFAULT_PORT = 47392;

function renderSites(storageValues) {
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
  const keys = [...SITES.map((s) => `enable_${s.key}`), 'desktop_port'];

  chrome.storage.local.get(keys, (result) => {
    renderSites(result);
    portInput.value = String(result.desktop_port || DEFAULT_PORT);
    refreshDesktopStatus();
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
