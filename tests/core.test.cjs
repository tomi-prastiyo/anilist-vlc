const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { AnimeTitleParser } = require('../dist/infrastructure/adapters/AnimeTitleParser.js');
const { TtlCache } = require('../dist/infrastructure/cache/TtlCache.js');
const { MediaResolverService } = require('../dist/application/services/MediaResolverService.js');
const { SyncProgressUseCase } = require('../dist/application/useCases/SyncProgressUseCase.js');
const { BuildPresenceUseCase } = require('../dist/application/useCases/BuildPresenceUseCase.js');
const { SyncOrchestrator } = require('../dist/presentation/controllers/SyncOrchestrator.js');
const { WebMediaPlayerAdapter } = require('../dist/infrastructure/adapters/WebMediaPlayerAdapter.js');
const { formatClock, formatSourceLabel } = require('../dist/shared/formatters.js');
const hostUtils = require('../extensions/chrome/shared/hostUtils.js');

test('AnimeTitleParser handles standard, numeric, season, movie, and hint cases', () => {
  const parser = new AnimeTitleParser();

  assert.deepEqual(
    parser.parse('[SubsPlease] Sousou no Frieren - 12 (1080p) [1234ABCD].mkv'),
    { title: 'Sousou no Frieren', episode: 12, season: null },
  );

  assert.deepEqual(parser.parse('86 - Eighty Six - 01.mkv'), {
    title: '86 - Eighty Six',
    episode: 1,
    season: null,
  });

  assert.deepEqual(parser.parse('Mob Psycho 100 - 05 (1080p).mkv'), {
    title: 'Mob Psycho 100',
    episode: 5,
    season: null,
  });

  assert.deepEqual(parser.parse('Steins;Gate 0 - 03.mkv'), {
    title: 'Steins;Gate 0',
    episode: 3,
    season: null,
  });

  assert.deepEqual(parser.parse('Jujutsu Kaisen Season 2 - Episode 04.mkv'), {
    title: 'Jujutsu Kaisen Season 2',
    episode: 4,
    season: 2,
  });

  assert.deepEqual(parser.parse('Attack on Titan 2x05.mkv'), {
    title: 'Attack on Titan',
    episode: 5,
    season: 2,
  });

  assert.deepEqual(parser.parse('Kimi no Na wa Episode Movie.mp4'), {
    title: 'Kimi no Na wa',
    episode: 1,
    season: null,
  });

  assert.deepEqual(parser.parse('[Muse] Solo Leveling', '7'), {
    title: 'Solo Leveling',
    episode: 7,
    season: null,
  });
});

test('TtlCache handles hits, expiration, eviction, delete, and clear', async () => {
  const cache = new TtlCache(40, 2);
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1);

  // Adding a 3rd entry evicts oldest ('a')
  cache.set('c', 3);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), 2);
  assert.equal(cache.get('c'), 3);

  assert.equal(cache.delete('b'), true);
  assert.equal(cache.has('b'), false);

  await new Promise((r) => setTimeout(r, 55));
  assert.equal(cache.get('c'), undefined);

  cache.set('x', 99, 5000);
  cache.clear();
  assert.equal(cache.get('x'), undefined);
});

test('MediaResolverService uses cache, watching list, search priority, and translation fallback', async () => {
  const calls = { list: 0, search: 0, translate: 0 };

  const sampleMedia1 = {
    id: 101,
    title: 'Sousou no Frieren',
    englishTitle: "Frieren: Beyond Journey's End",
    synonyms: ['Frieren'],
    episodes: 28,
    siteUrl: 'https://anilist.co/anime/101',
  };

  const sampleMedia2 = {
    id: 202,
    title: 'Jujutsu Kaisen',
    episodes: 24,
    siteUrl: 'https://anilist.co/anime/202',
  };

  const sampleMedia2Season2 = {
    id: 203,
    title: 'Jujutsu Kaisen 2nd Season',
    englishTitle: 'Jujutsu Kaisen Season 2',
    episodes: 23,
    siteUrl: 'https://anilist.co/anime/203',
  };

  const sampleMedia3 = {
    id: 303,
    title: 'Attack on Titan',
    englishTitle: 'Attack on Titan',
    synonyms: ['Shingeki no Kyojin'],
    episodes: 25,
    siteUrl: 'https://anilist.co/anime/303',
  };

  const fakeClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      calls.list++;
      return [
        { mediaId: 101, progress: 5, status: 'CURRENT', media: sampleMedia1 },
        { mediaId: 203, progress: 2, status: 'CURRENT', media: sampleMedia2Season2 },
        { mediaId: 303, progress: 1, status: 'PLANNING', media: sampleMedia3 },
      ];
    },
    async searchAnime(q) {
      calls.search++;
      if (q.toLowerCase().includes('jujutsu')) {
        return [sampleMedia2, sampleMedia2Season2];
      }
      return [];
    },
    async saveProgress() {
      return { mediaId: 0, progress: 0, status: 'CURRENT' };
    },
  };

  const fakeTranslator = {
    async toEnglish(text) {
      calls.translate++;
      if (text === 'Serangan Titan') return 'Attack on Titan';
      return text;
    },
  };

  const resolver = new MediaResolverService(fakeClient, fakeTranslator);

  // 1. Exact match in user list -> 0 search calls
  const exact = await resolver.resolve("Frieren: Beyond Journey's End", 'tester');
  assert.equal(exact?.media.id, 101);
  assert.equal(calls.list, 1);
  assert.equal(calls.search, 0);

  // 2. Repeat same query -> resolved cache hit (0 list calls, 0 search calls)
  const cached = await resolver.resolve("Frieren: Beyond Journey's End", 'tester');
  assert.equal(cached?.media.id, 101);
  assert.equal(calls.list, 1);
  assert.equal(calls.search, 0);

  // 3. Search prioritizes user list season (id 203 over 202) -> 1 search call
  const prioritized = await resolver.resolve('Jujutsu Kaisen', 'tester');
  assert.equal(prioritized?.media.id, 203);
  assert.equal(calls.search, 1);

  // 4. Empty search falls back to translator + fuzzy user list match
  const translated = await resolver.resolve('Serangan Titan', 'tester');
  assert.equal(translated?.media.id, 303);
  assert.equal(calls.translate, 1);
});

test('SyncProgressUseCase handles threshold, downgrade guard, transitions, and repeating', async () => {
  assert.equal(SyncProgressUseCase.shouldAutoSync(20, 30, 80), false); // < 60s min duration
  assert.equal(SyncProgressUseCase.shouldAutoSync(900, 1440, 80), false); // 62.5%
  assert.equal(SyncProgressUseCase.shouldAutoSync(1200, 1440, 80), true); // 83.3%

  const savedCalls = [];
  const fakeClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [];
    },
    async searchAnime() {
      return [];
    },
    async saveProgress(mediaId, progress, status) {
      savedCalls.push({ mediaId, progress, status });
      return { mediaId, progress, status: status || 'CURRENT' };
    },
  };

  const resolver = new MediaResolverService(fakeClient);
  const useCase = new SyncProgressUseCase(fakeClient, resolver);

  const media = {
    id: 500,
    title: 'Sample Anime',
    episodes: 12,
    siteUrl: 'https://anilist.co/anime/500',
  };

  // Downgrade guard when CURRENT at ep 5
  const skipped = await useCase.execute({
    media,
    episode: 3,
    usernameOrId: 1,
    listEntry: { mediaId: 500, progress: 5, status: 'CURRENT', media },
  });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.synced, false);
  assert.equal(savedCalls.length, 0);

  // PLANNING -> CURRENT transition
  const fromPlanning = await useCase.execute({
    media,
    episode: 1,
    usernameOrId: 1,
    listEntry: { mediaId: 500, progress: 0, status: 'PLANNING', media },
  });
  assert.equal(fromPlanning.synced, true);
  assert.equal(fromPlanning.status, 'CURRENT');

  // Final episode -> COMPLETED transition
  const completed = await useCase.execute({
    media,
    episode: 12,
    usernameOrId: 1,
    listEntry: { mediaId: 500, progress: 11, status: 'CURRENT', media },
  });
  assert.equal(completed.synced, true);
  assert.equal(completed.status, 'COMPLETED');

  // New anime not in list -> defaults to CURRENT
  const newEntry = await useCase.execute({
    media: { ...media, id: 501 },
    episode: 1,
    usernameOrId: 1,
  });
  assert.equal(newEntry.synced, true);
  assert.equal(newEntry.status, 'CURRENT');

  // REPEATING allows syncing earlier episodes
  const repeating = await useCase.execute({
    media,
    episode: 2,
    usernameOrId: 1,
    listEntry: { mediaId: 500, progress: 10, status: 'REPEATING', media },
  });
  assert.equal(repeating.synced, true);
});

test('BuildPresenceUseCase builds clean Series, Movie, and Paused payloads with platform labels', () => {
  const builder = new BuildPresenceUseCase();
  const longTitle = 'A'.repeat(160);

  const playing = builder.build({
    playback: {
      source: 'vlc',
      rawTitle: longTitle,
      length: 1440,
      time: 120,
      state: 'playing',
    },
    parsed: { title: longTitle, episode: 4, season: null },
    media: {
      id: 99,
      title: longTitle,
      episodes: 12,
      averageScore: 88,
      genres: ['Action', 'Drama'],
      season: 'SPRING',
      year: 2025,
      coverImage: 'https://example.com/cover.jpg',
      siteUrl: 'https://anilist.co/anime/99',
    },
    profile: { userId: 7, username: 'tester', avatarUrl: 'https://example.com/avatar.jpg' },
  });

  assert.equal(playing.details.length <= 128, true);
  assert.equal(playing.state, 'Ep 4 of 12 · ★ 8.8');
  assert.equal(playing.largeImageText.length <= 128, true);
  assert.equal(playing.smallImageText, 'Watching on VLC · AniList: tester');
  assert.equal(playing.type, 3);
  assert.equal(playing.statusDisplayType, 2);
  assert.equal(typeof playing.startTimestamp, 'number');
  assert.equal(typeof playing.endTimestamp, 'number');
  assert.equal(playing.buttons?.length, 2);

  const paused = builder.build({
    playback: {
      source: 'crunchyroll',
      rawTitle: 'Frieren',
      length: 1440,
      time: 300,
      state: 'paused',
    },
    parsed: { title: 'Frieren', episode: 1, season: null },
    profile: null,
  });

  assert.equal(paused.startTimestamp, undefined);
  assert.equal(paused.endTimestamp, undefined);
  assert.equal(paused.state, '⏸ Ep 1 · Paused (05:00 / 24:00)');
  assert.equal(paused.smallImageText, 'Watching on Crunchyroll');

  const moviePlaying = builder.build({
    playback: {
      source: 'disneyplus',
      rawTitle: 'Your Name',
      length: 5400,
      time: 2712,
      state: 'playing',
    },
    parsed: { title: 'Your Name', episode: 1, season: null },
    media: {
      id: 21519,
      title: 'Kimi no Na wa.',
      format: 'MOVIE',
      episodes: 1,
      averageScore: 87,
      siteUrl: 'https://anilist.co/anime/21519',
    },
    profile: null,
  });

  assert.equal(moviePlaying.state, 'Movie · ★ 8.7');
  assert.equal(moviePlaying.smallImageText, 'Watching on Disney+');

  const moviePaused = builder.build({
    playback: {
      source: 'disneyplus',
      rawTitle: 'Your Name',
      length: 5400,
      time: 2712,
      state: 'paused',
    },
    parsed: { title: 'Your Name', episode: 1, season: null },
    media: {
      id: 21519,
      title: 'Kimi no Na wa.',
      format: 'MOVIE',
      episodes: 1,
      averageScore: 87,
      siteUrl: 'https://anilist.co/anime/21519',
    },
    profile: null,
  });

  assert.equal(moviePaused.state, '⏸ Movie · Paused (45:12 / 1:30:00)');
});

test('Chrome extension manifest.json is valid and all referenced files exist', () => {
  const extDir = path.resolve(__dirname, '../extensions/chrome');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'),
  );

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.content_scripts.length, 4);
  assert.ok(
    manifest.content_scripts.some(
      (cs) =>
        cs.matches.includes('*://*.disneyplus.com/*') &&
        cs.matches.includes('*://*.hotstar.com/*'),
    ),
  );
  assert.ok(manifest.permissions.includes('scripting'));
  assert.ok(Array.isArray(manifest.optional_host_permissions));
  assert.ok(manifest.optional_host_permissions.includes('*://*/*'));
  assert.ok(manifest.optional_host_permissions.includes('https://*/*'));
  assert.ok(manifest.optional_host_permissions.includes('http://*/*'));
  assert.ok(fs.existsSync(path.join(extDir, manifest.background.service_worker)));
  assert.ok(fs.existsSync(path.join(extDir, manifest.action.default_popup)));
  assert.ok(fs.existsSync(path.join(extDir, 'shared/hostUtils.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'shared/syncClient.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'content/disneyplus.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'content/customSite.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'content/iframePlayer.js')));

  const backgroundSrc = fs.readFileSync(path.join(extDir, 'background.js'), 'utf8');
  const popupSrc = fs.readFileSync(path.join(extDir, 'popup/popup.js'), 'utf8');
  const syncClientSrc = fs.readFileSync(path.join(extDir, 'shared/syncClient.js'), 'utf8');
  const disneySrc = fs.readFileSync(path.join(extDir, 'content/disneyplus.js'), 'utf8');
  assert.ok(backgroundSrc.includes('chrome.permissions.onAdded'));
  assert.ok(backgroundSrc.includes('GET_MEDIA_SESSION'));
  assert.ok(backgroundSrc.includes('chrome.tabs.query'));
  assert.ok(backgroundSrc.includes('lastSync'));
  assert.ok(syncClientSrc.includes('shadowRoot'));
  assert.ok(syncClientSrc.includes('seekable'));
  assert.equal(syncClientSrc.includes('roots.pop()'), false);
  assert.ok(syncClientSrc.includes('isBufferWindowVideo'));
  assert.ok(disneySrc.includes('isExcludedContainer'));
  assert.ok(disneySrc.includes('computeAnchoredTime'));
  assert.equal(popupSrc.includes('*://${host}/*'), false);

  for (const cs of manifest.content_scripts) {
    for (const pattern of cs.matches) {
      assert.equal(/\.\*\//.test(pattern), false, `Illegal TLD wildcard in ${pattern}`);
    }
    for (const file of cs.js) {
      assert.ok(
        fs.existsSync(path.join(extDir, file)),
        `Missing extension script: ${file}`,
      );
    }
  }
});

test('MediaResolverService resolves Food Wars TV over OVA and expands S2 Part 2', async () => {
  const foodWarsTv = {
    id: 20923,
    title: 'Shokugeki no Souma',
    englishTitle: 'Food Wars!',
    format: 'TV',
    episodes: 24,
    siteUrl: 'https://anilist.co/anime/20923',
  };

  const foodWarsOva = {
    id: 21691,
    title: 'Shokugeki no Souma OVA',
    englishTitle: 'Food Wars! Shokugeki no Soma OVA',
    format: 'OVA',
    episodes: 2,
    siteUrl: 'https://anilist.co/anime/21691',
  };

  const yozakuraS2 = {
    id: 182578,
    title: 'Yozakura-san Chi no Daisakusen 2nd Season',
    englishTitle: 'Mission: Yozakura Family Season 2',
    format: 'TV',
    episodes: 12,
    siteUrl: 'https://anilist.co/anime/182578',
  };

  const yozakuraS2P2 = {
    id: 213657,
    title: 'Yozakura-san Chi no Daisakusen 2nd Season Part 2',
    englishTitle: 'Mission: Yozakura Family Season 2 Part 2',
    format: 'TV',
    episodes: undefined,
    siteUrl: 'https://anilist.co/anime/213657',
  };

  // 1. User has Food Wars TV (COMPLETED) and OVA (COMPLETED) -> watching Ep 22 picks TV (0 search calls)
  let searchCalls = 0;
  const listClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [
        { mediaId: 20923, progress: 24, status: 'COMPLETED', media: foodWarsTv },
        { mediaId: 21691, progress: 2, status: 'COMPLETED', media: foodWarsOva },
      ];
    },
    async searchAnime() {
      searchCalls++;
      return [];
    },
    async saveProgress() {
      return { mediaId: 0, progress: 0, status: 'CURRENT' };
    },
  };

  const listResolver = new MediaResolverService(listClient);
  const fromList = await listResolver.resolve('Food Wars! Shokugeki no Soma', 'tester', 22);
  assert.equal(fromList?.media.id, 20923);
  assert.equal(fromList?.listEntry?.status, 'COMPLETED');
  assert.equal(searchCalls, 0);

  // 2. User NOT logged in -> full query returns OVA (2 eps), fallback sub-title search returns TV (24 eps)
  const searchClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [];
    },
    async searchAnime(query) {
      if (query === 'Food Wars! Shokugeki no Soma') return [foodWarsOva];
      if (query === 'Food Wars') return [foodWarsTv, foodWarsOva];
      if (query.includes('S2')) return [];
      if (query === 'Yozakura-san Chi no Daisakusen Season 2') {
        return [yozakuraS2, yozakuraS2P2];
      }
      return [];
    },
    async saveProgress() {
      return { mediaId: 0, progress: 0, status: 'CURRENT' };
    },
  };

  const searchResolver = new MediaResolverService(searchClient);
  const resolvedFoodWars = await searchResolver.resolve('Food Wars! Shokugeki no Soma', undefined, 22);
  assert.equal(resolvedFoodWars?.media.id, 20923);

  const resolvedYozakura = await searchResolver.resolve('Yozakura-san Chi no Daisakusen S2 Part 2', undefined, 2);
  assert.equal(resolvedYozakura?.media.id, 213657);
});

test('SyncProgressUseCase protects COMPLETED status and rejects out-of-bounds episodes', async () => {
  let saved = 0;
  const fakeClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [];
    },
    async searchAnime() {
      return [];
    },
    async saveProgress() {
      saved++;
      return { mediaId: 0, progress: 0, status: 'CURRENT' };
    },
  };

  const resolver = new MediaResolverService(fakeClient);
  const useCase = new SyncProgressUseCase(fakeClient, resolver);

  const tvMedia = {
    id: 20923,
    title: 'Shokugeki no Souma',
    format: 'TV',
    episodes: 24,
    siteUrl: 'https://anilist.co/anime/20923',
  };

  // Rewatching COMPLETED anime must not revert to CURRENT
  const completedResult = await useCase.execute({
    media: tvMedia,
    episode: 22,
    usernameOrId: 1,
    listEntry: { mediaId: 20923, progress: 24, status: 'COMPLETED', media: tvMedia },
  });
  assert.equal(completedResult.synced, false);
  assert.equal(completedResult.skipped, true);
  assert.equal(completedResult.status, 'COMPLETED');

  // Out-of-bounds episode (e.g. ep 22 on 2-ep OVA) must be rejected
  const ovaMedia = {
    id: 21691,
    title: 'Shokugeki no Souma OVA',
    format: 'OVA',
    episodes: 2,
    siteUrl: 'https://anilist.co/anime/21691',
  };
  const oobResult = await useCase.execute({
    media: ovaMedia,
    episode: 22,
    usernameOrId: 1,
  });
  assert.equal(oobResult.synced, false);
  assert.equal(oobResult.skipped, true);
  assert.equal(saved, 0);
});

test('WebMediaPlayerAdapter accepts dynamic custom sources and shuts down cleanly', async () => {
  const testPort = 47495;
  const adapter = new WebMediaPlayerAdapter(testPort);
  await adapter.start();

  try {
    const syncRes = await fetch(`http://127.0.0.1:${testPort}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'AnimePahe',
        title: 'Solo Leveling',
        episode: '12',
        length: 1440,
        time: 600,
        state: 'playing',
      }),
    });
    assert.equal(syncRes.status, 200);

    const status = await adapter.getPlaybackStatus();
    assert.equal(status?.source, 'animepahe');
    assert.equal(status?.rawTitle, 'Solo Leveling');
    assert.equal(status?.episodeHint, '12');

    const healthRes = await fetch(`http://127.0.0.1:${testPort}/api/health`);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.activeSource, 'animepahe');
  } finally {
    await adapter.stop();
  }
});

test('MediaResolverService distinguishes Movie vs TV using duration without breaking 1-hour TV premieres', async () => {
  const bunnyTv = {
    id: 101291,
    title: 'Seishun Buta Yarou wa Bunny Girl Senpai no Yume wo Minai',
    englishTitle: 'Rascal Does Not Dream of Bunny Girl Senpai',
    format: 'TV',
    episodes: 13,
    duration: 25,
    siteUrl: 'https://anilist.co/anime/101291',
  };

  const dreamingGirlMovie = {
    id: 104157,
    title: 'Seishun Buta Yarou wa Yumemiru Shoujo no Yume wo Minai',
    englishTitle: 'Rascal Does Not Dream of a Dreaming Girl',
    format: 'MOVIE',
    episodes: 1,
    duration: 90,
    siteUrl: 'https://anilist.co/anime/104157',
  };

  const dearFriendMovie = {
    id: 199340,
    title: 'Seishun Buta Yarou wa Dear Friend no Yume wo Minai',
    englishTitle: 'Rascal Does Not Dream of a Dear Friend',
    format: 'MOVIE',
    episodes: 1,
    duration: 118,
    siteUrl: 'https://anilist.co/anime/199340',
  };

  const oshiNoKoTv = {
    id: 150672,
    title: '【Oshi no Ko】',
    englishTitle: 'Oshi no Ko',
    format: 'TV',
    episodes: 11,
    duration: 30,
    siteUrl: 'https://anilist.co/anime/150672',
  };

  const reZeroTv = {
    id: 21355,
    title: 'Re:Zero kara Hajimeru Isekai Seikatsu',
    englishTitle: 'Re:ZERO -Starting Life in Another World-',
    format: 'TV',
    episodes: 25,
    duration: 25,
    siteUrl: 'https://anilist.co/anime/21355',
  };

  const reZeroMovie = {
    id: 100049,
    title: 'Re:Zero kara Hajimeru Isekai Seikatsu - Memory Snow',
    englishTitle: 'Re:ZERO -Starting Life in Another World- Memory Snow',
    format: 'MOVIE',
    episodes: 1,
    duration: 60,
    siteUrl: 'https://anilist.co/anime/100049',
  };

  const fakeClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [
        { mediaId: 101291, progress: 13, status: 'COMPLETED', media: bunnyTv },
        { mediaId: 104157, progress: 0, status: 'REPEATING', media: dreamingGirlMovie },
        { mediaId: 199340, progress: 0, status: 'PLANNING', media: dearFriendMovie },
        { mediaId: 150672, progress: 0, status: 'CURRENT', media: oshiNoKoTv },
        { mediaId: 21355, progress: 0, status: 'CURRENT', media: reZeroTv },
        { mediaId: 100049, progress: 1, status: 'COMPLETED', media: reZeroMovie },
      ];
    },
    async searchAnime(query) {
      if (query.toLowerCase().includes('rascal')) {
        return [bunnyTv, dreamingGirlMovie, dearFriendMovie];
      }
      return [];
    },
    async saveProgress() {
      return { mediaId: 0, progress: 0, status: 'CURRENT' };
    },
  };

  const fakeTranslator = {
    async toEnglish(text) {
      if (text.includes('Anak Berandalan')) {
        return 'Rascal Does Not Dream of Bunny Girl Senpai';
      }
      return text;
    },
  };

  const resolver = new MediaResolverService(fakeClient, fakeTranslator);

  // 1. Bilibili Indonesia localized Movie (90m) -> picks Dreaming Girl Movie (REPEATING)
  const idMovie = await resolver.resolve(
    'Anak Berandalan Tidak Memimpikan Senior Dengan Kostum Kelinci',
    'tester',
    1,
    5400,
  );
  assert.equal(idMovie?.media.id, 104157);

  // 2. Crunchyroll grouped series distinguishes 90m Movie, 118m Movie, and 25m TV
  const cr90m = await resolver.resolve('Rascal Does Not Dream Series', 'tester', 1, 5400);
  assert.equal(cr90m?.media.id, 104157);

  const cr118m = await resolver.resolve('Rascal Does Not Dream Series', 'tester', 1, 7080);
  assert.equal(cr118m?.media.id, 199340);

  const cr25m = await resolver.resolve('Rascal Does Not Dream Series', 'tester', 1, 1500);
  assert.equal(cr25m?.media.id, 101291);

  // 3. 1-hour TV premiere (Oshi no Ko Ep 1, 82m) stays TV
  const oshiEp1 = await resolver.resolve('Oshi no Ko', 'tester', 1, 4920);
  assert.equal(oshiEp1?.media.id, 150672);

  // 4. 50-minute TV premiere (Re:ZERO Ep 1, 50m) stays TV even with a COMPLETED 60m movie
  const reZeroEp1 = await resolver.resolve(
    'Re:Zero kara Hajimeru Isekai Seikatsu',
    'tester',
    1,
    3000,
  );
  assert.equal(reZeroEp1?.media.id, 21355);
});

test('AnimeTitleParser extracts release year for remakes without breaking episodes', () => {
  const parser = new AnimeTitleParser();

  assert.deepEqual(parser.parse('Magic Knight Rayearth (2026) - 10 (1080p).mkv'), {
    title: 'Magic Knight Rayearth',
    episode: 10,
    season: null,
    year: 2026,
  });

  assert.deepEqual(parser.parse('Hunter x Hunter (2011) - 01.mkv'), {
    title: 'Hunter x Hunter',
    episode: 1,
    season: null,
    year: 2011,
  });
});

test('MediaResolverService uses 3-Tier priority and ongoing RELEASING boost for remakes', async () => {
  const rayearth1994 = {
    id: 435,
    title: 'Magic Knight Rayearth',
    englishTitle: 'Magic Knight Rayearth',
    format: 'TV',
    episodes: 20,
    year: 1994,
    status: 'FINISHED',
    siteUrl: 'https://anilist.co/anime/435',
  };

  const rayearth2026 = {
    id: 178868,
    title: 'Magic Knight Rayearth (2026)',
    englishTitle: 'Magic Knight Rayearth (2026)',
    format: 'TV',
    episodes: undefined,
    year: 2026,
    status: 'RELEASING',
    siteUrl: 'https://anilist.co/anime/178868',
  };

  // 1. User has 2026 version in CURRENT (Tier 1) and Crunchyroll omits year -> 0 search calls, picks 178868
  let searchCalls = 0;
  const tier1Client = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [
        { mediaId: 178868, progress: 10, status: 'CURRENT', media: rayearth2026 },
      ];
    },
    async searchAnime() {
      searchCalls++;
      return [rayearth1994, rayearth2026];
    },
    async saveProgress() {
      return { mediaId: 0, progress: 0, status: 'CURRENT' };
    },
  };

  const tier1Resolver = new MediaResolverService(tier1Client);
  const fromTier1 = await tier1Resolver.resolve('Magic Knight Rayearth', 'tester', 10, 1440);
  assert.equal(fromTier1?.media.id, 178868);
  assert.equal(searchCalls, 0);

  // 2. Explicit year without user list -> picks exact year (2026 vs 1994)
  const searchClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [];
    },
    async searchAnime(query) {
      if (query.includes('2026')) return [rayearth2026];
      return [rayearth1994, rayearth2026];
    },
    async saveProgress() {
      return { mediaId: 0, progress: 0, status: 'CURRENT' };
    },
  };

  const globalResolver = new MediaResolverService(searchClient);
  const explicit2026 = await globalResolver.resolve('Magic Knight Rayearth', undefined, 10, 1440, 2026);
  assert.equal(explicit2026?.media.id, 178868);

  const explicit1994 = await globalResolver.resolve('Magic Knight Rayearth', undefined, 10, 1440, 1994);
  assert.equal(explicit1994?.media.id, 435);

  // 3. Even if user has 1994 COMPLETED (Tier 2) and is watching 2026 explicitly -> picks 2026 via Tier 3
  const mixedClient = {
    ...searchClient,
    async getUserAnimeList() {
      return [
        { mediaId: 435, progress: 20, status: 'COMPLETED', media: rayearth1994 },
      ];
    },
  };
  const mixedResolver = new MediaResolverService(mixedClient);
  const watchNewOverCompletedOld = await mixedResolver.resolve(
    'Magic Knight Rayearth',
    'tester',
    1,
    1440,
    2026,
  );
  assert.equal(watchNewOverCompletedOld?.media.id, 178868);

  // 4. User has 1994 in CURRENT (Tier 1) -> picks 1994
  const oldTier1Client = {
    ...searchClient,
    async getUserAnimeList() {
      return [
        { mediaId: 435, progress: 5, status: 'CURRENT', media: rayearth1994 },
      ];
    },
  };
  const oldTier1Resolver = new MediaResolverService(oldTier1Client);
  const watchOldInTier1 = await oldTier1Resolver.resolve('Magic Knight Rayearth', 'tester', 6, 1440);
  assert.equal(watchOldInTier1?.media.id, 435);
});

test('Chrome extension hostUtils normalizes hosts, builds explicit origins, and strips brand suffixes', () => {
  assert.equal(hostUtils.normalizeHost('https://www.disneyplus.com/id-id'), 'disneyplus.com');
  assert.equal(hostUtils.normalizeHost('https://animepahe.pw:443/anime'), 'animepahe.pw');
  assert.equal(hostUtils.normalizeHost('*.HiAnime.to/home'), 'hianime.to');

  assert.equal(hostUtils.isValidHost('disneyplus.com'), true);
  assert.equal(hostUtils.isValidHost('animepahe.pw'), true);
  assert.equal(hostUtils.isValidHost('localhost'), false);
  assert.equal(hostUtils.isValidHost('..invalid.com'), false);

  const origins = hostUtils.buildHostOrigins('https://www.disneyplus.com/');
  assert.deepEqual(origins, [
    'https://disneyplus.com/*',
    'https://*.disneyplus.com/*',
    'http://disneyplus.com/*',
    'http://*.disneyplus.com/*',
  ]);
  assert.equal(origins.some((o) => o.startsWith('*://')), false);

  assert.equal(
    hostUtils.matchesHostOrigins(['https://disneyplus.com/*'], 'www.disneyplus.com'),
    true,
  );
  assert.equal(
    hostUtils.matchesHostOrigins(['https://*.animepahe.pw/*'], 'animepahe.pw'),
    true,
  );
  assert.equal(
    hostUtils.matchesHostOrigins(['https://*/*'], 'disneyplus.com'),
    true,
  );
  assert.equal(
    hostUtils.matchesHostOrigins(['https://example.com/*'], 'disneyplus.com'),
    false,
  );

  assert.equal(hostUtils.hasAllIframeOrigins(['https://*/*']), true);
  assert.equal(hostUtils.hasAllIframeOrigins(['*://*/*']), true);
  assert.equal(hostUtils.hasAllIframeOrigins(['https://disneyplus.com/*']), false);

  assert.equal(
    hostUtils.stripSiteBrandSuffix('Watch Frieren Episode 1 | Disney+', 'disneyplus'),
    'Frieren Episode 1',
  );
  assert.equal(
    hostUtils.stripSiteBrandSuffix('Sousou no Frieren | Disney+ Hotstar', 'disneyplus'),
    'Sousou no Frieren',
  );
  assert.equal(
    hostUtils.stripSiteBrandSuffix(
      'Watch Solo Leveling Episode 12 - animepahe Online',
      'animepahe',
    ),
    'Solo Leveling Episode 12',
  );
});

test('Chrome extension hostUtils and AnimeTitleParser handle Disney+ titles, S1:E5, and MediaSession metadata', () => {
  assert.equal(hostUtils.isGenericSiteTitle('Disney+ | Video Player', 'disneyplus'), true);
  assert.equal(hostUtils.isGenericSiteTitle('Disney+', 'disneyplus'), true);
  assert.equal(hostUtils.isGenericSiteTitle('Disney+ Hotstar', 'disneyplus'), true);
  assert.equal(hostUtils.isGenericSiteTitle('Video Player', 'disneyplus'), true);
  assert.equal(hostUtils.isGenericSiteTitle('Bleach: Thousand-Year Blood War', 'disneyplus'), false);

  assert.deepEqual(
    hostUtils.parseEpisodeMetadata(
      'Bleach: Thousand-Year Blood War',
      'S1:E5 Wrath as a Lightning',
      'disneyplus',
    ),
    { title: 'Bleach: Thousand-Year Blood War', episode: '5' },
  );
  assert.deepEqual(
    hostUtils.parseEpisodeMetadata(
      'Bleach: Thousand-Year Blood War',
      'S2:E4 The Killers',
      'disneyplus',
    ),
    { title: 'Bleach: Thousand-Year Blood War Season 2', episode: '4' },
  );
  assert.deepEqual(
    hostUtils.parseEpisodeMetadata('Medalist', 'M1 E12', 'disneyplus'),
    { title: 'Medalist', episode: '12' },
  );
  assert.equal(
    hostUtils.parseEpisodeMetadata('Disney+ | Video Player', '', 'disneyplus'),
    null,
  );
  assert.deepEqual(
    hostUtils.parseEpisodeMetadata('Magic Knight Rayearth (2026) - 10 - animepahe', '', 'animepahe'),
    { title: 'Magic Knight Rayearth (2026)', episode: '10' },
  );

  assert.deepEqual(
    hostUtils.extractFromMediaSession(
      { artist: 'Bleach: Thousand-Year Blood War', title: 'S2:E4 The Killers', album: 'Disney+' },
      'disneyplus',
    ),
    { title: 'Bleach: Thousand-Year Blood War Season 2', episode: '4' },
  );
  assert.deepEqual(
    hostUtils.extractFromMediaSession(
      { title: 'Bleach: Thousand-Year Blood War', artist: 'S1:E5 Wrath as a Lightning', album: 'Disney+' },
      'disneyplus',
    ),
    { title: 'Bleach: Thousand-Year Blood War', episode: '5' },
  );
  assert.equal(
    hostUtils.extractFromMediaSession(
      { title: 'Disney+ | Video Player', artist: '', album: 'Disney+' },
      'disneyplus',
    ),
    null,
  );

  const parser = new AnimeTitleParser();
  assert.deepEqual(parser.parse('Bleach: Thousand-Year Blood War S1:E5'), {
    title: 'Bleach: Thousand-Year Blood War',
    episode: 5,
    season: 1,
  });
  assert.deepEqual(parser.parse('Bleach S02E04.mkv'), {
    title: 'Bleach',
    episode: 4,
    season: 2,
  });
  assert.deepEqual(parser.parse('Medalist M1 E12'), {
    title: 'Medalist',
    episode: 12,
    season: 1,
  });

  assert.equal(hostUtils.isBuiltInHost('www.apps.disneyplus.com'), true);
  assert.equal(hostUtils.isBuiltInHost('hotstar.com'), true);
  assert.equal(hostUtils.isBuiltInHost('animepahe.pw'), false);

  assert.deepEqual(
    hostUtils.parseEpisodeMetadata(
      'The Blood Warfare - Watch Episode 5 of Bleach: Thousand-Year Blood War on Disney+ Hotstar',
      '',
      'disneyplus',
    ),
    { title: 'Bleach: Thousand-Year Blood War', episode: '5' },
  );

  assert.equal(
    hostUtils.extractTitleFromUrl(
      'https://www.apps.disneyplus.com/id/shows/bleach-thousand-year-blood-war/1260117488/watch',
    ),
    'Bleach Thousand Year Blood War',
  );
  assert.equal(
    hostUtils.extractTitleFromUrl('https://www.disneyplus.com/play/123456'),
    '',
  );

  assert.deepEqual(hostUtils.parseClockToSeconds('-10:55'), {
    seconds: 655,
    isRemaining: true,
  });
  assert.deepEqual(hostUtils.parseClockToSeconds('−21:03'), {
    seconds: 1263,
    isRemaining: true,
  });
  assert.deepEqual(hostUtils.parseClockToSeconds('13:05'), {
    seconds: 785,
    isRemaining: false,
  });
  assert.deepEqual(hostUtils.parseClockToSeconds('24:00'), {
    seconds: 1440,
    isRemaining: false,
  });
  assert.deepEqual(hostUtils.parseClockToSeconds('1:02:15'), {
    seconds: 3735,
    isRemaining: false,
  });
  assert.equal(hostUtils.parseClockToSeconds('invalid'), null);

  assert.deepEqual(hostUtils.parseAriaTimeText('13:05 of 24:00'), {
    time: 785,
    length: 1440,
  });
  assert.deepEqual(hostUtils.parseAriaTimeText('02:57 / 24:00'), {
    time: 177,
    length: 1440,
  });
  assert.deepEqual(
    hostUtils.parseAriaTimeText('13 minutes 5 seconds of 24 minutes'),
    { time: 785, length: 1440 },
  );
  assert.deepEqual(
    hostUtils.parseAriaTimeText('13 menit 5 detik dari 24 menit 10 detik'),
    { time: 785, length: 1450 },
  );
  assert.equal(hostUtils.parseAriaTimeText('Volume 80%'), null);

  assert.deepEqual(
    hostUtils.computeAnchoredTime(
      { playerTime: 785, playerLength: 1440, videoTime: 339 },
      399,
    ),
    { time: 845, length: 1440, stale: false },
  );
  assert.deepEqual(
    hostUtils.computeAnchoredTime(
      { playerTime: 1400, playerLength: 1440, videoTime: 100 },
      200,
    ),
    { time: 1440, length: 1440, stale: false },
  );
  assert.deepEqual(
    hostUtils.computeAnchoredTime(
      { playerTime: 785, playerLength: 1440, videoTime: 339 },
      10,
    ),
    { time: 785, length: 1440, stale: true },
  );

  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(785), '13:05');
  assert.equal(formatClock(5400), '1:30:00');
  assert.equal(formatSourceLabel('disneyplus'), 'Disney+');
  assert.equal(formatSourceLabel('vlc'), 'VLC');
  assert.equal(formatSourceLabel('custom_site'), 'Custom Site');
});

test('SyncOrchestrator defaults episode to 1 for Movie playback and supports auto + manual sync', async () => {
  const movieMedia = {
    id: 104157,
    title: 'Seishun Buta Yarou wa Yumemiru Shoujo no Yume wo Minai',
    englishTitle: 'Rascal Does Not Dream of a Dreaming Girl',
    format: 'MOVIE',
    episodes: 1,
    duration: 90,
    siteUrl: 'https://anilist.co/anime/104157',
  };

  const savedCalls = [];
  let playbackTime = 1200;
  let lastSnapshot = null;

  const fakeClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [
        { mediaId: 104157, progress: 0, status: 'PLANNING', media: movieMedia },
      ];
    },
    async searchAnime() {
      return [movieMedia];
    },
    async saveProgress(mediaId, progress, status) {
      savedCalls.push({ mediaId, progress, status });
      return { mediaId, progress, status: status || 'COMPLETED' };
    },
  };

  const resolver = new MediaResolverService(fakeClient);
  const syncProgress = new SyncProgressUseCase(fakeClient, resolver);
  const buildPresence = new BuildPresenceUseCase();
  const titleParser = new AnimeTitleParser();

  const orchestrator = new SyncOrchestrator({
    mediaPlayer: {
      async getPlaybackStatus() {
        return {
          source: 'vlc',
          rawTitle: 'Seishun Buta Yarou wa Yumemiru Shoujo no Yume o Minai.mkv',
          length: 5400,
          time: playbackTime,
          state: 'playing',
        };
      },
      getHealthStatus() {
        return { status: 'online', message: 'Connected' };
      },
    },
    presenceService: {
      async connect() {},
      async disconnect() {},
      async setActivity() {},
      async clearActivity() {},
      getHealthStatus() {
        return { status: 'online', message: 'Connected', enabled: true };
      },
    },
    titleParser,
    mediaResolver: resolver,
    syncProgress,
    buildPresence,
    getSettings: () => ({
      vlc: { host: '127.0.0.1', port: 8080, password: '' },
      anilist: {
        clientId: 'id',
        clientSecret: 'secret',
        redirectUri: 'https://anilist.co/api/v2/oauth/pin',
        accessToken: 'token',
        userId: 1,
        username: 'tester',
      },
      discord: { enabled: true, clientId: 'discord-id' },
      sync: { thresholdPercent: 80, pollIntervalMs: 60000, webPort: 47392 },
    }),
    getHealth: () => ({
      vlc: { status: 'online', message: 'OK', host: '127.0.0.1', port: 8080 },
      web: { status: 'online', message: 'OK', port: 47392 },
      discord: { status: 'online', message: 'OK', enabled: true },
      anilist: {
        status: 'online',
        authenticated: true,
        profile: { userId: 1, username: 'tester' },
      },
    }),
    getRateLimit: () => ({
      remaining: 90,
      limit: 90,
      resetAt: 0,
      isWarning: false,
      isCritical: false,
    }),
    onSnapshotChange(snapshot) {
      lastSnapshot = snapshot;
    },
  });

  try {
    await orchestrator.start(60000);
    assert.equal(lastSnapshot?.nowPlaying?.episode, 1);
    assert.equal(lastSnapshot?.nowPlaying?.syncStatus, 'pending');
    assert.equal(savedCalls.length, 0);

    // Manual sync works on Movie even below 80% threshold
    const manualRes = await orchestrator.manualSync();
    assert.equal(manualRes?.synced, true);
    assert.equal(manualRes?.episode, 1);
    assert.equal(manualRes?.status, 'COMPLETED');
    assert.equal(savedCalls.length, 1);

    // Auto-sync triggers when playback crosses 80% (fresh movie entry)
    playbackTime = 4500;
    const autoOrchestrator = new SyncOrchestrator({
      ...orchestrator.deps,
      onSnapshotChange(snapshot) {
        lastSnapshot = snapshot;
      },
    });
    // Directly test auto-sync path on fresh client state
    savedCalls.length = 0;
    resolver.clearCaches();
    await autoOrchestrator.start(60000);
    assert.equal(savedCalls.length, 1);
    assert.deepEqual(savedCalls[0], {
      mediaId: 104157,
      progress: 1,
      status: 'COMPLETED',
    });
    autoOrchestrator.stop();
  } finally {
    orchestrator.stop();
  }
});

test('SyncProgressUseCase fills startedAt/completedAt on normal watch and overwrites on REPEATING', async () => {
  const now = new Date();
  const today = {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
  };

  const calls = [];
  const fakeClient = {
    setAccessToken() {},
    async getViewer() {
      return { userId: 1, username: 'tester' };
    },
    async getUserAnimeList() {
      return [];
    },
    async searchAnime() {
      return [];
    },
    async saveProgress(mediaId, progress, status, dates) {
      calls.push({ mediaId, progress, status, dates });
      return {
        mediaId,
        progress,
        status: status || 'CURRENT',
        startedAt: dates?.startedAt,
        completedAt: dates?.completedAt,
      };
    },
  };

  const resolver = new MediaResolverService(fakeClient);
  const useCase = new SyncProgressUseCase(fakeClient, resolver);

  const seriesMedia = {
    id: 700,
    title: 'Sample Series',
    format: 'TV',
    episodes: 12,
    siteUrl: 'https://anilist.co/anime/700',
  };
  const movieMedia = {
    id: 701,
    title: 'Sample Movie',
    format: 'MOVIE',
    episodes: 1,
    siteUrl: 'https://anilist.co/anime/701',
  };

  // 1. PLANNING Ep 1 -> sets startedAt = today, no completedAt
  await useCase.execute({
    media: seriesMedia,
    episode: 1,
    usernameOrId: 1,
    listEntry: { mediaId: 700, progress: 0, status: 'PLANNING', media: seriesMedia },
  });
  assert.deepEqual(calls[0].dates, { startedAt: today });

  // 2. CURRENT with existing startedAt -> Ep 5 preserves startedAt; Ep 12 sets completedAt only
  const oldStart = { year: 2025, month: 1, day: 10 };
  await useCase.execute({
    media: seriesMedia,
    episode: 5,
    usernameOrId: 1,
    listEntry: {
      mediaId: 700,
      progress: 4,
      status: 'CURRENT',
      startedAt: oldStart,
      media: seriesMedia,
    },
  });
  assert.equal(calls[1].dates, undefined);

  await useCase.execute({
    media: seriesMedia,
    episode: 12,
    usernameOrId: 1,
    listEntry: {
      mediaId: 700,
      progress: 11,
      status: 'CURRENT',
      startedAt: oldStart,
      media: seriesMedia,
    },
  });
  assert.deepEqual(calls[2].dates, { completedAt: today });

  // 3. New Movie (1 episode) -> sets BOTH startedAt & completedAt
  await useCase.execute({
    media: movieMedia,
    episode: 1,
    usernameOrId: 1,
  });
  assert.deepEqual(calls[3].dates, { startedAt: today, completedAt: today });
  assert.equal(calls[3].status, 'COMPLETED');

  // 4. REPEATING overwrites startedAt at start (Ep 1) and completedAt at end (Ep 12), plus both on Movie
  const oldComplete = { year: 2025, month: 2, day: 1 };
  await useCase.execute({
    media: seriesMedia,
    episode: 1,
    usernameOrId: 1,
    listEntry: {
      mediaId: 700,
      progress: 12,
      status: 'REPEATING',
      startedAt: oldStart,
      completedAt: oldComplete,
      media: seriesMedia,
    },
  });
  assert.deepEqual(calls[4].dates, { startedAt: today });

  await useCase.execute({
    media: seriesMedia,
    episode: 5,
    usernameOrId: 1,
    listEntry: {
      mediaId: 700,
      progress: 4,
      status: 'REPEATING',
      startedAt: today,
      completedAt: oldComplete,
      media: seriesMedia,
    },
  });
  assert.equal(calls[5].dates, undefined);

  await useCase.execute({
    media: seriesMedia,
    episode: 12,
    usernameOrId: 1,
    listEntry: {
      mediaId: 700,
      progress: 11,
      status: 'REPEATING',
      startedAt: today,
      completedAt: oldComplete,
      media: seriesMedia,
    },
  });
  assert.deepEqual(calls[6].dates, { completedAt: today });

  await useCase.execute({
    media: movieMedia,
    episode: 1,
    usernameOrId: 1,
    listEntry: {
      mediaId: 701,
      progress: 1,
      status: 'REPEATING',
      startedAt: oldStart,
      completedAt: oldComplete,
      media: movieMedia,
    },
  });
  assert.deepEqual(calls[7].dates, { startedAt: today, completedAt: today });
});
