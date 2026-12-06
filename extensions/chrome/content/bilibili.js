/**
 * Bilibili.tv playback title extractor.
 */
window.AniListWebSync.startTracker({
  siteKey: 'bilibili',
  source: 'bilibili',
  extract() {
    const fullTitle = document.title || '';
    const epMatch = fullTitle.match(/Episode\s+(\d+)/i);

    let title = fullTitle;
    let episode = '';
    if (epMatch) {
      episode = epMatch[1];
      title = fullTitle.split(/Episode\s+\d+/i)[0].replace(/^Watch\s+/i, '').trim();
    }

    return {
      title: title.replace(/[-|]\s*Bilibili.*$/i, '').trim(),
      episode,
    };
  },
});
