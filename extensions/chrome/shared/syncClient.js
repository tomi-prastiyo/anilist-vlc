/**
 * Shared playback telemetry client for AniList Web Sync content scripts.
 */
(() => {
  if (window.AniListWebSync) return;

  const HEARTBEAT_MS = 5000;

  function sendMessage(type, data) {
    try {
      chrome.runtime.sendMessage({ type, data }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context may be invalidated after reload
    }
  }

  function bindVideoEvents(video, shouldSend, onEvent) {
    if (video.__aniListBound) return;
    video.__aniListBound = true;
    const handler = () => {
      if (shouldSend()) onEvent(video);
    };
    video.addEventListener('play', handler);
    video.addEventListener('pause', handler);
    video.addEventListener('seeked', handler);
  }

  function startTracker({ siteKey, source, extract }) {
    const storageKey = `enable_${siteKey}`;
    let enabled = true;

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

    function emitFromVideo(video) {
      const length = Math.floor(video.duration || 0);
      if (length <= 0) return;

      const extracted = extract(video);
      if (!extracted || !extracted.title) return;

      sendMessage('SYNC_DATA', {
        source,
        title: extracted.title,
        episode: extracted.episode || '',
        length,
        time: Math.floor(video.currentTime || 0),
        state: video.paused ? 'paused' : 'playing',
      });
    }

    setInterval(() => {
      if (!enabled) return;
      const video = document.querySelector('video');
      if (!video) return;

      bindVideoEvents(video, () => enabled, emitFromVideo);
      emitFromVideo(video);
    }, HEARTBEAT_MS);
  }

  function startMetaTracker({ source, extract, isEnabled }) {
    let lastSignature = '';

    function emitMeta() {
      if (isEnabled && !isEnabled()) return;
      const extracted = extract();
      if (!extracted || !extracted.title) return;

      const payload = {
        source: extracted.source || source,
        title: extracted.title,
        episode: extracted.episode || '',
        url: window.location.href,
      };

      const sig = `${payload.source}|${payload.title}|${payload.episode}|${payload.url}`;
      lastSignature = sig;
      sendMessage('TAB_META', payload);
    }

    emitMeta();
    setInterval(() => {
      if (isEnabled && !isEnabled()) return;
      const extracted = extract();
      if (!extracted || !extracted.title) return;
      const sig = `${extracted.source || source}|${extracted.title}|${extracted.episode || ''}|${window.location.href}`;
      if (sig !== lastSignature || sig) {
        emitMeta();
      }
    }, HEARTBEAT_MS);
  }

  function startFramePlayerTracker() {
    if (window.top === window.self) return;

    function emitPlayback(video) {
      const length = Math.floor(video.duration || 0);
      if (length <= 0) return;

      sendMessage('FRAME_PLAYBACK', {
        length,
        time: Math.floor(video.currentTime || 0),
        state: video.paused ? 'paused' : 'playing',
      });
    }

    setInterval(() => {
      const video = document.querySelector('video');
      if (!video) return;
      bindVideoEvents(video, () => true, emitPlayback);
      emitPlayback(video);
    }, HEARTBEAT_MS);
  }

  window.AniListWebSync = {
    startTracker,
    startMetaTracker,
    startFramePlayerTracker,
  };
})();
