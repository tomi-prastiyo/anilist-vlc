/**
 * YouTube anime channel / episode playback extractor.
 * Filters out non-anime videos to avoid unnecessary AniList API queries.
 */
(() => {
  const ANIME_CHANNEL_KEYWORDS = [
    'muse',
    'ani-one',
    'crunchyroll',
    'bilibili',
    'tropics',
  ];
  const hostUtils = globalThis.AniListHostUtils;

  window.AniListWebSync.startTracker({
    siteKey: 'youtube',
    source: 'youtube',
    extract() {
      if (!window.location.pathname.includes('/watch')) return null;
      if (document.querySelector('.ad-showing')) return null;

      const rawTitle = (document.title || '')
        .replace(/^\(\d+\)\s*/, '')
        .replace(/\s*-\s*YouTube$/, '')
        .trim();

      const channelEl = document.querySelector(
        '#owner #channel-name a, ytd-channel-name a',
      );
      const channelName = (channelEl?.textContent || '').toLowerCase();
      const isAnimeChannel = ANIME_CHANNEL_KEYWORDS.some((kw) =>
        channelName.includes(kw),
      );

      const extracted = hostUtils?.extractSeasonAndEpisode(rawTitle, {
        allowDash: isAnimeChannel,
      });
      if (!isAnimeChannel && !extracted) {
        return null;
      }

      let title = rawTitle;
      let episode = '';
      if (extracted) {
        episode = String(extracted.episode);
        title = rawTitle.slice(0, extracted.index).trim();
      }

      title = title
        .replace(/\[.*?\]/g, '')
        .replace(/【.*?】/g, '')
        .replace(/[-|]+$/, '')
        .trim();

      return { title, episode };
    },
  });
})();
