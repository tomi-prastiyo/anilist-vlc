/**
 * Crunchyroll playback title and episode extractor.
 */
(() => {
  const hostUtils = globalThis.AniListHostUtils;
  const EPISODE_PATTERN =
    /(?:Episode|Episodio|Episódio|Épisode|Bölüm|Ep|E)\s*[:.]?\s*(\d+)/i;

  window.AniListWebSync.startTracker({
    siteKey: 'crunchyroll',
    source: 'crunchyroll',
    extract() {
      let title = '';
      let episode = '';

      const titleEl = document.querySelector(
        'h1.heading--nKNOf a[href*="/series/"], a[class*="show-title-link"], a[data-t="show-title-link"]',
      );
      if (titleEl && titleEl.innerText) {
        title = titleEl.innerText.trim();
      }

      const fullTitle = document.title || '';
      const epMatch = fullTitle.match(EPISODE_PATTERN);
      if (epMatch) {
        episode = epMatch[1];
      }

      if (!title) {
        const cleanTitle = fullTitle.replace(
          /^(Watch|Tonton|Menonton|Ver|Regarder|Guarda|Assistir|Sehe)\s+/i,
          '',
        );
        if (epMatch) {
          title = cleanTitle
            .split(/(?:Episode|Episodio|Episódio|Épisode|Bölüm)/i)[0]
            .trim();
        } else {
          title = cleanTitle.split('-')[0].trim();
        }
      }

      if (!episode) {
        for (const header of document.querySelectorAll('h1, h2, h3, h4, h5')) {
          const match = header.innerText.match(EPISODE_PATTERN);
          if (match) {
            episode = match[1];
            break;
          }
        }

        if (!episode) {
          const parts = fullTitle.split('-');
          for (let i = 1; i < parts.length; i++) {
            const candidate = parts[i].trim();
            if (/^\d+$/.test(candidate)) {
              episode = candidate;
              break;
            }
          }
        }
      }

      title = hostUtils
        ? hostUtils.stripSiteBrandSuffix(title, 'crunchyroll')
        : title.replace(/-?\s*Crunchyroll$/i, '');

      title = title
        .replace(/-$/, '')
        .replace(/\s+(?:Season|Musim|Part)\s+\d+.*$/i, '')
        .trim();

      return { title, episode };
    },
  });
})();
