/**
 * Shared playback telemetry client for AniList Web Sync content scripts.
 */
(() => {
  const HEARTBEAT_MS = 5000;

  function sendSyncData(payload) {
    try {
      chrome.runtime.sendMessage({ type: 'SYNC_DATA', data: payload }, () => {
        // Consume lastError to prevent unchecked runtime.lastError warnings
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context may be invalidated after reload
    }
  }

  function startTracker({ siteKey, source, extract }) {
    const storageKey = `enable_${siteKey}`;
    let enabled = true;
    let boundVideo = null;

    try {
      chrome.storage?.local.get([storageKey], (result) => {
        enabled = result?.[storageKey] !== false;
      });

      chrome.storage?.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && storageKey in changes) {
          enabled = changes[storageKey].newValue !== false;
        }
      });
    } catch {
      enabled = true;
    }

    function tick() {
      if (!enabled) return;

      const video = document.querySelector('video');
      if (!video) return;

      if (video !== boundVideo) {
        boundVideo = video;
        const onEvent = () => {
          if (enabled) emitFromVideo(video);
        };
        video.addEventListener('play', onEvent);
        video.addEventListener('pause', onEvent);
        video.addEventListener('seeked', onEvent);
      }

      emitFromVideo(video);
    }

    function emitFromVideo(video) {
      const length = Math.floor(video.duration || 0);
      if (length <= 0) return;

      const extracted = extract(video);
      if (!extracted || !extracted.title) return;

      sendSyncData({
        source,
        title: extracted.title,
        episode: extracted.episode || '',
        length,
        time: Math.floor(video.currentTime || 0),
        state: video.paused ? 'paused' : 'playing',
      });
    }

    setInterval(tick, HEARTBEAT_MS);
  }

  window.AniListWebSync = { startTracker };
})();
