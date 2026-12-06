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

      const epMatch = rawTitle.match(/\b(?:Episode|Ep\.?|EP)\s*(\d+)\b/i);
      const dashMatch = isAnimeChannel
        ? rawTitle.match(/\s+-\s+(\d{1,4})(?:\s+|$)/)
        : null;

      if (!isAnimeChannel && !epMatch) {
        return null;
      }

      let title = rawTitle;
      let episode = '';

      if (epMatch) {
        episode = epMatch[1];
        title = rawTitle.slice(0, epMatch.index).trim();
      } else if (dashMatch) {
        episode = dashMatch[1];
        title = rawTitle.slice(0, dashMatch.index).trim();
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
