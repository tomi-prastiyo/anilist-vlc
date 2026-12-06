const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { AnimeTitleParser } = require('../dist/infrastructure/adapters/AnimeTitleParser.js');
const { TtlCache } = require('../dist/infrastructure/cache/TtlCache.js');
const { MediaResolverService } = require('../dist/application/services/MediaResolverService.js');
const { SyncProgressUseCase } = require('../dist/application/useCases/SyncProgressUseCase.js');
const { BuildPresenceUseCase } = require('../dist/application/useCases/BuildPresenceUseCase.js');
const { WebMediaPlayerAdapter } = require('../dist/infrastructure/adapters/WebMediaPlayerAdapter.js');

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

test('BuildPresenceUseCase builds truncated payload with timestamps only when playing', () => {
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
  assert.equal(playing.state.length <= 128, true);
  assert.equal(playing.largeImageText.length <= 128, true);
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
  assert.match(paused.state, /Paused/);
});

test('Chrome extension manifest.json is valid and all referenced files exist', () => {
  const extDir = path.resolve(__dirname, '../extensions/chrome');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'),
  );

  assert.equal(manifest.manifest_version, 3);
  assert.ok(fs.existsSync(path.join(extDir, manifest.background.service_worker)));
  assert.ok(fs.existsSync(path.join(extDir, manifest.action.default_popup)));

  for (const cs of manifest.content_scripts) {
    for (const file of cs.js) {
      assert.ok(
        fs.existsSync(path.join(extDir, file)),
        `Missing extension script: ${file}`,
      );
    }
  }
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
