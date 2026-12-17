/**
 * Bilibili.tv playback title extractor.
 */
(() => {
  const hostUtils = globalThis.AniListHostUtils;

  window.AniListWebSync.startTracker({
    siteKey: 'bilibili',
    source: 'bilibili',
    extract() {
      const fullTitle = document.title || '';
      const stripped = hostUtils
        ? hostUtils.stripSiteBrandSuffix(fullTitle, 'bilibili')
        : fullTitle;
      const extracted = hostUtils?.extractSeasonAndEpisode(stripped);

      let title = stripped;
      let episode = '';
      if (extracted) {
        episode = String(extracted.episode);
        title = stripped.slice(0, extracted.index);
      }

      title = title.replace(/[-|:\s]+$/, '').trim();
      return { title, episode };
    },
  });
})();
