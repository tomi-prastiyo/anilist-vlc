/**
 * Shared playback telemetry client for AniList Web Sync content scripts.
 */
(() => {
  if (window.AniListWebSync) return;

  const HEARTBEAT_MS = 2000;

  function sendMessage(type, data) {
    try {
      chrome.runtime.sendMessage({ type, data }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context may be invalidated after reload
    }
  }

  function queryDeepAll(selector, root = document) {
    const results = [];
    const visited = new Set();

    function visit(current) {
      if (!current || visited.has(current) || !current.querySelectorAll) return;
      visited.add(current);

      for (const el of current.querySelectorAll(selector)) {
        results.push(el);
      }

      for (const el of current.querySelectorAll('*')) {
        if (el.shadowRoot && !visited.has(el.shadowRoot)) {
          visit(el.shadowRoot);
        }
        if (el.tagName === 'IFRAME') {
          try {
            if (el.contentDocument && !visited.has(el.contentDocument)) {
              visit(el.contentDocument);
            }
          } catch {
            // Ignore cross-origin iframes
          }
        }
      }
    }

    visit(root);
    return results;
  }

  function isBufferWindowVideo(video) {
    if (!video) return true;
    if (!Number.isFinite(video.duration)) return true;
    if (
      video.duration > 0 &&
      video.duration < 600 &&
      video.duration - Number(video.currentTime || 0) < 45
    ) {
      return true;
    }
    return false;
  }

  function getVideoDuration(video) {
    if (!video) return 0;
    if (Number.isFinite(video.duration) && video.duration > 0) {
      return Math.floor(video.duration);
    }
    try {
      if (video.seekable && video.seekable.length > 0) {
        const end = video.seekable.end(video.seekable.length - 1);
        if (Number.isFinite(end) && end > 0) {
          return Math.floor(end);
        }
      }
    } catch {
      // Ignore seekable read errors
    }
    return 0;
  }

  function findActiveVideo(root = document) {
    const videos = queryDeepAll('video', root).filter(
      (v) => getVideoDuration(v) > 0 || (!v.paused && v.currentTime > 0),
    );
    if (videos.length === 0) return null;

    const byDurationDesc = (a, b) => getVideoDuration(b) - getVideoDuration(a);
    const playingLong = videos
      .filter((v) => !v.paused && getVideoDuration(v) >= 60)
      .sort(byDurationDesc);
    if (playingLong.length > 0) return playingLong[0];

    const playingAny = videos.filter((v) => !v.paused).sort(byDurationDesc);
    if (playingAny.length > 0) return playingAny[0];

    return (
      videos.filter((v) => getVideoDuration(v) > 0).sort(byDurationDesc)[0] ||
      videos[0]
    );
  }

  function firstDeepText(selectors, root = document) {
    for (const selector of selectors) {
      const matches = queryDeepAll(selector, root);
      for (const el of matches) {
        const text = el?.textContent?.trim();
        if (text) return text;
      }
    }
    return '';
  }

  function readPlayerUiTiming(root = document) {
    const hostUtils = globalThis.AniListHostUtils;
    const parseAria = hostUtils?.parseAriaTimeText;
    const parseClock = hostUtils?.parseClockToSeconds;
    const volumeNoiseRe = hostUtils?.VOLUME_NOISE_RE || /volume|mute|audio|bright/i;
    if (!parseAria || !parseClock) return null;

    for (const el of queryDeepAll('.art-control-time, [role="slider"][aria-valuetext]', root)) {
      const label = `${el.getAttribute?.('aria-label') || ''} ${el.className?.baseVal || el.className || ''} ${el.getAttribute?.('data-testid') || ''}`;
      if (volumeNoiseRe.test(label)) continue;
      const text = el.getAttribute?.('aria-valuetext') || el.textContent || '';
      const parsed = parseAria(text);
      if (parsed) return parsed;
    }

    const pairs = [
      ['.jw-text-elapsed', '.jw-text-duration'],
      ['.ytp-time-current', '.ytp-time-duration'],
      ['.plyr__time--current', '.plyr__time--duration'],
      ['.vjs-current-time-display', '.vjs-duration-display'],
      ['.dplayer-ptime', '.dplayer-dtime'],
    ];

    for (const [elapsedSel, durationSel] of pairs) {
      const elapsedText = firstDeepText([elapsedSel], root);
      const durationText = firstDeepText([durationSel], root);
      if (!elapsedText || !durationText) continue;
      const elapsed = parseClock(elapsedText);
      const duration = parseClock(durationText);
      if (!elapsed || !duration) continue;
      const total = duration.isRemaining
        ? elapsed.seconds + duration.seconds
        : duration.seconds;
      if (total >= 60 && elapsed.seconds >= 0 && elapsed.seconds <= total + 5) {
        return { time: elapsed.seconds, length: total };
      }
    }

    return null;
  }

  function resolveVideoTiming(video, root = document) {
    let seekStart = 0;
    let seekEnd = 0;
    try {
      if (video?.seekable && video.seekable.length > 0) {
        const s = video.seekable.start(0);
        const e = video.seekable.end(video.seekable.length - 1);
        if (Number.isFinite(s) && s > 0) seekStart = s;
        if (Number.isFinite(e) && e > 0) seekEnd = e;
      }
    } catch {
      // Ignore seekable read errors
    }

    const rawDuration =
      video && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : 0;
    const rawTime = Number(video?.currentTime || 0);
    const playbackRate = Number(video?.playbackRate || 1);
    const uiTiming = readPlayerUiTiming(root);
    const resolveFn = globalThis.AniListHostUtils?.resolvePlaybackTiming;

    if (resolveFn) {
      return resolveFn({
        videoTime: rawTime,
        videoDuration: rawDuration,
        seekStart,
        seekEnd,
        isBufferWindow: isBufferWindowVideo(video),
        uiTiming,
        playbackRate,
      });
    }

    const length = rawDuration > 0 ? Math.floor(rawDuration) : Math.floor(seekEnd);
    const time = Math.max(0, Math.floor(rawTime));
    return {
      time: length > 0 ? Math.min(length, time) : time,
      length,
      playbackRate:
        Number.isFinite(playbackRate) && playbackRate >= 0.25 && playbackRate <= 4.0
          ? playbackRate
          : 1,
    };
  }

  function bindVideoEvents(video, shouldSend, onEvent) {
    if (video.__aniListBound) return;
    video.__aniListBound = true;
    const handler = () => {
      if (shouldSend()) onEvent(video);
    };
    video.addEventListener('play', handler);
    video.addEventListener('playing', handler);
    video.addEventListener('pause', handler);
    video.addEventListener('seeked', handler);
    video.addEventListener('ratechange', handler);
    video.addEventListener('loadedmetadata', handler);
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
      const resolved = resolveVideoTiming(video, document);
      const fallbackLength = resolved.length || getVideoDuration(video);
      const extracted = extract(video, fallbackLength);
      if (!extracted || !extracted.title) return;

      const hasLengthOverride = typeof extracted.length === 'number';
      const hasTimeOverride = typeof extracted.time === 'number';
      const finalLength = hasLengthOverride
        ? Math.max(0, Math.round(extracted.length * 10) / 10)
        : fallbackLength;
      const finalTime = hasTimeOverride
        ? Math.max(0, Math.round(extracted.time * 10) / 10)
        : resolved.time;

      if (!hasLengthOverride && finalLength <= 0) return;

      const payload = {
        source,
        title: extracted.title,
        episode: extracted.episode || '',
        length: finalLength,
        time: finalTime,
        playbackRate: resolved.playbackRate,
        state: video.paused ? 'paused' : 'playing',
      };
      if (Array.isArray(extracted.altTitles) && extracted.altTitles.length > 0) {
        payload.altTitles = extracted.altTitles;
      }

      sendMessage('SYNC_DATA', payload);
    }

    function runTick() {
      if (!enabled) return;
      const video = findActiveVideo(document);
      if (!video) return;

      bindVideoEvents(video, () => enabled, emitFromVideo);
      emitFromVideo(video);
    }

    setInterval(runTick, HEARTBEAT_MS);
    setTimeout(runTick, 1000);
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
      const resolved = resolveVideoTiming(video, document);
      if (resolved.length <= 0) return;
      if (video.paused && resolved.time === 0 && resolved.length < 60) return;

      sendMessage('FRAME_PLAYBACK', {
        length: resolved.length,
        time: resolved.time,
        playbackRate: resolved.playbackRate,
        state: video.paused ? 'paused' : 'playing',
      });
    }

    function runTick() {
      const video = findActiveVideo(document);
      if (!video) return;
      bindVideoEvents(video, () => true, emitPlayback);
      emitPlayback(video);
    }

    setInterval(runTick, HEARTBEAT_MS);
    setTimeout(runTick, 1000);
  }

  window.AniListWebSync = {
    sendMessage,
    bindVideoEvents,
    queryDeepAll,
    getVideoDuration,
    resolveVideoTiming,
    isBufferWindowVideo,
    findActiveVideo,
    firstDeepText,
    startTracker,
    startMetaTracker,
    startFramePlayerTracker,
  };
})();
