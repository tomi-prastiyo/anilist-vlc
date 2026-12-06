/**
 * Generic sub-frame video tracker for embedded iframe players on Custom Sites.
 * Only executes inside sub-frames (window.top !== window.self) and is gated by
 * the background Tab Coordinator so unrelated tabs are ignored.
 */
(() => {
  if (window.__aniListIframePlayerLoaded) return;
  window.__aniListIframePlayerLoaded = true;
  window.AniListWebSync?.startFramePlayerTracker();
})();
