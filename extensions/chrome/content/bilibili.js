/**
 * Bilibili.tv playback title extractor.
 */
window.AniListWebSync.startTracker({
  siteKey: 'bilibili',
  source: 'bilibili',
  extract() {
    const fullTitle = document.title || '';
    const epMatch = fullTitle.match(/\b(?:Episode|Eps?\.?)\s+(\d+)/i);

    let title = fullTitle;
    let episode = '';
    if (epMatch) {
      episode = epMatch[1];
      title = fullTitle.slice(0, epMatch.index);
    }

    title = title
      .replace(/^(?:Watch|Tonton|Nonton)\s+/i, '')
      .replace(/[-|]\s*Bilibili.*$/i, '')
      .replace(/[-|:\s]+$/, '')
      .trim();

    return {
      title,
      episode,
    };
  },
});
